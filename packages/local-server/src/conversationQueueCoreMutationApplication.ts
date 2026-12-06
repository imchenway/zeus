import { createHash } from 'node:crypto';
import { ConversationExecutionRepository, ConversationServerRequestRepository, ConversationSubmissionRepository, isQueueMemberStatus, type CommandDeliveryRepository, type ZeusConversationSubmissionRecord } from '@zeus/storage';
import { hasUnwrittenSubmissionEvidence } from './unboundConversationArchiveApplication.js';
import type { NativeConversationAttachmentInput } from './codexNativeConversationContracts.js';

/** 退出收口只终止调度，送达仍以原轮次的写入证据为准。 */
export function interruptedSubmissionDelivery(deliveries: CommandDeliveryRepository, submission: ZeusConversationSubmissionRecord): 'accepted' | 'not_sent' | 'outcome_unknown' {
  if (submission.providerTurnId || submission.acceptedAt) return 'accepted';
  if (submission.status === 'cancelled' && submission.errorJson && parseJsonRecord(submission.errorJson).providerOutcomeUnconfirmed === true) return 'outcome_unknown';
  return hasUnwrittenSubmissionEvidence(deliveries, submission, 'turn') ? 'not_sent' : 'outcome_unknown';
}

/** 退出记录必须以当前历史和外发证据确认原消息未送达，才能改动。 */
export function isUnsentInterruptedSubmission(submissions: ConversationSubmissionRepository, deliveries: CommandDeliveryRepository, submission: ZeusConversationSubmissionRecord): boolean {
  if (submission.status !== 'cancelled') return false;
  const interrupted = submissions.listInterruptedSubmissionsByConversation(submission.conversationId).find((candidate) => candidate.id === submission.id);
  return Boolean(interrupted && interruptedSubmissionDelivery(deliveries, interrupted) === 'not_sent');
}

const nonBlockingFailedPausedReasons = new Set(['preflight_failed', 'route_switch_failed', 'runtime_rejected', 'semantic_route_changed', 'upgrade_interrupted', 'configuration_mismatch', 'conflict_preparation_failed']);

/** 结果未知、退出待确认或停止待确认属于安全闸机，自动排空不得越过。 */
export function isDispatchBlockingSubmission(submission: Pick<ZeusConversationSubmissionRecord, 'status' | 'providerTurnId'> & Partial<Pick<ZeusConversationSubmissionRecord, 'pausedReason' | 'submissionOutcome'>>): boolean {
  if (submission.providerTurnId) return false;
  return submission.submissionOutcome === 'outcome_unknown' || submission.pausedReason === 'outcome_unknown' || submission.pausedReason === 'recovered_unsent' || submission.pausedReason === 'provider_stop_pending';
}

/** 明确未写入 Provider 的失败提交保留为可手动重试/改路由/删除的历史项，不阻塞后续新消息。 */
export function isNonBlockingFailedSubmission(submission: Pick<ZeusConversationSubmissionRecord, 'status' | 'providerTurnId'> & Partial<Pick<ZeusConversationSubmissionRecord, 'pausedReason' | 'submissionOutcome'>>): boolean {
  if (submission.providerTurnId || isDispatchBlockingSubmission(submission)) return false;
  return submission.status === 'failed' || (submission.status === 'paused' && nonBlockingFailedPausedReasons.has(submission.pausedReason ?? ''));
}

/**
 * 自动排空只选择仍处于 queued 的最早提交；存在送达未确认等安全闸机时禁止越队派发。
 * 明确未写入的失败项保留为历史状态，不永久遮挡后续新增的 queued 消息。
 */
export function selectAutomaticQueueDispatchCandidate<T extends Pick<ZeusConversationSubmissionRecord, 'status' | 'providerTurnId'> & Partial<Pick<ZeusConversationSubmissionRecord, 'pausedReason' | 'submissionOutcome'>>>(
  submissions: readonly T[],
): T | undefined {
  if (submissions.some(isDispatchBlockingSubmission)) return undefined;
  return submissions.find((submission) => submission.status === 'queued' && !submission.providerTurnId);
}

/** 非阻塞失败提交可以单独恢复，但仍须等待真正阻塞队列的提交。 */
export function canRecoverQueueSubmission(submission: ZeusConversationSubmissionRecord, queue: readonly ZeusConversationSubmissionRecord[]): boolean {
  const head = queue.find((entry) => !isNonBlockingFailedSubmission(entry));
  return head?.id === submission.id || (isNonBlockingFailedSubmission(submission) && (!head || head.status === 'queued'));
}

/**
 * Queue 与 request 的纯 Core mutation。调用方负责把这些同步方法包在自己的 durable
 * transaction 中；本类不保存、不广播，也不触发 Provider 派发。
 */
export class ConversationQueueCoreMutationApplication {
  constructor(
    private readonly options: {
      submissions: ConversationSubmissionRepository;
      execution: ConversationExecutionRepository;
      requests: ConversationServerRequestRepository;
      /** 重试以持久发送证据为准，不能只凭没有轮次编号判断未发送。 */
      commandDeliveries: CommandDeliveryRepository;
      now(): string;
      snapshot(conversationId: string): unknown;
    },
  ) {}

  /** 原子替换正文和已授权附件，省略附件字段时沿用原列表。 */
  update(input: { conversationId: string; submissionId: string; content: string; attachments?: NativeConversationAttachmentInput[] }): unknown {
    const submission = this.requireOwnedSubmission(input.conversationId, input.submissionId);
    if (planControlModeForSubmission(submission)) throw mutationError('ZEUS_PLAN_CONTROL_SUBMISSION_IMMUTABLE', 'Plan control submissions cannot be edited.');
    if (!isQueueMemberStatus(submission.status) || submission.providerTurnId) {
      throw mutationError('ZEUS_NATIVE_SUBMISSION_NOT_EDITABLE', 'Only queued, paused, or failed submissions can be edited.');
    }
    const persisted = parseJsonRecord(submission.inputJson);
    if (isRecord(persisted.taskPushLayout) || persisted.internalOperation === true || typeof persisted.requestAnswerId === 'string') {
      throw mutationError('ZEUS_NATIVE_SUBMISSION_NOT_EDITABLE', 'Structured internal submissions cannot be edited as plain text.');
    }
    const persistedText = persisted.text;
    if (typeof persistedText !== 'string') throw mutationError('ZEUS_NATIVE_PERSISTED_STATE_INVALID', 'Persisted submission text is invalid.');
    const previousText = persistedText.trim();
    const browserComments = Array.isArray(persisted.browserComments) ? persisted.browserComments : [];
    const conversationContext = isRecord(persisted.conversationContext) ? persisted.conversationContext : null;
    const hasStructuredSuffix = browserComments.length > 0 || Boolean(conversationContext);
    const previousComposerDraft = typeof persisted.composerDraft === 'string' ? persisted.composerDraft.trim() : null;
    const previousDisplayText = typeof persisted.displayText === 'string' ? persisted.displayText.trim() : null;
    const automaticStructuredSummary =
      browserComments.length > 0
        ? `Browser comments (${browserComments.length})`
        : conversationContext && Array.isArray(conversationContext.codeComments) && conversationContext.codeComments.length > 0
          ? `Code comments (${conversationContext.codeComments.length})`
          : conversationContext && Array.isArray(conversationContext.responseAnnotations) && conversationContext.responseAnnotations.length > 0
            ? `Response annotations (${conversationContext.responseAnnotations.length})`
            : null;
    const previousDraft = previousComposerDraft ?? previousDisplayText;
    let preservedSuffix = '';
    if (previousDraft !== null) {
      if (!previousDraft) preservedSuffix = previousText;
      else if (previousText === previousDraft) preservedSuffix = '';
      else if (previousText.startsWith(`${previousDraft}\n\n`)) preservedSuffix = previousText.slice(previousDraft.length + 2);
      else if (previousComposerDraft === null && hasStructuredSuffix && previousDisplayText === automaticStructuredSummary) preservedSuffix = previousText;
      else throw mutationError('ZEUS_NATIVE_PERSISTED_STATE_INVALID', 'Persisted submission text no longer matches its composer draft.');
    } else if (hasStructuredSuffix) {
      throw mutationError('ZEUS_NATIVE_PERSISTED_STATE_INVALID', 'Structured submission composer metadata is unavailable.');
    }
    const nextComposerDraft = input.content.trim();
    const nextProviderText = [nextComposerDraft, preservedSuffix].filter(Boolean).join('\n\n');
    /** 空数组清空附件；旧调用省略字段时不丢失原附件。 */
    const attachments = input.attachments ?? (Array.isArray(persisted.attachments) ? persisted.attachments : []);
    if (!nextProviderText && attachments.length === 0 && !hasStructuredSuffix) throw mutationError('ZEUS_INVALID_CONVERSATION_MESSAGE', '消息需要包含正文或附件。', 400);
    /** 结构化答案保留原题归属，移除或换位后只重映射仍存在的附件。 */
    const questionAnswer = isRecord(persisted.questionAnswer) ? { ...persisted.questionAnswer } : null;
    if (questionAnswer && isRecord(questionAnswer.answerAttachmentIndices) && input.attachments !== undefined) {
      /** 历史索引对应原列表，新增附件作为消息补充，不擅自分配到题目。 */
      const previousAttachments = Array.isArray(persisted.attachments) ? persisted.attachments : [];
      questionAnswer.answerAttachmentIndices = Object.fromEntries(
        Object.entries(questionAnswer.answerAttachmentIndices).map(([id, indices]) => [
          id,
          Array.isArray(indices)
            ? indices.flatMap((index) => {
                /** 只保留具有同一受信引用的附件，不按文件名猜测身份。 */
                const previous = previousAttachments[index];
                /** 原索引只能指向新列表中的同一资源。 */
                const position = isRecord(previous) ? attachments.findIndex((attachment) => attachment.localPath === previous.localPath && attachment.uploadRef === previous.uploadRef) : -1;
                return position >= 0 ? [position] : [];
              })
            : [],
        ]),
      );
    }
    /** 摘要、实际发送内容和附件在同一 replacement 中持久化；清空附言时保留结构化摘要避免回退成内部提示词。 */
    const nextDisplayText = nextComposerDraft || (automaticStructuredSummary ?? '');
    const next = { ...persisted, text: nextProviderText, composerDraft: nextComposerDraft, displayText: nextDisplayText, attachments, ...(questionAnswer ? { questionAnswer } : {}) };
    this.options.submissions.createReplacement(submission.id, { requestHash: requestHash(next), input: next, reason: 'edit', updatedAt: this.options.now() });
    return this.options.snapshot(input.conversationId);
  }

  /** 取回草稿必须与删除原提交在同一事务内核对未发送证据。 */
  delete(input: { conversationId: string; submissionId: string; returnToDraft?: boolean }): unknown {
    const submission = this.requireOwnedSubmission(input.conversationId, input.submissionId);
    if (planControlModeForSubmission(submission)) throw mutationError('ZEUS_PLAN_CONTROL_SUBMISSION_IMMUTABLE', 'Plan control submissions cannot be deleted.');
    if (submission.providerTurnId) {
      throw mutationError('ZEUS_NATIVE_SUBMISSION_NOT_EDITABLE', 'Submissions that already entered a Provider turn cannot be deleted.');
    }
    const restartInterrupted = isUnsentInterruptedSubmission(this.options.submissions, this.options.commandDeliveries, submission);
    if (!isQueueMemberStatus(submission.status) && !restartInterrupted) {
      throw mutationError('ZEUS_NATIVE_SUBMISSION_NOT_EDITABLE', 'Only queued, paused, or failed submissions can be deleted.');
    }
    if (input.returnToDraft) {
      const persisted = parseJsonRecord(submission.inputJson);
      if (persisted.internalOperation === true || isRecord(persisted.taskPushLayout) || isRecord(persisted.questionAnswer) || typeof persisted.requestAnswerId === 'string') {
        throw mutationError('ZEUS_CONVERSATION_STRUCTURED_SUBMISSION_NOT_DRAFT', '此消息包含结构化操作，不能退回普通草稿。');
      }
      if (!restartInterrupted && !hasUnwrittenSubmissionEvidence(this.options.commandDeliveries, submission, 'turn')) {
        throw mutationError('ZEUS_NATIVE_SUBMISSION_DELIVERY_UNCONFIRMED', '尚未确认这条消息未发送，不能退回草稿。');
      }
    }
    const queuedBeforeDelete = this.queueEntries(input.conversationId);
    const deletedAt = this.options.now();
    this.options.execution.cancelOpenSwitchForSubmission({ conversationId: input.conversationId, submissionId: submission.id, reason: 'submission_deleted', occurredAt: deletedAt });
    this.options.submissions.updateStatus(submission.id, 'deleted', { resolvedAt: deletedAt });
    const remaining = queuedBeforeDelete.filter((entry) => entry.id !== submission.id);
    const hasBlockingHead = remaining.some((entry) => isDispatchBlockingSubmission(entry) || (entry.status === 'paused' && entry.pausedReason !== 'blocked_by_head' && !isNonBlockingFailedSubmission(entry)));
    if (!hasBlockingHead) this.options.execution.resumeQueueBlockedByHead(input.conversationId, deletedAt);
    this.options.submissions.reorderQueued(
      input.conversationId,
      this.queueEntries(input.conversationId).map((entry) => entry.id),
      deletedAt,
    );
    return this.options.snapshot(input.conversationId);
  }

  retry(input: { conversationId: string; submissionId: string }): unknown {
    const submission = this.requireOwnedSubmission(input.conversationId, input.submissionId);
    /** 退出后只有仍保留原输入、且能证明未送达的记录可由用户明确恢复。 */
    const restartInterrupted = isUnsentInterruptedSubmission(this.options.submissions, this.options.commandDeliveries, submission);
    // 多条恢复消息由用户逐条点选；显式选择本身就是越过其他 recovered_unsent 的授权。
    // 其他暂停/失败原因仍必须保持队首闸机，禁止借普通重试绕过真实阻塞。
    if (!restartInterrupted && !canRecoverQueueSubmission(submission, this.queueEntries(input.conversationId)) && submission.pausedReason !== 'recovered_unsent') {
      throw mutationError('ZEUS_NATIVE_QUEUE_HEAD_REQUIRED', '只能重试暂停的队首提交。');
    }
    if ((!restartInterrupted && submission.status !== 'paused' && submission.status !== 'failed') || submission.providerTurnId) {
      throw mutationError('ZEUS_NATIVE_SUBMISSION_NOT_RETRYABLE', '只有 Provider 写入前失败且未产生 turn 的队首可以重试。');
    }
    /** 退出记录的未发送状态已在当前事务内核对原轮次的外发证据。 */
    if (!restartInterrupted && !hasUnwrittenSubmissionEvidence(this.options.commandDeliveries, submission, submission.pausedReason === 'route_switch_failed' || submission.pausedReason === 'preflight_failed' ? 'turn' : undefined)) {
      throw mutationError('ZEUS_NATIVE_SUBMISSION_DELIVERY_UNCONFIRMED', '尚未确认这条消息未发送，不能安全重试。');
    }
    if (submission.pausedReason === 'semantic_route_changed' || submission.pausedReason === 'upgrade_interrupted' || !submission.executionSnapshotId) {
      throw mutationError('ZEUS_NATIVE_SUBMISSION_REROUTE_REQUIRED', '原执行路由已变化或不可恢复，请使用当前输入框模型创建改路由 replacement。');
    }
    const persisted = JSON.parse(submission.inputJson) as unknown;
    const updatedAt = this.options.now();
    if (restartInterrupted) {
      if (isRecord(persisted) && persisted.internalOperation === true) throw mutationError('ZEUS_NATIVE_SUBMISSION_NOT_RETRYABLE', '退出中止的内部操作不能作为消息重试。');
      this.options.execution.cancelOpenSwitchForSubmission({ conversationId: input.conversationId, submissionId: submission.id, reason: 'submission_cancelled', occurredAt: updatedAt });
      this.options.submissions.updateStatus(submission.id, 'failed', { pausedReason: 'recovered_unsent', preserveError: true, updatedAt });
    }
    this.options.submissions.createReplacement(submission.id, { requestHash: requestHash(persisted), input: persisted, reason: 'retry', updatedAt });
    return this.options.snapshot(input.conversationId);
  }

  reorder(input: { conversationId: string; orderedSubmissionIds: string[] }): unknown {
    const queueEntries = this.queueEntries(input.conversationId);
    /** 非阻塞失败提交保留原位置，重排时只检查仍可阻塞队列的提交顺序。 */
    const nonBlockingFailedIds = new Set(queueEntries.filter(isNonBlockingFailedSubmission).map((entry) => entry.id));
    const blockedHead = queueEntries.find((entry) => !nonBlockingFailedIds.has(entry.id));
    if (blockedHead && blockedHead.status !== 'queued' && input.orderedSubmissionIds.find((id) => !nonBlockingFailedIds.has(id)) !== blockedHead.id) {
      throw mutationError('ZEUS_NATIVE_QUEUE_HEAD_BLOCKS_REORDER', '暂停或失败的队首必须先重试、改路由替换或取消，不能通过重排绕过。');
    }
    const controlIds = queueEntries.filter((submission) => planControlModeForSubmission(submission)).map((submission) => submission.id);
    if (controlIds.some((id, index) => input.orderedSubmissionIds[index] !== id)) {
      throw mutationError('ZEUS_PLAN_CONTROL_SUBMISSION_IMMUTABLE', 'Plan control submissions must remain ahead of ordinary queued messages.');
    }
    this.options.submissions.reorderQueued(input.conversationId, input.orderedSubmissionIds, this.options.now());
    return this.options.snapshot(input.conversationId);
  }

  snooze(input: { conversationId: string; requestId: string }): unknown {
    const request = this.options.requests.getById(input.requestId);
    if (!request || request.conversationId !== input.conversationId || request.requestKind !== 'request_user_input' || request.status !== 'pending') {
      throw mutationError('ZEUS_CODEX_SERVER_REQUEST_NOT_FOUND', 'Codex user input request is not pending.', 404);
    }
    this.options.requests.snooze(request.id);
    return { requestId: request.id };
  }

  private requireOwnedSubmission(conversationId: string, submissionId: string): ZeusConversationSubmissionRecord {
    const submission = this.options.submissions.getById(submissionId);
    if (!submission || submission.conversationId !== conversationId) throw mutationError('ZEUS_NATIVE_SUBMISSION_NOT_FOUND', 'Native submission was not found.', 404);
    // 外部写入结果未知时只允许核对，不能由人工操作抹除或替换原提交。
    if (submission.pausedReason === 'outcome_unknown' || submission.submissionOutcome === 'outcome_unknown') throw mutationError('ZEUS_NATIVE_SUBMISSION_OUTCOME_UNKNOWN', '消息是否送达尚未确认，请先检查处理状态。');
    return submission;
  }

  /** 手动重排与内部提升共用仓储给出的可重排队列定义，避免两套名单互相不认账。 */
  private queueEntries(conversationId: string): ZeusConversationSubmissionRecord[] {
    return this.options.submissions.listReorderableByConversation(conversationId);
  }
}

function planControlModeForSubmission(submission: ZeusConversationSubmissionRecord): 'default' | 'plan' | null {
  const origin = parseJsonRecord(submission.inputJson).origin;
  return origin === 'implement_plan' ? 'default' : origin === 'refine_plan' ? 'plan' : null;
}

function parseJsonRecord(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value) as unknown;
  if (!isRecord(parsed)) throw mutationError('ZEUS_NATIVE_PERSISTED_STATE_INVALID', 'Persisted native conversation state is invalid.');
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requestHash(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}

function mutationError(code: string, message: string, statusCode = 409): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(message), { code, statusCode });
}

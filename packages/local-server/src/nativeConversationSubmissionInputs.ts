import { classifyAssistantMessage, emptyConversationContextDraft, parseTaskPushMessageLayout, serializeConversationContext, type ConversationContextDraft } from '@zeus/shared';
import type { AsyncQuestionAnswer } from '@zeus/shared';
import type { TaskPushMessageLayout } from '@zeus/shared';
import {
  isQueueMemberStatus,
  type ConversationPlanActionRepository,
  type ConversationProviderItemRepository,
  type ConversationSubmissionRepository,
  type ConversationTurnRepository,
  type ZeusConversationSubmissionRecord,
} from '@zeus/storage';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { ConversationDispatchContext, NativeConversationAttachmentInput, NativeConversationSkillInput, NativeSubmissionRecoveryKind } from './codexNativeConversationContracts.js';
import { coordinatorError, isRecord, parseJsonRecord, requestHash } from './codexNativeConversationPolicy.js';

/** 用户手动重试从原失败处继续，先核对已完成操作以免重复执行。 */
export const failedTurnRetryPrompt = '请从上次失败的中断处继续完成我的请求。先检查已经完成的操作，避免重复执行。';

/** 所有引导入口共用正式交付判断，后台收尾不能重新开放已经交付的轮次。 */
export function conversationTurnHasCompletedOutput(
  conversationId: string,
  providerTurnId: string,
  repositories: { turns: ConversationTurnRepository; providerItems: ConversationProviderItemRepository; planActions: ConversationPlanActionRepository },
): boolean {
  /** 恢复入口可能携带本地轮次身份，必须同时核对 Provider 身份。 */
  const turn = repositories.turns.listByConversation(conversationId).find((candidate) => candidate.providerTurnId === providerTurnId || candidate.id === providerTurnId);
  /** 实施请求保留历史计划的正式归属，过程计划仍不关闭引导窗口。 */
  const formalPlanItemIds = new Set(repositories.planActions.listByConversation(conversationId).map((request) => request.planItemId));
  return repositories.providerItems.listByConversation(conversationId).some((item) => {
    /** 同会话的其他历史输出不能关闭当前引导窗口。 */
    const belongsToTurn = item.providerTurnId === providerTurnId || (turn ? item.turnId === turn.id : false);
    /** 正式计划工具已完成时，不能等待稍后建立实施请求才关闭引导。 */
    const payload = parseJsonRecord(item.payloadJson);
    return (
      belongsToTurn &&
      item.status === 'completed' &&
      item.textContent.trim().length > 0 &&
      ((item.itemType === 'agentMessage' && classifyAssistantMessage(payload, item.phase) === 'final') || (item.itemType === 'plan' && payload.formalPlan === true) || formalPlanItemIds.has(item.id))
    );
  });
}

export interface PersistedSubmissionInput {
  /** 绑定原始异步问题，沿用现有提交及确认链路。 */
  questionAnswer?: AsyncQuestionAnswer;
  text: string;
  requestedServiceTier?: string | null;
  serviceTierDowngrade?: {
    reason: 'model_unsupported' | 'app_server_rejected' | 'provider_reported_standard';
    actualServiceTier: string | null;
  };
  composerDraft?: string;
  attachments?: NativeConversationAttachmentInput[];
  browserComments?: Record<string, unknown>[];
  browserCommentContent?: string;
  conversationContext?: Record<string, unknown>;
  context: ConversationDispatchContext;
  displayText?: string;
  origin?: 'implement_plan' | 'refine_plan';
  planItemId?: string;
  delivery?: 'queue' | 'steer_now';
  expectedTurnId?: string | null;
  taskPushLayout?: TaskPushMessageLayout;
  internalOperation?: boolean;
  requestAnswerId?: string;
  recoveryKind?: NativeSubmissionRecoveryKind;
  goalObjective?: string;
  skill?: NativeConversationSkillInput;
  /** 当前提交完整的显式 Skill 选择；旧单项记录只在读取入口归一化。 */
  skills?: NativeConversationSkillInput[];
  /** 用户显式指定电脑操作的意图；能力授权由全局开关决定。 */
  computerUseRequested?: boolean;
}

export function readNativeSubmissionRecoveryKind(submission: ZeusConversationSubmissionRecord, input = parseJsonRecord(submission.inputJson)): NativeSubmissionRecoveryKind | null {
  if (input.recoveryKind === 'interaction_response') return 'interaction_response';
  // 0.3.72 等旧版本没有持久化 recoveryKind；只按该内部幂等键识别未进入 Provider turn 的历史续接。
  return submission.idempotencyKey.startsWith('interaction-recovery-response:') ? 'interaction_response' : null;
}

export function readNativeSubmissionTaskPushLayout(submission: ZeusConversationSubmissionRecord): TaskPushMessageLayout | null {
  const value = parseJsonRecord(submission.inputJson).taskPushLayout;
  if (value === undefined) return null;
  const layout = parseTaskPushMessageLayout(value);
  if (!layout) throw coordinatorError('ZEUS_NATIVE_PERSISTED_STATE_INVALID', 'Persisted task push layout is invalid.');
  return layout;
}

/** 新旧提交共用的资源读取边界；保持用户选择顺序并核对磁盘身份。 */
export function readNativeSubmissionSkills(submission: ZeusConversationSubmissionRecord): NativeConversationSkillInput[] {
  const input = parseJsonRecord(submission.inputJson);
  const values = input.skills ?? (input.skill === undefined ? [] : [input.skill]);
  if (!Array.isArray(values) || values.length > 8) throw coordinatorError('ZEUS_NATIVE_PERSISTED_STATE_INVALID', 'Skill 选择必须为最多 8 项的数组。');
  return values.map(readPersistedSkill);
}

/** 校验一个持久化 Skill，避免模型请求使用未经目录确认的路径。 */
function readPersistedSkill(value: unknown): NativeConversationSkillInput {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    !value.id ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    (value.description !== undefined && (typeof value.description !== 'string' || !value.description.trim())) ||
    typeof value.path !== 'string' ||
    !isAbsolute(value.path)
  ) {
    throw coordinatorError('ZEUS_NATIVE_PERSISTED_STATE_INVALID', 'Persisted Skill selection is invalid.');
  }
  try {
    const canonicalPath = realpathSync(value.path);
    if (!statSync(canonicalPath).isFile()) throw new Error('Skill path is not a file.');
    return {
      id: value.id,
      name: value.name.trim(),
      description: typeof value.description === 'string' ? value.description.trim() : value.name.trim(),
      path: canonicalPath,
    };
  } catch {
    throw coordinatorError('ZEUS_SKILL_NOT_FOUND', `所选 Skill “${value.name}” 已不存在，请重新选择。`);
  }
}

/** 恢复最近一轮完整的显式选择，空数组表示明确清除。 */
export function readNativeConversationSkills(submissions: readonly ZeusConversationSubmissionRecord[]): NativeConversationSkillInput[] {
  for (let index = submissions.length - 1; index >= 0; index -= 1) {
    const input = parseJsonRecord(submissions[index]!.inputJson);
    if (input.skills !== undefined || input.skill !== undefined) return readNativeSubmissionSkills(submissions[index]!);
  }
  return [];
}

/** 队列事件只携带有定义的草稿，旧纯网页批注还原为空字符串。 */
export function projectSubmissionComposerDraft(input: Record<string, unknown>): { composerDraft?: string } {
  if (typeof input.composerDraft === 'string') return { composerDraft: input.composerDraft };
  if (Array.isArray(input.browserComments) && input.browserComments.length && typeof input.text === 'string' && (!input.text.trim() || input.text === input.browserCommentContent)) {
    return { composerDraft: '' };
  }
  return {};
}

/** 两条链路共用批注与引用正文，防止只保存界面元数据却没有交给模型。 */
export function appendConversationResourceContext(prompt: string, browserCommentContent: string | undefined, browserComments: Record<string, unknown>[] | undefined, conversationContext: Record<string, unknown> | undefined): string {
  const browserContext = browserCommentContent?.trim() || (browserComments?.length ? JSON.stringify({ browserComments }) : '');
  /** 来源原文由服务端补充，独立去重以免把客户端已序列化的评论再发送一次。 */
  const draft = conversationContext as unknown as ConversationContextDraft | undefined;
  /** 引用自身沿用原有序列化，来源快照单独追加。 */
  const readableContext = draft ? serializeConversationContext({ responseAnnotations: draft.responseAnnotations, codeComments: draft.codeComments }).trim() : '';
  /** 只有服务端已核实的来源进入模型上下文。 */
  const sourceContext = draft?.sourceConversation ? serializeConversationContext({ ...emptyConversationContextDraft, sourceConversation: draft.sourceConversation }) : '';
  const missingReadableContext = readableContext && !prompt.includes(readableContext) ? readableContext : '';
  return [prompt, browserContext && !prompt.includes(browserContext) ? browserContext : '', missingReadableContext, sourceContext && !prompt.includes(sourceContext) ? sourceContext : ''].filter((part) => part.trim()).join('\n\n');
}

/** 准备阶段完成后解除同会话挂起提交，同步就绪目录与主提交正文，并为即将重新冻结的主提交刷新执行快照。 */
export function releaseHeldConversationSubmissions(input: {
  submissions: ConversationSubmissionRepository;
  conversationId: string;
  context: Record<string, unknown>;
  primarySubmissionId?: string;
  primaryPrompt?: string;
  refreshPrimaryExecutionSnapshot?: boolean;
  updatedAt: string;
}): Map<string, ZeusConversationSubmissionRecord> {
  const replacements = new Map<string, ZeusConversationSubmissionRecord>();
  for (const submission of input.submissions.listByConversation(input.conversationId)) {
    if (submission.providerTurnId || !isQueueMemberStatus(submission.status)) continue;
    const persisted = parseJsonRecord(submission.inputJson);
    if (!isRecord(persisted.context) || persisted.context.holdDispatch !== true) continue;
    const nextContext: Record<string, unknown> = { ...persisted.context, ...input.context };
    delete nextContext.holdDispatch;
    const isPrimary = Boolean(input.primarySubmissionId && submission.id === input.primarySubmissionId);
    const nextInput: Record<string, unknown> = {
      ...persisted,
      ...(isPrimary && input.primaryPrompt !== undefined ? { text: input.primaryPrompt } : {}),
      context: nextContext,
    };
    replacements.set(
      submission.id,
      input.submissions.createReplacement(submission.id, {
        requestHash: requestHash(nextInput),
        input: nextInput,
        reason: 'release_hold',
        clientMessageId: submission.clientMessageId,
        inheritExecutionSnapshot: !(isPrimary && input.refreshPrimaryExecutionSnapshot),
        updatedAt: input.updatedAt,
      }),
    );
  }
  return replacements;
}

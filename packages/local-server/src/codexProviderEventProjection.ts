import { assistantMessageMetadata, classifyAssistantMessage } from '@zeus/shared';
import type { CodexAppServerEvent, CodexThreadGoal } from '@zeus/ai-runtime';
import { calculateCacheHitRate, codexUsageObservationIdentity, parseCanonicalRequestUserInputQuestions, type ConversationResource, type NativeTokenUsageSnapshot } from '@zeus/shared';
import {
  isProviderBlockingTurnFailure,
  projectConversationTurnFailure,
  conversationModelRequestId,
  type ZeusConversationGoalRecord,
  type ZeusConversationItemRecord,
  type ZeusConversationPlanActionRecord,
  type ZeusConversationServerRequestRecord,
  type ZeusConversationSubmissionRecord,
  type ZeusConversationTurnRecord,
  type ZeusConversationWithMessagesRecord,
} from '@zeus/storage';
import { sanitizeConversationItemPayload } from './conversationResources.js';
import { codexProviderEventIdentity, isCodexReadableItemTextDeltaEvent } from './codexProviderEventFlow.js';
import { interruptedQueueSubmissions } from './codexNativeRunStateProjection.js';
import type {
  ConversationDispatchContext,
  CreateCodexNativeConversationCoordinatorOptions,
  NativeAcceptedOperation,
  NativeConversationRunState,
  NativeTurnCommandExecutor,
  NativeTurnResult,
  RespondNativeRequestInput,
} from './codexNativeConversationContracts.js';
import type { CodexModelRequestTimingTracker } from './codexModelRequestTiming.js';
import type { NativeUserMessageProjection } from './codexNativeUserMessageProjection.js';
import type { CodexRolloutRequestUserInputRecovery } from './codexRolloutRequestUserInput.js';
import {
  canAutoApproveCodexRequest,
  completedItemProjection,
  commandTerminationProjection,
  coordinatorError,
  hasAuditableFileApprovalTarget,
  hasSecretQuestion,
  integerValue,
  isRecord,
  isProviderResponseStreamDisconnected,
  isToolResultItem,
  itemText,
  itemTypeFromMethod,
  itemTypeFromValue,
  liveProgressProjection,
  nativePendingRequestProjection,
  normalizeTurnPlan,
  parseJsonRecord,
  phaseFromItem,
  providerEventReceipt,
  providerItemIdFrom,
  providerTimestamp,
  providerTurnFailure,
  providerTurnFailureRecord,
  providerTurnIdFrom,
  providerTurnTerminalStatus,
  providerTurnUserClientId,
  reasoningSummaryProjection,
  replayResolvedRequest,
  requestKindFromMethod,
  requireNumber,
  requireString,
  serializeError,
  tokenUsageBreakdown,
} from './codexNativeConversationPolicy.js';
import { codexMcpStartupNotification, compactLargeToolPayload, compactNewCommandOutput, LARGE_TOOL_PAYLOAD_COMPACT_BYTES } from './conversationStorageCompaction.js';

export interface CodexProviderEventProjectionDependencies {
  options: CreateCodexNativeConversationCoordinatorOptions;
  closed: boolean;
  contexts: Map<string, ConversationDispatchContext>;
  failedTurnResults: Map<string, Error & { code: string }>;
  modelRequestTiming: CodexModelRequestTimingTracker;
  runStates: Map<string, NativeConversationRunState>;

  clearAutoResolutionTimer(requestId: string): void;

  contextFromConversation(conversation: ZeusConversationWithMessagesRecord): ConversationDispatchContext;

  contextFromSubmission(submission: ZeusConversationSubmissionRecord): ConversationDispatchContext;

  drainQueuedSubmissions(): Promise<void>;

  ensurePlanImplementationRequest(
    conversationId: string,
    turn: ZeusConversationTurnRecord,
    submission: ZeusConversationSubmissionRecord | undefined,
    timestamp: string,
    recoveredPlanItem?: ZeusConversationItemRecord | null,
  ): ZeusConversationPlanActionRecord | null;

  executeTurnCommand: NativeTurnCommandExecutor;

  failInvalidInteractionAuthority(input: {
    conversation: ZeusConversationWithMessagesRecord;
    threadId: string;
    providerTurnId: string | null;
    turn: ZeusConversationTurnRecord | undefined;
    request: Pick<ZeusConversationServerRequestRecord, 'id' | 'status' | 'createdAt' | 'transportGenerationId'>;
    error: Record<string, unknown>;
    timestamp: string;
  }): Promise<Record<string, unknown>>;

  flushScheduledPersist(): Promise<void>;

  hasProcessedProviderEvent(event: CodexAppServerEvent, identity: string): boolean;

  maintainProviderReceiptGenerations(generationId: string): void;
  markScheduledPersistDirty(): void;

  persistProviderUserMessage(
    conversation: ZeusConversationWithMessagesRecord,
    itemPayload: Record<string, unknown>,
    projection: NativeUserMessageProjection,
    providerTurnId: string,
    providerThreadId: string,
    providerItemId: string,
    createdAt: string,
  ): string | null;

  persistProviderReportedServiceTierDowngrade(conversationId: string, submission: ZeusConversationSubmissionRecord, context: ConversationDispatchContext, actualServiceTier: string | null): void;

  projectGoal(conversationId: string, goal: CodexThreadGoal, providerTurnId: string | null, occurredAt: string): ZeusConversationGoalRecord;

  projectProcessItem(input: {
    conversationId: string;
    turnId: string;
    threadId: string;
    providerItemId: string;
    itemType: string;
    status: 'in_progress' | 'completed' | 'failed';
    payload: Record<string, unknown>;
    text: string;
    occurredAt: string;
  }): void;

  projectProviderUserMessage(
    conversation: ZeusConversationWithMessagesRecord,
    turn: ZeusConversationTurnRecord,
    itemPayload: Record<string, unknown>,
    providerContent: string,
    providerItemId: string,
    observedAt: string,
  ): NativeUserMessageProjection | null;

  reconcileTerminalTurnSubmissions(
    conversation: ZeusConversationWithMessagesRecord,
    turn: ZeusConversationTurnRecord,
    timestamp: string,
    failure?: unknown,
  ): {
    primarySubmission: ZeusConversationSubmissionRecord | undefined;
    recoveryRequired: ZeusConversationSubmissionRecord[];
    reconciledCount: number;
  };

  recoverExternalRequestUserInputAnswer(
    conversation: ZeusConversationWithMessagesRecord,
    request: ZeusConversationServerRequestRecord,
    resolvedAt: string,
  ): Promise<{ request: ZeusConversationServerRequestRecord; recovery: CodexRolloutRequestUserInputRecovery }>;

  recoverExternallyResolvedRequestUserInputAnswers(conversation: ZeusConversationWithMessagesRecord, providerTurnId?: string): Promise<number>;

  /** 回复流断开后只读核对 Provider 权威状态，不自动重放原轮次。 */
  recoverProviderStreamFailure(conversationId: string, providerThreadId: string, providerTurnId: string): void;
  /** 同步 Codex 原生重试进度，不中断或重发轮次。 */
  reportProviderConnectionRetry(conversationId: string, providerThreadId: string, providerTurnId: string, error: Record<string, unknown>): void;
  /** 真实输出或原生终态结束同轮连接提示。 */
  finishProviderConnectionRetry(conversationId: string, providerThreadId: string, providerTurnId: string): void;

  rejectTurnResultWaiters(key: string, error: Error): void;

  resolveTurnResult(result: NativeTurnResult): void;

  rememberProcessedProviderEvent(event: CodexAppServerEvent, identity: string): void;

  respondToRequest(input: RespondNativeRequestInput): Promise<NativeAcceptedOperation>;

  scheduleAutoResolution(request: ZeusConversationServerRequestRecord): void;

  scheduleExternalAnswerRecovery(conversationId: string, requestId: string, attempt?: number): void;

  schedulePersist(): void;

  submissionPresentation(conversationId: string, turn: ZeusConversationTurnRecord, itemPayload: Record<string, unknown>): Record<string, unknown>;

  syncItemResources(conversation: ZeusConversationWithMessagesRecord, turn: ZeusConversationTurnRecord, item: ZeusConversationItemRecord, payload: Record<string, unknown>, text: string, timestamp: string): ConversationResource[];
}

export async function projectCodexProviderEvent(dependencies: CodexProviderEventProjectionDependencies, event: CodexAppServerEvent, receiptEvents: readonly CodexAppServerEvent[] = [event]): Promise<void> {
  const {
    clearAutoResolutionTimer,
    closed,
    contextFromConversation,
    contextFromSubmission,
    contexts,
    drainQueuedSubmissions,
    ensurePlanImplementationRequest,
    executeTurnCommand,
    failInvalidInteractionAuthority,
    failedTurnResults,
    flushScheduledPersist,
    hasProcessedProviderEvent,
    maintainProviderReceiptGenerations,
    markScheduledPersistDirty,
    options,
    modelRequestTiming,
    persistProviderUserMessage,
    persistProviderReportedServiceTierDowngrade,
    projectGoal,
    projectProcessItem,
    projectProviderUserMessage,
    reconcileTerminalTurnSubmissions,
    recoverExternalRequestUserInputAnswer,
    recoverExternallyResolvedRequestUserInputAnswers,
    recoverProviderStreamFailure,
    reportProviderConnectionRetry,
    finishProviderConnectionRetry,
    rejectTurnResultWaiters,
    resolveTurnResult,
    rememberProcessedProviderEvent,
    respondToRequest,
    runStates,
    scheduleAutoResolution,
    scheduleExternalAnswerRecovery,
    schedulePersist,
    submissionPresentation,
    syncItemResources,
  } = dependencies;
  /** MCP 启动通知是初始化诊断，不产生会话事实或补拉事件。 */
  if (closed || event.method === codexMcpStartupNotification) return;
  const identity = codexProviderEventIdentity(event);
  if (hasProcessedProviderEvent(event, identity)) return;
  const params: Record<string, unknown> = isRecord(event.params) ? event.params : {};
  const threadId = typeof params.threadId === 'string' ? params.threadId : null;
  const eventSegment = threadId ? options.execution.segmentByNativeSession(threadId) : undefined;
  const conversation = threadId ? (options.conversations.getByProviderThreadId(threadId) ?? (eventSegment ? options.conversations.getById(eventSegment.conversationId) : undefined)) : undefined;
  if (eventSegment?.state === 'sealed') {
    /** sealed 分段只能收口自己已经拥有的轮次，不能重新绑定当前 Provider、队列或运行态。 */
    const sealedProviderTurnId = providerTurnIdFrom(params);
    /** Provider thread 与 turn 双重身份防止旧分段终态误写当前轮次。 */
    const sealedTurn = threadId && sealedProviderTurnId ? options.turns.getByProvider(threadId, sealedProviderTurnId) : undefined;
    if (event.method === 'turn/completed' && conversation && threadId && sealedProviderTurnId && sealedTurn) {
      /** 重放终态只补收回执，不重复发布完成事件。 */
      const alreadyTerminal = sealedTurn.status === 'completed' || sealedTurn.status === 'interrupted' || sealedTurn.status === 'failed';
      /** 终态必须先持久化再发布，避免客户端在提交落盘前回读旧状态。 */
      let sealedCompletionPayload: Record<string, unknown> | null = null;
      /** 只有提交状态实际收口时才刷新队列。 */
      let sealedQueueChanged = false;
      if (!alreadyTerminal) {
        /** 迟到终态沿用普通事件的 Provider 状态映射，但不触碰当前分段。 */
        const terminalStatus = providerTurnTerminalStatus(params);
        /** 失败详情只归属旧轮次及其提交记录。 */
        const failure = terminalStatus === 'failed' ? providerTurnFailure(params, sealedProviderTurnId) : null;
        /** 旧轮次终止后释放自己的请求计时，不影响当前 thread 的请求。 */
        modelRequestTiming.clear(conversation.id, sealedTurn.id);
        /** 精确关闭旧轮次，解除侧栏、Composer 与过程摘要对历史运行态的依赖。 */
        const terminalTurn = options.turns.upsert({
          ...sealedTurn,
          status: terminalStatus,
          ...(failure ? { error: providerTurnFailureRecord(params, failure) } : {}),
          completedAt: event.receivedAt,
          updatedAt: event.receivedAt,
        });
        /** 只收口实际投递到该 Provider turn 的提交，不推进当前队列。 */
        const terminalReconciliation = reconcileTerminalTurnSubmissions(conversation, terminalTurn, event.receivedAt, failure ? providerTurnFailureRecord(params, failure) : undefined);
        /** 等待旧轮次结果的内部调用仍应收到真实终态。 */
        const resultKey = `${conversation.id}:${sealedProviderTurnId}`;
        if (failure) {
          failedTurnResults.set(resultKey, failure);
          rejectTurnResultWaiters(resultKey, failure);
        } else {
          /** 最终正文已经由同一旧 thread 的消息事件持久化；这里仅读取，不接纳迟到正文。 */
          const answer = [...(options.conversations.getById(conversation.id)?.messages ?? [])].reverse().find((message) => message.providerTurnId === sealedProviderTurnId && message.role === 'assistant')?.content ?? '';
          resolveTurnResult({
            conversationId: conversation.id,
            providerThreadId: threadId,
            providerTurnId: sealedProviderTurnId,
            status: terminalStatus === 'interrupted' ? 'interrupted' : 'completed',
            answer,
          });
        }
        sealedCompletionPayload = {
          conversationId: conversation.id,
          projectId: conversation.projectId,
          providerThreadId: threadId,
          providerTurnId: sealedProviderTurnId,
          status: terminalStatus,
          completedAt: event.receivedAt,
          ...(failure ? { error: projectConversationTurnFailure(providerTurnFailureRecord(params, failure)) } : {}),
          hasUnreadAttention: options.conversations.getById(conversation.id)?.attentionUnread === true,
          notificationEligible: false,
          generationId: event.generationId,
          sequence: event.sequence,
        };
        sealedQueueChanged = terminalReconciliation.reconciledCount > 0;
      }
      for (const receiptEvent of receiptEvents) {
        const receiptIdentity = codexProviderEventIdentity(receiptEvent);
        options.receipts.record(providerEventReceipt(receiptEvent, receiptIdentity));
        maintainProviderReceiptGenerations(receiptEvent.generationId);
        rememberProcessedProviderEvent(receiptEvent, receiptIdentity);
      }
      await options.db.save();
      if (sealedCompletionPayload) options.broadcast('conversation.turn.completed', sealedCompletionPayload);
      if (sealedQueueChanged) {
        options.broadcast('conversation.queue.changed', {
          conversationId: conversation.id,
          providerThreadId: conversation.providerThreadId,
        });
      }
      return;
    }
    options.execution.persistWarning({
      conversationId: eventSegment.conversationId,
      warningKind: 'late_external_activity',
      payload: { segmentId: eventSegment.id, providerThreadId: threadId, method: event.method, receivedAt: event.receivedAt },
      occurredAt: event.receivedAt,
    });
    for (const receiptEvent of receiptEvents) {
      const receiptIdentity = codexProviderEventIdentity(receiptEvent);
      options.receipts.record(providerEventReceipt(receiptEvent, receiptIdentity));
      maintainProviderReceiptGenerations(receiptEvent.generationId);
      rememberProcessedProviderEvent(receiptEvent, receiptIdentity);
    }
    await options.db.save();
    options.broadcast('conversation.warning.changed', {
      conversationId: eventSegment.conversationId,
      warningKind: 'late_external_activity',
    });
    return;
  }
  let broadcast: { type: string; payload: Record<string, unknown> } | null = null;
  let drainAfterTurn = false;
  let queueChangedAfterTurn = false;
  let sessionMetricsChanged = false;
  let createdPlanImplementationRequest: ZeusConversationPlanActionRecord | null = null;
  /** 当前事件需要在耐久失败记录发布后启动的只读连接恢复。 */
  let providerStreamRecovery: { conversationId: string; providerThreadId: string; providerTurnId: string } | null = null;

  function broadcastLinkedFileApprovalChanges(providerItemId: string, providerTurnId: string): void {
    if (!conversation) return;
    const linkedRequests = options.requests.listPendingByConversation(conversation.id).filter((request) => request.requestKind === 'file' && parseJsonRecord(request.payloadJson).itemId === providerItemId);
    if (linkedRequests.length === 0) return;
    const approvalContext = contexts.get(conversation.id) ?? contextFromConversation(conversation);
    for (const request of linkedRequests) {
      options.broadcast('conversation.request.changed', {
        conversationId: conversation.id,
        requestId: request.id,
        requestKind: request.requestKind,
        providerTurnId,
        request: nativePendingRequestProjection(request, {
          conversation,
          projectRoot: approvalContext.projectLocalPath,
          providerItems: options.providerItems,
          transcripts: options.transcripts,
        }),
      });
    }
  }

  if (conversation && threadId && event.method.endsWith('/delta') && typeof params.delta === 'string' && params.delta.trim()) {
    /** 去重和线程校验后的真实输出结束同轮连接提示。 */
    const providerTurnId = providerTurnIdFrom(params);
    if (providerTurnId) finishProviderConnectionRetry(conversation.id, threadId, providerTurnId);
  }
  if (event.method === 'error' && params.willRetry === true && conversation && threadId) {
    /** 错误必须绑定官方 thread 与 turn，不能从当前页面猜测运行身份。 */
    const providerTurnId = providerTurnIdFrom(params);
    if (providerTurnId && isRecord(params.error)) reportProviderConnectionRetry(conversation.id, threadId, providerTurnId, params.error);
  } else if (event.method === 'thread/goal/updated' && conversation && threadId) {
    const goal = await options.manager.readThreadGoal({ threadId });
    if (goal) projectGoal(conversation.id, goal, typeof params.turnId === 'string' ? params.turnId : null, event.receivedAt);
  } else if (event.method === 'thread/goal/cleared' && conversation && threadId) {
    const cleared = options.goals.clear({
      conversationId: conversation.id,
      providerThreadId: threadId,
      occurredAt: event.receivedAt,
    });
    if (cleared)
      options.broadcast('conversation.goal.cleared', {
        conversationId: conversation.id,
        cleared: true,
        timeline: options.goals.listEvents(conversation.id),
      });
  } else if (event.method === 'serverRequest/resolved') {
    const providerRequestId = typeof params.requestId === 'string' || typeof params.requestId === 'number' ? params.requestId : null;
    if (providerRequestId === null) throw coordinatorError('ZEUS_NATIVE_PROVIDER_EVENT_INVALID', 'Codex serverRequest/resolved omitted requestId.');
    const request = options.requests.getByProvider(event.generationId, providerRequestId);
    if (request?.status === 'pending') {
      const durableConversation = options.conversations.getById(request.conversationId);
      if (durableConversation) {
        clearAutoResolutionTimer(request.id);
        const recovered = request.requestKind === 'request_user_input' ? await recoverExternalRequestUserInputAnswer(durableConversation, request, event.receivedAt) : null;
        const resolvedRequest =
          recovered?.recovery.status === 'found'
            ? recovered.request
            : options.requests.resolveExternally(request.id, {
                source: 'provider',
                resolvedAt: event.receivedAt,
                ...(recovered ? { answerRecovery: recovered.recovery.reason } : {}),
              });
        if (recovered && recovered.recovery.status !== 'found' && recovered.recovery.reason === 'answer_output_missing') scheduleExternalAnswerRecovery(durableConversation.id, request.id);
        const turn = request.turnId ? options.turns.getById(request.turnId) : undefined;
        if (turn?.providerTurnId) {
          const nextPending = options.requests.listByConversation(durableConversation.id).find((candidate) => candidate.turnId === turn.id && candidate.status === 'pending' && options.manager.hasGeneration(candidate.transportGenerationId));
          if (nextPending) {
            options.turns.upsert({ ...turn, status: 'waiting', updatedAt: event.receivedAt });
            options.conversations.bindProvider(durableConversation.id, {
              providerId: 'codex',
              providerThreadId: turn.providerThreadId,
              providerModel: durableConversation.providerModel,
              providerState: 'waiting',
            });
            runStates.set(durableConversation.id, {
              type: 'waiting',
              turnId: turn.providerTurnId,
              requestId: nextPending.id,
              reason: nextPending.requestKind === 'request_user_input' ? 'user_input' : 'approval',
            });
          } else {
            options.turns.upsert({ ...turn, status: 'running', updatedAt: event.receivedAt });
            options.conversations.bindProvider(durableConversation.id, {
              providerId: 'codex',
              providerThreadId: turn.providerThreadId,
              providerModel: durableConversation.providerModel,
              providerState: 'active',
            });
            runStates.set(durableConversation.id, { type: 'active', turnId: turn.providerTurnId, phase: 'prework' });
          }
        }
        broadcast = {
          type: 'conversation.request.resolved',
          payload: {
            conversationId: durableConversation.id,
            requestId: request.id,
            requestKind: request.requestKind,
            resolvedBy: 'provider',
            answerAvailability: recovered?.recovery.status === 'found' ? 'complete' : request.requestKind === 'request_user_input' ? 'unavailable' : 'not_applicable',
            request: nativePendingRequestProjection(resolvedRequest),
          },
        };
      }
    }
  } else if (event.method === 'transport/server_request_identity_conflict' && event.requestId !== undefined) {
    const request = options.requests.getByProvider(event.generationId, event.requestId);
    if (request?.status === 'pending') {
      const durableConversation = options.conversations.getById(request.conversationId);
      const turn = request.turnId ? options.turns.getById(request.turnId) : undefined;
      const durableThreadId = durableConversation?.providerThreadId ?? turn?.providerThreadId ?? threadId;
      const providerTurnId = turn?.providerTurnId ?? providerTurnIdFrom(params);
      if (durableConversation && durableThreadId) {
        const recoveryError = await failInvalidInteractionAuthority({
          conversation: durableConversation,
          threadId: durableThreadId,
          providerTurnId,
          turn,
          request,
          error: {
            error: 'ZEUS_CODEX_SERVER_REQUEST_IDENTITY_CONFLICT',
            message: 'The provider reused one generation-scoped request identity with conflicting method or payload authority.',
            recoveryRequired: false,
            generationId: event.generationId,
            providerRequestId: event.requestId,
            originalMethod: params.originalMethod,
            receivedMethod: params.receivedMethod,
          },
          timestamp: event.receivedAt,
        });
        options.broadcast('conversation.request.resolved', {
          conversationId: durableConversation.id,
          requestId: request.id,
          providerTurnId,
          generationId: event.generationId,
          sequence: event.sequence,
        });
        broadcast = {
          type: 'conversation.native.error',
          payload: {
            conversationId: durableConversation.id,
            providerThreadId: durableThreadId,
            providerTurnId,
            requestId: request.id,
            ...recoveryError,
          },
        };
      }
    }
  } else if (event.method === 'turn/started' && conversation && threadId) {
    const providerTurn = isRecord(params.turn) ? params.turn : params;
    const providerTurnId = providerTurnIdFrom(params);
    if (!providerTurnId) return;
    const timestamp = providerTimestamp(providerTurn.startedAt, event.receivedAt);
    const submissions = options.submissions.listByConversation(conversation.id);
    const providerClientId = providerTurnUserClientId(providerTurn);
    const existingTurn = options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId);
    const providerMatchedSubmission = providerClientId ? submissions.find((candidate) => candidate.clientMessageId === providerClientId) : undefined;
    const existingOwnedSubmission = existingTurn?.clientSubmissionId ? submissions.find((candidate) => candidate.id === existingTurn.clientSubmissionId) : undefined;
    const matchedSubmission = providerMatchedSubmission ?? existingOwnedSubmission;
    const existingTerminal = existingTurn?.status === 'completed' || existingTurn?.status === 'interrupted' || existingTurn?.status === 'failed';
    const turn =
      existingTerminal && existingTurn
        ? existingTurn
        : options.turns.upsert({
            ...(existingTurn ? { id: existingTurn.id } : {}),
            conversationId: conversation.id,
            providerThreadId: threadId,
            providerTurnId,
            clientSubmissionId: existingTurn ? existingTurn.clientSubmissionId : (providerMatchedSubmission?.id ?? null),
            status: 'running',
            startedAt: existingTurn?.startedAt ?? timestamp,
            completedAt: null,
            createdAt: existingTurn?.createdAt ?? timestamp,
            updatedAt: event.receivedAt,
          });
    // 迟到的 started 事件不能把已经终态的轮次和会话重新激活。
    if (!existingTerminal) {
      if (matchedSubmission && (matchedSubmission.status === 'dispatching' || matchedSubmission.status === 'queued')) {
        options.submissions.updateStatus(matchedSubmission.id, 'active', { providerTurnId, dispatchedAt: timestamp });
      }
      const checkpoint = options.syncCheckpoints.getByConversation(conversation.id);
      if (checkpoint) {
        if (checkpoint.providerThreadId === threadId) {
          options.syncCheckpoints.advance({
            conversationId: conversation.id,
            providerThreadId: threadId,
            lastSyncedTurnId: providerTurnId,
            timestamp: event.receivedAt,
          });
        } else {
          // sealed 分段已在函数入口拦截；抵达这里的不同线程只能是刚提升的 current 分段。
          options.syncCheckpoints.rebind({
            conversationId: conversation.id,
            providerThreadId: threadId,
            baselineTurnId: providerTurnId,
            timestamp: event.receivedAt,
          });
        }
      } else {
        options.syncCheckpoints.initialize({
          conversationId: conversation.id,
          providerThreadId: threadId,
          baselineTurnId: providerTurnId,
          timestamp: event.receivedAt,
        });
      }
      options.conversations.bindProvider(conversation.id, { providerId: 'codex', providerThreadId: threadId, providerModel: conversation.providerModel, providerState: 'active' });
      runStates.set(conversation.id, { type: 'active', turnId: providerTurnId, phase: 'prework' });
      /** 队列会预建持久轮次；是否已有数据库记录不能决定 Renderer 是否收到开始通知。 */
      broadcast = {
        type: 'conversation.turn.started',
        payload: {
          conversationId: conversation.id,
          projectId: conversation.projectId,
          providerThreadId: threadId,
          providerTurnId,
          ...(turn.clientSubmissionId ? { submissionId: turn.clientSubmissionId } : {}),
          status: 'running',
          startedAt: turn.startedAt ?? timestamp,
        },
      };
    }
  } else if (event.method === 'turn/plan/updated' && conversation && threadId) {
    const providerTurnId = providerTurnIdFrom(params);
    if (!providerTurnId) return;
    const turn = options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId);
    if (!turn) return;
    const plan = normalizeTurnPlan(params);
    options.turns.updatePlan(turn.id, plan, event.receivedAt);
    broadcast = {
      type: 'conversation.turn.plan.updated',
      payload: {
        conversationId: conversation.id,
        projectId: conversation.projectId,
        providerThreadId: threadId,
        providerTurnId,
        plan,
      },
    };
  } else if (event.method === 'turn/diff/updated' && conversation && threadId && options.changeSets) {
    const providerTurnId = providerTurnIdFrom(params);
    const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
    if (!providerTurnId || !turn || typeof params.diff !== 'string') return;
    options.changeSets.updateUnifiedDiff({
      conversation,
      turn,
      diff: params.diff,
      timestamp: event.receivedAt,
    });
  } else if (event.method === 'turn/completed' && conversation && threadId) {
    const providerTurnId = providerTurnIdFrom(params);
    if (!providerTurnId) return;
    const turn = options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId);
    if (!turn) return;
    await recoverExternallyResolvedRequestUserInputAnswers(conversation, providerTurnId);
    // 历史核对可能已保存终态，重复结束事件仍须清除同轮连接提示。
    finishProviderConnectionRetry(conversation.id, threadId, providerTurnId);
    if (turn.status === 'completed' || turn.status === 'interrupted' || turn.status === 'failed') return;
    /** 原生重试耗尽、用户停止和正常完成都保留 Provider 的真实终态。 */
    const terminalStatus = providerTurnTerminalStatus(params);
    const interrupted = terminalStatus === 'interrupted';
    const failed = terminalStatus === 'failed';
    const timestamp = event.receivedAt;
    modelRequestTiming.clear(conversation.id, turn.id);
    sessionMetricsChanged = true;
    /** 失败内容直接来自原生轮次，不能用重连进度覆盖最终原因。 */
    const failure = failed ? providerTurnFailure(params, providerTurnId) : null;
    /** 同一份官方失败记录同时驱动落库、展示和会话阻塞判断。 */
    const failureRecord = failure ? providerTurnFailureRecord(params, failure) : undefined;
    /** 外部服务类错误暂停会话；本地 Runtime 与工具错误仍保持真实失败。 */
    const providerBlocked = failureRecord ? isProviderBlockingTurnFailure(failureRecord) : false;
    if (failure && isProviderResponseStreamDisconnected(failure)) {
      providerStreamRecovery = { conversationId: conversation.id, providerThreadId: threadId, providerTurnId };
    }
    const turnItems = options.providerItems.listByConversation(conversation.id).filter((item) => item.turnId === turn.id);
    const completedTurnItems = turnItems.filter((item) => item.status === 'completed');
    for (const streamedItem of turnItems.filter((item) => item.status === 'in_progress')) {
      // 正常回合结束不代表后台命令结束；停止回合时未完成的命令不得投影为成功。
      if (streamedItem.itemType === 'commandExecution' && !failed && !interrupted) continue;
      const streamedText = streamedItem.textContent.trim();
      const supersedingItem =
        streamedText.length > 0
          ? completedTurnItems.find(
              (candidate) =>
                candidate.itemType === streamedItem.itemType &&
                candidate.phase === streamedItem.phase &&
                candidate.updatedAt > streamedItem.updatedAt &&
                candidate.textContent.trim().length > streamedText.length &&
                candidate.textContent.trim().startsWith(streamedText),
            )
          : undefined;
      const streamedPayload = commandTerminationProjection(parseJsonRecord(streamedItem.payloadJson), streamedItem.itemType, terminalStatus);
      const streamedPresentation = isRecord(streamedPayload.presentation) ? streamedPayload.presentation : {};
      const reconciledItem = options.providerItems.upsertCompleted({
        conversationId: conversation.id,
        turnId: turn.id,
        providerThreadId: threadId,
        providerTurnId,
        providerItemId: streamedItem.providerItemId,
        itemType: streamedItem.itemType,
        phase: streamedItem.phase,
        payload: supersedingItem
          ? {
              ...streamedPayload,
              presentation: {
                ...streamedPresentation,
                supersededBy: supersedingItem.providerItemId,
              },
            }
          : streamedPayload,
        textContent: supersedingItem ? '' : streamedItem.textContent,
        status: failed || (interrupted && streamedItem.itemType === 'commandExecution') ? 'failed' : 'completed',
        startedAt: streamedItem.startedAt,
        completedAt: timestamp,
        updatedAt: timestamp,
      });
      projectProcessItem({
        conversationId: conversation.id,
        turnId: turn.id,
        threadId,
        providerItemId: reconciledItem.providerItemId,
        itemType: reconciledItem.itemType,
        status: reconciledItem.status === 'failed' ? 'failed' : 'completed',
        payload: parseJsonRecord(reconciledItem.payloadJson),
        text: reconciledItem.textContent,
        occurredAt: timestamp,
      });
      options.broadcast('conversation.item.updated', {
        conversationId: conversation.id,
        providerThreadId: threadId,
        providerTurnId,
        providerItemId: reconciledItem.providerItemId,
        itemType: reconciledItem.itemType,
        itemPayload: parseJsonRecord(reconciledItem.payloadJson),
        textContent: reconciledItem.textContent,
        status: reconciledItem.status,
        phase: reconciledItem.phase,
      });
    }
    const terminalTurn = options.turns.upsert({
      ...turn,
      status: terminalStatus,
      ...(failureRecord ? { error: failureRecord } : {}),
      completedAt: timestamp,
      updatedAt: timestamp,
    });
    options.changeSets.seal({ conversation, turn, timestamp });
    const submissions = options.submissions.listByConversation(conversation.id);
    const internalContextCompaction = turn.clientSubmissionId === null && turnItems.some((item) => item.itemType === 'contextCompaction');
    const terminalReconciliation = internalContextCompaction ? { primarySubmission: undefined, recoveryRequired: [], reconciledCount: 0 } : reconcileTerminalTurnSubmissions(conversation, terminalTurn, timestamp, failureRecord);
    const activeSubmission = terminalReconciliation.primarySubmission;
    const recoveryRequiredSubmissions = terminalReconciliation.recoveryRequired;
    for (const submission of recoveryRequiredSubmissions) {
      options.broadcast('conversation.submission.steering', {
        conversationId: conversation.id,
        submissionId: submission.id,
        providerThreadId: threadId,
        providerTurnId,
      });
    }
    if (!internalContextCompaction && !failed && !interrupted) createdPlanImplementationRequest = ensurePlanImplementationRequest(conversation.id, turn, activeSubmission, timestamp);
    if (internalContextCompaction) {
      runStates.set(conversation.id, { type: 'idle' });
    } else if (failed) {
      for (const queued of submissions.filter((entry) => entry.status === 'queued')) options.submissions.updateStatus(queued.id, 'paused', { pausedReason: 'recovery_required' });
      runStates.set(conversation.id, { type: 'paused', reason: 'recovery_required' });
    } else if (recoveryRequiredSubmissions.length > 0) {
      runStates.set(conversation.id, { type: 'paused', reason: 'recovery_required' });
    } else if (interrupted) {
      const interruptedQueue = interruptedQueueSubmissions(submissions);
      for (const queued of interruptedQueue.filter((entry: ZeusConversationSubmissionRecord) => entry.status === 'queued')) options.submissions.updateStatus(queued.id, 'paused', { pausedReason: 'interrupted' });
      const hasInterruptedQueue = interruptedQueue.length > 0;
      runStates.set(conversation.id, hasInterruptedQueue ? { type: 'paused', reason: 'interrupted' } : { type: 'idle' });
    } else {
      runStates.set(conversation.id, { type: 'idle' });
    }
    const hasInterruptedQueue = interrupted && interruptedQueueSubmissions(submissions).length > 0;
    options.conversations.bindProvider(conversation.id, {
      providerId: 'codex',
      providerThreadId: threadId,
      providerModel: conversation.providerModel,
      providerState: internalContextCompaction ? 'ready' : failed ? (providerBlocked ? 'paused' : 'failed') : recoveryRequiredSubmissions.length > 0 || (interrupted && hasInterruptedQueue) ? 'paused' : 'ready',
    });
    const ephemeral = contexts.get(conversation.id)?.ephemeral === true;
    const conversationGoal = options.goals.get(conversation.id);
    /** 正常交接等待子任务回传，失败和中断仍按自身终态提醒。 */
    const operationHandoff = !failed && !interrupted && options.isOperationHandoff?.(conversation.id, terminalTurn.id) === true;
    if (!internalContextCompaction && !ephemeral && !conversationGoal && !operationHandoff) {
      options.conversations.markAttentionUnread(conversation.id, {
        kind: failed ? 'failed' : interrupted ? 'interrupted' : 'completed',
        turnId: providerTurnId,
        occurredAt: timestamp,
      });
    }
    const resultKey = `${conversation.id}:${providerTurnId}`;
    if (internalContextCompaction) {
      // 压缩轮次没有用户提交和回答等待者；只保留过程、usage 与终态，不制造普通回答结果。
    } else if (failure) {
      failedTurnResults.set(resultKey, failure);
      rejectTurnResultWaiters(resultKey, failure);
    } else {
      const refreshed = options.conversations.getById(conversation.id);
      const answer = [...(refreshed?.messages ?? [])].reverse().find((message) => message.providerTurnId === providerTurnId && message.role === 'assistant')?.content ?? '';
      const result: NativeTurnResult = {
        conversationId: conversation.id,
        providerThreadId: threadId,
        providerTurnId,
        status: interrupted ? 'interrupted' : 'completed',
        answer,
      };
      resolveTurnResult(result);
    }
    if (!internalContextCompaction && ephemeral) {
      options.conversations.bindProvider(conversation.id, {
        providerId: 'codex',
        providerThreadId: threadId,
        providerModel: conversation.providerModel,
        providerState: 'closed',
      });
      runStates.delete(conversation.id);
      contexts.delete(conversation.id);
    }
    broadcast = {
      type: 'conversation.turn.completed',
      payload: {
        conversationId: conversation.id,
        projectId: conversation.projectId,
        providerThreadId: threadId,
        providerTurnId,
        status: terminalStatus,
        completedAt: timestamp,
        ...(operationHandoff ? { operationHandoff: true } : {}),
        ...(failureRecord ? { error: projectConversationTurnFailure(failureRecord) } : {}),
        hasUnreadAttention: options.conversations.getById(conversation.id)?.attentionUnread === true,
        notificationEligible: !internalContextCompaction && !conversationGoal && !operationHandoff,
        /** 正常实时完成才允许预测下一句，独立于桌面通知和目标模式。 */
        inputSuggestionEligible: !internalContextCompaction && !operationHandoff,
        ...(internalContextCompaction ? { internalOperation: 'context_compaction' } : {}),
      },
    };
    queueChangedAfterTurn = !internalContextCompaction && (interrupted || recoveryRequiredSubmissions.length > 0 || createdPlanImplementationRequest !== null);
    drainAfterTurn = !internalContextCompaction && !failed && !interrupted && recoveryRequiredSubmissions.length === 0 && conversationGoal?.status !== 'active';
  } else if (event.method === 'item/started' && conversation && threadId) {
    const providerTurnId = providerTurnIdFrom(params);
    const itemPayload = isRecord(params.item) ? params.item : {};
    const providerItemId = providerItemIdFrom(params);
    const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
    if (!providerTurnId || !providerItemId || !turn) return;
    /** 交接正文在首个条目事件起使用处理过程展示语义。 */
    const presentedItemPayload = sanitizeConversationItemPayload(
      itemPayload.type === 'userMessage'
        ? { ...itemPayload, ...submissionPresentation(conversation.id, turn, itemPayload) }
        : itemPayload.type === 'agentMessage'
          ? { ...itemPayload, operationHandoff: options.isOperationHandoff?.(conversation.id, turn.id) || undefined }
          : itemPayload,
    );
    const itemType = itemTypeFromValue(itemPayload.type);
    // 兼容 app-server 不发送 rawResponseItem/completed 的版本：模型一旦产出工具、命令、
    // 文件变更等非文本项，本次请求即不能用总输出 Token 计算纯文本生成速率。
    if (isNonTextModelRequestOutput(itemType)) modelRequestTiming.observe(conversation.id, turn.id, event.receivedAt, 'non_text');
    const userMessageProjection = itemType === 'userMessage' ? projectProviderUserMessage(conversation, turn, presentedItemPayload, itemText(itemPayload), providerItemId, event.receivedAt) : null;
    if (itemType === 'userMessage' && !userMessageProjection) return;
    if (userMessageProjection) presentedItemPayload.messageCreatedAt = userMessageProjection.messageCreatedAt;
    const item = userMessageProjection
      ? options.providerItems.upsertProgress({
          conversationId: conversation.id,
          turnId: turn.id,
          providerThreadId: threadId,
          providerTurnId,
          providerItemId,
          itemType,
          phase: phaseFromItem(itemPayload),
          payload: presentedItemPayload,
          textContent: userMessageProjection.content,
          startedAt: event.receivedAt,
          updatedAt: event.receivedAt,
        })
      : options.providerItems.appendDelta({
          conversationId: conversation.id,
          turnId: turn.id,
          providerThreadId: threadId,
          providerTurnId,
          providerItemId,
          itemType,
          phase: phaseFromItem(itemPayload),
          payload: presentedItemPayload,
          delta: '',
          startedAt: event.receivedAt,
          updatedAt: event.receivedAt,
        });
    if (item.itemType === 'fileChange') {
      options.changeSets.capture({
        conversation,
        turn,
        providerItemId,
        changes: itemPayload.changes,
        phase: 'pre',
        timestamp: event.receivedAt,
      });
      broadcastLinkedFileApprovalChanges(providerItemId, providerTurnId);
    }
    projectProcessItem({
      conversationId: conversation.id,
      turnId: turn.id,
      threadId,
      providerItemId,
      itemType: item.itemType,
      status: 'in_progress',
      payload: presentedItemPayload,
      text: item.textContent,
      occurredAt: event.receivedAt,
    });
    const durableClientMessageId =
      item.itemType === 'userMessage' && userMessageProjection ? persistProviderUserMessage(conversation, presentedItemPayload, userMessageProjection, providerTurnId, threadId, providerItemId, event.receivedAt) : null;
    const itemResources = syncItemResources(conversation, turn, item, presentedItemPayload, item.textContent, event.receivedAt);
    broadcast = {
      type: 'conversation.item.started',
      payload: {
        conversationId: conversation.id,
        providerThreadId: threadId,
        providerTurnId,
        providerItemId,
        itemType: item.itemType,
        itemPayload: { ...parseJsonRecord(item.payloadJson), ...(item.itemType === 'userMessage' ? { clientId: durableClientMessageId } : {}) },
        textContent: item.textContent,
        status: item.status,
        phase: item.phase,
        itemResources,
      },
    };
  } else if (event.method === 'item/fileChange/patchUpdated' && conversation && threadId) {
    const providerTurnId = providerTurnIdFrom(params);
    const providerItemId = providerItemIdFrom(params);
    const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
    if (!providerTurnId || !providerItemId || !turn || !Array.isArray(params.changes)) return;
    const existing = options.providerItems.getByProvider(threadId, providerItemId);
    const item = options.providerItems.appendDelta({
      conversationId: conversation.id,
      turnId: turn.id,
      providerThreadId: threadId,
      providerTurnId,
      providerItemId,
      itemType: 'fileChange',
      phase: 'prework',
      payload: { ...(existing ? parseJsonRecord(existing.payloadJson) : {}), ...params, changes: params.changes },
      delta: '',
      startedAt: existing?.startedAt ?? event.receivedAt,
      updatedAt: event.receivedAt,
    });
    options.changeSets.capture({
      conversation,
      turn,
      providerItemId,
      changes: params.changes,
      phase: 'pre',
      timestamp: event.receivedAt,
    });
    broadcastLinkedFileApprovalChanges(providerItemId, providerTurnId);
    broadcast = {
      type: 'conversation.item.updated',
      payload: {
        conversationId: conversation.id,
        providerThreadId: threadId,
        providerTurnId,
        providerItemId,
        itemType: item.itemType,
        itemPayload: parseJsonRecord(item.payloadJson),
        textContent: item.textContent,
        status: item.status,
        phase: item.phase,
      },
    };
  } else if ((event.method === 'item/reasoning/summaryTextDelta' || event.method === 'item/reasoning/summaryPartAdded') && conversation && threadId) {
    const providerTurnId = providerTurnIdFrom(params);
    const providerItemId = providerItemIdFrom(params);
    const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
    const summaryIndex = integerValue(params.summaryIndex);
    if (!providerTurnId || !providerItemId || !turn || summaryIndex === null || (event.method === 'item/reasoning/summaryTextDelta' && typeof params.delta !== 'string')) return;
    if (event.method === 'item/reasoning/summaryTextDelta' && typeof params.delta === 'string' && params.delta.trim()) {
      modelRequestTiming.observe(conversation.id, turn.id, firstVisibleReceiptAt(receiptEvents, event.receivedAt), 'visible_non_text');
    }
    const existing = options.providerItems.getByProvider(threadId, providerItemId);
    const projection = reasoningSummaryProjection(existing, params, summaryIndex);
    const item = options.providerItems.upsertProgress({
      conversationId: conversation.id,
      turnId: turn.id,
      providerThreadId: threadId,
      providerTurnId,
      providerItemId,
      itemType: 'reasoning',
      phase: 'prework',
      payload: projection.payload,
      textContent: projection.textContent,
      startedAt: existing?.startedAt ?? event.receivedAt,
      updatedAt: event.receivedAt,
    });
    broadcast = {
      type: 'conversation.item.updated',
      payload: {
        conversationId: conversation.id,
        providerThreadId: threadId,
        providerTurnId,
        providerItemId,
        itemType: item.itemType,
        itemPayload: parseJsonRecord(item.payloadJson),
        textContent: item.textContent,
        status: item.status,
        phase: item.phase,
      },
    };
  } else if (event.method === 'item/commandExecution/outputDelta' && conversation && threadId) {
    const providerTurnId = providerTurnIdFrom(params);
    const providerItemId = providerItemIdFrom(params);
    const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
    if (!providerTurnId || !providerItemId || !turn || typeof params.delta !== 'string') return;
    const existing = options.providerItems.getByProvider(threadId, providerItemId);
    const projection = liveProgressProjection(existing, 'command_output', params.delta, true);
    const item = options.providerItems.upsertProgress({
      conversationId: conversation.id,
      turnId: turn.id,
      providerThreadId: threadId,
      providerTurnId,
      providerItemId,
      itemType: 'commandExecution',
      phase: 'prework',
      payload: projection.payload,
      textContent: existing?.textContent ?? '',
      startedAt: existing?.startedAt ?? event.receivedAt,
      updatedAt: event.receivedAt,
    });
    broadcast = {
      type: 'conversation.item.updated',
      payload: {
        conversationId: conversation.id,
        providerThreadId: threadId,
        providerTurnId,
        providerItemId,
        itemType: item.itemType,
        itemPayload: parseJsonRecord(item.payloadJson),
        textContent: item.textContent,
        status: item.status,
        phase: item.phase,
      },
    };
  } else if (event.method === 'item/mcpToolCall/progress' && conversation && threadId) {
    const providerTurnId = providerTurnIdFrom(params);
    const providerItemId = providerItemIdFrom(params);
    const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
    if (!providerTurnId || !providerItemId || !turn || typeof params.message !== 'string') return;
    const existing = options.providerItems.getByProvider(threadId, providerItemId);
    const projection = liveProgressProjection(existing, 'tool_progress', params.message, false);
    const item = options.providerItems.upsertProgress({
      conversationId: conversation.id,
      turnId: turn.id,
      providerThreadId: threadId,
      providerTurnId,
      providerItemId,
      itemType: 'mcpToolCall',
      phase: 'prework',
      payload: projection.payload,
      textContent: existing?.textContent ?? '',
      startedAt: existing?.startedAt ?? event.receivedAt,
      updatedAt: event.receivedAt,
    });
    broadcast = {
      type: 'conversation.item.updated',
      payload: {
        conversationId: conversation.id,
        providerThreadId: threadId,
        providerTurnId,
        providerItemId,
        itemType: item.itemType,
        itemPayload: parseJsonRecord(item.payloadJson),
        textContent: item.textContent,
        status: item.status,
        phase: item.phase,
      },
    };
  } else if (isCodexReadableItemTextDeltaEvent(event.method) && conversation && threadId) {
    const providerTurnId = providerTurnIdFrom(params);
    const providerItemId = providerItemIdFrom(params);
    const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
    if (!providerTurnId || !providerItemId || !turn || typeof params.delta !== 'string') return;
    if (params.delta.trim()) modelRequestTiming.observe(conversation.id, turn.id, firstVisibleReceiptAt(receiptEvents, event.receivedAt), 'visible_text');
    // 增量本身不声明正文阶段，沿用已知分类；缺少开始事件时等待完成事件确认。
    const existing = options.providerItems.getByProvider(threadId, providerItemId);
    const existingPayload = existing ? parseJsonRecord(existing.payloadJson) : {};
    /** 从已有标记接续流式正文；丢失开始事件时核对持久交接记录。 */
    const operationHandoff = event.method === 'item/agentMessage/delta' && (existingPayload.operationHandoff === true || options.isOperationHandoff?.(conversation.id, turn.id) === true);
    const item = options.providerItems.appendDelta({
      conversationId: conversation.id,
      turnId: turn.id,
      providerThreadId: threadId,
      providerTurnId,
      providerItemId,
      itemType: itemTypeFromMethod(event.method),
      phase: existing?.phase ?? 'prework',
      payload: { ...existingPayload, ...params, ...(operationHandoff ? { operationHandoff: true } : {}) },
      delta: params.delta,
      updatedAt: event.receivedAt,
    });
    // 只有正式正文产生普通未读与通知；目标模式继续由目标关键终态统一提醒。
    if (event.method === 'item/agentMessage/delta' && classifyAssistantMessage(parseJsonRecord(item.payloadJson), item.phase) === 'final' && params.delta.trim() && !options.goals.get(conversation.id)) {
      const previousRevision = options.conversations.getById(conversation.id)?.attentionRevision ?? 0;
      const attention = options.conversations.markAttentionUnread(conversation.id, {
        kind: 'unread',
        turnId: providerTurnId,
        occurredAt: event.receivedAt,
      });
      if (attention.attentionRevision !== previousRevision) {
        options.broadcast('conversation.attention.changed', {
          conversationId: conversation.id,
          providerThreadId: threadId,
          providerTurnId,
          attentionKind: attention.attentionKind,
          attentionRevision: attention.attentionRevision,
        });
      }
    }
    broadcast = {
      type: 'conversation.item.updated',
      payload: {
        conversationId: conversation.id,
        providerThreadId: threadId,
        providerTurnId,
        providerItemId,
        itemType: item.itemType,
        itemPayload: parseJsonRecord(item.payloadJson),
        textContent: item.textContent,
        status: item.status,
        phase: item.phase,
      },
    };
  } else if (event.method === 'item/completed' && conversation && threadId) {
    const providerTurnId = providerTurnIdFrom(params);
    const itemPayload = isRecord(params.item) ? params.item : {};
    const providerItemId = providerItemIdFrom(params);
    const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
    if (!providerTurnId || !providerItemId || !turn) return;
    /** 只有受信的交接轮次把模型最终输出归入过程。 */
    const presentedItemPayload = sanitizeConversationItemPayload(
      itemPayload.type === 'userMessage'
        ? { ...itemPayload, ...submissionPresentation(conversation.id, turn, itemPayload) }
        : itemPayload.type === 'agentMessage'
          ? { ...itemPayload, operationHandoff: options.isOperationHandoff?.(conversation.id, turn.id) || undefined }
          : itemPayload,
    );
    const itemType = itemTypeFromValue(itemPayload.type);
    const existing = options.providerItems.getByProvider(threadId, providerItemId);
    const userMessageProjection = itemType === 'userMessage' ? projectProviderUserMessage(conversation, turn, presentedItemPayload, itemText(itemPayload), providerItemId, event.receivedAt) : null;
    if (itemType === 'userMessage' && !userMessageProjection) return;
    if (userMessageProjection) presentedItemPayload.messageCreatedAt = userMessageProjection.messageCreatedAt;
    const completedProjection = userMessageProjection
      ? { ...completedItemProjection(existing, presentedItemPayload, itemType), textContent: userMessageProjection.content }
      : completedItemProjection(existing, presentedItemPayload, itemType);
    /** 先持久化工具原件，再将命令与超大工具输出替换为句柄，避免同一大载荷在多张表重复落盘。 */
    const executionSegment = options.execution.segmentByNativeSession(threadId, conversation.id);
    const rawToolResult = completedProjection.textContent || (isToolResultItem(itemType) ? JSON.stringify(completedProjection.payload) : '');
    const archivedToolResult =
      isToolResultItem(itemType) && executionSegment && executionSegment.state !== 'sealed'
        ? await options.toolResults.store({
            conversationId: conversation.id,
            turnId: turn.id,
            segmentId: executionSegment.id,
            toolPairId: providerItemId,
            toolKind: itemType === 'commandExecution' ? 'command' : /search/i.test(itemType) ? 'search' : 'other',
            text: rawToolResult,
            createdAt: event.receivedAt,
          })
        : undefined;
    const commandCompactedPayload = archivedToolResult && itemType === 'commandExecution' ? compactNewCommandOutput(completedProjection.payload, archivedToolResult.record, rawToolResult) : completedProjection.payload;
    const storedPayload = archivedToolResult ? compactLargeToolPayload(commandCompactedPayload, archivedToolResult.record) : commandCompactedPayload;
    /** Provider 预览与归档正文相同或仍超阈值时截断，避免在状态表重复存大段原文。 */
    const storedText =
      storedPayload !== completedProjection.payload && completedProjection.textContent === completedProjection.payload.aggregatedOutput
        ? ''
        : archivedToolResult && Buffer.byteLength(completedProjection.textContent, 'utf8') > LARGE_TOOL_PAYLOAD_COMPACT_BYTES
          ? completedProjection.textContent.slice(0, 1_024)
          : completedProjection.textContent;
    const item = options.providerItems.upsertCompleted({
      conversationId: conversation.id,
      turnId: turn.id,
      providerThreadId: threadId,
      providerTurnId,
      providerItemId,
      itemType,
      // 完成事件省略阶段时保留已知分类，避免把过程说明误判成正文。
      phase: phaseFromItem(storedPayload),
      payload: storedPayload,
      textContent: storedText,
      status: itemPayload.status === 'failed' ? 'failed' : 'completed',
      startedAt: typeof itemPayload.startedAt === 'string' ? itemPayload.startedAt : null,
      completedAt: event.receivedAt,
      updatedAt: event.receivedAt,
    });
    if (itemType === 'contextCompaction') {
      // 自动压缩可发生在普通轮次内部，只修正本次压缩期间的用量，保留同轮正常回答。
      const compactionStartedAt = item.startedAt ?? (turn.clientSubmissionId === null ? (turn.startedAt ?? turn.createdAt) : null);
      if (compactionStartedAt) options.execution.markModelRequestsAsContextCompaction(conversation.id, turn.id, compactionStartedAt, event.receivedAt);
    }
    projectProcessItem({
      conversationId: conversation.id,
      turnId: turn.id,
      threadId,
      providerItemId,
      itemType: item.itemType,
      status: item.status === 'failed' ? 'failed' : 'completed',
      payload: storedPayload,
      text: item.textContent,
      occurredAt: event.receivedAt,
    });
    if (isToolResultItem(item.itemType)) sessionMetricsChanged = true;
    if (executionSegment && executionSegment.state !== 'sealed') {
      if (item.itemType === 'agentMessage' && !options.execution.modelHistoryByProviderItem(conversation.id, providerItemId, 'agentMessage')) {
        options.execution.appendModelHistory({
          conversationId: conversation.id,
          turnId: turn.id,
          segmentId: executionSegment.id,
          role: 'assistant',
          content: { text: item.textContent, providerItemId, assistantMessage: assistantMessageMetadata(parseJsonRecord(item.payloadJson), item.phase) },
          reasoningSource: { provider: 'codex', itemId: providerItemId, itemType: 'agentMessage', readableSummary: false },
          submissionId: turn.clientSubmissionId,
          confirmedAt: event.receivedAt,
        });
      } else if (item.itemType === 'reasoning' && item.textContent.trim()) {
        options.execution.appendModelHistory({
          conversationId: conversation.id,
          turnId: turn.id,
          segmentId: executionSegment.id,
          role: 'assistant',
          content: { text: item.textContent, provenance: 'Codex 可读思考摘要' },
          submissionId: turn.clientSubmissionId,
          reasoningSource: { provider: 'codex', itemId: providerItemId, readableSummary: true },
          confirmedAt: event.receivedAt,
        });
      } else if (item.itemType === 'plan' && item.textContent.trim()) {
        if (!turn.planJson) options.turns.updatePlan(turn.id, { explanation: item.textContent.trim(), steps: [] }, event.receivedAt);
        if (!options.execution.modelHistoryByProviderItem(conversation.id, providerItemId, 'plan')) {
          options.execution.appendModelHistory({
            conversationId: conversation.id,
            turnId: turn.id,
            segmentId: executionSegment.id,
            role: 'assistant',
            content: { type: 'plan', text: item.textContent },
            submissionId: turn.clientSubmissionId,
            reasoningSource: { provider: 'codex', itemId: providerItemId, itemType: 'plan', readableSummary: false },
            confirmedAt: event.receivedAt,
          });
        }
      } else if (isToolResultItem(item.itemType)) {
        const rawText = item.textContent || JSON.stringify(completedProjection.payload);
        const toolKind = item.itemType === 'commandExecution' ? 'command' : /search/i.test(item.itemType) ? 'search' : 'other';
        const stored =
          archivedToolResult ??
          (await options.toolResults.store({
            conversationId: conversation.id,
            turnId: turn.id,
            segmentId: executionSegment.id,
            toolPairId: providerItemId,
            toolKind,
            text: rawText,
            createdAt: event.receivedAt,
          }));
        options.execution.appendModelHistory({
          conversationId: conversation.id,
          turnId: turn.id,
          segmentId: executionSegment.id,
          role: 'assistant',
          content: { type: 'tool_call', itemType: item.itemType, payload: storedPayload },
          submissionId: turn.clientSubmissionId,
          toolPairId: providerItemId,
          confirmedAt: event.receivedAt,
        });
        options.execution.appendModelHistory({
          conversationId: conversation.id,
          turnId: turn.id,
          segmentId: executionSegment.id,
          role: 'tool',
          content: { projection: stored.projection, handle: stored.record.handle, sha256: stored.record.sha256, byteLength: stored.record.byteLength },
          submissionId: turn.clientSubmissionId,
          toolPairId: providerItemId,
          confirmedAt: event.receivedAt,
        });
      }
    }
    let durableClientMessageId: string | null = null;
    if (item.itemType === 'userMessage' && userMessageProjection) {
      durableClientMessageId = persistProviderUserMessage(conversation, presentedItemPayload, userMessageProjection, providerTurnId, threadId, providerItemId, event.receivedAt);
    } else if (item.itemType === 'agentMessage') {
      options.conversations.appendMessage({
        conversationId: conversation.id,
        role: 'assistant',
        content: item.textContent,
        source: 'codex_native',
        metadata: { ...assistantMessageMetadata(parseJsonRecord(item.payloadJson), item.phase) },
        createdAt: event.receivedAt,
        providerThreadId: threadId,
        providerTurnId,
        providerItemId,
      });
      // 完成事件也检查正文阶段，覆盖没有流式增量的回复并排除过程说明。
      if (classifyAssistantMessage(parseJsonRecord(item.payloadJson), item.phase) === 'final' && item.textContent.trim() && !options.goals.get(conversation.id)) {
        const previousRevision = options.conversations.getById(conversation.id)?.attentionRevision ?? 0;
        const attention = options.conversations.markAttentionUnread(conversation.id, {
          kind: 'unread',
          turnId: providerTurnId,
          occurredAt: event.receivedAt,
        });
        if (attention.attentionRevision !== previousRevision) {
          options.broadcast('conversation.attention.changed', {
            conversationId: conversation.id,
            providerThreadId: threadId,
            providerTurnId,
            attentionKind: attention.attentionKind,
            attentionRevision: attention.attentionRevision,
          });
        }
      }
    }
    if (item.itemType === 'fileChange') {
      options.changeSets.capture({
        conversation,
        turn,
        providerItemId,
        changes: itemPayload.changes,
        phase: 'post',
        timestamp: event.receivedAt,
      });
      broadcastLinkedFileApprovalChanges(providerItemId, providerTurnId);
    }
    if (classifyAssistantMessage(parseJsonRecord(item.payloadJson), item.phase) === 'final') runStates.set(conversation.id, { type: 'active', turnId: providerTurnId, phase: 'final_answer' });
    const itemResources = syncItemResources(conversation, turn, item, presentedItemPayload, item.textContent, event.receivedAt);
    broadcast = {
      type: 'conversation.item.updated',
      payload: {
        conversationId: conversation.id,
        providerThreadId: threadId,
        providerTurnId,
        providerItemId,
        itemType: item.itemType,
        itemPayload: { ...parseJsonRecord(item.payloadJson), ...(item.itemType === 'userMessage' ? { clientId: durableClientMessageId } : {}) },
        textContent: item.textContent,
        status: item.status,
        phase: item.phase,
        itemResources,
      },
    };
  } else if (event.method === 'thread/settings/updated' && conversation) {
    const settings = isRecord(params.threadSettings) ? params.threadSettings : params;
    /** 原生通知报告完整协作配置，持久化时只保留稳定的模式枚举。 */
    const collaborationMode: 'plan' | 'default' | undefined =
      isRecord(settings.collaborationMode) && (settings.collaborationMode.mode === 'plan' || settings.collaborationMode.mode === 'default') ? settings.collaborationMode.mode : undefined;
    const snapshot = {
      generationId: event.generationId,
      sequence: event.sequence,
      model: requireString(settings.model, 'provider settings model'),
      ...(typeof settings.effort === 'string' ? { effort: settings.effort } : {}),
      ...(Object.prototype.hasOwnProperty.call(settings, 'serviceTier') && (settings.serviceTier === null || typeof settings.serviceTier === 'string') ? { serviceTier: settings.serviceTier } : {}),
      ...(collaborationMode ? { collaborationMode } : {}),
    };
    options.conversations.upsertProviderSettingsSnapshot(conversation.id, snapshot);
    if (Object.prototype.hasOwnProperty.call(snapshot, 'serviceTier')) {
      const state = runStates.get(conversation.id);
      const providerTurnId = state?.type === 'active' || state?.type === 'waiting' ? state.turnId : null;
      const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
      const submission = turn?.clientSubmissionId ? options.submissions.getById(turn.clientSubmissionId) : undefined;
      if (submission) persistProviderReportedServiceTierDowngrade(conversation.id, submission, contextFromSubmission(submission), snapshot.serviceTier ?? null);
    }
    broadcast = { type: 'conversation.provider.settings.updated', payload: { conversationId: conversation.id, ...snapshot } };
  } else if (event.method === 'rawResponseItem/completed' && conversation && threadId) {
    const providerTurnId = providerTurnIdFrom(params);
    const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
    const item = isRecord(params.item) ? params.item : null;
    if (turn && item && item.type !== 'message' && item.type !== 'reasoning') {
      modelRequestTiming.observe(conversation.id, turn.id, event.receivedAt, 'non_text');
    }
  } else if (event.method === 'rawResponse/completed' && conversation && threadId) {
    const providerTurnId = requireString(providerTurnIdFrom(params), 'provider turn id');
    const providerRequestId = requireString(params.responseId, 'provider response id');
    const turn = options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId);
    const segment = options.execution.segmentByNativeSession(threadId, conversation.id);
    if (!turn || !segment) return;
    const submission = turn.clientSubmissionId ? options.submissions.getById(turn.clientSubmissionId) : undefined;
    let context: ConversationDispatchContext | null = null;
    if (submission) {
      try {
        context = contextFromSubmission(submission);
      } catch {
        context = null;
      }
    }
    const settings = options.conversations.getProviderSettingsSnapshot(conversation.id);
    const model = typeof params.model === 'string' ? params.model : (context?.model ?? settings?.model ?? conversation.providerModel);
    if (!model) throw coordinatorError('ZEUS_NATIVE_PROVIDER_EVENT_INVALID', 'Raw response event cannot resolve its model.');
    const usage = isRecord(params.usage) ? tokenUsageBreakdown(params.usage) : null;
    /** 原始响应按真实请求身份固定费用，后续累计通知不能重定价。 */
    const requestEstimate =
      usage && options.usage
        ? await options.usage.recordRequest({
            projectId: conversation.projectId,
            conversationId: conversation.id,
            providerThreadId: threadId,
            providerTurnId,
            requestId: providerRequestId,
            model,
            modelSourceId: context?.modelSourceId ?? conversation.modelSourceId,
            serviceTier: Object.prototype.hasOwnProperty.call(params, 'serviceTier') && (params.serviceTier === null || typeof params.serviceTier === 'string') ? params.serviceTier : (settings?.serviceTier ?? context?.serviceTier ?? null),
            usage,
            occurredAt: event.receivedAt,
          })
        : null;
    const recordedRequests = options.execution.listModelRequestsForTurn(conversation.id, turn.id);
    /** 费用账本已确认的内部身份同时用于请求观测；歧义不得另造一条请求。 */
    const canonicalRequestId = requestEstimate ? requestEstimate.requestId : providerRequestId;
    /** 老记录仍按真实响应身份识别，新记录按账本统一身份识别。 */
    const observationIdentity = `codex-request:${threadId}:${canonicalRequestId}`;
    /** 只按已确认的身份关联，避免用相同 Token 数覆盖另一请求的时序。 */
    const matchingFallback = recordedRequests.find((request) => request.providerRequestId === providerRequestId || (canonicalRequestId !== null && request.id === conversationModelRequestId(conversation.id, observationIdentity)));
    /** 迟到的另一类通知只补身份，不能清空已经开始的下一请求时序。 */
    const timing = matchingFallback
      ? { firstVisibleOutputAt: matchingFallback.firstVisibleOutputAt, firstTextOutputAt: matchingFallback.firstTextOutputAt, hasNonTextOutput: !matchingFallback.measurementComplete }
      : canonicalRequestId === null
        ? { firstVisibleOutputAt: null, firstTextOutputAt: null, hasNonTextOutput: true }
        : modelRequestTiming.complete(conversation.id, turn.id);
    /** 已观测请求保留其完成时间，重放不改变性能统计。 */
    const completedAt = matchingFallback?.completedAt ?? event.receivedAt;
    /** 仅纯文本且起止边界完整的请求可以参与速度统计。 */
    const measurementComplete = usage !== null && timing.firstTextOutputAt !== null && Date.parse(completedAt) > Date.parse(timing.firstTextOutputAt) && !timing.hasNonTextOutput;
    if (matchingFallback) {
      options.execution.enrichModelRequest(matchingFallback.id, { estimatedUsd: requestEstimate?.apiEquivalentUsd ?? null });
      options.execution.attachModelRequestMeasurement(matchingFallback.id, {
        providerRequestId,
        firstVisibleOutputAt: timing.firstVisibleOutputAt,
        firstTextOutputAt: timing.firstTextOutputAt,
        completedAt,
        measurementComplete,
      });
    } else if (canonicalRequestId !== null) {
      const exactRequestCount = recordedRequests.filter((request) => request.providerRequestId !== null).length;
      options.execution.observeModelRequest({
        conversationId: conversation.id,
        turnId: turn.id,
        segmentId: segment.id,
        requestKind: exactRequestCount === 0 ? 'inference' : 'tool_continuation',
        observationIdentity,
        modelId: model,
        contextWindow: null,
        inputTokens: usage?.inputTokens ?? null,
        cachedInputTokens: usage?.cachedInputTokens ?? null,
        cacheWriteInputTokens: usage?.cacheWriteInputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        reasoningOutputTokens: usage?.reasoningOutputTokens ?? null,
        totalTokens: usage?.totalTokens ?? null,
        estimatedUsd: requestEstimate?.apiEquivalentUsd ?? null,
        usageComplete: usage !== null,
        providerRequestId,
        firstVisibleOutputAt: timing.firstVisibleOutputAt,
        firstTextOutputAt: timing.firstTextOutputAt,
        completedAt,
        measurementComplete,
        occurredAt: completedAt,
      });
    }
    sessionMetricsChanged = true;
  } else if (event.method === 'thread/tokenUsage/updated' && conversation) {
    const tokenUsage = isRecord(params.tokenUsage) ? params.tokenUsage : params;
    const total = tokenUsageBreakdown(isRecord(tokenUsage.total) ? tokenUsage.total : tokenUsage);
    const last = tokenUsageBreakdown(isRecord(tokenUsage.last) ? tokenUsage.last : tokenUsage);
    const providerTurnId = requireString(providerTurnIdFrom(params), 'provider turn id');
    const turn = options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId);
    const submission = turn?.clientSubmissionId ? options.submissions.getById(turn.clientSubmissionId) : undefined;
    let context: ConversationDispatchContext | null = null;
    if (submission) {
      try {
        context = contextFromSubmission(submission);
      } catch {
        context = null;
      }
    }
    const settings = options.conversations.getProviderSettingsSnapshot(conversation.id);
    const eventServiceTier = Object.prototype.hasOwnProperty.call(tokenUsage, 'serviceTier') && (tokenUsage.serviceTier === null || typeof tokenUsage.serviceTier === 'string') ? tokenUsage.serviceTier : undefined;
    const actualServiceTier = eventServiceTier !== undefined ? eventServiceTier : settings && Object.prototype.hasOwnProperty.call(settings, 'serviceTier') ? (settings.serviceTier ?? null) : (context?.serviceTier ?? null);
    const model = typeof tokenUsage.model === 'string' ? tokenUsage.model : (context?.model ?? settings?.model ?? conversation.providerModel);
    if (!model) throw coordinatorError('ZEUS_NATIVE_PROVIDER_EVENT_INVALID', 'Token usage event cannot resolve its model.');
    const modelContextWindow = tokenUsage.modelContextWindow === null || tokenUsage.modelContextWindow === undefined ? null : requireNumber(tokenUsage.modelContextWindow, 'modelContextWindow');
    /** 用原生线程和累计进度固化身份，容量通知和事件重放不能再产生新费用。 */
    const observationId = codexUsageObservationIdentity(requireString(threadId, 'provider thread id'), providerTurnId, total);
    /** 仅明确包含单请求用量的通知参与计价；累计量不能冒充一次请求。 */
    const requestEstimate =
      options.usage && isRecord(tokenUsage.last) && last.totalTokens > 0
        ? await options.usage.recordRequest({
            projectId: conversation.projectId,
            conversationId: conversation.id,
            providerThreadId: threadId!,
            providerTurnId,
            requestId: observationId,
            observationId,
            model,
            modelSourceId: context?.modelSourceId ?? conversation.modelSourceId,
            serviceTier: actualServiceTier,
            usage: last,
            occurredAt: event.receivedAt,
          })
        : null;
    /** 有账本时以其关联结果为准；无账本时仅保留用量观测。 */
    const canonicalRequestId = requestEstimate ? requestEstimate.requestId : isRecord(tokenUsage.last) && last.totalTokens > 0 ? observationId : null;
    const snapshot: NativeTokenUsageSnapshot = options.usage
      ? await options.usage.recordTurn({
          generationId: event.generationId,
          sequence: event.sequence,
          projectId: conversation.projectId,
          conversationId: conversation.id,
          providerThreadId: requireString(threadId, 'provider thread id'),
          providerTurnId,
          model,
          modelSourceId: context?.modelSourceId ?? conversation.modelSourceId,
          serviceTier: actualServiceTier,
          total,
          last,
          modelContextWindow,
          occurredAt: turn?.completedAt ?? event.receivedAt,
        })
      : {
          generationId: event.generationId,
          sequence: event.sequence,
          serviceTier: actualServiceTier,
          total,
          last,
          modelContextWindow,
          cacheHitRate: calculateCacheHitRate(total),
          estimatedCredits: null,
          apiEquivalentUsd: null,
          lastApiEquivalentUsd: null,
          cacheSavingsUsd: null,
          priceCoverage: null,
          pricingCatalogDate: null,
          pricingSourceUrls: [],
          historyComplete: false,
        };
    options.conversations.upsertProviderTokenUsageSnapshot(conversation.id, snapshot);
    const segment = threadId ? options.execution.segmentByNativeSession(threadId, conversation.id) : undefined;
    if (segment && turn && canonicalRequestId !== null) {
      const recordedRequests = options.execution.listModelRequestsForTurn(conversation.id, turn.id);
      // 用最近的模型产物划分请求边界；同轮曾经压缩不代表后续正常回答也是压缩。
      const turnModelItems = options.providerItems.listByConversation(conversation.id).filter((item) => item.turnId === turn.id && item.itemType !== 'userMessage');
      const latestModelItem = turnModelItems.reduce<ZeusConversationItemRecord | undefined>((latest, item) => (!latest || item.updatedAt > latest.updatedAt ? item : latest), undefined);
      const contextCompactionRequest = turnModelItems.some((item) => item.itemType === 'contextCompaction' && item.status === 'in_progress') || latestModelItem?.itemType === 'contextCompaction';
      /** 复用两类事件已经对齐的内部请求身份。 */
      const observationIdentity = `codex-request:${threadId}:${canonicalRequestId}`;
      /** 重复累计通知只补信息，不清空下一请求的时序跟踪器。 */
      const exactRequest = recordedRequests.find((request) => request.id === conversationModelRequestId(conversation.id, observationIdentity) || request.providerRequestId === canonicalRequestId);
      // 显式请求类型优先；兼容事件根据当前产物判别，压缩后的首次回答仍属于推理。
      const requestKind =
        tokenUsage.requestKind === 'context_compaction'
          ? 'context_compaction'
          : tokenUsage.requestKind === 'retry'
            ? 'retry'
            : tokenUsage.requestKind === 'inference'
              ? 'inference'
              : tokenUsage.requestKind === 'tool_continuation'
                ? 'tool_continuation'
                : contextCompactionRequest
                  ? 'context_compaction'
                  : recordedRequests.some((request) => request.requestKind !== 'context_compaction')
                    ? 'tool_continuation'
                    : 'inference';
      if (exactRequest) {
        options.execution.enrichModelRequest(exactRequest.id, { contextWindow: modelContextWindow, estimatedUsd: requestEstimate?.apiEquivalentUsd ?? null });
      } else {
        // 当前 Codex app-server 的兼容协议会在每个模型请求及其工具输出完成后发送
        // tokenUsage/updated，但不发送 rawResponse/completed。只有本段没有非文本输出时，
        // 该事件才同时构成可信的纯文本请求完成边界。
        const timing = modelRequestTiming.complete(conversation.id, turn.id);
        const completedAt = event.receivedAt;
        const measurementComplete = timing.firstTextOutputAt !== null && Date.parse(completedAt) > Date.parse(timing.firstTextOutputAt) && !timing.hasNonTextOutput;
        options.execution.observeModelRequest({
          conversationId: conversation.id,
          turnId: turn.id,
          segmentId: segment.id,
          requestKind,
          // 老版本 app-server 没有 rawResponse 事件时仍保留精确用量，但不伪造请求时序。
          observationIdentity,
          modelId: model,
          contextWindow: modelContextWindow,
          inputTokens: last.inputTokens,
          cachedInputTokens: last.cachedInputTokens,
          cacheWriteInputTokens: last.cacheWriteInputTokens,
          outputTokens: last.outputTokens,
          reasoningOutputTokens: last.reasoningOutputTokens,
          totalTokens: last.totalTokens,
          estimatedUsd: requestEstimate?.apiEquivalentUsd ?? null,
          usageComplete: true,
          providerRequestId: null,
          firstVisibleOutputAt: timing.firstVisibleOutputAt,
          firstTextOutputAt: timing.firstTextOutputAt,
          completedAt,
          measurementComplete,
          occurredAt: turn.completedAt ?? event.receivedAt,
        });
      }
    }
    sessionMetricsChanged = true;
    broadcast = { type: 'conversation.provider.token_usage.updated', payload: { conversationId: conversation.id, ...snapshot } };
  } else if (event.method === 'account/rateLimits/updated') {
    // 官方协议明确这是稀疏更新；只把它当作重读信号，不用不完整包覆盖快照。
    options.usage.handleSparseRateLimitUpdate();
  } else if (event.method === 'account/updated') {
    options.usage.handleAccountChanged();
  } else if (event.requestId !== undefined && conversation && threadId) {
    const requestKind = requestKindFromMethod(event.method);
    if (requestKind) {
      const providerTurnId = providerTurnIdFrom(params);
      const turn = providerTurnId ? options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId) : undefined;
      // 用量通知可能在用户回答、审批或 MCP 交互结束后才到达，整段请求不能作为纯文本测速样本。
      if (turn) modelRequestTiming.observe(conversation.id, turn.id, event.receivedAt, 'non_text');
      const request = options.requests.upsert({
        conversationId: conversation.id,
        turnId: turn?.id,
        ...(typeof params.itemId === 'string' && params.itemId.trim() ? { itemId: params.itemId } : {}),
        transportGenerationId: event.generationId,
        providerRequestId: event.requestId,
        requestKind,
        payload: params,
        status: 'pending',
        containsSecret: requestKind === 'request_user_input' && hasSecretQuestion(params),
        ...(requestKind === 'request_user_input' && typeof params.autoResolutionMs === 'number' && Number.isFinite(params.autoResolutionMs) && params.autoResolutionMs >= 0
          ? {
              expiresAt: new Date(Date.parse(event.receivedAt) + params.autoResolutionMs).toISOString(),
              autoResolutionState: 'scheduled' as const,
            }
          : {}),
        createdAt: event.receivedAt,
      });
      const managerState = options.manager.getState();
      const currentGenerationId = managerState.type === 'ready' ? managerState.generationId : null;
      const canonicalRui = requestKind === 'request_user_input' ? parseCanonicalRequestUserInputQuestions(params) : null;
      if (canonicalRui && !canonicalRui.ok) {
        const recoveryError = await failInvalidInteractionAuthority({
          conversation,
          threadId,
          providerTurnId,
          turn,
          request,
          error: {
            error: 'ZEUS_CODEX_REQUEST_USER_INPUT_ENVELOPE_INVALID',
            message: canonicalRui.message,
            recoveryRequired: false,
            generationId: event.generationId,
            providerRequestId: event.requestId,
          },
          timestamp: event.receivedAt,
        });
        broadcast = { type: 'conversation.native.error', payload: { conversationId: conversation.id, providerThreadId: threadId, providerTurnId, ...recoveryError } };
      } else if (!options.manager.hasGeneration(event.generationId)) {
        const recoveryError = {
          error: 'ZEUS_CODEX_REQUEST_GENERATION_STALE',
          message: 'The provider request arrived from a retired app-server generation and cannot become interaction authority.',
          recoveryRequired: true,
          requestGenerationId: event.generationId,
          currentGenerationId,
        };
        if (request.status === 'pending') options.requests.fail(request.id, { error: recoveryError, resolvedAt: event.receivedAt });
        broadcast = { type: 'conversation.native.error', payload: { conversationId: conversation.id, providerThreadId: threadId, providerTurnId, ...recoveryError } };
      } else if (request.status === 'resolved') {
        const replay = replayResolvedRequest(request, event.requestId);
        if (replay && providerTurnId) {
          await executeTurnCommand({
            operation: 'server_request_response',
            conversationId: conversation.id,
            threadId,
            turnId: providerTurnId,
            commandKey: `server-request-replay:${request.id}:${event.generationId}:${event.sequence}`,
            requestIdentity: replay,
            issuedAt: event.receivedAt,
            providerGenerationId: event.generationId,
            invoke: (traceIdentity: string) => options.manager.respondToServerRequest({ ...replay, traceIdentity }),
          });
        } else if (request.containsSecret) {
          const recoveryError: Record<string, unknown> = {
            error: 'ZEUS_CODEX_SECRET_REQUEST_REPLAY_UNAVAILABLE',
            message: 'A resolved secret request was delivered again, but its redacted answer cannot be replayed safely.',
            recoveryRequired: true,
            generationId: event.generationId,
            providerRequestId: event.requestId,
          };
          if (providerTurnId && conversation.providerThreadId) {
            try {
              const providerThreadId = conversation.providerThreadId;
              await executeTurnCommand({
                operation: 'turn_interrupt',
                conversationId: conversation.id,
                threadId: providerThreadId,
                turnId: providerTurnId,
                commandKey: `turn-interrupt:${providerTurnId}`,
                requestIdentity: { threadId: providerThreadId, turnId: providerTurnId },
                issuedAt: event.receivedAt,
                providerGenerationId: event.generationId,
                invoke: (traceIdentity: string) => options.manager.interruptTurn({ threadId: providerThreadId, turnId: providerTurnId, traceIdentity }),
              });
            } catch (error) {
              recoveryError.interruptError = serializeError(error);
            }
          }
          options.requests.fail(request.id, { error: recoveryError, resolvedAt: event.receivedAt });
          if (turn) {
            options.turns.upsert({ ...turn, status: 'paused', error: recoveryError, updatedAt: event.receivedAt });
            const submission = options.submissions.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === providerTurnId);
            if (submission && (submission.status === 'active' || submission.status === 'dispatching')) {
              options.submissions.updateStatus(submission.id, 'paused', {
                providerTurnId,
                pausedReason: 'recovery_required',
                error: recoveryError,
                updatedAt: event.receivedAt,
              });
            }
          }
          options.conversations.bindProvider(conversation.id, {
            providerId: 'codex',
            providerThreadId: threadId,
            providerModel: conversation.providerModel,
            providerState: 'paused',
          });
          runStates.set(conversation.id, { type: 'paused', reason: 'recovery_required' });
          broadcast = { type: 'conversation.native.error', payload: { conversationId: conversation.id, providerThreadId: threadId, providerTurnId, ...recoveryError } };
        }
      } else if (request.status === 'pending') {
        const activeContext = contexts.get(conversation.id) ?? contextFromConversation(conversation);
        const scopedApproval = activeContext.permissionMode === 'full-access' || (turn && options.requests.hasTurnApproval(conversation.id, turn.id));
        const autoApproveResponse: RespondNativeRequestInput['response'] | null =
          scopedApproval && canAutoApproveCodexRequest(requestKind, params, conversation, activeContext, options.providerItems)
            ? { type: requestKind as 'command' | 'file', decision: 'accept' }
            : requestKind === 'file' && options.conversations.hasSessionFileEditGrant(conversation.id) && hasAuditableFileApprovalTarget(params, conversation, activeContext, options.providerItems)
              ? { type: 'file', decision: 'accept' }
              : null;
        let automaticallyApproved = false;
        if (autoApproveResponse) {
          try {
            await respondToRequest({ requestId: request.id, response: autoApproveResponse });
            automaticallyApproved = true;
          } catch {
            // Provider 拒绝自动答复时保留真实待授权弹窗，禁止伪造已允许状态。
          }
        }
        if (!automaticallyApproved && !options.goals.get(conversation.id)) {
          options.conversations.markAttentionUnread(conversation.id, {
            kind: 'unread',
            turnId: providerTurnId,
            occurredAt: event.receivedAt,
          });
        }
        if (!automaticallyApproved && providerTurnId && turn) {
          options.turns.upsert({ ...turn, status: 'waiting', updatedAt: event.receivedAt });
          const pausedSubmission = options.submissions
            .listByConversation(conversation.id)
            .find(
              (candidate) =>
                candidate.providerTurnId === providerTurnId &&
                candidate.status === 'paused' &&
                candidate.pausedReason === 'recovery_required' &&
                parseJsonRecord(candidate.errorJson ?? '{}').code === 'ZEUS_PROVIDER_INTERACTION_AUTHORITY_MISSING',
            );
          if (pausedSubmission) options.submissions.updateStatus(pausedSubmission.id, 'active', { providerTurnId, updatedAt: event.receivedAt });
          options.execution.resolveWarning(conversation.id, 'provider_interaction_authority_missing', event.receivedAt);
          options.conversations.bindProvider(conversation.id, {
            providerId: 'codex',
            providerThreadId: threadId,
            providerModel: conversation.providerModel,
            providerState: 'waiting',
          });
          runStates.set(conversation.id, { type: 'waiting', turnId: providerTurnId, requestId: request.id, reason: requestKind === 'request_user_input' ? 'user_input' : 'approval' });
        }
        if (!automaticallyApproved) {
          broadcast = {
            type: 'conversation.request.created',
            payload: {
              conversationId: conversation.id,
              requestId: request.id,
              requestKind,
              providerTurnId,
              request: nativePendingRequestProjection(request, {
                conversation,
                projectRoot: (contexts.get(conversation.id) ?? contextFromConversation(conversation)).projectLocalPath,
                providerItems: options.providerItems,
                transcripts: options.transcripts,
              }),
              notificationEligible: !options.goals.get(conversation.id),
            },
          };
          scheduleAutoResolution(request);
        }
      }
    }
  }

  for (const receiptEvent of receiptEvents) {
    const receiptIdentity = codexProviderEventIdentity(receiptEvent);
    options.receipts.record(providerEventReceipt(receiptEvent, receiptIdentity));
    maintainProviderReceiptGenerations(receiptEvent.generationId);
    rememberProcessedProviderEvent(receiptEvent, receiptIdentity);
  }
  if (requiresImmediatePersist(event, createdPlanImplementationRequest)) {
    markScheduledPersistDirty();
    await flushScheduledPersist();
  } else {
    schedulePersist();
  }
  // Plan 终态会把会话从 active 收敛为 idle。先发布耐久的计划确认请求，
  // 避免 Renderer 收到 turn completed 后释放实时连接，错过随后才到的确认动作。
  if (createdPlanImplementationRequest) {
    const formalPlanItem = options.providerItems.getById(createdPlanImplementationRequest.planItemId);
    options.broadcast('conversation.plan_implementation_request.changed', {
      conversationId: createdPlanImplementationRequest.conversationId,
      requestId: createdPlanImplementationRequest.id,
      status: createdPlanImplementationRequest.status,
      turnId: createdPlanImplementationRequest.turnId,
      planItemId: createdPlanImplementationRequest.planItemId,
      ...(formalPlanItem?.providerItemId ? { providerPlanItemId: formalPlanItem.providerItemId } : {}),
    });
  }
  if (broadcast) {
    options.broadcast(broadcast.type, {
      ...broadcast.payload,
      generationId: event.generationId,
      sequence: event.sequence,
    });
  }
  if (sessionMetricsChanged && conversation) {
    options.broadcast('conversation.sessionMetrics.changed', {
      conversationId: conversation.id,
      generationId: event.generationId,
      sequence: event.sequence,
    });
  }
  if (queueChangedAfterTurn && conversation) {
    options.broadcast('conversation.queue.changed', {
      conversationId: conversation.id,
      providerThreadId: conversation.providerThreadId,
    });
  }
  if (providerStreamRecovery) {
    recoverProviderStreamFailure(providerStreamRecovery.conversationId, providerStreamRecovery.providerThreadId, providerStreamRecovery.providerTurnId);
  }
  if (drainAfterTurn && conversation) await drainQueuedSubmissions();
}

function requiresImmediatePersist(event: CodexAppServerEvent, createdPlanImplementationRequest: unknown): boolean {
  return (
    event.requestId !== undefined ||
    event.method === 'turn/started' ||
    event.method === 'turn/completed' ||
    event.method === 'thread/goal/updated' ||
    event.method === 'thread/goal/cleared' ||
    event.method === 'serverRequest/resolved' ||
    event.method === 'rawResponse/completed' ||
    createdPlanImplementationRequest !== null
  );
}

function firstVisibleReceiptAt(events: readonly CodexAppServerEvent[], fallback: string): string {
  return events.find((event) => isRecord(event.params) && typeof event.params.delta === 'string' && event.params.delta.trim())?.receivedAt ?? fallback;
}

function isNonTextModelRequestOutput(itemType: ReturnType<typeof itemTypeFromValue>): boolean {
  return itemType !== 'userMessage' && itemType !== 'agentMessage' && itemType !== 'reasoning';
}

import { classifyAssistantMessage, isReportedTokenFields, parseConversationRouteSwitch, type AsyncQuestionAnswer, type AsyncQuestionResponse, type TurnChangeSet } from '@zeus/shared';
import { reasoningTextSource, userFacingErrorCause } from '@zeus/shared';
import type {
  ConversationState,
  NativeConversationAttachment,
  NativeConversationEvent,
  NativeConversationTranscriptPlacementBatch,
  NativeConversationSnapshot,
  NativeConversationExecutionContext,
  NativeGoalResponse,
  NativeItemSnapshot,
  NativeNextTurnSettings,
  NativePendingRequest,
  NativePlanImplementationRequest,
  NativeProviderSettingsSnapshot,
  NativeProviderValueSnapshot,
  NativeQueuedSubmission,
  NativeQueueSnapshot,
  NativeSessionError,
  NativeSessionItemBuffer,
  NativeSessionMetricsSnapshot,
  NativeSessionState,
  NativeTokenUsageSnapshot,
  NativeTurnFailureSnapshot,
  NativeTurnPlanSnapshot,
  NativeTurnSnapshot,
  NativeUnifiedUsageSnapshot,
  TransportState,
} from './sessionTypes.js';
import { isAssistantDeliverableItem } from './sessionTypes.js';
import { hasUnfinishedConversationTurn } from './conversationQueuePresentation.js';
import { selectPendingExecutionMessage } from './sessionSelectors.js';
import type { ZeusBrowserComment, ZeusBrowserPreparedSubmission } from '@zeus/shared';
import { type ConversationContextDraft, emptyConversationContextDraft, type TaskPushMessageLayout } from '@zeus/shared';
import { mergeConversationContentV2, reconcileConversationHistoryCache } from './conversationSnapshotV2Adapter.js';
import { reasoningSummaryText, reconcileCurrentReasoningItem } from './reasoningSummary.js';
import { isTranscriptContentUpdate } from './transcriptProjection.js';
import { compareTranscriptTimelineOrder, mergeDurableItemResources, mergeTranscriptItem, newestTranscriptPlacement, reconcileTranscriptItems, transcriptContentRevision } from './transcriptReconciliation.js';
import { mergeSystemMessages } from './systemMessageProjection.js';
import { isUnacceptedTranscriptMessage } from './conversationQueuePresentation.js';
import { retainResourcesOwnedByItem } from './conversationResourceProjection.js';

export type NativeSessionAction =
  /** 系统消息命令回执或历史页不推进实时事件水位。 */
  | { type: 'system_messages_loaded'; page: import('@zeus/shared').ConversationSystemMessagePage; history?: boolean }
  | { type: 'transport_changed'; transportState: TransportState; reconnectAttempt?: number; error?: NativeSessionError | null }
  /** 只更新准备状态，不触碰消息、排序、草稿或当前快照。 */
  | { type: 'transcript_initialization_changed'; initializing: boolean }
  /** 全部已加载位置取齐后与缓冲动作一次接管。 */
  | { type: 'transcript_placements_hydrated'; batch: NativeConversationTranscriptPlacementBatch; actions: NativeSessionAction[] }
  | { type: 'snapshot_hydrated'; snapshot: NativeConversationSnapshot }
  | { type: 'snapshot_v2_page_merged'; snapshot: NativeConversationSnapshot }
  | { type: 'v2_content_loaded'; conversationId: string; handle: string; text: string; redacted: boolean }
  /** 只把本页接到同一 AGY 思考块已读位置。 */
  | { type: 'reasoning_text_page'; conversationId: string; key: string; handle: string; offset: number; nextOffset: number; totalCharacters: number; text: string }
  /** 差异全文是按需读取结果，不复用已经消费过的实时事件身份。 */
  | { type: 'turn_change_set_loaded'; changeSet: TurnChangeSet }
  | { type: 'session_metrics_hydrated'; conversationId: string; sessionMetrics: NativeSessionMetricsSnapshot }
  /** 执行现场独立刷新，不重置正文、队列或实时事件水位。 */
  | { type: 'execution_context_hydrated'; conversationId: string; executionContext: NativeConversationExecutionContext }
  | { type: 'goal_hydrated'; conversationId: string; response: NativeGoalResponse }
  | { type: 'next_turn_settings_changed'; settings: NativeNextTurnSettings }
  | {
      type: 'pending_requests_hydrated';
      requests: NativePendingRequest[];
      planImplementationRequests?: NativePlanImplementationRequest[];
      turns?: NativeTurnSnapshot[];
      items?: NativeItemSnapshot[];
    }
  | {
      type: 'plan_implementation_response_accepted';
      request: NativePlanImplementationRequest;
      queue: NativeQueueSnapshot;
      collaborationMode?: 'plan' | 'default';
    }
  | { type: 'queue_hydrated'; queue: NativeQueueSnapshot }
  /** 用户删除答案时携带原题身份，避免迟到的队列回执丢失关联。 */
  | { type: 'queued_submission_deleted'; submissionId: string; clientUserMessageId?: string; questionAnswer?: AsyncQuestionAnswer; queue: NativeQueueSnapshot }
  | { type: 'steering_submission_hydrated'; submission: NativeQueuedSubmission; queue?: NativeQueueSnapshot }
  | { type: 'steering_submission_failed'; submissionId: string; clientUserMessageId?: string; error: NativeSessionError }
  | { type: 'operation_started'; operation: string }
  | { type: 'operation_finished'; operation: string; error?: NativeSessionError | null }
  | { type: 'interrupt_started'; turnId: string }
  | { type: 'interrupt_failed'; turnId: string; previousConversationState: ConversationState; error: NativeSessionError }
  | { type: 'request_resolved'; requestId: string }
  | { type: 'event_received'; event: NativeConversationEvent; suppressRequestAuthority?: boolean }
  | { type: 'draft_changed'; draft: string }
  | { type: 'attachments_changed'; attachments: NativeConversationAttachment[] }
  | { type: 'browser_submission_changed'; browserSubmission: ZeusBrowserPreparedSubmission | null }
  | { type: 'context_draft_changed'; contextDraft: ConversationContextDraft }
  /** 草稿取回仅在收到原删除命令回执后进入编辑器。 */
  | { type: 'draft_return_pending'; pending: NativeSessionState['pendingDraftReturn'] }
  | {
      type: 'send_started';
      clientUserMessageId: string;
      durableClientUserMessageId: string;
      draft: string;
      /** 原始正文可以为空，并与排队卡片的展示摘要独立。 */
      composerDraft?: string;
      attachments: NativeConversationAttachment[];
      submittedAttachments: NativeConversationAttachment[];
      browserSubmission: ZeusBrowserPreparedSubmission | null;
      contextDraft: ConversationContextDraft;
      browserComments: ZeusBrowserComment[];
      delivery: 'queue' | 'steer_now';
      previousConversationState: ConversationState;
      startedAt: string;
      /** 从本地存储恢复的消息须等待权威队列确认后才进入底部。 */
      restored?: boolean;
      queuedUntilHydrated?: boolean;
      preserveComposer?: boolean;
      /** 异步回答的原问题身份，不从可见正文推断。 */
      questionAnswer?: AsyncQuestionAnswer;
      taskPushLayout?: TaskPushMessageLayout;
    }
  | {
      type: 'send_failed';
      clientUserMessageId: string;
      previousConversationState: ConversationState;
      error: NativeSessionError;
    }
  | {
      type: 'send_uncertain';
      clientUserMessageId: string;
      previousConversationState: ConversationState;
      /** 结果待核对属于可自行收敛的内部状态，允许不携带面向用户的错误。 */
      error?: NativeSessionError;
    }
  | { type: 'send_accepted'; clientUserMessageId: string; status: string; messageCreatedAt?: string; submissionId?: string; providerTurnId?: string }
  | { type: 'send_terminal'; clientUserMessageId: string }
  /** 发送结果只读核对的实际次数；零表示核对结束，交回原消息错误组件。 */
  | { type: 'send_reconcile_progress'; clientUserMessageId: string; attempt: number; maxAttempts: number };

export function nativeSessionItemKey(conversationId: string, threadId: string, turnId: string, itemId: string): string {
  return [conversationId, threadId, turnId, itemId].map((part) => encodeURIComponent(part)).join('/');
}

export function createInitialSessionState(): NativeSessionState {
  return {
    transportState: 'disconnected',
    reconnectAttempt: 0,
    providerReconnectAttempt: 0,
    providerReconnectAttempts: 0,
    providerReconnectTurnId: null,
    conversationState: 'native_loading',
    projectId: null,
    conversationId: null,
    providerThreadId: null,
    activeTurnId: null,
    startedTurnId: null,
    currentReasoningItem: null,
    snapshot: null,
    turnsByProviderId: {},
    changeSetsByProviderId: {},
    terminalTurnIds: {},
    items: {},
    itemOrder: [],
    queue: null,
    pendingRequests: [],
    planImplementationRequests: [],
    providerSettings: null,
    tokenUsage: null,
    unifiedUsage: null,
    sessionMetrics: null,
    rateLimits: null,
    mcpStartup: null,
    seenEventIds: {},
    lastSequenceByGeneration: {},
    lastEventId: null,
    draft: '',
    attachments: [],
    browserSubmission: null,
    contextDraft: structuredClone(emptyConversationContextDraft),
    transcriptRevision: 0,
    feedbackEpoch: 0,
    visibleFeedbackEpoch: 0,
    busyOperation: null,
    error: null,
  };
}

/** 将后台取得的权威快照转换为可直接展示和缓存的会话状态。 */
export function createHydratedSessionState(snapshot: NativeConversationSnapshot): NativeSessionState {
  return hydrateSnapshot(
    {
      ...createInitialSessionState(),
      transportState: 'ready',
      projectId: snapshot.projectId,
      conversationId: snapshot.id,
    },
    snapshot,
  );
}

export function sessionReducer(state: NativeSessionState, action: NativeSessionAction): NativeSessionState {
  switch (action.type) {
    case 'system_messages_loaded':
      return state.conversationId === action.page.conversationId
        ? { ...state, systemMessages: mergeSystemMessages(state.systemMessages, action.page.items), systemMessagesCursor: action.history ? action.page.nextCursor : state.systemMessagesCursor }
        : state;
    case 'transcript_initialization_changed':
      return state.transcriptInitializing === action.initializing ? state : { ...state, transcriptInitializing: action.initializing };
    case 'transport_changed':
      return {
        ...state,
        transportState: action.transportState,
        reconnectAttempt: action.reconnectAttempt ?? (action.transportState === 'ready' || action.transportState === 'connecting' || action.transportState === 'disconnected' ? 0 : state.reconnectAttempt),
        error: action.error === undefined ? state.error : action.error,
      };
    case 'transcript_placements_hydrated':
      return reduceTranscriptPlacements(action.actions.reduce(sessionReducer, state), action.batch);
    case 'snapshot_hydrated':
      return hydrateSnapshot(state, action.snapshot);
    case 'snapshot_v2_page_merged':
      return mergeSnapshotV2Page(state, action.snapshot);
    case 'v2_content_loaded':
      return mergeCompleteContent(state, action);
    case 'reasoning_text_page':
      return appendReasoningTextPage(state, action);
    case 'turn_change_set_loaded':
      return mergeTurnChangeSet(state, action.changeSet);
    case 'execution_context_hydrated':
      return state.conversationId === action.conversationId && state.snapshot?.id === action.conversationId
        ? { ...state, snapshot: { ...state.snapshot, executionContext: action.executionContext, snapshotV2: state.snapshot.snapshotV2 ? { ...state.snapshot.snapshotV2, executionContext: action.executionContext } : undefined } }
        : state;
    case 'session_metrics_hydrated': {
      if (state.conversationId !== action.conversationId || state.snapshot?.id !== action.conversationId) return state;
      const currentUpdatedAt = state.sessionMetrics?.updatedAt;
      const nextUpdatedAt = action.sessionMetrics.updatedAt;
      if (currentUpdatedAt && (!nextUpdatedAt || currentUpdatedAt > nextUpdatedAt)) return state;
      return {
        ...state,
        unifiedUsage: action.sessionMetrics.usage,
        sessionMetrics: action.sessionMetrics,
        snapshot: {
          ...state.snapshot,
          usage: action.sessionMetrics.usage,
          sessionMetrics: action.sessionMetrics,
          ...(action.sessionMetrics.usage.contextCapacityEvidence !== undefined ? { contextCapacityEvidence: action.sessionMetrics.usage.contextCapacityEvidence } : {}),
          snapshotV2: state.snapshot.snapshotV2 ? { ...state.snapshot.snapshotV2, sessionMetrics: action.sessionMetrics } : undefined,
        },
      };
    }
    case 'goal_hydrated':
      return state.conversationId === action.conversationId && state.snapshot?.id === action.conversationId
        ? {
            ...state,
            snapshot: {
              ...state.snapshot,
              goal: action.response.goal,
              goalTimeline: action.response.timeline,
              goalCapability: action.response.capability,
            },
          }
        : state;
    case 'next_turn_settings_changed':
      return state.snapshot
        ? {
            ...state,
            snapshot: {
              ...state.snapshot,
              permissionMode: action.settings.permissionMode,
              nextTurnSettings: action.settings,
              ...(action.settings.contextCapacityTokens !== undefined ? { contextCapacityTokens: action.settings.contextCapacityTokens } : {}),
            },
          }
        : state;
    case 'pending_requests_hydrated': {
      const requests = normalizePendingRequests(state, action.requests, action.turns, action.items);
      return {
        ...state,
        pendingRequests: requests,
        planImplementationRequests: action.planImplementationRequests ?? state.planImplementationRequests,
        conversationState: requestConversationState(requests) ?? conversationStateWithoutRequests(state),
      };
    }
    case 'plan_implementation_response_accepted': {
      const nextState: NativeSessionState = {
        ...state,
        planImplementationRequests: [...state.planImplementationRequests.filter((request) => request.id !== action.request.id), action.request],
        snapshot:
          state.snapshot && action.collaborationMode
            ? {
                ...state.snapshot,
                collaborationMode: action.collaborationMode,
              }
            : state.snapshot,
      };
      return projectQueueSubmissionMessages(nextState, action.queue);
    }
    case 'queue_hydrated': {
      return projectQueueSubmissionMessages(state, action.queue);
    }
    case 'queued_submission_deleted':
      return removeQueuedSubmissionProjection(state, action.submissionId, action.clientUserMessageId, action.queue, action.questionAnswer);
    case 'steering_submission_hydrated':
      return projectSteeringSubmission(state, action.submission, action.queue);
    case 'steering_submission_failed':
      return markSteeringSubmissionUnconfirmed(state, action.submissionId, action.clientUserMessageId, action.error);
    case 'operation_started':
      return { ...state, busyOperation: action.operation, error: null };
    case 'operation_finished':
      return state.busyOperation !== action.operation ? state : { ...state, busyOperation: null, error: action.error === undefined ? state.error : action.error };
    case 'interrupt_started':
      return state.activeTurnId !== action.turnId ? state : { ...state, conversationState: 'interrupting', error: null };
    case 'interrupt_failed':
      // 只有仍在停止同一轮次时才能恢复，终态和新轮次优先于旧请求失败。
      if (state.activeTurnId !== action.turnId || state.terminalTurnIds[action.turnId] || state.conversationState !== 'interrupting') return state;
      return { ...state, conversationState: action.previousConversationState, error: action.error };
    case 'request_resolved': {
      const wasPending = state.pendingRequests.some((request) => request.id === action.requestId);
      const pendingRequests = state.pendingRequests.filter((request) => request.id !== action.requestId);
      return {
        ...state,
        pendingRequests,
        feedbackEpoch: wasPending && state.activeTurnId ? state.feedbackEpoch + 1 : state.feedbackEpoch,
        conversationState: requestConversationState(pendingRequests) ?? conversationStateWithoutRequests(state),
      };
    }
    case 'event_received':
      return reduceNativeEvent(state, action.event, action.suppressRequestAuthority === true);
    case 'draft_changed':
      return { ...state, draft: action.draft };
    case 'attachments_changed':
      return { ...state, attachments: action.attachments };
    case 'browser_submission_changed':
      return { ...state, browserSubmission: action.browserSubmission };
    case 'context_draft_changed':
      return { ...state, contextDraft: action.contextDraft };
    case 'draft_return_pending':
      return { ...state, pendingDraftReturn: action.pending, transcriptRevision: state.transcriptRevision + 1 };
    case 'send_started':
      return addOptimisticUserItem(state, action);
    case 'send_reconcile_progress': {
      /** 迟到进度不能覆盖已经接纳或失败的消息。 */
      const entry = optimisticUserItemEntry(state, action.clientUserMessageId);
      if (!entry || entry[1].status !== 'unconfirmed') return state;
      /** 进度只属于当前消息，不写入会话连接状态。 */
      const [key, item] = entry;
      return {
        ...state,
        items: { ...state.items, [key]: { ...item, payload: { ...item.payload, deliveryReconnectAttempt: action.attempt, deliveryReconnectAttempts: action.maxAttempts } } },
        transcriptRevision: state.transcriptRevision + 1,
      };
    }
    case 'send_failed': {
      const optimisticEntry = optimisticUserItemEntry(state, action.clientUserMessageId);
      const optimisticKey = optimisticEntry?.[0] ?? optimisticUserItemKey(state, action.clientUserMessageId);
      const optimistic = optimisticEntry?.[1];
      if (!optimistic || !['pending', 'unconfirmed'].includes(optimistic.status)) return state;
      return {
        ...state,
        ...(optimistic
          ? {
              items: {
                ...state.items,
                [optimisticKey]: {
                  ...optimistic,
                  status: 'failed',
                  payload: {
                    ...optimistic.payload,
                    deliveryError: action.error,
                  },
                },
              },
            }
          : {}),
        transcriptRevision: state.transcriptRevision + (optimisticEntry ? 1 : 0),
      };
    }
    case 'send_uncertain': {
      const optimisticEntry = optimisticUserItemEntry(state, action.clientUserMessageId);
      const optimisticKey = optimisticEntry?.[0] ?? optimisticUserItemKey(state, action.clientUserMessageId);
      const optimistic = optimisticEntry?.[1];
      if (!optimistic || !['pending', 'unconfirmed'].includes(optimistic.status)) return state;
      return {
        ...state,
        ...(optimistic
          ? {
              items: {
                ...state.items,
                [optimisticKey]: {
                  ...optimistic,
                  status: 'unconfirmed',
                  payload: {
                    ...optimistic.payload,
                    ...(action.error ? { deliveryError: action.error } : {}),
                  },
                },
              },
            }
          : {}),
        transcriptRevision: state.transcriptRevision + (optimistic ? 1 : 0),
      };
    }
    case 'send_accepted': {
      const optimisticEntry = optimisticUserItemEntry(state, action.clientUserMessageId);
      const optimisticKey = optimisticEntry?.[0] ?? optimisticUserItemKey(state, action.clientUserMessageId);
      const optimistic = optimisticEntry?.[1];
      if (!optimistic) return state;
      /** 较晚返回的接纳回执只补身份，不能覆盖已经收到的队列暂停或失败。 */
      const queuedSubmission = !action.providerTurnId ? state.queue?.submissions.find((submission) => submission.id === action.submissionId || submission.clientUserMessageId === action.clientUserMessageId) : undefined;
      // 接纳只补充稳定身份；本地消息必须保留到同一 Provider 消息在一次状态更新中原位接管。
      const terminal = action.providerTurnId ? state.terminalTurnIds[action.providerTurnId] : undefined;
      const payload: Record<string, unknown> = {
        ...optimistic.payload,
        ...(action.submissionId ? { submissionId: action.submissionId } : {}),
      };
      if (queuedSubmission) Object.assign(payload, mergeSubmissionUserMessagePayload(payload, queuedSubmission));
      // 服务端已经接纳，不再保留本地等待恢复的临时标记。
      delete payload.queuedUntilHydrated;
      /** 实时队列优先于迟到回执，已确认轮次终态优先于两者。 */
      const acceptedStatus = terminal ? 'completed' : (queuedSubmission?.status ?? action.status);
      if (acceptedStatus === 'active' || acceptedStatus === 'completed' || acceptedStatus === 'resolved') {
        delete payload.pausedReason;
        delete payload.error;
        delete payload.deliveryError;
      }
      return {
        ...state,
        items: {
          ...state.items,
          [optimisticKey]: {
            ...optimistic,
            messageCreatedAt: action.messageCreatedAt ?? optimistic.messageCreatedAt,
            ...(action.providerTurnId ? { turnId: action.providerTurnId } : {}),
            status: acceptedStatus,
            payload,
            // 提交终态只证明调度结束；持久正文到达前仍由本地显示记录持有，不能伪装成 Provider 正文。
            optimistic: optimistic.optimistic,
          },
        },
        transcriptRevision: state.transcriptRevision + 1,
      };
    }
    case 'send_terminal': {
      /** 明确未执行或已删除只移除本地临时项，已经持久化的同身份正文继续保留。 */
      const optimisticEntry = optimisticUserItemEntry(state, action.clientUserMessageId);
      if (!optimisticEntry) return state;
      const [optimisticKey] = optimisticEntry;
      return {
        ...state,
        items: Object.fromEntries(Object.entries(state.items).filter(([key]) => key !== optimisticKey)),
        itemOrder: state.itemOrder.filter((key) => key !== optimisticKey),
        transcriptRevision: state.transcriptRevision + 1,
      };
    }
  }
}

/** 权威快照按持久显示身份接管缓存，轮次编号变化不产生第二份正文。 */
function hydrateSnapshot(state: NativeSessionState, incomingSnapshot: NativeConversationSnapshot, reconcileHistoryCache = true): NativeSessionState {
  const historyReconciliation = reconcileHistoryCache ? reconcileConversationHistoryCache(state.snapshot, incomingSnapshot) : { snapshot: incomingSnapshot, preserveCachedHistory: true };
  /** 正文页不能把较新的队列事实回退到请求发出时。 */
  const snapshot =
    state.queue && state.queue.throughEventSeq > historyReconciliation.snapshot.queue.throughEventSeq ? { ...historyReconciliation.snapshot, queue: state.queue, submissions: state.queue.submissions } : historyReconciliation.snapshot;
  /** 有界首屏未包含的已结束轮次仍可能拥有缓存过程；轮次身份必须随过程一起保留。 */
  const cachedTurns = state.conversationId === snapshot.id ? Object.values(state.turnsByProviderId).filter((turn) => isTerminalTurnStatus(turn.status)) : [];
  /** 首屏中的轮次仍以本次权威结果为准，缓存只补齐首屏范围外的归属。 */
  const knownTurns = [...new Map([...cachedTurns, ...snapshot.turns].map((turn) => [turn.providerTurnId ?? turn.id, turn])).values()];
  const turnsByProviderId = Object.fromEntries(knownTurns.filter((turn) => turn.providerTurnId).map((turn) => [turn.providerTurnId!, turn]));
  const providerTurnIdByLocalId = new Map(knownTurns.filter((turn) => turn.providerTurnId).map((turn) => [turn.id, turn.providerTurnId!]));
  const providerItemIdByLocalId = new Map(snapshot.items.filter((item) => item.providerItemId).map((item) => [item.id, item.providerItemId!]));
  const items: Record<string, NativeSessionItemBuffer> = {};
  const orderedItems: Array<{ key: string; order: number | null; stableIndex: number }> = [];
  const threadId = snapshot.providerThreadId ?? 'unbound-thread';
  const previousUserItemKeys = new Map<string, string>();
  const previousUserStableIndexes = new Map<string, number>();
  const previousItemStableIndexes = new Map(state.itemOrder.map((key, index) => [key, index]));
  /** 跨来源投影只认持久显示身份。 */
  const previousItemsByEntryId = new Map(Object.values(state.items).flatMap((item) => (item.transcript ? [[item.transcript.placement.entryId, item] as const] : [])));
  /**
   * 本地乐观条目提前声明它将来对应的持久显示身份。
   * 落库条目带着同一身份到达时必须接管这条本地条目，不能并存成第二个气泡。
   */
  const previousUserEntryByDurableIdentity = new Map<string, { key: string; item: NativeSessionItemBuffer }>();
  const previousItemsByProviderId = new Map<string, NativeSessionItemBuffer>();
  const previousItemsByLocalId = new Map<string, NativeSessionItemBuffer>();
  const previousUserItemsByClientId = new Map<string, NativeSessionItemBuffer>();
  const previousUserItemsBySubmissionId = new Map<string, NativeSessionItemBuffer>();
  state.itemOrder.forEach((key, index) => {
    const item = state.items[key];
    if (!item || item.conversationId !== snapshot.id) return;
    if (item.providerItemId) previousItemsByProviderId.set(item.providerItemId, item);
    if (item.localItemId) previousItemsByLocalId.set(item.localItemId, item);
    if (!isUserMessageItem(item)) return;
    const durableIdentity = durableUserMessageIdentity(item);
    if (durableIdentity) previousUserEntryByDurableIdentity.set(durableIdentity, { key, item });
    const submissionId = stringValue(item.payload.submissionId);
    if (submissionId) previousUserItemsBySubmissionId.set(submissionId, item);
    for (const clientId of userMessageClientIds(item)) {
      previousUserItemKeys.set(clientId, key);
      previousUserStableIndexes.set(clientId, index);
      previousUserItemsByClientId.set(clientId, item);
    }
  });
  let stableIndex = 0;
  const providerItemKeyById = new Map<string, string>();
  const providerUserItemKeyByClientId = new Map<string, string>();
  const durableClientIds = new Set<string>();
  const durableUserClientIds = new Set<string>();
  const stableIndexForClient = (clientId: string | null): number => {
    const previousIndex = clientId ? previousUserStableIndexes.get(clientId) : undefined;
    if (previousIndex !== undefined) {
      stableIndex = Math.max(stableIndex, previousIndex + 1);
      return previousIndex;
    }
    return stableIndex++;
  };

  for (const item of reconcileTranscriptItems([], snapshot.items).items) {
    if ((state.removedTranscriptEntryIds?.[item.transcript.placement.entryId] ?? -1) >= item.transcript.placement.placementRevision) continue;
    const turnId = providerTurnIdByLocalId.get(item.turnId) ?? item.turnId;
    const itemId = item.providerItemId ?? item.id;
    const timelineAt = item.startedAt ?? item.updatedAt;
    const itemSubmissionId = isUserMessageType(item.type) ? stringValue(item.payload.submissionId) : null;
    let itemClientId = isUserMessageType(item.type) ? (stringValue(item.payload.clientId) ?? stringValue(item.payload.clientUserMessageId)) : null;
    /** 同一条用户消息无论先到的是本地气泡还是落库条目，都按持久显示身份认作一条。 */
    const durableIdentityEntry = isUserMessageType(item.type) ? previousUserEntryByDurableIdentity.get(item.transcript.placement.entryId) : undefined;
    /** 活动预览可能缺少客户端身份；相同 Provider 消息仍应接管原输入，不重复加入正文顺序。 */
    const previousProviderItem = item.providerItemId ? previousItemsByProviderId.get(item.providerItemId) : undefined;
    const previousUserItem =
      (itemClientId ? previousUserItemsByClientId.get(itemClientId) : undefined) ??
      (itemSubmissionId ? previousUserItemsBySubmissionId.get(itemSubmissionId) : undefined) ??
      durableIdentityEntry?.item ??
      (isUserMessageType(item.type) && previousProviderItem?.turnId === turnId && isUserMessageItem(previousProviderItem) ? previousProviderItem : undefined);
    itemClientId ??= previousUserItem ? (userMessageClientIds(previousUserItem)[0] ?? null) : null;
    const existingProviderUserKey = itemClientId ? providerUserItemKeyByClientId.get(itemClientId) : undefined;
    if (existingProviderUserKey) {
      // Provider 可能用多个 item 回放同一客户端用户消息；别名也要指向已有可见项，
      // 否则其持久消息会失去身份并以原始纯文本再次进入时间线。
      if (item.providerItemId) providerItemKeyById.set(item.providerItemId, existingProviderUserKey);
      continue;
    }
    // 同一条用户消息从本地发送态交接为 Provider item 时沿用可见身份，避免气泡被卸载后重建。
    const key =
      (itemClientId ? previousUserItemKeys.get(itemClientId) : undefined) ??
      durableIdentityEntry?.key ??
      previousItemsByEntryId.get(item.transcript.placement.entryId)?.key ??
      nativeSessionItemKey(snapshot.id, threadId, turnId, item.transcript.placement.entryId);
    // 资源分页已经补齐到 Renderer 后，后续轻量权威快照仍可能只携带正文、把 resources
    // 投影为空。资源属于同一持久 item 的展示增量，必须按稳定身份合并，不能在新一轮
    // 对账时倒退为“图片不可用”。
    const previousDurableItem =
      previousItemsByEntryId.get(item.transcript.placement.entryId) ?? state.items[key] ?? (item.providerItemId ? previousItemsByProviderId.get(item.providerItemId) : undefined) ?? previousItemsByLocalId.get(item.id);
    const previousCompleteContent = matchingCompleteContent(previousDurableItem, item);
    const projectedPayload = previousUserItem ? mergeStableUserMessagePresentation(previousUserItem.payload, item.payload) : item.payload;
    items[key] = {
      key,
      conversationId: snapshot.id,
      threadId,
      turnId,
      itemId,
      ...(item.providerItemId ? { providerItemId: item.providerItemId } : {}),
      localItemId: item.id,
      type: item.type,
      status: item.status,
      phase: item.phase,
      protocolFamily: item.protocolFamily ?? null,
      stageId: item.stageId ?? null,
      text: previousCompleteContent?.text ?? item.text,
      payload: previousCompleteContent ? preserveCompleteContentPayload(projectedPayload, previousCompleteContent) : projectedPayload,
      resources: mergeDurableItemResources(previousDurableItem?.resources, item.resources),
      timelineAt,
      updatedAt: item.updatedAt,
      messageCreatedAt: item.messageCreatedAt,
      transcript: item.transcript,
      ...(itemClientId ? { clientUserMessageId: itemClientId, durableClientUserMessageId: itemClientId } : {}),
    };
    if (previousDurableItem) items[key] = mergeSnapshotPageItem(previousDurableItem, items[key]!, key);
    orderedItems.push({ key, order: items[key]!.transcript?.placement.order ?? null, stableIndex: stableIndexForClient(itemClientId) });
    if (item.providerItemId) providerItemKeyById.set(item.providerItemId, key);
    if (itemClientId) {
      durableClientIds.add(itemClientId);
      providerUserItemKeyByClientId.set(itemClientId, key);
    }
  }

  // Snapshot V2 的权威首屏只重新拥有有界历史，不代表已经分页取得的旧正文和过程被删除。
  // 普通水合必须保留稳定页与仍属当前活动轮次的过程项，否则每次新轮次对账都会让旧命令消失。
  const activeTurnIdentities = new Set(
    snapshot.turns.filter((turn) => turn.status === 'running' || turn.status === 'dispatching' || turn.status === 'waiting').flatMap((turn) => [turn.id, turn.providerTurnId].filter((identity): identity is string => Boolean(identity))),
  );
  const projectedLocalItemIds = new Set(
    Object.values(items)
      .map((item) => item.localItemId)
      .filter((identity): identity is string => Boolean(identity)),
  );
  const projectedProviderItemIds = new Set(
    Object.values(items)
      .map((item) => item.providerItemId)
      .filter((identity): identity is string => Boolean(identity)),
  );
  /** 来源行和轮次编号可以变化；同一持久正文只能在缓存中占一个位置。 */
  const projectedEntryIds = new Set(Object.values(items).flatMap((item) => (item.transcript ? [item.transcript.placement.entryId] : [])));
  for (const key of state.itemOrder) {
    const previous = state.items[key];
    if (
      !previous ||
      previous.conversationId !== snapshot.id ||
      key in items ||
      (previous.transcript ? projectedEntryIds.has(previous.transcript.placement.entryId) : false) ||
      (previous.localItemId ? projectedLocalItemIds.has(previous.localItemId) : false) ||
      (previous.providerItemId ? projectedProviderItemIds.has(previous.providerItemId) : false) ||
      !shouldPreserveBoundedTranscriptItem(previous, activeTurnIdentities, historyReconciliation.preserveCachedHistory)
    )
      continue;
    items[key] = previous;
    if (previous.transcript) projectedEntryIds.add(previous.transcript.placement.entryId);
    orderedItems.push({
      key,
      order: previous.transcript?.placement.order ?? null,
      stableIndex: previousItemStableIndexes.get(key) ?? stableIndex++,
    });
  }

  for (const message of snapshot.messages) {
    const clientUserMessageId = stringValue(message.metadata.clientUserMessageId);
    if (clientUserMessageId) durableClientIds.add(clientUserMessageId);
    // Native assistant content is represented by the provider item DTO, which has the
    // provider turn/item identity needed for incremental reconciliation.
    if (message.role === 'assistant') continue;
    if (message.role === 'user' && clientUserMessageId && durableUserClientIds.has(clientUserMessageId)) continue;
    if (message.role === 'user' && clientUserMessageId) durableUserClientIds.add(clientUserMessageId);
    const providerItemKey = message.providerItemId ? providerItemKeyById.get(message.providerItemId) : clientUserMessageId ? providerUserItemKeyByClientId.get(clientUserMessageId) : undefined;
    if (message.role === 'user' && providerItemKey) {
      const providerItem = items[providerItemKey];
      if (providerItem) {
        items[providerItemKey] = {
          ...providerItem,
          status: 'completed',
          text: message.content || providerItem.text,
          payload: {
            ...providerItem.payload,
            ...message.metadata,
            ...(clientUserMessageId ? { clientId: clientUserMessageId } : {}),
          },
          resources: message.resources ?? providerItem.resources,
          optimistic: false,
          ...(clientUserMessageId ? { clientUserMessageId, durableClientUserMessageId: clientUserMessageId } : {}),
          updatedAt: message.createdAt,
          messageCreatedAt: message.createdAt,
        };
        continue;
      }
    }
    const turnId = `message:${message.id}`;
    const key = (clientUserMessageId ? previousUserItemKeys.get(clientUserMessageId) : undefined) ?? nativeSessionItemKey(snapshot.id, threadId, turnId, message.id);
    const previousUserItem = message.role === 'user' && clientUserMessageId ? previousUserItemsByClientId.get(clientUserMessageId) : undefined;
    items[key] = {
      key,
      conversationId: snapshot.id,
      threadId,
      turnId,
      itemId: message.id,
      localItemId: message.id,
      type: message.role === 'user' ? 'userMessage' : `${message.role}Message`,
      status: 'completed',
      phase: stringValue(message.metadata.phase) ?? 'prework',
      text: message.content,
      payload: previousUserItem ? mergeStableUserMessagePresentation(previousUserItem.payload, message.metadata) : message.metadata,
      resources: message.resources ?? [],
      optimistic: false,
      ...(clientUserMessageId ? { clientUserMessageId } : {}),
      ...(message.providerItemId ? { providerItemId: message.providerItemId } : {}),
      timelineAt: message.createdAt,
      updatedAt: message.createdAt,
      messageCreatedAt: message.createdAt,
    };
    orderedItems.push({ key, order: null, stableIndex: stableIndexForClient(clientUserMessageId) });
  }

  /** 退出记录拥有原消息的展示权，无论送达结论如何都接管本地副本。 */
  const recoveredSubmissions = snapshot.queue.recoveredSubmissions ?? [];
  const recoveredIds = new Set(recoveredSubmissions.map((submission) => submission.id));
  // 本地用户消息由 Renderer 持有，直到同一客户端身份的持久正文在本次归约中原位接管。
  const submissionsByClientId = new Map([...snapshot.submissions, ...recoveredSubmissions].flatMap((submission) => (submission.clientUserMessageId ? [[submission.clientUserMessageId, submission] as const] : [])));
  for (const key of state.itemOrder) {
    const item = state.items[key];
    if (!item?.optimistic || item.conversationId !== snapshot.id || key in items) continue;
    /** 明确失败、删除、取消或人工确认不会产生 Provider 用户正文，本地临时项应按权威终态退出。 */
    const terminalSubmission = userMessageClientIds(item)
      .map((clientId) => submissionsByClientId.get(clientId))
      .find((submission) => submission && (recoveredIds.has(submission.id) || ['failed', 'deleted', 'cancelled'].includes(submission.status) || submission.pausedReason === 'user_confirmation'));
    if (terminalSubmission) continue;
    if ((item.clientUserMessageId && durableClientIds.has(item.clientUserMessageId)) || (item.durableClientUserMessageId && durableClientIds.has(item.durableClientUserMessageId))) continue;
    items[key] = item;
    orderedItems.push({ key, order: item.transcript?.placement.order ?? null, stableIndex: stableIndexForClient(item.clientUserMessageId ?? item.durableClientUserMessageId ?? null) });
  }

  const activeTurnId = activeTurnFromSnapshot(snapshot);
  // 同一会话的按需页可能早于实时更新；摘要也不能抹掉同一修订已经读到的全文。
  const changeSetsByProviderId = mergeTurnChangeSets(state.conversationId === snapshot.id ? state.changeSetsByProviderId : {}, snapshot.changeSets ?? []);
  const terminalTurnIds = { ...state.terminalTurnIds };
  for (const turn of snapshot.turns) {
    if (!isTerminalTurnStatus(turn.status)) continue;
    for (const identity of [turn.id, turn.providerTurnId]) {
      if (identity) terminalTurnIds[identity] = terminalStatus(turn.status);
    }
  }
  const previousRequests = new Map(state.pendingRequests.map((request) => [request.id, request]));
  const pendingRequests = normalizePendingRequestsWithMaps(snapshot.requests, providerTurnIdByLocalId, providerItemIdByLocalId).map((request) => {
    const placement = newestTranscriptPlacement(previousRequests.get(request.id)?.transcript, request.transcript);
    return request.transcript && placement ? { ...request, transcript: { ...request.transcript, placement } } : request;
  });
  const projectedItemOrder = orderedItems
    .sort((left, right) => {
      if (left.order !== null && right.order !== null) return left.order - right.order;
      return left.stableIndex - right.stableIndex;
    })
    .map((entry) => entry.key);
  /** 轻量快照会合并旧资源，合并之后仍须按权威消息归属去掉历史错误关联。 */
  const resourceMetadataById = new Map((snapshot.v2Paging?.resources.items ?? []).map((resource) => [resource.id, resource]));
  for (const [key, item] of Object.entries(items)) {
    if (!isUserMessageItem(item)) continue;
    /** 只移除已被权威元数据明确归给其他消息的资源。 */
    const ownedResources = retainResourcesOwnedByItem(item.resources, item.localItemId ?? item.itemId, item.transcript?.placement.entryId, resourceMetadataById);
    if (ownedResources !== item.resources) items[key] = { ...item, resources: ownedResources };
  }
  const stableItems = reuseEquivalentSessionItems(state.items, items);
  /** 只为仍在页面缓存中的条目保留额外摘要，避免轮次缓存无界增长。 */
  const retainedTurnIds = new Set(Object.values(stableItems).map((item) => item.turnId));
  /** 首屏摘要和已缓存过程共用同一份轮次集合，后续分页才能继续使用本地轮次编号。 */
  const retainedTurns = knownTurns.filter((turn) => snapshot.turns.some((incoming) => incoming.id === turn.id) || retainedTurnIds.has(turn.id) || Boolean(turn.providerTurnId && retainedTurnIds.has(turn.providerTurnId)));
  for (const [identity, turn] of Object.entries(turnsByProviderId)) {
    if (!retainedTurns.includes(turn)) delete turnsByProviderId[identity];
  }
  const itemOrder = sameStringArray(state.itemOrder, projectedItemOrder) ? state.itemOrder : projectedItemOrder;
  const activeTurnChanged = Boolean(activeTurnId && state.activeTurnId !== activeTurnId);
  const requestResolvedBySnapshot = Boolean(
    activeTurnId && pendingRequests.some((request) => request.turnId === activeTurnId && request.status === 'resolved' && state.pendingRequests.some((previous) => previous.id === request.id && previous.status !== 'resolved')),
  );
  const feedbackEpoch = activeTurnChanged || requestResolvedBySnapshot ? state.feedbackEpoch + 1 : state.feedbackEpoch;
  const latestResolutionAt = activeTurnId ? latestResolvedRequestAt(pendingRequests, activeTurnId) : null;
  const hasVisibleActiveFeedback = activeTurnId
    ? Object.values(items).some((item) => item.turnId === activeTurnId && itemProvidesVisibleFeedback(item) && (!latestResolutionAt || (item.updatedAt ?? item.timelineAt ?? '') >= latestResolutionAt))
    : false;
  /** 当前摘要只取权威活动投影，不从已缓存的历史过程选取。 */
  const reasoningSnapshot = activeTurnId
    ? snapshot.items.toReversed().find((item) => item.turnId === activeTurnId && item.type === 'reasoning' && item.status !== 'failed' && item.payload.v2ContentKind === 'active_item' && reasoningSummaryText(item))
    : undefined;
  /** 复用条目的显示身份，摘要正文仍由权威活动投影拥有。 */
  const reasoningBuffer = reasoningSnapshot ? Object.values(stableItems).find((item) => item.localItemId === reasoningSnapshot.id) : undefined;
  /** 旧快照不能覆盖比它更新的实时摘要。 */
  const currentReasoningItem =
    reasoningSnapshot && reasoningBuffer
      ? reasoningTextSource(reasoningSnapshot.payload)
        ? reasoningBuffer
        : { ...reasoningBuffer, text: reasoningSnapshot.text, payload: reasoningSnapshot.payload, transcript: reasoningSnapshot.transcript, updatedAt: reasoningSnapshot.updatedAt }
      : null;
  /** 仅活动轮次保留连接提示；权威终态快照也能清除漏收结束事件留下的进度。 */
  const retainProviderRetry = state.providerThreadId === snapshot.providerThreadId && snapshot.turns.some((turn) => turn.providerTurnId === state.providerReconnectTurnId && ['running', 'waiting'].includes(turn.status));
  /** 同一会话的轻量首屏省略统计时，保留已从独立接口或实时事件取得的结果。 */
  const deferredMetrics = state.conversationId === snapshot.id && snapshot.snapshotV2?.sessionMetrics === null;
  const sessionMetrics = snapshot.sessionMetrics ?? (deferredMetrics ? state.sessionMetrics : null);
  /** 供应商回执还包含当前线程的上下文，切换模型分段后必须重新读取。 */
  const tokenUsage = snapshot.tokenUsage ?? (deferredMetrics && state.providerThreadId === snapshot.providerThreadId ? state.tokenUsage : null);
  return {
    ...state,
    systemMessages: mergeSystemMessages(state.conversationId === snapshot.id ? state.systemMessages : undefined, snapshot.systemMessages?.items ?? []),
    systemMessagesCursor: state.conversationId === snapshot.id && state.systemMessagesCursor !== undefined ? state.systemMessagesCursor : (snapshot.systemMessages?.nextCursor ?? null),
    projectId: snapshot.projectId,
    conversationId: snapshot.id,
    providerThreadId: snapshot.providerThreadId,
    providerReconnectAttempt: retainProviderRetry ? state.providerReconnectAttempt : 0,
    providerReconnectAttempts: retainProviderRetry ? state.providerReconnectAttempts : 0,
    providerReconnectTurnId: retainProviderRetry ? state.providerReconnectTurnId : null,
    activeTurnId,
    startedTurnId: activeTurnId,
    currentReasoningItem: reconcileCurrentReasoningItem(state.conversationId === snapshot.id ? state.currentReasoningItem : null, currentReasoningItem, activeTurnId && !terminalTurnIds[activeTurnId] ? activeTurnId : null),
    snapshot: { ...snapshot, ...(sessionMetrics ? { sessionMetrics, usage: sessionMetrics.usage } : {}), turns: retainedTurns, changeSets: Object.values(changeSetsByProviderId) },
    turnsByProviderId,
    changeSetsByProviderId,
    terminalTurnIds,
    items: stableItems,
    itemOrder,
    transcriptLiveItemKeys: [],
    queue: snapshot.queue,
    pendingRequests,
    planImplementationRequests: snapshot.planImplementationRequests ?? [],
    providerSettings: snapshot.providerSettings ?? null,
    tokenUsage,
    unifiedUsage: sessionMetrics?.usage ?? snapshot.usage,
    sessionMetrics,
    rateLimits: snapshot.rateLimits ?? null,
    mcpStartup: snapshot.mcpStartup ?? null,
    conversationState: requestConversationState(pendingRequests) ?? conversationStateFromSnapshot(snapshot),
    transcriptRevision: state.transcriptRevision + (stableItems === state.items && itemOrder === state.itemOrder ? 0 : 1),
    feedbackEpoch,
    visibleFeedbackEpoch: hasVisibleActiveFeedback ? feedbackEpoch : Math.min(state.visibleFeedbackEpoch, feedbackEpoch),
    error: null,
  };
}

/** 按修订合并变更集；同一修订优先保留完整差异。 */
function mergeTurnChangeSets(current: Record<string, TurnChangeSet>, incoming: TurnChangeSet[]): Record<string, TurnChangeSet> {
  // 映射沿用 Provider 轮次身份，保证卡片与审阅面板读取同一份数据。
  const merged = { ...current };
  for (const changeSet of incoming) {
    // 较旧响应和同修订摘要都不能覆盖已加载的正文。
    const previous = merged[changeSet.providerTurnId];
    if (previous?.id === changeSet.id && (previous.updatedAt > changeSet.updatedAt || (previous.updatedAt === changeSet.updatedAt && previous.contentProjection !== 'summary' && changeSet.contentProjection === 'summary'))) continue;
    merged[changeSet.providerTurnId] = changeSet;
  }
  return merged;
}

/** 将实时摘要和按需全文同步合入快照，避免后续资源分页把差异正文清空。 */
function mergeTurnChangeSet(state: NativeSessionState, changeSet: TurnChangeSet): NativeSessionState {
  if (changeSet.conversationId !== state.conversationId || changeSet.projectId !== state.projectId || !changeSet.providerTurnId) return state;
  // 读取结果只更新展示数据，不推进实时事件游标。
  const changeSetsByProviderId = mergeTurnChangeSets(state.changeSetsByProviderId, [changeSet]);
  return {
    ...state,
    changeSetsByProviderId,
    snapshot: state.snapshot ? { ...state.snapshot, changeSets: Object.values(changeSetsByProviderId) } : null,
    transcriptRevision: state.transcriptRevision + 1,
  };
}

const boundedProcessItemTypes = new Set(['commandexecution', 'command', 'mcptoolcall', 'dynamictoolcall', 'websearch', 'imageview', 'toolcall', 'tool', 'filechange', 'file', 'contextcompaction', 'providerevent']);

function shouldPreserveBoundedTranscriptItem(item: NativeSessionItemBuffer, activeTurnIdentities: ReadonlySet<string>, preserveCachedHistory: boolean): boolean {
  // 有界首屏不包含较早输入，不代表该输入被删除；已接纳身份由显示位置接口校正或移除。
  if (isUserMessageItem(item) && !isUnacceptedTranscriptMessage(item) && sessionTranscriptEntryId(item)) return true;
  // 弱网水合不能删除尚未被服务端持久条目接管的本地输入；相同身份到达时会在上游原位合并。
  if (item.optimistic) return isUserMessageItem(item);
  // resources 分页会为没有 Provider 正文 item 的交付物合成稳定条目。后续首屏权威
  // 快照不重复携带 resources，不能因此把已取回的图片或文件从正文时间线删除。
  if (typeof item.payload.v2SyntheticAssistantDeliverableItemId === 'string' && isAssistantDeliverableItem(item)) return true;
  const contentKind = stringValue(item.payload.v2ContentKind);
  if (contentKind === 'model_history') return preserveCachedHistory && isTerminalItemStatus(item.status);
  if (contentKind === 'active_item') return activeTurnIdentities.has(item.turnId);
  const type = item.type.toLocaleLowerCase().replace(/[\s_\-/]+/gu, '');
  const processItem = contentKind === 'process_detail' || boundedProcessItemTypes.has(type);
  return processItem && (isTerminalItemStatus(item.status) || activeTurnIdentities.has(item.turnId));
}

function mergeSnapshotPageItem(previous: NativeSessionItemBuffer, projected: NativeSessionItemBuffer, canonicalKey: string): NativeSessionItemBuffer {
  const merged = mergeTranscriptItem(previous, projected);
  return {
    ...merged,
    key: canonicalKey,
    optimistic: previous.optimistic === true && projected.optimistic === true,
    resources: mergeDurableItemResources(previous.resources, projected.resources),
    timelineAt: previous.timelineAt ?? projected.timelineAt,
  };
}

/** 判断热缓存中的完整内容能否安全复用于同一个不可变句柄。 */
function matchingCompleteContent(previous: NativeSessionItemBuffer | undefined, projected: Pick<NativeSessionItemBuffer, 'payload'>): NativeSessionItemBuffer | null {
  const contentKind = projected.payload.v2ContentKind;
  const projectedTranscript = 'transcript' in projected ? (projected as NativeSessionItemBuffer).transcript : undefined;
  if (previous?.transcript && projectedTranscript && transcriptContentRevision(previous.transcript) !== transcriptContentRevision(projectedTranscript)) return null;
  if (!previous || (contentKind !== 'model_history' && contentKind !== 'process_detail') || projected.payload.v2ContentTruncated !== true) return null;
  const projectedHandle = stringValue(projected.payload.v2ContentHandle);
  if (!projectedHandle) return null;
  if (previous.payload.v2ContentKind === contentKind && previous.payload.v2ContentCompleteHandle === projectedHandle && previous.payload.v2ContentTruncated === false) return previous;
  // 同一内容修订下，实时通道已经落地的完整正文可直接接管截断快照句柄，避免重复拉取与闪烁；用户消息仍需按句柄还原批注等结构化字段。
  const previousComplete = previous.payload.v2ContentTruncated !== true && previous.payload.v2PayloadTruncated !== true && previous.payload.v2TextTruncated !== true;
  return contentKind === 'model_history' && !isUserMessageItem(previous) && previousComplete && Boolean(previous.text) && Boolean(previous.transcript) && Boolean(projectedTranscript) && transcriptContentRevision(previous.transcript) > 0
    ? previous
    : null;
}

/** 合并权威投影时保留已按句柄读取的完整正文或过程详情。 */
function preserveCompleteContentPayload(payload: Record<string, unknown>, completeContent: NativeSessionItemBuffer): Record<string, unknown> {
  return {
    ...payload,
    ...(completeContent.payload.content !== undefined ? { content: completeContent.payload.content } : typeof payload.content === 'string' ? { content: completeContent.text } : {}),
    ...(completeContent.payload.detail !== undefined ? { detail: completeContent.payload.detail } : {}),
    ...(completeContent.payload.displayText !== undefined ? { displayText: completeContent.payload.displayText } : {}),
    ...(completeContent.payload.composerDraft !== undefined ? { composerDraft: completeContent.payload.composerDraft } : {}),
    ...(completeContent.payload.attachments !== undefined ? { attachments: completeContent.payload.attachments } : {}),
    ...(completeContent.payload.browserComments !== undefined ? { browserComments: completeContent.payload.browserComments } : {}),
    ...(completeContent.payload.taskPushLayout !== undefined ? { taskPushLayout: completeContent.payload.taskPushLayout } : {}),
    ...(completeContent.payload.conversationContext !== undefined ? { conversationContext: completeContent.payload.conversationContext } : {}),
    v2ContentTruncated: false,
    v2ContentCompleteHandle: completeContent.payload.v2ContentCompleteHandle ?? payload.v2ContentHandle,
    v2ContentRedacted: completeContent.payload.v2ContentRedacted === true || payload.v2ContentRedacted === true,
  };
}

/** 将续页接到原文末尾，较晚返回的页不能覆盖已收到的实时文字。 */
function appendReasoningTextPage(state: NativeSessionState, action: Extract<NativeSessionAction, { type: 'reasoning_text_page' }>): NativeSessionState {
  const item = state.items[action.key];
  const source = item && reasoningTextSource(item.payload);
  if (state.conversationId !== action.conversationId || !source || source.handle !== action.handle || source.readCharacters !== action.offset) return state;
  const nextSource = { ...source, readCharacters: action.nextOffset, totalCharacters: Math.max(source.totalCharacters, action.totalCharacters) };
  const text = item.text + action.text;
  const next = { ...item, text, payload: { ...item.payload, reasoningTextSource: nextSource } };
  const snapshot = state.snapshot;
  const snapshotItem = snapshot?.items.find((entry) => reasoningTextSource(entry.payload)?.handle === action.handle);
  return {
    ...state,
    items: { ...state.items, [action.key]: next },
    currentReasoningItem: reasoningTextSource(state.currentReasoningItem?.payload ?? {})?.handle === action.handle ? next : state.currentReasoningItem,
    snapshot: snapshot && snapshotItem ? { ...snapshot, items: snapshot.items.map((entry) => (entry === snapshotItem ? { ...entry, text, payload: { ...entry.payload, reasoningTextSource: nextSource } } : entry)) } : snapshot,
    transcriptRevision: state.transcriptRevision + 1,
  };
}

/** 把完整内容同步写入快照投影与当前 reducer 条目。 */
function mergeCompleteContent(state: NativeSessionState, action: Extract<NativeSessionAction, { type: 'v2_content_loaded' }>): NativeSessionState {
  if (state.conversationId !== action.conversationId || state.snapshot?.id !== action.conversationId) return state;
  const matchingKeys = state.itemOrder.filter((key) => {
    const item = state.items[key];
    return (item?.payload.v2ContentKind === 'model_history' || item?.payload.v2ContentKind === 'process_detail') && item.payload.v2ContentHandle === action.handle && item.payload.v2ContentTruncated === true;
  });
  if (matchingKeys.length === 0 || !state.snapshot.items.some((item) => (item.payload.v2ContentKind === 'model_history' || item.payload.v2ContentKind === 'process_detail') && item.payload.v2ContentHandle === action.handle)) return state;
  const snapshot = mergeConversationContentV2(state.snapshot, action.handle, action.text, action.redacted);
  const completeSnapshotItem = snapshot.items.find((item) => (item.payload.v2ContentKind === 'model_history' || item.payload.v2ContentKind === 'process_detail') && item.payload.v2ContentHandle === action.handle);
  if (!completeSnapshotItem) return state;
  const items = { ...state.items };
  for (const key of matchingKeys) {
    const item = items[key]!;
    const nextPayload: Record<string, unknown> = {
      ...item.payload,
      ...completeSnapshotItem.payload,
      v2ContentRedacted: item.payload.v2ContentRedacted === true || completeSnapshotItem.payload.v2ContentRedacted === true,
    };
    delete nextPayload.v2VisibleTextPreserved;
    items[key] = {
      ...item,
      text: completeSnapshotItem.text,
      payload: nextPayload,
    };
  }
  return { ...state, snapshot, items, transcriptRevision: state.transcriptRevision + 1 };
}

/**
 * 按需 V2 页只补充历史、过程与游标，不拥有实时轮次终态。
 * 若用普通水合处理，较早的分页基准会把刚完成的轮次降回运行中并丢掉实时最终答复。
 */
function mergeSnapshotV2Page(state: NativeSessionState, snapshot: NativeConversationSnapshot): NativeSessionState {
  /** 加载、游标或错误变化只更新分页状态，不重新水合消息或改变内容修订。 */
  if (state.snapshot && Object.keys(snapshot).length === Object.keys(state.snapshot).length && Object.entries(snapshot).every(([key, value]) => key === 'v2Paging' || value === state.snapshot![key as keyof NativeConversationSnapshot])) {
    return snapshot === state.snapshot ? state : { ...state, snapshot };
  }
  const hydrated = hydrateSnapshot(state, snapshot, false);
  const items = { ...hydrated.items };
  /** 唯一显示身份已在服务端统一；原生条目编号可以在不同分段重复。 */
  const canonicalKeys = new Map(Object.values(items).map((item) => [item.transcript?.placement.entryId ?? item.key, item.key]));
  const canonicalKeyByAlias = new Map<string, string>();
  for (const [key, previous] of Object.entries(state.items)) {
    const canonicalKey = canonicalKeys.get(previous.transcript?.placement.entryId ?? key) ?? key;
    canonicalKeyByAlias.set(key, canonicalKey);
    const projected = items[canonicalKey];
    /** 同一持久身份的多个旧别名仍逐项归并，不能丢失较新的实时修订。 */
    items[canonicalKey] = projected ? mergeSnapshotPageItem(previous, projected, canonicalKey) : previous;
  }

  const canonicalOrderKey = (key: string): string => canonicalKeyByAlias.get(key) ?? key;
  const previousOrder = new Map<string, number>();
  state.itemOrder.forEach((key, index) => {
    const canonicalKey = canonicalOrderKey(key);
    if (!previousOrder.has(canonicalKey)) previousOrder.set(canonicalKey, index);
  });
  const stableOrder = [...new Set([...state.itemOrder, ...hydrated.itemOrder].map(canonicalOrderKey))];
  const stableOrderIndex = new Map(stableOrder.map((key, index) => [key, index]));
  const itemOrder = stableOrder
    .filter((key) => Boolean(items[key]))
    .sort((leftKey, rightKey) =>
      compareTranscriptTimelineOrder(
        {
          entryId: items[leftKey]!.transcript?.placement.entryId ?? leftKey,
          order: items[leftKey]!.transcript?.placement.order ?? null,
          fallbackIndex: previousOrder.get(leftKey) ?? stableOrderIndex.get(leftKey) ?? Number.MAX_SAFE_INTEGER,
        },
        {
          entryId: items[rightKey]!.transcript?.placement.entryId ?? rightKey,
          order: items[rightKey]!.transcript?.placement.order ?? null,
          fallbackIndex: previousOrder.get(rightKey) ?? stableOrderIndex.get(rightKey) ?? Number.MAX_SAFE_INTEGER,
        },
      ),
    );

  const turnsByProviderId = { ...hydrated.turnsByProviderId };
  for (const [turnId, previous] of Object.entries(state.turnsByProviderId)) {
    const projected = turnsByProviderId[turnId];
    if (!projected || (isTerminalTurnStatus(previous.status) && !isTerminalTurnStatus(projected.status)) || previous.updatedAt.localeCompare(projected.updatedAt) > 0 || sameSerializableValue(previous, projected))
      turnsByProviderId[turnId] = previous;
  }
  /** 未变化轮次保留映射身份，分页不改变已确认的轮次归属。 */
  const stableTurns =
    Object.keys(turnsByProviderId).length === Object.keys(state.turnsByProviderId).length && Object.entries(turnsByProviderId).every(([key, turn]) => turn === state.turnsByProviderId[key]) ? state.turnsByProviderId : turnsByProviderId;
  /** 内容相同的分页条目继续复用已经展示的对象。 */
  const stableItems = reuseEquivalentSessionItems(state.items, items);
  /** 相同顺序不产生新的结构引用。 */
  const stableItemOrder = sameStringArray(state.itemOrder, itemOrder) ? state.itemOrder : itemOrder;
  /** 分页没有新增终态时继续沿用原终态表。 */
  const terminalTurnIds = { ...hydrated.terminalTurnIds, ...state.terminalTurnIds };
  const turns = [...new Map([...snapshot.turns, ...Object.values(turnsByProviderId)].map((turn) => [turn.providerTurnId ?? turn.id, turn])).values()].sort(
    (left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
  );

  return {
    ...hydrated,
    snapshot: { ...hydrated.snapshot!, turns },
    turnsByProviderId: stableTurns,
    terminalTurnIds: sameSerializableValue(state.terminalTurnIds, terminalTurnIds) ? state.terminalTurnIds : terminalTurnIds,
    items: stableItems,
    itemOrder: stableItemOrder,
    activeTurnId: state.activeTurnId,
    startedTurnId: state.startedTurnId,
    currentReasoningItem: state.currentReasoningItem,
    queue: state.queue,
    pendingRequests: state.pendingRequests,
    planImplementationRequests: state.planImplementationRequests,
    providerSettings: state.providerSettings,
    tokenUsage: state.tokenUsage,
    unifiedUsage: state.unifiedUsage,
    sessionMetrics: state.sessionMetrics,
    rateLimits: state.rateLimits,
    mcpStartup: state.mcpStartup,
    conversationState: state.conversationState,
    transcriptRevision: state.transcriptRevision + (stableItems === state.items && stableItemOrder === state.itemOrder ? 0 : 1),
    feedbackEpoch: state.feedbackEpoch,
    visibleFeedbackEpoch: state.visibleFeedbackEpoch,
    error: state.error,
  };
}

/** 权威快照内容未变化时复用历史条目，避免后台校准重新解析整段 Markdown。 */
function reuseEquivalentSessionItems(previous: Record<string, NativeSessionItemBuffer>, projected: Record<string, NativeSessionItemBuffer>): Record<string, NativeSessionItemBuffer> {
  const projectedKeys = Object.keys(projected);
  const previousKeys = Object.keys(previous);
  let reusedCount = 0;
  const stable: Record<string, NativeSessionItemBuffer> = {};
  for (const key of projectedKeys) {
    const candidate = projected[key]!;
    const existing = previous[key];
    if (existing && equivalentSessionItem(existing, candidate)) {
      stable[key] = existing;
      reusedCount += 1;
    } else {
      stable[key] = candidate;
    }
  }
  return reusedCount === projectedKeys.length && projectedKeys.length === previousKeys.length ? previous : stable;
}

function equivalentSessionItem(left: NativeSessionItemBuffer, right: NativeSessionItemBuffer): boolean {
  return (
    left.key === right.key &&
    left.conversationId === right.conversationId &&
    left.threadId === right.threadId &&
    left.turnId === right.turnId &&
    left.itemId === right.itemId &&
    left.providerItemId === right.providerItemId &&
    left.localItemId === right.localItemId &&
    left.type === right.type &&
    left.status === right.status &&
    left.phase === right.phase &&
    left.protocolFamily === right.protocolFamily &&
    left.stageId === right.stageId &&
    left.text === right.text &&
    left.optimistic === right.optimistic &&
    left.clientUserMessageId === right.clientUserMessageId &&
    left.durableClientUserMessageId === right.durableClientUserMessageId &&
    left.timelineAt === right.timelineAt &&
    left.updatedAt === right.updatedAt &&
    left.messageCreatedAt === right.messageCreatedAt &&
    sameSerializableValue(left.transcript, right.transcript) &&
    sameSerializableValue(left.payload, right.payload) &&
    sameSerializableValue(left.resources, right.resources)
  );
}

function sameSerializableValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function reduceNativeEvent(state: NativeSessionState, event: NativeConversationEvent, suppressRequestAuthority = false): NativeSessionState {
  if (state.seenEventIds[event.id]) return state;
  const payload = event.payload;
  const queuedThreadTransition = (event.type === 'conversation.turn.started' || event.type === 'conversation.queue.changed') && eventNamesKnownQueuedSubmission(state, payload);
  const identityControlEvent = event.type === 'conversation.transport.changed' || event.type === 'conversation.thread.changed' || queuedThreadTransition;
  if (!isEventForSelectedSession(state, payload, identityControlEvent)) return state;

  const generationId = stringValue(payload.generationId);
  const sequence = numberValue(payload.sequence);
  if (generationId && sequence !== null && sequence <= (state.lastSequenceByGeneration[generationId] ?? -1)) return state;

  const seenEventIds = { ...state.seenEventIds, [event.id]: true as const };
  const lastSequenceByGeneration = generationId && sequence !== null ? { ...state.lastSequenceByGeneration, [generationId]: sequence } : state.lastSequenceByGeneration;
  const base: NativeSessionState = {
    ...state,
    seenEventIds,
    lastSequenceByGeneration,
    lastEventId: event.id,
  };

  switch (event.type) {
    case 'conversation.system_message.updated':
      return { ...base, systemMessages: mergeSystemMessages(base.systemMessages, [event.payload.message]) };
    case 'conversation.transport.changed':
      return applyProviderIdentityChange(base, payload, true);
    case 'conversation.thread.changed':
      return applyProviderIdentityChange(base, payload, false);
    case 'conversation.plugin_app.created': {
      const callId = stringValue(payload.callId);
      const turnId = stringValue(payload.providerTurnId) ?? stringValue(payload.turnId) ?? base.activeTurnId;
      if (!callId || !turnId || !isRecord(payload.app)) return base;
      const key = `${turnId}:plugin-app:${callId}`;
      return {
        ...base,
        items: {
          ...base.items,
          [key]: {
            key,
            conversationId: stringValue(payload.conversationId) ?? base.conversationId ?? '',
            threadId: stringValue(payload.threadId) ?? stringValue(payload.providerThreadId) ?? base.providerThreadId ?? '',
            turnId,
            itemId: `plugin-app:${callId}`,
            type: 'plugin_mcp_app',
            status: 'completed',
            phase: 'final',
            text: '',
            payload: { ...payload },
            resources: [],
            timelineAt: event.createdAt,
            updatedAt: event.createdAt,
          },
        },
        itemOrder: base.itemOrder.includes(key) ? base.itemOrder : [...base.itemOrder, key],
        transcriptRevision: base.transcriptRevision + 1,
      };
    }
    case 'conversation.turn.started': {
      const turnBase = queuedThreadTransition ? applyProviderIdentityChange(base, payload, false) : base;
      const turnId = stringValue(payload.turnId);
      if (!turnId || state.terminalTurnIds[turnId]) return turnBase;
      const submissionId = stringValue(payload.submissionId);
      const existingTurn = turnBase.turnsByProviderId[turnId];
      const startedAt = stringValue(payload.startedAt) ?? existingTurn?.startedAt ?? event.createdAt;
      const routeSwitch = parseConversationRouteSwitch(payload.routeSwitch) ?? existingTurn?.routeSwitch;
      const turn: NativeTurnSnapshot = {
        id: existingTurn?.id ?? turnId,
        providerTurnId: existingTurn?.providerTurnId ?? turnId,
        submissionId: existingTurn?.submissionId ?? submissionId,
        status: stringValue(payload.status) ?? 'running',
        ...(routeSwitch ? { routeSwitch } : {}),
        error: existingTurn?.error ?? null,
        plan: existingTurn?.plan ?? null,
        startedAt,
        completedAt: null,
        createdAt: existingTurn?.createdAt ?? startedAt,
        updatedAt: event.createdAt,
      };
      const queue =
        turnBase.queue && payload.sequence >= turnBase.queue.throughEventSeq
          ? {
              ...turnBase.queue,
              throughEventSeq: payload.sequence,
              state: { type: 'active' as const, turnId, phase: 'prework' as const },
              // 轮次已进入运行态，同步清除派发前的 plugin_hook 等旧等待原因。
              waitReason: 'current_turn' as const,
              // 回显前的待确认展示仍由权威队列接管；不能仅凭轮次开始删除提交。
              submissions: turnBase.queue.submissions,
            }
          : turnBase.queue;
      const openingUserEntry = submissionId ? Object.entries(turnBase.items).find(([, item]) => item.optimistic && isUserMessageItem(item) && stringValue(item.payload.submissionId) === submissionId) : undefined;
      let items = turnBase.items;
      if (openingUserEntry) {
        const [key, item] = openingUserEntry;
        const nextPayload: Record<string, unknown> = { ...item.payload, ...(routeSwitch ? { routeSwitch } : {}) };
        delete nextPayload.pausedReason;
        delete nextPayload.error;
        items = {
          ...items,
          [key]: {
            ...item,
            turnId,
            status: 'active',
            payload: nextPayload,
            updatedAt: event.createdAt,
          },
        };
      } else if (routeSwitch) {
        const acceptedUserEntry = Object.entries(turnBase.items).find(([, item]) => isUserMessageItem(item) && ((submissionId && stringValue(item.payload.submissionId) === submissionId) || item.turnId === turnId));
        if (acceptedUserEntry) {
          const [key, item] = acceptedUserEntry;
          items = { ...items, [key]: { ...item, payload: { ...item.payload, routeSwitch } } };
        }
      }
      return {
        ...turnBase,
        activeTurnId: turnId,
        startedTurnId: turnId,
        currentReasoningItem: turnBase.activeTurnId === turnId ? turnBase.currentReasoningItem : null,
        queue,
        items,
        turnsByProviderId: { ...turnBase.turnsByProviderId, [turnId]: turn },
        feedbackEpoch: turnBase.feedbackEpoch + 1,
        transcriptRevision: turnBase.transcriptRevision + 1,
        conversationState: 'active_prework',
      };
    }
    case 'conversation.turn.retrying':
    case 'conversation.turn.completed': {
      const turnId = stringValue(payload.turnId);
      if (!turnId) return base;
      const status = terminalStatus(stringValue(payload.status) ?? 'completed');
      const warning = payload.severity === 'warning';
      const existingTurn = base.turnsByProviderId[turnId] ?? Object.values(base.turnsByProviderId).find((candidate) => candidate.id === turnId || candidate.providerTurnId === turnId);
      const completedAt = stringValue(payload.completedAt) ?? existingTurn?.completedAt ?? event.createdAt;
      const turn: NativeTurnSnapshot = {
        id: existingTurn?.id ?? turnId,
        providerTurnId: existingTurn?.providerTurnId ?? turnId,
        submissionId: existingTurn?.submissionId ?? stringValue(payload.submissionId),
        status,
        ...(payload.operationHandoff === true || existingTurn?.operationHandoff === true ? { operationHandoff: true } : {}),
        ...(existingTurn?.routeSwitch ? { routeSwitch: existingTurn.routeSwitch } : {}),
        error: nativeTurnFailureFrom(payload.error) ?? existingTurn?.error ?? null,
        plan: existingTurn?.plan ?? null,
        startedAt: existingTurn?.startedAt ?? stringValue(payload.startedAt),
        completedAt,
        createdAt: existingTurn?.createdAt ?? completedAt,
        updatedAt: event.createdAt,
      };
      const turnIdentities = new Set([turnId, turn.id, turn.providerTurnId].filter((identity): identity is string => Boolean(identity)));
      const canonicalTurnId = turn.providerTurnId ?? turnId;
      const terminalTurnIds = { ...base.terminalTurnIds };
      for (const identity of turnIdentities) terminalTurnIds[identity] = status;
      const submissionId = stringValue(payload.submissionId) ?? turn.submissionId;
      let items = base.items;
      for (const [key, item] of Object.entries(base.items)) {
        const belongsToTurn = turnIdentities.has(item.turnId);
        const optimisticUserItem = Boolean(item.optimistic && isUserMessageItem(item) && (belongsToTurn || (submissionId && stringValue(item.payload.submissionId) === submissionId)));
        if (!optimisticUserItem && (!belongsToTurn || (item.turnId === canonicalTurnId && isTerminalItemStatus(item.status)))) continue;
        if (items === base.items) items = { ...base.items };
        if (optimisticUserItem) {
          const nextPayload = { ...item.payload };
          delete nextPayload.pausedReason;
          delete nextPayload.error;
          delete nextPayload.deliveryError;
          items[key] = {
            ...item,
            turnId: canonicalTurnId,
            status: 'completed',
            payload: nextPayload,
            optimistic: false,
            updatedAt: event.createdAt,
          };
        } else {
          items[key] = { ...item, turnId: canonicalTurnId, status: isTerminalItemStatus(item.status) ? item.status : status, updatedAt: event.createdAt };
        }
      }
      const nextState = {
        ...base,
        terminalTurnIds,
        items,
        turnsByProviderId: { ...base.turnsByProviderId, [canonicalTurnId]: turn },
        // 终态自身结束重连，不能依赖先到的 transport 事件才能显示错误。
        ...(event.type === 'conversation.turn.completed' && base.providerReconnectTurnId && turnIdentities.has(base.providerReconnectTurnId)
          ? { providerReconnectAttempt: 0, providerReconnectAttempts: 0, providerReconnectTurnId: null }
          : {}),
        transcriptRevision: base.transcriptRevision + 1,
      };
      // 自动恢复只封存上一次尝试，保留停止入口和正在连接状态。
      if (event.type === 'conversation.turn.retrying') return { ...nextState, conversationState: 'active_prework' };
      /** 只关闭本轮活动状态；同一终态中的队列保留其他未送达或暂停的提交。 */
      const completedState: NativeSessionState =
        !base.activeTurnId || !turnIdentities.has(base.activeTurnId) ? nextState : { ...nextState, activeTurnId: null, currentReasoningItem: null, conversationState: status === 'failed' && !warning ? 'turn_failed' : 'native_idle' };
      return event.payload.queue ? projectQueueSubmissionMessages(completedState, { ...event.payload.queue, throughEventSeq: payload.sequence }) : completedState;
    }
    case 'conversation.turn.plan.updated': {
      const turnId = stringValue(payload.turnId);
      const plan = nativeTurnPlanFrom(payload.plan);
      const turn = turnId ? base.turnsByProviderId[turnId] : undefined;
      if (!turnId || !turn || !plan) return base;
      return {
        ...base,
        turnsByProviderId: {
          ...base.turnsByProviderId,
          [turnId]: { ...turn, plan, updatedAt: event.createdAt },
        },
        transcriptRevision: base.transcriptRevision + 1,
      };
    }
    case 'conversation.turn.change_set.changed': {
      const changeSet = isRecord(payload.changeSet) ? (payload.changeSet as unknown as NativeSessionState['changeSetsByProviderId'][string]) : null;
      return changeSet ? mergeTurnChangeSet(base, changeSet) : base;
    }
    case 'conversation.item.started':
    case 'conversation.item.delta':
    case 'conversation.item.completed':
      return reduceItemEvent(base, event);
    case 'conversation.transcript.placement.changed':
      return base;
    case 'conversation.expert.round.changed':
    case 'conversation.expert.execution.changed':
      return reduceExpertEvent(base, event);
    case 'conversation.settings.changed':
      return { ...base, providerSettings: providerSettingsFrom(payload) };
    case 'conversation.tokenUsage.changed': {
      const nextUnifiedUsage = unifiedUsageFrom(payload.unifiedUsage) ?? base.unifiedUsage;
      return {
        ...base,
        tokenUsage: tokenUsageFrom(payload),
        unifiedUsage: nextUnifiedUsage,
        ...(base.snapshot && nextUnifiedUsage?.contextCapacityEvidence !== undefined ? { snapshot: { ...base.snapshot, contextCapacityEvidence: nextUnifiedUsage.contextCapacityEvidence } } : {}),
      };
    }
    case 'conversation.sessionMetrics.changed': {
      const sessionMetrics = sessionMetricsFrom(payload.sessionMetrics);
      return sessionMetrics
        ? {
            ...base,
            sessionMetrics,
            unifiedUsage: sessionMetrics.usage,
            ...(base.snapshot && sessionMetrics.usage.contextCapacityEvidence !== undefined ? { snapshot: { ...base.snapshot, contextCapacityEvidence: sessionMetrics.usage.contextCapacityEvidence } } : {}),
          }
        : base;
    }
    case 'conversation.rateLimits.changed':
      return { ...base, rateLimits: providerValueFrom(payload) };
    case 'conversation.mcpStartup.changed':
      return { ...base, mcpStartup: providerValueFrom(payload) };
    case 'conversation.queue.changed': {
      const queueBase = queuedThreadTransition ? applyProviderIdentityChange(base, payload, false) : base;
      const queue = isRecord(payload.queue) ? (payload.queue as unknown as NativeQueueSnapshot) : queueBase.queue;
      if (!queue) return queueBase;
      const projected = projectQueueSubmissionMessages(queueBase, { ...queue, throughEventSeq: payload.sequence });
      if (!queuedThreadTransition || queue.state.type !== 'active') return projected;
      return { ...projected, activeTurnId: queue.state.turnId, startedTurnId: queue.state.turnId };
    }
    case 'conversation.submission.steering': {
      const submission = isRecord(payload.submission) ? (payload.submission as unknown as NativeQueuedSubmission) : null;
      const queue = isRecord(payload.queue) ? (payload.queue as unknown as NativeQueueSnapshot) : undefined;
      return submission ? projectSteeringSubmission(base, submission, queue) : base;
    }
    case 'conversation.request.created':
    case 'conversation.request.changed': {
      if (suppressRequestAuthority) return base;
      const requestId = stringValue(payload.requestId);
      const requestKind = stringValue(payload.requestKind) ?? 'approval';
      const rawEventRequest = requestId ? pendingRequestFromEvent(payload.request, requestId) : null;
      const eventRequest = rawEventRequest ? normalizePendingRequests(base, [rawEventRequest])[0] : null;
      const pendingRequests = eventRequest
        ? state.pendingRequests.some((request) => request.id === requestId)
          ? state.pendingRequests.map((request) => (request.id === requestId ? eventRequest : request))
          : [...state.pendingRequests, eventRequest]
        : state.pendingRequests;
      return {
        ...base,
        pendingRequests,
        conversationState: eventRequest ? (requestKind === 'request_user_input' || requestKind === 'userInput' ? 'waiting_user_input' : 'waiting_approval') : base.conversationState,
      };
    }
    case 'conversation.request.resolved': {
      const requestId = stringValue(payload.requestId);
      const wasPending = requestId ? state.pendingRequests.some((request) => request.id === requestId) : false;
      const rawEventRequest = requestId ? pendingRequestFromEvent(payload.request, requestId) : null;
      const eventRequest = rawEventRequest ? normalizePendingRequests(base, [rawEventRequest])[0] : null;
      const pendingRequests = requestId
        ? eventRequest
          ? state.pendingRequests.some((request) => request.id === requestId)
            ? state.pendingRequests.map((request) => (request.id === requestId ? eventRequest : request))
            : [...state.pendingRequests, eventRequest]
          : state.pendingRequests.filter((request) => request.id !== requestId)
        : state.pendingRequests;
      return {
        ...base,
        pendingRequests,
        feedbackEpoch: wasPending && state.activeTurnId ? base.feedbackEpoch + 1 : base.feedbackEpoch,
        conversationState: requestConversationState(pendingRequests) ?? conversationStateWithoutRequests(base),
      };
    }
    case 'conversation.request.snoozed': {
      const requestId = stringValue(payload.requestId);
      if (!requestId) return base;
      return {
        ...base,
        pendingRequests: base.pendingRequests.map((request) =>
          request.id === requestId
            ? {
                ...request,
                autoResolutionState: 'snoozed',
                expiresAt: null,
              }
            : request,
        ),
      };
    }
    case 'conversation.plan_implementation_request.changed': {
      const requestId = stringValue(payload.requestId);
      const status = planImplementationStatus(payload.status);
      if (!requestId || !status) return base;
      const existing = base.planImplementationRequests.find((request) => request.id === requestId);
      // HTTP 权威快照可能先于较早的 WebSocket pending 事件到达，已解决请求禁止回退成可再次操作。
      if (existing && existing.status !== 'pending' && status === 'pending') return base;
      const updated: NativePlanImplementationRequest = existing
        ? {
            ...existing,
            status,
            submissionId: stringValue(payload.submissionId) ?? existing.submissionId,
            resolvedAt: status === 'pending' ? null : event.createdAt,
            updatedAt: event.createdAt,
          }
        : {
            id: requestId,
            conversationId: base.conversationId ?? '',
            turnId: stringValue(payload.turnId) ?? '',
            planItemId: stringValue(payload.planItemId) ?? '',
            status,
            submissionId: stringValue(payload.submissionId),
            createdAt: event.createdAt,
            resolvedAt: status === 'pending' ? null : event.createdAt,
            updatedAt: event.createdAt,
          };
      const providerPlanItemId = stringValue(payload.providerPlanItemId);
      const formalPlanEntry = Object.entries(base.items).find(([, item]) => (providerPlanItemId !== null && item.providerItemId === providerPlanItemId) || item.localItemId === updated.planItemId || item.itemId === updated.planItemId);
      const items = formalPlanEntry
        ? {
            ...base.items,
            [formalPlanEntry[0]]: {
              ...formalPlanEntry[1],
              payload: { ...formalPlanEntry[1].payload, formalPlan: true },
            },
          }
        : base.items;
      const nextState: NativeSessionState = {
        ...base,
        items,
        planImplementationRequests: [...base.planImplementationRequests.filter((request) => request.id !== requestId), updated],
        snapshot: base.snapshot
          ? {
              ...base.snapshot,
              collaborationMode: payload.collaborationMode === 'plan' || payload.collaborationMode === 'default' ? payload.collaborationMode : base.snapshot.collaborationMode,
            }
          : base.snapshot,
      };
      const queue = isRecord(payload.queue) ? (payload.queue as unknown as NativeQueueSnapshot) : null;
      return queue ? projectQueueSubmissionMessages(nextState, queue) : nextState;
    }
    case 'conversation.collaboration_mode.changed':
      return base.snapshot && (payload.collaborationMode === 'default' || payload.collaborationMode === 'plan')
        ? {
            ...base,
            snapshot: { ...base.snapshot, collaborationMode: payload.collaborationMode },
          }
        : base;
    case 'conversation.goal.updated':
      return base.snapshot && isRecord(payload.goal)
        ? {
            ...base,
            snapshot: {
              ...base.snapshot,
              goal: payload.goal as unknown as NonNullable<NativeSessionState['snapshot']>['goal'],
              ...(Array.isArray(payload.timeline) ? { goalTimeline: payload.timeline as NonNullable<NativeSessionState['snapshot']>['goalTimeline'] } : {}),
            },
          }
        : base;
    case 'conversation.goal.cleared':
      return base.snapshot ? { ...base, snapshot: { ...base.snapshot, goal: null, ...(Array.isArray(payload.timeline) ? { goalTimeline: payload.timeline as NonNullable<NativeSessionState['snapshot']>['goalTimeline'] } : {}) } } : base;
    case 'conversation.native.error':
      return {
        ...base,
        conversationState: 'turn_failed',
        error: sessionErrorFromPayload(payload),
      };
    default:
      return base;
  }
}

function reduceExpertEvent(state: NativeSessionState, event: Extract<NativeConversationEvent, { type: 'conversation.expert.round.changed' | 'conversation.expert.execution.changed' }>): NativeSessionState {
  const payload = event.payload;
  const conversationId = stringValue(payload.conversationId) ?? state.conversationId;
  const turnId = stringValue(payload.turnId) ?? state.activeTurnId;
  if (!conversationId || !turnId) return state;
  const threadId = stringValue(payload.threadId) ?? state.providerThreadId ?? 'unbound-thread';
  const projected = event.type === 'conversation.expert.round.changed' ? payload.executions : [payload.execution];
  if (!Array.isArray(projected) || projected.length === 0) return state;

  const items = { ...state.items };
  for (const execution of projected) {
    if (!isRecord(execution) || typeof execution.id !== 'string' || !Number.isSafeInteger(execution.ordinal)) continue;
    const itemId = `expert:${execution.id}`;
    const key = nativeSessionItemKey(conversationId, threadId, turnId, itemId);
    const previous = items[key];
    const terminal = expertExecutionTerminal(execution.status);
    items[key] = {
      key,
      conversationId,
      threadId,
      turnId,
      itemId,
      providerItemId: itemId,
      type: 'agentMessage',
      status: execution.status === 'completed' ? 'completed' : terminal ? 'failed' : 'in_progress',
      phase: 'final_answer',
      text: typeof execution.text === 'string' ? execution.text : (previous?.text ?? ''),
      payload: {
        actor: isRecord(execution.actor) ? execution.actor : (previous?.payload.actor ?? {}),
        expertExecutionId: execution.id,
        ordinal: execution.ordinal,
        expertStatus: execution.status,
        ...(isRecord(execution.error) ? { error: execution.error } : {}),
      },
      resources: previous?.resources ?? [],
      timelineAt: previous?.timelineAt ?? event.createdAt,
      updatedAt: event.createdAt,
    };
  }

  const expertEntries = Object.entries(items)
    .filter(([, item]) => item.turnId === turnId && typeof item.payload.expertExecutionId === 'string')
    .sort((left, right) => (numberValue(left[1].payload.ordinal) ?? Number.MAX_SAFE_INTEGER) - (numberValue(right[1].payload.ordinal) ?? Number.MAX_SAFE_INTEGER));
  const expertKeys = new Set(expertEntries.map(([key]) => key));
  const priorFirstIndex = state.itemOrder.findIndex((key) => expertKeys.has(key));
  const itemOrderWithoutExperts = state.itemOrder.filter((key) => !expertKeys.has(key));
  const lastTurnItemIndex = itemOrderWithoutExperts.reduce((last, key, index) => (items[key]?.turnId === turnId ? index : last), -1);
  const insertionIndex = priorFirstIndex >= 0 ? Math.min(priorFirstIndex, itemOrderWithoutExperts.length) : lastTurnItemIndex + 1;
  const itemOrder = [...itemOrderWithoutExperts.slice(0, insertionIndex), ...expertEntries.map(([key]) => key), ...itemOrderWithoutExperts.slice(insertionIndex)];
  const allTerminal = expertEntries.length > 0 && expertEntries.every(([, item]) => expertExecutionTerminal(stringValue(item.payload.expertStatus) ?? item.status));
  const anyFailed = expertEntries.some(([, item]) => item.status === 'failed');
  const queuedRound = event.type === 'conversation.expert.round.changed' && payload.queued === true;
  const terminalTurnIds = { ...state.terminalTurnIds };
  if (!queuedRound) {
    if (allTerminal) terminalTurnIds[turnId] = anyFailed ? 'failed' : 'completed';
    else delete terminalTurnIds[turnId];
  }
  return {
    ...state,
    items,
    itemOrder,
    terminalTurnIds,
    activeTurnId: queuedRound ? state.activeTurnId : allTerminal && state.activeTurnId === turnId ? null : turnId,
    startedTurnId: queuedRound ? state.startedTurnId : turnId,
    transcriptRevision: state.transcriptRevision + 1,
    conversationState: queuedRound ? state.conversationState : allTerminal ? (anyFailed ? 'turn_failed' : 'native_idle') : 'active_final_answer',
  };
}

function expertExecutionTerminal(status: unknown): boolean {
  return status === 'completed' || status === 'failed' || status === 'interrupted' || status === 'cancelled';
}

function planImplementationStatus(value: unknown): NativePlanImplementationRequest['status'] | null {
  return value === 'pending' || value === 'dismissed' || value === 'implemented' || value === 'refinement_requested' || value === 'superseded' ? value : null;
}

/** 实时条目与历史正文按同一持久身份接管，保留已有可见键和正文权威。 */
function reduceItemEvent(state: NativeSessionState, event: Extract<NativeConversationEvent, { type: 'conversation.item.started' | 'conversation.item.delta' | 'conversation.item.completed' }>): NativeSessionState {
  const payload = event.payload;
  const conversationId = stringValue(payload.conversationId) ?? state.conversationId;
  const threadId = stringValue(payload.threadId) ?? state.providerThreadId;
  const turnId = stringValue(payload.turnId);
  const itemId = stringValue(payload.itemId);
  if (!conversationId || !threadId || !turnId || !itemId) return state;

  const incomingTranscript = payload.transcript;
  if (incomingTranscript && (state.removedTranscriptEntryIds?.[incomingTranscript.placement.entryId] ?? -1) >= incomingTranscript.placement.placementRevision) return state;
  const stableItemId = incomingTranscript?.placement.entryId ?? itemId;
  const providerKey = nativeSessionItemKey(conversationId, threadId, turnId, stableItemId);
  const providerItem = state.items[providerKey];
  const completed = event.type === 'conversation.item.completed';
  const incomingText = stringValue(payload.textContent) ?? '';
  const incomingType = stringValue(payload.itemType);
  const incomingPayload = isRecord(payload.itemPayload) ? payload.itemPayload : null;
  const incomingProtocolFamily = stringValue(payload.protocolFamily) ?? stringValue(incomingPayload?.protocolFamily);
  const incomingStageId = stringValue(payload.stageId) ?? stringValue(incomingPayload?.stageId);
  const incomingResources = Array.isArray(payload.itemResources) ? payload.itemResources : null;
  const effectiveType = completed ? (incomingType ?? providerItem?.type ?? 'providerItem') : (providerItem?.type ?? incomingType ?? 'providerItem');
  const providerClientId = isUserMessageType(effectiveType) && incomingPayload ? (stringValue(incomingPayload.clientId) ?? stringValue(incomingPayload.clientUserMessageId)) : null;
  const matchedUserEntry = isUserMessageType(effectiveType)
    ? Object.entries(state.items).find(([, item]) => isUserMessageItem(item) && ((providerClientId !== null && userMessageClientIds(item).includes(providerClientId)) || (!item.optimistic && item.providerItemId === itemId)))
    : undefined;
  const optimisticEntry = matchedUserEntry?.[1].optimistic ? matchedUserEntry : undefined;
  const matchedUserItem = matchedUserEntry?.[1];
  /**
   * 所有实时条目都接管同持久身份的历史条目；不能只核对用户消息。
   * 历史分页可能尚未取得 Provider 轮次编号，因此不能用技术缓存键判定它是新条目。
   */
  const transcriptEntry = !providerItem && incomingTranscript ? Object.entries(state.items).find(([, item]) => sessionTranscriptEntryId(item) === incomingTranscript.placement.entryId) : undefined;
  const matchedKey = matchedUserEntry?.[0] ?? transcriptEntry?.[0];
  const key = matchedKey ?? providerKey;
  const previous = state.items[key] ?? providerItem ?? transcriptEntry?.[1];
  if (previous && isTerminalItemStatus(previous.status) && !completed) return state;
  const optimisticText = optimisticEntry?.[1].text ?? '';
  const matchedUserText = matchedUserItem?.text ?? '';
  const resolvedClientId = matchedUserItem?.clientUserMessageId ?? matchedUserItem?.durableClientUserMessageId ?? providerClientId;
  const compatibilitySnapshotItem = /^item-\d+$/u.test(itemId) || Boolean(incomingPayload && stringValue(incomingPayload.compatibilitySnapshotItemId));
  const durableUserText = compatibilitySnapshotItem && resolvedClientId ? durableUserMessageText(state, resolvedClientId) : null;
  const completedText = compatibilitySnapshotItem && durableUserText !== null && incomingText !== durableUserText ? durableUserText : incomingText;
  const previousPhase = stringValue(previous?.payload.phase) ?? previous?.phase ?? matchedUserItem?.phase;
  const incomingPhase = stringValue(incomingPayload?.phase) ?? stringValue(payload.phase);
  const itemPhase = classifyAssistantMessage({ ...previous?.payload, ...incomingPayload }, incomingPhase ?? previousPhase ?? 'prework') === 'final' ? 'final_answer' : 'prework';
  const projected: NativeSessionItemBuffer = {
    key,
    conversationId,
    threadId,
    turnId,
    itemId,
    providerItemId: itemId,
    type: effectiveType,
    status: stringValue(payload.status) ?? (completed ? 'completed' : (previous?.status ?? 'in_progress')),
    phase: itemPhase,
    protocolFamily: incomingProtocolFamily ?? previous?.protocolFamily ?? null,
    stageId: incomingStageId ?? previous?.stageId ?? null,
    text: incomingTranscript ? incomingText : completed ? completedText || previous?.text || matchedUserText || optimisticText : reconcileCumulativeText(previous?.text ?? matchedUserText ?? optimisticText, incomingText),
    // 进行中事件以 started 的类型壳为基础合并权威进度字段；completed 仍是最终投影。
    payload: completed
      ? isUserMessageType(effectiveType)
        ? mergeStableUserMessagePresentation(previous?.payload ?? matchedUserItem?.payload, incomingPayload)
        : effectiveType === 'agentMessage'
          ? clearSnapshotTruncationFlags({ ...previous?.payload, ...incomingPayload })
          : (incomingPayload ?? previous?.payload ?? matchedUserItem?.payload ?? {})
      : liveProgressPayload(previous?.payload ?? matchedUserItem?.payload, incomingPayload, effectiveType === 'agentMessage'),
    // 图片可在流式正文之后登记；任何事件的空资源列表都不能撤销原资源。
    resources: mergeDurableItemResources(previous?.resources ?? matchedUserItem?.resources, incomingResources ?? undefined),
    ...(resolvedClientId ? { clientUserMessageId: resolvedClientId, durableClientUserMessageId: resolvedClientId, optimistic: false } : {}),
    // 首次事件确定条目的时间线位置；delta/completed 只更新内容，不能让历史位置漂移。
    timelineAt: previous?.timelineAt ?? matchedUserItem?.timelineAt ?? event.createdAt,
    updatedAt: event.createdAt,
    messageCreatedAt: stringValue(incomingPayload?.messageCreatedAt) ?? previous?.messageCreatedAt,
    ...(incomingTranscript || previous?.transcript ? { transcript: incomingTranscript ?? previous?.transcript } : {}),
  };
  /** 实时、历史与分页共用正文权威判定。 */
  const next = previous ? mergeTranscriptItem(previous, projected) : projected;
  // 详情可能先载入同一条目；实时摘要仍需要取得独立的当前状态所有权。
  if (next === previous && effectiveType !== 'reasoning') return state;
  const isNew = previous === undefined;
  const items = { ...state.items, [key]: next };
  if (matchedKey && matchedKey !== key) delete items[matchedKey];
  const candidateOrder = matchedKey && matchedKey !== key ? [...new Set(state.itemOrder.map((entry) => (entry === matchedKey ? key : entry)))] : isNew ? [...state.itemOrder, key] : state.itemOrder;
  const itemOrder = isNew || previous?.transcript?.placement.order !== next.transcript?.placement.order ? sortSessionItemOrder(candidateOrder, items) : candidateOrder;
  const phase = next.phase === 'final_answer' ? 'active_final_answer' : 'active_prework';
  const terminal = Boolean(state.terminalTurnIds[turnId]);
  const visibleFeedbackEpoch = itemProvidesVisibleFeedback(next) ? state.feedbackEpoch : state.visibleFeedbackEpoch;
  return {
    ...state,
    activeTurnId: terminal ? state.activeTurnId : turnId,
    currentReasoningItem: terminal ? state.currentReasoningItem : reconcileCurrentReasoningItem(state.currentReasoningItem, effectiveType === 'reasoning' ? next : null, turnId),
    items,
    itemOrder,
    transcriptRevision: state.transcriptRevision + 1,
    transcriptContentChanges:
      previous && isTranscriptContentUpdate(previous, next)
        ? [...(state.transcriptContentChanges?.at(-1)?.revision === state.transcriptRevision ? state.transcriptContentChanges.slice(-255) : []), { key, revision: state.transcriptRevision + 1 }]
        : [],
    transcriptLiveItemKeys: isNew ? [...(state.transcriptLiveItemKeys ?? []).slice(-255), key] : state.transcriptLiveItemKeys,
    visibleFeedbackEpoch,
    conversationState: terminal ? state.conversationState : phase,
  };
}

/** 位置重排在完整批次到达后一次接管，避免逐条更新产生中间闪烁。 */
function reduceTranscriptPlacements(state: NativeSessionState, batch: NativeConversationTranscriptPlacementBatch): NativeSessionState {
  if ((state.currentReasoningItem?.transcript?.placement.orderEpoch ?? 0) > batch.orderEpoch || Object.values(state.items).some((item) => (item.transcript?.placement.orderEpoch ?? 0) > batch.orderEpoch)) return state;
  const placements = new Map(batch.placements.map((placement) => [placement.entryId, placement]));
  if (placements.size === 0 && batch.removedEntryIds.length === 0) return state;
  const removed = new Set(batch.removedEntryIds);
  const removedTranscriptEntryIds = { ...state.removedTranscriptEntryIds };
  for (const id of removed) removedTranscriptEntryIds[id] = Math.max(removedTranscriptEntryIds[id] ?? 0, batch.revision);
  const items = Object.fromEntries(
    Object.entries(state.items).flatMap(([key, item]) => {
      /** 先按客户端身份接管正式位置；Provider 别名退休不代表用户正文被删除。 */
      const entryId = sessionTranscriptEntryId(item);
      if (!entryId || removed.has(entryId)) return entryId && removed.has(entryId) ? [] : [[key, item]];
      const placement = placements.get(entryId);
      return [[key, placement ? { ...item, transcript: { sources: item.transcript?.sources ?? [], placement } } : item]];
    }),
  );
  const candidateOrder = state.itemOrder.filter((key) => key in items);
  const reasoningEntryId = state.currentReasoningItem ? sessionTranscriptEntryId(state.currentReasoningItem) : null;
  const reasoningPlacement = reasoningEntryId ? placements.get(reasoningEntryId) : null;
  /** 活动思考与正文条目同批换代，避免跨代比较残留旧序号。 */
  const currentReasoningItem = !state.currentReasoningItem
    ? state.currentReasoningItem
    : reasoningEntryId && removed.has(reasoningEntryId)
      ? null
      : reasoningPlacement
        ? { ...state.currentReasoningItem, transcript: { sources: state.currentReasoningItem.transcript?.sources ?? [], placement: reasoningPlacement } }
        : state.currentReasoningItem;
  const pendingRequests = state.pendingRequests.flatMap((request) => {
    const entryId = request.transcript?.placement.entryId;
    if (entryId && removed.has(entryId)) return [];
    const placement = entryId ? placements.get(entryId) : null;
    return [placement && request.transcript ? { ...request, transcript: { ...request.transcript, placement } } : request];
  });
  /** 系统消息与普通消息同批接管位置代次，避免混用新旧顺序。 */
  const systemMessages = Object.fromEntries(
    Object.entries(state.systemMessages ?? {}).flatMap(([id, message]) => {
      const placement = placements.get(message.transcript.placement.entryId);
      if (removed.has(message.transcript.placement.entryId)) return [];
      return [[id, placement ? { ...message, transcript: { ...message.transcript, placement } } : message]];
    }),
  );
  return { ...state, currentReasoningItem, systemMessages, items, pendingRequests, removedTranscriptEntryIds, itemOrder: sortSessionItemOrder(candidateOrder, items), transcriptRevision: state.transcriptRevision + 1 };
}

/** 实时条目按正文时间线插入；已开轮用户消息用后续事件的显式开场身份临时固定位置。 */
function sortSessionItemOrder(order: readonly string[], items: Readonly<Record<string, NativeSessionItemBuffer>>): string[] {
  const previousIndex = new Map(order.map((key, index) => [key, index]));
  /** Provider 后续事件携带的开场身份和首个位置，可在用户消息落库前固定其阅读位置。 */
  const firstOrderByOpeningInputId = new Map<string, number>();
  for (const item of Object.values(items)) {
    const openingInputId = item.transcript?.placement.openingInputId;
    const itemOrder = item.transcript?.placement.order;
    if (!openingInputId || itemOrder === null || itemOrder === undefined) continue;
    firstOrderByOpeningInputId.set(openingInputId, Math.min(firstOrderByOpeningInputId.get(openingInputId) ?? itemOrder, itemOrder));
  }
  /** 暂未落库的开场消息借用其首个后续事件的位置，正式位置到达后不会发生视觉跳位。 */
  const timelineEntry = (key: string) => {
    const item = items[key];
    const persistentOrder = item?.transcript?.placement.order ?? null;
    const openingInputId = item ? durableUserMessageIdentity(item) : null;
    const anchoredOrder = persistentOrder === null && openingInputId ? (firstOrderByOpeningInputId.get(openingInputId) ?? null) : null;
    return {
      entryId: item?.transcript?.placement.entryId ?? openingInputId ?? key,
      order: persistentOrder ?? anchoredOrder,
      fallbackIndex: previousIndex.get(key) ?? 0,
      anchored: anchoredOrder !== null,
    };
  };
  return [...order].sort((leftKey, rightKey) => {
    const left = timelineEntry(leftKey);
    const right = timelineEntry(rightKey);
    // 锚点与首个事件共用位置时，开场用户消息必须先出现；其他条目继续使用统一全序规则。
    if (left.order !== null && left.order === right.order && left.anchored !== right.anchored) return left.anchored ? -1 : 1;
    return compareTranscriptTimelineOrder(left, right);
  });
}

/**
 * 用户消息的持久显示身份：落库后统一是 user-message:<客户端身份>。
 * 本地乐观气泡也用它提前声明“我将来就是这一条正文”，因此同身份只能存在一条消息。
 */
export function durableUserMessageIdentity(item: Pick<NativeSessionItemBuffer, 'type' | 'payload' | 'transcript' | 'clientUserMessageId' | 'durableClientUserMessageId'>): string | null {
  if (!isUserMessageType(item.type)) return null;
  /** 优先使用正式提交身份；Provider 回显只补充关联，不重新编号用户输入。 */
  const clientId = item.durableClientUserMessageId ?? item.clientUserMessageId ?? stringValue(item.payload.clientUserMessageId) ?? stringValue(item.payload.clientId);
  return clientId ? `user-message:${clientId}` : (item.transcript?.placement.entryId ?? null);
}

/** 已接纳输入可按持久客户端身份核对原位置；未发送输入不猜位置，也不进入恢复请求。 */
export function sessionTranscriptEntryId(item: NativeSessionItemBuffer): string | null {
  if (isUserMessageItem(item) && (item.transcript || !isUnacceptedTranscriptMessage(item))) return durableUserMessageIdentity(item);
  return item.transcript?.placement.entryId ?? null;
}

function durableUserMessageText(state: NativeSessionState, clientUserMessageId: string): string | null {
  const message = state.snapshot?.messages.find((candidate) => candidate.role === 'user' && stringValue(candidate.metadata.clientUserMessageId) === clientUserMessageId);
  if (message) return message.content;
  const submission = state.snapshot?.submissions.find((candidate) => candidate.clientUserMessageId === clientUserMessageId);
  if (submission) return submission.composerDraft ?? submission.content;
  const item = Object.values(state.items).find((candidate) => !candidate.optimistic && isUserMessageItem(candidate) && userMessageClientIds(candidate).includes(clientUserMessageId));
  return item?.text ?? null;
}

function reconcileCumulativeText(current: string, incoming: string): string {
  if (!incoming) return current;
  if (incoming.startsWith(current)) return incoming;
  if (current.startsWith(incoming)) return current;
  // Codex snapshots are cumulative; a non-prefix payload is an authoritative correction,
  // not an append-only token fragment.
  return incoming;
}

function itemProvidesVisibleFeedback(item: NativeSessionItemBuffer): boolean {
  const type = item.type.toLocaleLowerCase().replace(/[\s_\-/]+/gu, '');
  if (type === 'usermessage' || type === 'user') return false;
  if (item.text.trim()) return true;
  return ['commandexecution', 'command', 'mcptoolcall', 'dynamictoolcall', 'websearch', 'imageview', 'imagegeneration', 'toolcall', 'tool', 'filechange', 'file'].includes(type);
}

function latestResolvedRequestAt(requests: readonly NativePendingRequest[], turnId: string): string | null {
  let latest: string | null = null;
  for (const request of requests) {
    if (request.turnId !== turnId || request.status !== 'resolved' || !request.resolvedAt) continue;
    if (!latest || request.resolvedAt > latest) latest = request.resolvedAt;
  }
  return latest;
}

function mergeProgressPayload(previous: Record<string, unknown> | undefined, incoming: Record<string, unknown> | null): Record<string, unknown> {
  if (!previous) return incoming ?? {};
  if (!incoming) return previous;
  const previousPresentation = isRecord(previous.presentation) ? previous.presentation : null;
  const incomingPresentation = isRecord(incoming.presentation) ? incoming.presentation : null;
  return {
    ...previous,
    ...incoming,
    ...(previousPresentation || incomingPresentation ? { presentation: { ...(previousPresentation ?? {}), ...(incomingPresentation ?? {}) } } : {}),
  };
}

/** 实时正文接管后清掉首屏快照残留的截断标记，防止完整消息被当作未完整预览覆盖。 */
function clearSnapshotTruncationFlags(payload: Record<string, unknown>): Record<string, unknown> {
  if (payload.v2ContentTruncated !== true && payload.v2TextTruncated !== true && payload.v2PayloadTruncated !== true && payload.v2SnapshotContentComplete !== true && payload.v2VisibleTextPreserved !== true) return payload;
  const next = { ...payload };
  delete next.v2ContentTruncated;
  delete next.v2TextTruncated;
  delete next.v2PayloadTruncated;
  delete next.v2SnapshotContentComplete;
  delete next.v2VisibleTextPreserved;
  return next;
}

/** 任一实时 item 事件都已接管首屏活动项；后续正文恢复正常流式渲染。 */
function liveProgressPayload(previous: Record<string, unknown> | undefined, incoming: Record<string, unknown> | null, clearTruncation = false): Record<string, unknown> {
  const payload = mergeProgressPayload(previous, incoming);
  if (clearTruncation) return clearSnapshotTruncationFlags(payload);
  if (payload.v2SnapshotContentComplete !== true) return payload;
  const next = { ...payload };
  delete next.v2SnapshotContentComplete;
  return next;
}

/** 同一用户消息的实时与快照交接保留本地已确认的展示关联。 */
function mergeStableUserMessagePresentation(previous: Record<string, unknown> | undefined, incoming: Record<string, unknown> | null): Record<string, unknown> {
  const next = incoming ?? {};
  if (!previous) return next;
  return {
    ...next,
    ...(next.submissionId === undefined && previous.submissionId !== undefined ? { submissionId: previous.submissionId } : {}),
    ...(next.displayText === undefined && previous.displayText !== undefined ? { displayText: previous.displayText } : {}),
    ...(next.composerDraft === undefined && previous.composerDraft !== undefined ? { composerDraft: previous.composerDraft } : {}),
    ...(next.questionAnswer === undefined && previous.questionAnswer !== undefined ? { questionAnswer: previous.questionAnswer } : {}),
    ...(next.taskPushLayout === undefined && previous.taskPushLayout !== undefined ? { taskPushLayout: previous.taskPushLayout } : {}),
    ...(next.attachments === undefined && previous.attachments !== undefined ? { attachments: previous.attachments } : {}),
    ...(next.browserComments === undefined && previous.browserComments !== undefined ? { browserComments: previous.browserComments } : {}),
    ...(next.conversationContext === undefined && previous.conversationContext !== undefined ? { conversationContext: previous.conversationContext } : {}),
    ...(next.routeSwitch === undefined && previous.routeSwitch !== undefined ? { routeSwitch: previous.routeSwitch } : {}),
  };
}

/** 本地提交立即进入显示；重复派发只更新原消息，不能被自己的运行状态误判成排队。 */
function addOptimisticUserItem(state: NativeSessionState, action: Extract<NativeSessionAction, { type: 'send_started' }>): NativeSessionState {
  const existingOptimisticEntry = optimisticUserItemEntry(state, action.clientUserMessageId);
  const key = existingOptimisticEntry?.[0] ?? optimisticUserItemKey(state, action.clientUserMessageId);
  const conversationId = state.conversationId ?? 'pending-conversation';
  const threadId = state.providerThreadId ?? 'pending-thread';
  /** 首次提交即承认前序待接纳消息；同一消息续发时保留原等待关系，避免正文与队列来回切换。 */
  const queuedForActiveTurn =
    !action.restored &&
    !action.taskPushLayout &&
    action.delivery === 'queue' &&
    (existingOptimisticEntry ? existingOptimisticEntry[1].payload.queuedForActiveTurn === true : hasUnfinishedConversationTurn(state) || Boolean(selectPendingExecutionMessage(state)));
  const item: NativeSessionItemBuffer = {
    key,
    conversationId,
    threadId,
    turnId: `pending:${action.clientUserMessageId}`,
    itemId: action.clientUserMessageId,
    type: 'userMessage',
    status: action.queuedUntilHydrated ? 'queued' : 'pending',
    phase: 'prework',
    text: action.draft,
    payload: {
      attachments: action.submittedAttachments,
      delivery: action.delivery,
      ...(action.composerDraft !== undefined ? { composerDraft: action.composerDraft } : {}),
      ...(queuedForActiveTurn ? { queuedForActiveTurn: true } : {}),
      ...(action.questionAnswer ? { questionAnswer: action.questionAnswer } : {}),
      ...(action.queuedUntilHydrated ? { queuedUntilHydrated: true } : {}),
      ...(action.taskPushLayout ? { taskPushLayout: action.taskPushLayout } : {}),
      ...(action.browserComments.length ? { browserComments: action.browserComments } : {}),
      ...(action.contextDraft.responseAnnotations.length || action.contextDraft.codeComments.length ? { conversationContext: action.contextDraft } : {}),
    },
    resources: [],
    optimistic: true,
    clientUserMessageId: action.clientUserMessageId,
    durableClientUserMessageId: action.durableClientUserMessageId,
    messageCreatedAt: action.startedAt,
    timelineAt: action.startedAt,
    updatedAt: action.startedAt,
  };
  return {
    ...state,
    items: { ...state.items, [key]: item },
    itemOrder: existingOptimisticEntry || state.items[key] ? state.itemOrder : [...state.itemOrder, key],
    transcriptRevision: state.transcriptRevision + 1,
    /** 本地消息状态不推导会话运行状态；队列、轮次和快照拥有该权威状态。 */
    conversationState: action.previousConversationState,
    ...(action.preserveComposer
      ? {}
      : {
          draft: '',
          attachments: [],
          browserSubmission: null,
          contextDraft: structuredClone(emptyConversationContextDraft),
        }),
  };
}

/** 队列更新已有消息的送达状态；正文、附件和稳定身份仍由时间线持有。 */
function projectQueueSubmissionMessages(state: NativeSessionState, queue: NativeQueueSnapshot): NativeSessionState {
  if (state.queue && queue.throughEventSeq < state.queue.throughEventSeq) return state;
  /** 恢复来源由权威队列快照中的独立列表标识。 */
  const recoveredSubmissions = queue.recoveredSubmissions ?? [];
  const recoveredIds = new Set(recoveredSubmissions.map((submission) => submission.id));
  const submissions = [...queue.submissions, ...recoveredSubmissions];
  /** 两种持久身份分别索引，禁止用相同正文合并不同提交。 */
  const bySubmission = new Map(submissions.map((submission) => [submission.id, submission]));
  /** 跨过 HTTP 回执丢失的情况，队列仍能凭客户端身份接管原消息。 */
  const byClientMessage = new Map(submissions.filter((submission) => submission.clientUserMessageId).map((submission) => [submission.clientUserMessageId, submission]));
  /** 持久恢复记录接管之前的乐观副本，其余消息只同步送达状态。 */
  let items = state.items;
  let removedRecoveredItem = false;
  for (const [key, item] of Object.entries(state.items)) {
    if (!item.optimistic || !isUserMessageItem(item) || item.providerItemId || item.status === 'completed' || item.status === 'resolved') continue;
    /** 提交身份优先；尚未收到回执时才使用原始客户端身份。 */
    const submission =
      bySubmission.get(stringValue(item.payload.submissionId) ?? '') ??
      userMessageClientIds(item)
        .map((id) => byClientMessage.get(id))
        .find(Boolean);
    if (!submission) continue;
    if (items === state.items) items = { ...state.items };
    if (recoveredIds.has(submission.id)) {
      delete items[key];
      removedRecoveredItem = true;
      continue;
    }
    items[key] = { ...item, status: submission.status, payload: mergeSubmissionUserMessagePayload(item.payload, submission) };
  }
  return {
    ...state,
    items,
    itemOrder: removedRecoveredItem ? state.itemOrder.filter((key) => items[key]) : state.itemOrder,
    transcriptRevision: state.transcriptRevision + (items === state.items ? 0 : 1),
    queue,
    conversationState: conversationStateFromQueue(queue, state),
  };
}

function projectSteeringSubmission(state: NativeSessionState, submission: NativeQueuedSubmission, authoritativeQueue?: NativeQueueSnapshot): NativeSessionState {
  // 明确取消的原题回答不能被旧轮次结束事件误确认；实际 Provider 用户条目继续保留。
  if (submission.status === 'cancelled') {
    /** 只清理明确匹配原提交的临时消息，不按正文匹配其他答案。 */
    const removedKeys = new Set(
      Object.entries(state.items)
        .filter(
          ([, item]) =>
            isUserMessageItem(item) && !item.providerItemId && (stringValue(item.payload.submissionId) === submission.id || (submission.clientUserMessageId && userMessageClientIds(item).includes(submission.clientUserMessageId))),
        )
        .map(([key]) => key),
    );
    /** 队列状态仍由同一权威事件接管，草稿与原问题记录不受影响。 */
    const next = {
      ...state,
      items: Object.fromEntries(Object.entries(state.items).filter(([key]) => !removedKeys.has(key))),
      itemOrder: state.itemOrder.filter((key) => !removedKeys.has(key)),
      transcriptRevision: state.transcriptRevision + (removedKeys.size ? 1 : 0),
    };
    return authoritativeQueue ? projectQueueSubmissionMessages(next, authoritativeQueue) : next;
  }
  // 队列水位只约束队列；迟到的明确接纳证据仍须交给正文。
  if (authoritativeQueue && state.queue && authoritativeQueue.throughEventSeq < state.queue.throughEventSeq) {
    if (submission.status === 'paused') return state;
    authoritativeQueue = state.queue;
  }
  // 引导失败仍保留原消息及阻塞事实，不能被正常“引导中”投影从队列抹掉。
  if (submission.status === 'paused') {
    const queue = authoritativeQueue ?? state.queue;
    if (queue) return projectQueueSubmissionMessages(state, queue);
  }
  const queue = authoritativeQueue
    ? { ...authoritativeQueue, submissions: authoritativeQueue.submissions.filter((entry) => entry.id !== submission.id) }
    : state.queue
      ? { ...state.queue, submissions: state.queue.submissions.filter((entry) => entry.id !== submission.id) }
      : null;
  const clientUserMessageId = submission.clientUserMessageId;
  const turnId = submission.providerTurnId;
  const conversationId = state.conversationId;
  const threadId = state.providerThreadId;
  if (submission.delivery !== 'steer_now' || !clientUserMessageId || !turnId || !conversationId || !threadId) {
    return queue ? { ...state, queue, conversationState: conversationStateFromQueue(queue, state) } : state;
  }
  const matchedEntry = Object.entries(state.items).find(([, item]) => isUserMessageItem(item) && userMessageClientIds(item).includes(clientUserMessageId));
  if (matchedEntry && !matchedEntry[1].optimistic) return queue ? { ...state, queue, conversationState: conversationStateFromQueue(queue, state) } : state;
  const itemId = `steering:${submission.id}`;
  const previousKey = matchedEntry?.[0];
  const key = previousKey ?? nativeSessionItemKey(conversationId, threadId, turnId, itemId);
  const previous = matchedEntry?.[1];
  const item: NativeSessionItemBuffer = {
    // 引导状态变化不能移除之前已取得的显示位置。
    ...previous,
    ...submissionUserMessageItem(conversationId, threadId, submission, key, itemId),
    ...(previous
      ? {
          text: submission.content || previous.text,
          resources: previous.resources,
          payload: mergeSubmissionUserMessagePayload(previous.payload, submission),
        }
      : {}),
  };
  const items = { ...state.items, [key]: item };
  const itemOrder = previousKey || state.itemOrder.includes(key) ? state.itemOrder : sortSessionItemOrder([...state.itemOrder, key], items);
  return {
    ...state,
    items,
    itemOrder,
    ...(queue ? { queue, conversationState: conversationStateFromQueue(queue, state) } : {}),
    transcriptRevision: state.transcriptRevision + 1,
  };
}

function markSteeringSubmissionUnconfirmed(state: NativeSessionState, submissionId: string, clientUserMessageId: string | undefined, error: NativeSessionError): NativeSessionState {
  const matchedEntry = Object.entries(state.items).find(
    ([, item]) => isUnacceptedTranscriptMessage(item) && isUserMessageItem(item) && ((clientUserMessageId ? userMessageClientIds(item).includes(clientUserMessageId) : false) || stringValue(item.payload.submissionId) === submissionId),
  );
  if (!matchedEntry) return { ...state, error };
  const [key, previous] = matchedEntry;
  return {
    ...state,
    items: {
      ...state.items,
      [key]: {
        ...previous,
        status: 'unconfirmed',
        payload: {
          ...previous.payload,
          deliveryError: error,
        },
      },
    },
    transcriptRevision: state.transcriptRevision + 1,
    error,
  };
}

/** 删除普通排队投影，并按原题身份释放尚未送达的回答状态。 */
function removeQueuedSubmissionProjection(state: NativeSessionState, submissionId: string, requestedClientUserMessageId: string | undefined, queue: NativeQueueSnapshot, questionAnswer?: AsyncQuestionAnswer): NativeSessionState {
  /** 迟到的删除回执只清理原题状态，不能覆盖更新的权威队列。 */
  const authoritativeQueue = state.queue && queue.throughEventSeq < state.queue.throughEventSeq ? state.queue : queue;
  if (authoritativeQueue !== queue && !questionAnswer) return state;
  const clientUserMessageId = requestedClientUserMessageId ?? state.queue?.submissions.find((submission) => submission.id === submissionId)?.clientUserMessageId;
  const removedKeys = Object.entries(state.items)
    .filter(
      ([, item]) => isUnacceptedTranscriptMessage(item) && isUserMessageItem(item) && ((clientUserMessageId ? userMessageClientIds(item).includes(clientUserMessageId) : false) || stringValue(item.payload.submissionId) === submissionId),
    )
    .map(([key]) => key);
  if (removedKeys.length === 0 && !questionAnswer) {
    return { ...state, queue: authoritativeQueue, conversationState: conversationStateFromQueue(authoritativeQueue, state) };
  }
  const removedKeySet = new Set(removedKeys);
  const items = { ...state.items };
  for (const key of removedKeys) delete items[key];
  if (questionAnswer && !authoritativeQueue.submissions.some((submission) => submission.questionAnswer?.providerItemId === questionAnswer.providerItemId && submission.questionAnswer.providerTurnId === questionAnswer.providerTurnId)) {
    for (const [key, item] of Object.entries(items)) {
      /** 原题保留删除账本以生成重答身份，已确认的回答不能退回待答。 */
      const response = item.payload.questionResponse as AsyncQuestionResponse | undefined;
      if ((item.providerItemId ?? item.itemId) !== questionAnswer.providerItemId || item.turnId !== questionAnswer.providerTurnId || (response && ['resolved', 'completed'].includes(response.status))) continue;
      items[key] = { ...item, payload: { ...item.payload, questionResponse: { status: 'deleted', answer: questionAnswer, submissionId } satisfies AsyncQuestionResponse } };
    }
  }
  return {
    ...state,
    items,
    itemOrder: state.itemOrder.filter((key) => !removedKeySet.has(key)),
    queue: authoritativeQueue,
    conversationState: conversationStateFromQueue(authoritativeQueue, state),
    transcriptRevision: state.transcriptRevision + 1,
  };
}

function submissionUserMessageItem(conversationId: string, threadId: string, submission: NativeQueuedSubmission, key: string, itemId: string, turnId = submission.providerTurnId!): NativeSessionItemBuffer {
  return {
    key,
    conversationId,
    threadId,
    turnId,
    itemId,
    type: 'userMessage',
    status: submission.status,
    phase: 'prework',
    text: submission.content,
    payload: submissionUserMessagePayload(submission),
    resources: [],
    optimistic: submission.status !== 'completed' && submission.status !== 'resolved',
    clientUserMessageId: submission.clientUserMessageId,
    durableClientUserMessageId: submission.clientUserMessageId,
    messageCreatedAt: submission.createdAt,
    timelineAt: submission.createdAt,
    updatedAt: submission.updatedAt ?? submission.createdAt,
  };
}

function submissionUserMessagePayload(submission: NativeQueuedSubmission): Record<string, unknown> {
  const deliveryError =
    submission.error ??
    (submission.pausedReason === 'user_confirmation'
      ? {
          code: 'ZEUS_NATIVE_SUBMISSION_NOT_DISPATCHED',
          message: 'The submission was not dispatched to the provider.',
          recoveryRequired: false,
          retryable: true,
        }
      : null);
  return {
    delivery: submission.delivery ?? 'queue',
    ...(submission.questionAnswer ? { questionAnswer: submission.questionAnswer } : {}),
    ...(submission.taskPushSubmission ? { taskPushSubmission: true } : {}),
    submissionId: submission.id,
    attachments: submission.attachments ?? [],
    ...(submission.browserComments?.length ? { browserComments: submission.browserComments } : {}),
    ...(submission.browserComments?.length && submission.composerDraft !== undefined ? { composerDraft: submission.composerDraft } : {}),
    ...(submission.conversationContext ? { conversationContext: submission.conversationContext } : {}),
    ...(submission.recoveryKind ? { recoveryKind: submission.recoveryKind } : {}),
    ...(submission.pausedReason ? { pausedReason: submission.pausedReason } : {}),
    ...(deliveryError ? { error: deliveryError, deliveryError } : {}),
  };
}

/** 合并权威送达状态，并保留已展示但本次队列未附带的附件。 */
function mergeSubmissionUserMessagePayload(previous: Record<string, unknown>, submission: NativeQueuedSubmission): Record<string, unknown> {
  /** 原正文由时间线保存，队列只补充同一提交的状态和资源。 */
  const next = { ...previous, ...submissionUserMessagePayload(submission) };
  if (!submission.attachments?.length && previous.attachments) next.attachments = previous.attachments;
  // 持久队列已经确认消息状态，恢复等待标记不能盖住暂停原因。
  delete next.queuedUntilHydrated;
  if (!submission.pausedReason) delete next.pausedReason;
  if (!submission.error && submission.pausedReason !== 'user_confirmation') {
    delete next.error;
    delete next.deliveryError;
  }
  return next;
}

function isUserMessageItem(item: NativeSessionItemBuffer): boolean {
  return isUserMessageType(item.type);
}

function isUserMessageType(type: string): boolean {
  const normalized = type.toLocaleLowerCase().replace(/[\s_\-/]+/gu, '');
  return normalized === 'usermessage' || normalized === 'user';
}

function userMessageClientIds(item: NativeSessionItemBuffer): string[] {
  return [item.clientUserMessageId, item.durableClientUserMessageId, stringValue(item.payload.clientId), stringValue(item.payload.clientUserMessageId)].filter(
    (value, index, values): value is string => Boolean(value) && values.indexOf(value) === index,
  );
}

function optimisticUserItemEntry(state: NativeSessionState, clientUserMessageId: string): [string, NativeSessionItemBuffer] | undefined {
  const directKey = optimisticUserItemKey(state, clientUserMessageId);
  const directItem = state.items[directKey];
  if (directItem?.optimistic) return [directKey, directItem];
  return Object.entries(state.items).find(([, item]) => item.optimistic && isUserMessageItem(item) && userMessageClientIds(item).includes(clientUserMessageId));
}

function optimisticUserItemKey(state: NativeSessionState, clientUserMessageId: string): string {
  return nativeSessionItemKey(state.conversationId ?? 'pending-conversation', state.providerThreadId ?? 'pending-thread', `pending:${clientUserMessageId}`, clientUserMessageId);
}

function isEventForSelectedSession(state: NativeSessionState, payload: Record<string, unknown>, allowThreadTransition = false): boolean {
  const conversationId = stringValue(payload.conversationId);
  if (!conversationId || !state.conversationId || conversationId !== state.conversationId) return false;
  const projectId = stringValue(payload.projectId);
  if (projectId && state.projectId && projectId !== state.projectId) return false;
  if (allowThreadTransition) return true;
  const threadId = stringValue(payload.threadId);
  return !(threadId && state.providerThreadId && threadId !== state.providerThreadId);
}

function eventNamesKnownQueuedSubmission(state: NativeSessionState, payload: Record<string, unknown>): boolean {
  const submissionId = stringValue(payload.submissionId);
  if (!submissionId) return false;
  if (state.queue?.submissions.some((submission) => submission.id === submissionId)) return true;
  const queue = isRecord(payload.queue) ? payload.queue : null;
  const queueState = queue && isRecord(queue.state) ? queue.state : null;
  const turnId = stringValue(payload.turnId);
  const providerTurnId = stringValue(payload.providerTurnId);
  const providerThreadId = stringValue(payload.providerThreadId);
  return Boolean(queueState?.type === 'active' && turnId && providerTurnId === turnId && providerThreadId && stringValue(queueState.turnId) === turnId);
}

/** 合并 Provider 身份和原生连接进度，线程切换时清除旧轮次运行状态。 */
function applyProviderIdentityChange(state: NativeSessionState, payload: Record<string, unknown>, updateTransport: boolean): NativeSessionState {
  const providerThreadId = stringValue(payload.providerThreadId) ?? stringValue(payload.threadId) ?? state.providerThreadId;
  const providerState = stringValue(payload.providerState);
  const transportKind = updateTransport ? stringValue(payload.transportKind) : null;
  /** Provider 恢复进度与 Renderer 到本地服务的连接重试分开记录。 */
  const recoveryState = stringValue(payload.recoveryState);
  /** 非负整数才可进入进度显示，异常协议值按未提供处理。 */
  const reconnectAttempt = numberValue(payload.reconnectAttempt);
  /** 总次数为零表示 Provider 未提供计数，界面只显示连接状态。 */
  const reconnectAttempts = numberValue(payload.reconnectAttempts);
  /** 回复流恢复绑定原失败轮次，不能借当前活动轮次猜测。 */
  const providerReconnectTurnId = stringValue(payload.providerTurnId) ?? stringValue(payload.turnId);
  /** idle 明确结束本轮恢复；其他普通 transport 事件不清空正在运行的 Provider 核对。 */
  const providerRecovery =
    recoveryState === 'reconnecting' && reconnectAttempt !== null && reconnectAttempt > 0 && reconnectAttempts !== null && reconnectAttempts >= 0
      ? {
          providerReconnectAttempt: Math.floor(reconnectAttempt),
          providerReconnectAttempts: Math.floor(reconnectAttempts),
          providerReconnectTurnId: providerReconnectTurnId ?? state.providerReconnectTurnId,
        }
      : recoveryState === 'idle'
        ? { providerReconnectAttempt: 0, providerReconnectAttempts: 0, providerReconnectTurnId: null }
        : {};
  const threadChanged = Boolean(providerThreadId && providerThreadId !== state.providerThreadId);
  const snapshot = state.snapshot
    ? {
        ...state.snapshot,
        ...(transportKind ? { transportKind } : {}),
        providerThreadId,
        ...(providerState ? { providerState } : {}),
        provider: {
          ...state.snapshot.provider,
          threadId: providerThreadId,
          ...(providerState ? { state: providerState } : {}),
        },
      }
    : null;
  return {
    ...state,
    ...providerRecovery,
    providerThreadId,
    snapshot,
    ...(threadChanged
      ? {
          activeTurnId: null,
          startedTurnId: null,
          turnsByProviderId: {},
          terminalTurnIds: {},
          queue: null,
          pendingRequests: [],
          providerReconnectAttempt: 0,
          providerReconnectAttempts: 0,
          providerReconnectTurnId: null,
          conversationState: providerState === 'failed' ? ('turn_failed' as const) : ('native_idle' as const),
        }
      : providerState === 'failed'
        ? { conversationState: 'turn_failed' as const }
        : {}),
  };
}

function activeTurnFromSnapshot(snapshot: NativeConversationSnapshot): string | null {
  if (snapshot.queue.state.type === 'active' || snapshot.queue.state.type === 'waiting') return snapshot.queue.state.turnId;
  const active = [...snapshot.turns].reverse().find((turn) => turn.status === 'running' || turn.status === 'waiting');
  if (active) return active.providerTurnId ?? active.id;
  const activeSubmission = [...snapshot.submissions].reverse().find((submission) => submission.status === 'active' && submission.providerTurnId);
  return activeSubmission?.providerTurnId ?? null;
}

function conversationStateFromSnapshot(snapshot: NativeConversationSnapshot): ConversationState {
  if (snapshot.transportKind !== 'codex_native') return 'legacy_readonly';
  const requestState = requestConversationState(snapshot.requests);
  if (requestState) return requestState;
  if (snapshot.status === 'failed' || snapshot.providerState === 'failed') return 'turn_failed';
  if (activeTurnFromSnapshot(snapshot) && snapshot.queue.state.type === 'idle') return 'active_prework';
  if (snapshot.submissions.some((submission) => submission.status === 'dispatching' && !submission.providerTurnId)) return 'starting_turn';
  switch (snapshot.queue.state.type) {
    case 'dispatching':
      return 'starting_turn';
    case 'active':
      return snapshot.queue.state.phase === 'final_answer' ? 'active_final_answer' : 'active_prework';
    case 'waiting':
      return snapshot.queue.state.reason === 'user_input' ? 'waiting_user_input' : 'waiting_approval';
    case 'paused':
      return 'native_idle';
    case 'idle':
      return 'native_idle';
  }
}

function requestConversationState(requests: NativePendingRequest[]): ConversationState | null {
  const pending = requests.find((request) => request.status === 'pending');
  if (!pending) return null;
  return pending.type === 'userInput' || pending.type === 'request_user_input' ? 'waiting_user_input' : 'waiting_approval';
}

function pendingRequestFromEvent(value: unknown, requestId: string): NativePendingRequest | null {
  if (!isRecord(value) || value.id !== requestId || typeof value.conversationId !== 'string' || typeof value.generationId !== 'string' || typeof value.type !== 'string' || typeof value.status !== 'string') return null;
  if (!isRecord(value.payload) || Object.keys(value.payload).length === 0 || (value.response !== null && !isRecord(value.response))) return null;
  if (typeof value.containsSecret !== 'boolean' || typeof value.createdAt !== 'string') return null;
  if (value.turnId !== null && typeof value.turnId !== 'string') return null;
  if (value.itemId !== null && typeof value.itemId !== 'string') return null;
  if (value.expiresAt !== null && typeof value.expiresAt !== 'string') return null;
  if (value.resolvedAt !== null && typeof value.resolvedAt !== 'string') return null;
  if (value.autoResolutionState !== undefined && value.autoResolutionState !== 'none' && value.autoResolutionState !== 'scheduled' && value.autoResolutionState !== 'snoozed') return null;
  if (value.fileApproval !== undefined) {
    if (!isRecord(value.fileApproval)) return null;
    if (!['auditable', 'outside_project', 'provider_root_scope', 'unavailable'].includes(String(value.fileApproval.status))) return null;
    if (!Array.isArray(value.fileApproval.paths) || !value.fileApproval.paths.every((path) => typeof path === 'string' && Boolean(path.trim()))) return null;
  }
  return value as unknown as NativePendingRequest;
}

function normalizePendingRequests(state: NativeSessionState, requests: NativePendingRequest[], turns = state.snapshot?.turns, items = state.snapshot?.items): NativePendingRequest[] {
  if (!turns || !items) return requests;
  const providerTurnIdByLocalId = new Map(turns.filter((turn) => turn.providerTurnId).map((turn) => [turn.id, turn.providerTurnId!]));
  const providerItemIdByLocalId = new Map(items.filter((item) => item.providerItemId).map((item) => [item.id, item.providerItemId!]));
  return normalizePendingRequestsWithMaps(requests, providerTurnIdByLocalId, providerItemIdByLocalId);
}

function normalizePendingRequestsWithMaps(requests: NativePendingRequest[], providerTurnIdByLocalId: Map<string, string>, providerItemIdByLocalId: Map<string, string>): NativePendingRequest[] {
  return requests.map((request) => ({
    ...request,
    turnId: request.turnId ? (providerTurnIdByLocalId.get(request.turnId) ?? request.turnId) : null,
    itemId: request.itemId ? (providerItemIdByLocalId.get(request.itemId) ?? request.itemId) : null,
  }));
}

function conversationStateWithoutRequests(state: NativeSessionState): ConversationState {
  if (state.conversationState === 'turn_failed' || state.conversationState === 'interrupting' || state.conversationState === 'interrupt_confirm') return state.conversationState;
  if (state.activeTurnId) return state.conversationState === 'active_final_answer' ? 'active_final_answer' : 'active_prework';
  return 'native_idle';
}

function conversationStateFromQueue(queue: NativeQueueSnapshot, state: NativeSessionState): ConversationState {
  const requestState = requestConversationState(state.pendingRequests);
  if (requestState) return requestState;
  switch (queue.state.type) {
    case 'idle':
      return 'native_idle';
    case 'dispatching':
      return 'starting_turn';
    case 'active':
      return queue.state.phase === 'final_answer' ? 'active_final_answer' : 'active_prework';
    case 'waiting':
      return queue.state.reason === 'user_input' ? 'waiting_user_input' : 'waiting_approval';
    case 'paused':
      return 'native_idle';
  }
}

function isTerminalTurnStatus(status: string): boolean {
  return status === 'completed' || status === 'interrupted' || status === 'failed';
}

function terminalStatus(status: string): 'completed' | 'interrupted' | 'failed' {
  if (status === 'interrupted' || status === 'failed') return status;
  return 'completed';
}

function isTerminalItemStatus(status: string): boolean {
  return status === 'completed' || status === 'interrupted' || status === 'failed';
}

function sessionErrorFromPayload(payload: Record<string, unknown>): NativeSessionError {
  const nested = isRecord(payload.error) ? payload.error : null;
  const code = stringValue(nested?.code) ?? stringValue(nested?.error) ?? stringValue(payload.code) ?? stringValue(payload.error);
  return {
    message: stringValue(nested?.message) ?? stringValue(payload.message) ?? 'Codex native conversation failed',
    code,
    ...(nested?.cause || payload.cause ? { cause: userFacingErrorCause(nested?.cause ?? payload.cause) } : {}),
    recoveryRequired: false,
    retryable: booleanValue(nested?.retryable) ?? booleanValue(payload.retryable) ?? false,
  };
}

function providerSettingsFrom(payload: Record<string, unknown>): NativeProviderSettingsSnapshot {
  return {
    ...(stringValue(payload.generationId) ? { generationId: stringValue(payload.generationId)! } : {}),
    ...(numberValue(payload.sequence) !== null ? { sequence: numberValue(payload.sequence)! } : {}),
    model: stringValue(payload.model) ?? '',
    ...(stringValue(payload.effort) ? { effort: stringValue(payload.effort)! } : {}),
    ...(Object.prototype.hasOwnProperty.call(payload, 'serviceTier') && (payload.serviceTier === null || typeof payload.serviceTier === 'string') ? { serviceTier: payload.serviceTier } : {}),
  };
}

function tokenUsageFrom(payload: Record<string, unknown>): NativeTokenUsageSnapshot {
  const total = tokenBreakdownFrom(payload.total);
  const last = tokenBreakdownFrom(payload.last);
  return {
    generationId: stringValue(payload.generationId) ?? '',
    sequence: numberValue(payload.sequence) ?? 0,
    ...(Object.prototype.hasOwnProperty.call(payload, 'serviceTier') && (payload.serviceTier === null || typeof payload.serviceTier === 'string') ? { serviceTier: payload.serviceTier } : {}),
    total,
    last,
    ...(isReportedTokenFields(payload.reportedTokenFields) ? { reportedTokenFields: payload.reportedTokenFields } : {}),
    ...(payload.contextUsedTokens !== undefined ? { contextUsedTokens: numberValue(payload.contextUsedTokens) } : {}),
    modelContextWindow: numberValue(payload.modelContextWindow),
    cacheHitRate: numberValue(payload.cacheHitRate),
    estimatedCredits: numberValue(payload.estimatedCredits),
    costs: Array.isArray(payload.costs)
      ? payload.costs.filter(
          (cost): cost is import('@zeus/shared').EstimatedMoney => typeof cost?.currency === 'string' && /^[A-Z]{3}$/u.test(cost.currency) && typeof cost.amount === 'number' && Number.isFinite(cost.amount) && cost.amount >= 0,
        )
      : undefined,
    apiEquivalentUsd: numberValue(payload.apiEquivalentUsd),
    lastApiEquivalentUsd: numberValue(payload.lastApiEquivalentUsd),
    cacheSavingsUsd: numberValue(payload.cacheSavingsUsd),
    priceCoverage: numberValue(payload.priceCoverage),
    pricingCatalogDate: stringValue(payload.pricingCatalogDate),
    pricingSourceUrls: Array.isArray(payload.pricingSourceUrls) ? payload.pricingSourceUrls.filter((value): value is string => typeof value === 'string') : [],
    historyComplete: payload.historyComplete === true,
  };
}

function unifiedUsageFrom(value: unknown): NativeUnifiedUsageSnapshot | null {
  if (!isRecord(value) || !isRecord(value.conversationTotal) || !isRecord(value.turnTotal)) return null;
  return value as unknown as NativeUnifiedUsageSnapshot;
}

function sessionMetricsFrom(value: unknown): NativeSessionMetricsSnapshot | null {
  if (!isRecord(value) || !isRecord(value.usage) || !isRecord(value.cost) || !isRecord(value.performance) || !isRecord(value.activity) || !isRecord(value.changeSummary)) return null;
  return value as unknown as NativeSessionMetricsSnapshot;
}

function tokenBreakdownFrom(value: unknown): NativeTokenUsageSnapshot['total'] {
  const payload = isRecord(value) ? value : {};
  return {
    totalTokens: numberValue(payload.totalTokens) ?? 0,
    inputTokens: numberValue(payload.inputTokens) ?? 0,
    cachedInputTokens: numberValue(payload.cachedInputTokens) ?? 0,
    cacheWriteInputTokens: numberValue(payload.cacheWriteInputTokens) ?? 0,
    outputTokens: numberValue(payload.outputTokens) ?? 0,
    reasoningOutputTokens: numberValue(payload.reasoningOutputTokens) ?? 0,
  };
}

function providerValueFrom(payload: Record<string, unknown>): NativeProviderValueSnapshot {
  return {
    ...(stringValue(payload.generationId) ? { generationId: stringValue(payload.generationId)! } : {}),
    ...(numberValue(payload.sequence) !== null ? { sequence: numberValue(payload.sequence)! } : {}),
    value: isRecord(payload.value) ? payload.value : {},
  };
}

function nativeTurnPlanFrom(value: unknown): NativeTurnPlanSnapshot | null {
  if (!isRecord(value) || !(value.explanation === null || typeof value.explanation === 'string') || !Array.isArray(value.steps)) return null;
  const steps = value.steps.flatMap((candidate) => {
    if (!isRecord(candidate) || typeof candidate.step !== 'string' || !candidate.step.trim()) return [];
    const statusValue = candidate.status;
    if (statusValue !== 'pending' && statusValue !== 'inProgress' && statusValue !== 'completed') return [];
    return [{ step: candidate.step, status: statusValue as 'pending' | 'inProgress' | 'completed' }];
  });
  if (steps.length !== value.steps.length) return null;
  return { explanation: value.explanation, steps };
}

function nativeTurnFailureFrom(value: unknown): NativeTurnFailureSnapshot | null {
  if (!isRecord(value)) return null;
  const category = value.category;
  if (category !== 'authentication' && category !== 'rate_limit' && category !== 'network' && category !== 'configuration' && category !== 'permission' && category !== 'unknown') return null;
  if (typeof value.message !== 'string' || !Array.isArray(value.additionalDetails) || value.additionalDetails.some((detail) => typeof detail !== 'string')) return null;
  if (!(value.code === null || typeof value.code === 'string') || !(value.providerStatus === null || typeof value.providerStatus === 'string')) return null;
  return {
    category,
    code: value.code,
    message: value.message,
    providerStatus: value.providerStatus,
    additionalDetails: value.additionalDetails,
    ...(value.cause ? { cause: userFacingErrorCause(value.cause) } : {}),
  };
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function booleanValue(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

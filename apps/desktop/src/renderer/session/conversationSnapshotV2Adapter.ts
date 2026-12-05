import { classifyAssistantMessage, conversationProcessPresentation, conversationSnapshotV2StructureGeneration, isAcpAgentKind } from '@zeus/shared';
import type {
  NativeConversationActiveItemV2,
  NativeConversationChoice,
  NativeConversationModelHistoryV2Item,
  NativeConversationProcessV2Item,
  NativeConversationReadableSnapshot,
  NativeConversationSnapshot,
  NativeConversationSnapshotV2,
  NativeConversationSnapshotV2Page,
  NativeConversationV2PagingState,
  NativeGoalResponse,
  NativeItemSnapshot,
  NativePendingRequest,
  NativePlanImplementationRequest,
  NativeQueueSnapshot,
  NativeTurnSnapshot,
  NativeUnifiedUsageSnapshot,
} from './sessionTypes.js';
import { reconcileTranscriptItems } from './transcriptReconciliation.js';

const syncStreamProtocolGeneration = 'zeus-conversation-sync-v2' as const;

/** 后台和前台使用同一可读快照，再附上各自的交互状态。 */
export interface ConversationSnapshotV2BootstrapInput extends NativeConversationReadableSnapshot {
  queue: NativeQueueSnapshot;
  requests: NativePendingRequest[];
  planImplementationRequests: NativePlanImplementationRequest[];
  choice: NativeConversationChoice;
  goal: NativeGoalResponse;
}

type HistoryPagingState = NativeConversationV2PagingState['history'];

export interface ConversationHistoryCacheReconciliation {
  snapshot: NativeConversationSnapshot;
  preserveCachedHistory: boolean;
}

/**
 * 把有界 V2 首屏投影到现有会话 reducer；这里只做展示适配，不伪造 Provider 事件或完整历史。
 * 历史、过程、资源和 diff 的游标仍保存在 snapshot.v2Paging 中并按需继续读取。
 */
export function adaptConversationSnapshotV2(input: ConversationSnapshotV2BootstrapInput): NativeConversationSnapshot {
  assertSnapshotV2Identity(input.snapshot, input.history, input.choice);
  const snapshot = input.snapshot;
  const choice = input.choice;
  const turns = snapshotTurns(snapshot);
  const providerTurnByLocalId = providerTurnIdentityMap(turns);
  const bootstrapHistory = modelHistoryWithTurnAnchors(snapshot, input.history.items);
  const bootstrapItems = mergeActiveTurnItems(historyItems(bootstrapHistory, providerTurnByLocalId), activeTurnItems(snapshot.activeTurn?.activeItems ?? [], providerTurnByLocalId));
  const permissionMode = snapshot.conversation.nextTurnSettings?.permissionMode ?? choice.permissionMode ?? 'read-only';
  const collaborationMode = snapshot.conversation.nextTurnSettings?.collaborationMode ?? choice.collaborationMode ?? 'default';
  const nextTurnSettings =
    snapshot.conversation.nextTurnSettings ??
    (snapshot.conversation.providerModel
      ? {
          model: snapshot.conversation.providerModel,
          permissionMode,
          collaborationMode,
        }
      : undefined);
  const usage = snapshot.sessionMetrics?.usage ?? emptyUnifiedUsageSnapshot();
  return {
    conversationSchemaGeneration: snapshot.conversationSchemaGeneration,
    syncStreamGeneration: syncStreamProtocolGeneration,
    throughEventSeq: snapshot.throughEventSeq,
    productConversation: {
      id: snapshot.conversation.id,
      projectId: snapshot.conversation.projectId,
      taskId: snapshot.conversation.taskId,
      title: snapshot.conversation.title,
      archived: snapshot.conversation.archived,
      createdAt: snapshot.conversation.createdAt,
      updatedAt: snapshot.conversation.updatedAt,
    },
    openSegment: snapshot.openSegment,
    segments: snapshot.openSegment ? [snapshot.openSegment] : [],
    composerPreset: nextTurnSettings ? { ...nextTurnSettings } : {},
    executionQueue: input.queue,
    process: [],
    usage,
    contextState: {
      throughModelHistorySequence: input.history.throughSequence,
      confirmedEntryCount: bootstrapHistory.length,
      partial: input.history.hasMore,
    },
    persistentWarnings: [],
    configurationEvidence: [],
    id: snapshot.conversation.id,
    projectId: snapshot.conversation.projectId,
    taskId: snapshot.conversation.taskId,
    sessionId: null,
    title: snapshot.conversation.title,
    summary: choice.summary,
    status: snapshot.conversation.status,
    stage: snapshot.conversation.stage,
    stageUpdatedAt: snapshot.conversation.stageUpdatedAt,
    transportKind: snapshot.conversation.transportKind,
    providerId: choice.providerId,
    providerThreadId: snapshot.openSegment?.nativeSessionId ?? choice.providerThreadId,
    contextCapacityTokens: snapshot.conversation.contextCapacityTokens ?? null,
    contextCapacityEvidence: snapshot.conversation.contextCapacityEvidence ?? null,
    providerModel: snapshot.conversation.providerModel,
    providerState: snapshot.conversation.providerState,
    legacySourceConversationId: choice.legacySourceConversationId,
    provider: {
      id: choice.providerId,
      threadId: snapshot.openSegment?.nativeSessionId ?? choice.providerThreadId,
      model: snapshot.conversation.providerModel,
      state: snapshot.conversation.providerState,
    },
    agent: choice.agent ?? {
      kind:
        snapshot.conversation.agentKind === 'codex' ||
        snapshot.conversation.agentKind === 'pi' ||
        snapshot.conversation.agentKind === 'copilot' ||
        snapshot.conversation.agentKind === 'antigravity' ||
        snapshot.conversation.agentKind === 'grok' ||
        snapshot.conversation.agentKind === 'claude'
          ? snapshot.conversation.agentKind
          : null,
      transport: null,
      supportStatus: 'unavailable',
      capabilitySnapshotId: null,
    },
    model: choice.model ?? { sourceId: null, id: snapshot.conversation.providerModel },
    // 快照中的当前线程优先，列表保留的文件路径只属于原来的线程。
    nativeSession: snapshot.openSegment?.nativeSessionId
      ? { id: snapshot.openSegment.nativeSessionId, path: choice.nativeSession?.id === snapshot.openSegment.nativeSessionId ? choice.nativeSession.path : null }
      : (choice.nativeSession ?? { id: null, path: null }),
    createdAt: snapshot.conversation.createdAt,
    updatedAt: snapshot.conversation.updatedAt,
    archived: snapshot.conversation.archived,
    hasUnreadAttention: choice.hasUnreadAttention,
    attentionKind: choice.attentionKind,
    attentionRevision: choice.attentionRevision,
    attentionTurnId: choice.attentionTurnId,
    attentionUpdatedAt: choice.attentionUpdatedAt,
    pendingRequestKind: choice.pendingRequestKind,
    messages: [],
    turns,
    items: bootstrapItems,
    changeSets: input.changeSets ?? [],
    submissions: input.queue.submissions,
    queue: input.queue,
    requests: input.requests,
    planImplementationRequests: input.planImplementationRequests,
    ...(snapshot.conversation.providerSettings ? { providerSettings: snapshot.conversation.providerSettings } : snapshot.conversation.providerModel ? { providerSettings: { model: snapshot.conversation.providerModel } } : {}),
    ...(nextTurnSettings ? { nextTurnSettings } : {}),
    ...(snapshot.sessionMetrics ? { sessionMetrics: snapshot.sessionMetrics } : {}),
    ...(snapshot.executionContext ? { executionContext: snapshot.executionContext } : {}),
    permissionMode,
    collaborationMode,
    goal: input.goal.goal,
    goalTimeline: input.goal.timeline,
    goalCapability: input.goal.capability,
    snapshotV2: snapshot,
    systemMessages: input.systemMessages,
    v2Paging: {
      history: {
        nextCursor: input.history.nextCursor,
        hasMore: input.history.hasMore,
        loading: false,
        error: null,
        loadedThroughSequence: input.history.throughSequence,
        oldestLoadedSequence: oldestHistorySequence(input.history.items),
      },
      historyByTurn: {},
      processByTurn: {},
      resources: { nextCursor: null, hasMore: snapshot.collections.resources.available, loading: false, loaded: false, error: null, items: [] },
      changeSetsByTurn: {},
    },
  };
}

function activeTurnItems(items: readonly NativeConversationActiveItemV2[], providerTurnByLocalId: ReadonlyMap<string, string>): NativeItemSnapshot[] {
  return items.map((item) => {
    const parsedPayload = parseProjection(item.payload.preview, item.payload.truncated);
    /** 完成命令与历史回看共用转换，活动载荷截断也保留真实命令及全文入口。 */
    const commandDetail = item.commandDetail;
    /** 规则更新与命令共用过程详情读取，保留各自的展示语义。 */
    const contentDetail = item.instructionDetail ?? commandDetail?.content;
    /** 有界身份优先补齐字段，不将无法解析的协议预览展示给用户。 */
    const commandPresentation = commandDetail ? conversationProcessPresentation('command', { ...commandDetail.presentation, ...recordValue(parseProjection(commandDetail.content.preview, commandDetail.content.truncated)) }) : null;
    return {
      id: item.transcript.placement.entryId,
      turnId: providerTurnByLocalId.get(item.turnId) ?? item.turnId,
      providerItemId: item.providerItemId,
      type: item.itemType,
      status: item.status,
      phase: item.phase,
      protocolFamily: item.protocolFamily ?? null,
      stageId: item.stageId ?? null,
      text: item.instructionDetail ? projectionText(parseProjection(item.instructionDetail.preview, item.instructionDetail.truncated), item.text.preview, item.instructionDetail.truncated) : item.text.preview,
      payload: {
        ...(recordValue(parsedPayload) ?? {}),
        ...commandPresentation?.payload,
        ...(item.questionResponse ? { questionResponse: item.questionResponse } : {}),
        protocolFamily: item.protocolFamily ?? null,
        stageId: item.stageId ?? null,
        v2ContentKind: contentDetail ? 'process_detail' : 'active_item',
        ...(contentDetail
          ? {
              processKind: item.itemType === 'contextUpdate' ? 'context_update' : 'command',
              v2ContentHandle: contentDetail.contentHandle,
              v2ContentTruncated: contentDetail.truncated,
              v2ContentBytes: contentDetail.byteLength,
              v2ContentRedacted: contentDetail.redacted,
            }
          : {}),
        // 这是首屏时点上已经完整取得的预览，不应让流式 Markdown 从空白重新播放。
        // 首个实时 item 事件到达后 reducer 会移除此标记，后续增量继续走流式渲染。
        v2SnapshotContentComplete: true,
        v2ActiveOrder: item.order,
        v2TextTruncated: contentDetail ? false : item.text.truncated,
        v2PayloadTruncated: contentDetail ? false : item.payload.truncated,
        v2RefreshRequired: contentDetail ? false : item.text.refreshRequired || item.payload.refreshRequired,
      },
      resources: [],
      startedAt: item.startedAt,
      completedAt: item.completedAt,
      updatedAt: item.updatedAt,
      messageCreatedAt: item.messageCreatedAt,
      transcript: item.transcript,
    };
  });
}

/** 历史与活动尾部按同一 Provider 身份和时间线合并，活动投影补齐尚未确认的过程状态。 */
function mergeActiveTurnItems(history: readonly NativeItemSnapshot[], active: readonly NativeItemSnapshot[]): NativeItemSnapshot[] {
  // 历史项携带稳定客户端身份、问题结构与答复关联；活动预览截断也不能丢失这些信息。
  const historicalItems = new Map(history.filter((item) => item.providerItemId).map((item) => [item.providerItemId!, item]));
  return mergeItemsByProviderIdentity(
    history,
    active.map((item) => {
      const historical = historicalItems.get(item.providerItemId ?? '');
      return historical ? { ...item, payload: { ...historical.payload, ...item.payload } } : item;
    }),
  );
}

function emptyUnifiedUsageSnapshot(): NativeUnifiedUsageSnapshot {
  const empty = {
    inputTokens: null,
    cachedInputTokens: null,
    cacheWriteInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    totalTokens: null,
    estimatedUsd: null,
    complete: false,
  };
  return {
    conversationTotal: { ...empty },
    turnTotal: { ...empty },
    latestModelRequest: null,
    currentContext: null,
    contextCapacityEvidence: null,
    preflightEstimate: null,
    latestContextCompaction: null,
  };
}

export function mergeConversationHistoryV2(snapshot: NativeConversationSnapshot, page: NativeConversationSnapshotV2Page<NativeConversationModelHistoryV2Item>): NativeConversationSnapshot {
  if (!snapshot.snapshotV2 || !snapshot.v2Paging || page.schemaVersion !== 2 || page.structureGeneration !== snapshot.snapshotV2.structureGeneration || page.conversationId !== snapshot.id || page.kind !== 'model_history')
    throw new Error('会话 V2 历史页与当前快照不匹配。');
  const items = mergeItemsByProviderIdentity(snapshot.items, historyItems(page.items, providerTurnIdentityMap(snapshot.turns)));
  const currentHistory = snapshot.v2Paging.history;
  const pageOldestSequence = oldestHistorySequence(page.items);
  return {
    ...snapshot,
    items,
    contextState: {
      ...snapshot.contextState,
      throughModelHistorySequence: maximumKnownSequence(currentHistory.loadedThroughSequence, page.throughSequence) ?? page.throughSequence,
      confirmedEntryCount: items.length,
      partial: page.hasMore,
    },
    v2Paging: {
      ...snapshot.v2Paging,
      history: {
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        loading: false,
        error: null,
        loadedThroughSequence: maximumKnownSequence(currentHistory.loadedThroughSequence, page.throughSequence),
        oldestLoadedSequence: minimumKnownSequence(currentHistory.oldestLoadedSequence, pageOldestSequence),
      },
    },
  };
}

/**
 * 完整内容读取成功后只替换同一稳定句柄对应的模型历史或过程投影。
 * 句柄包含正文 revision；后续权威快照只有携带同一句柄时才能复用该全文。
 */
export function mergeConversationContentV2(snapshot: NativeConversationSnapshot, handle: string, text: string, redacted: boolean): NativeConversationSnapshot {
  if (!snapshot.snapshotV2) throw new Error('当前会话不支持 Snapshot V2 完整正文。');
  let matched = false;
  const items = snapshot.items.map((item) => {
    if (item.payload.v2ContentHandle !== handle) return item;
    if (item.payload.v2ContentKind !== 'model_history' && item.payload.v2ContentKind !== 'process_detail') throw new Error('内容句柄没有指向模型历史或过程详情。');
    matched = true;
    const content = parseProjection(text, false);
    const processDetail = item.payload.v2ContentKind === 'process_detail';
    // 全文恢复后再次使用共享转换，短预览不能永久覆盖完整命令和结果。
    const presentation = processDetail ? conversationProcessPresentation(String(item.payload.processKind), content, item.completedAt ?? item.startedAt ?? undefined) : null;
    // 思考全文没有可读内容时保持为空，不能重新沿用预览阶段的通用标题。
    /** 完整读取复用首屏的用户上下文投影，评论无正文时不显示 JSON。 */
    const userPresentation = processDetail ? {} : historicalUserPresentation(content, item.type === 'userMessage');
    const fallback = item.type === 'reasoning' || Object.keys(userPresentation).length ? '' : processDetail ? item.text : text;
    /** 较早缓存的过程详情仍能从原始 JSON 恢复 AGY 的段落和空白。 */
    const original = recordValue(content);
    return {
      ...item,
      ...(presentation ? { type: presentation.type } : {}),
      text: processDetail && item.type === 'reasoning' && original && isAcpAgentKind(original.provider) && typeof original.text === 'string' ? original.text : projectionText(content, fallback, false),
      payload: {
        ...item.payload,
        ...presentation?.payload,
        ...(item.payload.toolResult ? { toolResult: item.payload.toolResult } : {}),
        ...(processDetail ? { detail: content } : { content }),
        ...userPresentation,
        v2ContentTruncated: false,
        v2ContentCompleteHandle: handle,
        v2ContentRedacted: item.payload.v2ContentRedacted === true || redacted,
      },
    };
  });
  if (!matched) throw new Error('完整正文句柄不属于当前会话快照。');
  return { ...snapshot, items };
}

/**
 * 热缓存重新接管时只恢复可复用的展示进度，不恢复已取消请求的瞬时状态。
 * 旧 session-view-cache-v1 没有范围字段时，从 V2 高水位与可见历史序列保守推导；
 * 无法证明时写入 null，让下一次权威水合按尾页安全回退。
 */
export function resumeCachedConversationSnapshot(snapshot: NativeConversationSnapshot): NativeConversationSnapshot {
  if (!snapshot.snapshotV2 || !snapshot.v2Paging) return snapshot;
  const history = normalizeHistoryPaging(snapshot);
  return {
    ...snapshot,
    v2Paging: {
      ...snapshot.v2Paging,
      history: { ...history, loading: false, error: null },
      // 重新接管后，旧请求不会再回写 loading；完整页面和游标继续保留。
      historyByTurn: Object.fromEntries(Object.entries(snapshot.v2Paging.historyByTurn ?? {}).map(([id, page]) => [id, { ...page, loading: false }])),
      processByTurn: Object.fromEntries(Object.entries(snapshot.v2Paging.processByTurn).map(([id, page]) => [id, { ...page, loading: false }])),
    },
  };
}

/**
 * 权威尾页只有在覆盖到缓存最高水位时才能继续沿用缓存深游标。
 * 若高水位倒退、两段范围断开或旧缓存范围不可证明，则由权威尾页重新拥有时间线。
 */
export function reconcileConversationHistoryCache(previous: NativeConversationSnapshot | null, authoritative: NativeConversationSnapshot): ConversationHistoryCacheReconciliation {
  const next = resumeCachedConversationSnapshot(authoritative);
  if (!previous?.snapshotV2 || !previous.v2Paging || !next.snapshotV2 || !next.v2Paging || previous.id !== next.id || previous.snapshotV2.structureGeneration !== next.snapshotV2.structureGeneration)
    return { snapshot: next, preserveCachedHistory: false };

  const cached = normalizeHistoryPaging(previous);
  const fresh = next.v2Paging.history;
  if (!historyRangesJoin(cached, fresh)) return { snapshot: next, preserveCachedHistory: false };

  /** 权威首屏已经移除的非终态 turn 属于旧分段残留，历史缓存不得继续把它当成活动轮次。 */
  const authoritativeTurnIds = new Set(next.turns.map((turn) => turn.id));
  /** 历史 turn 仍可为深分页提供身份映射；只有会驱动运行 UI 的状态必须由最新快照明确声明。 */
  const reusableTurns = previous.turns.filter((turn) => authoritativeTurnIds.has(turn.id) || !['running', 'waiting', 'dispatching'].includes(turn.status));
  return {
    snapshot: {
      ...next,
      // 有界首屏没有重新返回旧页面，并不表示页面被删除；分页正文与进度一起保留，活动首屏由新快照接管。
      items: mergeItemsByProviderIdentity(
        previous.items.filter((item) => item.payload.v2ContentKind === 'model_history' || item.payload.v2ContentKind === 'process_detail'),
        next.items,
      ),
      turns: [...new Map([...reusableTurns, ...next.turns].map((turn) => [turn.id, turn])).values()],
      v2Paging: {
        ...next.v2Paging,
        historyByTurn: { ...previous.v2Paging.historyByTurn, ...next.v2Paging.historyByTurn },
        processByTurn: { ...previous.v2Paging.processByTurn, ...next.v2Paging.processByTurn },
        history: {
          ...fresh,
          nextCursor: cached.nextCursor,
          hasMore: cached.hasMore,
          loadedThroughSequence: maximumKnownSequence(cached.loadedThroughSequence, fresh.loadedThroughSequence),
          oldestLoadedSequence: minimumKnownSequence(cached.oldestLoadedSequence, fresh.oldestLoadedSequence),
        },
      },
    },
    preserveCachedHistory: true,
  };
}

function normalizeHistoryPaging(snapshot: NativeConversationSnapshot): HistoryPagingState {
  const history = snapshot.v2Paging!.history as HistoryPagingState;
  if (validHistoryRange(history.loadedThroughSequence, history.oldestLoadedSequence)) return history;
  const throughSequence = snapshot.snapshotV2?.collections?.modelHistory?.throughSequence;
  const visibleSequences = snapshot.items
    .filter((item) => item.payload.v2ContentKind === 'model_history')
    .map((item) => item.payload.v2Sequence)
    .filter((sequence): sequence is number => validNonNegativeSequence(sequence));
  const inferredOldest = visibleSequences.length > 0 ? Math.min(...visibleSequences) : null;
  const canInfer = validNonNegativeSequence(throughSequence) && ((throughSequence === 0 && inferredOldest === null) || (inferredOldest !== null && inferredOldest <= throughSequence));
  return {
    ...history,
    loadedThroughSequence: canInfer ? throughSequence : null,
    oldestLoadedSequence: canInfer ? inferredOldest : null,
  };
}

function historyRangesJoin(cached: HistoryPagingState, fresh: HistoryPagingState): boolean {
  const cachedThrough = cached.loadedThroughSequence;
  const freshThrough = fresh.loadedThroughSequence;
  if (!validHistoryRange(cachedThrough, cached.oldestLoadedSequence) || !validHistoryRange(freshThrough, fresh.oldestLoadedSequence)) return false;
  if (cachedThrough === null || freshThrough === null || freshThrough < cachedThrough) return false;
  if (cachedThrough === 0) return freshThrough === 0;
  if (cached.oldestLoadedSequence === null || fresh.oldestLoadedSequence === null) return false;
  return fresh.oldestLoadedSequence <= cachedThrough + 1;
}

function validHistoryRange(throughSequence: number | null | undefined, oldestSequence: number | null | undefined): boolean {
  if (!validNonNegativeSequence(throughSequence)) return false;
  if (throughSequence === 0) return oldestSequence === null;
  return validNonNegativeSequence(oldestSequence) && oldestSequence > 0 && oldestSequence <= throughSequence;
}

function validNonNegativeSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function oldestHistorySequence(items: NativeConversationModelHistoryV2Item[]): number | null {
  return items.length > 0 ? Math.min(...items.map((item) => item.sequence)) : null;
}

function maximumKnownSequence(left: number | null | undefined, right: number | null | undefined): number | null {
  const values = [left, right].filter(validNonNegativeSequence);
  return values.length > 0 ? Math.max(...values) : null;
}

function minimumKnownSequence(left: number | null | undefined, right: number | null | undefined): number | null {
  const values = [left, right].filter(validNonNegativeSequence);
  return values.length > 0 ? Math.min(...values) : null;
}

/** 合并过程条目时保留读取方向，重新展开不会改变已读范围。 */
export function mergeConversationProcessV2(snapshot: NativeConversationSnapshot, turnId: string, page: NativeConversationSnapshotV2Page<NativeConversationProcessV2Item>): NativeConversationSnapshot {
  if (
    !snapshot.snapshotV2 ||
    !snapshot.v2Paging ||
    page.schemaVersion !== 2 ||
    page.structureGeneration !== snapshot.snapshotV2.structureGeneration ||
    page.conversationId !== snapshot.id ||
    (page.kind !== 'process' && page.kind !== 'commands')
  )
    throw new Error('会话 V2 过程页与当前快照不匹配。');
  const items = mergeItemsByProviderIdentity(snapshot.items, processItems(page.items, providerTurnIdentityMap(snapshot.turns)));
  return {
    ...snapshot,
    items,
    v2Paging: {
      ...snapshot.v2Paging,
      processByTurn: {
        ...snapshot.v2Paging.processByTurn,
        [turnId]: { ...snapshot.v2Paging.processByTurn?.[turnId], nextCursor: page.nextCursor, hasMore: page.hasMore, loading: false, loaded: true, error: null },
      },
    },
  };
}

/** 轮次正文与过程共享方向状态，并继续按 Provider 身份去重。 */
export function mergeConversationTurnHistoryV2(snapshot: NativeConversationSnapshot, turnId: string, page: NativeConversationSnapshotV2Page<NativeConversationModelHistoryV2Item>): NativeConversationSnapshot {
  if (!snapshot.snapshotV2 || !snapshot.v2Paging || page.schemaVersion !== 2 || page.structureGeneration !== snapshot.snapshotV2.structureGeneration || page.conversationId !== snapshot.id || page.kind !== 'model_history') {
    throw new Error('会话 V2 轮次正文页与当前快照不匹配。');
  }
  const items = mergeItemsByProviderIdentity(snapshot.items, historyItems(page.items, providerTurnIdentityMap(snapshot.turns)));
  return {
    ...snapshot,
    items,
    v2Paging: {
      ...snapshot.v2Paging,
      historyByTurn: {
        ...snapshot.v2Paging.historyByTurn,
        [turnId]: { ...snapshot.v2Paging.historyByTurn?.[turnId], nextCursor: page.nextCursor, hasMore: page.hasMore, loading: false, loaded: true, error: null },
      },
    },
  };
}

/**
 * V2 正文、过程和实时投影可以用不同本地行 id 描述同一个 Provider item。
 * Provider 身份是跨分页稳定主键；过程详情比模型历史预览完整，冲突时保持过程详情。
 */
function mergeItemsByProviderIdentity(current: readonly NativeItemSnapshot[], incoming: readonly NativeItemSnapshot[]): NativeItemSnapshot[] {
  return reconcileTranscriptItems(current, incoming).items;
}

export function updateConversationV2Paging(snapshot: NativeConversationSnapshot, update: (paging: NonNullable<NativeConversationSnapshot['v2Paging']>) => NonNullable<NativeConversationSnapshot['v2Paging']>): NativeConversationSnapshot {
  if (!snapshot.v2Paging) return snapshot;
  return { ...snapshot, v2Paging: update(snapshot.v2Paging) };
}

function assertSnapshotV2Identity(snapshot: NativeConversationSnapshotV2, history: NativeConversationSnapshotV2Page<NativeConversationModelHistoryV2Item>, choice: NativeConversationChoice): void {
  if (
    snapshot.schemaVersion !== 2 ||
    snapshot.structureGeneration !== conversationSnapshotV2StructureGeneration ||
    snapshot.conversationSchemaGeneration !== '2026-08-16-unified-conversation-segments' ||
    history.schemaVersion !== 2 ||
    history.structureGeneration !== snapshot.structureGeneration ||
    history.kind !== 'model_history' ||
    history.conversationId !== snapshot.conversation.id ||
    history.throughEventSeq !== snapshot.throughEventSeq ||
    choice.id !== snapshot.conversation.id ||
    choice.projectId !== snapshot.conversation.projectId ||
    !Number.isSafeInteger(snapshot.throughEventSeq) ||
    snapshot.throughEventSeq < 0 ||
    (snapshot.eventStreamGeneration !== null && snapshot.eventStreamGeneration !== syncStreamProtocolGeneration)
  ) {
    throw new Error('Snapshot V2 首屏身份、结构代次或事件水位不一致。');
  }
}

function snapshotTurns(snapshot: NativeConversationSnapshotV2): NativeTurnSnapshot[] {
  const turns = [...snapshot.recentClosedTurns, ...(snapshot.activeTurn ? [snapshot.activeTurn] : [])];
  return [...new Map(turns.map((turn) => [turn.id, turn])).values()]
    .map((turn) => ({
      id: turn.id,
      providerTurnId: turn.providerTurnId,
      submissionId: turn.submissionId,
      status: turn.status,
      ...(turn.openingUserMessage?.routeSwitch ? { routeSwitch: turn.openingUserMessage.routeSwitch } : {}),
      error: turn.error ?? null,
      plan: turn.plan,
      startedAt: turn.startedAt,
      completedAt: turn.completedAt,
      createdAt: turn.createdAt,
      updatedAt: turn.updatedAt,
    }))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
}

function modelHistoryWithTurnAnchors(snapshot: NativeConversationSnapshotV2, items: NativeConversationModelHistoryV2Item[]): NativeConversationModelHistoryV2Item[] {
  const byId = new Map<string, NativeConversationModelHistoryV2Item>();
  for (const turn of [...snapshot.recentClosedTurns, ...(snapshot.activeTurn ? [snapshot.activeTurn] : [])]) {
    if (turn.openingUserMessage) byId.set(turn.openingUserMessage.id, turn.openingUserMessage);
    if (turn.completionOutput) byId.set(turn.completionOutput.id, turn.completionOutput);
  }
  for (const item of items) byId.set(item.id, item);
  return [...byId.values()].sort((left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id));
}

function historyItems(items: NativeConversationModelHistoryV2Item[], providerTurnByLocalId: ReadonlyMap<string, string>): NativeItemSnapshot[] {
  return items.flatMap((item) => {
    const content = parseProjection(item.content.preview, item.content.truncated);
    const contentRecord = recordValue(content);
    // 工具调用正文可能超过 Snapshot V2 的 2,048 字符预览上限；此时 JSON 不完整，
    // 不能只依赖 content.type 分类。toolPairId 是稳定结构身份，前缀检查为缺失配对身份的旧数据兜底。
    const isToolCall = item.role === 'tool' || Boolean(item.toolPairId) || contentRecord?.type === 'tool_call' || startsWithToolCallProjection(item.content.preview);
    if (isToolCall) return [];
    // Snapshot V2 为控制首屏体积会把结构化模型正文投影为纯文本，reasoningSummary
    // 是跨分页、冷启动仍稳定的语义身份；provenance 只用于兼容旧服务端返回。
    const reasoning = item.reasoningSummary || typeof contentRecord?.provenance === 'string';
    /** 附件、评论和任务布局通过结构化字段展示，空正文不回退为 JSON。 */
    const historicalUserPayload = historicalUserPresentation(content, item.role === 'user');
    const text = projectionText(content, reasoning || Object.keys(historicalUserPayload).length ? '' : item.content.preview, item.content.truncated);
    const expertStatus = item.expertExecutionId && typeof contentRecord?.expertStatus === 'string' ? contentRecord.expertStatus : null;
    const persistedPlan = item.phase === 'plan';
    // 旧 Pi/DeepSeek 历史没有 phase；没有 reasoning/plan 证据的 assistant 内容是用户正文，
    // 不能因为缺少新版元数据就折叠进“处理过程”。
    const missingPhase = item.phase === null || item.phase === undefined || item.phase === '';
    const phase = reasoning ? 'prework' : item.role === 'assistant' && classifyAssistantMessage({ ...item.assistantMessage }, missingPhase && !persistedPlan ? 'final_answer' : item.phase) === 'final' ? 'final_answer' : 'prework';
    return [
      {
        id: item.transcript.placement.entryId,
        turnId: providerTurnByLocalId.get(item.turnId) ?? item.turnId,
        providerItemId: item.providerItemId,
        type: item.role === 'user' ? 'userMessage' : persistedPlan ? 'plan' : reasoning ? 'reasoning' : 'agentMessage',
        status: expertStatus === 'failed' || expertStatus === 'interrupted' || expertStatus === 'cancelled' ? 'failed' : 'completed',
        phase,
        protocolFamily: item.protocolFamily ?? null,
        stageId: item.stageId ?? null,
        text,
        payload: {
          content,
          protocolFamily: item.protocolFamily ?? null,
          stageId: item.stageId ?? null,
          ...(persistedPlan ? { formalPlan: item.formalPlan } : {}),
          ...historicalUserPayload,
          ...(item.submissionId ? { submissionId: item.submissionId } : {}),
          ...(item.clientUserMessageId
            ? {
                clientId: item.clientUserMessageId,
                clientUserMessageId: item.clientUserMessageId,
              }
            : {}),
          ...(item.phase ? { phase: item.phase } : {}),
          ...item.assistantMessage,
          ...(item.questionResponse ? { questionResponse: item.questionResponse } : {}),
          ...(item.questionAnswer ? { questionAnswer: item.questionAnswer } : {}),
          ...(item.routeSwitch ? { routeSwitch: item.routeSwitch } : {}),
          ...providerPresentation(contentRecord),
          ...(item.actor ? { actor: item.actor } : {}),
          ...(item.actorKind ? { actorKind: item.actorKind } : {}),
          ...(item.actorId ? { actorId: item.actorId } : {}),
          ...(item.expertExecutionId ? { expertExecutionId: item.expertExecutionId } : {}),
          ...(expertStatus ? { expertStatus } : {}),
          v2ContentKind: 'model_history',
          v2Sequence: item.sequence,
          v2ContentHandle: item.content.contentHandle,
          v2ContentTruncated: item.content.truncated,
          v2ContentBytes: item.content.byteLength,
          v2ContentRedacted: item.content.redacted,
        },
        resources: [],
        startedAt: item.confirmedAt,
        completedAt: item.confirmedAt,
        updatedAt: item.confirmedAt,
        messageCreatedAt: item.messageCreatedAt,
        transcript: item.transcript,
      },
    ];
  });
}

function providerPresentation(content: Record<string, unknown> | null): Record<string, unknown> {
  if (!content) return {};
  return {
    ...(typeof content.agentKind === 'string' ? { agentKind: content.agentKind } : {}),
    ...(typeof content.modelSourceId === 'string' ? { modelSourceId: content.modelSourceId } : {}),
    ...(typeof content.modelSourceName === 'string' ? { modelSourceName: content.modelSourceName } : {}),
    ...(typeof content.modelId === 'string' ? { modelId: content.modelId } : {}),
  };
}

function historicalUserPresentation(content: unknown, userMessage: boolean): Record<string, unknown> {
  const contentRecord = userMessage ? recordValue(content) : null;
  if (!contentRecord) return {};
  return {
    ...(typeof contentRecord.displayText === 'string' && contentRecord.displayText.trim() ? { displayText: contentRecord.displayText } : {}),
    ...(Array.isArray(contentRecord.attachments) ? { attachments: contentRecord.attachments } : {}),
    ...(recordValue(contentRecord.taskPushLayout) ? { taskPushLayout: contentRecord.taskPushLayout } : {}),
    ...(recordValue(contentRecord.conversationContext) ? { conversationContext: contentRecord.conversationContext } : {}),
    // 网页评论与回答评论一样属于消息正文，首屏、分页和全文补载都必须保留。
    ...(Array.isArray(contentRecord.browserComments) ? { browserComments: contentRecord.browserComments } : {}),
    ...(contentRecord.composerDraft === '' ? { composerDraft: '' } : {}),
  };
}

function processItems(items: NativeConversationProcessV2Item[], providerTurnByLocalId: ReadonlyMap<string, string>): NativeItemSnapshot[] {
  return items.map((item) => {
    const detail = parseProjection(item.detail.preview, item.detail.truncated);
    // 分页元数据独立于正文预览，长命令或结果截断时仍保留活动类型和目标。
    const presentation = conversationProcessPresentation(
      item.kind,
      item.kind === 'warning' && item.presentation ? item.presentation : { ...item.presentation, ...recordValue(detail), ...(item.sourceEventId?.startsWith('pi:') ? { provider: 'pi' } : {}) },
      item.completedAt ?? item.startedAt,
    );
    const type = presentation.type;
    const text = item.reasoningText?.text ?? processProjectionText(item, detail);
    return {
      id: item.transcript.placement.entryId,
      turnId: providerTurnByLocalId.get(item.turnId) ?? item.turnId,
      providerItemId: item.providerItemId ?? (item.reasoningText ? item.id : null),
      type,
      status: item.status,
      phase: 'prework',
      protocolFamily: item.protocolFamily ?? null,
      stageId: item.stageId ?? null,
      text,
      payload: {
        ...presentation.payload,
        ...(item.kind === 'command' && presentation.payload.command === undefined ? { command: text } : {}),
        protocolFamily: item.protocolFamily ?? null,
        stageId: item.stageId ?? null,
        // 旧 Pi 记录同样保留思考正文；稳定来源身份不受预览截断影响，也不会把 Codex 状态摘要改成持久正文。
        ...(item.kind === 'reasoning' && (item.reasoningText || /^(?:antigravity|grok):reasoning:/u.test(item.sourceEventId ?? '') || item.sourceEventId?.startsWith('pi:block:') || item.protocolFamily === 'anthropic_messages')
          ? { reasoningPresentation: 'process_text' }
          : {}),
        ...(item.reasoningText ? { provider: item.sourceEventId?.startsWith('grok:') ? 'grok' : 'antigravity', reasoningTextSource: item.reasoningText.source } : {}),
        processKind: item.kind,
        title: item.title,
        toolResult: item.toolResult ?? presentation.payload.toolResult,
        v2ContentKind: 'process_detail',
        v2Sequence: item.sequence,
        v2ContentHandle: item.reasoningText ? null : item.detail.contentHandle,
        v2ContentTruncated: !item.reasoningText && item.detail.truncated,
        v2ContentBytes: item.detail.byteLength,
        v2ContentRedacted: item.detail.redacted,
      },
      resources: [],
      startedAt: item.startedAt,
      completedAt: item.completedAt,
      updatedAt: item.completedAt ?? item.startedAt,
      transcript: item.transcript,
    };
  });
}

/**
 * Snapshot V2 的存储分页使用 Zeus 本地轮次 ID；会话 reducer 和实时事件使用
 * Provider 轮次 ID。进入 Renderer 时统一身份，避免同一轮的正文、过程、计划和
 * 已回答询问被拆成互不相认的两组。
 */
function providerTurnIdentityMap(turns: readonly NativeTurnSnapshot[]): ReadonlyMap<string, string> {
  return new Map(turns.map((turn) => [turn.id, turn.providerTurnId ?? turn.id]));
}

function startsWithToolCallProjection(preview: string): boolean {
  return /^\s*\{\s*"type"\s*:\s*"tool_call"(?:\s*[,}])/u.test(preview);
}

/** 思考只投影实际内容；其他过程仍可用标题说明操作，运行进度由独立状态行表达。 */
function processProjectionText(item: NativeConversationProcessV2Item, detail: unknown): string {
  // 同时覆盖完整详情和截断预览，避免任一读取路径把标题作为摘要。
  const fallback = item.kind === 'reasoning' ? '' : item.title;
  // 可解析详情优先保留真实文字；截断的结构化内容继续按已有字段提取。
  const projected = projectionText(detail, fallback, item.detail.truncated);
  if (!item.detail.truncated || typeof detail !== 'string') return projected;
  const preferredFields = item.kind === 'command' ? ['command'] : item.kind === 'tool' ? ['name', 'toolName', 'query'] : item.kind === 'reasoning' ? ['thinking', 'text', 'summary'] : ['message', 'text', 'summary'];
  for (const field of preferredFields) {
    const value = leadingJsonString(detail, field);
    if (value?.trim()) return value.trim();
  }
  return fallback;
}

/** 截断预览仅为非空文字补省略号，空白内容仍交由调用方决定是否展示。 */
function parseProjection(preview: string, truncated: boolean): unknown {
  if (!truncated) {
    try {
      return JSON.parse(preview) as unknown;
    } catch {
      return preview;
    }
  }
  const text = leadingJsonText(preview);
  return text === null ? preview : { text: text.trim() ? `${text}…` : '', truncated: true };
}

function leadingJsonText(preview: string): string | null {
  return leadingJsonString(preview, 'text');
}

function leadingJsonString(preview: string, field: string): string | null {
  const match = new RegExp(`"${field}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)`, 'u').exec(preview);
  // 空正文也是有效投影，不能把仅含附件或评论的消息回退成截断 JSON。
  if (match?.[1] === undefined) return null;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return match[1].replaceAll('\\n', '\n').replaceAll('\\"', '"');
  }
}

/** 有实际文字才标记截断；空回退值不生成单独的省略号占位。 */
function projectionText(value: unknown, fallback: string, truncated: boolean): string {
  const fragments = textFragments(value);
  const text = fragments.join('\n\n').trim();
  if (text) return truncated && !text.endsWith('…') ? `${text}…` : text;
  // 显式空正文由结构化卡片承载，全文到达前也不泄露 JSON 包装层。
  if (typeof recordValue(value)?.text === 'string') return '';
  return truncated && fallback.trim() ? `${fallback.trim()}…` : fallback;
}

function textFragments(value: unknown, depth = 0): string[] {
  if (depth > 5 || value === null || value === undefined) return [];
  if (typeof value === 'string') return value.trim() ? [value] : [];
  if (Array.isArray(value)) return value.flatMap((entry) => textFragments(entry, depth + 1));
  const record = recordValue(value);
  if (!record) return [];
  return ['text', 'thinking', 'content', 'summary', 'value', 'block'].flatMap((key) => textFragments(record[key], depth + 1));
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

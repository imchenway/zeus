import { assistantMessageMetadata } from '@zeus/shared';
import { readCodexTurnItems, type CodexThreadSnapshot, type CodexTurnSnapshot } from '@zeus/ai-runtime';
import type { ConversationResource } from '@zeus/shared';
import {
  isProviderBlockingTurnFailure,
  providerFacet,
  type ConversationTurnStatus,
  projectConversationTurnFailure,
  resolveSnapshotProviderItemId,
  type ZeusConversationItemRecord,
  type ZeusConversationSubmissionRecord,
  type ZeusConversationTurnRecord,
  type ZeusConversationWithMessagesRecord,
} from '@zeus/storage';
import type { CreateCodexNativeConversationCoordinatorOptions, NativeConversationRunState, NativeTurnResult, NativeTurnResultWaiter } from './codexNativeConversationContracts.js';
import {
  classifySnapshotTurn,
  completedItemProjection,
  commandTerminationProjection,
  coordinatorError,
  findSnapshotTurn,
  isRecord,
  itemText,
  itemTypeFromValue,
  parseJsonRecord,
  phaseFromItem,
  providerTimestamp,
  providerTurnFailure,
  providerTurnFailureRecord,
  providerTurnUserClientId,
  requireString,
  snapshotConfirmsIdleProviderThread,
  snapshotConfirmsSafeResumeBoundary,
  submissionDeliveryConfirmedForTurn,
} from './codexNativeConversationPolicy.js';
import { appendProviderSyncAudit, type ProviderSyncAuditOutcome } from './providerSyncAudit.js';
import { compactLargeToolPayload, LARGE_TOOL_PAYLOAD_COMPACT_BYTES } from './conversationStorageCompaction.js';
import { sanitizeConversationItemPayload } from './conversationResources.js';
import { shouldPreserveProviderStopTerminalTurn } from './codexProviderStopRecoveryApplication.js';
import { inspectCodexRolloutRequestUserInputEvidence } from './codexRolloutRequestUserInput.js';
import { CodexRolloutInstructionReader } from './codexRolloutInstructions.js';
import { interruptedQueueSubmissions } from './codexNativeRunStateProjection.js';
import { threadPath } from './codexThreadMetadataProjection.js';
import type { NativeUserMessageProjection } from './codexNativeUserMessageProjection.js';
import type { TurnProcessProjector } from './turnProcessProjector.js';

const compatibilitySnapshotItemIdPattern = /^item-\d+$/u;
const providerHistoryReconcilePageLimit = 20;
const providerHistoryReconcileTurnLimit = 2_000;

function isCompatibilitySnapshotItem(item: Pick<ZeusConversationItemRecord, 'providerItemId' | 'nativeItemId'>): boolean {
  return compatibilitySnapshotItemIdPattern.test(item.nativeItemId ?? item.providerItemId);
}

function compatibilitySnapshotItemIdentity(item: Pick<ZeusConversationItemRecord, 'providerThreadId' | 'providerTurnId' | 'itemType' | 'status' | 'phase' | 'textContent'>): string {
  return JSON.stringify([item.providerThreadId, item.providerTurnId, item.itemType, item.status, item.phase]);
}

function preserveCompactedToolProjection(
  existing: Pick<ZeusConversationItemRecord, 'payloadJson' | 'textContent'> | undefined,
  projection: { payload: Record<string, unknown>; textContent: string },
  itemTerminal: boolean,
): { payload: Record<string, unknown>; textContent: string } {
  if (!existing || !itemTerminal) return projection;
  const existingPayload = parseJsonRecord(existing.payloadJson);
  const ref = existingPayload.toolResult;
  if (!isRecord(ref) || ref.projectionTruncated !== true || typeof ref.handle !== 'string' || typeof ref.sha256 !== 'string' || typeof ref.byteLength !== 'number') {
    return projection;
  }
  const archivedCommand = existingPayload.archivedCommandOutputFormat === 'text' || existingPayload.archivedCommandOutputFormat === 'provider_item';
  let payload = projection.payload;
  if (archivedCommand && 'aggregatedOutput' in payload) {
    payload = { ...payload };
    delete payload.aggregatedOutput;
  }
  payload = compactLargeToolPayload(payload, { handle: ref.handle, sha256: ref.sha256, byteLength: ref.byteLength });
  const textContent = archivedCommand && existing.textContent === '' ? '' : Buffer.byteLength(projection.textContent, 'utf8') > LARGE_TOOL_PAYLOAD_COMPACT_BYTES ? projection.textContent.slice(0, 1_024) : projection.textContent;
  return { payload, textContent };
}

function isInteractionAuthorityMissingTurn(turn: ZeusConversationTurnRecord | undefined): boolean {
  return Boolean(turn && parseJsonRecord(turn.errorJson ?? '{}').code === 'ZEUS_PROVIDER_INTERACTION_AUTHORITY_MISSING');
}

function claimCompatibilitySnapshotSourceItems(
  target: Pick<ZeusConversationItemRecord, 'providerThreadId' | 'providerTurnId' | 'itemType' | 'status' | 'phase' | 'textContent'>,
  candidates: readonly ZeusConversationItemRecord[],
  claimedItemIds: Set<string>,
): ZeusConversationItemRecord[] {
  const scoped = candidates.filter((candidate) => !isCompatibilitySnapshotItem(candidate) && !claimedItemIds.has(candidate.id) && compatibilitySnapshotItemIdentity(candidate) === compatibilitySnapshotItemIdentity(target));
  const maximumSegmentCount = target.itemType === 'reasoning' ? scoped.length : Math.min(scoped.length, 1);
  for (let start = 0; start < scoped.length; start += 1) {
    const matched: ZeusConversationItemRecord[] = [];
    let combinedText = '';
    for (let index = start; index < scoped.length && matched.length < maximumSegmentCount; index += 1) {
      const candidate = scoped[index]!;
      matched.push(candidate);
      combinedText = combinedText ? `${combinedText}\n\n${candidate.textContent}` : candidate.textContent;
      if (combinedText === target.textContent) return matched;
      if (!target.textContent.startsWith(combinedText)) break;
    }
  }
  return [];
}

/** 抑制 Provider 恢复旧 JSONL 时生成、且有真实身份条目可对应的 `item-N` 兼容别名。 */
export function filterCompatibilitySnapshotItemAliases(items: readonly ZeusConversationItemRecord[]): {
  items: ZeusConversationItemRecord[];
  suppressedProviderItemIds: Set<string>;
} {
  const claimedItemIds = new Set<string>();
  const suppressedProviderItemIds = new Set<string>();
  const projectedItems = items.filter((item) => {
    if (!isCompatibilitySnapshotItem(item)) return true;
    const sourceItems = claimCompatibilitySnapshotSourceItems(item, items, claimedItemIds);
    if (sourceItems.length === 0) return true;
    for (const sourceItem of sourceItems) claimedItemIds.add(sourceItem.id);
    suppressedProviderItemIds.add(item.providerItemId);
    return false;
  });
  return { items: projectedItems, suppressedProviderItemIds };
}

export interface CodexProviderHistoryProjectionDependencies {
  options: CreateCodexNativeConversationCoordinatorOptions;
  failedTurnResults: Map<string, Error & { code: string }>;
  processProjector: TurnProcessProjector;
  runStates: Map<string, NativeConversationRunState>;
  turnResultWaiters: Map<string, NativeTurnResultWaiter[]>;
  now(): string;

  hasExactProviderUserMessage(conversation: ZeusConversationWithMessagesRecord, submission: ZeusConversationSubmissionRecord, providerTurnId: string): boolean;

  isSteeringSubmission(submission: ZeusConversationSubmissionRecord): boolean;

  /** 只保护当前宿主持有且尚未写出用户消息的派发。 */
  isPreparingDispatch(conversationId: string, submissionId?: string): boolean;

  markConversationRecoveryRequired(conversationId: string, error: unknown): boolean;

  markSubmissionRecoveryRequired(submission: ZeusConversationSubmissionRecord, error: unknown): void;
  failUnsentSubmissionsBeforeProviderDispatch(conversationId: string): void;

  persistProviderUserMessage(
    conversation: ZeusConversationWithMessagesRecord,
    itemPayload: Record<string, unknown>,
    projection: NativeUserMessageProjection,
    providerTurnId: string,
    providerThreadId: string,
    providerItemId: string,
    createdAt: string,
  ): string | null;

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

  rejectTurnResultWaiters(key: string, error: Error): void;

  resolveTurnResult(result: NativeTurnResult): void;

  submissionPresentation(conversationId: string, turn: ZeusConversationTurnRecord, itemPayload: Record<string, unknown>): Record<string, unknown>;

  syncItemResources(conversation: ZeusConversationWithMessagesRecord, turn: ZeusConversationTurnRecord, item: ZeusConversationItemRecord, payload: Record<string, unknown>, text: string, timestamp: string): ConversationResource[];

  upsertRecoveredTurn(
    existing: ZeusConversationTurnRecord | undefined,
    input: {
      conversationId: string;
      providerThreadId: string;
      providerTurnId: string;
      clientSubmissionId: string | null;
      status: ConversationTurnStatus;
      timestamp: string;
    },
  ): ZeusConversationTurnRecord;
}

export function createCodexProviderHistoryProjection(dependencies: CodexProviderHistoryProjectionDependencies) {
  const {
    failedTurnResults,
    hasExactProviderUserMessage,
    isSteeringSubmission,
    markConversationRecoveryRequired,
    markSubmissionRecoveryRequired,
    now,
    options,
    failUnsentSubmissionsBeforeProviderDispatch,
    persistProviderUserMessage,
    projectProviderUserMessage,
    processProjector,
    reconcileTerminalTurnSubmissions,
    rejectTurnResultWaiters,
    resolveTurnResult,
    runStates,
    submissionPresentation,
    syncItemResources,
    turnResultWaiters,
    upsertRecoveredTurn,
  } = dependencies;
  const inspectedRolloutTurnStates = new Set<string>();
  /** 规则更新与普通消息共用持久条目，仅补充原生展示接口尚未提供的来源。 */
  const instructionReader = new CodexRolloutInstructionReader();

  /** 实时边界与历史读取共用规则更新投影，稳定原生身份避免重开后重复。 */
  async function reconcileRolloutInstructions(conversation: ZeusConversationWithMessagesRecord): Promise<void> {
    if (!conversation.providerThreadId) return;
    /** 本次只读取该会话已经绑定的原生线程。 */
    const providerThreadId = conversation.providerThreadId;
    // 线程尚未绑定运行分段时等待下个边界，不能只写实时条目而漏掉持久过程。
    if (!options.execution.segmentByNativeSession(providerThreadId, conversation.id)) return;
    /** 只有实际新增或改变条目时才保存数据库。 */
    let changed = false;
    await instructionReader.read({
      rolloutPath: conversation.nativeSessionPath,
      providerThreadId,
      project(record) {
        /** 元数据中的原始轮次必须已归属当前产品会话。 */
        const turn = options.turns.getByProvider(providerThreadId, record.turnId);
        if (!turn || turn.conversationId !== conversation.id) return false;
        /** 沿用既有原生条目身份和重内容存储，正文不重新加入模型输入历史。 */
        const existing = options.providerItems.getByProvider(providerThreadId, record.id);
        if (existing?.itemType === 'contextUpdate' && existing.textContent === record.text) return true;
        /** 原始发生时间决定过程位置，回放时间不能把旧规则移动到最新回复之后。 */
        const occurredAt = record.occurredAt ?? turn.startedAt ?? turn.createdAt;
        /** 规则输入独立分类，保留完整正文及替换说明。 */
        const item = options.providerItems.upsertCompleted({
          conversationId: conversation.id,
          turnId: turn.id,
          providerThreadId,
          providerTurnId: record.turnId,
          providerItemId: record.id,
          itemType: 'contextUpdate',
          phase: 'prework',
          payload: { type: 'contextUpdate', source: 'agents_md', contentKind: 'agents_md.instructions', title: 'AGENTS.md', text: record.text },
          textContent: record.text,
          startedAt: occurredAt,
          completedAt: occurredAt,
          updatedAt: occurredAt,
        });
        projectSnapshotItemContent(conversation, turn, item, { payload: parseJsonRecord(item.payloadJson), textContent: item.textContent }, occurredAt);
        changed = true;
        options.broadcast('conversation.item.updated', {
          conversationId: conversation.id,
          providerThreadId,
          providerTurnId: record.turnId,
          providerItemId: item.providerItemId,
          itemType: item.itemType,
          itemPayload: parseJsonRecord(item.payloadJson),
          textContent: item.textContent,
          status: item.status,
          phase: item.phase,
          itemResources: [],
        });
        return true;
      },
    });
    if (changed) await options.db.save();
  }

  async function reconcileRecoveredRequestUserInput(
    conversation: ZeusConversationWithMessagesRecord,
    providerThreadId: string,
    providerTurns: readonly CodexTurnSnapshot[],
    localTurns: ReadonlyMap<string, ZeusConversationTurnRecord>,
  ): Promise<void> {
    const managerState = options.manager.getState();
    const generationId = options.manager.generationForThread(providerThreadId) ?? (managerState.type === 'ready' ? managerState.generationId : null);
    if (!generationId) return;
    const candidates = providerTurns.filter((turn) => !inspectedRolloutTurnStates.has(`${generationId}:${turn.id}:${classifySnapshotTurn(turn)}`));
    if (candidates.length === 0) return;
    const inspection = await inspectCodexRolloutRequestUserInputEvidence({
      rolloutPath: conversation.nativeSessionPath,
      providerThreadId,
      providerTurnIds: candidates.map((turn) => turn.id),
    });
    if (inspection.status !== 'found') return;
    for (const turn of candidates) inspectedRolloutTurnStates.add(`${generationId}:${turn.id}:${classifySnapshotTurn(turn)}`);
    const providerTurnsById = new Map(candidates.map((turn) => [turn.id, turn]));
    const segment = options.execution.segmentByNativeSession(providerThreadId, conversation.id);
    if (!segment || segment.state === 'sealed' || segment.state === 'abandoned') return;
    for (const evidence of inspection.requests) {
      const localTurn = localTurns.get(evidence.providerTurnId);
      const providerTurn = providerTurnsById.get(evidence.providerTurnId);
      if (!localTurn || !providerTurn) continue;
      const classification = classifySnapshotTurn(providerTurn);
      processProjector.projectRecoveredRequestUserInput({
        conversationId: conversation.id,
        turnId: localTurn.id,
        segment,
        evidence,
        providerThreadId,
        turnTerminal: classification !== 'active',
        turnCompletedAt: localTurn.completedAt,
        observedAt: now(),
      });
    }
  }

  async function ensureProviderSyncCheckpoint(conversation: ZeusConversationWithMessagesRecord, input: { priority?: 'control' } = {}) {
    const providerThreadId = requireString(conversation.providerThreadId, 'provider thread id');
    const existing = options.syncCheckpoints.getByConversation(conversation.id);
    if (existing) {
      if (existing.providerThreadId === providerThreadId) return existing;
      const currentSegment = options.execution.segmentByNativeSession(providerThreadId, conversation.id);
      if (currentSegment?.state !== 'current') throw coordinatorError('ZEUS_NATIVE_SYNC_CHECKPOINT_CONFLICT', 'Provider sync checkpoint belongs to another thread.');
      const latest = await options.manager.listThreadTurns({ threadId: providerThreadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded', ...input });
      return options.syncCheckpoints.rebind({
        conversationId: conversation.id,
        providerThreadId,
        baselineTurnId: latest.data[0]?.id ?? null,
        timestamp: now(),
      });
    }
    const latest = await options.manager.listThreadTurns({ threadId: providerThreadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded', ...input });
    return options.syncCheckpoints.initialize({
      conversationId: conversation.id,
      providerThreadId,
      baselineTurnId: latest.data[0]?.id ?? null,
      timestamp: now(),
    });
  }

  /** 在既有分页预算内同步新增轮次，并补齐已确认轮次的正文缺口。 */
  async function reconcileProviderTurnsSinceCheckpoint(conversation: ZeusConversationWithMessagesRecord, input: { priority?: 'control' } = {}): Promise<void> {
    const providerThreadId = requireString(conversation.providerThreadId, 'provider thread id');
    const checkpoint = await ensureProviderSyncCheckpoint(conversation, input);
    const checkpointBoundaryTurnId = checkpoint.lastSyncedTurnId ?? checkpoint.baselineTurnId;
    /** 旧同步已推进水位但漏写正文时，按原生轮次身份重新读取全文，不把有界预览当正文。 */
    const repairTurnIds = new Set(options.providerItems.listTurnsMissingMessageHistory(conversation.id, providerThreadId));
    /** 尚未在 Provider 分页中找到的历史缺口；同样受既有页数和轮次预算约束。 */
    const remainingRepairTurnIds = new Set(repairTurnIds);
    const turnsDescending: CodexTurnSnapshot[] = [];
    const seenTurnIds = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    let pageCount = 0;
    let checkpointIndex = -1;
    do {
      const page = await options.manager.listThreadTurns({
        threadId: providerThreadId,
        ...(cursor ? { cursor } : {}),
        limit: 100,
        sortDirection: 'desc',
        itemsView: 'notLoaded',
        ...input,
      });
      pageCount += 1;
      for (const turn of page.data) {
        if (seenTurnIds.has(turn.id)) continue;
        seenTurnIds.add(turn.id);
        turnsDescending.push(turn);
        remainingRepairTurnIds.delete(turn.id);
      }
      if (checkpointBoundaryTurnId) checkpointIndex = turnsDescending.findIndex((turn) => turn.id === checkpointBoundaryTurnId);
      cursor = page.nextCursor;
      if (cursor) {
        if (seenCursors.has(cursor)) throw coordinatorError('ZEUS_NATIVE_SYNC_CURSOR_INVALID', 'Provider turn pagination repeated one cursor.');
        seenCursors.add(cursor);
      }
      if (cursor && (checkpointIndex < 0 || remainingRepairTurnIds.size > 0) && (pageCount >= providerHistoryReconcilePageLimit || turnsDescending.length >= providerHistoryReconcileTurnLimit)) {
        recordProviderSyncAudit({
          conversationId: conversation.id,
          providerThreadId,
          baselineTurnId: checkpoint.baselineTurnId,
          previousWaterlineTurnId: checkpoint.lastSyncedTurnId,
          nextWaterlineTurnId: checkpoint.lastSyncedTurnId,
          inspectedPageCount: pageCount,
          inspectedTurnCount: turnsDescending.length,
          outcome: 'history_gap_budget_exceeded',
        });
        options.execution.persistWarning({
          conversationId: conversation.id,
          warningKind: 'provider_history_gap',
          payload: {
            provider: 'codex',
            providerThreadId,
            generationId: options.manager.generationForThread(providerThreadId) ?? null,
            baselineTurnId: checkpoint.baselineTurnId,
            lastSyncedTurnId: checkpoint.lastSyncedTurnId,
            inspectedTurnCount: turnsDescending.length,
            inspectedPageCount: pageCount,
            pageLimit: providerHistoryReconcilePageLimit,
            turnLimit: providerHistoryReconcileTurnLimit,
            reason: 'reconciliation_budget_exceeded',
          },
          occurredAt: now(),
        });
        throw coordinatorError('ZEUS_NATIVE_SYNC_CHECKPOINT_BUDGET_EXCEEDED', 'Provider history reconciliation exceeded its bounded page budget; historical boundaries will not be guessed.');
      }
    } while (cursor && (!checkpointBoundaryTurnId || checkpointIndex < 0 || remainingRepairTurnIds.size > 0));

    if (checkpointBoundaryTurnId && checkpointIndex < 0) {
      const occurredAt = now();
      recordProviderSyncAudit({
        conversationId: conversation.id,
        providerThreadId,
        baselineTurnId: checkpoint.baselineTurnId,
        previousWaterlineTurnId: checkpoint.lastSyncedTurnId,
        nextWaterlineTurnId: checkpoint.lastSyncedTurnId,
        inspectedPageCount: pageCount,
        inspectedTurnCount: turnsDescending.length,
        outcome: 'history_gap_boundary_missing',
        observedAt: occurredAt,
      });
      options.execution.persistWarning({
        conversationId: conversation.id,
        warningKind: 'provider_history_gap',
        payload: {
          provider: 'codex',
          providerThreadId,
          generationId: options.manager.generationForThread(providerThreadId) ?? null,
          baselineTurnId: checkpoint.baselineTurnId,
          lastSyncedTurnId: checkpoint.lastSyncedTurnId,
          inspectedTurnCount: turnsDescending.length,
          inspectedPageCount: pageCount,
          reason: 'last_synchronized_turn_missing',
        },
        occurredAt,
      });
      throw coordinatorError('ZEUS_NATIVE_SYNC_CHECKPOINT_MISSING', 'Provider history no longer contains the last synchronized turn; historical boundaries will not be guessed.');
    }

    if (remainingRepairTurnIds.size > 0) {
      throw coordinatorError('ZEUS_NATIVE_HISTORY_CONTENT_UNAVAILABLE', '原生会话中找不到待补齐的历史轮次，无法恢复完整正文；已保留现有记录。');
    }

    const eligibleDescending = turnsDescending.filter((turn, index) => !checkpointBoundaryTurnId || index <= checkpointIndex || repairTurnIds.has(turn.id) || classifySnapshotTurn(turn) === 'active');
    const localTurns = new Map(
      options.turns
        .listByConversation(conversation.id)
        .filter((turn) => turn.providerTurnId)
        .map((turn) => [turn.providerTurnId as string, turn]),
    );
    for (const providerTurn of [...eligibleDescending].reverse()) {
      const existingTurn = localTurns.get(providerTurn.id);
      // 终态基线只定义历史边界；仍在执行的基线必须投影，否则首次对账会再次把目标自主 turn 误判为空闲。
      if (providerTurn.id === checkpoint.baselineTurnId && !existingTurn && classifySnapshotTurn(providerTurn) !== 'active') continue;
      /** 已确认且状态未变的边界轮次无需反复下载正文。 */
      const classification = classifySnapshotTurn(providerTurn);
      /** 网络读取前冻结来源水位，返回后逐条拒绝覆盖并发实时写入。 */
      const requestedRevision = options.transcripts.revision(conversation.id);
      if (!existingTurn || classification === 'active' || existingTurn.status !== classification || repairTurnIds.has(providerTurn.id)) {
        providerTurn.items = await readCodexTurnItems(options.manager, { threadId: providerThreadId, turnId: providerTurn.id, ...input });
      }
      const projected = await projectProviderSnapshotTurn(conversation, providerThreadId, providerTurn, existingTurn, requestedRevision, providerTurn.id === turnsDescending[0]?.id);
      localTurns.set(providerTurn.id, projected);
    }
    await reconcileRecoveredRequestUserInput(options.conversations.getById(conversation.id) ?? conversation, providerThreadId, eligibleDescending, localTurns);
    await reconcileRolloutInstructions(options.conversations.getById(conversation.id) ?? conversation);

    const newest = eligibleDescending[0];
    if (newest)
      options.syncCheckpoints.advance({
        conversationId: conversation.id,
        providerThreadId,
        lastSyncedTurnId: newest.id,
        timestamp: now(),
      });
    recordProviderSyncAudit({
      conversationId: conversation.id,
      providerThreadId,
      baselineTurnId: checkpoint.baselineTurnId,
      previousWaterlineTurnId: checkpoint.lastSyncedTurnId,
      nextWaterlineTurnId: newest?.id ?? checkpoint.lastSyncedTurnId,
      inspectedPageCount: pageCount,
      inspectedTurnCount: turnsDescending.length,
      outcome: 'reconciled',
    });
    options.execution.resolveWarning(conversation.id, 'provider_history_gap', now());
  }

  function recordProviderSyncAudit(input: {
    conversationId: string;
    providerThreadId: string;
    baselineTurnId: string | null;
    previousWaterlineTurnId: string | null;
    nextWaterlineTurnId: string | null;
    inspectedPageCount: number;
    inspectedTurnCount: number;
    outcome: ProviderSyncAuditOutcome;
    observedAt?: string;
  }): void {
    const state = options.manager.getState();
    const runtimeGenerationId = options.manager.generationForThread(input.providerThreadId) ?? (state.type === 'ready' ? state.generationId : null);
    if (!runtimeGenerationId) throw coordinatorError('ZEUS_PROVIDER_SYNC_AUDIT_GENERATION_REQUIRED', 'Provider 同步审计缺少运行 generation，已失败关闭。');
    appendProviderSyncAudit(options.execution, {
      conversationId: input.conversationId,
      provider: 'codex',
      providerVersion: state.type === 'ready' && state.generationId === runtimeGenerationId ? state.capabilities.providerVersion : null,
      protocolVersion: state.type === 'ready' && state.generationId === runtimeGenerationId ? state.capabilities.protocolVersion : 'codex-app-server-v2',
      runtimeGenerationId,
      nativeThreadId: input.providerThreadId,
      nativeSessionId: input.providerThreadId,
      baselineTurnId: input.baselineTurnId,
      previousWaterlineTurnId: input.previousWaterlineTurnId,
      nextWaterlineTurnId: input.nextWaterlineTurnId,
      inspectedPageCount: input.inspectedPageCount,
      inspectedTurnCount: input.inspectedTurnCount,
      outcome: input.outcome,
      observedAt: input.observedAt ?? now(),
    });
  }

  /** 补齐每个轮次的历史；只有 Provider 最新轮次可以暂停当前待发队列。 */
  async function projectProviderSnapshotTurn(
    conversation: ZeusConversationWithMessagesRecord,
    providerThreadId: string,
    providerTurn: CodexTurnSnapshot,
    existingTurnInput: ZeusConversationTurnRecord | undefined,
    requestedRevision: number,
    isLatestProviderTurn: boolean,
  ): Promise<ZeusConversationTurnRecord> {
    // 读取正文期间可能收到实时结束事件，必须采用此刻已落库的轮次状态。
    const existingTurn = existingTurnInput ? (options.turns.getById(existingTurnInput.id) ?? existingTurnInput) : undefined;
    /** 原生中断由 Zeus 的网络恢复发起时，保留产品失败原因与原始证据。 */
    const storedFailure = parseJsonRecord(existingTurn?.errorJson ?? '{}');
    const preserveResponseFailure = existingTurn?.status === 'failed' && /^ZEUS_(?:MODEL_RESPONSE_|SESSION_CONNECTION_)/u.test(String(storedFailure.code));
    let classification = preserveResponseFailure ? ('failed' as const) : classifySnapshotTurn(providerTurn);
    if (classification === 'unknown') throw coordinatorError('ZEUS_NATIVE_PROVIDER_TURN_INVALID', `Provider turn has an unknown status: ${providerTurn.id}`);
    const submissions = options.submissions.listByConversation(conversation.id);
    if (classification === 'active' && existingTurn && shouldPreserveProviderStopTerminalTurn({ turn: existingTurn, submissions })) {
      options.conversations.bindProvider(conversation.id, { providerId: 'codex', providerThreadId, providerModel: conversation.providerModel, providerState: 'paused' });
      runStates.set(conversation.id, { type: 'paused', reason: 'provider_stop_pending' });
      return existingTurn;
    }
    if (classification === 'active' && isInteractionAuthorityMissingTurn(existingTurn)) {
      options.conversations.bindProvider(conversation.id, { providerId: 'codex', providerThreadId, providerModel: conversation.providerModel, providerState: 'paused' });
      runStates.set(conversation.id, { type: 'paused', reason: 'interaction_authority_missing' });
      return existingTurn!;
    }
    const providerClientId = providerTurnUserClientId(providerTurn);
    const providerMatchedSubmission = providerClientId ? submissions.find((candidate) => candidate.clientMessageId === providerClientId) : undefined;
    const existingOwnedSubmission = existingTurn?.clientSubmissionId ? submissions.find((candidate) => candidate.id === existingTurn.clientSubmissionId) : undefined;
    // 原始日志可能停留在运行中；已接纳并结束的主提交不能被旧历史重新激活。
    // 停止待确认和交互缺失已在上方单独处理；引导完成不代表它所在的整轮结束。
    const preservesTerminalSubmission = Boolean(
      classification === 'active' &&
      existingOwnedSubmission?.providerTurnId === providerTurn.id &&
      !isSteeringSubmission(existingOwnedSubmission) &&
      existingOwnedSubmission.acceptedAt &&
      existingOwnedSubmission.resolvedAt &&
      existingOwnedSubmission.submissionOutcome === 'terminal' &&
      (existingOwnedSubmission.status === 'completed' || existingOwnedSubmission.status === 'failed'),
    );
    if (preservesTerminalSubmission && existingOwnedSubmission) {
      // 保留既有终态；已经被旧投影改回运行中的轮次只收口为中断，不推断成功。
      classification = existingTurn?.status === 'completed' || existingTurn?.status === 'failed' ? existingTurn.status : 'interrupted';
      providerTurn = { ...providerTurn, status: classification, completedAt: existingTurn?.completedAt ?? existingOwnedSubmission.resolvedAt };
    }
    const timestamp = now();
    const startedAt = providerTimestamp(providerTurn.startedAt, existingTurn?.startedAt ?? timestamp);
    const completedAt = classification === 'active' ? null : providerTimestamp(providerTurn.completedAt, existingTurn?.completedAt ?? timestamp);
    const existingOwnerConfirmed = Boolean(existingOwnedSubmission && (existingOwnedSubmission.acceptedAt || existingOwnedSubmission.clientMessageId === providerClientId));
    // provider_turn_id 对 steer 只表示目标轮次，不能反向证明该消息已经被 Provider 接收。
    const matchedSubmission = (existingOwnerConfirmed ? existingOwnedSubmission : undefined) ?? providerMatchedSubmission;
    const clientSubmissionId = (existingOwnerConfirmed ? existingTurn?.clientSubmissionId : null) ?? providerMatchedSubmission?.id ?? null;
    /** 周期补同步不能把本实例仍待回答或审批的轮次改回普通运行态。 */
    const pendingRequest =
      classification === 'active' && existingTurn
        ? options.requests.listByConversation(conversation.id).find((request) => request.turnId === existingTurn.id && request.status === 'pending' && request.transportGenerationId === options.manager.generationForThread(providerThreadId))
        : undefined;
    const status = classification === 'active' ? (pendingRequest ? 'waiting' : 'running') : classification;
    // 修复旧终态不是一次新的中断，不能因此暂停随后排队的消息。
    const wasTerminal = preservesTerminalSubmission || existingTurn?.status === 'completed' || existingTurn?.status === 'interrupted' || existingTurn?.status === 'failed';
    const stateChanged = !existingTurn || existingTurn.status !== status;
    const turnProjectionChanged = !existingTurn || existingTurn.status !== status || existingTurn.clientSubmissionId !== clientSubmissionId || existingTurn.startedAt !== startedAt || existingTurn.completedAt !== completedAt;
    /** 历史恢复与实时事件复用同一份官方失败记录和阻塞判断。 */
    const failureRecord = preserveResponseFailure ? storedFailure : classification === 'failed' ? providerTurnFailureRecord({ turn: providerTurn }, providerTurnFailure({ turn: providerTurn }, providerTurn.id)) : undefined;
    /** 只有官方服务不可用类错误暂停会话，本地执行错误仍保持失败。 */
    const providerBlocked = failureRecord ? isProviderBlockingTurnFailure(failureRecord) : false;
    let turn = turnProjectionChanged
      ? options.turns.upsert({
          ...(existingTurn ? { id: existingTurn.id } : {}),
          conversationId: conversation.id,
          providerThreadId,
          providerTurnId: providerTurn.id,
          clientSubmissionId,
          status,
          ...(failureRecord ? { error: failureRecord } : {}),
          startedAt,
          completedAt,
          createdAt: existingTurn?.createdAt ?? startedAt,
          updatedAt: timestamp,
        })
      : existingTurn;

    const matchedCompatibilityItemIds = new Set<string>();
    let itemProjectionChanged = false;
    for (const candidate of Array.isArray(providerTurn.items) ? providerTurn.items : []) {
      if (!isRecord(candidate)) continue;
      if (projectProviderSnapshotItem(conversation, turn, candidate, classification, timestamp, matchedCompatibilityItemIds, requestedRevision)) itemProjectionChanged = true;
    }
    if (itemProjectionChanged && !turnProjectionChanged) {
      turn = options.turns.upsert({
        ...turn,
        status: turn.status,
        ...(failureRecord ? { error: failureRecord } : {}),
        updatedAt: timestamp,
      });
    }

    if (classification === 'active') {
      if (matchedSubmission && (matchedSubmission.status === 'dispatching' || matchedSubmission.status === 'queued')) {
        options.submissions.updateStatus(matchedSubmission.id, 'active', { providerTurnId: providerTurn.id, dispatchedAt: startedAt });
      }
      options.conversations.bindProvider(conversation.id, { providerId: 'codex', providerThreadId, providerModel: conversation.providerModel, providerState: pendingRequest ? 'waiting' : 'active' });
      runStates.set(
        conversation.id,
        pendingRequest
          ? { type: 'waiting', turnId: providerTurn.id, requestId: pendingRequest.id, reason: pendingRequest.requestKind === 'request_user_input' ? 'user_input' : 'approval' }
          : { type: 'active', turnId: providerTurn.id, phase: 'prework' },
      );
      if (stateChanged) {
        options.broadcast('conversation.turn.started', {
          conversationId: conversation.id,
          providerThreadId,
          providerTurnId: providerTurn.id,
          ...(turn.clientSubmissionId ? { submissionId: turn.clientSubmissionId } : {}),
          status,
          startedAt,
        });
      }
    } else {
      const terminalReconciliation = reconcileTerminalTurnSubmissions(conversation, turn, completedAt ?? timestamp, failureRecord);
      // 重新读取旧终态只补齐历史，不再次暂停用户在故障处理后新发的消息。
      if (classification === 'failed' && !wasTerminal && isLatestProviderTurn) {
        for (const queued of submissions.filter((entry) => entry.status === 'queued')) {
          options.submissions.updateStatus(queued.id, 'paused', { pausedReason: 'recovery_required', ...(failureRecord ? { error: failureRecord } : {}) });
        }
      }
      const interruptedQueue = classification === 'interrupted' && !wasTerminal && isLatestProviderTurn ? interruptedQueueSubmissions(submissions) : [];
      for (const queued of interruptedQueue.filter((entry: ZeusConversationSubmissionRecord) => entry.status === 'queued')) {
        options.submissions.updateStatus(queued.id, 'paused', { pausedReason: 'interrupted' });
      }
      const recoveryRequired = terminalReconciliation.recoveryRequired.length > 0;
      const interruptedWithQueue = classification === 'interrupted' && interruptedQueue.length > 0;
      options.conversations.bindProvider(conversation.id, {
        providerId: 'codex',
        providerThreadId,
        providerModel: conversation.providerModel,
        providerState: classification === 'failed' ? (providerBlocked ? 'paused' : 'failed') : recoveryRequired || interruptedWithQueue ? 'paused' : 'ready',
      });
      runStates.set(conversation.id, classification === 'failed' || recoveryRequired ? { type: 'paused', reason: 'recovery_required' } : interruptedWithQueue ? { type: 'paused', reason: 'interrupted' } : { type: 'idle' });
      options.execution.resolveWarning(conversation.id, 'provider_interaction_authority_missing', completedAt ?? timestamp);
      if (!wasTerminal) {
        options.changeSets.seal({ conversation, turn, timestamp });
      }
      if (!wasTerminal && !options.goals.get(conversation.id)) {
        options.conversations.markAttentionUnread(conversation.id, {
          kind: classification,
          turnId: providerTurn.id,
          occurredAt: completedAt ?? timestamp,
        });
      }
      if (stateChanged) {
        options.broadcast('conversation.turn.completed', {
          conversationId: conversation.id,
          providerThreadId,
          providerTurnId: providerTurn.id,
          status: classification,
          completedAt: completedAt ?? timestamp,
          ...(failureRecord ? { error: projectConversationTurnFailure(failureRecord) } : {}),
        });
      }
      const resultKey = `${conversation.id}:${providerTurn.id}`;
      if (!turnResultWaiters.has(resultKey)) {
        // 历史同步可能遍历大量旧轮次；没有调用方等待时只落盘状态，避免把结果缓存扩展成无界历史索引。
      } else if (classification === 'failed') {
        const failure = providerTurnFailure({ turn: providerTurn }, providerTurn.id);
        failedTurnResults.set(resultKey, failure);
        rejectTurnResultWaiters(resultKey, failure);
      } else {
        const refreshed = options.conversations.getById(conversation.id);
        const answer = [...(refreshed?.messages ?? [])].reverse().find((message) => message.providerTurnId === providerTurn.id && message.role === 'assistant')?.content ?? '';
        resolveTurnResult({ conversationId: conversation.id, providerThreadId, providerTurnId: providerTurn.id, status: classification, answer });
      }
    }
    return turn;
  }

  /** 按原生条目身份同步摄取状态、确认正文及可展开的处理过程。 */
  function projectProviderSnapshotItem(
    conversation: ZeusConversationWithMessagesRecord,
    turn: ZeusConversationTurnRecord,
    itemPayload: Record<string, unknown>,
    turnClassification: ReturnType<typeof classifySnapshotTurn>,
    timestamp: string,
    matchedCompatibilityItemIds: Set<string>,
    requestedRevision: number,
  ): boolean {
    const providerThreadId = turn.providerThreadId;
    const providerTurnId = requireString(turn.providerTurnId, 'provider turn id');
    const nativeProviderItemId = typeof itemPayload.id === 'string' && itemPayload.id.trim() ? itemPayload.id : null;
    if (!nativeProviderItemId) return false;
    const compatibilitySnapshotItem = compatibilitySnapshotItemIdPattern.test(nativeProviderItemId);
    const existingRaw = options.providerItems.getByProvider(providerThreadId, nativeProviderItemId);
    const providerItemId = resolveSnapshotProviderItemId(providerTurnId, nativeProviderItemId, existingRaw);
    const itemType = itemTypeFromValue(itemPayload.type);
    const currentSource = options.transcripts.envelopeForSource({ conversationId: conversation.id, sourceDomain: 'provider_item', sourceScope: providerThreadId, sourceId: providerItemId, facet: providerFacet(itemType) });
    if (currentSource?.sources.some((source) => source.revision > requestedRevision)) return false;
    const identityPayload = compatibilitySnapshotItem ? { ...itemPayload, compatibilitySnapshotItemId: nativeProviderItemId } : itemPayload;
    const presentedItemPayload = sanitizeConversationItemPayload(itemType === 'userMessage' ? { ...identityPayload, ...submissionPresentation(conversation.id, turn, itemPayload) } : identityPayload);
    const existing = providerItemId === nativeProviderItemId ? existingRaw : options.providerItems.getByProvider(providerThreadId, providerItemId);
    const userMessageProjection = itemType === 'userMessage' ? projectProviderUserMessage(conversation, turn, presentedItemPayload, itemText(itemPayload), providerItemId, timestamp) : null;
    if (itemType === 'userMessage' && !userMessageProjection) return false;
    if (userMessageProjection) presentedItemPayload.messageCreatedAt = userMessageProjection.messageCreatedAt;
    const completedProjection = userMessageProjection
      ? { ...completedItemProjection(existing, presentedItemPayload, itemType), textContent: userMessageProjection.content }
      : completedItemProjection(existing, presentedItemPayload, itemType);
    completedProjection.payload = commandTerminationProjection(completedProjection.payload, itemType, turnClassification);
    /** 中断轮次中的未完成命令没有成功证据；正常回合结束也不能结束后台进程。 */
    const unfinishedCommand = itemType === 'commandExecution' && itemPayload.status === 'inProgress';
    const itemFailed = itemPayload.status === 'failed' || (unfinishedCommand && (turnClassification === 'interrupted' || turnClassification === 'failed'));
    const itemTerminal = itemFailed || itemPayload.status === 'completed' || (!unfinishedCommand && turnClassification !== 'active');
    const projectedStatus = itemFailed ? 'failed' : itemTerminal ? 'completed' : 'in_progress';
    // 历史补拉不得把已归档外置的大工具载荷重新覆盖成全量。
    const persistedProjection = preserveCompactedToolProjection(existing, completedProjection, itemTerminal);
    completedProjection.payload = persistedProjection.payload;
    completedProjection.textContent = persistedProjection.textContent;
    if (compatibilitySnapshotItem) {
      const sourceItems = claimCompatibilitySnapshotSourceItems(
        {
          providerThreadId,
          providerTurnId,
          itemType,
          status: projectedStatus,
          phase: phaseFromItem(itemPayload),
          textContent: completedProjection.textContent,
        },
        options.providerItems.listByConversation(conversation.id).filter((candidate) => candidate.turnId === turn.id),
        matchedCompatibilityItemIds,
      );
      if (sourceItems.length > 0) {
        for (const sourceItem of sourceItems) matchedCompatibilityItemIds.add(sourceItem.id);
        return false;
      }
    }
    const projectedPhase = phaseFromItem(itemPayload);
    if (
      existing &&
      existing.itemType === itemType &&
      existing.status === projectedStatus &&
      existing.phase === projectedPhase &&
      existing.textContent === completedProjection.textContent &&
      existing.payloadJson === JSON.stringify(completedProjection.payload)
    ) {
      projectSnapshotItemContent(conversation, turn, existing, completedProjection, timestamp);
      return false;
    }
    const item = itemTerminal
      ? options.providerItems.upsertCompleted({
          conversationId: conversation.id,
          turnId: turn.id,
          providerThreadId,
          providerTurnId,
          providerItemId,
          nativeItemId: nativeProviderItemId,
          itemType,
          phase: projectedPhase,
          payload: completedProjection.payload,
          textContent: completedProjection.textContent,
          status: projectedStatus,
          startedAt: existing?.startedAt ?? turn.startedAt,
          completedAt: itemFailed || turnClassification !== 'active' ? (turn.completedAt ?? timestamp) : timestamp,
          updatedAt: timestamp,
        })
      : options.providerItems.upsertProgress({
          conversationId: conversation.id,
          turnId: turn.id,
          providerThreadId,
          providerTurnId,
          providerItemId,
          nativeItemId: nativeProviderItemId,
          itemType,
          phase: projectedPhase,
          payload: completedProjection.payload,
          textContent: completedProjection.textContent,
          startedAt: existing?.startedAt ?? turn.startedAt,
          updatedAt: timestamp,
        });
    projectSnapshotItemContent(conversation, turn, item, completedProjection, timestamp);
    let durableClientMessageId: string | null = null;
    if (item.itemType === 'userMessage' && userMessageProjection) {
      durableClientMessageId = persistProviderUserMessage(conversation, presentedItemPayload, userMessageProjection, providerTurnId, providerThreadId, providerItemId, timestamp);
    } else if (item.itemType === 'agentMessage' && itemTerminal) {
      options.conversations.appendMessage({
        conversationId: conversation.id,
        role: 'assistant',
        content: item.textContent,
        source: 'codex_native',
        metadata: { ...assistantMessageMetadata(parseJsonRecord(item.payloadJson), item.phase) },
        createdAt: timestamp,
        providerThreadId,
        providerTurnId,
        providerItemId,
      });
    }
    if (item.itemType === 'fileChange') {
      // 与实时事件共用记录入口；路径拒绝保留为局部不可恢复原因，不在历史侧静默丢弃。
      options.changeSets.capture({
        conversation,
        turn,
        providerItemId,
        changes: itemPayload.changes,
        phase: itemTerminal ? 'post' : 'pre',
        timestamp,
      });
    }
    const itemResources = syncItemResources(conversation, turn, item, presentedItemPayload, item.textContent, timestamp);
    options.broadcast('conversation.item.updated', {
      conversationId: conversation.id,
      providerThreadId,
      providerTurnId,
      providerItemId,
      itemType: item.itemType,
      itemPayload: { ...parseJsonRecord(item.payloadJson), ...(item.itemType === 'userMessage' ? { clientId: durableClientMessageId } : {}) },
      textContent: item.textContent,
      status: item.status,
      phase: item.phase,
      itemResources,
    });
    return true;
  }

  /** 历史同步与实时消息使用相同的确认历史、过程仓储；摄取去重不能跳过展示记录的补齐。 */
  function projectSnapshotItemContent(conversation: ZeusConversationWithMessagesRecord, turn: ZeusConversationTurnRecord, item: ZeusConversationItemRecord, projection: ReturnType<typeof completedItemProjection>, timestamp: string): void {
    /** 只写入此原生会话已确认的运行分段，不为历史内容建立新的执行权限。 */
    const segment = options.execution.segmentByNativeSession(item.providerThreadId, conversation.id);
    if (!segment) return;
    /** 已完成条目的归档引用随历史补拉复用，避免把同一原生输出重新写回过程表。 */
    const storedPayload = parseJsonRecord(item.payloadJson);
    const useStoredCompacted = Boolean(storedPayload.archivedCommandOutputFormat || (isRecord(storedPayload.toolResult) && storedPayload.toolResult.projectionTruncated === true));
    processProjector.projectNativeItem({
      conversationId: conversation.id,
      turnId: turn.id,
      segment,
      providerItemId: item.providerItemId,
      itemType: item.itemType,
      status: item.status,
      payload: useStoredCompacted ? storedPayload : projection.payload,
      text: useStoredCompacted ? item.textContent : projection.textContent,
      occurredAt: item.completedAt ?? item.startedAt ?? timestamp,
    });
    if (item.status === 'in_progress' || (item.itemType !== 'agentMessage' && item.itemType !== 'plan')) return;
    if (item.itemType === 'plan') {
      if (!projection.textContent.trim()) return;
      if (!turn.planJson) options.turns.updatePlan(turn.id, { explanation: projection.textContent.trim(), steps: [] }, timestamp);
    }
    if (options.execution.modelHistoryByProviderItem(conversation.id, item.providerItemId, item.itemType)) return;
    options.execution.appendModelHistory({
      conversationId: conversation.id,
      turnId: turn.id,
      segmentId: segment.id,
      role: 'assistant',
      content: item.itemType === 'plan' ? { type: 'plan', text: projection.textContent } : { text: projection.textContent, providerItemId: item.providerItemId, assistantMessage: assistantMessageMetadata(projection.payload, item.phase) },
      submissionId: turn.clientSubmissionId,
      reasoningSource: { provider: 'codex', itemId: item.providerItemId, itemType: item.itemType, readableSummary: false },
      // 与同批同步的用户消息沿用摄取时刻；远端结束时间可能早于本地用户消息确认时间。
      confirmedAt: item.updatedAt,
    });
  }

  /**
   * 检查点分页已经把 Provider turn 投影到本地；后续恢复判断只消费该有界结果与轻量 thread 元数据，
   * 禁止再次 thread/read(includeTurns=true) 把完整原生日志拉回热路径。
   */
  function projectedProviderThreadSnapshot(conversationId: string, metadata: CodexThreadSnapshot): CodexThreadSnapshot {
    const submissionsById = new Map(options.submissions.listByConversation(conversationId).map((submission) => [submission.id, submission]));
    return {
      ...metadata,
      turns: options.turns.listByConversation(conversationId).flatMap((turn) => {
        // 会话历史可以跨运行段，当前线程的运行快照只包含其所属轮次。
        if (!turn.providerTurnId || turn.providerThreadId !== metadata.id) return [];
        const submission = turn.clientSubmissionId ? submissionsById.get(turn.clientSubmissionId) : undefined;
        return [
          {
            id: turn.providerTurnId,
            status: turn.status,
            startedAt: turn.startedAt,
            completedAt: turn.completedAt,
            ...(submission?.clientMessageId ? { clientUserMessageId: submission.clientMessageId } : {}),
          },
        ];
      }),
    };
  }

  function reconcileConversationSnapshot(conversation: ZeusConversationWithMessagesRecord, snapshot: CodexThreadSnapshot, generationId: string, input: { preserveUnsentQueue?: boolean } = {}): void {
    const snapshotPath = threadPath(snapshot);
    if (snapshotPath && conversation.nativeSessionPath !== snapshotPath) {
      conversation = options.conversations.updateProviderThreadPath(conversation.id, {
        providerThreadId: requireString(conversation.providerThreadId, 'provider thread id'),
        providerThreadPath: snapshotPath,
      });
    }
    // 线程状态通知也会核对历史；空闲历史没有正在准备的消息是正常现象，不能暂停它。
    // 前面的旧轮次投影可能已把会话设为空闲，这里按仍有效的发送占用恢复准备状态。
    /** 已接受运行段固定提交所属线程，旧线程的活动提交不能污染当前线程。 */
    const segmentThreadIds = new Map(options.execution.listSegments(conversation.id).map((segment) => [segment.id, segment.nativeSessionId]));
    /** 未绑定线程的准备中提交仍保留原来的安全核对。 */
    const submissions = options.submissions.listByConversation(conversation.id).filter((submission) => !submission.segmentId || !segmentThreadIds.get(submission.segmentId) || segmentThreadIds.get(submission.segmentId) === snapshot.id);
    /** 历史轮次保留在正文中，运行门禁只消费当前线程。 */
    const currentTurns = options.turns.listByConversation(conversation.id).filter((turn) => turn.providerThreadId === snapshot.id);
    /** 快照轮次按历史顺序排列；旧中断只能结算自己的提交，不能暂停后续轮次的队列。 */
    const latestProviderTurn = snapshot.turns?.at(-1);
    /** Provider 轮次来自外部快照，读取身份前保留类型校验。 */
    const latestProviderTurnId = isRecord(latestProviderTurn) && typeof latestProviderTurn.id === 'string' ? latestProviderTurn.id : null;
    /** 必须匹配实际发送占用，不能保护重启残留或另一条消息。 */
    const preparing = submissions.find((submission) => dependencies.isPreparingDispatch(conversation.id, submission.id));
    if (preparing && snapshotConfirmsIdleProviderThread(snapshot)) {
      runStates.set(conversation.id, { type: 'dispatching', submissionId: preparing.id });
      return;
    }
    const pendingSteering = submissions.filter((submission) => isSteeringSubmission(submission) && (submission.status === 'dispatching' || (submission.status === 'paused' && submission.pausedReason === 'recovery_required')));
    const inFlight = submissions.filter(
      (submission) =>
        !isSteeringSubmission(submission) &&
        (submission.status === 'dispatching' || submission.status === 'active' || (submission.status === 'paused' && submission.pausedReason === 'recovery_required' && Boolean(submission.providerTurnId))),
    );
    for (const submission of pendingSteering) {
      const snapshotTurn = findSnapshotTurn(snapshot, submission);
      const providerTurnId = snapshotTurn && typeof snapshotTurn.id === 'string' ? snapshotTurn.id : submission.providerTurnId;
      const classification = classifySnapshotTurn(snapshotTurn);
      if (providerTurnId && hasExactProviderUserMessage(conversation, submission, providerTurnId)) {
        if (submission.status !== 'resolved') options.submissions.updateStatus(submission.id, 'resolved', { providerTurnId, resolvedAt: now() });
        continue;
      }
      if (!snapshotTurn || !providerTurnId || classification === 'unknown' || classification !== 'active') {
        markSubmissionRecoveryRequired(submission, coordinatorError('ZEUS_NATIVE_STEER_OUTCOME_UNKNOWN', 'Provider thread state cannot confirm the steering user message.'));
      }
    }
    if (inFlight.length === 0) {
      const protectedProviderStopTurn = currentTurns.find((turn) => shouldPreserveProviderStopTerminalTurn({ turn, submissions }) && snapshot.status?.type === 'active');
      if (protectedProviderStopTurn) {
        options.conversations.bindProvider(conversation.id, {
          providerId: 'codex',
          providerThreadId: requireString(conversation.providerThreadId, 'provider thread id'),
          providerModel: conversation.providerModel,
          providerState: 'paused',
        });
        runStates.set(conversation.id, { type: 'paused', reason: 'provider_stop_pending' });
        return;
      }
      const activeProviderTurn = (Array.isArray(snapshot.turns) ? snapshot.turns.filter(isRecord) : []).find((candidate) => classifySnapshotTurn(candidate) === 'active');
      const activeProviderTurnId = activeProviderTurn && typeof activeProviderTurn.id === 'string' ? activeProviderTurn.id : null;
      const projectedRemoteTurn = activeProviderTurnId ? currentTurns.find((turn) => turn.providerTurnId === activeProviderTurnId) : undefined;
      const unresolvedSteering = pendingSteering.some((submission) => {
        const current = options.submissions.getById(submission.id);
        return current?.status === 'paused' && current.pausedReason === 'recovery_required';
      });
      // 远端发起的轮次可以关联本地引导；引导已送达时，以原线程和目标轮次的活动状态为准。
      const linkedSubmission = projectedRemoteTurn?.clientSubmissionId ? options.submissions.getById(projectedRemoteTurn.clientSubmissionId) : undefined;
      const resolvedSteering = snapshot.status?.type === 'active' && linkedSubmission?.status === 'resolved' && linkedSubmission.targetProviderTurnId === activeProviderTurnId;
      if (activeProviderTurnId && projectedRemoteTurn && (!projectedRemoteTurn.clientSubmissionId || (resolvedSteering && !unresolvedSteering))) {
        const state = runStates.get(conversation.id);
        if (projectedRemoteTurn.status === 'waiting' && state?.type === 'waiting' && state.turnId === activeProviderTurnId) return;
        options.turns.upsert({ ...projectedRemoteTurn, status: 'running', completedAt: null, updatedAt: now() });
        options.conversations.bindProvider(conversation.id, {
          providerId: 'codex',
          providerThreadId: requireString(conversation.providerThreadId, 'provider thread id'),
          providerModel: conversation.providerModel,
          providerState: 'active',
        });
        runStates.set(conversation.id, { type: 'active', turnId: activeProviderTurnId, phase: 'prework' });
        return;
      }
      if (unresolvedSteering) {
        if (conversation.providerThreadId && conversation.providerState !== 'archived' && conversation.providerState !== 'closed' && conversation.providerState !== 'failed') {
          options.conversations.bindProvider(conversation.id, {
            providerId: 'codex',
            providerThreadId: conversation.providerThreadId,
            providerModel: conversation.providerModel,
            providerState: 'paused',
          });
        }
        runStates.set(conversation.id, { type: 'paused', reason: 'recovery_required' });
        return;
      }
      if (!snapshotConfirmsIdleProviderThread(snapshot)) {
        markConversationRecoveryRequired(conversation.id, coordinatorError('ZEUS_NATIVE_PROVIDER_STATE_UNCONFIRMED', 'Provider thread state cannot confirm that there is no active turn.'));
        return;
      }
      if (conversation.providerState === 'closed') {
        markConversationRecoveryRequired(conversation.id, coordinatorError('ZEUS_NATIVE_CONVERSATION_NOT_RESUMABLE', 'The provider conversation cannot be resumed safely.'));
        return;
      }
      // 单轮失败不终止 thread；只有 Provider 快照能对上本地终态轮次时才恢复下一轮派发。
      if (conversation.providerState === 'paused' || conversation.providerState === 'failed') {
        if (!snapshotConfirmsSafeResumeBoundary(snapshot, currentTurns)) {
          markConversationRecoveryRequired(conversation.id, coordinatorError('ZEUS_NATIVE_PROVIDER_STATE_UNCONFIRMED', 'Provider thread state cannot confirm that the previous turn is terminal.'));
          return;
        }
      }
      if (conversation.providerState !== 'ready') {
        options.conversations.bindProvider(conversation.id, {
          providerId: 'codex',
          providerThreadId: requireString(conversation.providerThreadId, 'provider thread id'),
          providerModel: conversation.providerModel,
          providerState: 'ready',
        });
      }
      // Provider 没有接收事实的旧提交直接收敛为失败审计，不能回到输入框或等待隐式重放。
      if (input.preserveUnsentQueue !== true) failUnsentSubmissionsBeforeProviderDispatch(conversation.id);
      runStates.set(conversation.id, { type: 'idle' });
      return;
    }
    for (const submission of inFlight) {
      if (!submission.providerTurnId && dependencies.isPreparingDispatch(conversation.id)) continue;
      const currentSubmission = options.submissions.getById(submission.id);
      if (
        !currentSubmission ||
        (currentSubmission.status !== 'dispatching' && currentSubmission.status !== 'active' && !(currentSubmission.status === 'paused' && currentSubmission.pausedReason === 'recovery_required' && Boolean(currentSubmission.providerTurnId)))
      )
        continue;
      const snapshotTurn = findSnapshotTurn(snapshot, submission);
      const providerTurnId = snapshotTurn && typeof snapshotTurn.id === 'string' ? snapshotTurn.id : submission.providerTurnId;
      const classification = classifySnapshotTurn(snapshotTurn);
      if (!snapshotTurn || !providerTurnId || classification === 'unknown') {
        markSubmissionRecoveryRequired(submission, coordinatorError('ZEUS_NATIVE_UNKNOWN_DISPATCH_WINDOW', 'Provider thread state cannot confirm the in-flight submission.'));
        continue;
      }
      const timestamp = now();
      const existingTurn = currentTurns.find((turn) => turn.providerTurnId === providerTurnId || turn.clientSubmissionId === submission.id);
      if (classification === 'active' && isInteractionAuthorityMissingTurn(existingTurn)) {
        options.conversations.bindProvider(conversation.id, {
          providerId: 'codex',
          providerThreadId: requireString(conversation.providerThreadId, 'provider thread id'),
          providerModel: conversation.providerModel,
          providerState: 'paused',
        });
        runStates.set(conversation.id, { type: 'paused', reason: 'interaction_authority_missing' });
        continue;
      }
      const exactDeliveryConfirmed = hasExactProviderUserMessage(conversation, submission, providerTurnId);
      const initialTurnAcceptanceConfirmed = submission.submissionOutcome === 'accepted' && Boolean(submission.acceptedAt);
      const turn = upsertRecoveredTurn(existingTurn, {
        conversationId: conversation.id,
        providerThreadId: requireString(conversation.providerThreadId, 'provider thread id'),
        providerTurnId,
        clientSubmissionId: existingTurn ? existingTurn.clientSubmissionId : exactDeliveryConfirmed || initialTurnAcceptanceConfirmed ? submission.id : null,
        status: classification === 'completed' ? 'completed' : classification === 'interrupted' ? 'interrupted' : classification === 'failed' ? 'failed' : 'running',
        timestamp,
      });
      if (classification === 'active') {
        const pending = options.requests.listByConversation(conversation.id).find((request) => request.turnId === turn.id && request.status === 'pending' && request.transportGenerationId === generationId);
        if (pending) options.turns.upsert({ ...turn, status: 'waiting', updatedAt: timestamp });
        if (submissionDeliveryConfirmedForTurn(submission, turn, exactDeliveryConfirmed, options.commandDeliveries)) {
          options.submissions.updateStatus(submission.id, 'active', { providerTurnId });
        } else {
          markSubmissionRecoveryRequired(submission, coordinatorError('ZEUS_NATIVE_SUBMISSION_DELIVERY_UNCONFIRMED', 'The active provider turn does not contain exact evidence that this user message was received.'));
        }
        options.conversations.bindProvider(conversation.id, { providerId: 'codex', providerThreadId: turn.providerThreadId, providerModel: conversation.providerModel, providerState: pending ? 'waiting' : 'active' });
        runStates.set(
          conversation.id,
          pending ? { type: 'waiting', turnId: providerTurnId, requestId: pending.id, reason: pending.requestKind === 'request_user_input' ? 'user_input' : 'approval' } : { type: 'active', turnId: providerTurnId, phase: 'prework' },
        );
      } else if (classification === 'completed') {
        const result = reconcileTerminalTurnSubmissions(conversation, turn, timestamp);
        options.conversations.bindProvider(conversation.id, {
          providerId: 'codex',
          providerThreadId: turn.providerThreadId,
          providerModel: conversation.providerModel,
          providerState: result.recoveryRequired.length > 0 ? 'paused' : 'ready',
        });
        runStates.set(conversation.id, result.recoveryRequired.length > 0 ? { type: 'paused', reason: 'recovery_required' } : { type: 'idle' });
      } else if (classification === 'interrupted') {
        const result = reconcileTerminalTurnSubmissions(conversation, turn, timestamp);
        const interruptedQueue = providerTurnId === latestProviderTurnId ? interruptedQueueSubmissions(submissions) : [];
        for (const queued of interruptedQueue.filter((entry: ZeusConversationSubmissionRecord) => entry.status === 'queued')) options.submissions.updateStatus(queued.id, 'paused', { pausedReason: 'interrupted' });
        const hasInterruptedQueue = interruptedQueue.length > 0;
        const requiresRecovery = result.recoveryRequired.length > 0;
        options.conversations.bindProvider(conversation.id, {
          providerId: 'codex',
          providerThreadId: turn.providerThreadId,
          providerModel: conversation.providerModel,
          providerState: requiresRecovery || hasInterruptedQueue ? 'paused' : 'ready',
        });
        runStates.set(conversation.id, requiresRecovery ? { type: 'paused', reason: 'recovery_required' } : hasInterruptedQueue ? { type: 'paused', reason: 'interrupted' } : { type: 'idle' });
      } else {
        const failureParams = { turn: snapshotTurn };
        const failure = providerTurnFailure(failureParams, providerTurnId);
        const failureRecord = providerTurnFailureRecord(failureParams, failure);
        /** 恢复待处理轮次时仍按官方错误字段区分服务阻塞与真实执行失败。 */
        const providerBlocked = isProviderBlockingTurnFailure(failureRecord);
        const failedTurn = options.turns.upsert({ ...turn, status: 'failed', error: failureRecord, completedAt: timestamp, updatedAt: timestamp });
        reconcileTerminalTurnSubmissions(conversation, failedTurn, timestamp, failureRecord);
        for (const queued of submissions.filter((entry) => entry.status === 'queued' && providerTurnId === latestProviderTurnId)) {
          options.submissions.updateStatus(queued.id, 'paused', { pausedReason: 'recovery_required', error: failureRecord });
        }
        options.conversations.bindProvider(conversation.id, { providerId: 'codex', providerThreadId: turn.providerThreadId, providerModel: conversation.providerModel, providerState: providerBlocked ? 'paused' : 'failed' });
        runStates.set(conversation.id, { type: 'paused', reason: 'recovery_required' });
        const resultKey = `${conversation.id}:${providerTurnId}`;
        if (turnResultWaiters.has(resultKey)) {
          failedTurnResults.set(resultKey, failure);
          rejectTurnResultWaiters(resultKey, failure);
        }
      }
    }
  }

  /** 执行宿主启动时先用本地终态轮次和消息身份修复历史残留，不依赖 Provider 联机。 */
  function reconcilePersistedTerminalTurnSubmissions(): number {
    const candidatesByConversation = new Map<string, ZeusConversationSubmissionRecord[]>();
    for (const submission of options.submissions.listRecoverable()) {
      if ((submission.status !== 'dispatching' && submission.status !== 'active' && !(submission.status === 'paused' && submission.pausedReason === 'recovery_required')) || !submission.providerTurnId) continue;
      const entries = candidatesByConversation.get(submission.conversationId) ?? [];
      entries.push(submission);
      candidatesByConversation.set(submission.conversationId, entries);
    }

    let reconciledCount = 0;
    for (const [conversationId, candidates] of candidatesByConversation) {
      const conversation = options.conversations.getById(conversationId);
      if (!conversation || conversation.agentKind !== 'codex' || conversation.transportKind !== 'codex_native') continue;
      const candidateTurnIds = new Set(candidates.map((submission) => submission.providerTurnId).filter((providerTurnId): providerTurnId is string => Boolean(providerTurnId)));
      const terminalTurns = options.turns
        .listByConversation(conversationId)
        .filter((turn) => Boolean(turn.providerTurnId && candidateTurnIds.has(turn.providerTurnId)) && (turn.status === 'completed' || turn.status === 'interrupted' || turn.status === 'failed'));
      /** Provider 服务类失败即使已收口提交，也必须保持暂停，等待用户明确继续。 */
      const providerBlocked = terminalTurns.some((turn) => isProviderBlockingTurnFailure(parseJsonRecord(turn.errorJson ?? '{}')));
      let requiresRecovery = false;
      for (const turn of terminalTurns) {
        const result = reconcileTerminalTurnSubmissions(conversation, turn, turn.completedAt ?? turn.updatedAt);
        reconciledCount += result.reconciledCount;
        requiresRecovery ||= result.recoveryRequired.length > 0;
      }
      if (requiresRecovery && conversation.providerThreadId && conversation.providerState !== 'archived' && conversation.providerState !== 'closed' && conversation.providerState !== 'failed') {
        options.conversations.bindProvider(conversation.id, {
          providerId: 'codex',
          providerThreadId: conversation.providerThreadId,
          providerModel: conversation.providerModel,
          providerState: 'paused',
        });
        runStates.set(conversation.id, { type: 'paused', reason: 'recovery_required' });
      } else if (terminalTurns.length > 0 && conversation.providerThreadId && conversation.providerState === 'paused') {
        const unresolvedAcceptedDelivery = options.submissions
          .listByConversation(conversation.id)
          .some((submission) => submission.status === 'dispatching' || submission.status === 'active' || (submission.status === 'paused' && submission.pausedReason === 'recovery_required' && Boolean(submission.providerTurnId)));
        if (!unresolvedAcceptedDelivery && !providerBlocked) {
          options.conversations.bindProvider(conversation.id, {
            providerId: 'codex',
            providerThreadId: conversation.providerThreadId,
            providerModel: conversation.providerModel,
            providerState: 'ready',
          });
          runStates.set(conversation.id, { type: 'idle' });
        }
      }
    }
    return reconciledCount;
  }

  return {
    ensureProviderSyncCheckpoint,
    reconcilePersistedTerminalTurnSubmissions,
    reconcileProviderTurnsSinceCheckpoint,
    reconcileRolloutInstructions,
    projectedProviderThreadSnapshot,
    reconcileConversationSnapshot,
  };
}

import { isAcpAgentKind } from '@zeus/ai-runtime';
import { createHash } from 'node:crypto';
import { userFacingErrorCause, type CodexBootstrapAdditionalContext, type PortableContextCompactionProgress, type PortableConversationContext, type PortableHistoryCompactionControl } from '@zeus/shared';
import type { CommandDeliveryRepository, ConversationExecutionRepository, ConversationRuntimeKind, ConversationSubmissionRepository, ZeusConversationSubmissionRecord, ZeusDatabase } from '@zeus/storage';
import {
  applyPortableContextCompaction,
  buildBoundedPortableContext,
  portableInlineHistoryBudgetBytes,
  type PortableContextCompactionPlan,
  type PortableContextTargetCapabilities,
  PortableConversationContextBuilder,
} from './conversationPortableContext.js';
import type { ManagedPortableContextStore } from './managedPortableContextStore.js';

export interface ConversationExecutionRoute {
  /** 上下文容量不参与路由指纹，不能因此隐式新建线程。 */
  contextCapacity?: unknown;
  runtimeKind: ConversationRuntimeKind;
  connectionId: string | null;
  credentialSlotId: string | null;
  endpointIdentity: string;
  protocolFamily: string;
  modelId: string;
  effort: string | null;
  serviceTier: string | null;
  permissionMode: string;
  collaborationMode: string;
  workspaceIdentity: unknown;
  providerId: string | null;
  providerModel: string;
  providerProtocolVersion: string | null;
  providerBinaryVersion: string | null;
}

export interface ConversationSegmentLifecycle {
  readonly requiresNewSegment: boolean;
  readonly newSegmentReason: 'initial' | 'route_changed' | null;
  readonly portableContext: PortableConversationContext | null;
  readonly codexBootstrapAdditionalContext: CodexBootstrapAdditionalContext | null;
  readonly contextCompactionPlan: PortableContextCompactionPlan | null;
  /** 按已解析的 Skill、插件指令与本轮正文复核有界交接预算，超限时按需物化只读 JSONL 原件。 */
  planPreparedHistory(currentInput: number | { utf8Bytes: number; estimatedTokens?: number }): void;
  prepare(submission: ZeusConversationSubmissionRecord): Promise<void>;
  beginDispatch(): Promise<void>;
  nativeSessionReady(input: {
    nativeSessionId: string;
    nativeSessionPath?: string | null;
    providerId?: string | null;
    providerModel?: string | null;
    providerProtocolVersion?: string | null;
    providerBinaryVersion?: string | null;
    observedAt: string;
  }): void;
  adapterSerialized(configuration: unknown, evidence: unknown, observedAt: string): void;
  beginContextCompaction(observedAt: string): Promise<PortableHistoryCompactionControl>;
  completeContextCompaction(input: {
    summary: string;
    usage: {
      inputTokens: number | null;
      cachedInputTokens: number | null;
      cacheWriteInputTokens: number | null;
      outputTokens: number | null;
      reasoningOutputTokens: number | null;
      totalTokens: number | null;
    };
    evidence: unknown;
    completedAt: string;
    /** Pi 会保留摘要后的原文，按 SDK 已确认的覆盖范围落盘。 */
    summarizedEntries?: number;
  }): Promise<void>;
  failContextCompaction(error: unknown, failedAt: string): Promise<void>;
  bindCommandDelivery(input: { outboxId: string; providerId: string; providerGenerationId?: string | null }): void;
  markProviderWriteStarted(): void;
  /** 已有明确拒绝回执时可保留当前派发租约供原提交重试。 */
  rejectBeforeAcceptance(error: unknown, occurredAt: string, options?: { retry: true }): Promise<void>;
  acceptSynchronously(input: { providerTurnId: string; acceptedAt: string; runtimeEvidence: unknown; providerEcho?: unknown }): string;
  fail(error: unknown, occurredAt: string): Promise<void>;
}

interface CoordinatorOptions {
  db: ZeusDatabase;
  execution: ConversationExecutionRepository;
  submissions: ConversationSubmissionRepository;
  portableContexts: ManagedPortableContextStore;
  commandDeliveries?: CommandDeliveryRepository;
  now: () => string;
  publishCompactionProgress?(conversationId: string, submissionId: string): void;
  /** 派发换链前停止旧目标控制器，失败时不得创建新执行分段。 */
  beforeRouteSwitch?(input: { conversationId: string; nativeSessionId: string | null; runtimeKind: ConversationRuntimeKind }): Promise<void>;
  /** 同步校验整棵子会话树的执行上限，使用现有派发占用防止并发穿透。 */
  assertDispatchAllowed?(conversationId: string, leasedConversationIds: readonly string[]): void;
}

interface ActiveContextCompaction {
  submissionId: string;
  abort: AbortController;
  progress: PortableContextCompactionProgress;
}

/**
 * 产品会话唯一执行协调器。
 * Provider 适配器只报告原生会话、请求写入和运行时接纳，不再自行决定分段提升与历史序号。
 */
export class ConversationExecutionCoordinator {
  private readonly portableContext: PortableConversationContextBuilder;
  private readonly leases = new Map<string, string>();
  private readonly compactions = new Map<string, ActiveContextCompaction>();

  constructor(private readonly options: CoordinatorOptions) {
    this.portableContext = new PortableConversationContextBuilder(options.execution);
  }

  /** 进度与队列快照一起读取，切回会话时仍能拿到当前批次。 */
  contextCompactionProgress(conversationId: string): PortableContextCompactionProgress | null {
    return this.compactions.get(conversationId)?.progress ?? null;
  }

  /** 只停止当前会话的摘要轮次，过期按钮不能碰到已开始的正式轮次。 */
  stopContextCompaction(conversationId: string, turnId: string): string | null {
    const active = this.compactions.get(conversationId);
    if (!active || active.progress.turnId !== turnId) return null;
    if (!active.abort.signal.aborted) {
      active.progress = { ...active.progress, stopping: true };
      active.abort.abort(executionError('ZEUS_CONTEXT_COMPACTION_CANCELLED', '已停止整理历史，消息尚未发送。'));
      this.options.publishCompactionProgress?.(conversationId, active.submissionId);
    }
    return active.submissionId;
  }

  createLifecycle(input: { conversationId: string; route: ConversationExecutionRoute; targetCapabilities: PortableContextTargetCapabilities; userHistoryContent: unknown }): ConversationSegmentLifecycle {
    const current = this.options.execution.currentSegment(input.conversationId);
    const currentSnapshot = current?.executionSnapshotId ? this.options.execution.getExecutionSnapshot(current.executionSnapshotId) : undefined;
    const desiredFingerprint = routeFingerprint(input.route);
    const routeChanged = Boolean(current && (current.runtimeKind !== input.route.runtimeKind || currentSnapshot?.routeFingerprint !== desiredFingerprint));
    // 同一 Provider 会话的上下文生命周期由 Provider 自己管理；Zeus 只在首次创建或真实换路由时建立新分段。
    const requiresNewSegment = !current || routeChanged;
    const newSegmentReason = !current ? 'initial' : routeChanged ? 'route_changed' : null;
    const rawPortableContext = requiresNewSegment ? this.portableContext.build(input.conversationId, input.targetCapabilities) : null;
    let portableContext = rawPortableContext;
    let historyBounded = !rawPortableContext?.entries.length;
    const applyBoundedHistory = (preparedFixedInput?: { utf8Bytes: number; estimatedTokens?: number }): void => {
      if (!rawPortableContext?.entries.length) return;
      const maxInlineBytes = portableInlineHistoryBudgetBytes(input.route.runtimeKind, input.targetCapabilities, preparedFixedInput);
      portableContext = buildBoundedPortableContext(rawPortableContext, {
        runtime: input.route.runtimeKind,
        maxInlineBytes,
        materializeHistoryFile: (full) => this.options.portableContexts.materializeHistoryJsonl(full),
      });
      historyBounded = true;
    };
    /** ACP 需等本轮插件指令与 Skill 解析后再按实际固定输入计算内联上限；其余运行时立即物化有界交接。 */
    if (!isAcpAgentKind(input.route.runtimeKind)) applyBoundedHistory();
    /** 跨路由交接采用「完整只读 JSONL + 有界内联上下文」，不再自动触发多批次摘要压缩。 */
    const contextCompactionPlan = null as PortableContextCompactionPlan | null;
    let executionSnapshotId: string | null = null;
    let switchOperationId: string | null = null;
    let segmentId: string | null = current?.id ?? null;
    let submissionId: string | null = null;
    let providerWriteStarted = false;
    let acceptedByRuntime = false;
    let nativeSessionId: string | null = current?.nativeSessionId ?? null;
    let commandDelivery: { outboxId: string; providerId: string; providerGenerationId: string | null } | null = null;
    let commandDeliverySettled = false;
    let portableContextId: string | null = null;
    let compactionStartedAt: string | null = null;
    let compactionCompleted = false;
    let activeCompaction: ActiveContextCompaction | null = null;
    const clearCompaction = (publish = true): void => {
      if (!activeCompaction || this.compactions.get(input.conversationId) !== activeCompaction) return;
      this.compactions.delete(input.conversationId);
      if (publish) this.options.publishCompactionProgress?.(input.conversationId, activeCompaction.submissionId);
    };

    const codexAdditionalContext = (): CodexBootstrapAdditionalContext | null => {
      if (!historyBounded) applyBoundedHistory();
      if (!portableContext) return null;
      return this.portableContext.toCodexAdditionalContext(portableContext, input.route.workspaceIdentity);
    };

    return {
      requiresNewSegment,
      newSegmentReason,
      get portableContext() {
        return portableContext;
      },
      get codexBootstrapAdditionalContext() {
        return codexAdditionalContext();
      },
      get contextCompactionPlan() {
        return compactionCompleted ? null : contextCompactionPlan;
      },
      planPreparedHistory(currentInput) {
        const prepared = typeof currentInput === 'number' ? { utf8Bytes: currentInput, estimatedTokens: currentInput } : currentInput;
        applyBoundedHistory(prepared);
      },
      prepare: async (submission) => {
        if (!this.options.execution.isDispatchEnabled()) throw executionError('ZEUS_CONVERSATION_DISPATCH_DISABLED', '统一会话存储仍在启动检查中，暂不允许派发。');
        if (submission.conversationId !== input.conversationId) throw executionError('ZEUS_CONVERSATION_SUBMISSION_SCOPE_MISMATCH', '提交不属于当前产品会话。');
        submissionId = submission.id;
        const existingSnapshot = submission.executionSnapshotId ? this.options.execution.getExecutionSnapshot(submission.executionSnapshotId) : undefined;
        const snapshotRouteChanged = Boolean(existingSnapshot && existingSnapshot.routeFingerprint !== desiredFingerprint);
        /**
         * 尚未被 Provider 接受的提交，其冻结路由只是入队当时的配置快照；用户此刻选定的模型与引擎才是这次发送的真实目标，
         * 因此按当前路由重建快照后继续派发。否则引擎迁移（codex → pi）会让队列里的消息永久停在「排队中」：
         * 路由指纹一旦因迁移而不同，这条提交就再也无法通过校验，既发不出去也无法自愈。
         * 已被 Provider 接受的提交仍按原样拒绝，避免运行中的轮次被中途换模型。
         */
        if (snapshotRouteChanged && submission.providerTurnId) {
          throw executionError('ZEUS_CONVERSATION_ROUTE_SNAPSHOT_MISMATCH', '提交冻结的语义路由与本次派发目标不一致。');
        }
        const snapshot =
          (existingSnapshot && !snapshotRouteChanged ? existingSnapshot : undefined) ??
          this.options.execution.createExecutionSnapshot({
            conversationId: input.conversationId,
            runtimeKind: input.route.runtimeKind,
            connectionId: input.route.connectionId,
            credentialSlotId: input.route.credentialSlotId,
            endpointIdentity: input.route.endpointIdentity,
            protocolFamily: input.route.protocolFamily,
            modelId: input.route.modelId,
            effort: input.route.effort,
            serviceTier: input.route.serviceTier,
            permissionMode: input.route.permissionMode,
            collaborationMode: input.route.collaborationMode,
            workspaceIdentity: input.route.workspaceIdentity,
            contextCapacity: input.route.contextCapacity,
            createdAt: this.options.now(),
          });
        executionSnapshotId = snapshot.id;
        this.options.execution.freezeSubmissionExecutionSnapshot({
          conversationId: input.conversationId,
          submissionId: submission.id,
          executionSnapshotId: snapshot.id,
        });
        if (!existingSnapshot || snapshotRouteChanged) {
          this.options.execution.appendConfigEvidence({
            conversationId: input.conversationId,
            submissionId: submission.id,
            layer: 'selected',
            configuration: { ...routeConfiguration(input.route), contextCapacity: input.route.contextCapacity ?? null },
            evidence: { source: 'composer_request' },
            observedAt: snapshot.createdAt,
          });
          this.options.execution.appendConfigEvidence({
            conversationId: input.conversationId,
            submissionId: submission.id,
            layer: 'frozen',
            configuration: { ...routeConfiguration(input.route), contextCapacity: input.route.contextCapacity ?? null },
            evidence: { executionSnapshotId: snapshot.id, routeFingerprint: snapshot.routeFingerprint },
            observedAt: snapshot.createdAt,
          });
        }
        await this.options.db.save();
      },
      beginDispatch: async () => {
        if (!submissionId || !executionSnapshotId) throw executionError('ZEUS_CONVERSATION_SEGMENT_NOT_PREPARED', '提交尚未冻结执行快照。');
        if (!historyBounded) applyBoundedHistory();
        if (rawPortableContext?.entries.length && input.route.runtimeKind === 'codex' && !input.targetCapabilities.contextWindow) {
          throw executionError('ZEUS_CONTEXT_MODEL_WINDOW_UNAVAILABLE', '无法确认目标 Codex 模型窗口，历史尚未发送。');
        }
        const activeLease = this.leases.get(input.conversationId);
        if (activeLease && activeLease !== submissionId) throw executionError('ZEUS_CONVERSATION_EXECUTION_LEASE_HELD', '产品会话已有一个活动切换操作。');
        this.leases.set(input.conversationId, submissionId);
        try {
          this.options.assertDispatchAllowed?.(input.conversationId, [...this.leases.keys()]);
          // 同一路由续发也必须先收口已终态 submission 遗留的开放切换，不能只在创建新分段时自愈。
          this.options.execution.ensureSwitchSlotAvailable({ conversationId: input.conversationId, submissionId, occurredAt: this.options.now() });
          // 只有真实队首开始派发时才固定模型历史水位；入队阶段只冻结路由与权限配置。
          if (portableContext && !portableContextId) {
            portableContextId = this.options.portableContexts.record({
              conversationId: input.conversationId,
              throughModelHistorySequence: portableContext.throughModelHistorySequence,
              targetExecutionSnapshotId: executionSnapshotId,
              status: contextCompactionPlan ? 'compacting' : 'ready',
              content: portableContext,
              capabilityLosses: portableContext.capabilityLosses,
              estimatedInputTokens: contextCompactionPlan?.estimatedInputTokens ?? null,
              occurredAt: this.options.now(),
            });
          }
          if (requiresNewSegment) {
            if (current) await this.options.beforeRouteSwitch?.({ conversationId: input.conversationId, nativeSessionId: current.nativeSessionId, runtimeKind: current.runtimeKind });
            const operation = this.options.execution.beginSwitch({
              conversationId: input.conversationId,
              submissionId,
              executionSnapshotId,
              runtimeKind: input.route.runtimeKind,
              providerId: input.route.providerId,
              providerModel: input.route.providerModel,
              providerProtocolVersion: input.route.providerProtocolVersion,
              providerBinaryVersion: input.route.providerBinaryVersion,
              createdAt: this.options.now(),
            });
            switchOperationId = operation.id;
            segmentId = operation.targetSegmentId;
          } else if (current) {
            this.options.execution.bindSubmissionToCurrentSegment({ conversationId: input.conversationId, submissionId, executionSnapshotId, segmentId: current.id });
          }
          await this.options.db.save();
        } catch (error) {
          // 业务失败由调用方统一交给 fail 收口，避免预备失败被重复结算；本地占用立即释放。
          this.releaseLease(input.conversationId, submissionId);
          throw error;
        }
      },
      nativeSessionReady: (native) => {
        if (!submissionId || !executionSnapshotId || !segmentId) throw executionError('ZEUS_CONVERSATION_SEGMENT_NOT_PREPARED', '运行分段尚未完成本地预备。');
        if (switchOperationId) {
          this.options.execution.updateProvisionalNativeIdentity(switchOperationId, { ...native, updatedAt: native.observedAt });
        } else {
          const active = this.options.execution.currentSegment(input.conversationId);
          if (!active || active.id !== segmentId || active.nativeSessionId !== native.nativeSessionId) {
            throw executionError('ZEUS_CONVERSATION_SEGMENT_IDENTITY_MISMATCH', '运行时会话身份与当前分段不一致。');
          }
        }
        nativeSessionId = native.nativeSessionId;
      },
      adapterSerialized: (configuration, evidence, observedAt) => {
        if (!submissionId) throw executionError('ZEUS_CONVERSATION_SEGMENT_NOT_PREPARED', '运行分段尚未完成本地预备。');
        this.options.execution.appendConfigEvidence({
          conversationId: input.conversationId,
          submissionId,
          segmentId,
          layer: 'adapter_serialized',
          configuration,
          evidence,
          observedAt,
        });
      },
      beginContextCompaction: async (observedAt) => {
        if (!contextCompactionPlan || !portableContext || !portableContextId || !submissionId || !segmentId) throw executionError('ZEUS_CONTEXT_COMPACTION_NOT_PREPARED', '历史整理尚未准备完成。');
        const submission = this.options.submissions.getById(submissionId);
        if (submission?.providerTurnId || (submission?.status !== 'queued' && submission?.status !== 'dispatching')) {
          throw executionError('ZEUS_CONTEXT_COMPACTION_NOT_DISPATCHABLE', '这条消息已不在待发送队列。');
        }
        if (submission.status === 'queued') this.options.submissions.updateStatus(submissionId, 'dispatching', { updatedAt: observedAt, preserveError: true });
        compactionStartedAt = observedAt;
        const turnId = stableCompactionTurnId(input.conversationId, segmentId, submissionId);
        const active: ActiveContextCompaction = { submissionId, abort: new AbortController(), progress: { turnId, batch: 0, totalBatches: 0, stopping: false } };
        activeCompaction = active;
        this.options.execution.appendProcessItem({
          conversationId: input.conversationId,
          turnId,
          segmentId,
          kind: 'context_compaction',
          status: 'in_progress',
          title: '上下文压缩',
          detail: { model: input.route.modelId, estimatedInputTokens: contextCompactionPlan.estimatedInputTokens },
          sourceEventId: `context-compaction:${submissionId}`,
          startedAt: observedAt,
        });
        await this.options.db.save();
        this.compactions.set(input.conversationId, active);
        this.options.publishCompactionProgress?.(input.conversationId, submissionId);
        return {
          signal: active.abort.signal,
          onBatch: (batch, totalBatches) => {
            if (active.abort.signal.aborted || this.compactions.get(input.conversationId) !== active) return;
            active.progress = { ...active.progress, batch, totalBatches };
            this.options.publishCompactionProgress?.(input.conversationId, active.submissionId);
          },
        };
      },
      completeContextCompaction: async (completed) => {
        if (!contextCompactionPlan || !portableContext || !portableContextId || !submissionId || !segmentId || compactionCompleted) return;
        activeCompaction?.abort.signal.throwIfAborted();
        const prefixLength = completed.summarizedEntries ?? contextCompactionPlan.prefixEntries.length;
        if (prefixLength > 0) {
          const plan =
            completed.summarizedEntries === undefined ? contextCompactionPlan : { ...contextCompactionPlan, prefixEntries: portableContext.entries.slice(0, prefixLength), recentEntries: portableContext.entries.slice(prefixLength) };
          applyPortableContextCompaction(portableContext, plan, completed.summary, input.route.runtimeKind);
        }
        const turnId = stableCompactionTurnId(input.conversationId, segmentId, submissionId);
        const request = this.options.execution.observeModelRequest({
          conversationId: input.conversationId,
          turnId,
          segmentId,
          requestKind: 'context_compaction',
          modelId: input.route.modelId,
          contextWindow: input.targetCapabilities.contextWindow,
          inputTokens: completed.usage.inputTokens,
          cachedInputTokens: completed.usage.cachedInputTokens,
          cacheWriteInputTokens: completed.usage.cacheWriteInputTokens,
          outputTokens: completed.usage.outputTokens,
          reasoningOutputTokens: completed.usage.reasoningOutputTokens,
          totalTokens: completed.usage.totalTokens,
          estimatedUsd: null,
          usageComplete: Object.values(completed.usage).every((value) => value !== null),
          providerRequestId: null,
          firstVisibleOutputAt: null,
          firstTextOutputAt: null,
          completedAt: completed.completedAt,
          measurementComplete: false,
          occurredAt: completed.completedAt,
        });
        this.options.portableContexts.update({ id: portableContextId, status: prefixLength > 0 ? 'compacted' : 'ready', content: portableContext, updatedAt: completed.completedAt });
        if (prefixLength > 0)
          this.options.execution.recordContextCheckpoint({
            conversationId: input.conversationId,
            portableContextId,
            routeFingerprint: desiredFingerprint,
            throughModelHistorySequence: portableContext.throughModelHistorySequence,
            requestUsageId: request.id,
            summary: { summary: completed.summary, evidence: completed.evidence, summarizedPrefix: true },
            status: 'completed',
            occurredAt: completed.completedAt,
          });
        this.options.execution.appendProcessItem({
          conversationId: input.conversationId,
          turnId,
          segmentId,
          kind: 'context_compaction',
          status: 'completed',
          title: '上下文压缩',
          detail: { model: input.route.modelId, usage: completed.usage, evidence: completed.evidence },
          sourceEventId: `context-compaction:${submissionId}`,
          startedAt: compactionStartedAt ?? completed.completedAt,
          completedAt: completed.completedAt,
        });
        compactionCompleted = true;
        clearCompaction(false);
        try {
          await this.options.db.save();
        } finally {
          this.options.publishCompactionProgress?.(input.conversationId, submissionId);
        }
      },
      failContextCompaction: async (error, failedAt) => {
        if (!compactionStartedAt || compactionCompleted || !contextCompactionPlan || !portableContext || !portableContextId || !submissionId || !segmentId) return;
        const cancelled = activeCompaction?.abort.signal.aborted;
        const failure = serializeError(error);
        const turnId = stableCompactionTurnId(input.conversationId, segmentId, submissionId);
        this.options.portableContexts.update({ id: portableContextId, status: 'failed', content: portableContext, updatedAt: failedAt });
        if (!cancelled)
          this.options.execution.recordContextCheckpoint({
            conversationId: input.conversationId,
            portableContextId,
            routeFingerprint: desiredFingerprint,
            throughModelHistorySequence: portableContext.throughModelHistorySequence,
            requestUsageId: null,
            summary: { failure },
            status: 'failed',
            occurredAt: failedAt,
          });
        this.options.execution.appendProcessItem({
          conversationId: input.conversationId,
          turnId,
          segmentId,
          kind: 'context_compaction',
          status: 'failed',
          title: cancelled ? '已停止整理历史' : '上下文压缩失败',
          detail: failure,
          sourceEventId: `context-compaction:${submissionId}`,
          startedAt: compactionStartedAt ?? failedAt,
          completedAt: failedAt,
        });
        await this.options.db.save();
      },
      bindCommandDelivery: (delivery) => {
        if (!this.options.commandDeliveries) throw executionError('ZEUS_COMMAND_DELIVERY_STORE_REQUIRED', '会话派发没有可用的耐久 Command Delivery Store。');
        if (commandDelivery && commandDelivery.outboxId !== delivery.outboxId && !commandDeliverySettled) {
          throw executionError('ZEUS_COMMAND_DELIVERY_BINDING_CONFLICT', '同一会话提交不能绑定两个活动 Outbox 尝试。');
        }
        commandDelivery = {
          outboxId: delivery.outboxId,
          providerId: delivery.providerId,
          providerGenerationId: delivery.providerGenerationId ?? null,
        };
        commandDeliverySettled = false;
        providerWriteStarted = false;
      },
      markProviderWriteStarted: () => {
        if (providerWriteStarted) return;
        if (commandDelivery && this.options.commandDeliveries) {
          this.options.commandDeliveries.markProviderWriteStarted({ outboxId: commandDelivery.outboxId, occurredAt: this.options.now() });
        }
        providerWriteStarted = true;
      },
      rejectBeforeAcceptance: async (error, occurredAt, options) => {
        if (acceptedByRuntime) return;
        const rejection = serializeError(error);
        const mutateBusinessState = () => {
          if (options?.retry) return;
          if (switchOperationId) this.options.execution.rejectSwitchBeforeAcceptance(switchOperationId, rejection, occurredAt);
          else if (submissionId) this.options.execution.rejectCurrentSubmissionBeforeAcceptance(input.conversationId, submissionId, rejection, occurredAt);
        };
        if (commandDelivery && this.options.commandDeliveries) {
          this.options.db.durableTransactionSync(() => {
            mutateBusinessState();
            this.options.commandDeliveries!.recordOutcomeInCurrentTransaction({
              outboxId: commandDelivery!.outboxId,
              outcome: 'explicitly_rejected',
              evidence: rejection,
              providerId: commandDelivery!.providerId,
              providerGenerationId: commandDelivery!.providerGenerationId,
              nativeSessionId,
              occurredAt,
            });
            commandDeliverySettled = true;
          });
        } else {
          mutateBusinessState();
          await this.options.db.save();
        }
        if (options?.retry) {
          commandDelivery = null;
          providerWriteStarted = false;
        } else if (submissionId) this.releaseLease(input.conversationId, submissionId);
        clearCompaction();
      },
      acceptSynchronously: (accepted) => {
        if (!submissionId || !segmentId || !nativeSessionId) throw executionError('ZEUS_CONVERSATION_SEGMENT_NOT_PREPARED', '运行分段尚未完成本地预备。');
        const turnId = this.options.execution.resolveAcceptedTurnId(input.conversationId, nativeSessionId, accepted.providerTurnId, stableTurnId(input.conversationId, segmentId, accepted.providerTurnId));
        this.options.execution.appendConfigEvidence({
          conversationId: input.conversationId,
          turnId,
          submissionId,
          segmentId,
          layer: 'runtime_acknowledged',
          configuration: routeConfiguration(input.route),
          evidence: accepted.runtimeEvidence,
          observedAt: accepted.acceptedAt,
        });
        let providerMismatch = false;
        if (accepted.providerEcho !== undefined) {
          const echoed = providerConfiguration(accepted.providerEcho);
          providerMismatch =
            (echoed.modelId !== null && echoed.modelId !== input.route.modelId) || (echoed.effort !== null && echoed.effort !== input.route.effort) || (echoed.serviceTier !== undefined && echoed.serviceTier !== input.route.serviceTier);
          this.options.execution.appendConfigEvidence({
            conversationId: input.conversationId,
            turnId,
            submissionId,
            segmentId,
            layer: 'provider_echo',
            configuration: echoed.raw,
            evidence: { providerEcho: accepted.providerEcho, verifiableFields: echoed.verifiableFields },
            mismatch: providerMismatch,
            observedAt: accepted.acceptedAt,
          });
        }
        const settleCommandReceipt =
          commandDelivery && this.options.commandDeliveries
            ? () =>
                this.options.commandDeliveries!.recordOutcomeInCurrentTransaction({
                  outboxId: commandDelivery!.outboxId,
                  outcome: 'accepted',
                  evidence: {
                    runtimeEvidence: accepted.runtimeEvidence,
                    providerEchoObserved: accepted.providerEcho !== undefined,
                  },
                  providerId: commandDelivery!.providerId,
                  providerGenerationId: commandDelivery!.providerGenerationId,
                  nativeSessionId,
                  nativeTurnId: accepted.providerTurnId,
                  occurredAt: accepted.acceptedAt,
                })
            : undefined;
        if (switchOperationId) {
          this.options.execution.acceptSwitchDurably(
            {
              operationId: switchOperationId,
              providerTurnId: accepted.providerTurnId,
              turnId,
              acceptanceEvidence: accepted.runtimeEvidence,
              userHistoryContent: input.userHistoryContent,
              acceptedAt: accepted.acceptedAt,
              sourceSealReason: 'route_switched',
            },
            settleCommandReceipt,
          );
        } else {
          this.options.execution.acceptOnCurrentSegmentDurably(
            {
              conversationId: input.conversationId,
              submissionId,
              segmentId,
              providerTurnId: accepted.providerTurnId,
              turnId,
              userHistoryContent: input.userHistoryContent,
              acceptedAt: accepted.acceptedAt,
            },
            settleCommandReceipt,
          );
        }
        acceptedByRuntime = true;
        commandDeliverySettled = commandDelivery !== null;
        if (providerMismatch) {
          try {
            this.options.execution.pauseQueuedAfterConfigurationMismatch(input.conversationId, submissionId, { expected: routeConfiguration(input.route), providerEcho: accepted.providerEcho }, accepted.acceptedAt);
          } catch (error) {
            // 持久接纳已经提交后不能再向适配器抛出“未接纳”；后处理失败只保留为持久警告。
            try {
              this.options.execution.persistWarning({
                conversationId: input.conversationId,
                warningKind: 'configuration_mismatch_pause_failed',
                payload: { submissionId, error: serializeError(error) },
                occurredAt: accepted.acceptedAt,
              });
            } catch {
              // 接纳事实优先；数据库后续保存仍会暴露底层持久化故障。
            }
          }
        }
        this.releaseLease(input.conversationId, submissionId);
        return turnId;
      },
      fail: async (error, occurredAt) => {
        if (acceptedByRuntime) return;
        const failure = serializeError(error);
        const mutateBusinessState = () => {
          // 未写出用户消息时，取消、删除和替换的终态优先于迟到的准备失败。
          const currentSubmission = submissionId ? this.options.submissions.getById(submissionId) : undefined;
          if (!providerWriteStarted && currentSubmission && (currentSubmission.status === 'cancelled' || currentSubmission.status === 'deleted')) return;
          if (switchOperationId) {
            if (providerWriteStarted) this.options.execution.markOutcomeUnknown(switchOperationId, failure, occurredAt);
            else this.options.execution.failBeforeProviderWrite(switchOperationId, failure, occurredAt);
          } else if (submissionId) {
            if (providerWriteStarted) this.options.execution.markCurrentSubmissionOutcomeUnknown(input.conversationId, submissionId, failure, occurredAt);
            else this.options.execution.pauseCurrentSubmissionBeforeProviderWrite(input.conversationId, submissionId, failure, occurredAt);
          }
        };
        try {
          if (commandDelivery && this.options.commandDeliveries) {
            this.options.db.durableTransactionSync(() => {
              mutateBusinessState();
              this.options.commandDeliveries!.recordOutcomeInCurrentTransaction({
                outboxId: commandDelivery!.outboxId,
                outcome: providerWriteStarted ? 'outcome_unknown_after_write' : 'failed_before_write',
                evidence: failure,
                providerId: commandDelivery!.providerId,
                providerGenerationId: commandDelivery!.providerGenerationId,
                nativeSessionId,
                occurredAt,
              });
              commandDeliverySettled = true;
            });
          } else {
            mutateBusinessState();
            await this.options.db.save();
          }
        } finally {
          if (submissionId) this.releaseLease(input.conversationId, submissionId);
          clearCompaction();
        }
      },
    };
  }

  snapshot(conversationId: string, turnId?: string | null) {
    return this.options.execution.snapshot(conversationId, turnId);
  }

  private releaseLease(conversationId: string, submissionId: string): void {
    if (this.leases.get(conversationId) === submissionId) this.leases.delete(conversationId);
  }
}

/** 所有提交入口共用冻结路由比较，插话不能偷偷改变正在运行的模型或模式。 */
export function routeFingerprint(route: ConversationExecutionRoute): string {
  return createHash('sha256')
    .update(JSON.stringify([route.runtimeKind, route.connectionId, route.endpointIdentity, route.protocolFamily, route.modelId, route.credentialSlotId]))
    .digest('hex');
}

function routeConfiguration(route: ConversationExecutionRoute): Record<string, unknown> {
  return {
    runtimeKind: route.runtimeKind,
    connectionId: route.connectionId,
    credentialSlotId: route.credentialSlotId,
    endpointIdentity: route.endpointIdentity,
    protocolFamily: route.protocolFamily,
    modelId: route.modelId,
    effort: route.effort,
    serviceTier: route.serviceTier,
    permissionMode: route.permissionMode,
    collaborationMode: route.collaborationMode,
  };
}

function stableTurnId(conversationId: string, segmentId: string, providerTurnId: string): string {
  return `conversation_turn_${createHash('sha256').update(`${conversationId}\0${segmentId}\0${providerTurnId}`).digest('hex').slice(0, 24)}`;
}

function stableCompactionTurnId(conversationId: string, segmentId: string, submissionId: string): string {
  return `conversation_compaction_turn_${createHash('sha256').update(`${conversationId}\0${segmentId}\0${submissionId}`).digest('hex').slice(0, 24)}`;
}

function serializeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const candidate = error as Error & { code?: unknown };
    return { name: error.name, message: error.message, code: typeof candidate.code === 'string' ? candidate.code : null, ...(error.cause ? { cause: userFacingErrorCause(error.cause) } : {}) };
  }
  return { message: String(error) };
}

function providerConfiguration(value: unknown): {
  modelId: string | null;
  effort: string | null;
  serviceTier: string | null | undefined;
  raw: Record<string, unknown>;
  verifiableFields: string[];
} {
  const raw = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const modelId = typeof raw.model === 'string' ? raw.model : typeof raw.modelId === 'string' ? raw.modelId : null;
  const effort = typeof raw.effort === 'string' ? raw.effort : typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort : null;
  const hasServiceTier = Object.prototype.hasOwnProperty.call(raw, 'serviceTier') && (raw.serviceTier === null || typeof raw.serviceTier === 'string');
  return {
    modelId,
    effort,
    serviceTier: hasServiceTier ? (raw.serviceTier as string | null) : undefined,
    raw,
    verifiableFields: [modelId !== null ? 'modelId' : null, effort !== null ? 'effort' : null, hasServiceTier ? 'serviceTier' : null].filter((entry): entry is string => entry !== null),
  };
}

function executionError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

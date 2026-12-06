import { type CodexCollaborationMode, type CodexDynamicToolSpec, type CodexThreadGoal, toCodexWireReasoningEffort } from '@zeus/ai-runtime';
import { isCodexServiceTierId, type CodexServiceTierId } from '@zeus/shared';
import { performance } from 'node:perf_hooks';
import type { ConversationDispatchPerformanceSample } from './performanceObservability.js';
import type { ConversationCollaborationMode, ConversationNextTurnSettings, ConversationRepository, ZeusConversationGoalRecord, ZeusConversationSubmissionRecord, ZeusConversationWithMessagesRecord } from '@zeus/storage';
import { ensureInitialCodexGoal } from './codexGoalApplication.js';
import type {
  ConversationDispatchContext,
  CreateCodexNativeConversationCoordinatorOptions,
  NativeAcceptedOperation,
  NativeConversationRunState,
  NativeOperationStatus,
  NativeProviderWriteLifecycle,
  NativeQueueSnapshot,
  NativeSessionCommandExecutor,
} from './codexNativeConversationContracts.js';
import {
  conversationSubmissionDispatchEnvelope,
  coordinatorError,
  defaultModeDeveloperInstructions,
  developerInstructionsFor,
  isProviderThreadArchivedError,
  parseJsonRecord,
  parseStoredConversationSubmissionDispatchEnvelope,
  providerPermissionProfile,
  requestHash,
  requireString,
  serializeError,
  toRecoverySubmissionError,
} from './codexNativeConversationPolicy.js';
import { assertCallerDoesNotOverrideCompiledContext, mergeCodexAdditionalContext } from './codexNativeContextProtocol.js';
import { prepareCodexDispatchContext } from './codexContextDispatchPreparation.js';
import { CodexProviderCommandApplicationService } from './codexProviderCommandApplication.js';
import type { CodexProviderThreadAuthorityApplication } from './codexProviderThreadAuthority.js';
import { conversationToolResultDynamicTools } from './conversationPortableContext.js';
import type { ConversationSegmentLifecycle } from './conversationExecutionCoordinator.js';
import { readDelegatedTaskText } from './localUserSubmissionProjection.js';
import { isServiceTierUnavailableError } from './codexServiceTierDowngrade.js';
import { persistThreadProviderSettings } from './codexThreadMetadataProjection.js';
import type { ZeusToolBroker } from './zeusToolRegistry.js';

/** 新建和恢复共用宿主目录；仅当当前会话存在可读来源时暴露来源读取命名空间。 */
export function codexConversationDynamicTools(
  broker: ZeusToolBroker | undefined,
  pluginTools: CodexDynamicToolSpec[] = [],
  options: { includeSourceTool?: boolean } = {},
): CodexDynamicToolSpec[] {
  const hostTools = broker
    ? options.includeSourceTool === false
      ? broker.registry.codexTools.filter((spec) => !(spec.type === 'namespace' && spec.name === 'zeus_conversation'))
      : broker.registry.codexTools
    : [];
  return [...conversationToolResultDynamicTools(), ...hostTools, ...pluginTools];
}

interface NativeConversationDispatchLease {
  submissionId: string;
  lifecycles: Set<NativeProviderWriteLifecycle>;
  rpcStartedResourceId: string | null;
  /** 创建线程不等于写出消息；只在内容写入开始时结束准备保护。 */
  contentWriteStarted: boolean;
  promise?: Promise<NativeAcceptedOperation>;
}

interface CodexNativeDispatchPipelineDependencies {
  /** 写入前重新核对宿主和提交是否仍有效。 */
  assertSubmissionDispatchable(submissionId: string): void;
  /** 关闭期间只允许收尾既有写入，不开始新派发。 */
  isClosed(): boolean;
  options: CreateCodexNativeConversationCoordinatorOptions;
  providerCommands: CodexProviderCommandApplicationService;
  providerThreadAuthority: CodexProviderThreadAuthorityApplication;
  runStates: Map<string, NativeConversationRunState>;
  contexts: Map<string, ConversationDispatchContext>;
  volatileSubmissionText: Map<string, string>;
  zeusToolBroker?: ZeusToolBroker;
  /** 记录已绑定线程是否已暴露来源读取工具，旧侧栏补齐来源时用于触发恢复刷新。 */
  threadSourceToolBound?: Map<string, boolean>;

  accepted(submission: ZeusConversationSubmissionRecord, status: NativeOperationStatus, providerThreadId: string | null, providerTurnId: string | null): NativeAcceptedOperation;

  dispatchContextForSubmission(submission: ZeusConversationSubmissionRecord): ConversationDispatchContext;

  ensureConversationExecutionContext(conversationId: string, mode: 'dispatch', allowProductConversation?: boolean): Promise<void>;

  ensureGenerationReconciled(conversationIds: readonly string[]): Promise<void>;

  executeSessionCommand: NativeSessionCommandExecutor;

  inferRunState(conversation: ZeusConversationWithMessagesRecord): NativeConversationRunState;

  markConversationProviderArchived(conversationId: string, error: unknown): void;

  nextTurnSettingsFromContext(context: ConversationDispatchContext): ConversationNextTurnSettings;

  persistProviderReportedServiceTierDowngrade(conversationId: string, submission: ZeusConversationSubmissionRecord, context: ConversationDispatchContext, actualServiceTier: string | null): void;

  /** 保存标准速度重试所用的上下文及被拒绝的原档位。 */
  persistSubmissionDispatchContext(submission: ZeusConversationSubmissionRecord, context: ConversationDispatchContext, rejectedServiceTier: CodexServiceTierId): void;

  planControlModeForSubmission(submission: ZeusConversationSubmissionRecord): ConversationCollaborationMode | null;

  projectGoal(conversationId: string, goal: CodexThreadGoal, providerTurnId: string | null, occurredAt: string): ZeusConversationGoalRecord;

  recordServiceTierDowngrade(conversationId: string, submission: ZeusConversationSubmissionRecord, context: ConversationDispatchContext, reason: 'model_unsupported' | 'app_server_rejected', actualServiceTier?: string | null): void;

  /** 回执异常后核对先到达的用户回显，不重新发送原请求。 */
  reconcilePersistedUserMessageAcceptances(conversationId: string): number;

  recoverPausedConversation(conversationId: string, mode: 'dispatch'): Promise<ZeusConversationWithMessagesRecord>;

  requireConversation(conversationId: string): ZeusConversationWithMessagesRecord;

  requestQueueDrain(): void;

  restoreArchivedProviderThread(conversationId: string): Promise<NativeQueueSnapshot>;

  submissionGoalObjective(submission: ZeusConversationSubmissionRecord): string | null;

  submissionProviderInput(submission: ZeusConversationSubmissionRecord, context: ConversationDispatchContext): Promise<Record<string, unknown>[]>;

  submissionText(submission: ZeusConversationSubmissionRecord): string;
}

export function createCodexNativeDispatchPipeline(dependencies: CodexNativeDispatchPipelineDependencies) {
  const {
    assertSubmissionDispatchable,
    isClosed,
    accepted,
    contexts,
    dispatchContextForSubmission,
    ensureConversationExecutionContext,
    ensureGenerationReconciled,
    executeSessionCommand,
    inferRunState,
    markConversationProviderArchived,
    nextTurnSettingsFromContext,
    options,
    persistProviderReportedServiceTierDowngrade,
    persistSubmissionDispatchContext,
    planControlModeForSubmission,
    projectGoal,
    providerCommands,
    providerThreadAuthority,
    recordServiceTierDowngrade,
    reconcilePersistedUserMessageAcceptances,
    recoverPausedConversation,
    requestQueueDrain,
    requireConversation,
    restoreArchivedProviderThread,
    runStates,
    submissionGoalObjective,
    submissionProviderInput,
    submissionText,
    volatileSubmissionText,
    zeusToolBroker,
  } = dependencies;
  const dispatchLeases = new Map<string, NativeConversationDispatchLease>();
  const now = options.now;
  const commandPath = () => (typeof options.commandPath === 'function' ? options.commandPath() : options.commandPath);
  const persist = () => options.db.save();
  const readyGenerationId = () => {
    const state = options.manager.getState();
    return state.type === 'ready' ? state.generationId : null;
  };

  /** 按提交身份采样实际等待；失败也保留阶段耗时，不把阶段结束当作执行成功。 */
  async function measureDispatchPhase<T>(conversationId: string, submissionId: string, phase: ConversationDispatchPerformanceSample['phase'], operation: () => Promise<T>): Promise<T> {
    const startedAt = now();
    const startedAtMs = performance.now();
    try {
      return await operation();
    } finally {
      options.recordDispatchPerformance?.({ conversationId, submissionId, phase, startedAt, completedAt: now(), durationMs: performance.now() - startedAtMs });
    }
  }

  /** 在持久队列中公开 Plugin 检查阶段；结束、取消或失败后的终态不能被清理动作覆盖。 */
  async function runPluginDispatchCheck<T>(conversationId: string, submissionId: string, phase: 'plugin_prepare' | 'user_prompt_hook', operation: () => Promise<T>): Promise<T> {
    options.submissions.updateStatus(submissionId, 'dispatching', { pausedReason: 'plugin_hook', preserveError: true, preserveSubmissionOutcome: true, updatedAt: now() });
    await persist();
    options.broadcast('conversation.queue.changed', { conversationId, submissionId });
    try {
      return await measureDispatchPhase(conversationId, submissionId, phase, operation);
    } finally {
      const current = options.submissions.getById(submissionId);
      if (current?.status === 'dispatching' && current.pausedReason === 'plugin_hook') {
        options.submissions.updateStatus(submissionId, 'dispatching', { pausedReason: null, preserveError: true, preserveSubmissionOutcome: true, updatedAt: now() });
        await persist();
        options.broadcast('conversation.queue.changed', { conversationId, submissionId });
      }
    }
  }

  /** 迟到结果不得把已结束或已替换的提交改回排队状态。 */
  function dispatchStopped(submissionId: string): boolean {
    const current = options.submissions.getById(submissionId);
    return isClosed() || !current || current.status === 'cancelled' || current.status === 'deleted';
  }

  function dispatchSubmission(
    conversationInput: ZeusConversationWithMessagesRecord | ReturnType<ConversationRepository['create']>,
    submission: ZeusConversationSubmissionRecord,
    providerWriteLifecycle?: NativeProviderWriteLifecycle,
    providerArchiveRecoveryAttempted = false,
    segmentLifecycle?: ConversationSegmentLifecycle,
  ): Promise<NativeAcceptedOperation> {
    assertSubmissionDispatchable(submission.id);
    const activeLease = dispatchLeases.get(conversationInput.id);
    if (activeLease) {
      if (activeLease.submissionId !== submission.id) {
        const conversation = options.conversations.getById(conversationInput.id);
        return Promise.resolve(accepted(submission, 'queued', conversation?.providerThreadId ?? null, null));
      }
      attachDispatchLifecycle(activeLease, providerWriteLifecycle);
      if (activeLease.promise) return activeLease.promise;
    }

    const lease: NativeConversationDispatchLease = {
      submissionId: submission.id,
      lifecycles: new Set(),
      rpcStartedResourceId: null,
      contentWriteStarted: false,
    };
    attachDispatchLifecycle(lease, providerWriteLifecycle);
    const promise = dispatchSubmissionWithLease(conversationInput, submission, lease, providerArchiveRecoveryAttempted, segmentLifecycle).finally(() => {
      if (dispatchLeases.get(conversationInput.id) === lease) dispatchLeases.delete(conversationInput.id);
    });
    lease.promise = promise;
    dispatchLeases.set(conversationInput.id, lease);
    return promise;
  }

  async function dispatchSubmissionWithLease(
    conversationInput: ZeusConversationWithMessagesRecord | ReturnType<ConversationRepository['create']>,
    submission: ZeusConversationSubmissionRecord,
    lease: NativeConversationDispatchLease,
    providerArchiveRecoveryAttempted: boolean,
    segmentLifecycle?: ConversationSegmentLifecycle,
    serviceTierFallbackAttempted = false,
    turnStartRetryAttempted = false,
    retryProviderThreadId: string | null = null,
  ): Promise<NativeAcceptedOperation> {
    /** 异步阶段始终沿用同一会话身份，不依赖恢复过程重赋值的记录对象。 */
    const conversationId = conversationInput.id;
    let conversation = options.conversations.getById(conversationId);
    if (!conversation) throw coordinatorError('ZEUS_NATIVE_CONVERSATION_NOT_FOUND', 'Native conversation was not found.');
    try {
      await measureDispatchPhase(conversationId, submission.id, 'execution_context', () => ensureConversationExecutionContext(conversationId, 'dispatch', segmentLifecycle?.requiresNewSegment === true));
      assertSubmissionDispatchable(submission.id);
      const recoveryState = runStates.get(conversation.id) ?? inferRunState(conversation);
      if (!segmentLifecycle?.requiresNewSegment && recoveryState.type === 'paused' && recoveryState.reason === 'provider_stop_pending') {
        return accepted(submission, 'queued', conversation.providerThreadId, null);
      }
      if (!segmentLifecycle?.requiresNewSegment && recoveryState.type === 'paused' && recoveryState.reason === 'recovery_required') {
        conversation = await recoverPausedConversation(conversation.id, 'dispatch');
        assertSubmissionDispatchable(submission.id);
      }
    } catch (error) {
      // 目录恢复尚未写出消息，统一记录准备失败；取消和删除仍由生命周期保留终态。
      await segmentLifecycle?.fail(error, now());
      if (dispatchStopped(submission.id)) {
        return accepted(submission, 'interrupted', conversation.providerThreadId, null);
      }
      // 写入前的目录失败沿用恢复入口；未知写入结果不能被通用恢复状态覆盖。
      if (!segmentLifecycle || options.submissions.getById(submission.id)?.pausedReason === 'preflight_failed') {
        options.submissions.updateStatus(submission.id, 'paused', {
          pausedReason: 'recovery_required',
          error: toRecoverySubmissionError(error),
          updatedAt: now(),
        });
      }
      runStates.set(conversation.id, { type: 'paused', reason: 'recovery_required' });
      await persist();
      options.broadcast('conversation.native.recovery_failed', {
        conversationId: conversation.id,
        providerThreadId: conversation.providerThreadId,
        submissionId: submission.id,
        error: serializeError(error),
      });
      return accepted(submission, 'recovery_required', conversation.providerThreadId, null);
    }
    const context = dispatchContextForSubmission(submission);
    if (conversation.permissionMode !== context.permissionMode) options.conversations.updatePermissionMode(conversation.id, context.permissionMode);
    if (conversation.collaborationMode !== context.workMode) options.conversations.updateCollaborationMode(conversation.id, context.workMode);
    conversation = segmentLifecycle?.requiresNewSegment ? conversation : requireConversation(conversation.id);
    contexts.set(conversation.id, context);
    let candidateProviderThreadId = retryProviderThreadId;
    let commandOutboxId: string | null = null;
    let commandTraceIdentity: string | null = null;
    let commandProviderGenerationId: string | null = null;
    let providerWriteStarted = false;
    let threadStartedForSubmission = false;
    try {
      if (!segmentLifecycle?.requiresNewSegment) await ensureGenerationReconciled([conversation.id]);
      assertSubmissionDispatchable(submission.id);
      conversation = options.conversations.getById(conversation.id) ?? conversation;
      if (!segmentLifecycle?.requiresNewSegment && conversation.providerThreadId) {
        const reconciledState = runStates.get(conversation.id) ?? inferRunState(conversation);
        if (reconciledState.type === 'active') {
          providerThreadAuthority.observe(conversation.id, conversation.providerThreadId);
          return accepted(submission, 'queued', conversation.providerThreadId, null);
        }
        if (reconciledState.type === 'waiting' || reconciledState.type === 'dispatching') return accepted(submission, 'queued', conversation.providerThreadId, null);
        if (reconciledState.type !== 'idle') return accepted(submission, 'recovery_required', conversation.providerThreadId, null);
        const authority = await providerThreadAuthority.inspect(conversation, context);
        assertSubmissionDispatchable(submission.id);
        if (authority.type === 'active') return accepted(submission, 'queued', conversation.providerThreadId, null);
        conversation = requireConversation(conversation.id);
      }
      if (options.planActions.listByConversation(conversation.id).some((request) => request.status === 'pending') && !planControlModeForSubmission(submission)) {
        return accepted(submission, 'queued', conversation.providerThreadId, null);
      }
      // 所有恢复和等待检查通过后才占用统一执行权，提前返回不会留下活动占用。
      if (!serviceTierFallbackAttempted && !turnStartRetryAttempted) await segmentLifecycle?.beginDispatch();
      const freshDispatchEnvelope = conversationSubmissionDispatchEnvelope(submission);
      const existingDelivery = options.commandDeliveries.get(freshDispatchEnvelope.commandId);
      const dispatchEnvelope = existingDelivery ? parseStoredConversationSubmissionDispatchEnvelope(existingDelivery.inbox.envelopeJson, freshDispatchEnvelope) : freshDispatchEnvelope;
      const preparedDelivery = options.commandDeliveries.acceptAndPrepare({
        envelope: dispatchEnvelope,
        requestSha256: submission.requestHash,
        destinationKind: 'provider_turn',
        destinationId: 'codex:turn',
        resourceId: submission.id,
        occurredAt: now(),
        mutateBusinessState: () => options.submissions.updateStatus(submission.id, 'dispatching', { dispatchedAt: now() }),
      });
      commandOutboxId = preparedDelivery.outbox.id;
      commandTraceIdentity = dispatchEnvelope.traceIdentity ?? null;
      segmentLifecycle?.bindCommandDelivery({ outboxId: preparedDelivery.outbox.id, providerId: 'codex' });
      runStates.set(conversation.id, { type: 'dispatching', submissionId: submission.id });
      let providerThreadId = retryProviderThreadId ?? (segmentLifecycle?.requiresNewSegment ? null : conversation.providerThreadId);
      commandProviderGenerationId = providerThreadId ? options.manager.generationForThread(providerThreadId) : readyGenerationId();
      if (!providerThreadId && !commandProviderGenerationId) {
        commandProviderGenerationId = (
          await measureDispatchPhase(conversation.id, submission.id, 'runtime_ready', () => options.manager.ensureReady({ commandPath: commandPath(), ...(options.externalAgentHome ? { externalAgentHome: options.externalAgentHome } : {}) }))
        ).generationId;
      }
      if (!providerThreadId) {
        options.preflightCodexModelBudget({
          modelId: context.model,
          modelSourceId: context.modelSourceId,
          providerGenerationId: commandProviderGenerationId,
        });
      }
      const plugins = options.plugins;
      /** 会话变量后续可能绑定新线程；Plugin 检查始终使用本次派发的稳定产品会话身份。 */
      const pluginConversationId = conversation.id;
      const pluginPreparation = plugins
        ? await runPluginDispatchCheck(pluginConversationId, submission.id, 'plugin_prepare', () =>
            plugins.prepare({
              conversationId: pluginConversationId,
              projectId: context.projectId,
              cwd: context.projectLocalPath,
              model: context.model,
              source: providerThreadId ? 'resume' : 'startup',
              ...(providerThreadId ? {} : { prompt: readDelegatedTaskText(conversation, submission) ?? submissionText(submission) }),
            }),
          )
        : undefined;
      /** 线程级指令只保存跨模式稳定规则，不能把执行清单永久带进后续计划轮。 */
      const workspaceInstructions = options.resolveWorkspaceInstructions?.({ conversationId: conversation.id, projectId: context.projectId, cwd: context.projectLocalPath }) ?? '';
      const developerInstructions = [developerInstructionsFor(context, options.browserAutomation !== undefined), workspaceInstructions, pluginPreparation?.developerInstructions ?? ''].filter(Boolean).join('\n');
      /** 默认轮补充执行清单规则；计划轮必须把协作模板完全交还 app-server。 */
      const turnDeveloperInstructions = context.workMode === 'default' ? [developerInstructions, defaultModeDeveloperInstructions()].filter(Boolean).join('\n') : null;
      const includeSourceTool = Boolean(options.sourceContexts?.hasReadableSource(conversation.id));
      const dynamicTools = codexConversationDynamicTools(zeusToolBroker, pluginPreparation?.codexDynamicTools, { includeSourceTool });
      if (retryProviderThreadId) {
        // 首轮被拒绝后恢复已创建的候选线程，避免重新提交 thread/start 或改写其请求身份。
        const resumed = await options.manager.resumeThread({ threadId: retryProviderThreadId, cwd: context.projectLocalPath, dynamicTools, contextCapacityTokens: context.contextCapacityTokens });
        if (resumed.id !== retryProviderThreadId) throw coordinatorError('ZEUS_CODEX_THREAD_IDENTITY_MISMATCH', 'Codex returned a different thread during dispatch retry.');
        providerThreadAuthority.markSubscribed(resumed.id);
        dependencies.threadSourceToolBound?.set(resumed.id, includeSourceTool);
      } else if (providerThreadId && includeSourceTool && dependencies.threadSourceToolBound?.get(providerThreadId) === false) {
        // 既有线程原先未暴露来源读取工具，当前轮次补齐来源后通过 resumeThread 刷新工具目录。
        const resumed = await options.manager.resumeThread({ threadId: providerThreadId, cwd: context.projectLocalPath, dynamicTools, contextCapacityTokens: context.contextCapacityTokens });
        if (resumed.id !== providerThreadId) throw coordinatorError('ZEUS_CODEX_THREAD_IDENTITY_MISMATCH', 'Codex returned a different thread while updating conversation source tools.');
        providerThreadAuthority.markSubscribed(resumed.id);
        dependencies.threadSourceToolBound.set(resumed.id, true);
      }
      const providerBootstrapUtf8Bytes = Buffer.byteLength(
        JSON.stringify({
          developerInstructions,
          dynamicTools,
        }),
        'utf8',
      );
      if (!providerThreadId) {
        const profile = providerPermissionProfile(context);
        const threadRequest = {
          contextCapacityTokens: context.contextCapacityTokens ?? null,
          model: context.model,
          ...(Object.prototype.hasOwnProperty.call(context, 'serviceTier') ? { serviceTier: context.serviceTier } : {}),
          cwd: context.projectLocalPath,
          sandbox: profile.sandbox,
          approvalPolicy: profile.approvalPolicy,
          approvalsReviewer: profile.approvalsReviewer,
          developerInstructions,
          ephemeral: context.ephemeral,
          dynamicTools,
        };
        markDispatchRpcStarted(lease, submission.id);
        const thread = await measureDispatchPhase(conversation.id, submission.id, 'thread_start', () =>
          providerCommands.executeSession({
            operation: 'thread_start',
            commandKey: submission.id,
            scope: { kind: 'submission', id: submission.id },
            idempotencyKey: `thread-start:${submission.id}`,
            issuedAt: submission.createdAt,
            resourceId: submission.id,
            requestIdentity: {
              conversationId,
              model: context.model,
              modelSourceId: context.modelSourceId,
              contextCapacityTokens: context.contextCapacityTokens ?? null,
              serviceTier: Object.prototype.hasOwnProperty.call(context, 'serviceTier') ? context.serviceTier : null,
              cwd: context.projectLocalPath,
              sandbox: profile.sandbox,
              approvalPolicy: profile.approvalPolicy,
              approvalsReviewer: profile.approvalsReviewer,
              ephemeral: context.ephemeral === true,
              developerInstructionsSha256: requestHash(developerInstructions),
              dynamicToolsSha256: requestHash(dynamicTools),
            },
            providerGenerationId: commandProviderGenerationId,
            invoke: (traceIdentity) => {
              assertSubmissionDispatchable(submission.id);
              return options.manager.startThread({ ...threadRequest, traceIdentity });
            },
            recoverAccepted: (nativeSessionId) => options.manager.readThread({ threadId: nativeSessionId }),
            isExplicitRejection: isRuntimeRejected,
            nativeSessionId: (acceptedThread) => acceptedThread.id,
            acceptedProviderGenerationId: (acceptedThread) => options.manager.generationForThread(acceptedThread.id),
          }),
        );
        providerThreadId = thread.id;
        threadStartedForSubmission = true;
        providerThreadAuthority.markSubscribed(thread.id);
        dependencies.threadSourceToolBound?.set(thread.id, includeSourceTool);
        candidateProviderThreadId = thread.id;
        segmentLifecycle?.nativeSessionReady({
          nativeSessionId: thread.id,
          nativeSessionPath: typeof thread.path === 'string' ? thread.path : null,
          providerId: 'codex',
          providerModel: context.model,
          providerProtocolVersion: 'app-server',
          observedAt: now(),
        });
        if (!segmentLifecycle?.requiresNewSegment) {
          conversation = options.conversations.bindProvider(conversation.id, {
            providerId: 'codex',
            providerThreadId: thread.id,
            providerModel: context.model,
            providerState: 'ready',
          });
          persistThreadProviderSettings(options.conversations, conversation.id, thread);
        }
        await persist();
        if (!segmentLifecycle?.requiresNewSegment) {
          options.broadcast('conversation.transport.changed', {
            conversationId: conversation.id,
            transportKind: 'codex_native',
            providerState: conversation.providerState,
            providerThreadId: conversation.providerThreadId,
          });
          options.broadcast('conversation.thread.changed', {
            conversationId: conversation.id,
            providerThreadId: conversation.providerThreadId,
            providerState: conversation.providerState,
          });
        }
      } else if (segmentLifecycle && !retryProviderThreadId) {
        segmentLifecycle.nativeSessionReady({
          nativeSessionId: providerThreadId,
          nativeSessionPath: conversation.providerThreadPath,
          observedAt: now(),
        });
      }
      // 新建和同线程恢复均完成后记录本轮配置，后续真实用量才能对应这个窗口。
      segmentLifecycle?.adapterSerialized(
        { kind: 'context_capacity', contextCapacityTokens: context.contextCapacityTokens ?? null },
        { adapter: 'codex_app_server', method: threadStartedForSubmission ? 'thread/start' : 'thread/resume' },
        now(),
      );
      providerThreadId = requireString(providerThreadId, 'provider thread id');
      commandProviderGenerationId = options.manager.generationForThread(providerThreadId);
      if (segmentLifecycle && commandOutboxId) {
        segmentLifecycle.bindCommandDelivery({
          outboxId: commandOutboxId,
          providerId: 'codex',
          providerGenerationId: commandProviderGenerationId,
        });
      }
      /** Skill 直接使用提交时解析的当前路径，文件后续修改或删除按实际状态生效。 */
      const providerInput = await submissionProviderInput(submission, context);
      const pluginPromptContext = plugins
        ? await runPluginDispatchCheck(pluginConversationId, submission.id, 'user_prompt_hook', () =>
            plugins.beforeUserPrompt({
              conversationId: pluginConversationId,
              prompt: providerInput,
              permissionMode: context.permissionMode,
            }),
          )
        : undefined;
      const profile = providerPermissionProfile(context);
      const serializedAt = now();
      const wireEffort = toCodexWireReasoningEffort(context.effort) ?? null;
      /** 线程设置与当前轮次共用同一份冻结模式，禁止两次序列化产生漂移。 */
      const collaborationMode: CodexCollaborationMode = {
        mode: context.workMode,
        settings: {
          model: context.model,
          reasoning_effort: wireEffort,
          /** 计划轮必须由 app-server 注入原生模板；稳定宿主规则已经通过 thread/start 交付。 */
          developer_instructions: turnDeveloperInstructions,
        },
      };
      segmentLifecycle?.adapterSerialized({ collaborationMode: collaborationMode.mode }, { adapter: 'codex_app_server', method: 'thread/settings/update', protocol: 'openai_responses' }, serializedAt);
      segmentLifecycle?.adapterSerialized(
        {
          model: context.model,
          effort: wireEffort,
          serviceTier: Object.prototype.hasOwnProperty.call(context, 'serviceTier') ? context.serviceTier : null,
          collaborationMode: context.workMode,
          permissionMode: context.permissionMode,
        },
        { adapter: 'codex_app_server', method: 'turn/start', protocol: 'openai_responses' },
        serializedAt,
      );
      const preparedContext = await measureDispatchPhase(conversation.id, submission.id, 'context_compile', () =>
        prepareCodexDispatchContext({
          manager: options.manager,
          providerCommands,
          compileDispatchContext: options.compileDispatchContext,
          plugins: options.plugins,
          segmentLifecycle,
          conversation: { id: conversationId, projectId: context.projectId },
          submission: { id: submission.id, createdAt: submission.createdAt },
          providerGenerationId: commandProviderGenerationId,
          providerInput,
          providerBootstrapUtf8Bytes,
          threadStartedForSubmission,
          context: {
            projectLocalPath: context.projectLocalPath,
            taskId: context.taskId,
            model: context.model,
            modelSourceId: context.modelSourceId,
            serviceTier: Object.prototype.hasOwnProperty.call(context, 'serviceTier') ? context.serviceTier : undefined,
            permissionMode: context.permissionMode,
            allowCodeChanges: context.allowCodeChanges,
            additionalContext: context.additionalContext,
          },
          pluginPromptContext,
          now,
        }),
      );
      assertSubmissionDispatchable(submission.id);
      const compiledDispatchContext = preparedContext.compiled;
      const pluginCompactContext = preparedContext.pluginCompactContext;
      if (compiledDispatchContext) assertCallerDoesNotOverrideCompiledContext(context.additionalContext);
      const goalControl = options.goalControls?.getGoalControl(conversation.id);
      const transferredGoal = goalControl?.source === 'handoff' ? options.goals.get(conversation.id) : undefined;
      const initialGoalObjective = submissionGoalObjective(submission) ?? transferredGoal?.objective;
      const remainingBudget = transferredGoal?.tokenBudget === null || transferredGoal === undefined ? undefined : Math.max(0, transferredGoal.tokenBudget - transferredGoal.tokensUsed);
      // 原生接口只接受正预算；零余额使用暂停状态，真实总预算仍由 Zeus 账本保存。
      const nativeTokenBudget = remainingBudget === 0 ? null : (remainingBudget ?? null);
      const initialGoalStatus =
        transferredGoal?.tokenBudget !== null && transferredGoal && !goalControl?.usageComplete
          ? 'usageLimited'
          : remainingBudget === 0
            ? 'budgetLimited'
            : transferredGoal && !goalControl?.resumeAfterSwitch
              ? transferredGoal.status
              : 'active';
      if (transferredGoal && goalControl) {
        options.goalControls?.setGoalControl({
          ...goalControl,
          nativeSessionId: providerThreadId,
          nativeTokensOffset: transferredGoal.tokensUsed,
          nativeTimeOffset: transferredGoal.timeUsedSeconds,
          totalTokenBudget: transferredGoal.tokenBudget,
        });
        await persist();
      }
      if (initialGoalObjective) {
        const goalConversationId = conversation.id;
        await ensureInitialCodexGoal({
          conversationId: goalConversationId,
          providerThreadId,
          objective: initialGoalObjective,
          status: initialGoalStatus,
          ...(transferredGoal ? { tokenBudget: nativeTokenBudget } : {}),
          goals: options.goals,
          manager: options.manager,
          markProviderWriteStarted: () => markDispatchRpcStarted(lease, submission.id),
          execute: ({ objective, invoke, recoverAccepted }) =>
            executeSessionCommand({
              operation: 'goal_set',
              conversationId: goalConversationId,
              threadId: providerThreadId,
              commandKey: `initial-goal:${submission.id}`,
              requestIdentity: { objective, status: initialGoalStatus, tokenBudget: nativeTokenBudget },
              invoke,
              recoverAccepted,
            }),
          project: (goal) => projectGoal(goalConversationId, goal, null, now()),
          persist,
        });
        if (goalControl?.source === 'handoff') {
          options.goalControls?.setGoalControl({ ...(options.goalControls.getGoalControl(conversation.id) ?? goalControl), source: 'codex', nativeSessionId: providerThreadId, resumeAfterSwitch: false });
          await persist();
        }
      }
      const additionalContext = mergeCodexAdditionalContext(segmentLifecycle?.codexBootstrapAdditionalContext, compiledDispatchContext?.codexAdditionalContext, context.additionalContext, pluginPromptContext, pluginCompactContext);
      assertSubmissionDispatchable(submission.id);
      await measureDispatchPhase(conversation.id, submission.id, 'provider_settings', () =>
        options.manager.setThreadCollaborationMode({
          threadId: providerThreadId,
          cwd: context.projectLocalPath,
          collaborationMode,
          traceIdentity: commandTraceIdentity,
        }),
      );
      assertSubmissionDispatchable(submission.id);
      const turn = await measureDispatchPhase(conversation.id, submission.id, 'turn_start', () =>
        options.manager.startTurn({
          threadId: providerThreadId,
          traceIdentity: commandTraceIdentity,
          clientUserMessageId: submission.clientMessageId,
          input: providerInput,
          ...(additionalContext ? { additionalContext } : {}),
          beforeRequestWrite: () => {
            // 线程设置不携带用户消息。只在 turn/start 即将发送时锁定该提交的送达状态。
            assertSubmissionDispatchable(submission.id);
            if (segmentLifecycle) segmentLifecycle.markProviderWriteStarted();
            else options.commandDeliveries.markProviderWriteStarted({ outboxId: requireString(commandOutboxId, 'command outbox id'), occurredAt: now() });
            providerWriteStarted = true;
            lease.contentWriteStarted = true;
            markDispatchRpcStarted(lease, submission.id);
          },
          model: context.model,
          ...(wireEffort ? { effort: wireEffort } : {}),
          ...(Object.prototype.hasOwnProperty.call(context, 'serviceTier') ? { serviceTier: context.serviceTier } : {}),
          // 请求详细推理摘要，让思考实时窗口持续展示段落正文而不只剩零散标题。
          summary: 'detailed',
          collaborationMode,
          cwd: context.projectLocalPath,
          approvalPolicy: profile.approvalPolicy,
          approvalsReviewer: profile.approvalsReviewer,
          sandboxPolicy: profile.sandbox,
        }),
      );
      volatileSubmissionText.delete(submission.id);
      const timestamp = now();
      const acceptedTurnId = segmentLifecycle?.acceptSynchronously({
        providerTurnId: turn.id,
        acceptedAt: timestamp,
        runtimeEvidence: { method: 'turn/start', turnId: turn.id, responseReceived: true },
        providerEcho: turn,
      });
      if (segmentLifecycle?.requiresNewSegment) conversation = options.conversations.getById(conversation.id) ?? conversation;
      const existingProviderTurn = options.turns.listByConversation(conversation.id).find((candidate) => candidate.providerTurnId === turn.id);
      options.turns.upsert({
        ...(existingProviderTurn ? { id: existingProviderTurn.id } : acceptedTurnId ? { id: acceptedTurnId } : {}),
        conversationId: conversation.id,
        providerThreadId,
        providerTurnId: turn.id,
        clientSubmissionId: submission.id,
        status: 'running',
        startedAt: timestamp,
        completedAt: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      const syncCheckpoint = options.syncCheckpoints.getByConversation(conversation.id);
      if (syncCheckpoint) {
        if (syncCheckpoint.providerThreadId === providerThreadId) {
          options.syncCheckpoints.advance({
            conversationId: conversation.id,
            providerThreadId,
            lastSyncedTurnId: turn.id,
            timestamp,
          });
        } else {
          options.syncCheckpoints.rebind({
            conversationId: conversation.id,
            providerThreadId,
            baselineTurnId: turn.id,
            timestamp,
          });
        }
      } else {
        options.syncCheckpoints.initialize({
          conversationId: conversation.id,
          providerThreadId,
          baselineTurnId: turn.id,
          timestamp,
        });
      }
      options.submissions.updateStatus(submission.id, 'active', {
        providerTurnId: turn.id,
        dispatchedAt: timestamp,
      });
      options.conversations.bindProvider(conversation.id, {
        providerId: 'codex',
        providerThreadId,
        providerModel: context.model,
        providerState: 'active',
      });
      if (!segmentLifecycle && commandOutboxId) {
        options.commandDeliveries.recordOutcomeInCurrentTransaction({
          outboxId: commandOutboxId,
          outcome: 'accepted',
          evidence: {
            method: 'turn/start',
            traceIdentity: commandTraceIdentity,
            turnId: turn.id,
            responseReceived: true,
          },
          providerId: 'codex',
          providerGenerationId: commandProviderGenerationId,
          nativeSessionId: providerThreadId,
          nativeTurnId: turn.id,
          occurredAt: timestamp,
        });
      }
      runStates.set(conversation.id, { type: 'active', turnId: turn.id, phase: 'prework' });
      /** 只对实际被目录校验降档的显式选择写入提示。 */
      const requestedServiceTier = parseJsonRecord(submission.inputJson).requestedServiceTier;
      if (!serviceTierFallbackAttempted && isCodexServiceTierId(requestedServiceTier) && context.serviceTier == null) {
        recordServiceTierDowngrade(conversation.id, submission, context, 'model_unsupported');
      }
      const providerSettings = options.conversations.getProviderSettingsSnapshot(conversation.id);
      if (threadStartedForSubmission && providerSettings && Object.prototype.hasOwnProperty.call(providerSettings, 'serviceTier')) {
        persistProviderReportedServiceTierDowngrade(conversation.id, submission, context, providerSettings.serviceTier ?? null);
      }
      await persist();
      options.broadcast('conversation.queue.changed', {
        conversationId: conversation.id,
        providerThreadId,
        providerTurnId: turn.id,
        submissionId: submission.id,
      });
      if (!existingProviderTurn) {
        options.broadcast('conversation.turn.started', {
          conversationId: conversation.id,
          providerThreadId,
          providerTurnId: turn.id,
          submissionId: submission.id,
          status: 'running',
          startedAt: timestamp,
        });
      }
      return accepted(submission, 'active', providerThreadId, turn.id);
    } catch (cause) {
      /** 输入已被明确拒绝，重试同一内容只会掩盖长度错误。 */
      const inputTooLong = cause instanceof Error && isRuntimeRejected(cause) && /^Input exceeds the maximum length of \d+ characters\.?$/u.test(cause.message);
      const error = inputTooLong ? Object.assign(coordinatorError('ZEUS_CODEX_INPUT_TOO_LONG', cause.message), { cause, dispatchDisposition: 'runtime_rejected' }) : cause;
      const fallbackTier = !serviceTierFallbackAttempted && isCodexServiceTierId(context.serviceTier) && isServiceTierUnavailableError(error, context.serviceTier) ? context.serviceTier : null;
      /** 需要恢复首轮线程时仍可重试一次；长度拒绝必须减少输入。 */
      const retryStart = !inputTooLong && !fallbackTier && !turnStartRetryAttempted && threadStartedForSubmission && isRuntimeRejected(error);
      if (!dispatchStopped(submission.id) && (fallbackTier || retryStart)) {
        /** 先持久化拒绝回执，再允许同一提交身份预备下一次派发。 */
        if (segmentLifecycle) await segmentLifecycle.rejectBeforeAcceptance(error, now(), { retry: true });
        else if (commandOutboxId)
          options.commandDeliveries.recordOutcome({
            outboxId: commandOutboxId,
            outcome: 'explicitly_rejected',
            evidence: serializeError(error),
            providerId: 'codex',
            providerGenerationId: commandProviderGenerationId,
            nativeSessionId: candidateProviderThreadId ?? conversation.providerThreadId,
            occurredAt: now(),
          });
        if (dispatchStopped(submission.id)) {
          await segmentLifecycle?.fail(error, now());
          return accepted(submission, 'interrupted', candidateProviderThreadId ?? conversation.providerThreadId, null);
        }
        const standardContext: ConversationDispatchContext | null = fallbackTier ? { ...context, serviceTier: null } : null;
        if (standardContext && fallbackTier) {
          persistSubmissionDispatchContext(submission, standardContext, fallbackTier);
          options.conversations.updateNextTurnSettings(conversation.id, nextTurnSettingsFromContext(standardContext));
          contexts.set(conversation.id, standardContext);
        }
        options.submissions.updateStatus(submission.id, 'queued', { providerTurnId: null, updatedAt: now() });
        runStates.set(conversation.id, { type: 'idle' });
        lease.contentWriteStarted = false;
        await persist();
        const retrySubmission = options.submissions.getById(submission.id) ?? submission;
        const retryConversation = options.conversations.getById(conversation.id) ?? conversation;
        const result = await dispatchSubmissionWithLease(
          retryConversation,
          retrySubmission,
          lease,
          providerArchiveRecoveryAttempted,
          segmentLifecycle,
          serviceTierFallbackAttempted || Boolean(fallbackTier),
          turnStartRetryAttempted || retryStart,
          candidateProviderThreadId,
        );
        if (standardContext && result.status !== 'recovery_required' && result.status !== 'provider_archived') {
          recordServiceTierDowngrade(conversation.id, retrySubmission, standardContext, 'app_server_rejected');
          await persist();
        }
        return result;
      }
      const providerArchived = isProviderThreadArchivedError(error);
      const explicitlyRejected = isRuntimeRejected(error) || providerArchived;
      const runtimeRejected = segmentLifecycle !== undefined && isRuntimeRejected(error);
      if (segmentLifecycle) {
        if (explicitlyRejected) await segmentLifecycle.rejectBeforeAcceptance(error, now());
        else await segmentLifecycle.fail(error, now());
      } else if (commandOutboxId) {
        options.commandDeliveries.recordOutcome({
          outboxId: commandOutboxId,
          outcome: explicitlyRejected ? 'explicitly_rejected' : providerWriteStarted ? 'outcome_unknown_after_write' : 'failed_before_write',
          evidence: serializeError(error),
          providerId: 'codex',
          providerGenerationId: commandProviderGenerationId,
          nativeSessionId: candidateProviderThreadId ?? conversation.providerThreadId,
          occurredAt: now(),
        });
      }
      if (dispatchStopped(submission.id) && !providerWriteStarted) return accepted(submission, 'interrupted', candidateProviderThreadId ?? conversation.providerThreadId, null);
      /** 发送前失败的模型切换已经收口，原线程可以继续承接后续提交。 */
      const failedSwitch = options.submissions.getById(submission.id);
      if (failedSwitch?.status === 'failed' && failedSwitch.pausedReason === 'route_switch_failed') {
        runStates.set(conversation.id, inferRunState(requireConversation(conversation.id)));
        options.broadcast('conversation.queue.changed', { conversationId: conversation.id, submissionId: submission.id });
        return accepted(failedSwitch, 'recovery_required', conversation.providerThreadId, null);
      }
      if (providerWriteStarted && !explicitlyRejected) {
        // 写出后的未知结果优先于通用暂停或归档恢复，不能覆盖为可重试失败。
        if (!segmentLifecycle) options.execution.markCurrentSubmissionOutcomeUnknown(conversation.id, submission.id, serializeError(error), now());
        runStates.set(conversation.id, { type: 'paused', reason: 'recovery_required' });
        reconcilePersistedUserMessageAcceptances(conversation.id);
        await persist();
        /** 回显已证明送达时返回同一轮次，避免失败响应把界面重新降成暂停。 */
        const reconciled = options.submissions.getById(submission.id);
        if (reconciled?.providerTurnId && reconciled.submissionOutcome !== 'outcome_unknown') {
          return accepted(reconciled, 'active', candidateProviderThreadId ?? conversation.providerThreadId, reconciled.providerTurnId);
        }
        options.broadcast('conversation.queue.changed', { conversationId: conversation.id, submissionId: submission.id, queueDispatchRequested: false });
        return accepted(submission, 'recovery_required', candidateProviderThreadId ?? conversation.providerThreadId, null);
      }
      if (runtimeRejected) {
        // 运行实例已明确拒绝本次写入，必须持久化失败而不是把提交留在 dispatching。
        // 上层通过 paused_reason=runtime_rejected 判定会话失败并给出可重试入口。
        options.submissions.updateStatus(submission.id, 'paused', {
          pausedReason: 'runtime_rejected',
          error: serializeError(error),
          updatedAt: now(),
        });
        runStates.set(conversation.id, { type: 'paused', reason: 'runtime_rejected' });
        await persist();
        options.broadcast('conversation.queue.changed', {
          conversationId: conversation.id,
          submissionId: submission.id,
        });
        return accepted(submission, 'recovery_required', segmentLifecycle.requiresNewSegment ? candidateProviderThreadId : conversation.providerThreadId, null);
      }
      if (segmentLifecycle?.requiresNewSegment) {
        runStates.set(conversation.id, { type: 'paused', reason: 'recovery_required' });
        options.broadcast('conversation.queue.changed', {
          conversationId: conversation.id,
          submissionId: submission.id,
        });
        return accepted(submission, 'recovery_required', candidateProviderThreadId, null);
      }
      const current = options.conversations.getById(conversation.id);
      const providerThreadId = current?.providerThreadId ?? null;
      if (context.ephemeral) {
        options.submissions.updateStatus(submission.id, 'failed', {
          resolvedAt: now(),
          error: serializeError(error),
        });
        if (current?.providerThreadId) {
          options.conversations.bindProvider(current.id, {
            providerId: 'codex',
            providerThreadId: current.providerThreadId,
            providerModel: current.providerModel,
            providerState: 'closed',
          });
        } else if (current) {
          options.conversations.updateRuntimeState(current.id, {
            status: 'failed',
            summary: 'Codex native ephemeral dispatch failed.',
          });
          options.conversations.archive(current.id);
        }
        runStates.delete(conversation.id);
        contexts.delete(conversation.id);
      } else if (providerThreadId === null && options.manager.getState().type !== 'ready') {
        options.submissions.updateStatus(submission.id, 'paused', {
          pausedReason: 'transport_unavailable',
          error: serializeError(error),
        });
        runStates.set(conversation.id, { type: 'paused', reason: 'transport_unavailable' });
      } else if (providerArchived) {
        markConversationProviderArchived(conversation.id, error);
        await persist();
        if (!providerArchiveRecoveryAttempted) {
          try {
            await restoreArchivedProviderThread(conversation.id);
            const retrySubmission = options.submissions.getById(submission.id);
            const retryConversation = options.conversations.getById(conversation.id);
            if (retrySubmission && retryConversation) return dispatchSubmissionWithLease(retryConversation, retrySubmission, lease, true, segmentLifecycle, serviceTierFallbackAttempted);
          } catch {
            // 恢复函数已保留原始消息与可重试状态。
          }
        }
        return accepted(submission, 'provider_archived', providerThreadId, null);
      } else {
        options.submissions.updateStatus(submission.id, 'paused', {
          pausedReason: 'recovery_required',
          error: serializeError(error),
        });
        runStates.set(conversation.id, { type: 'paused', reason: 'recovery_required' });
      }
      await persist();
      options.broadcast('conversation.queue.changed', {
        conversationId: conversation.id,
        submissionId: submission.id,
      });
      requestQueueDrain();
      return accepted(submission, 'recovery_required', providerThreadId, null);
    }
  }

  function attachDispatchLifecycle(lease: NativeConversationDispatchLease, lifecycle: NativeProviderWriteLifecycle | undefined): void {
    if (!lifecycle || lease.lifecycles.has(lifecycle)) return;
    lease.lifecycles.add(lifecycle);
    if (lease.rpcStartedResourceId) lifecycle.markRpcStarted(lease.rpcStartedResourceId);
  }

  function markDispatchRpcStarted(lease: NativeConversationDispatchLease, resourceId: string): void {
    assertSubmissionDispatchable(lease.submissionId);
    lease.rpcStartedResourceId = resourceId;
    for (const lifecycle of lease.lifecycles) lifecycle.markRpcStarted(resourceId);
  }

  /** 只认本宿主仍持有且尚未写出的派发，重启遗留状态不能充当活跃发送。 */
  function isPreparingDispatch(conversationId: string, submissionId?: string): boolean {
    const lease = dispatchLeases.get(conversationId);
    if (!lease || lease.contentWriteStarted || isClosed() || (submissionId !== undefined && lease.submissionId !== submissionId)) return false;
    const submission = options.submissions.getById(lease.submissionId);
    return submission?.status === 'dispatching' && !submission.providerTurnId;
  }

  return { dispatchSubmission, isPreparingDispatch };
}

function isRuntimeRejected(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'dispatchDisposition' in error && error.dispatchDisposition === 'runtime_rejected');
}

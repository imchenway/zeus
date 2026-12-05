import type { ConversationSystemMessage, ConversationSystemMessagePage } from '@zeus/shared';
import type { ConversationWorktreeOptions } from '@zeus/shared';
import type { ConversationFeatureCatalog } from '@zeus/shared';
import type { AssistantMessageMetadata, AsyncQuestionAnswer, AsyncQuestionResponse } from '@zeus/shared';
import type { UserFacingErrorCause } from '@zeus/shared';
import type {
  ConversationContextDraft,
  ConversationResource,
  ConversationReasoningTextProjection,
  ConversationRouteSwitch,
  conversationSnapshotV2StructureGeneration,
  ConversationSnapshotV2BoundedContent,
  ConversationSnapshotV2Page as SharedConversationSnapshotV2Page,
  ConversationTranscriptEnvelope,
  ConversationTranscriptPlacementBatch,
  NativeTokenUsageSnapshot as SharedNativeTokenUsageSnapshot,
  PortableContextCompactionProgress,
  TaskPushParentContextOption,
  TaskPushNoteOption,
  TaskPushParentContextSelection,
  TaskPushRelatedContextOption,
  TaskPushRelatedContextSelection,
  TurnChangeSet,
  ZeusBrowserComment,
  ZeusBrowserPreparedSubmission,
} from '@zeus/shared';
import type { ConversationListingScope } from '@zeus/storage';

export type { ConversationResource, ConversationResourcePreview, TurnChangeSet, TurnChangeSetOperationResult } from '@zeus/shared';

export type TransportState = 'disconnected' | 'connecting' | 'hydrating' | 'ready' | 'reconnecting' | 'failed';

export type ConversationState =
  'legacy_readonly' | 'native_loading' | 'native_idle' | 'starting_turn' | 'active_prework' | 'active_final_answer' | 'waiting_approval' | 'waiting_user_input' | 'interrupt_confirm' | 'interrupting' | 'turn_failed';

export type ThreadFollowMode = 'static' | 'prework_watch' | 'prework_follow' | 'user_follow' | 'turn_stage_top';
export type NativePermissionMode = 'read-only' | 'auto' | 'auto-review' | 'full-access';
export type NativeCollaborationMode = 'default' | 'plan';
export type NativeGoalStatus = 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';

export interface NativeGoalSnapshot {
  conversationId: string;
  providerThreadId: string;
  objective: string;
  status: NativeGoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  /** 为 false 时只显示已知用量，不声称总消耗准确。 */
  usageComplete?: boolean;
  timeUsedSeconds: number;
  providerCreatedAt: number;
  providerUpdatedAt: number;
  updatedAt: string;
}

export interface NativeGoalTimelineEvent {
  id: string;
  conversationId: string;
  providerThreadId: string;
  providerTurnId: string | null;
  kind: 'created' | 'edited' | 'paused' | 'resumed' | 'blocked' | 'usage_limited' | 'budget_limited' | 'completed' | 'cleared';
  objective: string | null;
  status: NativeGoalStatus | null;
  tokenBudget: number | null;
  tokensUsed: number | null;
  timeUsedSeconds: number | null;
  occurredAt: string;
}

export interface NativeGoalCapability {
  supported: boolean;
  enabled: boolean;
  stage: 'beta' | 'underDevelopment' | 'stable' | 'deprecated' | 'removed' | null;
  reason: 'available' | 'disabled' | 'agent_unsupported' | 'app_server_unsupported' | 'unverified';
}

export interface NativeGoalResponse {
  goal: NativeGoalSnapshot | null;
  timeline: NativeGoalTimelineEvent[];
  capability: NativeGoalCapability;
}

export type NativeTurnPlanStepStatus = 'pending' | 'inProgress' | 'completed';

export interface NativeTurnPlanStep {
  step: string;
  status: NativeTurnPlanStepStatus;
}

export interface NativeTurnPlanSnapshot {
  explanation: string | null;
  steps: NativeTurnPlanStep[];
}

export type SessionConversationOwner = { kind: 'project'; projectId: string; projectName: string } | { kind: 'task'; projectId: string; projectName: string; taskId: string; taskTitle: string };

interface NativeConversationAttachmentBase {
  name: string;
  mime: string;
  size: number;
  kind?: 'image' | 'file' | 'directory' | 'pasted_text';
  source?: 'picker' | 'paste' | 'drop';
  characterCount?: number;
  /** 仅保留 Codex App 同级可恢复范围内的粘贴文本，不写入服务端持久化附件。 */
  restorableText?: string;
  taskPushAttachmentKey?: string;
}

export type NativeConversationAttachment = NativeConversationAttachmentBase & ({ localPath: string; uploadRef?: never } | { localPath?: never; uploadRef: string });

export type TaskPushSupplementalAttachmentDraft = NativeConversationAttachment & { taskPushAttachmentKey: string };

export type TaskPushSupplementalAttachmentInput = {
  taskPushAttachmentKey: string;
  name: string;
  mime: string;
  size: number;
  kind: 'image' | 'file' | 'directory' | 'pasted_text';
} & ({ localPath: string; uploadRef?: never } | { localPath?: never; uploadRef: string });

export interface NativeTurnSnapshot {
  id: string;
  providerTurnId: string | null;
  submissionId: string | null;
  status: string;
  /** 轮次已交接操作任务，摘要沿用任务进度语义。 */
  operationHandoff?: true;
  /** 新分段首轮已接纳的模型切换事实。 */
  routeSwitch?: ConversationRouteSwitch;
  error?: NativeTurnFailureSnapshot | null;
  plan?: NativeTurnPlanSnapshot | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type NativeTurnFailureCategory = 'authentication' | 'rate_limit' | 'network' | 'configuration' | 'permission' | 'unknown';

export interface NativeTurnFailureSnapshot {
  /** 用于解释模型拒绝、用量限制等具体原因。 */
  cause?: UserFacingErrorCause;
  category: NativeTurnFailureCategory;
  code: string | null;
  message: string;
  providerStatus: string | null;
  additionalDetails: string[];
}

export interface NativeItemSnapshot {
  /** 用户原始创建时间，状态更新和模型确认不得改写。 */
  messageCreatedAt?: string;
  id: string;
  turnId: string;
  providerItemId: string | null;
  type: string;
  status: string;
  phase: string;
  /** 生成该条目的线协议族。 */
  protocolFamily?: string | null;
  /** 摘要、思考和工具活动共享的稳定展示阶段。 */
  stageId?: string | null;
  text: string;
  payload: Record<string, unknown>;
  resources?: ConversationResource[];
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  /** 快照、实时与分页共用的持久显示位置。 */
  transcript: ConversationTranscriptEnvelope;
}

export type NativeSubagentStatus = 'pending' | 'running' | 'waiting' | 'completed' | 'interrupted' | 'failed' | 'unknown';

/** 排队、执行和等待处理都需要保留子会话进度入口。 */
export const activeNativeSubagentStatuses: ReadonlySet<NativeSubagentStatus> = new Set(['pending', 'running', 'waiting']);

export interface NativeSubagentSummary {
  /** 服务端核实的操作代理，原生子线程不推断此字段。 */
  operation?: 'browser' | 'computer';
  /** 派发前暂停的状态及其已记录错误。 */
  startupBlock?: { error: { code: string; message: string } | null };
  /** Provider 尚未确认接纳结果，停止前需要核对。 */
  dispatchUnconfirmed?: true;
  id: string;
  parentThreadId: string | null;
  /** 实际派发子任务的父轮次。 */
  parentTurnId?: string;
  /** 已确认的操作交接轮次，供历史时间线归类。 */
  operationHandoffTurnIds?: string[];
  title: string;
  nickname: string | null;
  role: string | null;
  path: string | null;
  preview: string;
  status: NativeSubagentStatus;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface NativeSubagentListSnapshot {
  conversationId: string;
  parentThreadId: string;
  items: NativeSubagentSummary[];
}

export interface NativeSubagentThreadTurn {
  id: string;
  status: string;
  /** 原生轮次时间与输入消息时间分别保留，缺失时不猜测。 */
  startedAt: string | null;
  /** 终态没有原生结束时间时不展示耗时。 */
  completedAt: string | null;
  items: NativeItemSnapshot[];
}

export type NativeRuntimeFact<T> = { state: 'available'; value: T } | { state: 'unavailable'; reason: string };

export interface NativeRuntimeDetailsSnapshot {
  model: NativeRuntimeFact<string>;
  effort: NativeRuntimeFact<string>;
  serviceTier: NativeRuntimeFact<string | null>;
  usage: {
    serviceTier: NativeRuntimeFact<string | null>;
    totalTokens: NativeRuntimeFact<number>;
    inputTokens: NativeRuntimeFact<number>;
    outputTokens: NativeRuntimeFact<number>;
    reasoningOutputTokens: NativeRuntimeFact<number>;
    contextTokens: NativeRuntimeFact<number>;
    contextWindow: NativeRuntimeFact<number>;
    cacheHitRate: NativeRuntimeFact<number>;
    /** 原币会话估算，缺失时兼容历史美元记录。 */
    costs?: import('@zeus/shared').EstimatedMoney[];
    apiEquivalentUsd: NativeRuntimeFact<number>;
    priceCoverage: NativeRuntimeFact<number>;
    pricingCatalogDate: NativeRuntimeFact<string>;
    pricingSourceUrls: NativeRuntimeFact<string[]>;
    historyComplete: NativeRuntimeFact<boolean>;
  };
  performance: {
    latestOutputTokensPerSecond: NativeRuntimeFact<number>;
    latestFirstVisibleResponseMs: NativeRuntimeFact<number>;
    cumulativeProcessedDurationMs: NativeRuntimeFact<number>;
  };
  activity: {
    turnCount: NativeRuntimeFact<number>;
    modelRequestCount: NativeRuntimeFact<number>;
    toolOrCommandCount: NativeRuntimeFact<number>;
    retryCount: NativeRuntimeFact<number>;
    failedTurnCount: NativeRuntimeFact<number>;
  };
  changeSummary: NativeRuntimeFact<{ fileCount: number; addedLines: number; deletedLines: number; complete: boolean }>;
  environment: {
    cwd: NativeRuntimeFact<string>;
    branch: NativeRuntimeFact<string>;
    nativeSessionId: NativeRuntimeFact<string>;
    nativeSessionPath: NativeRuntimeFact<string>;
  };
}

export interface NativeSubagentHistoryBoundary {
  state: 'confirmed' | 'unavailable';
  createdAt: string | null;
  ownedTurnCount: number;
  hiddenInheritedTurnCount: number;
  hiddenAmbiguousTurnCount: number;
  reason: string | null;
}

export interface NativeSubagentThreadSnapshot {
  conversationId: string;
  parentThreadId: string;
  agent: NativeSubagentSummary;
  taskInstruction: NativeSubagentPromptFact;
  inheritedContext: NativeSubagentPromptFact;
  historyBoundary: NativeSubagentHistoryBoundary;
  runtime: NativeRuntimeDetailsSnapshot;
  turns: NativeSubagentThreadTurn[];
}

export interface NativeSubagentPromptFact {
  state: 'available' | 'unavailable';
  text: string | null;
  source: 'collaboration_prompt' | 'provider_thread_source' | 'provider_thread_preview' | null;
  reason: string | null;
}

/** 用固定大小的回执确认送达，不依赖历史正文是否位于当前分页。 */
export type NativeSubmissionReceipt = Pick<NativeQueuedSubmission, 'id' | 'conversationId' | 'clientUserMessageId' | 'status' | 'pausedReason' | 'providerTurnId'>;

export interface NativeQueuedSubmission {
  /** 内部提交只显示系统状态，仍保留送达核对和错误反馈。 */
  internalOperation?: boolean;
  /** 任务推送使用冻结的任务输入，不进入普通草稿。 */
  taskPushSubmission?: boolean;
  /** 明确关联被取消的原提交，实时与重新加载均可清理其临时气泡。 */
  replacementOfSubmissionId?: string;
  /** 绑定原始异步问题，沿用现有提交及确认链路。 */
  questionAnswer?: AsyncQuestionAnswer;
  id: string;
  conversationId?: string;
  content: string;
  composerDraft?: string;
  status: string;
  delivery?: 'queue' | 'steer_now';
  attachments?: NativeConversationAttachment[];
  browserComments?: ZeusBrowserComment[];
  browserCommentContent?: string;
  conversationContext?: ConversationContextDraft;
  expectedTurnId?: string | null;
  clientUserMessageId?: string;
  controlAction?: 'implement_plan' | 'refine_plan';
  recoveryKind?: 'interaction_response';
  position: number;
  providerTurnId?: string | null;
  pausedReason: string | null;
  error?: {
    /** 保留队列错误的底层原因。 */
    cause?: UserFacingErrorCause;
    code: string;
    message: string;
    recoveryRequired: boolean;
  } | null;
  createdAt?: string;
  updatedAt?: string;
}

/** 已发出取回请求的原输入，等待删除回执时与可发送草稿隔离。 */
export interface NativePendingDraftReturn {
  submission: Pick<NativeQueuedSubmission, 'id' | 'clientUserMessageId' | 'content' | 'createdAt'>;
  draft: string;
  composerAttachments: NativeConversationAttachment[];
  browserSubmission: ZeusBrowserPreparedSubmission | null;
  contextDraft: ConversationContextDraft;
}

export type NativeConversationRunState =
  | { type: 'idle' }
  | { type: 'dispatching'; submissionId: string }
  | { type: 'active'; turnId: string; phase: 'prework' | 'final_answer' }
  | { type: 'waiting'; turnId: string; requestId: string; reason: 'approval' | 'user_input' }
  | {
      type: 'paused';
      reason:
        | 'interrupted'
        | 'transport_unavailable'
        | 'provider_archived'
        | 'provider_stop_pending'
        | 'interaction_authority_missing'
        | 'recovered_unsent'
        | 'recovery_required'
        | 'runtime_rejected'
        | 'conflict_preparing'
        | 'conflict_preparation_failed';
    };

export type NativeQueueWaitReason =
  /** 正在核对并恢复模型端会话，不等同于页面历史加载。 */
  | 'conversation_restoring'
  | 'current_turn'
  | 'dispatching'
  | 'plugin_hook'
  | 'user_input'
  | 'approval'
  | 'plan_confirmation'
  | 'execution_context_preparing'
  | 'interrupted'
  | 'transport_unavailable'
  | 'provider_archived'
  | 'provider_stop_pending'
  | 'interaction_authority_missing'
  | 'recovered_unsent'
  | 'recovery_required'
  | 'runtime_rejected'
  | 'conflict_preparing'
  | 'conflict_preparation_failed'
  | 'user_confirmation'
  | 'dispatch_pending';

export interface NativeQueueSnapshot {
  /** 权威队列读取时的会话同步水位，不推进正文事件游标。 */
  throughEventSeq: number;
  state: NativeConversationRunState;
  waitReason?: NativeQueueWaitReason;
  /** 交接准备期间的摘要进度和停止目标。 */
  contextCompaction?: PortableContextCompactionProgress | null;
  submissions: NativeQueuedSubmission[];
  /** 保留原始位置和身份的退出记录，不能参与调度或排序。 */
  recoveredSubmissions?: NativeQueuedSubmission[];
}

export interface NativePendingRequest {
  id: string;
  conversationId: string;
  turnId: string | null;
  itemId: string | null;
  generationId: string;
  type: string;
  status: string;
  payload: Record<string, unknown>;
  response: Record<string, unknown> | null;
  containsSecret: boolean;
  expiresAt: string | null;
  autoResolutionState?: 'none' | 'scheduled' | 'snoozed';
  createdAt: string;
  resolvedAt: string | null;
  /** 已回答问题在会话正文中的持久显示身份；旧协议记录可以暂时缺失。 */
  transcript?: ConversationTranscriptEnvelope;
  fileApproval?: {
    status: 'auditable' | 'outside_project' | 'provider_root_scope' | 'unavailable';
    paths: string[];
  };
}

export interface NativePlanImplementationRequest {
  id: string;
  conversationId: string;
  turnId: string;
  planItemId: string;
  status: 'pending' | 'dismissed' | 'implemented' | 'refinement_requested' | 'superseded';
  submissionId: string | null;
  createdAt: string;
  resolvedAt: string | null;
  updatedAt: string;
}

export interface NativePendingInteractionsSnapshot {
  conversationId: string;
  requests: NativePendingRequest[];
  planImplementationRequests?: NativePlanImplementationRequest[];
}

export interface NativeProviderSettingsSnapshot {
  generationId?: string;
  sequence?: number;
  model: string;
  effort?: string;
  serviceTier?: string | null;
}

export interface NativeNextTurnSettings {
  /** 下一轮选择的上下文容量。 */
  contextCapacityTokens?: number | null;
  model: string;
  effort?: string;
  serviceTier?: string | null;
  permissionMode: NativePermissionMode;
  collaborationMode: NativeCollaborationMode;
}

export type NativeTokenUsageSnapshot = SharedNativeTokenUsageSnapshot;

export interface NativeNullableUsageBreakdown {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  totalTokens: number | null;
  estimatedUsd: number | null;
  complete: boolean;
}

export interface NativeModelRequestUsageObservation extends Omit<NativeNullableUsageBreakdown, 'complete'> {
  id: string;
  turnId: string | null;
  segmentId: string;
  requestKind: 'inference' | 'tool_continuation' | 'retry' | 'context_compaction';
  requestSequence: number;
  modelId: string;
  contextWindow: number | null;
  usageComplete: boolean;
  providerRequestId: string | null;
  firstVisibleOutputAt: string | null;
  firstTextOutputAt: string | null;
  completedAt: string | null;
  measurementComplete: boolean;
  occurredAt: string;
}

export interface NativeContextUsageObservation {
  /** 当前占用 Token 数。 */
  usedTokens: number;
  /** 引擎回报的可用上下文窗口，单位 Token。 */
  contextWindow: number;
  /** 所属运行分段 ID。 */
  segmentId: string;
  /** 本分段选定的模型 ID（不含来源前缀）。 */
  modelId: string;
  /** 本分段运行时类型。 */
  runtimeKind: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | null;
  /** 所属供应商或模型连接来源 ID。 */
  sourceId: string | null;
  /** 本次上下文观测时间。 */
  observedAt: string;
}

export interface NativeUnifiedUsageSnapshot {
  conversationTotal: NativeNullableUsageBreakdown;
  turnTotal: NativeNullableUsageBreakdown;
  latestModelRequest: NativeModelRequestUsageObservation | null;
  /** 当前运行分段的实时上下文占用。 */
  currentContext?: NativeContextUsageObservation | null;
  /** 最新生效的上下文容量配置证据。 */
  contextCapacityEvidence?: import('@zeus/shared').ContextCapacityEvidence | null;
  preflightEstimate: NativeContextPreflightEstimate | null;
  latestContextCompaction: NativeContextCompactionStatus | null;
}

export interface NativeContextPreflightEstimate {
  mode: 'estimate';
  exact: false;
  providerId: string;
  modelId: string;
  submissionId: string | null;
  contextWindowTokens: number;
  reservedOutputTokens: number;
  historyBaselineTokens: number;
  historyBaselineSource: string;
  fixedInputTokens: number;
  estimateSafetyMarginTokens: number;
  compilerEnvelopeTokens: number;
  compiledContextTokens: number;
  estimatedHeadroomTokens: number;
  compiledAt: string;
}

export interface NativeContextCompactionStatus {
  status: 'in_progress' | 'completed' | 'failed';
  title: string;
  segmentId: string;
  sourceEventId: string | null;
  adapter: string | null;
  method: string | null;
  trigger: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface NativeSessionMetricsSnapshot {
  usage: NativeUnifiedUsageSnapshot;
  /** 持久轮次与实时轮次共用的账本摘要；无账本时保留缺项。 */
  turnUsage?: Record<string, import('@zeus/shared').ConversationTurnUsage>;
  cost: {
    /** 供应商原币估算。 */
    costs?: import('@zeus/shared').EstimatedMoney[];
    apiEquivalentUsd: number | null;
    priceCoverage: number | null;
    pricingCatalogDate: string | null;
    pricingSourceUrls: string[];
    historyComplete: boolean;
    complete: boolean;
  };
  performance: {
    latestOutputTokensPerSecond: number | null;
    latestFirstVisibleResponseMs: number | null;
    cumulativeProcessedDurationMs: number | null;
    complete: boolean;
  };
  activity: {
    turnCount: number;
    modelRequestCount: number;
    toolOrCommandCount: number;
    retryCount: number;
    failedTurnCount: number;
    complete: boolean;
  };
  changeSummary: {
    available: boolean;
    fileCount: number | null;
    addedLines: number | null;
    deletedLines: number | null;
    complete: boolean;
  };
  updatedAt: string | null;
}

export interface NativeProviderValueSnapshot {
  generationId?: string;
  sequence?: number;
  value: Record<string, unknown>;
}

export interface NativeConversationExecutionContext {
  cwd: string | null;
  branch: string | null;
  isGitRepository: boolean | null;
  /** 最近原生命令现场；缺失时继续展示会话默认目录。 */
  recentCommand?: Pick<NativeConversationExecutionContext, 'cwd' | 'branch' | 'isGitRepository'>;
}

export type NativeConversationStage = 'created' | 'connecting' | 'queued' | 'running' | 'waiting_user' | 'waiting_approval' | 'completed' | 'failed' | 'paused' | 'ready' | 'archived';

export interface NativeConversationSnapshot {
  /** 同一读取进度下的有界系统消息。 */
  systemMessages?: ConversationSystemMessagePage;
  /** 会话下次执行使用的容量，与本轮实际用量分开显示。 */
  contextCapacityTokens?: number | null;
  /** 原生窗口配置的最近发送或读回证据。 */
  contextCapacityEvidence?: import('@zeus/shared').ContextCapacityEvidence | null;
  conversationSchemaGeneration: '2026-08-16-unified-conversation-segments';
  syncStreamGeneration: 'zeus-conversation-sync-v2';
  throughEventSeq: number;
  productConversation: Record<string, unknown>;
  openSegment: Record<string, unknown> | null;
  segments: Record<string, unknown>[];
  composerPreset: Record<string, unknown>;
  executionQueue: NativeQueueSnapshot;
  process: Record<string, unknown>[];
  usage: NativeUnifiedUsageSnapshot;
  contextState: Record<string, unknown>;
  persistentWarnings: Record<string, unknown>[];
  configurationEvidence: Record<string, unknown>[];
  id: string;
  projectId: string;
  taskId: string | null;
  sessionId: string | null;
  title: string;
  summary: string | null;
  status: string;
  stage: NativeConversationStage;
  stageUpdatedAt: string;
  transportKind: 'codex_native' | 'legacy_cli' | string;
  providerId: string | null;
  providerThreadId: string | null;
  providerModel: string | null;
  providerState: string | null;
  legacySourceConversationId?: string | null;
  provider: {
    id: string | null;
    threadId: string | null;
    model: string | null;
    state: string | null;
  };
  agent?: NativeAgentIdentity;
  model?: NativeModelIdentity;
  nativeSession?: NativeSessionIdentity;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  hasUnreadAttention: boolean;
  attentionKind: NativeConversationAttentionKind;
  attentionRevision: number;
  attentionTurnId: string | null;
  attentionUpdatedAt: string | null;
  pendingRequestKind: 'approval' | 'user_input' | null;
  messages: NativeConversationMessage[];
  turns: NativeTurnSnapshot[];
  items: NativeItemSnapshot[];
  changeSets?: TurnChangeSet[];
  submissions: NativeQueuedSubmission[];
  queue: NativeQueueSnapshot;
  requests: NativePendingRequest[];
  planImplementationRequests: NativePlanImplementationRequest[];
  providerSettings?: NativeProviderSettingsSnapshot;
  nextTurnSettings?: NativeNextTurnSettings;
  tokenUsage?: NativeTokenUsageSnapshot;
  sessionMetrics?: NativeSessionMetricsSnapshot;
  rateLimits?: NativeProviderValueSnapshot;
  mcpStartup?: NativeProviderValueSnapshot;
  executionContext?: NativeConversationExecutionContext;
  permissionMode?: NativePermissionMode;
  collaborationMode?: NativeCollaborationMode;
  goal?: NativeGoalSnapshot | null;
  goalTimeline?: NativeGoalTimelineEvent[];
  goalCapability?: NativeGoalCapability;
  /** V2 首屏与按需页的客户端游标状态；旧 V1 快照不存在该字段。 */
  snapshotV2?: NativeConversationSnapshotV2;
  v2Paging?: NativeConversationV2PagingState;
}

export type NativeBoundedContentProjection = ConversationSnapshotV2BoundedContent;

export interface NativeConversationSnapshotV2Turn {
  id: string;
  providerTurnId: string | null;
  submissionId: string | null;
  status: string;
  hasError: boolean;
  error?: NativeTurnFailureSnapshot | null;
  hasPlan: boolean;
  plan: NativeTurnPlanSnapshot | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  agentKind: string | null;
  openingUserMessage: NativeConversationModelHistoryV2Item | null;
  completionOutput: NativeConversationModelHistoryV2Item | null;
  activeItems?: NativeConversationActiveItemV2[];
  activeItemsTruncated?: boolean;
  process: { available: boolean; latestSequence: number };
  resourcesAvailable: boolean;
  changeSetAvailable: boolean;
}

export interface NativeConversationActiveItemV2 {
  /** 规则更新的首屏预览复用过程全文句柄。 */
  instructionDetail?: NativeBoundedContentProjection;
  /** 已完成长命令沿用过程预览和不可变详情句柄。 */
  commandDetail?: {
    /** 命令身份独立于活动载荷的截断位置。 */
    presentation: Record<string, unknown> | null;
    /** 用户点击命令后才读取全文。 */
    content: NativeBoundedContentProjection;
  };
  /** 用户原始创建时间，不跟随活动状态更新。 */
  messageCreatedAt?: string;
  id: string;
  order: number;
  turnId: string;
  providerItemId: string;
  itemType: string;
  status: 'in_progress' | 'completed' | 'failed';
  phase: 'prework' | 'final_answer';
  /** 生成该活动条目的线协议族。 */
  protocolFamily?: string | null;
  /** 该活动条目所属的稳定展示阶段。 */
  stageId?: string | null;
  /** 活动问题从提交记录恢复答复，不要求同屏载入回答消息。 */
  questionResponse?: AsyncQuestionResponse;
  text: NativeBoundedContentProjection;
  payload: NativeBoundedContentProjection;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  /** 活动投影与后续确认历史共用的显示位置。 */
  transcript: ConversationTranscriptEnvelope;
}

export interface NativeConversationSnapshotV2 {
  schemaVersion: 2;
  structureGeneration: typeof conversationSnapshotV2StructureGeneration;
  conversationSchemaGeneration: '2026-08-16-unified-conversation-segments';
  throughEventSeq: number;
  eventStreamGeneration: string | null;
  /** 当前会话持久显示位置代次。 */
  orderEpoch: number;
  conversation: {
    /** 会话下一轮使用的窗口容量。 */
    contextCapacityTokens?: number | null;
    /** 原生窗口配置的最近发送或读回证据。 */
    contextCapacityEvidence?: import('@zeus/shared').ContextCapacityEvidence | null;
    id: string;
    projectId: string;
    taskId: string | null;
    title: string;
    titleRedacted: boolean;
    status: string;
    stage: NativeConversationStage;
    stageUpdatedAt: string;
    archived: boolean;
    transportKind: string;
    providerState: string;
    providerModel: string | null;
    providerSettings: NativeProviderSettingsSnapshot | null;
    nextTurnSettings: NativeNextTurnSettings | null;
    agentKind: string | null;
    createdAt: string;
    updatedAt: string;
  };
  openSegment: {
    id: string;
    runtimeKind: string;
    state: string;
    nativeSessionId: string | null;
    providerModel: string | null;
    openedAt: string;
    acceptedAt: string | null;
    updatedAt: string;
  } | null;
  activeTurn: NativeConversationSnapshotV2Turn | null;
  recentClosedTurns: NativeConversationSnapshotV2Turn[];
  sessionMetrics: NativeSessionMetricsSnapshot | null;
  executionContext?: NativeConversationExecutionContext;
  collections: {
    timeline: { throughSequence: number };
    modelHistory: { throughSequence: number };
    process: { throughSequence: number };
    resources: { available: boolean; assistantDeliverablesAvailable?: boolean };
  };
  limits: { closedTurnLimit: number; byteLimit: number; returnedTurnCount: number; responseBytes: number };
}

export type NativeConversationSnapshotV2Page<T> = SharedConversationSnapshotV2Page<T>;

/** 会话结构和最新消息由服务端在同一次同步读取中生成。 */
export interface NativeConversationReadableSnapshot {
  /** 同一读取进度下的有界系统消息。 */
  systemMessages?: ConversationSystemMessagePage;
  /** 当前事件进度对应的有界会话结构。 */
  snapshot: NativeConversationSnapshotV2;
  /** 与结构具有相同事件进度的消息尾页。 */
  history: NativeConversationSnapshotV2Page<NativeConversationModelHistoryV2Item>;
  /** 与正文同帧显示的文件变更卡片，Diff 正文另行读取。 */
  changeSets?: TurnChangeSet[];
}

export interface NativeConversationModelHistoryV2Item {
  /** 用户原始创建时间，状态更新和模型确认不得改写。 */
  messageCreatedAt?: string;
  id: string;
  sequence: number;
  turnId: string;
  submissionId: string | null;
  clientUserMessageId: string | null;
  providerItemId: string | null;
  reasoningSummary: boolean;
  phase: string | null;
  /** 助手消息的统一语义与原始问题结构。 */
  assistantMessage?: AssistantMessageMetadata;
  /** 不依赖答复与原问题处于同一分页。 */
  questionResponse?: AsyncQuestionResponse;
  /** 用户回答与原问题的稳定关联。 */
  questionAnswer?: AsyncQuestionAnswer;
  /** 生成该历史条目的线协议族。 */
  protocolFamily?: string | null;
  /** 该历史条目所属的稳定展示阶段。 */
  stageId?: string | null;
  formalPlan?: boolean;
  segmentId: string;
  role: string;
  toolPairId: string | null;
  confirmedAt: string;
  actorKind?: string | null;
  actorId?: string | null;
  actor?: Record<string, unknown> | null;
  expertExecutionId?: string | null;
  content: NativeBoundedContentProjection;
  toolResult: {
    handle: string;
    sha256: string;
    byteLength: number;
    mimeType: string;
    projection: string;
    projectionTruncated: boolean;
    redacted: boolean;
  } | null;
  /** 新分段首条用户消息携带的模型切换事实。 */
  routeSwitch?: ConversationRouteSwitch;
  /** 确认历史的持久显示位置和来源修订。 */
  transcript: ConversationTranscriptEnvelope;
}

export interface NativeConversationProcessV2Item {
  id: string;
  sequence: number;
  turnId: string;
  segmentId: string;
  providerItemId: string | null;
  /** 生成该过程条目的线协议族。 */
  protocolFamily?: string | null;
  /** 该过程条目所属的稳定展示阶段。 */
  stageId?: string | null;
  /** 规则更新独立于模型摘要及工具活动。 */
  kind: 'reasoning' | 'tool' | 'command' | 'retry' | 'context_compaction' | 'context_update' | 'waiting' | 'warning';
  status: string;
  title: string;
  sourceEventId: string | null;
  startedAt: string;
  completedAt: string | null;
  presentation: Record<string, unknown> | null;
  detail: NativeBoundedContentProjection;
  /** 同一 AGY 思考块的原文和续读位置。 */
  reasoningText?: ConversationReasoningTextProjection;
  toolResult: NativeConversationModelHistoryV2Item['toolResult'];
  /** 过程条目的持久显示位置和来源修订。 */
  transcript: ConversationTranscriptEnvelope;
}

export interface NativeConversationResourceV2Item {
  /** 原消息的持久显示身份，旧缓存缺失时等待资源重新读取。 */
  ownerEntryId?: string | null;
  id: string;
  turnId: string;
  itemId: string;
  sourceIndex: number;
  kind: string;
  presentation: string;
  displayName: string;
  /** 已登记文件的项目相对路径；旧缓存缺失时重新读取资源页。 */
  projectRelativePath?: string | null;
  /** 目录外文件使用完整引用，并交给系统打开。 */
  externalReference?: string | null;
  /** 已登记网站的 URL；链接标题不作为目标替代值。 */
  url?: string | null;
  mimeType: string | null;
  previewKind: string | null;
  iconKind: string | null;
  attachmentRef?: string | null;
  /** 文件和图片按原始引用匹配，同名资源仍各自独立。 */
  sourceReference?: string | null;
  taskPushAttachmentKey?: string | null;
  origin?: string | null;
  /** 旧 Snapshot V2 缓存可能没有该字段；缺失必须按普通过程资源处理。 */
  delivery?: 'assistant' | null;
  createdAt: string;
  updatedAt: string;
  accessPolicy: 'authorized_open_intent_or_preview';
  /** 资源条目的持久显示位置和来源修订。 */
  transcript: ConversationTranscriptEnvelope;
}

export interface NativeConversationChangeSetV2Summary {
  id: string;
  projectId: string;
  conversationId: string;
  turnId: string;
  providerTurnId: string;
  state: string;
  preImageDigest: string | null;
  postImageDigest: string | null;
  hasConflict: boolean;
  unavailableReason: string | null;
  createdAt: string;
  updatedAt: string;
  fileCount: number;
  addedLines: number;
  deletedLines: number;
  diffBytes: number;
}

export interface NativeConversationChangeFileV2Item {
  id: string;
  changeSetId: string;
  sourceItemId: string | null;
  sourceIndex: number;
  oldPath: string | null;
  newPath: string | null;
  changeType: string;
  addedLines: number;
  deletedLines: number;
  preHash: string | null;
  postHash: string | null;
  preExists: boolean;
  postExists: boolean;
  reversible: boolean;
  unavailableReason: string | null;
  diffBytes: number;
  diffHandle: string | null;
  detailState: 'available' | 'transitioning';
  createdAt: string;
  updatedAt: string;
}

export interface NativeConversationContentV2Page {
  schemaVersion: 2;
  structureGeneration: typeof conversationSnapshotV2StructureGeneration;
  conversationId: string;
  kind: 'timeline_payload' | 'model_content' | 'process_detail' | 'change_file_diff' | 'reasoning_text';
  mimeType: string;
  text: string;
  offset: number;
  nextOffset: number | null;
  totalCharacters: number;
  totalBytes: number;
  contentByteLimit: number;
  redacted: boolean;
}

export interface NativeConversationToolResultPage {
  text: string;
  offset: number;
  nextOffset: number | null;
  totalCharacters: number;
  sha256: string;
}

export interface NativeConversationV2PagingState {
  history: {
    nextCursor: string | null;
    hasMore: boolean;
    loading: boolean;
    error: string | null;
    /** 当前连续显示缓存拥有的模型历史最高序列；null 表示旧缓存无法证明范围。 */
    loadedThroughSequence: number | null;
    /** 当前连续显示缓存拥有的模型历史最低序列；空历史为 null。 */
    oldestLoadedSequence: number | null;
  };
  /** 旧 Renderer 快照在升级后的首次导航中可能尚未携带该字段。 */
  historyByTurn?: Record<string, { /** 倒序页在上方补齐更早过程，缺省为既有正序缓存。 */ direction?: 'forward' | 'tail'; nextCursor: string | null; hasMore: boolean; loading: boolean; loaded: boolean; error: string | null }>;
  processByTurn: Record<string, { /** 倒序页在上方补齐更早过程，缺省为既有正序缓存。 */ direction?: 'forward' | 'tail'; nextCursor: string | null; hasMore: boolean; loading: boolean; loaded: boolean; error: string | null }>;
  resources: { nextCursor: string | null; hasMore: boolean; loading: boolean; loaded: boolean; error: string | null; items: NativeConversationResourceV2Item[] };
  changeSetsByTurn: Record<
    string,
    {
      loading: boolean;
      loaded: boolean;
      error: string | null;
      summary: NativeConversationChangeSetV2Summary | null;
      files: NativeConversationChangeFileV2Item[];
      nextCursor: string | null;
      hasMore: boolean;
    }
  >;
}

export interface NativeConversationMessage {
  id: string;
  conversationId: string;
  role: string;
  content: string;
  source: string;
  metadata: Record<string, unknown>;
  providerItemId?: string | null;
  resources?: ConversationResource[];
  createdAt: string;
}

export interface NativeConversationChoice {
  /** 服务端保存的列表范围，本地创建回执可能尚未包含此字段。 */
  listingScope?: ConversationListingScope;
  /** 侧栏所属主会话的稳定身份，由服务端从已核验的来源关系投影。 */
  sourceConversationId?: string | null;
  /** 自动冲突会话所属的原交付会话；普通会话为空。 */
  deliverySourceConversationId?: string | null;
  /** 上下文窗口容量；空值使用默认。 */
  contextCapacityTokens?: number | null;
  workspaceMode?: 'direct' | 'worktree' | null;
  executionPath?: string | null;
  id: string;
  /** 首条提交的持久创建操作身份；只用于列表关联，缺失时不能推断会话已创建成功。 */
  creationOperationIdentity?: string | null;
  /** Renderer 的稳定导航身份；真实会话接管本地首发工作面时保持不变。 */
  navigationId?: string;
  /** 只表示本地首发工作面，禁止用该身份调用真实会话接口。 */
  taskPushCreating?: boolean;
  projectId: string;
  taskId: string | null;
  workspaceId?: string | null;
  environmentId?: string | null;
  workspace?: TaskWorkspaceRecord | null;
  title: string;
  summary: string | null;
  status: string;
  stage: NativeConversationStage;
  stageUpdatedAt: string;
  transportKind: string;
  providerId: string | null;
  providerThreadId: string | null;
  providerModel: string | null;
  providerState: string | null;
  legacySourceConversationId?: string | null;
  createdAt: string;
  updatedAt: string;
  /** 最近一次真实会话活动；不包含打开、水合、统计刷新等维护写入。 */
  activityAt?: string;
  /** 最近创建或主动输入的固定时间；后台状态不推进，辅助会话为空。 */
  workStartedAt?: string | null;
  archived: boolean;
  hasUnreadAttention: boolean;
  attentionKind: NativeConversationAttentionKind;
  attentionRevision: number;
  attentionTurnId: string | null;
  attentionUpdatedAt: string | null;
  pendingRequestKind: 'approval' | 'user_input' | null;
  /** 服务端基于队列、轮次和请求元数据计算的列表状态，避免列表刷新读取完整会话。 */
  listRuntimeState?: 'connecting' | 'reconnecting' | 'paused' | 'queued' | 'ready' | 'streaming' | 'pending_approval' | 'pending_user_input' | 'error' | 'legacy_readonly';
  /** 操作子会话仍在排队或执行，主会话的侧栏保持运行状态。 */
  operationAgentRunning?: boolean;
  /** 与列表状态同源的任务运行状态，避免客户端从不完整元数据重复猜测。 */
  taskRunStatus?: 'not_started' | 'connecting' | 'reconnecting' | 'running' | 'waiting_user' | 'waiting_approval' | 'paused' | 'idle' | 'failed' | 'legacy_readonly';
  /** 已下发或已保存的侧栏模型身份。 */
  displayModel?: NativeModelIdentity;
  /** 异步待回复独立于运行状态；后台会话和历史未载入时仍显示提醒。 */
  hasPendingAsyncQuestion?: boolean;
  resumable: boolean;
  readOnly: boolean;
  permissionMode?: NativePermissionMode;
  collaborationMode?: NativeCollaborationMode;
  agent?: NativeAgentIdentity;
  model?: NativeModelIdentity;
  nativeSession?: NativeSessionIdentity;
}

export interface NativeAgentIdentity {
  kind: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude' | null;
  transport: 'app_server' | 'rpc' | 'sdk' | null;
  supportStatus: 'unavailable' | 'framework_only' | 'experimental' | 'verified';
  capabilitySnapshotId: string | null;
}

export interface NativeModelIdentity {
  sourceId: string | null;
  id: string | null;
}

export interface NativeSessionIdentity {
  id: string | null;
  path: string | null;
}

export interface AgentCatalogItem {
  kind: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude';
  displayName: string;
  transport: 'app_server' | 'rpc' | 'sdk';
  supportStatus: 'unavailable' | 'framework_only' | 'experimental' | 'verified';
  visibleToUsers: boolean;
  capabilities: Record<
    string,
    {
      state: 'supported' | 'unsupported' | 'unverified';
      checkedAt: string | null;
      adapterVersion: string | null;
      binaryVersion: string | null;
      reason: string;
    }
  >;
}

export interface AgentCatalogSnapshot {
  items: AgentCatalogItem[];
}

export interface NativeConversationChoicesSnapshot {
  taskId: string;
  projectId: string;
  hasHistory: boolean;
  requiresChoice: boolean;
  choices: NativeConversationChoice[];
  items?: NativeConversationChoice[];
}

export interface NativeProjectConversationChoicesSnapshot {
  projectId: string;
  choices: NativeConversationChoice[];
  items?: NativeConversationChoice[];
}

export interface ArchivedConversationChoicesSnapshot {
  choices: NativeConversationChoice[];
  items?: NativeConversationChoice[];
}

export interface CodexTaskPushModelCapability {
  /** 按引擎能力和模型目录筛选的容量。 */
  contextCapacity?: import('@zeus/shared').ContextCapacityCapability;
  /** 模型默认上下文窗口大小，单位为 token。 */
  contextWindow?: number | null;
  id: string;
  model: string;
  displayName?: string;
  agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok';
  sourceId?: string;
  sourceName?: string;
  available?: boolean;
  supports1MContext?: boolean;
  availabilityReason?: string;
  speedLabel?: 'standard' | 'high_speed' | 'flash' | 'turbo';
  tools?: 'supported' | 'unsupported' | 'unverified';
  imageInput?: 'supported' | 'unsupported' | 'unverified';
  /** 服务端按执行内核、已注册工具和接口给出的产品能力。 */
  features?: ConversationFeatureCatalog;
  supportedReasoningEfforts: string[];
  defaultReasoningEffort?: string | null;
  serviceTiers: Array<{ id: string; name: string; description: string }>;
  defaultServiceTier?: string | null;
}

export type NativeServiceTierSelection = { type: 'follow' } | { type: 'standard' } | { type: 'catalog'; id: string };

export interface ProjectRepositoryRecord {
  id: string;
  projectId: string;
  name: string;
  relativePath: string;
  localPath: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSharedPathRecord {
  id: string;
  projectId: string;
  relativePath: string;
  localPath: string;
  createdAt: string;
  updatedAt: string;
}

export interface CodexTaskRepositoryCapability extends ProjectRepositoryRecord {
  /** 仓库无法读取时保留条目和原因，但不给出可选分支。 */
  unavailableReason?: string | null;
  branch: string;
  headSha: string;
  clean: boolean;
  defaultRemoteName: string;
  remoteRefreshStatus: 'not_requested' | 'succeeded' | 'failed';
  remoteRefreshError: string | null;
  sourceRefs: Array<{ ref: string; label: string; kind: 'local' | 'remote'; group: string; current: boolean }>;
  localTaskBranches?: Array<{
    branchName: string;
    available: boolean;
    unavailableReason: 'managed_environment' | 'checked_out' | null;
    worktreePath: string | null;
  }>;
  suggestedBranchName: string;
}

export interface CodexAccountSnapshot {
  generationId: string;
  requiresOpenaiAuth: boolean;
  signedIn: boolean;
  accountType: string | null;
  planType: string | null;
}

export interface CodexChatGptLogin {
  generationId: string;
  loginId: string;
  authUrl: string;
}

/** 与当前账号状态分开表达本次网页登录是否完成。 */
export interface CodexChatGptLoginStatus {
  generationId: string;
  loginId: string;
  status: 'pending' | 'succeeded' | 'failed';
  error: string | null;
}

export interface CodexTaskPushCapabilities {
  /** 本地仓库发现与模型加载分别表达；完成后的空清单才表示没有仓库。 */
  repositoryDiscovery: import('@zeus/shared').ProjectRepositoryDiscovery;
  generationId: string;
  initializedAt: string;
  projectId: string;
  taskId: string;
  canonicalPrompt: string;
  taskContextRevision: string;
  parentContextRevision: string;
  repositoryRevision: string;
  currentAttachmentOptions: TaskPushParentContextOption['attachments'];
  /** 本次推送可选的备注及对应附件修订。 */
  currentNote?: TaskPushNoteOption;
  /** 服务端已校验的附件预览来源，按 taskPushAttachmentKey 对应布局。 */
  attachmentPreviewSources: NativeConversationAttachment[];
  currentConversationOptions: TaskPushParentContextOption['conversations'];
  parentContextOptions: TaskPushParentContextOption[];
  relatedContextOptions: TaskPushRelatedContextOption[];
  /** 未配置模型和目录查询失败必须如实传递给推送确认。 */
  preferredModel: string | null;
  /** 即使当前没有可用模型，也能区分已有连接和首次接入。 */
  hasConfiguredProvider: boolean;
  available?: false;
  availabilityReason?: string;
  models: CodexTaskPushModelCapability[];
  codexAccount: CodexAccountSnapshot;
  repositories: CodexTaskRepositoryCapability[];
  directWorkspace: {
    path: string;
    activeWritableConversationCount: number;
  };
  existingEnvironments?: Array<{
    id: string;
    available: boolean;
    unavailableReason: 'active_conversation' | 'closed_workspace' | null;
    activeConversationIds: string[];
    repositories: Array<{
      repositoryId: string | null;
      repositoryName: string;
      repositoryRelativePath: string;
      branchName: string;
      sourceBranch: string;
    }>;
    createdAt: string;
    updatedAt: string;
  }>;
  sharedWritablePaths: ProjectSharedPathRecord[];
  git: {
    primaryWorkspacePath: string;
    primaryBranch: string;
    primaryHeadSha: string;
    primaryClean: boolean;
    defaultRemoteName: string;
    sourceRefs: Array<{ ref: string; label: string; kind: 'local' | 'remote'; group: string; current: boolean }>;
    suggestedBranchName: string;
    worktreeRoot: string;
  };
}

export interface TaskWorkspaceRecord {
  id: string;
  projectId: string;
  taskId: string;
  kind: 'task' | 'conflict';
  baseWorkspaceId: string | null;
  environmentId: string | null;
  repositoryId: string | null;
  repositoryName: string;
  repositoryRelativePath: string;
  repositoryPath: string;
  branchName: string;
  sourceBranch: string;
  sourceHeadSha: string;
  remoteName: string;
  remoteBranch: string;
  worktreePath: string | null;
  headSha: string | null;
  state: 'ready' | 'reclaimed' | 'merged' | 'discarded' | 'failed';
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskGitFileStatus {
  /** 子模块引用沿用文件选择身份，但保留独立类型。 */
  isSubmodule?: boolean;
  path: string;
  originalPath?: string;
  indexStatus: string;
  workingTreeStatus: string;
  category: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflict' | 'other';
}

export interface TaskGitDiffLine {
  type: 'context' | 'addition' | 'deletion' | 'metadata';
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface TaskGitFileDiff {
  /** 子模块沿用父仓库的版本引用差异，不作为目录正文。 */
  isSubmodule?: boolean;
  oldPath: string;
  newPath: string;
  changeType: 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';
  addedLines: number;
  deletedLines: number;
  hunks: Array<{ header: string; oldStart: number; oldLines: number; newStart: number; newLines: number; lines: TaskGitDiffLine[] }>;
}

export interface TaskGitDiffSummary {
  isRepository: boolean;
  files: string[];
  diffText: string;
  fileDiffs: TaskGitFileDiff[];
}

export interface TaskBranchFileChange {
  /** 已提交的子模块版本引用。 */
  isSubmodule?: boolean;
  path: string;
  originalPath?: string;
  changeType: TaskGitFileDiff['changeType'];
  additions: number;
  deletions: number;
}

export interface TaskBranchComparison {
  sourceBranch: string;
  taskBranch: string;
  sourceHeadSha: string;
  taskHeadSha: string;
  mergeBaseSha: string;
  ahead: number;
  behind: number;
  files: TaskBranchFileChange[];
}

export interface TaskWorkspaceReview {
  cwd: string;
  branch: string;
  headSha: string;
  /** 当前尚未完成的合并另一端提交。 */
  mergeHeadSha?: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  clean: boolean;
  conflictFiles: string[];
  stagedFiles: TaskGitFileStatus[];
  unstagedFiles: TaskGitFileStatus[];
  untrackedFiles: TaskGitFileStatus[];
  stagedDiff: TaskGitDiffSummary;
  unstagedDiff: TaskGitDiffSummary;
}

export interface TaskWorkspaceSnapshot extends TaskWorkspaceRecord {
  /** 从真实冲突状态和原会话关联读取的继续处理入口。 */
  conflictRecovery?: import('@zeus/shared').TaskWorkspaceConflictRecovery | null;
  activeConversationCount: number;
  primaryBranch: string | null;
  localBranches: string[];
  targetBranches: string[];
  review: TaskWorkspaceReview | null;
  branchComparison: TaskBranchComparison | null;
  remoteHeadSha: string | null;
  remoteVerified: boolean;
  sourceLocalHeadSha: string | null;
  sourceRemoteHeadSha: string | null;
  sourceRemoteVerified: boolean;
  remoteRefreshError: string | null;
  reviewError?: string;
  comparisonError?: string;
}

export interface TaskWorkspaceIndexSnapshot extends TaskWorkspaceRecord {
  /** 本次目录扫描确认工作树不可用；登记状态仍用于定位原任务环境。 */
  unavailable?: true;
  activeConversationCount: number;
}

export interface TaskWorkspaceIndexCollection {
  /** 包含中途出现但尚未登记的失效仓库，按任务环境区分相同相对路径。 */
  unavailableRepositories?: import('@zeus/shared').UnavailableTaskRepository[];
  /** 已发现但尚未加入对应任务环境的仓库，所有仓库采用相同补入流程。 */
  pendingRepositories?: Array<{ environmentId: string; repositoryId: string; repositoryName: string; relativePath: string; branchName: string }>;
  taskId: string;
  projectId: string;
  items: TaskWorkspaceIndexSnapshot[];
  workspaces: TaskWorkspaceIndexSnapshot[];
}

export interface TaskWorkspaceSnapshotResponse {
  workspace: TaskWorkspaceSnapshot;
}

export interface TaskWorkspacesSnapshot {
  taskId: string;
  projectId: string;
  primaryBranch: string | null;
  localBranches: string[];
  targetBranches: string[];
  items: TaskWorkspaceSnapshot[];
  workspaces: TaskWorkspaceSnapshot[];
}

export interface TaskWorkspaceCommitResult {
  workspace: TaskWorkspaceRecord;
  result: {
    branch: string;
    headSha: string;
    committed: boolean;
    formattedPaths: string[];
  };
  review: TaskWorkspaceReview;
}

export interface TaskWorkspacePushResult {
  workspace: TaskWorkspaceRecord;
  result: {
    branch: string;
    headSha: string;
    remoteName: string;
    remoteBranch: string;
    remoteHeadSha: string;
  };
  review: TaskWorkspaceReview;
}

export interface BatchTaskWorkspaceResult {
  workspaceId: string;
  repositoryName: string;
  repositoryRelativePath: string;
  status: 'succeeded' | 'skipped' | 'failed';
  message: string;
  headSha?: string;
}

export interface BatchTaskWorkspaceResponse {
  taskId: string;
  items: BatchTaskWorkspaceResult[];
  summary: {
    succeeded: number;
    skipped: number;
    failed: number;
  };
}

export interface TaskIntegrationPushResult {
  integration: TaskIntegrationRecord;
  workspace: TaskWorkspaceRecord;
  result: {
    branch: string;
    headSha: string;
    remoteName: string;
    remoteBranch: string;
    remoteHeadSha: string;
  };
}

export interface TaskIntegrationRecord {
  id: string;
  projectId: string;
  taskId: string;
  workspaceId: string;
  targetBranch: string;
  targetHeadSha: string;
  taskHeadSha: string | null;
  mode: 'merge' | 'squash';
  integrationPath: string | null;
  resultHeadSha: string | null;
  state: 'preparing' | 'conflicted' | 'pending_local_sync' | 'merged' | 'failed';
  localSyncStatus: 'synced' | 'pending' | null;
  localHeadSha: string | null;
  localWorktreePath: string | null;
  conflictFiles: string[];
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskIntegrationResult {
  targetBranch: string;
  targetHeadSha: string;
  resultHeadSha: string;
  remoteName: string;
  remoteHeadSha: string | null;
  localSyncStatus: 'synced' | 'pending';
  localHeadSha: string;
  localWorktreePath: string | null;
}

/** 合入可能停在原命名工作区的新冲突，不一定生成独立合入候选。 */
export type TaskIntegrationStartResponse = { integration: TaskIntegrationRecord; result?: TaskIntegrationResult } | { conflictRecovery: import('@zeus/shared').TaskWorkspaceConflictRecovery | null };

export interface TaskIntegrationConflictFile {
  path: string;
  fingerprint: string;
  base: string;
  source: string;
  task: string;
  result: string;
}

export interface TaskIntegrationConflictAiSession {
  path: string;
  agentKind: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok';
  modelSourceId: string | null;
  modelId: string;
  conversationId: string;
  status: string;
}

export type TaskIntegrationConflictPermissionMode = Exclude<NativePermissionMode, 'read-only'>;

export interface CodexConversationCapabilities {
  generationId: string;
  initializedAt: string;
  projectId: string;
  /** 未配置时为空，失效引用由界面提示重新选择。 */
  preferredModel: string | null;
  available?: false;
  availabilityReason?: string;
  models: CodexTaskPushModelCapability[];
  codexAccount: CodexAccountSnapshot;
  /** 长任务执行宿主可能来自升级前版本，旧能力响应没有目标字段。 */
  goals?: {
    supported: boolean;
    enabled: boolean;
    stage: 'beta' | 'underDevelopment' | 'stable' | 'deprecated' | 'removed' | null;
  };
}

export interface NativeTurnSettingsSelection {
  /** 下一轮选择的上下文容量。 */
  contextCapacityTokens?: number | null;
  model: string;
  agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok';
  effort?: string;
  serviceTier?: string | null;
  permissionMode: NativePermissionMode;
  collaborationMode: NativeCollaborationMode;
  pluginReferences?: PluginSkillReference[];
  expertMentions?: Array<{ employeeId: string }>;
  skillReferences?: Array<{ id: string }>;
  computerUseRequested?: boolean;
  displayText?: string;
  promptText?: string;
  /** 本地排队编辑所需的引用位置。 */
  composerTokens?: import('./StructuredComposerInput.js').StructuredToken[];
}

export interface PluginSkillReference {
  kind: 'plugin' | 'skill';
  id: string;
}

export interface StartTaskModelPushRequest {
  /** 上下文窗口容量；空值使用默认。 */
  contextCapacityTokens?: number | null;
  agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude';
  mode: 'create';
  source: 'task_push';
  stageId?: string;
  model: string;
  effort?: string;
  serviceTier?: string | null;
  workMode: 'default' | 'plan';
  permissionMode: NativePermissionMode;
  skillId?: string;
  pluginReferences?: PluginSkillReference[];
  workspace:
    | { mode: 'direct'; confirmConcurrentWrites: boolean }
    | { mode: 'existing'; environmentId: string }
    | {
        mode: 'create';
        repositoryRevision: string;
        repositories: Array<{
          repositoryId: string;
          sourceRef: string;
          branchName: string;
          includeLocalChanges?: boolean;
        }>;
      };
  supplementalInfo?: string;
  supplementalAttachments?: TaskPushSupplementalAttachmentInput[];
  taskContext?: {
    revision: string;
    /** 用户勾选时传入确认过的备注快照修订。 */
    noteRevision?: string;
    currentConversationIds: string[];
    parentSelections: TaskPushParentContextSelection[];
    relatedSelections: TaskPushRelatedContextSelection[];
  };
  idempotencyKey: string;
  clientUserMessageId: string;
}

export type StartNativeConversationRequest =
  | {
      /** 首条消息的结构化网页批注，复用后续消息的处理链路。 */
      browserComments?: ZeusBrowserComment[];
      /** 首条消息的网页批注提示词。 */
      browserCommentContent?: string;
      /** 本次创建选择的上下文窗口容量。 */
      contextCapacityTokens?: number | null;
      mode: 'create';
      /** 首发与后续消息共用选区评论，保留原文与用户问题。 */
      conversationContext?: ConversationContextDraft;
      source?: 'code_review';
      stageId?: string;
      content?: string;
      skillId?: string;
      attachments?: NativeConversationAttachment[];
      inheritConversationId?: string;
      permissionMode: NativePermissionMode;
      collaborationMode: NativeCollaborationMode;
      serviceTier?: string | null;
      model?: string;
      effort?: string;
      idempotencyKey: string;
      clientUserMessageId: string;
      agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude';
      goalObjective?: string;
      pluginReferences?: PluginSkillReference[];
      expertMentions?: Array<{ employeeId: string }>;
      skillReferences?: Array<{ id: string }>;
      computerUseRequested?: boolean;
      displayText?: string;
    }
  | {
      mode: 'resume';
      conversationId: string;
      content: string;
      collaborationMode: NativeCollaborationMode;
      idempotencyKey: string;
      clientUserMessageId: string;
      agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude';
    }
  | {
      mode: 'reference_legacy';
      sourceConversationId: string;
      messageIds: string[];
      content: string;
      permissionMode: NativePermissionMode;
      collaborationMode: NativeCollaborationMode;
      idempotencyKey: string;
      clientUserMessageId: string;
      agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude';
    };

export interface StartProjectConversationRequest {
  /** 与新会话一起创建关联任务；命名由服务端异步完成。 */
  createTask?: boolean;
  /** 首发与后续消息共用选区评论，保留原文与用户问题。 */
  conversationContext?: ConversationContextDraft;
  /** 首条消息的结构化网页批注，复用后续消息的处理链路。 */
  browserComments?: ZeusBrowserComment[];
  /** 首条消息的网页批注提示词。 */
  browserCommentContent?: string;
  /** 上下文窗口容量；空值使用默认。 */
  contextCapacityTokens?: number | null;
  source?: 'code_review';
  inheritConversationId?: string;
  worktree?: ConversationWorktreeOptions;
  workspaceMode?: 'direct' | 'worktree';
  agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude';
  mode: 'create';
  content: string;
  attachments: NativeConversationAttachment[];
  permissionMode: NativePermissionMode;
  collaborationMode: NativeCollaborationMode;
  serviceTier?: string | null;
  model?: string;
  effort?: string;
  idempotencyKey: string;
  clientUserMessageId: string;
  goalObjective?: string;
  pluginReferences?: PluginSkillReference[];
  expertMentions?: Array<{ employeeId: string }>;
  skillReferences?: Array<{ id: string }>;
  computerUseRequested?: boolean;
  displayText?: string;
}

export interface SendNativeMessageRequest {
  /** 用户只指定原失败轮次，续接指令和权限由服务端生成。 */
  retryOfTurnId?: string;
  /** 本次发送的容量，独立于当前正在执行的轮次。 */
  contextCapacityTokens?: number | null;
  /** 绑定原始异步问题，沿用现有提交及确认链路。 */
  questionAnswer?: AsyncQuestionAnswer;
  agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude';
  content: string;
  displayText?: string;
  composerDraft?: string;
  attachments: NativeConversationAttachment[];
  browserComments?: ZeusBrowserComment[];
  browserCommentContent?: string;
  conversationContext?: ConversationContextDraft;
  delivery: 'queue' | 'steer_now';
  expectedTurnId?: string;
  model?: string;
  effort?: string;
  serviceTier?: string | null;
  permissionMode?: NativePermissionMode;
  collaborationMode: NativeCollaborationMode;
  pluginReferences?: PluginSkillReference[];
  expertMentions?: Array<{ employeeId: string }>;
  skillReferences?: Array<{ id: string }>;
  computerUseRequested?: boolean;
  idempotencyKey: string;
  clientUserMessageId: string;
}

export interface NativeOperationAcceptance {
  /** 命令回执同时携带当前权威队列及会话同步水位。 */
  queue?: NativeQueueSnapshot;
  operation: Record<string, unknown> & { status: string };
  conversation: Record<string, unknown> & { id: string };
  submission?: Record<string, unknown> & { id: string };
}

export interface NativePlanImplementationResponseAcceptance {
  operation: NativeOperationAcceptance['operation'];
  request: NativePlanImplementationRequest;
  queue: NativeQueueSnapshot;
  acknowledged: true;
}

/** 会话首发命令 会把本地重连 id 派生为外部 operation identity；两者必须同时保留并分别校验。 */
export interface NativeConversationStartDispatchResult {
  acceptance: NativeOperationAcceptance;
  operationIdentity: string;
}

export interface NativeRealtimeEventEnvelope {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface NativeConversationEventPage {
  conversationId: string;
  conversationSchemaGeneration: '2026-08-16-unified-conversation-segments';
  syncStreamGeneration: 'zeus-conversation-sync-v2';
  baseSequence: number | null;
  throughEventSeq: number;
  nextCursor: number;
  hasMore: boolean;
  requestedBeforeBaseline: boolean;
  events: NativeRealtimeEventEnvelope[];
}

interface NativeEventIdentity extends Record<string, unknown> {
  projectId: string;
  conversationId: string;
  threadId?: string;
  generationId: string;
  conversationSchemaGeneration: '2026-08-16-unified-conversation-segments';
  syncStreamGeneration: 'zeus-conversation-sync-v2';
  entityRevision: number | string;
  sequence: number;
}

interface NativeEvent<Type extends string, Payload extends NativeEventIdentity> {
  id: string;
  type: Type;
  payload: Payload;
  createdAt: string;
}

export type NativeConversationAttentionKind = 'none' | 'unread' | 'completed' | 'failed' | 'interrupted';

type NativeTurnEventPayload = NativeEventIdentity & {
  turnId: string;
  status?: string;
  error?: NativeTurnFailureSnapshot | null;
  severity?: 'warning' | 'error';
  submissionId?: string;
  startedAt?: string;
  completedAt?: string;
  hasUnreadAttention?: boolean;
  /** 无交接正文时也由轮次终态标记操作交接。 */
  operationHandoff?: true;
  /** 实时接纳新分段时随轮次开始事件交付的模型切换事实。 */
  routeSwitch?: ConversationRouteSwitch;
  /** 轮次终态携带结算后的权威队列，与失败状态同时接管界面。 */
  queue?: NativeQueueSnapshot;
};
type NativeItemEventPayload = NativeEventIdentity & {
  turnId: string;
  itemId: string;
  itemType: string;
  itemPayload: Record<string, unknown>;
  status?: string;
  phase?: string;
  /** 实时事件对应的线协议族。 */
  protocolFamily?: string | null;
  /** 实时事件对应的稳定展示阶段。 */
  stageId?: string | null;
  textContent?: string;
  itemResources?: ConversationResource[];
  /** 服务端写入完成后附加的持久显示位置。 */
  transcript?: ConversationTranscriptEnvelope;
};

export interface NativeExpertExecutionProjection {
  id: string;
  submissionId: string;
  ordinal: number;
  status: string;
  actor: Record<string, unknown>;
  text: string;
  error: Record<string, unknown> | null;
}

export type NativeConversationEvent =
  | NativeEvent<'conversation.system_message.updated', NativeEventIdentity & { message: ConversationSystemMessage }>
  | NativeEvent<
      'conversation.transport.changed',
      NativeEventIdentity & {
        transportKind?: string;
        providerState?: string;
        providerThreadId?: string;
        /** Provider 断流后的后台核对阶段，不表示重新执行模型请求。 */
        recoveryState?: 'reconnecting' | 'idle';
        /** 当前只读核对次数；零表示没有正在进行的恢复。 */
        reconnectAttempt?: number;
        /** 本轮只读核对的最大次数。 */
        reconnectAttempts?: number;
      }
    >
  | NativeEvent<'conversation.thread.changed', NativeEventIdentity & { providerThreadId?: string; providerState?: string }>
  | NativeEvent<'conversation.turn.started', NativeTurnEventPayload>
  | NativeEvent<'conversation.turn.completed', NativeTurnEventPayload>
  | NativeEvent<'conversation.turn.retrying', NativeTurnEventPayload>
  | NativeEvent<'conversation.turn.plan.updated', NativeTurnEventPayload & { plan: NativeTurnPlanSnapshot }>
  | NativeEvent<'conversation.turn.change_set.changed', NativeTurnEventPayload & { changeSetId: string; changeSet: TurnChangeSet }>
  | NativeEvent<'conversation.item.started', NativeItemEventPayload>
  | NativeEvent<'conversation.item.delta', NativeItemEventPayload & { textContent: string }>
  | NativeEvent<'conversation.item.completed', NativeItemEventPayload & { textContent: string }>
  | NativeEvent<'conversation.transcript.placement.changed', NativeEventIdentity & { orderEpoch: number; revision: number }>
  | NativeEvent<'conversation.expert.round.changed', NativeEventIdentity & { submissionId: string; turnId: string; executions: NativeExpertExecutionProjection[] }>
  | NativeEvent<'conversation.expert.execution.changed', NativeEventIdentity & { turnId?: string; execution: NativeExpertExecutionProjection }>
  | NativeEvent<'conversation.settings.changed', NativeEventIdentity & { model: string; effort?: string }>
  | NativeEvent<'conversation.tokenUsage.changed', NativeEventIdentity & SharedNativeTokenUsageSnapshot>
  | NativeEvent<'conversation.sessionMetrics.changed', NativeEventIdentity & { sessionMetrics: NativeSessionMetricsSnapshot }>
  | NativeEvent<'conversation.rateLimits.changed', NativeEventIdentity & { value: Record<string, unknown> }>
  | NativeEvent<'conversation.mcpStartup.changed', NativeEventIdentity & { value: Record<string, unknown> }>
  | NativeEvent<'conversation.queue.changed', NativeEventIdentity & { queue: NativeQueueSnapshot }>
  | NativeEvent<'conversation.submission.steering', NativeEventIdentity & { submission: NativeQueuedSubmission; queue: NativeQueueSnapshot }>
  | NativeEvent<
      'conversation.request.created',
      NativeEventIdentity & {
        turnId?: string;
        requestId: string;
        requestKind: string;
        request?: NativePendingRequest;
      }
    >
  | NativeEvent<
      'conversation.request.changed',
      NativeEventIdentity & {
        turnId?: string;
        requestId: string;
        requestKind: string;
        request: NativePendingRequest;
      }
    >
  | NativeEvent<
      'conversation.request.resolved',
      NativeEventIdentity & {
        turnId?: string;
        requestId: string;
        requestKind?: string;
        resolvedBy?: string;
        answerAvailability?: 'complete' | 'unavailable' | 'not_applicable';
        request?: NativePendingRequest;
      }
    >
  | NativeEvent<'conversation.request.snoozed', NativeEventIdentity & { requestId: string }>
  | NativeEvent<
      'conversation.plan_implementation_request.changed',
      NativeEventIdentity & {
        requestId: string;
        turnId?: string;
        planItemId?: string;
        status: NativePlanImplementationRequest['status'];
        submissionId?: string;
        collaborationMode?: NativeCollaborationMode;
      }
    >
  | NativeEvent<
      'conversation.collaboration_mode.changed',
      NativeEventIdentity & {
        collaborationMode: NativeCollaborationMode;
      }
    >
  | NativeEvent<'conversation.goal.updated', NativeEventIdentity & { goal: NativeGoalSnapshot; timeline?: NativeGoalTimelineEvent[]; eventKind?: string | null; notificationEligible?: boolean }>
  | NativeEvent<'conversation.goal.cleared', NativeEventIdentity & { cleared: boolean; timeline?: NativeGoalTimelineEvent[] }>
  | NativeEvent<
      'conversation.plugin_app.created',
      NativeEventIdentity & {
        providerTurnId?: string;
        callId: string;
        pluginId: string;
        pluginRevisionId: string;
        serverId: string;
        toolName: string;
        app: Record<string, unknown>;
        toolResult?: { text: string; structuredContent?: unknown; isError: boolean };
      }
    >
  | NativeEvent<'conversation.native.error', NativeEventIdentity & { turnId?: string; error?: string | Record<string, unknown>; message?: string; recoveryRequired?: boolean; retryable?: boolean }>;

export const nativeConversationEventTypes = new Set<NativeConversationEvent['type']>([
  'conversation.system_message.updated',
  'conversation.transport.changed',
  'conversation.thread.changed',
  'conversation.turn.started',
  'conversation.turn.completed',
  'conversation.turn.retrying',
  'conversation.turn.plan.updated',
  'conversation.turn.change_set.changed',
  'conversation.item.started',
  'conversation.item.delta',
  'conversation.item.completed',
  'conversation.transcript.placement.changed',
  'conversation.expert.round.changed',
  'conversation.expert.execution.changed',
  'conversation.settings.changed',
  'conversation.tokenUsage.changed',
  'conversation.sessionMetrics.changed',
  'conversation.rateLimits.changed',
  'conversation.mcpStartup.changed',
  'conversation.queue.changed',
  'conversation.submission.steering',
  'conversation.request.created',
  'conversation.request.changed',
  'conversation.request.resolved',
  'conversation.request.snoozed',
  'conversation.plan_implementation_request.changed',
  'conversation.collaboration_mode.changed',
  'conversation.goal.updated',
  'conversation.goal.cleared',
  'conversation.plugin_app.created',
  'conversation.native.error',
]);

export function isNativeConversationEvent(event: NativeRealtimeEventEnvelope): event is NativeConversationEvent {
  return nativeConversationEventTypes.has(event.type as NativeConversationEvent['type']);
}

export interface NativeSessionItemBuffer {
  /** 用户原始创建时间，状态更新和模型确认不得改写。 */
  messageCreatedAt?: string;
  key: string;
  conversationId: string;
  threadId: string;
  turnId: string;
  itemId: string;
  providerItemId?: string;
  localItemId?: string;
  type: string;
  status: string;
  phase: string;
  /** 生成该条目的线协议族。 */
  protocolFamily?: string | null;
  /** 摘要、思考和工具活动共享的稳定展示阶段。 */
  stageId?: string | null;
  text: string;
  payload: Record<string, unknown>;
  resources: ConversationResource[];
  optimistic?: boolean;
  clientUserMessageId?: string;
  durableClientUserMessageId?: string;
  /** 条目首次进入会话顺序的稳定时间，后续流式更新不得覆盖。 */
  timelineAt?: string;
  updatedAt?: string;
  /** 已接纳条目的持久显示位置；乐观队列消息在接纳前可以为空。 */
  transcript?: ConversationTranscriptEnvelope;
}

/** Renderer 位置核对接口的共享响应。 */
export type NativeConversationTranscriptPlacementBatch = ConversationTranscriptPlacementBatch;

/** 明确交付给用户的资源必须脱离工具过程折叠，刷新后也保持在会话正文中。 */
export function isAssistantDeliverableItem(item: Pick<NativeSessionItemBuffer, 'resources'>): boolean {
  return item.resources.some((resource) => resource.delivery === 'assistant');
}

export interface NativeSessionError {
  /** 可选的底层原因，不改变消息处理状态。 */
  cause?: UserFacingErrorCause;
  message: string;
  code: string | null;
  recoveryRequired: boolean;
  retryable: boolean;
  status?: number;
}

export interface NativeSessionState {
  /** 已接纳的系统消息不参与 Provider 轮次状态。 */
  systemMessages?: Record<string, ConversationSystemMessage>;
  /** 更早系统消息的独立持久位置游标。 */
  systemMessagesCursor?: string | null;
  /** 位置索引仍在准备，保留当前正文而不当作模型失败。 */
  transcriptInitializing?: boolean;
  transportState: TransportState;
  reconnectAttempt: number;
  /** Provider 回复流断开后的当前只读核对次数。 */
  providerReconnectAttempt: number;
  /** Provider 回复流断开后的最大只读核对次数。 */
  providerReconnectAttempts: number;
  /** 正在核对的 Provider 轮次身份。 */
  providerReconnectTurnId: string | null;
  conversationState: ConversationState;
  projectId: string | null;
  conversationId: string | null;
  providerThreadId: string | null;
  activeTurnId: string | null;
  startedTurnId: string | null;
  /** 权威首屏或实时事件拥有的当前摘要，历史补读不能改写。 */
  currentReasoningItem?: NativeSessionItemBuffer | null;
  snapshot: NativeConversationSnapshot | null;
  turnsByProviderId: Record<string, NativeTurnSnapshot>;
  changeSetsByProviderId: Record<string, TurnChangeSet>;
  terminalTurnIds: Record<string, 'completed' | 'interrupted' | 'failed'>;
  items: Record<string, NativeSessionItemBuffer>;
  itemOrder: string[];
  queue: NativeQueueSnapshot | null;
  pendingRequests: NativePendingRequest[];
  planImplementationRequests: NativePlanImplementationRequest[];
  providerSettings: NativeProviderSettingsSnapshot | null;
  tokenUsage: NativeTokenUsageSnapshot | null;
  unifiedUsage: NativeUnifiedUsageSnapshot | null;
  sessionMetrics: NativeSessionMetricsSnapshot | null;
  rateLimits: NativeProviderValueSnapshot | null;
  mcpStartup: NativeProviderValueSnapshot | null;
  seenEventIds: Record<string, true>;
  lastSequenceByGeneration: Record<string, number>;
  lastEventId: string | null;
  draft: string;
  attachments: NativeConversationAttachment[];
  browserSubmission: ZeusBrowserPreparedSubmission | null;
  contextDraft: ConversationContextDraft;
  /** 删除回执丢失时仍保留取回动作及原附件。 */
  pendingDraftReturn?: NativePendingDraftReturn | null;
  transcriptRevision: number;
  /** 最近内容批次的有界变更记录；结构变化会中断连续修订。 */
  /** 明确删除的显示身份及其修订，避免迟到页复活旧条目。 */
  removedTranscriptEntryIds?: Record<string, number>;
  transcriptContentChanges?: Array<{ key: string; revision: number }>;
  /** 仅实时新建的条目允许播放入场动画。 */
  transcriptLiveItemKeys?: string[];
  feedbackEpoch: number;
  visibleFeedbackEpoch: number;
  busyOperation: string | null;
  error: NativeSessionError | null;
}

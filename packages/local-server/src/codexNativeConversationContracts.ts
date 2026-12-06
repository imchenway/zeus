import type { TaskWorkToolPort } from './taskWorkDynamicTools.js';
import type { ConversationDispatchPerformanceSample } from './performanceObservability.js';
import type { AsyncQuestionAnswer } from '@zeus/shared';
import type { ConversationSourceContextReader } from './conversationSourceContext.js';
import type { UserFacingErrorCause } from '@zeus/shared';
import type { CodexAppServerManager, CodexServerRequestResponse } from '@zeus/ai-runtime';
import type { CodexBootstrapAdditionalContext, TaskPushMessageLayout } from '@zeus/shared';
import type {
  CommandDeliveryRepository,
  ConversationCollaborationMode,
  ConversationExecutionRepository,
  ConversationGoalRepository,
  ConversationPermissionMode,
  ConversationPlanActionRepository,
  ConversationProviderItemRepository,
  ConversationProviderSyncCheckpointRepository,
  ConversationRepository,
  ConversationResourceRepository,
  ConversationServerRequestRepository,
  ConversationSubmissionRepository,
  ConversationTranscriptRepository,
  ConversationTurnRepository,
  ProviderEventReceiptRepository,
  SettingRepository,
  ZeusConversationGoalRecord,
  ZeusDatabase,
} from '@zeus/storage';
import type { BrowserAutomationPort } from './browserAutomation.js';
import type { ZeusToolAuditEvent } from './zeusToolRegistry.js';
import type { CodexUsageService } from './codexUsageService.js';
import type { ProviderDispatchContextCompiler } from './contextDispatchService.js';
import type { ConversationSegmentLifecycle } from './conversationExecutionCoordinator.js';
import type { ManagedConversationToolResultStore } from './conversationPortableContext.js';
import type { ConversationEventFlowControl } from './eventFlowControl.js';
import type { TurnChangeSetService } from './turnChangeSets.js';
import type { ZeusConversationPluginRuntime } from './zeusConversationPluginRuntime.js';

export interface CreateCodexNativeConversationCoordinatorOptions {
  manager: CodexAppServerManager;
  enabled: boolean;
  commandPath: string | (() => string);
  externalAgentHome?: string;
  db: ZeusDatabase;
  conversations: ConversationRepository;
  turns: ConversationTurnRepository;
  providerItems: ConversationProviderItemRepository;
  resources: ConversationResourceRepository;
  changeSets: TurnChangeSetService;
  submissions: ConversationSubmissionRepository;
  requests: ConversationServerRequestRepository;
  /** 请求投影与正文共用的持久显示索引。 */
  transcripts: ConversationTranscriptRepository;
  planActions: ConversationPlanActionRepository;
  goals: ConversationGoalRepository;
  /** 双执行链交接目标时记录唯一控制来源。 */
  goalControls?: import('@zeus/storage').ConversationRuntimeRepository;
  /** 操作任务交接的正文保留在历史中，等待实际结果后再提醒。 */
  isOperationHandoff?(conversationId: string, turnId: string): boolean;
  receipts: ProviderEventReceiptRepository;
  syncCheckpoints: ConversationProviderSyncCheckpointRepository;
  settings: SettingRepository;
  usage: CodexUsageService;
  execution: ConversationExecutionRepository;
  commandDeliveries: CommandDeliveryRepository;
  /** 核对跨分段发送的候选线程；与组合根的启动恢复共用持久接纳流程。 */
  reconcileOutcomeUnknownSwitches?: (conversationId: string) => Promise<void>;
  toolResults: ManagedConversationToolResultStore;
  eventFlow: ConversationEventFlowControl;
  broadcast: (type: string, payload: Record<string, unknown>) => void;
  /** 本地派发诊断只记录阶段和耗时，不影响提交接纳与恢复。 */
  recordDispatchPerformance?: (sample: ConversationDispatchPerformanceSample) => void;
  now: () => string;
  browserAutomation?: BrowserAutomationPort;
  /** 操作模型委派复用宿主管理的普通子代理。 */
  automationAgents?: Pick<BrowserAutomationPort, 'invoke'>;
  /** 主会话停止时联动停止已接纳的子任务。 */
  stopSubagents?(conversationId: string): Promise<void>;
  /** 当前任务的本地编排工具。 */
  workTools?: TaskWorkToolPort;
  /** 具备产品来源查询时，向模型注册只读历史入口。 */
  sourceContexts?: ConversationSourceContextReader;
  plugins?: ZeusConversationPluginRuntime;
  auditNativeTool?: (event: ZeusToolAuditEvent) => void | Promise<void>;
  trustedAttachmentRoots: string[];
  generatedImageRoot?: string;
  /** 独立产物目录，用于登记完成答复里的 HTML 预览。 */
  htmlArtifactsDirectory?: string;
  getProjectRoot: (projectId: string) => string | null;
  ensureExecutionContext: (input: {
    conversationId: string;
    mode: 'reconcile' | 'submit' | 'dispatch' | 'recover_queue' | 'restore';
    /** 恢复命令在工作树发生实际修改前记回执。 */
    beforeWorkspaceWrite?: () => void;
  }) => Promise<{
    projectLocalPath: string;
    writableRoots?: string[];
    executionWorkspaceMode?: 'direct' | 'worktree';
  } | null>;
  /** 实际目标发送或恢复前校验冻结预算；不按旧模型替代新路由。 */
  validateContextCapacity(budget: number | null, sourceId: string | null, modelId: string, runtime: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok'): void;
  compileDispatchContext: ProviderDispatchContextCompiler;
  /** 为多仓或嵌套仓库工作目录生成静态布局提示，单仓根返回 null。 */
  resolveWorkspaceInstructions?: (input: { conversationId: string; projectId: string; cwd: string }) => string | null;
  preflightCodexModelBudget: (input: { modelId: string; modelSourceId: string | null; providerGenerationId: string | null }) => void;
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

export interface ConversationDispatchContext {
  /** 会话创建时冻结的上下文容量，空值保留默认。 */
  contextCapacityTokens?: number | null;
  projectId: string;
  projectLocalPath: string;
  taskId: string | null;
  executionWorkspaceMode?: 'direct' | 'worktree';
  model: string;
  modelSourceId: string | null;
  effort?: string;
  serviceTier?: string | null;
  allowCodeChanges: boolean;
  allowTests: boolean;
  allowGitCommit: boolean;
  permissionMode: ConversationPermissionMode;
  allowedAttachmentRoots?: string[];
  writableRoots?: string[];
  workMode: ConversationCollaborationMode;
  applyLegacyTaskGuards?: boolean;
  ephemeral?: boolean;
  additionalContext?: CodexBootstrapAdditionalContext;
  operationContext?: Record<string, unknown>;
  holdDispatch?: boolean;
}

export type NativeOperationStatus = 'queued' | 'active' | 'steering' | 'steered' | 'interrupted' | 'responded' | 'provider_archived' | 'recovery_required';

export interface NativeAcceptedOperation {
  operationId: string;
  conversationId: string;
  submissionId: string;
  status: NativeOperationStatus;
  providerThreadId: string | null;
  providerTurnId: string | null;
}

export interface NativeTurnResultWaiter {
  resolve(result: NativeTurnResult): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export interface NativeSubmissionError {
  /** 可选的底层原因，不改变消息处理状态。 */
  cause?: UserFacingErrorCause;
  code: string;
  message: string;
  recoveryRequired: boolean;
}

export type NativeSubmissionRecoveryKind = 'interaction_response';

export interface NativeQueuedSubmission {
  /** 内部提交保留队列与恢复能力，展示为系统操作而非用户发言。 */
  internalOperation?: boolean;
  /** 任务推送保留冻结任务输入，不能恢复为普通文本消息。 */
  taskPushSubmission?: boolean;
  /** 明确关联被取消的原提交，实时与重新加载均可清理其临时气泡。 */
  replacementOfSubmissionId?: string;
  /** 绑定原始异步问题，沿用现有提交及确认链路。 */
  questionAnswer?: AsyncQuestionAnswer;
  id: string;
  conversationId: string;
  content: string;
  composerDraft?: string;
  status: 'queued' | 'paused';
  delivery: 'queue' | 'steer_now';
  attachments: NativeConversationAttachmentInput[];
  browserComments?: Record<string, unknown>[];
  browserCommentContent?: string;
  conversationContext?: Record<string, unknown>;
  expectedTurnId: string | null;
  clientUserMessageId: string;
  controlAction?: 'implement_plan' | 'refine_plan';
  recoveryKind?: NativeSubmissionRecoveryKind;
  position: number;
  /** 暂停的引导保留原目标轮次，队列展示不能因此隐藏恢复入口。 */
  providerTurnId: string | null;
  pausedReason: string | null;
  error: NativeSubmissionError | null;
  createdAt: string;
  updatedAt: string;
}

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
  conversationId: string;
  state: NativeConversationRunState;
  waitReason: NativeQueueWaitReason;
  submissions: NativeQueuedSubmission[];
}

export interface LegacyConversationReference {
  conversationId: string;
  messageIds: string[];
}

export interface NativeProviderWriteLifecycle {
  markPrepared(resourceId: string): Promise<void>;
  markRpcStarted(resourceId: string): void;
}

export interface NativeTurnCommandInput<T> {
  operation: 'turn_steer' | 'turn_interrupt' | 'server_request_response';
  conversationId: string;
  threadId: string;
  turnId: string;
  commandKey: string;
  requestIdentity: unknown;
  issuedAt?: string;
  providerGenerationId?: string | null;

  invoke(traceIdentity: string | null): Promise<T>;

  isExplicitRejection?(error: unknown): boolean;

  mutateBusinessState?(result: T): void;
}

export type NativeTurnCommandExecutor = <T>(input: NativeTurnCommandInput<T>) => Promise<T>;

export interface NativeSessionCommandInput<T> {
  operation: 'goal_set' | 'goal_clear' | 'thread_archive' | 'thread_unarchive';
  conversationId: string;
  threadId: string;
  commandKey: string;
  requestIdentity: unknown;

  invoke(traceIdentity: string | null): Promise<T>;

  recoverAccepted?(nativeSessionId: string): Promise<T>;

  mutateBusinessState?(result: T): void;
}

export type NativeSessionCommandExecutor = <T>(input: NativeSessionCommandInput<T>) => Promise<T>;

export interface NativeConversationAttachmentInput {
  name: string;
  mime: string;
  size: number;
  localPath?: string;
  uploadRef?: string;
  /** Local Server 验签或校验可信目录后确认的真实路径授权；API 调用方不能自行声明。 */
  authorizedPath?: string;
  /** 任务首发服务端快照中的附件位置身份；普通会话附件不填写。 */
  taskPushAttachmentKey?: string;
}

export interface NativeConversationSkillInput {
  id: string;
  name: string;
  description: string;
  /** Runtime Adapter 内部使用的绝对 SKILL.md 投影路径。 */
  path: string;
}

export interface NativeQuestionAnswerAttachmentInput {
  questionId: string;
  attachments: NativeConversationAttachmentInput[];
}

export interface StartTaskConversationInput {
  /** 首发与后续消息共用选区评论，保留原文与用户问题。 */
  conversationContext?: Record<string, unknown>;
  /** 首发与后续消息共用结构化网页批注。 */
  browserComments?: Record<string, unknown>[];
  /** 首发与后续消息共用网页批注提示词。 */
  browserCommentContent?: string;
  /** 会话创建时冻结的上下文容量，空值保留默认。 */
  contextCapacityTokens?: number | null;
  /** 绑定原始异步问题，沿用现有提交及确认链路。 */
  questionAnswer?: AsyncQuestionAnswer;
  conversationId?: string;
  submissionId?: string;
  projectId: string;
  projectLocalPath: string;
  taskId: string;
  workspaceId?: string;
  environmentId?: string;
  /** 任务会话执行现场的持久语义；直接目录不得因缺少 worktree 记录而被判定为现场丢失。 */
  executionWorkspaceMode?: 'direct' | 'worktree';
  conversationTitle?: string;
  /** 多仓任务只把逐仓 worktree 与显式共享目录授予写权限。 */
  writableRoots?: string[];
  taskTitle: string;
  prompt: string;
  displayText?: string;
  composerDraft?: string;
  model: string;
  skill?: NativeConversationSkillInput;
  /** 本轮完整的显式 Skill 选择。 */
  skills?: NativeConversationSkillInput[];
  modelSourceId?: string | null;
  effort?: string;
  serviceTier?: string | null;
  requestedServiceTier?: string | null;
  allowCodeChanges: boolean;
  allowTests: boolean;
  allowGitCommit: boolean;
  permissionMode?: ConversationPermissionMode;
  idempotencyKey: string;
  clientUserMessageId: string;
  attachments?: NativeConversationAttachmentInput[];
  taskPushLayout?: TaskPushMessageLayout;
  /** 服务端预检后允许 Codex 读取附件的目录；不接受 Renderer 自报信任根。 */
  allowedAttachmentRoots?: string[];
  /** 会话与首条消息持久接受后立即返回，由后台队列启动 Provider；用于先进入会话再展示准备结果。 */
  deferInitialDispatch?: boolean;
  /** 执行现场尚未就绪时只持久接受消息；释放前所有队列消息都不得派发。 */
  holdDispatch?: boolean;
  /** 已经编码为 app-server v2 线协议的模型上下文。 */
  additionalContext?: CodexBootstrapAdditionalContext;
  /** 由专用业务入口保存的可恢复准备信封，只供 Zeus 使用。 */
  operationContext?: Record<string, unknown>;
  /** 后台追赶分支产生的 Provider turn，不投影成新的用户消息。 */
  internalOperation?: boolean;
  /** Codex composer 的协作模式，仅用于显式任务推送。 */
  workMode?: 'default' | 'plan';
  /** 新推送链路不再读取任务表中的 allow* 兼容字段。 */
  applyLegacyTaskGuards?: boolean;
  legacyReference?: LegacyConversationReference;
  ephemeral?: boolean;
  providerWriteLifecycle?: NativeProviderWriteLifecycle;
  goalObjective?: string;
  computerUseRequested?: boolean;
  segmentLifecycle?: ConversationSegmentLifecycle;
}

export interface StartProjectConversationInput {
  /** 可选关联任务仍使用本次新对话选择的工作目录。 */
  taskId?: string;
  /** 应用层在一个事务中创建任务与会话。 */
  createRecord?: ConversationRepository['create'];
  /** 首发与后续消息共用选区评论，保留原文与用户问题。 */
  conversationContext?: Record<string, unknown>;
  /** 首发与后续消息共用结构化网页批注。 */
  browserComments?: Record<string, unknown>[];
  /** 首发与后续消息共用网页批注提示词。 */
  browserCommentContent?: string;
  /** 会话创建时冻结的上下文容量，空值保留默认。 */
  contextCapacityTokens?: number | null;
  executionWorkspaceMode?: 'direct' | 'worktree';
  /** 绑定原始异步问题，沿用现有提交及确认链路。 */
  questionAnswer?: AsyncQuestionAnswer;
  conversationId?: string;
  submissionId?: string;
  projectId: string;
  projectLocalPath: string;
  prompt: string;
  displayText?: string;
  composerDraft?: string;
  model: string;
  skill?: NativeConversationSkillInput;
  /** 本轮完整的显式 Skill 选择。 */
  skills?: NativeConversationSkillInput[];
  modelSourceId?: string | null;
  effort?: string;
  serviceTier?: string | null;
  requestedServiceTier?: string | null;
  permissionMode?: ConversationPermissionMode;
  collaborationMode?: ConversationCollaborationMode;
  idempotencyKey: string;
  clientUserMessageId: string;
  attachments?: NativeConversationAttachmentInput[];
  /** 服务端冻结的跨项目只读范围。 */
  allowedAttachmentRoots?: string[];
  /** 服务端冻结的跨项目写入范围。 */
  writableRoots?: string[];
  /** 会话和首条消息耐久接受后立即返回，Provider 由统一队列后台启动。 */
  deferInitialDispatch?: boolean;
  providerWriteLifecycle?: NativeProviderWriteLifecycle;
  goalObjective?: string;
  computerUseRequested?: boolean;
  segmentLifecycle?: ConversationSegmentLifecycle;
}

export interface SetNativeGoalInput {
  conversationId: string;
  objective: string;
}

export interface SubmitNativeMessageInput {
  /** 由恢复入口绑定原提交，模型、权限和容量继续使用其冻结上下文。 */
  resumeSubmissionId?: string;
  /** 仅由服务端恢复入口设置，客户端不能自行隐藏普通消息。 */
  internalOperation?: boolean;
  /** 绑定原始异步问题，沿用现有提交及确认链路。 */
  questionAnswer?: AsyncQuestionAnswer;
  conversationId: string;
  submissionId?: string;
  content: string;
  displayText?: string;
  composerDraft?: string;
  attachments?: NativeConversationAttachmentInput[];
  browserComments?: Record<string, unknown>[];
  browserCommentContent?: string;
  conversationContext?: Record<string, unknown>;
  model?: string;
  modelSourceId?: string | null;
  effort?: string;
  serviceTier?: string | null;
  requestedServiceTier?: string | null;
  permissionMode?: ConversationPermissionMode;
  collaborationMode?: ConversationCollaborationMode;
  skill?: NativeConversationSkillInput;
  /** 本轮完整的显式 Skill 选择。 */
  skills?: NativeConversationSkillInput[];
  computerUseRequested?: boolean;
  idempotencyKey: string;
  clientUserMessageId: string;
  /** 只创建并冻结队列提交，不在当前 HTTP 操作中恢复或写入 Provider。 */
  deferDispatch?: boolean;
  providerWriteLifecycle?: NativeProviderWriteLifecycle;
  segmentLifecycle?: ConversationSegmentLifecycle;
}

export interface DispatchQueuedNativeMessageInput {
  conversationId: string;
  submissionId: string;
  /** 统一执行层根据提交已冻结的路由创建；协调器只复用原提交，不重新生成持久化输入。 */
  segmentLifecycle: ConversationSegmentLifecycle;
}

export interface SteerNativeMessageInput {
  /** 绑定原始异步问题，沿用现有提交及确认链路。 */
  questionAnswer?: AsyncQuestionAnswer;
  conversationId: string;
  content: string;
  displayText?: string;
  composerDraft?: string;
  attachments?: NativeConversationAttachmentInput[];
  browserComments?: Record<string, unknown>[];
  browserCommentContent?: string;
  conversationContext?: Record<string, unknown>;
  expectedTurnId: string;
  idempotencyKey: string;
  clientUserMessageId: string;
  /** 只用于询问回答附件的内部交付投影，普通消息 API 不接受该字段。 */
  requestAnswerId?: string;
  providerWriteLifecycle?: NativeProviderWriteLifecycle;
}

export interface RespondPlanImplementationRequestInput {
  conversationId: string;
  requestId: string;
  action: 'implement' | 'refine' | 'dismiss';
  feedback?: string;
  /** 修改意见沿用普通提交的受信附件格式。 */
  attachments?: NativeConversationAttachmentInput[];
  /** 公开 Command 的稳定 operationIdentity；用于避免崩溃重入时生成不同 submission。 */
  operationIdentity?: string;
}

export interface EditQueuedSubmissionInput {
  conversationId: string;
  submissionId: string;
  content: string;
  /** 正文与附件一起替换；省略字段保留原附件。 */
  attachments?: NativeConversationAttachmentInput[];
}

export interface DeleteQueuedSubmissionInput {
  conversationId: string;
  submissionId: string;
}

export interface RetryQueuedSubmissionInput {
  conversationId: string;
  submissionId: string;
}

export interface ReorderNativeQueueInput {
  conversationId: string;
  orderedSubmissionIds: string[];
}

/** 将现有队首提交引导到活动的 Provider 轮次。 */
export interface SendQueuedNowInput {
  conversationId: string;
  submissionId: string;
  /** 指定值为点击时的 Provider 轮次 ID，省略表示以服务端当前轮次为目标。 */
  expectedTurnId?: string;
  providerWriteLifecycle?: NativeProviderWriteLifecycle;
}

export interface ResumeNativeQueueInput {
  conversationId: string;
}

/** 恢复意图必须显式传入，检查不能隐式继续派发。 */
export interface RecoverNativeQueueInput {
  conversationId: string;
  /** 检查仅更新已确认状态；继续才允许恢复执行。 */
  intent: 'check' | 'continue';
}

/** 恢复先校验本地身份，再执行外部动作。 */
export interface RestoreArchivedConversationInput {
  conversationId: string;
  /** 第一次实际外部动作前记录父命令写出标记。 */
  beforeExternalWrite?: () => void;
  /** 任务状态命令在独立的会话归档状态提交前记回执。 */
  beforeLocalRestore?: () => void;
}

/** 归档使用执行证据门禁，实际 Provider 调用前才记录写出。 */
export interface ArchiveConversationInput {
  conversationId: string;
  /** 纯本地归档不会调用此标记。 */
  beforeExternalWrite?: () => void;
}

export interface InterruptNativeTurnInput {
  conversationId: string;
  providerTurnId: string;
  providerWriteLifecycle?: NativeProviderWriteLifecycle;
}

type NativeServerRequestResponse = CodexServerRequestResponse extends infer Response ? (Response extends CodexServerRequestResponse ? Omit<Response, 'generationId' | 'requestId'> : never) : never;

export interface RespondNativeRequestInput {
  requestId: string;
  response: NativeServerRequestResponse;
  /** 普通审批成功后，允许同一活动轮次复用授权。 */
  approveForTurn?: boolean;
  answerAttachments?: NativeQuestionAnswerAttachmentInput[];
  /** 仅用于已回答记录的受控展示元数据，不发送给 Provider。 */
  answerAttachmentPresentation?: Record<string, Array<Record<string, unknown>>>;
  providerWriteLifecycle?: NativeProviderWriteLifecycle;
}

export interface SnoozeNativeRequestInput {
  requestId: string;
}

export interface NativeTurnResult {
  conversationId: string;
  providerThreadId: string;
  providerTurnId: string;
  status: 'completed' | 'interrupted';
  answer: string;
}

export interface WaitForNativeTurnResultInput {
  conversationId: string;
  providerTurnId: string;
  timeoutMs?: number;
}

export interface CodexNativeConversationCoordinator {
  startTaskConversation(input: StartTaskConversationInput): Promise<NativeAcceptedOperation>;
  startProjectConversation(input: StartProjectConversationInput): Promise<NativeAcceptedOperation>;
  submitMessage(input: SubmitNativeMessageInput): Promise<NativeAcceptedOperation>;

  dispatchQueuedMessage(input: DispatchQueuedNativeMessageInput): Promise<NativeAcceptedOperation>;
  steerMessage(input: SteerNativeMessageInput): Promise<NativeAcceptedOperation>;
  editQueuedSubmission(input: EditQueuedSubmissionInput): Promise<NativeQueueSnapshot>;
  retryQueuedSubmission(input: RetryQueuedSubmissionInput): Promise<NativeQueueSnapshot>;
  deleteQueuedSubmission(input: DeleteQueuedSubmissionInput): Promise<NativeQueueSnapshot>;
  reorderQueue(input: ReorderNativeQueueInput): Promise<NativeQueueSnapshot>;
  sendQueuedNow(input: SendQueuedNowInput): Promise<NativeAcceptedOperation>;
  resumeInterruptedQueue(input: ResumeNativeQueueInput): Promise<NativeQueueSnapshot>;
  recoverQueue(input: RecoverNativeQueueInput): Promise<NativeQueueSnapshot>;
  archiveConversation(input: ArchiveConversationInput): Promise<NativeQueueSnapshot>;
  restoreArchivedConversation(input: RestoreArchivedConversationInput): Promise<NativeQueueSnapshot>;
  interruptTurn(input: InterruptNativeTurnInput): Promise<NativeAcceptedOperation>;
  respondToRequest(input: RespondNativeRequestInput): Promise<NativeAcceptedOperation>;
  /** 将会话权限变更实时同步到当前运行中的上下文。 */
  applyPermissionMode(conversationId: string, permissionMode: ConversationPermissionMode): void;

  snoozeRequest(input: SnoozeNativeRequestInput): Promise<void>;

  respondToPlanImplementationRequest(input: RespondPlanImplementationRequestInput): Promise<NativeAcceptedOperation>;
  setGoal(input: SetNativeGoalInput): Promise<ZeusConversationGoalRecord>;
  /** 对旧线程停止原生自动推进，不因新线程身份覆盖而误发。 */
  pauseGoalForHandoff(input: { conversationId: string; threadId: string }): Promise<void>;
  readGoal(input: { conversationId: string }): Promise<ZeusConversationGoalRecord | null>;
  pauseGoal(input: { conversationId: string }): Promise<ZeusConversationGoalRecord>;
  resumeGoal(input: { conversationId: string }): Promise<ZeusConversationGoalRecord>;
  clearGoal(input: { conversationId: string }): Promise<{ cleared: boolean }>;
  recover(): Promise<void>;
  close(): Promise<void>;
}

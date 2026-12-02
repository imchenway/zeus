import type { EmployeeWorkSettings, EmployeeWorkOutputKind } from '@zeus/shared';
import type { DigitalEmployeeAvatarId } from '@zeus/shared';
import type { TaskPushMessageLayout } from '@zeus/shared';
import type { CodexTaskPushModelCapability, TaskPushSupplementalAttachmentInput } from '../../session/sessionTypes.js';
import type { TaskWorkflowSnapshot } from '../tasks/taskContracts.js';

/** 员工模型绑定可保存所有已接入的原生运行时。 */
export type DigitalEmployeeAgentKind = 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok';
export type DigitalEmployeePermissionMode = 'read-only' | 'auto' | 'auto-review' | 'full-access';
export type DigitalEmployeeWorkMode = 'default' | 'plan';
export type DigitalEmployeeAutomationTriggerKind = 'immediate' | 'once' | 'daily' | 'weekly' | 'interval' | 'task_created' | 'task_updated' | 'task_status_changed' | 'code_changed';
export type DigitalEmployeeAutomationActionKind = 'assign_task' | 'create_and_assign_task' | 'explore_project';
export type DigitalEmployeeExecutionStatus = 'queued' | 'dispatching' | 'running' | 'waiting' | 'delivery_pending' | 'delivered' | 'blocked' | 'failed' | 'cancelled';
export type DigitalEmployeeDeliveryStage = 'none' | 'commit' | 'push' | 'merge' | 'deploy' | 'complete' | 'done';
export type DigitalEmployeeExecutionMode = 'legacy_single_conversation' | 'staged';

export interface ModelPolicyV1 {
  defaultMode: 'project' | 'explicit';
  defaultModel: string | null;
  allowedModels: string[];
  allowedReasoningEfforts: string[];
  allowedServiceTiers: string[];
}

export interface SkillPolicyV1 {
  allowedSkillIds: string[];
}

export interface AuthorityPolicyV1 {
  permissionMode: DigitalEmployeePermissionMode;
  allowCodeChanges: boolean;
  allowTests: boolean;
  allowCommit: boolean;
  allowPush: boolean;
  allowMerge: boolean;
  allowDeploy: boolean;
  allowComplete: boolean;
}

export interface AgentEntrypointV2 {
  kind: 'agent';
  prompt: string;
  agentKind: DigitalEmployeeAgentKind;
  modelPolicy: ModelPolicyV1;
  skillPolicy: SkillPolicyV1;
  authorityPolicy: AuthorityPolicyV1;
}

export interface DigitalEmployeeDeliveryGrants {
  allowCommit: boolean;
  allowPush: boolean;
  allowMerge: boolean;
  allowDeploy: boolean;
  allowComplete: boolean;
}

export interface DigitalEmployeeTemplateRecord {
  /** 员工默认上下文容量。 */
  contextCapacityTokens?: number | null;
  /** 内置创建模板与用户已经创建的跨项目员工严格区分。 */
  identityKind?: 'template' | 'employee';
  /** 全局经验读取偏好。 */
  memoryEnabled?: boolean;
  /** 员工默认允许源码修改。 */
  allowCodeChanges?: boolean;
  /** 员工默认允许运行已有检查。 */
  allowTests?: boolean;
  /** 各交付动作独立授权。 */
  deliveryGrants?: DigitalEmployeeDeliveryGrants;
  id: string;
  name: string;
  description: string;
  role: string;
  domain: string;
  /** 未选择时按岗位使用默认头像。 */
  avatarId?: DigitalEmployeeAvatarId | null;
  /** 允许的 Zeus Skill 稳定身份集合。 */
  skillIds: string[];
  prompt: string;
  agentKind: DigitalEmployeeAgentKind;
  model: string | null;
  reasoningEffort: string | null;
  serviceTier: string | null;
  permissionMode: DigitalEmployeePermissionMode;
  workMode: DigitalEmployeeWorkMode;
  builtIn: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface DigitalEmployeeTaskFilter {
  managementStatuses: string[];
  taskTypes: string[];
  requiredTags: string[];
}

export interface DigitalEmployeeRecord extends Omit<DigitalEmployeeTemplateRecord, 'builtIn'> {
  /** 跨项目员工身份，历史仅项目员工保留为空。 */
  globalEmployeeId?: string | null;
  /** 新工作读取个人经验的偏好。 */
  memoryEnabled?: boolean;
  projectId: string;
  templateId: string | null;
  enabled: boolean;
  autoClaim: boolean;
  autonomousExploration: boolean;
  maxConcurrency: number;
  taskFilter: DigitalEmployeeTaskFilter;
  allowCodeChanges: boolean;
  allowTests: boolean;
  deliveryGrants: DigitalEmployeeDeliveryGrants;
  deployCommandId: string | null;
  entrypoint: AgentEntrypointV2 | null;
  entrypointMigrationState: 'ready' | 'requires_selection' | 'requires_configuration';
}

export interface DigitalEmployeeAutomationRecord {
  id: string;
  projectId: string;
  employeeId: string;
  name: string;
  enabled: boolean;
  triggerKind: DigitalEmployeeAutomationTriggerKind;
  triggerConfig: Record<string, unknown>;
  actionKind: DigitalEmployeeAutomationActionKind;
  actionConfig: Record<string, unknown>;
  nextRunAt: string | null;
  cursorSequence: number;
  lastTriggeredAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface DigitalEmployeeExecutionRecord {
  id: string;
  projectId: string;
  taskId: string;
  employeeId: string;
  templateId: string | null;
  automationId: string | null;
  source: 'manual' | 'task_pool' | 'exploration' | 'automation';
  sourceRef: string | null;
  status: DigitalEmployeeExecutionStatus;
  executionMode: DigitalEmployeeExecutionMode;
  workflowId: string | null;
  currentStageId: string | null;
  revision: number;
  employeeSnapshot: DigitalEmployeeRecord;
  deliveryGrantsSnapshot: DigitalEmployeeDeliveryGrants;
  conversationId: string | null;
  environmentId: string | null;
  deliveryStage: DigitalEmployeeDeliveryStage;
  deliveryState: Record<string, unknown>;
  attempt: number;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  finalizedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DigitalEmployeeCollaborationProjection {
  execution: DigitalEmployeeExecutionRecord | null;
  workflow: TaskWorkflowSnapshot | null;
  blockingReasons: Array<{ code: string; message: string }>;
  legacyAdoptionAvailable: boolean;
}

export interface DigitalEmployeeStageDecisionInput {
  sourceStageId: string;
  deliverableId: string;
  deliverableVersion: number;
  expectedExecutionRevision: number;
  expectedSourceStageRevision: number;
}

export interface DigitalEmployeeTemplateInput {
  /** 默认执行后端。 */
  agentKind?: DigitalEmployeeAgentKind;
  /** 模型稳定身份。 */
  model?: string | null;
  /** 模型推理档位。 */
  reasoningEffort?: string | null;
  /** 默认上下文容量。 */
  contextCapacityTokens?: number | null;
  /** 默认服务速率。 */
  serviceTier?: string | null;
  /** 工作模式。 */
  workMode?: DigitalEmployeeWorkMode;
  /** 会话权限模式。 */
  permissionMode?: DigitalEmployeePermissionMode;
  /** 明确启用的技能身份。 */
  skillIds?: string[];
  /** 默认经验读取偏好。 */
  memoryEnabled?: boolean;
  name: string;
  description?: string;
  role: string;
  domain?: string;
  /** 预置头像的稳定身份。 */
  avatarId?: DigitalEmployeeAvatarId | null;
  prompt: string;
}

export interface DigitalEmployeeCapabilitiesSnapshot {
  /** 用于展示跟随默认后的模型能力。 */
  preferredModel?: string | null;
  /** 原生目标能力，只在当前宿主明确支持时提供入口。 */
  goals?: { supported: boolean; enabled: boolean; stage: string | null };
  generationId: string;
  initializedAt: string;
  models: CodexTaskPushModelCapability[];
  available?: false;
  availabilityReason?: string;
}

export type TaskWorkItemStatus = 'queued' | 'active' | 'waiting_manager' | 'completed' | 'blocked' | 'failed' | 'cancelled';
export type TaskWorkRunStatus = 'prepared' | 'dispatching' | 'active' | 'waiting_input' | 'runtime_completed' | 'succeeded' | 'failed' | 'outcome_unknown' | 'cancelled';
export type TaskWorkDeliverableStatus = 'submitted' | 'accepted' | 'changes_requested' | 'superseded';
export type TaskWorkDecisionStatus = 'pending' | 'resolved' | 'dismissed' | 'expired';

export type TaskWorkWorkspaceChoice = { mode: 'create' } | { mode: 'existing'; environmentId: string } | { mode: 'local'; branchName: string };
export type TaskWorkWorkspaceSnapshot =
  | { mode: 'direct' }
  | { mode: 'existing'; environmentId: string }
  | { mode: 'local'; repositoryRevision: string; repositories: Array<{ repositoryId: string; branchName: string }> }
  | { mode: 'create'; repositoryRevision: string; repositories: Array<{ repositoryId: string; sourceRef: string; branchName: string }> };

export interface TaskWorkRunRecord {
  /** 当前轮次的原环境关闭，返工或重试须明确新建分支。 */
  workspaceClosed?: boolean;
  /** 原会话权威目标状态，工作页只展示，控制复用原会话。 */
  goal?: { objective: string; status: string } | null;
  id: string;
  projectId: string;
  taskId: string;
  workItemId: string;
  employeeId: string;
  attempt: number;
  status: TaskWorkRunStatus;
  entrypointKind: 'agent' | 'command';
  employeeRevision: number;
  employeeSnapshot: Record<string, unknown>;
  entrypointSnapshot: Record<string, unknown>;
  modelSnapshot: Record<string, unknown> | null;
  skillSnapshot: Record<string, unknown>;
  authoritySnapshot: Record<string, unknown>;
  contextManifest: Record<string, unknown>;
  workspaceSnapshot: TaskWorkWorkspaceSnapshot | null;
  environmentId: string | null;
  enabledSkillIds: string[];
  conversationId: string | null;
  commandRunId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  runtimeCompletedAt: string | null;
  completedAt: string | null;
}

export interface TaskWorkDeliverableRecord {
  /** 冻结证据摘要，历史无索引成果保留原文读取。 */
  bundle?: { availableKinds: EmployeeWorkOutputKind[]; sources: Array<{ kind: 'message' | 'change_set' | 'command' | 'deployment'; id: string; sha256: string; status: string; command?: string }>; gaps: string[] };
  id: string;
  projectId: string;
  taskId: string;
  workItemId: string;
  runId: string;
  version: number;
  status: TaskWorkDeliverableStatus;
  kind: string;
  title: string;
  summary: string;
  artifactSha256: string;
  contentSha256: string;
  sourceMessageId: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  acceptedAt: string | null;
}

export interface TaskWorkItemRecord {
  id: string;
  projectId: string;
  taskId: string;
  employeeId: string | null;
  /** 真实阶段与依赖安排。 */
  arrangement?: {
    stageId?: string;
    parentWorkItemId?: string;
    dependencyIds: string[];
    role: string;
    required: boolean;
    outputKinds: EmployeeWorkOutputKind[];
    settings: EmployeeWorkSettings;
    blockedReason?: string;
    cancellationRequested?: boolean;
  };
  source: 'manual' | 'automation';
  sourceRef: string | null;
  title: string;
  description: string;
  entrypointKind: 'agent' | 'command';
  status: TaskWorkItemStatus;
  currentRunId: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  runs: TaskWorkRunRecord[];
  deliverables: TaskWorkDeliverableRecord[];
}

export interface TaskWorkDecisionRecord {
  id: string;
  projectId: string;
  taskId: string;
  workItemId: string;
  runId: string | null;
  deliverableId: string | null;
  kind: 'input_required' | 'authorization' | 'deliverable_acceptance' | 'command_confirmation' | 'command_failure' | 'outcome_unknown';
  status: TaskWorkDecisionStatus;
  title: string;
  prompt: string;
  requestPayload: Record<string, unknown>;
  responsePayload: Record<string, unknown> | null;
  operationIdentity: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  expiresAt: string | null;
}

export interface TaskWorkConversationRequestRecord {
  id: string;
  conversationId: string;
  workItemId: string;
  runId: string;
  requestKind: 'command' | 'file' | 'permissions' | 'request_user_input' | 'mcp';
  createdAt: string;
  expiresAt: string | null;
}

/** 任务安排只引用实际工作，不另建运行记录。 */
export interface TaskWorkPlan {
  /** 流程身份与任务边界。 */
  id: string;
  /** 所属任务。 */
  taskId: string;
  /** 当前工作代次。 */
  generation: number;
  /** 当前安排状态。 */
  state: 'draft' | 'running' | 'paused' | 'completed' | 'cancelled';
  /** 写入比较修订。 */
  revision: number;
  /** 全任务覆盖。 */
  settings: EmployeeWorkSettings;
  /** 有序阶段及各自分工。 */
  stages: Array<{
    id: string;
    title: string;
    description: string;
    status: string;
    advanceMode: 'manual' | 'auto';
    acceptanceMode: 'manual' | 'checked';
    /** 已保存的明确验证命令。 */
    verificationCommands: string[];
    settings: EmployeeWorkSettings;
    requiredSkillIds: string[];
    items: Omit<TaskWorkItemRecord, 'runs' | 'deliverables'>[];
  }>;
}

export interface TaskWorkManagementProjection {
  /** 现行团队安排；未安排时为空。 */
  plan?: TaskWorkPlan | null;
  summary: { workItems: number; activeWorkItems: number; pendingActions: number; submittedDeliverables: number; legacyExecutions: number };
  workItems: TaskWorkItemRecord[];
  relationships: Array<Record<string, unknown>>;
  conversationRequests: TaskWorkConversationRequestRecord[];
  managerDecisions: TaskWorkDecisionRecord[];
  deliverables: TaskWorkDeliverableRecord[];
  evidenceRefs: Array<Record<string, unknown>>;
  revision: string;
}

export interface TaskWorkPreviewSelection {
  /** 执行人入口先停止当前独立工作，再接纳新的执行人。 */
  replaceActiveWork?: boolean;
  /** 启动原分工，不额外复制工作。 */
  plannedWorkItemId?: string;
  employeeId: string;
  supplementalInfo?: string | null;
  supplementalAttachments?: TaskPushSupplementalAttachmentInput[];
  /** 显式容量选择，空值使用模型默认。 */
  contextCapacityTokens?: number | null;
  modelOverride?: string | null;
  reasoningEffort?: string | null;
  serviceTier?: string | null;
  workMode?: DigitalEmployeeWorkMode | null;
  permissionMode?: DigitalEmployeePermissionMode | null;
  promptOverride?: string | null;
  skillIds?: string[];
  selectedDeliverableIds?: string[];
  workspace?: TaskWorkWorkspaceChoice;
}

export interface TaskWorkPreview {
  previewSha256: string;
  expiresAt: string;
  expectedTaskRevision: string;
  expectedEmployeeRevision: number;
  selection: TaskWorkPreviewSelection;
  /** 服务端用于核对全局与项目合成配置，界面不维护另一份员工配置。 */
  employee: { id: string; name: string; role: string; domain: string; revision: number; configurationSha256: string };
  entrypoint: Record<string, unknown> | null;
  model: Record<string, unknown> | null;
  skills: Array<
    | { source: 'skill'; id: string; name: string; description: string; directoryName: string; contentSha256: string; resourceCount: number; totalBytes: number }
    | { source: 'plugin'; id: string; name: string; description: string; pluginId: string; pluginRevisionId: string }
  >;
  authority: Record<string, unknown>;
  context: Record<string, unknown>;
  workspace: TaskWorkWorkspaceSnapshot | null;
  promptPreview: TaskPushMessageLayout | null;
  command: null | {
    id: string;
    title: string;
    revision: number;
    parameters: Array<{ key: string; label: string; description: string; type: string; required: boolean; sensitive: boolean; hasValue: boolean }>;
    safeParameterSnapshot: Record<string, string | number | boolean>;
    parameterDigest: string;
    riskFlags: Record<string, boolean>;
  };
  blockers: Array<{ code: string; message: string }>;
}

export interface DigitalEmployeeAutomationInput {
  employeeId: string;
  name: string;
  enabled?: boolean;
  triggerKind: DigitalEmployeeAutomationTriggerKind;
  triggerConfig?: Record<string, unknown>;
  actionKind: DigitalEmployeeAutomationActionKind;
  actionConfig?: Record<string, unknown>;
  nextRunAt?: string | null;
}

/** 原始审查意见绑定成果摘要，不会跟随最新会话漂移。 */
export interface TaskWorkReviewNote {
  /** 意见身份。 */
  id: string;
  /** 固定成果身份。 */
  deliverableId: string;
  /** 固定正文摘要。 */
  contentSha256: string;
  /** 文件、行号或段落定位。 */
  anchor: string;
  /** 问题与建议。 */
  content: string;
  /** 是否阻止验收。 */
  blocking: boolean;
  /** 当前处理状态。 */
  status: 'open' | 'resolved';
  /** 并发修改修订。 */
  revision: number;
  /** 首次提出时间。 */
  createdAt: string;
  /** 最后修改时间。 */
  updatedAt: string;
}

/** 经验建议经用户审查后才进入个人经验。 */
export interface EmployeeMemoryProposal {
  /** 冲突建议继续待处理，现行经验不会被隐式覆盖。 */
  conflictReason?: string;
  id: string;
  projectId: string;
  employeeId: string;
  taskId: string;
  runId: string;
  topic: string;
  kind: 'preference' | 'stable_workflow' | 'domain_knowledge' | 'safety_boundary';
  content: string;
  reason: string;
  status: 'pending' | 'accepted' | 'rejected';
  memoryId: string | null;
  revision: number;
  createdAt: string;
}

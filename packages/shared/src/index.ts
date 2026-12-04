export * from './gitDelivery.js';
/** 所有文件入口共用预览类型与格式策略。 */
export * from './filePreview.js';
/** 任务截止时间与提醒共用的跨层契约。 */
export * from './taskDeadline.js';
/** 自动化通知中心的跨层查询与确认契约。 */
export * from './automationNotifications.js';
/** 自动化表单、配置存储和调度器共用时间转换与校验。 */
export * from './automationTime.js';
/** 桌面视图与原生状态提示共用 24 小时时钟。 */
export * from './dateTimeFormat.js';
export * from './notifications.js';
import type { UserFacingErrorCause } from './userFacingError.js';
/** Zeus 任务状态：只描述真实任务生命周期，不承载任何示例或 mock 业务数据。 */
export * from './taskPush.js';
export * from './credentialTextRedaction.js';
export * from './temporaryWorkspace.js';
export * from './codexUsage.js';
/** 会话和独立生成入口共用 Codex 加速档位。 */
export * from './codexServiceTier.js';
export * from './modelPricing.js';
export * from './modelRef.js';
export * from './modelOptionOrder.js';
export * from './meteredPricing.js';
export * from './modelPricingProfile.js';
export * from './commandEnvelope.js';
export * from './commandGovernance.js';
export * from './executionHostStopCommand.js';
export * from './readOnlyValidation.js';
export * from './terminalOutput.js';
export * from './conversationDispatchWire.js';
/** 桌面端与服务端共用会话导航排序。 */
export * from './conversationOrdering.js';
export * from './conversationSnapshotV2Wire.js';
export * from './conversationTranscriptWire.js';
export * from './conversationSystemMessage.js';
export * from './im.js';
export * from './skillIdentity.js';
export * from './userFacingError.js';
export * from './networkProxy.js';
export * from './globalAgentSettings.js';
export * from './contextCapacity.js';
/** 独立输入建议的设置、目录和回执契约。 */
export * from './inputSuggestion.js';

/** 项目本地仓库发现状态；完成时间只代表当前目录最近一次完整扫描。 */
export interface ProjectRepositoryDiscovery {
  /** 本次发现所属的项目。 */
  projectId: string;
  /** 已规范化的项目目录，防止目录变更后接受旧结果。 */
  localPath: string;
  /** 未开始、后台进行中、完整完成或失败。 */
  status: 'not_started' | 'running' | 'completed' | 'failed';
  /** 最近一次完整扫描时间；刷新失败时保留。 */
  completedAt: string | null;
  /** 本次失败的可读原因，成功或进行中时为空。 */
  error: string | null;
}

export type TaskStatus = 'draft' | 'ready' | 'running' | 'paused' | 'waiting_confirmation' | 'completed' | 'failed' | 'cancelled';

/** 任务优先级只表达处理顺序；P0 不会隐式启动任务或 AI 会话。 */
export const taskPriorityOrder = ['p0', 'p1', 'p2', 'p3', 'p4'] as const;

export type TaskPriority = (typeof taskPriorityOrder)[number];

/** 备注原文的保存上限，以 UTF-16 代码单元计，给 JSON 请求中的转义和附件元数据留出空间。 */
export const taskNoteMaxLength = 128_000;

/** 接受原样存储的 Markdown 字符串，包括用于清除正文的空字符串。 */
export function isTaskNote(value: unknown): value is string {
  return typeof value === 'string' && value.length <= taskNoteMaxLength;
}

/** 一个任务可保存的附件引用总数。 */
export const taskAttachmentLimit = 24;

/** 任务附件只能归属到可接收资源的内容字段，标题不在此集合中。 */
export const taskAttachmentFieldOrder = ['description', 'defectCurrentState', 'defectExpectedOutcome', 'defectReproductionSteps', 'optimizationCurrentState', 'optimizationExpectedOutcome', 'tags', 'note'] as const;

export type TaskAttachmentField = (typeof taskAttachmentFieldOrder)[number];

export function isTaskAttachmentField(value: unknown): value is TaskAttachmentField {
  return typeof value === 'string' && taskAttachmentFieldOrder.includes(value as TaskAttachmentField);
}

/** 任务附件关联只保存可持久化元数据；预览内容与可恢复正文不进入任务记录。 */
export interface TaskAttachmentReference {
  path: string;
  name: string;
  kind: 'image' | 'file' | 'directory' | 'pasted_text';
  field: TaskAttachmentField;
  mimeType?: string;
  size?: number;
  characterCount?: number;
}

/** 对 API 输入做统一优先级校验，拒绝把任意字符串写入新任务。 */
export function isTaskPriority(value: unknown): value is TaskPriority {
  return typeof value === 'string' && taskPriorityOrder.includes(value as TaskPriority);
}

/** 任务类型只表达工作目标；不会改变任务状态、优先级或执行方式。 */
export const taskTypeOrder = ['task', 'requirement', 'defect', 'optimization'] as const;

export type TaskType = (typeof taskTypeOrder)[number];

/** 对 API、导入数据和数据库回填值做统一任务类型校验。 */
export function isTaskType(value: unknown): value is TaskType {
  return typeof value === 'string' && taskTypeOrder.includes(value as TaskType);
}

/** 通用任务使用中性的提交建议；具体分类沿用已有前缀。 */
const taskCommitPrefixByType: Record<TaskType, 'chore' | 'feat' | 'fix' | 'perf'> = {
  task: 'chore',
  requirement: 'feat',
  defect: 'fix',
  optimization: 'perf',
};

/** 根据任务类型生成可编辑的任务提交说明建议值，不用于代码交付合入提交。 */
export function buildTaskCommitMessageSuggestion(input: { taskType: TaskType; taskCode: string; taskTitle: string }): string {
  return `${taskCommitPrefixByType[input.taskType]}: ${input.taskCode.trim()} ${input.taskTitle.trim()}`;
}

/** 命名冲突工作区的实时续办信息，不以历史合入候选代替当前 Git 状态。 */
export interface TaskWorkspaceConflictRecovery {
  /** 本次合并现场的稳定身份，用于防止重复发送继续处理指令。 */
  recoveryKey: string;
  /** 继续处理和提交必须使用的原工作区。 */
  workspaceId: string;
  /** 已经保存在当前分支上的提交。 */
  headSha: string;
  /** 能确认时给出本次同步的分支；未知时不猜测。 */
  updatedBranch: string | null;
  /** 从当前 Git 索引读取的未解决文件。 */
  conflictFiles: string[];
  /** 与原冲突处理尝试绑定的会话，缺失时不另建会话。 */
  conversationId: string | null;
  /** 沿用原会话下一轮设置，不隐式切换执行方式。 */
  collaborationMode: 'default' | 'plan';
  /** 会话不可用于继续处理时的明确原因。 */
  unavailableReason: string | null;
}

/** 任务管理阶段与 Coding Agent 执行状态严格分离；状态标识由全局配置持有，不再限制为固定联合类型。 */
export type TaskManagementStatus = string;

/** 内置状态按任务管理阶段排列，待发布位于完成之前。 */
export const taskManagementStatusOrder = ['todo', 'in_development', 'in_testing', 'awaiting_acceptance', 'blocked', 'awaiting_release', 'completed', 'cancelled'] as const;

export interface TaskManagementStatusDefinition {
  id: TaskManagementStatus;
  /** null 表示继续使用 Zeus 随语言切换的默认文案；用户改名后保存真实输入。 */
  label: string | null;
  /** 用户选择的单一主色；各主题下的文字、边框和浅底由界面自动派生。 */
  color: string;
}

export interface TaskManagementStatusRoles {
  defaultStatusId: TaskManagementStatus;
  pushedStatusId: TaskManagementStatus;
  completedStatusId: TaskManagementStatus;
  cancelledStatusId: TaskManagementStatus;
}

export interface TaskManagementStatusConfig {
  statuses: TaskManagementStatusDefinition[];
  roles: TaskManagementStatusRoles;
}

/** 内置状态的主色，用于菜单色点和状态选中样式。 */
const defaultTaskManagementStatusColors: Record<(typeof taskManagementStatusOrder)[number], string> = {
  todo: '#6b7280',
  in_development: '#3b82f6',
  in_testing: '#8b5cf6',
  awaiting_acceptance: '#d97706',
  blocked: '#dc2626',
  awaiting_release: '#0891b2',
  completed: '#16a34a',
  cancelled: '#6b7280',
};

/** 内置状态的默认文案；空文案与这两种已保存的默认文案表达同一状态。 */
export const defaultTaskManagementStatusLabels: Record<'zh-CN' | 'en-US', Record<string, string>> = {
  'zh-CN': { todo: '待开始', in_development: '开发中', in_testing: '测试中', awaiting_acceptance: '待验收', blocked: '已阻塞', awaiting_release: '待发布', completed: '已完成', cancelled: '已取消' },
  'en-US': { todo: 'To do', in_development: 'In development', in_testing: 'In testing', awaiting_acceptance: 'Awaiting acceptance', blocked: 'Blocked', awaiting_release: 'Awaiting release', completed: 'Completed', cancelled: 'Cancelled' },
};

/** 优先使用内置待发布状态；旧配置可能使用同名的自定义状态。 */
export function findAwaitingReleaseTaskStatus(statuses: readonly TaskManagementStatusDefinition[]): TaskManagementStatusDefinition | undefined {
  return (
    statuses.find((status) => status.id === 'awaiting_release') ?? statuses.find(({ label }) => label === defaultTaskManagementStatusLabels['zh-CN'].awaiting_release || label === defaultTaskManagementStatusLabels['en-US'].awaiting_release)
  );
}

/** 新建状态在用户命名前使用系统提供的占位名。 */
export const newTaskManagementStatusLabels = { 'zh-CN': '新状态', 'en-US': 'New status' } as const;

/** 按界面语言显示系统默认名称，用户自定义名称直接显示。 */
export function formatTaskManagementStatusLabel(status: Pick<TaskManagementStatusDefinition, 'id' | 'label'>, language: 'zh-CN' | 'en-US'): string {
  /** 状态标识用于区分同名的内置状态和自定义状态。 */
  const { id } = status;
  /** 状态标签沿用设置中的首尾空白处理。 */
  const label = status.label?.trim();
  if (Object.hasOwn(defaultTaskManagementStatusLabels['en-US'], id) && (!label || label === defaultTaskManagementStatusLabels['zh-CN'][id] || label === defaultTaskManagementStatusLabels['en-US'][id])) {
    return defaultTaskManagementStatusLabels[language][id] ?? id;
  }
  if (id.startsWith('status_') && (label === newTaskManagementStatusLabels['zh-CN'] || label === newTaskManagementStatusLabels['en-US'])) {
    return newTaskManagementStatusLabels[language];
  }
  return label || id;
}

/** 仅相同标识和颜色可以等价，用户自定义文案与不同颜色仍保留独立含义。 */
export function taskManagementStatusDefinitionsEquivalent(left: TaskManagementStatusDefinition, right: TaskManagementStatusDefinition): boolean {
  if (left.id !== right.id || left.color !== right.color) return false;
  if (left.label === right.label) return true;
  /** 只识别内置状态的准确默认文案，不能按同名显示内容合并自定义状态。 */
  const defaults = [null, defaultTaskManagementStatusLabels['zh-CN'][left.id], defaultTaskManagementStatusLabels['en-US'][left.id]];
  return taskManagementStatusOrder.includes(left.id as (typeof taskManagementStatusOrder)[number]) && defaults.includes(left.label) && defaults.includes(right.label);
}

/** 全局状态初始值沿用默认行为，所有项目共用同一份可编辑定义。 */
export const defaultTaskManagementStatusConfig: TaskManagementStatusConfig = {
  statuses: taskManagementStatusOrder.map((id) => ({ id, label: null, color: defaultTaskManagementStatusColors[id] })),
  roles: {
    defaultStatusId: 'todo',
    pushedStatusId: 'in_development',
    completedStatusId: 'completed',
    cancelledStatusId: 'cancelled',
  },
};

const taskManagementStatusIdPattern = /^[a-z][a-z0-9_-]{0,63}$/u;
const taskManagementStatusColorPattern = /^#[0-9a-f]{6}$/iu;

/** 对 API、导入文件和数据库回填值做统一标识校验；合法项目状态不再依赖固定名称。 */
export function isTaskManagementStatus(value: unknown): value is TaskManagementStatus {
  return typeof value === 'string' && taskManagementStatusIdPattern.test(value);
}

/** 会话筛选按用户关注阶段归组，顺序同时用于界面、实时匹配和旧偏好转换。 */
export const sidebarConversationRunStatusGroups = [
  // 连接、重连与排队后的执行统一视为运行中。
  { value: 'running', statuses: ['connecting', 'reconnecting', 'running'] },
  // 回复与授权都需要用户处理。
  { value: 'waiting', statuses: ['waiting_user', 'waiting_approval'] },
  // 空闲中仅表示当前未推进，列表仍保留暂停、失败与只读的具体状态。
  { value: 'idle', statuses: ['paused', 'idle', 'failed', 'legacy_readonly'] },
] as const;

/** 接纳分组身份及旧细分状态；未知状态不参与筛选，避免损坏偏好误选空闲中。 */
export function sidebarConversationRunStatusGroup(status: string): (typeof sidebarConversationRunStatusGroups)[number]['value'] | undefined {
  return sidebarConversationRunStatusGroups.find((group) => group.value === status || (group.statuses as readonly string[]).includes(status))?.value;
}

/** 侧边栏漏斗偏好独立于项目任务页筛选，随本机设置保存。 */
export interface SidebarConversationFilters {
  /** status: 表示任务状态，run: 表示会话运行分组，project 表示无关联任务；未选择的维度不限。 */
  conversationStatusFilters: string[];
  /** 筛选生效时是否隐藏没有匹配会话的项目。 */
  hideEmptyFilteredProjects: boolean;
  /** 每个任务是否只展示当前排序中的最新会话。 */
  latestConversationOnly: boolean;
}

/** 启动、保存和导入共用校验；不因项目目录尚未加载而丢掉合法状态身份。 */
export function normalizeSidebarConversationFilters(value: unknown): SidebarConversationFilters {
  /** 只接纳已知字段，损坏值逐字段恢复默认显示。 */
  const saved = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    conversationStatusFilters: Array.isArray(saved.conversationStatusFilters)
      ? [
          ...new Set(
            saved.conversationStatusFilters.flatMap((filter): string[] => {
              if (typeof filter !== 'string') return [];
              if (filter === 'project' || (filter.startsWith('status:') && isTaskManagementStatus(filter.slice(7)))) return [filter];
              /** 旧细分值与新分组值统一转换后去重，不修改任务状态及其他显示偏好。 */
              const group = filter.startsWith('run:') ? sidebarConversationRunStatusGroup(filter.slice(4)) : undefined;
              return group ? [`run:${group}`] : [];
            }),
          ),
        ]
      : [],
    hideEmptyFilteredProjects: typeof saved.hideEmptyFilteredProjects === 'boolean' ? saved.hideEmptyFilteredProjects : true,
    latestConversationOnly: typeof saved.latestConversationOnly === 'boolean' ? saved.latestConversationOnly : false,
  };
}

/** 设置导入和服务端保存共用同一归一化规则，避免项目状态集合在不同入口发生漂移。 */
export function normalizeTaskManagementStatusConfig(value: unknown, fallback: TaskManagementStatusConfig = defaultTaskManagementStatusConfig): TaskManagementStatusConfig {
  const normalizedFallback = cloneTaskManagementStatusConfig(fallback);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return normalizedFallback;
  const input = value as Partial<TaskManagementStatusConfig>;
  if (!Array.isArray(input.statuses)) return normalizedFallback;
  const statuses: TaskManagementStatusDefinition[] = [];
  const seen = new Set<string>();
  for (const candidate of input.statuses) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    const definition = candidate as Partial<TaskManagementStatusDefinition>;
    if (!isTaskManagementStatus(definition.id) || seen.has(definition.id)) continue;
    const label = normalizeTaskManagementStatusLabel(definition.label, definition.id);
    const color = typeof definition.color === 'string' && taskManagementStatusColorPattern.test(definition.color) ? definition.color.toLowerCase() : '#6b7280';
    statuses.push({ id: definition.id, label, color });
    seen.add(definition.id);
    // 全局集合保留原有状态容量，并为待发布状态留出一项。
    if (statuses.length >= 3233) break;
  }
  if (statuses.length === 0) return normalizedFallback;
  const firstStatusId = statuses[0].id;
  const fallbackRoles = normalizedFallback.roles;
  const rolesInput = input.roles && typeof input.roles === 'object' && !Array.isArray(input.roles) ? (input.roles as Partial<TaskManagementStatusRoles>) : {};
  const resolveRole = (value: unknown, fallbackValue: string): TaskManagementStatus => {
    if (typeof value === 'string' && seen.has(value)) return value;
    if (seen.has(fallbackValue)) return fallbackValue;
    return firstStatusId;
  };
  return {
    statuses,
    roles: {
      defaultStatusId: resolveRole(rolesInput.defaultStatusId, fallbackRoles.defaultStatusId),
      pushedStatusId: resolveRole(rolesInput.pushedStatusId, fallbackRoles.pushedStatusId),
      completedStatusId: resolveRole(rolesInput.completedStatusId, fallbackRoles.completedStatusId),
      cancelledStatusId: resolveRole(rolesInput.cancelledStatusId, fallbackRoles.cancelledStatusId),
    },
  };
}

export function cloneTaskManagementStatusConfig(config: TaskManagementStatusConfig): TaskManagementStatusConfig {
  return {
    statuses: config.statuses.map((status) => ({ ...status })),
    roles: { ...config.roles },
  };
}

function normalizeTaskManagementStatusLabel(value: unknown, statusId: string): string | null {
  if (value === null || value === undefined) return taskManagementStatusOrder.includes(statusId as (typeof taskManagementStatusOrder)[number]) ? null : statusId;
  if (typeof value !== 'string') return statusId;
  const label = value.trim();
  if (!label || label.length > 48 || Array.from(label).some((character) => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127)) return statusId;
  return label;
}

/** 任务页状态筛选值；空字符串表示“全部”，“未完成”是派生筛选而不是任务管理状态。 */
export type TaskStatusFilter = '' | 'unfinished' | TaskManagementStatus;

/** 对本机项目筛选偏好做统一校验，拒绝把未知字符串写入 App Shell 设置。 */
export function isTaskStatusFilter(value: unknown): value is TaskStatusFilter {
  return value === '' || value === 'unfinished' || isTaskManagementStatus(value);
}

/** Zeus 事件命名统一使用 zeus.* 命名空间，便于落库、日志和 WebSocket 过滤。 */
export enum ZeusEventKind {
  ProjectCreated = 'zeus.project.created',
  ProjectUpdated = 'zeus.project.updated',
  TaskCreated = 'zeus.task.created',
  TaskUpdated = 'zeus.task.updated',
  RuntimeUpdated = 'zeus.runtime.updated',
  TerminalOutput = 'zeus.terminal.output',
  GitUpdated = 'zeus.git.updated',
  TelegramUpdated = 'zeus.telegram.updated',
  SecurityWarning = 'zeus.security.warning',
}

/** 任务页一级视图；列表内部的层级和平铺不属于一级视图。 */
export type TaskPageViewMode = 'list' | 'board';

export const taskBoardGroupProperties = ['managementStatus', 'priority', 'taskType', 'tags', 'parentTask', 'runStatus', 'branchStatus', 'source'] as const;
export type TaskBoardGroupProperty = (typeof taskBoardGroupProperties)[number];
export const taskBoardEmptyGroupId = '__zeus_none__';

export const taskBoardCardProperties = ['code', 'managementStatus', 'priority', 'taskType', 'runStatus', 'branchStatus', 'tags', 'parentTask', 'source', 'createdAt', 'updatedAt', 'deadline'] as const;
export type TaskBoardCardProperty = (typeof taskBoardCardProperties)[number];
export type TaskBoardCardSize = 'small' | 'medium' | 'large';
export type TaskBoardPreviewMode = 'none' | 'content' | 'first_image';
export type TaskBoardOpenMode = 'side_peek' | 'center_peek' | 'full_page';
export type TaskBoardGroupSort = 'manual' | 'ascending' | 'descending';
export type TaskBoardSortDirection = 'ascending' | 'descending';
export type TaskBoardFilterOperator = 'equals' | 'not_equals' | 'contains' | 'not_contains' | 'is_empty' | 'is_not_empty';
export type TaskBoardFilterConjunction = 'and' | 'or';
export type TaskBoardColorTone = 'neutral' | 'blue' | 'violet' | 'green' | 'amber' | 'orange' | 'red';
export type TaskBoardCalculationKind = 'count_all' | 'count_values' | 'count_unique' | 'count_empty' | 'count_not_empty' | 'percent_empty' | 'percent_not_empty' | 'earliest_date' | 'latest_date' | 'date_range';

export interface TaskBoardFilterRule {
  id: string;
  kind: 'rule';
  property: TaskBoardCardProperty;
  operator: TaskBoardFilterOperator;
  value?: string | string[] | null;
}

export interface TaskBoardFilterGroup {
  id: string;
  kind: 'group';
  conjunction: TaskBoardFilterConjunction;
  conditions: Array<TaskBoardFilterRule | TaskBoardFilterGroup>;
}

export interface TaskBoardSortRule {
  id: string;
  property: TaskBoardCardProperty;
  direction: TaskBoardSortDirection;
}

export interface TaskBoardCalculation {
  kind: TaskBoardCalculationKind;
  property?: TaskBoardCardProperty;
}

export interface TaskBoardConditionalColorRule {
  id: string;
  filter: TaskBoardFilterGroup;
  tone: TaskBoardColorTone;
}

export interface TaskBoardPreviewPosition {
  x: number;
  y: number;
}

export interface TaskBoardViewSettings {
  groupBy: TaskBoardGroupProperty;
  subgroupBy: TaskBoardGroupProperty | null;
  groupSort: TaskBoardGroupSort;
  groupOrder: string[];
  hiddenGroupIds: string[];
  collapsedGroupIds: string[];
  hiddenSubgroupIdsByGroup: Record<string, string[]>;
  collapsedSubgroupIdsByGroup: Record<string, string[]>;
  hideEmptyGroups: boolean;
  colorColumns: boolean;
  columnColors: Record<string, TaskBoardColorTone>;
  cardSize: TaskBoardCardSize;
  visibleProperties: TaskBoardCardProperty[];
  propertyOrder: TaskBoardCardProperty[];
  preview: TaskBoardPreviewMode;
  fitPreview: boolean;
  previewPositions: Record<string, TaskBoardPreviewPosition>;
  filters: TaskBoardFilterGroup | null;
  sorts: TaskBoardSortRule[];
  calculation: TaskBoardCalculation;
  conditionalColors: TaskBoardConditionalColorRule[];
  openMode: TaskBoardOpenMode;
}

export interface TaskBoardViewSnapshot {
  projectId: string;
  revision: number;
  settings: TaskBoardViewSettings;
  positions: TaskBoardPosition[];
  updatedAt: string | null;
}

export interface TaskBoardPosition {
  projectId: string;
  layoutKey: string;
  groupId: string;
  subgroupId: string;
  taskId: string;
  rank: number;
  updatedAt: string;
}

export interface TaskBoardLaneIdentity {
  groupId: string;
  subgroupId?: string | null;
}

export interface TaskBoardMoveRequest {
  taskId: string;
  source: TaskBoardLaneIdentity;
  target: TaskBoardLaneIdentity & { beforeTaskId?: string; afterTaskId?: string };
  expectedTaskUpdatedAt: string;
  expectedViewRevision: number;
  confirmWorktreeCleanup?: boolean;
}

export interface TaskBoardViewUpdateRequest {
  expectedRevision: number;
  settings: Partial<TaskBoardViewSettings>;
}

const taskBoardFilterOperators = new Set<TaskBoardFilterOperator>(['equals', 'not_equals', 'contains', 'not_contains', 'is_empty', 'is_not_empty']);
const taskBoardColorTones = new Set<TaskBoardColorTone>(['neutral', 'blue', 'violet', 'green', 'amber', 'orange', 'red']);
const taskBoardCalculationKinds = new Set<TaskBoardCalculationKind>(['count_all', 'count_values', 'count_unique', 'count_empty', 'count_not_empty', 'percent_empty', 'percent_not_empty', 'earliest_date', 'latest_date', 'date_range']);

export function isTaskBoardGroupProperty(value: unknown): value is TaskBoardGroupProperty {
  return typeof value === 'string' && taskBoardGroupProperties.includes(value as TaskBoardGroupProperty);
}

export function isTaskBoardCardProperty(value: unknown): value is TaskBoardCardProperty {
  return typeof value === 'string' && taskBoardCardProperties.includes(value as TaskBoardCardProperty);
}

export function taskBoardLayoutKey(settings: Pick<TaskBoardViewSettings, 'groupBy' | 'subgroupBy'>): string {
  return `${settings.groupBy}:${settings.subgroupBy ?? ''}`;
}

export function createDefaultTaskBoardViewSettings(): TaskBoardViewSettings {
  return {
    groupBy: 'managementStatus',
    subgroupBy: null,
    groupSort: 'manual',
    groupOrder: [],
    hiddenGroupIds: [],
    collapsedGroupIds: [],
    hiddenSubgroupIdsByGroup: {},
    collapsedSubgroupIdsByGroup: {},
    hideEmptyGroups: false,
    colorColumns: true,
    columnColors: {},
    cardSize: 'medium',
    visibleProperties: ['code', 'priority', 'taskType', 'runStatus', 'tags', 'deadline'],
    propertyOrder: [...taskBoardCardProperties],
    preview: 'none',
    fitPreview: true,
    previewPositions: {},
    filters: null,
    sorts: [],
    calculation: { kind: 'count_all' },
    conditionalColors: [],
    openMode: 'side_peek',
  };
}

function boardStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.filter((entry): entry is string => typeof entry === 'string' && entry.length <= 160)));
}

function normalizeTaskBoardFilter(value: unknown, depth = 1): TaskBoardFilterGroup | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 3) return null;
  const candidate = value as Partial<TaskBoardFilterGroup>;
  if (candidate.kind !== 'group' || (candidate.conjunction !== 'and' && candidate.conjunction !== 'or') || !Array.isArray(candidate.conditions)) return null;
  const conditions: Array<TaskBoardFilterRule | TaskBoardFilterGroup> = [];
  for (const condition of candidate.conditions.slice(0, 32)) {
    if (!condition || typeof condition !== 'object' || Array.isArray(condition)) continue;
    const entry = condition as Partial<TaskBoardFilterRule | TaskBoardFilterGroup>;
    if (entry.kind === 'group') {
      const group = normalizeTaskBoardFilter(entry, depth + 1);
      if (group) conditions.push(group);
      continue;
    }
    if (entry.kind !== 'rule' || !isTaskBoardCardProperty(entry.property) || !taskBoardFilterOperators.has(entry.operator as TaskBoardFilterOperator)) continue;
    conditions.push({
      id: typeof entry.id === 'string' && entry.id ? entry.id : `rule-${depth}-${conditions.length}`,
      kind: 'rule',
      property: entry.property,
      operator: entry.operator as TaskBoardFilterOperator,
      ...(entry.value === null || typeof entry.value === 'string' || (Array.isArray(entry.value) && entry.value.every((item) => typeof item === 'string')) ? { value: entry.value } : {}),
    });
  }
  return {
    id: typeof candidate.id === 'string' && candidate.id ? candidate.id : `group-${depth}`,
    kind: 'group',
    conjunction: candidate.conjunction,
    conditions,
  };
}

/** 对服务端持久化和 Renderer 草稿使用同一看板配置清洗规则。 */
export function normalizeTaskBoardViewSettings(value: unknown, fallback: TaskBoardViewSettings = createDefaultTaskBoardViewSettings()): TaskBoardViewSettings {
  const candidate = value && typeof value === 'object' && !Array.isArray(value) ? (value as Partial<TaskBoardViewSettings>) : {};
  const groupBy = isTaskBoardGroupProperty(candidate.groupBy) ? candidate.groupBy : fallback.groupBy;
  const subgroupBy = candidate.subgroupBy === null ? null : isTaskBoardGroupProperty(candidate.subgroupBy) && candidate.subgroupBy !== groupBy ? candidate.subgroupBy : fallback.subgroupBy === groupBy ? null : fallback.subgroupBy;
  const propertyOrder = boardStringArray(candidate.propertyOrder).filter(isTaskBoardCardProperty);
  const completePropertyOrder = [...propertyOrder, ...taskBoardCardProperties.filter((property) => !propertyOrder.includes(property))];
  const visibleProperties = boardStringArray(candidate.visibleProperties).filter(isTaskBoardCardProperty);
  const hiddenSubgroupIdsByGroup = Object.fromEntries(
    Object.entries(candidate.hiddenSubgroupIdsByGroup ?? {})
      .filter(([key]) => key.length <= 160)
      .map(([key, ids]) => [key, boardStringArray(ids)]),
  );
  const collapsedSubgroupIdsByGroup = Object.fromEntries(
    Object.entries(candidate.collapsedSubgroupIdsByGroup ?? {})
      .filter(([key]) => key.length <= 160)
      .map(([key, ids]) => [key, boardStringArray(ids)]),
  );
  const previewPositions = Object.fromEntries(
    Object.entries(candidate.previewPositions ?? {})
      .filter(([taskId, position]) => taskId.length <= 160 && position && Number.isFinite(position.x) && Number.isFinite(position.y))
      .map(([taskId, position]) => [taskId, { x: Math.min(100, Math.max(0, position.x)), y: Math.min(100, Math.max(0, position.y)) }]),
  );
  const columnColors = Object.fromEntries(Object.entries(candidate.columnColors ?? {}).filter(([groupId, tone]) => groupId.length <= 160 && taskBoardColorTones.has(tone)));
  const sorts = Array.isArray(candidate.sorts)
    ? candidate.sorts.filter((sort): sort is TaskBoardSortRule => Boolean(sort && typeof sort.id === 'string' && isTaskBoardCardProperty(sort.property) && (sort.direction === 'ascending' || sort.direction === 'descending'))).slice(0, 8)
    : fallback.sorts;
  const calculation =
    candidate.calculation && taskBoardCalculationKinds.has(candidate.calculation.kind)
      ? { kind: candidate.calculation.kind, ...(isTaskBoardCardProperty(candidate.calculation.property) ? { property: candidate.calculation.property } : {}) }
      : fallback.calculation;
  const conditionalColors = Array.isArray(candidate.conditionalColors)
    ? candidate.conditionalColors
        .flatMap((rule) => {
          const filter = normalizeTaskBoardFilter(rule?.filter);
          return rule && typeof rule.id === 'string' && filter && taskBoardColorTones.has(rule.tone) ? [{ id: rule.id, filter, tone: rule.tone }] : [];
        })
        .slice(0, 16)
    : fallback.conditionalColors;
  return {
    groupBy,
    subgroupBy,
    groupSort: candidate.groupSort === 'ascending' || candidate.groupSort === 'descending' || candidate.groupSort === 'manual' ? candidate.groupSort : fallback.groupSort,
    groupOrder: boardStringArray(candidate.groupOrder),
    hiddenGroupIds: boardStringArray(candidate.hiddenGroupIds),
    collapsedGroupIds: boardStringArray(candidate.collapsedGroupIds),
    hiddenSubgroupIdsByGroup,
    collapsedSubgroupIdsByGroup,
    hideEmptyGroups: typeof candidate.hideEmptyGroups === 'boolean' ? candidate.hideEmptyGroups : fallback.hideEmptyGroups,
    colorColumns: typeof candidate.colorColumns === 'boolean' ? candidate.colorColumns : fallback.colorColumns,
    columnColors,
    cardSize: candidate.cardSize === 'small' || candidate.cardSize === 'large' || candidate.cardSize === 'medium' ? candidate.cardSize : fallback.cardSize,
    visibleProperties: Array.isArray(candidate.visibleProperties) ? visibleProperties : [...fallback.visibleProperties],
    propertyOrder: completePropertyOrder,
    preview: candidate.preview === 'content' || candidate.preview === 'first_image' || candidate.preview === 'none' ? candidate.preview : fallback.preview,
    fitPreview: typeof candidate.fitPreview === 'boolean' ? candidate.fitPreview : fallback.fitPreview,
    previewPositions,
    filters: candidate.filters === null ? null : (normalizeTaskBoardFilter(candidate.filters) ?? fallback.filters),
    sorts,
    calculation,
    conditionalColors,
    openMode: candidate.openMode === 'center_peek' || candidate.openMode === 'full_page' || candidate.openMode === 'side_peek' ? candidate.openMode : fallback.openMode,
  };
}

export * from './browser.js';
export * from './browserTranslation.js';
export * from './commands.js';
export * from './conversationContext.js';
export * from './conversationResources.js';
export * from './conversationMarkdownReferences.js';
export * from './conversationMarkdown.js';
export * from './portableConversationContext.js';
export * from './projectSourceWorkspace.js';
export * from './requestUserInput.js';
export * from './assistantMessage.js';
export * from './conversationProcessPresentation.js';
export * from './conversationInformation.js';
export * from './sourceLanguage.js';
export * from './thirdPartyTask.js';

/** 禅道对象类型只从链接结构识别；Zeus 不会主动调用禅道接口。 */
export type ZentaoLinkKind = 'bug' | 'story' | 'task';

export type ZentaoLinkInfo = { kind: 'zentao'; zentaoKind: ZentaoLinkKind; objectId: string; url: string } | { kind: 'unsupported'; url: string } | { kind: 'invalid' };

/** 解析禅道详情页链接：支持 /bug-view-123.html 路径形式与 ?m=bug&f=view&bugID=123 旧版参数形式。 */
export function parseZentaoTaskUrl(rawUrl: string): ZentaoLinkInfo {
  const url = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: 'invalid' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { kind: 'unsupported', url };
  const pathname = decodeURIComponent(parsed.pathname);
  const pathMatch = pathname.match(/\/(bug|story|task)-view-(\d+)(?:\.html)?/iu);
  if (pathMatch) {
    const zentaoKind = pathMatch[1].toLowerCase() as ZentaoLinkKind;
    return { kind: 'zentao', zentaoKind, objectId: pathMatch[2], url };
  }
  const moduleName = parsed.searchParams.get('m')?.toLowerCase();
  if (moduleName === 'bug' || moduleName === 'story' || moduleName === 'task') {
    const objectId = parsed.searchParams.get(`${moduleName}ID`) ?? parsed.searchParams.get('id');
    if (objectId && /^\d+$/u.test(objectId)) {
      return { kind: 'zentao', zentaoKind: moduleName, objectId, url };
    }
  }
  return { kind: 'unsupported', url };
}

/** 粘贴文本恰好是一个禅道链接时返回该链接，否则返回 null；用于粘贴后自动解析。 */
export function extractZentaoTaskLink(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || /\s/u.test(trimmed)) return null;
  const link = parseZentaoTaskUrl(trimmed);
  return link.kind === 'zentao' ? trimmed : null;
}

/** 禅道对象映射到 Zeus 任务类型：缺陷归入缺陷，需求与任务归入需求。 */
export function zentaoTaskType(zentaoKind: ZentaoLinkKind): TaskType {
  return zentaoKind === 'bug' ? 'defect' : 'requirement';
}

export type ZentaoTaskExtract =
  | {
      kind: 'ok';
      zentaoKind: ZentaoLinkKind;
      objectId: string;
      taskType: TaskType;
      title: string;
      description: string;
      currentState: string;
      reproductionSteps: string;
      expectedOutcome: string;
      sourceUrl: string;
      attachments: TaskAttachmentReference[];
      attachmentFailedCount: number;
    }
  | { kind: 'login_required'; zentaoKind: ZentaoLinkKind; objectId: string; sourceUrl: string }
  | { kind: 'unsupported'; sourceUrl: string }
  | { kind: 'failed'; sourceUrl: string; reason: string; cause?: 'credential_missing' | 'auth_failed' | 'network' };

/** 禅道任务与缺陷导入范围只覆盖任务与缺陷；需求详情仍可通过链接导入。 */
export type ZentaoRemoteKind = Extract<ZentaoLinkKind, 'task' | 'bug'>;

export interface ZentaoRemoteProjectSummary {
  id: string;
  name: string;
  status?: string;
}

export interface ZentaoRemoteExecutionSummary {
  id: string;
  projectId: string;
  name: string;
  status?: string;
}

export interface ZentaoRemoteProductSummary {
  id: string;
  name: string;
  status?: string;
}

export interface ZentaoRemoteItemSummary {
  kind: ZentaoRemoteKind;
  objectId: string;
  title: string;
  status: string;
  priority: string;
  sourceUrl: string;
  projectId?: string;
  projectName?: string;
  executionId?: string;
  executionName?: string;
  productId?: string;
  productName?: string;
  updatedAt?: string;
}

export interface ZentaoRemoteItemDetail extends ZentaoRemoteItemSummary {
  description: string;
  currentState: string;
  reproductionSteps: string;
  expectedOutcome: string;
  estStarted?: string;
  deadline?: string;
  remoteType?: string;
  /** 禅道保存的最初预计工时，单位为小时；缺失时不伪造为零。 */
  estimate?: number;
  /** 禅道累计消耗工时，单位为小时。 */
  consumed?: number;
  /** 禅道当前预计剩余工时，单位为小时。 */
  left?: number;
}

export interface ZentaoRemoteListResult {
  items: ZentaoRemoteItemSummary[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
}

/** 写入远端前由界面明确选择目标空间，并在二次确认后提交。 */
export interface ZentaoTaskSyncRequest {
  taskId: string;
  expectedUpdatedAt: string;
  kind: ZentaoRemoteKind;
  projectId: string;
  executionId?: string;
  productId?: string;
  estStarted?: string;
  deadline?: string;
  remoteType?: string;
  /** 仅新建或未开始任务可填写，单位为小时。 */
  estimate?: number;
}

/** 一次由当前禅道账号登记的工时，不使用 AI 运行时长推算。 */
export interface ZentaoTaskEffortRequest {
  /** Zeus 本地任务编号，远端编号由服务端关联解析。 */
  taskId: string;
  /** 确认时的本地任务修订时间，防止提交到已改变的关联。 */
  expectedUpdatedAt: string;
  /** 工作所属的本地日历日期，格式为 YYYY-MM-DD。 */
  date: string;
  /** 本次消耗小时数，必须大于零。 */
  consumed: number;
  /** 用户重新评估的剩余小时数，允许为零。 */
  left: number;
  /** 本次工作的简体中文或用户原始说明。 */
  work: string;
}

/** 禅道返回的单条工时日志，记录身份由禅道维护。 */
export interface ZentaoTaskEffort {
  /** 禅道日志编号。 */
  id: string;
  /** 工作日期。 */
  date: string;
  /** 登记账号。 */
  account: string;
  /** 工作说明。 */
  work: string;
  /** 本次消耗小时数。 */
  consumed: number;
  /** 登记时预计剩余小时数。 */
  left: number;
}

/** 工时汇总与日志均来自禅道，不在 Zeus 建立独立账本。 */
export interface ZentaoTaskEffortsResult {
  /** 远端任务的当前状态和工时汇总。 */
  task: ZentaoRemoteItemDetail;
  /** 禅道任务日志。 */
  items: ZentaoTaskEffort[];
}

export interface ZentaoTaskSyncLink {
  instanceId: string;
  kind: ZentaoRemoteKind;
  objectId: string;
  sourceUrl: string;
  projectId?: string;
  executionId?: string;
  productId?: string;
  remoteTitle?: string;
  remoteUpdatedAt?: string;
  lastSyncedAt: string;
}

/** 任务来源上下文允许保留其他来源字段；这里只读取受控的禅道关联。 */
export function parseZentaoTaskSyncLink(value: unknown): ZentaoTaskSyncLink | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const instanceId = typeof candidate.instanceId === 'string' ? candidate.instanceId.trim() : '';
  const kind = candidate.kind === 'task' || candidate.kind === 'bug' ? candidate.kind : null;
  const objectId = typeof candidate.objectId === 'string' ? candidate.objectId.trim() : '';
  const sourceUrl = typeof candidate.sourceUrl === 'string' ? candidate.sourceUrl.trim() : '';
  const lastSyncedAt = typeof candidate.lastSyncedAt === 'string' ? candidate.lastSyncedAt.trim() : '';
  if (!instanceId || !kind || !/^\d+$/u.test(objectId) || !sourceUrl || !lastSyncedAt) return null;
  return {
    instanceId,
    kind,
    objectId,
    sourceUrl,
    projectId: stringOrUndefined(candidate.projectId),
    executionId: stringOrUndefined(candidate.executionId),
    productId: stringOrUndefined(candidate.productId),
    remoteTitle: stringOrUndefined(candidate.remoteTitle),
    remoteUpdatedAt: stringOrUndefined(candidate.remoteUpdatedAt),
    lastSyncedAt,
  };
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** 禅道实例元数据；host 保存 origin（协议+主机+端口），basePath 为子目录路径，根目录部署时为空字符串。 */
export interface ZentaoInstanceRecord {
  id: string;
  host: string;
  basePath: string;
  account: string;
  passwordConfigured: boolean;
  /** 当前进程验证得到的登录状态，不作为设置持久化，也不包含令牌。 */
  authenticationStatus?: 'authenticated' | 'unauthenticated' | 'unavailable';
  createdAt: string;
  updatedAt: string;
}

export interface SaveZentaoInstanceRequest {
  baseUrl: string;
  account: string;
  password?: string;
}

export type ZentaoInstanceVerifyCode = 'verified' | 'password_missing' | 'auth_failed' | 'api_unavailable' | 'network_failed' | 'bad_request';

export interface ZentaoInstanceVerifyResult {
  /** 保留检查失败的实际原因，旧检查结果和错误码继续兼容。 */
  cause?: UserFacingErrorCause;
  ok: boolean;
  code: ZentaoInstanceVerifyCode;
  checkedAt: string;
  message: string;
}

/** Keychain 记录名；与 local-server 写入时的账号命名保持一致。 */
export function zentaoSecretAccount(instanceId: string): string {
  return `zentao:${instanceId}`;
}

/** 将实例地址解析为 host(origin) 与 basePath；只接受 http/https 且不带查询参数与片段。 */
export function parseZentaoInstanceBaseUrl(rawBaseUrl: string): { host: string; basePath: string } | null {
  const trimmed = rawBaseUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const host = `${parsed.protocol}//${parsed.host}`;
  const basePath = parsed.pathname.replace(/\/+$/u, '');
  return { host, basePath };
}

/** 构造实例的禅道 REST 基址；根目录部署时为 /api.php/v1。 */
export function zentaoInstanceApiBase(instance: Pick<ZentaoInstanceRecord, 'host' | 'basePath'>): string {
  return `${instance.host}${instance.basePath}/api.php/v1`;
}

/** 数字员工仅使用随应用分发的预置头像，不接受任意路径或网址。 */
export const digitalEmployeeAvatarIds = ['loki', 'argus', 'eric', 'higgins', 'vidar'] as const;
/** 头像身份跨模板与项目员工保持一致。 */
export type DigitalEmployeeAvatarId = (typeof digitalEmployeeAvatarIds)[number];

export * from './conversationCapabilities.js';
export * from './faultReport.js';
export * from './commandDeliveryDiagnostic.js';
export * from './employeeWorkPlanning.js';
export * from './employeeIdentity.js';
export * from './automationActions.js';
export * from './digitalTeamWorkflow.js';
export * from './conversationWorkspace.js';
export { gitConflictPreservationInstructions } from './gitConflictGuidance.js';
export type { GitEnvironmentScope, GitEnvironmentWorkspace, GitEnvironmentSummary, GitEnvironmentStatus } from './gitEnvironmentSummary.js';

export * from './workflowPrimitives.js';
export * from './mobile.js';
export * from './conversationSearch.js';

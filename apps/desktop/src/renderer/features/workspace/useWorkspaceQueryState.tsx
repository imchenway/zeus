import type { AsyncQuestionNotification, FilePreviewSourceWorkspace, WorktreeCleanupConfirmation } from '@zeus/shared';
import { mergeTaskProjection } from '../tasks/taskQueryStore.js';
import { compareConversationWorkStartedDesc, cloneTaskManagementStatusConfig, defaultTaskManagementStatusConfig, matchesTaskDeadline, projectTerminalOutput, type TaskDeadlineFilter, temporaryWorkspaceId } from '@zeus/shared';
import type { ConversationSearchTarget } from '../../session/ConversationNavigation.js';
import type { DigitalTeamEntrySelection } from '../digital-teams/DigitalTeamWorkspace.js';
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { reuseConversationQueryValue } from '../conversations/conversationQueryReuse.js';
import type { GlobalAgentSettingsHandle } from '../../settings/GlobalAgentSettingsPane.js';
import { type AutomaticUpdateIndicatorState, loadAutomaticUpdateIndicatorFromMain } from '../../appShellBridge.js';
import { type ConversationTreeRuntimeState, conversationTreeRuntimeStateFromConversation, conversationTreeRuntimeStateFromSession, type ProjectConversationGroup } from '../../session/ProjectConversationTree.js';
import { createNativeConversationStartEnvelopeManager, createProjectConversationStartEnvelopeManager, preloadCodexConversationCapabilities, type SessionWorkspaceTask } from '../../session/SessionWorkspace.js';
import { conversationStartClientCommandTypes, forgetConversationStartCommandRequest } from '../conversations/conversationStartCommandClient.js';
import type {
  CodexConversationCapabilities,
  CodexTaskPushCapabilities,
  NativeConversationChoice,
  NativeConversationChoicesSnapshot,
  NativeSessionState,
  SessionConversationOwner,
  StartTaskModelPushRequest,
} from '../../session/sessionTypes.js';
import { buildPersistedSessionViewCache, initialSessionHotCache, refreshSessionHotState, rememberSessionHotState, type SessionHotCache } from '../../session/sessionHotCache.js';
import { useConversationPreload } from '../../session/useConversationPreload.js';
import { isLocalNetworkOffline } from '../../session/conversationSystemMessages.js';
import { type TaskModelPushForm, type TaskModelPushModalStatus } from '../../task/TaskModelPushModal.js';
import { projectTaskModelPushConversationChoices } from '../../task/TaskModelPushPendingWorkspace.js';
import { useConversationFeatureController } from '../conversations/useConversationFeatureController.js';
import { useGitFeatureController } from '../git/useGitFeatureController.js';
import { useProjectFeatureController } from '../projects/useProjectFeatureController.js';
import { useSettingsFeatureController } from '../settings/useSettingsFeatureController.js';
import { useTaskFeatureController } from '../tasks/useTaskFeatureController.js';
import { defaultTaskTableEnumSortOrders, filterVisibleTasks, normalizeTaskTableColumnPreferences, resolveTaskManagementStatus, taskAgentRunStatusFromConversation, taskAgentRunStatusFromSession } from '../../task/taskWorkspaceModel.js';
import { useApplicationErrorDialog } from '../../ui/ApplicationErrorDialog.js';
import type { StorageRecoveryFaultState } from '../../storageRecoveryError.js';
import { createSessionOperationId } from '../../sessionOperationIdentity.js';
import { type ProjectSourceWorkspaceHandle } from '../../code/ProjectSourceWorkspace.js';
import {
  type AiRuntimeAdapterDescriptor,
  type AiRuntimeAdapterStatus,
  type AiRuntimeLogEntry,
  type AiRuntimeSession,
  type CodexConfigImportPreview,
  type CodexConfigImportResult,
  type ConversationHistoryItem,
  createEmptyWorkspaceSnapshot,
  type GitDiffSummary,
  type GitOperationConfirmation,
  type ProjectConfig,
  type ProjectDatabaseSecretSnapshot,
  type ProjectRecord,
  type ReleaseStatusSnapshot,
  type ReleaseUpdateStatusSnapshot,
  type RuntimeOperationConfirmation,
  type RuntimeSettings,
  type RuntimeStatusSnapshot,
  type SecurityAuditLogEntry,
  type SecuritySecretsSnapshot,
  type TaskAgentRunStatus,
  type TaskBoardOpenMode,
  type TaskBoardViewSnapshot,
  type TaskEventRecord,
  type TaskManagementStatus,
  type TaskPageViewMode,
  type TaskRecord,
  type TaskStageRecord,
  type TaskStatusFilter,
  type TaskTableColumnPreferences,
  type TaskTemplateRecord,
  type TelegramNotificationSettings,
  type TelegramPollingLogEntry,
  type TelegramPollingStatus,
  type TelegramSecuritySettings,
  type WorkspaceSnapshot,
  type ZeusRealtimeConnectionState,
} from '../../apiClient.js';
import {
  errorToLocalUiMessage,
  formatGenericShellRisk,
  formatRuntimeConfirmationStatus,
  normalizeLocalUiError,
  normalizeProjectConfig,
  normalizeRuntimeSettings,
  type ProjectConfigFormState,
  toProjectConfigForm,
} from './WorkspaceChrome.js';
import { classifyGenericShellCommandRisk, isGenericShellCriticalConfirmationSatisfied, joinRuntimeLogEntries, runtimeLogMatches } from './workspaceFormatters.js';
import {
  beginNativeConversationChoiceTaskLoad,
  browserNativeConversationStartStorage,
  browserProjectSidebarWidthStorage,
  buildConfiguredTaskManagementStatusLabels,
  buildTaskCreateInitialForm,
  completeNativeConversationChoiceTaskLoad,
  type ConversationDrawer,
  createNativeConversationChoiceLoadCoordinator,
  createNativeProjectConversationChoiceLoadCoordinator,
  createSessionWorkspaceTask,
  type DataPortabilityStatusState,
  dedupeProjectRecordsByLocalPath,
  failNativeConversationChoiceTaskLoad,
  formatConfiguredTaskManagementStatus,
  formatDataPortabilityStatus,
  formatRuntimeLogCopyStatus,
  formatRuntimeLogExportStatus,
  getLanguageCopy,
  inferInitialMainNavTarget,
  inferInitialProjectSection,
  isTaskModelPushOriginCurrent,
  type LocalUiErrorSnapshot,
  type MainNavTarget,
  type NativeConversationChoiceTaskLoadState,
  normalizeRendererAppShellSettings,
  orderProjects,
  type ProjectCodeWorkspaceMode,
  type ProjectCreateFormState,
  type ProjectDetailPanel,
  type ProjectWorkspaceSection,
  readCurrentMainNavTarget,
  readProjectSidebarPreferredWidth,
  readSettingsCategoryFromHash,
  resolveConversationNavigationId,
  resolveNativeConversationSelectionPresentation,
  resolveSelectedNativeConversationForProject,
  resolveTaskManagementStatusConfig,
  resolveTaskStatusFilter,
  resolveTaskTableColumns,
  type RuntimeConfirmationStatusState,
  type RuntimeLogCopyStatusState,
  type RuntimeLogExportStatusState,
  type SessionDrawerTarget,
  type SettingsCategory,
  syncRecordFromSnapshot,
  type TaskBulkActionStatusState,
  type TaskConversationReopenState,
  type TaskCreateFormState,
  type TaskModelPushNavigationTarget,
  taskTableColumnPreferencesEqual,
  type TrackedTaskModelPushState,
} from './workspaceSupport.js';
import type { WorkspacePageProps } from './workspaceContracts.js';
import { loadWorkspaceSelection, shouldRetryWorkspaceSelection, writeWorkspaceNavigation } from './workspaceNavigation.js';

export function useWorkspaceQueryState(props: WorkspacePageProps) {
  /** 异步失败发生时使用最新界面语言，避免早期创建的回调固定中文。 */
  const errorLanguageRef = useRef<'zh-CN' | 'en-US'>(props.initialAppShellSettings?.appLanguage ?? 'zh-CN');
  const [localActiveNavTarget, setLocalActiveNavTarget] = useState<MainNavTarget>(() => inferInitialMainNavTarget(props));
  const activeNavTarget = props.shellNavigation?.activeNavTarget ?? localActiveNavTarget;
  const setActiveNavTarget = props.shellNavigation?.onNavigate ?? setLocalActiveNavTarget;
  const [activeProjectSection, setActiveProjectSection] = useState<ProjectWorkspaceSection>(() => inferInitialProjectSection(props));
  /** Git 侧栏独立于底层页面；旧链接仍打开同一个工作台。 */
  const [projectGitOpen, setProjectGitOpen] = useState(() => props.initialMainNavTarget === 'git-diff' || (typeof window !== 'undefined' && ['#project-git', '#project-code-git'].includes(window.location.hash)));
  /** 既有导航组件沿用模式参数，源码页面不再承载 Git 底栏。 */
  const projectCodeWorkspaceMode: ProjectCodeWorkspaceMode = projectGitOpen ? 'git' : 'source';
  /** 弹窗绑定准确项目，后台命令生命周期不依赖弹窗挂载。 */
  const [projectCommandsProjectId, setProjectCommandsProjectId] = useState<string | null>(null);
  const projectSourceWorkspaceRef = useRef<ProjectSourceWorkspaceHandle | null>(null);
  const [sourceWorkspaceDirty, setSourceWorkspaceDirty] = useState(false);
  /** 预览编辑使用原生源码页，工作树身份与业务项目分开保存。 */
  const [sourceWorkspaceTarget, setSourceWorkspaceTarget] = useState<FilePreviewSourceWorkspace | null>(null);
  /** 全局规则草稿复用工作区离开确认。 */
  const globalAgentSettingsRef = useRef<GlobalAgentSettingsHandle | null>(null);
  /** 同时用于设置切换和原生窗口关闭保护。 */
  const [globalAgentSettingsDirty, setGlobalAgentSettingsDirty] = useState(false);
  const workspaceScrollRef = useRef<HTMLElement | null>(null);
  const [dashboardSnapshot, setWorkspaceSnapshot] = useState<WorkspaceSnapshot>(() => props.snapshot ?? createEmptyWorkspaceSnapshot());
  /** 附属摘要分别保留加载与失败状态，不能把读取失败当成空数据。 */
  const [homeSectionStates, setHomeSectionStates] = useState<Record<'attention' | 'runtime', { state: 'unloaded' | 'loading' | 'ready' | 'error'; error?: unknown }>>({
    attention: { state: 'unloaded' },
    runtime: { state: 'unloaded' },
  });
  /** 显式重试只刷新附属摘要，不重读项目和完整任务。 */
  const [homeRefreshRevision, setHomeRefreshRevision] = useState(0);
  const { snapshot: projectQuery, replace: replaceProjectQuery, load: reloadProjects } = useProjectFeatureController({ client: props.nativeConversationClient?.projects ?? null, initialItems: dashboardSnapshot.projects });
  const {
    snapshot: taskQuery,
    replace: replaceTaskQuery,
    loadPage: loadTaskPage,
    mergeSummaries: mergeTaskSummaries,
  } = useTaskFeatureController({ client: props.nativeConversationClient?.tasks ?? null, initialItems: dashboardSnapshot.tasks });
  const snapshot = useMemo<WorkspaceSnapshot>(() => ({ ...dashboardSnapshot, projects: [...projectQuery.items], tasks: [...taskQuery.items] }), [dashboardSnapshot, projectQuery.items, taskQuery.items]);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const setSnapshot = useCallback(
    (updater: WorkspaceSnapshot | ((current: WorkspaceSnapshot) => WorkspaceSnapshot)): void => {
      const received = typeof updater === 'function' ? updater(snapshotRef.current) : updater;
      /** 命令响应只合并自己的记录，分页与其他项目不会被旧闭包覆盖。 */
      const current = snapshotRef.current;
      const next: WorkspaceSnapshot =
        received.kind === 'change'
          ? {
              ...current,
              projects: [...current.projects.filter((project) => !received.removedProjectIds?.includes(project.id) && !received.projects.some((item) => item.id === project.id)), ...received.projects],
              tasks: [...current.tasks.filter((task) => !received.removedTaskIds?.includes(task.id) && !received.removedProjectIds?.includes(task.projectId) && !received.tasks.some((item) => item.id === task.id)), ...received.tasks],
            }
          : received;
      snapshotRef.current = next;
      // 函数式局部更新和命令回执都不是新读取的完整统计，不能消耗首次活跃机会。
      replaceProjectQuery(next.projects, typeof updater !== 'function' && received.kind !== 'change');
      replaceTaskQuery(next.tasks);
      setWorkspaceSnapshot(next);
    },
    [replaceProjectQuery, replaceTaskQuery],
  );
  const initialGitDiffCopy = getLanguageCopy(props.initialAppShellSettings?.appLanguage ?? 'zh-CN').gitDiffWorkspace;
  const { snapshot: gitQuery, set: setGitQuery } = useGitFeatureController({
    client: props.nativeConversationClient?.git ?? null,
    initialDiff: props.initialGitDiff,
    initialConfirmation: props.initialGitConfirmation,
    patchNotExported: initialGitDiffCopy.patchNotExported,
    operationNotExecuted: initialGitDiffCopy.operationNotExecuted,
  });
  const gitDiff = gitQuery.diff;
  const gitHunkDecisions = gitQuery.hunkDecisions;
  const patchExportStatus = gitQuery.patchExportStatus;
  const setGitDiff = useCallback((updater: GitDiffSummary | undefined | ((current: GitDiffSummary | undefined) => GitDiffSummary | undefined)) => setGitQuery('diff', updater), [setGitQuery]);
  const setGitHunkDecisions = useCallback(
    (updater: Record<string, 'accepted' | 'rejected'> | ((current: Readonly<Record<string, 'accepted' | 'rejected'>>) => Readonly<Record<string, 'accepted' | 'rejected'>>)) => setGitQuery('hunkDecisions', updater),
    [setGitQuery],
  );
  const setPatchExportStatus = useCallback((updater: string | ((current: string) => string)) => setGitQuery('patchExportStatus', updater), [setGitQuery]);
  const [nativeLegacyConversationDetails, setNativeLegacyConversationDetails] = useState<Record<string, ConversationHistoryItem>>(() =>
    props.initialRestoredLegacyConversation ? { [props.initialRestoredLegacyConversation.sourceId]: props.initialRestoredLegacyConversation.detail } : {},
  );
  const [nativeLegacyMessageLoadState, setNativeLegacyMessageLoadState] = useState<'empty' | 'loading' | 'error'>('empty');
  const [nativeLegacyMessageError, setNativeLegacyMessageError] = useState<string | null>(null);
  const {
    snapshot: conversationQuery,
    updateTaskChoices: setNativeConversationChoicesByTask,
    updateProjectChoices: setNativeConversationChoicesByProject,
    setArchived: setArchivedConversations,
    setArchivedLoadState: setArchivedConversationLoadState,
    setRestoringConversationId: setRestoringArchivedConversationId,
    loadArchived: loadArchivedConversations,
  } = useConversationFeatureController({
    client: props.nativeConversationClient?.conversations ?? null,
    initialTaskChoices: props.initialNativeConversationChoices,
    initialProjectChoices: props.initialNativeProjectConversationChoices,
  });
  const nativeConversationChoicesByTask = conversationQuery.choicesByTask;
  const nativeConversationChoicesByProject = conversationQuery.choicesByProject;
  const nativeConversationChoicesByTaskRef = useRef(nativeConversationChoicesByTask);
  const nativeConversationChoicesByProjectRef = useRef(nativeConversationChoicesByProject);
  useEffect(() => {
    nativeConversationChoicesByTaskRef.current = nativeConversationChoicesByTask;
  }, [nativeConversationChoicesByTask]);
  useEffect(() => {
    nativeConversationChoicesByProjectRef.current = nativeConversationChoicesByProject;
  }, [nativeConversationChoicesByProject]);
  const [nativeConversationChoiceTaskStates, updateNativeConversationChoiceTaskStates] = useState<Record<string, NativeConversationChoiceTaskLoadState>>(() =>
    Object.fromEntries((props.initialNativeConversationChoices ?? []).map((snapshot) => [snapshot.taskId, completeNativeConversationChoiceTaskLoad(undefined)])),
  );
  const [nativeConversationChoiceProjectStates, updateNativeConversationChoiceProjectStates] = useState<Record<string, NativeConversationChoiceTaskLoadState>>(() =>
    Object.fromEntries((props.initialNativeProjectConversationChoices ?? []).map((snapshot) => [snapshot.projectId, completeNativeConversationChoiceTaskLoad(undefined)])),
  );
  /** 所有目录入口共用相等判断，后台完成回执不重复发布相同加载状态。 */
  const setNativeConversationChoiceTaskStates = useCallback((update: SetStateAction<Record<string, NativeConversationChoiceTaskLoadState>>) => {
    updateNativeConversationChoiceTaskStates((current) => reuseConversationQueryValue(current, typeof update === 'function' ? update(current) : update));
  }, []);
  /** 项目目录和任务目录保持相同的状态发布规则。 */
  const setNativeConversationChoiceProjectStates = useCallback((update: SetStateAction<Record<string, NativeConversationChoiceTaskLoadState>>) => {
    updateNativeConversationChoiceProjectStates((current) => reuseConversationQueryValue(current, typeof update === 'function' ? update(current) : update));
  }, []);
  const [selectedNativeConversationId, setSelectedNativeConversationId] = useState<string | null>(() => props.initialSelectedNativeConversationId ?? null);
  /** 已确认的会话可以来自恢复直读，暂时失败时由同一入口补齐。 */
  const [restoredConversation, setRestoredConversation] = useState(props.initialRestoredConversation);
  /** 只有当前窗口的初始地址可以通过后台读取恢复。 */
  const [workspaceRestoreFailure, setWorkspaceRestoreFailure] = useState(props.initialWorkspaceRestoreFailure);
  /** 会话接管前保留目标问题或搜索结果的身份。 */
  const [pendingConversationDestination, setPendingConversationDestination] = useState<AsyncQuestionNotification | ConversationSearchTarget | null>(null);
  const selectedNativeConversationIdRef = useRef<string | null>(props.initialSelectedNativeConversationId ?? null);
  const [selectedNativeConversationPresentation, setSelectedNativeConversationPresentation] = useState<'history' | 'interactive'>(() => (props.initialSelectedNativeConversationId ? 'history' : 'interactive'));
  /** 同一工作面的主栏和侧栏各自记录阅读事实，切换后不继承旧工作面的状态。 */
  const [latestConversationContentVisibility, setLatestConversationContentVisibility] = useState<{ ownerIdentity: string | null; turnsByIdentity: Record<string, string | null> }>({
    ownerIdentity: null,
    turnsByIdentity: {},
  });
  const [zeusWindowForeground, setZeusWindowForeground] = useState(false);
  const [focusedArchivedConversation, setFocusedArchivedConversation] = useState<NativeConversationChoice | null>(null);
  const [optimisticTerminalTaskStatuses, setOptimisticTerminalTaskStatuses] = useState<Record<string, TaskManagementStatus>>({});
  /** 按任务保留最后一次状态选择的请求身份，列表卸载和连续保存都不丢失加载反馈。 */
  const [pendingTaskStatuses, setPendingTaskStatuses] = useState<Record<string, { status: TaskManagementStatus }>>({});
  const [taskTerminalCleanupConfirmation, setTaskTerminalCleanupConfirmation] = useState<{
    statusLabel: string;
    /** 批量清理中需要变更状态的任务数；单任务操作不提供。 */
    taskCount?: number;
    /** 会话归档复用清理确认框，但不表示任务进入终态。 */
    archiveConversation?: boolean;
    /** 服务端 409 返回的受影响工作区、合入目录与活动运行事实。 */
    details?: WorktreeCleanupConfirmation;
    resolve: (confirmed: boolean) => void;
  } | null>(null);
  const archivedConversations = conversationQuery.archived;
  const archivedConversationLoadState = conversationQuery.archivedLoadState;
  const archivedConversationError = conversationQuery.errorCause ?? conversationQuery.error;
  const restoringArchivedConversationId = conversationQuery.restoringConversationId;
  const archivedConversationRefreshPromiseRef = useRef<Promise<void> | null>(null);
  const [newConversationFocusRequest, setNewConversationFocusRequest] = useState(0);
  const [nativeConversationRuntimeStates, setNativeConversationRuntimeStates] = useState<Record<string, ConversationTreeRuntimeState>>({});
  const [nativeConversationTaskRunStatuses, setNativeConversationTaskRunStatuses] = useState<Record<string, TaskAgentRunStatus>>({});
  const [nativeConversationStatusSyncState, setNativeConversationStatusSyncState] = useState<ZeusRealtimeConnectionState | 'syncing' | 'stale'>(() => (props.onSubscribeRealtimeEvents ? 'connecting' : 'connected'));
  const [initialNativeConversationHotCache] = useState<SessionHotCache>(initialSessionHotCache);
  const nativeConversationHotCacheRef = useRef<SessionHotCache>(initialNativeConversationHotCache);
  /** 仅保留最近一次持久接纳的首发显示，完整快照到达后释放。 */
  const [nativeConversationStartState, setNativeConversationStartState] = useState<NativeSessionState | null>(null);
  const sessionViewCachePersistTimerRef = useRef<number | null>(null);
  const [projectSidebarViewportWidth, setProjectSidebarViewportWidth] = useState(() => (typeof window === 'undefined' ? 1440 : window.innerWidth));
  const [projectSidebarPreferredWidth, setProjectSidebarPreferredWidth] = useState(() => readProjectSidebarPreferredWidth(browserProjectSidebarWidthStorage()));
  const [projectSidebarResizing, setProjectSidebarResizing] = useState(false);
  const projectSidebarCommittedWidthRef = useRef(projectSidebarPreferredWidth);
  const projectSidebarDragCleanupRef = useRef<(() => void) | null>(null);
  const nativeConversationChoiceLoadCoordinator = useRef(createNativeConversationChoiceLoadCoordinator()).current;
  const nativeProjectConversationChoiceLoadCoordinator = useRef(createNativeProjectConversationChoiceLoadCoordinator()).current;
  const nativeConversationStartEnvelopeManager = useMemo(
    () =>
      createNativeConversationStartEnvelopeManager({
        storage: browserNativeConversationStartStorage(),
        createId: createSessionOperationId,
        releaseRequest: (task, request) =>
          forgetConversationStartCommandRequest({
            commandType: conversationStartClientCommandTypes.taskConversationCreate,
            scopeKind: 'task',
            scopeId: task.id,
            reconnectIdentity: request.idempotencyKey,
          }),
      }),
    [],
  );
  const recoveringNativeConversationStartsRef = useRef<Set<string>>(new Set());
  const recoveringConflictAiStartsRef = useRef<Set<string>>(new Set());
  const taskCreationIdentityRef = useRef<{ signature: string; idempotencyKey: string } | null>(null);
  const templateTaskIdentityRef = useRef<Map<string, string>>(new Map());
  const runtimeTaskIdentityRef = useRef<Map<string, string>>(new Map());
  const projectConversationStartEnvelopeManager = useMemo(
    () =>
      createProjectConversationStartEnvelopeManager({
        storage: browserNativeConversationStartStorage(),
        createId: createSessionOperationId,
        releaseRequest: (projectId, request) =>
          forgetConversationStartCommandRequest({
            commandType: conversationStartClientCommandTypes.projectConversationCreate,
            scopeKind: 'project',
            scopeId: projectId,
            reconnectIdentity: request.idempotencyKey,
          }),
      }),
    [],
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const updateProjectSidebarViewportWidth = () => setProjectSidebarViewportWidth(window.innerWidth);
    window.addEventListener('resize', updateProjectSidebarViewportWidth);
    return () => window.removeEventListener('resize', updateProjectSidebarViewportWidth);
  }, []);
  useEffect(() => () => projectSidebarDragCleanupRef.current?.(), []);
  const [taskEvents, setTaskEvents] = useState<TaskEventRecord[]>(() => props.initialTaskEvents ?? []);
  const [taskTemplates, setTaskTemplates] = useState<TaskTemplateRecord[]>(() => props.initialTaskTemplates ?? []);
  const [archivedProjects, setArchivedProjects] = useState<ProjectRecord[]>(() => props.initialArchivedProjects ?? []);
  /** 重载必须先核对原编辑入口的项目与任务，不能把默认任务当作草稿归属。 */
  const draftNavigation = props.initialWorkspaceNavigation?.draft;
  const draftProjectId = props.initialWorkspaceNavigation?.projectId;
  const [conversationDraftOpen, setConversationDraftOpen] = useState(
    () =>
      !props.initialWorkspaceRestoreFailure &&
      Boolean(
        draftNavigation &&
        props.snapshot?.projects.some((project) => project.id === draftProjectId) &&
        (!draftNavigation.taskId || props.snapshot.tasks.some((task) => task.projectId === draftProjectId && task.id === draftNavigation.taskId)),
      ),
  );
  /** 重载时仍使用当前窗口的项目，已移除项目退回现有默认项目。 */
  const [projectDetail, setProjectDetail] = useState<ProjectRecord | undefined>(() => props.snapshot?.projects.find((project) => project.id === props.initialWorkspaceNavigation?.projectId) ?? props.snapshot?.projects[0]);
  const [taskDetail, updateTaskDetail] = useState<TaskRecord | undefined>(() =>
    draftNavigation
      ? props.snapshot?.tasks.find((task) => task.projectId === draftProjectId && task.id === draftNavigation.taskId)
      : (props.snapshot?.tasks.find((task) => task.id === props.initialRestoredConversation?.taskId) ?? props.snapshot?.tasks[0]),
  );
  /** 详情、实时事件与写回执统一比较修订，旧读取不能覆盖同一任务的新内容。 */
  const setTaskDetail = useCallback((value: SetStateAction<TaskRecord | undefined>): void => {
    updateTaskDetail((current) => {
      const next = typeof value === 'function' ? value(current) : value;
      return next && current?.id === next.id ? mergeTaskProjection(current, next) : next;
    });
  }, []);
  const [taskDetailPaneTaskId, setTaskDetailPaneTaskId] = useState<string | undefined>();
  /** 详情与事件的异步回执使用同一个即时导航身份。 */
  const taskDetailPaneTaskIdRef = useRef(taskDetailPaneTaskId);
  taskDetailPaneTaskIdRef.current = taskDetailPaneTaskId;
  const [taskDetailPresentation, setTaskDetailPresentation] = useState<TaskBoardOpenMode>('side_peek');
  const [taskBoardSnapshots, setTaskBoardSnapshots] = useState<Record<string, TaskBoardViewSnapshot>>({});
  const [taskBoardLoadState, setTaskBoardLoadState] = useState<Record<string, { loading: boolean; error: string | null }>>({});
  const loadTaskBoard = useCallback(
    async (projectId: string): Promise<TaskBoardViewSnapshot | null> => {
      const client = props.nativeConversationClient;
      if (!client) return null;
      setTaskBoardLoadState((current) => ({ ...current, [projectId]: { loading: true, error: null } }));
      try {
        const board = await client.loadTaskBoard(projectId);
        setTaskBoardSnapshots((current) => ({ ...current, [projectId]: board }));
        setTaskBoardLoadState((current) => ({ ...current, [projectId]: { loading: false, error: null } }));
        return board;
      } catch (error) {
        const message = errorToLocalUiMessage(error, errorLanguageRef.current);
        setTaskBoardLoadState((current) => ({ ...current, [projectId]: { loading: false, error: message } }));
        return null;
      }
    },
    [props.nativeConversationClient],
  );
  const [projectCreateDialogOpen, setProjectCreateDialogOpen] = useState(false);
  const [projectCreateForm, setProjectCreateForm] = useState<ProjectCreateFormState>({ name: '', localPath: '' });
  const [projectCreateError, setProjectCreateError] = useState<string | undefined>();
  const [projectDirectoryChoosing, setProjectDirectoryChoosing] = useState(false);
  const projectCreateReturnFocusRef = useRef<HTMLElement | null>(null);
  const [taskSearchQuery, setTaskSearchQuery] = useState('');
  const [taskTagFilter, setTaskTagFilter] = useState('');
  /** 时间快捷筛选只作用于当前项目。 */
  const [taskDeadlineFilter, setTaskDeadlineFilter] = useState<TaskDeadlineFilter>('all');
  /** 时钟用于到期文字及时间筛选；一次刷新使用同一时刻。 */
  const [taskDeadlineNow, setTaskDeadlineNow] = useState(Date.now);
  const trackTaskDeadlines = activeProjectSection === 'tasks' || taskDeadlineFilter !== 'all';
  useEffect(() => {
    if (!trackTaskDeadlines) return;
    /** 仅在任务视图或启用截止筛选时按分钟推进，切入视图、聚焦或恢复可见时立即同步当前时刻。 */
    const refresh = () => setTaskDeadlineNow(Date.now());
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [trackTaskDeadlines]);
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [taskBulkActionStatus, setTaskBulkActionStatus] = useState<TaskBulkActionStatusState>({ kind: 'idle' });
  const [projectEditForm, setProjectEditForm] = useState(() => ({
    name: props.snapshot?.projects[0]?.name ?? '',
    localPath: props.snapshot?.projects[0]?.localPath ?? '',
    description: props.snapshot?.projects[0]?.description ?? '',
    note: props.snapshot?.projects[0]?.note ?? '',
  }));
  const initialProjectConfig = normalizeProjectConfig(props.initialProjectConfig, props.snapshot?.projects[0]?.id);
  const [projectConfig, setProjectConfig] = useState<ProjectConfig | undefined>(() => initialProjectConfig);
  const [projectConfigForm, setProjectConfigForm] = useState<ProjectConfigFormState>(() => toProjectConfigForm(initialProjectConfig));
  const [projectSharedWritablePaths, setProjectSharedWritablePaths] = useState('');
  const [projectWorkspaceConfigStatus, setProjectWorkspaceConfigStatus] = useState<'idle' | 'loading' | 'saving' | 'error'>('idle');
  const [projectWorkspaceConfigError, setProjectWorkspaceConfigError] = useState<string | null>(null);
  const [projectDatabaseSecret] = useState<ProjectDatabaseSecretSnapshot | undefined>(() => props.initialProjectDatabaseSecret);
  const [pendingProjectDeleteId, setPendingProjectDeleteId] = useState<string | undefined>();

  function patchProjectEditForm(patch: Partial<typeof projectEditForm>): void {
    setProjectEditForm((current) => ({ ...current, ...patch }));
  }

  function patchProjectConfigForm(patch: Partial<ProjectConfigFormState>): void {
    setProjectConfigForm((current) => ({ ...current, ...patch }));
  }

  useEffect(() => {
    /** 汇总响应也遵循任务修订顺序，后台查询不能回退刚保存的详情。 */
    const incoming = props.snapshot;
    if (!incoming) return;
    // 同步 Electron hydration 后传入的真实 snapshot，避免首屏 connecting 空状态锁死后续真实项目与任务。
    setSnapshot((current) => {
      if (current === incoming) return current;
      const knownTasks = new Map(current.tasks.map((task) => [task.id, task]));
      return { ...incoming, tasks: incoming.tasks.map((task) => mergeTaskProjection(knownTasks.get(task.id), task)) };
    });
    /** 无项目工作的技术归属可能不进入公开目录，保留已经明确加载的身份。 */
    const nextProject = projectDetail?.id === temporaryWorkspaceId ? (incoming.projects.find((item) => item.id === projectDetail.id) ?? projectDetail) : syncRecordFromSnapshot(projectDetail, incoming.projects);
    /** 正在查看的临时工作成果不能被下一次目录水合替换为其他任务。 */
    const nextTask = taskDetail?.projectId === temporaryWorkspaceId && taskDetail.id === taskDetailPaneTaskId ? (incoming.tasks.find((item) => item.id === taskDetail.id) ?? taskDetail) : syncRecordFromSnapshot(taskDetail, incoming.tasks);
    setProjectDetail(nextProject);
    setTaskDetail((current) => (current?.id === nextTask?.id && nextTask ? mergeTaskProjection(current, nextTask) : nextTask));
    setProjectEditForm({
      name: nextProject?.name ?? '',
      localPath: nextProject?.localPath ?? '',
      description: nextProject?.description ?? '',
      note: nextProject?.note ?? '',
    });
  }, [props.snapshot]);
  const gitConfirmation = gitQuery.confirmation;
  const gitOperationStatus = gitQuery.operationStatus;
  const gitCommitMessage = gitQuery.commitMessage;
  const gitBranchName = gitQuery.branchName;
  const gitSwitchBranchName = gitQuery.switchBranchName;
  const gitBaseRef = gitQuery.baseRef;
  const gitStashRef = gitQuery.stashRef;
  const gitRemote = gitQuery.remote;
  const gitTargetRef = gitQuery.targetRef;
  const gitRollbackRef = gitQuery.rollbackRef;
  const setGitConfirmation = useCallback((updater: GitOperationConfirmation | undefined | ((current: GitOperationConfirmation | undefined) => GitOperationConfirmation | undefined)) => setGitQuery('confirmation', updater), [setGitQuery]);
  const setGitOperationStatus = useCallback((updater: string | ((current: string) => string)) => setGitQuery('operationStatus', updater), [setGitQuery]);
  const setGitCommitMessage = useCallback((updater: string | ((current: string) => string)) => setGitQuery('commitMessage', updater), [setGitQuery]);
  const setGitBranchName = useCallback((updater: string | ((current: string) => string)) => setGitQuery('branchName', updater), [setGitQuery]);
  const setGitSwitchBranchName = useCallback((updater: string | ((current: string) => string)) => setGitQuery('switchBranchName', updater), [setGitQuery]);
  const setGitBaseRef = useCallback((updater: string | ((current: string) => string)) => setGitQuery('baseRef', updater), [setGitQuery]);
  const setGitStashRef = useCallback((updater: string | ((current: string) => string)) => setGitQuery('stashRef', updater), [setGitQuery]);
  const setGitRemote = useCallback((updater: string | ((current: string) => string)) => setGitQuery('remote', updater), [setGitQuery]);
  const setGitTargetRef = useCallback((updater: string | ((current: string) => string)) => setGitQuery('targetRef', updater), [setGitQuery]);
  const setGitRollbackRef = useCallback((updater: string | ((current: string) => string)) => setGitQuery('rollbackRef', updater), [setGitQuery]);
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatusSnapshot | undefined>(props.initialRuntimeStatus);
  const [runtimeAdapters, setRuntimeAdapters] = useState<AiRuntimeAdapterDescriptor[]>(() => props.initialRuntimeAdapters ?? []);
  const [runtimeSettings, setRuntimeSettings] = useState<RuntimeSettings>(() => normalizeRuntimeSettings(props.initialRuntimeSettings));
  const [codexConfigImportPreview, setCodexConfigImportPreview] = useState<CodexConfigImportPreview | null>(null);
  const [codexConfigImportResult, setCodexConfigImportResult] = useState<CodexConfigImportResult | null>(null);
  const [codexConfigImportLoading, setCodexConfigImportLoading] = useState(false);
  const [codexConfigImportError, setCodexConfigImportError] = useState<string | null>(null);
  const initialAppShellSettings = normalizeRendererAppShellSettings(
    props.initialAppShellSettings ?? {
      appLanguage: 'zh-CN',
      appearance: 'system',
      mainLayout: 'upstream',
      taskBranchPrefix: 'zeus',
      webviewDebugEnabled: false,
      developerModeEnabled: false,
      multiWindowEnabled: true,
      backgroundModeEnabled: true,
      desktopNotificationsEnabled: true,
      openAtLoginEnabled: false,
      autoUpdateChannel: 'manual',
      defaultProjectId: null,
      pinnedProjectIds: [],
      collapsedProjectIds: [],
      defaultModel: null,
      defaultTaskTemplateId: null,
      taskTableColumns: normalizeTaskTableColumnPreferences(),
      taskTableEnumSortOrders: defaultTaskTableEnumSortOrders,
      taskManagementStatusTemplate: cloneTaskManagementStatusConfig(defaultTaskManagementStatusConfig),
      taskStatusFilter: 'unfinished',
      taskViewMode: 'hierarchy',
      taskPageView: 'list',
      taskExpandedIdsByProject: {},
      codeWorkspaceByProject: {},
      localLogDirectory: 'Zeus/logs',
      localConfigPath: 'Zeus/zeus.config.json',
      dataPortability: {
        importSupported: true,
        exportSupported: true,
        redactsSecrets: true,
      },
    },
  );
  const { snapshot: settingsQuery, update: setAppShellSettings } = useSettingsFeatureController({ client: props.nativeConversationClient?.settings ?? null, initialValue: initialAppShellSettings });
  const appShellSettings = settingsQuery.value;
  const appShellSettingsRef = useRef(appShellSettings);
  const codeWorkspacePreferenceTimerRef = useRef<number | null>(null);
  appShellSettingsRef.current = appShellSettings;
  useEffect(
    () => () => {
      if (codeWorkspacePreferenceTimerRef.current !== null) window.clearTimeout(codeWorkspacePreferenceTimerRef.current);
    },
    [],
  );
  const [taskManagementStatusReplacements, setTaskManagementStatusReplacements] = useState<Record<string, Record<string, string>>>({});
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.zeusTheme = appShellSettings.appearance;
    return () => {
      if (root.dataset.zeusTheme === appShellSettings.appearance) {
        delete root.dataset.zeusTheme;
      }
    };
  }, [appShellSettings.appearance]);
  errorLanguageRef.current = appShellSettings.appLanguage;
  const uiCopy = getLanguageCopy(appShellSettings.appLanguage);
  const taskWorkspaceCopy = uiCopy.taskWorkspace;
  const sessionWorkspaceCopy = uiCopy.sessionWorkspace;
  const secondaryDrawerCopy = sessionWorkspaceCopy.secondaryDrawer;
  const codeWorkspaceCopy = uiCopy.codeWorkspace;
  const projectEditCopy = codeWorkspaceCopy.projectEdit;
  const projectConfigCopy = codeWorkspaceCopy.projectConfig;
  const settingsWorkspaceCopy = uiCopy.settingsWorkspace;
  const gitDiffCopy = uiCopy.gitDiffWorkspace;
  const selectSearchPlaceholder = appShellSettings.appLanguage === 'zh-CN' ? '搜索选项' : 'Search options';
  const selectNoResults = appShellSettings.appLanguage === 'zh-CN' ? '没有匹配选项' : 'No matching options';
  /** 任务入口上下文供团队页面和新建任务成功后的导航共用。 */
  const [digitalTeamTask, setDigitalTeamTask] = useState<TaskRecord | undefined>();
  /** 团队页面首次打开时选择的模板或运行。 */
  const [digitalTeamEntrySelection, setDigitalTeamEntrySelection] = useState<DigitalTeamEntrySelection | undefined>();
  /** 仅本次新建任务携带的团队，取消或完成后清空。 */
  const [taskCreateTeamId, setTaskCreateTeamId] = useState<string | null>(null);
  const [taskCreateModalOpen, setTaskCreateModalOpen] = useState(false);
  const [taskDeleteDialogTaskId, setTaskDeleteDialogTaskId] = useState<string | null>(null);
  const [taskCreateForm, setTaskCreateForm] = useState<TaskCreateFormState>(() => buildTaskCreateInitialForm(appShellSettings.appLanguage));
  const [taskCreateError, setTaskCreateError] = useState('');
  const [taskModelPushTaskId, setTaskModelPushTaskId] = useState<string | null>(null);
  /** 入口检查与接入期间不展示确认页，失败保留在任务操作旁。 */
  const [taskModelPushEntry, setTaskModelPushEntry] = useState<'checking' | 'choose' | 'custom' | 'confirmation' | 'error'>('confirmation');
  /** 同步阻止入口重复打开，失败时允许按原阶段和工作面身份重查。 */
  const taskModelPushEntryRef = useRef<{
    taskId: string;
    stage?: TaskStageRecord;
    origin: TaskModelPushNavigationTarget;
    pending: boolean;
    /** 重新确认只接续用户打开的那次失败推送。 */
    recoveryRequestId?: string;
  } | null>(null);
  const [taskModelPushCapabilities, setTaskModelPushCapabilities] = useState<CodexTaskPushCapabilities | null>(null);
  const [taskModelPushRuntimeCapabilities, setTaskModelPushRuntimeCapabilities] = useState<CodexConversationCapabilities | null>(null);
  const [taskModelPushForm, setTaskModelPushForm] = useState<TaskModelPushForm>({
    model: '',
    effort: '',
    serviceTier: { type: 'standard' },
    serviceTierDowngraded: false,
    workMode: 'default',
    permissionMode: 'read-only',
    skillId: '',
    workspaceMode: 'direct',
    taskBranchMode: 'create',
    environmentId: '',
    directConcurrencyConfirmed: false,
    repositorySelections: {},
    currentConversationIds: [],
    parentContextSelections: {},
    relatedContextSelections: {},
    supplementalInfo: '',
    supplementalAttachments: [],
  });
  const [taskModelPushStatus, setTaskModelPushStatus] = useState<TaskModelPushModalStatus>('loading');
  const [taskModelPushRefreshingRepositoryId, setTaskModelPushRefreshingRepositoryId] = useState<string | null>(null);
  const [taskModelPushError, setTaskModelPushError] = useState<string | null>(null);
  const [taskModelPushPendingByTask, setTaskModelPushPendingByTask] = useState<Record<string, TrackedTaskModelPushState>>({});
  const taskModelPushPendingByTaskRef = useRef<Record<string, TrackedTaskModelPushState>>({});
  const [taskModelPushAnnouncement, setTaskModelPushAnnouncement] = useState('');
  const [taskGitReviewState, setTaskGitReviewState] = useState<{
    taskId: string;
    workspaceId?: string | null;
    mode: 'commit' | 'commit-only' | 'push-only' | 'delivery';
  } | null>(null);
  const [taskGitMergeTaskId, setTaskGitMergeTaskId] = useState<string | null>(null);
  const [taskGitDeliveryRevision, setTaskGitDeliveryRevision] = useState(0);
  const taskGitDeliveryChangedRef = useRef<(taskId: string) => void>(() => undefined);
  const taskGitDeliveryConversationRef = useRef<(input: { taskId: string; conversationId: string }) => void>(() => undefined);
  const conversationNotificationRef = useRef<(input: { projectId: string; conversationId: string }) => void>(() => undefined);
  const taskModelPushCapabilityRequestRef = useRef(0);
  const taskModelPushEnvelopeRef = useRef(new Map<string, { fingerprint: string; request: StartTaskModelPushRequest }>());
  const taskModelPushDispatchingTaskIdsRef = useRef(new Set<string>());
  const taskModelPushDeferredDispatchingTaskIdsRef = useRef(new Set<string>());
  const taskCreateTitleInputRef = useRef<HTMLInputElement | null>(null);
  const taskCreateReturnFocusRef = useRef<HTMLElement | null>(null);
  const [dataPortabilityStatus, setDataPortabilityStatus] = useState<DataPortabilityStatusState>({ kind: 'idle' });
  const dataPortabilityStatusCopy = formatDataPortabilityStatus(dataPortabilityStatus, settingsWorkspaceCopy.data);
  const [runtimeAdapterChecks, setRuntimeAdapterChecks] = useState<Record<string, AiRuntimeAdapterStatus>>(() => props.initialRuntimeAdapterChecks ?? {});
  const [runtimeConfirmation, setRuntimeConfirmation] = useState<RuntimeOperationConfirmation | undefined>(() => props.initialRuntimeConfirmation);
  const [runtimeConfirmationCommand, setRuntimeConfirmationCommand] = useState(() => props.initialRuntimeConfirmation?.session.args.slice(1).join(' ') ?? '');
  const [runtimeGenericShellCommand, setRuntimeGenericShellCommand] = useState(props.initialRuntimeGenericShellCommand ?? '');
  const [runtimeGenericShellCriticalConfirmation, setRuntimeGenericShellCriticalConfirmation] = useState('');
  const genericShellRisk = classifyGenericShellCommandRisk(runtimeGenericShellCommand);
  const localizedGenericShellRisk = formatGenericShellRisk(genericShellRisk, sessionWorkspaceCopy.runtimeDrawer);
  const genericShellCriticalConfirmed = isGenericShellCriticalConfirmationSatisfied(genericShellRisk, runtimeGenericShellCriticalConfirmation);
  const [runtimeConfirmationStatus, setRuntimeConfirmationStatus] = useState<RuntimeConfirmationStatusState>(() => (props.initialRuntimeConfirmation?.status === 'rejected' ? { kind: 'rejected' } : { kind: 'idle' }));
  const runtimeConfirmationStatusCopy = formatRuntimeConfirmationStatus(runtimeConfirmationStatus, sessionWorkspaceCopy.runtimeDrawer);
  const [runtimeSessions, setRuntimeSessions] = useState<AiRuntimeSession[]>(() => props.initialRuntimeSessions ?? []);
  const [runtimeLogs, setRuntimeLogs] = useState<AiRuntimeLogEntry[]>(() => props.initialRuntimeLogs ?? []);
  const [runtimeSearchQuery, setRuntimeSearchQuery] = useState('');
  const [runtimeInput, setRuntimeInput] = useState('');
  const [runtimeFavoriteOnly, setRuntimeFavoriteOnly] = useState(false);
  const [runtimeShowArchived, setRuntimeShowArchived] = useState(false);
  const [runtimeLogExportStatus, setRuntimeLogExportStatus] = useState<RuntimeLogExportStatusState>({ kind: 'idle' });
  const [runtimeLogSearchQuery, setRuntimeLogSearchQuery] = useState('');
  const [runtimeLogsCollapsed, setRuntimeLogsCollapsed] = useState(false);
  const [runtimeLogCopyStatus, setRuntimeLogCopyStatus] = useState<RuntimeLogCopyStatusState>({ kind: 'idle' });
  const runtimeLogExportStatusCopy = formatRuntimeLogExportStatus(runtimeLogExportStatus, sessionWorkspaceCopy.runtimeDrawer);
  const runtimeLogCopyStatusCopy = formatRuntimeLogCopyStatus(runtimeLogCopyStatus, sessionWorkspaceCopy.runtimeDrawer);
  const projectedRuntimeLogOutput = useMemo(() => projectTerminalOutput(joinRuntimeLogEntries(runtimeLogs.filter((entry) => runtimeLogMatches(entry, runtimeLogSearchQuery)))).slice(-64 * 1024), [runtimeLogSearchQuery, runtimeLogs]);
  const [securitySecrets, setSecuritySecrets] = useState<SecuritySecretsSnapshot>(
    () =>
      props.initialSecuritySecrets ?? {
        telegramBotToken: { configured: false, label: '未配置' },
        externalApiKey: { configured: false, label: '未配置' },
      },
  );
  const [externalApiKeyInput, setExternalApiKeyInput] = useState('');
  const [securityAuditLogs, setSecurityAuditLogs] = useState<SecurityAuditLogEntry[]>(() => props.initialSecurityAuditLogs ?? []);
  const [releaseStatus, setReleaseStatus] = useState<ReleaseStatusSnapshot>(
    () =>
      props.initialReleaseStatus ?? {
        signing: { configured: false, label: '等待 Apple 签名证书' },
        notarization: { configured: false, label: '等待 Apple 公证凭据' },
        releaseWorkflow: {
          configured: false,
          label: '等待 GitHub Release 工作流',
        },
        readiness: {
          canBuildUnsignedArtifacts: true,
          canSign: false,
          canNotarize: false,
          waitingFor: ['Apple signing certificate', 'Apple notarization credentials'],
        },
        autoUpdate: {
          currentVersion: '0.1.0',
          channel: 'manual',
          checkMode: 'manual',
          updateFeedConfigured: false,
          changelogPath: 'docs/release.md',
          waitingFor: ['signed and notarized artifacts'],
          label: '手动更新 · 0.1.0',
        },
      },
  );
  const [releaseUpdateStatus, setReleaseUpdateStatus] = useState<ReleaseUpdateStatusSnapshot>(
    () =>
      props.initialReleaseUpdateStatus ?? {
        status: 'unavailable',
        currentVersion: '0.1.0',
        latestVersion: '0.1.0',
        channel: 'stable',
        releasePageUrl: 'https://github.com/imchenway/zeus/releases/latest',
        artifact: null,
        executionHostProtocolVersion: 2,
        automaticInstallEnabled: false,
        recommendedAction: 'open_download_page',
        label: '暂未检查更新',
        reason: '点击检查更新后读取 GitHub Release 发布清单；实际升级由当前系统的原生更新窗口承载。',
        checkedAt: '',
      },
  );
  const [releaseUpdateCheckState, setReleaseUpdateCheckState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const [automaticUpdateIndicator, setAutomaticUpdateIndicator] = useState<AutomaticUpdateIndicatorState | null>(null);
  const [telegramTokenInput, setTelegramTokenInput] = useState('');
  const [telegramPollingStatus, setTelegramPollingStatus] = useState<TelegramPollingStatus>({
    running: false,
    offset: 0,
    lastError: null,
    handledUpdates: 0,
  });
  const [telegramPollingLogs] = useState<TelegramPollingLogEntry[]>([]);
  const [telegramNotificationSettings, setTelegramNotificationSettings] = useState<TelegramNotificationSettings>({
    enabled: true,
    chatIds: [],
    silentMode: false,
  });
  const [telegramNotificationChatIdsInput, setTelegramNotificationChatIdsInput] = useState('');
  const [telegramTestStatus, setTelegramTestStatus] = useState<string>(() => getLanguageCopy(props.initialAppShellSettings?.appLanguage ?? 'zh-CN').settingsWorkspace.telegram.notTested);
  const [telegramSecuritySettings, setTelegramSecuritySettings] = useState<TelegramSecuritySettings>({ allowedUserIds: [] });
  const [telegramAllowedUserIdsInput, setTelegramAllowedUserIdsInput] = useState('');
  const [actionState, setActionState] = useState<
    'idle' | 'creating-project' | 'creating-task' | 'loading-diff' | 'loading-runtime' | 'loading-templates' | 'updating-task' | 'creating-git-confirmation' | 'confirming-git-operation' | 'executing-git-operation' | 'failed'
  >('idle');
  useEffect(() => {
    let active = true;
    /** 更新广播优先于初次读取，避免延迟返回的旧状态恢复失效入口。 */
    let receivedIndicatorUpdate = false;
    const bridge = globalThis.window.zeus;
    void loadAutomaticUpdateIndicatorFromMain({ zeus: bridge })
      .then((state) => {
        if (active && !receivedIndicatorUpdate) setAutomaticUpdateIndicator(state);
      })
      .catch(() => undefined);
    const unsubscribe = bridge?.onAutomaticUpdateIndicatorChanged?.((state) => {
      receivedIndicatorUpdate = true;
      if (active) setAutomaticUpdateIndicator(state);
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);
  const creatingProjectBusy = actionState === 'creating-project';
  const creatingTaskBusy = actionState === 'creating-task';
  const updatingTaskBusy = actionState === 'updating-task';
  const loadingDiffBusy = actionState === 'loading-diff';
  const loadingRuntimeBusy = actionState === 'loading-runtime';
  const loadingTemplatesBusy = actionState === 'loading-templates';
  const creatingGitConfirmationBusy = actionState === 'creating-git-confirmation';
  const confirmingGitOperationBusy = actionState === 'confirming-git-operation';
  const executingGitOperationBusy = actionState === 'executing-git-operation';
  const releaseUpdateBusy = releaseUpdateCheckState === 'loading';
  const [localError, setLocalError] = useState<LocalUiErrorSnapshot | undefined>(() => normalizeLocalUiError(props.initialLocalError));
  const [storageRecoveryFault, setStorageRecoveryFault] = useState<StorageRecoveryFaultState | null>(null);
  useApplicationErrorDialog(localError, {
    language: appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en',
  });
  const projectCreationReady = Boolean(props.onChooseProjectDirectory && props.onCreateCurrentProject);
  useEffect(() => {
    if (!taskCreateModalOpen) return;
    const focusTitleInput = window.setTimeout(() => taskCreateTitleInputRef.current?.focus(), 0);
    return () => window.clearTimeout(focusTitleInput);
  }, [taskCreateModalOpen]);
  useEffect(() => {
    if (props.shellNavigation) return;
    const syncActiveTarget = () => {
      setActiveNavTarget(readCurrentMainNavTarget());
      const categoryFromHash = readSettingsCategoryFromHash();
      if (categoryFromHash) setSettingsCategory(categoryFromHash, false);
    };
    syncActiveTarget();
    window.addEventListener('hashchange', syncActiveTarget);
    return () => window.removeEventListener('hashchange', syncActiveTarget);
  }, [props.shellNavigation]);

  const visibleProjects = useMemo(() => dedupeProjectRecordsByLocalPath(snapshot.projects), [snapshot.projects]);
  /** 项目工作区与侧栏共用冻结的小时顺序，手动置顶即时生效。 */
  const orderedProjects = useMemo(() => orderProjects(visibleProjects, appShellSettings.pinnedProjectIds), [visibleProjects, appShellSettings.pinnedProjectIds]);
  const firstProject = orderedProjects[0];
  const firstProjectId = firstProject?.id;
  const runtime = runtimeStatus ?? {
    aiCli: {
      name: 'Codex CLI',
      command: 'codex',
      available: snapshot.runtime?.aiCli.available ?? false,
      reason: snapshot.runtime?.aiCli.reason ?? (homeSectionStates.runtime.state === 'error' ? '运行状态读取失败。' : homeSectionStates.runtime.state === 'loading' ? '正在读取运行状态。' : '运行状态尚未读取。'),
    },
    telegram: snapshot.runtime?.telegram ?? { enabled: false, reason: homeSectionStates.runtime.state === 'error' ? '集成状态读取失败。' : homeSectionStates.runtime.state === 'loading' ? '正在读取集成状态。' : '集成状态尚未读取。' },
    terminal: {
      provider: 'child_process' as const,
      pty: {
        available: false,
        reason: sessionWorkspaceCopy.runtimeDrawer.terminalPending,
      },
    },
  };
  const [projectPanel, setProjectPanel] = useState<ProjectDetailPanel>(() => {
    if (props.initialMainNavTarget === 'git-diff' || props.initialGitDiff || props.initialGitConfirmation) return 'diff';
    if (props.initialArchivedProjects?.length) return 'archive';
    return undefined;
  });
  const [conversationDrawer, setConversationDrawer] = useState<ConversationDrawer>(() => {
    if (
      props.initialMainNavTarget === 'runtime' ||
      props.initialRuntimeStatus ||
      props.initialRuntimeSessions?.length ||
      props.initialRuntimeLogs?.length ||
      props.initialRuntimeAdapters?.length ||
      props.initialRuntimeSettings ||
      props.initialRuntimeGenericShellCommand ||
      props.initialRuntimeConfirmation
    )
      return 'runtime';
    if (props.initialMainNavTarget === 'git-diff' || props.initialGitDiff || props.initialGitConfirmation) return 'changes';
    if (props.initialTaskTemplates?.length) return 'templates';
    return undefined;
  });
  /** 当前打开的会话抽屉与底层项目页面分开保存。 */
  const [sessionDrawerTarget, setSessionDrawerTarget] = useState<SessionDrawerTarget>();
  const [taskConversationReopenState, setTaskConversationReopenState] = useState<TaskConversationReopenState>();
  const [localSettingsCategory, setLocalSettingsCategory] = useState<SettingsCategory>(() => {
    const categoryFromHash = readSettingsCategoryFromHash();
    if (categoryFromHash) return categoryFromHash;
    if (props.initialMainNavTarget === 'settings-data') return 'data';
    if (props.initialMainNavTarget === 'telegram' || props.initialSecuritySecrets?.telegramBotToken.configured) return 'im';
    if (props.initialRuntimeSettings || props.initialRuntimeStatus) return 'runtime';
    if (props.initialReleaseStatus) return 'release';
    return 'general';
  });
  const settingsCategory = props.shellNavigation?.settingsCategory ?? localSettingsCategory;
  const [releaseLoadState, setReleaseLoadState] = useState<'loading' | 'ready' | 'failed'>(props.initialReleaseStatus && props.initialReleaseUpdateStatus ? 'ready' : 'loading');
  const [releaseLoadRevision, setReleaseLoadRevision] = useState(0);
  useEffect(() => {
    if (activeNavTarget !== 'settings' || settingsCategory !== 'release') return;
    if (!props.onLoadReleaseStatus || !props.onLoadReleaseUpdateStatus) {
      setReleaseLoadState(props.initialReleaseStatus && props.initialReleaseUpdateStatus ? 'ready' : 'failed');
      return;
    }
    let cancelled = false;
    setReleaseLoadState('loading');
    void Promise.all([props.onLoadReleaseStatus(), props.onLoadReleaseUpdateStatus()])
      .then(([status, update]) => {
        if (cancelled) return;
        setReleaseStatus(status);
        setReleaseUpdateStatus(update);
        setReleaseLoadState('ready');
      })
      .catch(() => {
        if (!cancelled) setReleaseLoadState('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [activeNavTarget, settingsCategory, props.onLoadReleaseStatus, props.onLoadReleaseUpdateStatus, props.initialReleaseStatus, props.initialReleaseUpdateStatus, releaseLoadRevision]);
  /** 设置内切页返回栈；离开设置时清空，不保留跨次进入的旧路径。 */
  const [settingsHistory, setSettingsHistory] = useState<SettingsCategory[]>([]);
  useEffect(() => {
    if (activeNavTarget !== 'settings') setSettingsHistory((current) => (current.length ? [] : current));
  }, [activeNavTarget]);
  /** 设置页先处理未保存草稿，再等待目标模块就绪后替换当前页面。 */
  const setSettingsCategory = (category: SettingsCategory, recordHistory = true): void => {
    /** 重选当前分类也更新目标，覆盖尚未完成的切换，但不触发离开确认。 */
    const applyCategory = (): void => {
      startTransition(() => {
        if (recordHistory && activeNavTarget === 'settings' && category !== settingsCategory) {
          setSettingsHistory((current) => (current.at(-1) === settingsCategory ? current : [...current, settingsCategory]));
        }
        (props.shellNavigation?.onSettingsCategoryChange ?? setLocalSettingsCategory)(category);
      });
    };
    if (category === settingsCategory) applyCategory();
    else requestWorkspaceLeaveRef.current(applyCategory);
  };
  /** 退回设置内上一分类；栈空时返回 false，由调用方退出设置回到应用。 */
  const goBackSettings = (): boolean => {
    let targetIndex = settingsHistory.length - 1;
    while (targetIndex >= 0 && settingsHistory[targetIndex] === settingsCategory) targetIndex -= 1;
    if (targetIndex < 0) {
      if (settingsHistory.length) setSettingsHistory([]);
      return false;
    }
    const target = settingsHistory[targetIndex]!;
    const remaining = settingsHistory.slice(0, targetIndex);
    requestWorkspaceLeaveRef.current(() => {
      startTransition(() => {
        setSettingsHistory(remaining);
        (props.shellNavigation?.onSettingsCategoryChange ?? setLocalSettingsCategory)(target);
      });
    });
    return true;
  };
  const [codexUsageRevision, setCodexUsageRevision] = useState(0);
  const selectedProject = projectDetail ?? firstProject;
  const activeProjectId = selectedProject?.id ?? firstProjectId;
  useEffect(() => {
    // 初始命令链接打开弹窗，背景保留当前任务或会话页面。
    if (!activeProjectId || typeof window === 'undefined') return;
    if (window.location.hash === '#project-commands') {
      setProjectCommandsProjectId(activeProjectId);
    }
  }, [activeProjectId]);
  useEffect(() => {
    // 切换项目或页面时收起旧抽屉，避免显示其他项目的会话。
    setSessionDrawerTarget(undefined);
  }, [activeNavTarget, activeProjectSection, activeProjectId]);
  const taskStatusFilter = resolveTaskStatusFilter(appShellSettings);
  const taskPageViewMode: TaskPageViewMode = appShellSettings.taskPageView ?? 'list';
  /** 所有项目共享一份已保存任务表格布局。 */
  const persistedTaskTableColumns = useMemo(() => resolveTaskTableColumns(appShellSettings), [appShellSettings.taskTableColumns]);
  /** 全局布局草稿不再在切换项目时被重置。 */
  const [taskTableLayoutDraft, setTaskTableLayoutDraft] = useState<{ preferences: TaskTableColumnPreferences }>(() => ({ preferences: persistedTaskTableColumns }));
  /** 保存回执只确认当时提交的草稿，后续编辑仍保留为未保存内容。 */
  const taskTableLayoutDraftRef = useRef(taskTableLayoutDraft);
  taskTableLayoutDraftRef.current = taskTableLayoutDraft;
  /** 只在草稿尚未修改时接纳后来载入的已保存布局。 */
  const previousTaskTableColumnsRef = useRef(persistedTaskTableColumns);
  const activeTaskTableColumns = taskTableLayoutDraft.preferences;
  const taskTableLayoutDirty = !taskTableColumnPreferencesEqual(activeTaskTableColumns, persistedTaskTableColumns);
  const [taskTableLayoutLeaveDialogOpen, setTaskTableLayoutLeaveDialogOpen] = useState(false);
  const [taskTableLayoutSaveBusy, setTaskTableLayoutSaveBusy] = useState(false);
  const [sourceWorkspaceLeaveDialogOpen, setSourceWorkspaceLeaveDialogOpen] = useState(false);
  const [sourceWorkspaceSaveBusy, setSourceWorkspaceSaveBusy] = useState(false);
  const pendingSourceWorkspaceLeaveRef = useRef<(() => void) | null>(null);
  const pendingSourceWorkspaceLeaveCancelRef = useRef<(() => void) | null>(null);
  const pendingTaskTableLayoutLeaveRef = useRef<(() => void) | null>(null);
  const pendingTaskTableLayoutLeaveCancelRef = useRef<(() => void) | null>(null);
  const pendingWorkspaceLeaveKindRef = useRef<'navigation' | 'close' | null>(null);
  const requestWorkspaceLeaveRef = useRef<(leave: () => void, cancel?: () => void, kind?: 'navigation' | 'close') => void>((leave) => leave());
  const saveTaskTableLayoutThenLeaveRef = useRef(false);
  useEffect(() => {
    if (!activeProjectId || taskPageViewMode !== 'board' || taskBoardSnapshots[activeProjectId] || taskBoardLoadState[activeProjectId]?.loading || taskBoardLoadState[activeProjectId]?.error) return;
    void loadTaskBoard(activeProjectId);
  }, [activeProjectId, loadTaskBoard, taskBoardLoadState, taskBoardSnapshots, taskPageViewMode]);
  useEffect(() => {
    /** 上一次已保存的布局只用于判断当前草稿是否仍未改动。 */
    const previous = previousTaskTableColumnsRef.current;
    previousTaskTableColumnsRef.current = persistedTaskTableColumns;
    setTaskTableLayoutDraft((current) => (taskTableColumnPreferencesEqual(current.preferences, previous) ? { preferences: persistedTaskTableColumns } : current));
  }, [persistedTaskTableColumns]);
  useEffect(() => {
    const bridge = window.zeus;
    if (bridge?.setUnsavedChangeState) {
      bridge.setUnsavedChangeState('task-table-layout', taskTableLayoutDirty);
      bridge.setUnsavedChangeState('project-source', sourceWorkspaceDirty);
      bridge.setUnsavedChangeState('global-agents', globalAgentSettingsDirty);
    } else {
      bridge?.notifyTaskTableLayoutDirty?.(taskTableLayoutDirty || sourceWorkspaceDirty || globalAgentSettingsDirty);
    }
  }, [sourceWorkspaceDirty, taskTableLayoutDirty, globalAgentSettingsDirty]);
  const activeProjectIdRef = useRef<string | undefined>(activeProjectId);
  const taskModelPushNavigationRef = useRef<TaskModelPushNavigationTarget>({
    projectId: activeProjectId,
    activeNavTarget,
    activeProjectSection,
    selectedConversationId: selectedNativeConversationId,
    selectedConversationPresentation: selectedNativeConversationPresentation,
    taskDetailPaneTaskId,
  });
  taskModelPushNavigationRef.current = {
    projectId: activeProjectId,
    activeNavTarget,
    activeProjectSection,
    selectedConversationId: selectedNativeConversationId,
    selectedConversationPresentation: selectedNativeConversationPresentation,
    taskDetailPaneTaskId,
  };
  useEffect(() => {
    if (!taskModelPushEntryRef.current || isTaskModelPushOriginCurrent(taskModelPushEntryRef.current.origin, taskModelPushNavigationRef.current)) return;
    taskModelPushCapabilityRequestRef.current += 1;
    taskModelPushEntryRef.current = null;
    setTaskModelPushTaskId(null);
    setTaskModelPushEntry('confirmation');
    setTaskModelPushError(null);
  }, [activeProjectId, activeNavTarget, activeProjectSection, taskDetailPaneTaskId]);
  const updateTaskModelPushPendingByTask = useCallback((update: (current: Record<string, TrackedTaskModelPushState>) => Record<string, TrackedTaskModelPushState>): Record<string, TrackedTaskModelPushState> => {
    // ref 是首发操作的同步事实源；React state 只负责投影，不能再把较旧提交反写进 ref。
    const next = update(taskModelPushPendingByTaskRef.current);
    taskModelPushPendingByTaskRef.current = next;
    setTaskModelPushPendingByTask(next);
    return next;
  }, []);
  const selectedTaskConversationRef = useRef<ConversationHistoryItem | undefined>(undefined);
  const pendingRealtimeTaskRefreshIdsRef = useRef<Set<string>>(new Set());
  const pendingRealtimeNativeConversationRefreshIdsRef = useRef<Set<string>>(new Set());
  const repeatRealtimeNativeConversationRefreshIdsRef = useRef<Set<string>>(new Set());
  const taskMutationQueuesRef = useRef<Map<string, Promise<void>>>(new Map());
  const taskLocalVersionTransitionsRef = useRef<Map<string, Map<string, string>>>(new Map());
  useEffect(() => {
    activeProjectIdRef.current = activeProjectId;
  }, [activeProjectId]);
  /** 任务列表、侧栏和会话页共享同一份全局状态定义。 */
  const activeTaskManagementStatusConfig = useMemo(() => resolveTaskManagementStatusConfig(appShellSettings), [appShellSettings]);
  const projectTaskModelPushManagementStatus = useCallback(
    (task: TaskRecord): TaskRecord => {
      const pending = taskModelPushPendingByTask[task.id];
      if (!pending || pending.status === 'failed') return task;
      return resolveTaskManagementStatus(task) === activeTaskManagementStatusConfig.roles.defaultStatusId ? { ...task, managementStatus: activeTaskManagementStatusConfig.roles.pushedStatusId } : task;
    },
    [activeTaskManagementStatusConfig, taskModelPushPendingByTask],
  );
  const currentProjectTasks = useMemo(
    () =>
      (activeProjectId ? snapshot.tasks.filter((task) => task.projectId === activeProjectId) : snapshot.tasks)
        .map(projectTaskModelPushManagementStatus)
        .sort((left, right) => (left.createdAt ?? '').localeCompare(right.createdAt ?? '') || left.id.localeCompare(right.id)),
    [activeProjectId, projectTaskModelPushManagementStatus, snapshot.tasks],
  );
  /** 上游侧栏同时展示所有项目，只加载列表摘要；当前布局仍按当前项目读取。 */
  const conversationChoiceScopeSignature = useMemo(
    () =>
      JSON.stringify(
        (appShellSettings.mainLayout === 'upstream'
          ? orderedProjects.filter((project) => !appShellSettings.collapsedProjectIds.includes(project.id) || project.id === activeProjectId)
          : orderedProjects.filter((project) => project.id === activeProjectId)
        ).map((project) => project.id),
      ),
    [activeProjectId, appShellSettings.mainLayout, appShellSettings.collapsedProjectIds, orderedProjects],
  );
  /** 首页只加载可见项目首批摘要；筛选和看板需要完整候选时继续读取后续页。 */
  useEffect(() => {
    for (const projectId of JSON.parse(conversationChoiceScopeSignature) as string[]) {
      /** 当前页首批数据优先，其他可见项目随后补齐；当前页失败不阻断其他项目。 */
      if (projectId !== activeProjectId && activeProjectId && !taskQuery.pages[activeProjectId]?.loaded && taskQuery.pages[activeProjectId]?.state !== 'error') continue;
      const page = taskQuery.pages[projectId];
      const query = projectId === activeProjectId ? taskSearchQuery.trim().toLowerCase() : '';
      /** 非当前项目的侧栏仍按原条件读取。 */
      const deadlineFilter = projectId === activeProjectId ? taskDeadlineFilter : 'all';
      if (!page || page.query !== query || (page.deadlineFilter ?? 'all') !== deadlineFilter) void loadTaskPage(projectId, true, query, deadlineFilter);
      else if (
        projectId === activeProjectId &&
        page.state === 'ready' &&
        page.hasMore &&
        (taskSearchQuery ||
          taskDeadlineFilter !== 'all' ||
          taskTagFilter ||
          (taskStatusFilter && taskStatusFilter !== 'unfinished') ||
          taskPageViewMode === 'board' ||
          Boolean(activeTaskTableColumns.sort?.direction) ||
          filterVisibleTasks(currentProjectTasks, '', taskStatusFilter, '', { completed: activeTaskManagementStatusConfig.roles.completedStatusId, cancelled: activeTaskManagementStatusConfig.roles.cancelledStatusId }).length < 50)
      )
        void loadTaskPage(projectId, false, query, deadlineFilter);
    }
  }, [
    activeTaskTableColumns.sort,
    activeTaskManagementStatusConfig.roles,
    currentProjectTasks,
    conversationChoiceScopeSignature,
    activeProjectId,
    taskQuery.pages,
    taskSearchQuery,
    taskDeadlineFilter,
    taskTagFilter,
    taskStatusFilter,
    taskPageViewMode,
    loadTaskPage,
  ]);
  useEffect(() => {
    setTaskDeadlineFilter('all');
  }, [activeProjectId]);
  useEffect(() => {
    // 时间筛选会因时钟变化增加任务，重新查询首批，不能只过滤已加载摘要。
    if (activeProjectId && taskDeadlineFilter !== 'all') void loadTaskPage(activeProjectId, true, taskSearchQuery.trim().toLowerCase(), taskDeadlineFilter);
  }, [activeProjectId, loadTaskPage, taskDeadlineFilter, taskDeadlineNow, taskSearchQuery]);
  /** 首页状态独立更新，失败可重试，不改写成“没有集成”。 */
  useEffect(() => {
    const client = props.nativeConversationClient;
    if (!client) return;
    let active = true;
    /** 请求期间到达的实时状态优先，迟到摘要只更新没有变化的项目。 */
    const attentionAtRequest = snapshotRef.current;
    setHomeSectionStates((current) => ({ ...current, attention: { state: 'loading' }, runtime: { state: 'loading' } }));
    void client
      .loadHomeAttention()
      .then((attention) => {
        if (!active) return;
        setWorkspaceSnapshot((current) => {
          const conversationAttentionByProject = { ...attention.conversationAttentionByProject };
          const conversationUnreadCountByProject = { ...attention.conversationUnreadCountByProject };
          for (const [projectId, value] of Object.entries(current.conversationAttentionByProject)) {
            if (value !== attentionAtRequest.conversationAttentionByProject[projectId]) conversationAttentionByProject[projectId] = value;
          }
          for (const [projectId, value] of Object.entries(current.conversationUnreadCountByProject)) {
            if (value !== attentionAtRequest.conversationUnreadCountByProject[projectId]) conversationUnreadCountByProject[projectId] = value;
          }
          return { ...current, conversationAttentionByProject, conversationUnreadCountByProject };
        });
        setHomeSectionStates((current) => ({ ...current, attention: { state: 'ready' } }));
      })
      .catch((error: unknown) => {
        if (active) setHomeSectionStates((current) => ({ ...current, attention: { state: 'error', error } }));
      });
    void client
      .loadHomeRuntime()
      .then((runtime) => {
        if (!active) return;
        setWorkspaceSnapshot((current) => ({ ...current, runtime }));
        setHomeSectionStates((current) => ({ ...current, runtime: { state: 'ready' } }));
      })
      .catch((error: unknown) => {
        if (active) setHomeSectionStates((current) => ({ ...current, runtime: { state: 'error', error } }));
      });
    return () => {
      active = false;
    };
  }, [props.nativeConversationClient, homeRefreshRevision]);
  /** 任务页已取得真实首批数据并完成绘制，才上报首次可操作。 */
  const homeInteractiveReportedRef = useRef(false);
  useEffect(() => {
    if (homeInteractiveReportedRef.current || (activeProjectId && !taskQuery.pages[activeProjectId]?.loaded)) return;
    const frame = requestAnimationFrame(() => {
      homeInteractiveReportedRef.current = true;
      window.zeus?.reportHomeInteractive?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [activeProjectId, taskQuery.pages]);
  const terminalTaskIds = useMemo(
    () =>
      new Set(
        snapshot.tasks
          .filter((task) => {
            const status = resolveTaskManagementStatus(task);
            return status === activeTaskManagementStatusConfig.roles.completedStatusId || status === activeTaskManagementStatusConfig.roles.cancelledStatusId;
          })
          .map((task) => task.id),
      ),
    [activeTaskManagementStatusConfig, snapshot.tasks],
  );
  /** 任务状态不能隐藏仍未归档的会话；正在结束任务的本次操作仍保持界面锁定。 */
  const conversationTreeHiddenTaskIds = useMemo(
    () => new Set([...terminalTaskIds].filter((taskId) => !nativeConversationChoicesByTask[taskId]?.choices.some((choice) => !choice.archived)).concat(Object.keys(optimisticTerminalTaskStatuses))),
    [nativeConversationChoicesByTask, optimisticTerminalTaskStatuses, terminalTaskIds],
  );
  /** 将同一次推送的临时工作面与真实会话合并为一个入口，不依赖列表和回执的到达顺序。 */
  const projectedTaskConversationChoices = useMemo(
    () =>
      Object.fromEntries(
        snapshot.tasks.map((task) => {
          /** 本任务当前的本地推送工作面。 */
          const pending = taskModelPushPendingByTask[task.id];
          /** 服务端返回的任务历史，包含可能先于推送回执到达的真实会话。 */
          const choices = nativeConversationChoicesByTask[task.id]?.choices ?? [];
          return [task.id, projectTaskModelPushConversationChoices(pending, choices)];
        }),
      ) as Record<string, NativeConversationChoice[]>,
    [nativeConversationChoicesByTask, snapshot.tasks, taskModelPushPendingByTask],
  );
  const currentTaskConversationChoices = useMemo(() => Object.fromEntries(currentProjectTasks.map((task) => [task.id, projectedTaskConversationChoices[task.id] ?? []])), [currentProjectTasks, projectedTaskConversationChoices]);
  const nativeConversationChoices = useMemo(() => {
    // 归档焦点属于工作区当前对象，不属于活跃会话树；最后写入可避免迟到的普通快照覆盖只读身份。
    const choicesById = new Map<string, NativeConversationChoice>();
    for (const choice of Object.values(nativeConversationChoicesByProject).flatMap((entry) => entry.choices)) {
      choicesById.set(choice.id, choice);
    }
    for (const choices of Object.values(projectedTaskConversationChoices)) {
      for (const choice of choices) choicesById.set(choice.navigationId ?? choice.id, choice);
    }
    if (focusedArchivedConversation) choicesById.set(focusedArchivedConversation.navigationId ?? focusedArchivedConversation.id, focusedArchivedConversation);
    return [...choicesById.values()].sort(compareConversationWorkStartedDesc);
  }, [focusedArchivedConversation, nativeConversationChoicesByProject, projectedTaskConversationChoices]);
  const selectedNativeConversation = useMemo(() => {
    const choice = resolveSelectedNativeConversationForProject(nativeConversationChoices, selectedNativeConversationId, activeProjectId);
    /** 精确读取的会话可能超出侧栏当前分页。 */
    return choice ?? (restoredConversation && restoredConversation.id === selectedNativeConversationId && restoredConversation.projectId === activeProjectId ? restoredConversation : null);
  }, [activeProjectId, nativeConversationChoices, restoredConversation, selectedNativeConversationId]);
  const settingsReturnTarget = props.shellNavigation?.settingsReturnTarget;
  const addressNavigationRevision = props.shellNavigation?.addressNavigationRevision;
  const visibleConversationId = selectedNativeConversation?.id;
  /** 补读原项目失败时可以先显示已有侧栏；主动切走后不接受迟到恢复。 */
  const initialVisibleProject = useRef(activeProjectId);
  const initialNavigation = props.initialWorkspaceNavigation;
  const workspaceTarget = activeNavTarget === 'settings' ? settingsReturnTarget : activeNavTarget;
  const pendingNavigation =
    workspaceRestoreFailure &&
    initialNavigation &&
    !conversationDraftOpen &&
    !selectedNativeConversationId &&
    activeProjectId === initialVisibleProject.current &&
    activeProjectSection === initialNavigation.section &&
    workspaceTarget === (initialNavigation.target === 'settings' ? initialNavigation.settingsReturnTarget : initialNavigation.target)
      ? initialNavigation
      : undefined;
  /** 保留可操作的导航栏，只有连接与临时 HTTP 错误继续重读。 */
  const workspaceRestoreRetryable = Boolean(workspaceRestoreFailure && shouldRetryWorkspaceSelection(workspaceRestoreFailure.error));
  useLayoutEffect(() => {
    if (!workspaceRestoreFailure) return;
    if (!pendingNavigation) {
      setWorkspaceRestoreFailure(undefined);
      return;
    }
    const client = props.commandClient;
    if (!client || !workspaceRestoreRetryable) return;
    let stopped = false;
    /** 仅等待临时不可用的记录，无需重载窗口或阻止其它页面。 */
    const retry = async (): Promise<void> => {
      try {
        const selection = await loadWorkspaceSelection(client, pendingNavigation, snapshotRef.current);
        if (stopped) return;
        if (selection) {
          const { project, task, conversation, legacyConversation } = selection;
          setSnapshot({
            ...snapshotRef.current,
            kind: 'change',
            projects: [project],
            tasks: task ? [task] : [],
          });
          setProjectDetail(project);
          setTaskDetail(task);
          if (conversation) {
            setRestoredConversation(conversation);
            setSelectedNativeConversationId(conversation.id);
            setSelectedNativeConversationPresentation('history');
          }
          if (pendingNavigation.draft && (!pendingNavigation.draft.taskId || pendingNavigation.draft.taskId === task?.id)) {
            setConversationDraftOpen(true);
            setNewConversationFocusRequest((current) => current + 1);
          }
          if (legacyConversation) setNativeLegacyConversationDetails((current) => ({ ...current, [legacyConversation.sourceId]: legacyConversation.detail }));
        }
        setWorkspaceRestoreFailure(undefined);
      } catch (error) {
        if (stopped) return;
        if (shouldRetryWorkspaceSelection(error)) timer = window.setTimeout(() => void retry(), 3_000);
        else setWorkspaceRestoreFailure({ error });
      }
    };
    let timer = window.setTimeout(() => void retry(), 1_000);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [pendingNavigation, props.commandClient, setSnapshot, setTaskDetail, workspaceRestoreFailure, workspaceRestoreRetryable]);
  useLayoutEffect(() => {
    if (!settingsReturnTarget || typeof window === 'undefined') return;
    /** 页面身份和已显示的内容同时提交，避免保留其他项目或已关闭会话的 URL。 */
    const isProjectView = workspaceTarget === 'projects' || workspaceTarget === 'conversations';
    const conversationId = isProjectView && activeProjectSection === 'sessions' && !conversationDraftOpen ? (visibleConversationId ?? pendingNavigation?.conversationId) : undefined;
    const draft = isProjectView && activeProjectSection === 'sessions' && conversationDraftOpen ? (taskDetail?.projectId === activeProjectId && taskDetail ? { taskId: taskDetail.id } : {}) : pendingNavigation?.draft;
    let hash = `#${activeNavTarget}`;
    if (activeNavTarget === 'settings') {
      hash = `#settings-${settingsCategory}`;
    } else if (isProjectView && activeProjectId) {
      /** 尚未消费的命令地址和打开的 Git 深链接交给各自现有的入口。 */
      const explicitToolAddress = (window.location.hash === '#project-commands' && !projectCommandsProjectId) || (projectGitOpen && ['#project-git', '#project-code-git', '#git-diff'].includes(window.location.hash));
      const sectionAddress = activeProjectSection === 'code' ? '#project-code-source' : `#project-${activeProjectSection}`;
      hash = explicitToolAddress ? window.location.hash : sectionAddress;
    }
    writeWorkspaceNavigation({ target: activeNavTarget, settingsReturnTarget, section: activeProjectSection, projectId: pendingNavigation?.projectId ?? activeProjectId, conversationId, draft }, hash);
  }, [
    activeNavTarget,
    activeProjectId,
    activeProjectSection,
    addressNavigationRevision,
    conversationDraftOpen,
    pendingNavigation,
    projectCommandsProjectId,
    projectGitOpen,
    settingsCategory,
    settingsReturnTarget,
    taskDetail,
    visibleConversationId,
    workspaceTarget,
  ]);
  const selectedNativeConversationResolvedPresentation = selectedNativeConversation
    ? resolveNativeConversationSelectionPresentation(
        selectedNativeConversation,
        nativeConversationRuntimeStates[resolveConversationNavigationId(selectedNativeConversation)] ?? nativeConversationRuntimeStates[selectedNativeConversation.id] ?? selectedNativeConversation.listRuntimeState,
      )
    : 'history';
  useEffect(() => {
    if (selectedNativeConversationPresentation !== 'history' || selectedNativeConversationResolvedPresentation !== 'interactive') return;
    // 窗口恢复时没有侧栏点击事件；列表事实确认会话仍活动后同样要恢复实时投影。
    setSelectedNativeConversationPresentation('interactive');
  }, [selectedNativeConversationPresentation, selectedNativeConversationResolvedPresentation]);
  useEffect(() => {
    if (!props.nativeConversationClient || !activeProjectId) return;
    // 能力元数据很小且按项目复用；完整会话快照必须等用户真正打开时再读取。
    // 旧逻辑会在后台并发水合最多 24 份完整历史，使数据库、JSON 解析和 Renderer 内存
    // 都随“可见会话数量 × 全部历史”增长，直接抵消热缓存的收益。
    void preloadCodexConversationCapabilities(props.nativeConversationClient, activeProjectId).catch(() => undefined);
  }, [activeProjectId, props.nativeConversationClient]);
  /** 项目和导航身份都一致时才展示正文，普通项目会话也可打开。 */
  const sessionDrawerReady = Boolean(
    sessionDrawerTarget &&
    sessionDrawerTarget.status !== 'empty' &&
    selectedNativeConversation?.projectId === sessionDrawerTarget.projectId &&
    resolveConversationNavigationId(selectedNativeConversation) === sessionDrawerTarget.navigationId,
  );
  /** 项目和真实会话共同决定正文回执归属。 */
  const visibleConversationIdentity = selectedNativeConversation ? JSON.stringify([selectedNativeConversation.projectId, selectedNativeConversation.id]) : null;
  useEffect(() => {
    // 切页后在副作用中清理旧阅读回执，避免 render 期 setState 强迫整个工作区同步二次重绘；
    // 渲染期间下方所有派生值均按 ownerIdentity === visibleConversationIdentity 实时隔离。
    setLatestConversationContentVisibility((current) => (current.ownerIdentity === visibleConversationIdentity ? current : { ownerIdentity: visibleConversationIdentity, turnsByIdentity: {} }));
  }, [visibleConversationIdentity]);
  /** 拒绝已经卸载会话的迟到可见回调。 */
  const currentVisibleConversationIdentity = useRef(visibleConversationIdentity);
  currentVisibleConversationIdentity.current = visibleConversationIdentity;
  /** 主栏可见性仍单独供当前会话的通知展示使用。 */
  const latestConversationContentVisible = Boolean(
    visibleConversationIdentity && latestConversationContentVisibility.ownerIdentity === visibleConversationIdentity && Object.hasOwn(latestConversationContentVisibility.turnsByIdentity, visibleConversationIdentity),
  );
  /** 提醒修订始终读取实时目录，不使用侧栏创建时保存的会话快照。 */
  const latestContentVisibleConversations = useMemo(
    () =>
      latestConversationContentVisibility.ownerIdentity === visibleConversationIdentity
        ? nativeConversationChoices.filter((conversation) => {
            const identity = JSON.stringify([conversation.projectId, conversation.id]);
            const turns = latestConversationContentVisibility.turnsByIdentity;
            return Object.hasOwn(turns, identity) && (!conversation.attentionTurnId || conversation.transportKind !== 'codex_native' || turns[identity] === conversation.attentionTurnId);
          })
        : [],
    [latestConversationContentVisibility, nativeConversationChoices, visibleConversationIdentity],
  );
  /** 旧组件仍绑定旧工作面；同一工作面中的两个正文按各自身份更新。 */
  const setLatestConversationContentVisible = useCallback(
    (projectId: string, conversationId: string, visible: boolean, turnId: string | null = null) => {
      if (currentVisibleConversationIdentity.current !== visibleConversationIdentity) return;
      /** 项目和真实会话共同决定阅读事实，避免主子会话相互覆盖。 */
      const identity = JSON.stringify([projectId, conversationId]);
      setLatestConversationContentVisibility((current) => {
        /** 工作面切换后只保留新工作面实际报告的身份。 */
        const turns: Record<string, string | null> = current.ownerIdentity === visibleConversationIdentity ? current.turnsByIdentity : {};
        if (visible ? turns[identity] === turnId : !Object.hasOwn(turns, identity)) return current;
        const next = { ...turns };
        if (visible) next[identity] = turnId;
        else delete next[identity];
        return { ownerIdentity: visibleConversationIdentity, turnsByIdentity: next };
      });
    },
    [visibleConversationIdentity],
  );
  useEffect(() => {
    if (!selectedNativeConversation?.taskId) return;
    const taskId = selectedNativeConversation.taskId;
    if (conversationTreeHiddenTaskIds.has(taskId)) {
      setFocusedArchivedConversation((current) => (current?.id === selectedNativeConversation.id && current.archived && current.readOnly ? current : { ...selectedNativeConversation, archived: true, readOnly: true }));
      return;
    }
    const activeChoice = projectedTaskConversationChoices[taskId]?.find(
      (conversation) => (conversation.navigationId ?? conversation.id) === (selectedNativeConversation.navigationId ?? selectedNativeConversation.id) && !conversation.archived,
    );
    if (activeChoice) setFocusedArchivedConversation((current) => (current?.id === selectedNativeConversation.id ? null : current));
  }, [conversationTreeHiddenTaskIds, projectedTaskConversationChoices, selectedNativeConversation]);
  useEffect(() => {
    window.zeus?.notifyTaskGitDeliveryCurrentContext?.({
      taskId: selectedNativeConversation?.taskId ?? null,
      workspaceId: selectedNativeConversation?.workspaceId ?? null,
    });
  }, [selectedNativeConversation?.taskId, selectedNativeConversation?.workspaceId]);
  useEffect(() => {
    const disposeChanged = window.zeus?.onTaskGitDeliveryChanged?.((taskId) => taskGitDeliveryChangedRef.current(taskId));
    const disposeConversation = window.zeus?.onOpenTaskGitDeliveryConversation?.((input) => taskGitDeliveryConversationRef.current(input));
    const disposeNotification = window.zeus?.onOpenConversationNotification?.((input) => conversationNotificationRef.current(input));
    return () => {
      disposeChanged?.();
      disposeConversation?.();
      disposeNotification?.();
    };
  }, []);
  const selectedTaskModelPushOperation = useMemo(() => Object.values(taskModelPushPendingByTask).find((pending) => pending.navigationId === selectedNativeConversationId), [selectedNativeConversationId, taskModelPushPendingByTask]);
  const selectedTaskModelPushOptimisticState = selectedTaskModelPushOperation?.status === 'accepted' && selectedTaskModelPushOperation.choice.id === selectedNativeConversation?.id ? selectedTaskModelPushOperation.session : undefined;
  useEffect(() => {
    selectedNativeConversationIdRef.current = selectedNativeConversationId;
  }, [selectedNativeConversationId]);
  const tasksById = useMemo(() => new Map(snapshot.tasks.map((task) => [task.id, task])), [snapshot.tasks]);
  const projectsById = useMemo(() => new Map(snapshot.projects.map((project) => [project.id, project])), [snapshot.projects]);
  const nativeConversationGroups = useMemo<ProjectConversationGroup[]>(() => {
    /** 先按项目一次分桶任务，避免多项目工作区按项目×全量任务重复扫描。 */
    const tasksByProject = new Map<string, TaskRecord[]>();
    for (const task of snapshot.tasks) {
      const list = tasksByProject.get(task.projectId);
      if (list) list.push(task);
      else tasksByProject.set(task.projectId, [task]);
    }
    const taskStatuses = activeTaskManagementStatusConfig.statuses.map((status) => ({
      id: status.id,
      label: formatConfiguredTaskManagementStatus(status, activeTaskManagementStatusConfig, appShellSettings.appLanguage),
    }));
    return orderedProjects.map((project) => ({
      projectId: project.id,
      projectName: project.name,
      conversations: [...(nativeConversationChoicesByProject[project.id]?.choices ?? [])].filter((conversation) => !conversation.archived).sort(compareConversationWorkStartedDesc),
      taskStatuses,
      tasks: (tasksByProject.get(project.id) ?? []).map(projectTaskModelPushManagementStatus).map((task) => ({
        taskId: task.id,
        taskCode: task.taskCode?.trim() || task.id,
        taskTitle: task.title,
        managementStatus: resolveTaskManagementStatus(task),
        canComplete: !terminalTaskIds.has(task.id),
        conversations: conversationTreeHiddenTaskIds.has(task.id) ? [] : [...(projectedTaskConversationChoices[task.id] ?? [])].filter((conversation) => !conversation.archived).sort(compareConversationWorkStartedDesc),
      })),
    }));
  }, [
    appShellSettings.appLanguage,
    activeTaskManagementStatusConfig,
    conversationTreeHiddenTaskIds,
    nativeConversationChoicesByProject,
    orderedProjects,
    projectTaskModelPushManagementStatus,
    projectedTaskConversationChoices,
    snapshot.tasks,
    terminalTaskIds,
  ]);
  /** 会话投影只更新状态，项目顺序由独立的小时统计决定。 */
  const reconcileNativeConversationProjectionStates = useCallback((choices: readonly NativeConversationChoice[]): void => {
    if (choices.length === 0) return;
    setNativeConversationRuntimeStates((current) => {
      const next = { ...current };
      for (const conversation of choices) next[conversation.id] = conversationTreeRuntimeStateFromConversation(conversation);
      return reuseConversationQueryValue(current, next);
    });
    setNativeConversationTaskRunStatuses((current) => {
      const next = { ...current };
      for (const conversation of choices) next[conversation.id] = taskAgentRunStatusFromConversation(conversation);
      return reuseConversationQueryValue(current, next);
    });
  }, []);
  /** 只落盘本次取得新权威状态的会话，避免每次序列化整份热缓存。 */
  const dirtySessionViewCacheRef = useRef(new Set<string>());
  const persistNativeConversationViewCache = useCallback((): void => {
    sessionViewCachePersistTimerRef.current = null;
    const persist = window.zeus?.persistSessionViewCache;
    if (nativeConversationHotCacheRef.current.size === 0) return;
    for (const conversationId of dirtySessionViewCacheRef.current) {
      /** 空闲边界重新测量最新状态，并在序列化落盘前执行原有体积淘汰。 */
      const current = nativeConversationHotCacheRef.current.get(conversationId);
      if (current) rememberSessionHotState(nativeConversationHotCacheRef.current, conversationId, current.state, { cachedAt: current.cachedAt });
      const entry = nativeConversationHotCacheRef.current.get(conversationId);
      if (!entry) continue;
      const snapshot = buildPersistedSessionViewCache(new Map([[conversationId, entry]]));
      if (persist && snapshot.entries.length > 0) persist(snapshot);
    }
    dirtySessionViewCacheRef.current.clear();
  }, []);
  const scheduleNativeConversationViewCachePersistence = useCallback((): void => {
    if (sessionViewCachePersistTimerRef.current !== null) window.clearTimeout(sessionViewCachePersistTimerRef.current);
    sessionViewCachePersistTimerRef.current = window.setTimeout(persistNativeConversationViewCache, 2_500);
  }, [persistNativeConversationViewCache]);
  /** 后台首屏与前台水合共用持久化队列，不额外序列化整份缓存。 */
  const persistPreloadedConversation = useCallback(
    (conversationId: string): void => {
      dirtySessionViewCacheRef.current.add(conversationId);
      scheduleNativeConversationViewCachePersistence();
    },
    [scheduleNativeConversationViewCachePersistence],
  );
  /** 显示缓存由工作区持有，首屏写入和全局事件均可直接唤醒后台预取。 */
  const observeConversationPreload = useConversationPreload({
    client: props.nativeConversationClient,
    groups: nativeConversationGroups,
    cache: nativeConversationHotCacheRef.current,
    selectedConversationId: selectedNativeConversation?.id,
    onCached: persistPreloadedConversation,
  });
  /** 鼠标和键盘预先经过的行共享现有后台预取队列，仅预热数据而不离屏挂载 DOM。 */
  const prioritizeConversation = useCallback((id: string): void => observeConversationPreload(undefined, id), [observeConversationPreload]);
  useEffect(() => {
    const flush = (): void => {
      if (sessionViewCachePersistTimerRef.current !== null) window.clearTimeout(sessionViewCachePersistTimerRef.current);
      persistNativeConversationViewCache();
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [persistNativeConversationViewCache]);
  const recordNativeConversationRuntimeState = useCallback(
    (conversationId: string, state: NativeSessionState): void => {
      // 冷切换的 controller 只有视图加载态，不能覆盖服务端已经给出的会话运行态；
      // 否则用户快速切走后该临时状态无人收尾，会在侧栏永久留下假转圈。
      if (!state.snapshot && (state.transportState === 'connecting' || state.transportState === 'hydrating' || state.transportState === 'reconnecting' || state.transportState === 'disconnected')) return;
      /** 首屏缓存从缺失变为可用时直接唤醒后台，不依赖父组件恰好重绘。 */
      const hadCachedSnapshot = Boolean(nativeConversationHotCacheRef.current.get(conversationId)?.state.snapshot);
      const remembered = refreshSessionHotState(nativeConversationHotCacheRef.current, conversationId, state);
      if (remembered && !hadCachedSnapshot) observeConversationPreload();
      if (state.snapshot) setNativeConversationStartState((current) => (current?.conversationId === conversationId ? null : current));
      // 只有本次进程已经完成权威水合，才把显示缓存推进到磁盘；旧缓存刷新失败不能续期。
      if (remembered && state.transportState === 'ready') {
        dirtySessionViewCacheRef.current.add(conversationId);
        scheduleNativeConversationViewCachePersistence();
      }
      // 尚未完成权威水合的冷打开态可能仅恢复了磁盘旧缓存，不得覆盖服务端列表给出的真实侧栏运行态，避免闪出假转圈与列表跳行。
      if (state.transportState === 'connecting' || state.transportState === 'hydrating' || state.transportState === 'disconnected') return;
      const runtimeState = conversationTreeRuntimeStateFromSession(state);
      setNativeConversationRuntimeStates((current) => (current[conversationId] === runtimeState ? current : { ...current, [conversationId]: runtimeState }));
      const taskRunStatus = taskAgentRunStatusFromSession(state);
      setNativeConversationTaskRunStatuses((current) =>
        current[conversationId] === taskRunStatus
          ? current
          : {
              ...current,
              [conversationId]: taskRunStatus,
            },
      );
    },
    [observeConversationPreload, scheduleNativeConversationViewCachePersistence],
  );

  /** 未含归档的目录快照只刷新活跃会话，保留该任务此前在详情中按需加载的已归档历史。 */
  const mergeActiveTaskChoicesWithLoadedArchived = useCallback((existing: NativeConversationChoicesSnapshot | undefined, incoming: NativeConversationChoicesSnapshot): NativeConversationChoicesSnapshot => {
    const preservedArchived = (existing?.choices ?? []).filter((choice) => choice.archived);
    if (preservedArchived.length === 0) return incoming;
    const incomingIds = new Set(incoming.choices.map((choice) => choice.id));
    const mergedChoices = [...incoming.choices, ...preservedArchived.filter((choice) => !incomingIds.has(choice.id))].sort(compareConversationWorkStartedDesc);
    return {
      ...incoming,
      hasHistory: mergedChoices.length > 0,
      requiresChoice: mergedChoices.length > 0,
      choices: mergedChoices,
      items: mergedChoices,
    };
  }, []);

  useEffect(() => {
    /** 各项目独立接收列表结果，沿用请求序号保护，切换项目不会丢掉其他项目的任务入口。 */
    const client = props.nativeConversationClient;
    if (!client) return;
    /** 范围变化后忽略旧响应，避免删除项目或任务后又写回过期列表。 */
    let cancelled = false;
    for (const projectId of JSON.parse(conversationChoiceScopeSignature) as string[]) {
      const taskIds = snapshotRef.current.tasks.filter((task) => task.projectId === projectId).map((task) => task.id);
      const projectRequestVersion = nativeProjectConversationChoiceLoadCoordinator.begin(projectId);
      /** 已知与响应中新发现的任务共用请求发出时的顺序。 */
      const taskSnapshotVersion = nativeConversationChoiceLoadCoordinator.beginSnapshot(taskIds);
      const taskLoads = taskIds.map((taskId) => ({ taskId, requestVersion: taskSnapshotVersion }));
      setNativeConversationChoiceProjectStates((current) => reuseConversationQueryValue(current, { ...current, [projectId]: beginNativeConversationChoiceTaskLoad(current[projectId]) }));
      setNativeConversationChoiceTaskStates((current) =>
        reuseConversationQueryValue(current, {
          ...current,
          ...Object.fromEntries(taskLoads.map(({ taskId }) => [taskId, beginNativeConversationChoiceTaskLoad(current[taskId])])),
        }),
      );

      void client.loadProjectConversationChoiceGroups(projectId, { includeArchived: false }).then(
        (snapshot) => {
          if (cancelled) return;
          const mergedProjectChoices = nativeProjectConversationChoiceLoadCoordinator.isCurrent(projectId, projectRequestVersion)
            ? nativeProjectConversationChoiceLoadCoordinator.commit(projectId, projectRequestVersion, snapshot.projectChoices)
            : null;
          mergeTaskSummaries(snapshot.tasks);
          for (const taskId of Object.keys(snapshot.taskChoicesByTaskId)) {
            if (!taskLoads.some((entry) => entry.taskId === taskId))
              taskLoads.push({
                taskId,
                requestVersion: taskSnapshotVersion,
              });
          }
          const mergedTaskChoices = taskLoads.flatMap(({ taskId, requestVersion }) => {
            const loaded = snapshot.taskChoicesByTaskId[taskId] ?? {
              taskId,
              projectId,
              hasHistory: false,
              requiresChoice: false,
              choices: [],
              items: [],
            };
            const merged = nativeConversationChoiceLoadCoordinator.commitSnapshot(taskId, requestVersion, loaded);
            return merged ? ([[taskId, merged]] as const) : [];
          });
          if (mergedProjectChoices) setNativeConversationChoicesByProject((current) => ({ ...current, [projectId]: mergedProjectChoices }));
          if (mergedTaskChoices.length > 0) {
            setNativeConversationChoicesByTask((current) => ({
              ...current,
              ...Object.fromEntries(mergedTaskChoices.map(([taskId, choices]) => [taskId, mergeActiveTaskChoicesWithLoadedArchived(current[taskId], choices)])),
            }));
          }
          reconcileNativeConversationProjectionStates([...(mergedProjectChoices?.choices ?? []), ...mergedTaskChoices.flatMap(([, choices]) => choices.choices)]);
          if (mergedProjectChoices) {
            setNativeConversationChoiceProjectStates((current) => reuseConversationQueryValue(current, { ...current, [projectId]: completeNativeConversationChoiceTaskLoad(current[projectId]) }));
          }
          if (mergedTaskChoices.length > 0) {
            setNativeConversationChoiceTaskStates((current) =>
              reuseConversationQueryValue(current, {
                ...current,
                ...Object.fromEntries(mergedTaskChoices.map(([taskId]) => [taskId, completeNativeConversationChoiceTaskLoad(current[taskId])])),
              }),
            );
          }
        },
        (error) => {
          if (cancelled) return;
          /** 同次后台请求失败时，项目和任务草稿共享离线判断。 */
          const offline = isLocalNetworkOffline(error);
          const message = errorToLocalUiMessage(error, errorLanguageRef.current);
          if (nativeProjectConversationChoiceLoadCoordinator.isCurrent(projectId, projectRequestVersion)) {
            setNativeConversationChoiceProjectStates((current) => ({ ...current, [projectId]: failNativeConversationChoiceTaskLoad(current[projectId], message, offline) }));
          }
          setNativeConversationChoiceTaskStates((current) => ({
            ...current,
            ...Object.fromEntries(
              taskLoads
                .filter(({ taskId, requestVersion }) => nativeConversationChoiceLoadCoordinator.isCurrent(taskId, requestVersion))
                .map(({ taskId }) => [taskId, failNativeConversationChoiceTaskLoad(current[taskId], message, offline)]),
            ),
          }));
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, [
    conversationChoiceScopeSignature,
    mergeActiveTaskChoicesWithLoadedArchived,
    mergeTaskSummaries,
    nativeConversationChoiceLoadCoordinator,
    nativeProjectConversationChoiceLoadCoordinator,
    props.nativeConversationClient,
    reconcileNativeConversationProjectionStates,
  ]);

  const reconcileNativeConversationProjectSnapshot = useCallback(
    async (projectId: string): Promise<void> => {
      const client = props.nativeConversationClient;
      if (!client) return;
      const projectRequestVersion = nativeProjectConversationChoiceLoadCoordinator.begin(projectId);
      const trackedProjectTaskIds = new Set<string>(snapshotRef.current.tasks.filter((task) => task.projectId === projectId).map((task) => task.id));
      for (const [taskId, entry] of Object.entries(nativeConversationChoicesByTaskRef.current)) {
        if (entry.projectId === projectId && entry.choices.some((choice) => !choice.archived)) trackedProjectTaskIds.add(taskId);
      }
      /** 校准请求返回前到达的实时结果必须保留，不能在返回后重新分配顺序。 */
      const taskSnapshotVersion = nativeConversationChoiceLoadCoordinator.beginSnapshot([...trackedProjectTaskIds]);
      const loaded = await client.loadProjectConversationChoiceGroups(projectId, { includeArchived: false });
      const projectChoices = nativeProjectConversationChoiceLoadCoordinator.commit(projectId, projectRequestVersion, loaded.projectChoices);
      const taskIdsToReconcile = new Set<string>([...trackedProjectTaskIds, ...Object.keys(loaded.taskChoicesByTaskId)]);
      const taskChoices = [...taskIdsToReconcile].flatMap((taskId) => {
        const incoming = loaded.taskChoicesByTaskId[taskId] ?? {
          taskId,
          projectId,
          hasHistory: false,
          requiresChoice: false,
          choices: [],
          items: [],
        };
        const merged = nativeConversationChoiceLoadCoordinator.commitSnapshot(taskId, taskSnapshotVersion, incoming);
        return merged ? ([[taskId, merged]] as const) : [];
      });

      if (projectChoices) {
        setNativeConversationChoicesByProject((current) => {
          const next = { ...current, [projectId]: projectChoices };
          nativeConversationChoicesByProjectRef.current = next;
          return next;
        });
        setNativeConversationChoiceProjectStates((current) => reuseConversationQueryValue(current, { ...current, [projectId]: completeNativeConversationChoiceTaskLoad(current[projectId]) }));
      }
      if (taskChoices.length > 0) {
        setNativeConversationChoicesByTask((current) => {
          const next = {
            ...current,
            ...Object.fromEntries(taskChoices.map(([taskId, choices]) => [taskId, mergeActiveTaskChoicesWithLoadedArchived(current[taskId], choices)])),
          };
          nativeConversationChoicesByTaskRef.current = next;
          return next;
        });
        setNativeConversationChoiceTaskStates((current) =>
          reuseConversationQueryValue(current, {
            ...current,
            ...Object.fromEntries(taskChoices.map(([taskId]) => [taskId, completeNativeConversationChoiceTaskLoad(current[taskId])])),
          }),
        );
      }
      reconcileNativeConversationProjectionStates([...(projectChoices?.choices ?? []), ...taskChoices.flatMap(([, choices]) => choices.choices)]);
    },
    [mergeActiveTaskChoicesWithLoadedArchived, nativeConversationChoiceLoadCoordinator, nativeProjectConversationChoiceLoadCoordinator, props.nativeConversationClient, reconcileNativeConversationProjectionStates],
  );

  const nativeSessionTaskRecordSource = selectedNativeConversation?.taskId
    ? tasksById.get(selectedNativeConversation.taskId)
    : conversationDraftOpen && taskDetail && (!activeProjectId || taskDetail.projectId === activeProjectId)
      ? taskDetail
      : undefined;
  const nativeSessionTaskRecord = useMemo(() => (nativeSessionTaskRecordSource ? projectTaskModelPushManagementStatus(nativeSessionTaskRecordSource) : undefined), [nativeSessionTaskRecordSource, projectTaskModelPushManagementStatus]);
  const optimisticNativeSessionTaskStatus = nativeSessionTaskRecord ? optimisticTerminalTaskStatuses[nativeSessionTaskRecord.id] : undefined;
  const effectiveNativeSessionTaskRecord = useMemo(
    () => (nativeSessionTaskRecord && optimisticNativeSessionTaskStatus ? { ...nativeSessionTaskRecord, managementStatus: optimisticNativeSessionTaskStatus } : nativeSessionTaskRecord),
    [nativeSessionTaskRecord, optimisticNativeSessionTaskStatus],
  );
  const nativeSessionTaskStatusConfig = effectiveNativeSessionTaskRecord ? activeTaskManagementStatusConfig : null;
  /** 已归档会话、新建会话和任务结束中的操作沿用重新打开入口；未归档原会话可以继续。 */
  const nativeSessionTaskReadOnly = Boolean(
    (selectedNativeConversation?.archived !== false || optimisticNativeSessionTaskStatus) &&
    effectiveNativeSessionTaskRecord &&
    nativeSessionTaskStatusConfig &&
    (resolveTaskManagementStatus(effectiveNativeSessionTaskRecord) === nativeSessionTaskStatusConfig.roles.completedStatusId ||
      resolveTaskManagementStatus(effectiveNativeSessionTaskRecord) === nativeSessionTaskStatusConfig.roles.cancelledStatusId),
  );
  const nativeSessionTask: SessionWorkspaceTask | null = useMemo(
    () => (effectiveNativeSessionTaskRecord ? createSessionWorkspaceTask(effectiveNativeSessionTaskRecord, appShellSettings, appShellSettings.appLanguage) : null),
    [effectiveNativeSessionTaskRecord, appShellSettings],
  );
  const nativeSessionProject = activeProjectId ? projectsById.get(activeProjectId) : undefined;
  const nativeSessionOwner: SessionConversationOwner | undefined = useMemo(
    () =>
      nativeSessionTask
        ? {
            kind: 'task',
            projectId: nativeSessionTask.projectId,
            projectName: nativeSessionProject?.name ?? nativeSessionTask.projectId,
            taskId: nativeSessionTask.id,
            taskTitle: nativeSessionTask.title,
          }
        : nativeSessionProject
          ? { kind: 'project', projectId: nativeSessionProject.id, projectName: nativeSessionProject.name }
          : undefined,
    [nativeSessionProject?.id, nativeSessionProject?.name, nativeSessionTask],
  );
  const nativeSessionChoices = useMemo(
    () => (nativeSessionTask ? (projectedTaskConversationChoices[nativeSessionTask.id] ?? []) : nativeSessionProject ? (nativeConversationChoicesByProject[nativeSessionProject.id]?.choices ?? []) : []),
    [nativeConversationChoicesByProject, nativeSessionProject, nativeSessionTask, projectedTaskConversationChoices],
  );
  const nativeSessionChoiceTaskState = nativeSessionTask ? nativeConversationChoiceTaskStates[nativeSessionTask.id] : nativeSessionProject ? nativeConversationChoiceProjectStates[nativeSessionProject.id] : undefined;
  const nativeLegacyMessages = useMemo(() => {
    const entries: Array<[string, Array<{ id: string; role: string; content: string }>]> = [];
    for (const [sourceConversationId, conversation] of Object.entries(nativeLegacyConversationDetails)) {
      entries.push([sourceConversationId, conversation.messages.map((message) => ({ id: message.id, role: message.role, content: message.content }))]);
    }
    return Object.fromEntries(entries);
  }, [nativeLegacyConversationDetails]);
  const activeTaskManagementStatusLabels = useMemo(() => buildConfiguredTaskManagementStatusLabels(activeTaskManagementStatusConfig, appShellSettings.appLanguage), [activeTaskManagementStatusConfig, appShellSettings.appLanguage]);
  const activeTaskManagementStatusIds = useMemo(() => activeTaskManagementStatusConfig.statuses.map((status) => status.id), [activeTaskManagementStatusConfig.statuses]);
  const taskStatusFilterValues: readonly TaskStatusFilter[] = useMemo(() => ['', 'unfinished', ...activeTaskManagementStatusIds], [activeTaskManagementStatusIds]);
  const selectedTask = conversationDraftOpen ? undefined : taskDetail && (!activeProjectId || taskDetail.projectId === activeProjectId) ? taskDetail : currentProjectTasks[0];
  const selectedTaskConversation = useMemo(() => {
    if (!selectedTask) return undefined;
    const candidatesById = new Map(Object.values(nativeLegacyConversationDetails).map((conversation) => [conversation.id, conversation]));
    return Array.from(candidatesById.values())
      .filter((conversation) => !conversation.archived && conversation.projectId === selectedTask.projectId && conversation.taskId === selectedTask.id)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
  }, [nativeLegacyConversationDetails, selectedTask?.id, selectedTask?.projectId]);
  const visibleTasks = useMemo(
    () =>
      filterVisibleTasks(
        currentProjectTasks.filter((task) => matchesTaskDeadline(task, taskDeadlineFilter, taskDeadlineNow, [activeTaskManagementStatusConfig.roles.completedStatusId, activeTaskManagementStatusConfig.roles.cancelledStatusId])),
        taskSearchQuery,
        taskStatusFilter,
        taskTagFilter,
        {
          completed: activeTaskManagementStatusConfig.roles.completedStatusId,
          cancelled: activeTaskManagementStatusConfig.roles.cancelledStatusId,
        },
      ),
    [activeTaskManagementStatusConfig.roles.cancelledStatusId, activeTaskManagementStatusConfig.roles.completedStatusId, currentProjectTasks, taskSearchQuery, taskStatusFilter, taskTagFilter, taskDeadlineFilter, taskDeadlineNow],
  );

  useEffect(() => {
    selectedTaskConversationRef.current = selectedTaskConversation;
  }, [selectedTaskConversation]);

  /** 选择已有会话会复用目录里的任务。只有任务本身更新时才重算项目和侧栏。 */
  const mergeTaskRecord = useCallback((task: TaskRecord): void => {
    setSnapshot((current) => {
      /** 同一任务的详情与列表共用修订顺序。 */
      const index = current.tasks.findIndex((candidate) => candidate.id === task.id);
      if (index < 0) return { ...current, tasks: [...current.tasks, task] };
      /** 同一对象或过期修订沿用原记录，侧栏可以继续使用已计算的列表。 */
      const merged = mergeTaskProjection(current.tasks[index], task);
      if (merged === current.tasks[index]) return current;
      /** 更新一行时保留任务的原有顺序。 */
      const tasks = [...current.tasks];
      tasks[index] = merged;
      return { ...current, tasks };
    });
    setTaskDetail((current) => (current?.id === task.id ? mergeTaskProjection(current, task) : current));
  }, []);
  return {
    taskQuery,
    taskDeadlineFilter,
    taskDeadlineNow,
    setTaskDeadlineFilter,
    loadTaskPage,
    props,
    actionState,
    activeNavTarget,
    /** 已打开的会话正在恢复时，工作面不应误显示为新会话。 */
    workspaceConversationRestorePending: Boolean(pendingNavigation?.conversationId),
    workspaceRestoreFailure: pendingNavigation && !workspaceRestoreRetryable ? workspaceRestoreFailure : undefined,
    activeProjectId,
    activeProjectIdRef,
    activeProjectSection,
    activeTaskManagementStatusConfig,
    activeTaskManagementStatusIds,
    activeTaskManagementStatusLabels,
    activeTaskTableColumns,
    appShellSettings,
    appShellSettingsRef,
    archivedConversationLoadState,
    archivedConversationError,
    archivedConversationRefreshPromiseRef,
    archivedConversations,
    archivedProjects,
    automaticUpdateIndicator,
    codeWorkspaceCopy,
    codeWorkspacePreferenceTimerRef,
    codexConfigImportError,
    codexConfigImportLoading,
    codexConfigImportPreview,
    codexConfigImportResult,
    codexUsageRevision,
    confirmingGitOperationBusy,
    conversationDraftOpen,
    conversationDrawer,
    conversationNotificationRef,
    creatingGitConfirmationBusy,
    creatingProjectBusy,
    creatingTaskBusy,
    currentProjectTasks,
    currentTaskConversationChoices,
    dataPortabilityStatusCopy,
    executingGitOperationBusy,
    externalApiKeyInput,
    firstProjectId,
    genericShellCriticalConfirmed,
    genericShellRisk,
    gitBaseRef,
    gitBranchName,
    gitCommitMessage,
    gitConfirmation,
    gitDiff,
    gitDiffCopy,
    gitHunkDecisions,
    homeSectionStates,
    setHomeRefreshRevision,
    gitOperationStatus,
    gitRemote,
    gitRollbackRef,
    gitStashRef,
    gitSwitchBranchName,
    gitTargetRef,
    latestConversationContentVisible,
    latestContentVisibleConversations,
    pendingConversationDestination,
    loadTaskBoard,
    loadingDiffBusy,
    loadingRuntimeBusy,
    loadingTemplatesBusy,
    localizedGenericShellRisk,
    mergeTaskRecord,
    nativeConversationChoiceLoadCoordinator,
    nativeConversationChoiceTaskStates,
    nativeConversationChoicesByProjectRef,
    nativeConversationChoicesByTask,
    nativeConversationChoices,
    nativeConversationChoicesByTaskRef,
    nativeConversationGroups,
    nativeConversationHotCacheRef,
    observeConversationPreload,
    prioritizeConversation,
    tasksById,
    nativeConversationStartState,
    setNativeConversationStartState,
    nativeConversationRuntimeStates,
    nativeConversationStartEnvelopeManager,
    nativeConversationStatusSyncState,
    nativeConversationTaskRunStatuses,
    nativeLegacyMessageError,
    nativeLegacyMessageLoadState,
    nativeLegacyMessages,
    nativeProjectConversationChoiceLoadCoordinator,
    nativeSessionChoiceTaskState,
    nativeSessionChoices,
    nativeSessionOwner,
    nativeSessionTask,
    nativeSessionTaskReadOnly,
    newConversationFocusRequest,
    optimisticTerminalTaskStatuses,
    pendingTaskStatuses,
    orderedProjects,
    patchExportStatus,
    patchProjectConfigForm,
    patchProjectEditForm,
    pendingProjectDeleteId,
    pendingRealtimeNativeConversationRefreshIdsRef,
    pendingRealtimeTaskRefreshIdsRef,
    pendingSourceWorkspaceLeaveCancelRef,
    pendingSourceWorkspaceLeaveRef,
    pendingTaskTableLayoutLeaveCancelRef,
    pendingTaskTableLayoutLeaveRef,
    pendingWorkspaceLeaveKindRef,
    persistedTaskTableColumns,
    projectCodeWorkspaceMode,
    projectConfig,
    projectConfigCopy,
    projectConfigForm,
    projectConversationStartEnvelopeManager,
    projectCreateDialogOpen,
    projectCreateError,
    projectCreateForm,
    projectCreateReturnFocusRef,
    projectCreationReady,
    projectDatabaseSecret,
    projectDetail,
    projectDirectoryChoosing,
    projectEditCopy,
    projectEditForm,
    projectPanel,
    projectSharedWritablePaths,
    projectSidebarCommittedWidthRef,
    projectSidebarDragCleanupRef,
    projectSidebarPreferredWidth,
    projectSidebarResizing,
    projectSidebarViewportWidth,
    projectSourceWorkspaceRef,
    globalAgentSettingsRef,
    globalAgentSettingsDirty,
    setGlobalAgentSettingsDirty,
    projectTaskModelPushManagementStatus,
    projectWorkspaceConfigStatus,
    projectWorkspaceConfigError,
    projectedRuntimeLogOutput,
    projectedTaskConversationChoices,
    reconcileNativeConversationProjectSnapshot,
    reconcileNativeConversationProjectionStates,
    reloadProjects,
    recordNativeConversationRuntimeState,
    recoveringConflictAiStartsRef,
    recoveringNativeConversationStartsRef,
    releaseStatus,
    releaseLoadState,
    setReleaseLoadRevision,
    releaseUpdateBusy,
    releaseUpdateCheckState,
    releaseUpdateStatus,
    repeatRealtimeNativeConversationRefreshIdsRef,
    requestWorkspaceLeaveRef,
    restoringArchivedConversationId,
    runtime,
    runtimeAdapterChecks,
    runtimeAdapters,
    runtimeConfirmation,
    runtimeConfirmationCommand,
    runtimeConfirmationStatusCopy,
    runtimeFavoriteOnly,
    runtimeGenericShellCommand,
    runtimeGenericShellCriticalConfirmation,
    runtimeInput,
    runtimeLogCopyStatusCopy,
    runtimeLogExportStatusCopy,
    runtimeLogSearchQuery,
    runtimeLogs,
    runtimeLogsCollapsed,
    runtimeSearchQuery,
    runtimeSessions,
    runtimeSettings,
    runtimeShowArchived,
    runtimeStatus,
    runtimeTaskIdentityRef,
    saveTaskTableLayoutThenLeaveRef,
    secondaryDrawerCopy,
    securityAuditLogs,
    securitySecrets,
    selectNoResults,
    selectSearchPlaceholder,
    selectedNativeConversation,
    selectedNativeConversationId,
    selectedNativeConversationIdRef,
    selectedNativeConversationPresentation,
    selectedProject,
    selectedTaskConversationRef,
    selectedTaskIds,
    selectedTaskModelPushOperation,
    selectedTaskModelPushOptimisticState,
    sessionWorkspaceCopy,
    setActionState,
    setActiveNavTarget,
    setActiveProjectSection,
    setAppShellSettings,
    setArchivedConversationLoadState,
    setArchivedConversations,
    loadArchivedConversations,
    setArchivedProjects,
    setCodexConfigImportError,
    setCodexConfigImportLoading,
    setCodexConfigImportPreview,
    setCodexConfigImportResult,
    setCodexUsageRevision,
    setConversationDraftOpen,
    setConversationDrawer,
    setDataPortabilityStatus,
    setExternalApiKeyInput,
    setFocusedArchivedConversation,
    setGitBaseRef,
    setGitBranchName,
    setGitCommitMessage,
    setGitConfirmation,
    setGitDiff,
    setGitHunkDecisions,
    setGitOperationStatus,
    setGitRemote,
    setGitRollbackRef,
    setGitStashRef,
    setGitSwitchBranchName,
    setGitTargetRef,
    setLatestConversationContentVisible,
    setLocalError,
    setNativeConversationChoiceProjectStates,
    setNativeConversationChoiceTaskStates,
    setNativeConversationChoicesByProject,
    setNativeConversationChoicesByTask,
    setNativeConversationRuntimeStates,
    setNativeConversationStatusSyncState,
    setNativeLegacyConversationDetails,
    setNativeLegacyMessageError,
    setNativeLegacyMessageLoadState,
    setNewConversationFocusRequest,
    setOptimisticTerminalTaskStatuses,
    setPendingTaskStatuses,
    setPatchExportStatus,
    setPendingProjectDeleteId,
    setProjectGitOpen,
    projectGitOpen,
    setProjectConfig,
    setProjectConfigForm,
    setProjectCreateDialogOpen,
    setProjectCreateError,
    setProjectCreateForm,
    setProjectDetail,
    setProjectDirectoryChoosing,
    setProjectEditForm,
    setProjectPanel,
    setProjectSharedWritablePaths,
    setProjectSidebarPreferredWidth,
    setProjectSidebarResizing,
    setProjectWorkspaceConfigError,
    setProjectWorkspaceConfigStatus,
    setReleaseStatus,
    setReleaseUpdateCheckState,
    setReleaseUpdateStatus,
    setRestoringArchivedConversationId,
    setRuntimeAdapterChecks,
    setRuntimeAdapters,
    setRuntimeConfirmation,
    setRuntimeConfirmationCommand,
    setRuntimeConfirmationStatus,
    setRuntimeFavoriteOnly,
    setRuntimeGenericShellCommand,
    setRuntimeGenericShellCriticalConfirmation,
    setRuntimeInput,
    setRuntimeLogCopyStatus,
    setRuntimeLogExportStatus,
    setRuntimeLogSearchQuery,
    setRuntimeLogs,
    setRuntimeLogsCollapsed,
    setRuntimeSearchQuery,
    setRuntimeSessions,
    setRuntimeSettings,
    setRuntimeShowArchived,
    setRuntimeStatus,
    setSecurityAuditLogs,
    setSecuritySecrets,
    setSelectedNativeConversationId,
    setPendingConversationDestination,
    setSelectedNativeConversationPresentation,
    setSelectedTaskIds,
    setSettingsCategory,
    goBackSettings,
    settingsHistory,
    setSnapshot,
    setSourceWorkspaceDirty,
    setSourceWorkspaceLeaveDialogOpen,
    setSourceWorkspaceSaveBusy,
    setStorageRecoveryFault,
    setTaskBoardSnapshots,
    setTaskBulkActionStatus,
    setSessionDrawerTarget,
    setTaskConversationReopenState,
    setTaskCreateError,
    setTaskCreateForm,
    setTaskCreateModalOpen,
    setTaskDeleteDialogTaskId,
    setTaskDetail,
    setTaskDetailPaneTaskId,
    setTaskDetailPresentation,
    setTaskEvents,
    setTaskGitDeliveryRevision,
    setTaskGitMergeTaskId,
    setTaskGitReviewState,
    setTaskManagementStatusReplacements,
    setTaskModelPushAnnouncement,
    setTaskModelPushCapabilities,
    setTaskModelPushError,
    setTaskModelPushEntry,
    setTaskModelPushForm,
    setTaskModelPushRefreshingRepositoryId,
    setTaskModelPushRuntimeCapabilities,
    setTaskModelPushStatus,
    setTaskModelPushTaskId,
    setTaskSearchQuery,
    setTaskTableLayoutDraft,
    taskTableLayoutDraftRef,
    setTaskTableLayoutLeaveDialogOpen,
    setTaskTableLayoutSaveBusy,
    setTaskTagFilter,
    setTaskTemplates,
    setTaskTerminalCleanupConfirmation,
    setTelegramAllowedUserIdsInput,
    setTelegramNotificationChatIdsInput,
    setTelegramNotificationSettings,
    setTelegramPollingStatus,
    setTelegramSecuritySettings,
    setTelegramTestStatus,
    setTelegramTokenInput,
    setProjectCommandsProjectId,
    setZeusWindowForeground,
    settingsCategory,
    settingsWorkspaceCopy,
    snapshot,
    sourceWorkspaceDirty,
    sourceWorkspaceTarget,
    setSourceWorkspaceTarget,
    sourceWorkspaceLeaveDialogOpen,
    sourceWorkspaceSaveBusy,
    storageRecoveryFault,
    taskBoardLoadState,
    taskBoardSnapshots,
    taskBulkActionStatus,
    sessionDrawerReady,
    sessionDrawerTarget,
    taskConversationReopenState,
    taskCreateError,
    taskCreateForm,
    digitalTeamTask,
    setDigitalTeamTask,
    digitalTeamEntrySelection,
    setDigitalTeamEntrySelection,
    taskCreateTeamId,
    setTaskCreateTeamId,
    taskCreateModalOpen,
    taskCreateReturnFocusRef,
    taskCreateTitleInputRef,
    taskCreationIdentityRef,
    taskDeleteDialogTaskId,
    taskDetail,
    taskDetailPaneTaskId,
    taskDetailPaneTaskIdRef,
    taskDetailPresentation,
    taskEvents,
    taskGitDeliveryChangedRef,
    taskGitDeliveryConversationRef,
    taskGitDeliveryRevision,
    taskGitMergeTaskId,
    taskGitReviewState,
    taskLocalVersionTransitionsRef,
    taskManagementStatusReplacements,
    taskModelPushAnnouncement,
    taskModelPushCapabilities,
    taskModelPushCapabilityRequestRef,
    taskModelPushDeferredDispatchingTaskIdsRef,
    taskModelPushDispatchingTaskIdsRef,
    taskModelPushEnvelopeRef,
    taskModelPushError,
    taskModelPushEntry,
    taskModelPushEntryRef,
    taskModelPushForm,
    taskModelPushNavigationRef,
    taskModelPushPendingByTask,
    taskModelPushPendingByTaskRef,
    taskModelPushRefreshingRepositoryId,
    taskModelPushRuntimeCapabilities,
    taskModelPushStatus,
    taskModelPushTaskId,
    taskMutationQueuesRef,
    taskPageViewMode,
    taskSearchQuery,
    taskStatusFilter,
    taskStatusFilterValues,
    taskTableLayoutDirty,
    taskTableLayoutLeaveDialogOpen,
    taskTableLayoutSaveBusy,
    taskTagFilter,
    taskTemplates,
    taskTerminalCleanupConfirmation,
    taskWorkspaceCopy,
    telegramAllowedUserIdsInput,
    telegramNotificationChatIdsInput,
    telegramNotificationSettings,
    telegramPollingLogs,
    telegramPollingStatus,
    telegramSecuritySettings,
    telegramTestStatus,
    telegramTokenInput,
    templateTaskIdentityRef,
    uiCopy,
    updateTaskModelPushPendingByTask,
    updatingTaskBusy,
    visibleTasks,
    projectCommandsProjectId,
    workspaceScrollRef,
    zeusWindowForeground,
  };
}

export type WorkspaceQueryState = ReturnType<typeof useWorkspaceQueryState>;

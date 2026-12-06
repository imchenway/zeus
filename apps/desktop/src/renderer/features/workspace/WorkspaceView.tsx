import { ProjectSourceWorktreeSelect } from '../../code/ProjectSourceWorktreeSelect.js';
import { ProjectTerminalPanel } from '../runtime/ProjectTerminalPanel.js';
import { WorkspaceSearch, type WorkspaceSearchOrigin } from '../../code/WorkspaceSearch.js';
import { HugeiconsIcon } from '../../ui/HugeiconsIcon.js';
import type { ProjectGitWorkbenchSnapshot } from '../git/gitContracts.js';
import type { ProjectSourceWorkspaceHandle } from '../../code/ProjectSourceWorkspace.js';
import type { GitBranchComparisonEditor, GitBranchComparisonTarget, GitSourceEditorTarget } from '../../git/gitWorkbenchTypes.js';
import { isMacOSPlatform, platformShortcutLabel } from '../../platform.js';
import { toolPages } from '../../tooling/index.js';
import { compareConversationWorkStartedDesc, faultReportContext, temporaryWorkspaceId, type CommandRun } from '@zeus/shared';
import { filterOutAttachedSideConversations } from '../../session/sideQuestionContext.js';
import { MotionPresence } from '../../ui/MotionPresence.js';
import { SettingsSaveStatus, useSettingsAutosave, type SettingsSaveState } from '../../settings/useSettingsAutosave.js';
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText';
import type { UpdateAppShellSettingsRequest } from '../settings/settingsContracts.js';
import type { ProjectSourceContentMatch, SidebarConversationFilters } from '@zeus/shared';
import { reportApplicationError, setApplicationErrorContext, VisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';
import { RuntimeXtermPane } from '../runtime/RuntimeXtermPane.js';
import { handleInlineRailKeyboardNavigation } from './workspaceSupport.js';
import { useModelSetup, type TaskModelSetupContext } from '../../settings/useModelSetup.js';
import { MagnifyingGlassIcon as MagnifyingGlass } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { GearSixIcon } from '@phosphor-icons/react/dist/csr/GearSix';
import type { Icon } from '@phosphor-icons/react';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/dist/csr/SlidersHorizontal';
import { ChartBarIcon } from '@phosphor-icons/react/dist/csr/ChartBar';
import { BrainIcon } from '@phosphor-icons/react/dist/csr/Brain';
import { ListChecksIcon } from '@phosphor-icons/react/dist/csr/ListChecks';
import { PlugsConnectedIcon } from '@phosphor-icons/react/dist/csr/PlugsConnected';
import { CubeIcon } from '@phosphor-icons/react/dist/csr/Cube';
import { BrowserIcon } from '@phosphor-icons/react/dist/csr/Browser';
import { GlobeIcon } from '@phosphor-icons/react/dist/csr/Globe';
import { ChatCircleDotsIcon } from '@phosphor-icons/react/dist/csr/ChatCircleDots';
import { PuzzlePieceIcon } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { TerminalIcon } from '@phosphor-icons/react/dist/csr/Terminal';
import { ArrowCircleUpIcon } from '@phosphor-icons/react/dist/csr/ArrowCircleUp';
import { ArrowUUpLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowUUpLeft';
import { DatabaseIcon } from '@phosphor-icons/react/dist/csr/Database';
import { type CSSProperties, lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ProjectToolsWorkspace } from './ProjectToolsWorkspace.js';
import type { ProjectRecord, TaskTableColumnPreferences } from '../../apiClient.js';
import { openAutomaticUpdateIndicatorInMain } from '../../appShellBridge.js';
import { conversationDisplayTitle } from '../../session/conversationDisplayTitle.js';
import { NotificationCenter } from '../notifications/NotificationCenter.js';
import { useNotifications } from '../notifications/useNotifications.js';
import type { NativeConversationChoice } from '../../session/sessionTypes.js';
import { TaskGitReviewModal } from '../../task/TaskGitReviewModal.js';
import { persistPendingConflictAiStart, TaskGitMergeModal } from '../../task/TaskGitMergeModal.js';
import { TaskModelPushModal } from '../../task/TaskModelPushModal.js';
import { TaskWorkspace } from '../../task/TaskWorkspace.js';
import { ZentaoImportModal } from '../../task/ZentaoSyncModal.js';
import { useZentaoInstances } from '../../task/useZentaoInstances.js';
import { SettingsPagination, settingsPage, settingsPageSize } from '../../settings/SettingsPagination.js';
import { defaultTaskTableEnumSortOrders, normalizeTaskTableEnumSortOrders } from '../../task/taskWorkspaceModel.js';
import { ZeusSelect } from '../../ZeusSelect.js';
import { Button } from '../../ui/Button.js';
import { ResourceLoading } from '../../ui/ResourceLoading.js';
import { ModalPortal } from '../../ui/ModalPortal.js';
import { GitDeliveryCommandRunContext } from '../../git/GitDeliveryProgress.js';
import { taskAgentRunStatusLabels } from '../../task/TaskRunStatusChip.js';
import { WorkspaceDrawer } from '../../ui/WorkspaceDrawer.js';
import { AutomaticUpdateIndicatorButton, formatRuntimeAdapterDetectionFacts, InlineRecoveryPrompt, ProjectCreateDialog, ProjectStartGuide, ProjectWorkspaceNavigation, SidebarNav } from './WorkspaceChrome.js';
import { GENERIC_SHELL_CRITICAL_CONFIRMATION_PHRASE } from './workspaceFormatters.js';
import {
  controlBusyProps,
  executionHostSupportsConversationSource,
  formatArchivedConversationDate,
  formatConfiguredTaskManagementStatus,
  formatReleaseArtifactKind,
  formatReleaseAutoUpdateLabel,
  formatReleasePresenceStatus,
  formatReleaseUpdateChannel,
  formatReleaseUpdateLabel,
  formatReleaseUpdateReason,
  formatReleaseWaitingForItems,
  formatRuntimeSessionStatus,
  formatRuntimeAdapterDisplayName,
  NativeSettingsPane,
  PROJECT_SIDEBAR_MIN_WIDTH,
  type SettingsCategory,
  TaskCreateModal,
  TaskDeleteRelationshipDialog,
  TaskEnumOrderEditor,
  taskHierarchyDepth,
  TaskTableLayoutDecisionDialog,
  isTaskModelPushOriginCurrent,
} from './workspaceSupport.js';
import { WorktreeCleanupConfirmDialog } from '../../ui/WorktreeCleanupConfirmDialog.js';
import type { WorkspaceQueryState } from './useWorkspaceQueryState.js';
import type { WorkspaceDomainActions } from './useWorkspaceDomainActions.js';
import type { WorkspaceOperations } from './useWorkspaceOperations.js';

/** 模型接入状态留在首页，设置和对话框只在打开时加载。 */
const ModelSetupDialog = lazy(() => import('../../settings/ModelSetup.js').then((module) => ({ default: module.ModelSetupDialog })));
/** 账户设置与接入对话框复用同一按需模块。 */
const CodexAccountSettings = lazy(() => import('../../settings/ModelSetup.js').then((module) => ({ default: module.CodexAccountSettings })));
/** Copilot 设置按需载入，避免常驻工作面启动账号查询。 */
/** 模型供应商页复用原生账号区块。 */
const GrokAccountSettings = lazy(() => import('../../settings/GrokAccountSettings.js').then((module) => ({ default: module.GrokAccountSettings })));
const AntigravityAccountSettings = lazy(() => import('../../settings/AntigravityAccountSettings.js').then((module) => ({ default: module.AntigravityAccountSettings })));
const CopilotAccountSettings = lazy(() => import('../../settings/CopilotAccountSettings.js').then((module) => ({ default: module.CopilotAccountSettings })));
/** GlobalAgentSettingsPane 仅在对应页面打开时加载。 */
const GlobalAgentSettingsPane = lazy(() => import('../../settings/GlobalAgentSettingsPane.js').then((module) => ({ default: module.GlobalAgentSettingsPane })));
/** TerminalSettingsPane 仅在对应页面打开时加载。 */
const TerminalSettingsPane = lazy(() => import('../../settings/TerminalSettingsPane.js').then((module) => ({ default: module.TerminalSettingsPane })));
/** BrowserSettingsPane 仅在对应页面打开时加载。 */
const BrowserSettingsPane = lazy(() => import('../../settings/BrowserSettingsPane.js').then((module) => ({ default: module.BrowserSettingsPane })));
/** GeneralSettingsPane 仅在对应页面打开时加载。 */
const GeneralSettingsPane = lazy(() => import('../../settings/GeneralSettingsPane.js').then((module) => ({ default: module.GeneralSettingsPane })));
/** NetworkSettingsPane 仅在对应页面打开时加载。 */
const NetworkSettingsPane = lazy(() => import('../../settings/NetworkSettingsPane.js').then((module) => ({ default: module.NetworkSettingsPane })));
/** ModelConnectionsSettingsPane 仅在对应页面打开时加载。 */
const ModelConnectionsSettingsPane = lazy(() => import('../../settings/ModelConnectionsSettingsPane.js').then((module) => ({ default: module.ModelConnectionsSettingsPane })));
/** ZentaoSettingsPane 仅在对应页面打开时加载。 */
const ZentaoSettingsPane = lazy(() => import('../../settings/ZentaoSettingsPane.js').then((module) => ({ default: module.ZentaoSettingsPane })));
/** CodexUsageSettingsPane 仅在对应页面打开时加载。 */
const CodexUsageSettingsPane = lazy(() => import('../../settings/CodexUsageSettingsPane.js').then((module) => ({ default: module.CodexUsageSettingsPane })));
/** MemorySettingsPane 仅在对应页面打开时加载。 */
const MemorySettingsPane = lazy(() => import('../memory/MemorySettingsPane.js').then((module) => ({ default: module.MemorySettingsPane })));
/** ImRobotSettingsPane 仅在对应页面打开时加载。 */
const ImRobotSettingsPane = lazy(() => import('../telegram/ImRobotSettingsPane.js').then((module) => ({ default: module.ImRobotSettingsPane })));
/** CommandCenterPanel 仅在对应页面打开时加载。 */
const CommandCenterPanel = lazy(() => import('../../CommandCenterPanel.js').then((module) => ({ default: module.CommandCenterPanel })));
/** 通知、项目入口和交付记录共用同一项目命令弹窗。 */
const ProjectCommandDialog = lazy(() => import('../../CommandCenterPanel.js').then((module) => ({ default: module.ProjectCommandDialog })));
/** DigitalEmployeeTemplatesSettings 仅在对应页面打开时加载。 */
const DigitalEmployeeTemplatesSettings = lazy(() => import('../digital-employees/DigitalEmployeeTemplatesSettings.js').then((module) => ({ default: module.DigitalEmployeeTemplatesSettings })));
/** CodexConfigImportSettings 仅在对应页面打开时加载。 */
const CodexConfigImportSettings = lazy(() => import('../../settings/CodexConfigImportSettings.js').then((module) => ({ default: module.CodexConfigImportSettings })));
/** CodexRemoteControlSettings 仅在对应页面打开时加载。 */
const CodexRemoteControlSettings = lazy(() => import('../../settings/CodexRemoteControlSettings.js').then((module) => ({ default: module.CodexRemoteControlSettings })));
/** 移动设备设置仅在运行时设置页面打开时加载。 */
const MobileDeviceSettings = lazy(() => import('../../settings/MobileDeviceSettings.js').then((module) => ({ default: module.MobileDeviceSettings })));
/** TaskManagementStatusEditor 仅在对应页面打开时加载。 */
const TaskManagementStatusEditor = lazy(() => import('../../settings/TaskManagementStatusEditor.js').then((module) => ({ default: module.TaskManagementStatusEditor })));

/** 源码整页继续使用现有编辑器，首次打开时加载。 */
const ProjectSourceWorkspace = lazy(() => import('../../code/ProjectSourceWorkspace.js').then((module) => ({ default: module.ProjectSourceWorkspace })));

/** 工作区统一保留按需加载边界，模块就绪前不显示瞬时文字占位。 */
export function WorkspaceView(input: { state: WorkspaceQueryState; domainActions: WorkspaceDomainActions; operations: WorkspaceOperations }) {
  const [settingsSearchQuery, setSettingsSearchQuery] = useState('');
  const [pendingGlobalTask, setPendingGlobalTask] = useState<{ taskId: string; projectId: string; presentation?: 'full_page' } | null>(null);
  /** 全局和项目搜索共同保留目标行列，等待源码工作区就绪后打开。 */
  const [pendingGlobalSource, setPendingGlobalSource] = useState<{ projectId: string; relativePath: string; line: number; column?: number } | null>(null);
  /** 一次编辑一个字段，新增字段无需继续拉长页面。 */
  const [taskField, setTaskField] = useState<'status' | 'priority' | 'runStatus'>('status');
  const [zentaoImportOpen, setZentaoImportOpen] = useState(false);
  const { state, domainActions, operations } = input;
  /** 创建和导入入口共用服务端验证的实例，不按是否保存密码猜测登录。 */
  const zentaoInstances = useZentaoInstances(state.props.commandClient);
  useEffect(() => {
    if (state.taskCreateForm.zentao && !zentaoInstances.some((instance) => instance.id === state.taskCreateForm.zentao?.instanceId)) state.setTaskCreateForm((current) => ({ ...current, zentao: undefined }));
  }, [zentaoInstances, state.taskCreateForm.zentao?.instanceId, state.setTaskCreateForm]);
  /** 通知和交付时间线打开同一命令详情，底层会话保留原位置。 */
  const [commandRunTarget, setCommandRunTarget] = useState<Pick<CommandRun, 'id' | 'projectId'> | null>(null);
  /** 详情组件回传真实可见身份，加载失败或关闭不会提前已读。 */
  const [visibleNotificationCommandRun, setVisibleNotificationCommandRun] = useState<CommandRun | null>(null);
  /** 项目以当前目录为准，删除后不继续展示可操作详情。 */
  const commandRunProject = state.snapshot.projects.find((project) => project.id === commandRunTarget?.projectId);
  /** 进入会话后通知状态仍驻留，等待准确正文可见再确认已读。 */
  const notifications = useNotifications({
    client: state.props.commandClient ?? null,
    subscribe: state.props.onSubscribeRealtimeEvents,
    language: state.appShellSettings.appLanguage,
    visibleConversations: state.latestContentVisibleConversations,
    contentVisible: state.zeusWindowForeground && state.nativeConversationStatusSyncState === 'connected',
    onOpenConversation: domainActions.openConversationById,
    visibleTaskId: state.taskDetail && state.taskDetail.id === state.taskDetailPaneTaskId ? state.taskDetail.id : null,
    visibleTaskProjectId: state.taskDetail?.projectId ?? null,
    taskContentVisible: state.zeusWindowForeground && state.activeNavTarget === 'projects' && state.activeProjectSection === 'tasks' && state.activeProjectId === state.taskDetail?.projectId,
    onOpenTask: async (item) => {
      /** 点击时重新核对任务及项目，已删除或移动的记录不误导航。 */
      const client = state.props.nativeConversationClient?.tasks;
      if (!client) throw new Error('任务服务尚未连接。');
      const task = await client.loadTask(item.taskId);
      if (!state.snapshot.projects.some((project) => project.id === task.projectId)) throw new Error('任务所属项目不可用。');
      openSearchedTask(task.id, task.projectId);
    },
    visibleCommandRun: visibleNotificationCommandRun,
    commandContentVisible: state.zeusWindowForeground && Boolean(commandRunTarget && commandRunProject),
    /** 只叠加原详情弹窗，同一已打开执行保留真实可见回执。 */
    onOpenCommand: async (item) => {
      if (!state.props.commandClient) throw new Error('命令服务尚未连接。');
      if (!state.snapshot.projects.some((project) => project.id === item.projectId)) throw new Error('命令所属项目不可用。');
      setCommandRunTarget(item);
    },
  });
  useEffect(
    () =>
      window.zeus?.onOpenTaskNotification?.((target) => {
        if (!target.taskId || !target.projectId) {
          window.dispatchEvent(new Event('zeus:task-reminders:show'));
          return;
        }
        // 系统点击复用通知列表中的准确身份，成功显示详情后再确认。
        void (async () => {
          const client = state.props.nativeConversationClient?.tasks;
          if (!client) return;
          let cursor: string | undefined;
          do {
            const page = await client.loadTaskReminders(cursor);
            const item = page.items.find((entry) => entry.id === target.reminderId);
            if (item) {
              await notifications.open({ ...item, source: 'task' });
              return;
            }
            cursor = page.nextCursor ?? undefined;
          } while (cursor);
          openSearchedTask(target.taskId!, target.projectId!);
        })().catch(() => window.dispatchEvent(new Event('zeus:task-reminders:show')));
      }),
    [state.props.nativeConversationClient, notifications],
  );
  const {
    actionState,
    activeNavTarget,
    activeProjectId,
    activeProjectSection,
    activeTaskManagementStatusConfig,
    activeTaskManagementStatusLabels,
    activeTaskTableColumns,
    appShellSettings,
    archivedConversationError,
    archivedConversationLoadState,
    archivedConversations,
    automaticUpdateIndicator,
    codexConfigImportError,
    codexConfigImportLoading,
    codexConfigImportPreview,
    codexConfigImportResult,
    codexUsageRevision,
    conversationDrawer,
    creatingProjectBusy,
    creatingTaskBusy,
    currentProjectTasks,
    currentTaskConversationChoices,
    dataPortabilityStatusCopy,
    genericShellCriticalConfirmed,
    genericShellRisk,
    gitDiffCopy,
    homeSectionStates,
    setHomeRefreshRevision,
    loadTaskBoard,
    loadingDiffBusy,
    loadingRuntimeBusy,
    loadingTemplatesBusy,
    localizedGenericShellRisk,
    mergeTaskRecord,
    nativeConversationGroups,
    nativeConversationRuntimeStates,
    nativeConversationStatusSyncState,
    nativeConversationTaskRunStatuses,
    orderedProjects,
    pendingProjectDeleteId,
    projectCodeWorkspaceMode,
    projectCreateDialogOpen,
    projectCreateError,
    projectCreateForm,
    projectCreationReady,
    projectDetail,
    projectDirectoryChoosing,
    projectSidebarResizing,
    projectSourceWorkspaceRef,
    sourceWorkspaceTarget,
    globalAgentSettingsRef,
    globalAgentSettingsDirty,
    setGlobalAgentSettingsDirty,
    requestWorkspaceLeaveRef,
    projectedRuntimeLogOutput,
    props,
    releaseStatus,
    releaseLoadState,
    setReleaseLoadRevision,
    releaseUpdateBusy,
    releaseUpdateCheckState,
    releaseUpdateStatus,
    restoringArchivedConversationId,
    runtime,
    runtimeAdapterChecks,
    runtimeAdapters,
    runtimeConfirmation,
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
    runtimeShowArchived,
    runtimeStatus,
    secondaryDrawerCopy,
    selectedNativeConversation,
    selectedNativeConversationId,
    selectedProject,
    selectedTaskIds,
    sessionWorkspaceCopy,
    setAppShellSettings,
    setConversationDrawer,
    setPendingProjectDeleteId,
    setProjectCreateError,
    setProjectCreateForm,
    setRuntimeConfirmation,
    setRuntimeConfirmationCommand,
    setRuntimeConfirmationStatus,
    setRuntimeFavoriteOnly,
    setRuntimeGenericShellCommand,
    setRuntimeGenericShellCriticalConfirmation,
    setRuntimeInput,
    setRuntimeLogSearchQuery,
    setRuntimeLogsCollapsed,
    setRuntimeSearchQuery,
    setRuntimeShowArchived,
    setSettingsCategory,
    goBackSettings,
    settingsHistory,
    setSourceWorkspaceDirty,
    setSessionDrawerTarget,
    setTaskCreateForm,
    setTaskDeleteDialogTaskId,
    setTaskGitMergeTaskId,
    setTaskModelPushForm,
    setTaskSearchQuery,
    setTaskTableLayoutDraft,
    setTaskTagFilter,
    settingsCategory,
    settingsWorkspaceCopy,
    snapshot,
    taskQuery,
    loadTaskPage,
    sourceWorkspaceLeaveDialogOpen,
    sourceWorkspaceSaveBusy,
    storageRecoveryFault,
    taskBoardLoadState,
    taskBoardSnapshots,
    taskBulkActionStatus,
    sessionDrawerReady,
    sessionDrawerTarget,
    taskCreateError,
    taskCreateForm,
    taskCreateModalOpen,
    taskCreateTitleInputRef,
    taskDeleteDialogTaskId,
    taskDetailPaneTaskId,
    taskDetailPresentation,
    taskGitDeliveryRevision,
    taskGitDeliveryChangedRef,
    taskGitMergeTaskId,
    taskGitReviewState,
    taskModelPushAnnouncement,
    taskModelPushCapabilities,
    taskModelPushError,
    taskModelPushEntry,
    taskModelPushForm,
    taskModelPushRefreshingRepositoryId,
    taskModelPushRuntimeCapabilities,
    taskModelPushStatus,
    taskModelPushTaskId,
    taskPageViewMode,
    taskSearchQuery,
    taskStatusFilter,
    taskStatusFilterValues,
    taskTableLayoutDirty,
    taskTableLayoutSaveBusy,
    taskTableLayoutLeaveDialogOpen,
    taskTagFilter,
    taskTemplates,
    taskTerminalCleanupConfirmation,
    pendingTaskStatuses,
    taskWorkspaceCopy,
    uiCopy,
    updatingTaskBusy,
    visibleTasks,
    projectGitOpen,
    projectCommandsProjectId,
    setProjectCommandsProjectId,
    workspaceScrollRef,
  } = state;
  /** 错误入队时固定当前工作面身份，不采集标题、正文或文件内容。 */
  useEffect(() => {
    const projectVisible = activeNavTarget === 'projects' || activeNavTarget === 'conversations';
    const conversation = state.latestConversationContentVisible || (sessionDrawerTarget && sessionDrawerReady) ? selectedNativeConversation : undefined;
    return setApplicationErrorContext({
      ...faultReportContext(conversation),
      view: activeNavTarget,
      projectId: conversation?.projectId ?? (projectVisible ? activeProjectId : undefined),
      taskId: conversation?.taskId ?? (projectVisible && activeProjectSection === 'tasks' && state.taskDetail?.id === taskDetailPaneTaskId ? taskDetailPaneTaskId : undefined),
      conversationId: conversation?.id,
    });
  }, [activeNavTarget, activeProjectId, activeProjectSection, selectedNativeConversation, sessionDrawerTarget, sessionDrawerReady, state.latestConversationContentVisible, state.taskDetail?.id, taskDetailPaneTaskId]);
  const {
    addTaskCreateAttachments,
    applyThirdPartyTaskExtract,
    archiveConversation,
    renameConversation,
    authorizeTaskCreateFiles,
    changedFiles,
    chooseProjectDirectoryForCreate,
    closeProjectCreateDialog,
    closeTaskCreateModal,
    closeTaskGitReview,
    closeTaskModelPush,
    createCurrentProject,
    deleteProject,
    materializeTaskCreateResources,
    openProjectCreateDialog,
    openTaskConflictAiConversation,
    openTaskConversationDrawer,
    openNativeConversationPage,
    openTaskCreateModal,
    openTaskCreateForTeam,
    openTaskDetailPane,
    taskCopyLoading,
    openTaskGitDelivery,
    openTaskModelPush,
    openThirdPartyLinkInBrowser,
    persistCodeWorkspacePreference,
    prepareNewConversationDraft,
    readTaskCreateClipboardResources,
    refreshArchivedConversations,
    refreshNativeConversationChoices,
    refreshOpenTaskEvents,
    refreshTaskModelPushRepository,
    removeTaskCreateAttachment,
    renameProjectDisplayName,
    resolveTaskTerminalCleanupConfirmation,
    restoreTaskConversation,
    runStorageRecoveryPreflightAndRestart,
    revealProjectInFinder,
    selectNativeConversation,
    submitTaskCreateModal,
    submitTaskModelPush,
    taskDetailPaneTask,
    taskPriorityLabels,
    taskStatusSettingsConfig,
    taskStatusSettingsUsageCounts,
    taskTableEnumSortOrders,
    updateTaskContent,
    updateTaskCreateForm,
    updateTaskCreatePriority,
    updateTaskCreateType,
    updateTaskManagementStatus,
  } = domainActions;
  const {
    activateCodexConfig,
    archiveRuntimeSession,
    beginSaveTaskTableLayoutAndLeave,
    cancelSourceWorkspaceLeave,
    cancelTaskTableLayoutLeave,
    checkReleaseUpdate,
    checkRuntimeAdapter,
    clearNetworkCache,
    clearTaskSelection,
    closeTaskDetail,
    confirmAndStartGenericRuntime,
    copyRuntimeLogs,
    createGenericRuntimeConfirmation,
    createTaskFromRuntimeSession,
    createTaskFromTemplate,
    deleteRuntimeSession,
    deleteTaskWithRelationshipStrategy,
    discardSourceWorkspaceAndLeave,
    discardTaskTableLayoutAndLeave,
    exportLocalSettings,
    exportRuntimeLogs,
    generateRuntimeSessionSummary,
    handleMainNavigate,
    handleProjectSidebarResizeKeyDown,
    handleProjectSidebarResizePointerDown,
    handleWindowDragPointerDown,
    importCodexConfig,
    importLocalSettings,
    interruptRuntimeSession,
    loadGitDiff,
    loadRuntimeStatus,
    loadRuntimeTerminalSnapshot,
    loadTaskTemplates,
    moveTaskBoardTask,
    openProjectSection,
    toggleProjectGit,
    closeProjectGit,
    openProjectCommands,
    projectSidebarMaximumWidth,
    projectSidebarShellStyle,
    projectSidebarWidth,
    refreshCodexConfigImport,
    refreshRuntimeSessions,
    rejectGenericRuntimeConfirmation,
    renderNativeConversationWorkspace,
    renderTaskDetailPaneContent,
    digitalTeamEntrySelection,
    digitalTeamTask,
    returnFromDigitalTeam,
    resetProjectSidebarWidth,
    resizeRuntimeSession,
    restoreRuntimeSession,
    runBulkTaskDelete,
    runBulkTaskStatusChange,
    saveSourceWorkspaceAndLeave,
    saveTaskPageViewMode,
    saveTaskStatusFilter,
    saveTaskTableLayout,
    sendRuntimeInput,
    setRuntimeSessionFavorite,
    startRuntimeSession,
    stopRuntimeSession,
    toggleAllVisibleTaskSelection,
    toggleCollapsedProject,
    togglePinnedProject,
    toggleTaskSelection,
    updateTaskBoardSettings,
    workspaceDrawerPortalStyle,
  } = operations;
  /** 任务完成后从已保存的状态更新侧栏和归档目录。 */
  async function completeSidebarTask(taskId: string): Promise<void> {
    const result = await updateTaskManagementStatus(taskId, activeTaskManagementStatusConfig.roles.completedStatusId, { feedbackInConversationRow: true });
    if (result?.kind === 'conflict') {
      throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '任务已在其他位置更新，请核对当前状态后重试。' : 'The task changed elsewhere. Review its current status and try again.');
    }
    if (result?.kind === 'updated') {
      void refreshArchivedConversations();
      await refreshNativeConversationChoices(taskId).catch(() => undefined);
    }
  }

  /** 任务详情各展示形态统一用任务编码作为顶栏身份，避免重复展示泛化标题。 */
  const taskDetailPresentationLabel = taskDetailPaneTask
    ? `${taskWorkspaceCopy.taskCodeLabel ?? (appShellSettings.appLanguage === 'zh-CN' ? '任务编码' : 'Task code')} ${taskDetailPaneTask.taskCode?.trim() || taskDetailPaneTask.id}`
    : taskWorkspaceCopy.detailPaneLabel;
  const openProjectView: typeof openProjectSection = (project, section, codeMode = 'source') => {
    if (section === 'sessions') {
      const group = nativeConversationGroups.find((item) => item.projectId === project.id);
      const conversations = filterOutAttachedSideConversations([...(group?.conversations ?? []), ...(group?.tasks.flatMap((task) => task.conversations) ?? [])]);
      const latest = conversations.filter((conversation) => conversation.projectId === project.id && !conversation.archived).sort(compareConversationWorkStartedDesc)[0];
      if (latest) {
        void selectNativeConversation(latest);
        return;
      }
    }
    openProjectSection(project, section, codeMode);
  };
  /** 编辑器懒加载完成后才消费全局源码搜索，避免首次打开丢失文件定位。 */
  const [sourceReady, setSourceReady] = useState(false);
  /** 源码页懒加载时保留已获准的 Compare 请求和已挂载的标签内容节点。 */
  const [pendingGitEditor, setPendingGitEditor] = useState<{ projectId: string; target: GitSourceEditorTarget } | null>(null);
  const [comparisonEditors, setComparisonEditors] = useState<GitBranchComparisonEditor[]>([]);
  const attachComparisonEditor = useCallback((target: GitBranchComparisonTarget, host: HTMLDivElement | null) => {
    setComparisonEditors((current) => {
      const remaining = current.filter((editor) => editor.target.id !== target.id);
      return host ? [...remaining, { target, host }] : remaining.length === current.length ? current : remaining;
    });
  }, []);
  /** 离开保护与文件定位始终引用当前唯一的源码编辑器。 */
  const setSourceRef = useCallback(
    (workspace: ProjectSourceWorkspaceHandle | null) => {
      projectSourceWorkspaceRef.current = workspace;
      setSourceReady(Boolean(workspace));
    },
    [projectSourceWorkspaceRef],
  );
  useEffect(() => {
    if (!pendingGitEditor) return;
    if (pendingGitEditor.projectId !== activeProjectId) {
      setPendingGitEditor(null);
      return;
    }
    const workspace = projectSourceWorkspaceRef.current;
    if (!sourceReady || activeProjectSection !== 'code' || !workspace) return;
    setPendingGitEditor(null);
    workspace.openGitEditor(pendingGitEditor.target);
  }, [sourceReady, pendingGitEditor, activeProjectId, activeProjectSection, projectSourceWorkspaceRef]);
  /** 文件预览编辑统一导航到现有源码页，切换工作树仍经过未保存保护。 */
  useEffect(
    () =>
      window.zeus?.onFilePreviewSourceWorkspaceRequested?.((workspace) => {
        /** 业务项目必须仍在当前工作台，临时作用域不能伪装成新项目。 */
        const project = snapshot.projects.find((candidate) => candidate.id === workspace.ownerProjectId);
        if (!project) {
          reportApplicationError(new Error('文件所属项目已不可用。'), { language: appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en' });
          return;
        }
        openProjectSection(project, 'code', 'source', workspace);
      }),
    [snapshot.projects, appShellSettings.appLanguage, openProjectSection],
  );
  /** 源码页挂载后消费已授权的文件或目录位置。 */
  useEffect(() => {
    if (!sourceReady || !sourceWorkspaceTarget || sourceWorkspaceTarget.ownerProjectId !== activeProjectId || activeProjectSection !== 'code') return;
    if (sourceWorkspaceTarget.directoryPath) projectSourceWorkspaceRef.current?.revealDirectory(sourceWorkspaceTarget.directoryPath);
    else if (sourceWorkspaceTarget.relativePath) void projectSourceWorkspaceRef.current?.openFile(sourceWorkspaceTarget.relativePath, 1);
  }, [sourceReady, sourceWorkspaceTarget, activeProjectId, activeProjectSection, projectSourceWorkspaceRef]);
  /** 全局搜索允许跨项目跳转；等目标工作区真正挂载后再打开详情或源码文件。 */
  useEffect(() => {
    if (!pendingGlobalTask || pendingGlobalTask.projectId !== activeProjectId || activeProjectSection !== 'tasks') return;
    const target = pendingGlobalTask;
    setPendingGlobalTask(null);
    void openTaskDetailPane(target.taskId, target.presentation);
  }, [activeProjectId, activeProjectSection, openTaskDetailPane, pendingGlobalTask]);
  /** 任务详情也可从会话页打开；接入上下文仍由原工作面身份约束，关闭或切换后旧回执失效。 */
  const modelSetupTask = snapshot.tasks.find((task) => task.id === taskModelPushTaskId);
  /** 团队执行读取最新任务授权与修订，避免授权保存后继续携带旧任务进入下一次操作。 */
  const currentDigitalTeamTask = digitalTeamTask ? (snapshot.tasks.find((task) => task.id === digitalTeamTask.id) ?? digitalTeamTask) : undefined;
  const taskModelSetupContext: TaskModelSetupContext | undefined =
    modelSetupTask &&
    (activeNavTarget === 'projects' || activeNavTarget === 'conversations') &&
    modelSetupTask.projectId === activeProjectId &&
    (!state.taskModelPushEntryRef.current || isTaskModelPushOriginCurrent(state.taskModelPushEntryRef.current.origin, state.taskModelPushNavigationRef.current))
      ? {
          projectId: modelSetupTask.projectId,
          taskId: modelSetupTask.id,
          label: `${snapshot.projects.find((project) => project.id === modelSetupTask.projectId)?.name ?? ''} · ${modelSetupTask.title}`,
          entry: taskModelPushEntry === 'confirmation' ? 'from_confirmation' : 'before_confirmation',
          onCancel: taskModelPushEntry === 'confirmation' ? () => undefined : domainActions.closeTaskModelPush,
          onComplete: domainActions.refreshTaskModelPushModels,
        }
      : undefined;
  /** 接入弹窗留在确认页上方，原表单继续持有输入与附件。 */
  const modelSetup = useModelSetup({
    client: props.nativeConversationClient ?? null,
    settings: appShellSettings,
    onSettingsSaved: state.setAppShellSettings,
    settingsActive: activeNavTarget === 'settings' && settingsCategory === 'models',
    taskContext: taskModelSetupContext,
    requestedTaskStep: taskModelPushEntry === 'choose' || taskModelPushEntry === 'custom' ? taskModelPushEntry : undefined,
  });
  /** 点击后立即展示确认面，模型接入分流完成前由弹窗承载真实加载状态。 */
  const taskModelPushModalOpen = Boolean(modelSetupTask) && (taskModelPushEntry === 'checking' || taskModelPushEntry === 'confirmation') && !modelSetup.step;
  /** 侧栏选项与当前详情相互关联，键盘和读屏均可定位内容。 */
  const settingsPanelId = useId();
  /** 归档筛选只作用于当前列表，不修改任何会话。 */
  const [archiveQuery, setArchiveQuery] = useState('');
  /** 恢复失败归属于归档列表，不升级为全局弹窗。 */
  const [archiveActionError, setArchiveActionError] = useState<unknown>(null);
  /** 任务字段的写入状态；仅提交该页拥有的偏好。 */
  const taskAutosave = useSettingsAutosave();
  /** 两个复合页共享各自页面标题处的保存反馈。 */
  const [modelSaveState, setModelSaveState] = useState<SettingsSaveState>('idle');
  /** 漏斗立即响应；复用客户端串行队列只保存该字段，不回填旧的整份设置响应。 */
  function saveSidebarConversationFilters(filters: SidebarConversationFilters): void {
    setAppShellSettings((current) => ({ ...current, sidebarConversationFilters: filters }));
    /** 本机设置与项目、任务使用同一持久数据根，重启不依赖界面缓存。 */
    const client = props.nativeConversationClient?.settings;
    if (!client) return;
    void client.saveAppShellSettings({ sidebarConversationFilters: filters }).catch((error: unknown) => {
      reportApplicationError(error, { language: appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en' });
    });
  }
  /** 删除状态的替换关系随失败草稿保留，成功后才清除。 */
  function saveTaskFields(patch: Pick<UpdateAppShellSettingsRequest, 'taskTableEnumSortOrders' | 'taskManagementStatusTemplate' | 'taskManagementStatusReplacements'>): void | Promise<boolean> {
    setAppShellSettings((current) => ({ ...current, ...patch }));
    /** 客户端串行保存，避免与通用设置互相覆盖。 */
    const client = props.nativeConversationClient?.settings;
    if (!client) return;
    return taskAutosave.save(async () => {
      await client.saveAppShellSettings({ ...patch, taskManagementStatusReplacements: patch.taskManagementStatusReplacements ?? state.taskManagementStatusReplacements });
      state.setTaskManagementStatusReplacements({});
    });
  }
  /** 项目快速筛选与文字搜索同时生效。 */
  const [archiveProjectId, setArchiveProjectId] = useState('');
  /** 分页状态随列表缩短自动夹紧。 */
  const [archiveRequestedPage, setArchiveRequestedPage] = useState(1);
  /** 恢复操作保留原条目，并由归档区域承接失败原因。 */
  async function restoreArchivedConversation(conversation: NativeConversationChoice): Promise<void> {
    setArchiveActionError(null);
    try {
      await restoreTaskConversation(conversation);
    } catch (error) {
      setArchiveActionError(error);
    }
  }
  /** 列表变化时一次关联项目和任务，搜索时不再逐条扫描全部任务。 */
  const archiveItems = useMemo(() => {
    /** 任务编号和标题来自当前任务记录。 */
    const tasks = new Map(snapshot.tasks.map((task) => [task.id, task]));
    /** 项目名称来自当前项目记录。 */
    const projects = new Map(snapshot.projects.map((project) => [project.id, project]));
    return archivedConversations.map((conversation) => ({ conversation, task: tasks.get(conversation.taskId ?? ''), project: projects.get(conversation.projectId) }));
  }, [archivedConversations, snapshot.tasks, snapshot.projects]);
  /** 标题、项目与任务编号使用相同的检索词。 */
  const normalizedArchiveQuery = archiveQuery.trim().toLocaleLowerCase();
  /** 空检索直接复用列表，不额外生成数组。 */
  const filteredArchives = archiveItems.filter(
    ({ conversation, task, project }) =>
      (!archiveProjectId || conversation.projectId === archiveProjectId) &&
      (!normalizedArchiveQuery || `${conversation.title} ${task?.title ?? ''} ${task?.taskCode ?? ''} ${project?.name ?? ''}`.toLocaleLowerCase().includes(normalizedArchiveQuery)),
  );
  /** 当前展示页始终对应有效记录范围。 */
  const archivePage = settingsPage(filteredArchives.length, archiveRequestedPage);
  const normalizedSettingsQuery = settingsSearchQuery.trim().toLocaleLowerCase();
  /** 每个设置入口绑定语义图标，复用既有线性图标库与导航结构。 */
  const settingsGroups = [
    {
      group: settingsWorkspaceCopy.sectionGroups.personal,
      items: [
        ['general', settingsWorkspaceCopy.categories.general, SlidersHorizontalIcon],
        ['usage', settingsWorkspaceCopy.categories.usage, ChartBarIcon],
        ['memory', settingsWorkspaceCopy.categories.memory, BrainIcon],
        ['tasks', settingsWorkspaceCopy.categories.tasks, ListChecksIcon],
      ],
    },
    {
      group: settingsWorkspaceCopy.sectionGroups.integrations,
      items: [
        ['runtime', settingsWorkspaceCopy.categories.runtime, PlugsConnectedIcon],
        ['network', settingsWorkspaceCopy.categories.network, GlobeIcon],
        ['models', settingsWorkspaceCopy.categories.models, CubeIcon],
        ['browser', settingsWorkspaceCopy.categories.browser, BrowserIcon],
        // IM 接入名称同时用于侧栏展示与设置搜索。
        ['im', appShellSettings.appLanguage === 'zh-CN' ? 'IM 接入' : 'IM Integrations', ChatCircleDotsIcon],
        ['zentao', settingsWorkspaceCopy.categories.zentao, PuzzlePieceIcon],
      ],
    },
    {
      group: settingsWorkspaceCopy.sectionGroups.coding,
      items: [
        ['agents', settingsWorkspaceCopy.categories.agents, FileTextIcon],
        ['commands', settingsWorkspaceCopy.categories.commands, TerminalIcon],
        ['terminal', settingsWorkspaceCopy.categories.terminal, TerminalIcon],
      ],
    },
    {
      group: settingsWorkspaceCopy.sectionGroups.maintenance,
      items: [
        ['release', settingsWorkspaceCopy.categories.release, ArrowCircleUpIcon],
        ['data', settingsWorkspaceCopy.categories.data, DatabaseIcon],
      ],
    },
  ] as Array<{ group: string; items: Array<[SettingsCategory, string, Icon]> }>;
  const visibleSettingsGroups = settingsGroups
    .map((group) => ({
      ...group,
      items: group.items.filter(([id, label]) => `${group.group} ${label} ${id} ${id === 'agents' ? 'AGENTS.md 全局规则 global rules' : ''}`.toLocaleLowerCase().includes(normalizedSettingsQuery)),
    }))
    .filter((group) => group.items.length > 0);
  const visibleSettingsItems = visibleSettingsGroups.flatMap((group) => group.items);
  const settingsNavigationTabStop = visibleSettingsItems.some(([id]) => id === settingsCategory) ? settingsCategory : visibleSettingsItems[0]?.[0];
  /** 顶栏单按钮返回文案：有设置内历史时提示上一分类，否则返回应用。 */
  const previousSettingsCategory = (() => {
    for (let index = settingsHistory.length - 1; index >= 0; index -= 1) {
      if (settingsHistory[index] !== settingsCategory) return settingsHistory[index];
    }
    return undefined;
  })();
  const previousSettingsLabel = previousSettingsCategory ? settingsGroups.flatMap((group) => group.items).find(([id]) => id === previousSettingsCategory)?.[1] : undefined;
  const settingsReturnTarget = props.shellNavigation?.settingsReturnTarget ?? 'projects';
  const upstreamMainLayout = appShellSettings.mainLayout === 'upstream';
  const projectWorkspaceNavigationVisible = !upstreamMainLayout && Boolean(selectedProject);
  /** 会话使用项目/会话来源列表；其他模式由各自工作区提供紧邻活动栏的上下文导航。 */
  const projectSessionSourceListVisible =
    !upstreamMainLayout &&
    Boolean(selectedProject) &&
    activeNavTarget !== 'settings' &&
    activeNavTarget !== 'skills' &&
    activeNavTarget !== 'digital-employees' &&
    activeNavTarget !== 'digital-teams' &&
    activeNavTarget !== 'automations' &&
    activeProjectSection === 'sessions';
  const sessionCodexParityVisible = upstreamMainLayout
    ? activeProjectSection === 'sessions' && activeNavTarget !== 'settings' && activeNavTarget !== 'skills' && activeNavTarget !== 'digital-employees' && activeNavTarget !== 'digital-teams' && activeNavTarget !== 'automations'
    : projectSessionSourceListVisible;
  /** 经典布局各页面共用 48px 顶栏高度，避免切页时侧栏与右角跳动。 */
  const classicTopbar = upstreamMainLayout;
  /** 主侧栏可见时全局搜索固定在左栏顶行；仅独立设置页保留在右侧工具列。 */
  const sidebarHeaderSearchVisible = classicTopbar && activeNavTarget !== 'settings';

  /** 项目工具与源码工作区共用应用语言。 */
  const codeWorkspaceZh = appShellSettings.appLanguage === 'zh-CN';
  /** 工作区模块尚未就绪时沿用主题已有的骨架和读屏状态。 */
  const routeLoading = (
    <div className="workspace-route-loading">
      <ResourceLoading label={codeWorkspaceZh ? '正在加载页面' : 'Loading page'} />
    </div>
  );
  /** 读取被拒绝时沿用工作区错误样式，侧栏导航仍可使用。 */
  const workspaceRestoreNotice = state.workspaceRestoreFailure ? (
    <div className="workspace-query-status" role="status">
      <VisibleApplicationError error={state.workspaceRestoreFailure.error} language={codeWorkspaceZh ? 'zh-CN' : 'en'} />
    </div>
  ) : null;
  /** 旧项目的工作树目标不能覆盖新项目源码，目录身份始终跟随所属项目。 */
  const activeSourceTarget = sourceWorkspaceTarget?.ownerProjectId === selectedProject?.id && activeProjectSection === 'code' && (activeNavTarget === 'projects' || activeNavTarget === 'conversations') ? sourceWorkspaceTarget : null;
  /** 工具只绑定当前选中的真实项目，临时会话不提供项目操作。 */
  const projectToolsVisible = Boolean(selectedProject && selectedProject.id !== temporaryWorkspaceId);
  /** 打开时固定搜索来源，异步跳转后能返回原来的结果列表。 */
  const sourceVisible = (activeNavTarget === 'projects' || activeNavTarget === 'conversations') && activeProjectSection === 'code';
  const searchOrigin: WorkspaceSearchOrigin = sessionDrawerTarget ? 'conversation' : sourceVisible ? 'source' : sessionCodexParityVisible ? 'conversation' : 'workspace';
  const sourceProject = sourceVisible ? (activeSourceTarget?.project ?? selectedProject) : null;
  useEffect(() => {
    if (!pendingGlobalSource) return;
    if (sourceProject?.id !== pendingGlobalSource.projectId) {
      setPendingGlobalSource(null);
      return;
    }
    if (!sourceReady || !projectSourceWorkspaceRef.current) return;
    setPendingGlobalSource(null);
    void projectSourceWorkspaceRef.current.openFile(pendingGlobalSource.relativePath, pendingGlobalSource.line, pendingGlobalSource.column);
  }, [sourceReady, sourceProject?.id, pendingGlobalSource, projectSourceWorkspaceRef]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchContext, setSearchContext] = useState<{ origin: WorkspaceSearchOrigin; projectId?: string; sourceId?: string }>({ origin: 'workspace' });
  const [returnToSearch, setReturnToSearch] = useState(false);
  const openCurrentSearch = useCallback(
    (insideTaskConversation = false) => {
      const origin = insideTaskConversation ? 'conversation' : searchOrigin;
      const projectId = insideTaskConversation ? (state.taskDetail?.projectId ?? selectedProject?.id) : (sessionDrawerTarget?.projectId ?? selectedProject?.id);
      setSearchContext({ origin, projectId: origin === 'conversation' ? projectId : undefined, sourceId: origin === 'source' ? sourceProject?.id : undefined });
      setReturnToSearch(false);
      setSearchOpen(true);
    },
    [searchOrigin, selectedProject?.id, sessionDrawerTarget?.projectId, sourceProject?.id, state.taskDetail?.projectId],
  );
  /** 搜索提示和读屏名称包含当前平台的快捷键。 */
  const workspaceSearchLabel = platformShortcutLabel(codeWorkspaceZh ? '搜索（⇧⌘F）' : 'Search (⇧⌘F)');
  /** 经典布局带侧栏页面在左栏顶行展示搜索，其他页面在右栏展示；保持引用稳定以命中 SidebarNav memo。 */
  const workspaceSearchTrigger = useMemo(
    () => (
      <>
        {returnToSearch && !searchOpen && (searchContext.origin !== 'source' || (searchOrigin === 'source' && searchContext.sourceId === sourceProject?.id)) && (
          <Button
            unstyled
            type="button"
            className="project-workspace-search-trigger"
            aria-label={codeWorkspaceZh ? '返回搜索结果' : 'Back to search results'}
            data-icon-tooltip={codeWorkspaceZh ? '返回搜索结果' : 'Back to search results'}
            onClick={() => setSearchOpen(true)}
          >
            <ArrowUUpLeftIcon aria-hidden="true" />
          </Button>
        )}
        <Button
          unstyled
          type="button"
          className={`project-workspace-search-trigger${searchOpen ? ' is-active' : ''}`}
          onClick={() => openCurrentSearch()}
          aria-label={workspaceSearchLabel}
          data-icon-tooltip={workspaceSearchLabel}
          aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+Shift+F`}
          data-project-tool="search"
          aria-haspopup="dialog"
          aria-expanded={searchOpen}
        >
          <HugeiconsIcon name="search" />
        </Button>
      </>
    ),
    [searchOpen, workspaceSearchLabel, returnToSearch, searchContext, searchOrigin, sourceProject?.id, codeWorkspaceZh, openCurrentSearch],
  );
  const sidebarNotificationCenter = useMemo(() => <NotificationCenter model={notifications} language={appShellSettings.appLanguage} projects={snapshot.projects} />, [appShellSettings.appLanguage, notifications, snapshot.projects]);
  /** 稳定化传给侧栏、顶栏导航、项目工具与任务工作区的动作回调，隔离按钮点击引发的无谓全树重渲染。 */
  const workspaceStableActionsRef = useRef({
    saveSidebarConversationFilters,
    openProjectCreateDialog,
    prepareNewConversationDraft,
    selectNativeConversation,
    archiveConversation,
    completeSidebarTask,
    renameConversation,
    handleMainNavigate,
    openProjectSection,
    openProjectView,
    activeProjectSection,
    selectedProject,
    activeProjectId,
    taskSearchQuery,
    taskDeadlineFilter: state.taskDeadlineFilter,
    togglePinnedProject,
    toggleCollapsedProject,
    revealProjectInFinder,
    renameProjectDisplayName,
    deleteProject,
    openTaskDetailPane,
    openGitEditor,
    closeProjectGit,
    loadTaskPage,
    saveTaskStatusFilter,
    setTaskTableLayoutDraft,
    saveTaskTableLayout,
    openTaskCreateModal,
    setZentaoImportOpen,
    openTaskModelPush,
    openTaskGitDelivery,
    setTaskDeleteDialogTaskId,
    openTaskConversationDrawer,
    saveTaskPageViewMode,
    loadTaskBoard,
    updateTaskBoardSettings,
    moveTaskBoardTask,
    toggleTaskSelection,
    toggleAllVisibleTaskSelection,
    clearTaskSelection,
    updateTaskManagementStatus,
    updateTaskContent,
    runBulkTaskStatusChange,
    runBulkTaskDelete,
  });
  workspaceStableActionsRef.current = {
    saveSidebarConversationFilters,
    openProjectCreateDialog,
    prepareNewConversationDraft,
    selectNativeConversation,
    archiveConversation,
    completeSidebarTask,
    renameConversation,
    handleMainNavigate,
    openProjectSection,
    openProjectView,
    activeProjectSection,
    selectedProject,
    activeProjectId,
    taskSearchQuery,
    taskDeadlineFilter: state.taskDeadlineFilter,
    togglePinnedProject,
    toggleCollapsedProject,
    revealProjectInFinder,
    renameProjectDisplayName,
    deleteProject,
    openTaskDetailPane,
    openGitEditor,
    closeProjectGit,
    loadTaskPage,
    saveTaskStatusFilter,
    setTaskTableLayoutDraft,
    saveTaskTableLayout,
    openTaskCreateModal,
    setZentaoImportOpen,
    openTaskModelPush,
    openTaskGitDelivery,
    setTaskDeleteDialogTaskId,
    openTaskConversationDrawer,
    saveTaskPageViewMode,
    loadTaskBoard,
    updateTaskBoardSettings,
    moveTaskBoardTask,
    toggleTaskSelection,
    toggleAllVisibleTaskSelection,
    clearTaskSelection,
    updateTaskManagementStatus,
    updateTaskContent,
    runBulkTaskStatusChange,
    runBulkTaskDelete,
  };
  const stableSaveSidebarConversationFilters = useCallback((filters: SidebarConversationFilters) => workspaceStableActionsRef.current.saveSidebarConversationFilters(filters), []);
  const stableOpenProjectCreateDialog = useCallback(() => workspaceStableActionsRef.current.openProjectCreateDialog(), []);
  const stableCreateConversation = useCallback(() => {
    void workspaceStableActionsRef.current.prepareNewConversationDraft();
  }, []);
  const stableSelectConversation = useCallback((conversation: Parameters<typeof selectNativeConversation>[0]) => workspaceStableActionsRef.current.selectNativeConversation(conversation), []);
  const stableArchiveConversation = useCallback((conversation: Parameters<typeof archiveConversation>[0]) => workspaceStableActionsRef.current.archiveConversation(conversation), []);
  const stableCompleteSidebarTask = useCallback((taskId: string) => workspaceStableActionsRef.current.completeSidebarTask(taskId), []);
  const stableRenameConversation = useCallback((conversation: Parameters<typeof renameConversation>[0], title: string) => workspaceStableActionsRef.current.renameConversation(conversation, title), []);
  const stableHandleMainNavigate = useCallback((target: Parameters<typeof handleMainNavigate>[0]) => workspaceStableActionsRef.current.handleMainNavigate(target), []);
  const stableOpenProjectSection = useCallback((...args: Parameters<typeof openProjectSection>) => workspaceStableActionsRef.current.openProjectSection(...args), []);
  const stableSelectNavProject = useCallback((project: ProjectRecord) => {
    const current = workspaceStableActionsRef.current;
    current.openProjectView(project, project.id === temporaryWorkspaceId ? 'sessions' : current.activeProjectSection, 'source');
  }, []);
  const stableOpenNavProjectSection = useCallback((section: Parameters<typeof openProjectView>[1], codeMode?: Parameters<typeof openProjectView>[2]) => {
    const current = workspaceStableActionsRef.current;
    if (current.selectedProject) current.openProjectView(current.selectedProject, section, codeMode);
  }, []);
  const stableTogglePinnedProject = useCallback((projectId: string) => workspaceStableActionsRef.current.togglePinnedProject(projectId), []);
  const stableToggleCollapsedProject = useCallback((projectId: string) => {
    void workspaceStableActionsRef.current.toggleCollapsedProject(projectId);
  }, []);
  const stableRevealProjectInFinder = useCallback((projectPath: string) => workspaceStableActionsRef.current.revealProjectInFinder(projectPath), []);
  const stableRenameProjectDisplayName = useCallback((projectId: string, displayName: string) => workspaceStableActionsRef.current.renameProjectDisplayName(projectId, displayName), []);
  const stableDeleteProject = useCallback((projectId: string) => {
    void workspaceStableActionsRef.current.deleteProject(projectId);
  }, []);
  const stableOpenGitEditor = useCallback((target: GitSourceEditorTarget) => workspaceStableActionsRef.current.openGitEditor(target), []);
  const stableOpenCurrentProjectGit = useCallback(() => {
    const current = workspaceStableActionsRef.current;
    if (current.selectedProject) current.openProjectSection(current.selectedProject, 'code', 'git');
  }, []);
  const stableCloseProjectGit = useCallback(() => workspaceStableActionsRef.current.closeProjectGit(), []);
  const stableLoadMoreTasks = useCallback(() => {
    const current = workspaceStableActionsRef.current;
    if (current.activeProjectId) void current.loadTaskPage(current.activeProjectId, false, current.taskSearchQuery.trim().toLowerCase(), current.taskDeadlineFilter);
  }, []);
  const stableRetryTaskList = useCallback(() => {
    const current = workspaceStableActionsRef.current;
    if (current.activeProjectId) void current.loadTaskPage(current.activeProjectId, true, current.taskSearchQuery.trim().toLowerCase(), current.taskDeadlineFilter);
  }, []);
  const stableSaveTaskStatusFilter = useCallback((filter: Parameters<typeof saveTaskStatusFilter>[0]) => workspaceStableActionsRef.current.saveTaskStatusFilter(filter), []);
  const stableTaskTableColumnsChange = useCallback((preferences: TaskTableColumnPreferences) => {
    workspaceStableActionsRef.current.setTaskTableLayoutDraft({ preferences });
  }, []);
  const stableSaveTaskTableLayout = useCallback(() => workspaceStableActionsRef.current.saveTaskTableLayout(), []);
  const stableOpenTaskCreateModal = useCallback(() => workspaceStableActionsRef.current.openTaskCreateModal(), []);
  const stableOpenZentaoImport = useCallback(() => workspaceStableActionsRef.current.setZentaoImportOpen(true), []);
  const stableOpenTaskDetail = useCallback((...args: Parameters<typeof openTaskDetailPane>) => workspaceStableActionsRef.current.openTaskDetailPane(...args), []);
  const stablePushTaskToNewConversation = useCallback((taskId: string) => workspaceStableActionsRef.current.openTaskModelPush(taskId), []);
  const stableOpenTaskCodeDelivery = useCallback((taskId: string) => workspaceStableActionsRef.current.openTaskGitDelivery(taskId), []);
  const stableDeleteTask = useCallback((taskId: string) => workspaceStableActionsRef.current.setTaskDeleteDialogTaskId(taskId), []);
  const stableOpenTaskConversation = useCallback((taskId: string, conversationId?: string) => workspaceStableActionsRef.current.openTaskConversationDrawer(taskId, conversationId), []);
  const stablePageViewModeChange = useCallback((viewMode: Parameters<typeof saveTaskPageViewMode>[0]) => workspaceStableActionsRef.current.saveTaskPageViewMode(viewMode), []);
  const stableReloadTaskBoard = useCallback(() => {
    const current = workspaceStableActionsRef.current;
    if (current.activeProjectId) void current.loadTaskBoard(current.activeProjectId);
  }, []);
  const stableUpdateTaskBoard = useCallback((...args: Parameters<typeof updateTaskBoardSettings>) => workspaceStableActionsRef.current.updateTaskBoardSettings(...args), []);
  const stableMoveTaskBoardTask = useCallback((...args: Parameters<typeof moveTaskBoardTask>) => workspaceStableActionsRef.current.moveTaskBoardTask(...args), []);
  const stableToggleTaskSelection = useCallback((taskId: string, selected: boolean) => workspaceStableActionsRef.current.toggleTaskSelection(taskId, selected), []);
  const stableToggleAllVisibleTaskSelection = useCallback((taskIds: string[], selected: boolean) => workspaceStableActionsRef.current.toggleAllVisibleTaskSelection(taskIds, selected), []);
  const stableClearTaskSelection = useCallback(() => workspaceStableActionsRef.current.clearTaskSelection(), []);
  const stableTaskStatusChange = useCallback((taskId: string, targetStatus: Parameters<typeof updateTaskManagementStatus>[1]) => {
    void workspaceStableActionsRef.current.updateTaskManagementStatus(taskId, targetStatus).catch(() => undefined);
  }, []);
  const stableTaskPriorityChange = useCallback((...args: Parameters<typeof updateTaskContent>) => workspaceStableActionsRef.current.updateTaskContent(...args), []);
  const stableBulkTaskStatusChange = useCallback((targetStatus: Parameters<typeof runBulkTaskStatusChange>[0], taskIds: string[]) => workspaceStableActionsRef.current.runBulkTaskStatusChange(targetStatus, taskIds), []);
  const stableBulkTaskDelete = useCallback((taskIds: string[]) => workspaceStableActionsRef.current.runBulkTaskDelete(taskIds), []);
  const stableOpenCurrentProjectCode = useCallback(() => {
    const current = workspaceStableActionsRef.current;
    if (current.selectedProject) current.openProjectSection(current.selectedProject, 'code');
  }, []);
  const taskWorkspaceModelPushEntry = useMemo(
    () =>
      taskModelPushTaskId && (taskModelPushEntry === 'checking' || taskModelPushEntry === 'error') ? { taskId: taskModelPushTaskId, status: taskModelPushEntry, error: taskModelPushEntry === 'error' ? taskModelPushError : null } : undefined,
    [taskModelPushEntry, taskModelPushError, taskModelPushTaskId],
  );
  const stableOpenTaskDetailFromSession = useCallback((taskId: string) => {
    void workspaceStableActionsRef.current.openTaskDetailPane(taskId);
  }, []);
  const stableOpenTaskDetailFromDrawer = useCallback(
    (taskId: string) => {
      setSessionDrawerTarget(undefined);
      void workspaceStableActionsRef.current.openTaskDetailPane(taskId);
    },
    [setSessionDrawerTarget],
  );
  /** 源码命中只在仍然打开的授权目录内定位，懒加载编辑器挂载后再消费。 */
  function openSourceMatch(project: ProjectRecord, match: ProjectSourceContentMatch): void {
    if (sourceProject?.id !== project.id) return;
    if (projectSourceWorkspaceRef.current) {
      void projectSourceWorkspaceRef.current.openFile(match.relativePath, match.line, match.column);
      return;
    }
    setPendingGlobalSource({ projectId: project.id, relativePath: match.relativePath, line: match.line, column: match.column });
  }
  useEffect(() => {
    /** 使用平台常见的项目内容查找快捷键，不覆盖输入框的普通查找。 */
    function openWorkspaceSearch(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing || event.repeat || !event.shiftKey || event.altKey || event.key.toLowerCase() !== 'f') return;
      if (!(isMacOSPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
      // 任务内嵌会话和会话抽屉按实际焦点决定范围，其余模态保留自己的快捷键。
      const target = event.target instanceof Element ? event.target : null;
      const insideTaskConversation = Boolean(target?.closest('.task-conversation-pane'));
      const dialog = document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])');
      if (dialog && !(target && dialog.contains(target) && (insideTaskConversation || target.closest('.task-conversation-drawer')))) return;
      event.preventDefault();
      openCurrentSearch(insideTaskConversation);
    }
    window.addEventListener('keydown', openWorkspaceSearch);
    return () => window.removeEventListener('keydown', openWorkspaceSearch);
  }, [openCurrentSearch]);
  /** Git 菜单直接选中现有编辑区，其他项目页面先经过原导航保护。 */
  function openGitEditor(target: GitSourceEditorTarget): void {
    if (selectedProject?.id !== target.projectId) return;
    const workspace = sourceVisible ? projectSourceWorkspaceRef.current : null;
    if (workspace) {
      workspace.openGitEditor(target);
      return;
    }
    const request = { projectId: selectedProject.id, target };
    if (sourceVisible) setPendingGitEditor(request);
    else openProjectSection(selectedProject, 'code', 'source', null, { keepGitOpen: true, onNavigated: () => setPendingGitEditor(request) });
  }
  /** 源码目录沿用 Git 工作台的文件状态快照。 */
  const [projectCodeGitSnapshot, setProjectCodeGitSnapshot] = useState<ProjectGitWorkbenchSnapshot | null>(null);
  /** 项目终端独立于命令弹窗，项目变化后不会自动开启新 shell。 */
  const [terminalProjectId, setTerminalProjectId] = useState<string | null>(null);
  /** 终端门户挂在工作区覆盖层，保持主页面尺寸。 */
  const [terminalHost, setTerminalHost] = useState<HTMLDivElement | null>(null);
  /** Git 打开后收起终端显示层，后台会话继续运行。 */
  useEffect(() => {
    if (projectGitOpen) setTerminalProjectId(null);
  }, [projectGitOpen]);
  /** 会话主动打开文件或网页时，释放底部工具占用的原生显示区域。 */
  const revealSessionContext = useCallback(() => {
    closeProjectGit();
    setTerminalProjectId(null);
  }, [closeProjectGit]);
  /** 命令内容按调用项目取值，背景页面保持原位。 */
  const commandsProject = snapshot.projects.find((project) => project.id === projectCommandsProjectId);
  /** 两种布局共用右侧入口、原有导航与草稿保护，不另存项目身份。 */
  const projectToolRail = (
    <nav className="project-workspace-tool-rail" data-workspace-tool-slot="right" aria-label={codeWorkspaceZh ? '工作区工具' : 'Workspace tools'}>
      {sidebarHeaderSearchVisible ? null : workspaceSearchTrigger}
      {projectToolsVisible && selectedProject ? (
        <>
          <Button
            unstyled
            type="button"
            className={(activeNavTarget === 'projects' || activeNavTarget === 'conversations') && activeProjectSection === 'tasks' ? 'is-active' : ''}
            onClick={() => openProjectSection(selectedProject, 'tasks')}
            aria-label={platformShortcutLabel(codeWorkspaceZh ? '任务（⌘1）' : 'Tasks (⌘1)')}
            data-icon-tooltip={platformShortcutLabel(codeWorkspaceZh ? '任务（⌘1）' : 'Tasks (⌘1)')}
            aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+1`}
            data-project-tool="tasks"
            aria-current={(activeNavTarget === 'projects' || activeNavTarget === 'conversations') && activeProjectSection === 'tasks' ? 'page' : undefined}
          >
            <HugeiconsIcon name="tasks" />
          </Button>
          <Button
            unstyled
            type="button"
            className={projectGitOpen ? 'is-active' : ''}
            onClick={toggleProjectGit}
            aria-label={platformShortcutLabel('Git (⌘2)')}
            data-icon-tooltip={platformShortcutLabel('Git (⌘2)')}
            aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+2`}
            data-project-tool="git"
            aria-expanded={projectGitOpen}
            aria-controls="project-tool-panel"
          >
            <HugeiconsIcon name="branch" />
          </Button>
          <Button
            unstyled
            type="button"
            className={sourceVisible ? 'is-active' : ''}
            onClick={() => openProjectSection(selectedProject, 'code', 'source')}
            aria-label={platformShortcutLabel(codeWorkspaceZh ? '源码（⌘3）' : 'Source (⌘3)')}
            data-icon-tooltip={platformShortcutLabel(codeWorkspaceZh ? '源码（⌘3）' : 'Source (⌘3)')}
            aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+3`}
            data-project-tool="source"
            aria-current={sourceVisible ? 'page' : undefined}
          >
            <HugeiconsIcon name="source" />
          </Button>
          <Button
            unstyled
            type="button"
            className={projectCommandsProjectId === selectedProject.id ? 'is-active' : ''}
            disabled={!props.commandClient}
            onClick={() => openProjectCommands(selectedProject.id)}
            aria-label={platformShortcutLabel(codeWorkspaceZh ? '命令（⌘4）' : 'Commands (⌘4)')}
            data-icon-tooltip={platformShortcutLabel(codeWorkspaceZh ? '命令（⌘4）' : 'Commands (⌘4)')}
            aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+4`}
            data-project-tool="commands"
            aria-haspopup="dialog"
            aria-expanded={projectCommandsProjectId === selectedProject.id}
          >
            <HugeiconsIcon name="commands" />
          </Button>
          {props.commandClient ? (
            <ProjectTerminalPanel
              key={selectedProject.id}
              project={selectedProject}
              client={props.commandClient}
              language={appShellSettings.appLanguage}
              dockHost={terminalHost}
              open={terminalProjectId === selectedProject.id && !projectGitOpen}
              onOpenChange={(open) => {
                if (open) closeProjectGit();
                setTerminalProjectId(open ? selectedProject.id : null);
              }}
            />
          ) : (
            <Button unstyled type="button" disabled aria-label={codeWorkspaceZh ? '终端' : 'Terminal'} data-icon-tooltip={codeWorkspaceZh ? '终端' : 'Terminal'} data-project-tool="terminal">
              <HugeiconsIcon name="terminal" />
            </Button>
          )}
        </>
      ) : null}
    </nav>
  );

  /** 搜索结果先进入所属项目，再复用现有任务详情导航和草稿保护。 */
  function openSearchedTask(taskId: string, projectId: string): void {
    /** 项目以现有排序目录为准，已删除的结果不再打开。 */
    const project = orderedProjects.find((candidate) => candidate.id === projectId);
    if (!project) return;
    setPendingGlobalTask({ taskId, projectId });
    openProjectSection(project, 'tasks');
  }

  /** 会话与停靠侧栏中的命令详情共用工作台弹窗。 */
  const workspace = (
    <main
      className={`zeus-shell ai-native-shell macos-ai-app codex-thread-workbench workspace-product-shell theme-${appShellSettings.appearance}${upstreamMainLayout ? ' main-layout-upstream' : ' main-layout-current'}${activeNavTarget === 'settings' ? ' settings-dedicated-shell' : ''}${activeNavTarget === 'skills' ? ' skills-dedicated-shell' : ''}${activeNavTarget === 'digital-teams' ? ' digital-teams-dedicated-shell' : ''}${activeNavTarget === 'automations' ? ' automations-dedicated-shell' : ''}${sessionCodexParityVisible ? ' session-codex-parity-v1' : ''}${projectSessionSourceListVisible ? ' project-session-source-list-shell' : ''}${projectWorkspaceNavigationVisible ? ' project-navigation-rail-shell' : ''}`}
      data-theme={appShellSettings.appearance}
      data-language={appShellSettings.appLanguage}
      data-main-layout={appShellSettings.mainLayout}
      data-session-topbar={classicTopbar || undefined}
      data-project-tools-visible="true"
      data-project-sidebar-resizing={projectSidebarResizing ? 'true' : 'false'}
      style={projectSidebarShellStyle}
      lang={uiCopy.documentLang}
      aria-label={uiCopy.shellAriaLabel}
      onPointerDown={handleWindowDragPointerDown}
    >
      <WorkspaceSearch
        key={JSON.stringify(searchContext)}
        origin={searchContext.origin}
        initialProjectId={searchContext.projectId}
        sourceProject={sourceProject?.id === searchContext.sourceId ? sourceProject : null}
        projects={orderedProjects}
        tasks={snapshot.tasks}
        conversationGroups={nativeConversationGroups}
        loadTaskSearchPage={props.nativeConversationClient?.tasks.loadTaskSummaries}
        searchConversationPage={props.nativeConversationClient?.conversations.searchConversationPage}
        releaseConversationSearch={props.nativeConversationClient?.conversations.releaseConversationSearch}
        gitSnapshot={projectCodeGitSnapshot}
        open={searchOpen}
        language={appShellSettings.appLanguage}
        onClose={(openedResult) => {
          setReturnToSearch(Boolean(openedResult));
          setSearchOpen(false);
        }}
        onOpenProject={(project) => openProjectSection(project, project.id === temporaryWorkspaceId ? 'sessions' : 'tasks')}
        onOpenTask={openSearchedTask}
        onOpenConversation={async (conversation, turnId) => {
          if (props.nativeConversationClient) return domainActions.openConversationById({ source: 'search', projectId: conversation.projectId, conversationId: conversation.id, turnId });
          const choice = state.nativeConversationChoices.find((candidate) => candidate.projectId === conversation.projectId && candidate.id === conversation.id);
          return choice ? selectNativeConversation(choice) : false;
        }}
        onOpenSourceMatch={openSourceMatch}
      />
      <MotionPresence>
        {commandsProject && props.commandClient ? (
          <Suspense fallback={null}>
            <ProjectCommandDialog key={commandsProject.id} project={commandsProject} client={props.commandClient} language={appShellSettings.appLanguage} onClose={() => setProjectCommandsProjectId(null)} />
          </Suspense>
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {commandRunTarget && commandRunProject && props.commandClient ? (
          <Suspense fallback={null}>
            <ProjectCommandDialog
              key={commandRunTarget.id}
              project={commandRunProject}
              client={props.commandClient}
              language={appShellSettings.appLanguage}
              initialRunId={commandRunTarget.id}
              onRunDetailVisible={setVisibleNotificationCommandRun}
              onClose={() => setCommandRunTarget(null)}
            />
          </Suspense>
        ) : null}
      </MotionPresence>
      <Suspense fallback={null}>
        <MotionPresence>{modelSetup.step ? <ModelSetupDialog controller={modelSetup} /> : null}</MotionPresence>
      </Suspense>
      {/* 删除确认属于工作台公共操作，会话中的任务详情也必须能立即显示。 */}
      <MotionPresence>
        {currentProjectTasks.find((task) => task.id === taskDeleteDialogTaskId) ? (
          <TaskDeleteRelationshipDialog
            task={currentProjectTasks.find((task) => task.id === taskDeleteDialogTaskId)}
            allTasks={currentProjectTasks}
            busy={updatingTaskBusy}
            language={appShellSettings.appLanguage}
            onCancel={() => setTaskDeleteDialogTaskId(null)}
            onConfirm={(input) => {
              if (taskDeleteDialogTaskId) return deleteTaskWithRelationshipStrategy(taskDeleteDialogTaskId, input);
            }}
          />
        ) : null}
      </MotionPresence>
      <div className="window-drag-strip" aria-hidden="true" />
      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {taskModelPushAnnouncement}
      </output>
      {storageRecoveryFault ? (
        <InlineRecoveryPrompt
          className="storage-recovery-prompt"
          title={
            storageRecoveryFault.phase === 'failed'
              ? appShellSettings.appLanguage === 'zh-CN'
                ? '存储恢复未完成'
                : 'Storage recovery did not complete'
              : appShellSettings.appLanguage === 'zh-CN'
                ? '存储已停止写入'
                : 'Storage writes have stopped'
          }
          body={
            appShellSettings.appLanguage === 'zh-CN'
              ? storageRecoveryFault.readsAvailable
                ? 'Zeus 仍可读取现有数据。检查通过后将重启全部相关进程。'
                : 'Zeus 已停止读写。检查通过后将重启全部相关进程。'
              : storageRecoveryFault.readsAvailable
                ? 'Existing data is still readable. Zeus will restart all related processes after the check succeeds.'
                : 'Reads and writes have stopped. Zeus will restart all related processes after the check succeeds.'
          }
          actions={[
            {
              label:
                storageRecoveryFault.phase === 'running'
                  ? appShellSettings.appLanguage === 'zh-CN'
                    ? '正在检查'
                    : 'Checking'
                  : storageRecoveryFault.phase === 'failed'
                    ? appShellSettings.appLanguage === 'zh-CN'
                      ? '重新检查'
                      : 'Check again'
                    : appShellSettings.appLanguage === 'zh-CN'
                      ? '检查并重启'
                      : 'Check and restart',
              onAction: () => void runStorageRecoveryPreflightAndRestart(),
              busy: storageRecoveryFault.phase === 'running',
              disabled: storageRecoveryFault.phase === 'running',
            },
          ]}
        />
      ) : null}
      <MotionPresence>
        {projectCreateDialogOpen ? (
          <ProjectCreateDialog
            open={projectCreateDialogOpen}
            form={projectCreateForm}
            busy={creatingProjectBusy}
            directoryBusy={projectDirectoryChoosing}
            error={projectCreateError}
            copy={uiCopy.sidebar}
            onNameChange={(name) => {
              setProjectCreateForm((current) => ({ ...current, name }));
              if (projectCreateError) setProjectCreateError(undefined);
            }}
            onStartTemporary={() => prepareNewConversationDraft(true)}
            onChooseDirectory={() => chooseProjectDirectoryForCreate()}
            onClose={closeProjectCreateDialog}
            onSubmit={(event) => createCurrentProject(event)}
          />
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {taskTerminalCleanupConfirmation ? (
          <WorktreeCleanupConfirmDialog
            statusLabel={taskTerminalCleanupConfirmation.statusLabel}
            taskCount={taskTerminalCleanupConfirmation.taskCount}
            archiveConversation={taskTerminalCleanupConfirmation.archiveConversation}
            details={taskTerminalCleanupConfirmation.details}
            zh={appShellSettings.appLanguage === 'zh-CN'}
            onClose={() => resolveTaskTerminalCleanupConfirmation(false)}
            onConfirm={() => resolveTaskTerminalCleanupConfirmation(true)}
          />
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {sourceWorkspaceLeaveDialogOpen ? (
          <TaskTableLayoutDecisionDialog
            open={sourceWorkspaceLeaveDialogOpen}
            title={appShellSettings.appLanguage === 'zh-CN' ? (globalAgentSettingsDirty ? '全局规则尚未保存' : '代码修改尚未保存') : 'Changes have not been saved'}
            description={appShellSettings.appLanguage === 'zh-CN' ? '未保存的修改会丢失。请保存、放弃修改，或取消本次操作。' : 'Unsaved changes will be lost. Save, discard changes, or cancel this action.'}
            busy={sourceWorkspaceSaveBusy}
            actions={[
              { id: 'cancel-source-leave', label: appShellSettings.appLanguage === 'zh-CN' ? '取消' : 'Cancel', onClick: cancelSourceWorkspaceLeave },
              {
                id: 'discard-source-leave',
                label: appShellSettings.appLanguage === 'zh-CN' ? '放弃' : 'Discard',
                variant: 'danger',
                onClick: discardSourceWorkspaceAndLeave,
              },
              {
                id: 'save-source-leave',
                label: appShellSettings.appLanguage === 'zh-CN' ? (globalAgentSettingsDirty ? '保存' : '保存全部') : globalAgentSettingsDirty ? 'Save' : 'Save all',
                variant: 'primary',
                onClick: () => void saveSourceWorkspaceAndLeave(),
              },
            ]}
            onCancel={cancelSourceWorkspaceLeave}
          />
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {taskTableLayoutLeaveDialogOpen ? (
          <TaskTableLayoutDecisionDialog
            open={taskTableLayoutLeaveDialogOpen}
            title={appShellSettings.appLanguage === 'zh-CN' ? '任务列表布局尚未保存' : 'Task list layout is not saved'}
            description={appShellSettings.appLanguage === 'zh-CN' ? '离开后，本次列显隐、排序、位置和宽度修改将丢失。' : 'Leaving now will discard your column visibility, sort, order, and width changes.'}
            actions={[
              {
                id: 'continue-editing',
                label: appShellSettings.appLanguage === 'zh-CN' ? '继续编辑' : 'Continue editing',
                onClick: cancelTaskTableLayoutLeave,
              },
              {
                id: 'discard-leave',
                label: appShellSettings.appLanguage === 'zh-CN' ? '放弃更改并离开' : 'Discard changes and leave',
                variant: 'danger',
                onClick: discardTaskTableLayoutAndLeave,
              },
              {
                id: 'save-leave',
                label: appShellSettings.appLanguage === 'zh-CN' ? '保存并离开' : 'Save and leave',
                variant: 'primary',
                onClick: beginSaveTaskTableLayoutAndLeave,
              },
            ]}
            onCancel={cancelTaskTableLayoutLeave}
          />
        ) : null}
      </MotionPresence>
      {!upstreamMainLayout && projectWorkspaceNavigationVisible && selectedProject ? (
        <ProjectWorkspaceNavigation
          project={selectedProject}
          projects={orderedProjects}
          onSelectProject={stableSelectNavProject}
          canCreateProject={projectCreationReady && !creatingProjectBusy}
          createProjectBusy={creatingProjectBusy}
          activeNavTarget={activeNavTarget}
          section={activeProjectSection}
          codeMode={projectCodeWorkspaceMode}
          language={appShellSettings.appLanguage}
          onOpen={stableOpenNavProjectSection}
          onNavigate={stableHandleMainNavigate}
          onCreateProject={stableOpenProjectCreateDialog}
          onCreateConversation={stableCreateConversation}
          conversationGroups={nativeConversationGroups}
          conversationStates={nativeConversationRuntimeStates}
        />
      ) : null}
      {!upstreamMainLayout && projectWorkspaceNavigationVisible ? <div className="project-workspace-status-bar" data-workspace-tool-slot="bottom" aria-hidden="true" /> : null}
      {activeNavTarget !== 'settings' && (upstreamMainLayout || !selectedProject || projectSessionSourceListVisible) ? (
        <SidebarNav
          notificationCenter={sidebarNotificationCenter}
          headerSearch={sidebarHeaderSearchVisible ? workspaceSearchTrigger : undefined}
          mainLayout={appShellSettings.mainLayout}
          activeNavTarget={activeNavTarget}
          activeProjectId={activeProjectId}
          activeProjectSection={activeProjectSection}
          activeProjectCodeMode={projectCodeWorkspaceMode}
          projects={orderedProjects}
          pinnedProjectIds={appShellSettings.pinnedProjectIds}
          collapsedProjectIds={appShellSettings.collapsedProjectIds}
          conversationFilters={appShellSettings.sidebarConversationFilters}
          onConversationFiltersChange={stableSaveSidebarConversationFilters}
          conversationGroups={nativeConversationGroups}
          selectedConversationId={selectedNativeConversationId}
          conversationStates={nativeConversationRuntimeStates}
          conversationListRecovering={nativeConversationStatusSyncState === 'stale' || nativeConversationStatusSyncState === 'reconnecting'}
          appLanguage={appShellSettings.appLanguage}
          canCreateProject={projectCreationReady && !creatingProjectBusy}
          createProjectBusy={creatingProjectBusy}
          onCreateProject={stableOpenProjectCreateDialog}
          onCreateConversation={stableCreateConversation}
          onSelectConversation={stableSelectConversation}
          onPrepareConversation={state.prioritizeConversation}
          onArchiveConversation={props.nativeConversationClient ? stableArchiveConversation : undefined}
          onCompleteTask={props.onUpdateTaskManagementStatus ? stableCompleteSidebarTask : undefined}
          onRenameConversation={props.nativeConversationClient ? stableRenameConversation : undefined}
          onNavigate={stableHandleMainNavigate}
          onOpenProjectSection={stableOpenProjectSection}
          onTogglePinnedProject={stableTogglePinnedProject}
          onToggleProjectCollapsed={stableToggleCollapsedProject}
          onRevealProjectInFinder={stableRevealProjectInFinder}
          onRenameProject={stableRenameProjectDisplayName}
          onPrepareProjectDelete={setPendingProjectDeleteId}
          onConfirmProjectDelete={stableDeleteProject}
          pendingProjectDeleteId={pendingProjectDeleteId}
        />
      ) : null}
      {/* 无项目时沿用首页三列布局，分隔列必须存在，避免内容误占一像素列。 */}
      {((upstreamMainLayout || !selectedProject) && activeNavTarget !== 'settings') || projectSessionSourceListVisible ? (
        <div
          className="project-sidebar-resizer"
          role="separator"
          aria-label={appShellSettings.appLanguage === 'zh-CN' ? '调整项目侧边栏宽度' : 'Resize project sidebar'}
          aria-orientation="vertical"
          aria-valuemin={PROJECT_SIDEBAR_MIN_WIDTH}
          aria-valuemax={projectSidebarMaximumWidth}
          aria-valuenow={projectSidebarWidth}
          aria-valuetext={appShellSettings.appLanguage === 'zh-CN' ? `${projectSidebarWidth} 像素` : `${projectSidebarWidth} pixels`}
          tabIndex={0}
          onDoubleClick={resetProjectSidebarWidth}
          onKeyDown={handleProjectSidebarResizeKeyDown}
          onPointerDown={handleProjectSidebarResizePointerDown}
        />
      ) : null}
      <section className={`workspace ai-workspace${upstreamMainLayout && selectedProject && (activeNavTarget === 'projects' || activeNavTarget === 'conversations') ? ' classic-project-workspace' : ''}`}>
        <ProjectToolsWorkspace
          project={projectToolsVisible ? selectedProject : undefined}
          open={projectGitOpen}
          sourceVisible={sourceVisible}
          fileSearchOpen={searchOpen && searchContext.origin === 'source'}
          terminalOpen={terminalProjectId === selectedProject?.id}
          terminalHostRef={setTerminalHost}
          onRevealSessionContext={revealSessionContext}
          mainRef={workspaceScrollRef}
          gitClient={props.nativeConversationClient}
          language={appShellSettings.appLanguage}
          onSnapshot={setProjectCodeGitSnapshot}
          comparisonEditors={comparisonEditors}
          onOpenGitEditor={stableOpenGitEditor}
          onOpenGit={stableOpenCurrentProjectGit}
          onClose={stableCloseProjectGit}
        >
          {activeNavTarget !== 'settings' && (!state.workspaceConversationRestorePending || snapshot.projects.length === 0) ? workspaceRestoreNotice : null}
          {sourceVisible && selectedProject ? (
            <section className="workspace-view workspace-view-project-code project-code-workspace" aria-label={codeWorkspaceZh ? '项目源码' : 'Project source'}>
              <div className="project-code-mode-host">
                <div className="project-code-mode-pane">
                  <Suspense key={activeSourceTarget?.project.localPath ?? selectedProject.localPath} fallback={routeLoading}>
                    <ProjectSourceWorkspace
                      key={activeSourceTarget?.project.id ?? selectedProject.id}
                      ref={setSourceRef}
                      ownerProjectId={selectedProject.id}
                      project={activeSourceTarget?.project ?? selectedProject}
                      language={appShellSettings.appLanguage}
                      preference={
                        activeSourceTarget?.project.id.startsWith('file-source:')
                          ? { activeFile: activeSourceTarget.relativePath || null, openFiles: activeSourceTarget.relativePath ? [activeSourceTarget.relativePath] : [], expandedDirectories: [], treeWidth: 240 }
                          : appShellSettings.codeWorkspaceByProject?.[selectedProject.id]
                      }
                      workspaceSelector={
                        <ProjectSourceWorktreeSelect
                          projectId={selectedProject.id}
                          currentRoot={activeSourceTarget?.project.id.startsWith('file-source:') ? activeSourceTarget.project.localPath : undefined}
                          language={appShellSettings.appLanguage}
                          onSelect={(workspace) => openProjectSection(selectedProject, 'code', 'source', workspace.project.id === selectedProject.id ? null : workspace)}
                        />
                      }
                      gitSnapshot={activeSourceTarget?.project.id.startsWith('file-source:') ? undefined : projectCodeGitSnapshot}
                      onBranchComparisonHost={attachComparisonEditor}
                      onPreferenceChange={activeSourceTarget?.project.id.startsWith('file-source:') ? undefined : (preference) => persistCodeWorkspacePreference(selectedProject.id, preference)}
                      onDirtyChange={setSourceWorkspaceDirty}
                      onOpenExternal={(relativePath, line) => props.onOpenSource?.({ sourceRef: relativePath, lineStart: line, projectRoot: activeSourceTarget?.project.localPath ?? selectedProject.localPath })}
                    />
                  </Suspense>
                </div>
              </div>
            </section>
          ) : null}
          {activeNavTarget === 'projects' && Object.values(homeSectionStates).some((entry) => entry.state === 'error') ? (
            <div className="workspace-query-status" role="status">
              {Object.entries(homeSectionStates)
                .filter(([, entry]) => entry.state === 'error')
                .map(([section, entry]) => (
                  <div key={section}>
                    <span>{section === 'attention' ? '会话摘要' : '集成状态'}读取失败。</span>
                    <VisibleApplicationError error={entry.error} language={appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en'} />
                  </div>
                ))}
              <Button unstyled type="button" onClick={() => setHomeRefreshRevision((revision) => revision + 1)}>
                重试
              </Button>
            </div>
          ) : null}
          <Suspense fallback={routeLoading}>
            {activeNavTarget === 'projects' && snapshot.projects.length === 0 ? (
              <ProjectStartGuide language={appShellSettings.appLanguage} busy={projectDirectoryChoosing || creatingProjectBusy} available={Boolean(props.onCreateCurrentProject)} onChooseFolder={() => chooseProjectDirectoryForCreate()} />
            ) : null}
            {activeNavTarget === 'skills' ? (
              <toolPages.extensions client={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} projectId={activeProjectId} onChooseDirectory={props.onChooseProjectDirectory} />
            ) : null}
            {/* 全局员工管理直接复用原页面，项目员工绑定仍由项目设置承载。 */}
            {activeNavTarget === 'digital-employees' ? <DigitalEmployeeTemplatesSettings client={props.commandClient ?? null} skillClient={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} /> : null}
            {activeNavTarget === 'digital-teams' ? (
              <Suspense fallback={null}>
                <toolPages.digitalTeams
                  key={`${digitalTeamTask?.id ?? 'team'}:${digitalTeamEntrySelection?.kind ?? 'manage'}:${digitalTeamEntrySelection?.kind === 'template' ? digitalTeamEntrySelection.templateId : digitalTeamEntrySelection?.kind === 'run' ? digitalTeamEntrySelection.runId : ''}`}
                  task={currentDigitalTeamTask}
                  onCreateTask={openTaskCreateForTeam}
                  initialSelection={digitalTeamEntrySelection}
                  onBackToTask={currentDigitalTeamTask ? returnFromDigitalTeam : undefined}
                  client={props.commandClient ?? null}
                  projects={snapshot.projects}
                  initialProjectId={activeProjectId}
                  language={appShellSettings.appLanguage}
                  onOpenConversation={async (projectId, conversationId) => {
                    if (!props.nativeConversationClient) return;
                    const choice = await props.nativeConversationClient.loadNativeConversationChoice(projectId, conversationId);
                    await selectNativeConversation(choice);
                  }}
                />
              </Suspense>
            ) : null}
            {/* 任务、会话和全局团队共用同一个任务创建入口。 */}
            <MotionPresence>
              {taskCreateModalOpen ? (
                <TaskCreateModal
                  zentaoClient={props.commandClient}
                  zentaoInstances={zentaoInstances}
                  onZentaoChange={(zentao) => setTaskCreateForm((current) => ({ ...current, zentao }))}
                  projects={snapshot.projects}
                  onProjectChange={(projectId) => setTaskCreateForm((current) => ({ ...current, projectId, parentTaskId: null }))}
                  open={taskCreateModalOpen}
                  copy={taskWorkspaceCopy}
                  form={taskCreateForm}
                  parentTasks={snapshot.tasks.filter((task) => task.projectId === taskCreateForm.projectId && taskHierarchyDepth(task, snapshot.tasks) < 3)}
                  error={taskCreateError}
                  busy={creatingTaskBusy}
                  sourceLoading={taskCopyLoading}
                  titleInputRef={taskCreateTitleInputRef}
                  onFormChange={updateTaskCreateForm}
                  onTaskTypeChange={updateTaskCreateType}
                  onPriorityChange={updateTaskCreatePriority}
                  onParentChange={(parentTaskId) => setTaskCreateForm((current) => ({ ...current, parentTaskId }))}
                  onAuthorizeFiles={authorizeTaskCreateFiles}
                  onMaterializeResources={materializeTaskCreateResources}
                  onReadClipboardResources={readTaskCreateClipboardResources}
                  onParseThirdPartyLink={(url, onMetadata) => props.onParseThirdPartyTaskLink?.(url, onMetadata) ?? Promise.resolve({ kind: 'unsupported', sourceUrl: url })}
                  onApplyThirdPartyTaskInfo={applyThirdPartyTaskExtract}
                  onOpenThirdPartyLink={openThirdPartyLinkInBrowser}
                  onAddAttachments={addTaskCreateAttachments}
                  onLoadAttachmentPreview={props.onLoadTaskAttachmentPreview}
                  onOpenAttachment={props.onOpenTaskAttachment}
                  onRemoveAttachment={removeTaskCreateAttachment}
                  onClose={closeTaskCreateModal}
                  onSubmit={(event, pushAfterCreate) => submitTaskCreateModal(event, pushAfterCreate)}
                />
              ) : null}
            </MotionPresence>
            {activeNavTarget === 'automations' ? <toolPages.automations client={props.commandClient ?? null} projects={snapshot.projects} language={appShellSettings.appLanguage} /> : null}

            {activeNavTarget !== 'settings' &&
            activeNavTarget !== 'skills' &&
            activeNavTarget !== 'digital-employees' &&
            activeNavTarget !== 'digital-teams' &&
            activeNavTarget !== 'automations' &&
            snapshot.projects.length > 0 &&
            (activeProjectSection === 'tasks' || activeProjectSection === 'sessions') ? (
              <section
                className={`workspace-view ${activeProjectSection === 'tasks' ? 'workspace-view-project-tasks' : 'workspace-view-project-sessions'}`}
                aria-label={activeProjectSection === 'tasks' ? taskWorkspaceCopy.viewAria : sessionWorkspaceCopy.viewAria}
              >
                <section
                  className={`workspace-detail-pane ${activeProjectSection === 'tasks' ? 'task-management-detail-pane' : 'conversation-detail-pane'}`}
                  aria-label={activeProjectSection === 'tasks' ? taskWorkspaceCopy.detailAria : sessionWorkspaceCopy.detailAria}
                >
                  {activeProjectSection === 'tasks' ? (
                    <>
                      {/* 默认仍是完整宽度的任务列表；看板可按项目切换，只有全页详情会临时替换任务工作区。 */}
                      {taskDetailPaneTask && taskDetailPresentation === 'full_page' ? (
                        <section className="task-detail-full-page" aria-label={taskDetailPresentationLabel}>
                          <header className="task-detail-presentation-header">
                            <Button variant="secondary" size="compact" onClick={closeTaskDetail}>
                              {appShellSettings.appLanguage === 'zh-CN' ? '返回任务' : 'Back to tasks'}
                            </Button>
                            <strong>{taskDetailPresentationLabel}</strong>
                          </header>
                          {renderTaskDetailPaneContent()}
                        </section>
                      ) : (
                        <TaskWorkspace
                          projectName={selectedProject?.name}
                          tasks={currentProjectTasks}
                          boardTasks={visibleTasks}
                          selectedTaskId={taskDetailPaneTaskId}
                          selectedTaskIds={selectedTaskIds}
                          searchQuery={taskSearchQuery}
                          statusFilter={taskStatusFilter}
                          tagFilter={taskTagFilter}
                          deadlineFilter={state.taskDeadlineFilter}
                          deadlineNow={state.taskDeadlineNow}
                          onDeadlineFilterChange={state.setTaskDeadlineFilter}
                          statusOptions={taskStatusFilterValues}
                          statusLabels={activeTaskManagementStatusLabels}
                          statusDefinitions={activeTaskManagementStatusConfig.statuses}
                          completedStatusId={activeTaskManagementStatusConfig.roles.completedStatusId}
                          cancelledStatusId={activeTaskManagementStatusConfig.roles.cancelledStatusId}
                          runStatusLabels={taskAgentRunStatusLabels[appShellSettings.appLanguage]}
                          priorityOptions={taskWorkspaceCopy.taskCreatePriorityOptions}
                          copy={taskWorkspaceCopy}
                          appLanguage={appShellSettings.appLanguage}
                          runtime={runtime}
                          runtimeSessions={runtimeSessions}
                          taskConversations={currentTaskConversationChoices}
                          conversationRunStatuses={nativeConversationTaskRunStatuses}
                          taskTableColumns={activeTaskTableColumns}
                          taskTableEnumSortOrders={taskTableEnumSortOrders}
                          taskTableLayoutDirty={taskTableLayoutDirty}
                          taskTableLayoutSaveBusy={taskTableLayoutSaveBusy}
                          creatingTaskBusy={creatingTaskBusy}
                          pendingTaskStatuses={pendingTaskStatuses}
                          bulkActionBusy={updatingTaskBusy}
                          bulkActionStatus={taskBulkActionStatus}
                          modelPushEntry={taskWorkspaceModelPushEntry}
                          taskActionBusy={updatingTaskBusy}
                          listState={activeProjectId && !taskQuery.pages[activeProjectId]?.loaded ? (taskQuery.pages[activeProjectId]?.state === 'error' ? 'error' : 'loading') : 'ready'}
                          hasMoreTasks={activeProjectId ? taskQuery.pages[activeProjectId]?.hasMore : false}
                          loadingMoreTasks={activeProjectId ? taskQuery.pages[activeProjectId]?.state === 'loading' : false}
                          taskPageError={activeProjectId ? taskQuery.pages[activeProjectId]?.error : null}
                          onLoadMoreTasks={activeProjectId ? stableLoadMoreTasks : undefined}
                          activeProjectId={activeProjectId}
                          pageViewMode={taskPageViewMode}
                          taskBoardSnapshot={activeProjectId ? (taskBoardSnapshots[activeProjectId] ?? null) : null}
                          taskBoardLoading={activeProjectId ? Boolean(taskBoardLoadState[activeProjectId]?.loading) : false}
                          taskBoardError={activeProjectId ? (taskBoardLoadState[activeProjectId]?.error ?? null) : null}
                          onSearchChange={setTaskSearchQuery}
                          onStatusFilterChange={stableSaveTaskStatusFilter}
                          onTagFilterChange={setTaskTagFilter}
                          onTaskTableColumnsChange={stableTaskTableColumnsChange}
                          onSaveTaskTableLayout={stableSaveTaskTableLayout}
                          onCreateTask={stableOpenTaskCreateModal}
                          onOpenZentaoImport={zentaoInstances.length ? stableOpenZentaoImport : undefined}
                          onOpenTaskDetail={stableOpenTaskDetail}
                          onPushTaskToNewConversation={stablePushTaskToNewConversation}
                          onOpenTaskCodeDelivery={stableOpenTaskCodeDelivery}
                          onDeleteTask={stableDeleteTask}
                          onOpenTaskConversation={stableOpenTaskConversation}
                          onPageViewModeChange={stablePageViewModeChange}
                          onReloadTaskBoard={activeProjectId ? stableReloadTaskBoard : undefined}
                          onUpdateTaskBoard={stableUpdateTaskBoard}
                          onMoveTaskBoardTask={stableMoveTaskBoardTask}
                          onLoadTaskAttachmentPreview={props.onLoadTaskAttachmentPreview}
                          onToggleTaskSelection={stableToggleTaskSelection}
                          onToggleAllVisibleTaskSelection={stableToggleAllVisibleTaskSelection}
                          onClearTaskSelection={stableClearTaskSelection}
                          onTaskStatusChange={stableTaskStatusChange}
                          onTaskPriorityChange={stableTaskPriorityChange}
                          onBulkTaskStatusChange={stableBulkTaskStatusChange}
                          onBulkTaskDelete={stableBulkTaskDelete}
                          onRetryTaskList={activeProjectId ? stableRetryTaskList : undefined}
                          onOpenProjectCode={selectedProject ? stableOpenCurrentProjectCode : undefined}
                          controlBusyProps={controlBusyProps}
                        />
                      )}

                      <ZentaoImportModal
                        instances={zentaoInstances}
                        open={zentaoImportOpen && zentaoInstances.length > 0}
                        language={appShellSettings.appLanguage}
                        client={props.commandClient}
                        projectId={activeProjectId}
                        projectName={selectedProject?.name}
                        existingTasks={snapshot.tasks}
                        onImported={mergeTaskRecord}
                        onClose={() => setZentaoImportOpen(false)}
                      />
                    </>
                  ) : sessionDrawerTarget ? null : state.workspaceConversationRestorePending ? (
                    (workspaceRestoreNotice ?? routeLoading)
                  ) : (
                    // 任务详情抽屉打开时保留会话正文和滚动位置，供关闭后继续阅读。
                    renderNativeConversationWorkspace(stableOpenTaskDetailFromSession)
                  )}

                  <MotionPresence>
                    {taskModelPushModalOpen && modelSetupTask ? (
                      <TaskModelPushModal
                        open={taskModelPushModalOpen}
                        language={appShellSettings.appLanguage}
                        task={modelSetupTask}
                        projectName={snapshot.projects.find((project) => project.id === modelSetupTask.projectId)?.name}
                        capabilities={taskModelPushCapabilities}
                        runtimeCapabilities={taskModelPushRuntimeCapabilities}
                        form={taskModelPushForm}
                        status={taskModelPushStatus}
                        refreshingRepositoryId={taskModelPushRefreshingRepositoryId}
                        error={taskModelPushError}
                        skillClient={props.nativeConversationClient ?? null}
                        environmentClient={props.nativeConversationClient ?? null}
                        onChange={setTaskModelPushForm}
                        onRefreshRepository={(repositoryId) => refreshTaskModelPushRepository(repositoryId)}
                        onRefreshLocalRepositories={() => domainActions.refreshTaskModelPushRepositories()}
                        onConnectModel={() => modelSetup.open('choose', taskModelSetupContext ?? null)}
                        onRetryModels={() => domainActions.refreshTaskModelPushModels().catch(() => undefined)}
                        onClose={closeTaskModelPush}
                        onSubmit={(event) => submitTaskModelPush(event)}
                      />
                    ) : null}
                  </MotionPresence>
                  <MotionPresence>
                    {Boolean(taskGitMergeTaskId) && (snapshot.tasks.find((task) => task.id === taskGitMergeTaskId) ?? null) ? (
                      <TaskGitMergeModal
                        open={Boolean(taskGitMergeTaskId)}
                        language={appShellSettings.appLanguage}
                        task={snapshot.tasks.find((task) => task.id === taskGitMergeTaskId) ?? null}
                        projectName={snapshot.projects.find((project) => project.id === snapshot.tasks.find((task) => task.id === taskGitMergeTaskId)?.projectId)?.name}
                        currentConversationWorkspaceId={selectedNativeConversation?.taskId === taskGitMergeTaskId ? selectedNativeConversation.workspaceId : null}
                        refreshRevision={taskGitDeliveryRevision}
                        client={props.nativeConversationClient ?? null}
                        executionReady={executionHostSupportsConversationSource(props.executionHostTransition, 'conflict_resolution')}
                        onQueueConflictAiStart={persistPendingConflictAiStart}
                        onChanged={() => (taskGitMergeTaskId ? Promise.all([refreshNativeConversationChoices(taskGitMergeTaskId), refreshOpenTaskEvents(taskGitMergeTaskId)]).then(() => undefined) : Promise.resolve())}
                        onOpenConversation={(taskId, conversationId) => openTaskConflictAiConversation(taskId, conversationId)}
                        onClose={() => {
                          // 关闭后再刷新共享快照，避免提交过程中重置交付弹窗的文件选择。
                          if (taskGitMergeTaskId) taskGitDeliveryChangedRef.current(taskGitMergeTaskId);
                          setTaskGitMergeTaskId(null);
                        }}
                      />
                    ) : null}
                  </MotionPresence>
                  <MotionPresence>
                    {taskDetailPaneTask && taskDetailPresentation === 'side_peek' ? (
                      <WorkspaceDrawer
                        presentation="floating"
                        backdrop="dimmed"
                        size="standard"
                        label={taskDetailPresentationLabel}
                        backdropLabel={taskWorkspaceCopy.detailPaneBackdrop}
                        closeLabel={taskWorkspaceCopy.detailPaneClose}
                        className="task-detail-floating-drawer"
                        portalStyle={workspaceDrawerPortalStyle}
                        onClose={closeTaskDetail}
                      >
                        {renderTaskDetailPaneContent()}
                      </WorkspaceDrawer>
                    ) : null}
                  </MotionPresence>
                  <MotionPresence>
                    {taskDetailPaneTask && taskDetailPresentation === 'center_peek' ? (
                      <ModalPortal rootClassName="task-detail-center-portal" backdropClassName="task-detail-center-backdrop" onDismiss={closeTaskDetail} role="dialog" aria-label={taskDetailPresentationLabel}>
                        <section className="task-detail-center-dialog" data-modal-surface="dialog">
                          <header className="task-detail-presentation-header">
                            <strong>{taskDetailPresentationLabel}</strong>
                            <Button variant="secondary" size="compact" onClick={closeTaskDetail} aria-label={taskWorkspaceCopy.detailPaneClose}>
                              {appShellSettings.appLanguage === 'zh-CN' ? '关闭' : 'Close'}
                            </Button>
                          </header>
                          {renderTaskDetailPaneContent()}
                        </section>
                      </ModalPortal>
                    ) : null}
                  </MotionPresence>

                  <MotionPresence>
                    {conversationDrawer ? (
                      <WorkspaceDrawer
                        presentation="sheet"
                        backdrop="dimmed"
                        size="wide"
                        label={sessionWorkspaceCopy.secondaryDrawerLabel}
                        backdropLabel={sessionWorkspaceCopy.secondaryDrawerBackdrop}
                        closeLabel={sessionWorkspaceCopy.secondaryDrawerClose}
                        className={`conversation-drawer conversation-drawer-shell conversation-drawer-sheet-${conversationDrawer}`}
                        portalStyle={workspaceDrawerPortalStyle}
                        onClose={() => setConversationDrawer(undefined)}
                      >
                        {conversationDrawer === 'runtime' ? (
                          <section className="product-drawer-pane conversation-drawer-sheet conversation-drawer-sheet-runtime runtime-workbench" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeEnvironment}>
                            {/* Runtime 抽屉只表达真实运行能力和确认状态，按“状态、适配器、高风险、会话、日志”连续行组织。 */}
                            <div className="drawer-header-row">
                              <strong>{sessionWorkspaceCopy.runtimeDrawer.runtimeEnvironment}</strong>
                              <Button unstyled type="button" onClick={loadRuntimeStatus} disabled={!props.onLoadRuntimeStatus || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                {sessionWorkspaceCopy.runtimeDrawer.refresh}
                              </Button>
                            </div>
                            <section className="runtime-status-row-list" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeStatus}>
                              <div className="runtime-capability-state-row">
                                <strong>{runtime.aiCli.name}</strong>
                                <span>{runtime.aiCli.available ? sessionWorkspaceCopy.runtimeDrawer.detectedCommand(runtime.aiCli.command) : sessionWorkspaceCopy.runtimeDrawer.waitingForCommand(runtime.aiCli.command)}</span>
                              </div>
                              <div className="runtime-capability-state-row">
                                <strong>{sessionWorkspaceCopy.runtimeDrawer.terminalBackend}</strong>
                                <span>{runtime.terminal?.pty.available ? (appShellSettings.appLanguage === 'zh-CN' ? '交互式终端' : 'Interactive terminal') : appShellSettings.appLanguage === 'zh-CN' ? '命令输出' : 'Command output'}</span>
                                <em>
                                  {runtime.terminal
                                    ? runtime.terminal.pty.available
                                      ? appShellSettings.appLanguage === 'zh-CN'
                                        ? '可以输入命令并查看输出。'
                                        : 'Enter commands and view their output.'
                                      : appShellSettings.appLanguage === 'zh-CN'
                                        ? '可以查看命令输出，暂不支持交互式输入。'
                                        : 'Command output is available; interactive input is not supported.'
                                    : sessionWorkspaceCopy.runtimeDrawer.terminalPending}
                                </em>
                              </div>
                            </section>
                            {runtimeAdapters.length > 0 ? (
                              <section className="runtime-adapter-list runtime-adapter-row-list" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeAdaptersAria}>
                                <strong>{sessionWorkspaceCopy.runtimeDrawer.runtimeAdaptersTitle}</strong>
                                {runtimeAdapters.map((adapter) => {
                                  const checked = runtimeAdapterChecks[adapter.id];
                                  return (
                                    <div className="runtime-adapter-row" key={adapter.id}>
                                      <span className="runtime-row-copy">
                                        <strong>{formatRuntimeAdapterDisplayName(adapter.id, runtimeAdapters, sessionWorkspaceCopy.runtimeDrawer)}</strong>
                                        <span>
                                          {adapter.command} ·{' '}
                                          {checked ? (checked.available ? sessionWorkspaceCopy.runtimeDrawer.adapterAvailable : sessionWorkspaceCopy.runtimeDrawer.adapterUnavailable) : sessionWorkspaceCopy.runtimeDrawer.adapterUnchecked}
                                        </span>
                                        <small>{formatRuntimeAdapterDetectionFacts(adapter, checked, appShellSettings.appLanguage)}</small>
                                      </span>
                                      <span className="runtime-row-command-rail">
                                        <Button unstyled type="button" onClick={() => checkRuntimeAdapter(adapter.id)} disabled={loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                          {sessionWorkspaceCopy.runtimeDrawer.checkAdapter}
                                        </Button>
                                      </span>
                                    </div>
                                  );
                                })}
                              </section>
                            ) : null}
                            {runtimeAdapters.some((adapter) => adapter.id === 'generic') ? (
                              <section className="runtime-generic-shell-risk-list runtime-generic-shell-row-list" aria-label={sessionWorkspaceCopy.runtimeDrawer.genericShellRiskAria}>
                                <strong>{sessionWorkspaceCopy.runtimeDrawer.genericShellRiskTitle}</strong>
                                {/* Generic shell 会启动真实本机命令，输入、预览、确认状态必须拆开，避免被误解为普通表单。 */}
                                <section className="runtime-generic-shell-input-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.genericShellCommandAria}>
                                  <span className="runtime-generic-shell-copy">
                                    <strong>{sessionWorkspaceCopy.runtimeDrawer.genericShellCommandTitle}</strong>
                                    <small>{sessionWorkspaceCopy.runtimeDrawer.genericShellCommandHelp}</small>
                                  </span>
                                  <span className="runtime-generic-shell-field">
                                    <input
                                      aria-label={sessionWorkspaceCopy.runtimeDrawer.genericShellCommandAria}
                                      placeholder={sessionWorkspaceCopy.runtimeDrawer.genericShellCommandPlaceholder}
                                      value={runtimeGenericShellCommand}
                                      onChange={(event) => {
                                        setRuntimeGenericShellCommand(event.currentTarget.value);
                                        setRuntimeGenericShellCriticalConfirmation('');
                                        setRuntimeConfirmation(undefined);
                                        setRuntimeConfirmationCommand('');
                                        setRuntimeConfirmationStatus({ kind: 'changed' });
                                      }}
                                    />
                                  </span>
                                </section>
                                <section className="runtime-shell-preview-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.commandPreviewAria}>
                                  <span className="runtime-generic-shell-copy">
                                    <strong>{sessionWorkspaceCopy.runtimeDrawer.commandPreviewTitle}</strong>
                                    <small>{sessionWorkspaceCopy.runtimeDrawer.commandPreviewHelp}</small>
                                  </span>
                                  <span>{runtimeGenericShellCommand.trim() ? `sh -lc ${runtimeGenericShellCommand.trim()}` : sessionWorkspaceCopy.runtimeDrawer.emptyShellCommand}</span>
                                  <em>{sessionWorkspaceCopy.runtimeDrawer.genericShellRiskSummary(localizedGenericShellRisk.label, localizedGenericShellRisk.reason)}</em>
                                </section>
                                {genericShellRisk.level === 'critical' ? (
                                  <section className="runtime-generic-shell-input-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.criticalPhraseAria}>
                                    <span className="runtime-generic-shell-copy">
                                      <strong>{sessionWorkspaceCopy.runtimeDrawer.criticalPhraseTitle}</strong>
                                      <small>{sessionWorkspaceCopy.runtimeDrawer.criticalPhraseHelp(GENERIC_SHELL_CRITICAL_CONFIRMATION_PHRASE)}</small>
                                    </span>
                                    <span className="runtime-generic-shell-field">
                                      <input
                                        aria-label={sessionWorkspaceCopy.runtimeDrawer.criticalPhraseAria}
                                        placeholder={GENERIC_SHELL_CRITICAL_CONFIRMATION_PHRASE}
                                        value={runtimeGenericShellCriticalConfirmation}
                                        onChange={(event) => setRuntimeGenericShellCriticalConfirmation(event.currentTarget.value)}
                                      />
                                    </span>
                                  </section>
                                ) : null}
                                <section className="runtime-generic-shell-state-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.confirmationStateAria}>
                                  <span className="runtime-generic-shell-copy">
                                    <strong>{sessionWorkspaceCopy.runtimeDrawer.confirmationStateTitle}</strong>
                                    <small>{sessionWorkspaceCopy.runtimeDrawer.confirmationStateHelp}</small>
                                  </span>
                                  <span>{runtimeConfirmationStatusCopy}</span>
                                </section>
                                {runtimeConfirmation?.status === 'rejected' ? (
                                  <section className="runtime-generic-shell-rejected-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.rejectedAria}>
                                    <span className="runtime-generic-shell-copy">
                                      <strong>{sessionWorkspaceCopy.runtimeDrawer.rejectedTitle}</strong>
                                      <small>{sessionWorkspaceCopy.runtimeDrawer.rejectedHelp}</small>
                                    </span>
                                    <span>{runtimeConfirmation.rejectedReason ?? sessionWorkspaceCopy.runtimeDrawer.rejectedReasonFallback}</span>
                                  </section>
                                ) : null}
                                <div className="runtime-generic-shell-command-rail">
                                  <Button
                                    unstyled
                                    type="button"
                                    onClick={createGenericRuntimeConfirmation}
                                    disabled={!props.onCreateRuntimeConfirmation || !activeProjectId || !runtimeGenericShellCommand.trim() || loadingRuntimeBusy}
                                    {...controlBusyProps(loadingRuntimeBusy)}
                                  >
                                    {sessionWorkspaceCopy.runtimeDrawer.createGenericShellConfirmation}
                                  </Button>
                                  {runtimeConfirmation?.status === 'pending' ? (
                                    <Button unstyled type="button" onClick={rejectGenericRuntimeConfirmation} disabled={!props.onRejectRuntimeOperation || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                      {sessionWorkspaceCopy.runtimeDrawer.rejectGenericShellConfirmation}
                                    </Button>
                                  ) : null}
                                  {runtimeConfirmation?.status !== 'rejected' ? (
                                    <Button
                                      unstyled
                                      type="button"
                                      onClick={confirmAndStartGenericRuntime}
                                      disabled={!props.onConfirmRuntimeOperation || !runtimeConfirmation || runtimeConfirmation.status !== 'pending' || !genericShellCriticalConfirmed || loadingRuntimeBusy}
                                      {...controlBusyProps(loadingRuntimeBusy)}
                                    >
                                      {sessionWorkspaceCopy.runtimeDrawer.confirmAndStartGenericShell}
                                    </Button>
                                  ) : null}
                                </div>
                                {runtimeConfirmation?.status === 'pending' ? (
                                  <section className="runtime-generic-shell-state-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.rejectImpactAria}>
                                    <span className="runtime-generic-shell-copy">
                                      <strong>{sessionWorkspaceCopy.runtimeDrawer.rejectImpactTitle}</strong>
                                      <small>{sessionWorkspaceCopy.runtimeDrawer.rejectImpactHelp}</small>
                                    </span>
                                    <span>{sessionWorkspaceCopy.runtimeDrawer.rejectImpactBody}</span>
                                  </section>
                                ) : null}
                              </section>
                            ) : null}
                            <section className="runtime-session-list runtime-session-row-list" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeSessions}>
                              <div className="drawer-header-row">
                                <strong>{sessionWorkspaceCopy.runtimeDrawer.runtimeSessions}</strong>
                                <Button unstyled type="button" onClick={startRuntimeSession} disabled={!activeProjectId || !runtime.aiCli.available || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                  {sessionWorkspaceCopy.runtimeDrawer.startRuntimeSession}
                                </Button>
                              </div>
                              <div className="runtime-session-filter-grid runtime-session-filter-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeSessionSearch}>
                                {/* 会话筛选拆成显式搜索行和开关行，避免 label 把输入、复选框和布局语义混在一起。 */}
                                <section className="runtime-session-filter-control-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.searchSessions}>
                                  <span className="runtime-session-filter-copy">
                                    <strong>{sessionWorkspaceCopy.runtimeDrawer.searchSessions}</strong>
                                    <small>{sessionWorkspaceCopy.runtimeDrawer.searchSessionsHelp}</small>
                                  </span>
                                  <span className="runtime-session-filter-field">
                                    <input type="search" aria-label={sessionWorkspaceCopy.runtimeDrawer.searchSessions} value={runtimeSearchQuery} onChange={(event) => setRuntimeSearchQuery(event.currentTarget.value)} />
                                  </span>
                                </section>
                                <span className="runtime-session-filter-toggle-row">
                                  <input aria-label={sessionWorkspaceCopy.runtimeDrawer.favoritesOnly} type="checkbox" checked={runtimeFavoriteOnly} onChange={(event) => setRuntimeFavoriteOnly(event.currentTarget.checked)} />
                                  <span>{sessionWorkspaceCopy.runtimeDrawer.favoritesOnly}</span>
                                </span>
                                <span className="runtime-session-filter-toggle-row">
                                  <input aria-label={sessionWorkspaceCopy.runtimeDrawer.showArchived} type="checkbox" checked={runtimeShowArchived} onChange={(event) => setRuntimeShowArchived(event.currentTarget.checked)} />
                                  <span>{sessionWorkspaceCopy.runtimeDrawer.showArchived}</span>
                                </span>
                                <Button unstyled type="button" onClick={refreshRuntimeSessions} disabled={!props.onLoadRuntimeSessions || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                  {sessionWorkspaceCopy.runtimeDrawer.applyFilters}
                                </Button>
                              </div>
                              {runtimeSessions.length === 0 ? (
                                <span className="runtime-session-empty-row">{sessionWorkspaceCopy.runtimeDrawer.emptyRuntimeSessions}</span>
                              ) : (
                                runtimeSessions.slice(0, 5).map((session) => (
                                  <div className="runtime-session-row" key={session.id}>
                                    <span className="runtime-row-copy">
                                      <strong>{[session.command, ...session.args].join(' ')}</strong>
                                      <span>
                                        {formatRuntimeSessionStatus(session.status, sessionWorkspaceCopy.runtimeDrawer)} · {session.cwd}
                                      </span>
                                      <small>{session.summary ?? sessionWorkspaceCopy.runtimeDrawer.sessionSummaryFallback}</small>
                                    </span>
                                    <div className="runtime-session-action-rail" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeSessionActionsAria}>
                                      {/* 会话行先暴露高频主操作，低频整理/导出/删除收进第二行动作，避免继续复用任务按钮堆。 */}
                                      <span className="runtime-session-primary-command-rail">
                                        <Button unstyled type="button" onClick={() => generateRuntimeSessionSummary(session.id)}>
                                          {sessionWorkspaceCopy.runtimeDrawer.generateSummary}
                                        </Button>
                                        <Button unstyled type="button" onClick={() => createTaskFromRuntimeSession(session)}>
                                          {sessionWorkspaceCopy.runtimeDrawer.createTaskFromSession}
                                        </Button>
                                      </span>
                                      <span className="runtime-session-secondary-command-rail">
                                        <Button unstyled type="button" onClick={() => setRuntimeSessionFavorite(session)}>
                                          {session.favorite ? sessionWorkspaceCopy.runtimeDrawer.unfavoriteSession : sessionWorkspaceCopy.runtimeDrawer.favoriteSession}
                                        </Button>
                                        {session.archived ? (
                                          <Button unstyled type="button" onClick={() => restoreRuntimeSession(session.id)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.restoreSession}
                                          </Button>
                                        ) : (
                                          <Button unstyled type="button" onClick={() => archiveRuntimeSession(session.id)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.archiveSession}
                                          </Button>
                                        )}
                                        <Button unstyled type="button" onClick={() => exportRuntimeLogs(session.id)}>
                                          {sessionWorkspaceCopy.runtimeDrawer.exportCurrentLog}
                                        </Button>
                                        <Button unstyled type="button" className="runtime-session-danger-action" onClick={() => deleteRuntimeSession(session.id)}>
                                          {sessionWorkspaceCopy.runtimeDrawer.deleteSession}
                                        </Button>
                                      </span>
                                    </div>
                                    {session.status === 'running' ? (
                                      <section className="runtime-session-live-controls" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeInputAria}>
                                        {/* 运行中输入拆成说明列和控件列，避免 label 包住按钮造成抽屉内部继续像临时表单。 */}
                                        <section className="runtime-session-compose-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeInputSendAria}>
                                          <span className="runtime-session-compose-copy">
                                            <strong>{sessionWorkspaceCopy.runtimeDrawer.runtimeInputTitle}</strong>
                                            <small>{sessionWorkspaceCopy.runtimeDrawer.runtimeInputHelp}</small>
                                          </span>
                                          <span className="runtime-session-compose-field">
                                            <input aria-label={sessionWorkspaceCopy.runtimeDrawer.runtimeInputAria} value={runtimeInput} onChange={(event) => setRuntimeInput(event.currentTarget.value)} />
                                            <Button unstyled type="button" onClick={() => sendRuntimeInput(session.id)} disabled={!runtimeInput.trim() || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                              {sessionWorkspaceCopy.runtimeDrawer.sendRuntimeInput}
                                            </Button>
                                          </span>
                                        </section>
                                        <span className="runtime-session-terminal-command-rail" aria-label={sessionWorkspaceCopy.runtimeDrawer.terminalControlsAria}>
                                          <Button unstyled type="button" onClick={() => interruptRuntimeSession(session.id)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.interrupt}
                                          </Button>
                                          <Button unstyled type="button" onClick={() => resizeRuntimeSession(session.id)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.resizeTerminal}
                                          </Button>
                                          <Button unstyled type="button" onClick={() => loadRuntimeTerminalSnapshot(session.id)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.loadTerminalSnapshot}
                                          </Button>
                                          <Button unstyled type="button" className="runtime-session-stop-action" onClick={() => stopRuntimeSession(session.id)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.stopSession}
                                          </Button>
                                        </span>
                                      </section>
                                    ) : null}
                                    {session.status === 'orphan_detected' ? (
                                      <section className="runtime-session-orphan-controls" aria-label={sessionWorkspaceCopy.runtimeDrawer.orphanControlsAria}>
                                        {/* 孤儿会话只保留风险说明和终止入口，避免伪装成可继续输入的运行中表单。 */}
                                        <span className="runtime-session-orphan-copy">
                                          <strong>{sessionWorkspaceCopy.runtimeDrawer.orphanTitle(session.pid ?? sessionWorkspaceCopy.runtimeDrawer.unknownPid)}</strong>
                                          <small>{sessionWorkspaceCopy.runtimeDrawer.orphanHelp}</small>
                                        </span>
                                        <span className="runtime-session-orphan-command-rail">
                                          <Button unstyled type="button" className="runtime-session-orphan-stop-action" onClick={() => stopRuntimeSession(session.id)}>
                                            {sessionWorkspaceCopy.runtimeDrawer.orphanStop}
                                          </Button>
                                        </span>
                                      </section>
                                    ) : null}
                                  </div>
                                ))
                              )}
                            </section>
                            {runtimeLogs.length > 0 ? (
                              <section className="runtime-log-workbench" aria-label={sessionWorkspaceCopy.runtimeDrawer.logsAria}>
                                <div className="runtime-log-toolbar">
                                  <span className="runtime-log-title">
                                    <strong>{sessionWorkspaceCopy.runtimeDrawer.logsTitle}</strong>
                                    <small>{sessionWorkspaceCopy.runtimeDrawer.logsHelp}</small>
                                  </span>
                                  <span className="runtime-log-command-rail" aria-label={sessionWorkspaceCopy.runtimeDrawer.logActionsAria}>
                                    {/* Runtime 日志抽屉只保留一条工具栏：搜索、复制、折叠和导出聚合到同一组，避免表单和按钮继续散落。 */}
                                    <Button unstyled type="button" onClick={copyRuntimeLogs}>
                                      {sessionWorkspaceCopy.runtimeDrawer.copyLogs}
                                    </Button>
                                    <Button unstyled type="button" onClick={() => setRuntimeLogsCollapsed((current) => !current)}>
                                      {runtimeLogsCollapsed ? sessionWorkspaceCopy.runtimeDrawer.expandLogs : sessionWorkspaceCopy.runtimeDrawer.collapseLogs}
                                    </Button>
                                    <span className="sr-only">{sessionWorkspaceCopy.runtimeDrawer.expandLogs}</span>
                                    <Button unstyled type="button" onClick={() => exportRuntimeLogs(runtimeLogs[0]?.sessionId ?? '')}>
                                      {sessionWorkspaceCopy.runtimeDrawer.exportCurrentLog}
                                    </Button>
                                  </span>
                                </div>
                                <section className="runtime-log-search-control-row" aria-label={sessionWorkspaceCopy.runtimeDrawer.logSearchAria}>
                                  <span className="runtime-log-search-copy">
                                    <strong>{sessionWorkspaceCopy.runtimeDrawer.logSearchTitle}</strong>
                                    <small>{sessionWorkspaceCopy.runtimeDrawer.logSearchHelp}</small>
                                  </span>
                                  <span className="runtime-log-search-field">
                                    <input type="search" aria-label={sessionWorkspaceCopy.runtimeDrawer.logSearchTitle} value={runtimeLogSearchQuery} onChange={(event) => setRuntimeLogSearchQuery(event.currentTarget.value)} />
                                  </span>
                                </section>
                                <div className="runtime-log-state-row">
                                  <small>{sessionWorkspaceCopy.runtimeDrawer.logExportState(runtimeLogExportStatusCopy, runtimeLogCopyStatusCopy)}</small>
                                  <span className="log-legend">{sessionWorkspaceCopy.runtimeDrawer.logLegend}</span>
                                </div>
                                <div className="runtime-log-stream" aria-label={sessionWorkspaceCopy.runtimeDrawer.rawOutputAria}>
                                  <RuntimeXtermPane
                                    logs={runtimeLogs}
                                    enabled={runtimeStatus?.terminal?.provider === 'node-pty' && runtimeStatus.terminal.pty.available === true}
                                    ariaLabel={sessionWorkspaceCopy.runtimeDrawer.terminalAria}
                                  />
                                  {!runtimeLogsCollapsed ? <code className="runtime-log-line output">{projectedRuntimeLogOutput}</code> : <span>{sessionWorkspaceCopy.runtimeDrawer.collapsedLogs}</span>}
                                </div>
                              </section>
                            ) : null}
                          </section>
                        ) : null}

                        {conversationDrawer === 'changes' ? (
                          <section className="product-drawer-pane conversation-drawer-sheet conversation-drawer-sheet-changes conversation-change-workbench" aria-label={secondaryDrawerCopy.changesLabel}>
                            <div className="drawer-header-row">
                              <strong>{gitDiffCopy.title}</strong>
                              <Button unstyled type="button" onClick={loadGitDiff} disabled={!props.onLoadGitDiff || loadingDiffBusy} {...controlBusyProps(loadingDiffBusy)}>
                                {loadingDiffBusy ? secondaryDrawerCopy.loadingDiff : secondaryDrawerCopy.loadDiff}
                              </Button>
                            </div>
                            {changedFiles.length === 0 ? (
                              <section className="conversation-change-empty-row" aria-label={secondaryDrawerCopy.noLoadedChangesAria}>
                                <span className="conversation-change-file-copy">
                                  <strong>{secondaryDrawerCopy.noLoadedChangesTitle}</strong>
                                  <small>{secondaryDrawerCopy.noLoadedChangesHelp}</small>
                                </span>
                              </section>
                            ) : (
                              <div className="conversation-change-file-list" aria-label={secondaryDrawerCopy.changedFilesAria}>
                                {changedFiles.slice(0, 12).map((file) => (
                                  <article className="conversation-change-file-row" key={file}>
                                    <span className="conversation-change-file-copy">
                                      <strong>{file}</strong>
                                      <small>{secondaryDrawerCopy.realGitDiffFile}</small>
                                    </span>
                                    <span className="conversation-change-file-meta">{secondaryDrawerCopy.loaded}</span>
                                  </article>
                                ))}
                              </div>
                            )}
                          </section>
                        ) : null}

                        {conversationDrawer === 'templates' ? (
                          <section className="product-drawer-pane conversation-drawer-sheet conversation-drawer-sheet-templates task-template-workbench" aria-label={secondaryDrawerCopy.templatesLabel}>
                            {/* 任务模板抽屉只负责选择真实模板并创建任务，模板说明和套用动作必须在同一行内可扫描。 */}
                            <div className="drawer-header-row">
                              <strong>{secondaryDrawerCopy.templatesLabel}</strong>
                              <Button unstyled type="button" onClick={loadTaskTemplates} disabled={!props.onLoadTaskTemplates || loadingTemplatesBusy} {...controlBusyProps(loadingTemplatesBusy)}>
                                {actionState === 'loading-templates' ? secondaryDrawerCopy.loadingTemplates : secondaryDrawerCopy.loadTemplates}
                              </Button>
                            </div>
                            <section className="task-template-list" aria-label={secondaryDrawerCopy.templateListAria}>
                              {taskTemplates.length === 0 ? (
                                <div className="task-template-empty-row" aria-label={secondaryDrawerCopy.emptyTemplatesAria}>
                                  <span className="task-template-copy">
                                    <strong>{secondaryDrawerCopy.emptyTemplatesTitle}</strong>
                                    <span>{secondaryDrawerCopy.emptyTemplatesHelp}</span>
                                  </span>
                                  <span className="task-template-command-rail">
                                    <Button unstyled type="button" onClick={loadTaskTemplates} disabled={!props.onLoadTaskTemplates || loadingTemplatesBusy} {...controlBusyProps(loadingTemplatesBusy)}>
                                      {actionState === 'loading-templates' ? secondaryDrawerCopy.loadingTemplates : secondaryDrawerCopy.loadTemplates}
                                    </Button>
                                  </span>
                                </div>
                              ) : (
                                taskTemplates.map((template) => (
                                  <div className="task-template-row" key={template.id}>
                                    <span className="task-template-copy">
                                      <strong>{template.name}</strong>
                                      <span>{template.description || (template.builtIn ? secondaryDrawerCopy.builtInTaskTemplate : secondaryDrawerCopy.projectTaskTemplate)}</span>
                                      <small>{template.builtIn ? secondaryDrawerCopy.builtInTemplate : secondaryDrawerCopy.projectTemplate}</small>
                                    </span>
                                    <span className="task-template-command-rail">
                                      <Button unstyled type="button" onClick={() => createTaskFromTemplate(template.id)}>
                                        {secondaryDrawerCopy.applyTemplate}
                                      </Button>
                                    </span>
                                  </div>
                                ))
                              )}
                            </section>
                          </section>
                        ) : null}
                      </WorkspaceDrawer>
                    ) : null}
                  </MotionPresence>
                </section>
              </section>
            ) : null}

            <MotionPresence>
              {sessionDrawerTarget ? (
                <WorkspaceDrawer
                  presentation="floating"
                  backdrop="dimmed"
                  size="wide"
                  label={appShellSettings.appLanguage === 'zh-CN' ? '当前会话' : 'Current conversation'}
                  backdropLabel={taskWorkspaceCopy.taskConversationDrawerBackdrop}
                  closeLabel={taskWorkspaceCopy.taskConversationDrawerClose}
                  headerAction={
                    <>
                      <Button variant="secondary" size="compact" onClick={() => openCurrentSearch()}>
                        {codeWorkspaceZh ? '搜索会话' : 'Search conversations'}
                      </Button>
                      <Button
                        variant="secondary"
                        size="compact"
                        disabled={!sessionDrawerReady}
                        onClick={() => {
                          if (sessionDrawerReady && selectedNativeConversation) return openNativeConversationPage(selectedNativeConversation);
                        }}
                      >
                        {appShellSettings.appLanguage === 'zh-CN' ? '进入会话页' : 'Open conversation page'}
                      </Button>
                    </>
                  }
                  className={`task-conversation-drawer session-codex-parity-v1 theme-${appShellSettings.appearance}`}
                  portalStyle={workspaceDrawerPortalStyle}
                  onClose={() => setSessionDrawerTarget(undefined)}
                >
                  {sessionDrawerReady ? (
                    renderNativeConversationWorkspace(stableOpenTaskDetailFromDrawer)
                  ) : sessionDrawerTarget.status === 'empty' ? (
                    <section className="task-conversation-drawer-loading" role="status">
                      <p>{appShellSettings.appLanguage === 'zh-CN' ? '此任务尚未创建会话。' : 'This task has no conversation yet.'}</p>
                    </section>
                  ) : sessionDrawerTarget.status === 'error' ? (
                    <section className="task-conversation-drawer-loading task-conversation-drawer-error" role="status">
                      <p>{taskWorkspaceCopy.taskConversationDrawerUnavailable}</p>
                      {sessionDrawerTarget.taskId ? (
                        <Button variant="secondary" size="compact" onClick={() => openTaskConversationDrawer(sessionDrawerTarget.taskId!, sessionDrawerTarget.conversationId)}>
                          {taskWorkspaceCopy.taskConversationDrawerRetry}
                        </Button>
                      ) : null}
                    </section>
                  ) : (
                    <section className="task-conversation-drawer-loading" role="status" aria-live="polite">
                      {taskWorkspaceCopy.taskConversationDrawerLoading}
                    </section>
                  )}
                </WorkspaceDrawer>
              ) : null}
            </MotionPresence>

            <MotionPresence>
              {Boolean(taskGitReviewState) && (snapshot.tasks.find((task) => task.id === taskGitReviewState?.taskId) ?? null) ? (
                <TaskGitReviewModal
                  open={Boolean(taskGitReviewState)}
                  language={appShellSettings.appLanguage}
                  task={snapshot.tasks.find((task) => task.id === taskGitReviewState?.taskId) ?? null}
                  projectName={snapshot.projects.find((project) => project.id === snapshot.tasks.find((task) => task.id === taskGitReviewState?.taskId)?.projectId)?.name}
                  client={props.nativeConversationClient ?? null}
                  mode={taskGitReviewState?.mode ?? 'commit'}
                  preferredWorkspaceId={taskGitReviewState?.workspaceId}
                  onClose={closeTaskGitReview}
                />
              ) : null}
            </MotionPresence>

            {activeNavTarget === 'settings' ? (
              <section className="workspace-view workspace-view-settings settings-reference-shell" aria-label={settingsWorkspaceCopy.viewAria}>
                <aside className="settings-sidebar-shell" aria-label={settingsWorkspaceCopy.categoryListAria} style={{ '--zeus-sidebar-brand-inset': isMacOSPlatform() ? '76px' : '14px' } as CSSProperties}>
                  <div className="settings-sidebar-topbar">
                    <strong className="settings-sidebar-title">{settingsWorkspaceCopy.viewAria}</strong>
                  </div>
                  <span className="settings-query-field">
                    <MagnifyingGlass aria-hidden="true" weight="regular" />
                    <input
                      className="settings-query-control"
                      type="search"
                      aria-label={settingsWorkspaceCopy.searchAria}
                      placeholder={settingsWorkspaceCopy.searchPlaceholder}
                      value={settingsSearchQuery}
                      onChange={(event) => setSettingsSearchQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          setSettingsSearchQuery('');
                        }
                      }}
                    />
                  </span>
                  <nav
                    className="settings-section-nav settings-sidebar-nav"
                    aria-label={settingsWorkspaceCopy.categoryListAria}
                    role="tablist"
                    aria-orientation="vertical"
                    data-inline-rail-keyboard="vertical"
                    onKeyDown={handleInlineRailKeyboardNavigation}
                  >
                    {visibleSettingsGroups.map((group) => (
                      <div className="settings-sidebar-group" role="presentation" key={group.group}>
                        <span className="settings-sidebar-group-title" role="presentation">
                          {group.group}
                        </span>
                        {group.items.map(([id, label, SectionIcon]) => (
                          <Button
                            unstyled
                            key={id}
                            id={`${settingsPanelId}-${id}`}
                            type="button"
                            className={`settings-section-button ${settingsCategory === id ? 'selected' : ''}`}
                            role="tab"
                            aria-controls={settingsPanelId}
                            aria-selected={settingsCategory === id}
                            tabIndex={settingsNavigationTabStop === id ? 0 : -1}
                            data-inline-rail-item="true"
                            onClick={() => setSettingsCategory(id)}
                          >
                            <SectionIcon className="settings-section-icon" weight="regular" aria-hidden="true" />
                            <span className="settings-section-label">{label}</span>
                          </Button>
                        ))}
                      </div>
                    ))}
                  </nav>
                  {visibleSettingsItems.length === 0 ? <p role="status">{appShellSettings.appLanguage === 'zh-CN' ? '没有匹配的设置分段' : 'No matching settings sections'}</p> : null}
                </aside>
                <section className="settings-detail-pane" aria-label={settingsWorkspaceCopy.detailPaneAria}>
                  <header className="settings-detail-topbar">
                    <Button
                      unstyled
                      type="button"
                      className="settings-return-button"
                      onClick={() => {
                        if (!goBackSettings()) handleMainNavigate(settingsReturnTarget);
                      }}
                    >
                      <span aria-hidden="true">←</span>
                      <span>{previousSettingsLabel ? settingsWorkspaceCopy.returnToSection(previousSettingsLabel) : settingsWorkspaceCopy.returnToApp}</span>
                    </Button>
                  </header>
                  <div key={settingsCategory} id={settingsPanelId} role="tabpanel" tabIndex={0} className="settings-detail-scroll" aria-labelledby={`${settingsPanelId}-${settingsCategory}`}>
                    <div className="settings-content-column">
                    {settingsCategory === 'general' ? <GeneralSettingsPane value={appShellSettings} client={props.nativeConversationClient?.settings ?? null} onChange={setAppShellSettings} /> : null}
                    {settingsCategory === 'agents' ? (
                      <GlobalAgentSettingsPane
                        ref={globalAgentSettingsRef}
                        language={appShellSettings.appLanguage}
                        client={props.nativeConversationClient?.settings ?? null}
                        onDirtyChange={setGlobalAgentSettingsDirty}
                        onRequestLeave={(leave) => requestWorkspaceLeaveRef.current(leave)}
                      />
                    ) : null}
                    {settingsCategory === 'usage' ? <CodexUsageSettingsPane client={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} refreshRevision={codexUsageRevision} /> : null}
                    {settingsCategory === 'memory' && props.nativeConversationClient ? (
                      <MemorySettingsPane
                        client={props.nativeConversationClient.memory}
                        language={appShellSettings.appLanguage}
                        projects={snapshot.projects.map((project) => ({ id: project.id, name: project.name }))}
                        initialProjectId={projectDetail?.id}
                      />
                    ) : null}
                    {settingsCategory === 'tasks' ? (
                      <section className="settings-product-pane task-list-settings-pane" aria-label={settingsWorkspaceCopy.categories.tasks}>
                        <header className="settings-page-heading">
                          <span>
                            <h2 className="settings-page-title">{settingsWorkspaceCopy.categories.tasks}</h2>
                          </span>
                          <SettingsSaveStatus status={taskAutosave.status} language={appShellSettings.appLanguage} />
                        </header>
                        <div className="task-fields-workspace">
                          <nav className="task-field-nav" aria-label={appShellSettings.appLanguage === 'zh-CN' ? '任务字段' : 'Task fields'}>
                            {(['status', 'priority', 'runStatus'] as const).map((field) => (
                              <Button unstyled className="task-field-tab" key={field} type="button" aria-current={taskField === field ? 'page' : undefined} onClick={() => setTaskField(field)}>
                                {
                                  {
                                    status: appShellSettings.appLanguage === 'zh-CN' ? '任务状态' : 'Task status',
                                    priority: appShellSettings.appLanguage === 'zh-CN' ? '优先级' : 'Priority',
                                    runStatus: appShellSettings.appLanguage === 'zh-CN' ? '运行状态' : 'Run status',
                                  }[field]
                                }
                              </Button>
                            ))}
                          </nav>
                          <fieldset className="task-field-detail" onInput={() => taskAutosave.reset()} disabled={taskAutosave.status === 'saving'}>
                            {taskField === 'status' ? (
                              <>
                                <section className="settings-product-section" aria-labelledby="task-status-config-title">
                                  <header className="settings-section-heading">
                                    <strong id="task-status-config-title">{appShellSettings.appLanguage === 'zh-CN' ? '任务状态' : 'Task statuses'}</strong>
                                    <span>{appShellSettings.appLanguage === 'zh-CN' ? '所有项目统一使用这些状态。删除使用中的状态时，先迁移任务再删除。' : 'All projects use these statuses. In-use statuses migrate before deletion.'}</span>
                                  </header>
                                  <TaskManagementStatusEditor
                                    language={appShellSettings.appLanguage}
                                    config={taskStatusSettingsConfig}
                                    usageCounts={taskStatusSettingsUsageCounts}
                                    labelForStatus={(status) => formatConfiguredTaskManagementStatus(status, taskStatusSettingsConfig, appShellSettings.appLanguage)}
                                    onChange={(config, deletion) => {
                                      /** 迁移关系与状态配置在同一笔本地事务提交。 */
                                      const replacements = deletion?.replacementStatusId
                                        ? { ...state.taskManagementStatusReplacements, __global__: { ...state.taskManagementStatusReplacements.__global__, [deletion.removedStatusId]: deletion.replacementStatusId } }
                                        : state.taskManagementStatusReplacements;
                                      state.setTaskManagementStatusReplacements(replacements);
                                      saveTaskFields({
                                        taskManagementStatusTemplate: config,
                                        taskManagementStatusReplacements: replacements,
                                      });
                                    }}
                                  />
                                </section>
                              </>
                            ) : (
                              <section className="settings-product-section" aria-labelledby="task-list-sort-settings-title">
                                <header className="settings-section-heading">
                                  <strong id="task-list-sort-settings-title">{appShellSettings.appLanguage === 'zh-CN' ? '其他字段的排序规则' : 'Sort order for other fields'}</strong>
                                  <span>
                                    {appShellSettings.appLanguage === 'zh-CN'
                                      ? '优先级和运行状态仍为系统固定值；拖动定义升序，降序会反转该顺序。此设置对所有项目生效。'
                                      : 'Priority and run status remain fixed system values. Drag to define ascending order; descending reverses it. This applies to every project.'}
                                  </span>
                                </header>
                                <div className="task-enum-order-grid task-enum-order-grid-secondary">
                                  {taskField === 'priority' ? (
                                    <TaskEnumOrderEditor
                                      language={appShellSettings.appLanguage}
                                      title={appShellSettings.appLanguage === 'zh-CN' ? '优先级' : 'Priority'}
                                      description={appShellSettings.appLanguage === 'zh-CN' ? 'P0 至 P4 的业务顺序' : 'Business order for P0 through P4'}
                                      items={taskTableEnumSortOrders.priority.map((value) => ({ value, label: taskPriorityLabels[value] }))}
                                      onChange={(priority) => saveTaskFields({ taskTableEnumSortOrders: normalizeTaskTableEnumSortOrders({ ...appShellSettings.taskTableEnumSortOrders, priority }) })}
                                    />
                                  ) : (
                                    <TaskEnumOrderEditor
                                      language={appShellSettings.appLanguage}
                                      title={appShellSettings.appLanguage === 'zh-CN' ? '运行状态' : 'Run status'}
                                      description={appShellSettings.appLanguage === 'zh-CN' ? 'AI 工作状态的排序' : 'AI work status order'}
                                      items={taskTableEnumSortOrders.runStatus.map((value) => ({ value, label: taskAgentRunStatusLabels[appShellSettings.appLanguage][value] }))}
                                      onChange={(runStatus) => saveTaskFields({ taskTableEnumSortOrders: normalizeTaskTableEnumSortOrders({ ...appShellSettings.taskTableEnumSortOrders, runStatus }) })}
                                    />
                                  )}
                                </div>
                                <div className="task-list-settings-actions">
                                  <Button
                                    variant="secondary"
                                    size="compact"
                                    onClick={() => saveTaskFields({ taskTableEnumSortOrders: { ...taskTableEnumSortOrders, [taskField]: defaultTaskTableEnumSortOrders[taskField as 'priority' | 'runStatus'] } })}
                                  >
                                    {appShellSettings.appLanguage === 'zh-CN' ? '恢复默认顺序' : 'Restore default order'}
                                  </Button>
                                </div>
                              </section>
                            )}
                          </fieldset>
                        </div>
                      </section>
                    ) : null}
                    {settingsCategory === 'runtime' ? (
                      <section className="settings-product-pane" aria-label={settingsWorkspaceCopy.categories.runtime}>
                        <header className="settings-page-heading">
                          <span>
                            <h2 className="settings-page-title">{settingsWorkspaceCopy.categories.runtime}</h2>
                            <p>{appShellSettings.appLanguage === 'zh-CN' ? '管理移动设备、远程接管与 Codex 配置导入。' : 'Manage mobile devices, remote control, and Codex configuration import.'}</p>
                          </span>
                        </header>
                        <CodexRemoteControlSettings language={appShellSettings.appLanguage} client={props.nativeConversationClient?.remoteControl ?? null} />
                        {isMacOSPlatform() ? <MobileDeviceSettings language={appShellSettings.appLanguage} client={props.nativeConversationClient?.mobile ?? null} /> : null}
                        <CodexConfigImportSettings
                          language={appShellSettings.appLanguage}
                          preview={codexConfigImportPreview}
                          result={codexConfigImportResult}
                          loading={codexConfigImportLoading}
                          error={codexConfigImportError}
                          onRefresh={refreshCodexConfigImport}
                          onImport={importCodexConfig}
                          onActivate={activateCodexConfig}
                        />
                      </section>
                    ) : null}
                    {settingsCategory === 'terminal' ? <TerminalSettingsPane client={props.commandClient ?? null} language={appShellSettings.appLanguage} /> : null}
                    {settingsCategory === 'browser' ? (
                      <BrowserSettingsPane language={appShellSettings.appLanguage} appSettings={appShellSettings} client={props.nativeConversationClient?.settings ?? null} onAppSettingsChange={setAppShellSettings} />
                    ) : null}
                    {settingsCategory === 'network' ? <NetworkSettingsPane value={appShellSettings} client={props.nativeConversationClient ?? null} onChange={setAppShellSettings} /> : null}
                    {settingsCategory === 'models' ? (
                      <>
                        <header className="settings-page-heading">
                          <span>
                            <h2 className="settings-page-title">{settingsWorkspaceCopy.categories.models}</h2>
                          </span>
                          <SettingsSaveStatus status={modelSaveState} language={appShellSettings.appLanguage} />
                        </header>
                        <section className="model-provider-accounts" aria-label={appShellSettings.appLanguage === 'zh-CN' ? '订阅账号' : 'Subscription accounts'}>
                          <CodexAccountSettings controller={modelSetup} />
                          <CopilotAccountSettings client={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} />
                          <AntigravityAccountSettings client={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} />
                          <GrokAccountSettings client={props.nativeConversationClient ?? null} language={appShellSettings.appLanguage} />
                        </section>
                        <ModelConnectionsSettingsPane language={appShellSettings.appLanguage} client={props.nativeConversationClient ?? null} onSaveStateChange={setModelSaveState} />
                      </>
                    ) : null}
                    {settingsCategory === 'zentao' ? <ZentaoSettingsPane language={appShellSettings.appLanguage} client={props.nativeConversationClient ?? null} /> : null}
                    {settingsCategory === 'im' ? <ImRobotSettingsPane client={props.commandClient ?? null} language={appShellSettings.appLanguage} /> : null}
                    {settingsCategory === 'commands' && props.commandClient ? <CommandCenterPanel mode="global" client={props.commandClient} language={appShellSettings.appLanguage} /> : null}
                    {settingsCategory === 'release' ? (
                      <section className="settings-product-pane" aria-label={settingsWorkspaceCopy.categories.release}>
                        <h2 className="settings-page-title">{settingsWorkspaceCopy.categories.release}</h2>
                        {releaseLoadState !== 'ready' ? (
                          <section className="settings-product-section" aria-busy={releaseLoadState === 'loading'}>
                            <p role="status">
                              {appShellSettings.appLanguage === 'zh-CN'
                                ? releaseLoadState === 'loading'
                                  ? '正在读取发布与更新状态…'
                                  : '无法读取发布与更新状态，请重试。'
                                : releaseLoadState === 'loading'
                                  ? 'Loading release and update status…'
                                  : 'Unable to load release and update status. Please retry.'}
                            </p>
                            {releaseLoadState === 'failed' ? (
                              <Button unstyled type="button" onClick={() => setReleaseLoadRevision((value) => value + 1)}>
                                {appShellSettings.appLanguage === 'zh-CN' ? '重试' : 'Retry'}
                              </Button>
                            ) : null}
                          </section>
                        ) : (
                          <div className="settings-group-stack">
                            <section className="release-update-workbench" aria-label={settingsWorkspaceCopy.release.updateAria}>
                              <section className="release-update-command-row" aria-label={settingsWorkspaceCopy.release.updateActionAria}>
                                <span className="release-update-copy">
                                  <strong>{settingsWorkspaceCopy.release.updateTitle}</strong>
                                  <small>{formatReleaseUpdateReason(releaseUpdateStatus, settingsWorkspaceCopy.release)}</small>
                                </span>
                                <span className="release-update-field">
                                  {/* 设置页显示发布信息，安装操作由原生更新窗口承载。 */}
                                  <span>{formatReleaseUpdateLabel(releaseUpdateStatus, settingsWorkspaceCopy.release)}</span>
                                  <small>{settingsWorkspaceCopy.release.installHelp()}</small>
                                </span>
                                <span className="release-update-command-rail">
                                  <Button unstyled type="button" onClick={() => checkReleaseUpdate()} disabled={!props.onCheckReleaseUpdate || releaseUpdateBusy} {...controlBusyProps(releaseUpdateBusy)}>
                                    {releaseUpdateCheckState === 'loading' ? settingsWorkspaceCopy.release.checking : settingsWorkspaceCopy.release.checkUpdates}
                                  </Button>
                                </span>
                              </section>
                              <section className="release-update-version-row" aria-label={settingsWorkspaceCopy.release.versionAria}>
                                <span className="release-update-copy">
                                  <strong>{settingsWorkspaceCopy.release.versionTitle}</strong>
                                  <small>
                                    {releaseUpdateStatus.checkedAt
                                      ? settingsWorkspaceCopy.release.checkedAt(formatArchivedConversationDate(releaseUpdateStatus.checkedAt, appShellSettings.appLanguage))
                                      : settingsWorkspaceCopy.release.notChecked}
                                  </small>
                                </span>
                                <span className="release-update-field">
                                  <span>{settingsWorkspaceCopy.release.currentVersion(releaseUpdateStatus.currentVersion)}</span>
                                  <span>{settingsWorkspaceCopy.release.latestVersion(releaseUpdateStatus.latestVersion)}</span>
                                  <small>{formatReleaseUpdateChannel(releaseUpdateStatus.channel, settingsWorkspaceCopy.release)}</small>
                                </span>
                                <span className="release-update-command-rail">
                                  <a href={releaseUpdateStatus.releasePageUrl}>GitHub Release</a>
                                </span>
                              </section>
                            </section>
                            <section className="release-technical-details">
                              <h3>{appShellSettings.appLanguage === 'zh-CN' ? '安装包与发布详情' : 'Package and release details'}</h3>
                              <section className="release-update-artifact-row" aria-label={settingsWorkspaceCopy.release.artifactAria}>
                                <span className="release-update-copy">
                                  <strong>{settingsWorkspaceCopy.release.artifactTitle}</strong>
                                  <small>
                                    {releaseUpdateStatus.artifact
                                      ? `${releaseUpdateStatus.artifact.arch} · ${formatReleaseArtifactKind(releaseUpdateStatus.artifact.kind, settingsWorkspaceCopy.release)}`
                                      : settingsWorkspaceCopy.release.waitingArtifact}
                                  </small>
                                </span>
                                <span className="release-update-field">
                                  {releaseUpdateStatus.artifact ? (
                                    <>
                                      <span>{releaseUpdateStatus.artifact.fileName}</span>
                                      <small>{releaseUpdateStatus.artifact.sha256}</small>
                                    </>
                                  ) : (
                                    <span>{settingsWorkspaceCopy.release.noArtifact}</span>
                                  )}
                                </span>
                                <span className="release-update-command-rail">
                                  {releaseUpdateCheckState === 'failed' ? (
                                    <span role="status">{settingsWorkspaceCopy.release.updateFailed}</span>
                                  ) : (
                                    <span className="settings-action-meta">{settingsWorkspaceCopy.release.recommendedActions[releaseUpdateStatus.recommendedAction]}</span>
                                  )}
                                </span>
                              </section>
                              <section className="settings-state-row settings-release-signing-state-row" aria-label={settingsWorkspaceCopy.release.signingAria}>
                                <span className="settings-row-copy">
                                  <strong>{settingsWorkspaceCopy.release.signingTitle}</strong>
                                </span>
                                <span className="settings-row-field">
                                  <span>{formatReleasePresenceStatus('signing', releaseStatus.signing, settingsWorkspaceCopy.release)}</span>
                                  <small>{settingsWorkspaceCopy.release.signingEnvironmentOnly}</small>
                                </span>
                              </section>
                              <section className="settings-state-row settings-release-notarization-state-row" aria-label={settingsWorkspaceCopy.release.notarizationAria}>
                                <span className="settings-row-copy">
                                  <strong>{settingsWorkspaceCopy.release.notarizationTitle}</strong>
                                </span>
                                <span className="settings-row-field">
                                  <span>{formatReleasePresenceStatus('notarization', releaseStatus.notarization, settingsWorkspaceCopy.release)}</span>
                                  <small>{settingsWorkspaceCopy.release.notarizationDescription}</small>
                                </span>
                              </section>
                              <section className="settings-log-row release-detail-row" aria-label={settingsWorkspaceCopy.release.detailAria}>
                                <span className="settings-row-copy">
                                  <strong>{settingsWorkspaceCopy.release.detailTitle}</strong>
                                  <small>{settingsWorkspaceCopy.release.detailDescription}</small>
                                </span>
                                <span className="settings-row-field settings-evidence-list">
                                  <span>
                                    {settingsWorkspaceCopy.release.autoUpdateReserved} · {formatReleaseAutoUpdateLabel(releaseStatus.autoUpdate, settingsWorkspaceCopy.release)}
                                  </span>
                                  {releaseStatus.autoUpdate.changelogPath ? <small>{releaseStatus.autoUpdate.changelogPath}</small> : null}
                                  <small>{formatReleaseWaitingForItems(releaseStatus.readiness.waitingFor, settingsWorkspaceCopy.release)}</small>
                                  <small>{formatReleaseWaitingForItems(releaseStatus.autoUpdate.waitingFor, settingsWorkspaceCopy.release)}</small>
                                </span>
                                <span className="settings-row-action-rail">
                                  <span className="settings-action-meta">{settingsWorkspaceCopy.release.realReleaseStatus}</span>
                                </span>
                              </section>
                            </section>
                          </div>
                        )}
                      </section>
                    ) : null}
                    {settingsCategory === 'data' ? (
                      <section className="settings-product-pane" aria-label={settingsWorkspaceCopy.categories.data}>
                        <h2 className="settings-page-title">{settingsWorkspaceCopy.categories.data}</h2>
                        <NativeSettingsPane label={settingsWorkspaceCopy.data.paneTitle} className="deep-settings-pane data-settings-pane">
                          <section className="settings-data-portability-row" aria-label={settingsWorkspaceCopy.data.portabilityAria}>
                            <span className="settings-row-copy">
                              <strong>{settingsWorkspaceCopy.data.localLogDirectoryTitle}</strong>
                              <small>{settingsWorkspaceCopy.data.localLogDirectoryDescription}</small>
                            </span>
                            <span className="settings-row-field">
                              <span>{appShellSettings.localLogDirectory}</span>
                              <small>{dataPortabilityStatusCopy}</small>
                            </span>
                            <span className="settings-row-action-rail">
                              <Button unstyled type="button" onClick={exportLocalSettings} disabled={!props.onExportLocalSettings || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                {settingsWorkspaceCopy.data.exportSettings}
                              </Button>
                              <Button unstyled type="button" onClick={importLocalSettings} disabled={!props.onImportLocalSettings || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                {settingsWorkspaceCopy.data.importSettings}
                              </Button>
                            </span>
                          </section>
                          <section className="settings-data-portability-row" aria-label={settingsWorkspaceCopy.data.cacheAria}>
                            <span className="settings-row-copy">
                              <strong>{settingsWorkspaceCopy.data.cacheTitle}</strong>
                              <small>{settingsWorkspaceCopy.data.cacheDescription}</small>
                            </span>
                            <span className="settings-row-field" />
                            <span className="settings-row-action-rail">
                              <Button unstyled type="button" onClick={clearNetworkCache} disabled={!window.zeus?.clearNetworkCache || loadingRuntimeBusy} {...controlBusyProps(loadingRuntimeBusy)}>
                                {settingsWorkspaceCopy.data.clearNetworkCache}
                              </Button>
                            </span>
                          </section>
                        </NativeSettingsPane>
                        <section className="settings-archived-conversations-row" aria-label={settingsWorkspaceCopy.data.archivedConversationsAria}>
                          <span className="settings-row-copy">
                            <strong>{settingsWorkspaceCopy.data.archivedConversationsTitle}</strong>
                            <small>{settingsWorkspaceCopy.data.archivedConversationsDescription}</small>
                          </span>
                          <div className="settings-archive-filters">
                            <ZeusSelect
                              size="regular"
                              ariaLabel={appShellSettings.appLanguage === 'zh-CN' ? '筛选归档项目' : 'Filter archived projects'}
                              value={archiveProjectId}
                              onChange={(id) => {
                                setArchiveProjectId(id);
                                setArchiveRequestedPage(1);
                              }}
                              options={[
                                { value: '', label: appShellSettings.appLanguage === 'zh-CN' ? '全部项目' : 'All projects' },
                                ...Array.from(new Map(archiveItems.map(({ conversation, project }) => [conversation.projectId, { value: conversation.projectId, label: project?.name ?? conversation.projectId }])).values()),
                              ]}
                            />
                            <input
                              type="search"
                              className="settings-list-search"
                              aria-label={appShellSettings.appLanguage === 'zh-CN' ? '搜索归档会话' : 'Search archived conversations'}
                              placeholder={appShellSettings.appLanguage === 'zh-CN' ? '搜索标题、项目或任务编号' : 'Search title, project or task'}
                              value={archiveQuery}
                              onChange={(event) => {
                                setArchiveQuery(event.currentTarget.value);
                                setArchiveRequestedPage(1);
                              }}
                            />
                          </div>
                          <span className="settings-archived-conversation-list" aria-live="polite">
                            {archivedConversationLoadState === 'loading' ? <small>{settingsWorkspaceCopy.data.loadingArchivedConversations}</small> : null}
                            {archivedConversationLoadState === 'error' ? (
                              <span className="settings-archived-conversation-state" role="alert">
                                <VisibleApplicationError error={archivedConversationError ?? settingsWorkspaceCopy.data.archivedConversationsError} language={appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en'} />
                                <Button unstyled type="button" onClick={() => refreshArchivedConversations()}>
                                  {settingsWorkspaceCopy.data.retryArchivedConversations}
                                </Button>
                              </span>
                            ) : null}
                            {archiveActionError ? (
                              <small role="alert">
                                <VisibleApplicationError error={archiveActionError} language={appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en'} />
                              </small>
                            ) : null}
                            {archivedConversationLoadState === 'ready' && filteredArchives.length === 0 ? (
                              <small>
                                {normalizedArchiveQuery || archiveProjectId
                                  ? appShellSettings.appLanguage === 'zh-CN'
                                    ? '没有匹配的归档会话。'
                                    : 'No matching archived conversations.'
                                  : settingsWorkspaceCopy.data.emptyArchivedConversations}
                              </small>
                            ) : null}
                            {filteredArchives.slice((archivePage - 1) * settingsPageSize, archivePage * settingsPageSize).map(({ conversation, task, project }) => {
                              return (
                                <span className="settings-archived-conversation-item" key={conversation.id}>
                                  <span className="settings-archived-conversation-copy">
                                    <strong>{conversationDisplayTitle(conversation.title, task?.title, appShellSettings.appLanguage)}</strong>
                                    <small>
                                      {task
                                        ? settingsWorkspaceCopy.data.archivedConversationContext(project?.name ?? conversation.projectId, task.taskCode ?? task.id)
                                        : settingsWorkspaceCopy.data.archivedProjectConversationContext(project?.name ?? conversation.projectId)}
                                    </small>
                                    <time className="settings-archive-date" dateTime={conversation.updatedAt}>
                                      {formatArchivedConversationDate(conversation.updatedAt, appShellSettings.appLanguage)}
                                    </time>
                                  </span>
                                  <Button unstyled type="button" disabled={restoringArchivedConversationId !== null} onClick={() => restoreArchivedConversation(conversation)}>
                                    {restoringArchivedConversationId === conversation.id ? settingsWorkspaceCopy.data.restoringArchivedConversation : settingsWorkspaceCopy.data.restoreArchivedConversation}
                                  </Button>
                                </span>
                              );
                            })}
                          </span>
                          <SettingsPagination
                            label={settingsWorkspaceCopy.data.archivedConversationsTitle}
                            language={appShellSettings.appLanguage}
                            total={filteredArchives.length}
                            page={archivePage}
                            onChange={setArchiveRequestedPage}
                            disabled={archivedConversationLoadState === 'loading'}
                          />
                        </section>
                      </section>
                    ) : null}
                    </div>
                  </div>
                </section>
              </section>
            ) : null}
          </Suspense>
        </ProjectToolsWorkspace>
      </section>
      <div className="project-workspace-right-rail">
        <nav className="project-workspace-tool-rail project-workspace-corner" aria-label={codeWorkspaceZh ? '顶栏操作' : 'Title bar actions'}>
          <AutomaticUpdateIndicatorButton state={automaticUpdateIndicator} language={appShellSettings.appLanguage} onOpen={() => openAutomaticUpdateIndicatorInMain({ zeus: globalThis.window.zeus })} />
          <Button
            unstyled
            type="button"
            className={activeNavTarget === 'settings' ? 'is-active' : ''}
            aria-current={activeNavTarget === 'settings' ? 'page' : undefined}
            aria-label={activeNavTarget === 'settings' ? settingsWorkspaceCopy.returnToApp : uiCopy.sidebar.settings}
            data-icon-tooltip={activeNavTarget === 'settings' ? settingsWorkspaceCopy.returnToApp : uiCopy.sidebar.settings}
            onClick={() => handleMainNavigate(activeNavTarget === 'settings' ? settingsReturnTarget : 'settings')}
          >
            <GearSixIcon aria-hidden="true" weight="regular" />
          </Button>
        </nav>
        {projectToolRail}
      </div>
    </main>
  );
  return <GitDeliveryCommandRunContext.Provider value={props.commandClient ? setCommandRunTarget : null}>{workspace}</GitDeliveryCommandRunContext.Provider>;
}

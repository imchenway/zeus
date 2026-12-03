import type { AsyncQuestionNotification, FilePreviewSourceWorkspace } from '@zeus/shared';
import { formatVisibleApplicationError, modelSetupRequestedEvent } from '../../ui/ApplicationErrorDialog.js';
import { useCallback, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { temporaryWorkspaceId, cloneTaskManagementStatusConfig, type TaskManagementStatusConfig } from '@zeus/shared';
import { notifyMainAppShellSettingsChanged, recordManualUpdateCheckInMain } from '../../appShellBridge.js';
import { ConnectedSessionWorkspace, SessionWorkspace, readCachedCodexConversationCapabilities, refreshCodexConversationCapabilities, type NewConversationDraftStore } from '../../session/SessionWorkspace.js';
import { ConversationWorkspaceCache } from '../../session/ConversationWorkspaceCache.js';
import type { SessionTerminalClient } from '../../session/SessionTerminal.js';
import { TaskDetailPaneContent } from '../../task/TaskDetailPaneContent.js';
import { TaskDigitalTeamProgress } from '../digital-teams/TaskDigitalTeamProgress.js';
import { taskModelPushHasRealChoice } from '../../task/TaskModelPushPendingWorkspace.js';
import { normalizeTaskTableColumnPreferences, resolveTaskManagementStatus } from '../../task/taskWorkspaceModel.js';
import { createSessionOperationId } from '../../sessionOperationIdentity.js';
import {
  type AiRuntimeSession,
  type DeleteTaskRequest,
  type GitDiffHunk,
  type HighRiskGitOperation,
  type ProjectRecord,
  type TaskBoardMoveRequest,
  type TaskBoardViewSettings,
  type TaskBoardViewSnapshot,
  type TaskManagementStatus,
  type TaskPageViewMode,
  type TaskRecord,
  type TaskStatusFilter,
  ZeusApiError,
} from '../../apiClient.js';
import { normalizeProjectConfig, normalizeRuntimeSettings, parseNumericList, resolveRuntimeNormalizedLogPath, toProjectConfigForm } from './WorkspaceChrome.js';
import { buildGitHunkReviewKey, buildGitOperationExecutionInput, formatGitOperationLabel, formatRuntimeLogLine, toSafeAppShellImport } from './workspaceFormatters.js';
import {
  adjustProjectSidebarWidthForKeyboard,
  buildRuntimeSessionTaskDraft,
  clampProjectSidebarWidth,
  createSessionWorkspaceTask,
  formatConfiguredTaskManagementStatus,
  mergeAppShellSettingsSaveResponse,
  normalizeProjectSidebarPreferredWidth,
  normalizeRendererAppShellSettings,
  persistProjectSidebarPreferredWidth,
  PROJECT_SIDEBAR_DEFAULT_WIDTH,
  PROJECT_SIDEBAR_MAX_WIDTH,
  type ProjectCodeWorkspaceMode,
  type ProjectSidebarDragState,
  type ProjectWorkspaceSection,
  resolveTaskTableColumns,
  taskTableColumnPreferencesEqual,
  toAppShellSettingsSavePayload,
  transitionProjectSidebarDrag,
  type WorkspaceViewId,
} from './workspaceSupport.js';
import type { WorkspaceQueryState } from './useWorkspaceQueryState.js';
import type { WorkspaceDomainActions } from './useWorkspaceDomainActions.js';

export function useWorkspaceOperations(state: WorkspaceQueryState, domainActions: WorkspaceDomainActions) {
  const {
    digitalTeamTask,
    setDigitalTeamTask,
    digitalTeamEntrySelection,
    setDigitalTeamEntrySelection,
    actionState,
    activeNavTarget,
    activeProjectId,
    activeProjectIdRef,
    activeProjectSection,
    activeTaskManagementStatusConfig,
    activeTaskManagementStatusLabels,
    activeTaskTableColumns,
    appShellSettings,
    codexConfigImportResult,
    conversationDraftOpen,
    currentProjectTasks,
    externalApiKeyInput,
    firstProjectId,
    genericShellCriticalConfirmed,
    gitBaseRef,
    gitBranchName,
    gitCommitMessage,
    gitConfirmation,
    gitDiffCopy,
    gitRemote,
    gitRollbackRef,
    gitStashRef,
    gitSwitchBranchName,
    gitTargetRef,
    loadTaskBoard,
    mergeTaskRecord,
    hoverPremountTarget,
    tasksById,
    nativeConversationHotCacheRef,
    nativeLegacyMessageError,
    nativeLegacyMessageLoadState,
    nativeLegacyMessages,
    nativeSessionChoiceTaskState,
    nativeSessionChoices,
    nativeSessionOwner,
    nativeSessionTask,
    nativeSessionTaskReadOnly,
    newConversationFocusRequest,
    pendingSourceWorkspaceLeaveCancelRef,
    pendingSourceWorkspaceLeaveRef,
    pendingTaskTableLayoutLeaveCancelRef,
    pendingTaskTableLayoutLeaveRef,
    pendingWorkspaceLeaveKindRef,
    persistedTaskTableColumns,
    projectPanel,
    projectSidebarCommittedWidthRef,
    projectSidebarDragCleanupRef,
    projectSidebarPreferredWidth,
    projectSidebarViewportWidth,
    projectSourceWorkspaceRef,
    globalAgentSettingsRef,
    globalAgentSettingsDirty,
    props,
    recordNativeConversationRuntimeState,
    requestWorkspaceLeaveRef,
    runtime,
    runtimeConfirmation,
    runtimeConfirmationCommand,
    runtimeFavoriteOnly,
    runtimeGenericShellCommand,
    runtimeInput,
    runtimeLogs,
    runtimeSearchQuery,
    runtimeSettings,
    runtimeShowArchived,
    runtimeTaskIdentityRef,
    saveTaskTableLayoutThenLeaveRef,
    selectedNativeConversation,
    pendingAsyncQuestion,
    setPendingAsyncQuestion,
    selectedNativeConversationPresentation,
    selectedProject,
    selectedTaskModelPushOperation,
    selectedTaskModelPushOptimisticState,
    nativeConversationStartState,
    sessionWorkspaceCopy,
    setActionState,
    setActiveNavTarget,
    setActiveProjectSection,
    setAppShellSettings,
    setCodexConfigImportError,
    setCodexConfigImportLoading,
    setCodexConfigImportPreview,
    setCodexConfigImportResult,
    setConversationDraftOpen,
    setDataPortabilityStatus,
    setExternalApiKeyInput,
    setGitConfirmation,
    setGitDiff,
    setGitHunkDecisions,
    setGitOperationStatus,
    setLatestConversationContentVisible,
    setPatchExportStatus,
    projectGitOpen,
    setProjectGitOpen,
    setProjectConfig,
    setProjectConfigForm,
    setProjectDetail,
    setProjectPanel,
    setProjectSidebarPreferredWidth,
    setProjectSidebarResizing,
    setReleaseStatus,
    setReleaseUpdateCheckState,
    setReleaseUpdateStatus,
    setRuntimeAdapterChecks,
    setRuntimeAdapters,
    setRuntimeConfirmation,
    setRuntimeConfirmationCommand,
    setRuntimeConfirmationStatus,
    setRuntimeInput,
    setRuntimeLogCopyStatus,
    setRuntimeLogExportStatus,
    setRuntimeLogs,
    setRuntimeSessions,
    setRuntimeSettings,
    setRuntimeStatus,
    setSecurityAuditLogs,
    setSecuritySecrets,
    setSelectedTaskIds,
    setSettingsCategory,
    setSnapshot,
    setSourceWorkspaceLeaveDialogOpen,
    setSourceWorkspaceSaveBusy,
    setTaskBoardSnapshots,
    setTaskBulkActionStatus,
    setTaskDeleteDialogTaskId,
    setTaskDetail,
    setTaskDetailPaneTaskId,
    setTaskDetailPresentation,
    setTaskEvents,
    setTaskGitReviewState,
    setTaskGitMergeTaskId,
    setTaskManagementStatusReplacements,
    setTaskTableLayoutDraft,
    setTaskTableLayoutLeaveDialogOpen,
    setTaskTableLayoutSaveBusy,
    setTaskTemplates,
    setTelegramAllowedUserIdsInput,
    setTelegramNotificationChatIdsInput,
    setTelegramNotificationSettings,
    setTelegramPollingStatus,
    setTelegramSecuritySettings,
    setTelegramTestStatus,
    setTelegramTokenInput,
    setProjectCommandsProjectId,
    settingsWorkspaceCopy,
    snapshot,
    sourceWorkspaceDirty,
    sourceWorkspaceTarget,
    setSourceWorkspaceTarget,
    taskBoardSnapshots,
    taskConversationReopenState,
    taskEvents,
    taskManagementStatusReplacements,
    taskPageViewMode,
    taskStatusFilter,
    taskTableLayoutDirty,
    taskTableLayoutDraftRef,
    taskTableLayoutSaveBusy,
    taskWorkspaceCopy,
    telegramAllowedUserIdsInput,
    telegramNotificationChatIdsInput,
    telegramNotificationSettings,
    telegramTokenInput,
    templateTaskIdentityRef,
    uiCopy,
    updatingTaskBusy,
    visibleTasks,
    workspaceScrollRef,
  } = state;
  /** 工作区保留未提交的输入，以及切走后需要恢复的首发草稿。 */
  const [newConversationDrafts] = useState<NewConversationDraftStore>(() => ({ active: new Map(), failed: new Map() }));
  /** 新建会话与项目预读共用目录请求，回调保持稳定以免输入时反复触发加载。 */
  const loadNewConversationCapabilities = useCallback(
    (projectId: string, force = false) => {
      return props.nativeConversationClient ? refreshCodexConversationCapabilities(props.nativeConversationClient, projectId, force) : Promise.reject(new Error('模型选项读取不可用。'));
    },
    [props.nativeConversationClient],
  );
  const sessionTerminalClient = useMemo<SessionTerminalClient | undefined>(() => {
    const {
      onConfirmRuntimeOperation,
      onCreateRuntimeConfirmation,
      onLoadProjectConfig,
      onLoadRuntimeSessions,
      onLoadRuntimeStatus,
      onLoadRuntimeTerminalSnapshot,
      onResizeRuntimeSession,
      onSaveProjectConfig,
      onSendRuntimeInput,
      onStartRuntimeSession,
      onStopRuntimeSession,
      onSubscribeRealtimeEvents,
    } = props;
    if (
      !onConfirmRuntimeOperation ||
      !onCreateRuntimeConfirmation ||
      !onLoadProjectConfig ||
      !onLoadRuntimeSessions ||
      !onLoadRuntimeStatus ||
      !onLoadRuntimeTerminalSnapshot ||
      !onResizeRuntimeSession ||
      !onSendRuntimeInput ||
      !onStartRuntimeSession ||
      !onStopRuntimeSession
    ) {
      return undefined;
    }
    return {
      loadRuntimeStatus: onLoadRuntimeStatus,
      loadRuntimeSessions: onLoadRuntimeSessions,
      loadRuntimeTerminalSnapshot: onLoadRuntimeTerminalSnapshot,
      createRuntimeConfirmation: onCreateRuntimeConfirmation,
      confirmRuntimeOperation: onConfirmRuntimeOperation,
      startRuntimeSession: onStartRuntimeSession,
      stopRuntimeSession: onStopRuntimeSession,
      sendRuntimeInput: onSendRuntimeInput,
      resizeRuntimeSession: onResizeRuntimeSession,
      loadProjectConfig: onLoadProjectConfig,
      subscribeRealtimeEvents: onSubscribeRealtimeEvents,
      ...(onSaveProjectConfig
        ? {
            enableProjectShell: async (projectId: string) => {
              const config = await onLoadProjectConfig(projectId);
              const saved = await onSaveProjectConfig(projectId, {
                database: config.database,
                security: { ...config.security, allowShell: true },
              });
              const normalized = normalizeProjectConfig(saved, projectId);
              if (!normalized) throw new Error('项目 Shell 权限保存后未返回有效配置。');
              setProjectConfig(normalized);
              setProjectConfigForm(toProjectConfigForm(normalized));
              return normalized;
            },
          }
        : {}),
    };
  }, [
    props.onConfirmRuntimeOperation,
    props.onCreateRuntimeConfirmation,
    props.onLoadProjectConfig,
    props.onLoadRuntimeSessions,
    props.onLoadRuntimeStatus,
    props.onLoadRuntimeTerminalSnapshot,
    props.onResizeRuntimeSession,
    props.onSaveProjectConfig,
    props.onSendRuntimeInput,
    props.onStartRuntimeSession,
    props.onStopRuntimeSession,
    props.onSubscribeRealtimeEvents,
    setProjectConfig,
    setProjectConfigForm,
  ]);
  const {
    chooseNativeConversationAttachments,
    executeNewConversationProjectGit,
    openTaskCreateModal,
    openTaskCopyModal,
    openTaskGitDelivery,
    recordLocalError,
    recordTaskMutationVersion,
    refreshOpenTaskEvents,
    reopenTaskFromConversation,
    requestTaskTerminalCleanupConfirmation,
    retryTaskModelPush,
    selectNewConversationProject,
    startNativeConversation,
    startProjectConversation,
    taskDetailPaneTask,
    taskModelPushWorkspaceActions,
    updateTaskContent,
    updateTaskManagementStatus,
    updateTaskRelationships,
  } = domainActions;

  function toggleTaskSelection(taskId: string, selected: boolean): void {
    setSelectedTaskIds((ids) => {
      if (!selected) return ids.filter((id) => id !== taskId);
      return ids.includes(taskId) ? ids : [...ids, taskId];
    });
    setTaskBulkActionStatus({ kind: 'idle' });
  }

  function toggleAllVisibleTaskSelection(taskIds: string[], selected: boolean): void {
    setSelectedTaskIds((ids) => {
      const taskIdSet = new Set(taskIds);
      if (!selected) return ids.filter((id) => !taskIdSet.has(id));
      return Array.from(new Set([...ids, ...taskIds]));
    });
    setTaskBulkActionStatus({ kind: 'idle' });
  }

  function clearTaskSelection(): void {
    setSelectedTaskIds([]);
    setTaskBulkActionStatus({ kind: 'idle' });
  }

  function formatTaskBulkActionResult(successCount: number, skippedCount: number, failedCount: number): string {
    if (appShellSettings.appLanguage === 'zh-CN') return `已处理 ${successCount} 项，跳过 ${skippedCount} 项，失败 ${failedCount} 项。`;
    return `${successCount} processed, ${skippedCount} skipped, ${failedCount} failed.`;
  }

  /** 终态变更先确认整批清理，再逐项保存；取消时不修改任何任务。 */
  async function runBulkTaskStatusChange(targetStatus: TaskManagementStatus, taskIds: string[]): Promise<void> {
    const requestedTaskIdSet = new Set(taskIds);
    const requestedTasks = visibleTasks.filter((task) => requestedTaskIdSet.has(task.id));
    const eligibleTasks = requestedTasks.filter((task) => resolveTaskManagementStatus(task) !== targetStatus);
    let skippedCount = requestedTasks.length - eligibleTasks.length;
    const succeededTaskIds: string[] = [];
    const failedTaskIds: string[] = [];
    if (eligibleTasks.length === 0) {
      setTaskBulkActionStatus({ kind: 'done', message: formatTaskBulkActionResult(0, skippedCount, 0) });
      return;
    }
    /** 清理授权只用于本次选中且需要变更的终态任务。 */
    const confirmWorktreeCleanup = targetStatus === activeTaskManagementStatusConfig.roles.completedStatusId || targetStatus === activeTaskManagementStatusConfig.roles.cancelledStatusId;
    if (confirmWorktreeCleanup) {
      /** 使用配置中的状态名称，确认数量不包含已经处于目标状态的任务。 */
      const statusLabel = formatConfiguredTaskManagementStatus(targetStatus, activeTaskManagementStatusConfig, appShellSettings.appLanguage);
      if (!(await requestTaskTerminalCleanupConfirmation(statusLabel, eligibleTasks.length))) return;
    }
    setActionState('updating-task');
    setTaskBulkActionStatus({ kind: 'running', message: formatTaskBulkActionResult(0, skippedCount, 0) });
    try {
      for (const task of eligibleTasks) {
        try {
          const result = await updateTaskManagementStatus(task.id, targetStatus, { expectedUpdatedAt: task.updatedAt ?? '', confirmWorktreeCleanup });
          if (!result || result.kind !== 'updated') {
            skippedCount += 1;
            continue;
          }
          succeededTaskIds.push(task.id);
        } catch {
          failedTaskIds.push(task.id);
        }
      }
      setSelectedTaskIds((ids) => ids.filter((id) => !succeededTaskIds.includes(id)));
      setTaskBulkActionStatus({
        kind: failedTaskIds.length > 0 ? 'failed' : 'done',
        message: formatTaskBulkActionResult(succeededTaskIds.length, skippedCount, failedTaskIds.length),
      });
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function runBulkTaskDelete(taskIds: string[]): Promise<void> {
    if (!props.onDeleteTask) return;
    const requestedTaskIdSet = new Set(taskIds);
    const requestedTasks = visibleTasks.filter((task) => requestedTaskIdSet.has(task.id));
    // 批量删除不替用户猜测父任务处置方式；有直接子任务的任务留到详情中的三选一确认。
    const eligibleTasks = requestedTasks.filter((task) => task.status !== 'running' && task.status !== 'waiting_confirmation' && !currentProjectTasks.some((candidate) => candidate.parentTaskId === task.id));
    const skippedCount = requestedTasks.length - eligibleTasks.length;
    if (eligibleTasks.length === 0) {
      setTaskBulkActionStatus({ kind: 'done', message: formatTaskBulkActionResult(0, skippedCount, 0) });
      return;
    }
    if (!window.confirm(taskWorkspaceCopy.bulkDeleteConfirm(eligibleTasks.length, skippedCount))) return;
    const succeededTaskIds: string[] = [];
    const failedTaskIds: string[] = [];
    setActionState('updating-task');
    setTaskBulkActionStatus({ kind: 'running', message: formatTaskBulkActionResult(0, skippedCount, 0) });
    try {
      for (const task of eligibleTasks) {
        try {
          const nextSnapshot = await props.onDeleteTask(task.id);
          setSnapshot(nextSnapshot);
          succeededTaskIds.push(task.id);
        } catch {
          failedTaskIds.push(task.id);
        }
      }
      setSelectedTaskIds((ids) => ids.filter((id) => !succeededTaskIds.includes(id)));
      setTaskBulkActionStatus({
        kind: failedTaskIds.length > 0 ? 'failed' : 'done',
        message: formatTaskBulkActionResult(succeededTaskIds.length, skippedCount, failedTaskIds.length),
      });
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function deleteTaskWithRelationshipStrategy(taskId: string, input: DeleteTaskRequest): Promise<void> {
    if (!props.onDeleteTask) return;
    setActionState('updating-task');
    try {
      const nextSnapshot = await props.onDeleteTask(taskId, input);
      setSnapshot(nextSnapshot);
      setSelectedTaskIds((ids) => ids.filter((id) => id !== taskId));
      setTaskDeleteDialogTaskId(null);
      setTaskDetailPaneTaskId(undefined);
      setTaskDetail(undefined);
      setActionState('idle');
    } catch (error) {
      recordLocalError('task-delete', error);
      setActionState('idle');
    }
  }

  async function createGitConfirmation(operation: HighRiskGitOperation): Promise<void> {
    if (!props.onCreateGitConfirmation) return;
    setActionState('creating-git-confirmation');
    try {
      setGitConfirmation(await props.onCreateGitConfirmation(operation, operation === 'commit' ? gitCommitMessage.trim() : undefined));
      setGitOperationStatus(gitDiffCopy.operationNotExecuted);
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function confirmGitOperation(): Promise<void> {
    if (!props.onConfirmGitOperation || !gitConfirmation) return;
    setActionState('confirming-git-operation');
    try {
      setGitConfirmation(await props.onConfirmGitOperation(gitConfirmation.id));
      setGitOperationStatus(gitDiffCopy.operationNotExecuted);
      setActionState('idle');
    } catch {
      setGitOperationStatus(gitDiffCopy.operationConfirmFailed);
      setActionState('failed');
    }
  }

  async function rejectGitOperation(): Promise<void> {
    if (!props.onRejectGitOperation || !gitConfirmation) return;
    setActionState('confirming-git-operation');
    try {
      const rejected = await props.onRejectGitOperation(gitConfirmation.id, `用户在 Git Diff 面板拒绝${formatGitOperationLabel(gitConfirmation.operation)}确认`);
      setGitConfirmation(rejected);
      setGitOperationStatus(gitDiffCopy.rejectStatus);
      setActionState('idle');
    } catch {
      setGitOperationStatus(gitDiffCopy.rejectFailed);
      setActionState('failed');
    }
  }

  async function executeConfirmedGitOperation(): Promise<void> {
    if (!props.onExecuteGitOperation || !gitConfirmation || gitConfirmation.status !== 'confirmed') return;
    const executionInput = buildGitOperationExecutionInput(gitConfirmation, {
      branchName: gitConfirmation.operation === 'switch_branch' ? gitSwitchBranchName : gitBranchName,
      baseRef: gitBaseRef,
      stashRef: gitStashRef,
      remote: gitRemote,
      targetRef: gitConfirmation.operation === 'rollback' ? gitRollbackRef : gitTargetRef,
    });
    if (gitConfirmation.operation === 'commit' && !executionInput.message?.trim()) {
      setGitOperationStatus(gitDiffCopy.commitMessageRequired);
      return;
    }
    setActionState('executing-git-operation');
    try {
      const result = await props.onExecuteGitOperation(executionInput);
      setGitOperationStatus(gitDiffCopy.executedStatus(formatGitOperationLabel(result.operation, appShellSettings.appLanguage), result.args.join(' ')));
      setActionState('idle');
    } catch {
      setGitOperationStatus(gitDiffCopy.executeFailed);
      setActionState('failed');
    }
  }

  function setGitHunkDecision(file: { oldPath: string; newPath: string }, hunk: GitDiffHunk, decision: 'accepted' | 'rejected'): void {
    setGitHunkDecisions((current) => ({
      ...current,
      [buildGitHunkReviewKey(file, hunk)]: decision,
    }));
  }

  async function loadGitDiff(): Promise<void> {
    if (!props.onLoadGitDiff) return;
    setActionState('loading-diff');
    try {
      setGitDiff(await props.onLoadGitDiff());
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function exportGitPatch(): Promise<void> {
    if (!props.onExportGitPatch) return;
    setActionState('loading-diff');
    try {
      const patch = await props.onExportGitPatch();
      const saved = props.onExportPatchFile ? await props.onExportPatchFile(patch) : { saved: false, filePath: null };
      setPatchExportStatus(saved.saved ? gitDiffCopy.patchSaved(saved.filePath) : gitDiffCopy.patchGenerated(patch.fileName));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function loadRuntimeStatus(): Promise<void> {
    if (!props.onLoadRuntimeStatus) return;
    setActionState('loading-runtime');
    try {
      setRuntimeStatus(await props.onLoadRuntimeStatus());
      if (props.onLoadSecuritySecrets) setSecuritySecrets(await props.onLoadSecuritySecrets());
      if (props.onLoadSecurityAuditLogs) setSecurityAuditLogs(await props.onLoadSecurityAuditLogs());
      if (props.onLoadReleaseStatus) setReleaseStatus(await props.onLoadReleaseStatus());
      if (props.onLoadTelegramNotificationSettings) {
        const settings = await props.onLoadTelegramNotificationSettings();
        setTelegramNotificationSettings(settings);
        setTelegramNotificationChatIdsInput(settings.chatIds.join(', '));
      }
      if (props.onLoadTelegramSecuritySettings) {
        const settings = await props.onLoadTelegramSecuritySettings();
        setTelegramSecuritySettings(settings);
        setTelegramAllowedUserIdsInput(settings.allowedUserIds.join(', '));
      }
      if (props.onLoadRuntimeAdapters) setRuntimeAdapters(await props.onLoadRuntimeAdapters());
      if (props.onLoadRuntimeSettings) setRuntimeSettings(normalizeRuntimeSettings(await props.onLoadRuntimeSettings()));
      if (props.onLoadProjectConfig && firstProjectId) {
        const loadedConfig = normalizeProjectConfig(await props.onLoadProjectConfig(firstProjectId), firstProjectId);
        setProjectConfig(loadedConfig);
        setProjectConfigForm(toProjectConfigForm(loadedConfig));
      }
      if (props.onLoadAppShellSettings) setAppShellSettings(normalizeRendererAppShellSettings(await props.onLoadAppShellSettings()));
      if (props.onLoadRuntimeSessions) {
        const sessions = await props.onLoadRuntimeSessions();
        setRuntimeSessions(sessions);
        if (sessions[0] && props.onLoadRuntimeSessionLogs) setRuntimeLogs(await props.onLoadRuntimeSessionLogs(sessions[0].id));
      }
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function refreshCodexConfigImport(): Promise<void> {
    if (!props.onInspectCodexConfigImport) return;
    setCodexConfigImportLoading(true);
    setCodexConfigImportError(null);
    try {
      setCodexConfigImportPreview(await props.onInspectCodexConfigImport());
    } catch (error) {
      setCodexConfigImportError(formatVisibleApplicationError(error, appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en'));
    } finally {
      setCodexConfigImportLoading(false);
    }
  }

  async function importCodexConfig(): Promise<void> {
    if (!props.onImportCodexConfig) return;
    setCodexConfigImportLoading(true);
    setCodexConfigImportError(null);
    try {
      const result = await props.onImportCodexConfig();
      setCodexConfigImportResult(result);
      setCodexConfigImportPreview(result);
      if (result.runtimeError) setCodexConfigImportError(result.runtimeError);
    } catch (error) {
      setCodexConfigImportError(formatVisibleApplicationError(error, appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en'));
    } finally {
      setCodexConfigImportLoading(false);
    }
  }

  async function activateCodexConfig(): Promise<void> {
    if (!props.onActivateCodexConfig || !codexConfigImportResult) return;
    setCodexConfigImportLoading(true);
    setCodexConfigImportError(null);
    try {
      const activation = await props.onActivateCodexConfig();
      setCodexConfigImportResult((current) => (current ? { ...current, ...activation, runtimeError: null } : current));
    } catch (error) {
      setCodexConfigImportError(formatVisibleApplicationError(error, appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en'));
    } finally {
      setCodexConfigImportLoading(false);
    }
  }

  async function checkReleaseUpdate(): Promise<void> {
    if (!props.onCheckReleaseUpdate) return;
    setReleaseUpdateCheckState('loading');
    try {
      const update = await props.onCheckReleaseUpdate();
      setReleaseUpdateStatus(update);
      void recordManualUpdateCheckInMain({ zeus: globalThis.window.zeus });
      setReleaseUpdateCheckState('idle');
    } catch (error) {
      setReleaseUpdateCheckState('failed');
      recordLocalError('renderer-action', error);
    }
  }

  async function checkRuntimeAdapter(adapterId: string): Promise<void> {
    if (!props.onCheckRuntimeAdapter) return;
    setActionState('loading-runtime');
    try {
      const status = await props.onCheckRuntimeAdapter(adapterId);
      setRuntimeAdapterChecks((current) => ({
        ...current,
        [adapterId]: status,
      }));
      if (adapterId === runtimeSettings.defaultAdapterId) {
        setRuntimeStatus((current) => ({
          ...(current ?? runtime),
          aiCli: {
            name: status.name,
            command: status.command,
            available: status.available,
            reason: status.reason,
          },
        }));
      }
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  function updateTaskManagementStatusConfigDraft(config: TaskManagementStatusConfig, deletion?: { removedStatusId: string; replacementStatusId?: string }): void {
    const nextConfig = cloneTaskManagementStatusConfig(config);
    setAppShellSettings((current) => ({ ...current, taskManagementStatusTemplate: nextConfig }));
    if (deletion?.replacementStatusId) {
      setTaskManagementStatusReplacements((current) => ({
        ...current,
        __global__: { ...current.__global__, [deletion.removedStatusId]: deletion.replacementStatusId! },
      }));
    }
  }

  async function saveAppShellSettings(): Promise<void> {
    if (!props.onSaveAppShellSettings) return;
    setActionState('loading-runtime');
    try {
      // 通用设置只保存本机偏好，不写入任何业务假数据或密钥明文。
      const savedSettings = await props.onSaveAppShellSettings(toAppShellSettingsSavePayload(appShellSettings, taskManagementStatusReplacements));
      setAppShellSettings((currentSettings) =>
        mergeAppShellSettingsSaveResponse({
          currentSettings,
          savedSettings,
        }),
      );
      await notifyMainAppShellSettingsChanged({
        zeus: window.zeus,
        settings: {
          appLanguage: savedSettings.appLanguage,
          appearance: savedSettings.appearance,
          webviewDebugEnabled: savedSettings.webviewDebugEnabled,
          multiWindowEnabled: savedSettings.multiWindowEnabled,
          backgroundModeEnabled: savedSettings.backgroundModeEnabled,
          desktopNotificationsEnabled: savedSettings.desktopNotificationsEnabled,
          openAtLoginEnabled: savedSettings.openAtLoginEnabled,
        },
      });
      setTaskManagementStatusReplacements({});
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function saveTaskStatusFilter(filter: TaskStatusFilter): Promise<void> {
    if (filter === taskStatusFilter) return;
    const nextSettings = normalizeRendererAppShellSettings({
      ...appShellSettings,
      taskStatusFilter: filter,
    });
    setAppShellSettings(nextSettings);
    if (!props.onSaveAppShellSettings) return;
    try {
      // 只提交筛选字段，避免用旧窗口快照覆盖其他设置或自定义任务状态。
      const savedSettings = await props.onSaveAppShellSettings({ taskStatusFilter: nextSettings.taskStatusFilter });
      setAppShellSettings((currentSettings) =>
        mergeAppShellSettingsSaveResponse({
          currentSettings,
          savedSettings,
        }),
      );
    } catch (error) {
      recordLocalError('task-status-filter-save', error);
    }
  }

  async function saveTaskPageViewMode(pageViewMode: TaskPageViewMode): Promise<void> {
    if (pageViewMode === taskPageViewMode) return;
    const nextSettings = normalizeRendererAppShellSettings({
      ...appShellSettings,
      taskPageView: pageViewMode,
    });
    setAppShellSettings(nextSettings);
    if (pageViewMode === 'board' && activeProjectId && !taskBoardSnapshots[activeProjectId]) void loadTaskBoard(activeProjectId);
    if (!props.onSaveAppShellSettings) return;
    try {
      // 只提交视图模式字段，避免全量回写覆盖其他窗口的设置更新。
      const savedSettings = await props.onSaveAppShellSettings({ taskPageView: nextSettings.taskPageView });
      setAppShellSettings((currentSettings) => mergeAppShellSettingsSaveResponse({ currentSettings, savedSettings }));
    } catch (error) {
      recordLocalError('task-page-view-preference-save', error);
    }
  }

  async function updateTaskBoardSettings(settings: Partial<TaskBoardViewSettings>): Promise<TaskBoardViewSnapshot> {
    if (!activeProjectId || !props.nativeConversationClient) throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '看板设置能力不可用。' : 'Board settings are unavailable.');
    const projectId = activeProjectId;
    const currentBoard = taskBoardSnapshots[projectId] ?? (await loadTaskBoard(projectId));
    if (!currentBoard) throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '无法载入看板配置。' : 'Unable to load board settings.');
    try {
      const board = await props.nativeConversationClient.updateTaskBoard(projectId, currentBoard.revision, settings);
      setTaskBoardSnapshots((current) => ({ ...current, [projectId]: board }));
      return board;
    } catch (error) {
      if (error instanceof ZeusApiError && error.status === 409) await loadTaskBoard(projectId);
      throw error;
    }
  }

  async function moveTaskBoardTask(input: TaskBoardMoveRequest): Promise<{ task: TaskRecord; board: TaskBoardViewSnapshot }> {
    if (!activeProjectId || !props.nativeConversationClient) throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '看板移动能力不可用。' : 'Board move is unavailable.');
    const projectId = activeProjectId;
    try {
      let result: { task: TaskRecord; board: TaskBoardViewSnapshot };
      try {
        result = await props.nativeConversationClient.moveTaskBoardTask(projectId, input);
      } catch (error) {
        if (!(error instanceof ZeusApiError && error.error === 'ZEUS_TASK_WORKTREE_CLEANUP_CONFIRMATION_REQUIRED')) throw error;
        const boardSettings = taskBoardSnapshots[projectId]?.settings;
        const statusId = boardSettings?.groupBy === 'managementStatus' ? input.target.groupId : boardSettings?.subgroupBy === 'managementStatus' ? input.target.subgroupId : null;
        const statusLabel = statusId ? formatConfiguredTaskManagementStatus(statusId, activeTaskManagementStatusConfig, appShellSettings.appLanguage) : appShellSettings.appLanguage === 'zh-CN' ? '终态' : 'terminal status';
        const confirmed = await requestTaskTerminalCleanupConfirmation(statusLabel, undefined, error.cleanupConfirmation);
        if (!confirmed) throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '已取消移动。' : 'Move cancelled.');
        result = await props.nativeConversationClient.moveTaskBoardTask(projectId, { ...input, confirmWorktreeCleanup: true });
      }
      setTaskBoardSnapshots((current) => ({ ...current, [projectId]: result.board }));
      mergeTaskRecord(result.task);
      recordTaskMutationVersion(input.taskId, input.expectedTaskUpdatedAt, result.task.updatedAt);
      refreshOpenTaskEvents(input.taskId);
      return result;
    } catch (error) {
      if (error instanceof ZeusApiError && error.status === 409) {
        await Promise.all([loadTaskBoard(projectId), props.onLoadTask ? props.onLoadTask(input.taskId).then(mergeTaskRecord) : Promise.resolve()]);
      }
      throw error;
    }
  }

  /** 表格布局统一保存到全局，失败时保留原草稿与离开保护。 */
  async function saveTaskTableLayout(): Promise<boolean> {
    if (taskTableLayoutSaveBusy) return false;
    const normalizedDraft = normalizeTaskTableColumnPreferences(activeTaskTableColumns);
    const nextSettings = normalizeRendererAppShellSettings({ ...appShellSettings, taskTableColumns: normalizedDraft });
    setTaskTableLayoutSaveBusy(true);
    try {
      // 仅提交表格列布局，避免把其他旧设置（如任务状态目录）一并回写覆盖。
      const savedSettings = props.onSaveAppShellSettings
        ? normalizeRendererAppShellSettings(
            await props.onSaveAppShellSettings({
              taskTableColumns: {
                ...normalizedDraft,
                columnWidths: normalizedDraft.columnWidths ?? {},
              },
            }),
          )
        : nextSettings;
      // 布局回执只确认布局，不能覆盖保存期间改变的其他全局设置或实体选择。
      setAppShellSettings((currentSettings) => ({ ...currentSettings, taskTableColumns: savedSettings.taskTableColumns }));
      const savedPreferences = resolveTaskTableColumns(savedSettings);
      /** 较晚的成功回执不能覆盖保存期间继续编辑的新草稿。 */
      const draftUnchanged = taskTableColumnPreferencesEqual(taskTableLayoutDraftRef.current.preferences, normalizedDraft);
      setTaskTableLayoutDraft((current) => (taskTableColumnPreferencesEqual(current.preferences, normalizedDraft) ? { preferences: savedPreferences } : current));
      if (saveTaskTableLayoutThenLeaveRef.current && !draftUnchanged) return false;
      if (saveTaskTableLayoutThenLeaveRef.current) {
        saveTaskTableLayoutThenLeaveRef.current = false;
        const leave = pendingTaskTableLayoutLeaveRef.current;
        pendingTaskTableLayoutLeaveRef.current = null;
        pendingTaskTableLayoutLeaveCancelRef.current = null;
        pendingWorkspaceLeaveKindRef.current = null;
        leave?.();
      }
      return true;
    } catch (error) {
      recordLocalError('renderer-action', error);
      return false;
    } finally {
      setTaskTableLayoutSaveBusy(false);
    }
  }

  function requestTaskTableLayoutLeave(leave: () => void, cancel?: () => void): void {
    if (!taskTableLayoutDirty) {
      pendingWorkspaceLeaveKindRef.current = null;
      leave();
      return;
    }
    pendingTaskTableLayoutLeaveRef.current = leave;
    pendingTaskTableLayoutLeaveCancelRef.current = cancel ?? null;
    setTaskTableLayoutLeaveDialogOpen(true);
  }

  function requestWorkspaceLeave(leave: () => void, cancel?: () => void, kind: 'navigation' | 'close' = 'navigation'): void {
    // 数字团队草稿由编辑页同步暂存；导航不再依赖流程完整或服务端保存成功。
    const pendingKind = pendingWorkspaceLeaveKindRef.current;
    if (pendingKind) {
      // 只保留第一次离开意图；后到的操作收到取消，重复关闭请求则等待第一次关闭响应，不能向 Main 重复回传。
      if (kind !== 'close' || pendingKind !== 'close') cancel?.();
      return;
    }
    if (!sourceWorkspaceDirty && !globalAgentSettingsDirty && !taskTableLayoutDirty) {
      leave();
      return;
    }
    pendingWorkspaceLeaveKindRef.current = kind;
    if (sourceWorkspaceDirty || globalAgentSettingsDirty) {
      pendingSourceWorkspaceLeaveRef.current = () => requestTaskTableLayoutLeave(leave, cancel);
      pendingSourceWorkspaceLeaveCancelRef.current = cancel ?? null;
      setSourceWorkspaceLeaveDialogOpen(true);
      return;
    }
    requestTaskTableLayoutLeave(leave, cancel);
  }
  requestWorkspaceLeaveRef.current = requestWorkspaceLeave;

  function cancelSourceWorkspaceLeave(): void {
    const cancel = pendingSourceWorkspaceLeaveCancelRef.current;
    pendingSourceWorkspaceLeaveRef.current = null;
    pendingSourceWorkspaceLeaveCancelRef.current = null;
    pendingWorkspaceLeaveKindRef.current = null;
    setSourceWorkspaceLeaveDialogOpen(false);
    cancel?.();
  }

  function discardSourceWorkspaceAndLeave(): void {
    projectSourceWorkspaceRef.current?.discardAll();
    globalAgentSettingsRef.current?.discard();
    setSourceWorkspaceLeaveDialogOpen(false);
    const leave = pendingSourceWorkspaceLeaveRef.current;
    pendingSourceWorkspaceLeaveRef.current = null;
    pendingSourceWorkspaceLeaveCancelRef.current = null;
    leave?.();
  }

  async function saveSourceWorkspaceAndLeave(): Promise<void> {
    setSourceWorkspaceSaveBusy(true);
    try {
      if (sourceWorkspaceDirty && !(await projectSourceWorkspaceRef.current?.saveAll())) return;
      if (globalAgentSettingsDirty && !(await globalAgentSettingsRef.current?.save())) return;
      setSourceWorkspaceLeaveDialogOpen(false);
      const leave = pendingSourceWorkspaceLeaveRef.current;
      pendingSourceWorkspaceLeaveRef.current = null;
      pendingSourceWorkspaceLeaveCancelRef.current = null;
      leave?.();
    } finally {
      setSourceWorkspaceSaveBusy(false);
    }
  }

  function cancelTaskTableLayoutLeave(): void {
    const cancel = pendingTaskTableLayoutLeaveCancelRef.current;
    pendingTaskTableLayoutLeaveRef.current = null;
    pendingTaskTableLayoutLeaveCancelRef.current = null;
    pendingWorkspaceLeaveKindRef.current = null;
    saveTaskTableLayoutThenLeaveRef.current = false;
    setTaskTableLayoutLeaveDialogOpen(false);
    cancel?.();
  }

  function discardTaskTableLayoutAndLeave(): void {
    setTaskTableLayoutDraft({ preferences: persistedTaskTableColumns });
    setTaskTableLayoutLeaveDialogOpen(false);
    const leave = pendingTaskTableLayoutLeaveRef.current;
    pendingTaskTableLayoutLeaveRef.current = null;
    pendingTaskTableLayoutLeaveCancelRef.current = null;
    pendingWorkspaceLeaveKindRef.current = null;
    leave?.();
  }

  /** 保存并离开直接提交全局布局，失败继续展示原离开确认。 */
  async function beginSaveTaskTableLayoutAndLeave(): Promise<void> {
    saveTaskTableLayoutThenLeaveRef.current = true;
    setTaskTableLayoutLeaveDialogOpen(false);
    if (!(await saveTaskTableLayout())) {
      saveTaskTableLayoutThenLeaveRef.current = false;
      setTaskTableLayoutLeaveDialogOpen(true);
    }
  }

  async function clearNetworkCache(): Promise<void> {
    if (!window.zeus?.clearNetworkCache) return;
    setActionState('loading-runtime');
    try {
      await window.zeus.clearNetworkCache();
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  /** 仅在文件确实保存后更新最近导出状态，取消时结束本次操作。 */
  async function exportLocalSettings(): Promise<void> {
    if (!props.onExportLocalSettings) return;
    setActionState('loading-runtime');
    try {
      const exported = await props.onExportLocalSettings();
      const saved = props.onExportSettingsFile ? await props.onExportSettingsFile(exported) : { saved: false, filePath: null };
      if (!saved.saved || !saved.filePath) {
        setActionState('idle');
        return;
      }
      setDataPortabilityStatus({ kind: 'exported', target: saved.filePath });
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  /** 只提交用户选中的设置快照，取消选择不能触发配置写入。 */
  async function importLocalSettings(): Promise<void> {
    if (!props.onImportLocalSettings) return;
    setActionState('loading-runtime');
    try {
      const selected = props.onImportSettingsFile ? await props.onImportSettingsFile() : { imported: false, filePath: null };
      if (!selected.imported || !selected.snapshot) {
        setActionState('idle');
        return;
      }
      const result = await props.onImportLocalSettings({
        schemaVersion: 1,
        settings: {
          appShell: toSafeAppShellImport(selected.snapshot.settings.appShell),
          runtime: selected.snapshot.settings.runtime,
          telegramNotification: selected.snapshot.settings.telegramNotification,
          telegramSecurity: selected.snapshot.settings.telegramSecurity,
        },
      });
      if (props.onLoadAppShellSettings) {
        const loadedSettings = normalizeRendererAppShellSettings(await props.onLoadAppShellSettings());
        setAppShellSettings(loadedSettings);
        // 导入设置后同步通知桌面主进程，即时更新语言、主题、菜单与后台驻留策略。
        await notifyMainAppShellSettingsChanged({ zeus: window.zeus, settings: loadedSettings });
      }
      if (props.onLoadRuntimeSettings) setRuntimeSettings(normalizeRuntimeSettings(await props.onLoadRuntimeSettings()));
      if (props.onLoadTelegramNotificationSettings) {
        const settings = await props.onLoadTelegramNotificationSettings();
        setTelegramNotificationSettings(settings);
        setTelegramNotificationChatIdsInput(settings.chatIds.join(', '));
      }
      if (props.onLoadTelegramSecuritySettings) {
        const settings = await props.onLoadTelegramSecuritySettings();
        setTelegramSecuritySettings(settings);
        setTelegramAllowedUserIdsInput(settings.allowedUserIds.join(', '));
      }
      setDataPortabilityStatus({ kind: 'imported', target: selected.filePath ?? result.importedAt, changedSettings: result.importedSettings });
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function startRuntimeSession(): Promise<void> {
    if (!props.onStartRuntimeSession || !activeProjectId || !selectedProject) return;
    setActionState('loading-runtime');
    try {
      const session = await props.onStartRuntimeSession({
        projectId: activeProjectId,
        command: runtime.aiCli.command,
        args: ['--version'],
        cwd: selectedProject.localPath,
      });
      setRuntimeSessions((items) => [session, ...items.filter((item) => item.id !== session.id)]);
      if (props.onLoadRuntimeSessionLogs) setRuntimeLogs(await props.onLoadRuntimeSessionLogs(session.id));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function createGenericRuntimeConfirmation(): Promise<void> {
    const shellCommand = runtimeGenericShellCommand.trim();
    if (!props.onCreateRuntimeConfirmation || !activeProjectId || !selectedProject || !shellCommand) return;
    setActionState('loading-runtime');
    try {
      const confirmation = await props.onCreateRuntimeConfirmation({
        action: 'start_generic_session',
        reason: `用户在 Zeus 桌面端明确确认启动 Generic shell Runtime：${shellCommand}`,
        session: {
          projectId: activeProjectId,
          command: 'sh',
          args: ['-lc', shellCommand],
          cwd: selectedProject.localPath,
        },
      });
      setRuntimeConfirmation(confirmation);
      setRuntimeConfirmationCommand(shellCommand);
      setRuntimeConfirmationStatus({ kind: 'created', confirmationId: confirmation.id });
      setActionState('idle');
    } catch {
      setRuntimeConfirmationStatus({ kind: 'create_failed' });
      setActionState('failed');
    }
  }

  async function rejectGenericRuntimeConfirmation(): Promise<void> {
    if (!props.onRejectRuntimeOperation || !runtimeConfirmation) return;
    setActionState('loading-runtime');
    try {
      // 拒绝操作只关闭当前一次性令牌，不启动任何 Runtime 子进程。
      const rejected = await props.onRejectRuntimeOperation(runtimeConfirmation.id, `用户在 Runtime 设置中${sessionWorkspaceCopy.runtimeDrawer.rejectGenericShellConfirmation}`);
      setRuntimeConfirmation(rejected);
      setRuntimeConfirmationStatus({ kind: 'rejected' });
      setActionState('idle');
    } catch {
      setRuntimeConfirmationStatus({ kind: 'reject_failed' });
      setActionState('failed');
    }
  }

  async function confirmAndStartGenericRuntime(): Promise<void> {
    if (!props.onConfirmRuntimeOperation || !props.onStartRuntimeSession || !runtimeConfirmation || !activeProjectId || !selectedProject) return;
    if (!genericShellCriticalConfirmed) {
      setRuntimeConfirmationStatus({ kind: 'critical_phrase_required' });
      return;
    }
    const shellCommand = runtimeGenericShellCommand.trim();
    if (runtimeConfirmationCommand !== shellCommand) {
      setRuntimeConfirmation(undefined);
      setRuntimeConfirmationCommand('');
      setRuntimeConfirmationStatus({ kind: 'changed' });
      return;
    }
    setActionState('loading-runtime');
    try {
      const confirmed = await props.onConfirmRuntimeOperation(runtimeConfirmation.id);
      const session = await props.onStartRuntimeSession({
        projectId: activeProjectId,
        command: 'sh',
        args: ['-lc', shellCommand],
        cwd: selectedProject.localPath,
        confirmationId: confirmed.id,
      });
      setRuntimeConfirmation({
        ...confirmed,
        status: 'consumed',
        consumedAt: new Date().toISOString(),
      });
      setRuntimeConfirmationStatus({ kind: 'consumed', confirmationId: confirmed.id });
      setRuntimeSessions((items) => [session, ...items.filter((item) => item.id !== session.id)]);
      if (props.onLoadRuntimeSessionLogs) setRuntimeLogs(await props.onLoadRuntimeSessionLogs(session.id));
      setActionState('idle');
    } catch {
      setRuntimeConfirmationStatus({ kind: 'failed' });
      setActionState('failed');
    }
  }

  async function sendRuntimeInput(sessionId: string): Promise<void> {
    const input = runtimeInput.trim();
    if (!props.onSendRuntimeInput || !input) return;
    setActionState('loading-runtime');
    try {
      await props.onSendRuntimeInput(sessionId, input);
      setRuntimeInput('');
      if (props.onLoadRuntimeSessionLogs) setRuntimeLogs(await props.onLoadRuntimeSessionLogs(sessionId));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function interruptRuntimeSession(sessionId: string): Promise<void> {
    if (!props.onInterruptRuntimeSession) return;
    setActionState('loading-runtime');
    try {
      const updated = await props.onInterruptRuntimeSession(sessionId);
      setRuntimeSessions((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      if (props.onLoadRuntimeSessionLogs) setRuntimeLogs(await props.onLoadRuntimeSessionLogs(sessionId));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function resizeRuntimeSession(sessionId: string): Promise<void> {
    if (!props.onResizeRuntimeSession) return;
    setActionState('loading-runtime');
    try {
      await props.onResizeRuntimeSession(sessionId, { cols: 120, rows: 32 });
      if (props.onLoadRuntimeSessionLogs) setRuntimeLogs(await props.onLoadRuntimeSessionLogs(sessionId));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function loadRuntimeTerminalSnapshot(sessionId: string): Promise<void> {
    if (!props.onLoadRuntimeTerminalSnapshot) return;
    setActionState('loading-runtime');
    try {
      const snapshot = await props.onLoadRuntimeTerminalSnapshot(sessionId);
      setRuntimeLogs(snapshot.logs);
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function stopRuntimeSession(sessionId: string): Promise<void> {
    if (!props.onStopRuntimeSession) return;
    setActionState('loading-runtime');
    try {
      const stopped = await props.onStopRuntimeSession(sessionId);
      setRuntimeSessions((items) => items.map((item) => (item.id === stopped.id ? stopped : item)));
      if (props.onLoadRuntimeSessionLogs) setRuntimeLogs(await props.onLoadRuntimeSessionLogs(sessionId));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function refreshRuntimeSessions(): Promise<void> {
    if (!props.onLoadRuntimeSessions) return;
    setActionState('loading-runtime');
    try {
      setRuntimeSessions(
        await props.onLoadRuntimeSessions({
          query: runtimeSearchQuery.trim() || undefined,
          favoriteOnly: runtimeFavoriteOnly,
          archived: runtimeShowArchived,
        }),
      );
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function generateRuntimeSessionSummary(sessionId: string): Promise<void> {
    if (!props.onGenerateRuntimeSessionSummary) return;
    setActionState('loading-runtime');
    try {
      const updated = await props.onGenerateRuntimeSessionSummary(sessionId);
      setRuntimeSessions((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function setRuntimeSessionFavorite(session: AiRuntimeSession): Promise<void> {
    if (!props.onSetRuntimeSessionFavorite) return;
    setActionState('loading-runtime');
    try {
      const updated = await props.onSetRuntimeSessionFavorite(session.id, !session.favorite);
      setRuntimeSessions((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function archiveRuntimeSession(sessionId: string): Promise<void> {
    if (!props.onArchiveRuntimeSession) return;
    setActionState('loading-runtime');
    try {
      const archived = await props.onArchiveRuntimeSession(sessionId);
      setRuntimeSessions((items) => items.filter((item) => item.id !== archived.id));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function restoreRuntimeSession(sessionId: string): Promise<void> {
    if (!props.onRestoreRuntimeSession) return;
    setActionState('loading-runtime');
    try {
      const restored = await props.onRestoreRuntimeSession(sessionId);
      setRuntimeSessions((items) => items.map((item) => (item.id === restored.id ? restored : item)));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function createTaskFromRuntimeSession(session: AiRuntimeSession): Promise<void> {
    if (!props.onCreateTaskFromRuntimeSession) return;
    setActionState('creating-task');
    try {
      const idempotencyKey = runtimeTaskIdentityRef.current.get(session.id) ?? createSessionOperationId();
      runtimeTaskIdentityRef.current.set(session.id, idempotencyKey);
      const nextSnapshot = await props.onCreateTaskFromRuntimeSession(session.id, buildRuntimeSessionTaskDraft(session, appShellSettings.appLanguage), idempotencyKey);
      setSnapshot(nextSnapshot);
      runtimeTaskIdentityRef.current.delete(session.id);
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function deleteRuntimeSession(sessionId: string): Promise<void> {
    if (!props.onDeleteRuntimeSession) return;
    setActionState('loading-runtime');
    try {
      const deleted = await props.onDeleteRuntimeSession(sessionId);
      setRuntimeSessions((items) => items.filter((item) => item.id !== deleted.id));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function exportRuntimeLogs(sessionId: string): Promise<void> {
    const logs = runtimeLogs.filter((entry) => entry.sessionId === sessionId);
    let sourceFilePath: string | undefined;
    if (props.onLoadRuntimeTerminalEvents) {
      const terminalEvents = await props.onLoadRuntimeTerminalEvents(sessionId, { limit: 1, offset: 0 });
      sourceFilePath = resolveRuntimeNormalizedLogPath(terminalEvents.items);
    }
    if (!window.zeus?.exportRuntimeLogsToFile || (logs.length === 0 && !sourceFilePath)) {
      setRuntimeLogExportStatus({ kind: 'empty' });
      return;
    }
    setActionState('loading-runtime');
    try {
      const exported = await window.zeus.exportRuntimeLogsToFile({
        fileName: `zeus-runtime-${sessionId}.log`,
        mimeType: 'text/plain',
        sessionId,
        sourceFilePath,
        logs: logs.map((entry) => ({
          createdAt: entry.createdAt,
          stream: entry.stream,
          text: entry.text,
        })),
      });
      setRuntimeLogExportStatus(exported.saved && exported.filePath ? { kind: 'saved', filePath: exported.filePath } : { kind: 'cancelled' });
      setActionState('idle');
    } catch {
      setRuntimeLogExportStatus({ kind: 'failed' });
      setActionState('failed');
    }
  }

  async function copyRuntimeLogs(): Promise<void> {
    const content = runtimeLogs.map(formatRuntimeLogLine).join('\n');
    if (!content) {
      setRuntimeLogCopyStatus({ kind: 'empty' });
      return;
    }
    try {
      await navigator.clipboard?.writeText(content);
      setRuntimeLogCopyStatus({ kind: 'copied' });
    } catch {
      // 非浏览器或权限不足时不伪造复制成功，仅保留可见状态。
      setRuntimeLogCopyStatus({ kind: 'failed' });
    }
  }

  async function saveTelegramBotToken(): Promise<void> {
    const token = telegramTokenInput.trim();
    if (!props.onSaveTelegramBotToken || !token) return;
    setActionState('loading-runtime');
    try {
      setSecuritySecrets(await props.onSaveTelegramBotToken(token));
      setTelegramTokenInput('');
      if (props.onLoadRuntimeStatus) setRuntimeStatus(await props.onLoadRuntimeStatus());
      if (props.onLoadSecurityAuditLogs) setSecurityAuditLogs(await props.onLoadSecurityAuditLogs());
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function clearTelegramBotToken(): Promise<void> {
    if (!props.onClearTelegramBotToken) return;
    setActionState('loading-runtime');
    try {
      setSecuritySecrets(await props.onClearTelegramBotToken());
      if (props.onLoadRuntimeStatus) setRuntimeStatus(await props.onLoadRuntimeStatus());
      if (props.onLoadSecurityAuditLogs) setSecurityAuditLogs(await props.onLoadSecurityAuditLogs());
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function saveExternalApiKey(): Promise<void> {
    const key = externalApiKeyInput.trim();
    if (!props.onSaveExternalApiKey || !key) return;
    setActionState('loading-runtime');
    try {
      setSecuritySecrets(await props.onSaveExternalApiKey(key));
      setExternalApiKeyInput('');
      if (props.onLoadSecurityAuditLogs) setSecurityAuditLogs(await props.onLoadSecurityAuditLogs());
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function clearExternalApiKey(): Promise<void> {
    if (!props.onClearExternalApiKey) return;
    setActionState('loading-runtime');
    try {
      setSecuritySecrets(await props.onClearExternalApiKey());
      if (props.onLoadSecurityAuditLogs) setSecurityAuditLogs(await props.onLoadSecurityAuditLogs());
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function resetSecurity(): Promise<void> {
    if (!props.onResetSecurity) return;
    setActionState('loading-runtime');
    try {
      const reset = await props.onResetSecurity();
      setSecuritySecrets(reset.secrets);
      setTelegramNotificationSettings(reset.telegramNotificationSettings);
      setTelegramNotificationChatIdsInput(reset.telegramNotificationSettings.chatIds.join(', '));
      setTelegramSecuritySettings(reset.telegramSecuritySettings);
      setTelegramAllowedUserIdsInput(reset.telegramSecuritySettings.allowedUserIds.join(', '));
      if (props.onLoadRuntimeStatus) setRuntimeStatus(await props.onLoadRuntimeStatus());
      if (props.onLoadTelegramPollingStatus) setTelegramPollingStatus(await props.onLoadTelegramPollingStatus());
      if (props.onLoadSecurityAuditLogs) setSecurityAuditLogs(await props.onLoadSecurityAuditLogs());
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function saveTelegramNotificationSettings(): Promise<void> {
    if (!props.onSaveTelegramNotificationSettings) return;
    setActionState('loading-runtime');
    try {
      const settings = await props.onSaveTelegramNotificationSettings({
        enabled: telegramNotificationSettings.enabled,
        chatIds: parseNumericList(telegramNotificationChatIdsInput),
        silentMode: telegramNotificationSettings.silentMode,
      });
      setTelegramNotificationSettings(settings);
      setTelegramNotificationChatIdsInput(settings.chatIds.join(', '));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function testTelegramConnection(): Promise<void> {
    if (!props.onTestTelegramConnection) return;
    setActionState('loading-runtime');
    try {
      // 主动测试只回显 Chat ID、尝试次数和时间，不把 Bot Token 或消息明文写入界面状态。
      const result = await props.onTestTelegramConnection();
      setTelegramTestStatus(settingsWorkspaceCopy.telegram.testSuccess(result.chatIds.join(', '), result.attempts, result.sentAt));
      setActionState('idle');
    } catch {
      setTelegramTestStatus(settingsWorkspaceCopy.telegram.testFailed);
      setActionState('failed');
    }
  }

  async function saveTelegramSecuritySettings(): Promise<void> {
    if (!props.onSaveTelegramSecuritySettings) return;
    setActionState('loading-runtime');
    try {
      const settings = await props.onSaveTelegramSecuritySettings({
        allowedUserIds: parseNumericList(telegramAllowedUserIdsInput),
      });
      setTelegramSecuritySettings(settings);
      setTelegramAllowedUserIdsInput(settings.allowedUserIds.join(', '));
      setRuntimeStatus(await props.onLoadRuntimeStatus?.());
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function loadTaskTemplates(): Promise<void> {
    if (!props.onLoadTaskTemplates) return;
    setActionState('loading-templates');
    try {
      setTaskTemplates(await props.onLoadTaskTemplates(activeProjectId));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function createTaskFromTemplate(templateId: string): Promise<void> {
    if (!props.onCreateTaskFromTemplate || !activeProjectId) return;
    setActionState('creating-task');
    try {
      const identityKey = `${activeProjectId}:${templateId}`;
      const idempotencyKey = templateTaskIdentityRef.current.get(identityKey) ?? createSessionOperationId();
      templateTaskIdentityRef.current.set(identityKey, idempotencyKey);
      const nextSnapshot = await props.onCreateTaskFromTemplate(templateId, activeProjectId, idempotencyKey);
      setConversationDraftOpen(false);
      setSnapshot(nextSnapshot);
      const latestTaskId = nextSnapshot.tasks.at(-1)?.id;
      if (latestTaskId && props.onLoadTaskEvents) {
        setTaskEvents(await props.onLoadTaskEvents(latestTaskId));
      }
      setActionState('idle');
      templateTaskIdentityRef.current.delete(identityKey);
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  function handleMainNavigate(target: WorkspaceViewId): void {
    const navigate = () => {
      setDigitalTeamTask(undefined);
      setDigitalTeamEntrySelection(undefined);
      setActiveNavTarget(target);
      if (typeof window !== 'undefined') {
        // 只更新地址栏语义，不触发浏览器原生锚点滚动，避免左栏和主工作区一起跳到底部。
        window.history.replaceState(null, '', `#${target}`);
      }
      workspaceScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    };
    if (target === activeNavTarget) {
      navigate();
      return;
    }
    requestWorkspaceLeave(navigate);
  }

  /** Git 收起不改变底层页面或项目。 */
  const closeProjectGit = useCallback(() => setProjectGitOpen(false), [setProjectGitOpen]);

  /** 右侧图标与快捷键共用当前项目的 Git 开关。 */
  function toggleProjectGit(): void {
    if (!selectedProject || selectedProject.id === temporaryWorkspaceId) return;
    setProjectGitOpen(!projectGitOpen);
  }

  /** 源码仍整页导航；Git 只打开侧栏，跨项目时沿用离开保护。 */
  function openProjectSection(
    project: ProjectRecord,
    section: ProjectWorkspaceSection,
    codeMode: ProjectCodeWorkspaceMode = 'source',
    sourceTarget: FilePreviewSourceWorkspace | null = null,
    /** 从底部 Git 打开编辑器时保留面板，在导航获准后再交接标签请求。 */
    options?: { keepGitOpen?: boolean; onNavigated?(): void },
  ): void {
    if (section === 'code' && codeMode === 'git') {
      if (project.id === temporaryWorkspaceId) return;
      /** 同项目保留底层页面；跨项目更新身份前保护原草稿。 */
      const openGit = () => {
        activeProjectIdRef.current = project.id;
        setProjectDetail(project);
        setProjectGitOpen(true);
      };
      if (project.id === activeProjectId) openGit();
      else requestWorkspaceLeave(openGit);
      return;
    }
    /** 统一导航状态和地址，不把命令弹窗作为页面模式。 */
    const navigate = () => {
      activeProjectIdRef.current = project.id;
      setProjectDetail(project);
      setConversationDraftOpen(false);
      setActiveNavTarget(section === 'sessions' ? 'conversations' : 'projects');
      setActiveProjectSection(section);
      setSourceWorkspaceTarget(section === 'code' ? sourceTarget : null);
      if (sourceTarget) {
        // 原生源码页接管显示后关闭当前审阅层，避免旧弹层遮挡编辑器。
        setTaskGitReviewState(null);
        setTaskGitMergeTaskId(null);
      }
      if (section === 'code' && !options?.keepGitOpen) setProjectGitOpen(false);
      setProjectCommandsProjectId(null);
      // 项目设置直接进入数字员工，不再自动打开旧项目配置抽屉。
      setProjectPanel(undefined);
      if (typeof window !== 'undefined') window.history.replaceState(null, '', section === 'code' ? `#project-code-${codeMode}` : `#project-${section}`);
      workspaceScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      options?.onNavigated?.();
    };
    if (
      project.id === activeProjectId &&
      activeNavTarget === (section === 'sessions' ? 'conversations' : 'projects') &&
      section === activeProjectSection &&
      (sourceWorkspaceTarget?.project.id ?? activeProjectId) === (sourceTarget?.project.id ?? project.id)
    ) {
      navigate();
      return;
    }
    requestWorkspaceLeave(navigate);
  }

  /** 命令弹窗绑定请求项目，所有入口均保留点击时的页面和草稿。 */
  function openProjectCommands(projectId: string): void {
    /** 项目必须仍存在，避免旧会话误用当前项目执行命令。 */
    const project = snapshot.projects.find((candidate) => candidate.id === projectId);
    if (!project || project.id === temporaryWorkspaceId) {
      recordLocalError('project-commands-open', new Error('The conversation project is no longer available.'));
      return;
    }
    setProjectCommandsProjectId(project.id);
  }

  async function togglePinnedProject(projectId: string): Promise<void> {
    const currentIds = appShellSettings.pinnedProjectIds;
    const nextPinnedProjectIds = currentIds.includes(projectId) ? currentIds.filter((id) => id !== projectId) : [projectId, ...currentIds];
    const nextSettings = normalizeRendererAppShellSettings({ ...appShellSettings, pinnedProjectIds: nextPinnedProjectIds });
    setAppShellSettings(nextSettings);
    if (!props.onSaveAppShellSettings) return;
    try {
      // 只提交置顶项目列表，避免覆盖其他窗口刚修改的任务状态或全局设置。
      const savedSettings = await props.onSaveAppShellSettings({ pinnedProjectIds: nextSettings.pinnedProjectIds });
      setAppShellSettings((currentSettings) =>
        mergeAppShellSettingsSaveResponse({
          currentSettings,
          savedSettings,
        }),
      );
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  async function toggleCollapsedProject(projectId: string): Promise<void> {
    const currentIds = appShellSettings.collapsedProjectIds;
    const nextCollapsedProjectIds = currentIds.includes(projectId) ? currentIds.filter((id) => id !== projectId) : [...currentIds, projectId];
    const nextSettings = normalizeRendererAppShellSettings({ ...appShellSettings, collapsedProjectIds: nextCollapsedProjectIds });
    setAppShellSettings(nextSettings);
    if (!props.onSaveAppShellSettings) return;
    try {
      // 只提交折叠项目列表，避免覆盖其他窗口刚修改的任务状态或全局设置。
      const savedSettings = await props.onSaveAppShellSettings({ collapsedProjectIds: nextSettings.collapsedProjectIds });
      setAppShellSettings((currentSettings) => ({
        ...mergeAppShellSettingsSaveResponse({
          currentSettings,
          savedSettings,
        }),
        // 展开操作可能连续发生；慢返回只确认服务端写入，不回滚用户刚完成的下一次折叠选择。
        collapsedProjectIds: currentSettings.collapsedProjectIds,
      }));
    } catch (error) {
      recordLocalError('renderer-action', error);
    }
  }

  function repositoryPickerLabel(): string {
    if (actionState === 'creating-project') return uiCopy.sidebar.creatingRepository;
    return uiCopy.sidebar.selectRepository;
  }

  /** 顶部空白区继续手动拖窗；真实控件、正文和门户弹层不进入拖拽流程。 */
  function handleWindowDragPointerDown(event: ReactPointerEvent<HTMLElement>): void {
    if (
      !(event.target instanceof Element) ||
      !event.currentTarget.contains(event.target) ||
      event.target.closest('button, a, input, select, textarea, label, summary, [tabindex], [role="button"], [role="combobox"], [role="menuitem"], [contenteditable="true"]')
    )
      return;
    /** 沿用布局定义的拖拽高度，避免导航变化后再次覆盖工作区按钮。 */
    const dragBounds = event.currentTarget.querySelector('.window-drag-strip')?.getBoundingClientRect();
    if (!dragBounds || event.clientY < dragBounds.top || event.clientY >= dragBounds.bottom) return;
    const bridge = window.zeus;
    if (event.button !== 0 || !bridge?.beginWindowDrag || !bridge.moveWindowDrag || !bridge.endWindowDrag) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // 某些系统级拖拽事件不会允许 capture；后续仍通过 window 级监听完成拖拽。
    }
    void bridge.beginWindowDrag({
      screenX: event.screenX,
      screenY: event.screenY,
    });

    const handlePointerMove = (moveEvent: PointerEvent) => {
      void bridge.moveWindowDrag({
        screenX: moveEvent.screenX,
        screenY: moveEvent.screenY,
      });
    };
    const finishWindowDrag = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', finishWindowDrag);
      window.removeEventListener('pointercancel', finishWindowDrag);
      try {
        target.releasePointerCapture(event.pointerId);
      } catch {
        // release 失败不影响 Main 进程清理拖拽状态。
      }
      void bridge.endWindowDrag();
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', finishWindowDrag, { once: true });
    window.addEventListener('pointercancel', finishWindowDrag, { once: true });
  }

  const projectSidebarWidth = clampProjectSidebarWidth(projectSidebarPreferredWidth, projectSidebarViewportWidth);
  const projectSidebarMaximumWidth = clampProjectSidebarWidth(PROJECT_SIDEBAR_MAX_WIDTH, projectSidebarViewportWidth);
  const projectSidebarShellStyle = {
    '--zeus-project-sidebar-width': `${projectSidebarWidth}px`,
  } as CSSProperties;
  const workspaceDrawerPortalStyle = {
    // 会话抽屉避开活动栏与来源列表；其他模式只避开固定活动栏。
    '--zeus-drawer-sidebar-inline-size': `${activeNavTarget !== 'settings' && activeNavTarget !== 'skills' && activeNavTarget !== 'digital-employees' && activeNavTarget !== 'digital-teams' && activeNavTarget !== 'automations' && activeProjectSection === 'sessions' ? projectSidebarWidth + 49 : 49}px`,
  } as CSSProperties;
  const projectDrawerVisualProps = projectPanel === 'config' ? ({ presentation: 'floating', backdrop: 'dimmed', size: 'wide' } as const) : ({ presentation: 'sheet', backdrop: 'dimmed', size: 'wide' } as const);

  function commitProjectSidebarPreferredWidth(width: number): void {
    const nextWidth = normalizeProjectSidebarPreferredWidth(width);
    projectSidebarCommittedWidthRef.current = nextWidth;
    setProjectSidebarPreferredWidth(nextWidth);
    persistProjectSidebarPreferredWidth(nextWidth);
  }

  function resetProjectSidebarWidth(): void {
    projectSidebarCommittedWidthRef.current = PROJECT_SIDEBAR_DEFAULT_WIDTH;
    setProjectSidebarPreferredWidth(PROJECT_SIDEBAR_DEFAULT_WIDTH);
    persistProjectSidebarPreferredWidth(PROJECT_SIDEBAR_DEFAULT_WIDTH);
  }

  function handleProjectSidebarResizeKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Home' || event.key === 'End' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const nextWidth = adjustProjectSidebarWidthForKeyboard(projectSidebarWidth, event.key, event.shiftKey, projectSidebarViewportWidth);
      if (nextWidth !== null && nextWidth !== projectSidebarWidth) commitProjectSidebarPreferredWidth(nextWidth);
    }
  }

  function handleProjectSidebarResizePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    projectSidebarDragCleanupRef.current?.();
    const target = event.currentTarget;
    const pointerId = event.pointerId;
    const startClientX = event.clientX;
    const startPreferredWidth = projectSidebarCommittedWidthRef.current;
    const startWidth = projectSidebarWidth;
    let dragState: ProjectSidebarDragState = {
      pointerId,
      startPreferredWidth,
      startRenderedWidth: startWidth,
      startClientX,
      lastClientX: startClientX,
    };
    let animationFrame = 0;

    try {
      target.setPointerCapture(pointerId);
    } catch {
      // Electron 系统层可能拒绝 capture；window 级监听仍能完成拖动。
    }
    setProjectSidebarResizing(true);

    const applyPendingWidth = () => {
      animationFrame = 0;
      setProjectSidebarPreferredWidth(clampProjectSidebarWidth(startWidth + dragState.lastClientX - startClientX, window.innerWidth));
    };
    const handlePointerMove = (moveEvent: PointerEvent) => {
      const transition = transitionProjectSidebarDrag(dragState, { type: 'move', pointerId: moveEvent.pointerId, clientX: moveEvent.clientX });
      if (!transition.accepted || !transition.state) return;
      dragState = transition.state;
      if (animationFrame !== 0) return;
      animationFrame = window.requestAnimationFrame(applyPendingWidth);
    };
    const cleanup = () => {
      if (animationFrame !== 0) window.cancelAnimationFrame(animationFrame);
      animationFrame = 0;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', finishProjectSidebarResize);
      window.removeEventListener('pointercancel', cancelProjectSidebarResize);
      window.removeEventListener('blur', cancelProjectSidebarResize);
      target.removeEventListener('lostpointercapture', cancelProjectSidebarResize);
      try {
        target.releasePointerCapture(pointerId);
      } catch {
        // capture 未建立时无需额外处理。
      }
      projectSidebarDragCleanupRef.current = null;
    };
    const cancelProjectSidebarResize = (cancelEvent?: Event) => {
      const eventPointerId = cancelEvent && 'pointerId' in cancelEvent ? (cancelEvent as PointerEvent).pointerId : undefined;
      const transition = transitionProjectSidebarDrag(dragState, { type: 'cancel', pointerId: eventPointerId });
      if (!transition.accepted || !transition.result) return;
      cleanup();
      setProjectSidebarPreferredWidth(transition.result.preferredWidth);
      setProjectSidebarResizing(false);
    };
    const finishProjectSidebarResize = (finishEvent: PointerEvent) => {
      const transition = transitionProjectSidebarDrag(dragState, { type: 'finish', pointerId: finishEvent.pointerId, clientX: finishEvent.clientX, viewportWidth: window.innerWidth });
      if (!transition.accepted || !transition.result) return;
      cleanup();
      setProjectSidebarPreferredWidth(transition.result.preferredWidth);
      if (transition.result.persist) {
        projectSidebarCommittedWidthRef.current = transition.result.preferredWidth;
        persistProjectSidebarPreferredWidth(transition.result.preferredWidth);
      }
      setProjectSidebarResizing(false);
    };

    projectSidebarDragCleanupRef.current = cancelProjectSidebarResize;
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', finishProjectSidebarResize);
    window.addEventListener('pointercancel', cancelProjectSidebarResize);
    window.addEventListener('blur', cancelProjectSidebarResize);
    target.addEventListener('lostpointercapture', cancelProjectSidebarResize);
  }

  /** 稳定化会话工作区 Git 上下文引用，避免父层重绘触发子卡片无谓重载。 */
  const sessionGitContext = useMemo(() => (props.commandClient && selectedProject ? { client: props.commandClient, project: selectedProject } : undefined), [props.commandClient, selectedProject]);
  /** 悬停预挂载槽位复用稳定 Git 上下文引用，跨项目悬停也不击穿 ConnectedSessionWorkspace memo。 */
  const premountGitContext = useMemo(
    () =>
      props.commandClient && hoverPremountTarget?.project
        ? hoverPremountTarget.project.id === selectedProject?.id
          ? sessionGitContext
          : { client: props.commandClient, project: hoverPremountTarget.project }
        : undefined,
    [hoverPremountTarget?.project, props.commandClient, selectedProject?.id, sessionGitContext],
  );
  /** 稳定化模型设置入口回调，避免每次渲染重建引用。 */
  const openSessionAiSettings = useCallback((section: 'runtime' | 'models') => {
    window.dispatchEvent(new CustomEvent(modelSetupRequestedEvent, { detail: section === 'runtime' ? 'codex' : 'choose' }));
  }, []);
  /** 稳定化会话工作区动作回调，防止工作台无关按钮点击击穿 ConnectedSessionWorkspace memo。 */
  const sessionActionSourcesRef = useRef({
    chooseNativeConversationAttachments,
    startNativeConversation,
    startProjectConversation,
    setSettingsCategory,
    handleMainNavigate,
    updateTaskManagementStatus,
    openTaskGitDelivery,
    nativeSessionTask,
    commandClient: props.commandClient,
    tasksById,
    requestWorkspaceLeave,
    setDigitalTeamTask,
    setDigitalTeamEntrySelection,
    setActiveNavTarget,
    workspaceScrollRef,
    recordLocalError,
  });
  sessionActionSourcesRef.current = {
    chooseNativeConversationAttachments,
    startNativeConversation,
    startProjectConversation,
    setSettingsCategory,
    handleMainNavigate,
    updateTaskManagementStatus,
    openTaskGitDelivery,
    nativeSessionTask,
    commandClient: props.commandClient,
    tasksById,
    requestWorkspaceLeave,
    setDigitalTeamTask,
    setDigitalTeamEntrySelection,
    setActiveNavTarget,
    workspaceScrollRef,
    recordLocalError,
  };
  const stableChooseNativeConversationAttachments = useCallback(() => sessionActionSourcesRef.current.chooseNativeConversationAttachments(), []);
  const stableStartNativeConversation = useCallback((...args: Parameters<typeof startNativeConversation>) => sessionActionSourcesRef.current.startNativeConversation(...args), []);
  const stableStartProjectConversation = useCallback((...args: Parameters<typeof startProjectConversation>) => sessionActionSourcesRef.current.startProjectConversation(...args), []);
  const stableOpenComputerSettings = useCallback(() => {
    sessionActionSourcesRef.current.setSettingsCategory('browser');
    sessionActionSourcesRef.current.handleMainNavigate('settings');
  }, []);
  const stableUpdateTaskManagementStatus = useCallback((taskId: string, status: string) => sessionActionSourcesRef.current.updateTaskManagementStatus(taskId, status), []);
  const stableOpenTaskGitDelivery = useCallback((taskId: string, workspaceId?: string | null) => sessionActionSourcesRef.current.openTaskGitDelivery(taskId, workspaceId), []);
  const stableOpenDigitalTeamRun = useCallback(async (runId: string) => {
    const current = sessionActionSourcesRef.current;
    const taskRecord = current.nativeSessionTask;
    if (!taskRecord || !current.commandClient) return;
    try {
      /** 完整任务可能尚未进入列表，缺少时读取真实任务，不能让可见入口静默失效。 */
      const task = current.tasksById.get(taskRecord.id) ?? (await current.commandClient.loadTask(taskRecord.id));
      /** 任务入口保留准确运行选择；全局导航会清除该选择，不能复用。 */
      current.requestWorkspaceLeave(() => {
        current.setDigitalTeamTask(task);
        current.setDigitalTeamEntrySelection({ kind: 'run', runId });
        current.setActiveNavTarget('digital-teams');
        window.history.replaceState(null, '', '#digital-teams');
        current.workspaceScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      });
    } catch (cause) {
      current.recordLocalError('open-task-digital-team-run', cause);
    }
  }, []);

  /** 任务详情由左栏显示团队状态，独立会话页保留原进展入口。 */
  function renderNativeConversationWorkspace(onOpenTaskDetail: (taskId: string) => void, embeddedInTask = false): ReactNode {
    /** 原会话阅读与输入保持同一控制器，不因后台团队状态重读重新创建。 */
    const workspace = renderNativeConversationWorkspaceContent(onOpenTaskDetail, embeddedInTask);
    /** 悬停离屏预挂载槽位：以 controllerEnabled=false 零副作用预排 DOM，命中点击时按同 key 原地转正。 */
    const premount =
      !embeddedInTask && hoverPremountTarget && props.nativeConversationClient
        ? (() => {
            const premountSession = (
              <ConnectedSessionWorkspace
                key={hoverPremountTarget.key}
                language={appShellSettings.appLanguage}
                client={props.nativeConversationClient}
                controllerEnabled={false}
                inputSuggestionSettings={appShellSettings.inputSuggestions}
                conversation={hoverPremountTarget.choice}
                task={hoverPremountTarget.task}
                owner={hoverPremountTarget.owner}
                projectPath={hoverPremountTarget.project.localPath}
                terminalClient={sessionTerminalClient}
                choices={hoverPremountTarget.choices}
                initialCachedState={hoverPremountTarget.cachedState}
                suppressComposer={hoverPremountTarget.choice.readOnly}
                embeddedInTask={false}
                taskManagementStatusChangeBusy={updatingTaskBusy}
                onChooseAttachments={props.onChooseConversationResources ? stableChooseNativeConversationAttachments : undefined}
                onStateChange={recordNativeConversationRuntimeState}
                onStartConversation={stableStartNativeConversation}
                onStartProjectConversation={stableStartProjectConversation}
                onLoadSkills={props.nativeConversationClient.loadSkills}
                onLoadDigitalEmployees={props.commandClient?.loadProjectDigitalEmployees}
                onOpenAiSettings={openSessionAiSettings}
                onOpenComputerSettings={stableOpenComputerSettings}
                onOpenTaskDetail={onOpenTaskDetail}
                onTaskManagementStatusChange={stableUpdateTaskManagementStatus}
                gitContext={premountGitContext}
                onOpenTaskGitDelivery={stableOpenTaskGitDelivery}
                onLatestContentVisibilityChange={setLatestConversationContentVisible}
              />
            );
            return {
              key: hoverPremountTarget.key,
              conversationId: hoverPremountTarget.choice.id,
              content:
                hoverPremountTarget.task && props.commandClient ? (
                  <div className="task-conversation-with-team-progress">
                    <TaskDigitalTeamProgress
                      key={`${hoverPremountTarget.task.id}:${hoverPremountTarget.choice.id}`}
                      task={hoverPremountTarget.task}
                      conversationId={hoverPremountTarget.choice.id}
                      language={appShellSettings.appLanguage}
                      client={props.commandClient}
                      subscribe={props.onSubscribeRealtimeEvents}
                      onOpenRun={stableOpenDigitalTeamRun}
                    />
                    {premountSession}
                  </div>
                ) : (
                  premountSession
                ),
            };
          })()
        : null;
    /** 保留正文与团队进展的共同外壳，跨项目切换不改变已有页面在树中的位置。 */
    const retainWorkspace = (content: ReactNode): ReactNode => (
      <ConversationWorkspaceCache
        conversationId={selectedNativeConversation?.id}
        conversationKey={
          selectedNativeConversation?.transportKind === 'codex_native'
            ? `${selectedNativeConversation.projectId}:${selectedTaskModelPushOperation?.navigationId ?? selectedNativeConversation.navigationId ?? selectedNativeConversation.id}`
            : undefined
        }
        premount={premount}
      >
        {content}
      </ConversationWorkspaceCache>
    );
    /** 完整页和任务内嵌页共用准确会话关联，不能由外层任务另取一份旧运行。 */
    if (embeddedInTask || !nativeSessionTask || !selectedNativeConversation || !props.commandClient) return retainWorkspace(workspace);
    return retainWorkspace(
      <div className="task-conversation-with-team-progress">
        <TaskDigitalTeamProgress
          key={`${nativeSessionTask.id}:${selectedNativeConversation.id}`}
          task={nativeSessionTask}
          conversationId={selectedNativeConversation.id}
          language={appShellSettings.appLanguage}
          client={props.commandClient}
          subscribe={props.onSubscribeRealtimeEvents}
          onOpenRun={stableOpenDigitalTeamRun}
        />
        {workspace}
      </div>,
    );
  }

  /** 只释放本次已定位的问题，后来的导航意图仍由当前工作区处理。 */
  const completeAsyncQuestionNavigation = useCallback(
    (question: AsyncQuestionNotification, error?: unknown) => {
      setPendingAsyncQuestion((current) => (current === question ? null : current));
      if (error) recordLocalError('conversation-notification-question', error);
    },
    [recordLocalError, setPendingAsyncQuestion],
  );

  /** 保留既有会话控制器与新建、重试、归档阅读的实际入口。 */
  function renderNativeConversationWorkspaceContent(onOpenTaskDetail: (taskId: string) => void, embeddedInTask = false): ReactNode {
    const taskReadOnlyGate =
      (nativeSessionTaskReadOnly || selectedNativeConversation?.archived) && nativeSessionTask && selectedNativeConversation
        ? {
            actionLabel: nativeSessionTaskReadOnly ? (appShellSettings.appLanguage === 'zh-CN' ? '重新打开任务' : 'Reopen task') : appShellSettings.appLanguage === 'zh-CN' ? '恢复会话' : 'Restore conversation',
            busy: taskConversationReopenState?.conversationId === selectedNativeConversation.id && taskConversationReopenState.status === 'busy',
            error: taskConversationReopenState?.conversationId === selectedNativeConversation.id && taskConversationReopenState.status === 'error' ? taskConversationReopenState.error : null,
            onAction: () => reopenTaskFromConversation(nativeSessionTask.id, selectedNativeConversation.id),
          }
        : undefined;
    if (selectedTaskModelPushOperation && (!taskModelPushHasRealChoice(selectedTaskModelPushOperation) || selectedTaskModelPushOperation.status !== 'accepted') && nativeSessionOwner && props.nativeConversationClient) {
      const pending = selectedTaskModelPushOperation;
      return (
        <ConnectedSessionWorkspace
          key={`${pending.choice.projectId}:${pending.navigationId}`}
          language={appShellSettings.appLanguage}
          client={props.nativeConversationClient}
          controllerEnabled={false}
          inputSuggestionSettings={appShellSettings.inputSuggestions}
          localState={pending.session}
          conversation={pending.choice}
          task={nativeSessionTask}
          owner={nativeSessionOwner}
          choices={nativeSessionChoices}
          initialOptimisticState={pending.session}
          initialCapabilities={pending.capabilities}
          stableConversationId={pending.navigationId}
          embeddedInTask={embeddedInTask}
          taskManagementStatusChangeBusy={updatingTaskBusy}
          creationStatus={
            pending.status === 'failed'
              ? {
                  state: 'failed',
                  message: appShellSettings.appLanguage === 'zh-CN' ? '会话创建失败' : 'Conversation creation failed',
                  error: pending.error,
                  errorCause: pending.errorCause,
                  retryLabel: pending.contextRefreshRequired ? (appShellSettings.appLanguage === 'zh-CN' ? '重新确认' : 'Review') : appShellSettings.appLanguage === 'zh-CN' ? '重试' : 'Retry',
                  onRetry: pending.contextRefreshRequired || pending.canRetry ? () => retryTaskModelPush(pending.task.id) : undefined,
                }
              : pending.retryProgress
                ? {
                    state: 'retrying',
                    message: appShellSettings.appLanguage === 'zh-CN' ? '正在重试' : 'Retrying',
                    retryAttempt: pending.retryProgress.retryAttempt,
                    maxRetries: pending.retryProgress.maxRetries,
                  }
                : {
                    state: 'creating',
                    message: appShellSettings.appLanguage === 'zh-CN' ? '正在连接' : 'Connecting',
                  }
          }
          localActions={taskModelPushWorkspaceActions(pending, onOpenTaskDetail)}
          onStartConversation={stableStartNativeConversation}
          onStartProjectConversation={stableStartProjectConversation}
          onLoadSkills={props.nativeConversationClient.loadSkills}
          onLoadDigitalEmployees={props.commandClient?.loadProjectDigitalEmployees}
          onOpenAiSettings={openSessionAiSettings}
          onOpenComputerSettings={stableOpenComputerSettings}
          onOpenTaskDetail={onOpenTaskDetail}
          onTaskManagementStatusChange={stableUpdateTaskManagementStatus}
          gitContext={sessionGitContext}
          onOpenTaskGitDelivery={stableOpenTaskGitDelivery}
          onLatestContentVisibilityChange={setLatestConversationContentVisible}
        />
      );
    }
    if (selectedNativeConversation && props.nativeConversationClient && selectedNativeConversation.transportKind === 'codex_native' && nativeSessionOwner) {
      const targetWorkspace = (
        <ConnectedSessionWorkspace
          key={`${selectedNativeConversation.projectId}:${selectedTaskModelPushOperation?.navigationId ?? selectedNativeConversation.navigationId ?? selectedNativeConversation.id}`}
          language={appShellSettings.appLanguage}
          client={props.nativeConversationClient}
          controllerEnabled={!selectedTaskModelPushOperation || (selectedTaskModelPushOperation.status === 'accepted' && taskModelPushHasRealChoice(selectedTaskModelPushOperation))}
          inputSuggestionSettings={appShellSettings.inputSuggestions}
          localState={selectedTaskModelPushOperation?.session}
          localActions={selectedTaskModelPushOperation ? taskModelPushWorkspaceActions(selectedTaskModelPushOperation, onOpenTaskDetail) : undefined}
          conversation={selectedNativeConversation}
          asyncQuestionNavigation={pendingAsyncQuestion ? { target: pendingAsyncQuestion, onSettled: completeAsyncQuestionNavigation } : undefined}
          historyOnly={selectedNativeConversationPresentation === 'history'}
          task={nativeSessionTask}
          owner={nativeSessionOwner}
          projectPath={snapshot.projects.find((project) => project.id === selectedNativeConversation.projectId)?.localPath}
          terminalClient={sessionTerminalClient}
          choices={nativeSessionChoices}
          initialCachedState={nativeConversationHotCacheRef.current.get(selectedNativeConversation.id)?.state}
          initialOptimisticState={selectedTaskModelPushOptimisticState ?? (nativeConversationStartState?.conversationId === selectedNativeConversation.id ? nativeConversationStartState : undefined)}
          initialCapabilities={selectedTaskModelPushOperation?.capabilities}
          stableConversationId={selectedTaskModelPushOperation?.navigationId}
          creationStatus={
            selectedTaskModelPushOperation
              ? selectedTaskModelPushOperation.retryProgress
                ? {
                    state: 'retrying',
                    message: appShellSettings.appLanguage === 'zh-CN' ? '正在重试' : 'Retrying',
                    retryAttempt: selectedTaskModelPushOperation.retryProgress.retryAttempt,
                    maxRetries: selectedTaskModelPushOperation.retryProgress.maxRetries,
                  }
                : {
                    state: 'creating',
                    message: appShellSettings.appLanguage === 'zh-CN' ? '正在连接' : 'Connecting',
                  }
              : undefined
          }
          readOnlyGate={taskReadOnlyGate}
          suppressComposer={selectedNativeConversation.readOnly}
          embeddedInTask={embeddedInTask}
          taskManagementStatusChangeBusy={updatingTaskBusy}
          onChooseAttachments={props.onChooseConversationResources ? stableChooseNativeConversationAttachments : undefined}
          onStateChange={recordNativeConversationRuntimeState}
          onStartConversation={stableStartNativeConversation}
          onStartProjectConversation={stableStartProjectConversation}
          onLoadSkills={props.nativeConversationClient.loadSkills}
          onLoadDigitalEmployees={props.commandClient?.loadProjectDigitalEmployees}
          onOpenAiSettings={openSessionAiSettings}
          onOpenComputerSettings={stableOpenComputerSettings}
          onOpenTaskDetail={onOpenTaskDetail}
          onTaskManagementStatusChange={stableUpdateTaskManagementStatus}
          gitContext={sessionGitContext}
          onOpenTaskGitDelivery={stableOpenTaskGitDelivery}
          onLatestContentVisibilityChange={setLatestConversationContentVisible}
        />
      );
      return targetWorkspace;
    }
    return (
      <SessionWorkspace
        inputSuggestionSettings={appShellSettings.inputSuggestions}
        onGenerateInputSuggestion={props.nativeConversationClient?.generateInputSuggestion}
        newConversationDrafts={newConversationDrafts}
        key={selectedNativeConversation ? `${selectedNativeConversation.projectId}:${selectedNativeConversation.navigationId ?? selectedNativeConversation.id}` : `new-conversation-${newConversationFocusRequest}`}
        language={appShellSettings.appLanguage}
        taskBranchPrefix={appShellSettings.taskBranchPrefix}
        state={null}
        conversation={selectedNativeConversation}
        historyOnly={Boolean(selectedNativeConversation && selectedNativeConversationPresentation === 'history')}
        task={nativeSessionTask}
        owner={nativeSessionOwner}
        capabilities={props.nativeConversationClient && nativeSessionOwner ? readCachedCodexConversationCapabilities(props.nativeConversationClient, nativeSessionOwner.projectId) : null}
        projects={snapshot.projects}
        tasks={currentProjectTasks.map((task) => createSessionWorkspaceTask(task, appShellSettings, appShellSettings.appLanguage))}
        choices={nativeSessionChoices}
        suppressComposer={Boolean(taskReadOnlyGate)}
        taskManagementStatusChangeBusy={updatingTaskBusy}
        readOnlyGate={taskReadOnlyGate}
        autoFocusNewConversation={conversationDraftOpen}
        legacyMessages={nativeLegacyMessages}
        choicesKnown={selectedNativeConversation && selectedNativeConversation.transportKind !== 'codex_native' ? true : props.nativeConversationClient ? (nativeSessionChoiceTaskState?.choicesKnown ?? false) : true}
        loadState={
          selectedNativeConversation && selectedNativeConversation.transportKind !== 'codex_native'
            ? nativeLegacyMessageLoadState
            : props.nativeConversationClient
              ? nativeSessionChoiceTaskState?.status === 'ready' || nativeSessionChoiceTaskState?.offline
                ? 'empty'
                : (nativeSessionChoiceTaskState?.status ?? 'loading')
              : 'empty'
        }
        loadError={selectedNativeConversation && selectedNativeConversation.transportKind !== 'codex_native' ? nativeLegacyMessageError : nativeSessionChoiceTaskState?.error}
        onLatestContentVisibilityChange={setLatestConversationContentVisible}
        actions={{
          onNewConversation: () => domainActions.prepareNewConversationDraft(),
          onStartConversation: startNativeConversation,
          onStartProjectConversation: startProjectConversation,
          onOpenTaskDetail,
          onTaskManagementStatusChange: (taskId, status) => updateTaskManagementStatus(taskId, status),
          onLoadCapabilities: props.nativeConversationClient?.loadCodexConversationCapabilities ? loadNewConversationCapabilities : undefined,
          onLoadSkills: props.nativeConversationClient?.loadSkills,
          onLoadDigitalEmployees: props.commandClient?.loadProjectDigitalEmployees,
          onOpenAiSettings: openSessionAiSettings,
          onOpenComputerSettings: () => {
            setSettingsCategory('browser');
            handleMainNavigate('settings');
          },
          onSelectNewConversationProject: selectNewConversationProject,
          newConversationProjectGitClient: props.nativeConversationClient,
          onExecuteNewConversationProjectGit: props.nativeConversationClient ? executeNewConversationProjectGit : undefined,
          onChooseStartAttachments: props.onChooseConversationResources ? chooseNativeConversationAttachments : undefined,
          onSelectTask: (task) => {
            const selectedTask = snapshot.tasks.find((candidate) => candidate.id === task.id);
            if (selectedTask) setTaskDetail(selectedTask);
          },
        }}
      />
    );
  }

  function closeTaskDetail(): void {
    setTaskDetailPaneTaskId(undefined);
    setTaskDetailPresentation('side_peek');
  }

  function renderTaskDetailPaneContent(): ReactNode {
    if (!taskDetailPaneTask) return null;
    /** 状态标识来自当前任务配置，工作和会话入口共用终态限制。 */
    const taskStatus = resolveTaskManagementStatus(taskDetailPaneTask);
    return (
      <TaskDetailPaneContent
        key={taskDetailPaneTask.id}
        zentaoClient={props.commandClient}
        deliverableClient={props.commandClient}
        subscribeTaskWork={props.onSubscribeRealtimeEvents}
        onZentaoTaskUpdated={mergeTaskRecord}
        language={appShellSettings.appLanguage}
        task={taskDetailPaneTask}
        projects={snapshot.projects}
        onCopyTask={openTaskCopyModal}
        allTasks={currentProjectTasks}
        events={taskEvents.filter((event) => event.taskId === taskDetailPaneTask.id)}
        copy={taskWorkspaceCopy}
        statusLabels={activeTaskManagementStatusLabels}
        statusDefinitions={activeTaskManagementStatusConfig.statuses}
        priorityOptions={taskWorkspaceCopy.taskCreatePriorityOptions}
        busy={updatingTaskBusy}
        pushState={state.taskModelPushTaskId === taskDetailPaneTask.id && (state.taskModelPushEntry === 'checking' || state.taskModelPushEntry === 'error') ? state.taskModelPushEntry : undefined}
        terminalReadOnly={
          Boolean(state.optimisticTerminalTaskStatuses[taskDetailPaneTask.id]) || taskStatus === activeTaskManagementStatusConfig.roles.completedStatusId || taskStatus === activeTaskManagementStatusConfig.roles.cancelledStatusId
        }
        onPushNewConversation={(taskId) => void domainActions.openTaskModelPush(taskId)}
        conversations={state.nativeConversationChoicesByTask[taskDetailPaneTask.id]?.choices ?? []}
        conversationsLoading={state.nativeConversationChoiceTaskStates[taskDetailPaneTask.id]?.status === 'loading'}
        conversationsError={state.nativeConversationChoiceTaskStates[taskDetailPaneTask.id]?.error}
        onOpenConversation={domainActions.openTaskConversation}
        onReloadConversations={(taskId) => void domainActions.refreshNativeConversationChoices(taskId).catch((error: unknown) => recordLocalError('task-conversation-refresh', error))}
        onOpenCodeDelivery={(taskId) => openTaskGitDelivery(taskId)}
        onUpdateTaskContent={updateTaskContent}
        onUpdateRelationships={updateTaskRelationships}
        onCreateChild={(taskId) => openTaskCreateModal(taskId)}
        onOpenRelatedTask={(taskId) => void domainActions.openTaskDetailPane(taskId, state.taskDetailPresentation)}
        onDeleteTask={(taskId) => setTaskDeleteDialogTaskId(taskId)}
        onManagementStatusChange={(taskId, status, expectedUpdatedAt) => updateTaskManagementStatus(taskId, status, { expectedUpdatedAt })}
        onAuthorizeFiles={props.onAuthorizeTaskFiles}
        onChooseAttachments={props.onChooseTaskAttachments}
        onMaterializeResources={props.onMaterializeTaskResources}
        onReadClipboardResources={props.onReadTaskClipboardResources}
        onLoadAttachmentPreview={props.onLoadTaskAttachmentPreview}
        onOpenAttachment={props.onOpenTaskAttachment}
      />
    );
  }
  return {
    digitalTeamEntrySelection,
    digitalTeamTask,
    returnFromDigitalTeam: () => {
      if (!digitalTeamTask) return;
      setActiveNavTarget('projects');
      setTaskDetail(digitalTeamTask);
      setDigitalTeamTask(undefined);
      setDigitalTeamEntrySelection(undefined);
    },
    activateCodexConfig,
    archiveRuntimeSession,
    beginSaveTaskTableLayoutAndLeave,
    cancelSourceWorkspaceLeave,
    cancelTaskTableLayoutLeave,
    checkReleaseUpdate,
    checkRuntimeAdapter,
    clearExternalApiKey,
    clearNetworkCache,
    clearTaskSelection,
    clearTelegramBotToken,
    closeTaskDetail,
    confirmAndStartGenericRuntime,
    confirmGitOperation,
    copyRuntimeLogs,
    createGenericRuntimeConfirmation,
    createGitConfirmation,
    createTaskFromRuntimeSession,
    createTaskFromTemplate,
    deleteRuntimeSession,
    deleteTaskWithRelationshipStrategy,
    discardSourceWorkspaceAndLeave,
    discardTaskTableLayoutAndLeave,
    executeConfirmedGitOperation,
    exportGitPatch,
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
    openProjectCommands,
    toggleProjectGit,
    closeProjectGit,
    projectDrawerVisualProps,
    projectSidebarMaximumWidth,
    projectSidebarShellStyle,
    projectSidebarWidth,
    refreshCodexConfigImport,
    refreshRuntimeSessions,
    rejectGenericRuntimeConfirmation,
    rejectGitOperation,
    renderNativeConversationWorkspace,
    renderTaskDetailPaneContent,
    repositoryPickerLabel,
    requestWorkspaceLeave,
    resetProjectSidebarWidth,
    resetSecurity,
    resizeRuntimeSession,
    restoreRuntimeSession,
    runBulkTaskDelete,
    runBulkTaskStatusChange,
    saveAppShellSettings,
    saveExternalApiKey,
    saveSourceWorkspaceAndLeave,
    saveTaskPageViewMode,
    saveTaskStatusFilter,
    saveTaskTableLayout,
    saveTelegramBotToken,
    saveTelegramNotificationSettings,
    saveTelegramSecuritySettings,
    sendRuntimeInput,
    setGitHunkDecision,
    setRuntimeSessionFavorite,
    startRuntimeSession,
    stopRuntimeSession,
    testTelegramConnection,
    toggleAllVisibleTaskSelection,
    toggleCollapsedProject,
    togglePinnedProject,
    toggleTaskSelection,
    updateTaskBoardSettings,
    updateTaskManagementStatusConfigDraft,
    workspaceDrawerPortalStyle,
  };
}

export type WorkspaceOperations = ReturnType<typeof useWorkspaceOperations>;

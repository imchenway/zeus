import type { ConversationSearchTarget } from '../../session/ConversationNavigation.js';
import { transitionConversation } from '../../session/conversationTransition.js';
import { beginConversationNavigationTrace } from '../../performanceTraceContext.js';
import { markSideQuestionConversationArchived, restoreBrowserWorkspace, restoreSideQuestionWorkspace } from '../../session/useSessionContextWorkspace.js';
import { rememberBrowserSnapshot } from '../../session/BrowserWorkspace.js';
import { useBackgroundInputSuggestions } from '../../session/useBackgroundInputSuggestions.js';
import { isLocalNetworkOffline } from '../../session/conversationSystemMessages.js';
import { notifyProjectGitChanged } from '../../git/projectGitWorkbenchState.js';
import { forgetRemovedSourceWorktree } from '../../code/projectSourceTreeCache.js';
import { isZentaoDestinationComplete, type ZentaoTaskDestination } from '../../task/ZentaoSyncModal.js';
import { modelCatalogGeneration } from '../integrations/modelCatalogEvents.js';
import type { ProjectRecord } from '../../apiClient.js';
import { mergeTaskProjection } from '../tasks/taskQueryStore.js';
import {
  type ConversationHistoryItem,
  isLikelyLocalServerConnectionError,
  type ProjectGitAction,
  type ProjectGitActionResponse,
  type SaveProjectConfigRequest,
  type TaskBoardOpenMode,
  type TaskManagementStatus,
  type TaskPriority,
  type TaskRecord,
  type TaskStageRecord,
  type TaskType,
  type UpdateTaskRelationshipsRequest,
  type UpdateTaskRequest,
  type WorkspaceSnapshot,
  ZeusApiError,
  type ZeusRealtimeConnectionState,
  type ZeusRealtimeEvent,
} from '../../apiClient.js';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  describeUserFacingError,
  faultReportContext,
  isTaskPriority,
  type ProjectCodeWorkspacePreference,
  readCommandDeliveryDiagnostic,
  renderTaskPushLayoutText,
  temporaryWorkspaceId,
  type AsyncQuestionNotification,
  type ThirdPartyTaskExtract,
  type WorktreeCleanupConfirmation,
  userFacingErrorCause,
  userFacingNetworkIssue,
} from '@zeus/shared';
import { type ConversationTreeRuntimeState, conversationTreeRuntimeStateFromConversation } from '../../session/ProjectConversationTree.js';
import { focusTaskPushWindow } from '../../ui/windowDocument.js';
import {
  cacheCodexConversationCapabilities,
  loadLegacyConversationDetail,
  nativeConversationChoiceFromAcceptance,
  type NativeConversationStartFailure,
  type NativeConversationStartPreparation,
  preloadCodexConversationCapabilities,
  type ProjectSessionWorkspaceStartInput,
  readCachedCodexConversationCapabilities,
  refreshCodexConversationCapabilities,
  type SessionWorkspaceActions,
  type SessionWorkspaceStartInput,
  startNativeConversationWithDurableAcceptance,
  startProjectConversationWithDurableAcceptance,
} from '../../session/SessionWorkspace.js';
import type {
  CodexTaskPushCapabilities,
  NativeConversationAttachment,
  NativeConversationChoice,
  NativeConversationChoicesSnapshot,
  NativeProjectConversationChoicesSnapshot,
  NativeTurnSettingsSelection,
  StartTaskModelPushRequest,
} from '../../session/sessionTypes.js';
import { serviceTierWireOverride } from '../../session/serviceTierSelection.js';
import { resolveModelCapability } from '../../session/modelSelection.js';
import { type TaskEditResult } from '../../task/TaskDetailPaneContent.js';
import {
  buildTaskModelPushLayout,
  normalizeTaskModelPushCapabilities,
  readTaskModelPushPreferences,
  reconcileTaskPushRepositories,
  resolveTaskModelPushEntry,
  resolveTaskModelPushInitialForm,
  selectTaskModelPushModel,
  selectedTaskPushConversationHistory,
  selectedTaskPushParentContexts,
  selectedTaskPushRelatedContexts,
  type TaskModelPushForm,
  taskPushSupplementalLayoutAttachments,
  taskPushSupplementalRequestAttachments,
  writeTaskModelPushPreferences,
} from '../../task/TaskModelPushModal.js';
import {
  acceptTaskModelPushPendingState,
  attachTaskModelPushChoice,
  createTaskModelPushPendingState,
  editTaskModelPushDeferredMessage,
  enqueueTaskModelPushMessage,
  failTaskModelPushPendingState,
  identifyTaskModelPushPendingOperation,
  retryTaskModelPushPendingState,
  taskModelPushDeferredMessageRequest,
  taskModelPushHasRealChoice,
  type TaskModelPushPendingState,
  updateTaskModelPushAttachments,
  updateTaskModelPushDeferredMessages,
  updateTaskModelPushDraft,
  updateTaskModelPushRetryProgress,
} from '../../task/TaskModelPushPendingWorkspace.js';
import { parseTaskAttachments, type TaskResourceAuthorizationResult, type TaskResourcePayload } from '../../task/taskAttachments.js';
import { normalizeTaskTableEnumSortOrders, resolveTaskManagementStatus } from '../../task/taskWorkspaceModel.js';
import { modelSetupRequestedEvent, reportApplicationError } from '../../ui/ApplicationErrorDialog.js';
import { reportStorageReadOnlyFault } from '../../storageRecoveryError.js';
import { readSkillWorkflowDefault, workflowSkillSelectionRequest } from '../skills/skillWorkflowPreferences.js';
import { createSessionOperationId } from '../../sessionOperationIdentity.js';
import { errorToLocalUiMessage, normalizeProjectConfig, redactLocalUiErrorMessage, toProjectConfigForm } from './WorkspaceChrome.js';
import {
  appendRuntimeOutputEventsToConversation,
  beginNativeConversationChoiceTaskLoad,
  browserNativeConversationStartStorage,
  buildTaskCreateInitialForm,
  completeNativeConversationChoiceTaskLoad,
  defaultProjectNameFromLocalPath,
  executionHostSupportsConversationSource,
  failNativeConversationChoiceTaskLoad,
  formatConfiguredTaskManagementStatus,
  formatRuntimeAdapterDisplayName,
  getLanguageCopy,
  isDefinitiveNativeConversationStartRejection,
  isProjectConversationAttentionState,
  isRuntimeConversationOutputEvent,
  isTaskModelPushOriginCurrent,
  mergeAppShellSettingsSaveResponse,
  type NativeConversationAppClient,
  normalizeCodeWorkspaceByProject,
  normalizeProjectLocalPath,
  normalizeRendererAppShellSettings,
  normalizeTaskCreateDraft,
  resolveConversationNavigationId,
  resolveNativeConversationSelectionPresentation,
  resolveSelectedNativeConversationForProject,
  resolveTaskManagementStatusConfig,
  selectCreatedProjectTask,
  shouldRefreshConversationForRuntimeEvent,
  shouldRefreshNativeConversationListForRealtimeEvent,
  type TaskCreateAttachment,
  type TaskCreateAttachmentCandidate,
  type TaskCreateDraft,
  type TaskCreateTextField,
  type TaskModelPushNavigationTarget,
  type TrackedTaskModelPushState,
  upsertProjectConversationChoiceSnapshot,
  upsertTaskConversationChoiceSnapshot,
} from './workspaceSupport.js';
import type { WorkspaceQueryState } from './useWorkspaceQueryState.js';
import { useProjectRepositoryDiscovery } from './useProjectRepositoryDiscovery.js';
import { createConversationAttentionAcknowledgementCoordinator, recordConversationBackgroundSynchronizationError } from './conversationAttentionAcknowledgement.js';
import { codexCapabilitiesChangedEvent, codexRuntimeUpdateCheckedEvent, codexRuntimeUpdateProgressEvent, isCodexRuntimeUpdateStage } from '../codex/codexApiClient.js';

/** 旧偏好只保存裸模型名时，只有项目默认来源能解除同名歧义；其他情况一律要求用户重选。 */
function resolveTaskModelPushCapability(capabilities: CodexTaskPushCapabilities, requestedIdentity: string) {
  const selected = resolveModelCapability(capabilities.models, requestedIdentity);
  if (selected) return selected;
  const preferred = resolveModelCapability(capabilities.models, capabilities.preferredModel);
  return preferred && preferred.model === requestedIdentity.trim() ? preferred : null;
}

/** 按会话列表范围识别仅在协作详情中读取的内部会话。 */
function isInternalConversationChoice(conversation: NativeConversationChoice): boolean {
  return conversation.listingScope === 'subagent_internal' || conversation.listingScope === 'expert_internal';
}

export function useWorkspaceDomainActions(state: WorkspaceQueryState) {
  /** 详情与事件只回填当前打开的任务，关闭或切换后不恢复旧选中态。 */
  const taskDetailTargetRef = state.taskDetailPaneTaskIdRef;
  /** 同一任务的并行入口复用正在进行的正文读取。 */
  const taskDetailReadsRef = useRef(new Map<string, Promise<TaskRecord>>());
  /** 复制窗口先打开；读取源任务时禁止把未完整回填的草稿提交。 */
  const [taskCopyLoading, setTaskCopyLoading] = useState(false);
  const taskCopyRevisionRef = useRef(0);
  /** 创建后等真实任务详情完成渲染，再复用推送入口，避免旧快照与导航身份竞争。 */
  const taskCreatePushTaskIdRef = useRef<string | null>(null);
  /** 同一草稿保存期间只接纳一次提交意图。 */
  const taskCreateSubmittingRef = useRef(false);
  /** 后台发现与当前推送弹窗的仓库更新共用独立生命周期。 */
  const refreshTaskModelPushRepositories = useProjectRepositoryDiscovery(state);
  const {
    taskCreateTeamId,
    setTaskCreateTeamId,
    setDigitalTeamTask,
    setDigitalTeamEntrySelection,
    actionState,
    activeProjectId,
    activeProjectIdRef,
    activeTaskManagementStatusIds,
    appShellSettings,
    appShellSettingsRef,
    archivedConversationRefreshPromiseRef,
    loadArchivedConversations,
    codeWorkspacePreferenceTimerRef,
    conversationNotificationRef,
    creatingProjectBusy,
    gitDiff,
    loadTaskBoard,
    mergeTaskRecord,
    nativeConversationChoiceLoadCoordinator,
    nativeConversationChoicesByProjectRef,
    nativeConversationChoicesByTask,
    nativeConversationChoicesByTaskRef,
    nativeConversationChoices,
    nativeConversationRuntimeStates,
    observeConversationPreload,
    nativeConversationStartEnvelopeManager,
    nativeLegacyMessages,
    nativeProjectConversationChoiceLoadCoordinator,
    pendingRealtimeNativeConversationRefreshIdsRef,
    pendingRealtimeTaskRefreshIdsRef,
    projectConfigForm,
    projectConversationStartEnvelopeManager,
    projectCreateForm,
    projectCreateDialogOpen,
    projectCreateReturnFocusRef,
    projectCreationReady,
    projectDetail,
    projectDirectoryChoosing,
    projectEditForm,
    projectSharedWritablePaths,
    projectTaskModelPushManagementStatus,
    projectedTaskConversationChoices,
    props,
    reconcileNativeConversationProjectSnapshot,
    reconcileNativeConversationProjectionStates,
    reloadProjects,
    requestWorkspaceLeaveRef,
    repeatRealtimeNativeConversationRefreshIdsRef,
    restoringArchivedConversationId,
    runtimeAdapters,
    runtimeSettings,
    selectedNativeConversationIdRef,
    selectedTaskConversationRef,
    setActionState,
    setActiveNavTarget,
    setActiveProjectSection,
    setAppShellSettings,
    setArchivedProjects,
    setCodexUsageRevision,
    setConversationDraftOpen,
    setConversationDrawer,
    setFocusedArchivedConversation,
    setLocalError,
    setNativeConversationChoiceProjectStates,
    setNativeConversationChoiceTaskStates,
    setNativeConversationChoicesByProject,
    setNativeConversationChoicesByTask,
    setNativeConversationRuntimeStates,
    setNativeConversationStartState,
    setNativeConversationStatusSyncState,
    setNativeLegacyConversationDetails,
    setNativeLegacyMessageError,
    setNativeLegacyMessageLoadState,
    setNewConversationFocusRequest,
    setOptimisticTerminalTaskStatuses,
    setPendingTaskStatuses,
    setPendingProjectDeleteId,
    setProjectConfig,
    setProjectConfigForm,
    setProjectCreateDialogOpen,
    setProjectCreateError,
    setProjectCreateForm,
    setProjectDetail,
    setProjectDirectoryChoosing,
    setProjectEditForm,
    setProjectSharedWritablePaths,
    setProjectWorkspaceConfigError,
    setProjectWorkspaceConfigStatus,
    setRestoringArchivedConversationId,
    setSelectedNativeConversationId,
    setPendingConversationDestination,
    setSelectedNativeConversationPresentation,
    setSelectedTaskIds,
    setSnapshot,
    setStorageRecoveryFault,
    setSessionDrawerTarget,
    setTaskConversationReopenState,
    setTaskCreateError,
    setTaskCreateForm,
    setTaskCreateModalOpen,
    setTaskBoardSnapshots,
    setTaskDetail,
    setTaskDetailPaneTaskId,
    setTaskDetailPresentation,
    setTaskEvents,
    setTaskGitDeliveryRevision,
    setTaskGitMergeTaskId,
    setTaskGitReviewState,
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
    setTaskTagFilter,
    setTaskTerminalCleanupConfirmation,
    settingsWorkspaceCopy,
    snapshot,
    taskCreateForm,
    taskCreateReturnFocusRef,
    taskCreateTitleInputRef,
    taskCreationIdentityRef,
    taskDetail,
    taskDetailPaneTaskId,
    taskGitDeliveryChangedRef,
    taskGitDeliveryConversationRef,
    taskGitReviewState,
    taskLocalVersionTransitionsRef,
    taskModelPushCapabilities: loadedTaskModelPushCapabilities,
    taskModelPushCapabilityRequestRef,
    taskModelPushDeferredDispatchingTaskIdsRef,
    taskModelPushDispatchingTaskIdsRef,
    taskModelPushEnvelopeRef,
    taskModelPushForm,
    taskModelPushEntryRef,
    taskModelPushNavigationRef,
    taskModelPushPendingByTaskRef,
    taskModelPushRefreshingRepositoryId,
    taskModelPushRuntimeCapabilities,
    taskModelPushStatus,
    taskModelPushTaskId,
    taskMutationQueuesRef,
    taskTerminalCleanupConfirmation,
    taskWorkspaceCopy,
    uiCopy,
    updateTaskModelPushPendingByTask,
    visibleTasks,
    workspaceScrollRef,
  } = state;
  /** 每个客户端共用去重状态，失败确认等待实际快照校准成功。 */
  const attentionAcknowledgementCoordinator = useMemo(() => createConversationAttentionAcknowledgementCoordinator(), [props.nativeConversationClient]);
  /** 客户端替换或工作区卸载后，不再接纳旧后台确认回执。 */
  const attentionAcknowledgementCoordinatorRef = useRef<typeof attentionAcknowledgementCoordinator | null>(attentionAcknowledgementCoordinator);
  /** 只用于唤醒生命周期重读当前可见提醒，不缓存另一份提醒事实。 */
  const [nativeConversationAttentionRetryRevision, setNativeConversationAttentionRetryRevision] = useState(0);
  /** 在途期间切换或到达新提醒时，回调只读取当前两栏可见会话的最新版本。 */
  const visibleAttentionConversationsRef = useRef(state.latestContentVisibleConversations);
  visibleAttentionConversationsRef.current = state.latestContentVisibleConversations;
  useEffect(() => {
    attentionAcknowledgementCoordinatorRef.current = attentionAcknowledgementCoordinator;
    return () => {
      if (attentionAcknowledgementCoordinatorRef.current === attentionAcknowledgementCoordinator) attentionAcknowledgementCoordinatorRef.current = null;
    };
  }, [attentionAcknowledgementCoordinator]);
  /** 真正读取到最新状态后才恢复失败确认，不由失败回调立即循环提交。 */
  const resumeNativeConversationAttentionAcknowledgements = useCallback((): void => {
    if (attentionAcknowledgementCoordinatorRef.current !== attentionAcknowledgementCoordinator) return;
    if (attentionAcknowledgementCoordinator.reconciled()) setNativeConversationAttentionRetryRevision((current) => current + 1);
  }, [attentionAcknowledgementCoordinator]);
  /** 后台错误沿用既有说明与脱敏规则，不把原始错误或凭据写入控制台。 */
  function recordBackgroundSynchronizationError(action: string, error: unknown, context: Record<string, string | number> = {}): void {
    /** 后台自动操作不改变明确用户操作的失败状态。 */
    const explanation = describeUserFacingError(error, appShellSettingsRef.current.appLanguage === 'zh-CN' ? 'zh-CN' : 'en');
    recordConversationBackgroundSynchronizationError(action, redactLocalUiErrorMessage(explanation.details || explanation.message), error instanceof ZeusApiError ? error.error : undefined, context);
  }
  /** 自动读取遇到断连只保留诊断，业务或存储异常仍走原有明确错误出口。 */
  function recordRealtimeSynchronizationError(action: string, error: unknown): void {
    if (isLikelyLocalServerConnectionError(error)) {
      recordBackgroundSynchronizationError(action, error);
      return;
    }
    recordLocalError(action, error);
  }
  /** 模型目录晚于本地仓库就绪时，各提交入口使用与界面一致的真实模型来源。 */
  const taskModelPushCapabilities =
    loadedTaskModelPushCapabilities && loadedTaskModelPushCapabilities.models.length === 0 && taskModelPushRuntimeCapabilities?.projectId === loadedTaskModelPushCapabilities.projectId
      ? { ...loadedTaskModelPushCapabilities, models: taskModelPushRuntimeCapabilities.models, preferredModel: taskModelPushRuntimeCapabilities.preferredModel }
      : loadedTaskModelPushCapabilities;
  const persistCodeWorkspacePreference = useCallback(
    (projectId: string, preference: ProjectCodeWorkspacePreference) => {
      const normalizedPreference = normalizeCodeWorkspaceByProject({ [projectId]: preference })[projectId];
      if (!normalizedPreference) return;
      const current = appShellSettingsRef.current;
      if (JSON.stringify(current.codeWorkspaceByProject?.[projectId]) === JSON.stringify(normalizedPreference)) return;
      const next = normalizeRendererAppShellSettings({
        ...current,
        codeWorkspaceByProject: { ...(current.codeWorkspaceByProject ?? {}), [projectId]: normalizedPreference },
      });
      appShellSettingsRef.current = next;
      setAppShellSettings(next);
      if (codeWorkspacePreferenceTimerRef.current !== null) window.clearTimeout(codeWorkspacePreferenceTimerRef.current);
      codeWorkspacePreferenceTimerRef.current = window.setTimeout(() => {
        codeWorkspacePreferenceTimerRef.current = null;
        if (!props.onSaveAppShellSettings) return;
        // 仅提交源码工作区偏好，避免防抖期内用旧快照覆盖任务状态等其他设置。
        void props
          .onSaveAppShellSettings({ codeWorkspaceByProject: next.codeWorkspaceByProject })
          .then((savedSettings) => {
            setAppShellSettings((currentSettings) => mergeAppShellSettingsSaveResponse({ currentSettings, savedSettings }));
          })
          .catch((error) => recordLocalError('renderer-action', error));
      }, 400);
    },
    [props.onSaveAppShellSettings],
  );
  const acknowledgeNativeConversationAttention = useCallback(
    (projectId: string, conversationId: string, expectedRevision: number): void => {
      const client = props.nativeConversationClient;
      if (!client) return;
      /** 固定此次已看见的版本，同一会话不得同时提交多个确认。 */
      const attempt = attentionAcknowledgementCoordinator.begin(projectId, conversationId, expectedRevision);
      if (!attempt) return;
      /** 只有暂时断连或服务不可用才在下一次成功校准后自动重试。 */
      let outcome: 'succeeded' | 'failed' | 'rejected' = 'succeeded';
      void client
        .acknowledgeNativeConversationAttention(projectId, conversationId, expectedRevision)
        .then(({ conversation }) => {
          if (attentionAcknowledgementCoordinatorRef.current !== attentionAcknowledgementCoordinator) return;
          if (conversation.projectId !== projectId || conversation.id !== conversationId) throw new Error('会话提醒确认返回了不匹配的会话身份。');
          /** 确认回执只修改提醒字段，避免迟到回执倒退运行状态或清除较新提醒。 */
          const mergeAttention = (current: NativeConversationChoice): NativeConversationChoice =>
            current.attentionRevision > conversation.attentionRevision
              ? current
              : {
                  ...current,
                  hasUnreadAttention: conversation.hasUnreadAttention,
                  attentionKind: conversation.attentionKind,
                  attentionRevision: conversation.attentionRevision,
                  attentionTurnId: conversation.attentionTurnId,
                  attentionUpdatedAt: conversation.attentionUpdatedAt,
                };
          if (conversation.taskId) {
            setNativeConversationChoicesByTask((current) => {
              /** 已从缓存移除的会话不因后台回执重新出现。 */
              const prior = current[conversation.taskId!];
              /** 保留当前选择与运行元数据，只更新仍在列表中的提醒。 */
              const choice = prior?.choices.find((candidate) => candidate.id === conversationId);
              if (!choice) return current;
              return { ...current, [conversation.taskId!]: upsertTaskConversationChoiceSnapshot(conversation.taskId!, prior, mergeAttention(choice)) };
            });
          } else {
            setNativeConversationChoicesByProject((current) => {
              /** 项目列表也使用当前缓存，拒绝迟到的旧提醒覆盖。 */
              const prior = current[projectId];
              /** 会话已移除时，不由后台确认重新插入。 */
              const choice = prior?.choices.find((candidate) => candidate.id === conversationId);
              if (!choice) return current;
              return { ...current, [projectId]: upsertProjectConversationChoiceSnapshot(prior, mergeAttention(choice)) };
            });
          }
        })
        .catch((error: unknown) => {
          outcome = isLikelyLocalServerConnectionError(error) || (error instanceof ZeusApiError && (error.status >= 500 || error.status === 408 || error.status === 429)) ? 'failed' : 'rejected';
          if (attentionAcknowledgementCoordinatorRef.current !== attentionAcknowledgementCoordinator) return;
          recordBackgroundSynchronizationError('conversation-attention-acknowledgement', error, {
            projectId,
            conversationId,
            expectedRevision,
          });
        })
        .finally(() => {
          /** 失败也释放在途请求；较早成功校准或新提醒可唤醒当前版本一次。 */
          const retryAfterReconciliation = attentionAcknowledgementCoordinator.settle(attempt, outcome);
          if (attentionAcknowledgementCoordinatorRef.current !== attentionAcknowledgementCoordinator) return;
          /** 新版本仍须由前台可见条件决定是否确认。 */
          const current = visibleAttentionConversationsRef.current.find((conversation) => conversation.projectId === projectId && conversation.id === conversationId);
          if (retryAfterReconciliation || (current && current.attentionRevision > expectedRevision)) {
            setNativeConversationAttentionRetryRevision((revision) => revision + 1);
          }
        });
    },
    [attentionAcknowledgementCoordinator, props.nativeConversationClient],
  );

  /** 后台建议复用工作台全局事件，无需等待对应会话显示。 */
  const observeInputSuggestion = useBackgroundInputSuggestions({ client: props.nativeConversationClient, settings: appShellSettings.inputSuggestions });

  useEffect(() => {
    const subscribeRealtimeEvents = props.onSubscribeRealtimeEvents;
    if (!subscribeRealtimeEvents) return;
    let pendingRuntimeConversationEvents: ZeusRealtimeEvent[] = [];
    let runtimeConversationFlushTimer: number | undefined;
    const flushRuntimeConversationEvents = (): void => {
      if (runtimeConversationFlushTimer) window.clearTimeout(runtimeConversationFlushTimer);
      runtimeConversationFlushTimer = undefined;
      if (pendingRuntimeConversationEvents.length === 0) return;
      const events = pendingRuntimeConversationEvents;
      pendingRuntimeConversationEvents = [];
      const sessionIds = new Set(events.map((event) => event.payload.sessionId).filter((sessionId): sessionId is string => typeof sessionId === 'string'));
      const appendEvents = (conversation: ConversationHistoryItem): ConversationHistoryItem =>
        conversation.sessionId && sessionIds.has(conversation.sessionId) ? appendRuntimeOutputEventsToConversation(conversation, events, appShellSettings.appLanguage) : conversation;
      setNativeLegacyConversationDetails((current) => Object.fromEntries(Object.entries(current).map(([id, conversation]) => [id, appendEvents(conversation)])));
    };
    const queueRuntimeConversationEvent = (event: ZeusRealtimeEvent): void => {
      pendingRuntimeConversationEvents.push(event);
      if (pendingRuntimeConversationEvents.length >= 100) {
        flushRuntimeConversationEvents();
        return;
      }
      runtimeConversationFlushTimer ??= window.setTimeout(flushRuntimeConversationEvents, 100);
    };
    const refreshNativeConversationList = (projectId: string, conversationId: string): void => {
      const client = props.nativeConversationClient;
      if (!client) return;
      if (pendingRealtimeNativeConversationRefreshIdsRef.current.has(conversationId)) {
        repeatRealtimeNativeConversationRefreshIdsRef.current.add(conversationId);
        return;
      }
      pendingRealtimeNativeConversationRefreshIdsRef.current.add(conversationId);
      void client
        .loadNativeConversationChoice(projectId, conversationId)
        .then((metadata) => {
          if (metadata.id !== conversationId || metadata.projectId !== projectId || isInternalConversationChoice(metadata)) return;
          if (metadata.taskId) {
            const taskId = metadata.taskId;
            // 使更早发出的批量快照失效，避免旧状态覆盖实时轻量投影。
            nativeConversationChoiceLoadCoordinator.begin(taskId);
            setNativeConversationChoicesByTask((current) => {
              const next = { ...current, [taskId]: upsertTaskConversationChoiceSnapshot(taskId, current[taskId], metadata) };
              nativeConversationChoicesByTaskRef.current = next;
              return next;
            });
            setNativeConversationChoiceTaskStates((current) => ({ ...current, [taskId]: completeNativeConversationChoiceTaskLoad(current[taskId]) }));
          } else {
            nativeProjectConversationChoiceLoadCoordinator.begin(projectId);
            setNativeConversationChoicesByProject((current) => {
              const next = { ...current, [projectId]: upsertProjectConversationChoiceSnapshot(current[projectId], metadata) };
              nativeConversationChoicesByProjectRef.current = next;
              return next;
            });
            setNativeConversationChoiceProjectStates((current) => ({ ...current, [projectId]: completeNativeConversationChoiceTaskLoad(current[projectId]) }));
          }
          // 轻量元数据是全部列表投影的权威收口；当前打开会话也必须覆盖旧缓存，避免控制器与任务表长期分裂。
          reconcileNativeConversationProjectionStates([metadata]);
        })
        .catch((error: unknown) => recordRealtimeSynchronizationError('conversation-list-realtime-refresh', error))
        .finally(() => {
          pendingRealtimeNativeConversationRefreshIdsRef.current.delete(conversationId);
          if (!repeatRealtimeNativeConversationRefreshIdsRef.current.delete(conversationId)) return;
          refreshNativeConversationList(projectId, conversationId);
        });
    };
    let connectionState: ZeusRealtimeConnectionState = 'connecting';
    let statusSyncGeneration = 0;
    let statusSyncAttempt = 0;
    let statusSyncRetryTimer: number | undefined;
    let statusSnapshotTimer: number | undefined;
    let statusSnapshotRunning = false;
    const clearStatusSyncRetry = (): void => {
      if (statusSyncRetryTimer !== undefined) window.clearTimeout(statusSyncRetryTimer);
      statusSyncRetryTimer = undefined;
    };
    const clearStatusSnapshotTimer = (): void => {
      if (statusSnapshotTimer !== undefined) window.clearInterval(statusSnapshotTimer);
      statusSnapshotTimer = undefined;
    };
    const quietlyReconcileActiveProjectConversationStatus = (): void => {
      if (connectionState !== 'connected' || statusSnapshotRunning) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const projectId = activeProjectIdRef.current;
      if (!projectId) return;
      /** 断线或订阅替换后的迟到读取，不放行新的后台确认。 */
      const generation = statusSyncGeneration;
      statusSnapshotRunning = true;
      void reconcileNativeConversationProjectSnapshot(projectId)
        .then(() => {
          if (connectionState === 'connected' && generation === statusSyncGeneration) resumeNativeConversationAttentionAcknowledgements();
        })
        .catch((error: unknown) => recordRealtimeSynchronizationError('conversation-status-periodic-reconciliation', error))
        .finally(() => {
          statusSnapshotRunning = false;
        });
    };
    const synchronizeActiveProjectConversationStatus = (): void => {
      clearStatusSyncRetry();
      if (connectionState !== 'connected') return;
      const projectId = activeProjectIdRef.current;
      if (!projectId) {
        setNativeConversationStatusSyncState('connected');
        return;
      }
      const generation = ++statusSyncGeneration;
      if (statusSyncAttempt === 0) setNativeConversationStatusSyncState('syncing');
      void reconcileNativeConversationProjectSnapshot(projectId).then(
        () => {
          if (connectionState !== 'connected' || generation !== statusSyncGeneration) return;
          statusSyncAttempt = 0;
          setNativeConversationStatusSyncState('connected');
          resumeNativeConversationAttentionAcknowledgements();
        },
        (error: unknown) => {
          if (connectionState !== 'connected' || generation !== statusSyncGeneration) return;
          recordBackgroundSynchronizationError('conversation-status-reconnect-reconciliation', error);
          setNativeConversationStatusSyncState('stale');
          const delay = Math.min(1_000 * 2 ** Math.min(statusSyncAttempt, 3), 8_000);
          statusSyncAttempt += 1;
          statusSyncRetryTimer = window.setTimeout(synchronizeActiveProjectConversationStatus, delay);
        },
      );
    };
    let appShellSettingsRefreshGeneration = 0;
    /** 跨窗口设置变更及断线重连后补读最新全局设置，未变化时保持引用避免多余渲染。 */
    const refreshAppShellSettings = (): void => {
      if (!props.onLoadAppShellSettings) return;
      const generation = ++appShellSettingsRefreshGeneration;
      void props
        .onLoadAppShellSettings()
        .then((loaded) => {
          if (generation !== appShellSettingsRefreshGeneration) return;
          const normalized = normalizeRendererAppShellSettings(loaded);
          setAppShellSettings((current) => {
            const next = codeWorkspacePreferenceTimerRef.current !== null ? { ...normalized, codeWorkspaceByProject: current.codeWorkspaceByProject } : normalized;
            return JSON.stringify(current) === JSON.stringify(next) ? current : next;
          });
        })
        .catch((error: unknown) => recordRealtimeSynchronizationError('app-shell-settings-realtime-refresh', error));
    };
    const unsubscribe = subscribeRealtimeEvents(
      (event) => {
        if (event.type === 'settings.app_shell.updated') {
          refreshAppShellSettings();
          return;
        }
        if (event.type === 'git.worktree.removed' && typeof event.payload.worktreePath === 'string') {
          forgetRemovedSourceWorktree(event.payload.worktreePath);
          return;
        }
        observeInputSuggestion(event);
        observeConversationPreload(event);
        // 原生用户发送及旧运行时首条消息刷新完整统计；普通会话状态变化不进入此路径。
        if (props.nativeConversationClient && (event.type === 'conversation.submission.accepted' || event.type === 'runtime.session.created')) {
          void reloadProjects().catch((error: unknown) => recordRealtimeSynchronizationError('project-activity-refresh', error));
        }
        if (event.type === 'codex.models.changed' || event.type === 'antigravity.models.changed' || event.type === 'grok.models.changed') {
          // 当前连接发布新目录后，所有模型选择器共用一次能力变更通知。
          if (event.type !== 'codex.models.changed' || event.payload.succeeded === true) window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
          return;
        }
        if (event.type === 'codex.update.checked') {
          window.dispatchEvent(new CustomEvent(codexRuntimeUpdateCheckedEvent, { detail: event.payload }));
          return;
        }
        if (event.type === 'codex.update.progress') {
          /** 更新进度已经由本机 Core 校验，窗口事件只负责送达当前设置页。 */
          /** 当前阶段必须属于设置页支持的稳定集合。 */
          const stage = event.payload.stage;
          /** 当前比例必须是 Core 上报的有限值。 */
          const progress = event.payload.progress;
          if (isCodexRuntimeUpdateStage(stage) && (progress === null || (typeof progress === 'number' && Number.isFinite(progress) && progress >= 0 && progress <= 1))) {
            window.dispatchEvent(new CustomEvent(codexRuntimeUpdateProgressEvent, { detail: { stage, progress } }));
          }
          return;
        }
        if (event.type === 'codex.rpc.retrying') {
          const operationIdentity = typeof event.payload.operationIdentity === 'string' ? event.payload.operationIdentity : null;
          const method = typeof event.payload.method === 'string' ? event.payload.method : null;
          const retryAttempt = typeof event.payload.retryAttempt === 'number' && Number.isInteger(event.payload.retryAttempt) ? event.payload.retryAttempt : null;
          const maxRetries = typeof event.payload.maxRetries === 'number' && Number.isInteger(event.payload.maxRetries) ? event.payload.maxRetries : null;
          if (operationIdentity && method && retryAttempt !== null && maxRetries !== null && retryAttempt >= 1 && retryAttempt <= maxRetries) {
            updateTaskModelPushPendingByTask((current) => {
              let changed = false;
              const next = Object.fromEntries(
                Object.entries(current).map(([taskId, pending]) => {
                  if (pending.operationIdentity !== operationIdentity || pending.status !== 'submitting') return [taskId, pending];
                  changed = true;
                  return [taskId, { ...updateTaskModelPushRetryProgress(pending, { method, retryAttempt, maxRetries }), origin: pending.origin }];
                }),
              );
              return changed ? next : current;
            });
          }
          return;
        }
        if (event.type === 'storage.write_fault') {
          const fault = reportStorageReadOnlyFault(appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en', event.payload.readsAvailable === true);
          setStorageRecoveryFault((current) => (current?.phase === 'running' ? { ...fault, phase: 'running' } : fault));
          return;
        }
        // 带会话身份的用量更新包括非 Codex 记账失败及补写。
        if (event.type === 'codex.usage.changed' || (event.type === 'usage.changed' && typeof event.payload.conversationId === 'string')) setCodexUsageRevision((current) => current + 1);
        if (typeof event.payload.projectId === 'string' && isProjectConversationAttentionState(event.payload.conversationAttentionState)) {
          const projectId = event.payload.projectId;
          const attentionState = event.payload.conversationAttentionState;
          setSnapshot((current) =>
            current.conversationAttentionByProject[projectId] === attentionState
              ? current
              : {
                  ...current,
                  conversationAttentionByProject: {
                    ...current.conversationAttentionByProject,
                    [projectId]: attentionState,
                  },
                },
          );
        }
        if (typeof event.payload.projectId === 'string' && typeof event.payload.conversationUnreadCount === 'number') {
          const projectId = event.payload.projectId;
          const unreadCount = Math.max(0, Math.floor(event.payload.conversationUnreadCount));
          setSnapshot((current) =>
            current.conversationUnreadCountByProject?.[projectId] === unreadCount
              ? current
              : {
                  ...current,
                  conversationUnreadCountByProject: {
                    ...(current.conversationUnreadCountByProject ?? {}),
                    [projectId]: unreadCount,
                  },
                },
          );
        }
        if (typeof event.payload.projectId === 'string' && typeof event.payload.operationOwnerConversationId === 'string') {
          refreshNativeConversationList(event.payload.projectId, event.payload.operationOwnerConversationId);
        } else if (shouldRefreshNativeConversationListForRealtimeEvent(event)) {
          refreshNativeConversationList(event.payload.projectId as string, event.payload.conversationId as string);
        }
        if (event.type === 'conversation.thread.archived' && typeof event.payload.conversationId === 'string') {
          const conversationId = event.payload.conversationId;
          const taskId = typeof event.payload.taskId === 'string' ? event.payload.taskId : null;
          const projectId = typeof event.payload.projectId === 'string' ? event.payload.projectId : null;
          removeConfirmedArchivedConversation(conversationId, projectId, taskId);
          void refreshArchivedConversations();
        }
        if (event.type === 'conversation.thread.unarchived') {
          const taskId = typeof event.payload.taskId === 'string' ? event.payload.taskId : null;
          const projectId = typeof event.payload.projectId === 'string' ? event.payload.projectId : null;
          if (taskId) void refreshNativeConversationChoices(taskId);
          else if (projectId) void refreshNativeProjectConversationChoices(projectId);
          void refreshArchivedConversations();
        }
        if (event.type === 'project.git_delivery.changed' && typeof event.payload.projectId === 'string') {
          // 交付进度只更新运行投影，不能把等待和提交说明生成当作 Git 变化。
          if (typeof event.payload.taskId === 'string') taskGitDeliveryChangedRef.current(event.payload.taskId);
          else setTaskGitDeliveryRevision((current) => current + 1);
        } else if (event.type === 'task.git_delivery.changed' && typeof event.payload.taskId === 'string') {
          taskGitDeliveryChangedRef.current(event.payload.taskId);
        } else if (event.type === 'project.git.changed' && typeof event.payload.projectId === 'string') {
          // 已执行的仓库操作才使文件列表和详情快照失效。
          notifyProjectGitChanged(event.payload.projectId);
        }
        if (event.type === 'task.board.updated' && typeof event.payload.projectId === 'string') {
          // 全局显示修改使所有缓存失效，当前看板沿用既有加载流程刷新。
          if (event.payload.scope === 'global') setTaskBoardSnapshots({});
          else void loadTaskBoard(event.payload.projectId);
        }
        if (event.type === 'task.updated' && typeof event.payload.taskId === 'string' && props.onLoadTask) {
          const taskId = event.payload.taskId;
          if (typeof event.payload.managementStatus === 'string') {
            const incomingManagementStatus = event.payload.managementStatus;
            const updatedAt = typeof event.payload.updatedAt === 'string' ? event.payload.updatedAt : undefined;
            // 任务事件已经是服务端确认事实，先收口终态成员资格，再用完整任务读取补齐其余字段。
            setSnapshot((current) => ({
              ...current,
              tasks: current.tasks.map((task) => (task.id === taskId ? { ...task, managementStatus: incomingManagementStatus, ...(updatedAt ? { updatedAt } : {}) } : task)),
            }));
            setTaskDetail((current) => (current?.id === taskId ? { ...current, managementStatus: incomingManagementStatus, ...(updatedAt ? { updatedAt } : {}) } : current));
            void refreshNativeConversationChoices(taskId).catch((error: unknown) => recordRealtimeSynchronizationError('task-conversation-realtime-refresh', error));
          }
          if (!pendingRealtimeTaskRefreshIdsRef.current.has(taskId)) {
            pendingRealtimeTaskRefreshIdsRef.current.add(taskId);
            void props
              .onLoadTask(taskId)
              .then(mergeTaskRecord)
              .catch((error: unknown) => recordRealtimeSynchronizationError('task-realtime-refresh', error))
              .finally(() => {
                pendingRealtimeTaskRefreshIdsRef.current.delete(taskId);
              });
          }
        }
        const conversation = selectedTaskConversationRef.current;
        if (isRuntimeConversationOutputEvent(event, conversation)) {
          queueRuntimeConversationEvent(event);
          return;
        }
        if (!shouldRefreshConversationForRuntimeEvent(event, conversation)) return;
        if (!conversation) return;
        flushRuntimeConversationEvents();
      },
      (state) => {
        connectionState = state;
        statusSyncGeneration += 1;
        clearStatusSyncRetry();
        if (state === 'connected') {
          // 补读断线期间可能错过的全局设置（如其他窗口新增的自定义任务状态）。
          refreshAppShellSettings();
          // 补读断线期间的完整项目统计；仅尚未记录的本小时首次活跃允许重排。
          if (props.nativeConversationClient) void reloadProjects().catch((error: unknown) => recordRealtimeSynchronizationError('project-activity-reconciliation', error));
          // 断线期间可能错过目录事件，连接恢复后补读当前快照。
          window.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
          statusSyncAttempt = 0;
          synchronizeActiveProjectConversationStatus();
          clearStatusSnapshotTimer();
          // 实时终态事件偶发缺失时，后台完整快照负责自动收敛，用户无需点击会话触发修正。
          statusSnapshotTimer = window.setInterval(quietlyReconcileActiveProjectConversationStatus, 10_000);
          return;
        }
        clearStatusSnapshotTimer();
        setNativeConversationStatusSyncState(state);
      },
    );
    const handleVisibilityChange = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') quietlyReconcileActiveProjectConversationStatus();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (runtimeConversationFlushTimer) window.clearTimeout(runtimeConversationFlushTimer);
      clearStatusSyncRetry();
      clearStatusSnapshotTimer();
      statusSyncGeneration += 1;
      appShellSettingsRefreshGeneration += 1;
      pendingRuntimeConversationEvents = [];
      if (unsubscribe) unsubscribe();
    };
  }, [
    codeWorkspacePreferenceTimerRef,
    loadTaskBoard,
    setAppShellSettings,
    setTaskBoardSnapshots,
    mergeTaskRecord,
    nativeConversationChoiceLoadCoordinator,
    nativeProjectConversationChoiceLoadCoordinator,
    props.nativeConversationClient,
    props.onLoadAppShellSettings,
    props.onLoadTask,
    props.onSubscribeRealtimeEvents,
    observeInputSuggestion,
    observeConversationPreload,
    reconcileNativeConversationProjectSnapshot,
    reconcileNativeConversationProjectionStates,
    reloadProjects,
    resumeNativeConversationAttentionAcknowledgements,
    updateTaskModelPushPendingByTask,
  ]);

  useEffect(() => {
    /** 后台同步只替换目录，不重建任务表单或覆盖用户选择。 */
    const client = props.nativeConversationClient;
    const projectId = loadedTaskModelPushCapabilities?.projectId ?? taskModelPushRuntimeCapabilities?.projectId;
    if (!taskModelPushTaskId || !projectId || !client?.loadCodexConversationCapabilities) return;
    /** 关闭弹窗、切换任务或新一轮读取后丢弃迟到结果。 */
    let disposed = false;
    let requestSequence = 0;
    const refresh = (): void => {
      const sequence = ++requestSequence;
      const request = taskModelPushCapabilityRequestRef.current;
      void client.loadCodexConversationCapabilities!(projectId)
        .then((capabilities) => {
          if (disposed || sequence !== requestSequence || request !== taskModelPushCapabilityRequestRef.current) return;
          setTaskModelPushRuntimeCapabilities(capabilities);
          setTaskModelPushCapabilities((current) => (current?.taskId === taskModelPushTaskId && current.projectId === projectId ? { ...current, models: capabilities.models, preferredModel: capabilities.preferredModel } : current));
        })
        .catch((error: unknown) => {
          if (!disposed && sequence === requestSequence) recordLocalError('task-model-catalog-refresh', error, true);
        });
    };
    window.addEventListener(codexCapabilitiesChangedEvent, refresh);
    return () => {
      disposed = true;
      window.removeEventListener(codexCapabilitiesChangedEvent, refresh);
    };
  }, [props.nativeConversationClient, taskModelPushTaskId, loadedTaskModelPushCapabilities?.projectId, taskModelPushRuntimeCapabilities?.projectId]);

  const taskDetailPaneTaskSource = taskDetailPaneTaskId ? (taskDetail?.id === taskDetailPaneTaskId ? taskDetail : snapshot.tasks.find((task) => task.id === taskDetailPaneTaskId)) : undefined;
  const taskDetailPaneTask = taskDetailPaneTaskSource ? projectTaskModelPushManagementStatus(taskDetailPaneTaskSource) : undefined;
  const currentRuntimeAdapterDisplayName = formatRuntimeAdapterDisplayName(runtimeSettings.defaultAdapterId, runtimeAdapters, settingsWorkspaceCopy.runtime);
  const taskTableEnumSortOrders = normalizeTaskTableEnumSortOrders({ ...appShellSettings.taskTableEnumSortOrders, managementStatus: activeTaskManagementStatusIds }, activeTaskManagementStatusIds);
  const taskPriorityLabels = Object.fromEntries(taskWorkspaceCopy.taskCreatePriorityOptions.map((option) => [option.value, option.label])) as Record<TaskPriority, string>;
  /** 状态配置与使用统计统一覆盖当前已载入的全部任务。 */
  const taskStatusSettingsConfig = resolveTaskManagementStatusConfig(appShellSettings);
  /** 服务端仍会校验未载入及归档任务，避免删除正在使用的状态。 */
  const taskStatusSettingsUsageCounts = snapshot.tasks.reduce<Record<string, number>>((counts, task) => {
    const managementStatus = resolveTaskManagementStatus(task);
    counts[managementStatus] = (counts[managementStatus] ?? 0) + 1;
    return counts;
  }, {});
  const changedFiles = gitDiff?.files ?? snapshot.git?.changedFiles ?? [];

  useEffect(() => {
    const visibleTaskIdSet = new Set(visibleTasks.map((task) => task.id));
    // 批量选择只作用于当前项目和当前筛选结果；项目切换、刷新或筛选变化后，过期 id 必须自动剔除。
    setSelectedTaskIds((ids) => ids.filter((id) => visibleTaskIdSet.has(id)));
  }, [visibleTasks]);

  /** 网络分类保留原始错误链，后台刷新失败只记入诊断。 */
  function recordLocalError(action: string, error: unknown, background = false): void {
    /** 通知和原有错误摘要使用工作区语言。 */
    const language = appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en';
    if (userFacingNetworkIssue(error, window.navigator.onLine === false)) {
      reportApplicationError(error, { language, background });
      if (!background) setActionState('failed');
      return;
    }
    // 只记录真实捕获到的前端操作失败，并在渲染前脱敏，避免把 token / API key 明文带到界面。
    // 由 localError 的统一出口弹窗，格式化阶段不再重复上报。
    const explanation = describeUserFacingError(error, language);
    setLocalError({
      action,
      code: error instanceof ZeusApiError ? (error.error ?? undefined) : undefined,
      message: redactLocalUiErrorMessage(explanation.details || explanation.message),
      occurredAt: new Date().toISOString(),
    });
    setActionState('failed');
  }

  async function runStorageRecoveryPreflightAndRestart(): Promise<void> {
    const restart = window.zeus?.runStorageRecoveryPreflightAndRestart;
    if (!restart) {
      const error = new Error(appShellSettings.appLanguage === 'zh-CN' ? '存储恢复服务尚未就绪。' : 'Storage recovery is not available yet.');
      setStorageRecoveryFault((current) => (current ? { ...current, phase: 'failed' } : current));
      recordLocalError('storage-recovery-preflight-and-restart', error);
      return;
    }
    setStorageRecoveryFault((current) => (current ? { ...current, phase: 'running' } : current));
    try {
      await restart();
    } catch (error) {
      setStorageRecoveryFault((current) => (current ? { ...current, phase: 'failed' } : current));
      recordLocalError('storage-recovery-preflight-and-restart', error);
    }
  }

  function enqueueTaskMutation<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    const previous = taskMutationQueuesRef.current.get(taskId) ?? Promise.resolve();
    const mutation = previous.catch(() => undefined).then(operation);
    const completion = mutation.then(
      () => undefined,
      () => undefined,
    );
    taskMutationQueuesRef.current.set(taskId, completion);
    void completion.finally(() => {
      if (taskMutationQueuesRef.current.get(taskId) === completion) taskMutationQueuesRef.current.delete(taskId);
    });
    return mutation;
  }

  function resolveTaskMutationVersion(taskId: string, requestedVersion: string): string {
    const transitions = taskLocalVersionTransitionsRef.current.get(taskId);
    if (!transitions) return requestedVersion;
    const seen = new Set<string>();
    let resolved = requestedVersion;
    while (!seen.has(resolved)) {
      seen.add(resolved);
      const next = transitions.get(resolved);
      if (!next || next === resolved) break;
      resolved = next;
    }
    return resolved;
  }

  function recordTaskMutationVersion(taskId: string, previousVersion: string | undefined, nextVersion: string | undefined): void {
    if (!previousVersion || !nextVersion || previousVersion === nextVersion) return;
    const transitions = taskLocalVersionTransitionsRef.current.get(taskId) ?? new Map<string, string>();
    transitions.set(previousVersion, nextVersion);
    taskLocalVersionTransitionsRef.current.set(taskId, transitions);
  }

  function applyTaskMutationSnapshot(nextSnapshot: WorkspaceSnapshot, taskId: string): TaskRecord {
    const updatedTask = nextSnapshot.tasks.find((task) => task.id === taskId);
    if (!updatedTask) throw new Error(`Updated task ${taskId} was not present in the dashboard snapshot.`);
    mergeTaskRecord(updatedTask);
    return updatedTask;
  }

  async function refreshOpenTaskEvents(taskId: string): Promise<void> {
    if (!props.onLoadTaskEvents || taskDetailTargetRef.current !== taskId) return;
    const projectId = activeProjectIdRef.current;
    try {
      const events = await props.onLoadTaskEvents(taskId);
      if (taskDetailTargetRef.current === taskId && activeProjectIdRef.current === projectId) setTaskEvents(events);
    } catch (error) {
      if (taskDetailTargetRef.current === taskId && activeProjectIdRef.current === projectId) recordLocalError('task-event-refresh', error);
    }
  }

  async function loadLatestTaskAfterConflict(taskId: string): Promise<TaskRecord | null> {
    if (!props.onLoadTask) return null;
    const latest = await props.onLoadTask(taskId);
    taskLocalVersionTransitionsRef.current.delete(taskId);
    mergeTaskRecord(latest);
    return latest;
  }

  async function updateTaskContent(taskId: string, input: UpdateTaskRequest): Promise<TaskEditResult> {
    if (!props.onUpdateTask) throw new Error('Task update handler is not available.');
    return enqueueTaskMutation(taskId, async () => {
      const expectedUpdatedAt = resolveTaskMutationVersion(taskId, input.expectedUpdatedAt);
      setActionState('updating-task');
      try {
        const nextSnapshot = await props.onUpdateTask?.(taskId, { ...input, expectedUpdatedAt });
        if (!nextSnapshot) throw new Error('Task update handler returned no dashboard snapshot.');
        const updatedTask = applyTaskMutationSnapshot(nextSnapshot, taskId);
        if (input.projectId && updatedTask.projectId === input.projectId) {
          // 移动成功后打开目标项目，并一次刷新解除关系的其他任务。
          setSnapshot(nextSnapshot);
          setProjectDetail(nextSnapshot.projects.find((project) => project.id === updatedTask.projectId) ?? snapshot.projects.find((project) => project.id === updatedTask.projectId));
          activeProjectIdRef.current = updatedTask.projectId;
        }
        recordTaskMutationVersion(taskId, expectedUpdatedAt, updatedTask.updatedAt);
        refreshOpenTaskEvents(taskId);
        setActionState('idle');
        return { kind: 'updated', task: updatedTask };
      } catch (error) {
        if (error instanceof ZeusApiError && error.error === 'ZEUS_TASK_EDIT_CONFLICT') {
          const latest = await loadLatestTaskAfterConflict(taskId);
          if (latest) {
            setActionState('idle');
            return { kind: 'conflict', latest };
          }
        }
        setActionState('idle');
        throw error;
      }
    });
  }

  async function updateTaskRelationships(taskId: string, input: UpdateTaskRelationshipsRequest): Promise<TaskEditResult> {
    if (!props.onUpdateTaskRelationships) throw new Error('Task relationship update handler is not available.');
    return enqueueTaskMutation(taskId, async () => {
      const expectedUpdatedAt = resolveTaskMutationVersion(taskId, input.expectedUpdatedAt);
      setActionState('updating-task');
      try {
        const nextSnapshot = await props.onUpdateTaskRelationships?.(taskId, { ...input, expectedUpdatedAt });
        if (!nextSnapshot) throw new Error('Task relationship update handler returned no dashboard snapshot.');
        const updatedTask = applyTaskMutationSnapshot(nextSnapshot, taskId);
        recordTaskMutationVersion(taskId, expectedUpdatedAt, updatedTask.updatedAt);
        setSnapshot(nextSnapshot);
        refreshOpenTaskEvents(taskId);
        setActionState('idle');
        return { kind: 'updated', task: updatedTask };
      } catch (error) {
        if (error instanceof ZeusApiError && error.error === 'ZEUS_TASK_EDIT_CONFLICT') {
          const latest = await loadLatestTaskAfterConflict(taskId);
          if (latest) {
            setActionState('idle');
            return { kind: 'conflict', latest };
          }
        }
        setActionState('idle');
        throw error;
      }
    });
  }

  /** 详情读取同步共享任务记录，防止后续会话选择用摘要覆盖完整正文。 */
  async function loadTaskDetail(taskId: string): Promise<void> {
    setConversationDraftOpen(false);
    const projectId = activeProjectIdRef.current;
    if (!props.onLoadTask) {
      setTaskDetail(snapshot.tasks.find((task) => task.id === taskId));
      return;
    }
    try {
      let read = taskDetailReadsRef.current.get(taskId);
      if (!read) {
        read = props.onLoadTask(taskId);
        taskDetailReadsRef.current.set(taskId, read);
        /** 失败与成功都释放在途身份，下一次明确打开仍可重新校准。 */
        void read
          .finally(() => {
            if (taskDetailReadsRef.current.get(taskId) === read) taskDetailReadsRef.current.delete(taskId);
          })
          .catch(() => undefined);
      }
      const task = await read;
      mergeTaskRecord(task);
      if (taskDetailTargetRef.current !== taskId || activeProjectIdRef.current !== projectId) return;
      setTaskDetail((current) => (current?.id === task.id ? mergeTaskProjection(current, task) : task));
    } catch (error) {
      if (taskDetailTargetRef.current !== taskId || activeProjectIdRef.current !== projectId) return;
      recordLocalError('renderer-action', error);
    }
  }

  async function openTaskDetailPane(taskId: string, presentation: TaskBoardOpenMode = 'side_peek'): Promise<void> {
    // 任务详情只有真正打开时才建立选中态；看板可在右侧抽屉、居中预览和工作区全页之间选择。
    taskDetailTargetRef.current = taskId;
    const projectId = activeProjectIdRef.current;
    setTaskDetailPresentation(presentation);
    setTaskDetailPaneTaskId(taskId);
    setTaskDetail((current) => (current?.id === taskId ? current : snapshot.tasks.find((task) => task.id === taskId)));
    setTaskEvents([]);
    const pending: Promise<void>[] = [loadTaskDetail(taskId)];
    // 打开任何一种详情时读取原会话，失败由共享加载状态提供重试入口。
    pending.push(
      refreshNativeConversationChoices(taskId)
        .then(() => undefined)
        .catch((error: unknown) => {
          if (taskDetailTargetRef.current === taskId && activeProjectIdRef.current === projectId) recordLocalError('task-conversation-refresh', error, true);
        }),
    );
    pending.push(refreshOpenTaskEvents(taskId));
    await Promise.all(pending);
  }

  async function loadProjectConfig(projectId: string): Promise<void> {
    if (!props.onLoadProjectConfig) return;
    setActionState('creating-project');
    try {
      const loadedConfig = normalizeProjectConfig(await props.onLoadProjectConfig(projectId), projectId);
      setProjectConfig(loadedConfig);
      setProjectConfigForm(toProjectConfigForm(loadedConfig));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
      setActionState('failed');
    }
  }

  async function loadProjectWorkspaceConfig(projectId: string): Promise<void> {
    const client = props.nativeConversationClient;
    if (!client) return;
    setProjectWorkspaceConfigStatus('loading');
    setProjectWorkspaceConfigError(null);
    try {
      const config = await client.loadProjectWorkspaceConfig(projectId);
      setProjectSharedWritablePaths(config.sharedWritablePaths.map((entry) => entry.localPath).join('\n'));
      setProjectWorkspaceConfigStatus('idle');
    } catch (error) {
      setProjectWorkspaceConfigStatus('error');
      setProjectWorkspaceConfigError(redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage)));
    }
  }

  async function saveProjectWorkspaceConfig(projectId: string): Promise<void> {
    const client = props.nativeConversationClient;
    if (!client) return;
    setProjectWorkspaceConfigStatus('saving');
    setProjectWorkspaceConfigError(null);
    try {
      const saved = await client.saveProjectWorkspaceConfig(projectId, {
        sharedWritablePaths: [
          ...new Set(
            projectSharedWritablePaths
              .split(/\r?\n|,/u)
              .map((path) => path.trim())
              .filter(Boolean),
          ),
        ].map((localPath) => ({ localPath })),
      });
      setProjectSharedWritablePaths(saved.sharedWritablePaths.map((entry) => entry.localPath).join('\n'));
      setProjectWorkspaceConfigStatus('idle');
    } catch (error) {
      setProjectWorkspaceConfigStatus('error');
      setProjectWorkspaceConfigError(redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage)));
    }
  }

  async function saveProjectConfig(projectId: string, event?: FormEvent<HTMLFormElement>): Promise<void> {
    event?.preventDefault();
    if (!props.onSaveProjectConfig) return;
    const input: SaveProjectConfigRequest = {
      database: {
        connectionName: projectConfigForm.databaseConnectionName.trim() || null,
      },
      security: {
        allowShell: projectConfigForm.allowShell,
        allowGitWrite: projectConfigForm.allowGitWrite,
      },
    };
    setActionState('creating-project');
    try {
      // 只保存资源连接与授权，不把保存成功当成数据库连接可用。
      const savedConfig = normalizeProjectConfig(await props.onSaveProjectConfig(projectId, input), projectId);
      setProjectConfig(savedConfig);
      setProjectConfigForm(toProjectConfigForm(savedConfig));
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
      setActionState('failed');
    }
  }

  async function updateProject(projectId: string, event?: FormEvent<HTMLFormElement>): Promise<void> {
    event?.preventDefault();
    if (!props.onUpdateProject) return;
    const name = projectEditForm.name.trim();
    if (!name) return;
    setActionState('creating-project');
    try {
      const nextSnapshot = await props.onUpdateProject(projectId, {
        name,
        localPath: projectEditForm.localPath.trim() || undefined,
        description: projectEditForm.description.trim() || null,
        note: projectEditForm.note.trim() || null,
      });
      setSnapshot(nextSnapshot);
      const updatedProject = nextSnapshot.projects.find((project) => project.id === projectId);
      setProjectDetail(updatedProject);
      if (updatedProject)
        setProjectEditForm({
          name: updatedProject.name,
          localPath: updatedProject.localPath,
          description: updatedProject.description ?? '',
          note: updatedProject.note ?? '',
        });
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
      setActionState('failed');
    }
  }

  async function renameProjectDisplayName(projectId: string, displayName: string): Promise<void> {
    if (!props.onUpdateProject) throw new Error('Project rename is unavailable.');
    const name = displayName.trim();
    if (!name) throw new Error(getLanguageCopy(appShellSettings.appLanguage).sidebar.renameRequired);
    const currentProject = snapshot.projects.find((project) => project.id === projectId);
    if (!currentProject || currentProject.name === name) return;
    setActionState('creating-project');
    try {
      // 侧栏重命名只提交 name，避免把旧表单中的路径或说明顺带覆盖到真实项目记录。
      const nextSnapshot = await props.onUpdateProject(projectId, { name });
      const updatedProject = nextSnapshot.projects.find((project) => project.id === projectId);
      setSnapshot(nextSnapshot);
      if (projectDetail?.id === projectId) {
        setProjectDetail(updatedProject);
        if (updatedProject) {
          setProjectEditForm({
            name: updatedProject.name,
            localPath: updatedProject.localPath,
            description: updatedProject.description ?? '',
            note: updatedProject.note ?? '',
          });
        }
      }
      setActionState('idle');
    } catch (error) {
      recordLocalError('project-rename', error);
      throw error;
    }
  }

  async function revealProjectInFinder(projectPath: string): Promise<void> {
    if (!props.onRevealProjectInFinder) throw new Error('Project reveal is unavailable.');
    try {
      const result = await props.onRevealProjectInFinder(projectPath);
      if (!result.revealed) throw new Error(result.error ?? 'Project reveal failed.');
    } catch (error) {
      recordLocalError('project-reveal-in-finder', error);
      throw error;
    }
  }

  async function deleteProject(projectId: string): Promise<void> {
    if (!props.onDeleteProject) return;
    setActionState('creating-project');
    try {
      const nextSnapshot = await props.onDeleteProject(projectId);
      setSnapshot(nextSnapshot);
      setProjectDetail(snapshot.projects.find((project) => project.id !== projectId));
      setPendingProjectDeleteId(undefined);
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
      setActionState('failed');
    }
  }

  function resetProjectCreateDialog(): void {
    setProjectCreateDialogOpen(false);
    setProjectCreateForm({ name: '', localPath: '' });
    setProjectCreateError(undefined);
    window.requestAnimationFrame(() => projectCreateReturnFocusRef.current?.focus());
  }

  /** 常规创建入口先展示表单；引导页选好目录后再进入同一表单。 */
  function openProjectCreateDialog(): void {
    if (!projectCreationReady) return;
    projectCreateReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setProjectCreateForm({ name: '', localPath: '' });
    setProjectCreateError(undefined);
    if (actionState === 'failed') setActionState('idle');
    setProjectCreateDialogOpen(true);
  }

  function closeProjectCreateDialog(): void {
    if (creatingProjectBusy || projectDirectoryChoosing) return;
    resetProjectCreateDialog();
  }

  /** 共用目录选择流程：引导页延后显示确认表单，表单内更换目录保留已填写的名称。 */
  async function chooseProjectDirectoryForCreate(): Promise<void> {
    if (!projectCreationReady || !props.onChooseProjectDirectory || creatingProjectBusy || projectDirectoryChoosing) return;
    if (!projectCreateDialogOpen) {
      projectCreateReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setProjectCreateForm({ name: '', localPath: '' });
      if (actionState === 'failed') setActionState('idle');
    }
    setProjectDirectoryChoosing(true);
    setProjectCreateError(undefined);
    try {
      /** 原生面板关闭后才展示确认表单，取消时留在原入口并恢复键盘焦点。 */
      const selectedPath = await props.onChooseProjectDirectory();
      if (!selectedPath) {
        if (!projectCreateDialogOpen) window.requestAnimationFrame(() => projectCreateReturnFocusRef.current?.focus());
        return;
      }
      /** 目录统一规范化后用于默认名称及项目保存。 */
      const localPath = normalizeProjectLocalPath(selectedPath);
      setProjectCreateForm((current) => ({
        name: current.name.trim() || defaultProjectNameFromLocalPath(localPath),
        localPath,
      }));
      setProjectCreateDialogOpen(true);
    } catch (error) {
      setProjectCreateError(errorToLocalUiMessage(error, appShellSettings.appLanguage));
      // 失败时在既有表单显示原因和重选入口，避免引导页隐藏错误。
      setProjectCreateDialogOpen(true);
    } finally {
      setProjectDirectoryChoosing(false);
    }
  }

  /** 项目创建完成后进入项目页面，任务由用户主动新建。 */
  async function createCurrentProject(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!props.onCreateCurrentProject || creatingProjectBusy) return;
    const name = projectCreateForm.name.trim();
    const localPath = normalizeProjectLocalPath(projectCreateForm.localPath);
    if (!name) {
      setProjectCreateError(uiCopy.sidebar.createNameRequired);
      return;
    }
    if (!localPath) {
      setProjectCreateError(uiCopy.sidebar.createFolderRequired);
      return;
    }
    setActionState('creating-project');
    setProjectCreateError(undefined);
    try {
      const nextSnapshot = await props.onCreateCurrentProject({
        name,
        localPath,
        description: uiCopy.sidebar.selectedRepositoryDescription,
      });
      const selectedCreatedProject = nextSnapshot.projects.find((project) => normalizeProjectLocalPath(project.localPath) === localPath);
      setSnapshot(nextSnapshot);
      setActionState('idle');
      resetProjectCreateDialog();
      if (selectedCreatedProject) {
        setProjectDetail(selectedCreatedProject);
        activeProjectIdRef.current = selectedCreatedProject.id;
        setConversationDraftOpen(false);
        setActiveNavTarget('projects');
        setActiveProjectSection('tasks');
      }
    } catch (error) {
      setProjectCreateError(errorToLocalUiMessage(error, appShellSettings.appLanguage));
      setActionState('failed');
    }
  }

  async function restoreProject(projectId: string): Promise<void> {
    if (!props.onRestoreProject) return;
    setActionState('creating-project');
    try {
      setSnapshot(await props.onRestoreProject(projectId));
      if (props.onLoadArchivedProjects) {
        setArchivedProjects(await props.onLoadArchivedProjects());
      } else {
        setArchivedProjects((items) => items.filter((item) => item.id !== projectId));
      }
      setActionState('idle');
    } catch (error) {
      recordLocalError('renderer-action', error);
      setActionState('failed');
    }
  }

  async function refreshArchivedProjects(): Promise<void> {
    if (!props.onLoadArchivedProjects) return;
    setArchivedProjects(await props.onLoadArchivedProjects());
  }

  /** 新建与复制共用提交身份，目标项目参与去重以免重试落入错误项目。 */
  async function createProjectTaskFromDraft(draft: TaskCreateDraft, projectId = activeProjectId, pushAfterCreate = false, zentao?: ZentaoTaskDestination): Promise<boolean> {
    if (!props.onCreateTaskDraft || !projectId) return false;
    const previousTaskIds = new Set(snapshot.tasks.map((task) => task.id));
    setActionState('creating-task');
    try {
      const signature = JSON.stringify({ projectId, draft });
      const previousIdentity = taskCreationIdentityRef.current;
      const identity = previousIdentity?.signature === signature ? previousIdentity : { signature, idempotencyKey: createSessionOperationId() };
      taskCreationIdentityRef.current = identity;
      const nextSnapshot = await props.onCreateTaskDraft(projectId, draft, identity.idempotencyKey);
      const createdTask = selectCreatedProjectTask(nextSnapshot, previousTaskIds, projectId);
      setSnapshot(nextSnapshot);
      if (createdTask) {
        if (pushAfterCreate) {
          taskCreatePushTaskIdRef.current = createdTask.id;
          setActiveNavTarget('projects');
        }
        setProjectDetail(nextSnapshot.projects.find((project) => project.id === projectId) ?? snapshot.projects.find((project) => project.id === projectId));
        activeProjectIdRef.current = projectId;
        // 弹窗提交成功后才落真实任务；只清搜索和标签并打开详情，不覆盖用户按项目记住的状态筛选。
        setConversationDraftOpen(false);
        setTaskSearchQuery('');
        setTaskTagFilter('');
        setTaskDetail(createdTask);
        taskDetailTargetRef.current = createdTask.id;
        setActiveProjectSection('tasks');
        setTaskDetailPaneTaskId(createdTask.id);
        if (taskCreateTeamId && !pushAfterCreate) {
          setDigitalTeamTask(createdTask);
          setDigitalTeamEntrySelection({ kind: 'template', templateId: taskCreateTeamId });
          setActiveNavTarget('digital-teams');
        }
        if (props.onLoadTaskEvents) {
          // 已创建成功后，事件读取失败不能让用户重复创建任务。
          void refreshOpenTaskEvents(createdTask.id);
        }
        if (zentao && props.commandClient) {
          // 本地创建已成功；远端失败只报告同步结果，不返回到创建重试流程。
          try {
            /** 只同步此次保存得到的真实任务编号。 */
            const synced = await props.commandClient.syncTaskToZentao(zentao.instanceId, {
              taskId: createdTask.id,
              expectedUpdatedAt: createdTask.updatedAt ?? '',
              kind: 'task',
              projectId: zentao.projectId,
              executionId: zentao.executionId,
              estStarted: zentao.estStarted,
              deadline: zentao.deadline,
              estimate: zentao.estimate === '' ? undefined : Number(zentao.estimate),
            });
            mergeTaskRecord(synced.task);
          } catch (error) {
            recordLocalError('本地任务已创建，禅道同步未完成', error);
          }
        }
      }
      setActionState('idle');
      taskCreationIdentityRef.current = null;
      return true;
    } catch (error) {
      setTaskCreateError(errorToLocalUiMessage(error, appShellSettings.appLanguage));
      recordLocalError('renderer-action', error);
      setActionState('idle');
      return false;
    }
  }

  /** 用户主动新建任务时，将当前项目固定为草稿目标。 */
  function openTaskCreateModal(parentTaskId: string | null = null): void {
    taskCopyRevisionRef.current += 1;
    setTaskCopyLoading(false);
    setTaskCreateTeamId(null);
    taskCreateReturnFocusRef.current = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTaskCreateForm({ ...buildTaskCreateInitialForm(appShellSettings.appLanguage), projectId: activeProjectId ?? '', parentTaskId });
    setTaskCreateError('');
    setTaskCreateModalOpen(true);
  }

  /** 从团队页复用新建任务表单，成功后将团队带到真实任务。 */
  function openTaskCreateForTeam(templateId: string, projectId: string): void {
    openTaskCreateModal();
    setTaskCreateTeamId(templateId);
    setTaskCreateForm((current) => ({ ...current, projectId }));
  }

  /** 复制仅预填可编辑内容，目标选择和保存沿用新建任务流程。 */
  async function openTaskCopyModal(task: TaskRecord): Promise<void> {
    openTaskCreateModal();
    setActiveProjectSection('tasks');
    /** 先显示当前任务的已知字段，再校准完整正文和附件。 */
    const copyForm = (source: TaskRecord) => ({
      ...buildTaskCreateInitialForm(appShellSettings.appLanguage),
      projectId: snapshot.projects.find((project) => project.id !== source.projectId)?.id ?? source.projectId,
      copiedFromTaskId: source.id,
      title: source.title,
      taskType: source.taskType,
      description: source.description ?? '',
      note: source.note,
      defectCurrentState: source.defectCurrentState ?? '',
      defectExpectedOutcome: source.defectExpectedOutcome ?? '',
      defectReproductionSteps: source.defectReproductionSteps ?? '',
      optimizationCurrentState: source.optimizationCurrentState ?? '',
      optimizationExpectedOutcome: source.optimizationExpectedOutcome ?? '',
      priority: isTaskPriority(source.priority) ? source.priority : 'p3',
      tags: (source.tags ?? []).join(', '),
      attachments: parseTaskAttachments(source.sourceContextJson),
    });
    setTaskCreateForm(copyForm(task));
    const revision = taskCopyRevisionRef.current;
    setTaskCopyLoading(true);
    try {
      if (props.onLoadTask) task = await props.onLoadTask(task.id);
      if (revision !== taskCopyRevisionRef.current) return;
      setTaskCreateForm(copyForm(task));
    } catch (error) {
      if (revision !== taskCopyRevisionRef.current) return;
      closeTaskCreateModal();
      recordLocalError('task-copy-load', error);
    } finally {
      if (revision === taskCopyRevisionRef.current) setTaskCopyLoading(false);
    }
  }

  function closeTaskCreateModal(): void {
    taskCopyRevisionRef.current += 1;
    setTaskCopyLoading(false);
    setTaskCreateTeamId(null);
    setTaskCreateModalOpen(false);
    setTaskCreateError('');
    const restoreTaskCreateFocus = () => taskCreateReturnFocusRef.current?.focus();
    if (typeof window !== 'undefined') {
      window.setTimeout(restoreTaskCreateFocus, 0);
    } else {
      restoreTaskCreateFocus();
    }
  }

  function updateTaskCreateForm(field: TaskCreateTextField, value: string): void {
    setTaskCreateForm((current) => ({ ...current, [field]: value }));
    if (field === 'title') setTaskCreateError('');
  }

  function updateTaskCreateType(taskType: TaskType | ''): void {
    // 只切换当前展示的字段组，不清空其他类型的草稿，用户切回时可继续编辑。
    setTaskCreateForm((current) => ({ ...current, taskType }));
    if (taskType) setTaskCreateError('');
  }

  function updateTaskCreatePriority(priority: TaskPriority): void {
    setTaskCreateForm((current) => ({ ...current, priority }));
  }

  /** 将确认可读的第三方字段填入草稿，保留手动填写的其他信息。 */
  function applyThirdPartyTaskExtract(extract: ThirdPartyTaskExtract): void {
    if (extract.kind !== 'ok') return;
    // 只回填解析出的非空字段，保留用户已填写的父任务、优先级、标签和附件。
    setTaskCreateForm((current) => ({
      ...current,
      taskType: extract.taskType,
      title: extract.title.trim() ? extract.title : current.title,
      description: extract.description.trim() ? extract.description : current.description,
      defectCurrentState: extract.currentState.trim() ? extract.currentState : current.defectCurrentState,
      defectExpectedOutcome: extract.expectedOutcome.trim() ? extract.expectedOutcome : current.defectExpectedOutcome,
      defectReproductionSteps: extract.reproductionSteps.trim() ? extract.reproductionSteps : current.defectReproductionSteps,
      attachments: Array.from(new Map([...current.attachments, ...extract.attachments].map((attachment) => [attachment.path, attachment])).values()),
    }));
    setTaskCreateError('');
  }

  /** 登录必须与读取共用 Zeus 会话，系统浏览器的登录不会生效。 */
  async function openThirdPartyLinkInBrowser(url: string): Promise<boolean> {
    return typeof window !== 'undefined' && Boolean(await window.zeus?.openThirdPartyTaskLogin?.(url));
  }

  function mergeTaskCreateAttachments(attachments: TaskCreateAttachment[]): void {
    setTaskCreateForm((current) => {
      const byPath = new Map(current.attachments.map((attachment) => [attachment.path, attachment]));
      for (const attachment of attachments) {
        byPath.set(attachment.path, attachment);
      }
      // 本地附件只保存真实本机路径；用路径去重，避免重复选择或粘贴同一截图/日志文件。
      return { ...current, attachments: Array.from(byPath.values()) };
    });
  }

  function addTaskCreateAttachments(attachments: TaskCreateAttachment[]): void {
    mergeTaskCreateAttachments(attachments);
    if (attachments.length > 0) setTaskCreateError('');
  }

  async function authorizeTaskCreateFiles(files: File[], source: 'paste' | 'drop'): Promise<TaskResourceAuthorizationResult> {
    if (!props.onAuthorizeTaskFiles || files.length === 0) return { resources: [], failedCount: files.length };
    try {
      const result = await props.onAuthorizeTaskFiles(files, source);
      if (result.resources.length > 0 && result.failedCount === 0) setTaskCreateError('');
      else if (result.failedCount > 0) {
        setTaskCreateError(
          [appShellSettings.appLanguage === 'zh-CN' ? `已添加可读取资源，另有 ${result.failedCount} 项读取失败。` : `Readable resources were added; ${result.failedCount} item(s) failed.`, result.failureMessage].filter(Boolean).join('\n'),
        );
      }
      return result;
    } catch (error) {
      recordLocalError('renderer-action', error);
      /** 向任务创建界面保留读取或保存阶段的真实原因。 */
      const failureMessage = describeUserFacingError(error, appShellSettings.appLanguage === 'zh-CN' ? 'zh-CN' : 'en').message;
      setTaskCreateError(failureMessage);
      return { resources: [], failedCount: files.length, failureMessage };
    }
  }

  async function materializeTaskCreateResources(resources: TaskResourcePayload[]): Promise<TaskCreateAttachmentCandidate[]> {
    if (!props.onMaterializeTaskResources || resources.length === 0) return [];
    try {
      const savedAttachments = await props.onMaterializeTaskResources(resources);
      setTaskCreateError('');
      return savedAttachments;
    } catch (error) {
      recordLocalError('renderer-action', error);
      setTaskCreateError(taskWorkspaceCopy.taskCreatePasteAttachmentFailed);
      return [];
    }
  }

  async function readTaskCreateClipboardResources(): Promise<{ resources: TaskCreateAttachmentCandidate[]; text: string }> {
    if (!props.onReadTaskClipboardResources) return { resources: [], text: '' };
    try {
      const result = await props.onReadTaskClipboardResources();
      if (result.resources.length > 0) setTaskCreateError('');
      return result;
    } catch (error) {
      recordLocalError('renderer-action', error);
      setTaskCreateError(taskWorkspaceCopy.taskCreatePasteAttachmentFailed);
      return { resources: [], text: '' };
    }
  }

  function removeTaskCreateAttachment(path: string): void {
    setTaskCreateForm((current) => ({
      ...current,
      attachments: current.attachments.filter((attachment) => attachment.path !== path),
    }));
  }

  /** 两种创建意图共用校验、幂等保存与失败草稿，保存后才允许进入推送。 */
  async function submitTaskCreateModal(event: FormEvent<HTMLFormElement>, pushAfterCreate = false): Promise<void> {
    event.preventDefault();
    if (taskCreateSubmittingRef.current) return;
    /** 提交前完成标题与类型校验，失败时保留当前草稿和焦点。 */
    const normalized = normalizeTaskCreateDraft(taskCreateForm, taskWorkspaceCopy.taskCreateTitleRequired, taskWorkspaceCopy.taskCreateTypeRequired);
    if ('error' in normalized) {
      setTaskCreateError(normalized.error);
      if (normalized.error === taskWorkspaceCopy.taskCreateTypeRequired) {
        window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.task-create-type-select > button')?.focus());
      } else {
        taskCreateTitleInputRef.current?.focus();
      }
      return;
    }
    taskCreateSubmittingRef.current = true;
    setActionState('creating-task');
    try {
      /** 必填目标和登录事实在创建本地任务之前完成校验。 */
      const zentao = taskCreateForm.zentao;
      if (zentao) {
        if (!isZentaoDestinationComplete(zentao) || !props.commandClient) {
          setTaskCreateError('请选择完整的禅道目标并填写有效预计工时。');
          return;
        }
        const instances = await props.commandClient.loadZentaoInstances();
        if (!instances.some((instance) => instance.id === zentao.instanceId && instance.authenticationStatus === 'authenticated')) {
          setTaskCreateError('禅道登录已失效，请在设置中重新登录。');
          return;
        }
      }
      /** 创建成功与推送检查成功是独立事实，推送失败不重复创建。 */
      const created = await createProjectTaskFromDraft(normalized.draft, taskCreateForm.projectId, pushAfterCreate, zentao);
      if (created) closeTaskCreateModal();
    } catch (error) {
      setTaskCreateError(errorToLocalUiMessage(error, appShellSettings.appLanguage));
    } finally {
      taskCreateSubmittingRef.current = false;
      setActionState('idle');
    }
  }

  /** 页面已持有新任务和稳定导航身份时，消费一次快捷推送意图。 */
  useEffect(() => {
    /** 推送只能指向本次保存产生的真实任务。 */
    const taskId = taskCreatePushTaskIdRef.current;
    if (!taskId || taskDetailPaneTaskId !== taskId || !snapshot.tasks.some((task) => task.id === taskId)) return;
    taskCreatePushTaskIdRef.current = null;
    void openTaskModelPush(taskId);
  }, [snapshot, taskDetailPaneTaskId, openTaskModelPush]);

  async function refreshNativeConversationChoices(taskId: string): Promise<NativeConversationChoicesSnapshot | null> {
    const client = props.nativeConversationClient;
    if (!client) return null;
    const requestVersion = nativeConversationChoiceLoadCoordinator.begin(taskId);
    setNativeConversationChoiceTaskStates((current) => ({ ...current, [taskId]: beginNativeConversationChoiceTaskLoad(current[taskId]) }));
    try {
      const choices = await client.loadTaskConversationChoices(taskId);
      const merged = nativeConversationChoiceLoadCoordinator.commit(taskId, requestVersion, choices);
      if (!merged) return choices;
      setNativeConversationChoicesByTask((current) => ({ ...current, [taskId]: merged }));
      reconcileNativeConversationProjectionStates(merged.choices);
      setNativeConversationChoiceTaskStates((current) => ({ ...current, [taskId]: completeNativeConversationChoiceTaskLoad(current[taskId]) }));
      return merged;
    } catch (error) {
      if (nativeConversationChoiceLoadCoordinator.isCurrent(taskId, requestVersion)) {
        const message = errorToLocalUiMessage(error, appShellSettings.appLanguage);
        /** 分类发生在错误本地化前，草稿后续打开也能识别此结果。 */
        const offline = isLocalNetworkOffline(error);
        setNativeConversationChoiceTaskStates((current) => ({ ...current, [taskId]: failNativeConversationChoiceTaskLoad(current[taskId], message, offline) }));
      }
      throw error;
    }
  }

  async function refreshNativeProjectConversationChoices(projectId: string): Promise<NativeProjectConversationChoicesSnapshot | null> {
    const client = props.nativeConversationClient;
    if (!client) return null;
    const requestVersion = nativeProjectConversationChoiceLoadCoordinator.begin(projectId);
    setNativeConversationChoiceProjectStates((current) => ({ ...current, [projectId]: beginNativeConversationChoiceTaskLoad(current[projectId]) }));
    try {
      const choices = await client.loadProjectConversationChoices(projectId);
      const merged = nativeProjectConversationChoiceLoadCoordinator.commit(projectId, requestVersion, choices);
      if (!merged) return choices;
      setNativeConversationChoicesByProject((current) => ({ ...current, [projectId]: merged }));
      reconcileNativeConversationProjectionStates(merged.choices);
      setNativeConversationChoiceProjectStates((current) => ({ ...current, [projectId]: completeNativeConversationChoiceTaskLoad(current[projectId]) }));
      return merged;
    } catch (error) {
      if (nativeProjectConversationChoiceLoadCoordinator.isCurrent(projectId, requestVersion)) {
        /** 分类发生在读取失败时，联网后不重新解释旧错误。 */
        const offline = isLocalNetworkOffline(error);
        setNativeConversationChoiceProjectStates((current) => ({ ...current, [projectId]: failNativeConversationChoiceTaskLoad(current[projectId], errorToLocalUiMessage(error, appShellSettings.appLanguage), offline) }));
      }
      throw error;
    }
  }

  async function refreshArchivedConversations(): Promise<void> {
    const client = props.nativeConversationClient;
    if (!client) return;
    if (archivedConversationRefreshPromiseRef.current) return archivedConversationRefreshPromiseRef.current;
    const refresh = (async () => {
      try {
        await loadArchivedConversations();
      } catch {
        // 归档查询仓库已经保留失败原因；设置页就地展示并提供重试，不升级为全局弹窗。
      }
    })();
    archivedConversationRefreshPromiseRef.current = refresh;
    try {
      await refresh;
    } finally {
      if (archivedConversationRefreshPromiseRef.current === refresh) archivedConversationRefreshPromiseRef.current = null;
    }
  }

  /** 归档当前会话后优先选中同一项目的另一个活跃会话。 */
  function resolveConversationAfterArchive(conversationId: string, projectId: string | null, navigationId: string): NativeConversationChoice | null {
    const candidates = nativeConversationChoices.filter((candidate) => !candidate.archived && candidate.id !== conversationId && resolveConversationNavigationId(candidate) !== navigationId);
    const preferredProjectId = projectId ?? activeProjectId;
    return candidates.find((candidate) => candidate.projectId === preferredProjectId) ?? candidates[0] ?? null;
  }

  /** HTTP 回执与实时通知共用已确认归档的移除逻辑，不依赖下一次列表读取成功。 */
  function removeConfirmedArchivedConversation(conversationId: string, projectId: string | null, taskId: string | null, navigationId = conversationId): void {
    markSideQuestionConversationArchived(conversationId);
    if (taskId) nativeConversationChoiceLoadCoordinator.forget(taskId, conversationId);
    else if (projectId) nativeProjectConversationChoiceLoadCoordinator.forget(projectId, conversationId);
    setNativeConversationChoicesByProject((current) =>
      Object.fromEntries(
        Object.entries(current).map(([id, choices]) => {
          const remaining = choices.choices.filter((choice) => choice.id !== conversationId);
          return [id, { ...choices, choices: remaining, items: remaining }];
        }),
      ),
    );
    setNativeConversationChoicesByTask((current) =>
      Object.fromEntries(
        Object.entries(current).map(([id, choices]) => {
          // 归档最后一条会话后同步清除历史选择标记。
          const remainingChoices = choices.choices.filter((choice) => choice.id !== conversationId);
          return [id, { ...choices, hasHistory: remainingChoices.length > 0, requiresChoice: remainingChoices.length > 0, choices: remainingChoices, items: remainingChoices }];
        }),
      ),
    );
    if (selectedNativeConversationIdRef.current === navigationId) {
      const replacement = resolveConversationAfterArchive(conversationId, projectId, navigationId);
      selectedNativeConversationIdRef.current = null;
      setSelectedNativeConversationId(null);
      setFocusedArchivedConversation(null);
      setConversationDraftOpen(false);
      if (replacement) {
        // 与侧栏直接点击另一个会话保持相同的导航行为。
        void selectNativeConversation(replacement).catch((error: unknown) => recordLocalError('conversation-archive-selection', error));
      } else {
        setActiveNavTarget('conversations');
        setActiveProjectSection('sessions');
      }
    }
    setNativeConversationRuntimeStates((current) => {
      // 清除已离开工作区的会话运行状态。
      const next = { ...current };
      delete next[conversationId];
      return next;
    });
  }

  /** 归档请求成功前保留原会话；后续目录读取失败由目录自身显示原因。 */
  async function archiveConversation(conversation: NativeConversationChoice): Promise<void> {
    const client = props.nativeConversationClient;
    if (!client) return;
    /** 会话树负责把失败原因留在对应行；请求成功前不会移除原会话。 */
    try {
      await client.archiveNativeConversation(conversation.projectId, conversation.id);
    } catch (error) {
      if (!(error instanceof ZeusApiError && error.error === 'ZEUS_CONVERSATION_WORKTREE_CLEANUP_CONFIRMATION_REQUIRED')) throw error;
      /** 与任务完成共用明确的丢弃确认，取消时保留会话和目录。 */
      const confirmed = await new Promise<boolean>((resolve) => setTaskTerminalCleanupConfirmation({ statusLabel: '', archiveConversation: true, details: error.cleanupConfirmation, resolve }));
      if (!confirmed) return;
      await client.archiveNativeConversation(conversation.projectId, conversation.id, { confirmWorktreeCleanup: true });
    }
    removeConfirmedArchivedConversation(conversation.id, conversation.projectId, conversation.taskId ?? null, conversation.navigationId ?? conversation.id);
    void (conversation.taskId ? refreshNativeConversationChoices(conversation.taskId) : refreshNativeProjectConversationChoices(conversation.projectId)).catch(() => undefined);
    void refreshArchivedConversations();
  }

  /** 保存会话标题后刷新所属目录，避免菜单弹窗成功但列表标题未更新。 */
  async function renameConversation(conversation: NativeConversationChoice, title: string): Promise<void> {
    const client = props.nativeConversationClient;
    if (!client) return;
    await client.conversations.renameConversation(conversation.projectId, conversation.id, title);
    await (conversation.taskId ? refreshNativeConversationChoices(conversation.taskId) : refreshNativeProjectConversationChoices(conversation.projectId));
  }

  async function restoreTaskConversation(conversation: NativeConversationChoice): Promise<void> {
    const client = props.nativeConversationClient;
    if (!client || restoringArchivedConversationId) return;
    setRestoringArchivedConversationId(conversation.id);
    try {
      await client.restoreConversationArchive(conversation.projectId, conversation.id);
      await Promise.all([conversation.taskId ? refreshNativeConversationChoices(conversation.taskId) : refreshNativeProjectConversationChoices(conversation.projectId), refreshArchivedConversations()]);
    } finally {
      setRestoringArchivedConversationId(null);
    }
  }

  const runAfterWorkspaceLeave = useCallback(
    (leave: () => boolean | void | Promise<boolean | void>): Promise<boolean> =>
      new Promise<boolean>((resolve, reject) => {
        requestWorkspaceLeaveRef.current(
          () => {
            Promise.resolve(leave()).then(
              (result) => resolve(result !== false),
              (error: unknown) => reject(error),
            );
          },
          () => resolve(false),
        );
      }),
    [requestWorkspaceLeaveRef],
  );

  /** 慢目录读取不能覆盖用户后来选择的另一条会话。 */
  const nativeConversationSelectionRevision = useRef(0);

  /** 所有入口先沿用当前投影的导航身份，真实会话身份仍用于读取消息。 */
  async function applyNativeConversationSelection(
    conversation: NativeConversationChoice,
    navigation: 'page' | 'preserve',
    presentation?: 'history' | 'interactive',
    destination?: AsyncQuestionNotification | ConversationSearchTarget,
  ): Promise<boolean> {
    /** 此次导航在开始读取前冻结其先后顺序。 */
    const selectionRevision = ++nativeConversationSelectionRevision.current;
    /** 子会话入口恢复所属主页面，不能把右侧会话误当成新的主页面。 */
    let sideQuestion: NativeConversationChoice | undefined;
    if (conversation.sourceConversationId && !conversation.archived) {
      /** 父会话即使未进入当前筛选结果，也按稳定身份读取，不能用标题猜测。 */
      const cachedSource = state.nativeConversationChoices.find((choice) => choice.id === conversation.sourceConversationId && choice.projectId === conversation.projectId);
      const source = cachedSource ?? (await props.nativeConversationClient?.loadNativeConversationChoice(conversation.projectId, conversation.sourceConversationId));
      if (selectionRevision !== nativeConversationSelectionRevision.current) return false;
      if (!source || source.id === conversation.id || source.projectId !== conversation.projectId || source.taskId !== conversation.taskId) throw new Error('侧边栏会话的来源无法读取。');
      /** 只有可进入普通会话页的未归档来源才恢复交互侧栏。 */
      if (!source.archived && !isInternalConversationChoice(source)) {
        sideQuestion = conversation;
        conversation = source;
      }
    }
    /** 项目与任务均已命中本地快照时走零 await 同步路径，点击当帧即可提交切页。 */
    let targetProject = snapshot.projects.find((candidate) => candidate.id === conversation.projectId);
    let task = conversation.taskId ? snapshot.tasks.find((candidate) => candidate.id === conversation.taskId) : undefined;
    if (!targetProject || (conversation.taskId && !task)) {
      /** 自动化会话可能早于项目和任务目录到达，缺失时再并行补读其真实归属。 */
      const [loadedProject, loadedTask] = await Promise.all([
        targetProject ?? props.onLoadProject?.(conversation.projectId) ?? props.commandClient?.loadProject(conversation.projectId),
        conversation.taskId ? (task ?? props.onLoadTask?.(conversation.taskId) ?? props.commandClient?.loadTask(conversation.taskId)) : undefined,
      ]);
      if (selectionRevision !== nativeConversationSelectionRevision.current) return false;
      targetProject = loadedProject;
      task = loadedTask;
    }
    if (!targetProject || targetProject.id !== conversation.projectId) throw new Error('原会话所属项目无法读取。');
    if (conversation.taskId && (!task || task.id !== conversation.taskId || task.projectId !== targetProject.id)) throw new Error('原会话所属任务无法读取。');
    /** 已有推送工作面继续使用稳定导航身份，重复选择不重播切换动画。 */
    const listedConversation = resolveSelectedNativeConversationForProject(state.nativeConversationChoices, conversation.id, conversation.projectId);
    const navigationId = resolveConversationNavigationId(listedConversation ?? conversation);
    /** 原生快照回调可能晚于下一次点击，必须再次核对选择代次。 */
    const applySelection = (): boolean => {
      if (selectionRevision !== nativeConversationSelectionRevision.current) return false;
      /** 两种入口都沿用本地展开状态；点击子会话只更新其所属侧边会话。 */
      const child = sideQuestion ?? state.nativeConversationChoices.find((choice) => choice.sourceConversationId === conversation.id && !choice.archived);
      if (child) restoreSideQuestionWorkspace({ ...conversation, navigationId }, child, Boolean(sideQuestion));
      /** 抽屉等待的身份与实际展示的主会话一致，避免子会话入口一直停留在加载态。 */
      if (sideQuestion && navigation === 'preserve') setSessionDrawerTarget((current) => (current?.conversationId === sideQuestion.id ? { ...current, conversationId: conversation.id, navigationId } : current));
      /** 查看无项目会话也只读取已存在的托管工作区，不创建替代项目。 */
      setSnapshot((current) => (current.projects.some((project) => project.id === targetProject.id) ? current : { ...current, projects: [...current.projects, targetProject] }));
      activeProjectIdRef.current = targetProject.id;
      setProjectDetail(targetProject);
      if (task) mergeTaskRecord(task);
      setTaskDetail(task);
      /** 自动化等入口可先于列表拿到会话；选择前补齐列表事实，页面才能解析实际会话。 */
      // 创建期入口只属于本地工作面，不能写入正式目录或被当作已接纳会话保留。
      if (!listedConversation && !conversation.archived && conversation.id !== conversation.navigationId) {
        if (conversation.taskId) {
          // 已读取的持久会话不能被迟到的列表快照移除。
          nativeConversationChoiceLoadCoordinator.preserveAccepted(conversation);
          setNativeConversationChoicesByTask((current) => ({ ...current, [conversation.taskId!]: upsertTaskConversationChoiceSnapshot(conversation.taskId!, current[conversation.taskId!], conversation) }));
        } else {
          // 项目会话复用已有的快照保护，切换页面后的目录刷新也保留本次选择。
          nativeProjectConversationChoiceLoadCoordinator.preserveAccepted(conversation);
          setNativeConversationChoicesByProject((current) => ({ ...current, [conversation.projectId]: upsertProjectConversationChoiceSnapshot(current[conversation.projectId], conversation) }));
        }
      }
      const resolvedPresentation =
        presentation ?? resolveNativeConversationSelectionPresentation(conversation, nativeConversationRuntimeStates[navigationId] ?? nativeConversationRuntimeStates[conversation.id] ?? conversation.listRuntimeState);
      selectedNativeConversationIdRef.current = navigationId;
      setSelectedNativeConversationId(navigationId);
      setSelectedNativeConversationPresentation(resolvedPresentation);
      setPendingConversationDestination(destination ?? null);
      setFocusedArchivedConversation(conversation.archived ? conversation : null);
      setConversationDraftOpen(false);
      if (conversation.transportKind === 'codex_native') {
        // 原生会话切页时同步清理旧版会话错误状态，避免切页后再触发一轮微任务更新。
        setNativeLegacyMessageLoadState('empty');
        setNativeLegacyMessageError(null);
      }
      if (navigation === 'page') {
        setActiveNavTarget('conversations');
        setActiveProjectSection('sessions');
      }
      return true;
    };
    if (selectedNativeConversationIdRef.current === navigationId) applySelection();
    else await transitionConversation(applySelection);
    if (selectionRevision !== nativeConversationSelectionRevision.current) return false;
    if (conversation.transportKind === 'codex_native') return true;
    const sourceConversationId = conversation.legacySourceConversationId ?? conversation.id;
    if (nativeLegacyMessages[sourceConversationId]?.length) {
      setNativeLegacyMessageLoadState('empty');
      setNativeLegacyMessageError(null);
      return true;
    }
    if (!props.onLoadLegacyConversation) {
      setNativeLegacyMessageLoadState('error');
      setNativeLegacyMessageError('Legacy conversation details are unavailable; no messages can be referenced safely.');
      return true;
    }
    setNativeLegacyMessageLoadState('loading');
    setNativeLegacyMessageError(null);
    try {
      const loaded = await loadLegacyConversationDetail(conversation, props.onLoadLegacyConversation);
      if (selectionRevision !== nativeConversationSelectionRevision.current) return false;
      const detail = loaded.detail;
      setNativeLegacyConversationDetails((current) => ({ ...current, [loaded.sourceConversationId]: detail }));
      if (detail.messages.length === 0) {
        setNativeLegacyMessageLoadState('error');
        setNativeLegacyMessageError('The legacy conversation contains no messages that can be referenced.');
      } else {
        setNativeLegacyMessageLoadState('empty');
      }
    } catch (error) {
      if (selectionRevision !== nativeConversationSelectionRevision.current) return false;
      setNativeLegacyMessageLoadState('error');
      setNativeLegacyMessageError(redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage)));
      recordLocalError('native-legacy-conversation-load', error);
    }
    return true;
  }

  async function selectNativeConversation(
    conversation: NativeConversationChoice,
    navigation: 'page' | 'preserve' = 'page',
    presentation?: 'history' | 'interactive',
    destination?: AsyncQuestionNotification | ConversationSearchTarget,
  ): Promise<boolean> {
    if (isInternalConversationChoice(conversation)) return false;
    if (navigation === 'preserve') return applyNativeConversationSelection(conversation, navigation, presentation);
    return runAfterWorkspaceLeave(() => applyNativeConversationSelection(conversation, navigation, presentation, destination));
  }

  /** 从抽屉或任务入口进入同一会话的完整页面，保留现有的实时呈现方式。 */
  async function openNativeConversationPage(conversation: NativeConversationChoice, destination?: AsyncQuestionNotification | ConversationSearchTarget): Promise<boolean> {
    /** 已打开的会话不因切换展示容器退回历史模式。 */
    const presentation =
      destination && 'providerItemId' in destination
        ? 'interactive'
        : state.selectedNativeConversation?.projectId === conversation.projectId && state.selectedNativeConversation.id === conversation.id
          ? state.selectedNativeConversationPresentation
          : undefined;
    if (!(await selectNativeConversation(conversation, 'page', presentation, destination))) return false;
    setTaskDetailPaneTaskId(undefined);
    setSessionDrawerTarget(undefined);
    setConversationDrawer(undefined);
    if (!props.shellNavigation && typeof window !== 'undefined') {
      window.history.replaceState(null, '', '#project-sessions');
    }
    workspaceScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    return true;
  }

  /** 通知和搜索结果都重新读取会话归属，再进入完整页面。 */
  async function openConversationById(target: { projectId: string; conversationId: string | null } | AsyncQuestionNotification | ConversationSearchTarget): Promise<boolean> {
    /** 目录和正文通过同一会话客户端读取。 */
    const client = props.nativeConversationClient;
    if (!client) throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '会话服务尚未连接。' : 'The conversation service is disconnected.');
    if (!target.conversationId) throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '原会话已不可用。' : 'The original conversation is unavailable.');
    /** 通知查找期间发生的新选择优先。 */
    const revision = ++nativeConversationSelectionRevision.current;
    /** 读取原会话，同时重新确认具体问题尚可答复。 */
    const question = 'providerItemId' in target ? target : undefined;
    const searchTarget = 'source' in target && target.source === 'search' ? target : undefined;
    const [conversation, pendingQuestion] = await Promise.all([
      client.loadNativeConversationChoice(target.projectId, target.conversationId, searchTarget?.source),
      question ? props.commandClient?.loadPendingQuestion(question.id) : undefined,
    ]);
    if (revision !== nativeConversationSelectionRevision.current) return false;
    if (conversation.projectId !== target.projectId || conversation.id !== target.conversationId || isInternalConversationChoice(conversation)) {
      throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '原会话已不可用。' : 'The original conversation is unavailable.');
    }
    if (
      question &&
      (pendingQuestion?.id !== question.id ||
        pendingQuestion.projectId !== question.projectId ||
        pendingQuestion.conversationId !== question.conversationId ||
        pendingQuestion.providerTurnId !== question.providerTurnId ||
        pendingQuestion.providerItemId !== question.providerItemId)
    ) {
      throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '原问题已处理或轮次已结束。' : 'The question was answered or its turn ended.');
    }
    return openNativeConversationPage(conversation, pendingQuestion ?? (conversation.transportKind === 'codex_native' ? searchTarget : undefined));
  }

  /** 任务入口沿用统一的完整会话页跳转。 */
  async function openTaskConversation(taskId: string, conversationId: string): Promise<boolean> {
    /** 工作待办可能先于关联会话列表刷新，按原会话身份补读当前任务。 */
    const conversation =
      nativeConversationChoicesByTask[taskId]?.choices.find((candidate) => candidate.id === conversationId) ?? (await refreshNativeConversationChoices(taskId))?.choices.find((candidate) => candidate.id === conversationId);
    if (!conversation) throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '原会话已不可用。' : 'The original conversation is unavailable.');
    return openNativeConversationPage(conversation);
  }

  async function openTaskConflictAiConversation(taskId: string, conversationId: string): Promise<void> {
    let conversation: NativeConversationChoice | undefined;
    for (let attempt = 0; attempt < 3 && !conversation; attempt += 1) {
      try {
        const choices = await refreshNativeConversationChoices(taskId);
        conversation = choices?.choices.find((candidate) => candidate.id === conversationId);
      } catch {
        // 会话已由启动接口持久化；列表短暂失败不能被伪装成 AI 创建失败。
      }
      if (!conversation && attempt < 2) await new Promise<void>((resolve) => window.setTimeout(resolve, 160));
    }
    const task = snapshot.tasks.find((candidate) => candidate.id === taskId);
    const targetProject = snapshot.projects.find((project) => project.id === (conversation?.projectId ?? task?.projectId));
    const navigated = conversation
      ? await selectNativeConversation(conversation, 'page', 'interactive')
      : await runAfterWorkspaceLeave(() => {
          // 暂时未读到新会话时仍进入正确任务的会话页；后续列表刷新命中后会按 id 自动选中。
          if (targetProject) {
            activeProjectIdRef.current = targetProject.id;
            setProjectDetail(targetProject);
          }
          if (task) setTaskDetail(task);
          selectedNativeConversationIdRef.current = conversationId;
          setSelectedNativeConversationId(conversationId);
          setSelectedNativeConversationPresentation('interactive');
          setConversationDraftOpen(false);
          setActiveNavTarget('conversations');
          setActiveProjectSection('sessions');
        });
    if (!navigated) return;
    setTaskGitMergeTaskId(null);
    setTaskDetailPaneTaskId(undefined);
    setSessionDrawerTarget(undefined);
    setConversationDrawer(undefined);
    if (!props.shellNavigation && typeof window !== 'undefined') window.history.replaceState(null, '', '#project-sessions');
    workspaceScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** 代码交付统一打开已有原生窗口，失败显示真实错误并保留同一入口。 */
  async function openTaskGitDelivery(taskId: string, workspaceId?: string | null): Promise<void> {
    if (!window.zeus?.openTaskGitDeliveryWindow) {
      recordLocalError('task-git-delivery-window-open', new Error(appShellSettings.appLanguage === 'zh-CN' ? '当前环境无法打开代码交付窗口。' : 'The code delivery window is unavailable in this environment.'));
      return;
    }
    await window.zeus.openTaskGitDeliveryWindow({ taskId, workspaceId }).catch((error: unknown) => {
      recordLocalError('task-git-delivery-window-open', error);
    });
  }

  taskGitDeliveryChangedRef.current = (taskId) => {
    // 独立交付窗口、服务端通知和返回内嵌交付页共用同一快照失效入口。
    setTaskGitDeliveryRevision((current) => current + 1);
    void Promise.all([refreshNativeConversationChoices(taskId), refreshOpenTaskEvents(taskId)]).catch((error: unknown) => recordLocalError('task-git-delivery-projection-refresh', error, true));
  };
  taskGitDeliveryConversationRef.current = ({ taskId, conversationId }) => {
    void openTaskConflictAiConversation(taskId, conversationId);
  };
  conversationNotificationRef.current = (target) => {
    void openConversationById(target).catch((error: unknown) => recordLocalError('conversation-notification-open', error));
  };

  /** 顶部与任务状态入口共用抽屉，打开时保留底层工作区。 */
  async function openNativeConversationDrawer(conversation: NativeConversationChoice): Promise<void> {
    if (conversation.projectId !== activeProjectId) return;
    /** 抽屉按稳定导航身份等待正文，兼容普通会话和归档快照。 */
    const navigationId = resolveConversationNavigationId(resolveSelectedNativeConversationForProject(state.nativeConversationChoices, conversation.id, conversation.projectId) ?? conversation);
    setConversationDrawer(undefined);
    setSessionDrawerTarget({ projectId: conversation.projectId, taskId: conversation.taskId ?? undefined, conversationId: conversation.id, navigationId, status: 'opening' });
    if (state.selectedNativeConversation && resolveConversationNavigationId(state.selectedNativeConversation) === navigationId) return;
    await selectNativeConversation(conversation, 'preserve');
  }

  /** 任务状态先定位所属会话，再交给统一抽屉入口。 */
  async function openTaskConversationDrawer(taskId: string, conversationId?: string): Promise<void> {
    /** 未启动任务也打开所属任务的抽屉，不创建虚构会话或触发 AI。 */
    const task = snapshot.tasks.find((candidate) => candidate.id === taskId);
    if (!task || task.projectId !== activeProjectId) return;
    if (!conversationId) {
      setConversationDrawer(undefined);
      setSessionDrawerTarget({ projectId: task.projectId, taskId, status: 'empty' });
      return;
    }
    /** 列表投影包含归档会话的稳定导航身份。 */
    const conversation = projectedTaskConversationChoices[taskId]?.find((candidate) => candidate.id === conversationId || resolveConversationNavigationId(candidate) === conversationId);
    if (!conversation) {
      /** 缺失会话的错误仍限制在原任务所在项目。 */
      const projectId = snapshot.tasks.find((task) => task.id === taskId)?.projectId ?? activeProjectId;
      if (!projectId) return;
      setSessionDrawerTarget({ projectId, taskId, conversationId, navigationId: conversationId, status: 'error' });
      recordLocalError('task-conversation-drawer-open', new Error(`Task conversation ${conversationId} is no longer available in task ${taskId}.`));
      return;
    }
    await openNativeConversationDrawer(conversation);
  }

  async function chooseNativeConversationAttachments(): Promise<NativeConversationAttachment[]> {
    return props.onChooseConversationResources?.() ?? [];
  }

  /** 浏览器迁移失败不撤销已受理的首发，记录错误后继续进入真实会话。 */
  async function adoptConversationBrowser(input: SessionWorkspaceStartInput | ProjectSessionWorkspaceStartInput, choice: NativeConversationChoice): Promise<void> {
    if (!input.browserDraft || !window.zeus?.adoptBrowserDraft) return;
    try {
      const fullWidth = input.browserDraft.readOpenPanelFullWidth?.();
      const snapshot = await window.zeus.adoptBrowserDraft({ sourceConversationId: input.browserDraft.conversationId, conversationId: choice.id, commentIds: input.browserDraft.submission?.commentIds ?? [] });
      if (fullWidth !== undefined && snapshot.tabs.length) {
        rememberBrowserSnapshot(snapshot);
        restoreBrowserWorkspace(choice, fullWidth);
      }
    } catch (error) {
      recordLocalError('conversation-browser-adopt', error);
    }
  }

  /** 保留原始请求身份，展示文字仍由现有错误解释器生成。 */
  function conversationStartFailure(error: unknown, beforeDispatch = false): NativeConversationStartFailure {
    const cause = userFacingErrorCause(error);
    return {
      state: 'failed',
      ...(beforeDispatch ? { beforeDispatch: true } : {}),
      message: redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage)),
      code: cause.code,
      cause,
      traceId: faultReportContext(error).traceId,
      commandDelivery: readCommandDeliveryDiagnostic(error),
    };
  }

  async function startNativeConversation(input: SessionWorkspaceStartInput): Promise<boolean | NativeConversationStartPreparation | NativeConversationStartFailure> {
    /** 创建回执只能接续发起时的导航，不能覆盖之后的会话选择。 */
    const selectionRevision = nativeConversationSelectionRevision.current;
    const client = props.nativeConversationClient;
    if (!client) {
      const message = 'Codex native app-server client is unavailable.';
      return { state: 'failed', message, beforeDispatch: true };
    }
    setNativeConversationChoiceTaskStates((current) => ({ ...current, [input.task.id]: beginNativeConversationChoiceTaskLoad(current[input.task.id]) }));
    if (input.source === 'code_review' && !executionHostSupportsConversationSource(props.executionHostTransition, 'code_review')) {
      try {
        const request = nativeConversationStartEnvelopeManager.prepare(input);
        return {
          state: 'preparing',
          cancel: () => {
            nativeConversationStartEnvelopeManager.discardPending(input.task, request);
            setNativeConversationChoiceTaskStates((current) => ({ ...current, [input.task.id]: completeNativeConversationChoiceTaskLoad(current[input.task.id]) }));
          },
        };
      } catch (error) {
        setNativeConversationChoiceTaskStates((current) => ({ ...current, [input.task.id]: completeNativeConversationChoiceTaskLoad(current[input.task.id]) }));
        return conversationStartFailure(error, true);
      }
    }
    let refreshError: unknown | null = null;
    /** 命令构建完成并交给传输层后，失败仍可能已写入。 */
    let dispatched = false;
    try {
      const result = await startNativeConversationWithDurableAcceptance({
        input,
        envelopeManager: nativeConversationStartEnvelopeManager,
        dispatch: (taskId, request) =>
          client.startNativeConversation(taskId, request, () => {
            dispatched = true;
          }),
        onAccepted: async (choice, displayState) => {
          setNativeConversationStartState(displayState);
          reconcileNativeConversationProjectionStates([choice]);
          await adoptConversationBrowser(input, choice);
          // durable acceptance 到达后必须立即离开创建表单；历史摘要刷新只是 best-effort，
          // 不能把已接受操作重新暴露成使用新 ID 的第二次创建。
          nativeConversationChoiceLoadCoordinator.preserveAccepted(choice);
          setNativeConversationChoicesByTask((current) => {
            const prior = current[input.task.id];
            const choices = [choice, ...(prior?.choices ?? []).filter((candidate) => candidate.id !== choice.id)];
            return {
              ...current,
              [input.task.id]: {
                taskId: input.task.id,
                projectId: input.task.projectId,
                hasHistory: true,
                requiresChoice: choices.length > 1,
                choices,
                items: choices,
              },
            };
          });
          setNativeConversationChoiceTaskStates((current) => ({ ...current, [input.task.id]: completeNativeConversationChoiceTaskLoad(current[input.task.id]) }));
          if (activeProjectIdRef.current !== input.task.projectId || selectionRevision !== nativeConversationSelectionRevision.current) return;
          beginConversationNavigationTrace(choice.projectId, choice.id);
          setSelectedNativeConversationId(choice.id);
          setSelectedNativeConversationPresentation('interactive');
          setConversationDraftOpen(false);
          const task = snapshot.tasks.find((candidate) => candidate.id === input.task.id);
          if (task) setTaskDetail(task);
        },
        refresh: refreshNativeConversationChoices,
      });
      refreshError = result.refreshError;
    } catch (error) {
      if (input.source === 'code_review') {
        setNativeConversationChoiceTaskStates((current) => ({ ...current, [input.task.id]: completeNativeConversationChoiceTaskLoad(current[input.task.id]) }));
        return conversationStartFailure(error, !dispatched);
      }
      if (isDefinitiveNativeConversationStartRejection(error)) {
        const rejectedRequest = nativeConversationStartEnvelopeManager.pending(input.task);
        if (rejectedRequest) nativeConversationStartEnvelopeManager.discardPending(input.task, rejectedRequest);
      }
      setNativeConversationChoiceTaskStates((current) => ({
        ...current,
        [input.task.id]: completeNativeConversationChoiceTaskLoad(current[input.task.id]),
      }));
      return conversationStartFailure(error, !dispatched);
    }
    if (refreshError && !isLocalNetworkOffline(refreshError)) {
      setNativeConversationChoiceTaskStates((current) => ({
        ...current,
        [input.task.id]: failNativeConversationChoiceTaskLoad(current[input.task.id], 'Conversation started. History refresh will retry later.'),
      }));
      recordLocalError('native-conversation-choice-refresh', refreshError, true);
    }
    return true;
  }

  async function startProjectConversation(input: ProjectSessionWorkspaceStartInput): Promise<boolean | NativeConversationStartFailure> {
    /** 创建回执只能接续发起时的导航，不能覆盖之后的会话选择。 */
    const selectionRevision = nativeConversationSelectionRevision.current;
    const client = props.nativeConversationClient;
    const projectId = input.owner.projectId;
    if (!client) {
      return { state: 'failed', message: 'Project conversation client is unavailable.', beforeDispatch: true };
    }
    setNativeConversationChoiceProjectStates((current) => ({ ...current, [projectId]: beginNativeConversationChoiceTaskLoad(current[projectId]) }));
    let refreshError: unknown | null = null;
    /** 命令构建完成并交给传输层后，失败仍可能已写入。 */
    let dispatched = false;
    /** 回执中的真实归属决定列表写入和后续刷新。 */
    let acceptedTaskId: string | null = null;
    try {
      const result = await startProjectConversationWithDurableAcceptance({
        input,
        envelopeManager: projectConversationStartEnvelopeManager,
        dispatch: (acceptedProjectId, request) =>
          client.startProjectConversation(acceptedProjectId, request, () => {
            dispatched = true;
          }),
        onAccepted: async (choice, displayState) => {
          setNativeConversationStartState(displayState);
          reconcileNativeConversationProjectionStates([choice]);
          await adoptConversationBrowser(input, choice);
          acceptedTaskId = choice.taskId;
          if (choice.taskId) {
            nativeConversationChoiceLoadCoordinator.preserveAccepted(choice);
            setNativeConversationChoicesByTask((current) => ({ ...current, [choice.taskId!]: upsertTaskConversationChoiceSnapshot(choice.taskId!, current[choice.taskId!], choice) }));
            void props
              .onLoadTask?.(choice.taskId)
              .then(mergeTaskRecord)
              .catch((error: unknown) => recordRealtimeSynchronizationError('new-conversation-task-refresh', error));
          } else {
            nativeProjectConversationChoiceLoadCoordinator.preserveAccepted(choice);
            setNativeConversationChoicesByProject((current) => ({ ...current, [projectId]: upsertProjectConversationChoiceSnapshot(current[projectId], choice) }));
          }
          setNativeConversationChoiceProjectStates((current) => ({ ...current, [projectId]: completeNativeConversationChoiceTaskLoad(current[projectId]) }));
          // 迟到回执继续更新目录，但不覆盖用户之后选择的项目、会话或新草稿。
          if (activeProjectIdRef.current !== projectId || selectionRevision !== nativeConversationSelectionRevision.current) return;
          beginConversationNavigationTrace(choice.projectId, choice.id);
          setTaskDetail(undefined);
          setSelectedNativeConversationId(choice.id);
          setSelectedNativeConversationPresentation('interactive');
          setConversationDraftOpen(false);
        },
        refresh: async (acceptedProjectId) => {
          if (acceptedTaskId) await refreshNativeConversationChoices(acceptedTaskId);
          else await refreshNativeProjectConversationChoices(acceptedProjectId);
        },
      });
      refreshError = result.refreshError;
    } catch (error) {
      setNativeConversationChoiceProjectStates((current) => ({
        ...current,
        [projectId]: completeNativeConversationChoiceTaskLoad(current[projectId]),
      }));
      return conversationStartFailure(error, !dispatched);
    }
    if (refreshError && !isLocalNetworkOffline(refreshError)) {
      setNativeConversationChoiceProjectStates((current) => ({
        ...current,
        [projectId]: failNativeConversationChoiceTaskLoad(current[projectId], 'Conversation started. History refresh will retry later.'),
      }));
      recordLocalError('project-conversation-choice-refresh', refreshError, true);
    }
    return true;
  }

  const temporaryWorkspacePending = useRef<Promise<ProjectRecord> | null>(null);
  async function ensureTemporaryWorkspace(): Promise<ProjectRecord> {
    const existing = snapshot.projects.find((project) => project.id === temporaryWorkspaceId);
    if (existing) return existing;
    if (temporaryWorkspacePending.current) return temporaryWorkspacePending.current;
    const create = props.onCreateCurrentProject;
    if (!create) throw new Error('当前无法启动临时会话。');
    setActionState('creating-project');
    const pending = create({ name: '临时会话', localPath: '', temporary: true }).then((nextSnapshot) => {
      const workspace = nextSnapshot.projects.find((project) => project.id === temporaryWorkspaceId);
      if (!workspace) throw new Error('临时会话目录未能创建。');
      setSnapshot(nextSnapshot);
      return workspace;
    });
    temporaryWorkspacePending.current = pending;
    try {
      return await pending;
    } finally {
      temporaryWorkspacePending.current = null;
      setActionState('idle');
    }
  }

  const prepareNewConversationDraft = (temporary = false): void => {
    void runAfterWorkspaceLeave(async () => {
      if (temporary || !activeProjectIdRef.current) {
        const workspace = await ensureTemporaryWorkspace();
        activeProjectIdRef.current = workspace.id;
        setProjectDetail(workspace);
      }
      nativeConversationSelectionRevision.current += 1;
      resetProjectCreateDialog();
      // 新对话只是本地会话草稿入口，不能复用任务创建接口，否则会误生成 ZEU 编号的正式任务。
      // 离开任务页时不改状态筛选，返回后继续使用当前项目最后一次显式选择。
      setActiveNavTarget('conversations');
      setActiveProjectSection('sessions');
      setConversationDraftOpen(true);
      setSelectedNativeConversationPresentation('interactive');
      setNewConversationFocusRequest((current) => current + 1);
      setSelectedNativeConversationId(null);
      setFocusedArchivedConversation(null);
      setConversationDrawer(undefined);
      setTaskDetailPaneTaskId(undefined);
      setTaskSearchQuery('');
      setTaskTagFilter('');
      setTaskDetail(undefined);
      if (!props.shellNavigation && typeof window !== 'undefined') {
        window.history.replaceState(null, '', '#project-sessions');
      }
      workspaceScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch((error: unknown) => {
      if (!isLocalNetworkOffline(error)) recordLocalError('temporary-conversation-start', error);
    });
  };

  const selectNewConversationProject = async (projectId: string): Promise<void> => {
    let project = snapshot.projects.find((candidate) => candidate.id === projectId);
    if (!project && projectId === temporaryWorkspaceId) {
      try {
        project = await ensureTemporaryWorkspace();
      } catch (error) {
        if (!isLocalNetworkOffline(error)) recordLocalError('temporary-conversation-start', error);
        return;
      }
    }
    if (!project || project.id === activeProjectIdRef.current) return;
    nativeConversationSelectionRevision.current += 1;
    // 新会话项目选择与全局当前项目使用同一事实；只切换执行上下文，不卸载 composer，保留未发送文字和附件。
    activeProjectIdRef.current = project.id;
    setProjectDetail(project);
    setTaskDetail(undefined);
    setTaskDetailPaneTaskId(undefined);
    setSelectedNativeConversationId(null);
    setSelectedNativeConversationPresentation('interactive');
    setFocusedArchivedConversation(null);
    setConversationDrawer(undefined);
    setConversationDraftOpen(true);
    setActiveNavTarget('conversations');
    setActiveProjectSection('sessions');
    if (!props.shellNavigation && typeof window !== 'undefined') window.history.replaceState(null, '', '#project-sessions');
  };

  const executeNewConversationProjectGit = useCallback(
    async (projectId: string, repositoryId: string, action: ProjectGitAction): Promise<ProjectGitActionResponse> => {
      const client = props.nativeConversationClient;
      if (!client) throw new Error('Project Git actions are unavailable.');
      if (action.type === 'checkout' || action.type === 'create_branch') {
        const unsafeStates = new Set<ConversationTreeRuntimeState>(['connecting', 'reconnecting', 'paused', 'queued', 'streaming', 'pending_approval', 'pending_user_input']);
        let conversations: NativeConversationChoice[];
        try {
          conversations = (await client.loadProjectConversationChoices(projectId)).choices;
        } catch {
          // 分支切换前必须拿到项目会话的当前事实；无法确认时保持原分支，避免与后台写入并发。
          throw new Error('暂时无法确认项目会话状态，请稍后重试分支切换。');
        }
        const activeConversation = conversations.find((conversation) => {
          const runtimeState = nativeConversationRuntimeStates[conversation.id] ?? conversationTreeRuntimeStateFromConversation(conversation);
          return unsafeStates.has(runtimeState);
        });
        if (activeConversation) {
          throw new Error('项目中仍有会话可能写入当前工作目录，请先等待会话结束或停止会话后再切换分支。');
        }
      }
      return client.executeProjectGitAction(projectId, repositoryId, action);
    },
    [nativeConversationRuntimeStates, props.nativeConversationClient],
  );

  useEffect(() => {
    const unsubscribe = window.zeus?.onNativeNewConversation?.(() => prepareNewConversationDraft());
    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, [prepareNewConversationDraft]);

  function closeTaskGitReview(): void {
    const closedTaskId = taskGitReviewState?.taskId ?? null;
    setTaskGitReviewState(null);
    if (closedTaskId) {
      setTaskGitDeliveryRevision((current) => current + 1);
      void refreshNativeConversationChoices(closedTaskId);
      refreshOpenTaskEvents(closedTaskId);
    }
  }

  /** 复用清理确认框；批量操作携带本批待变更任务数，单任务透传服务端阻塞事实。 */
  function requestTaskTerminalCleanupConfirmation(statusLabel: string, taskCount?: number, details?: WorktreeCleanupConfirmation): Promise<boolean> {
    return new Promise((resolve) => setTaskTerminalCleanupConfirmation({ statusLabel, taskCount, details, resolve }));
  }

  function resolveTaskTerminalCleanupConfirmation(confirmed: boolean): void {
    const pending = taskTerminalCleanupConfirmation;
    if (!pending) return;
    setTaskTerminalCleanupConfirmation(null);
    pending.resolve(confirmed);
  }

  /** 状态加载反馈覆盖排队、终态确认与保存刷新，并在所有退出路径释放。 */
  async function updateTaskManagementStatus(
    taskId: string,
    status: TaskManagementStatus,
    options: {
      expectedUpdatedAt?: string;
      reopenConversationId?: string;
      /** 本次批量操作已经取得清理确认。 */
      confirmWorktreeCleanup?: boolean;
      /** 会话行保留到归档回执，并在原处显示等待和失败。 */
      feedbackInConversationRow?: boolean;
    } = {},
  ): Promise<TaskEditResult | undefined> {
    /** 会话和列表的状态下拉以目录快照为准，详情编辑以传入的版本为准。 */
    const snapshotTask = snapshot.tasks.find((task) => task.id === taskId);
    const currentTask = (options.expectedUpdatedAt === undefined ? snapshotTask : undefined) ?? (taskDetail?.id === taskId ? taskDetail : undefined) ?? snapshotTask;
    // 前一次写入未结束时，改回原状态也必须排队，不能当作无变化丢弃。
    if (!props.onUpdateTaskManagementStatus || !currentTask || (resolveTaskManagementStatus(currentTask) === status && !options.reopenConversationId && !taskMutationQueuesRef.current.has(taskId))) return;
    /** 每次选择持有独立身份，较早的请求结束不能清除较晚选择的加载反馈。 */
    const pending = { status };
    setPendingTaskStatuses((current) => ({ ...current, [taskId]: pending }));
    const updateManagementStatus = props.onUpdateTaskManagementStatus;
    const projectStatusConfig = resolveTaskManagementStatusConfig(appShellSettings);
    const statusLabel = formatConfiguredTaskManagementStatus(status, projectStatusConfig, appShellSettings.appLanguage);
    const terminalStatus = status === projectStatusConfig.roles.completedStatusId || status === projectStatusConfig.roles.cancelledStatusId;
    /** 只有使用乐观状态的入口负责清理该状态。 */
    const clearOptimisticTerminalStatus = (): void => {
      if (options.feedbackInConversationRow) return;
      setOptimisticTerminalTaskStatuses((current) => {
        if (!(taskId in current)) return current;
        const next = { ...current };
        delete next[taskId];
        return next;
      });
    };
    if (terminalStatus && !options.feedbackInConversationRow) setOptimisticTerminalTaskStatuses((current) => (current[taskId] === status ? current : { ...current, [taskId]: status }));
    return enqueueTaskMutation<TaskEditResult | undefined>(taskId, async () => {
      /** 保存和终态清理确认使用提交前核对的同一任务版本。 */
      let expectedUpdatedAt = resolveTaskMutationVersion(taskId, options.expectedUpdatedAt ?? currentTask.updatedAt ?? '');
      setActionState('updating-task');
      try {
        /** 状态下拉直接提交，先补齐后台启动可能已更新的执行状态版本。 */
        if (options.expectedUpdatedAt === undefined && props.onLoadTask) {
          /** Core 已保存的最新任务和版本。 */
          const latest = await props.onLoadTask(taskId);
          if (latest.updatedAt && latest.updatedAt !== expectedUpdatedAt) {
            mergeTaskRecord(latest);
            if (latest.projectId !== currentTask.projectId || latest.status === currentTask.status || resolveTaskManagementStatus(latest) !== resolveTaskManagementStatus(currentTask)) {
              clearOptimisticTerminalStatus();
              setActionState('idle');
              return { kind: 'conflict', latest };
            }
            expectedUpdatedAt = latest.updatedAt;
          }
        }
        let nextSnapshot: WorkspaceSnapshot;
        try {
          nextSnapshot = await updateManagementStatus(taskId, status, expectedUpdatedAt, options.confirmWorktreeCleanup, options.reopenConversationId);
        } catch (error) {
          if (!(terminalStatus && options.confirmWorktreeCleanup !== true && error instanceof ZeusApiError && error.error === 'ZEUS_TASK_WORKTREE_CLEANUP_CONFIRMATION_REQUIRED')) throw error;
          const confirmed = await requestTaskTerminalCleanupConfirmation(statusLabel, undefined, error.cleanupConfirmation);
          if (!confirmed) {
            clearOptimisticTerminalStatus();
            setActionState('idle');
            return undefined;
          }
          nextSnapshot = await updateManagementStatus(taskId, status, expectedUpdatedAt, true, options.reopenConversationId);
        }
        const updatedTask = applyTaskMutationSnapshot(nextSnapshot, taskId);
        recordTaskMutationVersion(taskId, expectedUpdatedAt, updatedTask.updatedAt);
        refreshOpenTaskEvents(taskId);
        const reopeningTask =
          (resolveTaskManagementStatus(currentTask) === projectStatusConfig.roles.completedStatusId || resolveTaskManagementStatus(currentTask) === projectStatusConfig.roles.cancelledStatusId) &&
          status !== projectStatusConfig.roles.completedStatusId &&
          status !== projectStatusConfig.roles.cancelledStatusId;
        if (reopeningTask || options.reopenConversationId) {
          await Promise.all([refreshNativeConversationChoices(taskId), refreshArchivedConversations()]);
          setFocusedArchivedConversation(null);
        }
        clearOptimisticTerminalStatus();
        setActionState('idle');
        return { kind: 'updated', task: updatedTask };
      } catch (error) {
        if (options.feedbackInConversationRow) setActionState('idle');
        if (error instanceof ZeusApiError && error.error === 'ZEUS_TASK_EDIT_CONFLICT') {
          const latest = await loadLatestTaskAfterConflict(taskId);
          if (latest) {
            clearOptimisticTerminalStatus();
            setActionState('idle');
            return { kind: 'conflict', latest };
          }
        }
        clearOptimisticTerminalStatus();
        if (!options.feedbackInConversationRow) recordLocalError('task-management-status-update', error);
        throw error;
      }
    }).finally(() => {
      setPendingTaskStatuses((current) => {
        if (current[taskId] !== pending) return current;
        /** 只移除当前请求，保留其他任务和后续选择的反馈。 */
        const next = { ...current };
        delete next[taskId];
        return next;
      });
    });
  }

  /** 终态任务与指定会话一起恢复；已打开的任务保留当前状态，只恢复会话。 */
  async function reopenTaskFromConversation(taskId: string, conversationId: string): Promise<void> {
    const task = (taskDetail?.id === taskId ? taskDetail : undefined) ?? snapshot.tasks.find((candidate) => candidate.id === taskId);
    if (!task) return;
    const statusConfig = resolveTaskManagementStatusConfig(appShellSettings);
    setTaskConversationReopenState({ conversationId, status: 'busy' });
    try {
      /** 已在开发中的任务恢复会话时不重置管理状态。 */
      const currentStatus = resolveTaskManagementStatus(task);
      /** 只有终态需要重新打开任务。 */
      const terminal = currentStatus === statusConfig.roles.completedStatusId || currentStatus === statusConfig.roles.cancelledStatusId;
      const result = await updateTaskManagementStatus(taskId, terminal ? statusConfig.roles.defaultStatusId : currentStatus, {
        expectedUpdatedAt: task.updatedAt,
        reopenConversationId: conversationId,
      });
      if (!result || result.kind === 'conflict') {
        setTaskConversationReopenState({
          conversationId,
          status: 'error',
          error: appShellSettings.appLanguage === 'zh-CN' ? '任务已在其他位置更新，请刷新详情后重试。' : 'The task changed elsewhere. Refresh its details and try again.',
        });
        return;
      }
      setTaskConversationReopenState(undefined);
      setFocusedArchivedConversation(null);
    } catch (error) {
      setTaskConversationReopenState({ conversationId, status: 'error', error: redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage)) });
    }
  }

  /** 点击后立即打开弹窗并异步读取完整资料；只有用户再次确认才会创建会话或执行任务。 */
  async function openTaskModelPush(taskId: string, stage?: TaskStageRecord): Promise<void> {
    // 同一任务重复点击只唤回已打开的系统窗口，不覆盖补充说明和附件。
    if (taskModelPushTaskId === taskId && focusTaskPushWindow() && !stage) return;
    /** 当前任务及客户端属于同一次入口操作。 */
    const task = snapshot.tasks.find((candidate) => candidate.id === taskId);
    const client = props.nativeConversationClient;
    if (!task || taskModelPushPendingByTaskRef.current[task.id]?.status === 'submitting') return;
    if (taskModelPushEntryRef.current?.taskId === taskId && taskModelPushEntryRef.current.pending && isTaskModelPushOriginCurrent(taskModelPushEntryRef.current.origin, taskModelPushNavigationRef.current)) return;
    /** 同步登记请求，覆盖同一事件周期内的重复点击。 */
    const entry = { taskId, stage, origin: taskModelPushNavigationRef.current, pending: true };
    taskModelPushEntryRef.current = entry;
    const request = ++taskModelPushCapabilityRequestRef.current;
    setTaskModelPushEntry('checking');
    const remembered = readTaskModelPushPreferences(browserNativeConversationStartStorage(), task.projectId);
    /** 复用项目已预读的模型目录，首帧不等待账号、附件和 Git 检查。 */
    const runtimeCapabilities = client ? readCachedCodexConversationCapabilities(client, task.projectId) : null;
    /** 初始化沿用同一套偏好与能力规则，不建立第二份默认模型逻辑。 */
    const initialForm = resolveTaskModelPushInitialForm(runtimeCapabilities ?? { models: [], preferredModel: null }, remembered, readSkillWorkflowDefault('task_push'));
    setTaskModelPushTaskId(task.id);
    setTaskModelPushCapabilities(null);
    setTaskModelPushRuntimeCapabilities(runtimeCapabilities);
    setTaskModelPushForm({
      ...initialForm,
      ...(stage ? { stageId: stage.id } : {}),
      model: stage?.modelRef ?? initialForm.model,
      effort: stage?.effort ?? initialForm.effort,
      serviceTier: stage?.serviceTier ? { type: 'catalog', id: stage.serviceTier } : initialForm.serviceTier,
      serviceTierDowngraded: stage?.serviceTier ? false : initialForm.serviceTierDowngraded,
      workMode: stage?.workMode ?? remembered?.workMode ?? 'default',
      permissionMode: stage?.permissionMode ?? remembered?.permissionMode ?? 'read-only',
    });
    setTaskModelPushStatus('loading');
    setTaskModelPushRefreshingRepositoryId(null);
    setTaskModelPushError(null);
    taskModelPushEnvelopeRef.current.delete(task.id);
    try {
      if (!client) throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '本地服务暂不可用，请重新加载。' : 'The local service is unavailable. Reload and try again.');
      await loadTaskModelPushCapabilities(task, request, entry.origin);
    } catch (error) {
      if (!isTaskModelPushRequestCurrent(request, entry.origin)) return;
      entry.pending = false;
      setTaskModelPushEntry('error');
      setTaskModelPushStatus('error');
      setTaskModelPushError(redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage)));
    }
  }

  /** 请求代次与当前工作面同时匹配时，才允许异步结果改变页面。 */
  function isTaskModelPushRequestCurrent(request: number, origin: TaskModelPushNavigationTarget): boolean {
    return request === taskModelPushCapabilityRequestRef.current && isTaskModelPushOriginCurrent(origin, taskModelPushNavigationRef.current);
  }

  /** 首次加载失败后按原任务阶段重试，不丢失阶段模型或权限。 */
  function retryTaskModelPushEntry(): void {
    /** 重试信息只在当前任务入口期间有效。 */
    const entry = taskModelPushEntryRef.current;
    if (entry && isTaskModelPushOriginCurrent(entry.origin, taskModelPushNavigationRef.current)) void openTaskModelPush(entry.taskId, entry.stage);
  }

  /** 完整资料共用一条加载路径，接入返回时保留原表单与附件。 */
  async function loadTaskModelPushCapabilities(task: TaskRecord, request: number, origin: TaskModelPushNavigationTarget, reference?: string | null): Promise<void> {
    const catalogGeneration = modelCatalogGeneration();
    /** 能力读取不再加载项目偏好，不会准备工作区或创建会话。 */
    const client = props.nativeConversationClient;
    if (!client) throw new Error('ZEUS_MODEL_UNAVAILABLE');
    /** 首次预读尚未完成时，模型与完整任务资料并行到达；后者始终拥有最终快照。 */
    let taskCapabilitiesResolved = false;
    void preloadCodexConversationCapabilities(client, task.projectId)
      .then((runtimeCapabilities) => {
        if (!runtimeCapabilities || taskCapabilitiesResolved || catalogGeneration !== modelCatalogGeneration() || !isTaskModelPushRequestCurrent(request, origin)) return;
        setTaskModelPushRuntimeCapabilities(runtimeCapabilities);
        setTaskModelPushForm((current) => {
          if (current.stageId) return current;
          /** 只补齐模型配置，不覆盖用户正在填写的补充内容、附件或仓库选择。 */
          const normalized = resolveTaskModelPushInitialForm(runtimeCapabilities, current, current.skillId);
          return { ...current, model: normalized.model, effort: normalized.effort, serviceTier: normalized.serviceTier, serviceTierDowngraded: normalized.serviceTierDowngraded };
        });
      })
      .catch((error: unknown) => {
        if (!taskCapabilitiesResolved && isTaskModelPushRequestCurrent(request, origin)) recordBackgroundSynchronizationError('task-push-model-preload', error);
      });
    const rawCapabilities = await client.loadCodexTaskPushCapabilities(task.projectId, task.id);
    taskCapabilitiesResolved = true;
    if (!isTaskModelPushRequestCurrent(request, origin)) return;
    /** 仓库查询可能比账号恢复慢，仅在目录已更新时补读模型和首选项。 */
    const updatedCatalog = catalogGeneration !== modelCatalogGeneration() ? await refreshCodexConversationCapabilities(client, task.projectId) : null;
    if (!isTaskModelPushRequestCurrent(request, origin)) return;
    const capabilities = normalizeTaskModelPushCapabilities(updatedCatalog ? { ...rawCapabilities, models: updatedCatalog.models, preferredModel: updatedCatalog.preferredModel } : rawCapabilities);
    if (!updatedCatalog) cacheCodexConversationCapabilities(client, capabilities, catalogGeneration);
    setTaskModelPushRuntimeCapabilities(capabilities);
    /** 首次加载只根据同一份完整快照选择下一工作面，不再发起独立模型预检。 */
    const destination = resolveTaskModelPushEntry(capabilities, capabilities.hasConfiguredProvider);
    if (reference === undefined && destination !== 'confirmation') {
      setTaskModelPushEntry(destination);
      setTaskModelPushStatus('ready');
      return;
    }
    /** Codex 登录优先保留当前 Codex 模型；供应商选择使用用户明确选中的引用。 */
    const previousModel = resolveModelCapability(capabilities.models, taskModelPushForm.model);
    const selected =
      reference === undefined
        ? undefined
        : reference
          ? resolveModelCapability(capabilities.models, reference)
          : previousModel?.sourceId === 'codex' && previousModel.available !== false
            ? previousModel
            : capabilities.models.find((model) => model.sourceId === 'codex' && model.available !== false);
    if (reference !== undefined && (!selected || selected.available === false)) throw new Error('ZEUS_MODEL_UNAVAILABLE');
    setTaskModelPushCapabilities(capabilities);
    setTaskModelPushForm((current) => {
      /** 接入不同模型时恢复它自己的项目记忆；同模型刷新不覆盖正在编辑的表单。 */
      const selectedForm = selected && !current.stageId && resolveModelCapability(capabilities.models, current.model)?.id !== selected.id ? selectTaskModelPushModel(current, capabilities.models, task.projectId, selected.id) : current;
      const normalized = resolveTaskModelPushInitialForm(
        capabilities,
        {
          model: selectedForm.stageId ? selectedForm.model : (selected?.id ?? selectedForm.model),
          effort: selectedForm.effort,
          serviceTier: selectedForm.serviceTier,
          workMode: selectedForm.workMode,
          permissionMode: selectedForm.permissionMode,
          ...(selectedForm.workspaceModeSelected ? { workspaceMode: selectedForm.workspaceMode } : {}),
        },
        selectedForm.skillId,
      );
      return reconcileTaskPushRepositories(
        {
          ...selectedForm,
          model: normalized.model,
          effort: normalized.effort,
          serviceTier: normalized.serviceTier,
          serviceTierDowngraded: normalized.serviceTierDowngraded,
          environmentId: current.environmentId || normalized.environmentId,
          ...(current.stageId ? { stageId: current.stageId } : {}),
          ...(current.stageId
            ? {
                model: current.model,
                effort: current.effort,
                serviceTier: current.serviceTier,
                serviceTierDowngraded: false,
                workMode: current.workMode,
                permissionMode: current.permissionMode,
              }
            : {}),
          supplementalInfo: current.supplementalInfo,
          supplementalAttachments: current.supplementalAttachments,
        },
        capabilities,
      );
    });
    setTaskModelPushStatus('ready');
    setTaskModelPushEntry('confirmation');
  }

  /** 重新加载完整能力；接入完成才预选明确指定的模型，两者都不发送。 */
  async function refreshTaskModelPushModels(reference?: string | null): Promise<void> {
    /** 请求身份覆盖关闭、切换项目和打开另一任务。 */
    const task = snapshot.tasks.find((candidate) => candidate.id === taskModelPushTaskId);
    const client = props.nativeConversationClient;
    if (!task || !client) throw new Error('ZEUS_MODEL_UNAVAILABLE');
    const request = ++taskModelPushCapabilityRequestRef.current;
    const origin = taskModelPushNavigationRef.current;
    setTaskModelPushStatus('loading');
    setTaskModelPushError(null);
    try {
      /** 完整任务能力包含最新账号与模型目录，不再重复请求会话能力。 */
      await loadTaskModelPushCapabilities(task, request, origin, reference);
    } catch (error) {
      if (!isTaskModelPushRequestCurrent(request, origin)) return;
      setTaskModelPushStatus('error');
      setTaskModelPushError(redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage)));
      throw error;
    }
  }

  function closeTaskModelPush(): void {
    if (taskModelPushStatus === 'submitting') return;
    taskModelPushEntryRef.current = null;
    setTaskModelPushEntry('confirmation');
    taskModelPushCapabilityRequestRef.current += 1;
    if (taskModelPushTaskId) taskModelPushEnvelopeRef.current.delete(taskModelPushTaskId);
    setTaskModelPushTaskId(null);
    setTaskModelPushCapabilities(null);
    setTaskModelPushRuntimeCapabilities(null);
    setTaskModelPushRefreshingRepositoryId(null);
    setTaskModelPushError(null);
  }

  async function refreshTaskModelPushRepository(repositoryId: string): Promise<void> {
    const task = snapshot.tasks.find((candidate) => candidate.id === taskModelPushTaskId);
    const client = props.nativeConversationClient;
    if (!task || !client || !taskModelPushCapabilities || taskModelPushRefreshingRepositoryId) return;
    const requestVersion = taskModelPushCapabilityRequestRef.current;
    setTaskModelPushRefreshingRepositoryId(repositoryId);
    setTaskModelPushError(null);
    try {
      const repository = await client.refreshTaskPushRepositoryRemote(task.projectId, task.id, repositoryId);
      if (taskModelPushCapabilityRequestRef.current !== requestVersion) return;
      setTaskModelPushCapabilities((current) => {
        if (!current || current.taskId !== task.id) return current;
        const primary = current.git.primaryWorkspacePath === repository.localPath;
        return {
          ...current,
          // 单仓远端刷新只更新远端引用，保留全仓已统一的建议分支名与本地任务分支列表。
          repositories: current.repositories.map((candidate) => (candidate.id === repository.id ? { ...candidate, ...repository, suggestedBranchName: candidate.suggestedBranchName } : candidate)),
          git: primary
            ? {
                ...current.git,
                primaryBranch: repository.branch,
                primaryHeadSha: repository.headSha,
                primaryClean: repository.clean,
                defaultRemoteName: repository.defaultRemoteName,
                sourceRefs: repository.sourceRefs,
              }
            : current.git,
        };
      });
      setTaskModelPushForm((current) => {
        const selection = current.repositorySelections[repository.id];
        if (!selection || repository.sourceRefs.some((source) => source.ref === selection.sourceRef)) return current;
        return {
          ...current,
          repositorySelectionNeedsReview: true,
          repositorySelections: {
            ...current.repositorySelections,
            [repository.id]: { ...selection, sourceRef: '', includeLocalChanges: false },
          },
        };
      });
    } catch (error) {
      if (taskModelPushCapabilityRequestRef.current !== requestVersion) return;
      setTaskModelPushError(redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage)));
    } finally {
      if (taskModelPushCapabilityRequestRef.current === requestVersion) setTaskModelPushRefreshingRepositoryId(null);
    }
  }

  function submitTaskModelPush(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const task = snapshot.tasks.find((candidate) => candidate.id === taskModelPushTaskId);
    const client = props.nativeConversationClient;
    const capabilities = taskModelPushCapabilities;
    const form = taskModelPushForm;
    if (!task || !client || !capabilities || taskModelPushStatus === 'submitting' || taskModelPushDispatchingTaskIdsRef.current.has(task.id)) return;
    if (form.workspaceMode === 'worktree' && form.taskBranchMode === 'create' && (!capabilities.repositoryDiscovery.completedAt || form.repositorySelectionNeedsReview)) return;
    const runtimeAccount = taskModelPushRuntimeCapabilities?.projectId === capabilities.projectId ? taskModelPushRuntimeCapabilities.codexAccount : null;
    proceedTaskModelPush(task, runtimeAccount ? { ...capabilities, codexAccount: runtimeAccount } : capabilities, form);
  }

  function proceedTaskModelPush(task: TaskRecord, capabilities: CodexTaskPushCapabilities, form: TaskModelPushForm): void {
    const selectedModel = resolveTaskModelPushCapability(capabilities, form.model);
    if (selectedModel?.agentKind !== 'pi' && selectedModel?.sourceId === 'codex' && capabilities.codexAccount.requiresOpenaiAuth && !capabilities.codexAccount.signedIn) {
      window.dispatchEvent(new CustomEvent(modelSetupRequestedEvent, { detail: 'codex' }));
      return;
    }
    continueTaskModelPush(task, capabilities, form);
  }

  function continueTaskModelPush(task: TaskRecord, capabilities: CodexTaskPushCapabilities, form: TaskModelPushForm): void {
    if (taskModelPushDispatchingTaskIdsRef.current.has(task.id)) return;
    capabilities = normalizeTaskModelPushCapabilities(capabilities);
    const previousPending = taskModelPushPendingByTaskRef.current[task.id];
    /** 只有从明确拒绝的原推送重新确认时，才把原输入交给新请求。 */
    const recovery = previousPending?.contextRefreshRequired && previousPending.request.idempotencyKey === taskModelPushEntryRef.current?.recoveryRequestId && !taskModelPushHasRealChoice(previousPending) ? previousPending : undefined;
    let prepared: { pending: TrackedTaskModelPushState } | null = null;
    try {
      const selectedModel = resolveTaskModelPushCapability(capabilities, form.model);
      if (!selectedModel) {
        throw new Error(appShellSettings.appLanguage === 'zh-CN' ? '所选模型来源不明确或已经不可用，请重新选择模型后重试。' : 'The selected model source is ambiguous or unavailable. Select the model again and retry.');
      }
      const normalizedForm = selectedModel.id === form.model ? form : { ...form, model: selectedModel.id };
      /** 请求与待创建首条消息使用同一个已选备注快照。 */
      const selectedNote = normalizedForm.includeNote ? capabilities.currentNote : undefined;
      const supportedEfforts = selectedModel.supportedReasoningEfforts;
      if (supportedEfforts.length > 0 && !supportedEfforts.includes(normalizedForm.effort)) {
        throw new Error(
          appShellSettings.appLanguage === 'zh-CN'
            ? `所选模型不接受推理强度 ${normalizedForm.effort || '空值'}，请重新选择后再推送。`
            : `The selected model does not accept reasoning effort ${normalizedForm.effort || '(empty)'}. Select it again before pushing.`,
        );
      }
      // 本次明确确认的选项立即按项目保存，后续异步回执不能覆盖更新的选择。
      writeTaskModelPushPreferences(browserNativeConversationStartStorage(), task.projectId, normalizedForm);
      const fingerprint = JSON.stringify({
        taskId: task.id,
        projectId: task.projectId,
        taskContextRevision: capabilities.taskContextRevision,
        noteRevision: selectedNote?.revision,
        repositoryRevision: capabilities.repositoryRevision,
        form: normalizedForm,
      });
      const persistedEnvelope = taskModelPushEnvelopeRef.current.get(task.id);
      const request: StartTaskModelPushRequest =
        persistedEnvelope?.fingerprint === fingerprint
          ? persistedEnvelope.request
          : {
              agentKind: selectedModel.agentKind ?? 'codex',
              mode: 'create',
              source: 'task_push',
              contextCapacityTokens: normalizedForm.contextCapacityTokens === undefined ? null : normalizedForm.contextCapacityTokens,
              ...(normalizedForm.stageId ? { stageId: normalizedForm.stageId } : {}),
              model: selectedModel.id,
              ...(normalizedForm.effort ? { effort: normalizedForm.effort } : {}),
              ...serviceTierWireOverride(normalizedForm.serviceTier),
              workMode: normalizedForm.workMode,
              permissionMode: normalizedForm.permissionMode,
              ...workflowSkillSelectionRequest(normalizedForm.skillId),
              workspace:
                form.workspaceMode === 'direct'
                  ? { mode: 'direct', confirmConcurrentWrites: form.directConcurrencyConfirmed }
                  : form.taskBranchMode === 'existing'
                    ? { mode: 'existing', environmentId: form.environmentId }
                    : {
                        mode: 'create',
                        repositoryRevision: capabilities.repositoryRevision,
                        repositories: capabilities.repositories.map((repository) => ({
                          repositoryId: repository.id,
                          sourceRef: form.repositorySelections[repository.id]?.sourceRef ?? '',
                          branchName: form.repositorySelections[repository.id]?.branchName ?? '',
                          includeLocalChanges: form.repositorySelections[repository.id]?.includeLocalChanges === true,
                        })),
                      },
              ...(form.supplementalInfo.trim() ? { supplementalInfo: form.supplementalInfo.trim() } : {}),
              ...(form.supplementalAttachments.length > 0 ? { supplementalAttachments: taskPushSupplementalRequestAttachments(form.supplementalAttachments) } : {}),
              taskContext: {
                revision: capabilities.taskContextRevision,
                ...(selectedNote ? { noteRevision: selectedNote.revision } : {}),
                currentConversationIds: form.currentConversationIds,
                parentSelections: capabilities.parentContextOptions.flatMap((option) => {
                  const selection = form.parentContextSelections[option.taskId];
                  return selection?.selected ? [{ taskId: option.taskId, conversationIds: selection.conversationIds, attachmentKeys: selection.attachmentKeys }] : [];
                }),
                relatedSelections: capabilities.relatedContextOptions.flatMap((option) => {
                  const selection = form.relatedContextSelections[option.taskId];
                  return selection?.selected ? [{ taskId: option.taskId, conversationIds: selection.conversationIds, attachmentKeys: selection.attachmentKeys }] : [];
                }),
              },
              idempotencyKey: createSessionOperationId(),
              clientUserMessageId: createSessionOperationId(),
            };
      const targetProject = snapshot.projects.find((project) => project.id === task.projectId);
      const currentConversationHistory = selectedTaskPushConversationHistory(capabilities.currentConversationOptions, form.currentConversationIds);
      const parentContexts = selectedTaskPushParentContexts(capabilities.parentContextOptions, form.parentContextSelections);
      const relatedContexts = selectedTaskPushRelatedContexts(capabilities.relatedContextOptions, form.relatedContextSelections);
      const supplementalAttachments = taskPushSupplementalLayoutAttachments(form.supplementalAttachments);
      const layout = buildTaskModelPushLayout(task, form.supplementalInfo, capabilities.currentAttachmentOptions, currentConversationHistory, parentContexts, relatedContexts, supplementalAttachments, selectedNote);
      const pending: TrackedTaskModelPushState = {
        ...createTaskModelPushPendingState(
          {
            task,
            projectName: targetProject?.name ?? task.projectId,
            request,
            form: normalizedForm,
            prompt: renderTaskPushLayoutText(layout),
            layout,
            currentAttachmentOptions: capabilities.currentAttachmentOptions,
            capabilities,
          },
          recovery,
        ),
        origin: taskModelPushNavigationRef.current,
      };

      // 只有首发请求和待处理工作面都准备成功后，才锁定弹窗并进入创建态。
      taskModelPushEnvelopeRef.current.set(task.id, { fingerprint, request });
      taskModelPushDispatchingTaskIdsRef.current.add(task.id);
      setTaskModelPushStatus('submitting');
      setTaskModelPushError(null);
      updateTaskModelPushPendingByTask((current) => ({ ...current, [task.id]: pending }));
      prepared = { pending };
    } catch (error) {
      taskModelPushEnvelopeRef.current.delete(task.id);
      taskModelPushDispatchingTaskIdsRef.current.delete(task.id);
      updateTaskModelPushPendingByTask((current) => {
        if (previousPending) return { ...current, [task.id]: previousPending };
        if (!current[task.id]) return current;
        const next = { ...current };
        delete next[task.id];
        return next;
      });
      setTaskModelPushTaskId(task.id);
      setTaskModelPushCapabilities(capabilities);
      setTaskModelPushForm(form);
      setTaskModelPushStatus('error');
      const message = redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage));
      setTaskModelPushError(message);
      return;
    }
    if (!prepared) return;
    const { pending } = prepared;
    setTaskModelPushAnnouncement(appShellSettings.appLanguage === 'zh-CN' ? `${task.title}：正在后台创建会话。` : `${task.title}: Creating conversation in the background.`);
    // 用户确认后立即进入稳定工作面；此后的真实身份接管不得再导航、滚动或夺取焦点。
    taskModelPushEntryRef.current = null;
    taskModelPushCapabilityRequestRef.current += 1;
    setTaskModelPushTaskId(null);
    setTaskModelPushCapabilities(null);
    void selectNativeConversation(pending.choice, 'page', 'interactive')
      .then((navigated) => {
        if (!navigated) return;
        setTaskDetailPaneTaskId(undefined);
        setConversationDrawer(undefined);
        if (!props.shellNavigation && typeof window !== 'undefined') window.history.replaceState(null, '', '#project-sessions');
        workspaceScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
      })
      .catch((error: unknown) => recordLocalError('task-model-push-navigation', error));
    // 先让 pending 工作面和首条消息完成一次绘制，再启动真实会话创建，避免后台请求阻塞首帧。
    if (typeof window === 'undefined') {
      void dispatchTaskModelPush(pending);
    } else {
      window.requestAnimationFrame(() => {
        window.setTimeout(() => void dispatchTaskModelPush(pending), 0);
      });
    }
  }

  async function dispatchTaskModelPush(pending: TrackedTaskModelPushState): Promise<void> {
    const client = props.nativeConversationClient;
    if (!client) {
      failTaskModelPushDispatch(pending, appShellSettings.appLanguage === 'zh-CN' ? '无法连接 Codex 服务。' : 'The Codex service connection is unavailable.');
      return;
    }
    try {
      const result = await client.startTaskModelPush(pending.task.id, pending.request, {
        onOperationIdentity(operationIdentity) {
          updateTaskModelPushPendingByTask((current) => {
            const active = current[pending.task.id];
            if (!active || active.request.idempotencyKey !== pending.request.idempotencyKey) return current;
            return { ...current, [pending.task.id]: { ...identifyTaskModelPushPendingOperation(active, operationIdentity), origin: active.origin } };
          });
        },
      });
      const { acceptance } = result;
      if (acceptance.operation.status !== 'accepted' || acceptance.operation.idempotencyKey !== result.operationIdentity) {
        throw new Error('Task model push did not return a durable accepted operation.');
      }
      let choice = nativeConversationChoiceFromAcceptance(acceptance, pending.task);
      if (!choice.providerThreadId) {
        const submission = acceptance.submission;
        const submissionError = submission && typeof submission.error === 'object' && submission.error !== null ? (submission.error as Record<string, unknown>) : {};
        const recoverableDirectDirectoryFailure =
          submission?.status === 'paused' && submission.pausedReason === 'recovery_required' && submissionError.code === 'ZEUS_NATIVE_CONVERSATION_WORKTREE_UNAVAILABLE' && submissionError.recoveryRequired === true;
        if (recoverableDirectDirectoryFailure) {
          // 原提交在 Provider RPC 前失败；恢复同一会话和提交，避免另建会话或重复首条消息。
          await client.recoverNativeQueue(pending.task.projectId, acceptance.conversation.id, 'continue');
          choice = await client.loadNativeConversationChoice(pending.task.projectId, acceptance.conversation.id);
        }
        // 已落库的失败交给会话控制器核对与重试，不能重新调用只会返回原接纳结果的创建接口。
      }
      taskModelPushEnvelopeRef.current.delete(pending.task.id);
      taskModelPushDispatchingTaskIdsRef.current.delete(pending.task.id);
      nativeConversationChoiceLoadCoordinator.preserveAccepted(choice);
      setNativeConversationChoicesByTask((current) => {
        const prior = current[pending.task.id];
        const choices = [choice, ...(prior?.choices ?? []).filter((candidate) => candidate.id !== choice.id)];
        return {
          ...current,
          [pending.task.id]: {
            taskId: pending.task.id,
            projectId: pending.task.projectId,
            hasHistory: true,
            requiresChoice: choices.length > 1,
            choices,
            items: choices,
          },
        };
      });
      const active = taskModelPushPendingByTaskRef.current[pending.task.id];
      if (!active || active.request.idempotencyKey !== pending.request.idempotencyKey) return;
      const attachedStates = updateTaskModelPushPendingByTask((current) => {
        const currentOperation = current[pending.task.id];
        if (!currentOperation || currentOperation.request.idempotencyKey !== pending.request.idempotencyKey) return current;
        return { ...current, [pending.task.id]: { ...attachTaskModelPushChoice(currentOperation, choice), origin: currentOperation.origin } };
      });
      const attached = attachedStates[pending.task.id];
      if (!attached || !taskModelPushHasRealChoice(attached)) throw new Error('Real task-push conversation was not attached atomically.');
      setTaskModelPushAnnouncement(appShellSettings.appLanguage === 'zh-CN' ? `${pending.task.title}：会话已创建。` : `${pending.task.title}: Conversation created.`);
      // 真实会话只接管内部读写身份，绝不根据完成时的页面状态再次导航或滚动。
      await flushTaskModelPushDeferredMessages(attached);
      void refreshNativeConversationChoices(pending.task.id).catch((error: unknown) => recordLocalError('task-model-push-history-refresh', error, true));
      if (props.onLoadTask) {
        void props
          .onLoadTask(pending.task.id)
          .then(mergeTaskRecord)
          .catch((error: unknown) => recordLocalError('task-model-push-task-refresh', error, true));
      }
    } catch (error) {
      if (error instanceof ZeusApiError && error.error === 'ZEUS_CODEX_LOGIN_REQUIRED') {
        void resumeTaskModelPushAfterCodexLoginRequired(pending, client);
        return;
      }
      if (error instanceof ZeusApiError && (error.error === 'ZEUS_TASK_PUSH_CONTEXT_CHANGED' || error.error === 'ZEUS_TASK_PUSH_PARENT_CONTEXT_CHANGED')) {
        taskModelPushDispatchingTaskIdsRef.current.delete(pending.task.id);
        updateTaskModelPushPendingByTask((current) => {
          const active = current[pending.task.id];
          if (!active || active.request.idempotencyKey !== pending.request.idempotencyKey) return current;
          const message = appShellSettings.appLanguage === 'zh-CN' ? '所选任务或关联内容已更新。请检查最新内容后再创建对话。' : 'The selected task or related content has changed. Review the latest content before creating the conversation.';
          return {
            ...current,
            [pending.task.id]: {
              ...failTaskModelPushPendingState(active, message, error),
              contextRefreshRequired: true,
              origin: active.origin,
            },
          };
        });
        return;
      }
      failTaskModelPushDispatch(pending, error);
    }
  }

  async function resumeTaskModelPushAfterCodexLoginRequired(pending: TrackedTaskModelPushState, client: NativeConversationAppClient): Promise<void> {
    taskModelPushDispatchingTaskIdsRef.current.delete(pending.task.id);
    // 迟到的登录失败只留在原任务，不能把已经切换的工作面导航回来。
    if (selectedNativeConversationIdRef.current !== (pending.choice.navigationId ?? pending.choice.id)) {
      failTaskModelPushDispatch(pending, new Error('ZEUS_CODEX_LOGIN_REQUIRED'));
      return;
    }
    updateTaskModelPushPendingByTask((current) => {
      const active = current[pending.task.id];
      if (active?.request.idempotencyKey !== pending.request.idempotencyKey) return current;
      const next = { ...current };
      delete next[pending.task.id];
      return next;
    });

    const originProject = pending.origin.projectId ? snapshot.projects.find((project) => project.id === pending.origin.projectId) : undefined;
    if (originProject) {
      activeProjectIdRef.current = originProject.id;
      setProjectDetail(originProject);
    }
    selectedNativeConversationIdRef.current = pending.origin.selectedConversationId;
    setSelectedNativeConversationId(pending.origin.selectedConversationId);
    setSelectedNativeConversationPresentation(pending.origin.selectedConversationPresentation);
    setActiveNavTarget(pending.origin.activeNavTarget);
    setActiveProjectSection(pending.origin.activeProjectSection);
    setTaskDetailPaneTaskId(pending.origin.taskDetailPaneTaskId);

    taskModelPushEntryRef.current = null;
    setTaskModelPushEntry('confirmation');
    setTaskModelPushTaskId(pending.task.id);
    setTaskModelPushCapabilities(null);
    setTaskModelPushRefreshingRepositoryId(null);
    setTaskModelPushForm(pending.form);
    setTaskModelPushStatus('loading');
    setTaskModelPushError(null);
    setTaskModelPushAnnouncement(appShellSettings.appLanguage === 'zh-CN' ? `${pending.task.title}：Codex 登录已失效，请登录后继续。` : `${pending.task.title}: Codex sign-in expired. Sign in to continue.`);

    const requestVersion = taskModelPushCapabilityRequestRef.current + 1;
    taskModelPushCapabilityRequestRef.current = requestVersion;
    try {
      const capabilities = normalizeTaskModelPushCapabilities(await client.loadCodexTaskPushCapabilities(pending.task.projectId, pending.task.id));
      if (taskModelPushCapabilityRequestRef.current !== requestVersion) return;
      const loginRequiredCapabilities: CodexTaskPushCapabilities = {
        ...capabilities,
        codexAccount: {
          ...capabilities.codexAccount,
          requiresOpenaiAuth: true,
          signedIn: false,
        },
      };
      setTaskModelPushCapabilities(loginRequiredCapabilities);
      setTaskModelPushStatus('ready');
      setTaskModelPushError(null);
      // 返回确认页并显示接入入口；用户决定何时重新登录。
    } catch (error) {
      if (taskModelPushCapabilityRequestRef.current !== requestVersion) return;
      setTaskModelPushStatus('error');
      setTaskModelPushError(redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage)));
    }
  }

  async function flushTaskModelPushDeferredMessages(pending: TrackedTaskModelPushState): Promise<void> {
    const client = props.nativeConversationClient;
    if (!client || !taskModelPushHasRealChoice(pending) || taskModelPushDeferredDispatchingTaskIdsRef.current.has(pending.task.id)) return;
    taskModelPushDeferredDispatchingTaskIdsRef.current.add(pending.task.id);
    try {
      while (true) {
        const current = taskModelPushPendingByTaskRef.current[pending.task.id];
        if (!current || current.request.idempotencyKey !== pending.request.idempotencyKey) return;
        if (!taskModelPushHasRealChoice(current) || current.choice.id !== pending.choice.id) return;
        const message = current.deferredMessages.find((entry) => entry.status === 'queued');
        if (!message) {
          const completed: TrackedTaskModelPushState = { ...acceptTaskModelPushPendingState(current), origin: current.origin };
          updateTaskModelPushPendingByTask((states) => ({ ...states, [pending.task.id]: completed }));
          return;
        }
        updateTaskModelPushPendingByTask((states) => {
          const active = states[pending.task.id];
          if (!active) return states;
          return {
            ...states,
            [pending.task.id]: {
              ...updateTaskModelPushDeferredMessages(active, (messages) => messages.map((entry) => (entry.id === message.id ? { ...entry, status: 'sending', error: null } : entry))),
              origin: active.origin,
            },
          };
        });
        try {
          const acceptance = await client.sendNativeMessage(current.task.projectId, current.choice.id, taskModelPushDeferredMessageRequest(current, message));
          if (acceptance.operation.status !== 'accepted') throw new Error('Deferred task-push message was not durably accepted.');
          updateTaskModelPushPendingByTask((states) => {
            const active = states[pending.task.id];
            if (!active) return states;
            return {
              ...states,
              [pending.task.id]: {
                ...updateTaskModelPushDeferredMessages(active, (messages) => messages.map((entry) => (entry.id === message.id ? { ...entry, status: 'accepted', error: null } : entry))),
                origin: active.origin,
              },
            };
          });
        } catch (error) {
          const messageText = redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage));
          updateTaskModelPushPendingByTask((states) => {
            const active = states[pending.task.id];
            if (!active) return states;
            const failedWithMessage = updateTaskModelPushDeferredMessages(active, (messages) => messages.map((entry) => (entry.id === message.id ? { ...entry, status: 'failed', error: messageText } : entry)));
            return { ...states, [pending.task.id]: { ...failTaskModelPushPendingState(failedWithMessage, messageText, error), origin: active.origin } };
          });
          return;
        }
      }
    } finally {
      taskModelPushDeferredDispatchingTaskIdsRef.current.delete(pending.task.id);
    }
  }

  /** 重读上下文时保留待发消息，等新首发准备完成后再接管。 */
  async function refreshChangedTaskModelPushParentContext(pending: TrackedTaskModelPushState): Promise<void> {
    const client = props.nativeConversationClient;
    taskModelPushDispatchingTaskIdsRef.current.delete(pending.task.id);
    taskModelPushEnvelopeRef.current.delete(pending.task.id);
    /** 刷新回执只属于当前工作面及原失败请求。 */
    const origin = taskModelPushNavigationRef.current;
    taskModelPushEntryRef.current = { taskId: pending.task.id, origin, pending: false, recoveryRequestId: pending.request.idempotencyKey };
    setTaskModelPushEntry('confirmation');
    setTaskModelPushTaskId(pending.task.id);
    setTaskModelPushCapabilities(null);
    setTaskModelPushForm(pending.form);
    setTaskModelPushStatus('loading');
    setTaskModelPushError(appShellSettings.appLanguage === 'zh-CN' ? '任务上下文已变化，正在刷新选项；当前配置会保留。' : 'Task context changed. Refreshing options while preserving your configuration.');
    if (!client) {
      setTaskModelPushStatus('error');
      return;
    }
    const requestVersion = taskModelPushCapabilityRequestRef.current + 1;
    taskModelPushCapabilityRequestRef.current = requestVersion;
    try {
      const capabilities = normalizeTaskModelPushCapabilities(await client.loadCodexTaskPushCapabilities(pending.task.projectId, pending.task.id));
      if (!isTaskModelPushRequestCurrent(requestVersion, origin)) return;
      const availableCurrentConversationIds = new Set(capabilities.currentConversationOptions.filter((conversation) => conversation.available).map((conversation) => conversation.id));
      const currentConversationIds = pending.form.currentConversationIds.filter((id) => availableCurrentConversationIds.has(id));
      const parentContextSelections = Object.fromEntries(
        capabilities.parentContextOptions.flatMap((option) => {
          const previous = pending.form.parentContextSelections[option.taskId];
          if (!previous?.selected) return [];
          const conversationIds = new Set(option.conversations.filter((conversation) => conversation.available).map((conversation) => conversation.id));
          const attachmentKeys = new Set(option.attachments.filter((attachment) => attachment.available).map((attachment) => attachment.key));
          return [
            [
              option.taskId,
              {
                selected: true,
                conversationIds: previous.conversationIds.filter((id) => conversationIds.has(id)),
                attachmentKeys: previous.attachmentKeys.filter((key) => attachmentKeys.has(key)),
              },
            ],
          ];
        }),
      );
      const relatedContextSelections = Object.fromEntries(
        capabilities.relatedContextOptions.flatMap((option) => {
          const previous = pending.form.relatedContextSelections[option.taskId];
          if (!previous?.selected) return [];
          const conversationIds = new Set(option.conversations.filter((conversation) => conversation.available).map((conversation) => conversation.id));
          const attachmentKeys = new Set(option.attachments.filter((attachment) => attachment.available).map((attachment) => attachment.key));
          return [
            [
              option.taskId,
              {
                selected: true,
                conversationIds: previous.conversationIds.filter((id) => conversationIds.has(id)),
                attachmentKeys: previous.attachmentKeys.filter((key) => attachmentKeys.has(key)),
              },
            ],
          ];
        }),
      );
      setTaskModelPushCapabilities(capabilities);
      setTaskModelPushForm({ ...pending.form, includeNote: Boolean(pending.form.includeNote && capabilities.currentNote), currentConversationIds, parentContextSelections, relatedContextSelections });
      setTaskModelPushStatus('ready');
      setTaskModelPushError(
        appShellSettings.appLanguage === 'zh-CN'
          ? '任务上下文已刷新；模型、工作区、补充信息、本次附件和仍有效的选择已保留，请重新确认。'
          : 'Task context was refreshed. Model, workspace, supplemental information, attachments for this push, and still-valid selections were preserved. Review and confirm again.',
      );
    } catch (error) {
      if (!isTaskModelPushRequestCurrent(requestVersion, origin)) return;
      setTaskModelPushStatus('error');
      setTaskModelPushError(redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage)));
    }
  }

  function failTaskModelPushDispatch(pending: TrackedTaskModelPushState, error: unknown): void {
    const message = redactLocalUiErrorMessage(errorToLocalUiMessage(error, appShellSettings.appLanguage));
    taskModelPushDispatchingTaskIdsRef.current.delete(pending.task.id);
    // 迟到的失败按任务身份回写，不把已经切换的工作面导航回来。
    updateTaskModelPushPendingByTask((current) => {
      const active = current[pending.task.id];
      if (active?.request.idempotencyKey !== pending.request.idempotencyKey) return current;
      return { ...current, [pending.task.id]: { ...failTaskModelPushPendingState(active, message, error), origin: active.origin } };
    });
    setTaskModelPushAnnouncement(message);
  }

  function retryTaskModelPush(taskId: string): void {
    const pending = taskModelPushPendingByTaskRef.current[taskId];
    if (!pending || pending.status !== 'failed' || (!pending.contextRefreshRequired && !pending.canRetry)) return;
    if (pending.contextRefreshRequired) {
      void refreshChangedTaskModelPushParentContext(pending);
      return;
    }
    const retrying: TrackedTaskModelPushState = {
      ...retryTaskModelPushPendingState({
        ...pending,
        deferredMessages: pending.deferredMessages.map((message) => (message.status === 'failed' ? { ...message, status: 'queued', error: null } : message)),
      }),
      origin: pending.origin,
    };
    updateTaskModelPushPendingByTask((current) => ({ ...current, [taskId]: retrying }));
    if (taskModelPushHasRealChoice(retrying)) {
      void flushTaskModelPushDeferredMessages(retrying);
      return;
    }
    if (taskModelPushDispatchingTaskIdsRef.current.has(taskId)) return;
    taskModelPushDispatchingTaskIdsRef.current.add(taskId);
    setTaskModelPushAnnouncement(appShellSettings.appLanguage === 'zh-CN' ? `${retrying.task.title}：正在重试创建会话。` : `${retrying.task.title}: Retrying conversation creation.`);
    void dispatchTaskModelPush(retrying);
  }

  function mutateTaskModelPushPending(taskId: string, update: (pending: TrackedTaskModelPushState) => TaskModelPushPendingState): void {
    updateTaskModelPushPendingByTask((current) => {
      const pending = current[taskId];
      if (!pending) return current;
      return { ...current, [taskId]: { ...update(pending), origin: pending.origin } };
    });
  }

  function submitTaskModelPushPendingMessage(taskId: string, delivery: 'queue' | 'steer_now', settings?: NativeTurnSettingsSelection): void {
    const pending = taskModelPushPendingByTaskRef.current[taskId];
    if (!pending) return;
    const content = pending.session.draft;
    const attachments = [...pending.session.attachments];
    if (!content.trim() && attachments.length === 0) return;
    mutateTaskModelPushPending(taskId, (current) =>
      enqueueTaskModelPushMessage(current, {
        id: createSessionOperationId(),
        idempotencyKey: createSessionOperationId(),
        clientUserMessageId: createSessionOperationId(),
        content,
        attachments,
        delivery,
        ...(settings ? { settings } : {}),
      }),
    );
    queueMicrotask(() => {
      const current = taskModelPushPendingByTaskRef.current[taskId];
      if (current && taskModelPushHasRealChoice(current)) void flushTaskModelPushDeferredMessages(current);
    });
  }

  /** 待建会话消息的正文与附件一起替换，取消编辑不触碰原草稿。 */
  function editTaskModelPushPendingMessage(taskId: string, messageId: string, content: string, attachments: NativeConversationAttachment[]): void {
    mutateTaskModelPushPending(taskId, (pending) =>
      updateTaskModelPushDeferredMessages(pending, (messages) => messages.map((message) => (message.id === messageId ? editTaskModelPushDeferredMessage(message, content, attachments) : message))),
    );
  }

  function deleteTaskModelPushPendingMessage(taskId: string, messageId: string): void {
    mutateTaskModelPushPending(taskId, (pending) => updateTaskModelPushDeferredMessages(pending, (messages) => messages.filter((message) => message.id !== messageId)));
  }

  function reorderTaskModelPushPendingMessages(taskId: string, orderedIds: string[]): void {
    mutateTaskModelPushPending(taskId, (pending) =>
      updateTaskModelPushDeferredMessages(pending, (messages) => {
        const byId = new Map(messages.map((message) => [message.id, message]));
        return [...orderedIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])), ...messages.filter((message) => !orderedIds.includes(message.id))];
      }),
    );
  }

  function steerTaskModelPushPendingMessage(taskId: string, messageId: string): void {
    mutateTaskModelPushPending(taskId, (pending) =>
      updateTaskModelPushDeferredMessages(pending, (messages) => messages.map((message) => (message.id === messageId ? { ...message, delivery: 'steer_now', status: 'queued', error: null } : message))),
    );
    queueMicrotask(() => {
      const current = taskModelPushPendingByTaskRef.current[taskId];
      if (current && taskModelPushHasRealChoice(current)) void flushTaskModelPushDeferredMessages(current);
    });
  }

  function taskModelPushWorkspaceActions(pending: TrackedTaskModelPushState, onOpenTaskDetail: (taskId: string) => void): SessionWorkspaceActions {
    const updateAttachments = (attachments: NativeConversationAttachment[]): void => {
      mutateTaskModelPushPending(pending.task.id, (current) => updateTaskModelPushAttachments(current, attachments));
    };
    return {
      onDraftChange: (draft) => mutateTaskModelPushPending(pending.task.id, (current) => updateTaskModelPushDraft(current, draft)),
      onSubmit: (delivery, settings) => submitTaskModelPushPendingMessage(pending.task.id, delivery, settings),
      onChooseAttachments: props.onChooseConversationResources
        ? async () => {
            const attachments = await chooseNativeConversationAttachments();
            const current = taskModelPushPendingByTaskRef.current[pending.task.id];
            if (!current) return;
            updateAttachments([...current.session.attachments, ...attachments]);
          }
        : undefined,
      onAddAttachments: (attachments) => {
        const current = taskModelPushPendingByTaskRef.current[pending.task.id];
        if (!current) return;
        updateAttachments([...current.session.attachments, ...attachments]);
      },
      onRemoveAttachment: (attachment) => {
        const current = taskModelPushPendingByTaskRef.current[pending.task.id];
        if (!current) return;
        updateAttachments(current.session.attachments.filter((candidate) => !(candidate.name === attachment.name && candidate.localPath === attachment.localPath && candidate.uploadRef === attachment.uploadRef)));
      },
      onEditQueuedSubmission: (messageId, content, attachments) => editTaskModelPushPendingMessage(pending.task.id, messageId, content, attachments),
      onDeleteQueuedSubmission: (messageId) => deleteTaskModelPushPendingMessage(pending.task.id, messageId),
      onSendQueuedNow: (messageId) => steerTaskModelPushPendingMessage(pending.task.id, messageId),
      onReorderQueue: (orderedIds) => reorderTaskModelPushPendingMessages(pending.task.id, orderedIds),
      onOpenTaskDetail,
      onOpenTaskGitDelivery: (taskId, workspaceId) => openTaskGitDelivery(taskId, workspaceId),
    };
  }
  return {
    acknowledgeNativeConversationAttention,
    nativeConversationAttentionRetryRevision,
    addTaskCreateAttachments,
    applyThirdPartyTaskExtract,
    archiveConversation,
    renameConversation,
    authorizeTaskCreateFiles,
    changedFiles,
    chooseNativeConversationAttachments,
    chooseProjectDirectoryForCreate,
    closeProjectCreateDialog,
    closeTaskCreateModal,
    closeTaskGitReview,
    closeTaskModelPush,
    createCurrentProject,
    currentRuntimeAdapterDisplayName,
    deleteProject,
    executeNewConversationProjectGit,
    loadProjectConfig,
    loadProjectWorkspaceConfig,
    materializeTaskCreateResources,
    openProjectCreateDialog,
    openTaskConflictAiConversation,
    openTaskConversation,
    openTaskConversationDrawer,
    openNativeConversationDrawer,
    openNativeConversationPage,
    openConversationById,
    openTaskCreateModal,
    openTaskCreateForTeam,
    openTaskCopyModal,
    openTaskDetailPane,
    openTaskGitDelivery,
    openTaskModelPush,
    openThirdPartyLinkInBrowser,
    persistCodeWorkspacePreference,
    prepareNewConversationDraft,
    readTaskCreateClipboardResources,
    recordLocalError,
    recordTaskMutationVersion,
    refreshArchivedConversations,
    refreshArchivedProjects,
    refreshNativeConversationChoices,
    refreshOpenTaskEvents,
    refreshTaskModelPushModels,
    retryTaskModelPushEntry,
    refreshTaskModelPushRepository,
    refreshTaskModelPushRepositories,
    removeTaskCreateAttachment,
    renameProjectDisplayName,
    reopenTaskFromConversation,
    requestTaskTerminalCleanupConfirmation,
    resolveTaskTerminalCleanupConfirmation,
    restoreProject,
    restoreTaskConversation,
    retryTaskModelPush,
    runStorageRecoveryPreflightAndRestart,
    revealProjectInFinder,
    saveProjectConfig,
    saveProjectWorkspaceConfig,
    selectNativeConversation,
    selectNewConversationProject,
    startNativeConversation,
    startProjectConversation,
    submitTaskCreateModal,
    submitTaskModelPush,
    taskCopyLoading,
    taskDetailPaneTask,
    taskModelPushWorkspaceActions,
    taskPriorityLabels,
    taskStatusSettingsConfig,
    taskStatusSettingsUsageCounts,
    taskTableEnumSortOrders,
    updateProject,
    updateTaskContent,
    updateTaskCreateForm,
    updateTaskCreatePriority,
    updateTaskCreateType,
    updateTaskManagementStatus,
    updateTaskRelationships,
  };
}

export type WorkspaceDomainActions = ReturnType<typeof useWorkspaceDomainActions>;

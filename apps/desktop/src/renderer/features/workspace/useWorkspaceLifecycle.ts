import { useEffect } from 'react';
import { temporaryWorkspaceId } from '@zeus/shared';
import { isMacOSPlatform } from '../../platform.js';
import { conversationGitDeliveryTarget } from '../../git/conversationGitDeliveryTarget.js';
import { isDurableNativeConversationAcceptance } from '../../session/SessionWorkspace.js';
import { clearPendingConflictAiStart, listPendingConflictAiStarts } from '../../task/TaskGitMergeModal.js';
import { ZeusApiError } from '../../apiClient.js';
import { commandDefinitionsQuery } from '../command-center/commandDefinitionsQuery.js';
import { errorToLocalUiMessage, redactLocalUiErrorMessage } from './WorkspaceChrome.js';
import { completeNativeConversationChoiceTaskLoad, executionHostSupportsConversationSource, failNativeConversationChoiceTaskLoad, isDefinitiveNativeConversationStartRejection } from './workspaceSupport.js';
import type { WorkspaceQueryState } from './useWorkspaceQueryState.js';
import type { WorkspaceDomainActions } from './useWorkspaceDomainActions.js';
import type { WorkspaceOperations } from './useWorkspaceOperations.js';
import { workspaceSectionFromHash } from './workspaceNavigation.js';

export function useWorkspaceLifecycle(state: WorkspaceQueryState, domainActions: WorkspaceDomainActions, operations: WorkspaceOperations): void {
  const {
    activeNavTarget,
    activeProjectSection,
    activeProjectId,
    activeProjectIdRef,
    archivedConversationLoadState,
    codexConfigImportLoading,
    codexConfigImportPreview,
    latestContentVisibleConversations,
    nativeConversationChoiceLoadCoordinator,
    nativeConversationStatusSyncState,
    nativeConversationStartEnvelopeManager,
    props,
    recoveringConflictAiStartsRef,
    recoveringNativeConversationStartsRef,
    selectedNativeConversation,
    selectedProject,
    setActiveProjectSection,
    setConversationDraftOpen,
    setNativeConversationChoiceTaskStates,
    setNativeConversationChoicesByTask,
    setSelectedNativeConversationId,
    setSelectedNativeConversationPresentation,
    setSessionDrawerTarget,
    setTaskDetail,
    setZeusWindowForeground,
    settingsCategory,
    snapshot,
    sourceWorkspaceDirty,
    globalAgentSettingsDirty,
    requestWorkspaceLeaveRef,
    sessionDrawerReady,
    sessionDrawerTarget,
    taskTableLayoutDirty,
    zeusWindowForeground,
  } = state;
  const { acknowledgeNativeConversationAttention, nativeConversationAttentionRetryRevision, openTaskConflictAiConversation, openTaskGitDelivery, recordLocalError, refreshArchivedConversations } = domainActions;
  const { openProjectSection, openProjectCommands, toggleProjectGit, refreshCodexConfigImport, requestWorkspaceLeave } = operations;
  useEffect(() => {
    if (activeNavTarget !== 'settings' || settingsCategory !== 'runtime' || codexConfigImportPreview || codexConfigImportLoading || !props.onInspectCodexConfigImport) return;
    void refreshCodexConfigImport();
  }, [activeNavTarget, codexConfigImportLoading, codexConfigImportPreview, props.onInspectCodexConfigImport, settingsCategory]);
  useEffect(() => {
    if (activeNavTarget !== 'settings' || settingsCategory !== 'data' || archivedConversationLoadState !== 'idle' || !props.nativeConversationClient) return;
    void refreshArchivedConversations();
  }, [activeNavTarget, archivedConversationLoadState, props.nativeConversationClient, settingsCategory]);
  useEffect(() => {
    const bridge = window.zeus;
    const subscribe = bridge?.onUnsavedChangesCloseRequested ?? bridge?.onTaskTableLayoutCloseRequested;
    const resolve = bridge?.resolveUnsavedChangesCloseRequest ?? bridge?.resolveTaskTableLayoutCloseRequest;
    if (!subscribe || !resolve) return;
    return subscribe(() => {
      if (!taskTableLayoutDirty && !sourceWorkspaceDirty && !globalAgentSettingsDirty) {
        resolve(true);
        return;
      }
      requestWorkspaceLeave(
        () => resolve(true),
        () => resolve(false),
        'close',
      );
    });
  }, [sourceWorkspaceDirty, taskTableLayoutDirty, globalAgentSettingsDirty]);
  useEffect(() => {
    /** 浏览器前进后退也进入同一草稿离开流程。 */
    const register = props.shellNavigation?.onRegisterLeaveGuard;
    register?.((leave, cancel) => requestWorkspaceLeaveRef.current(leave, cancel));
    return () => register?.(null);
  }, [props.shellNavigation?.onRegisterLeaveGuard, requestWorkspaceLeaveRef]);
  useEffect(() => {
    const register = props.shellNavigation?.onRegisterAddressNavigation;
    register?.((hash) => {
      const section = workspaceSectionFromHash(hash);
      if (section) setActiveProjectSection(section);
    });
    return () => register?.(null);
  }, [props.shellNavigation?.onRegisterAddressNavigation, setActiveProjectSection]);
  useEffect(() => {
    const client = props.nativeConversationClient;
    if (!client || !executionHostSupportsConversationSource(props.executionHostTransition, 'code_review')) return;
    let disposed = false;
    for (const task of snapshot.tasks) {
      const request = nativeConversationStartEnvelopeManager.pending({ id: task.id, projectId: task.projectId });
      if (!request || request.mode !== 'create' || request.source !== 'code_review' || recoveringNativeConversationStartsRef.current.has(request.idempotencyKey)) continue;
      recoveringNativeConversationStartsRef.current.add(request.idempotencyKey);
      let startAccepted = false;
      void client
        .startNativeConversation(task.id, request)
        .then(async ({ acceptance, operationIdentity }) => {
          if (!isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) throw new Error('代码审查会话尚未获得持久接受结果。');
          startAccepted = true;
          nativeConversationStartEnvelopeManager.clearPending(
            {
              id: task.id,
              projectId: task.projectId,
            },
            request,
            acceptance,
            operationIdentity,
          );
          const choice = await client.loadNativeConversationChoice(task.projectId, acceptance.conversation.id);
          if (disposed) return;
          nativeConversationChoiceLoadCoordinator.preserveAccepted(choice);
          setNativeConversationChoicesByTask((current) => {
            const prior = current[task.id];
            const choices = [choice, ...(prior?.choices ?? []).filter((candidate) => candidate.id !== choice.id)];
            return { ...current, [task.id]: { taskId: task.id, projectId: task.projectId, hasHistory: true, requiresChoice: choices.length > 1, choices, items: choices } };
          });
          setNativeConversationChoiceTaskStates((current) => ({ ...current, [task.id]: completeNativeConversationChoiceTaskLoad(current[task.id]) }));
          if (activeProjectIdRef.current === task.projectId) {
            setSelectedNativeConversationId(choice.id);
            setSelectedNativeConversationPresentation('interactive');
            setConversationDraftOpen(false);
            setTaskDetail(task);
          }
        })
        .catch((error) => {
          if (!startAccepted && isDefinitiveNativeConversationStartRejection(error)) {
            nativeConversationStartEnvelopeManager.discardPending({ id: task.id, projectId: task.projectId }, request);
            if (disposed) return;
            setNativeConversationChoiceTaskStates((current) => ({ ...current, [task.id]: completeNativeConversationChoiceTaskLoad(current[task.id]) }));
            return;
          }
          if (disposed) return;
          const message = redactLocalUiErrorMessage(errorToLocalUiMessage(error, state.appShellSettings.appLanguage));
          setNativeConversationChoiceTaskStates((current) => ({ ...current, [task.id]: failNativeConversationChoiceTaskLoad(current[task.id], message) }));
          recordLocalError('native-code-review-recovery', error);
        })
        .finally(() => recoveringNativeConversationStartsRef.current.delete(request.idempotencyKey));
    }
    return () => {
      disposed = true;
    };
  }, [nativeConversationChoiceLoadCoordinator, nativeConversationStartEnvelopeManager, props.executionHostTransition, props.nativeConversationClient, snapshot.tasks]);
  useEffect(() => {
    const client = props.nativeConversationClient;
    if (!client || !executionHostSupportsConversationSource(props.executionHostTransition, 'conflict_resolution')) return;
    let disposed = false;
    for (const pending of listPendingConflictAiStarts()) {
      if (recoveringConflictAiStartsRef.current.has(pending.idempotencyKey)) continue;
      const task = snapshot.tasks.find((candidate) => candidate.id === pending.taskId && candidate.projectId === pending.projectId);
      if (!task) {
        clearPendingConflictAiStart(pending.idempotencyKey);
        continue;
      }
      recoveringConflictAiStartsRef.current.add(pending.idempotencyKey);
      void client
        .startTaskIntegrationConflictAi(pending.taskId, pending.integrationId, pending.path, pending.content, pending.fingerprint, pending.permissionMode, pending.idempotencyKey, pending.skillId)
        .then(async (operation) => {
          if (pending.deliveryInput) await client.startGitDeliveryRun(pending.projectId, pending.deliveryInput, `${pending.idempotencyKey}:delivery`);
          clearPendingConflictAiStart(pending.idempotencyKey);
          if (disposed) return;
          await openTaskConflictAiConversation(pending.taskId, operation.conversationId);
        })
        .catch((error) => {
          if (error instanceof ZeusApiError && error.status >= 400 && error.status < 500) clearPendingConflictAiStart(pending.idempotencyKey);
          if (disposed) return;
          const message = redactLocalUiErrorMessage(errorToLocalUiMessage(error, state.appShellSettings.appLanguage));
          setNativeConversationChoiceTaskStates((current) => ({ ...current, [pending.taskId]: failNativeConversationChoiceTaskLoad(current[pending.taskId], message) }));
          recordLocalError('native-conflict-ai-recovery', error);
        })
        .finally(() => recoveringConflictAiStartsRef.current.delete(pending.idempotencyKey));
    }
    return () => {
      disposed = true;
    };
  }, [props.executionHostTransition, props.nativeConversationClient, snapshot.tasks]);
  useEffect(() => {
    if (!sessionDrawerTarget || sessionDrawerTarget.status !== 'opening' || sessionDrawerReady) return;
    const target = sessionDrawerTarget;
    const frame = window.requestAnimationFrame(() => {
      recordLocalError('session-drawer-open', new Error(`Conversation ${target.conversationId} did not resolve to navigation identity ${target.navigationId}.`));
      setSessionDrawerTarget((current) =>
        current?.projectId === target.projectId && current.navigationId === target.navigationId
          ? {
              ...current,
              status: 'error',
            }
          : current,
      );
    });
    return () => window.cancelAnimationFrame(frame);
  }, [sessionDrawerReady, sessionDrawerTarget]);
  useEffect(() => {
    /** macOS 的 Cmd+K 与 Windows 的 Ctrl+K 沿用会话按钮的交付范围。 */
    function onCodeDeliveryShortcut(event: globalThis.KeyboardEvent): void {
      if (!(isMacOSPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) || event.altKey || event.shiftKey || event.repeat || event.isComposing || event.defaultPrevented) return;
      if (event.key.toLowerCase() !== 'k' || !selectedNativeConversation || selectedNativeConversation.taskPushCreating || document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) return;
      if (!sessionDrawerReady && !((activeNavTarget === 'projects' || activeNavTarget === 'conversations') && activeProjectSection === 'sessions')) return;
      event.preventDefault();
      /** 输入框聚焦也能打开交付；子编辑器已消费的按键仍由 defaultPrevented 排除。 */
      const target = conversationGitDeliveryTarget(selectedNativeConversation);
      if (target.taskId) openTaskGitDelivery(target.taskId, target.workspaceId);
      else if (window.zeus?.openTaskGitDeliveryWindow) void window.zeus.openTaskGitDeliveryWindow(target).catch((error: unknown) => recordLocalError('task-git-delivery-window-open', error));
      else recordLocalError('task-git-delivery-window-open', new Error('当前环境无法打开代码交付窗口。 / The code delivery window is unavailable in this environment.'));
    }
    window.addEventListener('keydown', onCodeDeliveryShortcut);
    return () => window.removeEventListener('keydown', onCodeDeliveryShortcut);
  }, [openTaskGitDelivery, recordLocalError, selectedNativeConversation, sessionDrawerReady, activeNavTarget, activeProjectSection]);
  /** 空闲时预读当前项目的命令定义，弹窗可直接复用缓存值或在途请求。 */
  useEffect(() => {
    /** 命令定义与弹窗使用同一客户端和项目范围。 */
    const client = props.commandClient;
    if (!client || !activeProjectId || activeProjectId === temporaryWorkspaceId) return;
    /** 项目切换时取消尚未开始的预读。 */
    const idle = window.requestIdleCallback(() => {
      void commandDefinitionsQuery(client, 'project', activeProjectId)
        .load()
        .catch(() => undefined);
    });
    return () => window.cancelIdleCallback(idle);
  }, [activeProjectId, props.commandClient]);
  useEffect(() => {
    /** 保留原有快捷键，源码整页、Git 侧栏与命令弹窗共用鼠标入口语义。 */
    function onProjectWorkspaceShortcut(event: globalThis.KeyboardEvent): void {
      if (!(isMacOSPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) || event.altKey || event.shiftKey || event.repeat || event.isComposing || event.defaultPrevented) return;
      // 已关闭但仍在退出动画中的弹层不继续屏蔽工作区快捷键。
      if (!['1', '2', '3', '4'].includes(event.key) || !selectedProject || document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === '4') {
        if (props.commandClient) openProjectCommands(selectedProject.id);
      } else if (event.key === '2') toggleProjectGit();
      else openProjectSection(selectedProject, event.key === '1' ? 'tasks' : 'code', 'source');
    }
    // 在 xterm 处理输入前消费工作区快捷键，Windows 的 Ctrl 数字键也不会进入 Shell。
    window.addEventListener('keydown', onProjectWorkspaceShortcut, true);
    return () => window.removeEventListener('keydown', onProjectWorkspaceShortcut, true);
  }, [activeNavTarget, selectedProject, sourceWorkspaceDirty, taskTableLayoutDirty, openProjectSection, openProjectCommands, toggleProjectGit, props.commandClient]);
  useEffect(() => {
    const bridge = window.zeus;
    if (bridge?.getRequestingWindowForeground && bridge.onRequestingWindowForegroundChanged) {
      let active = true;
      const dispose = bridge.onRequestingWindowForegroundChanged((foreground) => {
        if (active) setZeusWindowForeground(foreground);
      });
      void bridge
        .getRequestingWindowForeground()
        .then(({ foreground }) => {
          if (active) setZeusWindowForeground(foreground);
        })
        .catch((error: unknown) => recordLocalError('requesting-window-foreground', error));
      return () => {
        active = false;
        dispose();
      };
    }
    /** 浏览器入口沿用真实可见性与焦点事实，不依赖挂载前已经发生的窗口事件。 */
    const synchronizeForeground = () => setZeusWindowForeground(document.visibilityState === 'visible' && document.hasFocus());
    window.addEventListener('focus', synchronizeForeground);
    window.addEventListener('blur', synchronizeForeground);
    document.addEventListener('visibilitychange', synchronizeForeground);
    synchronizeForeground();
    return () => {
      window.removeEventListener('focus', synchronizeForeground);
      window.removeEventListener('blur', synchronizeForeground);
      document.removeEventListener('visibilitychange', synchronizeForeground);
    };
  }, []);

  useEffect(() => {
    // 断线或校准期间保留提醒；主栏和侧栏只确认各自前台实际可见的最新修订。
    if (nativeConversationStatusSyncState !== 'connected' || !zeusWindowForeground) return;
    for (const conversation of latestContentVisibleConversations) {
      if (!conversation.hasUnreadAttention || conversation.taskPushCreating) continue;
      acknowledgeNativeConversationAttention(conversation.projectId, conversation.id, conversation.attentionRevision);
    }
  }, [acknowledgeNativeConversationAttention, latestContentVisibleConversations, nativeConversationAttentionRetryRevision, nativeConversationStatusSyncState, zeusWindowForeground]);
}

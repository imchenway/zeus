import { CachedQuery } from '../cachedQuery.js';
import { modelCatalogGeneration } from '../features/integrations/modelCatalogEvents.js';
import { Button } from '../ui/Button.js';
import { recordConversationAcceptancePerformance } from '../rendererPerformanceObservability.js';
import { FileSelectionQuestionContext, sideQuestionReferenceContext, type SideQuestionReference } from './sideQuestionContext.js';
import { SideQuestionWorkspace, type SideQuestionStartInput, type SideQuestionState } from './SideQuestionWorkspace.js';
import { createInitialSessionState, sessionReducer } from './sessionReducer.js';
import { ProjectToolContext } from '../features/workspace/projectToolContext.js';
import { platformShortcutLabel } from '../platform.js';
import { systemMessageScope, recordSystemMessage, recoverSystemMessageOperation, bindDraftSystemMessages, useConversationSystemMessages, handledMessageDeliveryErrors } from './conversationSystemMessages.js';
import type { ConversationProcessGroup } from '@zeus/shared';
import { ActivitySkillCatalogContext } from './SessionActivity.js';
import { FilePreviewDialog, FilePreviewOpenContext } from '../code/FilePreview.js';
import { MotionPresence } from '../ui/MotionPresence.js';
import { useMotionPresence } from '../ui/useMotionPresence.js';
import { ReadingStateScope, useReadingScroll } from '../ui/readingState.js';
import { temporaryWorkspaceId, isConversationWorktreeOptions, offlineNetworkNotice, userFacingErrorCause, userFacingNetworkIssue, type ConversationWorktreeOptions, type AsyncQuestionAnswer, type UserFacingErrorCause } from '@zeus/shared';
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
  memo,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ArrowCounterClockwiseIcon as ArrowCounterClockwise } from '@phosphor-icons/react/dist/csr/ArrowCounterClockwise';
import { ArrowUpIcon as ArrowUp } from '@phosphor-icons/react/dist/csr/ArrowUp';
import { ModelBrainIcon } from './ModelBrainIcon.js';
import { GlobeSimpleIcon as GlobeSimple } from '@phosphor-icons/react/dist/csr/GlobeSimple';
import { PaperclipIcon as Paperclip } from '@phosphor-icons/react/dist/csr/Paperclip';
import { TargetIcon as Target } from '@phosphor-icons/react/dist/csr/Target';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import {
  faultReportContext,
  hasReportedCacheUsage,
  isConversationSourcePreviewable,
  filePreviewMime,
  mergeBrowserSubmissions,
  readCommandDeliveryDiagnostic,
  type CommandDeliveryDiagnostic,
  type FilePreviewRequest,
  type ConversationContextDraft,
  type ConversationResponseAnnotation,
  type ConversationCodeComment,
  type ConversationCodeCommentPosition,
  type ConversationFileLocation,
  type ConversationOpenTarget,
  type TurnChangeFile,
  type ZeusBrowserConversationSnapshot,
  type ZeusBrowserPreparedSubmission,
} from '@zeus/shared';
import type { DashboardClient, ProjectGitAction, ProjectGitActionResponse, ProjectRecord } from '../apiClient.js';
import type { ProjectGitQueryClient } from '../git/projectGitWorkbenchState.js';
import { openConversationResourceInMain, openTurnChangeFileInMain } from '../appShellBridge.js';
import { codexCapabilitiesChangedEvent } from '../features/codex/codexApiClient.js';
import { TaskManagementStatusSelect } from '../task/TaskManagementStatusSelect.js';
import { canSteerActiveTurn, type ComposerRuntimeSettings, ConversationComposer, BrowserSubmissionAttachment, type ConversationComposerProps, resolveComposerKeyIntent } from './ConversationComposer.js';
import { ConversationTranscript, type ConversationTranscriptProps, hasUnclaimedRecoveredRequestUserInput, type SessionCreationStatus } from './ConversationTranscript.js';
import { QueuedConversationMessages, type QueuedConversationMessagesProps } from './QueuedConversationMessages.js';
import { SessionPlanProgress } from './SessionActivity.js';
import { LegacyConversationBanner } from './LegacyConversationBanner.js';
import { hasPendingRequestDetails, PendingRequestSurface, requestKind } from './PendingRequestSurface.js';
import { AsyncQuestionPanel, asyncQuestionIdentity, useAsyncQuestionDock, type AsyncQuestionNavigation } from './AsyncQuestionMessage.js';
import { PermissionModeControl } from './PermissionModeControl.js';
import { CollaborationModeControl } from './CollaborationModeControl.js';
import { ComposerDropdown } from './ComposerDropdown.js';
import { PlanImplementationRequestSurface } from './PlanImplementationRequestSurface.js';
import { PlanWorkspace } from './PlanWorkspace.js';
import { BrowserWorkspace, forgetBrowserSnapshot, readCachedBrowserSnapshot, rememberBrowserSnapshot } from './BrowserWorkspace.js';
import { defaultSourceWorkspaceViewMode, FilePreviewWorkspace, SourceWorkspace, type SourceWorkspacePreview } from './SourceWorkspace.js';
import { TurnDiffWorkspace } from './TurnChanges.js';
import { SubagentWorkspace } from './SubagentWorkspace.js';
import { RuntimeDetails } from './RuntimeDetails.js';
import { defaultOpenTarget, isImageResource } from './ConversationResources.js';
import type {
  CodexConversationCapabilities,
  ConversationResource,
  ConversationResourcePreview,
  NativeCollaborationMode,
  NativeConversationAttachment,
  NativeConversationAttentionKind,
  NativeConversationChoice,
  NativeConversationStage,
  NativeConversationStartDispatchResult,
  NativeConversationToolResultPage,
  NativeNextTurnSettings,
  NativeOperationAcceptance,
  NativePendingRequest,
  NativePermissionMode,
  NativePlanImplementationRequest,
  NativeRuntimeDetailsSnapshot,
  NativeRuntimeFact,
  NativeServiceTierSelection,
  NativeSessionItemBuffer,
  NativeSessionState,
  NativeSubagentListSnapshot,
  NativeSubagentThreadSnapshot,
  NativeTurnSettingsSelection,
  PluginSkillReference,
  SessionConversationOwner,
  StartNativeConversationRequest,
  StartProjectConversationRequest,
  TurnChangeSet,
  TurnChangeSetOperationResult,
} from './sessionTypes.js';
import { activeNativeSubagentStatuses } from './sessionTypes.js';
import { normalizeServiceTierSelection, selectionFromEffectiveServiceTier, serviceTierSelectionValue, serviceTierWireOverride } from './serviceTierSelection.js';
import { type SessionController, type SessionControllerClient, useSessionControllerInstance, useSessionControllerSelector } from './useSessionController.js';
import { createConversationComposerStateSelector, createConversationQueueStateSelector, createConversationTranscriptStateSelector, createSessionWorkspaceStateSelector } from './sessionStateSlices.js';
import { createSessionEscapeController, type SessionEscapeController, type SessionEscapeLayer, type SessionEscapeResult } from './useThreadScrollController.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { ConversationMarkdown } from './ConversationMarkdown.js';
import type { ComposerInputHandle } from './MarkdownComposerEditor.js';
import { conversationAttachmentIdentity, ConversationComposerAttachments } from './ConversationComposerAttachments.js';
import { useInputSuggestion } from './useInputSuggestion.js';
import { InputSuggestionButton } from './InputSuggestionControl.js';
import { ContextUsageIndicator } from './ContextUsageIndicator.js';
import { IconTooltip } from '../ui/IconTooltip.js';
import { ServiceTierSelect } from './ServiceTierSelect.js';
import { useConversationInputResources } from './useConversationInputResources.js';
import { PERSISTENT_CARD_MIN_COLUMN_WIDTH, SessionQuickActionsCard } from './SessionQuickActionsCard.js';
import type { SessionCodeReviewSelection } from './SessionCodeReviewDialog.js';
import { conversationDisplayTitle } from './conversationDisplayTitle.js';
import { conversationRuntimePreferenceKind, readConversationRuntimePreferences, writeConversationRuntimePreferences } from './conversationRuntimePreferences.js';
import { readProjectModelPreferences, singleConversationSkill, writeProjectConversationPreferences, writeProjectModelPreferences } from './projectModelPreferences.js';
import { readProjectConversationCreationPreferences, writeProjectConversationCreationPreferences, type ProjectConversationCreationPreferences } from './projectConversationCreationPreferences.js';
import { clearWindowConversationDraft, readWindowConversationDraft, writeWindowConversationDraft } from './newConversationDraftStorage.js';
import { contextCapacitySelectionAllowed } from './contextCapacitySelection.js';
import { conversationSuggestionModelRef, hasAvailableConversationModel, resolveModelCapability } from './modelSelection.js';
import { GoalPanel, GoalRail } from './GoalPanel.js';
import { presentModelOptions } from '../modelOptionPresentation.js';
import { NewConversationExecutionContext } from './NewConversationExecutionContext.js';
import { formatVisibleApplicationError, modelSetupRequestedEvent, reportApplicationError, resolveInlineApplicationError } from '../ui/ApplicationErrorDialog.js';
import { InlineNotice, NoticeActionButton } from '../ui/InlineNotice.js';
import type { ConversationModelSetupContext } from '../settings/useModelSetup.js';
import { applyLeadingNativeCommand, reconcileTokens, selectionFromTokens, StructuredComposerInput, type StructuredComposerSelection } from './StructuredComposerInput.js';
import { isSessionTerminalShortcut, SessionTerminalPanel, type SessionTerminalClient } from './SessionTerminal.js';
import { useSessionTerminalVisibility } from './useSessionTerminalVisibility.js';
import { createSideQuestionState, replaceArchivedSideQuestion, restoreSideQuestionWorkspace, useSessionContextWorkspace, writeSideQuestionOpenPreference, type SessionContextWorkspace } from './useSessionContextWorkspace.js';
import { conversationStatusPresentation, resolveConversationTreeRuntimeState, type ConversationTreeRuntimeState } from './ProjectConversationTree.js';
import type { SessionQuickActionsSideQuestionStatus } from './SessionQuickActionsCard.js';
import { ConversationVisibilityContext } from './ConversationWorkspaceCache.js';

export interface SessionWorkspaceTaskManagementStatus {
  id: string;
  label: string;
  color: string;
}

export interface SessionWorkspaceTask {
  id: string;
  projectId: string;
  title: string;
  managementStatus?: SessionWorkspaceTaskManagementStatus;
  managementStatusOptions?: readonly SessionWorkspaceTaskManagementStatus[];
}

export type SessionStartMode = 'create' | 'resume' | 'reference_legacy';

/** 首发确认后，将草稿标签和已提交批注交给真实会话。 */
export interface NewConversationBrowserDraft {
  /** 草稿的独立归属身份，浏览器资源和创建前系统消息共用。 */
  conversationId: string;
  /** 待发送批注；仅浏览网页时为空。 */
  submission: ZeusBrowserPreparedSubmission | null;
  /** 首发受理时读取侧栏的全宽选择，已收起时返回 undefined。 */
  readOpenPanelFullWidth?: () => boolean | undefined;
}

export interface SessionWorkspaceStartInput {
  /** 首发与后续消息共用选区评论，保留原文与用户问题。 */
  conversationContext?: ConversationContextDraft;
  /** 新对话的浏览器上下文，首发失败时仍属于原草稿。 */
  browserDraft?: NewConversationBrowserDraft;
  /** 缺省继承项目，null 明确保留默认；草稿恢复保留选择。 */
  contextCapacityTokens?: number | null;
  mode: SessionStartMode;
  source?: 'code_review';
  task: SessionWorkspaceTask;
  inheritConversationId?: string;
  conversation?: NativeConversationChoice;
  legacyMessageIds?: string[];
  content: string;
  attachments?: NativeConversationAttachment[];
  permissionMode: NativePermissionMode;
  collaborationMode: NativeCollaborationMode;
  serviceTierSelection: NativeServiceTierSelection;
  model?: string;
  effort?: string;
  agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok';
  goalObjective?: string;
  skillId?: string;
  pluginReferences?: PluginSkillReference[];
  skillReferences?: Array<{ id: string }>;
  computerUseRequested?: boolean;
  displayText?: string;
}

export interface ProjectSessionWorkspaceStartInput {
  /** 本次首发是否同时创建任务。 */
  createTask?: boolean;
  /** 首发与后续消息共用选区评论，保留原文与用户问题。 */
  conversationContext?: ConversationContextDraft;
  /** 新对话的浏览器上下文，首发失败时仍属于原草稿。 */
  browserDraft?: NewConversationBrowserDraft;
  /** 缺省继承项目，null 明确保留默认；草稿恢复保留选择。 */
  contextCapacityTokens?: number | null;
  source?: 'code_review';
  inheritConversationId?: string;
  worktree?: ConversationWorktreeOptions;
  workspaceMode?: 'direct' | 'worktree';
  owner: Extract<SessionConversationOwner, { kind: 'project' }>;
  content: string;
  attachments: NativeConversationAttachment[];
  permissionMode: NativePermissionMode;
  collaborationMode: NativeCollaborationMode;
  serviceTierSelection: NativeServiceTierSelection;
  model?: string;
  effort?: string;
  goalObjective?: string;
  pluginReferences?: PluginSkillReference[];
  skillReferences?: Array<{ id: string }>;
  computerUseRequested?: boolean;
  displayText?: string;
}

export interface SessionWorkspaceActions {
  /** 打开当前项目的新会话草稿，不恢复旧会话。 */
  onNewConversation?: () => void;
  onStartConversation?: (
    input: SessionWorkspaceStartInput,
  ) => void | boolean | NativeConversationStartPreparation | NativeConversationStartFailure | Promise<void | boolean | NativeConversationStartPreparation | NativeConversationStartFailure>;
  onStartProjectConversation?: (input: ProjectSessionWorkspaceStartInput) => void | boolean | NativeConversationStartFailure | Promise<void | boolean | NativeConversationStartFailure>;
  /** 普通读取复用进行中的目录请求；登录或配置变更后强制读取新目录。 */
  onLoadCapabilities?: (projectId: string, force?: boolean) => Promise<CodexConversationCapabilities>;
  onLoadSkills?: import('../features/codex/codexApiClient.js').CodexApiClient['loadSkills'];
  /** 解释失败原因后可直接打开对应的现有设置页。 */
  onOpenAiSettings?: (section: 'runtime' | 'models') => void;
  /** 输入建议的模型或档位需要用户修改时打开通用设置。 */
  onOpenSuggestionSettings?: () => void;
  onOpenComputerSettings?: () => void;
  onSelectNewConversationProject?: (projectId: string) => void | Promise<void>;
  /** 新对话使用当前项目的共享 Git 快照。 */
  newConversationProjectGitClient?: ProjectGitQueryClient;
  onExecuteNewConversationProjectGit?: (projectId: string, repositoryId: string, action: ProjectGitAction) => Promise<ProjectGitActionResponse>;
  onReconnect?: () => void | Promise<void>;
  onReconnectCodex?: () => void | Promise<void>;
  onDraftChange?: (draft: string) => void;
  onSubmit?: (delivery: 'queue' | 'steer_now', settings?: NativeTurnSettingsSelection) => void | Promise<void>;
  onStageBrowserComments?: (prepared: ZeusBrowserPreparedSubmission) => void | Promise<void>;
  onRemoveBrowserSubmission?: () => void;
  onContextDraftChange?: (draft: ConversationContextDraft) => void;
  onInterrupt?: (turnId: string) => void | Promise<void>;
  onChooseAttachments?: () => void | Promise<void>;
  onChooseStartAttachments?: () => Promise<NativeConversationAttachment[]>;
  onAddAttachments?: (attachments: NativeConversationAttachment[]) => void;
  onRemoveAttachment?: (attachment: NativeConversationAttachment) => void;
  /** 队列编辑携带提交或客户端消息身份。 */
  onEditQueuedSubmission?: QueuedConversationMessagesProps['onEdit'];
  onRetryQueuedSubmission?: (submissionId: string, rerouteSettings?: NativeNextTurnSettings, intent?: 'check' | 'continue') => void | Promise<void>;
  /** 网络失败停止后，只续跑用户明确选择的最新轮次。 */
  onRetryFailedTurn?: (providerTurnId: string) => void | Promise<void>;
  onRetryPendingSend?: (clientUserMessageId: string, intent: 'check' | 'continue') => void | Promise<void>;
  onCancelPendingSend?: (clientUserMessageId: string, returnToDraft?: boolean) => void | Promise<void>;
  onRerouteQueuedSubmission?: (submissionId: string, settings: NativeNextTurnSettings) => void | Promise<void>;
  /** 正文与卡片共用队列删除入口。 */
  onDeleteQueuedSubmission?: (submissionId: string, localOnly?: boolean, returnToDraft?: boolean) => void | Promise<void>;
  /** 引导已排队的消息，并保留卡片显示的当前轮次。 */
  onSendQueuedNow?: QueuedConversationMessagesProps['onSendNow'];
  /** 异步问题答复与普通 Composer 消息分开取草稿，共用提交通道。 */
  onAnswerAsyncQuestion?: (item: NativeSessionItemBuffer, answers: AsyncQuestionAnswer['answers'], asNewMessage: boolean, answerAttachments?: Record<string, NativeConversationAttachment[]>) => Promise<void>;
  /** 保留调序回执水位，让卡片即时顺序平稳交给权威快照。 */
  onReorderQueue?: QueuedConversationMessagesProps['onReorder'];
  onResumeQueue?: () => void | Promise<void>;
  onRestoreArchivedConversation?: () => void | Promise<void>;
  onRespondToRequest?: (requestId: string, response: Record<string, unknown>) => void | Promise<void>;
  onEditUserItem?: (item: NativeSessionItemBuffer, content: string) => void | Promise<void>;
  onSelectTask?: (task: SessionWorkspaceTask) => void;
  onOpenTaskDetail?: (taskId: string) => void;
  onTaskManagementStatusChange?: (taskId: string, status: string) => void | Promise<unknown>;
  onOpenTaskGitDelivery?: (taskId: string, workspaceId?: string | null) => void | Promise<void>;
  onNextTurnSettingsChange?: (settings: ComposerRuntimeSettings) => void | Promise<void>;
  onPermissionModeChange?: (permissionMode: NativePermissionMode) => void | Promise<void>;
  onCollaborationModeChange?: (collaborationMode: NativeCollaborationMode) => void | Promise<void>;
  onSetGoal?: (objective: string) => void | Promise<void>;
  onPauseGoal?: () => void | Promise<void>;
  onResumeGoal?: () => void | Promise<void>;
  onClearGoal?: (confirmUnfinished: boolean) => void | Promise<void>;
  onRespondToPlanImplementationRequest?: (
    requestId: string,
    input: {
      action: 'implement' | 'refine' | 'dismiss';
      feedback?: string;
      /** 随修改意见交付的附件。 */
      attachments?: NativeConversationAttachment[];
    },
  ) => void | Promise<void>;
  onSnoozeRequest?: (requestId: string) => void | Promise<void>;
  onOpenResource?: (resource: ConversationResource, target: ConversationOpenTarget, location?: ConversationFileLocation) => Promise<ConversationResourceOpenActionResult>;
  onOpenTurnChangeFile?: (changeSet: TurnChangeSet, file: TurnChangeFile, target: ConversationOpenTarget, location?: ConversationFileLocation) => Promise<ConversationResourceOpenActionResult>;
  onLoadResourcePreview?: (resource: ConversationResource) => Promise<ConversationResourcePreview>;
  /** 源码标签可读后单独取得 Git 信息。 */
  onLoadResourceReview?: (resource: ConversationResource) => Promise<import('@zeus/shared').FileReview | null>;
  /** 审核页直接读取当前文件全文，无需执行打开文件操作。 */
  onLoadTurnChangeFilePreview?: (changeSet: TurnChangeSet, file: TurnChangeFile) => Promise<ConversationResourcePreview>;
  onCallMcpAppTool?: (input: import('./McpAppFrame.js').McpAppToolCall) => Promise<import('./McpAppFrame.js').McpAppToolResult>;
  /** 会话信息浮层按需读取历史费用与资源使用清单。 */
  onLoadConversationInformation?: (signal: AbortSignal) => Promise<import('@zeus/shared').ConversationInformation>;
  onLoadSubagents?: () => Promise<NativeSubagentListSnapshot>;
  onLoadSubagentThread?: (threadId: string) => Promise<NativeSubagentThreadSnapshot>;
  /** 停止操作代理沿用现有队列取消与轮次中断命令。 */
  onStopOperationAgent?: (threadId?: string) => Promise<void>;
  onOperateTurnChangeSet?: (changeSet: TurnChangeSet, action: 'undo' | 'reapply') => Promise<TurnChangeSetOperationResult>;
  onLoadEarlierHistory?: () => void | Promise<void>;
  /** 深历史展开时保留从头或从尾读取的明确意图。 */
  onLoadTurnProcess?: (turnId: string, startAtBeginning?: boolean, group?: ConversationProcessGroup) => void | Promise<void>;
  onLoadConversationResources?: (recoverEntryIds?: readonly string[]) => void | Promise<void>;
  onLoadTurnArtifacts?: (turnId: string) => void | Promise<void>;
  onLoadV2Content?: (handle: string) => Promise<void>;
  onLoadV2ToolResult?: (handle: string, offset?: number) => Promise<NativeConversationToolResultPage>;
}

export interface NativeConversationStartPreparation {
  state: 'preparing';
  cancel: () => void;
}

export interface NativeConversationStartFailure {
  /** 本地校验或准备失败时，首发命令尚未交给传输层。 */
  beforeDispatch?: true;
  /** 服务端错误码用于原地打开接入引导。 */
  code?: string;
  /** 发送结果和网络原因在本地化前保留，供输入区判断是否需要故障记录。 */
  cause?: UserFacingErrorCause;
  /** 首发失败后保留原请求身份，供系统消息上报时关联。 */
  traceId?: string;
  /** 首发错误携带已冻结的命令投递证据。 */
  commandDelivery?: CommandDeliveryDiagnostic;
  state: 'failed';
  message: string;
}

export interface ConversationResourceOpenActionResult {
  opened: boolean;
  mode?: 'zeus_source' | 'zeus_browser' | 'external' | 'file' | 'clipboard';
  preview?: ConversationResourcePreview;
}

export interface NativeConversationStartStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

type StartNativeConversationPayload =
  | {
      /** 首发保留结构化评论。 */
      conversationContext?: ConversationContextDraft;
      mode: 'create';
      source?: 'code_review';
      content: string;
      attachments?: NativeConversationAttachment[];
      inheritConversationId?: string;
      permissionMode: NativePermissionMode;
      collaborationMode: NativeCollaborationMode;
      serviceTier?: string | null;
      model?: string;
      effort?: string;
      agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok';
      goalObjective?: string;
      skillId?: string;
      pluginReferences?: PluginSkillReference[];
      skillReferences?: Array<{ id: string }>;
      computerUseRequested?: boolean;
      displayText?: string;
    }
  | { mode: 'resume'; conversationId: string; content: string; collaborationMode: NativeCollaborationMode }
  | {
      mode: 'reference_legacy';
      sourceConversationId: string;
      messageIds: string[];
      content: string;
      permissionMode: NativePermissionMode;
      collaborationMode: NativeCollaborationMode;
    };

interface PersistedNativeConversationStartEnvelope {
  version: 1;
  fingerprint: string;
  request: StartNativeConversationRequest;
}

export interface NativeConversationStartEnvelopeManager {
  prepare(input: SessionWorkspaceStartInput): StartNativeConversationRequest;

  clearAccepted(input: SessionWorkspaceStartInput, request: StartNativeConversationRequest, acceptance: NativeOperationAcceptance, operationIdentity: string): boolean;
  pending(task: Pick<SessionWorkspaceTask, 'id' | 'projectId'>): StartNativeConversationRequest | null;

  clearPending(task: Pick<SessionWorkspaceTask, 'id' | 'projectId'>, request: StartNativeConversationRequest, acceptance: NativeOperationAcceptance, operationIdentity: string): boolean;
  discardPending(task: Pick<SessionWorkspaceTask, 'id' | 'projectId'>, request: StartNativeConversationRequest): boolean;
}

export async function loadLegacyConversationDetail<T>(conversation: NativeConversationChoice, load: (projectId: string, sourceConversationId: string) => Promise<T>): Promise<{ sourceConversationId: string; detail: T }> {
  if (conversation.transportKind === 'codex_native') throw new Error('Native conversations must load Snapshot V2 instead of legacy reference details.');
  const sourceConversationId = conversation.legacySourceConversationId ?? conversation.id;
  return { sourceConversationId, detail: await load(conversation.projectId, sourceConversationId) };
}

export interface ConnectedSessionWorkspaceProps {
  /** 通知定位可交给主会话或实际显示的侧边会话。 */
  asyncQuestionNavigation?: AsyncQuestionNavigation;
  /** 搜索结果定位真实会话中命中消息的所属轮次。 */
  searchTurnNavigation?: ConversationTranscriptProps['searchTurnNavigation'];
  /** 嵌入侧栏的会话不再递归创建另一层侧栏。 */
  sideQuestionDisabled?: boolean;
  /** 附带侧边栏会话的实时运行态，供环境入口状态图标复用。 */
  sideQuestionRuntimeState?: ConversationTreeRuntimeState;
  /** 从主会话交付的原文评论，只加入本会话待发送区。 */
  pendingResponseAnnotations?: ConversationResponseAnnotation[];
  /** 解释选区直接进入本会话发送队列，不改写输入框。 */
  pendingExplanations?: SideQuestionReference[];
  /** 文件选区与回答引用分别加入侧栏草稿。 */
  pendingCodeComments?: ConversationCodeComment[];
  /** 交付成功后移除父页面暂存的文件选区。 */
  onCodeCommentsStaged?: (ids: string[]) => void;
  /** 发送链路接管选区后释放父页面的交付记录。 */
  onExplanationsHandled?: (ids: string[]) => void;
  /** 完成草稿交付后从父页面释放待交付记录。 */
  onResponseAnnotationsStaged?: (ids: string[]) => void;
  /** 侧栏收到已确认的归档状态后，将未发送内容交回新会话草稿。 */
  onArchivedSideQuestion?: (state: NativeSessionState) => void;
  /** 所有 Provider 共用专用建议设置，不继承会话模型。 */
  inputSuggestionSettings?: import('@zeus/shared').InputSuggestionSettings;
  gitContext?: { client: DashboardClient; project: ProjectRecord };
  language: SessionUiLanguage;
  client: SessionControllerClient;
  conversation: NativeConversationChoice;
  task: SessionWorkspaceTask | null;
  owner: SessionConversationOwner;
  projectPath?: string;
  terminalClient?: SessionTerminalClient;
  choices?: NativeConversationChoice[];
  onChooseAttachments?: () => Promise<NativeConversationAttachment[]>;
  onStateChange?: (conversationId: string, state: NativeSessionState) => void;
  initialCachedState?: NativeSessionState;
  initialOptimisticState?: NativeSessionState;
  initialCapabilities?: CodexConversationCapabilities | null;
  /** false 时保持完整本地工作面，但绝不以临时身份连接服务端。 */
  controllerEnabled?: boolean;
  localState?: NativeSessionState;
  localActions?: SessionWorkspaceActions;
  creationStatus?: SessionWorkspaceProps['creationStatus'];
  suppressComposer?: boolean;
  /** 侧边栏既有会话先读取持久记录；可续接会话首次发送时再恢复实时订阅。 */
  historyOnly?: boolean;
  /** 创建期间保持界面连续的导航身份，不能替代服务端会话身份。 */
  stableConversationId?: string;
  onStartConversation?: SessionWorkspaceActions['onStartConversation'];
  onStartProjectConversation?: SessionWorkspaceActions['onStartProjectConversation'];
  onLoadSkills?: SessionWorkspaceActions['onLoadSkills'];
  onOpenAiSettings?: SessionWorkspaceActions['onOpenAiSettings'];
  onOpenSuggestionSettings?: SessionWorkspaceActions['onOpenSuggestionSettings'];
  onOpenComputerSettings?: SessionWorkspaceActions['onOpenComputerSettings'];
  onOpenTaskDetail?: SessionWorkspaceActions['onOpenTaskDetail'];
  onTaskManagementStatusChange?: SessionWorkspaceActions['onTaskManagementStatusChange'];
  taskManagementStatusChangeBusy?: boolean;
  /** 任务内已展示标题与状态，会话只保留自身操作栏。 */
  embeddedInTask?: boolean;
  /** 外部容器已自绘顶栏时隐藏内层会话顶栏，避免重复占位。 */
  headerHidden?: boolean;
  /** 隐藏内层顶栏时将当前会话信息入口挂载到外部顶栏槽位。 */
  informationHost?: HTMLElement | null;
  quickActionsSuppressed?: boolean;
  readOnlyGate?: SessionReadOnlyGate;
  onOpenTaskGitDelivery?: SessionWorkspaceActions['onOpenTaskGitDelivery'];
  /** 按真实项目与会话上报最新正文可见性，主栏和侧栏分别确认已读。 */
  /** 正文可见性携带已看见的实际轮次，用于确认对应的提醒。 */
  onLatestContentVisibilityChange?: (projectId: string, conversationId: string, visible: boolean, turnId?: string | null) => void;
  /** 面板被关闭或其他工作面遮住时，不把已挂载的正文当作可见。 */
  contentVisible?: boolean;
}

interface ScopedSubagentSnapshot {
  conversationId: string;
  snapshot: NativeSubagentListSnapshot | null;
}

interface ScopedConversationCapabilities {
  projectId: string;
  value: CodexConversationCapabilities | null;
}

/** 模型目录全局一致，整个客户端只保留一份共享查询，避免多项目槽位并发重复拉取。 */
interface SharedConversationCapabilitiesCache {
  query: CachedQuery<CodexConversationCapabilities>;
  generation: number;
  fetchProjectId: string;
}

const conversationCapabilitiesCache = new WeakMap<SessionControllerClient, SharedConversationCapabilitiesCache>();

function scopeCapabilitiesToProject(snapshot: CodexConversationCapabilities, projectId: string): CodexConversationCapabilities {
  return snapshot.projectId === projectId ? snapshot : { ...snapshot, projectId };
}

function conversationCapabilitiesEntry(client: SessionControllerClient, projectId: string): SharedConversationCapabilitiesCache {
  const generation = modelCatalogGeneration();
  const current = conversationCapabilitiesCache.get(client);
  if (current) {
    current.fetchProjectId = projectId;
    if (current.generation !== generation) {
      current.query.invalidate();
      current.generation = generation;
    }
    return current;
  }
  const created: SharedConversationCapabilitiesCache = {
    fetchProjectId: projectId,
    generation,
    query: new CachedQuery(() => client.loadCodexConversationCapabilities!(created.fetchProjectId), 60_000),
  };
  conversationCapabilitiesCache.set(client, created);
  return created;
}

/** 全局模型目录在一分钟内复用；刷新不能让底部选择器退回空白。 */
export function preloadCodexConversationCapabilities(client: SessionControllerClient, projectId: string): Promise<CodexConversationCapabilities | null> {
  if (!client.loadCodexConversationCapabilities) return Promise.resolve(null);
  return conversationCapabilitiesEntry(client, projectId)
    .query.load()
    .then((snapshot) => scopeCapabilitiesToProject(snapshot, projectId));
}

/** 显式配置变化由代次失效触发，并发刷新合并为单次请求。 */
export function refreshCodexConversationCapabilities(client: SessionControllerClient, projectId: string, force = false): Promise<CodexConversationCapabilities> {
  if (!client.loadCodexConversationCapabilities) return Promise.reject(new Error('模型选项读取不可用。'));
  const entry = conversationCapabilitiesEntry(client, projectId);
  return entry.query.load(force).then((snapshot) => scopeCapabilitiesToProject(snapshot, projectId));
}

/** 原地刷新新会话和已有会话的模型能力，不重建输入区或清空用户选择。 */
function useCodexCapabilitiesRevision(): number {
  /** 每次已完成的连接触发一次能力重读。 */
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    /** 只改变读取代次，由工作面保留草稿和处理迟到回执。 */
    const refresh = (): void => setRevision((current) => current + 1);
    window.addEventListener(codexCapabilitiesChangedEvent, refresh);
    return () => window.removeEventListener(codexCapabilitiesChangedEvent, refresh);
  }, []);
  return revision;
}

/** 同步读取已有项目能力，只用于首帧展示；提交仍由服务端重新复验。 */
export function readCachedCodexConversationCapabilities(client: SessionControllerClient, projectId: string): CodexConversationCapabilities | null {
  const value = conversationCapabilitiesEntry(client, projectId).query.getSnapshot().value;
  return value ? scopeCapabilitiesToProject(value, projectId) : null;
}

/** 任务完整查询同步更新共享模型目录，并阻止较早的预读回执覆盖新快照。 */
export function cacheCodexConversationCapabilities(client: SessionControllerClient, capabilities: CodexConversationCapabilities, generation = modelCatalogGeneration()): void {
  if (generation !== modelCatalogGeneration()) return;
  /** 缓存仍按客户端和项目隔离，不保存任务仓库或上下文的独立副本。 */
  const entry = conversationCapabilitiesEntry(client, capabilities.projectId);
  entry.query.set({
    generationId: capabilities.generationId,
    initializedAt: capabilities.initializedAt,
    projectId: capabilities.projectId,
    preferredModel: capabilities.preferredModel,
    models: capabilities.models,
    codexAccount: capabilities.codexAccount,
    goals: capabilities.goals,
    available: capabilities.available,
    availabilityReason: capabilities.availabilityReason,
  });
}

export const ConnectedSessionWorkspace = memo(function ConnectedSessionWorkspace(props: ConnectedSessionWorkspaceProps) {
  /** 保留槽位位于后台时视为不可见，暂停子代理轮询与提醒刷新。 */
  const retainedVisible = useContext(ConversationVisibilityContext);
  const effectiveContentVisible = props.contentVisible !== false && retainedVisible;
  /** 订阅登录完成后刷新已打开的模型选择器。 */
  const capabilitiesRevision = useCodexCapabilitiesRevision();
  const controllerEnabled = props.controllerEnabled !== false;
  const [continuedHistoryConversationId, setContinuedHistoryConversationId] = useState<string | null>(null);
  /** 已归档或只读会话不能沿用隐藏前的续聊状态开放交互。 */
  const historySnapshotOnly = Boolean(props.historyOnly && (continuedHistoryConversationId !== props.conversation.id || props.conversation.archived || props.conversation.readOnly));
  // 真实 id 到达时只重建内部 controller，外层工作面和输入 DOM 保持同一 React 身份。
  // 缓存作为恢复时的输入；普通缓存更新不改变控制器身份，隐藏页面恢复时可取得后台较新的正文。
  const initialCachedState = props.initialCachedState;
  /** 初始乐观消息只在控制器创建或恢复时采样，不能反复接入旧首发状态。 */
  const initialOptimisticState = props.initialOptimisticState;
  /** 恢复时使用当前目录事实，普通目录刷新不重建正在工作的控制器。 */
  const initialConversation = props.conversation;
  const controller = useSessionControllerInstance({
    client: props.client,
    projectId: props.conversation.projectId,
    conversationId: props.conversation.id,
    initialCachedState,
    initialOptimisticState,
    initialConversation,
    enabled: controllerEnabled,
    realtimePolicy: historySnapshotOnly ? 'lazy' : 'auto',
  });
  useEffect(() => {
    if (!controllerEnabled || !props.pendingResponseAnnotations?.length) return;
    /** 从当前控制器读取最新草稿，不覆盖右侧已写的问题和评论。 */
    const current = controller.getState().contextDraft;
    /** 相同评论身份只暂存一次。 */
    const incoming = props.pendingResponseAnnotations.filter((entry) => !current.responseAnnotations.some((saved) => saved.id === entry.id));
    if (incoming.length) controller.setContextDraft({ ...current, responseAnnotations: [...current.responseAnnotations, ...incoming] });
    props.onResponseAnnotationsStaged?.(props.pendingResponseAnnotations.map((entry) => entry.id));
  }, [controller, controllerEnabled, props.pendingResponseAnnotations, props.onResponseAnnotationsStaged]);
  useEffect(() => {
    if (!controllerEnabled || !props.pendingCodeComments?.length) return;
    /** 读取实时草稿，保留用户已经输入的问题和其他引用。 */
    const current = controller.getState().contextDraft;
    /** 控制器已经保存的文件引用不重复暂存。 */
    const incoming = props.pendingCodeComments.filter((entry) => !current.codeComments.some((saved) => saved.id === entry.id));
    if (incoming.length) controller.setContextDraft({ ...current, codeComments: [...current.codeComments, ...incoming] });
    props.onCodeCommentsStaged?.(props.pendingCodeComments.map((entry) => entry.id));
  }, [controller, controllerEnabled, props.pendingCodeComments, props.onCodeCommentsStaged]);
  const workspaceStateSelector = useMemo(createSessionWorkspaceStateSelector, [controller]);
  const state = useSessionControllerSelector(controller, workspaceStateSelector);
  /** 空闲历史页可以没有实时订阅，同一未读版本只补读一次。 */
  const attentionRefresh = useRef<{ controller: SessionController; revision: number } | null>(null);
  const { hasUnreadAttention, attentionTurnId, attentionKind, attentionRevision } = props.conversation;
  /** 使用目录中的轮次身份，避免用缓存中的旧正文确认新结果。 */
  const attentionTurnStatus = hasUnreadAttention && attentionTurnId ? (state.turnsByProviderId[attentionTurnId] ?? Object.values(state.turnsByProviderId).find((turn) => turn.id === attentionTurnId))?.status : undefined;
  useEffect(() => {
    if (!controllerEnabled || !effectiveContentVisible || !hasUnreadAttention || !attentionTurnId || state.transportState !== 'ready') return;
    if (attentionTurnStatus && (attentionKind === 'unread' || attentionTurnStatus === attentionKind)) return;
    if (attentionRefresh.current?.controller === controller && attentionRefresh.current.revision === attentionRevision) return;
    attentionRefresh.current = { controller, revision: attentionRevision };
    controller.refreshAfterReveal(false);
  }, [controller, controllerEnabled, effectiveContentVisible, hasUnreadAttention, attentionTurnId, attentionTurnStatus, attentionKind, attentionRevision, state.transportState]);
  /** 同一选区交给控制器后，父页面刷新不能再次派发。 */
  const handledExplanationId = useRef<string | null>(null);
  useEffect(() => {
    /** 正式发送服务继续负责排队、持久化和失败恢复。 */
    const explanation = props.pendingExplanations?.[0];
    if (!controllerEnabled || !explanation || handledExplanationId.current === explanation.id || state.busyOperation || props.conversation.archived || state.snapshot?.archived) return;
    handledExplanationId.current = explanation.id;
    void controller
      .send('queue', undefined, undefined, {
        content: props.language === 'zh-CN' ? '请解释引用的内容。' : 'Please explain the quoted text.',
        conversationContext: sideQuestionReferenceContext(explanation),
      })
      .catch((error) => {
        // 已进入持久发送链路的失败由原消息展示，只为前置拒绝补充系统消息。
        if (error && typeof error === 'object' && handledMessageDeliveryErrors.has(error)) return;
        /** 前置拒绝没有发送记录，选区退回待发送区，保留其他草稿内容。 */
        const current = controller.getState().contextDraft;
        /** 按原引用类型退回草稿，文件选区不进入回答引用列表。 */
        const context = sideQuestionReferenceContext(explanation);
        controller.setContextDraft({ ...current, responseAnnotations: [...current.responseAnnotations, ...context.responseAnnotations], codeComments: [...current.codeComments, ...context.codeComments] });
        recordSystemMessage(systemMessageScope(props.conversation.projectId, props.conversation.id), error, 'message_send', props.language === 'zh-CN' ? '解释未能发送。' : 'Could not send the explanation.');
      });
    // 控制器接管后立即释放父页面引用，切换会话时不重新派发同一选区。
    props.onExplanationsHandled?.([explanation.id]);
  }, [controller, controllerEnabled, props.pendingExplanations, props.onExplanationsHandled, props.conversation.id, props.conversation.projectId, props.conversation.archived, props.language, state.busyOperation, state.snapshot?.archived]);
  useEffect(() => {
    /** 归档回执或当前会话快照均可确认归档；读取失败不能触发新建。 */
    const current = controller.getState();
    if (props.conversation.archived || (current.snapshot?.id === props.conversation.id && current.snapshot.archived)) props.onArchivedSideQuestion?.(current);
  }, [controller, props.conversation.id, props.conversation.archived, props.onArchivedSideQuestion, state.snapshot?.archived]);
  const [subagentScope, setSubagentScope] = useState<ScopedSubagentSnapshot>(() => ({ conversationId: props.conversation.id, snapshot: null }));
  const subagentListSnapshot = subagentScope.conversationId === props.conversation.id ? subagentScope.snapshot : null;
  /** 正文与右侧面板复用同一个在途列表请求。 */
  const subagentListRequestRef = useRef<{ conversationId: string; promise: Promise<NativeSubagentListSnapshot> } | null>(null);
  const loadSubagentList = useCallback((): Promise<NativeSubagentListSnapshot> => {
    const conversationId = props.conversation.id;
    if (subagentListRequestRef.current?.conversationId === conversationId) return subagentListRequestRef.current.promise;
    const promise: Promise<NativeSubagentListSnapshot> = props.client.loadNativeSubagents!(props.conversation.projectId, conversationId)
      .then((snapshot) => {
        if (subagentListRequestRef.current?.promise === promise && snapshot.conversationId === conversationId) setSubagentScope({ conversationId, snapshot });
        return snapshot;
      })
      .finally(() => {
        if (subagentListRequestRef.current?.promise === promise) subagentListRequestRef.current = null;
      });
    subagentListRequestRef.current = { conversationId, promise };
    return promise;
  }, [props.client, props.conversation.id, props.conversation.projectId]);
  /** 工具完成后补读托管子代理，流式文字增量不触发额外查询。 */
  const subagentReadRevision = useMemo(() => {
    const items = Object.values(state.items);
    const completedItems = items.filter((item) => item.status === 'completed' || item.status === 'failed').map((item) => `${item.key}:${item.status}`);
    return `${projectSubagentActivity(items).revision}|${completedItems.join('|')}`;
  }, [state.items]);
  /** 只刷新当前露出的真实会话。 */
  const readSubagents = controllerEnabled && Boolean(props.client.loadNativeSubagents) && props.conversation.transportKind === 'codex_native' && effectiveContentVisible;
  const operationAgentRunning = props.conversation.operationAgentRunning === true;
  /** 父轮次可以先结束，子任务列表继续刷新到子任务完成为止；Antigravity 活跃轮次也轮询原生子智能体。 */
  const activeAntigravityTurn = (state.snapshot?.agent?.kind ?? props.conversation.agent?.kind) === 'antigravity' && (state.conversationState === 'active_prework' || state.conversationState === 'active_final_answer');
  const pollSubagents = readSubagents && (operationAgentRunning || activeAntigravityTurn || Boolean(subagentListSnapshot?.items.some((item) => activeNativeSubagentStatuses.has(item.status))));
  useEffect(() => {
    if (!readSubagents) return;
    // 子代理列表延后到切入动画之后补读，避免与首屏正文争抢服务端。
    const timer = window.setTimeout(() => void loadSubagentList().catch(() => undefined), 180);
    return () => window.clearTimeout(timer);
  }, [readSubagents, loadSubagentList, subagentReadRevision, operationAgentRunning]);
  useEffect(() => {
    if (!pollSubagents) return;
    const timer = window.setInterval(() => void loadSubagentList().catch(() => undefined), 2_000);
    return () => window.clearInterval(timer);
  }, [loadSubagentList, pollSubagents]);
  const [capabilitiesScope, setCapabilitiesScope] = useState<ScopedConversationCapabilities>(() => ({
    projectId: props.conversation.projectId,
    value: props.initialCapabilities ?? readCachedCodexConversationCapabilities(props.client, props.conversation.projectId),
  }));
  const capabilities = (capabilitiesScope.projectId === props.conversation.projectId ? capabilitiesScope.value : readCachedCodexConversationCapabilities(props.client, props.conversation.projectId)) ?? props.initialCapabilities;
  useEffect(() => {
    const projectId = props.conversation.projectId;
    let active = true;
    const cached = props.initialCapabilities ?? readCachedCodexConversationCapabilities(props.client, projectId);
    if (cached) setCapabilitiesScope((current) => (current.projectId === projectId && current.value === cached ? current : { projectId, value: cached }));
    // 后台保留槽位不主动发目录刷新，切回前台可见时再复用全局共享缓存。
    if (!effectiveContentVisible) return;
    const refresh = (): void => {
      // capabilitiesRevision 递增时 modelCatalogGeneration 已令共享缓存失效，直接走合并读取避免多处并发穿透。
      void refreshCodexConversationCapabilities(props.client, projectId, false)
        .then((snapshot) => {
          if (active && snapshot) setCapabilitiesScope((current) => (current.projectId === projectId && current.value === snapshot ? current : { projectId, value: snapshot }));
        })
        .catch(() => {
          // 已有能力保持可见；后台刷新失败不能让输入区和模型选择器闪回空态。
        });
    };
    if (cached && capabilitiesRevision === 0) {
      const timer = window.setTimeout(refresh, 200);
      return () => {
        active = false;
        window.clearTimeout(timer);
      };
    }
    refresh();
    return () => {
      active = false;
    };
  }, [props.client, props.conversation.projectId, props.initialCapabilities, capabilitiesRevision, effectiveContentVisible]);
  /** 保持回调最新引用，避免外层匿名函数变更触发控制器反复重订与上报。 */
  const onStateChangeRef = useRef(props.onStateChange);
  onStateChangeRef.current = props.onStateChange;
  const hasStateChange = Boolean(props.onStateChange);
  useEffect(() => {
    if (!controllerEnabled || !hasStateChange) return;
    const publish = (): void => onStateChangeRef.current?.(props.conversation.id, controller.getState());
    publish();
    return controller.subscribe(publish);
  }, [controller, controllerEnabled, props.conversation.id, hasStateChange]);
  useEffect(() => {
    if (!controllerEnabled || !props.localState) return;
    // 权威会话已经接管后，创建期 localState 只能作为历史展示，不能再把旧草稿写回真实会话。
    if (controller.getState().snapshot?.id === props.conversation.id) return;
    // 权威快照接管前继续承接用户输入，避免同一工作面切换读写身份时丢失草稿或附件。
    controller.setDraft(props.localState.draft);
    controller.setAttachments(props.localState.attachments);
    controller.setBrowserSubmission(props.localState.browserSubmission);
    controller.setContextDraft(props.localState.contextDraft);
  }, [controller, controllerEnabled, props.localState?.attachments, props.localState?.browserSubmission, props.localState?.contextDraft, props.localState?.draft]);
  /** 导航身份只控制界面状态；审查、浏览器等操作始终保留真实会话编号。 */
  const displayedConversation = props.stableConversationId ? { ...props.conversation, navigationId: props.stableConversationId } : props.conversation;
  const controllerHasSnapshot = controllerEnabled && state.snapshot?.id === props.conversation.id;
  const controllerFailed = controllerEnabled && state.transportState === 'failed';
  // 已经取得的完整正文始终优先于首发本地投影；后台校准只更新状态，不能让消息区退回第一条消息。
  const controllerVisible = controllerHasSnapshot || (controllerFailed && !props.creationStatus && Boolean(state.snapshot));
  // 普通会话冷切换时直接使用目标 controller；其 send 会在快照就绪前安全排队。
  // 创建期仍优先使用 localActions，避免临时会话身份提前连接服务端。
  const controllerActionsAvailable = controllerVisible || (controllerEnabled && !props.localState);
  const controllerInteractive = !historySnapshotOnly && controllerActionsAvailable;
  const displayedState = controllerVisible ? state : (props.localState ?? state);
  const transcriptLoading = controllerEnabled && !controllerVisible && !state.snapshot && ['connecting', 'hydrating', 'reconnecting'].includes(state.transportState);
  const displayedCreationStatus: SessionCreationStatus | undefined = historySnapshotOnly
    ? undefined
    : controllerFailed && props.creationStatus
      ? {
          state: 'failed',
          message: props.language === 'zh-CN' ? '连接失败' : 'Connection failed',
          error: state.error?.message,
          retryLabel: props.language === 'zh-CN' ? '重新连接' : 'Reconnect',
          onRetry: () => controller.reconnect(),
        }
      : controllerVisible && props.creationStatus?.state !== 'warning'
        ? undefined
        : props.creationStatus;
  const connectedActions = useMemo(() => createConnectedSessionActions({ controller, onChooseAttachments: props.onChooseAttachments }), [controller, props.onChooseAttachments]);
  /** 同一客户端的读取回调保持稳定，避免会话状态变化触发额外目录请求。 */
  const loadConversationCapabilities = useCallback((projectId: string, force = false) => refreshCodexConversationCapabilities(props.client, projectId, force), [props.client]);
  const workspaceActions = useMemo<SessionWorkspaceActions>(() => {
    const projectId = props.conversation.projectId;
    const conversationId = props.conversation.id;
    // 资源、深历史和变更文件读取都是只读能力。它们必须同时存在于冷历史工作面
    // 和续聊后的交互工作面；不能因为第一条新消息让图片预览能力从 actions 消失。
    const controllerReadActions: SessionWorkspaceActions = {
      onLoadEarlierHistory: connectedActions.onLoadEarlierHistory,
      onLoadTurnProcess: connectedActions.onLoadTurnProcess,
      onLoadConversationResources: connectedActions.onLoadConversationResources,
      onLoadTurnArtifacts: connectedActions.onLoadTurnArtifacts,
      onLoadV2Content: connectedActions.onLoadV2Content,
      onLoadV2ToolResult: connectedActions.onLoadV2ToolResult,
      onOpenResource: async (resource, target, location) => {
        const result = await openConversationResourceInMain({
          zeus: window.zeus,
          projectId,
          conversationId,
          resourceId: resource.id,
          target,
          ...(location ? { location } : {}),
        });
        if (!result.opened) throw new Error(result.error ?? 'conversation_resource_open_failed');
        if (result.mode !== 'zeus_source') return { opened: true, mode: result.mode };
        if (!props.client.loadConversationResourcePreview) throw new Error('conversation_resource_preview_unavailable');
        const preview = await props.client.loadConversationResourcePreview(projectId, conversationId, resource.id);
        return { opened: true, mode: result.mode, preview: location ? { ...preview, location } : preview };
      },
      onLoadResourcePreview: async (resource) => {
        if (!props.client.loadConversationResourcePreview) throw new Error('conversation_resource_preview_unavailable');
        return props.client.loadConversationResourcePreview(projectId, conversationId, resource.id, props.client.loadConversationResourceReview ? 'content' : undefined);
      },
      onLoadResourceReview: props.client.loadConversationResourceReview ? (resource) => props.client.loadConversationResourceReview!(projectId, conversationId, resource.id) : undefined,
      onOpenTurnChangeFile: async (changeSet, file, target, location) => {
        const result = await openTurnChangeFileInMain({
          zeus: window.zeus,
          projectId,
          conversationId,
          turnId: changeSet.providerTurnId,
          changeSetId: changeSet.id,
          fileId: file.id,
          target,
          ...(location ? { location } : {}),
        });
        if (!result.opened) throw new Error(result.error ?? 'turn_change_file_open_failed');
        if (result.mode !== 'zeus_source') return { opened: true, mode: result.mode };
        if (!props.client.loadTurnChangeFilePreview) throw new Error('conversation_resource_preview_unavailable');
        const preview = await props.client.loadTurnChangeFilePreview(projectId, conversationId, changeSet.providerTurnId, changeSet.id, file.id);
        return { opened: true, mode: result.mode, preview: location ? { ...preview, location } : preview };
      },
      /** 复用已验证会话、变更归属和路径权限的只读预览接口。 */
      onLoadTurnChangeFilePreview: async (changeSet, file) => {
        if (!props.client.loadTurnChangeFilePreview) throw new Error('conversation_resource_preview_unavailable');
        return props.client.loadTurnChangeFilePreview(projectId, conversationId, changeSet.providerTurnId, changeSet.id, file.id);
      },
    };
    return {
      ...(controllerInteractive
        ? { ...connectedActions, ...controllerReadActions }
        : controllerActionsAvailable
          ? {
              ...(historySnapshotOnly
                ? {
                    onDraftChange: connectedActions.onDraftChange,
                    onSubmit: (delivery: 'queue' | 'steer_now', settings?: NativeTurnSettingsSelection) => {
                      setContinuedHistoryConversationId(conversationId);
                      return connectedActions.onSubmit?.(delivery, settings);
                    },
                    /** 显式恢复历史失败轮次时，沿用继续输入的控制器与实时连接。 */
                    onRetryFailedTurn: async (providerTurnId: string) => {
                      await connectedActions.onRetryFailedTurn?.(providerTurnId);
                      setContinuedHistoryConversationId(conversationId);
                    },
                    onChooseAttachments: connectedActions.onChooseAttachments,
                    onAddAttachments: connectedActions.onAddAttachments,
                    onRemoveAttachment: connectedActions.onRemoveAttachment,
                    // 历史会话继续输入时，浏览器批注与普通附件使用同一份草稿。
                    onStageBrowserComments: connectedActions.onStageBrowserComments,
                    onRemoveBrowserSubmission: connectedActions.onRemoveBrowserSubmission,
                    onContextDraftChange: connectedActions.onContextDraftChange,
                    onNextTurnSettingsChange: connectedActions.onNextTurnSettingsChange,
                    onPermissionModeChange: connectedActions.onPermissionModeChange,
                    onCollaborationModeChange: connectedActions.onCollaborationModeChange,
                  }
                : {}),
              ...controllerReadActions,
            }
          : props.localActions),
      ...(controllerInteractive && props.client.activateCodexConfig
        ? {
            onReconnectCodex: async () => {
              await props.client.activateCodexConfig?.();
              await controller.reconnect();
            },
          }
        : {}),
      ...(controllerInteractive
        ? {
            ...(props.client.invokePluginAppTool
              ? {
                  onCallMcpAppTool: (input: import('./McpAppFrame.js').McpAppToolCall) => props.client.invokePluginAppTool!(input.conversationId, input.pluginId, input.serverId, input.toolName, input.arguments),
                }
              : {}),
            onOperateTurnChangeSet: async (changeSet, action) => {
              if (!props.client.operateTurnChangeSet) throw new Error('turn_change_set_operation_unavailable');
              return props.client.operateTurnChangeSet(projectId, conversationId, changeSet.providerTurnId, action, {
                changeSetId: changeSet.id,
                expectedState: action === 'undo' ? 'applied' : 'undone',
                idempotencyKey: crypto.randomUUID(),
              });
            },
          }
        : {}),
      // 历史浏览只延迟实时订阅，明确点击目标操作时仍须接入真实命令。
      ...(controllerActionsAvailable
        ? {
            onSetGoal: async (objective) => {
              /** 只有服务端确认目标活跃，历史工作面才切回实时状态。 */
              const result = await props.client.setNativeGoal(projectId, conversationId, objective);
              if (result.goal?.status === 'active') setContinuedHistoryConversationId(conversationId);
              await controller.reconnect();
            },
            onPauseGoal: async () => {
              await props.client.pauseNativeGoal(projectId, conversationId);
              await controller.reconnect();
            },
            onResumeGoal: async () => {
              await props.client.resumeNativeGoal(projectId, conversationId);
              setContinuedHistoryConversationId(conversationId);
              await controller.reconnect();
            },
            onClearGoal: async (confirmUnfinished) => {
              await props.client.clearNativeGoal(projectId, conversationId, confirmUnfinished);
              await controller.reconnect();
            },
          }
        : {}),
      ...(props.client.loadNativeConversationInformation
        ? {
            onLoadConversationInformation: (signal: AbortSignal) => {
              // 冷打开或历史会话按实际会话编号补读统计；正文、费用明细和资源列表各自可用。
              if (!controller.getState().sessionMetrics || historySnapshotOnly) void controller.refreshSessionMetrics();
              return props.client.loadNativeConversationInformation!(projectId, conversationId, signal);
            },
          }
        : {}),
      ...(props.client.loadNativeSubagents && props.client.loadNativeSubagentThread
        ? {
            onLoadSubagents: loadSubagentList,
            onLoadSubagentThread: (threadId: string) => props.client.loadNativeSubagentThread!(projectId, conversationId, threadId),
            onStopOperationAgent: async (threadId?: string) => {
              /** 仅处理服务端确认归属当前会话的操作代理。 */
              const snapshot = await props.client.loadNativeSubagents!(projectId, conversationId);
              for (const agent of snapshot.items.filter((item) => item.operation && (!threadId || item.id === threadId) && ['pending', 'running', 'waiting'].includes(item.status))) {
                /** 未知送达先走核对；仍无回执时保留该提交，再处理已知轮次。 */
                const currentQueue = await props.client.loadNativeConversationQueueV2(projectId, agent.id);
                const queue = currentQueue.submissions.some((item) => item.pausedReason === 'outcome_unknown') ? await props.client.recoverNativeQueue(projectId, agent.id, 'check') : currentQueue;
                for (const submission of queue.submissions.filter((item) => !item.providerTurnId && item.pausedReason !== 'outcome_unknown' && ['queued', 'paused'].includes(item.status)))
                  await props.client.deleteNativeQueuedSubmission(projectId, agent.id, submission.id);
                /** 子线程详情提供真实 Provider 轮次身份，不使用父轮次猜测。 */
                const thread = await props.client.loadNativeSubagentThread!(projectId, conversationId, agent.id);
                /** 只中断仍在执行的轮次，结束的线程保留原结果。 */
                const active = [...thread.turns].reverse().find((turn) => ['running', 'waiting', 'inProgress', 'in_progress'].includes(turn.status));
                if (active) await props.client.interruptNativeTurn(projectId, agent.id, active.id);
              }
              setSubagentScope({ conversationId, snapshot: await props.client.loadNativeSubagents!(projectId, conversationId) });
            },
          }
        : {}),
      onStartConversation: props.onStartConversation,
      onStartProjectConversation: props.onStartProjectConversation,
      onOpenTaskDetail: props.onOpenTaskDetail,
      onTaskManagementStatusChange: props.onTaskManagementStatusChange,
      onOpenTaskGitDelivery: props.onOpenTaskGitDelivery,
      onLoadCapabilities: props.client.loadCodexConversationCapabilities ? loadConversationCapabilities : undefined,
      onLoadSkills: props.onLoadSkills,
      onOpenAiSettings: props.onOpenAiSettings,
      onOpenSuggestionSettings: props.onOpenSuggestionSettings,
      onOpenComputerSettings: props.onOpenComputerSettings,
      onChooseStartAttachments: props.onChooseAttachments,
    };
  }, [
    connectedActions,
    controller,
    controllerActionsAvailable,
    controllerInteractive,
    historySnapshotOnly,
    loadConversationCapabilities,
    loadSubagentList,
    props.client,
    props.conversation.id,
    props.conversation.projectId,
    props.localActions,
    props.onChooseAttachments,
    props.onLoadSkills,
    props.onOpenAiSettings,
    props.onOpenSuggestionSettings,
    props.onOpenComputerSettings,
    props.onOpenTaskDetail,
    props.onOpenTaskGitDelivery,
    props.onStartConversation,
    props.onStartProjectConversation,
    props.onTaskManagementStatusChange,
  ]);
  /** 只复用持久首发与回执转换，不执行全局会话导航。 */
  async function startSideQuestion(input: SideQuestionStartInput, onAccepted: (choice: NativeConversationChoice) => void): Promise<void> {
    /** 首发回执立即保留主会话归属，正式目录随后从持久来源记录投影同一身份。 */
    const accept = (choice: NativeConversationChoice): void => onAccepted({ ...choice, sourceConversationId: props.conversation.id });
    /** 侧栏草稿与主输入框有不同的持久信封空间。 */
    const prefix = `zeus.side-question:${props.conversation.id}:${input.id}:`;
    /** 已有首发管理器负责冻结请求及清理成功回执。 */
    const storage: NativeConversationStartStorage = {
      getItem: (key) => window.localStorage.getItem(prefix + key),
      setItem: (key, value) => window.localStorage.setItem(prefix + key, value),
      removeItem: (key) => window.localStorage.removeItem(prefix + key),
    };
    /** 模型与权限来自本次显式发送选择，工作目录只传源会话身份。 */
    const common = {
      content: input.content,
      conversationContext: input.conversationContext,
      attachments: input.attachments,
      inheritConversationId: props.conversation.id,
      ...input.settings,
      serviceTierSelection: input.settings.serviceTier === undefined ? { type: 'follow' as const } : selectionFromEffectiveServiceTier(input.settings.serviceTier),
    };
    if (props.conversation.taskId) {
      if (!props.task || props.task.id !== props.conversation.taskId || !props.client.startNativeConversation) throw new Error('源任务会话创建能力不可用。');
      await startNativeConversationWithDurableAcceptance({
        input: { ...common, mode: 'create', task: props.task },
        envelopeManager: createNativeConversationStartEnvelopeManager({ storage, createId: () => crypto.randomUUID() }),
        dispatch: props.client.startNativeConversation,
        onAccepted: accept,
        refresh: async () => undefined,
      });
    } else {
      if (!props.client.startProjectConversation || props.owner.kind !== 'project') throw new Error('源项目会话创建能力不可用。');
      await startProjectConversationWithDurableAcceptance({
        input: { ...common, owner: props.owner },
        envelopeManager: createProjectConversationStartEnvelopeManager({ storage, createId: () => crypto.randomUUID() }),
        dispatch: props.client.startProjectConversation,
        onAccepted: accept,
        refresh: async () => undefined,
      });
    }
    /** 侧栏首发仍继承源会话，但实际发送后更新所属项目的记忆。 */
    /** 审查和冲突处理保持各自的独立偏好。 */
    const preferenceKind = conversationRuntimePreferenceKind(props.owner, props.conversation.title);
    if (input.settings.model && (preferenceKind === 'project' || preferenceKind === 'task_development')) {
      try {
        writeProjectConversationPreferences(browserConversationStorage(), props.conversation.projectId, {
          ...input.settings,
          contextCapacityTokens: input.settings.contextCapacityTokens ?? props.conversation.contextCapacityTokens ?? null,
        });
      } catch (error) {
        recordSystemMessage(systemMessageScope(props.conversation.projectId, props.conversation.id), error, 'message_send', '消息已提交，但配置记忆保存失败。');
      }
    }
  }
  return (
    <SessionWorkspace
      renderSideQuestion={
        !props.sideQuestionDisabled && controllerEnabled && !props.readOnlyGate && (props.conversation.taskId ? props.task && props.client.startNativeConversation : props.client.startProjectConversation)
          ? (question, onChange, visible, fullWidth, onFullWidthChange, onClose, toolbarHost) => (
              <SideQuestionWorkspace
                key={question.id}
                toolbarHost={toolbarHost}
                state={question}
                onStateChange={onChange}
                visible={visible}
                fullWidth={fullWidth}
                onFullWidthChange={onFullWidthChange}
                onClose={onClose}
                language={props.language}
                projectId={props.conversation.projectId}
                restoreProjectModelPreferences={['project', 'task_development'].includes(conversationRuntimePreferenceKind(props.owner, props.conversation.title))}
                taskId={props.conversation.taskId ?? undefined}
                capabilities={capabilities}
                initialSettings={{
                  contextCapacityTokens: props.conversation.contextCapacityTokens,
                  serviceTier:
                    displayedState.snapshot?.nextTurnSettings && Object.prototype.hasOwnProperty.call(displayedState.snapshot.nextTurnSettings, 'serviceTier')
                      ? displayedState.snapshot.nextTurnSettings.serviceTier
                      : displayedState.providerSettings?.serviceTier,
                  model: displayedState.snapshot?.nextTurnSettings?.model ?? displayedState.providerSettings?.model ?? props.conversation.providerModel ?? '',
                  effort: displayedState.snapshot?.nextTurnSettings?.effort ?? displayedState.providerSettings?.effort ?? undefined,
                  permissionMode: displayedState.snapshot?.nextTurnSettings?.permissionMode ?? displayedState.snapshot?.permissionMode ?? props.conversation.permissionMode ?? 'read-only',
                  collaborationMode: displayedState.snapshot?.nextTurnSettings?.collaborationMode ?? displayedState.snapshot?.collaborationMode ?? 'default',
                }}
                onStart={startSideQuestion}
                renderConversation={(conversation, annotations, onStaged, informationHost) => (
                  <ConnectedSessionWorkspace
                    {...props}
                    conversation={props.choices?.find((choice) => choice.id === conversation.id) ?? conversation}
                    initialCachedState={undefined}
                    initialOptimisticState={{
                      ...createInitialSessionState(),
                      draft: question.draft,
                      attachments: question.attachments,
                      contextDraft: { responseAnnotations: question.annotations, codeComments: question.codeComments ?? [] },
                    }}
                    stableConversationId={undefined}
                    localState={undefined}
                    localActions={undefined}
                    creationStatus={undefined}
                    historyOnly={false}
                    sideQuestionDisabled
                    sideQuestionRuntimeState={undefined}
                    suppressComposer={false}
                    terminalClient={undefined}
                    pendingResponseAnnotations={annotations}
                    pendingCodeComments={question.codeComments}
                    onCodeCommentsStaged={(ids) => onChange((current) => current && { ...current, codeComments: current.codeComments?.filter((entry) => !ids.includes(entry.id)) })}
                    pendingExplanations={question.pendingExplanations}
                    onExplanationsHandled={(ids) => onChange((current) => current && { ...current, pendingExplanations: current.pendingExplanations?.filter((entry) => !ids.includes(entry.id)) })}
                    onResponseAnnotationsStaged={onStaged}
                    onArchivedSideQuestion={(state) => onChange((current) => replaceArchivedSideQuestion(current, conversation.id, state))}
                    embeddedInTask={false}
                    headerHidden
                    informationHost={informationHost}
                    quickActionsSuppressed
                    contentVisible={effectiveContentVisible && visible}
                  />
                )}
              />
            )
          : undefined
      }
      focusComposerRequest={props.sideQuestionDisabled ? (props.pendingCodeComments?.at(-1)?.id ?? props.pendingResponseAnnotations?.at(-1)?.id ?? props.conversation.id) : undefined}
      searchTurnNavigation={effectiveContentVisible && props.searchTurnNavigation?.target.projectId === props.conversation.projectId ? props.searchTurnNavigation : undefined}
      asyncQuestionNavigation={
        effectiveContentVisible && props.asyncQuestionNavigation?.target.projectId === props.conversation.projectId && props.asyncQuestionNavigation.target.conversationId === props.conversation.id ? props.asyncQuestionNavigation : undefined
      }
      language={props.language}
      inputSuggestionSettings={props.inputSuggestionSettings}
      onGenerateInputSuggestion={props.client.generateInputSuggestion}
      state={displayedState}
      stateController={displayedState === state ? controller : undefined}
      conversation={displayedConversation}
      task={props.task}
      owner={props.owner}
      gitContext={props.gitContext}
      projectPath={props.projectPath}
      terminalClient={props.terminalClient}
      choices={props.choices}
      sideQuestionRuntimeState={props.sideQuestionRuntimeState}
      capabilities={capabilities}
      suppressComposer={props.suppressComposer || Boolean(props.readOnlyGate)}
      historyOnly={historySnapshotOnly}
      projectPersistedPlans
      embeddedInTask={props.embeddedInTask}
      headerHidden={props.headerHidden}
      informationHost={props.informationHost}
      quickActionsSuppressed={props.quickActionsSuppressed}
      taskManagementStatusChangeBusy={props.taskManagementStatusChangeBusy}
      readOnlyGate={props.readOnlyGate}
      subagentListSnapshot={subagentListSnapshot}
      transcriptLoading={transcriptLoading}
      creationStatus={displayedCreationStatus}
      onLatestContentVisibilityChange={props.onLatestContentVisibilityChange}
      contentVisible={effectiveContentVisible}
      actions={workspaceActions}
    />
  );
});

export function resolveSessionWorkspaceEscape(input: {
  controller: SessionEscapeController;
  eventTarget: EventTarget | object | null;
  composerTextarea: HTMLTextAreaElement | object | null;
  repeat: boolean;
  openLayers: readonly SessionEscapeLayer[];
  responding: boolean;
  activeTurnId: string | null;
  startedTurnId: string | null;
  now: number;
}): SessionEscapeResult {
  return input.controller.handleEscape({
    repeat: input.repeat,
    openLayers: input.openLayers,
    inputFocused: input.composerTextarea !== null && input.eventTarget === input.composerTextarea,
    responding: input.responding,
    activeTurnId: input.activeTurnId,
    startedTurnId: input.startedTurnId,
    now: input.now,
  });
}

export function createConnectedSessionActions(input: { controller: SessionController; onChooseAttachments?: () => Promise<NativeConversationAttachment[]> }): SessionWorkspaceActions {
  const settle = async (operation: Promise<unknown>): Promise<void> => {
    try {
      await operation;
    } catch {
      // 控制器已把失败写回 typed state；组件只避免产生未处理的 Promise rejection。
    }
  };
  const addAttachments = (attachments: NativeConversationAttachment[]) => {
    const currentAttachments = input.controller.getState().attachments;
    const byIdentity = new Map(currentAttachments.map((attachment) => [conversationAttachmentIdentity(attachment), attachment]));
    attachments.forEach((attachment) => byIdentity.set(conversationAttachmentIdentity(attachment), attachment));
    input.controller.setAttachments([...byIdentity.values()]);
    /** 文件实际加入后才恢复附件错误，取消选择不改变状态。 */
    const state = input.controller.getState();
    if (attachments.length) recoverSystemMessageOperation(systemMessageScope(state.projectId ?? '', state.conversationId), 'input_resource', Object.values(state.systemMessages ?? {}));
  };
  return {
    onReconnect: () => settle(input.controller.reconnect()),
    onRetryFailedTurn: (providerTurnId) => input.controller.retryFailedTurn(providerTurnId).then(() => undefined),
    onDraftChange: input.controller.setDraft,
    onSubmit: (delivery, settings) => {
      const currentState = input.controller.getState();
      /** 输入框直接引导新消息需要就绪订阅，排队卡片则复用既有提交。 */
      const effectiveDelivery = delivery === 'steer_now' && currentState.transportState === 'ready' && canSteerActiveTurn(currentState) ? 'steer_now' : 'queue';
      // 发送失败交回组件记录系统消息；前置校验错误不一定经过控制器的运行操作状态。
      return input.controller.send(effectiveDelivery, effectiveDelivery === 'steer_now' ? (currentState.activeTurnId ?? undefined) : undefined, effectiveDelivery === 'queue' ? settings : undefined).then(() => undefined);
    },
    onStageBrowserComments: (prepared) => input.controller.stageBrowserComments(prepared),
    onRemoveBrowserSubmission: () => input.controller.setBrowserSubmission(null),
    onContextDraftChange: (draft) => input.controller.setContextDraft(draft),
    onInterrupt: (turnId) => settle(input.controller.interruptActiveTurn(turnId)),
    ...(input.onChooseAttachments
      ? {
          onChooseAttachments: async () => {
            const attachments = await input.onChooseAttachments?.();
            if (attachments?.length) addAttachments(attachments);
          },
        }
      : {}),
    onAddAttachments: addAttachments,
    onRemoveAttachment: (attachment) => {
      input.controller.setAttachments(input.controller.getState().attachments.filter((candidate) => candidate !== attachment));
    },
    // 编辑器只有在服务端确认后才退出；失败必须向组件传播以保留用户草稿。
    onEditQueuedSubmission: async (submissionId, content, attachments, localOnly) => {
      await input.controller.editQueuedSubmission(submissionId, content, attachments, localOnly);
    },
    // 重试失败必须回到原消息旁，不能吞掉拒绝原因或重复弹出全局错误。
    onRetryQueuedSubmission: async (submissionId, rerouteSettings, intent) => {
      await input.controller.retryQueuedSubmission(submissionId, rerouteSettings, intent);
    },
    // 本地未接受消息的重试/取消必须把拒绝原因返回给气泡，不能像全局状态操作一样静默吞掉。
    onRetryPendingSend: async (clientUserMessageId, intent) => {
      await input.controller.retryPendingSend(clientUserMessageId, intent);
    },
    onCancelPendingSend: async (clientUserMessageId, returnToDraft) => {
      await input.controller.cancelPendingSend(clientUserMessageId, returnToDraft);
    },
    onRerouteQueuedSubmission: (submissionId, settings) => settle(input.controller.rerouteQueuedSubmission(submissionId, settings)),
    // 删除未进入 provider turn 的内容是本地软删除；失败必须回到气泡，不得静默制造“点了没反应”。
    onDeleteQueuedSubmission: async (submissionId, localOnly, returnToDraft) => {
      await input.controller.deleteQueuedSubmission(submissionId, localOnly, returnToDraft);
    },
    // 引导失败由队列气泡给出可重试结果，技术细节同时写入统一运行日志。
    onSendQueuedNow: async (submissionId, expectedTurnId, localOnly) => {
      await input.controller.sendQueuedNow(submissionId, expectedTurnId, localOnly);
    },
    onAnswerAsyncQuestion: async (item, answers, asNewMessage, answerAttachments) => {
      await input.controller.answerAsyncQuestion(item, answers, asNewMessage, answerAttachments);
    },
    // 回执携带权威水位；失败由原卡片展示，不能静默吞掉。
    onReorderQueue: (orderedSubmissionIds, localMessageIds) => input.controller.reorderQueue(orderedSubmissionIds, localMessageIds),
    onResumeQueue: () => settle(input.controller.resumeQueue()),
    onRestoreArchivedConversation: () => settle(input.controller.restoreArchivedConversation()),
    onRespondToRequest: (requestId, response) => input.controller.respondToRequest(requestId, response).then(() => undefined),
    onRespondToPlanImplementationRequest: (requestId, response) => input.controller.respondToPlanImplementationRequest(requestId, response),
    onSnoozeRequest: (requestId) => input.controller.snoozeRequest(requestId).then(() => undefined),
    onNextTurnSettingsChange: (settings) => input.controller.setNextTurnSettings(settings).then(() => undefined),
    onPermissionModeChange: (permissionMode) => settle(input.controller.setPermissionMode(permissionMode)),
    onCollaborationModeChange: (collaborationMode) => settle(input.controller.setCollaborationMode(collaborationMode)),
    onLoadEarlierHistory: () => settle(Promise.all([input.controller.loadEarlierHistory(), input.controller.loadEarlierSystemMessages()])),
    onLoadTurnProcess: (turnId, startAtBeginning, group) => settle(input.controller.loadTurnProcess(turnId, startAtBeginning, group)),
    onLoadConversationResources: (recoverEntryIds) => settle(input.controller.loadConversationResources(recoverEntryIds)),
    onLoadTurnArtifacts: (turnId) => settle(input.controller.loadTurnArtifacts(turnId)),
    onLoadV2Content: (handle) => input.controller.loadV2Content(handle),
    onLoadV2ToolResult: (handle, offset) => input.controller.loadV2ToolResult(handle, offset),
    onEditUserItem: async (_item, content) => {
      const current = input.controller.getState();
      const active = current.conversationState === 'active_prework' || current.conversationState === 'active_final_answer';
      if (current.transportState !== 'ready' || (!active && current.conversationState !== 'native_idle')) {
        throw new Error('Conversation is not writable.');
      }
      input.controller.setDraft(content);
      const selectedSettings = current.snapshot?.nextTurnSettings;
      const settings =
        (selectedSettings?.model ?? current.providerSettings?.model)
          ? {
              model: selectedSettings?.model ?? current.providerSettings!.model,
              ...((selectedSettings?.effort ?? current.providerSettings?.effort) ? { effort: selectedSettings?.effort ?? current.providerSettings?.effort } : {}),
              ...(selectedSettings && Object.prototype.hasOwnProperty.call(selectedSettings, 'serviceTier')
                ? { serviceTier: selectedSettings.serviceTier }
                : current.providerSettings && Object.prototype.hasOwnProperty.call(current.providerSettings, 'serviceTier')
                  ? { serviceTier: current.providerSettings.serviceTier }
                  : {}),
              permissionMode: current.snapshot?.nextTurnSettings?.permissionMode ?? current.snapshot?.permissionMode ?? 'read-only',
              collaborationMode: current.snapshot?.nextTurnSettings?.collaborationMode ?? current.snapshot?.collaborationMode ?? 'default',
            }
          : undefined;
      await input.controller.send('queue', undefined, settings);
    },
  };
}

/** 在尽力刷新历史记录前，先把已持久接受的启动结果转成可选会话行。 */
export function nativeConversationChoiceFromAcceptance(acceptance: NativeOperationAcceptance, task: Pick<SessionWorkspaceTask, 'id' | 'projectId' | 'title'>, now = new Date().toISOString()): NativeConversationChoice {
  const conversation = acceptance.conversation;
  const provider = isRecord(conversation.provider) ? conversation.provider : {};
  const nativeSession = isRecord(conversation.nativeSession) ? conversation.nativeSession : {};
  return {
    id: acceptance.conversation.id,
    ...nativeConversationWorkspaceFromAcceptance(conversation),
    /** 使用会话原始创建身份，续接回执不能改用本次续发操作身份。 */
    creationOperationIdentity: nullableStringField(conversation.creationOperationIdentity),
    projectId: stringField(conversation.projectId) ?? task.projectId,
    taskId: stringField(conversation.taskId) ?? task.id,
    title: stringField(conversation.title) ?? task.title,
    summary: nullableStringField(conversation.summary),
    status: stringField(conversation.status) ?? 'active',
    stage: conversationStageField(conversation.stage) ?? 'created',
    stageUpdatedAt: stringField(conversation.stageUpdatedAt) ?? stringField(conversation.createdAt) ?? now,
    transportKind: stringField(conversation.transportKind) ?? 'codex_native',
    providerId: stringField(conversation.providerId) ?? stringField(provider.id) ?? 'codex',
    providerThreadId: stringField(conversation.providerThreadId) ?? stringField(provider.threadId),
    providerModel: stringField(conversation.providerModel) ?? stringField(provider.model),
    providerState: stringField(conversation.providerState) ?? stringField(provider.state),
    nativeSession: {
      id: stringField(nativeSession.id) ?? stringField(conversation.providerThreadId) ?? stringField(provider.threadId),
      path: nullableStringField(nativeSession.path),
    },
    ...nativeAgentAndModelIdentity(conversation),
    permissionMode: permissionModeField(conversation.permissionMode),
    collaborationMode: conversation.collaborationMode === 'plan' ? 'plan' : 'default',
    createdAt: stringField(conversation.createdAt) ?? now,
    updatedAt: stringField(conversation.updatedAt) ?? now,
    /** 创建回执沿用持久发起时间，避免目录刷新前后改变排序依据。 */
    workStartedAt: nullableStringField(conversation.workStartedAt),
    archived: conversation.archived === true,
    hasUnreadAttention: conversation.hasUnreadAttention === true,
    attentionKind: conversationAttentionKindField(conversation.attentionKind),
    attentionRevision: typeof conversation.attentionRevision === 'number' ? conversation.attentionRevision : 0,
    attentionTurnId: nullableStringField(conversation.attentionTurnId),
    attentionUpdatedAt: nullableStringField(conversation.attentionUpdatedAt),
    pendingRequestKind: conversation.pendingRequestKind === 'user_input' ? 'user_input' : conversation.pendingRequestKind === 'approval' ? 'approval' : null,
    resumable: conversation.resumable !== false,
    readOnly: conversation.readOnly === true,
  };
}

export async function startNativeConversationWithDurableAcceptance<T>(options: {
  input: SessionWorkspaceStartInput;
  envelopeManager: NativeConversationStartEnvelopeManager;
  dispatch: (taskId: string, request: StartNativeConversationRequest) => Promise<NativeConversationStartDispatchResult>;
  onAccepted: (choice: NativeConversationChoice, displayState: NativeSessionState) => void | Promise<void>;
  refresh: (taskId: string) => Promise<T>;
}): Promise<{ choice: NativeConversationChoice; request: StartNativeConversationRequest; acceptance: NativeOperationAcceptance; refreshResult: T | null; refreshError: unknown | null }> {
  const startedAtMs = performance.now();
  const request = options.envelopeManager.prepare(options.input);
  const { acceptance, operationIdentity } = await options.dispatch(options.input.task.id, request);
  if (!isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) throw new Error('Native conversation start did not return a durable accepted operation.');
  options.envelopeManager.clearAccepted(options.input, request, acceptance, operationIdentity);
  const choice = nativeConversationChoiceFromAcceptance(acceptance, options.input.task);
  recordConversationAcceptancePerformance(choice.id, request.clientUserMessageId, startedAtMs);
  // 仅迁移本次提交的草稿；侧栏追问等无草稿入口不能接走主输入区错误。
  if (options.input.browserDraft) bindDraftSystemMessages(options.input.task.projectId, options.input.browserDraft.conversationId, choice.id);
  // acceptance 导航属于 durable 边界，必须先于摘要刷新发生。
  await options.onAccepted(choice, acceptedConversationStartDisplay(choice, request, acceptance));
  try {
    return { choice, request, acceptance, refreshResult: await options.refresh(options.input.task.id), refreshError: null };
  } catch (refreshError) {
    return { choice, request, acceptance, refreshResult: null, refreshError };
  }
}

interface PersistedProjectConversationStartEnvelope {
  version: 1;
  fingerprint: string;
  request: StartProjectConversationRequest;
}

export interface ProjectConversationStartEnvelopeManager {
  prepare(input: ProjectSessionWorkspaceStartInput): StartProjectConversationRequest;

  clearAccepted(input: ProjectSessionWorkspaceStartInput, request: StartProjectConversationRequest, acceptance: NativeOperationAcceptance, operationIdentity: string): boolean;
}

/** 项目级首发在请求前持久化完整输入 envelope，重载或未知结果重试时复用同一组身份。 */
export function createProjectConversationStartEnvelopeManager(options: {
  storage?: NativeConversationStartStorage;
  createId: () => string;
  releaseRequest?: (projectId: string, request: StartProjectConversationRequest) => void;
}): ProjectConversationStartEnvelopeManager {
  return {
    prepare(input) {
      if (!options.storage) throw new Error('Project conversation start requires durable local storage.');
      const requestPayload = buildProjectConversationStartPayload(input);
      const fingerprint = JSON.stringify({ projectId: input.owner.projectId, payload: requestPayload });
      const storageKey = projectConversationStartStorageKey(input.owner.projectId);
      const persisted = readPersistedProjectConversationStartEnvelope(options.storage, storageKey);
      if (persisted && persisted.fingerprint === fingerprint && projectRequestMatchesPayload(persisted.request, requestPayload)) return persisted.request;
      const request: StartProjectConversationRequest = { ...requestPayload, idempotencyKey: options.createId(), clientUserMessageId: options.createId() };
      try {
        options.storage.setItem(storageKey, JSON.stringify({ version: 1, fingerprint, request } satisfies PersistedProjectConversationStartEnvelope));
      } catch (error) {
        throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code: 'ZEUS_PROJECT_CONVERSATION_START_PERSIST_FAILED', cause: error });
      }
      return request;
    },
    clearAccepted(input, request, acceptance, operationIdentity) {
      if (!options.storage || !isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) return false;
      const requestPayload = buildProjectConversationStartPayload(input);
      const fingerprint = JSON.stringify({ projectId: input.owner.projectId, payload: requestPayload });
      const storageKey = projectConversationStartStorageKey(input.owner.projectId);
      const persisted = readPersistedProjectConversationStartEnvelope(options.storage, storageKey);
      if (!persisted || persisted.fingerprint !== fingerprint || persisted.request.idempotencyKey !== request.idempotencyKey || persisted.request.clientUserMessageId !== request.clientUserMessageId) return false;
      try {
        options.storage.removeItem(storageKey);
        options.releaseRequest?.(input.owner.projectId, request);
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function projectConversationChoiceFromAcceptance(acceptance: NativeOperationAcceptance, owner: Extract<SessionConversationOwner, { kind: 'project' }>, now = new Date().toISOString()): NativeConversationChoice {
  const conversation = acceptance.conversation;
  const provider = isRecord(conversation.provider) ? conversation.provider : {};
  const nativeSession = isRecord(conversation.nativeSession) ? conversation.nativeSession : {};
  return {
    id: conversation.id,
    ...nativeConversationWorkspaceFromAcceptance(conversation),
    projectId: stringField(conversation.projectId) ?? owner.projectId,
    taskId: nullableStringField(conversation.taskId),
    title: stringField(conversation.title) ?? owner.projectName,
    summary: nullableStringField(conversation.summary),
    status: stringField(conversation.status) ?? 'active',
    stage: conversationStageField(conversation.stage) ?? 'created',
    stageUpdatedAt: stringField(conversation.stageUpdatedAt) ?? stringField(conversation.createdAt) ?? now,
    transportKind: stringField(conversation.transportKind) ?? 'codex_native',
    providerId: stringField(conversation.providerId) ?? stringField(provider.id) ?? 'codex',
    providerThreadId: stringField(conversation.providerThreadId) ?? stringField(provider.threadId),
    providerModel: stringField(conversation.providerModel) ?? stringField(provider.model),
    providerState: stringField(conversation.providerState) ?? stringField(provider.state),
    nativeSession: {
      id: stringField(nativeSession.id) ?? stringField(conversation.providerThreadId) ?? stringField(provider.threadId),
      path: nullableStringField(nativeSession.path),
    },
    ...nativeAgentAndModelIdentity(conversation),
    permissionMode: permissionModeField(conversation.permissionMode),
    collaborationMode: conversation.collaborationMode === 'plan' ? 'plan' : 'default',
    createdAt: stringField(conversation.createdAt) ?? now,
    updatedAt: stringField(conversation.updatedAt) ?? now,
    /** 项目会话与任务会话使用同一持久排序依据。 */
    workStartedAt: nullableStringField(conversation.workStartedAt),
    archived: conversation.archived === true,
    hasUnreadAttention: conversation.hasUnreadAttention === true,
    attentionKind: conversationAttentionKindField(conversation.attentionKind),
    attentionRevision: typeof conversation.attentionRevision === 'number' ? conversation.attentionRevision : 0,
    attentionTurnId: nullableStringField(conversation.attentionTurnId),
    attentionUpdatedAt: nullableStringField(conversation.attentionUpdatedAt),
    pendingRequestKind: conversation.pendingRequestKind === 'user_input' ? 'user_input' : conversation.pendingRequestKind === 'approval' ? 'approval' : null,
    resumable: conversation.resumable !== false,
    readOnly: conversation.readOnly === true,
  };
}

export async function startProjectConversationWithDurableAcceptance<T>(options: {
  input: ProjectSessionWorkspaceStartInput;
  envelopeManager: ProjectConversationStartEnvelopeManager;
  dispatch: (projectId: string, request: StartProjectConversationRequest) => Promise<NativeConversationStartDispatchResult>;
  onAccepted: (choice: NativeConversationChoice, displayState: NativeSessionState) => void | Promise<void>;
  refresh: (projectId: string) => Promise<T>;
}): Promise<{ choice: NativeConversationChoice; request: StartProjectConversationRequest; acceptance: NativeOperationAcceptance; refreshResult: T | null; refreshError: unknown | null }> {
  const startedAtMs = performance.now();
  const request = options.envelopeManager.prepare(options.input);
  const { acceptance, operationIdentity } = await options.dispatch(options.input.owner.projectId, request);
  if (!isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) throw new Error('Project conversation start did not return a durable accepted operation.');
  options.envelopeManager.clearAccepted(options.input, request, acceptance, operationIdentity);
  const choice = projectConversationChoiceFromAcceptance(acceptance, options.input.owner);
  recordConversationAcceptancePerformance(choice.id, request.clientUserMessageId, startedAtMs);
  // 自动创建任务不改变源草稿身份，无草稿入口不迁移其他新会话的错误。
  if (options.input.browserDraft) bindDraftSystemMessages(options.input.owner.projectId, options.input.browserDraft.conversationId, choice.id);
  // 继承目录时不把尚未加载的工作树事实猜成项目直连。
  if (!request.inheritConversationId || request.workspaceMode) choice.workspaceMode ??= request.workspaceMode ?? 'direct';
  await options.onAccepted(choice, acceptedConversationStartDisplay(choice, request, acceptance));
  try {
    return { choice, request, acceptance, refreshResult: await options.refresh(options.input.owner.projectId), refreshError: null };
  } catch (refreshError) {
    return { choice, request, acceptance, refreshResult: null, refreshError };
  }
}

/** 接纳回执只生成已知消息的显示副本，权威快照和权限仍由控制器重新读取。 */
function acceptedConversationStartDisplay(
  choice: NativeConversationChoice,
  request: Pick<StartProjectConversationRequest, 'clientUserMessageId'> &
    Partial<Pick<StartProjectConversationRequest, 'content' | 'displayText' | 'attachments' | 'browserComments' | 'conversationContext' | 'model' | 'effort' | 'serviceTier'>>,
  acceptance: NativeOperationAcceptance,
): NativeSessionState {
  /** 未知模型不借用默认配置，等待正式快照补齐。 */
  const model = request.model ?? choice.providerModel;
  const base: NativeSessionState = {
    ...createInitialSessionState(),
    projectId: choice.projectId,
    conversationId: choice.id,
    providerThreadId: choice.providerThreadId ?? null,
    conversationState: 'starting_turn',
    queue: acceptance.queue ?? null,
    providerSettings: model
      ? {
          model,
          ...(request.effort ? { effort: request.effort } : {}),
          ...(Object.prototype.hasOwnProperty.call(request, 'serviceTier') ? { serviceTier: request.serviceTier } : {}),
        }
      : null,
  };
  const started = sessionReducer(base, {
    type: 'send_started',
    clientUserMessageId: request.clientUserMessageId,
    durableClientUserMessageId: request.clientUserMessageId,
    draft: (request.displayText ?? request.content) || stringField(acceptance.submission?.content) || '',
    ...(request.browserComments?.length && request.content?.trim() === '' ? { composerDraft: '' } : {}),
    attachments: request.attachments ?? [],
    submittedAttachments: request.attachments ?? [],
    browserSubmission: null,
    browserComments: request.browserComments ?? [],
    contextDraft: request.conversationContext ?? base.contextDraft,
    delivery: 'queue',
    previousConversationState: base.conversationState,
    startedAt: stringField(acceptance.submission?.createdAt) ?? choice.createdAt,
  });
  return sessionReducer(started, {
    type: 'send_accepted',
    clientUserMessageId: request.clientUserMessageId,
    status: stringField(acceptance.submission?.status) ?? 'queued',
    submissionId: acceptance.submission?.id,
    providerTurnId: stringField(acceptance.submission?.providerTurnId) ?? undefined,
    messageCreatedAt: stringField(acceptance.submission?.createdAt) ?? choice.createdAt,
  });
}

function buildProjectConversationStartPayload(input: ProjectSessionWorkspaceStartInput): Omit<StartProjectConversationRequest, 'idempotencyKey' | 'clientUserMessageId'> {
  if (!input.content.trim() && input.attachments.length === 0 && !input.browserDraft?.submission?.comments.length) throw new Error('Project conversation start content or attachments are required.');
  return {
    mode: 'create',
    ...(input.createTask !== undefined ? { createTask: input.createTask } : {}),
    ...(input.source ? { source: input.source, inheritConversationId: input.inheritConversationId } : input.inheritConversationId ? { inheritConversationId: input.inheritConversationId } : {}),
    ...(!input.inheritConversationId || input.source ? { workspaceMode: input.workspaceMode ?? 'direct' } : {}),
    ...(input.workspaceMode === 'worktree' && input.worktree ? { worktree: input.worktree } : {}),
    content: input.content,
    attachments: input.attachments,
    ...(input.browserDraft?.submission ? { browserComments: input.browserDraft.submission.comments, browserCommentContent: input.browserDraft.submission.content } : {}),
    ...(input.conversationContext ? { conversationContext: input.conversationContext } : {}),
    permissionMode: input.permissionMode ?? 'auto',
    collaborationMode: input.collaborationMode ?? 'default',
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    ...serviceTierWireOverride(input.serviceTierSelection),
    ...(input.contextCapacityTokens !== undefined ? { contextCapacityTokens: input.contextCapacityTokens } : {}),
    ...(input.goalObjective ? { goalObjective: input.goalObjective } : {}),
    ...(input.pluginReferences?.length ? { pluginReferences: input.pluginReferences } : {}),
    ...(input.skillReferences?.length ? { skillReferences: input.skillReferences } : {}),
    ...(input.computerUseRequested ? { computerUseRequested: true } : {}),
    ...(input.displayText ? { displayText: input.displayText } : {}),
  };
}

function projectConversationStartStorageKey(projectId: string): string {
  return `zeus.project-conversation-start:v1:${encodeURIComponent(projectId)}`;
}

function readPersistedProjectConversationStartEnvelope(storage: NativeConversationStartStorage, storageKey: string): PersistedProjectConversationStartEnvelope | null {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedProjectConversationStartEnvelope>;
    if (parsed.version !== 1 || typeof parsed.fingerprint !== 'string' || !isProjectConversationStartRequest(parsed.request)) return null;
    return parsed as PersistedProjectConversationStartEnvelope;
  } catch {
    return null;
  }
}

function isProjectConversationStartRequest(value: unknown): value is StartProjectConversationRequest {
  if (!isRecord(value)) return false;
  return (
    value.mode === 'create' &&
    (value.createTask === undefined || typeof value.createTask === 'boolean') &&
    (value.workspaceMode === undefined || value.workspaceMode === 'direct' || value.workspaceMode === 'worktree') &&
    (value.worktree === undefined || isConversationWorktreeOptions(value.worktree)) &&
    (value.source === undefined || value.source === 'code_review') &&
    (value.inheritConversationId === undefined || typeof value.inheritConversationId === 'string') &&
    (value.source !== 'code_review' || (typeof value.inheritConversationId === 'string' && Boolean(value.inheritConversationId.trim()) && value.permissionMode === 'read-only' && value.collaborationMode === 'default')) &&
    typeof value.content === 'string' &&
    Array.isArray(value.attachments) &&
    (Boolean(value.content.trim()) || value.attachments.length > 0 || (Array.isArray(value.browserComments) && value.browserComments.length > 0)) &&
    (value.browserComments === undefined || (Array.isArray(value.browserComments) && value.browserComments.length <= 200 && value.browserComments.every(isRecord))) &&
    (value.browserCommentContent === undefined || typeof value.browserCommentContent === 'string') &&
    permissionModeField(value.permissionMode) !== undefined &&
    (value.collaborationMode === 'default' || value.collaborationMode === 'plan') &&
    serviceTierOverrideField(value.serviceTier) &&
    (value.model === undefined || typeof value.model === 'string') &&
    (value.effort === undefined || typeof value.effort === 'string') &&
    (value.goalObjective === undefined || (typeof value.goalObjective === 'string' && Boolean(value.goalObjective.trim()) && [...value.goalObjective].length <= 4_000)) &&
    isPluginSkillReferences(value.pluginReferences) &&
    isSkillReferences(value.skillReferences) &&
    (value.computerUseRequested === undefined || typeof value.computerUseRequested === 'boolean') &&
    (value.displayText === undefined || typeof value.displayText === 'string') &&
    typeof value.idempotencyKey === 'string' &&
    Boolean(value.idempotencyKey) &&
    typeof value.clientUserMessageId === 'string' &&
    Boolean(value.clientUserMessageId)
  );
}

function projectRequestMatchesPayload(request: StartProjectConversationRequest, payload: Omit<StartProjectConversationRequest, 'idempotencyKey' | 'clientUserMessageId'>): boolean {
  const requestPayload: Record<string, unknown> = { ...request };
  delete requestPayload.idempotencyKey;
  delete requestPayload.clientUserMessageId;
  return JSON.stringify(requestPayload) === JSON.stringify(payload);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPluginSkillReferences(value: unknown): value is PluginSkillReference[] | undefined {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.length <= 64 &&
      value.every((reference) => isRecord(reference) && (reference.kind === 'plugin' || reference.kind === 'skill') && typeof reference.id === 'string' && Boolean(reference.id.trim()) && reference.id.length <= 512))
  );
}

function isSkillReferences(value: unknown): value is Array<{ id: string }> | undefined {
  return value === undefined || (Array.isArray(value) && value.length <= 8 && value.every((entry) => isRecord(entry) && typeof entry.id === 'string' && Boolean(entry.id)));
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function nullableStringField(value: unknown): string | null {
  return value === null ? null : stringField(value);
}

/** 任务和项目会话从持久回执读取相同的工作区类型、身份和目录。 */
function nativeConversationWorkspaceFromAcceptance(conversation: Record<string, unknown>): Pick<NativeConversationChoice, 'workspaceMode' | 'executionPath' | 'workspaceId' | 'environmentId'> {
  return {
    workspaceMode: conversation.workspaceMode === 'direct' || conversation.workspaceMode === 'worktree' ? conversation.workspaceMode : undefined,
    executionPath: nullableStringField(conversation.executionPath),
    workspaceId: nullableStringField(conversation.workspaceId),
    environmentId: nullableStringField(conversation.environmentId),
  };
}

function nativeAgentAndModelIdentity(conversation: Record<string, unknown>): Pick<NativeConversationChoice, 'agent' | 'model'> {
  const agent = isRecord(conversation.agent) ? conversation.agent : {};
  const model = isRecord(conversation.model) ? conversation.model : {};
  const agentKind = agent.kind === 'codex' || agent.kind === 'pi' || agent.kind === 'claude' ? agent.kind : null;
  const agentTransport = agent.transport === 'app_server' || agent.transport === 'rpc' || agent.transport === 'sdk' ? agent.transport : null;
  const supportStatus = agent.supportStatus === 'framework_only' || agent.supportStatus === 'experimental' || agent.supportStatus === 'verified' ? agent.supportStatus : 'unavailable';
  return {
    agent: {
      kind: agentKind,
      transport: agentTransport,
      supportStatus,
      capabilitySnapshotId: nullableStringField(agent.capabilitySnapshotId),
    },
    model: {
      sourceId: nullableStringField(model.sourceId),
      id: nullableStringField(model.id),
    },
  };
}

function permissionModeField(value: unknown): NativePermissionMode | undefined {
  return value === 'read-only' || value === 'auto' || value === 'auto-review' || value === 'full-access' ? value : undefined;
}

function conversationAttentionKindField(value: unknown): NativeConversationAttentionKind {
  return value === 'unread' || value === 'completed' || value === 'failed' || value === 'interrupted' ? value : 'none';
}

function conversationStageField(value: unknown): NativeConversationStage | undefined {
  return value === 'created' ||
    value === 'connecting' ||
    value === 'queued' ||
    value === 'running' ||
    value === 'waiting_user' ||
    value === 'waiting_approval' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'paused' ||
    value === 'ready' ||
    value === 'archived'
    ? value
    : undefined;
}

/**
 * 把尚未获得 durable acceptance 的 start envelope 先写入 localStorage。
 * 同一输入即使刷新页面也复用相同 IDs；输入变化才替换 envelope，避免 unknown-outcome 重试创建重复 thread。
 */
export function createNativeConversationStartEnvelopeManager(options: {
  storage?: NativeConversationStartStorage;
  createId: () => string;
  releaseRequest?: (task: Pick<SessionWorkspaceTask, 'id' | 'projectId'>, request: StartNativeConversationRequest) => void;
}): NativeConversationStartEnvelopeManager {
  return {
    prepare(input) {
      if (!options.storage) throw new Error('Native conversation start requires durable local storage.');
      const payload = buildStartNativeConversationPayload(input);
      const fingerprint = startNativeConversationFingerprint(input, payload);
      const storageKey = startNativeConversationStorageKey(input.task);
      const persisted = readPersistedNativeConversationStartEnvelope(options.storage, storageKey);
      if (persisted && persisted.fingerprint === fingerprint && requestMatchesPayload(persisted.request, payload)) return persisted.request;

      const request = { ...payload, idempotencyKey: options.createId(), clientUserMessageId: options.createId() } as StartNativeConversationRequest;
      const envelope: PersistedNativeConversationStartEnvelope = { version: 1, fingerprint, request };
      try {
        options.storage.setItem(storageKey, JSON.stringify(envelope));
      } catch (error) {
        throw Object.assign(new Error(error instanceof Error ? error.message : String(error)), { code: 'ZEUS_NATIVE_CONVERSATION_START_PERSIST_FAILED', cause: error });
      }
      return request;
    },
    clearAccepted(input, request, acceptance, operationIdentity) {
      if (!options.storage || !isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) return false;
      const payload = buildStartNativeConversationPayload(input);
      const fingerprint = startNativeConversationFingerprint(input, payload);
      const storageKey = startNativeConversationStorageKey(input.task);
      const persisted = readPersistedNativeConversationStartEnvelope(options.storage, storageKey);
      if (!persisted || persisted.fingerprint !== fingerprint || persisted.request.idempotencyKey !== request.idempotencyKey || persisted.request.clientUserMessageId !== request.clientUserMessageId) return false;
      try {
        options.storage.removeItem(storageKey);
        options.releaseRequest?.(input.task, request);
        return true;
      } catch {
        // 接受结果已经 durable；保留旧 envelope 只会安全地复用同一 idempotency key。
        return false;
      }
    },
    pending(task) {
      if (!options.storage) return null;
      return readPersistedNativeConversationStartEnvelope(options.storage, startNativeConversationStorageKey(task))?.request ?? null;
    },
    clearPending(task, request, acceptance, operationIdentity) {
      if (!options.storage || !isDurableNativeConversationAcceptance(request, acceptance, operationIdentity)) return false;
      const storageKey = startNativeConversationStorageKey(task);
      const persisted = readPersistedNativeConversationStartEnvelope(options.storage, storageKey);
      if (!persisted || persisted.request.idempotencyKey !== request.idempotencyKey || persisted.request.clientUserMessageId !== request.clientUserMessageId) return false;
      try {
        options.storage.removeItem(storageKey);
        options.releaseRequest?.(task, request);
        return true;
      } catch {
        return false;
      }
    },
    discardPending(task, request) {
      if (!options.storage) return false;
      const storageKey = startNativeConversationStorageKey(task);
      const persisted = readPersistedNativeConversationStartEnvelope(options.storage, storageKey);
      if (!persisted || persisted.request.idempotencyKey !== request.idempotencyKey || persisted.request.clientUserMessageId !== request.clientUserMessageId) return false;
      try {
        options.storage.removeItem(storageKey);
        options.releaseRequest?.(task, request);
        return true;
      } catch {
        return false;
      }
    },
  };
}

function buildStartNativeConversationPayload(input: SessionWorkspaceStartInput): StartNativeConversationPayload {
  const content = input.content.trim();
  if (input.mode === 'create') {
    if (!content && !input.attachments?.length && !input.browserDraft?.submission?.comments.length) throw new Error('Native conversation start content or attachments are required.');
    if (input.source === 'code_review' && (!input.inheritConversationId || !input.model)) {
      throw new Error('Code review requires an inherited conversation and an explicit model.');
    }
    return {
      mode: 'create',
      ...(input.source ? { source: input.source } : {}),
      content,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.browserDraft?.submission ? { browserComments: input.browserDraft.submission.comments, browserCommentContent: input.browserDraft.submission.content } : {}),
      ...(input.conversationContext ? { conversationContext: input.conversationContext } : {}),
      ...(input.inheritConversationId ? { inheritConversationId: input.inheritConversationId } : {}),
      permissionMode: input.permissionMode ?? 'auto',
      collaborationMode: input.collaborationMode ?? 'default',
      ...serviceTierWireOverride(input.serviceTierSelection),
      ...(input.contextCapacityTokens !== undefined ? { contextCapacityTokens: input.contextCapacityTokens } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.agentKind ? { agentKind: input.agentKind } : {}),
      ...(input.goalObjective ? { goalObjective: input.goalObjective } : {}),
      ...(input.skillId ? { skillId: input.skillId } : {}),
      ...(input.pluginReferences?.length ? { pluginReferences: input.pluginReferences } : {}),
      ...(input.skillReferences?.length ? { skillReferences: input.skillReferences } : {}),
      ...(input.computerUseRequested ? { computerUseRequested: true } : {}),
      ...(input.displayText ? { displayText: input.displayText } : {}),
    };
  }
  if (!content) throw new Error('Native conversation resume/reference content is required.');
  if (!input.conversation) throw new Error('An explicit conversation choice is required.');
  if (input.mode === 'resume') {
    if (input.conversation.transportKind !== 'codex_native' || !input.conversation.resumable) throw new Error('The selected conversation is not resumable.');
    return {
      mode: 'resume',
      conversationId: input.conversation.id,
      content,
      collaborationMode: input.collaborationMode ?? input.conversation.collaborationMode ?? 'default',
    };
  }
  const messageIds = [...new Set(input.legacyMessageIds ?? [])];
  if (messageIds.length === 0) throw new Error('Explicit legacy message ids are required.');
  return {
    mode: 'reference_legacy',
    sourceConversationId: input.conversation.legacySourceConversationId ?? input.conversation.id,
    messageIds,
    content,
    permissionMode: input.permissionMode ?? 'auto',
    collaborationMode: input.collaborationMode ?? 'default',
  };
}

function startNativeConversationFingerprint(input: SessionWorkspaceStartInput, payload: StartNativeConversationPayload): string {
  return JSON.stringify({ projectId: input.task.projectId, taskId: input.task.id, payload });
}

function startNativeConversationStorageKey(task: Pick<SessionWorkspaceTask, 'id' | 'projectId'>): string {
  return `zeus.native-conversation-start:v1:${encodeURIComponent(task.projectId)}:${encodeURIComponent(task.id)}`;
}

function readPersistedNativeConversationStartEnvelope(storage: NativeConversationStartStorage, storageKey: string): PersistedNativeConversationStartEnvelope | null {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedNativeConversationStartEnvelope>;
    if (parsed.version !== 1 || typeof parsed.fingerprint !== 'string' || !isStartNativeConversationRequest(parsed.request)) return null;
    return parsed as PersistedNativeConversationStartEnvelope;
  } catch {
    return null;
  }
}

function isStartNativeConversationRequest(value: unknown): value is StartNativeConversationRequest {
  if (typeof value !== 'object' || value === null) return false;
  const request = value as Partial<StartNativeConversationRequest>;
  if (typeof request.idempotencyKey !== 'string' || !request.idempotencyKey || typeof request.clientUserMessageId !== 'string' || !request.clientUserMessageId || typeof request.content !== 'string') return false;
  if (request.mode === 'create') {
    return (
      (Boolean(request.content.trim()) || (Array.isArray(request.attachments) && request.attachments.length > 0) || (Array.isArray(request.browserComments) && request.browserComments.length > 0)) &&
      (request.browserComments === undefined || (Array.isArray(request.browserComments) && request.browserComments.length <= 200 && request.browserComments.every(isRecord))) &&
      (request.browserCommentContent === undefined || typeof request.browserCommentContent === 'string') &&
      (request.source === undefined || request.source === 'code_review') &&
      (request.skillId === undefined || (typeof request.skillId === 'string' && /^[a-f0-9]{32}$/u.test(request.skillId))) &&
      (request.inheritConversationId === undefined || (typeof request.inheritConversationId === 'string' && Boolean(request.inheritConversationId))) &&
      (request.source !== 'code_review' ||
        (typeof request.inheritConversationId === 'string' &&
          Boolean(request.inheritConversationId) &&
          typeof request.model === 'string' &&
          Boolean(request.model) &&
          (request.effort === undefined || typeof request.effort === 'string') &&
          (request.agentKind === 'codex' || request.agentKind === 'pi' || request.agentKind === 'copilot' || request.agentKind === 'antigravity' || request.agentKind === 'grok'))) &&
      permissionModeField(request.permissionMode) !== undefined &&
      (request.collaborationMode === 'default' || request.collaborationMode === 'plan') &&
      serviceTierOverrideField(request.serviceTier) &&
      (request.goalObjective === undefined || (typeof request.goalObjective === 'string' && Boolean(request.goalObjective.trim()) && [...request.goalObjective].length <= 4_000)) &&
      isPluginSkillReferences(request.pluginReferences) &&
      isSkillReferences(request.skillReferences) &&
      (request.computerUseRequested === undefined || typeof request.computerUseRequested === 'boolean') &&
      (request.displayText === undefined || typeof request.displayText === 'string')
    );
  }
  if (!request.content.trim()) return false;
  if (request.mode === 'resume') return typeof request.conversationId === 'string' && Boolean(request.conversationId) && (request.collaborationMode === 'default' || request.collaborationMode === 'plan');
  return (
    request.mode === 'reference_legacy' &&
    typeof request.sourceConversationId === 'string' &&
    Boolean(request.sourceConversationId) &&
    Array.isArray(request.messageIds) &&
    request.messageIds.length > 0 &&
    request.messageIds.every((messageId) => typeof messageId === 'string' && Boolean(messageId)) &&
    permissionModeField(request.permissionMode) !== undefined &&
    (request.collaborationMode === 'default' || request.collaborationMode === 'plan')
  );
}

function serviceTierOverrideField(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && Boolean(value.trim()));
}

function requestMatchesPayload(request: StartNativeConversationRequest, payload: StartNativeConversationPayload): boolean {
  const requestPayload: Record<string, unknown> = { ...request };
  delete requestPayload.idempotencyKey;
  delete requestPayload.clientUserMessageId;
  return JSON.stringify(requestPayload) === JSON.stringify(payload);
}

export function isDurableNativeConversationAcceptance(
  request: Pick<StartNativeConversationRequest | StartProjectConversationRequest, 'idempotencyKey'>,
  acceptance: NativeOperationAcceptance,
  operationIdentity = request.idempotencyKey,
): boolean {
  return (
    acceptance.operation.status === 'accepted' &&
    typeof acceptance.operation.id === 'string' &&
    acceptance.operation.id.length > 0 &&
    typeof request.idempotencyKey === 'string' &&
    request.idempotencyKey.length > 0 &&
    acceptance.operation.idempotencyKey === operationIdentity &&
    typeof acceptance.conversation.id === 'string' &&
    acceptance.conversation.id.length > 0
  );
}

export interface NewConversationDraft {
  /** 同一草稿首次发送的时间，恢复失败草稿时沿用原消息边界。 */
  firstSubmission?: { scope: string; at: string };
  /** 浏览器身份、显示状态和批注随输入草稿一起恢复。 */
  browserDraft?: NewConversationBrowserDraft;
  /** 返回创建界面时恢复浏览器工作面。 */
  browserOpen?: boolean;
  worktreeDrafts?: Record<string, ConversationWorktreeOptions>;
  /** 用户在当前草稿中显式手选过来源分支的仓库，其余仓库跟随实时 HEAD。 */
  worktreeSourceOverrides?: Record<string, string[]>;
  /** 草稿中的模型配置所属项目，切换项目时不能沿用。 */
  runtimeProjectId?: string;
  /** 上下文容量以 Token 为单位，空值使用模型默认。 */
  contextCapacityTokens?: number | null;
  content: string;
  attachments: NativeConversationAttachment[];
  permissionMode: NativePermissionMode;
  collaborationMode: NativeCollaborationMode;
  selectedModelId: string;
  selectedEffort: string;
  serviceTierSelection: NativeServiceTierSelection;
  goalInputOpen: boolean;
  tokenDraft: { current: import('./StructuredComposerInput.js').StructuredToken[] };
  /** 已交给首发命令的输入只由当前页面及原命令恢复。 */
  submitted?: boolean;
}

/** 新对话的可编辑草稿和已离开页面的失败草稿各自保留。 */
export interface NewConversationDraftStore {
  /** 编辑中的草稿沿用项目入口和任务入口各自的恢复规则。 */
  active: Map<string, NewConversationDraft>;
  /** 失败草稿只在原项目或任务的空输入入口恢复，按失败顺序保留。 */
  failed: Map<NewConversationDraft, string>;
}

export interface SessionWorkspaceProps {
  /** 控制器接管后在同一会话的底部打开原答复表单。 */
  asyncQuestionNavigation?: AsyncQuestionNavigation;
  /** 搜索结果定位真实会话中命中消息的所属轮次。 */
  searchTurnNavigation?: ConversationTranscriptProps['searchTurnNavigation'];
  /** 外部选区进入侧栏后聚焦该会话输入框，不影响主会话。 */
  focusComposerRequest?: string;
  /** 右侧会话复用上层客户端与会话创建能力。 */
  renderSideQuestion?: (
    state: SideQuestionState,
    onChange: Dispatch<SetStateAction<SideQuestionState | null>>,
    visible: boolean,
    fullWidth: boolean,
    onFullWidthChange: (value: boolean) => void,
    onClose: () => void,
    toolbarHost: HTMLElement | null,
  ) => ReactNode;
  /** 仅主输入框消费这份独立建议设置。 */
  inputSuggestionSettings?: import('@zeus/shared').InputSuggestionSettings;
  /** 客户端由真实会话身份绑定轮次请求，不接收任意预测材料。 */
  onGenerateInputSuggestion?: ConversationComposerProps['onGenerateInputSuggestion'];
  gitContext?: { client: DashboardClient; project: ProjectRecord };
  newConversationDrafts?: NewConversationDraftStore;
  language: SessionUiLanguage;
  /** 新建项目会话工作树时使用的全局分支前缀。 */
  taskBranchPrefix?: string;
  state: NativeSessionState | null;
  /** 真实会话用 selector 子组件订阅；本地创建态继续直接使用 state。 */
  stateController?: SessionController;
  conversation: NativeConversationChoice | null;
  task: SessionWorkspaceTask | null;
  owner?: SessionConversationOwner;
  projectPath?: string;
  terminalClient?: SessionTerminalClient;
  tasks?: SessionWorkspaceTask[];
  projects?: readonly Pick<ProjectRecord, 'id' | 'name' | 'localPath'>[];
  choices?: NativeConversationChoice[];
  /** 附带侧边栏会话的实时运行态，供环境入口状态图标复用。 */
  sideQuestionRuntimeState?: ConversationTreeRuntimeState;
  suppressComposer?: boolean;
  /** 历史快照阶段：只读正文和过程，不恢复旧队列；用户首次发送后原地进入活动态。 */
  historyOnly?: boolean;
  /** 历史入口的稳定身份；续聊后仍用于补齐旧轮次的持久化计划。 */
  projectPersistedPlans?: boolean;
  /** 任务内已展示标题与状态，会话只保留自身操作栏。 */
  embeddedInTask?: boolean;
  /** 外部容器已自绘顶栏时隐藏内层会话顶栏，避免重复占位。 */
  headerHidden?: boolean;
  /** 隐藏内层顶栏时将当前会话信息入口挂载到外部顶栏槽位。 */
  informationHost?: HTMLElement | null;
  quickActionsSuppressed?: boolean;
  taskManagementStatusChangeBusy?: boolean;
  readOnlyGate?: SessionReadOnlyGate;
  capabilities?: CodexConversationCapabilities | null;
  /** 权威子线程预读结果；实时连接失败时仍允许只读打开智能体。 */
  subagentListSnapshot?: NativeSubagentListSnapshot | null;
  /** 目标正文尚未水合时，在输入区上方显示轻量状态。 */
  transcriptLoading?: boolean;
  choicesKnown?: boolean;
  legacyMessages?: Record<string, Array<{ id: string; role: string; content: string }>>;
  loadState?: 'empty' | 'loading' | 'error';
  loadError?: string | null;
  autoFocusNewConversation?: boolean;
  /** 正文可见性携带已看见的实际轮次，用于确认对应的提醒。 */
  onLatestContentVisibilityChange?: (projectId: string, conversationId: string, visible: boolean, turnId?: string | null) => void;
  /** 隐藏的侧栏仍可保持挂载，但不能确认已读。 */
  contentVisible?: boolean;
  creationStatus?: SessionCreationStatus;
  actions?: SessionWorkspaceActions;
}

/** 终态任务的恢复操作及其进行中、失败状态。 */
export interface SessionReadOnlyGate {
  actionLabel: string;
  busy?: boolean;
  error?: string | null;
  onAction: () => void | Promise<void>;
}

type SessionStateSelectorFactory = () => (state: NativeSessionState) => NativeSessionState;

function useOptionalSessionStateSlice(controller: SessionController | undefined, fallbackState: NativeSessionState, selectorFactory: SessionStateSelectorFactory): NativeSessionState {
  const retainedVisible = useContext(ConversationVisibilityContext);
  const selector = useMemo(selectorFactory, [controller, selectorFactory]);
  const fallbackRef = useRef(fallbackState);
  fallbackRef.current = fallbackState;
  const cache = useMemo<{ source: NativeSessionState | null; selection: NativeSessionState | null }>(() => ({ source: null, selection: null }), [controller, selector]);
  const subscribe = useCallback((listener: () => void) => (retainedVisible ? (controller?.subscribe(listener) ?? (() => undefined)) : () => undefined), [controller, retainedVisible]);
  const getSnapshot = useCallback(() => {
    if (!retainedVisible && cache.selection !== null) return cache.selection;
    const source = controller?.getState() ?? fallbackRef.current;
    if (cache.source !== source || cache.selection === null) {
      cache.source = source;
      cache.selection = selector(source);
    }
    return cache.selection;
  }, [cache, controller, retainedVisible, selector]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const SessionTranscriptProjection = memo(function SessionTranscriptProjection(props: Omit<ConversationTranscriptProps, 'state'> & { state: NativeSessionState; controller?: SessionController }) {
  const { controller, state: fallbackState, ...transcriptProps } = props;
  const state = useOptionalSessionStateSlice(controller, fallbackState, createConversationTranscriptStateSelector);
  return <ConversationTranscript {...transcriptProps} state={state} onLoadNavigation={controller?.loadNavigation} onLoadNavigationTurn={controller?.loadNavigationTurn} onSaveSystemMessage={controller?.saveSystemMessage} />;
});

/** 任务会话和新对话共用配置模型按钮，由当前会话处理配置完成后的刷新。 */
function ConfigureModelButton(props: { language: SessionUiLanguage; onClick: () => void; disabled?: boolean }) {
  return (
    <Button unstyled type="button" className="session-configure-model-button" aria-haspopup="dialog" disabled={props.disabled} onClick={props.onClick}>
      {props.language === 'zh-CN' ? '配置模型' : 'Set up models'}
    </Button>
  );
}

const SessionComposerProjection = memo(function SessionComposerProjection(props: Omit<ConversationComposerProps, 'state'> & { state: NativeSessionState; controller?: SessionController }) {
  const { controller, state: fallbackState, ...composerProps } = props;
  const state = useOptionalSessionStateSlice(controller, fallbackState, createConversationComposerStateSelector);
  return <ConversationComposer {...composerProps} state={state} />;
});

/** 排队卡片独立订阅队列，避免输入编辑器跟随队列操作重建。 */
const SessionQueueProjection = memo(function SessionQueueProjection(props: Omit<QueuedConversationMessagesProps, 'state'> & { state: NativeSessionState; controller?: SessionController }) {
  const { controller, state: fallbackState, ...queueProps } = props;
  const state = useOptionalSessionStateSlice(controller, fallbackState, createConversationQueueStateSelector);
  return <QueuedConversationMessages key={JSON.stringify([state.projectId, state.conversationId])} {...queueProps} state={state} />;
});

const labels = {
  'zh-CN': {
    workspace: '会话工作区',
    loading: '正在加载会话',
    refreshing: '正在刷新会话',
    reconnecting: '正在重新连接',
    reconnectingAttempt: (attempt: number) => `正在重新连接 · 第 ${Math.max(1, attempt)} 次`,
    failed: '连接失败',
    failureHelp: '连接已中断。重新连接后才能读取最新对话。',
    loadFailureHelp: '会话读取未完成。请重新加载，当前草稿会继续保留。',
    refreshFailureHelp: '后台刷新失败，当前仍显示上次成功读取的内容。',
    serverBusy: '服务繁忙',
    serverBusyHelp: '服务暂时繁忙。请稍候片刻，然后重新连接。',
    details: '详情',
    retry: '重新连接',
    reload: '重新加载',
    ready: '已就绪',
    queued: '待发送',
    starting: '正在开始',
    working: '正在处理',
    answering: '正在回答',
    approval: '需要审批',
    input: '需要回答',
    interruptConfirm: '再次按 Escape 停止',
    interrupting: '正在停止',
    turnFailed: '本轮失败',
    newConversation: '新建会话',
    newGreeting: '今天想做什么？',
    newInput: '发送消息',
    newPlaceholder: '输入消息，Enter 发送，Shift+Enter 换行',
    send: '发送',
    createGoal: '创建目标',
    goalInput: '目标内容',
    goalPlaceholder: '说明要达成什么、如何验证，以及何时停止',
    exitGoal: '退出目标输入',
    attach: '添加附件',
    removeAttachment: '移除附件',
    runtimeDetails: '运行详情',
    model: '模型',
    cacheHitRate: '缓存 Token 命中率',
    contextUsage: '上下文占用',
    priceCoverage: '费用覆盖率',
    priceCatalogDate: '价格目录日期',
    priceSource: '价格来源',
    cwd: '当前目录',
    branch: '当前分支',
    sessionId: '会话 ID',
    jsonlPath: 'JSONL 文件',
    nonGitDirectory: '非 Git 目录',
    unavailable: '不可用',
    mcpStartup: 'MCP 启动状态',
    legacyTranscript: '只读旧会话记录',
    unsynced: '未同步',
    exactValue: '精确值',
  },
  'en-US': {
    workspace: 'Conversation workspace',
    loading: 'Loading conversation',
    refreshing: 'Refreshing conversation',
    reconnecting: 'Reconnecting',
    reconnectingAttempt: (attempt: number) => `Reconnecting · attempt ${Math.max(1, attempt)}`,
    failed: 'Connection failed',
    failureHelp: 'The connection was interrupted. Reconnect to load the latest conversation.',
    loadFailureHelp: 'The conversation did not finish loading. Reload it; the current draft remains saved.',
    refreshFailureHelp: 'Background refresh failed. The last successfully loaded content remains visible.',
    serverBusy: 'Server busy',
    serverBusyHelp: 'The server is temporarily busy. Wait briefly, then reconnect.',
    details: 'Details',
    retry: 'Reconnect',
    reload: 'Reload',
    ready: 'Ready',
    queued: 'Queued',
    starting: 'Starting',
    working: 'Working',
    answering: 'Answering',
    approval: 'Approval required',
    input: 'Input required',
    interruptConfirm: 'Press Escape again to stop',
    interrupting: 'Stopping',
    turnFailed: 'Turn failed',
    newConversation: 'New conversation',
    newGreeting: 'What do you want to work on today?',
    newInput: 'Send a message',
    newPlaceholder: 'Type a message. Enter to send, Shift+Enter for a newline.',
    send: 'Send',
    createGoal: 'Create goal',
    goalInput: 'Goal objective',
    goalPlaceholder: 'Describe the outcome, validation, and stopping condition',
    exitGoal: 'Exit goal input',
    attach: 'Add attachment',
    removeAttachment: 'Remove attachment',
    runtimeDetails: 'Run details',
    model: 'Model',
    cacheHitRate: 'Cached-token hit rate',
    contextUsage: 'Context usage',
    priceCoverage: 'Price coverage',
    priceCatalogDate: 'Price catalog date',
    priceSource: 'Price source',
    cwd: 'Current directory',
    branch: 'Current branch',
    sessionId: 'Session ID',
    jsonlPath: 'JSONL file',
    nonGitDirectory: 'Not a Git directory',
    unavailable: 'Unavailable',
    mcpStartup: 'MCP startup',
    legacyTranscript: 'Read-only legacy transcript',
    unsynced: 'Not synced',
    exactValue: 'exact value',
  },
} as const;

export interface SessionHeaderSnapshot {
  conversationId: string;
  title: string;
  contextLabel: string | null;
  taskId: string | null;
  taskManagementStatus: SessionWorkspaceTask['managementStatus'] | null;
  taskManagementStatusOptions: SessionWorkspaceTask['managementStatusOptions'];
}

export function createSessionHeaderSnapshot(conversation: NativeConversationChoice | null, task: SessionWorkspaceTask | null, owner?: SessionConversationOwner, language: 'zh-CN' | 'en-US' = 'zh-CN'): SessionHeaderSnapshot | null {
  if (!conversation) return null;
  const taskId = task?.id ?? (owner?.kind === 'task' ? owner.taskId : conversation.taskId);
  const taskTitle = task?.title ?? (owner?.kind === 'task' ? owner.taskTitle : null);
  return {
    conversationId: conversation.id,
    title: conversationDisplayTitle(conversation.title, taskTitle, language),
    contextLabel: owner?.projectName ?? conversation.summary ?? conversation.projectId,
    taskId,
    taskManagementStatus: task?.managementStatus ?? null,
    taskManagementStatusOptions: task?.managementStatusOptions,
  };
}

/** 旧会话没有虚拟行，直接保存正文容器的阅读位置。 */
function LegacyConversationTranscript(props: { label: string; children: ReactNode }) {
  /** 只读正文与原生会话一样在切回时恢复。 */
  const readingScroll = useReadingScroll('legacy-transcript');
  return (
    <section ref={readingScroll} className="session-legacy-transcript" role="log" aria-live="off" aria-label={props.label}>
      {props.children}
    </section>
  );
}

/** 记忆最近一次实测有效工作区宽度，供冷切新会话首帧即排定常驻环境栏，消除 0→实测宽的二次重排。 */
let lastMeasuredBrowserLayoutWidth = 0;

export function SessionWorkspace(props: SessionWorkspaceProps) {
  /** 保留槽位在后台时暂停全局快捷键、终端显示与尺寸回流。 */
  const retainedVisible = useContext(ConversationVisibilityContext);
  const effectiveContentVisible = props.contentVisible !== false && retainedVisible;
  const copy = labels[props.language];
  const actions = props.actions ?? {};
  const owner: SessionConversationOwner | undefined = props.owner ?? (props.task ? { kind: 'task', projectId: props.task.projectId, projectName: props.task.projectId, taskId: props.task.id, taskTitle: props.task.title } : undefined);
  const composerRef = useRef<ComposerInputHandle | null>(null);
  /** 稳定导航身份让临时会话接管和会话切换都能恢复各自的面板。 */
  const navigationId = props.conversation?.navigationId ?? props.conversation?.id;
  const workspaceIdentityRef = useRef(props.conversation?.id ?? null);
  workspaceIdentityRef.current = props.conversation?.id ?? null;
  const responseGuard = useRef(createRequestResponseGuard()).current;
  const escapeController = useRef(createSessionEscapeController()).current;
  const interruptResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 嵌入的独立会话各自处理键盘，不把 Escape 传给主会话。 */
  const workspaceRootRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (props.focusComposerRequest) composerRef.current?.focus();
  }, [props.focusComposerRequest]);
  const contextReturnFocusRef = useRef<HTMLElement | null>(null);
  const terminalReturnFocusRef = useRef<HTMLElement | null>(null);
  const browserConversationId = props.state?.conversationId ?? props.conversation?.id;
  const cachedBrowserSnapshot = readCachedBrowserSnapshot(browserConversationId);
  const browserSnapshotRef = useRef<ZeusBrowserConversationSnapshot | null>(cachedBrowserSnapshot);
  if (cachedBrowserSnapshot && browserSnapshotRef.current?.conversationId !== browserConversationId) {
    browserSnapshotRef.current = cachedBrowserSnapshot;
  }
  /** 防止关闭后的空标签通知重复触发同一会话的清理。 */
  const closingBrowserConversationsRef = useRef(new Set<string>());
  const initialRestoredBrowser = Boolean(browserConversationId && cachedBrowserSnapshot?.openRequested && cachedBrowserSnapshot.tabs.length > 0);
  const [requestErrors, setRequestErrors] = useState<Record<string, string>>({});
  /** 只为当前会话主动提交的修改意见保留原计划卡。 */
  const [planRefinement, setPlanRefinement] = useState<{ conversationId: string | null; request: NativePlanImplementationRequest } | null>(null);
  /** 底部切换时量取接替内容的自然高度。 */
  const bottomInputRef = useRef<HTMLDivElement>(null);
  /** 悬浮底栏总容器，用于同步正文底缘留白与有效视口高度。 */
  const bottomDockRef = useRef<HTMLDivElement>(null);
  const [interruptArmed, setInterruptArmed] = useState(false);
  /** 打开的工作区与源码标签属于会话，切换或卸载不自动关闭。 */
  const {
    contextWorkspace,
    setContextWorkspace,
    contextFullWidth: requestedContextFullWidth,
    setContextFullWidth,
    environmentCollapsed,
    setEnvironmentCollapsed,
    imagePreviewRequest,
    setImagePreviewRequest,
    sourceWorkspaceState,
    setSourceWorkspaceState,
    sideQuestionState,
    setSideQuestionState,
  } = useSessionContextWorkspace(props.conversation?.projectId, navigationId, initialRestoredBrowser, props.conversation?.id);
  /** 附带侧边栏会话的实时目录与状态，用于环境入口单行图标展示。 */
  const liveSideQuestionConversation = useMemo(() => {
    const targetId = sideQuestionState?.conversation?.id;
    const fromChoices = targetId
      ? props.choices?.find((choice) => choice.id === targetId && !choice.archived)
      : props.conversation
        ? props.choices?.find((choice) => choice.sourceConversationId === props.conversation?.id && !choice.archived)
        : undefined;
    return fromChoices ?? (sideQuestionState?.conversation && !sideQuestionState.conversation.archived ? sideQuestionState.conversation : null);
  }, [props.choices, props.conversation, sideQuestionState?.conversation]);
  const sideQuestionStatus = useMemo<SessionQuickActionsSideQuestionStatus | undefined>(() => {
    if (!liveSideQuestionConversation) return undefined;
    const runtimeState = resolveConversationTreeRuntimeState(liveSideQuestionConversation, props.sideQuestionRuntimeState ? { [liveSideQuestionConversation.id]: props.sideQuestionRuntimeState } : undefined);
    const presentation = conversationStatusPresentation(liveSideQuestionConversation, runtimeState, props.language);
    if (presentation) return { kind: 'status', status: presentation.status, label: presentation.label };
    return { kind: 'idle', label: props.language === 'zh-CN' ? '已有侧边栏会话' : 'Has sidebar conversation' };
  }, [liveSideQuestionConversation, props.language, props.sideQuestionRuntimeState]);
  /** 已展开的浏览器随整个会话入场，跳过侧栏的二次滑入。 */
  const contextRestoredRef = useRef(contextWorkspace.kind === 'browser');
  useEffect(() => {
    if (!props.renderSideQuestion || !props.conversation || sideQuestionState) return;
    /** 完整目录保留侧栏身份；新窗口也能恢复已有主子会话，而非新建同名会话。 */
    const conversation = props.choices?.find((choice) => choice.sourceConversationId === props.conversation?.id && !choice.archived);
    if (conversation) restoreSideQuestionWorkspace({ ...props.conversation, navigationId }, conversation, false, contextWorkspaceRef.current);
  }, [props.renderSideQuestion, props.conversation, props.choices, navigationId, sideQuestionState]);
  /** 关闭上下文工作区失败时保留当前工作面，并在本会话内说明原因。 */
  const [contextWorkspaceError, setContextWorkspaceError] = useState<unknown>(null);
  const contextWorkspaceRef = useRef<SessionContextWorkspace>(contextWorkspace);
  contextWorkspaceRef.current = contextWorkspace;
  const [quickActionsPersistentHost, setQuickActionsPersistentHost] = useState<HTMLDivElement | null>(null);
  /** 仅用户点击环境入口展开/收起时启用占位过渡，冷切与改窗宽一次排定宽度避免逐帧回流。 */
  const [environmentToggleAnimated, setEnvironmentToggleAnimated] = useState(false);
  /** 右侧工作面的标签和标题直接挂在会话顶栏。 */
  const [contextToolbarHost, setContextToolbarHost] = useState<HTMLDivElement | null>(null);
  /** 审阅顶栏承载环境卡的交付入口，退出期间与顶栏一起保留。 */
  const [turnDiffDeliveryHost, setTurnDiffDeliveryHost] = useState<HTMLSpanElement | null>(null);
  /** 环境卡在浏览器旁占用实际空间，避免遮盖原生网页。 */
  const [browserEnvironmentHost, setBrowserEnvironmentHost] = useState<HTMLDivElement | null>(null);
  /** 分栏比例属于本机阅读偏好，跨会话和重启恢复。 */
  const [browserPaneShare, setBrowserPaneShare] = useState(() => {
    try {
      /** 非法或缺失的偏好回退到默认比例。 */
      const saved = Number(browserConversationStorage()?.getItem('zeus.session-context.pane-share'));
      return Number.isFinite(saved) && saved >= 38 && saved <= 72 ? saved : 56;
    } catch {
      return 56;
    }
  });
  const [browserResizing, setBrowserResizing] = useState(false);
  const [quickActionsPopoverOpen, setQuickActionsPopoverOpen] = useState(false);
  const [worktreeReclaimed, setWorktreeReclaimed] = useState(false);
  const [terminalOpen, setTerminalOpen] = useSessionTerminalVisibility(props.conversation?.projectId, navigationId);
  const [terminalMounted, setTerminalMounted] = useState(false);
  const [terminalFocusRequest, setTerminalFocusRequest] = useState(0);
  const [browserLayoutWidth, setBrowserLayoutWidth] = useState(() => lastMeasuredBrowserLayoutWidth);
  const [goalPanelOpen, setGoalPanelOpen] = useState(false);
  const [goalBusy, setGoalBusy] = useState(false);
  const [goalError, setGoalError] = useState<string | null>(null);
  const [localSubmissionRevision, setLocalSubmissionRevision] = useState(0);
  const browserSplitRef = useRef<HTMLDivElement | null>(null);
  const browserResizeActiveRef = useRef(false);
  const browserResizeFrameRef = useRef<number | null>(null);
  const browserResizePendingXRef = useRef<number | null>(null);
  /** 项目工具覆盖底部时只协调焦点，保留会话工作面的尺寸和全宽偏好。 */
  const projectTools = useContext(ProjectToolContext);
  /** 仅当前可见的会话工作面可以占用全宽。 */
  const contextFullWidth = requestedContextFullWidth;
  /** 退出期间保留工作面身份，工作面切换后旧关闭请求立即失效。 */
  const [closingContext, setClosingContext] = useState<SessionContextWorkspace | null>(null);
  /** 浏览器关闭前先冻结一帧原生画面，避免退场滑出时闪白。 */
  const browserPrepareCloseRef = useRef<(() => Promise<void>) | null>(null);
  const browserClosePendingRef = useRef<SessionContextWorkspace | null>(null);
  const contextExit = closingContext === contextWorkspace ? closingContext : null;
  const contextClosing = contextExit !== null;
  /** 窄窗搜索临时让出被覆盖的正文，保留右侧草稿、文件与浏览器标签。 */
  const [hiddenSearchPanel, setHiddenSearchPanel] = useState<SessionContextWorkspace | null>(null);
  const hiddenSearchPanelRef = useRef(hiddenSearchPanel);
  hiddenSearchPanelRef.current = hiddenSearchPanel;
  /** 交互在收拢开始时关闭，画面在收拢结束时移除。 */
  const contextOpen = hiddenSearchPanel !== contextWorkspace && contextWorkspace.kind !== 'none' && !contextClosing;
  /** 加号菜单可以晚一帧填充，点击文件无需先遍历整段会话。 */
  const showSourceMenu = useDeferredValue(contextWorkspace.kind === 'source', false);
  const sourceItems = showSourceMenu && contextWorkspace.kind === 'source' ? props.state?.items : undefined;
  const sourceFiles = useMemo(() => {
    const files = new Map<string, ConversationResource>();
    for (const item of Object.values(sourceItems ?? {})) {
      for (const resource of item.resources) if (resource.kind === 'file' && isConversationSourcePreviewable(resource.projectRelativePath)) files.set(resource.id, resource);
    }
    return [...files.values()];
  }, [sourceItems]);
  /** 所有右侧分栏统一使用固定定宽与 GPU 位移退场，退场结束后再卸载。 */
  const { ref: contextMotionRef, present: contextPresent } = useMotionPresence<HTMLElement>(contextOpen);
  /** 关闭全宽面板时立即恢复正文的交互。 */
  const contextCoversConversation = contextOpen && (contextFullWidth || browserLayoutWidth <= 840);
  const searchNavigation = props.searchTurnNavigation;
  const mainSearchNavigation = searchNavigation && searchNavigation.target.conversationId === props.conversation?.id ? searchNavigation : undefined;
  useLayoutEffect(() => {
    if (!searchNavigation) return;
    if (mainSearchNavigation && contextCoversConversation && browserLayoutWidth > 0) {
      if (browserLayoutWidth > 840) setContextFullWidth(false);
      else setHiddenSearchPanel(contextWorkspace);
    } else if (!mainSearchNavigation && sideQuestionState?.conversation?.id === searchNavigation.target.conversationId && (!contextOpen || contextWorkspace.kind !== 'question')) {
      setContextWorkspace({ kind: 'question' });
    }
  }, [searchNavigation, mainSearchNavigation, contextCoversConversation, browserLayoutWidth, contextWorkspace, contextOpen, sideQuestionState?.conversation?.id, setContextFullWidth, setContextWorkspace]);
  /** 通知待答问题指向当前主会话的侧边栏会话时，若右栏已收起则立即展开。 */
  const asyncQuestionNavigation = props.asyncQuestionNavigation;
  useLayoutEffect(() => {
    if (!asyncQuestionNavigation || asyncQuestionNavigation.target.conversationId === props.conversation?.id) return;
    if (sideQuestionState?.conversation?.id === asyncQuestionNavigation.target.conversationId && (!contextOpen || contextWorkspace.kind !== 'question')) {
      setContextWorkspace({ kind: 'question' });
    }
  }, [asyncQuestionNavigation, props.conversation?.id, sideQuestionState?.conversation?.id, contextOpen, contextWorkspace.kind, setContextWorkspace]);
  /** 支持顶栏挂载的工作面在退出期间继续显示标签及标题。 */
  const contextToolbarPresent = contextPresent && contextWorkspace.kind !== 'none';
  /** 阅读回执使用持久项目身份，不使用面板导航身份。 */
  const contentProjectId = props.conversation?.projectId;
  /** 正文会话身份在提醒字段刷新时保持稳定。 */
  const contentConversationId = props.conversation?.id;
  /** 可见事实携带正文身份；全宽上下文或隐藏侧栏不代表用户读过正文。 */
  const reportLatestContentVisibility = useCallback(
    (visible: boolean, turnId?: string | null): void => {
      if (!contentProjectId || !contentConversationId) return;
      props.onLatestContentVisibilityChange?.(contentProjectId, contentConversationId, visible && effectiveContentVisible && !contextCoversConversation, turnId);
    },
    [contentProjectId, contentConversationId, contextCoversConversation, effectiveContentVisible, props.onLatestContentVisibilityChange],
  );
  useEffect(() => () => reportLatestContentVisibility(false), [reportLatestContentVisibility]);
  /** 通用文件同属审阅，原生焦点通知继续沿用源码类别。 */
  const contextActivityKind = contextWorkspace.kind === 'file' ? 'source' : contextWorkspace.kind;
  const browserOpen = contextOpen && contextWorkspace.kind === 'browser';
  if (contextWorkspace.kind !== 'browser' && contextRestoredRef.current) {
    contextRestoredRef.current = false;
  }
  const contextRestored = browserOpen && contextRestoredRef.current;
  const browserPresent = contextPresent && contextWorkspace.kind === 'browser';
  const planWorkspaceItem = contextWorkspace.kind === 'plan' ? contextWorkspace.item : null;
  const sessionReady = props.state != null;
  const resolvedBrowserTargetWidth = resolveBrowserTargetWidth(browserLayoutWidth, browserPaneShare, contextFullWidth);
  /** 退场期间保留分栏自身宽度悬在上方滑出，正文与环境卡在首帧同步归位。 */
  const keepContextWidth = contextPresent;
  const conversationColumnWidth = Math.max(0, browserLayoutWidth - (contextOpen ? resolvedBrowserTargetWidth : 0));
  const currentHeader = useMemo(() => createSessionHeaderSnapshot(props.conversation, props.task, owner, props.language), [owner, props.conversation, props.task, props.language]);
  const displayedHeader = currentHeader;
  // 本地缓存只支撑会话重挂载的首帧；没有待确认用户修改时，后续以服务端快照为权威。
  const [composerRuntimeSettings, setComposerRuntimeSettings] = useState<ComposerRuntimeSettings | null>(
    () => readConversationNextTurnSettings(browserConversationStorage(), props.conversation?.projectId ?? '', props.conversation?.id ?? '') ?? composerRuntimeSettingsFromState(props.state, props.capabilities, props.conversation),
  );
  const composerRuntimeSettingsDirtyRef = useRef(false);
  const lastNextTurnSettingsSyncRef = useRef<string | null>(null);
  const previousBlockingInteractionCountRef = useRef(0);
  const composerFocusRestorationPendingRef = useRef(false);
  const legacy = props.conversation && props.conversation.transportKind !== 'codex_native';
  /** 首帧按正文列宽与折叠偏好直接锁定常驻卡占位，不等 portal 挂载后再从 0 扩到 332px。 */
  const persistentQuickActionsOpen = !legacy && Boolean(props.conversation && props.state) && !props.quickActionsSuppressed && !environmentCollapsed && conversationColumnWidth >= PERSISTENT_CARD_MIN_COLUMN_WIDTH;
  /** 旧会话复用已读取的正文，通知不会为确认已读而重新启动执行。 */
  const legacyMessages = props.conversation ? (props.legacyMessages?.[props.conversation.legacySourceConversationId ?? props.conversation.id] ?? []) : [];
  /** 旧会话的底部标记提供与原生正文相同的可见证据。 */
  const legacyLatestContentRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    /** 回调与当前会话身份绑定，卸载时撤销旧会话的可见状态。 */
    const report = reportLatestContentVisibility;
    if (!legacy || !props.onLatestContentVisibilityChange) return;
    report(false);
    /** 没有成功加载正文时保留未读，加载失败不确认。 */
    const marker = legacyLatestContentRef.current;
    if (!marker || !legacyMessages.length || props.loadState === 'loading' || props.loadState === 'error' || typeof IntersectionObserver === 'undefined') return;
    /** 实际滚动到已加载内容的末尾才允许确认。 */
    const observer = new IntersectionObserver((entries) => report(entries[0]?.isIntersecting === true));
    observer.observe(marker);
    return () => {
      observer.disconnect();
      report(false);
    };
  }, [legacy, legacyMessages.length, props.loadState, props.conversation?.id, props.onLatestContentVisibilityChange, reportLatestContentVisibility]);
  // 终端只依赖稳定的项目与会话身份；已正常回收的工作目录不再暴露终端入口与快捷键。
  const terminalAvailable = Boolean(props.terminalClient && props.conversation && props.projectPath && !legacy && !worktreeReclaimed);
  /** 工具收起后恢复可见入口；环境卡因布局变化收起时返回其顶部按钮，禁用自动滚屏避免破坏阅读位置。 */
  const restoreToolFocus = useCallback((target: HTMLElement | null): void => {
    requestAnimationFrame(() => {
      if (target?.isConnected && target.getClientRects().length && !target.closest('[inert], [hidden], [aria-hidden="true"]')) {
        target.focus({ preventScroll: true });
        return;
      }
      /** 只在当前会话内查找折叠入口，避免将焦点移到另一个会话。 */
      const environmentTrigger = target ? browserSplitRef.current?.closest('.session-workspace-root')?.querySelector<HTMLButtonElement>('.session-quick-actions-trigger') : null;
      if (environmentTrigger?.getClientRects().length) environmentTrigger.focus({ preventScroll: true });
      else composerRef.current?.focus({ preventScroll: true });
    });
  }, []);
  /** 收起面板保留终端进程，再将焦点交还会话内的可见入口。 */
  const closeSessionTerminal = useCallback((): void => {
    setTerminalOpen(false);
    /** 先保存本次入口，再清理旧引用，避免后续关闭复用失效节点。 */
    const returnFocus = terminalReturnFocusRef.current;
    terminalReturnFocusRef.current = null;
    restoreToolFocus(returnFocus);
  }, [restoreToolFocus, setTerminalOpen]);
  const effectiveProviderState = props.state?.snapshot?.providerState ?? props.conversation?.providerState ?? null;
  const effectiveResumable = props.conversation?.resumable !== false && (props.state?.snapshot ? effectiveProviderState !== 'closed' : effectiveProviderState === 'archived' || props.conversation?.resumable === true);
  // 列表和已水合快照可能跨一个归档操作短暂错代；任一权威来源声明归档都必须 fail-closed。
  const effectiveArchived = Boolean(props.state?.snapshot?.archived || props.conversation?.archived);
  const nonResumableNative = Boolean(props.conversation && !legacy && !effectiveResumable);
  const nativeConversationReadOnly = Boolean(props.conversation?.readOnly && props.conversation.transportKind === 'codex_native');
  const historyHasActiveWork = Boolean(props.historyOnly && historySessionHasActiveWork(props.state));
  const historyComposerWritable = Boolean(props.historyOnly && props.conversation && !legacy && !effectiveArchived && effectiveResumable && !nativeConversationReadOnly && !props.readOnlyGate && !historyHasActiveWork);
  const hardInteractionReadOnly = Boolean(props.readOnlyGate) || effectiveArchived || nativeConversationReadOnly || nonResumableNative;
  const interactionReadOnly = Boolean(props.historyOnly) || hardInteractionReadOnly;
  const composerReadOnly = hardInteractionReadOnly || Boolean(props.historyOnly && !historyComposerWritable);
  const transcriptInteractionsEnabled = !interactionReadOnly;
  const contextDraftWritable = !composerReadOnly && Boolean(actions.onContextDraftChange);
  // 文件变更审核、历史分页、过程与截断正文都是本地只读查询。会话只读时仍必须允许查看。
  const transcriptReadActionsEnabled = true;
  const realtimeExpected = sessionStateNeedsRealtime(props.state);
  /** 初始化错误属于本地历史读取，冷历史没有实时订阅也必须可见。 */
  const transcriptPreparationError =
    props.state?.transportState === 'failed' && ['ZEUS_CONVERSATION_TRANSCRIPT_INITIALIZATION_PENDING', 'ZEUS_CONVERSATION_TRANSCRIPT_INITIALIZATION_FAILED'].includes(props.state.error?.code ?? '') ? props.state.error : null;
  // 空闲历史会话只读本地快照，不存在“连接失败”；只有真实轮次、排队或待处理请求需要实时连接时才报告连接错误。
  const transportError = !transcriptPreparationError && realtimeExpected && props.state?.transportState === 'failed' && props.state.error?.retryable === false ? (props.state.error ?? props.loadError ?? copy.failed) : null;
  /** 会话自身可恢复的失败留在会话工作面，不阻断用户操作其他会话。 */
  const conversationSurfaceError = !props.conversation || props.historyOnly ? null : props.loadState === 'error' ? (props.loadError ?? copy.failed) : (transportError ?? contextWorkspaceError);
  const pendingRequests = props.historyOnly ? [] : (props.state?.pendingRequests.filter((request) => request.status === 'pending' && hasPendingRequestDetails(request)) ?? []);
  const pendingPlanImplementationRequests = props.historyOnly ? [] : (props.state?.planImplementationRequests.filter((request) => request.status === 'pending').slice(-1) ?? []);
  const blockingPendingRequest = pendingRequests[0] ?? null;
  const blockingPlanImplementationRequest = blockingPendingRequest ? null : (pendingPlanImplementationRequests[0] ?? null);
  /** 异步问题使用同一个底部位置，正式阻塞请求保持原有优先级。 */
  const asyncQuestionDock = useAsyncQuestionDock(props.state, transcriptInteractionsEnabled && !props.suppressComposer && Boolean(actions.onAnswerAsyncQuestion), {
    navigation: props.asyncQuestionNavigation,
    controller: props.stateController,
    language: props.language,
  });
  /** 底部一次只显示一个交互表单，后台异步执行不转成等待状态。 */
  const dockedAsyncQuestion = blockingPendingRequest || blockingPlanImplementationRequest ? null : asyncQuestionDock.selected;
  /** 普通输入框继续让位于阻塞表单及只读入口。 */
  const showConversationComposer = !props.readOnlyGate && !props.suppressComposer && !blockingPendingRequest && !blockingPlanImplementationRequest && !dockedAsyncQuestion;
  /** 卡片退场后由共享动效边界卸载；业务状态可以立即切换。 */
  const { ref: planDockRef, present: planDockPresent } = useMotionPresence<HTMLElement>(Boolean(blockingPlanImplementationRequest && !props.suppressComposer && !props.historyOnly));
  /** HTTP 或实时事件都能确认接纳，仅接纳同一修改请求才退场。 */
  const outgoingPlan =
    planRefinement &&
    planRefinement.conversationId === (props.conversation?.id ?? null) &&
    showConversationComposer &&
    !props.historyOnly &&
    !contextCoversConversation &&
    planDockPresent &&
    props.state?.planImplementationRequests.some((request) => request.id === planRefinement.request.id && request.status === 'refinement_requested')
      ? planRefinement.request
      : null;

  useLayoutEffect(() => {
    /** 新输入区参与布局，旧卡片固定在同一底边。 */
    const incoming = bottomInputRef.current;
    const outgoing = planDockRef.current;
    if (!outgoingPlan || !incoming || !outgoing || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    /** 高度包含计划卡所在区域的底部留白，单位为 CSS 像素。 */
    const style = getComputedStyle(outgoing);
    const from = outgoing.offsetHeight + Number.parseFloat(style.marginBlockEnd);
    const to = incoming.offsetHeight;
    if (Math.abs(from - to) < 1) return;
    /** 与接续动效共用时长（毫秒）和缓动曲线。 */
    const animation = incoming.animate([{ blockSize: `${from}px` }, { blockSize: `${to}px` }], {
      duration: Number.parseFloat(style.getPropertyValue('--zeus-motion-duration-layer-enter')) || 160,
      easing: style.getPropertyValue('--zeus-motion-ease-out').trim() || 'ease-out',
    });
    return () => animation.cancel();
  }, [outgoingPlan, planDockRef]);

  useEffect(() => {
    if (!planRefinement || blockingPlanImplementationRequest?.id === planRefinement.request.id || outgoingPlan) return;
    setPlanRefinement((current) => (current === planRefinement ? null : current));
  }, [blockingPlanImplementationRequest?.id, outgoingPlan, planRefinement]);

  const blockingInteractionCount = pendingRequests.length + pendingPlanImplementationRequests.length + Number(Boolean(dockedAsyncQuestion));
  const turnDiffChangeSet = contextWorkspace.kind === 'turn_diff' ? (props.state?.changeSetsByProviderId[contextWorkspace.turnId] ?? null) : null;
  const dockedPlan = props.state ? selectDockedTurnPlan(props.state) : null;
  const goal = props.state?.snapshot?.goal ?? null;
  const capabilityGoals = props.capabilities?.goals;
  const goalCapability =
    props.state?.snapshot?.goalCapability ??
    ({
      ...(capabilityGoals ?? { supported: false, enabled: false, stage: null }),
      reason: capabilityGoals?.supported && capabilityGoals?.enabled ? 'available' : capabilityGoals?.supported ? 'disabled' : 'unverified',
    } as const);
  const selectedComposerModel = resolveModelCapability(props.capabilities?.models, composerRuntimeSettings?.model ?? props.state?.snapshot?.nextTurnSettings?.model ?? props.state?.providerSettings?.model);
  const assistantLabel = selectedComposerModel?.sourceName?.trim() || ((selectedComposerModel?.agentKind ?? props.state?.snapshot?.agent?.kind ?? props.conversation?.agent?.kind) === 'pi' ? 'Pi' : 'Codex');
  const goalAvailable = !legacy && (selectedComposerModel?.features?.goals.state === 'available' || (!selectedComposerModel?.features && goalCapability.supported && goalCapability.enabled));
  const computerFeature = selectedComposerModel?.features?.computer;
  const computerAvailable = !legacy && computerFeature?.state !== 'unsupported';
  const computerUnavailableReason = computerFeature?.state === 'unsupported' ? computerFeature.reason : undefined;
  /** 历史会话可显式操作目标，归档、只读和不支持目标的会话仍禁止写入。 */
  const goalWritable = goalAvailable && !hardInteractionReadOnly;
  const subagentActivity = useMemo(() => projectSubagentActivity(Object.values(props.state?.items ?? {})), [props.state?.items]);
  const subagents = props.subagentListSnapshot?.items;
  /** 派发事件可以先于目录到达，此时环境卡片仍可打开列表。 */
  const subagentCount = useMemo(() => new Set([...subagentActivity.threadIds, ...(subagents?.map((item) => item.id) ?? [])]).size, [subagents, subagentActivity.threadIds]);
  /** 列表刷新只改变状态时复用历史交接集合，避免重建正文投影。 */
  const operationHandoffKey = (props.subagentListSnapshot?.items ?? [])
    .flatMap((item) => item.operationHandoffTurnIds ?? [])
    .sort()
    .join('\u0000');
  const operationHandoffTurnIds = useMemo(() => (operationHandoffKey ? operationHandoffKey.split('\u0000') : []), [operationHandoffKey]);
  /** 面板中的实际选择用于点亮对应的轮次入口。 */
  const [selectedSubagentThreadId, setSelectedSubagentThreadId] = useState<string | null>(null);

  /** 仅在同一工作面实例真正切换到另一导航身份时重置局部态，避免首次挂载触发额外同步二刷。 */
  const previousNavigationIdRef = useRef(navigationId);
  useLayoutEffect(() => {
    if (previousNavigationIdRef.current === navigationId) return;
    previousNavigationIdRef.current = navigationId;
    contextReturnFocusRef.current = null;
    setComposerRuntimeSettings(
      readConversationNextTurnSettings(browserConversationStorage(), props.conversation?.projectId ?? '', props.conversation?.id ?? '') ?? composerRuntimeSettingsFromState(props.state, props.capabilities, props.conversation),
    );
    composerRuntimeSettingsDirtyRef.current = false;
    lastNextTurnSettingsSyncRef.current = null;
    setRequestErrors({});
    setPlanRefinement(null);
    setInterruptArmed(false);
    escapeController.reset();
    clearInterruptResetTimer(interruptResetTimerRef);
    previousBlockingInteractionCountRef.current = 0;
    composerFocusRestorationPendingRef.current = false;
    setGoalPanelOpen(false);
    setGoalBusy(false);
    setGoalError(null);
    setBrowserResizing(false);
    setQuickActionsPopoverOpen(false);
    setTerminalMounted(false);
    terminalReturnFocusRef.current = null;
    browserResizeActiveRef.current = false;
    browserClosePendingRef.current = null;
  }, [escapeController, navigationId]);

  useEffect(() => {
    if (!props.state || legacy || composerRuntimeSettingsDirtyRef.current) return;
    const snapshotSettings = composerRuntimeSettingsFromState(props.state, props.capabilities, props.conversation);
    const projectId = props.state.projectId ?? props.conversation?.projectId;
    const conversationId = props.state.conversationId ?? props.conversation?.id;
    if (!snapshotSettings || !projectId || !conversationId) return;
    if (JSON.stringify(snapshotSettings) === JSON.stringify(composerRuntimeSettings)) return;
    writeConversationNextTurnSettings(browserConversationStorage(), projectId, conversationId, snapshotSettings);
    setComposerRuntimeSettings(snapshotSettings);
  }, [composerRuntimeSettings, legacy, props.capabilities, props.conversation?.collaborationMode, props.conversation?.permissionMode, props.state]);

  useEffect(() => {
    if (!props.state || legacy || composerReadOnly || !composerRuntimeSettings || !composerRuntimeSettingsDirtyRef.current || !actions.onNextTurnSettingsChange) return;
    const conversationId = props.conversation?.id ?? null;
    const signature = JSON.stringify(composerRuntimeSettings);
    if (lastNextTurnSettingsSyncRef.current === signature) return;
    lastNextTurnSettingsSyncRef.current = signature;
    void Promise.resolve(actions.onNextTurnSettingsChange(composerRuntimeSettings))
      .then(() => {
        if (workspaceIdentityRef.current !== conversationId) return;
        if (lastNextTurnSettingsSyncRef.current !== signature) return;
        composerRuntimeSettingsDirtyRef.current = false;
        // 触发一次权威快照对账，接收服务端可能做出的规范化结果。
        setComposerRuntimeSettings((current) => (current ? { ...current } : current));
      })
      .catch(() => {
        if (workspaceIdentityRef.current !== conversationId) return;
        if (lastNextTurnSettingsSyncRef.current === signature) lastNextTurnSettingsSyncRef.current = null;
      });
  }, [actions, composerReadOnly, composerRuntimeSettings, legacy, props.conversation?.id, props.state?.transportState]);

  function updateComposerRuntimeSettings(settings: ComposerRuntimeSettings, dirty = true): void {
    const projectId = props.state?.projectId ?? props.conversation?.projectId;
    const conversationId = props.state?.conversationId ?? props.conversation?.id;
    if (!props.state || !projectId || !conversationId || legacy || composerReadOnly) return;
    settings = { ...composerRuntimeSettings, ...settings };
    composerRuntimeSettingsDirtyRef.current = dirty;
    writeConversationNextTurnSettings(browserConversationStorage(), projectId, conversationId, settings);
    const preferenceKind = conversationRuntimePreferenceKind(owner, props.conversation?.title);
    const currentPreference = readConversationRuntimePreferences(browserConversationStorage(), projectId, preferenceKind);
    writeConversationRuntimePreferences(browserConversationStorage(), projectId, preferenceKind, {
      model: settings.model,
      ...(settings.effort ? { effort: settings.effort } : {}),
      serviceTier: selectionFromEffectiveServiceTier(settings.serviceTier),
      permissionMode: settings.permissionMode,
      collaborationMode: settings.collaborationMode,
      ...(currentPreference?.workspaceMode ? { workspaceMode: currentPreference.workspaceMode } : {}),
    });
    lastNextTurnSettingsSyncRef.current = dirty ? null : JSON.stringify(settings);
    setComposerRuntimeSettings(settings);
  }

  /** 首次测量完成后记录宽度，热切回交由 ResizeObserver 异步校宽，避免同步回流。 */
  const browserLayoutWidthRef = useRef(0);
  browserLayoutWidthRef.current = browserLayoutWidth;
  useLayoutEffect(() => {
    const split = browserSplitRef.current;
    if (!split || !retainedVisible) return;
    const updateWidth = (): void => {
      const width = split.getBoundingClientRect().width;
      // 保留槽位在隐藏或退场态可能读取到零宽，维持上次有效宽度避免环境卡误收起。
      if (width < 1) return;
      lastMeasuredBrowserLayoutWidth = width;
      setBrowserLayoutWidth((current) => (Math.abs(current - width) < 0.5 ? current : width));
    };
    const observer = new ResizeObserver(updateWidth);
    observer.observe(split);
    if (browserLayoutWidthRef.current < 1) updateWidth();
    return () => observer.disconnect();
  }, [props.conversation?.id, retainedVisible, sessionReady]);

  useEffect(() => {
    const bridge = window.zeus;
    if (!retainedVisible || !bridge?.onBrowserEvent || !props.conversation) return;
    /** 浏览器归属沿用真实会话，稳定导航别名不参与宿主请求。 */
    const conversationId = props.state?.conversationId ?? props.conversation.id;
    /** 页面隐藏或切换后，不再接入迟到的快照。 */
    let active = true;
    /** 实时快照优先于订阅时补读的旧状态。 */
    let snapshotReceived = false;
    /** 加载中的网页也会推送快照，打开意图从任一权威快照恢复。 */
    const restoreSnapshot = (snapshot: ZeusBrowserConversationSnapshot, fromInitialFetch: boolean): void => {
      rememberBrowserSnapshot(snapshot);
      browserSnapshotRef.current = snapshot;
      if (snapshot.openRequested && snapshot.tabs.length > 0) {
        // 搜索已暂时收起浏览器时，后台网页刷新只更新快照；再次显式打开仍走 open_requested。
        if (contextWorkspaceRef.current.kind === 'browser' && hiddenSearchPanelRef.current === contextWorkspaceRef.current) return;
        // 仅冷切初始补读且尚未交互打开时跳过二次滑入，用户或代理主动触发保留正常入场过渡。
        if (fromInitialFetch && contextWorkspaceRef.current.kind !== 'browser') {
          contextRestoredRef.current = true;
        }
        setContextFullWidth(false);
        setContextWorkspace({ kind: 'browser' });
      }
    };
    /** 先订阅再补读，覆盖缓存页面暂停期间错过的打开事件。 */
    const unsubscribe = bridge.onBrowserEvent((event) => {
      if (!active) return;
      if (event.type === 'snapshot' && event.snapshot.conversationId === conversationId) {
        // BrowserHost 先发布标签快照，再请求打开工作面；保留这份权威快照，避免子组件挂载后再等一次 IPC。
        snapshotReceived = true;
        restoreSnapshot(event.snapshot, false);
      } else if (event.type === 'open_requested' && event.conversationId === conversationId) {
        contextRestoredRef.current = false;
        setContextFullWidth(false);
        setContextWorkspace({ kind: 'browser' });
      }
    });
    void bridge
      .getBrowserSnapshot?.(conversationId)
      .then((snapshot) => {
        if (!active || snapshotReceived) return;
        restoreSnapshot(snapshot, true);
      })
      .catch((error: unknown) => console.warn('Browser open request could not be restored.', error));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [props.conversation?.id, props.state?.conversationId, retainedVisible, setContextFullWidth, setContextWorkspace]);

  useEffect(() => {
    if (!retainedVisible) return;
    const handleShortcut = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || !props.conversation || !(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== 'b' || legacy) return;
      event.preventDefault();
      contextReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setContextFullWidth(false);
      if (!projectTools.open && contextWorkspaceRef.current.kind === 'browser' && !contextClosing) closeContextWorkspace();
      else {
        contextRestoredRef.current = false;
        setContextWorkspace({ kind: 'browser' });
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [legacy, props.conversation, projectTools.open, retainedVisible, setContextWorkspace, contextClosing]);

  useEffect(() => {
    if (!terminalAvailable || projectTools.open || !retainedVisible) return;
    const handleShortcut = (event: KeyboardEvent): void => {
      if (event.target instanceof Element && event.target.closest('.session-workspace-root') !== workspaceRootRef.current) return;
      if (event.repeat || !isSessionTerminalShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (terminalOpen) {
        closeSessionTerminal();
        return;
      }
      terminalReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setTerminalMounted(true);
      setTerminalOpen(true);
      setTerminalFocusRequest((current) => current + 1);
    };
    window.addEventListener('keydown', handleShortcut, { capture: true });
    return () => window.removeEventListener('keydown', handleShortcut, { capture: true });
  }, [closeSessionTerminal, retainedVisible, setTerminalOpen, terminalAvailable, terminalOpen, projectTools.open]);

  useEffect(() => {
    if (retainedVisible && !contextOpen) {
      window.zeus?.notifySessionContextActivity?.({ active: false, kind: 'none' });
    }
  }, [contextOpen, retainedVisible]);

  useEffect(() => {
    const bridge = window.zeus;
    if (!bridge?.onNativeCloseActiveContextTab || !retainedVisible) return;
    return bridge.onNativeCloseActiveContextTab((ownerConversationId) => {
      /** 原生关闭命令只作用于当前焦点所在的右侧面板。 */
      const owner = ownerConversationId ?? document.activeElement?.closest('[data-context-owner]')?.getAttribute('data-context-owner');
      if (owner && owner !== props.conversation?.id) return;
      const current = contextWorkspaceRef.current;
      if (projectTools.open || current.kind === 'none' || current.kind === 'browser' || current.kind === 'source') return;
      closeContextWorkspace();
    });
  }, [props.conversation?.id, projectTools.open, retainedVisible]);

  useEffect(
    () => () => {
      window.zeus?.notifySessionContextActivity?.({ active: false, kind: 'none' });
    },
    [],
  );

  useEffect(() => {
    const previous = previousBlockingInteractionCountRef.current;
    previousBlockingInteractionCountRef.current = blockingInteractionCount;
    const resolution = resolveComposerFocusRestoration({
      previousPendingCount: previous,
      pendingCount: blockingInteractionCount,
      restorationPending: composerFocusRestorationPendingRef.current,
      state: props.state,
      readOnly: nonResumableNative,
    });
    composerFocusRestorationPendingRef.current = resolution.restorationPending;
    if (!resolution.shouldFocus) return;
    composerRef.current?.focus();
  }, [blockingInteractionCount, nonResumableNative, props.state]);

  useEffect(() => {
    setInterruptArmed(false);
    escapeController.reset();
    clearInterruptResetTimer(interruptResetTimerRef);
  }, [escapeController, props.state?.activeTurnId, props.state?.queue?.contextCompaction?.turnId]);

  useEffect(
    () => () => {
      clearInterruptResetTimer(interruptResetTimerRef);
    },
    [],
  );

  function handleWorkspaceKeyDownCapture(event: ReactKeyboardEvent<HTMLElement>): void {
    if (event.target instanceof Element && event.target.closest('.session-workspace-root') !== event.currentTarget) return;
    if (event.key !== 'Escape') return;
    // 原生屏幕控制详情先处理 Esc，不能同时关闭工作面或触发会话中断。
    if (event.currentTarget.querySelector('.session-computer-preview-info:popover-open')) return;
    // 终端搜索先消费 Escape，不能触发工作区关闭或会话操作。
    if (event.target instanceof Element && event.target.closest('[data-terminal-search-open="true"]')) return;
    // 格式预览先退出阅读状态，避免编辑草稿时触发中断确认。
    if (event.target instanceof Element && event.target.closest('.structured-composer-preview')) return;
    if (event.target instanceof Element && event.target.closest('.session-composer-shell[data-goal-input="true"]')) return;
    // 灰字的 Escape 由输入框消费，不能穿透为关闭工作面或中断操作。
    if (event.target instanceof Element && event.target.closest('.session-composer-shell[data-input-suggestion="true"]')) return;
    const planRequest = pendingRequests.length === 0 ? pendingPlanImplementationRequests[0] : undefined;
    if (planRequest) {
      event.preventDefault();
      event.stopPropagation();
      void respondToPlanImplementationRequest(planRequest, { action: 'dismiss' });
      return;
    }
    if (contextOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeContextWorkspace();
      return;
    }
    const userInputRequest = pendingRequests.find((request) => requestKind(request) === 'request_user_input');
    if (userInputRequest) {
      if (event.target instanceof Element && event.target.closest('.session-rui-request')) return;
      event.preventDefault();
      event.stopPropagation();
      void respond(userInputRequest, { type: 'userInput', answers: {} });
      return;
    }
    if (dockedAsyncQuestion) {
      // 表单内编辑按键归共用答题面板；表单外 Escape 只收起异步问题，不中断 AI。
      if (event.target instanceof Element && event.target.closest('.session-interaction-dock')) return;
      event.preventDefault();
      event.stopPropagation();
      asyncQuestionDock.dismiss(dockedAsyncQuestion);
      return;
    }
    const state = props.state;
    const compaction = state?.transportState === 'ready' && !state.queue?.contextCompaction?.stopping ? state.queue?.contextCompaction : null;
    const active = state?.conversationState === 'active_prework' || state?.conversationState === 'active_final_answer';
    const result = resolveSessionWorkspaceEscape({
      controller: escapeController,
      eventTarget: event.target,
      composerTextarea: composerRef.current?.contains(event.target instanceof Node ? event.target : null) ? event.target : null,
      repeat: event.repeat,
      openLayers: [...(pendingRequests.length > 0 ? (['approval'] as const) : []), ...(terminalOpen ? (['terminal'] as const) : [])],
      responding: Boolean(compaction) || active,
      activeTurnId: compaction?.turnId ?? state?.activeTurnId ?? null,
      startedTurnId: compaction?.turnId ?? state?.startedTurnId ?? null,
      now: Date.now(),
    });
    if (!result.consumed) return;
    event.preventDefault();
    event.stopPropagation();
    if (result.action === 'close_approval') {
      const requestId = pendingRequests[0]?.id;
      if (requestId)
        setRequestErrors((current) => ({
          ...current,
          [requestId]: props.language === 'zh-CN' ? '请先允许、拒绝或回答当前问题。按 Escape 不会停止正在等待回答的处理。' : 'Approve, decline, or answer the current request first. Escape does not stop work that is waiting for a response.',
        }));
      return;
    }
    if (result.action === 'close_terminal') {
      closeSessionTerminal();
      return;
    }
    if (result.action === 'confirm_interrupt') {
      setInterruptArmed(true);
      clearInterruptResetTimer(interruptResetTimerRef);
      interruptResetTimerRef.current = setTimeout(
        () => {
          escapeController.reset();
          setInterruptArmed(false);
          interruptResetTimerRef.current = null;
        },
        Math.max(0, result.confirmUntil - Date.now()),
      );
      return;
    }
    if (result.action === 'interrupt') {
      clearInterruptResetTimer(interruptResetTimerRef);
      setInterruptArmed(false);
      void actions.onInterrupt?.(result.turnId);
    }
  }

  /** 完全访问先持久化并同步到当前运行轮次；失败时保留待审批请求，避免仅批准本次。 */
  async function respond(request: NativePendingRequest, response: Record<string, unknown>, fullAccess = false): Promise<void> {
    if (!actions.onRespondToRequest || !responseGuard.begin(request.id)) return;
    const conversationId = workspaceIdentityRef.current;
    setRequestErrors((current) => {
      const next = { ...current };
      delete next[request.id];
      return next;
    });
    try {
      if (fullAccess) {
        if (!composerRuntimeSettings || !actions.onNextTurnSettingsChange) throw new Error('完全访问设置暂不可用，请刷新后重试。');
        /** 立即升格当前轮与后续轮次的完全访问权限。 */
        const settings = { ...composerRuntimeSettings, permissionMode: 'full-access' as const };
        await actions.onNextTurnSettingsChange(settings);
        if (workspaceIdentityRef.current === conversationId) updateComposerRuntimeSettings(settings, false);
      }
      await actions.onRespondToRequest(request.id, response);
    } catch (error) {
      if (workspaceIdentityRef.current !== conversationId) return;
      setRequestErrors((current) => ({ ...current, [request.id]: formatVisibleApplicationError(error, props.language === 'zh-CN' ? 'zh-CN' : 'en') }));
    } finally {
      responseGuard.finish(request.id);
    }
  }

  useEffect(() => {
    if (browserResizing) return;
    try {
      browserConversationStorage()?.setItem('zeus.session-context.pane-share', String(browserPaneShare));
    } catch {
      // 存储不可用时仍允许调整当前布局。
    }
  }, [browserPaneShare, browserResizing]);

  /** 拖拽只更新显示比例，松手后统一保存。 */
  function updateBrowserPaneShare(clientX: number): void {
    const split = browserSplitRef.current;
    if (!split) return;
    const rect = split.getBoundingClientRect();
    if (rect.width <= 0) return;
    const minimumBrowser = Math.min(440, rect.width * 0.62);
    const minimumConversation = Math.min(360, rect.width * 0.48);
    const minimumShare = Math.max(38, (minimumBrowser / rect.width) * 100);
    const maximumShare = Math.min(72, ((rect.width - minimumConversation) / rect.width) * 100);
    const rawShare = ((rect.right - clientX) / rect.width) * 100;
    setBrowserPaneShare(Math.round(Math.min(Math.max(rawShare, minimumShare), Math.max(minimumShare, maximumShare))));
  }

  function cancelPendingBrowserResizeFrame(): void {
    if (browserResizeFrameRef.current !== null) {
      cancelAnimationFrame(browserResizeFrameRef.current);
      browserResizeFrameRef.current = null;
    }
    browserResizePendingXRef.current = null;
  }

  useEffect(() => cancelPendingBrowserResizeFrame, []);

  function handleBrowserResizePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (contextFullWidth || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    browserResizeActiveRef.current = true;
    setBrowserResizing(true);
    updateBrowserPaneShare(event.clientX);
  }

  function handleBrowserResizePointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!browserResizeActiveRef.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    browserResizePendingXRef.current = event.clientX;
    if (browserResizeFrameRef.current !== null) return;
    browserResizeFrameRef.current = requestAnimationFrame(() => {
      browserResizeFrameRef.current = null;
      const clientX = browserResizePendingXRef.current;
      browserResizePendingXRef.current = null;
      if (clientX !== null && browserResizeActiveRef.current) updateBrowserPaneShare(clientX);
    });
  }

  function finishBrowserResize(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    cancelPendingBrowserResizeFrame();
    browserResizeActiveRef.current = false;
    setBrowserResizing(false);
  }

  function handleBrowserResizeKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (contextFullWidth || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    setBrowserPaneShare((current) => Math.min(72, Math.max(38, current + (event.key === 'ArrowLeft' ? 2 : -2))));
  }

  async function respondToPlanImplementationRequest(
    request: NativePlanImplementationRequest,
    input: {
      action: 'implement' | 'refine' | 'dismiss';
      feedback?: string;
      /** 随修改意见交付的附件。 */
      attachments?: NativeConversationAttachment[];
    },
  ): Promise<void> {
    if (!actions.onRespondToPlanImplementationRequest || !responseGuard.begin(request.id)) return;
    /** 请求发起后仍绑定原会话，切换会话时只丢弃局部反馈。 */
    const conversationId = workspaceIdentityRef.current;
    setRequestErrors((current) => {
      if (!(request.id in current)) return current;
      const next = { ...current };
      delete next[request.id];
      return next;
    });
    try {
      if (input.action === 'refine') {
        /** 先让表单呈现提交状态。帧被限流时，34 毫秒后继续提交。 */
        await new Promise<void>((resolve) => {
          /** 定时回退和绘制机会只有一个会继续执行请求。 */
          const fallback = window.setTimeout(() => {
            window.cancelAnimationFrame(frame);
            resolve();
          }, 34);
          /** 等当前帧有机会绘制后再开始请求。 */
          const frame = window.requestAnimationFrame(() => {
            window.clearTimeout(fallback);
            window.setTimeout(resolve, 0);
          });
        });
        if (workspaceIdentityRef.current === conversationId) setPlanRefinement({ conversationId, request });
      }
      await actions.onRespondToPlanImplementationRequest(request.id, input);
    } catch (error) {
      if (workspaceIdentityRef.current !== conversationId) return;
      setRequestErrors((current) => ({
        ...current,
        [request.id]: formatVisibleApplicationError(error, props.language === 'zh-CN' ? 'zh-CN' : 'en'),
      }));
    } finally {
      responseGuard.finish(request.id);
    }
  }

  /** 图片使用弹窗并保留右侧内容，其他文件打开审阅并记录返回焦点。 */
  const openFilePreview = useCallback(
    (request: FilePreviewRequest, image = false, location?: ConversationFileLocation, commentPath?: string): void => {
      if (image) {
        setImagePreviewRequest(request);
        return;
      }
      contextReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setContextFullWidth(false);
      setContextWorkspace({ kind: 'file', request, location: location ? { ...location } : undefined, commentPath });
    },
    [setContextFullWidth, setContextWorkspace, setImagePreviewRequest],
  );

  /** 会话图片使用弹窗，其余资源进入右侧；显式的系统和编辑器操作按用户选择执行。 */
  async function openConversationResource(resource: ConversationResource, target: ConversationOpenTarget, location?: ConversationFileLocation): Promise<void> {
    if (target === 'preferred') target = defaultOpenTarget(resource);
    /** 行号属于本次点击的链接，同一文件可以有多个引用位置。 */
    const fileLocation = location ?? (resource.kind === 'file' ? resource.location : undefined);
    if (resource.kind !== 'website' && target === 'zeus_source') {
      /** 工作区外只申请单文件预览；项目内源码沿用源码工作区。 */
      const path = resource.kind === 'file' ? resource.projectRelativePath : resource.displayName;
      /** 外部文件的预览权限只覆盖已登记的目标。 */
      const externalFile = resource.kind === 'file' && Boolean(resource.externalReference);
      /** 外部图片只在单击后进入图片弹窗，不从消息正文自动读取。 */
      const image = isImageResource(resource) || (externalFile && filePreviewMime(path).startsWith('image/'));
      if (externalFile || image || !isConversationSourcePreviewable(path)) {
        openFilePreview({ kind: 'resource', projectId: resource.projectId, conversationId: resource.conversationId, resourceId: resource.id }, image, fileLocation, path);
        return;
      }
      if (actions.onLoadResourcePreview) {
        /** 标签只携带消息中的展示信息，正文由当前会话的预览接口授权读取。 */
        const preview: SourceWorkspacePreview = { kind: 'loading', resource, location: fileLocation ? { ...fileLocation } : undefined };
        contextReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setContextFullWidth(false);
        setContextWorkspace({ kind: 'source', preview, viewMode: defaultSourceWorkspaceViewMode(preview) });
        return;
      }
    }
    if (!actions.onOpenResource) throw new Error('conversation_resource_open_unavailable');
    const conversationId = workspaceIdentityRef.current;
    contextReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const result = await actions.onOpenResource(resource, target, location);
    if (workspaceIdentityRef.current !== conversationId) return;
    if (!result.opened) throw new Error('conversation_resource_open_failed');
    if (result.mode === 'zeus_source' && result.preview) {
      setContextFullWidth(false);
      /** 点击位置优先于资源首次登记的位置，重新打开同文件也产生新定位。 */
      const clickedLocation = fileLocation ?? (result.preview.kind === 'source' ? result.preview.location : undefined);
      const preview = result.preview.kind === 'source' && clickedLocation ? { ...result.preview, location: { ...clickedLocation } } : result.preview;
      setContextWorkspace({ kind: 'source', preview, viewMode: defaultSourceWorkspaceViewMode(preview) });
      return;
    }
    if (result.mode === 'zeus_browser') {
      setContextFullWidth(false);
      setContextWorkspace({ kind: 'browser' });
    }
  }

  async function openTurnChangeFile(changeSet: TurnChangeSet, file: TurnChangeFile, line?: number): Promise<void> {
    if (!actions.onOpenTurnChangeFile) throw new Error('turn_change_file_open_unavailable');
    const conversationId = workspaceIdentityRef.current;
    contextReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const result = await actions.onOpenTurnChangeFile(changeSet, file, line ? 'zeus_source' : 'preferred', line ? { line } : undefined);
    if (workspaceIdentityRef.current !== conversationId) return;
    if (!result.opened) throw new Error('turn_change_file_open_failed');
    if (result.mode === 'zeus_source' && result.preview) {
      setContextFullWidth(false);
      setContextWorkspace({ kind: 'source', preview: result.preview, viewMode: line ? 'source' : defaultSourceWorkspaceViewMode(result.preview) });
      return;
    }
    if (result.mode === 'zeus_browser') {
      setContextFullWidth(false);
      setContextWorkspace({ kind: 'browser' });
    }
  }

  async function operateTurnChangeSet(changeSet: TurnChangeSet, action: 'undo' | 'reapply'): Promise<TurnChangeSetOperationResult> {
    if (!actions.onOperateTurnChangeSet) throw new Error('turn_change_set_operation_unavailable');
    const conversationId = workspaceIdentityRef.current;
    const activeSource = contextWorkspace.kind === 'source' ? contextWorkspace.preview : null;
    let result: TurnChangeSetOperationResult | null = null;
    let operationFailed = false;
    let operationError: unknown;
    try {
      result = await actions.onOperateTurnChangeSet(changeSet, action);
    } catch (error) {
      operationFailed = true;
      operationError = error;
    }
    if (workspaceIdentityRef.current !== conversationId) {
      if (operationFailed) throw operationError;
      if (!result) throw new Error('turn_change_set_operation_missing_result');
      return result;
    }
    if (activeSource?.resource.kind === 'file') {
      const activePath = normalizeProjectRelativePath(activeSource.resource.projectRelativePath);
      const affected = changeSet.files.some((file) =>
        [file.oldPath, file.newPath]
          .filter((path): path is string => Boolean(path))
          .map(normalizeProjectRelativePath)
          .includes(activePath),
      );
      if (affected && actions.onOpenResource) {
        try {
          const refreshed = await actions.onOpenResource(activeSource.resource, 'zeus_source', activeSource.kind === 'source' ? activeSource.location : undefined);
          if (refreshed.preview) {
            setContextWorkspace((current) =>
              current.kind === 'source' && current.preview.resource.id === activeSource.resource.id ? { kind: 'source', preview: refreshed.preview as ConversationResourcePreview, viewMode: current.viewMode } : current,
            );
          }
        } catch {
          /** 资源失效时也通过分栏退出流程移除原预览。 */
          const current = contextWorkspaceRef.current;
          if (current.kind === 'source' && current.preview.resource.id === activeSource.resource.id) closeContextWorkspace();
        }
      }
    }
    if (operationFailed) throw operationError;
    if (!result) {
      throw new Error('turn_change_set_operation_missing_result');
    }
    return result;
  }

  /** 顶部入口和轮次入口打开同一个右侧面板，后者会直接选择一个线程。 */
  function openSubagentWorkspace(trigger: HTMLButtonElement, threadId?: string): void {
    contextReturnFocusRef.current = trigger;
    if ((!threadId || selectedSubagentThreadId === threadId) && contextOpen && contextWorkspace.kind === 'subagents') {
      closeContextWorkspace();
      return;
    }
    setContextFullWidth(false);
    setContextWorkspace({ kind: 'subagents', ...(threadId ? { threadRequest: { threadId } } : {}) });
  }

  /** 退场动画尚未结束就切走会话时，卸载前把已触发的侧栏关闭落盘并收敛工作区状态。 */
  const closingContextRef = useRef<SessionContextWorkspace | null>(null);
  closingContextRef.current = closingContext;
  useEffect(
    () => () => {
      if (closingContextRef.current?.kind === 'question') setContextWorkspace({ kind: 'none' });
    },
    [setContextWorkspace],
  );

  /** 开始收拢时交还焦点；浏览器先冻结一帧画面再滑出，退场结束后释放标签。 */
  function closeContextWorkspace(): void {
    const workspace = contextWorkspaceRef.current;
    if (contextClosing || workspace.kind === 'none' || browserClosePendingRef.current === workspace) return;
    const conversationId = workspaceIdentityRef.current;
    const startClose = (): void => {
      if (browserClosePendingRef.current === workspace) browserClosePendingRef.current = null;
      if (workspaceIdentityRef.current !== conversationId || contextWorkspaceRef.current !== workspace) return;
      if (workspace.kind === 'question' && props.conversation) {
        writeSideQuestionOpenPreference(props.conversation.projectId, props.conversation.id, false);
      }
      contextRestoredRef.current = false;
      setClosingContext((current) => (current === workspace ? current : workspace));
      setContextWorkspaceError(null);
      window.zeus?.notifySessionContextActivity?.({ active: false, kind: 'none' });
      const target = contextReturnFocusRef.current;
      contextReturnFocusRef.current = null;
      restoreToolFocus(target);
    };
    const prepareBrowserClose = workspace.kind === 'browser' ? browserPrepareCloseRef.current : null;
    const snapshotReady = prepareBrowserClose ? awaitBrowserCloseSnapshot(prepareBrowserClose) : null;
    if (!snapshotReady) {
      startClose();
      return;
    }
    browserClosePendingRef.current = workspace;
    void snapshotReady.then(startClose);
  }

  useEffect(() => {
    if (!contextExit || contextPresent) return;
    /** 异步宿主回执只更新发起关闭的工作面。 */
    const workspace = contextExit;
    const conversationId = workspaceIdentityRef.current;
    const isCurrent = (): boolean => workspaceIdentityRef.current === conversationId && contextWorkspaceRef.current === workspace;
    /** 退场动画结束后再释放浏览器标签，避免中途闪烁。 */
    async function finishClose(): Promise<void> {
      if (workspace.kind === 'browser' && conversationId && window.zeus?.closeBrowserConversation) {
        if (closingBrowserConversationsRef.current.has(conversationId)) return;
        closingBrowserConversationsRef.current.add(conversationId);
        try {
          await window.zeus.closeBrowserConversation(conversationId);
        } catch (error) {
          if (isCurrent()) {
            setContextWorkspaceError(error);
            setClosingContext(null);
          }
          return;
        } finally {
          closingBrowserConversationsRef.current.delete(conversationId);
        }
        if (isCurrent()) browserSnapshotRef.current = null;
      }
      if (!isCurrent()) return;
      if (workspace.kind === 'browser' && conversationId) forgetBrowserSnapshot(conversationId);
      setContextWorkspace({ kind: 'none' });
      setContextFullWidth(false);
      setClosingContext(null);
    }
    void finishClose();
  }, [contextExit, contextPresent, setContextWorkspace, setContextFullWidth]);

  async function runGoalAction(action: (() => void | Promise<void>) | undefined, closeAfter = false): Promise<boolean> {
    if (!action || goalBusy) return false;
    const conversationId = workspaceIdentityRef.current;
    setGoalBusy(true);
    setGoalError(null);
    try {
      await action();
      if (workspaceIdentityRef.current !== conversationId) return false;
      if (closeAfter) setGoalPanelOpen(false);
      return true;
    } catch (error) {
      if (workspaceIdentityRef.current !== conversationId) return false;
      setGoalError(formatVisibleApplicationError(error, props.language === 'zh-CN' ? 'zh-CN' : 'en'));
      return false;
    } finally {
      if (workspaceIdentityRef.current === conversationId) setGoalBusy(false);
    }
  }

  /** 侧栏聊天暂存原文，解释直接交付选区；两者保留主会话草稿和当前轮次。 */
  function askInSidebar(anchor: Parameters<NonNullable<ConversationTranscriptProps['onAskInSidebar']>>[0], sendImmediately = false): void {
    contextReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    /** 独立评论身份支持重复引用同一位置。 */
    const annotation = { id: crypto.randomUUID(), anchor: { ...anchor, sourceConversationId: props.conversation?.id } };
    setSideQuestionState((current) => ({
      ...(current ?? createSideQuestionState()),
      ...(sendImmediately ? { pendingExplanations: [...(current?.pendingExplanations ?? []), annotation] } : { annotations: [...(current?.annotations ?? []), annotation] }),
    }));
    setContextFullWidth(false);
    setContextWorkspace({ kind: 'question' });
  }

  /** 文件引用沿用代码评论结构，保留当前版本的选区快照和准确行号。 */
  function askAboutFileInSidebar(position: ConversationCodeCommentPosition, sendImmediately: boolean): void {
    contextReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    /** 每次引用单独标识，重复选择同一片段也不会覆盖草稿。 */
    const reference: ConversationCodeComment = { id: crypto.randomUUID(), body: '', position };
    setSideQuestionState((current) => ({
      ...(current ?? createSideQuestionState()),
      ...(sendImmediately ? { pendingExplanations: [...(current?.pendingExplanations ?? []), reference] } : { codeComments: [...(current?.codeComments ?? []), reference] }),
    }));
    setContextFullWidth(false);
    setContextWorkspace({ kind: 'question' });
  }

  function addResponseAnnotation(anchor: Parameters<NonNullable<ConversationTranscriptProps['onAddResponseAnnotation']>>[0]): string {
    const id = crypto.randomUUID();
    const current = props.state?.contextDraft;
    if (!current || !actions.onContextDraftChange) return '';
    actions.onContextDraftChange({ ...current, responseAnnotations: [...current.responseAnnotations, { id, anchor }] });
    return id;
  }

  function updateResponseAnnotation(id: string, note: string): void {
    const current = props.state?.contextDraft;
    if (!current || !actions.onContextDraftChange) return;
    actions.onContextDraftChange({
      ...current,
      responseAnnotations: current.responseAnnotations.map((annotation) => (annotation.id === id ? { ...annotation, ...(note.trim() ? { note: note.trim() } : { note: undefined }) } : annotation)),
    });
  }

  function removeResponseAnnotation(id: string): void {
    const current = props.state?.contextDraft;
    if (!current || !actions.onContextDraftChange) return;
    actions.onContextDraftChange({ ...current, responseAnnotations: current.responseAnnotations.filter((annotation) => annotation.id !== id) });
  }

  function updateCodeComments(codeComments: NonNullable<NativeSessionState['contextDraft']>['codeComments']): void {
    const current = props.state?.contextDraft;
    if (!current || !actions.onContextDraftChange) return;
    actions.onContextDraftChange({ ...current, codeComments });
  }

  /** 稳定化传给正文、输入区、浏览器与文件评论上下文的回调，避免顶栏或面板按钮点击重渲染整条 4,000+ 行正文。 */
  const sessionHandlersRef = useRef({
    actions,
    owner,
    conversation: props.conversation,
    state: props.state,
    composerRuntimeSettings,
    contextOpen,
    contextWorkspace,
    openSubagentWorkspace,
    asyncQuestionOpen: asyncQuestionDock.open,
    closeContextWorkspace,
    setContextFullWidth,
    setContextWorkspace,
    openConversationResource,
    operateTurnChangeSet,
    askInSidebar,
    askAboutFileInSidebar,
    addResponseAnnotation,
    updateResponseAnnotation,
    removeResponseAnnotation,
    updateComposerRuntimeSettings,
    runGoalAction,
  });
  sessionHandlersRef.current = {
    actions,
    owner,
    conversation: props.conversation,
    state: props.state,
    composerRuntimeSettings,
    contextOpen,
    contextWorkspace,
    openSubagentWorkspace,
    asyncQuestionOpen: asyncQuestionDock.open,
    closeContextWorkspace,
    setContextFullWidth,
    setContextWorkspace,
    openConversationResource,
    operateTurnChangeSet,
    askInSidebar,
    askAboutFileInSidebar,
    addResponseAnnotation,
    updateResponseAnnotation,
    removeResponseAnnotation,
    updateComposerRuntimeSettings,
    runGoalAction,
  };
  const stableOpenSubagentWorkspace = useCallback((trigger: HTMLButtonElement, threadId?: string) => sessionHandlersRef.current.openSubagentWorkspace(trigger, threadId), []);
  const stableEditUserItem = useCallback((item: Parameters<NonNullable<ConversationTranscriptProps['onEditUserItem']>>[0], content: string) => {
    setLocalSubmissionRevision((revision) => revision + 1);
    return sessionHandlersRef.current.actions.onEditUserItem?.(item, content);
  }, []);
  const stableRetryQueuedSubmission = useCallback(
    (submissionId: string, intent?: 'check' | 'continue') => sessionHandlersRef.current.actions.onRetryQueuedSubmission?.(submissionId, sessionHandlersRef.current.composerRuntimeSettings ?? undefined, intent),
    [],
  );
  /** 消息取消与取回草稿沿用同一队列动作，并保留独立意图。 */
  const stableCancelQueuedSubmission = useCallback((submissionId: string, returnToDraft?: boolean) => sessionHandlersRef.current.actions.onDeleteQueuedSubmission?.(submissionId, false, returnToDraft), []);
  const stableOpenAsyncQuestion = useCallback((...args: Parameters<typeof asyncQuestionDock.open>) => sessionHandlersRef.current.asyncQuestionOpen(...args), []);
  const stableSelectPlan = useCallback((item: NativeSessionItemBuffer | null, trigger: HTMLButtonElement | null) => {
    const current = sessionHandlersRef.current;
    if (!item) return current.closeContextWorkspace();
    contextReturnFocusRef.current = trigger;
    current.setContextFullWidth(false);
    current.setContextWorkspace({ kind: 'plan', item });
  }, []);
  const stableOpenConversationResource = useCallback((...args: Parameters<typeof openConversationResource>) => sessionHandlersRef.current.openConversationResource(...args), []);
  const stableReviewTurnChanges = useCallback((changeSet: TurnChangeSet, trigger: HTMLButtonElement) => {
    const current = sessionHandlersRef.current;
    contextReturnFocusRef.current = trigger;
    // 首次进入审阅优先保留会话，窄窗口由工作区尺寸自动使用全宽。
    if (!current.contextOpen || current.contextWorkspace.kind !== 'turn_diff') current.setContextFullWidth(false);
    current.setContextWorkspace({
      kind: 'turn_diff',
      turnId: changeSet.providerTurnId,
      filesOpen: true,
    });
    // 审阅入口也负责重试尚未补齐的正文，不能只打开空白摘要。
    if (changeSet.contentProjection === 'summary') void current.actions.onLoadTurnArtifacts?.(changeSet.providerTurnId);
  }, []);
  const stableOperateTurnChangeSet = useCallback((...args: Parameters<typeof operateTurnChangeSet>) => sessionHandlersRef.current.operateTurnChangeSet(...args), []);
  const stableAskInSidebar = useCallback((...args: Parameters<typeof askInSidebar>) => sessionHandlersRef.current.askInSidebar(...args), []);
  const stableAskAboutFileInSidebar = useCallback((...args: Parameters<typeof askAboutFileInSidebar>) => sessionHandlersRef.current.askAboutFileInSidebar(...args), []);
  const stableAddResponseAnnotation = useCallback((...args: Parameters<typeof addResponseAnnotation>) => sessionHandlersRef.current.addResponseAnnotation(...args), []);
  const stableUpdateResponseAnnotation = useCallback((...args: Parameters<typeof updateResponseAnnotation>) => sessionHandlersRef.current.updateResponseAnnotation(...args), []);
  const stableRemoveResponseAnnotation = useCallback((...args: Parameters<typeof removeResponseAnnotation>) => sessionHandlersRef.current.removeResponseAnnotation(...args), []);
  const stableComposerDraftChange = useCallback((draft: string) => sessionHandlersRef.current.actions.onDraftChange?.(draft), []);
  const stableComposerSubmit = useCallback(async (delivery: Parameters<NonNullable<SessionWorkspaceActions['onSubmit']>>[0], settings?: Parameters<NonNullable<SessionWorkspaceActions['onSubmit']>>[1]) => {
    const current = sessionHandlersRef.current;
    setLocalSubmissionRevision((revision) => revision + 1);
    if (!current.actions.onSubmit) return;
    await current.actions.onSubmit(delivery, settings);
    /** 使用已发送会话的项目身份，避免写入当前导航中的其他项目。 */
    const projectId = current.state?.projectId ?? current.conversation?.projectId;
    /** 审查和冲突处理不覆盖普通对话的模型偏好。 */
    const preferenceKind = conversationRuntimePreferenceKind(current.owner, current.conversation?.title);
    if (delivery !== 'queue' || !projectId || !settings || (preferenceKind !== 'project' && preferenceKind !== 'task_development')) return;
    try {
      writeProjectConversationPreferences(browserConversationStorage(), projectId, settings);
    } catch (error) {
      recordSystemMessage(systemMessageScope(projectId, current.conversation?.id ?? null), error, 'message_send', '消息已提交，但配置记忆保存失败。');
    }
  }, []);
  const stableComposerInterrupt = useCallback((turnId: string) => sessionHandlersRef.current.actions.onInterrupt?.(turnId), []);
  const stableUpdateComposerRuntimeSettings = useCallback((settings: ComposerRuntimeSettings, dirty = true) => sessionHandlersRef.current.updateComposerRuntimeSettings(settings, dirty), []);
  const stableComposerSetGoal = useCallback((objective: string) => sessionHandlersRef.current.runGoalAction(() => sessionHandlersRef.current.actions.onSetGoal?.(objective)), []);
  const stableComposerPauseGoal = useCallback(() => sessionHandlersRef.current.runGoalAction(sessionHandlersRef.current.actions.onPauseGoal), []);
  const stableComposerResumeGoal = useCallback(() => sessionHandlersRef.current.runGoalAction(sessionHandlersRef.current.actions.onResumeGoal), []);
  const stableComposerOpenGoal = useCallback(() => {
    setGoalError(null);
    setGoalPanelOpen(true);
  }, []);
  const stableCloseContextWorkspace = useCallback(() => sessionHandlersRef.current.closeContextWorkspace(), []);
  const stableToggleBrowserExpanded = useCallback(() => {
    sessionHandlersRef.current.setContextFullWidth((expanded) => !expanded);
  }, []);
  const stableResetBrowserSize = useCallback(() => {
    setBrowserPaneShare(56);
    sessionHandlersRef.current.setContextFullWidth(false);
  }, []);
  const stableStageBrowserComments = useCallback(async (prepared: ZeusBrowserPreparedSubmission) => {
    const current = sessionHandlersRef.current;
    // 能力切换期间保留网页与批注，不能把缺少发送回调当成已成功暂存。
    if (!current.actions.onStageBrowserComments) return;
    await current.actions.onStageBrowserComments(prepared);
    composerRef.current?.focus({ preventScroll: true });
  }, []);
  const stableStopBrowserAutomation = useCallback(async (turnId?: string) => {
    const current = sessionHandlersRef.current;
    await current.actions.onStopOperationAgent?.();
    const activeTurnId = current.state?.activeTurnId;
    if (activeTurnId && (!turnId || activeTurnId === turnId)) {
      await current.actions.onInterrupt?.(activeTurnId);
    }
  }, []);

  function renderConversationComposer(): ReactNode {
    if (!props.state) return null;
    /** 任务内只读会话保留正文；不可编辑的输入控件不作为沟通入口。 */
    if (props.embeddedInTask && composerReadOnly) {
      if (props.readOnlyGate) return null;
      return (
        <InlineNotice variant="strip" tone="neutral" role="note" className="session-composer-unavailable">
          {props.language === 'zh-CN' ? '该会话只读。可以继续查看记录，或在任务右上角新建会话。' : 'This conversation is read-only. Read its history or start a conversation from the task header.'}
        </InlineNotice>
      );
    }
    /** 无可用模型时提供实际配置入口；已有运行仍保留停止和后续交互。 */
    if (props.embeddedInTask && props.capabilities && !props.capabilities.models.some((model) => model.available !== false) && !historySessionHasActiveWork(props.state)) {
      return (
        <InlineNotice
          variant="strip"
          tone="neutral"
          role="status"
          className="session-composer-unavailable"
          actions={
            actions.onOpenAiSettings ? (
              <NoticeActionButton action="primary" aria-haspopup="dialog" onClick={() => actions.onOpenAiSettings?.('models')}>
                {props.language === 'zh-CN' ? '配置模型' : 'Set up models'}
              </NoticeActionButton>
            ) : null
          }
        >
          {props.language === 'zh-CN' ? '配置可运行模型后即可在这里继续沟通。' : 'Set up a runnable model to continue this conversation.'}
        </InlineNotice>
      );
    }
    const interactionAuthorityMissing = props.state.queue?.state.type === 'paused' && props.state.queue.state.reason === 'interaction_authority_missing';
    const recoveredInputBlocked = hasUnclaimedRecoveredRequestUserInput(props.state);
    return (
      <SessionComposerProjection
        textareaRef={composerRef}
        inputSuggestionSettings={props.inputSuggestionSettings}
        onGenerateInputSuggestion={props.onGenerateInputSuggestion}
        state={props.state}
        controller={props.stateController}
        language={props.language}
        capabilities={props.capabilities}
        onDraftChange={stableComposerDraftChange}
        onSubmit={stableComposerSubmit}
        onInterrupt={stableComposerInterrupt}
        onChooseAttachments={actions.onChooseAttachments}
        onAddAttachments={actions.onAddAttachments}
        onRemoveAttachment={actions.onRemoveAttachment}
        onRemoveBrowserSubmission={actions.onRemoveBrowserSubmission}
        onContextDraftChange={actions.onContextDraftChange}
        projectId={props.conversation?.projectId}
        restoreProjectModelPreferences={['project', 'task_development'].includes(conversationRuntimePreferenceKind(owner, props.conversation?.title))}
        onLoadExtensions={actions.onLoadSkills}
        taskId={props.conversation?.taskId ?? undefined}
        onOpenSuggestionSettings={actions.onOpenSuggestionSettings}
        onOpenComputerSettings={actions.onOpenComputerSettings}
        readOnly={composerReadOnly || interactionAuthorityMissing || props.state.queue?.submissions.some((submission) => submission.pausedReason === 'recovered_unsent')}
        inputBlocked={recoveredInputBlocked}
        runtimeSettings={composerRuntimeSettings}
        onRuntimeSettingsChange={stableUpdateComposerRuntimeSettings}
        permissionMode={composerRuntimeSettings?.permissionMode ?? props.state.snapshot?.nextTurnSettings?.permissionMode ?? props.state.snapshot?.permissionMode ?? props.conversation?.permissionMode ?? 'read-only'}
        collaborationMode={composerRuntimeSettings?.collaborationMode ?? props.state.snapshot?.nextTurnSettings?.collaborationMode ?? props.state.snapshot?.collaborationMode ?? props.conversation?.collaborationMode ?? 'default'}
        goalAvailable={goalAvailable}
        computerAvailable={computerAvailable}
        computerUnavailableReason={computerUnavailableReason}
        goal={goal}
        goalBusy={goalBusy}
        onSetGoal={actions.onSetGoal ? stableComposerSetGoal : undefined}
        onPauseGoal={actions.onPauseGoal ? stableComposerPauseGoal : undefined}
        onResumeGoal={actions.onResumeGoal ? stableComposerResumeGoal : undefined}
        onOpenGoal={stableComposerOpenGoal}
      />
    );
  }

  /** 普通排队消息固定靠近底部输入区，所有操作继续使用权威提交身份。 */
  function renderQueuedConversationMessages(): ReactNode {
    if (!props.state || props.historyOnly || props.suppressComposer) return null;
    const activeSubagentCount = (props.subagentListSnapshot?.items ?? []).filter((item) => activeNativeSubagentStatuses.has(item.status)).length;
    return (
      <SessionQueueProjection
        state={props.state}
        controller={props.stateController}
        language={props.language}
        activeSubagentCount={activeSubagentCount}
        onEdit={transcriptInteractionsEnabled ? actions.onEditQueuedSubmission : undefined}
        onDelete={transcriptInteractionsEnabled ? actions.onDeleteQueuedSubmission : undefined}
        onSendNow={transcriptInteractionsEnabled ? actions.onSendQueuedNow : undefined}
        onResumeQueue={transcriptInteractionsEnabled ? actions.onResumeQueue : undefined}
        onReorder={transcriptInteractionsEnabled ? actions.onReorderQueue : undefined}
      />
    );
  }

  /** 同步与异步表单共享底部容器，分别保留既有提交权限和生命周期。 */
  function renderBottomInteraction(): ReactNode {
    if (props.suppressComposer || props.historyOnly) return null;
    if (blockingPendingRequest) {
      const canGrantScope = !composerReadOnly && Boolean(actions.onRespondToRequest) && (props.state?.snapshot?.collaborationMode ?? props.conversation?.collaborationMode) !== 'plan';
      return (
        <section className="session-interaction-dock" aria-label={props.language === 'zh-CN' ? '待处理交互' : 'Pending interaction'}>
          {renderQueuedConversationMessages()}
          <PendingRequestSurface
            key={blockingPendingRequest.id}
            request={blockingPendingRequest}
            language={props.language}
            permissionMode={props.state?.snapshot?.nextTurnSettings?.permissionMode ?? props.state?.snapshot?.permissionMode ?? 'read-only'}
            filePaths={linkedFileApprovalPaths(props.state, blockingPendingRequest)}
            autoFocus
            busy={isRequestResponseBusy(props.state?.busyOperation ?? null, blockingPendingRequest.id)}
            error={requestErrors[blockingPendingRequest.id]}
            onRespond={(_requestId, response) => respond(blockingPendingRequest, response)}
            allowTurnApproval={canGrantScope}
            onRespondWithFullAccess={
              canGrantScope && blockingPendingRequest.conversationId === props.state?.conversationId && composerRuntimeSettings && actions.onNextTurnSettingsChange
                ? (_requestId, response) => respond(blockingPendingRequest, response, true)
                : undefined
            }
            onSnooze={actions.onSnoozeRequest ? () => actions.onSnoozeRequest?.(blockingPendingRequest.id) : undefined}
            onChooseAttachments={actions.onChooseStartAttachments}
            answerAttachmentsSupported={(props.state?.snapshot?.agent?.kind ?? props.conversation?.agent?.kind ?? 'codex') === 'codex'}
          />
        </section>
      );
    }
    /** 退场期间继续使用同一张表单，以保留显示中的正文和附件。 */
    const planRequest = blockingPlanImplementationRequest ?? outgoingPlan;
    if (planRequest) {
      return (
        <section
          ref={planDockRef}
          className="session-interaction-dock"
          data-plan-refinement-exiting={outgoingPlan ? true : undefined}
          inert={Boolean(outgoingPlan)}
          aria-label={props.language === 'zh-CN' ? '待处理交互' : 'Pending interaction'}
        >
          {renderQueuedConversationMessages()}
          <PlanImplementationRequestSurface
            key={planRequest.id}
            request={planRequest}
            language={props.language}
            autoFocus
            busy={Boolean(outgoingPlan) || isRequestResponseBusy(props.state?.busyOperation ?? null, planRequest.id)}
            error={outgoingPlan ? undefined : requestErrors[planRequest.id]}
            onRespond={(_requestId, response) => respondToPlanImplementationRequest(planRequest, response)}
            onChooseAttachments={actions.onChooseStartAttachments}
          />
        </section>
      );
    }
    if (dockedAsyncQuestion && props.state && actions.onAnswerAsyncQuestion) {
      return (
        <section className="session-interaction-dock" data-async-question aria-label={props.language === 'zh-CN' ? '待回答问题' : 'Question to answer'}>
          {renderQueuedConversationMessages()}
          <AsyncQuestionPanel
            key={asyncQuestionIdentity(dockedAsyncQuestion)}
            item={dockedAsyncQuestion}
            focusRequest={asyncQuestionDock.focusRequest}
            state={props.state}
            language={props.language}
            onAnswer={actions.onAnswerAsyncQuestion}
            onChooseAttachments={actions.onChooseStartAttachments}
            onDismiss={() => asyncQuestionDock.dismiss(dockedAsyncQuestion)}
          />
        </section>
      );
    }
    return null;
  }

  /** 信息入口与当前会话身份绑定，切换后原浮层和读取请求一起卸载。 */
  const conversationInformation =
    !legacy && props.state ? (
      <SessionRuntimeDetails
        key={`information:${props.state.conversationId ?? navigationId}`}
        state={props.state}
        conversation={props.conversation}
        language={props.language}
        capabilities={props.capabilities}
        onLoadInformation={actions.onLoadConversationInformation}
      />
    ) : null;
  /** 恢复入口占用输入区位置；各类历史视图共用同一柔雾渐变托底与错误反馈。 */
  const taskReadOnlyAction = props.readOnlyGate ? (
    <div className="session-composer-stack session-readonly-actions">
      {legacy ? <LegacyConversationBanner language={props.language} /> : null}
      <Button size="regular" className="session-readonly-reopen-action" busy={props.readOnlyGate.busy} onClick={() => props.readOnlyGate?.onAction()}>
        <ArrowCounterClockwise aria-hidden="true" weight="regular" />
        <span>{props.readOnlyGate.busy ? (props.language === 'zh-CN' ? '正在重新打开…' : 'Reopening…') : props.readOnlyGate.actionLabel}</span>
      </Button>
      {props.readOnlyGate.error
        ? (() => {
            const zh = props.language === 'zh-CN';
            const { summary, openDetails } = resolveInlineApplicationError(props.readOnlyGate.error, { language: zh ? 'zh-CN' : 'en' });
            return (
              <InlineNotice
                variant="inline"
                tone="error"
                actions={
                  openDetails ? (
                    <NoticeActionButton action="details" onClick={openDetails}>
                      {zh ? '查看详情' : 'View details'}
                    </NoticeActionButton>
                  ) : null
                }
              >
                {summary}
              </InlineNotice>
            );
          })()
        : null}
    </div>
  ) : null;

  /** 顶栏、正文与浏览器作为整体让出终端空间，保持各工作面的边界对齐。 */
  const primaryPane = (
    <>
      <MotionPresence>{imagePreviewRequest ? <FilePreviewDialog request={imagePreviewRequest} zh={props.language === 'zh-CN'} onClose={() => setImagePreviewRequest(null)} /> : null}</MotionPresence>
      {props.headerHidden ? (
        props.informationHost && conversationInformation ? (
          createPortal(conversationInformation, props.informationHost)
        ) : null
      ) : displayedHeader ? (
        <header className="session-thread-header" data-context-toolbar={contextToolbarPresent || undefined} data-quick-actions-popover-open={quickActionsPopoverOpen || undefined}>
          {!props.embeddedInTask ? (
            <div key={navigationId} className="session-thread-title-copy" data-conversation-transition="true" inert={contextCoversConversation && contextToolbarPresent}>
              <span className="session-thread-title-row">
                {displayedHeader.taskId && actions.onOpenTaskDetail ? (
                  <Button
                    unstyled
                    type="button"
                    className="session-thread-task-title"
                    data-icon-tooltip={displayedHeader.title}
                    aria-label={props.language === 'zh-CN' ? `打开任务详情：${displayedHeader.title}` : `Open task details: ${displayedHeader.title}`}
                    onClick={() => {
                      if (displayedHeader.taskId) return actions.onOpenTaskDetail?.(displayedHeader.taskId);
                    }}
                  >
                    {displayedHeader.title}
                  </Button>
                ) : (
                  <strong data-icon-tooltip={displayedHeader.title}>{displayedHeader.title}</strong>
                )}
                {conversationInformation}
                {displayedHeader.taskId && displayedHeader.taskManagementStatus && displayedHeader.taskManagementStatusOptions?.length && actions.onTaskManagementStatusChange ? (
                  <TaskManagementStatusSelect
                    size="compact"
                    ariaLabel={props.language === 'zh-CN' ? `修改任务状态：${displayedHeader.title}` : `Change task status: ${displayedHeader.title}`}
                    value={displayedHeader.taskManagementStatus.id}
                    options={displayedHeader.taskManagementStatusOptions.map((status) => ({
                      value: status.id,
                      label: status.label,
                      color: status.color,
                    }))}
                    onChange={(status) => {
                      if (!displayedHeader.taskId || status === displayedHeader.taskManagementStatus?.id) return;
                      return Promise.resolve(actions.onTaskManagementStatusChange?.(displayedHeader.taskId, status)).catch(() => undefined);
                    }}
                    className="session-thread-task-status"
                    disabled={props.taskManagementStatusChangeBusy}
                    searchable={false}
                  />
                ) : displayedHeader.taskManagementStatus ? (
                  <span
                    className="task-status-chip task-status-custom session-thread-task-status"
                    style={{ '--task-status-tone': displayedHeader.taskManagementStatus.color } as CSSProperties}
                    role="status"
                    aria-label={props.language === 'zh-CN' ? `任务状态：${displayedHeader.taskManagementStatus.label}` : `Task status: ${displayedHeader.taskManagementStatus.label}`}
                    data-icon-tooltip={props.language === 'zh-CN' ? `任务状态：${displayedHeader.taskManagementStatus.label}` : `Task status: ${displayedHeader.taskManagementStatus.label}`}
                  >
                    <strong>{displayedHeader.taskManagementStatus.label}</strong>
                  </span>
                ) : null}
              </span>
            </div>
          ) : null}
          <div className="session-context-header-tools">
            <div className="session-thread-header-actions">
              {props.embeddedInTask ? conversationInformation : null}
              {!legacy && props.conversation && props.state && !props.quickActionsSuppressed ? (
                <SessionQuickActionsCard
                  gitContext={props.gitContext}
                  language={props.language}
                  conversation={props.conversation}
                  state={props.state}
                  task={props.task}
                  persistentHost={quickActionsPersistentHost}
                  dockHost={browserPresent ? browserEnvironmentHost : null}
                  deliveryActionHost={contextPresent && contextWorkspace.kind === 'turn_diff' ? turnDiffDeliveryHost : null}
                  conversationColumnWidth={conversationColumnWidth}
                  environmentCollapsed={environmentCollapsed}
                  onEnvironmentCollapsedChange={(collapsed) => {
                    setEnvironmentToggleAnimated(true);
                    setEnvironmentCollapsed(collapsed);
                  }}
                  suppressed={props.quickActionsSuppressed}
                  capabilities={props.capabilities}
                  onLoadCapabilities={actions.onLoadCapabilities}
                  onLoadSkills={actions.onLoadSkills}
                  onOpenGitDelivery={actions.onOpenTaskGitDelivery}
                  sideQuestionOpen={contextWorkspace.kind === 'question' && !projectTools.open}
                  sideQuestionStatus={sideQuestionStatus}
                  onToggleSideQuestion={
                    props.renderSideQuestion
                      ? (trigger) => {
                          contextReturnFocusRef.current = trigger;
                          if (contextWorkspace.kind === 'question' && !projectTools.open) {
                            void closeContextWorkspace();
                            return;
                          }
                          setSideQuestionState((current) => current ?? createSideQuestionState());
                          setContextFullWidth(false);
                          setContextWorkspace({ kind: 'question' });
                        }
                      : undefined
                  }
                  browserOpen={browserOpen}
                  onToggleBrowser={(trigger) => {
                    contextReturnFocusRef.current = trigger;
                    if (browserOpen && !projectTools.open) {
                      void closeContextWorkspace();
                      return;
                    }
                    contextRestoredRef.current = false;
                    setContextFullWidth(false);
                    setContextWorkspace({ kind: 'browser' });
                  }}
                  terminalOpen={terminalOpen}
                  onToggleTerminal={
                    terminalAvailable
                      ? (trigger) => {
                          terminalReturnFocusRef.current = trigger;
                          if (terminalOpen) {
                            closeSessionTerminal();
                            return;
                          }
                          setTerminalMounted(true);
                          setTerminalOpen(true);
                          setTerminalFocusRequest((current) => current + 1);
                        }
                      : undefined
                  }
                  subagents={subagents}
                  subagentCount={subagentCount}
                  subagentsOpen={contextOpen && contextWorkspace.kind === 'subagents'}
                  onStopOperationAgent={actions.onStopOperationAgent}
                  onOpenSubagents={actions.onLoadSubagents && actions.onLoadSubagentThread ? openSubagentWorkspace : undefined}
                  onStartCodeReview={(selection: SessionCodeReviewSelection) => {
                    if (props.conversation && !props.conversation.workspaceId && !props.conversation.environmentId && owner && actions.onStartProjectConversation) {
                      return actions.onStartProjectConversation({
                        owner: { kind: 'project', projectId: owner.projectId, projectName: owner.projectName },
                        source: 'code_review',
                        inheritConversationId: props.conversation.id,
                        content: '请审查当前会话工作树的代码变化。',
                        attachments: [],
                        permissionMode: 'read-only',
                        collaborationMode: 'default',
                        serviceTierSelection: selection.serviceTierSelection,
                        model: selection.model,
                        effort: selection.effort,
                        ...(selection.skillId ? { skillReferences: [{ id: selection.skillId }] } : {}),
                      });
                    }
                    if (!props.task || !props.conversation || !actions.onStartConversation || props.conversation.projectId !== props.task.projectId || props.conversation.taskId !== props.task.id) {
                      return {
                        state: 'failed',
                        message: props.language === 'zh-CN' ? '此对话没有可用于代码审查的任务工作目录。' : 'This conversation has no task working folder available for code review.',
                      };
                    }
                    return actions.onStartConversation({
                      mode: 'create',
                      source: 'code_review',
                      task: props.task,
                      inheritConversationId: props.conversation.id,
                      content: props.language === 'zh-CN' ? '请审查当前工作区的完整代码变化。' : 'Review all code changes in the current workspace.',
                      permissionMode: selection.permissionMode,
                      collaborationMode: 'default',
                      serviceTierSelection: selection.serviceTierSelection,
                      model: selection.model,
                      effort: selection.effort,
                      agentKind: selection.agentKind,
                      ...(selection.skillId ? { skillId: selection.skillId } : {}),
                    });
                  }}
                  onAddSources={composerReadOnly || props.suppressComposer ? undefined : actions.onChooseAttachments}
                  onOpenSource={(resource) => openConversationResource(resource, defaultOpenTarget(resource))}
                  onLoadResourcePreview={actions.onLoadResourcePreview}
                  onPopoverOpenChange={setQuickActionsPopoverOpen}
                  onWorktreeReclaimedChange={setWorktreeReclaimed}
                />
              ) : null}
            </div>
            <div ref={setContextToolbarHost} className="session-context-toolbar-host" inert={!contextOpen} data-context-open={contextToolbarPresent ? contextOpen : undefined} data-context-restored={contextRestored ? 'true' : undefined} />
          </div>
          {/* 运行详情归左侧正文；旧会话或未就绪会话仅在标题下保留项目名称。 */}
          {(legacy || !props.state) && displayedHeader.contextLabel ? (
            <div className="session-thread-subtitle-row">
              <small className="session-thread-project-name" data-icon-tooltip={displayedHeader.contextLabel}>
                {displayedHeader.contextLabel}
              </small>
            </div>
          ) : null}
        </header>
      ) : null}

      {conversationSurfaceError
        ? (() => {
            const zh = props.language === 'zh-CN';
            const { summary, openDetails } = resolveInlineApplicationError(conversationSurfaceError, { language: zh ? 'zh-CN' : 'en' });
            return (
              <InlineNotice
                variant="strip"
                tone="error"
                className="session-composer-unavailable"
                actions={
                  openDetails ? (
                    <NoticeActionButton action="details" onClick={openDetails}>
                      {zh ? '查看详情' : 'View details'}
                    </NoticeActionButton>
                  ) : null
                }
              >
                {summary}
              </InlineNotice>
            );
          })()
        : null}

      {legacy && props.conversation ? (
        <>
          {props.loadState === 'loading' ? (
            <p className="session-legacy-load-status" role="status" aria-live="polite">
              <span className="session-command-spinner" aria-hidden="true" />
              {copy.loading}
            </p>
          ) : null}
          {props.loadState === 'error' ? (
            <p className="session-legacy-load-status" role="status">
              {props.language === 'zh-CN' ? '旧会话仍保持只读。' : 'The legacy conversation remains read-only.'}
            </p>
          ) : null}
          {legacyMessages.length > 0 ? (
            <ReadingStateScope id={`legacy:${props.conversation.projectId}:${navigationId}`}>
              <LegacyConversationTranscript label={copy.legacyTranscript}>
                {legacyMessages.map((message) => (
                  <article key={message.id} className={`session-legacy-message session-legacy-message-${message.role}`}>
                    <strong>{message.role}</strong>
                    <ConversationMarkdown text={message.content} streamId={`legacy:${props.conversation!.id}:${message.id}`} phase="final" language={props.language} />
                  </article>
                ))}
                <span ref={legacyLatestContentRef} className="session-latest-content-marker" aria-hidden="true" />
              </LegacyConversationTranscript>
            </ReadingStateScope>
          ) : null}
          {props.readOnlyGate ? (
            taskReadOnlyAction
          ) : (
            <div className="session-composer-stack session-readonly-actions">
              <LegacyConversationBanner language={props.language} />
              {actions.onNewConversation ? (
                <Button size="compact" onClick={actions.onNewConversation}>
                  {copy.newConversation}
                </Button>
              ) : null}
            </div>
          )}
        </>
      ) : props.state ? (
        <>
          <div className="session-thread-split" data-context-open={contextOpen || undefined} data-context-full-width={contextFullWidth || undefined}>
            <div className="session-thread-body">
              <div
                ref={browserSplitRef}
                className="session-conversation-browser-layout"
                data-browser-open={contextOpen || undefined}
                data-browser-expanded={(contextOpen && contextFullWidth) || undefined}
                data-context-kind={contextWorkspace.kind}
                data-browser-resizing={browserResizing || undefined}
              >
                <div className="session-conversation-pane" inert={contextCoversConversation}>
                  <SessionTranscriptProjection
                    state={props.state}
                    controller={props.stateController}
                    navigationId={navigationId}
                    bottomDockRef={bottomDockRef}
                    searchTurnNavigation={contextCoversConversation ? undefined : mainSearchNavigation}
                    language={props.language}
                    models={props.capabilities?.models}
                    assistantLabel={assistantLabel}
                    historyOnly={props.historyOnly}
                    composerQueueVisible={!props.historyOnly && !props.suppressComposer}
                    projectPersistedPlans={props.projectPersistedPlans}
                    localSubmissionRevision={localSubmissionRevision}
                    historyLoading={Boolean(props.transcriptLoading ?? ((props.state.transportState === 'hydrating' || props.state.transportState === 'connecting') && !props.state.snapshot)) && !props.state.snapshot}
                    attentionTurnId={props.conversation?.hasUnreadAttention ? props.conversation.attentionTurnId : null}
                    subagents={subagents}
                    spawnTurnByThread={subagentActivity.spawnTurnByThread}
                    operationHandoffTurnIds={operationHandoffTurnIds}
                    operationAgentRunning={props.conversation?.operationAgentRunning}
                    selectedSubagentThreadId={contextOpen && contextWorkspace.kind === 'subagents' ? selectedSubagentThreadId : null}
                    onOpenSubagent={actions.onLoadSubagents && actions.onLoadSubagentThread ? stableOpenSubagentWorkspace : undefined}
                    onLatestContentVisibilityChange={reportLatestContentVisibility}
                    creationStatus={props.creationStatus}
                    onEditUserItem={transcriptInteractionsEnabled && actions.onEditUserItem ? stableEditUserItem : undefined}
                    onOpenAiSettings={actions.onOpenAiSettings}
                    onReconnect={transcriptInteractionsEnabled ? actions.onReconnect : undefined}
                    onRetryFailedTurn={transcriptInteractionsEnabled || historyComposerWritable ? actions.onRetryFailedTurn : undefined}
                    onReconnectCodex={transcriptInteractionsEnabled ? actions.onReconnectCodex : undefined}
                    onInterrupt={!props.historyOnly && actions.onInterrupt ? actions.onInterrupt : undefined}
                    onRetryQueuedSubmission={transcriptInteractionsEnabled && actions.onRetryQueuedSubmission ? stableRetryQueuedSubmission : undefined}
                    onRetryPendingSend={transcriptInteractionsEnabled ? actions.onRetryPendingSend : undefined}
                    onCancelPendingSend={transcriptInteractionsEnabled ? actions.onCancelPendingSend : undefined}
                    onCancelQueuedSubmission={transcriptInteractionsEnabled && actions.onDeleteQueuedSubmission ? stableCancelQueuedSubmission : undefined}
                    onOpenAsyncQuestion={transcriptInteractionsEnabled && !props.suppressComposer && actions.onAnswerAsyncQuestion ? stableOpenAsyncQuestion : undefined}
                    openPlanItem={contextOpen ? planWorkspaceItem : null}
                    onSelectPlan={stableSelectPlan}
                    onOpenResource={transcriptReadActionsEnabled ? stableOpenConversationResource : undefined}
                    onLoadResourcePreview={transcriptReadActionsEnabled ? actions.onLoadResourcePreview : undefined}
                    onCallMcpAppTool={transcriptInteractionsEnabled ? actions.onCallMcpAppTool : undefined}
                    onLoadEarlierHistory={transcriptReadActionsEnabled ? actions.onLoadEarlierHistory : undefined}
                    onLoadTurnProcess={transcriptReadActionsEnabled ? actions.onLoadTurnProcess : undefined}
                    onLoadConversationResources={transcriptReadActionsEnabled ? actions.onLoadConversationResources : undefined}
                    onLoadTurnArtifacts={transcriptReadActionsEnabled ? actions.onLoadTurnArtifacts : undefined}
                    onLoadV2Content={transcriptReadActionsEnabled ? actions.onLoadV2Content : undefined}
                    onLoadV2ToolResult={transcriptReadActionsEnabled ? actions.onLoadV2ToolResult : undefined}
                    reviewedTurnId={contextOpen && contextWorkspace.kind === 'turn_diff' ? contextWorkspace.turnId : null}
                    onReviewTurnChanges={transcriptReadActionsEnabled ? stableReviewTurnChanges : undefined}
                    onOperateTurnChangeSet={transcriptInteractionsEnabled && actions.onOperateTurnChangeSet ? stableOperateTurnChangeSet : undefined}
                    onAskInSidebar={props.renderSideQuestion ? stableAskInSidebar : undefined}
                    onAddResponseAnnotation={contextDraftWritable ? stableAddResponseAnnotation : undefined}
                    onUpdateResponseAnnotation={contextDraftWritable ? stableUpdateResponseAnnotation : undefined}
                    onRemoveResponseAnnotation={contextDraftWritable ? stableRemoveResponseAnnotation : undefined}
                  />
                  <div ref={bottomDockRef} className="session-bottom-dock">
                    {props.suppressComposer || props.historyOnly || !dockedPlan ? null : <SessionPlanProgress plan={dockedPlan} language={props.language} />}
                    <div ref={bottomInputRef} className="session-bottom-input" data-plan-refinement-transition={outgoingPlan ? true : undefined}>
                      {renderBottomInteraction()}
                      {transcriptPreparationError ? (
                        <InlineNotice
                          variant="strip"
                          tone={transcriptPreparationError.retryable ? 'warning' : 'error'}
                          role="status"
                          className="session-composer-unavailable"
                          actions={
                            transcriptPreparationError.retryable && actions.onReconnect ? (
                              <NoticeActionButton action="primary" onClick={() => actions.onReconnect?.()}>
                                <ArrowClockwiseIcon aria-hidden="true" />
                                {props.language === 'zh-CN' ? '重试' : 'Retry'}
                              </NoticeActionButton>
                            ) : (
                              <NoticeActionButton action="details" onClick={() => reportApplicationError(transcriptPreparationError, { language: props.language === 'zh-CN' ? 'zh-CN' : 'en' })}>
                                {props.language === 'zh-CN' ? '查看详情' : 'View details'}
                              </NoticeActionButton>
                            )
                          }
                        >
                          {props.language === 'zh-CN'
                            ? transcriptPreparationError.message
                            : transcriptPreparationError.retryable
                              ? 'Conversation history is still being prepared. Try again later.'
                              : 'Conversation history could not be prepared. View the error details.'}
                        </InlineNotice>
                      ) : props.state?.transcriptInitializing && props.state.snapshot ? (
                        <InlineNotice variant="strip" tone="neutral" role="status" busy className="session-composer-unavailable">
                          {props.language === 'zh-CN' ? '正在准备会话历史，当前内容已保留。' : 'Preparing conversation history. Your current content is preserved.'}
                        </InlineNotice>
                      ) : null}
                      {props.readOnlyGate ? (
                        taskReadOnlyAction
                      ) : showConversationComposer ? (
                        <>
                          {goal ? <GoalRail goal={goal} language={props.language} onOpen={() => setGoalPanelOpen(true)} /> : null}
                          <div className="session-composer-stack">
                            {renderQueuedConversationMessages()}
                            {renderConversationComposer()}
                          </div>
                        </>
                      ) : null}
                    </div>
                    {!props.historyOnly && interruptArmed ? (
                      <p className="session-interrupt-confirm" role="status">
                        {copy.interruptConfirm}
                      </p>
                    ) : null}
                  </div>
                </div>
                {/* 常驻环境卡与会话并排占位，让正文和输入框一起避让。 */}
                <div
                  ref={setQuickActionsPersistentHost}
                  className="session-quick-actions-persistent-host"
                  data-persistent-open={persistentQuickActionsOpen || undefined}
                  data-persistent-animated={environmentToggleAnimated || undefined}
                  onTransitionEnd={(event) => {
                    if (event.target === event.currentTarget && event.propertyName === 'flex-basis') setEnvironmentToggleAnimated(false);
                  }}
                />
                {props.conversation && contextPresent && contextWorkspace.kind !== 'none' ? (
                  <aside
                    ref={contextMotionRef}
                    className="session-browser-sidecar session-context-sidecar"
                    data-context-open={contextOpen}
                    data-context-restored={contextRestored ? 'true' : undefined}
                    data-context-owner={props.conversation.id}
                    aria-label={contextWorkspaceLabel(contextWorkspace, props.language)}
                    aria-hidden={!contextOpen}
                    inert={!contextOpen}
                  >
                    <div
                      className="session-browser-resizer"
                      role="separator"
                      aria-label={props.language === 'zh-CN' ? '调整会话与右侧面板宽度' : 'Resize conversation and side panel'}
                      aria-orientation="vertical"
                      aria-valuemin={38}
                      aria-valuemax={72}
                      aria-valuenow={browserPaneShare}
                      tabIndex={!contextOpen || contextFullWidth ? -1 : 0}
                      onPointerDown={handleBrowserResizePointerDown}
                      onPointerMove={handleBrowserResizePointerMove}
                      onPointerUp={finishBrowserResize}
                      onPointerCancel={finishBrowserResize}
                      onLostPointerCapture={() => {
                        cancelPendingBrowserResizeFrame();
                        browserResizeActiveRef.current = false;
                        setBrowserResizing(false);
                      }}
                      onKeyDown={handleBrowserResizeKeyDown}
                    />
                    <div className="session-browser-pane" data-environment-open={(browserPresent && quickActionsPopoverOpen) || undefined} data-environment-stacked={resolvedBrowserTargetWidth < 760 || undefined}>
                      <ReadingStateScope id={JSON.stringify([props.conversation.projectId, navigationId])}>
                        {sideQuestionState && props.renderSideQuestion
                          ? props.renderSideQuestion(sideQuestionState, setSideQuestionState, contextWorkspace.kind === 'question', contextFullWidth, setContextFullWidth, closeContextWorkspace, contextToolbarHost)
                          : null}
                        {/* 浏览页面不依赖批注发送能力；冷历史等工作面也必须挂载浏览器。 */}
                        {contextWorkspace.kind === 'browser' ? (
                          <BrowserWorkspace
                            toolbarHost={contextToolbarHost}
                            conversationId={props.state?.conversationId ?? props.conversation.id}
                            initialSnapshot={browserSnapshotRef.current}
                            language={props.language}
                            disabled={composerReadOnly || !actions.onStageBrowserComments}
                            expanded={contextFullWidth}
                            canSplit={browserLayoutWidth > 840}
                            prepareCloseRef={browserPrepareCloseRef}
                            onClose={stableCloseContextWorkspace}
                            onToggleExpanded={stableToggleBrowserExpanded}
                            onResetSize={stableResetBrowserSize}
                            onStageComments={stableStageBrowserComments}
                            onStopAutomation={stableStopBrowserAutomation}
                          />
                        ) : null}
                        {browserPresent ? <div ref={setBrowserEnvironmentHost} className="session-browser-environment-host" /> : null}
                        {contextWorkspace.kind === 'subagents' && actions.onLoadSubagents && actions.onLoadSubagentThread ? (
                          <SubagentWorkspace
                            language={props.language}
                            conversationId={props.state.conversationId ?? props.conversation.id}
                            initialSnapshot={props.subagentListSnapshot}
                            taskPreviews={subagentActivity.taskPreviews}
                            threadRequest={contextWorkspace.threadRequest}
                            onSelectedThreadChange={setSelectedSubagentThreadId}
                            toolbarHost={contextToolbarHost}
                            canSplit={browserLayoutWidth > 840}
                            fullWidth={contextFullWidth}
                            onFullWidthChange={setContextFullWidth}
                            onClose={closeContextWorkspace}
                            loadList={actions.onLoadSubagents}
                            loadThread={actions.onLoadSubagentThread}
                            onStopOperationAgent={actions.onStopOperationAgent}
                          />
                        ) : null}
                        {contextWorkspace.kind === 'plan' && planWorkspaceItem ? (
                          <PlanWorkspace
                            item={planWorkspaceItem}
                            language={props.language}
                            toolbarHost={contextToolbarHost}
                            open={contextOpen}
                            canSplit={browserLayoutWidth > 840}
                            fullWidth={contextFullWidth}
                            onFullWidthChange={setContextFullWidth}
                            onClose={closeContextWorkspace}
                          />
                        ) : null}
                        {contextWorkspace.kind === 'file' ? (
                          <FilePreviewWorkspace
                            request={contextWorkspace.request}
                            location={contextWorkspace.location}
                            commentPath={contextWorkspace.commentPath}
                            language={props.language}
                            toolbarHost={contextToolbarHost}
                            canSplit={browserLayoutWidth > 840}
                            fullWidth={contextFullWidth}
                            comments={props.state?.contextDraft.codeComments}
                            onCommentsChange={contextDraftWritable ? updateCodeComments : undefined}
                            onFullWidthChange={setContextFullWidth}
                            onClose={closeContextWorkspace}
                          />
                        ) : null}
                        {contextWorkspace.kind === 'source' ? (
                          <SourceWorkspace
                            state={sourceWorkspaceState}
                            onStateChange={setSourceWorkspaceState}
                            onLoadPreview={contextOpen && transcriptReadActionsEnabled ? actions.onLoadResourcePreview : undefined}
                            onLoadReview={contextOpen && transcriptReadActionsEnabled ? actions.onLoadResourceReview : undefined}
                            canSplit={browserLayoutWidth > 840}
                            toolbarHost={contextToolbarHost}
                            preview={contextWorkspace.preview}
                            onOpen={transcriptReadActionsEnabled ? (target, resource) => openConversationResource(resource ?? contextWorkspace.preview.resource, target) : undefined}
                            resources={sourceFiles}
                            onOpenFile={transcriptReadActionsEnabled ? (resource) => openConversationResource(resource, 'zeus_source') : undefined}
                            viewMode={contextWorkspace.viewMode}
                            onViewModeChange={(viewMode) => setContextWorkspace((current) => (current.kind === 'source' ? { ...current, viewMode } : current))}
                            language={props.language}
                            fullWidth={contextFullWidth}
                            onFullWidthChange={setContextFullWidth}
                            onClose={closeContextWorkspace}
                            comments={props.state?.contextDraft.codeComments}
                            onCommentsChange={contextDraftWritable ? updateCodeComments : undefined}
                          />
                        ) : null}
                        {contextWorkspace.kind === 'turn_diff' && turnDiffChangeSet ? (
                          <TurnDiffWorkspace
                            toolbarHost={contextToolbarHost}
                            deliveryActionRef={setTurnDiffDeliveryHost}
                            canSplit={browserLayoutWidth > 840}
                            changeSet={turnDiffChangeSet}
                            filesOpen={contextWorkspace.filesOpen}
                            onFilesOpenChange={(filesOpen) => setContextWorkspace((current) => (current.kind === 'turn_diff' ? { ...current, filesOpen } : current))}
                            language={props.language}
                            fullWidth={contextCoversConversation}
                            onFullWidthChange={setContextFullWidth}
                            onClose={closeContextWorkspace}
                            loading={props.state?.snapshot?.v2Paging?.changeSetsByTurn[turnDiffChangeSet.providerTurnId]?.loading}
                            loadError={props.state?.snapshot?.v2Paging?.changeSetsByTurn[turnDiffChangeSet.providerTurnId]?.error}
                            onLoad={() => actions.onLoadTurnArtifacts?.(turnDiffChangeSet.providerTurnId)}
                            onOperate={!interactionReadOnly && actions.onOperateTurnChangeSet ? operateTurnChangeSet : undefined}
                            onOpenFile={(file, line) => openTurnChangeFile(turnDiffChangeSet, file, line)}
                            onLoadPreview={actions.onLoadTurnChangeFilePreview}
                            comments={props.state?.contextDraft.codeComments}
                            onCommentsChange={contextDraftWritable ? updateCodeComments : undefined}
                          />
                        ) : null}
                      </ReadingStateScope>
                    </div>
                  </aside>
                ) : null}
              </div>
            </div>
          </div>
          <MotionPresence>
            {goalPanelOpen ? (
              <GoalPanel
                open={goalPanelOpen}
                language={props.language}
                goal={goal}
                timeline={props.state?.snapshot?.goalTimeline ?? []}
                capability={goalCapability}
                busy={goalBusy}
                error={goalError}
                onDismiss={() => setGoalPanelOpen(false)}
                onSave={goalWritable && actions.onSetGoal ? (objective) => runGoalAction(() => actions.onSetGoal?.(objective)) : undefined}
                onPause={goalWritable && actions.onPauseGoal ? () => runGoalAction(actions.onPauseGoal) : undefined}
                onResume={goalWritable && actions.onResumeGoal ? () => runGoalAction(actions.onResumeGoal) : undefined}
                onClear={goalWritable && actions.onClearGoal ? (confirmUnfinished) => runGoalAction(() => actions.onClearGoal?.(confirmUnfinished), true) : undefined}
              />
            ) : null}
          </MotionPresence>
        </>
      ) : props.readOnlyGate ? (
        taskReadOnlyAction
      ) : (
        <NewConversationComposer
          key={owner?.kind === 'task' ? `task:${owner.taskId}` : 'project'}
          inputSuggestionSettings={props.inputSuggestionSettings}
          onGenerateInputSuggestion={props.onGenerateInputSuggestion}
          drafts={props.newConversationDrafts}
          language={props.language}
          taskBranchPrefix={props.taskBranchPrefix}
          owner={owner}
          task={props.task}
          projects={props.projects}
          autoFocus={props.autoFocusNewConversation}
          loadState={props.loadState}
          loadError={props.loadError}
          capabilities={props.capabilities}
          onStartTask={actions.onStartConversation}
          onStartProject={actions.onStartProjectConversation}
          onLoadCapabilities={actions.onLoadCapabilities}
          onLoadSkills={actions.onLoadSkills}
          onOpenSuggestionSettings={actions.onOpenSuggestionSettings}
          onOpenComputerSettings={actions.onOpenComputerSettings}
          onSelectProject={actions.onSelectNewConversationProject}
          projectGitClient={actions.newConversationProjectGitClient}
          onExecuteProjectGit={actions.onExecuteNewConversationProjectGit}
          onChooseAttachments={actions.onChooseStartAttachments}
        />
      )}
    </>
  );

  /** 完整会话共享附件预览路由，创建会话前沿用独立附件容器。 */
  const workspace = (
    <section
      ref={workspaceRootRef}
      className="session-workspace-root"
      aria-label={copy.workspace}
      data-transport-state={props.state?.transportState ?? props.loadState ?? 'empty'}
      data-embedded-in-task={props.embeddedInTask || undefined}
      data-conversation-state={props.state?.conversationState ?? (legacy ? 'legacy_readonly' : 'empty')}
      onKeyDownCapture={handleWorkspaceKeyDownCapture}
      onPointerDownCapture={(event) => {
        if (!contextOpen || !(event.target instanceof Element)) return;
        const active = Boolean(event.target.closest('.session-context-sidecar, .session-context-toolbar-host'));
        window.zeus?.notifySessionContextActivity?.({ active, kind: active ? contextActivityKind : 'none', ownerConversationId: props.conversation?.id });
      }}
      onFocusCapture={(event) => {
        if (!contextOpen || !(event.target instanceof Element)) return;
        const active = Boolean(event.target.closest('.session-context-sidecar, .session-context-toolbar-host'));
        window.zeus?.notifySessionContextActivity?.({ active, kind: active ? contextActivityKind : 'none', ownerConversationId: props.conversation?.id });
      }}
    >
      <div
        className={`session-primary-pane${!legacy && props.state ? ' session-sidecar-layout' : ''}`}
        data-context-resizing={browserResizing || undefined}
        data-context-open={contextPresent ? contextOpen : undefined}
        style={{ '--session-context-width': `${keepContextWidth ? resolvedBrowserTargetWidth : 0}px` } as CSSProperties}
      >
        {primaryPane}
      </div>
      {(terminalMounted || terminalOpen) && terminalAvailable && props.terminalClient && props.conversation && props.projectPath ? (
        <SessionTerminalPanel
          key={props.conversation.projectId}
          client={props.terminalClient}
          language={props.language}
          visible={terminalOpen && retainedVisible}
          projectId={props.conversation.projectId}
          projectName={owner?.projectName ?? props.conversation.projectId}
          conversationId={props.conversation.id}
          taskId={props.task?.id ?? props.conversation.taskId ?? undefined}
          focusRequest={terminalFocusRequest}
          onClose={closeSessionTerminal}
        />
      ) : null}
    </section>
  );
  return (
    <ActivitySkillCatalogContext.Provider value={actions.onLoadSkills}>
      <FilePreviewOpenContext.Provider value={props.conversation ? openFilePreview : null}>
        <FileSelectionQuestionContext.Provider value={props.renderSideQuestion ? stableAskAboutFileInSidebar : null}>{workspace}</FileSelectionQuestionContext.Provider>
      </FilePreviewOpenContext.Provider>
    </ActivitySkillCatalogContext.Provider>
  );
}

export function selectDockedTurnPlan(state: NativeSessionState): NativeSessionState['turnsByProviderId'][string]['plan'] {
  if (!state.activeTurnId) return null;
  const turn = state.turnsByProviderId[state.activeTurnId];
  if (!turn || turn.completedAt || (turn.status !== 'running' && turn.status !== 'waiting' && turn.status !== 'dispatching')) return null;
  return turn.plan;
}

function contextWorkspaceLabel(workspace: SessionContextWorkspace, language: SessionUiLanguage): string {
  const zh = language === 'zh-CN';
  if (workspace.kind === 'question') return zh ? '侧边栏会话' : 'Sidebar conversation';
  if (workspace.kind === 'browser') return zh ? '会话浏览器' : 'Conversation browser';
  if (workspace.kind === 'subagents') return zh ? '智能体' : 'Agents';
  if (workspace.kind === 'plan') return zh ? '计划工作区' : 'Plan workspace';
  if (workspace.kind === 'file') return zh ? '文件审阅' : 'File review';
  if (workspace.kind === 'source') return zh ? '源码预览' : 'Source preview';
  if (workspace.kind === 'turn_diff') return zh ? '变更审核' : 'Change review';
  return zh ? '会话上下文工作区' : 'Conversation context workspace';
}

/** 从协调事件提取已派发的成员、所在轮次和任务原文。 */
export function projectSubagentActivity(items: readonly NativeSessionItemBuffer[]) {
  const threadIds = new Set<string>();
  const spawnTurnByThread = new Map<string, string>();
  const taskPreviews = new Map<string, string>();
  const revisions: string[] = [];
  for (const item of items) {
    const payloadType = typeof item.payload.type === 'string' ? item.payload.type : item.type;
    const type = payloadType.toLowerCase().replaceAll(/[^a-z]/gu, '');
    if (type !== 'subagentactivity' && type !== 'collabagenttoolcall') continue;
    revisions.push(`${item.key}:${item.status}:${item.updatedAt ?? ''}`);
    if (typeof item.payload.agentThreadId === 'string') threadIds.add(item.payload.agentThreadId);
    const states = isRecord(item.payload.agentsStates) ? item.payload.agentsStates : {};
    const receivers = new Set([...(Array.isArray(item.payload.receiverThreadIds) ? item.payload.receiverThreadIds : []), ...Object.keys(states)]);
    const tool = typeof item.payload.tool === 'string' ? item.payload.tool.toLowerCase().replaceAll(/[^a-z]/gu, '') : '';
    const spawned = type === 'collabagenttoolcall' && item.status !== 'failed' && (tool === 'spawn' || tool === 'spawnagent');
    const spawnPrompt = spawned ? subagentSpawnPrompt(item.payload) : undefined;
    for (const id of receivers) {
      if (typeof id !== 'string' || !id) continue;
      threadIds.add(id);
      if (!spawned) continue;
      spawnTurnByThread.set(id, item.turnId);
      const state = states[id];
      const prompt = spawnPrompt ?? (isRecord(state) ? subagentSpawnPrompt(state) : undefined);
      if (prompt) taskPreviews.set(id, prompt);
    }
  }
  return { threadIds: [...threadIds].sort(), revision: revisions.join('|'), spawnTurnByThread, taskPreviews };
}

/** 派发协议使用不同字段保存同一任务指令。 */
function subagentSpawnPrompt(record: Record<string, unknown>): string | undefined {
  return [record.prompt, record.instruction, record.message, record.task].find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim();
}

function normalizeProjectRelativePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^(?:\.\/)+/u, '');
}

function clearInterruptResetTimer(timerRef: { current: ReturnType<typeof setTimeout> | null }): void {
  if (timerRef.current) clearTimeout(timerRef.current);
  timerRef.current = null;
}

export function createRequestResponseGuard(): { begin(requestId: string): boolean; finish(requestId: string): void } {
  const pending = new Set<string>();
  return {
    begin(requestId) {
      if (pending.has(requestId)) return false;
      pending.add(requestId);
      return true;
    },
    finish(requestId) {
      pending.delete(requestId);
    },
  };
}

export function isRequestResponseBusy(operation: string | null, requestId: string): boolean {
  const prefixes = [`request:respond:${requestId}`, `plan-request:${requestId}`];
  return prefixes.some((prefix) => operation === prefix || operation?.startsWith(`${prefix}:`) === true);
}

export function resolveComposerFocusRestoration(input: { previousPendingCount: number; pendingCount: number; restorationPending: boolean; state: NativeSessionState | null; readOnly: boolean }): {
  restorationPending: boolean;
  shouldFocus: boolean;
} {
  if (input.pendingCount > 0) return { restorationPending: false, shouldFocus: false };
  const restorationPending = input.restorationPending || input.previousPendingCount > 0;
  if (!restorationPending || !isComposerWritableForFocus(input.state, input.readOnly)) return { restorationPending, shouldFocus: false };
  return { restorationPending: false, shouldFocus: true };
}

function isComposerWritableForFocus(state: NativeSessionState | null, readOnly: boolean): boolean {
  return Boolean(!readOnly && state && !state.busyOperation && state.conversationState !== 'legacy_readonly');
}

export function NewConversationComposer(props: {
  /** 新建项目、临时和任务会话使用同一专用模型设置。 */
  inputSuggestionSettings?: ConversationComposerProps['inputSuggestionSettings'];
  /** 未创建会话也可主动润色草稿，不提前启动 Provider。 */
  onGenerateInputSuggestion?: ConversationComposerProps['onGenerateInputSuggestion'];
  drafts?: NewConversationDraftStore;
  language: SessionUiLanguage;
  /** 新建项目会话工作树时使用的全局分支前缀。 */
  taskBranchPrefix?: string;
  owner?: SessionConversationOwner;
  task: SessionWorkspaceTask | null;
  projects?: readonly Pick<ProjectRecord, 'id' | 'name' | 'localPath'>[];
  inheritConversationId?: string;
  autoFocus?: boolean;
  docked?: boolean;
  initialContent?: string;
  initialAttachments?: NativeConversationAttachment[];
  loadState?: SessionWorkspaceProps['loadState'];
  loadError?: string | null;
  capabilities?: CodexConversationCapabilities | null;
  onStartTask?: SessionWorkspaceActions['onStartConversation'];
  onStartProject?: SessionWorkspaceActions['onStartProjectConversation'];
  onLoadCapabilities?: SessionWorkspaceActions['onLoadCapabilities'];
  onLoadSkills?: SessionWorkspaceActions['onLoadSkills'];
  onOpenSuggestionSettings?: SessionWorkspaceActions['onOpenSuggestionSettings'];
  onOpenComputerSettings?: SessionWorkspaceActions['onOpenComputerSettings'];
  onSelectProject?: SessionWorkspaceActions['onSelectNewConversationProject'];
  /** 分支选择器从此客户端的项目缓存读取已有数据。 */
  projectGitClient?: ProjectGitQueryClient;
  onExecuteProjectGit?: SessionWorkspaceActions['onExecuteNewConversationProjectGit'];
  onChooseAttachments?: SessionWorkspaceActions['onChooseStartAttachments'];
  onAccepted?: () => void | Promise<void>;
}) {
  const copy = labels[props.language];
  const textareaRef = useRef<ComposerInputHandle | null>(null);
  /** 建议跟随会话模型时，直接打开当前草稿的模型选择框。 */
  const modelTriggerRef = useRef<HTMLButtonElement | null>(null);
  /** 项目入口在切换执行项目后仍保留当前未发送的内容。 */
  const draftKey = props.owner?.kind === 'task' ? `task:${props.owner.taskId}` : 'project';
  /** 离开页面的失败只在原执行项目或原任务恢复。 */
  const failureKey = props.owner?.kind === 'project' ? `project:${props.owner.projectId}` : draftKey;
  /** 当前未发送的内容优先，空入口可恢复最早的一条失败草稿。 */
  const [restored] = useState(() => {
    const active = props.drafts?.active.get(draftKey);
    const saved = props.drafts && props.owner ? readWindowConversationDraft(draftKey, props.owner.projectId) : undefined;
    if (!active?.content && !active?.attachments.length && !active?.browserDraft?.submission && !active?.browserOpen && !active?.goalInputOpen && props.drafts) {
      if (saved) return { draft: saved };
      for (const [draft, ownerKey] of props.drafts.failed) {
        if (ownerKey === failureKey) return { draft, failed: true };
      }
    }
    return { draft: active };
  });
  /** 初始化编辑器时使用的草稿快照。 */
  const restoredDraft = restored.draft;
  /** 已提交输入不能经由窗口重载重新成为可发送草稿。 */
  const submittedToCore = useRef(restoredDraft?.submitted === true);
  /** 已离开的发送回执不再写入当前输入框。 */
  const composerMounted = useRef(false);
  useLayoutEffect(() => {
    composerMounted.current = true;
    if (restored.failed) props.drafts?.failed.delete(restored.draft);
    return () => {
      composerMounted.current = false;
    };
  }, [props.drafts, restored]);
  /** 创建界面重挂载时保留浏览器归属，不提前创建模型会话。 */
  const [browserDraft, setBrowserDraft] = useState<NewConversationBrowserDraft>(() => restoredDraft?.browserDraft ?? { conversationId: `browser-draft-${crypto.randomUUID()}`, submission: null });
  /** 项目工具覆盖新对话浏览器时统一协调焦点与原生网页。 */
  const projectTools = useContext(ProjectToolContext);
  /** 浏览器工作面随当前输入草稿恢复。 */
  const [browserOpen, setBrowserOpen] = useState(() => restoredDraft?.browserOpen ?? false);
  /** 手动关闭时，等侧栏退场后再释放标签。 */
  const [browserClosing, setBrowserClosing] = useState(false);
  const browserPrepareCloseRef = useRef<(() => Promise<void>) | null>(null);
  const browserCloseSequenceRef = useRef(0);
  const browserClosePendingRef = useRef(false);
  /** 退出时立即关闭交互，重新打开时从当前位移反向过渡。 */
  const browserVisible = browserOpen && !browserClosing;
  /** 新会话和已有会话共用同一套固定分栏与 GPU 滑出动效。 */
  const { ref: browserMotionRef, present: browserPresent } = useMotionPresence<HTMLElement>(browserVisible);
  /** 主动打开浏览器时收起项目工具。 */
  const openBrowser = useCallback(() => {
    projectTools.revealSessionContext();
    browserCloseSequenceRef.current += 1;
    browserClosePendingRef.current = false;
    setBrowserClosing(false);
    setBrowserOpen(true);
  }, [projectTools.revealSessionContext]);
  /** 浏览器全宽只属于当前阅读状态。 */
  const [browserExpanded, setBrowserExpanded] = useState(false);
  /** 草稿等待首发回执时，保留用户最近一次分栏或全宽选择。 */
  const openPanelFullWidthRef = useRef<boolean | undefined>(undefined);
  openPanelFullWidthRef.current = browserVisible ? browserExpanded : undefined;
  /** 顶栏承接既有浏览器标签栏。 */
  const [browserToolbarHost, setBrowserToolbarHost] = useState<HTMLDivElement | null>(null);
  /** 由实际容器宽度决定分栏，不使用屏幕宽度估算。 */
  const [browserLayoutWidth, setBrowserLayoutWidth] = useState(() => lastMeasuredBrowserLayoutWidth);
  /** 新对话和任务内停靠输入共用此布局容器。 */
  const browserLayoutRef = useRef<HTMLDivElement | null>(null);
  const [tokenDraft] = useState(() => restoredDraft?.tokenDraft ?? { current: [] });
  /** 有未发送内容时保留草稿设置；空草稿重新读取最近使用的配置。 */
  const hasRestoredDraftContent = Boolean(restoredDraft?.content.trim() || restoredDraft?.attachments.length || restoredDraft?.browserDraft?.submission || restoredDraft?.goalInputOpen);
  const [runtimeProjectId, setRuntimeProjectId] = useState<string | null>(() => (restoredDraft?.runtimeProjectId === props.owner?.projectId && hasRestoredDraftContent ? (restoredDraft?.runtimeProjectId ?? null) : null));
  const structuredSelectionRef = useRef<StructuredComposerSelection>({
    displayText: props.initialContent ?? '',
    promptText: props.initialContent ?? '',
    skillReferences: [],
    pluginReferences: [],
    computerUseRequested: false,
  });
  const [content, setContent] = useState(() => restoredDraft?.content ?? props.initialContent ?? '');
  const [attachments, setAttachments] = useState<NativeConversationAttachment[]>(() => [...(restoredDraft?.attachments ?? props.initialAttachments ?? [])]);
  const [permissionMode, setPermissionMode] = useState<NativePermissionMode>(() => restoredDraft?.permissionMode ?? 'auto');
  const [collaborationMode, setCollaborationMode] = useState<NativeCollaborationMode>(() => restoredDraft?.collaborationMode ?? 'default');
  const [activeNativeCommand, setActiveNativeCommand] = useState<string | null>(() => tokenDraft.current.find((token) => token.kind === 'native-command')?.stableId ?? null);
  /** 订阅登录完成后重读能力，保留输入、附件和模型偏好。 */
  const capabilitiesRevision = useCodexCapabilitiesRevision();
  const [capabilities, setCapabilities] = useState<CodexConversationCapabilities | null>(props.capabilities ?? null);
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(props.capabilities?.projectId !== props.owner?.projectId || !props.capabilities);
  const [selectedModelId, setSelectedModelId] = useState(() => restoredDraft?.selectedModelId ?? '');
  const [selectedEffort, setSelectedEffort] = useState(() => restoredDraft?.selectedEffort ?? '');
  /** 当前模型的上下文容量以 Token 为单位。 */
  const [contextCapacityTokens, setContextCapacityTokens] = useState<number | null>(() => restoredDraft?.contextCapacityTokens ?? null);
  const [serviceTierSelection, setServiceTierSelection] = useState<NativeServiceTierSelection>(() => restoredDraft?.serviceTierSelection ?? { type: 'standard' });
  const [isComposing, setIsComposing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** 仅主动发送受阻时在输入区显示网络状态，结果未知时保留原请求。 */
  const [offlineSubmission, setOfflineSubmission] = useState<'blocked' | 'unconfirmed' | null>(null);
  /** 实际联网事件触发一次目录重读，初次挂载仍使用现有缓存。 */
  const [networkRevision, setNetworkRevision] = useState(0);
  /** 创建回执到达前共用发送投影，原草稿只保留用于失败恢复。 */
  const [startingTranscript, setStartingTranscript] = useState<NativeSessionState | null>(null);
  /** 正文出现首发消息时，输入框同步消费同一发送状态中的正文、附件和网页批注。 */
  const composerState = startingTranscript ?? { draft: content, attachments, browserSubmission: browserDraft.submission };
  /** 发送失败回到输入框后，原正文组件仍可显示这次发送的错误。 */
  const [emptyDraftTranscript] = useState(createInitialSessionState);
  /** 创建方式按项目持久化，发送后清理草稿不会清理偏好。 */
  const [creationPreferences, setCreationPreferences] = useState(() => readProjectConversationCreationPreferences(browserConversationStorage(), props.owner?.projectId ?? ''));
  /** 提交与控件消费同一组创建选项。 */
  const { createTask, workspaceMode } = creationPreferences;
  useLayoutEffect(() => {
    setCreationPreferences(readProjectConversationCreationPreferences(browserConversationStorage(), props.owner?.projectId ?? ''));
  }, [props.owner?.projectId]);
  const [worktreeDrafts, setWorktreeDrafts] = useState<Record<string, ConversationWorktreeOptions>>(() => (hasRestoredDraftContent ? (restoredDraft?.worktreeDrafts ?? {}) : {}));
  const [worktreeSourceOverrides, setWorktreeSourceOverrides] = useState<Record<string, string[]>>(() => (hasRestoredDraftContent ? (restoredDraft?.worktreeSourceOverrides ?? {}) : {}));
  const worktreeProjectId = props.owner?.kind === 'project' ? props.owner.projectId : undefined;
  const worktree = worktreeProjectId ? worktreeDrafts[worktreeProjectId] : undefined;
  const pinnedWorktreeSources = worktreeProjectId ? worktreeSourceOverrides[worktreeProjectId] : undefined;
  const updateWorktree = useCallback(
    (options: ConversationWorktreeOptions | undefined, pinnedRepositoryIds?: readonly string[]) => {
      if (!worktreeProjectId) return;
      setWorktreeDrafts((current) => {
        if (!options) {
          if (!(worktreeProjectId in current)) return current;
          const next = { ...current };
          delete next[worktreeProjectId];
          return next;
        }
        return { ...current, [worktreeProjectId]: options };
      });
      if (pinnedRepositoryIds?.length) {
        setWorktreeSourceOverrides((current) => {
          const existing = current[worktreeProjectId] ?? [];
          const merged = [...new Set([...existing, ...pinnedRepositoryIds])];
          return merged.length === existing.length ? current : { ...current, [worktreeProjectId]: merged };
        });
      }
    },
    [worktreeProjectId],
  );
  const [executionContextBusy, setExecutionContextBusy] = useState(false);
  /** 恢复同一草稿时保留错误，新草稿使用独立身份，不读取项目或任务遗留记录。 */
  const systemScope = systemMessageScope(props.owner?.projectId ?? '', null, browserDraft.conversationId);
  /** 首次主动发送才允许在该草稿的会话正文显示错误。 */
  const [firstSubmission, setFirstSubmission] = useState(restoredDraft?.firstSubmission);
  /** 其他项目或草稿的发送记录不能打开当前会话的错误显示。 */
  const firstSubmittedAt = firstSubmission?.scope === systemScope ? firstSubmission.at : undefined;
  const draftSystemMessages = useConversationSystemMessages(systemScope);
  /** 空值只清理调用方的临时状态，不能删除已发生的系统消息。 */
  const setLocalError = useCallback(
    (error: string | NativeConversationStartFailure | null): void => {
      if (error) recordSystemMessage(systemScope, error, 'conversation_start', '会话操作失败。');
    },
    [systemScope],
  );
  /** 主动发送失败先判断原始原因，离线反馈只留在输入区。 */
  function showSubmissionFailure(failure: NativeConversationStartFailure, error: unknown = failure.cause ?? failure): void {
    if (userFacingNetworkIssue(error, window.navigator.onLine === false) === 'offline') {
      setOfflineSubmission(userFacingErrorCause(error).code === 'ZEUS_LOCAL_API_WRITE_OUTCOME_UNKNOWN' ? 'unconfirmed' : 'blocked');
      return;
    }
    setLocalError(failure);
  }
  /** 用户修改即保存，切换项目和重新打开创建入口时恢复。 */
  function changeCreationPreferences(change: Partial<ProjectConversationCreationPreferences>): void {
    /** 保留同项目未修改的另一项选择。 */
    const next = { ...creationPreferences, ...change };
    setCreationPreferences(next);
    try {
      writeProjectConversationCreationPreferences(browserConversationStorage(), props.owner?.projectId ?? '', next);
    } catch (error) {
      setLocalError(formatVisibleApplicationError(error, props.language === 'zh-CN' ? 'zh-CN' : 'en'));
    }
  }
  /** 成功创建前的准备故障按其真实结果更新，历史仍保留。 */
  const recoverDraftOperation = useCallback(
    (operation: import('@zeus/shared').ConversationSystemMessageInput['operation']): void => {
      recoverSystemMessageOperation(systemScope, operation);
    },
    [systemScope],
  );
  /** 接入结果只属于原草稿，切换项目或卸载时取消。 */
  const modelSetupRequestRef = useRef<AbortController | null>(null);
  useEffect(() => () => modelSetupRequestRef.current?.abort(), [props.owner?.projectId]);
  const [goalInputOpen, setGoalInputOpen] = useState(() => restoredDraft?.goalInputOpen ?? false);
  /** 本页失败后的输入恢复提交到界面后，移除对应的备用草稿。 */
  const [restoredSubmission, setRestoredSubmission] = useState<NewConversationDraft>();
  useLayoutEffect(() => {
    if (startingTranscript) return;
    if (restoredSubmission) props.drafts?.failed.delete(restoredSubmission);
    /** 清空原消息后的编辑属于新草稿，仍由持久首发记录核对原请求。 */
    const clearedSubmittedDraft = submittedToCore.current && !submitting && !content.trim() && !attachments.length && !browserDraft.submission;
    if (clearedSubmittedDraft) {
      submittedToCore.current = false;
      setFirstSubmission(undefined);
      setOfflineSubmission(null);
      if (!browserOpen) setBrowserDraft({ conversationId: `browser-draft-${crypto.randomUUID()}`, submission: null });
    }
    const active: NewConversationDraft = {
      firstSubmission: clearedSubmittedDraft ? undefined : firstSubmission,
      browserDraft,
      browserOpen,
      runtimeProjectId: runtimeProjectId ?? undefined,
      worktreeDrafts,
      worktreeSourceOverrides,
      content,
      attachments,
      permissionMode,
      collaborationMode,
      selectedModelId,
      selectedEffort,
      serviceTierSelection,
      contextCapacityTokens,
      goalInputOpen,
      tokenDraft,
      ...(submittedToCore.current ? { submitted: true } : {}),
    };
    props.drafts?.active.set(draftKey, active);
    if (props.drafts && props.owner) writeWindowConversationDraft(draftKey, props.owner.projectId, active);
  }, [
    props.drafts,
    props.owner?.projectId,
    draftKey,
    restoredSubmission,
    startingTranscript,
    submitting,
    firstSubmission,
    browserDraft,
    browserOpen,
    runtimeProjectId,
    worktreeDrafts,
    worktreeSourceOverrides,
    content,
    attachments,
    permissionMode,
    collaborationMode,
    selectedModelId,
    selectedEffort,
    serviceTierSelection,
    contextCapacityTokens,
    goalInputOpen,
    tokenDraft,
  ]);

  useLayoutEffect(() => {
    /** 挂载和缩放均重新测量可用宽度。 */
    const layout = browserLayoutRef.current;
    if (!layout) return;
    /** ResizeObserver 只写入容器的真实宽度。 */
    const observer = new ResizeObserver(() => setBrowserLayoutWidth(layout.getBoundingClientRect().width));
    observer.observe(layout);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    return window.zeus?.onBrowserEvent?.((event) => {
      if ((event.type !== 'comments_saved' && event.type !== 'comments_removed') || event.conversationId !== browserDraft.conversationId) return;
      setBrowserDraft((current) => {
        if (event.type === 'comments_saved') return { ...current, submission: mergeBrowserSubmissions(current.submission, event.prepared) };
        if (!current.submission) return current;
        /** 删除网页批注时同步移除草稿正文及对应截图。 */
        const comments = current.submission.comments.filter((comment) => !event.commentIds.includes(comment.id));
        return { ...current, submission: comments.length ? mergeBrowserSubmissions(null, { ...current.submission, comments }) : null };
      });
    });
  }, [browserDraft.conversationId]);

  /** 开始收拢时恢复输入框焦点，先冻结一帧画面再执行滑出退场。 */
  const closeBrowser = useCallback((): void => {
    if (browserClosePendingRef.current) return;
    const sequence = ++browserCloseSequenceRef.current;
    const startClose = (): void => {
      browserClosePendingRef.current = false;
      if (browserCloseSequenceRef.current !== sequence) return;
      setBrowserClosing(true);
      window.zeus?.notifySessionContextActivity?.({ active: false, kind: 'none' });
      requestAnimationFrame(() => textareaRef.current?.focus());
    };
    const snapshotReady = browserPrepareCloseRef.current ? awaitBrowserCloseSnapshot(browserPrepareCloseRef.current) : null;
    if (!snapshotReady) {
      startClose();
      return;
    }
    browserClosePendingRef.current = true;
    void snapshotReady.then(startClose);
  }, []);

  useEffect(() => {
    if (!browserClosing || browserPresent) return;
    /** 重开浏览器后忽略已过期的关闭回执。 */
    let cancelled = false;
    /** 动画结束后释放已关闭侧栏的原生标签。 */
    async function finishClose(): Promise<void> {
      try {
        await window.zeus?.closeBrowserConversation?.(browserDraft.conversationId);
        if (cancelled) return;
        recoverDraftOperation('browser_close');
        setBrowserOpen(false);
        setBrowserExpanded(false);
      } catch (error) {
        if (!cancelled) recordSystemMessage(systemScope, error, 'browser_close', '浏览器关闭失败。');
      } finally {
        if (!cancelled) setBrowserClosing(false);
      }
    }
    void finishClose();
    return () => {
      cancelled = true;
    };
  }, [browserClosing, browserPresent, browserDraft.conversationId, systemScope, recoverDraftOperation]);

  useEffect(() => {
    /** 新对话处理自己的浏览器快捷键，停靠输入仅在本容器获得焦点时接管。 */
    const handleShortcut = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat || !(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== 'b') return;
      if (props.docked && !browserLayoutRef.current?.contains(document.activeElement)) return;
      event.preventDefault();
      if (browserVisible) void closeBrowser();
      else openBrowser();
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [browserVisible, closeBrowser, openBrowser, props.docked]);
  const inputResources = useConversationInputResources({
    attachments: attachments,
    language: props.language === 'zh-CN' ? 'zh-CN' : 'en',
    textareaRef,
    text: content,
    disabled: submitting || !props.owner || goalInputOpen,
    onTextChange: setContent,
    onAddAttachments: (selected) => {
      recoverDraftOperation('input_resource');
      setAttachments((current) => mergeConversationAttachments(current, selected));
    },
    onError: (error) => recordSystemMessage(systemScope, error, 'input_resource', '输入附件处理失败。'),
  });

  /** 新会话初始化失败进入草稿消息流，输入框不承载错误。 */
  useEffect(() => {
    if (props.loadState === 'error' && props.loadError) setLocalError(props.loadError);
  }, [props.loadState, props.loadError, setLocalError]);

  useEffect(() => {
    if (props.autoFocus) textareaRef.current?.focus();
  }, [props.autoFocus]);

  useLayoutEffect(() => {
    /** 项目选择变化后重新读取配置，正文与附件不随之清空。 */
    const projectId = props.owner?.projectId;
    if (!projectId || runtimeProjectId === projectId) return;
    /** 临时项目也使用独立记录，不回退到其他项目的权限。 */
    const remembered = readProjectModelPreferences(browserConversationStorage(), projectId);
    setSelectedModelId(remembered?.model ?? '');
    setSelectedEffort(remembered?.effort ?? '');
    setPermissionMode(remembered?.permissionMode ?? 'auto');
    setCollaborationMode(remembered?.workMode ?? 'default');
    setServiceTierSelection(remembered?.serviceTier ?? { type: 'standard' });
    setContextCapacityTokens(remembered?.contextCapacityTokens ?? null);
    setRuntimeProjectId(projectId);
  }, [props.owner?.projectId, runtimeProjectId]);

  useEffect(() => {
    const projectId = props.owner?.projectId;
    if (projectId && props.capabilities?.projectId === projectId) {
      setCapabilities(props.capabilities);
      recoverDraftOperation('model_capabilities');
      setCapabilitiesLoading(false);
    }
  }, [props.capabilities, props.owner?.projectId, recoverDraftOperation]);

  useEffect(() => {
    /** 只清理临时状态并读取目录，首条消息仍由用户提交。 */
    const refreshAfterReconnect = (): void => {
      setOfflineSubmission(null);
      setNetworkRevision((current) => current + 1);
    };
    window.addEventListener('online', refreshAfterReconnect);
    return () => window.removeEventListener('online', refreshAfterReconnect);
  }, []);

  useEffect(() => {
    const projectId = props.owner?.projectId;
    if (!projectId) return;
    /** 后台刷新保留同项目目录，切换项目时不沿用其他项目的能力。 */
    setCapabilities((current) => (current?.projectId === projectId ? current : null));
    setCapabilitiesLoading(true);
    let active = true;
    void props
      .onLoadCapabilities?.(projectId, false)
      .then((snapshot) => {
        if (active && snapshot) {
          setCapabilities(snapshot);
          recoverDraftOperation('model_capabilities');
        }
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (userFacingNetworkIssue(error, window.navigator.onLine === false)) {
          reportApplicationError(error, { language: props.language === 'zh-CN' ? 'zh-CN' : 'en', background: true });
          return;
        }
        recordSystemMessage(systemScope, error, 'model_capabilities', '模型选项读取失败。');
      })
      .finally(() => {
        if (active) setCapabilitiesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [props.onLoadCapabilities, props.owner?.projectId, capabilitiesRevision, networkRevision, systemScope, recoverDraftOperation]);

  /** 模型目录只应用于其所属项目，不用旧项目目录覆盖新选择。 */
  const activeCapabilities = capabilities?.projectId === props.owner?.projectId ? capabilities : null;
  /** 已有目录足以选择和提交；后台刷新不再阻塞输入框，服务端仍校验实际授权。 */
  const modelCapabilitiesPending = capabilitiesLoading && !activeCapabilities;
  const modelPresentation = useMemo(
    () => presentModelOptions(activeCapabilities?.models ?? [], selectedModelId || activeCapabilities?.preferredModel || '', props.language, { preserveMissingSelection: Boolean(selectedModelId) }),
    [activeCapabilities, props.language, selectedModelId],
  );
  const selectedModel = modelPresentation.selectedModel;
  const selectedModelLabel = modelPresentation.triggerLabel;
  /** 空目录和未登录的订阅目录都需要先连接模型。 */
  const needsModelSetup = Boolean(activeCapabilities && !hasAvailableConversationModel(activeCapabilities));
  const goalAvailable = Boolean(selectedModel?.features?.goals.state === 'available' || (!selectedModel?.features && activeCapabilities?.goals?.supported && activeCapabilities?.goals?.enabled));
  const computerFeature = selectedModel?.features?.computer;
  const computerAvailable = computerFeature?.state !== 'unsupported';
  const computerUnavailableReason = computerFeature?.state === 'unsupported' ? computerFeature.reason : undefined;
  const goalInputActive = goalInputOpen && goalAvailable;
  /** 目标已进入首发消息时，输入区按空内容计数，原目标仍可在失败后恢复。 */
  const goalCount = goalInputActive ? [...composerState.draft.trim()].length : 0;
  const goalDraftValid = goalCount > 0 && goalCount <= 4_000;

  useEffect(() => {
    // 能力尚未返回时保留目标草稿，避免导航恢复被误判为不支持目标。
    if (!capabilitiesLoading && activeCapabilities && !goalAvailable) setGoalInputOpen(false);
  }, [activeCapabilities, capabilitiesLoading, goalAvailable]);

  useEffect(() => {
    if (!selectedModel || runtimeProjectId !== props.owner?.projectId) return;
    if (selectedModelId !== selectedModel.id) setSelectedModelId(selectedModel.id);
    if (!selectedModel.supportedReasoningEfforts.includes(selectedEffort)) setSelectedEffort(selectedModel.defaultReasoningEffort ?? selectedModel.supportedReasoningEfforts[0] ?? '');
    /** 不支持的速度保留原选择，并沿用速度控件的提示。 */
    setServiceTierSelection((current) => {
      const normalized = normalizeServiceTierSelection(current, selectedModel).selection;
      return serviceTierSelectionValue(normalized) === serviceTierSelectionValue(current) ? current : normalized;
    });
    if (!contextCapacitySelectionAllowed(contextCapacityTokens, selectedModel.contextCapacity)) {
      setContextCapacityTokens(null);
      setLocalError(props.language === 'zh-CN' ? '已记住的上下文容量不受当前模型支持，已改用默认容量。' : 'The remembered context capacity is unsupported by this model; the default capacity will be used.');
    }
  }, [contextCapacityTokens, props.language, props.owner?.projectId, runtimeProjectId, selectedEffort, selectedModel, selectedModelId, setLocalError]);

  /** 切换模型时恢复该项目中此模型的执行选项。 */
  function changeNewConversationModel(value: string, models: ReadonlyArray<CodexConversationCapabilities['models'][number]> = modelPresentation.models): void {
    /** 目录提供模型完整身份及其可用能力。 */
    const nextModel = resolveModelCapability(models, value);
    /** 同名模型按供应商身份分别记忆。 */
    const modelId = nextModel?.id ?? value;
    /** 切换项目后只读取新项目的记录。 */
    const projectId = props.owner?.projectId;
    /** 会话和任务推送使用同一本机存储。 */
    const storage = browserConversationStorage();
    /** 原推送记录可能只包含旧模型名。 */
    const last = projectId ? readProjectModelPreferences(storage, projectId) : null;
    /** 旧模型名必须在当前能力目录中唯一匹配。 */
    const remembered = projectId ? (readProjectModelPreferences(storage, projectId, modelId) ?? (resolveModelCapability(models, last?.model)?.id === modelId ? last : null)) : null;
    setSelectedModelId(modelId);
    setSelectedEffort(remembered && nextModel?.supportedReasoningEfforts.includes(remembered.effort) ? remembered.effort : (nextModel?.defaultReasoningEffort ?? nextModel?.supportedReasoningEfforts[0] ?? ''));
    setServiceTierSelection(normalizeServiceTierSelection(remembered?.serviceTier ?? { type: 'standard' }, nextModel).selection);
    setContextCapacityTokens(remembered?.contextCapacityTokens ?? null);
    setPermissionMode(remembered?.permissionMode ?? 'auto');
    setCollaborationMode(remembered?.workMode ?? 'default');
  }

  /** 目标编辑器修改同一份草稿，并同步调整引用位置。 */
  function changeGoalDraft(value: string): void {
    tokenDraft.current = reconcileTokens(content, value, tokenDraft.current);
    setContent(value);
  }

  /** 模式切换后将焦点交给当前输入框。 */
  function changeGoalInput(open: boolean): void {
    setGoalInputOpen(open);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  /** 通过模型配置窗口刷新当前项目的可用模型，再把焦点还给输入框。 */
  function configureDraftModel(): void {
    if (!props.owner || !needsModelSetup) return;
    setLocalError(null);
    modelSetupRequestRef.current?.abort();
    /** 接入回调仅作用于打开时的项目和草稿。 */
    const request = new AbortController();
    modelSetupRequestRef.current = request;
    const conversationContext: ConversationModelSetupContext = {
      projectId: props.owner.projectId,
      signal: request.signal,
      loadModels: async () => {
        const refreshed = await props.onLoadCapabilities?.(conversationContext.projectId, true);
        if (!refreshed) throw new Error('ZEUS_MODEL_UNAVAILABLE');
        return refreshed.models;
      },
      onComplete: async (reference) => {
        const refreshed = await props.onLoadCapabilities?.(conversationContext.projectId, true);
        if (request.signal.aborted) return;
        const model = reference ? resolveModelCapability(refreshed?.models, reference) : refreshed?.models.find((candidate) => candidate.sourceId === 'codex' && candidate.available !== false);
        if (!refreshed || !hasAvailableConversationModel(refreshed) || !model || model.available === false) throw new Error('ZEUS_MODEL_UNAVAILABLE');
        setCapabilities(refreshed);
        recoverDraftOperation('model_capabilities');
        if (resolveModelCapability(refreshed.models, selectedModelId)?.id === model.id) setSelectedModelId(model.id);
        else changeNewConversationModel(model.id, refreshed.models);
        requestAnimationFrame(() => textareaRef.current?.focus());
      },
    };
    window.dispatchEvent(new CustomEvent(modelSetupRequestedEvent, { detail: { conversationContext } }));
  }

  /** 创建会话时，目标模式以同一段草稿作为首条消息和目标。 */
  async function submit(goalDraft = goalInputActive ? content : undefined): Promise<void> {
    // 键盘提交也需等待导入完成，避免附件落回已发送的草稿。
    if (inputResources.processing) return;
    /** 目标输入期间，引用来自当前正文及其标签位置。 */
    const structured = goalDraft === undefined ? structuredSelectionRef.current : selectionFromTokens(goalDraft, tokenDraft.current);
    const submittedContent = goalDraft ?? structured.promptText;
    const submittedDisplayText =
      (goalDraft ?? structured.displayText) || (browserDraft.submission ? (props.language === 'zh-CN' ? `${browserDraft.submission.comments.length} 条网页批注` : `${browserDraft.submission.comments.length} browser comments`) : '');
    const submittedGoal = goalDraft?.trim();
    if (
      !props.owner ||
      submitting ||
      executionContextBusy ||
      modelCapabilitiesPending ||
      runtimeProjectId !== props.owner.projectId ||
      needsModelSetup ||
      !selectedModel ||
      !contextCapacitySelectionAllowed(contextCapacityTokens, selectedModel.contextCapacity) ||
      (!submittedContent.trim() && attachments.length === 0 && !browserDraft.submission) ||
      (goalDraft !== undefined && (!submittedGoal || [...submittedGoal].length > 4_000))
    )
      return;
    /** 用户本次发送的时间也用于首条消息的本地投影。 */
    const startedAt = new Date().toISOString();
    /** 重试沿用该草稿第一次发送的时间。 */
    const submission = firstSubmission?.scope === systemScope ? firstSubmission : { scope: systemScope, at: startedAt };
    setFirstSubmission(submission);
    /** Codex 和 Copilot 依赖远端服务；自定义模型仍可通过本机端点运行。 */
    if (window.navigator.onLine === false && (selectedModel?.sourceId === 'codex' || selectedModel?.sourceId === 'copilot' || selectedModel?.sourceId === 'antigravity' || selectedModel?.sourceId === 'grok')) {
      setOfflineSubmission('blocked');
      return;
    }
    setOfflineSubmission(null);
    if (props.owner.kind === 'project' && props.owner.projectId !== temporaryWorkspaceId && workspaceMode === 'worktree' && !isConversationWorktreeOptions(worktree)) {
      setLocalError(props.language === 'zh-CN' ? '请选择来源分支并填写工作树分支名。' : 'Choose a source branch and enter a worktree branch name.');
      return;
    }
    suggestion.dismiss();
    /** 新会话只提交输入框中显式选择的 Skill 和插件。 */
    const { skillReferences, pluginReferences } = structured;
    /** 提交后保留发送前的草稿，只用于原请求的失败恢复。 */
    let submittedDraft: NewConversationDraft | undefined;
    /** 已受理的提交无需再恢复为草稿。 */
    let restoreAfterSend = true;
    /** 重试前的未知结果不能由新的本地校验错误覆盖。 */
    const hadSubmittedDraft = submittedToCore.current;
    function commitSubmittedDraft(): void {
      if (!props.owner) return;
      if (props.drafts) clearWindowConversationDraft(draftKey, props.owner.projectId);
      props.drafts?.active.delete(draftKey);
      submittedToCore.current = true;
    }
    setSubmitting(true);
    setLocalError(null);
    try {
      /** 网页截图与用户附件共用既有去重和发送通道。 */
      const submittedAttachments = mergeConversationAttachments(attachments, browserDraft.submission?.attachments ?? []);
      /** 此身份只用于创建页显示，不参与服务端提交或回执匹配。 */
      const previewMessageId = `draft-preview-${crypto.randomUUID()}`;
      /** 先显示用户内容；创建任务、工作树和模型仍使用原有持久化请求。 */
      const initialState = createInitialSessionState();
      setStartingTranscript(
        sessionReducer(initialState, {
          type: 'send_started',
          clientUserMessageId: previewMessageId,
          durableClientUserMessageId: previewMessageId,
          draft: submittedDisplayText,
          ...(browserDraft.submission && !submittedContent.trim() ? { composerDraft: '' } : {}),
          attachments,
          submittedAttachments,
          browserSubmission: browserDraft.submission,
          contextDraft: initialState.contextDraft,
          browserComments: browserDraft.submission?.comments ?? [],
          delivery: 'queue',
          previousConversationState: initialState.conversationState,
          startedAt,
        }),
      );
      submittedDraft = props.drafts?.active.get(draftKey);
      if (submittedDraft) submittedDraft = { ...submittedDraft, firstSubmission: submission };
      // 直接提交 /goal 时，保存去掉命令后的目标草稿以供失败恢复。
      if (submittedDraft && goalDraft !== undefined && !goalInputActive) submittedDraft = { ...submittedDraft, content: goalDraft, goalInputOpen: true };
      const submittedBrowserDraft = { ...browserDraft, readOpenPanelFullWidth: () => (browserClosePendingRef.current ? undefined : openPanelFullWidthRef.current) };
      let accepted: void | boolean | NativeConversationStartPreparation | NativeConversationStartFailure;
      if (props.owner.kind === 'project') {
        if (!props.onStartProject) throw new Error('Project conversation start is unavailable.');
        commitSubmittedDraft();
        accepted = await props.onStartProject({
          owner: props.owner,
          createTask,
          workspaceMode: props.owner.projectId === temporaryWorkspaceId ? 'direct' : workspaceMode,
          ...(props.owner.projectId !== temporaryWorkspaceId && workspaceMode === 'worktree' && worktree ? { worktree } : {}),
          content: submittedContent,
          attachments: submittedAttachments,
          browserDraft: submittedBrowserDraft,
          permissionMode,
          collaborationMode,
          serviceTierSelection,
          contextCapacityTokens,
          model: selectedModel?.id,
          effort: selectedEffort || undefined,
          ...(submittedGoal ? { goalObjective: submittedGoal } : {}),
          ...(pluginReferences.length ? { pluginReferences } : {}),
          ...(skillReferences.length ? { skillReferences } : {}),
          ...(structured.computerUseRequested ? { computerUseRequested: true } : {}),
          displayText: submittedDisplayText,
        });
      } else {
        if (!props.task || !props.onStartTask) throw new Error('Task conversation start is unavailable.');
        commitSubmittedDraft();
        accepted = await props.onStartTask({
          mode: 'create',
          task: props.task,
          ...(props.inheritConversationId ? { inheritConversationId: props.inheritConversationId } : {}),
          content: submittedContent,
          attachments: submittedAttachments,
          browserDraft: submittedBrowserDraft,
          permissionMode,
          collaborationMode,
          serviceTierSelection,
          contextCapacityTokens,
          model: selectedModel?.id,
          effort: selectedEffort || undefined,
          ...(submittedGoal ? { goalObjective: submittedGoal } : {}),
          ...(pluginReferences.length ? { pluginReferences } : {}),
          ...(skillReferences.length ? { skillReferences } : {}),
          ...(structured.computerUseRequested ? { computerUseRequested: true } : {}),
          displayText: submittedDisplayText,
        });
      }
      if (accepted === false) return;
      if (accepted && typeof accepted === 'object' && accepted.state === 'failed') {
        if (accepted.beforeDispatch) submittedToCore.current = hadSubmittedDraft;
        showSubmissionFailure(accepted);
        return;
      }
      restoreAfterSend = Boolean(accepted && typeof accepted === 'object' && accepted.state === 'preparing');
      if (selectedModel && !restoreAfterSend) {
        try {
          /** 工作区方式仅由推送维护，普通会话不覆盖该选择。 */
          const storage = browserConversationStorage();
          /** 同模型的推送工作区与对话配置使用同一条记录。 */
          const remembered = readProjectModelPreferences(storage, props.owner.projectId, selectedModel.id);
          writeProjectModelPreferences(storage, props.owner.projectId, {
            model: selectedModel.id,
            effort: selectedEffort,
            serviceTier: serviceTierSelection,
            contextCapacityTokens,
            workMode: collaborationMode,
            permissionMode,
            skillId: singleConversationSkill({ skillReferences, pluginReferences }) ?? remembered?.skillId ?? '',
            ...(remembered?.workspaceMode ? { workspaceMode: remembered.workspaceMode } : {}),
          });
        } catch (error) {
          recordSystemMessage(systemScope, error, 'conversation_start', '会话已创建，但配置记忆保存失败。');
        }
      }
      if (!restoreAfterSend && composerMounted.current) {
        submittedToCore.current = false;
        setContent('');
        setAttachments([]);
        /** 原浏览器已迁移到受理会话，后续空草稿使用独立归属。 */
        setBrowserDraft({ conversationId: `browser-draft-${crypto.randomUUID()}`, submission: null });
        setFirstSubmission(undefined);
        setGoalInputOpen(false);
        setWorktreeDrafts({});
        setWorktreeSourceOverrides({});
        tokenDraft.current = [];
      }
      await props.onAccepted?.();
    } catch (error) {
      const cause = userFacingErrorCause(error);
      showSubmissionFailure(
        {
          state: 'failed',
          message: formatVisibleApplicationError(error, props.language === 'zh-CN' ? 'zh-CN' : 'en'),
          code: cause.code,
          cause,
          traceId: faultReportContext(error).traceId,
          commandDelivery: readCommandDeliveryDiagnostic(error),
        },
        error,
      );
    } finally {
      if (submittedDraft) submittedDraft = { ...submittedDraft, submitted: submittedToCore.current };
      if (restoreAfterSend && submittedDraft) props.drafts?.failed.set(submittedDraft, failureKey);
      if (composerMounted.current) {
        if (restoreAfterSend) setRestoredSubmission(submittedDraft);
        setSubmitting(false);
        setStartingTranscript(null);
        requestAnimationFrame(() => textareaRef.current?.focus());
      }
    }
  }

  /** 新草稿支持停顿补全与主动润色，按项目和任务隔离请求结果。 */
  const suggestion = useInputSuggestion({
    scopeKey: `new:${props.owner?.kind === 'task' ? props.owner.taskId : (props.owner?.projectId ?? '')}`,
    conversationModelRef: conversationSuggestionModelRef(selectedModel) ?? undefined,
    projectId: props.owner?.projectId,
    draft: content,
    eligible: Boolean(props.owner) && !submitting && !goalInputActive && !isComposing && !inputResources.processing,
    settings: props.inputSuggestionSettings,
    generate: props.onGenerateInputSuggestion,
  });

  /** 首发创建中或已有本草稿错误记录时展示正文流，输入区随之退出居中落底。 */
  const showDraftTranscript = Boolean(startingTranscript || (firstSubmittedAt && draftSystemMessages.some((message) => message.occurredAt >= firstSubmittedAt)));
  /** 仅独立新对话空白画布居中展示标语与顶托，任务内嵌与已发送态保持原排布。 */
  const showCenteredHero = !props.docked && props.owner?.kind !== 'task' && !showDraftTranscript;

  const composer = (
    <section
      className="session-composer-shell session-new-conversation-composer"
      aria-label={copy.newInput}
      data-input-suggestion={suggestion.text || suggestion.completion || suggestion.completionPending || suggestion.polishedText || suggestion.pending || suggestion.reason ? 'true' : undefined}
      aria-busy={submitting || executionContextBusy || modelCapabilitiesPending || inputResources.processing || undefined}
      data-goal-input={goalInputActive ? 'true' : 'false'}
      data-resource-dragging={inputResources.dragging ? 'true' : 'false'}
      onDragEnter={inputResources.handleDragEnter}
      onDragOver={inputResources.handleDragOver}
      onDragLeave={inputResources.handleDragLeave}
      onDrop={inputResources.handleDrop}
    >
      {offlineSubmission ? (
        <InlineNotice variant="strip" tone="warning" role="status" className="session-composer-unavailable">
          {offlineSubmission === 'unconfirmed' ? (props.language === 'zh-CN' ? '暂未确认发送结果，联网后可重试。' : 'Delivery is unconfirmed. Retry when you’re back online.') : offlineNetworkNotice(props.language)}
        </InlineNotice>
      ) : null}
      {composerState.browserSubmission ? (
        <BrowserSubmissionAttachment submission={composerState.browserSubmission} language={props.language} disabled={submitting} onRemove={() => setBrowserDraft((current) => ({ ...current, submission: null }))} />
      ) : null}
      {props.owner?.kind === 'project' && props.projects?.length ? (
        <NewConversationExecutionContext
          language={props.language}
          taskBranchPrefix={props.taskBranchPrefix ?? 'zeus'}
          projectId={props.owner.projectId}
          projects={props.projects}
          createTask={createTask}
          onCreateTaskChange={(enabled) => changeCreationPreferences({ createTask: enabled })}
          workspaceMode={workspaceMode}
          worktree={worktree}
          pinnedSourceRepositoryIds={pinnedWorktreeSources}
          onWorktreeChange={updateWorktree}
          onWorkspaceModeChange={(mode) => changeCreationPreferences({ workspaceMode: mode })}
          disabled={submitting}
          onSelectProject={props.onSelectProject}
          projectGitClient={props.projectGitClient}
          onExecuteProjectGit={props.onExecuteProjectGit}
          onBusyChange={setExecutionContextBusy}
        />
      ) : null}
      <div className="session-composer-input-frame" data-goal-input={goalInputActive ? 'true' : 'false'}>
        <ConversationComposerAttachments
          attachments={composerState.attachments}
          pendingResources={inputResources.pendingResources}
          language={props.language}
          disabled={submitting || inputResources.processing}
          onRemove={(attachment) => setAttachments((current) => current.filter((candidate) => candidate !== attachment))}
        />
        {goalInputActive ? (
          <div className="session-goal-compose-context">
            <Target aria-hidden="true" weight="regular" />
            <strong>{copy.createGoal}</strong>
            <span className={goalCount > 4_000 ? 'session-goal-compose-count is-invalid' : 'session-goal-compose-count'}>{goalCount} / 4000</span>
            <Button unstyled type="button" aria-label={copy.exitGoal} onClick={() => changeGoalInput(false)} disabled={submitting}>
              <X aria-hidden="true" weight="bold" />
            </Button>
          </div>
        ) : null}
        {goalInputActive ? (
          <textarea
            ref={(element) => {
              textareaRef.current = element;
            }}
            aria-label={copy.goalInput}
            aria-keyshortcuts="Enter Shift+Enter Escape"
            autoFocus={props.autoFocus}
            placeholder={copy.goalPlaceholder}
            value={composerState.draft}
            disabled={submitting || !props.owner}
            onChange={(event) => changeGoalDraft(event.currentTarget.value)}
            onCompositionStart={() => setIsComposing(true)}
            onCompositionEnd={() => setIsComposing(false)}
            onKeyDown={(event) => {
              const intent = resolveComposerKeyIntent({ key: event.key, shiftKey: event.shiftKey, isComposing: isComposing || event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode, repeat: event.repeat });
              if (intent === 'escape') {
                event.preventDefault();
                event.stopPropagation();
                changeGoalInput(false);
              } else if (intent === 'submit') {
                event.preventDefault();
                if (goalDraftValid) return submit();
              }
            }}
          />
        ) : (
          <div className="session-composer-editor-with-suggestion" data-enabled={props.onGenerateInputSuggestion ? 'true' : undefined}>
            {props.onGenerateInputSuggestion ? (
              <InputSuggestionButton
                suggestion={suggestion}
                onOpenSettings={props.onOpenSuggestionSettings}
                onChooseModel={modelPresentation.options.length && !submitting && props.owner ? () => modelTriggerRef.current?.click() : undefined}
                draft={composerState.draft}
                inputRef={textareaRef}
                language={props.language}
                configured={Boolean(props.inputSuggestionSettings?.followConversationModel || props.inputSuggestionSettings?.modelRef)}
              />
            ) : null}
            {/* 发送中的空编辑器独立挂载，避免清掉失败恢复所需的结构化引用。 */}
            <StructuredComposerInput
              key={startingTranscript ? 'sending' : 'draft'}
              tokenDraft={startingTranscript ? undefined : tokenDraft}
              value={composerState.draft}
              onValueChange={(value) => {
                if (value !== content) suggestion.beginEditing();
                setContent(value);
              }}
              onSelectionChange={(selection) => {
                structuredSelectionRef.current = selection;
                if (!startingTranscript && selection.composerTokens) tokenDraft.current = selection.composerTokens;
                const nextCommand = selection.composerTokens?.find((token) => token.kind === 'native-command')?.stableId ?? null;
                setActiveNativeCommand((current) => (current === nextCommand ? current : nextCommand));
              }}
              textareaRef={textareaRef}
              projectId={props.owner?.projectId}
              language={props.language}
              disabled={submitting || !props.owner}
              autoFocus={props.autoFocus}
              ariaLabel={copy.newInput}
              ariaKeyShortcuts="Tab Enter Shift+Enter Escape"
              placeholder={copy.newPlaceholder}
              suggestion={suggestion.text}
              completion={suggestion.completion}
              onCompletionActiveChange={suggestion.onCompletionActiveChange}
              loadCatalog={props.onLoadSkills}
              goalAvailable={goalAvailable}
              computerAvailable={computerAvailable}
              computerUnavailableReason={computerUnavailableReason}
              nativeCommands={selectedModel?.nativeCommands}
              nativeCommandProviderLabel={selectedModel?.sourceName}
              onPlanMode={() => setCollaborationMode((current) => (current === 'plan' ? 'default' : 'plan'))}
              onGoalMode={() => {
                if (!goalAvailable) return;
                changeGoalInput(true);
              }}
              onOpenComputerSettings={props.onOpenComputerSettings}
              onCompositionStart={() => {
                suggestion.beginEditing();
                setIsComposing(true);
              }}
              onCompositionEnd={() => setIsComposing(false)}
              onPaste={(event) => {
                suggestion.beginEditing();
                inputResources.handlePaste(event);
              }}
              onKeyDown={(event) => {
                if (!isComposing && suggestion.handleKeyDown(event, textareaRef.current)) return;
                inputResources.handlePasteShortcut(event);
                const intent = resolveComposerKeyIntent({
                  key: event.key,
                  shiftKey: event.shiftKey,
                  isComposing: isComposing || event.nativeEvent.isComposing,
                  keyCode: event.nativeEvent.keyCode,
                  repeat: event.repeat,
                });
                if (intent !== 'submit') return;
                event.preventDefault();
                if (/^\/goal(?:\s|$)/u.test(content.trim()) && goalAvailable) {
                  // 只移除命令和前导空白，引用按原正文的后缀位置保留。
                  const objective = content.trimStart().slice('/goal'.length).trimStart();
                  if (['pause', 'resume', 'clear'].includes(objective.trimEnd())) return;
                  changeGoalDraft(objective);
                  changeGoalInput(true);
                  if (objective) void submit(objective);
                  return;
                }
                return submit();
              }}
            />
          </div>
        )}
        <div className="session-composer-command-row">
          <span className="session-composer-leading-actions">
            {/* 新建会话与共享输入框使用同一可见提示。 */}
            {props.onChooseAttachments ? (
              <>
                <IconTooltip label={copy.attach}>
                  <Button
                    unstyled
                    type="button"
                    className="session-attachment-button"
                    aria-label={copy.attach}
                    disabled={submitting || inputResources.processing || !props.owner}
                    aria-haspopup="menu"
                    onClick={inputResources.chooseAttachments}
                  >
                    <Paperclip aria-hidden="true" weight="regular" />
                  </Button>
                </IconTooltip>
                <span className="session-composer-action-divider" aria-hidden="true" />
              </>
            ) : null}
            <PermissionModeControl
              language={props.language}
              value={permissionMode}
              supportsAutoReview={Boolean(selectedModel) && !['unsupported', 'needs_configuration'].includes(selectedModel?.features?.autoReview.state ?? 'unknown')}
              disabled={submitting || !props.owner}
              onChange={setPermissionMode}
            />
            <CollaborationModeControl
              language={props.language}
              value={collaborationMode}
              nativeCommands={selectedModel?.nativeCommands}
              activeNativeCommand={activeNativeCommand}
              disabled={submitting || !props.owner}
              onChange={setCollaborationMode}
              onSelectNativeCommand={(command) => {
                const applied = applyLeadingNativeCommand(content, tokenDraft.current, command);
                tokenDraft.current = applied.tokens;
                setActiveNativeCommand(command?.name ?? null);
                setContent(applied.value);
                requestAnimationFrame(() => {
                  textareaRef.current?.focus();
                  textareaRef.current?.setSelectionRange(applied.caret, applied.caret);
                });
              }}
            />
            {goalAvailable ? (
              <IconTooltip label={goalInputActive ? copy.exitGoal : copy.createGoal}>
                <Button
                  unstyled
                  type="button"
                  className="session-goal-trigger"
                  aria-label={goalInputActive ? copy.exitGoal : copy.createGoal}
                  aria-pressed={goalInputActive}
                  data-active={goalInputActive ? 'true' : 'false'}
                  disabled={submitting || !props.owner}
                  onClick={() => {
                    changeGoalInput(!goalInputActive);
                  }}
                >
                  <Target aria-hidden="true" weight={goalInputActive ? 'fill' : 'regular'} />
                </Button>
              </IconTooltip>
            ) : null}
          </span>
          <span className="session-composer-trailing-actions">
            {needsModelSetup ? (
              <ConfigureModelButton language={props.language} disabled={submitting || !props.owner} onClick={configureDraftModel} />
            ) : selectedModel || modelPresentation.options.length > 0 ? (
              <span className="session-composer-runtime-settings">
                <ContextUsageIndicator
                  contextCapacityTokens={contextCapacityTokens}
                  selectedModel={selectedModel ? { sourceId: selectedModel.sourceId, model: selectedModel.model, contextWindow: selectedModel.contextWindow } : null}
                  unifiedUsage={null}
                  language={props.language}
                />
                <ServiceTierSelect language={props.language} model={selectedModel} value={serviceTierSelection} disabled={submitting || !props.owner} onChange={setServiceTierSelection} />
                <ComposerDropdown
                  label={props.language === 'zh-CN' ? '模型' : 'Model'}
                  triggerLabel={`${props.language === 'zh-CN' ? '模型' : 'Model'}：${selectedModelLabel}`}
                  displayLabel={selectedModelLabel}
                  // 新建会话与已有会话共用窄输入框的模型图标布局。
                  triggerIcon={<ModelBrainIcon />}
                  className="session-composer-model-dropdown"
                  triggerRef={modelTriggerRef}
                  value={modelPresentation.selectedId}
                  options={modelPresentation.options}
                  pinning={modelPresentation.pinning}
                  disabled={submitting || !props.owner}
                  searchable
                  searchPlaceholder={props.language === 'zh-CN' ? '搜索供应商或模型' : 'Search providers or models'}
                  emptyLabel={props.language === 'zh-CN' ? '没有匹配模型' : 'No matching models'}
                  onChange={changeNewConversationModel}
                />
                {selectedModel?.supportedReasoningEfforts.length ? (
                  <ComposerDropdown
                    label={props.language === 'zh-CN' ? '推理强度' : 'Reasoning effort'}
                    triggerLabel={`${props.language === 'zh-CN' ? '推理强度' : 'Reasoning effort'}：${selectedEffort}`}
                    className="session-composer-effort-dropdown"
                    value={selectedEffort}
                    options={(selectedModel?.supportedReasoningEfforts ?? []).map((effort) => ({ value: effort, label: effort }))}
                    disabled={submitting || !props.owner || !selectedEffort}
                    onChange={setSelectedEffort}
                  />
                ) : null}
              </span>
            ) : null}
            <span className="session-primary-command-slot" data-primary-command-slot="true">
              <Button
                unstyled
                type="button"
                className="session-send-button"
                aria-label={goalInputActive ? copy.createGoal : copy.send}
                onClick={() => submit()}
                disabled={
                  submitting ||
                  executionContextBusy ||
                  modelCapabilitiesPending ||
                  inputResources.processing ||
                  !props.owner ||
                  runtimeProjectId !== props.owner.projectId ||
                  needsModelSetup ||
                  !selectedModel ||
                  Boolean(selectedModel && !contextCapacitySelectionAllowed(contextCapacityTokens, selectedModel.contextCapacity)) ||
                  (goalInputActive ? !goalDraftValid : !content.trim() && attachments.length === 0 && !browserDraft.submission)
                }
                aria-busy={submitting || undefined}
              >
                {submitting ? <span className="session-command-spinner" aria-hidden="true" /> : <ArrowUp aria-hidden="true" weight="bold" />}
              </Button>
            </span>
          </span>
        </div>
      </div>
    </section>
  );

  /** 新对话复用已有会话的浏览器布局，网页和批注不依赖模型能力加载。 */
  const browserWidth = resolveBrowserTargetWidth(browserLayoutWidth, 56, browserExpanded);
  /** 全宽浏览器打开时，左列保留画面过渡并退出焦点导航。 */
  const browserCoversConversation = browserVisible && (browserExpanded || browserLayoutWidth <= 840);
  return (
    <section
      className="session-new-conversation-workspace session-sidecar-layout"
      data-centered={showCenteredHero || undefined}
      data-context-open={browserPresent ? browserVisible : undefined}
      style={{ '--session-context-width': `${browserPresent ? browserWidth : 0}px` } as CSSProperties}
      onPointerDownCapture={(event) => {
        /** 原生网页和输入框沿用已有会话的焦点归属通知。 */
        const active = browserVisible && event.target instanceof Element && Boolean(event.target.closest('.session-context-sidecar, .session-context-toolbar-host'));
        window.zeus?.notifySessionContextActivity?.({ active, kind: active ? 'browser' : 'none', ownerConversationId: browserDraft.conversationId });
      }}
      onFocusCapture={(event) => {
        /** 焦点移入浏览器后，原生关闭标签快捷键只作用于当前网页。 */
        const active = browserVisible && event.target instanceof Element && Boolean(event.target.closest('.session-context-sidecar, .session-context-toolbar-host'));
        window.zeus?.notifySessionContextActivity?.({ active, kind: active ? 'browser' : 'none', ownerConversationId: browserDraft.conversationId });
      }}
    >
      <header className="session-thread-header" data-context-toolbar={browserPresent || undefined}>
        <div className="session-thread-title-copy" inert={browserCoversConversation}>
          <strong>{props.language === 'zh-CN' ? '新对话' : 'New conversation'}</strong>
        </div>
        <div className="session-context-header-tools">
          <div className="session-thread-header-actions">
            <Button
              unstyled
              type="button"
              className={`session-browser-toggle ${browserVisible ? 'selected' : ''}`}
              aria-label={props.language === 'zh-CN' ? '内置浏览器' : 'Built-in browser'}
              aria-pressed={browserVisible}
              aria-keyshortcuts="Meta+Shift+B Control+Shift+B"
              data-icon-tooltip={platformShortcutLabel(props.language === 'zh-CN' ? '内置浏览器（⌘⇧B）' : 'Built-in browser (⌘⇧B)')}
              onClick={() => (browserVisible && !projectTools.open ? closeBrowser() : openBrowser())}
            >
              <GlobeSimple aria-hidden="true" weight="regular" />
            </Button>
          </div>
          <div ref={setBrowserToolbarHost} className="session-context-toolbar-host" inert={!browserVisible} data-context-open={browserPresent ? browserVisible : undefined} />
        </div>
      </header>
      <div ref={browserLayoutRef} className="session-conversation-browser-layout" data-browser-open={browserVisible || undefined} data-browser-expanded={(browserVisible && browserExpanded) || undefined}>
        <div className="session-conversation-pane" data-centered={showCenteredHero || undefined} inert={browserCoversConversation}>
          {showDraftTranscript ? (
            <ConversationTranscript
              state={startingTranscript ?? emptyDraftTranscript}
              draftSystemMessageScope={systemScope}
              draftFirstSubmittedAt={firstSubmittedAt}
              language={props.language}
              transcriptHydrated
              creationStatus={startingTranscript ? { state: 'creating', message: props.language === 'zh-CN' ? '正在创建会话' : 'Creating conversation' } : undefined}
            />
          ) : null}
          <div className="session-new-conversation-draft" data-starting={showDraftTranscript || undefined}>
            {props.docked ? (
              composer
            ) : (
              <section className="session-new-conversation" data-centered={showCenteredHero || undefined}>
                {showCenteredHero ? <h1 className="session-new-conversation-heading">{copy.newGreeting}</h1> : null}
                {composer}
              </section>
            )}
          </div>
        </div>
        {browserPresent ? (
          <aside
            ref={browserMotionRef}
            className="session-browser-sidecar session-context-sidecar"
            data-context-open={browserVisible}
            aria-label={props.language === 'zh-CN' ? '新对话浏览器' : 'New conversation browser'}
            aria-hidden={!browserVisible}
            inert={!browserVisible}
          >
            <div className="session-browser-pane">
              <BrowserWorkspace
                toolbarHost={browserToolbarHost}
                conversationId={browserDraft.conversationId}
                language={props.language}
                disabled={submitting}
                expanded={browserExpanded}
                canSplit={browserLayoutWidth > 840}
                prepareCloseRef={browserPrepareCloseRef}
                onClose={closeBrowser}
                onToggleExpanded={() => setBrowserExpanded((current) => !current)}
                onResetSize={() => setBrowserExpanded(false)}
                onStageComments={(prepared) => {
                  setBrowserDraft((current) => ({ ...current, submission: mergeBrowserSubmissions(current.submission, prepared) }));
                  textareaRef.current?.focus({ preventScroll: true });
                }}
              />
            </div>
          </aside>
        ) : null}
      </div>
    </section>
  );
}

function browserConversationStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

function conversationNextTurnSettingsStorageKey(projectId: string, conversationId: string): string {
  return `zeus.native-next-turn-settings:${projectId}:${conversationId}`;
}

function readConversationNextTurnSettings(storage: Pick<Storage, 'getItem'> | undefined, projectId: string, conversationId: string): ComposerRuntimeSettings | null {
  if (!storage || !projectId || !conversationId) return null;
  try {
    const parsed = JSON.parse(storage.getItem(conversationNextTurnSettingsStorageKey(projectId, conversationId)) ?? 'null') as Partial<ComposerRuntimeSettings> | null;
    if (
      !parsed ||
      typeof parsed.model !== 'string' ||
      !parsed.model.trim() ||
      (parsed.effort !== undefined && (typeof parsed.effort !== 'string' || !parsed.effort.trim())) ||
      (parsed.serviceTier !== undefined && parsed.serviceTier !== null && (typeof parsed.serviceTier !== 'string' || !parsed.serviceTier.trim())) ||
      (parsed.permissionMode !== 'read-only' && parsed.permissionMode !== 'auto' && parsed.permissionMode !== 'auto-review' && parsed.permissionMode !== 'full-access') ||
      (parsed.collaborationMode !== 'default' && parsed.collaborationMode !== 'plan')
    ) {
      return null;
    }
    return {
      ...(parsed.contextCapacityTokens === null || typeof parsed.contextCapacityTokens === 'number' ? { contextCapacityTokens: parsed.contextCapacityTokens } : {}),
      model: parsed.model,
      ...(parsed.effort ? { effort: parsed.effort } : {}),
      ...(Object.prototype.hasOwnProperty.call(parsed, 'serviceTier') ? { serviceTier: parsed.serviceTier } : {}),
      permissionMode: parsed.permissionMode,
      collaborationMode: parsed.collaborationMode,
    };
  } catch {
    return null;
  }
}

function writeConversationNextTurnSettings(storage: Pick<Storage, 'setItem'> | undefined, projectId: string, conversationId: string, settings: ComposerRuntimeSettings): void {
  if (!storage || !projectId || !conversationId) return;
  storage.setItem(conversationNextTurnSettingsStorageKey(projectId, conversationId), JSON.stringify(settings));
}

/** 首帧复用会话已知模型，推理强度和权限由当前会话快照补齐。 */
function composerRuntimeSettingsFromState(
  state: NativeSessionState | null,
  capabilities: CodexConversationCapabilities | null | undefined,
  conversation: Pick<NativeConversationChoice, 'permissionMode' | 'collaborationMode' | 'providerModel' | 'model' | 'contextCapacityTokens'> | null | undefined,
): ComposerRuntimeSettings | null {
  if (!state) return null;
  const source = state.snapshot?.nextTurnSettings;
  const requestedModel = source?.model ?? state.providerSettings?.model ?? conversation?.model?.id ?? conversation?.providerModel;
  if (!requestedModel) return null;
  const capability = resolveModelCapability(capabilities?.models, requestedModel);
  const model = capability?.id ?? requestedModel;
  const requestedEffort = source?.effort ?? state.providerSettings?.effort;
  const effort =
    requestedEffort && (!capability || capability.supportedReasoningEfforts.includes(requestedEffort))
      ? requestedEffort
      : source || state.providerSettings
        ? (capability?.defaultReasoningEffort ?? capability?.supportedReasoningEfforts[0])
        : undefined;
  const hasSourceServiceTier = source ? Object.prototype.hasOwnProperty.call(source, 'serviceTier') : false;
  const requestedServiceTier = hasSourceServiceTier ? source?.serviceTier : undefined;
  const serviceTier = typeof requestedServiceTier === 'string' && capability && !capability.serviceTiers.some((tier) => tier.id === requestedServiceTier) ? null : requestedServiceTier;
  return {
    contextCapacityTokens: state.snapshot?.contextCapacityTokens ?? conversation?.contextCapacityTokens ?? null,
    model,
    ...(effort ? { effort } : {}),
    ...(hasSourceServiceTier ? { serviceTier } : {}),
    // 任务首发创建期还没有服务端快照，先使用本次已确认的会话选择；
    // 快照到达后仍由服务端权限覆盖，缺失事实继续安全回退为只读。
    permissionMode: source?.permissionMode ?? state.snapshot?.permissionMode ?? conversation?.permissionMode ?? 'read-only',
    collaborationMode: source?.collaborationMode ?? state.snapshot?.collaborationMode ?? conversation?.collaborationMode ?? 'default',
  };
}

function mergeConversationAttachments(current: NativeConversationAttachment[], added: NativeConversationAttachment[]): NativeConversationAttachment[] {
  const byIdentity = new Map(current.map((attachment) => [conversationAttachmentIdentity(attachment), attachment]));
  added.forEach((attachment) => byIdentity.set(conversationAttachmentIdentity(attachment), attachment));
  return [...byIdentity.values()];
}

/** 将会话快照投影为共用详情，并携带所属项目的摘要名称。 */
/** 已有实时指标与按需信息共用标题旁的浮层。 */
function SessionRuntimeDetails(props: {
  state: NativeSessionState;
  conversation: NativeConversationChoice | null;
  language: SessionUiLanguage;
  capabilities?: CodexConversationCapabilities | null;
  onLoadInformation?: (signal: AbortSignal) => Promise<import('@zeus/shared').ConversationInformation>;
}) {
  const model = props.state.providerSettings?.model?.trim() || props.state.snapshot?.model?.id?.trim() || props.conversation?.model?.id?.trim() || null;
  const effort = props.state.providerSettings?.effort?.trim() || props.state.snapshot?.nextTurnSettings?.effort?.trim() || null;
  const rawServiceTier = props.state.providerSettings?.serviceTier ?? props.state.snapshot?.nextTurnSettings?.serviceTier;
  const hasServiceTier = Boolean(
    (props.state.providerSettings && Object.prototype.hasOwnProperty.call(props.state.providerSettings, 'serviceTier')) ||
    (props.state.snapshot?.nextTurnSettings && Object.prototype.hasOwnProperty.call(props.state.snapshot.nextTurnSettings, 'serviceTier')) ||
    (!props.state.providerSettings && props.state.snapshot?.model?.id),
  );
  const serviceTier = !rawServiceTier || rawServiceTier === 'default' ? null : (props.capabilities?.models.flatMap((candidate) => candidate.serviceTiers).find((tier) => tier.id === rawServiceTier)?.name ?? rawServiceTier);
  const usage = props.state.tokenUsage;
  const metrics = props.state.sessionMetrics ?? props.state.snapshot?.sessionMetrics ?? null;
  const unifiedUsage = metrics?.usage ?? props.state.unifiedUsage;
  const conversationUsage = unifiedUsage?.conversationTotal ?? null;
  const latestRequest = unifiedUsage?.latestModelRequest ?? null;
  /** 会话累计涵盖所有已记账的运行分段；只在尚无会话统计时使用实时回执。 */
  const sessionTotal = metrics && conversationUsage && (conversationUsage.totalTokens !== null || conversationUsage.inputTokens !== null || conversationUsage.outputTokens !== null) ? conversationUsage : null;
  const usageCount = (field: 'totalTokens' | 'inputTokens' | 'outputTokens' | 'reasoningOutputTokens' | 'cachedInputTokens') =>
    sessionTotal ? sessionTotal[field] : usage?.reportedTokenFields ? (usage.reportedTokenFields.includes(field) ? usage.total[field] : null) : (conversationUsage?.[field] ?? usage?.total[field] ?? null);
  const totalTokens = usageCount('totalTokens');
  const inputTokens = usageCount('inputTokens');
  const outputTokens = usageCount('outputTokens');
  const reasoningTokens = usageCount('reasoningOutputTokens');
  const cacheHitRate = sessionTotal
    ? nullableCacheHitRate(sessionTotal.inputTokens, sessionTotal.cachedInputTokens)
    : usage?.reportedTokenFields
      ? hasReportedCacheUsage(usage.total, usage.reportedTokenFields)
        ? usage.cacheHitRate
        : null
      : (nullableCacheHitRate(conversationUsage?.inputTokens ?? null, conversationUsage?.cachedInputTokens ?? null) ?? usage?.cacheHitRate ?? null);
  const cost = metrics?.cost ?? {
    costs: usage?.costs,
    apiEquivalentUsd: usage?.apiEquivalentUsd ?? null,
    priceCoverage: usage?.priceCoverage ?? null,
    pricingCatalogDate: usage?.pricingCatalogDate ?? null,
    pricingSourceUrls: usage?.pricingSourceUrls ?? [],
    historyComplete: usage?.historyComplete ?? false,
    complete: Boolean(usage?.costs?.length || usage?.apiEquivalentUsd != null) && usage?.priceCoverage === 1 && usage?.historyComplete === true,
  };
  /** 环境展示沿用会话根目录，不能被最近命令的临时子目录覆盖。 */
  const executionContext = props.state.snapshot?.executionContext;
  const nativeSession = props.state.snapshot?.nativeSession ?? props.conversation?.nativeSession;
  const performance = metrics?.performance ?? null;
  const activity = metrics?.activity ?? null;
  const changes = metrics?.changeSummary ?? null;
  const runtime: NativeRuntimeDetailsSnapshot = {
    model: runtimeFact(model, props.language === 'zh-CN' ? '尚未读取到会话使用的模型。' : 'The conversation model has not been loaded.'),
    effort: runtimeFact(effort, props.language === 'zh-CN' ? '尚未读取到推理强度。' : 'Reasoning effort has not been loaded.'),
    serviceTier: hasServiceTier ? { state: 'available', value: serviceTier } : { state: 'unavailable', reason: props.language === 'zh-CN' ? '尚未读取到服务速率。' : 'The service tier has not been loaded.' },
    usage: {
      serviceTier:
        usage && Object.prototype.hasOwnProperty.call(usage, 'serviceTier')
          ? { state: 'available', value: !usage.serviceTier || usage.serviceTier === 'default' ? null : usage.serviceTier }
          : { state: 'unavailable', reason: props.language === 'zh-CN' ? '服务尚未提供实际计费档位。' : 'The service has not reported the actual billing tier.' },
      totalTokens: runtimeFact(totalTokens, props.language === 'zh-CN' ? '暂无累计用量。' : 'Total usage is unavailable.'),
      inputTokens: runtimeFact(inputTokens, props.language === 'zh-CN' ? '暂无累计输入用量。' : 'Total input usage is unavailable.'),
      outputTokens: runtimeFact(outputTokens, props.language === 'zh-CN' ? '暂无累计输出用量。' : 'Total output usage is unavailable.'),
      reasoningOutputTokens: runtimeFact(reasoningTokens, props.language === 'zh-CN' ? '暂无累计推理用量。' : 'Total reasoning usage is unavailable.'),
      contextTokens: runtimeFact(
        unifiedUsage?.currentContext?.usedTokens ?? (usage?.contextUsedTokens !== undefined ? usage.contextUsedTokens : (latestRequest?.totalTokens ?? usage?.last.totalTokens ?? null)),
        props.language === 'zh-CN' ? '暂无最近请求的上下文用量。' : 'Context usage for the latest request is unavailable.',
      ),
      contextWindow: runtimeFact(
        unifiedUsage?.currentContext?.contextWindow ?? (usage?.contextUsedTokens !== undefined ? usage.modelContextWindow : (latestRequest?.contextWindow ?? usage?.modelContextWindow ?? null)),
        props.language === 'zh-CN' ? '尚未读取到模型可处理的最大长度。' : 'The model’s maximum context length is unavailable.',
      ),
      cacheHitRate: runtimeFact(cacheHitRate, props.language === 'zh-CN' ? '暂无缓存使用比例。' : 'The cache usage ratio is unavailable.'),
      costs: cost.costs,
      apiEquivalentUsd: runtimeFact(cost.apiEquivalentUsd, props.language === 'zh-CN' ? '当前模型没有可用于计算费用的价格。' : 'No price is available to calculate this model’s cost.'),
      priceCoverage: runtimeFact(cost.priceCoverage, props.language === 'zh-CN' ? '尚未确定有多少用量可计算费用。' : 'The amount of usage covered by pricing is unknown.'),
      pricingCatalogDate: runtimeFact(cost.pricingCatalogDate, props.language === 'zh-CN' ? '暂无价格更新时间。' : 'The pricing update date is unavailable.'),
      pricingSourceUrls: cost.pricingSourceUrls.length > 0 ? { state: 'available', value: cost.pricingSourceUrls } : { state: 'unavailable', reason: props.language === 'zh-CN' ? '暂无价格来源。' : 'The pricing source is unavailable.' },
      historyComplete: { state: 'available', value: cost.historyComplete },
    },
    performance: {
      latestOutputTokensPerSecond: runtimeFact(performance?.latestOutputTokensPerSecond ?? null, props.language === 'zh-CN' ? '本会话没有完整的输出计时记录。' : 'Complete output timing is unavailable for this session.'),
      latestFirstVisibleResponseMs: runtimeFact(performance?.latestFirstVisibleResponseMs ?? null, props.language === 'zh-CN' ? '最近请求没有首段回复的计时记录。' : 'Time to first visible response is unavailable.'),
      cumulativeProcessedDurationMs: runtimeFact(performance?.cumulativeProcessedDurationMs ?? null, props.language === 'zh-CN' ? '暂无累计处理时间。' : 'Total processing time is unavailable.'),
    },
    activity: {
      turnCount: runtimeFact(activity?.turnCount ?? null, props.language === 'zh-CN' ? '暂无对话轮数统计。' : 'The turn count is unavailable.'),
      modelRequestCount: runtimeFact(activity?.modelRequestCount ?? null, props.language === 'zh-CN' ? '暂无模型请求次数。' : 'The model request count is unavailable.'),
      toolOrCommandCount: runtimeFact(activity?.toolOrCommandCount ?? null, props.language === 'zh-CN' ? '暂无工具和命令使用次数。' : 'Tool and command counts are unavailable.'),
      retryCount: runtimeFact(activity?.retryCount ?? null, props.language === 'zh-CN' ? '暂无重试次数。' : 'The retry count is unavailable.'),
      failedTurnCount: runtimeFact(activity?.failedTurnCount ?? null, props.language === 'zh-CN' ? '暂无失败次数。' : 'The failure count is unavailable.'),
    },
    changeSummary:
      changes?.available && changes.fileCount !== null && changes.addedLines !== null && changes.deletedLines !== null
        ? { state: 'available', value: { fileCount: changes.fileCount, addedLines: changes.addedLines, deletedLines: changes.deletedLines, complete: changes.complete } }
        : { state: 'unavailable', reason: props.language === 'zh-CN' ? '暂无代码改动统计。' : 'Code change statistics are unavailable.' },
    environment: {
      cwd: runtimeFact(executionContext?.cwd ?? null, props.language === 'zh-CN' ? '暂无会话工作目录。' : 'The conversation working folder is unavailable.'),
      branch: runtimeFact(executionContext?.cwd ? (executionContext.branch ?? labels[props.language].nonGitDirectory) : null, props.language === 'zh-CN' ? '暂无会话分支。' : 'The conversation branch is unavailable.'),
      nativeSessionId: runtimeFact(nativeSession?.id ?? props.state.providerThreadId ?? props.conversation?.providerThreadId ?? null, props.language === 'zh-CN' ? '暂无服务端会话编号。' : 'The provider conversation ID is unavailable.'),
      nativeSessionPath: runtimeFact(nativeSession?.path ?? null, props.language === 'zh-CN' ? '暂无会话记录文件位置。' : 'The conversation record file location is unavailable.'),
    },
  };
  return <RuntimeDetails runtime={runtime} language={props.language} scope="session" onLoadInformation={props.onLoadInformation} />;
}

function runtimeFact<T>(value: T | null | undefined, reason: string): NativeRuntimeFact<T> {
  return value === null || value === undefined ? { state: 'unavailable', reason } : { state: 'available', value };
}

function nullableCacheHitRate(inputTokens: number | null, cachedInputTokens: number | null): number | null {
  if (inputTokens === null || cachedInputTokens === null || inputTokens <= 0) return null;
  return Math.min(1, Math.max(0, cachedInputTokens / inputTokens));
}

function linkedFileApprovalPaths(state: NativeSessionState | null, request: NativePendingRequest): string[] {
  const providerItemId = stringField(request.payload.itemId);
  if (!state || requestKind(request) !== 'file' || !providerItemId) return [];
  const linkedItem = Object.values(state.items).find((item) => item.itemId === providerItemId || item.providerItemId === providerItemId);
  if (!linkedItem || linkedItem.type.replace(/[^a-z]/gi, '').toLowerCase() !== 'filechange' || !Array.isArray(linkedItem.payload.changes)) return [];
  return [
    ...new Set(
      linkedItem.payload.changes.flatMap((change) => {
        if (!isRecord(change)) return [];
        const path = stringField(change.path);
        return path ? [path] : [];
      }),
    ),
  ];
}

function sessionStateNeedsRealtime(state: NativeSessionState | null | undefined): boolean {
  if (!state) return false;
  // 活跃目标的自动续跑也需要实时连接，不能只检查当前轮次。
  if (state.snapshot?.goal?.status === 'active') return true;
  if (state.pendingRequests.some((request) => request.status === 'pending')) return true;
  if (state.planImplementationRequests.some((request) => request.status === 'pending')) return true;
  if (state.queue?.state.type === 'dispatching' || state.queue?.state.type === 'active' || state.queue?.state.type === 'waiting') return true;
  if (state.queue?.submissions.some((submission) => submission.status === 'queued' || submission.status === 'dispatching' || submission.status === 'active')) return true;
  return (
    state.conversationState === 'starting_turn' ||
    state.conversationState === 'active_prework' ||
    state.conversationState === 'active_final_answer' ||
    state.conversationState === 'waiting_approval' ||
    state.conversationState === 'waiting_user_input'
  );
}

/** 历史草稿只被未结束的工作锁定，完成事件优先于初始化快照中的旧运行状态。 */
function historySessionHasActiveWork(state: NativeSessionState | null | undefined): boolean {
  if (!state) return false;
  if (state.pendingRequests.some((request) => request.status === 'pending')) return true;
  if (state.planImplementationRequests.some((request) => request.status === 'pending')) return true;
  if (state.queue?.state.type === 'dispatching' || state.queue?.state.type === 'active' || state.queue?.state.type === 'waiting') return true;
  if (state.queue?.submissions.some((submission) => submission.status === 'queued' || submission.status === 'dispatching' || submission.status === 'active')) return true;
  if (state.activeTurnId && !state.terminalTurnIds[state.activeTurnId]) return true;
  // conversationState 是 Renderer 派生展示态，冷历史恢复时可能短暂保留 starting_turn。
  // 输入门禁只接受队列、请求或轮次这些耐久权威，避免空闲会话被陈旧展示态永久锁住。
  return [...(state.snapshot?.turns ?? []), ...Object.values(state.turnsByProviderId)].some(
    // 完成事件登记两种轮次身份，旧快照不能因使用内部 ID 而绕过终态。
    (turn) => !state.terminalTurnIds[turn.id] && !(turn.providerTurnId && state.terminalTurnIds[turn.providerTurnId]) && (turn.status === 'running' || turn.status === 'dispatching' || turn.status === 'waiting'),
  );
}

/** 退场前最多等待 80ms 冻结浏览器画面；减少动态效果时跳过截图直接关闭。 */
function awaitBrowserCloseSnapshot(prepare: () => Promise<void>): Promise<void> | null {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null;
  return Promise.race([prepare().catch(() => undefined), new Promise<void>((resolve) => window.setTimeout(resolve, 80))]);
}

function resolveBrowserTargetWidth(layoutWidth: number, paneShare: number, expanded: boolean): number {
  if (!Number.isFinite(layoutWidth) || layoutWidth <= 0) return 0;
  if (expanded || layoutWidth <= 840) return layoutWidth;
  const minimumBrowser = Math.min(440, layoutWidth * 0.62);
  const minimumConversation = Math.min(360, layoutWidth * 0.48);
  const maximumBrowser = Math.max(minimumBrowser, layoutWidth - minimumConversation);
  return Math.min(Math.max((layoutWidth * paneShare) / 100, minimumBrowser), maximumBrowser);
}

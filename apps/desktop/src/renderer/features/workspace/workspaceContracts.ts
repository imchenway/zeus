import { type ThirdPartyTaskExtract } from '@zeus/shared';
import type { NativeConversationAttachment, NativeConversationChoice, NativeConversationChoicesSnapshot, NativeProjectConversationChoicesSnapshot } from '../../session/sessionTypes.js';
import type { WorkspaceNavigation } from './workspaceNavigation.js';
import { type TaskResourceAuthorizationResult, type TaskResourcePayload } from '../../task/taskAttachments.js';
import {
  type AiRuntimeAdapterDescriptor,
  type AiRuntimeAdapterStatus,
  type AiRuntimeLogEntry,
  type AiRuntimeSession,
  type AiRuntimeTerminalEvent,
  type AiRuntimeTerminalSnapshot,
  type AppShellSettings,
  type CodexConfigActivationResult,
  type CodexConfigImportPreview,
  type CodexConfigImportResult,
  type CreateProjectRequest,
  type DashboardClient,
  type WorkspaceSnapshot,
  type DeleteTaskRequest,
  type ExecutedGitOperationResult,
  type ExecuteGitOperationRequest,
  type ExecutionHostTransition,
  type GitDiffSummary,
  type GitOperationConfirmation,
  type GitPatchExport,
  type ConversationHistoryItem,
  type HighRiskGitOperation,
  type ImportLocalBusinessDataResult,
  type ImportLocalSettingsRequest,
  type ImportLocalSettingsResult,
  type LoadRuntimeSessionsRequest,
  type LocalBusinessDataSnapshot,
  type LocalSettingsExportSnapshot,
  type ProjectArchiveConfirmation,
  type ProjectConfig,
  type ProjectDatabaseSecretSnapshot,
  type ProjectRecord,
  type ReleaseStatusSnapshot,
  type ReleaseUpdateStatusSnapshot,
  type RuntimeOperationConfirmation,
  type RuntimeSettings,
  type RuntimeStatusSnapshot,
  type SaveProjectConfigRequest,
  type SecurityAuditLogEntry,
  type SecurityResetResult,
  type SecuritySecretsSnapshot,
  type SendConversationMessageResult,
  type TaskEventRecord,
  type TaskManagementStatus,
  type TaskRecord,
  type TaskStatus,
  type TaskTemplateRecord,
  type TelegramNotificationSettings,
  type TelegramPollingLogEntry,
  type TelegramPollingStatus,
  type TelegramSecuritySettings,
  type TelegramTestConnectionResult,
  type UpdateTaskRelationshipsRequest,
  type UpdateTaskRequest,
  type ZeusRealtimeConnectionState,
  type ZeusRealtimeEvent,
} from '../../apiClient.js';
import type { UpdateAppShellSettingsRequest } from '../settings/settingsContracts.js';
import {
  type LegacyMainNavTarget,
  type LocalUiErrorSnapshot,
  type MainNavTarget,
  type NativeConversationAppClient,
  type SettingsCategory,
  type TaskCreateAttachmentCandidate,
  type TaskCreateDraft,
  type TaskRuntimeControlHandlerResult,
} from './workspaceSupport.js';
export type WorkspacePageProps = {
  /** 读取已有会话正文，供历史会话展示使用。 */
  onLoadLegacyConversation?: (projectId: string, conversationId: string) => Promise<ConversationHistoryItem>;
  snapshot?: WorkspaceSnapshot;
  executionHostTransition?: ExecutionHostTransition;
  onSendConversationMessage?: (projectId: string, conversationId: string, content: string) => Promise<SendConversationMessageResult>;
  nativeConversationClient?: NativeConversationAppClient;
  commandClient?: DashboardClient;
  initialNativeConversationChoices?: NativeConversationChoicesSnapshot[];
  initialNativeProjectConversationChoices?: NativeProjectConversationChoicesSnapshot[];
  initialSelectedNativeConversationId?: string;
  /** 重载时从当前窗口恢复的页面和已经确认归属的真实会话。 */
  initialWorkspaceNavigation?: WorkspaceNavigation;
  /** 工作面读取失败仍保留原导航，避免以不存在代替临时或权限错误。 */
  initialWorkspaceRestoreFailure?: { error: unknown };
  /** 为重载后的会话首屏保留直接取得的目录记录。 */
  initialRestoredConversation?: NativeConversationChoice;
  /** 历史会话的正文按原始会话 ID 存储。 */
  initialRestoredLegacyConversation?: { sourceId: string; detail: ConversationHistoryItem };
  onSubscribeRealtimeEvents?: (onEvent: (event: ZeusRealtimeEvent) => void, onConnectionState: (state: ZeusRealtimeConnectionState) => void) => (() => void) | void;
  onChooseProjectDirectory?: () => Promise<string | null>;
  onCreateCurrentProject?: (request: CreateProjectRequest) => Promise<WorkspaceSnapshot>;
  onLoadProjects?: (query?: string) => Promise<ProjectRecord[]>;
  onLoadProject?: (projectId: string) => Promise<ProjectRecord>;
  onLoadProjectConfig?: (projectId: string) => Promise<ProjectConfig>;
  onSaveProjectConfig?: (projectId: string, input: SaveProjectConfigRequest) => Promise<ProjectConfig>;
  onLoadProjectDatabaseSecret?: (projectId: string) => Promise<ProjectDatabaseSecretSnapshot>;
  onSaveProjectDatabasePassword?: (projectId: string, password: string) => Promise<ProjectDatabaseSecretSnapshot>;
  onClearProjectDatabasePassword?: (projectId: string) => Promise<ProjectDatabaseSecretSnapshot>;
  onUpdateProject?: (
    projectId: string,
    input: {
      name: string;
      localPath?: string;
      description?: string | null;
      note?: string | null;
    },
  ) => Promise<WorkspaceSnapshot>;
  onRevealProjectInFinder?: (projectPath: string) => Promise<{ revealed: boolean; path?: string; error?: string }>;
  onDeleteProject?: (projectId: string) => Promise<WorkspaceSnapshot>;
  onCreateProjectArchiveConfirmation?: (projectId: string) => Promise<ProjectArchiveConfirmation>;
  onArchiveProject?: (projectId: string) => Promise<WorkspaceSnapshot>;
  onRestoreProject?: (projectId: string) => Promise<WorkspaceSnapshot>;
  onLoadArchivedProjects?: () => Promise<ProjectRecord[]>;
  onLoadArchivedTasks?: (projectId: string) => Promise<TaskRecord[]>;
  onChooseTaskAttachments?: () => Promise<TaskCreateAttachmentCandidate[]>;
  onChooseConversationResources?: () => Promise<NativeConversationAttachment[]>;
  onAuthorizeTaskFiles?: (files: File[], source: 'paste' | 'drop') => Promise<TaskResourceAuthorizationResult>;
  onMaterializeTaskResources?: (resources: TaskResourcePayload[]) => Promise<TaskCreateAttachmentCandidate[]>;
  /** 备注读取原生剪贴板时可保留长文本正文。 */
  onReadTaskClipboardResources?: (keepLongText?: boolean) => Promise<{ resources: TaskCreateAttachmentCandidate[]; text: string }>;
  onParseThirdPartyTaskLink?: (url: string, onMetadata?: (result: ThirdPartyTaskExtract) => void) => Promise<ThirdPartyTaskExtract>;
  onLoadTaskAttachmentPreview?: (path: string) => Promise<{ previewUrl: string; mimeType: string } | null>;
  onOpenTaskAttachment?: (path: string) => Promise<{ opened: boolean; error?: string }>;
  onCreateTaskDraft?: (projectId: string, draft: TaskCreateDraft, idempotencyKey: string) => Promise<WorkspaceSnapshot>;
  onLoadTasks?: (projectId: string, query?: string, managementStatus?: TaskManagementStatus, tag?: string, sortBy?: 'createdAt' | 'updatedAt' | 'title' | 'managementStatus') => Promise<TaskRecord[]>;
  onLoadTask?: (taskId: string) => Promise<TaskRecord>;
  onUpdateTask?: (taskId: string, input: UpdateTaskRequest) => Promise<WorkspaceSnapshot>;
  onUpdateTaskRelationships?: (taskId: string, input: UpdateTaskRelationshipsRequest) => Promise<WorkspaceSnapshot>;
  onUpdateTaskTags?: (taskId: string, tags: string[], expectedUpdatedAt: string) => Promise<WorkspaceSnapshot>;
  onDeleteTask?: (taskId: string, input?: DeleteTaskRequest) => Promise<WorkspaceSnapshot>;
  onRunTask?: (taskId: string) => Promise<TaskRuntimeControlHandlerResult>;
  onPauseTask?: (taskId: string) => Promise<WorkspaceSnapshot>;
  onContinueTask?: (taskId: string) => Promise<TaskRuntimeControlHandlerResult>;
  onCancelTask?: (taskId: string) => Promise<WorkspaceSnapshot>;
  onRetryTask?: (taskId: string) => Promise<WorkspaceSnapshot>;
  onOpenSource?: (source: { projectRoot?: string; sourceRef: string; lineStart?: number }) => Promise<{
    opened: boolean;
    filePath: string | null;
    lineStart?: number | null;
  }>;
  onCreateTaskFromTemplate?: (templateId: string, projectId: string, idempotencyKey: string) => Promise<WorkspaceSnapshot>;
  onLoadGitDiff?: () => Promise<GitDiffSummary>;
  onExportGitPatch?: () => Promise<GitPatchExport>;
  onExportPatchFile?: (patch: GitPatchExport) => Promise<{ saved: boolean; filePath: string | null }>;
  initialRuntimeStatus?: RuntimeStatusSnapshot;
  onLoadRuntimeStatus?: () => Promise<RuntimeStatusSnapshot>;
  onLoadRuntimeSettings?: () => Promise<RuntimeSettings>;
  onLoadAppShellSettings?: () => Promise<AppShellSettings>;
  onInspectCodexConfigImport?: () => Promise<CodexConfigImportPreview>;
  onImportCodexConfig?: () => Promise<CodexConfigImportResult>;
  onActivateCodexConfig?: () => Promise<CodexConfigActivationResult>;
  onSaveAppShellSettings?: (input: UpdateAppShellSettingsRequest) => Promise<AppShellSettings>;
  onExportLocalSettings?: () => Promise<LocalSettingsExportSnapshot>;
  onImportLocalSettings?: (input: ImportLocalSettingsRequest) => Promise<ImportLocalSettingsResult>;
  onExportLocalBusinessData?: () => Promise<LocalBusinessDataSnapshot>;
  onImportLocalBusinessData?: (input: LocalBusinessDataSnapshot) => Promise<ImportLocalBusinessDataResult>;
  onExportSettingsFile?: (snapshot: LocalSettingsExportSnapshot) => Promise<{ saved: boolean; filePath: string | null }>;
  onExportBusinessDataFile?: (snapshot: LocalBusinessDataSnapshot) => Promise<{ saved: boolean; filePath: string | null }>;
  onImportSettingsFile?: () => Promise<{
    imported: boolean;
    filePath: string | null;
    snapshot?: LocalSettingsExportSnapshot;
  }>;
  onImportBusinessDataFile?: () => Promise<{
    imported: boolean;
    filePath: string | null;
    snapshot?: LocalBusinessDataSnapshot;
  }>;
  onLoadRuntimeAdapters?: () => Promise<AiRuntimeAdapterDescriptor[]>;
  onCheckRuntimeAdapter?: (adapterId: string) => Promise<AiRuntimeAdapterStatus>;
  onLoadRuntimeSessions?: (input?: LoadRuntimeSessionsRequest) => Promise<AiRuntimeSession[]>;
  onCreateRuntimeConfirmation?: (input: {
    action: 'start_generic_session';
    reason: string;
    session: {
      projectId: string;
      taskId?: string;
      command: string;
      args?: string[];
      cwd?: string;
    };
  }) => Promise<RuntimeOperationConfirmation>;
  onConfirmRuntimeOperation?: (confirmationId: string) => Promise<RuntimeOperationConfirmation>;
  onRejectRuntimeOperation?: (confirmationId: string, reason?: string) => Promise<RuntimeOperationConfirmation>;
  onStartRuntimeSession?: (input: { projectId: string; taskId?: string; command: string; args?: string[]; cwd?: string; confirmationId?: string }) => Promise<AiRuntimeSession>;
  onStopRuntimeSession?: (sessionId: string) => Promise<AiRuntimeSession>;
  onLoadRuntimeSessionLogs?: (sessionId: string) => Promise<AiRuntimeLogEntry[]>;
  onSendRuntimeInput?: (sessionId: string, input: string) => Promise<AiRuntimeSession>;
  onInterruptRuntimeSession?: (sessionId: string) => Promise<AiRuntimeSession>;
  onResizeRuntimeSession?: (sessionId: string, size: { cols: number; rows: number }) => Promise<AiRuntimeSession>;
  onLoadRuntimeTerminalSnapshot?: (sessionId: string) => Promise<AiRuntimeTerminalSnapshot>;
  onLoadRuntimeTerminalEvents?: (sessionId: string, input?: { limit?: number; offset?: number }) => Promise<{ items: AiRuntimeTerminalEvent[] }>;
  onGenerateRuntimeSessionSummary?: (sessionId: string) => Promise<AiRuntimeSession>;
  onSetRuntimeSessionFavorite?: (sessionId: string, favorite: boolean) => Promise<AiRuntimeSession>;
  onArchiveRuntimeSession?: (sessionId: string) => Promise<AiRuntimeSession>;
  onRestoreRuntimeSession?: (sessionId: string) => Promise<AiRuntimeSession>;
  onDeleteRuntimeSession?: (sessionId: string) => Promise<AiRuntimeSession>;
  onCreateTaskFromRuntimeSession?: (sessionId: string, input: { title?: string; instruction?: string }, idempotencyKey: string) => Promise<WorkspaceSnapshot>;
  onLoadSecuritySecrets?: () => Promise<SecuritySecretsSnapshot>;
  onLoadSecurityAuditLogs?: () => Promise<SecurityAuditLogEntry[]>;
  onLoadReleaseStatus?: () => Promise<ReleaseStatusSnapshot>;
  onLoadReleaseUpdateStatus?: () => Promise<ReleaseUpdateStatusSnapshot>;
  onCheckReleaseUpdate?: () => Promise<ReleaseUpdateStatusSnapshot>;
  onSaveTelegramBotToken?: (token: string) => Promise<SecuritySecretsSnapshot>;
  onClearTelegramBotToken?: () => Promise<SecuritySecretsSnapshot>;
  onSaveExternalApiKey?: (key: string) => Promise<SecuritySecretsSnapshot>;
  onClearExternalApiKey?: () => Promise<SecuritySecretsSnapshot>;
  onResetSecurity?: () => Promise<SecurityResetResult>;
  onLoadTelegramPollingStatus?: () => Promise<TelegramPollingStatus>;
  onLoadTelegramPollingLogs?: () => Promise<TelegramPollingLogEntry[]>;
  onStartTelegramPolling?: () => Promise<TelegramPollingStatus>;
  onStopTelegramPolling?: () => Promise<TelegramPollingStatus>;
  onPollTelegramOnce?: () => Promise<TelegramPollingStatus>;
  onTestTelegramConnection?: () => Promise<TelegramTestConnectionResult>;
  onLoadTelegramNotificationSettings?: () => Promise<TelegramNotificationSettings>;
  onSaveTelegramNotificationSettings?: (input: TelegramNotificationSettings) => Promise<TelegramNotificationSettings>;
  onLoadTelegramSecuritySettings?: () => Promise<TelegramSecuritySettings>;
  onSaveTelegramSecuritySettings?: (input: TelegramSecuritySettings) => Promise<TelegramSecuritySettings>;
  onLoadTaskTemplates?: (projectId?: string) => Promise<TaskTemplateRecord[]>;
  onLoadTaskEvents?: (taskId: string) => Promise<TaskEventRecord[]>;
  onUpdateTaskStatus?: (taskId: string, status: TaskStatus) => Promise<WorkspaceSnapshot>;
  onUpdateTaskManagementStatus?: (taskId: string, status: TaskManagementStatus, expectedUpdatedAt: string, confirmWorktreeCleanup?: boolean, reopenConversationId?: string) => Promise<WorkspaceSnapshot>;
  onArchiveTask?: (taskId: string) => Promise<WorkspaceSnapshot>;
  onRestoreTask?: (taskId: string) => Promise<WorkspaceSnapshot>;
  onCreateGitConfirmation?: (operation: HighRiskGitOperation, message?: string) => Promise<GitOperationConfirmation>;
  onConfirmGitOperation?: (confirmationId: string) => Promise<GitOperationConfirmation>;
  onRejectGitOperation?: (confirmationId: string, reason?: string) => Promise<GitOperationConfirmation>;
  onExecuteGitOperation?: (input: ExecuteGitOperationRequest) => Promise<ExecutedGitOperationResult>;
  initialTaskEvents?: TaskEventRecord[];
  initialTaskTemplates?: TaskTemplateRecord[];
  initialArchivedProjects?: ProjectRecord[];
  initialArchivedTasks?: TaskRecord[];
  initialRuntimeSessions?: AiRuntimeSession[];
  initialRuntimeLogs?: AiRuntimeLogEntry[];
  initialRuntimeAdapters?: AiRuntimeAdapterDescriptor[];
  initialRuntimeAdapterChecks?: Record<string, AiRuntimeAdapterStatus>;
  initialRuntimeSettings?: RuntimeSettings;
  initialRuntimeGenericShellCommand?: string;
  initialSecuritySecrets?: SecuritySecretsSnapshot;
  initialRuntimeConfirmation?: RuntimeOperationConfirmation;
  initialProjectConfig?: ProjectConfig;
  initialProjectDatabaseSecret?: ProjectDatabaseSecretSnapshot;
  initialAppShellSettings?: AppShellSettings;
  initialReleaseStatus?: ReleaseStatusSnapshot;
  initialReleaseUpdateStatus?: ReleaseUpdateStatusSnapshot;
  initialSecurityAuditLogs?: SecurityAuditLogEntry[];
  initialGitConfirmation?: GitOperationConfirmation;
  initialGitDiff?: GitDiffSummary;
  initialLocalError?: LocalUiErrorSnapshot;
  initialMainNavTarget?: LegacyMainNavTarget;
  shellNavigation?: {
    activeNavTarget: MainNavTarget;
    settingsCategory: SettingsCategory;
    /** 从设置返回的最近一次实际工作面。 */
    settingsReturnTarget: Exclude<MainNavTarget, 'settings'>;
    /** 同一页面的 URL 别名也要在地址导航结束后重新确认。 */
    addressNavigationRevision: number;
    onNavigate: (target: MainNavTarget) => void;
    onSettingsCategoryChange: (category: SettingsCategory) => void;
    /** 外部地址变化进入工作区已有的未保存保护。 */
    onRegisterLeaveGuard?: (guard: ((leave: () => void, cancel?: () => void) => void) | null) => void;
    /** 地址导航通过离开保护后更新工作区的子页面。 */
    onRegisterAddressNavigation?: (navigate: ((hash: string) => void) | null) => void;
  };
};

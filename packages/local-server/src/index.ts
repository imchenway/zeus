import { backfillConnectionPrices } from './modelPricingBackfill.js';
import { CopilotRuntimeManager, piSdkBinaryVersion, codexInstallationCommand, codexStandaloneCandidates, findExecutable } from '@zeus/ai-runtime';
import { isManagedCodexStandalone } from './runtimeQueryApplication.js';
/** 桌面动态价格读取复用受限公网访问边界。 */
export { readPricingDocument } from './modelPricingDocument.js';
import { resolveContextCapacityPolicy, resolvePortableHistoryWindow } from './contextCapacitySupport.js';
import { assertContextCapacitySupported, asyncMessageQuestions, parseTaskPushMessageLayout } from '@zeus/shared';
import type { ConversationWorktreeOptions } from '@zeus/shared';

import type { TaskWorkToolPort } from './taskWorkDynamicTools.js';
import { parseJsonObject } from './localServerPlatformSupport.js';
import type { AsyncQuestionAnswer } from '@zeus/shared';
import { redactRuntimeCredentialText as redactSensitiveText, userFacingErrorCause } from '@zeus/shared';
import websocketPlugin from '@fastify/websocket';
import { installBuiltinWechatCommands } from './builtinWechatCommands.js';
import { installBuiltinReleaseCommand } from './builtinReleaseCommand.js';
import {
  type AiRuntimeLogEntry,
  type AiRuntimeSession,
  type CodexAppServerManager,
  bundledCodexReasoningCatalog,
  createAgentCapabilityCatalog,
  createAiRuntimeSessionManager,
  createAntigravityRuntimeRegistration,
  createGrokRuntimeRegistration,
  isAcpAgentKind,
  createCodexRuntimeGenerationManager,
  createCopilotRuntimeRegistration,
  createOptionalNodePtyRuntimeSpawn,
  isManagedAgentKind,
  type ManagedAgentKind,
  listAiCliAdapters,
  modelConnectionCredentialSlotId,
  modelRef,
  piRuntimeWorkerProtocolVersion,
  readCodexProviderRuntimeHealth,
  readCodexModelCatalogCache,
  readCodexTurnItems,
} from '@zeus/ai-runtime';
import { onGitWorktreeRemoved, type GitDiffSummary, type GitStatusSummary } from '@zeus/git-core';
import { resolveReleaseUpdateManifestUrl, type AutoUpdatePolicy, type ReleaseReadiness } from './releaseCore.js';
import { createPlatformSecretStore, type SecretPresenceLabel, type SecretStore } from './securityCore.js';
import { normalizeNetworkProxySettings } from '@zeus/shared';
import { initializeNetworkProxyRuntime, closeNetworkProxyRuntime, networkProxyRuntimeEnvironment, readActiveNetworkProxySettings, updateNetworkProxySettings } from './networkProxyRuntime.js';
export { applyNetworkProxyEnvironment, closeNetworkProxyRuntime, initializeNetworkProxyRuntime } from './networkProxyRuntime.js';
export { createInputSuggestionDiagnosticLog } from './inputSuggestionDiagnostics.js';
import {
  cloneTaskManagementStatusConfig,
  defaultInputSuggestionSettings,
  defaultTaskManagementStatusConfig,
  defaultTaskManagementStatusLabels,
  findAwaitingReleaseTaskStatus,
  taskManagementStatusDefinitionsEquivalent,
  formatTaskManagementStatusLabel,
  type ReadOnlyValidationDescriptor,
  taskBoardEmptyGroupId,
  type TaskBoardGroupProperty,
  type TaskManagementStatusConfig,
  type TaskPushParentContextSelection,
  type TaskPushRelatedContextSelection,
} from '@zeus/shared';
import { repairGeneratedTaskManagementStatuses, type ArchivedProjectTaskStatuses } from './taskManagementStatusMigration.js';
import {
  migrateTaskBoardStatusPositions,
  migrateUnifiedDigitalTeamTemplates,
  AgentCapabilitySnapshotRepository,
  type AppendAuditLogInput,
  ArtifactStore,
  AuditLogRepository,
  CodexLegacyImportRepository,
  CodexUsageLedgerRepository,
  CommandArtifactRepository,
  CommandDefinitionRepository,
  CommandDeliveryRepository,
  CommandRunRepository,
  type ConversationCollaborationMode,
  ConversationExecutionRepository,
  ConversationExpertRepository,
  ConversationGoalRepository,
  ConversationMessageSearchIndex,
  type ConversationPermissionMode,
  ConversationPlanActionRepository,
  ConversationProviderItemRepository,
  ConversationProviderSyncCheckpointRepository,
  ConversationRepository,
  ConversationResourceRepository,
  ConversationRuntimeRepository,
  ConversationServerRequestRepository,
  ConversationSnapshotV2Repository,
  ConversationTranscriptRepository,
  ConversationSubmissionRepository,
  ConversationSyncEventRepository,
  ConversationTurnRepository,
  type CreateTaskEventInput,
  createZeusDatabase,
  DigitalEmployeeRepository,
  ExecutionHostHandoffRepository,
  ExecutionHostWorkRepository,
  GitSnapshotRepository,
  IdempotencyRequestRepository,
  LongTermMemoryRepository,
  PluginRepository,
  ProjectionDatabaseRuntimeManager,
  ProjectRepository,
  ProjectRepositoryRegistrationRepository,
  ProjectSharedPathRepository,
  ProviderEventReceiptRepository,
  RuntimeSessionRepository,
  SettingRepository,
  TaskBoardRepository,
  TaskEnvironmentRepository,
  TaskEventFileProjectionRepository,
  TaskEventRepository,
  TaskIntegrationAttemptRepository,
  TaskIntegrationRepository,
  type TaskManagementStatus,
  TaskRepository,
  TaskStageRepository,
  TaskTemplateRepository,
  TaskWorkspaceRepository,
  TerminalEventRepository,
  TurnChangeFileRepository,
  TurnChangeSetRepository,
  type ZeusAuditLogRecord,
  type ZeusConversationSubmissionRecord,
  type ZeusConversationWithMessagesRecord,
  type ZeusDatabase,
  type ZeusProjectRecord,
  type ZeusTaskRecord,
  providerFacet,
  retireLegacyConversationItems,
} from '@zeus/storage';
import { type TaskStatus } from './taskCore.js';
import { type TelegramMessageSender, type TelegramPollingService, type TelegramUpdate } from './telegramAdapter.js';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, appendFileSync, closeSync, existsSync, constants as fsConstants, mkdirSync, openSync, readSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { BrowserAutomationPort } from './browserAutomation.js';
import { createCodexConfigImportService } from './codexConfigImportService.js';
import { createZeusSkillService } from './zeusSkillService.js';
import { createZeusPluginService } from './zeusPluginService.js';
import { createZeusConversationPluginRuntime } from './zeusConversationPluginRuntime.js';
import { type CodexLegacyImportService, createCodexLegacyImportService } from './codexLegacyImportService.js';
import { createCodexNativeConversationCoordinator } from './codexNativeConversationCoordinator.js';
import { CodexPublicCommandApplicationService } from './codexPublicCommandApplication.js';
import { type CodexRemoteControlSnapshot } from './codexPublicCommandRoutes.js';
import { MobileGateway, type MobileGatewayOptions } from './mobileGateway.js';
import { createCodexUsageService } from './codexUsageService.js';
import { createContextDispatchAuditPort } from './contextDispatchAudit.js';
import { ContextDispatchApplicationService, type ContextDispatchEnvelope, type ProviderDispatchContextCompilerInput } from './contextDispatchService.js';
import { createConversationApplicationOperations, isNativeApiRecord, nativeApiError } from './conversationApplicationOperations.js';
import { createConversationTitleGeneration } from './conversationTitleGeneration.js';
import { routeConversationExpertEvent } from './conversationExpertEventRouting.js';
import { ConversationCapabilityQueryApplication, resolveModelCapability } from './conversationCapabilityQueryApplication.js';
import { compareConversationStageUpdatedDesc, ConversationChoiceQueryApplication, type ProjectConversationAttentionState } from './conversationChoiceQueryApplication.js';
import { ConversationCommandApplication } from './conversationCommandApplication.js';
import { ConversationDispatchCommandApplication } from './conversationDispatchCommandApplication.js';
import { createConversationExecutionContextOperations } from './conversationExecutionContextOperations.js';
import { resolveWorktreeReadScope } from './worktreeReadScope.js';
import { resolveWorkspaceRepositoryInstructions } from './workspaceRepositoryContext.js';
import { ConversationExecutionCoordinator, type ConversationExecutionRoute } from './conversationExecutionCoordinator.js';
import { ManagedConversationToolResultStore } from './conversationPortableContext.js';
import { clearMcpStartupHistory, compactStoredCommandOutputs, compactStoredLargeToolPayloads } from './conversationStorageCompaction.js';
import { ConversationSourceContextReader } from './conversationSourceContext.js';
import { ConversationQueueCoreMutationApplication, interruptedSubmissionDelivery, selectAutomaticQueueDispatchCandidate } from './conversationQueueCoreMutationApplication.js';
import { ConversationQueueDispatchScheduler, mustWaitForInProcessRuntimeTurn, shouldRequestConversationQueueDispatch } from './conversationQueueDispatchScheduler.js';
import { hasUnwrittenSubmissionEvidence } from './unboundConversationArchiveApplication.js';
import { isObjectLike } from './conversationResourcePreview.js';
import { syncConversationResources } from './conversationResources.js';
import { archiveReferencedWorktreeHtml } from './conversationHtmlArchive.js';
import { appendConversationResourceContext, readNativeSubmissionSkills, readNativeSubmissionTaskPushLayout } from './nativeConversationSubmissionInputs.js';
import { ConversationSyncProtocol } from './conversationSyncProtocol.js';
import { type ConversationRealtimeSocket } from './conversationSyncRoutes.js';
import { classifyConversationEventDurability, conversationEventFlowBudgets, ConversationEventFlowControl } from './eventFlowControl.js';
import { ExecutionHostMutationAdmissionFence } from './executionHostHandoffApi.js';
import { ExecutionHostStopCommandApplication } from './executionHostStopCommandApplication.js';
import { GitCommandApplication } from './gitCommandApplication.js';
import { createGitIntegrationOperations } from './gitIntegrationOperations.js';
import { ConversationStartCommandApplication } from './conversationStartCommandApplication.js';
import { activateHeavyWorkerJobs, closeHeavyWorkerJobs, runGitDiffHeavyJob, runGitStatusHeavyJob } from './heavyWorkerPool.js';
import { IntegrationCommandApplication } from './integrationCommandApplication.js';
import { migrateLegacyCodexThreads } from './legacyCodexThreadMigration.js';
import { registerLocalServerPlatformRoutes } from './localServerPlatformRoutes.js';
import {
  type AppShellSettingsSnapshot,
  codexRemoteControlEnabledSettingKey,
  normalizeAppShellSettings,
  normalizeTaskManagementStatusByProject,
  normalizeRuntimeSettings,
  runtimeSettingsKey,
  type TaskAgentRunStatus,
} from './localServerSettingsNormalization.js';
import { createLocalServerSupportOperations, normalizeTelegramNotificationSettings, normalizeTelegramSecuritySettings } from './localServerSupportOperations.js';
import { applyLocalCorsHeaders, isAllowedLocalAppOrigin, isPathInsideProjectRoot, normalizeHeaderValue, resolveRegisteredRuntimeAdapter } from './localServerPlatformSupport.js';
import { ManagedPortableContextStore } from './managedPortableContextStore.js';
import { migrateMisplacedCodexThreadRollouts } from './misplacedCodexThreadMigration.js';
import { createModelConnectionService } from './modelConnectionService.js';
import { LocalApiPerformanceCollector } from './performanceObservability.js';
import { createPiNativeConversationCoordinator } from './piNativeConversationCoordinator.js';
import { createConversationToolProcesses } from './conversationToolProcesses.js';
import { createPiGoalApplication } from './piGoalApplication.js';
import { ProjectGitQueryApplication } from './projectGitQueryApplication.js';
import { registerProviderRuntimeControlApi } from './providerRuntimeControlApi.js';
import { ProviderRuntimeRecoveryApplicationService } from './providerRuntimeRecoveryService.js';
import { createReadOnlyValidationPiCoordinator } from './readOnlyValidationPiCoordinator.js';
import { applyRuntimeLogRetention, markRuntimeLogRetentionCommitted, type RuntimeLogRetentionResult, sanitizeRuntimeFileName } from './runtimeLogRetention.js';
import { isSafeRuntimeProcessId } from './runtimeProcessIdentity.js';
import { type RuntimeSettingsSnapshot, toAiRuntimeSession } from './runtimeQueryApplication.js';
import { RuntimeEphemeralCapabilityService, RuntimeSessionCommandApplication } from './runtimeSessionCommandApplication.js';
import { SettingsCommandApplication } from './settingsCommandApplication.js';
import { ensureGlobalAgentRules, migrateRuntimeDirectory, prepareTaskAttachmentRoot, repairTaskAttachmentReferences } from './taskAttachmentLifecycle.js';
import { TaskEventFileProjectionService } from './taskEventFileProjectionService.js';
import { createTaskRuntimeOperations } from './taskRuntimeOperations.js';
import { TelegramCommandApplication } from './telegramCommandApplication.js';
import { createTurnChangeSetService } from './turnChangeSets.js';
import { createUsageOverviewService } from './usageOverviewService.js';
import { automationAgentContextFromRelation } from './automationAgentDynamicTools.js';
import { WorkManagementCommandApplication } from './workManagementCommandApplication.js';
import { WorkspaceGitCommandApplication } from './workspaceGitCommandApplication.js';
import { createZentaoCredentialService } from './zentaoCredentialService.js';
import { createZeusDataLayoutForDatabase, type ZeusDataLayout } from './zeusDataLayout.js';

export { inspectReadOnlyValidationManifest, verifyReadOnlyValidationDescriptor, type ReadOnlyValidationApplicationIdentity } from './readOnlyValidation.js';
import { isReadOnlyValidationExternalRead, readOnlyValidationCapabilityError, readOnlyValidationSkippedCapabilities } from './readOnlyValidation.js';
export { createMacOSKeychainStore, createPlatformSecretStore, getSecretPresenceLabel, type SecretPresenceLabel, type SecretStore } from './securityCore.js';
export { prepareUnifiedConversationStoreMigration, readUnifiedConversationStoreMigrationStatus, type ConversationStoreMigrationStatus } from './conversationStoreMigration.js';

export type { BrowserAutomationContentItem, BrowserAutomationPort, BrowserAutomationToolCall, BrowserAutomationToolResult } from './browserAutomation.js';
export { isBrowserCuaPointerMethod } from './browserAutomation.js';
export { isConversationBrowserFileAllowed } from './conversationResources.js';
export { browserAutomationDeadline, remainingBrowserAutomationTime, createBrowserAutomationFlow } from './browserAutomationFlow.js';
export { DigitalTeamWorkflowCoordinator, type DigitalTeamWorkflowCoordinatorOptions } from './digitalTeamWorkflowCoordinator.js';
export { DigitalTeamWorkflowRouteError, registerDigitalTeamWorkflowRoutes, type DigitalTeamWorkflowRouteCoordinator } from './digitalTeamWorkflowRoutes.js';
export {
  browserFrozenArgumentSchema,
  browserFrozenContractEntries,
  browserFrozenContractEntry,
  browserFrozenContractVersion,
  browserFrozenMethodSupportsSurface,
  browserFrozenUnsupportedSurfaceKinds,
  validateBrowserFrozenArguments,
} from './browserFrozenContract.js';
export type { BrowserFrozenArgumentSchema, BrowserFrozenContractEntry, BrowserFrozenContractRisk } from './browserFrozenContract.js';
export { createZeusToolBroker, createZeusToolRegistry, isZeusNativeToolMutation, zeusNativeToolNamespaces } from './zeusToolRegistry.js';
export type { CreateZeusToolBrokerOptions, ZeusNativeToolNamespace, ZeusToolAuditEvent, ZeusToolBroker, ZeusToolRegistry } from './zeusToolRegistry.js';
export { createConversationAttachmentGrant, resolveConversationAttachmentGrant } from './conversationAttachmentGrant.js';
export { createLegacyFlatZeusDataLayout, createZeusDataLayout, createZeusDataLayoutForDatabase } from './zeusDataLayout.js';
export type { ZeusDataLayout, ZeusDataLayoutKind, ZeusDataLifecycle, ZeusDataOwner, ZeusDataPathDescriptor, ZeusDataPathKey } from './zeusDataLayout.js';

export const zeusLocalServerHost = '127.0.0.1' as const;
const nativeConversationAttentionEventTypes = new Set([
  'conversation.turn.started',
  'conversation.turn.completed',
  'conversation.queue.changed',
  'conversation.request.created',
  'conversation.request.resolved',
  'conversation.native.error',
  'conversation.attention.changed',
  'conversation.attention.acknowledged',
  'conversation.goal.updated',
  'conversation.goal.cleared',
]);
/** 只有条目事件需要附加显示位置，其他事件保持原有有界载荷。 */
const nativeConversationTranscriptItemEventTypes = new Set(['conversation.item.started', 'conversation.item.delta', 'conversation.item.completed']);

/**
 * 非枚举启动失败元数据：表示新 local-server 已取得并尝试完成 Codex finalization。
 * Desktop 只能依据该结构化信号决定 owner，不能依赖错误文案。
 */
export const codexFinalizationOwnershipClaimSymbol = Symbol.for('@zeus/local-server/codex-finalization-ownership-claimed');
const codexFinalizationOwnershipClaims = new WeakSet<object>();

export function hasCodexFinalizationOwnershipClaim(error: unknown): boolean {
  if (!isObjectLike(error)) return false;
  if (codexFinalizationOwnershipClaims.has(error)) return true;
  try {
    return Reflect.get(error, codexFinalizationOwnershipClaimSymbol) === true;
  } catch {
    return false;
  }
}

function claimCodexFinalizationOwnership(error: unknown): unknown {
  const claimedError = isObjectLike(error) ? error : new Error('Local-server startup failed after Codex finalization ownership was claimed.', { cause: error });
  codexFinalizationOwnershipClaims.add(claimedError);
  try {
    Object.defineProperty(claimedError, codexFinalizationOwnershipClaimSymbol, {
      configurable: false,
      enumerable: false,
      value: true,
      writable: false,
    });
  } catch {
    // Frozen errors still retain their identity and are recognized by this module's WeakSet.
  }
  return claimedError;
}

export interface CreateLocalServerOptions {
  dbPath: string;
  apiToken: string;
  /** Electron Main 派生并经 Execution Host bootstrap 贯穿；Core 不得自行回退到生产 service。 */
  keychainService: string;
  /** Zeus 本机数据路径登记表；未传入时从数据库所在目录生成兼容布局。 */
  dataLayout?: ZeusDataLayout;
  localConfigPath?: string;
  projectRoot?: string;
  currentAppVersion?: string | (() => string);
  executionHost?: {
    instanceId: string;
    protocolVersion: number;
    startedAt: string;
    mode: 'embedded' | 'detached';
  };
  telegramToken?: string;
  telegramAllowedUserIds?: number[];
  telegramNotificationChatIds?: number[];
  codexAppServerManager?: CodexAppServerManager;
  codexNativeEnabled?: boolean;
  /** 宿主可在当前 Zeus 受管目录内指定 Codex 程序。 */
  codexRuntimeCommandPath?: string | (() => string);
  codexLegacyImportRoot?: string;
  codexHome?: string;
  codexConfigImportSourceRoot?: string;
  releaseUpdateManifestUrl?: string;
  allowUntrustedReleaseUpdateTest?: boolean;
  /** Electron Main 管理的任务附件目录；只允许服务端从任务记录引用。 */
  taskAttachmentRoot?: string;
  /** Electron Main 管理的浏览器截图目录；仅允许页面批注提交引用。 */
  browserAttachmentRoot?: string;
  /** Electron Main 管理的会话粘贴/拖放物化目录。 */
  conversationAttachmentRoot?: string;
  /** Electron Main 与 Local Server 共享的路径 capability 验签密钥。 */
  conversationAttachmentGrantSecret?: string;
  /** Electron Main 提供的内置浏览器自动化端口。 */
  browserAutomation?: BrowserAutomationPort;
  /** 组合根的系统接入端口；专项运行探针可替换 Tailscale 与时钟，不替换业务服务。 */
  mobileGatewayRuntime?: Pick<MobileGatewayOptions, 'tailscale' | 'now'>;
  /** 仅由已核验 manifest 的 Main/Detached Core 传入；所有写入和外部能力必须失败关闭。 */
  readOnlyValidation?: ReadOnlyValidationDescriptor;
}

export interface SecurityAuditLogEntry {
  id: string;
  actorType: string;
  actorRef: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ZeusRealtimeEvent {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface RunningZeusLocalServer {
  server: FastifyInstance;
  host: typeof zeusLocalServerHost;
  port: number;
  baseUrl: string;
  prepareForShutdown: () => Promise<void>;
  close: () => Promise<void>;
}

type ZeusFastifyLifecycle = FastifyInstance & {
  prepareZeusShutdown?: () => Promise<void>;
};

export interface ConversationHistoryItem {
  id: string;
  projectId: string;
  taskId: string | null;
  sessionId: string | null;
  title: string;
  summary: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  messages: Array<{
    id: string;
    conversationId: string;
    role: string;
    content: string;
    source: string;
    metadata: Record<string, unknown>;
    createdAt: string;
  }>;
}

export interface ConversationHistoryPage {
  items: ConversationHistoryItem[];
  total: number;
  limit: number;
  offset: number;
  query: string | null;
  archived: boolean;
}

export interface DashboardSnapshot {
  app: 'Zeus';
  localServer: { host: typeof zeusLocalServerHost; port: number | null };
  projects: ZeusProjectRecord[];
  tasks: ZeusTaskRecord[];
  conversationAttentionByProject: Record<string, ProjectConversationAttentionState>;
  conversationUnreadCountByProject: Record<string, number>;
  runtime: {
    aiCli: { available: boolean; reason: string };
    telegram: { enabled: boolean; reason: string };
  };
  git: GitStatusSummary;
}

export interface RuntimeStatusSnapshot {
  aiCli: { name: string; command: string; available: boolean; reason: string };
  telegram: { enabled: boolean; reason: string };
  terminal: {
    provider: 'node-pty' | 'child_process';
    pty: { available: boolean; reason: string };
    /** 当前设置与本机账户共同确定交互 shell，供终端直接启动。 */
    shell: { command: string; args: string[] };
  };
}

export interface SecuritySecretsSnapshot {
  telegramBotToken: SecretPresenceLabel;
  externalApiKey: SecretPresenceLabel;
}

export interface ProjectDatabaseSecretSnapshot {
  connectionName: string | null;
  password: SecretPresenceLabel;
}

export interface SecurityResetResult {
  secrets: SecuritySecretsSnapshot;
  telegramNotificationSettings: TelegramNotificationSettingsSnapshot;
  telegramSecuritySettings: TelegramSecuritySettingsSnapshot;
}

export interface ReleaseStatusSnapshot {
  signing: { configured: boolean; label: string };
  notarization: { configured: boolean; label: string };
  releaseWorkflow: { configured: boolean; label: string };
  readiness: ReleaseReadiness;
  autoUpdate: AutoUpdatePolicy;
}

export interface SaveProjectDatabaseSecretBody {
  password?: string;
}

export interface TelegramNotificationSettingsSnapshot {
  enabled: boolean;
  chatIds: number[];
  silentMode: boolean;
}

export interface TelegramSecuritySettingsSnapshot {
  allowedUserIds: number[];
}

export interface TelegramTestConnectionResult {
  ok: boolean;
  chatIds: number[];
  attempts: number;
  sentAt: string;
}

export interface TelegramStatusSnapshot {
  configured: boolean;
  reason: string;
  polling: ReturnType<TelegramPollingService['status']>;
  notificationSettings: TelegramNotificationSettingsSnapshot;
  securitySettings: TelegramSecuritySettingsSnapshot;
}

export interface TelegramSettingsSnapshot {
  notificationSettings: TelegramNotificationSettingsSnapshot;
  securitySettings: TelegramSecuritySettingsSnapshot;
}

export interface UpdateTelegramSettingsBody extends UpdateTelegramNotificationSettingsBody, UpdateTelegramSecuritySettingsBody {}

export interface UpdateTelegramNotificationSettingsBody {
  enabled?: boolean;
  chatIds?: number[];
  silentMode?: boolean;
}

export interface UpdateTelegramSecuritySettingsBody {
  allowedUserIds?: number[];
}

/** 归档确认只投影提示文案，不写项目、审计、Command 或外部状态。 */
export const projectArchiveConfirmationSideEffectDeclaration = {
  applicationMethod: 'ProjectRepository.prepareArchive',
  classification: 'read_only',
  writesBusinessState: false,
  commandLedger: 'not_applicable',
} as const;

export interface BatchTaskWorkspaceResult {
  workspaceId: string;
  repositoryName: string;
  repositoryRelativePath: string;
  status: 'succeeded' | 'skipped' | 'failed';
  message: string;
  headSha?: string;
}

export interface WorkspaceGitPreparedOpaque {
  projectId?: string;
  taskId?: string;
  repositoryId?: string;
  workspaceId?: string;
  integrationId?: string;
}

export interface WorkspaceGitExplicitRejection extends Error {
  workspaceGitExplicitRejection: true;
  statusCode: number;
  payload: unknown;
}

export interface CreateConversationMessageBody {
  /** 服务端核对失败轮次后才创建内部续接，拒绝客户端夹带提示词或设置。 */
  retryOfTurnId?: string;
  /** 只在下一轮应用的窗口容量。 */
  contextCapacityTokens?: number | null;
  /** 绑定原始异步问题，沿用现有提交及确认链路。 */
  questionAnswer?: AsyncQuestionAnswer;
  content?: string;
  displayText?: string;
  composerDraft?: string;
  attachments?: NativeConversationAttachment[];
  browserComments?: unknown;
  browserCommentContent?: string;
  conversationContext?: unknown;
  delivery?: 'queue' | 'steer_now';
  expectedTurnId?: string;
  clientUserMessageId?: string;
  model?: string;
  effort?: string;
  serviceTier?: string | null;
  permissionMode?: ConversationPermissionMode;
  collaborationMode?: ConversationCollaborationMode;
  agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude';
  pluginReferences?: unknown;
  expertMentions?: Array<{ employeeId: string }>;
  skillReferences?: Array<{ id: string }>;
  computerUseRequested?: boolean;
}

export interface NativeConversationAttachment {
  name: string;
  mime: string;
  size: number;
  localPath?: string;
  uploadRef?: string;
  kind?: 'image' | 'file' | 'directory' | 'pasted_text';
  /** 仅由服务端验签后注入，用于精确授权持久化路径。 */
  authorizedPath?: string;
  taskPushAttachmentKey?: string;
}

export type StartTaskConversationBody = (
  | {
      mode: 'create';
      /** 首发与后续消息共用选区评论，保留原文与用户问题。 */
      conversationContext?: Record<string, unknown>;
      /** 缺省继承项目；null 明确使用默认。 */
      contextCapacityTokens?: number | null;
      content?: string;
      attachments?: NativeConversationAttachment[];
      inheritConversationId?: string;
      permissionMode?: ConversationPermissionMode;
      source?: 'task_push' | 'code_review' | 'conflict_resolution';
      stageId?: string;
      stageExecution?: {
        workExecutionId: string;
        employeeId: string;
        employeeRevision: number;
        employeeSnapshot: Record<string, unknown>;
        skillId?: string | null;
        effectivePermissions: Record<string, unknown>;
      };
      model?: string;
      effort?: string;
      serviceTier?: string | null;
      workMode?: 'default' | 'plan';
      supplementalInfo?: string;
      supplementalAttachments?: NativeConversationAttachment[];
      taskContext?: {
        revision: string;
        /** 指定本次确认发送的备注修订。 */
        noteRevision?: string;
        parentSelections: TaskPushParentContextSelection[];
        relatedSelections: TaskPushRelatedContextSelection[];
      };
      integrationId?: string;
      conflictPath?: string;
      conflictContent?: string;
      goalObjective?: string;
      pluginReferences?: unknown;
      skillId?: string;
      workspace?:
        | { mode: 'direct'; confirmConcurrentWrites?: boolean }
        | {
            mode: 'local';
            repositoryRevision: string;
            repositories: Array<{ repositoryId: string; branchName: string }>;
          }
        | {
            mode: 'create';
            repositoryRevision: string;
            repositories: Array<{
              repositoryId: string;
              sourceRef: string;
              branchName?: string;
              includeLocalChanges?: boolean;
            }>;
          }
        | { mode: 'create'; sourceRef: string; branchName?: string };
    }
  | { mode: 'resume'; conversationId: string; content: string }
  | { mode: 'reference_legacy'; sourceConversationId: string; messageIds: string[]; content: string; permissionMode?: ConversationPermissionMode }
) & {
  /** 新对话首条消息的结构化网页批注。 */
  browserComments?: unknown;
  /** 新对话首条消息的网页批注提示词。 */
  browserCommentContent?: string;
  clientUserMessageId?: string;
  displayText?: string;
  collaborationMode?: ConversationCollaborationMode;
  agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude';
  expertMentions?: Array<{ employeeId: string }>;
  skillReferences?: Array<{ id: string }>;
  computerUseRequested?: boolean;
};

export interface StartProjectConversationBody {
  /** 与新会话一起创建关联任务，缺省不创建。 */
  createTask?: boolean;
  /** 首发与后续消息共用选区评论，保留原文与用户问题。 */
  conversationContext?: Record<string, unknown>;
  /** 新对话首条消息的结构化网页批注。 */
  browserComments?: unknown;
  /** 新对话首条消息的网页批注提示词。 */
  browserCommentContent?: string;
  source?: 'code_review' | 'delivery_conflict';
  /** 已接纳的普通会话交付冲突步骤。 */
  deliveryStepId?: string;
  inheritConversationId?: string;
  worktree?: ConversationWorktreeOptions;
  workspaceMode?: 'direct' | 'worktree';
  mode: 'create';
  /** 缺省继承项目；null 明确使用默认。 */
  contextCapacityTokens?: number | null;
  content?: string;
  attachments?: NativeConversationAttachment[];
  permissionMode?: ConversationPermissionMode;
  collaborationMode?: ConversationCollaborationMode;
  serviceTier?: string | null;
  model?: string;
  effort?: string;
  clientUserMessageId?: string;
  agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok' | 'claude';
  goalObjective?: string;
  pluginReferences?: unknown;
  displayText?: string;
  expertMentions?: Array<{ employeeId: string }>;
  skillReferences?: Array<{ id: string }>;
  computerUseRequested?: boolean;
}

export interface TaskConversationAcceptanceReservation {
  /** 项目首发同时创建的稳定任务身份，已有任务入口不使用此字段。 */
  taskId?: string;
  /** 接纳时冻结，命令重放不得重新读取项目默认。 */
  contextCapacityTokens: number | null;
  /** 仅解释冻结值的来源。 */
  contextCapacitySource: import('@zeus/shared').ContextCapacitySource;
  scope: string;
  requestHash: string;
  operationId: string;
  conversationId: string;
  submissionId: string;
}

export type ProjectConversationAcceptanceReservation = TaskConversationAcceptanceReservation;

export type TelegramDispatchPreviewBody = TelegramUpdate;
const telegramNotificationSettingsKey = 'telegram.notificationSettings';
const telegramSecuritySettingsKey = 'telegram.securitySettings';

const telegramRuntimeSummaryLogInterval = 5;
const NON_CODEX_LEGACY_HISTORY_LIMIT = 12;

export interface TelegramRuntimeConfirmation {
  id: string;
  taskId: string;
  projectId: string;
  action: 'run' | 'continue' | 'stop' | 'logs_full' | 'diff';
  createdAt: string;
  expiresAt: number;
  affectsTaskStatus: boolean;
  execute: () => Promise<string>;
}

/** 创建 Zeus 本地服务实例；监听动作由 Electron Main 决定。 */
export async function createLocalServer(options: CreateLocalServerOptions): Promise<FastifyInstance> {
  if (!options.readOnlyValidation) activateHeavyWorkerJobs();
  else await closeHeavyWorkerJobs();
  const startupStartedAt = performance.now();
  const traceStartup = (stage: string): void => {
    if (process.env.ZEUS_STARTUP_TIMING !== '1') return;
    console.info(`[Zeus startup] ${stage} ${Math.round(performance.now() - startupStartedAt)}ms`);
  };
  // 首次资料识别不启动 Provider，也不读取其他应用的账号。
  const newDatabase = !options.readOnlyValidation && !existsSync(options.dbPath);
  const db = await createZeusDatabase(options.dbPath, { readOnlyValidation: options.readOnlyValidation });
  traceStartup('database_ready');
  try {
    const server = await createLocalServerWithDatabase(options, db, traceStartup, newDatabase);
    traceStartup('local_server_created');
    return server;
  } catch (error) {
    try {
      db.discardAndClose();
    } catch (closeError) {
      throw new AggregateError([error, closeError], 'Zeus local-server 启动与数据库回滚关闭同时失败。');
    }
    throw error;
  }
}

async function createLocalServerWithDatabase(options: CreateLocalServerOptions, db: ZeusDatabase, traceStartup: (stage: string) => void, newDatabase: boolean): Promise<FastifyInstance> {
  const now = () => new Date();
  const readOnlyValidation = options.readOnlyValidation;
  const dataLayout = options.dataLayout ?? createZeusDataLayoutForDatabase(options.dbPath);
  /** Copilot SDK 使用专属历史目录；账户及进程只在用户操作时启动。 */
  const copilotRuntimeManager = new CopilotRuntimeManager(join(dataLayout.root, 'copilot'), dataLayout.root);
  if (resolve(dataLayout.database) !== resolve(options.dbPath)) throw new Error('Zeus 数据路径登记表与数据库路径不一致。');
  if (readOnlyValidation && (resolve(readOnlyValidation.validationRoot) !== resolve(dataLayout.root) || resolve(readOnlyValidation.database.path) !== resolve(options.dbPath))) {
    throw Object.assign(new Error('只读验证描述符与 Local Server 数据路径不一致。'), { code: 'ZEUS_READ_ONLY_VALIDATION_PATH_MISMATCH', statusCode: 503 });
  }
  const taskAttachmentRoot = readOnlyValidation ? undefined : prepareTaskAttachmentRoot(options.taskAttachmentRoot ?? dataLayout.taskAttachments);
  const attachmentRepair = readOnlyValidation ? { repairedAttachmentCount: 0, repairedTaskCount: 0, repairedPathCount: 0, repairedFieldCount: 0 } : repairTaskAttachmentReferences(db, taskAttachmentRoot, options.dbPath);
  if (attachmentRepair.repairedAttachmentCount > 0) {
    await db.save();
    console.info(
      `Zeus 已修复 ${attachmentRepair.repairedTaskCount} 个历史任务中的 ${attachmentRepair.repairedAttachmentCount} 个附件引用（路径 ${attachmentRepair.repairedPathCount} 个，字段归属 ${attachmentRepair.repairedFieldCount} 个）。`,
    );
  }
  traceStartup('attachments_repaired');
  const projects = new ProjectRepository(db);
  const projectRepositories = new ProjectRepositoryRegistrationRepository(db);
  const projectSharedPaths = new ProjectSharedPathRepository(db);
  const tasks = new TaskRepository(db);
  const taskBoards = new TaskBoardRepository(db);
  const taskEnvironments = new TaskEnvironmentRepository(db);
  const taskWorkspaces = new TaskWorkspaceRepository(db);
  const taskConversationExecutionContextPromises = new Map<string, Promise<{ projectLocalPath: string; writableRoots: string[] } | null>>();
  const taskConversationReopenInProgressIds = new Set<string>();
  const taskIntegrations = new TaskIntegrationRepository(db);
  const taskIntegrationAttempts = new TaskIntegrationAttemptRepository(db);
  const taskConflictAiOperations = new Map<string, { conversationId: string; submissionId: string; running: boolean; finalizing: boolean }>();
  const taskEvents = new TaskEventRepository(db);
  const taskStages = new TaskStageRepository(db, () => now().toISOString());
  const taskEventFileProjectionOutbox = new TaskEventFileProjectionRepository(db);
  const taskTemplates = new TaskTemplateRepository(db);
  const settingsIdentityCatalog = {
    hasProjectId: (projectId: string) => Boolean(projects.getById(projectId)),
    hasTaskTemplateId: (templateId: string) => Boolean(taskTemplates.getById(templateId)),
  };
  const runtimeSessions = new RuntimeSessionRepository(db);
  const commandDefinitions = new CommandDefinitionRepository(db);
  // 仅正常启动安装内置能力；只读验证副本不得修改用户命令。
  if (!readOnlyValidation) {
    installBuiltinWechatCommands(db);
    installBuiltinReleaseCommand(db, projects, options.projectRoot ?? process.cwd());
  }
  const commandRuns = new CommandRunRepository(db);
  const commandArtifacts = new CommandArtifactRepository(db);
  const artifactStore = new ArtifactStore(db, join(dataLayout.artifactsDirectory, 'content-addressed'), () => now().toISOString(), { writeFaultReporter: db });
  /** 网页和视频产物共用分层布局的独立目录，旧布局的资料根包含其他应用数据。 */
  const htmlArtifactsDirectory = dataLayout.kind === 'layered' ? dataLayout.artifactsDirectory : undefined;
  const projectionDatabases = new ProjectionDatabaseRuntimeManager({
    source: db,
    directory: join(dataLayout.dataDirectory, 'projections'),
    sourceDatabaseIdentity: resolve(options.dbPath),
    now: () => now().toISOString(),
  });
  if (!readOnlyValidation) await projectionDatabases.start();
  const terminalEvents = new TerminalEventRepository(db);
  const settings = new SettingRepository(db);
  const auditLogs = new AuditLogRepository(db);
  const conversations = new ConversationRepository(db);
  const conversationExperts = new ConversationExpertRepository(db);
  const digitalEmployees = new DigitalEmployeeRepository(db);
  const conversationGoals = new ConversationGoalRepository(db);
  const codexUsageLedger = new CodexUsageLedgerRepository(db);
  const codexLegacyImports = new CodexLegacyImportRepository(db);
  const conversationTurns = new ConversationTurnRepository(db);
  const conversationProviderItems = new ConversationProviderItemRepository(db);
  const conversationResources = new ConversationResourceRepository(db);
  const turnChangeSets = new TurnChangeSetRepository(db, artifactStore);
  const turnChangeFiles = new TurnChangeFileRepository(db, artifactStore);
  const conversationSubmissions = new ConversationSubmissionRepository(db);
  const conversationExecution = new ConversationExecutionRepository(db);
  const conversationSnapshotV2 = new ConversationSnapshotV2Repository(db, artifactStore);
  /** 完成事件可早于宿主命名服务装配，首发启用时会补查完成回合。 */
  // eslint-disable-next-line prefer-const
  let conversationTitles: ReturnType<typeof createConversationTitleGeneration> | undefined;
  /** 实时事件只读取单条来源别名，不重新装载会话历史。 */
  const conversationTranscripts = new ConversationTranscriptRepository(db);
  const conversationSyncEvents = new ConversationSyncEventRepository(db);
  const longTermMemories = new LongTermMemoryRepository(db);
  const conversationRequests = new ConversationServerRequestRepository(db);
  const executionHostHandoffs = new ExecutionHostHandoffRepository(db);
  const executionHostWork = new ExecutionHostWorkRepository(db);
  const conversationPlanActions = new ConversationPlanActionRepository(db);
  /** 仅保存执行归属与控制权，不复制会话、目标或进程记录。 */
  const conversationRuntime = new ConversationRuntimeRepository(db);
  const conversationProviderSyncCheckpoints = new ConversationProviderSyncCheckpointRepository(db);
  const providerEventReceipts = new ProviderEventReceiptRepository(db);
  const commandDeliveries = new CommandDeliveryRepository(db);
  const pluginRepository = new PluginRepository(db);
  const agentCapabilitySnapshots = new AgentCapabilitySnapshotRepository(db);
  if (!readOnlyValidation) commandDeliveries.sealUnreceiptedProviderWritesAsUnknown(new Date().toISOString());
  const conversationCommands = new ConversationCommandApplication({ db, deliveries: commandDeliveries, redactSensitiveText, now: () => new Date() });
  const conversationDispatchCommands = new ConversationDispatchCommandApplication({ db, deliveries: commandDeliveries, artifacts: artifactStore, redactSensitiveText, now: () => new Date() });
  const conversationStartCommands = new ConversationStartCommandApplication({ db, deliveries: commandDeliveries, artifacts: artifactStore, redactSensitiveText, now: () => new Date() });
  const conversationQueueCoreMutations = new ConversationQueueCoreMutationApplication({
    commandDeliveries,
    submissions: conversationSubmissions,
    execution: conversationExecution,
    requests: conversationRequests,
    now: () => now().toISOString(),
    snapshot: (conversationId) => {
      const conversation = conversations.getById(conversationId);
      if (!conversation) throw new Error(`Zeus conversation not found: ${conversationId}`);
      return toNativeQueueApiSnapshot(conversation);
    },
  });
  const workManagementCommands = new WorkManagementCommandApplication({ db, deliveries: commandDeliveries, redactSensitiveText, now: () => new Date() });
  const runtimeSessionCommands = new RuntimeSessionCommandApplication({ db, deliveries: commandDeliveries, redactSensitiveText, now: () => new Date() });
  const gitCommands = new GitCommandApplication({ db, deliveries: commandDeliveries, artifacts: artifactStore, redactSensitiveText, now: () => new Date() });
  const workspaceGitCommands = new WorkspaceGitCommandApplication({ db, deliveries: commandDeliveries, artifacts: artifactStore, redactSensitiveText, now: () => new Date() });
  const integrationCommands = new IntegrationCommandApplication({ db, deliveries: commandDeliveries, artifacts: artifactStore, redactSensitiveText, now: () => new Date() });
  const settingsCommands = new SettingsCommandApplication({ db, deliveries: commandDeliveries, artifacts: artifactStore, redactSensitiveText, now: () => new Date() });
  const telegramCommands = new TelegramCommandApplication({ db, deliveries: commandDeliveries, redactSensitiveText, now: () => new Date() });
  const executionHostStopCommands = new ExecutionHostStopCommandApplication({ db, deliveries: commandDeliveries, redactSensitiveText, now: () => new Date() });
  const runtimeEphemeralCapabilities = new RuntimeEphemeralCapabilityService({ nowMs: () => Date.now() });
  const idempotencyRequests = new IdempotencyRequestRepository(db);
  const gitSnapshots = new GitSnapshotRepository(db);
  const portableContexts = new ManagedPortableContextStore(conversationExecution, artifactStore, undefined, dataLayout.portableHistory);
  const conversationExecutionCoordinator = new ConversationExecutionCoordinator({
    db,
    execution: conversationExecution,
    submissions: conversationSubmissions,
    portableContexts,
    commandDeliveries,
    now: () => now().toISOString(),
    publishCompactionProgress: (conversationId, submissionId) => publishNativeConversationEvent('conversation.queue.changed', { conversationId, submissionId, queueDispatchRequested: false }),
    assertDispatchAllowed: (conversationId, leasedConversationIds) => {
      const relation = conversationRuntime.getSubagent(conversationId);
      if (!relation) return;
      const activeChildren = conversationRuntime
        .listSubagents(relation.rootId)
        .filter((child) => child.conversationId !== conversationId && (leasedConversationIds.includes(child.conversationId) || conversationTurns.getLatestActiveByConversation(child.conversationId)));
      if (activeChildren.length >= 4) throw Object.assign(new Error('整棵会话树最多同时运行四个子代理；本次输入保留在队列，等待已有子任务结束后继续。'), { code: 'ZEUS_SUBAGENT_CONCURRENCY_LIMIT' });
    },
    beforeRouteSwitch: async ({ conversationId, nativeSessionId, runtimeKind }) => {
      const goal = conversationGoals.get(conversationId);
      const previous = conversationRuntime.getGoalControl(conversationId);
      if (!goal || previous?.source === 'handoff' || !nativeSessionId) return;
      if (runtimeKind === 'codex' && goal.status === 'active') await codexNativeCoordinator.pauseGoalForHandoff({ conversationId, threadId: nativeSessionId });
      // 已排队的旧控制器续跑不能在新模型接管后重新切回旧路由。
      for (const submission of conversationSubmissions.listQueueByConversation(conversationId)) {
        if (submission.idempotencyKey.startsWith('goal-continuation-') && submission.status === 'queued' && !submission.providerTurnId)
          conversationSubmissions.updateStatus(submission.id, 'cancelled', { resolvedAt: now().toISOString(), updatedAt: now().toISOString() });
      }
      // Pi 不拥有独立的 Provider 续跑循环，改变归属立即阻止下一次目标提交。
      conversationRuntime.setGoalControl({
        ...previous,
        conversationId,
        source: 'handoff',
        nativeSessionId,
        resumeAfterSwitch: goal.status === 'active',
        usageComplete: previous?.usageComplete ?? true,
        accountedTurnId: previous?.accountedTurnId ?? null,
      });
      await db.save();
    },
  });
  let dispatchUnifiedConversationQueueHead: ((conversationId: string) => Promise<void>) | null = null;
  let dispatchQueuedExpertRound: ((submissionId: string) => Promise<void>) | null = null;
  /** 独立工作服务就绪后，显式续跑在再次写入 Provider 前恢复工作账本。 */
  let resumeFailedAgentWork: ((submission: ZeusConversationSubmissionRecord) => Promise<void>) | null = null;
  const conversationToolResults = new ManagedConversationToolResultStore(dataLayout.conversationToolResults, conversationExecution, artifactStore);
  /** 来源身份与原文读取共用产品持久记录，模型不接触本机日志路径。 */
  const conversationSources = new ConversationSourceContextReader(conversations, conversationSubmissions, conversationProviderItems, conversationSnapshotV2);
  if (!readOnlyValidation) conversationExecution.setDispatchEnabled(false);
  if (!readOnlyValidation) await db.save();
  const executionHostAppVersion = (typeof options.currentAppVersion === 'function' ? options.currentAppVersion() : options.currentAppVersion)?.trim() || '0.0.0';
  const executionHostInstanceId = options.executionHost?.instanceId ?? `embedded-${process.pid}`;
  const executionHostHandoffRecovery = readOnlyValidation
    ? { outcome: 'none' as const }
    : executionHostHandoffs.recoverPrepared({
        claimingInstanceId: executionHostInstanceId,
        claimingAppVersion: executionHostAppVersion,
        restoredAt: new Date().toISOString(),
      });
  const executionHostDispatchMayResume = !readOnlyValidation && executionHostHandoffRecovery.outcome !== 'recovery_required';
  const server = Fastify({ logger: false });
  const apiPerformance = new LocalApiPerformanceCollector();
  const executionHostMutationFence = new ExecutionHostMutationAdmissionFence(readOnlyValidation || executionHostDispatchMayResume ? 'open' : 'recovery_required');
  server.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/api/')) apiPerformance.begin(request, reply);
  });
  executionHostMutationFence.install(server);
  server.addHook('onSend', async (request, reply, payload) => {
    if (request.url.startsWith('/api/')) apiPerformance.capturePayload(request, reply, payload);
    return payload;
  });
  server.addHook('onResponse', async (request, reply) => {
    if (request.url.startsWith('/api/')) apiPerformance.finish(request, reply);
  });
  let closeLocalServerResources: (() => Promise<void>) | null = null;
  let removeStorageWriteFaultListener: (() => void) | null = null;
  server.addHook('onClose', async () => {
    apiPerformance.close();
    if (closeLocalServerResources) await closeLocalServerResources();
    else await db.close();
  });
  try {
    await server.register(websocketPlugin);
  } catch (error) {
    try {
      await server.close();
    } catch (closeError) {
      throw new AggregateError([error, closeError], 'Zeus local-server 初始化与数据库关闭同时失败。');
    }
    throw error;
  }
  traceStartup('fastify_initialized');
  const projectRoot = options.projectRoot ?? process.cwd();
  const readGitStatus = async (cwd: string): Promise<GitStatusSummary> => (await runGitStatusHeavyJob(cwd)).status;
  const readGitDiff = async (cwd: string): Promise<GitDiffSummary> => (await runGitDiffHeavyJob(cwd)).diff;
  const releaseEnvironment = process.env;
  const releaseUpdateManifestUrl = resolveReleaseUpdateManifestUrl(options.releaseUpdateManifestUrl, Boolean(options.allowUntrustedReleaseUpdateTest));
  const telegramRuntimeConfirmations = new Map<string, TelegramRuntimeConfirmation>();
  const telegramRuntimeSummarySentLogCounts = new Map<string, Set<number>>();
  const telegramCommandRunMessages = new Map<string, { chatId: number; messageId?: number }>();
  const telegramCommandRunLogCounts = new Map<string, number>();
  const eventSubscribers = new Set<ConversationRealtimeSocket>();
  /** IM 复用现有提交后事件；未启用连接时监听回调只作常量时间判断。 */
  let imRealtimeObserver: ((event: ZeusRealtimeEvent) => void) | undefined;
  /** 本机领域订阅者在同一提交后事件流内处理失效和交付唤醒。 */
  const realtimeObservers = new Set<(event: ZeusRealtimeEvent) => void>();
  const nativeLocalEventGenerationId = `zeus-local-${randomUUID()}`;
  const conversationEventFlow = new ConversationEventFlowControl();
  const realtimeSubscriberHighWaterBytes = conversationEventFlowBudgets.websocket.maximumBufferedBytes;
  // Provider 恢复、后台用量刷新和命令路由都可能在后续初始化阶段发布会话事件。
  // 同步协议必须先于这些发布者建立，避免异步回调命中尚未初始化的词法绑定。
  const conversationSyncProtocol = new ConversationSyncProtocol({
    db,
    repository: conversationSyncEvents,
    broadcast: broadcastRealtimeEvent,
    now,
    flowControl: conversationEventFlow,
  });
  /** 位置重编号与其耐久通知共用事务；同步协议在提交成功后才广播。 */
  conversationTranscripts.onPlacementChanged((conversationId, orderEpoch, revision) => {
    const conversation = conversations.getRecordById(conversationId);
    if (!conversation) return;
    conversationSyncProtocol.append({
      conversationId,
      type: 'conversation.transcript.placement.changed',
      payload: {
        projectId: conversation.projectId,
        conversationId,
        orderEpoch,
        revision,
        entityRevision: revision,
      },
    });
  });
  // provider 可能以字符级频率发送增量；只在本地推送层合并同一 item，完成态仍是强制边界。
  const nativeDeltaCoalesceMs = 40;
  const pendingNativeCoalescibleEvents = new Map<string, { type: string; payload: Record<string, unknown>; byteLength: number }>();
  let pendingNativeCoalescibleBytes = 0;
  let nativeDeltaFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let nativeEventSaveTimer: ReturnType<typeof setTimeout> | null = null;
  const nativeIdempotentInFlight = new Map<string, { requestHash: string; promise: Promise<{ statusCode: number; body: unknown }> }>();
  const telegramConfirmationTtlMs = 10 * 60 * 1000;
  const appShellSettingsKey = 'app.shell.settings';
  const codexAccountFingerprintSaltKey = 'codex.usage.account_fingerprint_salt';
  const conversationResourceBackfillSettingKey = 'conversation.resource_backfill';
  /** 升级时修正从任务推送历史正文误登记的会话链接。 */
  const conversationResourceBackfillRevision = 'task_push_visible_resource_links';
  const localLogDirectory = dataLayout.localLogs;
  const localConfigPath = options.localConfigPath ?? dataLayout.localConfig;
  // 本地日志目录是设计书明确要求的物理落点；服务启动时创建，避免 UI 只展示一个不存在的路径。
  if (!readOnlyValidation) mkdirSync(localLogDirectory, { recursive: true });
  const taskEventFileProjection = new TaskEventFileProjectionService({
    db,
    outbox: taskEventFileProjectionOutbox,
    events: taskEvents,
    localLogDirectory,
    sanitizeTaskId: sanitizeRuntimeFileName,
    redactSensitiveText,
    now,
  });
  const runtimeSessionDirectory = dataLayout.runtimeSessions;
  let telegramNotificationSettings: TelegramNotificationSettingsSnapshot = normalizeTelegramNotificationSettings(settings.getJson<TelegramNotificationSettingsSnapshot>(telegramNotificationSettingsKey), {
    enabled: true,
    chatIds: options.telegramNotificationChatIds ?? options.telegramAllowedUserIds ?? [],
    silentMode: false,
  });
  let telegramSecuritySettings: TelegramSecuritySettingsSnapshot = normalizeTelegramSecuritySettings(settings.getJson<TelegramSecuritySettingsSnapshot>(telegramSecuritySettingsKey), { allowedUserIds: options.telegramAllowedUserIds ?? [] });
  let runtimeSettings: RuntimeSettingsSnapshot = normalizeRuntimeSettings(settings.getJson<RuntimeSettingsSnapshot>(runtimeSettingsKey));
  const runRuntimeLogRetention = async (retentionDays = runtimeSettings.logRetentionDays): Promise<RuntimeLogRetentionResult> => {
    const result = applyRuntimeLogRetention({
      runtimeSessions,
      auditLogs,
      sessionRoot: runtimeSessionDirectory,
      retentionDays,
      now: now(),
    });
    if (result.quarantinedSessionCount > 0) await db.save();
    markRuntimeLogRetentionCommitted(result);
    return result;
  };
  if (!readOnlyValidation) await runRuntimeLogRetention();
  traceStartup('runtime_retention_ready');
  let codexRemoteControlEnabled = settings.getJson<boolean>(codexRemoteControlEnabledSettingKey) === true;
  const persistedAppShellSettings = settings.getJson<
    AppShellSettingsSnapshot & { taskManagementStatusByProject?: Record<string, TaskManagementStatusConfig> } & Partial<
        Record<'taskTableColumnsByProject' | 'taskStatusFilterByProject' | 'taskViewModeByProject' | 'taskPageViewByProject', unknown>
      >
  >(appShellSettingsKey);
  /** 旧项目视图只保留原始证据，不猜测选择一个项目升格为全局偏好。 */
  const legacyTaskViewKeys = ['taskTableColumnsByProject', 'taskStatusFilterByProject', 'taskViewModeByProject', 'taskPageViewByProject'] as const;
  /** 原字段和值逐项归档，后续启动不再读取其生效值。 */
  const legacyTaskViewSettings = Object.fromEntries(legacyTaskViewKeys.filter((key) => Object.hasOwn(persistedAppShellSettings ?? {}, key)).map((key) => [key, persistedAppShellSettings?.[key]]));
  /** 有旧视图字段时需要将统一默认与原始归档共同落库。 */
  const hasLegacyTaskViewSettings = Object.keys(legacyTaskViewSettings).length > 0;
  if (!readOnlyValidation && hasLegacyTaskViewSettings && !settings.getJson('archive.project-task-view-settings')) {
    settings.setJson('archive.project-task-view-settings', { preferences: legacyTaskViewSettings, archivedAt: now().toISOString() });
  }
  let appShellSettings: AppShellSettingsSnapshot = normalizeAppShellSettings(persistedAppShellSettings, localLogDirectory, localConfigPath, settingsIdentityCatalog);
  /** 旧版空偏好没有模型、跟随模式或档位，显式关闭和已选档位按原值保留。 */
  const storedInputSuggestions = persistedAppShellSettings?.inputSuggestions;
  /** 早期空偏好可以缺少推理深度和速度字段。 */
  const useDefaultInputSuggestions =
    storedInputSuggestions == null ||
    (storedInputSuggestions.enabled === false &&
      storedInputSuggestions.modelRef === null &&
      storedInputSuggestions.followConversationModel === undefined &&
      storedInputSuggestions.effort == null &&
      storedInputSuggestions.serviceTier == null);
  if (useDefaultInputSuggestions) appShellSettings.inputSuggestions = defaultInputSuggestionSettings;
  /** 所有网络客户端使用固定回环入口，保存代理配置时立即切换出口。 */
  await initializeNetworkProxyRuntime(normalizeNetworkProxySettings(appShellSettings.networkProxy));
  server.addHook('onClose', closeNetworkProxyRuntime);
  // 只读端点沿用本地 API 的认证；保存仍走既有设置命令，不增加独立写入口。
  server.get('/api/settings/network-proxy', async () => readActiveNetworkProxySettings());
  /** 运行地址只交给已认证的 Main，不写入用户设置，也不允许缓存随机凭据。 */
  server.get('/api/settings/network-proxy/runtime', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { url: (await networkProxyRuntimeEnvironment()).HTTP_PROXY };
  });
  if (newDatabase) appShellSettings.modelSetupStatus = 'pending';
  // 回复完成时直接读取持久开关，启动时将生效的默认值一并保存。
  if (!readOnlyValidation && (newDatabase || useDefaultInputSuggestions)) {
    settings.setJson(appShellSettingsKey, appShellSettings);
    await db.save();
  }
  /** 旧项目状态只在启动时读取一次，统一后归档原配置。 */
  const legacyProjectTaskStatuses = normalizeTaskManagementStatusByProject(persistedAppShellSettings?.taskManagementStatusByProject, appShellSettings.taskManagementStatusTemplate);
  const hasLegacyProjectTaskStatuses = Object.keys(legacyProjectTaskStatuses).length > 0;
  if (hasLegacyProjectTaskStatuses && !readOnlyValidation) {
    /** 保留全局默认角色；旧终态角色优先映射，普通同名状态不合并。 */
    const unified = cloneTaskManagementStatusConfig(appShellSettings.taskManagementStatusTemplate);
    const replacementsByProject: Record<string, Record<string, string>> = {};
    for (const [projectId, config] of Object.entries(legacyProjectTaskStatuses)) {
      const replacements: Record<string, string> = {};
      for (const status of config.statuses) {
        const role = (['completedStatusId', 'cancelledStatusId', 'pushedStatusId', 'defaultStatusId'] as const).find((key) => config.roles[key] === status.id);
        if (role) {
          replacements[status.id] = unified.roles[role];
          continue;
        }
        const existing = unified.statuses.find((candidate) => candidate.id === status.id);
        if (!existing) {
          unified.statuses.push({ ...status });
          replacements[status.id] = status.id;
        } else if (taskManagementStatusDefinitionsEquivalent(existing, status) && !Object.values(unified.roles).includes(status.id)) {
          replacements[status.id] = status.id;
        } else {
          /** 标识冲突按原项目身份生成稳定ID，不按显示名称合并。 */
          const id = `legacy_${createHash('sha256').update(`${projectId}\0${status.id}`).digest('hex').slice(0, 32)}`;
          unified.statuses.push({ ...status, id, label: status.label ?? defaultTaskManagementStatusLabels[appShellSettings.appLanguage][status.id] ?? status.id });
          replacements[status.id] = id;
        }
      }
      replacementsByProject[projectId] = replacements;
    }
    /** 规则修订和事件序号是历史来源身份，不依赖机器时钟猜测。 */
    const automationRevisionIds = db.select<{ id: string }>('SELECT id FROM automation_task_revisions').map((row) => row.id);
    const digitalTeamRunIds = db.select<{ id: string }>('SELECT id FROM digital_team_workflow_runs').map((row) => row.id);
    const taskEventSequenceByProject = Object.fromEntries(
      db
        .select<{ project_id: string; sequence: number }>('SELECT task.project_id, MAX(event.rowid) AS sequence FROM task_events event JOIN tasks task ON task.id = event.task_id GROUP BY task.project_id')
        .map((row) => [row.project_id, row.sequence]),
    );
    db.transaction(() => {
      for (const [projectId, replacements] of Object.entries(replacementsByProject)) {
        const changes = Object.entries(replacements).filter(([from, to]) => from !== to);
        if (changes.length === 0) continue;
        /** 单条CASE按原状态映射，避免互换角色发生连带二次替换；归档任务同样迁移。 */
        const before = db
          .select<{ id: string; management_status: string }>('SELECT id, management_status FROM tasks WHERE project_id = ? AND deleted_at IS NULL', [projectId])
          .filter((task) => replacements[task.management_status] && replacements[task.management_status] !== task.management_status);
        db.execute(`UPDATE tasks SET management_status = CASE management_status ${changes.map(() => 'WHEN ? THEN ?').join(' ')} ELSE management_status END WHERE project_id = ? AND deleted_at IS NULL`, [...changes.flat(), projectId]);
        migrateTaskBoardStatusPositions(db, projectId, replacements);
        for (const task of before) {
          const event = taskEvents.create({
            taskId: task.id,
            eventType: 'task.management_status.migrated',
            title: '项目状态统一为全局状态',
            payload: { from: task.management_status, to: replacements[task.management_status], suppressAutomation: true, source: 'task_status_migration' },
          });
          taskEventFileProjectionOutbox.enqueue(event.taskId, event.id, event.createdAt);
        }
      }
      settings.setJson('archive.project-task-status-settings', {
        configurations: legacyProjectTaskStatuses,
        replacements: replacementsByProject,
        automationRevisionIds,
        digitalTeamRunIds,
        taskEventSequenceByProject,
        migratedAt: now().toISOString(),
      });
      appShellSettings = { ...appShellSettings, taskManagementStatusTemplate: unified };
      settings.setJson(appShellSettingsKey, appShellSettings);
    });
    await db.save();
  }
  if (!readOnlyValidation) {
    /** 已经完成旧迁移的资料也按准确归档纠正，重复启动不再次写入。 */
    const repaired = repairGeneratedTaskManagementStatuses({
      db,
      appShellSettings,
      timestamp: now().toISOString(),
      recordMigration: (task, targetStatus) => {
        /** 记录真实更正，保留原事件并禁止迁移触发自动化工作。 */
        const event = taskEvents.create({
          taskId: task.id,
          eventType: 'task.management_status.migrated',
          title: '纠正内置任务状态迁移副本',
          payload: { from: task.management_status, to: targetStatus, suppressAutomation: true, source: 'task_status_migration' },
        });
        taskEventFileProjectionOutbox.enqueue(event.taskId, event.id, event.createdAt);
      },
    });
    if (repaired) {
      appShellSettings = repaired;
      await db.save();
    }
    /** 待发布只随资料升级引入一次，之后由用户管理。 */
    const awaitingReleaseSeedKey = 'maintenance.task_status.awaiting_release';
    if (!settings.getJson<boolean>(awaitingReleaseSeedKey)) {
      /** 从内置配置取得统一的标识、名称来源和主色。 */
      const awaitingRelease = defaultTaskManagementStatusConfig.statuses.find((status) => status.id === 'awaiting_release')!;
      /** 保留已有状态的相对顺序及其承担的业务角色。 */
      const template = appShellSettings.taskManagementStatusTemplate;
      db.transaction(() => {
        if (!findAwaitingReleaseTaskStatus(template.statuses)) {
          /** 把待发布放在当前配置指定的完成状态之前。 */
          const completedIndex = template.statuses.findIndex((status) => status.id === template.roles.completedStatusId);
          /** 复制状态列表，避免改变之前的设置快照。 */
          const statuses = [...template.statuses];
          statuses.splice(completedIndex, 0, { ...awaitingRelease });
          appShellSettings = { ...appShellSettings, taskManagementStatusTemplate: { ...template, statuses } };
          settings.setJson(appShellSettingsKey, appShellSettings);
        }
        settings.setJson(awaitingReleaseSeedKey, true);
      });
      await db.save();
    }
  }
  if (
    !readOnlyValidation &&
    (hasLegacyProjectTaskStatuses ||
      hasLegacyTaskViewSettings ||
      (persistedAppShellSettings &&
        (JSON.stringify(persistedAppShellSettings.taskTableColumns) !== JSON.stringify(appShellSettings.taskTableColumns) ||
          persistedAppShellSettings.mainLayout !== appShellSettings.mainLayout ||
          JSON.stringify(persistedAppShellSettings.taskTableEnumSortOrders) !== JSON.stringify(appShellSettings.taskTableEnumSortOrders) ||
          JSON.stringify(persistedAppShellSettings.taskManagementStatusTemplate) !== JSON.stringify(appShellSettings.taskManagementStatusTemplate) ||
          persistedAppShellSettings.taskStatusFilter !== appShellSettings.taskStatusFilter ||
          persistedAppShellSettings.taskViewMode !== appShellSettings.taskViewMode ||
          persistedAppShellSettings.taskPageView !== appShellSettings.taskPageView ||
          JSON.stringify(persistedAppShellSettings.taskExpandedIdsByProject) !== JSON.stringify(appShellSettings.taskExpandedIdsByProject))))
  ) {
    // 全局视图归一化后立即落库，旧项目视图只保存在独立归档记录。
    settings.setJson(appShellSettingsKey, appShellSettings);
    await db.save();
  }
  /** 团队模板仍持有原项目身份，状态映射完成后再统一为全局模板。 */
  if (!readOnlyValidation) {
    const archived = settings.getJson<ArchivedProjectTaskStatuses>('archive.project-task-status-settings');
    /** 首次统一后的模板使用已纠正身份，不重新引入已经退役的副本。 */
    const replacements = Object.fromEntries(
      Object.entries(archived?.replacements ?? {}).map(([projectId, mapping]) => [projectId, Object.fromEntries(Object.entries(mapping).map(([from, to]) => [from, archived?.canonicalReplacements?.[to] ?? to]))]),
    );
    if (migrateUnifiedDigitalTeamTemplates(db, replacements)) await db.save();
  }
  traceStartup('settings_ready');
  /** 正常实例统一全局状态；只读验收保留旧冻结历史的状态含义。 */
  function resolveTaskManagementStatusConfigForProject(projectId: string): TaskManagementStatusConfig {
    return (readOnlyValidation ? legacyProjectTaskStatuses[projectId] : undefined) ?? appShellSettings.taskManagementStatusTemplate;
  }

  function isConfiguredTaskManagementStatus(projectId: string, status: unknown): status is TaskManagementStatus {
    return typeof status === 'string' && resolveTaskManagementStatusConfigForProject(projectId).statuses.some((definition) => definition.id === status);
  }

  function taskBoardBranchStatus(taskId: string): string {
    const workspaces = taskWorkspaces.listByTask(taskId);
    if (workspaces.length === 0) return 'not_created';
    if (workspaces.some((workspace) => workspace.state === 'failed')) return 'action_required';
    if (workspaces.some((workspace) => workspace.state === 'ready')) return 'active';
    if (workspaces.some((workspace) => workspace.state === 'reclaimed')) return 'pushed';
    if (workspaces.some((workspace) => workspace.state === 'merged')) return 'merged';
    return 'discarded';
  }

  function taskBoardRunStatus(task: ZeusTaskRecord): TaskAgentRunStatus {
    const latestConversation = conversations
      .listRecordsByProject(task.projectId)
      .filter((conversation) => conversation.taskId === task.id)
      .sort(compareConversationStageUpdatedDesc)[0];
    if (!latestConversation) return 'not_started';
    return conversationChoiceQueries.toChoice(latestConversation).taskRunStatus;
  }

  function taskBoardGroupValues(task: ZeusTaskRecord, property: TaskBoardGroupProperty): string[] {
    if (property === 'managementStatus') return [task.managementStatus];
    if (property === 'priority') return [task.priority || taskBoardEmptyGroupId];
    if (property === 'taskType') return [task.taskType];
    if (property === 'tags') return task.tags.length > 0 ? task.tags : [taskBoardEmptyGroupId];
    if (property === 'parentTask') return [task.parentTaskId ?? taskBoardEmptyGroupId];
    if (property === 'runStatus') return [taskBoardRunStatus(task)];
    if (property === 'branchStatus') return [taskBoardBranchStatus(task.id)];
    return [task.createdFrom || taskBoardEmptyGroupId];
  }

  const secretStore: SecretStore = readOnlyValidation
    ? {
        getSecret: async () => undefined,
        setSecret: async () => {
          throw readOnlyValidationCapabilityError('Keychain 写入');
        },
        deleteSecret: async () => {
          throw readOnlyValidationCapabilityError('Keychain 删除');
        },
      }
    : createPlatformSecretStore({ service: options.keychainService, dataRootPath: dataLayout.root });
  let submitPluginHookContinuation: ((input: { conversationId: string; sourceTurnId: string | null; prompt: string; source?: 'goal' }) => Promise<void>) | null = null;
  const dangerouslyBypassPluginHookTrust = process.argv.includes('--dangerously-bypass-plugin-hook-trust');
  const zeusPluginService = readOnlyValidation
    ? undefined
    : createZeusPluginService({
        bundlesRoot: dataLayout.pluginBundles,
        dataRoot: dataLayout.pluginData,
        runtimeRoot: dataLayout.pluginRuntime,
        codexHome: options.codexHome ?? dataLayout.codexHome,
        repository: pluginRepository,
        secretStore,
        save: () => db.save(),
        now: () => new Date(),
      });
  const zeusConversationPluginRuntime = zeusPluginService
    ? createZeusConversationPluginRuntime({
        service: zeusPluginService,
        dataRoot: dataLayout.pluginData,
        runtimeRoot: dataLayout.pluginRuntime,
        secretStore,
        dangerouslyBypassHookTrust: dangerouslyBypassPluginHookTrust,
        publish: publishNativeConversationEvent,
        requestContinuation: (input) => {
          if (!submitPluginHookContinuation) throw Object.assign(new Error('Plugin Stop Hook 续接宿主尚未完成初始化。'), { code: 'ZEUS_PLUGIN_CONTINUATION_HOST_NOT_READY' });
          return submitPluginHookContinuation(input);
        },
      })
    : undefined;
  const modelConnections = createModelConnectionService({
    /** 按模型合并档位，运行目录缺项时仍可从缓存和随包目录匹配。 */
    readCodexReasoningCatalog() {
      /** 本机 Codex 缓存覆盖随包档位，覆盖范围仅限实际有档位的型号。 */
      const cached = readCodexModelCatalogCache(codexHome ?? null)?.visibleReasoningEfforts;
      /** 从低到高应用同一个型号的来源优先级。 */
      const catalog = new Map([...bundledCodexReasoningCatalog, ...(cached ?? [])]);
      /** 运行目录提供当前型号档位，空档位不清除其他来源的有效清单。 */
      const state = codexAppServerManager.getState();
      if (state.type === 'ready') {
        for (const model of state.capabilities.models) {
          if (!model.supportedReasoningEfforts.length) continue;
          catalog.set(model.model, { efforts: model.supportedReasoningEfforts, defaultEffort: model.defaultReasoningEffort ?? null });
        }
      }
      return catalog;
    },
    async onPricingUpdated(connection, catalog) {
      if (readOnlyValidation) return;
      const affected = db.transaction(() => backfillConnectionPrices(connection, catalog, { ledger: codexUsageLedger, conversations, now: now().toISOString() }));
      await db.save();
      publishRealtimeEvent('usage.changed', { providerId: `api:${connection.id}`, scope: 'pricing', updatedAt: now().toISOString() });
      for (const conversationId of affected) publishRealtimeEvent('codex.usage.changed', { providerId: `api:${connection.id}`, conversationId, updatedAt: now().toISOString() });
    },
    onKiloUsageUpdated(connection) {
      publishRealtimeEvent('usage.changed', { providerId: `api:${connection.id}`, scope: 'kilo', updatedAt: now().toISOString() });
    },
    settings,
    secretStore,
    save: () => db.save(),
    now: () => now().toISOString(),
  });
  const contextDispatchAudit = createContextDispatchAuditPort({
    append: (input) => auditLogs.append(input),
    commit: () => db.save(),
    now,
  });
  const contextDispatch = new ContextDispatchApplicationService({
    memory: longTermMemories,
    now,
    audit: contextDispatchAudit,
    /** 全局规则真源目录：所有 Provider 派发都从这里注入全局规则。 */
    agentRulesDirectory: dataLayout.agentRules,
  });
  type DispatchModelBudget = {
    contextWindowTokens: number;
    reservedOutputTokens: number;
    contextWindowSource: string;
    reservedOutputSource: string;
    checkedAt: string | null;
  };
  let resolveCodexDispatchModelBudget: ((modelId: string, providerGenerationId: string | null) => DispatchModelBudget | null) | null = null;

  function requireCodexDispatchModelBudget(modelId: string, providerGenerationId: string | null): DispatchModelBudget {
    const budget = resolveCodexDispatchModelBudget?.(modelId, providerGenerationId) ?? null;
    if (!budget) throw nativeApiError('ZEUS_CONTEXT_MODEL_WINDOW_UNAVAILABLE', 'Codex 当前运行世代没有可核验的模型窗口；消息尚未发送。请先重新连接 Codex，再逐条重试。');
    return budget;
  }

  /** 按项目原目录读取任务文档；任务工作目录继续由执行上下文管理。 */
  async function compileProviderDispatchContext(input: ProviderDispatchContextCompilerInput): Promise<ContextDispatchEnvelope> {
    const project = projects.getById(input.projectId);
    if (!project) throw nativeApiError('ZEUS_CONTEXT_PROJECT_NOT_FOUND', '上下文编译找不到目标项目，已拒绝 Provider 派发。');
    const task = input.taskId ? tasks.getById(input.taskId) : undefined;
    if (input.taskId && !task) throw nativeApiError('ZEUS_CONTEXT_TASK_NOT_FOUND', '上下文编译找不到目标任务，已拒绝 Provider 派发。');
    if (task && task.projectId !== project.id) throw nativeApiError('ZEUS_CONTEXT_TASK_PROJECT_MISMATCH', '上下文任务与项目不一致，已拒绝 Provider 派发。');

    const configuredConnection = input.modelSourceId && input.modelSourceId !== 'codex' && input.modelSourceId !== 'copilot' ? modelConnections.listMetadata().find((connection) => connection.id === input.modelSourceId) : undefined;
    const configuredModel = configuredConnection?.models.find((model) => model.id === input.modelId);
    if (configuredConnection && !configuredModel) throw nativeApiError('ZEUS_CONTEXT_MODEL_NOT_FOUND', '上下文编译找不到已冻结的模型配置，已拒绝 Provider 派发。');
    if (configuredModel) {
      // 模型连接一律由 Zeus 内核执行；把它当 Codex 订阅模型派发属于路由错误，必须在派发前拒绝。
      if (input.provider === 'codex') throw nativeApiError('ZEUS_CONTEXT_RUNTIME_MODEL_MISMATCH', '上下文模型配置与真实运行适配器不一致，已拒绝 Provider 派发。');
    }

    const budget: DispatchModelBudget | null = configuredModel
      ? {
          contextWindowTokens: configuredModel.contextWindow,
          reservedOutputTokens: configuredModel.maxTokens,
          contextWindowSource: `model_connection:${configuredConnection!.id}:${configuredConnection!.updatedAt}`,
          reservedOutputSource: `model_connection:${configuredConnection!.id}:${configuredConnection!.updatedAt}`,
          checkedAt: configuredConnection!.updatedAt,
        }
      : input.provider === 'copilot'
        ? (() => {
            const model = copilotRuntimeManager.readModels().find((candidate) => candidate.id === input.modelId);
            if (!copilotRuntimeManager.readAccount()?.authenticated || !model || model.policy?.state === 'disabled' || model.policy?.state === 'unconfigured') return null;
            const contextWindowTokens = model.capabilities.limits.max_context_window_tokens;
            const officialOutputLimit = model.capabilities.limits.max_output_tokens;
            const reservedOutputTokens = officialOutputLimit ?? Math.min(8_192, Math.ceil(contextWindowTokens * 0.05));
            return {
              contextWindowTokens,
              reservedOutputTokens,
              contextWindowSource: 'copilot_sdk_model_catalog',
              reservedOutputSource: officialOutputLimit ? 'copilot_sdk_model_catalog' : 'zeus_fallback_5_percent_max_8192',
              checkedAt: copilotRuntimeManager.readAccount()?.checkedAt ?? null,
            };
          })()
        : input.provider === 'codex'
          ? requireCodexDispatchModelBudget(input.modelId, input.providerGenerationId)
          : input.modelSourceId === null
            ? {
                contextWindowTokens: 256_000,
                reservedOutputTokens: 8_192,
                contextWindowSource: `${piSdkBinaryVersion}_runtime_fallback_256000`,
                reservedOutputSource: `${piSdkBinaryVersion}_runtime_fallback_8192`,
                checkedAt: null,
              }
            : null;
    if (!budget) throw nativeApiError('ZEUS_CONTEXT_MODEL_WINDOW_UNAVAILABLE', 'Provider 没有可核验的上下文窗口，已拒绝注入未受预算约束的上下文。');
    if (!Number.isSafeInteger(input.fixedRequestUtf8Bytes) || input.fixedRequestUtf8Bytes < 0 || !Number.isSafeInteger(input.providerBootstrapUtf8Bytes) || input.providerBootstrapUtf8Bytes < 0) {
      throw nativeApiError('ZEUS_CONTEXT_INPUT_SIZE_INVALID', 'Provider 待发请求或启动前缀规模无效，已拒绝上下文编译。');
    }
    if (input.providerHistoryOverride && (!Number.isSafeInteger(input.providerHistoryOverride.tokens) || input.providerHistoryOverride.tokens < 0 || !input.providerHistoryOverride.source.trim())) {
      throw nativeApiError('ZEUS_CONTEXT_HISTORY_BASELINE_INVALID', 'Provider 历史基线覆盖值无效，已拒绝上下文编译。');
    }
    /** 排队后再次核验已冻结的目标；能力变化时停止，不静默降档。 */
    const capacitySubmission = conversationSubmissions.getById(input.submissionId);
    const capacitySnapshot = capacitySubmission?.executionSnapshotId ? conversationExecution.getExecutionSnapshot(capacitySubmission.executionSnapshotId) : undefined;
    const contextCapacityTokens = capacitySnapshot ? ((JSON.parse(capacitySnapshot.contextCapacityJson)?.contextCapacityTokens as number | null) ?? null) : (conversations.getById(input.conversationId)?.contextCapacityTokens ?? null);
    validateNativeContextCapacity(contextCapacityTokens, input.modelSourceId, input.modelId, input.provider);
    const latestRequest = input.providerHistoryMode === 'latest' && !input.providerHistoryOverride ? conversationExecution.usageSnapshot(input.conversationId).latestModelRequest : null;
    const latestTotalTokens = latestRequest?.totalTokens;
    const historyBaselineTokens =
      input.providerHistoryOverride?.tokens ?? (typeof latestTotalTokens === 'number' && Number.isSafeInteger(latestTotalTokens) && latestTotalTokens >= 0 ? latestTotalTokens : Math.ceil(input.providerBootstrapUtf8Bytes / 4));
    const historyBaselineSource =
      input.providerHistoryOverride?.source ??
      (typeof latestTotalTokens === 'number' && Number.isSafeInteger(latestTotalTokens) && latestTotalTokens >= 0 ? `latest_model_request:${latestRequest!.id}:${latestRequest!.requestSequence}` : 'provider_bootstrap_known_prefix');
    const fixedInputTokens = Math.ceil(input.fixedRequestUtf8Bytes / 4);
    const estimateSafetyMarginTokens = Math.min(8_192, Math.max(2_048, Math.ceil(budget.contextWindowTokens * 0.02)));
    const requestBudgetTokens = budget.contextWindowTokens - budget.reservedOutputTokens;
    // Provider 历史可能在本轮由原生机制压缩；估算超窗时只把可选编译预算压到零，不抢先阻断 Provider 核心请求。
    const currentInputTokens = Math.min(requestBudgetTokens, historyBaselineTokens + fixedInputTokens + estimateSafetyMarginTokens);
    const preflightTokenCount: ContextDispatchEnvelope['provider']['preflightTokenCount'] = {
      state: 'unavailable',
      exact: false,
      source: null,
      checkedAt: budget.checkedAt,
      reason:
        input.provider === 'codex'
          ? '当前 Codex app-server 没有请求前 token-count RPC；只能使用请求后的真实 usage 通知。'
          : input.provider === 'copilot'
            ? 'Copilot SDK 未提供发送前完整请求的精确 token-count；只使用运行后的真实 usage。'
            : `${piSdkBinaryVersion} 没有对完整待发请求进行精确预检计数的公共端口；运行后的 usage 不能替代预检。`,
    };
    const envelope = await contextDispatch.compileForDispatch({
      project: { id: project.id, localPath: project.localPath },
      task: task ? { id: task.id, code: task.taskCode } : null,
      provider: {
        id: input.provider === 'codex' ? 'codex' : input.provider === 'copilot' ? 'copilot' : `pi:${input.modelSourceId ?? 'custom'}`,
        modelId: input.modelId,
        contextWindowTokens: budget.contextWindowTokens,
        reservedOutputTokens: budget.reservedOutputTokens,
        currentInputTokens,
        contextCapacityTokens,
        requestAccounting: {
          historyBaselineTokens,
          historyBaselineSource,
          fixedInputTokens,
          estimateSafetyMarginTokens,
        },
        capabilities: { applicationContext: true, untrustedContext: true, portableContext: true },
        preflightTokenCount,
      },
      operationRisk: input.operationRisk,
      sourceWatermarks: {
        'project.record': project.updatedAt,
        'task.record': task?.updatedAt ?? 'not_applicable',
        'provider.runtime_generation': input.providerGenerationId ?? 'unavailable',
        'provider.model_window_source': budget.contextWindowSource,
        'provider.reserved_output_source': budget.reservedOutputSource,
        'provider.history_baseline_tokens': historyBaselineTokens,
        'provider.history_baseline_source': historyBaselineSource,
        'provider.fixed_input_tokens': fixedInputTokens,
        'provider.estimate_safety_margin_tokens': estimateSafetyMarginTokens,
        'provider.current_input_count': currentInputTokens,
        'provider.current_input_counter': 'zeus-utf8-quarter-estimate-v1',
      },
      auditIdentity: {
        actorType: 'zeus_dispatch',
        actorRef: input.provider,
        conversationId: input.conversationId,
        submissionId: input.submissionId,
      },
    });
    const compiledAt = now().toISOString();
    const accounting = envelope.provider.requestAccounting;
    if (accounting) {
      const segment = conversationExecution.provisionalSegment(input.conversationId) ?? conversationExecution.currentSegment(input.conversationId);
      conversationExecution.appendConfigEvidence({
        conversationId: input.conversationId,
        submissionId: input.submissionId,
        segmentId: segment?.id ?? null,
        layer: 'adapter_serialized',
        configuration: {
          kind: 'context_request_estimate',
          providerId: envelope.provider.id,
          modelId: envelope.provider.modelId,
          contextWindowTokens: budget.contextWindowTokens,
          reservedOutputTokens: budget.reservedOutputTokens,
        },
        evidence: {
          kind: 'context_request_estimate',
          mode: 'estimate',
          exact: false,
          historyBaselineTokens: accounting.historyBaselineTokens,
          historyBaselineSource: accounting.historyBaselineSource,
          fixedInputTokens: accounting.fixedInputTokens,
          estimateSafetyMarginTokens: accounting.estimateSafetyMarginTokens,
          compilerEnvelopeTokens: accounting.compilerEnvelopeTokens,
          compiledContextTokens: envelope.compiled.usedTokens,
          estimatedHeadroomTokens: accounting.estimatedRequestHeadroomTokens,
          providerHistoryMode: input.providerHistoryMode,
          providerGenerationId: input.providerGenerationId,
          compiledAt,
        },
        observedAt: compiledAt,
      });
      await db.save();
    }
    return envelope;
  }
  const zentaoCredentials = createZentaoCredentialService({
    settings,
    secretStore,
    save: () => db.save(),
    now: () => now().toISOString(),
  });
  const piAgentDirectory = readOnlyValidation ? dataLayout.piConfig : migrateRuntimeDirectory(join(dataLayout.root, 'pi-agent'), dataLayout.piConfig);
  const piSessionDirectory = readOnlyValidation ? dataLayout.piSessions : migrateRuntimeDirectory(join(dataLayout.root, 'pi-sessions'), dataLayout.piSessions);
  if (!readOnlyValidation) {
    /** 真源与投影的一次性保障；内容冲突必须留痕，不允许静默覆盖用户文本。 */
    const globalAgentRules = ensureGlobalAgentRules({
      agentRulesDirectory: dataLayout.agentRules,
      codexHome: options.codexHome ?? dataLayout.codexHome,
      legacyPiAgentDirectory: piAgentDirectory,
    });
    if (globalAgentRules.conflictBackupPath) {
      server.log.warn({ sourcePath: globalAgentRules.sourcePath, backupPath: globalAgentRules.conflictBackupPath }, 'Codex 侧 AGENTS.md 与全局规则真源内容不一致，已备份并更新规则投影');
    }
  }
  /** 原生协调器先建立端口，平台恢复前绑定唯一工作服务。 */
  /** 接纳与恢复使用真实目标身份，能力失效时不静默降档。 */
  function validateNativeContextCapacity(budget: number | null, sourceId: string | null, modelId: string, runtime: 'codex' | ManagedAgentKind): void {
    if (budget === null) return;
    const state = codexAppServerManager.getState();
    const connection = modelConnections.listMetadata().find((entry) => entry.id === sourceId);
    const policy = resolveContextCapacityPolicy(
      state.type === 'ready' ? state.capabilities : null,
      connection,
      modelId,
      runtime,
      runtime === 'copilot' ? (copilotRuntimeManager.readModels().find((model) => model.id === modelId)?.capabilities.limits.max_context_window_tokens ?? null) : null,
    );
    assertContextCapacitySupported(budget, policy.contextWindow);
    if (!policy.choices.includes(budget)) throw nativeApiError('ZEUS_CONTEXT_CAPACITY_UNSUPPORTED', policy.reason);
  }
  let taskWorkTools: TaskWorkToolPort | null = null;
  /** 未完成初始化或停止时禁止工具绕开工作服务。 */
  const nativeWorkTools: TaskWorkToolPort = {
    invoke: (input) => {
      if (!taskWorkTools) throw new Error('工作服务尚未就绪。');
      return taskWorkTools.invoke(input);
    },
  };
  /** Pi 与 Copilot 共用持久会话编排，运行时、账户和目标控制按真实身份创建。 */
  const resolveWorkspaceInstructions = (input: { conversationId: string; projectId: string; cwd: string; environmentId?: string | null }) => {
    const project = projects.getById(input.projectId);
    if (!project) return null;
    const environmentId = input.environmentId ?? conversations.getById(input.conversationId)?.environmentId ?? null;
    return resolveWorkspaceRepositoryInstructions({
      cwd: input.cwd,
      project,
      repositories: projectRepositories.listByProject(input.projectId),
      environmentWorkspaces: environmentId ? taskWorkspaces.listByEnvironment(environmentId) : undefined,
    });
  };
  const createSdkCoordinator = (runtimeKind: ManagedAgentKind) =>
    createPiNativeConversationCoordinator({
      runtimeKind,
      copilotRuntimeManager,
      /** 消息到达时读取已经准备好的资源目录，按真实执行根复用公共登记。 */
      syncItemResources: (item, projectRoot) =>
        syncConversationResources(
          {
            projectId: conversations.getById(item.conversationId)!.projectId,
            projectRoot,
            registeredProjectRoot: projects.getById(conversations.getById(item.conversationId)!.projectId)?.localPath ?? undefined,
            conversationId: item.conversationId,
            turnId: item.turnId,
            item,
            payload: parseJsonObject(item.payloadJson),
            text: item.textContent,
            trustedAttachmentRoots: trustedConversationAttachmentRoots,
            htmlArtifactsDirectory,
            now: item.updatedAt,
          },
          conversationResources,
        ),
      // 延后到实际派发时读取已完成装配的共用恢复入口。
      ensureExecutionContext: (input) => ensureNativeConversationExecutionContext(input),
      resolveWorktreeReadScope: (projectId, cwd) => {
        const project = projects.getById(projectId);
        if (!project) throw nativeApiError('ZEUS_PROJECT_NOT_FOUND', '会话所属项目不存在。');
        return resolveWorktreeReadScope(project, cwd, projectSharedPaths.listByProject(projectId), projectRepositories.listByProject(projectId));
      },
      validateContextCapacity: validateNativeContextCapacity,
      db,
      commandDeliveries,
      conversations,
      turns: conversationTurns,
      providerItems: conversationProviderItems,
      submissions: conversationSubmissions,
      requests: conversationRequests,
      transcripts: conversationTranscripts,
      planActions: conversationPlanActions,
      executeSubagentTool: (input) => conversationOperations.executeSubagentTool(input),
      stopSubagents: (conversationId) => conversationOperations.stopConversationSubagents(conversationId),
      goals: createPiGoalApplication({
        runtimeKind,
        db,
        goals: conversationGoals,
        controls: conversationRuntime,
        conversations,
        submissions: conversationSubmissions,
        turns: conversationTurns,
        requests: conversationRequests,
        plans: conversationPlanActions,
        items: conversationProviderItems,
        enqueue: (input) => {
          if (!submitPluginHookContinuation) throw new Error('目标续跑的提交队列尚未就绪。');
          return submitPluginHookContinuation(input);
        },
        publish: (conversationId) =>
          publishNativeConversationEvent('conversation.goal.updated', {
            conversationId,
            goal: conversationGoals.get(conversationId),
            timeline: conversationGoals.listEvents(conversationId),
            usageComplete: conversationRuntime.getGoalControl(conversationId)?.usageComplete ?? false,
          }),
        now: () => now().toISOString(),
      }),
      modelConnections,
      usageLedger: codexUsageLedger,
      agentDirectory: isAcpAgentKind(runtimeKind) ? dataLayout.root : runtimeKind === 'copilot' ? join(dataLayout.root, 'copilot') : piAgentDirectory,
      portableHistoryDirectory: dataLayout.portableHistory,
      acpOptions: isAcpAgentKind(runtimeKind)
        ? {
            agentRulesDirectory: dataLayout.agentRules,
            portableHistoryDirectory: dataLayout.portableHistory,
            onAccountCatalogChanged: (catalog) => {
              publishRealtimeEvent(`${runtimeKind}.models.changed`, { ready: catalog.status === 'ready' });
              if (runtimeKind !== 'antigravity') return;
              if (catalog.status === 'ready') notifyAntigravityUsageReady();
              else notifyAntigravityUsageChanged();
            },
          }
        : undefined,
      loadSkills: loadConversationSkills,
      processes: createConversationToolProcesses({
        runtime: () => aiRuntimeManager,
        bindings: conversationRuntime,
        sessions: runtimeSessions,
        events: terminalEvents,
        save: () => db.save(),
        scratchRoot: join(runtimeSessionDirectory, 'command-scratch'),
        /** 广域工作区不能递归授权 Zeus 私有树；明确 Skill/附件根另行按当前会话授权。 */
        privateDirectories: [dataLayout.root, ...(options.codexHome ? [options.codexHome] : [])],
        /** 即使显式请求读取，也不允许受限命令获得当前宿主凭据、数据库或浏览器登录状态。 */
        privateRoots: [
          dataLayout.database,
          `${dataLayout.database}-wal`,
          `${dataLayout.database}-shm`,
          `${dataLayout.database}-journal`,
          dataLayout.localConfig,
          dataLayout.rootIdentity,
          dataLayout.conversationAttachmentGrantSecret,
          join(dataLayout.runtimeDirectory, 'secrets'),
          dataLayout.executionHost,
          dataLayout.profileDirectory,
          dataLayout.backupsDirectory,
          dataLayout.localLogs,
          dataLayout.pluginData,
          dataLayout.pluginRuntime,
          dataLayout.piConfig,
          dataLayout.piSessions,
          join(dataLayout.root, 'copilot'),
          join(dataLayout.root, 'grok'),
          ...['auth.json', 'config.toml', 'sessions', 'archived_sessions', 'sqlite', 'logs', 'app-server-daemon'].map((name) => join(options.codexHome ?? dataLayout.codexHome, name)),
        ],
        environment: () => buildRuntimeProcessEnv(),
      }),
      sessionDirectory: runtimeKind === 'copilot' ? join(dataLayout.root, 'copilot', 'sessions') : piSessionDirectory,
      now: () => now().toISOString(),
      publish: publishNativeConversationEvent,
      redactSensitiveText,
      execution: conversationExecution,
      toolResults: conversationToolResults,
      sourceContexts: conversationSources,
      plugins: zeusConversationPluginRuntime,
      browserAutomation: options.browserAutomation
        ? {
            ...options.browserAutomation,
            invoke: (input) => conversationOperations.invokeScopedAutomation(input, options.browserAutomation!),
            endComputerUse: (input) =>
              options.browserAutomation!.endComputerUse?.({ ...input, conversationId: conversationOperations.readAutomationAgentContext(input.conversationId)?.ownerConversationId ?? input.conversationId }) ?? Promise.resolve(),
          }
        : undefined,
      automationAgents: options.browserAutomation ? { invoke: (input) => conversationOperations.invokeAutomationAgentTool(input) } : undefined,
      isOperationHandoff: (conversationId, turnId) => conversationRuntime.isOperationHandoff(conversationId, turnId),
      workTools: nativeWorkTools,
      auditNativeTool: async (event) => {
        auditLogs.append({
          actorType: 'zeus_native_tool',
          actorRef: event.threadId,
          action: `native_tool.${event.phase}`,
          resourceType: 'conversation',
          resourceId: event.conversationId,
          payload: { ...event },
          createdAt: now().toISOString(),
        });
        await db.save();
      },
      /** agy 原生加载项目与 Zeus 规则，额外资料仍需可核验的 ACP 模型窗口。 */
      compileDispatchContext: isAcpAgentKind(runtimeKind) ? undefined : compileProviderDispatchContext,
      resolveWorkspaceInstructions,
    });
  const piNativeCoordinator = readOnlyValidation ? createReadOnlyValidationPiCoordinator(() => now().toISOString()) : createSdkCoordinator('pi');
  const copilotNativeCoordinator = readOnlyValidation ? createReadOnlyValidationPiCoordinator(() => now().toISOString()) : createSdkCoordinator('copilot');
  /** Antigravity 使用自己的 ACP 进程和独立的消息派发身份。 */
  const antigravityNativeCoordinator = readOnlyValidation ? createReadOnlyValidationPiCoordinator(() => now().toISOString()) : createSdkCoordinator('antigravity');
  const grokNativeCoordinator = readOnlyValidation ? createReadOnlyValidationPiCoordinator(() => now().toISOString()) : createSdkCoordinator('grok');
  /** 托管会话的派发和停止均使用原始运行类型。 */
  const managedCoordinatorFor = (kind: ManagedAgentKind) => (kind === 'grok' ? grokNativeCoordinator : kind === 'antigravity' ? antigravityNativeCoordinator : kind === 'copilot' ? copilotNativeCoordinator : piNativeCoordinator);
  const repairedPiConversationIdentityCount = piNativeCoordinator.repairPersistedConversationIdentities();
  const repairedPiAgentMessageProjectionCount = piNativeCoordinator.repairPersistedAgentMessageProjections();
  if (repairedPiConversationIdentityCount > 0 || repairedPiAgentMessageProjectionCount > 0) await db.save();
  const providerRuntimeRecovery = new ProviderRuntimeRecoveryApplicationService({
    commandDeliveries,
    provider: 'pi',
    readHealth: () => piNativeCoordinator.runtimeHealth(),
    recover: () => piNativeCoordinator.recoverRuntime(),
    now: () => now().toISOString(),
  });
  /** Copilot 恢复复用同一条 Outbox 接纳和结果未知保护。 */
  const copilotRuntimeRecovery = new ProviderRuntimeRecoveryApplicationService({
    commandDeliveries,
    provider: 'copilot',
    readHealth: () => copilotNativeCoordinator.runtimeHealth(),
    recover: () => copilotNativeCoordinator.recoverRuntime(),
    now: () => now().toISOString(),
  });
  registerProviderRuntimeControlApi({
    server,
    readCodexHealth: () => readCodexProviderRuntimeHealth(codexAppServerManager, () => now().toISOString()),
    readPiHealth: () => piNativeCoordinator.runtimeHealth(),
    readCopilotHealth: () => copilotNativeCoordinator.runtimeHealth(),
    recovery: providerRuntimeRecovery,
    copilotRecovery: copilotRuntimeRecovery,
  });
  traceStartup('pi_recovery_ready');
  const runtimePersistenceWrites = new Set<Promise<void>>();
  const runtimePersistenceErrors: unknown[] = [];
  let runtimePersistenceSaveTimer: ReturnType<typeof setTimeout> | undefined;
  let runtimePersistenceSavePending = false;
  const runtimeLogFileBatches = new Map<string, Array<{ log: AiRuntimeLogEntry; terminalText?: string }>>();
  const runtimeLogFileWriteErrors: unknown[] = [];
  let runtimeLogFileFlushTimer: ReturnType<typeof setTimeout> | undefined;
  const optionalNodePty = createOptionalNodePtyRuntimeSpawn();
  const runtimeTerminalStatus: Omit<RuntimeStatusSnapshot['terminal'], 'shell'> = {
    provider: optionalNodePty.spawn ? 'node-pty' : 'child_process',
    pty: {
      available: optionalNodePty.available,
      reason: optionalNodePty.reason,
    },
  };
  const aiRuntimeManager = createAiRuntimeSessionManager({
    allowedRoot: projectRoot,
    // 任务与会话工作树固定在项目同级目录下（与 resolveNativeConversationExecutionRoot 同一判定）。
    // 只允许项目目录本身会让工作树里的全部命令被拒，会话一开就报“工作目录必须位于允许的项目目录内”。
    allowedRoots: () =>
      projects.list().flatMap((project) => {
        const localPath = resolve(project.localPath);
        return [localPath, join(dirname(localPath), '.zeus-worktrees')];
      }),
    spawn: optionalNodePty.spawn,
    onSessionChange: persistRuntimeSession,
    onProcessIdentity: async ({ sessionId, token }) => {
      runtimeSessions.setProcessIdentity(sessionId, token);
      // 身份必须先提交到 WAL 再启动子进程；否则 App 在 spawn 后瞬间崩溃会留下无法安全核验的孤儿树。
      await db.save();
    },
    onProcessStarted: async ({ sessionId, pid }) => {
      if (!isSafeRuntimeProcessId(pid)) throw new Error(`Runtime 会话 ${sessionId} 未返回可持久化的进程组标识。`);
      runtimeSessions.updateStatus(sessionId, { status: 'running', pid });
      // spawn 后立即持久化 PID/PGID；完成前启动调用不会返回，失败则 manager 会强杀刚创建的进程树。
      await db.save();
    },
    onLog: persistRuntimeLog,
    /** 尺寸作为回放元数据单独持久化，不修改或复制终端输出正文。 */
    onTerminalSize: ({ sessionId, cols, rows, byteOffset, createdAt }) => {
      const session = runtimeSessions.getById(sessionId);
      terminalEvents.appendNext({
        sessionId,
        ...(session?.taskId ? { taskId: session.taskId } : {}),
        eventType: 'resize',
        content: JSON.stringify({ cols, rows, byteOffset }),
        createdAt,
      });
      scheduleRuntimePersistenceSave();
    },
  });
  const ownsCodexAppServerManager = options.codexAppServerManager === undefined;
  const codexNativeEnabled = !readOnlyValidation && options.codexNativeEnabled !== false;
  const messageIndex = new ConversationMessageSearchIndex(db, projectionDatabases);
  if (!readOnlyValidation) messageIndex.start();
  const conversationChoiceQueries = new ConversationChoiceQueryApplication({
    messageIndex,
    snapshots: conversationSnapshotV2,
    projects,
    tasks,
    conversations,
    requests: conversationRequests,
    submissions: conversationSubmissions,
    turns: conversationTurns,
    subagents: conversationRuntime,
    workspaces: taskWorkspaces,
    codexNativeEnabled,
    readOnlyValidation: Boolean(readOnlyValidation),
  });
  const codexExternalAgentHome = options.codexLegacyImportRoot
    ? (() => {
        mkdirSync(options.codexLegacyImportRoot!, { recursive: true, mode: 0o700 });
        return realpathSync(options.codexLegacyImportRoot!);
      })()
    : undefined;
  const configuredCodexHome = readOnlyValidation ? undefined : (options.codexHome ?? dataLayout.codexHome);
  const codexHome = configuredCodexHome
    ? (() => {
        mkdirSync(configuredCodexHome, { recursive: true, mode: 0o700 });
        return realpathSync(configuredCodexHome);
      })()
    : undefined;
  if (codexNativeEnabled && codexHome && options.codexConfigImportSourceRoot) {
    try {
      const migration = await migrateMisplacedCodexThreadRollouts({
        db,
        conversations,
        sourceCodexHome: options.codexConfigImportSourceRoot,
        targetCodexHome: codexHome,
      });
      if (migration.candidateCount > 0) {
        auditLogs.append({
          actorType: 'system',
          action: 'conversation.codex_thread_storage.migrate',
          resourceType: 'conversation',
          payload: {
            candidateCount: migration.candidateCount,
            copiedCount: migration.copied.length,
            existingCount: migration.existing.length,
            skippedCount: migration.skipped.length,
            migratedAt: now().toISOString(),
            migrated: [...migration.copied, ...migration.existing],
            skipped: migration.skipped,
          },
          createdAt: now().toISOString(),
        });
        await db.save();
      }
    } catch (migrationError) {
      auditLogs.append({
        actorType: 'system',
        action: 'conversation.codex_thread_storage.migrate_failed',
        resourceType: 'conversation',
        payload: { errorType: migrationError instanceof Error ? migrationError.name : typeof migrationError },
        createdAt: now().toISOString(),
      });
      await db.save();
    }
  }
  traceStartup('codex_thread_storage_ready');
  /** 检测、登录、执行和更新共用当前 Zeus 数据根中的 Codex 程序。 */
  const readManagedCodexStandalone = (): CodexRemoteControlSnapshot['managedStandalone'] => {
    if (!codexHome) {
      return {
        available: false,
        commandPath: null,
        installCommand: '',
      };
    }
    /** 宿主注入的程序也必须位于受管目录，不能回退到系统全局 CLI。 */
    const configuredPath = typeof options.codexRuntimeCommandPath === 'function' ? options.codexRuntimeCommandPath() : options.codexRuntimeCommandPath;
    /** 官方 current 入口允许安装器原子切换版本，调用方不缓存具体发布目录。 */
    const candidates = [...(isManagedCodexStandalone(configuredPath, codexHome) ? [configuredPath!] : []), ...codexStandaloneCandidates(codexHome)];
    /** 缺失时仍返回同一受管目标，供安装检测报告尚未准备完成。 */
    const commandPath = candidates.find((candidate) => findExecutable(candidate)) ?? candidates[0]!;
    let available = false;
    try {
      accessSync(commandPath, fsConstants.X_OK);
      available = true;
    } catch {
      // 所有 Codex 入口只使用当前 CODEX_HOME 下的受管程序。
    }
    return {
      available,
      commandPath,
      installCommand: codexInstallationCommand(codexHome),
    };
  };
  /** 未安装时仍返回受管目标，让检测和预热各自处理缺失状态。 */
  const currentCodexRuntimeCommandPath = (): string => {
    const standalone = readManagedCodexStandalone();
    if (standalone.commandPath) return standalone.commandPath;
    throw Object.assign(nativeApiError('ZEUS_CODEX_HOME_UNAVAILABLE', 'Zeus 的 Codex 数据目录不可用，请检查当前数据目录配置。'), { statusCode: 409 });
  };
  const codexConfigImportService =
    codexHome && options.codexConfigImportSourceRoot
      ? createCodexConfigImportService({
          sourceRoot: options.codexConfigImportSourceRoot,
          targetRoot: codexHome,
          toolRuntimeCodexHome: dataLayout.codexToolRuntimeHome,
          backupRoot: dataLayout.codexConfigImportBackups,
          now,
        })
      : undefined;
  const browserAttachmentRoot = readOnlyValidation ? undefined : prepareTaskAttachmentRoot(options.browserAttachmentRoot ?? dataLayout.browserComments);
  const conversationAttachmentRoot = readOnlyValidation ? undefined : prepareTaskAttachmentRoot(options.conversationAttachmentRoot ?? dataLayout.conversationAttachments);
  const portableHistoryRoot = readOnlyValidation ? undefined : prepareTaskAttachmentRoot(dataLayout.portableHistory);
  const trustedConversationAttachmentRoots = [taskAttachmentRoot, browserAttachmentRoot, conversationAttachmentRoot, portableHistoryRoot].filter((root): root is string => Boolean(root));
  const generatedImageRoot = codexHome ? join(codexHome, 'generated_images') : undefined;
  const conversationExecutionContextOperations = createConversationExecutionContextOperations({
    /** 所有恢复入口共用预算门禁，禁止先恢复 Provider 再发现能力已失效。 */
    validateContextCapacity: (conversation: import('@zeus/storage').ZeusConversationRecord) =>
      validateNativeContextCapacity(conversation.contextCapacityTokens, conversation.modelSourceId, conversation.modelId ?? conversation.providerModel ?? '', isManagedAgentKind(conversation.agentKind) ? conversation.agentKind : 'codex'),
    conversationExperts,
    conversationSubmissions,
    conversations,
    db,
    isNativeApiRecord,
    nativeApiError,
    projectRepositories,
    projectRoot,
    projectSharedPaths,
    projects,
    recordTaskEvent,
    resolveTaskManagementStatusConfigForProject,
    taskConflictAiOperations,
    taskConversationExecutionContextPromises,
    taskConversationReopenInProgressIds,
    taskEnvironments,
    taskIntegrationAttempts,
    taskIntegrations,
    taskWorkspaces,
    tasks,
  });
  const {
    taskManagementStatusIsTerminal,
    taskConflictExecutionForConversation,
    taskConversationExecutionWorkspaceMode,
    resolveNativeConversationExecutionRoot,
    assertDeliveryConflictConversationOpen,
    ensureNativeConversationExecutionContext,
    resolveTaskEnvironmentWritableRoots,
    mirrorTaskEnvironmentContainer,
    overlayTaskEnvironmentSharedPaths,
  } = conversationExecutionContextOperations;
  /** 历史资源不参与 Core 就绪判定，退出前只需等待最后一批提交结束。 */
  let resourceBackfill: Promise<void> | undefined;
  /** 新读取逻辑启用后再清理磁盘上的旧格式。 */
  let storageCompaction: Promise<void> | undefined;
  /** 同步日志维护由 HTTP 监听完成后排程，关闭时取消待执行轮次。 */
  let syncRetentionTimer: ReturnType<typeof setTimeout> | undefined;
  /** 关闭时等最后一个清理批次退出，避免数据库被后台访问。 */
  let syncRetention: Promise<void> | undefined;

  /** 等待毫秒后维护一次，排程从上轮结束开始计时。 */
  function scheduleConversationSyncRetention(waitMs: number): void {
    syncRetentionTimer = setTimeout(() => {
      syncRetention = conversationSyncProtocol
        .expireInactiveStreams(() => startupRecoveryStopping)
        .catch((error: unknown) => console.error('Zeus 会话同步日志维护中断。', error))
        .finally(() => {
          if (!startupRecoveryStopping) scheduleConversationSyncRetention(30 * 60_000);
        });
    }, waitMs);
    syncRetentionTimer.unref();
  }

  /** 按会话内持久正文补登记缺失资源，执行目录优先使用原轮次已接受的上下文。 */
  async function recoverConversationResources(conversationId: string, entryIds: readonly string[]): Promise<void> {
    if (readOnlyValidation) return;
    const conversation = conversations.getRecordById(conversationId);
    const project = conversation && projects.getById(conversation.projectId);
    if (!conversation || !project) return;
    const executionRoot = resolveNativeConversationExecutionRoot(conversation);
    const needsSave = db.transaction(() => {
      let attempted = false;
      for (const entryId of entryIds) {
        const entry = conversationTranscripts.envelopeForEntry(conversationId, entryId);
        if (!entry) continue;
        /** 从最新的来源开始查找，保留快照中的原始顺序。 */
        const newestSources = [...entry.sources].reverse();
        const providerSource = newestSources.find((source) => source.domain === 'provider_item' && source.facet === 'body');
        const provider = providerSource && conversationProviderItems.getByProvider(providerSource.scope, providerSource.sourceId);
        if (provider && (provider.conversationId !== conversationId || provider.itemType !== 'agentMessage' || provider.status !== 'completed')) continue;
        /** 已确认正文包含预览截断前的完整引用，并可恢复没有原生条目的旧答复。 */
        const historySource = newestSources.find((source) => source.domain === 'model_history' && source.facet === 'body');
        const history = historySource && conversationSnapshotV2.readAssistantResourceSource(conversationId, historySource.sourceId);
        const turnId = provider?.turnId ?? history?.turnId;
        if (!turnId) continue;
        const turn = conversationTurns.getById(turnId);
        if (!turn || turn.conversationId !== conversationId) continue;
        const text = history?.text ?? provider?.textContent ?? '';
        if (!text.includes('[')) continue;
        const submission = turn.clientSubmissionId ? conversationSubmissions.getById(turn.clientSubmissionId) : undefined;
        const context = submission?.conversationId === conversationId ? parseJsonObject(submission.inputJson).context : null;
        const storedRoot = isNativeApiRecord(context) && typeof context.projectLocalPath === 'string' && isAbsolute(context.projectLocalPath) ? context.projectLocalPath : null;
        const projectRoot = storedRoot ?? executionRoot;
        if (!projectRoot) continue;
        const item = provider ?? ({ id: entryId, itemType: 'agentMessage', status: 'completed', phase: 'final_answer', payloadJson: '{}' } as const);
        syncConversationResources(
          {
            projectId: project.id,
            projectRoot,
            registeredProjectRoot: project.localPath ?? undefined,
            conversationId,
            turnId,
            item,
            payload: parseJsonObject(item.payloadJson),
            text,
            trustedAttachmentRoots: trustedConversationAttachmentRoots,
            generatedImageRoot,
            assistantImageArchiveRoot: conversationAttachmentRoot,
            htmlArtifactsDirectory,
            now: provider?.updatedAt ?? turn.completedAt ?? turn.updatedAt,
          },
          conversationResources,
        );
        attempted = true;
      }
      return attempted;
    });
    if (needsSave) await db.save();
  }

  /** 资源落库与扫描位置同批提交，历史库重启后不会从头扫描。 */
  async function backfillConversationResources(): Promise<void> {
    /** revision 只记录已完成的回填，旧版本也能正确识别尚未完成的任务。 */
    const state = settings.getJson<{ revision?: string; pendingRevision?: string; cursor?: string; existingResourceCount?: number; backfilledResourceCount?: number }>(conversationResourceBackfillSettingKey);
    if (state?.revision === conversationResourceBackfillRevision) return;
    /** 只复用当前回填规则写下的进度。 */
    const progress = state?.pendingRevision === conversationResourceBackfillRevision ? state : undefined;
    const taskPushOnly = state?.revision === 'absolute_markdown_file_links';
    /** 首次回填需要覆盖尚无资源记录的旧附件，整个任务按开始时的资源数判断。 */
    const existingResourceCount = progress?.existingResourceCount ?? db.get<{ count: number }>('SELECT COUNT(*) AS count FROM conversation_resources')?.count ?? 0;
    /** 按不可变条目 ID 扫描，避免同时到达的实时事件改变顺序。 */
    let cursor = progress?.cursor ?? '';
    /** 延续已提交的新增资源数，包含此前启动完成的批次。 */
    let backfilledResourceCount = progress?.backfilledResourceCount ?? 0;
    while (!startupRecoveryStopping) {
      // 每批前给 HTTP、控制心跳和关闭请求留出处理时间。
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      if (startupRecoveryStopping) return;
      /** 读取的范围有界，即使这批没有资源候选也推进位置。 */
      const page = conversationProviderItems.readResourceBackfillPage(cursor, existingResourceCount === 0, taskPushOnly);
      if (!page) break;
      db.transaction(() => {
        /** 同一批只解析一次会话归属及原执行目录。 */
        const scopes = new Map<string, { projectId: string; projectRoot: string; registeredProjectRoot?: string } | null>();
        for (const item of page.items) {
          /** 使用会话主记录，避免为资源路径反复读取完整对话。 */
          if (!scopes.has(item.conversationId)) {
            const conversation = conversations.getRecordById(item.conversationId);
            const project = conversation && projects.getById(conversation.projectId);
            const projectRoot = project && conversation && resolveNativeConversationExecutionRoot(conversation);
            scopes.set(item.conversationId, project && projectRoot ? { projectId: project.id, projectRoot, registeredProjectRoot: project.localPath ?? undefined } : null);
          }
          const scope = scopes.get(item.conversationId);
          if (!scope) continue;
          /** 旧用户条目的附件引用来自已接纳的原始提交。 */
          const submission = existingResourceCount === 0 && item.itemType === 'userMessage' ? conversationSubmissions.listByConversation(item.conversationId).find((candidate) => candidate.providerTurnId === item.providerTurnId) : undefined;
          const payload = parseJsonObject(item.payloadJson);
          /** 旧 Codex 回显不带布局，按精确 Provider 条目读取已保存的任务首发快照。 */
          if (item.itemType === 'userMessage' && !parseTaskPushMessageLayout(payload.taskPushLayout)) {
            const message = db.get<{ metadata_json: string }>('SELECT metadata_json FROM conversation_messages WHERE conversation_id = ? AND provider_item_id = ?', [item.conversationId, item.providerItemId]);
            const metadata = message && parseJsonObject(message.metadata_json);
            if (metadata && parseTaskPushMessageLayout(metadata.taskPushLayout)) {
              payload.taskPushLayout = metadata.taskPushLayout;
              payload.attachments = metadata.attachments ?? payload.attachments;
            }
          }
          const previousCount = conversationResources.listByItem(item.id).length;
          const updatedResources = syncConversationResources(
            {
              ...scope,
              conversationId: item.conversationId,
              turnId: item.turnId,
              item,
              payload: submission ? { ...payload, attachments: parseJsonObject(submission.inputJson).attachments } : payload,
              text: item.textContent,
              trustedAttachmentRoots: trustedConversationAttachmentRoots,
              generatedImageRoot,
              assistantImageArchiveRoot: conversationAttachmentRoot,
              htmlArtifactsDirectory,
              now: item.updatedAt,
            },
            conversationResources,
          );
          backfilledResourceCount += updatedResources.length - previousCount;
        }
        settings.setJson(conversationResourceBackfillSettingKey, {
          revision: state?.revision,
          pendingRevision: conversationResourceBackfillRevision,
          cursor: page.endId,
          existingResourceCount,
          backfilledResourceCount,
        });
      });
      await db.save();
      cursor = page.endId;
    }
    if (startupRecoveryStopping) return;
    settings.setJson(conversationResourceBackfillSettingKey, {
      revision: conversationResourceBackfillRevision,
      completedAt: now().toISOString(),
      projectedResourceCount: db.get<{ count: number }>('SELECT COUNT(*) AS count FROM conversation_resources')?.count ?? 0,
      backfilledResourceCount,
      adoptedExistingProjection: existingResourceCount > 0,
    });
    await db.save();
  }
  const turnChangeSetService = createTurnChangeSetService({
    db,
    changeSets: turnChangeSets,
    files: turnChangeFiles,
    projects,
    auditLogs,
    idempotency: idempotencyRequests,
    recoveryRoot: dataLayout.turnChangeSets,
    getConversationRoot: (conversationId) => {
      const conversation = conversations.getRecordById(conversationId);
      return conversation ? resolveNativeConversationExecutionRoot(conversation) : null;
    },
    broadcast: publishNativeConversationEvent,
    now: () => now().toISOString(),
    readOnlyValidation: Boolean(readOnlyValidation),
  });
  let settleCodexPendingOnClose = ownsCodexAppServerManager;
  /** 后台恢复与关闭共用生命周期，避免数据库关闭后仍接纳恢复结果。 */
  let startupRecoveryStopping = false;
  /** 关闭流程等待本次恢复收口，启动流程不等待远端响应。 */
  let startupRecovery: Promise<void> = Promise.resolve();

  /** 先停止接纳和结束 Provider 等待，再确认后台恢复不会继续访问数据库。 */
  async function stopStartupProviders(): Promise<void> {
    startupRecoveryStopping = true;
    clearTimeout(syncRetentionTimer);
    /** 任一步失败都继续关闭其余资源，保留全部失败原因。 */
    const results = await Promise.allSettled([codexNativeCoordinator.close({ mode: settleCodexPendingOnClose ? 'final' : 'handoff' })]);
    if (ownsCodexAppServerManager) results.push(...(await Promise.allSettled([codexAppServerManager.close()])));
    results.push(...(await Promise.allSettled([startupRecovery, resourceBackfill, syncRetention, storageCompaction])));
    /** 恢复和关闭均已结束后才向调用方报告失败。 */
    const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
    if (errors.length > 0) throw new AggregateError(errors, 'Zeus 后台恢复关闭失败。');
  }
  let codexAccountFingerprintSalt = settings.getJson<string>(codexAccountFingerprintSaltKey)?.trim();
  if (!codexAccountFingerprintSalt) {
    codexAccountFingerprintSalt = readOnlyValidation ? readOnlyValidation.manifestHash : randomUUID();
    if (!readOnlyValidation) {
      settings.setJson(codexAccountFingerprintSaltKey, codexAccountFingerprintSalt);
      await db.save();
    }
  }
  if (readOnlyValidation && !options.codexAppServerManager) throw readOnlyValidationCapabilityError('缺少只读 Provider 空实现');
  const codexAppServerManager =
    options.codexAppServerManager ??
    createCodexRuntimeGenerationManager({
      accountFingerprintSalt: codexAccountFingerprintSalt,
      ...(codexHome ? { codexHome } : {}),
      toolRuntimeCodexHome: dataLayout.codexToolRuntimeHome,
    });
  const codexPublicCommands = new CodexPublicCommandApplicationService({
    db,
    deliveries: commandDeliveries,
    artifacts: artifactStore,
    now,
  });
  const ensureSkillProviderCatalogReady = () =>
    codexAppServerManager
      .ensureReady({
        commandPath: currentCodexRuntimeCommandPath(),
        ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}),
      })
      .then(() => undefined);
  const zeusSkillService = codexHome
    ? createZeusSkillService({
        skillsRoot: join(codexHome, 'skills'),
        snapshotRoot: join(dataLayout.artifactsDirectory, 'skill-resources'),
        manager: codexAppServerManager,
        ensureReady: ensureSkillProviderCatalogReady,
        now,
      })
    : undefined;
  /** Pi 每次从当前目录读取普通 Skill，文件修改或删除立即生效。 */
  async function loadConversationSkills(cwd: string) {
    return (await zeusSkillService?.list({ cwd, includeProvider: false }))?.skills ?? [];
  }
  resolveCodexDispatchModelBudget = (modelId, providerGenerationId) => {
    if (!providerGenerationId) return null;
    const capabilities = codexAppServerManager.capabilitiesForGeneration(providerGenerationId);
    if (!capabilities) return null;
    const model = resolveModelCapability(capabilities.models, modelId);
    if (!model) return null;
    return capabilities.modelBudgets[model.model] ?? null;
  };

  async function activateCurrentCodexConfiguration(
    input: {
      /** 是否要求新世代先取得与其版本一致的完整模型目录。 */
      syncSubscriptionModels?: boolean;
      /** 维护窗口传入的专用激活入口，确保接管完成前不放行新任务。 */
      activateFreshGeneration?: NonNullable<typeof codexAppServerManager.activateFreshGeneration>;
    } = {},
  ): Promise<{ runtimeReloaded: true; runtimeGenerationId: string; restartRequired: false }> {
    /** 日常配置切换使用公共入口，升级维护则使用同一门禁内的专用入口。 */
    const activateFreshGeneration = input.activateFreshGeneration ?? codexAppServerManager.activateFreshGeneration?.bind(codexAppServerManager);
    if (!activateFreshGeneration) {
      throw nativeApiError('ZEUS_CODEX_CONFIG_HOT_RELOAD_UNAVAILABLE', '当前 Codex 运行服务不支持配置热启用。');
    }
    const capabilities = await activateFreshGeneration({
      commandPath: currentCodexRuntimeCommandPath(),
      ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}),
      remoteControl: codexRemoteControlEnabled,
      requireFreshModels: input.syncSubscriptionModels === true,
    });
    return { runtimeReloaded: true, runtimeGenerationId: capabilities.generationId, restartRequired: false };
  }

  const codexUsageService = createCodexUsageService({
    manager: codexAppServerManager,
    ledger: codexUsageLedger,
    conversations,
    projects,
    settings,
    broadcast: publishRealtimeEvent,
    persist: () => db.save(),
    now: () => now().toISOString(),
    repairLegacyCodexSourceAlias: !readOnlyValidation,
    automaticPricing: !readOnlyValidation,
    listPricingTiers() {
      const state = codexAppServerManager.getState();
      return state.type === 'ready' ? state.capabilities.models.flatMap((model) => model.serviceTiers.map((tier) => ({ model: model.model, id: tier.id, name: tier.name }))) : [];
    },
    // 历史补算使用绑定会话和同轮配置证据，不读取当前设置猜档位。
    execution: conversationExecution,
  });
  // 关闭服务时等待补价任务退出，避免数据库关闭后继续后台写入。
  server.addHook('onClose', () => codexUsageService.dispose());
  /** 关闭时取消 Kilo 账户查询，避免请求跨越宿主生命周期。 */
  server.addHook('onClose', () => modelConnections.kiloUsage.dispose());
  /** 能力查询与本地用量共用运行时注册表，读取不会启动供应商进程。 */
  const agentRuntimeRegistry = createAgentCapabilityCatalog(
    {
      /** 能力目录使用已启动的 Codex 运行世代和本地安装信息。 */
      readEvidence() {
        const checkedAt = now().toISOString();
        if (!codexNativeEnabled) {
          return { enabled: false, available: false, checkedAt, adapterVersion: null, reason: 'Zeus 当前已关闭 Codex 原生会话。' };
        }
        const transport = codexAppServerManager.getState();
        if (transport.type !== 'ready') {
          const reason = readManagedCodexStandalone().available ? `Zeus 管理的 Codex 已就绪，但当前 transport=${transport.type}；只读能力目录不会隐式启动 Provider。` : 'Zeus 管理的 Codex 尚未就绪；只读能力目录不会探测或启动 Provider。';
          return { enabled: true, available: false, checkedAt, adapterVersion: null, reason };
        }
        const { models, providerVersion } = transport.capabilities;
        return {
          enabled: true,
          available: models.length > 0,
          checkedAt,
          adapterVersion: providerVersion,
          reason: models.length > 0 ? `Codex App Server 已在既有运行世代中就绪，并返回 ${models.length} 个模型。` : 'Codex App Server 已在既有运行世代中就绪，但没有返回可用模型。',
        };
      },
      /** 复用 Codex 已缓存的订阅数据，保留未登录时的详情入口。 */
      readUsageProvider() {
        const official = codexUsageService.readCachedOfficialUsage();
        return { name: 'Codex', kind: 'subscription', active: official.state === 'available', showInAnalytics: true, cacheUsageAvailable: true, official };
      },
    },
    [createCopilotRuntimeRegistration(copilotRuntimeManager), createAntigravityRuntimeRegistration(() => antigravityNativeCoordinator.antigravityDriver), createGrokRuntimeRegistration(() => grokNativeCoordinator.grokDriver)],
  );
  const usageOverviewService = createUsageOverviewService({
    ledger: codexUsageLedger,
    agentRuntimeRegistry,
    codexPricingStatus: codexUsageService.pricingStatus,
    modelConnections,
    projects,
    conversations,
    execution: conversationExecution,
    now,
  });
  let usageRefreshTimer: ReturnType<typeof setInterval> | undefined;
  /** 每个来源独立去重，价格刷新不占用官方额度的刷新槽。 */
  const usageRefreshes = new Map<string, Promise<unknown>>();
  /** 只向额度面板公布业务数据来源的刷新状态。 */
  const usageRefreshingSources = (): string[] => ['kilo', 'codex', 'antigravity'].filter((source) => usageRefreshes.has(source));
  /** 启动单飞刷新任务并在起止时向界面推送最新刷新状态。 */
  const runUsageRefreshSource = (scope: string, read: () => Promise<unknown>): void => {
    if (usageRefreshes.has(scope)) return;
    const refresh = Promise.resolve()
      .then(read)
      .catch(() => undefined)
      .finally(() => {
        if (usageRefreshes.get(scope) === refresh) usageRefreshes.delete(scope);
        publishRealtimeEvent('usage.changed', { scope, refreshingSources: usageRefreshingSources(), updatedAt: now().toISOString() });
      });
    usageRefreshes.set(scope, refresh);
    publishRealtimeEvent('usage.changed', { scope, refreshingSources: usageRefreshingSources(), updatedAt: now().toISOString() });
  };
  /** 服务持有后台读取，每个来源完成后立即发布快照变化；Antigravity 严禁后台定时轮询。 */
  const scheduleOfficialUsageRefresh = (input?: { maxAgeMs: number; includePricing: boolean; force?: boolean; background?: boolean }): void => {
    const maxAgeMs = input?.maxAgeMs ?? 10 * 60_000;
    const antigravityDriver = antigravityNativeCoordinator.antigravityDriver;
    const sources: Array<[string, () => Promise<unknown>]> = [
      ...(input?.includePricing !== false
        ? ([
            ['pricing', () => codexUsageService.refreshMissingPricing()],
            ['model-pricing', () => modelConnections.pricing.refreshDue()],
          ] as Array<[string, () => Promise<unknown>]>)
        : []),
      ['kilo', () => modelConnections.kiloUsage.refreshDue(maxAgeMs)],
      ['antigravity-usage', () => antigravityNativeCoordinator.backfillAntigravityUsage()],
      ...(codexAppServerManager.getState().type === 'ready' ? ([['codex', () => codexUsageService.refreshOfficialUsage(maxAgeMs)]] as Array<[string, () => Promise<unknown>]>) : []),
      ...(!input?.background && antigravityDriver?.readAccount().status === 'ready'
        ? ([['antigravity', () => antigravityDriver.refreshOfficialUsage({ maxAgeMs, force: input?.force === true })]] as Array<[string, () => Promise<unknown>]>)
        : []),
    ];
    for (const [scope, read] of sources) runUsageRefreshSource(scope, read);
  };
  /** Antigravity 账号首次就绪或验证恢复后按冷却预拉官方额度，不建立后台定时轮询。 */
  function notifyAntigravityUsageReady(): void {
    const driver = antigravityNativeCoordinator.antigravityDriver;
    if (!driver || driver.readAccount().status !== 'ready') return;
    if (!driver.readOfficialUsage() || driver.readOfficialUsage()?.stale) {
      runUsageRefreshSource('antigravity', () => driver.refreshOfficialUsage({ maxAgeMs: 10 * 60_000, force: false }));
    }
  }
  /** Antigravity 账号目录变为非就绪态时广播额度快照变更。 */
  function notifyAntigravityUsageChanged(): void {
    publishRealtimeEvent('usage.changed', { scope: 'antigravity', refreshingSources: usageRefreshingSources(), updatedAt: now().toISOString() });
  }
  if (!readOnlyValidation) {
    scheduleOfficialUsageRefresh({ maxAgeMs: 10 * 60_000, includePricing: true, background: true });
    // 收起菜单栏后沿用后台调度，每十分钟更新一次，避免每分钟请求官方用量；Antigravity 不参与后台轮询。
    usageRefreshTimer = setInterval(() => scheduleOfficialUsageRefresh({ maxAgeMs: 10 * 60_000, includePricing: true, background: true }), 10 * 60_000);
    usageRefreshTimer.unref?.();
  }
  let codexNativeCoordinator: ReturnType<typeof createCodexNativeConversationCoordinator>;
  try {
    codexNativeCoordinator = createCodexNativeConversationCoordinator({
      recordDispatchPerformance: (sample) => apiPerformance.recordConversationDispatch(sample),
      manager: codexAppServerManager,
      enabled: codexNativeEnabled,
      commandPath: currentCodexRuntimeCommandPath,
      externalAgentHome: codexExternalAgentHome,
      db,
      conversations,
      turns: conversationTurns,
      providerItems: conversationProviderItems,
      resources: conversationResources,
      changeSets: turnChangeSetService,
      submissions: conversationSubmissions,
      requests: conversationRequests,
      transcripts: conversationTranscripts,
      planActions: conversationPlanActions,
      goals: conversationGoals,
      goalControls: conversationRuntime,
      isOperationHandoff: (conversationId, turnId) => conversationRuntime.isOperationHandoff(conversationId, turnId),
      receipts: providerEventReceipts,
      syncCheckpoints: conversationProviderSyncCheckpoints,
      settings,
      usage: codexUsageService,
      execution: conversationExecution,
      commandDeliveries,
      toolResults: conversationToolResults,
      sourceContexts: conversationSources,
      // 只读检查与后台同步都必须核对真正收到本次发送的候选线程。
      reconcileOutcomeUnknownSwitches: (conversationId) => recoverUnifiedOutcomeUnknownSwitches(conversationId),
      eventFlow: conversationEventFlow,
      browserAutomation: options.browserAutomation
        ? {
            ...options.browserAutomation,
            invoke: (input) => conversationOperations.invokeScopedAutomation(input, options.browserAutomation!),
            endComputerUse: (input) =>
              options.browserAutomation!.endComputerUse?.({ ...input, conversationId: conversationOperations.readAutomationAgentContext(input.conversationId)?.ownerConversationId ?? input.conversationId }) ?? Promise.resolve(),
          }
        : undefined,
      automationAgents: options.browserAutomation ? { invoke: (input) => conversationOperations.invokeAutomationAgentTool(input) } : undefined,
      stopSubagents: (conversationId) => conversationOperations.stopConversationSubagents(conversationId),
      workTools: nativeWorkTools,
      plugins: zeusConversationPluginRuntime,
      auditNativeTool: async (event) => {
        auditLogs.append({
          actorType: 'zeus_native_tool',
          actorRef: event.threadId,
          action: `native_tool.${event.phase}`,
          resourceType: 'conversation',
          resourceId: event.conversationId,
          payload: { ...event },
          createdAt: now().toISOString(),
        });
        await db.save();
      },
      trustedAttachmentRoots: trustedConversationAttachmentRoots,
      generatedImageRoot,
      htmlArtifactsDirectory,
      getProjectRoot: (projectId) => projects.getById(projectId)?.localPath ?? null,
      ensureExecutionContext: ensureNativeConversationExecutionContext,
      validateContextCapacity: validateNativeContextCapacity,
      preflightCodexModelBudget: ({ modelId, modelSourceId, providerGenerationId }) => {
        if (modelSourceId && modelSourceId !== 'codex') return;
        requireCodexDispatchModelBudget(modelId, providerGenerationId);
      },
      compileDispatchContext: compileProviderDispatchContext,
      resolveWorkspaceInstructions,
      broadcast: publishNativeConversationEvent,
      now: () => now().toISOString(),
    });
  } catch (factoryError) {
    const cleanupErrors: unknown[] = [];
    try {
      await server.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    if (ownsCodexAppServerManager) {
      try {
        await codexAppServerManager.prepareForShutdown();
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        await codexAppServerManager.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length > 0) throw new AggregateError([factoryError, ...cleanupErrors], 'Zeus native coordinator creation and cleanup failed.');
    throw factoryError;
  }
  const dispatchUnifiedConversationQueueHeadOnce = async (conversationId: string) => {
    if (!conversationExecution.isDispatchEnabled()) return;
    const conversation = conversations.getById(conversationId);
    if (!conversation || conversation.archived) return;
    if (conversationExperts.hasExecutingRound(conversationId)) return;
    const head = selectAutomaticQueueDispatchCandidate(conversationSubmissions.listDispatchQueueByConversation(conversationId));
    if (!head || head.status !== 'queued') return;
    const input: unknown = JSON.parse(head.inputJson);
    const persisted = isNativeApiRecord(input) ? input : {};
    if (persisted.expertRound === true) {
      const dispatch = dispatchQueuedExpertRound;
      if (dispatch) queueMicrotask(() => void dispatch(head.id));
      return;
    }
    if (!head.executionSnapshotId) {
      // Pi 内部问题答复与计划输入仍沿用原队列身份，由原执行入口恢复。
      if (isManagedAgentKind(conversation.agentKind)) await managedCoordinatorFor(conversation.agentKind).dispatchNextQueued(conversationId);
      return;
    }
    const frozen = conversationExecution.getExecutionSnapshot(head.executionSnapshotId);
    if (!frozen) {
      conversationSubmissions.updateStatus(head.id, 'paused', { pausedReason: 'recovery_required', updatedAt: now().toISOString() });
      await db.save();
      return;
    }
    const inProgressTurns = conversationTurns.listByConversation(conversationId).filter((turn) => turn.status === 'running' || turn.status === 'waiting' || turn.status === 'dispatching');
    // Pi 没有可跨进程读取的活动轮次权威，必须等待 Worker 终态事件。Codex 则必须进入
    // coordinator，让 Provider thread authority 观察并收口“本地仍 active、Provider 已 idle”
    // 的升级/断线窗口；在这里用任意历史非终态 turn 提前返回会永久丢失该恢复 owner。
    if (mustWaitForInProcessRuntimeTurn(frozen.runtimeKind, inProgressTurns)) return;
    try {
      const persistedContext = isNativeApiRecord(persisted.context) ? persisted.context : {};
      if (persistedContext.holdDispatch === true) {
        /** 冲突准备仍由所属流程推进；普通会话只在目录就绪后解除等待。 */
        const conflictAttempt = taskIntegrationAttempts.getByConversationId(conversationId);
        if (conflictAttempt?.state === 'preparing' || conflictAttempt?.state === 'failed' || (isNativeApiRecord(persistedContext.operationContext) && isNativeApiRecord(persistedContext.operationContext.conflictPreparation))) return;
        if (!hasUnwrittenSubmissionEvidence(commandDeliveries, head) || (!conversation.nativeSessionId && commandDeliveries.providerWriteStatus(conversationId) === 'written_or_unknown')) {
          throw nativeApiError('ZEUS_NATIVE_SUBMISSION_DELIVERY_UNCONFIRMED', '消息是否送达尚未确认，请先检查处理状态。');
        }
        /** 复用正式目录准备入口，不根据等待时长或路径字符串猜测已就绪。 */
        const executionContext = await ensureNativeConversationExecutionContext({ conversationId, mode: 'dispatch' });
        if (!executionContext) throw nativeApiError('ZEUS_NATIVE_CONVERSATION_WORKTREE_UNAVAILABLE', '会话工作目录尚未准备完成。');
        /** 目录读取期间已取消或已开始的消息不能再次进入派发。 */
        const current = conversationSubmissions.getById(head.id);
        if (!current || current.status !== 'queued' || !hasUnwrittenSubmissionEvidence(commandDeliveries, current) || conversations.getRecordById(conversationId)?.archived) return;
        /** 保留正文、附件及模型快照，通过现有替换记录解除等待并留下来源。 */
        const releasedContext: Record<string, unknown> = { ...persistedContext, projectLocalPath: executionContext.projectLocalPath, writableRoots: executionContext.writableRoots };
        delete releasedContext.holdDispatch;
        /** 输入内容不可原位改写，沿用统一的解除等待记录。 */
        const releasedInput = { ...persisted, context: releasedContext };
        conversationSubmissions.createReplacement(head.id, {
          requestHash: createHash('sha256').update(JSON.stringify(releasedInput)).digest('hex'),
          input: releasedInput,
          reason: 'release_hold',
          clientMessageId: head.clientMessageId,
          updatedAt: now().toISOString(),
        });
        await db.save();
        publishNativeConversationEvent('conversation.queue.changed', { conversationId });
        return;
      }
      /** 只有服务端接纳的显式续跑才能恢复同会话的工作。 */
      if (persisted.internalOperation === true && head.idempotencyKey.startsWith('connection-retry:')) await resumeFailedAgentWork?.(head);
      const content = typeof persisted.text === 'string' ? persisted.text : '';
      const displayText = typeof persisted.displayText === 'string' ? persisted.displayText : undefined;
      const composerDraft = typeof persisted.composerDraft === 'string' ? persisted.composerDraft : undefined;
      const attachments = Array.isArray(persisted.attachments) ? persisted.attachments : [];
      const taskPushLayout = readNativeSubmissionTaskPushLayout(head);
      const browserComments = Array.isArray(persisted.browserComments) ? persisted.browserComments.filter(isNativeApiRecord) : [];
      const browserCommentContent = typeof persisted.browserCommentContent === 'string' ? persisted.browserCommentContent : undefined;
      const conversationContext = isNativeApiRecord(persisted.conversationContext) ? persisted.conversationContext : undefined;
      const skills = readNativeSubmissionSkills(head);
      const workspaceIdentity = isNativeApiRecord(JSON.parse(frozen.workspaceIdentityJson)) ? (JSON.parse(frozen.workspaceIdentityJson) as Record<string, unknown>) : {};
      const project = projects.getById(conversation.projectId);
      if (!project) throw nativeApiError('ZEUS_PROJECT_NOT_FOUND', 'Conversation project was not found.');
      const executionRoot = typeof workspaceIdentity.executionRoot === 'string' ? workspaceIdentity.executionRoot : project.localPath;
      /** 重启后重新核对原账号模型目录，旧队列不能静默改为另一来源或失效模型。 */
      if (frozen.runtimeKind === 'copilot') {
        const account = await copilotRuntimeManager.refreshAccount();
        const models = account.authenticated ? await copilotRuntimeManager.refreshModels() : [];
        const model = models.find((candidate) => candidate.id === frozen.modelId);
        if (
          frozen.connectionId ||
          frozen.credentialSlotId !== 'copilot-managed-account' ||
          frozen.endpointIdentity !== 'copilot://managed-account' ||
          frozen.protocolFamily !== 'copilot_sdk' ||
          !model ||
          model.policy?.state === 'disabled' ||
          model.policy?.state === 'unconfigured'
        ) {
          const pausedAt = now().toISOString();
          conversationSubmissions.updateStatus(head.id, 'paused', {
            pausedReason: 'semantic_route_changed',
            error: { code: 'ZEUS_CONVERSATION_ROUTE_CHANGED', message: 'Copilot 账号或模型目录已变化，请重新选择模型。' },
            updatedAt: pausedAt,
          });
          conversationExecution.pauseQueueBehindHead(conversationId, head.id, pausedAt);
          await db.save();
          publishNativeConversationEvent('conversation.queue.changed', { conversationId, submissionId: head.id });
          return;
        }
      }
      if (isAcpAgentKind(frozen.runtimeKind)) {
        const driver = managedCoordinatorFor(frozen.runtimeKind).acpDriver;
        const name = frozen.runtimeKind === 'grok' ? 'Grok Build' : 'Antigravity';
        const cached = driver?.readAccount();
        const account = cached?.status === 'ready' ? cached : driver ? await driver.refreshAccount() : null;
        /** 模型资格变动时保留队列中的原档位，交给用户决定如何重试。 */
        const model = account?.models.find((candidate) => candidate.id === frozen.modelId);
        const effortUnavailable = Boolean(frozen.effort && model && !model.supportedReasoningEfforts?.includes(frozen.effort));
        if (
          frozen.connectionId ||
          frozen.credentialSlotId !== `${frozen.runtimeKind}-managed-account` ||
          frozen.endpointIdentity !== `${frozen.runtimeKind}://managed-account` ||
          frozen.protocolFamily !== `${frozen.runtimeKind}_acp` ||
          account?.status !== 'ready' ||
          !model ||
          effortUnavailable
        ) {
          const pausedAt = now().toISOString();
          conversationSubmissions.updateStatus(head.id, 'paused', {
            pausedReason: 'semantic_route_changed',
            error: {
              code: 'ZEUS_CONVERSATION_ROUTE_CHANGED',
              message: account?.message ?? (effortUnavailable ? `${name} 不再提供队列中的思考档位，请重新选择档位。` : `请检查 ${name} 登录和模型目录。`),
            },
            updatedAt: pausedAt,
          });
          conversationExecution.pauseQueueBehindHead(conversationId, head.id, pausedAt);
          await db.save();
          publishNativeConversationEvent('conversation.queue.changed', { conversationId, submissionId: head.id });
          return;
        }
      }
      const connection = frozen.connectionId ? await modelConnections.get(frozen.connectionId) : undefined;
      const configuredModel = connection?.models.find((model) => model.id === frozen.modelId);
      if (frozen.connectionId) {
        // 模型连接只可能由 Zeus 内核执行；旧会话若记着 codex，说明它曾在两条链路间漂移，必须重新选路由。
        const currentRuntimeKind = configuredModel ? 'pi' : null;
        const currentCredentialSlotId = connection && configuredModel ? modelConnectionCredentialSlotId(connection.id, configuredModel.authenticationScheme) : null;
        const mismatch = {
          connectionMissing: !connection,
          modelMissingOrDisabled: !configuredModel?.enabled,
          endpointChanged: Boolean(connection && connection.baseUrl !== frozen.endpointIdentity),
          protocolChanged: Boolean(configuredModel && configuredModel.protocolFamily !== frozen.protocolFamily),
          authenticationChanged: Boolean(currentCredentialSlotId && currentCredentialSlotId !== frozen.credentialSlotId),
          runtimeChanged: currentRuntimeKind !== null && currentRuntimeKind !== frozen.runtimeKind,
        };
        if (Object.values(mismatch).some(Boolean)) {
          const pausedAt = now().toISOString();
          conversationSubmissions.updateStatus(head.id, 'paused', {
            pausedReason: 'semantic_route_changed',
            error: { code: 'ZEUS_CONVERSATION_ROUTE_CHANGED', message: '排队后模型端点、协议或运行路由发生变化，需要改路由 replacement。', mismatch },
            updatedAt: pausedAt,
          });
          conversationExecution.pauseQueueBehindHead(conversationId, head.id, pausedAt);
          conversationExecution.persistWarning({ conversationId, warningKind: 'semantic_route_changed', payload: { submissionId: head.id, mismatch }, occurredAt: pausedAt });
          await db.save();
          publishNativeConversationEvent('conversation.queue.changed', { conversationId, submissionId: head.id });
          return;
        }
      }
      const route: ConversationExecutionRoute = {
        runtimeKind: frozen.runtimeKind,
        connectionId: frozen.connectionId,
        credentialSlotId: frozen.credentialSlotId,
        endpointIdentity: frozen.endpointIdentity,
        protocolFamily: frozen.protocolFamily,
        modelId: frozen.modelId,
        effort: frozen.effort,
        serviceTier: frozen.serviceTier,
        permissionMode: frozen.permissionMode,
        collaborationMode: frozen.collaborationMode,
        workspaceIdentity,
        providerId: frozen.runtimeKind === 'pi' ? `pi:${frozen.connectionId ?? 'custom'}` : frozen.runtimeKind,
        providerModel: frozen.connectionId ? modelRef(frozen.connectionId, frozen.modelId) : frozen.modelId,
        providerProtocolVersion: isAcpAgentKind(frozen.runtimeKind) ? 'acp' : frozen.runtimeKind === 'copilot' ? 'copilot-sdk' : frozen.runtimeKind === 'codex' ? 'app-server' : piRuntimeWorkerProtocolVersion,
        providerBinaryVersion: frozen.runtimeKind === 'pi' ? piSdkBinaryVersion : null,
      };
      /** 重启后的队列按同一模型目录和本次冻结容量重建交接预算。 */
      const native =
        frozen.runtimeKind === 'codex'
          ? await codexAppServerManager.ensureReady({
              commandPath: currentCodexRuntimeCommandPath(),
              ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}),
            })
          : null;
      const catalogWindow =
        configuredModel?.contextWindow ??
        (isAcpAgentKind(frozen.runtimeKind)
          ? managedCoordinatorFor(frozen.runtimeKind)
              .acpDriver?.readAvailableModels()
              .find((model) => model.id === frozen.modelId)?.contextWindow
          : frozen.runtimeKind === 'copilot'
            ? copilotRuntimeManager.readModels().find((model) => model.id === frozen.modelId)?.capabilities.limits.max_context_window_tokens
            : null);
      const lifecycle = conversationExecutionCoordinator.createLifecycle({
        conversationId,
        route,
        targetCapabilities: {
          readableReasoningSummary: true,
          // 跨会话延续时保留媒体，由模型接口返回实际支持结果。
          media: true,
          contextWindow: resolvePortableHistoryWindow(frozen.runtimeKind, frozen.modelId, parseJsonObject(frozen.contextCapacityJson).contextCapacityTokens, catalogWindow, native),
          currentInputUtf8Bytes: Buffer.byteLength(appendConversationResourceContext(content, browserCommentContent, browserComments, conversationContext), 'utf8') + Buffer.byteLength(JSON.stringify(attachments)),
        },
        userHistoryContent: {
          text: content,
          ...(displayText ? { displayText } : {}),
          ...(composerDraft !== undefined ? { composerDraft } : {}),
          attachments,
          ...(taskPushLayout ? { taskPushLayout } : {}),
          browserComments,
          ...(browserCommentContent ? { browserCommentContent } : {}),
          ...(conversationContext ? { conversationContext } : {}),
        },
      });
      if (isManagedAgentKind(frozen.runtimeKind)) {
        const managedCoordinator = managedCoordinatorFor(frozen.runtimeKind);
        if (lifecycle.requiresNewSegment) {
          await managedCoordinator.startConversation({
            conversationId,
            submissionId: head.id,
            projectId: conversation.projectId,
            ...(conversation.taskId ? { taskId: conversation.taskId } : {}),
            ...(conversation.workspaceId ? { workspaceId: conversation.workspaceId } : {}),
            ...(conversation.environmentId ? { environmentId: conversation.environmentId } : {}),
            conversationTitle: conversation.title,
            cwd: executionRoot,
            prompt: content,
            ...(displayText ? { displayText } : {}),
            ...(composerDraft !== undefined ? { composerDraft } : {}),
            ...(typeof persisted.goalObjective === 'string' ? { goalObjective: persisted.goalObjective } : {}),
            model: { sourceId: isAcpAgentKind(frozen.runtimeKind) ? frozen.runtimeKind : frozen.connectionId, modelId: frozen.modelId, displayName: null },
            ...(frozen.effort ? { thinkingLevel: frozen.effort } : {}),
            permissionMode: frozen.permissionMode as 'read-only' | 'auto' | 'auto-review' | 'full-access',
            workMode: frozen.collaborationMode as 'default' | 'plan',
            idempotencyKey: head.idempotencyKey,
            clientUserMessageId: head.clientMessageId,
            attachments,
            ...(taskPushLayout ? { taskPushLayout } : {}),
            allowedAttachmentRoots: [executionRoot, ...trustedConversationAttachmentRoots],
            browserComments,
            ...(browserCommentContent ? { browserCommentContent } : {}),
            ...(conversationContext ? { conversationContext } : {}),
            skills,
            segmentLifecycle: lifecycle,
          });
        } else {
          await managedCoordinator.submitMessage({
            conversation,
            submissionId: head.id,
            content,
            ...(displayText ? { displayText } : {}),
            ...(composerDraft !== undefined ? { composerDraft } : {}),
            model: { sourceId: isAcpAgentKind(frozen.runtimeKind) ? frozen.runtimeKind : frozen.connectionId, modelId: frozen.modelId, displayName: null },
            ...(frozen.effort ? { thinkingLevel: frozen.effort } : {}),
            permissionMode: frozen.permissionMode as 'read-only' | 'auto' | 'auto-review' | 'full-access',
            workMode: frozen.collaborationMode as 'default' | 'plan',
            idempotencyKey: head.idempotencyKey,
            clientUserMessageId: head.clientMessageId,
            attachments,
            allowedAttachmentRoots: [executionRoot, ...trustedConversationAttachmentRoots],
            browserComments,
            ...(browserCommentContent ? { browserCommentContent } : {}),
            ...(conversationContext ? { conversationContext } : {}),
            skills,
            segmentLifecycle: lifecycle,
          });
        }
      } else {
        await codexNativeCoordinator.dispatchQueuedMessage({
          conversationId,
          submissionId: head.id,
          segmentLifecycle: lifecycle,
        });
      }
    } catch (error) {
      const failureAt = now().toISOString();
      const currentHead = conversationSubmissions.getById(head.id);
      // 生命周期已结束失败的切换。队列变更会唤醒下一条消息。
      if (currentHead?.pausedReason === 'route_switch_failed') {
        publishNativeConversationEvent('conversation.queue.changed', { conversationId, submissionId: head.id });
        return;
      }
      // 并发额度在任何 Provider 写入前拒绝；保留原输入，其他子任务结束后唤醒。
      if (error instanceof Error && 'code' in error && error.code === 'ZEUS_SUBAGENT_CONCURRENCY_LIMIT' && currentHead && !currentHead.providerTurnId) {
        conversationSubmissions.updateStatus(head.id, 'queued', { pausedReason: null, error: { code: error.code, message: error.message }, updatedAt: failureAt });
        await db.save();
        return;
      }
      // 生命周期已经区分“写入前失败”和“接受结果未知”时，不得再用通用恢复原因覆盖证据边界。
      if (!currentHead || currentHead.status === 'queued' || currentHead.status === 'dispatching') {
        conversationSubmissions.updateStatus(head.id, 'paused', {
          pausedReason: 'recovery_required',
          error: { code: 'ZEUS_UNIFIED_QUEUE_HEAD_FAILED', message: 'Conversation queue dispatch failed.', cause: userFacingErrorCause(error) },
          updatedAt: failureAt,
        });
      }
      conversationExecution.pauseQueueBehindHead(conversationId, head.id, failureAt);
      conversationExecution.persistWarning({
        conversationId,
        warningKind: 'queue_head_failed',
        payload: { submissionId: head.id, message: error instanceof Error ? error.message : String(error) },
        occurredAt: failureAt,
      });
      await db.save();
      publishNativeConversationEvent('conversation.queue.changed', { conversationId, submissionId: head.id });
    }
  };
  const unifiedQueueDispatchScheduler = new ConversationQueueDispatchScheduler({
    dispatch: dispatchUnifiedConversationQueueHeadOnce,
    onError: async (conversationId, error) => {
      const occurredAt = now().toISOString();
      conversationExecution.persistWarning({
        conversationId,
        warningKind: 'queue_dispatch_scheduler_failed',
        payload: { message: error instanceof Error ? error.message : String(error) },
        occurredAt,
      });
      await db.save();
      publishNativeConversationEvent('conversation.native.queue_dispatch_failed', {
        conversationId,
        error: {
          code: 'ZEUS_UNIFIED_QUEUE_SCHEDULER_FAILED',
          cause: userFacingErrorCause(error),
          message: error instanceof Error ? error.message : String(error),
          recoveryRequired: true,
        },
      });
    },
  });
  dispatchUnifiedConversationQueueHead = (conversationId) => unifiedQueueDispatchScheduler.request(conversationId);
  /** 启动、后台同步和手动检查共用候选线程核对；只补接纳事实，不重发消息。 */
  const recoverUnifiedOutcomeUnknownSwitches = async (conversationId?: string) => {
    /** 按当前会话缩小范围，避免一次检查拉取所有未知提交。 */
    const operations = conversationExecution.listOpenSwitchOperations().filter((operation) => operation.state === 'outcome_unknown' && (!conversationId || operation.conversationId === conversationId));
    /** 目标会话的核对也能读取退出后已经收口的候选线程，保留当前执行路由。 */
    const interrupted = new Set<string>();
    if (conversationId) {
      for (const submission of conversationSubmissions.listInterruptedSubmissionsByConversation(conversationId)) {
        if (interruptedSubmissionDelivery(commandDeliveries, submission) !== 'outcome_unknown') continue;
        const operation = conversationExecution.getSwitchBySubmission(submission.id);
        if (!operation || operation.state === 'accepted' || operation.state === 'failed') continue;
        interrupted.add(submission.id);
        if (!operations.some((existing) => existing.id === operation.id)) operations.push(operation);
      }
    }
    for (const operation of operations) {
      const segment = conversationExecution.segmentById(operation.targetSegmentId);
      const submission = conversationSubmissions.getById(operation.submissionId);
      if (!segment || !submission || segment.runtimeKind !== 'codex' || !segment.nativeSessionId) continue;
      if (submission.status === 'cancelled' && !interrupted.has(submission.id)) continue;
      /** 归档边界在只读恢复时同样有效。 */
      const conversation = conversations.getRecordById(operation.conversationId);
      if (!conversation || conversation.archived || conversation.providerState === 'archived') continue;
      try {
        await codexAppServerManager.ensureReady({ commandPath: currentCodexRuntimeCommandPath(), ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}) });
        /** 只用原候选线程内的消息身份确认接纳。 */
        let matchedTurnId: string | undefined;
        let method: 'thread/turns/list' | 'thread/read' = 'thread/turns/list';
        try {
          const page = await codexAppServerManager.listThreadTurns({ threadId: segment.nativeSessionId, limit: 100, sortDirection: 'desc', itemsView: 'notLoaded' });
          for (const turn of page.data) {
            turn.items = await readCodexTurnItems(codexAppServerManager, { threadId: segment.nativeSessionId, turnId: turn.id });
            if (providerTurnClientMessageId(turn) !== submission.clientMessageId) continue;
            matchedTurnId = turn.id;
            break;
          }
        } catch (error) {
          if (!(error instanceof Error) || !error.message.includes('thread not loaded')) throw error;
          // 候选线程尚未加载时读取其持久历史，避免重新启动轮次或发送消息。
          method = 'thread/read';
          const thread = await codexAppServerManager.readThread({ threadId: segment.nativeSessionId, includeTurns: true });
          if (thread.id !== segment.nativeSessionId || !Array.isArray(thread.turns)) throw error;
          for (const turn of thread.turns) {
            if (!isNativeApiRecord(turn) || typeof turn.id !== 'string' || providerTurnClientMessageId(turn) !== submission.clientMessageId) continue;
            matchedTurnId = turn.id;
            break;
          }
        }
        if (!matchedTurnId) {
          conversationExecution.recordRecoveryEvent({
            conversationId: operation.conversationId,
            segmentId: segment.id,
            eventKind: 'outcome_unknown_not_confirmed',
            payload: { operationId: operation.id, nativeSessionId: segment.nativeSessionId, clientUserMessageId: submission.clientMessageId },
            occurredAt: now().toISOString(),
          });
          continue;
        }
        /** 读取期间其他入口可能已经恢复或归档会话，落库前复验当前归属。 */
        const currentConversation = conversations.getRecordById(operation.conversationId);
        if (!currentConversation || currentConversation.archived || currentConversation.providerState === 'archived') continue;
        const recoveredAt = now().toISOString();
        const nativeTurnId = matchedTurnId;
        const latestAttempt = commandDeliveries.getByScope('submission', submission.id)?.attempts.at(-1);
        /** 只结算最后一次结果未知的外发，避免回执改变更早的尝试。 */
        const unknownOutbox = latestAttempt?.outcome === 'outcome_unknown_after_write' ? latestAttempt : undefined;
        /** 可用于确认原提交的 Provider 历史身份。 */
        const receiptEvidence = {
          source: 'provider_history_reconciliation',
          nativeSessionId: segment.nativeSessionId,
          clientUserMessageId: submission.clientMessageId,
          method,
        };
        /** 回执和对应的会话状态由调用方在同一事务内提交。 */
        const settleReceipt = unknownOutbox
          ? () =>
              commandDeliveries.reconcileUnknownAsAcceptedInCurrentTransaction({
                outboxId: unknownOutbox.id,
                providerId: 'codex',
                nativeSessionId: segment.nativeSessionId,
                nativeTurnId,
                evidence: receiptEvidence,
                occurredAt: recoveredAt,
              })
          : undefined;
        if (interrupted.has(submission.id)) {
          const current = conversationSubmissions.getById(submission.id);
          if (current?.status !== 'cancelled' || current.providerTurnId) continue;
          /** 迟到的回执只确认原消息，不能重新激活退出时停止的轮次。 */
          const previousError: unknown = current.errorJson ? JSON.parse(current.errorJson) : null;
          db.durableTransactionSync(() => {
            if (unknownOutbox?.destinationKind === 'provider_turn') settleReceipt?.();
            conversationExecution.cancelOpenSwitchForSubmission({ conversationId: operation.conversationId, submissionId: submission.id, reason: 'submission_cancelled', occurredAt: recoveredAt });
            conversationSubmissions.updateStatus(submission.id, 'cancelled', {
              providerTurnId: nativeTurnId,
              error: { ...(isNativeApiRecord(previousError) ? previousError : {}), providerOutcomeUnconfirmed: false, deliveryReconciledAfterQuit: true },
              updatedAt: recoveredAt,
            });
          });
          publishNativeConversationEvent('conversation.queue.changed', { conversationId: operation.conversationId, submissionId: submission.id, queueDispatchRequested: false });
          continue;
        }
        if (conversationExecution.getSwitch(operation.id)?.state !== 'outcome_unknown' || conversationSubmissions.getById(submission.id)?.status === 'cancelled') continue;
        const persisted = isNativeApiRecord(JSON.parse(submission.inputJson)) ? (JSON.parse(submission.inputJson) as Record<string, unknown>) : {};
        const turnId = `conversation_turn_${createHash('sha256').update(`${operation.conversationId}\0${segment.id}\0${nativeTurnId}`).digest('hex').slice(0, 24)}`;
        conversationExecution.acceptSwitchDurably(
          {
            operationId: operation.id,
            providerTurnId: nativeTurnId,
            turnId,
            acceptanceEvidence: { ...receiptEvidence, nativeTurnId },
            userHistoryContent: {
              text: typeof persisted.text === 'string' ? persisted.text : '',
              ...(typeof persisted.displayText === 'string' ? { displayText: persisted.displayText } : {}),
              ...(typeof persisted.composerDraft === 'string' ? { composerDraft: persisted.composerDraft } : {}),
              ...(Array.isArray(persisted.attachments) ? { attachments: persisted.attachments } : {}),
              ...(isNativeApiRecord(persisted.taskPushLayout) ? { taskPushLayout: persisted.taskPushLayout } : {}),
              ...(Array.isArray(persisted.browserComments) ? { browserComments: persisted.browserComments } : {}),
              ...(typeof persisted.browserCommentContent === 'string' ? { browserCommentContent: persisted.browserCommentContent } : {}),
              ...(isNativeApiRecord(persisted.conversationContext) ? { conversationContext: persisted.conversationContext } : {}),
              ...(isNativeApiRecord(persisted.questionAnswer) ? { questionAnswer: persisted.questionAnswer } : {}),
            },
            acceptedAt: recoveredAt,
          },
          settleReceipt,
        );
        conversationExecution.appendConfigEvidence({
          conversationId: operation.conversationId,
          turnId,
          submissionId: submission.id,
          segmentId: segment.id,
          layer: 'runtime_acknowledged',
          configuration: { recovered: true },
          evidence: { method, nativeTurnId: matchedTurnId, clientUserMessageId: submission.clientMessageId },
          observedAt: recoveredAt,
        });
        conversationExecution.recordRecoveryEvent({
          conversationId: operation.conversationId,
          segmentId: segment.id,
          eventKind: 'outcome_unknown_accepted',
          payload: { operationId: operation.id, nativeTurnId: matchedTurnId, clientUserMessageId: submission.clientMessageId },
          occurredAt: recoveredAt,
        });
        publishNativeConversationEvent('conversation.queue.changed', { conversationId: operation.conversationId, submissionId: submission.id, queueDispatchRequested: false });
      } catch (error) {
        conversationExecution.persistWarning({
          conversationId: operation.conversationId,
          warningKind: 'outcome_unknown_reconciliation_failed',
          payload: { operationId: operation.id, message: error instanceof Error ? error.message : String(error) },
          occurredAt: now().toISOString(),
        });
      }
    }
    if (operations.length > 0) await db.save();
  };
  /** 宿主重启后，Copilot 和 Grok 已接纳但未确认的轮次保持待核对。 */
  const recoverAcceptedSdkTurnsAfterRestart = async () => {
    const interruptedAt = now().toISOString();
    const candidates = conversationTurns.listInProgress().filter((turn) => isManagedAgentKind(turn.agentKind) && (turn.status === 'dispatching' || turn.status === 'running' || turn.status === 'waiting'));
    let recovered = false;
    for (const turn of candidates) {
      const segment = conversationExecution.currentSegment(turn.conversationId);
      if (!segment || segment.runtimeKind !== turn.agentKind || segment.nativeSessionId !== turn.providerThreadId) continue;
      const copilot = turn.agentKind === 'copilot';
      const acp = isAcpAgentKind(turn.agentKind);
      const needsReconciliation = copilot || acp;
      const failure = copilot
        ? { code: 'ZEUS_COPILOT_RESULT_REQUIRES_RECONCILIATION', message: 'Zeus 重启时 Copilot 轮次尚未确认终态；请核对原生历史后再继续。' }
        : acp
          ? { code: 'ZEUS_PROVIDER_WORKER_RESULT_UNKNOWN', message: `Zeus 重启前 ${turn.agentKind === 'antigravity' ? 'Antigravity' : 'Grok Build'} 尚未确认轮次终态，请核对原生历史后再继续。` }
          : { code: 'ZEUS_PI_RUN_INTERRUPTED_BY_RESTART', message: 'Zeus 重启后确认此前 Pi 运行内核已结束；已接纳轮次保留为中断。' };
      conversationTurns.upsert({ ...turn, status: 'interrupted', error: failure, completedAt: interruptedAt, updatedAt: interruptedAt });
      conversationExecution.settleInProgressProcessItems(turn.conversationId, turn.id, interruptedAt);
      if (turn.clientSubmissionId) {
        const submission = conversationSubmissions.getById(turn.clientSubmissionId);
        if (submission && (submission.status === 'dispatching' || submission.status === 'active')) {
          conversationSubmissions.updateStatus(submission.id, needsReconciliation ? 'paused' : 'completed', {
            providerTurnId: turn.providerTurnId,
            ...(needsReconciliation ? { pausedReason: 'recovery_required' as const } : {}),
            error: failure,
            ...(!needsReconciliation ? { resolvedAt: interruptedAt } : {}),
            updatedAt: interruptedAt,
          });
        }
      }
      for (const queued of conversationSubmissions.listByConversation(turn.conversationId).filter((submission) => submission.status === 'queued' && !submission.providerTurnId)) {
        conversationSubmissions.updateStatus(queued.id, 'paused', { pausedReason: 'interrupted', updatedAt: interruptedAt });
      }
      conversations.updateAgentRuntime(turn.conversationId, { providerState: needsReconciliation ? 'paused' : 'ready', status: 'open' });
      conversationExecution.recordRecoveryEvent({
        conversationId: turn.conversationId,
        segmentId: segment.id,
        eventKind: needsReconciliation ? `${turn.agentKind}_accepted_turn_requires_reconciliation_after_restart` : 'pi_accepted_turn_interrupted_after_restart',
        payload: { turnId: turn.id, providerTurnId: turn.providerTurnId, submissionId: turn.clientSubmissionId },
        occurredAt: interruptedAt,
      });
      conversationExecution.persistWarning({
        conversationId: turn.conversationId,
        warningKind: needsReconciliation ? `${turn.agentKind}_turn_requires_reconciliation_after_restart` : 'pi_turn_interrupted_after_restart',
        payload: { turnId: turn.id, providerTurnId: turn.providerTurnId },
        occurredAt: interruptedAt,
      });
      recovered = true;
    }
    if (recovered) await db.save();
  };
  const reconcilePausedTurnsAfterRestart = async () => {
    const interruptedAt = now().toISOString();
    let repaired = false;
    for (const turn of conversationTurns.listInProgress()) {
      if (turn.status !== 'dispatching' && turn.status !== 'running' && turn.status !== 'waiting') continue;
      const conversation = conversations.getById(turn.conversationId);
      if (!conversation || conversation.providerState !== 'paused') continue;
      const failure = {
        code: 'ZEUS_TURN_INTERRUPTED_AFTER_RESTART',
        message: 'Zeus 重启后确认该轮已暂停，旧运行状态已收口为中断。',
      };
      conversationTurns.upsert({
        ...turn,
        status: 'interrupted',
        error: failure,
        completedAt: interruptedAt,
        updatedAt: interruptedAt,
      });
      conversationExecution.settleInProgressProcessItems(turn.conversationId, turn.id, interruptedAt);
      conversationExecution.persistWarning({
        conversationId: turn.conversationId,
        warningKind: 'stale_active_turn_interrupted_after_restart',
        payload: { turnId: turn.id, providerTurnId: turn.providerTurnId },
        occurredAt: interruptedAt,
      });
      repaired = true;
    }
    if (repaired) await db.save();
  };
  traceStartup('codex_coordinator_ready');
  /** 先创建本地导入入口，联网核对随后台恢复执行。 */
  let codexLegacyImportService: CodexLegacyImportService | undefined;
  if (executionHostDispatchMayResume && codexNativeEnabled && options.codexLegacyImportRoot) {
    codexLegacyImportService = createCodexLegacyImportService({
      manager: codexAppServerManager,
      db,
      conversations,
      imports: codexLegacyImports,
      sourceRoot: codexExternalAgentHome!,
      allowedProjectRoots: () => projects.list().map((project) => project.localPath),
      commandPath: currentCodexRuntimeCommandPath(),
      providerBinaryVersion: 'user-installed',
      onUpdated: (snapshot) => publishNativeConversationEvent('codex.legacy_import.updated', snapshot),
    });
  }
  (server as ZeusFastifyLifecycle).prepareZeusShutdown = async () => {
    if (readOnlyValidation) return;
    settleCodexPendingOnClose = true;
    startupRecoveryStopping = true;
    await codexLegacyImportService?.close();
    await zeusConversationPluginRuntime?.close();
    await stopStartupProviders();
  };
  if (executionHostDispatchMayResume) await turnChangeSetService.recoverInterruptedOperations();
  traceStartup('turn_changes_ready');
  function recordTaskEvent(input: CreateTaskEventInput) {
    const event = taskEvents.create(input);
    taskEventFileProjectionOutbox.enqueue(event.taskId, event.id, event.createdAt);
    db.afterCommit(() => taskEventFileProjection.schedule(event.taskId));
    return event;
  }

  let telegramPollingService: TelegramPollingService | undefined;
  let telegramMessageSender: TelegramMessageSender | undefined;
  let telegramPollingTimer: ReturnType<typeof setInterval> | undefined;
  const platformMutableState = {
    get appShellSettings() {
      return appShellSettings;
    },
    set appShellSettings(value: AppShellSettingsSnapshot) {
      updateNetworkProxySettings(value.networkProxy);
      appShellSettings = value;
    },
    get codexRemoteControlEnabled() {
      return codexRemoteControlEnabled;
    },
    set codexRemoteControlEnabled(value: boolean) {
      codexRemoteControlEnabled = value;
    },
    get nativeEventSaveTimer() {
      return nativeEventSaveTimer;
    },
    set nativeEventSaveTimer(value: ReturnType<typeof setTimeout> | null) {
      nativeEventSaveTimer = value;
    },
    get removeStorageWriteFaultListener() {
      return removeStorageWriteFaultListener;
    },
    set removeStorageWriteFaultListener(value: (() => void) | null) {
      removeStorageWriteFaultListener = value;
    },
    get runtimeSettings() {
      return runtimeSettings;
    },
    set runtimeSettings(value: RuntimeSettingsSnapshot) {
      runtimeSettings = value;
    },
    get telegramMessageSender() {
      return telegramMessageSender;
    },
    set telegramMessageSender(value: TelegramMessageSender | undefined) {
      telegramMessageSender = value;
    },
    get telegramNotificationSettings() {
      return telegramNotificationSettings;
    },
    set telegramNotificationSettings(value: TelegramNotificationSettingsSnapshot) {
      telegramNotificationSettings = value;
    },
    get telegramPollingService() {
      return telegramPollingService;
    },
    set telegramPollingService(value: TelegramPollingService | undefined) {
      telegramPollingService = value;
    },
    get telegramPollingTimer() {
      return telegramPollingTimer;
    },
    set telegramPollingTimer(value: ReturnType<typeof setInterval> | undefined) {
      telegramPollingTimer = value;
    },
    get telegramSecuritySettings() {
      return telegramSecuritySettings;
    },
    set telegramSecuritySettings(value: TelegramSecuritySettingsSnapshot) {
      telegramSecuritySettings = value;
    },
    get usageRefreshTimer() {
      return usageRefreshTimer;
    },
    set usageRefreshTimer(value: ReturnType<typeof setInterval> | undefined) {
      usageRefreshTimer = value;
    },
  };
  let boundPort: number | null = null;
  const releaseNotesCapabilityPolicy = {
    classification: 'ephemeral_capability',
    ttlMs: 10 * 60 * 1_000,
    maximumEntries: 256,
    oneShot: true,
    durableReplay: false,
    commandLedger: 'not_applicable',
  } as const;
  const releaseNotesCapabilities = new Map<string, { token: string; projectId: string; expiresAt: number; used: boolean }>();
  const releaseNotesAuthorizedRequests = new WeakSet<object>();

  server.decorate('setZeusBoundPort', (port: number) => {
    boundPort = port;
  });

  function createReleaseNotesCapability(input: { runId: string; projectId: string }): { url: string; token: string } {
    if (!boundPort) throw new Error('Zeus 本机服务尚未完成端口绑定，无法创建发布说明能力。');
    pruneReleaseNotesCapabilities();
    const existing = releaseNotesCapabilities.get(input.runId);
    if (existing) {
      if (existing.projectId !== input.projectId || existing.used) {
        throw Object.assign(new Error('发布说明临时能力已存在且不能重置或换项目复用。'), {
          code: 'ZEUS_RELEASE_NOTES_CAPABILITY_REUSE_REJECTED',
        });
      }
      return {
        url: `http://${zeusLocalServerHost}:${boundPort}/api/command-runs/${encodeURIComponent(input.runId)}/release-notes`,
        token: existing.token,
      };
    }
    if (!releaseNotesCapabilities.has(input.runId) && releaseNotesCapabilities.size >= releaseNotesCapabilityPolicy.maximumEntries) {
      throw Object.assign(new Error('发布说明临时能力已达到有界容量，请等待现有命令结束或能力过期。'), {
        code: 'ZEUS_RELEASE_NOTES_CAPABILITY_CAPACITY_EXCEEDED',
      });
    }
    const token = `zeus_release_notes_${randomUUID().replace(/-/gu, '')}${randomUUID().replace(/-/gu, '')}`;
    releaseNotesCapabilities.set(input.runId, {
      token,
      projectId: input.projectId,
      expiresAt: Date.now() + releaseNotesCapabilityPolicy.ttlMs,
      used: false,
    });
    return {
      url: `http://${zeusLocalServerHost}:${boundPort}/api/command-runs/${encodeURIComponent(input.runId)}/release-notes`,
      token,
    };
  }

  function revokeReleaseNotesCapability(runId: string): void {
    releaseNotesCapabilities.delete(runId);
  }

  function pruneReleaseNotesCapabilities(nowMs = Date.now()): void {
    for (const [runId, capability] of releaseNotesCapabilities) {
      if (capability.expiresAt <= nowMs) releaseNotesCapabilities.delete(runId);
    }
  }

  function authorizeReleaseNotesRequest(request: FastifyRequest): boolean {
    pruneReleaseNotesCapabilities();
    const match = request.url.match(/^\/api\/command-runs\/([^/?]+)\/release-notes(?:\?|$)/u);
    if (!match) return false;
    let runId: string;
    try {
      runId = decodeURIComponent(match[1] ?? '');
    } catch {
      return false;
    }
    const capability = releaseNotesCapabilities.get(runId);
    if (!capability || capability.used || capability.expiresAt <= Date.now()) {
      if (capability?.expiresAt && capability.expiresAt <= Date.now()) releaseNotesCapabilities.delete(runId);
      return false;
    }
    if (request.headers.authorization !== `Bearer ${capability.token}`) return false;
    capability.used = true;
    releaseNotesAuthorizedRequests.add(request);
    return true;
  }

  function appendAuditLog(input: Omit<AppendAuditLogInput, 'createdAt'> & { createdAt?: string }): void {
    auditLogs.append({
      ...input,
      createdAt: input.createdAt ?? new Date().toISOString(),
    });
  }

  /** 慢订阅者在有界高水位断开，随后通过耐久游标补拉，避免 Core 为单个窗口无界缓存。 */
  function broadcastRealtimeEvent(event: ZeusRealtimeEvent): void {
    imRealtimeObserver?.(event);
    for (const observe of realtimeObservers) {
      try {
        observe(event);
      } catch (error) {
        // 摘要或交付唤醒失败不能阻断会话事实向其他订阅者传播。
        console.error('本机领域事件订阅处理失败。', event.type, error);
      }
    }
    const encoded = JSON.stringify(event);
    for (const subscriber of eventSubscribers) {
      if (subscriber.readyState !== subscriber.OPEN) continue;
      if ((subscriber.bufferedAmount ?? 0) > realtimeSubscriberHighWaterBytes) {
        conversationEventFlow.observeWebSocketSlowConsumerDisconnect(subscriber.bufferedAmount ?? 0);
        subscriber.close(1013, 'Zeus event consumer exceeded the bounded queue; reconnect and resume by cursor.');
        eventSubscribers.delete(subscriber);
        continue;
      }
      try {
        subscriber.send(encoded);
      } catch {
        subscriber.close(1011, 'Zeus event delivery failed; reconnect and resume by cursor.');
        eventSubscribers.delete(subscriber);
      }
    }
  }

  /** 向本地 WebSocket 订阅者广播真实领域事件；payload 只放业务上下文，绝不包含 API Token。 */
  function publishRealtimeEvent(type: string, payload: Record<string, unknown>): ZeusRealtimeEvent {
    const event: ZeusRealtimeEvent = {
      id: randomUUID(),
      type,
      payload,
      createdAt: new Date().toISOString(),
    };
    broadcastRealtimeEvent(event);
    return event;
  }

  /** 各窗口按实际删除的根目录释放快照，通知失败不改变 Git 已完成的结果。 */
  const stopWorktreeRemovalNotifications = onGitWorktreeRemoved((worktreePath) => {
    try {
      publishRealtimeEvent('git.worktree.removed', { worktreePath });
    } catch (error) {
      console.error('工作树删除通知发送失败。', error);
    }
  });
  server.addHook('onClose', async () => stopWorktreeRemovalNotifications());

  removeStorageWriteFaultListener = db.onWriteFault((snapshot) => {
    const fault = snapshot.fault;
    if (!fault) return;
    publishRealtimeEvent('storage.write_fault', {
      faultId: fault.id,
      kind: fault.kind,
      operation: fault.operation,
      occurredAt: fault.occurredAt,
      readsAvailable: snapshot.readsAvailable,
      writesAllowed: snapshot.writesAllowed,
      recoveryRequiresCoreRestart: fault.recoveryRequiresCoreRestart,
    });
  });

  function recordNativeDeltaFlushFailure(error: unknown): Error {
    const failure = error instanceof Error ? error : new Error(String(error));
    console.error('Zeus 会话增量持久化失败；已隔离本批增量，客户端可通过权威快照恢复。', failure);
    return failure;
  }

  function isNativeSyncEventIdentityConflict(error: unknown): boolean {
    return (
      Boolean(error) &&
      typeof error === 'object' &&
      (
        error as {
          code?: unknown;
        }
      ).code === 'ZEUS_CONVERSATION_SYNC_EVENT_IDENTITY_CONFLICT'
    );
  }

  function requeueNativeDeltaEvents(
    events: ReadonlyArray<{
      type: string;
      payload: Record<string, unknown>;
      byteLength: number;
    }>,
  ): void {
    for (const event of events) {
      const conversationId = typeof event.payload.conversationId === 'string' ? event.payload.conversationId : randomUUID();
      const key = nativeCoalescingEventKey(event.type, conversationId, event.payload) ?? `${conversationId}:${randomUUID()}`;
      const replaced = pendingNativeCoalescibleEvents.get(key);
      if (replaced) pendingNativeCoalescibleBytes -= replaced.byteLength;
      pendingNativeCoalescibleEvents.set(key, event);
      pendingNativeCoalescibleBytes += event.byteLength;
    }
  }

  function flushPendingNativeDeltaEvents(saveAfterAppend = false): void {
    if (nativeDeltaFlushTimer) clearTimeout(nativeDeltaFlushTimer);
    nativeDeltaFlushTimer = null;
    if (pendingNativeCoalescibleEvents.size === 0) return;
    const pending = [...pendingNativeCoalescibleEvents.values()];
    pendingNativeCoalescibleEvents.clear();
    pendingNativeCoalescibleBytes = 0;
    try {
      db.transaction(() => {
        for (const event of pending) {
          const conversationId = typeof event.payload.conversationId === 'string' ? event.payload.conversationId : null;
          if (!conversationId) throw new Error('待持久会话增量事件缺少 conversationId。');
          conversationSyncProtocol.append({ conversationId, type: event.type, payload: event.payload });
        }
      });
    } catch (error) {
      if (!isNativeSyncEventIdentityConflict(error)) {
        requeueNativeDeltaEvents(pending);
        throw recordNativeDeltaFlushFailure(error);
      }
      // 一条旧的内容冲突事件不能毒化整个进程。批事务回滚后逐条重放，
      // 只丢弃能够由 Snapshot V2 重建的冲突过程投影，其余会话继续持久化。
      for (let index = 0; index < pending.length; index += 1) {
        const event = pending[index]!;
        try {
          db.transaction(() => {
            const conversationId = typeof event.payload.conversationId === 'string' ? event.payload.conversationId : null;
            if (!conversationId) throw new Error('待持久会话增量事件缺少 conversationId。');
            conversationSyncProtocol.append({ conversationId, type: event.type, payload: event.payload });
          });
        } catch (eventError) {
          if (isNativeSyncEventIdentityConflict(eventError)) {
            recordNativeDeltaFlushFailure(eventError);
            continue;
          }
          requeueNativeDeltaEvents(pending.slice(index));
          throw recordNativeDeltaFlushFailure(eventError);
        }
      }
    }
    if (saveAfterAppend) void db.save().catch(recordNativeDeltaFlushFailure);
  }

  function scheduleNativeDeltaFlush(): void {
    if (nativeDeltaFlushTimer) return;
    nativeDeltaFlushTimer = setTimeout(() => {
      try {
        flushPendingNativeDeltaEvents(true);
      } catch {
        // flush 已记录失败并保留待发投影；同步异常不能逃逸为未捕获进程异常。
      }
    }, nativeDeltaCoalesceMs);
  }

  /**
   * 广播可能位于调用方 save() 前或后：延后一轮可让前者共享业务提交，后者也能形成事件提交，
   * 避免事件留在未提交事务中直到下一次无关写入。afterCommit 仍保证客户端不会先于 SQLite 看见事件。
   */
  function scheduleNativeEventSave(): void {
    if (nativeEventSaveTimer) return;
    nativeEventSaveTimer = setTimeout(() => {
      nativeEventSaveTimer = null;
      void db.save().catch(recordNativeDeltaFlushFailure);
    }, 0);
  }

  function nativeCoalescingEventKey(type: string, conversationId: string, payload: Record<string, unknown>): string | null {
    const threadId = typeof payload.threadId === 'string' ? payload.threadId : typeof payload.providerThreadId === 'string' ? payload.providerThreadId : null;
    const turnId = typeof payload.turnId === 'string' ? payload.turnId : typeof payload.providerTurnId === 'string' ? payload.providerTurnId : null;
    const itemId = typeof payload.itemId === 'string' ? payload.itemId : typeof payload.providerItemId === 'string' ? payload.providerItemId : null;
    const generationId = typeof payload.generationId === 'string' ? payload.generationId : nativeLocalEventGenerationId;
    if (type === 'conversation.item.delta') {
      if (!threadId || !turnId || !itemId) return null;
      return [type, conversationId, generationId, threadId, turnId, itemId].join(':');
    }
    if (type === 'conversation.turn.change_set.changed') {
      const changeSetId = typeof payload.changeSetId === 'string' ? payload.changeSetId : null;
      if (!turnId || !changeSetId) return null;
      return [type, conversationId, generationId, turnId, changeSetId].join(':');
    }
    if (type === 'conversation.turn.plan.updated') {
      return turnId ? [type, conversationId, generationId, turnId].join(':') : null;
    }
    return [type, conversationId, generationId].join(':');
  }

  function publishNativeConversationEvent(type: string, payload: Record<string, unknown>): void {
    /** 在读取显示位置及路由专家事件前统一 Provider 身份，所有出口使用同一组字段。 */
    payload = {
      ...payload,
      ...(typeof payload.threadId === 'string' ? {} : typeof payload.providerThreadId === 'string' ? { threadId: payload.providerThreadId } : {}),
      ...(typeof payload.turnId === 'string' ? {} : typeof payload.providerTurnId === 'string' ? { turnId: payload.providerTurnId } : {}),
      ...(typeof payload.itemId === 'string' ? {} : typeof payload.providerItemId === 'string' ? { itemId: payload.providerItemId } : {}),
    };
    // 在专家会话重映射前使用工具调用的原始身份，正常完成、失败和中断共用撤销入口。
    const computerTurnId = typeof payload.providerTurnId === 'string' ? payload.providerTurnId : payload.turnId;
    if (type === 'conversation.turn.completed' && typeof payload.conversationId === 'string' && typeof computerTurnId === 'string') {
      void options.browserAutomation?.endComputerUse?.({ conversationId: payload.conversationId, turnId: computerTurnId }).catch((error: unknown) => {
        server.log.error({ err: error }, '撤销已结束轮次的 Computer Use 失败');
      });
    }
    const expertRoute = routeConversationExpertEvent({ type, payload, experts: conversationExperts, turns: conversationTurns });
    if (!expertRoute) return;
    const mappedType = expertRoute.type;
    payload = expertRoute.payload;
    /** 摘要可以提前命名，成功回合用本轮已保存的完整正文补命名。 */
    if (payload.status === 'completed' && !payload.internalOperation && !payload.sourceConversationId && typeof payload.conversationId === 'string' && typeof payload.turnId === 'string') {
      if (mappedType === 'conversation.item.completed' && payload.itemType === 'reasoning') conversationTitles?.schedule(payload.conversationId, 'summary', payload.turnId);
      if (mappedType === 'conversation.turn.completed') conversationTitles?.schedule(payload.conversationId, 'reply', payload.turnId);
    }
    /** 异步问题完成后刷新项目待回复提示，普通条目和文本增量不增加聚合查询。 */
    const asyncQuestionCompleted = mappedType === 'conversation.item.completed' && payload.itemPayload !== null && typeof payload.itemPayload === 'object' && asyncMessageQuestions(payload.itemPayload as Record<string, unknown>).length > 0;
    const conversationIds =
      typeof payload.conversationId === 'string' ? [payload.conversationId] : mappedType === 'conversation.rateLimits.changed' ? conversations.listNativeBoundRecords('codex').map((conversation) => conversation.id) : [];
    if (mappedType === 'conversation.turn.completed' || mappedType === 'conversation.item.started' || mappedType === 'conversation.item.completed') {
      queueMicrotask(() => void zeusConversationPluginRuntime?.observeConversationEvent(mappedType, payload).catch(() => undefined));
    }
    if ((mappedType === 'conversation.turn.started' || mappedType === 'conversation.turn.completed') && typeof payload.conversationId === 'string') {
      for (const [attemptId, operation] of taskConflictAiOperations) {
        if (operation.conversationId !== payload.conversationId) continue;
        if (mappedType === 'conversation.turn.started') {
          operation.running = true;
          continue;
        }
        operation.running = false;
        // 命名冲突开发线由用户在会话中通过“代码交付”提交和合入，回合结束不能自动收口。
        if (payload.status === 'completed' && !taskIntegrationAttempts.getById(attemptId)) {
          scheduleTaskIntegrationAiFinalization(attemptId, operation.conversationId);
        }
      }
    }
    if (shouldRequestConversationQueueDispatch(mappedType, payload) && typeof payload.conversationId === 'string' && dispatchUnifiedConversationQueueHead) {
      const conversationId = payload.conversationId;
      queueMicrotask(() => void dispatchUnifiedConversationQueueHead?.(conversationId).catch(() => undefined));
      const relation = conversationRuntime.getSubagent(conversationId);
      if (relation && mappedType === 'conversation.turn.completed') {
        for (const child of conversationRuntime.listSubagents(relation.rootId)) {
          if (child.conversationId !== conversationId) queueMicrotask(() => void dispatchUnifiedConversationQueueHead?.(child.conversationId).catch(() => undefined));
        }
      }
      if (mappedType === 'conversation.turn.completed') {
        for (const child of conversationRuntime.listSubagents(relation?.rootId ?? conversationId)) queueMicrotask(() => void deliverAutomationResult(child.conversationId));
      }
    }
    const durability = classifyConversationEventDurability(mappedType);
    if (durability !== 'coalescible_process') flushPendingNativeDeltaEvents();
    let appendedDeferredEvent = false;
    for (const conversationId of new Set(conversationIds)) {
      // 实时事件只需要会话元数据；禁止在每个增量事件中加载整段消息历史。
      const conversation = conversations.getRecordById(conversationId);
      if (!conversation || conversation.transportKind !== 'codex_native') continue;
      if (mappedType === 'plugin.mcp.tool_completed') {
        agentCapabilitySnapshots.create({
          agentKind: isManagedAgentKind(conversation.agentKind) ? conversation.agentKind : 'codex',
          transportKind: isAcpAgentKind(conversation.agentKind) ? 'rpc' : isManagedAgentKind(conversation.agentKind) ? 'sdk' : 'app_server',
          supportStatus: 'verified',
          protocolVersion: isAcpAgentKind(conversation.agentKind) ? 'acp' : conversation.agentKind === 'copilot' ? 'copilot-sdk' : conversation.agentKind === 'pi' ? piRuntimeWorkerProtocolVersion : 'app-server',
          capabilities: { tools: { state: 'supported', reason: 'Plugin MCP 工具完成了真实调用。' } },
          evidence: { source: 'plugin_mcp_tool_completed', conversationId, model: conversation.modelId ?? conversation.providerModel ?? null, eventType: mappedType },
          checkedAt: now().toISOString(),
        });
      }
      const generationId = typeof payload.generationId === 'string' ? payload.generationId : nativeLocalEventGenerationId;
      const steeringSubmission = mappedType === 'conversation.submission.steering' && typeof payload.submissionId === 'string' ? conversationSubmissions.getById(payload.submissionId) : undefined;
      /** Provider 写入完成后立即附加同一显示身份，Renderer 不再按到达时间猜位置。 */
      const transcript =
        payload.transcript ??
        (nativeConversationTranscriptItemEventTypes.has(mappedType) && typeof payload.itemId === 'string' && typeof payload.threadId === 'string'
          ? conversationTranscripts.envelopeForSource({
              conversationId,
              sourceDomain: 'provider_item',
              sourceScope: payload.threadId,
              sourceId: payload.itemId,
              facet: providerFacet(typeof payload.itemType === 'string' ? payload.itemType : 'agentMessage'),
            })
          : null);
      /** 子会话仍保留自己的事件身份，目录另按操作归属刷新主会话。 */
      const operationOwnerConversationId =
        conversation.listingScope === 'subagent_internal' &&
        (mappedType === 'conversation.submission.accepted' || mappedType === 'conversation.queue.changed' || mappedType === 'conversation.turn.started' || mappedType === 'conversation.turn.completed')
          ? automationAgentContextFromRelation(conversationRuntime.getSubagent(conversationId))?.ownerConversationId
          : undefined;
      /** 仅在轮次已由运行时正式接纳时查询跨分段模型切换事实，避免未接纳或失败切换误出分割线。 */
      const routeSwitch =
        mappedType === 'conversation.turn.started'
          ? conversationSnapshotV2.readRouteSwitchForTurn(conversationId, {
              submissionId: typeof payload.submissionId === 'string' ? payload.submissionId : null,
              providerTurnId: typeof payload.turnId === 'string' ? payload.turnId : null,
            })
          : null;
      const eventPayload = {
        ...payload,
        ...(operationOwnerConversationId ? { operationOwnerConversationId } : {}),
        ...(transcript ? { transcript } : {}),
        ...(routeSwitch ? { routeSwitch } : {}),
        ...(mappedType === 'conversation.tokenUsage.changed' ? { unifiedUsage: conversationExecution.usageSnapshot(conversationId) } : {}),
        ...(mappedType === 'conversation.sessionMetrics.changed' ? { sessionMetrics: conversationExecution.sessionMetrics(conversationId) } : {}),
        // 轮次终态同时交付结算后的队列，避免失败卡仍被已结束的提交阻止重试。
        ...(mappedType === 'conversation.queue.changed' || mappedType === 'conversation.turn.completed' ? { queue: toNativeQueueApiSnapshot(conversation) } : {}),
        ...(mappedType === 'conversation.submission.steering' && steeringSubmission
          ? {
              submission: toNativeSubmission(steeringSubmission),
              queue: toNativeQueueApiSnapshot(conversation),
            }
          : {}),
        ...(nativeConversationAttentionEventTypes.has(mappedType) || asyncQuestionCompleted
          ? {
              conversationAttentionState: conversationChoiceQueries.attentionByProject([conversation.projectId])[conversation.projectId] ?? 'idle',
              conversationUnreadCount: conversationChoiceQueries.unreadCountByProject([conversation.projectId])[conversation.projectId] ?? 0,
              conversationTitle: conversation.title,
              hasUnreadAttention: conversation.attentionUnread,
              attentionKind: conversation.attentionKind,
              attentionRevision: conversation.attentionRevision,
            }
          : {}),
        projectId: conversation.projectId,
        conversationId: conversation.id,
        entityRevision:
          (typeof payload.entityRevision === 'number' && Number.isSafeInteger(payload.entityRevision)) || (typeof payload.entityRevision === 'string' && payload.entityRevision)
            ? payload.entityRevision
            : typeof payload.revision === 'number' && Number.isSafeInteger(payload.revision)
              ? payload.revision
              : typeof payload.updatedAt === 'string' && payload.updatedAt
                ? payload.updatedAt
                : conversation.updatedAt,
        ...(typeof payload.threadId === 'string' ? { threadId: payload.threadId } : conversation.providerThreadId ? { threadId: conversation.providerThreadId } : {}),
        generationId,
      } satisfies Record<string, unknown>;
      if (durability === 'coalescible_process') {
        const key = nativeCoalescingEventKey(mappedType, conversationId, eventPayload);
        if (key) {
          const byteLength = Buffer.byteLength(JSON.stringify({ type: mappedType, payload: eventPayload }), 'utf8');
          if (byteLength > conversationEventFlowBudgets.sqlite.maximumEventBytes) {
            conversationEventFlow.observeFailClosed();
            throw Object.assign(new Error('会话过程事件超过 SQLite 待提交队列的单事件预算；完整内容必须使用句柄。'), {
              code: 'ZEUS_CONVERSATION_EVENT_SQLITE_BUDGET_EXCEEDED',
            });
          }
          const existing = pendingNativeCoalescibleEvents.get(key);
          if (
            (!existing && pendingNativeCoalescibleEvents.size >= conversationEventFlowBudgets.sqlite.maximumCoalescingKeys) ||
            pendingNativeCoalescibleBytes - (existing?.byteLength ?? 0) + byteLength > conversationEventFlowBudgets.sqlite.maximumPendingBytes
          ) {
            flushPendingNativeDeltaEvents();
          }
          // 删除后再写入，保持跨实体过程事件的最后到达顺序；同一稳定实体只保留最新累计投影。
          const replaced = pendingNativeCoalescibleEvents.get(key);
          if (replaced) pendingNativeCoalescibleBytes -= replaced.byteLength;
          pendingNativeCoalescibleEvents.delete(key);
          pendingNativeCoalescibleEvents.set(key, { type: mappedType, payload: eventPayload, byteLength });
          pendingNativeCoalescibleBytes += byteLength;
          conversationEventFlow.observeHighWater('sqlite', pendingNativeCoalescibleBytes, pendingNativeCoalescibleEvents.size);
          if (replaced) conversationEventFlow.observeCoalescedProcessEvent();
          scheduleNativeDeltaFlush();
          continue;
        }
        flushPendingNativeDeltaEvents();
      }
      const appendEvent = () => conversationSyncProtocol.append({ conversationId, type: mappedType, payload: eventPayload });
      if (durability === 'critical_fact') db.commitCriticalFactSync(appendEvent);
      else {
        appendEvent();
        appendedDeferredEvent = true;
      }
    }
    if (appendedDeferredEvent) scheduleNativeEventSave();
  }

  function publishGitDiffUpdatedEvent(diff: GitDiffSummary, projectId?: string): void {
    publishRealtimeEvent('git.diff.updated', {
      projectId,
      isRepository: diff.isRepository,
      fileCount: diff.files.length,
      files: diff.files,
      diffTextLength: diff.diffText.length,
    });
  }

  function persistReadonlyGitDiffSnapshot(input: { projectId: string; taskId: string; diff: GitDiffSummary }): void {
    gitSnapshots.createSnapshot({
      projectId: input.projectId,
      taskId: input.taskId,
      snapshotType: 'readonly_diff',
      status: {
        isRepository: input.diff.isRepository,
        fileCount: input.diff.files.length,
        diffTextLength: input.diff.diffText.length,
      },
      createdAt: new Date().toISOString(),
    });
    for (const change of buildReadonlyGitChanges(input.diff)) {
      gitSnapshots.createChange({
        projectId: input.projectId,
        taskId: input.taskId,
        filePath: change.filePath,
        changeType: change.changeType,
        additions: change.additions,
        deletions: change.deletions,
        createdAt: new Date().toISOString(),
      });
    }
  }

  // 延迟绑定用于打破工厂循环，依赖只能在其 owner 装配完成后被调用。
  // eslint-disable-next-line prefer-const
  let supportOperations!: ReturnType<typeof createLocalServerSupportOperations>;
  // eslint-disable-next-line prefer-const
  let conversationOperations!: ReturnType<typeof createConversationApplicationOperations>;
  /** 结果交回失败只影响对应任务，保留持久结果供完成事件或启动恢复再次核对。 */
  async function deliverAutomationResult(conversationId: string): Promise<void> {
    try {
      await conversationOperations.resumeAutomationCompletion(conversationId);
    } catch (error) {
      const relation = conversationRuntime.getSubagent(conversationId);
      if (relation)
        publishNativeConversationEvent('conversation.native.error', {
          conversationId: relation.parentId,
          error: 'ZEUS_AUTOMATION_RESULT_DELIVERY_FAILED',
          message: redactSensitiveText(error instanceof Error ? error.message : '操作任务结果未能自动交回，请查看智能体结果。').text,
        });
    }
  }
  // eslint-disable-next-line prefer-const
  let projectGitQueries!: ProjectGitQueryApplication;
  // eslint-disable-next-line prefer-const
  let conversationCapabilityQueries!: ConversationCapabilityQueryApplication;
  const taskRuntimeOperations = createTaskRuntimeOperations({
    conversationExecution,
    conversationSnapshotV2,
    aiRuntimeManager,
    appendAuditLog,
    buildRuntimeProcessEnv: (...args: Parameters<ReturnType<typeof createLocalServerSupportOperations>['buildRuntimeProcessEnv']>) => supportOperations.buildRuntimeProcessEnv(...args),
    codexAppServerManager,
    codexExternalAgentHome,
    codexNativeCoordinator,
    codexNativeEnabled,
    conversationCapabilityQueries: {
      /** 运行预检与界面共用本地能力目录；仅选中 Codex 时才由运行预检准备该服务。 */
      readConversation: (...args: Parameters<ConversationCapabilityQueryApplication['readConversation']>) => conversationCapabilityQueries.readConversation(...args),
    },
    conversations,
    createNonCodexTaskRuntimeInvocation: (...args: Parameters<ReturnType<typeof createLocalServerSupportOperations>['createNonCodexTaskRuntimeInvocation']>) => supportOperations.createNonCodexTaskRuntimeInvocation(...args),
    createTaskRuntimeConversation: (...args: Parameters<ReturnType<typeof createLocalServerSupportOperations>['createTaskRuntimeConversation']>) => supportOperations.createTaskRuntimeConversation(...args),
    createTaskRuntimePrompt: (...args: Parameters<ReturnType<typeof createLocalServerSupportOperations>['createTaskRuntimePrompt']>) => supportOperations.createTaskRuntimePrompt(...args),
    createTelegramRuntimeConfirmation: (...args: Parameters<ReturnType<typeof createLocalServerSupportOperations>['createTelegramRuntimeConfirmation']>) => supportOperations.createTelegramRuntimeConfirmation(...args),
    currentCodexRuntimeCommandPath,
    db,
    getProjectGitQueries: () => projectGitQueries,
    handleTelegramBusinessCommand: (...args: Parameters<ReturnType<typeof createLocalServerSupportOperations>['handleTelegramBusinessCommand']>) => supportOperations.handleTelegramBusinessCommand(...args),
    localLogDirectory,
    normalizeNativeConversationAttachments: (value: unknown, projectLocalPath: string) => conversationOperations.normalizeNativeConversationAttachments(value, projectLocalPath),
    now,
    platformMutableState,
    portableContexts,
    projects,
    publishRealtimeEvent,
    readGitDiff,
    readProjectConfig: (...args: Parameters<ReturnType<typeof createLocalServerSupportOperations>['readProjectConfig']>) => supportOperations.readProjectConfig(...args),
    readTelegramToken: (...args: Parameters<ReturnType<typeof createLocalServerSupportOperations>['readTelegramToken']>) => supportOperations.readTelegramToken(...args),
    recordTaskEvent,
    redactSensitiveText,
    resolveCodexModel: () => conversationOperations.resolveCodexModel(),
    resolveTaskManagementStatusConfigForProject,
    runtimeSessions,
    taskAttachmentRoot,
    taskPushContentAttachmentFields: (...args: Parameters<ReturnType<typeof createLocalServerSupportOperations>['taskPushContentAttachmentFields']>) => supportOperations.taskPushContentAttachmentFields(...args),
    taskStatusEventTitle,
    tasks,
    telegramCommandRouteError: (...args: Parameters<ReturnType<typeof createLocalServerSupportOperations>['telegramCommandRouteError']>) => supportOperations.telegramCommandRouteError(...args),
    toConversationHistoryItem,
    trustedConversationAttachmentRoots,
  });
  const {
    resolveConversationCapabilities,
    assertCodexAccountReady,
    readServiceTierOverride,
    normalizeServiceTierForCapability,
    createTaskCodeReviewPrompt,
    buildTaskPushLayoutForTask,
    inspectTaskPushAttachments,
    normalizeTaskPushAttachments,
    normalizeTaskPushSupplementalAttachments,
    resolveTaskPushContextState,
    resolveSelectedTaskPushContext,
    mergeTaskPushAttachmentInputs,
    prepareWorkManagementRuntimeStart,
    invokeWorkManagementRuntimeStart,
    finalizeWorkManagementRuntimeStart,
    startTaskNativeConversation,
    stopRunningTaskRuntimeSessions,
    transitionTaskStatus,
    publishRuntimeSessionEvent,
    publishRuntimeLogEvent,
    publishRuntimeSessionEnded,
    parseTaskSourceContext,
    findProjectByRef,
    moveTaskTowardRunning,
    moveTaskToPushedManagementStatus,
    moveTaskToWaitingConfirmation,
    moveTaskToCancelled,
    parseTelegramLogsArgs,
    formatTelegramTaskLogs,
    formatTelegramTaskDiff,
    requireTelegramPollingService,
  } = taskRuntimeOperations;
  supportOperations = createLocalServerSupportOperations({
    readManagedCodexStandalone,
    NON_CODEX_LEGACY_HISTORY_LIMIT,
    aiRuntimeManager,
    appendAuditLog,
    commandArtifacts,
    commandDefinitions,
    commandRuns,
    conversationChoiceQueries,
    conversations,
    dataLayout,
    db,
    findProjectByRef,
    formatTelegramTaskDiff,
    formatTelegramTaskLogs,
    isNativeApiRecord,
    moveTaskToCancelled,
    moveTaskToWaitingConfirmation,
    moveTaskTowardRunning,
    nativeApiError,
    now,
    options,
    parseTaskSourceContext,
    parseTelegramLogsArgs,
    platformMutableState,
    projectRoot,
    projectionDatabases,
    projects,
    publishRealtimeEvent,
    publishRuntimeSessionEvent,
    recordTaskEvent,
    releaseEnvironment,
    releaseUpdateManifestUrl,
    resolveRegisteredRuntimeAdapter,
    runtimeSessions,
    secretStore,
    server,
    settings,
    startTaskNativeConversation,
    taskEvents,
    tasks,
    telegramCommandRunLogCounts,
    telegramCommandRunMessages,
    telegramConfirmationTtlMs,
    telegramRuntimeConfirmations,
    telegramRuntimeSummaryLogInterval,
    telegramRuntimeSummarySentLogCounts,
  });
  const {
    readTelegramToken,
    notifyTelegramRuntimeProgressSummary,
    telegramTaskNotificationTitle,
    isCriticalTelegramTaskStatus,
    assertTelegramCommandInputKeys,
    parseTelegramNotificationSettingsInput,
    parseTelegramSecuritySettingsInput,
    parseTelegramDispatchPreviewInput,
    telegramCommandRouteError,
    isExplicitTelegramApiRejection,
    normalizeImportedTelegramNotificationSettings,
    normalizeImportedTelegramSecuritySettings,
    getProjectDatabasePasswordSecretKey,
    readProjectDatabaseSecretSnapshot,
    readProjectConfig,
    buildRuntimeProcessEnv,
    markRuntimeSessionConversationsInactive,
    persistRuntimeConversationSummary,
    stopPersistedOrphanRuntimeSession,
    recoverPersistedRuntimeSessions,
    buildReleaseStatusSnapshot,
    buildReleaseUpdateStatus,
    readProjectVersion,
    isAuthorizedRealtimeRequest,
    getTelegramPollingService,
    notifyTelegramCommandRunLog,
    notifyTelegramCommandRunSession,
    createTaskRuntimePrompt,
    resolveExistingRuntimeSessionAdapter,
    resolveNonCodexLiveSession,
    shouldReconnectTaskConversationRuntime,
    reconnectNonCodexLegacyConversationRuntime,
  } = supportOperations;
  if (executionHostDispatchMayResume) {
    await recoverPersistedRuntimeSessions();
    // 恢复后的进程事实同步到原命令卡，不能让失联命令一直显示运行中。
    for (const session of runtimeSessions.list()) {
      if (session.status === 'lost' || session.status === 'orphan_detected') persistConversationCommandEvidence(toAiRuntimeSession(session));
    }
    await db.save();
  }
  traceStartup('runtime_sessions_ready');

  /** 标题生成复用当前宿主模型连接，生命周期独立于主会话。 */
  conversationTitles = createConversationTitleGeneration({
    db,
    conversations,
    submissions: conversationSubmissions,
    snapshots: conversationSnapshotV2,
    tasks,
    taskEvents,
    modelConnections,
    antigravity: antigravityNativeCoordinator.antigravityDriver,
    codexOptions: () => ({ commandPath: currentCodexRuntimeCommandPath(), codexHome: options.codexHome ?? dataLayout.codexHome, ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}) }),
    publish: (type, payload) => (type.startsWith('conversation.') ? publishNativeConversationEvent(type, payload) : publishRealtimeEvent(type, payload)),
    onFailure: (conversationId) => server.log.warn({ conversationId }, '会话自动命名未取得结果'),
  });
  server.addHook('onClose', () => conversationTitles?.close());

  conversationOperations = createConversationApplicationOperations({
    conversationSources,
    htmlArtifactsDirectory,
    settings,
    conversationGoals,
    aiRuntimeManager,
    copilotRuntimeManager,
    copilotNativeCoordinator,
    antigravityNativeCoordinator,
    grokNativeCoordinator,
    artifactStore,
    appendAuditLog,
    assertCodexAccountReady,
    assertDeliveryConflictConversationOpen,
    buildTaskPushLayoutForTask,
    codexAppServerManager,
    codexExternalAgentHome,
    codexNativeCoordinator,
    codexNativeEnabled,
    zeusSkillService,
    zeusPluginService,
    zeusConversationPluginRuntime,
    conversationChoiceQueries,
    conversationExecution,
    commandDeliveries,
    conversationExperts,
    conversationRuntime,
    conversationExecutionCoordinator,
    conversationPlanActions,
    conversationProviderItems,
    conversationRequests,
    conversationSubmissions,
    conversationTranscripts,
    conversationTurns,
    conversations,
    digitalEmployees,
    countDirectProjectActiveWritableConversations: (...args: Parameters<typeof countDirectProjectActiveWritableConversations>) => countDirectProjectActiveWritableConversations(...args),
    createTaskCodeReviewPrompt,
    createTaskRuntimePrompt,
    currentCodexRuntimeCommandPath,
    db,
    dispatchUnifiedConversationQueueHead,
    idempotencyRequests,
    isPathInsideProjectRoot,
    mergeTaskPushAttachmentInputs,
    mirrorTaskEnvironmentContainer,
    modelConnections,
    moveTaskToPushedManagementStatus,
    moveTaskTowardRunning,
    nativeIdempotentInFlight,
    normalizeServiceTierForCapability,
    normalizeTaskPushAttachments,
    normalizeTaskPushSupplementalAttachments,
    now,
    options,
    overlayTaskEnvironmentSharedPaths,
    piNativeCoordinator,
    platformMutableState,
    prepareTaskIntegrationAiAttempt: (...args: Parameters<typeof prepareTaskIntegrationAiAttempt>) => prepareTaskIntegrationAiAttempt(...args),
    projectRepositories,
    projectRoot,
    projectSharedPaths,
    projects,
    publishNativeConversationEvent,
    publishRealtimeEvent,
    readProjectConfig,
    readServiceTierOverride,
    readTaskWorkspaceReview: (...args: Parameters<typeof readTaskWorkspaceReview>) => readTaskWorkspaceReview(...args),
    reconnectNonCodexLegacyConversationRuntime,
    recordTaskEvent,
    redactSensitiveText,
    resolveConversationCapabilities,
    resolveNonCodexLiveSession,
    resolveSelectedTaskPushContext,
    resolveTaskEnvironmentWritableRoots,
    resolveTaskIntegrationRequest: (...args: Parameters<typeof resolveTaskIntegrationRequest>) => resolveTaskIntegrationRequest(...args),
    resolveTaskManagementStatusConfigForProject,
    resolveTaskPushEnvironment: (...args: Parameters<typeof resolveTaskPushEnvironment>) => resolveTaskPushEnvironment(...args),
    resolveTaskPushExecutionCapabilities: (...args) => resolveTaskPushExecutionCapabilities(...args),
    shouldReconnectTaskConversationRuntime,
    taskConflictAiOperations,
    taskConversationExecutionContextPromises,
    taskConversationReopenInProgressIds,
    taskEnvironments,
    taskIntegrationAttempts,
    taskIntegrations,
    taskManagementStatusIsTerminal,
    taskStages,
    taskConflictExecutionForConversation,
    taskConversationExecutionWorkspaceMode,
    resolveNativeConversationExecutionRoot,
    ensureNativeConversationExecutionContext,
    taskWorkspaces,
    tasks,
    toConversationHistoryItem,
    transitionTaskStatus,
    trustedConversationAttachmentRoots,
  });
  dispatchQueuedExpertRound = conversationOperations.dispatchExpertRound;
  const {
    archiveNativeConversation,
    restoreNativeConversation,
    toNativeSubmission,
    toNativeServerRequest,
    conversationGoalCapability,
    toNativeQueueApiSnapshot,
    inferNativeConversationSnapshotState,
    requireNativeQueueConversation,
    executeConversationDispatchMessage,
    prepareConversationQueueReroute,
    applyConversationQueueReroute,
    executeConversationDispatchRequestResponse,
    executeProjectConversationIdempotent,
    executeTaskConversationIdempotent,
    recoverExpertRounds,
    startNativeTaskConversationFromPlan,
    resolveDefaultModelServiceTierPlan,
    toNativeDurableAcceptance,
    toNativeInterruptAcceptance,
    sendNativeConversationApiError,
    parseProjectGitAction,
    assertRequestedAgentKind,
    parseConversationPermissionMode,
    providerTurnClientMessageId,
  } = conversationOperations;
  submitPluginHookContinuation = conversationOperations.submitPluginHookContinuation;
  const gitIntegrationOperations = createGitIntegrationOperations({
    archiveWorktreeHtml: (conversationIds, worktrees) => archiveReferencedWorktreeHtml(conversationAttachmentRoot, conversationResources, conversationIds, worktrees),
    interruptConversationTurn: (conversation, providerTurnId) =>
      isManagedAgentKind(conversation.agentKind) ? managedCoordinatorFor(conversation.agentKind).interruptTurn({ conversation, providerTurnId }) : codexNativeCoordinator.interruptTurn({ conversationId: conversation.id, providerTurnId }),
    settings,
    aiRuntimeManager,
    stopPersistedOrphanRuntimeSession,
    appendAuditLog,
    codexNativeCoordinator,
    conversationSubmissions,
    conversationTurns,
    conversations,
    db,
    executeTaskConversationIdempotent,
    getProjectGitQueries: () => projectGitQueries,
    readTaskBranchPrefix: () => appShellSettings.taskBranchPrefix,
    mirrorTaskEnvironmentContainer,
    now,
    overlayTaskEnvironmentSharedPaths,
    parseConversationPermissionMode,
    parseProjectGitAction,
    persistReadonlyGitDiffSnapshot,
    projectRepositories,
    projectSharedPaths,
    projects,
    publishGitDiffUpdatedEvent,
    publishRealtimeEvent,
    readGitDiff,
    recordTaskEvent,
    resolveConversationCapabilities,
    resolveDefaultModelServiceTierPlan,
    resolveTaskEnvironmentWritableRoots,
    runtimeSessions,
    sendNativeConversationApiError,
    startNativeTaskConversationFromPlan,
    taskConflictAiOperations,
    taskEnvironments,
    taskIntegrationAttempts,
    taskIntegrations,
    taskWorkspaces,
    tasks,
  });
  const {
    mapTaskRepositoriesWithConcurrency,
    countDirectProjectActiveWritableConversations,
    resolveTaskPushExecutionCapabilities,
    resolveTaskPushEnvironment,
    countTaskWorkspaceActiveConversations,
    readTaskWorkspaceReview,
    readTaskWorkspaceSnapshot,
    reconcileTaskRepositories,
    unavailableTaskWorkspaceSnapshot,
    inspectTaskTerminalCleanup,
    prepareConversationArchive,
    closeTaskResourcesForTerminalStatus,
    resolveTaskWorkspaceRequest,
    resolveTaskIntegrationRequest,
    prepareWorkspaceGitCommand,
    executeWorkspaceGitCommand,
    isWorkspaceGitExplicitRejection,
    sendWorkspaceGitCommandError,
    sendTaskGitApiError,
    prepareTaskIntegrationAiAttempt,
    retryTaskIntegrationAiPreparation,
    failTaskIntegrationAiPreparation,
    scheduleTaskIntegrationAiFinalization,
    finalizeTaskIntegrationAfterAi,
  } = gitIntegrationOperations;
  /** 受管命令按原轮次保存真实退出证据，短等待结束不能被记为命令成功。 */
  function persistConversationCommandEvidence(session: AiRuntimeSession): void {
    /** 仅投影模型创建的进程，用户终端继续使用自己的运行记录。 */
    const binding = conversationRuntime.getProcess(session.id);
    /** 后台进程可能跨轮次结束，证据始终归属创建它的原轮次。 */
    const turn = binding ? conversationTurns.getById(binding.turnId) : null;
    if (!binding || !turn?.providerThreadId || !turn.providerTurnId) return;
    /** 命令正文来自受管执行参数，不把沙箱启动器作为用户命令。 */
    const command = redactSensitiveText(session.args.at(-1) ?? '').text;
    /** 全量输出继续保存在受管日志，证据仓库仅保留有界摘要。 */
    const output = redactSensitiveText(
      runtimeSessions
        .listRecentLogs(session.id, 128, 64 * 1024)
        .filter((entry) => entry.stream !== 'system')
        .map((entry) => entry.text)
        .join(''),
    ).text;
    /** 稳定进程身份防止轮询或后续输入重复创建命令证据。 */
    const evidence = {
      conversationId: binding.conversationId,
      turnId: binding.turnId,
      providerThreadId: turn.providerThreadId,
      providerTurnId: turn.providerTurnId,
      providerItemId: `pi_command:${session.id}`,
      itemType: 'commandExecution' as const,
      phase: 'prework' as const,
      agentKind: 'pi' as const,
      nativeItemId: session.id,
      startedAt: session.startedAt,
      updatedAt: session.endedAt ?? session.startedAt,
      payload: {
        command,
        processId: session.id,
        aggregatedOutput: output,
        exitCode: session.exitCode ?? null,
        ...(session.status === 'lost' || session.status === 'orphan_detected' ? { error: { code: 'ZEUS_COMMAND_OUTCOME_UNKNOWN', message: '宿主重启后无法确认原命令结果；保留日志，不自动重放。' } } : {}),
      },
      textContent: output || command,
    };
    if (session.status === 'running') conversationProviderItems.upsertProgress(evidence);
    else conversationProviderItems.upsertCompleted({ ...evidence, status: session.status === 'exited' && session.exitCode === 0 ? 'completed' : 'failed', completedAt: session.endedAt ?? now().toISOString() });
  }

  function persistRuntimeSession(session: AiRuntimeSession): void {
    const existing = runtimeSessions.getById(session.id);
    if (existing) {
      runtimeSessions.updateStatus(session.id, {
        status: session.status,
        exitCode: session.exitCode ?? null,
        endedAt: session.endedAt ?? null,
        pid: session.pid ?? null,
      });
    } else {
      runtimeSessions.create({
        id: session.id,
        projectId: session.projectId,
        taskId: session.taskId,
        command: session.command,
        args: session.args,
        cwd: session.cwd,
        status: session.status,
        pid: session.pid,
        startedAt: session.startedAt,
      });
    }
    persistConversationCommandEvidence(session);
    if (session.status === 'exited' || session.status === 'failed' || session.status === 'stopped') {
      persistRuntimeConversationSummary(session.id);
      markRuntimeSessionConversationsInactive(session);
      // close 已保证 stdout/stderr 排空；终态发布前合并写入最后一批文件日志。
      try {
        flushRuntimeLogFileWrites();
      } catch (error) {
        runtimePersistenceErrors.push(error);
      }
    }
    if (session.status === 'exited' || session.status === 'failed' || session.status === 'stopped') {
      publishRuntimeSessionEnded(session);
    }
    if (session.status === 'stopped') publishRuntimeSessionEvent('runtime.session.stopped', session);
    writeRuntimeSessionMetadata(session);
    commandCenter.handleRuntimeSessionChange(session);
    void notifyTelegramCommandRunSession(session);
    scheduleRuntimePersistenceSave(session.status !== 'running');
  }

  function persistRuntimeLog(log: AiRuntimeLogEntry, terminalText?: string): void {
    const persisted = runtimeSessions.appendLog(log);
    // 相同日志 ID 的重复回调不得再次写文件、广播、镜像或触发通知。
    if (!persisted.inserted) return;
    const rawChunkPath = queueRuntimeSessionLogFileWrite(log, terminalText);
    terminalEvents.setRawChunkPathByRuntimeLogId(log.id, rawChunkPath);
    publishRuntimeLogEvent(log, terminalText);
    commandCenter.handleRuntimeLog(log);
    void notifyTelegramCommandRunLog(log);
    void notifyTelegramRuntimeProgressSummary(log);
    scheduleRuntimePersistenceSave();
  }

  function scheduleRuntimePersistenceSave(immediate = false): void {
    runtimePersistenceSavePending = true;
    if (immediate) {
      if (runtimePersistenceSaveTimer) clearTimeout(runtimePersistenceSaveTimer);
      runtimePersistenceSaveTimer = undefined;
      commitScheduledRuntimePersistenceSave();
      return;
    }
    if (runtimePersistenceSaveTimer) return;
    runtimePersistenceSaveTimer = setTimeout(() => {
      runtimePersistenceSaveTimer = undefined;
      commitScheduledRuntimePersistenceSave();
    }, 100);
    runtimePersistenceSaveTimer.unref?.();
  }

  function commitScheduledRuntimePersistenceSave(): void {
    if (!runtimePersistenceSavePending) return;
    runtimePersistenceSavePending = false;
    const write = db.save();
    runtimePersistenceWrites.add(write);
    void write
      .catch((error: unknown) => {
        runtimePersistenceErrors.push(error);
      })
      .finally(() => runtimePersistenceWrites.delete(write));
  }

  async function flushRuntimePersistenceWrites(): Promise<void> {
    do {
      if (runtimePersistenceSaveTimer) clearTimeout(runtimePersistenceSaveTimer);
      runtimePersistenceSaveTimer = undefined;
      commitScheduledRuntimePersistenceSave();
      await Promise.allSettled([...runtimePersistenceWrites]);
    } while (runtimePersistenceSavePending || runtimePersistenceSaveTimer || runtimePersistenceWrites.size > 0);
    if (runtimePersistenceErrors.length === 1) throw runtimePersistenceErrors.shift();
    if (runtimePersistenceErrors.length > 1) throw new AggregateError(runtimePersistenceErrors.splice(0), 'AI Runtime 持久化失败。');
  }

  function runtimeSessionDataDirectory(sessionId: string): string {
    return join(runtimeSessionDirectory, sessionId);
  }

  function ensureRuntimeSessionDataDirectory(sessionId: string): string {
    const sessionDirectory = runtimeSessionDataDirectory(sessionId);
    mkdirSync(sessionDirectory, { recursive: true });
    return sessionDirectory;
  }

  function readRuntimeTerminalTail(sessionId: string, maxBytes: number): { text: string; truncated: boolean; startByte: number; totalBytes: number } {
    // 查询前先落下尚在 100ms 合并窗口内的块，避免快照标记已读后遗漏最后一帧。
    flushRuntimeLogFileWrites();
    const path = join(runtimeSessionDataDirectory(sessionId), 'terminal.raw.log');
    if (!existsSync(path)) return { text: '', truncated: false, startByte: 0, totalBytes: 0 };
    const size = statSync(path).size;
    if (size <= 0) return { text: '', truncated: false, startByte: 0, totalBytes: 0 };
    const boundedMaxBytes = Math.min(4 * 1024 * 1024, Math.max(1, Math.trunc(maxBytes)));
    const overlapBytes = Math.min(4 * 1024, Math.max(0, size - boundedMaxBytes));
    const fileOffset = Math.max(0, size - boundedMaxBytes - overlapBytes);
    const buffer = Buffer.allocUnsafe(size - fileOffset);
    const descriptor = openSync(path, 'r');
    let bytesRead = 0;
    try {
      while (bytesRead < buffer.length) {
        const count = readSync(descriptor, buffer, bytesRead, buffer.length - bytesRead, fileOffset + bytesRead);
        if (count <= 0) break;
        bytesRead += count;
      }
    } finally {
      closeSync(descriptor);
    }
    const content = buffer.subarray(0, bytesRead);
    let start = Math.max(0, content.length - boundedMaxBytes);
    while (start < content.length && (content[start]! & 0xc0) === 0x80) start += 1;
    if (fileOffset + start > 0) {
      // 截断点可能落在 ANSI 参数中间；优先从下一条完整控制序列或下一行开始。
      const escapeIndex = content.indexOf(0x1b, start);
      const newlineIndex = content.indexOf(0x0a, start);
      if (escapeIndex >= 0 && escapeIndex - start <= overlapBytes && (newlineIndex < 0 || escapeIndex <= newlineIndex)) start = escapeIndex;
      else if (newlineIndex >= 0 && newlineIndex - start <= overlapBytes) start = newlineIndex + 1;
    }
    const startByte = fileOffset + start;
    return { text: content.subarray(start).toString('utf8'), truncated: startByte > 0, startByte, totalBytes: size };
  }

  function writeRuntimeSessionMetadata(session: AiRuntimeSession): void {
    const sessionDirectory = ensureRuntimeSessionDataDirectory(session.id);
    // metadata.json 只记录真实会话元数据，便于脱离 SQLite 时仍能人工定位终端日志来源。
    writeFileSync(
      join(sessionDirectory, 'metadata.json'),
      `${JSON.stringify(
        {
          sessionId: session.id,
          projectId: session.projectId,
          taskId: session.taskId ?? null,
          command: session.command,
          args: session.args,
          cwd: session.cwd,
          status: session.status,
          pid: session.pid ?? null,
          startedAt: session.startedAt,
          endedAt: session.endedAt ?? null,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  }

  function queueRuntimeSessionLogFileWrite(log: AiRuntimeLogEntry, terminalText?: string): string {
    const sessionDirectory = ensureRuntimeSessionDataDirectory(log.sessionId);
    const batch = runtimeLogFileBatches.get(log.sessionId) ?? [];
    batch.push({ log, terminalText });
    runtimeLogFileBatches.set(log.sessionId, batch);
    if (!runtimeLogFileFlushTimer) {
      runtimeLogFileFlushTimer = setTimeout(() => {
        runtimeLogFileFlushTimer = undefined;
        try {
          flushRuntimeLogFileWrites();
        } catch (error) {
          // 定时批次失败需保留到终态或关闭阶段统一上报，避免异步回调直接击穿进程。
          runtimeLogFileWriteErrors.push(error);
        }
      }, 100);
      runtimeLogFileFlushTimer.unref?.();
    }
    // 每个事件只记录共享追加文件路径，避免为高频 PTY chunk 制造海量小文件。
    return join(sessionDirectory, terminalText === undefined ? 'terminal.normalized.log' : 'terminal.raw.log');
  }

  function flushRuntimeLogFileWrites(): void {
    if (runtimeLogFileFlushTimer) clearTimeout(runtimeLogFileFlushTimer);
    runtimeLogFileFlushTimer = undefined;
    const pending = [...runtimeLogFileBatches];
    runtimeLogFileBatches.clear();
    for (const [sessionId, entries] of pending) {
      if (entries.length === 0) continue;
      try {
        const sessionDirectory = ensureRuntimeSessionDataDirectory(sessionId);
        // 每 100ms 每个会话最多两次追加，避免每个输出块三次同步文件系统调用和海量 chunks 小文件。
        appendFileSync(join(sessionDirectory, 'terminal.raw.log'), entries.map((entry) => entry.terminalText ?? '').join(''), 'utf8');
        appendFileSync(join(sessionDirectory, 'terminal.normalized.log'), entries.map(({ log }) => `${log.createdAt} [${log.stream}] ${log.text}${log.text.endsWith('\n') ? '' : '\n'}`).join(''), 'utf8');
      } catch (error) {
        runtimeLogFileWriteErrors.push(error);
      }
    }
    if (runtimeLogFileWriteErrors.length === 1) throw runtimeLogFileWriteErrors.shift();
    if (runtimeLogFileWriteErrors.length > 1) throw new AggregateError(runtimeLogFileWriteErrors.splice(0), 'AI Runtime 文件日志写入失败。');
  }

  const platformRoutes = await registerLocalServerPlatformRoutes({
    agentRuntimeRegistry,
    server,
    prepareConversationArchive,
    // 计划修改与普通消息共用附件授权校验。
    normalizeNativeConversationAttachments: conversationOperations.normalizeNativeConversationAttachments,
    listConversationSubagents: conversationOperations.listConversationSubagents,
    stopConversationSubagents: conversationOperations.stopConversationSubagents,
    conversationRuntime,
    zeusLocalServerHost,
    archiveNativeConversation,
    buildRuntimeProcessEnv,
    commandDeliveries,
    createReleaseNotesCapability,
    publishRuntimeSessionEvent,
    resolveExistingRuntimeSessionAdapter,
    resolveRegisteredRuntimeAdapter,
    runtimeSessions,
    stopPersistedOrphanRuntimeSession,
    taskBoardGroupValues,
    taskBoards,
    taskEvents,
    taskStatusEventTitle,
    terminalEvents,
    readRuntimeTerminalTail,
    activateCurrentCodexConfiguration,
    aiRuntimeManager,
    apiPerformance,
    appShellSettingsKey,
    appendAuditLog,
    applyConversationQueueReroute,
    applyLocalCorsHeaders,
    artifactStore,
    assertRequestedAgentKind,
    assertTelegramCommandInputKeys,
    auditLogs,
    authorizeReleaseNotesRequest,
    getBoundPort: () => boundPort,
    buildReleaseStatusSnapshot,
    buildReleaseUpdateStatus,
    closeTaskResourcesForTerminalStatus,
    codexAppServerManager,
    copilotRuntimeManager,
    codexConfigImportService,
    codexHome,
    zeusSkillDefaultCwd: codexHome ?? dataLayout.codexHome,
    zeusSkillService,
    zeusPluginService,
    zeusConversationPluginRuntime,
    dangerouslyBypassPluginHookTrust,
    codexExternalAgentHome,
    codexLegacyImportService,
    codexNativeCoordinator,
    codexNativeEnabled,
    codexPublicCommands,
    codexUsageService,
    commandRuns,
    conversationChoiceQueries,
    conversationExecution,
    conversationExperts,
    retryExpertExecution: conversationOperations.retryExpertExecution,
    conversationAttachmentRoot,
    taskAttachmentRoot,
    conversationCommands,
    conversationDispatchCommands,
    conversationEventFlow,
    conversationGoalCapability,
    conversationGoals,
    conversationPlanActions,
    conversationProviderItems,
    conversationQueueCoreMutations,
    stopContextCompaction: (conversationId, turnId) => conversationExecutionCoordinator.stopContextCompaction(conversationId, turnId),
    conversationRequests,
    conversationResources,
    recoverConversationResources,
    conversationTranscripts,
    conversationSnapshotV2,
    conversationSubmissions,
    conversationSyncProtocol,
    conversationToolResults,
    conversationTurns,
    conversations,
    countTaskWorkspaceActiveConversations,
    currentCodexRuntimeCommandPath,
    dataLayout,
    db,
    dispatchUnifiedConversationQueueHead,
    eventSubscribers,
    setImRealtimeObserver: (listener: ((event: ZeusRealtimeEvent) => void) | undefined) => {
      imRealtimeObserver = listener;
    },
    /** 返回注销函数，宿主关闭后不再接收领域事件。 */
    subscribeRealtimeEvents: (listener: (event: ZeusRealtimeEvent) => void) => {
      realtimeObservers.add(listener);
      return () => realtimeObservers.delete(listener);
    },
    taskWorkspaceIgnoredPaths: gitIntegrationOperations.taskWorkspaceIgnoredPaths,
    taskWorkspaceNestedPaths: gitIntegrationOperations.taskWorkspaceNestedPaths,
    executeConversationDispatchMessage,
    executeConversationDispatchRequestResponse,
    executeProjectConversationIdempotent,
    executeTaskConversationIdempotent,
    executeWorkspaceGitCommand,
    executionHostAppVersion,
    executionHostHandoffs,
    executionHostInstanceId,
    executionHostMutationFence,
    executionHostStopCommands,
    executionHostWork,
    finalizeWorkManagementRuntimeStart,
    flushPendingNativeDeltaEvents,
    flushRuntimeLogFileWrites,
    flushRuntimePersistenceWrites,
    getProjectDatabasePasswordSecretKey,
    getTelegramPollingService,
    gitCommands,
    conversationStartCommands,
    inferNativeConversationSnapshotState,
    inspectTaskPushAttachments,
    inspectTaskTerminalCleanup,
    integrationCommands,
    invokeWorkManagementRuntimeStart,
    isAllowedLocalAppOrigin,
    isAuthorizedRealtimeRequest,
    isConfiguredTaskManagementStatus,
    isCriticalTelegramTaskStatus,
    isExplicitTelegramApiRejection,
    isNativeApiRecord,
    isReadOnlyValidationExternalRead,
    isWorkspaceGitExplicitRejection,
    longTermMemories,
    mapTaskRepositoriesWithConcurrency,
    mapWorkManagementTaskDomainError,
    modelConnections,
    nativeApiError,
    normalizeHeaderValue,
    normalizeTaskPushSupplementalAttachments,
    normalizeImportedTelegramNotificationSettings,
    normalizeImportedTelegramSecuritySettings,
    now,
    options,
    ownsCodexAppServerManager,
    parseTelegramDispatchPreviewInput,
    parseTelegramNotificationSettingsInput,
    parseTelegramSecuritySettingsInput,
    piNativeCoordinator,
    copilotNativeCoordinator,
    antigravityNativeCoordinator,
    grokNativeCoordinator,
    prepareConversationQueueReroute,
    prepareWorkManagementRuntimeStart,
    prepareWorkspaceGitCommand,
    projectRepositories,
    projectRoot,
    projectSharedPaths,
    projectionDatabases,
    projects,
    publishNativeConversationEvent,
    publishRealtimeEvent,
    readManagedCodexStandalone,
    readGitDiff,
    readGitStatus,
    readOnlyValidation,
    readOnlyValidationSkippedCapabilities,
    readProjectConfig,
    readProjectDatabaseSecretSnapshot,
    readProjectVersion,
    readTaskWorkspaceReview,
    readTaskWorkspaceSnapshot,
    reconcileTaskRepositories,
    readTelegramToken,
    recordTaskEvent,
    redactSensitiveText,
    releaseNotesAuthorizedRequests,
    releaseNotesCapabilities,
    requireNativeQueueConversation,
    requireTelegramPollingService,
    resolveNativeConversationExecutionRoot,
    resolveTaskIntegrationRequest,
    resolveTaskManagementStatusConfigForProject,
    resolveTaskPushContextState,
    resolveTaskWorkspaceRequest,
    restoreNativeConversation,
    retryTaskIntegrationAiPreparation,
    finalizeTaskIntegrationAfterAi,
    revokeReleaseNotesCapability,
    runRuntimeLogRetention,
    runtimeEphemeralCapabilities,
    runtimeSessionCommands,
    runtimeSessionDataDirectory,
    runtimeTerminalStatus,
    secretStore,
    sendNativeConversationApiError,
    sendTaskGitApiError,
    sendWorkspaceGitCommandError,
    settings,
    settingsCommands,
    settingsIdentityCatalog,
    settleCodexPendingOnClose,
    stopRunningTaskRuntimeSessions,
    taskConflictAiOperations,
    taskConversationReopenInProgressIds,
    taskEnvironments,
    taskEventFileProjection,
    taskIntegrationAttempts,
    taskIntegrations,
    taskManagementStatusIsTerminal,
    taskStages,
    taskTemplates,
    taskWorkspaces,
    tasks,
    telegramCommandRouteError,
    telegramCommands,
    telegramConfirmationTtlMs,
    platformMutableState,
    telegramNotificationSettingsKey,
    telegramSecuritySettingsKey,
    telegramTaskNotificationTitle,
    toConversationHistoryItem,
    toNativeDurableAcceptance,
    toNativeInterruptAcceptance,
    toNativeQueueApiSnapshot,
    toNativeServerRequest,
    toPassiveRuntimeStatus,
    toSecurityAuditLogEntry,
    turnChangeFiles,
    turnChangeSetService,
    turnChangeSets,
    unavailableTaskWorkspaceSnapshot,
    usageOverviewService,
    scheduleOfficialUsageRefresh,
    usageRefreshingSources,
    waitForUsageRefresh: async () => {
      await Promise.allSettled(usageRefreshes.values());
    },
    workManagementCommands,
    workspaceGitCommands,
    zentaoCredentials,
  });
  const unsubscribeCodexRpcRetries = codexAppServerManager.subscribeRpcRetries((progress) => {
    publishRealtimeEvent('codex.rpc.retrying', { ...progress });
  });
  /** 所有窗口收到目录变更后重新读取，后台失败不冒充更新完成。 */
  const unsubscribeCodexModels = codexAppServerManager.subscribe((event) => {
    if (readOnlyValidation || (event.method !== 'zeus/models/updated' && event.method !== 'zeus/models/sync_failed')) return;
    const state = codexAppServerManager.getState();
    if (state.type !== 'ready' || state.generationId !== event.generationId) return;
    if (event.method === 'zeus/models/updated') {
      void piNativeCoordinator.refreshModelRuntime().catch((error: unknown) => server.log.warn({ err: error }, 'Pi model catalog invalidation failed'));
    }
    // 目录事件仅传递刷新状态，不转发账号或供应商的任意回包。
    publishRealtimeEvent('codex.models.changed', { generationId: event.generationId, succeeded: event.method === 'zeus/models/updated' });
  });
  taskWorkTools = platformRoutes.workTools;
  resumeFailedAgentWork = platformRoutes.resumeFailedAgentWork;
  projectGitQueries = platformRoutes.projectGitQueries;
  conversationCapabilityQueries = platformRoutes.conversationCapabilityQueries;
  const { commandCenter } = platformRoutes;
  const mobileGateway = new MobileGateway({
    ...options.mobileGatewayRuntime,
    planText: (conversationId, turnId, itemId) => {
      const item = conversationProviderItems.getById(itemId);
      return item?.conversationId === conversationId && item.turnId === turnId && item.itemType === 'plan' && item.status === 'completed' ? item.textContent : null;
    },
    providerTurnId: (conversationId, turnId) => {
      const turn = conversationTurns.getById(turnId);
      return turn?.conversationId === conversationId ? turn.providerTurnId : null;
    },
    localTurnId: (conversationId, threadId, providerTurnId) => {
      const turn = conversationTurns.getByProvider(threadId, providerTurnId) ?? conversationTurns.getById(providerTurnId);
      return turn?.conversationId === conversationId ? turn.id : null;
    },
    hasConversationStream: (projectId, conversationId) => {
      const conversation = conversations.getRecordById(conversationId);
      return conversation?.projectId === projectId && conversation.transportKind === 'codex_native';
    },
    taskStatus: (projectId, status) => {
      const configuration = resolveTaskManagementStatusConfigForProject(projectId);
      const definition = configuration.statuses.find((entry) => entry.id === status);
      return {
        label: formatTaskManagementStatusLabel(definition ?? { id: status, label: null }, 'zh-CN'),
        terminal: taskManagementStatusIsTerminal({ projectId, managementStatus: status }),
      };
    },
    core: server,
    apiToken: options.apiToken,
    settings,
    db,
    deliveries: commandDeliveries,
    readOnly: Boolean(readOnlyValidation) || !executionHostDispatchMayResume,
    admissionOpen: () => executionHostMutationFence.state() === 'open',
    audit: (action, deviceId) => appendAuditLog({ actorType: 'local_api', action, resourceType: 'mobile_device', resourceId: deviceId ?? undefined, payload: {} }),
  });
  const publishMobileEvent = (event: ZeusRealtimeEvent) => mobileGateway.publish(event);
  realtimeObservers.add(publishMobileEvent);
  closeLocalServerResources = async () => {
    unsubscribeCodexRpcRetries();
    unsubscribeCodexModels();
    realtimeObservers.delete(publishMobileEvent);
    try {
      await Promise.all([mobileGateway.close(), stopStartupProviders()]);
    } finally {
      try {
        await Promise.all([platformRoutes.close(), zeusConversationPluginRuntime?.close()]);
      } finally {
        zeusPluginService?.close();
      }
    }
  };
  mobileGateway.registerDesktopRoutes();
  server.addHook('onListen', async () => {
    await mobileGateway.restore();
  });

  // Pi 运行内核随 Zeus 进程结束，重启时必须把已接纳但未终结的轮次显式收敛为中断。
  if (executionHostDispatchMayResume) {
    for (const attempt of taskIntegrationAttempts.listByState('preparing')) {
      const conversation = conversations.getById(attempt.conversationId);
      if (!conversation) continue;
      taskConflictAiOperations.set(attempt.id, { conversationId: conversation.id, submissionId: attempt.submissionId, running: false, finalizing: false });
      void retryTaskIntegrationAiPreparation(conversation, attempt).catch((error) =>
        failTaskIntegrationAiPreparation({ attemptId: attempt.id, integrationId: attempt.integrationId }, error instanceof Error ? error.message : '重启后无法恢复冲突准备。'),
      );
    }
    await recoverAcceptedSdkTurnsAfterRestart();
    await reconcilePausedTurnsAfterRestart();
    if (codexNativeEnabled) {
      // 线程归属与已落库回执先在本地恢复，联网核对由各会话的派发入口单独等待。
      conversationTurns.restoreAcceptedThreadBindings();
      await codexNativeCoordinator.reconcilePersistedTerminalSubmissions();
    }
  }
  if (!readOnlyValidation) {
    // 全局门禁只等待本地恢复与宿主交接，不等待旧 Provider 的联网恢复。
    conversationExecution.setDispatchEnabled(executionHostDispatchMayResume);
    await db.save();
  }
  // 所有组合根初始化完成后再启动后台投影；启动失败时不能让异步扫描访问已回滚关闭的数据库，
  // 更不能用次生 “SQLite 已关闭” 覆盖真正的启动错误。
  if (!readOnlyValidation) {
    platformRoutes.recover();
    taskEventFileProjection.recover();
  }
  /** 旧会话在后台核对 Provider，新会话只等待自己的运行环境。 */
  async function recoverStartupProviders(): Promise<void> {
    if (executionHostDispatchMayResume && codexNativeEnabled && codexRemoteControlEnabled) {
      await codexAppServerManager
        .ensureReady({ commandPath: currentCodexRuntimeCommandPath(), ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}), remoteControl: true })
        .then(() => codexAppServerManager.enableRemoteControl())
        .catch(async (error) => {
          auditLogs.append({
            actorType: 'system',
            action: 'codex.remote_control.restore_failed',
            resourceType: 'settings',
            payload: { error: error instanceof Error ? { name: error.name, message: error.message } : { message: String(error) } },
            createdAt: now().toISOString(),
          });
          await db.save();
        });
    }
    if (startupRecoveryStopping) return;
    if (executionHostDispatchMayResume && codexNativeEnabled) {
      try {
        const migration = await migrateLegacyCodexThreads({
          db,
          projects,
          tasks,
          taskEvents,
          runtimeSessions,
          conversations,
          turns: conversationTurns,
          providerItems: conversationProviderItems,
          submissions: conversationSubmissions,
          manager: codexAppServerManager,
          commandPath: currentCodexRuntimeCommandPath(),
          externalAgentHome: codexExternalAgentHome,
        });
        if (migration.imported.length > 0 || migration.existing.length > 0 || migration.archivedSourceConversationIds.length > 0) {
          auditLogs.append({
            actorType: 'system',
            action: 'conversation.legacy_codex_threads.migrate',
            resourceType: 'conversation',
            payload: {
              importedCount: migration.imported.length,
              existingCount: migration.existing.length,
              skippedCount: migration.skipped.length,
              archivedSourceCount: migration.archivedSourceConversationIds.length,
              skippedReasons: migration.skipped.map((entry) => entry.reason),
            },
            createdAt: now().toISOString(),
          });
          await db.save();
        }
      } catch (migrationError) {
        auditLogs.append({
          actorType: 'system',
          action: 'conversation.legacy_codex_threads.migrate_failed',
          resourceType: 'conversation',
          payload: { errorType: migrationError instanceof Error ? migrationError.name : typeof migrationError },
          createdAt: now().toISOString(),
        });
        await db.save();
      }
    }
    traceStartup('legacy_threads_ready');
    if (startupRecoveryStopping) return;
    if (executionHostDispatchMayResume && codexNativeEnabled && options.codexLegacyImportRoot) {
      try {
        await codexLegacyImportService!.recover();
      } catch (recoveryError) {
        auditLogs.append({
          actorType: 'system',
          action: 'conversation.codex_legacy_import.recover_failed',
          resourceType: 'conversation',
          payload: { errorType: recoveryError instanceof Error ? recoveryError.name : typeof recoveryError },
          createdAt: now().toISOString(),
        });
        await db.save();
      }
    }
    traceStartup('legacy_imports_ready');
    if (startupRecoveryStopping) return;
    // 恢复过程可能立即发布 queue.changed。事件投影依赖 platformRoutes 提供的队列序列化器，
    // 必须在组合根完成初始化后再恢复；否则启动期派发失败会触发 TDZ 并让整个 Core 退出。
    if (
      executionHostDispatchMayResume &&
      codexNativeEnabled &&
      (conversations.listNativeBoundRecords('codex').length > 0 ||
        conversationSubmissions.listRecoverable().some((submission) => conversations.getRecordById(submission.conversationId)?.agentKind === 'codex' && (submission.status === 'dispatching' || submission.status === 'active')))
    ) {
      await codexNativeCoordinator.recover();
    }
    traceStartup('codex_recovery_ready');
    // 写出结果未知的候选线程仍需核对原消息身份，不能在首页开放后直接重发。
    await recoverUnifiedOutcomeUnknownSwitches();
    if (startupRecoveryStopping) return;
    if (!readOnlyValidation && executionHostDispatchMayResume) {
      await piNativeCoordinator.recoverGoals();
      await copilotNativeCoordinator.recoverGoals();
      if (startupRecoveryStopping) return;
      await recoverExpertRounds();
      for (const conversation of conversations.listNativeBoundRecords()) {
        if (conversationOperations.readAutomationAgentContext(conversation.id)) await deliverAutomationResult(conversation.id);
      }
    }
  }

  if (!readOnlyValidation && executionHostDispatchMayResume) {
    conversationTitles.recover();
    startupRecovery = recoverStartupProviders().catch(async (error: unknown) => {
      if (startupRecoveryStopping) return;
      // 远端恢复失败保留诊断，不关闭已经完成本地恢复的消息派发。
      auditLogs.append({
        actorType: 'system',
        action: 'conversation.startup_recovery.failed',
        resourceType: 'conversation',
        payload: { errorType: error instanceof Error ? error.name : typeof error, cause: userFacingErrorCause(error) },
        createdAt: now().toISOString(),
      });
      await db.save();
    });
    /** 每个会话独立唤醒，不能等旧 Provider 或目标恢复完成才消费新队首。 */
    const queuedConversationIds = new Set(
      conversationSubmissions
        .listRecoverable()
        .filter((submission) => submission.status === 'queued')
        .map((submission) => submission.conversationId),
    );
    for (const conversationId of queuedConversationIds) {
      queueMicrotask(() => void dispatchUnifiedConversationQueueHead?.(conversationId).catch(() => undefined));
    }
  }
  // 只有 HTTP 真实监听后才开始扫描，构建失败时关闭流程无需等待回填。
  if (!readOnlyValidation) {
    server.addHook('onListen', async () => {
      if (startupRecoveryStopping) return;
      resourceBackfill = backfillConversationResources().catch((error: unknown) => console.error('Zeus 历史资源回填中断。', error));
      if (executionHostDispatchMayResume) {
        scheduleConversationSyncRetention(60_000);
        storageCompaction = clearMcpStartupHistory(db, () => startupRecoveryStopping)
          .then(() => compactStoredCommandOutputs(db, artifactStore, () => startupRecoveryStopping))
          .then(() => compactStoredLargeToolPayloads(db, conversationToolResults, () => startupRecoveryStopping))
          .then(async () => {
            await retireLegacyConversationItems(db, () => startupRecoveryStopping);
          })
          .catch((error: unknown) => console.error('Zeus 历史会话迁移中断。', error));
      }
    });
  }
  traceStartup('routes_ready');
  return server;
}

/** 启动真实本地 HTTP 服务，端口 0 交给系统选择，始终绑定 127.0.0.1。 */
export async function startZeusLocalServer(options: CreateLocalServerOptions): Promise<RunningZeusLocalServer> {
  const server = await createLocalServer(options);
  let address: string;
  try {
    address = await server.listen({ host: zeusLocalServerHost, port: 0 });
  } catch (listenError) {
    const claimedListenError = claimCodexFinalizationOwnership(listenError);
    const cleanupErrors: unknown[] = [];
    try {
      await (server as ZeusFastifyLifecycle).prepareZeusShutdown?.();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await server.close();
    } catch (closeError) {
      cleanupErrors.push(closeError);
    }
    if (cleanupErrors.length > 0) throw claimCodexFinalizationOwnership(new AggregateError([claimedListenError, ...cleanupErrors], 'Zeus local-server listen and cleanup failed.'));
    throw claimedListenError;
  }
  const url = new URL(address);
  const port = Number(url.port);
  (server as FastifyInstance & { setZeusBoundPort?: (port: number) => void }).setZeusBoundPort?.(port);
  return {
    server,
    host: zeusLocalServerHost,
    port,
    baseUrl: `http://${zeusLocalServerHost}:${port}`,
    prepareForShutdown: async () => {
      await (server as ZeusFastifyLifecycle).prepareZeusShutdown?.();
    },
    close: async () => {
      await server.close();
    },
  };
}

function taskStatusEventTitle(status: TaskStatus): string {
  const titles: Record<TaskStatus, string> = {
    draft: '任务回到草稿',
    ready: '任务等待执行',
    running: '任务已开始',
    paused: '任务已暂停',
    waiting_confirmation: '任务等待确认',
    completed: '任务已完成',
    failed: '任务已失败',
    cancelled: '任务已取消',
  };
  return titles[status];
}

function mapWorkManagementTaskDomainError(error: unknown): { statusCode: number; payload: Record<string, unknown> } {
  const code = isObjectLike(error) && typeof Reflect.get(error, 'code') === 'string' ? String(Reflect.get(error, 'code')).slice(0, 160) : 'ZEUS_WORK_MANAGEMENT_TASK_ERROR';
  const rawMessage = error instanceof Error ? error.message : String(error);
  const redacted = redactSensitiveText(rawMessage).text;
  const bytes = Buffer.from(redacted, 'utf8');
  const message =
    bytes.byteLength <= 2_048
      ? redacted
      : `${bytes
          .subarray(0, 2_045)
          .toString('utf8')
          .replace(/\uFFFD$/u, '')}...`;
  const statusCode = code.endsWith('_NOT_FOUND')
    ? 404
    : code.includes('CONFLICT') ||
        code.includes('CHOICE_REQUIRED') ||
        code.includes('REOPEN_REQUIRED') ||
        code.includes('CLEANUP_BUSY') ||
        code.includes('DISABLED') ||
        code.includes('UNAVAILABLE') ||
        code.includes('NOT_AVAILABLE') ||
        code.includes('MISMATCH') ||
        code.includes('BLOCKING_DEFECT') ||
        code.includes('STALE')
      ? 409
      : code.startsWith('ZEUS_INVALID_') || code.endsWith('_INVALID') || code.endsWith('_REQUIRED') || code.includes('_UNSUPPORTED')
        ? 400
        : 500;
  return { statusCode, payload: { error: code, message } };
}

function toPassiveRuntimeStatus(runtimeSettings: RuntimeSettingsSnapshot): {
  name: string;
  command: string;
  available: boolean;
  reason: string;
} {
  const adapters = listAiCliAdapters();
  const selected = adapters.find((adapter) => adapter.id === runtimeSettings.defaultAdapterId) ?? adapters.find((adapter) => adapter.id === 'codex');
  if (selected) {
    return {
      name: selected.name,
      command: selected.command,
      available: false,
      reason: `Zeus 未主动检查 ${selected.displayName}。启动和状态刷新不会扫描或执行外部 CLI；请在 Runtime 适配器中手动检查。`,
    };
  }
  return {
    name: 'Codex CLI',
    command: 'codex',
    available: false,
    reason: 'Zeus 未主动检查外部 CLI。请在 Runtime 适配器中选择目标后手动检查。',
  };
}

function toConversationHistoryItem(conversation: ZeusConversationWithMessagesRecord): ConversationHistoryItem {
  return {
    id: conversation.id,
    projectId: conversation.projectId,
    taskId: conversation.taskId,
    sessionId: conversation.sessionId,
    title: conversation.title,
    summary: conversation.summary,
    status: conversation.status,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    archived: conversation.archived,
    messages: conversation.messages.map((message) => ({
      id: message.id,
      conversationId: message.conversationId,
      role: message.role,
      content: message.content,
      source: message.source,
      metadata: parseJsonObject(message.metadataJson),
      createdAt: message.createdAt,
    })),
  };
}

function buildReadonlyGitChanges(diff: GitDiffSummary): Array<{
  filePath: string;
  changeType: string;
  additions: number;
  deletions: number;
}> {
  const byPath = new Map(diff.fileDiffs.map((file) => [file.newPath, file]));
  return diff.files.map((filePath) => {
    const fileDiff = byPath.get(filePath);
    return {
      filePath,
      changeType: fileDiff?.changeType ?? 'modified',
      additions: fileDiff?.addedLines ?? 0,
      deletions: fileDiff?.deletedLines ?? 0,
    };
  });
}

/** 将数据库审计记录转换为本地 API 响应；payload 只解析对象，避免把异常 JSON 透出给界面。 */
function toSecurityAuditLogEntry(record: ZeusAuditLogRecord): SecurityAuditLogEntry {
  return {
    id: record.id,
    actorType: record.actorType,
    actorRef: record.actorRef,
    action: record.action,
    resourceType: record.resourceType,
    resourceId: record.resourceId,
    payload: parseJsonObject(record.payloadJson),
    createdAt: record.createdAt,
  };
}

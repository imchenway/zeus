import { registerAntigravityAccountRoutes, registerGrokAccountRoutes } from './antigravityAccountRoutes.js';
import { antigravitySessionFile } from './antigravityRequestUsage.js';
import { invokeWorkflowPluginTool } from './workflowToolAdapter.js';
import { GitDeliveryExecution } from './gitDeliveryExecution.js';
import { GitEnvironmentSummaryService } from './gitEnvironmentSummary.js';
import { registerBrowserTranslationRoutes } from './browserTranslationRoutes.js';
import { registerCopilotAccountRoutes } from './copilotAccountRoutes.js';
import type { createPiNativeConversationCoordinator } from './piNativeConversationCoordinator.js';
import { registerTaskReminderService } from './taskReminderService.js';
import { registerNotificationRoutes } from './notificationRoutes.js';
import { repairTaskAttachmentReferences } from './taskAttachmentLifecycle.js';
import { resolveContextCapacityPolicy } from './contextCapacitySupport.js';
import { resolveArchivedTaskManagementStatus, type ArchivedProjectTaskStatuses } from './taskManagementStatusMigration.js';
import { resolveConversationGitRepository, resolveConversationGitWorkspace, resolveRecoveredConversationGitRepositories } from './conversationGitWorkspace.js';
import { parseJsonObject, resolveInteractiveRuntimeShell } from './localServerPlatformSupport.js';
import { missingTaskRepositories } from './taskRepositoryMembership.js';
import type { UnavailableTaskRepository } from '@zeus/shared';
import type { AutomationExecutionState, BrowserTranslationModelSource, CommandActor, CodexSubscriptionConnectionDiagnostic, FilePreviewIntent, FilePreviewRequest, InputSuggestionModelOption } from '@zeus/shared';
import { DefectWorkflowRepository, EmployeeMemoryProposalRepository, InputSuggestionJobRepository, migrateEmployeeAutomationsToUnified, WorkArtifactRepository } from '@zeus/storage';
import { WorkArtifactDelivery } from './workArtifactDelivery.js';
import type { TaskWorkToolPort } from './taskWorkDynamicTools.js';
import { TaskWorkPlanningRepository, TaskWorkReviewRepository, TaskWorkDeploymentRepository } from '@zeus/storage';
import { hasDatabaseUriPassword } from './projectCore.js';
import { createAutomationConversationDispatch } from './automationConversationDispatch.js';
import { createAutomationNotificationService } from './automationNotificationService.js';
import { probeCodexConversation } from './codexConnectionDiagnostic.js';
import { modelConnectionWebsiteIconOrigin, readModelConnectionWebsiteIcon } from './modelConnectionWebsiteIcon.js';
import {
  checkAiCliAdapter,
  powerShellCommandArguments,
  resolveInteractiveShell,
  spawnManagedProcess,
  type AiCliAdapterStatus,
  type AgentRuntimeRegistry,
  type CodexRuntimeMaintenanceControl,
  type CodexModelCapability,
  type CodexRemoteControlStatus,
  type CopilotRuntimeManager,
  createAiRuntimeSessionManager,
  isNonCodexAiCliAdapterId,
  isManagedAgentKind,
  type ManagedAgentKind,
  listAiCliAdapters,
  type SelectableConnectionModel,
  type ModelConnectionRecord,
  modelRef,
  parseModelRef,
} from '@zeus/ai-runtime';
import {
  buildGitPatchExport,
  getGitRepositoryContext,
  getGitBranchHead,
  getGitWorkingContext,
  getGitWorktreeClean,
  getProjectGitCommitDetail,
  getProjectGitPushPreview,
  getProjectGitComparisonDiff,
  getProjectGitRepositorySnapshot,
  getProjectGitHistory,
  withLocalGitObjects,
  getTaskBranchFileDiff,
  getTaskBranchDiffRange,
  getGitFilePreviewSources,
  getTaskWorkspaceFileDiff,
  type GitDiffSummary,
  type GitPatchExport,
  readTaskIntegrationConflict,
} from '@zeus/git-core';
import { normalizeProjectConfig, type ProjectConfigSnapshot, type UpdateProjectConfigBody } from './projectCore.js';
import { getSecretPresenceLabel } from './securityCore.js';
import { automationEventTaskMissing, isCodexServiceTierId, resolveAutomationTaskSelection, temporaryWorkspaceId, type TaskAttachmentReference, type TaskPushParentAttachmentOption } from '@zeus/shared';
import {
  AutomationRunRepository,
  AutomationTaskRepository,
  CommandDefinitionRepository,
  ConversationExecutionRepository,
  ConversationExpertRepository,
  ConversationProviderItemRepository,
  ConversationRepository,
  ConversationResourceRepository,
  type ConversationTranscriptRepository,
  ConversationServerRequestRepository,
  ConversationTurnRepository,
  ConversationWorktreeRecoveryRepository,
  DigitalEmployeeAutomationRepository,
  DigitalEmployeeExecutionRepository,
  DigitalEmployeeProjectEventRepository,
  DigitalEmployeeRepository,
  DigitalEmployeeTemplateRepository,
  DigitalTeamNodeAttemptRepository,
  DigitalTeamWorkflowRunRepository,
  DigitalTeamWorkflowTemplateRepository,
  ImRepository,
  ProjectionDatabaseRuntimeManager,
  ProjectRepository,
  runtimeSessionMayOwnProcess,
  SettingRepository,
  TaskBoardRepository,
  TaskEventRepository,
  type TaskManagementStatus,
  TaskRepository,
  TaskStageRepository,
  TaskWorkDecisionRepository,
  TaskWorkDeliverableRepository,
  TaskWorkItemRepository,
  TaskWorkRunRepository,
  TaskWorkspaceRepository,
  TerminalEventRepository,
  type ZeusConversationRecord,
  type ZeusConversationSubmissionRecord,
  type ZeusProjectRecord,
  type ZeusTaskIntegrationAttemptRecord,
  type ZeusTaskRecord,
  type ZeusTaskEnvironmentRecord,
} from '@zeus/storage';
import { type TaskStatus } from './taskCore.js';
import { createTelegramBotMessageClient, getTelegramConfigurationState, type TelegramMessageSender, type TelegramPollingService } from './telegramAdapter.js';
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { type CodexRemoteControlSnapshot, registerCodexPublicCommandRoutes } from './codexPublicCommandRoutes.js';
import { CodexSubagentQueryApplication } from './codexSubagentQueryApplication.js';
import { registerCodexSubagentQueryRoutes } from './codexSubagentQueryRoutes.js';
import { createCodexSubagentRuntimeReader } from './codexSubagentRuntimeProjection.js';
import { createCommandCenter } from './commandCenter.js';
import { ConversationCapabilityQueryApplication } from './conversationCapabilityQueryApplication.js';
import { ProjectRepositoryDiscoveryService } from './projectRepositoryDiscovery.js';
import { createDigitalEmployeeOrchestrator, type DigitalEmployeeOrchestrator } from './digitalEmployeeOrchestrator.js';
import { type AutomationScheduler, createAutomationScheduler } from './automationScheduler.js';
import { registerAutomationRoutes } from './automationRoutes.js';
import { registerDigitalEmployeeRoutes } from './digitalEmployeeRoutes.js';
import { DigitalTeamWorkflowCoordinator } from './digitalTeamWorkflowCoordinator.js';
import { registerDigitalTeamWorkflowRoutes } from './digitalTeamWorkflowRoutes.js';
import { registerConversationCapabilityQueryRoutes } from './conversationCapabilityQueryRoutes.js';
import { ConversationChoiceQueryApplication } from './conversationChoiceQueryApplication.js';
import { registerConversationChoiceQueryRoutes } from './conversationChoiceQueryRoutes.js';
import { registerConversationCommandRoutes } from './conversationCommandRoutes.js';
import { registerConversationDispatchCommandRoutes } from './conversationDispatchCommandRoutes.js';
import type { NativeConversationAttachmentInput } from './codexNativeConversationContracts.js';
import { ConversationDispatchCommandApplication, conversationDispatchCommandTypes, conversationDispatchInputSha256 } from './conversationDispatchCommandApplication.js';
import { isPathInsideRoot, readConversationFileReview, readConversationResourcePreview } from './conversationResourcePreview.js';
import { type ConversationFileOpenGrant, createConversationFileOpenGrant, toConversationResource, toConversationResourceOpenIntent } from './conversationResources.js';
import { registerConversationSnapshotV2Api } from './conversationSnapshotV2Api.js';
import { registerConversationSyncRoutes } from './conversationSyncRoutes.js';
import { registerExecutionHostControlApi } from './executionHostControlApi.js';
import { createPollingAdmissionPause, registerExecutionHostHandoffApi } from './executionHostHandoffApi.js';
import { registerGitCommandRoutes } from './gitCommandRoutes.js';
import { readTaskIntegrationSnapshot } from './gitIntegrationOperations.js';
import { conversationStartReject, isExplicitConversationStartRejection, registerConversationStartCommandRoutes } from './conversationStartCommandRoutes.js';
import { ConversationStartCommandApplication, conversationStartCommandTypes, conversationStartInputSha256 } from './conversationStartCommandApplication.js';
import { closeHeavyWorkerJobs, heavyWorkerPoolSnapshot } from './heavyWorkerPool.js';
import type {
  DashboardSnapshot,
  ConversationHistoryItem,
  ConversationHistoryPage,
  ProjectDatabaseSecretSnapshot,
  ReleaseStatusSnapshot,
  RuntimeStatusSnapshot,
  SaveProjectDatabaseSecretBody,
  SecurityAuditLogEntry,
  SecurityResetResult,
  SecuritySecretsSnapshot,
  TelegramNotificationSettingsSnapshot,
  TelegramSecuritySettingsSnapshot,
} from './index.js';
import { registerIntegrationCommandRoutes } from './integrationCommandRoutes.js';
import { registerZentaoSyncRoutes } from './zentaoSyncRoutes.js';
import { createZentaoSyncService } from './zentaoSyncService.js';
import { registerImConnectionRoutes } from './imConnectionRoutes.js';
import { ImTelegramService, stableIdentity } from './imTelegramService.js';
import {
  exportLocalBusinessData,
  findInvalidPortableProjectPaths,
  importLocalBusinessData,
  type ImportLocalDataResult,
  type LocalDataExportSnapshot,
  plannedLocalBusinessDataImportCounts,
  validateLocalBusinessDataImport,
} from './localDataTransfer.js';
import {
  type AppShellSettingsSnapshot,
  codexRemoteControlEnabledSettingKey,
  type ImportLocalSettingsBody,
  type ImportLocalSettingsResult,
  type LocalSettingsExportSnapshot,
  normalizeImportedRuntimeSettings,
  patchAppShellSettings,
  projectConfigSettingsPrefix,
  runtimeSettingsKey,
  type UpdateAppShellSettingsBody,
  type UpdateRuntimeSettingsBody,
} from './localServerSettingsNormalization.js';
import { MemoryContextApplicationService, registerMemoryContextApi } from './memoryContextApi.js';
import { ProjectGitQueryApplication } from './projectGitQueryApplication.js';
import { registerProjectGitQueryRoutes } from './projectGitQueryRoutes.js';
import { ProjectQueryApplication } from './projectQueryApplication.js';
import { registerProjectQueryRoutes } from './projectQueryRoutes.js';
import { createCommitCodexPool } from './gitCommitCodexGeneration.js';
import { registerInputSuggestionRoutes } from './inputSuggestionRoutes.js';
import { ContextSourceCatalog } from './contextSourceCatalog.js';
import { createInputSuggestionDiagnosticLog } from './inputSuggestionDiagnostics.js';
import { readGitCommitContext, readCommitFingerprint, resolveCommitRepository, resolveTaskCommitRepository } from './gitCommitContext.js';
import { PassThrough } from 'node:stream';
import { buildGitCommitPrompt, generateGitCommitMessage, normalizeGitCommitMessage } from './gitCommitMessageGeneration.js';
import { generateReleaseNotesWithDeepSeek } from './releaseNotesGeneration.js';
import { registerReleaseUpdateApi } from './releaseUpdateApi.js';
import { compareSemverLike } from './releaseCore.js';
import {
  assertCodexUpdateTarget,
  isManagedCodexStandalone,
  parseRuntimeArgs,
  RuntimeQueryApplication,
  runtimeSessionIsConfirmedTerminal,
  type CodexRuntimeUpdateStatus,
  type RuntimeSettingsSnapshot,
  toAiRuntimeLogEntry,
  toAiRuntimeSession,
} from './runtimeQueryApplication.js';
import { registerRuntimeQueryRoutes } from './runtimeQueryRoutes.js';
import { registerRuntimeSessionCommandRoutes } from './runtimeSessionCommandRoutes.js';
import { type ParsedSettingsCommand, SettingsCommandApplication, settingsCommandHttpError, type SettingsCommandRequest, settingsCommandTypes } from './settingsCommandApplication.js';
import { registerStorageRecoveryPreflightApi } from './storageRecoveryPreflightApi.js';
import { TaskStageApplication } from './taskStageApplication.js';
import { registerTaskStageRoutes } from './taskStageRoutes.js';
import { registerTaskWorkManagement, type TaskWorkManagementController } from './taskWorkManagement.js';
import { telegramChildOperation, TelegramCommandApplication, telegramCommandHttpError, type TelegramCommandRequest, telegramCommandTypes } from './telegramCommandApplication.js';
import { registerTelegramPollingApi } from './telegramPollingApi.js';
import { registerTelegramSettingsRoutes } from './telegramSettingsRoutes.js';
import { changeSetErrorStatus, errorCode as turnChangeSetErrorCode } from './turnChangeSets.js';
import { WorkManagementCommandApplication, workManagementCommandTypes, workManagementInputSha256 } from './workManagementCommandApplication.js';
import { registerWorkManagementCoreCommandRoutes } from './workManagementCoreCommandRoutes.js';
import { WorkManagementCoreOperations } from './workManagementCoreOperations.js';
import { registerWorkManagementProjectCommandRoutes } from './workManagementProjectCommandRoutes.js';
import { WorkManagementProjectOperations } from './workManagementProjectOperations.js';
import { WorkManagementQueryApplication } from './workManagementQueryApplication.js';
import { registerWorkManagementQueryRoutes } from './workManagementQueryRoutes.js';
import { registerWorkManagementTaskCommandRoutes } from './workManagementTaskCommandRoutes.js';
import { WorkManagementTaskEffectService } from './workManagementTaskEffectService.js';
import { WorkManagementTaskOperations } from './workManagementTaskOperations.js';
import { registerWorkspaceGitCommandRoutes } from './workspaceGitCommandRoutes.js';
import { registerZeusPluginRoutes } from './zeusPluginRoutes.js';
import { imInternalCommandRequest } from './localServerPlatformSupport.js';
import { registerGlobalAgentSettingsRoutes } from './globalAgentSettings.js';

export { inspectReadOnlyValidationManifest, verifyReadOnlyValidationDescriptor, type ReadOnlyValidationApplicationIdentity } from './readOnlyValidation.js';

/** 官方安装器使用的稳定版发布元数据入口。 */
const codexLatestReleaseUrl = 'https://releases.openai.com/codex/channels/latest';
/** Zeus 管理的 standalone 由官方安装器原子切换版本。 */
const codexInstallerUrl = process.platform === 'win32' ? 'https://releases.openai.com/codex/install.ps1' : 'https://releases.openai.com/codex/install.sh';
/** 发布元数据只需读取版本标签，限制正文避免异常响应占满内存。 */
const codexReleaseMetadataMaximumBytes = 512_000;
/** 安装脚本体积远小于发布元数据，单独限制避免执行异常响应。 */
const codexInstallerMaximumBytes = 128_000;
/** 官方自更新允许下载和原子切换的最长时间。 */
const codexUpdateTimeoutMs = 5 * 60_000;
/** 远程接管守护进程应在短时间内完成有序退出。 */
const codexRemoteControlStopTimeoutMs = 30_000;
/** 失败诊断只保留有界尾部，避免外部程序输出占满内存或回执。 */
const codexUpdateOutputMaximumBytes = 64 * 1024;

/** 从官方稳定版元数据提取严格版本号，不接受网页或未知标签格式。 */
function parseLatestCodexVersion(value: unknown): string {
  if (!value || typeof value !== 'object' || !('tag_name' in value) || typeof value.tag_name !== 'string') throw new Error('Codex 官方更新信息缺少版本号。');
  /** 官方安装器的稳定标签固定使用 rust-v 前缀。 */
  const match = value.tag_name.match(/^rust-v(\d+\.\d+\.\d+(?:-(?:alpha|beta)(?:\.\d+)*)?)$/u);
  if (!match) throw new Error('Codex 官方更新版本格式无法识别。');
  return match[1]!;
}

/** 仅为 Zeus 管理的安装检查官方稳定版，外部安装不访问发布源。 */
async function checkPublishedCodexUpdate(adapter: AiCliAdapterStatus, checkedAt: string, codexHome: string | undefined): Promise<CodexRuntimeUpdateStatus> {
  /** 安装归属来自实际程序路径，不相信界面提供的安装方式。 */
  const managedInstallation = isManagedCodexStandalone(adapter.resolvedCommandPath, codexHome);
  if (!managedInstallation || !adapter.version) return { adapter, managedInstallation, status: 'unavailable', currentVersion: adapter.version, latestVersion: null, checkedAt };
  /** 单次检查总等待上限，页面不会因公网异常长期锁住。 */
  const signal = AbortSignal.timeout(10_000);
  /** 固定官方 HTTPS 来源且禁止重定向，避免版本判断漂移到未知站点。 */
  const response = await fetch(codexLatestReleaseUrl, { headers: { accept: 'application/json' }, redirect: 'error', signal }).catch((cause: unknown) => {
    throw Object.assign(new Error('无法连接 Codex 官方更新服务。', { cause }), { code: signal.aborted ? 'ZEUS_CODEX_UPDATE_TIMEOUT' : 'ZEUS_CODEX_UPDATE_NETWORK' });
  });
  /** 服务端声明超限时不再读取正文。 */
  const declaredBytes = Number(response.headers.get('content-length') ?? 0);
  if (!response.ok || declaredBytes > codexReleaseMetadataMaximumBytes) {
    await response.body?.cancel();
    throw Object.assign(new Error(response.ok ? 'Codex 官方更新信息超过读取上限。' : `Codex 官方更新服务返回 HTTP ${response.status}。`), { code: 'ZEUS_CODEX_UPDATE_UNAVAILABLE' });
  }
  /** 未声明大小时仍按实际 UTF-8 字节数复验。 */
  const body = await response.text();
  if (Buffer.byteLength(body) > codexReleaseMetadataMaximumBytes) throw Object.assign(new Error('Codex 官方更新信息超过读取上限。'), { code: 'ZEUS_CODEX_UPDATE_UNAVAILABLE' });
  /** 外部 JSON 先保持未知类型，再由版本解析器校验。 */
  let metadata: unknown;
  try {
    metadata = JSON.parse(body);
  } catch (cause) {
    throw Object.assign(new Error('Codex 官方更新信息格式无效。', { cause }), { code: 'ZEUS_CODEX_UPDATE_INVALID' });
  }
  /** 只有通过格式校验的版本才参与比较。 */
  const latestVersion = parseLatestCodexVersion(metadata);
  return {
    adapter,
    managedInstallation,
    status: compareSemverLike(adapter.version, latestVersion) < 0 ? 'available' : 'up_to_date',
    currentVersion: adapter.version,
    latestVersion,
    checkedAt,
  };
}

/** 读取固定官方来源的安装脚本；Zeus 管理的 standalone 无法通过 CLI 自更新。 */
async function readOfficialCodexInstaller(onProgress: (progress: number | null, stage: string) => void, firstInstall: boolean): Promise<Buffer> {
  onProgress(null, 'preparing');
  /** 安装脚本和资产下载共用更新总等待上限。 */
  const signal = AbortSignal.timeout(codexUpdateTimeoutMs);
  /** 直接访问最终官方地址且禁止重定向，避免执行未知站点内容。 */
  const response = await fetch(codexInstallerUrl, { headers: { accept: 'text/plain' }, redirect: 'error', signal }).catch((cause: unknown) => {
    throw Object.assign(new Error('无法下载 Codex 官方安装脚本。', { cause }), { code: signal.aborted ? 'ZEUS_CODEX_UPDATE_TIMEOUT' : 'ZEUS_CODEX_UPDATE_NETWORK' });
  });
  /** 响应必须成功且满足脚本大小上限。 */
  const declaredBytes = Number(response.headers.get('content-length') ?? 0);
  if (!response.ok || declaredBytes > codexInstallerMaximumBytes) {
    await response.body?.cancel();
    throw Object.assign(new Error(response.ok ? 'Codex 官方安装脚本超过读取上限。' : `Codex 官方安装服务返回 HTTP ${response.status}。`), { code: 'ZEUS_CODEX_UPDATE_UNAVAILABLE' });
  }
  /** 未声明大小时仍按实际字节数复验。 */
  const script = Buffer.from(await response.arrayBuffer());
  if (script.byteLength > codexInstallerMaximumBytes) throw Object.assign(new Error('Codex 官方安装脚本超过读取上限。'), { code: 'ZEUS_CODEX_UPDATE_UNAVAILABLE' });
  /** 成功状态不能替代脚本身份，拒绝 HTML 或未知正文。 */
  const header = script.subarray(0, Math.min(script.byteLength, 4_096)).toString('utf8');
  let source = script.toString('utf8');
  if (process.platform === 'win32') {
    if (!script.toString('utf8').includes('$ReleasesBaseUri = "https://releases.openai.com/codex"') || !script.toString('utf8').includes('CODEX_RELEASE'))
      throw Object.assign(new Error('Codex 官方 Windows 安装脚本格式无法识别。'), { code: 'ZEUS_CODEX_UPDATE_INVALID' });
    if (!firstInstall) return script;
    /** 官方脚本完成程序落盘后才进入用户 PATH 和冲突安装处理，首次托管只执行前半段。 */
    const integration = source.indexOf('\nMaybe-HandleConflictingInstall -Conflict $conflictingInstall');
    if (integration < 0) throw Object.assign(new Error('无法确认 Windows 官方安装器的受管安装边界。'), { code: 'ZEUS_CODEX_UPDATE_INVALID' });
    return Buffer.from(source.slice(0, integration + 1));
  }
  if (!header.startsWith('#!/bin/sh\n') || !header.includes('RELEASES_BASE_URL="https://releases.openai.com/codex"')) {
    throw Object.assign(new Error('Codex 官方安装脚本格式无法识别。'), { code: 'ZEUS_CODEX_UPDATE_INVALID' });
  }
  if (firstInstall) {
    /** 首装使用 Zeus 的绝对可执行路径，保留官方校验并跳过外部终端配置。 */
    const shellSetup = '\nadd_to_path\nverify_visible_command\n';
    if (!source.includes(shellSetup)) throw Object.assign(new Error('无法确认官方 Codex 安装器的受管安装边界。'), { code: 'ZEUS_CODEX_UPDATE_INVALID' });
    source = source.replace(shellSetup, '\nverify_visible_command\n');
  }
  /** 只为真实资产下载打开 curl 原生进度；元数据与校验文件继续静默。 */
  /** 修改范围严格限制在官方 download_file 函数。 */
  const downloadFunctionStart = source.indexOf('download_file() {');
  /** download_text 是相邻的下一个官方函数。 */
  const downloadFunctionEnd = source.indexOf('\n}\n\ndownload_text() {', downloadFunctionStart);
  if (downloadFunctionStart < 0 || downloadFunctionEnd < 0) throw Object.assign(new Error('Codex 官方安装脚本缺少下载函数。'), { code: 'ZEUS_CODEX_UPDATE_INVALID' });
  /** 当前函数正文只增加显示选项，不改变来源、超时、目标路径或校验流程。 */
  const downloadFunction = source.slice(downloadFunctionStart, downloadFunctionEnd + 2);
  const instrumentedDownloadFunction = downloadFunction
    .replace('  output="$2"\n', '  output="$2"\n  codex_progress_option="-s"\n  if [ "${archive_path:-}" = "$output" ]; then codex_progress_option="--progress-bar"; fi\n')
    .replaceAll('curl -fsSL', 'curl -fSL "$codex_progress_option"');
  if (instrumentedDownloadFunction === downloadFunction || !instrumentedDownloadFunction.includes('curl -fSL "$codex_progress_option"') || instrumentedDownloadFunction.includes('curl -fsSL')) {
    throw Object.assign(new Error('Codex 官方安装脚本无法提供下载进度。'), { code: 'ZEUS_CODEX_UPDATE_INVALID' });
  }
  onProgress(null, 'preparing');
  return Buffer.from(`${source.slice(0, downloadFunctionStart)}${instrumentedDownloadFunction}${source.slice(downloadFunctionEnd + 2)}`);
}

/** 安装和升级均使用官方安装器，仅写入 Zeus 的受管目录。 */
async function runManagedCodexInstaller(commandPath: string, codexHome: string | undefined, targetVersion: string | undefined, onProgress: (progress: number | null, stage: string) => void): Promise<void> {
  if (!isManagedCodexStandalone(commandPath, codexHome)) throw Object.assign(new Error('Zeus 不管理这份 Codex。'), { code: 'ZEUS_CODEX_UPDATE_EXTERNAL_INSTALLATION' });
  /** 更新使用已确认版本，首次安装使用官方最新稳定版。 */
  const installer = await readOfficialCodexInstaller(onProgress, targetVersion === undefined);
  /** 更新命令只继承当前服务环境，并显式固定 Zeus 的 Codex 数据目录。 */
  const environment = {
    ...process.env,
    CODEX_HOME: codexHome,
    CODEX_INSTALL_DIR: join(codexHome, 'bin'),
    CODEX_RELEASE: targetVersion,
    CODEX_NON_INTERACTIVE: 'true',
  };
  return new Promise((resolveUpdate, rejectUpdate) => {
    /** stdout 与 stderr 只用于有界错误诊断，安装脚本通过标准输入传递。 */
    const invocation =
      process.platform === 'win32'
        ? { command: resolveInteractiveShell({ path: null, login: false }, environment).command, args: powerShellCommandArguments('& ([scriptblock]::Create([Console]::In.ReadToEnd()))') }
        : { command: '/bin/sh', args: ['-s'] };
    const child = spawnManagedProcess(invocation.command, invocation.args, { env: environment });
    /** stdout 与 stderr 共同使用同一诊断预算。 */
    let output = Buffer.alloc(0);
    /** 防止 error、close 和超时重复收口。 */
    let settled = false;
    /** 单独记录超时事实，不能依赖子进程最终上报的退出信号。 */
    let timedOut = false;
    /** 输入失败仍等待子进程退出，避免维护窗口提前放开。 */
    let inputFailure: Error | null = null;
    /** 强制结束计时器由统一完成路径清理。 */
    let forceTimer: ReturnType<typeof setTimeout> | null = null;
    /** 受管安装器的当前阶段由官方稳定输出推进。 */
    let installerStage: 'preparing' | 'downloading' | 'installing' = 'preparing';
    /** 只保留最新输出，通常包含官方更新失败原因。 */
    const remember = (chunk: unknown): void => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      output = Buffer.concat([output, bytes]).subarray(-codexUpdateOutputMaximumBytes);
      const text = output.toString('utf8');
      if (text.includes('Installing standalone package')) installerStage = 'installing';
      else if (text.includes('Downloading Codex CLI')) installerStage = 'downloading';
      if (installerStage === 'downloading') {
        /** curl 的 progress-bar 百分比来自已下载字节与响应总字节。 */
        const matches = [...text.matchAll(/(\d{1,3}(?:\.\d+)?)%/gu)];
        /** 只使用最新一条进度，官方回退下载时允许百分比从头开始。 */
        const percent = Number(matches.at(-1)?.[1]);
        onProgress(Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent / 100 : null, 'downloading');
      }
      if (installerStage === 'installing') onProgress(null, 'installing');
    };
    child.stdout?.on('data', remember);
    child.stderr?.on('data', remember);
    onProgress(null, 'preparing');
    /** 超时后先温和终止，进程退出事件负责最终收口。 */
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      child.kill('SIGTERM');
      forceTimer = setTimeout(() => child.kill('SIGKILL'), 2_000);
      forceTimer.unref?.();
    }, codexUpdateTimeoutMs);
    timer.unref?.();
    /** 所有完成路径共用一次清理。 */
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      if (error) rejectUpdate(error);
      else resolveUpdate();
    };
    child.on('error', (cause) => finish(Object.assign(new Error('无法启动 Codex 官方更新命令。', { cause }), { code: 'ZEUS_CODEX_UPDATE_START_FAILED' })));
    /** 安装器提前退出时，输入管道错误也走统一失败出口，不能让宿主崩溃。 */
    child.stdin?.on('error', (cause) => {
      inputFailure = Object.assign(new Error('无法向 Codex 安装器传递安装内容。', { cause }), { code: 'ZEUS_CODEX_UPDATE_FAILED' });
      child.kill('SIGTERM');
    });
    child.stdin?.end(installer);
    child.on('close', (code, signal) => {
      if (inputFailure) return finish(inputFailure);
      if (code === 0 && !timedOut) {
        onProgress(null, 'verifying');
        return finish();
      }
      /** 更新命令的文本只作为脱敏错误原因，不参与成功判断。 */
      const detail = output.toString('utf8').trim().slice(-4_000);
      finish(
        Object.assign(new Error(detail ? `Codex 更新失败：${detail}` : `Codex 更新失败（${String(code ?? signal ?? 'unknown')}）。`), {
          code: timedOut ? 'ZEUS_CODEX_UPDATE_TIMEOUT' : 'ZEUS_CODEX_UPDATE_FAILED',
        }),
      );
    });
  });
}

/** 使用升级后的官方 CLI 关闭旧远程接管守护进程，下一次启动才会加载新程序。 */
async function stopCodexRemoteControlDaemon(commandPath: string, codexHome: string | undefined): Promise<void> {
  /** 守护进程身份由同一 CODEX_HOME 决定，不能依赖桌面进程偶然继承的环境。 */
  const environment = { ...process.env, ...(codexHome ? { CODEX_HOME: codexHome } : {}) };
  return new Promise((resolveStop, rejectStop) => {
    /** 官方 stop 命令负责找到并有序结束匹配的数据目录实例。 */
    const child = spawnManagedProcess(commandPath, ['remote-control', 'stop', '--json'], { env: environment });
    child.stdin.end();
    /** stdout 与 stderr 共用更新链已有的诊断上限。 */
    let output = Buffer.alloc(0);
    /** error、close 与超时只允许一个路径完成 Promise。 */
    let settled = false;
    /** 超时事实独立保存，避免被最终退出信号覆盖。 */
    let timedOut = false;
    /** 温和结束失败后使用的强制退出计时器。 */
    let forceTimer: ReturnType<typeof setTimeout> | null = null;
    /** 只保留外部命令输出尾部，用于脱敏后的失败诊断。 */
    const remember = (chunk: unknown): void => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      output = Buffer.concat([output, bytes]).subarray(-codexUpdateOutputMaximumBytes);
    };
    child.stdout?.on('data', remember);
    child.stderr?.on('data', remember);
    /** 退出超时后先请求终止 stop 命令本身，再兜底强制结束。 */
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      child.kill('SIGTERM');
      forceTimer = setTimeout(() => child.kill('SIGKILL'), 2_000);
      forceTimer.unref?.();
    }, codexRemoteControlStopTimeoutMs);
    timer.unref?.();
    /** 所有完成路径共用一次资源清理。 */
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      if (error) rejectStop(error);
      else resolveStop();
    };
    child.on('error', (cause) => finish(Object.assign(new Error('无法启动 Codex 远程接管停止命令。', { cause }), { code: 'ZEUS_CODEX_REMOTE_CONTROL_STOP_FAILED' })));
    child.on('close', (code, signal) => {
      if (code === 0) return finish();
      /** 文本只作为错误原因，不参与是否成功的判断。 */
      const detail = output.toString('utf8').trim().slice(-4_000);
      finish(
        Object.assign(new Error(detail ? `Codex 远程接管停止失败：${detail}` : `Codex 远程接管停止失败（${String(code ?? signal ?? 'unknown')}）。`), {
          code: timedOut ? 'ZEUS_CODEX_REMOTE_CONTROL_STOP_TIMEOUT' : 'ZEUS_CODEX_REMOTE_CONTROL_STOP_FAILED',
        }),
      );
    });
  });
}

// 拆分期间保留结构化工厂依赖，后续按领域端口继续收窄。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LocalServerPlatformRouteDependencies = Record<string, any> & {
  server: FastifyInstance;
  /** 能力目录和用量共用已经注册的原生运行时。 */
  agentRuntimeRegistry: AgentRuntimeRegistry;
  /** 平台通用时钟返回 Date；写入存储前由各领域显式序列化。 */
  now(): Date;
  aiRuntimeManager: ReturnType<typeof createAiRuntimeSessionManager>;
  copilotRuntimeManager: CopilotRuntimeManager;
  copilotNativeCoordinator: ReturnType<typeof createPiNativeConversationCoordinator>;
  /** Antigravity 会话和账号共用同一官方 ACP 进程。 */
  antigravityNativeCoordinator: ReturnType<typeof createPiNativeConversationCoordinator>;
  grokNativeCoordinator: ReturnType<typeof createPiNativeConversationCoordinator>;
  conversationChoiceQueries: ConversationChoiceQueryApplication;
  conversationExecution: ConversationExecutionRepository;
  stopContextCompaction(conversationId: string, turnId: string): string | null;
  conversationExperts: ConversationExpertRepository;
  conversationDispatchCommands: ConversationDispatchCommandApplication;
  conversationAttachmentRoot?: string;
  /** 普通消息与计划修改共享同一个受信资源校验入口。 */
  normalizeNativeConversationAttachments(value: unknown, projectLocalPath: string, existingAttachments?: readonly NativeConversationAttachmentInput[]): NativeConversationAttachmentInput[];
  taskAttachmentRoot?: string;
  conversationProviderItems: ConversationProviderItemRepository;
  conversationRequests: ConversationServerRequestRepository;
  conversationResources: ConversationResourceRepository;
  /** 资源与转发共用正文的持久归属。 */
  conversationTranscripts: ConversationTranscriptRepository;
  /** 只为当前会话的持久消息重新登记资源。 */
  recoverConversationResources(conversationId: string, entryIds: readonly string[]): Promise<void>;
  conversationTurns: ConversationTurnRepository;
  conversations: ConversationRepository;
  isNativeApiRecord(value: unknown): value is Record<string, unknown>;
  conversationStartCommands: ConversationStartCommandApplication;
  mapTaskRepositoriesWithConcurrency<Input, Output>(items: Input[], operation: (item: Input, index: number) => Promise<Output>, concurrency?: number): Promise<Output[]>;
  platformMutableState: {
    appShellSettings: AppShellSettingsSnapshot;
    codexRemoteControlEnabled: boolean;
    nativeEventSaveTimer: ReturnType<typeof setTimeout> | null;
    removeStorageWriteFaultListener: (() => void) | null;
    runtimeSettings: RuntimeSettingsSnapshot;
    telegramMessageSender: TelegramMessageSender | undefined;
    telegramNotificationSettings: TelegramNotificationSettingsSnapshot;
    telegramPollingService: TelegramPollingService | undefined;
    telegramPollingTimer: ReturnType<typeof setInterval> | undefined;
    telegramSecuritySettings: TelegramSecuritySettingsSnapshot;
    usageRefreshTimer: ReturnType<typeof setInterval> | undefined;
  };
  projectionDatabases: ProjectionDatabaseRuntimeManager;
  projects: ProjectRepository;
  settings: SettingRepository;
  settingsCommands: SettingsCommandApplication;
  /** 官方来源在后台刷新，调用本身不等待公网。 */
  scheduleOfficialUsageRefresh(input?: { maxAgeMs: number; includePricing: boolean; force?: boolean; background?: boolean }): void;
  /** 仅返回当前仍在读取的官方数据来源。 */
  usageRefreshingSources(): string[];
  /** 关闭服务时等待实际在途来源，而非启动时的快照。 */
  waitForUsageRefresh(): Promise<void>;
  /** 当前 Zeus 实际使用的全局规则目录。 */
  codexHome?: string;
  taskBoards: TaskBoardRepository;
  taskEvents: TaskEventRepository;
  taskStages: TaskStageRepository;
  taskWorkspaces: TaskWorkspaceRepository;
  tasks: TaskRepository;
  telegramCommands: TelegramCommandApplication;
  terminalEvents: TerminalEventRepository;
  readRuntimeTerminalTail(sessionId: string, maxBytes: number): { text: string; truncated: boolean; startByte: number; totalBytes: number };
  workManagementCommands: WorkManagementCommandApplication;
};

/** 订阅连接诊断必须比普通页面请求更早结束，避免设置页再次永久等待。 */
const codexConnectionDiagnosticTimeoutMs = 35_000;

/** 为不支持 AbortSignal 的 Codex RPC 组合补上用户可见的硬截止时间。 */
async function withCodexConnectionDiagnosticTimeout<T>(operation: Promise<T>): Promise<T> {
  /** 超时句柄只在本次诊断存活。 */
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_resolve, reject) => {
        timeout = setTimeout(() => reject(Object.assign(new Error('Codex 订阅真实请求检查在 35 秒内没有完成。'), { code: 'ZEUS_CODEX_CONNECTION_TIMEOUT' })), codexConnectionDiagnosticTimeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function registerLocalServerPlatformRoutes(dependencies: LocalServerPlatformRouteDependencies): Promise<{
  close(): Promise<void>;
  /** 原生工作工具由已注册的工作管理器处理。 */
  workTools: TaskWorkToolPort;
  /** 队列派发通过工作管理器恢复现有 Agent 工作。 */
  resumeFailedAgentWork: TaskWorkManagementController['resumeFailedAgentWork'];
  recover(): void;
  projectGitQueries: ProjectGitQueryApplication;
  conversationCapabilityQueries: ConversationCapabilityQueryApplication;
  commandCenter: ReturnType<typeof createCommandCenter>;
}> {
  const {
    server,
    zeusLocalServerHost,
    listConversationSubagents,
    stopConversationSubagents,
    conversationRuntime,
    archiveNativeConversation,
    prepareConversationArchive,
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
    getBoundPort,
    buildReleaseStatusSnapshot,
    buildReleaseUpdateStatus,
    closeTaskResourcesForTerminalStatus,
    codexAppServerManager,
    copilotRuntimeManager,
    codexConfigImportService,
    zeusSkillDefaultCwd,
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
    stopContextCompaction,
    conversationExperts,
    retryExpertExecution,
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
    conversationRequests,
    conversationResources,
    conversationTranscripts,
    recoverConversationResources,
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
    setImRealtimeObserver,
    subscribeRealtimeEvents,
    taskWorkspaceIgnoredPaths,
    taskWorkspaceNestedPaths,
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
    normalizeNativeConversationAttachments,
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
    waitForUsageRefresh,
    workManagementCommands,
    workspaceGitCommands,
    zentaoCredentials,
  } = dependencies;
  let closeLocalServerResources: () => Promise<void>;
  let digitalEmployeeOrchestrator: DigitalEmployeeOrchestrator | null = null;
  let taskWorkManagement: TaskWorkManagementController | null = null;
  let digitalTeamWorkflowCoordinator: DigitalTeamWorkflowCoordinator | null = null;
  let automationScheduler: AutomationScheduler | null = null;
  server.get('/health', async () => {
    const storage = db.storageHealthSnapshot();
    const boundPort = getBoundPort();
    return {
      // Core 在只读故障态仍可服务读取和诊断；status/database 单独表达写入不可用，不能伪装为全健康。
      ok: true,
      app: 'Zeus',
      host: zeusLocalServerHost,
      port: boundPort,
      status: storage.state === 'read_only_validation' ? 'read_only_validation' : storage.writesAllowed ? 'ok' : 'degraded',
      appName: 'Zeus',
      version: readProjectVersion(projectRoot),
      database: storage.state === 'read_only_validation' ? 'read_only_validation' : storage.writesAllowed ? 'ok' : 'read_only_fault',
      runtime: readOnlyValidation ? 'blocked_by_read_only_validation' : 'ok',
      storage,
    };
  });

  server.addHook('onRequest', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    const origin = normalizeHeaderValue(request.headers.origin);
    if (!isAllowedLocalAppOrigin(origin)) {
      await reply.code(403).send({
        error: 'ZEUS_FORBIDDEN_ORIGIN',
        message: 'Zeus local API only accepts local app origins',
      });
      return;
    }
    applyLocalCorsHeaders(reply, origin);
    if (request.method === 'OPTIONS') {
      await reply.code(204).send();
    }
  });

  server.addHook('preHandler', async (request, reply) => {
    if (!request.url.startsWith('/api/')) return;
    if (request.method === 'OPTIONS') return;
    const requestPath = request.url.split('?', 1)[0] ?? request.url;
    if (request.method === 'GET' && requestPath === '/api/events' && isAuthorizedRealtimeRequest(request)) return;
    if (!readOnlyValidation && authorizeReleaseNotesRequest(request)) return;
    const header = request.headers.authorization;
    /** 摘要订阅复用 WebSocket 令牌，但仍继续经过只读模式的外部读取限制。 */
    const summarySocketAuthorized = request.method === 'GET' && /^\/api\/projects\/[^/]+\/git\/summary-events$/u.test(requestPath) && isAuthorizedRealtimeRequest(request);
    if (header !== `Bearer ${options.apiToken}` && !summarySocketAuthorized) {
      await reply.code(401).send({
        error: 'ZEUS_UNAUTHORIZED',
        message: 'Missing or invalid Zeus local API token',
      });
      return;
    }
    const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    if (readOnlyValidation && (isMutation || isReadOnlyValidationExternalRead(requestPath))) {
      await reply.code(503).send({
        error: 'ZEUS_READ_ONLY_VALIDATION_CAPABILITY_BLOCKED',
        message: '该能力在正式数据只读验证中已失败关闭；不会写副本，也不会访问 Provider、Keychain、Git、Runtime、Telegram、更新服务器或网页。',
        limitation: '复制库中的路径只作历史投影；只读验证不解析记录、不生成打开意图，也不读取目标文件。',
        mode: readOnlyValidation.mode,
        runId: readOnlyValidation.runId,
        manifestHash: readOnlyValidation.manifestHash,
        databaseSha256: readOnlyValidation.database.sha256,
        recoveryRequired: false,
      });
      return;
    }
    const isRecoveryPreflight = request.url.split('?', 1)[0] === '/api/diagnostics/storage/recovery-preflight';
    const storage = db.storageHealthSnapshot();
    if (isMutation && !isRecoveryPreflight && !storage.writesAllowed) {
      await reply.code(503).send({
        error: 'ZEUS_STORAGE_READ_ONLY_FAULT',
        message: 'Zeus 存储已进入只读保护；现有数据仍可读取，新的消息、任务、Git/终端命令与其他副作用已停止。请先恢复磁盘空间或权限，再执行恢复核验并重启 Zeus Core。',
        recoveryRequired: true,
        storage,
      });
      return;
    }
  });

  server.get('/api/diagnostics/storage', async () => db.storageHealthSnapshot());

  server.get('/api/diagnostics/read-only-validation', async (_request, reply) => {
    if (!readOnlyValidation) return reply.code(404).send({ error: 'ZEUS_READ_ONLY_VALIDATION_NOT_ACTIVE', message: '当前 Core 不是只读验证世代。' });
    return {
      mode: readOnlyValidation.mode,
      runId: readOnlyValidation.runId,
      manifestHash: readOnlyValidation.manifestHash,
      databaseSha256: readOnlyValidation.database.sha256,
      databaseBytes: readOnlyValidation.database.bytes,
      coreGeneration: executionHostInstanceId,
      skipped: readOnlyValidationSkippedCapabilities(),
    };
  });

  server.get('/api/diagnostics/storage/projections', async () => ({
    ...projectionDatabases.snapshot(),
    boundary: 'index.db/cache.db 可丢失并后台重建；其故障不会改变 Core SQLite 的可写状态。',
  }));

  server.get('/api/diagnostics/storage/artifacts', async (_request, reply) => {
    try {
      return {
        state: 'ready',
        health: artifactStore.health(),
        capacity: await artifactStore.capacityDiagnostic(),
        databaseReadOnlyFault: db.storageHealthSnapshot(),
      };
    } catch (error) {
      return reply.code(503).send({
        state: 'degraded',
        error: 'ZEUS_ARTIFACT_STORAGE_DIAGNOSTIC_FAILED',
        message: error instanceof Error ? error.message : 'Artifact 存储诊断失败。',
        health: artifactStore.health(),
        databaseReadOnlyFault: db.storageHealthSnapshot(),
        boundary: 'Artifact staging 的 ENOSPC/EIO/EROFS/EACCES 会进入 Core 统一只读保护；纯业务配额拒绝只返回明确业务错误。',
      });
    }
  });

  registerStorageRecoveryPreflightApi({ server, db, artifacts: artifactStore });

  /** 回收记录为工作台提供已移除工作树的 Git 提交身份。 */
  const conversationWorktreeRecovery = new ConversationWorktreeRecoveryRepository(db);
  const projectGitQueries = new ProjectGitQueryApplication({
    resolveConversationWorkspace: (project, conversationId) => resolveConversationGitWorkspace(project, conversationId, conversations, conversationSubmissions, true),
    resolveConversationRepository: (project, repositoryKey) => resolveConversationGitRepository(project, repositoryKey, conversations, conversationSubmissions, true),
    resolveRecoveredConversationRepositories: (project, key) => resolveRecoveredConversationGitRepositories(project, key, conversations, conversationSubmissions, conversationWorktreeRecovery),
    projects,
    repositories: projectRepositories,
    effects: {
      workspaceHasGitDirectory: (localPath) => existsSync(join(localPath, '.git')),
      readStatus: readGitStatus,
      readDiff: readGitDiff,
      readHistory: getProjectGitHistory,
      readRepositorySnapshot: (localPath, includePatches, deliveryOnly) => getProjectGitRepositorySnapshot(localPath, includePatches, undefined, deliveryOnly),
      readCommit: (localPath, commitHash) => getProjectGitCommitDetail(localPath, commitHash),
      /** 预览不会刷新远端或写入仓库。 */
      readPushPreview: getProjectGitPushPreview,
      readComparison: (...args) => (args[5] ? withLocalGitObjects(() => getProjectGitComparisonDiff(...args)) : getProjectGitComparisonDiff(...args)),
    },
    now,
  });
  registerProjectGitQueryRoutes({ server, application: projectGitQueries });

  server.get('/api/projects/:projectId/git/commit-models', async (request: FastifyRequest<{ Params: { projectId: string } }>, reply) => {
    if (!projects.getById(request.params.projectId)) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: '项目不存在。' });
    /** 只有提交模型入口预热提交池，建议目录读取不启动额外提交进程。 */
    const result = await loadTextGenerationModels();
    if (codexNativeEnabled && !readOnlyValidation && result.items.some((item) => item.id.startsWith('codex:'))) {
      void commitCodexPool.warm({ commandPath: currentCodexRuntimeCommandPath(), codexHome: options.codexHome ?? dataLayout.codexHome, ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}) }).catch(() => {
        console.info(JSON.stringify({ event: 'git_commit_prewarm_failed' }));
      });
    }
    return result;
  });

  /** 独立文本生成使用当前 Core 持有的 Antigravity 账号。 */
  const antigravity = antigravityNativeCoordinator.antigravityDriver;

  /** 文本功能共用现有账号目录；操作模型仅列出可接入本地工具的来源。 */
  async function loadTextGenerationModels({ selectedModelRef, purpose = 'agent', source, scope }: { selectedModelRef?: string; purpose?: 'agent' | 'text'; source?: BrowserTranslationModelSource; scope?: 'automation' } = {}) {
    const selectedSource = selectedModelRef?.startsWith('codex:') ? 'codex' : selectedModelRef?.startsWith('antigravity:') ? 'antigravity' : selectedModelRef ? 'custom' : undefined;
    if (source && selectedSource && source !== selectedSource) return { items: [], warning: '' };
    const catalogSource = selectedSource ?? source;
    /** 设置入口和生成服务使用同一份模型能力，不能猜测可用档位。 */
    const items: Array<InputSuggestionModelOption & Pick<CodexModelCapability, 'model' | 'supportedReasoningEfforts' | 'defaultReasoningEffort' | 'serviceTiers'> & { sourceName: string; displayName: string }> = (
      !catalogSource || catalogSource === 'custom' ? await modelConnections.listSelectableModels(selectedModelRef, purpose) : []
    )
      .filter((model: SelectableConnectionModel) => model.available && model.enabled)
      .filter((model: SelectableConnectionModel) => !selectedModelRef || model.id === selectedModelRef)
      .map((model: SelectableConnectionModel) => ({
        id: model.id,
        model: model.model,
        label: `${model.sourceName} · ${model.displayName}`,
        sourceId: model.sourceId,
        sourceName: model.sourceName,
        displayName: model.displayName,
        supports1MContext: model.supports1MContext,
        speedLabel: model.speedLabel,
        supportedReasoningEfforts: model.supportedReasoningEfforts,
        defaultReasoningEffort: model.defaultReasoningEffort ?? undefined,
        serviceTiers: model.serviceTiers,
      }));
    /** 附加在既有来源之后，保留未配置提交模型时的目录顺序。 */
    const antigravityItems: typeof items = [];
    if (scope !== 'automation' && (!catalogSource || catalogSource === 'antigravity')) {
      for (const model of antigravity?.readAvailableModels() ?? []) {
        const id = modelRef('antigravity', model.id);
        if (selectedModelRef && id !== selectedModelRef) continue;
        antigravityItems.push({
          id,
          model: model.id,
          label: `Google Antigravity · ${model.name}`,
          sourceId: 'antigravity',
          sourceName: 'Google Antigravity',
          displayName: model.name,
          supports1MContext: (model.contextWindow ?? 0) >= 1_000_000,
          supportedReasoningEfforts: model.supportedReasoningEfforts ?? [],
          defaultReasoningEffort: model.defaultReasoningEffort ?? undefined,
          serviceTiers: [],
        });
      }
    }
    /** 专用模型查找不启动无关供应商，也不查询无关账号。 */
    if (catalogSource === 'antigravity') return { items: antigravityItems, warning: '' };
    if (catalogSource === 'custom') return { items, warning: '' };
    /** 设置页面仍完整展示各供应商的可用模型和告警。 */
    let warning = '';
    /** 只有账号查询确认需要认证时才进入订阅登录。 */
    let codexLoginRequired = false;
    try {
      if (!codexNativeEnabled) throw new Error('Codex 尚未启用。');
      /** 翻译入口明确选择 Codex 时允许准备运行时；普通目录只读取现有状态。 */
      const transport = codexAppServerManager.getState();
      const capabilities =
        selectedModelRef || source === 'codex'
          ? await codexAppServerManager.ensureReady({ commandPath: currentCodexRuntimeCommandPath(), ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}) })
          : transport.type === 'ready'
            ? transport.capabilities
            : null;
      if (!capabilities) throw new Error('Codex 尚未就绪，其他供应商的模型仍可选择。');
      /** 仅翻译入口主动读取账号；其他调用保留现有缓存边界。 */
      const account = source === 'codex' ? await codexAppServerManager.readAccount() : await codexAppServerManager.readAccount({ cachedOnly: true }).catch(() => null);
      if (account?.requiresOpenaiAuth && !account.signedIn) {
        codexLoginRequired = true;
        throw new Error('请先在 Zeus 中登录 Codex，再刷新模型列表。');
      }
      items.push(
        ...capabilities.models
          .filter((model: CodexModelCapability) => model.raw.hidden !== true)
          .filter((model: CodexModelCapability) => !selectedModelRef || selectedModelRef === `codex:${model.model}`)
          .map((model: CodexModelCapability) => ({
            id: `codex:${model.model}`,
            catalogId: model.id,
            model: model.model,
            label: `Codex · ${model.displayName || model.model}`,
            sourceName: 'Codex',
            sourceId: 'codex',
            displayName: model.displayName || model.model,
            supportedReasoningEfforts: model.supportedReasoningEfforts,
            defaultReasoningEffort: model.defaultReasoningEffort,
            serviceTiers: model.serviceTiers,
          })),
      );
    } catch (error) {
      warning = redactSensitiveText(error instanceof Error ? error.message : 'Codex 模型加载失败。').text;
    }
    return { items: [...items, ...antigravityItems], warning, codexLoginRequired };
  }

  const commitCodexPool = createCommitCodexPool();
  server.addHook('onClose', () => commitCodexPool.close());
  server.post(
    '/api/projects/:projectId/git/commit-message',
    { bodyLimit: 512_000 },
    async (
      request: FastifyRequest<{
        Params: { projectId: string };
        Body: { repositoryId?: unknown; relativePath?: unknown; taskId?: unknown; language?: unknown; modelRef?: unknown; effort?: unknown; serviceTier?: unknown; stream?: boolean; selection?: unknown };
      }>,
      reply,
    ) => {
      const project = projects.getById(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: '项目不存在。' });
      const body = request.body;
      if (readOnlyValidation) return reply.code(403).send({ error: 'ZEUS_READ_ONLY_VALIDATION', message: '只读验收模式不运行 AI 提交说明生成。' });
      if (
        typeof body?.repositoryId !== 'string' ||
        body.repositoryId.length > 200 ||
        (body.relativePath !== undefined && (typeof body.relativePath !== 'string' || body.relativePath.length > 4096)) ||
        (body.taskId !== undefined && (typeof body.taskId !== 'string' || !body.taskId.trim() || body.taskId.length > 200 || body.selection === undefined)) ||
        (body.modelRef !== undefined && (typeof body.modelRef !== 'string' || !body.modelRef.trim() || body.modelRef.length > 2000)) ||
        (body.effort !== undefined && (typeof body.effort !== 'string' || body.effort.length > 100)) ||
        (body.serviceTier !== undefined && body.serviceTier !== null && !isCodexServiceTierId(body.serviceTier))
      ) {
        return reply.code(400).send({ error: 'ZEUS_GIT_COMMIT_MESSAGE_INPUT_INVALID', message: '已暂存改动内容无效或过大，请缩小提交范围。' });
      }
      type CommitSelection = { repositoryId: string; relativePath: string; paths: string[] };
      const validSelection = (value: unknown): value is CommitSelection => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        const item = value as Record<string, unknown>;
        return (
          typeof item.repositoryId === 'string' &&
          item.repositoryId.length > 0 &&
          item.repositoryId.length <= 200 &&
          typeof item.relativePath === 'string' &&
          item.relativePath.length > 0 &&
          item.relativePath.length <= 4096 &&
          Array.isArray(item.paths) &&
          item.paths.length > 0 &&
          item.paths.length <= 2000 &&
          item.paths.every((path) => typeof path === 'string' && path.length > 0 && path.length <= 4096)
        );
      };
      if (
        body.selection !== undefined &&
        (!Array.isArray(body.selection) ||
          !body.selection.length ||
          body.selection.length > 20 ||
          !body.selection.every(validSelection) ||
          body.selection.reduce((count, item) => count + item.paths.length, 0) > 2000 ||
          new Set(body.selection.map((item) => item.repositoryId)).size !== body.selection.length)
      ) {
        return reply.code(400).send({ error: 'ZEUS_GIT_COMMIT_MESSAGE_INPUT_INVALID', message: '所选提交范围无效或过大，请重新选择。' });
      }
      const selection = body.selection as CommitSelection[] | undefined;
      /** 任务身份必须属于请求中的项目；客户端不能跨项目读取任务工作树。 */
      if (typeof body.taskId === 'string' && tasks.getById(body.taskId)?.projectId !== project.id) return reply.code(404).send({ error: 'ZEUS_TASK_NOT_FOUND', message: '当前项目中没有此任务。' });
      /** 保留项目与独立会话入口，任务入口仅使用持久化工作区身份。 */
      const resolveRepository = async (target: { repositoryId: string; relativePath?: string }) =>
        typeof body.taskId === 'string'
          ? resolveTaskCommitRepository(project, body.taskId, taskWorkspaces.getById(target.repositoryId))
          : target.repositoryId.startsWith('conversation:')
            ? resolveConversationGitRepository(project, target.repositoryId.slice('conversation:'.length), conversations, conversationSubmissions)
            : resolveCommitRepository(project, target.repositoryId, target.relativePath);
      const controller = new AbortController();
      const stream = body.stream === true ? new PassThrough() : null;
      const disconnected = () => {
        if (!reply.raw.writableFinished) controller.abort();
      };
      reply.raw.on('close', disconnected);
      const emit = (event: unknown) => {
        if (stream && !stream.destroyed && !controller.signal.aborted) stream.write(`${JSON.stringify(event)}\n`);
      };
      const generate = async () => {
        const started = performance.now();
        console.info(JSON.stringify({ event: 'git_commit_generation_stage', requestId: request.id, stage: selection ? '读取所选文件' : '读取暂存区', elapsedMs: 0 }));
        const targets: Array<{ repositoryId: string; relativePath?: string; paths?: string[] }> = selection ?? [
          { repositoryId: body.repositoryId as string, ...(typeof body.relativePath === 'string' ? { relativePath: body.relativePath } : {}) },
        ];
        const contexts = await Promise.all(
          targets.map(async (target) => {
            const repository = await resolveRepository(target);
            return { repository, context: await readGitCommitContext(repository.localPath, target.paths), paths: target.paths };
          }),
        );
        controller.signal.throwIfAborted();
        const prepared = performance.now();
        const multiple = contexts.length > 1;
        const budget = Math.floor(40_000 / contexts.length);
        const input = {
          repositoryName: contexts.map(({ repository }) => repository.name).join(', '),
          stagedDiff: redactSensitiveText(
            contexts
              .map(({ repository, context }) => {
                const partial = context.stagedDiff.slice(0, budget);
                const diff = context.stagedDiff.length > budget ? `${partial.slice(0, partial.lastIndexOf('\n') + 1)}\n[此仓库其余逐行内容已截断]` : partial;
                return `${multiple ? `仓库：${repository.name}\n` : ''}${diff}`;
              })
              .join('\n\n'),
          ).text,
          files: contexts.flatMap(({ repository, context }) => context.files.map((file) => (multiple ? `${repository.name}/${file}` : file))),
          diffStat: redactSensitiveText(contexts.map(({ repository, context }) => `${multiple ? `仓库：${repository.name}\n` : ''}${context.diffStat.slice(0, Math.floor(20_000 / contexts.length))}`).join('\n')).text,
          recentCommits: contexts.flatMap(({ context }) => context.recentCommits.slice(0, Math.max(1, Math.floor(20 / contexts.length)))).map((message) => redactSensitiveText(message).text),
          truncated: contexts.some(({ context }) => context.truncated || context.stagedDiff.length > budget),
          language: body.language === 'en' ? ('en' as const) : ('zh-CN' as const),
          ...(selection ? { scope: 'selection' as const } : {}),
          ...(typeof body.modelRef === 'string' ? { modelRef: body.modelRef } : {}),
          ...(typeof body.effort === 'string' ? { effort: body.effort } : {}),
          ...(body.serviceTier === null || isCodexServiceTierId(body.serviceTier) ? { serviceTier: body.serviceTier } : {}),
        };
        const run = async () => {
          if (input.modelRef?.startsWith('codex:')) {
            if (!codexNativeEnabled) throw new Error('Codex 尚未启用。');
            return await commitCodexPool.generate(input, {
              commandPath: currentCodexRuntimeCommandPath(),
              codexHome: options.codexHome ?? dataLayout.codexHome,
              ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}),
              signal: controller.signal,
              onText: (text) => emit({ type: 'text', text }),
              onProgress: (stage, elapsedMs) => console.info(JSON.stringify({ event: 'git_commit_generation_stage', requestId: request.id, stage, elapsedMs, prepareMs: Math.round(prepared - started), diffChars: input.stagedDiff.length })),
            });
          }
          const native = input.modelRef ? parseModelRef(input.modelRef) : null;
          if (native?.sourceId === 'antigravity') {
            if (!input.files.length || !input.stagedDiff.trim()) throw Object.assign(new Error(selection ? '请先勾选需要提交的文件。' : '请先暂存需要提交的改动。'), { statusCode: 400 });
            if (input.serviceTier) throw Object.assign(new Error('所选模型不支持该加速档位，请使用标准速度。'), { statusCode: 400 });
            if (!antigravity?.readAvailableModels().some((model) => model.id === native.modelId)) throw Object.assign(new Error('所选 Antigravity 模型不可用，请检查 Google 账号。'), { statusCode: 409 });
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(80_000)]);
            const result = await antigravity.generateText({
              ...buildGitCommitPrompt(input),
              modelId: native.modelId,
              effort: input.effort,
              signal,
              onText: (text) => emit({ type: 'text', text: normalizeGitCommitMessage(text) }),
            });
            const message = result.text.length <= 10_000 ? normalizeGitCommitMessage(result.text) : '';
            if (!message) throw Object.assign(new Error('Antigravity 未返回有效的提交说明，请重试。'), { statusCode: 502 });
            return { message, model: result.model };
          }
          return await generateGitCommitMessage(modelConnections, request.params.projectId, input, controller.signal);
        };
        const result = await run();
        const generated = performance.now();
        const fingerprints = await Promise.all(
          contexts.map(async ({ repository, paths }, index) => {
            // 生成期间回收、换分支或重建工作树后，旧结果不能写回提交框。
            if (body.taskId !== undefined && (await resolveRepository(targets[index]!)).localPath !== repository.localPath) throw new Error('生成期间任务工作树已变化，请重新生成。');
            return readCommitFingerprint(repository.localPath, paths);
          }),
        );
        if (contexts.some(({ context }, index) => context.fingerprint !== fingerprints[index])) throw new Error(selection ? '生成期间所选内容已变化，请重新生成。' : '生成期间暂存内容已变化，请重新生成。');
        controller.signal.throwIfAborted();
        request.log.info(
          {
            prepareMs: Math.round(prepared - started),
            generateMs: Math.round(generated - prepared),
            verifyMs: Math.round(performance.now() - generated),
            fileCount: input.files.length,
            diffChars: input.stagedDiff.length,
            truncated: input.truncated,
          },
          '提交说明生成耗时',
        );
        return { ...result, truncated: input.truncated };
      };
      if (stream) {
        reply.type('application/x-ndjson').header('Cache-Control', 'no-store');
        void generate()
          .then(
            (result) => emit({ type: 'result', ...result }),
            (error: unknown) => {
              console.info(JSON.stringify({ event: 'git_commit_generation_failed', requestId: request.id, cancelled: controller.signal.aborted }));
              emit({ type: 'error', message: error instanceof Error ? error.message : 'AI 生成失败。' });
            },
          )
          .finally(() => {
            stream.end();
            reply.raw.off('close', disconnected);
          });
        return reply.send(stream);
      }
      try {
        return await generate();
      } catch (error) {
        const status = typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
        return reply.code(status).send({ error: 'ZEUS_GIT_COMMIT_MESSAGE_FAILED', message: error instanceof Error ? error.message : 'AI 生成失败。' });
      } finally {
        reply.raw.off('close', disconnected);
      }
    },
  );

  const projectQueries = new ProjectQueryApplication({
    projects,
    tasks,
    sharedPaths: projectSharedPaths,
    readConfig: readProjectConfig,
    git: {
      readOverviewStatus: (project) => (readOnlyValidation ? Promise.resolve(projectGitQueries.unsupportedStatus('只读验证模式不访问正式项目 Git；仅展示复制库中的项目与任务投影。')) : projectGitQueries.readStatus(project.id)),
    },
  });
  registerProjectQueryRoutes({ server, application: projectQueries });

  /** 查询和提醒共用项目配置中的完成、取消角色。 */
  const deadlineTerminalStatuses = (projectId: string): string[] => {
    /** 配置可能在运行中修改，每次读取当前角色。 */
    const roles = resolveTaskManagementStatusConfigForProject(projectId).roles;
    return [roles.completedStatusId, roles.cancelledStatusId];
  };
  const workManagementQueries = new WorkManagementQueryApplication({ projects, tasks, taskBoards, taskEvents, taskTemplates, terminalStatuses: deadlineTerminalStatuses });
  /** 统一通知复用这一服务，避免重复创建任务提醒定时器。 */
  const taskReminders = registerTaskReminderService({ server, db, terminalStatuses: deadlineTerminalStatuses, readOnly: readOnlyValidation, publish: publishRealtimeEvent, now });
  registerWorkManagementQueryRoutes({ server, application: workManagementQueries });

  const taskStageApplication = new TaskStageApplication({
    db,
    tasks,
    stages: taskStages,
    conversations,
    artifacts: artifactStore,
    recordTaskEvent,
    publishRealtimeEvent,
  });
  registerTaskStageRoutes({ server, application: taskStageApplication, commands: workManagementCommands, save: () => db.save() });

  const runtimeQueries = new RuntimeQueryApplication({
    runtimeSessions,
    terminalEvents,
    readTerminalTail: readRuntimeTerminalTail,
    liveRuntime: {
      listSessions: () => aiRuntimeManager.listSessions(),
      getSession: (sessionId) => aiRuntimeManager.getSession(sessionId),
    },
    adapters: {
      listAdapters: () => listAiCliAdapters(),
      /** Codex 检测与登录共用程序来源，且只运行版本和能力探针。 */
      checkAdapter: async (adapterId, configuredCommandPath) => {
        if (adapterId !== 'codex') return checkAiCliAdapter(adapterId, { commandPath: configuredCommandPath });
        /** 普通登录与远程接管共用 Zeus 受管程序，不读取系统 PATH 或旧的外部路径。 */
        const remote = platformMutableState.codexRemoteControlEnabled;
        /** 只读取安装位置，不启动或接管后台服务。 */
        const standalone = readManagedCodexStandalone();
        if (!standalone.commandPath) throw nativeApiError('ZEUS_CODEX_HOME_UNAVAILABLE', 'Zeus 的 Codex 数据目录不可用。');
        /** 缺少受管入口属于待安装，不是用户填写了无效路径。 */
        const status = await checkAiCliAdapter('codex', { commandPath: standalone.commandPath });
        return {
          ...status,
          ...(!standalone.available ? { installationIssue: 'not_found' as const } : {}),
          installation: {
            mode: remote ? ('remote' as const) : ('local' as const),
            command: standalone.installCommand,
          },
        };
      },
      /** 版本探针成功后才访问官方稳定版元数据，不安装或重启 Codex。 */
      checkCodexUpdate: async (adapter) => {
        /** 检测只发布事实，供已打开的设置页接收后台检查结果。 */
        const checked = await checkPublishedCodexUpdate(adapter, now().toISOString(), dependencies.codexHome);
        publishRealtimeEvent('codex.update.checked', { ...checked });
        return checked;
      },
    },
    readSettings: () => platformMutableState.runtimeSettings,
    now,
  });
  registerRuntimeQueryRoutes({ server, application: runtimeQueries });

  /** 安装请求串行执行，后到请求仍需重新核对用户确认的版本。 */
  let codexUpdateChain: Promise<void> = Promise.resolve();

  /** CLI 安装和更新共用实际的阶段与下载比例。 */
  const reportCodexProgress = (progress: number | null, stage: string): void => {
    publishRealtimeEvent('codex.update.progress', { progress, stage });
  };

  /** 首次安装显式触发，同时沿用现有持久回执和独占维护窗口。 */
  server.post('/api/runtime/adapters/codex/install', async (request: FastifyRequest<{ Body: SettingsCommandRequest<Record<string, never>> }>, reply) => {
    try {
      const parsed = settingsCommands.parse<Record<string, never>>({
        value: request.body,
        commandType: settingsCommandTypes.codexRuntimeInstall,
        scopeKind: 'settings',
        expectedScopeId: () => 'codex-runtime-install',
      });
      if (Object.keys(parsed.input).length !== 0) return reply.code(400).send({ error: 'ZEUS_CODEX_INSTALL_INVALID_REQUEST', message: '首次安装使用官方稳定版。' });
      if (readOnlyValidation) throw nativeApiError('ZEUS_CODEX_INSTALL_NOT_AVAILABLE', '只读验证模式不能安装 Codex。');

      const operation = codexUpdateChain.then(async () => {
        reportCodexProgress(null, 'checking');
        const detected = await runtimeQueries.checkAdapter('codex');
        if (detected.available) return detected;
        const runMaintenance = codexAppServerManager.runExclusiveMaintenance?.bind(codexAppServerManager);
        if (!runMaintenance) throw nativeApiError('ZEUS_CODEX_INSTALL_NOT_AVAILABLE', '当前 Codex 运行服务不支持托管安装。');
        reportCodexProgress(null, 'waiting');
        return runMaintenance(async () => {
          const adapter = await runtimeQueries.checkAdapter('codex');
          if (adapter.available) return adapter;
          // 首次安装前受管程序尚未落地，resolvedCommandPath 按契约为空，需回退到受管安装目标路径。
          const commandPath = adapter.resolvedCommandPath ?? readManagedCodexStandalone().commandPath;
          if (!commandPath || adapter.installationIssue !== 'not_found' || !isManagedCodexStandalone(commandPath, dependencies.codexHome)) {
            throw nativeApiError('ZEUS_CODEX_INSTALL_NOT_AVAILABLE', '当前程序不能作为首次安装处理，请重新检测或查看官方安装指南。');
          }
          const result = await settingsCommands.executeExternal({
            parsed,
            destinationId: 'codex_runtime_install',
            resourceId: 'codex-runtime',
            externalOperationId: `${parsed.operationIdentity}:codex-install`,
            invoke: async () => {
              await runManagedCodexInstaller(commandPath, dependencies.codexHome, undefined, reportCodexProgress);
              reportCodexProgress(null, 'verifying');
              const installed = await runtimeQueries.checkAdapter('codex');
              if (!installed.available || !isManagedCodexStandalone(installed.resolvedCommandPath, dependencies.codexHome)) {
                throw nativeApiError('ZEUS_CODEX_INSTALL_NOT_APPLIED', 'Codex 安装结束，但尚未确认受管程序已就绪，请重新检测。');
              }
              return installed;
            },
            mutateAcceptedBusinessState: (installed) => {
              appendAuditLog({
                actorType: 'local_api',
                action: 'settings.codex_runtime.installed',
                resourceType: 'settings',
                resourceId: 'codex-runtime',
                payload: { version: installed.version },
              });
            },
          });
          /** 重放时以当前磁盘为准，不能把历史安装回执当作当前就绪状态。 */
          const installed = result.replayed ? await runtimeQueries.checkAdapter('codex') : result.result;
          if (!installed.available) throw nativeApiError('ZEUS_CODEX_INSTALL_NOT_APPLIED', '历史安装已完成，当前未找到可运行的受管程序，请重新检测。');
          return installed;
        });
      });
      codexUpdateChain = operation.then(
        () => undefined,
        () => undefined,
      );
      const installed = await operation;
      reportCodexProgress(1, 'completed');
      return installed;
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : '';
      if (code.startsWith('ZEUS_CODEX_')) return sendNativeConversationApiError(reply, error);
      const mapped = settingsCommandHttpError(error, redactSensitiveText);
      return reply.code(mapped.statusCode).send(mapped.body);
    }
  });

  /** 更新属于可恢复的外部写入：先记录命令，再调用官方 CLI，最后热切换运行实例。 */
  server.post('/api/runtime/adapters/codex/update', async (request: FastifyRequest<{ Body: SettingsCommandRequest<{ targetVersion: string }> }>, reply) => {
    try {
      /** 目标版本参与命令摘要，旧的空请求不能再触发静默安装。 */
      const parsed = settingsCommands.parse<{ targetVersion: string }>({
        value: request.body,
        commandType: settingsCommandTypes.codexRuntimeUpdate,
        scopeKind: 'settings',
        expectedScopeId: () => 'codex-runtime-update',
      });
      if (Object.keys(parsed.input).length !== 1 || typeof parsed.input.targetVersion !== 'string') {
        return reply.code(400).send({ error: 'ZEUS_CODEX_UPDATE_CONFIRMATION_REQUIRED', message: '请先检测更新，再选择要安装的 Codex 版本。' });
      }
      if (readOnlyValidation) throw nativeApiError('ZEUS_CODEX_UPDATE_NOT_AVAILABLE', '只读验证模式不能更新 Codex。');
      /** 当前请求进入串行队列，前一轮完成后会重新检测是否仍需更新。 */
      const operation = codexUpdateChain.then(async () => {
        reportCodexProgress(null, 'checking');
        /** 安装请求先重新检查，归属或目标版本变化时不得进入维护窗口。 */
        const detected = await runtimeQueries.checkCodexUpdate();
        assertCodexUpdateTarget(detected, parsed.input.targetVersion);
        /** 远程守护进程可能跨越应用重启，必须用握手版本识别磁盘已更新但进程仍陈旧的状态。 */
        const detectedRuntimeState = codexAppServerManager.getState();
        /** 只有 ready 状态提供实际运行程序的可信版本。 */
        const detectedRuntimeVersion = detectedRuntimeState.type === 'ready' ? detectedRuntimeState.capabilities.providerVersion : null;
        /** 远程模式没有可验证运行态或版本不一致时，即使磁盘已最新也要完成接管。 */
        const runtimeRepairRequired =
          detected.adapter.available && detected.adapter.version && platformMutableState.codexRemoteControlEnabled
            ? detectedRuntimeState.type !== 'ready' || (Boolean(detected.adapter.version) && detectedRuntimeVersion !== detected.adapter.version)
            : detectedRuntimeState.type === 'ready' && Boolean(detected.adapter.version) && detectedRuntimeVersion !== detected.adapter.version;
        if (detected.status !== 'available' && !runtimeRepairRequired) {
          reportCodexProgress(1, 'completed');
          return detected;
        }
        /** 只有多世代运行管理器能原子阻止新任务进入维护窗口。 */
        const runMaintenance = codexAppServerManager.runExclusiveMaintenance?.bind(codexAppServerManager);
        if (!runMaintenance) throw nativeApiError('ZEUS_CODEX_UPDATE_NOT_AVAILABLE', '当前 Codex 运行服务不支持安全在线更新。');
        /** 已有轮次、目标和授权自然收口；设置页明确展示等待，不把排队误报成失败。 */
        reportCodexProgress(null, 'waiting');
        /** 取得维护窗口后不接纳新的 Codex 写操作；已有查询仍可返回。 */
        const result = await runMaintenance(async (maintenance: CodexRuntimeMaintenanceControl) => {
          reportCodexProgress(null, 'preparing');
          /** 服务端重新读取实际程序和官方版本，不信任界面上一次检测结果。 */
          const available = await runtimeQueries.checkCodexUpdate();
          assertCodexUpdateTarget(available, parsed.input.targetVersion);
          /** 记录本轮是否执行或重放过外部更新；这种情况必须重新验证运行进程。 */
          let updateApplied = false;
          /** 默认沿用重新检测结果；真正更新后替换成持久化的更新回执。 */
          let updated = available;
          if (available.status === 'available') {
            /** 只执行探针解析出的真实路径，禁止客户端指定任意命令。 */
            const commandPath = available.adapter.resolvedCommandPath;
            if (!commandPath || !available.latestVersion) throw nativeApiError('ZEUS_CODEX_UPDATE_NOT_AVAILABLE', '没有可安全更新的 Codex 程序。');
            /** 外部更新回执只保存磁盘版本事实；运行时接管失败时可安全重试而不重复下载。 */
            await settingsCommands.executeExternal({
              parsed,
              destinationId: 'codex_runtime_update',
              resourceId: 'codex-runtime',
              externalOperationId: `${parsed.operationIdentity}:codex-update`,
              invoke: async (): Promise<CodexRuntimeUpdateStatus> => {
                await runManagedCodexInstaller(commandPath, dependencies.codexHome, available.latestVersion!, reportCodexProgress);
                reportCodexProgress(null, 'verifying');
                /** 成功退出后重新探测同一配置，不能把 CLI 的文字提示当成更新成功。 */
                const adapter = await runtimeQueries.checkAdapter('codex');
                if (!adapter.available || adapter.version !== parsed.input.targetVersion) {
                  throw Object.assign(new Error('Codex 安装结束，但无法确认程序与选择的版本一致。请重新检测，不要自动重试安装。'), { code: 'ZEUS_CODEX_UPDATE_NOT_APPLIED' });
                }
                return {
                  adapter,
                  managedInstallation: isManagedCodexStandalone(adapter.resolvedCommandPath, dependencies.codexHome),
                  status: 'up_to_date',
                  currentVersion: adapter.version,
                  latestVersion: available.latestVersion,
                  checkedAt: now().toISOString(),
                };
              },
              mutateAcceptedBusinessState: (result) => {
                appendAuditLog({
                  actorType: 'local_api',
                  action: 'settings.codex_runtime.updated',
                  resourceType: 'settings',
                  resourceId: 'codex-runtime',
                  payload: { previousVersion: available.currentVersion, currentVersion: result.currentVersion, latestVersion: result.latestVersion },
                });
              },
            });
            updateApplied = true;
            /** 断线重放可能晚于后续升级；接管目标始终重新探测当前磁盘，不能沿用旧回执路径。 */
            const installedAdapter = await runtimeQueries.checkAdapter('codex');
            if (!installedAdapter.available || installedAdapter.version !== parsed.input.targetVersion || !isManagedCodexStandalone(installedAdapter.resolvedCommandPath, dependencies.codexHome)) {
              throw nativeApiError('ZEUS_CODEX_UPDATE_NOT_APPLIED', 'Codex 安装后程序来源或版本已变化，请重新检测。');
            }
            updated = {
              adapter: installedAdapter,
              managedInstallation: isManagedCodexStandalone(installedAdapter.resolvedCommandPath, dependencies.codexHome),
              status: compareSemverLike(installedAdapter.version, available.latestVersion) < 0 ? 'available' : 'up_to_date',
              currentVersion: installedAdapter.version,
              latestVersion: available.latestVersion,
              checkedAt: now().toISOString(),
            };
          }
          /** 接管目标必须来自更新后的磁盘探针，不从 CLI 输出或界面状态猜测。 */
          const targetVersion = updated.adapter.version;
          /** 再读一次维护窗口内的运行态，覆盖等待维护锁期间发生的合法切换。 */
          const currentRuntimeState = codexAppServerManager.getState();
          /** 活动握手版本是实际守护进程身份，不等同于磁盘符号链接。 */
          const currentRuntimeVersion = currentRuntimeState.type === 'ready' ? currentRuntimeState.capabilities.providerVersion : null;
          /** 真正更新或磁盘与进程不一致时，都要在同一维护窗口内完成接管。 */
          const runtimeSwitchRequired =
            updateApplied ||
            (platformMutableState.codexRemoteControlEnabled && Boolean(targetVersion) && Boolean(updated.adapter.resolvedCommandPath) && currentRuntimeState.type !== 'ready') ||
            (currentRuntimeState.type === 'ready' && Boolean(targetVersion) && currentRuntimeVersion !== targetVersion);
          if (!runtimeSwitchRequired) return updated;
          if (!targetVersion || !updated.adapter.resolvedCommandPath) throw nativeApiError('ZEUS_CODEX_UPDATE_NOT_APPLIED', 'Codex 更新后无法确认可运行的程序版本。');
          reportCodexProgress(null, 'switching');
          try {
            /** 新程序可能改变共享状态；先关闭空闲旧实例，失败后也不能自动继续使用旧程序。 */
            await maintenance.deactivateCurrentGeneration();
            if (platformMutableState.codexRemoteControlEnabled) {
              /** 官方 stop 命令结束独立守护进程；下一次激活才会加载新 CLI。 */
              await stopCodexRemoteControlDaemon(updated.adapter.resolvedCommandPath, dependencies.codexHome);
            }
            /** 新世代、版本握手和新模型目录全部成功后才允许维护窗口结束。 */
            await activateCurrentCodexConfiguration({ syncSubscriptionModels: true, activateFreshGeneration: maintenance.activateFreshGeneration });
            /** 主动刷新会发布模型更新事件，让所有模型选择器同步收到新目录。 */
            const capabilities = await codexAppServerManager.refreshModels();
            if (capabilities.providerVersion !== targetVersion) {
              throw Object.assign(new Error(`Codex 已安装 ${targetVersion}，但当前运行进程仍是 ${String(capabilities.providerVersion ?? 'unknown')}。`), { code: 'ZEUS_CODEX_RUNTIME_VERSION_MISMATCH' });
            }
          } catch (cause) {
            /** 新程序可能已写入持久状态；连接失败不能自动降级或覆盖升级后的对话。 */
            throw Object.assign(new Error('Codex 程序已安装，但连接尚未完成。请重新连接 Codex；Zeus 未自动降级或恢复旧对话数据。', { cause }), { code: 'ZEUS_CODEX_UPDATE_ACTIVATION_FAILED' });
          }
          return updated;
        });
        reportCodexProgress(1, 'completed');
        /** 安装和运行实例核验完成后发布实际版本；请求方断线不影响已打开设置页刷新。 */
        publishRealtimeEvent('codex.update.checked', { ...result });
        return result;
      });
      codexUpdateChain = operation.then(
        () => undefined,
        () => undefined,
      );
      return await operation;
    } catch (error) {
      /** 维护门禁和运行时热切换错误保留自身错误码，其余命令错误按外部写入语义返回。 */
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : '';
      if (code.startsWith('ZEUS_CODEX_')) return sendNativeConversationApiError(reply, error);
      const mapped = settingsCommandHttpError(error, redactSensitiveText);
      return reply.code(mapped.statusCode).send(mapped.body);
    }
  });

  const codexSubagentQueries = new CodexSubagentQueryApplication({
    conversations,
    owned: { relations: conversationRuntime, turns: conversationTurns, execution: conversationExecution, list: listConversationSubagents },
    providerItems: conversationProviderItems,
    provider: {
      getState: () => codexAppServerManager.getState(),
      listThreads: (input) => codexAppServerManager.listThreads(input),
      readThread: (input) => codexAppServerManager.readThread(input),
      /** 子线程详情沿用与恢复相同的元信息和内容分页。 */
      listThreadTurns: (input) => codexAppServerManager.listThreadTurns(input),
      listThreadItems: (input) => codexAppServerManager.listThreadItems(input),
    },
    runtime: createCodexSubagentRuntimeReader({ providerHistoryRoot: join(dataLayout.codexHome, 'sessions') }),
    now,
  });
  registerCodexSubagentQueryRoutes({ server, application: codexSubagentQueries });

  const conversationCapabilityQueries = new ConversationCapabilityQueryApplication({
    readContextCapacitySupport: (model) => {
      const state = codexAppServerManager.getState();
      const connection = model.agentKind === 'pi' ? modelConnections.listMetadata().find((candidate: import('@zeus/ai-runtime').ModelConnectionRecord) => candidate.id === model.sourceId) : undefined;
      return resolveContextCapacityPolicy(state.type === 'ready' ? state.capabilities : null, connection, model.model, model.agentKind, model.agentKind === 'copilot' ? model.contextWindow : null);
    },
    settings,
    projects,
    tasks,
    repositories: projectRepositories,
    sharedPaths: projectSharedPaths,
    environments: taskEnvironments,
    workspaces: taskWorkspaces,
    conversations,
    submissions: conversationSubmissions,
    provider: {
      getState: () => codexAppServerManager.getState(),
      readAccount: (input) => codexAppServerManager.readAccount(input),
    },
    modelCatalog: {
      hasConfiguredProvider: () => modelConnections.listMetadata().length > 0,
      listSelectableModels: (selectedModelRef) => modelConnections.listSelectableModels(selectedModelRef),
    },
    readAcpModels: (kind) => (kind === 'grok' ? grokNativeCoordinator.grokDriver : antigravityNativeCoordinator.antigravityDriver)?.readAvailableModels() ?? [],
    copilotCatalog: {
      readAccount: () => copilotRuntimeManager.readAccount(),
      readModels: () => copilotRuntimeManager.readModels(),
    },
    git: {
      readRepositoryContext: (localPath) => getGitRepositoryContext(localPath),
      readWorktreeClean: (localPath, ignoredPaths) => getGitWorktreeClean(localPath, ignoredPaths),
    },
    taskContext: {
      read: (project, task) => resolveTaskPushContextState(project, task, true),
      readAttachmentOptions: (project, task) => inspectTaskPushAttachments(task, project.localPath).inspected.map((attachment: { option: TaskPushParentAttachmentOption }) => attachment.option),
    },
    readDefaultModel: () => platformMutableState.runtimeSettings.adapterModels.codex ?? null,
    readTaskBranchPrefix: () => platformMutableState.appShellSettings.taskBranchPrefix,
    codexNativeEnabled: () => codexNativeEnabled,
    now,
  });
  registerConversationCapabilityQueryRoutes({ server, application: conversationCapabilityQueries });

  registerBrowserTranslationRoutes({
    server,
    readOnly: readOnlyValidation,
    modelConnections,
    antigravity,
    loadModels: (selectedModelRef, source) => loadTextGenerationModels({ selectedModelRef, source, purpose: 'text' }),
    codexOptions: () => ({ commandPath: currentCodexRuntimeCommandPath(), codexHome: options.codexHome ?? dataLayout.codexHome, ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}) }),
  });

  /** 正式运行持久保存诊断；只读验收不向正式目录写入文件。 */
  const inputSuggestionDiagnostics = readOnlyValidation ? undefined : createInputSuggestionDiagnosticLog({ directory: dataLayout.localLogs, source: 'core', appVersion: executionHostAppVersion, instanceId: executionHostInstanceId });
  /** 建议拥有自己的取消范围，设置修改不会中断主会话。 */
  const inputSuggestionService = registerInputSuggestionRoutes({
    server,
    repository: conversationSnapshotV2,
    jobs: readOnlyValidation ? undefined : new InputSuggestionJobRepository(db),
    subscribeEvents: subscribeRealtimeEvents,
    publish: publishRealtimeEvent,
    projectExists: (projectId) => Boolean(projects.getById(projectId)),
    getConversation: (conversationId) => conversations.getRecordById(conversationId),
    conversationModelRef: (conversationId) => {
      /** 下一轮明确选择优先；无覆盖时沿用会话的真实模型和连接身份。 */
      const conversation = conversations.getRecordById(conversationId);
      if (!conversation) return null;
      /** 受控快照负责解析持久设置，避免另外维护 JSON 解析规则。 */
      const snapshot = conversationSnapshotV2.readSnapshot(conversationId, { closedTurnLimit: 1, includeSessionMetrics: false });
      /** 连接身份必须来自该会话，不能用同名模型替代另一个供应商。 */
      const sourceId = conversation.modelSourceId ?? (conversation.agentKind === 'codex' || conversation.agentKind === 'antigravity' ? conversation.agentKind : null);
      /** 分列保存的模型 ID 可能含冒号，先与连接组合再作为完整身份使用。 */
      const selected = snapshot.conversation.nextTurnSettings?.model ?? (conversation.modelId && sourceId ? modelRef(sourceId, conversation.modelId) : conversation.providerModel);
      if (!selected) return null;
      if (sourceId && selected === conversation.modelId) return modelRef(sourceId, selected);
      if (parseModelRef(selected)) return selected;
      return sourceId ? modelRef(sourceId, selected) : null;
    },
    /** 只读取本会话队列，提交尚未建轮次时也不能使用上一轮回复。 */
    hasPendingSubmission: (conversationId) => conversationSubmissions.listQueueProjectionByConversation(conversationId).some((submission: ZeusConversationSubmissionRecord) => ['queued', 'dispatching', 'active'].includes(submission.status)),
    readSettings: () => (readOnlyValidation ? undefined : platformMutableState.appShellSettings.inputSuggestions),
    modelConnections,
    antigravity,
    recordDiagnostic: inputSuggestionDiagnostics?.record,
    flushDiagnostics: inputSuggestionDiagnostics?.flush,
    codexEnabled: codexNativeEnabled,
    loadModels: (scope) => loadTextGenerationModels({ scope, purpose: scope === 'automation' ? 'agent' : 'text' }),
    loadModel: async (selectedModelRef) => (await loadTextGenerationModels({ selectedModelRef, purpose: 'text' })).items.find((model) => model.id === selectedModelRef),
    readSources: async (projectId, conversationId) => {
      /** 项目规则使用登记的项目根，与正常会话一致；新草稿不猜测项目归属。 */
      const project = projectId ? projects.getById(projectId) : undefined;
      // 请求指定的项目失效时直接停止，不能降级成只带全局规则的请求。
      if (projectId && !project) throw Object.assign(new Error('输入建议所属项目已不可用。'), { code: 'ZEUS_PROJECT_NOT_FOUND' });
      /** 全局与项目规则复用正常会话的受控读取、合并顺序和子目录索引。 */
      const catalog = new ContextSourceCatalog([{ id: 'zeus:agent-rules', path: dataLayout.agentRules }, ...(project ? [{ id: `project:${project.id}`, path: project.localPath }] : [])]);
      /** 无项目草稿仍读取全局规则，不扫描无关项目。 */
      const agentRules = await catalog.agentRulesFragment({ globalRootId: 'zeus:agent-rules', ...(project ? { projectRootId: `project:${project.id}`, projectId: project.id } : {}), idPrefix: 'agent-rules' });
      /** 任务归属来自当前会话，禁止按任务名称寻找其他项目材料。 */
      const conversation = conversationId ? conversations.getRecordById(conversationId) : undefined;
      /** 新草稿没有任务身份，不猜测用户当前选中了哪项任务。 */
      const task = conversation?.taskId ? tasks.getById(conversation.taskId) : undefined;
      return {
        agentRules: agentRules.fragment ? redactSensitiveText(agentRules.fragment.content).text : null,
        task:
          task?.projectId === projectId && task
            ? {
                id: task.id,
                title: redactSensitiveText(task.title).text,
                description: redactSensitiveText(
                  [task.description, task.defectCurrentState, task.defectExpectedOutcome, task.defectReproductionSteps, task.optimizationCurrentState, task.optimizationExpectedOutcome].filter(Boolean).join('\n'),
                ).text,
                updatedAt: task.updatedAt,
              }
            : null,
        memories: longTermMemories
          .resolveForContext({ projectId, asOf: now().toISOString() })
          .selected.filter((memory: import('@zeus/storage').LongTermMemoryRecord) => memory.confirmationLevel !== 'observed' && (memory.scope.kind === 'global' || memory.scope.kind === 'project'))
          .map((memory: import('@zeus/storage').LongTermMemoryRecord) => ({ ...memory, content: redactSensitiveText(memory.content).text })),
      };
    },
    codexOptions: () => ({ commandPath: currentCodexRuntimeCommandPath(), codexHome: options.codexHome ?? dataLayout.codexHome, ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}) }),
  });

  registerConversationSnapshotV2Api({
    server,
    repository: conversationSnapshotV2,
    projectExists: (projectId) => Boolean(projects.getById(projectId)),
    getConversation: (conversationId) => conversations.getRecordById(conversationId),
    listRuntimeSegments: (conversationId) => conversationExecution.listSegments(conversationId),
    ...(!readOnlyValidation ? { readAntigravitySessionFile: antigravitySessionFile } : {}),
    recoverResources: recoverConversationResources,
    /** 首屏沿用变更集的只读摘要视图。 */
    readTurnChangeSummary: (conversationId, turnId) => turnChangeSetService.getByTurn(conversationId, turnId, 'summary'),
    readSubmissionReceipt: (conversationId, submissionId) => {
      const submission = conversationSubmissions.getById(submissionId);
      if (!submission || submission.conversationId !== conversationId) return null;
      return {
        id: submission.id,
        conversationId: submission.conversationId,
        clientUserMessageId: submission.clientMessageId,
        status: submission.status,
        pausedReason: submission.pausedReason,
        providerTurnId: submission.providerTurnId,
      };
    },
    readExecutionContext: async (conversationId) => {
      if (readOnlyValidation) return { cwd: null, branch: null, isGitRepository: null };
      const conversation = conversations.getRecordById(conversationId);
      const cwdSource = conversation ? resolveNativeConversationExecutionRoot(conversation) : null;
      if (!cwdSource) return { cwd: null, branch: null, isGitRepository: null };
      const cwd = resolve(cwdSource);
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) return { cwd: null, branch: null, isGitRepository: null };
      const git = await getGitWorkingContext(cwd);
      /** 实际命令可以覆盖默认工作目录；仅采用 Provider 记录的绝对路径。 */
      const recentCwd = conversationSnapshotV2.readRecentCommandCwd(conversationId);
      if (!recentCwd || !isAbsolute(recentCwd)) return { cwd, branch: git.branch, isGitRepository: git.isRepository };
      /** 分支始终从对应目录实时读取；同目录复用本次查询。 */
      const recentGit = resolve(recentCwd) === cwd ? git : await getGitWorkingContext(recentCwd);
      return { cwd, branch: git.branch, isGitRepository: git.isRepository, recentCommand: { cwd: recentCwd, branch: recentGit.branch, isGitRepository: recentGit.isRepository } };
    },
    readQueueState: (conversationId) => {
      const conversation = conversations.getRecordById(conversationId);
      if (!conversation) throw new Error('Conversation not found');
      return toNativeQueueApiSnapshot(conversation);
    },
  });

  registerMemoryContextApi(
    server,
    new MemoryContextApplicationService({
      memory: longTermMemories,
      commandDeliveries,
      getProject: (projectId) => {
        const project = projects.getById(projectId);
        return project ? { id: project.id, localPath: project.localPath } : undefined;
      },
      now,
      /** 预览必须与真实派发一致地呈现全局规则。 */
      agentRulesDirectory: dataLayout.agentRules,
    }),
  );

  registerConversationSyncRoutes({
    server,
    protocol: conversationSyncProtocol,
    flowControl: conversationEventFlow,
    subscribers: eventSubscribers,
    isAuthorizedRealtimeRequest,
    isNativeConversation: (conversationId, projectId) => {
      const conversation = conversations.getRecordById(conversationId);
      return Boolean(conversation && conversation.transportKind === 'codex_native' && (projectId === undefined || conversation.projectId === projectId));
    },
    synchronizeConversation: async (conversationId) => {
      if (readOnlyValidation) return;
      await codexNativeCoordinator.synchronizeOpenConversation({ conversationId });
    },
    serverIdentity: () => {
      const boundPort = getBoundPort();
      if (boundPort === null) throw new Error('Zeus local-server 尚未完成监听，不能发布实时连接身份。');
      return { app: 'Zeus', host: zeusLocalServerHost, port: boundPort };
    },
  });

  server.get(
    '/api/diagnostics/performance',
    async (
      request: FastifyRequest<{
        Querystring: { route?: string; recentLimit?: string };
      }>,
    ) => {
      const recentLimit = request.query.recentLimit !== undefined ? Number(request.query.recentLimit) : undefined;
      return {
        api: apiPerformance.snapshot({
          ...(request.query.route ? { route: request.query.route } : {}),
          ...(recentLimit !== undefined ? { recentLimit } : {}),
        }),
        database: db.databasePerformanceSnapshot({
          ...(recentLimit !== undefined ? { recentLimit } : {}),
        }),
        eventFlow: conversationEventFlow.snapshot(),
      };
    },
  );
  /** 显式诊断操作只控制进程内的有界采样，不写入业务数据。 */
  server.post('/api/diagnostics/performance/capture', async () => {
    apiPerformance.startEventLoopCapture();
    return apiPerformance.snapshot({ recentLimit: 0 }).coreRuntime;
  });
  /** 提前结束诊断；读取报告从不隐式启用采样。 */
  server.delete('/api/diagnostics/performance/capture', async () => {
    apiPerformance.stopEventLoopCapture();
    return apiPerformance.snapshot({ recentLimit: 0 }).coreRuntime;
  });
  server.get('/api/diagnostics/heavy-workers', async () => heavyWorkerPoolSnapshot());

  server.post(
    '/api/command-runs/:runId/release-notes',
    async (
      request: FastifyRequest<{
        Params: { runId: string };
        Body: { prompt?: unknown };
      }>,
      reply,
    ) => {
      const capability = releaseNotesCapabilities.get(request.params.runId);
      const run = commandRuns.getById(request.params.runId);
      if (!releaseNotesAuthorizedRequests.has(request) || !capability?.used || !run || run.projectId !== capability.projectId) {
        return reply.code(403).send({
          error: 'ZEUS_RELEASE_NOTES_CAPABILITY_REQUIRED',
          message: '发布说明能力无效、已使用或与命令不匹配。',
        });
      }
      try {
        const prompt = typeof request.body?.prompt === 'string' ? request.body.prompt : '';
        return await generateReleaseNotesWithDeepSeek(modelConnections, { prompt });
      } catch (error) {
        const statusCode = typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
        const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : 'ZEUS_RELEASE_NOTES_GENERATION_FAILED';
        return reply.code(statusCode).send({
          error: code,
          message: error instanceof Error ? error.message : '发布说明生成失败。',
        });
      } finally {
        revokeReleaseNotesCapability(request.params.runId);
      }
    },
  );

  const commandCenter = createCommandCenter({
    server,
    db,
    commandDeliveries,
    artifactStore,
    projects,
    runtimeSessions,
    aiRuntimeManager,
    commandScriptsDirectory: dataLayout.commandScripts,
    commandRunsDirectory: dataLayout.commandRuns,
    readProjectSecurity: (projectId) => readProjectConfig(projectId).security,
    buildRuntimeProcessEnv,
    createReleaseNotesCapability,
    revokeReleaseNotesCapability,
    ensureWechatApplication: options.browserAutomation?.ensureWechatApplication?.bind(options.browserAutomation),
    resolveRuntimeSessionLogFiles: (sessionId) => {
      const sessionDirectory = runtimeSessionDataDirectory(sessionId);
      return [
        { relativePath: 'logs/terminal.raw.log', sourcePath: join(sessionDirectory, 'terminal.raw.log'), mimeType: 'text/plain; charset=utf-8' },
        { relativePath: 'logs/terminal.normalized.log', sourcePath: join(sessionDirectory, 'terminal.normalized.log'), mimeType: 'text/plain; charset=utf-8' },
      ].filter((descriptor) => existsSync(descriptor.sourcePath));
    },
    appendAuditLog,
    publishRealtimeEvent,
    save: () => db.save(),
    now,
    confirmationTtlMs: telegramConfirmationTtlMs,
    readOnlyValidation: Boolean(readOnlyValidation),
  });

  const executionHostControl = registerExecutionHostControlApi({
    server,
    host: options.executionHost,
    work: executionHostWork,
    codexManager: codexAppServerManager,
    codexCoordinator: codexNativeCoordinator,
    piCoordinator: piNativeCoordinator,
    copilotCoordinator: copilotNativeCoordinator,
    antigravityCoordinator: antigravityNativeCoordinator,
    grokCoordinator: grokNativeCoordinator,
    execution: conversationExecution,
    goals: conversationGoals,
    conversations,
    turns: conversationTurns,
    submissions: conversationSubmissions,
    requests: conversationRequests,
    commandCenter,
    runtimeManager: aiRuntimeManager,
    stopCommands: executionHostStopCommands,
    commandDeliveries,
    redactSensitiveText,
    publish: publishNativeConversationEvent,
    save: () => db.save(),
    now,
    readOnlyValidation: Boolean(readOnlyValidation),
  });

  const pauseTelegramAdmission = createPollingAdmissionPause(
    executionHostMutationFence,
    getTelegramPollingService,
    () => platformMutableState.telegramPollingTimer,
    (timer) => (platformMutableState.telegramPollingTimer = timer),
  );

  registerExecutionHostHandoffApi({
    server,
    repository: executionHostHandoffs,
    fence: executionHostMutationFence,
    sourceInstanceId: executionHostInstanceId,
    sourceAppVersion: executionHostAppVersion,
    save: () => db.save(),
    pauseBackgroundAdmission: pauseTelegramAdmission,
    readBackgroundMutationBlockers: () => {
      const workers = heavyWorkerPoolSnapshot();
      const activeTaskIntegrationOperationIds = new Set(taskIntegrationAttempts.listByState('preparing').map((attempt: ZeusTaskIntegrationAttemptRecord) => attempt.id));
      for (const [operationId, operation] of taskConflictAiOperations) {
        if (operation.running || operation.finalizing) activeTaskIntegrationOperationIds.add(operationId);
      }
      return {
        activeHeavyWorkerJobs: workers.activeJobs,
        queuedHeavyWorkerJobs: workers.queuedJobs,
        // active 冲突交付在等待用户继续时只有持久化身份，不持有进程或写事务；
        // 仅 preparation、Provider 运行和最终合入属于必须排空的后台写入。
        taskIntegrationOperations: activeTaskIntegrationOperationIds.size,
      };
    },
    freezeBackgroundMutationSources: async () => {
      if (platformMutableState.usageRefreshTimer) clearInterval(platformMutableState.usageRefreshTimer);
      platformMutableState.usageRefreshTimer = undefined;
      await waitForUsageRefresh().catch(() => undefined);
      await closeHeavyWorkerJobs();
      commandCenter.close();
      await codexLegacyImportService?.close();
      await codexNativeCoordinator.close({ mode: 'handoff' });
      if (platformMutableState.nativeEventSaveTimer) clearTimeout(platformMutableState.nativeEventSaveTimer);
      platformMutableState.nativeEventSaveTimer = null;
      flushPendingNativeDeltaEvents();
      await flushRuntimePersistenceWrites();
    },
    freezeBusinessMutationAdmission: () => db.freezeBusinessMutationAdmission(),
    prepareJournal: (handoffId, preparedAt) => db.runExecutionHostHandoffWrite(() => executionHostHandoffs.prepare(handoffId, preparedAt)),
    requireRecoveryJournal: (handoffId, reason, occurredAt) => db.runExecutionHostHandoffWrite(() => executionHostHandoffs.requireRecovery(handoffId, { reason, occurredAt })),
    publishPrepared: (prepared) => publishRealtimeEvent('execution_host.handoff.prepared', prepared),
    now,
  });

  // 首页附属状态独立读取，不把密钥或仓库扫描放入项目查询。
  server.get('/api/dashboard/attention', async () => {
    const projectIds = projects.list().map((project) => project.id);
    return { conversationAttentionByProject: conversationChoiceQueries.attentionByProject(projectIds), conversationUnreadCountByProject: conversationChoiceQueries.unreadCountByProject(projectIds) };
  });
  server.get('/api/dashboard/runtime', async () => ({
    aiCli: toPassiveRuntimeStatus(platformMutableState.runtimeSettings),
    telegram: readOnlyValidation ? getTelegramConfigurationState(undefined, []) : getTelegramConfigurationState(await readTelegramToken(), platformMutableState.telegramSecuritySettings.allowedUserIds),
  }));

  server.get('/api/dashboard', async (): Promise<DashboardSnapshot> => {
    const currentProjects = projects.list();
    const boundPort = getBoundPort();
    return {
      app: 'Zeus',
      localServer: { host: zeusLocalServerHost, port: boundPort },
      projects: currentProjects,
      tasks: currentProjects.flatMap((project) => tasks.listByProject(project.id)),
      conversationAttentionByProject: conversationChoiceQueries.attentionByProject(currentProjects.map((project) => project.id)),
      conversationUnreadCountByProject: conversationChoiceQueries.unreadCountByProject(currentProjects.map((project) => project.id)),
      runtime: {
        aiCli: toPassiveRuntimeStatus(platformMutableState.runtimeSettings),
        telegram: readOnlyValidation ? getTelegramConfigurationState(undefined, []) : getTelegramConfigurationState(await readTelegramToken(), platformMutableState.telegramSecuritySettings.allowedUserIds),
      },
      git: readOnlyValidation ? projectGitQueries.unsupportedStatus('只读验证模式不访问仓库或启动 Heavy Worker；仅展示复制库中的持久投影。') : await readGitStatus(projectRoot),
    };
  });

  registerCodexPublicCommandRoutes({
    server,
    application: codexPublicCommands,
    configImport: codexConfigImportService,
    legacyImport: codexLegacyImportService,
    skills: zeusSkillService,
    plugins: zeusPluginService,
    resolveSkillCwd: (projectId) => {
      if (!projectId) return zeusSkillDefaultCwd;
      const project = projects.getById(projectId);
      if (!project) throw Object.assign(new Error('项目不存在，无法读取项目级 Skill。'), { code: 'ZEUS_PROJECT_NOT_FOUND', statusCode: 404 });
      return project.localPath;
    },
    account: {
      ensureReady: () =>
        codexAppServerManager
          .ensureReady({
            commandPath: currentCodexRuntimeCommandPath(),
            ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}),
          })
          .then(() => undefined),
      startLogin: () => codexAppServerManager.startChatGptLogin(),
      cancelLogin: (loginId) => codexAppServerManager.cancelChatGptLogin({ loginId }),
      logout: () => codexAppServerManager.logoutAccount(),
    },
    remoteControl: {
      ensureReady: ensureCodexRemoteControlReady,
      readStatus: () => codexAppServerManager.readRemoteControlStatus(),
      enable: () => codexAppServerManager.enableRemoteControl(),
      disable: () => codexAppServerManager.disableRemoteControl(),
      startPairing: () => codexAppServerManager.startRemoteControlPairing({ manualCode: true }),
      readPairingStatus: (input) => codexAppServerManager.readRemoteControlPairingStatus(input),
      revokeClient: (input) => codexAppServerManager.revokeRemoteControlClient(input),
      buildSnapshot: buildCodexRemoteControlSnapshot,
      persistEnabled: ({ enabled, status, occurredAt }) => {
        settings.setJson(codexRemoteControlEnabledSettingKey, enabled);
        auditLogs.append({
          actorType: 'user',
          action: enabled ? 'codex.remote_control.enabled' : 'codex.remote_control.disabled',
          resourceType: 'settings',
          ...(status.environmentId ? { resourceId: status.environmentId } : {}),
          payload: { status: status.status, serverName: status.serverName },
          createdAt: occurredAt,
        });
      },
      adoptEnabled: (enabled) => {
        platformMutableState.codexRemoteControlEnabled = enabled;
      },
    },
    configuration: {
      activate: activateCurrentCodexConfiguration,
      recordImported: (result) => {
        auditLogs.append({
          actorType: 'user',
          action: 'settings.codex_config.imported',
          resourceType: 'settings',
          payload: {
            imported: result.imported,
            skipped: result.skipped.map((entry) => ({ path: entry.path, reason: entry.reason })),
            backupCreated: result.backupRoot !== null,
            restartRequired: result.restartRequired,
            runtimeReloaded: result.runtimeReloaded,
            runtimeGenerationId: result.runtimeGenerationId,
          },
          createdAt: result.importedAt,
        });
      },
    },
    now,
    sendNativeError: sendNativeConversationApiError,
  });
  registerCopilotAccountRoutes({ server, manager: copilotRuntimeManager, readOnlyValidation });
  registerGrokAccountRoutes({ server, driver: grokNativeCoordinator.grokDriver, settings, persist: () => db.save() });
  registerAntigravityAccountRoutes({ server, driver: antigravityNativeCoordinator.antigravityDriver, settings, persist: () => db.save() });
  /** 停止、继续与工具审批返回会话原有的 Provider。 */
  const managedCoordinatorFor = (kind: ManagedAgentKind) => (kind === 'grok' ? grokNativeCoordinator : kind === 'antigravity' ? antigravityNativeCoordinator : kind === 'copilot' ? copilotNativeCoordinator : piNativeCoordinator);
  /** 原生 app-server 与托管客户端共用产品队列和对话操作。 */
  const conversationCoordinatorFor = (kind: unknown) => (isManagedAgentKind(kind) ? managedCoordinatorFor(kind) : codexNativeCoordinator);
  registerZeusPluginRoutes({
    server,
    plugins: zeusPluginService,
    runtime: zeusConversationPluginRuntime,
    dangerouslyBypassHookTrust: dangerouslyBypassPluginHookTrust === true,
    hasProject: (projectId) => Boolean(projects.getById(projectId)),
  });

  server.get(
    '/api/projects/:projectId/conversations',
    async (
      request: FastifyRequest<{
        Params: { projectId: string };
        Querystring: {
          query?: string;
          limit?: string;
          offset?: string;
          archived?: string;
        };
      }>,
      reply,
    ): Promise<ConversationHistoryPage | unknown> => {
      const projectId = String(request.params.projectId);
      const project = projects.getById(projectId);
      if (!project) {
        return reply.code(404).send({
          error: 'ZEUS_PROJECT_NOT_FOUND',
          message: 'Project not found',
        });
      }
      const limit = Number.parseInt(String(request.query.limit ?? ''), 10);
      const offset = Number.parseInt(String(request.query.offset ?? ''), 10);
      const page = conversations.listByProject(project.id, {
        query: typeof request.query.query === 'string' ? request.query.query : undefined,
        limit: Number.isFinite(limit) ? limit : undefined,
        offset: Number.isFinite(offset) ? offset : undefined,
        archived: String(request.query.archived ?? '') === 'true',
      });
      return {
        ...page,
        items: page.items.map(toConversationHistoryItem),
      };
    },
  );

  registerConversationCommandRoutes({
    /** 命令事务提交后才广播，失败回滚不能泄漏成功消息。 */
    saveSystemMessage: (conversationId, input) => {
      /** 原消息与位置登记共用当前命令事务。 */
      const message = conversationSnapshotV2.systemMessages.save(conversationId, input);
      /** 内容修订用于重复广播去重，恢复不改变位置修订。 */
      const revision = `${message.transcript.sources[0]!.revision}:${message.transcript.placement.placementRevision}:${message.transcript.placement.orderEpoch}`;
      conversationSyncProtocol.append({
        conversationId,
        type: 'conversation.system_message.updated',
        eventId: `system-message:${conversationId}:${message.id}:${revision}`,
        occurredAt: message.recoveredAt ?? message.occurredAt,
        payload: { projectId: conversations.getRecordById(conversationId)!.projectId, message, entityRevision: revision },
      });
      return message;
    },
    server,
    application: conversationCommands,
    projects,
    tasks,
    conversations,
    goals: conversationGoals,
    codex: {
      ...codexNativeCoordinator,
      readGoal: (input) => conversationCoordinatorFor(conversations.getRecordById(input.conversationId)?.agentKind).readGoal(input),
      setGoal: (input) => conversationCoordinatorFor(conversations.getRecordById(input.conversationId)?.agentKind).setGoal(input),
      pauseGoal: (input) => conversationCoordinatorFor(conversations.getRecordById(input.conversationId)?.agentKind).pauseGoal(input),
      resumeGoal: (input) => conversationCoordinatorFor(conversations.getRecordById(input.conversationId)?.agentKind).resumeGoal(input),
      clearGoal: (input) => conversationCoordinatorFor(conversations.getRecordById(input.conversationId)?.agentKind).clearGoal(input),
    },
    archiveNativeConversation,
    prepareConversationArchive,
    restoreNativeConversation,
    validateContextCapacity: async (conversation, model) => {
      if (conversation.contextCapacityTokens === null) return;
      /** 复用界面的同一能力来源，换模型不能把旧预算静默丢掉。 */
      const capabilities = await conversationCapabilityQueries.readConversation(conversation.projectId);
      const identity = model ?? capabilities.preferredModel ?? conversation.modelId ?? conversation.providerModel;
      const selected = capabilities.models.find((entry) => entry.id === identity || entry.model === identity);
      if (!selected?.contextCapacity?.choices.includes(conversation.contextCapacityTokens))
        throw Object.assign(new Error(selected?.contextCapacity?.reason ?? '目标模型不支持会话已冻结预算。'), { code: 'ZEUS_CONTEXT_CAPACITY_UNSUPPORTED', statusCode: 400 });
    },
    assertPermissionModeAllowed: (conversationId, permissionMode) => {
      const childBoundary = conversationRuntime.getSubagent(conversationId);
      if (childBoundary && ((childBoundary.permissionMode === 'read-only' && permissionMode !== 'read-only') || (childBoundary.permissionMode !== 'full-access' && permissionMode === 'full-access'))) {
        throw Object.assign(new Error('子代理不能超出父轮次授予的权限上限。'), { code: 'ZEUS_SUBAGENT_PERMISSION_LIMIT', statusCode: 400 });
      }
    },
    applyRuntimePermissionMode: (conversationId, permissionMode) => {
      const conversation = conversations.getRecordById(conversationId);
      if (!conversation) return;
      conversationCoordinatorFor(conversation.agentKind).applyPermissionMode(conversationId, permissionMode);
    },
    isConversationIdle: (conversation) => inferNativeConversationSnapshotState(conversation).type === 'idle',
    isTaskTerminal: taskManagementStatusIsTerminal,
    goalCapability: conversationGoalCapability,
    toConversationChoice: (conversation) => conversationChoiceQueries.toChoice(conversation),
    toConversationHistoryItem: toConversationHistoryItem,
    appendAuditLog,
    publishNativeEvent: publishNativeConversationEvent,
    sendNativeError: sendNativeConversationApiError,
  });

  registerConversationDispatchCommandRoutes({
    server,
    application: conversationDispatchCommands,
    operations: {
      readQueueState: (params) => toNativeQueueApiSnapshot(requireNativeQueueConversation(params)),
      changeSet: async ({ params, action, changeSetId, expectedState, operationIdentity }) =>
        turnChangeSetService.operate({
          projectId: params.projectId,
          conversationId: params.conversationId,
          turnId: conversationTurns.listByConversation(params.conversationId).find((candidate) => candidate.id === params.turnId || candidate.providerTurnId === params.turnId)?.id ?? params.turnId,
          action,
          request: { changeSetId, expectedState, idempotencyKey: operationIdentity },
        }),
      message: executeConversationDispatchMessage,
      queueUpdate: ({ params, content, attachments }) => {
        /** 附件授权只来自当前项目与当前提交，不复用其他会话的文件权限。 */
        const conversation = requireNativeQueueConversation(params);
        /** 只复用当前会话拥有的提交授权。 */
        const submission = conversationSubmissions.getById(params.submissionId);
        if (!submission || submission.conversationId !== conversation.id) throw nativeApiError('ZEUS_NATIVE_SUBMISSION_NOT_FOUND', 'Native submission was not found.', 404);
        /** 新附件按原会话项目校验可信目录。 */
        const project = projects.getById(conversation.projectId);
        if (!project) throw nativeApiError('ZEUS_PROJECT_NOT_FOUND', 'Conversation project was not found.', 404);
        /** 这里只读取服务端自己的持久化输入，忽略客户端声明的 authorizedPath。 */
        const persisted = JSON.parse(submission.inputJson) as { attachments?: NativeConversationAttachmentInput[] };
        /** 省略字段保留旧附件，明确传列表时复验每个资源。 */
        const normalized = attachments === undefined ? undefined : normalizeNativeConversationAttachments(attachments, project.localPath, persisted.attachments ?? []);
        return conversationQueueCoreMutations.update({ conversationId: params.conversationId, submissionId: params.submissionId, content, ...(normalized !== undefined ? { attachments: normalized } : {}) });
      },
      queueRetry: ({ params }) => {
        const conversation = requireNativeQueueConversation(params);
        const expertExecution = conversationExperts.getExecution(params.submissionId);
        if (expertExecution && expertExecution.conversationId === conversation.id) return retryExpertExecution(conversation.id, expertExecution.id);
        return conversationQueueCoreMutations.retry({ conversationId: params.conversationId, submissionId: params.submissionId });
      },
      prepareQueueReroute: prepareConversationQueueReroute,
      queueReroute: ({ params, prepared }) => applyConversationQueueReroute(params, prepared as Parameters<typeof applyConversationQueueReroute>[1]),
      queueDelete: ({ params, returnToDraft }) => {
        requireNativeQueueConversation(params);
        return conversationQueueCoreMutations.delete({ conversationId: params.conversationId, submissionId: params.submissionId, returnToDraft });
      },
      /** 从同一入口把指定轮次交给当前会话的 Provider。 */
      queueSendNow: async ({ params, expectedTurnId, operationIdentity, providerWriteLifecycle }) => {
        const conversation = requireNativeQueueConversation(params);
        const operation = await conversationCoordinatorFor(conversation.agentKind).sendQueuedNow({
          conversationId: conversation.id,
          submissionId: params.submissionId,
          expectedTurnId,
          providerWriteLifecycle,
        });
        const updatedConversation = conversations.getById(conversation.id);
        const submission = conversationSubmissions.getById(operation.submissionId);
        if (!updatedConversation || !submission) throw nativeApiError('ZEUS_NATIVE_ACCEPTANCE_NOT_DURABLE', 'Native send-now acceptance was not persisted.');
        return toNativeDurableAcceptance(operationIdentity, operation.submissionId, updatedConversation, submission);
      },
      turnInterrupt: async ({ params, operationIdentity }) => {
        const conversation = requireNativeQueueConversation(params);
        const compactionSubmissionId = stopContextCompaction(conversation.id, params.turnId);
        if (compactionSubmissionId) return toNativeInterruptAcceptance(operationIdentity, params.turnId, conversation, conversationSubmissions.getById(compactionSubmissionId));
        const turn = conversationTurns.listByConversation(conversation.id).find((candidate) => candidate.id === params.turnId || candidate.providerTurnId === params.turnId);
        if (!turn) throw Object.assign(nativeApiError('ZEUS_NATIVE_TURN_NOT_FOUND', 'Native provider turn not found'), { statusCode: 404 });
        if (!turn.providerTurnId && turn.clientSubmissionId) {
          const executions = conversationExperts.listExecutionsBySubmission(turn.clientSubmissionId);
          if (executions.length === 0) throw Object.assign(nativeApiError('ZEUS_NATIVE_TURN_NOT_FOUND', 'Native provider turn not found'), { statusCode: 404 });
          const interruptedAt = now().toISOString();
          for (const execution of executions) {
            if (['completed', 'failed', 'interrupted', 'cancelled'].includes(execution.status)) continue;
            const child = conversations.getById(execution.childConversationId);
            const childTurn = conversationTurns.getLatestActiveByConversation(execution.childConversationId);
            if (child && childTurn?.providerTurnId) {
              try {
                if (isManagedAgentKind(child.agentKind)) await managedCoordinatorFor(child.agentKind).interruptTurn({ conversation: child, providerTurnId: childTurn.providerTurnId });
                else await codexNativeCoordinator.interruptTurn({ conversationId: child.id, providerTurnId: childTurn.providerTurnId });
              } catch {
                // 父轮次的停止意图仍需耐久收口；子 Provider 的迟到结果会被终态门禁丢弃。
              }
            }
            const interrupted = conversationExperts.setExecutionStatus({ executionId: execution.id, status: 'interrupted', updatedAt: interruptedAt });
            publishNativeConversationEvent('conversation.expert.execution.changed', {
              conversationId: conversation.id,
              turnId: turn.id,
              execution: {
                id: interrupted.id,
                submissionId: interrupted.submissionId,
                ordinal: interrupted.ordinal,
                status: interrupted.status,
                actor: JSON.parse(interrupted.employeeSnapshotJson),
                text: interrupted.answer ?? '',
                error: interrupted.errorJson ? JSON.parse(interrupted.errorJson) : null,
              },
            });
          }
          conversationExperts.finishRoundIfTerminal(turn.clientSubmissionId, interruptedAt);
          await db.save();
          queueMicrotask(() => void dispatchUnifiedConversationQueueHead?.(conversation.id).catch(() => undefined));
          const updatedConversation = conversations.getById(conversation.id);
          const submission = conversationSubmissions.getById(turn.clientSubmissionId);
          if (!updatedConversation) throw nativeApiError('ZEUS_NATIVE_ACCEPTANCE_NOT_DURABLE', 'Native interrupt acceptance was not persisted.');
          return toNativeInterruptAcceptance(operationIdentity, params.turnId, updatedConversation, submission);
        }
        await stopConversationSubagents(conversation.id);
        const operation = isManagedAgentKind(conversation.agentKind)
          ? await managedCoordinatorFor(conversation.agentKind).interruptTurn({ conversation, providerTurnId: turn.providerTurnId! })
          : await codexNativeCoordinator.interruptTurn({ conversationId: conversation.id, providerTurnId: turn.providerTurnId! });
        const updatedConversation = conversations.getById(conversation.id);
        const submission = operation.submissionId ? conversationSubmissions.getById(operation.submissionId) : undefined;
        if (!updatedConversation) throw nativeApiError('ZEUS_NATIVE_ACCEPTANCE_NOT_DURABLE', 'Native interrupt acceptance was not persisted.');
        return toNativeInterruptAcceptance(operationIdentity, turn.providerTurnId!, updatedConversation, submission);
      },
      serverRequestRespond: executeConversationDispatchRequestResponse,
      preparePlanImplementationAttachments: ({ params, attachments }) => {
        const conversation = requireNativeQueueConversation(params);
        /** 已处理请求交给命令回执重放；原附件移动后也不能丢失已接纳结果。 */
        const planRequest = conversationPlanActions.getById(params.requestId);
        if (planRequest?.conversationId === conversation.id && planRequest.status !== 'pending') return [];
        /** 在修改计划前复用普通会话的路径、授权与资源格式校验。 */
        const project = projects.getById(conversation.projectId);
        if (!project) throw Object.assign(nativeApiError('ZEUS_PROJECT_NOT_FOUND', 'Conversation project not found.'), { statusCode: 404 });
        return normalizeNativeConversationAttachments(attachments, project.localPath);
      },
      planImplementationRespond: async ({ params, action, feedback, attachments, operationIdentity }) => {
        const conversation = requireNativeQueueConversation(params);
        const operation = await conversationCoordinatorFor(conversation.agentKind).respondToPlanImplementationRequest({
          conversationId: conversation.id,
          requestId: params.requestId,
          action,
          operationIdentity,
          ...(feedback !== undefined ? { feedback } : {}),
          ...(attachments?.length ? { attachments } : {}),
        });
        const planRequest = conversationPlanActions.getById(params.requestId);
        const updatedConversation = conversations.getById(conversation.id);
        if (!planRequest || !updatedConversation) throw nativeApiError('ZEUS_NATIVE_ACCEPTANCE_NOT_DURABLE', 'Plan implementation response was not persisted.');
        return { operation, request: planRequest, queue: toNativeQueueApiSnapshot(updatedConversation), acknowledged: true };
      },
      requestSnooze: ({ params }) => {
        const conversation = requireNativeQueueConversation(params);
        const providerRequest = conversationRequests.getById(params.requestId);
        if (!providerRequest || providerRequest.conversationId !== conversation.id) throw Object.assign(nativeApiError('ZEUS_CODEX_SERVER_REQUEST_NOT_FOUND', 'Codex server request not found'), { statusCode: 404 });
        conversationQueueCoreMutations.snooze({ conversationId: conversation.id, requestId: providerRequest.id });
        return { request: toNativeServerRequest(conversationRequests.getById(providerRequest.id)!) };
      },
      queueResume: async ({ params }) => {
        const conversation = requireNativeQueueConversation(params);
        if (isManagedAgentKind(conversation.agentKind)) {
          await managedCoordinatorFor(conversation.agentKind).resumeQueue({ conversationId: conversation.id, reason: 'interrupted' });
          return toNativeQueueApiSnapshot(conversations.getById(conversation.id)!);
        }
        return codexNativeCoordinator.resumeInterruptedQueue({ conversationId: conversation.id });
      },
      queueRecover: async ({ params, intent }) => {
        const conversation = requireNativeQueueConversation(params);
        // 检查只返回已有 Pi 事实；不重启执行器或重新准备合入目录。
        if (intent === 'check' && isManagedAgentKind(conversation.agentKind)) return toNativeQueueApiSnapshot(conversation);
        const conflictAttempt = taskIntegrationAttempts.getByConversationId(conversation.id);
        if (intent === 'continue' && conflictAttempt?.state === 'failed') {
          await retryTaskIntegrationAiPreparation(conversation, conflictAttempt);
          return toNativeQueueApiSnapshot(conversation);
        }
        if (isManagedAgentKind(conversation.agentKind)) {
          await managedCoordinatorFor(conversation.agentKind).resumeQueue({ conversationId: conversation.id, reason: 'recovery_required' });
          return toNativeQueueApiSnapshot(conversations.getById(conversation.id)!);
        }
        return codexNativeCoordinator.recoverQueue({ conversationId: conversation.id, intent });
      },
      queueReorder: ({ params, orderedSubmissionIds }) => {
        const conversation = requireNativeQueueConversation(params);
        return conversationQueueCoreMutations.reorder({ conversationId: conversation.id, orderedSubmissionIds });
      },
      afterMessageAccepted: ({ params, message }) => {
        if ((message.delivery ?? 'queue') !== 'queue') return;
        queueMicrotask(() => void dispatchUnifiedConversationQueueHead?.(params.conversationId).catch(() => undefined));
      },
      afterCoreAccepted: ({ kind, params }) => {
        if (kind === 'request_snooze') {
          if ('requestId' in params) {
            publishNativeConversationEvent('conversation.request.snoozed', { conversationId: params.conversationId, requestId: String(params.requestId) });
          }
          return;
        }
        publishNativeConversationEvent('conversation.queue.changed', { conversationId: params.conversationId });
        if (kind === 'queue_retry' || kind === 'queue_reroute' || kind === 'queue_delete') {
          queueMicrotask(() => void dispatchUnifiedConversationQueueHead?.(params.conversationId).catch(() => undefined));
        }
      },
    },
    sendNativeError: sendNativeConversationApiError,
    sendChangeSetError: (reply, error) =>
      reply.code(changeSetErrorStatus(error)).send({
        error: turnChangeSetErrorCode(error),
        message: error instanceof Error ? error.message : 'Turn change set operation failed.',
        ...(error instanceof Error && 'paths' in error && Array.isArray((error as Error & { paths?: unknown }).paths) ? { paths: (error as Error & { paths: unknown[] }).paths } : {}),
      }),
  });

  type PreparedConversationProject = { kind: 'project'; project: ZeusProjectRecord };
  type PreparedConversationTask = { kind: 'task'; project: ZeusProjectRecord; task: ZeusTaskRecord };

  registerConversationStartCommandRoutes({
    server,
    application: conversationStartCommands,
    operations: {
      prepareProjectConversation: async ({ projectId, value }) => {
        const project = projects.getById(projectId);
        if (!project) conversationStartReject(404, 'ZEUS_PROJECT_NOT_FOUND', 'Project not found');
        assertRequestedAgentKind(value);
        if (value.mode !== 'create') conversationStartReject(400, 'ZEUS_INVALID_CONVERSATION_START', 'Project conversations require mode create.');
        return { kind: 'project', project } satisfies PreparedConversationProject;
      },
      startProjectConversation: ({ prepared, value, operationIdentity, markExternalWriteStarted }) => {
        const { project } = requirePreparedConversationProject(prepared);
        return executeProjectConversationIdempotent(project, value, operationIdentity, markExternalWriteStarted);
      },
      prepareTaskConversation: async ({ taskId, value }) => {
        const task = tasks.getById(taskId);
        if (!task) conversationStartReject(404, 'ZEUS_TASK_NOT_FOUND', 'Task not found');
        // 新建仍遵循任务状态；继续已存在且未归档的会话由会话入口核对资格。
        if (value.mode !== 'resume' && taskManagementStatusIsTerminal(task)) {
          conversationStartReject(409, 'ZEUS_TASK_REOPEN_REQUIRED', 'This task is completed or cancelled. Reopen the task and restore one archived conversation before continuing.');
        }
        const project = projects.getById(task.projectId);
        if (!project) conversationStartReject(404, 'ZEUS_PROJECT_NOT_FOUND', 'Project not found');
        assertRequestedAgentKind(value);
        return { kind: 'task', project, task } satisfies PreparedConversationTask;
      },
      startTaskConversation: ({ prepared, value, operationIdentity, markExternalWriteStarted }) => {
        const { project, task } = requirePreparedConversationTask(prepared);
        return executeTaskConversationIdempotent(project, task, value, operationIdentity, markExternalWriteStarted);
      },
      isExplicitRejection: isExplicitConversationStartRejection,
    },
    sendNativeError: sendNativeConversationApiError,
  });

  function requirePreparedConversationProject(value: unknown): PreparedConversationProject {
    if (!isNativeApiRecord(value) || value.kind !== 'project' || !isNativeApiRecord(value.project)) {
      conversationStartReject(500, 'ZEUS_CONVERSATION_START_PREPARE_MISSING', 'Prepared project command context is unavailable.');
    }
    return value as unknown as PreparedConversationProject;
  }

  function requirePreparedConversationTask(value: unknown): PreparedConversationTask {
    if (!isNativeApiRecord(value) || value.kind !== 'task' || !isNativeApiRecord(value.project) || !isNativeApiRecord(value.task)) {
      conversationStartReject(500, 'ZEUS_CONVERSATION_START_PREPARE_MISSING', 'Prepared task conversation context is unavailable.');
    }
    return value as unknown as PreparedConversationTask;
  }

  server.get('/api/projects/:projectId/conversations/:conversationId/goal', async (request: FastifyRequest<{ Params: { projectId: string; conversationId: string } }>, reply) => {
    const conversation = conversations.getById(request.params.conversationId);
    if (!conversation || conversation.projectId !== request.params.projectId || conversation.transportKind !== 'codex_native') {
      return reply.code(404).send({ error: 'ZEUS_NATIVE_CONVERSATION_NOT_FOUND', message: 'Native conversation not found' });
    }
    if (readOnlyValidation) {
      return {
        goal: conversationGoals.get(conversation.id) ?? null,
        timeline: conversationGoals.listEvents(conversation.id),
        capability: { supported: false, enabled: false, stage: null, reason: 'unverified' as const },
        projection: {
          source: 'copied_database' as const,
          refreshBlocked: true,
          limitation: '只读验证只展示复制时已持久化的目标投影，不访问 Provider，也不把它描述为最新状态。',
        },
      };
    }
    try {
      const goal = await conversationCoordinatorFor(conversation.agentKind).readGoal({ conversationId: conversation.id });
      return { goal, timeline: conversationGoals.listEvents(conversation.id), capability: conversationGoalCapability(conversation) };
    } catch (error) {
      return sendNativeConversationApiError(reply, error);
    }
  });

  server.get(
    '/api/projects/:projectId/conversations/:conversationId/choice',
    async (
      request: FastifyRequest<{
        Params: { projectId: string; conversationId: string };
        Querystring: { from?: string };
      }>,
      reply,
    ) => {
      const project = projects.getById(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
      const conversation = conversations.getRecordById(request.params.conversationId);
      if (!conversation || conversation.projectId !== project.id || (request.query.from === 'search' && !conversationChoiceQueries.searchConversationVisible(project.id, conversation.id))) {
        return reply.code(404).send({ error: 'ZEUS_CONVERSATION_NOT_FOUND', message: 'Conversation not found' });
      }
      return conversationChoiceQueries.toChoice(conversation, conversationChoiceQueries.buildContext(project.id));
    },
  );

  server.get(
    '/api/projects/:projectId/conversations/:conversationId/pending-requests',
    async (
      request: FastifyRequest<{
        Params: { projectId: string; conversationId: string };
      }>,
      reply,
    ) => {
      const project = projects.getById(request.params.projectId);
      if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
      const conversation = conversations.getRecordById(request.params.conversationId);
      if (!conversation || conversation.projectId !== project.id) {
        return reply.code(404).send({ error: 'ZEUS_CONVERSATION_NOT_FOUND', message: 'Conversation not found' });
      }
      const pendingPlanAction = conversationPlanActions.getLatestPending(conversation.id);
      // 询问回答是用户参与会话的正文历史，不是一次性 pending UI。只补回已经解决的
      // request_user_input；命令审批等协议请求仍由处理过程承载，避免扩大首屏载荷。
      const directRequests = conversationRequests.listByConversation(conversation.id).filter((request) => request.status === 'pending' || (request.requestKind === 'request_user_input' && request.status === 'resolved'));
      const expertRequests = conversationExperts.listParticipants(conversation.id).flatMap((participant) => conversationRequests.listPendingByConversation(participant.childConversationId));
      const visibleRequests = [...directRequests, ...expertRequests];
      return {
        conversationId: conversation.id,
        // 先保留存储层本地身份；Renderer 会使用当前快照已知的映射统一为 Provider
        // 身份。这样超出最近轮次窗口的旧正文和旧回答仍共同使用本地 turnId，
        // 不会因为只有回答被提前转换而拆散到两个轮次。
        requests: visibleRequests.map((providerRequest) => {
          const projected = toNativeServerRequest(providerRequest);
          const execution = conversationExperts.getActiveExecutionByChildConversation(providerRequest.conversationId);
          if (!execution) return projected;
          const parentTurn = conversationTurns.listByConversation(conversation.id).find((turn) => turn.clientSubmissionId === execution.submissionId);
          return {
            ...projected,
            conversationId: conversation.id,
            ...(parentTurn ? { turnId: parentTurn.id } : {}),
            actor: JSON.parse(execution.employeeSnapshotJson),
            expertExecutionId: execution.id,
            ordinal: execution.ordinal,
          };
        }),
        planImplementationRequests: pendingPlanAction ? [pendingPlanAction] : [],
      };
    },
  );

  server.get(
    '/api/projects/:projectId/conversations/:conversationId',
    async (
      request: FastifyRequest<{
        Params: { projectId: string; conversationId: string };
      }>,
      reply,
    ): Promise<ConversationHistoryItem | unknown> => {
      const project = projects.getById(request.params.projectId);
      if (!project) {
        return reply.code(404).send({
          error: 'ZEUS_PROJECT_NOT_FOUND',
          message: 'Project not found',
        });
      }
      const conversation = conversations.getById(request.params.conversationId);
      if (!conversation || conversation.projectId !== project.id) {
        return reply.code(404).send({
          error: 'ZEUS_CONVERSATION_NOT_FOUND',
          message: 'Conversation not found',
        });
      }
      reply.header('deprecation', 'true');
      reply.header('link', `</api/projects/${encodeURIComponent(project.id)}/conversations/${encodeURIComponent(conversation.id)}/snapshot-v2>; rel="successor-version"`);
      return reply.code(410).send({
        error: 'ZEUS_CONVERSATION_SNAPSHOT_V1_RETIRED',
        message: '会话 V1 快照已经退役；请使用 Snapshot V2。',
        successor: `/api/projects/${encodeURIComponent(project.id)}/conversations/${encodeURIComponent(conversation.id)}/snapshot-v2`,
      });
    },
  );

  server.get('/api/projects/:projectId/conversations/:conversationId/resources', async (request: FastifyRequest<{ Params: { projectId: string; conversationId: string } }>, reply) => {
    const conversation = conversations.getById(request.params.conversationId);
    if (!conversation || conversation.projectId !== request.params.projectId) {
      return reply.code(404).send({ error: 'ZEUS_CONVERSATION_NOT_FOUND', message: 'Conversation not found' });
    }
    return {
      items: conversationResources
        .listByConversation(conversation.id)
        .map(toConversationResource)
        .filter((resource): resource is NonNullable<typeof resource> => resource !== null),
    };
  });

  /** 核对资源授权目录是否属于已正常回收的会话或任务工作树。 */
  function isReclaimedConversationResource(conversationId: string, projectId: string, intent: ReturnType<typeof toConversationResourceOpenIntent>): boolean {
    if (intent.kind !== 'file' || intent.authority.systemOpenOnly === true) return false;
    const allowedRoot = intent.authority.allowedRoot;
    if (typeof allowedRoot !== 'string' || !allowedRoot || existsSync(allowedRoot)) return false;
    const conversation = conversations.getRecordById(conversationId);
    if (!conversation || conversation.projectId !== projectId) return false;
    if (conversation.workspaceId) {
      const workspace = taskWorkspaces.getById(conversation.workspaceId);
      return Boolean(workspace && !workspace.worktreePath && ['merged', 'reclaimed', 'discarded'].includes(workspace.state));
    }
    const executionRoot = resolveNativeConversationExecutionRoot(conversation);
    if (!executionRoot) return false;
    const root = resolve(executionRoot);
    return isPathInsideRoot(resolve(allowedRoot), root) && conversationWorktreeRecovery.list(projectId, root).length > 0;
  }

  server.get('/api/projects/:projectId/conversations/:conversationId/resources/:resourceId/open-intent', async (request: FastifyRequest<{ Params: { projectId: string; conversationId: string; resourceId: string } }>, reply) => {
    const record = conversationResources.getById(request.params.resourceId);
    if (!record || record.projectId !== request.params.projectId || record.conversationId !== request.params.conversationId) {
      return reply.code(404).send({ error: 'ZEUS_CONVERSATION_RESOURCE_NOT_FOUND', message: 'Conversation resource not found' });
    }
    const intent = toConversationResourceOpenIntent(record, conversationAttachmentRoot);
    return isReclaimedConversationResource(record.conversationId, record.projectId, intent) ? { ...intent, authority: { ...intent.authority, reclaimed: true } } : intent;
  });

  server.get(
    '/api/projects/:projectId/conversations/:conversationId/resources/:resourceId/preview',
    async (request: FastifyRequest<{ Params: { projectId: string; conversationId: string; resourceId: string }; Querystring: { part?: 'content' | 'review' } }>, reply) => {
      const record = conversationResources.getById(request.params.resourceId);
      if (!record || record.projectId !== request.params.projectId || record.conversationId !== request.params.conversationId) {
        return reply.code(404).send({ error: 'ZEUS_CONVERSATION_RESOURCE_NOT_FOUND', message: 'Conversation resource not found' });
      }
      const resource = toConversationResource(record);
      if (!resource || resource.kind === 'website') {
        return reply.code(400).send({ error: 'ZEUS_CONVERSATION_RESOURCE_NOT_PREVIEWABLE', message: 'This resource is not a local previewable file' });
      }
      try {
        /** 源码与通用文件审阅使用相同的授权和 Git 比较口径。 */
        const intent = toConversationResourceOpenIntent(record, conversationAttachmentRoot);
        if (isReclaimedConversationResource(record.conversationId, record.projectId, intent)) {
          return reply.code(409).send({ error: 'ZEUS_CONVERSATION_WORKTREE_RECLAIMED', message: '工作目录已回收，重新打开任务后可查看原文件。' });
        }
        if (request.query.part === 'review') return (await readConversationFileReview(resource, intent)) ?? null;
        const preview = await readConversationResourcePreview(resource, intent, request.query.part === 'content');
        if (request.query.part === 'content') return preview;
        return { ...preview, review: await readConversationFileReview(resource, intent) };
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? String((error as Error & { code?: unknown }).code ?? '') : '';
        const status = code === 'ZEUS_CONVERSATION_RESOURCE_FORBIDDEN' ? 403 : code === 'ZEUS_CONVERSATION_RESOURCE_TOO_LARGE' ? 413 : 409;
        return reply.code(status).send({
          error: code || 'ZEUS_CONVERSATION_RESOURCE_PREVIEW_FAILED',
          message: error instanceof Error ? error.message : 'Conversation resource preview failed',
        });
      }
    },
  );

  type TurnChangeFileOpenParams = { projectId: string; conversationId: string; turnId: string; changeSetId: string; fileId: string };

  function turnChangeFileOpenError(code: string, message: string, statusCode: number): Error & { code: string; statusCode: number } {
    return Object.assign(new Error(message), { code, statusCode });
  }

  /** 历史预览和当前文件打开共用会话、轮次及文件归属校验。 */
  function resolveTurnChangeFileRecord(params: TurnChangeFileOpenParams) {
    const conversation = conversations.getById(params.conversationId);
    if (!conversation || conversation.projectId !== params.projectId) {
      throw turnChangeFileOpenError('ZEUS_CONVERSATION_NOT_FOUND', 'Conversation not found.', 404);
    }
    const turn = conversationTurns.listByConversation(conversation.id).find((candidate) => candidate.id === params.turnId || candidate.providerTurnId === params.turnId);
    if (!turn) throw turnChangeFileOpenError('ZEUS_CONVERSATION_TURN_NOT_FOUND', 'Conversation turn not found.', 404);
    const changeSet = turnChangeSets.getByTurn(conversation.id, turn.id);
    if (!changeSet || changeSet.id !== params.changeSetId || changeSet.projectId !== params.projectId) {
      throw turnChangeFileOpenError('ZEUS_TURN_CHANGE_SET_NOT_FOUND', 'Turn change set not found.', 404);
    }
    const file = turnChangeFiles.getById(params.fileId);
    if (!file || file.changeSetId !== changeSet.id) {
      throw turnChangeFileOpenError('ZEUS_TURN_CHANGE_FILE_NOT_FOUND', 'Turn change file not found.', 404);
    }
    if (changeSet.state === 'capturing' || changeSet.state === 'undoing' || changeSet.state === 'reapplying') {
      throw turnChangeFileOpenError('ZEUS_TURN_CHANGE_FILE_TRANSITIONING', 'The changed file is currently being updated. Try again after the operation finishes.', 409);
    }
    return { conversation, turn, changeSet, file };
  }

  function resolveTurnChangeFileOpenGrant(params: TurnChangeFileOpenParams): ConversationFileOpenGrant {
    const { conversation, turn, changeSet, file } = resolveTurnChangeFileRecord(params);
    const currentPath = changeSet.state === 'undone' ? file.oldPath : file.newPath;
    if (!currentPath) {
      throw turnChangeFileOpenError('ZEUS_TURN_CHANGE_FILE_NOT_PRESENT', 'The changed file does not exist in the current workspace state.', 409);
    }
    const executionRoot = resolveNativeConversationExecutionRoot(conversation);
    if (!executionRoot) {
      throw turnChangeFileOpenError('ZEUS_TURN_CHANGE_FILE_ROOT_UNAVAILABLE', 'The current workspace for this conversation is unavailable.', 409);
    }
    const grant = createConversationFileOpenGrant({
      id: `turn_change_file_open_${file.id}`,
      projectId: params.projectId,
      projectRoot: executionRoot,
      conversationId: conversation.id,
      turnId: turn.id,
      itemId: file.sourceItemId ?? file.id,
      projectRelativePath: currentPath,
      now: now().toISOString(),
    });
    if (!grant) {
      throw turnChangeFileOpenError('ZEUS_TURN_CHANGE_FILE_PATH_FORBIDDEN', 'The changed file path is outside the current workspace.', 403);
    }
    const absolutePath = typeof grant.intent.target.absolutePath === 'string' ? grant.intent.target.absolutePath : '';
    const allowedRoot = typeof grant.intent.authority.allowedRoot === 'string' ? grant.intent.authority.allowedRoot : '';
    let rootRealPath: string;
    let fileRealPath: string;
    try {
      rootRealPath = realpathSync(allowedRoot);
    } catch {
      throw turnChangeFileOpenError('ZEUS_TURN_CHANGE_FILE_ROOT_UNAVAILABLE', 'The current workspace for this conversation is unavailable.', 409);
    }
    try {
      fileRealPath = realpathSync(absolutePath);
    } catch {
      throw turnChangeFileOpenError('ZEUS_TURN_CHANGE_FILE_NOT_PRESENT', 'The changed file does not exist in the current workspace state.', 409);
    }
    if (!isPathInsideRoot(fileRealPath, rootRealPath) || fileRealPath === rootRealPath) {
      throw turnChangeFileOpenError('ZEUS_TURN_CHANGE_FILE_PATH_FORBIDDEN', 'The changed file resolves outside the current workspace.', 403);
    }
    if (!statSync(fileRealPath).isFile()) {
      throw turnChangeFileOpenError('ZEUS_TURN_CHANGE_FILE_NOT_FILE', 'The changed path is not a regular file.', 409);
    }
    return grant;
  }

  function sendTurnChangeFileOpenError(reply: FastifyReply, error: unknown) {
    const code = error instanceof Error && 'code' in error ? String((error as Error & { code?: unknown }).code ?? '') : '';
    const explicitStatus = error instanceof Error && 'statusCode' in error && typeof (error as Error & { statusCode?: unknown }).statusCode === 'number' ? (error as Error & { statusCode: number }).statusCode : null;
    const status = explicitStatus ?? (code === 'ZEUS_CONVERSATION_RESOURCE_FORBIDDEN' ? 403 : code === 'ZEUS_CONVERSATION_RESOURCE_TOO_LARGE' ? 413 : 409);
    return reply.code(status).send({
      error: code || 'ZEUS_TURN_CHANGE_FILE_OPEN_FAILED',
      message: error instanceof Error ? error.message : 'Turn change file open failed.',
    });
  }

  server.get('/api/projects/:projectId/conversations/:conversationId/turns/:turnId/change-set/:changeSetId/files/:fileId/open-intent', async (request: FastifyRequest<{ Params: TurnChangeFileOpenParams }>, reply) => {
    try {
      return resolveTurnChangeFileOpenGrant(request.params).intent;
    } catch (error) {
      return sendTurnChangeFileOpenError(reply, error);
    }
  });

  server.get('/api/projects/:projectId/conversations/:conversationId/turns/:turnId/change-set/:changeSetId/files/:fileId/preview', async (request: FastifyRequest<{ Params: TurnChangeFileOpenParams }>, reply) => {
    try {
      const grant = resolveTurnChangeFileOpenGrant(request.params);
      return await readConversationResourcePreview(grant.resource, grant.intent);
    } catch (error) {
      return sendTurnChangeFileOpenError(reply, error);
    }
  });

  server.get('/api/projects/:projectId/conversations/:conversationId/turns/:turnId/change-set', async (request: FastifyRequest<{ Params: { projectId: string; conversationId: string; turnId: string } }>, reply) => {
    const conversation = conversations.getById(request.params.conversationId);
    if (!conversation || conversation.projectId !== request.params.projectId) {
      return reply.code(404).send({ error: 'ZEUS_CONVERSATION_NOT_FOUND', message: 'Conversation not found' });
    }
    const turn = conversationTurns.listByConversation(conversation.id).find((candidate) => candidate.id === request.params.turnId || candidate.providerTurnId === request.params.turnId);
    if (!turn) return reply.code(404).send({ error: 'ZEUS_CONVERSATION_TURN_NOT_FOUND', message: 'Conversation turn not found' });
    const changeSet = turnChangeSetService.getByTurn(conversation.id, turn.id);
    if (!changeSet) return reply.code(404).send({ error: 'ZEUS_TURN_CHANGE_SET_NOT_FOUND', message: 'Turn change set not found' });
    return changeSet;
  });

  const readConversationToolResult = async (
    request: FastifyRequest<{
      Params: { projectId: string; conversationId: string; handle?: string };
      Querystring: { handle?: string; offset?: string; limit?: string };
    }>,
    reply: FastifyReply,
  ) => {
    const conversation = conversations.getRecordById(request.params.conversationId);
    if (!conversation || conversation.projectId !== request.params.projectId)
      return reply.code(404).send({
        error: 'ZEUS_CONVERSATION_NOT_FOUND',
        message: 'Conversation not found',
      });
    const handle = request.query.handle ?? request.params.handle;
    if (!handle)
      return reply.code(400).send({
        error: 'ZEUS_CONVERSATION_TOOL_RESULT_INVALID_HANDLE',
        message: '工具结果句柄不能为空。',
      });
    try {
      return await conversationToolResults.readPage({
        conversationId: conversation.id,
        handle,
        offset: request.query.offset === undefined ? undefined : Number(request.query.offset),
        limit: request.query.limit === undefined ? undefined : Number(request.query.limit),
      });
    } catch (error) {
      const code =
        error instanceof Error && 'code' in error
          ? String(
              (
                error as Error & {
                  code?: unknown;
                }
              ).code ?? '',
            )
          : 'ZEUS_CONVERSATION_TOOL_RESULT_READ_FAILED';
      return reply.code(code === 'ZEUS_CONVERSATION_TOOL_RESULT_NOT_FOUND' ? 404 : 409).send({
        error: code,
        message: error instanceof Error ? error.message : '工具结果读取失败。',
      });
    }
  };

  // 工具结果句柄与正文句柄同样可能超过路径参数上限；查询参数入口为当前协议，旧路径仅保留兼容。
  server.get('/api/projects/:projectId/conversations/:conversationId/tool-results', readConversationToolResult);
  server.get(
    '/api/projects/:projectId/conversations/:conversationId/tool-results/:handle',
    async (
      request: FastifyRequest<{
        Params: { projectId: string; conversationId: string; handle: string };
        Querystring: { handle?: string; offset?: string; limit?: string };
      }>,
      reply,
    ) => readConversationToolResult(request, reply),
  );

  server.get('/api/conversations/archived', async () => {
    const choices = conversationChoiceQueries.listArchivedChoices();
    return { choices };
  });

  server.get('/api/projects/:projectId/database/secret', async (request: FastifyRequest<{ Params: { projectId: string } }>, reply): Promise<ProjectDatabaseSecretSnapshot | unknown> => {
    const project = projects.getById(request.params.projectId);
    if (!project)
      return reply.code(404).send({
        error: 'ZEUS_PROJECT_NOT_FOUND',
        message: 'Project not found',
      });
    return readProjectDatabaseSecretSnapshot(project.id);
  });

  server.put(
    '/api/projects/:projectId/database/secret',
    async (
      request: FastifyRequest<{
        Params: { projectId: string };
        Body: SettingsCommandRequest<SaveProjectDatabaseSecretBody>;
      }>,
      reply,
    ): Promise<ProjectDatabaseSecretSnapshot | unknown> => {
      try {
        const parsed = settingsCommands.parse<SaveProjectDatabaseSecretBody>({
          value: request.body,
          commandType: settingsCommandTypes.projectDatabaseSecretPut,
          scopeKind: 'project',
          expectedScopeId: () => request.params.projectId,
        });
        const project = projects.getById(request.params.projectId);
        if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
        const secretKey = getProjectDatabasePasswordSecretKey(project.id);
        if (!secretKey) return reply.code(400).send({ error: 'ZEUS_DATABASE_CONNECTION_NOT_CONFIGURED', message: 'Project database connection name is required before saving a password' });
        const password = parsed.input.password?.trim();
        if (!password) return reply.code(400).send({ error: 'ZEUS_INVALID_SECRET', message: 'Database connection password is required' });
        const mutation = await settingsCommands.executeExternal({
          parsed,
          destinationId: 'project_database_secret',
          resourceId: secretKey.key,
          externalOperationId: `${parsed.operationIdentity}:keychain-put`,
          sensitiveValues: [password],
          invoke: async () => {
            await secretStore.setSecret(secretKey.key, password);
            return { connectionName: secretKey.connectionName, password: getSecretPresenceLabel(password) };
          },
          mutateAcceptedBusinessState: () => {
            appendAuditLog({
              actorType: 'local_api',
              action: 'security.secret.database_connection_password.saved',
              resourceType: 'secret',
              resourceId: secretKey.key,
              payload: { projectId: project.id, connectionName: secretKey.connectionName, configured: true, secretValueStored: false },
            });
          },
        });
        return mutation.result;
      } catch (error) {
        const mapped = settingsCommandHttpError(error, redactSensitiveText);
        return reply.code(mapped.statusCode).send(mapped.body);
      }
    },
  );

  server.delete(
    '/api/projects/:projectId/database/secret',
    async (request: FastifyRequest<{ Params: { projectId: string }; Body: SettingsCommandRequest<Record<string, never>> }>, reply): Promise<ProjectDatabaseSecretSnapshot | unknown> => {
      try {
        const parsed = settingsCommands.parse<Record<string, never>>({
          value: request.body,
          commandType: settingsCommandTypes.projectDatabaseSecretDelete,
          scopeKind: 'project',
          expectedScopeId: () => request.params.projectId,
        });
        if (Object.keys(parsed.input).length !== 0) return reply.code(400).send({ error: 'ZEUS_SETTINGS_COMMAND_INVALID', message: 'Database secret delete input must be empty.' });
        const project = projects.getById(request.params.projectId);
        if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
        const secretKey = getProjectDatabasePasswordSecretKey(project.id);
        const mutation = await settingsCommands.executeExternal({
          parsed,
          destinationId: 'project_database_secret',
          resourceId: secretKey?.key ?? `project:${project.id}:database-secret`,
          externalOperationId: `${parsed.operationIdentity}:keychain-delete`,
          invoke: async () => {
            if (secretKey) await secretStore.deleteSecret(secretKey.key);
            return { connectionName: secretKey?.connectionName ?? null, password: getSecretPresenceLabel(undefined) };
          },
          mutateAcceptedBusinessState: () => {
            appendAuditLog({
              actorType: 'local_api',
              action: 'security.secret.database_connection_password.deleted',
              resourceType: 'secret',
              resourceId: secretKey?.key ?? `project:${project.id}:database-secret`,
              payload: { projectId: project.id, connectionName: secretKey?.connectionName ?? null, configured: false },
            });
          },
        });
        return mutation.result;
      } catch (error) {
        const mapped = settingsCommandHttpError(error, redactSensitiveText);
        return reply.code(mapped.statusCode).send(mapped.body);
      }
    },
  );

  /** 项目模型偏好已退役，旧调用不能继续写入隐藏覆盖。 */
  server.put('/api/projects/:projectId/model-service-tier-preference', async (_request, reply) => reply.code(410).send({ error: 'ZEUS_PROJECT_PREFERENCES_REMOVED', message: '项目独立设置已移除，请在当前任务或会话中选择模型档位。' }));

  server.put(
    '/api/projects/:projectId/config',
    async (
      request: FastifyRequest<{
        Params: { projectId: string };
        Body: SettingsCommandRequest<UpdateProjectConfigBody>;
      }>,
      reply,
    ): Promise<ProjectConfigSnapshot | unknown> => {
      try {
        const parsed = settingsCommands.parse<UpdateProjectConfigBody>({
          value: request.body,
          commandType: settingsCommandTypes.projectConfigPut,
          scopeKind: 'project',
          expectedScopeId: () => request.params.projectId,
        });
        const project = projects.getById(request.params.projectId);
        if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
        /** 资源接口拒绝已退役字段，不接受隐藏的项目偏好。 */
        if (Object.keys(parsed.input).some((key) => !['vcs', 'database', 'security'].includes(key))) {
          return reply.code(400).send({ error: 'ZEUS_PROJECT_PREFERENCES_REMOVED', message: '项目独立设置已移除，仅可保存连接资源与授权。' });
        }
        const nextConfig = normalizeProjectConfig(project.id, parsed.input, readProjectConfig(project.id));
        if (!nextConfig) return reply.code(400).send({ error: 'ZEUS_INVALID_PROJECT_CONFIG', message: 'Project config must use safe single-line values and supported options' });
        if (hasDatabaseUriPassword(nextConfig.database.connectionName)) {
          return reply.code(400).send({ error: 'ZEUS_DATABASE_CONNECTION_SECRET_IN_URI', message: 'Database connection URI must not include a password; save the password in the project Keychain field.' });
        }
        const mutation = settingsCommands.executeCore({
          parsed,
          destinationId: 'project_config',
          resourceId: project.id,
          mutateBusinessState: () => {
            settings.setJson(projectConfigSettingsPrefix + project.id, nextConfig);
            appendAuditLog({
              actorType: 'local_api',
              action: 'project.config.updated',
              resourceType: 'project',
              resourceId: project.id,
              payload: { connectionName: nextConfig.database.connectionName, security: nextConfig.security },
            });
            return nextConfig;
          },
        });
        return mutation.result;
      } catch (error) {
        const mapped = settingsCommandHttpError(error, redactSensitiveText);
        return reply.code(mapped.statusCode).send(mapped.body);
      }
    },
  );

  server.get('/api/tasks/:taskId/git-workspaces', async (request: FastifyRequest<{ Params: { taskId: string } }>, reply) => {
    const task = tasks.getById(request.params.taskId);
    if (!task) return reply.code(404).send({ error: 'ZEUS_TASK_NOT_FOUND', message: 'Task not found' });
    const project = projects.getById(task.projectId);
    if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
    let items: Array<Record<string, unknown>>;
    try {
      items = await mapTaskRepositoriesWithConcurrency(taskWorkspaces.listByTask(task.id), async (workspace) => {
        try {
          return await readTaskWorkspaceSnapshot(project, workspace);
        } catch (error) {
          return unavailableTaskWorkspaceSnapshot(workspace, error);
        }
      });
    } catch (error) {
      return sendTaskGitApiError(reply, error);
    }
    return {
      taskId: task.id,
      projectId: project.id,
      primaryBranch: items[0]?.primaryBranch ?? null,
      localBranches: items[0]?.localBranches ?? [],
      targetBranches: items[0]?.targetBranches ?? [],
      items,
      workspaces: items,
    };
  });

  server.get('/api/tasks/:taskId/git-workspaces/index', async (request: FastifyRequest<{ Params: { taskId: string } }>, reply) => {
    const task = tasks.getById(request.params.taskId);
    if (!task) return reply.code(404).send({ error: 'ZEUS_TASK_NOT_FOUND', message: 'Task not found' });
    const project = projects.getById(task.projectId);
    if (!project) return reply.code(404).send({ error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' });
    /** 目录扫描返回未登记的失效路径，也保留已登记工作树的身份。 */
    let unavailableRepositories: UnavailableTaskRepository[];
    try {
      unavailableRepositories = readOnlyValidation ? [] : await reconcileTaskRepositories(project, task.id);
    } catch (error) {
      return sendTaskGitApiError(reply, error);
    }
    /** 不把失效状态写回数据库，现有会话仍可按工作区身份定位同环境的其他仓库。 */
    const unavailableIds = new Set(unavailableRepositories.map((entry) => entry.workspaceId));
    const items = taskWorkspaces.listByTask(task.id).map((workspace) => ({
      ...workspace,
      activeConversationCount: countTaskWorkspaceActiveConversations(workspace),
      ...(unavailableIds.has(workspace.id) ? { unavailable: true } : {}),
    }));
    /** 新增仓库按任务环境展示，不因缺少任务工作区记录而从交付页消失。 */
    const pendingRepositories = taskEnvironments.listByTask(task.id).flatMap((environment: ZeusTaskEnvironmentRecord) => {
      /** 已关闭环境保留历史成果，不重新扩展其仓库成员。 */
      const members = taskWorkspaces.listByEnvironment(environment.id);
      if (!environment.rootPath || environment.state !== 'ready' || !members.some((member) => member.kind !== 'conflict' && member.state !== 'discarded')) return [];
      return missingTaskRepositories(projectRepositories.listByProject(project.id), members).map((repository) => ({
        environmentId: environment.id,
        repositoryId: repository.id,
        repositoryName: repository.name,
        relativePath: repository.relativePath,
        branchName: members.find((member) => member.kind !== 'conflict' && member.state !== 'discarded')?.branchName ?? '',
      }));
    });
    return { taskId: task.id, projectId: project.id, items, workspaces: items, pendingRepositories, ...(unavailableRepositories.length ? { unavailableRepositories } : {}) };
  });

  server.get('/api/tasks/:taskId/git-workspaces/:workspaceId/snapshot', async (request: FastifyRequest<{ Params: { taskId: string; workspaceId: string } }>, reply) => {
    const resolved = resolveTaskWorkspaceRequest(request.params.taskId, request.params.workspaceId);
    if ('error' in resolved) return reply.code(resolved.status).send(resolved.error);
    try {
      return { workspace: await readTaskWorkspaceSnapshot(resolved.project, resolved.workspace) };
    } catch (error) {
      return sendTaskGitApiError(reply, error);
    }
  });

  server.get(
    '/api/tasks/:taskId/git-workspaces/:workspaceId/file-diff',
    async (
      request: FastifyRequest<{
        Params: { taskId: string; workspaceId: string };
        Querystring: { path?: string; scope?: string };
      }>,
      reply,
    ) => {
      const resolved = resolveTaskWorkspaceRequest(request.params.taskId, request.params.workspaceId);
      if ('error' in resolved) return reply.code(resolved.status).send(resolved.error);
      const path = request.query.path?.trim();
      if (!path) return reply.code(400).send({ error: 'ZEUS_GIT_PATH_REQUIRED', message: 'path is required' });
      try {
        if (request.query.scope === 'committed') {
          return await getTaskBranchFileDiff(resolved.workspace.repositoryPath || resolved.project.localPath, resolved.workspace.sourceBranch, resolved.workspace.branchName, path, resolved.workspace.sourceHeadSha);
        }
        if (!resolved.workspace.worktreePath)
          return reply.code(409).send({
            error: 'ZEUS_TASK_WORKTREE_UNAVAILABLE',
            message: 'Task worktree is not available.',
          });
        return await getTaskWorkspaceFileDiff(resolved.workspace.worktreePath, path);
      } catch (error) {
        return sendTaskGitApiError(reply, error);
      }
    },
  );

  /** 主进程专用的只读授权解析；客户端不提供绝对路径或任意快照位置。 */
  server.post('/api/file-preview/intent', async (request: FastifyRequest<{ Body: FilePreviewRequest }>, reply) => {
    try {
      /** 运行时检查仍然必须存在，类型声明不能替代边界验证。 */
      const input = request.body;
      if (!input || typeof input !== 'object') throw new Error('文件预览请求无效。');
      for (const [key, value] of Object.entries(input)) {
        if (typeof value !== 'string' || value.length > 4096 || value.includes('\0')) throw new Error(`文件预览参数无效：${key}`);
      }
      /** 各来源只返回已登记身份对应的读取授权。 */
      let intent: FilePreviewIntent;
      if (input.kind === 'source') {
        const project = projects.getById(input.projectId);
        if (!project?.localPath || typeof input.path !== 'string') throw new Error('项目文件不可用。');
        intent = {
          sides: [
            {
              name: input.path,
              label: '当前文件',
              root: project.localPath,
              path: resolve(project.localPath, input.path),
              edit: { root: project.localPath, path: resolve(project.localPath, input.path) },
              git: { root: project.localPath, path: input.path },
            },
          ],
        };
      } else if (input.kind === 'project-git') {
        const project = projects.getById(input.projectId);
        if (!project || typeof input.repositoryId !== 'string' || !input.repositoryId.startsWith('conversation:')) throw new Error('会话工作树预览身份无效。');
        if (input.stage !== undefined && !['combined', 'staged', 'unstaged'].includes(input.stage)) throw new Error('文件预览暂存范围无效。');
        if (input.comparisonMode !== undefined && !['current', 'working-tree'].includes(input.comparisonMode)) throw new Error('文件预览比较范围无效。');
        const repository = await resolveConversationGitRepository(project, input.repositoryId.slice('conversation:'.length), conversations, conversationSubmissions);
        intent = { sides: await getGitFilePreviewSources(repository.localPath, input) };
      } else if (input.kind === 'task-git') {
        if (!['working', 'committed'].includes(input.scope)) throw new Error('交付预览范围无效。');
        const resolved = resolveTaskWorkspaceRequest(input.taskId, input.workspaceId);
        if ('error' in resolved) return reply.code(resolved.status).send(resolved.error);
        const workspace = resolved.workspace;
        const root = input.scope === 'committed' ? workspace.repositoryPath || resolved.project.localPath : workspace.worktreePath;
        if (!root) throw new Error('任务工作区已不可用。');
        const comparison = input.scope === 'committed' ? await getTaskBranchDiffRange(root, workspace.sourceBranch, workspace.branchName, workspace.sourceHeadSha) : null;
        intent = {
          sides: (await getGitFilePreviewSources(root, { path: input.path, ...(comparison ? { revisions: [comparison.mergeBaseSha, comparison.taskHeadSha] } : {}) })).map((side) => ({
            ...side,
            // 已提交成果仍编辑任务工作树，不能跳到比较用的主仓库。
            edit: workspace.worktreePath && side.edit ? { root: workspace.worktreePath, path: resolve(workspace.worktreePath, relative(root, side.edit.path)) } : undefined,
          })),
        };
      } else if (input.kind === 'resource') {
        const record = conversationResources.getById(input.resourceId);
        if (!record || record.projectId !== input.projectId || record.conversationId !== input.conversationId) throw new Error('会话资源不属于当前会话。');
        const grant = toConversationResourceOpenIntent(record, conversationAttachmentRoot);
        if (grant.kind === 'website') throw new Error('网站不是文件预览资源。');
        /** 已登记位置随通用预览返回，不依赖标题中的行号文字。 */
        const resource = toConversationResource(record);
        const review = resource?.kind === 'file' ? { location: resource.location } : undefined;
        // 预览格式依据真实文件名，正文链接标题可能完全省略扩展名。
        /** 当前文件位置完全来自会话授权，渲染层不能另指定路径。 */
        const root = grant.authority.allowedRoot;
        /** 工作树文件与资源展示名称分别保存。 */
        const path = String(grant.target.absolutePath || '');
        // 外部链接沿用会话中已登记的目标，预览不授予目录、Git 或写入权限。
        if (grant.authority.systemOpenOnly === true && resource?.kind === 'file') {
          if (!isAbsolute(path) || input.comparison !== undefined) throw new Error('此文件没有工作区读取权限。');
          return { sides: [{ name: basename(path), label: '会话文件', path, exactFile: true, review }] } satisfies FilePreviewIntent;
        }
        if (typeof root !== 'string') throw new Error('此文件没有工作区读取权限。');
        if (input.comparison !== undefined && input.comparison !== 'head') throw new Error('会话文件比较范围无效。');
        if (input.comparison === 'head') {
          /** 子仓库比较必须使用文件所属仓库，仍先核对原资源授权边界。 */
          if (!isPathInsideRoot(realpathSync(path), realpathSync(root))) throw new Error('会话文件已离开授权目录。');
          const repository = await getGitRepositoryContext(dirname(path));
          if (!repository.isRepository) throw new Error('此文件不属于 Git 仓库。');
          intent = {
            sides: (await getGitFilePreviewSources(repository.topLevel, { path: relative(repository.topLevel, path).split(sep).join('/') })).map((side) => ({
              ...side,
              // 编辑只保留原资源允许的目录，不扩大到仓库的其他上级目录。
              edit: { root, path },
            })),
          };
        } else {
          /** 历史会话 JSONL 属于只读托管产物，预览不授予编辑或 Git 写回能力。 */
          let readOnlyPortableHistory = false;
          try {
            readOnlyPortableHistory = isPathInsideRoot(realpathSync(root), realpathSync(dataLayout.portableHistory));
          } catch {
            readOnlyPortableHistory = isPathInsideRoot(resolve(root), resolve(dataLayout.portableHistory));
          }
          intent = {
            sides: [
              {
                name: basename(path),
                label: readOnlyPortableHistory ? '历史会话' : '会话文件',
                root,
                path,
                review,
                ...(readOnlyPortableHistory ? {} : { edit: { root, path }, git: { root, path: relative(root, path).split(sep).join('/') } }),
              },
            ],
          };
        }
      } else if (input.kind === 'turn') {
        const { conversation, changeSet, file } = resolveTurnChangeFileRecord(input);
        /** 编辑只定位会话当前执行目录，不使用轮次证据目录。 */
        const executionRoot = resolveNativeConversationExecutionRoot(conversation);
        /** 撤销后的当前文件沿用旧路径。 */
        const currentPath = changeSet.state === 'undone' ? file.oldPath : file.newPath;
        intent = {
          sides: (['pre', 'post'] as const).map((phase) => {
            const path = phase === 'pre' ? file.preBlobRef : file.postBlobRef;
            const exists = phase === 'pre' ? file.preExists : file.postExists;
            const hash = phase === 'pre' ? file.preHash : file.postHash;
            return {
              name: (phase === 'pre' ? file.oldPath : file.newPath) || file.newPath || file.oldPath || '文件',
              label: phase === 'pre' ? '变更前 · 轮次快照' : '变更后 · 轮次快照',
              edit: executionRoot && currentPath ? { root: executionRoot, path: resolve(executionRoot, currentPath) } : undefined,
              missing: !exists,
              // 预览协议只传纯 SHA-256；存储哈希保留算法前缀。
              ...(exists && path && hash
                ? { path, root: join(dataLayout.turnChangeSets, input.changeSetId, 'blobs'), sha256: hash.replace(/^sha256:/u, '') }
                : { reason: exists ? '此轮次没有保存可用的历史文件内容。' : '此版本中不存在该文件。' }),
            };
          }),
        };
      } else throw new Error('不支持的文件预览来源。');
      return intent;
    } catch (error) {
      return reply.code(409).send({ message: error instanceof Error ? error.message : '文件预览授权失败。' });
    }
  });

  server.get('/api/tasks/:taskId/integrations', async (request: FastifyRequest<{ Params: { taskId: string } }>, reply) => {
    const task = tasks.getById(request.params.taskId);
    if (!task) return reply.code(404).send({ error: 'ZEUS_TASK_NOT_FOUND', message: 'Task not found' });
    try {
      /** 只读验收沿用复制库投影；正常打开交付页时读取真实冲突路径，不改写历史记录。 */
      const items = readOnlyValidation ? taskIntegrations.listByTask(task.id) : await Promise.all(taskIntegrations.listByTask(task.id).map(readTaskIntegrationSnapshot));
      return { taskId: task.id, items, integrations: items };
    } catch (error) {
      return sendTaskGitApiError(reply, error);
    }
  });

  server.get('/api/tasks/:taskId/integrations/:integrationId/conflict', async (request: FastifyRequest<{ Params: { taskId: string; integrationId: string }; Querystring: { path?: string } }>, reply) => {
    const resolved = resolveTaskIntegrationRequest(request.params.taskId, request.params.integrationId);
    if ('error' in resolved) return reply.code(resolved.status).send(resolved.error);
    if (!resolved.integration.integrationPath) return reply.code(409).send({ error: 'ZEUS_TASK_INTEGRATION_PATH_UNAVAILABLE', message: 'Integration worktree is unavailable.' });
    /** 查询参数传递真实文件名，首尾空白不属于可清理的输入噪声。 */
    const path = request.query.path;
    if (!path) return reply.code(400).send({ error: 'ZEUS_GIT_PATH_REQUIRED', message: 'path is required' });
    try {
      return await readTaskIntegrationConflict(resolved.integration.integrationPath, path);
    } catch (error) {
      return sendTaskGitApiError(reply, error);
    }
  });

  /** 后台发现只在普通可写宿主中被项目命令或恢复入口触发。 */
  const repositoryDiscovery = new ProjectRepositoryDiscoveryService({ db, projects, repositories: projectRepositories, settings, publishRealtimeEvent, redactSensitiveText });
  const workManagementProjectOperations = new WorkManagementProjectOperations({
    temporaryWorkspaceDirectory: join(dataLayout.root, 'workspaces', 'temporary'),
    repositoryDiscovery,
    projects,
    sharedPaths: projectSharedPaths,
    saveProjectConfig: (projectId, config) => settings.setJson(projectConfigSettingsPrefix + projectId, config),
    appendAuditLog,
    afterCommit: (callback) => db.afterCommit(callback),
    publishRealtimeEvent,
  });
  registerWorkManagementProjectCommandRoutes({
    server,
    application: workManagementCommands,
    create: (input, projectId, context) => workManagementProjectOperations.create(input, projectId, context),
    update: (projectId, input, context) => workManagementProjectOperations.update(projectId, input, context),
    refreshRepositories: (projectId, context) => workManagementProjectOperations.refreshRepositories(projectId, context),
    updateWorkspace: (projectId, input, context) => workManagementProjectOperations.updateWorkspace(projectId, input, context),
    remove: (projectId, context) => workManagementProjectOperations.remove(projectId, context),
    archiveConfirmation: (projectId) => workManagementProjectOperations.archiveConfirmation(projectId),
    archive: (projectId) => workManagementProjectOperations.archive(projectId),
    restore: (projectId) => workManagementProjectOperations.restore(projectId),
    mapDomainError: mapWorkManagementTaskDomainError,
  });

  const workManagementCoreOperations = new WorkManagementCoreOperations({
    projects,
    tasks,
    taskBoards,
    taskTemplates,
    conversations,
    resolveDefaultManagementStatus: (projectId) => resolveTaskManagementStatusConfigForProject(projectId).roles.defaultStatusId,
    recordTaskEvent,
    appendAuditLog,
    afterCommit: (callback) => db.afterCommit(callback),
    publishRealtimeEvent: (type, payload) => {
      publishRealtimeEvent(type, payload);
    },
  });
  registerWorkManagementCoreCommandRoutes({
    server,
    application: workManagementCommands,
    updateTaskBoard: (projectId, input, context) => workManagementCoreOperations.updateTaskBoard(projectId, input, context),
    retryTask: (taskId, context) => workManagementCoreOperations.retryTask(taskId, context),
    createUserTask: (input, taskId, context) => workManagementCoreOperations.createUserTask(input, taskId, context),
    createTaskTemplate: (input, templateId, context) => workManagementCoreOperations.createTaskTemplate(input, templateId, context),
    createTaskFromTemplate: (templateId, input, taskId, context) => workManagementCoreOperations.createTaskFromTemplate(templateId, input, taskId, context),
  });

  const workManagementTaskEffects = new WorkManagementTaskEffectService({
    application: workManagementCommands,
    prepareTelegramNotification: async ({ taskId, status }) => {
      const task = tasks.getById(taskId);
      if (!task) throw nativeApiError('ZEUS_TASK_NOT_FOUND', 'Task not found');
      const taskStatus = status as TaskStatus;
      const notificationTitle = telegramTaskNotificationTitle(taskStatus);
      if (!notificationTitle) throw nativeApiError('ZEUS_TELEGRAM_TASK_STATUS_UNSUPPORTED', 'The task status does not produce a Telegram notification.');
      if (!platformMutableState.telegramNotificationSettings.enabled || (platformMutableState.telegramNotificationSettings.silentMode && !isCriticalTelegramTaskStatus(taskStatus))) {
        throw nativeApiError('ZEUS_TELEGRAM_NOTIFICATION_DISABLED', 'Telegram task notifications are disabled by the current local settings.');
      }
      const chatIds = [...platformMutableState.telegramNotificationSettings.chatIds];
      const token = await readTelegramToken();
      if (!token || chatIds.length === 0) throw nativeApiError('ZEUS_TELEGRAM_NOTIFICATION_UNAVAILABLE', 'Telegram task notification has no configured bot token or recipient.');
      const project = projects.getById(task.projectId);
      const text = [`Zeus ${notificationTitle}`, `任务：${task.title} (${task.id})`, `状态：${taskStatus}`, project ? `项目：${project.name}` : `项目：${task.projectId}`].join('\n');
      const sender = createTelegramBotMessageClient({ token });
      return {
        recipientCount: chatIds.length,
        send: async () => {
          // write marker 已在调用前耐久提交；任一收件人结果不明时整批保持 unknown，禁止盲目补发。
          for (const chatId of chatIds) await sender.sendMessage(chatId, text);
        },
      };
    },
    recordTaskEvent,
    redactSensitiveText,
  });

  type WorkManagementTaskCleanup = Awaited<ReturnType<typeof inspectTaskTerminalCleanup>>;
  type WorkManagementRuntimePreflight = Awaited<ReturnType<typeof prepareWorkManagementRuntimeStart>>;
  type WorkManagementRuntimeEffect = Awaited<ReturnType<typeof invokeWorkManagementRuntimeStart>> | { kind: 'stop'; stoppedSessionCount: number };
  type WorkManagementRuntimeResult = ReturnType<typeof finalizeWorkManagementRuntimeStart> | ZeusTaskRecord;
  const workManagementRuntimePreflights = new Map<string, WorkManagementRuntimePreflight>();
  const workManagementTaskOperations = new WorkManagementTaskOperations<WorkManagementTaskCleanup, ZeusConversationRecord, WorkManagementRuntimeEffect, WorkManagementRuntimeResult>({
    projects,
    tasks,
    taskBoards,
    resolveManagementStatusConfig: resolveTaskManagementStatusConfigForProject,
    isConfiguredManagementStatus: isConfiguredTaskManagementStatus,
    isManagementStatusTerminal: taskManagementStatusIsTerminal,
    taskBoardGroupValues,
    inspectTerminalCleanup: inspectTaskTerminalCleanup,
    cleanupRequiresConfirmation: (cleanup) => ({
      required: cleanup.requiresConfirmation,
      dirtyWorkspaces: cleanup.dirtyWorkspaces,
      dirtyWorkspaceCount: cleanup.dirtyWorkspaceCount,
      integrationWorktreeCount: cleanup.integrationWorktreeCount,
      activeConversationCount: cleanup.activeConversationCount,
      activeRuntimeSessionCount: cleanup.activeRuntimeSessionCount,
    }),
    closeTerminalResources: closeTaskResourcesForTerminalStatus,
    listTaskConversationHistory: (taskId, projectId) => conversationChoiceQueries.listTaskHistory(taskId, projectId),
    listAutoArchivedConversationIds: (taskId) => {
      /** 后来的手动归档覆盖旧来源；版本比对防止把再次归档的会话自动恢复。 */
      const archivedVersions = new Map<string, string>();
      for (const event of taskEvents.listByTask(taskId)) {
        if (event.eventType !== 'task.terminal_resources.cleaned' && event.eventType !== 'task.conversation_resources.cleaned') continue;
        /** 事件正文按现有容错解析读取；旧记录没有归档身份时不推测来源。 */
        const payload = parseJsonObject(event.payloadJson);
        if (event.eventType === 'task.conversation_resources.cleaned') {
          if (typeof payload.conversationId === 'string') archivedVersions.delete(payload.conversationId);
          continue;
        }
        if (!Array.isArray(payload.archivedConversationRefs)) continue;
        for (const reference of payload.archivedConversationRefs) {
          if (isNativeApiRecord(reference) && typeof reference.id === 'string' && typeof reference.updatedAt === 'string') archivedVersions.set(reference.id, reference.updatedAt);
        }
      }
      return (
        conversations
          .listRecordsByTask(taskId, { archived: true })
          /** 已结束的冲突会话只保留归档历史，不能参与任务重开的自动恢复。 */
          .filter((conversation) => archivedVersions.get(conversation.id) === conversation.updatedAt && !conversations.getDeliveryConflictOrigin(conversation.id)?.executionClosed)
          .map((conversation) => conversation.id)
      );
    },
    restoreTaskConversation: async (conversation, beforeRestoreWrite) => {
      if (!conversation.archived) return conversation;
      if (conversation.transportKind === 'codex_native') {
        taskConversationReopenInProgressIds.add(conversation.id);
        try {
          await restoreNativeConversation(conversation, beforeRestoreWrite, beforeRestoreWrite);
        } finally {
          taskConversationReopenInProgressIds.delete(conversation.id);
        }
      } else {
        beforeRestoreWrite();
        conversations.restore(conversation.id);
      }
      return conversations.getRecordById(conversation.id) ?? null;
    },
    validateRuntimeAction: (action, task, project) => {
      if (action !== 'run' && action !== 'continue') return;
      if (platformMutableState.runtimeSettings.defaultAdapterId === 'codex') {
        if (!codexNativeEnabled) throw nativeApiError('ZEUS_CODEX_NATIVE_DISABLED', 'Codex native conversation writes are disabled by ZEUS_CODEX_NATIVE_ENABLED.');
        if (action === 'continue') {
          throw nativeApiError('ZEUS_CONVERSATION_CHOICE_REQUIRED', 'Codex continue requires an explicitly selected native conversation. Use POST /api/tasks/:taskId/conversations with mode resume.');
        }
        if (conversationChoiceQueries.listTaskHistory(task.id, project.id).length > 0) {
          throw nativeApiError('ZEUS_CONVERSATION_CHOICE_REQUIRED', 'This task already has conversation history. Choose an exact conversation to resume, reference legacy history, or explicitly create a new conversation.');
        }
        return;
      }
      if (!isNonCodexAiCliAdapterId(platformMutableState.runtimeSettings.defaultAdapterId)) {
        throw nativeApiError('ZEUS_AI_RUNTIME_ADAPTER_NOT_FOUND', `AI CLI adapter not found: ${String(platformMutableState.runtimeSettings.defaultAdapterId)}`);
      }
    },
    invokeRuntimeAction: async (action, task, project, operationIdentity) => {
      const preflight = workManagementRuntimePreflights.get(operationIdentity);
      workManagementRuntimePreflights.delete(operationIdentity);
      if (!preflight) throw nativeApiError('ZEUS_WORK_MANAGEMENT_RUNTIME_PREFLIGHT_MISSING', 'Task Runtime preflight was not bound to this stable operation identity.');
      return invokeWorkManagementRuntimeStart(action, task, project, operationIdentity, preflight);
    },
    stopRuntimeSessions: async (taskId) => ({ kind: 'stop' as const, stoppedSessionCount: stopRunningTaskRuntimeSessions(taskId) }),
    finalizeStartedRuntimeAction: (action, task, effect, context) => {
      if (effect.kind === 'stop') throw new Error(`Task Runtime ${action} received a stop effect.`);
      return finalizeWorkManagementRuntimeStart(action, task, effect, context.commandId);
    },
    recordTaskEvent,
    appendAuditLog,
    afterCommit: (callback) => db.afterCommit(callback),
    publishRealtimeEvent,
    taskStatusEventTitle,
    shouldEnqueueTelegram: (status) =>
      Boolean(telegramTaskNotificationTitle(status)) &&
      platformMutableState.telegramNotificationSettings.enabled &&
      (!platformMutableState.telegramNotificationSettings.silentMode || isCriticalTelegramTaskStatus(status)) &&
      platformMutableState.telegramNotificationSettings.chatIds.length > 0,
  });

  registerWorkManagementTaskCommandRoutes({
    server,
    application: workManagementCommands,
    prepareStatus: (taskId, input) => workManagementTaskOperations.prepareStatus(taskId, input),
    mutateStatus: (plan, context) => workManagementTaskOperations.mutateStatus(plan, context),
    bindStatusPostCommit: (_result, effect) => {
      if (effect) db.afterCommit(() => workManagementTaskEffects.schedule(effect));
    },
    prepareManagementStatus: (taskId, input) => workManagementTaskOperations.prepareManagementStatus(taskId, input),
    invokeManagementStatus: (plan, beforeExternalWrite) => workManagementTaskOperations.invokeManagementStatus(plan, beforeExternalWrite),
    mutateManagementStatus: (plan, effect, context) => workManagementTaskOperations.mutateManagementStatus(plan, effect, context),
    prepareTaskBoardMove: (projectId, input) => workManagementTaskOperations.prepareTaskBoardMove(projectId, input),
    invokeTaskBoardMove: (plan, beforeExternalWrite) => workManagementTaskOperations.invokeTaskBoardMove(plan, beforeExternalWrite),
    mutateTaskBoardMove: (plan, effect, context) => workManagementTaskOperations.mutateTaskBoardMove(plan, effect, context),
    prepareRuntimeAction: (action, taskId) => workManagementTaskOperations.prepareRuntimeAction(action, taskId),
    beforeRuntimeActionWrite: async (action, plan, operationIdentity) => {
      if (action !== 'run' && action !== 'continue') return;
      if (!workManagementRuntimePreflights.has(operationIdentity) && workManagementRuntimePreflights.size >= 256) {
        throw nativeApiError('ZEUS_WORK_MANAGEMENT_RUNTIME_PREFLIGHT_CAPACITY', 'Task Runtime preflight capacity is exhausted; retry after active starts settle.');
      }
      workManagementRuntimePreflights.set(
        operationIdentity,
        await prepareWorkManagementRuntimeStart(
          action,
          plan.project,
          tasks.getById(plan.taskId) ??
            (() => {
              throw nativeApiError('ZEUS_TASK_NOT_FOUND', 'Task not found');
            })(),
        ),
      );
    },
    invokeRuntimeAction: (action, plan, operationIdentity) => workManagementTaskOperations.invokeRuntimeAction(action, plan, operationIdentity),
    mutateRuntimeAction: (action, plan, effect, context) => workManagementTaskOperations.mutateRuntimeAction(action, plan, effect, context),
    mutateRuntimeActionFailure: (_action, _plan, _outcome, _error, context) => {
      workManagementRuntimePreflights.delete(context.operationIdentity);
    },
    runtimeSuccessStatusCode: (action, result) => (action === 'run' || action === 'continue' ? (isNativeApiRecord(result) && Reflect.get(result, 'queued') === true ? 202 : 201) : 200),
    archiveTask: (taskId, context) => workManagementTaskOperations.archiveTask(taskId, context),
    restoreTask: (taskId, context) => workManagementTaskOperations.restoreTask(taskId, context),
    updateTask: (taskId, input, context) => workManagementTaskOperations.updateTask(taskId, input, context),
    updateTaskTags: (taskId, input, context) => workManagementTaskOperations.updateTaskTags(taskId, input, context),
    updateTaskRelationships: (taskId, input, context) => workManagementTaskOperations.updateTaskRelationships(taskId, input, context),
    deleteTask: (taskId, input, context) => workManagementTaskOperations.deleteTask(taskId, input, context),
    mapDomainError: mapWorkManagementTaskDomainError,
  });

  const digitalEmployeeTemplates = new DigitalEmployeeTemplateRepository(db);
  const digitalEmployees = new DigitalEmployeeRepository(db);
  const digitalEmployeeAutomations = new DigitalEmployeeAutomationRepository(db);
  const digitalEmployeeExecutions = new DigitalEmployeeExecutionRepository(db);
  const digitalEmployeeProjectEvents = new DigitalEmployeeProjectEventRepository(db);
  const digitalEmployeeCommandDefinitions = new CommandDefinitionRepository(db);
  const taskWorkItems = new TaskWorkItemRepository(db, () => now().toISOString());
  const taskWorkRuns = new TaskWorkRunRepository(db, () => now().toISOString());
  const taskWorkDeliverables = new TaskWorkDeliverableRepository(db, () => now().toISOString());
  const taskWorkDecisions = new TaskWorkDecisionRepository(db, () => now().toISOString());
  const imRepository = new ImRepository(db);
  const imTelegramService = new ImTelegramService({
    language: () => platformMutableState.appShellSettings.appLanguage,
    repository: imRepository,
    secretStore,
    telegramCommands,
    projects,
    digitalEmployees,
    conversationAttachmentRoot,
    taskAttachmentRoot,
    now,
    redactSensitiveText,
    save: () => db.save(),
    readLegacyToken: readTelegramToken,
    clearLegacyToken: () => secretStore.deleteSecret('telegram.botToken'),
    operations: {
      listConversations: (projectId) => conversations.listRecordsByProject(projectId),
      createProjectConversation: async ({ project, content, attachments, preset, operationIdentity }) => {
        const value: Record<string, unknown> = {
          mode: 'create',
          content,
          attachments,
          agentKind: preset.agentKind,
          permissionMode: preset.permissionMode,
          collaborationMode: preset.workMode,
          clientUserMessageId: stableIdentity('im_client_message', operationIdentity),
          ...(preset.model ? { model: preset.model } : {}),
          ...(preset.reasoningEffort ? { effort: preset.reasoningEffort } : {}),
          ...(preset.skillId ? { skillId: preset.skillId } : {}),
          ...(preset.pluginReferences.length > 0 ? { pluginReferences: preset.pluginReferences } : {}),
        };
        const request = imInternalCommandRequest({
          commandType: conversationStartCommandTypes.projectConversationCreate,
          scopeKind: 'project',
          scopeId: project.id,
          operationIdentity,
          input: value,
          inputSha256: conversationStartInputSha256(value),
        });
        const parsed = conversationStartCommands.parse<Record<string, unknown>>({
          value: request,
          commandType: conversationStartCommandTypes.projectConversationCreate,
          scopeKind: 'project',
          scopeId: project.id,
        });
        const executed = await conversationStartCommands.executeExternal<Record<string, unknown>, { statusCode: number; body: unknown }>({
          parsed,
          destinationId: 'project-conversation-create',
          resourceId: project.id,
          externalOperationId: `conversation.project.create:${project.id}:${parsed.operationIdentity}`,
          invoke: (markExternalWriteStarted) => executeProjectConversationIdempotent(project, value, parsed.operationIdentity, markExternalWriteStarted),
          isExplicitRejection: isExplicitConversationStartRejection,
        });
        const body = executed.result.body as { conversation?: { id?: unknown } };
        const conversationId = typeof body.conversation?.id === 'string' ? body.conversation.id : '';
        if (!conversationId) throw nativeApiError('ZEUS_IM_CONVERSATION_ACCEPTANCE_INVALID', 'IM project conversation acceptance omitted its durable conversation identity.');
        return { conversationId };
      },
      sendConversationMessage: async ({ projectId, conversationId, content, attachments, delivery, operationIdentity }) => {
        const value: Record<string, unknown> = {
          idempotencyKey: operationIdentity,
          content,
          attachments,
          delivery,
          clientUserMessageId: stableIdentity('im_client_message', operationIdentity),
        };
        const request = imInternalCommandRequest({
          commandType: conversationDispatchCommandTypes.messageSubmit,
          scopeKind: 'product_conversation',
          scopeId: conversationId,
          operationIdentity,
          input: value,
          inputSha256: conversationDispatchInputSha256(value),
        });
        const parsed = conversationDispatchCommands.parse<Record<string, unknown>>({
          value: request,
          commandType: conversationDispatchCommandTypes.messageSubmit,
          scopeKind: 'product_conversation',
          scopeId: conversationId,
        });
        await conversationDispatchCommands.executeExternal({
          parsed,
          destinationId: 'conversation-message-dispatch',
          resourceId: conversationId,
          externalOperationId: `conversation-message:${conversationId}:${operationIdentity}`,
          invoke: (markExternalWriteStarted) =>
            executeConversationDispatchMessage({
              params: { projectId, conversationId },
              body: value,
              operationIdentity,
              providerWriteLifecycle: { markPrepared: async () => undefined, markRpcStarted: markExternalWriteStarted },
            }),
          isExplicitRejection: isExplicitConversationStartRejection,
        });
      },
      interruptConversation: async ({ projectId, conversationId, operationIdentity }) => {
        const conversation = conversations.getRecordById(conversationId);
        if (!conversation || conversation.projectId !== projectId) return false;
        const turn = conversationTurns.getLatestActiveByConversation(conversationId);
        if (!turn?.providerTurnId) return false;
        const value: Record<string, never> = {};
        const request = imInternalCommandRequest({
          commandType: conversationDispatchCommandTypes.turnInterrupt,
          scopeKind: 'turn',
          scopeId: turn.providerTurnId,
          operationIdentity,
          input: value,
          inputSha256: conversationDispatchInputSha256(value),
        });
        const parsed = conversationDispatchCommands.parse<Record<string, never>>({ value: request, commandType: conversationDispatchCommandTypes.turnInterrupt, scopeKind: 'turn', scopeId: turn.providerTurnId });
        await conversationDispatchCommands.executeExternal({
          parsed,
          destinationId: 'conversation-provider-turn-interrupt',
          resourceId: turn.providerTurnId,
          externalOperationId: `provider-turn-interrupt:${turn.providerTurnId}`,
          invoke: async () => {
            const operation = isManagedAgentKind(conversation.agentKind)
              ? await managedCoordinatorFor(conversation.agentKind).interruptTurn({ conversation, providerTurnId: turn.providerTurnId! })
              : await codexNativeCoordinator.interruptTurn({ conversationId, providerTurnId: turn.providerTurnId! });
            return { operation, acknowledged: true };
          },
          isExplicitRejection: isExplicitConversationStartRejection,
        });
        return true;
      },
      resumeConversation: async ({ projectId, conversationId, operationIdentity }) => {
        const conversation = conversations.getRecordById(conversationId);
        if (!conversation || conversation.projectId !== projectId || isManagedAgentKind(conversation.agentKind)) return false;
        const value: Record<string, never> = {};
        const request = imInternalCommandRequest({
          commandType: conversationDispatchCommandTypes.queueResume,
          scopeKind: 'product_conversation',
          scopeId: conversationId,
          operationIdentity,
          input: value,
          inputSha256: conversationDispatchInputSha256(value),
        });
        const parsed = conversationDispatchCommands.parse<Record<string, never>>({ value: request, commandType: conversationDispatchCommandTypes.queueResume, scopeKind: 'product_conversation', scopeId: conversationId });
        await conversationDispatchCommands.executeExternal({
          parsed,
          destinationId: 'conversation-provider-queue-resume',
          resourceId: conversationId,
          externalOperationId: `provider-queue-resume:${conversationId}`,
          invoke: () => codexNativeCoordinator.resumeInterruptedQueue({ conversationId }),
          isExplicitRejection: isExplicitConversationStartRejection,
        });
        return true;
      },
      latestConversationOutputSequence: ({ projectId, conversationId }) => {
        const conversation = conversations.getRecordById(conversationId);
        if (!conversation || conversation.projectId !== projectId || conversation.archived) return 0;
        return conversationSnapshotV2.latestAssistantOutputSequence(conversationId);
      },
      readConversationOutput: async ({ projectId, conversationId, afterSequence }) => {
        const conversation = conversations.getRecordById(conversationId);
        if (!conversation || conversation.projectId !== projectId || conversation.archived) return [];
        // 每批最多读取 128 个待发送结果，完成送达后再继续下一批。
        const projected = conversationSnapshotV2.listModelHistoryPage({ conversationId, afterSequence, assistantOutputOnly: true, entryLimit: 128, byteLimit: 1024 * 1024 }).items;
        if (projected.length === 0) return [];

        /** 按轮次索引资源，并保留每轮的原始读取顺序。 */
        const resourcesByTurn = new Map<string, ReturnType<ConversationResourceRepository['listByConversation']>>();
        for (const resource of conversationResources.listByConversation(conversationId)) {
          const resources = resourcesByTurn.get(resource.turnId);
          if (resources) resources.push(resource);
          else resourcesByTurn.set(resource.turnId, [resource]);
        }
        const output = [];
        for (const item of projected) {
          if (item.sequence <= afterSequence || item.role !== 'assistant' || item.reasoningSummary || item.toolPairId) continue;
          let text = item.content.preview;
          if (item.content.truncated) {
            if (!item.content.contentHandle || item.content.refreshRequired) throw nativeApiError('ZEUS_IM_CONTENT_INCOMPLETE', 'Snapshot V2 正文句柄不可用于完整 Telegram 回传。');
            let offset = 0;
            let complete = '';
            for (let pageIndex = 0; pageIndex < 16_384; pageIndex += 1) {
              const page = conversationSnapshotV2.readContentPage({ conversationId, handle: item.content.contentHandle, offset, byteLimit: 64 * 1024 });
              if (page.kind !== 'model_content' || page.offset !== offset || page.totalBytes !== item.content.byteLength) throw nativeApiError('ZEUS_IM_CONTENT_INTEGRITY_FAILED', 'Snapshot V2 完整正文分页身份或总量不一致。');
              complete += page.text;
              if (page.nextOffset === null) {
                text = complete;
                break;
              }
              if (page.nextOffset <= offset) throw nativeApiError('ZEUS_IM_CONTENT_INTEGRITY_FAILED', 'Snapshot V2 完整正文分页偏移未前进。');
              offset = page.nextOffset;
              if (pageIndex === 16_383) throw nativeApiError('ZEUS_IM_CONTENT_INTEGRITY_FAILED', 'Snapshot V2 完整正文分页超过安全上限。');
            }
          }
          const resources = [];
          let resourceFailures = 0;
          const turnResources = resourcesByTurn.get(item.turnId);
          if (turnResources?.length) {
            /** 转发同时接受规范正文身份与原生条目的存储身份。 */
            const entryId = item.transcript.placement.entryId;
            const itemIds = new Set([entryId, item.providerItemId]);
            const envelope = conversationTranscripts.envelopeForEntry(conversationId, entryId);
            for (const source of envelope?.sources ?? []) {
              if (source.domain !== 'provider_item' || source.facet !== 'body') continue;
              const provider = conversationProviderItems.getByProvider(source.scope, source.sourceId);
              if (provider?.conversationId === conversationId && provider.turnId === item.turnId) itemIds.add(provider.id);
            }
            for (const record of turnResources) {
              if (!itemIds.has(record.itemId) || record.kind === 'website') continue;
              const resource = toConversationResource(record);
              if (!resource || resource.kind === 'website') {
                resourceFailures += 1;
                continue;
              }
              try {
                /** 单个附件归档失败计入该条资源，不中断其他已完成输出。 */
                const intent = toConversationResourceOpenIntent(record);
                const absolutePath = typeof intent.target.absolutePath === 'string' ? resolve(intent.target.absolutePath) : '';
                const allowedRoot = typeof intent.authority.allowedRoot === 'string' ? resolve(intent.authority.allowedRoot) : '';
                if (!absolutePath || !allowedRoot || absolutePath === allowedRoot || !isPathInsideRoot(absolutePath, allowedRoot)) {
                  resourceFailures += 1;
                  continue;
                }
                const realRoot = realpathSync(allowedRoot);
                const realFile = realpathSync(absolutePath);
                const stats = statSync(realFile);
                if (!isPathInsideRoot(realFile, realRoot) || !stats.isFile() || stats.size > 50 * 1024 * 1024) {
                  resourceFailures += 1;
                  continue;
                }
                const display = intent.display;
                const mime = typeof display.mimeType === 'string' ? display.mimeType : resource.kind === 'attachment' && resource.mimeType ? resource.mimeType : 'application/octet-stream';
                resources.push({ id: record.id, displayName: typeof display.displayName === 'string' ? display.displayName : basename(realFile), mime, localPath: realFile });
              } catch {
                resourceFailures += 1;
              }
            }
          }
          output.push({ id: item.id, sequence: item.sequence, text, resources, resourceFailures });
        }
        return output;
      },
      listPendingRequests: ({ projectId, conversationId }) => {
        const conversation = conversations.getRecordById(conversationId);
        return conversation?.projectId === projectId ? conversationRequests.listPendingByConversation(conversationId) : [];
      },
      getPendingRequest: ({ projectId, conversationId, requestId }) => {
        const conversation = conversations.getRecordById(conversationId);
        const request = conversationRequests.getById(requestId);
        return conversation?.projectId === projectId && request?.conversationId === conversationId && request.status === 'pending' ? request : undefined;
      },
      respondToRequest: async ({ projectId, conversationId, requestId, response, operationIdentity }) => {
        const request = imInternalCommandRequest({
          commandType: conversationDispatchCommandTypes.serverRequestRespond,
          scopeKind: 'approval',
          scopeId: requestId,
          operationIdentity,
          input: response,
          inputSha256: conversationDispatchInputSha256(response),
        });
        const parsed = conversationDispatchCommands.parse<Record<string, unknown>>({ value: request, commandType: conversationDispatchCommandTypes.serverRequestRespond, scopeKind: 'approval', scopeId: requestId });
        await conversationDispatchCommands.executeExternal({
          parsed,
          destinationId: 'conversation-provider-server-request',
          resourceId: requestId,
          externalOperationId: `provider-server-request:${requestId}`,
          invoke: () => executeConversationDispatchRequestResponse({ params: { projectId, conversationId, requestId }, response, operationIdentity }),
          isExplicitRejection: isExplicitConversationStartRejection,
        });
      },
      getPendingPlan: ({ projectId, conversationId }) => {
        const conversation = conversations.getRecordById(conversationId);
        return conversation?.projectId === projectId ? conversationPlanActions.getLatestPending(conversationId) : undefined;
      },
      getPlan: ({ projectId, conversationId, requestId }) => {
        const conversation = conversations.getRecordById(conversationId);
        const plan = conversationPlanActions.getById(requestId);
        return conversation?.projectId === projectId && plan?.conversationId === conversationId ? plan : undefined;
      },
      respondToPlan: async ({ projectId, conversationId, requestId, action, feedback, operationIdentity }) => {
        const conversation = conversations.getRecordById(conversationId);
        const pending = conversationPlanActions.getById(requestId);
        if (!conversation || conversation.projectId !== projectId || !pending || pending.conversationId !== conversationId || pending.status !== 'pending')
          throw nativeApiError('ZEUS_IM_PLAN_REQUEST_NOT_FOUND', 'IM plan request is not pending in the bound project.');
        const input = { action, ...(feedback !== undefined ? { feedback } : {}) };
        const request = imInternalCommandRequest({
          commandType: conversationDispatchCommandTypes.planImplementationRespond,
          scopeKind: 'approval',
          scopeId: requestId,
          operationIdentity,
          input,
          inputSha256: conversationDispatchInputSha256(input),
        });
        const parsed = conversationDispatchCommands.parse<typeof input>({ value: request, commandType: conversationDispatchCommandTypes.planImplementationRespond, scopeKind: 'approval', scopeId: requestId });
        await conversationDispatchCommands.executeExternal({
          parsed,
          destinationId: 'conversation-plan-implementation',
          resourceId: requestId,
          externalOperationId: `plan-implementation-response:${requestId}`,
          invoke: () =>
            conversationCoordinatorFor(conversation.agentKind).respondToPlanImplementationRequest({
              conversationId,
              requestId,
              action,
              operationIdentity,
              ...(feedback !== undefined ? { feedback } : {}),
            }),
          isExplicitRejection: isExplicitConversationStartRejection,
        });
        const accepted = conversationPlanActions.getById(requestId);
        if (!accepted || accepted.conversationId !== conversationId || conversations.getRecordById(conversationId)?.projectId !== projectId)
          throw nativeApiError('ZEUS_NATIVE_ACCEPTANCE_NOT_DURABLE', 'Plan implementation response was not persisted.');
      },
      listTasks: (projectId) => tasks.listByProject(projectId),
      listTaskManagementStatuses: (projectId) => {
        const config = resolveTaskManagementStatusConfigForProject(projectId);
        return config.statuses.map((status: { id: string; label: string | null }) => ({
          id: status.id,
          label: status.label,
          terminal: status.id === config.roles.completedStatusId || status.id === config.roles.cancelledStatusId,
        }));
      },
      taskRuntimeConversationChoiceRequired: (task) => platformMutableState.runtimeSettings.defaultAdapterId === 'codex' && conversationChoiceQueries.listTaskHistory(task.id, task.projectId).length > 0,
      getTask: (taskId) => tasks.getById(taskId),
      readTaskNotifications: ({ projectId, taskId, afterSequence }) => {
        const task = tasks.getById(taskId);
        if (!task || task.projectId !== projectId) return [];
        return taskEvents.listByTask(taskId).flatMap((event) => {
          const cursor = taskEvents.getProjectionCursor(event.id);
          return cursor && cursor.sequence > afterSequence ? [{ sequence: cursor.sequence, eventType: event.eventType, title: event.title, createdAt: event.createdAt }] : [];
        });
      },
      readTaskAttachments: (task) => {
        let source: Record<string, unknown> = {};
        try {
          const parsed = task.sourceContextJson ? (JSON.parse(task.sourceContextJson) as unknown) : null;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) source = parsed as Record<string, unknown>;
        } catch {
          source = {};
        }
        const rawAttachments = Array.isArray(source.attachments) ? source.attachments : [];
        if (rawAttachments.length === 0) return [];
        if (!taskAttachmentRoot) throw nativeApiError('ZEUS_IM_TASK_ATTACHMENT_ROOT_UNAVAILABLE', '任务附件授权根不可用，已阻止 Telegram 推送。');
        return rawAttachments.map((raw) => {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw nativeApiError('ZEUS_IM_TASK_ATTACHMENT_INVALID', '任务附件记录无效，已阻止 Telegram 推送。');
          const attachment = raw as Record<string, unknown>;
          const path = typeof attachment.path === 'string' ? resolve(attachment.path) : '';
          const root = resolve(taskAttachmentRoot);
          if (!path || path === root || !isPathInsideRoot(path, root)) throw nativeApiError('ZEUS_IM_TASK_ATTACHMENT_FORBIDDEN', '任务附件不在授权根内，已阻止 Telegram 推送。');
          try {
            const realRoot = realpathSync(root);
            const realFile = realpathSync(path);
            const stats = statSync(realFile);
            if (!isPathInsideRoot(realFile, realRoot) || !stats.isFile() || stats.size > 20 * 1024 * 1024) throw nativeApiError('ZEUS_IM_TASK_ATTACHMENT_FORBIDDEN', '任务附件未通过文件身份或大小校验，已阻止 Telegram 推送。');
            const mime = typeof attachment.mimeType === 'string' ? attachment.mimeType : 'application/octet-stream';
            const name = typeof attachment.name === 'string' && attachment.name.trim() ? attachment.name.trim() : basename(realFile);
            return { name, mime, size: stats.size, localPath: realFile };
          } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && String((error as { code?: unknown }).code).startsWith('ZEUS_IM_')) throw error;
            throw nativeApiError('ZEUS_IM_TASK_ATTACHMENT_UNAVAILABLE', '任务附件文件不可用，已阻止 Telegram 推送。');
          }
        });
      },
      createTask: async ({ projectId, title, attachments, operationIdentity }) => {
        const taskId = `task_${createHash('sha256').update(operationIdentity).digest('hex').slice(0, 32)}`;
        const value = {
          projectId,
          title,
          taskType: 'requirement' as const,
          description: '',
          sourceContext: {
            source: 'telegram_im',
            ...(attachments.length
              ? {
                  attachments: attachments.map((attachment) => ({
                    path: attachment.localPath,
                    name: attachment.name,
                    kind: attachment.mime.startsWith('image/') ? ('image' as const) : ('file' as const),
                    field: 'description' as const,
                    mimeType: attachment.mime,
                    size: attachment.size,
                  })),
                }
              : {}),
          },
        };
        const request = imInternalCommandRequest({
          commandType: workManagementCommandTypes.taskCreate,
          scopeKind: 'task',
          scopeId: taskId,
          operationIdentity: taskId,
          input: value,
          inputSha256: workManagementInputSha256(value),
        });
        const parsed = workManagementCommands.parse<typeof value>({ value: request, commandType: workManagementCommandTypes.taskCreate, scopeKind: 'task', expectedScopeId: ({ operationIdentity: identity }) => identity });
        const executed = workManagementCommands.executeCore({
          parsed,
          destinationId: 'work-management-task-application',
          resourceId: taskId,
          mutateBusinessState: () => workManagementCoreOperations.createUserTask(value, taskId, { commandId: parsed.command.commandId, operationIdentity: parsed.operationIdentity, actor: parsed.command.actor }),
        });
        return executed.result;
      },
      updateTask: async ({ task, field, value, attachments, operationIdentity }) => {
        let existingAttachments: TaskAttachmentReference[] = [];
        try {
          const source = task.sourceContextJson ? (JSON.parse(task.sourceContextJson) as unknown) : null;
          if (source && typeof source === 'object' && !Array.isArray(source) && Array.isArray((source as Record<string, unknown>).attachments))
            existingAttachments = (source as Record<string, unknown>).attachments as TaskAttachmentReference[];
        } catch {
          existingAttachments = [];
        }
        const additions: TaskAttachmentReference[] = attachments.map((attachment) => ({
          path: attachment.localPath,
          name: attachment.name,
          kind: attachment.mime.startsWith('image/') ? ('image' as const) : ('file' as const),
          field: 'description',
          mimeType: attachment.mime,
          size: attachment.size,
        }));
        const input = { expectedUpdatedAt: task.updatedAt, [field]: value, ...(additions.length ? { attachments: [...existingAttachments, ...additions] } : {}) };
        const request = imInternalCommandRequest({
          commandType: workManagementCommandTypes.taskUpdate,
          scopeKind: 'task',
          scopeId: task.id,
          operationIdentity,
          input,
          inputSha256: workManagementInputSha256(input),
        });
        const parsed = workManagementCommands.parse<typeof input>({ value: request, commandType: workManagementCommandTypes.taskUpdate, scopeKind: 'task', expectedScopeId: () => task.id });
        return workManagementCommands.executeCore({
          parsed,
          destinationId: 'work-management-task-application',
          resourceId: task.id,
          mutateBusinessState: () => workManagementTaskOperations.updateTask(task.id, input, { commandId: parsed.command.commandId, operationIdentity: parsed.operationIdentity, actor: parsed.command.actor }),
        }).result;
      },
      updateTaskStatus: async ({ task, managementStatus, operationIdentity }) => {
        const input = { status: managementStatus, expectedUpdatedAt: task.updatedAt };
        const request = imInternalCommandRequest({
          commandType: workManagementCommandTypes.taskManagementStatusUpdate,
          scopeKind: 'task',
          scopeId: task.id,
          operationIdentity,
          input,
          inputSha256: workManagementInputSha256(input),
        });
        const parsed = workManagementCommands.parse<typeof input>({ value: request, commandType: workManagementCommandTypes.taskManagementStatusUpdate, scopeKind: 'task', expectedScopeId: () => task.id });
        const prepared = await workManagementTaskOperations.prepareManagementStatus(task.id, input);
        const context = { commandId: parsed.command.commandId, operationIdentity: parsed.operationIdentity, actor: parsed.command.actor };
        if (!prepared.requiresExternal) {
          return workManagementCommands.executeCore({
            parsed,
            destinationId: 'work-management-task-management-status-application',
            resourceId: prepared.resourceId,
            mutateBusinessState: () => workManagementTaskOperations.mutateManagementStatus(prepared.state, null, context),
          }).result;
        }
        return (
          await workManagementCommands.executeExternal({
            parsed,
            destinationId: 'work-management-task-management-status-external',
            resourceId: prepared.resourceId,
            externalOperationId: `task-management-status:${parsed.operationIdentity}`,
            manualExternalWriteStart: true,
            invoke: (beforeExternalWrite) => workManagementTaskOperations.invokeManagementStatus(prepared.state, beforeExternalWrite),
            mutateAcceptedBusinessState: (effect) => workManagementTaskOperations.mutateManagementStatus(prepared.state, effect, context),
          })
        ).result;
      },
      controlTask: async ({ task, action, operationIdentity }) => {
        const commandType = { run: workManagementCommandTypes.taskRun, pause: workManagementCommandTypes.taskPause, continue: workManagementCommandTypes.taskContinue, cancel: workManagementCommandTypes.taskCancel }[action];
        const value: Record<string, never> = {};
        const request = imInternalCommandRequest({ commandType, scopeKind: 'task', scopeId: task.id, operationIdentity, input: value, inputSha256: workManagementInputSha256(value) });
        const parsed = workManagementCommands.parse<Record<string, never>>({ value: request, commandType, scopeKind: 'task', expectedScopeId: () => task.id });
        const prepared = await workManagementTaskOperations.prepareRuntimeAction(action, task.id);
        if (action === 'run' || action === 'continue') {
          workManagementRuntimePreflights.set(operationIdentity, await prepareWorkManagementRuntimeStart(action, prepared.state.project, tasks.getById(prepared.state.taskId)!));
        }
        const context = { commandId: parsed.command.commandId, operationIdentity: parsed.operationIdentity, actor: parsed.command.actor };
        const executed = await workManagementCommands.executeExternal({
          parsed,
          destinationId: `work-management-task-runtime-${action}`,
          resourceId: prepared.resourceId,
          externalOperationId: `task-runtime-${action}:${operationIdentity}`,
          invoke: () => workManagementTaskOperations.invokeRuntimeAction(action, prepared.state, operationIdentity),
          mutateAcceptedBusinessState: (effect) => workManagementTaskOperations.mutateRuntimeAction(action, prepared.state, effect, context),
          mutateFailureBusinessState: () => workManagementRuntimePreflights.delete(operationIdentity),
        });
        return tasks.getById(task.id) ?? (executed.result as ZeusTaskRecord);
      },
      pushTask: async ({ task, content, preset, operationIdentity }) => {
        const project = projects.getById(task.projectId);
        if (!project) throw nativeApiError('ZEUS_PROJECT_NOT_FOUND', 'Project not found');
        const value: Record<string, unknown> = {
          mode: 'create',
          content,
          agentKind: preset.agentKind,
          permissionMode: preset.permissionMode,
          collaborationMode: preset.workMode,
          clientUserMessageId: stableIdentity('im_client_message', operationIdentity),
          ...(preset.model ? { model: preset.model } : {}),
          ...(preset.reasoningEffort ? { effort: preset.reasoningEffort } : {}),
          ...(preset.skillId ? { skillId: preset.skillId } : {}),
          ...(preset.pluginReferences.length > 0 ? { pluginReferences: preset.pluginReferences } : {}),
        };
        const request = imInternalCommandRequest({ commandType: conversationStartCommandTypes.taskConversationCreate, scopeKind: 'task', scopeId: task.id, operationIdentity, input: value, inputSha256: conversationStartInputSha256(value) });
        const parsed = conversationStartCommands.parse<Record<string, unknown>>({ value: request, commandType: conversationStartCommandTypes.taskConversationCreate, scopeKind: 'task', scopeId: task.id });
        const executed = await conversationStartCommands.executeExternal<Record<string, unknown>, { statusCode: number; body: unknown }>({
          parsed,
          destinationId: 'task-conversation-create',
          resourceId: task.id,
          externalOperationId: `conversation.task.create:${task.id}:${operationIdentity}`,
          invoke: (markExternalWriteStarted) => executeTaskConversationIdempotent(project, task, value, operationIdentity, markExternalWriteStarted),
          isExplicitRejection: isExplicitConversationStartRejection,
        });
        const body = executed.result.body as { conversation?: { id?: unknown } };
        const conversationId = typeof body.conversation?.id === 'string' ? body.conversation.id : '';
        if (!conversationId) throw nativeApiError('ZEUS_IM_CONVERSATION_ACCEPTANCE_INVALID', 'IM task conversation acceptance omitted its durable conversation identity.');
        return { conversationId };
      },
    },
  });

  // 复用已有提交后广播，变化只唤醒对应连接，不建立第二套消息队列。
  setImRealtimeObserver((event: import('./index.js').ZeusRealtimeEvent) => imTelegramService.notifyChange(event));
  server.addHook('onClose', async () => {
    setImRealtimeObserver(undefined);
  });
  registerImConnectionRoutes({ server, application: telegramCommands, service: imTelegramService, redactSensitiveText });
  if (!readOnlyValidation)
    void imTelegramService
      .restore()
      .catch((error) =>
        appendAuditLog({ actorType: 'system', action: 'im.telegram.restore_failed', resourceType: 'telegram', payload: { error: redactSensitiveText(error instanceof Error ? error.message : String(error)).text.slice(0, 2_048) } }),
      );
  const automationTasks = new AutomationTaskRepository(db);
  const automationRuns = new AutomationRunRepository(db);
  /** 自动化通知复用原执行仓库和事件连接，避免独立业务事实源。 */
  const automationNotifications = createAutomationNotificationService({
    db,
    runs: automationRuns,
    tasks: automationTasks,
    conversations,
    projects,
    workRuns: taskWorkRuns,
    legacyExecutions: digitalEmployeeExecutions,
    readOnly: readOnlyValidation,
    redact: (message) => redactSensitiveText(message).text,
    publish: publishRealtimeEvent,
  });
  /** 后台交付只复用当前宿主已授权的项目、工作区和命令应用层。 */
  const gitDelivery = new GitDeliveryExecution({
    server,
    db,
    apiToken: options.apiToken,
    readOnly: readOnlyValidation,
    projects,
    projectRepositories,
    tasks,
    taskWorkspaces,
    readTaskWorkspaceReview,
    taskIntegrations,
    taskIntegrationAttempts,
    conversations,
    conversationSubmissions,
    commands: workspaceGitCommands,
    conversationTurns,
    resolveConflictExecutionRoot: resolveNativeConversationExecutionRoot,
    /** 冲突停止产生的队列变化也需要原会话的耐久快照。 */
    publish: (type, payload) => {
      if (type === 'conversation.queue.changed') publishNativeConversationEvent(type, payload);
      else publishRealtimeEvent(type, payload);
    },
    waitForCommandExit: (id) => aiRuntimeManager.waitForSessionCompletion(id, 10_000),
    statusOptions: (projectId) => resolveTaskManagementStatusConfigForProject(projectId).statuses,
    commandSecurity: (projectId) => readProjectConfig(projectId).security,
    finalizeTaskConflict: async (integrationId, conversationId) => {
      /** 使用当前会话的原尝试，不另建冲突任务或改变固定目标。 */
      const attempt = taskIntegrationAttempts.getByConversationId(conversationId);
      if (attempt && attempt.integrationId !== integrationId) throw new Error('冲突会话不属于本次合入。');
      /** 合入授权固定到原候选，分支推进时不自动重建或扩大范围。 */
      const integration = taskIntegrations.getById(integrationId);
      const workspace = integration ? taskWorkspaces.getById(integration.workspaceId) : undefined;
      if (!integration || !workspace) throw new Error('原冲突合入现场不存在。');
      const path = workspace.repositoryPath || projects.getById(workspace.projectId)?.localPath;
      if (!path) throw new Error('原仓库不可用。');
      const [taskHead, targetHead] = await Promise.all([getGitBranchHead(path, workspace.branchName), getGitBranchHead(path, integration.targetBranch)]);
      if (taskHead !== integration.taskHeadSha || targetHead !== integration.targetHeadSha) return { integration, message: '原任务分支或目标分支已推进，请重新审阅；不会自动扩大合入范围。' };
      await finalizeTaskIntegrationAfterAi(attempt?.id ?? integrationId, conversationId);
      return { integration: taskIntegrations.getById(integrationId), message: attempt ? (taskIntegrationAttempts.getById(attempt.id)?.lastError ?? undefined) : undefined };
    },
    conversationState: (id) => {
      /** 真实等待优先于最近完成的历史轮次。 */
      const conversation = conversations.getRecordById(id);
      if (!conversation) return 'failed';
      const state = inferNativeConversationSnapshotState(conversation);
      if (state.type === 'waiting') return 'waiting';
      if (state.type === 'paused' && state.reason !== 'conflict_preparing') return 'failed';
      if (state.type === 'active' || state.type === 'dispatching' || (state.type === 'paused' && state.reason === 'conflict_preparing')) return 'running';
      if (conversationSubmissions.listByConversation(id).some((item: { status: string }) => ['queued', 'dispatching', 'active'].includes(item.status))) return 'running';
      const turn = conversationTurns.listByConversation(id).at(-1);
      return turn?.status === 'completed' ? 'completed' : 'failed';
    },
  });
  gitDelivery.register();
  /** 卡片共享只读摘要，完整交付详情继续使用原查询入口。 */
  const gitSummaries = new GitEnvironmentSummaryService({
    server,
    projects,
    tasks,
    environments: taskEnvironments,
    workspaces: taskWorkspaces,
    conversations,
    submissions: conversationSubmissions,
    recovery: conversationWorktreeRecovery,
    ignoredPaths: taskWorkspaceIgnoredPaths,
    nestedPaths: taskWorkspaceNestedPaths,
    authorized: isAuthorizedRealtimeRequest,
  });
  gitSummaries.register();
  /** 接收提交后的领域事件，进度消息不再冒充 Git 文件变化。 */
  const unsubscribeGitEvents = subscribeRealtimeEvents((event: import('./index.js').ZeusRealtimeEvent) => {
    if (event.type.startsWith('command.run.')) gitDelivery.wakeWaiting();
    if (
      ['conversation.thread.changed', 'conversation.turn.completed', 'conversation.request.created', 'conversation.request.changed', 'conversation.request.resolved', 'conversation.queue.changed'].includes(event.type) &&
      typeof event.payload.conversationId === 'string'
    )
      gitDelivery.wakeWaiting(event.payload.conversationId);
    if (['project.git.changed', 'task.git_delivery.changed', 'task.updated', 'task.management_status.changed', 'project.updated', 'project.deleted', 'project.repositories.changed'].includes(event.type)) {
      const projectId = typeof event.payload.projectId === 'string' ? event.payload.projectId : typeof event.payload.taskId === 'string' ? tasks.getById(event.payload.taskId)?.projectId : undefined;
      if (projectId) gitSummaries.invalidateProject(projectId, typeof event.payload.repositoryId === 'string' ? event.payload.repositoryId : typeof event.payload.workspaceId === 'string' ? event.payload.workspaceId : undefined);
    }
  });
  registerNotificationRoutes({ server, db, automations: automationNotifications, tasks: taskReminders, deliveries: gitDelivery.repository, questions: conversationSnapshotV2, readOnly: readOnlyValidation });
  /** 自动化存储统一接收 ISO 时间，避免 Date 被 SQLite 静默绑定为 NULL。 */
  const automationNow = (): string => now().toISOString();
  /** 无项目自动化复用产品已有临时会话工作区，不创建普通项目。 */
  const ensureAutomationTemporaryWorkspace = (runIdentity: string) =>
    workManagementProjectOperations.create({ temporary: true, name: '临时会话', localPath: '' }, temporaryWorkspaceId, {
      commandId: `automation-temporary-workspace:${runIdentity}`,
      operationIdentity: `automation:${runIdentity}`,
      actor: { kind: 'system', id: 'automation-scheduler' },
    });

  registerAutomationRoutes({
    server,
    tasks: automationTasks,
    runs: automationRuns,
    db,
    notifications: automationNotifications,
    ensureTemporaryWorkspace: ensureAutomationTemporaryWorkspace,
    kick: () => automationScheduler?.kick(),
    now: automationNow,
  });

  registerDigitalEmployeeRoutes({
    server,
    application: workManagementCommands,
    projects,
    tasks,
    taskEvents,
    templates: digitalEmployeeTemplates,
    employees: digitalEmployees,
    automations: digitalEmployeeAutomations,
    isAutomationMigrated: (automationId) => Boolean(automationTasks.getById(automationId)),
    executions: digitalEmployeeExecutions,
    projectEvents: digitalEmployeeProjectEvents,
    stages: taskStages,
    conversations,
    taskStageApplication,
    appendAuditLog,
    publishRealtimeEvent,
    isTaskTerminal: taskManagementStatusIsTerminal,
    save: () => db.save(),
    kick: () => digitalEmployeeOrchestrator?.kick(),
  });

  /** 手动、员工与自动化指派共用耐久命令；项目未配置流程时才返回单员工入口。 */
  const acceptProjectWorkflowAssignment = async (input: {
    projectId: string;
    taskId: string;
    employeeId: string;
    executionId?: string | null;
    source: string;
    sourceRef?: string;
    inputDeliverableIds?: string[];
    reason?: string;
    context?: Record<string, unknown>;
    /** 已有任务的本次指令仅适用于能接纳新执行输入的入口。 */
    automationInstruction?: string;
    /** 自动化预检完成后，仅在实际写入新接纳时复核控制状态。 */
    assertCanAccept?: () => void;
  }): Promise<{ workflowRunId: string } | null> => {
    if (!digitalTeamWorkflowCoordinator) throw nativeApiError('ZEUS_DIGITAL_TEAM_NOT_READY', '项目流程服务尚未就绪。');
    /** 本次入口权限必须进入运行快照，不能被任务长期授权或员工默认扩大。 */
    const permissionMode = input.context?.permissionMode;
    if (permissionMode !== undefined && !['read-only', 'auto', 'full-access'].includes(String(permissionMode))) throw nativeApiError('ZEUS_DIGITAL_TEAM_PERMISSION_INVALID', '本次流程权限无效。');
    /** 过期任务事实与正式成果选择一起冻结。 */
    const assignment = {
      taskId: input.taskId,
      employeeId: input.employeeId,
      permissionMode: permissionMode as 'read-only' | 'auto' | 'full-access' | undefined,
      expectedTaskUpdatedAt: typeof input.context?.expectedTaskUpdatedAt === 'string' ? input.context.expectedTaskUpdatedAt : undefined,
      inputDeliverableIds: input.inputDeliverableIds,
      reason: input.reason,
    };
    /** 准备只读核验真实代码基线，不重放未知运行。 */
    const prepared = await digitalTeamWorkflowCoordinator.prepareEmployeeAssignment(input.projectId, assignment);
    if (!prepared) return null;
    /** 来自既有执行或会话提交的身份，重复请求关联同一接纳。 */
    const operationIdentity = `project-workflow:${input.executionId ?? input.sourceRef ?? `${input.taskId}:${input.employeeId}`}`;
    /** 内部命令沿用统一摘要和幂等账本，人工来源保留真实 actor。 */
    const request = imInternalCommandRequest({
      commandType: workManagementCommandTypes.digitalTeamRunCreate,
      scopeKind: 'project',
      scopeId: input.projectId,
      operationIdentity,
      input: assignment,
      inputSha256: workManagementInputSha256(assignment),
    });
    request.command.actor = input.context?.actor ? (input.context.actor as CommandActor) : { kind: 'system', id: 'project-workflow-admission' };
    /** 已接纳的同身份返回原回执，改派由协调器登记交接。 */
    const parsed = workManagementCommands.parse<typeof assignment>({ value: request, commandType: workManagementCommandTypes.digitalTeamRunCreate, scopeKind: 'project', expectedScopeId: () => input.projectId });
    /** 业务写入和运行冻结在同一事务完成。 */
    const receipt = workManagementCommands.executeCore({
      parsed,
      destinationId: 'project-workflow-admission',
      resourceId: input.taskId,
      mutateBusinessState: () => {
        input.assertCanAccept?.();
        /** 在途流程已冻结自己的执行输入，不能用它的回执确认一条新指令。 */
        if (input.automationInstruction) throw new Error('ZEUS_AUTOMATION_WORKFLOW_IN_PROGRESS: 目标任务已有在途团队流程，无法接纳本次自动化指令。');
        return digitalTeamWorkflowCoordinator!.acceptEmployeeAssignment(input.projectId, assignment, { commandId: parsed.command.commandId, operationIdentity: parsed.operationIdentity, actor: parsed.command.actor }, prepared);
      },
    });
    await db.save();
    /** 使用协调器实际运行身份，而不是第一个员工会话身份。 */
    const projection = receipt.result as { run: { id: string } };
    return { workflowRunId: projection.run.id };
  };

  /** 正式成果存于 ArtifactStore，项目 docs 与无项目受管目录均可从账本重建。 */
  const workArtifacts = new WorkArtifactDelivery({
    publications: new WorkArtifactRepository(db),
    artifacts: artifactStore,
    deliverables: taskWorkDeliverables,
    runs: taskWorkRuns,
    tasks,
    projects,
    conversations,
    workspaces: taskWorkspaces,
    managedRoot: join(dataLayout.artifactsDirectory, 'task-docs'),
  });

  /** Skill 删除即失效；启动时移除旧设计留下的可执行物化副本。 */
  rmSync(join(dataLayout.artifactsDirectory, 'task-work-skill-snapshots'), { recursive: true, force: true });
  taskWorkManagement = registerTaskWorkManagement({
    server,
    apiToken: options.apiToken,
    application: workManagementCommands,
    projects,
    tasks,
    employees: digitalEmployees,
    legacyExecutions: digitalEmployeeExecutions,
    items: taskWorkItems,
    conversationGoals,
    memoryProposals: new EmployeeMemoryProposalRepository(db, () => now().toISOString()),
    planning: new TaskWorkPlanningRepository(db, () => now().toISOString()),
    reviews: new TaskWorkReviewRepository(db, () => now().toISOString()),
    deployments: new TaskWorkDeploymentRepository(db, () => now().toISOString()),
    memory: longTermMemories,
    turnChanges: turnChangeSets,
    providerItems: conversationProviderItems,
    runs: taskWorkRuns,
    deliverables: taskWorkDeliverables,
    decisions: taskWorkDecisions,
    conversations,
    conversationTurns,
    conversationExecution,
    conversationRequests,
    conversationSubmissions,
    commandDefinitions: digitalEmployeeCommandDefinitions,
    commandRuns,
    artifacts: artifactStore,
    workArtifacts,
    acceptProjectWorkflowAssignment,
    skills: zeusSkillService,
    plugins: zeusPluginService,
    conversationCapabilities: conversationCapabilityQueries,
    normalizeTaskPushSupplementalAttachments,
    executeTaskConversationIdempotent: (project, task, body, idempotencyKey) => executeTaskConversationIdempotent(project, task, body, idempotencyKey),
    isTaskTerminal: taskManagementStatusIsTerminal,
    resolveTaskManagementStatusConfig: resolveTaskManagementStatusConfigForProject,
    taskEvents,
    publishRealtimeEvent,
    transaction: (operation) => db.transaction(operation),
    save: () => db.save(),
    now,
    readOnlyValidation: Boolean(readOnlyValidation),
  });

  /** 只有迁移归档中的准确旧来源可解释项目状态，新修订与新事件统一使用全局状态。 */
  const resolveArchivedTaskStatus = (projectId: string, statusId: string, source: { revisionId: string } | { eventSequence: number } | { runId: string }): string => {
    /** 来源身份与事件边界独立归档，不改历史运行或修订快照。 */
    const archive = settings.getJson<ArchivedProjectTaskStatuses>('archive.project-task-status-settings');
    return resolveArchivedTaskManagementStatus(archive, projectId, statusId, source);
  };

  /** 数字团队复用现有任务、会话、证据与 Git 能力，只新增冻结图和节点尝试账本。 */
  digitalTeamWorkflowCoordinator = new DigitalTeamWorkflowCoordinator({
    employees: digitalEmployees,
    transaction: (operation) => db.transaction(operation),
    resolveWorkflowArtifact: async (run, id, sha256) => {
      const deliverable = taskWorkDeliverables.getById(id);
      const verified = new DigitalTeamNodeAttemptRepository(db).listByRun(run.id).some((attempt) => attempt.deliverableId === id && attempt.status === 'succeeded');
      if (!deliverable || deliverable.projectId !== run.projectId || deliverable.taskId !== run.taskId || deliverable.artifactSha256 !== sha256 || (deliverable.status !== 'accepted' && !verified))
        throw nativeApiError('ZEUS_WORKFLOW_ARTIFACT_SCOPE', '固定成果不属于本任务已验收或当前流程已核验的准确交付。');
      const stored = await artifactStore.resolveAuthorized({ sha256, owner: { kind: 'task_work_deliverable', id }, verifyHash: true });
      return JSON.parse(JSON.stringify({ id, ...stored.ref })) as import('@zeus/shared').WorkflowValue;
    },
    listWorkflowTools: async (conversationId) => (await zeusConversationPluginRuntime.getCatalog(conversationId)).tools,
    invokeWorkflowTool: (run, reference, input, approved, signal) =>
      invokeWorkflowPluginTool({ conversationProjectId: conversations.getRecordById(reference.conversationId)?.projectId, runtime: zeusConversationPluginRuntime }, run, reference, input, approved, signal),
    defects: new DefectWorkflowRepository(db),
    isCompletedTaskStatus: (projectId, statusId) => resolveTaskManagementStatusConfigForProject(projectId).roles.completedStatusId === statusId,
    validateTaskStatus: (projectId, statusId) => resolveTaskManagementStatusConfigForProject(projectId).statuses.some((status: import('@zeus/shared').TaskManagementStatusDefinition) => status.id === statusId),
    resolveLegacyTaskStatus: (projectId, statusId, runId) => resolveArchivedTaskStatus(projectId, statusId, { runId }),
    advanceTaskStatus: (taskId, statusId, source) => {
      /** 流程产生的状态事件保留发生前后身份并阻止自触发。 */
      const before = tasks.getById(taskId);
      if (!before || before.managementStatus === statusId) return;
      if (statusId === resolveTaskManagementStatusConfigForProject(before.projectId).roles.completedStatusId) tasks.assertCanComplete(taskId);
      /** 状态与来源事件在当前 Core 事务内统一更新。 */
      const updated = tasks.updateManagementStatus(taskId, statusId, before.updatedAt);
      taskEvents.create({
        taskId,
        eventType: 'task.management_status.changed',
        title: '项目流程推进任务状态',
        payload: { before: before.managementStatus, after: updated.managementStatus, source: 'digital_team_workflow', suppressAutomation: true, digitalTeamRunId: source.runId, nodeId: source.nodeId, phase: source.phase },
      });
      publishRealtimeEvent('task.management_status.changed', { taskId, projectId: before.projectId, before: before.managementStatus, after: updated.managementStatus, source: 'digital_team_workflow' });
    },
    finishAcceptedDefect: (taskId, runId) => {
      /** 父流程确已接纳复验后，缺陷任务才允许完成。 */
      const defectTask = tasks.getById(taskId);
      if (!defectTask) return;
      tasks.assertCanComplete(taskId);
      tasks.updateManagementStatus(taskId, resolveTaskManagementStatusConfigForProject(defectTask.projectId).roles.completedStatusId);
      taskEvents.create({ taskId, eventType: 'task.defect.accepted', title: '缺陷复验通过', payload: { source: 'digital_team_workflow', suppressAutomation: true, digitalTeamRunId: runId } });
    },
    isTaskTerminal: taskManagementStatusIsTerminal,
    templates: new DigitalTeamWorkflowTemplateRepository(db, () => now().toISOString()),
    runs: new DigitalTeamWorkflowRunRepository(db, () => now().toISOString()),
    attempts: new DigitalTeamNodeAttemptRepository(db, () => now().toISOString()),
    projects,
    tasks,
    projectRepositories,
    environments: taskEnvironments,
    workspaces: taskWorkspaces,
    submissions: conversationSubmissions,
    conversations,
    turns: conversationTurns,
    providerItems: conversationProviderItems,
    turnChanges: turnChangeSets,
    artifacts: artifactStore,
    taskWork: taskWorkManagement,
    taskCreation: {
      /** 团队任务仍复用任务创建的既有审计与来源处理。 */
      create: (input, taskId, context) => workManagementCoreOperations.createUserTask(input, taskId, context),
      /** 本次明确代码授权与运行创建共用 Core 事务，权限审计和实时投影沿用任务更新入口。 */
      grantCodeAuthority: (taskId, expectedUpdatedAt, context) => workManagementTaskOperations.updateTask(taskId, { expectedUpdatedAt, allowCodeChanges: true, allowTests: true, allowGitCommit: true }, context),
    },
    save: () => db.save(),
    publish: publishRealtimeEvent,
    now,
    readOnlyValidation: Boolean(readOnlyValidation),
  });
  taskWorkManagement.bindDigitalTeamTools(digitalTeamWorkflowCoordinator.workTools, async () => {
    await digitalTeamWorkflowCoordinator?.processRuns();
  });
  registerDigitalTeamWorkflowRoutes({ server, application: workManagementCommands, coordinator: digitalTeamWorkflowCoordinator, save: () => db.save() });

  if (!readOnlyValidation) {
    /** 目标冻结和接纳共用原规则的选择策略，兼容未显式保存策略的修订。 */
    automationScheduler = createAutomationScheduler({
      synchronizeNotifications: () => automationNotifications.synchronize(),
      migrateLegacy: () => migrateEmployeeAutomationsToUnified(db),
      resolveLegacyTaskStatus: resolveArchivedTaskStatus,
      tasks: automationTasks,
      runs: automationRuns,
      conversations,
      submissions: conversationSubmissions,
      getProject: (projectId) => projects.getById(projectId),
      ensureTemporaryWorkspace: ensureAutomationTemporaryWorkspace,
      save: () => db.save(),
      now: automationNow,
      publish: publishRealtimeEvent,
      dispatch: createAutomationConversationDispatch({ conversations, modelConnections, executeConversationDispatchMessage, executeProjectConversationIdempotent, publish: publishNativeConversationEvent }),
      prepareAction: async ({ run, snapshot, project }) => {
        if (!digitalEmployeeOrchestrator) throw nativeApiError('ZEUS_AUTOMATION_WORK_UNAVAILABLE', '员工工作服务尚未就绪。');
        /** 员工绑定与任务在业务接纳前解析并交由调度器冻结。 */
        const employee = digitalEmployees.ensureProjectEmployee(project.id, snapshot.action.projectEmployeeIds?.[project.id] ?? snapshot.action.employeeId!);
        if (!employee.enabled) throw nativeApiError('ZEUS_DIGITAL_EMPLOYEE_DISABLED', '自动化选择的员工未启用。');
        /** 必须依据冻结修订选择目标。 */
        const selection = resolveAutomationTaskSelection(snapshot.action, run.sourceEvent?.projectId === project.id);
        if (automationEventTaskMissing(snapshot.action, run.sourceEvent, project.id)) throw nativeApiError('ZEUS_AUTOMATION_EVENT_TASK_REQUIRED', '该规则只能由携带任务的事件触发。');
        /** 任务池为空明确跳过，不创建替代任务。 */
        const pooledTask = selection === 'pool' ? digitalEmployeeOrchestrator.selectEligibleAutomationTask(project.id, employee.id, undefined, snapshot.action.taskFilter) : null;
        if (selection === 'pool' && !pooledTask) return null;
        /** 目标身份在接纳前冻结，重启不能另选一条任务。 */
        const taskId =
          selection === 'pool'
            ? pooledTask!.id
            : selection === 'specified'
              ? snapshot.action.taskId
              : selection === 'event'
                ? run.sourceEvent?.projectId === project.id
                  ? run.sourceEvent.taskId
                  : null
                : stableIdentity('automation_work_task', `${run.id}:${project.id}`);
        if (!taskId) throw nativeApiError('ZEUS_AUTOMATION_TASK_REQUIRED', '所选策略没有可用目标任务。');
        /** 已有目标必须属于当前项目且仍可执行，新建身份也不能覆盖旧任务。 */
        const task = tasks.getById(taskId);
        if (selection !== 'create' && (!task || task.projectId !== project.id)) throw nativeApiError('ZEUS_AUTOMATION_TASK_SCOPE', '自动化目标任务不属于已选择项目。');
        if (task && taskManagementStatusIsTerminal(task)) throw nativeApiError('ZEUS_AUTOMATION_TASK_TERMINAL', '目标任务已经结束，过期事件不重新执行。');
        if (selection !== 'create' && !digitalEmployeeOrchestrator.selectEligibleAutomationTask(project.id, employee.id, taskId, snapshot.action.taskFilter)) return null;
        return { taskId, employeeId: employee.id };
      },
      dispatchAction: async ({ run, snapshot, project, target }) => {
        if (!digitalEmployeeOrchestrator) throw nativeApiError('ZEUS_AUTOMATION_WORK_UNAVAILABLE', '员工工作服务尚未就绪。');
        /** 只使用已经耐久冻结的任务与项目绑定，不再读取当前选择。 */
        const taskId = target.taskId!;
        /** 历史绑定的有效授权仍需实时核对，但不能换成另一员工。 */
        const employee = digitalEmployees.getById(target.employeeId!);
        if (!employee || employee.projectId !== project.id || !employee.enabled) throw nativeApiError('ZEUS_DIGITAL_EMPLOYEE_DISABLED', '已冻结的自动化员工不可用。');
        /** 新建任务的需求正文已经承载自动化指令，已有任务使用独立的执行输入。 */
        const selection = resolveAutomationTaskSelection(snapshot.action, run.sourceEvent?.projectId === project.id);
        /** 创建任务采用原运行与项目的稳定身份，中断恢复只读取原记录。 */
        let task = tasks.getById(taskId);
        if (!task) {
          /** 只有明确新建策略或既有新建语义才有创建权限。 */
          if (selection !== 'create') throw nativeApiError('ZEUS_AUTOMATION_TASK_REQUIRED', '已冻结的待领取任务已不可用，不能创建替代任务。');
          task = workManagementCoreOperations.createUserTask(
            {
              projectId: project.id,
              title: snapshot.action.title || snapshot.name,
              /** 自动化新建普通任务沿用任务域现行类型，不省略 Core 必填字段。 */
              taskType: 'requirement',
              description: snapshot.prompt,
              sourceContext: { type: 'automation', automationId: run.automationId, automationRunId: run.id, suppressAutomation: true },
              /** 新建任务沿用本条自动化的明确模式，不再叠加员工动作开关。 */
              allowCodeChanges: snapshot.action.kind === 'project_task' && snapshot.permissionMode === 'full-access',
              allowTests: snapshot.permissionMode !== 'read-only',
              /** 项目任务自动化的持续授权明确包含本地提交，调度器在派发前核对冻结修订的授权。 */
              allowGitCommit: snapshot.action.kind === 'project_task' && snapshot.permissionMode === 'full-access',
            },
            taskId,
            { commandId: `automation-work:${run.id}:${project.id}`, operationIdentity: `automation-work:${run.id}:${project.id}`, actor: { kind: 'system', id: 'automation-scheduler' } },
          );
          await db.save();
        }
        if (task.projectId !== project.id) throw nativeApiError('ZEUS_AUTOMATION_TASK_SCOPE', '已冻结的自动化目标不属于当前项目。');
        if (taskManagementStatusIsTerminal(task)) throw nativeApiError('ZEUS_AUTOMATION_TASK_TERMINAL', '目标任务已经结束，过期事件不重新执行。');
        /** 预检返回后在各接纳写入前复核人工控制、原修订授权和当前预算。 */
        const assertCanAccept = (): void => {
          if (automationRuns.getById(run.id)?.status !== 'dispatching' || automationTasks.getById(run.automationId)?.status !== 'active') throw new Error('ZEUS_AUTOMATION_DISPATCH_INTERRUPTED: 自动化已暂停、删除或不再允许派发新工作。');
          /** 原运行修订的授权必须仍然有效，不能借用后来修订的授权。 */
          const authorizationRevision = automationTasks.getRevision(run.automationRevisionId);
          if (snapshot.permissionMode === 'full-access' && (!authorizationRevision || !automationTasks.hasFullAccessGrant(run.automationId, authorizationRevision.revision)))
            throw nativeApiError('ZEUS_AUTOMATION_PERMISSION_GRANT_REQUIRED', '原运行的完全访问授权已失效，请重新保存授权后运行。');
          automationRuns.assertDailyTokenBudget(run.automationId, automationNow());
        };
        assertCanAccept();
        /** 项目任务复用项目流程；员工调研仍保留独立工作。 */
        const reference = await digitalEmployeeOrchestrator.queueAutomatedAssignment({
          projectId: project.id,
          taskId,
          employeeId: employee.id,
          sourceRef: target.sourceRef,
          ...(selection !== 'create' ? { automationInstruction: snapshot.prompt } : {}),
          bypassWorkflow: snapshot.action.kind === 'employee_work',
          permissionMode: snapshot.permissionMode,
          assertCanAccept,
        });
        return reference;
      },
      readExecution: (reference): AutomationExecutionState | undefined => {
        if (reference.kind === 'task_plan') {
          /** 原安排按准确代次等待整体完成，不采用重新安排后的成功状态。 */
          const plan = reference.taskId ? new TaskWorkPlanningRepository(db).get(reference.taskId) : null;
          if (!plan || plan.id !== reference.id || plan.generation !== reference.generation) return { status: 'outcome_unknown', errorCode: 'ZEUS_AUTOMATION_PLAN_REPLACED', errorMessage: '自动化关联的原工作安排已变化，请核对原分工交付。' };
          /** 串行占位覆盖本代全部分工，非必要分工也可能仍在执行。 */
          const items = plan.stages.flatMap((stage) => stage.items);
          /** 读取各分工当前运行，安排取消本身不能证明 Provider 已停止。 */
          const runs = items.map((item) => (item.currentRunId ? taskWorkRuns.getById(item.currentRunId) : undefined));
          if (runs.some((run) => run && ['prepared', 'dispatching', 'active', 'waiting_input'].includes(run.status))) return { status: 'running' };
          if (runs.some((run) => run?.status === 'outcome_unknown')) return { status: 'outcome_unknown', errorCode: 'ZEUS_AUTOMATION_PLAN_OUTCOME_UNKNOWN', errorMessage: '原工作安排存在结果未知的分工。' };
          /** 全部分工停止后仍保留必要分工的失败，不用取消状态掩盖失败原因。 */
          const required = items.filter((item) => item.arrangement?.required !== false);
          if (required.some((item) => item.status === 'failed')) return { status: 'failed', errorCode: 'ZEUS_AUTOMATION_PLAN_WORK_FAILED', errorMessage: '原工作安排的必要分工失败。' };
          return { status: plan.state === 'completed' ? 'completed' : plan.state === 'cancelled' ? 'cancelled' : 'running', paused: plan.state === 'paused' || plan.state === 'draft' };
        }
        if (reference.kind === 'workflow') {
          /** 等待完整流程终结，第一份员工会话结束不能宣布成功。 */
          const run = (digitalTeamWorkflowCoordinator?.getRunProjection(reference.id) as { run: import('@zeus/shared').DigitalTeamWorkflowRunRecord } | undefined)?.run;
          if (!run) return undefined;
          return {
            status: run.status === 'completed' ? 'completed' : run.status === 'failed' ? 'failed' : run.status === 'cancelled' ? 'cancelled' : run.status === 'outcome_unknown' ? 'outcome_unknown' : 'running',
            paused: run.controlState === 'paused',
            errorCode: typeof run.error?.code === 'string' ? run.error.code : null,
            errorMessage: typeof run.error?.message === 'string' ? run.error.message : null,
          };
        }
        if (reference.kind === 'task_work') {
          /** 已产出成果与验收成功分开读取，等待输入仍占用执行队列。 */
          const run = taskWorkRuns.getById(reference.id);
          if (!run) return undefined;
          return {
            status:
              run.status === 'succeeded'
                ? 'completed'
                : run.status === 'runtime_completed'
                  ? 'awaiting_review'
                  : run.status === 'failed'
                    ? 'failed'
                    : run.status === 'cancelled'
                      ? 'cancelled'
                      : run.status === 'outcome_unknown'
                        ? 'outcome_unknown'
                        : 'running',
            errorCode: run.errorCode,
            errorMessage: run.errorMessage,
          };
        }
        if (reference.kind === 'legacy_employee') {
          /** 迁移中的旧执行继续使用自己的回执，不重建会话。 */
          const execution = digitalEmployeeExecutions.getById(reference.id);
          if (!execution) return undefined;
          return {
            status: execution.status === 'delivered' ? 'completed' : execution.status === 'failed' ? 'failed' : execution.status === 'cancelled' ? 'cancelled' : 'running',
            errorCode: execution.errorCode,
            errorMessage: execution.errorMessage,
          };
        }
        return undefined;
      },
    });
    digitalEmployeeOrchestrator = createDigitalEmployeeOrchestrator({
      migrateAutomations: () => migrateEmployeeAutomationsToUnified(db),
      acceptProjectWorkflowAssignment,
      isAutomationMigrated: (automationId) => Boolean(automationTasks.getById(automationId)),
      readProjectWorkflowRun: (runId) => {
        /** 员工入口同样读取完整流程终态，而非初始会话。 */
        const run = (digitalTeamWorkflowCoordinator?.getRunProjection(runId) as { run: import('@zeus/shared').DigitalTeamWorkflowRunRecord } | undefined)?.run;
        return run
          ? {
              status: run.status === 'completed' ? 'completed' : run.status === 'failed' ? 'failed' : run.status === 'cancelled' ? 'cancelled' : run.status === 'outcome_unknown' ? 'outcome_unknown' : 'running',
              paused: run.controlState === 'paused',
              errorCode: typeof run.error?.code === 'string' ? run.error.code : null,
              errorMessage: typeof run.error?.message === 'string' ? run.error.message : null,
            }
          : undefined;
      },
      server,
      apiToken: options.apiToken,
      workManagement: workManagementCommands,
      workspaceGit: workspaceGitCommands,
      workspaceGitOperations: {
        prepare: prepareWorkspaceGitCommand,
        execute: executeWorkspaceGitCommand,
        isExplicitRejection: isWorkspaceGitExplicitRejection,
      },
      employees: digitalEmployees,
      automations: digitalEmployeeAutomations,
      executions: digitalEmployeeExecutions,
      projectEvents: digitalEmployeeProjectEvents,
      projects,
      tasks,
      taskEvents,
      taskIntegrations,
      taskWorkspaces,
      stages: taskStages,
      taskStageApplication,
      conversations,
      conversationSubmissions,
      commandRuns,
      conversationCapabilities: conversationCapabilityQueries,
      conversationTurns,
      taskWorkManagement,
      executeTaskConversationIdempotent: (project, task, body, idempotencyKey) => executeTaskConversationIdempotent(project, task, body, idempotencyKey),
      readTaskWorkspaceSnapshot,
      createTask: (input, taskId, context) => workManagementCoreOperations.createUserTask(input, taskId, context),
      resolveDefaultManagementStatus: (projectId) => resolveTaskManagementStatusConfigForProject(projectId).roles.defaultStatusId,
      resolveCompletedManagementStatus: (projectId) => resolveTaskManagementStatusConfigForProject(projectId).roles.completedStatusId,
      isTaskTerminal: taskManagementStatusIsTerminal,
      appendAuditLog,
      publishRealtimeEvent,
      save: () => db.save(),
      now,
    });
  }

  registerConversationChoiceQueryRoutes({
    server,
    application: conversationChoiceQueries,
  });

  server.get('/api/codex/account', async (_request, reply) => {
    try {
      return await codexAppServerManager.readAccount();
    } catch (error) {
      return sendNativeConversationApiError(reply, error);
    }
  });

  /** 显式检查订阅身份并用临时线程发送一次最小真实模型请求。 */
  server.post('/api/codex/connection/diagnose', async (): Promise<CodexSubscriptionConnectionDiagnostic> => {
    /** 延迟覆盖 Provider RPC、凭据刷新、模型目录与真实请求。 */
    const startedAt = performance.now();
    /** 失败阶段随实际推进更新，不能把目录失败误报成未登录。 */
    let stage: CodexSubscriptionConnectionDiagnostic['stage'] = 'runtime';
    /** 即使失败也返回已确认的计划类型，不暴露账号身份。 */
    let planType: string | null = null;
    /** 只有进入真实请求阶段才记录测试模型。 */
    let testedModelId: string | null = null;
    /** 所有出口使用同一单调时钟。 */
    const latencyMs = (): number => Math.max(0, Math.round(performance.now() - startedAt));
    try {
      return await withCodexConnectionDiagnosticTimeout(
        (async () => {
          stage = 'credential';
          /** 强制刷新凭据，禁止用传输失败时的旧快照冒充本次成功。 */
          const account = await codexAppServerManager.readAccount({ refreshToken: true, allowCachedOnTransportFailure: false, preferCached: false });
          planType = account.planType;
          if (!account.signedIn || account.accountType !== 'chatgpt') {
            return {
              ok: false,
              stage,
              code: 'ZEUS_CODEX_SUBSCRIPTION_REQUIRED',
              message: '请先在“模型供应商”中登录 Codex 订阅。',
              latencyMs: latencyMs(),
              modelIds: [],
              testedModelId,
              planType,
              checkedAt: now().toISOString(),
            };
          }
          stage = 'catalog';
          /** 刷新当前运行世代的官方模型目录，结果随订阅可用模型变化。 */
          const capabilities = await codexAppServerManager.refreshModels();
          /** 隐藏模型不能用于用户对话，连接检查选择第一个可见模型。 */
          const model = capabilities.models.find((candidate: CodexModelCapability) => candidate.raw.hidden !== true);
          if (!model) throw Object.assign(new Error('Codex 订阅没有返回可用于对话的模型。'), { code: 'ZEUS_CODEX_MODEL_UNAVAILABLE' });
          testedModelId = model.model;
          stage = 'inference';
          /** 临时线程只回答 ok，不携带项目内容、工具或写权限。 */
          await probeCodexConversation({ manager: codexAppServerManager, model, cwd: zeusSkillDefaultCwd });
          return {
            ok: true,
            stage,
            code: 'ZEUS_CODEX_INFERENCE_AVAILABLE',
            message: `Codex 模型 ${model.displayName || model.model} 已完成真实请求；这证明当前连接可发起对话。`,
            latencyMs: latencyMs(),
            modelIds: capabilities.models.map((model: CodexModelCapability) => model.model),
            testedModelId,
            planType,
            checkedAt: now().toISOString(),
          };
        })(),
      );
    } catch (error) {
      /** 错误码和文案均先脱敏，避免 Provider 输出带入本地路径或凭据。 */
      const code = error instanceof Error && 'code' in error && typeof (error as Error & { code?: unknown }).code === 'string' ? String((error as Error & { code: string }).code) : 'ZEUS_CODEX_CONNECTION_FAILED';
      return {
        ok: false,
        stage,
        code,
        message: redactSensitiveText(error instanceof Error ? error.message : 'Codex 订阅连接检查失败。').text,
        latencyMs: latencyMs(),
        modelIds: [],
        testedModelId,
        planType,
        checkedAt: now().toISOString(),
      };
    }
  });

  /** 查询本次授权的官方完成结果；不会启动进程或重新发起登录。 */
  server.get('/api/codex/account/login/:loginId', async (request: FastifyRequest<{ Params: { loginId: string }; Querystring: { generationId?: string } }>, reply) => {
    /** 登录身份只接受有界非空文本，避免把无效请求误当成等待中。 */
    const { loginId } = request.params;
    /** 运行实例编号防止重新启动后的旧页面认领新登录。 */
    const { generationId } = request.query;
    if (!loginId.trim() || loginId.length > 200 || typeof generationId !== 'string' || !generationId.trim() || generationId.length > 200) {
      return reply.code(400).send({ error: 'ZEUS_CODEX_LOGIN_ID_INVALID', message: '登录编号和运行实例编号无效。' });
    }
    try {
      return await codexAppServerManager.readChatGptLoginStatus({ loginId, generationId });
    } catch (error) {
      return sendNativeConversationApiError(reply, error);
    }
  });

  // 被动查看用量只能读取现有运行时或持久缓存，不得为了展示统计而启动外部 Codex。
  server.get('/api/codex/usage-summary', async () => codexUsageService.readSummary());

  /** 等待用量汇总完成再追加刷新状态，避免展开 Promise 时丢失供应商与统计字段。 */
  server.get('/api/usage-overview', async () => ({ ...(await usageOverviewService.read()), refreshingSources: usageRefreshingSources() }));

  /** 显式显示或刷新才检查官方数据，普通读取始终无网络及持久化副作用。 */
  server.post('/api/usage-overview/refresh', async (request: FastifyRequest<{ Body: { force?: boolean } }>, reply) => {
    if (request.body?.force !== undefined && typeof request.body.force !== 'boolean') return reply.code(400).send({ error: 'ZEUS_USAGE_REFRESH_INVALID' });
    /** 各供应源独立刷新，Kilo 与 Antigravity 不以 Codex 运行状态作为查询前提。 */
    const force = request.body?.force === true;
    const maxAgeMs = force ? 15_000 : 10 * 60_000;
    scheduleOfficialUsageRefresh({ maxAgeMs, includePricing: false, force });
    return reply.code(202).send({ ...(await usageOverviewService.read()), refreshingSources: usageRefreshingSources() });
  });

  server.get(
    '/api/usage-analytics',
    async (
      request: FastifyRequest<{
        Querystring: { range?: string; projectId?: string; model?: string };
      }>,
      reply,
    ) => {
      const range = request.query.range ?? '30d';
      if (range !== '7d' && range !== '30d' && range !== '90d' && range !== 'all') {
        return reply.code(400).send({ error: 'ZEUS_USAGE_RANGE_INVALID', message: 'range must be 7d, 30d, 90d, or all.' });
      }
      return usageOverviewService.readAnalytics({
        range,
        projectId: request.query.projectId?.trim() || null,
        model: request.query.model?.trim() || null,
      });
    },
  );

  server.get(
    '/api/codex/usage-analytics',
    async (
      request: FastifyRequest<{
        Querystring: { range?: string; projectId?: string; model?: string };
      }>,
      reply,
    ) => {
      const range = request.query.range ?? '30d';
      if (range !== '7d' && range !== '30d' && range !== '90d' && range !== 'all') {
        return reply.code(400).send({ error: 'ZEUS_CODEX_USAGE_RANGE_INVALID', message: 'range must be 7d, 30d, 90d, or all.' });
      }
      return codexUsageService.readAnalytics({
        range,
        projectId: request.query.projectId?.trim() || null,
        model: request.query.model?.trim() || null,
      });
    },
  );

  server.get('/api/tasks/:taskId/diff', async (request: FastifyRequest<{ Params: { taskId: string } }>, reply): Promise<GitDiffSummary | unknown> => {
    const task = tasks.getById(request.params.taskId);
    if (!task) {
      return reply.code(404).send({ error: 'ZEUS_TASK_NOT_FOUND', message: 'Task not found' });
    }
    const project = projects.getById(task.projectId);
    if (!project) {
      return reply.code(404).send({
        error: 'ZEUS_PROJECT_NOT_FOUND',
        message: 'Task project not found',
      });
    }
    const gitScope = projectGitQueries.resolveProjectScope(project);
    if ('limitation' in gitScope) {
      return reply.code(409).send({ error: 'ZEUS_PROJECT_GIT_SCOPE_UNSUPPORTED', message: gitScope.limitation });
    }
    const diff = await readGitDiff(gitScope.path);
    return diff;
  });

  server.get('/api/git/status', async () => readGitStatus(projectRoot));

  server.get('/api/git/diff', async (): Promise<GitDiffSummary> => readGitDiff(projectRoot));

  server.get('/api/git/patch', async (): Promise<GitPatchExport> => {
    const diff = await readGitDiff(projectRoot);
    return buildGitPatchExport(diff);
  });

  server.get('/api/agents', async () => {
    return { items: dependencies.agentRuntimeRegistry.listPublic() };
  });

  server.get('/api/developer/agents', async (_request, reply) => {
    if (!platformMutableState.appShellSettings.developerModeEnabled) {
      return reply.code(404).send({
        error: 'ZEUS_DEVELOPER_AGENT_CATALOG_DISABLED',
        message: 'Developer agent catalog is disabled.',
      });
    }
    return { items: dependencies.agentRuntimeRegistry.listAll() };
  });

  server.get<{ Querystring: { view?: string } }>('/api/model-connections', async (request) => {
    // 行内图标只需供应商外观，避开密钥状态、价目和完整模型目录。
    if (request.query.view === 'appearance') {
      return {
        items: modelConnections.listMetadata().map((connection: ModelConnectionRecord) => ({
          id: connection.id,
          name: connection.name,
          templateId: connection.templateId,
          iconDataUrl: connection.iconDataUrl,
          websiteIconOrigin: modelConnectionWebsiteIconOrigin(connection),
        })),
      };
    }
    return { items: await modelConnections.list() };
  });

  /** 同源请求共用一次在途下载，持久缓存只保存客户端解码后的 PNG。 */
  const websiteIconRequests = new Map<string, Promise<string | null>>();
  server.get<{ Params: { connectionId: string }; Querystring: { faviconOnly?: string } }>('/api/model-connections/:connectionId/website-icon', async (request, reply) => {
    // 下载地址由已保存的连接派生，不接受客户端提交的外部 URL。
    reply.header('Cache-Control', 'no-store');
    const connection = modelConnections.listMetadata().find((item: ModelConnectionRecord) => item.id === request.params.connectionId);
    const origin = connection && modelConnectionWebsiteIconOrigin(connection);
    if (!origin) return null;
    /** 原始图片解码失败时，客户端可仅重试网站的常规图标路径。 */
    const faviconOnly = request.query.faviconOnly === 'true';
    const requestKey = origin + (faviconOnly ? '/favicon.ico' : '/');
    let pending = websiteIconRequests.get(requestKey);
    if (!pending) {
      pending = readModelConnectionWebsiteIcon(origin, faviconOnly).finally(() => websiteIconRequests.delete(requestKey));
      websiteIconRequests.set(requestKey, pending);
    }
    return { origin, dataUrl: await pending };
  });

  server.get('/api/zentao-instances', async () => ({ items: await zentaoCredentials.list() }));

  // 密码查看沿用本机来源与令牌校验，不进入缓存、命令回执或审计明文。
  server.get('/api/zentao-instances/:instanceId/password', async (request: FastifyRequest<{ Params: { instanceId: string } }>, reply) => {
    reply.header('Cache-Control', 'no-store');
    /** 只有用户主动调用独立读取入口时才获取密码。 */
    const password = await zentaoCredentials.revealPassword(request.params.instanceId);
    appendAuditLog({ actorType: 'local_api', action: 'zentao.instance.password.viewed', resourceType: 'zentao_instance', resourceId: request.params.instanceId, payload: {} });
    return { password };
  });

  // API Key 查看沿用禅道密码的同一条独立读取入口：只有用户主动点开才读取，
  // 不进入缓存、命令回执或审计明文，隐藏后立即丢弃。
  server.get('/api/model-connections/:connectionId/api-key', async (request: FastifyRequest<{ Params: { connectionId: string } }>, reply) => {
    reply.header('Cache-Control', 'no-store');
    const apiKey = await modelConnections.revealApiKey(request.params.connectionId);
    appendAuditLog({ actorType: 'local_api', action: 'model.connection.api_key.viewed', resourceType: 'model_connection', resourceId: request.params.connectionId, payload: {} });
    return { apiKey };
  });

  // 最近一次实际发送：只读配置证据，让用户能自证「界面显示的 = 真发出去的」。
  server.get('/api/model-connections/:connectionId/models/:modelId/last-sent', async (request: FastifyRequest<{ Params: { connectionId: string; modelId: string } }>) => {
    const record = conversationExecution.latestReasoningConfiguration(request.params.connectionId, request.params.modelId);
    return { effort: record?.effort ?? null, observedAt: record?.observedAt ?? null };
  });

  server.get('/api/models/catalog', async () => ({ items: await modelConnections.listSelectableModels() }));

  registerIntegrationCommandRoutes({
    server,
    application: integrationCommands,
    modelConnections,
    zentaoCredentials,
    projects,
    secretStore,
    refreshModelRuntime: async () => {
      try {
        await piNativeCoordinator.refreshModelRuntime();
      } finally {
        inputSuggestionService.availabilityChanged();
      }
    },
    readSecuritySecrets: async () => ({
      telegramBotToken: getSecretPresenceLabel(await readTelegramToken()),
      externalApiKey: getSecretPresenceLabel(await secretStore.getSecret('external.apiKey')),
    }),
    appendAuditLog,
    redactSensitiveText,
  });

  registerZentaoSyncRoutes({
    server,
    application: integrationCommands,
    service: createZentaoSyncService({ credentials: zentaoCredentials, now: () => now().toISOString() }),
    tasks,
    recordTaskEvent,
    appendAuditLog,
    redactSensitiveText,
  });

  server.put('/api/runtime/settings', async (request: FastifyRequest<{ Body: SettingsCommandRequest<UpdateRuntimeSettingsBody> }>, reply) => {
    try {
      const parsed = settingsCommands.parse<UpdateRuntimeSettingsBody>({
        value: request.body,
        commandType: settingsCommandTypes.runtimeSettingsPut,
        scopeKind: 'settings',
        expectedScopeId: () => 'runtime',
      });
      const nextSettings = normalizeImportedRuntimeSettings(parsed.input as RuntimeSettingsSnapshot);
      if (!nextSettings) return reply.code(400).send({ error: 'ZEUS_INVALID_RUNTIME_SETTINGS', message: 'Runtime settings are invalid, unsafe, or select the Generic shell without confirmation.' });
      const mutation = await settingsCommands.executeExternal({
        parsed,
        destinationId: 'runtime_log_retention',
        resourceId: runtimeSettingsKey,
        externalOperationId: `${parsed.operationIdentity}:retention`,
        invoke: async () => ({ settings: nextSettings, retention: await runRuntimeLogRetention(nextSettings.logRetentionDays) }),
        mutateAcceptedBusinessState: (result) => {
          settings.setJson(runtimeSettingsKey, result.settings);
          appendAuditLog({
            actorType: 'local_api',
            action: 'settings.runtime.updated',
            resourceType: 'settings',
            resourceId: runtimeSettingsKey,
            payload: { defaultAdapterId: result.settings.defaultAdapterId, logRetentionDays: result.settings.logRetentionDays, retention: result.retention },
          });
        },
      });
      platformMutableState.runtimeSettings = mutation.result.settings;
      return platformMutableState.runtimeSettings;
    } catch (error) {
      const mapped = settingsCommandHttpError(error, redactSensitiveText);
      return reply.code(mapped.statusCode).send(mapped.body);
    }
  });

  server.get('/api/settings/app-shell', async (): Promise<AppShellSettingsSnapshot> => platformMutableState.appShellSettings);

  registerGlobalAgentSettingsRoutes({
    server,
    agentRulesDirectory: dataLayout.agentRules,
    codexHome: options.codexHome ?? dataLayout.codexHome,
    commands: settingsCommands,
    redactSensitiveText,
    recordSaved: (metadata) => appendAuditLog({ actorType: 'local_api', action: 'settings.agents.updated', resourceType: 'settings', resourceId: 'agents', payload: { path: metadata.path, revision: metadata.revision } }),
  });

  server.put('/api/settings/app-shell', async (request: FastifyRequest<{ Body: SettingsCommandRequest<UpdateAppShellSettingsBody> }>, reply): Promise<AppShellSettingsSnapshot | unknown> => {
    try {
      const parsed = settingsCommands.parse<UpdateAppShellSettingsBody>({
        value: request.body,
        commandType: settingsCommandTypes.appShellSettingsPut,
        scopeKind: 'settings',
        expectedScopeId: () => 'app-shell',
      });
      /** 拒绝旧界面提交项目独立设置，不能重新写入已退役覆盖。 */
      if (['taskManagementStatusByProject', 'taskTableColumnsByProject', 'taskStatusFilterByProject', 'taskViewModeByProject', 'taskPageViewByProject'].some((key) => Object.prototype.hasOwnProperty.call(parsed.input, key))) {
        return reply.code(400).send({ error: 'ZEUS_PROJECT_PREFERENCES_REMOVED', message: '项目独立设置已移除，请保存全局设置。' });
      }
      const previousSettings = platformMutableState.appShellSettings;
      const nextSettings = patchAppShellSettings(previousSettings, parsed.input, settingsIdentityCatalog);
      const migrationOperations: Array<{ projectId: string; fromStatus: TaskManagementStatus; toStatus: TaskManagementStatus }> = [];
      if (Object.prototype.hasOwnProperty.call(parsed.input, 'taskManagementStatusTemplate')) {
        for (const project of [...projects.list(), ...projects.listArchived()]) {
          const previousConfig = previousSettings.taskManagementStatusTemplate;
          const nextConfig = nextSettings.taskManagementStatusTemplate;
          const nextStatusIds = new Set(nextConfig.statuses.map((status) => status.id));
          const removedStatusIds = previousConfig.statuses.map((status) => status.id).filter((statusId) => !nextStatusIds.has(statusId));
          for (const removedStatusId of removedStatusIds) {
            if (nextSettings.taskStatusFilter === removedStatusId) nextSettings.taskStatusFilter = 'unfinished';
            const replacementStatusId = parsed.input.taskManagementStatusReplacements?.__global__?.[removedStatusId] ?? parsed.input.taskManagementStatusReplacements?.[project.id]?.[removedStatusId];
            const taskCount = tasks.listByProject(project.id, { managementStatus: removedStatusId }).length + tasks.listArchivedByProject(project.id, { managementStatus: removedStatusId }).length;
            const carriesSystemBehavior = Object.values(previousConfig.roles).includes(removedStatusId);
            if ((taskCount > 0 || carriesSystemBehavior) && (!replacementStatusId || !nextStatusIds.has(replacementStatusId))) {
              return reply.code(409).send({
                error: 'ZEUS_TASK_MANAGEMENT_STATUS_REPLACEMENT_REQUIRED',
                message: 'A replacement status is required before deleting a status that is in use.',
                projectId: project.id,
                statusId: removedStatusId,
                taskCount,
              });
            }
            if (replacementStatusId && nextStatusIds.has(replacementStatusId)) {
              migrationOperations.push({ projectId: project.id, fromStatus: removedStatusId, toStatus: replacementStatusId });
              for (const roleName of Object.keys(nextConfig.roles) as Array<keyof typeof nextConfig.roles>) {
                if (previousConfig.roles[roleName] === removedStatusId) nextConfig.roles[roleName] = replacementStatusId;
              }
            }
          }
        }
      }
      const mutation = settingsCommands.executeCore({
        parsed,
        destinationId: 'app_shell_settings',
        resourceId: appShellSettingsKey,
        mutateBusinessState: () => {
          const migratedTasks = migrationOperations.flatMap((operation) => tasks.replaceManagementStatusForProject(operation.projectId, operation.fromStatus, operation.toStatus).map((task) => ({ task, operation })));
          settings.setJson(appShellSettingsKey, nextSettings);
          for (const { task, operation } of migratedTasks) {
            recordTaskEvent({ taskId: task.id, eventType: 'task.management_status.migrated', title: '任务管理状态配置迁移', payload: { from: operation.fromStatus, to: task.managementStatus } });
            publishRealtimeEvent('task.updated', { taskId: task.id, projectId: task.projectId, changedFields: ['managementStatus'], updatedAt: task.updatedAt });
          }
          appendAuditLog({
            actorType: 'local_api',
            action: 'settings.app_shell.updated',
            resourceType: 'settings',
            resourceId: appShellSettingsKey,
            payload: {
              appLanguage: nextSettings.appLanguage,
              appearance: nextSettings.appearance,
              mainLayout: nextSettings.mainLayout,
              webviewDebugEnabled: nextSettings.webviewDebugEnabled,
              developerModeEnabled: nextSettings.developerModeEnabled,
              multiWindowEnabled: nextSettings.multiWindowEnabled,
              backgroundModeEnabled: nextSettings.backgroundModeEnabled,
              desktopNotificationsEnabled: nextSettings.desktopNotificationsEnabled,
              openAtLoginEnabled: nextSettings.openAtLoginEnabled,
              autoUpdateChannel: nextSettings.autoUpdateChannel,
              defaultProjectId: nextSettings.defaultProjectId,
              pinnedProjectIds: nextSettings.pinnedProjectIds,
              collapsedProjectIds: nextSettings.collapsedProjectIds,
              defaultModel: nextSettings.defaultModel,
              defaultTaskTemplateId: nextSettings.defaultTaskTemplateId,
              taskTableColumns: nextSettings.taskTableColumns,
              taskTableEnumSortOrders: nextSettings.taskTableEnumSortOrders,
              taskManagementStatusTemplate: nextSettings.taskManagementStatusTemplate,
              taskManagementStatusCount: nextSettings.taskManagementStatusTemplate.statuses.length,
              migratedTaskManagementStatusCount: migratedTasks.length,
              taskStatusFilter: nextSettings.taskStatusFilter,
              taskViewMode: nextSettings.taskViewMode,
              taskPageView: nextSettings.taskPageView,
              taskExpandedIdsByProject: nextSettings.taskExpandedIdsByProject,
              codeWorkspaceByProject: nextSettings.codeWorkspaceByProject,
            },
          });
          return nextSettings;
        },
      });
      platformMutableState.appShellSettings = mutation.result;
      /** 通知所有已打开窗口同步最新的应用设置，避免多窗口继续展示过期任务状态或配置。 */
      if (!mutation.replayed) publishRealtimeEvent('settings.app_shell.updated', { source: 'put' });
      if (
        previousSettings.inputSuggestions?.enabled !== mutation.result.inputSuggestions?.enabled ||
        previousSettings.inputSuggestions?.modelRef !== mutation.result.inputSuggestions?.modelRef ||
        previousSettings.inputSuggestions?.followConversationModel !== mutation.result.inputSuggestions?.followConversationModel ||
        previousSettings.inputSuggestions?.effort !== mutation.result.inputSuggestions?.effort ||
        Boolean(previousSettings.inputSuggestions?.followConversationModel) !== Boolean(mutation.result.inputSuggestions?.followConversationModel) ||
        previousSettings.inputSuggestions?.serviceTier !== mutation.result.inputSuggestions?.serviceTier
      )
        inputSuggestionService.settingsChanged();
      return platformMutableState.appShellSettings;
    } catch (error) {
      const mapped = settingsCommandHttpError(error, redactSensitiveText);
      return reply.code(mapped.statusCode).send(mapped.body);
    }
  });

  server.get('/api/settings/export', async (): Promise<LocalSettingsExportSnapshot> => {
    const exportedAt = new Date().toISOString();
    return {
      app: 'Zeus',
      schemaVersion: 1,
      exportedAt,
      redaction: { secretsRedacted: true },
      settings: {
        appShell: platformMutableState.appShellSettings,
        // 环境变量、CLI 参数和启动脚本可含凭据，仅导出模型、程序路径与受限偏好。
        runtime: {
          defaultAdapterId: platformMutableState.runtimeSettings.defaultAdapterId,
          adapterModels: platformMutableState.runtimeSettings.adapterModels,
          adapterCliPaths: platformMutableState.runtimeSettings.adapterCliPaths,
          shell: platformMutableState.runtimeSettings.shell,
          executionTimeoutSeconds: platformMutableState.runtimeSettings.executionTimeoutSeconds,
          logRetentionDays: platformMutableState.runtimeSettings.logRetentionDays,
          autoConfirmationPolicy: platformMutableState.runtimeSettings.autoConfirmationPolicy,
        },
        telegramNotification: platformMutableState.telegramNotificationSettings,
        telegramSecurity: platformMutableState.telegramSecuritySettings,
      },
    };
  });

  server.post('/api/settings/import', async (request: FastifyRequest<{ Body: SettingsCommandRequest<ImportLocalSettingsBody> }>, reply): Promise<ImportLocalSettingsResult | unknown> => {
    try {
      const parsed = settingsCommands.parse<ImportLocalSettingsBody>({
        value: request.body,
        commandType: settingsCommandTypes.settingsImport,
        scopeKind: 'settings',
        expectedScopeId: () => 'local-settings-import',
      });
      if (parsed.input.schemaVersion !== 1 || !parsed.input.settings) return reply.code(400).send({ error: 'ZEUS_INVALID_SETTINGS_IMPORT', message: 'schemaVersion 1 and settings are required' });

      // 全部字段先完成 parse/normalize/关联约束计划，之后才允许写 Artifact、SQLite 或文件。
      const plannedAppShell = parsed.input.settings.appShell ? patchAppShellSettings(platformMutableState.appShellSettings, parsed.input.settings.appShell, settingsIdentityCatalog) : null;
      /** 导入不重新恢复项目偏好，历史数据由启动迁移旁路保存。 */
      if (
        ['taskManagementStatusByProject', 'taskTableColumnsByProject', 'taskStatusFilterByProject', 'taskViewModeByProject', 'taskPageViewByProject'].some((key) =>
          Object.prototype.hasOwnProperty.call(parsed.input.settings?.appShell ?? {}, key),
        )
      ) {
        return reply.code(400).send({ error: 'ZEUS_PROJECT_PREFERENCES_REMOVED', message: '导入内容包含已移除的项目独立设置，请使用全局设置。' });
      }
      /** 脱敏快照未携带的执行配置保留本机值，不能用空值覆盖已有凭据。 */
      const plannedRuntime = parsed.input.settings.runtime
        ? normalizeImportedRuntimeSettings({
            ...platformMutableState.runtimeSettings,
            ...parsed.input.settings.runtime,
            // 旧快照携带脚本却没有解释器时，仍按原有 Unix 脚本语义校验。
            ...(parsed.input.settings.runtime.terminalStartupCommand !== undefined ? { terminalStartupShell: parsed.input.settings.runtime.terminalStartupShell ?? 'sh' } : {}),
          })
        : null;
      const plannedTelegramNotification = parsed.input.settings.telegramNotification ? normalizeImportedTelegramNotificationSettings(parsed.input.settings.telegramNotification) : null;
      const plannedTelegramSecurity = parsed.input.settings.telegramSecurity ? normalizeImportedTelegramSecuritySettings(parsed.input.settings.telegramSecurity) : null;
      if (parsed.input.settings.runtime && !plannedRuntime) return reply.code(400).send({ error: 'ZEUS_INVALID_SETTINGS_IMPORT', message: 'runtime settings are invalid or unsafe' });
      if (parsed.input.settings.telegramNotification && !plannedTelegramNotification) return reply.code(400).send({ error: 'ZEUS_INVALID_SETTINGS_IMPORT', message: 'telegram notification settings are invalid' });
      if (parsed.input.settings.telegramSecurity && !plannedTelegramSecurity) return reply.code(400).send({ error: 'ZEUS_INVALID_SETTINGS_IMPORT', message: 'telegram security settings are invalid' });
      if (plannedAppShell && Object.prototype.hasOwnProperty.call(parsed.input.settings.appShell, 'taskManagementStatusTemplate')) {
        for (const project of [...projects.list(), ...projects.listArchived()]) {
          const previousConfig = platformMutableState.appShellSettings.taskManagementStatusTemplate;
          const nextConfig = plannedAppShell.taskManagementStatusTemplate;
          const nextStatusIds = new Set(nextConfig.statuses.map((status) => status.id));
          for (const removedStatusId of previousConfig.statuses.map((status) => status.id).filter((statusId) => !nextStatusIds.has(statusId))) {
            const taskCount = tasks.listByProject(project.id, { managementStatus: removedStatusId }).length + tasks.listArchivedByProject(project.id, { managementStatus: removedStatusId }).length;
            if (taskCount > 0 || Object.values(previousConfig.roles).includes(removedStatusId)) {
              return reply
                .code(409)
                .send({ error: 'ZEUS_SETTINGS_IMPORT_STATUS_IN_USE', message: 'Settings import cannot remove an in-use task management status without an explicit replacement.', projectId: project.id, statusId: removedStatusId, taskCount });
            }
          }
        }
      }
      const importedSettings = [plannedAppShell && 'app-shell', plannedRuntime && 'runtime', plannedTelegramNotification && 'telegram-notification', plannedTelegramSecurity && 'telegram-security'].filter(
        (value): value is string => typeof value === 'string',
      );
      const importedAt = now().toISOString();
      const publicResult: ImportLocalSettingsResult = { imported: true, importedSettings, importedAt };
      const mutation = await settingsCommands.executeExternal({
        parsed,
        destinationId: 'settings_import_artifact',
        resourceId: 'local-settings-import',
        externalOperationId: `${parsed.operationIdentity}:artifact-and-retention`,
        invoke: async () => ({
          publicResult,
          sourceArtifact: await settingsCommands.stageImportArtifact({ parsed: parsed as ParsedSettingsCommand<object>, value: parsed.input, kind: 'settings' }),
          retention: plannedRuntime ? await runRuntimeLogRetention(plannedRuntime.logRetentionDays) : null,
          planned: { appShell: plannedAppShell, runtime: plannedRuntime, telegramNotification: plannedTelegramNotification, telegramSecurity: plannedTelegramSecurity },
        }),
        mutateAcceptedBusinessState: (result) => {
          if (result.planned.appShell) settings.setJson(appShellSettingsKey, result.planned.appShell);
          if (result.planned.runtime) settings.setJson(runtimeSettingsKey, result.planned.runtime);
          if (result.planned.telegramNotification) settings.setJson(telegramNotificationSettingsKey, result.planned.telegramNotification);
          if (result.planned.telegramSecurity) settings.setJson(telegramSecuritySettingsKey, result.planned.telegramSecurity);
          appendAuditLog({
            actorType: 'local_api',
            action: 'settings.data_import.completed',
            resourceType: 'settings_import',
            payload: {
              schemaVersion: 1,
              importedSettings: result.publicResult.importedSettings,
              importedAt: result.publicResult.importedAt,
              secretsAccepted: false,
              sourceArtifactSha256: result.sourceArtifact.sha256,
              retention: result.retention,
            },
          });
        },
      });
      if (mutation.result.planned.appShell) {
        platformMutableState.appShellSettings = mutation.result.planned.appShell;
        inputSuggestionService.settingsChanged();
        if (!mutation.replayed) publishRealtimeEvent('settings.app_shell.updated', { source: 'import' });
      }
      if (mutation.result.planned.runtime) platformMutableState.runtimeSettings = mutation.result.planned.runtime;
      if (mutation.result.planned.telegramNotification) platformMutableState.telegramNotificationSettings = mutation.result.planned.telegramNotification;
      if (mutation.result.planned.telegramSecurity) platformMutableState.telegramSecuritySettings = mutation.result.planned.telegramSecurity;
      return mutation.result.publicResult;
    } catch (error) {
      const mapped = settingsCommandHttpError(error, redactSensitiveText);
      return reply.code(mapped.statusCode).send(mapped.body);
    }
  });

  server.get('/api/data/export', async (): Promise<LocalDataExportSnapshot> => {
    const exportedAt = new Date().toISOString();
    return exportLocalBusinessData(db, exportedAt);
  });

  server.post('/api/data/import', { bodyLimit: 34 * 1024 * 1024 }, async (request: FastifyRequest<{ Body: SettingsCommandRequest<LocalDataExportSnapshot> }>, reply): Promise<ImportLocalDataResult | unknown> => {
    try {
      const parsed = settingsCommands.parse<LocalDataExportSnapshot>({
        value: request.body,
        commandType: settingsCommandTypes.dataImport,
        scopeKind: 'settings',
        expectedScopeId: () => 'local-business-data-import',
      });
      if (parsed.input.app !== 'Zeus' || ![1, 2].includes(parsed.input.schemaVersion) || parsed.input.redaction?.secretsRedacted !== true || !parsed.input.data) {
        return reply.code(400).send({ error: 'ZEUS_INVALID_DATA_IMPORT', message: 'Zeus data import requires a redacted schemaVersion 1 or 2 snapshot' });
      }
      const validationError = validateLocalBusinessDataImport(db, parsed.input);
      if (validationError) return reply.code(400).send({ error: 'ZEUS_INVALID_DATA_IMPORT', message: validationError });
      const invalidProjectPaths = findInvalidPortableProjectPaths(parsed.input);
      if (invalidProjectPaths.length > 0) {
        return reply.code(400).send({
          error: 'ZEUS_INVALID_DATA_IMPORT_PROJECT_PATH',
          message: `Imported projects must reference existing local directories: ${invalidProjectPaths.slice(0, 3).join(', ')}`,
          invalidProjectPaths: invalidProjectPaths.slice(0, 20),
        });
      }
      const importedCounts = plannedLocalBusinessDataImportCounts(parsed.input);
      const importedAt = now().toISOString();
      const publicResult: ImportLocalDataResult = { imported: true, importedCounts, importedAt };
      const mutation = await settingsCommands.executeExternal({
        parsed,
        destinationId: 'business_data_import_artifact',
        resourceId: 'local-business-data-import',
        externalOperationId: `${parsed.operationIdentity}:artifact-and-core-import`,
        invoke: async () => ({
          publicResult,
          sourceArtifact: await settingsCommands.stageImportArtifact({ parsed: parsed as ParsedSettingsCommand<object>, value: parsed.input, kind: 'business_data' }),
        }),
        mutateAcceptedBusinessState: (result) => {
          const appliedCounts = importLocalBusinessData(db, parsed.input);
          repairTaskAttachmentReferences(db, taskAttachmentRoot);
          if (JSON.stringify(appliedCounts) !== JSON.stringify(result.publicResult.importedCounts)) throw new Error('Business data import plan changed after validation.');
          appendAuditLog({
            actorType: 'local_api',
            action: 'data.import.completed',
            resourceType: 'data_import',
            payload: { schemaVersion: parsed.input.schemaVersion, importedCounts: appliedCounts, importedAt: result.publicResult.importedAt, secretsAccepted: false, sourceArtifactSha256: result.sourceArtifact.sha256 },
          });
        },
      });
      return mutation.result.publicResult;
    } catch (error) {
      const mapped = settingsCommandHttpError(error, redactSensitiveText);
      return reply.code(mapped.statusCode).send(mapped.body);
    }
  });

  registerRuntimeSessionCommandRoutes({
    server,
    application: runtimeSessionCommands,
    ephemeralCapabilities: runtimeEphemeralCapabilities,
    aiRuntimeManager,
    runtimeSessions,
    projects,
    tasks,
    resolveRegisteredRuntimeAdapter: (command) => resolveRegisteredRuntimeAdapter(command, resolveInteractiveRuntimeShell(platformMutableState.runtimeSettings.shell).command),
    resolveExistingRuntimeSessionAdapter,
    /** 复用会话执行目录的唯一来源，跨项目、跨任务或目录失效均不回退到主目录。 */
    resolveConversationExecutionRoot: (projectId, taskId, conversationId) => {
      /** 终端必须绑定界面正在查看的会话，不能任意指定其他任务的工作树。 */
      const conversation = conversations.getRecordById(conversationId);
      if (!conversation || conversation.projectId !== projectId || (conversation.taskId ?? undefined) !== taskId) return null;
      /** 同时覆盖直接目录、任务环境以及会话独立工作树。 */
      const root = resolveNativeConversationExecutionRoot(conversation);
      return root && existsSync(root) && statSync(root).isDirectory() ? root : null;
    },
    readProjectAllowsShell: (projectId) => readProjectConfig(projectId).security.allowShell,
    readTerminalStartupCommand: (shellCommand) => {
      /** Unix 启动脚本不能在导入后直接交给 Windows 解释器执行。 */
      const command = platformMutableState.runtimeSettings.terminalStartupCommand;
      const expected = platformMutableState.runtimeSettings.terminalStartupShell ?? 'sh';
      const name = (shellCommand ?? '')
        .split(/[\\/]/u)
        .at(-1)
        ?.toLowerCase()
        .replace(/\.exe$/u, '');
      const actual = name === 'powershell' || name === 'pwsh' ? 'powershell' : name === 'cmd' ? 'cmd' : 'sh';
      if (command && actual !== (expected === 'zsh' ? 'sh' : expected)) throw new Error('终端启动命令的解释器与当前终端不同。请在终端设置中确认并适配脚本，或清空启动命令。');
      return command;
    },
    buildRuntimeProcessEnv,
    resolveTaskDefaultManagementStatus: (projectId) => resolveTaskManagementStatusConfigForProject(projectId).roles.defaultStatusId,
    stopPersistedOrphanRuntimeSession,
    toAiRuntimeSession,
    toAiRuntimeLogEntry,
    parseRuntimeArgs,
    runtimeSessionIsConfirmedTerminal,
    redactSensitiveText,
    appendAuditLog,
    recordTaskEvent,
    publishRealtimeEvent,
    publishRuntimeSessionEvent,
    save: () => db.save(),
    now,
  });

  registerGitCommandRoutes({
    server,
    application: gitCommands,
    projectRoot,
    projects,
    tasks,
    redactSensitiveText,
    appendAuditLog,
    publishRealtimeEvent,
    save: () => db.save(),
    now,
  });

  registerWorkspaceGitCommandRoutes({
    server,
    application: workspaceGitCommands,
    operations: {
      prepare: prepareWorkspaceGitCommand,
      execute: executeWorkspaceGitCommand,
      isExplicitRejection: isWorkspaceGitExplicitRejection,
    },
    sendError: sendWorkspaceGitCommandError,
  });

  server.get('/api/settings/runtime-status', async (): Promise<RuntimeStatusSnapshot> => ({
    aiCli: toPassiveRuntimeStatus(platformMutableState.runtimeSettings),
    telegram: getTelegramConfigurationState(await readTelegramToken(), platformMutableState.telegramSecuritySettings.allowedUserIds),
    terminal: {
      ...runtimeTerminalStatus,
      /** 用户显式配置优先，图形界面没有 SHELL 时使用系统账户登记值。 */
      shell: resolveInteractiveRuntimeShell(platformMutableState.runtimeSettings.shell),
    },
  }));

  async function ensureCodexRemoteControlReady(remoteControl = platformMutableState.codexRemoteControlEnabled): Promise<void> {
    await codexAppServerManager.ensureReady({
      commandPath: currentCodexRuntimeCommandPath(),
      ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}),
      ...(remoteControl ? { remoteControl: true } : {}),
    });
  }

  async function buildCodexRemoteControlSnapshot(status?: CodexRemoteControlStatus): Promise<CodexRemoteControlSnapshot> {
    await ensureCodexRemoteControlReady();
    const currentStatus = status ?? (await codexAppServerManager.readRemoteControlStatus());
    const clients = currentStatus.environmentId ? (await codexAppServerManager.listRemoteControlClients({ environmentId: currentStatus.environmentId, limit: 100, order: 'desc' })).data : [];
    return { enabled: platformMutableState.codexRemoteControlEnabled, status: currentStatus, clients, managedStandalone: readManagedCodexStandalone() };
  }

  server.get('/api/security/secrets', async (): Promise<SecuritySecretsSnapshot> => ({
    telegramBotToken: getSecretPresenceLabel(await readTelegramToken()),
    externalApiKey: getSecretPresenceLabel(await secretStore.getSecret('external.apiKey')),
  }));

  server.get('/api/security/audit-logs', async (): Promise<SecurityAuditLogEntry[]> => auditLogs.listRecent().map(toSecurityAuditLogEntry));

  server.get('/api/release/status', async (): Promise<ReleaseStatusSnapshot> => buildReleaseStatusSnapshot());
  registerReleaseUpdateApi({
    server,
    buildUpdateStatus: buildReleaseUpdateStatus,
    readExecutionHostStatus: executionHostControl.readStatus,
  });

  const sendTelegramCommandRouteError = (reply: FastifyReply, error: unknown): unknown => {
    const commandError = telegramCommandHttpError(error);
    if (commandError) return reply.code(commandError.statusCode).send(commandError.payload);
    const statusCode = typeof error === 'object' && error !== null && typeof (error as { statusCode?: unknown }).statusCode === 'number' ? Number((error as { statusCode: number }).statusCode) : 500;
    const code = typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string' ? String((error as { code: string }).code).slice(0, 128) : 'ZEUS_TELEGRAM_COMMAND_FAILED';
    const rawMessage = error instanceof Error ? error.message : String(error);
    return reply.code(statusCode).send({ error: code, message: redactSensitiveText(rawMessage).text.slice(0, 2_048) });
  };

  server.post('/api/security/reset', async (request: FastifyRequest<{ Body: TelegramCommandRequest<Record<string, never>> }>, reply): Promise<SecurityResetResult | unknown> => {
    try {
      const parsed = telegramCommands.parse<Record<string, never>>({ value: request.body, commandType: telegramCommandTypes.securityReset, scopeId: 'security.reset' });
      assertTelegramCommandInputKeys(parsed.input, []);
      const projectSecretKeys = projects
        .list()
        .map((project) => getProjectDatabasePasswordSecretKey(project.id)?.key)
        .filter((key): key is string => Boolean(key))
        .sort();
      const nextNotificationSettings: TelegramNotificationSettingsSnapshot = { enabled: false, chatIds: [], silentMode: true };
      const nextSecuritySettings: TelegramSecuritySettingsSnapshot = { allowedUserIds: [] };
      const execution = await telegramCommands.executeExternal({
        parsed,
        destinationId: 'telegram-security-reset',
        resourceId: 'security.reset',
        children: [
          telegramChildOperation(parsed.operationIdentity, 'polling_timer_stop'),
          telegramChildOperation(parsed.operationIdentity, 'polling_service_stop'),
          telegramChildOperation(parsed.operationIdentity, 'telegram_token_delete'),
          telegramChildOperation(parsed.operationIdentity, 'external_api_key_delete'),
          ...projectSecretKeys.map((_key, index) => telegramChildOperation(parsed.operationIdentity, `project_database_password_delete_${index}`)),
        ],
        invoke: async () => {
          if (platformMutableState.telegramPollingTimer) clearInterval(platformMutableState.telegramPollingTimer);
          platformMutableState.telegramPollingTimer = undefined;
          if (platformMutableState.telegramPollingService) await platformMutableState.telegramPollingService.stop();
          platformMutableState.telegramPollingService = undefined;
          platformMutableState.telegramMessageSender = undefined;
          await secretStore.deleteSecret('telegram.botToken');
          await secretStore.deleteSecret('external.apiKey');
          for (const secretKey of projectSecretKeys) await secretStore.deleteSecret(secretKey);
          return {
            secrets: { telegramBotToken: getSecretPresenceLabel(undefined), externalApiKey: getSecretPresenceLabel(undefined) },
            telegramNotificationSettings: nextNotificationSettings,
            telegramSecuritySettings: nextSecuritySettings,
          };
        },
        mutateAcceptedBusinessState: () => {
          platformMutableState.telegramNotificationSettings = nextNotificationSettings;
          platformMutableState.telegramSecuritySettings = nextSecuritySettings;
          settings.setJson(telegramNotificationSettingsKey, nextNotificationSettings);
          settings.setJson(telegramSecuritySettingsKey, nextSecuritySettings);
          appendAuditLog({
            actorType: 'local_api',
            action: 'security.reset.completed',
            resourceType: 'security',
            payload: {
              clearedSecretClasses: ['telegram.botToken', 'external.apiKey', 'project.database.password'],
              projectDatabaseSecretCount: projectSecretKeys.length,
              telegramNotificationsDisabled: true,
              telegramAllowedUserIdsCleared: true,
            },
          });
        },
      });
      return execution.result;
    } catch (error) {
      return sendTelegramCommandRouteError(reply, error);
    }
  });

  registerTelegramSettingsRoutes({
    server,
    telegramCommands,
    assertTelegramCommandInputKeys,
    parseTelegramNotificationSettingsInput,
    parseTelegramSecuritySettingsInput,
    parseTelegramDispatchPreviewInput,
    platformMutableState,
    settings,
    telegramNotificationSettingsKey,
    telegramSecuritySettingsKey,
    appendAuditLog,
    readTelegramToken,
    now,
    getTelegramPollingService,
    redactSensitiveText,
    isExplicitTelegramApiRejection,
    sendTelegramCommandRouteError,
    telegramCommandRouteError,
  });

  registerTelegramPollingApi({
    server,
    application: telegramCommands,
    requireService: requireTelegramPollingService,
    getService: getTelegramPollingService,
    getTimer: () => platformMutableState.telegramPollingTimer,
    setTimer: (timer) => (platformMutableState.telegramPollingTimer = timer),
    redactSensitiveText,
  });

  // eslint-disable-next-line prefer-const
  closeLocalServerResources = async () => {
    unsubscribeGitEvents();
    gitSummaries.close();
    await gitDelivery.close();
    const cleanupErrors: unknown[] = [];
    await closeHeavyWorkerJobs();
    platformMutableState.removeStorageWriteFaultListener?.();
    platformMutableState.removeStorageWriteFaultListener = null;
    if (platformMutableState.nativeEventSaveTimer) clearTimeout(platformMutableState.nativeEventSaveTimer);
    platformMutableState.nativeEventSaveTimer = null;
    try {
      flushPendingNativeDeltaEvents();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await automationScheduler?.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    automationScheduler = null;
    try {
      await digitalTeamWorkflowCoordinator?.close();
      await digitalEmployeeOrchestrator?.close();
      await taskWorkManagement?.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    digitalEmployeeOrchestrator = null;
    digitalTeamWorkflowCoordinator = null;
    taskWorkManagement = null;
    commandCenter.close();
    if (platformMutableState.usageRefreshTimer) {
      clearInterval(platformMutableState.usageRefreshTimer);
      platformMutableState.usageRefreshTimer = undefined;
    }
    if (platformMutableState.telegramPollingTimer) {
      clearInterval(platformMutableState.telegramPollingTimer);
      platformMutableState.telegramPollingTimer = undefined;
    }
    try {
      await codexLegacyImportService?.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await codexNativeCoordinator.close({ mode: settleCodexPendingOnClose ? 'final' : 'handoff' });
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await piNativeCoordinator.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await copilotNativeCoordinator.close();
      await antigravityNativeCoordinator.close();
      await grokNativeCoordinator.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await copilotRuntimeManager.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    // 只要 manager 仍保有活动进程所有权，就保留数据库与回调边界并低频重试。
    // 不能在子进程仍可能运行时关闭 DB 并让 execution host 强退，否则会留下无人管理的高能耗进程树。
    while (true) {
      try {
        // 先等待 Runtime 子进程与 stdout/stderr 排空，再执行最后一次保存和数据库关闭。
        await aiRuntimeManager.close();
        break;
      } catch (error) {
        const stillOwnsProcess = aiRuntimeManager.listSessions().some((session) => runtimeSessionMayOwnProcess(session.status));
        if (!stillOwnsProcess) {
          cleanupErrors.push(error);
          break;
        }
        await new Promise<void>((resolveRetry) => setTimeout(resolveRetry, 250));
      }
    }
    try {
      flushRuntimeLogFileWrites();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await flushRuntimePersistenceWrites();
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
    try {
      await repositoryDiscovery.close();
      await workManagementTaskEffects.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await imTelegramService.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await taskEventFileProjection.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await conversationChoiceQueries.search.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await projectionDatabases.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await db.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    if (cleanupErrors.length === 1) throw cleanupErrors[0];
    if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, 'Zeus local-server shutdown cleanup failed.');
  };
  return {
    close: closeLocalServerResources,
    workTools: {
      invoke: (input) => {
        if (!taskWorkManagement) throw new Error('工作服务已停止。');
        return taskWorkManagement.workTools.invoke(input);
      },
    },
    /** 同一会话的显式续跑沿用独立工作的正式交付路径。 */
    resumeFailedAgentWork: async (submission) => {
      await taskWorkManagement?.resumeFailedAgentWork(submission);
    },
    recover: () => {
      if (!readOnlyValidation) {
        gitDelivery.recover();
        workManagementTaskEffects.recover();
        repositoryDiscovery.recover();
        digitalTeamWorkflowCoordinator?.kick();
      }
    },
    projectGitQueries,
    conversationCapabilityQueries,
    commandCenter,
  };
}

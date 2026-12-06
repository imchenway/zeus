import { findMissingSourceRoots, listProjectSourceWorktrees } from './projectSourceWorktrees.js';
import { registerFilePreview } from './filePreview.js';
import { startInputSuggestionNetworkBridge } from './inputSuggestionNetworkBridge.js';
import { getApplicationIcon } from './applicationIcon.js';
import {
  canonicalCommandInputJson,
  commandEnvelopeSchemaGeneration,
  type CreateProjectSourceEntryInput,
  describeUserFacingError,
  type FilePreviewIntent,
  filePreviewKind,
  filePreviewLimits,
  filePreviewMime,
  type FilePreviewRequest,
  type FilePreviewSourceWorkspace,
  type MoveProjectSourceEntryInput,
  normalizeInputSuggestionUiDiagnostic,
  type ReadOnlyValidationDescriptor,
  type SaveProjectSourceFileInput,
  type TrashProjectSourceEntryInput,
  userFacingErrorCause,
  type ZentaoInstanceRecord,
  zentaoSecretAccount,
} from '@zeus/shared';
import { app, BrowserWindow, clipboard, crashReporter, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, protocol, screen, session, shell, Tray } from 'electron';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { constants as fsConstants, existsSync, type FSWatcher, mkdtempSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { access, appendFile, chmod, copyFile, cp, link, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { type BeforeQuitCleanupFailureAction, createBeforeQuitCleanupHandler, type DesktopLocalServerCloseMode } from './beforeQuitCleanup.js';
import { desktopExecutionHostCloseTimeoutMs, withCloseTimeout } from './executionHostClosePlan.js';
import type { DesktopLocalServerRuntime, ExecutionHostMaintenanceStatus } from './localServerRuntime.js';
import { createStartupCoordinator } from './startupCoordinator.js';
import { createRendererBootstrapMonitor } from './rendererBootstrapMonitor.js';
import { ensureWindowsCodexRemoteControl, stopZeusCodexAppServer } from './codexRemoteControlBootstrap.js';
import { exportPatchToFile } from './patchExport.js';
import { exportRuntimeLogsToFile } from './runtimeLogExport.js';
import { exportFaultReport, submitFaultReport } from './faultReporting.js';
import { startFaultMonitor, type FaultWindowScope } from './faultMonitor.js';
import { chooseProjectDirectory } from './projectDirectoryPicker.js';
import { exportSettingsSnapshotToFile, importBusinessDataSnapshotFromFile, importSettingsSnapshotFromFile } from './settingsPortability.js';
import { openSourceLocation, type SourceLocation } from './sourceOpen.js';
import { buildAppShellMenuTemplate, buildLoginItemSettings, buildMenuBarTrayTemplate, type MainAppShellSettings, shouldQuitWhenAllWindowsClosed, shouldUseSystemNotifications } from './appShellPolicy.js';
import { createSystemNotificationBridge, type SystemNotificationBridge } from './systemNotifications.js';
import { openLocalLogDirectory } from './localLogDirectory.js';
import { openExternalHttpsUrl } from './externalOpen.js';
import { readSessionViewCache, writeSessionViewCache } from './sessionViewCache.js';
import type { ZentaoExtractServices } from './zentaoTaskExtract.js';
import { extractThirdPartyTaskInfo, openThirdPartyTaskLogin } from './thirdPartyTaskExtract.js';
import { defaultMainWindowSize, findSavedWindowDisplay, minimumMainWindowSize, type PersistedMainWindowState, readPersistedMainWindowState, type ResolvedMainWindowState, resolveMainWindowState } from './windowState.js';
import { waitForSavedWindowDisplay } from './windowRestoration.js';
import { createPersistentWindow } from './persistentWindow.js';
import { createGitDeliveryWindowPresentation } from './gitDeliveryWindowPresentation.js';
import { activeSystemWindow, registerSystemWindowIpc, systemWindowChrome, systemWindowOpenHandler, trackSystemWindowAppearance } from './systemWindows.js';
import { registerConversationAudio } from './conversationAudio.js';
import { resolveTestDisplayPlacement } from './testDisplayPlacement.js';
import {
  buildTaskAttachmentPreviewDataUrl,
  coerceTaskClipboardAttachmentBuffer,
  extractTaskClipboardResidualText,
  inferTaskClipboardAttachmentMimeType,
  isSupportedImageInputMimeType,
  readTaskClipboardAttachmentsFromClipboard,
  readTaskClipboardFileReferencesFromClipboard,
  resolveTaskClipboardFilePath,
  type TaskClipboardAttachmentPayload,
} from './taskClipboard.js';
import { type BrowserHost, browserPartition, createBrowserHost } from './browserHost.js';
import { BrowserPasswordStore } from './browserPasswords.js';
import { createBrowserTranslationClient } from './browserTranslationClient.js';
import { computerBackgroundLaunchSwitch, type ComputerHost, computerTargetDisplaySwitch, createComputerHost } from './computerHost.js';
import { createNativeAutomationHost } from './nativeAutomationHost.js';
import { createExternalBrowserHost, type ExternalBrowserHost } from './externalBrowserHost.js';
import { RetiredNativeRuntimeCleanup } from './retiredNativeRuntimeCleanup.js';
import {
  type ConversationResourceRequest,
  listConversationResourceOpenTargets,
  listWorkingDirectoryOpenTargets,
  loadConversationSourceBlame,
  openConversationResource,
  resolveConversationClipboardFile,
  type OpenConversationResourceRequest,
  openConversationWorkingDirectory,
  openTurnChangeFile,
  type OpenTurnChangeFileRequest,
} from './conversationResourceOpen.js';
import {
  type ConversationInputResourceBroker,
  type ConversationInputResourceSource,
  type ConversationResourceCommandResult,
  type ConversationResourcePayload,
  createConversationInputResourceBroker,
  readOrCreateConversationAttachmentGrantSecret,
} from './conversationInputResources.js';
import { cleanupStaleReleaseBackups, createReleaseUpdateService, readDesktopReleaseUpdateStatus, type ReleaseUpdateService } from './releaseUpdateService.js';
import { completeWindowsReleaseInstall } from './windowsReleaseInstaller.js';
import { publishFile, windowsSecurityRequestAsync } from '@zeus/storage/platform-security';
import { businessProcessEnvironment, codexRemoteControlBootstrapTimeoutMs, normalizeModelConnectionIcon, runWindowsRuntimeHelper } from '@zeus/ai-runtime';
import { createReleaseUpdateController, type ReleaseUpdateController, type ReleaseUpdateIndicatorState } from './releaseUpdateController.js';
import { type AutomaticUpdateScheduler, createAutomaticUpdateScheduler, isAutomaticCodexUpdateTarget, type ReserveAutomaticCodexUpdate } from './automaticUpdateScheduler.js';
import { createZeusDataLayout, type ZeusDataLayout } from '@zeus/local-server/zeus-data-layout';
import { optimizeIngestedMediaBuffer, optimizeIngestedMediaFile } from '@zeus/local-server/model-media-optimization';
import { closeNetworkProxyRuntime, createInputSuggestionDiagnosticLog, createPlatformSecretStore, readUnifiedConversationStoreMigrationStatus } from '@zeus/local-server';
import { getFileBlame, type GitDiffSummary, parseGitUnifiedDiff } from '@zeus/git-core';
import { applyDesktopNetworkProxy, checkNetworkProxyConnection, parseDesktopNetworkProxyAddress } from './networkProxy.js';
import { prepareZeusDataRoot } from './zeusDataMigration.js';
import { loadDesktopReadOnlyValidationDescriptor, readOnlyValidationManifestEnvironmentName, readPackagedDesktopApplicationId, resolveDesktopTestDataRoot, verifyDesktopReadOnlyValidationDescriptor } from './readOnlyValidationManifest.js';
import { installReadOnlyValidationIpcFence } from './readOnlyValidationIpcFence.js';
import { ProjectSourceWorkspaceService } from './projectSourceWorkspace.js';
import { ProjectSourcePreviewService } from './projectSourcePreview.js';
import { type ProjectGitProjectIdentity, ProjectGitWorkbenchService } from './projectGitWorkbench.js';
import { configureProjectGitAuthentication } from './projectGitAuthentication.js';
import { resolveDesktopKeychainService } from './secretServiceIdentity.js';
import { createSystemMainCommandEnvelope, type MainCommandExecutionContext, MainCommandLedger, type MainCommandRequest } from './mainCommandLedger.js';
import { StorageRecoveryRestartCoordinator } from './storageRecoveryRestartCoordinator.js';
import { assertTestDataRootIsolation } from './testDataRootIsolation.js';
import { expectedBundleIdForDataRootProfile, readAndVerifyZeusDataRootIdentity, zeusDataRootHostIdentity, type ZeusDataRootIdentityMarker, type ZeusDataRootProfile } from './dataRootIdentity.js';

/** 读取真实资源包属性，避免 Electron 将 asar 虚拟目录的缓存当成磁盘事实。 */
const resourceFileSystem = createRequire(import.meta.url)('original-fs') as typeof import('node:fs');
/** 启动时固定资源包身份，运行期间禁止混用替换后的网页与旧进程。 */
const startupResourceIdentity = app.isPackaged ? readPackagedResourceIdentity() : null;
/** Computer Use 的后台启动意图覆盖完整首次启动周期，初始化后的二次展示也不能抢前台。 */
let pendingComputerUseBackgroundLaunch = process.env.ZEUS_COMPUTER_BACKGROUND_LAUNCH === '1' || app.commandLine.hasSwitch(computerBackgroundLaunchSwitch);
/** CUA 启动参数在构造首个窗口前生效，不能先在主屏显示再搬走。 */
const computerUseTargetDisplayId = process.env.ZEUS_COMPUTER_TARGET_DISPLAY_ID ?? app.commandLine.getSwitchValue(computerTargetDisplaySwitch);
delete process.env.ZEUS_COMPUTER_BACKGROUND_LAUNCH;
delete process.env.ZEUS_COMPUTER_TARGET_DISPLAY_ID;
let mainWindow: BrowserWindow | undefined;
const windows = new Set<BrowserWindow>();
/** 独立故障监控不依赖任何业务窗口的 Renderer。 */
let desktopFaultMonitor: ReturnType<typeof startFaultMonitor> | undefined;
let tray: Tray | undefined;
let menuBarUsageWindow: BrowserWindow | undefined;
/** 当前浮窗的托盘锚点与内容测量高度，单位为逻辑像素。 */
const menuBarUsageLayout: { anchor?: MenuBarUsageClickAnchor; contentHeight?: number } = {};
let menuBarUsageWindowBlurTimer: ReturnType<typeof setTimeout> | undefined;
/** 费用明细使用独立透明窗口，避免改变菜单栏主体的原生边界。 */
let menuBarUsageCostDetailWindow: BrowserWindow | undefined;
/** 当前费用明细及其屏幕锚点，由受信任的菜单栏窗口提供。 */
let menuBarUsageCostDetailPayload: MenuBarUsageCostDetailPayload | undefined;
/** 指针跨越两个原生窗口时共用延迟关闭计时器。 */
let menuBarUsageCostDetailHideTimer: ReturnType<typeof setTimeout> | undefined;
/** 任务与会话交付复用同一种原生窗口，分别按真实范围定位已有实例。 */
const taskGitDeliveryWindows = new Map<string, BrowserWindow>();
/** 接纳前保留 Renderer，接纳成功后释放已消费的交付现场。 */
const taskGitDeliverySubmissions = new Map<number, 'pending' | 'accepted'>();
/** 只保留当前会话一个尚未显示的预热窗口，切换范围时释放旧预热。 */
let preloadedTaskGitDeliveryWindow: BrowserWindow | undefined;
/** 复用最近关闭的可用窗口，避免每个交付范围都长期保留 Renderer。 */
let parkedTaskGitDeliveryWindow: BrowserWindow | undefined;
/** 显隐、首帧与退出都通过同一原生窗体状态处理。 */
const taskGitDeliveryPresentations = new WeakMap<BrowserWindow, ReturnType<typeof createGitDeliveryWindowPresentation>>();
/** 迟到的预热请求不能替换用户后来打开或准备的范围。 */
let taskGitDeliveryPreloadGeneration = 0;
/** 真实打开请求到首个可读帧的起点；预热不产生打开耗时样本。 */
const taskGitDeliveryFirstFrames = new Map<number, { startedAt: number; mode: 'cold' | 'preloaded' | 'reused' }>();
const projectGitDiffWindows = new Set<BrowserWindow>();
/** 推送差异只保存窗口私有展示快照，不把文件路径当作读取授权。 */
const projectGitDiffSnapshots = new Map<number, { filePath: string; diff: GitDiffSummary }>();
/** 窗口归属由 Main 创建时固定，Renderer 不能切换到另一项目。 */
const taskGitDeliveryTargetByWindowId = new Map<number, GitDeliveryWindowTarget>();
/** 预热窗口独立保留所属会话工作区，不覆盖其他已打开交付窗口的定位。 */
const taskGitDeliveryPreloadedContexts = new Map<number, TaskGitDeliveryCurrentContext>();
/** 每次真实呈现递增序号，供预热转显示与停泊唤回触发后台静默校准。 */
const taskGitDeliveryRevealSequences = new Map<number, number>();
const mainWindowTaskGitContexts = new Map<number, TaskGitDeliveryCurrentContext>();
type SessionContextKind = 'browser' | 'subagents' | 'plan' | 'source' | 'turn_diff' | 'question' | 'none';
/** 终端焦点独立于右侧工作面，离开终端不能清除浏览器或审阅的焦点归属。 */
const terminalActivityByWindow = new Map<number, boolean>();
/** 原生关闭操作冻结当前面板的会话身份，嵌套面板不能同时响应。 */
const sessionContextActivityByWindow = new Map<number, { active: boolean; kind: SessionContextKind; ownerConversationId?: string }>();
const appCloseLayerActivityByWindow = new Map<number, boolean>();
let currentTaskGitDeliveryContext: TaskGitDeliveryCurrentContext = { taskId: null, workspaceId: null };
let menuBarUsageMenu: Menu | undefined;
let localServerRuntime: DesktopLocalServerRuntime | undefined;
/** 退出时等待尚在建立的 Core 连接，避免初始化完成后留下新的后台进程。 */
let localServerStartup: Promise<DesktopLocalServerRuntime> | undefined;
/** 退出清理开始后取消尚未完成的 Core 创建和发现。 */
const desktopShutdown = new AbortController();
/** 界面日志由 Main 单独拥有，避免与 Core 同时轮转同一文件。 */
let inputSuggestionUiDiagnostics: ReturnType<typeof createInputSuggestionDiagnosticLog> | undefined;
let resolveRendererRuntimeReady!: (runtime: DesktopLocalServerRuntime) => void;
let rejectRendererRuntimeReady!: (error: unknown) => void;
const rendererRuntimeReady = new Promise<DesktopLocalServerRuntime>((resolve, reject) => {
  resolveRendererRuntimeReady = resolve;
  rejectRendererRuntimeReady = reject;
});
// 启动失败会由统一致命错误流程退出；提前挂接拒绝处理，避免没有 Renderer 等待时产生未处理拒绝。
void rendererRuntimeReady.catch(() => undefined);
let executionHostMaintenance: ExecutionHostMaintenanceStatus | null = null;
let resolveRendererStartupDisposition!: () => void;
let rejectRendererStartupDisposition!: (error: unknown) => void;
const rendererStartupDisposition = new Promise<void>((resolve, reject) => {
  resolveRendererStartupDisposition = resolve;
  rejectRendererStartupDisposition = reject;
});
void rendererStartupDisposition.catch(() => undefined);
let releaseUpdateService: ReleaseUpdateService | undefined;
/** 打包版使用的安装包更新窗口与调度入口。 */
let releaseUpdateController: ReleaseUpdateController | undefined;
let automaticUpdateScheduler: AutomaticUpdateScheduler | undefined;
let automaticUpdateIndicatorState: ReleaseUpdateIndicatorState | undefined;
let browserHost: BrowserHost | undefined;
let computerHost: ComputerHost | undefined;
let externalBrowserHost: ExternalBrowserHost | undefined;
let conversationInputResources: ConversationInputResourceBroker | undefined;
let systemNotificationBridge: SystemNotificationBridge | undefined;
/** 系统通知只传递目标身份，会话由工作台按现状加载。 */
type ConversationNotificationTarget = { projectId: string; conversationId: string };
/** 工作台订阅后才可接收通知，页面加载完成与订阅完成是不同的状态。 */
const conversationNotificationReady = new WeakSet<BrowserWindow>();
/** 窗口启动期间保留最新一次打开意图。 */
const pendingConversationNotifications = new WeakMap<BrowserWindow, ConversationNotificationTarget>();
let zeusDataRootPath: string | undefined;
let zeusDataLayout: ZeusDataLayout | undefined;
let zeusDataRootIdentity: ZeusDataRootIdentityMarker | undefined;
let dataRootPreparationError: unknown;
let readOnlyValidationDescriptor: ReadOnlyValidationDescriptor | undefined;
/** 只读验收副本销毁助手每个应用进程只能启动一次。 */
let readOnlyValidationCleanupScheduled = false;
let projectSourceWorkspace: ProjectSourceWorkspaceService | undefined;
/** 效果预览沿用同一项目根解析，草稿授权只存活于发起窗口。 */
const projectSourcePreviews = new ProjectSourcePreviewService({ loadProjectRoot: loadProjectRootForSourceWorkspace });
/** 主窗口可持有多个受信工作树，草稿保存期间不撤销旧目录授权。 */
const fileSourceWorkspaces = new Map<
  BrowserWindow,
  {
    workspaces: Map<string, FilePreviewSourceWorkspace>;
    service: ProjectSourceWorkspaceService;
    previews: ProjectSourcePreviewService;
    loadRoot(projectId: string): Promise<string>;
  }
>();
/** 每个预览窗口只登记一次关闭清理。 */
const sourcePreviewOwners = new Set<number>();
let projectGitWorkbench: ProjectGitWorkbenchService | undefined;
let mainCommandLedger: MainCommandLedger | undefined;
let fatalStartup = false;
/** 外部浏览器独立就绪，首页不等待连接扩展。 */
let externalBrowserReady: Promise<void> = Promise.resolve();
/** 更新初始化与退出清理共用同一完成信号。 */
let auxiliaryServicesReady: Promise<void> = Promise.resolve();
/** Main 只校验自己使用的字段，其余设置原样交给 Renderer 的既有边界。 */
type StartupSettingsSnapshot = Partial<MainAppShellSettings> & { appearance?: unknown; [key: string]: unknown };
/** 冷启动单次复用的完整设置快照，首个窗口消费或发生变更/重启时立即清零。 */
let startupSettings: Promise<StartupSettingsSnapshot | null> | undefined;
/** 主进程启动计时起点。 */
const applicationStartupStartedAt = performance.now();
/** 串行追加本进程的少量启动事件，保持阶段顺序并避免诊断写入阻塞窗口加载。 */
let startupDiagnosticWrites: Promise<void> = Promise.resolve();
/** 启动日志始终保存到已确认的数据根；控制台计时仍由开发开关控制。 */
function traceApplicationStartup(stage: string, detail?: string, windowId?: number): void {
  /** 全部阶段共用进程内单调时钟，不受系统时间调整影响。 */
  const elapsedMs = Math.round(performance.now() - applicationStartupStartedAt);
  if (process.env.ZEUS_STARTUP_TIMING === '1') console.info(`[Zeus app startup] ${stage} ${elapsedMs}ms`);
  if (readOnlyValidationDescriptor) return;
  /** 数据根尚未核验时不写诊断；已确认准备失败才使用 Electron 的日志目录。 */
  const logDirectory = zeusDataLayout?.localLogs ?? (dataRootPreparationError !== undefined ? app.getPath('logs') : undefined);
  if (!logDirectory) return;
  /** 只记录阶段与宿主、窗口身份；错误说明由调用方先脱敏。 */
  const record = {
    timestamp: new Date().toISOString(),
    event: `desktop.${stage}`,
    platform: process.platform,
    arch: process.arch,
    appVersion: app.getVersion(),
    mainPid: process.pid,
    elapsedMs,
    ...(windowId !== undefined ? { windowId } : {}),
    ...(detail ? { detail } : {}),
  };
  startupDiagnosticWrites = startupDiagnosticWrites
    .then(async () => {
      await mkdir(logDirectory, { recursive: true });
      await appendFile(join(logDirectory, 'desktop-startup.log'), `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
    })
    .catch((error: unknown) => console.warn('Zeus 无法保存启动诊断。', error));
}

function activeMainCommandLedger(): MainCommandLedger {
  if (readOnlyValidationDescriptor) {
    throw Object.assign(new Error('只读验证模式禁止创建 Main Command ledger。'), {
      code: 'ZEUS_READ_ONLY_VALIDATION_CAPABILITY_BLOCKED',
      statusCode: 503,
    });
  }
  mainCommandLedger ??= new MainCommandLedger({ root: join(activeZeusDataLayout().root, 'main-command-ledger-v1') });
  return mainCommandLedger;
}
traceApplicationStartup('main_module_loaded');

/** 附件的明确失败作为业务回执保存，不能与进程中断或回执丢失混为一谈。 */
async function executeConversationResourceImport(
  broker: ConversationInputResourceBroker,
  request: MainCommandRequest,
  commandType: string,
  operation: (body: unknown, command: MainCommandExecutionContext) => Promise<Extract<ConversationResourceCommandResult, { ok: true }>['value']>,
): Promise<Extract<ConversationResourceCommandResult, { ok: true }>['value']> {
  /** 只有结果保存失败才交由通用账本判定未知；已返回的文件错误有明确失败回执。 */
  const result = await activeMainCommandLedger().execute<unknown, ConversationResourceCommandResult>(request, commandType, async (body, command) => {
    /** 文件导入完成与结果记录使用相同命令身份。 */
    let outcome: ConversationResourceCommandResult;
    try {
      outcome = { ok: true, value: await operation(body, command) };
    } catch (error) {
      return { ok: false, error: userFacingErrorCause(error).message };
    }
    await broker.recordResult(command, outcome);
    return outcome;
  });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** 共用附件按钮通过系统菜单明确区分固定副本和实时文件引用。 */
function chooseConversationResourceMode(window: BrowserWindow): Promise<'copy' | 'reference_file' | 'reference_directory' | null> {
  return new Promise((resolveMode) => {
    /** 菜单关闭但未选择时按取消处理。 */
    let selected: 'copy' | 'reference_file' | 'reference_directory' | null = null;
    /** 使用现有系统菜单能力，两端均支持键盘选择和退出。 */
    const menu = Menu.buildFromTemplate([
      {
        label: nativeText('添加附件副本', 'Add attachment copy'),
        click: () => {
          selected = 'copy';
        },
      },
      {
        label: nativeText('引用项目文件', 'Reference project file'),
        click: () => {
          selected = 'reference_file';
        },
      },
      {
        label: nativeText('引用项目目录', 'Reference project folder'),
        click: () => {
          selected = 'reference_directory';
        },
      },
    ]);
    menu.popup({ window, callback: () => resolveMode(selected) });
  });
}

let appShellSettings: MainAppShellSettings = {
  appLanguage: 'zh-CN',
  webviewDebugEnabled: false,
  multiWindowEnabled: true,
  backgroundModeEnabled: true,
  desktopNotificationsEnabled: true,
  openAtLoginEnabled: false,
};
const manualWindowDragStates = new Map<number, { pointerX: number; pointerY: number; windowX: number; windowY: number }>();
const taskTableLayoutDirtyWindowIds = new Set<number>();
const unsavedChangeKeysByWindow = new Map<number, Set<string>>();
const sensitiveRequestDraftIdsByWindow = new Map<number, Set<string>>();
const taskTableLayoutCloseApprovedWindowIds = new Set<number>();
const pendingTaskTableLayoutWindowCloseIds = new Set<number>();
const projectSourceWatchers = new Map<number, { projectId: string; watcher: FSWatcher }>();
let taskTableLayoutQuitPending = false;
let taskTableLayoutQuitApproved = false;
let upgradeHandoffRequested = false;
/** 记录本次升级确认阶段是否已成功停止活动工作，避免关闭 Core 时重复发 stop-active。 */
let upgradeStopActiveCompleted = false;
let fullRestartRequested = false;
let fullRestartRelaunchScheduled = false;
/** 升级接力必须保留取消通道，直到安装器确认取消或全部资源完成退出。 */
let pendingUpgradeHandoff: {
  /** 用户确认后才允许准备安装。 */
  activate: () => void | Promise<void>;
  /** Windows 安装器完成持久取消并退出后才返回。 */
  cancel?: () => Promise<void>;
  /** 取消未确认时，后续退出只能继续等待取消，不能重新激活安装。 */
  cancellationRequested: boolean;
  /** 更新窗口可能已关闭，同一取消失败只在主程序提示一次。 */
  cancellationErrorShown: boolean;
  /** 安装调用等待本次退出或取消的最终确认。 */
  result: Promise<boolean>;
  /** 只在确定退出或取消后完成安装调用。 */
  resolve: (accepted: boolean) => void;
  /** 取消结果未知时向界面报告失败，同时保留退出阻断。 */
  reject: (error: unknown) => void;
} | null = null;

/** 所有“重新启动”入口都必须经过 before-quit，完整关闭 Core 和子进程。 */
function requestFullAppRestart(): void {
  fullRestartRequested = true;
  taskTableLayoutQuitApproved = true;
  app.quit();
}

/**
 * Electron 的 app.relaunch() 在 Main 启动早期失败时可能只退出旧进程而没有拉起新进程。
 * 独立小进程等待当前 Main 真正退出后，再用当前可执行文件、参数和环境精确重启；
 * 这样新 Main 不会在旧单实例锁尚未释放时被误判为“第二实例”而退出。
 */
function scheduleExactAppRelaunchAfterCurrentProcessExit(): void {
  if (fullRestartRelaunchScheduled) return;
  fullRestartRelaunchScheduled = true;
  // Windows 使用 Electron 的原生重启接力，不能依赖系统不存在的 POSIX shell。
  if (process.platform === 'win32') {
    app.relaunch({ execPath: process.execPath, args: process.argv.slice(1) });
    return;
  }
  const relauncher = spawn(
    '/bin/sh',
    [
      '-c',
      'old_pid="$1"; shift; attempts=0; while kill -0 "$old_pid" 2>/dev/null && [ "$attempts" -lt 600 ]; do sleep 0.1; attempts=$((attempts + 1)); done; kill -0 "$old_pid" 2>/dev/null && exit 1; exec "$@"',
      'zeus-relaunch',
      String(process.pid),
      process.execPath,
      ...process.argv.slice(1),
    ],
    {
      detached: true,
      env: process.env,
      stdio: 'ignore',
    },
  );
  relauncher.unref();
}

/** 所有安装入口共用未保存内容检查，安装和退出前均保留用户数据。 */
function assertUpdateCanInstall(): void {
  if (taskTableLayoutDirtyWindowIds.size > 0 || [...unsavedChangeKeysByWindow.values()].some((keys) => keys.size > 0)) {
    throw new Error('请先保存或放弃尚未保存的界面更改，再安装更新。');
  }
  if ([...sensitiveRequestDraftIdsByWindow.values()].some((requestIds) => requestIds.size > 0)) {
    throw new Error('存在尚未提交的敏感回答。请先提交或清空敏感内容，再安装更新。');
  }
}

/** 升级接力先登记退出意图，等待旧运行环境关闭。 */
function requestUpgradeHandoffQuit(activate: () => void | Promise<void>, cancel?: () => Promise<void>): Promise<boolean> {
  assertUpdateCanInstall();
  if (pendingUpgradeHandoff) throw new Error('另一次更新退出尚未完成，请等待其结果。');
  if (process.platform === 'win32' && !cancel) throw new Error('Windows 更新缺少安装器取消通道。');
  let resolveDecision: (accepted: boolean) => void = () => undefined;
  /** 失败通知不清除待确认安装器的状态。 */
  let rejectDecision: (error: unknown) => void = () => undefined;
  const result = new Promise<boolean>((resolve, reject) => {
    resolveDecision = resolve;
    rejectDecision = reject;
  });
  pendingUpgradeHandoff = { activate, cancel, cancellationRequested: false, cancellationErrorShown: false, result, resolve: resolveDecision, reject: rejectDecision };
  upgradeHandoffRequested = true;
  taskTableLayoutQuitApproved = true;
  setImmediate(() => app.quit());
  return result;
}

const storageRecoveryRestart = new StorageRecoveryRestartCoordinator();
const execFile = promisify(execFileCallback);
const savedDisplayAvailabilityTimeoutMs = 2_000;
const testDistributionName = 'Zeus Test';
const developmentDistributionName = 'Zeus Dev';
/** 菜单栏主体保持固定宽度，高度按内容收缩；额度较多时最多占用此高度。 */
const menuBarUsageWindowSize = { width: 360, height: 640 } as const;
/** 费用明细内容宽度最多 640px，原生测量窗口另含四周 8px 透明阴影留白。 */
const menuBarUsageCostDetailMaximumWindowWidth = 656;
const menuBarUsageWindowGap = 6;
const menuBarUsageWindowBlurDelayMs = 150;
/** 两个原生窗口之间允许指针跨越的延迟。 */
const menuBarUsageCostDetailHideDelayMs = 150;

type MenuBarUsageClickAnchor = {
  bounds: Electron.Rectangle;
  position: Electron.Point;
};

/** 菜单栏 Renderer 交给独立指标明细窗口的可序列化展示数据。 */
type MenuBarUsageCostDetailPayload = {
  id: string;
  label: string;
  language: 'zh-CN' | 'en-US';
  appearance: 'light' | 'dark' | 'system';
  /** 明细类型决定 Renderer 使用费用表或模型速率表。 */
  kind: 'cost' | 'output-rate';
  entries: unknown[];
  anchor: Electron.Point;
  pinned: boolean;
  /** 明确传递 Codex 订阅的等价费用口径，独立明细窗口不猜测标题语义。 */
  equivalentCost: boolean;
  /** 当前周期的用量和计价缺项说明。 */
  coverageNote?: string;
  /** 模型用量表的供应商身份及可选本地图标。 */
  provider?: import('@zeus/shared').UsageModelProviderAppearance;
};

/** 托盘所在屏幕、锚点来源和计算后的原生窗口边界。 */
type MenuBarUsageWindowPlacement = {
  anchorSource: 'bounds' | 'position';
  display: Electron.Display;
  bounds: Electron.Rectangle;
};
const taskGitDeliveryMinimumSize = { width: 560, height: 420 } as const;
const automaticUpdateIntervalMs = 60 * 60_000;
const automaticUpdateInitialDelayMs = 15_000;

interface TaskGitDeliveryCurrentContext {
  taskId: string | null;
  workspaceId: string | null;
}

/** 原生交付窗口接受真实任务、项目、项目会话或单仓范围，不能伪造任务或会话身份。 */
type GitDeliveryWindowTarget =
  | { taskId: string; projectId?: never; conversationId?: never; repositoryId?: never; pathPrefix?: never }
  | { taskId?: never; projectId: string; conversationId?: never; repositoryId?: never; pathPrefix?: never }
  | { taskId?: never; projectId: string; conversationId: string; repositoryId?: never; pathPrefix?: never }
  | { taskId?: never; projectId: string; conversationId?: never; repositoryId: string; pathPrefix?: string };

/** macOS 以应用是否活跃为准；其他平台退化为是否存在聚焦窗口。 */
function isZeusApplicationForeground(): boolean {
  if (process.platform === 'darwin') return app.isActive();
  return BrowserWindow.getAllWindows().some((window) => !window.isDestroyed() && window.isFocused());
}

/** 已读还要求当前 Renderer 所属窗口本身就是 Zeus 的前台窗口。 */
function isRequestingWindowForeground(window: BrowserWindow | null): boolean {
  return Boolean(window && !window.isDestroyed() && isZeusApplicationForeground() && window.isFocused());
}

function isTestDistribution(): boolean {
  if (!app.isPackaged) return false;
  const executablePath = process.execPath;
  return basename(executablePath, extname(executablePath)) === testDistributionName;
}

function desktopDisplayName(): string {
  return isTestDistribution() ? testDistributionName : app.isPackaged ? 'Zeus' : developmentDistributionName;
}

/** 退出清理时撤下侧栏入口，并忽略在途检查的后续更新。 */
function broadcastAutomaticUpdateIndicator(state: ReleaseUpdateIndicatorState | null): void {
  if (state && desktopShutdown.signal.aborted) return;
  automaticUpdateIndicatorState = state ? { ...state } : undefined;
  for (const window of windows) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue;
    window.webContents.send('zeus:automatic-update-indicator:changed', automaticUpdateIndicatorState ?? null);
  }
}

function automaticUpdateTiming(defaultValue: number, environmentName: 'ZEUS_AUTO_UPDATE_INTERVAL_MS' | 'ZEUS_AUTO_UPDATE_INITIAL_DELAY_MS', allowTestOverride: boolean): number {
  if (!allowTestOverride) return defaultValue;
  const value = Number(process.env[environmentName]);
  return Number.isSafeInteger(value) && value >= 250 ? value : defaultValue;
}

function handleAutomaticUpdateResume(): void {
  automaticUpdateScheduler?.checkIfDue();
}

/** 后台仅自动更新 Zeus 管理的 Codex，活动任务和授权由既有维护门禁安全排空。 */
async function updateCodexAutomatically(reserveUpdate: ReserveAutomaticCodexUpdate): Promise<void> {
  /** 固定本轮服务身份，检查期间宿主更换时不向另一实例提交安装。 */
  const runtime = localServerRuntime;
  if (!runtime || isZeusApplicationForeground()) return;
  /** Detached Core 可能刚完成切换，发送前刷新最新地址和令牌。 */
  const config = await runtime.refreshConfig();
  /** 检测始终走只读入口，同时向已打开的设置页发布版本提示。 */
  const response = await fetch(`${config.baseUrl}/api/runtime/adapters/codex/update`, {
    headers: { authorization: `Bearer ${config.apiToken}` },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Codex 后台更新检查失败（HTTP ${response.status}）。`);
  }
  /** HTTP 返回值逐项核对；外部安装和不可更新状态绝不接续安装。 */
  const checked = (await response.json()) as { status?: unknown; managedInstallation?: unknown; latestVersion?: unknown; adapter?: { resolvedCommandPath?: unknown } } | null;
  if (checked?.status !== 'available' || checked.managedInstallation !== true) return;
  /** 目标版本在本轮检查后冻结，服务端在排队前后继续重验。 */
  const target = { commandPath: checked.adapter?.resolvedCommandPath, targetVersion: checked.latestVersion };
  if (!isAutomaticCodexUpdateTarget(target)) throw new Error('Codex 后台更新检查未返回有效的程序路径或目标版本。');
  /** 与手动安装使用完全相同的请求内容，空输入不能触发更新。 */
  const input = { targetVersion: target.targetVersion };
  /** 每个安装意图使用独立身份；发起后由持久化防重记录禁止自动重发。 */
  const operationIdentity = `automatic_codex_update_${randomUUID()}`;
  /** 安装命令沿用设置页的作用域、规范摘要和服务端持久化回执。 */
  const body = JSON.stringify({
    command: {
      schemaGeneration: commandEnvelopeSchemaGeneration,
      commandId: `command_settings_${randomUUID()}`,
      commandType: 'settings.codex_runtime.update',
      actor: { kind: 'local_api', id: 'zeus-desktop-automatic-update' },
      scope: { kind: 'settings', id: 'codex-runtime-update' },
      expectedRevision: null,
      idempotencyKey: `settings.codex_runtime.update:${operationIdentity}`,
      issuedAt: new Date().toISOString(),
      payload: { operationIdentity, inputSha256: createHash('sha256').update(canonicalCommandInputJson(input)).digest('hex') },
    },
    input,
  });
  /** 公网检查期间服务地址可能变化，冻结命令后再次获取当前连接。 */
  const updateConfig = await runtime.refreshConfig();
  if (!(await reserveUpdate(target, () => localServerRuntime === runtime && !isZeusApplicationForeground()))) return;
  /** 门禁已确认记录落盘且仍在后台；不增加超时重发或另一条安装链。 */
  const updated = await fetch(`${updateConfig.baseUrl}/api/runtime/adapters/codex/update`, {
    method: 'POST',
    headers: { authorization: `Bearer ${updateConfig.apiToken}`, 'content-type': 'application/json' },
    body,
  });
  await updated.body?.cancel();
  if (!updated.ok) throw new Error(`Codex 后台安装未完成（HTTP ${updated.status}），请在设置中检查。`);
}

/**
 * 移除 Chromium Safe Storage 对 macOS 钥匙串的读取申请。
 * 用户已明确要求 Zeus 不再弹出 `@zeus/desktop Safe Storage` 授权框；
 * 代价是 Chromium profile 内依赖系统钥匙串加密的浏览器态会降级为 mock keychain。
 */
function disableChromiumSafeStorageKeychainPrompt(): void {
  if (process.platform !== 'darwin') return;
  app.commandLine.appendSwitch('use-mock-keychain');
}

disableChromiumSafeStorageKeychainPrompt();

function applyExplicitUserDataDirectory(): void {
  // Electron 源码宿主默认继承 Electron.app 的名称；启动准备阶段先覆盖，避免 Dock、菜单与正式 Zeus 混淆。
  app.setName(desktopDisplayName());

  const configured = process.env.ZEUS_USER_DATA_DIR?.trim();
  readOnlyValidationDescriptor = loadDesktopReadOnlyValidationDescriptor({
    manifestPath: process.env[readOnlyValidationManifestEnvironmentName],
    packaged: app.isPackaged,
    executablePath: process.execPath,
  });
  if (readOnlyValidationDescriptor) {
    if (!configured || resolve(configured) !== readOnlyValidationDescriptor.validationRoot) {
      throw Object.assign(new Error('只读验证要求 ZEUS_USER_DATA_DIR 与 manifest 的 validationRoot 完全一致。'), {
        code: 'ZEUS_READ_ONLY_VALIDATION_ROOT_MISMATCH',
        failClosed: true as const,
      });
    }
    applyReadOnlyValidationDataRoot(readOnlyValidationDescriptor);
    return;
  }
  if (configured) {
    const configuredRoot = isTestDistribution() ? assertTestDataRootIsolation({ requestedRoot: resolve(configured), homeDirectory: homedir(), appDataDirectory: app.getPath('appData') }) : resolve(configured);
    applyPreparedDataRoot(configuredRoot, [], knownProductionDataRoots());
    return;
  }

  const profileName = activeDataRootProfile();
  /** Test 与验收 manifest 共用同一个绝对根解析器，home 只拼接一次。 */
  const target = profileName === 'test' ? resolveDesktopTestDataRoot(process.execPath) : join(homedir(), profileName === 'production' ? '.zeus' : '.zeus-development');
  const legacyCandidates = profileName === 'production' ? [join(app.getPath('appData'), '@zeus', 'desktop'), join(app.getPath('appData'), desktopDisplayName())].filter((path, index, paths) => paths.indexOf(path) === index) : [];
  const targetInitialized = profileName === 'production' ? existsSync(join(target, 'data', 'zeus.db')) || existsSync(join(target, 'zeus.db')) || existsSync(join(target, 'zeus.config.json')) : existsSync(target);
  const legacy = legacyCandidates.find((path) => existsSync(join(path, 'zeus.db')) || existsSync(join(path, 'zeus.config.json')));
  if (app.isPackaged && !targetInitialized && legacy) {
    // 跨根目录的原始递归复制无法与 WAL 写入、平铺/分层宿主身份及控制凭据做原子仲裁。
    // 兼容发布先继续使用唯一旧根；后续只允许显式维护流程通过 SQLite Backup API
    // 生成一致候选库、校验资产清单后再切换，启动链不再拷贝活动数据或 runtime token。
    applyPreparedDataRoot(legacy, [], [target, ...legacyCandidates]);
    return;
  }
  applyPreparedDataRoot(target, legacyCandidates, [target, ...legacyCandidates]);
}

function applyReadOnlyValidationDataRoot(descriptor: ReadOnlyValidationDescriptor): void {
  const layout = createZeusDataLayout(descriptor.validationRoot);
  if (layout.database !== descriptor.database.path) throw new Error('只读验证 manifest 与 Zeus 分层数据路径不一致。');
  const keychainService = resolveDesktopKeychainService({ profile: 'test', dataRootPath: layout.root });
  zeusDataRootIdentity = readAndVerifyZeusDataRootIdentity(layout.root, {
    profile: 'test',
    bundleId: expectedBundleIdForDataRootProfile('test'),
    keychainService,
  });
  zeusDataRootPath = layout.root;
  zeusDataLayout = layout;
  // 不调用 prepareZeusDataRoot：验证进程禁止迁移、chmod、复制或创建正式数据目录。
  app.setPath('userData', layout.electronUserData);
}

/** 主进程退出后由独立 Node 助手删除整个 validationRoot，避免 Chromium 仍占用 profile 文件。 */
async function scheduleReadOnlyValidationCleanup(descriptor: ReadOnlyValidationDescriptor): Promise<void> {
  if (readOnlyValidationCleanupScheduled) return;
  const workerPath = fileURLToPath(new URL('./readOnlyValidationCleanupWorker.js', import.meta.url));
  const child = spawn(process.execPath, [workerPath, descriptor.validationRoot, String(process.pid), descriptor.manifestHash], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  await new Promise<void>((resolveSpawn, rejectSpawn) => {
    child.once('spawn', resolveSpawn);
    child.once('error', rejectSpawn);
  });
  child.unref();
  readOnlyValidationCleanupScheduled = true;
}

function applyPreparedDataRoot(root: string, legacyRoots: readonly string[] = [], knownProductionAdoptionRoots: readonly string[] = []): void {
  const profile = activeDataRootProfile();
  const keychainService = resolveDesktopKeychainService({ profile, dataRootPath: root });
  /** 源码启动已经明确选择该根，可在无活动 Host 时为旧开发目录补发身份；打包身份不进入此分支。 */
  const knownDevelopmentAdoptionRoots = profile === 'development' ? [root] : [];
  const preparation = prepareZeusDataRoot(root, legacyRoots, {
    profile,
    bundleId: expectedBundleIdForDataRootProfile(profile),
    keychainService,
    knownProductionAdoptionRoots,
    knownDevelopmentAdoptionRoots,
  });
  zeusDataRootPath = preparation.layout.root;
  zeusDataLayout = preparation.layout;
  zeusDataRootIdentity = preparation.rootIdentity;
  app.setPath('userData', preparation.layout.electronUserData);
}

function activeZeusDataLayout(): ZeusDataLayout {
  if (!zeusDataLayout || !zeusDataRootPath) throw new Error('Zeus 本机数据目录尚未准备完成。');
  return zeusDataLayout;
}

function activeDataRootIdentity(): ZeusDataRootIdentityMarker {
  if (!zeusDataRootIdentity) throw new Error('Zeus 本机数据根身份尚未准备完成。');
  return zeusDataRootIdentity;
}

function activeDataRootProfile(): ZeusDataRootProfile {
  return isTestDistribution() ? 'test' : app.isPackaged ? 'production' : 'development';
}

function knownProductionDataRoots(): string[] {
  if (activeDataRootProfile() !== 'production') return [];
  return [join(homedir(), '.zeus'), join(app.getPath('appData'), '@zeus', 'desktop'), join(app.getPath('appData'), 'Zeus')].map((path) => resolve(path));
}

/** 正式版固定复用历史 `Zeus` service；Test 只按已规范化的数据根派生隔离 service。 */
function activeDesktopKeychainService(): string {
  return resolveDesktopKeychainService({
    profile: activeDataRootIdentity().profile,
    dataRootPath: activeZeusDataLayout().root,
  });
}

// 打包验收可用隔离资料目录运行，禁止污染用户正在使用的 Zeus 数据。
traceApplicationStartup('data_root_preparation_started');
try {
  // 平台组件在数据根和凭据校验之前定位，后台宿主继承同一组随包绝对路径。
  if (process.platform === 'win32') {
    process.env.ZEUS_WINDOWS_SECURITY_HELPER = nativeDesktopHelperPath('zeus-windows-security.exe');
    process.env.ZEUS_WINDOWS_RUNTIME_HELPER = nativeDesktopHelperPath('ZeusWindowsRuntime.exe');
    if (app.isPackaged) {
      // 产品身份决定数据根，签名状态不改变正式 Zeus 身份；只读验收另行保持严格验签。
      const applicationId = readPackagedDesktopApplicationId(process.execPath, true, true);
      if (applicationId !== expectedBundleIdForDataRootProfile(activeDataRootProfile())) throw new Error('Zeus 安装包产品身份与运行环境不符。');
    }
  }
  applyExplicitUserDataDirectory();
  if (process.platform === 'win32') {
    // 隔离配置跟随已核验的数据根，正式、验收与开发互不共用授权日志。
    process.env.ZEUS_WINDOWS_SANDBOX_HOME = join(activeZeusDataLayout().executionHost, 'windows-sandbox');
    app.setAppUserModelId(expectedBundleIdForDataRootProfile(activeDataRootProfile()));
  }
  traceApplicationStartup('data_root_ready');
} catch (error) {
  dataRootPreparationError = error;
  // 数据根准备发生在 app.whenReady() 之前；这里不能把异常交给 Electron 的原生阻塞弹窗。
  // 使用一次性 Chromium profile 只承载统一“启动失败”页，绝不读写用户业务数据。
  const failureProfile = mkdtempSync(join(tmpdir(), 'zeus-startup-failure-'));
  app.setPath('userData', failureProfile);
  traceApplicationStartup('data_root_preparation_failed', sanitizeRendererRuntimeLogDetail(error instanceof Error ? error.message : String(error)));
  console.error('Zeus data root preparation failed', error);
}

function desktopRoot(): string {
  return process.env.ZEUS_DESKTOP_DIR ?? app.getAppPath();
}

/** 测试包与源码宿主优先使用开发标识图标，正式包使用产品图标。 */
function applicationIconPath(): string {
  /** 开发与测试共用图标资源，正式包不读取开发标识。 */
  const developmentIcon = join(desktopRoot(), 'assets', 'icon-dev.png');
  return (!app.isPackaged || isTestDistribution()) && existsSync(developmentIcon) ? developmentIcon : join(desktopRoot(), 'assets', 'icon.png');
}

/** 打包版由 macOS 使用包内 ICNS；源码宿主单独设置开发图标。 */
function applyApplicationVisualIdentity(): void {
  if (process.platform !== 'darwin' || app.isPackaged) return;
  /** 当前发行身份对应的图标资源路径。 */
  const iconPath = applicationIconPath();
  /** 先解码并校验图片，禁止向 Dock 写入空图标。 */
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) throw new Error(`Zeus 图标无法读取：${iconPath}`);
  /** Electron 提供的 macOS Dock 控制入口。 */
  const dock = app.dock;
  if (!dock) throw new Error('Zeus 无法访问 macOS Dock。');
  dock.setIcon(icon);
}

function nativeUpdateProgressHelperPath(): string {
  const root = desktopRoot();
  if (app.isPackaged && basename(root) === 'app.asar') return join(dirname(root), 'app.asar.unpacked', 'dist', 'native', 'ZeusUpdateProgress');
  return join(root, 'dist', 'native', 'ZeusUpdateProgress');
}

/** 原生程序始终从真实文件系统启动，按平台使用对应打包位置。 */
function nativeDesktopHelperPath(name: string): string {
  // Windows 原生资源独立打包并签名，不再从 ASAR 解包目录读取。
  if (app.isPackaged && process.platform === 'win32') return join(process.resourcesPath, 'native', name);
  const root = desktopRoot();
  if (app.isPackaged && basename(root) === 'app.asar') return join(dirname(root), 'app.asar.unpacked', 'dist', 'native', name);
  return join(root, 'dist', 'native', name);
}

/** Windows 浏览器桥共用已签名的系统组件，复制后的名称选择 Native Messaging 入口。 */
function browserNativeMessagingHelperPath(): string {
  return nativeDesktopHelperPath(process.platform === 'win32' ? 'zeus-windows-security.exe' : 'ZeusBrowserNativeHost');
}

function currentAppBundlePath(): string {
  if (process.platform === 'win32') return dirname(process.execPath);
  let candidate = resolve(process.execPath);
  while (dirname(candidate) !== candidate) {
    if (candidate.endsWith('.app')) return candidate;
    candidate = dirname(candidate);
  }
  throw new Error('Zeus 无法定位当前 App bundle。');
}

/** 默认项目根必须是实际目录；安装资源中的 ASAR 只能用于读资源，不能用作原生进程的工作目录。 */
function resolveMainProjectRoot(): string {
  // 两端打包版都使用真实资源目录，也避免 Finder 启动时把 scan-current 兜底到整机根目录。
  return process.env.ZEUS_PROJECT_ROOT ?? (app.isPackaged ? process.resourcesPath : process.cwd());
}

function mainWindowStatePath(): string {
  return join(app.getPath('userData'), 'main-window-state.json');
}

/** 开发与测试窗口直接按指定外接屏创建，无需在首次启动前写入数据根。 */
async function resolveMainWindowStateForLaunch(persisted: PersistedMainWindowState | undefined): Promise<ResolvedMainWindowState> {
  const displays = screen.getAllDisplays();
  const requestedTestDisplayId = pendingComputerUseBackgroundLaunch && computerUseTargetDisplayId ? computerUseTargetDisplayId : activeDataRootProfile() !== 'production' ? process.env.ZEUS_TEST_DISPLAY_ID : undefined;
  if (pendingComputerUseBackgroundLaunch && requestedTestDisplayId === undefined) throw new Error('Computer Use 后台启动缺少目标外接屏，拒绝在工作屏创建窗口。');
  if (requestedTestDisplayId !== undefined) {
    const placement = resolveTestDisplayPlacement({
      requestedDisplayId: requestedTestDisplayId,
      displays,
      primaryDisplayId: screen.getPrimaryDisplay().id,
      preferredSize: persisted?.bounds ?? defaultMainWindowSize,
      minimumSize: minimumMainWindowSize,
    });
    return {
      bounds: placement.bounds,
      isMaximized: false,
      isFullScreen: false,
      targetDisplayId: placement.targetDisplayId,
      matchedSavedDisplay: false,
      matchKind: 'first-launch',
    };
  }
  if (persisted && !findSavedWindowDisplay(persisted, displays)) {
    await waitForSavedWindowDisplay({
      persisted,
      getDisplays: () => screen.getAllDisplays(),
      subscribe: (listener) => {
        screen.on('display-added', listener);
        screen.on('display-metrics-changed', listener);
        return () => {
          screen.off('display-added', listener);
          screen.off('display-metrics-changed', listener);
        };
      },
      timeoutMs: savedDisplayAvailabilityTimeoutMs,
    });
  }
  return resolveMainWindowState(persisted, screen.getAllDisplays(), screen.getPrimaryDisplay());
}

/** 唤回主窗口时恢复最小化状态，并将窗口带到前台。 */
function revealMainWindow(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  app.focus({ steal: true });
}

/** Computer Use 冷启动只保留可捕获窗口；重复调用不得再次抬升已经显示的后台窗口。 */
function revealMainWindowInBackground(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  if (!window.isVisible()) window.showInactive();
}

/** macOS 再次点击 Dock/Finder 或第二个进程启动时，优先恢复已有窗口；没有窗口才新建。 */
async function revealOrCreateMainWindow(): Promise<void> {
  if (mainWindow && !mainWindow.isDestroyed()) {
    /** 初始化完成后的第二次展示仍属于同一次 Computer Use 冷启动，消费后用户操作恢复正常前置行为。 */
    const revealInBackground = pendingComputerUseBackgroundLaunch;
    pendingComputerUseBackgroundLaunch = false;
    if (revealInBackground) revealMainWindowInBackground(mainWindow);
    else revealMainWindow(mainWindow);
    return;
  }
  await createWindow();
  pendingComputerUseBackgroundLaunch = false;
}

/** 页面订阅尚未就绪时，等到通知接收方可以处理再打开目标。 */
function sendConversationNotification(window: BrowserWindow, target: ConversationNotificationTarget): void {
  if (!conversationNotificationReady.has(window)) {
    pendingConversationNotifications.set(window, target);
    return;
  }
  window.webContents.send('zeus:conversation-notification:open', target);
}

function normalizeDragPoint(point: unknown): { screenX: number; screenY: number } | undefined {
  if (!point || typeof point !== 'object') return undefined;
  const candidate = point as { screenX?: unknown; screenY?: unknown };
  if (typeof candidate.screenX !== 'number' || typeof candidate.screenY !== 'number') return undefined;
  if (!Number.isFinite(candidate.screenX) || !Number.isFinite(candidate.screenY)) return undefined;
  return { screenX: candidate.screenX, screenY: candidate.screenY };
}

function isAllowedRendererNavigation(targetUrl: string, rendererUrl: string): boolean {
  try {
    const target = new URL(targetUrl);
    const renderer = new URL(rendererUrl);
    if (renderer.protocol === 'file:') return target.protocol === 'file:' && target.pathname === renderer.pathname;
    return target.origin === renderer.origin;
  } catch {
    return false;
  }
}

/** 统一安装各类工作窗口的启动监控、导航限制和权限策略。 */
function configureWindowSecurity(window: BrowserWindow, rendererUrl: string): void {
  /** 文档被替换时一并释放原生网页和旧文档的快捷键目标。 */
  const releaseDocumentViews = (): void => {
    browserHost?.hideWindowTab(window);
    sessionContextActivityByWindow.delete(window.id);
    terminalActivityByWindow.delete(window.id);
    appCloseLayerActivityByWindow.delete(window.id);
  };
  // 各类工作窗口共用启动监控，页面或 preload 失败时不能依赖 Renderer 自己绘制错误页。
  rendererBootstrapMonitor.watch(window);
  window.webContents.once('preload-error', (_event, preloadPath, error) => {
    rendererBootstrapMonitor.fail(window, new Error(`Renderer preload failed (${preloadPath}): ${error.message}`));
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    if (window.isDestroyed()) return;
    releaseDocumentViews();
    if (details.reason === 'clean-exit') return;
    const error = new Error(`Renderer process exited (${details.reason}, exit ${details.exitCode})`);
    if (rendererBootstrapMonitor.fail(window, error)) return;
    if (windows.has(window) && !hasReadyPeerWindow(window)) desktopFaultMonitor?.fault('renderer_crashed', window, error.message);
    else handleLocalWindowFailure(window, error);
  });
  window.on('unresponsive', () => {
    desktopFaultMonitor?.responsive(window, false);
  });
  window.on('responsive', () => desktopFaultMonitor?.responsive(window, true));
  window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      releaseDocumentViews();
      desktopFaultMonitor?.loading(window);
    }
  });
  // 导航提交前旧文档仍可能发送最后一帧布局，提交时再清一次。
  window.webContents.on('did-navigate', releaseDocumentViews);
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    rendererBootstrapMonitor.fail(window, new Error(`Renderer failed to load ${validatedUrl}: ${errorDescription} (${errorCode})`));
  });
  window.once('closed', () => rendererBootstrapMonitor.dispose(window));
  // Renderer 只允许 Zeus 自身入口导航；所有外部链接必须走显式 shell.openExternal 审计路径。
  window.webContents.setWindowOpenHandler(systemWindowOpenHandler(window));
  window.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedRendererNavigation(targetUrl, rendererUrl)) {
      event.preventDefault();
    }
  });
  // Zeus 不需要摄像头、麦克风、定位等浏览器权限；默认拒绝可避免第三方内容误触权限弹窗。
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
}

/** 文件被原地覆盖、替换或删除都视为资源变化，不只比较应用版本号。 */
function readPackagedResourceIdentity(): string | null {
  try {
    /** 原始文件属性不经过 Electron 的 asar 虚拟文件系统。 */
    const info = resourceFileSystem.statSync(join(process.resourcesPath, 'app.asar'));
    return JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);
  } catch {
    return null;
  }
}

/** 各类窗口在创建前统一核对资源，避免把新包的二进制片段读成网页。 */
function rendererEntryUrl(surface?: 'menu-bar-usage' | 'menu-bar-usage-cost-detail' | 'task-git-delivery' | 'project-git-diff', parameters?: Record<string, string>): string {
  if (app.isPackaged && (!startupResourceIdentity || readPackagedResourceIdentity() !== startupResourceIdentity)) {
    throw new Error(nativeText('应用文件已更新或暂时不可用。请重新启动 Zeus 后再打开窗口。', 'Application files have changed or are unavailable. Restart Zeus before opening this window.'));
  }
  const url = new URL(process.env.ZEUS_DEV_SERVER_URL ?? pathToFileURL(join(desktopRoot(), 'dist/renderer/index.html')).toString());
  if (surface) url.searchParams.set('surface', surface);
  for (const [key, value] of Object.entries(parameters ?? {})) url.searchParams.set(key, value);
  return url.toString();
}

/** 编辑和目录定位共用现有主窗口的源码页。 */
async function openFileSourceWorkspace(parent: BrowserWindow, target: { root: string; path: string; directoryPath?: string }, request: FilePreviewRequest): Promise<void> {
  /** 优先返回发起操作的主窗口；独立交付窗口回到现有应用主窗口。 */
  const owner = windows.has(parent) ? parent : [...windows].find((candidate) => !candidate.isDestroyed());
  if (!owner || owner.isDestroyed()) throw new Error('主窗口不可用，请先打开 Zeus 主界面。');
  /** 来源身份由预览授权保留，不从工作树路径推断所属项目。 */
  let projectId = 'projectId' in request ? request.projectId : undefined;
  if (projectId?.startsWith('file-source:')) projectId = fileSourceWorkspaces.get(parent)?.workspaces.get(projectId)?.ownerProjectId;
  if (request.kind === 'task-git') {
    if (!localServerRuntime) throw new Error('任务服务尚未就绪。');
    /** 任务可能被移动，点击时重新读取实际项目。 */
    const config = await localServerRuntime.refreshConfig();
    /** 读取任务当前身份，不创建或修改任务。 */
    const response = await fetch(`${config.baseUrl}/api/tasks/${encodeURIComponent(request.taskId)}`, { headers: { authorization: `Bearer ${config.apiToken}` } });
    /** 只消费导航所需的任务与项目标识。 */
    const task = (await response.json()) as { id?: string; projectId?: string };
    if (!response.ok || task.id !== request.taskId || !task.projectId) throw new Error('任务已不可用，无法定位源码项目。');
    projectId = task.projectId;
  }
  if (!projectId) throw new Error('文件没有可用的源码项目身份。');
  /** 导航使用真实项目，编辑根仍严格来自已经校验的预览。 */
  const project = await loadProjectIdentity(projectId);
  /** 路径使用源码页的跨平台相对格式。 */
  const relativePath = relative(target.root, target.path).split(sep).join('/');
  if (target.directoryPath && !relativePath.startsWith(`${target.directoryPath}/`)) throw new Error('此目录已不在当前文件路径中。');
  /** 定位目录只改变文件树选中状态。 */
  const workspace = await registerSourceWorkspace(owner, project, target.root, target.directoryPath ? '' : relativePath);
  if (owner.isDestroyed()) throw new Error('主窗口已关闭。');
  owner.webContents.send('zeus:file-preview:source-open-workspace', { ...workspace, directoryPath: target.directoryPath });
  owner.show();
  owner.focus();
}

/** 预览编辑与 worktree 选择共用窗口内目录授权，旧草稿保存期间仍保留旧目录。 */
async function registerSourceWorkspace(owner: BrowserWindow, project: ProjectGitProjectIdentity, root: string, relativePath: string): Promise<FilePreviewSourceWorkspace> {
  /** 同一主窗口复用服务，原项目与多个工作树可以独立保存草稿。 */
  let scope = fileSourceWorkspaces.get(owner);
  if (!scope) {
    /** 作用域目录只由已验证的编辑动作登记。 */
    const workspaces = new Map<string, FilePreviewSourceWorkspace>();
    /** 临时身份只能读取本窗口明确持有的工作树。 */
    const loadRoot = async (id: string): Promise<string> => {
      /** 当前窗口对临时工作树身份持有的授权。 */
      const granted = workspaces.get(id);
      if (granted && id.startsWith('file-source:')) return granted.project.localPath;
      if (id.startsWith('file-source:')) throw new Error('源码请求不属于当前窗口的工作树。');
      return loadProjectRootForSourceWorkspace(id);
    };
    scope = { workspaces, loadRoot, service: new ProjectSourceWorkspaceService({ loadProjectRoot: loadRoot, trashItem: (path) => shell.trashItem(path) }), previews: new ProjectSourcePreviewService({ loadProjectRoot: loadRoot }) };
    fileSourceWorkspaces.set(owner, scope);
    owner.once('closed', () => {
      scope!.previews.release(owner.id);
      fileSourceWorkspaces.delete(owner);
    });
  }
  /** 项目目录复用原项目身份；任务工作树按准确根目录复用临时身份。 */
  const existing = [...scope.workspaces.values()].find((entry) => entry.ownerProjectId === project.id && entry.project.localPath === root);
  /** 文件定位与目录身份分开，重复编辑复用同一个目录作用域。 */
  const workspace: FilePreviewSourceWorkspace = {
    ownerProjectId: project.id,
    project: existing?.project ?? ((await realpath(project.localPath)) === root ? project : { id: `file-source:${randomUUID()}`, name: `${project.name} · ${basename(root)}`, localPath: root }),
    relativePath,
  };
  scope.workspaces.set(workspace.project.id, workspace);
  return workspace;
}

/** 项目与任务文件共用原生差异窗口，读取身份通过参数明确区分。 */
/** 系统差异窗口复用持久化边界；快照模式不重新读取仓库或工作区。 */
async function openProjectGitDiffWindow(
  parent: BrowserWindow,
  input: Extract<FilePreviewRequest, { kind: 'project-git' | 'task-git' }> & { /** 会话工作树的列表与仓库读取使用同一范围。 */ conversationId?: string },
  snapshot?: GitDiffSummary,
): Promise<{ opened: true }> {
  /** 业务身份与只读快照使用不同入口，快照地址不携带仓库读取参数。 */
  const rendererUrl = rendererEntryUrl(
    'project-git-diff',
    snapshot
      ? { snapshot: 'true' }
      : input.kind === 'task-git'
        ? {
            taskId: input.taskId,
            workspaceId: input.workspaceId,
            filePath: input.path,
            scope: input.scope,
          }
        : {
            projectId: input.projectId,
            ...(input.conversationId ? { conversationId: input.conversationId } : {}),
            repositoryId: input.repositoryId,
            filePath: input.path,
            stage: input.stage ?? 'combined',
            ...(input.commitHash ? { commitHash: input.commitHash } : {}),
            ...(input.comparisonRef ? { comparisonRef: input.comparisonRef } : {}),
            ...(input.comparisonMode ? { comparisonMode: input.comparisonMode } : {}),
          },
  );
  const workArea = screen.getDisplayMatching(parent.getBounds()).workArea;
  const width = Math.min(workArea.width, Math.max(900, Math.round(workArea.width * 0.84)));
  const height = Math.min(workArea.height, Math.max(620, Math.round(workArea.height * 0.82)));
  /** 差异窗口复用统一的偏好恢复与关闭保存。 */
  const { window, reveal } = createPersistentWindow('project-git-diff-window-state.json', {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
    minWidth: Math.min(560, width),
    minHeight: Math.min(420, height),
    parent,
    modal: false,
    title: `${appShellSettings.appLanguage === 'zh-CN' ? '仓库差异' : 'Repository Diff'} · ${desktopDisplayName()}`,
    show: false,
    ...systemWindowChrome(),
    // 允许从窗口边缘调整大小。
    resizable: true,
    // 允许通过系统标题栏移动窗口。
    movable: true,
    // 保留系统最小化入口。
    minimizable: true,
    // 保留系统最大化入口。
    maximizable: true,
    // 保留系统全屏入口。
    fullscreenable: true,
    webPreferences: {
      preload: join(desktopRoot(), 'dist/preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  trackSystemWindowAppearance(window);
  projectGitDiffWindows.add(window);
  if (snapshot) projectGitDiffSnapshots.set(window.id, { filePath: input.path, diff: snapshot });
  window.on('closed', () => {
    projectGitDiffWindows.delete(window);
    projectGitDiffSnapshots.delete(window.id);
    appCloseLayerActivityByWindow.delete(window.id);
  });
  configureWindowSecurity(window, rendererUrl);
  /** 首帧或页面加载完成即可显示差异窗口，文件读取由窗口自身负责。 */
  const revealDiffWindow = () => {
    if (window.isDestroyed() || window.isVisible()) return;
    reveal();
    window.focus();
  };
  window.once('ready-to-show', revealDiffWindow);
  try {
    await window.loadURL(rendererUrl);
    revealDiffWindow();
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
  return { opened: true };
}

function normalizeTaskGitDeliveryContext(value: unknown): TaskGitDeliveryCurrentContext | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = value as { taskId?: unknown; workspaceId?: unknown };
  const taskId = candidate.taskId === null ? null : typeof candidate.taskId === 'string' && candidate.taskId.trim() ? candidate.taskId : undefined;
  const workspaceId = candidate.workspaceId === null ? null : typeof candidate.workspaceId === 'string' && candidate.workspaceId.trim() ? candidate.workspaceId : undefined;
  if (taskId === undefined || workspaceId === undefined || (!taskId && workspaceId)) return undefined;
  return { taskId, workspaceId };
}

function broadcastTaskGitDeliveryCurrentContext(context: TaskGitDeliveryCurrentContext): void {
  currentTaskGitDeliveryContext = context;
  for (const window of taskGitDeliveryWindows.values()) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('zeus:task-git-delivery:current-context', taskGitDeliveryWindowContext(window));
  }
}

/** 预热窗口使用自身会话工作区提前拉取只读快照，正式打开后切换为活动态并触发静默校准。 */
function taskGitDeliveryWindowContext(window: BrowserWindow): TaskGitDeliveryCurrentContext & { opened: boolean; revealSequence: number } {
  const opened = preloadedTaskGitDeliveryWindow !== window;
  const base = opened ? currentTaskGitDeliveryContext : (taskGitDeliveryPreloadedContexts.get(window.id) ?? currentTaskGitDeliveryContext);
  return { ...base, opened, revealSequence: taskGitDeliveryRevealSequences.get(window.id) ?? 0 };
}

/** 无记录时在主窗口所在屏幕内居中打开交付窗口。 */
function initialTaskGitDeliveryWindowBounds(parent: BrowserWindow): Electron.Rectangle {
  /** 原显示器不可用时，回退到当前主窗口所在的显示器。 */
  const display = screen.getDisplayMatching(parent.getBounds());
  /** 首次打开保留屏幕边缘空间，不超过可见工作区。 */
  const workArea = display.workArea;
  /** 三栏交付内容所需的初始宽度。 */
  const width = Math.min(workArea.width, Math.max(Math.min(taskGitDeliveryMinimumSize.width, workArea.width), Math.round(workArea.width * 0.9)));
  /** 初始高度随屏幕工作区缩放。 */
  const height = Math.min(workArea.height, Math.max(Math.min(taskGitDeliveryMinimumSize.height, workArea.height), Math.round(workArea.height * 0.9)));
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
  };
}

/** 先更新授权范围和呈现代次，再按最终尺寸显示交付窗口的首个可绘制界面。 */
function revealTaskGitDeliveryWindow(window: BrowserWindow): void {
  if (window.isDestroyed() || window.webContents.isDestroyed() || window.webContents.isLoadingMainFrame()) return;
  taskGitDeliveryRevealSequences.set(window.id, (taskGitDeliveryRevealSequences.get(window.id) ?? 0) + 1);
  window.webContents.send('zeus:task-git-delivery:current-context', taskGitDeliveryWindowContext(window));
  taskGitDeliveryPresentations.get(window)?.open();
}

/** 缓存最近关闭的同范围交付窗口，淘汰已经关闭的旧窗口。 */
function parkTaskGitDeliveryWindow(window: BrowserWindow): void {
  const previous = parkedTaskGitDeliveryWindow;
  parkedTaskGitDeliveryWindow = window;
  if (previous && previous !== window && !previous.isDestroyed()) previous.destroy();
}

/** 未指定任务工作区时，自动创建任务沿用持久来源会话的目录和窗口身份。 */
async function resolveTaskGitDeliveryTarget(taskId: string): Promise<GitDeliveryWindowTarget> {
  if (!localServerRuntime) throw new Error('Zeus local server is not ready.');
  /** 记录从当前宿主读取，客户端不能指定来源会话或本机目录。 */
  const config = await localServerRuntime.refreshConfig();
  /** 读取任务及来源会话时保留接口失败，不降级到其他工作目录。 */
  async function readRecord(path: string): Promise<Record<string, unknown>> {
    /** 只访问当前认证宿主，读取最长等待 10 秒。 */
    const response = await fetch(`${config.baseUrl}${path}`, { headers: { authorization: `Bearer ${config.apiToken}` }, signal: AbortSignal.timeout(10000) });
    /** 响应先核对对象形状，再读取业务字段。 */
    const value = (await response.json()) as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('代码交付来源记录无效。');
    if (!response.ok) throw new Error(typeof value.message === 'string' ? value.message : '无法读取代码交付来源。');
    return value;
  }
  /** 任务创建来源决定默认交付范围。 */
  const task = await readRecord(`/api/tasks/${encodeURIComponent(taskId)}`);
  if (task.id !== taskId || typeof task.projectId !== 'string') throw new Error('代码交付任务身份无效。');
  if (task.createdFrom !== 'conversation') return { taskId };
  /** 来源只取创建任务时保存的会话，不猜测最近会话或第一条开发线。 */
  const source = JSON.parse(typeof task.sourceContextJson === 'string' ? task.sourceContextJson : '{}') as { conversationId?: unknown } | null;
  if (!source || typeof source.conversationId !== 'string' || !source.conversationId) throw new Error('任务缺少来源会话，请从目标会话打开代码交付。');
  /** 来源会话必须仍归属于该任务和项目。 */
  const conversation = await readRecord(`/api/projects/${encodeURIComponent(task.projectId)}/conversations/${encodeURIComponent(source.conversationId)}/choice`);
  if (conversation.id !== source.conversationId || conversation.taskId !== taskId || conversation.projectId !== task.projectId) throw new Error('代码交付来源会话不属于当前任务。');
  if (conversation.workspaceMode === 'direct') return { projectId: task.projectId };
  if (conversation.workspaceId || conversation.environmentId) return { taskId };
  if (conversation.workspaceMode !== 'worktree') throw new Error('来源会话的工作目录尚未就绪。');
  return { projectId: task.projectId, conversationId: source.conversationId };
}

/** 所有代码交付按钮共用窗口创建、尺寸记忆、安全配置及实例复用。 */
async function openTaskGitDeliveryWindow(
  parent: BrowserWindow,
  target: GitDeliveryWindowTarget,
  preload = false,
  requestedAt = performance.now(),
  preloadedWorkspaceId?: string,
): Promise<GitDeliveryWindowTarget & { opened: boolean; reused: boolean }> {
  /** 按真实交付范围隔离身份，同一范围重复点击唤回原窗口。 */
  const key = JSON.stringify(
    target.taskId
      ? ['task', target.taskId]
      : target.conversationId
        ? ['conversation', target.projectId, target.conversationId]
        : target.repositoryId
          ? ['repository', target.projectId, target.repositoryId, target.pathPrefix ?? '']
          : ['project', target.projectId],
  );
  /** 查找已经加载或正在加载的窗口，避免重复创建。 */
  const existing = taskGitDeliveryWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (!preload) {
      /** 区分预热命中和已打开或已关闭实例的唤回。 */
      const prepared = preloadedTaskGitDeliveryWindow === existing;
      taskGitDeliveryFirstFrames.set(existing.id, { startedAt: requestedAt, mode: prepared ? 'preloaded' : 'reused' });
      if (prepared) {
        preloadedTaskGitDeliveryWindow = undefined;
        taskGitDeliveryPreloadedContexts.delete(existing.id);
      }
      if (parkedTaskGitDeliveryWindow === existing) parkedTaskGitDeliveryWindow = undefined;
      revealTaskGitDeliveryWindow(existing);
    } else if (preloadedTaskGitDeliveryWindow === existing && target.taskId && preloadedWorkspaceId) {
      /** 摘要稍后补齐工作区身份时，同步刷新隐藏预热窗口的定位上下文。 */
      const previous = taskGitDeliveryPreloadedContexts.get(existing.id);
      if (previous?.workspaceId !== preloadedWorkspaceId) {
        taskGitDeliveryPreloadedContexts.set(existing.id, { taskId: target.taskId, workspaceId: preloadedWorkspaceId });
        if (!existing.webContents.isDestroyed() && !existing.webContents.isLoadingMainFrame()) {
          existing.webContents.send('zeus:task-git-delivery:current-context', taskGitDeliveryWindowContext(existing));
        }
      }
    }
    return { ...target, opened: existing.isVisible(), reused: true };
  }

  /** 尚未展示的窗口没有用户草稿；已打开窗口继续沿用原有关闭流程。 */
  if (preloadedTaskGitDeliveryWindow && !preloadedTaskGitDeliveryWindow.isDestroyed()) preloadedTaskGitDeliveryWindow.destroy();
  preloadedTaskGitDeliveryWindow = undefined;

  /** 新建窗口前核对资源，已有窗口仍可唤回并保存工作。 */
  const rendererUrl = rendererEntryUrl(
    'task-git-delivery',
    target.taskId !== undefined
      ? { taskId: target.taskId }
      : target.conversationId !== undefined
        ? { projectId: target.projectId, conversationId: target.conversationId }
        : { projectId: target.projectId, ...(target.repositoryId ? { repositoryId: target.repositoryId } : {}), ...(target.pathPrefix ? { pathPrefix: target.pathPrefix } : {}) },
  );
  /** 首次打开时的默认边界，历史偏好由共用入口覆盖。 */
  const defaultBounds = initialTaskGitDeliveryWindowBounds(parent);
  /** 每类窗口分别记忆，任务之间共用交付窗口偏好。 */
  const { window, reveal } = createPersistentWindow('task-git-delivery-window-state.json', {
    ...defaultBounds,
    minWidth: taskGitDeliveryMinimumSize.width,
    minHeight: taskGitDeliveryMinimumSize.height,
    parent,
    modal: false,
    title: `${appShellSettings.appLanguage === 'zh-CN' ? '代码交付' : 'Code Delivery'} · ${desktopDisplayName()}`,
    show: false,
    // 原生最大化可能先显示窗体，恢复尺寸时保持透明。
    opacity: 0,
    ...systemWindowChrome(),
    resizable: true,
    minimizable: true,
    maximizable: true,
    fullscreenable: true,
    webPreferences: {
      preload: join(desktopRoot(), 'dist/preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  trackSystemWindowAppearance(window);
  taskGitDeliveryWindows.set(key, window);
  /** 交付窗口继续复用原生尺寸记忆，并统一呈现和关闭时序。 */
  const presentation = createGitDeliveryWindowPresentation(window, parent, reveal);
  taskGitDeliveryPresentations.set(window, presentation);
  if (!preload) taskGitDeliveryFirstFrames.set(window.id, { startedAt: requestedAt, mode: 'cold' });
  if (preload) {
    preloadedTaskGitDeliveryWindow = window;
    if (target.taskId && preloadedWorkspaceId) taskGitDeliveryPreloadedContexts.set(window.id, { taskId: target.taskId, workspaceId: preloadedWorkspaceId });
  }
  taskGitDeliveryTargetByWindowId.set(window.id, target);
  /** 系统关闭按钮、快捷键和页面关闭请求共用同一退出过渡。 */
  window.on('close', (event) => {
    if (desktopShutdown.signal.aborted || parent.isDestroyed()) return;
    event.preventDefault();
    taskGitDeliveryFirstFrames.delete(window.id);
    /** 接纳前保住请求，接纳后丢弃已消费的提交范围。 */
    const submission = taskGitDeliverySubmissions.get(window.id);
    if (submission === 'pending') presentation.hide();
    else presentation.hide(() => (submission === 'accepted' ? window.destroy() : parkTaskGitDeliveryWindow(window)));
  });
  window.on('closed', () => {
    taskGitDeliverySubmissions.delete(window.id);
    taskGitDeliveryFirstFrames.delete(window.id);
    taskGitDeliveryPreloadedContexts.delete(window.id);
    taskGitDeliveryRevealSequences.delete(window.id);
    if (preloadedTaskGitDeliveryWindow === window) preloadedTaskGitDeliveryWindow = undefined;
    if (parkedTaskGitDeliveryWindow === window) parkedTaskGitDeliveryWindow = undefined;
    taskGitDeliveryTargetByWindowId.delete(window.id);
    appCloseLayerActivityByWindow.delete(window.id);
    if (taskGitDeliveryWindows.get(key) === window) taskGitDeliveryWindows.delete(key);
  });
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) console.warn(`Zeus 代码交付窗口加载失败：${validatedUrl} ${errorDescription} (${errorCode})`);
  });
  configureWindowSecurity(window, rendererUrl);
  window.webContents.on('render-process-gone', (_event, details) => {
    // 失效的后台实例应在下一次请求时重新创建。
    if (details.reason !== 'clean-exit' && (parkedTaskGitDeliveryWindow === window || preloadedTaskGitDeliveryWindow === window) && !window.isDestroyed()) window.destroy();
  });
  try {
    await window.loadURL(rendererUrl);
    // 已接到打开请求的预热实例和冷启动走同一条呈现路径。
    if (preloadedTaskGitDeliveryWindow !== window) revealTaskGitDeliveryWindow(window);
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
  return { ...target, opened: window.isVisible(), reused: false };
}

/** 创建 Zeus 主窗口；preload 会读取 Main 中启动的本地服务配置。 */
async function createWindow(): Promise<void> {
  traceApplicationStartup('window_creation_started');
  // 后台自动化窗口预先启用 Electron 原生辅助功能，无需先切前台才能提供网页控件。
  if (pendingComputerUseBackgroundLaunch) app.setAccessibilitySupportEnabled(true);
  if (!appShellSettings.multiWindowEnabled && mainWindow && !mainWindow.isDestroyed()) {
    if (pendingComputerUseBackgroundLaunch) revealMainWindowInBackground(mainWindow);
    else revealMainWindow(mainWindow);
    return;
  }
  /** 首个窗口读取但不消费后台意图；启动协调器完成初始化后的二次展示仍需使用它。 */
  const revealInBackground = pendingComputerUseBackgroundLaunch;
  /** 资源校验必须先于原生窗口创建和偏好恢复。 */
  const rendererUrl = rendererEntryUrl();
  const persistedWindowState = readPersistedMainWindowState(mainWindowStatePath());
  const restoredWindowState = await resolveMainWindowStateForLaunch(persistedWindowState);
  traceApplicationStartup('window_state_ready');
  /** 主窗口与所有可调整工作窗口共用偏好管理。 */
  const { window, reveal } = createPersistentWindow(
    'main-window-state.json',
    {
      ...restoredWindowState.bounds,
      // 窗口与 Dock 共用当前发行身份的图标来源。
      icon: applicationIconPath(),
      // ZEUS-0240：询问与授权的输入、目标和操作必须保持同行，640px 是仍可完整操作的主窗口下限。
      minWidth: 640,
      minHeight: 560,
      title: desktopDisplayName(),
      // 透明窗口不支持可靠缩放；主工作区使用不透明底板，macOS 保留交通灯，Windows 保留系统标题栏。
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#18181b' : '#f5f5f7',
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 16 } } : { titleBarStyle: 'default' as const }),
      show: false,
      webPreferences: {
        preload: join(desktopRoot(), 'dist/preload/index.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    },
    restoredWindowState,
  );
  traceApplicationStartup('browser_window_created');
  window.webContents.on('page-title-updated', (event) => {
    event.preventDefault();
    window.setTitle(desktopDisplayName());
  });
  browserHost?.registerWindow(window);

  window.on('close', (event) => {
    if (taskTableLayoutQuitApproved || taskTableLayoutCloseApprovedWindowIds.has(window.id) || !taskTableLayoutDirtyWindowIds.has(window.id)) return;
    event.preventDefault();
    pendingTaskTableLayoutWindowCloseIds.add(window.id);
    window.webContents.send('zeus:unsaved-changes-close-requested');
  });

  windows.add(window);
  mainWindow = window;
  /** 重新加载工作台时，旧文档的订阅随之失效。 */
  window.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (!isInPlace && isMainFrame) conversationNotificationReady.delete(window);
  });
  window.on('focus', () => {
    window.webContents.send('zeus:requesting-window-foreground-changed', true);
    const context = mainWindowTaskGitContexts.get(window.id);
    if (context) broadcastTaskGitDeliveryCurrentContext(context);
  });
  window.on('blur', () => {
    window.webContents.send('zeus:requesting-window-foreground-changed', false);
  });
  const sourceWatcherKey = window.webContents.id;
  window.on('closed', () => {
    browserHost?.unregisterWindow(window);
    taskTableLayoutDirtyWindowIds.delete(window.id);
    unsavedChangeKeysByWindow.delete(window.id);
    sensitiveRequestDraftIdsByWindow.delete(window.id);
    taskTableLayoutCloseApprovedWindowIds.delete(window.id);
    pendingTaskTableLayoutWindowCloseIds.delete(window.id);
    projectSourceWatchers.get(sourceWatcherKey)?.watcher.close();
    projectSourceWatchers.delete(sourceWatcherKey);
    mainWindowTaskGitContexts.delete(window.id);
    sessionContextActivityByWindow.delete(window.id);
    terminalActivityByWindow.delete(window.id);
    appCloseLayerActivityByWindow.delete(window.id);
    windows.delete(window);
    if (mainWindow === window) mainWindow = [...windows].at(-1);
    if (
      windows.size === 0 &&
      shouldQuitWhenAllWindowsClosed({
        platform: process.platform,
        backgroundModeEnabled: appShellSettings.backgroundModeEnabled,
      })
    ) {
      menuBarUsageWindow?.destroy();
    }
  });

  let didRevealMainWindow = false;
  const revealMainWindowOnce = () => {
    if (didRevealMainWindow) return;
    didRevealMainWindow = true;
    /** 共用入口负责恢复与保存，主窗口额外保留启动落屏日志。 */
    const placement = reveal(() => (revealInBackground ? revealMainWindowInBackground(window) : revealMainWindow(window)));
    console.info(
      'Zeus main window restoration',
      JSON.stringify({
        matchKind: restoredWindowState.matchKind,
        targetDisplayId: restoredWindowState.targetDisplayId ?? null,
        actualDisplayId: placement.actualDisplayId ?? null,
        corrected: placement.corrected,
        bounds: window.getBounds(),
      }),
    );
    traceApplicationStartup('main_window_revealed');
  };

  window.once('ready-to-show', revealMainWindowOnce);
  configureWindowSecurity(window, rendererUrl);
  traceApplicationStartup('renderer_load_started');
  if (process.env.ZEUS_DEV_SERVER_URL) {
    await window.loadURL(rendererUrl);
  } else {
    await window.loadURL(rendererUrl);
  }
  traceApplicationStartup('renderer_load_finished');
  // 某些 packaged file:// + asar 状态下 ready-to-show 可能错过或延迟；兜底显示窗口，避免只剩后台进程。
  setTimeout(revealMainWindowOnce, 1200);
}

/** 启动早期即可使用日志和退出入口；设置就绪后仍复用同一菜单重新生成。 */
function setupMenu(): void {
  if (readOnlyValidationDescriptor) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Zeus Test · 只读验证', submenu: [{ role: 'quit' }] }]));
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildAppShellMenuTemplate({
        applicationName: desktopDisplayName(),
        settings: appShellSettings,
        createNewConversation: () => {
          void startNewConversationFromMenu();
        },
        openSettings: () => {
          void openSettingsFromMenu();
        },
        checkForUpdates: desktopShutdown.signal.aborted ? undefined : () => void checkForUpdatesFromMenu().catch(showUpdateOpenFailure),
        recoverUpdate:
          process.platform === 'win32'
            ? () => {
                void recoverWindowsUpdateFromMenu().catch((error: unknown) => dialog.showErrorBox('无法恢复安装', error instanceof Error ? error.message : '恢复安装失败。'));
              }
            : undefined,
        manageWindowsSandbox:
          process.platform === 'win32'
            ? () => {
                void manageWindowsSandboxFromMenu().catch((error: unknown) => dialog.showErrorBox('受限执行', error instanceof Error ? error.message : '无法读取或修改隔离状态。'));
              }
            : undefined,
        openLogsDirectory: () => {
          void openLogsDirectoryFromMenu();
        },
        reportFault: () => desktopFaultMonitor?.fault('manual_report', BrowserWindow.getFocusedWindow() ?? undefined),
        showMainWindow: () => {
          void requestMainWindow();
        },
        closeFocusedWindow: closeFocusedWindowOrContextTab,
        quit: () => app.quit(),
      }) as Electron.MenuItemConstructorOptions[],
    ),
  );
}

/** Cmd+W 依次关闭最上层模态层、获得焦点的终端或右侧标签，最后才关闭窗口。 */
function closeFocusedWindowOrContextTab(): void {
  const window = BrowserWindow.getFocusedWindow();
  if (!window || window.isDestroyed()) return;
  if (appCloseLayerActivityByWindow.get(window.id)) {
    window.webContents.send('zeus:app-close-frontmost-layer');
    return;
  }
  const contextActivity = sessionContextActivityByWindow.get(window.id);
  if (terminalActivityByWindow.get(window.id) && !browserHost?.isVisibleTabFocused(window)) {
    window.webContents.send('zeus:terminal-close-active-tab');
    return;
  }
  if (browserHost?.closeActiveContextTab(window, contextActivity?.active && contextActivity.kind === 'browser' ? contextActivity.ownerConversationId : undefined)) return;
  if (browserHost?.isVisibleTabFocused(window) || contextActivity?.active) {
    window.webContents.send('zeus:session-context-close-active-tab', contextActivity?.ownerConversationId);
    return;
  }
  window.close();
}

function isTrustedZeusRendererWindow(window: BrowserWindow): boolean {
  return windows.has(window) || fileSourceWorkspaces.has(window) || taskGitDeliveryTargetByWindowId.has(window.id) || projectGitDiffWindows.has(window) || menuBarUsageWindow === window || menuBarUsageCostDetailWindow === window;
}

/** 预热与停放实例只在后台清理，实际打开的辅助窗口单独提示。 */
function faultWindowScope(window: BrowserWindow): FaultWindowScope {
  if (windows.has(window)) return 'application';
  if (window === preloadedTaskGitDeliveryWindow || window === parkedTaskGitDeliveryWindow) return 'background';
  if ((window === menuBarUsageWindow || window === menuBarUsageCostDetailWindow) && !window.isVisible() && rendererBootstrapMonitor.isReady(window)) return 'background';
  return 'auxiliary';
}

/** 仍有正常工作窗口时，单个窗口崩溃不进入整应用恢复流程。 */
function hasReadyPeerWindow(window: BrowserWindow): boolean {
  return [...windows].some((peer) => peer !== window && !peer.isDestroyed() && !peer.webContents.isDestroyed() && !peer.webContents.isCrashed() && rendererBootstrapMonitor.isReady(peer));
}

/** Cmd+N 是会话级动作：恢复主窗口并通知 Renderer 打开新会话草稿，不再创建额外窗口。 */
async function startNewConversationFromMenu(): Promise<void> {
  await requestMainWindow();
  if (fatalStartup) return;
  mainWindow?.webContents.send('zeus:native-new-conversation');
}

/** 从 macOS 原生 Settings 菜单进入设置区域；只跳转页面锚点，不伪造任何设置状态。 */
async function openSettingsFromMenu(): Promise<void> {
  await requestMainWindow();
  if (fatalStartup) return;
  await mainWindow?.webContents.executeJavaScript('globalThis.location.hash = "#settings-general";', true).catch(() => undefined);
}

/** 菜单栏浮窗只能跳转到已存在的设置页，不复制用量或账户配置流程。 */
async function openSettingsFromMenuBarUsage(category: 'usage' | 'runtime'): Promise<void> {
  hideMenuBarUsageWindow();
  await requestMainWindow();
  if (fatalStartup) return;
  await mainWindow?.webContents.executeJavaScript(`globalThis.location.hash = "#settings-${category}";`, true).catch(() => undefined);
}

/** 菜单与工作区共用系统错误提示，更新窗口未能打开时仍能看到失败原因。 */
function showUpdateOpenFailure(error: unknown): { opened: false } {
  if (desktopShutdown.signal.aborted) return { opened: false };
  /** 共用错误说明负责脱敏，并保留结果未知时不得自动重试的语义。 */
  const failure = describeUserFacingError(error, appShellSettings.appLanguage);
  console.warn('Zeus 无法打开更新窗口。', failure.details);
  void releaseUpdateController?.reportOpenFailure(error).catch((reportError: unknown) => console.warn('Zeus 无法更新检查失败状态。', reportError));
  dialog.showErrorBox(appShellSettings.appLanguage === 'zh-CN' ? '无法检查更新' : 'Unable to Check for Updates', failure.message);
  return { opened: false };
}

/** 两端原生菜单共用真实更新检查；结果、预取和重启决策留在原生窗口。 */
async function checkForUpdatesFromMenu(): Promise<void> {
  if (desktopShutdown.signal.aborted) return;
  await requestMainWindow();
  if (fatalStartup) throw new Error('Zeus 启动失败，无法检查更新。');
  await openAutomaticUpdateWindow('desktop.automatic_update.menu_check', { envelope: createSystemMainCommandEnvelope('desktop.automatic_update.menu_check', 'desktop-update'), body: null });
}

/** 菜单与侧栏共用更新窗口，并在退出开始后停止接收打开和检查请求。 */
async function openAutomaticUpdateWindow(commandType: 'desktop.automatic_update.menu_check' | 'desktop.automatic_update.open', request: MainCommandRequest): Promise<{ opened: boolean }> {
  if (!desktopShutdown.signal.aborted) await auxiliaryServicesReady;
  if (desktopShutdown.signal.aborted) return { opened: false };
  /** 窗口反馈先于账本写入，版本检查仍在命令门禁通过后执行。 */
  const controller = releaseUpdateController;
  if (!controller) throw new Error(nativeText('Zeus 更新控制器尚未就绪。', 'The Zeus update controller is unavailable.'));
  await controller.show();
  if (desktopShutdown.signal.aborted) return { opened: false };
  return activeMainCommandLedger().execute(request, commandType, async (_body, command) => {
    await command.markWriteStarted();
    if (desktopShutdown.signal.aborted) return { opened: false };
    await controller.showOrCheck({ present: false, checkWhenReady: commandType === 'desktop.automatic_update.menu_check' });
    return { opened: true, externalOperationId: command.externalOperationId };
  });
}

/** 用户主动进入恢复后，仍通过更新服务复验旧安装器并执行受控退出。 */
async function recoverWindowsUpdateFromMenu(): Promise<void> {
  const envelope = createSystemMainCommandEnvelope('desktop.release.recover', 'desktop-update');
  await activeMainCommandLedger().execute({ envelope, body: null }, 'desktop.release.recover', async (_body, command) => {
    await auxiliaryServicesReady;
    if (!releaseUpdateService) throw new Error('Zeus 更新服务尚未就绪。');
    const answer = await dialog.showMessageBox({
      type: 'question',
      title: '恢复 Zeus 安装',
      message: '重新安装上次保留的已校验版本？',
      detail: '用户数据会保留。正在执行的工作仍需先停止；无法验证的安装包不会运行。',
      buttons: ['取消', '恢复安装'],
      defaultId: 0,
      cancelId: 0,
    });
    if (answer.response !== 1) return { opened: false };
    await command.markWriteStarted();
    await releaseUpdateService.openRecoveryInstaller();
    return { opened: true, externalOperationId: command.externalOperationId };
  });
}

/** 显示真实隔离状态；用户取消不会初始化或放宽任何权限。 */
async function manageWindowsSandboxFromMenu(): Promise<void> {
  const home = join(activeZeusDataLayout().executionHost, 'windows-sandbox');
  const raw = await runWindowsRuntimeHelper('status', { home });
  if (!raw || typeof raw !== 'object') throw new Error('Windows 隔离组件返回了无效状态。');
  const status = raw as { configured?: unknown; activeSessions?: unknown; recoveryPending?: unknown; detail?: unknown };
  if (typeof status.configured !== 'boolean' || !Number.isInteger(status.activeSessions) || Number(status.activeSessions) < 0 || typeof status.recoveryPending !== 'boolean') throw new Error('Windows 隔离状态不完整，未修改配置。');
  const setup = !status.configured || status.recoveryPending;
  const title = nativeText('Windows 受限执行', 'Windows Restricted Execution');
  const detail = nativeText(
    `当前运行中的受限任务：${status.activeSessions}。\n初始化或更新权限恢复组件需要 Windows 授权，用于异常退出后的授权清理；取消授权会保持未配置。日常命令仍以普通用户运行，并在当前 Zeus 数据目录保存私有配置。每次执行创建临时隔离身份，授予已授权目录权限，并提供独立的临时工作目录和 AppContainer 私有存储。退出后清理本次身份、授权和临时空间。受限命令不能访问网络。\n清理会移除此数据目录的隔离配置、残留授权和对应恢复组件；有任务运行或恢复未完成时拒绝卸载。不会自动改为完整权限。`,
    `Active restricted tasks: ${status.activeSessions}.\nSetup or a recovery component update requests Windows permission. The component removes remaining permissions after an unexpected exit. Cancelling leaves setup incomplete. Daily commands still run as the standard user, with private configuration in this Zeus data directory. Each run creates a temporary isolation identity, grants access to authorized directories, and provides a separate scratch directory and private AppContainer storage. Its identity, grants, and temporary storage are removed after exit. Restricted commands cannot access the network.\nCleanup removes the configuration, remaining grants, and recovery component for this data directory. Removal is refused while tasks are running or recovery is incomplete. Full access is never enabled as a fallback.`,
  );
  const answer = await dialog.showMessageBox({
    type: 'info',
    title,
    message: status.recoveryPending ? nativeText('隔离状态需要核对', 'Isolation needs attention') : status.configured ? nativeText('已初始化', 'Configured') : nativeText('尚未初始化', 'Not configured'),
    detail,
    buttons: [nativeText('关闭', 'Close'), setup ? nativeText('初始化并清理残留', 'Set Up and Clean Remaining Grants') : nativeText('清理配置', 'Remove Configuration')],
    defaultId: 0,
    cancelId: 0,
  });
  if (answer.response !== 1) return;
  if (readOnlyValidationDescriptor) throw new Error('只读验收环境不能修改隔离配置。');
  if (Number(status.activeSessions) > 0) throw new Error('请先停止正在运行的受限任务，再修改隔离配置。');
  const envelope = createSystemMainCommandEnvelope('desktop.windows_sandbox.configure', 'windows-sandbox');
  await activeMainCommandLedger().execute({ envelope, body: { action: setup ? 'setup' : 'cleanup' } }, 'desktop.windows_sandbox.configure', async (_body, command) => {
    await command.markWriteStarted();
    const result = await runWindowsRuntimeHelper(setup ? 'setup' : 'cleanup', { home, ...(setup ? { generation: randomUUID() } : {}) }, { timeoutMs: 180_000 });
    if (!result || typeof result !== 'object' || !('configured' in result) || result.configured !== setup || !('recoveryPending' in result) || result.recoveryPending !== false)
      throw new Error('隔离配置未达到目标状态，请重新查看状态；不会自动重试。');
    return { completed: true, externalOperationId: command.externalOperationId };
  });
  await dialog.showMessageBox({ type: 'info', title, message: setup ? nativeText('隔离初始化完成', 'Isolation setup completed') : nativeText('隔离配置已清理', 'Isolation configuration removed'), buttons: [nativeText('关闭', 'Close')] });
}

/** 打开本机日志目录；长日志和导出文件留在用户 Mac 上，不发送到远端渠道。 */
async function openLogsDirectoryFromMenu(): Promise<void> {
  await openLocalLogDirectory({
    // 与设置页和 Core 使用同一个数据布局，不再拼接旧的数据库日志路径。
    fallbackLogsPath: dataRootPreparationError === undefined ? activeZeusDataLayout().localLogs : app.getPath('logs'),
    ensureDirectory: async (path, options) => {
      await mkdir(path, options);
    },
    openPath: (path) => shell.openPath(path),
  }).catch(() => undefined);
}

async function revealProjectPathInFinder(value: unknown): Promise<{ revealed: true; path: string }> {
  if (typeof value !== 'string' || value.includes('\0') || !isAbsolute(value.trim())) {
    throw new TypeError('Project path must be an absolute local path.');
  }
  const projectPath = resolve(value.trim());
  const projectPathStat = await stat(projectPath);
  if (!projectPathStat.isDirectory()) {
    throw new TypeError('Project path must point to a local directory.');
  }
  // showItemInFolder 会在 Finder 中选中项目目录；不能退化成 openPath，否则用户会进入目录而不是定位目录本身。
  shell.showItemInFolder(projectPath);
  return { revealed: true, path: projectPath };
}

function conversationResourceOpenServices(requestingWindow: BrowserWindow) {
  if (!localServerRuntime) throw new Error('Zeus local server is not ready.');
  return {
    config: localServerRuntime.config,
    fetchJson: async (url: string, init: { headers: Record<string, string> }) => {
      const response = await fetch(url, init);
      const payload = (await response.json().catch(() => ({}))) as unknown;
      if (!response.ok) {
        const record = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
        throw Object.assign(new Error(typeof record.message === 'string' ? record.message : `Local resource authority failed with HTTP ${response.status}.`), {
          code: typeof record.error === 'string' ? record.error : 'ZEUS_CONVERSATION_RESOURCE_AUTHORITY_FAILED',
        });
      }
      return payload;
    },
    pathExists: async (path: string) => {
      try {
        await access(path);
        return true;
      } catch {
        return false;
      }
    },
    openExternal: (url: string) => shell.openExternal(url),
    openPath: (path: string) => shell.openPath(path),
    showItemInFolder: (path: string) => shell.showItemInFolder(path),
    writeClipboardText: (text: string) => clipboard.writeText(text),
    /** 只读取宿主已确认的本机应用图标，失败时由菜单展示通用图标。 */
    getApplicationIcon,
    openBrowser: async (input: { conversationId: string; url: string }) => {
      if (!browserHost) throw new Error('Zeus BrowserHost is not ready.');
      return browserHost.openConversationResource(requestingWindow, input);
    },
    executeFile: launchConversationApplication,
    applicationHome: app.getPath('home'),
    getSettings: () => {
      if (!browserHost) throw new Error('Zeus BrowserHost is not ready.');
      return browserHost.getSettings();
    },
  };
}

/** 用户主动打开外部应用时等待进程接纳，不等待编辑器或终端窗口关闭。 */
async function launchConversationApplication(file: string, args: string[], options?: { cwd?: string }): Promise<unknown> {
  /** 用户应用只继承业务环境，不能获得 Main 的内部凭据或启动控制字段。 */
  const env = businessProcessEnvironment(process.env);
  if (process.platform !== 'win32') return execFile(file, args, { ...options, env });
  return new Promise<void>((resolveLaunch, rejectLaunch) => {
    // 新窗口归用户持有，不进入 Agent 命令的进程组；cwd 已经资源授权校验。
    const child = spawn(file, args, { cwd: options?.cwd, env, detached: true, stdio: 'ignore', windowsHide: false });
    child.once('error', rejectLaunch);
    child.once('spawn', () => {
      child.unref();
      resolveLaunch();
    });
  });
}

async function loadProjectRootForSourceWorkspace(projectId: string): Promise<string> {
  return (await loadProjectIdentity(projectId)).localPath;
}

async function loadProjectIdentity(projectId: string): Promise<ProjectGitProjectIdentity> {
  if (!localServerRuntime) throw new Error('Zeus local server is not ready.');
  const config = await localServerRuntime.refreshConfig();
  const response = await fetch(`${config.baseUrl}/api/projects/${encodeURIComponent(projectId)}`, {
    headers: { authorization: `Bearer ${config.apiToken}` },
  });
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw Object.assign(new Error(typeof payload.message === 'string' ? payload.message : '项目不存在。'), {
      code: typeof payload.error === 'string' ? payload.error : 'ZEUS_PROJECT_NOT_FOUND',
    });
  }
  if (payload.id !== projectId || typeof payload.name !== 'string' || !payload.name.trim() || typeof payload.localPath !== 'string' || !payload.localPath.trim()) throw new Error('项目身份或项目目录不可用。');
  return { id: projectId, name: payload.name, localPath: payload.localPath };
}

async function loadZentaoExtractServices(command: MainCommandExecutionContext): Promise<ZentaoExtractServices | undefined> {
  if (!localServerRuntime) return undefined;
  const secretStore = createPlatformSecretStore({ service: activeDesktopKeychainService(), dataRootPath: activeZeusDataLayout().root });
  return {
    loadInstances: async () => {
      if (!localServerRuntime) return [];
      const config = await localServerRuntime.refreshConfig();
      const response = await fetch(`${config.baseUrl}/api/zentao-instances`, {
        headers: { authorization: `Bearer ${config.apiToken}` },
      });
      if (!response.ok) return [];
      const payload = (await response.json().catch(() => ({}))) as { items?: unknown };
      if (!Array.isArray(payload.items)) return [];
      return payload.items.filter((item): item is ZentaoInstanceRecord => typeof item === 'object' && item !== null && typeof (item as ZentaoInstanceRecord).id === 'string' && typeof (item as ZentaoInstanceRecord).host === 'string');
    },
    readPassword: async (instanceId) => secretStore.getSecret(zentaoSecretAccount(instanceId)),
    storeAttachments: async (attachments) => {
      await command.markWriteStarted();
      const stored: TaskStoredResource[] = [];
      for (const [index, attachment] of attachments.entries()) {
        try {
          stored.push(...(await saveTaskAttachmentPayloads([attachment], `${command.envelope.commandId}-zentao-${index + 1}`)));
        } catch {
          // 单个远程附件物化失败时保留同批其他附件和已解析文本。
        }
      }
      return stored;
    },
  };
}

function requireProjectSourceWorkspace(event: Electron.IpcMainInvokeEvent): ProjectSourceWorkspaceService {
  const requestingWindow = BrowserWindow.fromWebContents(event.sender);
  if (requestingWindow && !requestingWindow.isDestroyed() && event.senderFrame === event.sender.mainFrame) {
    /** 原生源码页通过窗口服务解析项目和已授权工作树。 */
    const scoped = fileSourceWorkspaces.get(requestingWindow);
    if (scoped) return scoped.service;
  }
  if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !projectSourceWorkspace) {
    throw new Error('项目源码请求来自不受信任窗口或源码服务尚未就绪。');
  }
  return projectSourceWorkspace;
}

const projectGitOperations = new Map<number, Map<string, AbortController>>();

/** 主窗口与项目交付窗口使用同一 Git 服务，交付窗口固定在创建时的项目内。 */
function requireProjectGitWorkbench(event: Electron.IpcMainInvokeEvent, write = false, projectId?: string): ProjectGitWorkbenchService {
  const requestingWindow = BrowserWindow.fromWebContents(event.sender);
  /** 任务窗口仍走任务工作区接口，不借此获得普通项目 Git 写入权限。 */
  const target = requestingWindow ? taskGitDeliveryTargetByWindowId.get(requestingWindow.id) : undefined;
  /** 只接受主框架请求；快照窗口只读自身内容，不授予项目 Git 查询权限。 */
  const trustedWindow =
    requestingWindow &&
    !requestingWindow.isDestroyed() &&
    (windows.has(requestingWindow) || Boolean(target?.projectId) || (!write && projectGitDiffWindows.has(requestingWindow) && !projectGitDiffSnapshots.has(requestingWindow.id))) &&
    event.senderFrame === event.sender.mainFrame;
  if (!trustedWindow || !projectGitWorkbench) throw new Error('项目 Git 请求来自不受信任窗口或 Git 服务尚未就绪。');
  if (target?.projectId && projectId !== undefined && target.projectId !== projectId) throw new Error('项目 Git 请求与代码交付窗口归属不符。');
  return projectGitWorkbench;
}

function auditProjectSourceStructure(action: 'create' | 'move' | 'trash', projectId: string, relativePath: string, targetRelativePath?: string): void {
  // 结构审计只记录动作和相对路径，绝不记录源码正文。
  console.info('[project-source-audit]', JSON.stringify({ action, projectId, relativePath, ...(targetRelativePath ? { targetRelativePath } : {}) }));
}

function sanitizeRendererRuntimeLogDetail(message: unknown): string {
  const raw = typeof message === 'string' && message.trim() ? message.trim() : 'Renderer operation failed without detail';
  return raw
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/gu, 'sk-[redacted]')
    .replace(/\b(api[_-]?key|token|password|secret)\s*[:=]\s*([^\s,;]+)/giu, '$1=[redacted]')
    .replace(/([?&](?:access_token|api_key|token|password|secret)=)[^&\s]+/giu, '$1[redacted]')
    .replace(/\s+/gu, ' ')
    .slice(0, 2_000);
}

function setupIpc(): void {
  registerSystemWindowIpc();
  registerConversationAudio(nativeDesktopHelperPath('ZeusConversationAudio'), (event) => {
    /** Only the main frame of a conversation-capable Zeus window may request the tap. */
    const window = BrowserWindow.fromWebContents(event.sender);
    return Boolean(window && windows.has(window) && event.senderFrame === event.sender.mainFrame && !readOnlyValidationDescriptor);
  });
  ipcMain.handle('zeus:conversation-store-migration:get-status', () => {
    if (dataRootPreparationError !== undefined) return null;
    return readUnifiedConversationStoreMigrationStatus(activeZeusDataLayout());
  });
  ipcMain.handle('zeus:conversation-store-migration:retry', async (_event, request: MainCommandRequest) => {
    const status = await activeMainCommandLedger().execute(request, 'desktop.conversation_store_migration.retry', async (_body, command) => {
      const { prepareDesktopConversationStoreMigration } = await import('./localServerRuntime.js');
      await command.markWriteStarted();
      return prepareDesktopConversationStoreMigration(activeZeusDataLayout().root, zeusDataRootHostIdentity(activeDataRootIdentity()), activeZeusDataLayout());
    });
    if (status.phase === 'completed' || status.phase === 'not_required') {
      requestFullAppRestart();
    }
    return status;
  });
  ipcMain.handle('zeus:conversation-store-migration:open-diagnostics', async () => {
    const status = readUnifiedConversationStoreMigrationStatus(activeZeusDataLayout());
    if (!status) throw new Error('统一会话迁移诊断尚不存在。');
    return shell.showItemInFolder(status.diagnosticPath);
  });
  ipcMain.handle('zeus:conversation-store-migration:exit', () => app.quit());
  ipcMain.handle('zeus:execution-host-maintenance:get-status', async () => {
    if (dataRootPreparationError !== undefined) return null;
    await rendererStartupDisposition;
    return executionHostMaintenance;
  });
  ipcMain.handle('zeus:execution-host-maintenance:retry', (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !isTrustedZeusRendererWindow(requestingWindow) || !executionHostMaintenance) {
      throw new Error('执行宿主维护重试来自不受信任窗口或当前不在维护模式。');
    }
    requestFullAppRestart();
  });
  ipcMain.handle('zeus:execution-host-maintenance:exit', (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !isTrustedZeusRendererWindow(requestingWindow) || !executionHostMaintenance) {
      throw new Error('执行宿主维护退出来自不受信任窗口或当前不在维护模式。');
    }
    app.quit();
  });
  ipcMain.handle('zeus:startup-failure:restart', (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !isTrustedZeusRendererWindow(requestingWindow)) {
      throw new Error('启动恢复请求来自不受信任窗口。');
    }
    requestFullAppRestart();
  });
  ipcMain.handle('zeus:startup-failure:exit', (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !isTrustedZeusRendererWindow(requestingWindow)) {
      throw new Error('启动失败退出请求来自不受信任窗口。');
    }
    app.quit();
  });
  /** 启动失败页走独立监控，Core 未启动时也能打开已保存现场。 */
  ipcMain.handle('zeus:startup-failure:report', (event, detail: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || !windows.has(owner) || event.senderFrame !== event.sender.mainFrame || readOnlyValidationDescriptor) throw new Error('Fault reporting is unavailable in this window.');
    if (!desktopFaultMonitor) throw new Error(nativeText('本机故障监控不可用。', 'Local fault monitoring is unavailable.'));
    desktopFaultMonitor.openStartupReport(owner, typeof detail === 'string' ? sanitizeRendererRuntimeLogDetail(detail) : '');
  });
  ipcMain.handle('zeus:startup-settings:get', async () => {
    if (!localServerRuntime) await rendererRuntimeReady;
    // 仅在冷启动首个窗口消费一次，后续新窗口、刷新与辅助窗口直接向本地服务读取最新设置。
    const pending = startupSettings;
    startupSettings = undefined;
    return pending ?? null;
  });
  ipcMain.handle('zeus:get-local-server-config', async () => {
    const runtime = localServerRuntime ?? (await rendererRuntimeReady);
    return runtime.refreshConfig();
  });
  ipcMain.handle('zeus:session-view-cache:load', async (event, identity: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !isTrustedZeusRendererWindow(requestingWindow) || readOnlyValidationDescriptor || dataRootPreparationError !== undefined) return null;
    const startedAt = performance.now();
    const cache = await readSessionViewCache(join(activeZeusDataLayout().electronUserData, 'session-view-cache'), identity);
    traceApplicationStartup(cache ? 'session_view_cache_loaded' : 'session_view_cache_missed');
    if (process.env.ZEUS_STARTUP_TIMING === '1') console.info(`[Zeus startup span] session_cache ${Math.round(performance.now() - startedAt)}ms`);
    return cache;
  });
  ipcMain.on('zeus:session-view-cache:persist', (event, value: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !isTrustedZeusRendererWindow(requestingWindow) || readOnlyValidationDescriptor || dataRootPreparationError !== undefined) return;
    void writeSessionViewCache(join(activeZeusDataLayout().electronUserData, 'session-view-cache'), value);
  });
  ipcMain.handle('zeus:storage-recovery:preflight-and-restart', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !isTrustedZeusRendererWindow(requestingWindow)) {
      throw new Error('存储恢复请求来自不受信任的 Zeus 窗口。');
    }
    try {
      return await activeMainCommandLedger().execute(request, 'desktop.storage_recovery.preflight_restart', async (_body, command) => {
        if (storageRecoveryRestart.isRequested()) throw new Error('Zeus Core 恢复重启已经安排。');
        const runtime = localServerRuntime ?? (await rendererRuntimeReady);
        const config = await runtime.refreshConfig();
        await command.markWriteStarted();
        const response = await fetch(`${config.baseUrl}/api/diagnostics/storage/recovery-preflight`, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${config.apiToken}`,
          },
        });
        const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        if (!response.ok) {
          throw new Error(typeof payload.message === 'string' ? payload.message : `存储恢复预检失败（HTTP ${response.status}）。`);
        }
        const artifacts = payload.artifacts && typeof payload.artifacts === 'object' && !Array.isArray(payload.artifacts) ? (payload.artifacts as Record<string, unknown>) : null;
        const eligible =
          payload.eligibleForCoreRestart === true &&
          payload.coreRestartRequired === true &&
          payload.transactionRolledBack === true &&
          payload.quickCheck === 'ok' &&
          payload.walCheckpoint === 'ok' &&
          payload.foreignKeyCheck === 'ok' &&
          payload.commandLedgerCheck === 'ok' &&
          payload.commandLedgerViolations === 0 &&
          typeof payload.preparedCommands === 'number' &&
          Number.isSafeInteger(payload.preparedCommands) &&
          payload.preparedCommands >= 0 &&
          typeof payload.providerWritesAwaitingReconciliation === 'number' &&
          Number.isSafeInteger(payload.providerWritesAwaitingReconciliation) &&
          payload.providerWritesAwaitingReconciliation >= 0 &&
          typeof payload.recoveryRequiredCommands === 'number' &&
          Number.isSafeInteger(payload.recoveryRequiredCommands) &&
          payload.recoveryRequiredCommands >= 0 &&
          artifacts?.stagingWrite === 'ok' &&
          artifacts.freeSpace === 'ok' &&
          artifacts.eligibleForCoreRestart === true &&
          typeof payload.faultId === 'string' &&
          payload.faultId.length > 0 &&
          typeof payload.checkedAt === 'string';
        if (!eligible) {
          throw new Error('存储恢复预检未全部通过；Zeus 将继续保持只读，不会退出或重启 Core。');
        }
        storageRecoveryRestart.request();
        return {
          faultId: payload.faultId,
          transactionRolledBack: true as const,
          quickCheck: 'ok' as const,
          walCheckpoint: 'ok' as const,
          foreignKeyCheck: 'ok' as const,
          commandLedgerCheck: 'ok' as const,
          commandLedgerViolations: 0 as const,
          preparedCommands: payload.preparedCommands as number,
          providerWritesAwaitingReconciliation: payload.providerWritesAwaitingReconciliation as number,
          recoveryRequiredCommands: payload.recoveryRequiredCommands as number,
          artifactStagingWrite: 'ok' as const,
          artifactFreeSpace: 'ok' as const,
          eligibleForCoreRestart: true as const,
          coreRestartRequired: true as const,
          checkedAt: payload.checkedAt,
          restartScheduled: true as const,
        };
      });
    } finally {
      // 预检一旦通过，即使 Main receipt 的最后一次持久化再次失败，也不能留下“已安排但没有 timer”的假状态。
      storageRecoveryRestart.ensureScheduled(() => {
        setTimeout(() => {
          requestFullAppRestart();
        }, 0);
      });
    }
  });
  ipcMain.handle('zeus:task-git-delivery:open', async (event, input: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || event.senderFrame !== event.sender.mainFrame) throw new Error('代码交付窗口请求来自不受信任的主窗口。');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('代码交付窗口请求无效。');
    /** 任务、会话、项目及单仓使用同一入口，身份不能混用。 */
    const candidate = input as { taskId?: unknown; workspaceId?: unknown; projectId?: unknown; conversationId?: unknown; repositoryId?: unknown; pathPrefix?: unknown; preload?: unknown };
    if (candidate.preload !== undefined && typeof candidate.preload !== 'boolean') throw new TypeError('代码交付预热参数无效。');
    /** 预热沿用打开窗口的身份校验，但不改变当前任务定位。 */
    const preload = candidate.preload === true;
    /** 打开耗时包含归属校验和窗口准备，不只统计显示调用。 */
    const requestedAt = performance.now();
    /** 先固定请求顺序，再读取异步归属记录。 */
    const generation = ++taskGitDeliveryPreloadGeneration;
    /** 真正打开始终执行；过期的后台准备只丢弃结果。 */
    const open = (target: GitDeliveryWindowTarget, preloadedWorkspaceId?: string) =>
      preload && generation !== taskGitDeliveryPreloadGeneration ? Promise.resolve({ ...target, opened: false, reused: false }) : openTaskGitDeliveryWindow(requestingWindow, target, preload, requestedAt, preloadedWorkspaceId);
    if (candidate.repositoryId !== undefined) {
      if (
        candidate.taskId !== undefined ||
        candidate.conversationId !== undefined ||
        candidate.workspaceId !== undefined ||
        typeof candidate.projectId !== 'string' ||
        !candidate.projectId.trim() ||
        typeof candidate.repositoryId !== 'string' ||
        !candidate.repositoryId.trim()
      )
        throw new TypeError('代码交付仓库身份无效。');
      if (
        candidate.pathPrefix !== undefined &&
        (typeof candidate.pathPrefix !== 'string' ||
          !candidate.pathPrefix ||
          candidate.pathPrefix.includes('\0') ||
          candidate.pathPrefix.includes('\\') ||
          candidate.pathPrefix.split('/').some((part) => !part || part === '.' || part === '..'))
      )
        throw new TypeError('代码交付目录范围无效。');
      /** 真实仓库必须归属当前项目，路径筛选不扩大仓库权限。 */
      await requireProjectGitWorkbench(event, false, candidate.projectId).validateDeliveryScope(candidate.projectId, candidate.repositoryId);
      return open({ projectId: candidate.projectId, repositoryId: candidate.repositoryId, ...(typeof candidate.pathPrefix === 'string' ? { pathPrefix: candidate.pathPrefix } : {}) });
    }
    if (candidate.pathPrefix !== undefined) throw new TypeError('目录筛选必须绑定仓库。');
    if (candidate.taskId === undefined) {
      if (typeof candidate.projectId !== 'string' || !candidate.projectId.trim() || candidate.workspaceId !== undefined) throw new TypeError('代码交付项目身份无效。');
      if (candidate.conversationId === undefined) {
        /** 项目范围由主进程重新发现，Renderer 不能传入任意本机目录。 */
        await requireProjectGitWorkbench(event, false, candidate.projectId).validateDeliveryScope(candidate.projectId);
        return open({ projectId: candidate.projectId });
      }
      if (typeof candidate.conversationId !== 'string' || !candidate.conversationId.trim()) throw new TypeError('代码交付会话身份无效。');
      return open({ projectId: candidate.projectId, conversationId: candidate.conversationId });
    }
    if (typeof candidate.taskId !== 'string' || !candidate.taskId.trim() || candidate.projectId !== undefined || candidate.conversationId !== undefined) throw new TypeError('代码交付任务身份无效。');
    if (candidate.workspaceId !== undefined && candidate.workspaceId !== null && (typeof candidate.workspaceId !== 'string' || !candidate.workspaceId.trim())) throw new TypeError('代码交付工作区身份无效。');
    if (!preload && typeof candidate.workspaceId === 'string') {
      const context = { taskId: candidate.taskId, workspaceId: candidate.workspaceId };
      mainWindowTaskGitContexts.set(requestingWindow.id, context);
      broadcastTaskGitDeliveryCurrentContext(context);
    }
    return open(typeof candidate.workspaceId === 'string' ? { taskId: candidate.taskId } : await resolveTaskGitDeliveryTarget(candidate.taskId), typeof candidate.workspaceId === 'string' ? candidate.workspaceId : undefined);
  });
  /** 受信任页面只上报实际绘制帧，毫秒值写入现有诊断日志。 */
  ipcMain.on('zeus:task-git-delivery:frame', (event, input: { kind?: unknown; durationMs?: unknown; reduceMotion?: unknown }) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed() || event.senderFrame !== event.sender.mainFrame || (!windows.has(window) && !taskGitDeliveryTargetByWindowId.has(window.id) && !projectGitDiffWindows.has(window)) || !input) return;
    if (input.kind === 'surface' || input.kind === 'window') {
      taskGitDeliveryPresentations.get(window)?.frame(input.reduceMotion !== false);
    }
    if (input.kind === 'window') {
      const pending = taskGitDeliveryFirstFrames.get(window.id);
      if (!pending || !window.isVisible()) return;
      taskGitDeliveryFirstFrames.delete(window.id);
      traceApplicationStartup('git_delivery_window_first_frame', JSON.stringify({ durationMs: Math.round((performance.now() - pending.startedAt) * 100) / 100, mode: pending.mode }), window.id);
    } else if (input.kind === 'diff' && typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs >= 0 && input.durationMs <= 600_000) {
      traceApplicationStartup('git_diff_click_to_content', JSON.stringify({ durationMs: Math.round(input.durationMs * 100) / 100 }), window.id);
    }
  });
  /** 仅主窗口或当前任务的交付窗口可以打开任务文件差异。 */
  ipcMain.handle('zeus:task-git-diff:open', async (event, input: unknown) => {
    /** 校验来源主框架，防止子框架借用窗口权限。 */
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || event.senderFrame !== event.sender.mainFrame) throw new Error('任务差异请求来自不受信任的窗口。');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('任务差异窗口请求无效。');
    /** 所有必填业务身份必须有效；路径读取仍由 Core 的工作区边界校验。 */
    const candidate = input as Record<string, unknown>;
    for (const key of ['taskId', 'workspaceId', 'path'] as const) {
      if (typeof candidate[key] !== 'string' || !candidate[key].trim() || candidate[key].includes('\0')) throw new TypeError(`任务差异窗口缺少有效的 ${key}。`);
    }
    if (candidate.kind !== 'task-git' || (candidate.scope !== 'working' && candidate.scope !== 'committed')) throw new TypeError('任务差异比较范围无效。');
    if (!windows.has(requestingWindow) && taskGitDeliveryTargetByWindowId.get(requestingWindow.id)?.taskId !== candidate.taskId) throw new Error('任务差异请求与交付窗口任务不符。');
    return openProjectGitDiffWindow(requestingWindow, { kind: 'task-git', taskId: candidate.taskId as string, workspaceId: candidate.workspaceId as string, path: candidate.path as string, scope: candidate.scope });
  });
  ipcMain.handle('zeus:project-git-diff:open', async (event, input: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || event.senderFrame !== event.sender.mainFrame) throw new Error('仓库差异窗口请求来自不受信任的窗口。');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('仓库差异窗口请求无效。');
    const candidate = input as Record<string, unknown>;
    const required = ['projectId', 'repositoryId', 'filePath'] as const;
    for (const key of required) if (typeof candidate[key] !== 'string') throw new TypeError(`仓库差异窗口缺少 ${key}。`);
    requireProjectGitWorkbench(event, false, candidate.projectId as string);
    /** 会话范围必须与仓库身份一致，服务端继续核验项目归属和真实目录。 */
    if (
      candidate.conversationId !== undefined &&
      (typeof candidate.conversationId !== 'string' ||
        !candidate.conversationId ||
        (candidate.repositoryId !== `conversation:${candidate.conversationId}` && !(candidate.repositoryId as string).startsWith(`conversation:${candidate.conversationId}:`)))
    )
      throw new TypeError('会话工作树身份不匹配。');
    /** 快照上限沿用 Git 读取的 20 MiB；仅解析补丁，不执行其内容。 */
    let snapshot: GitDiffSummary | undefined;
    if (candidate.diffText !== undefined) {
      if (typeof candidate.diffText !== 'string' || Buffer.byteLength(candidate.diffText, 'utf8') > 20 * 1024 * 1024 || !candidate.filePath || (candidate.filePath as string).includes('\0'))
        throw new TypeError('差异快照内容或文件身份无效。');
      /** 只把双击文件交给新窗口，重命名与删除同时匹配旧路径。 */
      const fileDiffs = parseGitUnifiedDiff(candidate.diffText).filter((file) => file.newPath === candidate.filePath || file.oldPath === candidate.filePath);
      if (fileDiffs.length !== 1) throw new TypeError('差异快照必须包含唯一的所选文件。');
      snapshot = { isRepository: true, files: [candidate.filePath as string], diffText: '', fileDiffs };
    }
    const stage = candidate.stage === 'staged' || candidate.stage === 'unstaged' ? candidate.stage : 'combined';
    return openProjectGitDiffWindow(
      activeSystemWindow(requestingWindow),
      {
        kind: 'project-git',
        projectId: candidate.projectId as string,
        conversationId: candidate.conversationId as string | undefined,
        repositoryId: candidate.repositoryId as string,
        path: candidate.filePath as string,
        stage,
        ...(typeof candidate.commitHash === 'string' && candidate.commitHash ? { commitHash: candidate.commitHash } : {}),
        ...(typeof candidate.comparisonRef === 'string' && candidate.comparisonRef ? { comparisonRef: candidate.comparisonRef } : {}),
        ...(candidate.comparisonMode === 'working-tree' ? { comparisonMode: 'working-tree' as const } : candidate.comparisonMode === 'current' ? { comparisonMode: 'current' as const } : {}),
      },
      snapshot,
    );
  });
  ipcMain.handle('zeus:project-git-diff:load-snapshot', (event) => {
    /** 快照只能由所属系统窗口的主框架读取，调用方不能指定其他窗口。 */
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || event.senderFrame !== event.sender.mainFrame) throw new Error('差异快照请求来自不受信任窗口。');
    /** 窗口关闭时立即释放其只读内容。 */
    const snapshot = projectGitDiffSnapshots.get(requestingWindow.id);
    if (!snapshot) throw new Error('当前窗口没有差异快照。');
    return snapshot;
  });
  ipcMain.handle('zeus:project-git:load-workbench', (event, projectId: unknown, includePatches: unknown = true, deliveryOnly: unknown = false) => {
    if (typeof projectId !== 'string' || typeof includePatches !== 'boolean' || typeof deliveryOnly !== 'boolean') throw new TypeError('项目 Git 工作台请求缺少项目身份或读取范围无效。');
    return requireProjectGitWorkbench(event, false, projectId).loadWorkbench(projectId, includePatches, deliveryOnly);
  });
  /** 分支查询沿用项目 Git 的可信窗口与项目归属校验。 */
  ipcMain.handle('zeus:project-git:load-branches', (event, projectId: unknown, includeReferences: unknown) => {
    if (typeof projectId !== 'string' || typeof includeReferences !== 'boolean') throw new TypeError('项目 Git 分支请求缺少项目身份或读取范围无效。');
    return requireProjectGitWorkbench(event, false, projectId).loadBranches(projectId, includeReferences);
  });
  ipcMain.handle('zeus:project-git:load-history', (event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('历史请求无效。');
    const candidate = input as Record<string, unknown>;
    if (typeof candidate.projectId !== 'string' || typeof candidate.repositoryId !== 'string' || typeof candidate.offset !== 'number' || (candidate.ref !== undefined && typeof candidate.ref !== 'string'))
      throw new TypeError('历史请求参数无效。');
    return requireProjectGitWorkbench(event, false, candidate.projectId).loadHistory(candidate.projectId, candidate.repositoryId, candidate.offset, candidate.ref as string | undefined, candidate.filters);
  });
  /** Log 的路径树、提交详情辅助数据和 Shelf 使用同一项目读权限。 */
  ipcMain.handle('zeus:project-git:load-log-info', (event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Invalid Git Log request.');
    const { projectId, repositoryId, query } = input as Record<string, unknown>;
    if (typeof projectId !== 'string' || typeof repositoryId !== 'string') throw new TypeError('Select a project repository.');
    return requireProjectGitWorkbench(event, false, projectId).loadLogInfo(projectId, repositoryId, query);
  });
  /** 双向比较沿用历史读权限，并由仓库服务校验分支与筛选范围。 */
  ipcMain.handle('zeus:project-git:load-branch-comparison', (event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Invalid branch comparison request.');
    const { projectId, repositoryId, query } = input as Record<string, unknown>;
    if (typeof projectId !== 'string' || typeof repositoryId !== 'string') throw new TypeError('Select a project repository to compare.');
    return requireProjectGitWorkbench(event, false, projectId).loadBranchComparison(projectId, repositoryId, query);
  });
  /** 操作历史属于只读入口，仍要求可信主框架和项目身份。 */
  ipcMain.handle('zeus:project-git:load-operations', (event, input: unknown) => {
    /** 与现有工作台读取共用发送者验证。 */
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('操作历史请求无效。');
    /** Renderer 只允许指定项目和服务端签发的分页位置。 */
    const candidate = input as Record<string, unknown>;
    if (typeof candidate.projectId !== 'string' || (candidate.cursor !== undefined && typeof candidate.cursor !== 'string')) throw new TypeError('操作历史请求参数无效。');
    return requireProjectGitWorkbench(event, false, candidate.projectId).loadOperations(candidate.projectId, candidate.cursor as string | undefined, activeMainCommandLedger());
  });
  ipcMain.handle('zeus:project-git:load-commit', (event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('项目 Git 提交请求无效。');
    const candidate = input as Record<string, unknown>;
    if (typeof candidate.projectId !== 'string' || typeof candidate.repositoryId !== 'string' || typeof candidate.commitHash !== 'string') throw new TypeError('项目 Git 提交请求身份无效。');
    return requireProjectGitWorkbench(event, false, candidate.projectId).loadCommit(candidate.projectId, candidate.repositoryId, candidate.commitHash);
  });
  /** 推送预览只允许受信窗口读取，并在 IPC 边界拒绝畸形输入。 */
  ipcMain.handle('zeus:project-git:load-push-preview', (event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('推送预览请求无效。');
    /** 项目和仓库身份必须由已有解析器核对。 */
    const candidate = input as Record<string, unknown>;
    if (typeof candidate.projectId !== 'string' || typeof candidate.repositoryId !== 'string' || !candidate.selection || typeof candidate.selection !== 'object' || Array.isArray(candidate.selection))
      throw new TypeError('推送预览参数无效。');
    /** 每个输入字段显式检查，不能直接信任类型断言。 */
    const selection = candidate.selection as Record<string, unknown>;
    if (
      typeof selection.sourceBranch !== 'string' ||
      typeof selection.remote !== 'string' ||
      typeof selection.targetBranch !== 'string' ||
      (selection.offset !== undefined && typeof selection.offset !== 'number') ||
      (selection.sourceRevision !== undefined && (typeof selection.sourceRevision !== 'string' || !/^[a-f0-9]{40,64}$/u.test(selection.sourceRevision)))
    )
      throw new TypeError('推送预览参数无效。');
    return requireProjectGitWorkbench(event, false, candidate.projectId).loadPushPreview(candidate.projectId, candidate.repositoryId, {
      sourceBranch: selection.sourceBranch,
      sourceRevision: selection.sourceRevision as string | undefined,
      remote: selection.remote,
      targetBranch: selection.targetBranch,
      offset: selection.offset as number | undefined,
    });
  });
  ipcMain.handle('zeus:project-git:load-comparison', (event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('项目 Git 比较请求无效。');
    const candidate = input as Record<string, unknown>;
    if (
      typeof candidate.projectId !== 'string' ||
      typeof candidate.repositoryId !== 'string' ||
      typeof candidate.ref !== 'string' ||
      (candidate.mode !== 'current' && candidate.mode !== 'working-tree' && candidate.mode !== 'staged' && candidate.mode !== 'unstaged')
    ) {
      throw new TypeError('项目 Git 比较请求身份无效。');
    }
    if ((candidate.path !== undefined && typeof candidate.path !== 'string') || (candidate.summaryOnly !== undefined && typeof candidate.summaryOnly !== 'boolean')) throw new TypeError('项目 Git 比较范围无效。');
    return requireProjectGitWorkbench(event, false, candidate.projectId).loadComparison(
      candidate.projectId,
      candidate.repositoryId,
      candidate.ref,
      candidate.mode,
      candidate.path as string | undefined,
      candidate.summaryOnly as boolean | undefined,
    );
  });
  ipcMain.handle('zeus:project-git:cancel-action', (event, repositoryId: unknown) => {
    requireProjectGitWorkbench(event, true);
    if (typeof repositoryId !== 'string') throw new TypeError('仓库身份无效。');
    const controller = projectGitOperations.get(event.sender.id)?.get(repositoryId);
    controller?.abort();
    return { cancelled: Boolean(controller) };
  });
  ipcMain.handle('zeus:project-git:execute-action', (event, request: MainCommandRequest) => {
    const workbench = requireProjectGitWorkbench(event, true);
    return activeMainCommandLedger().execute(request, 'desktop.project_git.execute_action', async (input, command) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('项目 Git 动作请求无效。');
      const candidate = input as Record<string, unknown>;
      if (typeof candidate.projectId !== 'string' || typeof candidate.repositoryId !== 'string' || !candidate.action || typeof candidate.action !== 'object' || Array.isArray(candidate.action)) {
        throw new TypeError('项目 Git 动作请求身份无效。');
      }
      requireProjectGitWorkbench(event, true, candidate.projectId);
      const ownerOperations = projectGitOperations.get(event.sender.id) ?? new Map<string, AbortController>();
      projectGitOperations.set(event.sender.id, ownerOperations);
      if (ownerOperations.has(candidate.repositoryId)) throw new Error('该仓库已有操作正在执行。');
      const controller = new AbortController();
      ownerOperations.set(candidate.repositoryId, controller);
      const abortOnClose = () => controller.abort();
      event.sender.once('destroyed', abortOnClose);
      try {
        return await workbench.execute(
          candidate.projectId,
          candidate.repositoryId,
          candidate.action,
          async (repository, action) => {
            const dangerous =
              action.type === 'subtree' ||
              (action.type === 'push' && action.forceWithLease) ||
              (action.type === 'update' && action.strategy === 'reset') ||
              action.type === 'drop_stash' ||
              action.type === 'delete_branch' ||
              action.type === 'abort_integration' ||
              action.type === 'skip_integration';
            if (dangerous) {
              const owner = BrowserWindow.fromWebContents(event.sender);
              if (!owner || owner.isDestroyed()) throw new Error('操作窗口已关闭。');
              const effect =
                action.type === 'subtree'
                  ? `Subtree ${action.operation}: ${action.path} ↔ ${action.remote}/${action.branch}. Add and pull create local commits. Push updates the remote branch.`
                  : action.type === 'push'
                    ? 'Force Push may rewrite remote history.'
                    : action.type === 'update'
                      ? 'Reset moves the current branch and discards unprotected local changes.'
                      : action.type === 'drop_stash'
                        ? `Permanently drop ${action.stashRef}.`
                        : action.type === 'delete_branch'
                          ? `Delete local branch '${action.branchName}'.`
                          : action.type === 'skip_integration'
                            ? `Skip the current ${action.kind} commit and discard its conflict resolution changes.`
                            : `Abort the current ${action.kind} and discard its conflict resolution changes.`;
              const confirmation = await dialog.showMessageBox(owner, {
                type: 'warning',
                title: 'Confirm Git Operation',
                message: effect,
                detail: `Repository: ${repository.localPath}\nCurrent branch: ${repository.branch}`,
                buttons: ['Cancel', 'Confirm'],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
              });
              if (confirmation.response !== 1) throw new Error('已取消 Git 操作，尚未修改仓库。');
            }
            requireProjectGitWorkbench(event, true, candidate.projectId as string);
            controller.signal.throwIfAborted();
            await command.markWriteStarted();
          },
          controller.signal,
          command.recordExecutionCommand,
        );
      } finally {
        event.sender.removeListener('destroyed', abortOnClose);
        ownerOperations.delete(candidate.repositoryId);
        if (!ownerOperations.size) projectGitOperations.delete(event.sender.id);
      }
    });
  });
  /** 隐藏窗口保留接纳请求，接纳成功后允许关闭，失败时恢复原窗口。 */
  ipcMain.handle('zeus:task-git-delivery:submission-state', (event, state: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    /** 只允许创建时绑定的交付窗口改变自身可见性。 */
    const target = requestingWindow ? taskGitDeliveryTargetByWindowId.get(requestingWindow.id) : undefined;
    if (!requestingWindow || requestingWindow.isDestroyed() || !target || event.senderFrame !== event.sender.mainFrame) throw new Error('当前窗口不是受信任的代码交付窗口。');
    if (state !== 'pending' && state !== 'accepted' && state !== 'failed') throw new Error('交付请求状态无效。');
    if (state === 'pending') {
      taskGitDeliverySubmissions.set(requestingWindow.id, 'pending');
      taskGitDeliveryPresentations.get(requestingWindow)?.hide();
    } else if (state === 'accepted') {
      taskGitDeliverySubmissions.set(requestingWindow.id, 'accepted');
    } else if (taskGitDeliverySubmissions.delete(requestingWindow.id)) revealTaskGitDeliveryWindow(requestingWindow);
    return { state };
  });
  ipcMain.handle('zeus:task-git-delivery:close', (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    /** 关闭操作使用创建时范围，所有交付窗口采用同一行为。 */
    const target = requestingWindow ? taskGitDeliveryTargetByWindowId.get(requestingWindow.id) : undefined;
    if (!requestingWindow || requestingWindow.isDestroyed() || !target || event.senderFrame !== event.sender.mainFrame) throw new Error('当前窗口不是受信任的代码交付窗口。');
    requestingWindow.close();
    return { ...target, closed: true };
  });
  ipcMain.handle('zeus:task-git-delivery:get-current-context', (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !taskGitDeliveryTargetByWindowId.has(requestingWindow.id) || event.senderFrame !== event.sender.mainFrame) throw new Error('当前会话上下文请求来自不受信任的代码交付窗口。');
    return taskGitDeliveryWindowContext(requestingWindow);
  });
  ipcMain.on('zeus:task-git-delivery:current-context-changed', (event, value: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    const context = normalizeTaskGitDeliveryContext(value);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !context) return;
    mainWindowTaskGitContexts.set(requestingWindow.id, context);
    if (requestingWindow.isFocused() || requestingWindow === mainWindow) broadcastTaskGitDeliveryCurrentContext(context);
  });
  ipcMain.on('zeus:task-git-delivery:changed', (event, taskId: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    const ownedTaskId = requestingWindow ? taskGitDeliveryTargetByWindowId.get(requestingWindow.id)?.taskId : undefined;
    if (!ownedTaskId || taskId !== ownedTaskId) return;
    for (const window of windows) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('zeus:task-git-delivery:changed', ownedTaskId);
    }
  });
  ipcMain.handle('zeus:task-git-delivery:open-conversation', async (event, input: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    /** 只能从实际交付窗口打开同一任务或项目的冲突会话。 */
    const owned = requestingWindow ? taskGitDeliveryTargetByWindowId.get(requestingWindow.id) : undefined;
    if (!owned || !input || typeof input !== 'object' || Array.isArray(input)) throw new Error('冲突处理会话请求来自不受信任的代码交付窗口。');
    const candidate = input as { taskId?: unknown; projectId?: unknown; conversationId?: unknown };
    if (typeof candidate.conversationId !== 'string' || !candidate.conversationId.trim() || (owned.taskId !== undefined ? candidate.taskId !== owned.taskId : candidate.projectId !== owned.projectId))
      throw new TypeError('冲突处理会话身份无效。');
    await requestMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error('Zeus 主窗口当前不可用。');
    revealMainWindow(mainWindow);
    if (owned.taskId !== undefined) mainWindow.webContents.send('zeus:task-git-delivery:open-conversation', { taskId: owned.taskId, conversationId: candidate.conversationId });
    else sendConversationNotification(mainWindow, { projectId: owned.projectId, conversationId: candidate.conversationId });
    return { opened: true };
  });
  ipcMain.handle('zeus:menu-bar-usage:hide', (event) => {
    requireMenuBarUsageWindow(event);
    hideMenuBarUsageWindow();
    return { hidden: true };
  });
  /** 只接受浮窗的内容高度，尺寸与位置都由托盘锚点和屏幕可用区域决定。 */
  ipcMain.handle('zeus:menu-bar-usage:resize', (event, requestedHeight: unknown) => {
    const window = requireMenuBarUsageWindow(event);
    if (typeof requestedHeight !== 'number' || !Number.isFinite(requestedHeight) || requestedHeight <= 0) throw new TypeError('菜单栏用量浮窗高度无效。');
    /** 隐藏窗口也可先测量内容，打开时再按点击所在的屏幕定位。 */
    menuBarUsageLayout.contentHeight = Math.ceil(requestedHeight);
    const { anchor } = menuBarUsageLayout;
    const placement = anchor && resolveMenuBarUsageWindowPlacement(anchor, menuBarUsageLayout.contentHeight);
    if (placement) positionMenuBarUsageWindow(window, placement);
    const { width, height } = window.getBounds();
    return { width, height };
  });
  /** 菜单栏窗口负责提供明细内容和屏幕锚点，主进程创建独立透明窗口。 */
  ipcMain.handle('zeus:menu-bar-usage:cost-detail-show', async (event, input: unknown) => {
    requireMenuBarUsageWindow(event);
    const payload = normalizeMenuBarUsageCostDetailPayload(input);
    cancelMenuBarUsageCostDetailHide();
    menuBarUsageCostDetailPayload = payload;
    /** 已存在的窗口先隐藏并恢复完整测量高度，避免上一次收缩尺寸限制新内容。 */
    const existingWindow = menuBarUsageCostDetailWindow;
    if (existingWindow && !existingWindow.isDestroyed()) {
      existingWindow.hide();
      existingWindow.setBounds(resolveMenuBarUsageCostDetailMeasurementBounds(payload.anchor), false);
    }
    await createMenuBarUsageCostDetailWindow();
    // 等待窗口创建期间可能已关闭或切换指标，旧请求不能再次发布已失效的详情。
    if (menuBarUsageCostDetailPayload !== payload) return { shown: false };
    broadcastMenuBarUsageCostDetailPayload(payload);
    return { shown: true };
  });
  /** 两个费用浮层相关窗口均可延迟关闭，主进程统一处理跨窗口指针间隙。 */
  ipcMain.handle('zeus:menu-bar-usage:cost-detail-schedule-hide', (event) => {
    requireMenuBarUsageCostDetailParticipant(event);
    scheduleMenuBarUsageCostDetailHide();
    return { scheduled: true };
  });
  /** 指针进入触发器或明细窗口时取消尚未执行的关闭。 */
  ipcMain.handle('zeus:menu-bar-usage:cost-detail-cancel-hide', (event) => {
    requireMenuBarUsageCostDetailParticipant(event);
    cancelMenuBarUsageCostDetailHide();
    return { cancelled: true };
  });
  /** 点击取消固定、按下 Escape 或外部点击时立即关闭费用明细。 */
  ipcMain.handle('zeus:menu-bar-usage:cost-detail-hide', (event) => {
    requireMenuBarUsageCostDetailParticipant(event);
    hideMenuBarUsageCostDetailWindow();
    return { hidden: true };
  });
  /** 独立费用窗口启动时读取当前内容；其他窗口不能获取该数据。 */
  ipcMain.handle('zeus:menu-bar-usage:cost-detail-get', (event) => {
    requireMenuBarUsageCostDetailWindow(event);
    return menuBarUsageCostDetailPayload ?? null;
  });
  /** Renderer 按真实内容请求窗口尺寸，主进程负责限制尺寸并按屏幕锚点定位。 */
  ipcMain.handle('zeus:menu-bar-usage:cost-detail-resize', (event, requestedWidth: unknown, requestedHeight: unknown) => {
    const window = requireMenuBarUsageCostDetailWindow(event);
    return resizeMenuBarUsageCostDetailWindow(window, requestedWidth, requestedHeight);
  });
  ipcMain.handle('zeus:menu-bar-usage:show-main', async (event) => {
    requireMenuBarUsageWindow(event);
    hideMenuBarUsageWindow();
    await requestMainWindow();
    return { shown: !fatalStartup };
  });
  ipcMain.handle('zeus:menu-bar-usage:open-settings', async (event, category: unknown) => {
    requireMenuBarUsageWindow(event);
    if (category !== 'usage' && category !== 'runtime') throw new TypeError('菜单栏用量浮窗设置目标无效。');
    await openSettingsFromMenuBarUsage(category);
    return { opened: !fatalStartup, category };
  });
  ipcMain.handle('zeus:menu-bar-usage:quit', (event) => {
    requireMenuBarUsageWindow(event);
    hideMenuBarUsageWindow();
    app.quit();
    return { quitting: true };
  });
  /** 工作树清单来自实际 Git 登记；只允许主窗口使用项目源码入口。 */
  ipcMain.handle('zeus:project-source:list-worktrees', async (event, projectId: unknown) => {
    requireProjectSourceWorkspace(event);
    if (typeof projectId !== 'string' || !projectId.trim()) throw new TypeError('项目身份无效。');
    return listProjectSourceWorktrees(await loadProjectIdentity(projectId));
  });
  /** 只核对本窗口已获授权的项目或工作树身份，磁盘路径取自主进程。 */
  ipcMain.handle('zeus:project-source:missing-worktrees', async (event, projectId: unknown, sourceIds: unknown) => {
    requireProjectSourceWorkspace(event);
    if (typeof projectId !== 'string' || !projectId.trim() || !Array.isArray(sourceIds) || !sourceIds.every((id) => typeof id === 'string')) throw new TypeError('源码工作树身份无效。');
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner.isDestroyed() || event.senderFrame !== event.sender.mainFrame) throw new Error('源码工作树核对请求来自不受信任窗口。');
    const ids = new Set(sourceIds);
    const roots = new Set<string>();
    if (ids.has(projectId)) roots.add((await loadProjectIdentity(projectId)).localPath);
    for (const workspace of fileSourceWorkspaces.get(owner)?.workspaces.values() ?? []) {
      if (workspace.ownerProjectId === projectId && ids.has(workspace.project.id)) roots.add(workspace.project.localPath);
    }
    return findMissingSourceRoots(roots);
  });
  /** 切换只登记目录身份，不产生文件修改或 Git checkout。 */
  ipcMain.handle('zeus:project-source:select-worktree', async (event, input: { projectId?: unknown; worktreeId?: unknown }) => {
    requireProjectSourceWorkspace(event);
    if (typeof input?.projectId !== 'string' || typeof input.worktreeId !== 'string') throw new TypeError('工作树选择无效。');
    /** 目录授权始终属于发起选择的主窗口。 */
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner.isDestroyed() || !windows.has(owner) || event.senderFrame !== event.sender.mainFrame) throw new Error('工作树选择来自不可用的源码窗口。');
    /** 返回项目目录不依赖其他工作树是否仍可读取。 */
    const project = await loadProjectIdentity(input.projectId);
    if (input.worktreeId === 'project') return registerSourceWorkspace(owner, project, await realpath(project.localPath), '');
    /** 点击时重新确认登记和目录仍存在，不使用 Renderer 提交的路径。 */
    const choices = await listProjectSourceWorktrees(project);
    const choice = choices.find((entry) => entry.id === input.worktreeId);
    if (!choice) throw new Error('工作树已不存在，请刷新后重新选择。');
    if (owner.isDestroyed()) throw new Error('源码窗口已关闭。');
    return registerSourceWorkspace(owner, project, choice.localPath, '');
  });
  ipcMain.handle('zeus:project-source:list-directory', (event, input: { projectId?: unknown; relativePath?: unknown }) => {
    const service = requireProjectSourceWorkspace(event);
    if (typeof input?.projectId !== 'string' || (input.relativePath !== undefined && typeof input.relativePath !== 'string')) throw new TypeError('项目源码目录请求无效。');
    return service.listDirectory(input.projectId, input.relativePath ?? '');
  });
  ipcMain.handle('zeus:project-source:search', (event, input: { projectId?: unknown; query?: unknown }) => {
    const service = requireProjectSourceWorkspace(event);
    if (typeof input?.projectId !== 'string' || typeof input.query !== 'string') throw new TypeError('项目源码搜索请求无效。');
    return service.search(input.projectId, input.query);
  });
  ipcMain.handle('zeus:project-source:search-content', (event, input: { projectId?: unknown; query?: unknown; contentOnly?: unknown; caseSensitive?: unknown; wholeWord?: unknown }) => {
    /** 搜索继续使用原窗口的项目文件访问授权。 */
    const service = requireProjectSourceWorkspace(event);
    if (typeof input?.projectId !== 'string' || typeof input.query !== 'string') throw new TypeError('项目源码内容搜索请求无效。');
    for (const option of [input.contentOnly, input.caseSensitive, input.wholeWord]) if (option !== undefined && typeof option !== 'boolean') throw new TypeError('项目源码内容搜索选项无效。');
    return service.searchContent(input.projectId, input.query, { contentOnly: input.contentOnly === true, caseSensitive: input.caseSensitive === true, wholeWord: input.wholeWord === true });
  });
  ipcMain.handle('zeus:project-source:read-file', (event, input: { projectId?: unknown; relativePath?: unknown }) => {
    const service = requireProjectSourceWorkspace(event);
    if (typeof input?.projectId !== 'string' || typeof input.relativePath !== 'string') throw new TypeError('项目源码读取请求无效。');
    return service.readFile(input.projectId, input.relativePath);
  });
  /** 源码变更标记只读取当前窗口授权的文件基线。 */
  ipcMain.handle('zeus:project-source:git-baseline', (event, input: { projectId?: unknown; relativePath?: unknown }) => {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error('源码基线请求来自不受信框架。');
    /** 使用源码服务解析项目或窗口内的工作树身份。 */
    const service = requireProjectSourceWorkspace(event);
    if (typeof input?.projectId !== 'string' || typeof input.relativePath !== 'string') throw new TypeError('项目源码基线读取请求无效。');
    return service.readGitBaseline(input.projectId, input.relativePath);
  });
  ipcMain.handle('zeus:project-source:prepare-preview', async (event, input: import('@zeus/shared').ProjectSourcePreviewRequest) => {
    requireProjectSourceWorkspace(event);
    /** 预览能力只提供给受信主框架，iframe 不能申请项目授权。 */
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || event.senderFrame !== event.sender.mainFrame) throw new Error('源码预览请求来自不受信框架。');
    /** 效果预览与文本保存共用当前窗口的工作树权限。 */
    const previews = fileSourceWorkspaces.get(window)?.previews ?? projectSourcePreviews;
    if (!sourcePreviewOwners.has(window.id)) {
      sourcePreviewOwners.add(window.id);
      window.once('closed', () => {
        sourcePreviewOwners.delete(window.id);
        previews.release(window.id);
      });
    }
    /** 窗口可能在项目读取期间关闭，迟到授权必须立即撤销。 */
    const grant = await previews.prepare(window.id, input);
    if (window.isDestroyed()) {
      previews.release(window.id);
      throw new Error('源码预览窗口已经关闭。');
    }
    return grant;
  });
  ipcMain.handle('zeus:project-source:release-preview', (event, ids: string[]) => {
    requireProjectSourceWorkspace(event);
    /** 释放请求不能撤销其他窗口的资源。 */
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || event.senderFrame !== event.sender.mainFrame || !Array.isArray(ids) || ids.length > 24 || ids.some((id) => typeof id !== 'string')) throw new Error('源码预览释放请求无效。');
    fileSourceWorkspaces.get(window)?.previews.release(window.id, ids);
    projectSourcePreviews.release(window.id, ids);
  });
  ipcMain.handle('zeus:project-source:blame', async (event, input: { projectId?: unknown; relativePath?: unknown; ref?: unknown; expectedSha256?: unknown }) => {
    requireProjectSourceWorkspace(event);
    if (typeof input?.projectId !== 'string' || typeof input.relativePath !== 'string' || (input.ref !== undefined && typeof input.ref !== 'string') || (input.expectedSha256 !== undefined && typeof input.expectedSha256 !== 'string')) {
      throw new TypeError('项目源码 blame 请求无效。');
    }
    /** 当前窗口决定根目录，不能用另一窗口的临时身份换取权限。 */
    const window = BrowserWindow.fromWebContents(event.sender)!;
    const projectRoot = await (fileSourceWorkspaces.get(window)?.loadRoot ?? loadProjectRootForSourceWorkspace)(input.projectId);
    return getFileBlame(projectRoot, input.relativePath, typeof input.ref === 'string' && input.ref.trim() ? input.ref : undefined, input.expectedSha256);
  });
  ipcMain.handle('zeus:conversation-resource:blame', (event, input: ConversationResourceRequest & { expectedSha256: string }) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || event.senderFrame !== event.sender.mainFrame) throw new Error('源码归属请求来自不受信窗口。');
    if (!input || typeof input.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(input.expectedSha256)) throw new TypeError('源码版本校验参数无效。');
    return loadConversationSourceBlame(input, conversationResourceOpenServices(requestingWindow));
  });
  ipcMain.handle('zeus:project-source:save-file', (event, request: MainCommandRequest<SaveProjectSourceFileInput>) => {
    const workspace = requireProjectSourceWorkspace(event);
    return activeMainCommandLedger().execute(request, 'desktop.project_source.save_file', async (input, command) => {
      if (!input || typeof input.projectId !== 'string' || typeof input.relativePath !== 'string' || typeof input.content !== 'string' || !input.expectedRevision || typeof input.expectedRevision.sha256 !== 'string') {
        throw new TypeError('项目源码保存请求无效。');
      }
      return workspace.saveFile(input, () => command.markWriteStarted());
    });
  });
  ipcMain.handle('zeus:project-source:create-entry', async (event, request: MainCommandRequest<CreateProjectSourceEntryInput>) => {
    const workspace = requireProjectSourceWorkspace(event);
    return activeMainCommandLedger().execute(request, 'desktop.project_source.create_entry', async (input, command) => {
      if (!input || typeof input.projectId !== 'string' || typeof input.parentRelativePath !== 'string' || typeof input.name !== 'string' || (input.kind !== 'file' && input.kind !== 'directory')) {
        throw new TypeError('项目源码新建请求无效。');
      }
      const entry = await workspace.createEntry(input, () => command.markWriteStarted());
      auditProjectSourceStructure('create', input.projectId, entry.relativePath);
      return entry;
    });
  });
  ipcMain.handle('zeus:project-source:move-entry', async (event, request: MainCommandRequest<MoveProjectSourceEntryInput>) => {
    const workspace = requireProjectSourceWorkspace(event);
    return activeMainCommandLedger().execute(request, 'desktop.project_source.move_entry', async (input, command) => {
      if (!input || typeof input.projectId !== 'string' || typeof input.relativePath !== 'string' || typeof input.targetParentRelativePath !== 'string' || typeof input.targetName !== 'string') {
        throw new TypeError('项目源码移动请求无效。');
      }
      const entry = await workspace.moveEntry(input, () => command.markWriteStarted());
      auditProjectSourceStructure('move', input.projectId, input.relativePath, entry.relativePath);
      return entry;
    });
  });
  ipcMain.handle('zeus:project-source:trash-entry', async (event, request: MainCommandRequest<TrashProjectSourceEntryInput>) => {
    const workspace = requireProjectSourceWorkspace(event);
    return activeMainCommandLedger().execute(request, 'desktop.project_source.trash_entry', async (input, command) => {
      if (!input || typeof input.projectId !== 'string' || typeof input.relativePath !== 'string') throw new TypeError('项目源码删除请求无效。');
      const result = await workspace.trashEntry(input.projectId, input.relativePath, () => command.markWriteStarted());
      auditProjectSourceStructure('trash', input.projectId, input.relativePath);
      return result;
    });
  });
  ipcMain.handle('zeus:project-source:reveal-entry', async (event, input: { projectId?: unknown; relativePath?: unknown }) => {
    const service = requireProjectSourceWorkspace(event);
    if (typeof input?.projectId !== 'string' || typeof input.relativePath !== 'string') throw new TypeError('项目源码定位请求无效。');
    const path = await service.revealPath(input.projectId, input.relativePath);
    shell.showItemInFolder(path);
    return { revealed: true, relativePath: input.relativePath };
  });
  ipcMain.handle('zeus:project-source:open-external', async (event, input: { projectId?: unknown; relativePath?: unknown }) => {
    const service = requireProjectSourceWorkspace(event);
    if (typeof input?.projectId !== 'string' || typeof input.relativePath !== 'string') throw new TypeError('项目源码外部打开请求无效。');
    const path = await service.revealPath(input.projectId, input.relativePath);
    const error = await shell.openPath(path);
    if (error) throw new Error(error);
    return { opened: true, relativePath: input.relativePath };
  });
  ipcMain.handle('zeus:project-source:watch', async (event, projectId: unknown) => {
    const service = requireProjectSourceWorkspace(event);
    if (typeof projectId !== 'string') throw new TypeError('项目源码监听请求无效。');
    projectSourceWatchers.get(event.sender.id)?.watcher.close();
    const watcher = await service.watch(projectId, (sourceEvent) => {
      if (!event.sender.isDestroyed()) event.sender.send('zeus:project-source-event', sourceEvent);
    });
    projectSourceWatchers.set(event.sender.id, { projectId, watcher });
    return { watching: true, projectId };
  });
  ipcMain.handle('zeus:project-source:unwatch', (event) => {
    requireProjectSourceWorkspace(event);
    projectSourceWatchers.get(event.sender.id)?.watcher.close();
    projectSourceWatchers.delete(event.sender.id);
    return { watching: false };
  });
  ipcMain.on('zeus:renderer-bootstrap-failed', (event, message: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !isTrustedZeusRendererWindow(requestingWindow) || event.senderFrame !== event.sender.mainFrame) return;
    const detail = typeof message === 'string' && message.trim() ? message.trim().slice(0, 500) : 'Renderer bootstrap failed without detail';
    rendererBootstrapMonitor.fail(requestingWindow, new Error(`Renderer bootstrap failed: ${detail}`));
  });
  ipcMain.on('zeus:renderer-startup-span', (event, input: { stage?: unknown; durationMs?: unknown }) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (
      !window ||
      !windows.has(window) ||
      process.env.ZEUS_STARTUP_TIMING !== '1' ||
      !input ||
      !['app_module', 'home_query', 'task_page', 'session_cache'].includes(String(input.stage)) ||
      typeof input.durationMs !== 'number' ||
      !Number.isFinite(input.durationMs) ||
      input.durationMs < 0
    )
      return;
    console.info(`[Zeus startup span] ${input.stage} ${Math.round(input.durationMs)}ms`);
  });
  ipcMain.on('zeus:renderer-home-interactive', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window && windows.has(window)) traceApplicationStartup('renderer_home_interactive');
  });
  /** 只接纳可信工作台的主文档订阅，消费一次窗口启动期间的打开意图。 */
  ipcMain.on('zeus:conversation-notification:ready', (event) => {
    /** 通知对应的窗口不能由页面指定。 */
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed() || !windows.has(window) || !isTrustedZeusRendererWindow(window) || event.senderFrame !== event.sender.mainFrame) return;
    conversationNotificationReady.add(window);
    /** 已经执行过的意图不因重复就绪回执再次打开。 */
    const pending = pendingConversationNotifications.get(window);
    if (!pending) return;
    pendingConversationNotifications.delete(window);
    sendConversationNotification(window, pending);
  });
  ipcMain.on('zeus:renderer-bootstrap-ready', (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !isTrustedZeusRendererWindow(requestingWindow) || event.senderFrame !== event.sender.mainFrame) return;
    desktopFaultMonitor?.ready(requestingWindow);
    // 失败后的迟到通知与重复通知均不能确认 Windows 升级成功。
    if (!rendererBootstrapMonitor.markReady(requestingWindow)) return;
    traceApplicationStartup('renderer_bootstrap_ready');
    if (windows.has(requestingWindow) && process.platform === 'win32' && app.isPackaged && !readOnlyValidationDescriptor) {
      // 界面和后台宿主均实际就绪后才确认升级，启动失败保留未完成事务。
      void rendererRuntimeReady.then(() => completeWindowsReleaseInstall(activeZeusDataLayout().root, app.getVersion())).catch((error: unknown) => console.error('Zeus 更新完成记录写入失败。', error));
    }
  });
  ipcMain.on('zeus:renderer-runtime-failed', (event, message: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !rendererBootstrapMonitor.isReady(requestingWindow)) return;
    const detail = typeof message === 'string' && message.trim() ? message.trim().slice(0, 500) : 'Renderer runtime failed without detail';
    // 界面已完成启动后，运行期错误交给 Renderer 的可恢复页处理；主进程不得把它误判为启动失败并退出整个应用。
    console.error(`Renderer runtime failed: ${detail}`);
  });
  ipcMain.on('zeus:renderer-runtime-log', (event, message: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) return;
    const detail = sanitizeRendererRuntimeLogDetail(message);
    /** 送达迁移沿用现有日志通道，但不能计为运行错误。 */
    let eventName = 'renderer_runtime_error';
    try {
      const diagnostic: unknown = JSON.parse(detail);
      if (diagnostic && typeof diagnostic === 'object' && 'kind' in diagnostic && diagnostic.kind === 'conversation_delivery') eventName = 'conversation_delivery';
    } catch {
      // 普通错误仍按原有文本格式记录。
    }
    if (eventName === 'conversation_delivery') console.info(`Renderer delivery: ${detail}`);
    else console.error(`Renderer operation failed: ${detail}`);
    if (readOnlyValidationDescriptor || dataRootPreparationError !== undefined) return;
    const logDirectory = activeZeusDataLayout().executionHost;
    void mkdir(logDirectory, { recursive: true })
      .then(() =>
        appendFile(
          join(logDirectory, 'host.log'),
          `${JSON.stringify({
            timestamp: new Date().toISOString(),
            event: eventName,
            pid: process.pid,
            detail,
          })}\n`,
          { encoding: 'utf8', mode: 0o600 },
        ),
      )
      .catch((error) => console.error('Zeus Renderer 运行日志写入失败。', error));
  });
  ipcMain.on('zeus:input-suggestion-diagnostic', (event, value: unknown) => {
    /** 只接收本应用拥有的窗口，不接受网页或外部窗口伪造记录。 */
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || readOnlyValidationDescriptor || dataRootPreparationError !== undefined) return;
    /** IPC 白名单只保留已知状态、字数和本次点击的随机身份。 */
    const entry = normalizeInputSuggestionUiDiagnostic(value);
    if (!entry) return;
    inputSuggestionUiDiagnostics ??= createInputSuggestionDiagnosticLog({ directory: activeZeusDataLayout().localLogs, source: 'desktop', appVersion: app.getVersion() });
    inputSuggestionUiDiagnostics.record({ ...entry });
  });
  ipcMain.on('zeus:task-table-layout-dirty-changed', (event, dirty: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) return;
    const keys = unsavedChangeKeysByWindow.get(requestingWindow.id) ?? new Set<string>();
    if (dirty === true) keys.add('task-table-layout');
    else keys.delete('task-table-layout');
    if (keys.size > 0) {
      unsavedChangeKeysByWindow.set(requestingWindow.id, keys);
      taskTableLayoutDirtyWindowIds.add(requestingWindow.id);
    } else {
      unsavedChangeKeysByWindow.delete(requestingWindow.id);
      taskTableLayoutDirtyWindowIds.delete(requestingWindow.id);
    }
  });
  ipcMain.on('zeus:unsaved-change-state', (event, payload: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || (!windows.has(requestingWindow) && !fileSourceWorkspaces.has(requestingWindow)) || !payload || typeof payload !== 'object') return;
    const key = typeof (payload as { key?: unknown }).key === 'string' ? (payload as { key: string }).key.trim() : '';
    if (!/^[a-z0-9:-]{1,80}$/u.test(key)) return;
    const keys = unsavedChangeKeysByWindow.get(requestingWindow.id) ?? new Set<string>();
    if ((payload as { dirty?: unknown }).dirty === true) keys.add(key);
    else keys.delete(key);
    if (keys.size > 0) {
      unsavedChangeKeysByWindow.set(requestingWindow.id, keys);
      taskTableLayoutDirtyWindowIds.add(requestingWindow.id);
    } else {
      unsavedChangeKeysByWindow.delete(requestingWindow.id);
      taskTableLayoutDirtyWindowIds.delete(requestingWindow.id);
    }
  });
  ipcMain.on('zeus:sensitive-request-draft-changed', (event, payload: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !payload || typeof payload !== 'object') return;
    const requestId = typeof (payload as { requestId?: unknown }).requestId === 'string' ? (payload as { requestId: string }).requestId.trim() : '';
    const present = (payload as { present?: unknown }).present === true;
    if (!requestId || requestId.length > 200) return;
    const requestIds = sensitiveRequestDraftIdsByWindow.get(requestingWindow.id) ?? new Set<string>();
    if (present) requestIds.add(requestId);
    else requestIds.delete(requestId);
    if (requestIds.size > 0) sensitiveRequestDraftIdsByWindow.set(requestingWindow.id, requestIds);
    else sensitiveRequestDraftIdsByWindow.delete(requestingWindow.id);
  });
  // 只接收可信主窗口的终端焦点通知，避免影响其他窗口。
  ipcMain.on('zeus:terminal-activity-changed', (event, active: unknown) => {
    /** 按 Renderer 所属窗口隔离快捷键归属。 */
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || typeof active !== 'boolean') return;
    terminalActivityByWindow.set(requestingWindow.id, active);
  });
  ipcMain.on('zeus:session-context-activity-changed', (event, payload: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !payload || typeof payload !== 'object') return;
    const value = payload as { active?: unknown; kind?: unknown; ownerConversationId?: unknown };
    const kind = value.kind;
    if (kind !== 'browser' && kind !== 'subagents' && kind !== 'plan' && kind !== 'source' && kind !== 'turn_diff' && kind !== 'question' && kind !== 'none') return;
    sessionContextActivityByWindow.set(requestingWindow.id, {
      active: value.active === true && kind !== 'none',
      kind,
      ...(typeof value.ownerConversationId === 'string' && value.ownerConversationId.length <= 200 ? { ownerConversationId: value.ownerConversationId } : {}),
    });
  });
  ipcMain.on('zeus:app-close-layer-activity-changed', (event, active: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !isTrustedZeusRendererWindow(requestingWindow) || typeof active !== 'boolean') return;
    if (active) appCloseLayerActivityByWindow.set(requestingWindow.id, true);
    else appCloseLayerActivityByWindow.delete(requestingWindow.id);
  });
  ipcMain.on('zeus:task-table-layout-close-resolution', (event, resolution: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) return;
    const proceed = Boolean(resolution && typeof resolution === 'object' && (resolution as { proceed?: unknown }).proceed === true);
    if (!proceed) {
      pendingTaskTableLayoutWindowCloseIds.delete(requestingWindow.id);
      taskTableLayoutQuitPending = false;
      taskTableLayoutQuitApproved = false;
      return;
    }
    taskTableLayoutDirtyWindowIds.delete(requestingWindow.id);
    unsavedChangeKeysByWindow.delete(requestingWindow.id);
    taskTableLayoutCloseApprovedWindowIds.add(requestingWindow.id);
    if (taskTableLayoutQuitPending) {
      if (taskTableLayoutDirtyWindowIds.size === 0) {
        taskTableLayoutQuitApproved = true;
        taskTableLayoutQuitPending = false;
        app.quit();
      }
      return;
    }
    if (pendingTaskTableLayoutWindowCloseIds.delete(requestingWindow.id)) requestingWindow.close();
  });
  ipcMain.on('zeus:unsaved-changes-close-resolution', (event, resolution: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || (!windows.has(requestingWindow) && !fileSourceWorkspaces.has(requestingWindow))) return;
    const proceed = Boolean(resolution && typeof resolution === 'object' && (resolution as { proceed?: unknown }).proceed === true);
    if (!proceed) {
      pendingTaskTableLayoutWindowCloseIds.delete(requestingWindow.id);
      taskTableLayoutQuitPending = false;
      taskTableLayoutQuitApproved = false;
      return;
    }
    taskTableLayoutDirtyWindowIds.delete(requestingWindow.id);
    unsavedChangeKeysByWindow.delete(requestingWindow.id);
    taskTableLayoutCloseApprovedWindowIds.add(requestingWindow.id);
    if (taskTableLayoutQuitPending) {
      if (taskTableLayoutDirtyWindowIds.size === 0) {
        taskTableLayoutQuitApproved = true;
        taskTableLayoutQuitPending = false;
        app.quit();
      }
      return;
    }
    if (pendingTaskTableLayoutWindowCloseIds.delete(requestingWindow.id)) requestingWindow.close();
  });
  ipcMain.handle('zeus:open-external-https-url', (event, url: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) return { opened: false, error: 'external_open_untrusted_sender' };
    return openExternalHttpsUrl({
      url,
      openExternal: (url) => shell.openExternal(url),
    });
  });
  ipcMain.handle('zeus:activate-requesting-window', (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) return { activated: false, error: 'window_activation_untrusted_sender' };
    // 只允许 Renderer 激活自身所属窗口，登录完成后不能借 IPC 指定或抢占其他窗口。
    revealMainWindow(requestingWindow);
    return { activated: true };
  });
  /** 设置页与原生更新窗口共用系统网络读取清单，不把地址或代理选择交给 Renderer。 */
  ipcMain.handle('zeus:release:check-update', async (event) => {
    /** 只有本应用窗口可以发起官方清单读取。 */
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('Release update request came from an untrusted window.');
    if (readOnlyValidationDescriptor) throw new Error('Release update checks are unavailable in read-only validation.');
    await auxiliaryServicesReady;
    /** 本机清单覆盖仅限测试发行且显式启用，正式发行不能改写官方地址。 */
    const allowUntrustedReleaseUpdateTest = isTestDistribution() && process.env.ZEUS_ALLOW_UNTRUSTED_UPDATE_TEST === '1';
    const update = await readDesktopReleaseUpdateStatus({
      currentAppVersion: app.getVersion(),
      localServerConfig: () => {
        if (!localServerRuntime) throw new Error('Zeus local server is not ready.');
        return localServerRuntime.config;
      },
      testMode: isTestDistribution(),
      allowUntrustedTestUpdate: allowUntrustedReleaseUpdateTest,
      releaseUpdateManifestUrl: allowUntrustedReleaseUpdateTest ? process.env.ZEUS_RELEASE_UPDATE_MANIFEST_URL : undefined,
    });
    releaseUpdateController?.recordCheckedRelease(update);
    return update;
  });
  ipcMain.handle('zeus:release:download-update', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('Release update request came from an untrusted window.');
    await auxiliaryServicesReady;
    if (!releaseUpdateService) throw new Error('Zeus release update service is not ready.');
    const service = releaseUpdateService;
    return activeMainCommandLedger().execute(request, 'desktop.release.download_update', async (_body, command) => {
      await command.markWriteStarted();
      return service.download();
    });
  });
  ipcMain.handle('zeus:release:install-update', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('Release update request came from an untrusted window.');
    await auxiliaryServicesReady;
    if (!releaseUpdateService) throw new Error('Zeus release update service is not ready.');
    assertUpdateCanInstall();
    const service = releaseUpdateService;
    const result = await activeMainCommandLedger().execute(request, 'desktop.release.install_update', async (_body, command) => {
      await command.markWriteStarted();
      return service.install();
    });
    return result;
  });
  ipcMain.handle('zeus:automatic-update-indicator:get', async (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('Automatic update status request came from an untrusted window.');
    if (!desktopShutdown.signal.aborted) await auxiliaryServicesReady;
    if (desktopShutdown.signal.aborted) return null;
    return automaticUpdateIndicatorState ?? releaseUpdateController?.getIndicatorState() ?? null;
  });
  ipcMain.handle('zeus:automatic-update-indicator:open', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('Automatic update open request came from an untrusted window.');
    return openAutomaticUpdateWindow('desktop.automatic_update.open', request).catch(showUpdateOpenFailure);
  });
  ipcMain.handle('zeus:automatic-update-indicator:record-manual-check', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('Automatic update scheduling request came from an untrusted window.');
    await auxiliaryServicesReady;
    const scheduler = automaticUpdateScheduler;
    return activeMainCommandLedger().execute(request, 'desktop.automatic_update.record_manual_check', async (_body, command) => {
      if (!scheduler) throw new Error('Automatic update scheduler is unavailable.');
      await command.markWriteStarted();
      scheduler.recordCheckCompleted();
      return { recorded: true };
    });
  });
  ipcMain.handle('zeus:conversation-resource:list-open-targets', (event, request: ConversationResourceRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) {
      throw new Error('Conversation resource request came from an untrusted window.');
    }
    return listConversationResourceOpenTargets(request, conversationResourceOpenServices(requestingWindow));
  });
  ipcMain.handle('zeus:conversation-resource:open', (event, request: OpenConversationResourceRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) {
      throw new Error('Conversation resource request came from an untrusted window.');
    }
    return openConversationResource(request, conversationResourceOpenServices(requestingWindow));
  });
  /** 安装信息仅交给 Zeus 窗口的主框架。 */
  ipcMain.handle('zeus:working-directory:list-open-targets', (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Working directory request came from an untrusted window.');
    }
    return listWorkingDirectoryOpenTargets(conversationResourceOpenServices(requestingWindow));
  });
  /** 会话入口可以打开目录，程序路径始终由主进程解析。 */
  ipcMain.handle('zeus:working-directory:open', (event, request: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Working directory request came from an untrusted window.');
    }
    return openConversationWorkingDirectory(request, conversationResourceOpenServices(requestingWindow));
  });
  ipcMain.handle('zeus:turn-change-file:open', (event, request: OpenTurnChangeFileRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) {
      throw new Error('Turn change file request came from an untrusted window.');
    }
    return openTurnChangeFile(request, conversationResourceOpenServices(requestingWindow));
  });
  ipcMain.handle('zeus:window-drag-start', (event, point: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const dragPoint = normalizeDragPoint(point);
    if (!window || window.isDestroyed() || window.isFullScreen() || !dragPoint) return { dragging: false };
    const [windowX, windowY] = window.getPosition();
    // Electron 的 app-region 在 hiddenInset + file:// asar 组合下可能不触发原生拖动；
    // Main 进程用真实屏幕坐标移动窗口，确保顶部空白区一定可拖。
    manualWindowDragStates.set(event.sender.id, {
      pointerX: dragPoint.screenX,
      pointerY: dragPoint.screenY,
      windowX,
      windowY,
    });
    return { dragging: true };
  });
  ipcMain.handle('zeus:window-drag-move', (event, point: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const dragPoint = normalizeDragPoint(point);
    const dragState = manualWindowDragStates.get(event.sender.id);
    if (!window || window.isDestroyed() || window.isFullScreen() || !dragPoint || !dragState) return { dragging: false };
    const nextX = Math.round(dragState.windowX + dragPoint.screenX - dragState.pointerX);
    const nextY = Math.round(dragState.windowY + dragPoint.screenY - dragState.pointerY);
    window.setPosition(nextX, nextY, false);
    return { dragging: true, x: nextX, y: nextY };
  });
  ipcMain.handle('zeus:window-drag-end', (event) => {
    manualWindowDragStates.delete(event.sender.id);
    return { dragging: false };
  });
  ipcMain.handle('zeus:choose-project-directory', (event) => {
    /** 目录选择器归属发起操作的受信工作窗口，避免独立面板漂离应用。 */
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) {
      throw new Error('Project directory picker is unavailable for this window.');
    }
    return chooseProjectDirectory(() =>
      dialog.showOpenDialog(activeSystemWindow(requestingWindow), {
        properties: ['openDirectory'],
        title: nativeText('选择项目目录', 'Choose a project folder'),
      }),
    );
  });
  ipcMain.handle('zeus:reveal-project-in-finder', (event, projectPath: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) {
      throw new Error('Project reveal request came from an untrusted window.');
    }
    return revealProjectPathInFinder(projectPath);
  });
  // 选图会保存受管副本，选择器和落盘使用同一命令回执。
  ipcMain.handle('zeus:choose-conversation-resources', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !conversationInputResources) {
      throw new Error('Conversation resource picker is unavailable for this window.');
    }
    /** 异步选择期间固定本次附件代理。 */
    const broker = conversationInputResources;
    return executeConversationResourceImport(broker, request, 'desktop.conversation_resources.choose', async (_body, command) => {
      /** 明确选择副本或引用；取消菜单不触发文件读写。 */
      const mode = await chooseConversationResourceMode(activeSystemWindow(requestingWindow));
      if (!mode || requestingWindow.isDestroyed()) return [];
      /** 只使用用户在受信窗口中选择的路径。 */
      const selected = await dialog.showOpenDialog(activeSystemWindow(requestingWindow), {
        title: mode === 'copy' ? nativeText('添加附件副本', 'Add attachment copy') : mode === 'reference_directory' ? nativeText('引用项目目录', 'Reference project folder') : nativeText('引用项目文件', 'Reference project file'),
        // Windows 原生选择器不支持同时选择文件和目录，两端统一采用明确入口。
        properties: mode === 'reference_directory' ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
      });
      if (selected.canceled) return [];
      return broker.describePaths(selected.filePaths, 'picker', command, null, mode === 'copy' ? 'copy' : 'reference');
    });
  });
  // 路径图片与剪贴板二进制都经命令账本保存，结果未知时不自动重放。
  ipcMain.handle('zeus:authorize-conversation-files', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !conversationInputResources) {
      throw new Error('Conversation file authorization is unavailable for this window.');
    }
    /** 命令执行期间固定已授权的附件代理。 */
    const broker = conversationInputResources;
    return executeConversationResourceImport(broker, request, 'desktop.conversation_resources.store_paths', async (body, command) => {
      /** Renderer 只能提供路径和来源，不能指定副本目的地。 */
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? (body as { paths?: unknown; source?: unknown }) : {};
      /** 无效批次明确失败，不能把被过滤掉的条目当成成功添加。 */
      if (!Array.isArray(payload.paths) || payload.paths.some((path) => typeof path !== 'string')) throw new Error('附件路径列表无效。');
      const filePaths = payload.paths as string[];
      /** 拖入之外的路径来源归入粘贴。 */
      const normalizedSource: ConversationInputResourceSource = payload.source === 'drop' ? 'drop' : 'paste';
      // DOM 文件列表没有同次原生图片快照，路径失败不能改读后来变化的剪贴板。
      return broker.describePaths(filePaths, normalizedSource, command, null);
    });
  });
  ipcMain.handle('zeus:materialize-conversation-resources', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !conversationInputResources) {
      throw new Error('Conversation resource materialization is unavailable for this window.');
    }
    const broker = conversationInputResources;
    return executeConversationResourceImport(broker, request, 'desktop.conversation_resources.materialize', async (payloads, command) => {
      if (!Array.isArray(payloads) || payloads.some((payload) => !payload || typeof payload !== 'object' || Array.isArray(payload))) throw new Error('附件内容列表无效。');
      /** 后续由附件代理统一校验内容、数量和字节上限。 */
      const normalized = payloads as ConversationResourcePayload[];
      return broker.materialize(normalized, command);
    });
  });
  ipcMain.handle('zeus:read-conversation-clipboard-resources', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !conversationInputResources) {
      throw new Error('Conversation clipboard access is unavailable for this window.');
    }
    const broker = conversationInputResources;
    const expectedFiles = Array.isArray(request.body) ? request.body : undefined;
    const copied = expectedFiles ? await broker.copiedMessage(expectedFiles) : undefined;
    if (expectedFiles && !copied) return { resources: [], text: '' };
    return executeConversationResourceImport(broker, request, 'desktop.conversation_resources.read_clipboard', async (_body, command) => {
      return broker.readClipboard(command, copied);
    });
  });
  // 回执核对独立于导入执行，调用此入口永远不会打开选择器或再次读取来源。
  ipcMain.handle('zeus:reconcile-conversation-resources', async (event, request: MainCommandRequest) => {
    /** 仅允许原受信应用窗口检查附件命令。 */
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !conversationInputResources) throw new Error('附件结果核对来自不受信任窗口。');
    /** 通道白名单不允许借附件入口恢复 Git 等其他副作用。 */
    const commandType = request?.envelope && typeof request.envelope === 'object' && 'commandType' in request.envelope ? request.envelope.commandType : null;
    if (
      typeof commandType !== 'string' ||
      !['desktop.conversation_resources.choose', 'desktop.conversation_resources.store_paths', 'desktop.conversation_resources.materialize', 'desktop.conversation_resources.read_clipboard'].includes(commandType)
    )
      throw new Error('附件命令类型无效。');
    /** 固定本次代理，账本还会复验全部原始请求身份。 */
    const broker = conversationInputResources;
    const result = await activeMainCommandLedger().reconcile<ConversationResourceCommandResult>(request, commandType, (commandId, requestSha256) => broker.recoverResult(commandId, requestSha256));
    if (result === null) return { recovered: false };
    return result.ok ? { recovered: true, value: result.value } : { recovered: true, error: result.error };
  });
  ipcMain.handle('zeus:get-conversation-resource-preview', async (event, resource: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !conversationInputResources) {
      throw new Error('Conversation resource preview is unavailable for this window.');
    }
    const record = resource && typeof resource === 'object' && !Array.isArray(resource) ? (resource as { localPath?: string; uploadRef?: string }) : {};
    return conversationInputResources.preview(record);
  });
  ipcMain.handle('zeus:open-conversation-input-resource', async (event, resource: unknown) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || !conversationInputResources) {
      return { opened: false, error: 'conversation_input_resource_unavailable' };
    }
    const record = resource && typeof resource === 'object' && !Array.isArray(resource) ? (resource as { localPath?: string; uploadRef?: string }) : {};
    const path = await conversationInputResources.resolve(record);
    if (!path) return { opened: false, error: 'conversation_input_resource_not_allowed' };
    try {
      const openError = await shell.openPath(path);
      return openError ? { opened: false, error: openError } : { opened: true };
    } catch (error) {
      return { opened: false, error: error instanceof Error ? error.message : 'open_conversation_input_resource_failed' };
    }
  });
  ipcMain.handle('zeus:choose-task-attachments', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('任务附件选择来自不受信任窗口。');
    return activeMainCommandLedger().execute(request, 'desktop.task_resources.choose', async (_body, command) => {
      await command.markWriteStarted();
      const selected = await dialog.showOpenDialog(activeSystemWindow(requestingWindow), {
        title: nativeText('选择文件或文件夹', 'Choose files or folders'),
        properties: ['openFile', 'openDirectory', 'multiSelections'],
      });
      if (selected.canceled) return [];
      const resources = await saveTaskResourcePaths(selected.filePaths, command.envelope.commandId);
      if (selected.filePaths.length > 0 && resources.length === 0) {
        throw new Error('No selected task resources could be copied into Zeus storage.');
      }
      return resources;
    });
  });
  ipcMain.handle('zeus:store-task-resource-paths', (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('任务附件存储来自不受信任窗口。');
    return activeMainCommandLedger().execute(request, 'desktop.task_resources.store_paths', async (paths, command) => {
      await command.markWriteStarted();
      return saveTaskResourcePaths(Array.isArray(paths) ? paths.filter((path): path is string => typeof path === 'string') : [], command.envelope.commandId);
    });
  });
  ipcMain.handle('zeus:materialize-task-resources', (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('任务附件物化来自不受信任窗口。');
    return activeMainCommandLedger().execute(request, 'desktop.task_resources.materialize', async (resources, command) => {
      await command.markWriteStarted();
      return saveTaskAttachmentPayloads(Array.isArray(resources) ? (resources as TaskResourcePayload[]) : [], command.envelope.commandId);
    });
  });
  ipcMain.handle('zeus:read-task-clipboard-resources', (event, keepLongText: unknown, expectedFiles?: string[]) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('任务剪贴板读取来自不受信任窗口。');
    return readTaskClipboardResourcesFromNativeClipboard(keepLongText === true, expectedFiles);
  });
  ipcMain.handle('zeus:read-task-clipboard-attachments', () => readTaskClipboardAttachmentsFromNativeClipboard());
  ipcMain.handle('zeus:save-task-clipboard-attachments', async (event, request: MainCommandRequest) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('任务剪贴板存储来自不受信任窗口。');
    return activeMainCommandLedger().execute(request, 'desktop.task_resources.save_clipboard', async (_body, command) => {
      const result = await readTaskClipboardResourcesFromNativeClipboard();
      await command.markWriteStarted();
      if (result.paths.length > 0) return saveTaskResourcePaths(result.paths, command.envelope.commandId);
      if (result.attachments.length > 0) return saveTaskAttachmentPayloads(result.attachments, command.envelope.commandId);
      return [];
    });
  });
  /** 所有消息共用一个系统剪贴板，按点击顺序发布，慢附件不会覆盖随后复制的正文。 */
  let clipboardWrite: Promise<unknown> = Promise.resolve();
  function enqueueClipboardWrite<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = clipboardWrite.then(operation);
    clipboardWrite = result.catch(() => undefined);
    return result;
  }
  ipcMain.handle('zeus:write-clipboard-text', (_event, text: unknown) =>
    enqueueClipboardWrite(() => {
      if (typeof text !== 'string') throw new TypeError('Clipboard text must be a string.');
      clipboard.writeText(text);
      return { written: clipboard.readText() === text };
    }),
  );
  ipcMain.handle('zeus:write-clipboard-message', (event, text: unknown, attachments: unknown) =>
    enqueueClipboardWrite(async () => {
      const window = BrowserWindow.fromWebContents(event.sender);
      const broker = conversationInputResources;
      if (!window || !windows.has(window) || !broker) throw new Error('当前窗口无法复制会话附件。');
      if (typeof text !== 'string' || !Array.isArray(attachments) || !attachments.length) throw new Error('消息或附件无效。');
      const files: { path: string; name: string }[] = [];
      for (const attachment of attachments) {
        if (typeof attachment?.name !== 'string' || !attachment.name) throw new Error('消息附件缺少名称。');
        try {
          // 已有的精确凭据优先，避免仅凭同名元数据选错文件；历史记录使用登记身份。
          const input = typeof attachment.localPath === 'string' && attachment.localPath.startsWith('file://') ? { localPath: fileURLToPath(attachment.localPath) } : attachment;
          let path = input.localPath || input.uploadRef ? (await resolveAttachmentPreviewSource(input).catch(() => null))?.path : undefined;
          if (!path && attachment.resource) path = await resolveConversationClipboardFile(attachment.resource, conversationResourceOpenServices(window));
          if (!path) throw new Error();
          if (!files.some((file) => file.path === path)) files.push({ path, name: attachment.name });
        } catch {
          throw new Error(`无法读取附件「${attachment.name}」，请检查文件是否仍可用。`);
        }
      }
      await broker.writeMessage(text, files, nativeDesktopHelperPath('zeus-windows-security.exe'));
    }),
  );
  ipcMain.handle('zeus:read-task-clipboard-image', async () => {
    const [firstAttachment] = await readTaskClipboardAttachmentsFromNativeClipboard();
    return firstAttachment ?? null;
  });
  ipcMain.handle('zeus:save-task-pasted-attachments', async (event, request: MainCommandRequest<TaskResourcePayload[]>) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('任务粘贴附件存储来自不受信任窗口。');
    return activeMainCommandLedger().execute(request, 'desktop.task_resources.save_pasted', async (attachments, command) => {
      await command.markWriteStarted();
      return saveTaskAttachmentPayloads(Array.isArray(attachments) ? attachments : [], command.envelope.commandId);
    });
  });
  ipcMain.handle('zeus:get-task-attachment-preview', (_event, path: string) => loadSavedTaskAttachmentPreview(path));
  ipcMain.handle('zeus:open-task-attachment', (_event, path: string) => openSavedTaskAttachment(path));
  // 登录页只可由受信任务窗口打开，且与读取任务使用同一浏览器会话。
  ipcMain.handle('zeus:third-party-task:open-login', async (event, url: unknown) => {
    /** 当前发起登录的 Zeus 窗口。 */
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('第三方登录来自不受信任窗口。');
    if (typeof url !== 'string' || !browserHost?.getSettings().enabled) return false;
    return openThirdPartyTaskLogin(requestingWindow, url);
  });
  ipcMain.handle('zeus:third-party-task:parse-link', async (event, request: MainCommandRequest<{ url: string; requestId: string }>) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('第三方任务解析来自不受信任窗口。');
    return activeMainCommandLedger().execute(request, 'desktop.task_resources.import_third_party', async (input, command) => {
      const url = input && typeof input === 'object' && typeof input.url === 'string' ? input.url.trim() : '';
      const requestId = input && typeof input === 'object' && typeof input.requestId === 'string' && /^[a-zA-Z0-9-]{16,80}$/u.test(input.requestId) ? input.requestId : null;
      const result = url
        ? await extractThirdPartyTaskInfo(url, await loadZentaoExtractServices(command), (metadata) => {
            if (requestId && !requestingWindow.isDestroyed()) requestingWindow.webContents.send('zeus:third-party-task:metadata', { requestId, result: metadata });
          })
        : { kind: 'unsupported' as const, sourceUrl: url };
      // 无附件的成功解析也要生成可重放回执；附件路径已在首次写入前标记。
      await command.markWriteStarted();
      return result;
    });
  });
  ipcMain.handle('zeus:export-settings-snapshot', (_event, snapshot: unknown) =>
    exportSettingsSnapshotToFile({
      snapshot,
      chooseFile: () =>
        dialog.showSaveDialog({
          title: nativeText('导出 Zeus 设置', 'Export Zeus settings'),
          defaultPath: 'zeus-settings.json',
          filters: [{ name: 'Zeus Settings JSON', extensions: ['json'] }],
        }),
      writeTextFile: (path, content) => writeFile(path, content, 'utf8'),
    }),
  );
  ipcMain.handle('zeus:import-settings-snapshot', () =>
    importSettingsSnapshotFromFile({
      chooseFile: () =>
        dialog.showOpenDialog({
          title: nativeText('导入 Zeus 设置', 'Import Zeus settings'),
          properties: ['openFile'],
          filters: [{ name: 'Zeus Settings JSON', extensions: ['json'] }],
        }),
      readTextFile: (path) => readFile(path, 'utf8'),
    }),
  );
  ipcMain.handle('zeus:import-business-data-snapshot', () =>
    importBusinessDataSnapshotFromFile({
      chooseFile: () =>
        dialog.showOpenDialog({
          title: nativeText('导入 Zeus 数据备份', 'Import a Zeus data backup'),
          properties: ['openFile'],
          filters: [{ name: 'Zeus Business Data JSON', extensions: ['json'] }],
        }),
      readTextFile: (path) => readFile(path, 'utf8'),
    }),
  );
  ipcMain.handle('zeus:clear-network-cache', async (event) => {
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow)) throw new Error('Network cache cleanup is unavailable for this window.');
    await session.defaultSession.clearCache();
    return { cleared: true, clearedAt: new Date().toISOString() };
  });
  // 仅主设置窗口可以检查网络，网页子框架不能借此发起任意请求。
  ipcMain.handle('zeus:network-proxy:check', (event, address: unknown, checkTarget: unknown) => {
    /** 绑定实际请求窗口和顶层页面，不接受调用方提供的窗口身份。 */
    const requestingWindow = BrowserWindow.fromWebContents(event.sender);
    if (!requestingWindow || requestingWindow.isDestroyed() || !windows.has(requestingWindow) || event.senderFrame !== event.sender.mainFrame) throw new Error('当前窗口不能检查网络代理。');
    return checkNetworkProxyConnection(address, checkTarget, session.fromPartition(browserPartition));
  });
  ipcMain.handle('zeus:export-patch', (_event, patch: unknown) =>
    exportPatchToFile({
      patch: patch as { fileName: string; mimeType: string; patchText: string },
      chooseFile: () =>
        dialog.showSaveDialog({
          title: nativeText('导出代码修改补丁', 'Export a code patch'),
          defaultPath: (patch as { fileName?: string }).fileName ?? 'zeus-diff.patch',
          filters: [{ name: 'Patch File', extensions: ['patch'] }],
        }),
      writeTextFile: (path, content) => writeFile(path, content, 'utf8'),
    }),
  );
  ipcMain.handle('zeus:open-source', (_event, source: SourceLocation) =>
    openSourceLocation({
      projectRoot: resolveMainProjectRoot(),
      source,
      // 只检查文件存在性，不读取内容；打开动作交由 macOS 默认编辑器或文件关联处理。
      checkAccess: access,
      openPath: (filePath) => shell.openPath(filePath),
    }),
  );
  /** 故障包只由可信主界面发起；采集不依赖 Core 仍可运行。 */
  ipcMain.handle('zeus:submit-fault-report', async (event, input: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || !isTrustedZeusRendererWindow(owner) || event.senderFrame !== event.sender.mainFrame || readOnlyValidationDescriptor) throw new Error('Fault reporting is unavailable in this window');
    const layout = activeZeusDataLayout();
    return submitFaultReport(input, {
      directory: join(layout.localLogs, 'fault-reports'),
      hostLog: join(layout.executionHost, 'host.log'),
      appVersion: app.getVersion(),
      ...(app.isPackaged ? { archivePath: app.getAppPath() } : {}),
      ...(localServerRuntime ? { core: localServerRuntime.config } : {}),
    });
  });
  /** 导出失败报告沿用系统保存窗口，不暴露任意本地文件读取。 */
  ipcMain.handle('zeus:export-fault-report', async (event, reportId: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || !isTrustedZeusRendererWindow(owner) || event.senderFrame !== event.sender.mainFrame || readOnlyValidationDescriptor) throw new Error('Fault export is unavailable in this window');
    const target = await dialog.showSaveDialog(owner, { title: nativeText('保存故障报告', 'Save fault report'), defaultPath: 'zeus-fault-report.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (target.canceled || !target.filePath) return { saved: false };
    await exportFaultReport(reportId, join(activeZeusDataLayout().localLogs, 'fault-reports'), target.filePath);
    return { saved: true };
  });
  ipcMain.handle('zeus:export-runtime-logs', (_event, payload: unknown) =>
    exportRuntimeLogsToFile({
      payload: payload as {
        fileName: string;
        mimeType: string;
        sessionId: string;
        sourceFilePath?: string;
        logs: Array<{ createdAt: string; stream: string; text: string }>;
      },
      chooseFile: () =>
        dialog.showSaveDialog({
          title: nativeText('导出 Zeus 运行日志', 'Export Zeus run logs'),
          defaultPath: (payload as { fileName?: string }).fileName ?? 'zeus-runtime.log',
          filters: [{ name: 'Runtime Log', extensions: ['log', 'txt'] }],
        }),
      isAllowedSourceFile: isRuntimeLogSourcePathAllowed,
      readTextFile: (path) => readFile(path, 'utf8'),
      writeTextFile: (path, content) => writeFile(path, content, 'utf8'),
    }),
  );
  ipcMain.handle('zeus:app-shell-settings-changed', (_event, settings: Partial<MainAppShellSettings> & { appearance?: unknown }) => {
    startupSettings = undefined;
    appShellSettings = {
      appLanguage: settings.appLanguage === 'en-US' ? 'en-US' : 'zh-CN',
      webviewDebugEnabled: settings.webviewDebugEnabled === true,
      multiWindowEnabled: typeof settings.multiWindowEnabled === 'boolean' ? settings.multiWindowEnabled : appShellSettings.multiWindowEnabled,
      backgroundModeEnabled: typeof settings.backgroundModeEnabled === 'boolean' ? settings.backgroundModeEnabled : appShellSettings.backgroundModeEnabled,
      desktopNotificationsEnabled: typeof settings.desktopNotificationsEnabled === 'boolean' ? settings.desktopNotificationsEnabled : appShellSettings.desktopNotificationsEnabled,
      openAtLoginEnabled: typeof settings.openAtLoginEnabled === 'boolean' ? settings.openAtLoginEnabled : appShellSettings.openAtLoginEnabled,
    };
    browserHost?.syncPageLanguage();
    /** 同步原生主题，让后续窗口的加载页立即沿用应用选择。 */
    const deliveryAppearance = settings.appearance === 'light' || settings.appearance === 'dark' ? settings.appearance : 'system';
    nativeTheme.themeSource = deliveryAppearance;
    /** 差异窗口保留当前文件和滚动位置，只更新主题。 */
    for (const window of projectGitDiffWindows) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('zeus:project-git-diff:appearance', deliveryAppearance);
    }
    for (const window of taskGitDeliveryWindows.values()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send('zeus:task-git-delivery:appearance', { language: appShellSettings.appLanguage, appearance: deliveryAppearance });
      }
    }
    if (menuBarUsageWindow && !menuBarUsageWindow.isDestroyed() && !menuBarUsageWindow.webContents.isDestroyed()) {
      menuBarUsageWindow.webContents.send('zeus:menu-bar-usage:settings', { language: appShellSettings.appLanguage, appearance: deliveryAppearance });
    }
    if (menuBarUsageCostDetailPayload) {
      menuBarUsageCostDetailPayload = { ...menuBarUsageCostDetailPayload, language: appShellSettings.appLanguage, appearance: deliveryAppearance };
      broadcastMenuBarUsageCostDetailPayload(menuBarUsageCostDetailPayload);
    }
    setupMenu();
    setupTraySafely();
    applySystemNotificationBridge();
    applyLoginItemSettings();
    return { applied: true };
  });
  ipcMain.handle('zeus:requesting-window-foreground', (event) => ({
    foreground: isRequestingWindowForeground(BrowserWindow.fromWebContents(event.sender)),
  }));
  browserHost?.registerIpc();
}

/** 解析 Telegram 白名单，非法值直接忽略，避免把错误配置当作授权用户。 */
function parseTelegramAllowedUserIds(raw: string | undefined): number[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isSafeInteger(item));
}

/** 校验跨 Renderer 边界的指标明细，限制数量和序列化体积，避免异常数据撑爆独立窗口。 */
function normalizeMenuBarUsageCostDetailPayload(input: unknown): MenuBarUsageCostDetailPayload {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('菜单栏指标明细请求无效。');
  /** 逐项读取受信任字段，拒绝 Renderer 传入的额外原型或非法屏幕坐标。 */
  const candidate = input as Record<string, unknown>;
  /** 浮层身份用于多个费用指标之间互斥切换。 */
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
  /** 标题直接展示给用户，限制长度避免异常布局。 */
  const label = typeof candidate.label === 'string' ? candidate.label.trim() : '';
  /** 屏幕锚点必须由有限数值组成。 */
  const anchor = candidate.anchor && typeof candidate.anchor === 'object' && !Array.isArray(candidate.anchor) ? (candidate.anchor as Record<string, unknown>) : undefined;
  /** 明细数组只接收结构化对象，具体字段仍由共享用量类型约束 Renderer。 */
  const entries = Array.isArray(candidate.entries) ? candidate.entries : undefined;
  if (!id || id.length > 160 || !label || label.length > 200) throw new TypeError('菜单栏费用明细身份或标题无效。');
  if (candidate.language !== 'zh-CN' && candidate.language !== 'en-US') throw new TypeError('菜单栏费用明细语言无效。');
  if (candidate.appearance !== 'light' && candidate.appearance !== 'dark' && candidate.appearance !== 'system') throw new TypeError('菜单栏费用明细外观无效。');
  if (candidate.kind !== 'cost' && candidate.kind !== 'output-rate') throw new TypeError('菜单栏指标明细类型无效。');
  const coverageNote = candidate.kind === 'cost' && typeof candidate.coverageNote === 'string' ? candidate.coverageNote.trim().slice(0, 400) : undefined;
  if (!entries || (!entries.length && !coverageNote) || entries.length > 100 || entries.some((entry) => !entry || typeof entry !== 'object' || Array.isArray(entry))) throw new TypeError('菜单栏费用明细条目无效。');
  if (!anchor || typeof anchor.x !== 'number' || !Number.isFinite(anchor.x) || typeof anchor.y !== 'number' || !Number.isFinite(anchor.y)) throw new TypeError('菜单栏费用明细锚点无效。');
  if (typeof candidate.pinned !== 'boolean') throw new TypeError('菜单栏费用明细固定状态无效。');
  if (candidate.equivalentCost !== undefined && typeof candidate.equivalentCost !== 'boolean') throw new TypeError('菜单栏费用明细计费口径无效。');
  if (Buffer.byteLength(JSON.stringify(entries), 'utf8') > 256 * 1024) throw new TypeError('菜单栏费用明细数据过大。');
  const rawProvider = candidate.provider && typeof candidate.provider === 'object' && !Array.isArray(candidate.provider) ? (candidate.provider as Record<string, unknown>) : null;
  /** 明细允许缺失供应商，只有明确身份与安全的本地图片才传给独立窗口。 */
  const provider =
    rawProvider && typeof rawProvider.sourceId === 'string' && typeof rawProvider.sourceName === 'string'
      ? {
          sourceId: rawProvider.sourceId.slice(0, 240),
          sourceName: rawProvider.sourceName.slice(0, 200),
          templateId: typeof rawProvider.templateId === 'string' ? rawProvider.templateId.slice(0, 24) : undefined,
          iconDataUrl: normalizeModelConnectionIcon(rawProvider.iconDataUrl),
        }
      : undefined;
  return {
    id,
    label,
    language: candidate.language,
    appearance: candidate.appearance,
    kind: candidate.kind,
    entries,
    anchor: { x: anchor.x, y: anchor.y },
    pinned: candidate.pinned,
    equivalentCost: candidate.equivalentCost === true,
    coverageNote,
    provider,
  };
}

function requireMenuBarUsageWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow {
  const requestingWindow = BrowserWindow.fromWebContents(event.sender);
  if (!requestingWindow || requestingWindow.isDestroyed() || requestingWindow !== menuBarUsageWindow) {
    throw new Error('菜单栏用量浮窗请求来自不受信任窗口。');
  }
  return requestingWindow;
}

/** 费用明细专属 IPC 只允许其独立窗口调用。 */
function requireMenuBarUsageCostDetailWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow {
  const requestingWindow = BrowserWindow.fromWebContents(event.sender);
  if (!requestingWindow || requestingWindow.isDestroyed() || requestingWindow !== menuBarUsageCostDetailWindow) throw new Error('菜单栏费用明细请求来自不受信任窗口。');
  return requestingWindow;
}

/** 跨窗口悬停控制只允许菜单栏主体和当前费用明细窗口调用。 */
function requireMenuBarUsageCostDetailParticipant(event: Electron.IpcMainInvokeEvent): BrowserWindow {
  const requestingWindow = BrowserWindow.fromWebContents(event.sender);
  if (!requestingWindow || requestingWindow.isDestroyed() || (requestingWindow !== menuBarUsageWindow && requestingWindow !== menuBarUsageCostDetailWindow)) {
    throw new Error('菜单栏费用明细悬停请求来自不受信任窗口。');
  }
  return requestingWindow;
}

/** 同步当前明细给菜单栏主体和独立明细窗口，保证 aria 状态与内容一致。 */
function broadcastMenuBarUsageCostDetailPayload(payload: MenuBarUsageCostDetailPayload | null): void {
  for (const window of [menuBarUsageWindow, menuBarUsageCostDetailWindow]) {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('zeus:menu-bar-usage:cost-detail-changed', payload);
  }
}

/** 取消跨窗口指针移动期间尚未执行的关闭。 */
function cancelMenuBarUsageCostDetailHide(): void {
  if (!menuBarUsageCostDetailHideTimer) return;
  clearTimeout(menuBarUsageCostDetailHideTimer);
  menuBarUsageCostDetailHideTimer = undefined;
}

/** 关闭独立费用明细并清空父窗口的展开状态。 */
function hideMenuBarUsageCostDetailWindow(): void {
  cancelMenuBarUsageCostDetailHide();
  if (menuBarUsageCostDetailWindow && !menuBarUsageCostDetailWindow.isDestroyed()) menuBarUsageCostDetailWindow.hide();
  menuBarUsageCostDetailPayload = undefined;
  broadcastMenuBarUsageCostDetailPayload(null);
}

/** 未固定时延迟关闭，让指针能从触发器跨过 8px 间距进入独立窗口。 */
function scheduleMenuBarUsageCostDetailHide(): void {
  cancelMenuBarUsageCostDetailHide();
  if (!menuBarUsageCostDetailPayload || menuBarUsageCostDetailPayload.pinned) return;
  menuBarUsageCostDetailHideTimer = setTimeout(() => {
    menuBarUsageCostDetailHideTimer = undefined;
    hideMenuBarUsageCostDetailWindow();
  }, menuBarUsageCostDetailHideDelayMs);
}

/** 按鼠标锚点左下方放置独立窗口；空间不足时内收或翻到上方。 */
function resizeMenuBarUsageCostDetailWindow(window: BrowserWindow, requestedWidth: unknown, requestedHeight: unknown): Electron.Rectangle {
  if (typeof requestedWidth !== 'number' || !Number.isFinite(requestedWidth) || requestedWidth <= 0) throw new TypeError('菜单栏费用明细宽度无效。');
  if (typeof requestedHeight !== 'number' || !Number.isFinite(requestedHeight) || requestedHeight <= 0) throw new TypeError('菜单栏费用明细高度无效。');
  /** 只有仍然存在的当前明细可以完成首次显示或后续自适应。 */
  const payload = menuBarUsageCostDetailPayload;
  if (!payload) throw new Error('菜单栏费用明细当前不可用。');
  /** 锚点所在屏幕决定尺寸上限和翻转方向。 */
  const { workArea } = screen.getDisplayNearestPoint(payload.anchor);
  /** 四周保留原生安全间距，CSS 内部另有 8px 透明阴影留白。 */
  const availableWidth = Math.max(1, workArea.width - menuBarUsageWindowGap * 2);
  /** 高度只受当前屏幕工作区限制，常规内容按真实高度完整展开。 */
  const availableHeight = Math.max(1, workArea.height - menuBarUsageWindowGap * 2);
  /** 请求尺寸已包含 CSS 阴影留白，主进程只做整数化和屏幕边界限制。 */
  const width = Math.max(1, Math.min(Math.ceil(requestedWidth), availableWidth));
  /** 超过屏幕的长列表由 Renderer 仅在表格区域纵向滚动。 */
  const height = Math.max(1, Math.min(Math.ceil(requestedHeight), availableHeight));
  /** 窗口透明右边距提供 8px 鼠标间隔，因此窗口右边缘直接对齐锚点。 */
  const preferredX = Math.round(payload.anchor.x - width);
  /** 下方不足且上方空间更多时整体翻转，透明上下边距继续保留视觉间隔。 */
  const belowSpace = workArea.y + workArea.height - menuBarUsageWindowGap - payload.anchor.y;
  const aboveSpace = payload.anchor.y - workArea.y - menuBarUsageWindowGap;
  const preferredY = belowSpace < height && aboveSpace > belowSpace ? Math.round(payload.anchor.y - height) : Math.round(payload.anchor.y);
  /** 靠近屏幕边缘时仅做必要内收。 */
  const x = Math.max(workArea.x + menuBarUsageWindowGap, Math.min(preferredX, workArea.x + workArea.width - width - menuBarUsageWindowGap));
  /** 纵向位置同样限制在工作区内。 */
  const y = Math.max(workArea.y + menuBarUsageWindowGap, Math.min(preferredY, workArea.y + workArea.height - height - menuBarUsageWindowGap));
  /** 最终边界同时作为 Renderer 的可审计结果返回。 */
  const bounds = { x, y, width, height };
  window.setBounds(bounds, false);
  if (menuBarUsageWindow?.isVisible()) window.showInactive();
  else window.hide();
  return bounds;
}

/** 隐藏窗口先占满可用高度，让 Renderer 判断完整内容是否真的需要纵向滚动。 */
function resolveMenuBarUsageCostDetailMeasurementBounds(anchor: Electron.Point): Electron.Rectangle {
  /** 锚点屏幕决定窄屏宽度和实际可用高度，多显示器之间不共用旧尺寸。 */
  const { workArea } = screen.getDisplayNearestPoint(anchor);
  /** 原生窗口宽度包含 640px 面板和两侧 8px 透明留白。 */
  const width = Math.max(1, Math.min(menuBarUsageCostDetailMaximumWindowWidth, workArea.width - menuBarUsageWindowGap * 2));
  /** 首次测量使用完整工作区高度，常规内容随后会收缩到真实高度。 */
  const height = Math.max(1, workArea.height - menuBarUsageWindowGap * 2);
  return { x: workArea.x + menuBarUsageWindowGap, y: workArea.y + menuBarUsageWindowGap, width, height };
}

function cancelMenuBarUsageWindowBlurHide(): void {
  if (!menuBarUsageWindowBlurTimer) return;
  clearTimeout(menuBarUsageWindowBlurTimer);
  menuBarUsageWindowBlurTimer = undefined;
}

function hideMenuBarUsageWindow(): void {
  cancelMenuBarUsageWindowBlurHide();
  hideMenuBarUsageCostDetailWindow();
  if (menuBarUsageWindow && !menuBarUsageWindow.isDestroyed()) menuBarUsageWindow.hide();
}

function scheduleMenuBarUsageWindowBlurHide(window: BrowserWindow): void {
  cancelMenuBarUsageWindowBlurHide();
  menuBarUsageWindowBlurTimer = setTimeout(() => {
    menuBarUsageWindowBlurTimer = undefined;
    /** 焦点在菜单栏主体或独立费用明细中时，都属于同一组交互。 */
    const detailFocused = Boolean(menuBarUsageCostDetailWindow && !menuBarUsageCostDetailWindow.isDestroyed() && menuBarUsageCostDetailWindow.isFocused());
    if (menuBarUsageWindow === window && !window.isDestroyed() && !window.isFocused() && !detailFocused) hideMenuBarUsageWindow();
  }, menuBarUsageWindowBlurDelayMs);
}

function isFiniteScreenPoint(point: Electron.Point): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function isUsableTrayBounds(bounds: Electron.Rectangle): boolean {
  return Number.isFinite(bounds.x) && Number.isFinite(bounds.y) && Number.isFinite(bounds.width) && Number.isFinite(bounds.height) && bounds.width > 0 && bounds.height > 0;
}

/** 首次打开和内容变高或变矮共用定位，保持靠近托盘的窗边贴在原处。 */
function resolveMenuBarUsageWindowPlacement(anchor: MenuBarUsageClickAnchor, contentHeight: number = menuBarUsageWindowSize.height): MenuBarUsageWindowPlacement | undefined {
  const useBounds = isUsableTrayBounds(anchor.bounds);
  if (!useBounds && !isFiniteScreenPoint(anchor.position)) return undefined;

  /** 图标边界缺失时，以点击位置作为零尺寸的锚点，横纵坐标使用同一来源。 */
  const rect = useBounds ? anchor.bounds : { ...anchor.position, width: 0, height: 0 };
  const anchorX = rect.x + rect.width / 2;
  const anchorY = rect.y + rect.height / 2;
  const display = screen.getDisplayNearestPoint({ x: Math.round(anchorX), y: Math.round(anchorY) });
  const { workArea } = display;
  /** 保留内容测量的原始高度，换屏时按新工作区重新限制窗口尺寸。 */
  const width = Math.max(1, Math.min(menuBarUsageWindowSize.width, workArea.width - menuBarUsageWindowGap * 2));
  const height = Math.max(1, Math.min(Math.max(200, contentHeight), menuBarUsageWindowSize.height, workArea.height - menuBarUsageWindowGap * 2));
  const preferredX = Math.round(anchorX - width / 2);
  const minX = workArea.x + menuBarUsageWindowGap;
  const maxX = workArea.x + workArea.width - width - menuBarUsageWindowGap;
  const minY = workArea.y + menuBarUsageWindowGap;
  const maxY = workArea.y + workArea.height - height - menuBarUsageWindowGap;
  /** 顶部托盘优先向下展开，底部托盘向上展开并按新高度重算顶边。 */
  const belowTrayY = Math.round(rect.y + rect.height + menuBarUsageWindowGap);
  const preferredY = belowTrayY <= maxY ? belowTrayY : Math.round(rect.y - height - menuBarUsageWindowGap);

  return {
    anchorSource: useBounds ? 'bounds' : 'position',
    display,
    bounds: {
      x: Math.min(Math.max(preferredX, minX), Math.max(minX, maxX)),
      y: Math.min(Math.max(preferredY, minY), Math.max(minY, maxY)),
      width,
      height,
    },
  };
}

/** 一起应用位置和尺寸，避免触发同尺寸的内容测量回报。 */
function positionMenuBarUsageWindow(window: BrowserWindow, placement: MenuBarUsageWindowPlacement): void {
  const current = window.getBounds();
  const next = placement.bounds;
  if (current.x !== next.x || current.y !== next.y || current.width !== next.width || current.height !== next.height) window.setBounds(next, false);
}

/** 创建独立透明费用明细窗口，实际尺寸由 Renderer 内容测量后回传。 */
async function createMenuBarUsageCostDetailWindow(): Promise<BrowserWindow> {
  if (menuBarUsageCostDetailWindow && !menuBarUsageCostDetailWindow.isDestroyed()) return menuBarUsageCostDetailWindow;
  /** 独立明细始终依附当前菜单栏窗口，父窗口不存在时拒绝创建孤立浮层。 */
  const parent = menuBarUsageWindow;
  if (!parent || parent.isDestroyed()) throw new Error('菜单栏用量浮窗当前不可用。');
  /** 费用明细使用独立 Renderer surface，不加载菜单栏主体布局。 */
  const rendererUrl = rendererEntryUrl('menu-bar-usage-cost-detail');
  /** 当前载荷在创建前已校验，窗口按锚点屏幕的完整可用高度隐藏测量。 */
  const payload = menuBarUsageCostDetailPayload;
  if (!payload) throw new Error('菜单栏费用明细当前不可用。');
  /** 初始窗口保持隐藏，Renderer 按真实内容收缩后再显示。 */
  const window = new BrowserWindow({
    ...resolveMenuBarUsageCostDetailMeasurementBounds(payload.anchor),
    parent,
    title: appShellSettings.appLanguage === 'zh-CN' ? `${desktopDisplayName()} 用量明细` : `${desktopDisplayName()} Usage Detail`,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: true,
    skipTaskbar: true,
    hasShadow: false,
    acceptFirstMouse: true,
    webPreferences: {
      preload: join(desktopRoot(), 'dist/preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  menuBarUsageCostDetailWindow = window;
  window.setAlwaysOnTop(true, 'pop-up-menu');
  window.setVisibleOnAllWorkspaces(true, {
    // 费用明细在全屏空间中仍跟随菜单栏浮窗显示。
    visibleOnFullScreen: true,
    // 保持 Zeus 的普通应用身份，避免 Electron 切换进程类型时隐藏 Dock 图标。
    skipTransformProcessType: true,
  });
  /** 用户进入明细窗口后取消父窗口的失焦关闭，保留键盘与文本选择。 */
  window.on('focus', () => cancelMenuBarUsageWindowBlurHide());
  /** 离开明细窗口时沿用父窗口的短延迟，避免窗口焦点切换误关。 */
  window.on('blur', () => scheduleMenuBarUsageWindowBlurHide(parent));
  window.on('closed', () => {
    cancelMenuBarUsageCostDetailHide();
    if (menuBarUsageCostDetailWindow === window) menuBarUsageCostDetailWindow = undefined;
    menuBarUsageCostDetailPayload = undefined;
    broadcastMenuBarUsageCostDetailPayload(null);
  });
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) console.warn(`Zeus 菜单栏费用明细加载失败：${validatedUrl} ${errorDescription} (${errorCode})`);
  });
  configureWindowSecurity(window, rendererUrl);
  try {
    await window.loadURL(rendererUrl);
    return window;
  } catch (error) {
    window.destroy();
    throw error;
  }
}

async function createMenuBarUsageWindow(): Promise<BrowserWindow> {
  if (menuBarUsageWindow && !menuBarUsageWindow.isDestroyed()) return menuBarUsageWindow;
  /** 菜单栏浮窗与工作窗口使用相同的资源校验。 */
  const rendererUrl = rendererEntryUrl('menu-bar-usage');
  const window = new BrowserWindow({
    ...menuBarUsageWindowSize,
    title: appShellSettings.appLanguage === 'zh-CN' ? `${desktopDisplayName()} 用量` : `${desktopDisplayName()} Usage`,
    show: false,
    frame: false,
    transparent: true,
    // 对应 AgentDesk 的原生 NSPopover，由 macOS 合成窗口背后的磨砂材质。
    backgroundColor: '#00000000',
    ...(process.platform === 'darwin' ? { vibrancy: 'popover' as const, visualEffectState: 'active' as const } : {}),
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: true,
    webPreferences: {
      preload: join(desktopRoot(), 'dist/preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  menuBarUsageWindow = window;
  window.setAlwaysOnTop(true, 'pop-up-menu');
  window.setVisibleOnAllWorkspaces(true, {
    // 菜单栏浮窗需要在全屏空间中保持可用。
    visibleOnFullScreen: true,
    // 保持 Zeus 的普通应用身份，避免 Electron 切换进程类型时隐藏 Dock 图标。
    skipTransformProcessType: true,
  });
  window.on('blur', () => scheduleMenuBarUsageWindowBlurHide(window));
  window.on('focus', () => cancelMenuBarUsageWindowBlurHide());
  window.on('show', updateTrayTooltip);
  window.on('hide', updateTrayTooltip);
  window.on('closed', () => {
    cancelMenuBarUsageWindowBlurHide();
    if (menuBarUsageCostDetailWindow && !menuBarUsageCostDetailWindow.isDestroyed()) menuBarUsageCostDetailWindow.destroy();
    appCloseLayerActivityByWindow.delete(window.id);
    if (menuBarUsageWindow === window) {
      menuBarUsageWindow = undefined;
      menuBarUsageLayout.anchor = undefined;
      menuBarUsageLayout.contentHeight = undefined;
    }
    updateTrayTooltip();
  });
  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    if (isMainFrame && errorCode !== -3) console.warn(`Zeus 菜单栏用量浮窗加载失败：${validatedUrl} ${errorDescription} (${errorCode})`);
  });
  configureWindowSecurity(window, rendererUrl);
  try {
    await window.loadURL(rendererUrl);
    return window;
  } catch (error) {
    window.destroy();
    throw error;
  }
}

async function toggleMenuBarUsageWindow(anchor: MenuBarUsageClickAnchor): Promise<void> {
  if (fatalStartup) return;
  const window = await createMenuBarUsageWindow();
  const placement = resolveMenuBarUsageWindowPlacement(anchor, menuBarUsageLayout.contentHeight);
  if (!placement) {
    console.warn('Zeus 菜单栏用量浮窗无法解析本次点击位置。', { bounds: anchor.bounds, position: anchor.position });
    return;
  }
  const wasVisible = window.isVisible();
  if (wasVisible && screen.getDisplayMatching(window.getBounds()).id === placement.display.id) {
    hideMenuBarUsageWindow();
    return;
  }
  menuBarUsageLayout.anchor = anchor;
  positionMenuBarUsageWindow(window, placement);
  window.show();
  // Windows 的 app.focus 会转向首个窗口；仅 macOS 需要先激活应用，再聚焦当前浮窗。
  if (process.platform === 'darwin') app.focus({ steal: true });
  window.focus();
  console.info(
    'Zeus menu bar usage window placement',
    JSON.stringify({
      action: wasVisible ? 'move' : 'show',
      targetDisplayId: placement.display.id,
      anchorSource: placement.anchorSource,
      clickBounds: anchor.bounds,
      clickPosition: anchor.position,
      windowBounds: window.getBounds(),
    }),
  );
}

/** 菜单栏提示说明当前点击动作，并跟随用量窗口显示状态和界面语言更新。 */
function updateTrayTooltip(): void {
  /** 关闭或尚未创建的窗口均使用打开动作。 */
  const visible = Boolean(menuBarUsageWindow && !menuBarUsageWindow.isDestroyed() && menuBarUsageWindow.isVisible());
  /** 沿用用户的界面语言。 */
  const action = appShellSettings.appLanguage === 'zh-CN' ? (visible ? '收起用量' : '查看用量') : visible ? 'Hide usage' : 'View usage';
  tray?.setToolTip(`${desktopDisplayName()}：${action}`);
}

/** 创建固定显示尺寸的菜单栏图标，并同步菜单与点击行为。 */
function setupTray(): void {
  if (!tray) {
    const trayIconPath = process.platform === 'win32' ? applicationIconPath() : join(desktopRoot(), 'assets/trayTemplate@2x.png');
    /** 按路径同时加载 18×18 原图和 36×36 的 @2x 副本，让系统按屏幕密度选择清晰资源。 */
    const trayIcon = nativeImage.createFromPath(trayIconPath);
    if (trayIcon.isEmpty()) throw new Error(`Zeus tray icon is empty: ${trayIconPath}`);
    trayIcon.setTemplateImage(process.platform === 'darwin');
    tray = new Tray(process.platform === 'win32' ? trayIcon.resize({ width: 32, height: 32 }) : trayIcon);
    if (process.platform === 'darwin') tray.setIgnoreDoubleClickEvents(true);
  }
  updateTrayTooltip();
  menuBarUsageMenu = Menu.buildFromTemplate(
    buildMenuBarTrayTemplate({
      applicationName: desktopDisplayName(),
      settings: appShellSettings,
      showMainWindow: () => {
        hideMenuBarUsageWindow();
        void requestMainWindow();
      },
      createWindow: () => {
        hideMenuBarUsageWindow();
        if (fatalStartup) return;
        void createWindow().catch((error: unknown) => {
          void startupCoordinator.fail(error);
        });
      },
      quit: () => app.quit(),
    }) as Electron.MenuItemConstructorOptions[],
  );
  tray.removeAllListeners('click');
  tray.removeAllListeners('right-click');
  tray.on('click', (_event, bounds, position) => {
    cancelMenuBarUsageWindowBlurHide();
    const clickAnchor: MenuBarUsageClickAnchor = {
      bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      position: { x: position.x, y: position.y },
    };
    void toggleMenuBarUsageWindow(clickAnchor).catch((error: unknown) => console.warn('Zeus 菜单栏用量浮窗无法打开。', error));
  });
  tray.on('right-click', () => {
    hideMenuBarUsageWindow();
    if (menuBarUsageMenu) tray?.popUpContextMenu(menuBarUsageMenu);
  });
}

function setupTraySafely(): void {
  try {
    setupTray();
  } catch (error) {
    tray = undefined;
    // 托盘图标缺失或 macOS 拒绝创建 Tray 时，不阻断设置保存和主窗口功能。
    console.warn('Zeus tray is unavailable; continuing without menu bar tray.', error);
  }
}

type TaskStoredResourceKind = 'image' | 'file' | 'directory' | 'pasted_text';

type TaskStoredResource = {
  path: string;
  name: string;
  kind: TaskStoredResourceKind;
  mimeType?: string;
  size?: number;
  characterCount?: number;
  previewUrl?: string;
  restorableText?: string;
};

type TaskResourcePayload = {
  name?: string;
  type?: string;
  data?: ArrayBuffer | Uint8Array;
  text?: string;
  kind?: TaskStoredResourceKind;
};

type TaskClipboardResourceRead = {
  paths: string[];
  attachments: TaskResourcePayload[];
  /** 没有被附件消费、仍要回填到输入框的正文；附件已覆盖整段剪贴板文字时为空。 */
  text: string;
};

const maximumTaskResourceCount = 100;
const maximumTaskResourceBytes = 100 * 1024 * 1024;
const maximumTaskResourceBatchBytes = 256 * 1024 * 1024;
const maximumTaskDirectoryEntries = 2_000;
const maximumTaskRestorableTextCharacters = 25_000;
const taskLongPasteThreshold = 5_000;

function taskAttachmentDirectory(): string {
  return activeZeusDataLayout().taskAttachments;
}

function isInsideTaskAttachmentDirectory(filePath: string): boolean {
  const directory = taskAttachmentDirectory();
  const resolvedDirectory = resolve(directory);
  const resolvedFilePath = resolve(filePath);
  const relativePath = relative(resolvedDirectory, resolvedFilePath);
  return relativePath.length > 0 && !relativePath.startsWith('..') && !isAbsolute(relativePath);
}

function sanitizeTaskAttachmentFileName(fileName: string): string {
  const safeName = basename(fileName)
    .replace(/[^\p{L}\p{N}._ ()[\]-]+/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim();
  // 文件名为空或只有非法字符时保留稳定 fallback，避免 userData 附件目录出现不可读文件。
  return safeName || 'pasted-task-attachment';
}

function readTaskClipboardAttachmentsFromNativeClipboard(): Promise<TaskClipboardAttachmentPayload[]> {
  return readTaskClipboardAttachmentsFromClipboard(
    {
      readImage: () => clipboard.readImage(),
      availableFormats: () => clipboard.availableFormats(),
      readBuffer: (format) => clipboard.readBuffer(format),
      readText: () => clipboard.readText(),
      readHTML: () => clipboard.readHTML(),
    },
    {
      readSystemFileReferences: readSystemClipboardFileReferences,
    },
  );
}

/** 备注粘贴可保留长文本原文，普通任务输入继续转为附件。 */
async function readTaskClipboardResourcesFromNativeClipboard(keepLongText = false, expectedFiles?: string[]): Promise<TaskClipboardResourceRead> {
  const copied = await conversationInputResources?.copiedMessage(expectedFiles);
  if (copied) return { paths: copied.paths, attachments: [], text: copied.text };
  if (expectedFiles) return { paths: [], attachments: [], text: '' };
  const clipboardReader = {
    readImage: () => clipboard.readImage(),
    availableFormats: () => clipboard.availableFormats(),
    readBuffer: (format: string) => clipboard.readBuffer(format),
    readText: () => clipboard.readText(),
    readHTML: () => clipboard.readHTML(),
  };
  const readOptions = { readSystemFileReferences: readSystemClipboardFileReferences };
  const referencedPaths = await readTaskClipboardFileReferencesFromClipboard(clipboardReader, readOptions);
  if (referencedPaths.length > 0) {
    return { paths: referencedPaths, attachments: [], text: readTaskClipboardResidualText(referencedPaths) };
  }
  // 文件引用已完整检查，图片回退不再重复启动系统剪贴板读取。
  const attachments = await readTaskClipboardAttachmentsFromClipboard(clipboardReader);
  if (attachments.length > 0) {
    return { paths: [], attachments, text: '' };
  }
  let text = '';
  try {
    text = clipboard.readText();
  } catch {
    // 剪贴板文字读取失败时按空内容处理，保留用户当前任务表单。
  }
  if (!keepLongText && text.length >= taskLongPasteThreshold) {
    return {
      paths: [],
      attachments: [{ name: 'Pasted text.txt', type: 'text/plain', text, kind: 'pasted_text' }],
      text: '',
    };
  }
  return { paths: [], attachments: [], text };
}

/** Finder 复制文件时剪贴板正文可能只有路径；只有正文里的路径已变成附件才剔除该行。 */
function readTaskClipboardResidualText(referencedPaths: readonly string[]): string {
  try {
    return extractTaskClipboardResidualText(clipboard.readText(), referencedPaths);
  } catch {
    // 剪贴板文字不可读时按没有正文处理，保留已经识别出的附件。
    return '';
  }
}

/** 按系统读取原生文件剪贴板，禁止把资源管理器文件图标当成附件图片。 */
async function readSystemClipboardFileReferences(): Promise<string[]> {
  if (process.platform === 'win32') {
    const { stdout } = await execFile(nativeDesktopHelperPath('zeus-windows-security.exe'), ['--clipboard-files'], { timeout: 3000, maxBuffer: 1024 * 1024, windowsHide: true });
    const paths: unknown = JSON.parse(stdout);
    if (!Array.isArray(paths) || paths.length > 128 || paths.some((path) => typeof path !== 'string' || !isAbsolute(path))) throw new Error('Windows 文件剪贴板返回了无效路径。');
    return paths as string[];
  }
  if (process.platform !== 'darwin') return [];
  try {
    const { stdout } = await execFile(
      '/usr/bin/osascript',
      [
        '-l',
        'JavaScript',
        '-e',
        `ObjC.import('AppKit');
// 只读取原生文件格式，不能把普通文本强制转换成文件 URL。
const pasteboard = $.NSPasteboard.generalPasteboard;
// Finder 多选文件分别保存在各个剪贴板条目中。
const items = pasteboard.pasteboardItems;
// URL 交给已有附件解析器解码和校验，不读取剪贴板正文。
const references = [];
if (!items.isNil()) {
  for (let index = 0; index < items.count; index++) {
    // 缺少文件格式的文本或图片条目不提供文件授权。
    const fileUrl = items.objectAtIndex(index).stringForType('public.file-url');
    if (!fileUrl.isNil()) references.push(ObjC.unwrap(fileUrl));
  }
}
if (references.length === 0) {
  // 旧文件列表仍是明确的文件格式，不从字符串或 HTML 推断路径。
  const filenames = pasteboard.propertyListForType('NSFilenamesPboardType');
  if (!filenames.isNil()) references.push(...ObjC.deepUnwrap(filenames));
}
JSON.stringify(references);`,
      ],
      { timeout: 1000, maxBuffer: 64 * 1024 },
    );
    /** 系统进程只返回有界文件引用，具体路径沿用共享解析与授权检查。 */
    const references: unknown = JSON.parse(stdout);
    if (!Array.isArray(references) || references.length > 128 || references.some((reference) => typeof reference !== 'string')) throw new Error('macOS 文件剪贴板返回了无效引用。');
    return references;
  } catch {
    // 原生文件格式不可读时继续已有图片回退，不从普通文本猜测文件路径。
    return [];
  }
}

/** 缩略图与完整预览共用会话附件授权及任务附件真实路径边界。 */
async function resolveAttachmentPreviewSource(resource: { localPath?: string; uploadRef?: string }): Promise<{ path: string; root: string } | null> {
  /** 会话资源解析器校验授权凭据或会话附件目录，并返回真实路径。 */
  const granted = await conversationInputResources?.resolve(resource);
  if (granted) return { path: granted, root: dirname(granted) };
  if (typeof resource.localPath !== 'string' || !isInsideTaskAttachmentDirectory(resource.localPath)) return null;
  /** 任务附件继续限制符号链接解析后的路径，不能借链接读取目录外文件。 */
  const path = await realpath(resource.localPath);
  return isInsideTaskAttachmentDirectory(path) ? { path, root: taskAttachmentDirectory() } : null;
}

/** 读取已授权的任务图片，包括自动创建任务引用的会话附件。 */
async function loadSavedTaskAttachmentPreview(path: string): Promise<{ previewUrl: string; mimeType: string } | null> {
  /** 两种预览沿用同一附件来源，不要求复制会话图片。 */
  const source = await resolveAttachmentPreviewSource({ localPath: path });
  if (!source) return null;
  const mimeType = filePreviewMime(source.path);
  if (!mimeType.startsWith('image/')) return null;
  if ((await stat(source.path)).size > filePreviewLimits.image) return null;
  const data = await readFile(source.path);
  const previewUrl = data.length && filePreviewKind(mimeType) === 'image' ? `data:${mimeType};base64,${data.toString('base64')}` : undefined;
  if (previewUrl) return { previewUrl, mimeType };
  try {
    const convertedImage = nativeImage.createFromPath(source.path);
    if (convertedImage.isEmpty()) return null;
    const convertedPreviewUrl = buildTaskAttachmentPreviewDataUrl(convertedImage.toPNG(), 'image/png');
    return convertedPreviewUrl ? { previewUrl: convertedPreviewUrl, mimeType: 'image/png' } : null;
  } catch {
    return null;
  }
}

async function openSavedTaskAttachment(path: string): Promise<{ opened: boolean; error?: string }> {
  if (typeof path !== 'string' || !isInsideTaskAttachmentDirectory(path)) return { opened: false, error: 'attachment_not_allowed' };
  try {
    const openError = await shell.openPath(path);
    return openError ? { opened: false, error: openError } : { opened: true };
  } catch (error) {
    return { opened: false, error: error instanceof Error ? error.message : 'open_attachment_failed' };
  }
}

function taskCommandResourceKey(commandId: string): string {
  if (typeof commandId !== 'string' || !commandId.trim() || commandId.length > 256 || commandId.includes('\0')) throw new TypeError('Task resource command identity is invalid.');
  return `command-${createHash('sha256').update(commandId).digest('hex').slice(0, 24)}`;
}

/** Windows 刷新文件要求可写句柄；调用前已收紧暂存副本权限并清除只读属性。 */
async function syncFile(path: string): Promise<void> {
  const handle = await open(path, process.platform === 'win32' ? 'r+' : 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** 两端均以不覆盖方式发布，Windows 交给写穿透移动完成。 */
async function publishTaskResourceFile(staging: string, destination: string, parentDirectory: string): Promise<void> {
  if (process.platform === 'win32') return publishFile(staging, destination, { replace: false });
  // 同一目录 hard-link 发布是原子 no-replace；不会覆盖检查后被并发创建的目标。
  await link(staging, destination);
  await unlink(staging);
  await syncDirectory(parentDirectory);
}

/** Windows 原生移动支持目录不覆盖发布，POSIX 保留同目录 claim 协议。 */
async function publishTaskResourceDirectory(staging: string, destination: string, parentDirectory: string): Promise<void> {
  if (process.platform === 'win32') {
    await windowsSecurityRequestAsync({ operation: 'move-entry', source: staging, target: destination });
    return;
  }
  // Node 没有暴露 renameat2(RENAME_NOREPLACE)。以同目录 O_EXCL claim 串行化协作写者，
  // 在 claim 内再次核对目标不存在，再原子 rename 发布完整目录树。
  const claimPath = join(parentDirectory, `.${basename(destination)}.cas-lock`);
  const claim = await open(claimPath, 'wx', 0o600);
  try {
    await claim.writeFile(`${basename(destination)}\n`);
    await claim.sync();
  } finally {
    await claim.close();
  }
  await syncDirectory(parentDirectory);
  try {
    const destinationExists = await lstat(destination).then(
      () => true,
      (error: unknown) => {
        if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      },
    );
    if (destinationExists) {
      throw Object.assign(new Error('Task resource directory CAS destination already exists.'), { code: 'EEXIST' });
    }
    await rename(staging, destination);
    await syncDirectory(parentDirectory);
  } finally {
    await unlink(claimPath).catch(() => undefined);
    await syncDirectory(parentDirectory);
  }
}

/** 私有暂存树按平台收紧权限并刷新文件，Windows 目录由最终写穿透移动发布。 */
async function hardenAndSyncTaskResourceTree(root: string): Promise<void> {
  const directories = [root];
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    if (!directory) continue;
    await chmod(directory, 0o700);
    if (process.platform === 'win32') await windowsSecurityRequestAsync({ operation: 'ensure-private', path: directory, kind: 'directory' });
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const entryStat = await lstat(path);
      if (entryStat.isSymbolicLink()) throw new Error('Task attachment staging tree contains a symbolic link.');
      if (entryStat.isDirectory()) {
        directories.push(path);
        pending.push(path);
      } else if (entryStat.isFile()) {
        await chmod(path, 0o600);
        if (process.platform === 'win32') await windowsSecurityRequestAsync({ operation: 'ensure-private', path, kind: 'file' });
        await syncFile(path);
      } else {
        throw new Error('Task attachment staging tree contains an unsupported entry.');
      }
    }
  }
  if (process.platform !== 'win32') for (const directory of directories.reverse()) await syncDirectory(directory);
}

async function saveTaskResourcePaths(paths: string[], commandId: string): Promise<TaskStoredResource[]> {
  if (paths.length === 0) return [];
  const attachmentDirectory = taskAttachmentDirectory();
  await mkdir(attachmentDirectory, { recursive: true, mode: 0o700 });
  const operationKey = taskCommandResourceKey(commandId);
  const resources: TaskStoredResource[] = [];
  const seen = new Set<string>();
  let batchBytes = 0;
  for (const [index, path] of paths.slice(0, maximumTaskResourceCount).entries()) {
    if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) continue;
    try {
      /** 任务与会话共用 macOS 文件引用解析，随后继续真实路径校验。 */
      const canonicalPath = await realpath(await resolveTaskClipboardFilePath(path));
      if (seen.has(canonicalPath)) continue;
      seen.add(canonicalPath);
      const sourceStat = await lstat(canonicalPath);
      if (sourceStat.isSymbolicLink() || (!sourceStat.isFile() && !sourceStat.isDirectory())) continue;
      const summary = sourceStat.isDirectory() ? await inspectTaskResourceTree(canonicalPath) : { bytes: sourceStat.size, entries: 1 };
      if (summary.bytes > maximumTaskResourceBytes || batchBytes + summary.bytes > maximumTaskResourceBatchBytes) {
        continue;
      }
      batchBytes += summary.bytes;
      const safeName = sanitizeTaskAttachmentFileName(basename(canonicalPath) || 'task-resource');
      const destination = join(attachmentDirectory, `${operationKey}-${index + 1}-${safeName}`);
      const rawExt = extname(safeName).replace(/[^\p{L}\p{N}._-]+/gu, '');
      const staging = join(attachmentDirectory, `.${basename(destination)}.${randomUUID()}${rawExt.length > 1 && rawExt.length <= 16 ? rawExt : '.tmp'}`);
      if (sourceStat.isDirectory()) {
        try {
          await cp(canonicalPath, staging, {
            recursive: true,
            errorOnExist: true,
            force: false,
            filter: async (source) => !(await lstat(source)).isSymbolicLink(),
          });
          await hardenAndSyncTaskResourceTree(staging);
          await publishTaskResourceDirectory(staging, destination, attachmentDirectory);
        } catch (error) {
          await rm(staging, { recursive: true, force: true }).catch(() => undefined);
          throw error;
        }
        resources.push({
          path: destination,
          name: safeName,
          kind: 'directory',
          mimeType: 'inode/directory',
          size: summary.bytes,
        });
        continue;
      }
      const sourceMimeType = inferTaskClipboardAttachmentMimeType(canonicalPath);
      let finalSafeName = safeName;
      let finalDestination = destination;
      let finalMimeType = sourceMimeType;
      let finalSize = sourceStat.size;
      let optimizedStaging: string | null = null;
      try {
        await copyFile(canonicalPath, staging, fsConstants.COPYFILE_EXCL);
        const optimized = await optimizeIngestedMediaFile({
          sourcePath: staging,
          fileName: safeName,
          mime: sourceMimeType,
          size: sourceStat.size,
          outputDirectory: attachmentDirectory,
        });
        const finalStaging = optimized.optimized ? optimized.outputPath : staging;
        if (optimized.optimized) {
          optimizedStaging = optimized.outputPath;
          finalSafeName = sanitizeTaskAttachmentFileName(optimized.fileName);
          finalDestination = join(attachmentDirectory, `${operationKey}-${index + 1}-${finalSafeName}`);
          finalMimeType = optimized.mime;
          finalSize = optimized.size;
        }
        await chmod(finalStaging, 0o600);
        await syncFile(finalStaging);
        await publishTaskResourceFile(finalStaging, finalDestination, attachmentDirectory);
      } finally {
        await unlink(staging).catch(() => undefined);
        if (optimizedStaging) await unlink(optimizedStaging).catch(() => undefined);
      }
      const kind = isSupportedImageInputMimeType(finalMimeType) ? 'image' : 'file';
      const previewUrl = kind === 'image' && finalSize <= maximumTaskResourceBytes ? buildTaskAttachmentPreviewDataUrl(await readFile(finalDestination), finalMimeType) : undefined;
      resources.push({
        path: finalDestination,
        name: finalSafeName,
        kind,
        mimeType: finalMimeType,
        size: finalSize,
        ...(previewUrl ? { previewUrl } : {}),
      });
    } catch {
      // 单个文件、目录或复制动作失败时保留同批次中的其他可用资源。
    }
  }
  return resources;
}

async function inspectTaskResourceTree(rootPath: string): Promise<{ bytes: number; entries: number }> {
  const pending = [rootPath];
  let bytes = 0;
  let entries = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) continue;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const entryPath = join(current, entry.name);
      const entryStat = await lstat(entryPath);
      if (entryStat.isSymbolicLink()) throw new Error('Task attachment directories cannot contain symbolic links.');
      entries += 1;
      if (entries > maximumTaskDirectoryEntries) throw new Error('Task attachment directory contains too many entries.');
      if (entryStat.isDirectory()) pending.push(entryPath);
      else if (entryStat.isFile()) bytes += entryStat.size;
      else throw new Error('Task attachment directory contains an unsupported entry.');
      if (bytes > maximumTaskResourceBytes) throw new Error('Task attachment directory is too large.');
    }
  }
  return { bytes, entries };
}

async function saveTaskAttachmentPayloads(attachments: TaskResourcePayload[], commandId: string): Promise<TaskStoredResource[]> {
  if (attachments.length === 0) return [];
  const attachmentDirectory = taskAttachmentDirectory();
  await mkdir(attachmentDirectory, { recursive: true, mode: 0o700 });
  const operationKey = taskCommandResourceKey(commandId);
  const savedAttachments: TaskStoredResource[] = [];
  let batchBytes = 0;
  for (const [index, attachment] of attachments.slice(0, maximumTaskResourceCount).entries()) {
    const text = typeof attachment?.text === 'string' ? attachment.text : undefined;
    const attachmentBuffer = text === undefined ? coerceTaskClipboardAttachmentBuffer(attachment?.data) : Buffer.from(text, 'utf8');
    if (!attachment || !attachmentBuffer || attachmentBuffer.byteLength === 0) continue;
    if (attachmentBuffer.byteLength > maximumTaskResourceBytes || batchBytes + attachmentBuffer.byteLength > maximumTaskResourceBatchBytes) {
      continue;
    }
    batchBytes += attachmentBuffer.byteLength;
    const pastedText = text !== undefined || attachment.kind === 'pasted_text';
    const rawSafeName = sanitizeTaskAttachmentFileName(attachment.name || `pasted-task-attachment-${index + 1}`);
    const rawMimeType = pastedText ? 'text/plain' : attachment.type || inferTaskClipboardAttachmentMimeType(rawSafeName);
    const optimized = pastedText ? null : await optimizeIngestedMediaBuffer({ bytes: attachmentBuffer, fileName: rawSafeName, mime: rawMimeType });
    const finalBuffer = optimized?.optimized ? optimized.bytes : attachmentBuffer;
    const safeName = sanitizeTaskAttachmentFileName(optimized?.optimized ? optimized.fileName : rawSafeName);
    const mimeType = optimized?.optimized ? optimized.mime : rawMimeType;
    const contentHash = createHash('sha256').update(finalBuffer).digest('hex');
    const filePath = join(attachmentDirectory, `${operationKey}-${index + 1}-${contentHash.slice(0, 16)}-${safeName}`);
    const staging = join(attachmentDirectory, `.${basename(filePath)}.${randomUUID()}.tmp`);
    // 粘贴得到的是剪贴板二进制内容；Main 进程落到本机 userData 后，只把路径回传给任务上下文。
    const handle = await open(staging, 'wx', 0o600);
    try {
      await handle.writeFile(finalBuffer);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await publishTaskResourceFile(staging, filePath, attachmentDirectory);
    } catch (error) {
      await unlink(staging).catch(() => undefined);
      throw error;
    }
    const kind: TaskStoredResourceKind = pastedText ? 'pasted_text' : isSupportedImageInputMimeType(mimeType) ? 'image' : 'file';
    savedAttachments.push({
      path: filePath,
      name: safeName,
      kind,
      mimeType,
      size: finalBuffer.byteLength,
      ...(pastedText ? { characterCount: text?.length ?? 0 } : {}),
      ...(pastedText && text !== undefined && text.length <= maximumTaskRestorableTextCharacters ? { restorableText: text } : {}),
      ...(kind === 'image' ? { previewUrl: buildTaskAttachmentPreviewDataUrl(finalBuffer, mimeType) } : {}),
    });
  }
  return savedAttachments;
}

/** 首屏直接读取权威设置；不等待宿主启动，也不维护第二份主题缓存。 */
function applyStartupAppearance(): void {
  if (dataRootPreparationError !== undefined) return;
  /** 与执行宿主使用同一个经过身份核对的数据根。 */
  const databasePath = activeZeusDataLayout().database;
  if (!existsSync(databasePath)) return;
  try {
    /** 启动外观只读一条设置，不建库、不迁移、不修改业务数据。 */
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      /** 只接受明确的外观枚举；首次使用、缺失或无效设置均跟随系统。 */
      const setting = database.prepare("SELECT json_extract(value_json, '$.appearance') AS appearance FROM settings WHERE key = ?").get('app.shell.settings');
      nativeTheme.themeSource = setting?.appearance === 'light' || setting?.appearance === 'dark' ? setting.appearance : 'system';
    } finally {
      database.close();
    }
  } catch {
    // 数据库尚未迁移、损坏或不可读时仍允许启动恢复页，具体错误交给既有启动链报告。
    console.warn('Zeus 启动主题暂不可读，首屏跟随系统。');
  }
}

async function initializeApplication(): Promise<void> {
  traceApplicationStartup('initialization_started');
  await app.whenReady();
  /** 协议页面由受信资源服务响应，页面自身不持有桌面 IPC 能力。 */
  protocol.handle('zeus-source-preview', (request) => {
    const url = new URL(request.url);
    /** 根据不可猜测的预览令牌定位所属工作树，不按 URL 接受任意根目录。 */
    const previews = [...fileSourceWorkspaces.values()].find((scope) => scope.previews.owns(url.hostname))?.previews ?? projectSourcePreviews;
    return previews.respond(url.hostname, url.pathname, request);
  });
  traceApplicationStartup('electron_ready');
  // macOS 根据普通应用身份显示 Zeus 的 Dock 图标。
  if (process.platform === 'darwin') app.setActivationPolicy('regular');
  applyApplicationVisualIdentity();
  if (readOnlyValidationDescriptor) {
    await verifyDesktopReadOnlyValidationDescriptor(readOnlyValidationDescriptor);
    installReadOnlyValidationIpcFence(ipcMain, readOnlyValidationDescriptor);
    traceApplicationStartup('read_only_validation_verified');
  }
  if (!readOnlyValidationDescriptor && !desktopFaultMonitor) {
    /** 崩溃转储先保存在同一数据根，只有用户选择上报才上传。 */
    const layout = activeZeusDataLayout();
    const crashDirectory = join(layout.localLogs, 'crashes');
    await mkdir(crashDirectory, { recursive: true, mode: 0o700 });
    await mkdir(join(layout.localLogs, 'fault-reports'), { recursive: true, mode: 0o700 });
    app.setPath('crashDumps', crashDirectory);
    const runId = randomUUID();
    crashReporter.start({ uploadToServer: false, compress: true, extra: { zeusRunId: runId } });
    process.report.directory = crashDirectory;
    process.report.filename = `main-fatal-${process.pid}.json`;
    process.report.excludeEnv = true;
    process.report.reportOnFatalError = true;
    /** 认证只经私有 IPC 送到本轮守护，不写入活动标记或报告。 */
    const reports = () => ({
      directory: join(layout.localLogs, 'fault-reports'),
      hostLog: join(layout.executionHost, 'host.log'),
      appVersion: app.getVersion(),
      ...(app.isPackaged ? { archivePath: app.getAppPath() } : {}),
      ...(localServerRuntime ? { core: localServerRuntime.config } : {}),
    });
    desktopFaultMonitor = startFaultMonitor({
      runId,
      mainPid: process.pid,
      startedAt: new Date().toISOString(),
      executable: process.execPath,
      args: process.argv.slice(1),
      dataRoot: layout.root,
      databasePath: layout.database,
      helperPath: process.platform === 'win32' ? nativeDesktopHelperPath('zeus-windows-security.exe') : nativeUpdateProgressHelperPath(),
      crashDirectory,
      reports: reports(),
      language: appShellSettings.appLanguage,
      appearance: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
      windows: () => BrowserWindow.getAllWindows().filter(isTrustedZeusRendererWindow),
      isReady: (window) => rendererBootstrapMonitor.isReady(window),
      windowScope: faultWindowScope,
      onWindowTimeout: (window, reason) => {
        const detail = reason === 'startup_timeout' ? nativeText('窗口在启动期限内未完成加载。', 'The window did not finish loading in time.') : nativeText('窗口持续无响应。', 'The window stopped responding.');
        const error = new Error(detail);
        handleLocalWindowFailure(window, error);
      },
      onUnavailable: () => {
        void dialog
          .showMessageBox({
            type: 'warning',
            title: nativeText('故障恢复监控不可用', 'Fault recovery monitoring is unavailable'),
            message: nativeText(
              'Zeus 无法启动独立故障监控。卡死或崩溃时可能无法自动保存现场，请重新启动应用。',
              'Zeus could not start its independent fault monitor. Evidence may not be saved automatically if the app freezes or crashes. Restart the application.',
            ),
            buttons: [nativeText('关闭', 'Close')],
            noLink: true,
          })
          .catch(() => undefined);
      },
      current: () => ({
        reports: reports(),
        language: appShellSettings.appLanguage,
        appearance: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
        configuration: {
          webviewDebugEnabled: appShellSettings.webviewDebugEnabled,
          multiWindowEnabled: appShellSettings.multiWindowEnabled,
          backgroundModeEnabled: appShellSettings.backgroundModeEnabled,
          gpuCompositing: app.getGPUFeatureStatus().gpu_compositing ?? 'unknown',
          ...(localServerRuntime ? { hostAppVersion: localServerRuntime.config.executionHostTransition.hostAppVersion, hostProtocolVersion: localServerRuntime.executionHost.protocolVersion } : {}),
        },
        ...(localServerRuntime?.executionHost.mode === 'detached' && localServerRuntime.executionHost.instanceId
          ? { core: { pid: localServerRuntime.executionHost.pid, instanceId: localServerRuntime.executionHost.instanceId, lastControlHeartbeatAt: localServerRuntime.executionHost.lastControlHeartbeatAt } }
          : {}),
      }),
    });
    ipcMain.on('zeus:renderer-health', (event, nonce: unknown) => desktopFaultMonitor?.heartbeat(event, nonce));
    ipcMain.on('zeus:fault-context', (event, context: unknown) => desktopFaultMonitor?.context(event, context));
    ipcMain.on('zeus:fault-breadcrumb', (event, entry: unknown) => desktopFaultMonitor?.breadcrumb(event, entry));
    powerMonitor.on('resume', () => desktopFaultMonitor?.resume());
    app.once('will-quit', () => desktopFaultMonitor?.close());
    process.on('uncaughtExceptionMonitor', (error) => desktopFaultMonitor?.fault('main_exception', undefined, error.stack ?? error.message));
  }
  registerFilePreview({
    commandLedger: activeMainCommandLedger,
    openSource: openFileSourceWorkspace,
    temporaryRoot: join(app.getPath('userData'), 'cache', 'file-previews', String(process.pid)),
    requireWindow: (event) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || window.isDestroyed() || !isTrustedZeusRendererWindow(window) || event.senderFrame !== event.sender.mainFrame) throw new Error('文件预览请求来自不受信窗口。');
      return window;
    },
    resolve: async (input, window) => {
      if (!input || typeof input !== 'object') throw new Error('文件预览请求无效。');
      if (input.kind === 'source' && input.projectId.startsWith('file-source:') && fileSourceWorkspaces.has(window)) {
        /** 源码页的媒体预览同样由当前窗口作用域检查。 */
        const scope = fileSourceWorkspaces.get(window)!;
        const root = await scope.loadRoot(input.projectId);
        const path = await scope.service.revealPath(input.projectId, input.path);
        return { sides: [{ name: input.path, label: '当前文件', root, path, edit: { root, path }, git: { root, path: input.path } }] };
      }
      if (input.kind === 'project-git' && !(typeof input.repositoryId === 'string' && input.repositoryId.startsWith('conversation:'))) {
        if (!projectGitWorkbench) throw new Error('Git 文件服务尚未就绪。');
        return projectGitWorkbench.loadFilePreview(input);
      }
      if (input.kind === 'attachment') {
        /** 与任务缩略图使用相同的受信附件来源。 */
        const source = await resolveAttachmentPreviewSource(input);
        if (!source) throw new Error('附件授权无效或文件已经移除。');
        return { sides: [{ name: basename(source.path), label: '附件', ...source }] };
      }
      if (!localServerRuntime) throw new Error('文件服务尚未就绪。');
      const config = await localServerRuntime.refreshConfig();
      const response = await fetch(`${config.baseUrl}/api/file-preview/intent`, { method: 'POST', headers: { authorization: `Bearer ${config.apiToken}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
      const payload = (await response.json()) as FilePreviewIntent & { message?: string };
      if (!response.ok || !Array.isArray(payload.sides)) throw new Error(payload.message || '无法读取文件预览授权。');
      return payload;
    },
  });
  setupIpc();
  // 本机日志入口不依赖后台服务，启动失败或维护模式下也必须能使用。
  setupMenu();
  traceApplicationStartup('app_menu_ready');
  applyStartupAppearance();
  // 窗口与本地服务并行启动：HTML 启动界面先出现，Renderer 会等待真实服务配置后再挂载业务界面。
  const initialWindowPromise = createWindow();
  void initialWindowPromise.catch(() => undefined);
  traceApplicationStartup('initial_window_requested');
  try {
    if (dataRootPreparationError !== undefined) {
      rejectRendererStartupDisposition(dataRootPreparationError);
      rejectRendererRuntimeReady(dataRootPreparationError);
      await initialWindowPromise;
      throw dataRootPreparationError;
    }
    const dataLayout = activeZeusDataLayout();
    const userDataPath = dataLayout.root;
    const browserAttachmentRoot = dataLayout.browserComments;
    const conversationAttachmentRoot = dataLayout.conversationAttachments;
    const conversationAttachmentGrantSecretPath = dataLayout.conversationAttachmentGrantSecret;
    const conversationAttachmentGrantSecret = readOnlyValidationDescriptor
      ? createHash('sha256').update(`zeus-read-only-validation-grant:${readOnlyValidationDescriptor.runId}:${readOnlyValidationDescriptor.manifestHash}`).digest('base64url')
      : await readOrCreateConversationAttachmentGrantSecret(conversationAttachmentGrantSecretPath);
    if (!readOnlyValidationDescriptor) {
      conversationInputResources = createConversationInputResourceBroker({
        attachmentRoot: conversationAttachmentRoot,
        grantSecret: conversationAttachmentGrantSecret,
        clipboard: {
          readImage: () => clipboard.readImage(),
          availableFormats: () => clipboard.availableFormats(),
          readBuffer: (format) => clipboard.readBuffer(format),
          readText: () => clipboard.readText(),
          readHTML: () => clipboard.readHTML(),
        },
        clipboardReadOptions: { readSystemFileReferences: readSystemClipboardFileReferences },
        convertImagePathToPng: (path) => {
          try {
            const image = nativeImage.createFromPath(path);
            return image.isEmpty() ? null : image.toPNG();
          } catch {
            return null;
          }
        },
      });
    }
    externalBrowserHost = createExternalBrowserHost({
      language: () => appShellSettings.appLanguage,
      runtimeRoot: dataLayout.browserExtensionRuntime,
      artifactRoot: browserAttachmentRoot,
      helperExecutable: browserNativeMessagingHelperPath(),
      testDistribution: isTestDistribution(),
      readOnlyValidation: Boolean(readOnlyValidationDescriptor),
      productionChromeExtensionId: process.env.ZEUS_CHROME_EXTENSION_ID,
      productionEdgeExtensionId: process.env.ZEUS_EDGE_EXTENSION_ID,
    });
    browserHost = createBrowserHost({
      passwords: new BrowserPasswordStore(join(dirname(dataLayout.browserState), 'passwords', 'passwords.enc'), createPlatformSecretStore({ service: activeDesktopKeychainService(), dataRootPath: dataLayout.root })),
      computer: () => {
        if (!computerHost) throw new Error('CUA 原生宿主尚未就绪。');
        return computerHost;
      },
      translation: createBrowserTranslationClient(async () => {
        if (!localServerRuntime) throw new Error('翻译服务尚未就绪。');
        return localServerRuntime.refreshConfig();
      }),
      language: () => appShellSettings.appLanguage,
      statePath: dataLayout.browserState,
      preloadPath: join(desktopRoot(), 'dist/preload/browser-page.cjs'),
      attachmentRoot: browserAttachmentRoot,
      defaultDownloadDirectory: dataLayout.browserDownloads,
      openExternal: (url) => shell.openExternal(url),
      mainCommandLedger: activeMainCommandLedger,
      legacySystemDownloadDirectory: app.getPath('downloads'),
      readOnlyValidation: Boolean(readOnlyValidationDescriptor),
      configureExternalBrowsers: (settings) => externalBrowserHost!.configure(settings),
      retiredNativeRuntimeCleanup: new RetiredNativeRuntimeCleanup(join(homedir(), '.codex'), dataLayout.retiredNativeRuntimeBackups),
    });
    for (const window of windows) browserHost.registerWindow(window);
    browserHost.registerIpc();
    await browserHost.initializeCua();
    computerHost = createComputerHost({
      browserEndpoint: () => browserHost?.getCuaEndpoint(),
      statePath: dataLayout.computerState,
      hostBundleId: app.isPackaged ? activeDataRootIdentity().bundleId : 'com.github.Electron',
      mainCommandLedger: activeMainCommandLedger,
      readOnlyValidation: Boolean(readOnlyValidationDescriptor),
    });
    computerHost.registerIpc();
    const nativeAutomationHost = createNativeAutomationHost({
      browser: browserHost,
      computer: computerHost,
      externalBrowser: externalBrowserHost,
      /** 仅 Main 可以打开用户持有的已验签工具窗口；实际 CLI 始终留在 Core Job。 */
      ensureWechatApplication: async ({ cliPathHint }) => {
        if (process.platform !== 'win32' || readOnlyValidationDescriptor) throw new Error('当前环境不允许启动微信开发者工具。');
        return windowsSecurityRequestAsync<{ applicationPath: string; cliPath: string }>({ operation: 'open-wechat-application', ...(cliPathHint ? { cliPathHint } : {}) });
      },
      /** 用户持有的 Codex daemon 只由 Main 的固定官方入口启动。 */
      ensureCodexRemoteControl: async (retryProxyHandoff) => {
        if (process.platform !== 'win32' || readOnlyValidationDescriptor) throw new Error('当前环境不允许启动 Codex Windows 守护进程。');
        /** 以当前 Core 端点为准，交接过程中 Main 的进程环境可能仍指向旧代理。 */
        const runtime = localServerRuntime ?? (await rendererRuntimeReady);
        return ensureWindowsCodexRemoteControl(dataLayout.codexHome, await readNetworkProxyAddress(runtime.config), desktopShutdown.signal, retryProxyHandoff);
      },
      beforeNetwork: async () => {
        await rendererRuntimeReady;
      },
      beforeExternalBrowser: () => externalBrowserReady,
    });
    traceApplicationStartup('local_resources_ready');
    const mainProjectRoot = readOnlyValidationDescriptor?.validationRoot ?? resolveMainProjectRoot();
    const codexNativeEnabled = !readOnlyValidationDescriptor && process.env.ZEUS_CODEX_NATIVE_ENABLED !== '0';
    const allowUntrustedReleaseUpdateTest = !readOnlyValidationDescriptor && isTestDistribution() && process.env.ZEUS_ALLOW_UNTRUSTED_UPDATE_TEST === '1';
    const keychainService = activeDesktopKeychainService();
    // 认证辅助程序随包长期存在；Core、交付任务与模型命令继承同一入口和凭据隔离身份。
    if (!readOnlyValidationDescriptor) configureProjectGitAuthentication(nativeDesktopHelperPath(process.platform === 'win32' ? 'ZeusGitAskpass.exe' : 'ZeusGitAskpass'), keychainService);
    // Main 只持有窗口、BrowserHost 与短期连接凭据；独立 Zeus Core 是唯一业务 SQLite 写入者。
    const { startDesktopLocalServer } = await import('./localServerRuntime.js');
    traceApplicationStartup('local_server_module_ready', sanitizeRendererRuntimeLogDetail(`Core 项目根目录：${mainProjectRoot}`));
    localServerStartup = startDesktopLocalServer({
      userDataPath,
      shutdownSignal: desktopShutdown.signal,
      dataLayout,
      projectRoot: mainProjectRoot,
      dataRootIdentity: zeusDataRootHostIdentity(activeDataRootIdentity()),
      appVersion: app.getVersion(),
      keychainService,
      telegramToken: readOnlyValidationDescriptor ? undefined : process.env.ZEUS_TELEGRAM_BOT_TOKEN,
      telegramAllowedUserIds: readOnlyValidationDescriptor ? undefined : parseTelegramAllowedUserIds(process.env.ZEUS_TELEGRAM_ALLOWED_USER_IDS),
      codexNativeEnabled,
      codexLegacyImportRoot: readOnlyValidationDescriptor ? undefined : dataLayout.codexLegacyImports,
      codexHome: readOnlyValidationDescriptor ? undefined : dataLayout.codexHome,
      codexConfigImportSourceRoot: readOnlyValidationDescriptor ? undefined : join(homedir(), '.codex'),
      releaseUpdateManifestUrl: allowUntrustedReleaseUpdateTest ? process.env.ZEUS_RELEASE_UPDATE_MANIFEST_URL : undefined,
      allowUntrustedReleaseUpdateTest,
      taskAttachmentRoot: dataLayout.taskAttachments,
      browserAttachmentRoot,
      conversationAttachmentRoot,
      conversationAttachmentGrantSecret,
      conversationAttachmentGrantSecretPath,
      browserAutomation: nativeAutomationHost,
      readOnlyValidation: readOnlyValidationDescriptor,
      onRestarted: async (config) => {
        startupSettings = undefined;
        // 保留各窗口的页面和草稿，连接凭据仍由 Renderer 经原有 IPC 主动取得。
        for (const window of [...windows, ...taskGitDeliveryWindows.values(), ...projectGitDiffWindows, menuBarUsageWindow]) {
          if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('zeus:local-server-restarted');
        }
        await initializeNetworkProxy(config);
        // 本地服务异常重启后，依赖旧 WebSocket 的系统通知桥必须重建，避免继续挂在旧端口。
        if (!readOnlyValidationDescriptor) applySystemNotificationBridge();
      },
    });
    localServerRuntime = await localServerStartup;
    localServerStartup = undefined;
    if (desktopShutdown.signal.aborted) return;
    traceApplicationStartup('local_server_ready');
    // Main 和浏览器连接 Core 固定出口，后续保存设置时无需重启。
    await initializeNetworkProxy(localServerRuntime.config);
    if (!readOnlyValidationDescriptor) {
      const stopSuggestionNetworkBridge = startInputSuggestionNetworkBridge(() => localServerRuntime?.config);
      app.once('will-quit', stopSuggestionNetworkBridge);
    }
    // 代理已生效后才启用外部浏览器；失败留给该功能自己的调用者。
    externalBrowserReady = browserHost.initializeExternalBrowsers();
    void externalBrowserReady.catch((error) => console.warn('外部浏览器初始化失败。', error));
    if (!readOnlyValidationDescriptor) {
      projectSourceWorkspace = new ProjectSourceWorkspaceService({
        loadProjectRoot: loadProjectRootForSourceWorkspace,
        trashItem: (path) => shell.trashItem(path),
      });
      projectGitWorkbench = new ProjectGitWorkbenchService(loadProjectIdentity);
    }
    appShellSettings = await loadMainAppShellSettings(localServerRuntime.config);
    browserHost?.syncPageLanguage();
    traceApplicationStartup('app_shell_settings_ready');

    if (!readOnlyValidationDescriptor) applyLoginItemSettings();
    setupMenu();
    if (!readOnlyValidationDescriptor) {
      setupTraySafely();
      applySystemNotificationBridge();
    }
    resolveRendererRuntimeReady(localServerRuntime);
    resolveRendererStartupDisposition();
    // 首屏就绪信号先送达，更新状态只在自己的入口等待。
    auxiliaryServicesReady = new Promise<void>((resolve) => setImmediate(resolve)).then(async () => {
      // 更新服务属于附属功能，初始化失败只停用更新入口。
      try {
        if (app.isPackaged && !readOnlyValidationDescriptor) {
          releaseUpdateService = createReleaseUpdateService({
            userDataPath,
            currentAppPath: currentAppBundlePath(),
            currentExecutablePath: process.execPath,
            currentAppVersion: app.getVersion(),
            localServerConfig: () => {
              if (!localServerRuntime) throw new Error('Zeus local server is not ready.');
              return localServerRuntime.config;
            },
            isPackaged: true,
            testMode: isTestDistribution(),
            allowUntrustedTestUpdate: allowUntrustedReleaseUpdateTest,
            releaseUpdateManifestUrl: allowUntrustedReleaseUpdateTest ? process.env.ZEUS_RELEASE_UPDATE_MANIFEST_URL : undefined,
            /** Windows 权限受限时先定位文件，退出 Zeus 后用户仍能找到安装器；macOS 保留 DMG 安全检查。 */
            openDownloadedArtifact: async (path) => {
              if (process.platform === 'win32') {
                shell.showItemInFolder(path);
                return;
              }
              if (process.platform === 'darwin') await execFile(nativeUpdateProgressHelperPath(), ['--quarantine-download', path], { timeout: 10_000 });
              /** 系统返回空字符串才表示已接受打开请求。 */
              const error = await shell.openPath(path);
              if (error) throw new Error('无法打开已下载的安装包，请稍后重试。', { cause: error });
            },
            onInstallReady: requestUpgradeHandoffQuit,
          });
          releaseUpdateController = createReleaseUpdateController({
            helperPath: process.platform === 'win32' ? nativeDesktopHelperPath('zeus-windows-security.exe') : nativeUpdateProgressHelperPath(),
            language: () => appShellSettings.appLanguage,
            service: releaseUpdateService,
            /** 发布清单中的链接也必须属于 Zeus 官方发布目录。 */
            openDownloadPage: async (value) => {
              const url = new URL(value);
              if (url.protocol !== 'https:' || url.hostname !== 'github.com' || Boolean(url.port || url.username || url.password) || !url.pathname.startsWith('/imchenway/zeus/releases/'))
                throw new Error('更新下载页面不是 Zeus 官方发布地址。');
              const result = await openExternalHttpsUrl({ url: value, openExternal: (target) => shell.openExternal(target) });
              if (!result.opened) throw new Error('无法打开更新下载页面，请稍后重试。');
            },
            currentVersion: app.getVersion(),
            canInstall: assertUpdateCanInstall,
          });
          // Windows 原生窗口冷启动移到后台；预热失败保留菜单点击时的正常重试。
          if (process.platform === 'win32') void releaseUpdateController.warmup().catch((error: unknown) => console.warn('Zeus 更新窗口预热失败。', error));
        }
      } catch (error) {
        releaseUpdateService = undefined;
        releaseUpdateController = undefined;
        console.warn('Zeus 更新服务初始化失败，继续启动。', error);
      }
      // 自动检查启动失败不能影响本地服务与主界面就绪。
      try {
        if (releaseUpdateController && (!isTestDistribution() || allowUntrustedReleaseUpdateTest)) {
          automaticUpdateScheduler = createAutomaticUpdateScheduler({
            statePath: join(dataLayout.releaseUpdates, 'automatic-update-state.json'),
            intervalMs: automaticUpdateTiming(automaticUpdateIntervalMs, 'ZEUS_AUTO_UPDATE_INTERVAL_MS', allowUntrustedReleaseUpdateTest),
            initialDelayMs: automaticUpdateTiming(automaticUpdateInitialDelayMs, 'ZEUS_AUTO_UPDATE_INITIAL_DELAY_MS', allowUntrustedReleaseUpdateTest),
            controller: releaseUpdateController,
            updateCodexAutomatically,
            onIndicatorChange: broadcastAutomaticUpdateIndicator,
            notifyReady: (latestVersion, showProgress, manualInstall) => {
              if (desktopShutdown.signal.aborted || isZeusApplicationForeground() || !appShellSettings.desktopNotificationsEnabled || !Notification.isSupported()) return false;
              const notification = new Notification({
                title: appShellSettings.appLanguage === 'zh-CN' ? 'Zeus 更新已下载' : 'Zeus Update Downloaded',
                body:
                  appShellSettings.appLanguage === 'zh-CN'
                    ? manualInstall
                      ? `Zeus ${latestVersion} 已下载。打开安装包完成安装。`
                      : `Zeus ${latestVersion} 已下载。重启后可安装更新。`
                    : manualInstall
                      ? `Zeus ${latestVersion} is downloaded. Open the installer to install the update.`
                      : `Zeus ${latestVersion} is downloaded. Restart to install the update.`,
              });
              notification.on('click', () => {
                if (!desktopShutdown.signal.aborted) void showProgress().catch(showUpdateOpenFailure);
              });
              notification.show();
              return true;
            },
          });
          await automaticUpdateScheduler.start();
          powerMonitor.on('resume', handleAutomaticUpdateResume);
        }
      } catch (error) {
        automaticUpdateScheduler?.stop();
        automaticUpdateScheduler = undefined;
        console.warn('Zeus 自动更新调度初始化失败，继续启动。', error);
      }
      traceApplicationStartup('update_scheduler_ready');
    });
    void auxiliaryServicesReady.catch((error) => console.warn('附属服务初始化失败。', error));
    await initialWindowPromise;
    traceApplicationStartup('initialization_finished');
  } catch (error) {
    if (isConversationStoreMigrationError(error)) {
      console.error('Zeus unified conversation store migration paused startup', error);
      return;
    }
    const maintenance = normalizeExecutionHostMaintenanceStatus(error);
    if (maintenance) {
      executionHostMaintenance = maintenance;
      resolveRendererStartupDisposition();
      console.error('Zeus execution-host protocol is incompatible; startup entered maintenance mode', maintenance);
      await initialWindowPromise;
      traceApplicationStartup('execution_host_maintenance_ready');
      return;
    }
    rejectRendererStartupDisposition(error);
    rejectRendererRuntimeReady(error);
    throw error;
  }
}

function normalizeExecutionHostMaintenanceStatus(error: unknown): ExecutionHostMaintenanceStatus | null {
  if (!error || typeof error !== 'object' || Array.isArray(error)) return null;
  const candidate = error as { code?: unknown; maintenance?: unknown };
  const maintenanceCodes = new Set([
    'ZEUS_EXECUTION_HOST_PROTOCOL_INCOMPATIBLE',
    'ZEUS_EXECUTION_HOST_DATA_ROOT_IDENTITY_MISMATCH',
    'ZEUS_EXECUTION_HOST_OWNER_METADATA_CONFLICT',
    'ZEUS_EXECUTION_HOST_OWNER_UNCONFIRMED',
    'ZEUS_EXECUTION_HOST_STARTUP_TIMEOUT',
  ]);
  if (typeof candidate.code !== 'string' || !maintenanceCodes.has(candidate.code) || !candidate.maintenance || typeof candidate.maintenance !== 'object' || Array.isArray(candidate.maintenance)) return null;
  const maintenance = candidate.maintenance as Record<string, unknown>;
  if (
    typeof maintenance.code !== 'string' ||
    !maintenanceCodes.has(maintenance.code) ||
    !Number.isInteger(maintenance.currentProtocolVersion) ||
    !(maintenance.hostProtocolVersion === null || Number.isInteger(maintenance.hostProtocolVersion)) ||
    !(maintenance.hostAppVersion === null || (typeof maintenance.hostAppVersion === 'string' && Boolean(maintenance.hostAppVersion.trim()))) ||
    !(maintenance.hostPid === null || (Number.isInteger(maintenance.hostPid) && Number(maintenance.hostPid) > 1)) ||
    !(maintenance.hostGenerationId === null || (typeof maintenance.hostGenerationId === 'string' && Boolean(maintenance.hostGenerationId.trim()))) ||
    !(maintenance.stage === null || (typeof maintenance.stage === 'string' && Boolean(maintenance.stage.trim()))) ||
    typeof maintenance.detectedAt !== 'string' ||
    !Number.isFinite(Date.parse(maintenance.detectedAt)) ||
    typeof maintenance.message !== 'string' ||
    !maintenance.message.trim()
  )
    return null;
  return maintenance as unknown as ExecutionHostMaintenanceStatus;
}

function isConversationStoreMigrationError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' && error.code.startsWith('ZEUS_CONVERSATION_MIGRATION_');
}

function handleFatalStartupError(error: unknown): void {
  fatalStartup = true;
  desktopFaultMonitor?.fault('startup_failed', mainWindow, error instanceof Error ? (error.stack ?? error.message) : String(error));
  traceApplicationStartup('initialization_failed', sanitizeRendererRuntimeLogDetail(error instanceof Error ? error.message : String(error)));
  // Renderer 已通过被拒绝的启动配置进入唯一“启动失败”页；Main 只记录日志，
  // 不再叠加原生错误弹窗或主动退出造成白屏。
  console.error('Zeus startup failed', error);
  void revealOrCreateMainWindow().catch((windowError) => {
    console.error('Zeus 启动失败页无法创建窗口。', windowError);
    app.exit(1);
  });
}

/** 页面和 preload 都可能损坏；系统对话框独立提供人工恢复，不重试结果未知的业务操作。 */
async function showRendererBootstrapFailure(window: BrowserWindow, error: unknown, isMainWindow = true): Promise<void> {
  /** 复用运行日志脱敏，避免启动错误中的凭据进入日志或系统对话框。 */
  const detail = sanitizeRendererRuntimeLogDetail(error instanceof Error ? error.message : String(error));
  console.error('Zeus renderer bootstrap failed', detail);
  traceApplicationStartup('renderer_bootstrap_failed', detail, window.id);
  while (!window.isDestroyed()) {
    /** 冷启动中的辅助窗口可能尚未显示，沿用当前主窗口作为提示的所有者。 */
    const owner = !window.isVisible() && mainWindow?.isVisible() ? mainWindow : window;
    /** 异步系统对话框不阻塞 Main 的宿主心跳和退出清理。 */
    const answer = await dialog.showMessageBox(owner, {
      type: 'error',
      title: desktopDisplayName(),
      message: isMainWindow ? nativeText('Zeus 窗口无法加载', 'Zeus could not load this window') : nativeText('当前 Zeus 窗口出现故障', 'This Zeus window encountered an error'),
      detail: isMainWindow ? `${detail}\n\n${nativeText('重新启动会中断仍在运行的工作。', 'Restarting will interrupt any work still running.')}` : detail,
      buttons: [isMainWindow ? nativeText('退出 Zeus', 'Quit Zeus') : nativeText('关闭窗口', 'Close Window'), nativeText('打开运行日志', 'Open Logs'), ...(isMainWindow ? [nativeText('重新启动', 'Restart')] : [])],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });
    if (window.isDestroyed()) return;
    if (answer.response === 1) {
      await openLogsDirectoryFromMenu();
      continue;
    }
    if (answer.response === 2) requestFullAppRestart();
    else if (isMainWindow) app.quit();
    else window.destroy();
    return;
  }
}

const auxiliaryWindowFailureNotices = new WeakSet<BrowserWindow>();

/** 同一辅助窗口的失败只处理一次，后台实例由下次打开重新创建。 */
function handleLocalWindowFailure(window: BrowserWindow, error: Error): void {
  if (window.isDestroyed() || auxiliaryWindowFailureNotices.has(window)) return;
  if (faultWindowScope(window) === 'background') {
    traceApplicationStartup('background_window_discarded', sanitizeRendererRuntimeLogDetail(error.message), window.id);
    window.destroy();
    return;
  }
  auxiliaryWindowFailureNotices.add(window);
  void showRendererBootstrapFailure(window, error, false)
    .catch((failure: unknown) => console.error('Zeus 无法显示辅助窗口错误。', failure))
    .finally(() => auxiliaryWindowFailureNotices.delete(window));
}

/** 应用初始化失败由协调器统一记录和唤回主窗口。 */
const startupCoordinator = createStartupCoordinator({
  initialize: initializeApplication,
  revealOrCreateMainWindow,
  onFatalStartupError: handleFatalStartupError,
});
/** 所有工作窗口共用首次就绪状态，实际加载失败只触发一次恢复。 */
const rendererBootstrapMonitor = createRendererBootstrapMonitor<BrowserWindow>({
  onFailure: (window, error) => {
    if (!windows.has(window) || hasReadyPeerWindow(window)) {
      handleLocalWindowFailure(window, error instanceof Error ? error : new Error(String(error)));
      return;
    }
    void startupCoordinator.fail(error);
    if (desktopFaultMonitor) desktopFaultMonitor.fault('startup_failed', window, error instanceof Error ? (error.stack ?? error.message) : String(error));
    else void showRendererBootstrapFailure(window, error).catch((recoveryError: unknown) => console.error('Zeus 无法显示窗口加载错误。', recoveryError));
  },
});

function requestMainWindow(): Promise<void> {
  if (fatalStartup) return Promise.resolve();
  return startupCoordinator.requestMainWindow();
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    // 自动化的重复启动不能唤起已有窗口；用户主动打开仍沿用原行为。
    if (argv.includes(`--${computerBackgroundLaunchSwitch}`)) return;
    void requestMainWindow();
  });
  void requestMainWindow();
}

/** 原生弹窗跟随当前应用语言；设置加载前使用已有中文默认值。 */
function nativeText(zh: string, en: string): string {
  return appShellSettings.appLanguage === 'en-US' ? en : zh;
}

/** 未保存检查通过后，普通退出直接关闭后台；重启继续核对活动工作。 */
async function resolveDesktopQuitMode(): Promise<DesktopLocalServerCloseMode | 'cancel'> {
  // 取消结果未知时不能借后续普通退出让待命安装器继续安装。
  if (pendingUpgradeHandoff?.cancellationRequested) return cancelRequestedRestart();
  upgradeStopActiveCompleted = false;
  taskTableLayoutQuitPending = false;
  taskTableLayoutQuitApproved = false;
  taskTableLayoutCloseApprovedWindowIds.clear();
  pendingTaskTableLayoutWindowCloseIds.clear();
  // 用户明确选择退出即授权停止工作，不再把退出改成后台运行或状态查询。
  if (!fullRestartRequested && !upgradeHandoffRequested) return 'final_quit';
  // 只读验收副本不得使用正式数据投影中的历史活动计数阻塞退出。
  if (readOnlyValidationDescriptor) return 'final_quit';
  if (storageRecoveryRestart.isRequested()) return 'final_quit';
  const runtime = localServerRuntime;
  if (!runtime) {
    const confirmed = await confirmRequestedRestart(nativeText('无法读取后台状态。重启可能中断尚未完成的工作。', 'The background service status is unavailable. Restarting may interrupt unfinished work.'));
    return confirmed ? requestedRestartQuitMode() : cancelRequestedRestart();
  }
  let status;
  try {
    status = await runtime.getStatus();
  } catch {
    const confirmed = await confirmRequestedRestart(
      nativeText(
        '无法确认哪些工作仍在运行。重启可能中断对话、待回答或待授权的请求，以及正在运行的工具和命令。',
        'Zeus cannot determine which work is still active. Restarting may interrupt conversations, pending answers or approvals, and running tools or commands.',
      ),
    );
    if (!confirmed) return cancelRequestedRestart();
    /** 完整重启的关闭阶段负责停止活动工作，必要时强制关闭已核验的 Core。 */
    if (!upgradeHandoffRequested) return 'final_quit';
    try {
      await runtime.stopActiveWork('upgrade_restart');
      upgradeStopActiveCompleted = true;
    } catch (error) {
      console.error('Zeus 停止活动工作未取得回执，将在退出阶段继续关闭旧宿主。', error);
    }
    return requestedRestartQuitMode();
  }
  if (!status.hasActiveWork) return requestedRestartQuitMode();
  if (fullRestartRequested || upgradeHandoffRequested) {
    const effectfulTurnDetail =
      typeof status.effectfulTurnCount === 'number'
        ? nativeText(`其中 ${status.effectfulTurnCount} 个已开始执行可能修改文件或其他应用的操作`, `${status.effectfulTurnCount} have started actions that may change files or other apps`)
        : nativeText('无法确认其中多少个已开始修改文件或其他应用', 'Zeus cannot confirm how many have started changing files or other apps');
    const confirmed = await confirmRequestedRestart(
      nativeText(
        `重启会停止 ${status.activeTurnCount} 个正在处理的请求（${effectfulTurnDetail}）、${status.waitingRequestCount} 个等待回答或授权的请求、${status.activeRuntimeCount} 个其他运行中的工具，以及 ${status.activeCommandRunCount} 个命令。`,
        `Restarting will stop ${status.activeTurnCount} active requests (${effectfulTurnDetail}), ${status.waitingRequestCount} requests awaiting answers or approvals, ${status.activeRuntimeCount} other running tools, and ${status.activeCommandRunCount} commands.`,
      ),
    );
    if (!confirmed) return cancelRequestedRestart();
    if (!upgradeHandoffRequested) return 'final_quit';
    try {
      await runtime.stopActiveWork('upgrade_restart');
      upgradeStopActiveCompleted = true;
    } catch (error) {
      console.error('Zeus 停止活动工作未取得回执，将在退出阶段继续关闭旧宿主。', error);
    }
    return requestedRestartQuitMode();
  }
  return 'final_quit';
}

/** 升级与完整重启都要求关闭旧 Core；仅 Windows 提前展示可取消的安装准备窗口。 */
async function requestedRestartQuitMode(): Promise<'upgrade_shutdown' | 'final_quit' | 'cancel'> {
  if (upgradeHandoffRequested) {
    const handoff = pendingUpgradeHandoff;
    if (!handoff) {
      await showRestartCancelled(nativeText('更新所需的信息已失效，本次重启已取消。更新仍等待安装。', 'The information needed to install the update is no longer valid. Restarting was cancelled; the update is still pending.'));
      return cancelRequestedRestart();
    }
    if (handoff.cancellationRequested) return cancelRequestedRestart();
    try {
      if (process.platform === 'win32') await handoff.activate();
    } catch (error) {
      console.error('Zeus 无法在确认后准备升级接力；已取消重启。', error);
      await showRestartCancelled(nativeText('更新安装准备失败，本次重启已取消。', 'The update could not be prepared. Restarting was cancelled.'));
      return cancelRequestedRestart();
    }
    return 'upgrade_shutdown';
  }
  return 'final_quit';
}

/** 先确认安装器已取消，再清除退出意图；取消失败保留现场且禁止退出。 */
async function cancelRequestedRestart(): Promise<'cancel'> {
  const handoff = pendingUpgradeHandoff;
  if (handoff) {
    handoff.cancellationRequested = true;
    try {
      await handoff.cancel?.();
    } catch (error) {
      handoff.reject(error);
      if (!handoff.cancellationErrorShown) {
        handoff.cancellationErrorShown = true;
        await showRestartCancelled(
          nativeText(
            `安装器取消结果无法确认，Zeus 已阻止继续退出。请保留当前窗口并检查更新记录。${error instanceof Error ? `\n${error.message}` : ''}`,
            `The installer cancellation could not be confirmed. Zeus has blocked shutdown. Keep this window open and check the update records.${error instanceof Error ? `\n${error.message}` : ''}`,
          ),
        );
      }
      throw error;
    }
    handoff.resolve(false);
  }
  pendingUpgradeHandoff = null;
  fullRestartRequested = false;
  upgradeHandoffRequested = false;
  upgradeStopActiveCompleted = false;
  taskTableLayoutQuitApproved = false;
  return 'cancel';
}

async function confirmRequestedRestart(detail: string): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    title: nativeText('重启会停止正在运行的工作', 'Restarting will stop active work'),
    message: nativeText('停止正在运行的工作并重启 Zeus？', 'Stop active work and restart Zeus?'),
    detail,
    buttons: [nativeText('停止工作并重启', 'Stop work and restart'), nativeText('取消', 'Cancel')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const targetWindow = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const result = targetWindow ? await dialog.showMessageBox(targetWindow, options) : await dialog.showMessageBox(options);
  return result.response === 0;
}

/** 对话框正文显示结果与下一步，标题栏使用应用名。 */
async function showRestartCancelled(detail: string, message = nativeText('重启已取消', 'Restart cancelled')): Promise<void> {
  const options = {
    type: 'warning' as const,
    title: desktopDisplayName(),
    message,
    detail,
    buttons: [nativeText('关闭', 'Close')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const targetWindow = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  if (targetWindow) await dialog.showMessageBox(targetWindow, options);
  else await dialog.showMessageBox(options);
}

app.on(
  'before-quit',
  createBeforeQuitCleanupHandler({
    shouldDeferQuit: () => !taskTableLayoutQuitApproved && taskTableLayoutDirtyWindowIds.size > 0,
    requestQuitConfirmation: () => {
      if (taskTableLayoutQuitPending) return;
      taskTableLayoutQuitPending = true;
      for (const window of windows) {
        if (!window.isDestroyed() && taskTableLayoutDirtyWindowIds.has(window.id)) {
          window.webContents.send('zeus:unsaved-changes-close-requested');
        }
      }
    },
    closeSystemNotifications: () => {
      try {
        systemNotificationBridge?.close();
      } catch (error) {
        if (!upgradeHandoffRequested) throw error;
        console.error('Zeus 系统通知资源关闭失败，将继续升级退出流程。', error);
      } finally {
        systemNotificationBridge = undefined;
      }
    },
    resolveQuitMode: resolveDesktopQuitMode,
    /** 在关闭 Core 前通知所有桌面窗口暂停重连。 */
    onQuitStateChanged: (quitting) => {
      // 清理失败会保留窗口，但当前进程已经不能检查更新。
      if (!quitting && desktopShutdown.signal.aborted) setupMenu();
      desktopFaultMonitor?.quitting(quitting);
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('zeus:quit-state-changed', quitting);
      }
    },
    closeLocalServer: async (mode) => {
      desktopShutdown.abort();
      broadcastAutomaticUpdateIndicator(null);
      /** 每个清理阶段都保留失败原因，辅助资源超时不能阻止关闭 Core。 */
      const cleanupErrors: unknown[] = [];
      /** 默认等待五秒；Core 和原生助手使用各自的退出时限，单位为毫秒。 */
      const attemptCleanup = async (label: string, operation: () => void | Promise<void>, timeoutMs = 5_000): Promise<void> => {
        try {
          await withCloseTimeout(Promise.resolve().then(operation), timeoutMs, `Zeus 退出清理超时：${label}`);
        } catch (error) {
          cleanupErrors.push(Object.assign(new Error(`Zeus 退出清理失败：${label}`), { cause: error }));
        }
      };
      /** Windows 安装器等待旧 Zeus 退出，准备窗口覆盖这段等待。 */
      const keepUpdateProgress = process.platform === 'win32' && mode === 'upgrade_shutdown';
      /** 完整重启与安装升级需要确认独立 Core 和专属模型进程都已退出。 */
      const cleanRestart = !readOnlyValidationDescriptor && (mode === 'upgrade_shutdown' || (fullRestartRequested && !storageRecoveryRestart.isRequested()));
      /** 在 Main 退出前收尾更新进度窗口及其宿主。 */
      const closeUpdateController = () =>
        attemptCleanup(
          '更新控制器',
          async () => {
            if (process.platform !== 'win32' && (mode === 'upgrade_handoff' || mode === 'upgrade_shutdown')) return;
            await releaseUpdateController?.closeAndWait();
            releaseUpdateController = undefined;
          },
          15_000,
        );
      await attemptCleanup(
        '后台宿主初始化',
        async () => {
          await localServerStartup?.catch(() => undefined);
        },
        10_000,
      );
      await attemptCleanup('附属服务初始化', () => auxiliaryServicesReady);
      await attemptCleanup('输入建议诊断日志', async () => {
        await inputSuggestionUiDiagnostics?.flush();
      });
      await attemptCleanup('外部浏览器初始化', () => externalBrowserReady.catch(() => undefined));
      await attemptCleanup('自动更新调度器', () => {
        automaticUpdateScheduler?.stop();
        automaticUpdateScheduler = undefined;
      });
      await attemptCleanup('电源监听器', () => {
        powerMonitor.removeListener('resume', handleAutomaticUpdateResume);
      });
      if (!keepUpdateProgress) await closeUpdateController();
      await attemptCleanup('内置浏览器宿主', async () => {
        await browserHost?.close();
        browserHost = undefined;
      });
      await attemptCleanup('Computer Use 宿主', async () => {
        await computerHost?.close();
        computerHost = undefined;
      });
      await attemptCleanup('Chrome 与 Edge 原生浏览器宿主', async () => {
        await externalBrowserHost?.close();
        externalBrowserHost = undefined;
      });
      conversationInputResources = undefined;
      // 即使任一前序 UI/平台资源清理失败，Detached Core 关闭也必须独立尝试。
      let coreStopped = false;
      await attemptCleanup(
        'Detached Core',
        async () => {
          if (localServerRuntime) {
            const runtime = localServerRuntime;
            if (mode === 'upgrade_shutdown') {
              /** 安装器接手前，优雅退出超时使用同一宿主身份执行强制关闭。 */
              await withCloseTimeout(runtime.close(mode, { skipStopActive: upgradeStopActiveCompleted }), desktopExecutionHostCloseTimeoutMs, 'Zeus Core 正常退出超时。').catch((error: unknown) => {
                console.error('Zeus Core 正常退出未完成，尝试强制关闭。', error);
                return withCloseTimeout(runtime.close('force_quit'), 10_000, 'Zeus Core 强制退出超过十秒。');
              });
            } else await runtime.close(mode);
          } else if (cleanRestart) {
            /** 启动期重启可能还没取得句柄，按当前数据根回收已登记的独立 Core。 */
            const { retireDetachedExecutionHost } = await import('./localServerRuntime.js');
            await retireDetachedExecutionHost(activeZeusDataLayout().root, zeusDataRootHostIdentity(activeDataRootIdentity()));
          }
          localServerRuntime = undefined;
          coreStopped = true;
        },
        mode === 'upgrade_shutdown' ? desktopExecutionHostCloseTimeoutMs + 11_000 : desktopExecutionHostCloseTimeoutMs,
      );
      /** Core 已退出后才停止专属 Codex，避免旧 Core 的自动重连重新拉起它。 */
      if (cleanRestart && coreStopped) {
        await attemptCleanup('Zeus 专属 Codex 守护进程', () => stopZeusCodexAppServer(activeZeusDataLayout().codexHome), codexRemoteControlBootstrapTimeoutMs);
      }
      await attemptCleanup('Main 网络代理连接', closeNetworkProxyRuntime);
      if (process.platform === 'darwin' && !readOnlyValidationDescriptor && (mode === 'final_quit' || mode === 'force_quit') && app.isPackaged) {
        await attemptCleanup('旧 App 备份', async () => {
          await cleanupStaleReleaseBackups(currentAppBundlePath());
        });
      }
      if (readOnlyValidationDescriptor && cleanupErrors.length === 0) {
        await attemptCleanup('只读验收副本销毁助手', () => scheduleReadOnlyValidationCleanup(readOnlyValidationDescriptor!));
      }
      /** 旧 Core 已确定退出后，辅助资源错误只留诊断，Main 仍须按安装协议退出。 */
      const upgradeCoreClosed = mode === 'upgrade_shutdown' && coreStopped;
      if (upgradeCoreClosed || cleanupErrors.length === 0) await attemptCleanup('独立故障监控', () => desktopFaultMonitor?.closeAndWait(), 30_000);
      if (keepUpdateProgress) await closeUpdateController();
      if (cleanupErrors.length > 0) {
        const error = new AggregateError(cleanupErrors, 'Zeus 退出时一个或多个资源未能完整关闭。');
        if (!upgradeCoreClosed) throw error;
        console.error('旧 Core 已退出，继续安装。其余退出清理错误：', error);
      }
      /** 等旧运行环境关闭，再启动 macOS 安装或重启助手。 */
      if (mode === 'upgrade_shutdown' && process.platform !== 'win32') {
        const handoff = pendingUpgradeHandoff;
        if (!handoff || handoff.cancellationRequested) throw new Error('本次升级交接已失效。');
        await handoff.activate();
      }
    },
    onCleanupError: async (error, quitMode): Promise<BeforeQuitCleanupFailureAction> => {
      if (quitMode === 'upgrade_shutdown' || (process.platform === 'win32' && pendingUpgradeHandoff)) {
        console.error('升级未能完成退出清理或启动安装接力；保留当前应用。', error);
        await cancelRequestedRestart();
        await showRestartCancelled(nativeText('请退出 Zeus，重新打开后再试。', 'Quit and reopen Zeus, then try again.'), nativeText('更新未完成', 'Update incomplete'));
        return 'keep_open';
      }
      // 正常 close 的等待超时后，强制关闭必须绕开原有 Promise，回收同一身份的 Core 进程树。
      try {
        if (localServerRuntime) {
          await withCloseTimeout(localServerRuntime.close('force_quit'), 10_000, 'Zeus Core 强制退出超过十秒。');
          localServerRuntime = undefined;
          /** 前一阶段未确认 Core 退出时，专属 Codex 的关闭留到这里补齐。 */
          if (fullRestartRequested && !readOnlyValidationDescriptor && !storageRecoveryRestart.isRequested()) {
            await withCloseTimeout(stopZeusCodexAppServer(activeZeusDataLayout().codexHome), codexRemoteControlBootstrapTimeoutMs, 'Zeus 专属 Codex 退出超时。');
          }
        }
      } catch (forceError) {
        console.error('Zeus 后台进程强制退出清理未完整完成。', forceError);
      }
      console.error('Zeus 退出清理未完整成功，将结束剩余主进程资源。', error);
      return 'force_quit';
    },
    exitApp: (code) => {
      if (pendingUpgradeHandoff) {
        // 安装器获得退出许可后仍须等待真实的 Main 进程退出。
        if (code !== 0 || pendingUpgradeHandoff.cancellationRequested) throw new Error('更新尚未确认退出或取消，保留当前进程。');
        pendingUpgradeHandoff.resolve(true);
        pendingUpgradeHandoff = null;
      }
      /** 正常退出与强制退出都完成已确认的重启接力，辅助进程等待旧 Main 退出再拉起。 */
      if (fullRestartRequested && !upgradeHandoffRequested && !readOnlyValidationDescriptor && !storageRecoveryRestart.isRequested()) {
        scheduleExactAppRelaunchAfterCurrentProcessExit();
      }
      try {
        desktopFaultMonitor?.close();
      } finally {
        app.exit(code);
      }
    },
  }),
);

app.on('window-all-closed', () => {
  // 测试身份关闭最后一个窗口即结束验收，避免不同 worktree 的测试包长期残留在 Dock 和后台进程中。
  const shouldQuit =
    isTestDistribution() ||
    shouldQuitWhenAllWindowsClosed({
      platform: process.platform,
      backgroundModeEnabled: appShellSettings.backgroundModeEnabled,
    });
  if (shouldQuit) app.quit();
});

app.on('activate', () => {
  void requestMainWindow();
});

/** Main 与浏览器使用 Core 的固定出口，代理规则只由 Core 实时维护。 */
async function initializeNetworkProxy(config: { baseUrl: string; apiToken: string }): Promise<void> {
  await applyDesktopNetworkProxy(await readNetworkProxyAddress(config), session.fromPartition(browserPartition));
}

/** 用当前运行配置读取经过认证和校验的 Core 代理地址。 */
async function readNetworkProxyAddress(config: { baseUrl: string; apiToken: string }): Promise<URL> {
  /** 本机设置读取有界等待，失败时不把手动代理误降级为直连。 */
  const response = await fetch(`${config.baseUrl}/api/settings/network-proxy/runtime`, { headers: { authorization: `Bearer ${config.apiToken}` }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error('无法读取当前网络运行地址。');
  const runtime: { url?: unknown } = await response.json();
  return parseDesktopNetworkProxyAddress(runtime.url);
}

/** 冷启动单次读取完整设置，避免 Main 与首个 Renderer 窗口重复查询；失败不缓存。 */
function loadStartupSettings(config: { baseUrl: string; apiToken: string }): Promise<StartupSettingsSnapshot | null> {
  const request = fetch(`${config.baseUrl}/api/settings/app-shell`, { headers: { authorization: `Bearer ${config.apiToken}` } })
    .then(async (response) => (response.ok ? ((await response.json()) as StartupSettingsSnapshot) : null))
    .catch(() => null)
    .then((result) => {
      if (!result && startupSettings === request) startupSettings = undefined;
      return result;
    });
  startupSettings = request;
  return request;
}

/** 原生菜单与主题只提取自己使用的设置。 */
async function loadMainAppShellSettings(config: { baseUrl: string; apiToken: string }): Promise<MainAppShellSettings> {
  try {
    const body = await loadStartupSettings(config);
    if (!body) return appShellSettings;
    // 设置就绪后同步原生主题，后续窗口的首屏 CSS 无需再等待页面设置请求。
    nativeTheme.themeSource = body.appearance === 'light' || body.appearance === 'dark' ? body.appearance : 'system';
    return {
      appLanguage: body.appLanguage === 'en-US' ? 'en-US' : 'zh-CN',
      webviewDebugEnabled: body.webviewDebugEnabled === true,
      multiWindowEnabled: typeof body.multiWindowEnabled === 'boolean' ? body.multiWindowEnabled : true,
      backgroundModeEnabled: typeof body.backgroundModeEnabled === 'boolean' ? body.backgroundModeEnabled : true,
      desktopNotificationsEnabled: typeof body.desktopNotificationsEnabled === 'boolean' ? body.desktopNotificationsEnabled : true,
      openAtLoginEnabled: typeof body.openAtLoginEnabled === 'boolean' ? body.openAtLoginEnabled : false,
    };
  } catch {
    return appShellSettings;
  }
}

/** 限制 Renderer 传入的 Runtime 日志源路径，避免借导出能力读取任意本机敏感文件。 */
function isRuntimeLogSourcePathAllowed(sourceFilePath: string): boolean {
  if (!localServerRuntime) return false;
  const sessionsRoot = activeZeusDataLayout().runtimeSessions;
  const resolvedSourcePath = resolve(sourceFilePath);
  return basename(resolvedSourcePath) === 'terminal.normalized.log' && resolvedSourcePath.startsWith(`${sessionsRoot}${sep}`);
}

/** 按当前本机设置重建系统通知订阅，确保关闭开关后不会继续弹出 native notification。 */
function applySystemNotificationBridge(): void {
  try {
    systemNotificationBridge?.close();
    systemNotificationBridge = undefined;
    if (!localServerRuntime) return;
    if (
      !shouldUseSystemNotifications({
        desktopNotificationsEnabled: appShellSettings.desktopNotificationsEnabled,
        notificationSupported: Notification.isSupported(),
      })
    )
      return;
    systemNotificationBridge = startSystemNotificationBridge(localServerRuntime.config);
  } catch (error) {
    systemNotificationBridge = undefined;
    console.warn('Zeus 系统通知初始化失败，继续运行。', error);
  }
}

/** 将本机开机启动偏好应用到 macOS 登录项；失败不影响 Zeus 主流程启动。 */
function applyLoginItemSettings(): void {
  try {
    app.setLoginItemSettings(
      buildLoginItemSettings({
        openAtLoginEnabled: appShellSettings.openAtLoginEnabled,
      }),
    );
  } catch (error) {
    // 系统拒绝登录项时保留用户偏好，当前进程继续运行。
    console.warn('Zeus 登录项设置失败，继续运行。', error);
  }
}

/** 建立系统通知连接；连接失败只停用通知，不影响会话。 */
function startSystemNotificationBridge(config: { baseUrl: string; apiToken: string }): SystemNotificationBridge | undefined {
  if (!Notification.isSupported()) return undefined;
  try {
    return createSystemNotificationBridge({
      language: () => appShellSettings.appLanguage,
      baseUrl: config.baseUrl,
      apiToken: config.apiToken,
      openWebSocket: (url, protocol) =>
        new (
          globalThis as unknown as {
            WebSocket: new (
              url: string,
              protocol?: string,
            ) => {
              addEventListener(type: 'message', listener: (event: { data: string }) => void): void;
              close(): void;
            };
          }
        ).WebSocket(url, protocol),
      /** 持久队列补读不受 WebSocket 连接时序影响。 */
      loadTaskReminders: async () => {
        /** 本地请求带上已有认证，超时后留到下次重试。 */
        const response = await fetch(`${config.baseUrl}/api/task-reminders/system-pending`, { headers: { authorization: `Bearer ${config.apiToken}` }, signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error(`读取任务提醒失败：${response.status}`);
        return response.json() as Promise<{ ids: string[]; first: import('@zeus/shared').TaskReminder | null }>;
      },
      /** 精确确认已处理的身份，应用内未读保持独立。 */
      acknowledgeTaskReminders: async (ids) => {
        /** 已确认身份可安全重试，不批量确认未来提醒。 */
        const response = await fetch(`${config.baseUrl}/api/task-reminders/acknowledge`, {
          method: 'POST',
          headers: { authorization: `Bearer ${config.apiToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ ids, system: true }),
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error(`确认系统提醒失败：${response.status}`);
      },
      showNotification: (payload) => {
        // 系统通知只展示真实事件摘要，不包含 token、证书、命令明文等敏感数据。
        const notification = new Notification({ title: payload.title, body: payload.body });
        if (payload.taskReminders) {
          notification.on('click', () => {
            void requestMainWindow().then(() => {
              if (!mainWindow || mainWindow.isDestroyed()) return;
              revealMainWindow(mainWindow);
              mainWindow.webContents.send('zeus:task-notification:open', { projectId: payload.projectId, taskId: payload.taskId, reminderId: payload.reminderId });
            });
          });
        } else if (payload.projectId && payload.conversationId) {
          /** 点击期间保持原系统通知的目标身份。 */
          const target = { projectId: payload.projectId, conversationId: payload.conversationId };
          notification.on('click', () => {
            void requestMainWindow().then(() => {
              if (!mainWindow || mainWindow.isDestroyed()) return;
              revealMainWindow(mainWindow);
              sendConversationNotification(mainWindow, target);
            });
          });
        }
        notification.show();
      },
      shouldNotify: () => !isZeusApplicationForeground(),
    });
  } catch (error) {
    console.warn('Zeus 系统通知连接失败，继续运行。', error);
    return undefined;
  }
}

import { execFile as execFileCallback } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants, createReadStream, existsSync, realpathSync } from 'node:fs';
import { access, chmod, lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { addAbortSignal, Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensurePrivatePathSync, publishFileSync } from '@zeus/storage/platform-security';
import { userFacingErrorCause } from '@zeus/shared';
import { createLegacyFlatZeusDataLayout, createZeusDataLayout } from '@zeus/local-server/zeus-data-layout';
import { isTrustedReleaseResponseUrl, readReleaseUpdateStatus, releaseArtifactDownloadUrls, type ReleaseUpdateStatus } from '@zeus/local-server/release-core';
import { installWindowsRelease, openWindowsRecoveryInstaller, readWindowsReleaseSignature, verifyWindowsReleaseSignature } from './windowsReleaseInstaller.js';
import { executionHostProtocolVersion } from './executionHostProtocol.js';
import { releaseInstallerProtocolVersion, releaseInstallerResultPath, writeReleaseInstallerBootstrap, type ReleaseInstallerAppSignature } from './releaseInstallerProtocol.js';

const execFile = promisify(execFileCallback);
const maximumUpdateBytes = 2 * 1024 * 1024 * 1024;
const installerReadyTimeoutMs = 10_000;
const installerPollIntervalMs = 100;

/** 更新会话独立于模型和浏览器代理，初始化失败时允许下一次检查重新建立。 */
let directUpdateSession: Promise<Electron.Session> | undefined;

/** 更新请求可注入原生请求实现，隔离验证无需修改全局网络。 */
type ReleaseNetworkRequest = (options: Electron.ClientRequestConstructorOptions) => Electron.ClientRequest | Promise<Electron.ClientRequest>;

/** 清单与安装包共用直连会话，不携带浏览器登录凭据或改变默认会话。 */
async function requestDirectUpdate(options: Electron.ClientRequestConstructorOptions): Promise<Electron.ClientRequest> {
  /** 安装辅助进程仅导入文件校验时不加载 Electron。 */
  const { net, session } = await import('electron');
  directUpdateSession ??= (async () => {
    /** 非持久会话不沿用浏览器缓存、登录状态或已有代理连接。 */
    const isolated = session.fromPartition('zeus-release-updates-direct', { cache: false });
    /** 会话初始化也有截止时间，原生设置异常不能让检查永久等待。 */
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        isolated.setProxy({ mode: 'direct' }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('更新直连通道初始化超时。')), 5_000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return isolated;
  })().catch((error: unknown) => {
    directUpdateSession = undefined;
    throw error;
  });
  return net.request({ ...options, session: await directUpdateSession, credentials: 'omit' });
}

/** 桌面在共享的发布状态上附带本机执行宿主状态。 */
export interface DesktopReleaseUpdateStatus extends ReleaseUpdateStatus {
  executionHost?: unknown;
}

export interface DesktopReleaseUpdateOperation {
  accepted: boolean;
  update: DesktopReleaseUpdateStatus;
  reason: string;
  /** 下载完成与用户同意退出是不同事实，取消重启后仍保留已准备的更新。 */
  restartAccepted?: boolean;
}

/** 直接更新只报告真实收到的字节；校验期间不伪造下载进度。 */
export interface ReleaseDownloadProgress {
  phase: 'downloading' | 'verifying';
  downloadedBytes?: number;
  totalBytes?: number;
}

/** 需要手动安装的明确条件，不将这些条件显示为下载失败。 */
export type ReleaseManualInstallReason = 'release' | 'protocol' | 'location' | 'signature';

export interface CreateReleaseUpdateServiceOptions {
  userDataPath: string;
  currentAppPath: string;
  currentExecutablePath: string;
  currentAppVersion: string;
  localServerConfig: () => { baseUrl: string; apiToken: string };
  isPackaged: boolean;
  testMode: boolean;
  allowUntrustedTestUpdate: boolean;
  /** 隔离验收的清单地址仍经过共享来源校验，正式应用使用官方地址。 */
  releaseUpdateManifestUrl?: string;
  /** macOS 打开已校验的 DMG；Windows 无法原位升级时定位安装包，退出后仍可从文件管理器启动。 */
  openDownloadedArtifact: (path: string) => Promise<void>;
  /** Windows 退出失败时必须等待 cancel 的持久撤销回执，再接受后续退出。 */
  onInstallReady: (activate: () => void | Promise<void>, cancel?: () => Promise<void>) => Promise<boolean>;
}

interface PreparedUpdate {
  update: DesktopReleaseUpdateStatus;
  artifactPath: string;
}

interface PreparedInstallerHandoff {
  updateVersion: string;
  artifactSha256: string;
  /** 清单改变安装信任方式时，重新准备未启动的安装交接。 */
  macInstallTrust: ReleaseUpdateStatus['macInstallTrust'];
  bootstrapPath: string;
  transactionId: string;
  activationStarted: boolean;
  /** 只清理由本服务创建且尚未启动安装器的暂存应用。 */
  stagedAppPath: string;
}

export interface ReleaseUpdateService {
  check(): Promise<DesktopReleaseUpdateStatus>;
  /** 查询当前应用与已验证清单是否允许原位升级。 */
  manualInstallReason(update: DesktopReleaseUpdateStatus): Promise<ReleaseManualInstallReason | null>;
  download(onProgress?: (progress: ReleaseDownloadProgress) => void): Promise<DesktopReleaseUpdateOperation>;
  /** 打开前复验当前发布清单和缓存，不执行应用替换或退出。 */
  openDownloaded(): Promise<DesktopReleaseUpdateOperation>;
  install(): Promise<DesktopReleaseUpdateOperation>;
  /** 打开已验证的上版 Windows 安装器供用户显式恢复。 */
  openRecoveryInstaller(): Promise<void>;
}

/**
 * 执行宿主可能仍从旧 App 备份运行；只有宿主完成最终关闭后，Main 才能清理这些受控备份。
 */
export async function cleanupStaleReleaseBackups(currentAppPath: string): Promise<string[]> {
  const appName = basename(currentAppPath, '.app');
  if (!appName || basename(currentAppPath) !== `${appName}.app`) throw new Error('Zeus App 路径无效，不能清理升级备份。');
  const parent = dirname(currentAppPath);
  const prefix = `.${appName}.backup-`;
  const suffix = '.app';
  const removed: string[] = [];
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !entry.name.startsWith(prefix) || !entry.name.endsWith(suffix)) continue;
    const transactionId = entry.name.slice(prefix.length, -suffix.length);
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(transactionId)) continue;
    const backupPath = join(parent, entry.name);
    const backupStat = await lstat(backupPath);
    if (!backupStat.isDirectory() || backupStat.isSymbolicLink()) continue;
    await rm(backupPath, { recursive: true, force: false });
    removed.push(backupPath);
  }
  return removed;
}

/** 清理过期的历史更新安装包目录，防止多次升级后持续占用数 GB 磁盘；Windows 保留当前运行版本供恢复校验。 */
async function pruneStaleUpdateDownloads(userDataPath: string, keepVersions: readonly (string | null | undefined)[]): Promise<void> {
  const dataLayout = existsSync(join(userDataPath, 'data')) ? createZeusDataLayout(userDataPath) : createLegacyFlatZeusDataLayout(userDataPath);
  const downloadsRoot = join(dataLayout.releaseUpdates, 'downloads');
  const retained = new Set(keepVersions.filter((version): version is string => Boolean(version && version.trim())));
  try {
    for (const entry of await readdir(downloadsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || retained.has(entry.name)) continue;
      await rm(join(downloadsRoot, entry.name), { recursive: true, force: true }).catch(() => undefined);
    }
  } catch {
    // 下载目录不存在或清理受阻时不影响正常更新检查与下载流程。
  }
}

/** Main 负责下载与安装准备；真正替换 App 的动作交给脱离界面生命周期的辅助进程。 */
export function createReleaseUpdateService(options: CreateReleaseUpdateServiceOptions): ReleaseUpdateService {
  let prepared: PreparedUpdate | null = null;
  let preparedInstallerHandoff: PreparedInstallerHandoff | null = null;
  let operationChain: Promise<DesktopReleaseUpdateOperation> | null = null;
  /** 恢复与下载、安装互斥，不能借用另一个操作的成功结果。 */
  let recoveryRunning = false;

  function exclusive(operation: () => Promise<DesktopReleaseUpdateOperation>): Promise<DesktopReleaseUpdateOperation> {
    if (recoveryRunning) return Promise.reject(new Error('恢复安装正在进行，请等待当前操作完成。'));
    if (operationChain) return operationChain;
    operationChain = operation().finally(() => {
      operationChain = null;
    });
    return operationChain;
  }

  return {
    check: async () => {
      const update = await readDesktopReleaseUpdateStatus(options);
      if (!operationChain && !recoveryRunning) {
        void pruneStaleUpdateDownloads(options.userDataPath, [
          process.platform === 'win32' ? options.currentAppVersion : null,
          prepared?.update.latestVersion,
          preparedInstallerHandoff?.updateVersion,
          update.status === 'available' ? update.latestVersion : null,
        ]);
      }
      return update;
    },
    openRecoveryInstaller: async () => {
      if (operationChain || recoveryRunning) throw new Error('下载或安装操作正在进行，不能同时开始恢复。');
      recoveryRunning = true;
      try {
        await openWindowsRecoveryInstaller(options);
      } finally {
        recoveryRunning = false;
      }
    },
    manualInstallReason: (update) => manualInstallReason(update, options),
    download: (onProgress) =>
      exclusive(async () => {
        const update = await readDesktopReleaseUpdateStatus(options);
        assertDownloadAllowed(update, options);
        await discardOutdatedHandoff(update);
        const artifact = update.artifact!;
        const dataLayout = existsSync(join(options.userDataPath, 'data')) ? createZeusDataLayout(options.userDataPath) : createLegacyFlatZeusDataLayout(options.userDataPath);
        const downloadDirectory = join(dataLayout.releaseUpdates, 'downloads', update.latestVersion);
        await mkdir(downloadDirectory, { recursive: true, mode: 0o700 });
        if (process.platform === 'win32') ensurePrivatePathSync(downloadDirectory, 'directory');
        else await chmod(downloadDirectory, 0o700);
        const artifactPath = join(downloadDirectory, artifact.fileName);
        await downloadVerifiedArtifact({
          version: update.latestVersion,
          fileName: artifact.fileName,
          url: artifact.downloadUrl,
          targetPath: artifactPath,
          expectedSha256: artifact.sha256,
          expectedSizeBytes: artifact.sizeBytes,
          testMode: options.testMode && options.allowUntrustedTestUpdate,
          onProgress,
        });
        // Windows 只有通过既有签名策略的包才能进入“等待重启”，未签名包仍要求明确交互安装。
        if (process.platform === 'win32' && !(options.testMode && options.allowUntrustedTestUpdate))
          await verifyWindowsReleaseSignature(artifactPath, options.currentExecutablePath, { allowUnsignedInstaller: !update.automaticInstallEnabled });
        prepared = { update, artifactPath };
        await pruneStaleUpdateDownloads(options.userDataPath, [process.platform === 'win32' ? options.currentAppVersion : null, update.latestVersion, preparedInstallerHandoff?.updateVersion]);
        return {
          accepted: true,
          update,
          reason: '更新包已下载并通过 SHA-256 校验，等待你选择安装操作。',
        };
      }),
    openDownloaded: () =>
      exclusive(async () => {
        /** 发布变化后只提示重新准备，不能打开之前下载的旧包。 */
        const update = await readDesktopReleaseUpdateStatus(options);
        assertDownloadAllowed(update, options);
        if (!prepared || prepared.update.latestVersion !== update.latestVersion || prepared.update.artifact?.sha256 !== update.artifact!.sha256) {
          return { accepted: false, update, reason: '已下载更新与当前发布清单不一致，请重新下载。' };
        }
        if (!(await verifyExistingArtifact(prepared.artifactPath, update.artifact!.sha256, update.artifact!.sizeBytes))) throw new Error('已预取的更新包已变化或不完整，请重新下载。');
        // 旧窗口或调用方仍可能发送“打开安装包”；支持原位升级时同样先接管安装再退出。
        if (process.platform === 'win32' && !(await manualInstallReason(update, options))) return requestWindowsInstall(update, prepared.artifactPath);
        // Windows 自动安装开关直接来自清单 signed；手动打开仍拒绝坏签名和签名信任降级。
        if (process.platform === 'win32' && !(options.testMode && options.allowUntrustedTestUpdate))
          await verifyWindowsReleaseSignature(prepared.artifactPath, options.currentExecutablePath, { allowUnsignedInstaller: !update.automaticInstallEnabled });
        await options.openDownloadedArtifact(prepared.artifactPath);
        return { accepted: true, update, reason: process.platform === 'win32' ? '已请求在文件管理器中显示安装包；退出 Zeus 后仍可运行安装器。' : '已请求系统打开安装包，请按提示完成手动安装。' };
      }),
    install: () =>
      exclusive(async () => {
        const update = await readDesktopReleaseUpdateStatus(options);
        assertInstallAllowed(update, options);
        /** 每次确认重启都重新核对当前安装条件，包括已经准备好的交接。 */
        const previousAppSignature = process.platform === 'win32' ? await windowsManualInstallReason(update, options) : await macInstallEligibility(update, options);
        if (typeof previousAppSignature === 'string') throw new Error('当前安装条件已变化，请重新检查更新并打开安装包手动安装。');
        await discardOutdatedHandoff(update);
        if (preparedInstallerHandoff) {
          if (preparedInstallerHandoff.updateVersion !== update.latestVersion || preparedInstallerHandoff.artifactSha256 !== update.artifact!.sha256) {
            throw new Error('已有另一版本的更新等待重启，请先重新启动 Zeus 再检查新版本。');
          }
          const accepted = await requestInstallerHandoff(preparedInstallerHandoff);
          return {
            accepted: true,
            restartAccepted: accepted,
            update,
            reason: accepted ? '安装辅助进程已就绪；Zeus 将完整关闭并在成功后自动重新打开。' : '更新已经准备完成，等待你确认停止活动工作并重启。',
          };
        }
        if (!prepared || prepared.update.latestVersion !== update.latestVersion || prepared.update.artifact?.sha256 !== update.artifact?.sha256) {
          return { accepted: false, update, reason: '已下载更新与当前发布清单不一致，请重新下载。' };
        }
        // 安装前重新核对缓存，避免下载后被替换的包进入挂载与复制流程。
        if (!(await verifyExistingArtifact(prepared.artifactPath, update.artifact!.sha256, update.artifact!.sizeBytes))) throw new Error('已预取的更新包已变化或不完整，请重新下载。');
        if (!previousAppSignature) return requestWindowsInstall(update, prepared.artifactPath);
        /** 仅隔离验收可以使用测试 App 身份。 */
        const testMode = options.testMode && options.allowUntrustedTestUpdate;
        const transactionId = randomUUID();
        const staged = await stageUpdateApp({
          dmgPath: prepared.artifactPath,
          transactionId,
          targetAppPath: options.currentAppPath,
          expectedVersion: update.latestVersion,
          previousAppSignature,
          macInstallTrust: update.macInstallTrust,
          testMode,
        });
        const executableRelativePath = relative(options.currentAppPath, options.currentExecutablePath);
        const backupAppPath = join(dirname(options.currentAppPath), `.${basename(options.currentAppPath, '.app')}.backup-${transactionId}.app`);
        const bootstrapPath = await writeReleaseInstallerBootstrap(options.userDataPath, {
          protocolVersion: releaseInstallerProtocolVersion,
          transactionId,
          mainPid: process.pid,
          targetAppPath: options.currentAppPath,
          stagedAppPath: staged.appPath,
          backupAppPath,
          executableRelativePath,
          userDataPath: options.userDataPath,
          previousAppVersion: options.currentAppVersion,
          expectedAppVersion: update.latestVersion,
          previousAppSignature,
          expectedAppSignature: staged.signature,
          testMode,
          createdAt: new Date().toISOString(),
        }).catch(async (error: unknown) => {
          await rm(staged.appPath, { recursive: true, force: true }).catch(() => undefined);
          throw error;
        });
        preparedInstallerHandoff = {
          updateVersion: update.latestVersion,
          artifactSha256: update.artifact!.sha256,
          macInstallTrust: update.macInstallTrust,
          bootstrapPath,
          transactionId,
          activationStarted: false,
          stagedAppPath: staged.appPath,
        };
        const accepted = await requestInstallerHandoff(preparedInstallerHandoff);
        return {
          accepted: true,
          restartAccepted: accepted,
          update,
          reason: accepted ? '安装辅助进程已就绪；Zeus 将完整关闭并在成功后自动重新打开。' : '更新已经准备完成，等待你确认停止活动工作并重启。',
        };
      }),
  };

  /** Windows 的安装与旧“打开安装包”入口共用就绪、取消和安全退出交接。 */
  async function requestWindowsInstall(update: DesktopReleaseUpdateStatus, artifactPath: string): Promise<DesktopReleaseUpdateOperation> {
    /** 只有安装器已持有旧进程句柄并确认就绪，Main 才能继续完整退出。 */
    const accepted = await installWindowsRelease(options, artifactPath, update);
    return { accepted: true, restartAccepted: accepted, update, reason: accepted ? '安装器已就绪，Zeus 将完整退出后安装更新。' : '更新已保留，等待确认重启。' };
  }

  /** 取消重启后可以选择更新的发布包，但已经启动的安装交接不能被替换。 */
  async function discardOutdatedHandoff(update: DesktopReleaseUpdateStatus): Promise<void> {
    if (
      !preparedInstallerHandoff ||
      (preparedInstallerHandoff.updateVersion === update.latestVersion && preparedInstallerHandoff.artifactSha256 === update.artifact?.sha256 && preparedInstallerHandoff.macInstallTrust === update.macInstallTrust)
    )
      return;
    if (preparedInstallerHandoff.activationStarted) throw new Error('安装交接已经开始，请等待完成后再检查更新。');
    await rm(preparedInstallerHandoff.stagedAppPath, { recursive: true, force: true });
    await rm(preparedInstallerHandoff.bootstrapPath, { force: true });
    preparedInstallerHandoff = null;
  }

  async function requestInstallerHandoff(handoff: PreparedInstallerHandoff): Promise<boolean> {
    if (handoff.activationStarted) throw new Error('安装辅助进程的结果尚未确认，不能重复启动安装。');
    const accepted = await options.onInstallReady(async () => {
      if (handoff.activationStarted) throw new Error('安装辅助进程已经启动，不能重复执行。');
      handoff.activationStarted = true;
      try {
        await launchInstallerAndWaitUntilReady(handoff.bootstrapPath, options.userDataPath, handoff.transactionId);
      } catch (error) {
        // 已撤销安装许可后，才能释放本次交接的暂存包。
        if (error instanceof Error && 'installerCancelled' in error && error.installerCancelled === true) {
          await rm(handoff.stagedAppPath, { recursive: true, force: true });
          preparedInstallerHandoff = null;
        }
        throw error;
      }
    });
    if (accepted) preparedInstallerHandoff = null;
    return accepted;
  }
}

/** 更新窗口与安装入口共用同一套原位升级条件。 */
async function manualInstallReason(update: DesktopReleaseUpdateStatus, options: CreateReleaseUpdateServiceOptions): Promise<ReleaseManualInstallReason | null> {
  if (process.platform === 'win32') return windowsManualInstallReason(update, options);
  /** 允许原位升级时，当前应用的签名会随安装交接传递给独立安装器。 */
  const eligibility = await macInstallEligibility(update, options);
  return typeof eligibility === 'string' ? eligibility : null;
}

/** 只有经过发布验签或具备同发行者验证条件的 Windows 更新才可从 Zeus 启动安装器。 */
async function windowsManualInstallReason(update: DesktopReleaseUpdateStatus, options: CreateReleaseUpdateServiceOptions): Promise<ReleaseManualInstallReason | null> {
  if (!(options.testMode && options.allowUntrustedTestUpdate) && !update.releaseSignatureVerified) {
    if (!update.automaticInstallEnabled || !(await readWindowsReleaseSignature(options.currentExecutablePath)).valid) return 'release';
  }
  try {
    await access(dirname(options.currentExecutablePath), fsConstants.W_OK);
  } catch (error) {
    if (isNodeError(error, 'EACCES') || isNodeError(error, 'EPERM') || isNodeError(error, 'EROFS')) return 'location';
    throw error;
  }
  return null;
}

/** 原位升级检查协议和目录，并确定当前应用可用于安装交接的签名身份。 */
async function macInstallEligibility(update: DesktopReleaseUpdateStatus, options: CreateReleaseUpdateServiceOptions): Promise<ReleaseManualInstallReason | ReleaseInstallerAppSignature> {
  if (update.executionHostProtocolVersion !== executionHostProtocolVersion) return 'protocol';
  /** 测试分发仅在显式允许隔离更新时使用测试签名策略。 */
  const testMode = options.testMode && options.allowUntrustedTestUpdate;
  if (!update.macInstallTrust && !testMode) return 'release';
  const appPath = resolve(options.currentAppPath);
  const appStat = await lstat(appPath);
  if (!options.isPackaged || !appStat.isDirectory() || appStat.isSymbolicLink() || appPath.startsWith('/Volumes/') || appPath.includes('/AppTranslocation/')) return 'location';
  try {
    await access(dirname(appPath), fsConstants.W_OK);
  } catch (error) {
    if (isNodeError(error, 'EACCES') || isNodeError(error, 'EPERM') || isNodeError(error, 'EROFS')) return 'location';
    throw error;
  }
  /** 缺少有效签名信息的现有 App 只能从安装包手动升级。 */
  const currentSignature = await readReleaseAppSignature(appPath).catch(() => null);
  if (!currentSignature) return 'signature';
  if (testMode) return currentSignature;
  if (update.macInstallTrust === 'release_signature') return currentSignature.teamId === null ? currentSignature : 'signature';
  return currentSignature.teamId || update.releaseSignatureVerified ? currentSignature : 'signature';
}

/** 清单与安装包共用专属直连网络，不依赖模型代理或包管理器同步。 */
export async function readDesktopReleaseUpdateStatus(
  options: Pick<CreateReleaseUpdateServiceOptions, 'currentAppVersion' | 'localServerConfig' | 'testMode' | 'allowUntrustedTestUpdate' | 'releaseUpdateManifestUrl'>,
): Promise<DesktopReleaseUpdateStatus> {
  /** 本机宿主状态沿用认证连接，不经过外部更新服务。 */
  const config = options.localServerConfig();
  /** 保留实际宿主协议与工作状态，不能用当前 Main 版本推断旧宿主身份。 */
  const response = await fetch(`${config.baseUrl}/api/execution-host/status`, {
    headers: { authorization: `Bearer ${config.apiToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Zeus execution host status failed with HTTP ${response.status}.`);
  /** 来自本机 API 的状态仍需检查协议字段。 */
  const executionHost: unknown = await response.json();
  if (!isRecord(executionHost) || typeof executionHost.protocolVersion !== 'number' || !Number.isInteger(executionHost.protocolVersion)) throw new Error('Zeus execution host status response is invalid.');
  /** 共享解析器继续验证官方来源、平台、摘要及安装门禁。 */
  const update = await readReleaseUpdateStatus({
    currentVersion: options.currentAppVersion,
    manifestUrl: options.releaseUpdateManifestUrl,
    platformArch: process.arch === 'x64' ? 'x64' : 'arm64',
    platform: process.platform === 'win32' ? 'win32' : 'darwin',
    executionHostProtocolVersion: executionHost.protocolVersion,
    allowUntrustedTest: options.testMode && options.allowUntrustedTestUpdate,
    request: fetchDesktopReleaseManifest,
  });
  return { ...update, executionHost };
}

/** Electron net.fetch 会取消 manual 跳转；将原生跳转事件显式返回给共享清单校验器。 */
export async function fetchDesktopReleaseManifest(url: string, init: RequestInit, request: ReleaseNetworkRequest = requestDirectUpdate): Promise<Response> {
  init.signal?.throwIfAborted();
  /** 请求创建后仍由下面的取消检查拦截已过期操作，不发送请求正文。 */
  const pending = await request({ url, redirect: 'manual' });
  return new Promise((resolveResponse, rejectResponse) => {
    /** 每次仅读取一个地址；共享规则决定是否允许下一跳。 */
    const abort = () => {
      rejectResponse(init.signal?.reason);
      pending.abort();
    };
    for (const [name, value] of new Headers(init.headers)) pending.setHeader(name, value);
    init.signal?.addEventListener('abort', abort, { once: true });
    pending.once('close', () => init.signal?.removeEventListener('abort', abort));
    pending.once('error', rejectResponse);
    pending.on('redirect', (status, _method, target) => {
      resolveResponse(new Response(null, { status, headers: { location: target } }));
      pending.abort();
    });
    pending.once('response', (response) => {
      try {
        /** 迟到的响应沿用超时处理，避免给正文流绑定已取消的信号。 */
        init.signal?.throwIfAborted();
        /** 保留真实 HTTP 状态及正文，网络错误、HTTP 错误和无效 JSON 由共享规则区分。 */
        const body = response as unknown as Readable;
        body.once('close', () => pending.abort());
        if (init.signal) addAbortSignal(init.signal, body);
        const noBody = [204, 205, 304].includes(response.statusCode);
        resolveResponse(new Response(noBody ? null : (Readable.toWeb(body) as ReadableStream), { status: response.statusCode }));
        if (noBody) pending.abort();
      } catch (error) {
        rejectResponse(error);
        pending.abort();
      }
    });
    if (init.signal?.aborted) abort();
    else pending.end();
  });
}

/** 下载只要求可信产物和匹配架构，签名、公证及协议约束留在自动安装入口。 */
function assertDownloadAllowed(update: DesktopReleaseUpdateStatus, options: CreateReleaseUpdateServiceOptions): void {
  if (!options.isPackaged) throw new Error('Zeus 只允许打包应用下载更新。');
  if (update.currentVersion !== options.currentAppVersion) throw new Error('更新状态中的当前版本与正在运行的 App 不一致。');
  if (update.status !== 'available' || !update.artifact) throw new Error('当前没有可安装的更新。');
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u.test(update.latestVersion) || update.latestVersion.length > 128) throw new Error('更新版本号无效。');
  if (update.artifact.arch !== process.arch) throw new Error('更新安装包与当前应用架构不一致。');
  if ((update.artifact.platform ?? 'darwin') !== process.platform || update.artifact.kind !== (process.platform === 'win32' ? 'exe' : 'dmg')) throw new Error('更新安装包平台与当前应用不一致。');
  if (basename(update.artifact.fileName) !== update.artifact.fileName || !update.artifact.fileName.endsWith(process.platform === 'win32' ? '.exe' : '.dmg')) throw new Error('更新包文件名必须是无目录且匹配平台的安装包文件名。');
  trustedReleaseDownloadUrl(update.artifact.downloadUrl, options.testMode && options.allowUntrustedTestUpdate, update.latestVersion, update.artifact.fileName);
}

/** 自动替换必须使用本机匹配的更新，macOS 还需要兼容的宿主协议和可信发布身份。 */
function assertInstallAllowed(update: DesktopReleaseUpdateStatus, options: CreateReleaseUpdateServiceOptions): void {
  assertDownloadAllowed(update, options);
  if (process.platform !== 'win32' && update.executionHostProtocolVersion !== executionHostProtocolVersion) throw new Error('更新包与当前执行宿主协议不兼容，必须等待任务排空后手动升级。');
  if (process.platform !== 'win32' && !update.automaticInstallEnabled && !(options.testMode && options.allowUntrustedTestUpdate)) {
    throw new Error('更新包当前不满足自动安装条件。');
  }
}

/** Chromium 的重定向事件提供真实地址，避免依赖 net.fetch 不可靠的 Response.url。 */
async function openReleaseDownload(source: URL, testMode: boolean, externalSignal?: AbortSignal): Promise<Readable> {
  externalSignal?.throwIfAborted();
  /** 下载与清单必须使用同一条直连通道，模型代理失效不能阻止取得更新。 */
  const request = await requestDirectUpdate({ url: source.href, redirect: 'manual' });
  return new Promise((resolve, reject) => {
    /** 请求和响应正文共用十分钟下载期限。 */
    const signal = AbortSignal.any([AbortSignal.timeout(10 * 60_000), ...(externalSignal ? [externalSignal] : [])]);
    /** 首次连接不能消耗完整下载期限；十五秒无响应即可尝试备用源。 */
    const connectionTimeout = setTimeout(() => {
      reject(new Error('更新下载连接超时。', { cause: { code: 'ZEUS_UPDATE_DOWNLOAD_INTERRUPTED' } }));
      request.abort();
    }, 15_000);
    /** 每个请求最多跟随五次官方重定向。 */
    let redirects = 0;
    /** 尚未收到响应时，超时必须同时结束等待和网络请求。 */
    const abortRequest = () => {
      reject(signal.reason);
      request.abort();
    };
    signal.addEventListener('abort', abortRequest, { once: true });
    if (signal.aborted) abortRequest();
    request.once('close', () => {
      clearTimeout(connectionTimeout);
      signal.removeEventListener('abort', abortRequest);
    });
    request.on('error', (cause) => reject(new Error('更新下载连接中断。', { cause: { code: 'ZEUS_UPDATE_DOWNLOAD_INTERRUPTED', cause } })));
    request.on('redirect', (_status, _method, target) => {
      try {
        /** 仅显式隔离模式允许跳转到本机 HTTP 服务。 */
        const url = new URL(target);
        const loopbackTestResponse = testMode && url.protocol === 'http:' && url.hostname === '127.0.0.1' && Boolean(url.port) && !url.username && !url.password;
        if (++redirects > 5 || (!loopbackTestResponse && !isTrustedReleaseResponseUrl(url))) throw new Error('更新下载重定向离开了官方来源或超过允许次数。');
        request.followRedirect();
      } catch (error) {
        reject(error);
        request.abort();
      }
    });
    request.once('response', (response) => {
      clearTimeout(connectionTimeout);
      if (response.statusCode < 200 || response.statusCode >= 300 || response.statusCode === 204 || response.statusCode === 205) {
        reject(new Error(`更新下载失败：HTTP ${response.statusCode}`, { cause: { code: 'ZEUS_UPDATE_DOWNLOAD_INTERRUPTED' } }));
        request.abort();
        return;
      }
      signal.removeEventListener('abort', abortRequest);
      /** Electron 正文是 Node Readable，使用标准流处理背压、超时和提前终止。 */
      const body = response as unknown as Readable;
      body.once('error', reject);
      body.once('close', () => request.abort());
      resolve(addAbortSignal(signal, body));
    });
    request.end();
  });
}

/** 同一次下载的两个来源使用同一版本、目标路径和完整性要求。 */
interface ReleaseArtifactDownloadInput {
  version: string;
  /** 发布清单中的文件名用于校验下载地址。 */
  fileName: string;
  url: string;
  targetPath: string;
  expectedSha256: string;
  expectedSizeBytes: number | null;
  testMode: boolean;
  /** 外部取消信号可中止正在读取的下载。 */
  signal?: AbortSignal;
  onProgress?: (progress: ReleaseDownloadProgress) => void;
}

/** 只在网络不可用时切换到同版本 GitHub 制品，摘要和大小错误始终拒绝。 */
export async function downloadVerifiedArtifact(input: ReleaseArtifactDownloadInput, openDownload = openReleaseDownload): Promise<void> {
  /** 即使命中缓存，也必须先确认本次发布的下载来源可信。 */
  const source = trustedReleaseDownloadUrl(input.url, input.testMode, input.version, input.fileName);
  input.onProgress?.({ phase: 'verifying' });
  if (await verifyExistingArtifact(input.targetPath, input.expectedSha256, input.expectedSizeBytes)) return;
  /** 隔离文件和回环服务不访问公网备用源。 */
  const sources = source.protocol === 'https:' ? releaseArtifactDownloadUrls(input.version, input.fileName) : [source.href];
  for (let index = 0; index < sources.length; index += 1) {
    try {
      await downloadArtifactFromSource({ ...input, url: sources[index]! }, openDownload);
      return;
    } catch (error) {
      if (index + 1 === sources.length || userFacingErrorCause(error).cause?.code !== 'ZEUS_UPDATE_DOWNLOAD_INTERRUPTED') throw error;
    }
  }
}

/** 单个来源的未完成文件不会成为缓存，切换来源前先关闭并删除暂存文件。 */
export async function downloadArtifactFromSource(input: ReleaseArtifactDownloadInput, openDownload = openReleaseDownload): Promise<void> {
  /** 两个来源都经过相同的身份校验，备用源不能绕过正式边界。 */
  const source = trustedReleaseDownloadUrl(input.url, input.testMode, input.version, input.fileName);
  const temporaryPath = `${input.targetPath}.${randomUUID()}.partial`;
  const output = await open(temporaryPath, 'wx', 0o600);
  const hash = createHash('sha256');
  let receivedBytes = 0;
  /** 限制界面更新频率，下载仍按每个数据块完整写入。 */
  let lastProgressAt = 0;
  /** 未写完的暂存文件在关闭句柄后删除，避免 Windows 拒绝删除打开中的文件。 */
  let downloadComplete = false;
  try {
    if (source.protocol === 'file:') {
      const bytes = await readFile(fileURLToPath(source));
      receivedBytes = bytes.length;
      hash.update(bytes);
      await output.writeFile(bytes);
    } else {
      input.onProgress?.({ phase: 'downloading', ...(input.expectedSizeBytes === null ? {} : { totalBytes: input.expectedSizeBytes }) });
      /** 两个平台共用受信任的重定向和下载流。 */
      const response = await openDownload(source, input.testMode, input.signal);
      for await (const chunk of response) {
        const bytes = Buffer.from(chunk);
        receivedBytes += bytes.length;
        if (receivedBytes > maximumUpdateBytes || (input.expectedSizeBytes !== null && receivedBytes > input.expectedSizeBytes)) throw new Error('更新包超过允许大小。');
        hash.update(bytes);
        await output.writeFile(bytes);
        if (Date.now() - lastProgressAt >= 500) {
          lastProgressAt = Date.now();
          input.onProgress?.({ phase: 'downloading', downloadedBytes: receivedBytes, ...(input.expectedSizeBytes === null ? {} : { totalBytes: input.expectedSizeBytes }) });
        }
      }
    }
    await output.sync();
    downloadComplete = true;
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof Error &&
        (['TimeoutError', 'AbortError'].includes(error.name) || error.message.startsWith('net::ERR_') || ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ERR_STREAM_PREMATURE_CLOSE'].includes(String((error as NodeJS.ErrnoException).code ?? ''))))
    ) {
      throw new Error('更新下载中断，请重试。', { cause: { code: 'ZEUS_UPDATE_DOWNLOAD_INTERRUPTED', cause: error } });
    }
    throw error;
  } finally {
    await output.close();
    if (!downloadComplete) await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
  const actualSha256 = hash.digest('hex');
  input.onProgress?.({ phase: 'verifying' });
  if (actualSha256 !== input.expectedSha256 || (input.expectedSizeBytes !== null && receivedBytes !== input.expectedSizeBytes)) {
    await rm(temporaryPath, { force: true });
    throw new Error('更新包摘要或大小与发布清单不一致。');
  }
  if (process.platform === 'win32') {
    ensurePrivatePathSync(temporaryPath, 'file');
    publishFileSync(temporaryPath, input.targetPath, { replace: true });
  } else {
    await rm(input.targetPath, { force: true }).catch(() => undefined);
    await rename(temporaryPath, input.targetPath);
    await chmod(input.targetPath, 0o600);
  }
}

/** 逐块验证缓存，避免整个安装包常驻内存。 */
async function verifyExistingArtifact(path: string, expectedSha256: string, expectedSizeBytes: number | null): Promise<boolean> {
  try {
    const artifactStat = await lstat(path);
    if (!artifactStat.isFile() || artifactStat.isSymbolicLink() || artifactStat.size > maximumUpdateBytes || (expectedSizeBytes !== null && artifactStat.size !== expectedSizeBytes)) return false;
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(path)) hash.update(bytes);
    return hash.digest('hex') === expectedSha256;
  } catch {
    return false;
  }
}

/** 从只读 DMG 取得代码目录哈希，核对复制后的 App 仍是同一份产物。 */
async function stageUpdateApp(input: {
  dmgPath: string;
  transactionId: string;
  targetAppPath: string;
  expectedVersion: string;
  previousAppSignature: ReleaseInstallerAppSignature;
  macInstallTrust: ReleaseUpdateStatus['macInstallTrust'];
  testMode: boolean;
}): Promise<{ appPath: string; signature: ReleaseInstallerAppSignature }> {
  const targetStat = await lstat(input.targetAppPath);
  if (!targetStat.isDirectory() || targetStat.isSymbolicLink()) throw new Error('当前 Zeus App 不是可安全替换的普通目录。');
  const targetParent = dirname(input.targetAppPath);
  await access(targetParent, fsConstants.W_OK);
  const stagedAppPath = join(targetParent, `.${basename(input.targetAppPath, '.app')}.update-${input.transactionId}.app`);
  const mount = await mountDmg(input.dmgPath);
  try {
    const appName = input.testMode ? basename(input.targetAppPath) : 'Zeus.app';
    const sourceAppPath = join(mount, appName);
    const sourceStat = await lstat(sourceAppPath);
    if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) throw new Error(`更新 DMG 缺少 ${appName}。`);
    /** 摘要取自已核对 SHA-256 的 DMG，避免把暂存目录中的任意 App 当作可信来源。 */
    const signature = await readReleaseAppSignature(sourceAppPath);
    if (!input.testMode) {
      /** 已有 Apple 团队 ID 时必须匹配，无团队 ID 的升级由发布签名确认身份。 */
      const currentTeam = input.previousAppSignature.teamId;
      const trusted =
        input.macInstallTrust === 'apple' ? signature.teamId !== null && (currentTeam === null || signature.teamId === currentTeam) : input.macInstallTrust === 'release_signature' && currentTeam === null && signature.teamId === null;
      if (!trusted) throw new Error('更新 App 的签名类型或签发团队与升级条件不一致。');
    }
    await execFile('/usr/bin/ditto', [sourceAppPath, stagedAppPath], { maxBuffer: 8 * 1024 * 1024 });
    await verifyReleaseApp(stagedAppPath, input.expectedVersion, input.testMode, signature);
    return { appPath: stagedAppPath, signature };
  } catch (error) {
    await rm(stagedAppPath, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally {
    await execFile('/usr/bin/hdiutil', ['detach', mount, '-force'], { maxBuffer: 8 * 1024 * 1024 }).catch(() => undefined);
  }
}

async function mountDmg(dmgPath: string): Promise<string> {
  const { stdout } = await execFile('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', dmgPath], { maxBuffer: 8 * 1024 * 1024 });
  let mount: string | undefined;
  for (const line of stdout.split(/\r?\n/u)) {
    const candidate = line.split('\t').at(-1)?.trim() ?? '';
    if (candidate.startsWith('/Volumes/')) mount = candidate;
  }
  if (!mount) throw new Error('无法从更新 DMG 识别挂载点。');
  return mount;
}

/** 复验应用签名、身份、版本和代码目录哈希。带 Apple 团队 ID 的生产包还需通过公证和系统评估。 */
export async function verifyReleaseApp(appPath: string, expectedVersion: string, testMode: boolean, expectedSignature: ReleaseInstallerAppSignature): Promise<void> {
  /** 应用本体不能是可被重定向的符号链接。 */
  const appStat = await lstat(appPath);
  if (!appStat.isDirectory() || appStat.isSymbolicLink()) throw new Error('更新 App 必须是普通目录。');
  await execFile('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
  const expectedBundleId = testMode ? 'dev.hypha.zeus.test' : 'dev.hypha.zeus';
  const fields = await Promise.all(
    ['CFBundleIdentifier', 'CFBundleShortVersionString', 'CFBundleVersion'].map(async (key) => {
      const { stdout } = await execFile('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(appPath, 'Contents', 'Info.plist')], { timeout: 10_000, maxBuffer: 1024 * 1024 });
      return stdout.trim();
    }),
  );
  if (fields[0] !== expectedBundleId || fields[1] !== expectedVersion || fields[2] !== expectedVersion) throw new Error('更新 App 的身份或版本与发布信息不一致。');
  /** 安装前后须和准备更新时记录的代码目录一致。 */
  const { teamId, cdHash } = await readReleaseAppSignature(appPath);
  if (teamId !== expectedSignature.teamId || cdHash !== expectedSignature.cdHash) throw new Error('更新 App 的签发团队或 CDHash 已变化。');
  if (testMode || !teamId) return;
  await execFile('/usr/bin/codesign', ['--verify', '--strict', '-R', `=anchor apple generic and notarized and identifier "${expectedBundleId}" and certificate leaf[subject.OU] = "${teamId}"`, appPath], {
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  await execFile('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', appPath], { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
}

/** 从 codesign 输出读取代码目录哈希，只有明确的临时签名可缺省团队 ID。 */
async function readReleaseAppSignature(appPath: string): Promise<ReleaseInstallerAppSignature> {
  const { stderr } = await execFile('/usr/bin/codesign', ['-dv', '--verbose=4', appPath], { timeout: 10_000, maxBuffer: 1024 * 1024 });
  const teamId = /^TeamIdentifier=([A-Z0-9]{10})$/mu.exec(stderr)?.[1] ?? null;
  const cdHash = /^CDHash=([a-f0-9]{40})$/mu.exec(stderr)?.[1];
  if (!cdHash || (!teamId && !/^Signature=adhoc$/mu.test(stderr))) throw new Error('无法识别 Zeus App 的代码签名。');
  return { cdHash, teamId };
}

/** 安装助手由当前图形会话的 launchd 托管，旧 Zeus 退出时不会连同助手一起清理。 */
async function launchInstallerAndWaitUntilReady(bootstrapPath: string, userDataPath: string, transactionId: string): Promise<void> {
  const entryPath = join(dirname(fileURLToPath(import.meta.url)), 'releaseInstaller.js');
  const domain = `gui/${userInfo().uid}`;
  const label = `dev.hypha.zeus.install.${transactionId}`;
  const target = `${domain}/${label}`;
  // 原启动环境可能包含凭据，只通过用户私有目录中的套接字交接。
  const environmentServer = createServer((socket) => {
    socket.on('error', () => socket.destroy());
    socket.end(JSON.stringify(process.env));
  });
  let jobDirectory: string | undefined;
  let registrationAttempted = false;
  try {
    // Unix 套接字路径长度有限，应用和用户数据目录均可能位于深层路径。
    jobDirectory = await mkdtemp('/tmp/zeus-install-');
    const socketPath = join(jobDirectory, 'env.sock');
    await new Promise<void>((resolveListen, rejectListen) => {
      environmentServer.once('error', rejectListen);
      environmentServer.listen(socketPath, resolveListen);
    });
    const plistPath = join(jobDirectory, 'installer.plist');
    const job = {
      Label: label,
      RunAtLoad: true,
      LaunchOnlyOnce: true,
      WorkingDirectory: process.cwd(),
      // 助手结束后注销本次任务，所有动态路径均作为独立参数传入。
      ProgramArguments: ['/bin/sh', '-c', '"$@"; exec /bin/launchctl bootout "$0"', target, process.execPath, entryPath, socketPath],
      EnvironmentVariables: { TMPDIR: tmpdir(), ELECTRON_RUN_AS_NODE: '1', ZEUS_RELEASE_INSTALLER_BOOTSTRAP_PATH: bootstrapPath },
    };
    await writeFile(plistPath, JSON.stringify(job), { mode: 0o600, flag: 'wx' });
    await execFile('/usr/bin/plutil', ['-convert', 'binary1', plistPath], { timeout: installerReadyTimeoutMs });
    registrationAttempted = true;
    await execFile('/bin/launchctl', ['bootstrap', domain, plistPath], { timeout: installerReadyTimeoutMs });
    const resultPath = releaseInstallerResultPath(userDataPath, transactionId);
    const deadline = Date.now() + installerReadyTimeoutMs;
    while (Date.now() < deadline) {
      try {
        const value = JSON.parse(await readFile(resultPath, 'utf8')) as unknown;
        if (isRecord(value) && value.transactionId === transactionId && value.status === 'ready') return;
        if (isRecord(value) && (value.status === 'failed' || value.status === 'rolled_back')) {
          throw new Error(typeof value.message === 'string' ? value.message : '安装辅助进程启动失败。');
        }
      } catch (error) {
        if (!isNodeError(error, 'ENOENT')) throw error;
      }
      await wait(installerPollIntervalMs);
    }
    throw new Error('安装辅助进程未在允许时间内就绪。');
  } catch (error) {
    // Main 仍在运行。先撤销交接文件，即使注销未完成，助手也无法在之后替换应用。
    await rm(bootstrapPath, { force: true });
    if (registrationAttempted) await execFile('/bin/launchctl', ['bootout', target], { timeout: installerReadyTimeoutMs }).catch(() => undefined);
    throw Object.assign(new Error(error instanceof Error ? error.message : String(error), { cause: error }), { installerCancelled: true });
  } finally {
    environmentServer.close();
    if (jobDirectory) await rm(jobDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

function wait(delayMs: number): Promise<void> {
  return new Promise((resolveWait) => {
    const timer = setTimeout(resolveWait, delayMs);
    timer.unref();
  });
}

function currentTemporaryRoot(): string {
  try {
    return realpathSync(resolve(process.env.TMPDIR?.trim() || '/tmp'));
  } catch {
    return resolve(process.env.TMPDIR?.trim() || '/tmp');
  }
}

function isUnderTemporaryDirectory(path: string): boolean {
  const normalized = resolve(path);
  return [currentTemporaryRoot(), resolve('/tmp')].some((root) => {
    const pathRelative = relative(root, normalized);
    return Boolean(pathRelative) && !pathRelative.startsWith('..') && !pathRelative.includes('/../');
  });
}

/** 下载与打开缓存共用来源校验，回环和本地文件仅供明确启用的隔离验证。 */
function trustedReleaseDownloadUrl(value: string, testMode: boolean, version: string, fileName: string): URL {
  /** 保留解析后的来源供实际下载使用。 */
  const source = new URL(value);
  /** 测试源不得带账号信息，也不能指向临时目录以外的文件。 */
  const isolatedTestSource =
    testMode && !source.username && !source.password && ((source.protocol === 'file:' && isUnderTemporaryDirectory(fileURLToPath(source))) || (source.protocol === 'http:' && source.hostname === '127.0.0.1' && Boolean(source.port)));
  if (!isolatedTestSource && !releaseArtifactDownloadUrls(version, fileName).includes(source.href)) throw new Error('更新下载地址不是当前版本的官方安装包。');
  return source;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNodeError(value: unknown, code: string): value is NodeJS.ErrnoException {
  return value instanceof Error && (value as NodeJS.ErrnoException).code === code;
}

import { formatZeusDateTime, describeUserFacingError, redactUserFacingErrorDetails } from '@zeus/shared';
import type { DesktopReleaseUpdateStatus, ReleaseUpdateService } from './releaseUpdateService.js';
import { type HomebrewInstalledUpdate, type HomebrewPreparedUpdate, type HomebrewUpdateProgress, type HomebrewUpdateService } from './homebrewUpdateService.js';
import { createNativeUpdateProgressHost, type NativeUpdateProgressHost, type NativeUpdateProgressState } from './nativeUpdateProgress.js';

/** 已校验等待安装与已确认需要手动安装是两个不同状态。 */
export type HomebrewUpdateIndicatorPhase = 'idle' | 'available' | 'manual' | 'downloaded' | 'preparing' | 'retrying' | 'ready' | 'failed';

export interface HomebrewUpdateIndicatorState {
  phase: HomebrewUpdateIndicatorPhase;
  currentVersion: string;
  latestVersion: string | null;
  detail: string;
  updatedAt: string;
  progress?: number;
  retryAt?: string;
  /** 保存可读原因和失败阶段，重新打开应用后仍能解释和安全重试。 */
  failure?: { step: UpdateFailureStep; title: string; technicalDetail?: string; canRetry: boolean };
}

export interface HomebrewUpdateController {
  /** 提前启动隐藏的原生窗口，不检查版本，也不改变当前可见性。 */
  warmup(): Promise<void>;
  /** 只显示当前状态；首次打开先显示正在检查，不触发网络或安装操作。 */
  show(): Promise<void>;
  /** 只有主动检查才刷新已就绪的更新，已提前显示时保留用户的关闭选择。 */
  showOrCheck(input?: { present?: boolean; checkWhenReady?: boolean }): Promise<void>;
  /** 检查开始前的记录失败结束等待状态，不覆盖已运行的下载或安装。 */
  reportOpenFailure(error: unknown): Promise<void>;
  checkAutomatically(input?: { blockedPrepareVersion?: string | null }): Promise<boolean>;
  getIndicatorState(): HomebrewUpdateIndicatorState;
  restoreIndicatorState(state: HomebrewUpdateIndicatorState): void;
  onIndicatorState(listener: (state: HomebrewUpdateIndicatorState) => void): () => void;
  onCheckCompleted(listener: (checkedAt: string) => void): () => void;
  close(): void;
  /** Windows 安装需确认原生窗口进程已退出，才能替换其可执行文件。 */
  closeAndWait(): Promise<void>;
}

interface CreateHomebrewUpdateControllerOptions {
  helperPath: string;
  language: () => 'zh-CN' | 'en-US';
  loadUpdateStatus: () => Promise<DesktopReleaseUpdateStatus>;
  /** Windows 不提供 Homebrew，直接使用同一状态机的安装包路径。 */
  homebrew?: HomebrewUpdateService;
  /** 平台安装包复用已有直接更新与安装交接。 */
  direct: ReleaseUpdateService;
  /** 仅在用户点击后打开经过 Main 校验的官方发布页。 */
  openDownloadPage: (url: string) => Promise<void>;
  currentVersion: string;
  canInstall: () => void;
  /** Homebrew 准备仍可借用旧网络出口，只有 activate 会安排重启。 */
  onInstallReady: (targetExecutionHostProtocolVersion: number, activate: () => void | Promise<void>, prepare: () => Promise<void>) => Promise<boolean>;
  retryDelaysMs?: readonly number[];
}

/** 窗口状态区分已校验的安装包、已确认的手动安装和正在安装。 */
type ControllerPhase = 'idle' | 'checking' | 'available' | 'manual' | 'downloaded' | 'preparing' | 'ready' | 'installing' | 'failed' | 'upToDate';

/** 失败阶段决定提示与可执行动作，不从失败状态推断下载故障。 */
type UpdateFailureStep = 'check' | 'prepare' | 'download' | 'install';

/** 两种更新方式共享窗口、状态与调度，安装仍由各自服务完成。 */
type PreparedUpdate = (HomebrewPreparedUpdate & { method: 'homebrew' }) | { method: 'direct'; update: DesktopReleaseUpdateStatus };

const defaultRetryDelaysMs = [60_000, 5 * 60_000] as const;

/** 原生窗口可以隐藏或重启，但唯一后台更新任务不因窗口生命周期重复执行。 */
export function createHomebrewUpdateController(options: CreateHomebrewUpdateControllerOptions): HomebrewUpdateController {
  let host: NativeUpdateProgressHost | null = null;
  /** 并发进度回调共用一次启动，退出也必须等待正在创建的窗口。 */
  let hostCreation: Promise<NativeUpdateProgressHost> | null = null;
  let phase: ControllerPhase = 'idle';
  /** 预热和恢复状态都保持隐藏，只有用户主动打开才显示。 */
  let hidden = true;
  let closed = false;
  let currentUpdate: DesktopReleaseUpdateStatus | null = null;
  let prepared: PreparedUpdate | null = null;
  let installed: HomebrewInstalledUpdate | null = null;
  let lastState: NativeUpdateProgressState | null = null;
  let lastFailureStep: UpdateFailureStep = 'check';
  let operation: Promise<void> | null = null;
  let indicatorState = idleIndicator(options.currentVersion);
  const indicatorListeners = new Set<(state: HomebrewUpdateIndicatorState) => void>();
  const checkCompletedListeners = new Set<(checkedAt: string) => void>();
  const retryDelaysMs = options.retryDelaysMs ?? defaultRetryDelaysMs;

  async function ensureHost(): Promise<NativeUpdateProgressHost> {
    if (closed) throw new Error('更新控制器已关闭。');
    if (host) return host;
    const created = await (hostCreation ??= createNativeUpdateProgressHost({
      executablePath: options.helperPath,
      language: options.language,
    }).catch((error) => {
      hostCreation = null;
      throw error;
    }));
    if (closed) {
      await created.closeAndWait();
      throw new Error('更新控制器已关闭。');
    }
    if (host) return host;
    host = created;
    created.onAction((action) => {
      if (action === 'closed' || action === 'later' || action === 'close') {
        hidden = true;
        return;
      }
      hidden = false;
      if (action === 'download') void runExclusive(() => prepareUpdate(false));
      else if (action === 'check') void runExclusive(() => checkAndPrepareUpdate(true));
      else if (action === 'open_download_page') void runExclusive(openDownloadPage);
      else if (action === 'open_installer') void runExclusive(openDownloadedUpdate);
      else if (action === 'restart') void runExclusive(installPreparedUpdate);
      else if (action === 'retry') {
        if (lastFailureStep === 'install' && prepared) void runExclusive(installPreparedUpdate);
        else if (lastFailureStep === 'prepare' || lastFailureStep === 'download') void runExclusive(() => prepareUpdate(false));
        else void runExclusive(() => checkAndPrepareUpdate(true));
      }
    });
    created.onExit(() => {
      if (host === created) {
        host = null;
        hostCreation = null;
      }
      hidden = true;
    });
    if (lastState) created.update({ ...lastState, present: !hidden });
    return created;
  }

  function runExclusive(task: () => Promise<void>): Promise<void> {
    if (closed) return Promise.resolve();
    if (operation) return operation;
    const running = task().finally(() => {
      if (operation === running) operation = null;
    });
    operation = running;
    return running;
  }

  function setIndicator(next: Omit<HomebrewUpdateIndicatorState, 'updatedAt'> & { updatedAt?: string }): void {
    indicatorState = {
      ...next,
      updatedAt: next.updatedAt ?? new Date().toISOString(),
    };
    for (const listener of indicatorListeners) listener({ ...indicatorState });
  }

  async function publish(state: NativeUpdateProgressState): Promise<void> {
    if (closed) return;
    lastState = { ...state, present: !hidden };
    if (hidden && !host) return;
    const currentHost = await ensureHost();
    currentHost.update(lastState);
  }

  /** 后台检查也保存当前窗口状态，用户中途打开时立即显示真实检查进度。 */
  async function checkForUpdate(present: boolean, updateIndicator: boolean): Promise<DesktopReleaseUpdateStatus | null> {
    /** 已确认要手动安装时，同一版本复用该决定，无需再次查询安装条件。 */
    const manualVersion = phase === 'downloaded' ? indicatorState.latestVersion : null;
    phase = 'checking';
    lastFailureStep = 'check';
    await publish(copyFor(options.language(), 'checking', options.currentVersion));
    if (present) (await ensureHost()).show();
    try {
      const update = await retryOperation(options.loadUpdateStatus, 2);
      currentUpdate = update;
      const checkedAt = validIsoDate(update.checkedAt) ?? new Date().toISOString();
      for (const listener of checkCompletedListeners) listener(checkedAt);
      if (update.status === 'up_to_date') {
        prepared = null;
        installed = null;
        phase = 'upToDate';
        if (updateIndicator) setIndicator(idleIndicator(options.currentVersion));
        if (!hidden) await publish(copyFor(options.language(), 'upToDate', options.currentVersion, update));
        return update;
      }
      if (update.status !== 'available' || !update.artifact) {
        if (!update.latestVersion || update.latestVersion === update.currentVersion) throw new Error(update.reason || '暂时无法取得可用更新。', { cause: update.error });
        await publishManualUpdate(update);
        return update;
      }
      if (prepared && samePreparedUpdate(prepared, update)) {
        // Windows 仍复查安装目录是否可写，目录权限可能在两次检查之间恢复。
        if (prepared.method === 'direct' && (process.platform === 'win32' ? await options.direct.manualInstallReason(update) : update.latestVersion === manualVersion)) {
          await publishManualUpdate(update);
          return update;
        }
        phase = 'ready';
        if (updateIndicator) setIndicator(indicatorForReady(options.language(), update));
        // 后台检查完成后也保存就绪状态，供下次打开窗口直接显示。
        await publish(copyFor(options.language(), 'ready', options.currentVersion, update));
        return update;
      }
      prepared = null;
      installed = null;
      phase = 'available';
      if (updateIndicator) setIndicator(indicatorForAvailable(options.language(), update));
      if (!hidden) await publish(copyFor(options.language(), 'available', options.currentVersion, update));
      return update;
    } catch (error) {
      await publishFailure(error, 'check');
      return null;
    }
  }

  /** 用户检查到匹配的新版本后直接下载，避免本次检查将后台预取推迟到下个周期。 */
  async function checkAndPrepareUpdate(present: boolean): Promise<void> {
    const update = await checkForUpdate(present, true);
    if (update?.status === 'available' && update.artifact && !prepared) await prepareUpdate(false);
  }

  /** 匹配的安装包可独立下载；下载完成后再决定自动安装或交给用户手动安装。 */
  async function prepareUpdate(automatic: boolean): Promise<void> {
    if (!currentUpdate || phase === 'failed' || currentUpdate.status !== 'available' || !currentUpdate.artifact) {
      const loaded = await checkForUpdate(!automatic, true);
      if (!loaded || loaded.status !== 'available' || !loaded.artifact) return;
    }
    phase = 'preparing';
    lastFailureStep = 'prepare';
    const update = currentUpdate!;
    setIndicator(indicatorForPreparing(options.language(), update));
    for (let attempt = 0; ; attempt += 1) {
      try {
        /** 两个平台共用直接下载，包管理器不可用不能阻断下载。 */
        const onProgress = (progress: HomebrewUpdateProgress): void => {
          lastFailureStep = progress.phase === 'downloading' || progress.phase === 'reconnecting' ? 'download' : 'prepare';
          setIndicator(indicatorFromProgress(options.language(), progress, update));
          void publish(progressCopy(options.language(), progress, update, true));
        };
        /** 下载结果与安装方式解耦，下载阶段不启动 Homebrew 或 Git。 */
        const result = await options.direct.download(onProgress);
        if (!result.accepted) throw new Error(result.reason);
        prepared = { method: 'direct', update: result.update };
        currentUpdate = result.update;
        // macOS 的安装管理方式只在用户发起安装后确认，已校验的下载可独立就绪。
        if (process.platform === 'win32' && (await options.direct.manualInstallReason(result.update))) {
          await publishManualUpdate(result.update);
          return;
        }
        phase = 'ready';
        setIndicator(indicatorForReady(options.language(), prepared.update));
        await publish(copyFor(options.language(), 'ready', options.currentVersion, prepared.update));
        return;
      } catch (error) {
        const retryDelayMs = retryDelaysMs[attempt];
        if (automatic && retryDelayMs !== undefined && isTransientUpdateDownloadError(error)) {
          const retryAt = new Date(Date.now() + retryDelayMs).toISOString();
          setIndicator(indicatorForRetry(options.language(), update, retryAt));
          await publish(retryCopy(options.language(), retryAt));
          await wait(retryDelayMs);
          if (closed) return;
          phase = 'preparing';
          setIndicator(indicatorForPreparing(options.language(), update));
          continue;
        }
        prepared = null;
        await publishFailure(error, lastFailureStep);
        return;
      }
    }
  }

  async function installPreparedUpdate(): Promise<void> {
    if (!prepared) {
      /** 从上次运行恢复时，用户选择的是窗口已显示的版本。 */
      const selectedVersion = indicatorState.latestVersion;
      await prepareUpdate(false);
      if (!prepared || indicatorState.phase !== 'ready' || indicatorState.latestVersion !== selectedVersion) return;
    }
    lastFailureStep = 'install';
    try {
      /** 用户明确发起安装后才读取管理记录；查询失败不能静默接管应用。 */
      const homebrew = (await options.homebrew?.isManaged()) ? options.homebrew : undefined;
      if (!homebrew && prepared.method === 'homebrew') throw new Error('Zeus 的安装管理方式已变化，请重新检查更新。');
      if (homebrew && prepared.method === 'direct') {
        options.canInstall();
        phase = 'installing';
        await publish(copyFor(options.language(), 'installing', options.currentVersion, prepared.update));
        /** 已下载文件再次复验后交给 Homebrew，安装时不重复下载。 */
        const artifactPath = await options.direct.downloadedArtifactPath(prepared.update);
        prepared = { ...(await homebrew.prepare(prepared.update, artifactPath, (progress) => void publish(progressCopy(options.language(), progress, prepared!.update)))), method: 'homebrew' };
      }
      if (prepared.method === 'direct' && (await options.direct.manualInstallReason(prepared.update))) {
        await publishManualUpdate(prepared.update);
        return;
      }
      options.canInstall();
      phase = 'installing';
      await publish(copyFor(options.language(), 'installing', options.currentVersion, prepared.update));
      /** 用户取消退出时保留下载结果；直接安装由原安装器完成退出后的替换。 */
      let accepted: boolean;
      if (prepared.method === 'direct') {
        const result = await options.direct.install();
        if (!result.accepted) {
          prepared = null;
          await checkForUpdate(true, true);
          return;
        }
        accepted = result.restartAccepted === true;
      } else {
        /** 保留本次下载结果，只有用户确认退出后才允许替换正在运行的应用。 */
        const preparedHomebrew = prepared;
        /** 安装管理方式已经核验；缺少服务不能退回另一种安装行为。 */
        const homebrew = options.homebrew;
        if (!homebrew) throw new Error('当前平台没有 Homebrew 更新服务。');
        /** 安装使用已校验的制品；Core 退出前完成 Homebrew 自己的检查与命令。 */
        const prepareInstall = async () => {
          await ensureHost();
          installed ??= await homebrew.install(preparedHomebrew, (progress) => {
            void publish(progressCopy(options.language(), progress, preparedHomebrew.update));
          });
        };
        accepted = await options.onInstallReady(
          prepared.update.executionHostProtocolVersion,
          async () => {
            await prepareInstall();
            const currentHost = await ensureHost();
            currentHost.relaunchAfterProcessExit({ pid: process.pid, ...installed! });
          },
          prepareInstall,
        );
      }
      if (!accepted) {
        phase = 'ready';
        setIndicator(indicatorForReady(options.language(), prepared.update));
        await publish(copyFor(options.language(), 'ready', options.currentVersion, prepared.update));
      }
    } catch (error) {
      await publishFailure(error, 'install');
    }
  }

  /** 手动安装仍可在窗口下载；同一版本已下载时保留打开安装包入口。 */
  async function publishManualUpdate(update: DesktopReleaseUpdateStatus): Promise<void> {
    /** 只复用本次进程中已经完成校验的直接下载。 */
    const downloaded = update.status === 'available' && prepared?.method === 'direct' && samePreparedUpdate(prepared, update);
    if (!downloaded) prepared = null;
    installed = null;
    phase = downloaded ? 'downloaded' : 'manual';
    const state = manualCopy(options.language(), update, downloaded);
    setIndicator({ phase, currentVersion: options.currentVersion, latestVersion: update.latestVersion, detail: state.detail });
    await publish(state);
  }

  /** 用户打开安装包前恢复并复验磁盘缓存，重启后不依赖已丢失的内存下载记录。 */
  async function openDownloadedUpdate(): Promise<void> {
    /** 刷新同一版本后仍执行用户选中的手动安装动作，新版本需要重新选择。 */
    const manualVersion = phase === 'downloaded' ? indicatorState.latestVersion : null;
    await checkAndPrepareUpdate(false);
    try {
      // 安装条件已恢复时，旧窗口的“打开安装包”动作也进入同一次安全重启安装。
      if (process.platform === 'win32' && phase === 'ready' && prepared?.method === 'direct') {
        await installPreparedUpdate();
        return;
      }
      if (process.platform === 'darwin' && phase === 'ready' && prepared?.method === 'direct' && prepared.update.latestVersion === manualVersion) {
        await publishManualUpdate(prepared.update);
      }
      if (phase !== 'downloaded' || prepared?.method !== 'direct') {
        await showCurrent();
        return;
      }
      /** macOS 打开 DMG；Windows 无法原位升级时定位文件，避免退出后丢失安装入口。 */
      const result = await options.direct.openDownloaded();
      if (!result.accepted) {
        prepared = null;
        await checkForUpdate(true, true);
      }
    } catch (error) {
      prepared = null;
      await publishFailure(error, 'prepare');
    }
  }

  /** 保存脱敏后的真实原因，恢复窗口时不用通用错误覆盖它。 */
  async function publishFailure(error: unknown, step: UpdateFailureStep): Promise<void> {
    phase = 'failed';
    lastFailureStep = step;
    const state = failedCopy(options.language(), error, step);
    setIndicator({
      phase: 'failed',
      currentVersion: options.currentVersion,
      latestVersion: currentUpdate?.latestVersion ?? null,
      detail: state.detail,
      failure: { step, title: state.title, technicalDetail: state.technicalDetail, canRetry: state.canRetry === true },
    });
    await publish(state);
  }

  /** 点击下载页面前重新读取发布信息，持久化状态不能直接决定外部地址。 */
  async function openDownloadPage(): Promise<void> {
    const update = await checkForUpdate(false, true);
    if (!update) return;
    try {
      if (phase === 'manual' && !update.artifact) await options.openDownloadPage(update.releasePageUrl);
      else await showCurrent();
    } catch (error) {
      await publishFailure(error, 'check');
    }
  }

  /** 先显示已有进度；首次点击使用检查状态，不等待操作记录或版本请求。 */
  async function showCurrent(): Promise<void> {
    hidden = false;
    lastState ??= copyFor(options.language(), 'checking', options.currentVersion);
    const currentHost = await ensureHost();
    if (lastState) currentHost.update({ ...lastState, present: true });
    currentHost.show();
  }

  /** 自动调度不改变正在执行的手动操作或窗口可见性。 */
  async function checkAutomatically(input?: { blockedPrepareVersion?: string | null }): Promise<boolean> {
    if (operation) return false;
    hidden = true;
    let loaded = false;
    await runExclusive(async () => {
      const previousIndicator = indicatorState;
      const update = await checkForUpdate(false, false);
      if (!update) return;
      loaded = true;
      if (update.status === 'up_to_date') {
        setIndicator(idleIndicator(options.currentVersion));
        return;
      }
      // 手动安装不阻止后台下载；无匹配安装包或本次已下载完成时不重复准备。
      if (phase === 'downloaded' || update.status !== 'available' || !update.artifact) return;
      if (input?.blockedPrepareVersion === update.latestVersion && previousIndicator.failure?.step !== 'check' && previousIndicator.phase === 'failed' && previousIndicator.latestVersion === update.latestVersion) {
        phase = 'failed';
        setIndicator({ ...previousIndicator, updatedAt: new Date().toISOString() });
        lastFailureStep = previousIndicator.failure?.step ?? 'check';
        lastState = nativeStateFromIndicator(options.language(), previousIndicator);
        return;
      }
      if (phase === 'ready' && prepared) {
        setIndicator(indicatorForReady(options.language(), update));
        return;
      }
      setIndicator(indicatorForAvailable(options.language(), update));
      await prepareUpdate(true);
    });
    return loaded;
  }

  return {
    warmup: async () => {
      await ensureHost();
    },
    show: showCurrent,
    showOrCheck: (input) => {
      /** 提前显示后仅推进检查，不能重新弹出用户刚关闭的窗口。 */
      const present = input?.present !== false;
      // 打开窗口时复用正在执行的任务和已就绪的下载结果。
      if (
        operation ||
        phase === 'preparing' ||
        phase === 'installing' ||
        (phase === 'available' && currentUpdate) ||
        (phase === 'ready' && !input?.checkWhenReady) ||
        (phase === 'failed' && lastState?.state === 'failed')
      ) {
        return present ? showCurrent() : Promise.resolve();
      }
      if (present) hidden = false;
      return runExclusive(() => checkAndPrepareUpdate(present));
    },
    reportOpenFailure: async (error) => {
      // 显示助手未就绪时沿用系统错误框，不自动重启；已有任务保留真实进度。
      if (closed || !host || operation || lastState?.state !== 'checking') return;
      await publishFailure(error, 'check');
    },
    checkAutomatically,
    getIndicatorState: () => ({ ...indicatorState }),
    restoreIndicatorState: (state) => {
      if (!isIndicatorState(state) || state.currentVersion !== options.currentVersion || state.phase === 'idle') return;
      indicatorState = { ...state };
      phase = state.phase === 'ready' ? 'ready' : state.phase === 'failed' ? 'failed' : state.phase === 'manual' || state.phase === 'downloaded' ? state.phase : 'available';
      lastFailureStep = state.failure?.step ?? 'check';
      lastState = nativeStateFromIndicator(options.language(), state);
    },
    onIndicatorState: (listener) => {
      indicatorListeners.add(listener);
      return () => indicatorListeners.delete(listener);
    },
    onCheckCompleted: (listener) => {
      checkCompletedListeners.add(listener);
      return () => checkCompletedListeners.delete(listener);
    },
    close: () => {
      closed = true;
      host?.close();
      void hostCreation?.then((created) => created.close()).catch(() => undefined);
      host = null;
      indicatorListeners.clear();
      checkCompletedListeners.clear();
    },
    closeAndWait: async () => {
      closed = true;
      await (host ?? (await hostCreation))?.closeAndWait();
      host = null;
      hostCreation = null;
      indicatorListeners.clear();
      checkCompletedListeners.clear();
    },
  };
}

/** 只有安装方式、版本与摘要一致的准备结果才可继续复用。 */
function samePreparedUpdate(prepared: PreparedUpdate, update: DesktopReleaseUpdateStatus): boolean {
  return prepared.update.latestVersion === update.latestVersion && prepared.update.artifact?.sha256 === update.artifact?.sha256;
}

function idleIndicator(currentVersion: string): HomebrewUpdateIndicatorState {
  return {
    phase: 'idle',
    currentVersion,
    latestVersion: null,
    detail: '',
    updatedAt: new Date().toISOString(),
  };
}

function indicatorForAvailable(language: 'zh-CN' | 'en-US', update: DesktopReleaseUpdateStatus): Omit<HomebrewUpdateIndicatorState, 'updatedAt'> {
  return {
    phase: 'available',
    currentVersion: update.currentVersion,
    latestVersion: update.latestVersion,
    detail: language === 'zh-CN' ? `Zeus ${update.latestVersion} 可用，正在准备后台下载。` : `Zeus ${update.latestVersion} is available and will be downloaded in the background.`,
  };
}

function indicatorForPreparing(language: 'zh-CN' | 'en-US', update: DesktopReleaseUpdateStatus): Omit<HomebrewUpdateIndicatorState, 'updatedAt'> {
  return {
    phase: 'preparing',
    currentVersion: update.currentVersion,
    latestVersion: update.latestVersion,
    detail: language === 'zh-CN' ? `正在下载并校验 Zeus ${update.latestVersion}。` : `Downloading and verifying Zeus ${update.latestVersion}.`,
  };
}

function indicatorFromProgress(language: 'zh-CN' | 'en-US', progress: HomebrewUpdateProgress, update: DesktopReleaseUpdateStatus): Omit<HomebrewUpdateIndicatorState, 'updatedAt'> {
  const ratio = progress.downloadedBytes !== undefined && progress.totalBytes !== undefined && progress.totalBytes > 0 ? Math.min(1, progress.downloadedBytes / progress.totalBytes) : undefined;
  return {
    ...indicatorForPreparing(language, update),
    ...(ratio === undefined ? {} : { progress: ratio }),
  };
}

function indicatorForRetry(language: 'zh-CN' | 'en-US', update: DesktopReleaseUpdateStatus, retryAt: string): Omit<HomebrewUpdateIndicatorState, 'updatedAt'> {
  return {
    phase: 'retrying',
    currentVersion: update.currentVersion,
    latestVersion: update.latestVersion,
    detail: language === 'zh-CN' ? `下载暂时中断，将自动重试 Zeus ${update.latestVersion}。` : `The download was interrupted and Zeus ${update.latestVersion} will be retried automatically.`,
    retryAt,
  };
}

/** 已验证安装包可供安装，具体安装方式由用户操作触发。 */
function indicatorForReady(language: 'zh-CN' | 'en-US', update: DesktopReleaseUpdateStatus): Omit<HomebrewUpdateIndicatorState, 'updatedAt'> {
  return {
    phase: 'ready',
    currentVersion: update.currentVersion,
    latestVersion: update.latestVersion,
    detail: language === 'zh-CN' ? `Zeus ${update.latestVersion} 已下载并通过校验。` : `Zeus ${update.latestVersion} is downloaded and verified.`,
    progress: 1,
  };
}

/** 外部手动安装保留平台操作差异，不能把无法原位升级的位置标成可重启安装。 */
function manualCopy(language: 'zh-CN' | 'en-US', update: DesktopReleaseUpdateStatus, downloaded: boolean): NativeUpdateProgressState {
  const zh = language === 'zh-CN';
  /** Windows 使用安装器，不显示 macOS 的拖拽替换提示。 */
  const windows = process.platform === 'win32';
  if (downloaded) {
    return {
      state: 'downloaded',
      title: zh ? '安装包已下载' : 'Installer Downloaded',
      detail: windows
        ? zh
          ? `Zeus ${update.latestVersion} 已下载并通过校验。当前安装目录不可写，请点击“定位安装包”，再退出 Zeus，从文件管理器运行安装器。`
          : `Zeus ${update.latestVersion} is downloaded and verified. The current install directory is not writable. Choose Show Installer in Folder, quit Zeus, then run the installer from File Explorer.`
        : zh
          ? `Zeus ${update.latestVersion} 已下载并通过校验。打开安装包后，请结束工作并退出 Zeus，将新版拖入“应用程序”完成替换。`
          : `Zeus ${update.latestVersion} is downloaded and verified. Open the installer, finish your work and quit Zeus, then drag the new app into Applications.`,
    };
  }
  return {
    state: update.artifact ? 'available' : 'manual',
    title: zh ? '发现新版本' : 'A New Version Is Available',
    detail: update.artifact
      ? zh
        ? `Zeus ${update.latestVersion} 可用。可在此下载并校验安装包，下载后需手动安装。`
        : `Zeus ${update.latestVersion} is available. Download and verify it here, then install it manually.`
      : zh
        ? `Zeus ${update.latestVersion} 可用，但暂无匹配当前设备的安装包。请前往下载页面查看。`
        : `Zeus ${update.latestVersion} is available, but no installer matches this device. Visit the download page for details.`,
  };
}

function copyFor(language: 'zh-CN' | 'en-US', state: 'checking' | 'available' | 'upToDate' | 'ready' | 'installing', currentVersion: string, update?: DesktopReleaseUpdateStatus): NativeUpdateProgressState {
  const zh = language === 'zh-CN';
  const latestVersion = update?.latestVersion ?? currentVersion;
  if (state === 'checking') {
    return {
      state,
      title: zh ? '正在检查更新' : 'Checking for Updates',
      detail: zh ? '正在检查是否有可安装的新版本。' : 'Checking whether a new version is available to install.',
      progressCaption: zh ? '正在检查最新版本' : 'Checking the latest version',
    };
  }
  if (state === 'available') {
    return {
      state,
      title: zh ? '发现新版本' : 'A New Version Is Available',
      detail: zh ? `当前版本 ${currentVersion}，最新版本 ${latestVersion}。Zeus 可以在后台下载并校验更新。` : `Current version ${currentVersion}; latest version ${latestVersion}. Zeus can download and verify the update in the background.`,
    };
  }
  if (state === 'upToDate') {
    return {
      state,
      title: zh ? 'Zeus 已是最新版本' : 'Zeus Is Up to Date',
      detail: zh ? `当前版本 ${currentVersion}。` : `Current version ${currentVersion}.`,
    };
  }
  if (state === 'ready') {
    return {
      state,
      title: zh ? '更新已下载' : 'Update Downloaded',
      detail: zh ? `Zeus ${latestVersion} 已下载并通过校验。` : `Zeus ${latestVersion} is downloaded and verified.`,
    };
  }
  // Windows 安装器在旧进程退出以后才会替换文件。
  if (process.platform === 'win32') {
    return {
      state,
      title: zh ? '正在准备安装' : 'Preparing to Install',
      detail: zh ? 'Zeus 退出后会自动安装，完成后会重新打开。' : 'The update will install after Zeus closes. Zeus will reopen when installation is complete.',
    };
  }
  return {
    state,
    title: zh ? '正在安装更新' : 'Installing Update',
    detail: zh ? `正在使用已缓存的 Zeus ${latestVersion} 安装包。安装成功后 Zeus 会重新打开。` : `Installing the cached Zeus ${latestVersion} update. Zeus will reopen after installation succeeds.`,
    progressCaption: zh ? `正在安装 Zeus ${latestVersion}` : `Installing Zeus ${latestVersion}`,
  };
}

function progressCopy(language: 'zh-CN' | 'en-US', progress: HomebrewUpdateProgress, update: DesktopReleaseUpdateStatus, direct = false): NativeUpdateProgressState {
  const zh = language === 'zh-CN';
  if (progress.phase === 'updating') {
    return {
      state: 'updating',
      title: zh ? '正在更新 Homebrew 信息' : 'Updating Homebrew Information',
      detail: zh ? '正在更新安装信息，你可以继续使用 Zeus。' : 'Updating installation information. You can keep using Zeus.',
      progressCaption: zh ? '正在更新 Homebrew 信息' : 'Updating Homebrew information',
    };
  }
  if (progress.phase === 'verifying') {
    return {
      state: 'verifying',
      title: zh ? '正在校验更新' : 'Verifying Update',
      detail: zh ? `正在检查 Zeus ${update.latestVersion} 更新包是否完整。` : `Checking that the Zeus ${update.latestVersion} update package is complete.`,
      progressCaption: zh ? '正在校验下载内容' : 'Verifying downloaded update',
    };
  }
  if (progress.phase === 'reconnecting') {
    return {
      state: 'downloading',
      title: zh ? '正在重新连接' : 'Reconnecting Download',
      detail: zh
        ? `Zeus 正在为 ${update.artifact?.fileName ?? update.latestVersion} 建立新的下载连接，并保留已下载内容。`
        : `Zeus is opening a new download connection for ${update.artifact?.fileName ?? update.latestVersion} while keeping downloaded data.`,
      progressCaption: zh ? `第 ${progress.reconnectCount ?? 1} 次重新连接` : `Reconnect ${progress.reconnectCount ?? 1}`,
    };
  }
  if (progress.phase === 'installing') return copyFor(language, 'installing', update.currentVersion, update);
  const totalBytes = progress.totalBytes;
  const downloadedBytes = progress.downloadedBytes;
  const ratio = downloadedBytes !== undefined && totalBytes !== undefined && totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : undefined;
  const reconnectCount = progress.reconnectCount ?? 0;
  const speedText = progress.bytesPerSecond === undefined ? null : formatByteRate(progress.bytesPerSecond);
  const percentText = ratio === undefined ? null : formatPercent(ratio);
  return {
    state: 'downloading',
    title: zh ? '正在下载 Zeus 更新' : 'Downloading Zeus Update',
    detail: zh
      ? `正在下载 Zeus ${update.latestVersion}${reconnectCount > 0 ? `；已重新连接 ${reconnectCount} 次` : ''}。你可以继续使用 Zeus。`
      : `Downloading Zeus ${update.latestVersion}${reconnectCount > 0 ? `; reconnected ${reconnectCount} time${reconnectCount === 1 ? '' : 's'}` : ''}. You can keep using Zeus.`,
    progressCaption: zh ? `正在下载 Zeus ${update.latestVersion}` : `Downloading Zeus ${update.latestVersion}`,
    canReconnect: !direct,
    ...(ratio === undefined ? {} : { progress: ratio }),
    ...(percentText === null ? {} : { progressText: speedText === null ? percentText : `${percentText} · ${speedText}` }),
  };
}

function retryCopy(language: 'zh-CN' | 'en-US', retryAt: string): NativeUpdateProgressState {
  const zh = language === 'zh-CN';
  return {
    state: 'downloading',
    title: zh ? '下载暂时中断' : 'Download Interrupted',
    detail: zh ? `Zeus 将在 ${formatLocalTime(retryAt, language)} 自动重试。` : `Zeus will retry automatically at ${formatLocalTime(retryAt, language)}.`,
    progressCaption: zh ? '等待自动重试' : 'Waiting to retry',
  };
}

function failedCopy(language: 'zh-CN' | 'en-US', error: unknown, step: UpdateFailureStep): NativeUpdateProgressState {
  const zh = language === 'zh-CN';
  const explanation = describeUserFacingError(error, language);
  const technicalDetail = redactUserFacingErrorDetails(explanation.details);
  // 下载失败只有已识别的短暂中断可以直接重试；安装失败先处理具体原因。
  const canRetry = step !== 'install' && (explanation.action === 'retry' || isTransientUpdateDownloadError(error));
  const copy = {
    check: {
      title: zh ? '无法检查更新' : 'Could Not Check for Updates',
    },
    prepare: {
      title: zh ? '无法准备更新' : 'Could Not Prepare Update',
    },
    download: {
      title: zh ? '更新下载失败' : 'Update Download Failed',
    },
    install: {
      title: zh ? '更新安装失败' : 'Update Installation Failed',
    },
  }[step];
  return {
    state: 'failed',
    title: copy.title,
    detail: explanation.message,
    canRetry,
    ...(technicalDetail.trim() ? { technicalDetail: technicalDetail.trim() } : {}),
  };
}

function nativeStateFromIndicator(language: 'zh-CN' | 'en-US', state: HomebrewUpdateIndicatorState): NativeUpdateProgressState {
  const zh = language === 'zh-CN';
  if (state.phase === 'downloaded') return { state: 'downloaded', title: zh ? '安装包已下载' : 'Installer Downloaded', detail: state.detail, present: false };
  if (state.phase === 'ready') {
    return {
      state: 'ready',
      title: zh ? '更新已下载' : 'Update Downloaded',
      detail: state.detail,
      present: false,
    };
  }
  if (state.phase === 'failed')
    return {
      state: 'failed',
      title: state.failure?.title ?? (zh ? '更新未完成' : 'Update Incomplete'),
      detail: state.detail,
      technicalDetail: state.failure?.technicalDetail,
      canRetry: state.failure?.canRetry === true && state.failure.step !== 'install',
      present: false,
    };
  if (state.phase === 'manual') return { state: 'manual', title: zh ? '发现新版本' : 'A New Version Is Available', detail: state.detail, present: false };
  return {
    state: 'available',
    title: zh ? '发现新版本' : 'A New Version Is Available',
    detail: state.detail,
    present: false,
  };
}

function isIndicatorState(value: HomebrewUpdateIndicatorState): boolean {
  return (
    Boolean(value) &&
    ['idle', 'available', 'manual', 'downloaded', 'preparing', 'retrying', 'ready', 'failed'].includes(value.phase) &&
    typeof value.currentVersion === 'string' &&
    (value.latestVersion === null || typeof value.latestVersion === 'string') &&
    typeof value.detail === 'string' &&
    validIsoDate(value.updatedAt) !== null
  );
}

function validIsoDate(value: string): string | null {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function wait(delayMs: number): Promise<void> {
  return new Promise((resolveWait) => {
    const timer = setTimeout(resolveWait, delayMs);
    timer.unref();
  });
}

function formatPercent(ratio: number): string {
  return `${Math.min(100, Math.floor(Math.max(0, ratio) * 100))}%`;
}

function formatByteRate(bytesPerSecond: number): string {
  const normalized = Math.max(0, bytesPerSecond);
  if (normalized >= 1024 ** 2) return `${formatRateNumber(normalized / 1024 ** 2)} MiB/s`;
  if (normalized >= 1024) return `${formatRateNumber(normalized / 1024)} KiB/s`;
  return `${Math.round(normalized)} B/s`;
}

function formatRateNumber(value: number): string {
  return value >= 10 ? String(Math.round(value)) : value.toFixed(1);
}

function formatLocalTime(value: string, language: 'zh-CN' | 'en-US'): string {
  return formatZeusDateTime(value, language, { hour: '2-digit', minute: '2-digit' });
}

/** Release 检查只读取外部事实；临时失败允许两次短间隔重试。 */
async function retryOperation<T>(operation: () => Promise<T>, retryCount: number): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retryCount; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt === retryCount) break;
      await delay(attempt === 0 ? 400 : 1_200);
    }
  }
  throw lastError;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

/** 仅网络下载中断可后台自动重试，校验及安装错误必须保留。 */
function isTransientUpdateDownloadError(error: unknown): boolean {
  return error instanceof Error && typeof error.cause === 'object' && error.cause !== null && 'code' in error.cause && error.cause.code === 'ZEUS_UPDATE_DOWNLOAD_INTERRUPTED';
}

import { app, ipcMain, powerMonitor, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';

/** 正常退订后保留助手的宽限时长（毫秒），避免切换会话或短暂隐藏反复重建 Core Audio 聚合设备。 */
const STOP_GRACE_MS = 2_500;
/** 关闭 stdin 后强制终止助手的兜底超时（毫秒），兼容蓝牙路由切换期间的创建耗时。 */
const FORCE_KILL_TIMEOUT_MS = 5_000;
/** 系统唤醒或解锁后等待蓝牙音频路由稳定的恢复延迟（毫秒）。 */
const WAKE_SETTLE_MS = 1_500;
/** 视为稳定运行的持续时长阈值（毫秒），达到后重置连续失败计数。 */
const STABLE_RUNTIME_MS = 30_000;
/** 助手异常退出后的指数退避重试间隔（毫秒），超过上限后停止自动重试直至重新订阅或唤醒。 */
const RESTART_BACKOFF_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;

/** A process tap is available from macOS 14.2. */
function supportsSystemPlayback(): boolean {
  if (process.platform !== 'darwin') return false;
  const [major = 0, minor = 0] = process.getSystemVersion().split('.').map(Number);
  return major > 14 || (major === 14 && minor >= 2);
}

/** Share one local system audio tap across visible session navigators. */
export function registerConversationAudio(helperPath: string, accepts: (event: IpcMainInvokeEvent) => boolean): void {
  /** Each window owns its subscription and its lifecycle listeners. */
  const subscribers = new Map<WebContents, () => void>();
  /** 仅允许单实例助手存在，必须等旧进程彻底关闭后再拉起新进程。 */
  let helper: ChildProcess | undefined;
  let stopping = false;
  let suspended = false;
  let locked = false;
  let quitting = false;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let startedAt = 0;
  let consecutiveFailures = 0;

  function clearStopTimer(): void {
    if (!stopTimer) return;
    clearTimeout(stopTimer);
    stopTimer = undefined;
  }

  function clearRestartTimer(): void {
    if (!restartTimer) return;
    clearTimeout(restartTimer);
    restartTimer = undefined;
  }

  function wantActive(): boolean {
    return subscribers.size > 0 && !suspended && !locked && !quitting;
  }

  /** 立即请求当前助手优雅退出，超时后再兜底终止（兼容卡在系统权限弹窗的场景）。 */
  function stopNow(): void {
    clearStopTimer();
    clearRestartTimer();
    if (!helper || stopping) return;
    stopping = true;
    const current = helper;
    killTimer = setTimeout(() => {
      if (helper === current) current.kill();
    }, FORCE_KILL_TIMEOUT_MS).unref();
    current.stdin?.end();
  }

  /** 串行收敛助手目标状态：复用运行中实例、等待停机完成或按宽限/退避调度。 */
  function reconcile(delayMs = 0): void {
    if (wantActive()) {
      clearStopTimer();
      // 旧实例尚未退出前绝不并发 spawn，退出回调会自动再次 reconcile。
      if (helper || restartTimer || consecutiveFailures > RESTART_BACKOFF_MS.length) return;
      if (delayMs > 0) {
        restartTimer = setTimeout(() => {
          restartTimer = undefined;
          reconcile();
        }, delayMs).unref();
        return;
      }
      start();
      return;
    }
    clearRestartTimer();
    if (!helper || stopping) return;
    if (suspended || locked || quitting) {
      stopNow();
      return;
    }
    if (!stopTimer) {
      stopTimer = setTimeout(stopNow, STOP_GRACE_MS).unref();
    }
  }

  /** Close a subscription on opt-out, renderer exit, or navigation. */
  function remove(contents: WebContents): void {
    const dispose = subscribers.get(contents);
    subscribers.delete(contents);
    dispose?.();
    if (subscribers.size === 0) {
      consecutiveFailures = 0;
      reconcile();
    }
  }

  /** Forward only spectrum measurements and never log playback data. */
  function start(): void {
    const current = spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    helper = current;
    stopping = false;
    startedAt = Date.now();
    let finished = false;
    const lines = createInterface({ input: current.stdout });

    function finish(): void {
      if (finished) return;
      finished = true;
      lines.close();
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      if (helper !== current) return;
      const wasStopping = stopping;
      helper = undefined;
      stopping = false;
      for (const contents of subscribers.keys()) {
        if (!contents.isDestroyed()) contents.send('zeus:conversation-audio:unavailable');
      }
      if (!wantActive()) return;
      if (wasStopping) {
        reconcile();
        return;
      }
      if (Date.now() - startedAt >= STABLE_RUNTIME_MS) consecutiveFailures = 0;
      consecutiveFailures += 1;
      const backoffMs = RESTART_BACKOFF_MS[consecutiveFailures - 1];
      if (backoffMs !== undefined) reconcile(backoffMs);
    }

    current.stdin.on('error', () => undefined);
    current.once('error', finish);
    current.once('close', finish);
    lines.on('line', (line) => {
      if (helper !== current || stopping || line.length > 12000) return;
      const [binSize, level, powers] = line.split(' ');
      const hzPerBin = Number(binSize);
      const rms = Number(level);
      if (!powers || !Number.isFinite(hzPerBin) || hzPerBin <= 0 || !Number.isFinite(rms) || rms < 0) return;
      for (const contents of subscribers.keys()) {
        if (!contents.isDestroyed()) contents.send('zeus:conversation-audio:frame', { hzPerBin, rms, powers });
      }
    });
  }

  ipcMain.handle('zeus:conversation-audio:subscribe', (event, active: unknown) => {
    if (!accepts(event) || !supportsSystemPlayback() || typeof active !== 'boolean') return;
    const contents = event.sender;
    if (!active) {
      remove(contents);
      return;
    }
    if (!subscribers.has(contents)) {
      const dispose = () => remove(contents);
      contents.once('destroyed', dispose);
      contents.once('render-process-gone', dispose);
      contents.on('will-navigate', dispose);
      subscribers.set(contents, () => {
        contents.removeListener('destroyed', dispose);
        contents.removeListener('render-process-gone', dispose);
        contents.removeListener('will-navigate', dispose);
      });
    }
    reconcile();
  });

  if (!supportsSystemPlayback()) return;

  const resumeIfAwake = () => {
    if (suspended || locked) return;
    consecutiveFailures = 0;
    clearRestartTimer();
    reconcile(WAKE_SETTLE_MS);
  };
  const onSuspend = () => {
    suspended = true;
    reconcile();
  };
  const onResume = () => {
    suspended = false;
    resumeIfAwake();
  };
  const onLockScreen = () => {
    locked = true;
    reconcile();
  };
  const onUnlockScreen = () => {
    locked = false;
    resumeIfAwake();
  };
  powerMonitor.on('suspend', onSuspend);
  powerMonitor.on('resume', onResume);
  powerMonitor.on('lock-screen', onLockScreen);
  powerMonitor.on('unlock-screen', onUnlockScreen);
  app.once('before-quit', () => {
    quitting = true;
    powerMonitor.removeListener('suspend', onSuspend);
    powerMonitor.removeListener('resume', onResume);
    powerMonitor.removeListener('lock-screen', onLockScreen);
    powerMonitor.removeListener('unlock-screen', onUnlockScreen);
    stopNow();
  });
}

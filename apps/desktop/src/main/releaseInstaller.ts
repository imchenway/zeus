import { execFile as execFileCallback } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { rename, unlink } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { createExecutionHostControlClient, readExecutionHostRendezvous } from './executionHostProtocol.js';
import { readReleaseInstallerBootstrap, releaseInstallerProtocolVersion, writeReleaseInstallerResult, type ReleaseInstallerBootstrap, type ReleaseInstallerResult } from './releaseInstallerProtocol.js';
import { verifyReleaseApp } from './releaseUpdateService.js';

const execFile = promisify(execFileCallback);
const mainExitTimeoutMs = 10 * 60_000;
const reopenedUiTimeoutMs = 90_000;
const reopenedUiTestTimeoutMs = 10_000;
const pollIntervalMs = 250;

/** 系统可能已经启动新版，缺少确切 PID 时必须保留现场。 */
class UnknownAppLaunchError extends Error {}

async function runReleaseInstaller(): Promise<void> {
  const bootstrapPath = process.env.ZEUS_RELEASE_INSTALLER_BOOTSTRAP_PATH?.trim();
  if (!bootstrapPath) throw new Error('ZEUS_RELEASE_INSTALLER_BOOTSTRAP_PATH is required.');
  const bootstrap = await readReleaseInstallerBootstrap(bootstrapPath);
  let launchEnvironment: NodeJS.ProcessEnv;
  try {
    if (bootstrap.protocolVersion !== releaseInstallerProtocolVersion) throw new Error('Zeus release installer protocol is incompatible.');
    validateInstallerPaths(bootstrap);
    // 就绪前取回原界面的环境，包含自定义数据目录和 Test 隔离设置。
    const socketPath = process.argv[2];
    if (!socketPath) throw new Error('缺少安装环境交接地址。');
    launchEnvironment = JSON.parse(await text(createConnection(socketPath))) as NodeJS.ProcessEnv;
    delete launchEnvironment.ELECTRON_RUN_AS_NODE;
    delete launchEnvironment.ZEUS_RELEASE_INSTALLER_BOOTSTRAP_PATH;
    if (launchEnvironment.ZEUS_USER_DATA_DIR) launchEnvironment.ZEUS_USER_DATA_DIR = bootstrap.userDataPath;
    await updateResult(bootstrap, 'ready', '安装辅助进程已经就绪，正在等待旧界面退出。');
  } catch (error) {
    await updateResult(bootstrap, 'failed', error instanceof Error ? error.message : String(error)).catch(() => undefined);
    throw error;
  }
  if (!(await waitForProcessExit(bootstrap.mainPid, mainExitTimeoutMs))) {
    await unlink(bootstrapPath).catch(() => undefined);
    await updateResult(bootstrap, 'failed', '旧界面未在允许时间内退出，安装没有开始。');
    process.exitCode = 1;
    return;
  }

  // 旧界面退出后才消费安装许可；Main 取消就绪等待时会先撤销此文件。
  try {
    await unlink(bootstrapPath);
  } catch (error) {
    await updateResult(bootstrap, 'failed', isNodeError(error, 'ENOENT') ? '安装交接已取消，更新没有开始。' : '无法确认安装许可，更新没有开始。');
    throw error;
  }
  await updateResult(bootstrap, 'installing', '正在原子替换 Zeus App。');
  let movedOriginal = false;
  let installedNewApp = false;
  /** 复验通过的旧 App 才可在安装失败时重新打开。 */
  let verifiedOriginal = false;
  /** 新进程未安全退出时不得替换其正在运行的应用。 */
  let newProcessPid: number | null = null;
  try {
    await verifyReleaseApp(bootstrap.targetAppPath, bootstrap.previousAppVersion, bootstrap.testMode, bootstrap.previousAppSignature);
    verifiedOriginal = true;
    await verifyReleaseApp(bootstrap.stagedAppPath, bootstrap.expectedAppVersion, bootstrap.testMode, bootstrap.expectedAppSignature);
    await rename(bootstrap.targetAppPath, bootstrap.backupAppPath);
    movedOriginal = true;
    await rename(bootstrap.stagedAppPath, bootstrap.targetAppPath);
    installedNewApp = true;
    await verifyReleaseApp(bootstrap.targetAppPath, bootstrap.expectedAppVersion, bootstrap.testMode, bootstrap.expectedAppSignature);
    const previousUiLeaseId = await readCurrentUiLeaseId(bootstrap.userDataPath);
    newProcessPid = await launchApp(bootstrap.targetAppPath, bootstrap.backupAppPath, launchEnvironment);
    const reconnected = await waitForExpectedUi(bootstrap.userDataPath, bootstrap.expectedAppVersion, bootstrap.testMode ? reopenedUiTestTimeoutMs : reopenedUiTimeoutMs, previousUiLeaseId);
    if (!reconnected) throw new Error('新版界面未在允许时间内重新连接执行宿主。');
    await updateResult(bootstrap, 'completed', '升级完成，新版 Zeus 已重新连接执行宿主；旧 App 备份将在该宿主停止后清理。');
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    if (failure instanceof UnknownAppLaunchError) {
      await updateResult(bootstrap, 'failed', failure.message);
      process.exitCode = 1;
      return;
    }
    if (!verifiedOriginal) {
      await updateResult(bootstrap, 'failed', `旧 App 校验失败，已停止更新：${failure.message}`);
      process.exitCode = 1;
      return;
    }
    try {
      /** 恢复必须等到新连接，启动旧版前已有的宿主租约不能证明恢复成功。 */
      const excludedUiLeaseId = await readCurrentUiLeaseId(bootstrap.userDataPath);
      if (newProcessPid !== null && !(await terminateProcess(newProcessPid))) throw new Error('新版进程无法安全退出，已保留当前应用及旧版备份，停止自动回滚。');
      if (installedNewApp) {
        const failedPath = `${bootstrap.stagedAppPath}.failed`;
        await rename(bootstrap.targetAppPath, failedPath);
      }
      if (movedOriginal) await rename(bootstrap.backupAppPath, bootstrap.targetAppPath);
      await verifyReleaseApp(bootstrap.targetAppPath, bootstrap.previousAppVersion, bootstrap.testMode, bootstrap.previousAppSignature);
      await launchApp(bootstrap.targetAppPath, bootstrap.targetAppPath, launchEnvironment);
      const rollbackReconnected = await waitForExpectedUi(bootstrap.userDataPath, bootstrap.previousAppVersion, bootstrap.testMode ? reopenedUiTestTimeoutMs : reopenedUiTimeoutMs, excludedUiLeaseId);
      if (!rollbackReconnected) throw new Error('旧 App 已恢复，但旧界面未能重新连接执行宿主。');
      await updateResult(bootstrap, 'rolled_back', `升级失败，已恢复旧 App：${failure.message}`);
    } catch (rollbackError) {
      await updateResult(bootstrap, 'failed', `升级失败且自动回滚未完成：${failure.message}；${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
    }
    process.exitCode = 1;
  }
}

/** 使用本次更新发起版本的原生助手打开指定 App，回滚只终止系统返回的新实例 PID。 */
async function launchApp(appPath: string, originalAppPath: string, environment: NodeJS.ProcessEnv): Promise<number> {
  const helper = join(originalAppPath, 'Contents', 'Resources', 'app.asar.unpacked', 'dist', 'native', 'ZeusUpdateProgress');
  const { stdout } = await execFile(helper, ['--open-updated-app', appPath], { env: environment, timeout: reopenedUiTimeoutMs }).catch((error: unknown) => {
    // 原生助手以 2 报告系统明确拒绝；其他中断可能发生在系统接受请求后。
    if (error instanceof Error && 'code' in error && (error.code === 2 || error.code === 'ENOENT' || error.code === 'EACCES')) throw error;
    throw new UnknownAppLaunchError('系统打开 Zeus 的结果未知，已停止自动替换。', { cause: error });
  });
  const pid = Number(stdout.trim());
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new UnknownAppLaunchError('系统未返回重新打开的 Zeus 进程，已停止自动替换。');
  return pid;
}

async function waitForExpectedUi(userDataPath: string, expectedAppVersion: string, timeoutMs: number, excludedLeaseId: string | null = null): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rendezvous = await readExecutionHostRendezvous(userDataPath);
    if (rendezvous) {
      try {
        const status = await createExecutionHostControlClient(rendezvous).health();
        if (status.uiLease.connected && status.uiLease.appVersion === expectedAppVersion && status.uiLease.leaseId !== excludedLeaseId) return true;
      } catch {
        // 宿主可能正好重启或更新 rendezvous，继续按截止时间重试。
      }
    }
    await wait(pollIntervalMs);
  }
  return false;
}

async function readCurrentUiLeaseId(userDataPath: string): Promise<string | null> {
  const rendezvous = await readExecutionHostRendezvous(userDataPath);
  if (!rendezvous) return null;
  try {
    const status = await createExecutionHostControlClient(rendezvous).health();
    return status.uiLease.connected ? status.uiLease.leaseId : null;
  } catch {
    return null;
  }
}

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!processExists(pid)) return true;
    await wait(pollIntervalMs);
  }
  return !processExists(pid);
}

async function terminateProcess(pid: number): Promise<boolean> {
  if (!processExists(pid)) return true;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return !processExists(pid);
  }
  if (await waitForProcessExit(pid, 10_000)) return true;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    return !processExists(pid);
  }
  return waitForProcessExit(pid, 5_000);
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isNodeError(error, 'EPERM');
  }
}

function wait(delayMs: number): Promise<void> {
  return new Promise((resolveWait) => {
    setTimeout(resolveWait, delayMs);
  });
}

function validateInstallerPaths(input: ReleaseInstallerBootstrap): void {
  const target = resolve(input.targetAppPath);
  const staged = resolve(input.stagedAppPath);
  const backup = resolve(input.backupAppPath);
  const parent = dirname(target);
  if (dirname(staged) !== parent || dirname(backup) !== parent) throw new Error('Zeus update staging and backup paths must share the installed App parent directory.');
  if (!basename(target).endsWith('.app') || !basename(staged).startsWith('.') || !basename(backup).startsWith('.')) {
    throw new Error('Zeus release installer App paths are invalid.');
  }
  if (target === staged || target === backup || staged === backup) throw new Error('Zeus release installer App paths must be distinct.');
  if (!input.testMode && basename(target) !== 'Zeus.app') throw new Error('Production release installer can only replace Zeus.app.');
  if (input.testMode) {
    for (const path of [target, staged, backup, resolve(input.userDataPath)]) {
      if (!isUnderTemporaryRoot(path)) throw new Error('Test release installer paths must remain under the system temporary directory.');
    }
  }
}

function isUnderTemporaryRoot(path: string): boolean {
  const normalizedPath = canonicalizeContainmentPath(path);
  return [tmpdir(), '/tmp'].map(canonicalizeContainmentPath).some((root) => {
    const pathRelative = relative(root, normalizedPath);
    return Boolean(pathRelative) && !pathRelative.startsWith('..') && !pathRelative.includes('/../');
  });
}

function canonicalizeContainmentPath(path: string): string {
  const normalizedPath = resolve(path);
  try {
    return realpathSync(normalizedPath);
  } catch {
    try {
      return join(realpathSync(dirname(normalizedPath)), basename(normalizedPath));
    } catch {
      return normalizedPath;
    }
  }
}

async function updateResult(input: ReleaseInstallerBootstrap, status: ReleaseInstallerResult['status'], message: string): Promise<void> {
  await writeReleaseInstallerResult(input.userDataPath, {
    transactionId: input.transactionId,
    status,
    message,
    updatedAt: new Date().toISOString(),
  });
}

function isNodeError(value: unknown, code: string): value is NodeJS.ErrnoException {
  return value instanceof Error && (value as NodeJS.ErrnoException).code === code;
}

void runReleaseInstaller().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exitCode = 1;
});

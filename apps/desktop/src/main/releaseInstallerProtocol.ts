import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createLegacyFlatZeusDataLayout, createZeusDataLayout } from '@zeus/local-server/zeus-data-layout';

/** 私有交接文件的协议版本，安装器按此解析双方的应用签名。 */
export const releaseInstallerProtocolVersion = 2;

/** 安装准备时读取的 macOS 代码目录哈希与团队身份。 */
export interface ReleaseInstallerAppSignature {
  cdHash: string;
  /** 临时签名没有 Apple 团队 ID。 */
  teamId: string | null;
}

export interface ReleaseInstallerBootstrap {
  protocolVersion: number;
  transactionId: string;
  mainPid: number;
  targetAppPath: string;
  stagedAppPath: string;
  backupAppPath: string;
  executableRelativePath: string;
  userDataPath: string;
  previousAppVersion: string;
  expectedAppVersion: string;
  /** 防止等待退出时已安装应用改变。 */
  previousAppSignature: ReleaseInstallerAppSignature;
  /** 绑定已验证 DMG 内的应用，供替换前后复验。 */
  expectedAppSignature: ReleaseInstallerAppSignature;
  testMode: boolean;
  createdAt: string;
}

export interface ReleaseInstallerResult {
  transactionId: string;
  status: 'ready' | 'installing' | 'completed' | 'rolled_back' | 'failed';
  message: string;
  updatedAt: string;
}

export function releaseUpdateDirectory(userDataPath: string): string {
  return existsSync(join(userDataPath, 'data')) ? createZeusDataLayout(userDataPath).releaseUpdates : createLegacyFlatZeusDataLayout(userDataPath).releaseUpdates;
}

export function releaseInstallerResultPath(userDataPath: string, transactionId: string): string {
  return join(releaseUpdateDirectory(userDataPath), `installer-${transactionId}.json`);
}

export async function writeReleaseInstallerBootstrap(userDataPath: string, input: ReleaseInstallerBootstrap): Promise<string> {
  const directory = releaseUpdateDirectory(userDataPath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const path = join(directory, `installer-bootstrap-${input.transactionId}-${randomUUID()}.json`);
  await writeFile(path, `${JSON.stringify(input)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return path;
}

export async function readReleaseInstallerBootstrap(path: string): Promise<ReleaseInstallerBootstrap> {
  const value = JSON.parse(await readSecureJson(path)) as unknown;
  if (!isReleaseInstallerBootstrap(value)) throw new Error('Zeus release installer bootstrap is invalid.');
  return value;
}

export async function writeReleaseInstallerResult(userDataPath: string, result: ReleaseInstallerResult): Promise<void> {
  const directory = releaseUpdateDirectory(userDataPath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const target = releaseInstallerResultPath(userDataPath, result.transactionId);
  const temporary = join(directory, `.installer-${result.transactionId}-${randomUUID()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(result, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  await rename(temporary, target);
  await chmod(target, 0o600);
}

async function readSecureJson(path: string): Promise<string> {
  const fileStat = await lstat(path);
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) throw new Error('Zeus release installer metadata must be a regular file.');
  if ((fileStat.mode & 0o077) !== 0) throw new Error('Zeus release installer metadata permissions are too broad.');
  if (typeof process.getuid === 'function' && fileStat.uid !== process.getuid()) throw new Error('Zeus release installer metadata owner does not match the current user.');
  return readFile(path, 'utf8');
}

function isReleaseInstallerBootstrap(value: unknown): value is ReleaseInstallerBootstrap {
  return (
    isRecord(value) &&
    value.protocolVersion === releaseInstallerProtocolVersion &&
    isNonEmptyString(value.transactionId) &&
    Number.isInteger(value.mainPid) &&
    Number(value.mainPid) > 0 &&
    isAbsoluteString(value.targetAppPath) &&
    isAbsoluteString(value.stagedAppPath) &&
    isAbsoluteString(value.backupAppPath) &&
    isNonEmptyString(value.executableRelativePath) &&
    !isAbsolute(value.executableRelativePath) &&
    !value.executableRelativePath.split(/[\\/]/u).includes('..') &&
    isAbsoluteString(value.userDataPath) &&
    isNonEmptyString(value.previousAppVersion) &&
    isNonEmptyString(value.expectedAppVersion) &&
    isReleaseInstallerAppSignature(value.previousAppSignature) &&
    isReleaseInstallerAppSignature(value.expectedAppSignature) &&
    typeof value.testMode === 'boolean' &&
    isNonEmptyString(value.createdAt)
  );
}

/** 交接只接受 codesign 返回的 CDHash 与团队 ID 格式。 */
function isReleaseInstallerAppSignature(value: unknown): value is ReleaseInstallerAppSignature {
  return isRecord(value) && typeof value.cdHash === 'string' && /^[a-f0-9]{40}$/u.test(value.cdHash) && (value.teamId === null || (typeof value.teamId === 'string' && /^[A-Z0-9]{10}$/u.test(value.teamId)));
}

function isAbsoluteString(value: unknown): value is string {
  return isNonEmptyString(value) && isAbsolute(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

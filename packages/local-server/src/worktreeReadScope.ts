import { buildTaskEnvironmentRootPath, discoverGitRepositoryRoots, getGitCommonDirectory } from '@zeus/git-core';
import type { ZeusProjectRecord, ZeusProjectRepositoryRecord, ZeusProjectSharedPathRecord } from '@zeus/storage';
import { lstat, readdir, readlink, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { isRegisteredWorktree } from './conversationGitWorkspace.js';
import { isPathInsideRoot } from './conversationResourcePreview.js';
import { mapWithConcurrency } from './localServerPlatformSupport.js';

/** 当前工作树映射到原项目的只读入口，以及所属仓库的 Git 管理目录。 */
export interface WorktreeReadScope {
  mirrors: { path: string; sourcePath: string }[];
  gitReadableRoots: string[];
}

/** 只保留最近工作树的候选相对路径；每轮重新核对 Git 归属和文件目标。 */
const worktreeMembers = new Map<string, string[]>();

/** 桌面创建的成员可能尚未登记；同一环境目录重新创建后重新发现。 */
async function discoverWorktreeMembers(environmentRoot: string, discoveryRoot: string): Promise<string[]> {
  const identity = await lstat(environmentRoot).catch(() => null);
  if (!identity) return [];
  const key = JSON.stringify([environmentRoot, discoveryRoot, identity.dev, identity.ino]);
  const cached = worktreeMembers.get(key);
  if (cached) return cached;
  const members = (await discoverGitRepositoryRoots(discoveryRoot, undefined, undefined, () => {}).catch(() => [])).map((repo) => repo.relativePath);
  if (members.length) {
    worktreeMembers.set(key, members);
    if (worktreeMembers.size > 64) worktreeMembers.delete(worktreeMembers.keys().next().value!);
  }
  return members;
}

/** 工作树登记和两端 Git 公共目录必须同时匹配；失效成员不影响本轮其他文件。 */
async function registeredGitReadRoot(source: string, worktree: string, projectRoot: string): Promise<string | undefined> {
  try {
    const marker = await lstat(join(source, '.git'));
    if ((!marker.isDirectory() && !marker.isFile()) || !(await lstat(join(worktree, '.git'))).isFile()) return;
    if ((await realpath(source)) !== source || (await realpath(worktree)) !== worktree || !(await isRegisteredWorktree(source, worktree))) return;
    const [common, current] = await Promise.all([getGitCommonDirectory(source), getGitCommonDirectory(worktree)]);
    if (common === current && !isPathInsideRoot(projectRoot, common) && !isPathInsideRoot(source, common)) return common;
  } catch {
    return;
  }
}

/** 按本轮实际目录和 Git 登记还原创建时的镜像布局，已有或恢复的会话使用相同规则。 */
export async function resolveWorktreeReadScope(
  project: Pick<ZeusProjectRecord, 'localPath' | 'slug'>,
  cwd: string,
  sharedPaths: readonly Pick<ZeusProjectSharedPathRecord, 'relativePath' | 'localPath'>[] = [],
  repositories: readonly Pick<ZeusProjectRepositoryRecord, 'relativePath'>[] = [],
): Promise<WorktreeReadScope> {
  const scope: WorktreeReadScope = { mirrors: [], gitReadableRoots: [] };
  const projectPath = resolve(project.localPath);
  if (resolve(cwd) === projectPath) return scope;
  // 多仓任务使用项目容器；独立仓库的冲突尝试和旧工作树使用来源仓库旁的管理目录。
  const sourcePaths = [projectPath, ...repositories.map((repository) => resolve(projectPath, repository.relativePath))];
  const managed = sourcePaths
    .filter((path) => isPathInsideRoot(path, projectPath))
    .map((owner) => ({ owner, container: dirname(dirname(buildTaskEnvironmentRootPath(owner, project.slug, 'conversation', 'workspace'))) }))
    .find(({ container }) => isPathInsideRoot(cwd, container));
  if (!managed) return scope;
  const { owner, container } = managed;
  const parts = relative(container, cwd).split(sep);
  if (parts.length < 2) return scope;
  const integration = parts[0] === '.integration' || parts[0] === '.integration-attempts';
  if (integration && parts.length !== (parts[0] === '.integration' ? 2 : 3)) return scope;
  const environmentPath = integration ? resolve(cwd) : join(container, parts[0]!, parts[1]!);
  const [projectRoot, executionRoot, environmentRoot, containerParent] = await Promise.all([projectPath, cwd, environmentPath, dirname(owner)].map((path) => realpath(path).catch(() => null)));
  if (!projectRoot || !executionRoot || !environmentRoot || !containerParent) return scope;
  if (environmentRoot !== resolve(containerParent, relative(dirname(owner), environmentPath)) || !isPathInsideRoot(executionRoot, environmentRoot)) return scope;
  const standalone = integration || owner !== projectPath;
  const discovered = await discoverWorktreeMembers(environmentRoot, standalone ? projectRoot : environmentRoot);
  const memberPaths = new Set([...discovered, ...repositories.map((repo) => repo.relativePath)]);
  const repositoryRoots = [...memberPaths].map((member) => resolve(environmentRoot, member));
  const checked = await mapWithConcurrency([...memberPaths], async (member) => {
    const worktree = standalone ? executionRoot : resolve(environmentRoot, member);
    const source = resolve(projectRoot, member);
    if (!isPathInsideRoot(worktree, executionRoot) || !isPathInsideRoot(source, projectRoot)) return;
    const common = await registeredGitReadRoot(source, worktree, projectRoot);
    if (common) return { member, common };
  });
  const registered = checked.filter((entry) => entry !== undefined);
  scope.gitReadableRoots = [...new Set(registered.map((entry) => entry.common))];
  if (!scope.gitReadableRoots.length || standalone) return scope;

  const candidates = new Set(sharedPaths.filter((entry) => resolve(projectRoot, entry.relativePath) === resolve(entry.localPath)).map((entry) => entry.relativePath));
  // 创建镜像只遍历通向仓库或共享项的容器；仓库内部只处理显式登记的共享项。
  const containers = new Set<string>();
  for (const member of [...registered.map((entry) => entry.member), ...candidates]) {
    for (let path = dirname(resolve(environmentRoot, member)); isPathInsideRoot(path, environmentRoot); path = dirname(path)) {
      if (!repositoryRoots.some((repo) => isPathInsideRoot(path, repo))) containers.add(path);
    }
  }
  for (const directory of containers) {
    if ((await realpath(directory).catch(() => null)) !== directory) continue;
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isSymbolicLink() || entry.name === '.git' || entry.name === '.zeus-worktrees') continue;
      const path = join(directory, entry.name);
      if (!repositoryRoots.some((repo) => isPathInsideRoot(repo, path))) candidates.add(relative(environmentRoot, path));
    }
  }
  for (const candidate of candidates) {
    const path = resolve(environmentRoot, candidate);
    const sourcePath = resolve(projectRoot, candidate);
    if (!isPathInsideRoot(path, executionRoot) || sourcePath === projectRoot || !isPathInsideRoot(sourcePath, projectRoot)) continue;
    const link = await readlink(path).catch(() => null);
    if (!link || ![resolve(projectPath, candidate), sourcePath].includes(resolve(dirname(path), link))) continue;
    // 被换成原仓库链接的工作树不属于容器镜像，即使登记清单暂时落后于磁盘。
    if (await lstat(join(sourcePath, '.git')).catch(() => null)) continue;
    if ((await realpath(path).catch(() => null)) === sourcePath) scope.mirrors.push({ path, sourcePath });
  }
  return scope;
}

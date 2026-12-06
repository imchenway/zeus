import type { ZeusProjectRecord, ZeusProjectRepositoryRecord, ZeusTaskWorkspaceRecord } from '@zeus/storage';
import { relative, resolve, sep } from 'node:path';
import { isPathInsideRoot } from './conversationResourcePreview.js';

/** 工作区仓库布局提示默认展示的最大子仓库条数，避免超大容器占用过多上下文。 */
export const maximumWorkspaceRepositoryEntries = 20;

export interface WorkspaceRepositoryContextInput {
  cwd: string;
  project: Pick<ZeusProjectRecord, 'localPath'>;
  repositories: readonly Pick<ZeusProjectRepositoryRecord, 'relativePath'>[];
  /** 多仓工作树环境的成员记录；存在且命中当前目录时优先于项目主目录登记。 */
  environmentWorkspaces?: readonly Pick<ZeusTaskWorkspaceRecord, 'worktreePath' | 'state'>[];
  limit?: number;
}

/** 仅收录位于当前工作目录内且不含换行或 NUL 的仓库相对路径，避免路径文本注入指令。 */
function relativeRepositoryPath(root: string, target: string): string | null {
  if (!isPathInsideRoot(target, root)) return null;
  const delta = relative(root, target);
  const normalized = delta ? delta.split(sep).join('/') : '.';
  if (/[\r\n\0]/u.test(normalized)) return null;
  return normalized;
}

function formatRepositoryBullet(path: string): string {
  return `- ${path.includes('`') ? JSON.stringify(path) : `\`${path}\``}`;
}

/** 将当前工作目录下的已登记仓库相对路径格式化为简明布局提示；单仓根或空清单返回 null。 */
export function formatWorkspaceRepositoryInstructions(relativePaths: readonly string[], limit = maximumWorkspaceRepositoryEntries): string | null {
  const unique = [...new Set(relativePaths.filter((entry) => entry.length > 0 && !/[\r\n\0]/u.test(entry)))];
  const hasRootRepository = unique.includes('.');
  const subRepositories = unique.filter((entry) => entry !== '.').sort((left, right) => left.split('/').length - right.split('/').length || left.localeCompare(right));
  if (subRepositories.length === 0) return null;
  const cappedLimit = Math.max(1, Math.trunc(limit));
  const listed = subRepositories.slice(0, cappedLimit);
  const countLabel = subRepositories.length > listed.length ? `展示浅层前 ${listed.length} / 共 ${subRepositories.length} 个，其余可按需探测` : `共 ${subRepositories.length} 个`;
  const heading = hasRootRepository
    ? `当前工作目录本身是 Git 仓库（\`.\`），同时包含以下独立嵌套子仓库（${countLabel}，在根目录执行 Git 不会反映子仓库状态）；操作对应子仓库时请进入该目录或使用 \`git -C <相对路径>\`：`
    : `当前工作目录不是 Git 仓库，包含以下已登记子仓库（${countLabel}）；执行 Git 命令前请先进入对应子目录或使用 \`git -C <相对路径>\`：`;
  return ['# 工作区 Git 仓库布局', '', heading, ...listed.map(formatRepositoryBullet)].join('\n');
}

/** 根据当前会话实际工作目录，从已有工作树成员或项目登记仓库生成布局提示。 */
export function resolveWorkspaceRepositoryInstructions(input: WorkspaceRepositoryContextInput): string | null {
  const cwdPath = resolve(input.cwd);
  const environmentPaths = (input.environmentWorkspaces ?? [])
    .filter((member): member is Pick<ZeusTaskWorkspaceRecord, 'state'> & { worktreePath: string } => member.state !== 'discarded' && typeof member.worktreePath === 'string' && member.worktreePath.length > 0)
    .map((member) => relativeRepositoryPath(cwdPath, resolve(member.worktreePath)))
    .filter((entry): entry is string => entry !== null);
  if (environmentPaths.length > 0) return formatWorkspaceRepositoryInstructions(environmentPaths, input.limit);

  const projectPath = resolve(input.project.localPath);
  const registeredPaths = input.repositories.map((repository) => relativeRepositoryPath(cwdPath, resolve(projectPath, repository.relativePath))).filter((entry): entry is string => entry !== null);
  return formatWorkspaceRepositoryInstructions(registeredPaths, input.limit);
}

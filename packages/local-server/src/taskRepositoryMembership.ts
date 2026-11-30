import { resolve } from 'node:path';
import { discoverGitRepositoryRoots } from '@zeus/git-core';
import type { ZeusProjectRepositoryRecord, ZeusTaskWorkspaceRecord } from '@zeus/storage';

/** 工作区登记和全目录交付都覆盖同一任务根下的独立 Git 仓库。 */
export function discoverTaskRepositoryRoots(rootPath: string) {
  return discoverGitRepositoryRoots(rootPath, Number.MAX_SAFE_INTEGER);
}

/** 项目清单与任务环境按真实来源路径比对，登记身份变化也不会重复补入同一仓库。 */
export function missingTaskRepositories(repositories: ZeusProjectRepositoryRecord[], workspaces: ZeusTaskWorkspaceRecord[]): ZeusProjectRepositoryRecord[] {
  /** 冲突处理分支不能代替正常任务仓库成员。 */
  const paths = new Set(workspaces.filter((workspace) => workspace.kind !== 'conflict' && workspace.repositoryPath).map((workspace) => resolve(workspace.repositoryPath)));
  return repositories.filter((repository) => !paths.has(resolve(repository.localPath)));
}

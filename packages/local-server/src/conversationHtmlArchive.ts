import type { ConversationResourceRepository } from '@zeus/storage';
import { publishFile } from '@zeus/storage/platform-security';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { chmod, copyFile, mkdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';

function inside(path: string, root: string): boolean {
  const name = relative(root, path);
  return name !== '' && name !== '..' && !name.startsWith(`..${sep}`) && !isAbsolute(name);
}

function isHtmlPath(path: unknown): path is string {
  return typeof path === 'string' && isAbsolute(path) && ['.html', '.htm'].includes(extname(path).toLowerCase());
}

/** 同一项目、同一原目录内的 HTML 共用归档目录，历史资源 ID 保持稳定。 */
function archivePath(root: string, projectId: string, source: string): string {
  const directory = createHash('sha256')
    .update(JSON.stringify([projectId, dirname(source)]))
    .digest('hex');
  return join(root, 'worktree-html', directory, basename(source));
}

/** 仅在原文件消失时使用同一项目与原路径的已归档副本。 */
export function findArchivedConversationHtml(root: string | undefined, projectId: string, source: unknown): string | undefined {
  if (!root || !isHtmlPath(source)) return;
  try {
    if (statSync(source, { throwIfNoEntry: false })) return;
    const archived = archivePath(root, projectId, source);
    const actual = realpathSync(archived);
    if (actual === archived && statSync(actual).isFile()) return archived;
  } catch {
    // 无法访问原路径或归档时，让原打开路径返回具体错误。
  }
}

/** 在回收前保存已登记的工作树 HTML，归档失败时由调用方中止回收。 */
export async function archiveReferencedWorktreeHtml(root: string | undefined, resources: ConversationResourceRepository, conversationIds: readonly string[], worktrees: readonly string[]): Promise<void> {
  if (!worktrees.length || !conversationIds.length) return;
  const worktreeRoots = new Map<string, string>();
  const archivedPaths = new Set<string>();
  for (const conversationId of conversationIds) {
    for (const resource of resources.listByConversation(conversationId)) {
      if (resource.kind !== 'file' || resource.presentation !== 'card') continue;
      const source: unknown = JSON.parse(resource.targetJson).absolutePath;
      if (!isHtmlPath(source)) continue;
      const worktree = worktrees.find((path) => inside(source, path));
      if (!worktree) continue;
      const actual = await realpath(source).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (!actual) continue;
      const worktreeRoot = worktreeRoots.get(worktree) ?? (await realpath(worktree));
      worktreeRoots.set(worktree, worktreeRoot);
      if (!inside(actual, worktreeRoot) || !(await stat(actual)).isFile()) continue;
      if (!root) throw new Error('本机会话归档目录不可用，工作树已保留。');
      const target = archivePath(root, resource.projectId, source);
      if (archivedPaths.has(target)) continue;
      /** 逐层复验目录，拒绝通过符号链接写入归档根以外。 */
      for (const directory of [join(root, 'worktree-html'), dirname(target)]) {
        await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error;
        });
        if ((await realpath(directory)) !== directory) throw new Error('本机会话归档目录已变化，工作树已保留。');
      }
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await copyFile(actual, temporary);
        if (process.platform !== 'win32') await chmod(temporary, 0o600);
        await publishFile(temporary, target, { replace: true });
        archivedPaths.add(target);
      } finally {
        await rm(temporary, { force: true });
      }
    }
  }
}

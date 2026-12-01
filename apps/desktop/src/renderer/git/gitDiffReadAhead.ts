import { useEffect, useState } from 'react';
import type { FilePreviewRequest } from '@zeus/shared';
import type { GitDiffSummary } from '../apiClient.js';
import { prepareFilePreview, type PreparedFilePreview } from '../code/preparedFilePreview.js';

/** 后台相邻预读同时准备全文与语言包的最大文件数，其余邻近文件仅预读补丁。 */
const READ_AHEAD_PREVIEW_LIMIT = 10;
/** 后台预读的有限并发度，加速准备同时避免挤占实时点击。 */
const READ_AHEAD_CONCURRENCY = 3;

/** 同一快照下的单文件结果和唯一在途读取。 */
export interface GitDiffRead {
  read: Promise<GitDiffSummary>;
  result?: GitDiffSummary;
  /** 补丁和可编辑正文同时准备，切换时不再替换编辑器类型。 */
  preview?: PreparedFilePreview;
}

/** 预读只携带现有业务接口，不接收或扩展磁盘路径权限。 */
export interface GitDiffReadTarget {
  key: string;
  load: () => Promise<GitDiffSummary>;
  /** 沿用当前文件预览的业务身份和比较范围。 */
  previewRequest?: FilePreviewRequest;
}

/** 正文缓存最多占三十二 MiB；可见预览的引用不受后台淘汰影响。 */
function prepareCachedPreview(cache: Map<string, GitDiffRead>, entry: GitDiffRead, request: FilePreviewRequest): void {
  if (entry.preview) return;
  const preview = (entry.preview = prepareFilePreview(request));
  void preview.read.then(
    () => {
      if (entry.preview !== preview) return;
      let bytes = [...cache.values()].reduce((total, item) => total + (item.preview?.byteLength ?? 0), 0);
      for (const item of cache.values()) {
        if (bytes <= 32 * 1024 * 1024) break;
        if (!item.preview || item === entry) continue;
        bytes -= item.preview.byteLength;
        item.preview.dispose();
        item.preview = undefined;
      }
    },
    () => {
      if (entry.preview === preview) entry.preview = undefined;
      preview.dispose();
    },
  );
}

/** 读取或复用单文件补丁；需要直出可编辑差异时同时准备授权全文与语法语言包，失败结果允许重试。 */
export function readCachedGitDiff(cache: Map<string, GitDiffRead>, target: GitDiffReadTarget, withPreview = false): GitDiffRead {
  const cached = cache.get(target.key);
  if (cached) {
    cache.delete(target.key);
    cache.set(target.key, cached);
    if (withPreview && target.previewRequest) prepareCachedPreview(cache, cached, target.previewRequest);
    return cached;
  }
  const entry: GitDiffRead = {
    read: Promise.resolve()
      .then(target.load)
      .then((diff) => {
        entry.result = diff;
        return diff;
      })
      .catch((error: unknown) => {
        if (cache.get(target.key) === entry) cache.delete(target.key);
        entry.preview?.dispose();
        throw error;
      }),
  };
  cache.set(target.key, entry);
  if (withPreview && target.previewRequest) prepareCachedPreview(cache, entry, target.previewRequest);
  if (cache.size > 48) {
    const oldest = cache.keys().next().value!;
    cache.get(oldest)?.preview?.dispose();
    cache.delete(oldest);
  }
  return entry;
}

/** 鼠标悬停或键盘聚焦文件行时提前准备补丁与全文，不打断当前选中文件且静默忽略预读失败。 */
export function prefetchGitDiff(cache: Map<string, GitDiffRead>, target: GitDiffReadTarget | null): void {
  if (!target) return;
  const entry = readCachedGitDiff(cache, target, true);
  void entry.read.catch(() => undefined);
}

/** 空闲时以有限并发预读附近文件的补丁；最邻近文件同时准备全文与语言包，切换时一次挂载可编辑视图。 */
export function useGitDiffReadAhead(cache: Map<string, GitDiffRead>, targets: GitDiffReadTarget[], enabled: boolean): void {
  useEffect(
    () => () => {
      for (const entry of cache.values()) entry.preview?.dispose();
      cache.clear();
    },
    [cache],
  );
  useEffect(() => {
    if (!enabled || !targets.length) return;
    let cancelled = false;
    const queue = targets.slice(0, 32);
    const idle = window.requestIdleCallback(
      () => {
        let nextIndex = 0;
        const worker = async (): Promise<void> => {
          while (!cancelled) {
            const index = nextIndex;
            nextIndex += 1;
            if (index >= queue.length) return;
            const target = queue[index]!;
            const withPreview = index < READ_AHEAD_PREVIEW_LIMIT;
            const entry = readCachedGitDiff(cache, target, withPreview);
            await Promise.allSettled([entry.read, ...(withPreview && entry.preview ? [entry.preview.read] : [])]);
          }
        };
        void Promise.all(Array.from({ length: Math.min(READ_AHEAD_CONCURRENCY, queue.length) }, () => worker()));
      },
      { timeout: 150 },
    );
    return () => {
      cancelled = true;
      window.cancelIdleCallback(idle);
    };
  }, [cache, targets, enabled]);
}

/** 命中缓存直接提交差异正文避免先卸编辑器闪加载态；未命中时并行拉取补丁与授权全文。 */
export function useGitDeliveryFileDiff(cache: Map<string, GitDiffRead>, target: GitDiffReadTarget | null, identity: string) {
  /** 刷新时保留同一个文件的补丁，失败则允许重读该文件。 */
  const [settled, setSettled] = useState<{ target: GitDiffReadTarget; identity: string; diff: GitDiffSummary | null; error?: unknown }>();
  /** 失败已移出缓存，重试只触发当前文件。 */
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!target) return;
    /** 切换文件、范围或关闭后忽略迟到结果；若补丁已命中且尚未预读正文，则交给可见 FilePreview 单独读取，避免重复发请求。 */
    let active = true;
    const existing = cache.get(target.key);
    void readCachedGitDiff(cache, target, !existing?.result).read.then(
      (diff) => {
        if (active) setSettled({ target, identity, diff });
      },
      (error: unknown) => {
        if (active) setSettled((current) => ({ target, identity, diff: current?.identity === identity ? current.diff : null, error }));
      },
    );
    return () => {
      active = false;
    };
  }, [cache, target, identity, attempt]);
  /** 已预读的补丁与正文在点击首帧即同步可读，不再经延迟状态清空后重挂载。 */
  const entry = target ? cache.get(target.key) : undefined;
  /** 当前工作区及比较范围相同才允许保留上一次差异。 */
  const diff = entry?.result ?? (settled?.identity === identity ? settled.diff : null);
  return {
    diff,
    diffLoading: Boolean(target && !diff && settled?.target !== target),
    diffError: settled?.target === target ? settled?.error : undefined,
    preparedPreview: entry?.preview,
    /** 重新请求失败的补丁，审阅焦点和其他仓库状态不动。 */
    onRetryDiff: () => {
      setSettled(undefined);
      setAttempt((current) => current + 1);
    },
  };
}

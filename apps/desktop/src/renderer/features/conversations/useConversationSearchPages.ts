import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { compareConversationSearchGroups, type ConversationSearchChoice, type ConversationSearchGroup, type ConversationSearchHit } from '@zeus/shared';
import type { ConversationApiClient } from './conversationApiClient.js';
import { ZeusApiError } from '../../transport/localApiTransport.js';

type Group = ConversationSearchGroup<ConversationSearchChoice>;
type Page = { groups: Group[]; messages: ConversationSearchHit[]; nextCursor: string | null };
type Results = Page & { key: string; busy: boolean; errors: string[] };

/** 各项目独立续查。扫描中的页替换临时命中，用户翻页才追加已完成的结果。 */
export function useConversationSearchPages(options: {
  open: boolean;
  projectIdsKey: string;
  query: string;
  conversationId?: string;
  revision: number;
  search?: ConversationApiClient['searchConversationPage'];
  release?: ConversationApiClient['releaseConversationSearch'];
}) {
  const { open, projectIdsKey, query, conversationId, revision, search, release } = options;
  const identity = JSON.stringify([projectIdsKey, query, conversationId]);
  const key = JSON.stringify([identity, revision]);
  const [result, setResult] = useState<Results | null>(null);
  const timing = useRef<{ key: string; start: number; first: boolean; complete: boolean } | null>(null);
  const requestMore = useRef<(() => void) | null>(null);
  // 重新打开结果时重新读取权限和正文，同时恢复已经翻过的页数。
  const depth = useRef({ identity, pages: 1 });

  useEffect(() => {
    if (!open || !query || !search) return;
    timing.current = { key, start: performance.now(), first: false, complete: false };
    const controller = new AbortController();
    const ids: string[] = JSON.parse(projectIdsKey);
    const pages = new Map<string, Page>();
    const cursors = new Map<string, string>();
    const errors: string[] = [];
    let running = false;
    if (depth.current.identity !== identity) depth.current = { identity, pages: 1 };

    function publish() {
      if (controller.signal.aborted) return;
      const projectPages = [...pages.values()];
      let groups = projectPages.flatMap((page) => page.groups).sort(compareConversationSearchGroups);
      // 有下一页的项目只保证已返回范围内的排序，跨项目展示共同确定的有序前缀。
      if (!running) {
        const boundary = projectPages.flatMap((page) => (page.nextCursor ? page.groups.slice(-1) : [])).sort(compareConversationSearchGroups)[0];
        if (boundary) groups = groups.filter((group) => compareConversationSearchGroups(group, boundary) <= 0);
      }
      setResult({
        key,
        groups,
        messages: projectPages.flatMap((page) => page.messages),
        nextCursor: projectPages.find((page) => page.nextCursor)?.nextCursor ?? null,
        busy: running,
        errors: [...errors],
      });
    }

    async function loadPages(count: number) {
      if (running || controller.signal.aborted) return;
      running = true;
      publish();
      const pending = ids.filter((id) => !pages.has(id) || pages.get(id)?.nextCursor);
      let position = 0;
      async function readProjectPages(projectId: string, pageCount: number) {
        for (let n = 0; n < pageCount && !controller.signal.aborted; n++) {
          const previous = pages.get(projectId);
          let cursor = previous?.nextCursor ?? undefined;
          for (;;) {
            const page = await search!(projectId, query, { view: conversationId ? 'messages' : 'groups', conversationId, cursor, signal: controller.signal });
            const lease = page.continuation ?? page.nextCursor;
            if (controller.signal.aborted) {
              if (lease) void release?.(projectId, lease).catch(() => undefined);
              return;
            }
            if (lease) cursors.set(projectId, lease);
            else cursors.delete(projectId);
            pages.set(projectId, {
              groups: [...(previous?.groups ?? []), ...page.groups],
              messages: [...(previous?.messages ?? []), ...page.messages],
              nextCursor: page.nextCursor,
            });
            publish();
            if (page.complete && page.nextCursor && !page.groups.length && !page.messages.length) {
              cursor = page.nextCursor;
              continue;
            }
            if (page.complete) break;
            if (!page.continuation) throw new Error('ZEUS_SEARCH_INCOMPLETE');
            cursor = page.continuation;
          }
          if (!pages.get(projectId)?.nextCursor) break;
        }
      }
      async function readProject() {
        while (position < pending.length && !controller.signal.aborted) {
          const projectId = pending[position++]!;
          try {
            try {
              await readProjectPages(projectId, count);
            } catch (error) {
              if (!(error instanceof ZeusApiError && error.status === 410) || controller.signal.aborted) throw error;
              // 离开过久后游标会释放；用相同条件重读到原页，避免漏掉中间的匹配项。
              pages.delete(projectId);
              await readProjectPages(projectId, depth.current.pages);
            }
          } catch (error) {
            if (!controller.signal.aborted) {
              if (error instanceof ZeusApiError && [403, 404, 410].includes(error.status)) pages.delete(projectId);
              errors.push(projectId);
            }
          }
        }
      }
      // 限制同时读取的项目数，避免跨项目搜索挤占发送消息的本地连接。
      await Promise.all(Array.from({ length: Math.min(pending.length, 3) }, readProject));
      running = false;
      publish();
    }
    const timer = window.setTimeout(() => void loadPages(depth.current.pages), conversationId ? 0 : 180);
    requestMore.current = () => {
      if (running) return;
      depth.current.pages++;
      void loadPages(1);
    };
    return () => {
      controller.abort();
      for (const [projectId, cursor] of cursors) void release?.(projectId, cursor).catch(() => undefined);
      window.clearTimeout(timer);
      requestMore.current = null;
      setResult(null);
    };
  }, [open, identity, key, projectIdsKey, query, conversationId, search, release]);

  const current = result?.key === key ? result : null;
  // 从输入更新计时到结果提交给界面，包括防抖和跨项目续查。性能记录不携带搜索词或消息。
  useLayoutEffect(() => {
    const sample = timing.current;
    if (!open || !sample || sample.key !== key || !current) return;
    const { start } = sample;
    function record(phase: 'first' | 'complete') {
      const name = 'zeus.search.' + (conversationId ? 'messages.' : 'groups.') + phase;
      performance.clearMeasures(name);
      performance.measure(name, { start });
    }
    if (!sample.first && (current.groups.length || current.messages.length)) {
      sample.first = true;
      record('first');
    }
    if (!sample.complete && !current.busy && !current.errors.length) {
      sample.complete = true;
      record('complete');
    }
  }, [open, key, conversationId, current]);
  return { current, loading: Boolean(open && search && query && (!current || current.busy)), more: () => requestMore.current?.() };
}

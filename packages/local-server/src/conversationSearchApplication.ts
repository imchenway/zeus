import { randomUUID } from 'node:crypto';
import { setImmediate as yieldToServer } from 'node:timers/promises';
import {
  compareConversationSearchGroups,
  compareConversationSearchRank,
  matchConversationSearch,
  prepareConversationSearch,
  type ConversationSearchChoice,
  type ConversationSearchGroup,
  type ConversationSearchPage,
  type ConversationSearchIndexHit,
} from '@zeus/shared';
import type { ConversationMessageSearchIndex } from '@zeus/storage';
import type { ConversationChoiceQueryApplication } from './conversationChoiceQueryApplication.js';

type Choice = ConversationSearchChoice;
type RankedHit = ConversationSearchIndexHit;
type Group = Omit<ConversationSearchGroup<Choice>, 'preview'> & { preview: RankedHit[] };

export interface ConversationSearchRequest {
  projectId: string;
  query: string;
  view: 'groups' | 'messages' | 'ids';
  conversationId?: string;
}

interface SearchSession {
  id: string;
  request: ConversationSearchRequest;
  scope: Map<string, { conversation: Choice; taskTitle: string }>;
  groups: Map<string, Group>;
  seen: Map<string, Set<string>>;
  hits: RankedHit[];
  controller: AbortController;
  iterator: ReturnType<ConversationMessageSearchIndex['search']>;
  orderedGroups?: Group[];
  complete: boolean;
  advancing?: Promise<void>;
  expiry?: NodeJS.Timeout;
  failure?: Error;
}

const pageSize = 40;
// 一个请求推进多批读取；客户端停止续取时，及时释放 SQLite 快照和临时结果。
const scanTimeSliceMs = 60;
const idleScanLifetimeMs = 15_000;
const pageLifetimeMs = 5 * 60_000;

function compareHits(left: RankedHit, right: RankedHit): number {
  return compareConversationSearchRank(left.rank, right.rank) || Date.parse(right.createdAt) - Date.parse(left.createdAt) || left.id.localeCompare(right.id);
}

/** 同等相关的第二条优先来自另一轮。每组只保留摘要所需的两个命中。 */
function selectPreview(hits: RankedHit[]): RankedHit[] {
  hits.sort(compareHits);
  if (hits.length <= 2) return hits;
  const [best, second, third] = hits;
  if ((best.turnId ?? best.id) === (second.turnId ?? second.id) && (best.turnId ?? best.id) !== (third.turnId ?? third.id) && compareConversationSearchRank(second.rank, third.rank) === 0) return [best, third];
  return [best, second];
}

/** 项目可见范围由会话目录拥有，全文候选与分批扫描由存储层拥有。 */
export class ConversationSearchApplication {
  private readonly sessions = new Map<string, SearchSession>();

  constructor(
    private readonly directory: ConversationChoiceQueryApplication,
    private readonly index: ConversationMessageSearchIndex,
  ) {}

  async close(): Promise<void> {
    await Promise.all([...this.sessions.values()].map((session) => this.release(session)));
    await this.index.close();
  }

  /** 旧客户端仍取得全部命中的正文会话身份。 */
  async ids(projectId: string, query: string, signal: AbortSignal) {
    const session = this.create({ projectId, query, view: 'ids' });
    const onAbort = () => session.controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      while (!session.complete) {
        signal.throwIfAborted();
        await this.advance(session);
      }
      signal.throwIfAborted();
      const visible = this.directory.searchChoices(projectId, [...session.seen.keys()]);
      return { conversationIds: [...session.seen.keys()].filter((id) => visible.has(id)), skipped: false };
    } finally {
      signal.removeEventListener('abort', onAbort);
      await this.release(session);
    }
  }

  async page(request: ConversationSearchRequest, cursor: string | undefined, signal: AbortSignal): Promise<ConversationSearchPage<Choice>> {
    const [id, offsetPart] = cursor?.split('.') ?? [];
    const offset = offsetPart === undefined ? 0 : Number(offsetPart);
    let session: SearchSession;
    if (cursor !== undefined) {
      const found = this.sessions.get(id);
      if (
        !found ||
        found.request.projectId !== request.projectId ||
        found.request.query !== request.query ||
        found.request.view !== request.view ||
        found.request.conversationId !== request.conversationId ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        (offset !== 0 && !found.complete) ||
        cursor !== (offset ? id + '.' + offset : id)
      ) {
        throw Object.assign(new Error('搜索结果已过期，请重新搜索。'), { code: 'ZEUS_SEARCH_CURSOR_EXPIRED', statusCode: 410 });
      }
      session = found;
    } else {
      session = this.create(request);
    }
    clearTimeout(session.expiry);
    const onAbort = () => session.controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      signal.throwIfAborted();
      if (!session.complete) await this.waitForPage(session);
      signal.throwIfAborted();
      session.controller.signal.throwIfAborted();
      const response: ConversationSearchPage<Choice> = { complete: session.complete, continuation: session.complete ? null : session.id, nextCursor: null, groups: [], messages: [] };
      let total: number;
      if (request.view === 'messages') {
        if (!request.conversationId || !this.directory.searchConversationVisible(request.projectId, request.conversationId)) {
          throw Object.assign(new Error('会话不存在。'), { code: 'ZEUS_CONVERSATION_NOT_FOUND', statusCode: 404 });
        }
        if (!session.complete) session.hits.sort(compareHits);
        total = session.hits.length;
        response.messages = session.hits.slice(offset, offset + pageSize);
      } else {
        const groups = session.orderedGroups ?? [...session.groups.values()].sort(compareConversationSearchGroups);
        total = groups.length;
        const page = groups.slice(offset, offset + pageSize);
        const visible = this.directory.searchChoices(
          request.projectId,
          page.map(({ conversation }) => conversation.id),
        );
        response.groups = page.filter(({ conversation }) => visible.has(conversation.id));
      }
      if (session.complete && offset + pageSize < total) response.nextCursor = session.id + '.' + (offset + pageSize);
      if (session.complete && !response.nextCursor) await this.release(session);
      else
        session.expiry = setTimeout(
          () => {
            void this.release(session);
          },
          session.complete ? pageLifetimeMs : idleScanLifetimeMs,
        ).unref();
      return response;
    } catch (error) {
      await this.release(session);
      throw error;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  private create(request: ConversationSearchRequest): SearchSession {
    const scope = this.directory.searchChoices(request.projectId, request.conversationId ? [request.conversationId] : undefined);
    if (request.conversationId && !scope.has(request.conversationId)) throw Object.assign(new Error('会话不存在。'), { code: 'ZEUS_CONVERSATION_NOT_FOUND', statusCode: 404 });
    const controller = new AbortController();
    const session: SearchSession = {
      id: randomUUID(),
      request,
      scope,
      groups: new Map(),
      seen: new Map(),
      hits: [],
      controller,
      iterator: this.index.search([...scope.keys()], request.query, controller.signal),
      complete: false,
    };
    if (request.view === 'groups') {
      const prepared = prepareConversationSearch(request.query);
      for (const [id, item] of scope) {
        const { conversation, taskTitle } = item;
        const matches = [matchConversationSearch(conversation.title, prepared, true), matchConversationSearch(conversation.summary ?? '', prepared), matchConversationSearch(taskTitle, prepared)];
        const best = matches.filter((match) => match !== null).sort(compareConversationSearchRank)[0];
        if (best) session.groups.set(id, { ...item, hitCount: 0, preview: [], rank: { tier: best.tier, span: best.span }, matchedAt: conversation.updatedAt });
      }
    }
    this.sessions.set(session.id, session);
    return session;
  }

  /** 关闭弹窗或换词立即释放已分配的查询快照。 */
  async cancel(projectId: string, cursor: string): Promise<void> {
    const session = this.sessions.get(cursor.split('.')[0]);
    if (session?.request.projectId === projectId) await this.release(session);
  }

  /** 慢查询允许先返回标题结果，续取复用同一笔仍在执行的读取。 */
  private async waitForPage(session: SearchSession) {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.advance(session),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, scanTimeSliceMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private advance(session: SearchSession): Promise<void> {
    if (session.failure) throw session.failure;
    if (!session.advancing) {
      session.advancing = this.readBatches(session)
        .catch((error: Error) => {
          session.failure = error;
          throw error;
        })
        .finally(() => {
          session.advancing = undefined;
        });
    }
    return session.advancing;
  }

  private async readBatches(session: SearchSession): Promise<void> {
    const deadline = performance.now() + scanTimeSliceMs;
    do {
      session.controller.signal.throwIfAborted();
      const batch = await session.iterator.next();
      if (batch.done) {
        if (session.request.view === 'groups') await this.sortCompletedGroups(session);
        session.hits.sort(compareHits);
        session.complete = true;
        if (session.request.view !== 'ids') session.seen.clear();
        session.scope.clear();
        return;
      }
      for (const hit of batch.value) {
        const item = session.scope.get(hit.conversationId);
        if (!item) continue;
        let seen = session.seen.get(hit.conversationId);
        if (seen?.has(hit.id) || (session.request.view === 'ids' && seen)) continue;
        if (!seen) {
          seen = new Set();
          session.seen.set(hit.conversationId, seen);
        }
        seen.add(hit.id);
        if (session.request.view === 'ids') continue;
        if (session.request.view === 'messages') {
          session.hits.push(hit);
          continue;
        }
        const group = session.groups.get(hit.conversationId) ?? { ...item, rank: hit.rank, matchedAt: hit.createdAt, hitCount: 0, preview: [] };
        group.hitCount++;
        group.preview = selectPreview([...group.preview, hit]);
        const best = group.preview[0];
        if (compareConversationSearchRank(best.rank, group.rank) <= 0) {
          group.rank = best.rank;
          group.matchedAt = best.createdAt;
        }
        session.groups.set(hit.conversationId, group);
      }
    } while (performance.now() < deadline);
  }

  /** 临时页先用目录更新时间。最终仅为以元数据参与排名的会话读取真实活动时间。 */
  private async sortCompletedGroups(session: SearchSession): Promise<void> {
    const groups = [...session.groups.values()];
    const metadataIds = groups.filter((group) => !group.preview.length || compareConversationSearchRank(group.rank, group.preview[0].rank) < 0).map((group) => group.conversation.id);
    const batchSize = 64;
    for (let offset = 0; offset < metadataIds.length; offset += batchSize) {
      if (offset) await yieldToServer();
      session.controller.signal.throwIfAborted();
      for (const [id, activity] of this.directory.searchActivityTimes(metadataIds.slice(offset, offset + batchSize))) {
        const group = session.groups.get(id)!;
        group.matchedAt = activity;
        group.conversation.activityAt = activity;
      }
    }
    session.orderedGroups = groups.sort(compareConversationSearchGroups);
  }

  private async release(session: SearchSession): Promise<void> {
    clearTimeout(session.expiry);
    if (!this.sessions.delete(session.id)) return;
    session.controller.abort();
    await session.iterator.return(undefined);
  }
}

import { setImmediate as yieldToCore } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { prepareConversationSearch, type ConversationSearchIndexHit } from '@zeus/shared';
import { scanSearchDocuments, searchHits } from './conversationSearchPages.js';
import type { ConversationSearchWorkerRequest } from './conversationSearchWorker.js';
import type { ZeusDatabasePort } from './databasePort.js';
import type { ProjectionDatabaseRuntimeManager } from './projectionDatabaseRuntime.js';

/** 每个工作线程只承担一条查询或后台回填，SQLite 分词和正文读取不会阻塞 Core 事件循环。 */
class SearchWorker {
  private readonly thread: Worker;
  private failure: Error | undefined;
  private terminating?: Promise<number>;
  private nextId = 0;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();

  constructor(databasePath: string) {
    this.thread = new Worker(new URL('./conversationSearchWorker.js', import.meta.url), { workerData: { databasePath } });
    this.thread.on('message', (message: { id: number; value?: unknown; error?: string }) => {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) pending?.reject(new Error(message.error));
      else pending?.resolve(message.value);
    });
    this.thread.on('error', (error: Error) => this.fail(error));
    this.thread.on('exit', () => this.fail(new Error('会话搜索线程已关闭。')));
  }

  request<T>(message: ConversationSearchWorkerRequest): Promise<T> {
    if (this.failure || this.terminating) return Promise.reject(this.failure ?? new Error('会话搜索已关闭。'));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve: (result) => resolve(result as T), reject });
      this.thread.postMessage({ id, request: message });
    });
  }

  async releaseIndex(): Promise<void> {
    if (this.terminating) {
      await this.terminating;
      return;
    }
    try {
      await this.request({ kind: 'releaseIndex' });
    } catch {
      await this.close();
    }
  }

  close() {
    return (this.terminating ??= this.thread.terminate());
  }

  private fail(error: Error) {
    this.failure = error;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}

/** 后台维护持久正文索引，查询以独立的只读快照合并索引命中与未回填的事实。 */
export class ConversationMessageSearchIndex {
  private readonly readers = new Set<SearchWorker>();
  private writer?: SearchWorker;
  private timer?: NodeJS.Timeout;
  private closed = false;
  private started = false;
  private turn = 0;
  private failureReported = false;

  constructor(
    private readonly db: ZeusDatabasePort,
    private readonly projections: ProjectionDatabaseRuntimeManager,
  ) {}

  /** 已有数据库只在后台开始有限批次回填，启动与搜索无需等待。 */
  start(): void {
    if (this.closed || this.started) return;
    this.started = true;
    this.schedule(0);
  }

  /** 结束旧查询时同时关闭 SQLite 读事务，长期分页不会遗留 WAL 快照。 */
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    const workers = [...this.readers];
    if (this.writer) workers.push(this.writer);
    this.readers.clear();
    this.writer = undefined;
    await Promise.allSettled(workers.map((worker) => worker.close()));
  }

  /** 每次只交给业务层一批命中摘要。迭代完成表示原始范围已全部覆盖。 */
  async *search(conversationIds: readonly string[], query: string, signal?: AbortSignal): AsyncGenerator<ConversationSearchIndexHit[]> {
    if (!conversationIds.length) return;
    signal?.throwIfAborted();
    if (!this.started) {
      // 只读验证副本须始终使用经过文件身份校验的原连接，且没有可写派生库。
      const scope = JSON.stringify(conversationIds);
      const search = prepareConversationSearch(query);
      for (const source of ['history', 'legacy', 'item'] as const) {
        if (source === 'item' && !this.db.get("SELECT 1 FROM sqlite_schema WHERE name='conversation_items' AND type='table'")) continue;
        for (const page of scanSearchDocuments(this.db, source, scope, { after: 0, through: Number.MAX_SAFE_INTEGER })) {
          signal?.throwIfAborted();
          yield searchHits(page, search);
          await yieldToCore();
        }
      }
      return;
    }
    const worker = this.openWorker();
    this.readers.add(worker);
    const cancel = () => {
      void worker.close();
    };
    signal?.addEventListener('abort', cancel, { once: true });
    let unregister: (() => void) | undefined;
    try {
      unregister = await this.projections.openMessageSearchReader(
        (indexPath) => worker.request({ kind: 'search', indexPath, conversationIds, query }),
        () => worker.releaseIndex(),
      );
      while (!this.closed) {
        signal?.throwIfAborted();
        // 继续使用既有 Core 可读保护；故障态禁读时也终止已打开的后台查询。
        this.db.get('SELECT 1');
        const page = await worker.request<IteratorResult<ConversationSearchIndexHit[]>>({ kind: 'next' });
        if (page.done) return;
        yield page.value;
      }
      throw new Error('会话搜索已关闭。');
    } finally {
      signal?.removeEventListener('abort', cancel);
      await worker.close();
      this.readers.delete(worker);
      unregister?.();
    }
  }

  private openWorker() {
    if (this.closed) throw new Error('会话搜索已关闭。');
    const path = this.db.select<{ name: string; file: string }>('PRAGMA database_list').find((row) => row.name === 'main')?.file;
    if (!path) throw new Error('无法定位会话消息的 SQLite 数据库。');
    return new SearchWorker(path);
  }

  private schedule(delay: number) {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.fillNext();
    }, delay);
    this.timer.unref();
  }

  private async fillNext(): Promise<void> {
    let delay = 1_000;
    try {
      const worked = await this.projections.withMessageSearchIndex((indexPath) => {
        if (!indexPath || this.closed) return Promise.resolve(false);
        this.writer ??= this.openWorker();
        // 两种来源及历史/增量轮换优先级，持续写消息也能推进旧项目。
        const turn = this.turn++;
        return this.writer.request<boolean>({
          kind: 'backfill',
          indexPath,
          firstSource: turn % 2 ? 'legacy' : 'history',
          changesFirst: turn % 4 < 2,
        });
      });
      if (worked) delay = 0;
      this.failureReported = false;
    } catch (error) {
      if (!this.closed && !this.failureReported) console.error('会话全文索引回填暂缓，搜索将补查正文。', error);
      this.failureReported = true;
      const writer = this.writer;
      this.writer = undefined;
      if (writer) await writer.close();
      delay = 10_000;
    } finally {
      if (!this.closed) this.schedule(delay);
    }
  }
}

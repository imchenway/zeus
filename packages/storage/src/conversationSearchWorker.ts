import { statSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { conversationSearchIndexTerms, prepareConversationSearch, type ConversationSearchIndexHit } from '@zeus/shared/dist/conversationSearch.js';
import type { ConversationSearchSource } from './conversationSearchDocuments.js';
import { conversationSearchBlockSize } from './conversationSearchSchema.js';
import { conversationSearchTables as tables, searchDocuments, scanSearchDocuments, searchHits, type SearchSourceRow as SourceRow, type SearchRowRange as Range } from './conversationSearchPages.js';
type IndexedSource = Exclude<ConversationSearchSource, 'item'>;
const sources = ['history', 'legacy'] as const;
type Progress = { source: IndexedSource; through_rowid: number; revision: number };
export type ConversationSearchWorkerRequest =
  { kind: 'backfill'; indexPath: string; firstSource: IndexedSource; changesFirst: boolean } | { kind: 'search'; indexPath: string | null; conversationIds: readonly string[]; query: string } | { kind: 'next' | 'releaseIndex' };

const databasePath: string = workerData.databasePath;
const source = new DatabaseSync(databasePath, { readOnly: true });
// 数据库恢复或离线候选晋升后路径可以相同，新文件的物理行与旧 FTS 身份需要重新对齐。
const sourceFile = statSync(databasePath, { bigint: true });
const sourceFileIdentity = [sourceFile.dev, sourceFile.ino, sourceFile.birthtimeNs].join(':');
const sourceReader = {
  select<T>(sql: string, params: SQLInputValue[] = []) {
    return source.prepare(sql).all(...params) as unknown as T[];
  },
  get<T>(sql: string, params: SQLInputValue[] = []) {
    return source.prepare(sql).get(...params) as T | undefined;
  },
};
const port = parentPort!;
let pages: Generator<ConversationSearchIndexHit[]> | undefined;
let readIndex: DatabaseSync | undefined;
let searchScope = '';
let prepared: ReturnType<typeof prepareConversationSearch>;

function blockRange(block: number): Range {
  return { after: block * conversationSearchBlockSize, through: (block + 1) * conversationSearchBlockSize };
}

/** 来源表和物理行共同定位 FTS 行，两个表都能用整数区间删除。 */
function ftsRowId(sourceName: IndexedSource, rowId: number) {
  return rowId * 2 + (sourceName === 'legacy' ? 1 : 0);
}

function backfill(request: Extract<ConversationSearchWorkerRequest, { kind: 'backfill' }>): boolean {
  const index = new DatabaseSync(request.indexPath);
  try {
    index.exec('BEGIN IMMEDIATE');
    source.exec('BEGIN');
    if (index.prepare('SELECT message_search_source_file FROM projection_metadata WHERE singleton=1').get()?.message_search_source_file !== sourceFileIdentity) {
      index.exec(`INSERT INTO conversation_message_search_fts(conversation_message_search_fts) VALUES ('delete-all');
        DELETE FROM conversation_message_search_owners;
        UPDATE conversation_message_search_progress SET through_rowid = 0, revision = 0`);
      index.prepare('UPDATE projection_metadata SET message_search_source_file=? WHERE singleton=1').run(sourceFileIdentity);
      index.exec('COMMIT');
      return true;
    }
    const progress = index.prepare('SELECT * FROM conversation_message_search_progress').all() as unknown as Progress[];
    progress.sort((a, b) => Number(b.source === request.firstSource) - Number(a.source === request.firstSource));
    for (const changes of [request.changesFirst, !request.changesFirst]) {
      for (const cursor of progress) {
        const table = tables[cursor.source];
        let range: Range;
        let revision = cursor.revision;
        if (changes) {
          const dirty = sourceReader.get<{ block: number; revision: number }>('SELECT block, revision FROM conversation_search_changes WHERE source = ? AND revision > ? ORDER BY revision LIMIT 1', [cursor.source, cursor.revision]);
          if (!dirty) continue;
          range = blockRange(dirty.block);
          revision = dirty.revision;
        } else {
          const next = sourceReader.get<{ rowid: number }>(`SELECT rowid FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 1`, [cursor.through_rowid]);
          if (!next) continue;
          range = blockRange(Math.floor((next.rowid - 1) / conversationSearchBlockSize));
        }
        const keyStart = ftsRowId(cursor.source, range.after + 1);
        const keyEnd = ftsRowId(cursor.source, range.through);
        const obsolete = index.prepare('SELECT fts_rowid FROM conversation_message_search_owners WHERE fts_rowid BETWEEN ? AND ? AND fts_rowid % 2 = ?').all(keyStart, keyEnd, keyStart % 2);
        const remove = index.prepare('DELETE FROM conversation_message_search_fts WHERE rowid = ?');
        for (const row of obsolete) remove.run(row.fts_rowid);
        index.prepare('DELETE FROM conversation_message_search_owners WHERE fts_rowid BETWEEN ? AND ? AND fts_rowid % 2 = ?').run(keyStart, keyEnd, keyStart % 2);
        const rows = sourceReader.select<SourceRow>(`SELECT rowid AS rowId, conversation_id AS conversationId FROM ${table} WHERE rowid > ? AND rowid <= ?`, [range.after, range.through]);
        const insertOwner = index.prepare('INSERT INTO conversation_message_search_owners VALUES (?, ?)');
        const insertTerms = index.prepare('INSERT INTO conversation_message_search_fts(rowid,terms) VALUES (?, ?)');
        for (const doc of searchDocuments(sourceReader, cursor.source, rows)) {
          const id = ftsRowId(cursor.source, doc.rowId);
          insertOwner.run(id, doc.conversationId);
          insertTerms.run(id, conversationSearchIndexTerms(doc.text));
        }
        index.prepare('UPDATE conversation_message_search_progress SET through_rowid = ?, revision = ? WHERE source = ?').run(changes ? cursor.through_rowid : range.through, revision, cursor.source);
        index.exec('COMMIT');
        return true;
      }
    }
    return false;
  } finally {
    if (source.isTransaction) source.exec('ROLLBACK');
    index.close();
  }
}

/** 对长查询保留独立的读快照，FTS 游标按需取下一批并在数据库换代前释放。 */
function beginSearch(request: Extract<ConversationSearchWorkerRequest, { kind: 'search' }>): boolean {
  searchScope = JSON.stringify(request.conversationIds);
  prepared = prepareConversationSearch(request.query);
  let progress: Progress[] | undefined;
  if (request.indexPath) {
    try {
      readIndex = new DatabaseSync(request.indexPath, { readOnly: true });
      readIndex.exec('BEGIN');
      if (readIndex.prepare('SELECT message_search_source_file FROM projection_metadata WHERE singleton=1').get()?.message_search_source_file === sourceFileIdentity) {
        progress = readIndex.prepare('SELECT * FROM conversation_message_search_progress').all() as unknown as Progress[];
      } else {
        closeReadIndex();
      }
    } catch {
      closeReadIndex();
    }
  }
  // 索引快照先固定，因此之后已提交而尚未体现在这个索引里的变更均能从事实快照查出。
  source.exec('BEGIN');
  source.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get();
  pages = searchPages(progress);
  return Boolean(readIndex);
}

function closeReadIndex() {
  readIndex?.close();
  readIndex = undefined;
}

/** 一次 MATCH 流式读取整数身份。候选数再多也只在工作线程保留一批。 */
function* indexedCandidateBatches() {
  const statement = readIndex!.prepare(`SELECT owners.fts_rowid AS id, owners.conversation_id AS conversationId
    FROM conversation_message_search_fts CROSS JOIN conversation_message_search_owners AS owners
    ON owners.fts_rowid = conversation_message_search_fts.rowid
    WHERE conversation_message_search_fts MATCH ? AND owners.conversation_id IN (SELECT value FROM json_each(?))`);
  let batch: Array<SourceRow & { source: IndexedSource }> = [];
  for (const row of statement.iterate(prepared.fts, searchScope)) {
    const id = Number(row.id);
    batch.push({ source: id % 2 === 0 ? 'history' : 'legacy', conversationId: row.conversationId as string, rowId: Math.floor(id / 2) });
    if (batch.length === conversationSearchBlockSize) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}

function* searchPages(progress?: Progress[]): Generator<ConversationSearchIndexHit[]> {
  const through = { history: 0, legacy: 0 };
  const dirty = { history: new Set<number>(), legacy: new Set<number>() };
  for (const cursor of progress ?? []) {
    through[cursor.source] = cursor.through_rowid;
    const changed = sourceReader.select<{ block: number }>('SELECT block FROM conversation_search_changes WHERE source = ? AND revision > ? AND block * ? < ?', [
      cursor.source,
      cursor.revision,
      conversationSearchBlockSize,
      cursor.through_rowid,
    ]);
    dirty[cursor.source] = new Set(changed.map((row) => row.block));
  }
  if (readIndex) {
    const candidates = indexedCandidateBatches();
    try {
      for (;;) {
        let page: ReturnType<typeof candidates.next>;
        try {
          page = candidates.next();
        } catch {
          // 索引损坏时重新覆盖全部来源，业务层以消息身份合并此前已交付的批次。
          progress = undefined;
          break;
        }
        if (page.done) break;
        const batch: ConversationSearchIndexHit[] = [];
        for (const sourceName of sources) {
          const rows = page.value.filter(({ source, rowId }) => source === sourceName && rowId <= through[sourceName] && !dirty[sourceName].has(Math.floor((rowId - 1) / conversationSearchBlockSize)));
          batch.push(...searchHits(searchDocuments(sourceReader, sourceName, rows), prepared));
        }
        yield batch;
      }
    } finally {
      candidates.return(undefined);
      closeReadIndex();
    }
  }
  for (const sourceName of sources) {
    if (progress) {
      for (const block of dirty[sourceName]) {
        for (const rows of scanSearchDocuments(sourceReader, sourceName, searchScope, blockRange(block))) yield searchHits(rows, prepared);
      }
    }
    for (const rows of scanSearchDocuments(sourceReader, sourceName, searchScope, { after: progress ? through[sourceName] : 0, through: Number.MAX_SAFE_INTEGER })) {
      yield searchHits(rows, prepared);
    }
  }
  if (sourceReader.get("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='conversation_items'")) {
    for (const rows of scanSearchDocuments(sourceReader, 'item', searchScope, { after: 0, through: Number.MAX_SAFE_INTEGER })) yield searchHits(rows, prepared);
  }
}

function handle(request: ConversationSearchWorkerRequest) {
  switch (request.kind) {
    case 'backfill':
      return backfill(request);
    case 'search':
      return beginSearch(request);
    case 'releaseIndex':
      if (readIndex) {
        pages?.return(undefined);
        closeReadIndex();
        pages = searchPages();
      }
      return;
    case 'next': {
      const page = pages!.next();
      if (page.done) source.exec('ROLLBACK');
      return page;
    }
  }
}

port.on('message', ({ id, request }: { id: number; request: ConversationSearchWorkerRequest }) => {
  try {
    port.postMessage({ id, value: handle(request) });
  } catch (error) {
    port.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});

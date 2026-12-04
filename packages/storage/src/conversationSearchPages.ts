import { prepareConversationSearch, matchConversationSearch, conversationSearchSnippet, type ConversationSearchIndexHit } from '@zeus/shared/dist/conversationSearch.js';
import { searchDocuments, type ConversationSearchDocument, type SearchSourceRow, type ConversationSearchSource } from './conversationSearchDocuments.js';
import { conversationSearchBlockSize } from './conversationSearchSchema.js';
import type { ZeusDatabasePort } from './databasePort.js';

export const conversationSearchTables = { history: 'conversation_model_history', legacy: 'conversation_messages', item: 'conversation_items' } as const;
export type ConversationSearchReadPort = Pick<ZeusDatabasePort, 'select' | 'get'>;
export { searchDocuments, type SearchSourceRow } from './conversationSearchDocuments.js';
export type SearchRowRange = { after: number; through: number };

/** 批次以物理行作为进度，隐藏消息整批被过滤时也会交还进度和取消机会。 */
export function* scanSearchDocuments(sourceReader: ConversationSearchReadPort, sourceName: ConversationSearchSource, scope: string, range: SearchRowRange) {
  const query = `SELECT rowid AS rowId, conversation_id AS conversationId FROM ${conversationSearchTables[sourceName]} NOT INDEXED
    WHERE rowid > ? AND rowid <= ? AND conversation_id IN (SELECT value FROM json_each(?)) ORDER BY rowid LIMIT ?`;
  let after = range.after;
  while (after < range.through) {
    const rows = sourceReader.select<SearchSourceRow>(query, [after, range.through, scope, conversationSearchBlockSize]);
    if (!rows.length) break;
    yield searchDocuments(sourceReader, sourceName, rows);
    after = rows.at(-1)!.rowId;
  }
}

/** 逐条核对原文并截出命中附近的短文本，全文不会离开读取它的线程。 */
export function searchHits(documents: ConversationSearchDocument[], search: ReturnType<typeof prepareConversationSearch>): ConversationSearchIndexHit[] {
  const hits: ConversationSearchIndexHit[] = [];
  for (const { id, conversationId, role, turnId, occurredAt, text } of documents) {
    const match = matchConversationSearch(text, search);
    if (!match) continue;
    hits.push({ id, conversationId, role, turnId, createdAt: occurredAt, snippet: conversationSearchSnippet(text, match), terms: match.terms, rank: { tier: match.tier, span: match.span } });
  }
  return hits;
}

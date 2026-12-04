import { redactConversationPreviewText } from '@zeus/shared/dist/credentialTextRedaction.js';
import { modelHistoryDialogueTextSql, modelHistorySearchProviderItemSql, modelHistoryVisibleInTranscriptSql } from './conversationDialogueTextSql.js';
import type { ZeusDatabasePort } from './databasePort.js';

/** 搜索所支持的三类历史来源，旧条目只在本地库完成转换前存在。 */
export type ConversationSearchSource = 'history' | 'legacy' | 'item';

export type SearchSourceRow = { conversationId: string; rowId: number };

/** 同一条投影供首次回填、即时补查和全文候选复核共用。 */
export interface ConversationSearchDocument {
  id: string;
  conversationId: string;
  rowId: number;
  role: 'user' | 'assistant';
  text: string;
  turnId: string | null;
  occurredAt: string;
}

/** 有明确迁移目标的旧记录由正式历史负责，包括已删除或隐藏的目标。 */
function hasHistoryMapping(row: 'message' | 'item', sourceKind: 'conversation_message' | 'conversation_item') {
  return `EXISTS (SELECT 1 FROM conversation_migration_mappings AS mapping
    WHERE mapping.source_kind = '${sourceKind}' AND mapping.source_identity = ${row}.id
      AND mapping.target_kind = 'model_history' AND mapping.conversation_id = ${row}.conversation_id)`;
}

/** 每个候选同时核对会话与来源行，混合会话的一个批次只读取一次 SQLite。 */
export function searchDocuments(db: Pick<ZeusDatabasePort, 'select'>, source: ConversationSearchSource, rows: SearchSourceRow[]): ConversationSearchDocument[] {
  if (!rows.length) return [];
  const row = { history: 'conversation_model_history', legacy: 'message', item: 'item' }[source];
  const scope = `${row}.rowid = candidate.rowId AND ${row}.conversation_id = candidate.conversationId`;
  let sql: string;
  switch (source) {
    case 'history':
      sql = `SELECT id, conversation_id AS conversationId, conversation_model_history.rowid AS rowId, role, turn_id AS turnId,
          COALESCE((SELECT s.created_at FROM conversation_submissions AS s WHERE role = 'user' AND s.id = submission_id), confirmed_at) AS occurredAt,
          ${modelHistoryDialogueTextSql} AS text
        FROM candidates AS candidate CROSS JOIN conversation_model_history
        WHERE ${scope} AND role IN ('user', 'assistant') AND tool_pair_id IS NULL
          AND ${modelHistoryVisibleInTranscriptSql}
          AND CASE WHEN json_valid(content_json) THEN COALESCE(json_extract(content_json, '$.type'), '') <> 'tool_call' ELSE 1 END
          AND CASE WHEN json_valid(reasoning_source_json) THEN
            COALESCE(json_extract(reasoning_source_json, '$.readableSummary'), 0) = 0 OR json_extract(reasoning_source_json, '$.itemType') = 'plan'
          ELSE 1 END`;
      break;
    case 'legacy':
      sql = `SELECT message.id, message.conversation_id AS conversationId, message.rowid AS rowId, message.role, turn.id AS turnId,
          message.created_at AS occurredAt, message.content AS text
        FROM candidates AS candidate CROSS JOIN conversation_messages AS message
        LEFT JOIN conversation_turns AS turn ON turn.provider_thread_id = message.provider_thread_id
          AND turn.provider_turn_id = message.provider_turn_id AND turn.conversation_id = message.conversation_id
        WHERE ${scope} AND message.role IN ('user', 'assistant')
          AND NOT ${hasHistoryMapping('message', 'conversation_message')}
          AND NOT EXISTS (SELECT 1 FROM conversation_model_history AS h
            WHERE h.conversation_id = message.conversation_id AND h.turn_id = turn.id
              AND h.role = message.role AND message.provider_item_id = ${modelHistorySearchProviderItemSql('h')})
          AND NOT EXISTS (SELECT 1 FROM conversation_submissions AS s
            WHERE message.role = 'user' AND s.conversation_id = message.conversation_id AND s.client_message_id = message.client_message_id
              AND (CASE WHEN json_valid(s.input_json) THEN json_type(s.input_json, '$.internalOperation') END = 'true'
                OR EXISTS (SELECT 1 FROM conversation_model_history AS h
                  WHERE h.conversation_id = s.conversation_id AND h.sequence = s.model_history_sequence
                    AND h.role = 'user' AND h.submission_id = s.id)))`;
      break;
    case 'item':
      sql = `SELECT item.id, item.conversation_id AS conversationId, item.rowid AS rowId, CASE item.item_type WHEN 'userMessage' THEN 'user' ELSE 'assistant' END AS role,
          item.turn_id AS turnId, COALESCE(item.completed_at, item.updated_at) AS occurredAt, item.text_content AS text
        FROM candidates AS candidate CROSS JOIN conversation_items AS item
        WHERE ${scope} AND item.item_type IN ('userMessage', 'agentMessage')
          AND NOT ${hasHistoryMapping('item', 'conversation_item')}
          AND NOT EXISTS (SELECT 1 FROM conversation_messages AS m WHERE m.conversation_id = item.conversation_id
            AND m.provider_item_id = item.provider_item_id AND m.provider_thread_id = item.provider_thread_id)
          AND NOT EXISTS (SELECT 1 FROM conversation_model_history AS h
            WHERE h.conversation_id = item.conversation_id AND h.turn_id = item.turn_id
              AND (item.provider_item_id = ${modelHistorySearchProviderItemSql('h')}
                OR CASE WHEN json_valid(h.content_json) THEN json_extract(h.content_json, '$.legacySourceItemId') END = item.id))`;
      break;
  }
  const docs = db.select<ConversationSearchDocument>(
    `WITH candidates AS (SELECT json_extract(value, '$.rowId') AS rowId, json_extract(value, '$.conversationId') AS conversationId FROM json_each(?))
     ${sql}`,
    [JSON.stringify(rows)],
  );
  return docs
    .filter((doc) => typeof doc.text === 'string' && doc.text.trim())
    .map((doc) => ({
      ...doc,
      id: `${source}:${doc.id}`,
      text: redactConversationPreviewText(doc.text).text,
    }));
}

import { modelHistorySearchProviderItemSql } from './conversationDialogueTextSql.js';
import type { ZeusDatabasePort } from './databasePort.js';

/** 每个变更标记覆盖的来源行数，控制回填和更新单批的正文读取量。 */
export const conversationSearchBlockSize = 64;

/** 只在主库保存发生变更的区块与其最新序号，正文及索引仍各有唯一归属。 */
export function migrateConversationSearchChanges(db: ZeusDatabasePort): void {
  const migrationId = '20261204_001_conversation_search_changes';
  if (db.get('SELECT 1 FROM schema_migrations WHERE migration_id = ?', [migrationId])) return;
  db.execute(`
    CREATE TABLE conversation_search_changes (
      revision INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      block INTEGER NOT NULL,
      UNIQUE(source, block)
    );
    CREATE INDEX idx_conversation_search_changes_revision ON conversation_search_changes(source, revision);
    CREATE INDEX idx_conversation_search_submission_client ON conversation_submissions(conversation_id, client_message_id) WHERE client_message_id IS NOT NULL;
    CREATE INDEX idx_conversation_search_legacy_client ON conversation_messages(conversation_id, client_message_id) WHERE client_message_id IS NOT NULL;
    CREATE INDEX idx_conversation_search_history_submission ON conversation_model_history(submission_id) WHERE role = 'user' AND submission_id IS NOT NULL;
    CREATE INDEX idx_conversation_search_legacy_turn ON conversation_messages(provider_thread_id, provider_turn_id) WHERE provider_turn_id IS NOT NULL;
  `);
  // 旧库转换和维护作业也会直接写 SQL，事务内的标记覆盖这些写入者和回滚。
  function mark(source: 'legacy' | 'history', rows: string) {
    return `INSERT INTO conversation_search_changes(source, block)
      SELECT DISTINCT '${source}', (r - 1) / ${conversationSearchBlockSize} FROM (${rows}) WHERE r IS NOT NULL
      ON CONFLICT(source, block) DO UPDATE SET revision = excluded.revision;`;
  }
  function triggers(table: string, columns: string, statements: (row: 'OLD' | 'NEW') => string) {
    const oldRow = statements('OLD');
    const newRow = statements('NEW');
    for (const [suffix, event, body] of [
      ['insert', 'INSERT', newRow],
      ['update', 'UPDATE OF ' + columns, oldRow + newRow],
      ['delete', 'DELETE', oldRow],
    ]) {
      db.execute(`CREATE TRIGGER search_changed_${table}_${suffix} AFTER ${event} ON ${table} BEGIN ${body} END`);
    }
  }
  triggers('conversation_messages', 'id, conversation_id, role, content, client_message_id, provider_item_id, provider_thread_id, provider_turn_id', (row) =>
    mark('legacy', `SELECT ${row}.rowid AS r WHERE ${row}.role IN ('user', 'assistant')`),
  );
  triggers('conversation_model_history', 'id, conversation_id, sequence, role, content_json, reasoning_source_json, submission_id, turn_id, tool_pair_id', (row) => {
    return (
      mark('history', `SELECT ${row}.rowid AS r WHERE ${row}.role IN ('user', 'assistant')`) +
      mark(
        'legacy',
        `SELECT rowid AS r FROM conversation_messages WHERE conversation_id = ${row}.conversation_id
          AND provider_item_id = ${modelHistorySearchProviderItemSql(row)}
        UNION ALL SELECT rowid FROM conversation_messages WHERE conversation_id = ${row}.conversation_id
          AND client_message_id = (SELECT client_message_id FROM conversation_submissions WHERE id = ${row}.submission_id)`,
      )
    );
  });
  triggers(
    'conversation_submissions',
    'id, conversation_id, input_json, client_message_id, model_history_sequence',
    (row) =>
      mark('history', `SELECT rowid AS r FROM conversation_model_history WHERE role = 'user' AND submission_id = ${row}.id`) +
      mark('legacy', `SELECT rowid AS r FROM conversation_messages WHERE conversation_id = ${row}.conversation_id AND client_message_id = ${row}.client_message_id`),
  );
  triggers('conversation_migration_mappings', 'source_kind, source_identity, target_kind, conversation_id', (row) =>
    mark('legacy', `SELECT rowid AS r FROM conversation_messages WHERE ${row}.source_kind = 'conversation_message' AND ${row}.target_kind = 'model_history' AND id = ${row}.source_identity`),
  );
  triggers('conversation_turns', 'id, conversation_id, provider_thread_id, provider_turn_id', (row) =>
    mark('legacy', `SELECT rowid AS r FROM conversation_messages WHERE provider_thread_id = ${row}.provider_thread_id AND provider_turn_id = ${row}.provider_turn_id`),
  );
}

/** 可重建索引只保存去重的字词、消息归属和已处理的来源位置。 */
export const conversationSearchProjectionSchema = `
  CREATE TABLE conversation_message_search_owners (fts_rowid INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL);
  CREATE VIRTUAL TABLE conversation_message_search_fts USING fts5(terms, tokenize='ascii', content='', contentless_delete=1, detail=none);
  CREATE TABLE conversation_message_search_progress (
    source TEXT PRIMARY KEY, through_rowid INTEGER NOT NULL, revision INTEGER NOT NULL
  );
  INSERT INTO conversation_message_search_progress VALUES ('history', 0, 0), ('legacy', 0, 0);
`;

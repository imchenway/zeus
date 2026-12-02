import { createHash } from 'node:crypto';
import type { ZeusDatabasePort } from './databasePort.js';
import type { ConversationAgentKind, ConversationItemPhase, ConversationItemStatus, ConversationItemType, ZeusConversationItemRecord } from './conversationItemTypes.js';
import { ConversationTranscriptRepository, hashConversationTranscriptContent, providerEntryId, providerFacet } from './conversationTranscriptStore.js';

export const conversationProviderItemStoreGeneration = '2026-08-25-provider-item-ingestion-v2';

const schemaMigrationId = '20260821_020_provider_item_ingestion';
const completedPlanHistoryMigrationId = '20260823_021_completed_plan_history';
const maximumProjectionTextBytes = 64 * 1024;
const maximumProjectionPayloadBytes = 128 * 1024;
const compatibilitySnapshotItemIdPattern = /^item-\d+$/u;

/** Codex `thread/read` 兼容快照的 item-N 只在单个 turn 内唯一。 */
export function scopedSnapshotProviderItemId(providerTurnId: string, providerItemId: string): string {
  return compatibilitySnapshotItemIdPattern.test(providerItemId) ? `compat:${encodeURIComponent(providerTurnId)}:${providerItemId}` : providerItemId;
}

/**
 * 已落库的首个兼容快照条目继续沿用旧身份，避免升级时重写消息、模型历史和资源引用；
 * 只有同一原生 item-N 被另一轮复用时才创建 turn-scoped 身份。
 */
export function resolveSnapshotProviderItemId(providerTurnId: string, providerItemId: string, existingRaw?: Pick<ZeusConversationItemRecord, 'providerTurnId'>): string {
  if (!compatibilitySnapshotItemIdPattern.test(providerItemId) || !existingRaw || existingRaw.providerTurnId === providerTurnId) return providerItemId;
  return scopedSnapshotProviderItemId(providerTurnId, providerItemId);
}

type ProviderItemBaseInput = {
  conversationId: string;
  turnId: string;
  providerThreadId: string;
  providerTurnId: string;
  providerItemId: string;
  itemType: ConversationItemType;
  phase: ConversationItemPhase;
  payload: unknown;
  startedAt?: string | null;
  updatedAt: string;
  agentKind?: ConversationAgentKind;
  nativeItemId?: string;
};

interface ProviderItemRow {
  id: string;
  conversation_id: string;
  turn_id: string;
  provider_thread_id: string;
  provider_turn_id: string;
  provider_item_id: string;
  item_type: ConversationItemType;
  status: ConversationItemStatus;
  phase: ConversationItemPhase;
  text_projection: string;
  payload_projection_json: string;
  projection_truncated: number;
  started_at: string | null;
  completed_at: string | null;
  updated_at: string;
  agent_kind: ConversationAgentKind | null;
  native_item_id: string | null;
}

/**
 * Provider item 仅是摄取与幂等状态，不是 UI 读模型。
 * Renderer、项目/任务/归档和远程入口只能读取 Snapshot V2；Snapshot V2 可在活动轮次内
 * 把尚未进入确认历史的可见 item 转为有界、脱敏的首屏投影，禁止原样暴露本表。
 */
export function migrateConversationProviderItemStoreSchema(db: ZeusDatabasePort): void {
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_provider_item_states (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      provider_thread_id TEXT NOT NULL,
      provider_turn_id TEXT NOT NULL,
      provider_item_id TEXT NOT NULL,
      item_type TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('in_progress', 'completed', 'failed')),
      phase TEXT NOT NULL CHECK (phase IN ('prework', 'final_answer')),
      text_projection TEXT NOT NULL,
      payload_projection_json TEXT NOT NULL,
      projection_truncated INTEGER NOT NULL DEFAULT 0 CHECK (projection_truncated IN (0, 1)),
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL,
      agent_kind TEXT,
      native_item_id TEXT,
      structure_generation TEXT NOT NULL,
      UNIQUE(provider_thread_id, provider_item_id)
    )
  `);
  db.execute(`CREATE INDEX IF NOT EXISTS idx_provider_item_states_conversation ON conversation_provider_item_states(conversation_id, updated_at, id)`);
  db.execute(`CREATE INDEX IF NOT EXISTS idx_provider_item_states_active_turn ON conversation_provider_item_states(turn_id, updated_at DESC, id DESC) WHERE status = 'in_progress'`);
  db.execute(`CREATE INDEX IF NOT EXISTS idx_provider_item_states_turn_plan ON conversation_provider_item_states(turn_id, updated_at DESC, id DESC) WHERE item_type = 'plan' AND status = 'completed'`);
  db.execute(`INSERT OR IGNORE INTO schema_migrations (migration_id, description, checksum, applied_at) VALUES (?, ?, ?, ?)`, [
    schemaMigrationId,
    '建立 Provider item 摄取幂等状态并与 Snapshot V2 读模型解耦',
    `sha256:${createHash('sha256').update('provider-item-ingestion-state-v1').digest('hex')}`,
    new Date().toISOString(),
  ]);
}

/**
 * 早期 PLAN 完成事件只写入 Provider 摄取状态，确认实施后活动内存被清理，计划便会从历史正文消失。
 * 将每轮最终计划投影为普通模型历史产物，并同时补齐 turn.plan_json；序号只决定分页身份，Renderer
 * 仍按 confirmed_at 把计划放回原轮次的真实时间位置。
 */
export function migrateCompletedProviderPlansToConversationHistory(db: ZeusDatabasePort): void {
  if (db.get<{ present: number }>(`SELECT 1 AS present FROM schema_migrations WHERE migration_id = ?`, [completedPlanHistoryMigrationId])) return;
  const plans = db.select<{
    conversation_id: string;
    turn_id: string;
    provider_thread_id: string;
    provider_item_id: string;
    text_projection: string;
    updated_at: string;
    submission_id: string | null;
    segment_id: string | null;
  }>(
    `SELECT plan.conversation_id, plan.turn_id, plan.provider_thread_id, plan.provider_item_id,
            plan.text_projection, plan.updated_at, turn.client_submission_id AS submission_id,
            COALESCE(
              (SELECT segment.id
                 FROM conversation_runtime_segments AS segment
                WHERE segment.conversation_id = plan.conversation_id
                  AND segment.native_session_id = plan.provider_thread_id
                ORDER BY segment.created_at DESC, segment.id DESC
                LIMIT 1),
              (SELECT segment.id
                 FROM conversation_runtime_segments AS segment
                WHERE segment.conversation_id = plan.conversation_id
                ORDER BY segment.created_at DESC, segment.id DESC
                LIMIT 1)
            ) AS segment_id
       FROM conversation_provider_item_states AS plan
       JOIN conversation_turns AS turn ON turn.id = plan.turn_id
      WHERE plan.item_type = 'plan' AND plan.status = 'completed' AND trim(plan.text_projection) <> ''
        AND NOT EXISTS (
          SELECT 1
            FROM conversation_provider_item_states AS newer_plan
           WHERE newer_plan.turn_id = plan.turn_id
             AND newer_plan.item_type = 'plan'
             AND newer_plan.status = 'completed'
             AND trim(newer_plan.text_projection) <> ''
             AND (newer_plan.updated_at > plan.updated_at OR (newer_plan.updated_at = plan.updated_at AND newer_plan.id > plan.id))
        )
      ORDER BY plan.updated_at, plan.id`,
  );
  for (const plan of plans) {
    db.execute(
      `UPDATE conversation_turns
          SET plan_json = COALESCE(plan_json, ?), updated_at = MAX(updated_at, ?)
        WHERE id = ?`,
      [JSON.stringify({ explanation: plan.text_projection, steps: [] }), plan.updated_at, plan.turn_id],
    );
    if (!plan.segment_id) continue;
    const alreadyProjected = db.get<{ present: number }>(
      `SELECT 1 AS present
         FROM conversation_model_history
        WHERE conversation_id = ?
          AND json_valid(reasoning_source_json)
          AND json_extract(reasoning_source_json, '$.itemId') = ?
          AND json_extract(reasoning_source_json, '$.itemType') = 'plan'
        LIMIT 1`,
      [plan.conversation_id, plan.provider_item_id],
    );
    if (alreadyProjected) continue;
    const sequence = nextModelHistorySequence(db, plan.conversation_id);
    const id = `conversation_model_history_plan_${createHash('sha256').update(`${plan.provider_thread_id}\0${plan.provider_item_id}`).digest('hex').slice(0, 24)}`;
    db.execute(
      `INSERT OR IGNORE INTO conversation_model_history
       (id, conversation_id, sequence, turn_id, submission_id, segment_id, role, content_json,
        reasoning_source_json, tool_pair_id, capability_loss_json, confirmed_at)
       VALUES (?, ?, ?, ?, ?, ?, 'assistant', ?, ?, NULL, NULL, ?)`,
      [
        id,
        plan.conversation_id,
        sequence,
        plan.turn_id,
        plan.submission_id,
        plan.segment_id,
        JSON.stringify({ type: 'plan', text: plan.text_projection }),
        JSON.stringify({ provider: 'codex', itemId: plan.provider_item_id, itemType: 'plan', readableSummary: false }),
        plan.updated_at,
      ],
    );
  }
  db.execute(`INSERT INTO schema_migrations (migration_id, description, checksum, applied_at) VALUES (?, ?, ?, ?)`, [
    completedPlanHistoryMigrationId,
    '把已完成 PLAN 持久投影到原轮次模型历史',
    `sha256:${createHash('sha256').update('completed-provider-plan-to-model-history-v2').digest('hex')}`,
    new Date().toISOString(),
  ]);
}

function nextModelHistorySequence(db: ZeusDatabasePort, conversationId: string): number {
  db.execute(`INSERT OR IGNORE INTO conversation_sequence_counters (conversation_id) VALUES (?)`, [conversationId]);
  db.execute(`UPDATE conversation_sequence_counters SET model_history_sequence = model_history_sequence + 1 WHERE conversation_id = ?`, [conversationId]);
  return db.get<{ model_history_sequence: number }>(`SELECT model_history_sequence FROM conversation_sequence_counters WHERE conversation_id = ?`, [conversationId])!.model_history_sequence;
}

/**
 * Provider adapter 的有界摄取仓储。完整工具输出必须在完成事件中写入 ArtifactRef；
 * 这里仅保存流式预览和协议身份，避免重新制造第二套 UI 正文事实。
 */
export class ConversationProviderItemRepository {
  /** 会话显示身份与位置索引。 */
  private readonly transcript: ConversationTranscriptRepository;

  /** 绑定共享 SQLite，使活动内容与其显示位置共享事务。 */
  constructor(private readonly db: ZeusDatabasePort) {
    this.transcript = new ConversationTranscriptRepository(db);
  }

  appendDelta(input: ProviderItemBaseInput & { delta: string; status?: ConversationItemStatus }): ZeusConversationItemRecord {
    const existing = this.getByProvider(input.providerThreadId, input.providerItemId);
    assertProviderItemIdentity(existing, input);
    if (existing?.status === 'completed') return existing;
    return this.write({
      ...input,
      status: input.status ?? 'in_progress',
      textContent: `${existing?.textContent ?? ''}${input.delta}`,
      startedAt: existing?.startedAt ?? input.startedAt ?? null,
      completedAt: null,
    });
  }

  upsertProgress(input: ProviderItemBaseInput & { textContent: string; status?: ConversationItemStatus }): ZeusConversationItemRecord {
    const existing = this.getByProvider(input.providerThreadId, input.providerItemId);
    assertProviderItemIdentity(existing, input);
    if (existing?.status === 'completed') return existing;
    return this.write({
      ...input,
      status: input.status ?? 'in_progress',
      textContent: input.textContent,
      startedAt: existing?.startedAt ?? input.startedAt ?? null,
      completedAt: null,
    });
  }

  upsertCompleted(input: ProviderItemBaseInput & { textContent: string; completedAt: string | null; status?: ConversationItemStatus }): ZeusConversationItemRecord {
    const existing = this.getByProvider(input.providerThreadId, input.providerItemId);
    assertProviderItemIdentity(existing, input);
    if (existing?.status === 'completed' && existing.itemType === input.itemType) return existing;
    return this.write({ ...input, status: input.status ?? 'completed', textContent: input.textContent, startedAt: existing?.startedAt ?? input.startedAt ?? null });
  }

  replaceCompletedPiAgentMessage(input: { providerThreadId: string; providerItemId: string; textContent: string; updatedAt: string }): ZeusConversationItemRecord | undefined {
    const existing = this.getByProvider(input.providerThreadId, input.providerItemId);
    if (!existing || existing.itemType !== 'agentMessage' || existing.status !== 'completed' || existing.agentKind !== 'pi') return existing;
    return this.write({
      conversationId: existing.conversationId,
      turnId: existing.turnId,
      providerThreadId: existing.providerThreadId,
      providerTurnId: existing.providerTurnId,
      providerItemId: existing.providerItemId,
      itemType: existing.itemType,
      phase: 'final_answer',
      payload: parseProjectionJson(existing.payloadJson),
      textContent: input.textContent,
      status: existing.status,
      startedAt: existing.startedAt,
      completedAt: existing.completedAt,
      updatedAt: input.updatedAt,
      agentKind: existing.agentKind ?? undefined,
      nativeItemId: existing.nativeItemId ?? undefined,
    });
  }

  getByProvider(providerThreadId: string, providerItemId: string): ZeusConversationItemRecord | undefined {
    const row = this.db.get<ProviderItemRow>(`SELECT * FROM conversation_provider_item_states WHERE provider_thread_id = ? AND provider_item_id = ?`, [providerThreadId, providerItemId]);
    return row ? mapRow(row) : undefined;
  }

  getById(id: string): ZeusConversationItemRecord | undefined {
    const row = this.db.get<ProviderItemRow>(`SELECT * FROM conversation_provider_item_states WHERE id = ?`, [id]);
    return row ? mapRow(row) : undefined;
  }

  /** 在来源会话内解析显示身份，兼容同一产品会话的不同原生运行分段。 */
  getByConversationItemId(conversationId: string, itemId: string): ZeusConversationItemRecord | undefined {
    const row = this.db.get<ProviderItemRow>(`SELECT * FROM conversation_provider_item_states WHERE conversation_id = ? AND (id = ? OR provider_item_id = ?) ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`, [
      conversationId,
      itemId,
      itemId,
      itemId,
    ]);
    return row ? mapRow(row) : undefined;
  }

  listByConversation(conversationId: string): ZeusConversationItemRecord[] {
    return this.db.select<ProviderItemRow>(`SELECT * FROM conversation_provider_item_states WHERE conversation_id = ? ORDER BY updated_at, id`, [conversationId]).map(mapRow);
  }

  /** 读取本轮完整正文及实际收发时间，长回复从同一条已保存的消息取原文。 */
  listCompletedTextTimings(conversationId: string, turnId: string): { text: string; startedAt: string; completedAt: string }[] {
    return this.db.select(
      `SELECT COALESCE(CASE WHEN i.projection_truncated = 1 THEN
          (SELECT m.content FROM conversation_messages m WHERE m.conversation_id = i.conversation_id
             AND m.provider_thread_id = i.provider_thread_id AND m.provider_turn_id = i.provider_turn_id AND m.provider_item_id = i.provider_item_id LIMIT 1)
        END, i.text_projection) AS text, i.started_at AS startedAt, i.completed_at AS completedAt
       FROM conversation_provider_item_states i WHERE i.conversation_id = ? AND i.turn_id = ? AND i.item_type = 'agentMessage'
         AND i.status = 'completed' AND i.started_at IS NOT NULL AND i.completed_at > i.started_at`,
      [conversationId, turnId],
    );
  }

  /** 找出正文已摄取但未进入确认历史的已结束轮次，供 Provider 分页读取原文后补齐。 */
  listTurnsMissingMessageHistory(conversationId: string, providerThreadId: string): string[] {
    return this.db
      .select<{ provider_turn_id: string }>(
        `SELECT DISTINCT item.provider_turn_id
           FROM conversation_provider_item_states AS item
           JOIN conversation_turns AS turn ON turn.id = item.turn_id
          WHERE item.conversation_id = ? AND item.provider_thread_id = ?
            AND item.item_type = 'agentMessage' AND item.status = 'completed'
            AND turn.status IN ('completed', 'interrupted', 'failed')
            AND EXISTS (
              SELECT 1 FROM conversation_runtime_segments AS segment
               WHERE segment.conversation_id = item.conversation_id AND segment.native_session_id = item.provider_thread_id
            )
            AND NOT EXISTS (
              SELECT 1 FROM conversation_model_history AS history
               WHERE history.conversation_id = item.conversation_id AND history.turn_id = item.turn_id
                 AND history.role = 'assistant' AND json_valid(history.reasoning_source_json)
                 AND json_extract(history.reasoning_source_json, '$.itemId') = item.provider_item_id
                 AND json_extract(history.reasoning_source_json, '$.itemType') = 'agentMessage'
            )`,
        [conversationId, providerThreadId],
      )
      .map((row) => row.provider_turn_id);
  }

  /** 先限制扫描条数，再筛选资源候选，避免一页没有匹配时遍历余下全部历史。 */
  readResourceBackfillPage(afterId: string, includeLegacy: boolean, taskPushOnly = false): { endId: string; items: ZeusConversationItemRecord[] } | null {
    /** 主键不会随条目状态修改，已提交的扫描位置可在重启后继续使用。 */
    const endId = this.db.select<{ id: string }>(`SELECT id FROM conversation_provider_item_states WHERE id > ? ORDER BY id LIMIT 64`, [afterId]).at(-1)?.id;
    if (endId === undefined) return null;
    /** 首次回填包含仍绑定原生线程的旧附件，其余只补含资源引用的已完成条目。 */
    const items = this.db
      .select<ProviderItemRow>(
        `SELECT *
           FROM conversation_provider_item_states AS item
          WHERE item.id > ? AND item.id <= ? AND (
            (item.item_type = 'userMessage' AND (
              json_extract(item.payload_projection_json, '$.taskPushLayout.kind') = 'task_push'
              OR EXISTS (
                SELECT 1 FROM conversation_messages AS message
                 WHERE message.conversation_id = item.conversation_id AND message.provider_item_id = item.provider_item_id
                   AND json_extract(message.metadata_json, '$.taskPushLayout.kind') = 'task_push'
              )
            )) OR (? = 0 AND ((? = 1 AND EXISTS (
              SELECT 1 FROM conversations AS conversation
               WHERE conversation.id = item.conversation_id AND conversation.transport_kind = 'codex_native'
                 AND conversation.provider_thread_id IS NOT NULL AND conversation.provider_state NOT IN ('closed', 'failed') AND conversation.archived = 0
            )) OR (item.status = 'completed' AND (
              item.item_type IN ('imageView', 'imageGeneration')
              OR instr(item.payload_projection_json, 'Generated images are saved') > 0
              OR (item.phase = 'final_answer' AND instr(item.text_projection, '![') > 0)
              OR ((item.agent_kind = 'pi' OR item.item_type = 'agentMessage') AND (instr(item.text_projection, '](') > 0 OR instr(item.text_projection, '![') > 0))
            ))))
          )
          ORDER BY item.id`,
        [afterId, endId, taskPushOnly ? 1 : 0, includeLegacy ? 1 : 0],
      )
      .map(mapRow);
    return { endId, items };
  }

  getLatestCompletedPlanByTurn(turnId: string): ZeusConversationItemRecord | undefined {
    const row = this.db.get<ProviderItemRow>(
      `SELECT *
         FROM conversation_provider_item_states
        WHERE turn_id = ? AND item_type = 'plan' AND status = 'completed' AND trim(text_projection) <> ''
        ORDER BY updated_at DESC, id DESC
        LIMIT 1`,
      [turnId],
    );
    return row ? mapRow(row) : undefined;
  }

  listLatestCompletedPlansByTurns(turnIds: readonly string[]): ZeusConversationItemRecord[] {
    const uniqueTurnIds = [...new Set(turnIds)];
    if (uniqueTurnIds.length === 0) return [];
    const rows = this.db
      .select<ProviderItemRow>(
        `SELECT *
           FROM conversation_provider_item_states
          WHERE turn_id IN (${uniqueTurnIds.map(() => '?').join(', ')})
            AND item_type = 'plan' AND status = 'completed' AND trim(text_projection) <> ''
          ORDER BY turn_id, updated_at DESC, id DESC`,
        uniqueTurnIds,
      )
      .map(mapRow);
    const latest = new Map<string, ZeusConversationItemRecord>();
    for (const row of rows) if (!latest.has(row.turnId)) latest.set(row.turnId, row);
    return [...latest.values()];
  }

  private write(
    input: ProviderItemBaseInput & {
      textContent: string;
      status: ConversationItemStatus;
      startedAt: string | null;
      completedAt: string | null;
    },
  ): ZeusConversationItemRecord {
    return this.db.transaction(() => {
      assertItemInput(input);
      assertProviderItemIdentity(this.getByProvider(input.providerThreadId, input.providerItemId), input);
      const text = boundedUtf8(input.textContent, maximumProjectionTextBytes);
      const payload = boundedJsonProjection(input.payload, maximumProjectionPayloadBytes);
      const truncated = text.truncated || payload.truncated;
      const id = providerItemStateId(input.providerThreadId, input.providerItemId);
      this.db.execute(
        `INSERT INTO conversation_provider_item_states
       (id, conversation_id, turn_id, provider_thread_id, provider_turn_id, provider_item_id,
        item_type, status, phase, text_projection, payload_projection_json, projection_truncated,
        started_at, completed_at, updated_at, agent_kind, native_item_id, structure_generation)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_thread_id, provider_item_id) DO UPDATE SET
         conversation_id = excluded.conversation_id,
         turn_id = excluded.turn_id,
         provider_turn_id = excluded.provider_turn_id,
         item_type = excluded.item_type,
         status = excluded.status,
         phase = excluded.phase,
         text_projection = excluded.text_projection,
         payload_projection_json = excluded.payload_projection_json,
         projection_truncated = excluded.projection_truncated,
         started_at = COALESCE(conversation_provider_item_states.started_at, excluded.started_at),
         completed_at = excluded.completed_at,
         updated_at = excluded.updated_at,
         agent_kind = excluded.agent_kind,
         native_item_id = excluded.native_item_id,
         structure_generation = excluded.structure_generation`,
        [
          id,
          input.conversationId,
          input.turnId,
          input.providerThreadId,
          input.providerTurnId,
          input.providerItemId,
          input.itemType,
          input.status,
          input.phase,
          text.value,
          payload.value,
          truncated ? 1 : 0,
          input.startedAt,
          input.completedAt,
          input.updatedAt,
          input.agentKind ?? 'codex',
          input.nativeItemId ?? input.providerItemId,
          conversationProviderItemStoreGeneration,
        ],
      );
      const record = this.getByProvider(input.providerThreadId, input.providerItemId)!;
      this.registerTranscript(record);
      return record;
    });
  }

  /** 首次 Provider 可见项确定位置，后续进度和终态只更新来源修订。 */
  private registerTranscript(record: ZeusConversationItemRecord): void {
    const segmentId =
      this.db.get<{ id: string }>(
        `SELECT id FROM conversation_runtime_segments
          WHERE conversation_id = ? AND native_session_id = ?
          ORDER BY created_at DESC, id DESC LIMIT 1`,
        [record.conversationId, record.providerThreadId],
      )?.id ?? record.providerThreadId;
    const facet = providerFacet(record.itemType);
    const payload = parseProjectionJson(record.payloadJson);
    const payloadRecord = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
    const userMessage = record.itemType === 'userMessage';
    /** 仅使用当前线程的显式消息关联，避免跨线程同名条目借用输入身份。 */
    const userIdentities = userMessage
      ? this.db.select<{ client_message_id: string }>(
          `SELECT message.client_message_id FROM conversation_messages AS message
            WHERE message.conversation_id = ? AND message.provider_thread_id = ? AND message.provider_item_id = ? AND message.role = 'user' AND message.client_message_id IS NOT NULL
           UNION SELECT message.client_message_id FROM conversation_message_provider_aliases AS alias
            JOIN conversation_messages AS message ON message.id = alias.message_id AND message.conversation_id = alias.conversation_id
            WHERE alias.conversation_id = ? AND alias.provider_thread_id = ? AND alias.provider_item_id = ? AND message.role = 'user' AND message.client_message_id IS NOT NULL`,
          [record.conversationId, record.providerThreadId, record.providerItemId, record.conversationId, record.providerThreadId, record.providerItemId],
        )
      : [];
    if (userIdentities.length > 1) throw Object.assign(new Error(`Provider 回显关联到不同提交：${record.providerItemId}`), { code: 'ZEUS_CONVERSATION_TRANSCRIPT_IDENTITY_CONFLICT' });
    /** 与历史重建一致，单一显式关联才可采用本地输入身份。 */
    const clientMessageId = userIdentities[0]?.client_message_id ?? null;
    this.transcript.registerSource({
      conversationId: record.conversationId,
      sourceDomain: 'provider_item',
      sourceScope: record.providerThreadId,
      sourceId: record.providerItemId,
      facet,
      preferredEntryId: userMessage && clientMessageId ? `user-message:${clientMessageId}` : providerEntryId(segmentId, record.providerItemId, facet),
      kind: userMessage ? 'ordinary_input' : facet === 'tool_activity' ? 'tool_activity' : 'content',
      turnId: record.turnId,
      segmentId,
      displayStageId: typeof payloadRecord.stageId === 'string' && payloadRecord.stageId.trim() ? payloadRecord.stageId : null,
      startsStage: facet === 'reasoning_block',
      firstSeenAt: record.startedAt ?? record.updatedAt,
      orderingEvidence: 'provider',
      contentHash: hashConversationTranscriptContent([record.itemType, record.status, record.phase, record.textContent, record.payloadJson, record.completedAt]),
    });
  }
}

function assertProviderItemIdentity(existing: ZeusConversationItemRecord | undefined, input: Pick<ProviderItemBaseInput, 'conversationId' | 'turnId' | 'providerThreadId' | 'providerTurnId' | 'providerItemId'>): void {
  if (!existing) return;
  if (existing.conversationId === input.conversationId && existing.turnId === input.turnId && existing.providerTurnId === input.providerTurnId) return;
  throw Object.assign(new Error(`Provider item identity crossed turn boundary: ${input.providerThreadId}/${input.providerItemId}`), {
    code: 'ZEUS_PROVIDER_ITEM_IDENTITY_CONFLICT' as const,
  });
}

function assertItemInput(input: ProviderItemBaseInput & { status: ConversationItemStatus }): void {
  for (const [name, value] of [
    ['conversationId', input.conversationId],
    ['turnId', input.turnId],
    ['providerThreadId', input.providerThreadId],
    ['providerTurnId', input.providerTurnId],
    ['providerItemId', input.providerItemId],
  ] as const) {
    if (!value.trim() || Buffer.byteLength(value) > 2_048) throw new Error(`${name} 格式无效。`);
  }
  if (!['in_progress', 'completed', 'failed'].includes(input.status)) throw new Error('Provider item 状态无效。');
  if (!['prework', 'final_answer'].includes(input.phase)) throw new Error('Provider item 阶段无效。');
  if (!Number.isFinite(Date.parse(input.updatedAt))) throw new Error('Provider item 更新时间无效。');
}

function providerItemStateId(providerThreadId: string, providerItemId: string): string {
  return `conversation_provider_item_${createHash('sha256').update(`${providerThreadId}\0${providerItemId}`).digest('hex').slice(0, 32)}`;
}

function boundedUtf8(value: string, maximumBytes: number): { value: string; truncated: boolean } {
  const bytes = Buffer.from(value);
  if (bytes.byteLength <= maximumBytes) return { value, truncated: false };
  const marker = '\n…[Provider 流式预览已截断；完整内容见统一模型历史或 ArtifactRef]…\n';
  const markerBytes = Buffer.byteLength(marker);
  const side = Math.max(0, Math.floor((maximumBytes - markerBytes) / 2));
  return {
    value: `${bytes.subarray(0, side).toString('utf8')}${marker}${bytes.subarray(bytes.byteLength - side).toString('utf8')}`,
    truncated: true,
  };
}

function boundedJsonProjection(value: unknown, maximumBytes: number): { value: string; truncated: boolean } {
  const serialized = safeJsonStringify(value);
  if (Buffer.byteLength(serialized) <= maximumBytes) return { value: serialized, truncated: false };
  const preview = boundedUtf8(serialized, Math.max(1_024, maximumBytes - 512));
  return {
    value: JSON.stringify({
      projectionTruncated: true,
      originalByteLength: Buffer.byteLength(serialized),
      preview: preview.value,
      recovery: '完整内容必须从统一模型历史或 ArtifactRef 读取',
    }),
    truncated: true,
  };
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'null';
  } catch {
    return JSON.stringify({ serializationError: true });
  }
}

function parseProjectionJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return { raw: value };
  }
}

function mapRow(row: ProviderItemRow): ZeusConversationItemRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    turnId: row.turn_id,
    providerThreadId: row.provider_thread_id,
    providerTurnId: row.provider_turn_id,
    providerItemId: row.provider_item_id,
    itemType: row.item_type,
    status: row.status,
    phase: row.phase,
    textContent: row.text_projection,
    payloadJson: row.payload_projection_json,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    updatedAt: row.updated_at,
    agentKind: row.agent_kind,
    nativeItemId: row.native_item_id,
  };
}

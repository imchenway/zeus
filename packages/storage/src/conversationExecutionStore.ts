import {
  calculateCacheHitRate,
  conversationCostBreakdown,
  estimateCodexUsageWithRateSnapshot,
  hasReportedCacheUsage,
  tokenUsageFields,
  unavailableRateSnapshot,
  type ConversationInformation,
  type ConversationUsageFigures,
  type UsageRequestPriceSnapshot,
} from '@zeus/shared';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { randomId } from './randomId.js';
import type { ArtifactRef } from './artifactStore.js';
import type { ZeusDatabasePort } from './databasePort.js';
import { validateCodexUsageEstimate } from './conversationStore.js';
import { conversationProcessProviderItemId, splitEstimatedUsageCosts, sumEstimatedCosts, type CodexUsageEstimate, type ConversationTurnUsage, type TokenUsageBreakdown } from '@zeus/shared';
import { ConversationTranscriptRepository, hashConversationTranscriptContent, modelHistoryVisibleInTranscriptSql, providerEntryId } from './conversationTranscriptStore.js';

/** 菜单栏与会话共用测速条件；历史记录中混入用户回答、审批或 MCP 交互的请求也必须排除。 */
const outputRateMeasurementCondition = `r.measurement_complete = 1
  AND r.request_kind <> 'context_compaction'
  AND r.output_tokens IS NOT NULL AND r.reasoning_output_tokens IS NOT NULL
  AND r.first_text_output_at IS NOT NULL AND r.completed_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM conversation_server_requests s
     WHERE s.conversation_id = r.conversation_id AND s.turn_id = r.turn_id
       AND s.created_at >= COALESCE(r.first_visible_output_at, r.first_text_output_at)
       AND s.created_at <= r.completed_at
  )`;

export const conversationSchemaGeneration = '2026-08-16-unified-conversation-segments';

/** 读取历史时按同一会话、工具配对和句柄还原结果预览，兼容仍内嵌预览的历史。 */
export function modelHistoryContentWithToolProjectionSql(history: 'conversation_model_history' | 'history'): string {
  const content = `${history}.content_json`;
  return `CASE WHEN ${history}.role = 'tool' AND json_valid(${content}) THEN
    CASE WHEN json_type(${content}, '$.projection') IS NULL THEN COALESCE(
      (SELECT json_set(${content}, '$.projection', json_extract(result.projection_json, '$.text'))
         FROM conversation_tool_results AS result
        WHERE result.handle = json_extract(${content}, '$.handle')
          AND result.conversation_id = ${history}.conversation_id AND result.tool_pair_id = ${history}.tool_pair_id
          AND CASE WHEN json_valid(result.projection_json) THEN json_type(result.projection_json, '$.text') = 'text' END),
      ${content}
    ) ELSE ${content} END
  ELSE ${content} END`;
}

/** 历史读取只返回一份正文，避免同一大字段同时通过 SQLite 原列与还原列返回。 */
const modelHistoryReadColumns = `id, conversation_id, sequence, turn_id, submission_id, segment_id, role,
  ${modelHistoryContentWithToolProjectionSql('conversation_model_history')} AS content_json,
  reasoning_source_json, tool_pair_id, capability_loss_json, confirmed_at`;

/** 执行片段使用实际 Provider 身份决定恢复和归档边界。 */
export type ConversationRuntimeKind = 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok';
export type ConversationSegmentState = 'provisional' | 'current' | 'sealed' | 'abandoned';
export type ConversationSwitchState = 'preflight' | 'provisional' | 'outcome_unknown' | 'accepted' | 'failed' | 'cancelled';
/** 处理过程区分规则上下文更新、模型摘要和实际执行活动。 */
export type ConversationProcessKind = 'reasoning' | 'tool' | 'command' | 'retry' | 'context_compaction' | 'context_update' | 'waiting' | 'warning';
export type ConversationConfigEvidenceLayer = 'selected' | 'frozen' | 'adapter_serialized' | 'runtime_acknowledged' | 'provider_echo';

/** 采集事实按本地轮次身份记录，重放不能产生第二条。 */
export const conversationResourceCapturePrefix = 'conversation_resource_capture:';

/** 只采用失败记录的业务身份和时间筛选缺失用量。 */
export interface ConversationUsageWriteFailure {
  /** 本机账本供应商标识。 */
  providerId: string;
  /** 发起模型请求的项目。 */
  projectId: string;
  /** 此次统计写入对应的模型。 */
  model: string;
  /** 对应请求或轮次的结束时间，使用 ISO 8601。 */
  occurredAt: string;
}

export interface ConversationExecutionSnapshotRecord {
  id: string;
  conversationId: string;
  runtimeKind: ConversationRuntimeKind;
  connectionId: string | null;
  credentialSlotId: string | null;
  endpointIdentity: string;
  protocolFamily: string;
  modelId: string;
  effort: string | null;
  serviceTier: string | null;
  permissionMode: string;
  collaborationMode: string;
  workspaceIdentityJson: string;
  /** 冻结目标与能力来源；引擎实际回执另存配置证据。 */
  contextCapacityJson: string;
  routeFingerprint: string;
  createdAt: string;
}

export interface ConversationRuntimeSegmentRecord {
  id: string;
  conversationId: string;
  runtimeKind: ConversationRuntimeKind;
  state: ConversationSegmentState;
  executionSnapshotId: string | null;
  providerId: string | null;
  nativeSessionId: string | null;
  nativeSessionPath: string | null;
  providerModel: string | null;
  providerProtocolVersion: string | null;
  providerBinaryVersion: string | null;
  provisionalForSubmissionId: string | null;
  openedAt: string;
  acceptedAt: string | null;
  sealedAt: string | null;
  sealReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationSwitchOperationRecord {
  id: string;
  conversationId: string;
  submissionId: string;
  sourceSegmentId: string | null;
  targetSegmentId: string;
  state: ConversationSwitchState;
  acceptanceEvidenceJson: string | null;
  failureJson: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface ConversationModelHistoryRecord {
  id: string;
  conversationId: string;
  sequence: number;
  turnId: string;
  submissionId: string | null;
  segmentId: string;
  role: 'user' | 'assistant' | 'tool';
  contentJson: string;
  reasoningSourceJson: string | null;
  toolPairId: string | null;
  capabilityLossJson: string | null;
  confirmedAt: string;
}

/** 请求观察和费用补算共用持久身份，不按时间或 Token 数猜测旧记录。 */
export function conversationModelRequestId(conversationId: string, observationIdentity: string): string {
  return `conversation_model_request_${createHash('sha256').update(`${conversationId}\0${observationIdentity}`).digest('hex').slice(0, 24)}`;
}

export interface ConversationModelRequestUsageRecord {
  id: string;
  conversationId: string;
  turnId: string | null;
  segmentId: string;
  requestKind: 'inference' | 'tool_continuation' | 'retry' | 'context_compaction';
  requestSequence: number;
  modelId: string;
  contextWindow: number | null;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  totalTokens: number | null;
  estimatedUsd: number | null;
  usageComplete: boolean;
  providerRequestId: string | null;
  firstVisibleOutputAt: string | null;
  firstTextOutputAt: string | null;
  completedAt: string | null;
  measurementComplete: boolean;
  occurredAt: string;
}

/** 已完成文本请求的输出速率计算依据，供跨会话用量概览按真实时长聚合。 */
export interface ConversationOutputRateMeasurement {
  /** 产品会话身份。 */
  conversationId: string;
  /** 原生线程身份。 */
  providerThreadId: string;
  /** 原生轮次身份。 */
  providerTurnId: string;
  /** 请求观测的稳定身份，用于关联同一笔请求快照。 */
  requestId: string;
  /** 供应商响应身份，历史观测也可据此关联请求快照。 */
  providerRequestId: string | null;
  /** 请求实际使用的模型标识。 */
  modelId: string;
  /** 首个可见 Token 之后的生成间隔数。 */
  outputTokenIntervals: number;
  /** 从首个文本增量到请求完成的毫秒数。 */
  durationMs: number;
}

export interface ConversationProcessItemRecord {
  id: string;
  conversationId: string;
  turnId: string;
  segmentId: string;
  processSequence: number;
  kind: ConversationProcessKind;
  status: 'in_progress' | 'completed' | 'failed' | 'interrupted';
  title: string;
  detailJson: string;
  sourceEventId: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface ConversationToolResultRecord {
  handle: string;
  conversationId: string;
  turnId: string;
  segmentId: string;
  toolPairId: string;
  relativePath: string;
  sha256: string;
  byteLength: number;
  mimeType: string;
  projectionJson: string;
  createdAt: string;
}

export interface ConversationUnifiedSnapshot {
  conversationSchemaGeneration: typeof conversationSchemaGeneration;
  throughEventSeq: number;
  currentSegment: ConversationRuntimeSegmentRecord | null;
  segments: ConversationRuntimeSegmentRecord[];
  executionSnapshots: ConversationExecutionSnapshotRecord[];
  modelHistory: ConversationModelHistoryRecord[];
  process: ConversationProcessItemRecord[];
  usage: ConversationUsageSnapshot;
  warnings: ConversationPersistentWarningRecord[];
  configurationEvidence: ConversationConfigEvidenceRecord[];
}

export interface ConversationUsageSnapshot {
  conversationTotal: NullableUsage;
  turnTotal: NullableUsage;
  latestModelRequest: ConversationModelRequestUsageRecord | null;
  /** 当前运行分段的实时上下文占用，跨模型切换后不沿用旧分段读数。 */
  currentContext?: ConversationContextUsageObservation | null;
  /** 最新生效的上下文容量配置证据，随实时用量和快照一同同步。 */
  contextCapacityEvidence?: import('@zeus/shared').ContextCapacityEvidence | null;
  preflightEstimate: ConversationPreflightEstimate | null;
  latestContextCompaction: ConversationContextCompactionStatus | null;
}

/** 当前运行分段的上下文占用事实，统一逐请求观测与原生实时上下文回报。 */
export interface ConversationContextUsageObservation {
  /** 当前占用 Token 数。 */
  usedTokens: number;
  /** 引擎回报的可用上下文窗口，单位 Token。 */
  contextWindow: number;
  /** 所属运行分段 ID。 */
  segmentId: string;
  /** 本分段选定的模型 ID（不含来源前缀）。 */
  modelId: string;
  /** 本分段运行时类型。 */
  runtimeKind: ConversationRuntimeKind | null;
  /** 所属供应商或模型连接来源 ID。 */
  sourceId: string | null;
  /** 本次上下文观测时间。 */
  observedAt: string;
}

export interface ConversationPreflightEstimate {
  mode: 'estimate';
  exact: false;
  providerId: string;
  modelId: string;
  submissionId: string | null;
  contextWindowTokens: number;
  reservedOutputTokens: number;
  historyBaselineTokens: number;
  historyBaselineSource: string;
  fixedInputTokens: number;
  estimateSafetyMarginTokens: number;
  compilerEnvelopeTokens: number;
  compiledContextTokens: number;
  estimatedHeadroomTokens: number;
  compiledAt: string;
}

export interface ConversationContextCompactionStatus {
  status: 'in_progress' | 'completed' | 'failed';
  title: string;
  segmentId: string;
  sourceEventId: string | null;
  adapter: string | null;
  method: string | null;
  trigger: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface ConversationSessionMetricsSnapshot {
  usage: ConversationUsageSnapshot;
  /** 同一摘要兼容持久轮次与实时轮次身份，历史分页无需另取账本。 */
  turnUsage: Record<string, ConversationTurnUsage>;
  cost: {
    /** 原币费用，与美元兼容字段独立。 */
    costs?: import('@zeus/shared').EstimatedMoney[];
    apiEquivalentUsd: number | null;
    priceCoverage: number | null;
    pricingCatalogDate: string | null;
    pricingSourceUrls: string[];
    historyComplete: boolean;
    complete: boolean;
  };
  performance: {
    /** 本会话全部可测速请求的加权平均输出速率；属性名沿用现有跨层协议。 */
    latestOutputTokensPerSecond: number | null;
    latestFirstVisibleResponseMs: number | null;
    cumulativeProcessedDurationMs: number | null;
    complete: boolean;
  };
  activity: {
    turnCount: number;
    modelRequestCount: number;
    toolOrCommandCount: number;
    retryCount: number;
    failedTurnCount: number;
    complete: boolean;
  };
  changeSummary: {
    available: boolean;
    fileCount: number | null;
    addedLines: number | null;
    deletedLines: number | null;
    complete: boolean;
  };
  updatedAt: string | null;
}

export interface ConversationPersistentWarningRecord {
  id: string;
  conversationId: string;
  warningKind: string;
  payloadJson: string;
  firstEventSeq: number;
  lastEventSeq: number;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface ConversationConfigEvidenceRecord {
  id: string;
  conversationId: string;
  turnId: string | null;
  submissionId: string | null;
  segmentId: string | null;
  layer: ConversationConfigEvidenceLayer;
  configurationJson: string;
  evidenceJson: string;
  mismatch: boolean;
  observedAt: string;
}

export interface NullableUsage {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  totalTokens: number | null;
  estimatedUsd: number | null;
  complete: boolean;
}

interface ExecutionSnapshotInput {
  conversationId: string;
  runtimeKind: ConversationRuntimeKind;
  connectionId?: string | null;
  credentialSlotId?: string | null;
  endpointIdentity: string;
  protocolFamily: string;
  modelId: string;
  effort?: string | null;
  serviceTier?: string | null;
  permissionMode: string;
  collaborationMode: string;
  workspaceIdentity: unknown;
  /** 当前分段计划使用的预算与真实模型容量。 */
  contextCapacity?: unknown;
  createdAt: string;
}

interface BeginSwitchInput {
  conversationId: string;
  submissionId: string;
  executionSnapshotId: string;
  runtimeKind: ConversationRuntimeKind;
  providerId?: string | null;
  nativeSessionId?: string | null;
  nativeSessionPath?: string | null;
  providerModel?: string | null;
  providerProtocolVersion?: string | null;
  providerBinaryVersion?: string | null;
  createdAt: string;
}

interface AcceptSwitchInput {
  operationId: string;
  providerTurnId: string;
  turnId: string;
  acceptanceEvidence: unknown;
  userHistoryContent: unknown;
  acceptedAt: string;
  sourceSealReason?: 'route_switched' | 'context_pressure_rollover';
}

interface AcceptCurrentSegmentInput {
  conversationId: string;
  submissionId: string;
  segmentId: string;
  providerTurnId: string;
  turnId: string;
  userHistoryContent: unknown;
  acceptedAt: string;
}

const schemaMigrationId = '20260816_0311_unified_conversation_segments';

/** 建立统一会话语义表，并把所有旧 Provider 身份一次性封存为只读分段。 */
export function migrateUnifiedConversationStoreSchema(db: ZeusDatabasePort): void {
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_store_metadata (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      schema_generation TEXT NOT NULL,
      dispatch_enabled INTEGER NOT NULL DEFAULT 0,
      migrated_at TEXT NOT NULL,
      migration_manifest_sha256 TEXT
    )
  `);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_sequence_counters (
      conversation_id TEXT PRIMARY KEY,
      timeline_sequence INTEGER NOT NULL DEFAULT 0,
      model_history_sequence INTEGER NOT NULL DEFAULT 0,
      sync_event_sequence INTEGER NOT NULL DEFAULT 0,
      process_sequence INTEGER NOT NULL DEFAULT 0,
      model_request_sequence INTEGER NOT NULL DEFAULT 0
    )
  `);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_execution_snapshots (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, runtime_kind TEXT NOT NULL,
      connection_id TEXT, credential_slot_id TEXT, endpoint_identity TEXT NOT NULL,
      protocol_family TEXT NOT NULL, model_id TEXT NOT NULL, effort TEXT, service_tier TEXT,
      permission_mode TEXT NOT NULL, collaboration_mode TEXT NOT NULL,
      workspace_identity_json TEXT NOT NULL, route_fingerprint TEXT NOT NULL, created_at TEXT NOT NULL
    )
  `);
  addColumn(db, 'conversations', 'context_capacity_tokens', 'INTEGER CHECK (context_capacity_tokens IS NULL OR context_capacity_tokens > 0)');
  addColumn(db, 'conversation_execution_snapshots', 'context_capacity_json', "TEXT NOT NULL DEFAULT 'null'");
  db.execute(`CREATE INDEX IF NOT EXISTS idx_conversation_execution_snapshots ON conversation_execution_snapshots(conversation_id, created_at, id)`);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_runtime_segments (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, runtime_kind TEXT NOT NULL,
      state TEXT NOT NULL, execution_snapshot_id TEXT, provider_id TEXT,
      native_session_id TEXT, native_session_path TEXT, provider_model TEXT,
      provider_protocol_version TEXT, provider_binary_version TEXT,
      provisional_for_submission_id TEXT, opened_at TEXT NOT NULL, accepted_at TEXT,
      sealed_at TEXT, seal_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )
  `);
  db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_current_segment ON conversation_runtime_segments(conversation_id) WHERE state = 'current'`);
  db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_provisional_segment ON conversation_runtime_segments(conversation_id) WHERE state = 'provisional'`);
  db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_segment_native_identity ON conversation_runtime_segments(runtime_kind, native_session_id) WHERE native_session_id IS NOT NULL`);
  db.execute(`CREATE INDEX IF NOT EXISTS idx_conversation_segments ON conversation_runtime_segments(conversation_id, created_at, id)`);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_switch_operations (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, submission_id TEXT NOT NULL UNIQUE,
      source_segment_id TEXT, target_segment_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL,
      acceptance_evidence_json TEXT, failure_json TEXT, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, resolved_at TEXT
    )
  `);
  db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_open_switch ON conversation_switch_operations(conversation_id) WHERE state IN ('preflight', 'provisional', 'outcome_unknown')`);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_timeline_events (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, sequence INTEGER NOT NULL,
      event_kind TEXT NOT NULL, turn_id TEXT, submission_id TEXT, segment_id TEXT,
      payload_json TEXT NOT NULL, occurred_at TEXT NOT NULL,
      UNIQUE(conversation_id, sequence)
    )
  `);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_model_history (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, sequence INTEGER NOT NULL,
      turn_id TEXT NOT NULL, submission_id TEXT, segment_id TEXT NOT NULL,
      role TEXT NOT NULL, content_json TEXT NOT NULL, reasoning_source_json TEXT,
      tool_pair_id TEXT, capability_loss_json TEXT, confirmed_at TEXT NOT NULL,
      UNIQUE(conversation_id, sequence)
    )
  `);
  db.execute(`CREATE INDEX IF NOT EXISTS idx_conversation_model_history_turn ON conversation_model_history(conversation_id, turn_id, sequence)`);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_process_items (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      segment_id TEXT NOT NULL, process_sequence INTEGER NOT NULL, kind TEXT NOT NULL,
      status TEXT NOT NULL, title TEXT NOT NULL, detail_json TEXT NOT NULL,
      source_event_id TEXT, started_at TEXT NOT NULL, completed_at TEXT,
      UNIQUE(conversation_id, process_sequence),
      UNIQUE(segment_id, source_event_id)
    )
  `);
  db.execute(`CREATE INDEX IF NOT EXISTS idx_conversation_process_turn ON conversation_process_items(conversation_id, turn_id, process_sequence)`);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_portable_contexts (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, through_model_history_sequence INTEGER NOT NULL,
      target_execution_snapshot_id TEXT NOT NULL, status TEXT NOT NULL,
      content_json TEXT NOT NULL, artifact_ref_json TEXT, capability_loss_json TEXT NOT NULL,
      estimated_input_tokens INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )
  `);
  try {
    db.execute(`ALTER TABLE conversation_portable_contexts ADD COLUMN artifact_ref_json TEXT`);
  } catch {
    // 既有库已有列时保持幂等；正式内容迁移由受控候选流程执行。
  }
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_context_checkpoints (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, portable_context_id TEXT NOT NULL,
      route_fingerprint TEXT NOT NULL, through_model_history_sequence INTEGER NOT NULL,
      request_usage_id TEXT, summary_json TEXT NOT NULL, status TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(conversation_id, route_fingerprint, through_model_history_sequence)
    )
  `);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_tool_results (
      handle TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      segment_id TEXT NOT NULL, tool_pair_id TEXT NOT NULL, relative_path TEXT NOT NULL,
      sha256 TEXT NOT NULL, byte_length INTEGER NOT NULL, mime_type TEXT NOT NULL,
      projection_json TEXT NOT NULL, created_at TEXT NOT NULL,
      UNIQUE(conversation_id, tool_pair_id)
    )
  `);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_model_requests (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, turn_id TEXT, segment_id TEXT NOT NULL,
      request_kind TEXT NOT NULL, request_sequence INTEGER NOT NULL, model_id TEXT NOT NULL,
      context_window INTEGER, input_tokens INTEGER, cached_input_tokens INTEGER,
      cache_write_input_tokens INTEGER, output_tokens INTEGER, reasoning_output_tokens INTEGER,
      total_tokens INTEGER, estimated_usd REAL, usage_complete INTEGER NOT NULL DEFAULT 0,
      occurred_at TEXT NOT NULL, UNIQUE(conversation_id, request_sequence)
    )
  `);
  db.execute(`CREATE INDEX IF NOT EXISTS idx_conversation_model_requests_turn ON conversation_model_requests(conversation_id, turn_id, request_sequence)`);
  for (const [column, definition] of [
    ['provider_request_id', 'TEXT'],
    ['first_visible_output_at', 'TEXT'],
    ['first_text_output_at', 'TEXT'],
    ['completed_at', 'TEXT'],
    ['measurement_complete', 'INTEGER NOT NULL DEFAULT 0'],
  ] as const) {
    addColumn(db, 'conversation_model_requests', column, definition);
  }
  db.execute(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_model_request_provider
       ON conversation_model_requests(conversation_id, provider_request_id)
     WHERE provider_request_id IS NOT NULL`,
  );
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_config_evidence (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, turn_id TEXT, submission_id TEXT,
      segment_id TEXT, layer TEXT NOT NULL, configuration_json TEXT NOT NULL,
      evidence_json TEXT NOT NULL, mismatch INTEGER NOT NULL DEFAULT 0,
      observed_at TEXT NOT NULL
    )
  `);
  db.execute(`CREATE INDEX IF NOT EXISTS idx_conversation_config_evidence ON conversation_config_evidence(conversation_id, turn_id, observed_at, id)`);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_persistent_warnings (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, warning_kind TEXT NOT NULL,
      payload_json TEXT NOT NULL, first_event_seq INTEGER NOT NULL, last_event_seq INTEGER NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, resolved_at TEXT,
      UNIQUE(conversation_id, warning_kind, resolved_at)
    )
  `);
  db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_open_warning ON conversation_persistent_warnings(conversation_id, warning_kind) WHERE resolved_at IS NULL`);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_migration_mappings (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, source_kind TEXT NOT NULL,
      source_identity TEXT NOT NULL, target_kind TEXT NOT NULL, target_identity TEXT NOT NULL,
      source_hash TEXT NOT NULL, mapped_at TEXT NOT NULL,
      UNIQUE(source_kind, source_identity, target_kind)
    )
  `);
  db.execute(`
    CREATE TABLE IF NOT EXISTS conversation_recovery_events (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, segment_id TEXT,
      event_kind TEXT NOT NULL, payload_json TEXT NOT NULL, occurred_at TEXT NOT NULL
    )
  `);

  for (const [column, definition] of [
    ['replacement_of_submission_id', 'TEXT'],
    ['replacement_reason', 'TEXT'],
    ['execution_snapshot_id', 'TEXT'],
    ['segment_id', 'TEXT'],
    ['submission_outcome', "TEXT NOT NULL DEFAULT 'queued'"],
    ['accepted_at', 'TEXT'],
    ['timeline_sequence', 'INTEGER'],
    ['model_history_sequence', 'INTEGER'],
  ] as const) {
    addColumn(db, 'conversation_submissions', column, definition);
  }
  db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS idx_conversation_submission_replacement ON conversation_submissions(replacement_of_submission_id) WHERE replacement_of_submission_id IS NOT NULL`);

  const migratedAt = new Date().toISOString();
  const existingMetadata = db.get<{ schema_generation: string }>(`SELECT schema_generation FROM conversation_store_metadata WHERE singleton = 1`);
  if (!existingMetadata) {
    sealLegacyProviderSessions(db, migratedAt);
    migrateLegacyConversationHistory(db, migratedAt);
    db.execute(
      `UPDATE conversation_submissions
          SET status = 'paused', paused_reason = 'upgrade_interrupted', submission_outcome = 'paused', updated_at = ?
        WHERE status IN ('queued', 'dispatching', 'active', 'paused')`,
      [migratedAt],
    );
    const manifest = migrationManifest(db);
    db.execute(
      `INSERT INTO conversation_store_metadata (singleton, schema_generation, dispatch_enabled, migrated_at, migration_manifest_sha256)
       VALUES (1, ?, 0, ?, ?)`,
      [conversationSchemaGeneration, migratedAt, manifest],
    );
  } else if (existingMetadata.schema_generation !== conversationSchemaGeneration) {
    throw new Error(`会话结构代次不匹配：${existingMetadata.schema_generation}`);
  }

  // 目标轮次是派发状态，只允许原队首从排队转引导时绑定一次；原始请求继续不可变。
  db.transaction(() => {
    db.execute(`DROP TRIGGER IF EXISTS reject_conversation_submission_payload_rewrite`);
    db.execute(`
    CREATE TRIGGER reject_conversation_submission_payload_rewrite
    BEFORE UPDATE OF conversation_id, idempotency_key, request_hash, client_message_id, kind,
                     requested_delivery, input_json, target_provider_turn_id, created_at,
                     replacement_of_submission_id, replacement_reason
    ON conversation_submissions
    WHEN OLD.conversation_id IS NOT NEW.conversation_id
      OR OLD.idempotency_key IS NOT NEW.idempotency_key
      OR OLD.request_hash IS NOT NEW.request_hash
      OR OLD.client_message_id IS NOT NEW.client_message_id
      OR OLD.kind IS NOT NEW.kind
      OR OLD.requested_delivery IS NOT NEW.requested_delivery
      OR OLD.input_json IS NOT NEW.input_json
      OR (OLD.target_provider_turn_id IS NOT NEW.target_provider_turn_id AND NOT (
        OLD.target_provider_turn_id IS NULL AND OLD.provider_turn_id IS NULL
        AND OLD.status = 'queued' AND NEW.status = 'dispatching'
        AND NEW.target_provider_turn_id IS NOT NULL
        AND NEW.target_provider_turn_id IS NEW.provider_turn_id
      ))
      OR OLD.created_at IS NOT NEW.created_at
      OR OLD.replacement_of_submission_id IS NOT NEW.replacement_of_submission_id
      OR OLD.replacement_reason IS NOT NEW.replacement_reason
    BEGIN
      SELECT RAISE(ABORT, 'ZEUS_IMMUTABLE_SUBMISSION_PAYLOAD');
    END
    `);
  });

  const checksum = `sha256:${createHash('sha256').update('unified-conversation-segments-submissions-history-context-tools-usage-evidence-process-recovery').digest('hex')}`;
  db.execute(`INSERT OR IGNORE INTO schema_migrations (migration_id, description, checksum, applied_at) VALUES (?, ?, ?, ?)`, [
    schemaMigrationId,
    '建立统一产品会话、运行分段、不可变提交、上下文、用量与处理过程语义表',
    checksum,
    migratedAt,
  ]);
  db.execute(`CREATE TABLE IF NOT EXISTS conversation_legacy_write_fence (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), current_writer_open INTEGER NOT NULL CHECK (current_writer_open IN (0, 1)))`);
  db.execute(`INSERT OR IGNORE INTO conversation_legacy_write_fence (singleton, current_writer_open) VALUES (1, 1)`);
  /** 只有尚未迁移的库需要保护旧条目；账本围栏继续保护当前库。 */
  const legacyItemsPresent = db.get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'conversation_items'");
  for (const action of ['INSERT', 'UPDATE', 'DELETE'] as const) {
    db.execute(`
      CREATE TRIGGER IF NOT EXISTS reject_legacy_schema_migrations_${action.toLowerCase()}
      BEFORE ${action} ON schema_migrations
      WHEN (SELECT current_writer_open FROM conversation_legacy_write_fence WHERE singleton = 1) = 0
      BEGIN
        SELECT RAISE(ABORT, 'ZEUS_DOWNGRADE_REQUIRES_SAFE_ROLLBACK_DATABASE');
      END
    `);
    if (legacyItemsPresent)
      db.execute(`
      CREATE TRIGGER IF NOT EXISTS reject_legacy_conversation_items_${action.toLowerCase()}
      BEFORE ${action} ON conversation_items
      WHEN (SELECT current_writer_open FROM conversation_legacy_write_fence WHERE singleton = 1) = 0
      BEGIN
        SELECT RAISE(ABORT, 'ZEUS_LEGACY_CONVERSATION_ITEMS_WRITE_FENCED');
      END
    `);
  }
}

/** 统一会话账本仓储；运行适配器不得自行维护产品队列或切换状态。 */
export class ConversationExecutionRepository {
  /** 会话显示身份与位置索引。 */
  private readonly transcript: ConversationTranscriptRepository;

  /** 绑定共享 SQLite，并确保业务事实与显示位置处于同一事务。 */
  constructor(private readonly db: ZeusDatabasePort) {
    this.transcript = new ConversationTranscriptRepository(db);
  }

  setDispatchEnabled(enabled: boolean): void {
    this.db.execute(`UPDATE conversation_store_metadata SET dispatch_enabled = ? WHERE singleton = 1 AND schema_generation = ?`, [enabled ? 1 : 0, conversationSchemaGeneration]);
  }

  isDispatchEnabled(): boolean {
    const row = this.db.get<{ dispatch_enabled: number; schema_generation: string }>(`SELECT dispatch_enabled, schema_generation FROM conversation_store_metadata WHERE singleton = 1`);
    if (!row || row.schema_generation !== conversationSchemaGeneration) throw new Error('统一会话存储尚未完成迁移。');
    return row.dispatch_enabled === 1;
  }

  createExecutionSnapshot(input: ExecutionSnapshotInput): ConversationExecutionSnapshotRecord {
    const id = `conversation_execution_snapshot_${randomId(12)}`;
    const workspaceIdentityJson = JSON.stringify(input.workspaceIdentity);
    const routeFingerprint = createHash('sha256')
      .update(JSON.stringify([input.runtimeKind, input.connectionId ?? null, input.endpointIdentity, input.protocolFamily, input.modelId, input.credentialSlotId ?? null]))
      .digest('hex');
    this.db.execute(
      `INSERT INTO conversation_execution_snapshots
       (id, conversation_id, runtime_kind, connection_id, credential_slot_id, endpoint_identity,
        protocol_family, model_id, effort, service_tier, permission_mode, collaboration_mode,
        workspace_identity_json, route_fingerprint, created_at, context_capacity_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.conversationId,
        input.runtimeKind,
        input.connectionId ?? null,
        input.credentialSlotId ?? null,
        input.endpointIdentity,
        input.protocolFamily,
        input.modelId,
        input.effort ?? null,
        input.serviceTier ?? null,
        input.permissionMode,
        input.collaborationMode,
        workspaceIdentityJson,
        routeFingerprint,
        input.createdAt,
        JSON.stringify(input.contextCapacity ?? null),
      ],
    );
    return this.getExecutionSnapshot(id)!;
  }

  getExecutionSnapshot(id: string): ConversationExecutionSnapshotRecord | undefined {
    const row = this.db.get<ExecutionSnapshotRow>(`SELECT * FROM conversation_execution_snapshots WHERE id = ?`, [id]);
    return row ? mapExecutionSnapshot(row) : undefined;
  }

  /** 入队时只冻结执行配置；运行分段与模型历史水位要等到队首派发时再绑定。 */
  freezeSubmissionExecutionSnapshot(input: { conversationId: string; submissionId: string; executionSnapshotId: string }): void {
    const submission = this.db.get<{ execution_snapshot_id: string | null }>(`SELECT execution_snapshot_id FROM conversation_submissions WHERE id = ? AND conversation_id = ?`, [input.submissionId, input.conversationId]);
    if (!submission) throw new Error(`会话提交不存在：${input.submissionId}`);
    if (submission.execution_snapshot_id && submission.execution_snapshot_id !== input.executionSnapshotId) {
      throw new Error(`会话提交已经冻结到其他执行快照：${input.submissionId}`);
    }
    this.db.execute(`UPDATE conversation_submissions SET execution_snapshot_id = ? WHERE id = ? AND conversation_id = ?`, [input.executionSnapshotId, input.submissionId, input.conversationId]);
  }

  beginSwitch(input: BeginSwitchInput): ConversationSwitchOperationRecord {
    const existing = this.getSwitchBySubmission(input.submissionId);
    if (existing) return existing;
    if (!this.getExecutionSnapshot(input.executionSnapshotId)) throw new Error(`执行快照不存在：${input.executionSnapshotId}`);
    const segmentId = `conversation_segment_${randomId(12)}`;
    const operationId = `conversation_switch_${randomId(12)}`;
    this.db.transaction(() => {
      this.reconcileSwitchSlot(input.conversationId, input.createdAt);
      const source = this.currentSegment(input.conversationId);
      this.db.execute(
        `INSERT INTO conversation_runtime_segments
         (id, conversation_id, runtime_kind, state, execution_snapshot_id, provider_id,
          native_session_id, native_session_path, provider_model, provider_protocol_version,
          provider_binary_version, provisional_for_submission_id, opened_at, accepted_at,
          sealed_at, seal_reason, created_at, updated_at)
         VALUES (?, ?, ?, 'provisional', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
        [
          segmentId,
          input.conversationId,
          input.runtimeKind,
          input.executionSnapshotId,
          input.providerId ?? null,
          input.nativeSessionId ?? null,
          input.nativeSessionPath ?? null,
          input.providerModel ?? null,
          input.providerProtocolVersion ?? null,
          input.providerBinaryVersion ?? null,
          input.submissionId,
          input.createdAt,
          input.createdAt,
          input.createdAt,
        ],
      );
      this.db.execute(
        `INSERT INTO conversation_switch_operations
         (id, conversation_id, submission_id, source_segment_id, target_segment_id, state,
          acceptance_evidence_json, failure_json, created_at, updated_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, 'provisional', NULL, NULL, ?, ?, NULL)`,
        [operationId, input.conversationId, input.submissionId, source?.id ?? null, segmentId, input.createdAt, input.createdAt],
      );
      this.db.execute(
        `UPDATE conversation_submissions
            SET execution_snapshot_id = ?, segment_id = ?, submission_outcome = 'queued'
          WHERE id = ? AND conversation_id = ?`,
        [input.executionSnapshotId, segmentId, input.submissionId, input.conversationId],
      );
    });
    return this.getSwitch(operationId)!;
  }

  ensureSwitchSlotAvailable(input: { conversationId: string; submissionId: string; occurredAt: string }): void {
    this.db.transaction(() => this.reconcileSwitchSlot(input.conversationId, input.occurredAt, input.submissionId));
  }

  cancelOpenSwitchForSubmission(input: { conversationId: string; submissionId: string; reason: 'submission_deleted' | 'submission_cancelled'; occurredAt: string }): ConversationSwitchOperationRecord | null {
    const operation = this.getSwitchBySubmission(input.submissionId);
    if (!operation) return null;
    if (operation.conversationId !== input.conversationId) throw new Error(`运行分段切换不属于产品会话：${input.submissionId}`);
    if (!isOpenSwitch(operation)) return operation;
    this.db.transaction(() => this.cancelOpenSwitch(operation, input.reason, input.occurredAt));
    return this.getSwitch(operation.id)!;
  }

  updateProvisionalNativeIdentity(
    operationId: string,
    input: { nativeSessionId: string; nativeSessionPath?: string | null; providerId?: string | null; providerModel?: string | null; providerProtocolVersion?: string | null; providerBinaryVersion?: string | null; updatedAt: string },
  ): ConversationRuntimeSegmentRecord {
    const operation = this.requireOpenSwitch(operationId);
    this.db.execute(
      `UPDATE conversation_runtime_segments
          SET native_session_id = ?, native_session_path = ?, provider_id = COALESCE(?, provider_id),
              provider_model = COALESCE(?, provider_model), provider_protocol_version = COALESCE(?, provider_protocol_version),
              provider_binary_version = COALESCE(?, provider_binary_version), updated_at = ?
        WHERE id = ? AND state = 'provisional'`,
      [input.nativeSessionId, input.nativeSessionPath ?? null, input.providerId ?? null, input.providerModel ?? null, input.providerProtocolVersion ?? null, input.providerBinaryVersion ?? null, input.updatedAt, operation.targetSegmentId],
    );
    return this.segmentById(operation.targetSegmentId)!;
  }

  /** 回显可能先于 RPC 回执建立轮次；两条接纳路径必须使用同一持久身份。 */
  resolveAcceptedTurnId(conversationId: string, providerThreadId: string, providerTurnId: string, proposedTurnId: string): string {
    return this.db.get<{ id: string }>('SELECT id FROM conversation_turns WHERE conversation_id = ? AND provider_thread_id = ? AND provider_turn_id = ?', [conversationId, providerThreadId, providerTurnId])?.id ?? proposedTurnId;
  }

  /** 接纳与外部回执共同提交，同时清除接纳前的暂停及错误状态。 */
  acceptSwitchDurably(input: AcceptSwitchInput, settleExternalReceipt?: () => void): ConversationSwitchOperationRecord {
    return this.db.durableTransactionSync(() => {
      const operation = this.requireOpenSwitch(input.operationId);
      const target = this.segmentById(operation.targetSegmentId);
      if (!target || target.state !== 'provisional' || !target.nativeSessionId) throw new Error('候选运行分段尚未具备可提升的原生身份。');
      input = { ...input, turnId: this.resolveAcceptedTurnId(operation.conversationId, target.nativeSessionId, input.providerTurnId, input.turnId) };
      if (operation.sourceSegmentId) {
        this.db.execute(
          `UPDATE conversation_runtime_segments
              SET state = 'sealed', sealed_at = ?, seal_reason = ?, updated_at = ?
            WHERE id = ? AND state = 'current'`,
          [input.acceptedAt, input.sourceSealReason ?? 'route_switched', input.acceptedAt, operation.sourceSegmentId],
        );
      }
      this.db.execute(
        `UPDATE conversation_runtime_segments
            SET state = 'current', accepted_at = ?, updated_at = ?
          WHERE id = ? AND state = 'provisional'`,
        [input.acceptedAt, input.acceptedAt, target.id],
      );
      const timelineSequence = this.nextSequence(operation.conversationId, 'timeline_sequence');
      // 接纳与消息回显可能先后到达；同一提交共用一条用户历史。
      const modelHistorySequence = this.appendModelHistory({
        conversationId: operation.conversationId,
        turnId: input.turnId,
        segmentId: target.id,
        role: 'user',
        submissionId: operation.submissionId,
        content: input.userHistoryContent,
        confirmedAt: input.acceptedAt,
      }).sequence;
      const eventSequence = this.nextSequence(operation.conversationId, 'sync_event_sequence');
      this.upsertAcceptedTurn({
        turnId: input.turnId,
        conversationId: operation.conversationId,
        providerThreadId: target.nativeSessionId,
        providerTurnId: input.providerTurnId,
        submissionId: operation.submissionId,
        runtimeKind: target.runtimeKind,
        acceptedAt: input.acceptedAt,
      });
      this.db.execute(
        `UPDATE conversation_switch_operations
            SET state = 'accepted', acceptance_evidence_json = ?, updated_at = ?, resolved_at = ?
          WHERE id = ?`,
        [JSON.stringify(input.acceptanceEvidence), input.acceptedAt, input.acceptedAt, operation.id],
      );
      this.db.execute(
        `UPDATE conversation_submissions
            SET status = 'active', provider_turn_id = ?, submission_outcome = 'accepted', paused_reason = NULL, error_json = NULL,
                accepted_at = ?, timeline_sequence = ?, model_history_sequence = ?, updated_at = ?
          WHERE id = ?`,
        [input.providerTurnId, input.acceptedAt, timelineSequence, modelHistorySequence, input.acceptedAt, operation.submissionId],
      );
      this.db.execute(
        `INSERT INTO conversation_timeline_events
         (id, conversation_id, sequence, event_kind, turn_id, submission_id, segment_id, payload_json, occurred_at)
         VALUES (?, ?, ?, 'turn_accepted', ?, ?, ?, ?, ?)`,
        [
          `conversation_timeline_event_${randomId(12)}`,
          operation.conversationId,
          timelineSequence,
          input.turnId,
          operation.submissionId,
          target.id,
          JSON.stringify({
            providerTurnId: input.providerTurnId,
            eventSequence,
          }),
          input.acceptedAt,
        ],
      );
      this.resumeQueueBlockedByHead(operation.conversationId, input.acceptedAt);
      this.projectCurrentSegmentToLegacyConversation(target, input.acceptedAt);
      // Provider 接纳回执必须与业务接纳事实共用这次 COMMIT，避免再次产生双写窗口。
      settleExternalReceipt?.();
      return this.getSwitch(operation.id)!;
    });
  }

  bindSubmissionToCurrentSegment(input: { conversationId: string; submissionId: string; executionSnapshotId: string; segmentId: string }): void {
    const current = this.currentSegment(input.conversationId);
    if (!current || current.id !== input.segmentId) throw new Error('提交绑定的运行分段已经不是当前分段。');
    this.db.execute(`UPDATE conversation_submissions SET execution_snapshot_id = ?, segment_id = ? WHERE id = ? AND conversation_id = ?`, [input.executionSnapshotId, input.segmentId, input.submissionId, input.conversationId]);
  }

  /** 当前分段收到确定接纳后，与新分段一样清除旧的未知或失败标记。 */
  acceptOnCurrentSegmentDurably(input: AcceptCurrentSegmentInput, settleExternalReceipt?: () => void): void {
    this.db.durableTransactionSync(() => {
      const segment = this.currentSegment(input.conversationId);
      if (!segment || segment.id !== input.segmentId || !segment.nativeSessionId) throw new Error('当前运行分段无法接受该提交。');
      input = { ...input, turnId: this.resolveAcceptedTurnId(input.conversationId, segment.nativeSessionId, input.providerTurnId, input.turnId) };
      const timelineSequence = this.nextSequence(input.conversationId, 'timeline_sequence');
      // Provider 回显先落库时复用其历史，避免普通发送重复显示。
      const modelHistorySequence = this.appendModelHistory({
        conversationId: input.conversationId,
        turnId: input.turnId,
        segmentId: segment.id,
        role: 'user',
        submissionId: input.submissionId,
        content: input.userHistoryContent,
        confirmedAt: input.acceptedAt,
      }).sequence;
      const eventSequence = this.nextSequence(input.conversationId, 'sync_event_sequence');
      this.upsertAcceptedTurn({
        turnId: input.turnId,
        conversationId: input.conversationId,
        providerThreadId: segment.nativeSessionId,
        providerTurnId: input.providerTurnId,
        submissionId: input.submissionId,
        runtimeKind: segment.runtimeKind,
        acceptedAt: input.acceptedAt,
      });
      this.db.execute(
        `UPDATE conversation_submissions
            SET status = 'active', provider_turn_id = ?, submission_outcome = 'accepted', paused_reason = NULL, error_json = NULL,
                accepted_at = ?, timeline_sequence = ?, model_history_sequence = ?, updated_at = ?
          WHERE id = ? AND conversation_id = ?`,
        [input.providerTurnId, input.acceptedAt, timelineSequence, modelHistorySequence, input.acceptedAt, input.submissionId, input.conversationId],
      );
      this.db.execute(
        `INSERT INTO conversation_timeline_events
         (id, conversation_id, sequence, event_kind, turn_id, submission_id, segment_id, payload_json, occurred_at)
         VALUES (?, ?, ?, 'turn_accepted', ?, ?, ?, ?, ?)`,
        [
          `conversation_timeline_event_${randomId(12)}`,
          input.conversationId,
          timelineSequence,
          input.turnId,
          input.submissionId,
          segment.id,
          JSON.stringify({
            providerTurnId: input.providerTurnId,
            eventSequence,
          }),
          input.acceptedAt,
        ],
      );
      this.resumeQueueBlockedByHead(input.conversationId, input.acceptedAt);
      settleExternalReceipt?.();
    });
  }

  markOutcomeUnknown(operationId: string, evidence: unknown, updatedAt: string): ConversationSwitchOperationRecord {
    const operation = this.requireOpenSwitch(operationId);
    this.db.execute(`UPDATE conversation_switch_operations SET state = 'outcome_unknown', failure_json = ?, updated_at = ? WHERE id = ?`, [JSON.stringify(evidence), updatedAt, operation.id]);
    this.db.execute(`UPDATE conversation_submissions SET status = 'paused', paused_reason = 'outcome_unknown', submission_outcome = 'outcome_unknown', updated_at = ? WHERE id = ?`, [updatedAt, operation.submissionId]);
    this.pauseQueueBehindHead(operation.conversationId, operation.submissionId, updatedAt);
    return this.getSwitch(operation.id)!;
  }

  failBeforeProviderWrite(operationId: string, failure: unknown, updatedAt: string): ConversationSwitchOperationRecord {
    return this.failSwitch(operationId, 'preflight_failed', failure, updatedAt);
  }

  rejectSwitchBeforeAcceptance(operationId: string, failure: unknown, updatedAt: string): ConversationSwitchOperationRecord {
    return this.failSwitch(operationId, 'runtime_rejected', failure, updatedAt);
  }

  /** 首次启动失败仍需恢复队首，已有分段时只结束这次失败的切换及其提交。 */
  private failSwitch(operationId: string, reason: 'preflight_failed' | 'runtime_rejected', failure: unknown, updatedAt: string): ConversationSwitchOperationRecord {
    const operation = this.requireOpenSwitch(operationId);
    /** 已有分段可以继续处理后续消息，失败输入保留在会话记录供用户重试。 */
    const canContinue = operation.sourceSegmentId !== null;
    this.db.transaction(() => {
      this.db.execute(
        `UPDATE conversation_runtime_segments
            SET state = 'abandoned', sealed_at = ?, seal_reason = ?, updated_at = ?
          WHERE id = ? AND state = 'provisional'`,
        [updatedAt, reason, updatedAt, operation.targetSegmentId],
      );
      this.db.execute(
        `UPDATE conversation_switch_operations
            SET state = 'failed', failure_json = ?, updated_at = ?, resolved_at = ?
          WHERE id = ?`,
        [JSON.stringify(failure), updatedAt, updatedAt, operation.id],
      );
      this.db.execute(
        `UPDATE conversation_submissions
            SET status = ?, paused_reason = ?, submission_outcome = 'paused',
                error_json = ?, resolved_at = ?, updated_at = ?
          WHERE id = ?`,
        [canContinue ? 'failed' : 'paused', canContinue ? 'route_switch_failed' : reason, JSON.stringify(failure), canContinue ? updatedAt : null, updatedAt, operation.submissionId],
      );
      if (!canContinue) this.pauseQueueBehindHead(operation.conversationId, operation.submissionId, updatedAt);
    });
    return this.getSwitch(operation.id)!;
  }

  markCurrentSubmissionOutcomeUnknown(conversationId: string, submissionId: string, evidence: unknown, updatedAt: string): void {
    this.db.transaction(() => {
      this.db.execute(
        `UPDATE conversation_submissions
            SET status = 'paused', paused_reason = 'outcome_unknown', submission_outcome = 'outcome_unknown',
                error_json = ?, updated_at = ?
          WHERE id = ? AND conversation_id = ? AND provider_turn_id IS NULL`,
        [JSON.stringify(evidence), updatedAt, submissionId, conversationId],
      );
      this.pauseQueueBehindHead(conversationId, submissionId, updatedAt);
    });
  }

  pauseCurrentSubmissionBeforeProviderWrite(conversationId: string, submissionId: string, failure: unknown, updatedAt: string): void {
    this.db.transaction(() => {
      this.db.execute(
        `UPDATE conversation_submissions
            SET status = 'paused', paused_reason = 'preflight_failed', submission_outcome = 'paused',
                error_json = ?, updated_at = ?
          WHERE id = ? AND conversation_id = ? AND provider_turn_id IS NULL`,
        [JSON.stringify(failure), updatedAt, submissionId, conversationId],
      );
      this.pauseQueueBehindHead(conversationId, submissionId, updatedAt);
    });
  }

  rejectCurrentSubmissionBeforeAcceptance(conversationId: string, submissionId: string, failure: unknown, updatedAt: string): void {
    this.db.transaction(() => {
      this.db.execute(
        `UPDATE conversation_submissions
            SET status = 'paused', paused_reason = 'runtime_rejected', submission_outcome = 'paused',
                error_json = ?, updated_at = ?
          WHERE id = ? AND conversation_id = ? AND provider_turn_id IS NULL`,
        [JSON.stringify(failure), updatedAt, submissionId, conversationId],
      );
      this.pauseQueueBehindHead(conversationId, submissionId, updatedAt);
    });
  }

  currentSegment(conversationId: string): ConversationRuntimeSegmentRecord | null {
    const row = this.db.get<RuntimeSegmentRow>(`SELECT * FROM conversation_runtime_segments WHERE conversation_id = ? AND state = 'current'`, [conversationId]);
    return row ? mapRuntimeSegment(row) : null;
  }

  provisionalSegment(conversationId: string): ConversationRuntimeSegmentRecord | null {
    const row = this.db.get<RuntimeSegmentRow>(`SELECT * FROM conversation_runtime_segments WHERE conversation_id = ? AND state = 'provisional'`, [conversationId]);
    return row ? mapRuntimeSegment(row) : null;
  }

  segmentById(segmentId: string): ConversationRuntimeSegmentRecord | undefined {
    const row = this.db.get<RuntimeSegmentRow>(`SELECT * FROM conversation_runtime_segments WHERE id = ?`, [segmentId]);
    return row ? mapRuntimeSegment(row) : undefined;
  }

  segmentByNativeSession(nativeSessionId: string, conversationId?: string): ConversationRuntimeSegmentRecord | undefined {
    const row = conversationId
      ? this.db.get<RuntimeSegmentRow>(`SELECT * FROM conversation_runtime_segments WHERE native_session_id = ? AND conversation_id = ? ORDER BY created_at DESC LIMIT 1`, [nativeSessionId, conversationId])
      : this.db.get<RuntimeSegmentRow>(`SELECT * FROM conversation_runtime_segments WHERE native_session_id = ? ORDER BY created_at DESC LIMIT 1`, [nativeSessionId]);
    return row ? mapRuntimeSegment(row) : undefined;
  }

  listSegments(conversationId: string): ConversationRuntimeSegmentRecord[] {
    return this.db.select<RuntimeSegmentRow>(`SELECT * FROM conversation_runtime_segments WHERE conversation_id = ? ORDER BY created_at, id`, [conversationId]).map(mapRuntimeSegment);
  }

  listOpenSwitchOperations(): ConversationSwitchOperationRecord[] {
    return this.db.select<SwitchOperationRow>(`SELECT * FROM conversation_switch_operations WHERE state IN ('preflight', 'provisional', 'outcome_unknown') ORDER BY created_at, id`).map(mapSwitchOperation);
  }

  recordRecoveryEvent(input: { conversationId: string; segmentId?: string | null; eventKind: string; payload: unknown; occurredAt: string }): string {
    const id = `conversation_recovery_${randomId(12)}`;
    this.db.execute(
      `INSERT INTO conversation_recovery_events
       (id, conversation_id, segment_id, event_kind, payload_json, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, input.conversationId, input.segmentId ?? null, input.eventKind, JSON.stringify(input.payload), input.occurredAt],
    );
    return id;
  }

  getSwitch(operationId: string): ConversationSwitchOperationRecord | undefined {
    const row = this.db.get<SwitchOperationRow>(`SELECT * FROM conversation_switch_operations WHERE id = ?`, [operationId]);
    return row ? mapSwitchOperation(row) : undefined;
  }

  getSwitchBySubmission(submissionId: string): ConversationSwitchOperationRecord | undefined {
    const row = this.db.get<SwitchOperationRow>(`SELECT * FROM conversation_switch_operations WHERE submission_id = ?`, [submissionId]);
    return row ? mapSwitchOperation(row) : undefined;
  }

  /** 已确认消息共用历史写入；只接受完整原生身份链，不把尚未发送的本地草稿变成模型事实。 */
  confirmUserMessageHistory(messageId: string): ConversationModelHistoryRecord | null {
    return this.db.transaction(() => {
      /** 从完整消息取得正文和展示信息，避免使用有界 Provider 预览补历史。 */
      const message = this.db.get<{
        conversation_id: string;
        content: string;
        metadata_json: string;
        provider_item_id: string;
        created_at: string;
        turn_id: string;
        segment_id: string;
        submission_id: string | null;
        input_json: string | null;
      }>(
        `SELECT message.conversation_id, message.content, message.metadata_json, message.provider_item_id, message.created_at,
                turn.id AS turn_id, segment.id AS segment_id,
                submission.id AS submission_id, submission.input_json
           FROM conversation_messages AS message
           JOIN conversation_turns AS turn
             ON turn.conversation_id = message.conversation_id AND turn.provider_thread_id = message.provider_thread_id
            AND turn.provider_turn_id = message.provider_turn_id
           JOIN conversation_runtime_segments AS segment
             ON segment.conversation_id = message.conversation_id AND segment.native_session_id = message.provider_thread_id
           LEFT JOIN conversation_submissions AS submission
             ON submission.conversation_id = message.conversation_id AND submission.client_message_id = message.client_message_id
            AND (submission.id = turn.client_submission_id OR submission.provider_turn_id = message.provider_turn_id)
          WHERE message.id = ? AND message.role = 'user' AND message.provider_item_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM conversation_migration_mappings
               WHERE source_kind = 'conversation_message' AND source_identity = message.id AND target_kind = 'model_history'
            )
          ORDER BY (submission.id = turn.client_submission_id) DESC, submission.created_at DESC, submission.id DESC LIMIT 1`,
        [messageId],
      );
      if (!message) return null;
      /** 原提交保存模型输入；完整消息保存用户所见正文及附件等展示内容。 */
      const input = parseJsonRecord(message.input_json);
      if (input.internalOperation === true) return null;
      /** 展示元数据仅取已有用户内容字段，不把内部来源信息带入模型上下文。 */
      const metadata = parseJsonRecord(message.metadata_json);
      /** 实施计划等操作保留模型原文，同时继续显示已确认的短文案。 */
      const text = typeof input.text === 'string' ? input.text : message.content;
      /** 接纳、实时回显、恢复和升级都复用同一条确认历史。 */
      const history = this.appendModelHistory({
        conversationId: message.conversation_id,
        turnId: message.turn_id,
        segmentId: message.segment_id,
        role: 'user',
        submissionId: message.submission_id,
        content: {
          text,
          ...(text !== message.content ? { displayText: message.content } : {}),
          providerItemId: message.provider_item_id,
          ...Object.fromEntries(['attachments', 'taskPushLayout', 'browserComments', 'conversationContext', 'questionAnswer'].filter((key) => metadata[key] !== undefined).map((key) => [key, metadata[key]])),
        },
        confirmedAt: message.created_at,
      });
      if (message.submission_id) {
        this.db.execute(`UPDATE conversation_submissions SET model_history_sequence = COALESCE(model_history_sequence, ?) WHERE id = ?`, [history.sequence, message.submission_id]);
      }
      return history;
    });
  }

  /** 写入确认历史；用户输入按提交或原生消息身份复用，正文相同的不同发送仍各自保留。 */
  appendModelHistory(input: {
    conversationId: string;
    turnId: string;
    segmentId: string;
    role: 'user' | 'assistant' | 'tool';
    content: unknown;
    submissionId?: string | null;
    reasoningSource?: unknown;
    toolPairId?: string | null;
    capabilityLoss?: unknown;
    confirmedAt: string;
  }): ConversationModelHistoryRecord {
    return this.db.transaction(() => {
      if (input.role === 'user') {
        /** 本地提交或同轮原生消息均可确认身份；旧问题答复的原生身份保存在来源字段中。 */
        const providerItemId = stringOrNull(parseJsonRecord(input.content).providerItemId) ?? stringOrNull(parseJsonRecord(input.reasoningSource).itemId);
        /** 仅复用用户历史，不把同一提交的模型回复或工具活动合并进来。 */
        const existing = this.db.get<ModelHistoryRow>(
          `SELECT * FROM conversation_model_history
          WHERE conversation_id = ? AND role = 'user'
            AND (submission_id = ? OR (turn_id = ? AND segment_id = ? AND (
              CASE WHEN json_valid(content_json) THEN json_extract(content_json, '$.providerItemId') END = ?
              OR CASE WHEN json_valid(reasoning_source_json) THEN json_extract(reasoning_source_json, '$.itemId') END = ?
            )))
          ORDER BY sequence LIMIT 1`,
          [input.conversationId, input.submissionId ?? null, input.turnId, input.segmentId, providerItemId, providerItemId],
        );
        if (existing) {
          // 回显可能先于发送回执写入；沿用历史序号补齐提交身份，避免冷开时丢失客户端关联。
          if (!existing.submission_id && input.submissionId) {
            this.db.execute(`UPDATE conversation_model_history SET submission_id = ? WHERE id = ?`, [input.submissionId, existing.id]);
            existing.submission_id = input.submissionId;
          }
          const record = mapModelHistory(existing);
          this.registerModelHistoryTranscript(record, input);
          return record;
        }
      }
      const sequence = this.nextSequence(input.conversationId, 'model_history_sequence');
      const id = `conversation_model_history_${randomId(12)}`;
      /** 工具预览逐字相同时只保留结果引用，调用者提供的其他字段继续原样写入。 */
      let storedContent = input.content;
      if (input.role === 'tool' && input.toolPairId && input.content && typeof input.content === 'object' && !Array.isArray(input.content)) {
        const { projection, ...reference } = parseJsonRecord(input.content);
        if (typeof projection === 'string' && typeof reference.handle === 'string') {
          const result = this.getToolResult(reference.handle);
          if (result?.conversationId === input.conversationId && result.toolPairId === input.toolPairId && parseJsonRecord(result.projectionJson).text === projection) {
            storedContent = reference;
          }
        }
      }
      this.db.execute(
        `INSERT INTO conversation_model_history
       (id, conversation_id, sequence, turn_id, submission_id, segment_id, role, content_json,
        reasoning_source_json, tool_pair_id, capability_loss_json, confirmed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.conversationId,
          sequence,
          input.turnId,
          input.submissionId ?? null,
          input.segmentId,
          input.role,
          JSON.stringify(storedContent),
          input.reasoningSource === undefined ? null : JSON.stringify(input.reasoningSource),
          input.toolPairId ?? null,
          input.capabilityLoss === undefined ? null : JSON.stringify(input.capabilityLoss),
          input.confirmedAt,
        ],
      );
      const record = this.modelHistoryById(id)!;
      this.registerModelHistoryTranscript(record, input);
      return record;
    });
  }

  confirmedModelHistory(conversationId: string, throughSequence?: number): ConversationModelHistoryRecord[] {
    const clause = throughSequence === undefined ? '' : ' AND sequence <= ?';
    const params = throughSequence === undefined ? [conversationId] : [conversationId, throughSequence];
    return this.db.select<ModelHistoryRow>(`SELECT ${modelHistoryReadColumns} FROM conversation_model_history WHERE conversation_id = ?${clause} ORDER BY sequence`, params).map(mapModelHistory);
  }

  modelHistoryByProviderItem(conversationId: string, providerItemId: string, itemType: string): ConversationModelHistoryRecord | undefined {
    const row = this.db.get<ModelHistoryRow>(
      `SELECT *
         FROM conversation_model_history
        WHERE conversation_id = ?
          AND json_valid(reasoning_source_json)
          AND json_extract(reasoning_source_json, '$.itemId') = ?
          AND json_extract(reasoning_source_json, '$.itemType') = ?
        ORDER BY sequence DESC
        LIMIT 1`,
      [conversationId, providerItemId, itemType],
    );
    return row ? mapModelHistory(row) : undefined;
  }

  recordPortableContext(input: {
    id?: string;
    conversationId: string;
    throughModelHistorySequence: number;
    targetExecutionSnapshotId: string;
    status: 'ready' | 'compacting' | 'compacted' | 'failed';
    content: unknown;
    artifactRef?: ArtifactRef | null;
    capabilityLosses: unknown;
    estimatedInputTokens: number | null;
    occurredAt: string;
  }): string {
    const id = input.id ?? `conversation_portable_context_${randomId(12)}`;
    this.db.execute(
      `INSERT INTO conversation_portable_contexts
       (id, conversation_id, through_model_history_sequence, target_execution_snapshot_id, status,
        content_json, artifact_ref_json, capability_loss_json, estimated_input_tokens, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.conversationId,
        input.throughModelHistorySequence,
        input.targetExecutionSnapshotId,
        input.status,
        JSON.stringify(input.content),
        input.artifactRef ? JSON.stringify(input.artifactRef) : null,
        JSON.stringify(input.capabilityLosses),
        input.estimatedInputTokens,
        input.occurredAt,
        input.occurredAt,
      ],
    );
    return id;
  }

  portableContextArtifact(inputId: string): { conversationId: string; artifactRef: ArtifactRef | null } | undefined {
    const row = this.db.get<{ conversation_id: string; artifact_ref_json: string | null }>(`SELECT conversation_id, artifact_ref_json FROM conversation_portable_contexts WHERE id = ?`, [inputId]);
    if (!row) return undefined;
    return { conversationId: row.conversation_id, artifactRef: row.artifact_ref_json ? (JSON.parse(row.artifact_ref_json) as ArtifactRef) : null };
  }

  updatePortableContext(input: { id: string; status: 'ready' | 'compacting' | 'compacted' | 'failed'; content: unknown; artifactRef?: ArtifactRef | null; updatedAt: string }): void {
    if (input.artifactRef === undefined) {
      this.db.execute(`UPDATE conversation_portable_contexts SET status = ?, content_json = ?, updated_at = ? WHERE id = ?`, [input.status, JSON.stringify(input.content), input.updatedAt, input.id]);
      return;
    }
    this.db.execute(`UPDATE conversation_portable_contexts SET status = ?, content_json = ?, artifact_ref_json = ?, updated_at = ? WHERE id = ?`, [
      input.status,
      JSON.stringify(input.content),
      input.artifactRef ? JSON.stringify(input.artifactRef) : null,
      input.updatedAt,
      input.id,
    ]);
  }

  recordContextCheckpoint(input: {
    conversationId: string;
    portableContextId: string;
    routeFingerprint: string;
    throughModelHistorySequence: number;
    requestUsageId: string | null;
    summary: unknown;
    status: 'completed' | 'failed';
    occurredAt: string;
  }): string {
    const existing = this.db.get<{ id: string }>(
      `SELECT id FROM conversation_context_checkpoints
        WHERE conversation_id = ? AND route_fingerprint = ? AND through_model_history_sequence = ?`,
      [input.conversationId, input.routeFingerprint, input.throughModelHistorySequence],
    );
    const id = existing?.id ?? `conversation_context_checkpoint_${randomId(12)}`;
    this.db.execute(
      `INSERT INTO conversation_context_checkpoints
       (id, conversation_id, portable_context_id, route_fingerprint, through_model_history_sequence,
        request_usage_id, summary_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id, route_fingerprint, through_model_history_sequence) DO UPDATE SET
         portable_context_id = excluded.portable_context_id,
         request_usage_id = excluded.request_usage_id,
         summary_json = excluded.summary_json,
         status = excluded.status,
         updated_at = excluded.updated_at
       WHERE conversation_context_checkpoints.status <> 'completed' OR excluded.status = 'completed'`,
      [id, input.conversationId, input.portableContextId, input.routeFingerprint, input.throughModelHistorySequence, input.requestUsageId, JSON.stringify(input.summary), input.status, input.occurredAt, input.occurredAt],
    );
    return id;
  }

  /** 只读取当前路由已完成、且仍在确认历史水位内的压缩结果。 */
  latestCompletedContextCheckpoint(conversationId: string, routeFingerprint: string, throughSequence: number, allowLegacy: boolean) {
    return this.db.get<{ id: string; throughSequence: number; contentJson: string; artifactRefJson: string | null }>(
      `SELECT context.id, checkpoint.through_model_history_sequence AS throughSequence, context.content_json AS contentJson, context.artifact_ref_json AS artifactRefJson
         FROM conversation_context_checkpoints AS checkpoint
         JOIN conversation_portable_contexts AS context ON context.id = checkpoint.portable_context_id
          AND context.conversation_id = checkpoint.conversation_id AND context.through_model_history_sequence = checkpoint.through_model_history_sequence
        WHERE checkpoint.conversation_id = ? AND checkpoint.route_fingerprint = ? AND checkpoint.through_model_history_sequence <= ?
          AND checkpoint.status = 'completed' AND context.status = 'compacted'
          AND (? = 1 OR json_extract(checkpoint.summary_json, '$.summarizedPrefix') = 1)
        ORDER BY checkpoint.through_model_history_sequence DESC LIMIT 1`,
      [conversationId, routeFingerprint, throughSequence, allowLegacy ? 1 : 0],
    );
  }

  appendProcessItem(input: {
    conversationId: string;
    turnId: string;
    segmentId: string;
    kind: ConversationProcessKind;
    status: 'in_progress' | 'completed' | 'failed';
    title: string;
    detail: unknown;
    sourceEventId?: string | null;
    startedAt: string;
    completedAt?: string | null;
  }): ConversationProcessItemRecord {
    return this.db.transaction(() => {
      const existing = input.sourceEventId ? this.processItemBySourceEventId(input.segmentId, input.sourceEventId) : undefined;
      if (existing) {
        this.db.execute(
          `UPDATE conversation_process_items
            SET status = ?, title = ?, detail_json = ?, completed_at = COALESCE(?, completed_at)
          WHERE id = ?`,
          [input.status, input.title, JSON.stringify(input.detail), input.completedAt ?? null, existing.id],
        );
        const record = this.processItemById(existing.id)!;
        this.registerProcessTranscript(record, input.detail);
        return record;
      }
      const processSequence = this.nextSequence(input.conversationId, 'process_sequence');
      const id = `conversation_process_${randomId(12)}`;
      this.db.execute(
        `INSERT INTO conversation_process_items
       (id, conversation_id, turn_id, segment_id, process_sequence, kind, status, title,
        detail_json, source_event_id, started_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, input.conversationId, input.turnId, input.segmentId, processSequence, input.kind, input.status, input.title, JSON.stringify(input.detail), input.sourceEventId ?? null, input.startedAt, input.completedAt ?? null],
      );
      const record = this.processItemById(id)!;
      this.registerProcessTranscript(record, input.detail);
      return record;
    });
  }

  /** 按运行分段和调用身份恢复过程，供后续结果补齐同一条调用。 */
  processItemBySourceEventId(segmentId: string, sourceEventId: string): ConversationProcessItemRecord | undefined {
    const row = this.db.get<ProcessItemRow>(`SELECT * FROM conversation_process_items WHERE segment_id = ? AND source_event_id = ?`, [segmentId, sourceEventId]);
    return row ? mapProcessItem(row) : undefined;
  }

  /** 轮次中断时收口该轮残留的进行中过程项，避免历史界面长期误报运行中。 */
  settleInProgressProcessItems(conversationId: string, turnId: string, completedAt: string): void {
    this.db.execute(
      `UPDATE conversation_process_items
          SET status = 'interrupted', completed_at = COALESCE(completed_at, ?)
        WHERE conversation_id = ? AND turn_id = ? AND status = 'in_progress'`,
      [completedAt, conversationId, turnId],
    );
  }

  /** 同一工具调用只保存首个完整结果；后续完成通知复用其不可变句柄。 */
  recordToolResult(input: ConversationToolResultRecord): ConversationToolResultRecord {
    /** 句柄不能被另一调用、轮次或内容重新占用。 */
    const existing = this.getToolResult(input.handle);
    if (existing) {
      if (
        existing.conversationId !== input.conversationId ||
        existing.turnId !== input.turnId ||
        existing.segmentId !== input.segmentId ||
        existing.toolPairId !== input.toolPairId ||
        existing.sha256 !== input.sha256 ||
        existing.relativePath !== input.relativePath
      ) {
        throw new Error(`工具结果句柄发生身份冲突：${input.handle}`);
      }
      return existing;
    }
    this.db.execute(
      `INSERT INTO conversation_tool_results
       (handle, conversation_id, turn_id, segment_id, tool_pair_id, relative_path, sha256,
        byte_length, mime_type, projection_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id, tool_pair_id) DO NOTHING`,
      [input.handle, input.conversationId, input.turnId, input.segmentId, input.toolPairId, input.relativePath, input.sha256, input.byteLength, input.mimeType, input.projectionJson, input.createdAt],
    );
    return this.getToolResultByPair(input)!;
  }

  /** 按会话和调用编号复用结果，同时拒绝跨轮次、跨运行分段的编号冲突。 */
  getToolResultByPair(input: Pick<ConversationToolResultRecord, 'conversationId' | 'turnId' | 'segmentId' | 'toolPairId'>): ConversationToolResultRecord | undefined {
    /** 唯一键覆盖正常重复通知和并发归档。 */
    const row = this.db.get<ToolResultRow>(`SELECT * FROM conversation_tool_results WHERE conversation_id = ? AND tool_pair_id = ?`, [input.conversationId, input.toolPairId]);
    if (row && (row.turn_id !== input.turnId || row.segment_id !== input.segmentId)) {
      throw new Error(`工具结果调用编号发生身份冲突：${input.toolPairId}`);
    }
    return row ? mapToolResult(row) : undefined;
  }

  getToolResult(handle: string): ConversationToolResultRecord | undefined {
    const row = this.db.get<ToolResultRow>(`SELECT * FROM conversation_tool_results WHERE handle = ?`, [handle]);
    return row ? mapToolResult(row) : undefined;
  }

  observeModelRequest(input: Omit<ConversationModelRequestUsageRecord, 'id' | 'requestSequence'> & { observationIdentity?: string }): ConversationModelRequestUsageRecord {
    const id = input.observationIdentity ? conversationModelRequestId(input.conversationId, input.observationIdentity) : `conversation_model_request_${randomId(12)}`;
    const existing = this.modelRequestById(id);
    if (existing) return existing;
    const requestSequence = this.nextSequence(input.conversationId, 'model_request_sequence');
    this.db.execute(
      `INSERT INTO conversation_model_requests
       (id, conversation_id, turn_id, segment_id, request_kind, request_sequence, model_id,
        context_window, input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens,
        reasoning_output_tokens, total_tokens, estimated_usd, usage_complete, provider_request_id,
        first_visible_output_at, first_text_output_at, completed_at, measurement_complete, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.conversationId,
        input.turnId,
        input.segmentId,
        input.requestKind,
        requestSequence,
        input.modelId,
        input.contextWindow,
        input.inputTokens,
        input.cachedInputTokens,
        input.cacheWriteInputTokens,
        input.outputTokens,
        input.reasoningOutputTokens,
        input.totalTokens,
        input.estimatedUsd,
        input.usageComplete ? 1 : 0,
        input.providerRequestId,
        input.firstVisibleOutputAt,
        input.firstTextOutputAt,
        input.completedAt,
        input.measurementComplete ? 1 : 0,
        input.occurredAt,
      ],
    );
    return this.modelRequestById(id)!;
  }

  /** 读取同一产品轮次已经确认的真实模型请求，供 Provider 的增量用量事件恢复请求边界。 */
  listModelRequestsForTurn(conversationId: string, turnId: string): ConversationModelRequestUsageRecord[] {
    return this.db.select<ModelRequestRow>(`SELECT * FROM conversation_model_requests WHERE conversation_id = ? AND turn_id = ? ORDER BY request_sequence`, [conversationId, turnId]).map(mapModelRequest);
  }

  /**
   * 读取该模型最近一次真实下发过的档位配置，供设置页展示「最近一次实际发送」。
   * 只读配置证据，不参与任何判定；读不出来就返回 null，界面显示"暂无记录"。
   * ponytail: 直接按 json 字段扫配置证据表（本机量级几万行、毫秒级）；真到百万行再补生成列与索引。
   */
  latestReasoningConfiguration(sourceId: string, modelId: string): { effort: string | null; observedAt: string } | null {
    const row = this.db.get<{ configuration_json: string; observed_at: string }>(
      `SELECT configuration_json, observed_at FROM conversation_config_evidence
        WHERE json_extract(configuration_json, '$.model') = ? AND json_extract(configuration_json, '$.sourceId') = ?
        ORDER BY observed_at DESC, id DESC LIMIT 1`,
      [modelId, sourceId],
    );
    if (!row) return null;
    let level: unknown = null;
    try {
      level = (JSON.parse(row.configuration_json) as Record<string, unknown>).thinkingLevel ?? null;
    } catch {
      // 配置证据损坏时只当没有记录，不让设置页因为一条坏行打不开。
      return null;
    }
    return { effort: typeof level === 'string' && level.trim() ? level.trim() : null, observedAt: row.observed_at };
  }

  /** 历史补价只接纳同一原生轮次的唯一已确认配置；降档或冲突的轮次保持未知。 */
  codexTurnPricingContext(conversationId: string, threadId: string, providerTurnId: string): { model: string; serviceTier: string | null } | null {
    /** 精确轮次关联配置证据和提交记录，不使用当前会话设置。 */
    const rows = this.db.select<{ configuration_json: string; input_json: string }>(
      `SELECT e.configuration_json, s.input_json FROM conversation_config_evidence e
       JOIN conversation_turns t ON t.id = e.turn_id
       JOIN conversation_submissions s ON s.id = t.client_submission_id
       WHERE t.conversation_id = ? AND t.provider_thread_id = ? AND t.provider_turn_id = ? AND e.layer = 'runtime_acknowledged' AND e.mismatch = 0`,
      [conversationId, threadId, providerTurnId],
    );
    /** 多条相同配置可重复确认，不同配置不能套用到整个轮次。 */
    const contexts = new Map<string, { model: string; serviceTier: string | null }>();
    for (const row of rows) {
      /** 存储 JSON 也经过结构校验，缺失字段不是普通档位。 */
      const configuration = parseJsonRecord(row.configuration_json);
      /** 降档标记没有逐请求边界，因此不推测哪一笔仍为快速档位。 */
      const submission = parseJsonRecord(row.input_json);
      if (
        submission.serviceTierDowngrade ||
        typeof configuration.modelId !== 'string' ||
        !Object.prototype.hasOwnProperty.call(configuration, 'serviceTier') ||
        (configuration.serviceTier !== null && typeof configuration.serviceTier !== 'string')
      )
        return null;
      /** 仅暴露计价必要的模型和服务档位。 */
      const context = { model: configuration.modelId, serviceTier: configuration.serviceTier as string | null };
      contexts.set(JSON.stringify(context), context);
    }
    return contexts.size === 1 ? [...contexts.values()][0]! : null;
  }

  /** 压缩完成项可能晚于用量到达；仅修正其起止范围内的请求，避免吞掉同轮普通回答的容量回报。 */
  markModelRequestsAsContextCompaction(conversationId: string, turnId: string, startedAt: string, completedAt: string): void {
    this.db.execute(
      `UPDATE conversation_model_requests
          SET request_kind = 'context_compaction'
        WHERE conversation_id = ? AND turn_id = ? AND request_kind <> 'context_compaction'
          AND occurred_at >= ? AND occurred_at <= ?`,
      [conversationId, turnId, startedAt, completedAt],
    );
  }

  enrichModelRequest(id: string, input: { contextWindow?: number | null; estimatedUsd?: number | null }): ConversationModelRequestUsageRecord | undefined {
    const existing = this.modelRequestById(id);
    if (!existing) return undefined;
    this.db.execute(
      `UPDATE conversation_model_requests
          SET context_window = CASE WHEN context_window IS NULL THEN ? ELSE context_window END,
              estimated_usd = CASE WHEN estimated_usd IS NULL THEN ? ELSE estimated_usd END
        WHERE id = ?`,
      [input.contextWindow ?? null, input.estimatedUsd ?? null, id],
    );
    return this.modelRequestById(id);
  }

  attachModelRequestMeasurement(
    id: string,
    input: {
      providerRequestId: string;
      firstVisibleOutputAt: string | null;
      firstTextOutputAt: string | null;
      completedAt: string;
      measurementComplete: boolean;
    },
  ): ConversationModelRequestUsageRecord | undefined {
    const existing = this.modelRequestById(id);
    if (!existing || existing.providerRequestId !== null) return existing;
    this.db.execute(
      `UPDATE conversation_model_requests
          SET provider_request_id = ?,
              first_visible_output_at = COALESCE(?, first_visible_output_at),
              first_text_output_at = COALESCE(?, first_text_output_at),
              completed_at = ?,
              measurement_complete = CASE WHEN measurement_complete = 1 OR ? = 1 THEN 1 ELSE 0 END
        WHERE id = ? AND provider_request_id IS NULL`,
      [input.providerRequestId, input.firstVisibleOutputAt, input.firstTextOutputAt, input.completedAt, input.measurementComplete ? 1 : 0, id],
    );
    return this.modelRequestById(id);
  }

  appendConfigEvidence(input: {
    conversationId: string;
    turnId?: string | null;
    submissionId?: string | null;
    segmentId?: string | null;
    layer: ConversationConfigEvidenceLayer;
    configuration: unknown;
    evidence: unknown;
    mismatch?: boolean;
    observedAt: string;
  }): string {
    const id = `conversation_config_evidence_${randomId(12)}`;
    this.db.execute(
      `INSERT INTO conversation_config_evidence
       (id, conversation_id, turn_id, submission_id, segment_id, layer, configuration_json,
        evidence_json, mismatch, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.conversationId, input.turnId ?? null, input.submissionId ?? null, input.segmentId ?? null, input.layer, JSON.stringify(input.configuration), JSON.stringify(input.evidence), input.mismatch ? 1 : 0, input.observedAt],
    );
    return id;
  }

  /** 持久保留正常结束轮次的资源采集依据，历史读取可据此确认空清单。 */
  recordResourceUsageCapture(conversationId: string, turnId: string, occurredAt: string): void {
    /** 轮次 ID 已由本地仓储分配，用同一主键接续重放。 */
    const id = `${conversationResourceCapturePrefix}${turnId}`;
    if (this.db.get('SELECT 1 FROM conversation_timeline_events WHERE id = ?', [id])) return;
    this.db.execute(
      `INSERT INTO conversation_timeline_events (id, conversation_id, sequence, event_kind, turn_id, payload_json, occurred_at)
       VALUES (?, ?, ?, 'resource_usage_captured', ?, '{}', ?)`,
      [id, conversationId, this.nextSequence(conversationId, 'timeline_sequence'), turnId, occurredAt],
    );
  }

  /** 已补齐的统计失败不再影响用量范围。 */
  listUsageWriteFailures(): ConversationUsageWriteFailure[] {
    return this.db.select(
      `SELECT json_extract(payload_json, '$.providerId') AS providerId,
              json_extract(payload_json, '$.projectId') AS projectId,
              json_extract(payload_json, '$.model') AS model,
              updated_at AS occurredAt
       FROM conversation_persistent_warnings
       WHERE resolved_at IS NULL AND warning_kind GLOB 'usage_write_failed:*' AND json_valid(payload_json)
       ORDER BY updated_at, id`,
    );
  }

  persistWarning(input: { conversationId: string; warningKind: string; payload: unknown; occurredAt: string }): ConversationPersistentWarningRecord {
    const sequence = this.nextSequence(input.conversationId, 'sync_event_sequence');
    const existing = this.db.get<PersistentWarningRow>(`SELECT * FROM conversation_persistent_warnings WHERE conversation_id = ? AND warning_kind = ? AND resolved_at IS NULL`, [input.conversationId, input.warningKind]);
    if (existing) {
      this.db.execute(`UPDATE conversation_persistent_warnings SET payload_json = ?, last_event_seq = ?, updated_at = ? WHERE id = ?`, [JSON.stringify(input.payload), sequence, input.occurredAt, existing.id]);
      return this.warningById(existing.id)!;
    }
    const id = `conversation_warning_${randomId(12)}`;
    this.db.execute(
      `INSERT INTO conversation_persistent_warnings
       (id, conversation_id, warning_kind, payload_json, first_event_seq, last_event_seq, created_at, updated_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [id, input.conversationId, input.warningKind, JSON.stringify(input.payload), sequence, sequence, input.occurredAt, input.occurredAt],
    );
    return this.warningById(id)!;
  }

  resolveWarning(conversationId: string, warningKind: string, occurredAt: string): boolean {
    const existing = this.db.get<PersistentWarningRow>(
      `SELECT * FROM conversation_persistent_warnings
        WHERE conversation_id = ? AND warning_kind = ? AND resolved_at IS NULL`,
      [conversationId, warningKind],
    );
    if (!existing) return false;
    const sequence = this.nextSequence(conversationId, 'sync_event_sequence');
    this.db.execute(
      `UPDATE conversation_persistent_warnings
          SET last_event_seq = ?, updated_at = ?, resolved_at = ?
        WHERE id = ? AND resolved_at IS NULL`,
      [sequence, occurredAt, occurredAt, existing.id],
    );
    return true;
  }

  nextSyncEventSequence(conversationId: string): number {
    return this.nextSequence(conversationId, 'sync_event_sequence');
  }

  pauseQueuedAfterConfigurationMismatch(conversationId: string, acceptedSubmissionId: string, evidence: unknown, occurredAt: string): void {
    this.db.execute(
      `UPDATE conversation_submissions
          SET status = 'paused', paused_reason = 'configuration_mismatch', submission_outcome = 'paused', updated_at = ?
        WHERE conversation_id = ? AND id <> ? AND status = 'queued'`,
      [occurredAt, conversationId, acceptedSubmissionId],
    );
    this.persistWarning({ conversationId, warningKind: 'configuration_mismatch', payload: evidence, occurredAt });
  }

  pauseQueueBehindHead(conversationId: string, headSubmissionId: string, occurredAt: string): void {
    this.db.execute(
      `UPDATE conversation_submissions
          SET status = 'paused', paused_reason = 'blocked_by_head', submission_outcome = 'paused', updated_at = ?
        WHERE conversation_id = ? AND id <> ? AND status = 'queued' AND provider_turn_id IS NULL`,
      [occurredAt, conversationId, headSubmissionId],
    );
  }

  resumeQueueBlockedByHead(conversationId: string, occurredAt: string): void {
    // 尚未派发且只因切换占用而暂停的消息，在切换收口后也应回到队列。
    this.db.execute(
      `UPDATE conversation_submissions
          SET status = 'queued', paused_reason = NULL, error_json = NULL, submission_outcome = 'queued', updated_at = ?
        WHERE conversation_id = ? AND status = 'paused' AND provider_turn_id IS NULL
          AND (paused_reason = 'blocked_by_head'
            OR (paused_reason IN ('preflight_failed', 'recovery_required') AND dispatched_at IS NULL
              AND json_extract(error_json, '$.code') = 'ZEUS_CONVERSATION_SWITCH_IN_PROGRESS'
              AND NOT EXISTS (SELECT 1 FROM conversation_switch_operations
                WHERE conversation_id = conversation_submissions.conversation_id AND state IN ('preflight', 'provisional', 'outcome_unknown'))))`,
      [occurredAt, conversationId],
    );
  }

  snapshot(conversationId: string, turnId?: string | null): ConversationUnifiedSnapshot {
    return {
      conversationSchemaGeneration,
      throughEventSeq: this.db.get<{ sync_event_sequence: number }>(`SELECT sync_event_sequence FROM conversation_sequence_counters WHERE conversation_id = ?`, [conversationId])?.sync_event_sequence ?? 0,
      currentSegment: this.currentSegment(conversationId),
      segments: this.listSegments(conversationId),
      executionSnapshots: this.db.select<ExecutionSnapshotRow>(`SELECT * FROM conversation_execution_snapshots WHERE conversation_id = ? ORDER BY created_at, id`, [conversationId]).map(mapExecutionSnapshot),
      modelHistory: this.confirmedModelHistory(conversationId),
      process: this.db.select<ProcessItemRow>(`SELECT * FROM conversation_process_items WHERE conversation_id = ? ORDER BY process_sequence`, [conversationId]).map(mapProcessItem),
      usage: this.usageSnapshot(conversationId, turnId),
      warnings: this.db.select<PersistentWarningRow>(`SELECT * FROM conversation_persistent_warnings WHERE conversation_id = ? AND resolved_at IS NULL ORDER BY first_event_seq`, [conversationId]).map(mapPersistentWarning),
      configurationEvidence: this.db.select<ConfigEvidenceRow>(`SELECT * FROM conversation_config_evidence WHERE conversation_id = ? ORDER BY observed_at, id`, [conversationId]).map(mapConfigEvidence),
    };
  }

  usageSnapshot(conversationId: string, turnId?: string | null): ConversationUsageSnapshot {
    return readConversationUsageSnapshot(this.db, conversationId, turnId);
  }

  sessionMetrics(conversationId: string, turnId?: string | null): ConversationSessionMetricsSnapshot {
    return readConversationSessionMetrics(this.db, conversationId, turnId);
  }

  /** 读取具备完整文本计时且未混入交互等待的请求，保留原始 Token 与费用记录。 */
  listOutputRateMeasurements(): ConversationOutputRateMeasurement[] {
    const rows = this.db.select<{
      conversation_id: string;
      provider_thread_id: string;
      provider_turn_id: string;
      request_id: string;
      provider_request_id: string | null;
      model_id: string;
      output_tokens: number;
      reasoning_output_tokens: number;
      first_text_output_at: string;
      completed_at: string;
    }>(
      `SELECT r.conversation_id, t.provider_thread_id, t.provider_turn_id, r.id AS request_id, r.provider_request_id, r.model_id,
              r.output_tokens, r.reasoning_output_tokens, r.first_text_output_at, r.completed_at
         FROM conversation_model_requests r
         JOIN conversation_turns t ON t.id = r.turn_id
        WHERE ${outputRateMeasurementCondition}
          AND t.provider_thread_id IS NOT NULL AND t.provider_turn_id IS NOT NULL
        ORDER BY r.request_sequence`,
    );
    return rows.flatMap((row) => {
      const sample = outputRateSample(row.output_tokens, row.reasoning_output_tokens, row.first_text_output_at, row.completed_at);
      return sample
        ? [{ conversationId: row.conversation_id, providerThreadId: row.provider_thread_id, providerTurnId: row.provider_turn_id, requestId: row.request_id, providerRequestId: row.provider_request_id, modelId: row.model_id, ...sample }]
        : [];
    });
  }

  private requireOpenSwitch(operationId: string): ConversationSwitchOperationRecord {
    const operation = this.getSwitch(operationId);
    if (!operation || !isOpenSwitch(operation)) throw new Error(`运行分段切换操作不可继续：${operationId}`);
    return operation;
  }

  private openSwitchByConversation(conversationId: string): ConversationSwitchOperationRecord | undefined {
    const row = this.db.get<SwitchOperationRow>(
      `SELECT * FROM conversation_switch_operations
        WHERE conversation_id = ? AND state IN ('preflight', 'provisional', 'outcome_unknown')
        ORDER BY created_at, id
        LIMIT 1`,
      [conversationId],
    );
    return row ? mapSwitchOperation(row) : undefined;
  }

  private reconcileSwitchSlot(conversationId: string, occurredAt: string, allowedSubmissionId?: string): void {
    const openSwitch = this.openSwitchByConversation(conversationId);
    if (openSwitch) {
      if (openSwitch.submissionId === allowedSubmissionId) return;
      const owner = this.db.get<{ status: string }>(`SELECT status FROM conversation_submissions WHERE id = ? AND conversation_id = ?`, [openSwitch.submissionId, conversationId]);
      if (owner && (owner.status === 'cancelled' || owner.status === 'deleted')) {
        this.cancelOpenSwitch(openSwitch, 'terminal_submission_recovery', occurredAt);
      } else {
        throw conversationSwitchBusyError(conversationId);
      }
    }
    const staleProvisional = this.provisionalSegment(conversationId);
    if (!staleProvisional) return;
    const owner = staleProvisional.provisionalForSubmissionId
      ? this.db.get<{ status: string }>(`SELECT status FROM conversation_submissions WHERE id = ? AND conversation_id = ?`, [staleProvisional.provisionalForSubmissionId, conversationId])
      : undefined;
    if (!owner || (owner.status !== 'cancelled' && owner.status !== 'deleted')) throw conversationSwitchBusyError(conversationId);
    this.db.execute(
      `UPDATE conversation_runtime_segments
          SET state = 'abandoned', sealed_at = ?, seal_reason = 'terminal_submission_recovery', updated_at = ?
        WHERE id = ? AND state = 'provisional'`,
      [occurredAt, occurredAt, staleProvisional.id],
    );
  }

  private cancelOpenSwitch(operation: ConversationSwitchOperationRecord, reason: 'submission_deleted' | 'submission_cancelled' | 'terminal_submission_recovery', occurredAt: string): void {
    const target = this.segmentById(operation.targetSegmentId);
    if (!target || target.conversationId !== operation.conversationId || (target.state !== 'provisional' && target.state !== 'abandoned')) {
      throw Object.assign(new Error('开放切换的候选运行分段状态不一致，不能安全取消。'), { code: 'ZEUS_CONVERSATION_SWITCH_STATE_CONFLICT' as const });
    }
    if (target.state === 'provisional') {
      this.db.execute(
        `UPDATE conversation_runtime_segments
            SET state = 'abandoned', sealed_at = ?, seal_reason = ?, updated_at = ?
          WHERE id = ? AND state = 'provisional'`,
        [occurredAt, reason, occurredAt, target.id],
      );
    }
    this.db.execute(
      `UPDATE conversation_switch_operations
          SET state = 'cancelled', failure_json = ?, updated_at = ?, resolved_at = ?
        WHERE id = ? AND state IN ('preflight', 'provisional', 'outcome_unknown')`,
      [JSON.stringify({ code: 'ZEUS_CONVERSATION_SWITCH_CANCELLED', reason }), occurredAt, occurredAt, operation.id],
    );
  }

  /** 把确认历史关联到首次出现时已经确定的显示身份与位置。 */
  private registerModelHistoryTranscript(
    record: ConversationModelHistoryRecord,
    input: {
      conversationId: string;
      turnId: string;
      segmentId: string;
      role: 'user' | 'assistant' | 'tool';
      content: unknown;
      submissionId?: string | null;
      reasoningSource?: unknown;
      toolPairId?: string | null;
      capabilityLoss?: unknown;
      confirmedAt: string;
    },
  ): void {
    // 接纳已保存完整模型输入，只有可见输入取得时间线身份。
    if (record.role === 'user' && record.submissionId && !this.db.get(`SELECT 1 FROM conversation_model_history WHERE id = ? AND ${modelHistoryVisibleInTranscriptSql}`, [record.id])) return;
    const content = parseJsonRecord(input.content);
    const reasoning = parseJsonRecord(input.reasoningSource);
    const managedKinds = ['pi', 'copilot', 'antigravity', 'grok'];
    /** 工具声明与结果共享调用身份；同阶段的不同工具保持独立。 */
    const providerItemId =
      stringOrNull(content.providerItemId) ??
      stringOrNull(input.toolPairId) ??
      (managedKinds.includes(String(content.agentKind)) || managedKinds.includes(this.db.get<{ runtime_kind: string }>(`SELECT runtime_kind FROM conversation_runtime_segments WHERE id = ?`, [input.segmentId])?.runtime_kind ?? '')
        ? stringOrNull(content.stageId)
        : null) ??
      stringOrNull(reasoning.itemId) ??
      stringOrNull(reasoning.providerItemId);
    const reasoningBlock = input.role === 'assistant' && reasoning.readableSummary === true;
    const facet = input.toolPairId ? 'tool_activity' : reasoningBlock ? 'reasoning_block' : 'body';
    const clientMessageId = input.submissionId
      ? (this.db.get<{ client_message_id: string | null }>(`SELECT client_message_id FROM conversation_submissions WHERE id = ? AND conversation_id = ?`, [input.submissionId, input.conversationId])?.client_message_id ?? null)
      : null;
    const preferredEntryId = input.role === 'user' && clientMessageId ? `user-message:${clientMessageId}` : providerItemId ? providerEntryId(input.segmentId, providerItemId, facet) : `history:${record.id}`;
    const existingEnvelope = this.transcript.envelopeForEntry(input.conversationId, preferredEntryId);
    const inheritedContentRevision = existingEnvelope?.sources.find((source) => source.domain === 'provider_item' && source.sourceId === providerItemId && source.facet === facet)?.contentRevision ?? null;
    this.transcript.registerSource({
      conversationId: input.conversationId,
      sourceDomain: 'model_history',
      sourceScope: input.segmentId,
      sourceId: record.id,
      facet,
      preferredEntryId,
      kind: input.role === 'user' ? 'ordinary_input' : input.toolPairId ? 'tool_activity' : 'content',
      turnId: input.turnId,
      segmentId: input.segmentId,
      displayStageId: stringOrNull(content.stageId) ?? stringOrNull(reasoning.stageId),
      startsStage: reasoningBlock,
      firstSeenAt: input.confirmedAt,
      orderingEvidence: providerItemId ? 'provider' : 'live',
      contentHash: hashConversationTranscriptContent([input.content, input.reasoningSource, input.toolPairId, input.capabilityLoss]),
      inheritedContentRevision,
    });
  }

  /** 把过程开始、进度与终态持续更新到同一显示条目。 */
  private registerProcessTranscript(record: ConversationProcessItemRecord, detail: unknown): void {
    const detailRecord = parseJsonRecord(detail);
    const providerItemId = conversationProcessProviderItemId(record.sourceEventId);
    const facet = record.kind === 'reasoning' ? 'reasoning_block' : 'tool_activity';
    this.transcript.registerSource({
      conversationId: record.conversationId,
      sourceDomain: 'process',
      sourceScope: record.segmentId,
      sourceId: record.id,
      facet,
      preferredEntryId: providerItemId ? providerEntryId(record.segmentId, providerItemId, facet) : `process:${record.id}`,
      kind: 'tool_activity',
      turnId: record.turnId,
      segmentId: record.segmentId,
      displayStageId: stringOrNull(detailRecord.stageId),
      startsStage: record.kind === 'reasoning',
      firstSeenAt: record.startedAt,
      orderingEvidence: providerItemId ? 'provider' : 'live',
      contentHash: hashConversationTranscriptContent([record.kind, record.status, record.title, record.detailJson, record.completedAt]),
    });
  }

  /** 分配原业务集合自己的递增序号；这些序号不参与跨集合展示排序。 */
  private nextSequence(conversationId: string, column: 'timeline_sequence' | 'model_history_sequence' | 'sync_event_sequence' | 'process_sequence' | 'model_request_sequence'): number {
    this.db.execute(`INSERT OR IGNORE INTO conversation_sequence_counters (conversation_id) VALUES (?)`, [conversationId]);
    this.db.execute(`UPDATE conversation_sequence_counters SET ${column} = ${column} + 1 WHERE conversation_id = ?`, [conversationId]);
    return this.db.get<Record<typeof column, number>>(`SELECT ${column} FROM conversation_sequence_counters WHERE conversation_id = ?`, [conversationId])![column];
  }

  private projectCurrentSegmentToLegacyConversation(segment: ConversationRuntimeSegmentRecord, updatedAt: string): void {
    const snapshot = segment.executionSnapshotId ? this.getExecutionSnapshot(segment.executionSnapshotId) : undefined;
    this.db.execute(
      `UPDATE conversations
          SET provider_id = ?, provider_thread_id = ?, provider_thread_path = ?, provider_model = ?,
              provider_state = 'active', provider_protocol_version = ?, provider_binary_version = ?,
              agent_kind = ?, agent_transport = ?, model_source_id = ?, model_id = ?,
              native_session_id = ?, native_session_path = ?, permission_mode = COALESCE(?, permission_mode),
              collaboration_mode = COALESCE(?, collaboration_mode), updated_at = ?
        WHERE id = ?`,
      [
        segment.providerId,
        segment.nativeSessionId,
        segment.nativeSessionPath,
        segment.providerModel ?? snapshot?.modelId ?? null,
        segment.providerProtocolVersion,
        segment.providerBinaryVersion,
        segment.runtimeKind,
        segment.runtimeKind === 'codex' ? 'app_server' : 'rpc',
        snapshot?.connectionId ?? null,
        snapshot?.modelId ?? segment.providerModel,
        segment.nativeSessionId,
        segment.nativeSessionPath,
        snapshot?.permissionMode ?? null,
        snapshot?.collaborationMode ?? null,
        updatedAt,
        segment.conversationId,
      ],
    );
  }

  private upsertAcceptedTurn(input: { turnId: string; conversationId: string; providerThreadId: string; providerTurnId: string; submissionId: string; runtimeKind: ConversationRuntimeKind; acceptedAt: string }): void {
    this.db.execute(
      `INSERT INTO conversation_turns
       (id, conversation_id, provider_thread_id, provider_turn_id, client_submission_id, status,
        error_json, plan_json, started_at, completed_at, created_at, updated_at, agent_kind, native_run_id)
       VALUES (?, ?, ?, ?, ?, 'running', NULL, NULL, ?, NULL, ?, ?, ?, ?)
       ON CONFLICT(provider_thread_id, provider_turn_id) WHERE provider_turn_id IS NOT NULL DO UPDATE SET
         client_submission_id = excluded.client_submission_id, status = 'running', started_at = COALESCE(conversation_turns.started_at, excluded.started_at),
         completed_at = NULL, updated_at = excluded.updated_at, agent_kind = excluded.agent_kind, native_run_id = excluded.native_run_id`,
      [input.turnId, input.conversationId, input.providerThreadId, input.providerTurnId, input.submissionId, input.acceptedAt, input.acceptedAt, input.acceptedAt, input.runtimeKind, input.providerTurnId],
    );
  }

  private modelHistoryById(id: string): ConversationModelHistoryRecord | undefined {
    const row = this.db.get<ModelHistoryRow>(`SELECT ${modelHistoryReadColumns} FROM conversation_model_history WHERE id = ?`, [id]);
    return row ? mapModelHistory(row) : undefined;
  }

  private processItemById(id: string): ConversationProcessItemRecord | undefined {
    const row = this.db.get<ProcessItemRow>(`SELECT * FROM conversation_process_items WHERE id = ?`, [id]);
    return row ? mapProcessItem(row) : undefined;
  }

  private modelRequestById(id: string): ConversationModelRequestUsageRecord | undefined {
    const row = this.db.get<ModelRequestRow>(`SELECT * FROM conversation_model_requests WHERE id = ?`, [id]);
    return row ? mapModelRequest(row) : undefined;
  }

  private warningById(id: string): ConversationPersistentWarningRecord | undefined {
    const row = this.db.get<PersistentWarningRow>(`SELECT * FROM conversation_persistent_warnings WHERE id = ?`, [id]);
    return row ? mapPersistentWarning(row) : undefined;
  }
}

/** 只修复有唯一提交、分段及 Provider 轮次证据的悬空关联，保留正文、序号和消息身份。 */
export function migrateAcceptedConversationTurnReferences(db: ZeusDatabasePort): void {
  /** 接纳顺序曾使历史引用未实际插入的轮次编号。 */
  const migrationId = '20261116_accepted_conversation_turn_references';
  if (db.get('SELECT 1 FROM schema_migrations WHERE migration_id = ?', [migrationId])) return;
  db.transaction(() => {
    const references = db.select<{ conversation_id: string; previous_turn_id: string; accepted_turn_id: string }>(
      `SELECT history.conversation_id, history.turn_id AS previous_turn_id, MIN(accepted.id) AS accepted_turn_id
         FROM conversation_model_history AS history
         JOIN conversation_submissions AS submission ON submission.id = history.submission_id AND submission.conversation_id = history.conversation_id
         JOIN conversation_runtime_segments AS segment ON segment.id = history.segment_id AND segment.conversation_id = history.conversation_id
         JOIN conversation_turns AS accepted ON accepted.conversation_id = history.conversation_id
          AND accepted.client_submission_id = submission.id AND accepted.provider_turn_id = submission.provider_turn_id
          AND accepted.provider_thread_id = segment.native_session_id
        WHERE history.role = 'user' AND NOT EXISTS (SELECT 1 FROM conversation_turns WHERE id = history.turn_id)
        GROUP BY history.conversation_id, history.turn_id HAVING COUNT(DISTINCT accepted.id) = 1`,
    );
    const execution = new ConversationExecutionRepository(db);
    for (const reference of references) {
      for (const table of ['conversation_model_history', 'conversation_config_evidence', 'conversation_timeline_events', 'conversation_transcript_entries']) {
        db.execute(`UPDATE ${table} SET turn_id = ? WHERE conversation_id = ? AND turn_id = ?`, [reference.accepted_turn_id, reference.conversation_id, reference.previous_turn_id]);
      }
      execution.recordRecoveryEvent({ conversationId: reference.conversation_id, eventKind: 'accepted_turn_identity_reconciled', payload: reference, occurredAt: new Date().toISOString() });
    }
    db.execute('INSERT INTO schema_migrations (migration_id, description, checksum, applied_at) VALUES (?, ?, ?, ?)', [
      migrationId,
      '按已接纳提交修复悬空轮次关联',
      `sha256:${createHash('sha256').update(migrationId).digest('hex')}`,
      new Date().toISOString(),
    ]);
  });
}

/** 升级时只补有完整原文和精确身份的已确认用户消息，不改变发送状态或触发 Provider 重放。 */
export function migrateConfirmedUserMessageHistory(db: ZeusDatabasePort): void {
  /** 一次性补全标识；后续消息由共同保存入口维护。 */
  const migrationId = '20260908_confirmed_user_message_history';
  if (db.get(`SELECT 1 FROM schema_migrations WHERE migration_id = ?`, [migrationId])) return;
  db.transaction(() => {
    /** 只扫描已有 Provider 确认、但没有用户历史的消息；历史匹配不依赖正文。 */
    const messages = db.select<{ id: string }>(
      `SELECT message.id FROM conversation_messages AS message
         JOIN conversation_turns AS turn
           ON turn.conversation_id = message.conversation_id AND turn.provider_thread_id = message.provider_thread_id
          AND turn.provider_turn_id = message.provider_turn_id
         LEFT JOIN conversation_submissions AS submission
           ON submission.conversation_id = message.conversation_id AND submission.client_message_id = message.client_message_id
          AND (submission.id = turn.client_submission_id OR submission.provider_turn_id = message.provider_turn_id)
        WHERE message.role = 'user' AND message.source = 'codex_native' AND message.provider_item_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM conversation_model_history AS history
             WHERE history.conversation_id = message.conversation_id AND history.turn_id = turn.id AND history.role = 'user'
               AND (history.submission_id = submission.id
                 OR CASE WHEN json_valid(history.reasoning_source_json) THEN json_extract(history.reasoning_source_json, '$.itemId') END = message.provider_item_id
                 OR CASE WHEN json_valid(history.content_json) THEN json_extract(history.content_json, '$.providerItemId') END = message.provider_item_id)
          )
        ORDER BY message.created_at, message.id`,
    );
    /** 升级与实时保存复用同一身份、正文和附件投影。 */
    const execution = new ConversationExecutionRepository(db);
    for (const message of messages) execution.confirmUserMessageHistory(message.id);
    db.execute(`INSERT INTO schema_migrations (migration_id, description, checksum, applied_at) VALUES (?, ?, ?, ?)`, [
      migrationId,
      '补全已被 Provider 确认但未进入模型历史的用户消息',
      `sha256:${createHash('sha256').update(migrationId).digest('hex')}`,
      new Date().toISOString(),
    ]);
  });
}

function sealLegacyProviderSessions(db: ZeusDatabasePort, migratedAt: string): void {
  const rows = db.select<{
    id: string;
    agent_kind: string | null;
    provider_id: string | null;
    provider_thread_id: string | null;
    provider_thread_path: string | null;
    provider_model: string | null;
    provider_protocol_version: string | null;
    provider_binary_version: string | null;
    native_session_path: string | null;
    created_at: string;
  }>(
    `SELECT id, agent_kind, provider_id, provider_thread_id, provider_thread_path, provider_model,
            provider_protocol_version, provider_binary_version, native_session_path, created_at
       FROM conversations
      WHERE provider_thread_id IS NOT NULL AND agent_kind IN ('codex', 'pi', 'copilot', 'antigravity', 'grok')
      ORDER BY created_at, id`,
  );
  for (const row of rows) {
    const segmentId = `conversation_segment_${randomId(12)}`;
    const sourceIdentity = `${row.agent_kind}:${row.provider_thread_id}`;
    db.execute(
      `INSERT INTO conversation_runtime_segments
       (id, conversation_id, runtime_kind, state, execution_snapshot_id, provider_id,
        native_session_id, native_session_path, provider_model, provider_protocol_version,
        provider_binary_version, provisional_for_submission_id, opened_at, accepted_at,
        sealed_at, seal_reason, created_at, updated_at)
       VALUES (?, ?, ?, 'sealed', NULL, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, 'upgrade_sealed', ?, ?)`,
      [
        segmentId,
        row.id,
        row.agent_kind,
        row.provider_id,
        row.provider_thread_id,
        row.provider_thread_path,
        row.provider_model,
        row.provider_protocol_version,
        row.provider_binary_version,
        row.created_at,
        migratedAt,
        row.created_at,
        migratedAt,
      ],
    );
    db.execute(
      `INSERT INTO conversation_migration_mappings
       (id, conversation_id, source_kind, source_identity, target_kind, target_identity, source_hash, mapped_at)
       VALUES (?, ?, 'provider_session', ?, 'sealed_segment', ?, ?, ?)`,
      [`conversation_migration_mapping_${randomId(12)}`, row.id, sourceIdentity, segmentId, createHash('sha256').update(JSON.stringify(row)).digest('hex'), migratedAt],
    );
    if (row.agent_kind === 'pi') inspectPiMigrationSource(db, row.id, row.native_session_path ?? row.provider_thread_path, migratedAt);
  }
}

function migrateLegacyConversationHistory(db: ZeusDatabasePort, migratedAt: string): void {
  const messages = db.select<{
    id: string;
    conversation_id: string;
    role: string;
    content: string;
    source: string;
    provider_turn_id: string | null;
    created_at: string;
  }>(
    `SELECT id, conversation_id, role, content, source, provider_turn_id, created_at
       FROM conversation_messages
      WHERE role IN ('user', 'assistant')
      ORDER BY conversation_id, created_at, id`,
  );
  for (const message of messages) {
    const segment = db.get<{ id: string }>(`SELECT id FROM conversation_runtime_segments WHERE conversation_id = ? AND state = 'sealed' ORDER BY created_at DESC LIMIT 1`, [message.conversation_id]);
    if (!segment) continue;
    const mapped = db.get<{ present: number }>(`SELECT 1 AS present FROM conversation_migration_mappings WHERE source_kind = 'conversation_message' AND source_identity = ? AND target_kind = 'model_history'`, [message.id]);
    if (mapped) continue;
    const turn = message.provider_turn_id
      ? db.get<{ id: string }>(`SELECT id FROM conversation_turns WHERE conversation_id = ? AND provider_turn_id = ? ORDER BY created_at LIMIT 1`, [message.conversation_id, message.provider_turn_id])
      : undefined;
    const turnId =
      turn?.id ??
      `migration_turn_${createHash('sha256')
        .update(`${message.conversation_id}\0${message.provider_turn_id ?? message.id}`)
        .digest('hex')
        .slice(0, 24)}`;
    const sequence = nextMigrationSequence(db, message.conversation_id, 'model_history_sequence');
    const historyId = `conversation_model_history_${randomId(12)}`;
    db.execute(
      `INSERT INTO conversation_model_history
       (id, conversation_id, sequence, turn_id, submission_id, segment_id, role, content_json,
        reasoning_source_json, tool_pair_id, capability_loss_json, confirmed_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL, NULL, ?)`,
      [historyId, message.conversation_id, sequence, turnId, segment.id, message.role, JSON.stringify({ text: message.content, source: message.source, migratedFromMessageId: message.id }), message.created_at],
    );
    db.execute(
      `INSERT INTO conversation_migration_mappings
       (id, conversation_id, source_kind, source_identity, target_kind, target_identity, source_hash, mapped_at)
       VALUES (?, ?, 'conversation_message', ?, 'model_history', ?, ?, ?)`,
      [`conversation_migration_mapping_${randomId(12)}`, message.conversation_id, message.id, historyId, createHash('sha256').update(JSON.stringify(message)).digest('hex'), migratedAt],
    );
  }

  if (!db.get("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'conversation_items'")) return;
  const items = db.select<{
    id: string;
    conversation_id: string;
    turn_id: string;
    provider_item_id: string;
    item_type: string;
    status: string;
    text_content: string;
    payload_json: string;
    completed_at: string | null;
    updated_at: string;
  }>(
    `SELECT id, conversation_id, turn_id, provider_item_id, item_type, status, text_content,
            payload_json, completed_at, updated_at
       FROM conversation_items
      WHERE item_type IN ('reasoning', 'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'contextCompaction')
      ORDER BY conversation_id, updated_at, id`,
  );
  for (const item of items) {
    const segment = db.get<{ id: string }>(`SELECT id FROM conversation_runtime_segments WHERE conversation_id = ? AND state = 'sealed' ORDER BY created_at DESC LIMIT 1`, [item.conversation_id]);
    if (!segment) continue;
    const kind: ConversationProcessKind = item.item_type === 'reasoning' ? 'reasoning' : item.item_type === 'commandExecution' ? 'command' : item.item_type === 'contextCompaction' ? 'context_compaction' : 'tool';
    const processSequence = nextMigrationSequence(db, item.conversation_id, 'process_sequence');
    db.execute(
      `INSERT OR IGNORE INTO conversation_process_items
       (id, conversation_id, turn_id, segment_id, process_sequence, kind, status, title,
        detail_json, source_event_id, started_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `conversation_process_${randomId(12)}`,
        item.conversation_id,
        item.turn_id,
        segment.id,
        processSequence,
        kind,
        item.status === 'in_progress' ? 'failed' : item.status,
        kind === 'reasoning' ? '思考摘要' : kind === 'command' ? '执行命令' : kind === 'context_compaction' ? '上下文压缩' : '调用工具',
        JSON.stringify({ payload: safeJson(item.payload_json), text: item.text_content, migratedFromItemId: item.id, ...(item.status === 'in_progress' ? { interrupted: true } : {}) }),
        `migration:item:${item.id}`,
        item.updated_at,
        item.completed_at ?? item.updated_at,
      ],
    );
    if (kind === 'reasoning' && item.text_content.trim()) {
      const sequence = nextMigrationSequence(db, item.conversation_id, 'model_history_sequence');
      db.execute(
        `INSERT INTO conversation_model_history
         (id, conversation_id, sequence, turn_id, submission_id, segment_id, role, content_json,
          reasoning_source_json, tool_pair_id, capability_loss_json, confirmed_at)
         VALUES (?, ?, ?, ?, NULL, ?, 'assistant', ?, ?, NULL, NULL, ?)`,
        [
          `conversation_model_history_${randomId(12)}`,
          item.conversation_id,
          sequence,
          item.turn_id,
          segment.id,
          JSON.stringify({ text: item.text_content, provenance: '迁移的可读思考摘要' }),
          JSON.stringify({ providerItemId: item.provider_item_id, readableSummary: true }),
          item.completed_at ?? item.updated_at,
        ],
      );
    } else if (kind === 'tool' || kind === 'command') {
      const callSequence = nextMigrationSequence(db, item.conversation_id, 'model_history_sequence');
      db.execute(
        `INSERT INTO conversation_model_history
         (id, conversation_id, sequence, turn_id, submission_id, segment_id, role, content_json,
          reasoning_source_json, tool_pair_id, capability_loss_json, confirmed_at)
         VALUES (?, ?, ?, ?, NULL, ?, 'assistant', ?, NULL, ?, NULL, ?)`,
        [
          `conversation_model_history_${randomId(12)}`,
          item.conversation_id,
          callSequence,
          item.turn_id,
          segment.id,
          JSON.stringify({ type: 'tool_call', itemType: item.item_type, payload: safeJson(item.payload_json) }),
          item.provider_item_id,
          item.updated_at,
        ],
      );
      const sequence = nextMigrationSequence(db, item.conversation_id, 'model_history_sequence');
      const resultText = item.status === 'in_progress' ? `工具调用在升级前未闭合，Zeus 已生成明确的中断结果。\n${item.text_content}` : item.text_content || item.payload_json;
      db.execute(
        `INSERT INTO conversation_model_history
         (id, conversation_id, sequence, turn_id, submission_id, segment_id, role, content_json,
          reasoning_source_json, tool_pair_id, capability_loss_json, confirmed_at)
         VALUES (?, ?, ?, ?, NULL, ?, 'tool', ?, NULL, ?, NULL, ?)`,
        [
          `conversation_model_history_${randomId(12)}`,
          item.conversation_id,
          sequence,
          item.turn_id,
          segment.id,
          JSON.stringify({ text: resultText, migratedFromItemId: item.id }),
          item.provider_item_id,
          item.completed_at ?? item.updated_at,
        ],
      );
    }
  }
}

function inspectPiMigrationSource(db: ZeusDatabasePort, conversationId: string, sessionPath: string | null, migratedAt: string): void {
  let warning: Record<string, unknown> | null = null;
  if (!sessionPath || !existsSync(sessionPath)) warning = { sessionPath, reason: 'missing_pi_jsonl' };
  else {
    try {
      const lines = readFileSync(sessionPath, 'utf8').split(/\r?\n/).filter(Boolean);
      for (const [index, line] of lines.entries()) {
        try {
          JSON.parse(line);
        } catch {
          warning = { sessionPath, reason: 'corrupt_pi_jsonl', line: index + 1 };
          break;
        }
      }
    } catch (error) {
      warning = { sessionPath, reason: 'unreadable_pi_jsonl', message: error instanceof Error ? error.message : String(error) };
    }
  }
  if (!warning) return;
  const sequence = nextMigrationSequence(db, conversationId, 'sync_event_sequence');
  db.execute(
    `INSERT INTO conversation_persistent_warnings
     (id, conversation_id, warning_kind, payload_json, first_event_seq, last_event_seq, created_at, updated_at, resolved_at)
     VALUES (?, ?, 'provider_history_gap', ?, ?, ?, ?, ?, NULL)`,
    [`conversation_warning_${randomId(12)}`, conversationId, JSON.stringify(warning), sequence, sequence, migratedAt, migratedAt],
  );
}

function nextMigrationSequence(db: ZeusDatabasePort, conversationId: string, column: 'model_history_sequence' | 'process_sequence' | 'sync_event_sequence'): number {
  db.execute(`INSERT OR IGNORE INTO conversation_sequence_counters (conversation_id) VALUES (?)`, [conversationId]);
  db.execute(`UPDATE conversation_sequence_counters SET ${column} = ${column} + 1 WHERE conversation_id = ?`, [conversationId]);
  return db.get<Record<typeof column, number>>(`SELECT ${column} FROM conversation_sequence_counters WHERE conversation_id = ?`, [conversationId])![column];
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return { raw: value };
  }
}

function migrationManifest(db: ZeusDatabasePort): string {
  const payload = {
    conversations: db.countRows('conversations'),
    sealedSegments: db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM conversation_runtime_segments WHERE state = 'sealed'`)?.count ?? 0,
    submissions: db.countRows('conversation_submissions'),
    mappings: db.countRows('conversation_migration_mappings'),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function addColumn(db: ZeusDatabasePort, table: string, column: string, definition: string): void {
  const exists = db.select<{ name: string }>(`PRAGMA table_info(${table})`).some((row) => row.name === column);
  if (!exists) db.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

interface ExecutionSnapshotRow {
  id: string;
  conversation_id: string;
  runtime_kind: ConversationRuntimeKind;
  connection_id: string | null;
  credential_slot_id: string | null;
  endpoint_identity: string;
  protocol_family: string;
  model_id: string;
  effort: string | null;
  service_tier: string | null;
  permission_mode: string;
  collaboration_mode: string;
  workspace_identity_json: string;
  /** 不可变计划，不混入运行回执。 */
  context_capacity_json: string;
  route_fingerprint: string;
  created_at: string;
}

interface RuntimeSegmentRow {
  id: string;
  conversation_id: string;
  runtime_kind: ConversationRuntimeKind;
  state: ConversationSegmentState;
  execution_snapshot_id: string | null;
  provider_id: string | null;
  native_session_id: string | null;
  native_session_path: string | null;
  provider_model: string | null;
  provider_protocol_version: string | null;
  provider_binary_version: string | null;
  provisional_for_submission_id: string | null;
  opened_at: string;
  accepted_at: string | null;
  sealed_at: string | null;
  seal_reason: string | null;
  created_at: string;
  updated_at: string;
}

interface SwitchOperationRow {
  id: string;
  conversation_id: string;
  submission_id: string;
  source_segment_id: string | null;
  target_segment_id: string;
  state: ConversationSwitchState;
  acceptance_evidence_json: string | null;
  failure_json: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

interface ModelHistoryRow {
  id: string;
  conversation_id: string;
  sequence: number;
  turn_id: string;
  submission_id: string | null;
  segment_id: string;
  role: 'user' | 'assistant' | 'tool';
  content_json: string;
  reasoning_source_json: string | null;
  tool_pair_id: string | null;
  capability_loss_json: string | null;
  confirmed_at: string;
}

interface ProcessItemRow {
  id: string;
  conversation_id: string;
  turn_id: string;
  segment_id: string;
  process_sequence: number;
  kind: ConversationProcessKind;
  status: 'in_progress' | 'completed' | 'failed' | 'interrupted';
  title: string;
  detail_json: string;
  source_event_id: string | null;
  started_at: string;
  completed_at: string | null;
}

interface ModelRequestRow {
  id: string;
  conversation_id: string;
  turn_id: string | null;
  segment_id: string;
  request_kind: ConversationModelRequestUsageRecord['requestKind'];
  request_sequence: number;
  model_id: string;
  context_window: number | null;
  input_tokens: number | null;
  cached_input_tokens: number | null;
  cache_write_input_tokens: number | null;
  output_tokens: number | null;
  reasoning_output_tokens: number | null;
  total_tokens: number | null;
  estimated_usd: number | null;
  usage_complete: number;
  provider_request_id: string | null;
  first_visible_output_at: string | null;
  first_text_output_at: string | null;
  completed_at: string | null;
  measurement_complete: number;
  occurred_at: string;
}

interface PersistentWarningRow {
  id: string;
  conversation_id: string;
  warning_kind: string;
  payload_json: string;
  first_event_seq: number;
  last_event_seq: number;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

interface ToolResultRow {
  handle: string;
  conversation_id: string;
  turn_id: string;
  segment_id: string;
  tool_pair_id: string;
  relative_path: string;
  sha256: string;
  byte_length: number;
  mime_type: string;
  projection_json: string;
  created_at: string;
}

interface ConfigEvidenceRow {
  id: string;
  conversation_id: string;
  turn_id: string | null;
  submission_id: string | null;
  segment_id: string | null;
  layer: ConversationConfigEvidenceLayer;
  configuration_json: string;
  evidence_json: string;
  mismatch: number;
  observed_at: string;
}

function mapExecutionSnapshot(row: ExecutionSnapshotRow): ConversationExecutionSnapshotRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    runtimeKind: row.runtime_kind,
    connectionId: row.connection_id,
    credentialSlotId: row.credential_slot_id,
    endpointIdentity: row.endpoint_identity,
    protocolFamily: row.protocol_family,
    modelId: row.model_id,
    effort: row.effort,
    serviceTier: row.service_tier,
    permissionMode: row.permission_mode,
    collaborationMode: row.collaboration_mode,
    workspaceIdentityJson: row.workspace_identity_json,
    contextCapacityJson: row.context_capacity_json,
    routeFingerprint: row.route_fingerprint,
    createdAt: row.created_at,
  };
}

function mapRuntimeSegment(row: RuntimeSegmentRow): ConversationRuntimeSegmentRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    runtimeKind: row.runtime_kind,
    state: row.state,
    executionSnapshotId: row.execution_snapshot_id,
    providerId: row.provider_id,
    nativeSessionId: row.native_session_id,
    nativeSessionPath: row.native_session_path,
    providerModel: row.provider_model,
    providerProtocolVersion: row.provider_protocol_version,
    providerBinaryVersion: row.provider_binary_version,
    provisionalForSubmissionId: row.provisional_for_submission_id,
    openedAt: row.opened_at,
    acceptedAt: row.accepted_at,
    sealedAt: row.sealed_at,
    sealReason: row.seal_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSwitchOperation(row: SwitchOperationRow): ConversationSwitchOperationRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    submissionId: row.submission_id,
    sourceSegmentId: row.source_segment_id,
    targetSegmentId: row.target_segment_id,
    state: row.state,
    acceptanceEvidenceJson: row.acceptance_evidence_json,
    failureJson: row.failure_json,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
  };
}

function isOpenSwitch(operation: ConversationSwitchOperationRecord): boolean {
  return operation.state === 'preflight' || operation.state === 'provisional' || operation.state === 'outcome_unknown';
}

function conversationSwitchBusyError(conversationId: string): Error {
  return Object.assign(new Error(`产品会话已有一个尚未结束的运行分段切换：${conversationId}`), { code: 'ZEUS_CONVERSATION_SWITCH_IN_PROGRESS' as const });
}

function mapModelHistory(row: ModelHistoryRow): ConversationModelHistoryRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    sequence: row.sequence,
    turnId: row.turn_id,
    submissionId: row.submission_id,
    segmentId: row.segment_id,
    role: row.role,
    contentJson: row.content_json,
    reasoningSourceJson: row.reasoning_source_json,
    toolPairId: row.tool_pair_id,
    capabilityLossJson: row.capability_loss_json,
    confirmedAt: row.confirmed_at,
  };
}

function mapProcessItem(row: ProcessItemRow): ConversationProcessItemRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    turnId: row.turn_id,
    segmentId: row.segment_id,
    processSequence: row.process_sequence,
    kind: row.kind,
    status: row.status,
    title: row.title,
    detailJson: row.detail_json,
    sourceEventId: row.source_event_id,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

function mapModelRequest(row: ModelRequestRow): ConversationModelRequestUsageRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    turnId: row.turn_id,
    segmentId: row.segment_id,
    requestKind: row.request_kind,
    requestSequence: row.request_sequence,
    modelId: row.model_id,
    contextWindow: row.context_window,
    inputTokens: row.input_tokens,
    cachedInputTokens: row.cached_input_tokens,
    cacheWriteInputTokens: row.cache_write_input_tokens,
    outputTokens: row.output_tokens,
    reasoningOutputTokens: row.reasoning_output_tokens,
    totalTokens: row.total_tokens,
    estimatedUsd: row.estimated_usd,
    usageComplete: row.usage_complete === 1,
    providerRequestId: row.provider_request_id,
    firstVisibleOutputAt: row.first_visible_output_at,
    firstTextOutputAt: row.first_text_output_at,
    completedAt: row.completed_at,
    measurementComplete: row.measurement_complete === 1,
    occurredAt: row.occurred_at,
  };
}

function mapPersistentWarning(row: PersistentWarningRow): ConversationPersistentWarningRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    warningKind: row.warning_kind,
    payloadJson: row.payload_json,
    firstEventSeq: row.first_event_seq,
    lastEventSeq: row.last_event_seq,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
  };
}

function mapToolResult(row: ToolResultRow): ConversationToolResultRecord {
  return {
    handle: row.handle,
    conversationId: row.conversation_id,
    turnId: row.turn_id,
    segmentId: row.segment_id,
    toolPairId: row.tool_pair_id,
    relativePath: row.relative_path,
    sha256: row.sha256,
    byteLength: row.byte_length,
    mimeType: row.mime_type,
    projectionJson: row.projection_json,
    createdAt: row.created_at,
  };
}

function mapConfigEvidence(row: ConfigEvidenceRow): ConversationConfigEvidenceRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    turnId: row.turn_id,
    submissionId: row.submission_id,
    segmentId: row.segment_id,
    layer: row.layer,
    configurationJson: row.configuration_json,
    evidenceJson: row.evidence_json,
    mismatch: row.mismatch === 1,
    observedAt: row.observed_at,
  };
}

/** 实时事件与详情使用相同的轮次归属；实时用量无须读取逐请求费率。 */
export function readConversationUsageSnapshot(db: ZeusDatabasePort, conversationId: string, turnId?: string | null): ConversationUsageSnapshot {
  return readSessionUsage(db, conversationId, turnId, readSessionLedger(db, conversationId, false)).usage;
}

/** 合计和模型行只取未被轮次回执覆盖的请求；没有用量的回执不能遮住请求。 */
function readSessionUsageSources(db: ZeusDatabasePort, conversationId: string, ledger: readonly SessionLedgerTurn[]) {
  const rows = db.select<ModelRequestRow>(`SELECT * FROM conversation_model_requests WHERE conversation_id = ? ORDER BY occurred_at DESC, request_sequence DESC`, [conversationId]);
  /** 已记账的轮次使用回执，历史或进行中尚未记账的轮次仍使用其请求。 */
  const receipts = ledger.filter((row) => row.estimate.reportedTokenFields?.length !== 0);
  const billedTurns = new Set(receipts.map((row) => row.turn_id));
  const requestOnly = receipts.length ? rows.filter((row) => !row.turn_id || !billedTurns.has(row.turn_id)) : rows;
  return { rows, receipts, requestOnly };
}

/** 读取会话最新生效的上下文容量配置证据，快照与实时用量共用同一口径。 */
export function readLatestContextCapacityEvidence(db: ZeusDatabasePort, conversationId: string): import('@zeus/shared').ContextCapacityEvidence | null {
  const rows = db.select<{ layer: string; evidence_json: string; configuration_json: string; observed_at: string }>(
    `SELECT layer, evidence_json, configuration_json, observed_at
       FROM conversation_config_evidence
      WHERE conversation_id = ? AND configuration_json LIKE '%"kind":"context_capacity"%'
        AND layer IN ('adapter_serialized', 'runtime_acknowledged')
      ORDER BY observed_at DESC, rowid DESC`,
    [conversationId],
  );
  const latest = rows[0];
  if (!latest) return null;
  const parseCapacity = (configurationJson: string): number | null => {
    const raw = parseJsonRecord(configurationJson).contextCapacityTokens;
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  };
  const targetCapacity = parseCapacity(latest.configuration_json);
  // 同容量连续多轮生效时沿用该容量首次生效时间，避免同模型续聊时在首字返回前将有效读数闪为空环。
  let effectiveSince = latest.observed_at;
  for (let index = 1; index < rows.length; index += 1) {
    if (parseCapacity(rows[index]!.configuration_json) !== targetCapacity) break;
    effectiveSince = rows[index]!.observed_at;
  }
  const readback = parseJsonRecord(latest.evidence_json).readback;
  const readbackRecord = readback && typeof readback === 'object' && !Array.isArray(readback) ? (readback as Record<string, unknown>) : null;
  return {
    status: latest.layer === 'runtime_acknowledged' ? 'confirmed' : 'sent',
    observedAt: effectiveSince,
    contextWindow: typeof readbackRecord?.contextWindow === 'number' ? readbackRecord.contextWindow : null,
    contextCapacityTokens: targetCapacity,
  };
}

/** 读取当前运行分段的上下文占用；优先取当前分段的原生实时回报或逐请求记录，绝不沿用旧模型分段。 */
function readCurrentSegmentContextUsage(db: ZeusDatabasePort, conversationId: string, rows: readonly ModelRequestRow[], latest: ModelRequestRow | undefined): ConversationContextUsageObservation | null {
  const currentSegment = db.get<{
    id: string;
    runtime_kind: ConversationRuntimeKind;
    native_session_id: string | null;
    provider_model: string | null;
    connection_id: string | null;
    snapshot_model_id: string | null;
  }>(
    `SELECT s.id, s.runtime_kind, s.native_session_id, s.provider_model,
            e.connection_id, e.model_id AS snapshot_model_id
       FROM conversation_runtime_segments s
       LEFT JOIN conversation_execution_snapshots e ON e.id = s.execution_snapshot_id
      WHERE s.conversation_id = ? AND s.state = 'current'
      LIMIT 1`,
    [conversationId],
  );
  if (!currentSegment) {
    if (!latest || latest.total_tokens === null || latest.context_window === null || latest.context_window <= 0) return null;
    return {
      usedTokens: latest.total_tokens,
      contextWindow: latest.context_window,
      segmentId: latest.segment_id,
      modelId: latest.model_id,
      runtimeKind: null,
      sourceId: null,
      observedAt: latest.occurred_at,
    };
  }
  const segmentModelId = currentSegment.snapshot_model_id ?? currentSegment.provider_model ?? '';
  const segmentSourceId = currentSegment.connection_id ?? currentSegment.runtime_kind;
  const segmentLatest = rows.find((row) => row.segment_id === currentSegment.id && row.request_kind !== 'context_compaction');
  // Antigravity 在轮次进行中通过 ACP usage_update 上报实时上下文占用，持久化在 provider_token_usage_json 中。
  if (currentSegment.runtime_kind === 'antigravity' && currentSegment.native_session_id) {
    const conversation = db.get<{ provider_token_usage_json: string; updated_at: string }>(`SELECT provider_token_usage_json, updated_at FROM conversations WHERE id = ?`, [conversationId]);
    const parsed = conversation ? parseJsonRecord(conversation.provider_token_usage_json) : {};
    const usedTokens = typeof parsed.contextUsedTokens === 'number' && Number.isSafeInteger(parsed.contextUsedTokens) && parsed.contextUsedTokens >= 0 ? parsed.contextUsedTokens : null;
    const contextWindow = typeof parsed.modelContextWindow === 'number' && Number.isSafeInteger(parsed.modelContextWindow) && parsed.modelContextWindow > 0 ? parsed.modelContextWindow : null;
    if (parsed.generationId === currentSegment.native_session_id && usedTokens !== null && contextWindow !== null) {
      const observedAt = segmentLatest && segmentLatest.occurred_at > conversation!.updated_at ? segmentLatest.occurred_at : conversation!.updated_at;
      return {
        usedTokens,
        contextWindow,
        segmentId: currentSegment.id,
        modelId: segmentModelId || segmentLatest?.model_id || '',
        runtimeKind: currentSegment.runtime_kind,
        sourceId: segmentSourceId,
        observedAt,
      };
    }
  }
  if (!segmentLatest || segmentLatest.total_tokens === null || segmentLatest.context_window === null || segmentLatest.context_window <= 0) return null;
  return {
    usedTokens: segmentLatest.total_tokens,
    contextWindow: segmentLatest.context_window,
    segmentId: currentSegment.id,
    modelId: segmentModelId || segmentLatest.model_id,
    runtimeKind: currentSegment.runtime_kind,
    sourceId: segmentSourceId,
    observedAt: segmentLatest.occurred_at,
  };
}

/** 同一轮的回执和逐请求记录只计一次；尚无回执的请求也保留原有用量与金额。 */
function readSessionUsage(db: ZeusDatabasePort, conversationId: string, turnId: string | null | undefined, ledger: readonly SessionLedgerTurn[]) {
  const { rows, receipts, requestOnly } = readSessionUsageSources(db, conversationId, ledger);
  const totals = [...requestOnly, ...receipts.map(ledgerUsageForTotals)];
  // 历史补录不会改写当前上下文；按请求发生时间定位最近的实际生成。
  const latest = rows.find((row) => row.request_kind !== 'context_compaction');
  const currentContext = readCurrentSegmentContextUsage(db, conversationId, rows, latest);
  const contextCapacityEvidence = readLatestContextCapacityEvidence(db, conversationId);
  const latestObservedAt = currentContext?.observedAt ?? latest?.occurred_at ?? null;
  const estimateRow = db
    .select<ConfigEvidenceRow>(
      `SELECT * FROM conversation_config_evidence
        WHERE conversation_id = ? AND layer = 'adapter_serialized'
        ORDER BY observed_at DESC, id DESC LIMIT 100`,
      [conversationId],
    )
    .find((row) => parseJsonRecord(row.evidence_json).kind === 'context_request_estimate' && (!latestObservedAt || row.observed_at > latestObservedAt));
  const latestCompaction = db.get<ProcessItemRow>(
    `SELECT * FROM conversation_process_items
      WHERE conversation_id = ? AND kind = 'context_compaction'
      ORDER BY process_sequence DESC LIMIT 1`,
    [conversationId],
  );
  return {
    requestOnly,
    usage: {
      conversationTotal: aggregateUsage(totals),
      turnTotal: turnId ? aggregateUsage(totals.filter((row) => row.turn_id === turnId)) : emptyNullableUsage(),
      latestModelRequest: latest ? mapModelRequest(latest) : null,
      currentContext,
      contextCapacityEvidence,
      preflightEstimate: estimateRow ? parsePreflightEstimate(estimateRow) : null,
      latestContextCompaction: latestCompaction ? mapContextCompactionStatus(latestCompaction) : null,
    },
  };
}

function parsePreflightEstimate(row: ConfigEvidenceRow): ConversationPreflightEstimate | null {
  const evidence = parseJsonRecord(row.evidence_json);
  const configuration = parseJsonRecord(row.configuration_json);
  if (evidence.kind !== 'context_request_estimate' || evidence.mode !== 'estimate' || evidence.exact !== false) return null;
  const values = {
    providerId: configuration.providerId,
    modelId: configuration.modelId,
    contextWindowTokens: configuration.contextWindowTokens,
    reservedOutputTokens: configuration.reservedOutputTokens,
    historyBaselineTokens: evidence.historyBaselineTokens,
    historyBaselineSource: evidence.historyBaselineSource,
    fixedInputTokens: evidence.fixedInputTokens,
    estimateSafetyMarginTokens: evidence.estimateSafetyMarginTokens,
    compilerEnvelopeTokens: evidence.compilerEnvelopeTokens,
    compiledContextTokens: evidence.compiledContextTokens,
    estimatedHeadroomTokens: evidence.estimatedHeadroomTokens,
    compiledAt: evidence.compiledAt,
  };
  if (
    typeof values.providerId !== 'string' ||
    typeof values.modelId !== 'string' ||
    typeof values.historyBaselineSource !== 'string' ||
    typeof values.compiledAt !== 'string' ||
    ![
      values.contextWindowTokens,
      values.reservedOutputTokens,
      values.historyBaselineTokens,
      values.fixedInputTokens,
      values.estimateSafetyMarginTokens,
      values.compilerEnvelopeTokens,
      values.compiledContextTokens,
      values.estimatedHeadroomTokens,
    ].every((value) => typeof value === 'number' && Number.isSafeInteger(value))
  ) {
    return null;
  }
  return { mode: 'estimate', exact: false, submissionId: row.submission_id, ...(values as Omit<ConversationPreflightEstimate, 'mode' | 'exact' | 'submissionId'>) };
}

function mapContextCompactionStatus(row: ProcessItemRow): ConversationContextCompactionStatus {
  const detail = parseJsonRecord(row.detail_json);
  const evidence = parseJsonRecord(detail.evidence);
  return {
    status: row.status === 'interrupted' ? 'failed' : row.status,
    title: row.title,
    segmentId: row.segment_id,
    sourceEventId: row.source_event_id,
    adapter: stringOrNull(evidence.adapter ?? detail.adapter ?? detail.provider),
    method: stringOrNull(evidence.method ?? detail.method),
    trigger: stringOrNull(evidence.trigger ?? detail.trigger),
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** 会话和各模型共用同一批排除交互等待的正文测速样本。 */
function readSessionOutputRateSamples(db: ZeusDatabasePort, conversationId: string) {
  return db
    .select<{
      model_id: string;
      output_tokens: number;
      reasoning_output_tokens: number;
      first_text_output_at: string;
      completed_at: string;
    }>(
      `SELECT r.model_id, r.output_tokens, r.reasoning_output_tokens, r.first_text_output_at, r.completed_at
         FROM conversation_model_requests r
        WHERE r.conversation_id = ? AND ${outputRateMeasurementCondition}
        ORDER BY r.request_sequence`,
      [conversationId],
    )
    .flatMap((row) => {
      const sample = outputRateSample(row.output_tokens, row.reasoning_output_tokens, row.first_text_output_at, row.completed_at);
      return sample ? [{ model: row.model_id, ...sample }] : [];
    });
}

/** 可见输出速率按各次请求的总间隔数和总毫秒数加权。 */
function sessionOutputRate(samples: ReturnType<typeof readSessionOutputRateSamples>): number | null {
  let intervals = 0;
  let durationMs = 0;
  for (const sample of samples) {
    intervals += sample.outputTokenIntervals;
    durationMs += sample.durationMs;
  }
  return durationMs > 0 ? (intervals * 1_000) / durationMs : null;
}

/** 会话累计覆盖所有运行分段，费率来自当时保存的用量记录。 */
export function readConversationSessionMetrics(db: ZeusDatabasePort, conversationId: string, turnId?: string | null): ConversationSessionMetricsSnapshot {
  const ledger = readSessionLedger(db, conversationId);
  const { usage, requestOnly } = readSessionUsage(db, conversationId, turnId, ledger);
  const providerUsage = readSessionCost(db, conversationId, ledger, requestOnly);
  const outputTokensPerSecond = sessionOutputRate(readSessionOutputRateSamples(db, conversationId));
  const latestTurn = db.get<{ id: string; started_at: string | null }>(`SELECT id, started_at FROM conversation_turns WHERE conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`, [conversationId]);
  const latestFirstVisibleAt = latestTurn
    ? (db.get<{ first_visible_output_at: string | null }>(
        `SELECT first_visible_output_at
           FROM conversation_model_requests
          WHERE conversation_id = ? AND turn_id = ? AND first_visible_output_at IS NOT NULL
          ORDER BY request_sequence
          LIMIT 1`,
        [conversationId, latestTurn.id],
      )?.first_visible_output_at ?? null)
    : null;
  const latestFirstVisibleResponseMs = elapsedMs(latestTurn?.started_at ?? null, latestFirstVisibleAt);
  const cumulativeProcessedDurationMs = readCumulativeProcessedDurationMs(db, conversationId);
  const activity = db.get<{
    turn_count: number;
    failed_turn_count: number;
    model_request_count: number;
    tool_or_command_count: number;
    retry_count: number;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM conversation_turns WHERE conversation_id = ?) AS turn_count,
       (SELECT COUNT(*) FROM conversation_turns WHERE conversation_id = ? AND (status = 'failed' OR error_json IS NOT NULL)) AS failed_turn_count,
       (SELECT COUNT(*) FROM conversation_model_requests WHERE conversation_id = ?) AS model_request_count,
       (SELECT COUNT(*) FROM conversation_process_items WHERE conversation_id = ? AND kind IN ('tool', 'command')) AS tool_or_command_count,
       (SELECT COUNT(*) FROM conversation_process_items WHERE conversation_id = ? AND kind = 'retry') AS retry_count`,
    [conversationId, conversationId, conversationId, conversationId, conversationId],
  );
  const changeSummary = readChangeSummary(db, conversationId);
  const updatedAtCandidates = db.get<{
    conversation_updated_at: string | null;
    request_updated_at: string | null;
    process_updated_at: string | null;
    change_updated_at: string | null;
  }>(
    `SELECT
       (SELECT updated_at FROM conversations WHERE id = ?) AS conversation_updated_at,
       (SELECT MAX(COALESCE(completed_at, occurred_at)) FROM conversation_model_requests WHERE conversation_id = ?) AS request_updated_at,
       (SELECT MAX(COALESCE(completed_at, started_at)) FROM conversation_process_items WHERE conversation_id = ?) AS process_updated_at,
       (SELECT MAX(updated_at) FROM turn_change_sets WHERE conversation_id = ?) AS change_updated_at`,
    [conversationId, conversationId, conversationId, conversationId],
  );
  return {
    usage,
    turnUsage: groupConversationTurnUsage(ledger),
    cost: providerUsage,
    performance: {
      latestOutputTokensPerSecond: outputTokensPerSecond,
      latestFirstVisibleResponseMs,
      cumulativeProcessedDurationMs,
      complete: outputTokensPerSecond !== null && latestFirstVisibleResponseMs !== null && cumulativeProcessedDurationMs !== null,
    },
    activity: {
      turnCount: activity?.turn_count ?? 0,
      modelRequestCount: activity?.model_request_count ?? 0,
      toolOrCommandCount: activity?.tool_or_command_count ?? 0,
      retryCount: activity?.retry_count ?? 0,
      failedTurnCount: activity?.failed_turn_count ?? 0,
      complete: true,
    },
    changeSummary,
    updatedAt: latestIsoTimestamp([...Object.values(updatedAtCandidates ?? {}), ...ledger.map((row) => row.updated_at)]),
  };
}

/** 按会话、线程及轮次关联账本，在存储层拆分输入输出费用，只向正文传输汇总。 */
export function readConversationTurnUsage(db: Pick<ZeusDatabasePort, 'select'>, conversationId: string): Record<string, ConversationTurnUsage> {
  return groupConversationTurnUsage(readSessionLedger(db, conversationId));
}

/** 原生线程与轮次共同确定归属；只剩账本的旧记录仍可计入会话累计。 */
interface SessionLedgerTurn {
  turn_id: string | null;
  provider_id: string;
  provider_turn_id: string;
  /** 无逐请求快照的历史回执使用当轮记录的模型。 */
  model: string;
  usage: TokenUsageBreakdown;
  usage_complete: number;
  estimate: CodexUsageEstimate;
  updated_at: string;
}

/** 一次读取会话所有运行分段的账本，费用只解析一次。 */
function readSessionLedger(db: Pick<ZeusDatabasePort, 'select'>, conversationId: string, includeRequestPrices = true): SessionLedgerTurn[] {
  /** 只有轮次费用明细需要将全部逐请求价格传给应用层。 */
  const price = includeRequestPrices ? 'l.estimate_json' : "json_remove(l.estimate_json, '$.requests')";
  return db
    .select<
      Pick<SessionLedgerTurn, 'turn_id' | 'provider_id' | 'provider_turn_id' | 'model' | 'usage_complete' | 'updated_at'> & {
        total_tokens: number;
        input_tokens: number;
        cached_input_tokens: number;
        cache_write_input_tokens: number;
        output_tokens: number;
        reasoning_output_tokens: number;
        estimate_json: string;
      }
    >(
      `SELECT t.id AS turn_id, l.provider_id, l.provider_turn_id, l.model, l.total_tokens, l.input_tokens, l.output_tokens, l.usage_complete, l.updated_at,
            l.cached_input_tokens, l.cache_write_input_tokens, l.reasoning_output_tokens, ${price} AS estimate_json
       FROM codex_usage_ledger l
       LEFT JOIN conversation_turns t ON t.conversation_id = l.conversation_id
        AND t.provider_thread_id = l.provider_thread_id AND t.provider_turn_id = l.provider_turn_id
      WHERE l.conversation_id = ?`,
      [conversationId],
    )
    .map((row) => ({
      turn_id: row.turn_id,
      provider_id: row.provider_id,
      provider_turn_id: row.provider_turn_id,
      model: row.model,
      usage_complete: row.usage_complete,
      updated_at: row.updated_at,
      estimate: JSON.parse(row.estimate_json) as CodexUsageEstimate,
      usage: {
        totalTokens: row.total_tokens,
        inputTokens: row.input_tokens,
        cachedInputTokens: row.cached_input_tokens,
        cacheWriteInputTokens: row.cache_write_input_tokens,
        outputTokens: row.output_tokens,
        reasoningOutputTokens: row.reasoning_output_tokens,
      },
    }));
}

/** 与逐请求记录共用的累计字段；缺失的分类不能作为零计入命中率。 */
type UsageTotalsRow = Pick<ModelRequestRow, 'turn_id' | 'total_tokens' | 'input_tokens' | 'cached_input_tokens' | 'cache_write_input_tokens' | 'output_tokens' | 'reasoning_output_tokens' | 'estimated_usd' | 'usage_complete'>;

/** 使用可核对的总量保留旧回执，截断的缓存数等到原生分类恢复后才参与统计。 */
function ledgerUsageForTotals(row: SessionLedgerTurn): UsageTotalsRow {
  const fields = row.estimate.reportedTokenFields;
  const count = (field: keyof TokenUsageBreakdown) => (!fields || fields.includes(field) ? row.usage[field] : null);
  const total = count('totalTokens');
  const output = count('outputTokens');
  const input = count('inputTokens');
  return {
    turn_id: row.turn_id,
    total_tokens: total,
    output_tokens: output,
    input_tokens: row.provider_id === 'antigravity' && input !== null && total !== null && output !== null && total >= output ? total - output : input,
    cached_input_tokens: hasReportedCacheUsage(row.usage, fields) ? count('cachedInputTokens') : null,
    cache_write_input_tokens: count('cacheWriteInputTokens'),
    reasoning_output_tokens: count('reasoningOutputTokens'),
    estimated_usd: row.estimate.apiEquivalentUsd,
    usage_complete: row.usage_complete,
  };
}

/** 费用按每轮已保存的费率和原币合计，可计价比例使用实际 Token 加权。 */
function sessionLedgerCost(rows: readonly SessionLedgerTurn[], requestOnly: readonly ModelRequestRow[]): ConversationSessionMetricsSnapshot['cost'] {
  const estimates = rows.map((row) => row.estimate);
  /** 旧请求可单独保留美元等价金额；其他币种仍以原币展示。 */
  const amounts = [...estimates, ...requestOnly.map((row) => ({ apiEquivalentUsd: row.estimated_usd }))];
  const costs = sumEstimatedCosts(amounts);
  const billable = estimates.reduce((sum, estimate) => sum + estimate.billableTokens, 0) + requestOnly.reduce((sum, row) => sum + (row.total_tokens ?? 0), 0);
  const priced = estimates.reduce((sum, estimate) => sum + estimate.pricedTokens, 0) + requestOnly.reduce((sum, row) => sum + (row.estimated_usd !== null ? (row.total_tokens ?? 0) : 0), 0);
  const priceCoverage = billable ? priced / billable : null;
  const historyComplete = rows.every((row) => row.usage_complete === 1) && requestOnly.every((row) => row.usage_complete === 1 && row.total_tokens !== null);
  return {
    costs,
    apiEquivalentUsd: amounts.reduce<number | null>((sum, amount) => (amount.apiEquivalentUsd === null ? sum : (sum ?? 0) + amount.apiEquivalentUsd), null),
    priceCoverage,
    pricingCatalogDate:
      estimates
        .map((estimate) => estimate.rateSnapshot.catalogDate)
        .filter((date) => date !== 'unavailable')
        .sort()
        .at(-1) ?? null,
    pricingSourceUrls: [...new Set(estimates.flatMap((estimate) => estimate.rateSnapshot.sourceUrls))],
    historyComplete,
    complete: costs.length > 0 && priceCoverage === 1 && historyComplete,
  };
}

/** 老会话可能只有供应商合计，也可能只在请求上保存了金额。 */
function readSessionCost(db: ZeusDatabasePort, conversationId: string, ledger: readonly SessionLedgerTurn[], requests: readonly ModelRequestRow[]): ConversationSessionMetricsSnapshot['cost'] {
  const cost = sessionLedgerCost(ledger, requests);
  // 单一供应商的累计快照不能覆盖多个模型的逐请求合计。
  if (ledger.length || new Set(requests.map((row) => row.model_id)).size > 1) return cost;
  const provider = readProviderUsageMetrics(db, conversationId);
  return provider.costs?.length || provider.apiEquivalentUsd !== null || !requests.length ? provider : cost;
}

/** 每个请求保留当时的模型、用量和费率；只有整轮回执时才按轮归属。 */
function ledgerByRequestModel(row: SessionLedgerTurn): (SessionLedgerTurn & Pick<UsageRequestPriceSnapshot, 'meteredUsage'>)[] {
  const requests = row.estimate.requests;
  if (!requests?.length) return [row];
  /** 累计通知可能包含没有逐请求快照的用量，差额无法归给某个模型。 */
  const remainder = { ...row.usage };
  const entries = requests.map((request) => {
    for (const field of tokenUsageFields) remainder[field] = Math.max(0, remainder[field] - request.usage[field]);
    const estimate = request.estimate;
    return {
      ...row,
      model: estimate.rateSnapshot.model,
      usage: request.usage,
      estimate: { ...estimate, reportedTokenFields: estimate.reportedTokenFields ?? row.estimate.reportedTokenFields },
      meteredUsage: request.meteredUsage,
    };
  });
  if (!remainder.totalTokens) return entries;
  const estimate = estimateCodexUsageWithRateSnapshot(remainder, unavailableRateSnapshot(''));
  estimate.billableTokens = Math.max(estimate.billableTokens, remainder.totalTokens);
  estimate.reportedTokenFields = row.estimate.reportedTokenFields;
  return [...entries, { ...row, model: '', usage: remainder, estimate }];
}

/** 会话行和模型行都先累计输入、缓存与计时，再计算比率。 */
function sessionUsageFigures(ledger: readonly SessionLedgerTurn[], requests: readonly ModelRequestRow[], samples: ReturnType<typeof readSessionOutputRateSamples>, cost = sessionLedgerCost(ledger, requests)): ConversationUsageFigures {
  const usage = aggregateUsage([...requests, ...ledger.filter((row) => row.estimate.reportedTokenFields?.length !== 0).map(ledgerUsageForTotals)]);
  return {
    totalTokens: usage.totalTokens,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costs: cost.costs?.length ? cost.costs : sumEstimatedCosts([{ apiEquivalentUsd: cost.apiEquivalentUsd }]),
    priceCoverage: cost.priceCoverage,
    historyComplete: cost.historyComplete,
    outputTokensPerSecond: sessionOutputRate(samples),
    cacheHitRate: usage.inputTokens !== null && usage.cachedInputTokens !== null ? calculateCacheHitRate({ inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens }) : null,
  };
}

/** 仅在打开会话信息时按模型归集，同一轮的账本、请求和测速记录不会重复计费。 */
export function readConversationUsageInformation(db: ZeusDatabasePort, conversationId: string): Pick<ConversationInformation, 'cost' | 'modelUsage'> {
  const ledger = readSessionLedger(db, conversationId);
  for (const row of ledger) validateCodexUsageEstimate(row.estimate);
  const { requestOnly } = readSessionUsageSources(db, conversationId, ledger);
  const samples = readSessionOutputRateSamples(db, conversationId);
  const entries = ledger.flatMap(ledgerByRequestModel);
  const groups = new Map<string, { receipts: SessionLedgerTurn[]; requests: ModelRequestRow[]; timings: typeof samples }>();
  /** 三种记录共用实际模型身份，只有计时或没有账本的模型也能显示。 */
  function group(model: string) {
    let record = groups.get(model);
    if (!record) {
      record = { receipts: [], requests: [], timings: [] };
      groups.set(model, record);
    }
    return record;
  }
  for (const entry of entries) group(entry.model).receipts.push(entry);
  for (const request of requestOnly) group(request.model_id).requests.push(request);
  for (const sample of samples) group(sample.model).timings.push(sample);
  const cost = conversationCostBreakdown(entries);
  // 只有请求总金额的旧记录无法进一步拆成输入与输出费用。
  if (requestOnly.length) cost.complete = false;
  if (groups.size < 2) return { cost };
  const models = Array.from(groups, ([model, rows]) => ({ model: model || null, ...sessionUsageFigures(rows.receipts, rows.requests, rows.timings) }));
  return { cost, modelUsage: { models, total: sessionUsageFigures(ledger, requestOnly, samples, readSessionCost(db, conversationId, ledger, requestOnly)) } };
}

/** 按既有账本口径合并单笔或整轮用量，供轮次总账与阶段拆账共用。 */
function mergeConversationTurnUsage(previous: ConversationTurnUsage | undefined, tokens: TokenUsageBreakdown, estimate: CodexUsageEstimate, complete: boolean): ConversationTurnUsage {
  /** 已有美元账本沿用原金额，不从当前价格反推历史费用。 */
  const costs = sumEstimatedCosts([estimate]);
  /** 新账本逐请求拆分，汇总结果保留各侧缺价状态。 */
  const breakdown = splitEstimatedUsageCosts(tokens, estimate);
  return {
    ...(estimate.reportedTokenFields || previous?.reportedTokenFields
      ? { reportedTokenFields: [...new Set([...(previous ? (previous.reportedTokenFields ?? tokenUsageFields) : []), ...(estimate.reportedTokenFields ?? tokenUsageFields)])] }
      : {}),
    totalTokens: (previous?.totalTokens ?? 0) + tokens.totalTokens,
    inputTokens: (previous?.inputTokens ?? 0) + tokens.inputTokens,
    outputTokens: (previous?.outputTokens ?? 0) + tokens.outputTokens,
    usageComplete: (previous?.usageComplete ?? true) && complete,
    costs: sumEstimatedCosts([
      { costs: previous?.costs ?? [], apiEquivalentUsd: null },
      { costs, apiEquivalentUsd: null },
    ]),
    costComplete: (previous?.costComplete ?? true) && complete && estimate.coverage === 1 && costs.length > 0,
    inputCosts: sumEstimatedCosts([
      { costs: previous?.inputCosts ?? [], apiEquivalentUsd: null },
      { costs: breakdown.inputCosts, apiEquivalentUsd: null },
    ]),
    outputCosts: sumEstimatedCosts([
      { costs: previous?.outputCosts ?? [], apiEquivalentUsd: null },
      { costs: breakdown.outputCosts, apiEquivalentUsd: null },
    ]),
    inputCostComplete: (previous?.inputCostComplete ?? true) && complete && breakdown.inputCostComplete,
    outputCostComplete: (previous?.outputCostComplete ?? true) && complete && breakdown.outputCostComplete,
  };
}

/** 历史轮次和正在显示的供应商轮次共用一份用量摘要。 */
function groupConversationTurnUsage(rows: readonly SessionLedgerTurn[]): Record<string, ConversationTurnUsage> {
  /** 同一轮可能包含多个供应源账本，按币种合并后供两种身份复用。 */
  const usageByTurn: Record<string, ConversationTurnUsage> = Object.create(null);
  for (const row of rows) {
    /** 金额与费率来自同一条已校验账本，不读取当前模型价格。 */
    const { estimate, usage: tokens } = row;
    if (!row.turn_id || estimate.reportedTokenFields?.length === 0) continue;
    /** 持久轮次是汇总身份，实时身份只作为同一摘要的读取别名。 */
    const usage = mergeConversationTurnUsage(usageByTurn[row.turn_id], tokens, estimate, row.usage_complete === 1);
    usageByTurn[row.turn_id] = usage;
    usageByTurn[row.provider_turn_id] = usage;
  }
  return usageByTurn;
}

/** 已闭合阶段的时间窗边界；同一轮次相邻窗口互斥，避免单笔请求被重复计入。 */
export interface ConversationProcessGroupUsageWindow {
  id: string;
  turnId: string;
  afterAt: string | null;
  beforeAt: string;
  /** 轮次首段包含起点时刻，后续段使用半开区间 (afterAt, beforeAt]。 */
  inclusiveStart: boolean;
}

/** 按逐请求账本为已闭合操作组归集阶段 Token 与费用；无逐请求明细的运行时省略拆账。 */
export function readConversationProcessGroupUsage(
  db: Pick<ZeusDatabasePort, 'select'>,
  conversationId: string,
  windows: readonly ConversationProcessGroupUsageWindow[],
): Map<string, ConversationTurnUsage> {
  const result = new Map<string, ConversationTurnUsage>();
  if (!windows.length) return result;
  const ledgerByTurn = new Map<string, SessionLedgerTurn[]>();
  for (const row of readSessionLedger(db, conversationId, true)) {
    if (!row.turn_id || !row.estimate.requests?.length) continue;
    const list = ledgerByTurn.get(row.turn_id);
    if (list) list.push(row);
    else ledgerByTurn.set(row.turn_id, [row]);
  }
  if (!ledgerByTurn.size) return result;
  // ponytail: 按逐请求 occurredAt 时间窗归集阶段账本；无逐请求快照的运行时不拆账，若需严格归属需持久化 groupId。
  for (const window of windows) {
    const rows = ledgerByTurn.get(window.turnId);
    const beforeMs = Date.parse(window.beforeAt);
    if (!rows?.length || !Number.isFinite(beforeMs)) continue;
    const afterMs = window.afterAt ? Date.parse(window.afterAt) : null;
    if (window.afterAt && !Number.isFinite(afterMs)) continue;
    let current: ConversationTurnUsage | undefined;
    for (const row of rows) {
      const complete = row.usage_complete === 1;
      for (const request of row.estimate.requests ?? []) {
        const occurredMs = Date.parse(request.occurredAt);
        if (!Number.isFinite(occurredMs) || occurredMs > beforeMs) continue;
        if (afterMs !== null && (window.inclusiveStart ? occurredMs < afterMs : occurredMs <= afterMs)) continue;
        const reportedFields = request.estimate.reportedTokenFields ?? row.estimate.reportedTokenFields;
        if (reportedFields?.length === 0 || request.usage.totalTokens <= 0) continue;
        const requestEstimate: CodexUsageEstimate = { ...request.estimate, ...(reportedFields ? { reportedTokenFields: reportedFields } : {}), requests: [request] };
        current = mergeConversationTurnUsage(current, request.usage, requestEstimate, complete);
      }
    }
    if (current) result.set(window.id, current);
  }
  return result;
}

/** 把完整文本请求转换为行业通用的 TPOT 倒数计算依据，首个 Token 不属于后续生成间隔。 */
function outputRateSample(outputTokens: number, reasoningOutputTokens: number, firstTextOutputAt: string | null, completedAt: string | null): Pick<ConversationOutputRateMeasurement, 'outputTokenIntervals' | 'durationMs'> | null {
  const durationMs = elapsedMs(firstTextOutputAt, completedAt);
  const outputTokenIntervals = outputTokens - reasoningOutputTokens - 1;
  return durationMs !== null && durationMs > 0 && outputTokenIntervals > 0 ? { outputTokenIntervals, durationMs } : null;
}

function readProviderUsageMetrics(db: ZeusDatabasePort, conversationId: string): ConversationSessionMetricsSnapshot['cost'] {
  const raw = db.get<{ provider_token_usage_json: string }>(`SELECT provider_token_usage_json FROM conversations WHERE id = ?`, [conversationId])?.provider_token_usage_json;
  const value = parseRecord(raw);
  /** 存储入口已校验，投影仍仅保留合法货币项。 */
  const costs = Array.isArray(value?.costs)
    ? value.costs.filter((cost): cost is import('@zeus/shared').EstimatedMoney => typeof cost?.currency === 'string' && /^[A-Z]{3}$/u.test(cost.currency) && nonNegativeFinite(cost.amount) !== null)
    : undefined;
  const apiEquivalentUsd = nonNegativeFinite(value?.apiEquivalentUsd);
  const priceCoverage = unitInterval(value?.priceCoverage);
  const pricingCatalogDate = typeof value?.pricingCatalogDate === 'string' && value.pricingCatalogDate.trim() ? value.pricingCatalogDate : null;
  const pricingSourceUrls = Array.isArray(value?.pricingSourceUrls) ? value.pricingSourceUrls.filter((url): url is string => typeof url === 'string' && url.trim().length > 0) : [];
  const historyComplete = value?.historyComplete === true;
  return {
    ...(costs === undefined ? {} : { costs }),
    apiEquivalentUsd,
    priceCoverage,
    pricingCatalogDate,
    pricingSourceUrls,
    historyComplete,
    complete: (Boolean(costs?.length) || apiEquivalentUsd !== null) && priceCoverage === 1 && historyComplete,
  };
}

function readCumulativeProcessedDurationMs(db: ZeusDatabasePort, conversationId: string): number | null {
  const turns = db.select<{ id: string; provider_turn_id: string | null; started_at: string | null; completed_at: string | null }>(
    `SELECT id, provider_turn_id, started_at, completed_at
       FROM conversation_turns
      WHERE conversation_id = ? AND completed_at IS NOT NULL
      ORDER BY created_at, id`,
    [conversationId],
  );
  if (turns.length === 0) return null;
  const requests = db.select<{ turn_id: string | null; created_at: string; resolved_at: string | null }>(`SELECT turn_id, created_at, resolved_at FROM conversation_server_requests WHERE conversation_id = ? ORDER BY created_at, id`, [
    conversationId,
  ]);
  let total = 0;
  for (const turn of turns) {
    const startedAt = timestampMs(turn.started_at);
    const endedAt = timestampMs(turn.completed_at);
    if (startedAt === null || endedAt === null || endedAt < startedAt) return null;
    const intervals: Array<{ start: number; end: number }> = [];
    for (const request of requests) {
      if (request.turn_id !== turn.id && request.turn_id !== turn.provider_turn_id) continue;
      const waitStartedAt = timestampMs(request.created_at);
      const waitEndedAt = timestampMs(request.resolved_at);
      if (waitStartedAt === null || waitEndedAt === null) return null;
      const start = Math.max(startedAt, waitStartedAt);
      const end = Math.min(endedAt, waitEndedAt);
      if (end > start) intervals.push({ start, end });
    }
    intervals.sort((left, right) => left.start - right.start || left.end - right.end);
    let waitingMs = 0;
    let mergedStart = -1;
    let mergedEnd = -1;
    for (const interval of intervals) {
      if (mergedStart < 0) {
        mergedStart = interval.start;
        mergedEnd = interval.end;
      } else if (interval.start <= mergedEnd) {
        mergedEnd = Math.max(mergedEnd, interval.end);
      } else {
        waitingMs += mergedEnd - mergedStart;
        mergedStart = interval.start;
        mergedEnd = interval.end;
      }
    }
    if (mergedStart >= 0) waitingMs += mergedEnd - mergedStart;
    total += Math.max(0, endedAt - startedAt - waitingMs);
  }
  return total;
}

function readChangeSummary(db: ZeusDatabasePort, conversationId: string): ConversationSessionMetricsSnapshot['changeSummary'] {
  const sets = db.select<{ id: string; state: string }>(`SELECT id, state FROM turn_change_sets WHERE conversation_id = ?`, [conversationId]);
  if (sets.length === 0) return { available: false, fileCount: null, addedLines: null, deletedLines: null, complete: true };
  const stableSetIds = sets.filter((set) => ['applied', 'undone', 'conflicted'].includes(set.state)).map((set) => set.id);
  const complete = stableSetIds.length === sets.length;
  if (stableSetIds.length === 0) return { available: true, fileCount: null, addedLines: null, deletedLines: null, complete: false };
  const placeholders = stableSetIds.map(() => '?').join(', ');
  const summary = db.get<{ file_count: number; added_lines: number; deleted_lines: number }>(
    `SELECT COUNT(DISTINCT COALESCE(NULLIF(new_path, ''), NULLIF(old_path, ''), id)) AS file_count,
            COALESCE(SUM(added_lines), 0) AS added_lines,
            COALESCE(SUM(deleted_lines), 0) AS deleted_lines
       FROM turn_change_files
      WHERE change_set_id IN (${placeholders})`,
    stableSetIds,
  );
  return {
    available: true,
    fileCount: summary?.file_count ?? 0,
    addedLines: summary?.added_lines ?? 0,
    deletedLines: summary?.deleted_lines ?? 0,
    complete,
  };
}

function elapsedMs(start: string | null, end: string | null): number | null {
  const startMs = timestampMs(start);
  const endMs = timestampMs(end);
  return startMs !== null && endMs !== null && endMs >= startMs ? endMs - startMs : null;
}

function timestampMs(value: string | null): number | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function latestIsoTimestamp(values: Array<string | null>): string | null {
  let latest: { value: string; timestamp: number } | null = null;
  for (const value of values) {
    if (!value) continue;
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp) && (!latest || timestamp > latest.timestamp)) latest = { value, timestamp };
  }
  return latest?.value ?? null;
}

function parseRecord(value: string | undefined): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function nonNegativeFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function unitInterval(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

function aggregateUsage(rows: readonly UsageTotalsRow[]): NullableUsage {
  if (rows.length === 0) return emptyNullableUsage();
  const fields = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens', 'estimated_usd'] as const;
  const totals = Object.fromEntries(
    fields.map((field) => {
      const values = rows.map((row) => row[field]);
      return [field, values.some((value) => value === null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0)];
    }),
  ) as Record<(typeof fields)[number], number | null>;
  return {
    inputTokens: totals.input_tokens,
    cachedInputTokens: totals.cached_input_tokens,
    cacheWriteInputTokens: totals.cache_write_input_tokens,
    outputTokens: totals.output_tokens,
    reasoningOutputTokens: totals.reasoning_output_tokens,
    totalTokens: totals.total_tokens,
    estimatedUsd: totals.estimated_usd,
    complete: rows.every((row) => row.usage_complete === 1),
  };
}

function emptyNullableUsage(): NullableUsage {
  return {
    inputTokens: null,
    cachedInputTokens: null,
    cacheWriteInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    totalTokens: null,
    estimatedUsd: null,
    complete: false,
  };
}

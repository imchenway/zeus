import {
  assistantMessageMetadata,
  asyncMessageQuestions,
  classifyAssistantMessage,
  conversationProcessProviderItemId,
  conversationProcessPresentation,
  isAcpAgentKind,
  type ConversationReasoningTextProjection,
  conversationUsedResources,
  type ConversationInformation,
  conversationNavigationExcerpt,
  conversationQuestionNavigationExcerpt,
  redactConversationPreviewText as redactSensitivePreview,
  type ConversationNavigationEntry,
  type ConversationNavigationSnapshot,
  type ConversationProcessGroup,
  type AssistantMessageMetadata,
  type AsyncQuestionAnswer,
  type AsyncQuestionNotification,
  type AsyncQuestionResponse,
  type NotificationPosition,
} from '@zeus/shared';
import { userFacingErrorCause, type UserFacingErrorCause } from '@zeus/shared';
import {
  conversationSnapshotV2StructureGeneration,
  parseModelRef,
  type ConversationRouteSwitch,
  type ConversationRouteSwitchEndpoint,
  type ConversationSnapshotV2BoundedContent,
  type ConversationSnapshotV2Page as ConversationSnapshotV2WirePage,
  type ConversationSnapshotV2PageKind,
  type ConversationSnapshotV2ToolResult,
  type ConversationTranscriptEnvelope,
  type ConversationTranscriptPlacement,
  type ConversationTranscriptPlacementBatch,
} from '@zeus/shared';
import type { ZeusDatabasePort } from './databasePort.js';
import { modelHistoryDialogueTextSql, modelHistoryTaskPushDisplayTextSql, modelHistoryTaskPushSubmissionSql, modelHistoryUserDisplayTextSql } from './conversationDialogueTextSql.js';
import { type ArtifactRef, type ArtifactStore, artifactStoreGeneration } from './artifactStore.js';
import {
  conversationResourceCapturePrefix,
  conversationSchemaGeneration,
  type ConversationSessionMetricsSnapshot,
  modelHistoryContentWithToolProjectionSql,
  readConversationProcessGroupUsage,
  readConversationSessionMetrics,
  readConversationUsageInformation,
  readLatestContextCapacityEvidence,
} from './conversationExecutionStore.js';
import { ConversationTranscriptRepository, modelHistoryVisibleInTranscriptSql, providerFacet } from './conversationTranscriptStore.js';
import { createHash } from 'node:crypto';
import { inputSuggestionUserTurnSql } from './inputSuggestionStore.js';
import { ConversationSystemMessageRepository } from './conversationSystemMessageStore.js';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { conversationDialogueWhitespaceSql, conversationImageAttachmentRef } from './conversationStore.js';

export { conversationSnapshotV2StructureGeneration };

export const conversationSnapshotV2Limits = {
  snapshot: {
    defaultClosedTurnLimit: 2,
    maximumClosedTurnLimit: 2,
    defaultByteLimit: 64 * 1024,
    minimumByteLimit: 16 * 1024,
    maximumByteLimit: 512 * 1024,
  },
  page: {
    defaultEntryLimit: 64,
    maximumEntryLimit: 256,
    defaultByteLimit: 128 * 1024,
    minimumByteLimit: 16 * 1024,
    maximumByteLimit: 1024 * 1024,
  },
  content: {
    defaultByteLimit: 16 * 1024,
    minimumByteLimit: 256,
    maximumByteLimit: 64 * 1024,
  },
} as const;

type ConversationContentKind = 'timeline_payload' | 'model_content' | 'process_detail' | 'change_file_diff' | 'reasoning_text';
type ConversationPageKind = ConversationSnapshotV2PageKind;
/** 历史分页保留规则更新的独立过程身份。 */
type ConversationProcessKind = 'reasoning' | 'tool' | 'command' | 'retry' | 'context_compaction' | 'context_update' | 'waiting' | 'warning';

/** 目录查询直接携带持久位置，避免逐条回查相同的来源别名和显示条目。 */
interface ConversationNavigationPlacementRow {
  transcript_entry_id: string | null;
  transcript_display_order: number | null;
  transcript_placement_revision: number | null;
  transcript_turn_id: string | null;
  transcript_opening_input_id: string | null;
  transcript_display_stage_id: string | null;
}

/** 将目录联查结果还原为共享位置；缺失别名仍按原契约拒绝整份损坏目录。 */
function conversationNavigationPlacement(row: ConversationNavigationPlacementRow, orderEpoch: number): ConversationTranscriptPlacement {
  if (!row.transcript_entry_id || row.transcript_placement_revision === null) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_CHANGED', '会话显示位置尚未覆盖当前条目，请稍后重试。', 409);
  }
  return {
    entryId: row.transcript_entry_id,
    order: row.transcript_display_order,
    orderEpoch,
    placementRevision: row.transcript_placement_revision,
    turnId: row.transcript_turn_id,
    openingInputId: row.transcript_opening_input_id,
    displayStageId: row.transcript_display_stage_id,
  };
}

/** 批注数量可同时是用户原话；原始提交和历史正文可证实空草稿时才补回这个事实。 */
const modelHistoryEmptyBrowserDraftSql = `COALESCE((
  SELECT CASE WHEN json_type(input_json, '$.composerDraft') = 'text' THEN trim(json_extract(input_json, '$.composerDraft')) = ''
              WHEN json_type(input_json, '$.text') = 'text' THEN
                trim(json_extract(input_json, '$.text')) = '' OR json_extract(input_json, '$.text') IS json_extract(input_json, '$.browserCommentContent')
         END
    FROM conversation_submissions
   WHERE id = conversation_model_history.submission_id AND conversation_id = conversation_model_history.conversation_id AND json_valid(input_json)
), json_type(content_json, '$.text') = 'text' AND (
  trim(json_extract(content_json, '$.text')) = '' OR json_extract(content_json, '$.text') = json_extract(content_json, '$.browserCommentContent')
))`;

// 模型历史持久化的是结构化 JSON；普通会话正文只读取其中的可见文本，绝不能把内部 tool_call 包装层当作消息正文。
// 用户消息的附件、任务布局、回答评论和网页评论是正文展示所需结构，保留原 JSON 交给 Renderer 还原；工具调用没有 text 字段，
// 继续保留原 JSON 预览供结构分类，Renderer 会按 toolPairId/type 将其从消息流排除。
// 旧任务历史只保存纯文字时，按同会话的发送身份补回展示快照；不读取或暴露执行配置。
// 首屏、历史分页和完整正文共用此投影，保证预览长度与内容句柄一致。
// 展示短文案必须先替换 text，再截断 JSON；否则首屏会读到执行原文，全文到达后才切换摘要。
const modelHistoryVisibleContentSql = `COALESCE(
  (SELECT json_patch(conversation_model_history.content_json, json_object(
     'text', ${modelHistoryTaskPushDisplayTextSql},
     'taskPushLayout', json_extract(submission.input_json, '$.taskPushLayout'),
     'attachments', COALESCE(json_extract(conversation_model_history.content_json, '$.attachments'), json_extract(submission.input_json, '$.attachments'), json('[]'))
   ))
   ${modelHistoryTaskPushSubmissionSql}),
  CASE
  WHEN conversation_model_history.role = 'user' AND json_valid(content_json)
   AND json_array_length(content_json, '$.browserComments') > 0 AND ${modelHistoryEmptyBrowserDraftSql}
    THEN json_remove(json_set(content_json, '$.text', COALESCE(${modelHistoryUserDisplayTextSql}, json_extract(content_json, '$.text')), '$.composerDraft', ''), '$.browserCommentContent')
  WHEN conversation_model_history.role = 'user'
   AND json_valid(content_json)
   AND ${modelHistoryUserDisplayTextSql} IS NOT NULL
    THEN json_remove(json_set(content_json, '$.text', ${modelHistoryUserDisplayTextSql}), '$.browserCommentContent')
  WHEN conversation_model_history.role = 'user'
   AND json_valid(content_json)
   AND (
     json_type(content_json, '$.attachments') = 'array'
     OR json_type(content_json, '$.taskPushLayout') = 'object'
     OR json_type(content_json, '$.conversationContext') = 'object'
     OR json_type(content_json, '$.browserComments') = 'array'
   )
    THEN json_remove(content_json, '$.browserCommentContent')
  WHEN json_valid(content_json) AND json_type(content_json, '$.text') = 'text'
    THEN json_extract(content_json, '$.text')
  ELSE ${modelHistoryContentWithToolProjectionSql('conversation_model_history')}
END)`;
const modelHistoryUserProviderItemSql = `(SELECT message.provider_item_id
  FROM conversation_submissions AS submission
  JOIN conversation_messages AS message
    ON message.conversation_id = submission.conversation_id
   AND message.role = 'user'
   AND message.client_message_id = submission.client_message_id
 WHERE conversation_model_history.role = 'user'
   AND submission.id = conversation_model_history.submission_id
   AND submission.conversation_id = conversation_model_history.conversation_id
   AND message.provider_item_id IS NOT NULL
 LIMIT 1)`;
const modelHistoryAssistantProviderItemSql = `(SELECT message.provider_item_id
  FROM conversation_messages AS message
  JOIN conversation_turns AS history_turn ON history_turn.id = conversation_model_history.turn_id
 WHERE message.conversation_id = conversation_model_history.conversation_id
   AND message.provider_turn_id = history_turn.provider_turn_id
   AND message.role = conversation_model_history.role
   AND message.created_at = conversation_model_history.confirmed_at
   AND message.content = ${modelHistoryVisibleContentSql}
 LIMIT 1)`;
const modelHistoryProviderItemSql = `COALESCE(
  CASE WHEN json_valid(content_json) THEN json_extract(content_json, '$.providerItemId') ELSE NULL END,
  ${modelHistoryUserProviderItemSql},
  conversation_model_history.expert_execution_id,
  ${modelHistoryAssistantProviderItemSql},
  CASE
    WHEN json_valid(reasoning_source_json)
      THEN COALESCE(
        json_extract(reasoning_source_json, '$.itemId'),
        json_extract(reasoning_source_json, '$.providerItemId')
      )
    ELSE NULL
  END
)`;
/** 用户原始创建时间由提交或精确 Provider 消息身份取得，不使用确认/更新时间。 */
const modelHistoryMessageCreatedAtSql = `CASE WHEN conversation_model_history.role = 'user' THEN COALESCE(
  (SELECT created_at FROM conversation_submissions
    WHERE id = conversation_model_history.submission_id AND conversation_id = conversation_model_history.conversation_id),
  (SELECT created_at FROM conversation_messages
    WHERE conversation_id = conversation_model_history.conversation_id AND role = 'user'
      AND provider_item_id = CASE WHEN json_valid(content_json)
        THEN json_extract(content_json, '$.providerItemId') END)
) END`;
const modelHistoryReasoningSummarySql = `CASE
  WHEN json_valid(reasoning_source_json)
   AND COALESCE(json_extract(reasoning_source_json, '$.readableSummary'), 0) = 1
    THEN 1
  ELSE 0
END`;
/** 对话列表、引用正文和正文句柄共用的可见对话边界，排除工具配对与思考摘要。 */
const modelHistoryDialogueSql = `role IN ('user', 'assistant') AND tool_pair_id IS NULL AND COALESCE(${modelHistoryReasoningSummarySql}, 0) = 0`;

/** 可用性与实际发送共用正文投影，列表查询无需组装附件和任务布局。 */
const confirmedDialogueRowsSql = `FROM (
  SELECT role, sequence, ${modelHistoryDialogueTextSql} AS text
  FROM conversation_model_history
  WHERE conversation_id = ? AND ${modelHistoryDialogueSql} AND ${modelHistoryVisibleInTranscriptSql}
)
WHERE trim(text, ${conversationDialogueWhitespaceSql}) <> ''`;
// 历史元数据按 Provider 消息身份取回；正文和时间只参与已有消息身份映射，不用于猜测问题。
const modelHistoryAssistantMetadataSql = `COALESCE(
  CASE WHEN json_valid(content_json) THEN json_extract(content_json, '$.assistantMessage') ELSE NULL END,
  (SELECT json_object(
      'phase', COALESCE(json_extract(item.payload_projection_json, '$.phase'), item.phase),
      'delivery', json_extract(item.payload_projection_json, '$.delivery'),
      'operationHandoff', json(CASE WHEN json_extract(item.payload_projection_json, '$.operationHandoff') = 1 THEN 'true' ELSE 'null' END),
      'questions', json_extract(item.payload_projection_json, '$.questions'))
     FROM conversation_provider_item_states AS item
    WHERE item.conversation_id = conversation_model_history.conversation_id
      AND item.turn_id = conversation_model_history.turn_id
      AND item.provider_thread_id = (SELECT provider_thread_id FROM conversation_turns WHERE id = conversation_model_history.turn_id)
      AND item.provider_item_id = ${modelHistoryProviderItemSql}
      AND item.item_type = 'agentMessage' AND json_valid(item.payload_projection_json)
    LIMIT 1),
  (SELECT message.metadata_json
     FROM conversation_messages AS message
    WHERE message.conversation_id = conversation_model_history.conversation_id
      AND message.provider_item_id = ${modelHistoryProviderItemSql}
      AND message.role = 'assistant' AND json_valid(message.metadata_json)
    LIMIT 1)
)`;
// 异步问题和操作交接不能占用最终正文锚点；完整分类在 mapModelHistoryRows 中执行。
const modelHistoryAssistantPhaseSql = `CASE
  WHEN json_valid(reasoning_source_json) AND json_extract(reasoning_source_json, '$.itemType') = 'plan' THEN 'plan'
  WHEN json_extract(${modelHistoryAssistantMetadataSql}, '$.delivery') = 'async'
    OR json_extract(${modelHistoryAssistantMetadataSql}, '$.operationHandoff') = 1 THEN 'prework'
  ELSE json_extract(${modelHistoryAssistantMetadataSql}, '$.phase')
END`;
/** 轮次最终正文的筛选条件，与普通会话的完成输出共用。 */
const modelHistoryCompletionOutputSql = `role = 'assistant' AND tool_pair_id IS NULL
  AND (
    ${modelHistoryAssistantPhaseSql} IN ('final_answer', 'finalAnswer', 'plan')
    OR (${modelHistoryAssistantPhaseSql} IS NULL AND ${modelHistoryReasoningSummarySql} = 0)
  )
  AND (NOT json_valid(content_json) OR COALESCE(json_extract(content_json, '$.type'), '') <> 'tool_call')`;
/** 命名使用已保存的非空正文，过程消息和可读思考摘要不消耗完整回复机会。 */
const modelHistoryCompletedReplySql = `${modelHistoryCompletionOutputSql}
  AND ${modelHistoryReasoningSummarySql} = 0 AND length(trim(${modelHistoryVisibleContentSql}, char(9, 10, 13, 32, 12288))) > 0`;
// 答复关联复用提交账本，历史分页与重启无需另建答复队列。
const modelHistoryQuestionAnswerSql = `(SELECT json_extract(submission.input_json, '$.questionAnswer')
  FROM conversation_submissions AS submission
 WHERE submission.id = conversation_model_history.submission_id
   AND submission.conversation_id = conversation_model_history.conversation_id
   AND conversation_model_history.role = 'user' AND json_valid(submission.input_json)
 LIMIT 1)`;
// 协议族优先读取新记录携带的语义字段，旧记录只读回退到创建该分段的冻结执行快照。
const modelHistoryProtocolFamilySql = `COALESCE(
  CASE WHEN json_valid(content_json) THEN json_extract(content_json, '$.protocolFamily') ELSE NULL END,
  CASE WHEN json_valid(reasoning_source_json) THEN json_extract(reasoning_source_json, '$.protocolFamily') ELSE NULL END,
  (SELECT execution.protocol_family
     FROM conversation_runtime_segments AS segment
     JOIN conversation_execution_snapshots AS execution ON execution.id = segment.execution_snapshot_id
    WHERE segment.id = conversation_model_history.segment_id
    LIMIT 1)
)`;
// 新记录使用稳定阶段身份；旧 Anthropic 正文只按分段和确认时间生成只读身份，不写回数据库。
const modelHistoryStageIdSql = `COALESCE(
  CASE WHEN json_valid(content_json) THEN json_extract(content_json, '$.stageId') ELSE NULL END,
  CASE WHEN json_valid(reasoning_source_json) THEN json_extract(reasoning_source_json, '$.stageId') ELSE NULL END,
  CASE
    WHEN conversation_model_history.role = 'assistant' AND ${modelHistoryProtocolFamilySql} = 'anthropic_messages'
      THEN 'legacy:' || conversation_model_history.segment_id || ':' || conversation_model_history.confirmed_at
    ELSE NULL
  END
)`;
/** 活动首屏与历史过程共用有界命令身份，数组参数也不读取或转发整段输出。 */
const commandIdentityPresentationSql = `'command', CASE WHEN json_type(detail_json, '$.payload.command') = 'array' THEN
  (SELECT substr(group_concat(part.value, ' '), 1, 4000) FROM
    (SELECT substr(value, 1, 4000) AS value FROM json_each(detail_json, '$.payload.command') WHERE type = 'text' ORDER BY key LIMIT 32) AS part)
  ELSE substr(json_extract(detail_json, '$.payload.command'), 1, 4000) END,
  'cwd', substr(json_extract(detail_json, '$.payload.cwd'), 1, 2000),
  'exitCode', COALESCE(json_extract(detail_json, '$.payload.exitCode'), json_extract(detail_json, '$.payload.result.details.exitCode'))`;

// 过程页同样从冻结执行快照恢复旧记录的协议归属。
const processProtocolFamilySql = `COALESCE(
  CASE WHEN json_valid(detail_json) THEN json_extract(detail_json, '$.protocolFamily') ELSE NULL END,
  (SELECT execution.protocol_family
     FROM conversation_runtime_segments AS segment
     JOIN conversation_execution_snapshots AS execution ON execution.id = segment.execution_snapshot_id
    WHERE segment.id = conversation_process_items.segment_id
    LIMIT 1)
)`;
// 旧 Anthropic 过程只有与 Assistant 正文时间完全相等时才安全归组，避免猜测跨阶段关系。
const processStageIdSql = `COALESCE(
  CASE WHEN json_valid(detail_json) THEN json_extract(detail_json, '$.stageId') ELSE NULL END,
  CASE
    WHEN ${processProtocolFamilySql} = 'anthropic_messages' AND EXISTS (
      SELECT 1
        FROM conversation_model_history AS history
       WHERE history.conversation_id = conversation_process_items.conversation_id
         AND history.turn_id = conversation_process_items.turn_id
         AND history.segment_id = conversation_process_items.segment_id
         AND history.role = 'assistant'
         AND history.confirmed_at = conversation_process_items.started_at
    )
      THEN 'legacy:' || conversation_process_items.segment_id || ':' || conversation_process_items.started_at
    ELSE NULL
  END
)`;
const modelHistoryFormalPlanSql = `CASE
  WHEN ${modelHistoryAssistantPhaseSql} = 'plan'
   AND EXISTS (
     SELECT 1
       FROM conversation_plan_actions AS plan_action
       JOIN conversation_provider_item_states AS formal_plan_item ON formal_plan_item.id = plan_action.plan_item_id
      WHERE plan_action.conversation_id = conversation_model_history.conversation_id
        AND plan_action.turn_id = conversation_model_history.turn_id
        AND formal_plan_item.provider_item_id = ${modelHistoryProviderItemSql}
   )
    THEN 1
  ELSE 0
END`;
export type ConversationSnapshotV2ErrorCode =
  | 'ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_ARGUMENT'
  | 'ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_CURSOR'
  | 'ZEUS_CONVERSATION_SNAPSHOT_V2_NOT_FOUND'
  | 'ZEUS_CONVERSATION_SNAPSHOT_V2_TURN_NOT_FOUND'
  | 'ZEUS_CONVERSATION_SNAPSHOT_V2_CHANGE_SET_NOT_FOUND'
  | 'ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_NOT_FOUND'
  | 'ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_CHANGED'
  | 'ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_TRANSITIONING'
  | 'ZEUS_CONVERSATION_SNAPSHOT_V2_BYTE_BUDGET_EXHAUSTED';

export class ConversationSnapshotV2Error extends Error {
  readonly name = 'ConversationSnapshotV2Error';

  constructor(
    readonly code: ConversationSnapshotV2ErrorCode,
    message: string,
    readonly statusCode: 400 | 404 | 409 | 413,
  ) {
    super(message);
  }
}

export interface ConversationSnapshotV2TurnFailure {
  /** 保留 AI 服务返回的具体错误身份和脱敏说明。 */
  cause?: UserFacingErrorCause;
  category: 'authentication' | 'rate_limit' | 'network' | 'configuration' | 'permission' | 'unknown';
  code: string | null;
  message: string;
  providerStatus: string | null;
  additionalDetails: string[];
}

export interface ConversationSnapshotV2TurnSummary {
  id: string;
  providerTurnId: string | null;
  submissionId: string | null;
  status: string;
  hasError: boolean;
  error: ConversationSnapshotV2TurnFailure | null;
  hasPlan: boolean;
  plan: ConversationSnapshotV2TurnPlan | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  agentKind: string | null;
  openingUserMessage: ConversationModelHistoryPageItem | null;
  completionOutput: ConversationModelHistoryPageItem | null;
  /**
   * 活动轮次最近过程的有界可见投影，覆盖尚未确认及刚完成的条目。
   * 这里只暴露 Snapshot V2 需要的展示字段，不把 Provider 摄取表直接当成客户端协议。
   */
  activeItems?: ConversationSnapshotV2ActiveItem[];
  activeItemsTruncated?: boolean;
  process: {
    available: boolean;
    latestSequence: number;
  };
  resourcesAvailable: boolean;
  changeSetAvailable: boolean;
}

export interface ConversationSnapshotV2ActiveItem {
  /** 长规则更新与历史过程共用完整正文句柄。 */
  instructionDetail?: BoundedContentProjection;
  /** 已完成长命令复用过程的有界身份与不可变全文入口。 */
  commandDetail?: {
    /** 命令和目录不依赖截断的活动载荷。 */
    presentation: Record<string, unknown> | null;
    /** 点击命令时才读取完整详情。 */
    content: BoundedContentProjection;
  };
  /** 用户消息原始创建时间，独立于条目进度更新。 */
  messageCreatedAt?: string;
  id: string;
  order: number;
  turnId: string;
  providerItemId: string;
  itemType: string;
  status: 'in_progress' | 'completed' | 'failed';
  phase: 'prework' | 'final_answer';
  /** 生成该条目的线协议族。 */
  protocolFamily?: string | null;
  /** 同一 Assistant 响应内摘要、思考与工具共享的展示阶段。 */
  stageId?: string | null;
  /** 问题自身携带已有答复，避免用户回答落在首屏范围之外时重新弹出。 */
  questionResponse?: AsyncQuestionResponse;
  text: BoundedContentProjection;
  payload: BoundedContentProjection;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  /** 活动投影与后续确认历史共用的显示身份。 */
  transcript: ConversationTranscriptEnvelope;
}

export interface ConversationSnapshotV2TurnPlan {
  explanation: string | null;
  steps: Array<{ step: string; status: 'pending' | 'inProgress' | 'completed' }>;
}

export interface ConversationSnapshotV2 {
  schemaVersion: 2;
  structureGeneration: typeof conversationSnapshotV2StructureGeneration;
  conversationSchemaGeneration: typeof conversationSchemaGeneration;
  throughEventSeq: number;
  eventStreamGeneration: string | null;
  /** 当前会话所有可见条目共用的位置代次。 */
  orderEpoch: number;
  conversation: {
    /** 下一轮上下文容量，不作为当前请求的实际用量分母。 */
    contextCapacityTokens: number | null;
    /** 最近的预算发送或原生读回证据。 */
    contextCapacityEvidence: import('@zeus/shared').ContextCapacityEvidence | null;
    id: string;
    projectId: string;
    taskId: string | null;
    title: string;
    titleRedacted: boolean;
    status: string;
    stage: string;
    stageUpdatedAt: string;
    archived: boolean;
    transportKind: string;
    providerState: string;
    providerModel: string | null;
    providerSettings: ConversationSnapshotV2ProviderSettings | null;
    nextTurnSettings: ConversationSnapshotV2NextTurnSettings | null;
    agentKind: string | null;
    createdAt: string;
    updatedAt: string;
  };
  openSegment: {
    id: string;
    runtimeKind: string;
    state: string;
    nativeSessionId: string | null;
    providerModel: string | null;
    openedAt: string;
    acceptedAt: string | null;
    updatedAt: string;
  } | null;
  activeTurn: ConversationSnapshotV2TurnSummary | null;
  recentClosedTurns: ConversationSnapshotV2TurnSummary[];
  sessionMetrics: ConversationSessionMetricsSnapshot | null;
  executionContext?: ConversationSnapshotV2ExecutionContext;
  collections: {
    timeline: { throughSequence: number };
    modelHistory: { throughSequence: number };
    process: { throughSequence: number };
    resources: { available: boolean; assistantDeliverablesAvailable: boolean };
  };
  limits: {
    closedTurnLimit: number;
    byteLimit: number;
    returnedTurnCount: number;
    responseBytes: number;
  };
}

export interface ConversationSnapshotV2ExecutionContext {
  cwd: string | null;
  branch: string | null;
  isGitRepository: boolean | null;
  /** 最近原生命令的执行现场，仅供展示，不修改会话的默认执行目录。 */
  recentCommand?: Pick<ConversationSnapshotV2ExecutionContext, 'cwd' | 'branch' | 'isGitRepository'>;
}

export interface ConversationSnapshotV2ProviderSettings {
  generationId?: string;
  sequence?: number;
  model: string;
  effort?: string;
  serviceTier?: string | null;
}

export interface ConversationSnapshotV2NextTurnSettings {
  /** 下一轮选择的窗口容量。 */
  contextCapacityTokens?: number | null;
  model: string;
  effort?: string;
  serviceTier?: string | null;
  permissionMode: 'read-only' | 'auto' | 'auto-review' | 'full-access';
  collaborationMode: 'default' | 'plan';
}

export type ConversationSnapshotV2Page<T> = ConversationSnapshotV2WirePage<T>;

export interface ConversationTimelinePageItem {
  id: string;
  sequence: number;
  eventKind: string;
  turnId: string | null;
  submissionId: string | null;
  segmentId: string | null;
  occurredAt: string;
  payload: BoundedContentProjection;
}

export interface ConversationModelHistoryPageItem {
  /** 用户原始创建时间；非用户条目不携带。 */
  messageCreatedAt?: string;
  id: string;
  sequence: number;
  turnId: string;
  submissionId: string | null;
  clientUserMessageId: string | null;
  providerItemId: string | null;
  reasoningSummary: boolean;
  phase: string | null;
  /** 保留异步交付与问题结构，旧记录按身份从原载荷恢复。 */
  assistantMessage?: AssistantMessageMetadata;
  /** 本条用户消息所回答的原问题。 */
  questionAnswer?: AsyncQuestionAnswer;
  /** 问题答复可能位于其他历史页，状态仍按原问题身份恢复。 */
  questionResponse?: AsyncQuestionResponse;
  /** 生成该历史条目的线协议族。 */
  protocolFamily?: string | null;
  /** 该历史条目所属的稳定展示阶段。 */
  stageId?: string | null;
  formalPlan: boolean;
  segmentId: string;
  role: string;
  toolPairId: string | null;
  confirmedAt: string;
  actorKind: string | null;
  actorId: string | null;
  actor: Record<string, unknown> | null;
  expertExecutionId: string | null;
  content: BoundedContentProjection;
  toolResult: ConversationToolResultDescriptor | null;
  /** 新分段首条用户消息携带已接纳的模型切换事实，供首屏与历史分页无跳动渲染。 */
  routeSwitch?: ConversationRouteSwitch;
  /** 跨快照、实时与分页保持不变的显示身份和位置。 */
  transcript: ConversationTranscriptEnvelope;
}

export interface ConversationProcessPageItem {
  id: string;
  sequence: number;
  turnId: string;
  segmentId: string;
  providerItemId: string | null;
  /** 生成该过程条目的线协议族。 */
  protocolFamily?: string | null;
  /** 该过程条目所属的稳定展示阶段。 */
  stageId?: string | null;
  kind: ConversationProcessKind;
  status: string;
  title: string;
  sourceEventId: string | null;
  startedAt: string;
  completedAt: string | null;
  presentation: Record<string, unknown> | null;
  detail: BoundedContentProjection;
  /** Google AGY 的原文可在该思考块继续追加时按位置续读。 */
  reasoningText?: ConversationReasoningTextProjection;
  toolResult: ConversationToolResultDescriptor | null;
  /** 跨快照、实时与分页保持不变的显示身份和位置。 */
  transcript: ConversationTranscriptEnvelope;
}

export interface ConversationResourcePageItem {
  /** 资源所属消息的持久显示身份，不受 Provider 线程续接影响。 */
  ownerEntryId: string | null;
  id: string;
  turnId: string;
  itemId: string;
  sourceIndex: number;
  kind: string;
  presentation: string;
  displayName: string;
  /** 文件匹配使用已登记的项目相对路径，不能把链接标题当成目标。 */
  projectRelativePath: string | null;
  /** 目录外文件保留原引用及系统打开语义。 */
  externalReference?: string | null;
  /** 网站匹配使用已登记的 URL，打开仍须提交资源身份。 */
  url: string | null;
  mimeType: string | null;
  previewKind: string | null;
  iconKind: string | null;
  attachmentRef: string | null;
  /** 正文引用用于准确挂接文件或图片，不暴露受管归档位置。 */
  sourceReference?: string | null;
  taskPushAttachmentKey: string | null;
  origin: string | null;
  delivery: 'assistant' | null;
  createdAt: string;
  updatedAt: string;
  accessPolicy: 'authorized_open_intent_or_preview';
  /** 跨资源分页保持不变的显示身份和位置。 */
  transcript: ConversationTranscriptEnvelope;
}

export interface ConversationChangeSetSummary {
  id: string;
  projectId: string;
  conversationId: string;
  turnId: string;
  providerTurnId: string;
  state: string;
  preImageDigest: string | null;
  postImageDigest: string | null;
  hasConflict: boolean;
  unavailableReason: string | null;
  createdAt: string;
  updatedAt: string;
  fileCount: number;
  addedLines: number;
  deletedLines: number;
  diffBytes: number;
}

export interface ConversationChangeFilePageItem {
  id: string;
  changeSetId: string;
  sourceItemId: string | null;
  sourceIndex: number;
  oldPath: string | null;
  newPath: string | null;
  changeType: string;
  addedLines: number;
  deletedLines: number;
  preHash: string | null;
  postHash: string | null;
  preExists: boolean;
  postExists: boolean;
  reversible: boolean;
  unavailableReason: string | null;
  diffBytes: number;
  diffHandle: string | null;
  detailState: 'available' | 'transitioning';
  createdAt: string;
  updatedAt: string;
}

export interface ConversationContentPage {
  schemaVersion: 2;
  structureGeneration: typeof conversationSnapshotV2StructureGeneration;
  conversationId: string;
  kind: ConversationContentKind;
  mimeType: string;
  text: string;
  offset: number;
  nextOffset: number | null;
  totalCharacters: number;
  totalBytes: number;
  contentByteLimit: number;
  redacted: boolean;
}

type BoundedContentProjection = ConversationSnapshotV2BoundedContent;
type ConversationToolResultDescriptor = ConversationSnapshotV2ToolResult;

interface ConversationRow {
  /** 旧会话经增量迁移后保持空预算。 */
  context_capacity_tokens: number | null;
  id: string;
  project_id: string;
  task_id: string | null;
  title: string;
  status: string;
  stage: string;
  stage_updated_at: string;
  archived: number;
  transport_kind: string;
  provider_state: string;
  provider_model: string | null;
  provider_settings_json: string;
  next_turn_settings_json: string;
  permission_mode: string;
  collaboration_mode: string;
  agent_kind: string | null;
  created_at: string;
  updated_at: string;
}

interface TurnRow {
  id: string;
  provider_turn_id: string | null;
  client_submission_id: string | null;
  status: string;
  has_error: number;
  error_code: string | null;
  error_message: string | null;
  error_provider_status: string | null;
  error_provider_info: string | null;
  error_provider_http_status: number | null;
  error_additional_details: string | null;
  /** 读取已有原因记录，不修改历史数据。 */
  error_cause_json: string | null;
  has_plan: number;
  plan_json: string | null;
  legacy_plan_text: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  agent_kind: string | null;
}

interface SequenceCursorPayload {
  /** 轮次过程从最近向更早读取；缺省保持正序游标语义。 */
  direction?: 'forward' | 'tail';
  version: 2;
  type: 'sequence';
  kind: 'timeline' | 'model_history' | 'process' | 'commands';
  conversationId: string;
  scope: string;
  afterSequence: number;
  throughSequence: number;
  throughEventSeq: number;
}

interface ReverseSequenceCursorPayload {
  version: 2;
  type: 'reverse_sequence';
  kind: 'model_history';
  conversationId: string;
  beforeSequence: number;
  throughSequence: number;
  throughEventSeq: number;
}

interface ResourceCursorPayload {
  version: 2;
  type: 'resource';
  kind: 'resources';
  conversationId: string;
  /** 缺省为既有正序游标，倒序读取继续沿最近资源向前翻页。 */
  direction?: 'forward' | 'tail';
  after: ResourceOrderKey;
  through: ResourceOrderKey;
  throughEventSeq: number;
}

interface ChangeFileCursorPayload {
  version: 2;
  type: 'change_file';
  kind: 'change_files';
  conversationId: string;
  scope: string;
  after: ChangeFileOrderKey;
  through: ChangeFileOrderKey;
  throughEventSeq: number;
}

interface ContentHandlePayload {
  version: 2;
  type: 'content';
  kind: Exclude<ConversationContentKind, 'reasoning_text'>;
  conversationId: string;
  identity: string;
  turnId: string | null;
  revision: string;
  totalCharacters: number;
  totalBytes: number;
}

/** AGY 在同一过程项中只追加原文，因此正文位置跨更新有效。 */
type ReasoningTextHandle = Pick<ContentHandlePayload, 'version' | 'type' | 'conversationId' | 'identity'> & { kind: 'reasoning_text'; turnId: string };

interface ResourceOrderKey {
  createdAt: string;
  sourceIndex: number;
  id: string;
}

interface ChangeFileOrderKey {
  sourceIndex: number;
  id: string;
}

type CursorPayload = SequenceCursorPayload | ReverseSequenceCursorPayload | ResourceCursorPayload | ChangeFileCursorPayload | ContentHandlePayload | ReasoningTextHandle;

interface ModelHistoryProjectionRow {
  id: string;
  sequence: number;
  turn_id: string;
  submission_id: string | null;
  client_user_message_id: string | null;
  message_created_at: string | null;
  provider_item_id: string | null;
  reasoning_summary: number;
  assistant_phase: string | null;
  assistant_metadata_json: string | null;
  question_answer_json: string | null;
  protocol_family: string | null;
  stage_id: string | null;
  formal_plan: number;
  segment_id: string;
  role: string;
  tool_pair_id: string | null;
  confirmed_at: string;
  actor_kind: string | null;
  actor_id: string | null;
  actor_snapshot_json: string | null;
  expert_execution_id: string | null;
  content_preview: string;
  content_bytes: number;
  content_characters: number;
}

const previewCharacterLimit = 2_048;
/** 从 AGY 原始过程项读取独立的纯文本，避免使用含有重复摘要的 JSON 预览。 */
const acpReasoningTextSql = "CASE WHEN kind = 'reasoning' AND (source_event_id GLOB 'antigravity:reasoning:*' OR source_event_id GLOB 'grok:reasoning:*') THEN json_extract(detail_json, '$.text') END";

/** 为实时推送和历史过程建立相同的续读位置；游标计量使用脱敏前的原文。 */
export function projectAntigravityReasoningText(conversationId: string, turnId: string, identity: string, preview: string, totalCharacters?: number): ConversationReasoningTextProjection {
  const handle = encodeCursor({ version: 2, type: 'content', kind: 'reasoning_text', conversationId, turnId, identity });
  const readCharacters = Array.from(preview).length;
  return { text: redactSensitivePreview(preview).text, source: { handle, readCharacters, totalCharacters: totalCharacters ?? readCharacters } };
}
const activeTurnItemLimit = 64;
const maximumCursorLength = 4_096;
const stableChangeSetStates = new Set(['applied', 'undone', 'conflicted', 'unavailable']);

/**
 * Snapshot V2 只执行有界投影查询；不会调用 V1 的全历史 repository。
 * 游标携带第一页读取时的高水位，后续追加的数据不会插入当前分页窗口。
 */
/** 侧栏和待处理共享未结束且无有效答复的判定。 */
const pendingAsyncQuestionSql = `message.role = 'assistant' AND message.provider_turn_id IS NOT NULL AND message.provider_item_id IS NOT NULL
          AND json_valid(message.metadata_json) AND json_extract(message.metadata_json, '$.delivery') = 'async'
          AND NOT EXISTS (
            SELECT 1 FROM conversation_turns AS turn
             WHERE turn.conversation_id = message.conversation_id
               AND (turn.provider_turn_id = message.provider_turn_id OR turn.id = message.provider_turn_id)
               AND (turn.status IN ('completed', 'interrupted', 'failed') OR turn.completed_at IS NOT NULL)
          )
          AND NOT EXISTS (
            SELECT 1 FROM conversation_messages AS final_message
             WHERE final_message.conversation_id = message.conversation_id
               AND final_message.provider_turn_id = message.provider_turn_id AND final_message.role = 'assistant'
               AND json_valid(final_message.metadata_json) AND json_extract(final_message.metadata_json, '$.messageKind') = 'final'
          )
          AND NOT EXISTS (
            SELECT 1 FROM conversation_submissions AS submission
             WHERE submission.conversation_id = message.conversation_id
               AND submission.status NOT IN ('failed', 'cancelled', 'deleted') AND json_valid(submission.input_json)
               AND json_extract(submission.input_json, '$.questionAnswer.providerItemId') = message.provider_item_id
               AND json_extract(submission.input_json, '$.questionAnswer.providerTurnId') = message.provider_turn_id
          )`;

export class ConversationSnapshotV2Repository {
  /** 系统消息独立于模型历史，但共用产品会话的持久位置。 */
  readonly systemMessages: ConversationSystemMessageRepository;
  /** 读取既有正文时只投影位置索引，不修改正文表。 */
  private readonly transcript: ConversationTranscriptRepository;

  constructor(
    private readonly db: ZeusDatabasePort,
    private readonly artifactStore?: ArtifactStore,
  ) {
    this.transcript = new ConversationTranscriptRepository(db);
    this.systemMessages = new ConversationSystemMessageRepository(db);
  }

  /** 只读取未结束轮次的异步问题元数据与答复身份，侧栏不依赖历史分页或加载消息正文。 */
  pendingAsyncQuestionConversationIds(projectIds: readonly string[]): Set<string> {
    if (projectIds.length === 0) return new Set();
    /** 正式终态和最终交付关闭提醒；活动轮次的答复失败、取消或删除后仍允许再次回答。 */
    const questions = this.db.select<{ conversation_id: string; metadata_json: string }>(
      `SELECT message.conversation_id, message.metadata_json
         FROM conversation_messages AS message
         JOIN conversations AS conversation ON conversation.id = message.conversation_id
        WHERE conversation.project_id IN (SELECT value FROM json_each(?)) AND conversation.archived = 0
          AND ${pendingAsyncQuestionSql}`,
      [JSON.stringify(projectIds)],
    );
    return new Set(questions.filter((question) => asyncMessageQuestions(parseJsonRecordOrNull(question.metadata_json) ?? {}).length > 0).map((question) => question.conversation_id));
  }

  /** 从当前可交互轮次读取待答通知，点击时可按原消息身份重查。 */
  pendingAsyncQuestionNotifications(input: { projectId?: string; id?: string; before?: NotificationPosition; limit: number }): AsyncQuestionNotification[] {
    /** 分页边界与统一列表的时间、来源、身份倒序一致。 */
    const { projectId, id, before, limit } = input;
    /** 搜索范围先约束原项目或原消息，所有外部值使用绑定参数。 */
    const filters = `${projectId ? ' AND conversation.project_id = ?' : ''}${id ? ' AND message.id = ?' : ''}${
      before ? " AND (message.created_at < ? OR (message.created_at = ? AND ('question' < ? OR ('question' = ? AND message.id < ?))))" : ''
    }`;
    /** 只读取活动轮次的元数据，避免加载会话正文、答复或附件。 */
    const rows = this.db.select<Omit<AsyncQuestionNotification, 'source' | 'excerpt'> & { metadata: string }>(
      `SELECT message.id, conversation.project_id AS projectId, project.name AS projectName, conversation.id AS conversationId, conversation.title,
              message.provider_turn_id AS providerTurnId, message.provider_item_id AS providerItemId, message.created_at AS occurredAt, message.metadata_json AS metadata
         FROM conversation_turns AS active_turn
         JOIN conversations AS conversation ON conversation.id = active_turn.conversation_id
         JOIN projects AS project ON project.id = conversation.project_id AND project.deleted_at IS NULL
         JOIN conversation_messages AS message ON message.conversation_id = conversation.id AND message.provider_turn_id = active_turn.provider_turn_id
        WHERE active_turn.status IN ('running', 'waiting', 'dispatching') AND active_turn.completed_at IS NULL
          AND conversation.archived = 0 AND conversation.transport_kind = 'codex_native' AND conversation.listing_scope IN ('ordinary', 'automation_inbox')
          AND ${pendingAsyncQuestionSql}${filters}
        ORDER BY message.created_at DESC, message.id DESC`,
      [...(projectId ? [projectId] : []), ...(id ? [id] : []), ...(before ? [before.occurredAt, before.occurredAt, before.source, before.source, before.id] : [])],
    );
    /** 结构校验在分页限量之前，旧消息的无效元数据不会占用名额。 */
    const items: AsyncQuestionNotification[] = [];
    for (const { metadata, ...row } of rows) {
      /** 只附首题简短摘要，详细表单仍由会话加载。 */
      const question = asyncMessageQuestions(parseJsonRecordOrNull(metadata) ?? {})[0];
      if (!question) continue;
      items.push({ ...row, title: redactSensitivePreview(row.title).text, excerpt: redactSensitivePreview(question.question).text.replace(/\s+/gu, ' ').trim().slice(0, 120), source: 'question' });
      if (items.length === limit) break;
    }
    return items;
  }

  /** 只从当前运行分段的命令事实读取目录，不解析命令文本、模型回复或其他会话。 */
  readRecentCommandCwd(conversationIdValue: string): string | null {
    /** 限定会话身份，查询仅返回单个短路径，不读取完整工具输出。 */
    const conversationId = requiredIdentity(conversationIdValue, 'conversationId');
    /** 过程序号保留命令的开始顺序，旧命令较晚完成不会覆盖较新的执行现场。 */
    const row = this.db.get<{ cwd: string | null }>(
      `SELECT CASE WHEN json_type(process.detail_json, '$.payload.cwd') = 'text'
                        AND length(json_extract(process.detail_json, '$.payload.cwd')) BETWEEN 1 AND 4096
                   THEN json_extract(process.detail_json, '$.payload.cwd') END AS cwd
         FROM conversation_process_items AS process
         JOIN conversation_runtime_segments AS segment ON segment.id = process.segment_id
        WHERE process.conversation_id = ? AND segment.conversation_id = process.conversation_id
          AND segment.state = 'current' AND process.kind = 'command'
          AND json_extract(process.detail_json, '$.itemType') = 'commandExecution'
        ORDER BY process.process_sequence DESC LIMIT 1`,
      [conversationId],
    );
    return row?.cwd ?? null;
  }

  /** 同步读取全部发言目录，只取短文本与身份，不装载工具正文或创建持久目录。 */
  readNavigation(conversationIdValue: string): ConversationNavigationSnapshot {
    /** 会话范围由路由校验，存储层仍拒绝空身份。 */
    const conversationId = requiredIdentity(conversationIdValue, 'conversationId');
    /** 全份目录共享同一位置代次，不能为每条消息重复读取状态表。 */
    const orderEpoch = this.transcript.orderEpoch(conversationId);
    /** 目录和事件进度处于同一次同步读取中。 */
    const throughEventSeq = this.throughEventSeq(conversationId);
    /** 沿现有会话顺序索引读取；数据库内截断，正文不进入目录响应。 */
    const rows = this.db.select<
      {
        id: string;
        sequence: number;
        turn_id: string;
        provider_turn_id: string | null;
        client_user_message_id: string | null;
        message_created_at: string | null;
        provider_item_id: string | null;
        segment_id: string;
        role: string;
        confirmed_at: string;
        status: string;
        preview: string;
        assistant_phase: string | null;
        assistant_metadata_json: string | null;
        formal_plan: number;
        /** 正式计划可能来自思考摘要，位置别名须保持原始分面。 */
        reasoning_summary: number;
        question_answer_json: string | null;
      } & ConversationNavigationPlacementRow
    >(
      `SELECT conversation_model_history.id, conversation_model_history.sequence,
        conversation_model_history.turn_id, turn.provider_turn_id, turn.status,
        submission.client_message_id AS client_user_message_id,
        ${modelHistoryProviderItemSql} AS provider_item_id,
              ${modelHistoryMessageCreatedAtSql} AS message_created_at,
        conversation_model_history.role, conversation_model_history.segment_id, conversation_model_history.confirmed_at,
        ${modelHistoryAssistantPhaseSql} AS assistant_phase,
        ${modelHistoryAssistantMetadataSql} AS assistant_metadata_json,
        ${modelHistoryFormalPlanSql} AS formal_plan,
        ${modelHistoryReasoningSummarySql} AS reasoning_summary,
        ${modelHistoryQuestionAnswerSql} AS question_answer_json,
        transcript_entry.id AS transcript_entry_id,
        transcript_entry.display_order AS transcript_display_order,
        transcript_entry.placement_revision AS transcript_placement_revision,
        transcript_entry.turn_id AS transcript_turn_id,
        transcript_entry.opening_input_id AS transcript_opening_input_id,
        transcript_entry.display_stage_id AS transcript_display_stage_id,
        substr(CASE WHEN json_valid(content_json) THEN COALESCE(
          NULLIF(json_extract(content_json, '$.displayText'), ''),
          NULLIF(json_extract(content_json, '$.text'), ''),
          CASE WHEN json_type(content_json, '$') = 'text' THEN json_extract(content_json, '$') END,
          (SELECT group_concat(json_extract(value, '$.name'), '、') FROM json_each(content_json, '$.attachments')),
          '') ELSE content_json END, 1, 1024) AS preview
      FROM conversation_model_history
      JOIN conversation_turns AS turn ON turn.id = conversation_model_history.turn_id AND turn.conversation_id = conversation_model_history.conversation_id
      LEFT JOIN conversation_submissions AS submission ON submission.id = conversation_model_history.submission_id AND submission.conversation_id = conversation_model_history.conversation_id
      LEFT JOIN conversation_transcript_aliases AS transcript_alias
        ON transcript_alias.conversation_id = conversation_model_history.conversation_id
       AND transcript_alias.source_domain = 'model_history'
       AND transcript_alias.source_scope = conversation_model_history.segment_id
       AND transcript_alias.source_id = conversation_model_history.id
       AND transcript_alias.facet = CASE WHEN ${modelHistoryReasoningSummarySql} = 1 THEN 'reasoning_block' ELSE 'body' END
      LEFT JOIN conversation_transcript_entries AS transcript_entry
        ON transcript_entry.conversation_id = transcript_alias.conversation_id AND transcript_entry.id = transcript_alias.entry_id
      WHERE conversation_model_history.conversation_id = ?
        AND ${modelHistoryVisibleInTranscriptSql}
        AND conversation_model_history.role IN ('user', 'assistant') AND tool_pair_id IS NULL
        AND (NOT json_valid(content_json) OR COALESCE(json_extract(content_json, '$.type'), '') <> 'tool_call')
        -- 来源记录也用于普通答复；沿用正文分类，只排除可读思考摘要。
        AND (conversation_model_history.role = 'user' OR ${modelHistoryReasoningSummarySql} = 0 OR ${modelHistoryAssistantPhaseSql} = 'plan')
      ORDER BY conversation_model_history.sequence`,
      [conversationId],
    );
    /** 消息正文与过程边界复用同一批位置；原本不进入目录的空助手记录仍不要求位置。 */
    const positionedRows = rows.map((row) => ({ ...row, placement: row.role === 'user' || row.preview.trim() ? conversationNavigationPlacement(row, orderEpoch) : null }));
    /** 同轮补充发言共用最终答复；正式计划只有在没有最终答复时使用。 */
    const answers = new Map<string, { text: string; final: boolean }>();
    /** 内容存在性不依赖最终答复，失败轮次也必须拥有补读入口。 */
    const contentTurnIds = new Set<string>();
    /** 每次用户发言独立占一条刻度，使用持久身份去重。 */
    const entries = new Map<string, ConversationNavigationEntry>();
    for (const row of positionedRows) {
      /** 脱敏沿用现有历史预览规则。 */
      const text = redactSensitivePreview(row.preview).text;
      if (row.role === 'assistant') {
        if (text.trim()) contentTurnIds.add(row.turn_id);
        /** 旧历史没有 phase 时与既有正文适配器保持相同的最终答复口径。 */
        const final = row.assistant_phase !== 'plan' && classifyAssistantMessage(parseJsonRecordOrNull(row.assistant_metadata_json) ?? {}, row.assistant_phase || 'final_answer') === 'final';
        if (text.trim() && (final || (row.formal_plan === 1 && !answers.get(row.turn_id)?.final))) answers.set(row.turn_id, { text: conversationNavigationExcerpt(text, 320), final });
        continue;
      }
      /** 异步答案复用历史正文补齐原题的读取路径。 */
      const questionAnswer = row.question_answer_json ? this.questionAnswer(conversationId, row.question_answer_json) : null;
      /** 已回答卡片预览展示用户选择，不以助手最终答复覆盖。 */
      const questionExcerpt = questionAnswer ? conversationQuestionNavigationExcerpt({ questions: questionAnswer.questions }, { answers: questionAnswer.answers }) : null;
      /** 客户端身份能连接发送前后两份投影，缺失时使用模型身份或历史身份。 */
      const identity = row.client_user_message_id ? `client:${row.client_user_message_id}` : row.provider_item_id ? `provider:${row.provider_item_id}` : `history:${row.id}`;
      if (!entries.has(identity))
        entries.set(identity, {
          id: row.id,
          turnId: row.turn_id,
          providerTurnId: row.provider_turn_id,
          clientUserMessageId: row.client_user_message_id,
          providerItemId: row.provider_item_id,
          sequence: row.sequence,
          occurredAt: row.message_created_at ?? row.confirmed_at,
          prompt: questionExcerpt ? redactSensitivePreview(questionExcerpt.prompt).text : conversationNavigationExcerpt(text, 160),
          response: questionExcerpt ? redactSensitivePreview(questionExcerpt.response).text : '',
          status: row.status,
          placement: row.placement!,
        });
    }
    /** 普通发言保持模型历史顺序，答题卡保留自己的答案摘录。 */
    const directory: ConversationNavigationEntry[] = [...entries.values()].map((entry) => ({ ...entry, hasContent: contentTurnIds.has(entry.turnId), response: entry.response || answers.get(entry.turnId)?.text || '' }));
    /** 同步询问独立存储，必须进入完整目录而不能只依赖已加载正文。 */
    const requests = this.db.select<{ id: string; turn_id: string; provider_turn_id: string | null; payload_json: string; response_json: string; contains_secret: number; occurred_at: string } & ConversationNavigationPlacementRow>(
      `SELECT request.id, request.turn_id, turn.provider_turn_id, request.payload_json, request.response_json, request.contains_secret,
              COALESCE(request.resolved_at, request.created_at) AS occurred_at,
              transcript_entry.id AS transcript_entry_id,
              transcript_entry.display_order AS transcript_display_order,
              transcript_entry.placement_revision AS transcript_placement_revision,
              transcript_entry.turn_id AS transcript_turn_id,
              transcript_entry.opening_input_id AS transcript_opening_input_id,
              transcript_entry.display_stage_id AS transcript_display_stage_id
         FROM conversation_server_requests AS request
         JOIN conversation_turns AS turn ON turn.id = request.turn_id AND turn.conversation_id = request.conversation_id
         LEFT JOIN conversation_transcript_aliases AS transcript_alias
           ON transcript_alias.conversation_id = request.conversation_id AND transcript_alias.source_domain = 'request'
          AND transcript_alias.source_scope = request.turn_id AND transcript_alias.source_id = request.id AND transcript_alias.facet = 'request_answer'
         LEFT JOIN conversation_transcript_entries AS transcript_entry
           ON transcript_entry.conversation_id = transcript_alias.conversation_id AND transcript_entry.id = transcript_alias.entry_id
        WHERE request.conversation_id = ? AND request.status = 'resolved'
          AND request.request_kind = 'request_user_input' AND request.response_json IS NOT NULL
        ORDER BY occurred_at, request.id`,
      [conversationId],
    );
    for (const request of requests) {
      /** 与正文共享规范题目和脱敏答案口径，整张卡只建立一个身份。 */
      const excerpt = conversationQuestionNavigationExcerpt(parseJsonRecordOrNull(request.payload_json), parseJsonRecordOrNull(request.response_json), request.contains_secret === 1);
      if (!excerpt) continue;
      /** 已回答卡片与普通发言共用本次目录的位置代次。 */
      const placement = conversationNavigationPlacement(request, orderEpoch);
      /** 同步卡片没有模型消息序号，按答案提交时间插入并保持模型消息原顺序。
       * ponytail: 插入为 O(卡片数 × 目录数)，目录达到万级卡片时改为双游标合并。 */
      const index = directory.findIndex((entry) => entry.occurredAt > request.occurred_at);
      directory.splice(index < 0 ? directory.length : index, 0, {
        id: `request:${request.id}`,
        requestId: request.id,
        turnId: request.turn_id,
        providerTurnId: request.provider_turn_id,
        clientUserMessageId: null,
        providerItemId: null,
        sequence: 1,
        occurredAt: request.occurred_at,
        prompt: redactSensitivePreview(excerpt.prompt).text,
        response: redactSensitivePreview(excerpt.response).text,
        status: 'resolved',
        placement,
      });
    }
    directory.sort((left, right) => (left.placement?.order ?? Number.MAX_SAFE_INTEGER) - (right.placement?.order ?? Number.MAX_SAFE_INTEGER) || left.id.localeCompare(right.id));
    /** 沟通边界来自持久消息位置；操作交接与非正式计划不构成可见边界。 */
    const messageBoundaries = positionedRows
      .filter((row) => {
        if (!row.placement) return false;
        if (row.role !== 'assistant') return true;
        if (!row.preview.trim()) return false;
        if (row.assistant_phase === 'plan' && row.formal_plan !== 1) return false;
        return parseJsonRecordOrNull(row.assistant_metadata_json)?.operationHandoff !== true;
      })
      .map((row) => ({
        turnId: row.turn_id,
        providerTurnId: row.provider_turn_id,
        occurredAt: row.role === 'user' ? (row.message_created_at ?? row.confirmed_at) : row.confirmed_at,
        placement: row.placement!,
      }));
    /** 已回答询问也切断过程；同一消息的多个来源只登记一个边界。 */
    const boundaries = [
      ...new Map(
        [
          ...messageBoundaries,
          ...directory.filter((entry) => entry.requestId && entry.placement).map((entry) => ({ turnId: entry.turnId, providerTurnId: entry.providerTurnId, occurredAt: entry.occurredAt, placement: entry.placement! })),
        ].map((row) => [row.placement.entryId, row]),
      ).values(),
    ]
      .filter((row) => row.placement.order !== null)
      .sort((left, right) => left.placement.order! - right.placement.order!);
    /** 每个区间仅包含身份、位置和总数，长工具输出不会进入首屏。 */
    const ranges = boundaries.map((row, index) => {
      const next = boundaries[index + 1];
      /** 仅当结束边界属于同一轮次时，才构成可计时的闭合阶段时间窗。 */
      const sameTurnBeforeAt = next && next.turnId === row.turnId ? next.occurredAt : null;
      return {
        id: `turn-work-group:${row.placement.entryId}`,
        turnId: row.turnId,
        providerTurnId: row.providerTurnId,
        afterEntryId: row.placement.entryId,
        beforeEntryId: next?.placement.entryId ?? null,
        afterOrder: row.placement.order!,
        beforeOrder: next?.placement.order ?? null,
        afterAt: row.occurredAt,
        sameTurnBeforeAt,
      };
    });
    /** 固定区间、位置、别名的扫描顺序，使每个区间使用轮次位置索引，避免别名反复遍历全部区间。 */
    const counts = this.db.select<{ id: string; item_count: number; first_started_at: string | null }>(
      `SELECT json_extract(boundary.value, '$.id') AS id,
              COUNT(DISTINCT CASE WHEN alias.facet = 'tool_activity' THEN entry.id END) AS item_count,
              MIN(conversation_process_items.started_at) AS first_started_at
         FROM json_each(?) AS boundary
         CROSS JOIN conversation_transcript_entries AS entry
           ON entry.conversation_id = ? AND entry.turn_id = json_extract(boundary.value, '$.turnId')
          AND entry.display_order > json_extract(boundary.value, '$.afterOrder')
          AND (json_extract(boundary.value, '$.beforeOrder') IS NULL OR entry.display_order < json_extract(boundary.value, '$.beforeOrder'))
         CROSS JOIN conversation_transcript_aliases AS alias
           ON alias.conversation_id = entry.conversation_id AND alias.entry_id = entry.id
         LEFT JOIN conversation_process_items
           ON alias.source_domain = 'process' AND conversation_process_items.conversation_id = alias.conversation_id
          AND conversation_process_items.segment_id = alias.source_scope AND conversation_process_items.id = alias.source_id
        WHERE entry.removed_revision IS NULL AND (
          alias.facet = 'tool_activity' OR (alias.facet = 'reasoning_block' AND conversation_process_items.kind = 'reasoning' AND (
            conversation_process_items.source_event_id GLOB 'pi:block:*' OR ${processProtocolFamilySql} = 'anthropic_messages'
            OR CASE WHEN json_valid(conversation_process_items.detail_json) THEN json_extract(conversation_process_items.detail_json, '$.reasoningPresentation') END IN ('process_text', 'details_collapsed')
          )))
        GROUP BY json_extract(boundary.value, '$.id')`,
      [JSON.stringify(ranges), conversationId],
    );
    /** 空白区间不产生虚假的操作入口。 */
    const countById = new Map(counts.map((row) => [row.id, row]));
    const activeRanges = ranges.filter((range) => countById.has(range.id));
    /** 闭合阶段按同轮相邻时间窗归集逐请求账本，并扣除等待用户审批/提问的区间。 */
    const seenUsageTurns = new Set<string>();
    const usageWindows = activeRanges.flatMap((range) => {
      if (!range.sameTurnBeforeAt) return [];
      const inclusiveStart = !seenUsageTurns.has(range.turnId);
      seenUsageTurns.add(range.turnId);
      return [{ id: range.id, turnId: range.turnId, afterAt: range.afterAt ?? countById.get(range.id)?.first_started_at ?? null, beforeAt: range.sameTurnBeforeAt, inclusiveStart }];
    });
    const usageById = readConversationProcessGroupUsage(this.db, conversationId, usageWindows);
    const waitRequestsByTurn = new Map<string, Array<{ createdAt: string; resolvedAt: string | null }>>();
    if (usageWindows.length > 0) {
      const waitRows = this.db.select<{ turn_id: string; created_at: string; resolved_at: string | null }>(`SELECT turn_id, created_at, resolved_at FROM conversation_server_requests WHERE conversation_id = ?`, [conversationId]);
      for (const waitRow of waitRows) {
        const list = waitRequestsByTurn.get(waitRow.turn_id);
        const item = { createdAt: waitRow.created_at, resolvedAt: waitRow.resolved_at };
        if (list) list.push(item);
        else waitRequestsByTurn.set(waitRow.turn_id, [item]);
      }
    }
    const processGroups: ConversationProcessGroup[] = activeRanges.map((range) => {
      const stat = countById.get(range.id)!;
      const durationMs = range.sameTurnBeforeAt ? stageDurationMs(range.afterAt ?? stat.first_started_at, range.sameTurnBeforeAt, waitRequestsByTurn.get(range.turnId) ?? []) : null;
      const usage = usageById.get(range.id) ?? null;
      return {
        id: range.id,
        turnId: range.turnId,
        providerTurnId: range.providerTurnId,
        afterEntryId: range.afterEntryId,
        beforeEntryId: range.beforeEntryId,
        afterOrder: range.afterOrder,
        beforeOrder: range.beforeOrder,
        itemCount: stat.item_count,
        ...(durationMs !== null ? { durationMs } : {}),
        ...(usage ? { usage } : {}),
      };
    });
    return { conversationId, throughEventSeq, orderEpoch, entries: directory, processGroups };
  }

  /** 独立文本生成只读取最近三轮已关闭对话，不扩大首屏快照的两轮载入上限。 */
  readRecentClosedTurns(conversationIdValue: string): ConversationSnapshotV2TurnSummary[] {
    /** 所有正文及内容句柄仍绑定调用方指定的同一会话。 */
    const conversationId = requiredIdentity(conversationIdValue, 'conversationId');
    return this.latestTurnsByStatus(conversationId, ['completed', 'interrupted', 'failed'], 3).map((turn) => this.toTurnSummary(conversationId, turn));
  }

  /** 实时读取指定的成功回合；恢复时读取最近一次保存了用户消息和完整回复的成功回合。 */
  readCompletedReply(conversationId: string, turnIdentity?: string): { turnId: string; question: string; answer: string } | null {
    /** 既接收本地轮次身份，也接收 Provider 事件携带的轮次身份。 */
    const turnId = turnIdentity ? this.resolveTurnId(conversationId, turnIdentity) : null;
    if (turnIdentity && !turnId) return null;
    /** 仅在恢复时从多轮历史中选择最近一次可用答复。 */
    const turn = this.db.get<{ id: string }>(
      `SELECT turn.id FROM conversation_turns AS turn
       WHERE turn.conversation_id = ? AND turn.status = 'completed'
         ${turnId ? 'AND turn.id = ?' : ''}
         AND EXISTS (
           SELECT 1 FROM conversation_model_history
           WHERE conversation_id = turn.conversation_id AND turn_id = turn.id AND role = 'user'
         )
         AND EXISTS (
           SELECT 1 FROM conversation_model_history
           WHERE conversation_id = turn.conversation_id AND turn_id = turn.id AND ${modelHistoryCompletedReplySql}
         )
       ORDER BY turn.created_at DESC, turn.id DESC LIMIT 1`,
      turnId ? [conversationId, turnId] : [conversationId],
    );
    if (!turn) return null;
    /** 复用界面采用的正文投影，保留同一回合中的用户问题与最终回复。 */
    const answer = this.completionOutput(conversationId, turn.id, true)?.content.preview;
    return answer?.trim() ? { turnId: turn.id, question: this.openingUserMessage(conversationId, turn.id)?.content.preview ?? '', answer } : null;
  }

  /** 自动预测只把真实用户轮次视为新回复，内部压缩不替换完成锚点。 */
  readInputSuggestionSnapshot(conversationIdValue: string): ConversationSnapshotV2 {
    const snapshot = this.readSnapshot(conversationIdValue, { closedTurnLimit: 1, includeSessionMetrics: false });
    const turn = this.db.get<TurnRow>(
      `${turnSummarySelectSql()} FROM conversation_turns
      WHERE conversation_id=? AND status IN ('completed','interrupted','failed') AND ${inputSuggestionUserTurnSql}
      ORDER BY created_at DESC,id DESC LIMIT 1`,
      [snapshot.conversation.id],
    );
    const activeTurn = snapshot.activeTurn;
    return { ...snapshot, activeTurn: activeTurn && (activeTurn.submissionId || activeTurn.openingUserMessage) ? activeTurn : null, recentClosedTurns: turn ? [this.toTurnSummary(snapshot.conversation.id, turn)] : [] };
  }

  readSnapshot(conversationIdValue: string, options: { closedTurnLimit?: number; byteLimit?: number; includeSessionMetrics?: boolean; executionContext?: ConversationSnapshotV2ExecutionContext } = {}): ConversationSnapshotV2 {
    const conversationId = requiredIdentity(conversationIdValue, 'conversationId');
    const closedTurnLimit = boundedInteger(options.closedTurnLimit ?? conversationSnapshotV2Limits.snapshot.defaultClosedTurnLimit, 'closedTurnLimit', 1, conversationSnapshotV2Limits.snapshot.maximumClosedTurnLimit);
    const byteLimit = boundedInteger(options.byteLimit ?? conversationSnapshotV2Limits.snapshot.defaultByteLimit, 'byteLimit', conversationSnapshotV2Limits.snapshot.minimumByteLimit, conversationSnapshotV2Limits.snapshot.maximumByteLimit);
    const conversation = this.db.get<ConversationRow>(
      `SELECT id, project_id, task_id, substr(title, 1, 512) AS title,
              status, stage, stage_updated_at, archived, transport_kind, provider_state,
              CASE WHEN provider_model IS NULL THEN NULL ELSE substr(provider_model, 1, 256) END AS provider_model,
              substr(provider_settings_json, 1, 4096)  AS provider_settings_json,
              substr(next_turn_settings_json, 1, 4096) AS next_turn_settings_json,
              permission_mode,
              collaboration_mode,
              agent_kind, context_capacity_tokens, created_at, updated_at
         FROM conversations
        WHERE id = ?`,
      [conversationId],
    );
    if (!conversation) throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_NOT_FOUND', '会话不存在。', 404);

    // 每个状态只从既有 (conversation_id, status, created_at, id) 索引取少量候选，
    // 避免离线热索引尚未切换时为 IN + 跨状态排序扫描全部历史 turn。
    // 历史异常退出可能留下 running turn，但 provider_state 已由恢复流程收口为 paused。
    // 专家父会话没有单一 Provider 状态，须以专家执行事实补充判断。
    const activeTurnCandidate = this.latestTurnsByStatus(conversationId, ['running', 'dispatching', 'waiting'], 1)[0];
    const activeTurn = conversation.provider_state === 'active' || conversation.provider_state === 'waiting' || this.hasActiveExpertExecution(conversationId) ? activeTurnCandidate : undefined;
    const recentClosedTurns = this.latestTurnsByStatus(conversationId, ['completed', 'interrupted', 'failed'], closedTurnLimit);
    const stream = this.db.get<{ generation_id: string; latest_sequence: number }>(
      `SELECT generation_id, latest_sequence
         FROM conversation_sync_event_streams
        WHERE conversation_id = ? AND is_current = 1`,
      [conversationId],
    );
    const currentSegment = this.db.get<{
      id: string;
      runtime_kind: string;
      state: string;
      native_session_id: string | null;
      provider_model: string | null;
      opened_at: string;
      accepted_at: string | null;
      updated_at: string;
    }>(
      `SELECT id, runtime_kind, state, native_session_id,
              CASE WHEN provider_model IS NULL THEN NULL ELSE substr(provider_model, 1, 256) END AS provider_model,
              opened_at, accepted_at, updated_at
         FROM conversation_runtime_segments
        WHERE conversation_id = ? AND state = 'current'`,
      [conversationId],
    );
    const turnRows = [...(activeTurn ? [activeTurn] : []), ...recentClosedTurns];
    const title = redactSensitivePreview(conversation.title);
    const providerSettings = parseProviderSettings(conversation.provider_settings_json);
    const nextTurnSettings = parseNextTurnSettings(conversation.next_turn_settings_json, conversation.permission_mode, conversation.collaboration_mode);
    const activeTurnProjection = activeTurn ? this.activeTurnItems(conversationId, activeTurn.id) : { items: [], truncated: false };
    const activeItems = [...activeTurnProjection.items];
    /** ACP 思考块写入过程表。重连时与实时推送共用同一条记录和续读位置。 */
    const activeRuntime = activeTurn?.agent_kind ?? currentSegment?.runtime_kind;
    if (activeTurn && isAcpAgentKind(activeRuntime)) {
      const latest = this.listProcessPage({ conversationId, turnId: activeTurn.id, kind: 'reasoning', direction: 'tail', entryLimit: 1 }).items[0];
      if (latest?.reasoningText) {
        const { text, source } = latest.reasoningText;
        const payload = JSON.stringify({ provider: activeRuntime, processKind: 'reasoning', reasoningPresentation: 'process_text', reasoningTextSource: source });
        activeItems.push({
          id: latest.transcript.placement.entryId,
          order: activeItems.length,
          turnId: activeTurn.id,
          providerItemId: latest.id,
          itemType: 'reasoning',
          status: latest.status === 'in_progress' ? 'in_progress' : latest.status === 'failed' ? 'failed' : 'completed',
          phase: 'prework',
          protocolFamily: latest.protocolFamily,
          stageId: latest.stageId,
          text: activeItemProjection(text, Buffer.byteLength(text), source.readCharacters < source.totalCharacters),
          payload: activeItemProjection(payload, Buffer.byteLength(payload), false),
          startedAt: latest.startedAt,
          completedAt: latest.completedAt,
          updatedAt: latest.completedAt ?? latest.startedAt,
          transcript: latest.transcript,
        });
      }
    }
    let activeItemsTruncated = activeTurnProjection.truncated;
    const activeTurnSummary = activeTurn ? this.toTurnSummary(conversationId, activeTurn) : null;
    /** 复用统一上下文容量证据查询，避免快照与实时用量口径分叉。 */
    const contextCapacityEvidence = readLatestContextCapacityEvidence(this.db, conversationId);
    const snapshotBase: ConversationSnapshotV2 = {
      schemaVersion: 2,
      structureGeneration: conversationSnapshotV2StructureGeneration,
      conversationSchemaGeneration,
      throughEventSeq: stream?.latest_sequence ?? 0,
      eventStreamGeneration: stream?.generation_id ?? null,
      orderEpoch: this.transcript.orderEpoch(conversationId),
      conversation: {
        id: conversation.id,
        projectId: conversation.project_id,
        taskId: conversation.task_id,
        title: title.text,
        titleRedacted: title.redacted,
        status: conversation.status,
        stage: conversation.stage,
        stageUpdatedAt: conversation.stage_updated_at,
        archived: conversation.archived === 1,
        transportKind: conversation.transport_kind,
        providerState: conversation.provider_state,
        contextCapacityTokens: conversation.context_capacity_tokens,
        contextCapacityEvidence,
        providerModel: conversation.provider_model,
        providerSettings,
        nextTurnSettings: nextTurnSettings ? { ...nextTurnSettings, contextCapacityTokens: conversation.context_capacity_tokens } : null,
        agentKind: conversation.agent_kind,
        createdAt: conversation.created_at,
        updatedAt: conversation.updated_at,
      },
      openSegment: currentSegment
        ? {
            id: currentSegment.id,
            runtimeKind: currentSegment.runtime_kind,
            state: currentSegment.state,
            nativeSessionId: currentSegment.native_session_id,
            providerModel: currentSegment.provider_model,
            openedAt: currentSegment.opened_at,
            acceptedAt: currentSegment.accepted_at,
            updatedAt: currentSegment.updated_at,
          }
        : null,
      activeTurn: activeTurnSummary,
      recentClosedTurns: recentClosedTurns.map((turn) => this.toTurnSummary(conversationId, turn)),
      // 会话正文首屏允许延后读取聚合指标；旧客户端未传该选项时仍保持原响应契约。
      sessionMetrics: options.includeSessionMetrics === false ? null : readConversationSessionMetrics(this.db, conversationId, activeTurn?.id ?? null),
      ...(options.executionContext ? { executionContext: options.executionContext } : {}),
      collections: {
        timeline: { throughSequence: this.maximumSequence('conversation_timeline_events', 'sequence', conversationId) },
        modelHistory: { throughSequence: this.maximumSequence('conversation_model_history', 'sequence', conversationId) },
        process: { throughSequence: this.maximumSequence('conversation_process_items', 'process_sequence', conversationId) },
        resources: {
          available: Boolean(this.db.get<{ present: number }>(`SELECT 1 AS present FROM conversation_resources WHERE conversation_id = ? LIMIT 1`, [conversationId])),
          assistantDeliverablesAvailable: Boolean(
            this.db.get<{ present: number }>(
              `SELECT 1 AS present
                 FROM conversation_resources
                WHERE conversation_id = ?
                  AND json_valid(display_json)
                  AND json_extract(display_json, '$.delivery') = 'assistant'
                LIMIT 1`,
              [conversationId],
            ),
          ),
        },
      },
      limits: {
        closedTurnLimit,
        byteLimit,
        returnedTurnCount: turnRows.length,
        responseBytes: 0,
      },
    };
    const buildSnapshot = (): ConversationSnapshotV2 =>
      stableResponseBytes({
        ...snapshotBase,
        activeTurn: activeTurnSummary
          ? {
              ...activeTurnSummary,
              activeItems: [...activeItems],
              activeItemsTruncated,
            }
          : null,
        limits: { ...snapshotBase.limits, responseBytes: 0 },
      });
    let snapshotWithoutMetrics = buildSnapshot();
    while (activeItems.length > activeTurnItemLimit || (snapshotWithoutMetrics.limits.responseBytes > byteLimit && activeItems.length > 0)) {
      /** 响应超预算时先裁普通过程项，不能再次把阶段进展或当前动作挤出首屏。 */
      const removableIndex = activeItems.findIndex((item) => !['agentMessage', 'assistantMessage', 'assistant', 'message', 'commentary', 'analysis'].includes(item.itemType) && item.status !== 'in_progress');
      activeItems.splice(removableIndex < 0 ? 0 : removableIndex, 1);
      activeItemsTruncated = true;
      snapshotWithoutMetrics = buildSnapshot();
    }
    return finalizeBoundedResponse(snapshotWithoutMetrics, byteLimit, 'Snapshot V2 固定字段超过响应字节预算。');
  }

  readSessionMetrics(conversationIdValue: string): ConversationSessionMetricsSnapshot {
    const conversationId = requiredIdentity(conversationIdValue, 'conversationId');
    const conversation = this.db.get<{ provider_state: string }>(
      `SELECT provider_state
                                                                    FROM conversations
                                                                    WHERE id = ?`,
      [conversationId],
    );
    if (!conversation) throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_NOT_FOUND', '会话不存在。', 404);
    const activeTurnCandidate = this.latestTurnsByStatus(conversationId, ['running', 'dispatching', 'waiting'], 1)[0];
    const activeTurn = conversation.provider_state === 'active' || conversation.provider_state === 'waiting' || this.hasActiveExpertExecution(conversationId) ? activeTurnCandidate : undefined;
    return readConversationSessionMetrics(this.db, conversationId, activeTurn?.id ?? null);
  }

  /** 浮层打开后才扫描完整会话记录，首屏与实时指标不承担这些读取。 */
  readSessionInformation(conversationIdValue: string): ConversationInformation {
    /** 所有查询严格限制在同一个已授权会话内。 */
    const conversationId = requiredIdentity(conversationIdValue, 'conversationId');
    /** 队列中尚未被接受的技能不计入使用清单。 */
    const selectedSkills = this.db.select<{ input_json: string }>(`SELECT input_json FROM conversation_submissions WHERE conversation_id = ? AND accepted_at IS NOT NULL ORDER BY created_at, id`, [conversationId]).flatMap((row) => {
      /** 持久化输入只用于提取技能，不访问当前磁盘目录。 */
      const input = parseJsonRecordOrNull(row.input_json);
      /** 已有单选和多选提交使用相同的名称规则。 */
      const skills = input?.skills ?? (input?.skill ? [input.skill] : []);
      return Array.isArray(skills) ? skills.flatMap((skill) => (typeof skill?.name === 'string' && skill.name.trim() ? [skill.name.trim()] : [])) : [];
    });
    /** 复用实时和历史消息的工具归一化，清单不受前端消息分页影响。 */
    const items = this.db
      .select<{ kind: string; detail_json: string }>(`SELECT kind, detail_json FROM conversation_process_items WHERE conversation_id = ? AND kind IN ('tool', 'command') ORDER BY process_sequence`, [conversationId])
      .map((row) => conversationProcessPresentation(row.kind, parseJsonRecordOrNull(row.detail_json)));
    /** 活动轮次和未保留采集证据的历史都不能确认空清单。 */
    const capture = this.db.get<{ complete: number }>(
      `WITH observed_turns AS (
         SELECT id AS turn_id FROM conversation_turns WHERE conversation_id = ? AND provider_turn_id IS NOT NULL
         UNION
         SELECT turn_id FROM conversation_model_history WHERE conversation_id = ? AND role = 'assistant'
       )
       SELECT COUNT(*) > 0 AND COUNT(*) = COUNT(capture.id) AS complete
       FROM observed_turns
       LEFT JOIN conversation_timeline_events AS capture
         ON capture.id = ? || observed_turns.turn_id AND capture.conversation_id = ? AND capture.event_kind = 'resource_usage_captured'`,
      [conversationId, conversationId, conversationResourceCapturePrefix, conversationId],
    );
    return { ...readConversationUsageInformation(this.db, conversationId), resources: conversationUsedResources(items, selectedSkills, capture?.complete === 1) };
  }

  /** 有界核对当前已加载显示身份的位置和显式删除状态。 */
  readTranscriptPlacements(conversationIdValue: string, entryIds: readonly string[]): ConversationTranscriptPlacementBatch {
    return this.transcript.readPlacementBatch(requiredIdentity(conversationIdValue, 'conversationId'), entryIds);
  }

  listTimelinePage(input: { conversationId: string; cursor?: string; entryLimit?: number; byteLimit?: number }): ConversationSnapshotV2Page<ConversationTimelinePageItem> {
    const context = this.sequencePageContext(input, 'timeline', '');
    const rows = this.db.select<{
      id: string;
      sequence: number;
      event_kind: string;
      turn_id: string | null;
      submission_id: string | null;
      segment_id: string | null;
      occurred_at: string;
      payload_preview: string;
      payload_bytes: number;
      payload_characters: number;
    }>(
      `SELECT id, sequence, event_kind, turn_id, submission_id, segment_id, occurred_at,
              substr(payload_json, 1, ?) AS payload_preview,
              length(CAST(payload_json AS BLOB)) AS payload_bytes,
              length(payload_json) AS payload_characters
         FROM conversation_timeline_events
        WHERE conversation_id = ? AND sequence > ? AND sequence <= ?
        ORDER BY sequence
        LIMIT ?`,
      [previewCharacterLimit, context.conversationId, context.afterSequence, context.throughSequence, context.entryLimit + 1],
    );
    const items = rows.map((row) => ({
      id: row.id,
      sequence: row.sequence,
      eventKind: row.event_kind,
      turnId: row.turn_id,
      submissionId: row.submission_id,
      segmentId: row.segment_id,
      occurredAt: row.occurred_at,
      payload: boundedProjection(
        row.payload_preview,
        row.payload_bytes,
        this.contentHandle({
          kind: 'timeline_payload',
          conversationId: context.conversationId,
          identity: String(row.sequence),
          turnId: row.turn_id,
          revision: row.occurred_at,
          totalCharacters: row.payload_characters,
          totalBytes: row.payload_bytes,
        }),
        false,
      ),
    }));
    return buildSequencePage(context, items);
  }

  /** 切换绑定只记录当前输出边界，不读取或发送旧正文及附件。 */
  latestAssistantOutputSequence(conversationId: string): number {
    return (
      this.db.get<{ sequence: number | null }>(
        `SELECT MAX(sequence) AS sequence FROM conversation_model_history
      WHERE conversation_id = ? AND role = 'assistant' AND tool_pair_id IS NULL AND COALESCE(${modelHistoryReasoningSummarySql}, 0) = 0`,
        [requiredIdentity(conversationId, 'conversationId')],
      )?.sequence ?? 0
    );
  }

  /** 送达和建议复用冻结分页；建议在数据库层筛掉工具与思考，不能扩大到其他会话。 */
  listModelHistoryPage(input: {
    conversationId: string;
    cursor?: string;
    entryLimit?: number;
    byteLimit?: number;
    afterSequence?: number;
    assistantOutputOnly?: boolean;
    /** 建议可分别读取用户原话与助手正文，给用户要求保留独立预算。 */
    dialogueRole?: 'user' | 'assistant';
    /** 来源上下文只读取用户与助手可见对话，不包含工具记录和思考摘要。 */
    dialogueOnly?: boolean;
    /** 从尾部读取时仍返回正序结果，后续页保持相同过滤和高水位。 */
    direction?: 'forward' | 'tail';
  }): ConversationSnapshotV2Page<ConversationModelHistoryPageItem> {
    /** 角色是内部枚举，SQL 仍使用参数绑定，不拼接外部文本。 */
    const dialogueWhere = input.dialogueRole ? ` AND ${modelHistoryDialogueSql} AND role = ?` : input.dialogueOnly ? ` AND ${modelHistoryDialogueSql}` : '';
    /** 游标绑定过滤条件，不能把用户页游标用于助手正文。 */
    const context = this.sequencePageContext(
      input,
      'model_history',
      input.dialogueRole ? `dialogue:${input.dialogueRole}` : input.dialogueOnly ? 'dialogue' : input.assistantOutputOnly ? 'assistant-output' : '',
      dialogueWhere ? { table: 'conversation_model_history', column: 'sequence', extraWhere: dialogueWhere, extraParams: input.dialogueRole ? [input.dialogueRole] : [] } : null,
    );
    if (!input.cursor && input.afterSequence !== undefined) {
      if (!Number.isSafeInteger(input.afterSequence) || input.afterSequence < 0 || context.direction !== 'forward') throw new Error('消息送达位置必须是正向分页的非负安全整数。');
      context.afterSequence = input.afterSequence;
    }
    const rows = this.db.select<ModelHistoryProjectionRow>(
      `SELECT id,
                sequence,
                turn_id,
                submission_id,
                (SELECT client_message_id
                 FROM conversation_submissions
                 WHERE id = conversation_model_history.submission_id) AS client_user_message_id,
                ${modelHistoryProviderItemSql}                        AS provider_item_id,
              ${modelHistoryMessageCreatedAtSql} AS message_created_at,
                ${modelHistoryReasoningSummarySql}                    AS reasoning_summary,
                ${modelHistoryAssistantPhaseSql}                      AS assistant_phase,
              ${modelHistoryAssistantMetadataSql} AS assistant_metadata_json,
              ${modelHistoryQuestionAnswerSql} AS question_answer_json,
                ${modelHistoryProtocolFamilySql}                      AS protocol_family,
                ${modelHistoryStageIdSql}                             AS stage_id,
                ${modelHistoryFormalPlanSql}                           AS formal_plan,
                segment_id,
                role,
                tool_pair_id,
                confirmed_at,
                actor_kind, actor_id, actor_snapshot_json, expert_execution_id,
              substr(${modelHistoryVisibleContentSql}, 1, ?)         AS content_preview,
              length(CAST(${modelHistoryVisibleContentSql} AS BLOB)) AS content_bytes,
              length(${modelHistoryVisibleContentSql})               AS content_characters
         FROM conversation_model_history
        WHERE conversation_id = ? AND sequence ${context.direction === 'tail' ? '<' : '>'} ? AND sequence <= ?${dialogueWhere}
          AND ${modelHistoryVisibleInTranscriptSql}
          ${input.assistantOutputOnly ? `AND ${modelHistoryDialogueSql} AND role = 'assistant'` : ''}
        ORDER BY sequence ${context.direction === 'tail' ? 'DESC' : 'ASC'}
        LIMIT ?`,
      [previewCharacterLimit, context.conversationId, context.afterSequence, context.throughSequence, ...(input.dialogueRole ? [input.dialogueRole] : []), context.entryLimit + 1],
    );
    return buildSequencePage(context, this.mapModelHistoryRows(context.conversationId, rows));
  }

  /**
   * 按权威 turn 身份补齐完成轮次的模型正文。过程表只保存命令、工具和摘要，
   * 不能替代运行期间已经展示过的阶段性 commentary；展开历史轮次时必须同时读取二者。
   */
  listTurnModelHistoryPage(input: {
    conversationId: string;
    turnId: string;
    cursor?: string;
    direction?: 'forward' | 'tail';
    entryLimit?: number;
    byteLimit?: number;
    /** 仅取已保存的用户与助手对话，避免工具结果或思考摘要占满建议材料。 */
    dialogueOnly?: boolean;
    /** 标题可复用已输出的思考摘要，仍排除工具记录。 */
    includeReasoningSummaries?: boolean;
  }): ConversationSnapshotV2Page<ConversationModelHistoryPageItem> {
    const conversationId = requiredIdentity(input.conversationId, 'conversationId');
    const turnId = this.requireTurn(conversationId, input.turnId);
    /** 查询和游标高水位使用相同过滤条件，不扫描工具正文后再丢弃。 */
    const dialogueWhere = input.dialogueOnly ? ` AND ${input.includeReasoningSummaries ? "role IN ('user', 'assistant') AND tool_pair_id IS NULL" : modelHistoryDialogueSql}` : '';
    const context = this.sequencePageContext({ ...input, conversationId }, 'model_history', `turn:${turnId}${input.dialogueOnly ? (input.includeReasoningSummaries ? ':dialogue-with-summary' : ':dialogue') : ''}`, {
      table: 'conversation_model_history',
      column: 'sequence',
      extraWhere: ` AND turn_id = ? AND ${modelHistoryVisibleInTranscriptSql}${dialogueWhere}`,
      extraParams: [turnId],
    });
    const rows = this.db.select<ModelHistoryProjectionRow>(
      `SELECT id,
              sequence,
              turn_id,
              submission_id,
              (SELECT client_message_id
               FROM conversation_submissions
               WHERE id = conversation_model_history.submission_id) AS client_user_message_id,
              ${modelHistoryProviderItemSql}                        AS provider_item_id,
              ${modelHistoryMessageCreatedAtSql} AS message_created_at,
              ${modelHistoryReasoningSummarySql}                    AS reasoning_summary,
              ${modelHistoryAssistantPhaseSql}                      AS assistant_phase,
              ${modelHistoryAssistantMetadataSql} AS assistant_metadata_json,
              ${modelHistoryQuestionAnswerSql} AS question_answer_json,
              ${modelHistoryProtocolFamilySql}                      AS protocol_family,
              ${modelHistoryStageIdSql}                             AS stage_id,
              ${modelHistoryFormalPlanSql}                          AS formal_plan,
              segment_id,
              role,
              tool_pair_id,
              confirmed_at,
              actor_kind, actor_id, actor_snapshot_json, expert_execution_id,
              substr(${modelHistoryVisibleContentSql}, 1, ?)         AS content_preview,
              length(CAST(${modelHistoryVisibleContentSql} AS BLOB)) AS content_bytes,
              length(${modelHistoryVisibleContentSql})               AS content_characters
         FROM conversation_model_history
        WHERE conversation_id = ? AND turn_id = ? AND ${modelHistoryVisibleInTranscriptSql}${dialogueWhere}
          AND sequence ${context.direction === 'tail' ? '<' : '>'} ? AND sequence <= ?
        ORDER BY sequence ${context.direction === 'tail' ? 'DESC' : 'ASC'}
        LIMIT ?`,
      [previewCharacterLimit, context.conversationId, turnId, context.afterSequence, context.throughSequence, context.entryLimit + 1],
    );
    return buildSequencePage(context, this.mapModelHistoryRows(context.conversationId, rows));
  }

  /**
   * 首屏从冻结高水位向前读取最近历史；nextCursor 继续向更早序号推进。
   * 返回项始终按 sequence 正序，避免 Renderer 因加载方向改变稳定身份或时间线顺序。
   */
  listModelHistoryTailPage(input: { conversationId: string; cursor?: string; entryLimit?: number; byteLimit?: number }): ConversationSnapshotV2Page<ConversationModelHistoryPageItem> {
    const conversationId = requiredIdentity(input.conversationId, 'conversationId');
    const limits = normalizePageLimits(input.entryLimit, input.byteLimit);
    const decoded = input.cursor ? decodeCursor(input.cursor) : null;
    const cursor = decoded ? requireReverseSequenceCursor(decoded, conversationId) : null;
    const throughSequence = cursor?.throughSequence ?? this.maximumSequence('conversation_model_history', 'sequence', conversationId);
    const beforeSequence = cursor?.beforeSequence ?? throughSequence + 1;
    const throughEventSeq = cursor?.throughEventSeq ?? this.throughEventSeq(conversationId);
    if (throughSequence === 0) return emptyPage(conversationId, 'model_history', throughEventSeq, this.transcript.orderEpoch(conversationId), limits);
    const rows = this.db.select<ModelHistoryProjectionRow>(
      `SELECT id, sequence, turn_id, submission_id,
              (SELECT client_message_id FROM conversation_submissions WHERE id = conversation_model_history.submission_id) AS client_user_message_id,
              ${modelHistoryProviderItemSql} AS provider_item_id,
              ${modelHistoryMessageCreatedAtSql} AS message_created_at,
              ${modelHistoryReasoningSummarySql} AS reasoning_summary,
              ${modelHistoryAssistantPhaseSql} AS assistant_phase,
              ${modelHistoryAssistantMetadataSql} AS assistant_metadata_json,
              ${modelHistoryQuestionAnswerSql} AS question_answer_json,
              ${modelHistoryProtocolFamilySql} AS protocol_family,
              ${modelHistoryStageIdSql} AS stage_id,
              ${modelHistoryFormalPlanSql} AS formal_plan,
              segment_id, role, tool_pair_id, confirmed_at,
              actor_kind, actor_id, actor_snapshot_json, expert_execution_id,
              substr(${modelHistoryVisibleContentSql}, 1, ?)         AS content_preview,
              length(CAST(${modelHistoryVisibleContentSql} AS BLOB)) AS content_bytes,
              length(${modelHistoryVisibleContentSql})               AS content_characters
         FROM conversation_model_history
        WHERE conversation_id = ? AND sequence < ? AND sequence <= ? AND ${modelHistoryVisibleInTranscriptSql}
        ORDER BY sequence DESC
        LIMIT ?`,
      [previewCharacterLimit, conversationId, beforeSequence, throughSequence, limits.entryLimit + 1],
    );
    return buildReverseSequencePage({
      conversationId,
      throughSequence,
      throughEventSeq,
      orderEpoch: this.transcript.orderEpoch(conversationId),
      limits,
      candidates: this.mapModelHistoryRows(conversationId, rows),
    });
  }

  /** 按冻结游标读取一页过程，末页优先时仍向界面交付正序内容。 */
  listProcessPage(input: {
    conversationId: string;
    turnId: string;
    /** 只读取指定沟通边界之间的过程；省略时读取整轮回看。 */
    afterEntryId?: string;
    /** 开放中的最后一组没有结束消息。 */
    beforeEntryId?: string;
    kind?: ConversationProcessKind;
    cursor?: string;
    direction?: 'forward' | 'tail';
    entryLimit?: number;
    byteLimit?: number;
  }): ConversationSnapshotV2Page<ConversationProcessPageItem> {
    const conversationId = requiredIdentity(input.conversationId, 'conversationId');
    const turnId = this.requireTurn(conversationId, input.turnId);
    const kind = input.kind === undefined ? null : processKind(input.kind);
    const pageKind = kind === 'command' ? 'commands' : 'process';
    /** 分组边界只接受同会话的持久消息，禁止使用客户端提供的位置值。 */
    const after = input.afterEntryId === undefined ? null : this.transcript.envelopeForEntry(conversationId, requiredIdentity(input.afterEntryId, 'afterEntryId'))?.placement;
    /** 结束边界可以来自同会话的下一轮，但必须严格晚于当前起点。 */
    const before = input.beforeEntryId === undefined ? null : this.transcript.envelopeForEntry(conversationId, requiredIdentity(input.beforeEntryId, 'beforeEntryId'))?.placement;
    if ((input.afterEntryId !== undefined && (!after || after.turnId !== turnId || after.order === null)) || (input.beforeEntryId !== undefined && (!after || !before || before.order === null || before.order <= after.order!)))
      throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_ARGUMENT', '操作组边界无效，请重新读取会话目录。', 400);
    /** 游标绑定起点，后续沟通可以收紧结束边界，但不能换到其他组。 */
    const scope = `${turnId}\0${kind ?? '*'}${after ? `\0${after.entryId}` : ''}`;
    /** 源别名连接到持久顺序，读取范围不依赖已挂载的界面元素。 */
    const groupWhere = after
      ? ` AND EXISTS (SELECT 1 FROM conversation_transcript_aliases AS alias JOIN conversation_transcript_entries AS entry
      ON entry.conversation_id = alias.conversation_id AND entry.id = alias.entry_id
      WHERE alias.conversation_id = conversation_process_items.conversation_id AND alias.source_domain = 'process'
        AND alias.source_scope = conversation_process_items.segment_id AND alias.source_id = conversation_process_items.id
        AND entry.removed_revision IS NULL AND entry.display_order > ?${before ? ' AND entry.display_order < ?' : ''})`
      : '';
    /** SQL 参数保持与授权后的边界一一对应。 */
    const groupParams = after ? [after.order!, ...(before ? [before.order!] : [])] : [];
    const context = this.sequencePageContext({ ...input, conversationId }, pageKind, scope, {
      table: 'conversation_process_items',
      column: 'process_sequence',
      extraWhere: ` AND turn_id = ?${kind ? ' AND kind = ?' : ''}${groupWhere}`,
      extraParams: [turnId, ...(kind ? [kind] : []), ...groupParams],
    });
    const rows = this.db.select<{
      id: string;
      process_sequence: number;
      turn_id: string;
      segment_id: string;
      kind: ConversationProcessKind;
      status: string;
      title: string;
      source_event_id: string | null;
      started_at: string;
      completed_at: string | null;
      detail_preview: string;
      detail_bytes: number;
      detail_characters: number;
      reasoning_preview: string | null;
      reasoning_characters: number | null;
      presentation_json: string | null;
      protocol_family: string | null;
      stage_id: string | null;
    }>(
      `SELECT id, process_sequence, turn_id, segment_id, kind, CASE WHEN json_extract(detail_json, '$.payload.isError') = 1 THEN 'failed' ELSE status END AS status, substr(title, 1, 512) AS title,
              source_event_id, started_at, completed_at,
              ${processProtocolFamilySql} AS protocol_family,
              ${processStageIdSql} AS stage_id,
              substr(${acpReasoningTextSql}, 1, ${previewCharacterLimit}) AS reasoning_preview,
              length(${acpReasoningTextSql}) AS reasoning_characters,
              substr(detail_json, 1, ?) AS detail_preview,
              length(CAST(detail_json AS BLOB)) AS detail_bytes,
              length(detail_json) AS detail_characters,
              CASE WHEN kind IN ('waiting', 'warning') THEN detail_json
                   /* 原生工具和 Pi 共用有界身份字段，长结果截断也不能丢失操作来源与终态。 */
                   WHEN kind IN ('tool', 'command') THEN
                     json_object('provider', json_extract(detail_json, '$.provider'), 'itemType', json_extract(detail_json, '$.itemType'), 'payload', json_object(
                       /* 命令身份独立于长输出预览，全文沿用详情句柄。 */
                       ${commandIdentityPresentationSql},
                       'toolName', substr(COALESCE(json_extract(detail_json, '$.payload.toolName'), json_extract(detail_json, '$.block.name')), 1, 256),
                       'tool', substr(json_extract(detail_json, '$.payload.tool'), 1, 256),
                       'name', substr(json_extract(detail_json, '$.payload.name'), 1, 256),
                       'namespace', substr(json_extract(detail_json, '$.payload.namespace'), 1, 256),
                       'status', substr(json_extract(detail_json, '$.payload.status'), 1, 64),
                       'success', json(CASE json_extract(detail_json, '$.payload.success') WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'null' END),
                       'args', json_object(
                         'app', substr(COALESCE(json_extract(detail_json, '$.payload.arguments.app'), json_extract(detail_json, '$.payload.args.app'), json_extract(detail_json, '$.block.arguments.app')), 1, 1000),
                         'url', substr(COALESCE(json_extract(detail_json, '$.payload.arguments.url'), json_extract(detail_json, '$.payload.args.url'), json_extract(detail_json, '$.block.arguments.url')), 1, 2000),
                         'surface', substr(COALESCE(json_extract(detail_json, '$.payload.arguments.surface'), json_extract(detail_json, '$.payload.args.surface'), json_extract(detail_json, '$.block.arguments.surface')), 1, 64),
                         'command', substr(COALESCE(json_extract(detail_json, '$.payload.args.command'), json_extract(detail_json, '$.block.arguments.command'), json_extract(detail_json, '$.block.input.command')), 1, 4000),
                         'path', substr(COALESCE(json_extract(detail_json, '$.payload.args.path'), json_extract(detail_json, '$.block.arguments.path'), json_extract(detail_json, '$.block.input.path')), 1, 2000),
                         'pattern', substr(COALESCE(json_extract(detail_json, '$.payload.args.pattern'), json_extract(detail_json, '$.block.arguments.pattern'), json_extract(detail_json, '$.block.input.pattern')), 1, 1000)
                       )))
                   ELSE NULL END AS presentation_json
         FROM conversation_process_items
        WHERE conversation_id = ? AND turn_id = ?${kind ? ' AND kind = ?' : ''}${groupWhere}
          AND process_sequence ${context.direction === 'tail' ? '<' : '>'} ? AND process_sequence <= ?
        ORDER BY process_sequence ${context.direction === 'tail' ? 'DESC' : 'ASC'}
        LIMIT ?`,
      [previewCharacterLimit, context.conversationId, turnId, ...(kind ? [kind] : []), ...groupParams, context.afterSequence, context.throughSequence, context.entryLimit + 1],
    );
    const pairIds = rows.map((row) => conversationProcessProviderItemId(row.source_event_id));
    const toolResults = this.toolResultsByPair(context.conversationId, pairIds);
    const turnStatus = this.db.get<{ status: string }>(`SELECT status FROM conversation_turns WHERE conversation_id = ? AND id = ?`, [context.conversationId, turnId])?.status ?? null;
    const items = rows.map((row, index) => {
      /** 存量终态轮次若仍残留进行中过程项，只读投影直接收口，避免界面误报运行中。 */
      const status = row.status === 'in_progress' && (turnStatus === 'interrupted' || turnStatus === 'failed') ? 'interrupted' : row.status === 'in_progress' && turnStatus === 'completed' ? 'unknown' : row.status;
      const mutable = status === 'in_progress';
      const pairId = pairIds[index] ?? null;
      return {
        id: row.id,
        sequence: row.process_sequence,
        turnId: row.turn_id,
        segmentId: row.segment_id,
        providerItemId: pairId,
        protocolFamily: row.protocol_family,
        stageId: row.stage_id,
        kind: row.kind,
        status,
        title: row.title,
        sourceEventId: row.source_event_id,
        startedAt: row.started_at,
        completedAt: row.completed_at,
        ...(row.reasoning_preview !== null && row.reasoning_characters !== null ? { reasoningText: projectAntigravityReasoningText(context.conversationId, row.turn_id, row.id, row.reasoning_preview, row.reasoning_characters) } : {}),
        // 独立投影保留工具身份和脱敏诊断，即使正文预览被截断也能查看错误原因。
        presentation:
          row.kind === 'waiting'
            ? recoveredRequestUserInputPresentation(row.presentation_json)
            : row.kind === 'warning'
              ? { payload: conversationProcessPresentation(row.kind, parseJsonRecordOrNull(row.presentation_json), row.completed_at ?? row.started_at).payload }
              : parseJsonRecordOrNull(row.presentation_json ? redactSensitivePreview(row.presentation_json).text : null),
        detail: boundedProjection(
          row.detail_preview,
          row.detail_bytes,
          mutable
            ? null
            : this.contentHandle({
                kind: 'process_detail',
                conversationId: context.conversationId,
                identity: String(row.process_sequence),
                turnId: row.turn_id,
                revision: `${row.status}:${row.completed_at ?? ''}`,
                totalCharacters: row.detail_characters,
                totalBytes: row.detail_bytes,
              }),
          mutable,
        ),
        toolResult: pairId ? (toolResults.get(pairId) ?? null) : null,
        transcript: this.requiredTranscriptEnvelope({
          conversationId: context.conversationId,
          sourceDomain: 'process',
          sourceScope: row.segment_id,
          sourceId: row.id,
          facet: row.kind === 'reasoning' ? 'reasoning_block' : 'tool_activity',
        }),
      };
    });
    return buildSequencePage(context, items);
  }

  /** 首屏可从近到远读取预览，完整资源列表仍沿原正序分页。 */
  listResourcePage(input: { conversationId: string; cursor?: string; direction?: 'forward' | 'tail'; entryLimit?: number; byteLimit?: number }): ConversationSnapshotV2Page<ConversationResourcePageItem> {
    const conversationId = requiredIdentity(input.conversationId, 'conversationId');
    const limits = normalizePageLimits(input.entryLimit, input.byteLimit);
    const decoded = input.cursor ? decodeCursor(input.cursor) : null;
    const cursor = decoded ? requireResourceCursor(decoded, conversationId) : null;
    /** 续页沿用游标方向，已有正序游标没有方向字段。 */
    const tail = (cursor ? cursor.direction : input.direction) === 'tail';
    const through =
      cursor?.through ??
      mapResourceOrderKey(
        this.db.get<{ created_at: string; source_index: number; id: string }>(
          `SELECT created_at, source_index, id
             FROM conversation_resources
            WHERE conversation_id = ?
            ORDER BY created_at DESC, source_index DESC, id DESC
            LIMIT 1`,
          [conversationId],
        ),
      );
    const throughEventSeq = cursor?.throughEventSeq ?? this.throughEventSeq(conversationId);
    if (!through) return emptyPage(conversationId, 'resources', throughEventSeq, this.transcript.orderEpoch(conversationId), limits);
    const after = cursor?.after ?? null;
    const rows = this.db.select<{
      /** 原消息的规范显示身份。 */
      owner_entry_id: string | null;
      id: string;
      turn_id: string;
      item_id: string;
      source_index: number;
      kind: string;
      presentation: string;
      display_name: string | null;
      /** 正文匹配所需的授权路径；不下发本地绝对路径。 */
      project_relative_path: string | null;
      /** 目录外文件只能由用户交给系统打开。 */
      external_reference: string | null;
      /** 已登记网站的目标，用于区分同名链接。 */
      url: string | null;
      mime_type: string | null;
      preview_kind: string | null;
      icon_kind: string | null;
      attachment_ref: string | null;
      /** 原始 Markdown 引用由资源登记时持久保存。 */
      source_reference: string | null;
      /** 仅用于恢复图片身份，不进入资源页响应。 */
      target_json: string | null;
      /** 旧归档的原始引用由对应 Provider 正文确认，不按文件名猜测。 */
      provider_text: string | null;
      task_push_attachment_key: string | null;
      origin: string | null;
      delivery: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT id, turn_id, item_id, source_index, kind, presentation,
              COALESCE((SELECT alias.entry_id
                 FROM conversation_transcript_aliases AS alias
                 JOIN conversation_provider_item_states AS source
                   ON source.conversation_id = alias.conversation_id
                  AND source.provider_thread_id = alias.source_scope
                  AND source.provider_item_id = alias.source_id
                WHERE source.id = conversation_resources.item_id
                  AND source.conversation_id = conversation_resources.conversation_id
                  AND alias.source_domain = 'provider_item'
                ORDER BY CASE alias.facet WHEN 'body' THEN 0 ELSE 1 END
                LIMIT 1),
               (SELECT entry.id FROM conversation_transcript_entries AS entry
                 WHERE entry.conversation_id = conversation_resources.conversation_id
                   AND entry.id = conversation_resources.item_id
                   AND entry.removed_revision IS NULL)) AS owner_entry_id,
              CASE WHEN json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.displayName') AS TEXT), 1, 512) ELSE NULL END AS display_name,
              CASE WHEN kind = 'file' AND json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.projectRelativePath') AS TEXT), 1, 4096) ELSE NULL END AS project_relative_path,
              CASE WHEN kind = 'file' AND json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.externalReference') AS TEXT), 1, 8192) ELSE NULL END AS external_reference,
              CASE WHEN kind = 'website' AND json_valid(target_json) THEN substr(CAST(json_extract(target_json, '$.url') AS TEXT), 1, 8192) ELSE NULL END AS url,
              CASE WHEN json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.mimeType') AS TEXT), 1, 256) ELSE NULL END AS mime_type,
              CASE WHEN json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.previewKind') AS TEXT), 1, 64) ELSE NULL END AS preview_kind,
              CASE WHEN json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.iconKind') AS TEXT), 1, 64) ELSE NULL END AS icon_kind,
              CASE WHEN json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.attachmentRef') AS TEXT), 1, 512) ELSE NULL END AS attachment_ref,
              CASE WHEN json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.sourceReference') AS TEXT), 1, 8192) ELSE NULL END AS source_reference,
              CASE WHEN json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.taskPushAttachmentKey') AS TEXT), 1, 512) ELSE NULL END AS task_push_attachment_key,
              CASE WHEN json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.origin') AS TEXT), 1, 128) ELSE NULL END AS origin,
              CASE WHEN json_valid(display_json) THEN substr(CAST(json_extract(display_json, '$.delivery') AS TEXT), 1, 32) ELSE NULL END AS delivery,
              CASE WHEN kind = 'attachment' THEN target_json ELSE NULL END AS target_json,
              CASE WHEN json_valid(display_json) AND json_extract(display_json, '$.origin') = 'assistant_markdown_image'
                THEN (SELECT text_projection FROM conversation_provider_item_states AS item WHERE item.id = conversation_resources.item_id AND item.conversation_id = conversation_resources.conversation_id)
                ELSE NULL END AS provider_text,
              created_at, updated_at
         FROM conversation_resources
        WHERE conversation_id = ?
          ${after ? `AND (created_at, source_index, id) ${tail ? '<' : '>'} (?, ?, ?)` : ''}
          AND (created_at, source_index, id) <= (?, ?, ?)
        ORDER BY ${tail ? 'created_at DESC, source_index DESC, id DESC' : 'created_at, source_index, id'}
        LIMIT ?`,
      [conversationId, ...(after ? [after.createdAt, after.sourceIndex, after.id] : []), through.createdAt, through.sourceIndex, through.id, limits.entryLimit + 1],
    );
    const items = rows.map((row) => ({
      ownerEntryId: row.owner_entry_id,
      id: row.id,
      turnId: row.turn_id,
      itemId: row.item_id,
      sourceIndex: row.source_index,
      kind: row.kind,
      presentation: row.presentation,
      displayName: row.display_name ?? 'Resource',
      projectRelativePath: row.project_relative_path,
      ...(row.external_reference ? { externalReference: row.external_reference } : {}),
      url: row.url,
      mimeType: row.mime_type,
      previewKind: row.preview_kind,
      iconKind: row.icon_kind,
      attachmentRef: restoredAssistantImageAttachmentRef(row),
      sourceReference: row.source_reference,
      taskPushAttachmentKey: row.task_push_attachment_key,
      origin: row.origin,
      delivery: row.delivery === 'assistant' ? ('assistant' as const) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      accessPolicy: 'authorized_open_intent_or_preview' as const,
      transcript: this.requiredTranscriptEnvelope({ conversationId, sourceDomain: 'resource', sourceScope: row.turn_id, sourceId: row.id, facet: 'resource' }),
    }));
    const upper: ResourceOrderKey = through;
    return buildCompositePage({
      conversationId,
      kind: 'resources',
      throughEventSeq,
      throughSequence: 0,
      orderEpoch: this.transcript.orderEpoch(conversationId),
      limits,
      candidates: items,
      cursorFor: (item) =>
        encodeCursor({
          version: 2,
          type: 'resource',
          kind: 'resources',
          conversationId,
          ...(tail ? { direction: 'tail' as const } : {}),
          after: { createdAt: item.createdAt, sourceIndex: item.sourceIndex, id: item.id },
          through: upper,
          throughEventSeq,
        }),
    });
  }

  getChangeSetSummary(conversationIdValue: string, turnIdValue: string): ConversationChangeSetSummary {
    const conversationId = requiredIdentity(conversationIdValue, 'conversationId');
    const turnId = this.requireTurn(conversationId, turnIdValue);
    const row = this.db.get<{
      id: string;
      project_id: string;
      conversation_id: string;
      turn_id: string;
      provider_turn_id: string;
      state: string;
      pre_image_digest: string | null;
      post_image_digest: string | null;
      has_conflict: number;
      unavailable_reason: string | null;
      created_at: string;
      updated_at: string;
      file_count: number;
      added_lines: number;
      deleted_lines: number;
      diff_bytes: number;
    }>(
      `SELECT change_set.id, change_set.project_id, change_set.conversation_id, change_set.turn_id,
              change_set.provider_turn_id, change_set.state, change_set.pre_image_digest,
              change_set.post_image_digest, CASE WHEN change_set.conflict_json IS NULL THEN 0 ELSE 1 END AS has_conflict,
              CASE WHEN change_set.unavailable_reason IS NULL THEN NULL ELSE substr(change_set.unavailable_reason, 1, 1024) END AS unavailable_reason,
              change_set.created_at, change_set.updated_at,
              COUNT(change_file.id) AS file_count,
              COALESCE(SUM(change_file.added_lines), 0) AS added_lines,
              COALESCE(SUM(change_file.deleted_lines), 0) AS deleted_lines,
              COALESCE(NULLIF(change_set.unified_diff_byte_length, 0), length(CAST(change_set.unified_diff AS BLOB))) AS diff_bytes
         FROM turn_change_sets AS change_set
         LEFT JOIN turn_change_files AS change_file ON change_file.change_set_id = change_set.id
        WHERE change_set.conversation_id = ? AND change_set.turn_id = ?
        GROUP BY change_set.id`,
      [conversationId, turnId],
    );
    if (!row) throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CHANGE_SET_NOT_FOUND', '轮次变更集不存在。', 404);
    return {
      id: row.id,
      projectId: row.project_id,
      conversationId: row.conversation_id,
      turnId: row.turn_id,
      providerTurnId: row.provider_turn_id,
      state: row.state,
      preImageDigest: row.pre_image_digest,
      postImageDigest: row.post_image_digest,
      hasConflict: row.has_conflict === 1,
      unavailableReason: row.unavailable_reason,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      fileCount: row.file_count,
      addedLines: row.added_lines,
      deletedLines: row.deleted_lines,
      diffBytes: row.diff_bytes,
    };
  }

  listChangeFilesPage(input: { conversationId: string; turnId: string; changeSetId: string; cursor?: string; entryLimit?: number; byteLimit?: number }): ConversationSnapshotV2Page<ConversationChangeFilePageItem> {
    const conversationId = requiredIdentity(input.conversationId, 'conversationId');
    const turnId = this.requireTurn(conversationId, input.turnId);
    const changeSetId = requiredIdentity(input.changeSetId, 'changeSetId');
    const changeSet = this.db.get<{ id: string; state: string; updated_at: string }>(`SELECT id, state, updated_at FROM turn_change_sets WHERE id = ? AND conversation_id = ? AND turn_id = ?`, [changeSetId, conversationId, turnId]);
    if (!changeSet) throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CHANGE_SET_NOT_FOUND', '轮次变更集不存在或不属于当前会话。', 404);
    const limits = normalizePageLimits(input.entryLimit, input.byteLimit);
    const scope = `${turnId}\0${changeSetId}`;
    const decoded = input.cursor ? decodeCursor(input.cursor) : null;
    const cursor = decoded ? requireChangeFileCursor(decoded, conversationId, scope) : null;
    const through =
      cursor?.through ?? mapChangeFileOrderKey(this.db.get<{ source_index: number; id: string }>(`SELECT source_index, id FROM turn_change_files WHERE change_set_id = ? ORDER BY source_index DESC, id DESC LIMIT 1`, [changeSetId]));
    const throughEventSeq = cursor?.throughEventSeq ?? this.throughEventSeq(conversationId);
    if (!through) return emptyPage(conversationId, 'change_files', throughEventSeq, this.transcript.orderEpoch(conversationId), limits);
    const after = cursor?.after ?? null;
    const rows = this.db.select<{
      id: string;
      change_set_id: string;
      source_item_id: string | null;
      source_index: number;
      old_path: string | null;
      new_path: string | null;
      change_type: string;
      added_lines: number;
      deleted_lines: number;
      pre_hash: string | null;
      post_hash: string | null;
      pre_exists: number;
      post_exists: number;
      reversible: number;
      unavailable_reason: string | null;
      diff_bytes: number;
      diff_characters: number;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT id, change_set_id, source_item_id, source_index,
              CASE WHEN old_path IS NULL THEN NULL ELSE substr(old_path, 1, 2048) END AS old_path,
              CASE WHEN new_path IS NULL THEN NULL ELSE substr(new_path, 1, 2048) END AS new_path,
              change_type, added_lines, deleted_lines, pre_hash, post_hash, pre_exists, post_exists,
              reversible,
              CASE WHEN unavailable_reason IS NULL THEN NULL ELSE substr(unavailable_reason, 1, 1024) END AS unavailable_reason,
              COALESCE(NULLIF(unified_diff_byte_length, 0), length(CAST(unified_diff AS BLOB))) AS diff_bytes,
              COALESCE(NULLIF(unified_diff_character_length, 0), length(unified_diff)) AS diff_characters,
              created_at, updated_at
         FROM turn_change_files
        WHERE change_set_id = ?
          ${after ? 'AND (source_index, id) > (?, ?)' : ''}
          AND (source_index, id) <= (?, ?)
        ORDER BY source_index, id
        LIMIT ?`,
      [changeSetId, ...(after ? [after.sourceIndex, after.id] : []), through.sourceIndex, through.id, limits.entryLimit + 1],
    );
    const stable = stableChangeSetStates.has(changeSet.state);
    const items = rows.map((row) => ({
      id: row.id,
      changeSetId: row.change_set_id,
      sourceItemId: row.source_item_id,
      sourceIndex: row.source_index,
      oldPath: row.old_path,
      newPath: row.new_path,
      changeType: row.change_type,
      addedLines: row.added_lines,
      deletedLines: row.deleted_lines,
      preHash: row.pre_hash,
      postHash: row.post_hash,
      preExists: row.pre_exists === 1,
      postExists: row.post_exists === 1,
      reversible: row.reversible === 1,
      unavailableReason: row.unavailable_reason,
      diffBytes: row.diff_bytes,
      diffHandle: stable
        ? this.contentHandle({
            kind: 'change_file_diff',
            conversationId,
            identity: row.id,
            turnId,
            revision: `${changeSet.state}:${changeSet.updated_at}:${row.updated_at}`,
            totalCharacters: row.diff_characters,
            totalBytes: row.diff_bytes,
          })
        : null,
      detailState: stable ? ('available' as const) : ('transitioning' as const),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
    const upper: ChangeFileOrderKey = through;
    return buildCompositePage({
      conversationId,
      kind: 'change_files',
      throughEventSeq,
      throughSequence: 0,
      orderEpoch: this.transcript.orderEpoch(conversationId),
      limits,
      candidates: items,
      cursorFor: (item) =>
        encodeCursor({
          version: 2,
          type: 'change_file',
          kind: 'change_files',
          conversationId,
          scope,
          after: { sourceIndex: item.sourceIndex, id: item.id },
          through: upper,
          throughEventSeq,
        }),
    });
  }

  /** 按来源会话、轮次和回答身份读取完整可见正文；缺少已确认正文时返回空值，不使用截断预览。 */
  readAssistantMessageText(input: { conversationId: string; turnId: string; providerItemId: string }): string | null {
    /** 轮次与回答必须同时属于来源会话，不能凭原生条目身份跨会话取文。 */
    const conversationId = requiredIdentity(input.conversationId, 'conversationId');
    /** 轮次身份沿用历史查询的归属校验。 */
    const turnId = this.requireTurn(conversationId, input.turnId);
    /** 只查询目标回答，避免将整轮历史加载到发送链路。 */
    const row = this.db.get<{ content: string }>(
      `SELECT ${modelHistoryVisibleContentSql} AS content
         FROM conversation_model_history
        WHERE conversation_id = ? AND turn_id = ? AND ${modelHistoryDialogueSql} AND role = 'assistant'
          AND ${modelHistoryProviderItemSql} = ?
        ORDER BY sequence DESC
        LIMIT 1`,
      [conversationId, turnId, requiredIdentity(input.providerItemId, 'providerItemId')],
    );
    return row ? redactSensitivePreview(row.content).text : null;
  }

  /** 按已确认的助手正文身份读取补登记来源，涵盖没有保留 Provider 条目的旧消息。 */
  readAssistantResourceSource(conversationId: string, historyId: string): { turnId: string; text: string } | null {
    const row = this.db.get<{ turn_id: string; text: string }>(
      `SELECT turn_id, ${modelHistoryVisibleContentSql} AS text
         FROM conversation_model_history
        WHERE conversation_id = ? AND id = ? AND ${modelHistoryDialogueSql} AND role = 'assistant'
          AND (${modelHistoryAssistantPhaseSql} IS NULL OR ${modelHistoryAssistantPhaseSql} IN ('final_answer', 'finalAnswer'))`,
      [conversationId, historyId],
    );
    return row ? { turnId: row.turn_id, text: row.text } : null;
  }

  /** 读取已确认的可见正文，任务推送在生成发送快照前执行脱敏。 */
  readConfirmedDialogue(conversationId: string): Array<{ role: 'user' | 'assistant'; text: string }> {
    return this.db.select(`SELECT role, text ${confirmedDialogueRowsSql} ORDER BY sequence`, [requiredIdentity(conversationId, 'conversationId')]);
  }

  /** 列出历史选项时只核对对话存在性，正文等到用户选择发送再读取。 */
  hasConfirmedDialogue(conversationId: string): boolean {
    return Boolean(this.db.get(`SELECT 1 ${confirmedDialogueRowsSql} LIMIT 1`, [requiredIdentity(conversationId, 'conversationId')]));
  }

  /** 正文分页保持句柄身份、修订与脱敏校验；对话调用方可收紧内容类型。 */
  readContentPage(input: {
    conversationId: string;
    handle: string;
    offset?: number;
    byteLimit?: number;
    /** 与对话列表使用相同过滤条件，并拒绝事件、过程和文件差异句柄。 */
    dialogueOnly?: boolean;
  }): ConversationContentPage {
    const conversationId = requiredIdentity(input.conversationId, 'conversationId');
    const payload = requireContentHandle(decodeCursor(input.handle), conversationId);
    const offset = boundedInteger(input.offset ?? 0, 'offset', 0, Number.MAX_SAFE_INTEGER);
    const byteLimit = boundedInteger(input.byteLimit ?? conversationSnapshotV2Limits.content.defaultByteLimit, 'byteLimit', conversationSnapshotV2Limits.content.minimumByteLimit, conversationSnapshotV2Limits.content.maximumByteLimit);
    const row = this.readContentSlice(payload, offset, byteLimit, input.dialogueOnly);
    if (!row) throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_NOT_FOUND', '正文句柄指向的内容不存在或不属于当前会话。', 404);
    if (payload.kind !== 'reasoning_text' && (row.total_characters !== payload.totalCharacters || row.total_bytes !== payload.totalBytes || row.revision !== payload.revision)) {
      throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_CHANGED', '正文在分页期间发生变化，请刷新摘要并使用新句柄读取。', 409);
    }
    if (payload.kind === 'process_detail' && row.transitioning === 1) {
      throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_TRANSITIONING', '进行中的处理过程正文不能使用稳定分页句柄。', 409);
    }
    if (payload.kind === 'change_file_diff' && row.transitioning === 1) {
      throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_TRANSITIONING', '变更集正在切换状态，请完成后重新获取 diff 句柄。', 409);
    }
    const bounded = takeCodePointPrefixByBytes(row.content_slice, byteLimit);
    const redacted = redactSensitivePreview(bounded.text);
    const consumedCharacters = bounded.codePoints;
    const nextOffset = offset + consumedCharacters < row.total_characters ? offset + consumedCharacters : null;
    return {
      schemaVersion: 2,
      structureGeneration: conversationSnapshotV2StructureGeneration,
      conversationId,
      kind: payload.kind,
      mimeType: payload.kind === 'change_file_diff' ? 'text/x-diff; charset=utf-8' : payload.kind === 'model_content' || payload.kind === 'reasoning_text' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
      text: redacted.text,
      offset,
      nextOffset,
      totalCharacters: row.total_characters,
      totalBytes: row.total_bytes,
      contentByteLimit: byteLimit,
      redacted: redacted.redacted,
    };
  }

  resolveTurnId(conversationIdValue: string, turnIdValue: string): string | null {
    const conversationId = requiredIdentity(conversationIdValue, 'conversationId');
    const turnId = requiredIdentity(turnIdValue, 'turnId');
    const byId = this.db.get<{ id: string }>(`SELECT id FROM conversation_turns WHERE id = ? AND conversation_id = ?`, [turnId, conversationId]);
    if (byId) return byId.id;
    return this.db.get<{ id: string }>(`SELECT id FROM conversation_turns WHERE provider_turn_id = ? AND conversation_id = ?`, [turnId, conversationId])?.id ?? null;
  }

  private activeTurnItems(conversationId: string, turnId: string): { items: ConversationSnapshotV2ActiveItem[]; truncated: boolean } {
    const expertRows = this.db.select<{
      id: string;
      submission_id: string;
      ordinal: number;
      status: string;
      employee_snapshot_json: string;
      answer: string | null;
      error_json: string | null;
      created_at: string;
      updated_at: string;
      started_at: string | null;
      completed_at: string | null;
    }>(
      `SELECT execution.id, execution.submission_id, execution.ordinal, execution.status, execution.employee_snapshot_json,
              execution.answer, execution.error_json, execution.created_at, execution.updated_at,
              execution.started_at, execution.completed_at
         FROM conversation_expert_executions AS execution
         JOIN conversation_turns AS turn ON turn.client_submission_id = execution.submission_id
        WHERE execution.conversation_id = ? AND turn.id = ?
        ORDER BY execution.ordinal, execution.id`,
      [conversationId, turnId],
    );
    if (expertRows.length > 0) {
      return {
        items: expertRows.map((row) => {
          const actor = parseJsonRecordOrNull(row.employee_snapshot_json) ?? {};
          const error = parseJsonRecordOrNull(row.error_json);
          const text = row.answer ?? '';
          const payload = JSON.stringify({ actor, expertExecutionId: row.id, ordinal: row.ordinal, expertStatus: row.status, ...(error ? { error } : {}) });
          return {
            id: row.id,
            order: row.ordinal,
            turnId,
            providerItemId: row.id,
            itemType: 'agentMessage',
            status: row.status === 'completed' ? 'completed' : row.status === 'failed' || row.status === 'interrupted' || row.status === 'cancelled' ? 'failed' : 'in_progress',
            phase: 'final_answer',
            protocolFamily: null,
            stageId: null,
            text: activeItemProjection(text, Buffer.byteLength(text, 'utf8'), false),
            payload: activeItemProjection(payload, Buffer.byteLength(payload, 'utf8'), false),
            startedAt: row.started_at ?? row.created_at,
            completedAt: row.completed_at,
            updatedAt: row.updated_at,
            transcript: this.requiredTranscriptEnvelope({ conversationId, sourceDomain: 'expert_execution', sourceScope: row.submission_id, sourceId: row.id, facet: 'body' }),
          };
        }),
        truncated: false,
      };
    }
    /** 首屏名额优先保留用户可读进展和当前动作，避免长轮次的历史工具挤掉阶段边界。 */
    const rows = this.db.select<{
      id: string;
      provider_thread_id: string;
      native_item_id: string | null;
      provider_item_id: string;
      item_type: string;
      status: 'in_progress' | 'completed' | 'failed';
      phase: 'prework' | 'final_answer';
      text_preview: string;
      text_bytes: number;
      payload_preview: string;
      payload_bytes: number;
      projection_truncated: number;
      /** 从完整投影识别问题，不依赖可能截断的预览。 */
      delivery: string | null;
      protocol_family: string | null;
      stage_id: string | null;
      total_count: number;
      started_at: string | null;
      completed_at: string | null;
      updated_at: string;
      message_created_at: string | null;
    }>(
      `SELECT *
         FROM (
         SELECT id, provider_thread_id, native_item_id, provider_item_id, item_type, status, phase,
              substr(text_projection, 1, ?) AS text_preview,
              length(CAST(text_projection AS BLOB)) AS text_bytes,
              substr(payload_projection_json, 1, ?) AS payload_preview,
              length(CAST(payload_projection_json AS BLOB)) AS payload_bytes,
              CASE WHEN json_valid(payload_projection_json) THEN json_extract(payload_projection_json, '$.delivery') ELSE NULL END AS delivery,
              CASE WHEN json_valid(payload_projection_json) THEN json_extract(payload_projection_json, '$.protocolFamily') ELSE NULL END AS protocol_family,
              CASE WHEN json_valid(payload_projection_json) THEN json_extract(payload_projection_json, '$.stageId') ELSE NULL END AS stage_id,
              (SELECT message.created_at FROM conversation_messages AS message
                WHERE message.conversation_id = conversation_provider_item_states.conversation_id
                  AND message.provider_item_id = conversation_provider_item_states.provider_item_id
                  AND message.role = 'user') AS message_created_at,
              COUNT(*) OVER () AS total_count,
              projection_truncated, started_at, completed_at, updated_at
         FROM conversation_provider_item_states
        WHERE conversation_id = ? AND turn_id = ?
          AND (phase = 'prework' OR status = 'in_progress' OR (json_valid(payload_projection_json) AND json_extract(payload_projection_json, '$.delivery') = 'async'))
        ORDER BY
          CASE
            WHEN item_type IN ('agentMessage', 'assistantMessage', 'assistant', 'message', 'commentary', 'analysis') THEN 0
            WHEN status = 'in_progress' THEN 1
            ELSE 2
          END,
          CASE
            WHEN COALESCE(native_item_id, provider_item_id) GLOB 'item-[0-9]*'
            THEN CAST(substr(COALESCE(native_item_id, provider_item_id), 6) AS INTEGER)
            ELSE NULL
          END DESC,
          COALESCE(started_at, updated_at) DESC,
          updated_at DESC,
          id DESC
        LIMIT ?
        ) AS selected_active_items
        ORDER BY
          CASE
            WHEN COALESCE(native_item_id, provider_item_id) GLOB 'item-[0-9]*'
            THEN CAST(substr(COALESCE(native_item_id, provider_item_id), 6) AS INTEGER)
            ELSE NULL
          END DESC,
          COALESCE(started_at, updated_at) DESC,
          updated_at DESC,
          id DESC`,
      [previewCharacterLimit, previewCharacterLimit, conversationId, turnId, activeTurnItemLimit],
    );
    const selected = rows.reverse();
    /** 只补首屏选中的长命令和规则更新，全文仍按需读取。 */
    const processSourceIds = selected
      .filter(
        (row) =>
          (row.item_type === 'commandExecution' || row.item_type === 'contextUpdate') &&
          row.status !== 'in_progress' &&
          (row.text_bytes > Buffer.byteLength(row.text_preview) || row.payload_bytes > Buffer.byteLength(row.payload_preview) || row.projection_truncated === 1),
      )
      .map((row) => `codex:item:${row.native_item_id ?? row.provider_item_id}`);
    /** 规则与命令在活动首屏和历史回看中使用相同的详情句柄。 */
    const processDetails = new Map<string, { presentation: Record<string, unknown> | null; content: BoundedContentProjection }>();
    if (processSourceIds.length > 0) {
      /** SQL 只返回有界身份、预览和大小，完整输出仍留在数据库中。 */
      const processes = this.db.select<{
        source_event_id: string;
        process_sequence: number;
        status: string;
        completed_at: string | null;
        detail_preview: string;
        detail_bytes: number;
        detail_characters: number;
        presentation_json: string | null;
      }>(
        `SELECT source_event_id, process_sequence, status, completed_at,
                substr(detail_json, 1, ?) AS detail_preview,
                length(CAST(detail_json AS BLOB)) AS detail_bytes, length(detail_json) AS detail_characters,
                CASE WHEN kind = 'command' THEN json_object('provider', json_extract(detail_json, '$.provider'), 'itemType', 'commandExecution',
                  'payload', json_object(${commandIdentityPresentationSql})) ELSE NULL END AS presentation_json
           FROM conversation_process_items
          WHERE conversation_id = ? AND turn_id = ? AND kind IN ('command', 'context_update') AND status <> 'in_progress'
            AND source_event_id IN (${processSourceIds.map(() => '?').join(', ')})`,
        [previewCharacterLimit, conversationId, turnId, ...processSourceIds],
      );
      for (const process of processes) {
        processDetails.set(process.source_event_id, {
          presentation: process.presentation_json ? parseJsonRecordOrNull(redactSensitivePreview(process.presentation_json).text) : null,
          content: boundedProjection(
            process.detail_preview,
            process.detail_bytes,
            this.contentHandle({
              kind: 'process_detail',
              conversationId,
              identity: String(process.process_sequence),
              turnId,
              revision: `${process.status}:${process.completed_at ?? ''}`,
              totalCharacters: process.detail_characters,
              totalBytes: process.detail_bytes,
            }),
            false,
          ),
        });
      }
    }
    return {
      items: selected.map((row, order) => ({
        id: row.id,
        order,
        turnId,
        providerItemId: row.provider_item_id,
        itemType: row.item_type,
        ...(row.item_type === 'contextUpdate'
          ? { instructionDetail: processDetails.get(`codex:item:${row.native_item_id ?? row.provider_item_id}`)?.content }
          : processDetails.has(`codex:item:${row.native_item_id ?? row.provider_item_id}`)
            ? { commandDetail: processDetails.get(`codex:item:${row.native_item_id ?? row.provider_item_id}`) }
            : {}),
        ...(row.message_created_at ? { messageCreatedAt: row.message_created_at } : {}),
        status: row.status,
        phase: row.phase,
        protocolFamily: row.protocol_family,
        stageId: row.stage_id,
        ...(row.item_type === 'agentMessage' && row.delivery === 'async' ? { questionResponse: this.questionResponse(conversationId, row.provider_item_id, turnId) } : {}),
        text: activeItemProjection(row.text_preview, row.text_bytes, row.projection_truncated === 1),
        payload: activeItemProjection(row.payload_preview, row.payload_bytes, row.projection_truncated === 1),
        startedAt: row.started_at,
        completedAt: row.completed_at,
        updatedAt: row.updated_at,
        transcript: this.requiredTranscriptEnvelope({
          conversationId,
          sourceDomain: 'provider_item',
          sourceScope: row.provider_thread_id,
          sourceId: row.provider_item_id,
          facet: providerFacet(row.item_type),
        }),
      })),
      truncated: (selected[0]?.total_count ?? 0) > activeTurnItemLimit,
    };
  }

  private toTurnSummary(conversationId: string, row: TurnRow): ConversationSnapshotV2TurnSummary {
    const latestProcess = this.db.get<{ process_sequence: number }>(
      `SELECT process_sequence
         FROM conversation_process_items
        WHERE conversation_id = ? AND turn_id = ? AND kind <> 'reasoning'
        ORDER BY process_sequence DESC
        LIMIT 1`,
      [conversationId, row.id],
    );
    const plan = parseTurnPlan(row.plan_json) ?? legacyTurnPlan(row.legacy_plan_text);
    return {
      id: row.id,
      providerTurnId: row.provider_turn_id,
      submissionId: row.client_submission_id,
      status: row.status,
      hasError: row.has_error === 1,
      error: turnFailure(row),
      hasPlan: row.has_plan === 1,
      plan,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      agentKind: row.agent_kind,
      openingUserMessage: this.openingUserMessage(conversationId, row.id),
      completionOutput: this.completionOutput(conversationId, row.id),
      process: { available: Boolean(latestProcess), latestSequence: latestProcess?.process_sequence ?? 0 },
      resourcesAvailable: Boolean(this.db.get<{ present: number }>(`SELECT 1 AS present FROM conversation_resources WHERE conversation_id = ? AND turn_id = ? LIMIT 1`, [conversationId, row.id])),
      changeSetAvailable: Boolean(this.db.get<{ present: number }>(`SELECT 1 AS present FROM turn_change_sets WHERE conversation_id = ? AND turn_id = ? LIMIT 1`, [conversationId, row.id])),
    };
  }

  private openingUserMessage(conversationId: string, turnId: string): ConversationModelHistoryPageItem | null {
    const row = this.db.get<ModelHistoryProjectionRow>(
      `SELECT id, sequence, turn_id, submission_id,
              (SELECT client_message_id FROM conversation_submissions WHERE id = conversation_model_history.submission_id) AS client_user_message_id,
              ${modelHistoryProviderItemSql} AS provider_item_id,
              ${modelHistoryMessageCreatedAtSql} AS message_created_at,
              0 AS reasoning_summary,
              NULL AS assistant_phase,
              NULL AS assistant_metadata_json,
              ${modelHistoryQuestionAnswerSql} AS question_answer_json,
              ${modelHistoryProtocolFamilySql} AS protocol_family,
              ${modelHistoryStageIdSql} AS stage_id,
              0 AS formal_plan,
              segment_id, role, tool_pair_id, confirmed_at,
              actor_kind, actor_id, actor_snapshot_json, expert_execution_id,
              substr(${modelHistoryVisibleContentSql}, 1, ?)         AS content_preview,
              length(CAST(${modelHistoryVisibleContentSql} AS BLOB)) AS content_bytes,
              length(${modelHistoryVisibleContentSql})               AS content_characters
         FROM conversation_model_history
        WHERE conversation_id = ? AND turn_id = ? AND role = 'user' AND ${modelHistoryVisibleInTranscriptSql}
        ORDER BY sequence
        LIMIT 1`,
      [previewCharacterLimit, conversationId, turnId],
    );
    return row ? (this.mapModelHistoryRows(conversationId, [row])[0] ?? null) : null;
  }

  /** 读取轮次的最后一条完成输出，命名可限定为非空正文。 */
  private completionOutput(conversationId: string, turnId: string, requireReply = false): ConversationModelHistoryPageItem | null {
    const row = this.db.get<ModelHistoryProjectionRow>(
      `SELECT id, sequence, turn_id, submission_id,
              (SELECT client_message_id FROM conversation_submissions WHERE id = conversation_model_history.submission_id) AS client_user_message_id,
              ${modelHistoryProviderItemSql} AS provider_item_id,
              ${modelHistoryMessageCreatedAtSql} AS message_created_at,
              ${modelHistoryReasoningSummarySql} AS reasoning_summary,
              ${modelHistoryAssistantPhaseSql} AS assistant_phase,
              ${modelHistoryAssistantMetadataSql} AS assistant_metadata_json,
              ${modelHistoryQuestionAnswerSql} AS question_answer_json,
              ${modelHistoryProtocolFamilySql} AS protocol_family,
              ${modelHistoryStageIdSql} AS stage_id,
              ${modelHistoryFormalPlanSql} AS formal_plan,
              segment_id, role, tool_pair_id, confirmed_at,
              substr(${modelHistoryVisibleContentSql}, 1, ?)         AS content_preview,
              length(CAST(${modelHistoryVisibleContentSql} AS BLOB)) AS content_bytes,
              length(${modelHistoryVisibleContentSql})               AS content_characters
         FROM conversation_model_history
        WHERE conversation_id = ? AND turn_id = ? AND ${requireReply ? modelHistoryCompletedReplySql : modelHistoryCompletionOutputSql}
        ORDER BY sequence DESC
        LIMIT 1`,
      [requireReply ? 3_000 : previewCharacterLimit, conversationId, turnId],
    );
    return row ? (this.mapModelHistoryRows(conversationId, [row])[0] ?? null) : null;
  }

  private latestTurnsByStatus(conversationId: string, statuses: readonly string[], limit: number): TurnRow[] {
    return statuses
      .flatMap((status) =>
        this.db.select<TurnRow>(
          `${turnSummarySelectSql()}
             FROM conversation_turns
            WHERE conversation_id = ? AND status = ?
            ORDER BY created_at DESC, id DESC
            LIMIT ?`,
          [conversationId, status, limit],
        ),
      )
      .sort((left, right) => right.created_at.localeCompare(left.created_at) || right.id.localeCompare(left.id))
      .slice(0, limit);
  }

  private hasActiveExpertExecution(conversationId: string): boolean {
    return Boolean(
      this.db.get<{ present: number }>(
        `SELECT 1 AS present
           FROM conversation_expert_executions
          WHERE conversation_id = ?
            AND status IN ('queued', 'dispatching', 'running', 'waiting')
          LIMIT 1`,
        [conversationId],
      ),
    );
  }

  private sequencePageContext(
    input: { conversationId: string; cursor?: string; direction?: 'forward' | 'tail'; entryLimit?: number; byteLimit?: number },
    kind: SequenceCursorPayload['kind'],
    scope: string,
    highWater: {
      table: 'conversation_process_items' | 'conversation_model_history';
      column: 'process_sequence' | 'sequence';
      extraWhere: string;
      extraParams: Array<string | number>;
    } | null = null,
  ): SequencePageContext {
    const conversationId = requiredIdentity(input.conversationId, 'conversationId');
    const limits = normalizePageLimits(input.entryLimit, input.byteLimit);
    const decoded = input.cursor ? decodeCursor(input.cursor) : null;
    const cursor = decoded ? requireSequenceCursor(decoded, conversationId, kind, scope) : null;
    const throughSequence =
      cursor?.throughSequence ??
      (highWater
        ? (this.db.get<{ maximum_sequence: number | null }>(`SELECT MAX(${highWater.column}) AS maximum_sequence FROM ${highWater.table} WHERE conversation_id = ?${highWater.extraWhere}`, [conversationId, ...highWater.extraParams])
            ?.maximum_sequence ?? 0)
        : this.maximumSequence(kind === 'timeline' ? 'conversation_timeline_events' : 'conversation_model_history', 'sequence', conversationId));
    /** 后续页以已校验游标为准，不能在同一冻结范围内反转方向。 */
    const direction = cursor?.direction ?? (cursor ? 'forward' : (input.direction ?? 'forward'));
    return {
      direction,
      conversationId,
      kind,
      scope,
      afterSequence: cursor?.afterSequence ?? (direction === 'tail' ? throughSequence + 1 : 0),
      throughSequence,
      throughEventSeq: cursor?.throughEventSeq ?? this.throughEventSeq(conversationId),
      orderEpoch: this.transcript.orderEpoch(conversationId),
      ...limits,
    };
  }

  private maximumSequence(table: 'conversation_timeline_events' | 'conversation_model_history' | 'conversation_process_items', column: 'sequence' | 'process_sequence', conversationId: string): number {
    return this.db.get<{ maximum_sequence: number | null }>(`SELECT MAX(${column}) AS maximum_sequence FROM ${table} WHERE conversation_id = ?`, [conversationId])?.maximum_sequence ?? 0;
  }

  /** 供实时 turn.started 事件复用同一切换事实查询，避免多引擎重复拼接。 */
  readRouteSwitchForTurn(conversationId: string, input: { submissionId?: string | null; providerTurnId?: string | null }): ConversationRouteSwitch | null {
    const submissionId =
      input.submissionId?.trim() ||
      (input.providerTurnId?.trim()
        ? this.db.get<{ client_submission_id: string | null }>(
            `SELECT client_submission_id
               FROM conversation_turns
              WHERE conversation_id = ? AND (provider_turn_id = ? OR id = ?)
              LIMIT 1`,
            [conversationId, input.providerTurnId.trim(), input.providerTurnId.trim()],
          )?.client_submission_id
        : null);
    if (!submissionId) return null;
    return this.routeSwitchesBySubmission(conversationId, [submissionId]).get(submissionId) ?? null;
  }

  /** 批量查询已接纳的跨分段切换事实；仅当模型或来源真实变化时返回。 */
  private routeSwitchesBySubmission(conversationId: string, submissionIds: readonly (string | null)[]): Map<string, ConversationRouteSwitch> {
    const ids = [...new Set(submissionIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
    if (ids.length === 0) return new Map();
    const placeholders = ids.map(() => '?').join(', ');
    const rows = this.db.select<{
      submission_id: string;
      from_runtime_kind: string;
      from_connection_id: string | null;
      from_model_id: string | null;
      from_provider_id: string | null;
      from_provider_model: string | null;
      to_runtime_kind: string;
      to_connection_id: string | null;
      to_model_id: string | null;
      to_provider_id: string | null;
      to_provider_model: string | null;
    }>(
      `SELECT sw.submission_id,
              source_seg.runtime_kind AS from_runtime_kind,
              source_snap.connection_id AS from_connection_id,
              source_snap.model_id AS from_model_id,
              source_seg.provider_id AS from_provider_id,
              source_seg.provider_model AS from_provider_model,
              target_seg.runtime_kind AS to_runtime_kind,
              target_snap.connection_id AS to_connection_id,
              target_snap.model_id AS to_model_id,
              target_seg.provider_id AS to_provider_id,
              target_seg.provider_model AS to_provider_model
         FROM conversation_switch_operations AS sw
         JOIN conversation_runtime_segments AS source_seg ON source_seg.id = sw.source_segment_id
         JOIN conversation_runtime_segments AS target_seg ON target_seg.id = sw.target_segment_id
         LEFT JOIN conversation_execution_snapshots AS source_snap ON source_snap.id = source_seg.execution_snapshot_id
         LEFT JOIN conversation_execution_snapshots AS target_snap ON target_snap.id = target_seg.execution_snapshot_id
        WHERE sw.conversation_id = ?
          AND sw.state = 'accepted'
          AND sw.source_segment_id IS NOT NULL
          AND sw.submission_id IN (${placeholders})`,
      [conversationId, ...ids],
    );
    const switches = new Map<string, ConversationRouteSwitch>();
    for (const row of rows) {
      const from = routeSwitchEndpoint(row.from_runtime_kind, row.from_connection_id, row.from_model_id, row.from_provider_id, row.from_provider_model);
      const to = routeSwitchEndpoint(row.to_runtime_kind, row.to_connection_id, row.to_model_id, row.to_provider_id, row.to_provider_model);
      if (!from || !to) continue;
      if (from.modelId === to.modelId && from.sourceId === to.sourceId) continue;
      switches.set(row.submission_id, { from, to });
    }
    return switches;
  }

  private mapModelHistoryRows(conversationId: string, rows: ModelHistoryProjectionRow[]): ConversationModelHistoryPageItem[] {
    const toolResults = this.toolResultsByPair(
      conversationId,
      rows.map((row) => row.tool_pair_id),
    );
    const routeSwitches = this.routeSwitchesBySubmission(
      conversationId,
      rows.filter((row) => row.role === 'user').map((row) => row.submission_id),
    );
    return rows.map((row) => {
      const routeSwitch = row.role === 'user' && row.submission_id ? routeSwitches.get(row.submission_id) : undefined;
      return {
        id: row.id,
        sequence: row.sequence,
        turnId: row.turn_id,
        submissionId: row.submission_id,
        clientUserMessageId: row.client_user_message_id,
        providerItemId: row.provider_item_id,
        reasoningSummary: row.reasoning_summary === 1,
        phase: row.assistant_phase,
        ...(row.role === 'assistant' && row.assistant_phase !== 'plan' && row.reasoning_summary !== 1 ? { assistantMessage: assistantMessageMetadata(parseJsonRecordOrNull(row.assistant_metadata_json) ?? {}, row.assistant_phase) } : {}),
        ...(row.question_answer_json ? { questionAnswer: this.questionAnswer(conversationId, row.question_answer_json) } : {}),
        ...(row.role === 'assistant' && row.provider_item_id && parseJsonRecordOrNull(row.assistant_metadata_json)?.delivery === 'async' ? { questionResponse: this.questionResponse(conversationId, row.provider_item_id, row.turn_id) } : {}),
        protocolFamily: row.protocol_family,
        stageId: row.stage_id,
        formalPlan: row.formal_plan === 1,
        segmentId: row.segment_id,
        role: row.role,
        toolPairId: row.tool_pair_id,
        confirmedAt: row.confirmed_at,
        ...(row.message_created_at ? { messageCreatedAt: row.message_created_at } : {}),
        actorKind: row.actor_kind,
        actorId: row.actor_id,
        actor: parseJsonRecordOrNull(row.actor_snapshot_json),
        expertExecutionId: row.expert_execution_id,
        content: boundedProjection(
          row.content_preview,
          row.content_bytes,
          this.contentHandle({
            kind: 'model_content',
            conversationId,
            identity: String(row.sequence),
            turnId: row.turn_id,
            revision: row.confirmed_at,
            totalCharacters: row.content_characters,
            totalBytes: row.content_bytes,
          }),
          false,
        ),
        toolResult: row.tool_pair_id ? (toolResults.get(row.tool_pair_id) ?? null) : null,
        ...(routeSwitch ? { routeSwitch } : {}),
        transcript: this.requiredTranscriptEnvelope({
          conversationId,
          sourceDomain: 'model_history',
          sourceScope: row.segment_id,
          sourceId: row.id,
          facet: row.tool_pair_id ? 'tool_activity' : row.reasoning_summary === 1 ? 'reasoning_block' : 'body',
        }),
      };
    });
  }

  /** 缺少位置身份说明写入链路未接入，不能再以时间戳静默猜测顺序。 */
  private requiredTranscriptEnvelope(input: { conversationId: string; sourceDomain: string; sourceScope: string; sourceId: string; facet: string }): ConversationTranscriptEnvelope {
    const envelope = this.transcript.envelopeForSource(input);
    if (!envelope) throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_CHANGED', '会话显示位置尚未覆盖当前条目，请稍后重试。', 409);
    return envelope;
  }

  /** 旧提交只保存答案身份；按原消息身份补齐题目，不依赖当前历史页或改写旧数据。 */
  private questionAnswer(conversationId: string, answerJson: string): AsyncQuestionAnswer {
    /** 新提交已由服务端保存核对过的原题。 */
    const answer = JSON.parse(answerJson) as AsyncQuestionAnswer;
    if (answer.questions?.length) return answer;
    /** 原题必须同时属于同一会话、Provider 轮次和消息。 */
    const source = this.db.get<{ metadata_json: string }>(
      `SELECT metadata_json FROM conversation_messages
        WHERE conversation_id = ? AND provider_turn_id = ? AND provider_item_id = ?
          AND role = 'assistant' AND json_valid(metadata_json)
        LIMIT 1`,
      [conversationId, answer.providerTurnId, answer.providerItemId],
    );
    /** 缺失权威原题时保留已有答案，不从正文拆分或猜测题目。 */
    const questions = source ? asyncMessageQuestions(parseJsonRecordOrNull(source.metadata_json) ?? {}) : [];
    return { ...answer, ...(questions.length ? { questions } : {}) };
  }

  /** 按问题、轮次和会话关联最新提交；终态身份保留给重答，不扫描正文猜测关联。 */
  private questionResponse(conversationId: string, providerItemId: string, turnId: string): AsyncQuestionResponse | undefined {
    const row = this.db.get<{ submission_id: string; status: string; answer: string }>(
      `SELECT submission.id AS submission_id, submission.status, json_extract(submission.input_json, '$.questionAnswer') AS answer
         FROM conversation_submissions AS submission
        WHERE submission.conversation_id = ? AND json_valid(submission.input_json)
          AND json_extract(submission.input_json, '$.questionAnswer.providerItemId') = ?
          AND json_extract(submission.input_json, '$.questionAnswer.providerTurnId') = (SELECT provider_turn_id FROM conversation_turns WHERE id = ?)
        ORDER BY submission.created_at DESC LIMIT 1`,
      [conversationId, providerItemId, turnId],
    );
    return row ? { submissionId: row.submission_id, status: row.status, answer: JSON.parse(row.answer) as AsyncQuestionAnswer } : undefined;
  }

  private throughEventSeq(conversationId: string): number {
    const stream = this.db.get<{ latest_sequence: number }>(`SELECT latest_sequence FROM conversation_sync_event_streams WHERE conversation_id = ? AND is_current = 1`, [conversationId]);
    return stream?.latest_sequence ?? 0;
  }

  private requireTurn(conversationId: string, turnIdValue: string): string {
    const turnId = this.resolveTurnId(conversationId, turnIdValue);
    if (!turnId) throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_TURN_NOT_FOUND', '轮次不存在或不属于当前会话。', 404);
    return turnId;
  }

  private contentHandle(payload: Omit<ContentHandlePayload, 'version' | 'type'>): string {
    return encodeCursor({ version: 2, type: 'content', ...payload });
  }

  private toolResultsByPair(conversationId: string, candidates: Array<string | null>): Map<string, ConversationToolResultDescriptor> {
    const pairIds = [...new Set(candidates.filter((value): value is string => Boolean(value)))];
    if (pairIds.length === 0) return new Map();
    const placeholders = pairIds.map(() => '?').join(', ');
    const rows = this.db.select<{
      tool_pair_id: string;
      handle: string;
      sha256: string;
      byte_length: number;
      mime_type: string;
      projection_preview: string;
      projection_bytes: number;
    }>(
      `SELECT tool_pair_id, handle, sha256, byte_length, mime_type,
              substr(projection_json, 1, ?) AS projection_preview,
              length(CAST(projection_json AS BLOB)) AS projection_bytes
         FROM conversation_tool_results
        WHERE conversation_id = ? AND tool_pair_id IN (${placeholders})`,
      [previewCharacterLimit, conversationId, ...pairIds],
    );
    return new Map(
      rows.map((row) => {
        const projection = redactSensitivePreview(row.projection_preview);
        return [
          row.tool_pair_id,
          {
            handle: row.handle,
            sha256: row.sha256,
            byteLength: row.byte_length,
            mimeType: row.mime_type,
            projection: projection.text,
            projectionTruncated: row.projection_bytes > Buffer.byteLength(row.projection_preview, 'utf8'),
            redacted: projection.redacted,
          },
        ];
      }),
    );
  }

  /** 内容范围在数据库读取前收紧，非对话句柄不进入其他正文分支。 */
  private readContentSlice(
    payload: ContentHandlePayload | ReasoningTextHandle,
    offset: number,
    byteLimit: number,
    dialogueOnly = false,
  ): { content_slice: string; total_characters: number; total_bytes: number; revision: string; transitioning: number } | undefined {
    if (dialogueOnly && payload.kind !== 'model_content') return undefined;
    const sliceStart = offset + 1;
    const sliceCharacters = byteLimit + 1;
    if (payload.kind === 'reasoning_text') {
      return this.db.get(
        `SELECT substr(body, ?, ?) AS content_slice, length(body) AS total_characters, length(CAST(body AS BLOB)) AS total_bytes, '' AS revision, 0 AS transitioning
           FROM (SELECT ${acpReasoningTextSql} AS body FROM conversation_process_items WHERE conversation_id = ? AND turn_id = ? AND id = ?)
          WHERE typeof(body) = 'text'`,
        [sliceStart, sliceCharacters, payload.conversationId, payload.turnId, payload.identity],
      );
    }
    if (payload.kind === 'timeline_payload') {
      return this.db.get(
        `SELECT substr(payload_json, ?, ?) AS content_slice,
                length(payload_json) AS total_characters,
                length(CAST(payload_json AS BLOB)) AS total_bytes,
                occurred_at AS revision,
                0 AS transitioning
           FROM conversation_timeline_events
          WHERE conversation_id = ? AND sequence = ?`,
        [sliceStart, sliceCharacters, payload.conversationId, numericIdentity(payload.identity)],
      );
    }
    if (payload.kind === 'model_content') {
      return this.db.get(
        `SELECT substr(${modelHistoryVisibleContentSql}, ?, ?)         AS content_slice,
                  length(${modelHistoryVisibleContentSql})               AS total_characters,
                  length(CAST(${modelHistoryVisibleContentSql} AS BLOB)) AS total_bytes,
                confirmed_at AS revision,
                0 AS transitioning
           FROM conversation_model_history
          WHERE conversation_id = ? AND sequence = ? AND ${modelHistoryVisibleInTranscriptSql}${dialogueOnly ? ` AND ${modelHistoryDialogueSql}` : ''}`,
        [sliceStart, sliceCharacters, payload.conversationId, numericIdentity(payload.identity)],
      );
    }
    if (payload.kind === 'process_detail') {
      return this.db.get(
        `SELECT substr(detail_json, ?, ?) AS content_slice,
                length(detail_json) AS total_characters,
                length(CAST(detail_json AS BLOB)) AS total_bytes,
                status || ':' || COALESCE(completed_at, '') AS revision,
                CASE WHEN status = 'in_progress'
                      AND EXISTS (SELECT 1 FROM conversation_turns WHERE conversation_id = conversation_process_items.conversation_id AND id = conversation_process_items.turn_id AND status NOT IN ('completed', 'interrupted', 'failed'))
                     THEN 1 ELSE 0 END AS transitioning
           FROM conversation_process_items
          WHERE conversation_id = ? AND turn_id = ? AND process_sequence = ?`,
        [sliceStart, sliceCharacters, payload.conversationId, payload.turnId, numericIdentity(payload.identity)],
      );
    }
    const changeFile = this.db.get<{
      unified_diff: string;
      unified_diff_artifact_ref_json: string | null;
      total_characters: number;
      total_bytes: number;
      revision: string;
      transitioning: number;
    }>(
      `SELECT change_file.unified_diff,
              change_file.unified_diff_artifact_ref_json,
              COALESCE(NULLIF(change_file.unified_diff_character_length, 0), length(change_file.unified_diff)) AS total_characters,
              COALESCE(NULLIF(change_file.unified_diff_byte_length, 0), length(CAST(change_file.unified_diff AS BLOB))) AS total_bytes,
              change_set.state || ':' || change_set.updated_at || ':' || change_file.updated_at AS revision,
              CASE WHEN change_set.state IN ('capturing', 'undoing', 'reapplying') THEN 1 ELSE 0 END AS transitioning
         FROM turn_change_files AS change_file
         JOIN turn_change_sets AS change_set ON change_set.id = change_file.change_set_id
        WHERE change_file.id = ? AND change_set.conversation_id = ? AND change_set.turn_id = ?`,
      [payload.identity, payload.conversationId, payload.turnId],
    );
    if (!changeFile) return undefined;
    const artifactRef = parseSnapshotArtifactRef(changeFile.unified_diff_artifact_ref_json);
    const content = artifactRef ? this.readChangeFileArtifact(artifactRef, payload.identity) : changeFile.unified_diff;
    return {
      content_slice: Array.from(content)
        .slice(offset, offset + sliceCharacters)
        .join(''),
      total_characters: changeFile.total_characters,
      total_bytes: changeFile.total_bytes,
      revision: changeFile.revision,
      transitioning: changeFile.transitioning,
    };
  }

  private readChangeFileArtifact(ref: ArtifactRef, changeFileId: string): string {
    if (!this.artifactStore) throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_NOT_FOUND', 'diff ArtifactRef 存储未接入。', 404);
    if (ref.owner.kind !== 'turn_change_file_diff' || ref.owner.id !== changeFileId) {
      throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_NOT_FOUND', 'diff ArtifactRef owner 与内容句柄不匹配。', 404);
    }
    const { bytes } = this.artifactStore.readAuthorizedSync({
      sha256: ref.sha256,
      owner: { kind: ref.owner.kind, id: ref.owner.id },
      maximumContentBytes: Math.max(1, ref.contentByteLength),
    });
    return Buffer.from(bytes).toString('utf8');
  }
}

interface SequencePageContext {
  /** 游标冻结读取方向，分页期间不改变时间线顺序。 */
  direction?: 'forward' | 'tail';
  conversationId: string;
  kind: SequenceCursorPayload['kind'];
  scope: string;
  afterSequence: number;
  throughSequence: number;
  throughEventSeq: number;
  /** 页面全部条目所属的持久位置代次。 */
  orderEpoch: number;
  entryLimit: number;
  byteLimit: number;
}

/** 轮次摘要只读取有界诊断字段，避免加载完整 Provider 报文。 */
function turnSummarySelectSql(): string {
  /** 仅在合法 JSON 内选择官方错误对象；两种已存储结构共用有界字段读取。 */
  const providerErrorJson = "CASE WHEN json_valid(error_json) THEN CASE WHEN json_type(error_json, '$.providerError') = 'object' THEN json_extract(error_json, '$.providerError') ELSE error_json END ELSE NULL END";
  return `SELECT id, provider_turn_id, client_submission_id, status,
                 CASE WHEN error_json IS NULL THEN 0 ELSE 1 END AS has_error,
                 CASE
                   WHEN json_valid(error_json) THEN
                     CASE
                       WHEN json_type(error_json, '$.code') = 'text'
                         THEN substr(json_extract(error_json, '$.code'), 1, 120)
                       ELSE NULL
                     END
                   ELSE NULL
                 END AS error_code,
                 CASE
                   WHEN json_valid(error_json) THEN
                     CASE
                       WHEN json_type(error_json, '$.message') = 'text'
                         THEN substr(json_extract(error_json, '$.message'), 1, 1000)
                       WHEN json_type(error_json, '$.providerError.message') = 'text'
                         THEN substr(json_extract(error_json, '$.providerError.message'), 1, 1000)
                       WHEN json_type(error_json, '$') = 'text'
                         THEN substr(json_extract(error_json, '$'), 1, 1000)
                       ELSE NULL
                     END
                   WHEN error_json IS NOT NULL THEN substr(error_json, 1, 1000)
                   ELSE NULL
                 END AS error_message,
                 CASE
                   WHEN json_valid(error_json) THEN
                     CASE
                       WHEN json_type(error_json, '$.providerStatus') = 'text'
                         THEN substr(json_extract(error_json, '$.providerStatus'), 1, 120)
                       ELSE NULL
                     END
                   ELSE NULL
                 END AS error_provider_status,
                 CASE
                   WHEN json_valid(error_json) THEN
                     CASE
                       WHEN json_type(${providerErrorJson}, '$.codexErrorInfo') = 'text'
                         THEN substr(json_extract(${providerErrorJson}, '$.codexErrorInfo'), 1, 120)
                       WHEN json_type(${providerErrorJson}, '$.codexErrorInfo') = 'object'
                         THEN (SELECT substr(key, 1, 120) FROM json_each(json_extract(${providerErrorJson}, '$.codexErrorInfo')) LIMIT 1)
                       ELSE NULL
                     END
                   ELSE NULL
                 END AS error_provider_info,
                 CASE
                   WHEN json_valid(error_json)
                    AND json_type(${providerErrorJson}, '$.codexErrorInfo') = 'object'
                     THEN (SELECT CASE
                       WHEN json_type(value, '$.httpStatusCode') = 'integer'
                         THEN json_extract(value, '$.httpStatusCode')
                       ELSE NULL
                     END FROM json_each(json_extract(${providerErrorJson}, '$.codexErrorInfo')) LIMIT 1)
                   ELSE NULL
                 END AS error_provider_http_status,
                 CASE
                   WHEN json_valid(error_json) THEN
                     CASE
                       WHEN json_type(${providerErrorJson}, '$.additionalDetails') = 'text'
                         THEN substr(json_extract(${providerErrorJson}, '$.additionalDetails'), 1, 1000)
                       ELSE NULL
                     END
                   ELSE NULL
                 END AS error_additional_details,
                 CASE WHEN json_valid(error_json) THEN
                   CASE WHEN json_type(error_json, '$.cause') = 'object'
                     THEN substr(json_extract(error_json, '$.cause'), 1, 8000) ELSE NULL END
                   ELSE NULL END AS error_cause_json,
                 CASE WHEN EXISTS (
                   SELECT 1
                     FROM conversation_provider_item_states AS projected_plan
                    WHERE projected_plan.turn_id = conversation_turns.id
                      AND projected_plan.item_type = 'plan'
                      AND projected_plan.status = 'completed'
                      AND trim(projected_plan.text_projection) <> ''
                 ) OR (plan_json IS NOT NULL AND EXISTS (
                   SELECT 1
                     FROM conversation_submissions AS plan_submission
                    WHERE plan_submission.id = conversation_turns.client_submission_id
                      AND json_valid(plan_submission.input_json)
                      AND json_extract(plan_submission.input_json, '$.context.workMode') = 'plan'
                 )) THEN 1 ELSE 0 END AS has_plan,
                 plan_json,
                 (SELECT projected_plan.text_projection
                    FROM conversation_provider_item_states AS projected_plan
                   WHERE projected_plan.turn_id = conversation_turns.id
                     AND projected_plan.item_type = 'plan'
                     AND projected_plan.status = 'completed'
                     AND trim(projected_plan.text_projection) <> ''
                   ORDER BY projected_plan.updated_at DESC, projected_plan.id DESC
                   LIMIT 1) AS legacy_plan_text,
                 started_at, completed_at, created_at, updated_at, agent_kind`;
}

/** 把持久化轮次中的官方错误字段还原到统一的脱敏失败投影。 */
function turnFailure(row: TurnRow): ConversationSnapshotV2TurnFailure | null {
  if (row.has_error !== 1) return null;
  return projectConversationTurnFailure({
    code: row.error_code,
    message: row.error_message,
    providerStatus: row.error_provider_status,
    cause: parseJsonRecordOrNull(row.error_cause_json),
    providerError: {
      codexErrorInfo: row.error_provider_info,
      httpStatusCode: row.error_provider_http_status,
      additionalDetails: row.error_additional_details,
    },
  });
}

/** Codex 明确表示外部服务暂不可继续的错误身份；这类失败只阻塞后续执行，不改写本轮失败事实。 */
const providerBlockingErrorCodes = new Set([
  'unauthorized',
  'invalid_api_key',
  'authentication_error',
  'usageLimitExceeded',
  'insufficient_quota',
  'quota_exceeded',
  'billing_hard_limit_reached',
  'rateLimitExceeded',
  'rate_limit_exceeded',
  'rate_limit_error',
  'tooManyRequests',
  'model_not_found',
  'modelUnavailable',
  'serverOverloaded',
  'internalServerError',
  'httpConnectionFailed',
  'responseStreamConnectionFailed',
  'responseStreamDisconnected',
  'responseTooManyFailedAttempts',
]);

/** 结构化 Provider 错误的内部判别结果，不进入公共协议。 */
interface ProviderFailureIdentity {
  code: string | null;
  httpStatusCode: number | null;
  structured: boolean;
}

/** 从字符串或对象形式的官方错误中读取判别字段与 HTTP 状态。 */
function providerFailureIdentity(failure: Record<string, unknown>, providerError: Record<string, unknown>, rawMessage: string): ProviderFailureIdentity {
  const codexErrorInfo = providerError.codexErrorInfo;
  let code: string | null = null;
  let httpStatusCode = boundedHttpStatusCode(providerError.httpStatusCode);
  let structured = false;
  if (typeof codexErrorInfo === 'string') {
    structured = true;
    code = boundedFailureIdentity(codexErrorInfo);
  } else if (isRecord(codexErrorInfo)) {
    structured = true;
    const entry = Object.entries(codexErrorInfo)[0];
    if (entry) {
      code = boundedFailureIdentity(entry[0]);
      if (isRecord(entry[1])) httpStatusCode = boundedHttpStatusCode(entry[1].httpStatusCode) ?? httpStatusCode;
    }
  }
  if (!code && isRecord(failure.cause)) {
    code = boundedFailureIdentity(typeof failure.cause.code === 'string' ? failure.cause.code : null);
    structured = code !== null;
  }
  /** 历史 Codex 只上报 other 时，用官方稳定断流文案恢复原有安全语义。 */
  if ((!code || code === 'other') && /stream disconnected before completion/iu.test(rawMessage)) code = 'responseStreamDisconnected';
  return { code, httpStatusCode, structured };
}

/** 只接受有效 HTTP 状态码，避免任意 Provider 数据进入错误详情。 */
function boundedHttpStatusCode(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
}

/** 判断官方结构化错误是否要求暂停会话与阻塞上层工作，禁止据此自动重发。 */
export function isProviderBlockingTurnFailure(value: unknown): boolean {
  const failure = isRecord(value) ? value : {};
  const providerError = isRecord(failure.providerError) ? failure.providerError : failure;
  const rawMessage = (typeof failure.message === 'string' && failure.message.trim() ? failure.message : null) ?? (typeof providerError.message === 'string' && providerError.message.trim() ? providerError.message : null) ?? '';
  const identity = providerFailureIdentity(failure, providerError, rawMessage);
  return Boolean(
    (identity.code && providerBlockingErrorCodes.has(identity.code)) ||
    identity.httpStatusCode === 401 ||
    identity.httpStatusCode === 403 ||
    identity.httpStatusCode === 429 ||
    (identity.httpStatusCode !== null && identity.httpStatusCode >= 500),
  );
}

/** 实时事件与 Snapshot V2 共用同一个有界脱敏投影，未经脱敏的 Provider 错误不进入客户端协议。 */
export function projectConversationTurnFailure(value: unknown): ConversationSnapshotV2TurnFailure {
  const failure = isRecord(value) ? value : {};
  const providerError = isRecord(failure.providerError) ? failure.providerError : failure;
  const rawMessage =
    (typeof failure.message === 'string' && failure.message.trim() ? failure.message : null) ??
    (typeof providerError.message === 'string' && providerError.message.trim() ? providerError.message : null) ??
    '智能体运行内核没有提供更具体的失败原因。';
  const message = sanitizeTurnFailureText(rawMessage);
  const providerIdentity = providerFailureIdentity(failure, providerError, rawMessage);
  const providerInfo = providerIdentity.code;
  /** 新事件只按官方字段识别容量错误；没有结构化字段的历史记录保留原兼容判断。 */
  const capacity = providerInfo === 'serverOverloaded' || (!providerIdentity.structured && /selected model is at capacity/iu.test(message));
  const detail = typeof providerError.additionalDetails === 'string' ? sanitizeTurnFailureText(providerError.additionalDetails) : '';
  const diagnosticDetails = [providerIdentity.httpStatusCode ? `HTTP 状态：${providerIdentity.httpStatusCode}` : '', detail && detail !== message ? detail : ''].filter(Boolean);
  return {
    ...(isRecord(failure.cause) && Object.keys(failure.cause).length > 0
      ? { cause: userFacingErrorCause(failure.cause) }
      : providerInfo
        ? { cause: userFacingErrorCause({ code: providerInfo, message, ...(diagnosticDetails.length > 0 ? { details: diagnosticDetails.join('\n') } : {}) }) }
        : {}),
    category: classifyTurnFailure(providerInfo ?? boundedFailureIdentity(typeof failure.code === 'string' ? failure.code : null), providerIdentity.httpStatusCode, message, !providerIdentity.structured),
    code: capacity ? 'ZEUS_CODEX_MODEL_AT_CAPACITY' : boundedFailureIdentity(typeof failure.code === 'string' ? failure.code : null),
    message,
    providerStatus: boundedFailureIdentity(typeof failure.providerStatus === 'string' ? failure.providerStatus : null),
    additionalDetails: diagnosticDetails,
  };
}

/** Snapshot V2 只返回有界脱敏文本；原始 Provider 错误继续留在本机 SQLite 用于诊断。 */
function sanitizeTurnFailureText(value: string): string {
  const withoutStack = value
    .split(/\r?\n/u)
    .filter((line) => !/^\s*at\s+/u.test(line))
    .join(' ');
  return redactSensitivePreview(withoutStack)
    .text.replace(/file:\/\/\/Users\/[^\s,;:'"<>]+/giu, '[本机路径]')
    .replace(/\/Users\/[^\s,;:'"<>]+/gu, '[本机路径]')
    .replace(/[A-Za-z]:\\[^\s,;:'"<>]+/gu, '[本机路径]')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 1000);
}

function boundedFailureIdentity(value: string | null): string | null {
  const candidate = value?.trim();
  return candidate && /^[A-Za-z0-9_.:-]{1,120}$/u.test(candidate) ? candidate : null;
}

/** 优先按官方结构化字段分类，仅在字段缺失的历史记录上使用文案兼容规则。 */
function classifyTurnFailure(code: string | null, httpStatusCode: number | null, message: string, allowLegacyMessageFallback: boolean): ConversationSnapshotV2TurnFailure['category'] {
  if (code === 'unauthorized' || code === 'invalid_api_key' || code === 'authentication_error' || httpStatusCode === 401 || httpStatusCode === 403) return 'authentication';
  if (
    code === 'usageLimitExceeded' ||
    code === 'insufficient_quota' ||
    code === 'quota_exceeded' ||
    code === 'billing_hard_limit_reached' ||
    code === 'rateLimitExceeded' ||
    code === 'rate_limit_exceeded' ||
    code === 'rate_limit_error' ||
    code === 'tooManyRequests' ||
    code === 'serverOverloaded' ||
    httpStatusCode === 429
  )
    return 'rate_limit';
  if (
    code === 'ZEUS_SESSION_CONNECTION_RETRIES_EXHAUSTED' ||
    code === 'ZEUS_MODEL_RESPONSE_TIMEOUT' ||
    code === 'ZEUS_MODEL_RESPONSE_RETRYING' ||
    code === 'ZEUS_MODEL_RESPONSE_FAILED' ||
    code === 'httpConnectionFailed' ||
    code === 'responseStreamConnectionFailed' ||
    code === 'responseStreamDisconnected' ||
    code === 'responseTooManyFailedAttempts' ||
    code === 'internalServerError' ||
    (httpStatusCode !== null && httpStatusCode >= 500)
  )
    return 'network';
  if (code === 'sandboxError' || code === 'permission_denied' || code === 'permission_error') return 'permission';
  if (code === 'badRequest' || code === 'model_not_found' || code === 'modelUnavailable' || httpStatusCode === 400) return 'configuration';
  if (!allowLegacyMessageFallback) return 'unknown';
  if (/\b(?:401|403)\b|auth(?:entication|orization)?|unauthori[sz]ed|api[-_ ]?key|登录|鉴权/iu.test(message)) return 'authentication';
  if (/\b429\b|rate[-_ ]?limit|too many requests|quota|capacity|overloaded|限流|配额|容量/iu.test(message)) return 'rate_limit';
  if (/network|failed to fetch|connection|disconnected|socket|timed?\s*out|timeout|dns|网络|连接|超时/iu.test(message)) return 'network';
  if (/permission denied|sandbox|not allowed|forbidden|权限|沙箱/iu.test(message)) return 'permission';
  if (/\b400\b|invalid|unsupported|unknown model|model not found|reasoning_effort|参数|模型.*(?:不存在|不支持)/iu.test(message)) return 'configuration';
  return 'unknown';
}

/**
 * PLAN 正文可能来自 Provider 正式计划投影，而不一定收到 turn/plan/updated。
 * 普通 update_plan 历史只存在于 turn.plan_json/旧统一条目，不能据此升级为 PLAN 计划书。
 */
function legacyTurnPlan(text: string | null): ConversationSnapshotV2TurnPlan | null {
  const explanation = text?.trim();
  return explanation ? { explanation, steps: [] } : null;
}

function boundedProjection(previewValue: string, byteLength: number, contentHandle: string | null, refreshRequired: boolean): BoundedContentProjection {
  const redacted = redactSensitivePreview(previewValue);
  return {
    preview: redacted.text,
    byteLength,
    truncated: byteLength > Buffer.byteLength(previewValue, 'utf8'),
    redacted: redacted.redacted,
    contentHandle,
    refreshRequired,
  };
}

function activeItemProjection(previewValue: string, byteLength: number, sourceTruncated: boolean): BoundedContentProjection {
  const projection = boundedProjection(previewValue, byteLength, null, true);
  return sourceTruncated && !projection.truncated ? { ...projection, truncated: true } : projection;
}

/** 共用条数、字节和游标边界，读取方向不改变每页的显示顺序。 */
function buildSequencePage<T extends { sequence: number }>(context: SequencePageContext, candidates: T[]): ConversationSnapshotV2Page<T> {
  /** 先按读取方向裁定字节预算和游标，再恢复用户看到的正序。 */
  const page = buildCompositePage({
    conversationId: context.conversationId,
    kind: context.kind,
    throughEventSeq: context.throughEventSeq,
    throughSequence: context.throughSequence,
    orderEpoch: context.orderEpoch,
    limits: { entryLimit: context.entryLimit, byteLimit: context.byteLimit },
    candidates,
    cursorFor: (item) =>
      encodeCursor({
        version: 2,
        type: 'sequence',
        ...(context.direction === 'tail' ? { direction: 'tail' as const } : {}),
        kind: context.kind,
        conversationId: context.conversationId,
        scope: context.scope,
        afterSequence: item.sequence,
        throughSequence: context.throughSequence,
        throughEventSeq: context.throughEventSeq,
      }),
  });
  return context.direction === 'tail' ? { ...page, items: [...page.items].reverse() } : page;
}

function buildReverseSequencePage(input: {
  conversationId: string;
  throughSequence: number;
  throughEventSeq: number;
  orderEpoch: number;
  limits: { entryLimit: number; byteLimit: number };
  /** SQL 已按 sequence DESC 返回；响应会恢复为正序。 */
  candidates: ConversationModelHistoryPageItem[];
}): ConversationSnapshotV2Page<ConversationModelHistoryPageItem> {
  const selected = input.candidates.slice(0, input.limits.entryLimit);
  let response: ConversationSnapshotV2Page<ConversationModelHistoryPageItem>;
  do {
    const hasMore = input.candidates.length > selected.length;
    const oldest = selected[selected.length - 1];
    const nextCursor =
      hasMore && oldest
        ? encodeCursor({
            version: 2,
            type: 'reverse_sequence',
            kind: 'model_history',
            conversationId: input.conversationId,
            beforeSequence: oldest.sequence,
            throughSequence: input.throughSequence,
            throughEventSeq: input.throughEventSeq,
          })
        : null;
    response = stableResponseBytes({
      schemaVersion: 2,
      structureGeneration: conversationSnapshotV2StructureGeneration,
      conversationId: input.conversationId,
      kind: 'model_history',
      throughEventSeq: input.throughEventSeq,
      throughSequence: input.throughSequence,
      orderEpoch: input.orderEpoch,
      items: [...selected].reverse(),
      hasMore,
      nextCursor,
      limits: {
        entryLimit: input.limits.entryLimit,
        byteLimit: input.limits.byteLimit,
        returnedItems: selected.length,
        responseBytes: 0,
      },
    });
    if (response.limits.responseBytes <= input.limits.byteLimit) return response;
    selected.pop();
  } while (selected.length > 0);
  if (input.candidates.length === 0) return response!;
  throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_BYTE_BUDGET_EXHAUSTED', '单条摘要超过分页响应字节预算。', 413);
}

function buildCompositePage<T>(input: {
  conversationId: string;
  kind: ConversationPageKind;
  throughEventSeq: number;
  throughSequence: number;
  orderEpoch: number;
  limits: { entryLimit: number; byteLimit: number };
  candidates: T[];
  cursorFor: (item: T) => string;
}): ConversationSnapshotV2Page<T> {
  const selected = input.candidates.slice(0, input.limits.entryLimit);
  let response: ConversationSnapshotV2Page<T>;
  do {
    const hasMore = input.candidates.length > selected.length;
    const nextCursor = hasMore && selected.length > 0 ? input.cursorFor(selected[selected.length - 1]!) : null;
    response = stableResponseBytes({
      schemaVersion: 2,
      structureGeneration: conversationSnapshotV2StructureGeneration,
      conversationId: input.conversationId,
      kind: input.kind,
      throughEventSeq: input.throughEventSeq,
      throughSequence: input.throughSequence,
      orderEpoch: input.orderEpoch,
      items: [...selected],
      hasMore,
      nextCursor,
      limits: {
        entryLimit: input.limits.entryLimit,
        byteLimit: input.limits.byteLimit,
        returnedItems: selected.length,
        responseBytes: 0,
      },
    });
    if (response.limits.responseBytes <= input.limits.byteLimit) return response;
    selected.pop();
  } while (selected.length > 0);
  if (input.candidates.length === 0) return response!;
  throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_BYTE_BUDGET_EXHAUSTED', '单条摘要超过分页响应字节预算。', 413);
}

function emptyPage<T>(conversationId: string, kind: ConversationPageKind, throughEventSeq: number, orderEpoch: number, limits: { entryLimit: number; byteLimit: number }): ConversationSnapshotV2Page<T> {
  return stableResponseBytes({
    schemaVersion: 2,
    structureGeneration: conversationSnapshotV2StructureGeneration,
    conversationId,
    kind,
    throughEventSeq,
    throughSequence: 0,
    orderEpoch,
    items: [],
    hasMore: false,
    nextCursor: null,
    limits: { ...limits, returnedItems: 0, responseBytes: 0 },
  });
}

function finalizeBoundedResponse<T extends { limits: { responseBytes: number } }>(value: T, byteLimit: number, message: string): T {
  const response = stableResponseBytes(value);
  if (response.limits.responseBytes > byteLimit) throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_BYTE_BUDGET_EXHAUSTED', message, 413);
  return response;
}

function stableResponseBytes<T extends { limits: { responseBytes: number } }>(value: T): T {
  let response = value;
  for (let index = 0; index < 8; index += 1) {
    const measured = Buffer.byteLength(JSON.stringify(response), 'utf8');
    if (measured === response.limits.responseBytes) return response;
    response = { ...response, limits: { ...response.limits, responseBytes: measured } };
  }
  return response;
}

function normalizePageLimits(entryLimitValue: number | undefined, byteLimitValue: number | undefined): { entryLimit: number; byteLimit: number } {
  return {
    entryLimit: boundedInteger(entryLimitValue ?? conversationSnapshotV2Limits.page.defaultEntryLimit, 'entryLimit', 1, conversationSnapshotV2Limits.page.maximumEntryLimit),
    byteLimit: boundedInteger(byteLimitValue ?? conversationSnapshotV2Limits.page.defaultByteLimit, 'byteLimit', conversationSnapshotV2Limits.page.minimumByteLimit, conversationSnapshotV2Limits.page.maximumByteLimit),
  };
}

function boundedInteger(value: number, name: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_ARGUMENT', `${name} 必须是 ${minimum} 到 ${maximum} 之间的安全整数。`, 400);
  }
  return value;
}

function requiredIdentity(value: string, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 1_024) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_ARGUMENT', `${name} 必须是非空且长度受控的字符串。`, 400);
  }
  return value;
}

function processKind(value: string): ConversationProcessKind {
  if (['reasoning', 'tool', 'command', 'retry', 'context_compaction', 'context_update', 'waiting', 'warning'].includes(value)) return value as ConversationProcessKind;
  throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_ARGUMENT', '过程类型无效。', 400);
}

function numericIdentity(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || String(parsed) !== value) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_CURSOR', '正文句柄中的序号无效。', 400);
  }
  return parsed;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(value: string): CursorPayload {
  if (typeof value !== 'string' || !value || value.length > maximumCursorLength || !/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_CURSOR', '分页游标格式无效。', 400);
  }
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (!isRecord(parsed) || parsed.version !== 2 || typeof parsed.type !== 'string') throw new Error('invalid cursor envelope');
    return parsed as unknown as CursorPayload;
  } catch {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_CURSOR', '分页游标无法解析。', 400);
  }
}

/** 会话、轮次、集合与方向均经过校验后才能继续同一冻结范围。 */
function requireSequenceCursor(payload: CursorPayload, conversationId: string, kind: SequenceCursorPayload['kind'], scope: string): SequenceCursorPayload {
  if (
    (payload.type === 'sequence' && payload.direction !== undefined && payload.direction !== 'forward' && payload.direction !== 'tail') ||
    payload.type !== 'sequence' ||
    payload.kind !== kind ||
    payload.conversationId !== conversationId ||
    payload.scope !== scope ||
    !validNonNegativeSequence(payload.afterSequence) ||
    !validNonNegativeSequence(payload.throughSequence) ||
    !validNonNegativeSequence(payload.throughEventSeq) ||
    payload.afterSequence > payload.throughSequence
  ) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_CURSOR', '分页游标与当前会话、集合或读取上界不匹配。', 400);
  }
  return payload;
}

function requireReverseSequenceCursor(payload: CursorPayload, conversationId: string): ReverseSequenceCursorPayload {
  if (
    payload.type !== 'reverse_sequence' ||
    payload.kind !== 'model_history' ||
    payload.conversationId !== conversationId ||
    !validNonNegativeSequence(payload.beforeSequence) ||
    payload.beforeSequence === 0 ||
    !validNonNegativeSequence(payload.throughSequence) ||
    !validNonNegativeSequence(payload.throughEventSeq) ||
    payload.beforeSequence > payload.throughSequence + 1
  ) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_CURSOR', '尾部历史游标与当前会话或读取上界不匹配。', 400);
  }
  return payload;
}

function requireResourceCursor(payload: CursorPayload, conversationId: string): ResourceCursorPayload {
  if (
    payload.type !== 'resource' ||
    payload.kind !== 'resources' ||
    payload.conversationId !== conversationId ||
    (payload.direction !== undefined && payload.direction !== 'forward' && payload.direction !== 'tail') ||
    !validResourceKey(payload.after) ||
    !validResourceKey(payload.through) ||
    !validNonNegativeSequence(payload.throughEventSeq) ||
    compareResourceOrderKey(payload.after, payload.through) > 0
  ) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_CURSOR', '资源分页游标与当前会话不匹配。', 400);
  }
  return payload;
}

function requireChangeFileCursor(payload: CursorPayload, conversationId: string, scope: string): ChangeFileCursorPayload {
  if (
    payload.type !== 'change_file' ||
    payload.kind !== 'change_files' ||
    payload.conversationId !== conversationId ||
    payload.scope !== scope ||
    !validChangeFileKey(payload.after) ||
    !validChangeFileKey(payload.through) ||
    !validNonNegativeSequence(payload.throughEventSeq) ||
    compareChangeFileOrderKey(payload.after, payload.through) > 0
  ) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_CURSOR', '变更文件分页游标与当前会话或变更集不匹配。', 400);
  }
  return payload;
}

function requireContentHandle(payload: CursorPayload, conversationId: string): ContentHandlePayload | ReasoningTextHandle {
  if (payload.type === 'content' && payload.kind === 'reasoning_text') {
    if (payload.conversationId === conversationId && typeof payload.identity === 'string' && payload.identity && typeof payload.turnId === 'string' && payload.turnId) return payload;
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_CURSOR', '正文句柄与当前会话不匹配。', 400);
  }
  if (
    payload.type !== 'content' ||
    payload.conversationId !== conversationId ||
    !['timeline_payload', 'model_content', 'process_detail', 'change_file_diff'].includes(payload.kind) ||
    typeof payload.identity !== 'string' ||
    !payload.identity ||
    (payload.turnId !== null && typeof payload.turnId !== 'string') ||
    typeof payload.revision !== 'string' ||
    !validNonNegativeSequence(payload.totalCharacters) ||
    !validNonNegativeSequence(payload.totalBytes)
  ) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_INVALID_CURSOR', '正文句柄与当前会话不匹配。', 400);
  }
  return payload;
}

function parseSnapshotArtifactRef(value: string | null): ArtifactRef | null {
  if (!value) return null;
  let parsed: Partial<ArtifactRef>;
  try {
    parsed = JSON.parse(value) as Partial<ArtifactRef>;
  } catch {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_NOT_FOUND', 'diff ArtifactRef 无法解析。', 404);
  }
  if (
    parsed.storageGeneration !== artifactStoreGeneration ||
    typeof parsed.sha256 !== 'string' ||
    typeof parsed.contentSha256 !== 'string' ||
    typeof parsed.byteLength !== 'number' ||
    typeof parsed.contentByteLength !== 'number' ||
    typeof parsed.mimeType !== 'string' ||
    (parsed.encoding !== 'identity' && parsed.encoding !== 'gzip-v1') ||
    typeof parsed.generationId !== 'string' ||
    typeof parsed.relativePath !== 'string' ||
    typeof parsed.createdAt !== 'string' ||
    !parsed.owner ||
    typeof parsed.owner.kind !== 'string' ||
    typeof parsed.owner.id !== 'string'
  ) {
    throw snapshotError('ZEUS_CONVERSATION_SNAPSHOT_V2_CONTENT_NOT_FOUND', 'diff ArtifactRef 字段不完整。', 404);
  }
  return parsed as ArtifactRef;
}

function validResourceKey(value: unknown): value is ResourceOrderKey {
  return isRecord(value) && typeof value.createdAt === 'string' && validNonNegativeSequence(value.sourceIndex) && typeof value.id === 'string' && Boolean(value.id);
}

function validChangeFileKey(value: unknown): value is ChangeFileOrderKey {
  return isRecord(value) && validNonNegativeSequence(value.sourceIndex) && typeof value.id === 'string' && Boolean(value.id);
}

function mapResourceOrderKey(row: { created_at: string; source_index: number; id: string } | undefined): ResourceOrderKey | undefined {
  return row ? { createdAt: row.created_at, sourceIndex: row.source_index, id: row.id } : undefined;
}

function mapChangeFileOrderKey(row: { source_index: number; id: string } | undefined): ChangeFileOrderKey | undefined {
  return row ? { sourceIndex: row.source_index, id: row.id } : undefined;
}

function compareResourceOrderKey(left: ResourceOrderKey, right: ResourceOrderKey): number {
  return left.createdAt.localeCompare(right.createdAt) || left.sourceIndex - right.sourceIndex || left.id.localeCompare(right.id);
}

function compareChangeFileOrderKey(left: ChangeFileOrderKey, right: ChangeFileOrderKey): number {
  return left.sourceIndex - right.sourceIndex || left.id.localeCompare(right.id);
}

function validNonNegativeSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseProviderSettings(value: string): ConversationSnapshotV2ProviderSettings | null {
  const settings = parseSettingsRecord(value);
  const model = boundedSettingString(settings?.model, 256);
  if (!settings || !model) return null;
  const generationId = boundedSettingString(settings.generationId, 256);
  const effort = boundedSettingString(settings.effort, 64);
  const serviceTier = settings.serviceTier === null ? null : boundedSettingString(settings.serviceTier, 64);
  return {
    ...(generationId ? { generationId } : {}),
    ...(validNonNegativeSequence(settings.sequence) ? { sequence: settings.sequence } : {}),
    model,
    ...(effort ? { effort } : {}),
    ...(settings.serviceTier === null || serviceTier ? { serviceTier } : {}),
  };
}

function parseNextTurnSettings(value: string, permissionModeValue: string, collaborationModeValue: string): ConversationSnapshotV2NextTurnSettings | null {
  const settings = parseSettingsRecord(value);
  const model = boundedSettingString(settings?.model, 256);
  if (!settings || !model) return null;
  const permissionMode = ['read-only', 'auto', 'auto-review', 'full-access'].includes(String(settings.permissionMode))
    ? (settings.permissionMode as ConversationSnapshotV2NextTurnSettings['permissionMode'])
    : ['read-only', 'auto', 'auto-review', 'full-access'].includes(permissionModeValue)
      ? (permissionModeValue as ConversationSnapshotV2NextTurnSettings['permissionMode'])
      : null;
  const collaborationMode = ['default', 'plan'].includes(String(settings.collaborationMode))
    ? (settings.collaborationMode as ConversationSnapshotV2NextTurnSettings['collaborationMode'])
    : ['default', 'plan'].includes(collaborationModeValue)
      ? (collaborationModeValue as ConversationSnapshotV2NextTurnSettings['collaborationMode'])
      : null;
  if (!permissionMode || !collaborationMode) return null;
  const effort = boundedSettingString(settings.effort, 64);
  const serviceTier = settings.serviceTier === null ? null : boundedSettingString(settings.serviceTier, 64);
  return {
    ...(settings.contextCapacityTokens === null || typeof settings.contextCapacityTokens === 'number' ? { contextCapacityTokens: settings.contextCapacityTokens } : {}),
    model,
    ...(effort ? { effort } : {}),
    ...(settings.serviceTier === null || serviceTier ? { serviceTier } : {}),
    permissionMode,
    collaborationMode,
  };
}

function parseSettingsRecord(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseTurnPlan(value: string | null): ConversationSnapshotV2TurnPlan | null {
  if (!value) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.steps)) return null;
  const explanation = parsed.explanation === null ? null : boundedSettingString(parsed.explanation, 4_000);
  // 计划进入 Snapshot V2 首屏，必须受固定字节预算约束，不能让异常长计划挤掉最近消息。
  const steps = parsed.steps.slice(0, 32).flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const step = boundedSettingString(entry.step, 512);
    const status = entry.status;
    if (!step || (status !== 'pending' && status !== 'inProgress' && status !== 'completed')) return [];
    return [{ step, status: status as ConversationSnapshotV2TurnPlan['steps'][number]['status'] }];
  });
  if (steps.length === 0 && !explanation) return null;
  return { explanation, steps };
}

function boundedSettingString(value: unknown, maximumLength: number): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized && normalized.length <= maximumLength ? normalized : null;
}

function recoveredRequestUserInputPresentation(detailJson: string | null): Record<string, unknown> | null {
  if (!detailJson) return null;
  let detail: unknown;
  try {
    detail = JSON.parse(detailJson) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(detail) || detail.recovery !== 'content_only' || detail.requestType !== 'request_user_input' || !Array.isArray(detail.questions) || detail.questions.length === 0 || detail.questions.length > 3) return null;
  const questionIds = new Set<string>();
  const questions = detail.questions.flatMap((candidate) => {
    if (!isRecord(candidate)) return [];
    const id = boundedPresentationString(candidate.id, 256);
    const header = boundedPresentationString(candidate.header, 512);
    const question = boundedPresentationString(candidate.question, 8_000);
    if (!id || !header || !question || questionIds.has(id)) return [];
    const rawOptions = candidate.options;
    let options: Array<{ label: string; description: string }> | null = null;
    if (rawOptions !== null) {
      if (!Array.isArray(rawOptions) || rawOptions.length === 0 || rawOptions.length > 10) return [];
      const labels = new Set<string>();
      options = rawOptions.flatMap((rawOption) => {
        if (!isRecord(rawOption)) return [];
        const label = boundedPresentationString(rawOption.label, 2_000);
        const description = typeof rawOption.description === 'string' && rawOption.description.length <= 8_000 ? rawOption.description : null;
        if (!label || description === null || labels.has(label)) return [];
        labels.add(label);
        return [{ label, description }];
      });
      if (options.length !== rawOptions.length) return [];
    }
    questionIds.add(id);
    return [
      {
        id,
        header,
        question,
        options,
        isOther: options !== null && candidate.isOther === true,
        isSecret: candidate.isSecret === true,
        multiple: options !== null && candidate.multiple === true,
      },
    ];
  });
  if (questions.length !== detail.questions.length) return null;
  const outcome = ['pending', 'answered', 'aborted', 'resolved'].includes(String(detail.outcome)) ? String(detail.outcome) : 'pending';
  const answers = recoveredRequestUserInputAnswers(detail.answers, questionIds);
  return {
    requestType: 'request_user_input',
    recovery: 'content_only',
    submissionAuthority: 'unavailable',
    providerThreadId: boundedPresentationString(detail.providerThreadId, 1_024),
    providerTurnId: boundedPresentationString(detail.providerTurnId, 1_024),
    providerItemId: boundedPresentationString(detail.providerItemId, 1_024),
    callId: boundedPresentationString(detail.callId, 1_024),
    questions,
    outcome,
    ...(answers ? { answers } : {}),
    ...(detail.resolutionReason === 'turn_terminal' ? { resolutionReason: 'turn_terminal' } : {}),
  };
}

function recoveredRequestUserInputAnswers(value: unknown, questionIds: ReadonlySet<string>): Record<string, { answers: string[] }> | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value).flatMap(([questionId, rawAnswer]) => {
    if (!questionIds.has(questionId) || !isRecord(rawAnswer) || !Array.isArray(rawAnswer.answers) || rawAnswer.answers.length === 0 || rawAnswer.answers.length > 10) return [];
    const answers = rawAnswer.answers.flatMap((answer) => {
      const text = boundedPresentationString(answer, 8_000);
      return text ? [text] : [];
    });
    return answers.length === rawAnswer.answers.length ? [[questionId, { answers }] as const] : [];
  });
  return entries.length === Object.keys(value).length ? Object.fromEntries(entries) : null;
}

function boundedPresentationString(value: unknown, maximumLength: number): string | null {
  return typeof value === 'string' && value.trim() && value.length <= maximumLength ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 新旧图片资源都恢复原图身份，原有资源编号、归档文件和访问授权保持不变。 */
function restoredAssistantImageAttachmentRef(row: {
  item_id: string;
  kind: string;
  preview_kind: string | null;
  attachment_ref: string | null;
  delivery: string | null;
  origin: string | null;
  target_json: string | null;
  provider_text: string | null;
}): string | null {
  if (row.kind !== 'attachment' || row.preview_kind !== 'image' || /^assistant_image_[a-f0-9]{64}$/u.test(row.attachment_ref ?? '')) return row.attachment_ref;
  if (row.delivery === 'assistant') {
    /** 工具图片的目标已经由资源登记入口完成授权。 */
    const path = parseJsonRecordOrNull(row.target_json)?.absolutePath;
    return typeof path === 'string' && isAbsolute(path) ? conversationImageAttachmentRef(path) : row.attachment_ref;
  }
  if (row.origin !== 'assistant_markdown_image') return row.attachment_ref;
  /** 旧归档名称包含条目与原始引用的摘要，必须精确核对后才能恢复身份。 */
  for (const match of (row.provider_text ?? '').matchAll(/!?\[([^\]\n]+)\]\(([^)\n]+)\)/gu)) {
    /** 归档时使用的引用保留原始写法，不能先解码再核对。 */
    const href = match[2]!.trim().replace(/^<|>$/gu, '');
    /** 同名或同标签图片不能绕过这项原始引用核对。 */
    const archivedIdentity = createHash('sha256').update(`${row.item_id}\0${href}`).digest('hex');
    if (!row.attachment_ref?.startsWith(`${archivedIdentity}.`)) continue;
    try {
      /** 核对成功后按归档入口的本地路径规则还原原图。 */
      const reference = href.trim().replace(/^<|>$/gu, '');
      /** 文件 URL 与编码路径仅用于身份计算，不授予新的读取权限。 */
      const path = /^file:/iu.test(reference) ? fileURLToPath(reference) : decodeURIComponent(reference);
      if (isAbsolute(path) && !path.includes('\0')) return conversationImageAttachmentRef(path);
    } catch {
      // 无法恢复的引用保留原记录，不能误隐藏图片。
    }
  }
  return row.attachment_ref;
}

/** 计算闭合阶段真实耗时（毫秒），扣除该时间窗内等待用户审批或提问的重叠区间。 */
function stageDurationMs(startIso: string | null, endIso: string | null, requests: readonly { createdAt: string; resolvedAt: string | null }[]): number | null {
  if (!startIso || !endIso) return null;
  const startedAt = Date.parse(startIso);
  const endedAt = Date.parse(endIso);
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt < startedAt) return null;
  const intervals = requests
    .flatMap((request) => {
      const waitStart = Date.parse(request.createdAt);
      const waitEnd = request.resolvedAt ? Date.parse(request.resolvedAt) : endedAt;
      if (!Number.isFinite(waitStart) || !Number.isFinite(waitEnd)) return [];
      const start = Math.max(startedAt, waitStart);
      const end = Math.min(endedAt, waitEnd);
      return end > start ? [{ start, end }] : [];
    })
    .sort((left, right) => left.start - right.start || left.end - right.end);
  let waitingMs = 0;
  let mergedStart = -1;
  let mergedEnd = -1;
  for (const interval of intervals) {
    if (mergedStart < 0) {
      mergedStart = interval.start;
      mergedEnd = interval.end;
      continue;
    }
    if (interval.start <= mergedEnd) {
      mergedEnd = Math.max(mergedEnd, interval.end);
      continue;
    }
    waitingMs += mergedEnd - mergedStart;
    mergedStart = interval.start;
    mergedEnd = interval.end;
  }
  if (mergedStart >= 0) waitingMs += mergedEnd - mergedStart;
  return Math.max(0, endedAt - startedAt - waitingMs);
}

function parseJsonRecordOrNull(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function takeCodePointPrefixByBytes(value: string, byteLimit: number): { text: string; codePoints: number } {
  let bytes = 0;
  let codePoints = 0;
  const output: string[] = [];
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, 'utf8');
    if (bytes + characterBytes > byteLimit) break;
    output.push(character);
    bytes += characterBytes;
    codePoints += 1;
  }
  return { text: output.join(''), codePoints };
}

function snapshotError(code: ConversationSnapshotV2ErrorCode, message: string, statusCode: 400 | 404 | 409 | 413): ConversationSnapshotV2Error {
  return new ConversationSnapshotV2Error(code, message, statusCode);
}

/** 优先从冻结执行快照还原模型和连接来源，缺失时按旧分段字段回退。 */
function routeSwitchEndpoint(runtimeKind: string, snapshotConnectionId: string | null, snapshotModelId: string | null, segmentProviderId: string | null, segmentProviderModel: string | null): ConversationRouteSwitchEndpoint | null {
  const parsedRef = segmentProviderModel ? parseModelRef(segmentProviderModel) : null;
  const modelId = snapshotModelId?.trim() || parsedRef?.modelId || segmentProviderModel?.trim() || '';
  if (!modelId) return null;
  const providerSourceId = segmentProviderId?.startsWith('pi:') ? segmentProviderId.slice(3).trim() : null;
  const sourceId = snapshotConnectionId?.trim() || parsedRef?.sourceId || providerSourceId || runtimeKind || null;
  return { runtimeKind, sourceId, modelId };
}

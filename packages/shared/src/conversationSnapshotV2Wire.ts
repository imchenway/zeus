import { parseCanonicalRequestUserInputQuestions } from './requestUserInput.js';
import type { ConversationTurnUsage } from './codexUsage.js';
import type { ConversationTranscriptEnvelope, ConversationTranscriptPlacement } from './conversationTranscriptWire.js';

/** 仅缓存用户可见正文；磁盘读写和界面恢复共用同一格式身份。 */
export const sessionViewCacheSchemaGeneration = 'zeus-session-visible-content-cache';

/** Snapshot V2 的服务端、桌面端与存储层共用协议代次。 */
export const conversationSnapshotV2StructureGeneration = '2026-09-16-transcript-placement' as const;

export type ConversationSnapshotV2PageKind = 'timeline' | 'model_history' | 'process' | 'commands' | 'resources' | 'change_files';

export interface ConversationSnapshotV2BoundedContent {
  preview: string;
  byteLength: number;
  truncated: boolean;
  redacted: boolean;
  contentHandle: string | null;
  refreshRequired: boolean;
}

export interface ConversationSnapshotV2ToolResult {
  handle: string;
  sha256: string;
  byteLength: number;
  mimeType: string;
  projection: string;
  projectionTruncated: boolean;
  redacted: boolean;
}

export interface ConversationSnapshotV2Page<T> {
  schemaVersion: 2;
  structureGeneration: typeof conversationSnapshotV2StructureGeneration;
  conversationId: string;
  kind: ConversationSnapshotV2PageKind;
  throughEventSeq: number;
  throughSequence: number;
  /** 本页显示位置所属的持久代次。 */
  orderEpoch: number;
  items: T[];
  hasMore: boolean;
  nextCursor: string | null;
  limits: { entryLimit: number; byteLimit: number; returnedItems: number; responseBytes: number };
}

/** 全历史用户发言目录；仅携带定位身份与短摘录，不代替正文或消息送达凭据。 */
export interface ConversationNavigationEntry {
  /** 持久历史消息身份。 */
  id: string;
  /** 已回答询问的稳定身份；普通发言不携带。 */
  requestId?: string;
  /** 所属本地轮次，用于按需读取正文。 */
  turnId: string;
  /** 实时消息使用的轮次身份。 */
  providerTurnId: string | null;
  /** 同一次发言从本地发送到模型确认期间保持不变的身份。 */
  clientUserMessageId: string | null;
  /** 模型消息身份，用于历史与实时投影去重。 */
  providerItemId: string | null;
  /** 持久历史中的顺序。 */
  sequence: number;
  /** 发言首次出现的时间，不随流式回复变化。 */
  occurredAt: string;
  /** 最多 160 字的提问摘录。 */
  prompt: string;
  /** 最多 320 字的最终答复、正式计划或答题卡答案摘录。 */
  response: string;
  /** 存在已落库的助手内容，包括失败前的中途说明。 */
  hasContent?: boolean;
  /** 所属轮次的真实状态。 */
  status: string;
  /** 目录与正文共用的稳定显示位置。 */
  placement?: ConversationTranscriptPlacement;
}

/** 持久沟通边界之间的轻量操作摘要，不包含工具正文。 */
export interface ConversationProcessGroup {
  /** 分组身份固定在前一条沟通消息，详情补页不会改变它。 */
  id: string;
  /** 持久轮次身份与实时轮次身份。 */
  turnId: string;
  /** Provider 未接纳时可以没有实时轮次身份。 */
  providerTurnId: string | null;
  /** 组前消息的持久身份。 */
  afterEntryId: string;
  /** 组后消息的持久身份；最新开放组没有结束边界。 */
  beforeEntryId: string | null;
  /** 组前消息位置。 */
  afterOrder: number;
  /** 组后消息位置。 */
  beforeOrder: number | null;
  /** 已落库的操作总数，不使用已加载详情数量冒充总数。 */
  itemCount: number;
  /** 已闭合阶段的真实耗时（毫秒，扣除等待用户时间）；未闭合或缺少时间时为空。 */
  durationMs?: number | null;
  /** 已闭合阶段按逐请求账本归集的 Token 与原币费用；无逐请求明细时为空。 */
  usage?: ConversationTurnUsage | null;
}

/** 完整目录同时提供轻量操作组摘要，详情仍按需读取。 */
export interface ConversationNavigationSnapshot {
  /** 当前目录所属会话。 */
  conversationId: string;
  /** 同步读取目录时的事件进度。 */
  throughEventSeq: number;
  /** 目录显示位置所属的持久代次。 */
  orderEpoch: number;
  /** 按发言顺序排列的完整目录。 */
  entries: ConversationNavigationEntry[];
  /** 以沟通消息为边界的操作摘要。 */
  processGroups?: ConversationProcessGroup[];
}

/** 会话中途切换模型时，单侧运行分段的模型与来源身份。 */
export interface ConversationRouteSwitchEndpoint {
  /** 运行时种类（如 codex / pi / copilot / antigravity / grok）。 */
  runtimeKind: string;
  /** 供应商连接身份；内置订阅与 runtimeKind 一致，用于图标与同名消歧。 */
  sourceId: string | null;
  /** 该分段冻结的模型标识。 */
  modelId: string;
}

/** 运行时正式接纳新分段后，附着在新分段首条用户消息上的模型切换事实。 */
export interface ConversationRouteSwitch {
  from: ConversationRouteSwitchEndpoint;
  to: ConversationRouteSwitchEndpoint;
}

/** 校验并规范化模型切换载荷，仅接受同时具备起止模型身份的记录。 */
export function parseConversationRouteSwitch(value: unknown): ConversationRouteSwitch | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const from = parseRouteSwitchEndpoint(record.from);
  const to = parseRouteSwitchEndpoint(record.to);
  return from && to ? { from, to } : null;
}

function parseRouteSwitchEndpoint(value: unknown): ConversationRouteSwitchEndpoint | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const runtimeKind = typeof record.runtimeKind === 'string' ? record.runtimeKind.trim() : '';
  const modelId = typeof record.modelId === 'string' ? record.modelId.trim() : '';
  if (!runtimeKind || !modelId) return null;
  const sourceId = typeof record.sourceId === 'string' && record.sourceId.trim() ? record.sourceId.trim() : null;
  return { runtimeKind, sourceId, modelId };
}

/** 为 Snapshot V2 可见条目附加稳定位置和来源修订。 */
export interface ConversationSnapshotV2TranscriptItem {
  /** 条目当前持久位置和来源修订。 */
  transcript: ConversationTranscriptEnvelope;
}

/** 摘录按字符截断，避免拆开表情；只合并空白，不执行 Markdown 或 HTML。 */
export function conversationNavigationExcerpt(text: string, limit: number): string {
  /** 只保留界面可读的单段文本。 */
  const characters = Array.from(text.replace(/\s+/gu, ' ').trim());
  return characters.length > limit ? `${characters.slice(0, limit - 1).join('')}…` : characters.join('');
}

/** 整张答题卡共用一个摘录，实时与历史目录沿用相同的问题校验和敏感答案规则。 */
export function conversationQuestionNavigationExcerpt(payload: unknown, response: Record<string, unknown> | null, containsSecret = false): Pick<ConversationNavigationEntry, 'prompt' | 'response'> | null {
  /** 不根据正文猜测题目；无效题目不能生成无法定位的刻度。 */
  const parsed = parseCanonicalRequestUserInputQuestions(payload);
  if (!parsed.ok || !response) return null;
  /** 含敏感答案的记录只允许使用已经公开的回答。 */
  const visible = containsSecret ? response.publicAnswers : response.answers;
  /** 只读经过结构检查的答案映射。 */
  const answers = visible && typeof visible === 'object' && !Array.isArray(visible) ? (visible as Record<string, unknown>) : {};
  /** 导航只汇总可公开回放的答案；旧记录缺失正文时统一显示一次已回答。 */
  const visibleAnswers =
    response.type === 'external_resolution'
      ? ['答案尚未同步']
      : parsed.questions.flatMap((question) => {
          if (question.isSecret) return ['敏感回答已提交'];
          /** 普通答案使用规范对象，敏感记录的公开答案使用字符串数组。 */
          const value = answers[question.id];
          /** 仅接受字符串数组，不序列化未知内容或附件路径。 */
          const values = containsSecret ? value : value && typeof value === 'object' && 'answers' in value ? value.answers : null;
          if (!Array.isArray(values) || !values.every((answer) => typeof answer === 'string')) return [];
          /** 空白旧值不算可公开答案，避免导航回退成“没有文字答复”。 */
          const text = values
            .map((answer) => answer.trim())
            .filter(Boolean)
            .join('、');
          return text ? [text] : [];
        });
  return {
    prompt: conversationNavigationExcerpt(parsed.questions.map((question) => question.question).join('；'), 160),
    response: conversationNavigationExcerpt(visibleAnswers.length > 0 ? visibleAnswers.join('；') : '已回答', 320),
  };
}

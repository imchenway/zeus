import { isAcpAgentKind } from '@zeus/shared';
import type { NativeSessionItemBuffer } from './sessionTypes.js';
import { mergeTranscriptItem } from './transcriptReconciliation.js';

/** ACP 的思考正文由提供方直接返回，实时与回看均须保留原有段落和标记。 */
export function isAntigravityReasoningText(payload: Record<string, unknown>): boolean {
  return isAcpAgentKind(payload.provider) || payload.protocolFamily === 'antigravity_acp' || payload.protocolFamily === 'grok_acp';
}

/** 同一条思考保留全部可读摘要，按提供方的分段顺序显示。 */
export function reasoningSummaryText(item: Pick<NativeSessionItemBuffer, 'text' | 'payload'>): string {
  // AGY 的思考块本身就是要显示的原文。旧推送也将完整内容放在 textContent 中。
  if (isAntigravityReasoningText(item.payload)) return item.text;
  // 完成回执可能补全最后一段；旧载荷可从实时展示字段恢复分段。
  const summary = stringSegments(item.payload.summary);
  const summarySegments = summary.length ? summary : stringSegments(recordValue(item.payload.presentation).summarySegments);
  const text = summarySegments.length ? summarySegments.join('\n\n') : item.text;
  // 接连返回的加粗动作标题各占一段；仍在输入的标题也从第一个字开始显示。
  return text
    .trim()
    .replace(/(\*\*[^*\n]+\*\*)[ \t]*(?=\*\*)/gu, '$1\n\n')
    .replace(/^\*\*([^*\n]*)\*{0,2}$/gmu, '$1');
}

/** 过滤尚未填入正文的摘要分段。 */
function stringSegments(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry === 'string' && entry.trim()) return [entry];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const text = (entry as Record<string, unknown>).text;
    return typeof text === 'string' && text.trim() ? [text] : [];
  });
}

/** 仅把对象载荷作为摘要字段来源。 */
function recordValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 同一轮次保留最近的有效摘要；缺失字段不是清空指令，终态和换轮由调用方传入空轮次。 */
export function reconcileCurrentReasoningItem(previous: NativeSessionItemBuffer | null | undefined, incoming: NativeSessionItemBuffer | null, activeTurnId: string | null): NativeSessionItemBuffer | null {
  if (!activeTurnId) return null;
  /** 不能把上一轮内容带入新请求。 */
  const current = previous?.turnId === activeTurnId ? previous : null;
  if (!incoming || incoming.turnId !== activeTurnId || incoming.status === 'failed' || !reasoningSummaryText(incoming)) return current;
  if (!current) return incoming;
  /** 正文修订号只在同一条目内有意义，不同摘要不能互相合并载荷。 */
  const sameItem = current.transcript && incoming.transcript ? current.transcript.placement.entryId === incoming.transcript.placement.entryId : current.itemId === incoming.itemId;
  if (sameItem) return mergeTranscriptItem(current, incoming);
  /** 持久位置决定不同摘要的先后；无位置的旧协议沿用条目的首次时间。 */
  const previousOrder = current.transcript?.placement.order;
  const incomingOrder = incoming.transcript?.placement.order;
  if (previousOrder != null && incomingOrder != null) return incomingOrder > previousOrder ? incoming : current;
  return (incoming.timelineAt ?? incoming.updatedAt ?? '') >= (current.timelineAt ?? current.updatedAt ?? '') ? incoming : current;
}

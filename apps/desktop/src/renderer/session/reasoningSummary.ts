import { isAcpAgentKind } from '@zeus/shared';
import type { NativeSessionItemBuffer } from './sessionTypes.js';
import { mergeTranscriptItem } from './transcriptReconciliation.js';

/** ACP 的思考正文由提供方直接返回，实时与回看均须保留原有段落和标记。 */
export function isAntigravityReasoningText(payload: Record<string, unknown>): boolean {
  return isAcpAgentKind(payload.provider) || payload.protocolFamily === 'antigravity_acp' || payload.protocolFamily === 'grok_acp';
}

/** 同一条思考保留全部可读摘要，按提供方的分段顺序显示。 */
export function reasoningSummaryText(item: Pick<NativeSessionItemBuffer, 'text' | 'payload'>): string {
  // AGY / Grok / Pi / Copilot 的思考原文直接按提供方正文呈现；超预算实时尾窗优先用于最新显示。
  if (isRawReasoningText(item.payload)) return item.text;
  // 完成回执可能补全最后一段；旧载荷可从实时展示字段恢复分段。
  const summary = stringSegments(item.payload.summary);
  const summarySegments = summary.length ? summary : stringSegments(recordValue(item.payload.presentation).summarySegments);
  const text = summarySegments.length ? summarySegments.join('\n\n') : item.text;
  // 接连返回的加粗动作标题各占一段；流式输入标题及段间星号保持前缀单调，避免闪烁与重播。
  return normalizeReasoningSummary(text);
}

/** 拆出底部光丝所需的当前动作标题与正文内容；纯原文模型不伪造标题。 */
export function parseReasoningPresentation(item: Pick<NativeSessionItemBuffer, 'text' | 'payload'>): { heading: string | null; body: string } {
  const liveTail = typeof item.payload.liveTail === 'string' && item.payload.liveTail ? item.payload.liveTail : null;
  if (isRawReasoningText(item.payload)) {
    return { heading: null, body: liveTail ?? item.text };
  }
  const summary = stringSegments(item.payload.summary);
  const summarySegments = summary.length ? summary : stringSegments(recordValue(item.payload.presentation).summarySegments);
  const raw = (summarySegments.length ? summarySegments.join('\n\n') : item.text)
    .replace(/\r\n?/gu, '\n')
    .trimStart()
    .replace(/(\*\*[^*\n]+\*\*)[ \t]*(?=\*\*)/gu, '$1\n\n');
  if (!raw) return { heading: null, body: '' };

  let heading: string | null = null;
  const bodyLines: string[] = [];
  const rawLines = raw.split('\n');
  for (const line of rawLines) {
    // 刚收到段首的一两颗星号时先暂隐，等待后续标题正文到达。
    if (/^\*{1,2}$/u.test(line)) continue;
    if (line.startsWith('**')) {
      const closed = /^\*\*([^*\n]+)\*\*(.*)$/u.exec(line);
      if (closed) {
        const title = closed[1]!.trim();
        const rest = closed[2]!.replace(/^[ \t]*\*{1,2}$/u, '').trim();
        if (title) heading = title;
        if (rest) bodyLines.push(rest);
        continue;
      }
      // 仍在流式输入的加粗标题：去掉前导 ** 与尾部孤立 *，单调更新底脚标题防闪烁。
      const partial = line.slice(2).replace(/\*$/u, '').trim();
      if (partial) heading = partial;
      continue;
    }
    bodyLines.push(line);
  }
  const body = bodyLines.join('\n').trim();
  return { heading, body };
}

/** 判断思考条目是否为提供方直出原文（AGY / Grok / Pi / Copilot）。 */
function isRawReasoningText(payload: Record<string, unknown>): boolean {
  return isAntigravityReasoningText(payload) || payload.reasoningPresentation === 'process_text' || recordValue(payload.detail).reasoningPresentation === 'process_text';
}

/** 剥离行首动作标题加粗星号并保持流式前缀递增，防止未闭合星号引起抖动。 */
function normalizeReasoningSummary(raw: string): string {
  const normalized = raw
    .replace(/\r\n?/gu, '\n')
    .trimStart()
    .replace(/(\*\*[^*\n]+\*\*)[ \t]*(?=\*\*)/gu, '$1\n\n');
  const lines = normalized.split('\n').map((line) => {
    // 刚收到段首的一两颗星号时先暂隐，等待后续标题正文到达。
    if (/^\*{1,2}$/u.test(line)) return '';
    if (line.startsWith('**')) {
      const closed = /^\*\*([^*\n]+)\*\*(.*)$/u.exec(line);
      if (closed) {
        // 闭合标题后紧跟的孤立星号属于下一段标题前缀，暂隐等待完整。
        const rest = closed[2]!.replace(/^[ \t]*\*{1,2}$/u, '');
        return `${closed[1]!}${rest}`;
      }
      // 仍在输入的加粗标题：去掉前导 ** 及尾部尚未成对的单颗 *。
      return line.slice(2).replace(/\*$/u, '');
    }
    return line;
  });
  return lines.join('\n').trim();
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
  /** 同一代次的持久位置决定不同摘要的先后；跨代或无位置时沿用条目的首次时间。 */
  const previousPlacement = current.transcript?.placement;
  const incomingPlacement = incoming.transcript?.placement;
  if (previousPlacement?.order != null && incomingPlacement?.order != null && previousPlacement.orderEpoch === incomingPlacement.orderEpoch) {
    return incomingPlacement.order > previousPlacement.order ? incoming : current;
  }
  return (incoming.timelineAt ?? incoming.updatedAt ?? '') >= (current.timelineAt ?? current.updatedAt ?? '') ? incoming : current;
}

import { isAcpAgentKind } from '@zeus/shared';
import type { NativeSessionItemBuffer } from './sessionTypes.js';
import { mergeTranscriptItem } from './transcriptReconciliation.js';

/** ACP 的思考正文由提供方直接返回，实时与回看均须保留原有段落和标记。 */
export function isAntigravityReasoningText(payload: Record<string, unknown>): boolean {
  return isAcpAgentKind(payload.provider) || payload.protocolFamily === 'antigravity_acp' || payload.protocolFamily === 'grok_acp';
}

/** 同一条思考中的最新动作、前序动作和可读正文。 */
export interface ReasoningPresentation {
  heading: string | null;
  earlierHeadings: string[];
  body: string;
}

/** 同一条思考保留全部可读摘要，按提供方的分段顺序显示。 */
export function reasoningSummaryText(item: Pick<NativeSessionItemBuffer, 'text' | 'payload'>): string {
  if (isRawReasoningText(item.payload)) return item.text.trim() ? item.text : '';
  return codexSummaryLines(item)
    .map(({ heading, body }) => (heading ?? '') + body)
    .join('\n')
    .trim();
}

/** 原文流使用最新尾窗；Codex 当前标题与已出现的短句分别进入顶栏和过程区。 */
export function parseReasoningPresentation(item: Pick<NativeSessionItemBuffer, 'text' | 'payload'>): ReasoningPresentation {
  if (isRawReasoningText(item.payload)) {
    const liveTail = item.payload.liveTail;
    const body = typeof liveTail === 'string' && liveTail ? liveTail : item.text;
    return { heading: null, earlierHeadings: [], body: body.trim() ? body : '' };
  }
  const headings: string[] = [];
  const bodyLines: string[] = [];
  for (const { heading, body } of codexSummaryLines(item)) {
    const title = heading?.trim();
    if (title && headings.at(-1) !== title) headings.push(title);
    if (heading === null || body.trim()) bodyLines.push(body);
  }
  return { heading: headings.pop() ?? null, earlierHeadings: headings, body: bodyLines.join('\n').trim() };
}

/** 快照分段和流式行使用同一解析规则，尚未闭合的标题只显示已经到达的字。 */
function codexSummaryLines(item: Pick<NativeSessionItemBuffer, 'text' | 'payload'>) {
  const summary = stringSegments(item.payload.summary);
  const segments = summary.length ? summary : stringSegments(recordValue(item.payload.presentation).summarySegments);
  const text = segments.length ? segments.join('\n\n') : item.text;
  return text
    .replace(/\r\n?/gu, '\n')
    .trimStart()
    .replace(/(\*\*[^*\n]+\*\*)[ \t]*(?=\*\*)/gu, '$1\n\n')
    .split('\n')
    .map((line) => {
      if (/^\*{1,2}$/u.test(line)) return { heading: null, body: '' };
      if (!line.startsWith('**')) return { heading: null, body: line };
      const closed = /^\*\*([^*\n]+)\*\*(.*)$/u.exec(line);
      return closed ? { heading: closed[1], body: closed[2]!.replace(/^[ \t]*\*{1,2}$/u, '') } : { heading: line.slice(2).replace(/\*$/u, ''), body: '' };
    });
}

/** 判断思考条目是否为提供方直出原文（AGY / Grok / Pi / Copilot）。 */
function isRawReasoningText(payload: Record<string, unknown>): boolean {
  return isAntigravityReasoningText(payload) || [payload.reasoningPresentation, recordValue(payload.detail).reasoningPresentation].some((kind) => kind === 'process_text' || kind === 'details_collapsed');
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

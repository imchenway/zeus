export type PortableHistoryRole = 'user' | 'assistant' | 'tool';

export interface PortableHistoryEntry {
  sequence: number;
  role: PortableHistoryRole;
  content: unknown;
  sourceSegmentId: string;
  sourceRuntime: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok';
  toolPairId?: string;
  convertedReasoning?: boolean;
}

/** 超出内联预算时按需导出的只读完整交接历史 JSONL 元信息。 */
export interface PortableHistoryFileReference {
  path: string;
  totalEntries: number;
  totalBytes: number;
  throughModelHistorySequence: number;
  omittedEntries: number;
}

export interface PortableConversationContext {
  conversationId: string;
  throughModelHistorySequence: number;
  entries: PortableHistoryEntry[];
  capabilityLosses: Array<{
    sequence: number;
    kind: 'hidden_reasoning_omitted' | 'reasoning_signature_omitted' | 'media_omitted' | 'dangling_tool_closed';
    detail: string;
  }>;
  fullHistoryFile?: PortableHistoryFileReference;
}

/** app-server v2 additionalContext 的单个命名条目。 */
export interface CodexAdditionalContextEntry {
  kind: 'application' | 'untrusted';
  value: string;
}

/** Codex bootstrap 的可信清单与不可信正文必须使用 app-server 的精确线协议。 */
export type CodexBootstrapAdditionalContext = Record<string, CodexAdditionalContextEntry>;

/** 换路由时正在处理的摘要批次，轮次身份用于停止当前整理。 */
export interface PortableContextCompactionProgress {
  turnId: string;
  batch: number;
  totalBatches: number;
  stopping: boolean;
}

/** 摘要适配器报告当前批次，并在本次整理被停止时撤销请求。 */
export interface PortableHistoryCompactionControl {
  signal: AbortSignal;
  onBatch(batch: number, totalBatches: number): void;
}

/** 只从模型实际公布的档位中选择最省推理量的档位。 */
export function lowestPortableHistoryEffort<Effort extends string>(efforts: readonly Effort[]): Effort | undefined {
  for (const name of ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
    const effort = efforts.find((candidate) => candidate === name);
    if (effort) return effort;
  }
  return undefined;
}

/** 交接输入的可用 Token 数，为模型的规则及输出留出空间。 */
export function portableHistoryInputBudget(contextWindow: number): number {
  const reserve = Math.min(16_384, Math.max(1_024, Math.floor(contextWindow * 0.125)));
  return Math.max(1, contextWindow - reserve);
}

/** 切分超出单批预算的历史正文，不在 UTF-8 字符内部切开。 */
export function* splitPortableHistoryText(text: string, maximumBytes: number): Generator<string> {
  if (maximumBytes < 4) throw new Error('单批历史预算不足以容纳一个 UTF-8 字符。');
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  for (let start = 0; start < bytes.length;) {
    let end = Math.min(start + maximumBytes, bytes.length);
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    yield decoder.decode(bytes.subarray(start, end));
    start = end;
  }
}

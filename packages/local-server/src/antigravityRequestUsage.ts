import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TokenUsageBreakdown } from '@zeus/shared';
import { listAntigravityDescendantIds } from './antigravitySubagentProjection.js';

/** agy 每次模型生成的稳定身份、Token 和可与 Zeus 正文核对的摘要。 */
export interface AntigravityRequestUsage {
  id: string;
  responseId?: string;
  model: string | null;
  startedAt: string;
  firstVisibleAt: string | null;
  completedAt: string;
  usage: TokenUsageBreakdown;
  textHashes: string[];
}

/** 只解码本地轨迹中已知的 Protobuf 字段，长文本和未知字段按字节长度跳过。 */
type WireFields = Map<number, number | Buffer>;

/** 从当前位置读取 Protobuf 无符号变长整数，并前进至下一个字段。 */
function readVarint(bytes: Buffer, cursor: { offset: number }): number {
  let value = 0;
  for (let shift = 0; shift < 64 && cursor.offset < bytes.length; shift += 7) {
    const byte = bytes[cursor.offset++]!;
    value += (byte & 127) * 2 ** shift;
    if (byte < 128) return value;
  }
  throw new Error('Antigravity 轨迹的整数未结束。');
}

/** 读取数值和长度限定字段的零拷贝视图，拒绝越界或未知编码。 */
function fields(bytes: Buffer): WireFields {
  const result: WireFields = new Map();
  const cursor = { offset: 0 };
  while (cursor.offset < bytes.length) {
    const key = readVarint(bytes, cursor);
    const number = Math.floor(key / 8);
    const type = key % 8;
    if (!number || !Number.isSafeInteger(key)) throw new Error('Antigravity 轨迹字段无效。');
    if (type === 0) {
      result.set(number, readVarint(bytes, cursor));
      continue;
    }
    const size = type === 2 ? readVarint(bytes, cursor) : type === 1 ? 8 : type === 5 ? 4 : -1;
    if (!Number.isSafeInteger(size) || size < 0 || size > bytes.length - cursor.offset) throw new Error('Antigravity 轨迹字段长度无效。');
    if (type === 2) result.set(number, bytes.subarray(cursor.offset, cursor.offset + size));
    cursor.offset += size;
  }
  return result;
}

/** Protobuf 消息与字符串共用长度限定编码。 */
function bytesAt(message: WireFields, field: number): Buffer {
  const value = message.get(field);
  return Buffer.isBuffer(value) ? value : Buffer.alloc(0);
}

/** ModelUsageStats 的标量省略时为零，超出安全整数的计数不能入账。 */
function countAt(message: WireFields, field: number): number {
  const value = message.get(field) ?? 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error('Antigravity 轨迹计数无效。');
  return value;
}

/** 原生时间戳精确到纳秒，Zeus 请求时间使用毫秒。 */
function timestamp(message: WireFields, field: number): number {
  const time = fields(bytesAt(message, field));
  return countAt(time, 1) * 1000 + Math.floor(countAt(time, 2) / 1_000_000);
}

/** 只比对完整正文，原生提示词和回复均不写入统计账本。 */
export function antigravityTextHash(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

/** 只打开 agy 自己的会话文件，并核对库内线程身份；读完即释放。 */
function readAntigravityHistory<T>(sessionId: string, read: (db: DatabaseSync, path: string) => T): T | null {
  if (!/^[a-z\d][a-z\d_-]{0,127}$/iu.test(sessionId)) return null;
  let db: DatabaseSync | undefined;
  try {
    const path = join(homedir(), '.gemini', 'antigravity-cli', 'conversations', sessionId + '.db');
    db = new DatabaseSync(path, { readOnly: true });
    db.exec('BEGIN');
    return db.prepare('SELECT 1 FROM trajectory_meta WHERE cascade_id = ?').get(sessionId) ? read(db, path) : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** 核对线程归属后返回可读取的 SQLite 路径。 */
export function antigravitySessionFile(sessionId: string): string | null {
  return readAntigravityHistory(sessionId, (_db, path) => path);
}

/** 解析 ModelUsageStats 为共享 Token 分类，推理数异常超出总输出时拒绝入账。 */
function parseUsageStats(stats: WireFields): TokenUsageBreakdown | null {
  const cachedInputTokens = countAt(stats, 5);
  const cacheWriteInputTokens = countAt(stats, 4);
  const inputTokens = countAt(stats, 2) + cachedInputTokens + cacheWriteInputTokens;
  const outputTokens = countAt(stats, 3);
  const reasoningOutputTokens = countAt(stats, 9);
  const totalTokens = inputTokens + outputTokens;
  if (!Number.isSafeInteger(totalTokens) || reasoningOutputTokens > outputTokens) return null;
  return { inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens, reasoningOutputTokens, totalTokens };
}

/** 记录模型枚举到真实响应模型名的唯一映射，冲突时置空以避免错配单价。 */
function rememberModelEnum(map: Map<number, string | null>, modelEnum: number, model: string): void {
  if (!modelEnum || !model) return;
  const existing = map.get(modelEnum);
  if (existing === undefined) map.set(modelEnum, model);
  else if (existing !== model) map.set(modelEnum, null);
}

/** 读取并核对原生会话和时间段的实际请求；文件缺失、锁定或计数异常时返回 null。 */
export function readVerifiedAntigravityRequests(sessionId: string, since: string, through: string): AntigravityRequestUsage[] | null {
  return readAntigravityHistory(sessionId, (db) => {
    const planner = db.prepare('SELECT metadata, status FROM steps WHERE idx = ? AND step_type = 15');
    const payload = db.prepare('SELECT step_payload FROM steps WHERE idx = ?');
    const requests: AntigravityRequestUsage[] = [];
    const seenStepIndices = new Set<number>();
    const seenResponseIds = new Set<string>();
    const modelByEnum = new Map<number, string | null>();
    const from = Date.parse(since);
    const to = Date.parse(through);
    for (const row of db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx DESC').iterate()) {
      if (!(row.data instanceof Uint8Array)) continue;
      const generation = fields(Buffer.from(row.data.buffer, row.data.byteOffset, row.data.byteLength));
      // CortexStepGeneratorMetadata.step_indices 首项是本次生成的规划回复，后面可跟工具步骤。
      const indices = bytesAt(generation, 2);
      if (!indices.length) continue;
      const cursor = { offset: 0 };
      const index = readVarint(indices, cursor);
      const step = planner.get(index);
      if (!(step?.metadata instanceof Uint8Array)) continue;
      const metadata = fields(Buffer.from(step.metadata));
      const start = timestamp(metadata, 1);
      if (!start) continue;
      if (start < from) break;
      const end = timestamp(metadata, 7);
      if (start > to || end < start || end > to) continue;
      const visible = timestamp(metadata, 6);

      // ChatModelMetadata.usage 单列普通输入、缓存和输出；response_model 是实际响应模型。
      const chat = fields(bytesAt(generation, 1));
      const stats = fields(bytesAt(chat, 4));
      if (!stats.size) continue;
      const usage = parseUsageStats(stats);
      if (!usage) return null;
      const responseId = bytesAt(stats, 11).toString() || undefined;
      const model = bytesAt(chat, 19).toString() || null;
      seenStepIndices.add(index);
      if (responseId) seenResponseIds.add(responseId);
      if (model) rememberModelEnum(modelByEnum, countAt(stats, 1), model);
      const textHashes: string[] = [];
      // 只有独立完成的纯文本回复可测速，工具参数和思考 Token 不计入正文。
      if (step.status === 3 && cursor.offset === indices.length && countAt(stats, 10) > 1 && countAt(stats, 10) + usage.reasoningOutputTokens === usage.outputTokens) {
        const blob = payload.get(index)?.step_payload;
        if (blob instanceof Uint8Array) {
          const reply = fields(bytesAt(fields(Buffer.from(blob)), 20));
          if (!reply.has(7) && !reply.has(20) && !reply.has(21)) {
            for (const field of [1, 8]) {
              const text = bytesAt(reply, field);
              if (text.length) textHashes.push(antigravityTextHash(text));
            }
          }
        }
      }
      requests.push({
        id: `agy:${sessionId}:${row.idx}`,
        responseId,
        model,
        startedAt: new Date(start).toISOString(),
        firstVisibleAt: visible >= start && visible <= end ? new Date(visible).toISOString() : null,
        completedAt: new Date(end).toISOString(),
        usage,
        textHashes,
      });
    }

    // 上下文压缩（如 step_type = 23）的模型消耗只写在 steps.metadata[9]，不写入 gen_metadata。
    const stepRequests: Array<{ request: AntigravityRequestUsage; modelEnum: number }> = [];
    for (const row of db.prepare('SELECT idx, metadata FROM steps WHERE step_type != 15 AND metadata IS NOT NULL ORDER BY idx DESC').iterate()) {
      if (typeof row.idx !== 'number' || seenStepIndices.has(row.idx) || !(row.metadata instanceof Uint8Array)) continue;
      const metadata = fields(Buffer.from(row.metadata.buffer, row.metadata.byteOffset, row.metadata.byteLength));
      if (!metadata.has(9)) continue;
      const start = timestamp(metadata, 1);
      if (!start) continue;
      // 非规划步骤的完成时间落在 metadata[8]，优先兼容 metadata[7]。
      const end = timestamp(metadata, 7) || timestamp(metadata, 8);
      if (start < from || start > to || end < start || end > to) continue;
      const stats = fields(bytesAt(metadata, 9));
      if (!stats.size) continue;
      const responseId = bytesAt(stats, 11).toString() || undefined;
      if (responseId && seenResponseIds.has(responseId)) continue;
      const usage = parseUsageStats(stats);
      if (!usage) return null;
      if (responseId) seenResponseIds.add(responseId);
      stepRequests.push({
        modelEnum: countAt(stats, 1),
        request: {
          id: `agy:${sessionId}:step:${row.idx}`,
          responseId,
          model: null,
          startedAt: new Date(start).toISOString(),
          firstVisibleAt: null,
          completedAt: new Date(end).toISOString(),
          usage,
          textHashes: [],
        },
      });
    }

    // 窗口内未命中模型枚举时，回扫同会话的 gen_metadata 补齐枚举到真实模型名的映射。
    if (stepRequests.some(({ modelEnum }) => modelEnum > 0 && !modelByEnum.has(modelEnum))) {
      for (const row of db.prepare('SELECT data FROM gen_metadata').iterate()) {
        if (!(row.data instanceof Uint8Array)) continue;
        const chat = fields(bytesAt(fields(Buffer.from(row.data.buffer, row.data.byteOffset, row.data.byteLength)), 1));
        const stats = fields(bytesAt(chat, 4));
        const model = bytesAt(chat, 19).toString();
        if (model) rememberModelEnum(modelByEnum, countAt(stats, 1), model);
      }
    }
    for (const { request, modelEnum } of stepRequests) {
      request.model = modelByEnum.get(modelEnum) ?? null;
      requests.push(request);
    }

    return requests.sort((left, right) => left.startedAt.localeCompare(right.startedAt) || left.completedAt.localeCompare(right.completedAt) || left.id.localeCompare(right.id));
  });
}

/** 读取指定原生会话和时间段的实际请求。旧格式、文件缺失或锁冲突时仍可使用 ACP 轮次回执。 */
export function readAntigravityRequests(sessionId: string, since: string, through: string): AntigravityRequestUsage[] {
  return readVerifiedAntigravityRequests(sessionId, since, through) ?? [];
}

/** 递归读取主会话名下所有原生子智能体在时间窗内的真实请求，并按 responseId 去重。 */
export function readVerifiedAntigravityDescendantRequests(parentSessionId: string, since: string, through: string, excludeResponseIds?: ReadonlySet<string>): AntigravityRequestUsage[] {
  const childIds = listAntigravityDescendantIds(parentSessionId);
  if (!childIds.length) return [];
  const seenResponseIds = new Set<string>(excludeResponseIds ?? []);
  const seenIds = new Set<string>();
  const merged: AntigravityRequestUsage[] = [];
  for (const childId of childIds) {
    const childRequests = readVerifiedAntigravityRequests(childId, since, through);
    if (!childRequests?.length) continue;
    for (const request of childRequests) {
      if (seenIds.has(request.id)) continue;
      if (request.responseId && seenResponseIds.has(request.responseId)) continue;
      seenIds.add(request.id);
      if (request.responseId) seenResponseIds.add(request.responseId);
      // 子智能体正文不参与主会话回复测速比对，避免误匹配。
      merged.push(request.textHashes.length ? { ...request, textHashes: [] } : request);
    }
  }
  return merged.sort((left, right) => left.startedAt.localeCompare(right.startedAt) || left.completedAt.localeCompare(right.completedAt) || left.id.localeCompare(right.id));
}

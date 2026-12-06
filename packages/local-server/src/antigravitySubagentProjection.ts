import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { calculateCacheHitRate, type ConversationSwarmOverview } from '@zeus/shared';
import type { ConversationSubagentSummary, ConversationSubagentThreadSnapshot } from './codexSubagentQueryApplication.js';
import type { SubagentRuntimeDetails } from './codexSubagentRuntimeProjection.js';

/** Antigravity 本地元数据目录。 */
function antigravityRoot(): string {
  return join(homedir(), '.gemini', 'antigravity-cli');
}

/** 仅接受合法原生会话 ID，防止路径穿越。 */
export function isValidAntigravitySessionId(sessionId: string | null | undefined): sessionId is string {
  return typeof sessionId === 'string' && /^[a-z\d][a-z\d_-]{0,127}$/iu.test(sessionId);
}

interface SummaryRow {
  conversation_id: string;
  title: string;
  preview: string;
  status: string;
  agent_name: string;
  parent_conversation_id: string;
  nesting_depth: number;
  killed: number;
  not_fully_idle: number;
  last_modified_time: string;
}

const maxTreeDepth = 8;
const maxDescendants = 256;

/** 只读打开 conversation_summaries.db，遇缺失或锁冲突立即返回 null，不阻塞主会话。 */
function withSummariesDb<T>(read: (db: DatabaseSync) => T): T | null {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(join(antigravityRoot(), 'conversation_summaries.db'), { readOnly: true });
    return read(db);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** 递归收集主会话下全部原生子智能体（兼查 parent_conversation_id 与 conversation_parents，防环）。 */
function collectDescendantRows(rootSessionId: string): SummaryRow[] {
  if (!isValidAntigravitySessionId(rootSessionId)) return [];
  return (
    withSummariesDb((db) => {
      const byParentSummary = db.prepare(
        'SELECT conversation_id, title, preview, status, agent_name, parent_conversation_id, nesting_depth, killed, not_fully_idle, last_modified_time FROM conversation_summaries WHERE parent_conversation_id = ?',
      );
      const byParentMap = db.prepare('SELECT conversation_id FROM conversation_parents WHERE parent_id = ?');
      const byId = db.prepare('SELECT conversation_id, title, preview, status, agent_name, parent_conversation_id, nesting_depth, killed, not_fully_idle, last_modified_time FROM conversation_summaries WHERE conversation_id = ?');
      const visited = new Set<string>([rootSessionId]);
      const queue: Array<{ id: string; depth: number }> = [{ id: rootSessionId, depth: 0 }];
      const rows: SummaryRow[] = [];

      while (queue.length > 0 && rows.length < maxDescendants) {
        const current = queue.shift()!;
        if (current.depth >= maxTreeDepth) continue;
        const found = new Map<string, SummaryRow>();
        for (const row of byParentSummary.all(current.id) as unknown as SummaryRow[]) {
          if (isValidAntigravitySessionId(row.conversation_id)) found.set(row.conversation_id, row);
        }
        try {
          for (const link of byParentMap.all(current.id) as Array<{ conversation_id?: unknown }>) {
            const childId = typeof link.conversation_id === 'string' ? link.conversation_id : '';
            if (!isValidAntigravitySessionId(childId) || found.has(childId)) continue;
            const row = byId.get(childId) as SummaryRow | undefined;
            if (row) found.set(childId, { ...row, parent_conversation_id: row.parent_conversation_id || current.id });
          }
        } catch {
          // 部分 agy 版本可能未建立 conversation_parents 辅助表。
        }
        for (const [childId, row] of found) {
          if (visited.has(childId) || rows.length >= maxDescendants) continue;
          visited.add(childId);
          rows.push(row);
          queue.push({ id: childId, depth: current.depth + 1 });
        }
      }
      return rows;
    }) ?? []
  );
}

/** 供用量聚合与子智能体查询共用的递归子会话 ID 清单。 */
export function listAntigravityDescendantIds(rootSessionId: string): string[] {
  return collectDescendantRows(rootSessionId).map((row) => row.conversation_id);
}

/** 只按数据库记录的真实运行状态映射，绝不按正文文字猜测。 */
function mapSummaryStatus(row: SummaryRow): ConversationSubagentSummary['status'] {
  if (row.killed) return 'interrupted';
  const raw = (row.status || '').toUpperCase();
  if (raw.includes('RUNNING') || raw.includes('ACTIVE') || raw.includes('STREAMING') || raw.includes('IN_PROGRESS')) return 'running';
  if (raw.includes('WAITING') || row.not_fully_idle) return 'waiting';
  if (raw.includes('ERROR') || raw.includes('FAILED')) return 'failed';
  if (raw.includes('IDLE') || raw.includes('COMPLETED') || raw.includes('DONE')) return 'completed';
  return 'unknown';
}

function normalizeIso(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function buildAgentPath(row: SummaryRow, byId: ReadonlyMap<string, SummaryRow>, rootSessionId: string): string | null {
  const segments: string[] = [];
  const seen = new Set<string>();
  let cursor: SummaryRow | undefined = row;
  while (cursor && !seen.has(cursor.conversation_id) && cursor.conversation_id !== rootSessionId) {
    seen.add(cursor.conversation_id);
    const label = cursor.agent_name.trim() || cursor.title.trim() || cursor.conversation_id.slice(0, 8);
    segments.unshift(label);
    cursor = cursor.parent_conversation_id ? byId.get(cursor.parent_conversation_id) : undefined;
  }
  return segments.length ? segments.join('/') : null;
}

function toSubagentSummary(row: SummaryRow, byId: ReadonlyMap<string, SummaryRow>, rootSessionId: string): ConversationSubagentSummary {
  const agentName = row.agent_name.trim() || null;
  const title = agentName || row.title.trim() || 'Antigravity 子智能体';
  return {
    id: row.conversation_id,
    parentThreadId: row.parent_conversation_id || rootSessionId,
    title,
    nickname: agentName,
    role: row.title.trim() && row.title.trim() !== title ? row.title.trim() : agentName,
    path: buildAgentPath(row, byId, rootSessionId),
    preview: row.preview.trim(),
    status: mapSummaryStatus(row),
    createdAt: null,
    updatedAt: normalizeIso(row.last_modified_time),
  };
}

interface RawTranscriptStep {
  step_index?: unknown;
  source?: unknown;
  type?: unknown;
  status?: unknown;
  created_at?: unknown;
  model?: unknown;
  input_tokens?: unknown;
  cache_read_tokens?: unknown;
  output_tokens?: unknown;
  thinking?: unknown;
  content?: unknown;
  error?: unknown;
  tool_calls?: unknown;
}

function transcriptPath(sessionId: string): string {
  return join(antigravityRoot(), 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
}

/** 安全按行读取 transcript.jsonl，文件缺失或含损坏行时不抛出异常。 */
function readTranscriptSteps(sessionId: string): RawTranscriptStep[] {
  if (!isValidAntigravitySessionId(sessionId)) return [];
  let raw: string;
  try {
    raw = readFileSync(transcriptPath(sessionId), 'utf8');
  } catch {
    return [];
  }
  const steps: RawTranscriptStep[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) steps.push(parsed as RawTranscriptStep);
    } catch {
      // 写入中的末尾半行直接跳过，下一次刷新自然补齐。
    }
  }
  return steps;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 仅当原生存在官方 swarm/plan.json 或真实协作发帖工具调用时返回总览投影。 */
function readAntigravitySwarmOverview(parentSessionId: string, rows: SummaryRow[]): ConversationSwarmOverview | undefined {
  let goal: ConversationSwarmOverview['goal'];
  let tasks: ConversationSwarmOverview['tasks'];
  let threads: ConversationSwarmOverview['threads'];
  try {
    const raw = JSON.parse(readFileSync(join(antigravityRoot(), 'brain', parentSessionId, '.system_generated', 'swarm', 'plan.json'), 'utf8')) as unknown;
    if (isRecord(raw)) {
      if (isRecord(raw.goal) && typeof raw.goal.title === 'string' && raw.goal.title.trim()) {
        goal = { title: raw.goal.title.trim(), line: typeof raw.goal.line === 'string' ? raw.goal.line.trim() : '' };
      }
      if (isRecord(raw.tasks)) {
        const entries = Object.entries(raw.tasks).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && Boolean(entry[1].trim()));
        if (entries.length) tasks = Object.fromEntries(entries);
      }
      if (Array.isArray(raw.threads)) {
        const parsedThreads = raw.threads
          .filter(isRecord)
          .filter((item) => typeof item.title === 'string' && item.title.trim())
          .map((item, index) => ({
            id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `thread-${index + 1}`,
            title: String(item.title).trim(),
            goal: typeof item.goal === 'string' ? item.goal.trim() : '',
            tasks: Array.isArray(item.tasks) ? item.tasks.filter((name): name is string => typeof name === 'string' && Boolean(name.trim())) : [],
          }));
        if (parsedThreads.length) threads = parsedThreads;
      }
    }
  } catch {
    // 非 Swarm 会话或尚未生成 plan.json。
  }

  const posts: ConversationSwarmOverview['posts'] = [];
  const sources: Array<{ id: string; handle: string }> = [
    { id: parentSessionId, handle: '@coordinator' },
    ...rows.map((row) => ({ id: row.conversation_id, handle: `@${(row.agent_name.trim() || row.conversation_id.slice(0, 8)).replace(/^@+/u, '')}` })),
  ];
  const seenPosts = new Set<string>();
  for (const source of sources) {
    for (const step of readTranscriptSteps(source.id)) {
      if (!Array.isArray(step.tool_calls)) continue;
      const timestamp = normalizeIso(step.created_at);
      step.tool_calls.forEach((rawCall, index) => {
        if (!isRecord(rawCall) || typeof rawCall.name !== 'string') return;
        const name = rawCall.name.toLowerCase();
        const args = isRecord(rawCall.args) ? rawCall.args : {};
        if (name === 'swarm' && args.action === 'add' && typeof args.brief === 'string' && args.brief.trim()) {
          const to = typeof args.name === 'string' && args.name.trim() ? `@${args.name.trim().replace(/^@+/u, '')}` : '@worker';
          const id = `${source.id}:${String(step.step_index ?? 'x')}:${index}`;
          if (!seenPosts.has(id)) {
            seenPosts.add(id);
            posts.push({ id, from: source.handle, to, text: args.brief.trim(), timestamp });
          }
        } else if ((name === 'send_message' || name === 'post' || name === 'swarm_post') && typeof (args.Message ?? args.message ?? args.text ?? args.content) === 'string') {
          const body = String(args.Message ?? args.message ?? args.text ?? args.content).trim();
          if (!body) return;
          const targetRaw = typeof (args.Recipient ?? args.recipient ?? args.to) === 'string' ? String(args.Recipient ?? args.recipient ?? args.to).trim() : '';
          const to = targetRaw ? (targetRaw.startsWith('@') ? targetRaw : `@${targetRaw}`) : '@all';
          const id = `${source.id}:${String(step.step_index ?? 'x')}:${index}`;
          if (!seenPosts.has(id)) {
            seenPosts.add(id);
            posts.push({ id, from: source.handle, to, text: body, timestamp });
          }
        }
      });
    }
  }
  posts.sort((left, right) => (right.timestamp ?? '').localeCompare(left.timestamp ?? ''));

  if (!goal && !tasks && !threads && posts.length === 0) return undefined;
  return { ...(goal ? { goal } : {}), ...(tasks ? { tasks } : {}), ...(threads ? { threads } : {}), posts };
}

/** 查询 Antigravity 主会话名下全部原生子智能体列表与可选 Swarm 总览。 */
export function listAntigravitySubagents(parentSessionId: string): { items: ConversationSubagentSummary[]; swarmOverview?: ConversationSwarmOverview } {
  const rows = collectDescendantRows(parentSessionId);
  const byId = new Map(rows.map((row) => [row.conversation_id, row]));
  const items = rows.map((row) => toSubagentSummary(row, byId, parentSessionId)).sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''));
  const swarmOverview = readAntigravitySwarmOverview(parentSessionId, rows);
  return { items, ...(swarmOverview ? { swarmOverview } : {}) };
}

/** 读取指定 Antigravity 原生子智能体的只读轨迹与单人用量详情。 */
export function readAntigravitySubagentThread(conversationId: string, parentSessionId: string, childSessionId: string): ConversationSubagentThreadSnapshot | null {
  if (!isValidAntigravitySessionId(parentSessionId) || !isValidAntigravitySessionId(childSessionId)) return null;
  const rows = collectDescendantRows(parentSessionId);
  const byId = new Map(rows.map((row) => [row.conversation_id, row]));
  const targetRow = byId.get(childSessionId);
  if (!targetRow) return null;
  const agent = toSubagentSummary(targetRow, byId, parentSessionId);
  const steps = readTranscriptSteps(childSessionId);

  type TurnRecord = ConversationSubagentThreadSnapshot['turns'][number];
  const turns: TurnRecord[] = [];
  let currentTurn: TurnRecord | null = null;
  let lastModel: string | null = null;
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let modelRequests = 0;
  let toolCount = 0;
  let failedTurns = 0;
  let firstTaskInstruction: string | null = null;

  const ensureTurn = (stepIndex: number, timestamp: string | null): TurnRecord => {
    if (!currentTurn) {
      currentTurn = { id: `agy-turn:${childSessionId}:${stepIndex}`, status: 'completed', startedAt: timestamp, completedAt: timestamp, items: [] };
      turns.push(currentTurn);
    }
    if (timestamp) currentTurn.completedAt = timestamp;
    return currentTurn;
  };

  for (const step of steps) {
    const idx = typeof step.step_index === 'number' ? step.step_index : turns.length;
    const type = typeof step.type === 'string' ? step.type.toUpperCase() : '';
    const source = typeof step.source === 'string' ? step.source.toUpperCase() : '';
    const statusRaw = typeof step.status === 'string' ? step.status.toUpperCase() : '';
    const itemStatus: 'in_progress' | 'completed' | 'failed' = statusRaw === 'ERROR' || statusRaw === 'FAILED' ? 'failed' : statusRaw === 'RUNNING' || statusRaw === 'PENDING' ? 'in_progress' : 'completed';
    const timestamp = normalizeIso(step.created_at);
    const content = typeof step.content === 'string' ? step.content.trim() : '';

    if (typeof step.model === 'string' && step.model.trim()) lastModel = step.model.trim();
    if (typeof step.input_tokens === 'number' && Number.isFinite(step.input_tokens) && step.input_tokens > 0) inputTokens += step.input_tokens;
    if (typeof step.cache_read_tokens === 'number' && Number.isFinite(step.cache_read_tokens) && step.cache_read_tokens > 0) cachedInputTokens += step.cache_read_tokens;
    if (typeof step.output_tokens === 'number' && Number.isFinite(step.output_tokens) && step.output_tokens > 0) outputTokens += step.output_tokens;
    if (type === 'PLANNER_RESPONSE') modelRequests += 1;
    if (itemStatus === 'failed') failedTurns += 1;

    if (type === 'USER_INPUT' || source === 'USER_EXPLICIT' || source === 'USER') {
      currentTurn = { id: `agy-turn:${childSessionId}:${idx}`, status: itemStatus, startedAt: timestamp, completedAt: timestamp, items: [] };
      turns.push(currentTurn);
      if (content) {
        if (!firstTaskInstruction) firstTaskInstruction = content;
        currentTurn.items.push({
          id: `agy-step:${idx}:user`,
          turnId: currentTurn.id,
          providerItemId: null,
          type: 'userMessage',
          status: 'completed',
          phase: 'prework',
          text: content,
          payload: { type: 'userMessage' },
          resources: [],
          startedAt: timestamp,
          completedAt: timestamp,
          updatedAt: timestamp ?? '',
        });
      }
      continue;
    }

    if (type === 'SYSTEM_MESSAGE') {
      if (idx === 0 && content && !firstTaskInstruction) firstTaskInstruction = content;
      continue;
    }

    const turn = ensureTurn(idx, timestamp);
    if (typeof step.thinking === 'string' && step.thinking.trim()) {
      turn.items.push({
        id: `agy-step:${idx}:thinking`,
        turnId: turn.id,
        providerItemId: null,
        type: 'reasoning',
        status: itemStatus,
        phase: 'prework',
        text: step.thinking.trim(),
        payload: { type: 'reasoning', summary: [step.thinking.trim()] },
        resources: [],
        startedAt: timestamp,
        completedAt: timestamp,
        updatedAt: timestamp ?? '',
      });
    }

    const toolCalls = Array.isArray(step.tool_calls) ? step.tool_calls.filter(isRecord) : [];
    toolCalls.forEach((call, callIndex) => {
      toolCount += 1;
      const toolName = typeof call.name === 'string' && call.name.trim() ? call.name.trim() : 'tool';
      const args = isRecord(call.args) ? call.args : {};
      turn.items.push({
        id: `agy-step:${idx}:tool:${callIndex}`,
        turnId: turn.id,
        providerItemId: null,
        type: 'dynamicToolCall',
        status: itemStatus,
        phase: 'prework',
        text: toolName,
        payload: { type: 'dynamicToolCall', tool: toolName, toolName, arguments: args },
        resources: [],
        startedAt: timestamp,
        completedAt: timestamp,
        updatedAt: timestamp ?? '',
      });
    });

    if (type === 'PLANNER_RESPONSE' && content) {
      turn.items.push({
        id: `agy-step:${idx}:reply`,
        turnId: turn.id,
        providerItemId: null,
        type: 'agentMessage',
        status: itemStatus,
        phase: toolCalls.length > 0 ? 'prework' : 'final_answer',
        text: content,
        payload: { type: 'agentMessage', phase: toolCalls.length > 0 ? 'prework' : 'final_answer' },
        resources: [],
        startedAt: timestamp,
        completedAt: timestamp,
        updatedAt: timestamp ?? '',
      });
    } else if (itemStatus === 'failed' && typeof step.error === 'string' && step.error.trim()) {
      turn.items.push({
        id: `agy-step:${idx}:error`,
        turnId: turn.id,
        providerItemId: null,
        type: 'agentMessage',
        status: 'failed',
        phase: 'prework',
        text: step.error.trim(),
        payload: { type: 'agentMessage', phase: 'prework' },
        resources: [],
        startedAt: timestamp,
        completedAt: timestamp,
        updatedAt: timestamp ?? '',
      });
    }
  }

  const totalInput = inputTokens + cachedInputTokens;
  const totalTokens = totalInput + outputTokens;
  const cacheHitRate = totalInput > 0 ? calculateCacheHitRate({ inputTokens: totalInput, cachedInputTokens, cacheWriteInputTokens: 0, outputTokens, reasoningOutputTokens: 0, totalTokens }) : null;
  const unavailable = { state: 'unavailable' as const, reason: 'Antigravity 原生子会话未提供此项指标。' };
  const fact = <T>(value: T | null | undefined): { state: 'available'; value: T } | typeof unavailable => (value === null || value === undefined ? unavailable : { state: 'available', value });

  const runtime: SubagentRuntimeDetails = {
    model: fact(lastModel),
    effort: unavailable,
    serviceTier: unavailable,
    usage: {
      serviceTier: unavailable,
      totalTokens: totalTokens > 0 ? fact(totalTokens) : unavailable,
      inputTokens: totalInput > 0 ? fact(totalInput) : unavailable,
      outputTokens: outputTokens > 0 ? fact(outputTokens) : unavailable,
      reasoningOutputTokens: unavailable,
      contextTokens: unavailable,
      contextWindow: unavailable,
      cacheHitRate: fact(cacheHitRate),
      apiEquivalentUsd: unavailable,
      priceCoverage: unavailable,
      pricingCatalogDate: unavailable,
      pricingSourceUrls: unavailable,
      historyComplete: fact(steps.length > 0),
    },
    performance: { latestOutputTokensPerSecond: unavailable, latestFirstVisibleResponseMs: unavailable, cumulativeProcessedDurationMs: unavailable },
    activity: {
      turnCount: fact(turns.length),
      modelRequestCount: fact(modelRequests),
      toolOrCommandCount: fact(toolCount),
      retryCount: unavailable,
      failedTurnCount: fact(failedTurns),
    },
    changeSummary: unavailable,
    environment: {
      cwd: unavailable,
      branch: unavailable,
      nativeSessionId: fact(childSessionId),
      nativeSessionPath: fact(transcriptPath(childSessionId)),
    },
  };

  return {
    conversationId,
    parentThreadId: parentSessionId,
    agent,
    taskInstruction: firstTaskInstruction
      ? { state: 'available', text: firstTaskInstruction, source: 'provider_thread_source', reason: null }
      : { state: 'unavailable', text: null, source: null, reason: '当前子会话轨迹未记录首发任务指令。' },
    inheritedContext: agent.preview ? { state: 'available', text: agent.preview, source: 'provider_thread_preview', reason: null } : { state: 'unavailable', text: null, source: null, reason: '暂无子会话摘要。' },
    historyBoundary: {
      state: 'confirmed',
      createdAt: turns[0]?.startedAt ?? agent.updatedAt,
      ownedTurnCount: turns.length,
      hiddenInheritedTurnCount: 0,
      hiddenAmbiguousTurnCount: 0,
      reason: null,
    },
    runtime,
    turns,
  };
}

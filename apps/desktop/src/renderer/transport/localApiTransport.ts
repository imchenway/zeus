import { commandEnvelopeSchemaGeneration, normalizePerformanceTraceIdentity, parseCommandEnvelope, parseWorktreeCleanupConfirmation, userFacingErrorCause, type UserFacingErrorCause, type WorktreeCleanupConfirmation } from '@zeus/shared';
import { currentConversationNavigationTraceId, markConversationNavigationSnapshotSettled } from '../performanceTraceContext.js';
import { prepareRendererCommandRequest, settleRendererCommandRequest, type RendererCommandPayload } from '../commandRequest.js';
import type { CommandEnvelope } from '@zeus/shared';

/**
 * Renderer 各 bounded context 共享的公开传输端口。
 *
 * 业务 client 只能看到版本化 JSON/Blob 请求能力，不掌握 token、端口刷新、重试、
 * trace 或 Electron Main 生命周期；这些横切策略由此文件的唯一实现负责。
 */
export interface LocalApiTransport {
  readonly protocol: 'zeus-local-api-v1';
  request<T>(path: string, init?: LocalApiRequestInit): Promise<T>;
  requestBlob(path: string): Promise<Blob>;
  requestStream<T>(path: string, init: RequestInit, onEvent: (event: T) => void): Promise<void>;
  connectEvents<T>(onEvent: (event: T) => void, options?: { path?: string; afterEventId?: string; conversationId?: string; afterSequence?: number; syncStreamGeneration?: string }): WebSocket;
}

/** 调用方可关联一次界面操作；HTTP trace 的校验与传递仍由统一传输层负责。 */
export interface LocalApiRequestInit extends RequestInit {
  /** 已生成的规范 trace 身份只用于日志关联，不作为幂等键或自动重试授权。 */
  traceId?: string;
  /** 仅携带请求头幂等键的旧接口复用同一命令身份，不把该信封发到业务正文。 */
  commandEnvelope?: CommandEnvelope<RendererCommandPayload>;
  /** 会话发送控制器已有接纳期限，保留底层请求以接收迟到的确定回执。 */
  waitForLateReceipt?: boolean;
}

export interface LocalApiConnection {
  baseUrl: string;
  apiToken: string;
}

export interface ZeusClientPerformanceSpan {
  traceId: string;
  attempt: number;
  operation: string;
  statusCode: number | null;
  success: boolean;
  durationMs: number;
  responseWaitMs: number | null;
  responseParseMs: number | null;
  responseBytes: number | null;
  serverDurationMs: number | null;
  responseTraceMatched: boolean | null;
  completedAt: string;
}

export class ZeusApiError extends Error {
  /** 服务端要求再次读取前等待的毫秒数，重读策略由业务恢复流程决定。 */
  readonly retryAfterMs?: number;
  readonly status: number;
  readonly error: string | null;
  readonly recoveryRequired: boolean;
  /** 清理确认 409 响应附带的受影响工作区事实。 */
  readonly cleanupConfirmation?: WorktreeCleanupConfirmation;
  /** 服务端包装错误中的原始原因。 */
  override readonly cause?: UserFacingErrorCause;

  constructor(input: { status: number; error?: string | null; message: string; recoveryRequired?: boolean; cleanupConfirmation?: WorktreeCleanupConfirmation; cause?: UserFacingErrorCause; retryAfterMs?: number }) {
    super(input.message);
    this.name = 'ZeusApiError';
    this.status = input.status;
    this.error = input.error ?? null;
    this.recoveryRequired = input.recoveryRequired ?? false;
    if (input.cleanupConfirmation) this.cleanupConfirmation = input.cleanupConfirmation;
    if (input.cause) this.cause = userFacingErrorCause(input.cause);
    if (input.retryAfterMs !== undefined) this.retryAfterMs = input.retryAfterMs;
  }
}

const localApiReadTimeoutMs = 8_000;
/** 写操作只限制界面等待回执的时间，超时不代表后台未执行，单位毫秒。 */
const localApiWriteAcceptanceTimeoutMs = 20_000;

/** 写入后的传输中断必须保留原操作身份，不能被当作明确拒绝。 */
class LocalApiWriteOutcomeUnknownError extends Error {
  /** 显示送达待核对状态，避免把超时当作明确写入失败。 */
  readonly code = 'ZEUS_LOCAL_API_WRITE_OUTCOME_UNKNOWN';
  constructor(cause: unknown) {
    super('暂未取得操作结果，操作可能已执行。请先核对状态，再重试原操作。', { cause });
    this.name = 'LocalApiWriteOutcomeUnknownError';
  }
}
/** 任务推送预检超时后恢复手动重试，不能继续占用任务详情主按钮。 */
const localApiTaskPushCapabilitiesTimeoutMs = 5_000;
/** 主动程序检测包含终端环境、版本和能力三段有界探针，预留完整返回时间。 */
const localApiAdapterCheckTimeoutMs = 20_000;
/** 禅道读取含一次登录和远端查询，覆盖服务端最长 12 秒加 24 秒的等待。 */
const localApiZentaoReadTimeoutMs = 40_000;

/** 读取超时保留脱敏路由与同次 HTTP 请求的 trace 身份，供服务端日志关联。 */
class LocalApiReadTimeoutError extends Error {
  /** 沿用稳定错误码，保持现有提示与手动重读策略。 */
  readonly code = 'ZEUS_LOCAL_API_READ_TIMEOUT';

  /** 诊断详情只包含路由模板和已校验的 trace，不包含查询参数。 */
  constructor(path: string, traceId: string) {
    super(`Zeus 本地服务读取超时：GET ${apiRouteTemplate(path)}；traceId=${traceId}`);
    this.name = 'LocalApiReadTimeoutError';
  }
}

export function createLocalApiTransport(options: {
  getConnection(): LocalApiConnection;
  getRequestConnection?: () => LocalApiConnection | Promise<LocalApiConnection>;
  refreshConnection?: () => Promise<LocalApiConnection>;
  onPerformanceSpan?: (span: ZeusClientPerformanceSpan) => void;
}): LocalApiTransport & { disconnectEvents: () => void } {
  const getRequestConnection = options.getRequestConnection ?? options.getConnection;
  const sockets = new Set<WebSocket>();
  const request = async <T>(path: string, init?: LocalApiRequestInit): Promise<T> => {
    /** 诊断属性只映射到既有 trace 头，不进入业务正文或 fetch 扩展参数。 */
    const { traceId: suppliedTraceId, commandEnvelope, waitForLateReceipt, ...rawRequestInit } = init ?? {};
    const requestInit = await prepareRendererCommandRequest(path, rawRequestInit, commandEnvelope);
    const idempotencyKey = new Headers(requestInit.headers).get('idempotency-key');
    /** 复用共享身份校验，避免任意正文经请求头进入服务端日志。 */
    const traceId = normalizePerformanceTraceIdentity(suppliedTraceId) ?? createClientTraceId(path);
    let completedSuccessfully = false;
    try {
      try {
        const result = await requestOnce<T>(await getRequestConnection(), path, requestInit, traceId, 1, options.onPerformanceSpan, waitForLateReceipt);
        await settleRendererCommandRequest(idempotencyKey);
        completedSuccessfully = true;
        return result;
      } catch (error) {
        // 无回执保护的写请求结果未知时不能自动重放。
        const method = (init?.method ?? 'GET').toUpperCase();
        const replayable = method === 'GET' || method === 'HEAD' || Boolean(idempotencyKey);
        if (!replayable || !shouldRefreshLocalApiConnection(error) || !options.refreshConnection) throw error;
        // 一个逻辑请求最多刷新一次 Main 提供的端口/token，禁止在 context client 内自建重试循环。
        const refreshed = await options.refreshConnection();
        const result = await requestOnce<T>(refreshed, path, requestInit, traceId, 2, options.onPerformanceSpan, waitForLateReceipt);
        await settleRendererCommandRequest(idempotencyKey);
        completedSuccessfully = true;
        return result;
      }
    } catch (error) {
      if (error instanceof ZeusApiError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status) && !error.recoveryRequired) await settleRendererCommandRequest(idempotencyKey);
      throw error;
    } finally {
      // 重连的两个网络 attempt 属于同一个逻辑请求；只有最终结果才能结束 Snapshot 导航阶段。
      markConversationNavigationSnapshotSettled(traceId, path, completedSuccessfully);
    }
  };

  const requestBlob = async (path: string): Promise<Blob> => {
    const traceId = createClientTraceId(path);
    let connection = await getRequestConnection();
    let attempt = 1;
    while (true) {
      const startedAt = performance.now();
      let response: Response | null = null;
      try {
        const blob = await runWithRequestTimeout(
          {
            headers: {
              authorization: `Bearer ${connection.apiToken}`,
              'x-zeus-trace-id': traceId,
            },
          },
          path,
          traceId,
          async (timedInit) => {
            response = await fetch(`${connection.baseUrl}${path}`, timedInit);
            if (!response.ok) throw await responseError(response, path);
            return response.blob();
          },
        );
        recordClientPerformanceSpan(options.onPerformanceSpan, blobPerformanceSpan(response, traceId, attempt, startedAt, true));
        return blob;
      } catch (error) {
        if (error instanceof Error) Object.assign(error, { traceId, operation: `GET ${path.split('?')[0]}` });
        recordClientPerformanceSpan(options.onPerformanceSpan, blobPerformanceSpan(response, traceId, attempt, startedAt, false));
        if (attempt !== 1 || !shouldRefreshLocalApiConnection(error) || !options.refreshConnection) throw error;
        connection = await options.refreshConnection();
        attempt = 2;
      }
    }
  };

  const connectEvents = <T>(onEvent: (event: T) => void, eventOptions?: { path?: string; afterEventId?: string; conversationId?: string; afterSequence?: number; syncStreamGeneration?: string }): WebSocket => {
    const connection = options.getConnection();
    /** 领域事件端点共用本机认证，不允许把令牌发送到其他主机。 */
    const path = eventOptions?.path ?? '/api/events';
    if (!path.startsWith('/api/') || path.includes('\\')) throw new Error('本机事件路径无效。');
    const wsUrl = new URL(`${connection.baseUrl.replace(/^http/u, 'ws')}${path}`);
    if (eventOptions?.afterEventId) wsUrl.searchParams.set('afterEventId', eventOptions.afterEventId);
    if (eventOptions?.conversationId) wsUrl.searchParams.set('conversationId', eventOptions.conversationId);
    if (eventOptions?.afterSequence !== undefined) wsUrl.searchParams.set('afterSequence', String(eventOptions.afterSequence));
    if (eventOptions?.syncStreamGeneration) wsUrl.searchParams.set('syncStreamGeneration', eventOptions.syncStreamGeneration);
    const socket = new WebSocket(wsUrl.toString(), buildZeusWebSocketProtocol(connection.apiToken));
    sockets.add(socket);
    socket.addEventListener('close', () => sockets.delete(socket), { once: true });
    socket.addEventListener('message', (message) => {
      void decodeWebSocketMessage(message.data).then((text) => {
        if (!text) return;
        onEvent(JSON.parse(text) as T);
      });
    });
    return socket;
  };

  const requestStream = async <T>(path: string, init: RequestInit, onEvent: (event: T) => void): Promise<void> => {
    const connection = await getRequestConnection();
    /** 流式请求与普通请求一样保留可关联的故障身份。 */
    const traceId = createClientTraceId(path);
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${connection.apiToken}`);
    headers.set('content-type', 'application/json');
    headers.set('x-zeus-trace-id', traceId);
    // 生成请求不可自动重放；超时覆盖整个响应流。
    const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000);
    const response = await fetch(`${connection.baseUrl}${path}`, { ...init, headers, signal }).catch((error: unknown) => {
      if (error instanceof Error) Object.assign(error, { traceId, operation: `${init.method ?? 'GET'} ${path.split('?')[0]}` });
      throw error;
    });
    if (!response.ok) throw await responseError(response, path);
    if (!response.body) throw new Error('生成响应为空。');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        pending += decoder.decode(value, { stream: !done });
        if (pending.length > 1_000_000) throw new Error('生成响应过大。');
        let end: number;
        while ((end = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (line.trim()) onEvent(JSON.parse(line) as T);
        }
        if (done) break;
      }
      if (pending.trim()) onEvent(JSON.parse(pending) as T);
    } catch (error) {
      if (error instanceof Error) Object.assign(error, { traceId, operation: `${init.method ?? 'GET'} ${path.split('?')[0]}`, statusCode: response.status });
      throw error;
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  };
  return {
    protocol: 'zeus-local-api-v1',
    request,
    requestBlob,
    requestStream,
    connectEvents,
    disconnectEvents: () => {
      // 会话和工作台各自由原有订阅者按游标续接。
      for (const socket of sockets) socket.close();
    },
  };
}

/** 将受耐久回执保护的命令身份传给公共传输层；普通写请求不获得自动重放资格。 */
export function jsonRequest(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body: unknown): RequestInit {
  /** 序列化原请求一次，重连重发保持正文和所有命令身份完全相同。 */
  const serializedBody = JSON.stringify(body);
  /** 只识别产品现有信封，不把普通业务字段误当成幂等回执。 */
  const command = typeof body === 'object' && body !== null && 'command' in body ? body.command : null;
  if (typeof command === 'object' && command !== null && 'schemaGeneration' in command && command.schemaGeneration === commandEnvelopeSchemaGeneration) {
    /** 完整校验后复用原键，不为重试创建新操作。 */
    const envelope = parseCommandEnvelope(command);
    return { method, body: serializedBody, headers: { 'idempotency-key': envelope.idempotencyKey } };
  }
  return { method, body: serializedBody };
}

async function requestOnce<T>(
  connection: LocalApiConnection,
  path: string,
  init: RequestInit | undefined,
  traceId: string,
  attempt: number,
  observer: ((span: ZeusClientPerformanceSpan) => void) | undefined,
  waitForLateReceipt = false,
): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('authorization', `Bearer ${connection.apiToken}`);
  headers.set('x-zeus-trace-id', traceId);
  if (init?.body) headers.set('content-type', 'application/json');
  const startedAt = performance.now();
  const readState: { response: Response | null; responseReceivedAt: number | null } = {
    response: null,
    responseReceivedAt: null,
  };
  let completedSuccessfully = false;
  try {
    const result = await runWithRequestTimeout(
      { ...init, headers },
      path,
      traceId,
      async (timedInit) => {
        readState.response = await fetch(`${connection.baseUrl}${path}`, timedInit);
        readState.responseReceivedAt = performance.now();
        if (!readState.response.ok) throw await responseError(readState.response, path);
        if (readState.response.status === 204 || readState.response.headers.get('content-length') === '0') return undefined as T;
        return (await readState.response.json()) as T;
      },
      waitForLateReceipt,
    );
    completedSuccessfully = true;
    return result;
  } catch (error) {
    const failure = !['GET', 'HEAD'].includes((init?.method ?? 'GET').toUpperCase()) && !(error instanceof ZeusApiError) && !(error instanceof LocalApiWriteOutcomeUnknownError) ? new LocalApiWriteOutcomeUnknownError(error) : error;
    // 错误沿用原身份和原因，补上同次请求的关联信息供故障报告取证。
    if (failure instanceof Error) Object.assign(failure, { traceId, operation: `${init?.method ?? 'GET'} ${path.split('?')[0]}`, ...(readState.response ? { statusCode: readState.response.status } : {}) });
    throw failure;
  } finally {
    const completedAt = performance.now();
    const response = readState.response;
    const responseReceivedAt = readState.responseReceivedAt;
    recordClientPerformanceSpan(observer, {
      traceId,
      attempt,
      operation: apiRouteFamily(path, init?.method),
      statusCode: response?.status ?? null,
      success: completedSuccessfully,
      durationMs: roundClientMetric(completedAt - startedAt),
      responseWaitMs: responseReceivedAt === null ? null : roundClientMetric(responseReceivedAt - startedAt),
      responseParseMs: responseReceivedAt === null ? null : roundClientMetric(completedAt - responseReceivedAt),
      responseBytes: parseNonNegativeIntegerHeader(response?.headers.get('content-length') ?? null),
      serverDurationMs: parseServerDuration(response?.headers.get('server-timing') ?? null),
      responseTraceMatched: response ? response.headers.get('x-zeus-trace-id') === traceId : null,
      completedAt: new Date().toISOString(),
    });
  }
}

async function responseError(response: Response, path: string): Promise<ZeusApiError> {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
    message?: string;
    recoveryRequired?: boolean;
    cause?: UserFacingErrorCause;
    operation?: { status?: string };
  } | null;
  const recoveryRequired = payload?.recoveryRequired === true || payload?.error === 'ZEUS_IDEMPOTENCY_RECOVERY_REQUIRED' || payload?.operation?.status === 'recovery_required';
  const cleanupConfirmation = payload?.error === 'ZEUS_TASK_WORKTREE_CLEANUP_CONFIRMATION_REQUIRED' || payload?.error === 'ZEUS_CONVERSATION_WORKTREE_CLEANUP_CONFIRMATION_REQUIRED' ? parseWorktreeCleanupConfirmation(payload) : undefined;
  return Object.assign(
    new ZeusApiError({
      status: response.status,
      error: payload?.error,
      ...(cleanupConfirmation ? { cleanupConfirmation } : {}),
      ...(payload?.cause ? { cause: userFacingErrorCause(payload.cause) } : {}),
      message: payload?.message ?? `Zeus local API request failed: ${path} ${response.status}`,
      recoveryRequired,
      retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
    }),
    { traceId: response.headers.get('x-zeus-trace-id') ?? undefined, operation: path, statusCode: response.status },
  );
}

/** 同时支持 HTTP 秒数与日期；无效提示交由会话恢复流程采用默认间隔。 */
function parseRetryAfterMs(value: string | null): number | undefined {
  if (!value?.trim()) return undefined;
  /** 纯数字是秒数，其余按 HTTP 日期解释。 */
  const milliseconds = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
  return Number.isFinite(milliseconds) && milliseconds >= 0 ? milliseconds : undefined;
}

function blobPerformanceSpan(response: Response | null, traceId: string, attempt: number, startedAt: number, success: boolean): ZeusClientPerformanceSpan {
  const completedAt = performance.now();
  return {
    traceId,
    attempt,
    operation: 'GET /api/blob',
    statusCode: response?.status ?? null,
    success,
    durationMs: roundClientMetric(completedAt - startedAt),
    responseWaitMs: null,
    responseParseMs: null,
    responseBytes: parseNonNegativeIntegerHeader(response?.headers.get('content-length') ?? null),
    serverDurationMs: parseServerDuration(response?.headers.get('server-timing') ?? null),
    responseTraceMatched: response ? response.headers.get('x-zeus-trace-id') === traceId : null,
    completedAt: new Date().toISOString(),
  };
}

export function isLikelyLocalServerConnectionError(error: unknown): boolean {
  if (error instanceof LocalApiWriteOutcomeUnknownError) return isLikelyLocalServerConnectionError(error.cause);
  // 持久化升级交接中的 503 表示当前连接正在退出，不是业务失败。刷新 Main
  // 提供的连接并复用同一逻辑读取一次，避免把瞬时交接窗口展示成 Git/会话错误。
  if (error instanceof ZeusApiError) return error.error === 'ZEUS_EXECUTION_HOST_DRAINING';
  if (error instanceof LocalApiReadTimeoutError) return true;
  if (error instanceof TypeError) return true;
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: unknown }).code;
  if (typeof code === 'string' && ['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'].includes(code)) return true;
  return /fetch failed|failed to fetch|networkerror|connection refused|connection reset/iu.test(error.message);
}

/** 已进入读取超时的请求不能靠刷新连接恢复，自动重放只会重复后端工作并延长按钮占用。 */
function shouldRefreshLocalApiConnection(error: unknown): boolean {
  return !(error instanceof LocalApiReadTimeoutError) && isLikelyLocalServerConnectionError(error);
}

/** 回执期限覆盖响应头和正文；写入超时只报告结果未知，不撤销远端操作。 */
async function runWithRequestTimeout<T>(init: RequestInit, path: string, traceId: string, operation: (timedInit: RequestInit) => Promise<T>, waitForLateReceipt = false): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  /** 故障轨迹从请求开始即保存，挂起的请求也能关联到最后一个操作。 */
  const startedAt = performance.now();
  /** 路由已移除查询和业务编号，轨迹不包含请求头或正文。 */
  const details = { operation: `${method} ${apiRouteTemplate(path)}` };
  if (typeof window !== 'undefined') window.zeus?.reportFaultBreadcrumb?.({ event: 'local_api.request_started', context: { traceId }, details });
  /** 无论成功或中断都记录结束，不改变写操作结果未知和迟到回执语义。 */
  const finished = (): void => {
    if (typeof window !== 'undefined') window.zeus?.reportFaultBreadcrumb?.({ event: 'local_api.request_finished', context: { traceId }, details: { ...details, durationMs: performance.now() - startedAt } });
  };
  if (waitForLateReceipt && method !== 'GET' && method !== 'HEAD') return operation(init).finally(finished);

  /** 主动检测和禅道读取保留完整等待时间；任务推送入口优先快速恢复用户操作。 */
  const timeoutMs =
    method !== 'GET' && method !== 'HEAD'
      ? localApiWriteAcceptanceTimeoutMs
      : /^\/api\/runtime\/adapters\/[^/?]+\/check(?:\?.*)?$/.test(path)
        ? localApiAdapterCheckTimeoutMs
        : /^\/api\/projects\/[^/?]+\/codex-task-push-capabilities(?:\?.*)?$/.test(path)
          ? localApiTaskPushCapabilitiesTimeoutMs
          : /^\/api\/zentao-instances(?:\/|$)/u.test(path)
            ? localApiZentaoReadTimeoutMs
            : localApiReadTimeoutMs;
  const controller = new AbortController();
  const callerSignal = init.signal;
  let timedOut = false;
  const forwardAbort = (): void => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) forwardAbort();
  else callerSignal?.addEventListener('abort', forwardAbort, { once: true });
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    // 超时覆盖响应头和正文解析，避免本地服务只返回响应头后让 JSON/Blob 读取永久悬挂。
    return await operation({ ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) throw method === 'GET' || method === 'HEAD' ? new LocalApiReadTimeoutError(path, traceId) : new LocalApiWriteOutcomeUnknownError(error);
    throw error;
  } finally {
    finished();
    globalThis.clearTimeout(timer);
    callerSignal?.removeEventListener('abort', forwardAbort);
  }
}

function createClientTraceId(path: string): string {
  const conversationNavigationTraceId = currentConversationNavigationTraceId(path);
  if (conversationNavigationTraceId) return conversationNavigationTraceId;
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
}

/** 诊断保留小写路由段，含编号或编码字符的段替换为参数占位；查询参数不进入模板。 */
function apiRouteTemplate(path: string): string {
  try {
    const segments = new URL(path, 'http://127.0.0.1').pathname.split('/').filter(Boolean);
    return segments[0] === 'api' ? `/${segments.map((segment) => (/^[a-z]+(?:-[a-z]+)*$/u.test(segment) ? segment : ':id')).join('/')}` : '/api/unknown';
  } catch {
    return '/api/unknown';
  }
}

function apiRouteFamily(path: string, method?: string): string {
  let pathname = '/api/unknown';
  try {
    pathname = new URL(path, 'http://127.0.0.1').pathname;
  } catch {
    // 无效相对 URL 只进入 unknown 家族，不把原始值写入性能投影。
  }
  const segments = pathname.split('/').filter(Boolean);
  const family = segments[0] === 'api' && segments[1] ? `/api/${segments[1]}` : '/api/unknown';
  return `${(method ?? 'GET').toUpperCase()} ${family}`;
}

function recordClientPerformanceSpan(observer: ((span: ZeusClientPerformanceSpan) => void) | undefined, span: ZeusClientPerformanceSpan): void {
  try {
    performance.measure('zeus.api.request', {
      start: Math.max(0, performance.now() - span.durationMs),
      duration: span.durationMs,
      detail: span,
    });
  } catch {
    // Performance Timeline 不可用不影响 API 结果；显式 observer 仍可接收同一 span。
  }
  try {
    observer?.(span);
  } catch {
    // 诊断观察者不能改变产品请求的成功或失败语义。
  }
}

function parseNonNegativeIntegerHeader(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parseServerDuration(value: string | null): number | null {
  if (!value) return null;
  const match = /(?:^|,)\s*zeus_core;dur=([0-9]+(?:\.[0-9]+)?)/u.exec(value);
  if (!match?.[1]) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? roundClientMetric(parsed) : null;
}

function roundClientMetric(value: number): number {
  return Math.round(value * 100) / 100;
}

async function decodeWebSocketMessage(data: MessageEvent['data']): Promise<string | null> {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
  if (data && typeof data === 'object' && 'text' in data && typeof data.text === 'function') return data.text();
  return null;
}

function buildZeusWebSocketProtocol(apiToken: string): string {
  if (typeof Buffer !== 'undefined') return `zeus-token.${Buffer.from(apiToken, 'utf8').toString('base64url')}`;
  const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(apiToken)))
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
  return `zeus-token.${encoded}`;
}

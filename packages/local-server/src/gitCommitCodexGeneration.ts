import { lowestTextReasoningEffort, parseModelRef, redactUserFacingErrorDetails, type CodexServiceTierId } from '@zeus/shared';
import { createCodexAppServerManager, type CodexAppServerManager } from '@zeus/ai-runtime';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGitCommitPrompt, normalizeGitCommitMessage, type GitCommitMessageInput } from './gitCommitMessageGeneration.js';

/** 提交说明与输入建议共用轻量传输，不接入主会话。 */
function textManager(codexHome: string) {
  return createCodexAppServerManager({
    codexHome,
    lightweightGeneration: true,
    onDiagnostic: ({ stderrSummary }) => {
      const categories = ['stream', 'timeout', 'connection', 'reconnect', '401', '403', '429', 'error'].filter((word) => stderrSummary.toLowerCase().includes(word));
      if (categories.length) console.info(JSON.stringify({ event: 'git_commit_transport_diagnostic', categories }));
    },
  });
}

/** 提交说明保留原有校验和回执，池实例不与输入建议共享。 */
export function createCommitCodexPool() {
  return createCodexGenerationPool(generateCodexCommitMessage);
}

/** 输入建议租用自己的轻量进程，每次仍创建独立临时线程。 */
export function createCodexTextPool() {
  return createCodexGenerationPool(generateCodexText);
}

/** 两种纯文本生成复用同一租用实现，实例之间的取消和关闭互不影响。 */
function createCodexGenerationPool<Input, Result>(generate: (input: Input, options: CodexTextGenerationOptions) => Promise<Result>) {
  /** 空闲进程按实际宿主身份分组。 */
  const idle = new Map<string, { manager: CodexAppServerManager; timer: ReturnType<typeof setTimeout> }>();
  /** 关闭宿主时包括仍在运行或预热的进程。 */
  const all = new Set<CodexAppServerManager>();
  /** 同一身份只预热一次。 */
  const warming = new Map<string, Promise<void>>();
  /** 关闭后禁止再次借出进程。 */
  let closed = false;
  /** 仅在池未关闭、进程就绪且空闲名额未满时放回池，否则关闭子进程。 */
  const parkIdle = (key: string, manager: CodexAppServerManager) => {
    if (!closed && !idle.has(key) && idle.size < 2 && manager.getState().type === 'ready') {
      const timer = setTimeout(() => {
        idle.delete(key);
        all.delete(manager);
        void manager.close().catch(() => {});
      }, 10 * 60_000);
      timer.unref();
      idle.set(key, { manager, timer });
      return;
    }
    all.delete(manager);
    void manager.close().catch(() => {});
  };
  const warm = (options: { commandPath: string; codexHome: string; externalAgentHome?: string }) => {
    const key = JSON.stringify([options.commandPath, options.codexHome, options.externalAgentHome]);
    if (closed || idle.has(key)) return Promise.resolve();
    const existing = warming.get(key);
    if (existing) return existing;
    if (all.size >= 2) return Promise.resolve();
    const manager = textManager(options.codexHome);
    all.add(manager);
    const promise = (async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          manager.ensureReady(options),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error('提交生成服务预热超时。')), 25_000);
          }),
        ]);
        parkIdle(key, manager);
      } catch (error) {
        all.delete(manager);
        await manager.close();
        throw error;
      } finally {
        clearTimeout(timeout);
        warming.delete(key);
      }
    })();
    warming.set(key, promise);
    return promise;
  };
  return {
    /** 只预热本实例拥有的空闲进程，不借用主会话或其他功能的连接。 */
    warm,
    /** 独占租用不共享线程；启动期与单次取消解耦，取消后仅在后台确认轮次干净结束才归还空闲池。 */
    async generate(input: Input, options: CodexTextGenerationOptions) {
      if (closed) throw new Error('文本生成服务正在关闭。');
      /** 身份变化不能沿用另一宿主的账号或命令。 */
      const key = JSON.stringify([options.commandPath, options.codexHome, options.externalAgentHome]);
      if (!idle.has(key) && !warming.has(key) && all.size < 2) {
        void warm(options).catch(() => undefined);
      }
      const pendingWarm = warming.get(key);
      if (pendingWarm) {
        await raceAbortSignal(pendingWarm, options.signal);
      }
      options.signal?.throwIfAborted();
      if (closed) throw new Error('文本生成服务正在关闭。');
      /** 从池中取出后不可再被其他请求借用。 */
      const cached = idle.get(key);
      if (cached) {
        clearTimeout(cached.timer);
        idle.delete(key);
      }
      /** 耗时日志只记录是否复用，不包含正文或账号。 */
      options.onReuse?.(cached?.manager.getState().type === 'ready');
      /** 没有空闲进程时才冷启动。 */
      const manager = cached?.manager ?? textManager(options.codexHome);
      all.add(manager);
      /** 只有成功或后台优雅排空确认干净的进程才归还。 */
      let reusable = false;
      const pendingDrain: { current: Promise<boolean> | null } = { current: null };
      try {
        /** 具体生成函数保留自己的文本校验和输出合同。 */
        const result = await generate(input, {
          ...options,
          manager,
          keepAlive: true,
          onCancelDrain: (drain) => {
            pendingDrain.current = drain;
          },
        });
        reusable = true;
        return result;
      } finally {
        if (reusable) {
          parkIdle(key, manager);
        } else if (pendingDrain.current && !closed) {
          void pendingDrain.current
            .then((clean) => {
              if (clean) parkIdle(key, manager);
              else {
                all.delete(manager);
                void manager.close().catch(() => {});
              }
            })
            .catch(() => {
              all.delete(manager);
              void manager.close().catch(() => {});
            });
        } else {
          all.delete(manager);
          await manager.close();
        }
      }
    },
    /** 关闭只回收本实例的进程与空闲计时器。 */
    async close() {
      closed = true;
      for (const entry of idle.values()) clearTimeout(entry.timer);
      idle.clear();
      await Promise.all([...all].map((manager) => manager.close()));
      all.clear();
    },
  };
}

/** 独立文本生成只接受服务端准备的指令和正文。 */
export interface CodexTextGenerationInput {
  /** 已登录 Codex 目录中的完整模型身份。 */
  modelRef: string;
  /** 当前生成场景的固定系统规则。 */
  system: string;
  /** 当前生成场景提供的有界材料。 */
  prompt: string;
  /** 行内后缀需要保留衔接空格与换行；其他调用沿用首尾清理。 */
  preserveWhitespace?: boolean;
  /** 可选的目录推理档位；调用前再次核对支持范围。 */
  effort?: string;
  /** 输入建议没有指定档位时，从实际生成进程的目录中选择最低推理深度。 */
  useLowestEffort?: boolean;
  /** 不传时使用标准速度，调用方可按模型目录选择加速档位。 */
  serviceTier?: CodexServiceTierId | null;
}

/** 调用方控制独立进程身份、取消和反馈，不改变 Provider 配置。 */
export interface CodexTextGenerationOptions {
  /** 当前工作树使用的真实 Codex 命令。 */
  commandPath: string;
  /** 当前宿主拥有的独立 Codex 数据目录。 */
  codexHome: string;
  /** 当前宿主明确授权的外部资源目录。 */
  externalAgentHome?: string;
  /** 纯文本生成池可以复用传输，但临时会话始终隔离。 */
  manager?: CodexAppServerManager;
  /** 每阶段等待上限；总时限由调用方 AbortSignal 控制。 */
  timeoutMs?: number;
  /** 只在成功时允许调用方回收传输进程。 */
  keepAlive?: boolean;
  /** 输入、设置变化或 HTTP 断开时取消独立生成。 */
  signal?: AbortSignal;
  /** 输入建议在首次重连错误时结束；提交说明保持既有行为。 */
  stopOnRetry?: boolean;
  /** 原始文本增量由具体场景统一清理。 */
  onText?: (text: string) => void;
  /** 保留提交说明已有的阶段反馈。 */
  onProgress?: (stage: string, elapsedMs: number) => void;
  /** 记录冷启动或进程复用，不暴露提示词。 */
  onReuse?: (reused: boolean) => void;
  /** 内部池回收钩子：单次取消后在后台排空轮次，返回 true 时才可归还空闲进程。 */
  onCancelDrain?: (drain: Promise<boolean>) => void;
}

/** 提交说明保留原有校验、单行长度和流式预览，共用独立文本生成。 */
export async function generateCodexCommitMessage(input: GitCommitMessageInput, options: CodexTextGenerationOptions): Promise<{ message: string; model: string }> {
  if (!input.files.length || !input.stagedDiff.trim() || !input.modelRef?.startsWith('codex:')) throw new Error('请选择 Codex 模型并暂存需要提交的改动。');
  /** 只把已准备的提交材料送入临时线程。 */
  const result = await generateCodexText(
    { ...buildGitCommitPrompt(input), modelRef: input.modelRef, effort: input.effort, serviceTier: input.serviceTier },
    {
      ...options,
      onText: options.onText ? (text) => options.onText?.(normalizeGitCommitMessage(text)) : undefined,
    },
  );
  /** 最终结果与已有预览遵循相同的单行、长度约束。 */
  const message = normalizeGitCommitMessage(result.text);
  if (!message) throw new Error('Codex 未返回有效的提交说明，请重试。');
  return { message, model: result.model };
}

/** 使用独立临时会话生成文本；工具或交互请求立即判失败并关闭进程。 */
export async function generateCodexText(input: CodexTextGenerationInput, options: CodexTextGenerationOptions): Promise<{ text: string; model: string }> {
  /** 完整模型身份不能隐式降级到其他模型。 */
  const reference = parseModelRef(input.modelRef);
  const modelId = reference?.sourceId === 'codex' ? reference.modelId : null;
  if (!modelId) throw new Error('请选择可用的 Codex 模型。');
  /** 建议和提交说明均采用已有轻量传输管理器。 */
  const manager = options.manager ?? textManager(options.codexHome);
  /** 临时空目录与项目文件分开，结束时删除。 */
  const cwd = await mkdtemp(join(tmpdir(), 'zeus-text-'));
  let threadId = '';
  let unsubscribe = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let succeeded = false;
  let cancelled = false;
  let signalCancelled = false;
  let transportBroken = false;
  const turnStart: { current: Promise<{ id: string }> | null } = { current: null };
  let turnCompleted = false;
  let notifyTurnSettled: (() => void) | null = null;
  let runPromise: Promise<unknown> | null = null;
  let handedOffToDrain = false;
  let abort = () => {};
  const startedAt = performance.now();
  let stage = '初始化服务';
  const progress = (next: string) => {
    stage = next;
    options.onProgress?.(stage, Math.round(performance.now() - startedAt));
  };
  let rejectWait: (error: Error) => void = () => {};
  const armTimeout = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      cancelled = true;
      rejectWait(Object.assign(new Error(`Codex ${stage}超时，请重试。`), { code: 'ZEUS_CODEX_RPC_TIMEOUT' }));
    }, ms);
  };
  try {
    const timeout = new Promise<never>((_, reject) => {
      rejectWait = reject;
      abort = () => {
        signalCancelled = true;
        cancelled = true;
        reject(new Error('文本生成已取消。'));
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      armTimeout(options.timeoutMs ?? 25_000);
    });
    const run = async () => {
      progress('初始化服务');
      const capabilities = await manager.ensureReady({ commandPath: options.commandPath, ...(options.externalAgentHome ? { externalAgentHome: options.externalAgentHome } : {}) });
      if (cancelled) throw new Error('提交说明生成已取消。');
      const catalog = capabilities.models.filter((item) => item.raw.hidden !== true);
      const model = catalog.find((item) => item.id === modelId) ?? catalog.find((item) => item.model === modelId);
      if (!model) throw Object.assign(new Error(`所选 Codex 模型 ${modelId} 已不可用，请刷新模型列表。`), { code: 'ZEUS_CODEX_MODEL_UNAVAILABLE' });
      /** 显式设置优先；旧入口未选档位时保持低档位并尊重模型目录默认值。 */
      const defaultEffort = input.useLowestEffort ? lowestTextReasoningEffort(model.supportedReasoningEfforts) : (['low', 'minimal', 'none'] as const).find((value) => model.supportedReasoningEfforts.includes(value));
      const effort = input.effort || defaultEffort || model.defaultReasoningEffort || model.supportedReasoningEfforts[0];
      if (effort && !model.supportedReasoningEfforts.includes(effort)) throw Object.assign(new Error('所选模型不支持此推理深度，请重新选择。'), { code: 'ZEUS_CODEX_EFFORT_UNAVAILABLE' });
      progress('读取账户');
      const account = await manager.readAccount();
      if (cancelled) throw new Error('提交说明生成已取消。');
      if (!account.signedIn && account.requiresOpenaiAuth) throw Object.assign(new Error('请先在 Zeus 中登录 Codex。'), { code: 'ZEUS_CODEX_LOGIN_REQUIRED' });
      progress('创建临时会话');
      const thread = await manager.startThread({
        model: model.model,
        serviceTier: input.serviceTier ?? null,
        cwd,
        ephemeral: true,
        approvalPolicy: 'never',
        sandbox: { type: 'readOnly', networkAccess: false },
        baseInstructions: input.system,
        developerInstructions: '仅根据给定文本生成结果。不要调用任何工具，不读取文件、不访问网络、不执行命令。',
      });
      threadId = thread.id;
      if (cancelled) throw new Error('提交说明生成已取消。');
      const messages = new Map<string, string>();
      const streamed = new Map<string, string>();
      const commentary = new Set<string>();
      const completed = new Promise<string>((resolve, reject) => {
        unsubscribe = manager.subscribe((event) => {
          const params = asRecord(event.params);
          if (['transport/process_exit', 'transport/process_error', 'transport/protocol_error'].includes(event.method)) {
            transportBroken = true;
            notifyTurnSettled?.();
            reject(Object.assign(new Error('Codex 生成连接中断。'), { code: event.method === 'transport/protocol_error' ? 'ZEUS_NATIVE_PROVIDER_EVENT_INVALID' : 'ZEUS_CODEX_GENERATION_EXITED' }));
            return;
          }
          if (params.threadId !== threadId) return;
          const item = asRecord(params.item);
          if (event.method === 'item/started' && item.phase === 'commentary') commentary.add(String(item.id));
          if (event.method === 'item/agentMessage/delta' && typeof params.delta === 'string' && !commentary.has(String(params.itemId))) {
            if (!cancelled) {
              if (streamed.size === 0) progress('接收生成内容');
              const id = String(params.itemId);
              streamed.set(id, (streamed.get(id) ?? '') + params.delta);
              options.onText?.([...streamed.values()].join('\n').slice(0, 10_000));
            }
          }
          if (event.method === 'error' && (params.willRetry !== true || options.stopOnRetry)) {
            transportBroken = true;
            notifyTurnSettled?.();
            reject(codexTextProviderError(params.error));
            return;
          }
          if (event.requestId !== undefined || (event.method === 'item/started' && !['userMessage', 'agentMessage', 'reasoning'].includes(String(item.type)))) {
            transportBroken = true;
            notifyTurnSettled?.();
            reject(new Error('独立文本生成不支持工具调用。'));
            return;
          }
          if (event.method === 'item/completed' && item.type === 'agentMessage' && item.phase !== 'commentary' && typeof item.text === 'string') messages.set(String(item.id), item.text);
          if (event.method === 'turn/completed') {
            turnCompleted = true;
            notifyTurnSettled?.();
            const turn = asRecord(params.turn);
            if (turn.status !== 'completed') {
              reject(codexTextProviderError(turn.error));
              return;
            }
            for (const entry of Array.isArray(turn.items) ? turn.items : []) {
              const message = asRecord(entry);
              if (message.type === 'agentMessage' && message.phase !== 'commentary' && typeof message.text === 'string') messages.set(String(message.id), message.text);
            }
            /** 补全的首尾空白属于待追加正文，不能在传输层丢失。 */
            const text = [...messages.values()].join('\n');
            resolve(input.preserveWhitespace ? text : text.trim());
          }
        });
      });
      // 先订阅再派发，兼容最终通知早于 turn/start 回执到达。
      progress('等待模型响应');
      armTimeout(options.timeoutMs ?? 80_000);
      const startRequest = manager.startTurn({ threadId, model: model.model, serviceTier: input.serviceTier ?? null, input: [{ type: 'text', text: input.prompt, text_elements: [] }], ...(effort ? { effort } : {}) }).then((turn) => {
        if (!cancelled && stage === '等待模型响应') progress('请求已接受，等待生成');
        return turn;
      });
      turnStart.current = startRequest;
      const [, text] = await Promise.all([startRequest, completed]);
      progress('生成完成');
      if (text.length > 10_000) throw new Error('Codex 返回的文本超出生成上限。');
      return { text, model: `Codex · ${model.displayName || model.model}` };
    };
    const pendingRun = run();
    runPromise = pendingRun;
    void pendingRun.catch(() => undefined);
    const result = await Promise.race([pendingRun, timeout]);
    succeeded = true;
    return result;
  } catch (error) {
    options.onProgress?.(`${cancelled ? '已取消或超时' : '失败'}：${stage}`, Math.round(performance.now() - startedAt));
    throw error;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
    const canRecycle = Boolean(options.keepAlive && options.onCancelDrain && !succeeded && signalCancelled && !transportBroken && manager.getState().type === 'ready');
    if (canRecycle) {
      handedOffToDrain = true;
      const activeTurnStart = turnStart.current;
      const drain = (async (): Promise<boolean> => {
        try {
          if (!activeTurnStart) {
            // 尚未发起 turn/start 时等待本地准备 RPC 落定再归还，避免与下一次调用竞争。
            const settled = runPromise ? await waitWithin(runPromise, 2_000) : true;
            return Boolean(settled && !transportBroken && !turnStart.current && manager.getState().type === 'ready');
          }
          if (!turnCompleted && !transportBroken) {
            const settledPromise = new Promise<void>((resolve) => {
              notifyTurnSettled = resolve;
            });
            const startedTurn = await waitValueWithin(activeTurnStart, 3_000);
            if (!startedTurn.ok) return false;
            if (!turnCompleted && !transportBroken && threadId && startedTurn.value.id) {
              void manager.interruptTurn({ threadId, turnId: startedTurn.value.id }).catch(() => undefined);
              await waitWithin(settledPromise, 3_000);
            }
          }
          return Boolean(turnCompleted && !transportBroken && manager.getState().type === 'ready');
        } catch {
          return false;
        } finally {
          notifyTurnSettled = null;
          unsubscribe();
          await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
        }
      })();
      options.onCancelDrain!(drain);
    }
    if (!handedOffToDrain) {
      unsubscribe();
      // 独立进程关闭也会终止超时轮次，不影响其他会话。
      try {
        if (!options.keepAlive || !succeeded) await manager.close();
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    }
  }
}
/** 保留官方错误分类；连接异常携带 HTTP 状态时按该状态决定能否重试。 */
function codexTextProviderError(value: unknown): Error {
  const error = asRecord(value);
  const info = error.codexErrorInfo;
  const [variant, detail] = Object.entries(asRecord(info))[0] ?? [];
  const status = asRecord(detail).httpStatusCode;
  const code = typeof info === 'string' ? info : typeof status === 'number' ? `ZEUS_MODEL_HTTP_${status}` : variant;
  const message = typeof error.message === 'string' && error.message ? redactUserFacingErrorDetails(error.message) : 'Codex 未完成文本生成。';
  return Object.assign(new Error(message), { code: code || 'ZEUS_CODEX_TURN_FAILED' });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function raceAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(new Error('文本生成已取消。'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      void promise.catch(() => undefined);
      reject(new Error('文本生成已取消。'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

async function waitWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
  return settled;
}

async function waitValueWithin<T>(promise: Promise<T>, timeoutMs: number): Promise<{ ok: true; value: T } | { ok: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    promise.then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const }),
    ),
    new Promise<{ ok: false }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false }), timeoutMs);
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
  return result;
}

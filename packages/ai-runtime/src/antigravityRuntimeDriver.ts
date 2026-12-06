import { execFile } from 'node:child_process';
import { basename, dirname } from 'node:path';
import { promisify } from 'node:util';
import { tokenUsageFields, type CodexOfficialRateWindow, type CodexOfficialUsageSnapshot } from '@zeus/shared';
import type { AgentRunSkillActivation, AgentTurnUsage, RespondAgentInteractionInput, SupervisedAgentRuntimeDriver } from './agentRuntimeContracts.js';
import type { AgentRuntimeRegistration } from './agentRuntimeRegistry.js';
import {
  AcpRuntimeDriver,
  describeAcpRuntime,
  legacyModels,
  selectConfig,
  type AcpInteraction,
  type AcpModel,
  type AcpRuntimeOptions,
  type AcpRunConfiguration,
  type AcpSessionConfiguration,
  type AcpSessionConnectionOptions,
} from './acpRuntimeDriver.js';
import { acpError as agyError, type AcpConnection } from './acpConnection.js';
import { acpRecord as record } from './acpInteractions.js';
import {
  acpNoticeOffset,
  antigravityDiagnosticOffset,
  antigravityProcessEnvironment,
  antigravityPromptFailure,
  antigravityVerificationError,
  couldBeAcpNotice,
  openAntigravityConnection,
  readAntigravityVerification,
} from './antigravityAcpConnection.js';
import { installManagedAntigravity, readManagedAntigravity, type AntigravityInstallProgress } from './antigravityInstallation.js';
import { modelResponseRetryPolicy } from './modelResponseRetry.js';
import { resolveExecutableInvocation } from './commandExecution.js';
import type { PiSdkRuntimeDriver, PiZeusToolRequest } from './piSdkRuntimeDriver.js';

/** 浏览器授权和模型目录的公开状态，凭据始终留在 agy。 */
export interface AntigravityAccountCatalog {
  status: 'idle' | 'checking' | 'missing_cli' | 'installing' | 'sign_in_required' | 'signing_in' | 'verification_required' | 'ready' | 'unavailable';
  models: AcpModel[];
  /** 验证地址仅在用户点击验证时单独读取。 */
  verificationAvailable?: boolean;
  /** 仅在准备受管 CLI 时公开具体阶段。 */
  installation?: AntigravityInstallProgress;
  message?: string;
}

/** 能力目录和用量共用 Antigravity 的运行身份。 */
const antigravityIdentity = { kind: 'antigravity', displayName: 'Google Antigravity' } as const;

const executeFile = promisify(execFile);

/** 官方无头 /usage 额度查询的冷却与超时保护，避免高频或卡死进程。 */
const antigravityUsageDefaultCooldownMs = 10 * 60_000;
const antigravityUsageForceCooldownMs = 15_000;
const antigravityUsageTimeoutMs = 15_000;

/** 注册 Antigravity 时只读 ACP 维护的账号与内存额度快照，未构造驱动时也保留供应商名称。 */
export function createAntigravityRuntimeRegistration(readDriver: () => AntigravityRuntimeDriver | null): AgentRuntimeRegistration {
  return {
    kind: antigravityIdentity.kind,
    readDescriptor: () => describeAcpRuntime(antigravityIdentity.kind, antigravityIdentity.displayName, readDriver()?.readAccount().status === 'ready'),
    readUsageProvider: () => {
      const driver = readDriver();
      const active = driver?.readAccount().status === 'ready';
      return { name: antigravityIdentity.displayName, kind: 'subscription', active, equivalentCost: true, cacheUsageAvailable: true, official: driver?.readOfficialUsage() };
    },
  };
}

/** 独立请求只接收场景指令和已准备的材料。 */
interface AntigravityTextInput {
  /** agy 目录中的原生模型 ID。 */
  modelId: string;
  system: string;
  prompt: string;
  /** 未指定时从本次会话确认的档位中选择最低档。 */
  effort?: string;
  /** 行内补全保留衔接空格和换行。 */
  preserveWhitespace?: boolean;
  signal: AbortSignal;
  /** 发出模型请求前切换调用方的生成计时。 */
  onGenerationStarted?: () => void;
  /** 记录本次文本请求是否复用了既有空闲进程。 */
  onReuse?: (reused: boolean) => void;
  /** 流式预览接收当前累计的正文。 */
  onText?: (text: string) => void;
}

/** 一个已租用的连接只接收当前请求的临时会话输出。 */
interface AntigravityTextLease {
  receive?: (sessionId: unknown, chunk: string) => void;
  idleTimer?: ReturnType<typeof setTimeout>;
}

/** Zeus 接受的 Google 账号授权方式。 */
const googleLoginMethod = 'oauth-personal';

/** 将官方 ACP 会话接入 Zeus 已有的持久派发和审批。 */
export class AntigravityRuntimeDriver extends AcpRuntimeDriver implements PiSdkRuntimeDriver, SupervisedAgentRuntimeDriver {
  /** 未授权时模型目录为空。 */
  private catalog: AntigravityAccountCatalog = { status: 'idle', models: [] };
  /** 官方额度仅保存在内存，按需通过无头 /usage 更新。 */
  private official: CodexOfficialUsageSnapshot | undefined;
  /** 同一时刻全应用最多允许一个无头 /usage 子进程。 */
  private officialRefresh: Promise<CodexOfficialUsageSnapshot | undefined> | null = null;
  /** 退出登录或关闭 Core 时中止在途额度子进程。 */
  private officialAbort: AbortController | null = null;
  /** 上次额度查询尝试的时间戳，用于冷却防抖。 */
  private officialCheckedAt = 0;
  /** 遇到 403/429 或异常后暂停自动刷新，仅显式强刷或账号恢复就绪后解锁。 */
  private officialAutoPaused = false;
  /** 账号切换或退出时递增，防止旧请求回写新状态。 */
  private officialRevision = 0;
  /** Google 生成的验证链接，仅保存在当前 Core 内存。 */
  private verificationUrl: string | null = null;
  /** 登录和模型目录查询使用的 ACP 进程。 */
  /** 账号状态变化时回收纯文本连接和空闲计时。 */
  private readonly textConnections = new Map<AcpConnection, AntigravityTextLease>();
  /** 同一时刻最多在后台预热一条只读纯文本连接，避免打字取消引发连续冷启动。 */
  private warmingTextConnection: Promise<AcpConnection> | null = null;
  private connection: AcpConnection | null = null;
  /** 同时刷新只启动一个子进程。 */
  private connecting: Promise<AcpConnection> | null = null;
  /** 账号检查和登录不能并发创建探测会话。 */
  private accountOperation: Promise<AntigravityAccountCatalog> | null = null;
  /** 取消登录时同时停止正在进行的程序下载。 */
  private installationAbort: AbortController | null = null;
  /** 已断开的登录流程不能写入后续目录。 */
  private accountRevision = 0;
  /** 只有已选择官方个人 Google 账号的连接才读取缓存凭据。 */
  private googleAccountSelected = false;
  /** Core 终止后不再创建 agy 进程。 */
  private disposed = false;
  /** 使用 Core 自己的工作目录查询账号和模型目录。 */
  constructor(
    probeDirectory: string,
    interact: (request: PiZeusToolRequest, interaction: AcpInteraction) => Promise<unknown>,
    respond: (input: RespondAgentInteractionInput) => Promise<void>,
    now: () => string,
    private readonly options: AcpRuntimeOptions,
  ) {
    super(
      probeDirectory,
      interact,
      respond,
      now,
      'antigravity',
      antigravityIdentity.displayName,
      'AGY',
      'thought_level',
      {
        offset: antigravityDiagnosticOffset,
        couldBeNotice: couldBeAcpNotice,
        failure: async (connection, text, since, stopReason) => {
          const failure = await antigravityPromptFailure(connection, text, since, stopReason);
          if (!failure) return null;
          const verification = failure.verification;
          return { error: failure.error, ...(failure.retryKind ? { retryKind: failure.retryKind } : {}), ...(verification ? { apply: () => this.requireVerification(this.catalog.models, verification.url) } : {}) };
        },
        retry: { maxConsecutiveTransient: modelResponseRetryPolicy.maxRetries, maxConsecutiveNotFound: 2, maxTotalRetries: 10 },
      },
      { toolBroker: options.toolBroker, nativeTools: options.nativeTools },
    );
  }

  /** 读取缓存的状态，无副作用。 */
  readAccount(): AntigravityAccountCatalog {
    return this.catalog;
  }

  /** 读取内存中的最近一次官方额度快照，不触发外部命令。 */
  readOfficialUsage(): CodexOfficialUsageSnapshot | undefined {
    return this.official;
  }

  /** 按需执行受管官方 agy --print /usage 读取结构化额度；内置单飞、冷却与异常退避。 */
  refreshOfficialUsage(input: { maxAgeMs?: number; force?: boolean } = {}): Promise<CodexOfficialUsageSnapshot | undefined> {
    if (this.disposed || this.catalog.status !== 'ready') return Promise.resolve(this.official);
    if (!input.force && this.officialAutoPaused) return Promise.resolve(this.official);
    if (this.officialRefresh) return this.officialRefresh;
    const minimumCooldownMs = Math.max(input.maxAgeMs ?? (input.force ? antigravityUsageForceCooldownMs : antigravityUsageDefaultCooldownMs), antigravityUsageForceCooldownMs);
    if (this.officialCheckedAt > 0 && Date.now() - this.officialCheckedAt < minimumCooldownMs) return Promise.resolve(this.official);
    const executable = readManagedAntigravity(this.probeDirectory);
    if (!executable) return Promise.resolve(this.official);
    const revision = this.officialRevision;
    const abort = new AbortController();
    this.officialAbort = abort;
    this.officialCheckedAt = Date.now();
    const operation = (async (): Promise<CodexOfficialUsageSnapshot | undefined> => {
      try {
        const env = await antigravityProcessEnvironment();
        const invocation = resolveExecutableInvocation(executable, ['--print', '/usage', '--output-format', 'json', '--settings', '{"disableSlashCommands":false}', '--print-timeout', '15s'], { env, cwd: this.probeDirectory });
        const { stdout } = await executeFile(invocation.command, invocation.args, {
          cwd: this.probeDirectory,
          env: invocation.env,
          windowsHide: true,
          windowsVerbatimArguments: invocation.windowsVerbatimArguments,
          signal: abort.signal,
          timeout: antigravityUsageTimeoutMs,
          maxBuffer: 512 * 1024,
        });
        if (this.disposed || revision !== this.officialRevision || this.catalog.status !== 'ready') return this.official;
        const parsed = parseAntigravityOfficialUsage(stdout, this.now());
        if (!parsed) throw new Error('无法解析 Antigravity 官方额度响应。');
        this.officialAutoPaused = false;
        this.official = parsed;
        return this.official;
      } catch (error) {
        if (this.disposed || revision !== this.officialRevision || abort.signal.aborted) return this.official;
        this.officialAutoPaused = true;
        const message = classifyAntigravityOfficialUsageError(error);
        this.official = this.official?.fetchedAt
          ? { ...this.official, stale: true, error: message }
          : {
              state: 'unavailable',
              accountScopeId: null,
              accountType: 'antigravity',
              planType: null,
              lifetimeTokens: null,
              peakDailyTokens: null,
              longestRunningTurnSec: null,
              currentStreakDays: null,
              longestStreakDays: null,
              dailyUsageBuckets: null,
              rateLimitWindows: [],
              hasCredits: null,
              creditBalance: null,
              creditsUnlimited: false,
              fetchedAt: null,
              stale: false,
              error: message,
            };
        return this.official;
      } finally {
        if (this.officialAbort === abort) this.officialAbort = null;
      }
    })();
    this.officialRefresh = operation;
    void operation.finally(() => {
      if (this.officialRefresh === operation) this.officialRefresh = null;
    });
    return operation;
  }

  /** 仅在账号仍待验证时向显式的验证操作提供官方链接。 */
  readVerificationUrl(): string | null {
    return this.catalog.status === 'verification_required' ? this.verificationUrl : null;
  }

  /** 冷启动复用本机此前通过 Zeus 接入的官方个人 Google 账号。 */
  restoreGoogleAccount(): Promise<AntigravityAccountCatalog> {
    this.googleAccountSelected = true;
    return this.refreshAccount();
  }

  /** 使用 agy 已保存的 Google 账号检查模型目录。 */
  refreshAccount(): Promise<AntigravityAccountCatalog> {
    if (this.accountOperation) return this.accountOperation;
    if (!this.googleAccountSelected) {
      this.setAccountCatalog({ status: readManagedAntigravity(this.probeDirectory) ? 'sign_in_required' : 'missing_cli', models: [] });
      return Promise.resolve(this.catalog);
    }
    if (this.catalog.status === 'verification_required') {
      if (this.hasActiveRun()) return Promise.resolve(this.catalog);
      // 完成账号验证后，探测和业务会话均从新的 CLI 进程读取凭据。
      for (const process of this.processes) process.close();
    }
    return this.checkAccount(false);
  }

  /** 在后台推进官方浏览器授权，界面可以取消。 */
  beginLogin(): AntigravityAccountCatalog {
    if (!this.accountOperation && !this.hasActiveRun()) {
      for (const process of this.processes) if (process !== this.connection) process.close();
      void this.checkAccount(true);
    }
    return this.catalog;
  }

  /** 取消正在等待的登录，不影响已建立的项目会话。 */
  cancelLogin(): AntigravityAccountCatalog {
    if (this.catalog.status === 'installing' || this.catalog.status === 'signing_in') {
      this.accountRevision++;
      this.installationAbort?.abort();
      this.accountOperation = null;
      this.setAccountCatalog({ status: readManagedAntigravity(this.probeDirectory) ? 'sign_in_required' : 'missing_cli', models: [] });
      this.connection?.close();
    }
    return this.catalog;
  }

  /** 提交 Zeus 的接入退出后，释放当前连接、模型目录和验证链接。 */
  async logoutAccount(disableRestore: () => Promise<void>): Promise<AntigravityAccountCatalog> {
    if (this.accountOperation || this.hasActiveRun()) {
      throw agyError('ZEUS_AGY_BUSY', '请等 Antigravity 当前操作或会话结束后再退出登录。');
    }
    const previous = this.catalog;
    this.catalog = { status: 'checking', models: [] };
    const operation = (async () => {
      await disableRestore();
      this.googleAccountSelected = false;
      this.verificationUrl = null;
      this.resetOfficialUsage();
      this.resetAvailableCommands();
      this.setAccountCatalog({ status: 'sign_in_required', models: [] });
      for (const connection of this.processes) connection.close();
      return this.catalog;
    })();
    this.accountOperation = operation;
    try {
      return await operation;
    } catch (error) {
      this.setAccountCatalog(previous);
      throw error;
    } finally {
      this.accountOperation = null;
    }
  }

  /** 在无工具临时会话生成文本；单次取消走优雅排空回收进程，仅在确认会话干净后放回空闲池。 */
  async generateText(input: AntigravityTextInput): Promise<{ text: string; model: string }> {
    const cancelledError = () => agyError('ZEUS_AGY_CANCELLED', 'Antigravity 文本生成已取消。');
    input.signal.throwIfAborted();
    await this.requireAccount();
    input.signal.throwIfAborted();
    if (this.catalog.status === 'verification_required') throw antigravityVerificationError();
    const model = this.readAvailableModels().find((entry) => entry.id === input.modelId);
    if (!model) throw agyError('ZEUS_AGY_MODEL_UNAVAILABLE', '当前 Google 账号无法使用所选模型。');

    const { connection, lease, reused } = await this.acquireTextConnection(input.signal);
    input.onReuse?.(reused);
    let reusable = false;
    let since: number | null = null;
    let sessionId: string | null = null;
    let promptSent = false;
    let closingSession = false;
    let inFlight: Promise<unknown> | null = null;
    try {
      input.signal.throwIfAborted();
      since = await antigravityDiagnosticOffset(connection);
      input.signal.throwIfAborted();
      const newSessionRequest = connection.request('session/new', { cwd: connection.workspace, mcpServers: [] });
      inFlight = newSessionRequest;
      const config = record(await raceAbort(newSessionRequest, input.signal, cancelledError));
      inFlight = null;
      const createdSessionId = config.sessionId;
      if (typeof createdSessionId !== 'string' || !createdSessionId) throw agyError('ZEUS_AGY_PROTOCOL', 'Antigravity 未返回文本会话 ID。');
      sessionId = createdSessionId;
      const configureRequest = this.configureSession(
        { connection, config, readOnly: true, identity: { agentKind: this.kind, nativeSessionId: sessionId, runtimeInstanceId: connection.generationId, nativeSessionPath: null } },
        { model: { sourceId: this.kind, modelId: model.id, displayName: model.name }, permissionMode: 'read-only', thinkingLevel: input.effort },
        'text',
      );
      inFlight = configureRequest;
      await raceAbort(configureRequest, input.signal, cancelledError);
      inFlight = null;
      let text = '';
      lease.receive = (owner, chunk) => {
        if (owner !== sessionId) return;
        text += chunk;
        if (!input.onText) return;
        const visible = text.slice(0, acpNoticeOffset(text));
        if (visible) input.onText(visible);
      };
      const prompt = [{ type: 'text', text: `${input.system}\n\n<material>\n${input.prompt}\n</material>` }];
      input.signal.throwIfAborted();
      input.onGenerationStarted?.();
      promptSent = true;
      const promptRequest = connection.request('session/prompt', { sessionId, prompt }, 80_000);
      inFlight = promptRequest;
      const result = record(await raceAbort(promptRequest, input.signal, cancelledError));
      inFlight = null;
      promptSent = false;
      lease.receive = undefined;
      const failure = await antigravityPromptFailure(connection, text.slice(acpNoticeOffset(text)), since);
      input.signal.throwIfAborted();
      if (failure?.verification && this.textConnections.has(connection)) this.requireVerification(this.catalog.models, failure.verification.url);
      const error = failure?.error ?? this.stopError(result.stopReason);
      if (error) throw error;
      if (connection.isClosed) throw agyError('ZEUS_AGY_EXIT', 'Antigravity 文本生成连接已断开。');
      // 已收到完整结果时，不能确认会话回收就直接淘汰该进程。
      if (record(connection.capabilities.sessionCapabilities).close) {
        closingSession = true;
        const closeRequest = connection.request('session/close', { sessionId }, 5_000).then(
          () => true,
          () => false,
        );
        inFlight = closeRequest;
        reusable = await raceAbort(closeRequest, input.signal, cancelledError);
        inFlight = null;
        if (reusable) sessionId = null;
      }
      input.signal.throwIfAborted();
      return { text: input.preserveWhitespace ? text : text.trim(), model: `${antigravityIdentity.displayName} · ${model.name || model.id}` };
    } catch (error) {
      if (!input.signal.aborted && this.textConnections.has(connection)) {
        // 鉴权也可能在建立临时会话或设置模型时失败，此时还没有可读回复。
        const verification = await readAntigravityVerification(connection, since);
        if (!input.signal.aborted && this.textConnections.has(connection)) {
          if (verification) {
            this.requireVerification(this.catalog.models, verification.url);
            throw antigravityVerificationError();
          }
          if (record(error).code === 'ZEUS_AGY_AUTH_REQUIRED') this.setAccountCatalog({ status: 'sign_in_required', models: [], message: (error as Error).message });
        }
      }
      throw error;
    } finally {
      lease.receive = undefined;
      if (reusable) {
        this.parkTextConnection(connection, lease);
      } else if (input.signal.aborted && !closingSession && !connection.isClosed && !this.disposed && this.catalog.status === 'ready' && this.textConnections.has(connection)) {
        void this.drainCancelledTextConnection(connection, lease, { inFlight, sessionId, promptSent });
      } else {
        connection.close();
      }
    }
  }

  /** 仅在连接健康、驱动未关闭且空闲名额未满时放回纯文本池，否则立即关闭子进程。 */
  private parkTextConnection(connection: AcpConnection, lease: AntigravityTextLease): void {
    lease.receive = undefined;
    const idleCount = [...this.textConnections.values()].filter((entry) => entry.idleTimer !== undefined).length;
    if (!this.disposed && !connection.isClosed && this.catalog.status === 'ready' && this.textConnections.has(connection) && idleCount < 2) {
      lease.idleTimer = setTimeout(() => connection.close(), 10 * 60_000);
      lease.idleTimer.unref();
    } else {
      connection.close();
    }
  }

  /** 借用已有空闲连接；无空闲时在后台解耦预热，单次取消不杀死正在启动的子进程。 */
  private async acquireTextConnection(signal: AbortSignal): Promise<{ connection: AcpConnection; lease: AntigravityTextLease; reused: boolean }> {
    const cancelledError = () => agyError('ZEUS_AGY_CANCELLED', 'Antigravity 文本生成已取消。');
    const idle = [...this.textConnections].find(([, lease]) => lease.idleTimer !== undefined);
    if (idle) {
      clearTimeout(idle[1].idleTimer);
      idle[1].idleTimer = undefined;
      return { connection: idle[0], lease: idle[1], reused: true };
    }
    let warming = this.warmingTextConnection;
    if (!warming) {
      const created = this.openReadOnlyConnection((source, sessionId, chunk) => this.textConnections.get(source)?.receive?.(sessionId, chunk)).then((connection) => {
        const lease: AntigravityTextLease = {};
        this.textConnections.set(connection, lease);
        this.parkTextConnection(connection, lease);
        return connection;
      });
      this.warmingTextConnection = created;
      warming = created;
      void created
        .then(
          () => undefined,
          () => undefined,
        )
        .finally(() => {
          if (this.warmingTextConnection === created) this.warmingTextConnection = null;
        });
    }
    await raceAbort(warming, signal, cancelledError);
    const ready = [...this.textConnections].find(([, lease]) => lease.idleTimer !== undefined);
    if (ready) {
      clearTimeout(ready[1].idleTimer);
      ready[1].idleTimer = undefined;
      return { connection: ready[0], lease: ready[1], reused: false };
    }
    // 并发场景下预热连接被另一请求认领时，再独立新开一条并保留取消后自动入池。
    const extra = this.openReadOnlyConnection((source, sessionId, chunk) => this.textConnections.get(source)?.receive?.(sessionId, chunk)).then((connection) => {
      const lease: AntigravityTextLease = {};
      this.textConnections.set(connection, lease);
      if (signal.aborted || this.disposed || this.catalog.status !== 'ready') this.parkTextConnection(connection, lease);
      return connection;
    });
    void extra.catch(() => undefined);
    const connection = await raceAbort(extra, signal, cancelledError);
    const lease = this.textConnections.get(connection);
    if (!lease || connection.isClosed) throw agyError('ZEUS_AGY_EXIT', 'Antigravity 文本生成连接已断开。');
    return { connection, lease, reused: false };
  }

  /** 取消后在后台通知 agy 停止当前会话并确认 session/close，确认干净才放回空闲池，超时或异常一律强杀。 */
  private async drainCancelledTextConnection(connection: AcpConnection, lease: AntigravityTextLease, state: { inFlight: Promise<unknown> | null; sessionId: string | null; promptSent: boolean }): Promise<void> {
    lease.receive = undefined;
    let sessionId = state.sessionId;
    if (sessionId && state.promptSent && !connection.isClosed) {
      try {
        connection.write({ method: 'session/cancel', params: { sessionId } });
      } catch {
        // 连接已关闭时交给后续清理分支处理。
      }
    }
    try {
      if (state.inFlight) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const settled = await Promise.race([
          state.inFlight.then(
            (value) => ({ ok: true as const, value }),
            () => ({ ok: true as const, value: undefined }),
          ),
          new Promise<{ ok: false }>((resolve) => {
            timer = setTimeout(() => resolve({ ok: false }), 4_000);
            timer.unref();
          }),
        ]);
        clearTimeout(timer);
        if (!settled.ok) {
          connection.close();
          return;
        }
        if (!sessionId) {
          const createdSessionId = record(settled.value).sessionId;
          if (typeof createdSessionId === 'string' && createdSessionId) sessionId = createdSessionId;
        }
      }
      if (connection.isClosed || this.disposed || this.catalog.status !== 'ready' || !this.textConnections.has(connection)) {
        connection.close();
        return;
      }
      if (sessionId) {
        if (!record(connection.capabilities.sessionCapabilities).close) {
          connection.close();
          return;
        }
        await connection.request('session/close', { sessionId }, 3_000);
      }
      this.parkTextConnection(connection, lease);
    } catch {
      connection.close();
    }
  }

  /** Core 关闭时退出子进程，Google 账号由 agy 保存。 */
  async close(): Promise<void> {
    this.disposed = true;
    this.accountRevision++;
    this.installationAbort?.abort();
    this.resetOfficialUsage();
    this.resetAvailableCommands();
    for (const connection of this.processes) connection.close();
    await this.closeMcpBridge();
    this.catalog = { status: 'idle', models: [] };
  }

  protected override healthConnection(): AcpConnection | undefined {
    return this.connection ?? undefined;
  }

  protected setModels(models: AcpModel[]): void {
    this.setAccountCatalog({ ...this.catalog, models });
  }

  /** 登录走官方个人账号，后台探测期间保留已有的可用目录。 */
  private checkAccount(login: boolean, background = false): Promise<AntigravityAccountCatalog> {
    const revision = ++this.accountRevision;
    const needsInstallation = login && !readManagedAntigravity(this.probeDirectory);
    if (!background && (login || this.catalog.status !== 'ready')) this.catalog = needsInstallation ? { status: 'installing', models: [], installation: { stage: 'preparing' } } : { status: login ? 'signing_in' : 'checking', models: [] };
    const operation = (async () => {
      /** 同一连接的诊断也用于识别授权或建探测会话时的验证要求。 */
      let connection: AcpConnection | undefined;
      let since: number | null = null;
      try {
        if (needsInstallation) {
          const abort = new AbortController();
          this.installationAbort = abort;
          try {
            await installManagedAntigravity(this.probeDirectory, abort.signal, (installation) => {
              if (revision === this.accountRevision) this.catalog = { status: 'installing', models: [], installation };
            });
          } finally {
            if (this.installationAbort === abort) this.installationAbort = null;
          }
          if (revision !== this.accountRevision) return this.catalog;
          this.catalog = { status: 'signing_in', models: [] };
        }
        connection = await this.connect();
        since = await antigravityDiagnosticOffset(connection);
        if (revision !== this.accountRevision) return this.catalog;
        if (login) {
          if (!connection.authMethods.some((item) => record(item).id === googleLoginMethod)) throw agyError('ZEUS_AGY_PROTOCOL', '请更新 Antigravity CLI 以使用个人 Google 账号登录。');
          await connection.request('authenticate', { methodId: googleLoginMethod }, 5 * 60_000);
          if (revision !== this.accountRevision) return this.catalog;
          this.googleAccountSelected = true;
        }
        const probe = record(await connection.request('session/new', { cwd: this.probeDirectory, mcpServers: [] }));
        const verification = await readAntigravityVerification(connection, since);
        const options = selectConfig(probe, 'model');
        let models = options?.options ?? legacyModels(record(probe.models));
        if (typeof probe.sessionId === 'string') {
          try {
            if (options && !verification) models = await this.probeModelReasoningEfforts(connection, probe.sessionId, probe, true);
          } finally {
            await connection.request('session/close', { sessionId: probe.sessionId }).catch(() => undefined);
          }
        }
        if (revision === this.accountRevision) {
          if (connection !== this.connection) throw agyError('ZEUS_AGY_EXIT', 'Antigravity CLI 已断开。');
          // 刷新目录时，保留当前型号从 ACP usage_update 观测到的窗口。
          const observedWindows = new Map(this.catalog.models.map((model) => [model.id, model.contextWindow]));
          models = models.map((model) => {
            const contextWindow = model.contextWindow ?? observedWindows.get(model.id);
            return contextWindow === undefined ? model : { ...model, contextWindow };
          });
          if (verification) this.requireVerification(models, verification.url);
          else {
            this.verificationUrl = null;
            this.officialAutoPaused = false;
            this.setAccountCatalog({ status: 'ready', models });
          }
        }
      } catch (error) {
        const verification = login || this.googleAccountSelected ? connection && (await readAntigravityVerification(connection, since)) : null;
        if (revision === this.accountRevision) {
          if (verification) {
            this.googleAccountSelected = true;
            this.requireVerification([], verification.url);
            return this.catalog;
          }
          this.verificationUrl = null;
          const code = record(error).code;
          if (background && this.catalog.status === 'ready' && code !== 'ZEUS_AGY_AUTH_REQUIRED') return this.catalog;
          this.setAccountCatalog({
            status: code === 'ZEUS_AGY_MISSING' ? 'missing_cli' : code === 'ZEUS_AGY_AUTH_REQUIRED' ? 'sign_in_required' : 'unavailable',
            models: [],
            message: error instanceof Error ? error.message : undefined,
          });
        }
      }
      return this.catalog;
    })();
    this.accountOperation = operation;
    void operation.finally(() => {
      if (this.accountOperation === operation) this.accountOperation = null;
    });
    return operation;
  }

  /** 账号已授权，Google 需要验证后才接受模型请求。 */
  private requireVerification(models: AcpModel[], url: string | null): void {
    this.verificationUrl = url;
    this.officialRevision++;
    this.officialAbort?.abort();
    this.officialAutoPaused = true;
    if (this.official?.fetchedAt) this.official = { ...this.official, stale: true, error: 'Google 账号待验证，已暂停刷新官方额度。' };
    this.setAccountCatalog({ status: 'verification_required', models, verificationAvailable: Boolean(url), message: antigravityVerificationError().message });
  }

  /** 退出登录或销毁驱动时清空内存额度与原生命令快照并中止在途查询。 */
  private resetOfficialUsage(): void {
    this.officialRevision++;
    this.officialAbort?.abort();
    this.official = undefined;
    this.officialCheckedAt = 0;
    this.officialAutoPaused = false;
  }

  protected override onAvailableCommandsChanged(): void {
    if (this.catalog.status === 'ready') this.options.onAccountCatalogChanged(this.catalog);
  }

  /** 检查结果、账号退出和连接中断都使各窗口重新读取同一份目录。 */
  private setAccountCatalog(catalog: AntigravityAccountCatalog): void {
    const previous = this.catalog;
    this.catalog = catalog;
    if (catalog.status === 'sign_in_required' || catalog.status === 'missing_cli') {
      this.resetOfficialUsage();
      this.resetAvailableCommands();
    }
    if (catalog.status !== 'ready' && this.textConnections.size) {
      const error = catalog.status === 'verification_required' ? antigravityVerificationError() : agyError('ZEUS_AGY_AUTH_REQUIRED', catalog.message ?? '请在模型供应商中登录 Google 账号。');
      for (const connection of this.textConnections.keys()) connection.close(error);
    }
    if (catalog.status !== previous.status || catalog.verificationAvailable !== previous.verificationAvailable || JSON.stringify(catalog.models) !== JSON.stringify(previous.models)) this.options.onAccountCatalogChanged(catalog);
  }

  /** 会话的模型或可选档位变化时，用账号探测结果刷新公共目录。 */
  protected override updateSessionConfig(session: Pick<AcpSessionConfiguration, 'config'>, configOptions: unknown): void {
    if (!Array.isArray(configOptions)) return;
    const previousModel = selectConfig(session.config, 'model');
    const previousEfforts = selectConfig(session.config, this.reasoningConfigId)?.options;
    session.config.configOptions = configOptions;
    if (this.catalog.status !== 'ready' || this.accountOperation) return;
    const nextModel = selectConfig(session.config, 'model');
    const modelOptionsChanged = JSON.stringify(previousModel?.options) !== JSON.stringify(nextModel?.options);
    const effortOptionsChanged = previousModel?.current === nextModel?.current && JSON.stringify(previousEfforts) !== JSON.stringify(selectConfig(session.config, this.reasoningConfigId)?.options);
    if (!modelOptionsChanged && !effortOptionsChanged) return;
    void this.checkAccount(false, true);
  }

  /** 临时会话只接受回复正文，工具、表单和其他交互请求立即终止进程。 */
  private openReadOnlyConnection(receive: (connection: AcpConnection, sessionId: unknown, chunk: string) => void, signal?: AbortSignal): Promise<AcpConnection> {
    return this.openConnection({
      summary: true,
      signal,
      onMessage: (connection, message) => {
        if (!('method' in message)) return;
        const params = record(message.params);
        const update = record(params.update);
        if ('id' in message || update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
          connection.close(agyError('ZEUS_AGY_TEXT_INTERACTION', 'Antigravity 在纯文本请求中发起了工具或交互调用，生成已停止。'));
          return;
        }
        const content = record(update.content);
        if (message.method === 'session/update' && update.sessionUpdate === 'agent_message_chunk' && content.type === 'text' && typeof content.text === 'string') {
          try {
            receive(connection, params.sessionId, content.text);
          } catch {
            connection.close(agyError('ZEUS_AGY_TEXT_OUTPUT', 'Antigravity 文本输出处理失败。'));
          }
        }
      },
    });
  }

  /** 启动账号、业务或临时摘要的独立进程，关闭时释放同一代次的请求。 */
  protected async openConnection(options: AcpSessionConnectionOptions = {}): Promise<AcpConnection> {
    const revision = this.accountRevision;
    const { mcpServer: _mcpServer, ...connectionOptions } = options;
    const connection = await openAntigravityConnection({
      probeDirectory: this.probeDirectory,
      agentRulesDirectory: this.options.agentRulesDirectory,
      portableHistoryDirectory: this.options.portableHistoryDirectory,
      ...connectionOptions,
      onMessage: options.onMessage ?? ((source, message) => this.onMessage(source, message)),
      onClose: (source, error) => this.onClose(source, error),
    });
    if (options.summary && this.catalog.status === 'verification_required') {
      connection.close();
      throw antigravityVerificationError();
    }
    if (this.disposed || connection.isClosed || ((options.summary || !options.skillManifest) && revision !== this.accountRevision) || ((options.summary || options.skillManifest) && this.catalog.status !== 'ready')) {
      connection.close();
      throw agyError('ZEUS_AGY_EXIT', 'Antigravity CLI 已关闭。');
    }
    this.processes.add(connection);
    return connection;
  }

  /** 过滤替代认证环境，使用 Zeus 持有的官方 CLI 启动 ACP。 */
  private connect(): Promise<AcpConnection> {
    if (this.connecting) return this.connecting;
    if (this.connection) return Promise.resolve(this.connection);
    const operation = this.openConnection().then((connection) => {
      this.connection = connection;
      return connection;
    });
    this.connecting = operation;
    void operation.then(
      () => {
        if (this.connecting === operation) this.connecting = null;
      },
      () => {
        if (this.connecting === operation) this.connecting = null;
      },
    );
    return operation;
  }

  /** 只有已连通的官方 Google 账号才能创建会话。 */
  protected async requireAccount(): Promise<AcpConnection> {
    const account = this.catalog.status === 'ready' || this.catalog.status === 'verification_required' ? this.catalog : await this.refreshAccount();
    if (account.status === 'verification_required') throw antigravityVerificationError();
    if (account.status !== 'ready' || !this.connection) throw agyError('ZEUS_AGY_AUTH_REQUIRED', account.message ?? '请在模型供应商中登录 Google 账号。');
    return this.connection;
  }

  /** 保留 Antigravity 的原生模式和权限配置反馈。 */
  protected async configureMode(session: AcpSessionConfiguration, input: AcpRunConfiguration, timeoutMs?: number | null): Promise<void> {
    const connection = session.connection;
    const sessionId = session.identity.nativeSessionId;
    const mode = selectConfig(session.config, 'mode');
    const legacyModes = record(session.config.modes);
    const availableModes = mode?.options.map((item) => item.id) ?? (Array.isArray(legacyModes.availableModes) ? legacyModes.availableModes.map((item) => record(item).id) : []);
    const modeId = input.workMode === 'plan' || input.permissionMode === 'read-only' ? 'plan' : input.permissionMode === 'auto-review' && availableModes.includes('auto') ? 'auto' : 'default';
    const currentMode = mode?.current ?? legacyModes.currentModeId;
    if (currentMode !== modeId) {
      if (mode?.options.some((item) => item.id === modeId)) {
        await this.setConfig(connection, session, mode.id, modeId, timeoutMs);
        const confirmed = selectConfig(session.config, 'mode')?.current;
        if (confirmed !== modeId && !(modeId === 'auto' && confirmed === 'default')) throw agyError('ZEUS_AGY_MODE_UNCONFIRMED', 'Antigravity 未确认本轮权限模式，消息尚未发送。');
      } else if (availableModes.includes(modeId)) {
        await connection.request('session/set_mode', { sessionId, modeId }, timeoutMs);
        legacyModes.currentModeId = modeId;
      } else if (modeId !== 'default' || currentMode) throw agyError('ZEUS_AGY_MODE_UNAVAILABLE', '当前 Antigravity 会话无法切换到所需的权限模式。');
    }
  }

  protected override skillManifest(skills: AgentRunSkillActivation[]): string {
    return antigravitySkillManifest(skills);
  }

  protected override runBlocked(): Error | null {
    return this.catalog.status === 'verification_required' ? antigravityVerificationError() : null;
  }

  protected markAuthRequired(error: Error): void {
    this.setAccountCatalog({ status: 'sign_in_required', models: [], message: error.message });
  }

  protected readTurnUsage(result: Record<string, unknown>): AgentTurnUsage | undefined {
    return readAntigravityTurnUsage(result.usage);
  }

  private onClose(connection: AcpConnection, error: Error): void {
    clearTimeout(this.textConnections.get(connection)?.idleTimer);
    this.textConnections.delete(connection);
    this.releaseConnection(connection);
    if (this.connection !== connection) return;
    this.connection = null;
    if (this.catalog.status === 'ready') this.setAccountCatalog({ status: 'unavailable', models: [], message: error.message });
  }
}

/** 让调用方在取消信号触发时立即退出等待，同时妥善吸收底层异步操作的后续拒绝对象。 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal, createError: () => Error): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(createError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      void promise.catch(() => undefined);
      reject(createError());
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

/** agy 分列普通输入、缓存读取和缓存写入；共享账本的输入包含三项，输出已含推理。 */
function readAntigravityTurnUsage(value: unknown): AgentTurnUsage | undefined {
  const raw = record(value);
  /** Token 计数必须是非负整数，兼容 ACP 字段的两种命名方式。 */
  const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);
  const total = count(raw.totalTokens) ?? count(raw.total_tokens);
  const nativeInput = count(raw.inputTokens) ?? count(raw.input_tokens);
  const nativeOutput = count(raw.outputTokens) ?? count(raw.output_tokens);
  const cacheRead = count(raw.cachedReadTokens) ?? count(raw.cached_read_tokens);
  const cacheWrite = count(raw.cachedWriteTokens) ?? count(raw.cached_write_tokens);
  const thought = count(raw.thoughtTokens) ?? count(raw.thought_tokens);
  const cache = (cacheRead ?? 0) + (cacheWrite ?? 0);
  const countedInput = nativeInput === null ? null : nativeInput + cache;
  if (!Number.isSafeInteger(cache) || (countedInput !== null && !Number.isSafeInteger(countedInput))) return undefined;
  const input = total !== null && nativeOutput !== null && total >= nativeOutput ? total - nativeOutput : countedInput;
  const output = nativeOutput ?? (total !== null && input !== null && total >= input ? total - input : null);
  /** 总量与分类矛盾时保留原始总数，并将冲突的分类留空。 */
  const cacheFits = input === null || cache <= input;
  const reasoningFits = thought === null || output === null || thought <= output;
  /** 有总数时兼容已含缓存的输入回执；两种输入口径均不相符时保留缺报状态。 */
  const consistentInput = nativeInput === null || cacheRead === null || cacheWrite === null || nativeInput === input || countedInput === input;
  const complete = input !== null && output !== null && cacheFits && reasoningFits && consistentInput && (total === null || total === input + output);
  const observed = {
    totalTokens: total ?? (complete ? input + output : null),
    inputTokens: input,
    outputTokens: output,
    cachedInputTokens: cacheFits ? cacheRead : null,
    cacheWriteInputTokens: cacheFits ? cacheWrite : null,
    reasoningOutputTokens: reasoningFits ? thought : null,
  };
  const fields = tokenUsageFields.filter((field) => observed[field] !== null);
  if (!fields.length) return undefined;
  const inputTokens = input ?? (cacheRead ?? 0) + (cacheWrite ?? 0);
  const outputTokens = output ?? thought ?? 0;
  if (total === null && !Number.isSafeInteger(inputTokens + outputTokens)) return undefined;
  return {
    usage: {
      totalTokens: total ?? inputTokens + outputTokens,
      inputTokens,
      outputTokens,
      cachedInputTokens: observed.cachedInputTokens ?? 0,
      cacheWriteInputTokens: observed.cacheWriteInputTokens ?? 0,
      reasoningOutputTokens: observed.reasoningOutputTokens ?? 0,
    },
    fields,
    complete,
  };
}

/** 用 include_only 精确列出当前 Skill，避免未启用的同目录 Skill 被扫描。 */
function antigravitySkillManifest(skills: AgentRunSkillActivation[]): string {
  const roots = new Map<string, Set<string>>();
  for (const skill of skills) {
    const directory = dirname(skill.path);
    const root = dirname(directory);
    const names = roots.get(root) ?? new Set<string>();
    names.add(basename(directory));
    roots.set(root, names);
  }
  return JSON.stringify({ entries: [...roots.keys()].sort().map((path) => ({ path, include_only: [...roots.get(path)!].sort() })) });
}

/** 仅接受官方 /usage 命令返回的零 Token 结构化快照，拒绝被误当成普通对话的结果。 */
function parseAntigravityOfficialUsage(stdout: string, fetchedAt: string): CodexOfficialUsageSnapshot | null {
  const payload = record(JSON.parse(stdout));
  if (payload.status !== 'SUCCESS') return null;
  const usage = record(payload.usage);
  if (usage.total_tokens !== undefined && usage.total_tokens !== 0) return null;
  const command = record(payload.command);
  if (command.name !== 'usage') return null;
  const groups = record(command.data).groups;
  if (!Array.isArray(groups)) return null;
  const windows: CodexOfficialRateWindow[] = [];
  for (const entry of groups) {
    const group = record(entry);
    const limitName = typeof group.name === 'string' && group.name.trim() ? group.name.trim() : null;
    const rawDescription = typeof group.description === 'string' ? group.description.trim() : '';
    const limitDescription = rawDescription.replace(/^Models within this group:\s*/iu, '').trim() || null;
    const buckets = Array.isArray(group.buckets) ? group.buckets : [];
    const groupWindows: CodexOfficialRateWindow[] = [];
    for (const rawBucket of buckets) {
      const bucket = record(rawBucket);
      const fraction = bucket.remaining_fraction;
      if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
      const bucketId = typeof bucket.id === 'string' ? bucket.id.trim() : '';
      const windowKind = typeof bucket.window === 'string' ? bucket.window.trim().toLowerCase() : '';
      const isFiveHour = windowKind === '5h';
      const isWeekly = windowKind === 'weekly';
      const remainingPercent = Math.round(fraction * 1000) / 10;
      const usedPercent = Math.round((100 - remainingPercent) * 10) / 10;
      const parsedResetMs = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
      // 满额未启动周期计时时，官方返回 1970-01-01T00:00:00Z，归一化为空。
      const resetsAt = Number.isFinite(parsedResetMs) && parsedResetMs > 0 ? Math.floor(parsedResetMs / 1_000) : null;
      const groupId = (bucketId.includes('-') ? bucketId.slice(0, bucketId.lastIndexOf('-')) : bucketId) || limitName || 'antigravity';
      groupWindows.push({
        limitId: groupId,
        limitName,
        limitDescription,
        kind: isWeekly ? 'secondary' : 'primary',
        usedPercent,
        remainingPercent,
        windowDurationMins: isFiveHour ? 300 : isWeekly ? 10_080 : null,
        resetsAt,
      });
    }
    // 组内固定周窗口在前、5 小时窗口在后，与菜单栏及用量详情顺序一致。
    groupWindows.sort((left, right) => (right.windowDurationMins ?? -1) - (left.windowDurationMins ?? -1));
    windows.push(...groupWindows);
  }
  if (!windows.length) return null;
  return {
    state: 'available',
    accountScopeId: null,
    accountType: 'antigravity',
    planType: null,
    lifetimeTokens: null,
    peakDailyTokens: null,
    longestRunningTurnSec: null,
    currentStreakDays: null,
    longestStreakDays: null,
    dailyUsageBuckets: null,
    rateLimitWindows: windows,
    hasCredits: null,
    creditBalance: null,
    creditsUnlimited: false,
    fetchedAt,
    stale: false,
    error: null,
  };
}

/** 仅向界面返回脱敏的失败类别，避免泄露 CLI 原始诊断或授权信息。 */
function classifyAntigravityOfficialUsageError(error: unknown): string {
  const details = [record(error).message, record(error).stderr, record(error).stdout].filter((item): item is string => typeof item === 'string').join(' ');
  if (/verification required|verify your account|403/iu.test(details)) return 'Google 账号待验证，已暂停自动刷新官方额度。';
  if (/quota|rate limit|resource.exhausted|429/iu.test(details)) return '已触发限流，已暂停自动刷新官方额度。';
  if (/authentication required|unauthenticated|sign in|login/iu.test(details)) return 'Google 账号未登录，请重新登录后刷新。';
  return '暂无法读取 Antigravity 官方额度，请稍后手动刷新。';
}

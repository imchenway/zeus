import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { tokenUsageFields, validateCanonicalRequestUserInputAnswers, type CanonicalRequestUserInputQuestion, type CodexOfficialUsageSnapshot } from '@zeus/shared';
import { type AcpConnection, acpError, launchAcpConnection } from './acpConnection.js';
import type { AcpMcpHttpServerSpec } from './acpNativeMcpBridge.js';
import { acpRecord as record } from './acpInteractions.js';
import {
  AcpRuntimeDriver,
  describeAcpRuntime,
  legacyModels,
  type AcpInteraction,
  type AcpModel,
  type AcpQuestionExtension,
  type AcpRunConfiguration,
  type AcpRuntimeOptions,
  type AcpSessionConfiguration,
  type AcpSessionConnectionOptions,
} from './acpRuntimeDriver.js';
import type { AgentTurnUsage, RespondAgentInteractionInput, SupervisedAgentRuntimeDriver } from './agentRuntimeContracts.js';
import type { AgentRuntimeRegistration } from './agentRuntimeRegistry.js';
import { expandCliSearchPath, resolveCliSearchPath } from './cliSearchPath.js';
import type { CodexWireMessage } from './codexAppServerProtocol.js';
import { businessProcessEnvironment, findExecutable, resolveExecutableInvocation } from './commandExecution.js';
import type { PiSdkRuntimeDriver, PiZeusToolRequest } from './piSdkRuntimeDriver.js';

/** 账号面板只读取官方授权状态、目录和脱敏错误。 */
export interface GrokAccountCatalog {
  status: 'idle' | 'missing_cli' | 'sign_in_required' | 'signing_in' | 'checking' | 'ready' | 'unavailable';
  models: AcpModel[];
  message?: string;
}

const grokName = 'Grok Build';
const executeFile = promisify(execFile);
const authRequired = () => acpError('ZEUS_GROK_AUTH_REQUIRED', '请在模型供应商中登录 Grok 账号。');

export function createGrokRuntimeRegistration(readDriver: () => GrokRuntimeDriver | null): AgentRuntimeRegistration {
  return {
    kind: 'grok',
    readDescriptor: () => describeAcpRuntime('grok', grokName, readDriver()?.readAccount().status === 'ready'),
    readUsageProvider: () => {
      const driver = readDriver();
      return { name: grokName, kind: 'subscription', active: driver?.readAccount().status === 'ready', cacheUsageAvailable: true, official: driver?.readOfficialUsage() };
    },
  };
}

/** 复用本机 Grok CLI，订阅身份及原生会话存放在 Zeus 独立的 GROK_HOME。 */
export class GrokRuntimeDriver extends AcpRuntimeDriver implements PiSdkRuntimeDriver, SupervisedAgentRuntimeDriver {
  private catalog: GrokAccountCatalog = { status: 'idle', models: [] };
  private official: CodexOfficialUsageSnapshot | undefined;
  private accountOperation: Promise<GrokAccountCatalog> | null = null;
  private accountAbort: AbortController | null = null;
  private accountConnection: AcpConnection | null = null;
  private enabled = false;
  private disposed = false;
  private revision = 0;
  private readonly accountHome: string;
  /** 模型目录通知属于发出通知的 CLI 进程。 */
  private readonly processCatalogs = new WeakMap<AcpConnection, { models: AcpModel[]; changes: EventTarget }>();

  constructor(
    probeDirectory: string,
    interact: (request: PiZeusToolRequest, interaction: AcpInteraction) => Promise<unknown>,
    respond: (input: RespondAgentInteractionInput) => Promise<void>,
    now: () => string,
    private readonly options: AcpRuntimeOptions,
  ) {
    super(probeDirectory, interact, respond, now, 'grok', grokName, 'GROK', 'reasoning_effort', undefined, { toolBroker: options.toolBroker, nativeTools: options.nativeTools });
    this.accountHome = join(probeDirectory, 'grok');
  }

  readAccount(): GrokAccountCatalog {
    return this.catalog;
  }

  readOfficialUsage(): CodexOfficialUsageSnapshot | undefined {
    return this.official;
  }

  restoreAccount(): Promise<GrokAccountCatalog> {
    this.enabled = true;
    return this.refreshAccount();
  }

  refreshAccount(): Promise<GrokAccountCatalog> {
    if (this.accountOperation) return this.accountOperation;
    if (this.enabled && !this.disposed) return this.checkAccount(false);
    this.setCatalog({ status: findExecutable('grok', { ...process.env, PATH: expandCliSearchPath() }, this.probeDirectory) ? 'sign_in_required' : 'idle', models: [] });
    return Promise.resolve(this.catalog);
  }

  beginLogin(): GrokAccountCatalog {
    if (!this.accountOperation && !this.disposed && !this.hasActiveRun()) void this.checkAccount(true);
    return this.catalog;
  }

  cancelLogin(): GrokAccountCatalog {
    if (this.catalog.status === 'signing_in') {
      this.revision++;
      this.accountAbort?.abort();
      this.accountConnection?.close();
      this.setCatalog({ status: 'sign_in_required', models: [] });
    }
    return this.catalog;
  }

  /** 断开 Zeus 的订阅入口并关闭对应的连接，便于之后恢复已保存会话。 */
  async disconnect(disableRestore: () => Promise<void>): Promise<GrokAccountCatalog> {
    if (this.accountOperation || this.hasActiveRun()) throw this.error('BUSY', '请等 Grok Build 当前操作或会话结束后再断开连接。');
    const previous = this.catalog;
    this.setCatalog({ status: 'checking', models: [] });
    this.revision++;
    const operation = (async () => {
      await disableRestore();
      this.enabled = false;
      this.official = undefined;
      for (const connection of this.processes) connection.close();
      this.setCatalog({ status: 'sign_in_required', models: [] });
      return this.catalog;
    })();
    this.accountOperation = operation;
    try {
      return await operation;
    } catch (error) {
      this.setCatalog(previous);
      throw error;
    } finally {
      this.accountOperation = null;
    }
  }

  async close(): Promise<void> {
    this.disposed = true;
    this.revision++;
    this.accountAbort?.abort();
    for (const connection of this.processes) connection.close();
    await this.closeMcpBridge();
    this.official = undefined;
    this.catalog = { status: 'idle', models: [] };
  }

  protected override healthConnection(): AcpConnection | undefined {
    return this.accountConnection ?? super.healthConnection();
  }

  protected override isAccountBusy(): boolean {
    return this.accountOperation !== null;
  }

  protected setModels(models: AcpModel[]): void {
    this.setCatalog({ ...this.catalog, models });
  }

  /** 登录由官方 CLI 打开 OAuth 页面，Zeus 只消费进程退出和 ACP 回执。 */
  private checkAccount(login: boolean): Promise<GrokAccountCatalog> {
    const revision = this.revision;
    const abort = new AbortController();
    this.accountAbort = abort;
    if (login || this.catalog.status !== 'ready') this.setCatalog({ status: login ? 'signing_in' : 'checking', models: [] });
    const operation = (async () => {
      let connection: AcpConnection | undefined;
      try {
        const launch = await this.prepareLaunch();
        if (this.revision !== revision) return this.catalog;
        if (login) {
          const invocation = resolveExecutableInvocation(launch.executable, ['login', '--oauth'], { env: launch.env, cwd: launch.cwd });
          try {
            await executeFile(invocation.command, invocation.args, {
              cwd: launch.cwd,
              env: invocation.env,
              windowsHide: true,
              windowsVerbatimArguments: invocation.windowsVerbatimArguments,
              signal: abort.signal,
              timeout: 300_000,
              maxBuffer: 256 * 1024,
            });
          } catch {
            throw this.error('LOGIN_FAILED', 'Grok 授权未完成，请重试。');
          }
          if (this.revision !== revision) return this.catalog;
        }
        connection = await this.openConnection();
        this.accountConnection = connection;
        const modelSession = record(await connection.request('session/new', { cwd: launch.cwd, mcpServers: [] }));
        const sessionId = modelSession.sessionId;
        if (typeof sessionId !== 'string' || !sessionId) throw this.error('PROTOCOL', 'Grok Build 未返回账号探测会话。');
        try {
          const models = await this.probeModelReasoningEfforts(connection, sessionId, modelSession);
          if (this.revision !== revision) return this.catalog;
          if (!models.length) throw this.error('MODELS_UNAVAILABLE', 'Grok Build 未返回当前账号可用的模型。');
          const billing = await connection.request('_x.ai/billing', {}, 5_000).catch(() => undefined);
          if (this.revision !== revision) return this.catalog;
          this.enabled = true;
          this.official = grokOfficialUsage(billing, this.now());
          this.setCatalog({ status: 'ready', models });
        } finally {
          if (this.processes.has(connection)) await connection.request('session/close', { sessionId }, 3_000).catch(() => undefined);
        }
      } catch (error) {
        if (this.revision === revision) {
          this.official = undefined;
          const code = record(error).code;
          const status = code === this.code('MISSING_CLI') ? 'missing_cli' : code === this.code('AUTH_REQUIRED') || code === this.code('LOGIN_FAILED') ? 'sign_in_required' : 'unavailable';
          const message = typeof code === 'string' && code.startsWith('ZEUS_GROK_') && error instanceof Error ? error.message : '暂时无法读取 Grok Build 账号。';
          this.setCatalog({ status, models: [], message });
        }
      } finally {
        connection?.close();
        if (this.accountConnection === connection) this.accountConnection = null;
        if (this.accountAbort === abort) this.accountAbort = null;
      }
      return this.catalog;
    })();
    this.accountOperation = operation;
    void operation.finally(() => {
      if (this.accountOperation === operation) this.accountOperation = null;
    });
    return operation;
  }

  /** 只搜索本机绝对 PATH 目录，不加载用户的 Grok 配置、API Key 或其他认证覆盖项。 */
  private async prepareLaunch() {
    const path = (await resolveCliSearchPath())
      .split(delimiter)
      .filter((item) => isAbsolute(item.replace(/^"|"$/gu, '')))
      .join(delimiter);
    const env = businessProcessEnvironment({ ...process.env, PATH: path });
    for (const key of Object.keys(env)) {
      if (/^(?:XAI_|GROK_)/iu.test(key) || /(?:_API_KEY|_ACCESS_TOKEN)$/iu.test(key)) delete env[key];
    }
    const executable = findExecutable('grok', env, this.probeDirectory);
    if (!executable) throw this.error('MISSING_CLI', '请先安装官方 Grok Build CLI。');
    const cwd = join(this.accountHome, 'workspace');
    await mkdir(this.accountHome, { recursive: true, mode: 0o700 });
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    // 使用独立配置，禁止 API Key 授权和为 shell 加载项目环境。
    await writeFile(join(this.accountHome, 'config.toml'), '[grok_com_config]\ndisable_api_key_auth = true\n[session]\nload_envrc = false\n[features]\ntelemetry = false\n[ui]\nremember_tool_approvals = false\n', {
      mode: 0o600,
      flag: 'wx',
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    return { executable, cwd, env: { ...env, GROK_HOME: this.accountHome, GROK_DISABLE_API_KEY_AUTH: '1', GROK_DISABLE_AUTOUPDATER: '1', GROK_SANDBOX_AUTO_ALLOW_BASH: '0' } };
  }

  protected async openConnection(options: AcpSessionConnectionOptions = {}): Promise<AcpConnection> {
    const revision = this.revision;
    const launch = await this.prepareLaunch();
    let pluginDirectory: string | undefined;
    const cleanupPlugin = () => {
      if (!pluginDirectory) return;
      const directory = pluginDirectory;
      pluginDirectory = undefined;
      void rm(directory, { recursive: true, force: true }).catch(() => undefined);
    };
    const args = ['agent'];
    if (!options.summary && options.mcpServer) {
      // Grok 的 session/load 会忽略参数里的 mcpServers，通过进程级 --plugin-dir 同时覆盖创建与恢复会话。
      pluginDirectory = await mkdtemp(join(tmpdir(), 'zeus-grok-mcp-'));
      try {
        await mkdir(join(pluginDirectory, '.claude-plugin'), { recursive: true, mode: 0o700 });
        await writeFile(join(pluginDirectory, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'zeus-native', version: '0.1.0', description: 'Zeus native tools' }), { mode: 0o600 });
        await writeFile(
          join(pluginDirectory, '.mcp.json'),
          JSON.stringify({
            mcpServers: {
              [options.mcpServer.name]: {
                type: 'http',
                url: options.mcpServer.url,
                headers: Object.fromEntries(options.mcpServer.headers.map((header) => [header.name, header.value])),
              },
            },
          }),
          { mode: 0o600 },
        );
        args.push('--plugin-dir', pluginDirectory);
      } catch (error) {
        cleanupPlugin();
        throw error;
      }
    }
    args.push('--no-leader', 'stdio');
    const catalog = { models: [] as AcpModel[], changes: new EventTarget() };
    let connection: AcpConnection;
    try {
      connection = await launchAcpConnection({
        ...launch,
        signal: options.signal,
        clientCapabilities: options.summary ? {} : undefined,
        args,
        cleanup: cleanupPlugin,
        /** 摘要强制只读沙箱；仅显式非计划全权限业务会话关闭沙箱（off），其余默认 workspace。 */
        env: { ...launch.env, GROK_SANDBOX: options.summary ? 'read-only' : options.sandbox === false ? 'off' : 'workspace' },
        faults: {
          protocol: () => this.error('PROTOCOL', '当前 Grok Build CLI 的 ACP 协议不可用。'),
          timeout: () => this.error('TIMEOUT', 'Grok Build CLI 未及时响应。'),
          exit: () => this.error('EXIT', 'Grok Build CLI 已断开。'),
          rpc: (error) => {
            const data = record(error.data);
            if (error.code === -32000 || /authentication required|unauthenticated/iu.test(error.message)) return authRequired();
            const quota = /quota|rate.limit|resource.exhausted|\b429\b/iu.test([error.message, data.message, data.error_kind].filter((value) => typeof value === 'string').join(' '));
            const failure = quota ? this.error('QUOTA', 'Grok 额度已用尽或已达到限流，请稍后重试。') : this.error('RPC', 'Grok Build CLI 拒绝了请求。');
            return Object.assign(failure, { promptUsage: data.promptUsage });
          },
        },
        onMessage: (source, message) => {
          if ('method' in message && !('id' in message) && (message.method === '_x.ai/models/update' || message.method === 'x.ai/models/update')) {
            const params = record(message.params);
            catalog.models = legacyModels(record(params.params ?? params));
            catalog.changes.dispatchEvent(new Event('update'));
          } else if (options.onMessage) options.onMessage(source, message);
          else this.onMessage(source, message);
        },
        onClose: (source) => {
          catalog.changes.dispatchEvent(new Event('update'));
          this.releaseConnection(source);
        },
      });
    } catch (error) {
      cleanupPlugin();
      throw error;
    }
    if (this.disposed || connection.isClosed || revision !== this.revision) {
      connection.close();
      cleanupPlugin();
      throw this.error('EXIT', 'Grok Build 连接已关闭。');
    }
    const authMethods = connection.authMethods.map((method) => record(method).id);
    if (authMethods.some((id) => id !== 'grok.com' && id !== 'cached_token') || !authMethods.includes('cached_token')) {
      connection.close();
      cleanupPlugin();
      throw authRequired();
    }
    this.processes.add(connection);
    this.processCatalogs.set(connection, catalog);
    return connection;
  }

  /** 冷启动可能先返回内置模型；仅为账号已提供的目标等待本进程刷新，最长 15 秒。 */
  protected override async waitForSessionModel(connection: AcpConnection, modelId: string): Promise<boolean> {
    const catalog = this.processCatalogs.get(connection);
    if (!catalog || !this.readAvailableModels().some((model) => model.id === modelId)) return false;
    const deadline = AbortSignal.timeout(15_000);
    while (!connection.isClosed) {
      if (catalog.models.some((model) => model.id === modelId)) return true;
      if (deadline.aborted) return false;
      await once(catalog.changes, 'update', { signal: deadline }).catch((error: unknown) => {
        if (!deadline.aborted) throw error;
      });
    }
    throw this.error('EXIT', 'Grok Build CLI 已断开。');
  }

  protected async requireAccount(): Promise<void> {
    if (this.catalog.status === 'checking' && this.accountOperation) await this.accountOperation;
    if (!this.enabled || (this.catalog.status !== 'ready' && (await this.refreshAccount()).status !== 'ready')) throw authRequired();
  }

  protected override runBlocked(): Error | null {
    return this.catalog.status === 'ready' ? null : authRequired();
  }

  /** Grok 的规则字段是原生系统上下文；MCP 已由进程级 --plugin-dir 注入，此处保持空数组避免 session/new 重复连接。 */
  protected override async sessionParameters(cwd: string, nativeSessionId?: string, _mcpServer?: AcpMcpHttpServerSpec, workspaceInstructions?: string): Promise<Record<string, unknown>> {
    const params = await super.sessionParameters(cwd, nativeSessionId);
    const globalRules = await readFile(join(this.options.agentRulesDirectory, 'AGENTS.md'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const rules = [globalRules.trim(), workspaceInstructions?.trim() ?? ''].filter(Boolean).join('\n\n');
    return { ...params, _meta: { ...(rules ? { rules } : {}), askUserQuestion: true, clientStatusLine: true } };
  }

  /** 权限卡仍由 Zeus 处理，原生计划模式在提示词发出前确认。 */
  protected async configureMode(session: AcpSessionConfiguration, input: AcpRunConfiguration, timeoutMs?: number | null): Promise<void> {
    if (session.readOnly) return;
    const modes = record(session.config.modes);
    const mode = input.permissionMode === 'read-only' || input.workMode === 'plan' ? 'plan' : 'default';
    if (modes.currentModeId === mode) return;
    if (Array.isArray(modes.availableModes) && !modes.availableModes.some((option) => record(option).id === mode)) {
      throw this.error('MODE_UNAVAILABLE', 'Grok Build 未开放本轮所需的模式，消息尚未发送。');
    }
    await session.connection.request('session/set_mode', { sessionId: session.identity.nativeSessionId, modeId: mode }, timeoutMs);
    session.config.modes = { ...modes, currentModeId: mode };
  }

  protected markAuthRequired(error: Error): void {
    this.official = undefined;
    this.setCatalog({ status: 'sign_in_required', models: [], message: error.message });
  }

  protected readTurnUsage(result: Record<string, unknown>, modelId: string | null): AgentTurnUsage | undefined {
    const meta = record(result._meta);
    if (typeof meta.modelId === 'string' && meta.modelId !== modelId) return undefined;
    const usage = record(meta.usage ?? result.promptUsage);
    const observed = {
      totalTokens: tokenCount(usage.totalTokens),
      inputTokens: tokenCount(usage.inputTokens),
      outputTokens: tokenCount(usage.outputTokens),
      cachedInputTokens: tokenCount(usage.cachedReadTokens),
      cacheWriteInputTokens: tokenCount(usage.cacheCreationTokens),
      reasoningOutputTokens: tokenCount(usage.reasoningTokens),
    };
    const { inputTokens, outputTokens, totalTokens } = observed;
    if (inputTokens !== null && (observed.cachedInputTokens ?? 0) + (observed.cacheWriteInputTokens ?? 0) > inputTokens) {
      observed.cachedInputTokens = null;
      observed.cacheWriteInputTokens = null;
    }
    if (outputTokens !== null && observed.reasoningOutputTokens !== null && observed.reasoningOutputTokens > outputTokens) observed.reasoningOutputTokens = null;
    const fields = tokenUsageFields.filter((field) => observed[field] !== null);
    if (!fields.length || (usage.usageIsIncomplete === true && usage.modelCalls === 0)) return undefined;
    const complete = usage.usageIsIncomplete !== true && inputTokens !== null && outputTokens !== null && totalTokens === inputTokens + outputTokens;
    return {
      usage: {
        totalTokens: totalTokens ?? 0,
        inputTokens: inputTokens ?? 0,
        outputTokens: outputTokens ?? 0,
        cachedInputTokens: observed.cachedInputTokens ?? 0,
        cacheWriteInputTokens: observed.cacheWriteInputTokens ?? 0,
        reasoningOutputTokens: observed.reasoningOutputTokens ?? 0,
      },
      fields,
      complete,
    };
  }

  /** 将 Grok 的扩展封套还原为真实请求，阻止模型自行把计划轮切换为写入。 */
  protected override onMessage(connection: AcpConnection, message: CodexWireMessage): void {
    if ('method' in message && message.method.startsWith('_x.ai/')) {
      const wrapped = record(message.params);
      message = { ...message, method: message.method.slice(1), params: wrapped.params ?? message.params };
    }
    if ('method' in message && !('id' in message) && message.method === 'x.ai/session_notification') {
      const params = record(message.params);
      const update = record(params.update);
      if (update.sessionUpdate === 'session_status') {
        const window = record(update.context_window);
        super.onMessage(connection, {
          method: 'session/update',
          params: { sessionId: params.sessionId, update: { sessionUpdate: 'usage_update', used: window.context_tokens, size: window.context_window_size } },
        });
      }
      return;
    }
    if ('method' in message && 'id' in message && message.method === 'x.ai/exit_plan_mode') {
      void connection.reply({ id: message.id, result: { outcome: 'cancelled', feedback: '请在当前轮回复中提供计划。由用户另行开启实施。' } }).catch(() => connection.close());
      return;
    }
    super.onMessage(connection, message);
  }

  protected override questionExtension(method: string, params: Record<string, unknown>): AcpQuestionExtension | undefined {
    if (method !== 'x.ai/ask_user_question') return undefined;
    const questions = grokQuestions(params.questions);
    const cancelled = { outcome: 'cancelled' };
    return {
      questions,
      cancelled,
      answer(response) {
        const values = record(record(response).answers);
        if (!Object.keys(values).length) return cancelled;
        const error = validateCanonicalRequestUserInputAnswers({ questions }, values);
        if (error) throw new Error(error);
        const answers: Record<string, string[]> = {};
        const annotations: Record<string, { notes: string }> = {};
        for (const question of questions) {
          const picked = record(values[question.id]).answers as string[];
          const choices = new Set(question.options?.map((option) => option.label) ?? []);
          answers[question.question] = picked.map((label) => (choices.has(label) ? label : 'Other'));
          const notes = picked.find((label) => !choices.has(label));
          if (notes) annotations[question.question] = { notes };
        }
        return { outcome: 'accepted', answers, ...(Object.keys(annotations).length ? { annotations } : {}) };
      },
    };
  }

  private setCatalog(catalog: GrokAccountCatalog): void {
    const previous = this.catalog;
    this.catalog = catalog;
    if (catalog.status !== previous.status || JSON.stringify(catalog.models) !== JSON.stringify(previous.models)) this.options.onAccountCatalogChanged(catalog);
  }
}

/** 提问以本次请求中的原始题目和选项标签回写。 */
function grokQuestions(value: unknown): CanonicalRequestUserInputQuestion[] {
  if (!Array.isArray(value)) return [];
  const questions: CanonicalRequestUserInputQuestion[] = [];
  for (const item of value.map(record)) {
    if (typeof item.question !== 'string' || !item.question.trim() || questions.some((question) => question.question === item.question) || !Array.isArray(item.options)) return [];
    const labels = new Set<string>();
    const options = [];
    for (const option of item.options.map(record)) {
      if (typeof option.label !== 'string' || !option.label.trim() || labels.has(option.label)) return [];
      labels.add(option.label);
      options.push({ label: option.label, description: typeof option.description === 'string' ? option.description : '' });
    }
    if (!options.length) return [];
    questions.push({ id: `q${questions.length}`, question: item.question, header: '', options, multiple: item.multiSelect === true, isOther: true, isSecret: false });
  }
  return questions;
}

function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** 官方额度的周期和百分比从 Grok 的 billing 回执获取。 */
function grokOfficialUsage(value: unknown, fetchedAt: string): CodexOfficialUsageSnapshot | undefined {
  const billing = record(record(value).result ?? value);
  const config = record(billing.config);
  const period = record(config.currentPeriod);
  const used = config.creditUsagePercent;
  const resets = typeof period.end === 'string' ? Date.parse(period.end) : NaN;
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) return undefined;
  return {
    state: 'available',
    accountScopeId: null,
    accountType: 'grok',
    planType: typeof billing.subscriptionTier === 'string' ? billing.subscriptionTier : null,
    lifetimeTokens: null,
    peakDailyTokens: null,
    longestRunningTurnSec: null,
    currentStreakDays: null,
    longestStreakDays: null,
    dailyUsageBuckets: null,
    rateLimitWindows: [
      {
        limitId: 'grok-build',
        limitName: 'Grok Build',
        kind: 'primary',
        usedPercent: used,
        remainingPercent: 100 - used,
        windowDurationMins: null,
        resetsAt: Number.isFinite(resets) ? Math.floor(resets / 1000) : null,
      },
    ],
    hasCredits: null,
    creditBalance: null,
    creditsUnlimited: false,
    fetchedAt,
    stale: false,
    error: null,
  };
}

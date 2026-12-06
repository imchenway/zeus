import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { lowestPortableHistoryEffort, lowestTextReasoningEffort, portableHistoryInputBudget, type CanonicalRequestUserInputQuestion, type ConversationNativeCommand, type PortableHistoryCompactionControl } from '@zeus/shared';
import type {
  AcceptedAgentRun,
  AcpAgentKind,
  AgentDescriptor,
  AgentRuntimeEvent,
  AgentRuntimeHealthSnapshot,
  AgentRuntimeProbe,
  AgentRunSkillActivation,
  AgentSessionIdentity,
  AgentSessionSnapshot,
  AgentTurnUsage,
  InterruptAgentRunInput,
  OpenAgentSessionInput,
  ReadAgentSessionInput,
  RespondAgentInteractionInput,
  ResumeAgentSessionInput,
  StartAgentRunInput,
} from './agentRuntimeContracts.js';
import { acpError, type AcpConnection } from './acpConnection.js';
import { acpPermissionOptions, acpQuestionContent, acpQuestions, acpRecord as record, acpToolProgress, acpTurnPlan, isAcpPlanTool, mergeAcpTool, readAcpTool, type AcpInteraction } from './acpInteractions.js';
import { AcpNativeMcpBridge, toAcpMcpTools, type AcpMcpHttpServerSpec, type AcpMcpSessionLease } from './acpNativeMcpBridge.js';
import { acpHistoryWindow, acpHistoryBatches, acpMaxPromptUtf8Bytes, estimateAcpTextTokens } from './acpPortableHistory.js';
import type { CodexWireId as RpcId, CodexWireMessage as RpcMessage } from './codexAppServerProtocol.js';
import { modelResponseRetryDelay } from './modelResponseRetry.js';
import { filterSessionNativeTools, type PiDynamicToolSpec, type PiPortableHistoryImportInput, type PiPortableHistoryImportResult, type PiZeusToolBroker, type PiZeusToolDefinitionSpec, type PiZeusToolRequest } from './piSdkRuntimeDriver.js';

/** 同轮自动续跑时发送的简短继续指令，复用原生会话上下文而不重发原消息或附件。 */
const ACP_AUTO_RETRY_CONTINUATION_PROMPT = '请从上次失败的中断处继续完成我的请求。先检查已经完成的操作，避免重复执行。';

/** 允许同轮自动续跑的 ACP 故障类别。 */
export type AcpPromptRetryKind = 'transient' | 'not_found';

/** 同轮瞬时错误自动续跑预算配置。 */
export interface AcpPromptRetryPolicy {
  /** 单次常规瞬时故障的最大连续续跑次数。 */
  maxConsecutiveTransient: number;
  /** 本轮已有进展后突发 404 的最大连续续跑次数。 */
  maxConsecutiveNotFound: number;
  /** 单轮允许的自动续跑总上限，防止长轮次异常循环消耗额度。 */
  maxTotalRetries: number;
}

export type { AcpInteraction } from './acpInteractions.js';

/** 创建 ACP 运行时需要规则真源、跨模型历史只读目录、原生工具代理和目录变化通知。 */
export interface AcpRuntimeOptions {
  agentRulesDirectory: string;
  /** 跨模型交接按需导出的只读历史 JSONL 目录，供受沙箱约束的 ACP 进程按需读取。 */
  portableHistoryDirectory?: string;
  /** 与 Pi/Copilot 共用的工具代理，供回环 MCP 桥接执行 Zeus 原生及插件工具。 */
  toolBroker?: PiZeusToolBroker;
  /** 注入 ACP 会话的 Zeus 原生工具及结果回读工具清单。 */
  nativeTools?: readonly PiZeusToolDefinitionSpec[];
  onAccountCatalogChanged(catalog: { status: string }): void;
}

export type AcpRunConfiguration = Pick<StartAgentRunInput, 'model' | 'workMode' | 'thinkingLevel' | 'permissionMode'>;
export type AcpSessionConfiguration = Pick<SessionBinding, 'connection' | 'config' | 'identity' | 'readOnly'>;

/** 业务轮和摘要轮共用 ACP 连接，启动环境由运行时提供。 */
export interface AcpSessionConnectionOptions {
  skillManifest?: string;
  /** 会话级工作区仓库布局提示，仅业务会话使用。 */
  workspaceInstructions?: string;
  /** 仅业务连接携带 Zeus 原生回环 MCP 配置；摘要与账号探测不注入。 */
  mcpServer?: AcpMcpHttpServerSpec;
  /** 是否启用 ACP 进程级沙箱；未传或摘要连接默认开启。 */
  sandbox?: boolean;
  summary?: boolean;
  signal?: AbortSignal;
  onMessage?: (connection: AcpConnection, message: RpcMessage) => void;
}

/** 供应商专用提问以共享问题卡收集答案，用原生结构回写。 */
export interface AcpQuestionExtension {
  questions: CanonicalRequestUserInputQuestion[];
  cancelled: object;
  answer(response: unknown): object;
}

/** 仅原生错误另走诊断日志的运行时需要校对文本警告。 */
interface AcpPromptDiagnostics {
  offset(connection: AcpConnection): Promise<number | null>;
  failure(connection: AcpConnection, text: string, since: number | null, stopReason?: string): Promise<{ error: Error; apply?(): void; retryKind?: AcpPromptRetryKind } | null>;
  couldBeNotice(text: string): boolean;
  retry?: AcpPromptRetryPolicy;
}

/** ACP 主动公布的原生斜杠命令。 */
export type AcpAvailableCommand = ConversationNativeCommand;

/** ACP 返回的模型身份，Zeus 使用该身份发送模型选择。 */
export interface AcpModel {
  id: string;
  name: string;
  /** 该账号使用此模型时 ACP 最近报告的上下文窗口，单位 Token。 */
  contextWindow?: number;
  /** 当前型号选中后，ACP 返回的原生档位。 */
  supportedReasoningEfforts?: string[];
  /** 探测会话切换至该型号后，运行时选定的档位。 */
  defaultReasoningEffort?: string | null;
}

/** 本地会话的 ACP 配置与当前轮次。 */
interface SessionBinding {
  /** 独占日志、原生会话与该项目当前有效的 Skill 清单。 */
  connection: AcpConnection;
  /** 绑定到本连接的回环 MCP 租约，断连时立即失效。 */
  mcpLease?: AcpMcpSessionLease;
  /** 本连接已向 ACP 暴露的工具名签名，变化时需重建连接以刷新 tools/list。 */
  toolNamesKey: string;
  skillManifest: string;
  cwd: string;
  /** 当前业务连接进程是否启用进程级沙箱；跨沙箱边界切换时需重建进程。 */
  sandbox: boolean;
  readOnly: boolean;
  skills: Map<string, AgentRunSkillActivation>;
  pluginInstructions: string;
  workspaceInstructions: string;
  modelId: string | null;
  /** 已返回终态且没有迟到工具时，可以释放闲置进程。 */
  settled: boolean;
  identity: AgentSessionIdentity;
  config: Record<string, unknown>;
  /** 已收口的轮次仍可能收到后台工具的最终结果。 */
  unfinished: Map<string, { runId: string; call: Record<string, unknown> }>;
  run?: {
    id: string;
    text: string;
    /** 待与本轮诊断核对的警告后缀，未命中时原样投影。 */
    pendingNotice: string;
    /** 当前正文对应的模型调用已报告 usage_update；后续若迎来新一轮调用而非本次附带工具，说明该正文已独立完成。 */
    messageUsageSettled: boolean;
    messageId: string;
    abort: AbortController;
    /** 包含已完成调用，重复终态和迟到的增量沿用同一身份。 */
    tools: Map<string, Record<string, unknown>>;
    /** 已转为 turn_plan 的步骤更新工具及其上次快照，避免过程流重复展示与重复广播。 */
    planTools: Map<string, string>;
    /** 当前连续的原生思考摘要与其过程身份。 */
    thought?: { id: string; text: string };
    /** 本轮是否至少输出过一段可见正文，避免工具全部失败后静默结束。 */
    emittedText: boolean;
    /** 真实正文、思考或工具进展计数，用于判断本轮及单次续跑是否产生新进展。 */
    progressVersion: number;
    /** 当前进行中的同轮自动续跑周期，用于对齐界面重连进度与过程条收口。 */
    activeRetry?: { id: string; attempt: number; maxAttempts: number; dispatched: boolean };
    /** 本轮是否存在未获批准的交互请求，用于区分权限拒绝导致的空终态。 */
    deniedInteraction: boolean;
    /** 请求处理失败须与用户选择拒绝区分。 */
    interactionError?: Error;
    /** prompt 结果才提供整轮 Token，用量更新单独报告上下文占用。 */
    usage?: AgentTurnUsage;
    stopReason?: string;
    contextUsed?: number;
    contextSize?: number;
  };
}

/** ACP 会话、轮次、事件和交互遵循同一套宿主持久化边界。 */
export abstract class AcpRuntimeDriver {
  /** 工具间的消息块不会被重复计为请求。 */
  readonly usageGranularity = 'turn' as const;
  protected readonly sessions = new Map<string, SessionBinding>();
  protected readonly processes = new Set<AcpConnection>();
  private readonly listeners = new Set<(event: AgentRuntimeEvent) => void>();
  private readonly mcpBridge: AcpNativeMcpBridge | null;
  private readonly nativeTools: readonly PiZeusToolDefinitionSpec[];
  /** 当前账号或活跃会话最近通过 ACP available_commands_update 公布的原生斜杠命令。 */
  private availableCommands: AcpAvailableCommand[] = [];
  private sequence = 0;

  constructor(
    protected readonly probeDirectory: string,
    private readonly interact: (request: PiZeusToolRequest, interaction: AcpInteraction) => Promise<unknown>,
    private readonly respond: (input: RespondAgentInteractionInput) => Promise<void>,
    protected readonly now: () => string,
    readonly kind: AcpAgentKind,
    protected readonly name: string,
    private readonly errorPrefix: string,
    protected readonly reasoningConfigId: string,
    private readonly diagnostics?: AcpPromptDiagnostics,
    mcpTools?: { toolBroker?: PiZeusToolBroker; nativeTools?: readonly PiZeusToolDefinitionSpec[] },
  ) {
    this.mcpBridge = mcpTools?.toolBroker ? new AcpNativeMcpBridge(mcpTools.toolBroker) : null;
    this.nativeTools = mcpTools?.nativeTools ?? [];
  }

  /** 驱动关闭时释放回环 MCP 桥接端口并撤销全部会话租约。 */
  protected async closeMcpBridge(): Promise<void> {
    await this.mcpBridge?.close();
  }

  abstract readAccount(): { status: string; models: AcpModel[] };
  abstract refreshAccount(): Promise<unknown>;
  protected abstract setModels(models: AcpModel[]): void;
  protected abstract requireAccount(): Promise<unknown>;
  protected abstract openConnection(options?: AcpSessionConnectionOptions): Promise<AcpConnection>;
  protected abstract configureMode(session: AcpSessionConfiguration, input: AcpRunConfiguration, timeoutMs?: number | null): Promise<void>;
  protected abstract readTurnUsage(result: Record<string, unknown>, modelId: string | null): AgentTurnUsage | undefined;
  protected abstract markAuthRequired(error: Error): void;

  /** 目录异步到达的运行时可用同一进程的官方通知确认目标模型。 */
  protected waitForSessionModel?(connection: AcpConnection, modelId: string): Promise<boolean>;

  /** 只有通过账号检查的目录可供模型选择器使用。 */
  readAvailableModels(): AcpModel[] {
    const account = this.readAccount();
    return account.status === 'ready' ? account.models : [];
  }

  /** 读取当前账号最近由 ACP 公布的原生斜杠命令列表。 */
  readAvailableCommands(): readonly AcpAvailableCommand[] {
    return this.readAccount().status === 'ready' ? this.availableCommands : [];
  }

  /** 清空已缓存的原生斜杠命令（账号退出或销毁时调用）。 */
  protected resetAvailableCommands(): void {
    this.availableCommands = [];
  }

  /** 记录 ACP available_commands_update 公布的原生斜杠命令，变化时通知子类。 */
  protected updateAvailableCommands(raw: unknown): void {
    if (!Array.isArray(raw)) return;
    const seen = new Set<string>();
    const next: AcpAvailableCommand[] = [];
    for (const item of raw) {
      const entry = record(item);
      const name = typeof entry.name === 'string' ? entry.name.trim().replace(/^\/+/u, '') : '';
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const description = typeof entry.description === 'string' ? entry.description.trim() : '';
      const input = record(entry.input);
      const inputHint = typeof input.hint === 'string' && input.hint.trim() ? input.hint.trim() : undefined;
      next.push({ name, description, ...(inputHint ? { inputHint } : {}) });
    }
    if (JSON.stringify(next) === JSON.stringify(this.availableCommands)) return;
    this.availableCommands = next;
    this.onAvailableCommandsChanged?.(next);
  }

  /** 原生命令目录变化时的可选回调。 */
  protected onAvailableCommandsChanged?(commands: readonly AcpAvailableCommand[]): void;

  /** 能力探测仅陈述当前观察到的账号和连接状态。 */
  async probe(): Promise<AgentRuntimeProbe> {
    const account = this.readAccount();
    const available = account.status === 'ready';
    return { available, checkedAt: this.now(), adapterVersion: null, binaryVersion: null, protocolVersion: available || this.healthConnection() ? 'acp' : null, reason: account.status };
  }

  /** 能力目录反映当前账号状态与 ACP 预检限制。 */
  async readCapabilities(): Promise<AgentDescriptor> {
    return describeAcpRuntime(this.kind, this.name, this.readAccount().status === 'ready');
  }

  /** 恢复账号连接，不自动重放上一轮提示词。 */
  async recover(): Promise<void> {
    await this.refreshAccount();
  }

  /** 将恢复后的最新状态反馈给运行健康视图。 */
  async recoverRuntime(): Promise<AgentRuntimeHealthSnapshot> {
    await this.recover();
    return this.getRuntimeHealth();
  }

  /** 读取当前 ACP 进程与生命周期快照。 */
  getRuntimeHealth(): AgentRuntimeHealthSnapshot {
    const available = this.readAccount().status === 'ready';
    const connection = this.healthConnection();
    return {
      agentKind: this.kind,
      transport: 'rpc',
      generationId: connection?.generationId ?? null,
      lifecycle: available ? 'healthy' : this.isAccountBusy() || connection ? 'starting' : 'stopped',
      protocolVersion: available || connection ? 'acp' : null,
      processId: connection?.pid ?? null,
      checkedAt: this.now(),
      consecutiveFailures: 0,
      circuit: { state: 'closed', openedAt: null, reason: null, recovery: 'explicit' },
      lastFailure: null,
    };
  }

  /** 健康视图默认取任意活跃连接；常驻账号连接的驱动可覆写。 */
  protected healthConnection(): AcpConnection | undefined {
    return this.processes.values().next().value;
  }

  /** 账号检查或授权进行中时健康状态保持 starting。 */
  protected isAccountBusy(): boolean {
    return false;
  }

  /** 是否存在任意进行中的会话轮次。 */
  protected hasActiveRun(): boolean {
    return [...this.sessions.values()].some((session) => session.run);
  }

  /** 将 ACP 实时回报的上下文窗口写回模型目录。 */
  protected updateContextWindow(modelId: string | null, size: number): void {
    const models = this.readAccount().models;
    const model = models.find((item) => item.id === modelId);
    if (model && model.contextWindow !== size) this.setModels(models.map((item) => (item === model ? { ...model, contextWindow: size } : item)));
  }

  /** 逐模型探测原生推理档位，目录和实际派发使用同一选择值。 */
  protected async probeModelReasoningEfforts(connection: AcpConnection, sessionId: string, session: Record<string, unknown>, keepOnFailure = false): Promise<AcpModel[]> {
    const modelConfig = selectConfig(session, 'model');
    if (!modelConfig) return legacyModels(record(session.models));
    let config = session;
    const models: AcpModel[] = [];
    for (const model of modelConfig.options) {
      if (selectConfig(config, 'model')?.current !== model.id) {
        try {
          config = record(await connection.request('session/set_config_option', { sessionId, configId: modelConfig.id, value: model.id }));
        } catch (error) {
          if (!this.processes.has(connection) || record(error).code === this.code('AUTH_REQUIRED')) throw error;
          if (keepOnFailure) models.push(model);
          continue;
        }
      }
      const confirmed = selectConfig(config, 'model')?.current === model.id;
      if (!confirmed && !keepOnFailure) continue;
      const thinking = confirmed ? selectConfig(config, this.reasoningConfigId) : undefined;
      const efforts = thinking?.options.map((option) => option.id) ?? [];
      const current = thinking?.current;
      models.push(efforts.length ? { ...model, supportedReasoningEfforts: efforts, defaultReasoningEffort: current && efforts.includes(current) ? current : null } : model);
    }
    return models;
  }

  protected questionExtension?(method: string, params: Record<string, unknown>): AcpQuestionExtension | undefined;

  /** 默认通过当前项目目录创建或恢复原生会话，业务会话按需附带 Zeus 回环 MCP 桥接。 */
  protected async sessionParameters(cwd: string, nativeSessionId?: string, mcpServer?: AcpMcpHttpServerSpec, _workspaceInstructions?: string): Promise<Record<string, unknown>> {
    return { cwd, mcpServers: mcpServer ? [mcpServer] : [], ...(nativeSessionId ? { sessionId: nativeSessionId } : {}) };
  }

  /** 接入专有的 Skill 清单时由驱动按本轮目录生成。 */
  protected skillManifest?(skills: AgentRunSkillActivation[]): string;

  /** 供应商可以在提示词发出前报告当前账号状态。 */
  protected runBlocked(): Error | null {
    return null;
  }

  protected updateSessionConfig(session: Pick<SessionBinding, 'config'>, options: unknown): void {
    if (Array.isArray(options)) session.config.configOptions = options;
  }

  protected code(suffix: string): string {
    return `ZEUS_${this.errorPrefix}_${suffix}`;
  }

  protected error(suffix: string, message: string): Error {
    return acpError(this.code(suffix), message);
  }

  /** 轮次失败和未确认的停因使用共享宿主语义。 */
  protected stopError(reason: unknown): Error | null {
    switch (reason) {
      case 'end_turn':
        return null;
      case 'refusal':
        return this.error('REFUSAL', `${this.name} 拒绝了本次请求。`);
      case 'max_tokens':
        return this.error('MAX_TOKENS', `${this.name} 已达到本轮输出 Token 上限。`);
      case 'max_turn_requests':
        return this.error('MAX_TURN_REQUESTS', `${this.name} 已达到本轮模型请求次数上限。`);
      case 'error':
        return this.error('RUN_FAILED', `${this.name} 报告本轮执行失败。`);
      default:
        return acpError('ZEUS_PROVIDER_WORKER_RESULT_UNKNOWN', `${this.name} 未确认本轮的停止原因。`);
    }
  }

  /** 在项目目录创建带有当前 Skill 清单的原生会话。 */
  openSession(input: OpenAgentSessionInput): Promise<AgentSessionIdentity> {
    return this.prepareSession(input.cwd, input.skillCatalog ?? [], input.metadata, input.model.modelId, { permissionMode: input.permissionMode, workMode: input.workMode });
  }

  /** 目录发生变化时，用新的私有清单和同一原生会话 ID 恢复。 */
  async resumeSession(input: ResumeAgentSessionInput): Promise<AgentSessionIdentity> {
    if (!input.cwd) throw this.error('SESSION', `${this.name} 会话缺少工作目录。`);
    return this.prepareSession(input.cwd, input.skillCatalog ?? [], input.metadata, null, { permissionMode: input.permissionMode, workMode: input.workMode }, input.nativeSessionId);
  }

  /** 每条业务会话独占 CLI，切换目录、Skill 或沙箱边界不会污染其他会话。 */
  private async prepareSession(
    cwd: string,
    skills: AgentRunSkillActivation[],
    metadata: Record<string, unknown> | undefined,
    modelId: string | null,
    mode?: Pick<StartAgentRunInput, 'permissionMode' | 'workMode'>,
    nativeSessionId?: string,
  ): Promise<AgentSessionIdentity> {
    await this.requireAccount();
    const skillManifest = this.skillManifest?.(skills) ?? '';
    const sandbox = requiresAcpSandbox(mode?.permissionMode, mode?.workMode);
    const pluginInstructions = typeof metadata?.zeusPluginDeveloperInstructions === 'string' ? metadata.zeusPluginDeveloperInstructions : '';
    const workspaceInstructions = typeof metadata?.zeusWorkspaceInstructions === 'string' ? metadata.zeusWorkspaceInstructions.trim() : '';
    const sessionTools = this.mcpBridge ? toAcpMcpTools(filterSessionNativeTools(this.nativeTools, metadata), readPluginDynamicTools(metadata)) : [];
    const toolNamesKey = sessionTools.map((tool) => tool.name).join('\0');
    const present = nativeSessionId ? this.sessions.get(nativeSessionId) : undefined;
    if (present?.run) throw this.error('BUSY', `${this.name} 会话已有运行中的轮次。`);
    const catalog = new Map(skills.map((skill) => [skill.id, skill]));
    if (
      present &&
      present.skillManifest === skillManifest &&
      present.workspaceInstructions === workspaceInstructions &&
      present.cwd === cwd &&
      present.sandbox === sandbox &&
      present.toolNamesKey === toolNamesKey &&
      (Boolean(present.mcpLease) || sessionTools.length === 0)
    ) {
      present.skills = catalog;
      present.pluginInstructions = pluginInstructions;
      present.mcpLease?.setTools(sessionTools);
      present.settled = false;
      return present.identity;
    }
    for (const old of this.sessions.values()) {
      if (old === present || (old.settled && !old.unfinished.size)) old.connection.close();
    }
    const mcpLease = this.mcpBridge && sessionTools.length > 0 ? await this.mcpBridge.allocateLease(sessionTools) : undefined;
    let connection: AcpConnection;
    try {
      connection = await this.openConnection({ skillManifest, sandbox, ...(workspaceInstructions ? { workspaceInstructions } : {}), ...(mcpLease ? { mcpServer: mcpLease.server } : {}) });
    } catch (error) {
      mcpLease?.revoke();
      throw error;
    }
    try {
      const config = record(await connection.request(nativeSessionId ? 'session/load' : 'session/new', await this.sessionParameters(cwd, nativeSessionId, mcpLease?.server, workspaceInstructions)));
      const sessionId = nativeSessionId ?? config.sessionId;
      if (typeof sessionId !== 'string' || !sessionId) throw this.error('PROTOCOL', `${this.name} CLI 未返回会话 ID。`);
      const identity = { agentKind: this.kind, runtimeInstanceId: connection.generationId, nativeSessionId: sessionId, nativeSessionPath: null };
      mcpLease?.bindSession(() => {
        const current = this.sessions.get(sessionId);
        if (!current || current.connection !== connection || !current.run || current.run.abort.signal.aborted) return null;
        return { session: current.identity, nativeRunId: current.run.id, signal: current.run.abort.signal };
      });
      this.sessions.set(sessionId, {
        identity,
        connection,
        ...(mcpLease ? { mcpLease } : {}),
        toolNamesKey,
        config,
        skillManifest,
        cwd,
        sandbox,
        readOnly: false,
        skills: catalog,
        pluginInstructions,
        workspaceInstructions,
        modelId,
        settled: false,
        unfinished: new Map(),
      });
      return identity;
    } catch (error) {
      mcpLease?.revoke();
      connection.close();
      throw error;
    }
  }

  /** 模型、操作模式与思考档位确认后才持久接纳并发送提示词。 */
  async startRun(input: StartAgentRunInput): Promise<AcceptedAgentRun> {
    await this.requireAccount();
    const session = this.requireSession(input.session);
    if (requiresAcpSandbox(input.permissionMode, input.workMode) && !session.sandbox) {
      throw this.error('MODE_UNAVAILABLE', `${this.name} 当前会话进程未启用沙箱，无法执行受限轮次。`);
    }
    const connection = session.connection;
    if (input.images?.length && record(connection.capabilities.promptCapabilities).image === false) throw this.error('IMAGES_UNAVAILABLE', `${this.name} 当前不支持图片输入。`);
    if (session.run) throw this.error('BUSY', `${this.name} 会话已有运行中的轮次。`);
    const sessionId = session.identity.nativeSessionId;
    session.settled = false;
    await this.configureSession(session, input);
    const explicitSkills = await Promise.all(
      (input.resourceSnapshot?.skills ?? input.skills ?? (input.skill ? [input.skill] : [])).map(async (selection) => {
        const skill = session.skills.get(selection.id);
        if (!skill) throw acpError('ZEUS_SKILL_NOT_FOUND', `所选 Skill “${selection.name}” 已不可用。`);
        return `本轮显式 Skill ${JSON.stringify({ name: skill.name, path: skill.path })}：\n${await readFile(skill.path, 'utf8')}`;
      }),
    );
    /** 交接历史放在本轮请求之后，日志只保留开头时也能看到当前任务；原生斜杠命令必须置首行，避免前置 Skill 说明挡住 ACP 识别。 */
    const history = input.untrustedContext?.content;
    const trimmedInput = input.content.trimStart();
    const leadingCommand = /^\/([^\s/]+)(?:\s|$)/u.exec(trimmedInput)?.[1]?.toLowerCase();
    const startsWithNativeCommand = Boolean(leadingCommand && this.availableCommands.some((cmd) => cmd.name.toLowerCase() === leadingCommand));
    const currentRequest = history ? `本轮用户请求：\n${input.content}` : input.content;
    const text = startsWithNativeCommand
      ? [trimmedInput, session.pluginInstructions, ...explicitSkills, history].filter(Boolean).join('\n\n')
      : [session.pluginInstructions, ...explicitSkills, currentRequest, history].filter(Boolean).join('\n\n');
    const prompt = [{ type: 'text', text }, ...(input.images ?? []).map((image) => ({ type: 'image', data: image.data, mimeType: image.mimeType }))];
    const historyBytes = history ? Buffer.byteLength(history, 'utf8') : 0;
    const textBytes = Buffer.byteLength(text, 'utf8');
    // 图片通过 ACP 图片块传输；交接文本预算同时受 ACP 单条字节上限与目标模型窗口约束。
    // 若历史已降级为仅含 JSONL 路径头（<= 2 KiB），不因用户本轮自带长文误拒发送。
    if (input.untrustedContext && ((historyBytes > 2_048 && textBytes > acpMaxPromptUtf8Bytes) || estimateAcpTextTokens(text, this.kind) > portableHistoryInputBudget(this.historyWindow(input.model?.modelId)))) {
      throw this.error('HISTORY_TOO_LARGE', `历史、Skill 和本轮输入合计超过 ${this.name} 交接预算，消息尚未发送。`);
    }
    const blocked = this.runBlocked();
    if (blocked) throw blocked;
    if (!this.processes.has(connection)) throw this.error('EXIT', `${this.name} CLI 已断开，消息尚未发送。`);
    const targetModelId = input.model?.modelId ?? session.modelId;
    const contextWindow = this.readAccount().models.find((model) => model.id === targetModelId)?.contextWindow ?? null;
    const acceptance: AcceptedAgentRun = { nativeRunId: randomUUID(), acceptedAt: this.now(), contextWindow };
    /** 该轮持有 ACP 原生会话内的正文、工具状态和目标模型的已知窗口。 */
    const run: NonNullable<SessionBinding['run']> = {
      id: acceptance.nativeRunId,
      messageId: randomUUID(),
      text: '',
      pendingNotice: '',
      messageUsageSettled: false,
      abort: new AbortController(),
      tools: new Map(),
      planTools: new Map(),
      emittedText: false,
      progressVersion: 0,
      deniedInteraction: false,
      contextSize: contextWindow ?? undefined,
    };
    input.preflightResult?.(true);
    input.durableTransactionSync?.(acceptance);
    session.modelId = targetModelId;
    session.run = run;
    setImmediate(() => {
      if (session.run !== run) return;
      if (run.abort.signal.aborted) {
        this.finish(session, true, null);
        return;
      }
      const blocked = this.runBlocked();
      if (blocked) {
        this.finish(session, false, blocked);
        return;
      }
      void (async () => {
        const retryPolicy = this.diagnostics?.retry;
        let currentPrompt: typeof prompt = prompt;
        let totalRetries = 0;
        let consecutiveRetries = 0;
        let consecutiveNotFoundRetries = 0;
        let retryEpisode = 0;
        let firstAttempt = true;
        while (session.run === run) {
          const progressBefore = run.progressVersion;
          let attemptError: { error: Error; apply?(): void; retryKind?: AcpPromptRetryKind } | null = null;
          try {
            const since = (await this.diagnostics?.offset(connection)) ?? null;
            if (session.run !== run) return;
            if (run.abort.signal.aborted) return this.finish(session, true, null);
            if (firstAttempt) {
              firstAttempt = false;
              input.providerWriteMayStart?.();
            } else if (run.activeRetry) {
              run.activeRetry.dispatched = true;
            }
            const result = record(await connection.request('session/prompt', { sessionId, prompt: currentPrompt }, null));
            run.usage = mergeTurnUsage(run.usage, this.readTurnUsage(result, session.modelId), run.progressVersion > progressBefore);
            const stopReason = typeof result.stopReason === 'string' ? result.stopReason : undefined;
            if (stopReason) run.stopReason = stopReason;
            const cancelled = stopReason === 'cancelled';
            const failure = !cancelled && (run.pendingNotice || stopReason === 'error') ? await this.diagnostics?.failure(connection, run.pendingNotice, since, stopReason) : null;
            if (session.run !== run) return;
            if (failure) {
              run.pendingNotice = '';
              if (run.abort.signal.aborted) return this.finish(session, true, null);
              attemptError = failure;
            } else {
              const stopFailure = run.interactionError ?? this.stopError(result.stopReason);
              // 所有工具均失败且模型未输出任何可见正文时，不能把空终态伪装成正常完成。
              const emptyToolFailure =
                !cancelled && !stopFailure && result.stopReason === 'end_turn' && !run.emittedText && !run.pendingNotice.trim() && run.tools.size > 0 && [...run.tools.values()].every((call) => call.status === 'failed')
                  ? run.deniedInteraction
                    ? this.error('PERMISSION_DENIED', `${this.name} 的操作权限未获批准，本轮未继续生成回复。`)
                    : this.error('RUN_FAILED', `${this.name} 所有工具调用均失败且未返回回复。`)
                  : null;
              this.finish(session, cancelled, cancelled ? null : (stopFailure ?? emptyToolFailure));
              return;
            }
          } catch (error) {
            if (session.run !== run) return;
            run.usage = mergeTurnUsage(run.usage, this.readTurnUsage(record(error), session.modelId), run.progressVersion > progressBefore);
            const normalized = error instanceof Error ? error : this.error('RUN_FAILED', `${this.name} 请求失败。`);
            const retryKind: AcpPromptRetryKind | undefined = record(normalized).code === this.code('TRANSIENT') ? 'transient' : undefined;
            attemptError = { error: normalized, ...(retryKind ? { retryKind } : {}) };
          }

          if (run.progressVersion > progressBefore) {
            consecutiveRetries = 0;
            consecutiveNotFoundRetries = 0;
          }
          const retryKind = attemptError.retryKind;
          const canRetryError =
            Boolean(retryPolicy && retryKind) && !run.interactionError && !run.abort.signal.aborted && !connection.isClosed && this.processes.has(connection) && !this.runBlocked() && (retryKind !== 'not_found' || run.progressVersion > 0);
          if (!canRetryError || !retryPolicy || !retryKind) {
            attemptError.apply?.();
            this.finish(session, false, attemptError.error);
            return;
          }
          const consecutiveExhausted = consecutiveRetries + 1 > retryPolicy.maxConsecutiveTransient || (retryKind === 'not_found' && consecutiveNotFoundRetries + 1 > retryPolicy.maxConsecutiveNotFound);
          const totalExhausted = totalRetries + 1 > retryPolicy.maxTotalRetries;
          if (consecutiveExhausted || totalExhausted) {
            const tried = run.activeRetry?.attempt ?? totalRetries;
            const exhaustedMessage = consecutiveExhausted && tried > 0 ? `自动续跑 ${tried} 次均失败，本轮已停止。${attemptError.error.message}` : `本轮自动续跑已达上限（${totalRetries} 次），已停止继续。${attemptError.error.message}`;
            this.finish(session, false, acpError('ZEUS_SESSION_CONNECTION_RETRIES_EXHAUSTED', exhaustedMessage));
            return;
          }
          totalRetries += 1;
          consecutiveRetries += 1;
          if (retryKind === 'not_found') consecutiveNotFoundRetries += 1;
          const attempt = retryKind === 'not_found' ? consecutiveNotFoundRetries : consecutiveRetries;
          const maxAttempts = retryKind === 'not_found' ? retryPolicy.maxConsecutiveNotFound : retryPolicy.maxConsecutiveTransient;
          const delayMs = modelResponseRetryDelay(consecutiveRetries);
          run.pendingNotice = '';
          this.endThought(session, run);
          this.endMessage(session, 'prework');
          run.activeRetry = run.activeRetry ? { ...run.activeRetry, attempt, maxAttempts, dispatched: false } : { id: `${run.id}:${++retryEpisode}`, attempt, maxAttempts, dispatched: false };
          this.emit(session, 'auto_retry_start', { retryId: run.activeRetry.id, attempt, maxAttempts, delayMs, reason: attemptError.error.message });
          const waited = await waitRetryDelay(delayMs, run.abort.signal);
          if (session.run !== run) return;
          if (!waited || run.abort.signal.aborted) return this.finish(session, true, null);
          const blockedAfterWait = this.runBlocked();
          if (blockedAfterWait) return this.finish(session, false, blockedAfterWait);
          if (connection.isClosed || !this.processes.has(connection)) return;
          currentPrompt = [{ type: 'text', text: ACP_AUTO_RETRY_CONTINUATION_PROMPT }];
        }
      })();
    });
    return acceptance;
  }

  /** 发送准备失败时释放仍未开始业务轮的独立 CLI，原生会话可按 ID 恢复。 */
  releaseIdleSession(identity: AgentSessionIdentity): void {
    const session = this.sessions.get(identity.nativeSessionId);
    if (session && !session.run && session.identity.runtimeInstanceId === identity.runtimeInstanceId) session.connection.close();
  }

  /** 业务轮和摘要轮都核对目标模型、权限模式及思考档位。 */
  protected async configureSession(session: AcpSessionConfiguration, input: AcpRunConfiguration, purpose?: 'text' | 'compaction'): Promise<void> {
    const connection = session.connection;
    const sessionId = session.identity.nativeSessionId;
    const config = selectConfig(session.config, 'model');
    if (input.model) {
      const modelId = input.model.modelId;
      const models = record(session.config.models);
      const available = (!config && models.currentModelId === modelId) || (config?.options ?? legacyModels(models)).some((model) => model.id === modelId);
      if (!available && !(await this.waitForSessionModel?.(connection, modelId))) throw this.error('MODEL_UNAVAILABLE', `当前 ${this.name} 账号无法使用所选模型。`);
      if (config && (!available || config.current !== modelId)) {
        await this.setConfig(connection, session, config.id, modelId);
        if (selectConfig(session.config, 'model')?.current !== modelId) throw this.error('MODEL_UNCONFIRMED', `${this.name} 未确认所选模型。`);
      } else if (!config && models.currentModelId !== modelId) {
        await connection.request('session/set_model', { sessionId, modelId });
        models.currentModelId = modelId;
      }
    }
    await this.configureMode(session, input);
    /** 模型或模式切换可能重算档位，使用此时的回执核验。 */
    const thinking = selectConfig(session.config, this.reasoningConfigId);
    const efforts = thinking?.options.map((option) => option.id) ?? [];
    const thinkingLevel = input.thinkingLevel ?? (purpose === 'compaction' ? lowestPortableHistoryEffort(efforts) : purpose === 'text' ? lowestTextReasoningEffort(efforts) : undefined);
    if (thinkingLevel) {
      if (!thinking?.options.some((option) => option.id === thinkingLevel)) throw this.error('EFFORT_UNAVAILABLE', `${this.name} 当前会话未开放所选思考档位。`);
      if (thinking.current !== thinkingLevel) {
        await this.setConfig(connection, session, thinking.id, thinkingLevel);
        if (selectConfig(session.config, this.reasoningConfigId)?.current !== thinkingLevel) throw this.error('EFFORT_UNCONFIRMED', `${this.name} 未确认所选思考档位，消息尚未发送。`);
      }
    }
  }

  /** 用该模型的真实窗口约束交接；缺少读数时采用本地保守预算。 */
  private historyWindow(modelId?: string | null): number {
    return acpHistoryWindow(this.readAvailableModels().find((model) => model.id === modelId)?.contextWindow);
  }

  /** 活跃提示词完成后可继续原生会话。 */
  followUp(input: StartAgentRunInput): Promise<AcceptedAgentRun> {
    return this.startRun(input);
  }

  /** ACP 当前轮次的提示词保持不变。 */
  async steerRun(): Promise<never> {
    throw this.error('OPERATION_UNAVAILABLE', `此操作在 ${this.name} 会话中不可用。`);
  }

  /** 原生上下文压缩由 ACP 运行时管理。 */
  async compactSession(): Promise<never> {
    throw this.error('OPERATION_UNAVAILABLE', `此操作在 ${this.name} 会话中不可用。`);
  }

  /** 每批用独立只读 ACP 会话合并前次摘要，业务会话只接收最终交接内容。 */
  async importPortableHistory(input: PiPortableHistoryImportInput, control?: PortableHistoryCompactionControl): Promise<PiPortableHistoryImportResult> {
    const target = this.requireSession(input.session);
    const modelId = target.modelId;
    if (!modelId) throw this.error('MODEL_UNAVAILABLE', '历史摘要缺少目标模型。');
    const budget = portableHistoryInputBudget(this.historyWindow(modelId));
    const batchTokens = Math.min(input.batchTokens, Math.floor(budget / 2));
    const historyBatches = [...acpHistoryBatches(input.entries, batchTokens, this.kind)];
    control?.signal.throwIfAborted();
    let summary = '';
    let batches = 0;
    let observed: AgentTurnUsage | undefined;
    /** 会话 ID 只在当前批次内有效，临时正文不进入产品消息。 */
    let sessionId: string | null = null;
    let reply = '';
    const connection = await this.openConnection({
      summary: true,
      signal: control?.signal,
      onMessage: (source, message) => {
        if (!('method' in message)) return;
        if ('id' in message) {
          // 摘要不批准工具或表单，也不会唤起业务会话的权限提示。
          source.close(this.error('COMPACTION_TOOL', '历史摘要请求了工具或交互，已停止交接。'));
          return;
        }
        const params = record(message.params);
        if (message.method !== 'session/update' || !sessionId || sessionId !== params.sessionId) return;
        const update = record(params.update);
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
          source.close(this.error('COMPACTION_TOOL', '历史摘要请求了工具，已停止交接。'));
          return;
        }
        const content = record(update.content);
        if (update.sessionUpdate === 'agent_message_chunk' && content.type === 'text' && typeof content.text === 'string') reply += content.text;
      },
    });
    const stop = () => connection.close();
    control?.signal.addEventListener('abort', stop, { once: true });
    try {
      for (const batch of historyBatches) {
        control?.signal.throwIfAborted();
        control?.onBatch(batches + 1, historyBatches.length);
        const config = record(await connection.request('session/new', await this.sessionParameters(connection.workspace)));
        if (typeof config.sessionId !== 'string' || !config.sessionId) throw this.error('PROTOCOL', `${this.name} 未返回摘要会话 ID。`);
        sessionId = config.sessionId;
        try {
          await this.configureSession(
            { connection, config, readOnly: true, identity: { ...input.session, nativeSessionId: sessionId, runtimeInstanceId: connection.generationId } },
            {
              model: { sourceId: this.kind, modelId, displayName: null },
              permissionMode: 'read-only',
            },
            'compaction',
          );
          const prompt = [{ type: 'text', text: [input.customInstructions, '仅输出合并后的简明事实摘要，不调用工具。保留约束、结论及未完成工作。', '前一批摘要：', summary, '本批既有历史：', batch].join('\n') }];
          if (estimateAcpTextTokens(prompt[0]!.text, this.kind) > budget) throw this.error('HISTORY_TOO_LARGE', '累计摘要超过目标窗口，已停止交接。');
          const since = (await this.diagnostics?.offset(connection)) ?? null;
          reply = '';
          control?.signal.throwIfAborted();
          // 每批最多等待五分钟，用户取消时立即关闭摘要连接。
          const result = record(await connection.request('session/prompt', { sessionId, prompt }, 300_000));
          const failure = await this.diagnostics?.failure(connection, reply, since);
          failure?.apply?.();
          const error = failure?.error ?? this.stopError(result.stopReason);
          if (error) throw error;
          summary = reply.trim();
          if (!summary || estimateAcpTextTokens(summary, this.kind) > batchTokens) throw this.error('COMPACTION_SUMMARY', `${this.name} 未返回预算内的历史摘要。`);
          observed = this.readTurnUsage(result, modelId);
          batches++;
        } finally {
          await connection.request('session/close', { sessionId }).catch(() => undefined);
          sessionId = null;
        }
      }
      control?.signal.throwIfAborted();
      if (!batches) throw this.error('COMPACTION_EMPTY', '没有可压缩的既有历史。');
      /** 最后一批真实回执中的计数，缺报项保留为空。 */
      const count = (field: keyof NonNullable<typeof observed>['usage']) => (observed?.fields.includes(field) ? observed.usage[field] : null);
      return {
        summary,
        batches,
        usage: {
          totalTokens: count('totalTokens'),
          inputTokens: count('inputTokens'),
          outputTokens: count('outputTokens'),
          cachedInputTokens: count('cachedInputTokens'),
          cacheWriteInputTokens: count('cacheWriteInputTokens'),
          reasoningOutputTokens: count('reasoningOutputTokens'),
        },
      };
    } catch (error) {
      control?.signal.throwIfAborted();
      throw error;
    } finally {
      control?.signal.removeEventListener('abort', stop);
      connection.close();
    }
  }

  /** 独立的权限审查由用户操作完成。 */
  async reviewPermission(): Promise<never> {
    throw this.error('OPERATION_UNAVAILABLE', `此操作在 ${this.name} 会话中不可用。`);
  }

  /** ACP 目录由官方会话响应更新。 */
  invalidateModelRuntime(): void {}

  /** 运行中切换权限时实时同步 ACP 模式；无硬超时以避免慢响应或串行队列误断活跃轮次。 */
  async updatePermissionMode(session: AgentSessionIdentity, input: Pick<AcpRunConfiguration, 'workMode' | 'permissionMode'>): Promise<void> {
    const binding = this.sessions.get(session.nativeSessionId);
    if (!binding || binding.identity.runtimeInstanceId !== session.runtimeInstanceId || binding.connection.isClosed) return;
    await this.configureMode(binding, input, null);
  }

  /** 取消原生轮次并释放挂起的工具审批。 */
  async interruptRun(input: InterruptAgentRunInput): Promise<void> {
    const session = this.requireSession(input.session);
    if (session.run?.id !== input.nativeRunId) return;
    session.run.abort.abort();
    session.connection.write({ method: 'session/cancel', params: { sessionId: input.session.nativeSessionId } });
  }

  /** 将宿主已经持久接纳的批准或拒绝交回 ACP。 */
  respondToInteraction(input: RespondAgentInteractionInput): Promise<void> {
    return this.respond(input);
  }

  /** 查询本地绑定状态，不为读取状态发送模型请求。 */
  async readSession(input: ReadAgentSessionInput): Promise<AgentSessionSnapshot> {
    const session = this.requireSession(input.session);
    return { session: session.identity, state: session.run ? 'active' : 'idle', raw: null };
  }

  /** 注册持久会话编排使用的事件订阅。 */
  subscribe(listener: (event: AgentRuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 只在同一进程内使用内存中的会话绑定。 */
  private requireSession(identity: AgentSessionIdentity): SessionBinding {
    const binding = this.sessions.get(identity.nativeSessionId);
    if (!binding || identity.runtimeInstanceId !== binding.connection.generationId) throw this.error('SESSION', `${this.name} 连接已变化，请恢复会话后再发送。`);
    return binding;
  }

  /** 保存 ACP 确认过的可选值和当前值。 */
  protected async setConfig(connection: AcpConnection, session: Pick<SessionBinding, 'identity' | 'config'>, configId: string, value: string, timeoutMs?: number | null): Promise<void> {
    const response = record(await connection.request('session/set_config_option', { sessionId: session.identity.nativeSessionId, configId, value }, timeoutMs));
    if (this.sessions.get(session.identity.nativeSessionId)?.connection === connection) this.updateSessionConfig(session, response.configOptions);
    else if (Array.isArray(response.configOptions)) session.config.configOptions = response.configOptions;
  }

  /** 处理实时文本、工具进度与官方权限请求。 */
  protected onMessage(connection: AcpConnection, message: RpcMessage): void {
    if (!('method' in message)) return;
    const params = record(message.params);
    let session = typeof params.sessionId === 'string' ? this.sessions.get(params.sessionId) : undefined;
    if (session?.connection !== connection) session = undefined;
    if ('id' in message) {
      const form = message.method === 'elicitation/create';
      const question = this.questionExtension?.(message.method, params);
      if (!session && (form || question || message.method === 'session/request_permission')) {
        // 子智能体请求或省略 sessionId 的表单，仅在同一进程内能唯一归属到活跃会话时交给用户。
        const active = [...this.sessions.values()].filter((item) => item.connection === connection && item.run && !item.run.abort.signal.aborted);
        const toolCallId = typeof params.toolCallId === 'string' ? params.toolCallId : typeof record(params.toolCall).toolCallId === 'string' ? (record(params.toolCall).toolCallId as string) : undefined;
        const owners = toolCallId ? active.filter((item) => item.run!.tools.has(toolCallId)) : [];
        session = owners.length === 1 ? owners[0] : active.length === 1 ? active[0] : undefined;
      }
      const reply =
        form || question || message.method === 'session/request_permission'
          ? this.handleInteraction(connection, message.id, session, params, form, question)
          : connection.reply({ id: message.id, error: { code: -32601, message: 'Method not supported' } });
      void reply.catch(() => connection.close());
      return;
    }
    if (message.method !== 'session/update') return;
    const update = record(params.update);
    // 探测会话与业务会话均可能推送原生命令目录，先于会话绑定检查捕获。
    if (update.sessionUpdate === 'available_commands_update') {
      this.updateAvailableCommands(update.availableCommands);
      return;
    }
    if (!session) return;
    if (update.sessionUpdate === 'config_option_update') this.updateSessionConfig(session, update.configOptions);
    if (update.sessionUpdate === 'current_mode_update' && typeof update.currentModeId === 'string') session.config.modes = { ...record(session.config.modes), currentModeId: update.currentModeId };
    if (typeof update.toolCallId === 'string' && update.sessionUpdate === 'tool_call_update') {
      const unfinished = session.unfinished.get(update.toolCallId);
      if (unfinished) {
        unfinished.call = mergeAcpTool(unfinished.call, update);
        if (update.status === 'completed' || update.status === 'failed') {
          session.unfinished.delete(update.toolCallId);
          this.emit(session, 'tool_execution_end', { ...acpToolProgress(unfinished.call, this.name), isError: update.status === 'failed', outcome: update.status, lateResult: true }, unfinished.runId);
        }
        return;
      }
    }
    const run = session.run;
    if (!run) return;
    if (update.sessionUpdate === 'usage_update') {
      // 上一次纯文本调用已报告用量且未附带工具，此处收到新一轮用量更新说明已进入新一次推理，先将正式正文收口。
      if (run.messageUsageSettled && (run.text || run.pendingNotice)) this.endMessage(session);
      else if (run.text || run.pendingNotice) run.messageUsageSettled = true;
      const used = run.contextUsed;
      const size = run.contextSize;
      if (typeof update.used === 'number' && Number.isSafeInteger(update.used) && update.used >= 0) run.contextUsed = update.used;
      if (typeof update.size === 'number' && Number.isSafeInteger(update.size) && update.size > 0) {
        run.contextSize = update.size;
        this.updateContextWindow(session.modelId, update.size);
      } else if (run.contextSize === undefined) {
        run.contextSize = this.readAccount().models.find((model) => model.id === session.modelId)?.contextWindow;
      }
      if (run.contextUsed !== used || run.contextSize !== size) this.emit(session, 'context_usage', { contextUsed: run.contextUsed, contextSize: run.contextSize });
    } else if (update.sessionUpdate === 'agent_thought_chunk') {
      const part = record(update.content);
      if (part.type !== 'text' || typeof part.text !== 'string' || !part.text) return;
      if (part.text.trim()) this.recordProgress(session, run);
      if (!run.thought) {
        // 已完成用量结算的纯文本正文属于独立回复，被后台任务唤醒开启新思考时不能降级为 prework。
        this.endMessage(session, run.messageUsageSettled ? undefined : 'prework');
        run.thought = { id: randomUUID(), text: '' };
      }
      run.thought.text += part.text;
      this.emit(session, 'reasoning_update', { reasoningId: run.thought.id, summary: [run.thought.text] });
    } else if (update.sessionUpdate === 'agent_message_chunk') {
      const { text } = record(update.content);
      if (typeof text !== 'string' || !text) return;
      this.endThought(session, run);
      run.messageUsageSettled = false;
      if (!this.diagnostics) return this.appendMessage(session, run, text);
      const marker = text.lastIndexOf('⚠');
      if (marker >= 0 && isNoticeLineStart(run.pendingNotice || run.text, text, marker)) {
        this.appendMessage(session, run, run.pendingNotice + text.slice(0, marker));
        run.pendingNotice = text.slice(marker);
      } else if (run.pendingNotice) run.pendingNotice += text;
      else this.appendMessage(session, run, text);
      if (run.pendingNotice && !this.diagnostics.couldBeNotice(run.pendingNotice)) {
        this.appendMessage(session, run, run.pendingNotice);
        run.pendingNotice = '';
      }
    } else if (update.sessionUpdate === 'plan') {
      const plan = acpTurnPlan(update);
      if (plan) {
        this.recordProgress(session, run);
        this.emit(session, 'turn_plan', { plan });
      }
    } else if (typeof update.toolCallId === 'string' && (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')) {
      this.projectTool(session, run, update.toolCallId, update);
    }
  }

  /** 同一条工具可从权限、声明或增量开始，按首次出现的位置保存。 */
  private projectTool(session: SessionBinding, run: NonNullable<SessionBinding['run']>, id: string, update: Record<string, unknown>): Record<string, unknown> {
    session.unfinished.delete(id);
    const previous = run.tools.get(id);
    if (previous?.status === 'completed' || previous?.status === 'failed') return previous;
    const call = mergeAcpTool(previous, update);
    const terminal = call.status === 'completed' || call.status === 'failed';
    if (!previous || terminal) this.recordProgress(session, run);
    if (!previous) {
      this.endThought(session, run);
      this.endMessage(session, 'toolUse');
    }
    run.tools.set(id, call);
    if (run.planTools.has(id) || (!previous && isAcpPlanTool(call) && call.status !== 'failed')) {
      if (call.status === 'failed') {
        run.planTools.delete(id);
        this.emit(session, 'tool_execution_end', { ...acpToolProgress(call, this.name), isError: true });
        return call;
      }
      const plan = acpTurnPlan(call);
      if (plan) {
        const snapshot = JSON.stringify(plan);
        if (run.planTools.get(id) !== snapshot) {
          run.planTools.set(id, snapshot);
          this.emit(session, 'turn_plan', { plan });
        }
        return call;
      }
      // 首次声明可能尚未携带步骤参数；仅在完成后仍无有效步骤时回落为普通工具条。
      if (call.status !== 'completed') {
        if (!run.planTools.has(id)) run.planTools.set(id, '');
        return call;
      }
      if (run.planTools.get(id)) return call;
      run.planTools.delete(id);
    }
    this.emit(session, terminal ? 'tool_execution_end' : previous ? 'tool_execution_update' : 'tool_execution_start', { ...acpToolProgress(call, this.name), ...(terminal ? { isError: call.status === 'failed' } : {}) });
    return call;
  }

  /** 记录真实输出进展，续跑收到新输出时立即结束重连状态。 */
  private recordProgress(session: SessionBinding, run: NonNullable<SessionBinding['run']>): void {
    run.progressVersion += 1;
    if (!run.activeRetry?.dispatched) return;
    const retry = run.activeRetry;
    run.activeRetry = undefined;
    this.emit(session, 'auto_retry_end', { retryId: retry.id, attempt: retry.attempt, maxAttempts: retry.maxAttempts, success: true });
  }

  /** 思考过程使用同一条目收口，正文继续进入回复区。 */
  private endThought(session: SessionBinding, run: NonNullable<SessionBinding['run']>): void {
    if (!run.thought) return;
    this.emit(session, 'reasoning_end', { reasoningId: run.thought.id, summary: [run.thought.text] });
    run.thought = undefined;
  }

  /** 保留原生回复文本及首次输出事件。 */
  private appendMessage(session: SessionBinding, run: NonNullable<SessionBinding['run']>, delta: string): void {
    if (!delta) return;
    if (delta.trim()) {
      run.emittedText = true;
      this.recordProgress(session, run);
    }
    if (!run.text) this.emit(session, 'message_start', { message: { id: run.messageId, role: 'assistant' } });
    run.text += delta;
    this.emit(session, 'message_update', { message: { id: run.messageId, role: 'assistant' }, assistantMessageEvent: { type: 'text_delta', delta } });
  }

  /** 提问和权限共用等待与取消机制，回写保持原始请求、选项和会话身份。 */
  private async handleInteraction(connection: AcpConnection, id: RpcId, session: SessionBinding | undefined, params: Record<string, unknown>, form: boolean, extension?: AcpQuestionExtension): Promise<void> {
    const run = session?.run;
    const tool = record(params.toolCall);
    const toolId = typeof tool.toolCallId === 'string' ? tool.toolCallId : undefined;
    const question = Boolean(extension) || form || Boolean(toolId?.startsWith('interaction_'));
    const cancelled = extension?.cancelled ?? (form ? { action: 'cancel' } : { outcome: { outcome: 'cancelled' } });
    const selected = (optionId: string) => ({ outcome: { outcome: 'selected', optionId } });
    const existing = toolId ? run?.tools.get(toolId) : undefined;
    if (!session || !run || run.abort.signal.aborted || (!question && (existing?.status === 'completed' || existing?.status === 'failed'))) return connection.reply({ id, result: cancelled });
    let confirm!: (written: boolean) => void;
    const delivered = new Promise<boolean>((resolve) => {
      confirm = resolve;
    });
    let result: object = cancelled;
    let live = false;
    try {
      const call = !question && toolId ? this.projectTool(session, run, toolId, tool) : tool;
      const operation = readAcpTool(call, this.name);
      // 若协议提供子会话或来源成员身份，原样附入参数供审批卡标注来源，不猜测未提供字段。
      const rawSessionId = typeof params.sessionId === 'string' && params.sessionId !== session.identity.nativeSessionId ? params.sessionId : undefined;
      const meta = { ...record(params._meta), ...record(tool._meta) };
      const rawAgentName = [params.agentName, params.sourceAgent, tool.agentName, meta.agentName, meta.agent_name].find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
      const interactionArgs = rawSessionId || rawAgentName ? { ...operation.args, ...(rawSessionId ? { sourceSessionId: rawSessionId } : {}), ...(rawAgentName ? { sourceAgentName: rawAgentName.trim() } : {}) } : operation.args;
      const request: PiZeusToolRequest = {
        session: session.identity,
        nativeRunId: run.id,
        requestId: `acp:${id}`,
        toolCallId: toolId ?? String(params.toolCallId ?? id),
        toolName: operation.toolName,
        args: interactionArgs,
        signal: run.abort.signal,
      };
      if (extension) {
        if (extension.questions.length) {
          const response = await this.interact(request, { kind: 'question', questions: extension.questions, delivered });
          result = extension.answer(response);
        }
      } else if (question) {
        const plans = acpQuestions(form, params);
        if (!plans) {
          if (!form) throw this.error('QUESTION_UNSUPPORTED', `${this.name} 提供的问题格式无法在当前会话中回答。`);
          result = { action: 'decline' };
        } else {
          const response = await this.interact(request, { kind: 'question', questions: plans.map((plan) => plan.question), delivered });
          const content = acpQuestionContent(plans, response);
          if (content) result = form ? { action: 'accept', content } : selected(String(content[toolId!]));
        }
      } else {
        if (!toolId) throw this.error('PERMISSION_INVALID', `${this.name} 的权限请求缺少工具身份。`);
        const options = acpPermissionOptions(params);
        const response = await this.interact(request, { kind: 'permission', tool: operation, decisions: [...options.keys(), 'cancel'], delivered });
        const decision = record(response).decision;
        if (decision !== 'accept') run.deniedInteraction = true;
        const option = decision === 'accept' || decision === 'decline' ? options.get(decision) : undefined;
        if (option) result = selected(option);
      }
      live = session.run === run && !run.abort.signal.aborted && connection === session.connection;
    } catch (error) {
      if (!run.abort.signal.aborted) {
        const failure = error instanceof Error ? error : this.error('INTERACTION_FAILED', `${this.name} 的交互请求未能处理。`);
        run.interactionError = failure;
        try {
          await connection.reply({ id, error: { code: -32603, message: 'Zeus could not complete this interaction.' } });
        } finally {
          confirm(false);
        }
        return;
      }
    }
    let written = false;
    try {
      await connection.reply({ id, result: live ? result : cancelled });
      written = live;
    } finally {
      confirm(written);
    }
  }

  /** 将工具调用前的正文与之后的回复存为独立原生条目。 */
  private endMessage(session: SessionBinding, phase?: 'toolUse' | 'prework'): void {
    const run = session.run;
    if (!run) return;
    run.messageUsageSettled = false;
    if (run.pendingNotice) {
      this.appendMessage(session, run, run.pendingNotice);
      run.pendingNotice = '';
    }
    if (!run.text) return;
    this.emit(session, 'message_end', { phase: phase ? 'prework' : undefined, message: { id: run.messageId, role: 'assistant', stopReason: phase === 'toolUse' ? phase : undefined, content: [{ type: 'text', text: run.text }] } });
    run.text = '';
    run.messageId = randomUUID();
  }

  /** 收敛正常、取消和失败状态，保留已收到的正文。 */
  private finish(session: SessionBinding, cancelled: boolean, error: Error | null): void {
    if (!session.run) return;
    const run = session.run;
    run.abort.abort();
    if (run.activeRetry) {
      const retry = run.activeRetry;
      run.activeRetry = undefined;
      this.emit(session, 'auto_retry_end', {
        retryId: retry.id,
        attempt: retry.attempt,
        maxAttempts: retry.maxAttempts,
        success: !cancelled && !error,
        ...(cancelled ? { finalError: 'Retry cancelled' } : error ? { finalError: error.message, isError: true } : {}),
      });
    }
    this.endThought(session, run);
    for (const [id, tool] of run.tools) {
      if (tool.status === 'completed' || tool.status === 'failed' || run.planTools.has(id)) continue;
      const outcome = cancelled ? 'cancelled' : 'outcome_unknown';
      if (!cancelled && !error) session.unfinished.set(id, { runId: run.id, call: tool });
      this.emit(session, 'tool_execution_end', { ...acpToolProgress(tool, this.name), toolCallId: id, status: outcome, outcome, isError: true, summary: cancelled ? '轮次已停止，未收到工具结果。' : '轮次结束前未收到工具结果。' });
    }
    this.endMessage(session);
    if (error && record(error).code === this.code('AUTH_REQUIRED')) this.markAuthRequired(error);
    /** 上下文是即时读数，账本用量由 ACP 响应单独归一化。 */
    const context = { stopReason: run.stopReason, contextUsed: run.contextUsed, contextSize: run.contextSize };
    const usage = run.usage;
    if (error) this.emit(session, 'runtime_error', { ...context, code: record(error).code ?? this.code('RUN_FAILED'), message: error.message }, run.id, usage);
    else this.emit(session, 'agent_settled', { ...context, cancelled }, run.id, usage);
    session.run = undefined;
    session.settled = true;
  }

  /** 断开只结束原进程的会话，正在进行的请求保留结果未知。 */
  protected releaseConnection(connection: AcpConnection): void {
    this.processes.delete(connection);
    for (const session of this.sessions.values()) {
      if (session.connection !== connection) continue;
      session.mcpLease?.revoke();
      this.finish(session, false, acpError('ZEUS_PROVIDER_WORKER_RESULT_UNKNOWN', `${this.name} CLI 已断开，此轮结果待核对。`));
      this.sessions.delete(session.identity.nativeSessionId);
    }
  }

  /** 按原生会话与轮次的稳定身份提交事件。 */
  private emit(session: SessionBinding, type: string, payload: unknown, nativeRunId = session.run?.id ?? null, turnUsage?: AgentTurnUsage): void {
    /** 只有正常结束、工具身份可辨且结果已交付，空清单才可显示为零。 */
    const captureComplete =
      type === 'agent_settled' &&
      session.run?.stopReason === 'end_turn' &&
      [...session.run.tools.values()].every((call) => {
        if (call.status !== 'completed' && call.status !== 'failed') return false;
        const tool = readAcpTool(call, this.name);
        if (tool.args.ServerName || tool.args.ToolName) return typeof tool.args.ServerName === 'string' && Boolean(tool.args.ServerName.trim()) && typeof tool.args.ToolName === 'string' && Boolean(tool.args.ToolName.trim());
        if (tool.kind === 'read') return tool.paths.length === 1;
        return ['execute', 'edit', 'delete', 'move', 'search', 'fetch', 'think', 'switch_mode'].includes(tool.kind);
      });
    for (const listener of this.listeners)
      listener({
        agentKind: this.kind,
        runtimeInstanceId: session.identity.runtimeInstanceId,
        nativeSessionId: session.identity.nativeSessionId,
        nativeRunId,
        sequence: ++this.sequence,
        type,
        payload,
        ...(turnUsage ? { turnUsage } : {}),
        ...(captureComplete ? { resourceCaptureComplete: true } : {}),
        createdAt: this.now(),
      });
  }
}

/** 退避等待期间监听取消信号，停止轮次时立即释放计时器。 */
function waitRetryDelay(delayMs: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, delayMs);
    timer.unref();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** 合并同轮多次原生提示词回执的用量，使轮次总计与原生轨迹求和保持一致。 */
function mergeTurnUsage(previous: AgentTurnUsage | undefined, next: AgentTurnUsage | undefined, progressed: boolean): AgentTurnUsage | undefined {
  if (!previous) return next;
  if (!next) return progressed ? { ...previous, complete: false } : previous;
  const fields = previous.fields.filter((field) => next.fields.includes(field));
  const usage = {
    totalTokens: previous.usage.totalTokens + next.usage.totalTokens,
    inputTokens: previous.usage.inputTokens + next.usage.inputTokens,
    outputTokens: previous.usage.outputTokens + next.usage.outputTokens,
    cachedInputTokens: previous.usage.cachedInputTokens + next.usage.cachedInputTokens,
    cacheWriteInputTokens: previous.usage.cacheWriteInputTokens + next.usage.cacheWriteInputTokens,
    reasoningOutputTokens: previous.usage.reasoningOutputTokens + next.usage.reasoningOutputTokens,
  };
  if (!Object.values(usage).every((value) => Number.isSafeInteger(value) && value >= 0)) return undefined;
  return { usage, fields, complete: previous.complete && next.complete };
}

/** 仅当警告符号位于文本开头或换行后的行首空白处时，才视为可能的 CLI 警告起点。 */
function isNoticeLineStart(previous: string, chunk: string, marker: number): boolean {
  let index = marker - 1;
  while (index >= 0 && (chunk[index] === ' ' || chunk[index] === '\t')) index -= 1;
  if (index >= 0) return chunk[index] === '\n' || chunk[index] === '\r';
  index = previous.length - 1;
  while (index >= 0 && (previous[index] === ' ' || previous[index] === '\t')) index -= 1;
  return index < 0 || previous[index] === '\n' || previous[index] === '\r';
}

/** 能力目录反映 ACP 运行时的账号可用状态与预检 Token 限制。 */
export function describeAcpRuntime(kind: AcpAgentKind, displayName: string, available: boolean): AgentDescriptor {
  return {
    kind,
    displayName,
    transport: 'rpc',
    supportStatus: available ? 'experimental' : 'unavailable',
    visibleToUsers: available,
    capabilities: {},
    preflightTokenCount: { state: 'unavailable', exact: false, source: null, checkedAt: null, reason: `${displayName} ACP 未提供精确的预检 Token 数。` },
  };
}

/** 读取 ACP 的分组选项。agy 的 thought_level 也可由配置 ID 识别。 */
export function selectConfig(result: Record<string, unknown>, category: string): { id: string; current: string | null; options: AcpModel[] } | undefined {
  const config = Array.isArray(result.configOptions) ? result.configOptions.map(record).find((item) => item.type === 'select' && (item.category === category || item.id === category)) : undefined;
  if (!config || typeof config.id !== 'string' || !Array.isArray(config.options)) return undefined;
  const options = config.options
    .flatMap((item: unknown) => {
      const option = record(item);
      return Array.isArray(option.options) ? option.options : [option];
    })
    .flatMap((item: unknown) => {
      const option = record(item);
      return typeof option.value === 'string' && typeof option.name === 'string' ? [{ id: option.value, name: option.name }] : [];
    });
  return { id: config.id, current: typeof config.currentValue === 'string' ? config.currentValue : null, options };
}

/** agy 也可通过 ACP 的 models 扩展返回可选模型。 */
export function legacyModels(models: Record<string, unknown>): AcpModel[] {
  return Array.isArray(models.availableModels) ? models.availableModels.map(record).flatMap((model) => (typeof model.modelId === 'string' && typeof model.name === 'string' ? [{ id: model.modelId, name: model.name }] : [])) : [];
}

/** 仅显式处于非计划模式的全权限业务会话关闭 ACP 进程级沙箱，其余场景一律开启。 */
function requiresAcpSandbox(permissionMode?: StartAgentRunInput['permissionMode'], workMode?: StartAgentRunInput['workMode']): boolean {
  return !(permissionMode === 'full-access' && workMode !== 'plan');
}

/** 从会话元数据读取插件入口工具，确保 ACP 会话与 Pi/Copilot 共用按需发现入口。 */
function readPluginDynamicTools(metadata: Record<string, unknown> | undefined): PiDynamicToolSpec[] {
  if (!Array.isArray(metadata?.zeusPluginTools)) return [];
  const tools: PiDynamicToolSpec[] = [];
  for (const item of metadata.zeusPluginTools) {
    const entry = record(item);
    if (typeof entry.name !== 'string' || !entry.name.trim() || typeof entry.description !== 'string') continue;
    tools.push({
      name: entry.name.trim(),
      label: typeof entry.label === 'string' ? entry.label : entry.name.trim(),
      description: entry.description,
      inputSchema: record(entry.inputSchema),
    });
  }
  return tools;
}

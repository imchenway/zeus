import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { lowestPortableHistoryEffort, lowestTextReasoningEffort, portableHistoryInputBudget, tokenUsageFields, type PortableHistoryCompactionControl } from '@zeus/shared';
import type {
  AcceptedAgentRun,
  AgentDescriptor,
  AgentRuntimeEvent,
  AgentRunSkillActivation,
  AgentRuntimeHealthSnapshot,
  AgentRuntimeProbe,
  AgentSessionIdentity,
  AgentSessionSnapshot,
  AgentTurnUsage,
  InterruptAgentRunInput,
  OpenAgentSessionInput,
  ReadAgentSessionInput,
  RespondAgentInteractionInput,
  ResumeAgentSessionInput,
  StartAgentRunInput,
  SupervisedAgentRuntimeDriver,
} from './agentRuntimeContracts.js';
import type { AgentRuntimeRegistration } from './agentRuntimeRegistry.js';
import { installManagedAntigravity, readManagedAntigravity, type AntigravityInstallProgress } from './antigravityInstallation.js';
import { acpPermissionOptions, acpQuestionContent, acpQuestions, acpRecord as record, acpToolProgress, mergeAcpTool, readAcpTool, type AntigravityInteraction } from './antigravityAcpInteractions.js';
export type { AntigravityInteraction } from './antigravityAcpInteractions.js';
import type { CodexWireId as RpcId, CodexWireMessage as RpcMessage } from './codexAppServerProtocol.js';
import { AcpConnection, agyError, antigravityVerificationError, couldBeAcpNotice, openAcpConnection } from './antigravityAcpConnection.js';
import { antigravityHistoryWindow, antigravityHistoryBatches, estimateAntigravityTextTokens } from './antigravityPortableHistory.js';
import type { PiPortableHistoryImportInput, PiPortableHistoryImportResult, PiSdkRuntimeDriver, PiZeusToolRequest } from './piSdkRuntimeDriver.js';

/** agy 返回的模型身份，Zeus 使用该身份发送模型选择。 */
export interface AntigravityModel {
  id: string;
  name: string;
  /** 该账号使用此模型时 ACP 最近报告的上下文窗口，单位 Token。 */
  contextWindow?: number;
  /** 当前型号选中后，agy 返回的原生 thought_level 值。 */
  supportedReasoningEfforts?: string[];
  /** 探测会话切换至该型号后，agy 选定的档位。 */
  defaultReasoningEffort?: string | null;
}

/** 浏览器授权和模型目录的公开状态，凭据始终留在 agy。 */
export interface AntigravityAccountCatalog {
  status: 'idle' | 'checking' | 'missing_cli' | 'installing' | 'sign_in_required' | 'signing_in' | 'verification_required' | 'ready' | 'unavailable';
  models: AntigravityModel[];
  /** 验证地址仅在用户点击验证时单独读取。 */
  verificationAvailable?: boolean;
  /** 仅在准备受管 CLI 时公开具体阶段。 */
  installation?: AntigravityInstallProgress;
  message?: string;
}

/** 能力目录和用量共用 Antigravity 的运行身份。 */
const antigravityIdentity = { kind: 'antigravity', displayName: 'Google Antigravity', transport: 'rpc' } as const;

/** 能力目录反映现有账号状态和已知的 Token 预检限制。 */
function describeAntigravityRuntime(available: boolean): AgentDescriptor {
  return {
    ...antigravityIdentity,
    supportStatus: available ? 'experimental' : 'unavailable',
    visibleToUsers: available,
    capabilities: {},
    preflightTokenCount: { state: 'unavailable', exact: false, source: null, checkedAt: null, reason: 'Antigravity ACP 未报告精确的预检 Token 数。' },
  };
}

/** 注册 Antigravity 时只读 ACP 维护的账号状态，未构造驱动时也保留供应商名称。 */
export function createAntigravityRuntimeRegistration(readAccount: () => AntigravityAccountCatalog | undefined): AgentRuntimeRegistration {
  /** 账号完成验证并返回模型目录后会进入 ready。 */
  const isActive = () => readAccount()?.status === 'ready';
  return {
    kind: antigravityIdentity.kind,
    readDescriptor: () => describeAntigravityRuntime(isActive()),
    readUsageProvider: () => ({ name: antigravityIdentity.displayName, kind: 'subscription', active: isActive(), equivalentCost: true, cacheUsageAvailable: true }),
  };
}

/** 由 Zeus 提供的规则真源目录和账号目录变更通知。 */
export interface AntigravityRuntimeOptions {
  /** 固定的 Zeus 规则真源目录，凭据和 CLI 个人配置沿用原生存储。 */
  agentRulesDirectory: string;
  /** 账号探测确认目录变化后再通知选择器失效。 */
  onAccountCatalogChanged(catalog: AntigravityAccountCatalog): void;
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
  /** 流式预览接收当前累计的正文。 */
  onText?: (text: string) => void;
}

/** 一个已租用的连接只接收当前请求的临时会话输出。 */
interface AntigravityTextLease {
  receive?: (sessionId: unknown, chunk: string) => void;
  idleTimer?: ReturnType<typeof setTimeout>;
}

/** 本地会话的 ACP 配置与当前轮次。 */
interface SessionBinding {
  /** 独占日志、原生会话与该项目当前有效的 Skill 清单。 */
  connection: AcpConnection;
  skillManifest: string;
  cwd: string;
  skills: Map<string, AgentRunSkillActivation>;
  pluginInstructions: string;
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
    messageId: string;
    abort: AbortController;
    /** 包含已完成调用，重复终态和迟到的增量沿用同一身份。 */
    tools: Map<string, Record<string, unknown>>;
    /** 当前连续的原生思考摘要与其过程身份。 */
    thought?: { id: string; text: string };
    /** 请求处理失败须与用户选择拒绝区分。 */
    interactionError?: Error;
    /** prompt 结果才提供整轮 Token，用量更新单独报告上下文占用。 */
    usage?: unknown;
    stopReason?: string;
    contextUsed?: number;
    contextSize?: number;
  };
}

/** Zeus 接受的 Google 账号授权方式。 */
const googleLoginMethod = 'oauth-personal';

/** agy 在选中模型后返回的独立思考档位配置。 */
const thoughtLevelConfig = 'thought_level';

/** 将官方 ACP 会话接入 Zeus 已有的持久派发和审批。 */
export class AntigravityRuntimeDriver implements PiSdkRuntimeDriver, SupervisedAgentRuntimeDriver {
  /** 持久会话和模型目录共用的 Provider 身份。 */
  readonly kind = antigravityIdentity.kind;
  /** ACP 返回整轮用量，工具之间的消息块不代表独立请求。 */
  readonly usageGranularity = 'turn' as const;
  /** ID 由 agy 分配，不在 Zeus 重建。 */
  private readonly sessions = new Map<string, SessionBinding>();
  /** 原生事件仅投影到绑定本运行时的宿主。 */
  private readonly listeners = new Set<(event: AgentRuntimeEvent) => void>();
  /** 未授权时模型目录为空。 */
  private catalog: AntigravityAccountCatalog = { status: 'idle', models: [] };
  /** Google 生成的验证链接，仅保存在当前 Core 内存。 */
  private verificationUrl: string | null = null;
  /** 登录和模型目录查询使用的 ACP 进程。 */
  private connection: AcpConnection | null = null;
  /** 同时刷新只启动一个子进程。 */
  private connecting: Promise<AcpConnection> | null = null;
  /** 账号探测、会话和临时摘要各自拥有的进程。 */
  private readonly processes = new Set<AcpConnection>();
  /** 纯文本租约和空闲计时与连接同寿命，账号状态变化时统一清理。 */
  private readonly textConnections = new Map<AcpConnection, AntigravityTextLease>();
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
  /** 同一进程内的实时事件排序。 */
  private sequence = 0;

  /** 使用 Core 自己的工作目录查询账号和模型目录。 */
  constructor(
    private readonly probeDirectory: string,
    private readonly interact: (request: PiZeusToolRequest, interaction: AntigravityInteraction) => Promise<unknown>,
    private readonly respond: (input: RespondAgentInteractionInput) => Promise<void>,
    private readonly now: () => string,
    private readonly options: AntigravityRuntimeOptions,
  ) {}

  /** 读取缓存的状态，无副作用。 */
  readAccount(): AntigravityAccountCatalog {
    return this.catalog;
  }

  /** 只有通过账号检查的目录可以供模型选择器使用。 */
  readAvailableModels(): AntigravityModel[] {
    return this.catalog.status === 'ready' ? this.catalog.models : [];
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
      if ([...this.sessions.values()].some((session) => session.run)) return Promise.resolve(this.catalog);
      // 完成账号验证后，探测和业务会话均从新的 CLI 进程读取凭据。
      for (const process of this.processes) process.close();
    }
    return this.checkAccount(false);
  }

  /** 在后台推进官方浏览器授权，界面可以取消。 */
  beginLogin(): AntigravityAccountCatalog {
    if (!this.accountOperation && ![...this.sessions.values()].some((session) => session.run)) {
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
    if (this.accountOperation || [...this.sessions.values()].some((session) => session.run)) {
      throw agyError('ZEUS_AGY_BUSY', '请等 Antigravity 当前操作或会话结束后再退出登录。');
    }
    const previous = this.catalog;
    this.catalog = { status: 'checking', models: [] };
    const operation = (async () => {
      await disableRestore();
      this.googleAccountSelected = false;
      this.verificationUrl = null;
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

  /** 能力探测仅陈述已经观察到的 CLI 和账号状态。 */
  async probe(): Promise<AgentRuntimeProbe> {
    return { available: this.catalog.status === 'ready', checkedAt: this.now(), adapterVersion: null, binaryVersion: null, protocolVersion: this.connection ? 'acp' : null, reason: this.catalog.status };
  }

  /** 标记 Antigravity 的会话操作及确实缺失的计数能力。 */
  async readCapabilities(): Promise<AgentDescriptor> {
    return describeAntigravityRuntime(this.catalog.status === 'ready');
  }

  /** 在项目目录创建带有当前 Skill 清单的原生会话。 */
  openSession(input: OpenAgentSessionInput): Promise<AgentSessionIdentity> {
    return this.prepareSession(input.cwd, input.skillCatalog ?? [], input.metadata, input.model.modelId);
  }

  /** 目录发生变化时，用新的私有清单和同一原生会话 ID 恢复。 */
  async resumeSession(input: ResumeAgentSessionInput): Promise<AgentSessionIdentity> {
    if (!input.cwd) throw agyError('ZEUS_AGY_SESSION', 'Antigravity 会话缺少工作目录。');
    return this.prepareSession(input.cwd, input.skillCatalog ?? [], input.metadata, null, input.nativeSessionId);
  }

  /** 每条业务会话独占 CLI，切换目录不会改变其他会话的 Skill 或错误日志。 */
  private async prepareSession(cwd: string, skills: AgentRunSkillActivation[], metadata: Record<string, unknown> | undefined, modelId: string | null, nativeSessionId?: string): Promise<AgentSessionIdentity> {
    await this.requireAccount();
    const skillManifest = antigravitySkillManifest(skills);
    const pluginInstructions = typeof metadata?.zeusPluginDeveloperInstructions === 'string' ? metadata.zeusPluginDeveloperInstructions : '';
    const present = nativeSessionId ? this.sessions.get(nativeSessionId) : undefined;
    if (present?.run) throw agyError('ZEUS_AGY_BUSY', 'Antigravity 会话已有运行中的轮次。');
    const catalog = new Map(skills.map((skill) => [skill.id, skill]));
    if (present && present.skillManifest === skillManifest && present.cwd === cwd) {
      present.skills = catalog;
      present.pluginInstructions = pluginInstructions;
      present.settled = false;
      return present.identity;
    }
    for (const old of this.sessions.values()) {
      if (old === present || (old.settled && !old.unfinished.size)) old.connection.close();
    }
    const connection = await this.openConnection({ skillManifest });
    try {
      const config = record(await connection.request(nativeSessionId ? 'session/load' : 'session/new', { cwd, mcpServers: [], ...(nativeSessionId ? { sessionId: nativeSessionId } : {}) }));
      const sessionId = nativeSessionId ?? config.sessionId;
      if (typeof sessionId !== 'string' || !sessionId) throw agyError('ZEUS_AGY_PROTOCOL', 'Antigravity CLI 未返回会话 ID。');
      const identity = { agentKind: this.kind, runtimeInstanceId: connection.generationId, nativeSessionId: sessionId, nativeSessionPath: null };
      this.sessions.set(sessionId, { identity, connection, config, skillManifest, cwd, skills: catalog, pluginInstructions, modelId, settled: false, unfinished: new Map() });
      return identity;
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  /** 模型、操作模式与思考档位确认后才持久接纳并发送提示词。 */
  async startRun(input: StartAgentRunInput): Promise<AcceptedAgentRun> {
    await this.requireAccount();
    const session = this.requireSession(input.session);
    const connection = session.connection;
    if (session.run) throw agyError('ZEUS_AGY_BUSY', 'Antigravity 会话已有运行中的轮次。');
    const sessionId = session.identity.nativeSessionId;
    session.settled = false;
    await this.configureSession(session, input);
    const explicitSkills = await Promise.all(
      (input.resourceSnapshot?.skills ?? input.skills ?? (input.skill ? [input.skill] : [])).map(async (selection) => {
        const skill = session.skills.get(selection.id);
        if (!skill) throw agyError('ZEUS_SKILL_NOT_FOUND', `所选 Skill “${selection.name}” 已不可用。`);
        return `本轮显式 Skill ${JSON.stringify({ name: skill.name, path: skill.path })}：\n${await readFile(skill.path, 'utf8')}`;
      }),
    );
    const text = [session.pluginInstructions, ...explicitSkills, input.untrustedContext?.content, input.content].filter(Boolean).join('\n\n');
    const prompt = [{ type: 'text', text }, ...(input.images ?? []).map((image) => ({ type: 'image', data: image.data, mimeType: image.mimeType }))];
    // 图片通过 ACP 图片块传输；交接文本预算不计算 Base64 传输字节。
    if (input.untrustedContext && estimateAntigravityTextTokens(text) > portableHistoryInputBudget(this.historyWindow(input.model?.modelId))) {
      throw agyError('ZEUS_AGY_HISTORY_TOO_LARGE', '历史、Skill 和本轮输入合计超过 Antigravity 交接预算，消息尚未发送。');
    }
    if (this.catalog.status === 'verification_required') throw antigravityVerificationError();
    if (!this.processes.has(connection)) throw agyError('ZEUS_AGY_EXIT', 'Antigravity CLI 已断开，消息尚未发送。');
    const acceptance = { nativeRunId: randomUUID(), acceptedAt: this.now() };
    /** 该轮持有 ACP 原生会话内的正文和工具状态。 */
    const run: NonNullable<SessionBinding['run']> = { id: acceptance.nativeRunId, messageId: randomUUID(), text: '', pendingNotice: '', abort: new AbortController(), tools: new Map() };
    input.preflightResult?.(true);
    input.durableTransactionSync?.(acceptance);
    session.modelId = input.model?.modelId ?? session.modelId;
    session.run = run;
    setImmediate(() => {
      if (session.run !== run) return;
      if (run.abort.signal.aborted) {
        this.finish(session, true, null);
        return;
      }
      if (this.catalog.status === 'verification_required') {
        this.finish(session, false, antigravityVerificationError());
        return;
      }
      void (async () => {
        try {
          const since = await connection.diagnosticOffset();
          if (session.run !== run) return;
          if (run.abort.signal.aborted) return this.finish(session, true, null);
          input.providerWriteMayStart?.();
          const result = record(await connection.request('session/prompt', { sessionId, prompt }, null));
          run.usage = result.usage;
          if (typeof result.stopReason === 'string') run.stopReason = result.stopReason;
          const cancelled = result.stopReason === 'cancelled';
          const failure = !cancelled && run.pendingNotice ? await connection.promptFailure(run.pendingNotice, since) : null;
          if (session.run !== run) return;
          if (failure) {
            run.pendingNotice = '';
            if (run.abort.signal.aborted) return this.finish(session, true, null);
            if (failure.verification) this.requireVerification(this.catalog.models, failure.verification.url);
            this.finish(session, false, failure.error);
            return;
          }
          this.finish(session, cancelled, cancelled ? null : (run.interactionError ?? acpStopError(result.stopReason)));
        } catch (error) {
          if (session.run === run) this.finish(session, false, error instanceof Error ? error : agyError('ZEUS_AGY_RUN_FAILED', 'Antigravity 请求失败。'));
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
  private async configureSession(session: Pick<SessionBinding, 'connection' | 'config' | 'identity'>, input: Pick<StartAgentRunInput, 'model' | 'workMode' | 'thinkingLevel' | 'permissionMode'>, purpose?: 'text' | 'compaction'): Promise<void> {
    const connection = session.connection;
    const sessionId = session.identity.nativeSessionId;
    const config = selectConfig(session.config, 'model');
    if (input.model && config) {
      if (!config.options.some((model) => model.id === input.model?.modelId)) throw agyError('ZEUS_AGY_MODEL_UNAVAILABLE', '当前 Google 账号无法使用所选模型。');
      if (config.current !== input.model.modelId) {
        await this.setConfig(connection, session, config.id, input.model.modelId);
        if (selectConfig(session.config, 'model')?.current !== input.model.modelId) throw agyError('ZEUS_AGY_MODEL_UNCONFIRMED', 'Antigravity 未确认所选模型。');
      }
    } else if (input.model) {
      const models = record(session.config.models);
      if (models.currentModelId !== input.model.modelId) {
        if (!legacyModels(models).some((model) => model.id === input.model?.modelId)) throw agyError('ZEUS_AGY_MODEL_UNAVAILABLE', '当前 Google 账号无法使用所选模型。');
        await connection.request('session/set_model', { sessionId, modelId: input.model.modelId });
        models.currentModelId = input.model.modelId;
      }
    }
    const mode = selectConfig(session.config, 'mode');
    const legacyModes = record(session.config.modes);
    const availableModes = mode?.options.map((item) => item.id) ?? (Array.isArray(legacyModes.availableModes) ? legacyModes.availableModes.map((item) => record(item).id) : []);
    const modeId = input.workMode === 'plan' || input.permissionMode === 'read-only' ? 'plan' : input.permissionMode === 'auto-review' && availableModes.includes('auto') ? 'auto' : 'default';
    const currentMode = mode?.current ?? legacyModes.currentModeId;
    if (currentMode !== modeId) {
      if (mode?.options.some((item) => item.id === modeId)) {
        await this.setConfig(connection, session, mode.id, modeId);
        const confirmed = selectConfig(session.config, 'mode')?.current;
        if (confirmed !== modeId && !(modeId === 'auto' && confirmed === 'default')) throw agyError('ZEUS_AGY_MODE_UNCONFIRMED', 'Antigravity 未确认本轮权限模式，消息尚未发送。');
      } else if (availableModes.includes(modeId)) {
        await connection.request('session/set_mode', { sessionId, modeId });
        legacyModes.currentModeId = modeId;
      } else if (modeId !== 'default' || currentMode) throw agyError('ZEUS_AGY_MODE_UNAVAILABLE', '当前 Antigravity 会话无法切换到所需的权限模式。');
    }
    /** agy 在模型或模式切换时可能重算档位，使用此时的回执核验。 */
    const thinking = selectConfig(session.config, thoughtLevelConfig);
    const efforts = thinking?.options.map((option) => option.id) ?? [];
    const thinkingLevel = purpose === 'compaction'
      ? lowestPortableHistoryEffort(efforts)
      : input.thinkingLevel ?? (purpose === 'text' ? lowestTextReasoningEffort(efforts) : undefined);
    if (thinkingLevel) {
      if (!thinking?.options.some((option) => option.id === thinkingLevel)) throw agyError('ZEUS_AGY_EFFORT_UNAVAILABLE', 'Antigravity 当前会话未开放所选思考档位。');
      if (thinking.current !== thinkingLevel) {
        await this.setConfig(connection, session, thinking.id, thinkingLevel);
        if (selectConfig(session.config, thoughtLevelConfig)?.current !== thinkingLevel) throw agyError('ZEUS_AGY_EFFORT_UNCONFIRMED', 'Antigravity 未确认所选思考档位，消息尚未发送。');
      }
    }
  }

  /** 用该模型的真实窗口约束交接；缺少读数时采用本地保守预算。 */
  private historyWindow(modelId?: string | null): number {
    return antigravityHistoryWindow(this.catalog.models.find((model) => model.id === modelId)?.contextWindow);
  }

  /** 活跃提示词完成后可继续原生会话。 */
  followUp(input: StartAgentRunInput): Promise<AcceptedAgentRun> {
    return this.startRun(input);
  }

  /** ACP 当前轮次的提示词保持不变。 */
  async steerRun(): Promise<never> {
    throw unsupportedAgyOperation();
  }

  /** ACP 的上下文压缩由 agy 管理。 */
  async compactSession(): Promise<never> {
    throw unsupportedAgyOperation();
  }

  /** 在无工具临时会话生成文本，成功关闭会话后才允许复用进程。 */
  async generateText(input: AntigravityTextInput): Promise<{ text: string; model: string }> {
    input.signal.throwIfAborted();
    await this.requireAccount();
    input.signal.throwIfAborted();
    if (this.catalog.status === 'verification_required') throw antigravityVerificationError();
    const model = this.readAvailableModels().find((entry) => entry.id === input.modelId);
    if (!model) throw agyError('ZEUS_AGY_MODEL_UNAVAILABLE', '当前 Google 账号无法使用所选模型。');

    const idle = [...this.textConnections].find(([, lease]) => lease.idleTimer !== undefined);
    const lease: AntigravityTextLease = idle?.[1] ?? {};
    clearTimeout(lease.idleTimer);
    lease.idleTimer = undefined;
    const connection = idle?.[0] ?? (await this.openReadOnlyConnection((source, sessionId, chunk) => this.textConnections.get(source)?.receive?.(sessionId, chunk), input.signal));
    this.textConnections.set(connection, lease);
    const abort = () => connection.close(agyError('ZEUS_AGY_CANCELLED', 'Antigravity 文本生成已取消。'));
    input.signal.addEventListener('abort', abort, { once: true });
    let reusable = false;
    let since: number | null = null;
    try {
      input.signal.throwIfAborted();
      since = await connection.diagnosticOffset();
      const config = record(await connection.request('session/new', { cwd: connection.workspace, mcpServers: [] }));
      const sessionId = config.sessionId;
      if (typeof sessionId !== 'string' || !sessionId) throw agyError('ZEUS_AGY_PROTOCOL', 'Antigravity 未返回文本会话 ID。');
      await this.configureSession(
        { connection, config, identity: { agentKind: this.kind, nativeSessionId: sessionId, runtimeInstanceId: connection.generationId, nativeSessionPath: null } },
        { model: { sourceId: this.kind, modelId: model.id, displayName: model.name }, permissionMode: 'read-only', thinkingLevel: input.effort },
        'text',
      );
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
      const result = record(await connection.request('session/prompt', { sessionId, prompt }, 80_000));
      lease.receive = undefined;
      const failure = await connection.promptFailure(text.slice(acpNoticeOffset(text)), since);
      input.signal.throwIfAborted();
      if (failure?.verification && this.textConnections.has(connection)) this.requireVerification(this.catalog.models, failure.verification.url);
      const error = failure?.error ?? acpStopError(result.stopReason);
      if (error) throw error;
      if (connection.isClosed) throw agyError('ZEUS_AGY_EXIT', 'Antigravity 文本生成连接已断开。');
      // 已收到完整结果时，不能确认会话回收就直接淘汰该进程。
      if (connection.supportsSessionClose)
        reusable = await connection.request('session/close', { sessionId }, 5_000).then(
          () => true,
          () => false,
        );
      input.signal.throwIfAborted();
      return { text: input.preserveWhitespace ? text : text.trim(), model: `${antigravityIdentity.displayName} · ${model.name || model.id}` };
    } catch (error) {
      if (!input.signal.aborted && this.textConnections.has(connection)) {
        // 鉴权也可能在建立临时会话或设置模型时失败，此时还没有可读回复。
        const verification = await connection.readVerification(since);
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
      input.signal.removeEventListener('abort', abort);
      lease.receive = undefined;
      const idleCount = [...this.textConnections.values()].filter((entry) => entry.idleTimer !== undefined).length;
      if (reusable && !input.signal.aborted && this.catalog.status === 'ready' && this.textConnections.has(connection) && idleCount < 2) {
        lease.idleTimer = setTimeout(() => connection.close(), 10 * 60_000);
        lease.idleTimer.unref();
      } else connection.close();
    }
  }

  /** 每批用独立只读 ACP 会话合并前次摘要，业务会话只接收最终交接内容。 */
  async importPortableHistory(input: PiPortableHistoryImportInput, control?: PortableHistoryCompactionControl): Promise<PiPortableHistoryImportResult> {
    const target = this.requireSession(input.session);
    const modelId = target.modelId;
    if (!modelId) throw agyError('ZEUS_AGY_MODEL_UNAVAILABLE', '历史摘要缺少目标模型。');
    const budget = portableHistoryInputBudget(this.historyWindow(modelId));
    const batchTokens = Math.min(input.batchTokens, Math.floor(budget / 2));
    const batches = [...antigravityHistoryBatches(input.entries, batchTokens)];
    let summary = '';
    let observed: AgentTurnUsage | undefined;
    /** 会话 ID 只在当前批次内有效，临时正文不进入产品消息。 */
    let sessionId: string | null = null;
    let reply = '';
    const connection = await this.openReadOnlyConnection((_source, owner, chunk) => {
      if (sessionId && owner === sessionId) reply += chunk;
    }, control?.signal);
    const stop = () => connection.close();
    control?.signal.addEventListener('abort', stop, { once: true });
    try {
      for (const [index, batch] of batches.entries()) {
        control?.signal.throwIfAborted();
        control?.onBatch(index + 1, batches.length);
        const config = record(await connection.request('session/new', { cwd: connection.workspace, mcpServers: [] }));
        if (typeof config.sessionId !== 'string' || !config.sessionId) throw agyError('ZEUS_AGY_PROTOCOL', 'Antigravity 未返回摘要会话 ID。');
        sessionId = config.sessionId;
        try {
          await this.configureSession(
            { connection, config, identity: { ...input.session, nativeSessionId: sessionId, runtimeInstanceId: connection.generationId } },
            {
              model: { sourceId: 'antigravity', modelId, displayName: null },
              permissionMode: 'read-only',
            },
            'compaction',
          );
          const prompt = [{ type: 'text', text: [input.customInstructions, '仅输出合并后的简明事实摘要，不调用工具。保留约束、结论及未完成工作。', '前一批摘要：', summary, '本批既有历史：', batch].join('\n') }];
          if (estimateAntigravityTextTokens(prompt[0]!.text) > budget) throw agyError('ZEUS_AGY_HISTORY_TOO_LARGE', '累计摘要超过目标窗口，已停止交接。');
          const since = await connection.diagnosticOffset();
          reply = '';
          control?.signal.throwIfAborted();
          const result = record(await connection.request('session/prompt', { sessionId, prompt }, 300_000));
          const failure = await connection.promptFailure(reply, since);
          if (failure?.verification) this.requireVerification(this.catalog.models, failure.verification.url);
          const error = failure?.error ?? acpStopError(result.stopReason);
          if (error) throw error;
          summary = reply.trim();
          if (!summary || estimateAntigravityTextTokens(summary) > batchTokens) throw agyError('ZEUS_AGY_COMPACTION_SUMMARY', 'Antigravity 未返回预算内的历史摘要。');
          observed = readAntigravityTurnUsage(result.usage);
        } finally {
          await connection.request('session/close', { sessionId }).catch(() => undefined);
          sessionId = null;
        }
      }
      control?.signal.throwIfAborted();
      if (!batches.length) throw agyError('ZEUS_AGY_COMPACTION_EMPTY', '没有可压缩的既有历史。');
      /** 最后一批真实回执中的计数，缺报项保留为空。 */
      const count = (field: keyof NonNullable<typeof observed>['usage']) => (observed?.fields.includes(field) ? observed.usage[field] : null);
      return {
        summary,
        batches: batches.length,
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
    throw unsupportedAgyOperation();
  }

  /** ACP 目录由官方会话响应更新。 */
  invalidateModelRuntime(): void {}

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

  /** 恢复官方连接，不再次提交上一轮提示词。 */
  async recover(): Promise<void> {
    await this.refreshAccount();
  }

  /** 将恢复结果反馈给宿主运行健康页面。 */
  async recoverRuntime(): Promise<AgentRuntimeHealthSnapshot> {
    await this.recover();
    return this.getRuntimeHealth();
  }

  /** Core 关闭时退出子进程，Google 账号由 agy 保存。 */
  async close(): Promise<void> {
    this.disposed = true;
    this.accountRevision++;
    this.installationAbort?.abort();
    for (const connection of this.processes) connection.close();
    this.catalog = { status: 'idle', models: [] };
  }

  /** 读取当前连接状态及原生进程。 */
  getRuntimeHealth(): AgentRuntimeHealthSnapshot {
    return {
      agentKind: this.kind,
      transport: 'rpc',
      generationId: this.connection?.generationId ?? null,
      lifecycle: this.connection ? (this.catalog.status === 'ready' ? 'healthy' : 'starting') : 'stopped',
      protocolVersion: this.connection ? 'acp' : null,
      processId: this.connection?.pid ?? null,
      checkedAt: this.now(),
      consecutiveFailures: 0,
      circuit: { state: 'closed', openedAt: null, reason: null, recovery: 'explicit' },
      lastFailure: null,
    };
  }

  /** 注册持久会话编排使用的事件订阅。 */
  subscribe(listener: (event: AgentRuntimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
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
        since = await connection.diagnosticOffset();
        if (revision !== this.accountRevision) return this.catalog;
        if (login) {
          if (!connection.authMethods.some((item) => record(item).id === googleLoginMethod)) throw agyError('ZEUS_AGY_PROTOCOL', '请更新 Antigravity CLI 以使用个人 Google 账号登录。');
          await connection.request('authenticate', { methodId: googleLoginMethod }, 5 * 60_000);
          if (revision !== this.accountRevision) return this.catalog;
          this.googleAccountSelected = true;
        }
        const probe = record(await connection.request('session/new', { cwd: this.probeDirectory, mcpServers: [] }));
        const verification = await connection.readVerification(since);
        const options = selectConfig(probe, 'model');
        let models = options?.options ?? legacyModels(record(probe.models));
        if (typeof probe.sessionId === 'string') {
          try {
            if (options && !verification) models = await this.readModelReasoningEfforts(connection, probe.sessionId, probe, options);
          } finally {
            await connection.request('session/close', { sessionId: probe.sessionId }).catch(() => undefined);
          }
        }
        if (revision === this.accountRevision) {
          if (connection !== this.connection) throw agyError('ZEUS_AGY_EXIT', 'Antigravity CLI 已断开。');
          if (verification) this.requireVerification(models, verification.url);
          else {
            this.verificationUrl = null;
            this.setAccountCatalog({ status: 'ready', models });
          }
        }
      } catch (error) {
        const verification = login || this.googleAccountSelected ? await connection?.readVerification(since) : null;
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

  /** 在账号探测会话里逐型号读取档位，正式会话和模型目录均沿用 agy 的值。 */
  private async readModelReasoningEfforts(connection: AcpConnection, sessionId: string, probe: Record<string, unknown>, modelConfig: NonNullable<ReturnType<typeof selectConfig>>): Promise<AntigravityModel[]> {
    let config = probe;
    const models: AntigravityModel[] = [];
    for (const model of modelConfig.options) {
      if (selectConfig(config, 'model')?.current !== model.id) {
        try {
          config = record(await connection.request('session/set_config_option', { sessionId, configId: modelConfig.id, value: model.id }));
        } catch (error) {
          if (connection !== this.connection || record(error).code === 'ZEUS_AGY_AUTH_REQUIRED') throw error;
          models.push(model);
          continue;
        }
      }
      const thinking = selectConfig(config, 'model')?.current === model.id ? selectConfig(config, thoughtLevelConfig) : undefined;
      const efforts = thinking?.options.map((option) => option.id) ?? [];
      const current = thinking?.current;
      models.push(efforts.length ? { ...model, supportedReasoningEfforts: efforts, defaultReasoningEffort: current && efforts.includes(current) ? current : null } : model);
    }
    return models;
  }

  /** 账号已授权，Google 需要验证后才接受模型请求。 */
  private requireVerification(models: AntigravityModel[], url: string | null): void {
    this.verificationUrl = url;
    this.setAccountCatalog({ status: 'verification_required', models, verificationAvailable: Boolean(url), message: antigravityVerificationError().message });
  }

  /** 检查结果、账号退出和连接中断都使各窗口重新读取同一份目录。 */
  private setAccountCatalog(catalog: AntigravityAccountCatalog): void {
    const previous = this.catalog;
    this.catalog = catalog;
    if (catalog.status !== 'ready' && this.textConnections.size) {
      const error = catalog.status === 'verification_required' ? antigravityVerificationError() : agyError('ZEUS_AGY_AUTH_REQUIRED', catalog.message ?? '请在模型供应商中登录 Google 账号。');
      for (const connection of this.textConnections.keys()) connection.close(error);
    }
    if (catalog.status !== previous.status || catalog.verificationAvailable !== previous.verificationAvailable || JSON.stringify(catalog.models) !== JSON.stringify(previous.models)) this.options.onAccountCatalogChanged(catalog);
  }

  /** 会话的模型或可选档位变化时，用账号探测结果刷新公共目录。 */
  private updateSessionConfig(session: Pick<SessionBinding, 'config'>, configOptions: unknown): void {
    if (!Array.isArray(configOptions)) return;
    const previousModel = selectConfig(session.config, 'model');
    const previousEfforts = selectConfig(session.config, thoughtLevelConfig)?.options;
    session.config.configOptions = configOptions;
    if (this.catalog.status !== 'ready' || this.accountOperation) return;
    const nextModel = selectConfig(session.config, 'model');
    const modelOptionsChanged = JSON.stringify(previousModel?.options) !== JSON.stringify(nextModel?.options);
    const effortOptionsChanged = previousModel?.current === nextModel?.current && JSON.stringify(previousEfforts) !== JSON.stringify(selectConfig(session.config, thoughtLevelConfig)?.options);
    if (!modelOptionsChanged && !effortOptionsChanged) return;
    void this.checkAccount(false, true);
  }

  /** 临时会话只接受回复正文，工具、表单和其他交互请求立即终止进程。 */
  private openReadOnlyConnection(receive: (connection: AcpConnection, sessionId: unknown, chunk: string) => void, signal?: AbortSignal): Promise<AcpConnection> {
    return this.openConnection({
      readOnly: true,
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

  /** 启动账号、业务或纯文本的独立进程，关闭时释放同一代次的请求。 */
  private async openConnection(options: { skillManifest?: string; readOnly?: boolean; signal?: AbortSignal; onMessage?: (connection: AcpConnection, message: RpcMessage) => void } = {}): Promise<AcpConnection> {
    const revision = this.accountRevision;
    const connection = await openAcpConnection({
      probeDirectory: this.probeDirectory,
      agentRulesDirectory: this.options.agentRulesDirectory,
      ...options,
      onMessage: options.onMessage ?? ((source, message) => this.onMessage(source, message)),
      onClose: (source, error) => this.onClose(source, error),
    });
    if (options.readOnly && this.catalog.status === 'verification_required') {
      connection.close();
      throw antigravityVerificationError();
    }
    const accountChanged = (options.readOnly || !options.skillManifest) && revision !== this.accountRevision;
    const accountUnavailable = (options.readOnly || options.skillManifest) && this.catalog.status !== 'ready';
    if (this.disposed || connection.isClosed || accountChanged || accountUnavailable) {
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
  private async requireAccount(): Promise<AcpConnection> {
    const account = this.catalog.status === 'ready' || this.catalog.status === 'verification_required' ? this.catalog : await this.refreshAccount();
    if (account.status === 'verification_required') throw antigravityVerificationError();
    if (account.status !== 'ready' || !this.connection) throw agyError('ZEUS_AGY_AUTH_REQUIRED', account.message ?? '请在模型供应商中登录 Google 账号。');
    return this.connection;
  }

  /** 只在同一进程内使用内存中的会话绑定。 */
  private requireSession(identity: AgentSessionIdentity): SessionBinding {
    const binding = this.sessions.get(identity.nativeSessionId);
    if (!binding || identity.runtimeInstanceId !== binding.connection.generationId) throw agyError('ZEUS_AGY_SESSION', 'Antigravity 连接已变化，请恢复会话后再发送。');
    return binding;
  }

  /** 保存 agy 确认过的可选值和当前值。 */
  private async setConfig(connection: AcpConnection, session: Pick<SessionBinding, 'identity' | 'config'>, configId: string, value: string): Promise<void> {
    const response = record(await connection.request('session/set_config_option', { sessionId: session.identity.nativeSessionId, configId, value }));
    if (this.sessions.get(session.identity.nativeSessionId)?.connection === connection) this.updateSessionConfig(session, response.configOptions);
    else if (Array.isArray(response.configOptions)) session.config.configOptions = response.configOptions;
  }

  /** 处理实时文本、工具进度与官方权限请求。 */
  private onMessage(connection: AcpConnection, message: RpcMessage): void {
    if (!('method' in message)) return;
    const params = record(message.params);
    let session = typeof params.sessionId === 'string' ? this.sessions.get(params.sessionId) : undefined;
    if (session?.connection !== connection) session = undefined;
    if ('id' in message) {
      const form = message.method === 'elicitation/create';
      if (form && params.sessionId === undefined) {
        // 部分 agy 表单省略会话身份，只在同一进程内能唯一归属时交给用户。
        const active = [...this.sessions.values()].filter((item) => item.connection === connection && item.run && !item.run.abort.signal.aborted);
        const owners = typeof params.toolCallId === 'string' ? active.filter((item) => item.run!.tools.has(params.toolCallId as string)) : [];
        session = owners.length === 1 ? owners[0] : active.length === 1 ? active[0] : undefined;
      }
      const reply =
        form || message.method === 'session/request_permission' ? this.handleInteraction(connection, message.id, session, params, form) : connection.reply({ id: message.id, error: { code: -32601, message: 'Method not supported' } });
      void reply.catch(() => connection.close());
      return;
    }
    if (message.method !== 'session/update' || !session) return;
    const update = record(params.update);
    if (update.sessionUpdate === 'config_option_update') this.updateSessionConfig(session, update.configOptions);
    if (typeof update.toolCallId === 'string' && update.sessionUpdate === 'tool_call_update') {
      const unfinished = session.unfinished.get(update.toolCallId);
      if (unfinished) {
        unfinished.call = mergeAcpTool(unfinished.call, update);
        if (update.status === 'completed' || update.status === 'failed') {
          session.unfinished.delete(update.toolCallId);
          this.emit(session, 'tool_execution_end', { ...acpToolProgress(unfinished.call), isError: update.status === 'failed', outcome: update.status, lateResult: true }, unfinished.runId);
        }
        return;
      }
    }
    const run = session.run;
    if (!run) return;
    if (update.sessionUpdate === 'usage_update') {
      const used = run.contextUsed;
      const size = run.contextSize;
      if (typeof update.used === 'number' && Number.isSafeInteger(update.used) && update.used >= 0) run.contextUsed = update.used;
      if (typeof update.size === 'number' && Number.isSafeInteger(update.size) && update.size > 0) {
        run.contextSize = update.size;
        const model = this.catalog.models.find((item) => item.id === session.modelId);
        if (model && model.contextWindow !== update.size) this.setAccountCatalog({ ...this.catalog, models: this.catalog.models.map((item) => (item === model ? { ...model, contextWindow: run.contextSize } : item)) });
      }
      if (run.contextUsed !== used || run.contextSize !== size) this.emit(session, 'context_usage', { contextUsed: run.contextUsed, contextSize: run.contextSize });
    } else if (update.sessionUpdate === 'agent_thought_chunk') {
      const part = record(update.content);
      if (part.type !== 'text' || typeof part.text !== 'string' || !part.text) return;
      if (!run.thought) {
        this.endMessage(session, 'prework');
        run.thought = { id: randomUUID(), text: '' };
      }
      run.thought.text += part.text;
      this.emit(session, 'reasoning_update', { reasoningId: run.thought.id, summary: [run.thought.text] });
    } else if (update.sessionUpdate === 'agent_message_chunk') {
      const { text } = record(update.content);
      if (typeof text !== 'string' || !text) return;
      this.endThought(session, run);
      const marker = text.lastIndexOf('⚠');
      if (marker >= 0) {
        this.appendMessage(session, run, run.pendingNotice + text.slice(0, marker));
        run.pendingNotice = text.slice(marker);
      } else if (run.pendingNotice) run.pendingNotice += text;
      else this.appendMessage(session, run, text);
      if (run.pendingNotice && !couldBeAcpNotice(run.pendingNotice)) {
        this.appendMessage(session, run, run.pendingNotice);
        run.pendingNotice = '';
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
    if (!previous) {
      this.endThought(session, run);
      this.endMessage(session, 'toolUse');
    }
    run.tools.set(id, call);
    const terminal = call.status === 'completed' || call.status === 'failed';
    this.emit(session, terminal ? 'tool_execution_end' : previous ? 'tool_execution_update' : 'tool_execution_start', { ...acpToolProgress(call), ...(terminal ? { isError: call.status === 'failed' } : {}) });
    return call;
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
    if (!run.text) this.emit(session, 'message_start', { message: { id: run.messageId, role: 'assistant' } });
    run.text += delta;
    this.emit(session, 'message_update', { message: { id: run.messageId, role: 'assistant' }, assistantMessageEvent: { type: 'text_delta', delta } });
  }

  /** 提问和权限共用等待与取消机制，回写保持原始请求、选项和会话身份。 */
  private async handleInteraction(connection: AcpConnection, id: RpcId, session: SessionBinding | undefined, params: Record<string, unknown>, form: boolean): Promise<void> {
    const run = session?.run;
    const tool = record(params.toolCall);
    const toolId = typeof tool.toolCallId === 'string' ? tool.toolCallId : undefined;
    const question = form || Boolean(toolId?.startsWith('interaction_'));
    const cancelled = form ? { action: 'cancel' } : { outcome: { outcome: 'cancelled' } };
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
      const operation = readAcpTool(call);
      const request: PiZeusToolRequest = {
        session: session.identity,
        nativeRunId: run.id,
        requestId: `acp:${id}`,
        toolCallId: toolId ?? String(params.toolCallId ?? id),
        toolName: operation.toolName,
        args: operation.args,
        signal: run.abort.signal,
      };
      if (question) {
        const plans = acpQuestions(form, params);
        if (!plans) {
          if (!form) throw agyError('ZEUS_AGY_QUESTION_UNSUPPORTED', 'Antigravity 提供的问题格式无法在当前会话中回答。');
          result = { action: 'decline' };
        } else {
          const response = await this.interact(request, { kind: 'question', questions: plans.map((plan) => plan.question), delivered });
          const content = acpQuestionContent(plans, response);
          if (content) result = form ? { action: 'accept', content } : selected(String(content[toolId!]));
        }
      } else {
        if (!toolId) throw agyError('ZEUS_AGY_PERMISSION_INVALID', 'Antigravity 的权限请求缺少工具身份。');
        const options = acpPermissionOptions(params);
        const response = await this.interact(request, { kind: 'permission', tool: operation, decisions: [...options.keys(), 'cancel'], delivered });
        const decision = record(response).decision;
        const option = decision === 'accept' || decision === 'decline' ? options.get(decision) : undefined;
        if (option) result = selected(option);
      }
      live = session.run === run && !run.abort.signal.aborted && connection === session.connection;
    } catch (error) {
      if (!run.abort.signal.aborted) {
        const failure = error instanceof Error ? error : agyError('ZEUS_AGY_INTERACTION_FAILED', 'Antigravity 的交互请求未能处理。');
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
    this.endThought(session, run);
    for (const [id, tool] of run.tools) {
      if (tool.status === 'completed' || tool.status === 'failed') continue;
      const outcome = cancelled ? 'cancelled' : 'outcome_unknown';
      if (!cancelled && !error) session.unfinished.set(id, { runId: run.id, call: tool });
      this.emit(session, 'tool_execution_end', { ...acpToolProgress(tool), toolCallId: id, status: outcome, outcome, isError: true, summary: cancelled ? '轮次已停止，未收到工具结果。' : '轮次结束前未收到工具结果。' });
    }
    this.endMessage(session);
    if (record(error).code === 'ZEUS_AGY_AUTH_REQUIRED') this.setAccountCatalog({ status: 'sign_in_required', models: [], message: error!.message });
    /** 上下文是即时读数，账本用量由 ACP 响应单独归一化。 */
    const context = { stopReason: run.stopReason, contextUsed: run.contextUsed, contextSize: run.contextSize };
    const usage = readAntigravityTurnUsage(run.usage);
    if (error) this.emit(session, 'runtime_error', { ...context, code: record(error).code ?? 'ZEUS_AGY_RUN_FAILED', message: error.message }, run.id, usage);
    else this.emit(session, 'agent_settled', { ...context, cancelled }, run.id, usage);
    session.run = undefined;
    session.settled = true;
  }

  /** 断开只结束原进程的会话，正在进行的请求保留结果未知。 */
  private onClose(connection: AcpConnection, error: Error): void {
    this.processes.delete(connection);
    clearTimeout(this.textConnections.get(connection)?.idleTimer);
    this.textConnections.delete(connection);
    if (this.connection === connection) {
      this.connection = null;
      if (this.catalog.status === 'ready') this.setAccountCatalog({ status: 'unavailable', models: [], message: error.message });
    }
    for (const session of this.sessions.values()) {
      if (session.connection !== connection) continue;
      this.finish(session, false, agyError('ZEUS_PROVIDER_WORKER_RESULT_UNKNOWN', 'Antigravity CLI 已断开，此轮结果待核对。'));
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
        const tool = readAcpTool(call);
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

/** CLI 警告暂不进入流式预览，完成后根据同一请求的诊断判断是否为故障。 */
function acpNoticeOffset(text: string): number {
  const marker = text.lastIndexOf('⚠');
  return marker >= 0 && couldBeAcpNotice(text.slice(marker)) ? marker : text.length;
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

/** 读取 ACP 的分组选项。agy 的 thought_level 也可由配置 ID 识别。 */
function selectConfig(result: Record<string, unknown>, category: 'model' | 'mode' | typeof thoughtLevelConfig): { id: string; current: string | null; options: AntigravityModel[] } | undefined {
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
function legacyModels(models: Record<string, unknown>): AntigravityModel[] {
  return Array.isArray(models.availableModels) ? models.availableModels.map(record).flatMap((model) => (typeof model.modelId === 'string' && typeof model.name === 'string' ? [{ id: model.modelId, name: model.name }] : [])) : [];
}

/** 只有正常结束才能完成轮次，原生限额、拒答及未知状态保留独立原因。 */
function acpStopError(reason: unknown): Error | null {
  switch (reason) {
    case 'end_turn':
      return null;
    case 'refusal':
      return agyError('ZEUS_AGY_REFUSAL', 'Antigravity 拒绝了本次请求。');
    case 'max_tokens':
      return agyError('ZEUS_AGY_MAX_TOKENS', 'Antigravity 已达到本轮输出 Token 上限。');
    case 'max_turn_requests':
      return agyError('ZEUS_AGY_MAX_TURN_REQUESTS', 'Antigravity 已达到本轮模型请求次数上限。');
    case 'error':
      return agyError('ZEUS_AGY_RUN_FAILED', 'Antigravity 报告本轮执行失败。');
    default:
      return agyError('ZEUS_PROVIDER_WORKER_RESULT_UNKNOWN', 'Antigravity 未确认本轮的停止原因。');
  }
}

/** 对 ACP 未提供的宿主操作返回明确原因。 */
function unsupportedAgyOperation(): Error {
  return agyError('ZEUS_AGY_OPERATION_UNAVAILABLE', '此操作在 Antigravity 会话中不可用。');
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

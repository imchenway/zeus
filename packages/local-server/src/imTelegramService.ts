import { describeUserFacingError, formatTaskManagementStatusLabel, type UserFacingErrorLanguage } from '@zeus/shared';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, relative, resolve } from 'node:path';
import {
  canonicalCommandInputJson,
  type CanonicalRequestUserInputQuestion,
  commandEnvelopeSchemaGeneration,
  type ImAgentPresetRef,
  imAttachmentLimits,
  type ImConnectionHealth,
  type ImConnectionSnapshot,
  type ImPairingSessionSnapshot,
  type ImSettingsSnapshot,
  type ImTelegramConnectionCreated,
  type ImTelegramConnectionLogEntry,
  parseCanonicalRequestUserInputQuestions,
} from '@zeus/shared';
import {
  type DigitalEmployeeRecord,
  type ImActionCapabilityRecord,
  type ImConnectionRecord,
  ImRepository,
  type ImTrustedEndpointRecord,
  type ZeusConversationPlanActionRecord,
  type ZeusConversationRecord,
  type ZeusConversationServerRequestRecord,
  type ZeusProjectRecord,
  type ZeusTaskRecord,
} from '@zeus/storage';
import type { SecretStore } from './securityCore.js';
import { optimizeIngestedMediaBuffer } from './modelMediaOptimization.js';
import {
  createTelegramBotMessageClient,
  createTelegramLongPollingClient,
  createTelegramPollingService,
  downloadTelegramRemoteFile,
  getTelegramBotProfile,
  getTelegramRemoteFile,
  TelegramApiRejectedError,
  type TelegramCommandResponse,
  type TelegramInboundAttachment,
  type TelegramMessageSender,
  type TelegramPollingService,
  type TelegramUpdate,
} from './telegramAdapter.js';
import { telegramChildOperation, TelegramCommandApplication, telegramCommandTypes } from './telegramCommandApplication.js';

const pairingLifetimeMs = 10 * 60 * 1_000;
const interactionLifetimeMs = 10 * 60 * 1_000;
const onlinePollWindowMs = 90 * 1_000;
/** 变化通知丢失时的轻量补漏周期，正常结果由通知即时唤醒。 */
const synchronizationIntervalMs = 30_000;
const telegramLongMessageLimit = 3_900;
const telegramPollSuccessDelayMs = 50;
const telegramPollFailureBaseDelayMs = 2_000;
const telegramPollFailureMaximumDelayMs = 30_000;
const telegramTaskPageSize = 8;
const imChannels: ImSettingsSnapshot['channels'] = [
  { id: 'wechat', name: '微信', availability: 'unsupported' },
  { id: 'feishu', name: '飞书', availability: 'unsupported' },
  { id: 'dingtalk', name: '钉钉', availability: 'unsupported' },
  { id: 'wecom', name: '企业微信', availability: 'unsupported' },
  { id: 'qq', name: 'QQ', availability: 'unsupported' },
  { id: 'slack', name: 'Slack', availability: 'unsupported' },
  { id: 'telegram', name: 'Telegram', availability: 'available' },
  { id: 'discord', name: 'Discord', availability: 'unsupported' },
  { id: 'whatsapp', name: 'WhatsApp', availability: 'unsupported' },
  { id: 'ai_office', name: 'AI Office', availability: 'unsupported' },
];

interface ImInteractionDraft {
  requestId: string;
  answers: Record<string, string[]>;
}

type ImPendingTextAction =
  | { kind: 'request_user_input'; conversationId: string; requestId: string; questionId: string; customOther: boolean }
  | { kind: 'plan_refinement'; conversationId: string; requestId: string }
  | { kind: 'task_create'; page: number; filter: ImTaskListFilter }
  | { kind: 'task_edit'; taskId: string; field: 'title' | 'description'; page: number; filter: ImTaskListFilter; expectedRevision: number };

type ImTaskListFilter = { kind: 'all' } | { kind: 'unfinished' } | { kind: 'status'; statusId: string };

const defaultImTaskListFilter: ImTaskListFilter = { kind: 'unfinished' };

interface ImTaskManagementStatusOption {
  id: string;
  label: string | null;
  terminal: boolean;
}

interface ImTaskMessageView {
  text: string;
  inlineKeyboard: Array<Array<{ text: string; callbackData: string }>>;
}

export interface ImTelegramPresetSnapshot {
  ref: ImAgentPresetRef;
  name: string;
  agentKind: 'codex' | 'pi' | 'copilot';
  model: string | null;
  reasoningEffort: string | null;
  permissionMode: 'read-only' | 'auto' | 'auto-review' | 'full-access';
  workMode: 'default' | 'plan';
  prompt: string;
  skillId: string | null;
  pluginReferences: Array<{ kind: 'skill'; id: string }>;
}

export interface ImDownloadedAttachment {
  name: string;
  mime: string;
  size: number;
  localPath: string;
}

export interface ImConversationOutboundResource {
  id: string;
  displayName: string;
  mime: string;
  localPath: string;
}

export interface ImConversationOutboundItem {
  id: string;
  sequence: number;
  text: string;
  resources: ImConversationOutboundResource[];
  resourceFailures: number;
}

export interface ImTaskNotification {
  sequence: number;
  eventType: string;
  title: string;
  createdAt: string;
}

export interface ImTelegramBridgeOperations {
  listConversations(projectId: string): ZeusConversationRecord[];
  createProjectConversation(input: { project: ZeusProjectRecord; content: string; attachments: ImDownloadedAttachment[]; preset: ImTelegramPresetSnapshot; operationIdentity: string }): Promise<{ conversationId: string }>;
  sendConversationMessage(input: { projectId: string; conversationId: string; content: string; attachments: ImDownloadedAttachment[]; delivery: 'queue' | 'steer_now'; operationIdentity: string }): Promise<void>;
  interruptConversation(input: { projectId: string; conversationId: string; operationIdentity: string }): Promise<boolean>;
  resumeConversation(input: { projectId: string; conversationId: string; operationIdentity: string }): Promise<boolean>;
  /** 绑定已有对话时读取边界，禁止为跳过历史而展开全部正文。 */
  latestConversationOutputSequence(input: { projectId: string; conversationId: string }): number;
  readConversationOutput(input: { projectId: string; conversationId: string; afterSequence: number }): Promise<ImConversationOutboundItem[]>;
  listPendingRequests(input: { projectId: string; conversationId: string }): ZeusConversationServerRequestRecord[];
  getPendingRequest(input: { projectId: string; conversationId: string; requestId: string }): ZeusConversationServerRequestRecord | undefined;
  respondToRequest(input: { projectId: string; conversationId: string; requestId: string; response: Record<string, unknown>; operationIdentity: string }): Promise<void>;
  getPendingPlan(input: { projectId: string; conversationId: string }): ZeusConversationPlanActionRecord | undefined;
  getPlan(input: { projectId: string; conversationId: string; requestId: string }): ZeusConversationPlanActionRecord | undefined;
  respondToPlan(input: { projectId: string; conversationId: string; requestId: string; action: 'implement' | 'refine' | 'dismiss'; feedback?: string; operationIdentity: string }): Promise<void>;
  readTaskNotifications(input: { projectId: string; taskId: string; afterSequence: number }): ImTaskNotification[];
  readTaskAttachments(task: ZeusTaskRecord): ImDownloadedAttachment[];
  listTasks(projectId: string): ZeusTaskRecord[];
  listTaskManagementStatuses(projectId: string): ImTaskManagementStatusOption[];
  taskRuntimeConversationChoiceRequired(task: ZeusTaskRecord): boolean;
  getTask(taskId: string): ZeusTaskRecord | undefined;
  createTask(input: { projectId: string; title: string; attachments: ImDownloadedAttachment[]; operationIdentity: string }): Promise<ZeusTaskRecord>;
  updateTask(input: { task: ZeusTaskRecord; field: 'title' | 'description'; value: string; attachments: ImDownloadedAttachment[]; operationIdentity: string }): Promise<ZeusTaskRecord>;
  updateTaskStatus(input: { task: ZeusTaskRecord; managementStatus: string; operationIdentity: string }): Promise<ZeusTaskRecord>;
  controlTask(input: { task: ZeusTaskRecord; action: 'run' | 'pause' | 'continue' | 'cancel'; operationIdentity: string }): Promise<ZeusTaskRecord>;
  pushTask(input: { task: ZeusTaskRecord; content: string; preset: ImTelegramPresetSnapshot; operationIdentity: string }): Promise<{ conversationId: string }>;
}

export class ImTelegramService {
  private pollingService: TelegramPollingService | undefined;
  private pollingTimer: ReturnType<typeof setTimeout> | undefined;
  private synchronizationTimer: ReturnType<typeof setInterval> | undefined;
  private sender: TelegramMessageSender | undefined;
  private pollingGeneration = 0;
  private synchronizationInFlight = false;
  /** 同一连接的变化通知合并为一个短暂调度窗口。 */
  private synchronizationWakeTimer: ReturnType<typeof setTimeout> | undefined;
  /** 执行中到达的变化必须在本轮结束后继续处理。 */
  private synchronizationRequested = false;
  /** 失败后至少等待一个补漏周期，流式事件不能制造重试风暴。 */
  private synchronizationRetryAt = 0;
  /** 当前连接的执行入口，停止后清空，旧事件不能恢复服务。 */
  private synchronizeNow: (() => void) | undefined;
  /** 关闭时等待已经发出的操作结算，不遗留后台同步。 */
  private synchronizationJob: Promise<void> | undefined;
  /** 当前关注的会话，避免其他会话逐字输出唤醒此连接。 */
  private watchedConversationId: string | undefined;
  /** 当前连接项目限定任务通知范围。 */
  private watchedProjectId: string | undefined;
  private readonly pairingPlaintext = new Map<string, string>();
  private readonly interactionDrafts = new Map<string, ImInteractionDraft>();
  private readonly pendingTextActions = new Map<string, ImPendingTextAction>();
  private readonly chatDeliveryTails = new Map<string, Promise<void>>();

  constructor(
    private readonly options: {
      /** Telegram 产品提示跟随应用语言。 */
      language?: () => UserFacingErrorLanguage;
      repository: ImRepository;
      secretStore: SecretStore;
      telegramCommands: TelegramCommandApplication;
      projects: { getById(id: string): ZeusProjectRecord | undefined; list(): ZeusProjectRecord[] };
      digitalEmployees: { getById(id: string): DigitalEmployeeRecord | undefined; listByProject(projectId: string): DigitalEmployeeRecord[] };
      operations: ImTelegramBridgeOperations;
      conversationAttachmentRoot?: string;
      taskAttachmentRoot?: string;
      now(): Date;
      redactSensitiveText(value: string): { text: string };
      save(): Promise<void>;
      readLegacyToken(): Promise<string | undefined>;
      clearLegacyToken(): Promise<void>;
    },
  ) {}

  /** Telegram 按当前应用语言生成提示，不改写用户和 AI 的正文。 */
  private text(zh: string, en: string): string {
    return imText(this.options.language?.() ?? 'zh-CN', zh, en);
  }

  /** 提交后的业务变化只安排一次同步，不在事件广播调用栈中读取数据库。 */
  notifyChange(event?: import('./index.js').ZeusRealtimeEvent): void {
    if (!this.synchronizeNow) return;
    if (event) {
      if (!event.type.startsWith('conversation.') && !event.type.startsWith('task.') && !event.type.startsWith('codex.')) return;
      if (event.payload.projectId && event.payload.projectId !== this.watchedProjectId) return;
      if (event.payload.conversationId && event.payload.conversationId !== this.watchedConversationId) return;
    }
    this.synchronizationRequested = true;
    if (this.synchronizationWakeTimer || this.synchronizationInFlight) return;
    this.synchronizationWakeTimer = setTimeout(
      () => {
        this.synchronizationWakeTimer = undefined;
        this.synchronizeNow?.();
      },
      Math.max(200, this.synchronizationRetryAt - performance.now()),
    );
    this.synchronizationWakeTimer.unref?.();
  }

  async restore(): Promise<void> {
    const connection = this.options.repository.getConnectionByChannel('telegram');
    if (!connection) return;
    const token = await this.readToken(connection.id);
    if (!token) {
      this.options.repository.markChecked(connection.id, { now: this.nowIso(), error: 'Keychain 中没有该连接的 Token。' });
      await this.options.save();
      return;
    }
    await this.startPolling(connection, token);
  }

  async close(): Promise<void> {
    this.pollingGeneration += 1;
    this.synchronizeNow = undefined;
    this.synchronizationRequested = false;
    clearTimeout(this.synchronizationWakeTimer);
    this.synchronizationWakeTimer = undefined;
    if (this.pollingTimer) clearTimeout(this.pollingTimer);
    if (this.synchronizationTimer) clearInterval(this.synchronizationTimer);
    this.pollingTimer = undefined;
    this.synchronizationTimer = undefined;
    const pollingService = this.pollingService;
    this.pollingService = undefined;
    await pollingService?.stop();
    await this.synchronizationJob;
    this.sender = undefined;
    this.pairingPlaintext.clear();
    this.interactionDrafts.clear();
    this.pendingTextActions.clear();
  }

  async settingsSnapshot(): Promise<ImSettingsSnapshot & { legacyTelegramTokenPending: boolean }> {
    return {
      channels: imChannels,
      connections: this.options.repository.listConnections().flatMap((record) => {
        const snapshot = this.toConnectionSnapshot(record);
        return snapshot ? [snapshot] : [];
      }),
      legacyTelegramTokenPending: Boolean(await this.options.readLegacyToken()),
    };
  }

  selectionOptions(): Array<{ id: string; name: string; presets: Array<{ ref: ImAgentPresetRef; name: string }> }> {
    return this.options.projects.list().map((project) => ({
      id: project.id,
      name: project.name,
      presets: [
        { ref: { kind: 'zeus_default', digitalEmployeeId: null }, name: this.text('使用 Zeus 默认配置', 'Use Zeus defaults') },
        ...this.options.digitalEmployees
          .listByProject(project.id)
          .filter((employee) => employee.enabled)
          .map((employee) => ({ ref: { kind: 'digital_employee' as const, digitalEmployeeId: employee.id }, name: employee.name })),
      ],
    }));
  }

  createInputAllowed(input: { projectId: string; agentPreset: ImAgentPresetRef }): { project: ZeusProjectRecord; preset: ImTelegramPresetSnapshot } {
    if (this.options.repository.getConnectionByChannel('telegram')) throw imError('ZEUS_IM_CONNECTION_EXISTS', 'Telegram 已有接入；请先移除现有连接。', 409);
    const project = this.options.projects.getById(input.projectId);
    if (!project) throw imError('ZEUS_IM_PROJECT_NOT_FOUND', '所选 Zeus 项目不存在或不可用。', 404);
    return { project, preset: this.resolvePreset(project.id, input.agentPreset) };
  }

  async createConnection(input: { connectionId: string; projectId: string; agentPreset: ImAgentPresetRef; botToken?: string; useLegacyToken?: boolean }): Promise<{ connection: ImConnectionSnapshot; pairingId: string }> {
    const prepared = this.createInputAllowed(input);
    const token = input.useLegacyToken ? await this.options.readLegacyToken() : input.botToken?.trim();
    if (!token) throw imError('ZEUS_IM_TOKEN_REQUIRED', '请输入 BotFather Token。', 400);
    if (!/^\d{5,20}:[A-Za-z0-9_-]{20,128}$/u.test(token)) throw imError('ZEUS_IM_TOKEN_FORMAT_INVALID', 'BotFather Token 格式无效。', 400);
    const profile = await getTelegramBotProfile({ token });
    const now = this.nowIso();
    await this.options.secretStore.setSecret(imTelegramTokenAccount(input.connectionId), token);
    const connection = this.options.repository.createConnection({
      id: input.connectionId,
      projectId: prepared.project.id,
      agentPreset: prepared.preset.ref,
      botId: String(profile.id),
      botUsername: profile.username,
      botDisplayName: profile.firstName,
      now,
    });
    const pairing = this.createPairing(connection);
    this.options.repository.appendLog({ connectionId: connection.id, level: 'info', event: 'connection.created', message: `已通过 getMe 验证 @${profile.username}，等待私聊配对。`, now });
    await this.options.save();
    if (input.useLegacyToken) await this.options.clearLegacyToken();
    await this.startPolling(connection, token);
    return { connection: this.requireSnapshot(connection), pairingId: pairing.id };
  }

  pairingResponse(connection: ImConnectionSnapshot, pairingId: string): ImTelegramConnectionCreated {
    const pairing = this.requirePairingSnapshot(pairingId);
    return { connection, pairing };
  }

  async repair(connectionId: string): Promise<{ connection: ImConnectionSnapshot; pairingId: string }> {
    const connection = this.requireConnection(connectionId);
    if (!(await this.readToken(connection.id))) throw imError('ZEUS_IM_TOKEN_MISSING', '该连接的 Keychain Token 已不存在，请移除后重新接入。', 409);
    this.options.repository.beginRepair(connection.id, this.nowIso());
    this.interactionDrafts.clear();
    this.pendingTextActions.clear();
    const pairing = this.createPairing(this.requireConnection(connection.id));
    this.options.repository.appendLog({ connectionId, level: 'info', event: 'pairing.regenerated', message: '已撤销旧配对码并生成新的 10 分钟单次配对会话。', now: this.nowIso() });
    await this.options.save();
    return { connection: this.requireSnapshot(this.requireConnection(connectionId)), pairingId: pairing.id };
  }

  pairingStatus(connectionId: string): { connection: ImConnectionSnapshot; pairing: ImPairingSessionSnapshot | null } {
    const connection = this.requireConnection(connectionId);
    const pairing = this.options.repository.getLatestPairing(connection.id);
    const pairingSnapshot = pairing && this.pairingPlaintext.has(pairing.id) ? this.toPairingSnapshot(pairing.id, pairing.connectionId, pairing.expiresAt, Boolean(pairing.consumedAt)) : null;
    return { connection: this.requireSnapshot(connection), pairing: pairingSnapshot };
  }

  async check(connectionId: string): Promise<ImConnectionSnapshot> {
    const connection = this.requireConnection(connectionId);
    const token = await this.readToken(connection.id);
    if (!token) throw imError('ZEUS_IM_TOKEN_MISSING', '该连接的 Keychain Token 已不存在。', 409);
    try {
      const profile = await getTelegramBotProfile({ token });
      const updated = this.options.repository.markChecked(connection.id, { now: this.nowIso(), botId: String(profile.id), botUsername: profile.username, botDisplayName: profile.firstName });
      this.options.repository.appendLog({ connectionId, level: 'info', event: 'connection.checked', message: 'getMe 校验成功。', now: this.nowIso() });
      await this.options.save();
      if (!this.pollingService?.status().running) await this.startPolling(updated, token);
      return this.requireSnapshot(updated);
    } catch (error) {
      const message = boundedError(error, this.options.redactSensitiveText);
      this.options.repository.markChecked(connection.id, { now: this.nowIso(), error: message });
      this.options.repository.appendLog({ connectionId, level: 'error', event: 'connection.check_failed', message, now: this.nowIso() });
      await this.options.save();
      throw error;
    }
  }

  async update(connectionId: string, input: { expectedRevision: number; agentPreset?: ImAgentPresetRef; remoteApprovalEnabled?: boolean }): Promise<ImConnectionSnapshot> {
    const connection = this.requireConnection(connectionId);
    if (input.agentPreset) this.resolvePreset(connection.projectId, input.agentPreset);
    const updated = this.options.repository.updateConnectionConfig(connectionId, { ...input, now: this.nowIso() });
    if (!updated) throw imError('ZEUS_IM_CONNECTION_REVISION_CONFLICT', '连接配置已变化，请刷新后重试。', 409);
    this.options.repository.appendLog({
      connectionId,
      level: 'info',
      event: 'connection.updated',
      message: input.remoteApprovalEnabled === true ? '用户已明确开启 Telegram 远程审批。' : input.remoteApprovalEnabled === false ? 'Telegram 远程审批已关闭。' : 'Agent Preset 已更新；只影响之后创建的会话和任务推送。',
      now: this.nowIso(),
    });
    await this.options.save();
    return this.requireSnapshot(updated);
  }

  async remove(connectionId: string): Promise<void> {
    this.requireConnection(connectionId);
    await this.close();
    await this.options.secretStore.deleteSecret(imTelegramTokenAccount(connectionId));
    this.options.repository.removeConnection(connectionId, this.nowIso());
    await this.options.save();
  }

  logs(connectionId: string): ImTelegramConnectionLogEntry[] {
    this.requireConnection(connectionId);
    return this.options.repository.listLogs(connectionId).map(({ id, occurredAt, level, event, message }) => ({ id, occurredAt, level, event, message }));
  }

  private async startPolling(connection: ImConnectionRecord, token: string): Promise<void> {
    const generation = ++this.pollingGeneration;
    this.synchronizeNow = undefined;
    clearTimeout(this.synchronizationWakeTimer);
    this.synchronizationWakeTimer = undefined;
    this.synchronizationRequested = false;
    if (this.pollingTimer) clearTimeout(this.pollingTimer);
    if (this.synchronizationTimer) clearInterval(this.synchronizationTimer);
    this.pollingTimer = undefined;
    const previousPollingService = this.pollingService;
    this.pollingService = undefined;
    await previousPollingService?.stop();
    await this.synchronizationJob;
    this.synchronizationRetryAt = 0;
    this.watchedProjectId = connection.projectId;
    this.sender = createTelegramBotMessageClient({ token });
    const pollingService = createTelegramPollingService({
      client: createTelegramLongPollingClient({ token }),
      allowedUserIds: [],
      initialOffset: connection.pollingOffset,
      handleUpdate: (update) => {
        if (this.pollingGeneration !== generation || this.pollingService !== pollingService || !pollingService.status().running) return Promise.resolve(undefined);
        return this.handleUpdate(connection.id, update).finally(() => this.notifyChange());
      },
      onPollComplete: async (status) => {
        if (this.pollingGeneration !== generation || this.pollingService !== pollingService) return;
        this.options.repository.recordPoll(connection.id, { offset: status.offset, now: this.nowIso(), error: status.lastError });
        await this.options.save();
      },
    });
    this.pollingService = pollingService;
    await pollingService.start();
    let consecutiveFailures = 0;
    const run = async (): Promise<void> => {
      if (this.pollingGeneration !== generation || this.pollingService !== pollingService || !pollingService.status().running) return;
      const status = await pollingService.pollOnce();
      if (this.pollingGeneration !== generation || this.pollingService !== pollingService || !pollingService.status().running) return;
      if (status.lastError) {
        consecutiveFailures += 1;
        const message = boundedError(status.lastError, this.options.redactSensitiveText);
        this.options.repository.recordPoll(connection.id, { offset: status.offset, now: this.nowIso(), error: message });
        this.options.repository.appendLog({ connectionId: connection.id, level: 'error', event: 'poll.failed', message, now: this.nowIso() });
        await this.options.save();
      } else {
        consecutiveFailures = 0;
      }
      scheduleNext(status.lastError ? telegramPollFailureDelay(consecutiveFailures) : telegramPollSuccessDelayMs);
    };
    const scheduleNext = (delayMs: number): void => {
      if (this.pollingGeneration !== generation || this.pollingService !== pollingService || !pollingService.status().running) return;
      const timer = setTimeout(() => {
        if (this.pollingTimer === timer) this.pollingTimer = undefined;
        void run();
      }, delayMs);
      timer.unref?.();
      this.pollingTimer = timer;
    };
    scheduleNext(0);
    const synchronize = (): void => {
      if (this.pollingGeneration !== generation) return;
      if (performance.now() < this.synchronizationRetryAt) {
        this.notifyChange();
        return;
      }
      if (this.synchronizationInFlight) {
        this.synchronizationRequested = true;
        return;
      }
      this.synchronizationRequested = false;
      this.synchronizationInFlight = true;
      this.synchronizationJob = this.synchronizeConnection(connection.id)
        .catch(async (error) => {
          this.synchronizationRetryAt = performance.now() + synchronizationIntervalMs;
          const message = boundedError(error, this.options.redactSensitiveText);
          this.options.repository.appendLog({ connectionId: connection.id, level: 'warning', event: 'synchronization.failed', message, now: this.nowIso() });
          const endpoint = this.options.repository.getTrustedEndpoint(connection.id);
          if (endpoint) {
            try {
              await this.sendTracked(
                connection,
                Number(endpoint.providerChatId),
                this.text('无法将本次结果或附件发送到 Telegram。请在 Zeus 桌面端查看详情。', 'The result or attachment could not be sent to Telegram. See the details in the Zeus desktop app.'),
                stableIdentity('im_synchronization_failure', `${connection.id}:${errorCode(error)}:${message}`),
              );
            } catch (deliveryError) {
              this.options.repository.appendLog({ connectionId: connection.id, level: 'error', event: 'synchronization.failure_notice_failed', message: boundedError(deliveryError, this.options.redactSensitiveText), now: this.nowIso() });
            }
          }
          await this.options.save();
        })
        .finally(() => {
          this.synchronizationInFlight = false;
          if (this.synchronizationRequested) this.notifyChange();
        });
    };
    this.synchronizeNow = synchronize;
    synchronize();
    this.synchronizationTimer = setInterval(synchronize, synchronizationIntervalMs);
    this.synchronizationTimer.unref?.();
  }

  private async synchronizeConnection(connectionId: string): Promise<void> {
    const connection = this.requireConnection(connectionId);
    if (connection.state !== 'active') return;
    const endpoint = this.options.repository.getTrustedEndpoint(connection.id);
    if (!endpoint) return;
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    this.watchedConversationId = binding?.conversationId;
    if (binding) {
      const conversation = this.options.operations.listConversations(connection.projectId).find((candidate) => candidate.id === binding.conversationId);
      if (conversation && conversation.projectId === connection.projectId && !conversation.archived) {
        await this.synchronizeConversationOutput(connection, endpoint, binding.conversationId);
        await this.synchronizeConversationInteractions(connection, endpoint, binding.conversationId);
      }
    }
    const subscribedTaskIds = new Set(
      this.options.repository
        .listDeliveryCursorIdentities(connection.id, 'task:')
        .filter((identity) => identity.startsWith('task:'))
        .map((identity) => identity.slice('task:'.length))
        .filter(Boolean),
    );
    if (binding?.taskId) subscribedTaskIds.add(binding.taskId);
    for (const taskId of subscribedTaskIds) await this.synchronizeTaskNotifications(connection, endpoint, taskId);
  }

  private async synchronizeTaskNotifications(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, taskId: string): Promise<void> {
    const cursorIdentity = `task:${taskId}`;
    const cursor = this.options.repository.getDeliveryCursor(connection.id, cursorIdentity);
    const notifications = this.options.operations.readTaskNotifications({ projectId: connection.projectId, taskId, afterSequence: cursor });
    for (const notification of notifications.sort((left, right) => left.sequence - right.sequence)) {
      if (isUserVisibleTaskNotification(notification.eventType)) {
        await this.sendTracked(
          connection,
          Number(endpoint.providerChatId),
          this.text(`任务状态：${notification.title}`, `Task status: ${notification.title}`),
          stableIdentity('im_task_notification', `${connection.id}:${taskId}:${notification.sequence}`),
        );
      }
      this.options.repository.setDeliveryCursor(connection.id, cursorIdentity, notification.sequence, this.nowIso());
      await this.options.save();
    }
  }

  private async synchronizeConversationOutput(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, conversationId: string): Promise<void> {
    const chatId = Number(endpoint.providerChatId);
    if (!Number.isSafeInteger(chatId)) throw imError('ZEUS_IM_ENDPOINT_INVALID', '可信 Telegram chat_id 无效。', 409);
    const cursor = this.options.repository.getDeliveryCursor(connection.id, conversationId);
    const items = await this.options.operations.readConversationOutput({ projectId: connection.projectId, conversationId, afterSequence: cursor });
    const generation = this.pollingGeneration;
    for (const item of items.sort((left, right) => left.sequence - right.sequence)) {
      if (generation !== this.pollingGeneration) return;
      const baseIdentity = stableIdentity('im_delivery', `${connection.id}:${conversationId}:${item.sequence}`);
      if (item.text.trim()) {
        if ([...item.text].length <= telegramLongMessageLimit) {
          await this.sendModelText(connection, chatId, item.text, `${baseIdentity}:text`);
        } else {
          const summary = this.text(`${takeCodePoints(item.text, 3_200)}\n\n完整回复见随附的 Markdown 文件。`, `${takeCodePoints(item.text, 3_200)}\n\nThe full response is in the attached Markdown file.`);
          await this.sendModelText(connection, chatId, summary, `${baseIdentity}:summary`);
          const markdownPath = await this.materializeLongReply(connection, conversationId, item);
          await this.sendTrackedFile(connection, chatId, { id: `${item.id}:full`, displayName: `zeus-reply-${item.sequence}.md`, mime: 'text/markdown', localPath: markdownPath }, `${baseIdentity}:markdown`);
        }
      }
      for (const resource of item.resources) {
        await this.sendTrackedFile(connection, chatId, resource, `${baseIdentity}:resource:${resource.id}`);
      }
      if (item.resourceFailures > 0) {
        await this.sendTracked(
          connection,
          chatId,
          this.text(
            `${item.resourceFailures} 个附件因文件校验、访问权限或大小限制无法发送。请在 Zeus 桌面端查看详情。`,
            `${item.resourceFailures} attachments could not be sent because of file validation, access permissions, or size limits. See the details in the Zeus desktop app.`,
          ),
          `${baseIdentity}:resource-failures`,
        );
      }
      this.options.repository.setDeliveryCursor(connection.id, conversationId, item.sequence, this.nowIso());
      await this.options.save();
    }
    if (items.length > 0) this.notifyChange();
  }

  private async synchronizeConversationInteractions(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, conversationId: string): Promise<void> {
    for (const request of this.options.operations.listPendingRequests({ projectId: connection.projectId, conversationId })) {
      await this.synchronizeServerRequest(connection, endpoint, request);
    }
    const plan = this.options.operations.getPendingPlan({ projectId: connection.projectId, conversationId });
    if (plan) await this.synchronizePlanRequest(connection, endpoint, plan);
  }

  private async synchronizeServerRequest(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, request: ZeusConversationServerRequestRecord): Promise<void> {
    const expectedRevision = interactionRevision(request.createdAt);
    const draftKey = interactionDraftKey(connection.id, endpoint.id, request.id);
    const pending = this.pendingTextActions.get(endpoint.id);
    if (pending?.kind === 'request_user_input' && pending.requestId === request.id) return;
    if (request.requestKind === 'request_user_input') {
      const payload = parseJsonRecord(request.payloadJson);
      const parsed = parseCanonicalRequestUserInputQuestions(payload);
      if (!parsed.ok) {
        await this.sendDesktopOnlyNotice(connection, endpoint, request, this.text('Telegram 无法显示这个问题。请在 Zeus 桌面端回答。', 'This question cannot be displayed in Telegram. Answer it in the Zeus desktop app.'), expectedRevision);
        return;
      }
      if (request.containsSecret || parsed.questions.some((question) => question.isSecret)) {
        await this.sendDesktopOnlyNotice(
          connection,
          endpoint,
          request,
          this.text('这个问题涉及敏感信息，请在 Zeus 桌面端回答，不要发送到 Telegram。', 'This question involves sensitive information. Answer it in the Zeus desktop app instead of sending it to Telegram.'),
          expectedRevision,
        );
        return;
      }
      const draft = this.interactionDrafts.get(draftKey) ?? { requestId: request.id, answers: {} };
      this.interactionDrafts.set(draftKey, draft);
      const nextQuestionIndex = parsed.questions.findIndex((question) => !draft.answers[question.id]?.length);
      if (nextQuestionIndex < 0) {
        await this.submitRequestUserInput(connection, endpoint, request, draft);
        return;
      }
      if (this.options.repository.hasLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() })) return;
      await this.sendRequestQuestion(connection, endpoint, request, parsed.questions, nextQuestionIndex, draft, expectedRevision);
      return;
    }
    if (this.options.repository.hasLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() })) return;
    if (!connection.remoteApprovalEnabled) {
      await this.sendDesktopOnlyNotice(connection, endpoint, request, this.text('尚未开启远程授权，请在 Zeus 桌面端处理此请求。', 'Remote approvals are disabled. Handle this request in the Zeus desktop app.'), expectedRevision);
      return;
    }
    const payload = parseJsonRecord(request.payloadJson);
    const detail = approvalDetail(request.requestKind, payload, this.options.redactSensitiveText);
    const keyboard: Array<Array<{ text: string; callbackData: string }>> = [];
    if ((request.requestKind === 'command' || request.requestKind === 'file') && approvalDecisionAdvertised(payload, 'accept')) {
      keyboard.push([{ text: this.text('允许一次', 'Allow once'), callbackData: this.createCapability(connection, endpoint, 'approval.accept', 'server_request', request.id, expectedRevision) }]);
    }
    keyboard.push([{ text: this.text('拒绝', 'Decline'), callbackData: this.createCapability(connection, endpoint, 'approval.decline', 'server_request', request.id, expectedRevision) }]);
    const limitation =
      request.requestKind === 'permissions' || request.requestKind === 'mcp'
        ? this.text('\n\nTelegram 暂不支持允许这种请求。若要允许，请在 Zeus 桌面端处理。', '\n\nTelegram does not support approving this type of request. To approve it, use the Zeus desktop app.')
        : '';
    await this.sendTracked(
      connection,
      Number(endpoint.providerChatId),
      this.text(`Zeus 等待你允许或拒绝以下操作：\n${detail}${limitation}`, `Zeus is waiting for you to approve or decline this action:\n${detail}${limitation}`),
      stableIdentity('im_interaction_notice', `${request.id}:${inlineKeyboardIdentity(keyboard)}`),
      {
        inlineKeyboard: keyboard,
      },
    );
    await this.options.save();
  }

  private async sendRequestQuestion(
    connection: ImConnectionRecord,
    endpoint: ImTrustedEndpointRecord,
    request: ZeusConversationServerRequestRecord,
    questions: CanonicalRequestUserInputQuestion[],
    questionIndex: number,
    draft: ImInteractionDraft,
    expectedRevision: number,
  ): Promise<void> {
    const question = questions[questionIndex]!;
    const selected = new Set(draft.answers[question.id] ?? []);
    const lines = [`${questionIndex + 1}/${questions.length} · ${question.header}`, question.question];
    const keyboard: Array<Array<{ text: string; callbackData: string }>> = [];
    if (question.options === null) {
      this.createCapability(connection, endpoint, `rui.await_text.${questionIndex}`, 'server_request', request.id, expectedRevision);
      this.pendingTextActions.set(endpoint.id, { kind: 'request_user_input', conversationId: request.conversationId, requestId: request.id, questionId: question.id, customOther: false });
      lines.push('', this.text('请直接回复你的答案。', 'Reply with your answer.'));
    } else {
      question.options.forEach((option, optionIndex) => {
        const mark = selected.has(option.label) ? '✓ ' : '';
        keyboard.push([{ text: `${mark}${option.label}`.slice(0, 64), callbackData: this.createCapability(connection, endpoint, `rui.option.${questionIndex}.${optionIndex}`, 'server_request', request.id, expectedRevision) }]);
        if (option.description) lines.push(`- ${option.label}：${option.description}`);
      });
      if (question.isOther)
        keyboard.push([{ text: this.text('填写其他答案', 'Enter another answer'), callbackData: this.createCapability(connection, endpoint, `rui.other.${questionIndex}`, 'server_request', request.id, expectedRevision) }]);
      if (question.multiple)
        keyboard.push([
          {
            text: selected.size ? this.text('提交此题答案', 'Submit this answer') : this.text('请至少选择一项', 'Select at least one option'),
            callbackData: this.createCapability(connection, endpoint, `rui.done.${questionIndex}`, 'server_request', request.id, expectedRevision),
          },
        ]);
    }
    await this.sendTracked(
      connection,
      Number(endpoint.providerChatId),
      lines.join('\n'),
      stableIdentity('im_rui_prompt', `${request.id}:${questionIndex}:${[...selected].sort().join('|')}:${inlineKeyboardIdentity(keyboard)}`),
      keyboard.length ? { inlineKeyboard: keyboard } : undefined,
    );
    await this.options.save();
  }

  private async sendDesktopOnlyNotice(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, request: ZeusConversationServerRequestRecord, reason: string, expectedRevision: number): Promise<void> {
    if (this.options.repository.hasLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() })) return;
    this.createCapability(connection, endpoint, 'notice.desktop_only', 'server_request', request.id, expectedRevision, 7 * 24 * 60 * 60 * 1_000);
    await this.sendTracked(connection, Number(endpoint.providerChatId), this.text(`Zeus 需要你处理一个请求。${reason}`, `Zeus needs your attention on a request. ${reason}`), stableIdentity('im_desktop_notice', request.id));
    await this.options.save();
  }

  private async synchronizePlanRequest(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, plan: ZeusConversationPlanActionRecord): Promise<void> {
    const pending = this.pendingTextActions.get(endpoint.id);
    if (pending?.kind === 'plan_refinement' && pending.requestId === plan.id) return;
    if (this.options.repository.hasLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'plan_action', targetId: plan.id, now: this.nowIso() })) return;
    const expectedRevision = interactionRevision(plan.updatedAt);
    const keyboard = [
      [{ text: this.text('实施计划', 'Implement the plan'), callbackData: this.createCapability(connection, endpoint, 'plan.implement', 'plan_action', plan.id, expectedRevision) }],
      [{ text: this.text('提出修改', 'Request changes'), callbackData: this.createCapability(connection, endpoint, 'plan.refine', 'plan_action', plan.id, expectedRevision) }],
      [{ text: this.text('暂不实施', 'Do not implement yet'), callbackData: this.createCapability(connection, endpoint, 'plan.dismiss', 'plan_action', plan.id, expectedRevision) }],
    ];
    await this.sendTracked(
      connection,
      Number(endpoint.providerChatId),
      this.text('AI 已完成计划，请选择实施或提出修改。', 'The AI has prepared a plan. Choose to implement it or request changes.'),
      stableIdentity('im_plan_prompt', `${plan.id}:${inlineKeyboardIdentity(keyboard)}`),
      { inlineKeyboard: keyboard },
    );
    await this.options.save();
  }

  private async submitRequestUserInput(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, request: ZeusConversationServerRequestRecord, draft: ImInteractionDraft): Promise<void> {
    await this.options.operations.respondToRequest({
      projectId: connection.projectId,
      conversationId: request.conversationId,
      requestId: request.id,
      response: { type: 'userInput', answers: Object.fromEntries(Object.entries(draft.answers).map(([id, answers]) => [id, { answers }])) },
      operationIdentity: stableIdentity('im_request_response', `${connection.id}:${request.id}:${JSON.stringify(draft.answers)}`),
    });
    this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() });
    this.interactionDrafts.delete(interactionDraftKey(connection.id, endpoint.id, request.id));
    this.pendingTextActions.delete(endpoint.id);
    await this.sendTracked(connection, Number(endpoint.providerChatId), this.text('回答已发送。', 'Answer sent.'), stableIdentity('im_request_response_ack', request.id));
  }

  private async materializeLongReply(connection: ImConnectionRecord, conversationId: string, item: ImConversationOutboundItem): Promise<string> {
    const configuredRoot = this.options.conversationAttachmentRoot;
    if (!configuredRoot) throw imError('ZEUS_IM_CONVERSATION_ATTACHMENT_ROOT_UNAVAILABLE', '会话附件授权根不可用，已阻止生成长回复附件。', 503);
    const allowedRoot = resolve(configuredRoot);
    const directory = resolve(allowedRoot, 'im-outbound', connection.id, conversationId);
    if (!isPathInside(directory, allowedRoot)) throw imError('ZEUS_IM_ATTACHMENT_PATH_INVALID', '长回复附件路径不在授权根内。', 500);
    await mkdir(directory, { recursive: true });
    const realAllowedRoot = await realpath(allowedRoot);
    const realDirectory = await realpath(directory);
    if (!isPathInside(realDirectory, realAllowedRoot)) throw imError('ZEUS_IM_ATTACHMENT_PATH_INVALID', '长回复目录解析到授权根之外。', 500);
    const path = resolve(realDirectory, `${String(item.sequence).padStart(12, '0')}-${item.id.replace(/[^A-Za-z0-9_-]/gu, '_').slice(0, 48)}.md`);
    if (!isPathInside(path, realDirectory)) throw imError('ZEUS_IM_ATTACHMENT_PATH_INVALID', '长回复附件路径身份无效。', 500);
    try {
      await writeFile(path, item.text, { flag: 'wx' });
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
      if ((await readFile(path, 'utf8')) !== item.text) throw imError('ZEUS_IM_LONG_REPLY_INTEGRITY_FAILED', '已有长回复附件与当前 Snapshot V2 正文不一致。', 409);
    }
    const realFile = await realpath(path);
    if (!isPathInside(realFile, realAllowedRoot) || !(await stat(realFile)).isFile()) throw imError('ZEUS_IM_LONG_REPLY_INTEGRITY_FAILED', '长回复附件未通过真实路径或文件身份校验。', 409);
    return realFile;
  }

  private async sendModelText(connection: ImConnectionRecord, chatId: number, text: string, operationIdentity: string): Promise<void> {
    try {
      await this.sendTracked(connection, chatId, text, `${operationIdentity}:html`, { parseMode: 'HTML' });
    } catch (error) {
      if (!(error instanceof TelegramApiRejectedError) || (error.status !== 400 && !/(parse|entit)/iu.test(error.message))) throw error;
      await this.sendTracked(connection, chatId, text, `${operationIdentity}:plain`);
    }
  }

  private async sendTrackedFile(connection: ImConnectionRecord, chatId: number, resource: ImConversationOutboundResource, operationIdentity: string): Promise<void> {
    await this.withChatDelivery(chatId, async () => {
      const sender = this.sender;
      if (!sender) throw imError('ZEUS_IM_SENDER_UNAVAILABLE', 'Telegram 发送器当前不可用。', 503);
      const isImage = resource.mime.startsWith('image/') && Boolean(sender.sendPhoto);
      if (!isImage && !sender.sendDocument) throw imError('ZEUS_IM_FILE_SENDER_UNAVAILABLE', 'Telegram 文件发送器当前不可用。', 503);
      const input = {
        chatIdentitySha256: createHash('sha256').update(String(chatId)).digest('hex'),
        resourceIdentitySha256: createHash('sha256').update(`${resource.id}\0${resource.localPath}`).digest('hex'),
        kind: isImage ? 'photo' : 'document',
      };
      const request = internalTelegramCommandRequest({ commandType: telegramCommandTypes.imMessageSend, scopeId: `im.connection.${connection.id}`, operationIdentity, input });
      const parsed = this.options.telegramCommands.parse<typeof input>({ value: request, commandType: telegramCommandTypes.imMessageSend, scopeId: `im.connection.${connection.id}` });
      await this.options.telegramCommands.executeExternal({
        parsed,
        destinationId: isImage ? 'telegram-send-photo' : 'telegram-send-document',
        resourceId: connection.id,
        children: [telegramChildOperation(parsed.operationIdentity, isImage ? 'send_photo' : 'send_document')],
        invoke: async () => {
          if (isImage) await sender.sendPhoto!(chatId, resource.localPath, resource.displayName);
          else await sender.sendDocument!(chatId, resource.localPath, resource.displayName);
          return { accepted: true };
        },
      });
    });
  }

  private async handleUpdate(connectionId: string, update: TelegramUpdate): Promise<TelegramCommandResponse | undefined> {
    const connection = this.requireConnection(connectionId);
    const updateIdentity = String(update.updateId);
    const operationIdentity = stableIdentity('im_inbound', `${connection.id}:${updateIdentity}`);
    if (!this.options.repository.reserveInbound({ connectionId, updateId: updateIdentity, operationIdentity, now: this.nowIso() })) return undefined;
    try {
      const startToken = parsePairingStart(update.text);
      if (startToken) {
        await this.handlePairingStart(connection, update, startToken, operationIdentity);
        this.options.repository.completeInbound({ connectionId, updateId: updateIdentity, now: this.nowIso() });
        await this.options.save();
        return undefined;
      }
      const endpoint = this.requireTrustedUpdate(connection, update);
      if (update.callbackData) await this.handleCallback(connection, endpoint, update, operationIdentity);
      else await this.handleTrustedMessage(connection, endpoint, update, operationIdentity);
      this.options.repository.completeInbound({ connectionId, updateId: updateIdentity, now: this.nowIso() });
      await this.options.save();
      return undefined;
    } catch (error) {
      const code = errorCode(error);
      const message = boundedError(error, this.options.redactSensitiveText);
      this.options.repository.completeInbound({ connectionId, updateId: updateIdentity, now: this.nowIso(), errorCode: code });
      this.options.repository.appendLog({ connectionId, level: 'warning', event: 'update.rejected', message: `${code}: ${message}`, now: this.nowIso() });
      await this.options.save();
      const deliverErrorMessage = async (): Promise<void> => {
        try {
          await this.sendTracked(connection, update.chatId, userVisibleError(error, this.options.language?.() ?? 'zh-CN'), `${operationIdentity}:error`);
        } catch (deliveryError) {
          this.options.repository.appendLog({ connectionId, level: 'error', event: 'update.error_delivery_failed', message: boundedError(deliveryError, this.options.redactSensitiveText), now: this.nowIso() });
        }
      };
      if (update.callbackQueryId) {
        try {
          await this.sender?.answerCallbackQuery?.(update.callbackQueryId, { text: userVisibleError(error, this.options.language?.() ?? 'zh-CN'), showAlert: true });
        } catch (callbackError) {
          this.options.repository.appendLog({ connectionId, level: 'error', event: 'callback.answer_failed', message: boundedError(callbackError, this.options.redactSensitiveText), now: this.nowIso() });
          await deliverErrorMessage();
        }
      } else await deliverErrorMessage();
      await this.options.save();
      return undefined;
    }
  }

  private async handlePairingStart(connection: ImConnectionRecord, update: TelegramUpdate, token: string, operationIdentity: string): Promise<void> {
    if (update.chatType !== 'private' || update.chatId !== update.userId)
      throw imError('ZEUS_IM_PRIVATE_CHAT_REQUIRED', this.text('请在与此机器人的一对一私聊中完成配对。', 'Complete pairing in a one-to-one private chat with this bot.'), 403);
    const existingEndpoint = this.options.repository.getTrustedEndpoint(connection.id);
    if (existingEndpoint) {
      if (existingEndpoint.providerUserId !== String(update.userId) || existingEndpoint.providerChatId !== String(update.chatId)) {
        throw imError('ZEUS_IM_ENDPOINT_ALREADY_PAIRED', this.text('此机器人已与其他用户配对。请在 Zeus 桌面端重新配对。', 'This bot is paired with another user. Pair it again in the Zeus desktop app.'), 403);
      }
      await this.sendPairingWelcome(connection, update.chatId, `${operationIdentity}:already-paired`);
      return;
    }
    const consumed = this.options.repository.consumePairing({
      tokenHash: hashSecret(token),
      providerUserId: String(update.userId),
      providerChatId: String(update.chatId),
      displayName: update.senderDisplayName ?? null,
      now: this.nowIso(),
    });
    if (!consumed || consumed.connection.id !== connection.id) throw imError('ZEUS_IM_PAIRING_INVALID', '配对码无效、已过期或已使用；请在 Zeus 桌面端重新生成。', 403);
    this.pairingPlaintext.delete(this.options.repository.getLatestPairing(connection.id)?.id ?? '');
    this.options.repository.appendLog({ connectionId: connection.id, level: 'info', event: 'pairing.completed', message: '已绑定一个 Telegram 私聊可信端点。', now: this.nowIso() });
    await this.sendPairingWelcome(connection, update.chatId, `${operationIdentity}:paired`);
  }

  private async sendPairingWelcome(connection: ImConnectionRecord, chatId: number, operationIdentity: string): Promise<void> {
    try {
      const endpoint = this.options.repository.getTrustedEndpoint(connection.id);
      if (!endpoint) throw imError('ZEUS_IM_TRUSTED_ENDPOINT_MISSING', '配对完成后未找到可信 Telegram 端点。', 409);
      const view = this.startView(connection, endpoint, this.text('配对完成，可以发送消息了。', 'Pairing complete. You can send a message now.'));
      await this.sendTracked(connection, chatId, view.text, operationIdentity, { inlineKeyboard: view.inlineKeyboard });
    } catch (error) {
      this.options.repository.appendLog({
        connectionId: connection.id,
        level: 'warning',
        event: 'pairing.welcome_delivery_unconfirmed',
        message: `${errorCode(error)}: ${boundedError(error, this.options.redactSensitiveText)}`,
        now: this.nowIso(),
      });
    }
  }

  private requireTrustedUpdate(connection: ImConnectionRecord, update: TelegramUpdate): ImTrustedEndpointRecord {
    if (update.chatType !== 'private' || update.chatId !== update.userId) throw imError('ZEUS_IM_PRIVATE_CHAT_REQUIRED', '该 Bot 只接受已绑定用户的一对一私聊。', 403);
    const endpoint = this.options.repository.getTrustedEndpoint(connection.id);
    if (!endpoint || endpoint.providerUserId !== String(update.userId) || endpoint.providerChatId !== String(update.chatId)) {
      throw imError('ZEUS_IM_UNTRUSTED_ENDPOINT', '当前 Telegram 用户或聊天不是此 Bot 的可信端点。', 403);
    }
    if (connection.state !== 'active') throw imError('ZEUS_IM_CONNECTION_RECONFIGURE_REQUIRED', '该连接需要在 Zeus 桌面端重新配置。', 409);
    return endpoint;
  }

  private async handleTrustedMessage(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, update: TelegramUpdate, operationIdentity: string): Promise<void> {
    const command = parseImCommand(update.text);
    const pendingText = this.pendingTextActions.get(endpoint.id) ?? this.recoverPendingTextAction(connection, endpoint);
    if (command && (pendingText?.kind === 'task_edit' || pendingText?.kind === 'task_create')) {
      if (pendingText.kind === 'task_edit') {
        this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'task', targetId: pendingText.taskId, now: this.nowIso() });
      } else {
        this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'task_list', targetId: connection.projectId, now: this.nowIso() });
      }
      this.pendingTextActions.delete(endpoint.id);
    }
    if (!command && pendingText) {
      await this.handlePendingTextAction(connection, endpoint, update, pendingText, operationIdentity);
      return;
    }
    if (command?.name === 'start') {
      const view = this.startView(connection, endpoint);
      await this.sendTracked(connection, update.chatId, view.text, `${operationIdentity}:start`, { inlineKeyboard: view.inlineKeyboard });
      return;
    }
    if (command?.name === 'help') {
      await this.sendTracked(connection, update.chatId, helpText(this.options.language?.() ?? 'zh-CN'), `${operationIdentity}:help`);
      return;
    }
    const preset = this.resolvePreset(connection.projectId, connection.agentPreset, connection.id);
    if (command?.name === 'new') {
      this.options.repository.clearBinding(connection.id, endpoint.id);
      if (!command.rest) {
        await this.sendTracked(connection, update.chatId, this.text('已切换到新对话，请发送消息。', 'Switched to a new conversation. Send a message to begin.'), `${operationIdentity}:new`);
        return;
      }
      await this.startConversation(connection, endpoint, command.rest, update, preset, operationIdentity);
      return;
    }
    if (command?.name === 'conversations') {
      await this.sendConversationList(connection, endpoint, update.chatId, operationIdentity);
      return;
    }
    if (command?.name === 'steer') {
      if (!command.rest) throw imError('ZEUS_IM_COMMAND_INPUT_REQUIRED', '/steer 后需要输入要追加到当前轮次的内容。', 400);
      await this.continueConversation(connection, endpoint, command.rest, update, operationIdentity, 'steer_now');
      return;
    }
    if (command?.name === 'stop') {
      const binding = this.requireBinding(connection, endpoint);
      const stopped = await this.options.operations.interruptConversation({ projectId: connection.projectId, conversationId: binding.conversationId, operationIdentity });
      await this.sendTracked(
        connection,
        update.chatId,
        stopped ? this.text('正在停止当前处理。', 'Stopping the current work.') : this.text('当前对话没有正在处理的请求。', 'This conversation has no active requests to stop.'),
        `${operationIdentity}:stop`,
      );
      return;
    }
    if (command?.name === 'continue') {
      const binding = this.requireBinding(connection, endpoint);
      const resumed = await this.options.operations.resumeConversation({ projectId: connection.projectId, conversationId: binding.conversationId, operationIdentity });
      await this.sendTracked(
        connection,
        update.chatId,
        resumed ? this.text('正在检查并恢复对话。', 'Checking and restoring the conversation.') : this.text('当前对话没有需要恢复的消息。', 'This conversation has no messages that need recovery.'),
        `${operationIdentity}:continue`,
      );
      return;
    }
    if (command?.name === 'tasks' || command?.name === 'task') {
      await this.handleTaskCommand(connection, endpoint, update, command, preset, operationIdentity);
      return;
    }
    const content = update.text.trim();
    if (!content && !update.attachments?.length) throw imError('ZEUS_IM_EMPTY_MESSAGE', '消息没有可处理的文字或附件。', 400);
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    if (binding) await this.continueConversation(connection, endpoint, content, update, operationIdentity, 'queue');
    else await this.startConversation(connection, endpoint, content, update, preset, operationIdentity);
  }

  private recoverPendingTextAction(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord): ImPendingTextAction | undefined {
    const taskCapability = this.options.repository.findLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, now: this.nowIso(), actionPrefix: 'task.await_edit.' });
    const taskAction = taskCapability ? parseTaskCapabilityAction(taskCapability.actionKind) : null;
    if (taskCapability?.targetKind === 'task' && taskAction?.kind === 'await_edit' && taskCapability.expectedRevision !== null) {
      const task = this.options.operations.getTask(taskCapability.targetId);
      if (task?.projectId === connection.projectId && interactionRevision(task.updatedAt) === taskCapability.expectedRevision) {
        const recovered: ImPendingTextAction = {
          kind: 'task_edit',
          taskId: task.id,
          field: taskAction.field,
          page: taskAction.page,
          filter: taskAction.filter,
          expectedRevision: taskCapability.expectedRevision,
        };
        this.pendingTextActions.set(endpoint.id, recovered);
        return recovered;
      }
    }
    const taskCreateCapability = this.options.repository.findLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, now: this.nowIso(), actionPrefix: 'task.await_create.' });
    const taskCreateAction = taskCreateCapability ? parseTaskCapabilityAction(taskCreateCapability.actionKind) : null;
    if (taskCreateCapability?.targetKind === 'task_list' && taskCreateCapability.targetId === connection.projectId && taskCreateAction?.kind === 'await_create') {
      const recovered: ImPendingTextAction = { kind: 'task_create', page: taskCreateAction.page, filter: taskCreateAction.filter };
      this.pendingTextActions.set(endpoint.id, recovered);
      return recovered;
    }
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    if (!binding) return undefined;
    const ruiCapability = this.options.repository.findLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, now: this.nowIso(), actionPrefix: 'rui.await_text.' });
    if (ruiCapability?.targetKind === 'server_request') {
      const request = this.options.operations.getPendingRequest({ projectId: connection.projectId, conversationId: binding.conversationId, requestId: ruiCapability.targetId });
      const questionIndex = Number(ruiCapability.actionKind.split('.')[2]);
      const parsed = request?.requestKind === 'request_user_input' && !request.containsSecret ? parseCanonicalRequestUserInputQuestions(parseJsonRecord(request.payloadJson)) : null;
      if (request && parsed?.ok && Number.isSafeInteger(questionIndex) && parsed.questions[questionIndex] && !parsed.questions[questionIndex]!.isSecret) {
        const recovered: ImPendingTextAction = {
          kind: 'request_user_input',
          conversationId: request.conversationId,
          requestId: request.id,
          questionId: parsed.questions[questionIndex]!.id,
          customOther: parsed.questions[questionIndex]!.options !== null,
        };
        this.pendingTextActions.set(endpoint.id, recovered);
        return recovered;
      }
    }
    const planCapability = this.options.repository.findLiveActionCapability({ connectionId: connection.id, endpointId: endpoint.id, now: this.nowIso(), actionPrefix: 'plan.await_refinement' });
    if (planCapability?.targetKind === 'plan_action') {
      const plan = this.options.operations.getPlan({ projectId: connection.projectId, conversationId: binding.conversationId, requestId: planCapability.targetId });
      if (plan?.status === 'pending') {
        const recovered: ImPendingTextAction = { kind: 'plan_refinement', conversationId: plan.conversationId, requestId: plan.id };
        this.pendingTextActions.set(endpoint.id, recovered);
        return recovered;
      }
    }
    return undefined;
  }

  private async handlePendingTextAction(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, update: TelegramUpdate, pending: ImPendingTextAction, operationIdentity: string): Promise<void> {
    const text = update.text.trim();
    if (!text) throw imError('ZEUS_IM_INTERACTION_TEXT_REQUIRED', '该交互需要非空文本输入。', 400);
    if (pending.kind === 'task_create') {
      const attachments = await this.downloadAttachments(connection, update, operationIdentity, 'task');
      const task = await this.options.operations.createTask({ projectId: connection.projectId, title: text, attachments, operationIdentity });
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'task_list', targetId: connection.projectId, now: this.nowIso() });
      this.pendingTextActions.delete(endpoint.id);
      const view = this.taskDetailView(connection, endpoint, task, pending.page, this.text('任务已创建。', 'Task created.'), pending.filter);
      await this.sendTracked(connection, update.chatId, view.text, `${operationIdentity}:task-created`, { inlineKeyboard: view.inlineKeyboard });
      return;
    }
    if (pending.kind === 'task_edit') {
      const task = this.options.operations.getTask(pending.taskId);
      if (!task || task.projectId !== connection.projectId || interactionRevision(task.updatedAt) !== pending.expectedRevision) {
        this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'task', targetId: pending.taskId, now: this.nowIso() });
        this.pendingTextActions.delete(endpoint.id);
        throw imError('ZEUS_IM_TASK_STALE', '任务已发生变化，本次编辑未提交。请重新打开任务后再试。', 409);
      }
      const attachments = await this.downloadAttachments(connection, update, operationIdentity, 'task');
      const updated = await this.options.operations.updateTask({ task, field: pending.field, value: text, attachments, operationIdentity });
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'task', targetId: task.id, now: this.nowIso() });
      this.pendingTextActions.delete(endpoint.id);
      const view = this.taskDetailView(connection, endpoint, updated, pending.page, this.text(`${pending.field === 'title' ? '标题' : '描述'}已更新。`, `${pending.field === 'title' ? 'Title' : 'Description'} updated.`), pending.filter);
      await this.sendTracked(connection, update.chatId, view.text, `${operationIdentity}:task-updated`, { inlineKeyboard: view.inlineKeyboard });
      return;
    }
    if (pending.kind === 'plan_refinement') {
      const plan = this.options.operations.getPlan({ projectId: connection.projectId, conversationId: pending.conversationId, requestId: pending.requestId });
      if (!plan || plan.status !== 'pending') throw imError('ZEUS_IM_PLAN_STALE', '计划实施请求已过期或已处理。', 409);
      await this.options.operations.respondToPlan({ projectId: connection.projectId, conversationId: pending.conversationId, requestId: pending.requestId, action: 'refine', feedback: text, operationIdentity });
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'plan_action', targetId: pending.requestId, now: this.nowIso() });
      this.pendingTextActions.delete(endpoint.id);
      await this.sendTracked(connection, update.chatId, this.text('修改意见已发送。', 'Requested changes sent.'), `${operationIdentity}:plan-refine`);
      return;
    }
    const request = this.options.operations.getPendingRequest({ projectId: connection.projectId, conversationId: pending.conversationId, requestId: pending.requestId });
    if (!request || request.status !== 'pending' || request.requestKind !== 'request_user_input' || request.containsSecret) throw imError('ZEUS_IM_REQUEST_STALE', '输入请求已过期、已处理或不能通过 Telegram 回答。', 409);
    const parsed = parseCanonicalRequestUserInputQuestions(parseJsonRecord(request.payloadJson));
    if (!parsed.ok) throw imError('ZEUS_IM_REQUEST_INVALID', '输入请求结构已变化，请回到桌面端处理。', 409);
    const question = parsed.questions.find((candidate) => candidate.id === pending.questionId);
    if (!question || question.isSecret) throw imError('ZEUS_IM_REQUEST_STALE', '输入问题已变化或包含敏感信息。', 409);
    const draftKey = interactionDraftKey(connection.id, endpoint.id, request.id);
    const draft = this.interactionDrafts.get(draftKey) ?? { requestId: request.id, answers: {} };
    draft.answers[question.id] = [text];
    this.interactionDrafts.set(draftKey, draft);
    this.pendingTextActions.delete(endpoint.id);
    this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() });
    const nextIndex = parsed.questions.findIndex((candidate) => !draft.answers[candidate.id]?.length);
    if (nextIndex < 0) await this.submitRequestUserInput(connection, endpoint, request, draft);
    else await this.sendRequestQuestion(connection, endpoint, request, parsed.questions, nextIndex, draft, interactionRevision(request.createdAt));
  }

  private async startConversation(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, content: string, update: TelegramUpdate, preset: ImTelegramPresetSnapshot, operationIdentity: string): Promise<void> {
    const project = this.options.projects.getById(connection.projectId);
    if (!project) throw imError('ZEUS_IM_PROJECT_NOT_FOUND', '绑定项目已经不存在。', 409);
    const attachments = await this.downloadAttachments(connection, update, operationIdentity);
    const result = await this.options.operations.createProjectConversation({ project, content: applyPresetPrompt(preset, content), attachments, preset, operationIdentity });
    this.options.repository.setBinding({ connectionId: connection.id, endpointId: endpoint.id, conversationId: result.conversationId, now: this.nowIso() });
    await this.sendTracked(connection, update.chatId, this.text('AI 将在新对话中处理你的消息，结果会发送到这里。', 'The AI will process your message in a new conversation and send the result here.'), `${operationIdentity}:accepted`);
  }

  private async continueConversation(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, content: string, update: TelegramUpdate, operationIdentity: string, delivery: 'queue' | 'steer_now'): Promise<void> {
    const binding = this.requireBinding(connection, endpoint);
    const conversation = this.options.operations.listConversations(connection.projectId).find((item) => item.id === binding.conversationId);
    if (!conversation || conversation.projectId !== connection.projectId || conversation.archived) {
      this.options.repository.clearBinding(connection.id, endpoint.id);
      throw imError('ZEUS_IM_CONVERSATION_UNAVAILABLE', '当前绑定会话已不可用；已清除绑定，请重新发送消息创建会话。', 409);
    }
    const attachments = await this.downloadAttachments(connection, update, operationIdentity);
    await this.options.operations.sendConversationMessage({ projectId: connection.projectId, conversationId: conversation.id, content, attachments, delivery, operationIdentity });
    await this.sendTracked(
      connection,
      update.chatId,
      delivery === 'steer_now' ? this.text('已将补充内容发送给正在处理的 AI。', 'Additional instructions sent to the AI working on the current request.') : this.text('消息正在等待处理。', 'The message is waiting to be processed.'),
      `${operationIdentity}:accepted`,
    );
  }

  private async sendConversationList(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, chatId: number, operationIdentity: string): Promise<void> {
    const currentConversationId = this.options.repository.getBinding(connection.id, endpoint.id)?.conversationId;
    const conversations = this.options.operations
      .listConversations(connection.projectId)
      .filter((conversation) => !conversation.archived)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, 8);
    if (conversations.length === 0) {
      await this.sendTracked(connection, chatId, this.text('此项目还没有对话，发送消息即可开始。', 'This project has no conversations yet. Send a message to start one.'), `${operationIdentity}:empty`);
      return;
    }
    const keyboard = conversations.map((conversation) => [
      {
        text: this.text(
          `${conversation.id === currentConversationId ? '当前 · ' : ''}${compactConversationTitle(this.options.language?.() ?? 'zh-CN', conversation.title)}${conversation.taskId ? ' · 任务' : ' · 项目'}`,
          `${conversation.id === currentConversationId ? 'Current · ' : ''}${compactConversationTitle(this.options.language?.() ?? 'zh-CN', conversation.title)}${conversation.taskId ? ' · Task' : ' · Project'}`,
        ).slice(0, 64),
        callbackData: this.createCapability(connection, endpoint, 'conversation.switch', 'conversation', conversation.id, null),
      },
    ]);
    await this.sendTracked(connection, chatId, this.text('选择要继续的对话：', 'Select a conversation to continue:'), `${operationIdentity}:list`, { inlineKeyboard: keyboard });
  }

  private startView(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, notice?: string): ImTaskMessageView {
    const projectName = this.options.projects.getById(connection.projectId)?.name ?? connection.projectId;
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    const conversation = binding ? this.options.operations.listConversations(connection.projectId).find((candidate) => candidate.id === binding.conversationId && !candidate.archived) : undefined;
    const currentTask = conversation?.taskId ? this.options.operations.getTask(conversation.taskId) : undefined;
    return {
      text: [
        ...(notice ? [`✓ ${notice}`, ''] : []),
        this.text('Zeus 已连接', 'Zeus connected'),
        this.text(`项目：${projectName}`, `Project: ${projectName}`),
        this.text(`当前对话：${conversation?.title ?? '尚未开始'}`, `Current conversation: ${conversation?.title ?? 'Not started'}`),
        ...(currentTask ? [this.text(`当前任务：${currentTask.taskCode} · ${currentTask.title}`, `Current task: ${currentTask.taskCode} · ${currentTask.title}`)] : []),
        '',
        conversation ? this.text('发送消息即可继续当前对话。', 'Send a message to continue this conversation.') : this.text('发送消息即可开始新对话。', 'Send a message to start a new conversation.'),
        this.text('也可以通过下方按钮查看任务或对话。', 'You can also use the buttons below to open tasks or conversations.'),
        this.text('按钮在 10 分钟内有效。', 'Buttons are valid for 10 minutes.'),
      ].join('\n'),
      inlineKeyboard: [
        [
          { text: this.text('任务列表', 'Task list'), callbackData: this.createCapability(connection, endpoint, 'home.tasks', 'project', connection.projectId, null) },
          { text: this.text('新建任务', 'New task'), callbackData: this.createCapability(connection, endpoint, `task.create.1.${encodeTaskListFilter(defaultImTaskListFilter)}`, 'task_list', connection.projectId, null) },
        ],
        [
          { text: this.text('对话列表', 'Conversations'), callbackData: this.createCapability(connection, endpoint, 'home.conversations', 'project', connection.projectId, null) },
          { text: this.text('新建对话', 'New conversation'), callbackData: this.createCapability(connection, endpoint, 'home.new_conversation', 'project', connection.projectId, null) },
        ],
      ],
    };
  }

  private async handleCallback(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, update: TelegramUpdate, operationIdentity: string): Promise<void> {
    const raw = update.callbackData ?? '';
    const token = raw.startsWith('zi|') ? raw.slice(3) : '';
    if (!token) throw imError('ZEUS_IM_CALLBACK_INVALID', '交互按钮无效。', 400);
    const capability = this.options.repository.consumeActionCapability(hashSecret(token), { connectionId: connection.id, endpointId: endpoint.id, now: this.nowIso() });
    if (!capability) throw imError('ZEUS_IM_CALLBACK_EXPIRED', '该按钮已过期、已使用或不属于当前用户。', 409);
    if (capability.targetKind === 'project' && capability.targetId === connection.projectId) {
      if (capability.actionKind === 'home.tasks') {
        const view = this.taskListView(connection, endpoint, 1);
        await this.answerCallback(update, this.text('已打开任务列表', 'Task list opened'));
        await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:home-tasks`);
        return;
      }
      if (capability.actionKind === 'home.conversations') {
        await this.answerCallback(update, this.text('已打开对话列表', 'Conversation list opened'));
        await this.sendConversationList(connection, endpoint, update.chatId, `${operationIdentity}:home-conversations`);
        return;
      }
      if (capability.actionKind === 'home.new_conversation') {
        this.options.repository.clearBinding(connection.id, endpoint.id);
        await this.answerCallback(update, this.text('已切换到新对话', 'Switched to a new conversation'));
        await this.sendTracked(connection, update.chatId, this.text('已切换到新对话，请发送消息。', 'Switched to a new conversation. Send a message to begin.'), `${operationIdentity}:home-new-conversation`);
        return;
      }
    }
    const taskAction = parseTaskCapabilityAction(capability.actionKind);
    if (taskAction) {
      await this.handleTaskCallback(connection, endpoint, update, operationIdentity, capability, taskAction);
      return;
    }
    if (capability.actionKind === 'conversation.switch' && capability.targetKind === 'conversation') {
      const conversation = this.options.operations.listConversations(connection.projectId).find((item) => item.id === capability.targetId);
      if (!conversation || conversation.projectId !== connection.projectId || conversation.archived) throw imError('ZEUS_IM_CONVERSATION_UNAVAILABLE', '目标会话已不可用。', 409);
      if (this.options.repository.getDeliveryCursor(connection.id, conversation.id) === 0) {
        const latestSequence = this.options.operations.latestConversationOutputSequence({ projectId: connection.projectId, conversationId: conversation.id });
        if (latestSequence) this.options.repository.setDeliveryCursor(connection.id, conversation.id, latestSequence, this.nowIso());
      }
      this.options.repository.setBinding({ connectionId: connection.id, endpointId: endpoint.id, conversationId: conversation.id, taskId: conversation.taskId, now: this.nowIso() });
      await this.sender?.answerCallbackQuery?.(update.callbackQueryId ?? '', { text: this.text('已切换对话', 'Conversation switched') });
      await this.sendTracked(connection, update.chatId, this.text(`已切换到“${conversation.title}”。`, `Switched to “${conversation.title}”.`), `${operationIdentity}:switched`);
      return;
    }
    if (capability.targetKind === 'server_request') {
      const binding = this.requireBinding(connection, endpoint);
      const request = this.options.operations.getPendingRequest({ projectId: connection.projectId, conversationId: binding.conversationId, requestId: capability.targetId });
      if (!request || request.status !== 'pending' || interactionRevision(request.createdAt) !== capability.expectedRevision) throw imError('ZEUS_IM_REQUEST_STALE', '请求已过期、已处理或 revision 已变化。', 409);
      if (capability.actionKind === 'approval.accept' || capability.actionKind === 'approval.decline') {
        if (!connection.remoteApprovalEnabled) throw imError('ZEUS_IM_REMOTE_APPROVAL_DISABLED', '远程审批已经关闭。', 403);
        const decision = capability.actionKind === 'approval.accept' ? 'accept' : 'decline';
        const payload = parseJsonRecord(request.payloadJson);
        if (decision === 'accept' && request.requestKind !== 'command' && request.requestKind !== 'file') throw imError('ZEUS_IM_APPROVAL_FAIL_CLOSED', '该类型请求只能在 Telegram 拒绝，批准请回桌面端。', 403);
        if (decision === 'accept' && !approvalDecisionAdvertised(payload, 'accept')) throw imError('ZEUS_IM_APPROVAL_NOT_ADVERTISED', 'Provider 未声明可用的一次性批准能力。', 409);
        const response =
          request.requestKind === 'permissions'
            ? { type: 'permissions', permissions: {}, scope: 'turn' }
            : request.requestKind === 'mcp'
              ? { type: 'MCP', action: 'decline', content: null, _meta: null }
              : { type: request.requestKind, decision };
        await this.options.operations.respondToRequest({ projectId: connection.projectId, conversationId: request.conversationId, requestId: request.id, response, operationIdentity });
        this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() });
        await this.answerCallback(update, decision === 'accept' ? this.text('已允许', 'Approved') : this.text('已拒绝', 'Declined'));
        await this.sendTracked(connection, update.chatId, decision === 'accept' ? this.text('已允许这次操作。', 'This action is approved once.') : this.text('已拒绝这次操作。', 'This action was declined.'), `${operationIdentity}:approval`);
        return;
      }
      const action = parseRuiCapabilityAction(capability.actionKind);
      if (action) {
        if (request.requestKind !== 'request_user_input' || request.containsSecret) throw imError('ZEUS_IM_REQUEST_STALE', '该输入请求不能通过 Telegram 回答。', 409);
        const parsed = parseCanonicalRequestUserInputQuestions(parseJsonRecord(request.payloadJson));
        if (!parsed.ok) throw imError('ZEUS_IM_REQUEST_INVALID', '输入请求结构已变化，请回到桌面端处理。', 409);
        const question = parsed.questions[action.questionIndex];
        if (!question || question.isSecret) throw imError('ZEUS_IM_REQUEST_STALE', '目标问题已变化或包含敏感信息。', 409);
        const draftKey = interactionDraftKey(connection.id, endpoint.id, request.id);
        const draft = this.interactionDrafts.get(draftKey) ?? { requestId: request.id, answers: {} };
        this.interactionDrafts.set(draftKey, draft);
        if (action.kind === 'other') {
          this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() });
          this.createCapability(connection, endpoint, `rui.await_text.${action.questionIndex}`, 'server_request', request.id, interactionRevision(request.createdAt));
          this.pendingTextActions.set(endpoint.id, { kind: 'request_user_input', conversationId: request.conversationId, requestId: request.id, questionId: question.id, customOther: true });
          await this.answerCallback(update, this.text('请发送你的答案', 'Send your answer'));
          await this.sendTracked(connection, update.chatId, this.text(`请直接回复“${question.header}”的答案。`, `Reply with your answer to “${question.header}”.`), `${operationIdentity}:other`);
          return;
        }
        if (action.kind === 'option') {
          const option = question.options?.[action.optionIndex];
          if (!option) throw imError('ZEUS_IM_REQUEST_STALE', '目标选项已变化。', 409);
          if (question.multiple) {
            const selected = new Set(draft.answers[question.id] ?? []);
            if (selected.has(option.label)) selected.delete(option.label);
            else selected.add(option.label);
            draft.answers[question.id] = [...selected];
            this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() });
            await this.answerCallback(update, selected.has(option.label) ? this.text('已选择', 'Selected') : this.text('已取消', 'Cancelled'));
            await this.sendRequestQuestion(connection, endpoint, request, parsed.questions, action.questionIndex, draft, interactionRevision(request.createdAt));
            return;
          }
          draft.answers[question.id] = [option.label];
        }
        if (action.kind === 'done' && !draft.answers[question.id]?.length) throw imError('ZEUS_IM_ANSWER_REQUIRED', '请至少选择一项后再完成本题。', 400);
        this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'server_request', targetId: request.id, now: this.nowIso() });
        const nextIndex = parsed.questions.findIndex((candidate) => !draft.answers[candidate.id]?.length);
        await this.answerCallback(update, this.text('已记录', 'Recorded'));
        if (nextIndex < 0) await this.submitRequestUserInput(connection, endpoint, request, draft);
        else await this.sendRequestQuestion(connection, endpoint, request, parsed.questions, nextIndex, draft, interactionRevision(request.createdAt));
        return;
      }
    }
    if (capability.targetKind === 'plan_action') {
      const binding = this.requireBinding(connection, endpoint);
      const plan = this.options.operations.getPlan({ projectId: connection.projectId, conversationId: binding.conversationId, requestId: capability.targetId });
      if (!plan || plan.status !== 'pending' || interactionRevision(plan.updatedAt) !== capability.expectedRevision) throw imError('ZEUS_IM_PLAN_STALE', '计划实施请求已过期、已处理或 revision 已变化。', 409);
      if (capability.actionKind === 'plan.refine') {
        this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'plan_action', targetId: plan.id, now: this.nowIso() });
        this.createCapability(connection, endpoint, 'plan.await_refinement', 'plan_action', plan.id, interactionRevision(plan.updatedAt));
        this.pendingTextActions.set(endpoint.id, { kind: 'plan_refinement', conversationId: plan.conversationId, requestId: plan.id });
        await this.answerCallback(update, this.text('请发送修改意见', 'Send your requested changes'));
        await this.sendTracked(connection, update.chatId, this.text('请直接回复要修改的内容。', 'Reply with the changes you would like.'), `${operationIdentity}:plan-refine-prompt`);
        return;
      }
      const action = capability.actionKind === 'plan.implement' ? 'implement' : capability.actionKind === 'plan.dismiss' ? 'dismiss' : null;
      if (!action) throw imError('ZEUS_IM_CALLBACK_UNSUPPORTED', '该计划交互已不再受支持。', 409);
      await this.options.operations.respondToPlan({ projectId: connection.projectId, conversationId: plan.conversationId, requestId: plan.id, action, operationIdentity });
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'plan_action', targetId: plan.id, now: this.nowIso() });
      await this.answerCallback(update, action === 'implement' ? this.text('已选择实施', 'Implementation selected') : this.text('已选择暂不实施', 'Implementation deferred'));
      await this.sendTracked(
        connection,
        update.chatId,
        action === 'implement' ? this.text('正在按计划开始工作。', 'Starting work according to the plan.') : this.text('暂不实施此计划。', 'This plan will not be implemented yet.'),
        `${operationIdentity}:plan`,
      );
      return;
    }
    throw imError('ZEUS_IM_CALLBACK_UNSUPPORTED', '该交互已不再受支持。', 409);
  }

  private async handleTaskCallback(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, update: TelegramUpdate, operationIdentity: string, capability: ImActionCapabilityRecord, action: ImTaskCapabilityAction): Promise<void> {
    if (action.kind === 'create') {
      if (capability.targetKind !== 'task_list' || capability.targetId !== connection.projectId) throw imError('ZEUS_IM_CALLBACK_UNSUPPORTED', '新建任务按钮与当前项目不匹配。', 409);
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'task_list', targetId: connection.projectId, now: this.nowIso() });
      this.createCapability(connection, endpoint, `task.await_create.${action.page}.${encodeTaskListFilter(action.filter)}`, 'task_list', connection.projectId, null);
      this.pendingTextActions.set(endpoint.id, { kind: 'task_create', page: action.page, filter: action.filter });
      const view = this.taskCreatePromptView(connection, endpoint, action.page, action.filter);
      await this.answerCallback(update, this.text('请发送任务标题', 'Send the task title'));
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-create-prompt`);
      return;
    }
    if (action.kind === 'list') {
      if (capability.targetKind !== 'task_list' || capability.targetId !== connection.projectId) throw imError('ZEUS_IM_CALLBACK_UNSUPPORTED', '任务列表按钮与当前项目不匹配。', 409);
      this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'task_list', targetId: connection.projectId, now: this.nowIso() });
      const pending = this.pendingTextActions.get(endpoint.id);
      if (pending?.kind === 'task_edit') {
        this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'task', targetId: pending.taskId, now: this.nowIso() });
        this.pendingTextActions.delete(endpoint.id);
      } else if (pending?.kind === 'task_create') {
        this.pendingTextActions.delete(endpoint.id);
      }
      const view = this.taskListView(connection, endpoint, action.page, action.filter);
      await this.answerCallback(update, this.text('任务列表已更新', 'Task list updated'));
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-list`);
      return;
    }
    if (capability.targetKind !== 'task') throw imError('ZEUS_IM_CALLBACK_UNSUPPORTED', '任务按钮目标无效。', 409);
    const task = this.options.operations.getTask(capability.targetId);
    if (!task || task.projectId !== connection.projectId) throw imError('ZEUS_IM_TASK_NOT_FOUND', '该任务已不存在或不属于绑定项目。', 404);
    this.options.repository.consumeCapabilitiesForTarget({ connectionId: connection.id, endpointId: endpoint.id, targetKind: 'task', targetId: task.id, now: this.nowIso() });
    const pending = this.pendingTextActions.get(endpoint.id);
    if (pending?.kind === 'task_edit' && pending.taskId === task.id) this.pendingTextActions.delete(endpoint.id);
    if (capability.expectedRevision === null || interactionRevision(task.updatedAt) !== capability.expectedRevision) {
      const view = this.taskDetailView(
        connection,
        endpoint,
        task,
        action.page,
        this.text('任务已被更新，本次操作未执行。请查看最新信息后重新选择。', 'The task changed, so this action was not performed. Review the latest information and choose again.'),
        action.filter,
      );
      await this.answerCallback(update, this.text('任务已更新，请重新选择', 'Task updated; choose again'));
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-stale`);
      return;
    }
    if (action.kind === 'view') {
      const view = this.taskDetailView(connection, endpoint, task, action.page, undefined, action.filter);
      await this.answerCallback(update, this.text('已打开任务', 'Task opened'));
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-detail`);
      return;
    }
    if (action.kind === 'status_menu') {
      const view = this.taskStatusMenuView(connection, endpoint, task, action.page, action.filter);
      await this.answerCallback(update, this.text('请选择任务状态', 'Select a task status'));
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-status-menu`);
      return;
    }
    if (action.kind === 'edit') {
      const expectedRevision = interactionRevision(task.updatedAt);
      this.createCapability(connection, endpoint, `task.await_edit.${action.field}.${action.page}.${encodeTaskListFilter(action.filter)}`, 'task', task.id, expectedRevision);
      this.pendingTextActions.set(endpoint.id, { kind: 'task_edit', taskId: task.id, field: action.field, page: action.page, filter: action.filter, expectedRevision });
      const view = this.taskEditPromptView(connection, endpoint, task, action.field, action.page, action.filter);
      await this.answerCallback(update, action.field === 'title' ? this.text('请发送新标题', 'Send the new title') : this.text('请发送新描述', 'Send the new description'));
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-edit-prompt`);
      return;
    }
    if (action.kind === 'status') {
      const status = this.options.operations.listTaskManagementStatuses(connection.projectId).find((candidate) => candidate.id === action.statusId);
      if (!status || status.terminal) throw imError('ZEUS_IM_TASK_TERMINAL_STATUS_DESKTOP_REQUIRED', '完成或取消任务可能清理会话与工作区，请回到 Zeus 桌面端处理。', 409);
      await this.answerCallback(update, this.text('正在更新任务状态…', 'Updating task status…'));
      const updated = await this.options.operations.updateTaskStatus({ task, managementStatus: status.id, operationIdentity });
      const view = this.taskDetailView(
        connection,
        endpoint,
        updated,
        action.page,
        this.text(`任务状态已更新为${taskManagementStatusLabel(this.options.language?.() ?? 'zh-CN', status)}。`, `Task status updated to ${taskManagementStatusLabel(this.options.language?.() ?? 'zh-CN', status)}.`),
        action.filter,
      );
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-status`);
      return;
    }
    if (action.kind === 'confirm_cancel') {
      const view = this.taskCancelConfirmationView(connection, endpoint, task, action.page, action.filter);
      await this.answerCallback(update, this.text('请确认取消任务', 'Confirm task cancellation'));
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-cancel-confirm`);
      return;
    }
    if (action.kind === 'push_menu') {
      const view = this.taskPushTargetView(connection, endpoint, task, action.page, action.filter);
      await this.answerCallback(update, this.text('请选择任务对话', 'Select a task conversation'));
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-push-menu`);
      return;
    }
    if (action.kind === 'push_new') {
      await this.answerCallback(update, this.text('正在创建对话并发送任务…', 'Creating a conversation and sending the task…'));
      const preset = this.resolvePreset(connection.projectId, connection.agentPreset, connection.id);
      const updated = await this.pushTaskToNewConversation(connection, endpoint, task, preset, operationIdentity);
      const view = this.taskDetailView(connection, endpoint, updated, action.page, this.text('已发送到新对话，后续消息将在这个对话中继续。', 'Sent to a new conversation. Future messages will continue there.'), action.filter);
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-pushed`);
      return;
    }
    if (action.kind === 'push_current') {
      await this.answerCallback(update, this.text('正在将任务发送到当前对话…', 'Sending the task to the current conversation…'));
      const updated = await this.pushTaskToCurrentConversation(connection, endpoint, task, operationIdentity);
      const view = this.taskDetailView(connection, endpoint, updated, action.page, this.text('已将任务发送到当前对话。', 'Task sent to the current conversation.'), action.filter);
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-pushed-current`);
      return;
    }
    if (action.kind === 'push_existing') {
      await this.answerCallback(update, this.text('正在将任务发送到所选对话…', 'Sending the task to the selected conversation…'));
      const updated = await this.pushTaskToExistingConversation(connection, endpoint, task, action.conversationId, operationIdentity);
      const view = this.taskDetailView(connection, endpoint, updated, action.page, this.text('已发送到所选对话，后续消息将在这个对话中继续。', 'Sent to the selected conversation. Future messages will continue there.'), action.filter);
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-pushed-existing`);
      return;
    }
    if (action.kind === 'control') {
      await this.answerCallback(update, taskControlProgressText(this.options.language?.() ?? 'zh-CN', action.action));
      const updated = await this.options.operations.controlTask({ task, action: action.action, operationIdentity });
      const view = this.taskDetailView(
        connection,
        endpoint,
        updated,
        action.page,
        this.text(`运行状态已更新为${formatTaskRuntimeStatus(this.options.language?.() ?? 'zh-CN', updated.status)}。`, `Run status updated to ${formatTaskRuntimeStatus(this.options.language?.() ?? 'zh-CN', updated.status)}.`),
        action.filter,
      );
      await this.replaceTaskMessage(connection, update, view, `${operationIdentity}:task-control`);
      return;
    }
    throw imError('ZEUS_IM_CALLBACK_UNSUPPORTED', '该任务交互已不再受支持。', 409);
  }

  private taskListView(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, requestedPage: number, requestedFilter: ImTaskListFilter = defaultImTaskListFilter): ImTaskMessageView {
    const statuses = this.options.operations.listTaskManagementStatuses(connection.projectId);
    const filter = requestedFilter.kind === 'status' && !statuses.some((status) => status.id === requestedFilter.statusId) ? defaultImTaskListFilter : requestedFilter;
    const terminalStatusIds = new Set(statuses.filter((status) => status.terminal).map((status) => status.id));
    const tasks = this.options.operations
      .listTasks(connection.projectId)
      .filter((task) => filter.kind === 'all' || (filter.kind === 'unfinished' ? !terminalStatusIds.has(task.managementStatus) : task.managementStatus === filter.statusId))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.createdAt.localeCompare(left.createdAt));
    const totalPages = Math.max(1, Math.ceil(tasks.length / telegramTaskPageSize));
    const page = Math.min(Math.max(1, requestedPage), totalPages);
    const pageTasks = tasks.slice((page - 1) * telegramTaskPageSize, page * telegramTaskPageSize);
    const filterToken = encodeTaskListFilter(filter);
    const filterOptions: ImTaskListFilter[] = [{ kind: 'all' }, defaultImTaskListFilter, ...statuses.map((status) => ({ kind: 'status' as const, statusId: status.id }))];
    const inlineKeyboard: ImTaskMessageView['inlineKeyboard'] = [];
    const filterButtons = filterOptions.map((option) => ({
      text: `${sameTaskListFilter(option, filter) ? '✓ ' : ''}${taskListFilterLabel(this.options.language?.() ?? 'zh-CN', option, statuses)}`.slice(0, 64),
      callbackData: this.createCapability(connection, endpoint, `task.list.1.${encodeTaskListFilter(option)}`, 'task_list', connection.projectId, null),
    }));
    for (let index = 0; index < filterButtons.length; index += 3) inlineKeyboard.push(filterButtons.slice(index, index + 3));
    inlineKeyboard.push(
      ...pageTasks.map((task) => [
        {
          text: taskButtonLabel(task, this.taskStatusLabel(connection.projectId, task.managementStatus)),
          callbackData: this.createCapability(connection, endpoint, `task.view.${page}.${filterToken}`, 'task', task.id, interactionRevision(task.updatedAt)),
        },
      ]),
    );
    const navigation: Array<{ text: string; callbackData: string }> = [];
    if (page > 1) navigation.push({ text: this.text('‹ 上一页', '‹ Previous'), callbackData: this.createCapability(connection, endpoint, `task.list.${page - 1}.${filterToken}`, 'task_list', connection.projectId, null) });
    navigation.push({ text: `${page}/${totalPages}`, callbackData: this.createCapability(connection, endpoint, `task.list.${page}.${filterToken}`, 'task_list', connection.projectId, null) });
    if (page < totalPages) navigation.push({ text: this.text('下一页 ›', 'Next ›'), callbackData: this.createCapability(connection, endpoint, `task.list.${page + 1}.${filterToken}`, 'task_list', connection.projectId, null) });
    inlineKeyboard.push(navigation);
    inlineKeyboard.push([{ text: this.text('新建任务', 'New task'), callbackData: this.createCapability(connection, endpoint, `task.create.1.${encodeTaskListFilter(defaultImTaskListFilter)}`, 'task_list', connection.projectId, null) }]);
    return {
      text: [
        this.text(`任务列表 · ${taskListFilterLabel(this.options.language?.() ?? 'zh-CN', filter, statuses)}`, `Tasks · ${taskListFilterLabel(this.options.language?.() ?? 'zh-CN', filter, statuses)}`),
        this.text(`共 ${tasks.length} 项 · 第 ${page}/${totalPages} 页`, `${tasks.length} tasks · Page ${page}/${totalPages}`),
        '',
        pageTasks.length === 0
          ? this.text('当前筛选没有任务，可切换状态或新建任务。', 'No tasks match this filter. Change the status filter or create a task.')
          : this.text('点击任务查看详情，最近更新的任务排在前面。', 'Select a task to view details. Recently updated tasks appear first.'),
      ].join('\n'),
      inlineKeyboard,
    };
  }

  private taskDetailView(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, task: ZeusTaskRecord, page: number, notice?: string, filter: ImTaskListFilter = defaultImTaskListFilter): ImTaskMessageView {
    const expectedRevision = interactionRevision(task.updatedAt);
    const conversationChoiceRequired = this.options.operations.taskRuntimeConversationChoiceRequired(task);
    const filterToken = encodeTaskListFilter(filter);
    const inlineKeyboard: ImTaskMessageView['inlineKeyboard'] = [];
    inlineKeyboard.push([{ text: this.text('处理此任务', 'Work on this task'), callbackData: this.createCapability(connection, endpoint, `task.push_menu.${page}.${filterToken}`, 'task', task.id, expectedRevision) }]);
    const runtimeRow: Array<{ text: string; callbackData: string }> = [];
    if ((task.status === 'draft' || task.status === 'ready' || task.status === 'failed') && !conversationChoiceRequired) {
      runtimeRow.push({ text: this.text('启动任务', 'Start task'), callbackData: this.createCapability(connection, endpoint, `task.control.run.${page}.${filterToken}`, 'task', task.id, expectedRevision) });
    } else if (task.status === 'running') {
      runtimeRow.push({ text: this.text('暂停任务', 'Pause task'), callbackData: this.createCapability(connection, endpoint, `task.control.pause.${page}.${filterToken}`, 'task', task.id, expectedRevision) });
    } else if (task.status === 'paused' && !conversationChoiceRequired) {
      runtimeRow.push({ text: this.text('继续任务', 'Continue task'), callbackData: this.createCapability(connection, endpoint, `task.control.continue.${page}.${filterToken}`, 'task', task.id, expectedRevision) });
    }
    if (task.status !== 'completed' && task.status !== 'cancelled') {
      runtimeRow.push({ text: this.text('取消任务', 'Cancel task'), callbackData: this.createCapability(connection, endpoint, `task.confirm_cancel.${page}.${filterToken}`, 'task', task.id, expectedRevision) });
    }
    if (runtimeRow.length) inlineKeyboard.push(runtimeRow);
    inlineKeyboard.push([
      { text: this.text('编辑标题', 'Edit title'), callbackData: this.createCapability(connection, endpoint, `task.edit.title.${page}.${filterToken}`, 'task', task.id, expectedRevision) },
      { text: this.text('编辑描述', 'Edit description'), callbackData: this.createCapability(connection, endpoint, `task.edit.description.${page}.${filterToken}`, 'task', task.id, expectedRevision) },
    ]);
    inlineKeyboard.push([{ text: this.text('修改任务状态', 'Change task status'), callbackData: this.createCapability(connection, endpoint, `task.status_menu.${page}.${filterToken}`, 'task', task.id, expectedRevision) }]);
    inlineKeyboard.push([{ text: this.text('‹ 返回任务列表', '‹ Back to tasks'), callbackData: this.createCapability(connection, endpoint, `task.list.${page}.${filterToken}`, 'task_list', connection.projectId, null) }]);
    return {
      text: [
        taskDetail(this.options.language?.() ?? 'zh-CN', task, this.taskStatusLabel(connection.projectId, task.managementStatus), notice),
        ...(conversationChoiceRequired
          ? [
              '',
              this.text(
                '此任务已有 Codex 对话。点击“处理此任务”可新建或继续任务对话。若要启动其他运行工具，请在 Zeus 桌面端操作。',
                'This task has a Codex conversation. Select Work on this task to start or continue a task conversation. To start other tools, use the Zeus desktop app.',
              ),
            ]
          : []),
        '',
        this.text('使用下方按钮操作，按钮在 10 分钟内有效。', 'Use the buttons below. They are valid for 10 minutes.'),
      ].join('\n'),
      inlineKeyboard,
    };
  }

  private taskCreatePromptView(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, page: number, filter: ImTaskListFilter = defaultImTaskListFilter): ImTaskMessageView {
    return {
      text: [
        this.text('新建任务', 'New task'),
        '',
        this.text('请发送任务标题，也可以附带文件。', 'Send the task title. You can attach files to your message.'),
        this.text('发送其他命令会取消新建任务；请在 10 分钟内填写。', 'Sending another command cancels task creation. Enter the title within 10 minutes.'),
      ].join('\n'),
      inlineKeyboard: [[{ text: this.text('取消新建', 'Cancel creation'), callbackData: this.createCapability(connection, endpoint, `task.list.${page}.${encodeTaskListFilter(filter)}`, 'task_list', connection.projectId, null) }]],
    };
  }

  private taskPushTargetView(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, task: ZeusTaskRecord, page: number, filter: ImTaskListFilter = defaultImTaskListFilter): ImTaskMessageView {
    const expectedRevision = interactionRevision(task.updatedAt);
    const filterToken = encodeTaskListFilter(filter);
    const current = this.currentConversation(connection, endpoint);
    const conversations = this.options.operations
      .listConversations(connection.projectId)
      .filter((conversation) => !conversation.archived && conversation.projectId === connection.projectId && conversation.taskId === task.id)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, 8);
    const inlineKeyboard: ImTaskMessageView['inlineKeyboard'] = [
      [{ text: this.text('新建任务对话', 'New task conversation'), callbackData: this.createCapability(connection, endpoint, `task.push_new.${page}.${filterToken}`, 'task', task.id, expectedRevision) }],
      ...conversations.map((conversation) => [
        {
          text: this.text(
            `${current?.id === conversation.id ? '当前 · ' : '继续 · '}${compactConversationTitle(this.options.language?.() ?? 'zh-CN', conversation.title)}`,
            `${current?.id === conversation.id ? 'Current · ' : 'Continue · '}${compactConversationTitle(this.options.language?.() ?? 'zh-CN', conversation.title)}`,
          ).slice(0, 64),
          callbackData: this.createCapability(connection, endpoint, `task.push_existing.${page}.${encodeCapabilityValue(conversation.id)}.${filterToken}`, 'task', task.id, expectedRevision),
        },
      ]),
      [{ text: this.text('‹ 返回任务详情', '‹ Back to task details'), callbackData: this.createCapability(connection, endpoint, `task.view.${page}.${filterToken}`, 'task', task.id, expectedRevision) }],
    ];
    return {
      text: [
        this.text(`${task.taskCode} · 处理此任务`, `${task.taskCode} · Work on this task`),
        '',
        this.text('请选择把任务发送到哪里：', 'Choose where to send the task:'),
        this.text('- 新建任务对话：使用当前智能体配置开始新的对话。', '- New task conversation: start a separate conversation with the current agent settings.'),
        this.text('- 继续历史任务对话：从此任务已有的对话中选择。', '- Continue a task conversation: choose an existing conversation for this task.'),
        ...(conversations.length === 0 ? ['', this.text('此任务没有可继续的历史对话。', 'This task has no past conversations available to continue.')] : []),
      ].join('\n'),
      inlineKeyboard,
    };
  }

  private taskStatusMenuView(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, task: ZeusTaskRecord, page: number, filter: ImTaskListFilter = defaultImTaskListFilter): ImTaskMessageView {
    const expectedRevision = interactionRevision(task.updatedAt);
    const filterToken = encodeTaskListFilter(filter);
    const statuses = this.options.operations.listTaskManagementStatuses(connection.projectId);
    const selectable = statuses.filter((status) => !status.terminal);
    const buttons = selectable.map((status) => ({
      text: `${status.id === task.managementStatus ? '✓ ' : ''}${taskManagementStatusLabel(this.options.language?.() ?? 'zh-CN', status)}`.slice(0, 64),
      callbackData: this.createCapability(
        connection,
        endpoint,
        status.id === task.managementStatus ? `task.view.${page}.${filterToken}` : `task.status.${page}.${encodeTaskStatusId(status.id)}.${filterToken}`,
        'task',
        task.id,
        expectedRevision,
      ),
    }));
    const inlineKeyboard: ImTaskMessageView['inlineKeyboard'] = [];
    for (let index = 0; index < buttons.length; index += 2) inlineKeyboard.push(buttons.slice(index, index + 2));
    inlineKeyboard.push([{ text: this.text('‹ 返回任务详情', '‹ Back to task details'), callbackData: this.createCapability(connection, endpoint, `task.view.${page}.${filterToken}`, 'task', task.id, expectedRevision) }]);
    return {
      text: [
        this.text(`${task.taskCode} · 修改任务状态`, `${task.taskCode} · Change task status`),
        this.text(`当前：${this.taskStatusLabel(connection.projectId, task.managementStatus)}`, `Current: ${this.taskStatusLabel(connection.projectId, task.managementStatus)}`),
        '',
        this.text('完成或取消任务可能停止对话并删除工作目录中的修改，请在 Zeus 桌面端确认。', 'Completing or cancelling a task may stop conversations and delete changes in its working folder. Confirm this in the Zeus desktop app.'),
      ].join('\n'),
      inlineKeyboard,
    };
  }

  private taskEditPromptView(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, task: ZeusTaskRecord, field: 'title' | 'description', page: number, filter: ImTaskListFilter = defaultImTaskListFilter): ImTaskMessageView {
    return {
      text: [
        taskDetail(this.options.language?.() ?? 'zh-CN', task, this.taskStatusLabel(connection.projectId, task.managementStatus)),
        '',
        this.text(`请直接发送新的${field === 'title' ? '标题' : '描述'}。`, `Send the new ${field === 'title' ? 'title' : 'description'}.`),
        this.text('发送其他命令会取消编辑；请在 10 分钟内填写。', 'Sending another command cancels this edit. Enter your changes within 10 minutes.'),
      ].join('\n'),
      inlineKeyboard: [[{ text: this.text('取消编辑', 'Cancel edit'), callbackData: this.createCapability(connection, endpoint, `task.view.${page}.${encodeTaskListFilter(filter)}`, 'task', task.id, interactionRevision(task.updatedAt)) }]],
    };
  }

  private taskCancelConfirmationView(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, task: ZeusTaskRecord, page: number, filter: ImTaskListFilter = defaultImTaskListFilter): ImTaskMessageView {
    const expectedRevision = interactionRevision(task.updatedAt);
    const filterToken = encodeTaskListFilter(filter);
    return {
      text: [
        taskDetail(this.options.language?.() ?? 'zh-CN', task, this.taskStatusLabel(connection.projectId, task.managementStatus)),
        '',
        this.text('取消此任务？正在运行的对话会停止，需要你手动恢复才能继续。', 'Cancel this task? Running conversations will stop and must be resumed manually to continue.'),
      ].join('\n'),
      inlineKeyboard: [
        [{ text: this.text('确认取消任务', 'Confirm cancellation'), callbackData: this.createCapability(connection, endpoint, `task.control.cancel.${page}.${filterToken}`, 'task', task.id, expectedRevision) }],
        [{ text: this.text('返回任务详情', 'Back to task details'), callbackData: this.createCapability(connection, endpoint, `task.view.${page}.${filterToken}`, 'task', task.id, expectedRevision) }],
      ],
    };
  }

  private currentConversation(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord): ZeusConversationRecord | undefined {
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    return binding
      ? this.options.operations.listConversations(connection.projectId).find((conversation) => conversation.id === binding.conversationId && conversation.projectId === connection.projectId && !conversation.archived)
      : undefined;
  }

  private taskStatusLabel(projectId: string, statusId: string): string {
    const status = this.options.operations.listTaskManagementStatuses(projectId).find((candidate) => candidate.id === statusId);
    return status ? taskManagementStatusLabel(this.options.language?.() ?? 'zh-CN', status) : formatTaskManagementStatus(this.options.language?.() ?? 'zh-CN', statusId);
  }

  private async replaceTaskMessage(connection: ImConnectionRecord, update: TelegramUpdate, view: ImTaskMessageView, operationIdentity: string): Promise<void> {
    if (update.messageId && this.sender?.editMessage) {
      await this.editTracked(connection, update.chatId, update.messageId, view.text, operationIdentity, { inlineKeyboard: view.inlineKeyboard });
      return;
    }
    await this.sendTracked(connection, update.chatId, view.text, `${operationIdentity}:fallback`, { inlineKeyboard: view.inlineKeyboard });
  }

  private async answerCallback(update: TelegramUpdate, text: string): Promise<void> {
    if (update.callbackQueryId) await this.sender?.answerCallbackQuery?.(update.callbackQueryId, { text });
  }

  private async handleTaskCommand(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, update: TelegramUpdate, command: ImParsedCommand, preset: ImTelegramPresetSnapshot, operationIdentity: string): Promise<void> {
    const args = command.rest.split(/\s+/u).filter(Boolean);
    const action = command.name === 'tasks' ? 'list' : (args.shift() ?? '').toLowerCase();
    if (!action) {
      await this.sendTracked(connection, update.chatId, taskHelpText(this.options.language?.() ?? 'zh-CN'), `${operationIdentity}:task-help`);
      return;
    }
    const tasks = this.options.operations.listTasks(connection.projectId);
    if (action === 'list') {
      const rawPage = args.shift();
      if (args.length > 0) throw imError('ZEUS_IM_TASK_PAGE_INVALID', '用法：/tasks [页码]', 400);
      const page = parseTaskPage(rawPage);
      const view = this.taskListView(connection, endpoint, page);
      await this.sendTracked(connection, update.chatId, view.text, `${operationIdentity}:tasks`, { inlineKeyboard: view.inlineKeyboard });
      return;
    }
    if (action === 'create') {
      const title = args.join(' ').trim();
      if (!title) throw imError('ZEUS_IM_TASK_TITLE_REQUIRED', '用法：/task create <标题>', 400);
      const attachments = await this.downloadAttachments(connection, update, operationIdentity, 'task');
      const task = await this.options.operations.createTask({ projectId: connection.projectId, title, attachments, operationIdentity });
      const view = this.taskDetailView(connection, endpoint, task, 1, this.text('任务已创建。', 'Task created.'));
      await this.sendTracked(connection, update.chatId, view.text, `${operationIdentity}:task-created`, { inlineKeyboard: view.inlineKeyboard });
      return;
    }
    if (!['show', 'detail', 'edit', 'status', 'push-current', 'push', 'run', 'pause', 'continue', 'cancel'].includes(action)) {
      throw imError('ZEUS_IM_TASK_COMMAND_UNSUPPORTED', '不支持该任务命令。发送 /task 查看用法。', 400);
    }
    const taskRef = args.shift();
    const task = tasks.find((candidate) => candidate.id === taskRef || candidate.taskCode.toLowerCase() === taskRef?.toLowerCase());
    if (!task) throw imError('ZEUS_IM_TASK_NOT_FOUND', '未在绑定项目中找到该任务。', 404);
    if (action === 'show' || action === 'detail') {
      const view = this.taskDetailView(connection, endpoint, task, 1);
      await this.sendTracked(connection, update.chatId, view.text, `${operationIdentity}:task-detail`, { inlineKeyboard: view.inlineKeyboard });
      return;
    }
    if (action === 'edit') {
      const field = args.shift();
      if (field !== 'title' && field !== 'description') throw imError('ZEUS_IM_TASK_EDIT_FIELD_INVALID', '用法：/task edit <任务> title|description <内容>', 400);
      const value = args.join(' ').trim();
      if (!value) throw imError('ZEUS_IM_TASK_EDIT_VALUE_REQUIRED', '任务编辑内容不能为空。', 400);
      const attachments = await this.downloadAttachments(connection, update, operationIdentity, 'task');
      const updated = await this.options.operations.updateTask({ task, field, value, attachments, operationIdentity });
      await this.sendTracked(connection, update.chatId, this.text(`已更新 ${updated.taskCode}。`, `Updated ${updated.taskCode}.`), `${operationIdentity}:task-updated`);
      return;
    }
    if (action === 'status') {
      const managementStatus = args.shift();
      if (!managementStatus) throw imError('ZEUS_IM_TASK_STATUS_REQUIRED', '用法：/task status <任务> <项目状态>', 400);
      const updated = await this.options.operations.updateTaskStatus({ task, managementStatus, operationIdentity });
      await this.sendTracked(
        connection,
        update.chatId,
        this.text(`${updated.taskCode} 已更新为${this.taskStatusLabel(connection.projectId, updated.managementStatus)}。`, `${updated.taskCode} updated to ${this.taskStatusLabel(connection.projectId, updated.managementStatus)}.`),
        `${operationIdentity}:task-status`,
      );
      return;
    }
    if (action === 'push-current') {
      const content = args.join(' ').trim() || `请处理任务 ${task.taskCode}：${task.title}`;
      await this.pushTaskToCurrentConversation(connection, endpoint, task, operationIdentity, content);
      await this.sendTracked(connection, update.chatId, this.text(`已把 ${task.taskCode} 发送到当前对话。`, `Sent ${task.taskCode} to the current conversation.`), `${operationIdentity}:task-pushed-current`);
      return;
    }
    if (action === 'push') {
      const content = args.join(' ').trim() || `请处理任务 ${task.taskCode}：${task.title}`;
      await this.pushTaskToNewConversation(connection, endpoint, task, preset, operationIdentity, content);
      await this.sendTracked(
        connection,
        update.chatId,
        this.text(`已把 ${task.taskCode} 发送到新对话，后续消息将在此继续。`, `Sent ${task.taskCode} to a new conversation. Future messages will continue there.`),
        `${operationIdentity}:task-pushed`,
      );
      return;
    }
    if (action === 'run' || action === 'pause' || action === 'continue' || action === 'cancel') {
      const updated = await this.options.operations.controlTask({ task, action, operationIdentity });
      await this.sendTracked(
        connection,
        update.chatId,
        this.text(
          `${updated.taskCode} 运行状态：${formatTaskRuntimeStatus(this.options.language?.() ?? 'zh-CN', updated.status)}`,
          `${updated.taskCode} run status: ${formatTaskRuntimeStatus(this.options.language?.() ?? 'zh-CN', updated.status)}`,
        ),
        `${operationIdentity}:task-control`,
      );
      return;
    }
  }

  private async pushTaskToCurrentConversation(
    connection: ImConnectionRecord,
    endpoint: ImTrustedEndpointRecord,
    task: ZeusTaskRecord,
    operationIdentity: string,
    content = `请处理任务 ${task.taskCode}：${task.title}`,
  ): Promise<ZeusTaskRecord> {
    const conversation = this.currentConversation(connection, endpoint);
    if (!conversation) throw imError('ZEUS_IM_CONVERSATION_UNAVAILABLE', '当前没有可用的绑定会话。请先推送到新会话，或用 /conversations 选择历史会话。', 409);
    if (conversation.taskId !== task.id) {
      throw imError('ZEUS_IM_TASK_CONVERSATION_MISMATCH', '当前会话不属于该任务。请从任务详情选择“处理此任务”，再选择新建或该任务自己的历史会话。', 409);
    }
    return this.pushTaskToExistingConversation(connection, endpoint, task, conversation.id, operationIdentity, content);
  }

  private async pushTaskToExistingConversation(
    connection: ImConnectionRecord,
    endpoint: ImTrustedEndpointRecord,
    task: ZeusTaskRecord,
    conversationId: string,
    operationIdentity: string,
    content = `请处理任务 ${task.taskCode}：${task.title}`,
  ): Promise<ZeusTaskRecord> {
    const conversation = this.options.operations
      .listConversations(connection.projectId)
      .find((candidate) => candidate.id === conversationId && candidate.projectId === connection.projectId && candidate.taskId === task.id && !candidate.archived);
    if (!conversation) throw imError('ZEUS_IM_TASK_CONVERSATION_UNAVAILABLE', '所选会话已不可用或不属于该任务，请重新打开任务后选择。', 409);
    await this.options.operations.sendConversationMessage({
      projectId: connection.projectId,
      conversationId: conversation.id,
      content,
      attachments: this.options.operations.readTaskAttachments(task),
      delivery: 'queue',
      operationIdentity,
    });
    const latestTaskEvent = this.options.operations.readTaskNotifications({ projectId: connection.projectId, taskId: task.id, afterSequence: 0 }).at(-1);
    this.options.repository.setDeliveryCursor(connection.id, `task:${task.id}`, latestTaskEvent?.sequence ?? 0, this.nowIso());
    this.options.repository.setBinding({ connectionId: connection.id, endpointId: endpoint.id, conversationId: conversation.id, taskId: conversation.taskId, now: this.nowIso() });
    return this.options.operations.getTask(task.id) ?? task;
  }

  private async pushTaskToNewConversation(
    connection: ImConnectionRecord,
    endpoint: ImTrustedEndpointRecord,
    task: ZeusTaskRecord,
    preset: ImTelegramPresetSnapshot,
    operationIdentity: string,
    content = `请处理任务 ${task.taskCode}：${task.title}`,
  ): Promise<ZeusTaskRecord> {
    const pushed = await this.options.operations.pushTask({ task, content: applyPresetPrompt(preset, content), preset, operationIdentity });
    const latestTaskEvent = this.options.operations.readTaskNotifications({ projectId: connection.projectId, taskId: task.id, afterSequence: 0 }).at(-1);
    this.options.repository.setDeliveryCursor(connection.id, `task:${task.id}`, latestTaskEvent?.sequence ?? 0, this.nowIso());
    this.options.repository.setBinding({ connectionId: connection.id, endpointId: endpoint.id, conversationId: pushed.conversationId, taskId: task.id, now: this.nowIso() });
    return this.options.operations.getTask(task.id) ?? task;
  }

  private async downloadAttachments(connection: ImConnectionRecord, update: TelegramUpdate, operationIdentity: string, purpose: 'conversation' | 'task' = 'conversation'): Promise<ImDownloadedAttachment[]> {
    const attachments = update.attachments ?? [];
    if (attachments.length > imAttachmentLimits.maximumFilesPerIntent) throw imError('ZEUS_IM_ATTACHMENT_COUNT_EXCEEDED', `单次最多接收 ${imAttachmentLimits.maximumFilesPerIntent} 个附件。`, 413);
    if (attachments.reduce((sum, attachment) => sum + (attachment.fileSize ?? 0), 0) > imAttachmentLimits.maximumIntentBytes) throw imError('ZEUS_IM_ATTACHMENT_TOTAL_EXCEEDED', '单次附件总量不能超过 100 MiB。', 413);
    if (attachments.length === 0) return [];
    const token = await this.readToken(connection.id);
    if (!token) throw imError('ZEUS_IM_TOKEN_MISSING', '连接 Token 已不存在，无法下载附件。', 409);
    const configuredRoot = purpose === 'task' ? this.options.taskAttachmentRoot : this.options.conversationAttachmentRoot;
    if (!configuredRoot) throw imError('ZEUS_IM_ATTACHMENT_ROOT_UNAVAILABLE', 'Zeus 附件授权根不可用，已阻止接收 Telegram 附件。', 503);
    const allowedRoot = resolve(configuredRoot);
    const intentRoot = resolve(allowedRoot, 'im-inbound', connection.id, stableIdentity('intent', operationIdentity));
    if (!isPathInside(intentRoot, allowedRoot)) throw imError('ZEUS_IM_ATTACHMENT_PATH_INVALID', '附件存储路径不在 Zeus 授权根内。', 500);
    await mkdir(intentRoot, { recursive: true });
    const realAllowedRoot = await realpath(allowedRoot);
    const realIntentRoot = await realpath(intentRoot);
    if (!isPathInside(realIntentRoot, realAllowedRoot)) throw imError('ZEUS_IM_ATTACHMENT_PATH_INVALID', '附件目录解析到 Zeus 授权根之外。', 500);
    const downloaded: ImDownloadedAttachment[] = [];
    let total = 0;
    for (let index = 0; index < attachments.length; index += 1) {
      const attachment = attachments[index]!;
      if (attachment.fileSize !== null && attachment.fileSize > imAttachmentLimits.maximumFileBytes) throw imError('ZEUS_IM_ATTACHMENT_TOO_LARGE', '单文件不能超过 20 MiB。', 413);
      const remote = await getTelegramRemoteFile({ token, fileId: attachment.fileId });
      if (remote.fileSize !== null && remote.fileSize > imAttachmentLimits.maximumFileBytes) throw imError('ZEUS_IM_ATTACHMENT_TOO_LARGE', '单文件不能超过 20 MiB。', 413);
      const bytes = await downloadTelegramRemoteFile({ token, filePath: remote.filePath, maximumBytes: imAttachmentLimits.maximumFileBytes });
      total += bytes.byteLength;
      if (total > imAttachmentLimits.maximumIntentBytes) throw imError('ZEUS_IM_ATTACHMENT_TOTAL_EXCEEDED', '单次附件总量不能超过 100 MiB。', 413);
      const rawMime = sniffMime(bytes, attachment);
      const rawName = safeAttachmentName(attachment, index, rawMime);
      const optimized = await optimizeIngestedMediaBuffer({ bytes: Buffer.from(bytes), fileName: rawName, mime: rawMime });
      const finalBytes: Uint8Array = optimized.optimized ? optimized.bytes : bytes;
      const mime = optimized.optimized ? optimized.mime : rawMime;
      // 压缩产物文件名绑定源字节短哈希，保证崩溃恢复遇 EEXIST 时仍区分来源内容而不受编码器微差影响。
      const name = optimized.optimized
        ? (() => {
            const extension = extname(optimized.fileName);
            const stem = extension ? optimized.fileName.slice(0, -extension.length) : optimized.fileName;
            const sourceShortHash = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
            return `${stem}-${sourceShortHash}${extension}`;
          })()
        : rawName;
      const localPath = resolve(realIntentRoot, name);
      if (!isPathInside(localPath, realIntentRoot)) throw imError('ZEUS_IM_ATTACHMENT_PATH_INVALID', '附件文件名未通过路径身份校验。', 400);
      let expectedSize = finalBytes.byteLength;
      try {
        await writeFile(localPath, finalBytes, { flag: 'wx' });
      } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
        const existing = await readFile(localPath);
        if (optimized.optimized) {
          if (existing.byteLength === 0) throw imError('ZEUS_IM_ATTACHMENT_INTEGRITY_FAILED', '恢复中的附件与已下载文件身份不一致。', 409);
          expectedSize = existing.byteLength;
        } else if (!sameBytes(existing, finalBytes)) {
          throw imError('ZEUS_IM_ATTACHMENT_INTEGRITY_FAILED', '恢复中的附件与已下载文件身份不一致。', 409);
        }
      }
      const realFile = await realpath(localPath);
      const fileStat = await stat(realFile);
      if (!isPathInside(realFile, realAllowedRoot) || !fileStat.isFile() || fileStat.size !== expectedSize) throw imError('ZEUS_IM_ATTACHMENT_INTEGRITY_FAILED', '附件未通过真实路径、类型或实际大小校验。', 409);
      downloaded.push({ name, mime, size: expectedSize, localPath: realFile });
    }
    return downloaded;
  }

  private createPairing(connection: ImConnectionRecord): { id: string } {
    this.pairingPlaintext.clear();
    const plaintext = randomBytes(32).toString('base64url');
    const now = this.options.now();
    const pairing = this.options.repository.createPairingSession({ connectionId: connection.id, tokenHash: hashSecret(plaintext), expiresAt: new Date(now.getTime() + pairingLifetimeMs).toISOString(), now: now.toISOString() });
    this.pairingPlaintext.set(pairing.id, plaintext);
    return { id: pairing.id };
  }

  private requirePairingSnapshot(pairingId: string): ImPairingSessionSnapshot {
    const pairing = this.options.repository.getPairingSession(pairingId);
    const plaintext = this.pairingPlaintext.get(pairingId);
    if (!pairing || !plaintext || pairing.consumedAt || Date.parse(pairing.expiresAt) <= this.options.now().getTime()) throw imError('ZEUS_IM_PAIRING_PLAINTEXT_UNAVAILABLE', '配对码已过期或进程已重启，请重新生成。', 409);
    return this.toPairingSnapshot(pairing.id, pairing.connectionId, pairing.expiresAt, false);
  }

  private toPairingSnapshot(pairingId: string, connectionId: string, expiresAt: string, consumed: boolean): ImPairingSessionSnapshot {
    const connection = this.requireConnection(connectionId);
    const plaintext = this.pairingPlaintext.get(pairingId);
    if (!plaintext) throw imError('ZEUS_IM_PAIRING_PLAINTEXT_UNAVAILABLE', '配对码只保存在当前进程内，请重新生成。', 409);
    return {
      id: pairingId,
      connectionId,
      deepLink: `https://t.me/${connection.botUsername}?start=${plaintext}`,
      qrCodeDataUrl: null,
      expiresAt,
      remainingSeconds: Math.max(0, Math.floor((Date.parse(expiresAt) - this.options.now().getTime()) / 1_000)),
      consumed,
    };
  }

  /** 预设只选择员工的身份与工作要求，执行配置统一沿用 Zeus 默认。 */
  private resolvePreset(projectId: string, ref: ImAgentPresetRef, connectionId?: string): ImTelegramPresetSnapshot {
    /** 员工历史执行字段不再影响新接入、会话或任务推送。 */
    const preset: ImTelegramPresetSnapshot = {
      ref,
      name: this.text('使用 Zeus 默认配置', 'Use Zeus defaults'),
      agentKind: 'codex',
      model: null,
      reasoningEffort: null,
      permissionMode: 'auto',
      workMode: 'default',
      prompt: '',
      skillId: null,
      pluginReferences: [],
    };
    if (ref.kind === 'zeus_default') return preset;
    /** 项目身份和启用状态仍然决定该员工能否接收消息。 */
    const employee = this.options.digitalEmployees.getById(ref.digitalEmployeeId);
    if (!employee || employee.projectId !== projectId || !employee.enabled) {
      if (connectionId) this.options.repository.markPresetUnavailable(connectionId, this.nowIso());
      throw imError('ZEUS_IM_AGENT_PRESET_UNAVAILABLE', '绑定的数字员工已停用、删除或不属于该项目，请在 Zeus 桌面端重新选择。', 409);
    }
    return { ...preset, name: employee.name, prompt: employee.prompt };
  }

  private toConnectionSnapshot(record: ImConnectionRecord): ImConnectionSnapshot | null {
    const project = this.options.projects.getById(record.projectId);
    if (!project) return null;
    let presetName = this.text('使用 Zeus 默认配置', 'Use Zeus defaults');
    if (record.agentPreset.kind === 'digital_employee') presetName = this.options.digitalEmployees.getById(record.agentPreset.digitalEmployeeId)?.name ?? this.text('数字员工不可用', 'Digital employee unavailable');
    const endpoint = this.options.repository.getTrustedEndpoint(record.id);
    return {
      id: record.id,
      channelId: 'telegram',
      projectId: project.id,
      projectName: project.name,
      agentPreset: record.agentPreset,
      agentPresetName: presetName,
      remoteApprovalEnabled: record.remoteApprovalEnabled,
      state: record.state,
      bot: { idMasked: maskProviderId(record.botId), username: record.botUsername, displayName: record.botDisplayName },
      trustedEndpoint: endpoint
        ? { id: endpoint.id, providerUserIdMasked: maskProviderId(endpoint.providerUserId), providerChatIdMasked: maskProviderId(endpoint.providerChatId), displayName: endpoint.displayName, pairedAt: endpoint.pairedAt }
        : null,
      health: this.health(record),
      revision: record.revision,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  private health(record: ImConnectionRecord): ImConnectionHealth {
    const polling = this.pollingService?.status().running === true;
    const tokenValidated = Boolean(record.tokenValidatedAt);
    const recent = Boolean(record.lastSuccessfulPollAt && this.options.now().getTime() - Date.parse(record.lastSuccessfulPollAt) <= onlinePollWindowMs);
    const online = tokenValidated && polling && recent;
    const reason = online
      ? this.text('机器人连接正常，最近 90 秒内收到过服务响应。', 'The bot is connected and the service responded within the last 90 seconds.')
      : !tokenValidated
        ? this.text('机器人密钥尚未验证。', 'The bot token has not been verified.')
        : !polling
          ? this.text('尚未开始接收 Telegram 消息。', 'Zeus is not receiving Telegram messages yet.')
          : this.text('最近 90 秒未收到 Telegram 的响应。', 'Telegram has not responded in the last 90 seconds.');
    return { online, tokenValidated, polling, lastCheckedAt: record.lastCheckedAt, lastSuccessfulPollAt: record.lastSuccessfulPollAt, lastError: record.lastError, reason };
  }

  private createCapability(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord, actionKind: string, targetKind: string, targetId: string, expectedRevision: number | null, lifetimeMs = interactionLifetimeMs): string {
    const token = randomBytes(24).toString('base64url');
    const now = this.options.now();
    this.options.repository.createActionCapability({
      connectionId: connection.id,
      endpointId: endpoint.id,
      tokenHash: hashSecret(token),
      actionKind,
      targetKind,
      targetId,
      expectedRevision,
      expiresAt: new Date(now.getTime() + lifetimeMs).toISOString(),
      now: now.toISOString(),
    });
    return `zi|${token}`;
  }

  private async sendTracked(
    connection: ImConnectionRecord,
    chatId: number,
    text: string,
    operationIdentity: string,
    messageOptions?: { inlineKeyboard?: Array<Array<{ text: string; callbackData: string }>>; parseMode?: 'HTML' },
  ): Promise<void> {
    await this.withChatDelivery(chatId, async () => {
      const sender = this.sender;
      if (!sender) throw imError('ZEUS_IM_SENDER_UNAVAILABLE', 'Telegram 发送器当前不可用。', 503);
      const input = {
        chatIdentitySha256: createHash('sha256').update(String(chatId)).digest('hex'),
        messageSha256: createHash('sha256').update(text).digest('hex'),
        hasKeyboard: Boolean(messageOptions?.inlineKeyboard?.length),
        parseMode: messageOptions?.parseMode ?? null,
      };
      const request = internalTelegramCommandRequest({ commandType: telegramCommandTypes.imMessageSend, scopeId: `im.connection.${connection.id}`, operationIdentity, input });
      const parsed = this.options.telegramCommands.parse<typeof input>({ value: request, commandType: telegramCommandTypes.imMessageSend, scopeId: `im.connection.${connection.id}` });
      await this.options.telegramCommands.executeExternal({
        parsed,
        destinationId: 'telegram-send-message',
        resourceId: connection.id,
        children: [telegramChildOperation(parsed.operationIdentity, 'send_message')],
        invoke: async () => {
          const sent = await sender.sendMessage(chatId, text, { inlineKeyboard: messageOptions?.inlineKeyboard, ...(messageOptions?.parseMode ? { parseMode: messageOptions.parseMode } : {}) });
          return { messageId: sent?.messageId ?? null };
        },
      });
    });
  }

  private async editTracked(
    connection: ImConnectionRecord,
    chatId: number,
    messageId: number,
    text: string,
    operationIdentity: string,
    messageOptions?: { inlineKeyboard?: Array<Array<{ text: string; callbackData: string }>>; parseMode?: 'HTML' },
  ): Promise<void> {
    await this.withChatDelivery(chatId, async () => {
      const sender = this.sender;
      if (!sender?.editMessage) throw imError('ZEUS_IM_MESSAGE_EDITOR_UNAVAILABLE', 'Telegram 消息编辑器当前不可用。', 503);
      if (!Number.isSafeInteger(messageId) || messageId <= 0) throw imError('ZEUS_IM_MESSAGE_ID_INVALID', 'Telegram 消息身份无效。', 400);
      const input = {
        chatIdentitySha256: createHash('sha256').update(String(chatId)).digest('hex'),
        messageIdentitySha256: createHash('sha256').update(String(messageId)).digest('hex'),
        messageSha256: createHash('sha256').update(text).digest('hex'),
        hasKeyboard: Boolean(messageOptions?.inlineKeyboard?.length),
        parseMode: messageOptions?.parseMode ?? null,
      };
      const request = internalTelegramCommandRequest({ commandType: telegramCommandTypes.imMessageEdit, scopeId: `im.connection.${connection.id}`, operationIdentity, input });
      const parsed = this.options.telegramCommands.parse<typeof input>({ value: request, commandType: telegramCommandTypes.imMessageEdit, scopeId: `im.connection.${connection.id}` });
      await this.options.telegramCommands.executeExternal({
        parsed,
        destinationId: 'telegram-edit-message',
        resourceId: connection.id,
        children: [telegramChildOperation(parsed.operationIdentity, 'edit_message')],
        invoke: async () => {
          await sender.editMessage!(chatId, messageId, text, { inlineKeyboard: messageOptions?.inlineKeyboard, ...(messageOptions?.parseMode ? { parseMode: messageOptions.parseMode } : {}) });
          return { messageId };
        },
      });
    });
  }

  private withChatDelivery<T>(chatId: number, deliver: () => Promise<T>): Promise<T> {
    const key = String(chatId);
    const previous = this.chatDeliveryTails.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(deliver);
    const tail = current.then(
      () => undefined,
      () => undefined,
    );
    this.chatDeliveryTails.set(key, tail);
    void tail.finally(() => {
      if (this.chatDeliveryTails.get(key) === tail) this.chatDeliveryTails.delete(key);
    });
    return current;
  }

  private requireConnection(id: string): ImConnectionRecord {
    const connection = this.options.repository.getConnection(id);
    if (!connection) throw imError('ZEUS_IM_CONNECTION_NOT_FOUND', 'IM 连接不存在。', 404);
    return connection;
  }

  private requireSnapshot(connection: ImConnectionRecord): ImConnectionSnapshot {
    const snapshot = this.toConnectionSnapshot(connection);
    if (!snapshot) throw imError('ZEUS_IM_PROJECT_NOT_FOUND', '绑定项目不存在。', 409);
    return snapshot;
  }

  private requireBinding(connection: ImConnectionRecord, endpoint: ImTrustedEndpointRecord) {
    const binding = this.options.repository.getBinding(connection.id, endpoint.id);
    if (!binding) throw imError('ZEUS_IM_CONVERSATION_NOT_SELECTED', '当前没有绑定会话。发送普通消息创建新会话，或用 /conversations 选择历史会话。', 409);
    return binding;
  }

  private readToken(connectionId: string): Promise<string | undefined> {
    return this.options.secretStore.getSecret(imTelegramTokenAccount(connectionId));
  }

  private nowIso(): string {
    return this.options.now().toISOString();
  }
}

export function imTelegramTokenAccount(connectionId: string): string {
  return `im.connection.${connectionId}.telegram.bottoken`;
}

export function internalTelegramCommandRequest<TInput extends object>(input: { commandType: (typeof telegramCommandTypes)[keyof typeof telegramCommandTypes]; scopeId: string; operationIdentity: string; input: TInput }) {
  const inputSha256 = createHash('sha256').update(canonicalCommandInputJson(input.input)).digest('hex');
  const commandId = stableIdentity('command_im', `${input.commandType}:${input.operationIdentity}`);
  return {
    command: {
      schemaGeneration: commandEnvelopeSchemaGeneration,
      commandId,
      commandType: input.commandType,
      actor: { kind: 'system' as const, id: 'telegram-im-bridge' },
      scope: { kind: 'settings' as const, id: input.scopeId },
      expectedRevision: null,
      idempotencyKey: `${input.commandType}:${input.operationIdentity}`,
      issuedAt: '2000-01-01T00:00:00.000Z',
      payload: { operationIdentity: input.operationIdentity, inputSha256 },
    },
    input: input.input,
  };
}

export function stableIdentity(prefix: string, input: string): string {
  return `${prefix}_${createHash('sha256').update(input).digest('hex').slice(0, 40)}`;
}

function hashSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function parsePairingStart(text: string): string | null {
  const match = text.trim().match(/^\/start(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9_-]{43})$/u);
  return match?.[1] ?? null;
}

interface ImParsedCommand {
  name: 'start' | 'help' | 'new' | 'conversations' | 'steer' | 'stop' | 'continue' | 'tasks' | 'task';
  rest: string;
}

function parseImCommand(text: string): ImParsedCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const [raw = '', ...parts] = trimmed.split(/\s+/u);
  const name = raw.slice(1).split('@')[0]?.toLowerCase();
  if (!name || !['start', 'help', 'new', 'conversations', 'steer', 'stop', 'continue', 'tasks', 'task'].includes(name)) throw imError('ZEUS_IM_COMMAND_UNSUPPORTED', '未知 IM 命令。发送 /help 查看可用命令。', 400);
  return { name: name as ImParsedCommand['name'], rest: parts.join(' ').trim() };
}

function applyPresetPrompt(preset: ImTelegramPresetSnapshot, content: string): string {
  if (!preset.prompt.trim()) return content;
  return ['<agent-preset>', `名称：${preset.name}`, preset.prompt.trim(), '</agent-preset>', '', content].join('\n');
}

function helpText(language: UserFacingErrorLanguage): string {
  return [
    imText(language, 'Zeus 聊天机器人帮助', 'Zeus chat bot help'),
    '',
    imText(language, '对话', 'Conversations'),
    imText(language, '/start — 查看连接和当前对话', '/start — Show the connection and current conversation'),
    imText(language, '/new [消息] — 开始新对话', '/new [message] — Start a new conversation'),
    imText(language, '/conversations — 切换项目对话', '/conversations — Switch project conversations'),
    imText(language, '/steer <消息> — 补充当前请求', '/steer <message> — Add instructions to the current request'),
    imText(language, '/stop — 停止当前处理', '/stop — Stop the current work'),
    imText(language, '/continue — 检查并恢复当前对话', '/continue — Check and restore the current conversation'),
    '',
    imText(language, '任务', 'Tasks'),
    imText(language, '/tasks [页码] — 查看未完成任务并按状态筛选', '/tasks [page] — Browse unfinished tasks and filter by status'),
    imText(language, '/task — 查看任务命令', '/task — Show task commands'),
    '',
    imText(
      language,
      '归档、删除、批量操作、任务关系与阶段、员工协作、Git 和外部服务设置，请在 Zeus 桌面端处理。',
      'Use the Zeus desktop app for archiving, deletion, bulk actions, task relationships and stages, employee collaboration, Git, and external service settings.',
    ),
  ].join('\n');
}

function taskHelpText(language: UserFacingErrorLanguage): string {
  return [
    imText(language, '任务命令', 'Task commands'),
    imText(language, '/tasks [页码] — 查看未完成任务并按状态筛选', '/tasks [page] — Browse unfinished tasks and filter by status'),
    imText(language, '/task show <任务>', '/task show <task>'),
    imText(language, '/task create <标题>', '/task create <title>'),
    imText(language, '/task edit <任务> title|description <内容>', '/task edit <task> title|description <content>'),
    imText(language, '/task status <任务> <项目状态>', '/task status <task> <project-status>'),
    imText(language, '/task push <任务> [说明] — 发送到新对话', '/task push <task> [instructions] — Send to a new conversation'),
    imText(language, '/task push-current <任务> [说明] — 继续当前任务对话', '/task push-current <task> [instructions] — Continue the current task conversation'),
    imText(language, '/task run|pause|continue|cancel <任务>', '/task run|pause|continue|cancel <task>'),
  ].join('\n');
}

function taskDetail(language: UserFacingErrorLanguage, task: ZeusTaskRecord, managementStatusLabel: string, notice?: string): string {
  return [
    ...(notice ? [`✓ ${notice}`, ''] : []),
    `${task.taskCode} · ${task.title}`,
    imText(language, `任务状态：${managementStatusLabel}`, `Task status: ${managementStatusLabel}`),
    imText(language, `运行状态：${formatTaskRuntimeStatus(language, task.status)}`, `Run status: ${formatTaskRuntimeStatus(language, task.status)}`),
    imText(language, `类型 / 优先级：${task.taskType} / ${task.priority}`, `Type / priority: ${task.taskType} / ${task.priority}`),
    task.description ? imText(language, `描述：${task.description}`, `Description: ${task.description}`) : imText(language, '描述：未填写', 'Description: not provided'),
  ].join('\n');
}

function parseTaskPage(value: string | undefined): number {
  if (value === undefined) return 1;
  if (!/^[1-9]\d*$/u.test(value)) throw imError('ZEUS_IM_TASK_PAGE_INVALID', '页码必须是从 1 开始的整数。用法：/tasks [页码]', 400);
  const page = Number(value);
  if (!Number.isSafeInteger(page)) throw imError('ZEUS_IM_TASK_PAGE_INVALID', '任务页码过大。', 400);
  return page;
}

function compactTaskTitle(value: string, maxLength = 36): string {
  const normalized = value.replace(/\s+/gu, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return maxLength <= 1 ? '…'.slice(0, maxLength) : `${normalized.slice(0, maxLength - 1)}…`;
}

function compactConversationTitle(language: UserFacingErrorLanguage, value: string): string {
  const normalized = value.replace(/\s+/gu, ' ').trim() || imText(language, '未命名对话', 'Untitled conversation');
  return normalized.length > 48 ? `${normalized.slice(0, 47)}…` : normalized;
}

function taskButtonLabel(task: ZeusTaskRecord, managementStatusLabel: string): string {
  const prefix = `${compactTaskTitle(managementStatusLabel, 14)} · ${task.taskCode} · `;
  return `${prefix}${compactTaskTitle(task.title, Math.max(0, 64 - prefix.length))}`.slice(0, 64);
}

function taskManagementStatusLabel(language: UserFacingErrorLanguage, status: ImTaskManagementStatusOption): string {
  return status.label?.trim() || formatTaskManagementStatus(language, status.id);
}

function taskListFilterLabel(language: UserFacingErrorLanguage, filter: ImTaskListFilter, statuses: ImTaskManagementStatusOption[]): string {
  if (filter.kind === 'all') return imText(language, '全部', 'All');
  if (filter.kind === 'unfinished') return imText(language, '未完成', 'Unfinished');
  const status = statuses.find((candidate) => candidate.id === filter.statusId);
  return status ? taskManagementStatusLabel(language, status) : formatTaskManagementStatus(language, filter.statusId);
}

function sameTaskListFilter(left: ImTaskListFilter, right: ImTaskListFilter): boolean {
  return left.kind === right.kind && (left.kind !== 'status' || (right.kind === 'status' && left.statusId === right.statusId));
}

function taskControlProgressText(language: UserFacingErrorLanguage, action: Extract<ImTaskCapabilityAction, { kind: 'control' }>['action']): string {
  return {
    run: imText(language, '正在启动任务…', 'Starting task…'),
    pause: imText(language, '正在暂停任务…', 'Pausing task…'),
    continue: imText(language, '正在继续任务…', 'Continuing task…'),
    cancel: imText(language, '正在取消任务…', 'Cancelling task…'),
  }[action];
}

function encodeCapabilityValue(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function decodeCapabilityValue(value: string): string | null {
  try {
    const decoded = Buffer.from(value, 'base64url').toString('utf8');
    return decoded && encodeCapabilityValue(decoded) === value ? decoded : null;
  } catch {
    return null;
  }
}

const encodeTaskStatusId = encodeCapabilityValue;
const decodeTaskStatusId = decodeCapabilityValue;

function encodeTaskListFilter(filter: ImTaskListFilter): string {
  return filter.kind === 'status' ? `status_${encodeCapabilityValue(filter.statusId)}` : filter.kind;
}

function decodeTaskListFilter(value: string | undefined): ImTaskListFilter | null {
  if (value === undefined || value === 'unfinished') return defaultImTaskListFilter;
  if (value === 'all') return { kind: 'all' };
  if (!value.startsWith('status_')) return null;
  const statusId = decodeCapabilityValue(value.slice('status_'.length));
  return statusId ? { kind: 'status', statusId } : null;
}

type ImTaskCapabilityAction =
  | { kind: 'list' | 'create' | 'await_create' | 'view' | 'status_menu' | 'push_menu' | 'push_new' | 'push_current' | 'confirm_cancel'; page: number; filter: ImTaskListFilter }
  | { kind: 'push_existing'; conversationId: string; page: number; filter: ImTaskListFilter }
  | { kind: 'edit' | 'await_edit'; field: 'title' | 'description'; page: number; filter: ImTaskListFilter }
  | { kind: 'status'; statusId: string; page: number; filter: ImTaskListFilter }
  | { kind: 'control'; action: 'run' | 'pause' | 'continue' | 'cancel'; page: number; filter: ImTaskListFilter };

function parseTaskCapabilityAction(value: string): ImTaskCapabilityAction | null {
  const parts = value.split('.');
  if (parts[0] !== 'task') return null;
  if (
    parts[1] === 'list' ||
    parts[1] === 'create' ||
    parts[1] === 'await_create' ||
    parts[1] === 'view' ||
    parts[1] === 'status_menu' ||
    parts[1] === 'push_menu' ||
    parts[1] === 'push_new' ||
    parts[1] === 'push_current' ||
    parts[1] === 'confirm_cancel'
  ) {
    const page = positiveSafeInteger(parts[2]);
    const filter = decodeTaskListFilter(parts[3]);
    return page && filter ? { kind: parts[1], page, filter } : null;
  }
  if (parts[1] === 'push_existing') {
    const page = positiveSafeInteger(parts[2]);
    const conversationId = parts[3] ? decodeCapabilityValue(parts[3]) : null;
    const filter = decodeTaskListFilter(parts[4]);
    return page && conversationId && filter ? { kind: 'push_existing', conversationId, page, filter } : null;
  }
  if (parts[1] === 'edit' || parts[1] === 'await_edit') {
    const field = parts[2];
    const page = positiveSafeInteger(parts[3]);
    const filter = decodeTaskListFilter(parts[4]);
    return (field === 'title' || field === 'description') && page && filter ? { kind: parts[1], field, page, filter } : null;
  }
  if (parts[1] === 'status') {
    const page = positiveSafeInteger(parts[2]);
    const statusId = parts[3] ? decodeTaskStatusId(parts[3]) : null;
    const filter = decodeTaskListFilter(parts[4]);
    return page && statusId && filter ? { kind: 'status', statusId, page, filter } : null;
  }
  if (parts[1] === 'control') {
    const action = parts[2];
    const page = positiveSafeInteger(parts[3]);
    const filter = decodeTaskListFilter(parts[4]);
    return (action === 'run' || action === 'pause' || action === 'continue' || action === 'cancel') && page && filter ? { kind: 'control', action, page, filter } : null;
  }
  return null;
}

function positiveSafeInteger(value: string | undefined): number | null {
  if (!value || !/^[1-9]\d*$/u.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

/** 保留 Telegram 的待开始和阻塞文案，其余状态与桌面共享默认名称。 */
function formatTaskManagementStatus(language: UserFacingErrorLanguage, status: string): string {
  if (status === 'todo') return imText(language, '待开始', 'Not started');
  if (status === 'blocked') return imText(language, '需要处理', 'Needs attention');
  return formatTaskManagementStatusLabel({ id: status, label: null }, language === 'zh-CN' ? 'zh-CN' : 'en-US');
}

function formatTaskRuntimeStatus(language: UserFacingErrorLanguage, status: ZeusTaskRecord['status']): string {
  const labels: Record<ZeusTaskRecord['status'], string> = {
    draft: imText(language, '草稿', 'Draft'),
    ready: imText(language, '可启动', 'Ready to start'),
    running: imText(language, '运行中', 'Running'),
    paused: imText(language, '已暂停', 'Paused'),
    waiting_confirmation: imText(language, '等待确认', 'Awaiting confirmation'),
    completed: imText(language, '已完成', 'Completed'),
    failed: imText(language, '失败', 'Failed'),
    cancelled: imText(language, '已取消', 'Cancelled'),
  };
  return labels[status];
}

function telegramPollFailureDelay(consecutiveFailures: number): number {
  return Math.min(telegramPollFailureMaximumDelayMs, telegramPollFailureBaseDelayMs * 2 ** Math.max(0, Math.min(consecutiveFailures - 1, 4)));
}

function maskProviderId(value: string): string {
  if (value.length <= 4) return '••••';
  return `${value.slice(0, 2)}${'•'.repeat(Math.min(6, value.length - 4))}${value.slice(-2)}`;
}

function safeAttachmentName(attachment: TelegramInboundAttachment, index: number, mime: string): string {
  const supplied = attachment.fileName
    ? basename(attachment.fileName)
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    : '';
  const suppliedExtension = extname(supplied).slice(0, 16);
  const extension = suppliedExtension || extensionForMime(mime);
  const stem = supplied ? supplied.slice(0, Math.max(1, supplied.length - suppliedExtension.length)).slice(0, 80) : `${attachment.kind}-${index + 1}`;
  return `${String(index + 1).padStart(2, '0')}-${stableIdentity('file', attachment.fileId).slice(-12)}-${stem}${extension}`;
}

function sniffMime(bytes: Uint8Array, attachment: TelegramInboundAttachment): string {
  const starts = (...values: number[]): boolean => values.every((value, index) => bytes[index] === value);
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (starts(0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  if (starts(0x50, 0x4b, 0x03, 0x04)) return attachment.mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ? attachment.mimeType : 'application/zip';
  if (starts(0x49, 0x44, 0x33) || starts(0xff, 0xfb) || starts(0xff, 0xf3) || starts(0xff, 0xf2)) return 'audio/mpeg';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 12)).includes('ftyp')) return attachment.kind === 'audio' ? 'audio/mp4' : 'video/mp4';
  if (attachment.mimeType?.startsWith('text/') && !bytes.slice(0, Math.min(bytes.length, 4_096)).some((byte) => byte === 0)) return attachment.mimeType;
  return attachment.mimeType && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/iu.test(attachment.mimeType) ? attachment.mimeType : 'application/octet-stream';
}

function extensionForMime(mime: string): string {
  return ({ 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'application/pdf': '.pdf', 'application/zip': '.zip', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'video/mp4': '.mp4' } as Record<string, string>)[mime] ?? '.bin';
}

function boundedError(error: unknown, redactor: (value: string) => { text: string }): string {
  return redactor(error instanceof Error ? error.message : String(error)).text.slice(0, 2_048);
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string' ? String((error as { code: string }).code).slice(0, 128) : 'ZEUS_IM_UPDATE_FAILED';
}

/** 错误与桌面端共享原因解释，Telegram 不回传原始诊断或密钥。 */
function userVisibleError(error: unknown, language: UserFacingErrorLanguage): string {
  return describeUserFacingError(error, language).message;
}

/** 复用应用语言，尚未读取设置时由调用方传入中文。 */
function imText(language: UserFacingErrorLanguage, zh: string, en: string): string {
  return language === 'zh-CN' ? zh : en;
}

function parseJsonRecord(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function interactionRevision(value: string): number {
  return Number.parseInt(createHash('sha256').update(value).digest('hex').slice(0, 12), 16);
}

function interactionDraftKey(connectionId: string, endpointId: string, requestId: string): string {
  return `${connectionId}\0${endpointId}\0${requestId}`;
}

function inlineKeyboardIdentity(keyboard: Array<Array<{ callbackData: string }>>): string {
  return createHash('sha256')
    .update(keyboard.flatMap((row) => row.map((button) => button.callbackData)).join('\0'))
    .digest('hex')
    .slice(0, 24);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  return createHash('sha256').update(left).digest('hex') === createHash('sha256').update(right).digest('hex');
}

function isPathInside(candidate: string, root: string): boolean {
  const child = relative(root, candidate);
  return Boolean(child) && child !== '..' && !child.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && !isAbsolute(child);
}

function takeCodePoints(value: string, maximum: number): string {
  const points = [...value];
  return points.length <= maximum ? value : `${points.slice(0, Math.max(0, maximum - 1)).join('')}…`;
}

function isUserVisibleTaskNotification(eventType: string): boolean {
  return /(?:status|runtime|completed|failed|cancelled|confirmation|result)/iu.test(eventType);
}

function approvalDecisionAdvertised(payload: Record<string, unknown>, decision: 'accept' | 'decline'): boolean {
  const advertised = Array.isArray(payload.availableDecisions)
    ? payload.availableDecisions.flatMap((entry) => {
        if (typeof entry === 'string') return [entry];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
        const record = entry as Record<string, unknown>;
        return [record.decision, record.id, record.value, record.name].filter((value): value is string => typeof value === 'string');
      })
    : [];
  return advertised.includes(decision);
}

function approvalDetail(requestKind: string, payload: Record<string, unknown>, redactor: (value: string) => { text: string }): string {
  const selected = ['command', 'cwd', 'path', 'reason', 'title'].flatMap((key) => (typeof payload[key] === 'string' ? [`${key}: ${String(payload[key])}`] : []));
  const raw = selected.length ? selected.join('\n') : `${requestKind} 请求 ${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 12)}`;
  return redactor(raw).text.slice(0, 1_500);
}

function parseRuiCapabilityAction(value: string): { kind: 'option'; questionIndex: number; optionIndex: number } | { kind: 'other' | 'done'; questionIndex: number } | null {
  const parts = value.split('.');
  if (parts[0] !== 'rui') return null;
  const questionIndex = Number(parts[2]);
  if (!Number.isSafeInteger(questionIndex) || questionIndex < 0) return null;
  if (parts[1] === 'option') {
    const optionIndex = Number(parts[3]);
    return Number.isSafeInteger(optionIndex) && optionIndex >= 0 ? { kind: 'option', questionIndex, optionIndex } : null;
  }
  return parts[1] === 'other' || parts[1] === 'done' ? { kind: parts[1], questionIndex } : null;
}

export function imError(code: string, userMessage: string, statusCode: number): Error & { code: string; userMessage: string; statusCode: number } {
  return Object.assign(new Error(userMessage), { code, userMessage, statusCode });
}

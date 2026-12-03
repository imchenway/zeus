import { type AiRuntimeLogEntry, type AiRuntimeSession, type CodexTransportState, isNonCodexAiCliAdapterId, parseModelRef } from '@zeus/ai-runtime';
import {
  buildTaskPushLayout,
  isTaskAttachmentField,
  redactTaskPushHistoryText,
  type PortableConversationContext,
  type TaskPushContextConversationOption,
  type TaskPushConversationHistory,
  type TaskPushMessageLayout,
  type TaskPushNoteOption,
  type TaskPushParentAttachmentOption,
  type TaskPushParentContextOption,
  type TaskPushParentContextSelection,
  type TaskPushPromptAttachment,
  type TaskPushPromptParentContext,
  type TaskPushPromptRelatedContext,
  type TaskPushRelatedContextOption,
  type TaskPushRelatedContextSelection,
  type TaskPushSupplementalAttachment,
} from '@zeus/shared';
import {
  type ConversationExecutionRepository,
  type ConversationRepository,
  type ConversationSnapshotV2Repository,
  type ZeusConversationRecord,
  type ZeusProjectRecord,
  type ZeusTaskRecord,
  type ZeusTaskWorkspaceRecord,
} from '@zeus/storage';
import { getNextTaskStatus, type TaskStatus } from './taskCore.js';
import { createTelegramBotMessageClient, createTelegramLongPollingClient, createTelegramPollingService, getTelegramConfigurationState, type TelegramPollingService } from './telegramAdapter.js';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, parse, relative, sep } from 'node:path';
import { isNativeApiRecord, nativeApiError } from './conversationApplicationOperations.js';
import { PortableConversationContextBuilder } from './conversationPortableContext.js';
import type { NativeConversationAttachment } from './index.js';
import type { ManagedPortableContextStore } from './managedPortableContextStore.js';
import { sanitizeRuntimeFileName } from './runtimeLogRetention.js';
import { compactUtf8Tail, toAiRuntimeLogEntry, toAiRuntimeSession } from './runtimeQueryApplication.js';
import { hasTaskImageSignature, historicalTaskAttachmentField, resolveCurrentManagedTaskAttachmentPath } from './taskAttachmentLifecycle.js';
import { resolveModelCapability, type ConversationCapabilitiesSnapshot } from './conversationCapabilityQueryApplication.js';

export { inspectReadOnlyValidationManifest, verifyReadOnlyValidationDescriptor, type ReadOnlyValidationApplicationIdentity } from './readOnlyValidation.js';
// 拆分期间保留结构化工厂依赖，后续按领域端口继续收窄。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type TaskRuntimeOperationDependencies = Record<string, any> & {
  /** 任务推送从 Zeus 已保存的会话历史读取并导出只读 JSONL。 */
  conversationSnapshotV2: Pick<ConversationSnapshotV2Repository, 'hasConfirmedDialogue' | 'readConfirmedDialogue'>;
  conversationExecution?: ConversationExecutionRepository;
  conversations: ConversationRepository;
  portableContexts?: Pick<ManagedPortableContextStore, 'materializeHistoryJsonl'>;
};

export interface InspectedTaskPushAttachment {
  option: TaskPushParentAttachmentOption;
  attachment?: NativeConversationAttachment;
}

export interface TaskPushCurrentConversationState {
  options: TaskPushContextConversationOption[];
  revision: string;
}

export interface TaskPushParentContextState {
  options: TaskPushParentContextOption[];
  revision: string;
  tasksById: Map<string, ZeusTaskRecord>;
  attachmentsByTaskId: Map<string, InspectedTaskPushAttachment[]>;
}

export interface TaskPushRelatedContextState {
  options: TaskPushRelatedContextOption[];
  revision: string;
  tasksById: Map<string, ZeusTaskRecord>;
  attachmentsByTaskId: Map<string, InspectedTaskPushAttachment[]>;
}

export interface TaskPushContextState {
  revision: string;
  /** 当前可选择的备注快照，缺省表示任务没有可发的备注。 */
  currentNote?: TaskPushNoteOption;
  /** 通过校验的图片及备注附件来源，用于推送预览。 */
  attachmentPreviewSources: NativeConversationAttachment[];
  current: TaskPushCurrentConversationState;
  parent: TaskPushParentContextState;
  related: TaskPushRelatedContextState;
}

export function createTaskRuntimeOperations(dependencies: TaskRuntimeOperationDependencies) {
  const {
    conversationExecution,
    conversationSnapshotV2,
    aiRuntimeManager,
    appendAuditLog,
    buildRuntimeProcessEnv,
    codexAppServerManager,
    codexExternalAgentHome,
    codexNativeCoordinator,
    codexNativeEnabled,
    conversationCapabilityQueries,
    conversations,
    createNonCodexTaskRuntimeInvocation,
    createTaskRuntimeConversation,
    createTaskRuntimePrompt,
    createTelegramRuntimeConfirmation,
    currentCodexRuntimeCommandPath,
    db,
    getProjectGitQueries,
    handleTelegramBusinessCommand,
    localLogDirectory,
    normalizeNativeConversationAttachments,
    now,
    platformMutableState,
    portableContexts,
    projects,
    publishRealtimeEvent,
    readGitDiff,
    readTelegramToken,
    recordTaskEvent,
    redactSensitiveText,
    resolveCodexModel,
    resolveTaskManagementStatusConfigForProject,
    runtimeSessions,
    taskAttachmentRoot,
    taskPushContentAttachmentFields,
    taskStatusEventTitle,
    tasks,
    telegramCommandRouteError,
    toConversationHistoryItem,
    trustedConversationAttachmentRoots,
  } = dependencies;
  const portableContextBuilder = conversationExecution ? new PortableConversationContextBuilder(conversationExecution) : null;

  /** 导出历史 JSONL 前递归遮蔽嵌套对象与数组中的字符串凭据。 */
  function redactPortableHistoryValue(value: unknown): unknown {
    if (typeof value === 'string') return redactTaskPushHistoryText(value);
    if (Array.isArray(value)) return value.map(redactPortableHistoryValue);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, redactPortableHistoryValue(item)]));
    }
    return value;
  }
  function positiveIntegerOrNull(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
  }

  /** 先按实际目标确定执行服务，API 模型不启动或等待无关的 Codex。 */
  async function resolveConversationCapabilities(project: ZeusProjectRecord, selectedModelRef?: string | null): Promise<ConversationCapabilitiesSnapshot> {
    /** 完整来源或当前 Codex 目录的精确身份可限定凭据读取；旧裸模型名仍需查全目录消歧。 */
    const requestedIdentity = selectedModelRef?.trim();
    /** 已就绪目录只读，不为判断模型归属启动运行时。 */
    const transport: CodexTransportState = codexAppServerManager.getState();
    /** Codex 精确身份不匹配任何外部连接，因此不会触发无关 Keychain 读取。 */
    const modelScope = requestedIdentity && (parseModelRef(requestedIdentity) || (transport.type === 'ready' && transport.capabilities.models.some((model) => model.id === requestedIdentity))) ? requestedIdentity : undefined;
    /** 本地目录包含已配置连接和既有 Codex 世代，不发送供应商请求。 */
    const capabilities: ConversationCapabilitiesSnapshot = await conversationCapabilityQueries.readConversation(project.id, { readProviderAccount: false, selectedModelRef: modelScope });
    /** 显式选择优先，省略时使用同一目录返回的全局默认模型。 */
    const identity = selectedModelRef?.trim() || capabilities.preferredModel;
    /** 使用完整来源身份匹配；裸模型名只能唯一命中。 */
    const selected = resolveModelCapability(capabilities.models, identity);
    if (selected && selected.agentKind !== 'codex') return capabilities;
    /** 已删除的 API 模型不能改用 Codex 或其他供应商。 */
    const reference = identity ? parseModelRef(identity) : null;
    if (reference?.sourceId === 'antigravity') throw nativeApiError('ZEUS_AGY_AUTH_REQUIRED', '请在模型供应商中检查 Google 登录和 Antigravity 模型。');
    if (reference?.sourceId === 'grok') throw nativeApiError('ZEUS_GROK_AUTH_REQUIRED', '请在模型供应商中检查 Grok 登录和模型目录。');
    if (reference && reference.sourceId !== 'codex') throw nativeApiError('ZEUS_MODEL_UNAVAILABLE', '所选模型连接已不可用，请重新选择模型。');
    if (codexNativeEnabled) await codexAppServerManager.ensureReady({ commandPath: currentCodexRuntimeCommandPath(), ...(codexExternalAgentHome ? { externalAgentHome: codexExternalAgentHome } : {}) });
    /** 冷启动后读取同代目录；无模型继续返回明确错误，不让调用方解引用空选择。 */
    const resolved: ConversationCapabilitiesSnapshot = codexNativeEnabled ? await conversationCapabilityQueries.readConversation(project.id, { selectedModelRef: modelScope }) : capabilities;
    if (resolved.models.length === 0) throw nativeApiError('ZEUS_MODEL_UNAVAILABLE', '当前项目没有可用模型。');
    return resolved;
  }

  /** Codex 订阅模型的账号门禁；模型连接改由 Zeus 内核执行后不再需要在这里放行。 */
  async function assertCodexAccountReady(): Promise<void> {
    let account: Awaited<ReturnType<typeof codexAppServerManager.readAccount>>;
    try {
      account = await codexAppServerManager.readAccount({ cachedOnly: true });
    } catch (error) {
      // 没有本地快照时不让账号探测先于真实 Provider 派发成为硬门禁；
      // app-server 仍会对 thread/turn 请求执行权威认证并返回可审计错误。
      if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ZEUS_CODEX_ACCOUNT_SNAPSHOT_UNAVAILABLE') return;
      throw error;
    }
    if (!account.requiresOpenaiAuth || account.signedIn) return;
    throw nativeApiError('ZEUS_CODEX_LOGIN_REQUIRED', '当前应用的 Codex 尚未登录。请在“设置 → AI 连接”中完成登录，再重试。');
  }

  function readServiceTierOverride(value: object): { present: false } | { present: true; value: string | null } {
    if (!Object.prototype.hasOwnProperty.call(value, 'serviceTier')) return { present: false };
    const serviceTier = (value as { serviceTier?: unknown }).serviceTier;
    if (serviceTier === null) return { present: true, value: null };
    if (typeof serviceTier === 'string' && serviceTier.trim()) return { present: true, value: serviceTier.trim() };
    throw nativeApiError('ZEUS_INVALID_CONVERSATION_SETTINGS', 'serviceTier must be null, a non-empty catalog id, or omitted.');
  }

  function normalizeServiceTierForCapability(requested: { present: false } | { present: true; value: string | null }, capability: { serviceTiers: Array<{ id: string }> }): string | null | undefined {
    if (!requested.present) return undefined;
    if (requested.value === null) return null;
    return capability.serviceTiers.some((tier) => tier.id === requested.value) ? requested.value : null;
  }

  /** 代码审查提示词由服务端基于冻结工作区生成，Renderer 不能扩大仓库或写操作范围。 */
  function createTaskCodeReviewPrompt(task: ZeusTaskRecord, workspace: ZeusTaskWorkspaceRecord): string {
    const repositoryRelativePath = workspace.repositoryRelativePath || '.';
    return [
      '# 代码审查任务',
      '',
      `任务：${task.taskCode} · ${task.title}`,
      `唯一审查仓库：${workspace.repositoryName}（执行环境内相对路径：${repositoryRelativePath}）`,
      `冻结来源基线：${workspace.sourceHeadSha}`,
      `来源分支：${workspace.sourceBranch}`,
      `任务分支：${workspace.branchName}`,
      '',
      '## 硬性边界',
      '',
      '- 只分析并报告，不修改、创建、删除或格式化任何文件。',
      '- 不执行提交、推送、合入、回退或其他会改变 Git 状态的动作。',
      `- 只审查 ${repositoryRelativePath} 这个仓库；同一执行环境中的其他仓库不属于本次范围。`,
      '- 开始前通读适用于该仓库的 AGENTS.md、PROJECT-STYLE.md、CODE-GUIDELINES.md、DESIGN.md 和当前任务文档。',
      '',
      '## 审查范围',
      '',
      `以冻结来源提交 ${workspace.sourceHeadSha} 为基准，覆盖到当前现场的全部变化：基准之后已经提交的变化、暂存区变化、未暂存变化和未跟踪文件。`,
      '使用只读 Git 命令核对真实差异和文件内容，不要只依赖摘要或当前会话描述。',
      '',
      '## 审查标准',
      '',
      '- 正确性与真实业务边界',
      '- 安全、权限与失败语义',
      '- 性能、并发与资源生命周期',
      '- 可维护性、重复实现与项目约定',
      '- 验证证据和仍未覆盖的风险',
      '',
      '## 输出要求',
      '',
      '先列问题，并按严重程度从高到低排序。每条问题必须包含严重程度、文件与行位置、直接证据、影响和建议修复方式。',
      '如果没有发现问题，明确写明审查范围、核对过的证据以及仍然存在的残余风险。',
    ].join('\n');
  }

  function taskPushPromptContent(task: ZeusTaskRecord) {
    return {
      taskTitle: task.title,
      taskType: task.taskType,
      taskDescription: task.description,
      defectCurrentState: task.defectCurrentState,
      defectExpectedOutcome: task.defectExpectedOutcome,
      defectReproductionSteps: task.defectReproductionSteps,
      optimizationCurrentState: task.optimizationCurrentState,
      optimizationExpectedOutcome: task.optimizationExpectedOutcome,
      tags: task.tags,
    };
  }

  /** 将已确认的备注与现有任务输入一起组装为首发快照。 */
  function buildTaskPushLayoutForTask(
    task: ZeusTaskRecord,
    supplementalInfo: string,
    attachments: TaskPushPromptAttachment[],
    currentConversationHistory: TaskPushConversationHistory[] = [],
    parentContexts: TaskPushPromptParentContext[] = [],
    relatedContexts: TaskPushPromptRelatedContext[] = [],
    supplementalAttachments: TaskPushSupplementalAttachment[] = [],
    note?: string,
  ): TaskPushMessageLayout {
    return buildTaskPushLayout({
      taskId: task.id,
      taskCode: task.taskCode,
      ...taskPushPromptContent(task),
      note,
      attachments,
      conversationHistory: currentConversationHistory,
      supplementalInfo,
      supplementalAttachments,
      parentContexts,
      relatedContexts,
    });
  }

  /** 项目目录不可读时移除该授权根，仍可投影托管附件和仓库发现错误。 */
  /** 任务原附件与补充附件共用服务端受信目录，接受由会话创建任务时保留的附件。 */
  function taskPushTrustedAttachmentRoots(projectLocalPath: string): string[] {
    try {
      return [...new Set([realpathSync(projectLocalPath), ...trustedConversationAttachmentRoots])];
    } catch {
      return [...trustedConversationAttachmentRoots];
    }
  }

  function inspectTaskPushAttachment(task: ZeusTaskRecord, rawAttachment: unknown, index: number, allowedRoots: string[]): InspectedTaskPushAttachment {
    const candidate = isNativeApiRecord(rawAttachment) ? rawAttachment : {};
    const storedPath = typeof candidate.path === 'string' ? candidate.path.trim() : '';
    const path = resolveCurrentManagedTaskAttachmentPath(candidate, taskAttachmentRoot) ?? storedPath;
    const name = typeof candidate.name === 'string' && candidate.name.trim() ? candidate.name.trim() : path ? parse(path).base : `附件 ${index + 1}`;
    const kind = candidate.kind === 'image' || candidate.kind === 'directory' || candidate.kind === 'pasted_text' ? candidate.kind : 'file';
    const field = isTaskAttachmentField(candidate.field) ? candidate.field : historicalTaskAttachmentField(task.taskType);
    /** 备注有自己的附件序号，增减备注不会改变任务原附件的身份。 */
    const key = `task-attachment-${createHash('sha256')
      .update(`${task.id}\0${field === 'note' ? 'note\0' : ''}${index}\0${name}`)
      .digest('hex')
      .slice(0, 24)}`;
    const unavailable = (reason: string): InspectedTaskPushAttachment => ({
      option: { key, field, name, kind, available: false, unavailableReason: reason },
    });
    if (!path || !isAbsolute(path)) return unavailable('附件没有可验证的本机绝对路径。');
    try {
      const canonicalPath = realpathSync(path);
      const resource = statSync(canonicalPath);
      if (
        (!resource.isFile() && !resource.isDirectory()) ||
        !allowedRoots.some((root) => {
          const relativePath = relative(root, canonicalPath);
          return relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath);
        })
      ) {
        return unavailable('附件不在服务端认可的托管资源目录内。');
      }
      const storedMime = typeof candidate.mimeType === 'string' && candidate.mimeType.trim() ? candidate.mimeType.trim() : '';
      const normalizedKind = resource.isDirectory() ? 'directory' : kind;
      const mime = resource.isDirectory() ? 'inode/directory' : storedMime || (normalizedKind === 'image' ? 'image/*' : normalizedKind === 'pasted_text' ? 'text/plain' : 'application/octet-stream');
      if (resource.isFile() && (resource.size === 0 || (normalizedKind === 'image' && !hasTaskImageSignature(mime.toLowerCase(), readFileSync(canonicalPath))))) {
        return unavailable('附件为空或图片签名不受支持。');
      }
      return {
        option: {
          key,
          field,
          name,
          kind: normalizedKind,
          ...(storedMime ? { mimeType: storedMime } : {}),
          size: resource.isDirectory() ? 0 : resource.size,
          available: true,
          unavailableReason: null,
        },
        attachment: { name, mime, size: resource.isDirectory() ? 0 : resource.size, localPath: canonicalPath, taskPushAttachmentKey: key },
      };
    } catch {
      return unavailable('附件已缺失或当前不可读取。');
    }
  }

  /** 备注附件仅在读取推送选项或选中备注时检查。 */
  function inspectTaskPushAttachments(task: ZeusTaskRecord, projectLocalPath: string, includeNote = false): { inspected: InspectedTaskPushAttachment[]; allowedRoots: string[] } {
    const sourceContext = parseTaskSourceContext(task);
    const rawAttachments = Array.isArray(sourceContext.attachments) ? sourceContext.attachments : [];
    const allowedRoots = taskPushTrustedAttachmentRoots(projectLocalPath);
    const activeFields = taskPushContentAttachmentFields(task.taskType);
    let taskIndex = 0;
    let noteIndex = 0;
    return {
      inspected: rawAttachments.flatMap((rawAttachment) => {
        const belongsToNote = isNativeApiRecord(rawAttachment) && rawAttachment.field === 'note';
        if (belongsToNote && !includeNote) return [];
        const entry = inspectTaskPushAttachment(task, rawAttachment, belongsToNote ? noteIndex++ : taskIndex++, allowedRoots);
        return entry.option.field === 'note' || activeFields.has(entry.option.field) ? [entry] : [];
      }),
      allowedRoots,
    };
  }

  /** 校验本次需要发送的任务附件并保存受控资源引用。 */
  function normalizeTaskPushAttachments(task: ZeusTaskRecord, projectLocalPath: string, includeNote = false): { attachments: NativeConversationAttachment[]; allowedRoots: string[]; promptAttachments: TaskPushPromptAttachment[] } {
    const { inspected, allowedRoots } = inspectTaskPushAttachments(task, projectLocalPath, includeNote);
    const unavailable = inspected.filter((entry) => !entry.attachment).map((entry) => entry.option.name);
    if (unavailable.length > 0) {
      throw nativeApiError('ZEUS_TASK_PUSH_ATTACHMENT_UNAVAILABLE', `以下附件不可用，未创建会话：${unavailable.join('、')}`);
    }
    return {
      attachments: inspected.flatMap((entry) => (entry.attachment ? [entry.attachment] : [])),
      allowedRoots,
      promptAttachments: inspected.map((entry) => ({
        key: entry.option.key,
        field: entry.option.field,
        name: entry.option.name,
        kind: entry.option.kind,
        ...(entry.option.mimeType ? { mimeType: entry.option.mimeType } : {}),
        ...(entry.option.size !== undefined ? { size: entry.option.size } : {}),
      })),
    };
  }

  function normalizeTaskPushSupplementalAttachments(value: unknown, projectLocalPath: string): { attachments: NativeConversationAttachment[]; allowedRoots: string[]; promptAttachments: TaskPushSupplementalAttachment[] } {
    if (value === undefined) return { attachments: [], allowedRoots: [], promptAttachments: [] };
    if (!Array.isArray(value) || value.length > 100) {
      throw nativeApiError('ZEUS_INVALID_TASK_PUSH', 'Task push supplementalAttachments must be an array with no more than 100 entries.');
    }
    const normalized = normalizeNativeConversationAttachments(value, projectLocalPath);
    const keys = new Set<string>();
    const paths = new Set<string>();
    const attachments: NativeConversationAttachment[] = [];
    const promptAttachments: TaskPushSupplementalAttachment[] = [];
    for (const [index, attachment] of normalized.entries()) {
      const raw = isNativeApiRecord(value[index]) ? value[index] : {};
      const key = typeof raw.taskPushAttachmentKey === 'string' ? raw.taskPushAttachmentKey.trim() : '';
      if (!/^task-push-supplemental-[a-z0-9-]{8,80}$/iu.test(key) || keys.has(key)) {
        throw nativeApiError('ZEUS_INVALID_TASK_PUSH', `Supplemental attachment ${index} requires a unique task-push supplemental key.`);
      }
      keys.add(key);
      const localPath = attachment.localPath;
      if (!localPath || paths.has(localPath)) {
        throw nativeApiError('ZEUS_INVALID_TASK_PUSH', `Supplemental attachment ${index} must resolve to a unique real resource.`);
      }
      paths.add(localPath);
      const pathStat = statSync(localPath);
      const directory = pathStat.isDirectory();
      const requestedKind = raw.kind === 'image' || raw.kind === 'directory' || raw.kind === 'pasted_text' || raw.kind === 'file' ? raw.kind : attachment.mime.startsWith('image/') ? 'image' : 'file';
      if ((requestedKind === 'directory') !== directory) {
        throw nativeApiError('ZEUS_TASK_PUSH_ATTACHMENT_UNAVAILABLE', `附件“${attachment.name}”的资源类型与真实文件不一致，未创建会话。`);
      }
      const kind = directory ? 'directory' : requestedKind;
      const actualSize = directory ? 0 : pathStat.size;
      if (actualSize !== attachment.size || (!directory && actualSize === 0)) {
        throw nativeApiError('ZEUS_TASK_PUSH_ATTACHMENT_UNAVAILABLE', `附件“${attachment.name}”已在粘贴后发生变化，未创建会话。`);
      }
      if (kind === 'image' && (directory || !hasTaskImageSignature(attachment.mime.toLowerCase(), readFileSync(localPath)))) {
        throw nativeApiError('ZEUS_TASK_PUSH_ATTACHMENT_UNAVAILABLE', `附件“${attachment.name}”不是受支持的真实图片，未创建会话。`);
      }
      const normalizedAttachment = { ...attachment, size: actualSize, taskPushAttachmentKey: key };
      attachments.push(normalizedAttachment);
      promptAttachments.push({ key, name: attachment.name, kind, mimeType: attachment.mime, size: actualSize });
    }
    const allowedRoots = taskPushTrustedAttachmentRoots(projectLocalPath);
    return { attachments, allowedRoots: attachments.length > 0 ? allowedRoots : [], promptAttachments };
  }

  function listTaskPushAncestors(task: ZeusTaskRecord, projectId: string): ZeusTaskRecord[] {
    const ancestors: ZeusTaskRecord[] = [];
    const seen = new Set([task.id]);
    let parentTaskId = task.parentTaskId;
    while (parentTaskId) {
      if (seen.has(parentTaskId)) break;
      seen.add(parentTaskId);
      const parent = tasks.getById(parentTaskId);
      if (!parent || parent.projectId !== projectId) break;
      ancestors.push(parent);
      parentTaskId = parent.parentTaskId;
    }
    return ancestors.reverse();
  }

  /** 选择列表只返回本任务的会话身份与可用状态。 */
  function listTaskPushConversationOptions(task: ZeusTaskRecord): TaskPushContextConversationOption[] {
    /** 归档状态、创建顺序和内部会话过滤由会话仓储统一提供。 */
    const records: ZeusConversationRecord[] = conversations.listAllRecordsByTask(task.id, task.projectId);
    return records.map((conversation) => {
      /** 存在已确认正文时无需查询旧消息。 */
      const available = conversationSnapshotV2.hasConfirmedDialogue(conversation.id) || conversations.hasLegacyDialogue(conversation.id);
      return {
        id: conversation.id,
        title: conversation.title,
        createdAt: conversation.createdAt,
        activityAt: conversations.meaningfulActivityAt(conversation.id),
        archived: conversation.archived,
        available,
        unavailableReason: available ? null : '没有可发送的已保存对话。',
      };
    });
  }

  /** 展示时间不参与上下文修订，避免会话继续活动时阻断已有历史会话选择。 */
  function taskPushContextRevision(options: unknown[], revisionResources: unknown[]): string {
    return createHash('sha256')
      .update(JSON.stringify({ options, revisionResources }, (key, value) => (key === 'activityAt' ? undefined : value)))
      .digest('hex');
  }

  function resolveTaskPushCurrentConversationState(task: ZeusTaskRecord): TaskPushCurrentConversationState {
    const options = listTaskPushConversationOptions(task);
    return { options, revision: taskPushContextRevision(options, []) };
  }

  function resolveTaskPushParentContextState(project: ZeusProjectRecord, task: ZeusTaskRecord): TaskPushParentContextState {
    const ancestors = listTaskPushAncestors(task, project.id);
    const tasksById = new Map<string, ZeusTaskRecord>();
    const attachmentsByTaskId = new Map<string, InspectedTaskPushAttachment[]>();
    const revisionResources: unknown[] = [];
    const options = ancestors.map((ancestor, index): TaskPushParentContextOption => {
      tasksById.set(ancestor.id, ancestor);
      const inspectedAttachments = inspectTaskPushAttachments(ancestor, project.localPath).inspected;
      attachmentsByTaskId.set(ancestor.id, inspectedAttachments);
      const conversationOptions = listTaskPushConversationOptions(ancestor);
      for (const attachment of inspectedAttachments) {
        revisionResources.push({ type: 'attachment', taskId: ancestor.id, option: attachment.option, localPath: attachment.attachment?.localPath ?? null });
      }
      return {
        taskId: ancestor.id,
        taskCode: ancestor.taskCode,
        depth: index + 1,
        ...taskPushPromptContent(ancestor),
        conversations: conversationOptions,
        attachments: inspectedAttachments.map((entry) => entry.option),
      };
    });
    const revision = taskPushContextRevision(options, revisionResources);
    return { options, revision, tasksById, attachmentsByTaskId };
  }

  function resolveTaskPushRelatedContextState(project: ZeusProjectRecord, task: ZeusTaskRecord, ancestorTaskIds: ReadonlySet<string>): TaskPushRelatedContextState {
    const relatedTasks = (task.relatedTaskIds ?? [])
      .map((taskId) => tasks.getById(taskId))
      .filter((relatedTask): relatedTask is ZeusTaskRecord => relatedTask !== undefined)
      .filter((relatedTask) => relatedTask.projectId === project.id && !ancestorTaskIds.has(relatedTask.id))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const tasksById = new Map<string, ZeusTaskRecord>();
    const attachmentsByTaskId = new Map<string, InspectedTaskPushAttachment[]>();
    const revisionResources: unknown[] = [];
    const options = relatedTasks.map((relatedTask): TaskPushRelatedContextOption => {
      tasksById.set(relatedTask.id, relatedTask);
      const inspectedAttachments = inspectTaskPushAttachments(relatedTask, project.localPath).inspected;
      attachmentsByTaskId.set(relatedTask.id, inspectedAttachments);
      const conversationOptions = listTaskPushConversationOptions(relatedTask);
      for (const attachment of inspectedAttachments) {
        revisionResources.push({ type: 'attachment', taskId: relatedTask.id, option: attachment.option, localPath: attachment.attachment?.localPath ?? null });
      }
      return {
        taskId: relatedTask.id,
        taskCode: relatedTask.taskCode,
        updatedAt: relatedTask.updatedAt,
        ...taskPushPromptContent(relatedTask),
        conversations: conversationOptions,
        attachments: inspectedAttachments.map((entry) => entry.option),
      };
    });
    const revision = taskPushContextRevision(options, revisionResources);
    return { options, revision, tasksById, attachmentsByTaskId };
  }

  /** 默认上下文与备注分别绑定修订，未选择备注的推送只检查原有上下文。 */
  function resolveTaskPushContextState(project: ZeusProjectRecord, task: ZeusTaskRecord, includeNote = false): TaskPushContextState {
    const current = resolveTaskPushCurrentConversationState(task);
    const parent = resolveTaskPushParentContextState(project, task);
    const related = resolveTaskPushRelatedContextState(project, task, new Set(parent.options.map((option) => option.taskId)));
    // 同次检查同时提供修订依据与图片预览来源，避免重复读取产生不同快照。
    const inspectedCurrentAttachments = inspectTaskPushAttachments(task, project.localPath, includeNote).inspected;
    const inspectedAttachmentSources = inspectedCurrentAttachments.map((attachment) => ({ option: attachment.option, localPath: attachment.attachment?.localPath ?? null }));
    const currentAttachments = inspectedAttachmentSources.filter((attachment) => attachment.option.field !== 'note');
    const noteAttachments = inspectedAttachmentSources.filter((attachment) => attachment.option.field === 'note');
    /** 备注修订绑定同一次任务读取中的正文和附件。 */
    const noteText = includeNote ? (task.note ?? '') : '';
    const currentNote = noteText.trim() || noteAttachments.length > 0 ? { text: noteText, revision: taskPushContextRevision([noteText], noteAttachments), attachments: noteAttachments.map((attachment) => attachment.option) } : undefined;
    // 来源独立于布局；客户端只加载当前选中附件，名称相同也按稳定标识区分。
    const attachmentPreviewSources = [...inspectedCurrentAttachments, ...Array.from(parent.attachmentsByTaskId.values()).flat(), ...Array.from(related.attachmentsByTaskId.values()).flat()].flatMap((entry) =>
      (entry.option.kind === 'image' || entry.option.field === 'note') && entry.attachment ? [entry.attachment] : [],
    );
    // 管理状态不属于首发正文；修订只绑定真实输入资源，避免推送确认时的状态同步使同一次首发失效。
    const revision = createHash('sha256')
      .update(JSON.stringify({ current: { content: taskPushPromptContent(task), attachments: currentAttachments, conversations: current.revision }, parent: parent.revision, related: related.revision }))
      .digest('hex');
    return { revision, current, parent, related, currentNote, attachmentPreviewSources };
  }

  function parseTaskPushSelectionStringArray(value: unknown, field: string): string[] {
    if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string' && entry.trim())) {
      throw nativeApiError('ZEUS_INVALID_TASK_PUSH_PARENT_CONTEXT', `${field} must be an array of non-empty strings.`);
    }
    const normalized = value.map((entry) => String(entry).trim());
    if (new Set(normalized).size !== normalized.length) throw nativeApiError('ZEUS_INVALID_TASK_PUSH_PARENT_CONTEXT', `${field} contains duplicate items.`);
    return normalized;
  }

  function parseTaskPushContextSelections(value: unknown, field: string): TaskPushParentContextSelection[] {
    if (!Array.isArray(value)) throw nativeApiError('ZEUS_INVALID_TASK_PUSH_CONTEXT', `${field} must be an array.`);
    const selections = value.map((rawSelection): TaskPushParentContextSelection => {
      if (!isNativeApiRecord(rawSelection) || typeof rawSelection.taskId !== 'string' || !rawSelection.taskId.trim()) {
        throw nativeApiError('ZEUS_INVALID_TASK_PUSH_CONTEXT', `Each ${field} selection requires taskId.`);
      }
      return {
        taskId: rawSelection.taskId.trim(),
        conversationIds: parseTaskPushSelectionStringArray(rawSelection.conversationIds, 'conversationIds'),
        attachmentKeys: parseTaskPushSelectionStringArray(rawSelection.attachmentKeys, 'attachmentKeys'),
      };
    });
    if (new Set(selections.map((selection) => selection.taskId)).size !== selections.length) {
      throw nativeApiError('ZEUS_INVALID_TASK_PUSH_CONTEXT', `${field} contains duplicate task selections.`);
    }
    return selections;
  }

  /** 根据用户确认的修订读取所选内容，备注变化后由界面重新确认。 */
  function resolveSelectedTaskPushContext(
    project: ZeusProjectRecord,
    task: ZeusTaskRecord,
    value: unknown,
  ): {
    currentConversationHistory: TaskPushConversationHistory[];
    parentContexts: TaskPushPromptParentContext[];
    relatedContexts: TaskPushPromptRelatedContext[];
    note?: string;
    attachmentInput: { attachments: NativeConversationAttachment[]; allowedRoots: string[] };
  } {
    if (value === undefined) return { currentConversationHistory: [], parentContexts: [], relatedContexts: [], attachmentInput: { attachments: [], allowedRoots: [] } };
    if (!isNativeApiRecord(value) || typeof value.revision !== 'string') {
      throw nativeApiError('ZEUS_INVALID_TASK_PUSH_CONTEXT', 'taskContext must contain a revision.');
    }
    const noteRevision = value.noteRevision;
    if (noteRevision !== undefined && (typeof noteRevision !== 'string' || !/^[a-f0-9]{64}$/u.test(noteRevision))) {
      throw nativeApiError('ZEUS_INVALID_TASK_PUSH_CONTEXT', 'noteRevision must be a valid task note revision.');
    }
    const currentConversationIds = value.currentConversationIds === undefined ? [] : parseTaskPushSelectionStringArray(value.currentConversationIds, 'currentConversationIds');
    const parentSelections = parseTaskPushContextSelections(value.parentSelections, 'parentSelections');
    const relatedSelections = parseTaskPushContextSelections(value.relatedSelections, 'relatedSelections');
    const state = resolveTaskPushContextState(project, task, noteRevision !== undefined);
    if (value.revision !== state.revision) {
      throw nativeApiError('ZEUS_TASK_PUSH_CONTEXT_CHANGED', '任务上下文已变化，请刷新弹窗后重新确认。');
    }
    if (noteRevision !== undefined && noteRevision !== state.currentNote?.revision) {
      throw nativeApiError('ZEUS_TASK_PUSH_CONTEXT_CHANGED', '任务备注已变化，请重新确认本次推送内容。');
    }

    const selectedAttachments: NativeConversationAttachment[] = [];
    const allowedRoots = new Set<string>();
    /** 服务端重验所选会话归属，导出脱敏后的只读完整历史 JSONL。 */
    const resolveHistory = (taskId: string, options: TaskPushContextConversationOption[], ids: string[]): TaskPushConversationHistory[] => {
      const availableIds = new Set(options.filter((option) => option.available).map((option) => option.id));
      return ids.map((id) => {
        /** 先核验主记录，再读取完整确认历史并按需导出。 */
        const conversation: ZeusConversationRecord | undefined = availableIds.has(id) ? conversations.getRecordById(id) : undefined;
        if (!conversation || conversation.projectId !== project.id || conversation.taskId !== taskId) {
          throw nativeApiError('ZEUS_TASK_PUSH_CONTEXT_CHANGED', '所选历史会话已变化，请刷新后重试。');
        }
        const built = portableContextBuilder?.build(id, {
          readableReasoningSummary: true,
          media: false,
          contextWindow: null,
          currentInputUtf8Bytes: 0,
        });
        let context: PortableConversationContext;
        if (built && built.entries.length > 0) {
          context = built;
        } else {
          /** 无 model_history 的旧会话回退读取已保存对话，导出为同结构 JSONL。 */
          const confirmedDialogue = conversationSnapshotV2.readConfirmedDialogue(id);
          const fallbackDialogue = confirmedDialogue.length ? confirmedDialogue : conversations.readLegacyDialogue(id);
          if (!fallbackDialogue.length) throw nativeApiError('ZEUS_TASK_PUSH_CONTEXT_CHANGED', '所选会话没有可发送的已保存对话，请刷新后重试。');
          context = {
            conversationId: id,
            throughModelHistorySequence: fallbackDialogue.length,
            entries: fallbackDialogue.map((entry, index) => ({
              sequence: index + 1,
              role: entry.role,
              content: { text: entry.text },
              sourceSegmentId: 'legacy',
              sourceRuntime: 'codex',
            })),
            capabilityLosses: [],
          };
        }
        const exported = portableContexts?.materializeHistoryJsonl({
          ...context,
          entries: context.entries.map((entry) => ({ ...entry, content: redactPortableHistoryValue(entry.content) })),
        });
        if (!exported) {
          throw nativeApiError('ZEUS_TASK_PUSH_HISTORY_UNAVAILABLE', '历史会话只读目录未就绪，无法导出所选历史会话。');
        }
        return {
          id,
          title: redactTaskPushHistoryText(conversation.title),
          filePath: exported.path,
          entryCount: exported.totalEntries,
          fileBytes: exported.totalBytes,
        };
      });
    };
    const currentConversationHistory = resolveHistory(task.id, state.current.options, currentConversationIds);
    const resolveSelections = <T extends TaskPushPromptParentContext | TaskPushPromptRelatedContext>(input: {
      kindLabel: string;
      options: Array<TaskPushParentContextOption | TaskPushRelatedContextOption>;
      tasksById: Map<string, ZeusTaskRecord>;
      attachmentsByTaskId: Map<string, InspectedTaskPushAttachment[]>;
      selections: Array<TaskPushParentContextSelection | TaskPushRelatedContextSelection>;
    }): T[] => {
      const selectionByTaskId = new Map(input.selections.map((selection) => [selection.taskId, selection]));
      for (const selection of input.selections) {
        if (!input.tasksById.has(selection.taskId)) throw nativeApiError('ZEUS_TASK_PUSH_CONTEXT_CHANGED', `${input.kindLabel}选项已变化，请刷新后重试。`);
      }
      const contexts: Array<TaskPushPromptParentContext | TaskPushPromptRelatedContext> = [];
      for (const option of input.options) {
        const selection = selectionByTaskId.get(option.taskId);
        if (!selection) continue;
        const conversationHistory = resolveHistory(option.taskId, option.conversations, selection.conversationIds);
        const attachmentByKey = new Map((input.attachmentsByTaskId.get(option.taskId) ?? []).map((attachment) => [attachment.option.key, attachment]));
        const promptAttachments: TaskPushPromptAttachment[] = [];
        for (const attachmentKey of selection.attachmentKeys) {
          const inspected = attachmentByKey.get(attachmentKey);
          if (!inspected?.attachment) {
            const name = inspected?.option.name ?? attachmentKey;
            throw nativeApiError('ZEUS_TASK_PUSH_ATTACHMENT_UNAVAILABLE', `${input.kindLabel} ${option.taskCode} 的附件“${name}”已失效，未创建会话。`);
          }
          selectedAttachments.push(inspected.attachment);
          promptAttachments.push({
            key: inspected.option.key,
            field: inspected.option.field,
            name: inspected.option.name,
            kind: inspected.option.kind,
            ...(inspected.option.mimeType ? { mimeType: inspected.option.mimeType } : {}),
            ...(inspected.option.size !== undefined ? { size: inspected.option.size } : {}),
          });
        }
        const contextTask = input.tasksById.get(option.taskId)!;
        contexts.push({ taskId: option.taskId, taskCode: option.taskCode, ...taskPushPromptContent(contextTask), attachments: promptAttachments, conversationHistory });
      }
      return contexts as T[];
    };

    const parentContexts = resolveSelections<TaskPushPromptParentContext>({
      kindLabel: '父任务',
      options: state.parent.options,
      tasksById: state.parent.tasksById,
      attachmentsByTaskId: state.parent.attachmentsByTaskId,
      selections: parentSelections,
    });
    const relatedContexts = resolveSelections<TaskPushPromptRelatedContext>({
      kindLabel: '关联任务',
      options: state.related.options,
      tasksById: state.related.tasksById,
      attachmentsByTaskId: state.related.attachmentsByTaskId,
      selections: relatedSelections,
    });
    for (const root of selectedAttachments.length > 0 ? taskPushTrustedAttachmentRoots(project.localPath) : []) allowedRoots.add(root);
    return { currentConversationHistory, parentContexts, relatedContexts, note: state.currentNote?.text, attachmentInput: { attachments: selectedAttachments, allowedRoots: [...allowedRoots] } };
  }

  function mergeTaskPushAttachmentInputs(...inputs: Array<{ attachments: NativeConversationAttachment[]; allowedRoots: string[] }>) {
    const attachments = new Map<string, NativeConversationAttachment>();
    const allowedRoots = new Set<string>();
    for (const input of inputs) {
      for (const attachment of input.attachments) {
        if (!attachment.localPath) throw nativeApiError('ZEUS_TASK_PUSH_ATTACHMENT_UNAVAILABLE', `附件“${attachment.name}”缺少服务端确认的真实路径，未创建会话。`);
        const identity = attachment.taskPushAttachmentKey ?? attachment.localPath;
        const existing = attachments.get(identity);
        if (existing) {
          if (existing.localPath !== attachment.localPath) throw nativeApiError('ZEUS_INVALID_TASK_PUSH', `任务首发附件位置重复：${identity}`);
          continue;
        }
        attachments.set(identity, attachment);
      }
      for (const root of input.allowedRoots) allowedRoots.add(root);
    }
    return { attachments: [...attachments.values()], allowedRoots: [...allowedRoots] };
  }

  async function prepareWorkManagementRuntimeStart(action: 'run' | 'continue', project: ZeusProjectRecord, task: ZeusTaskRecord) {
    const eventType = action === 'run' ? 'task.runtime.run' : 'task.runtime.continue';
    const eventTitle = action === 'run' ? '任务已通过本地 API 启动 Runtime' : '任务已通过本地 API 继续 Runtime';
    const instruction = action === 'continue' ? '继续执行该任务，优先复用已有上下文并说明新的真实依据。' : undefined;
    const prompt = createTaskRuntimePrompt(task, instruction);
    if (platformMutableState.runtimeSettings.defaultAdapterId === 'codex') {
      const attachmentInput = normalizeTaskPushAttachments(task, project.localPath);
      return {
        kind: 'codex_native' as const,
        eventType,
        eventTitle,
        prompt,
        attachmentInput,
        model: await resolveCodexModel(),
      };
    }
    if (!isNonCodexAiCliAdapterId(platformMutableState.runtimeSettings.defaultAdapterId)) {
      throw nativeApiError('ZEUS_AI_RUNTIME_ADAPTER_NOT_FOUND', `AI CLI adapter not found: ${String(platformMutableState.runtimeSettings.defaultAdapterId)}`);
    }
    return {
      kind: 'ai_cli' as const,
      eventType,
      eventTitle,
      prompt,
      invocation: createNonCodexTaskRuntimeInvocation(platformMutableState.runtimeSettings.defaultAdapterId, project, task, instruction, prompt),
    };
  }

  async function invokeWorkManagementRuntimeStart(action: 'run' | 'continue', task: ZeusTaskRecord, project: ZeusProjectRecord, operationIdentity: string, preflight: Awaited<ReturnType<typeof prepareWorkManagementRuntimeStart>>) {
    const operationHash = createHash('sha256').update(operationIdentity).digest('hex');
    if (preflight.kind === 'codex_native') {
      const operation = await codexNativeCoordinator.startTaskConversation({
        projectId: project.id,
        projectLocalPath: project.localPath,
        taskId: task.id,
        executionWorkspaceMode: 'direct',
        taskTitle: task.title,
        prompt: preflight.prompt,
        attachments: preflight.attachmentInput.attachments,
        allowedAttachmentRoots: preflight.attachmentInput.allowedRoots,
        model: preflight.model,
        allowCodeChanges: task.allowCodeChanges,
        allowTests: task.allowTests,
        allowGitCommit: task.allowGitCommit,
        idempotencyKey: `work-management-runtime:${operationHash}`,
        clientUserMessageId: `work-management-runtime-message:${operationHash}`,
      });
      return {
        kind: 'codex_native' as const,
        action,
        eventType: preflight.eventType,
        eventTitle: preflight.eventTitle,
        conversationId: operation.conversationId,
        providerThreadId: operation.providerThreadId,
        providerTurnId: operation.providerTurnId,
        operationStatus: operation.status,
      };
    }
    const session = await aiRuntimeManager.startSession({
      id: `ai-session-work-management-${operationHash}`,
      projectId: project.id,
      taskId: task.id,
      command: preflight.invocation.command,
      args: preflight.invocation.args,
      cwd: project.localPath,
      env: buildRuntimeProcessEnv(),
    });
    return {
      kind: 'ai_cli' as const,
      action,
      eventType: preflight.eventType,
      eventTitle: preflight.eventTitle,
      prompt: preflight.prompt,
      invocation: preflight.invocation,
      session,
    };
  }

  function finalizeWorkManagementRuntimeStart(action: 'run' | 'continue', task: ZeusTaskRecord, effect: Exclude<Awaited<ReturnType<typeof invokeWorkManagementRuntimeStart>>, { kind: 'stop' }>, commandId: string) {
    const project = projects.getById(task.projectId);
    if (!project) throw new Error(`Zeus project not found: ${task.projectId}`);
    const previousStatus = task.status;
    if (effect.kind === 'codex_native') {
      const conversation = conversations.getById(effect.conversationId);
      if (!conversation) throw new Error(`Zeus native conversation not found: ${effect.conversationId}`);
      let updated = task;
      if (effect.operationStatus === 'active') {
        updated = moveTaskTowardRunning(task.id, effect.eventType);
      } else if (task.status !== 'ready') {
        updated = tasks.updateStatus(task.id, getNextTaskStatus(task.status, 'ready'));
        recordTaskEvent({ taskId: updated.id, eventType: 'task.runtime.queued', title: 'Codex native 会话等待派发', payload: { from: task.status, to: updated.status, commandId } });
      }
      recordTaskEvent({
        taskId: updated.id,
        eventType: effect.operationStatus === 'active' ? effect.eventType : 'task.runtime.queued',
        title: effect.operationStatus === 'active' ? effect.eventTitle : 'Codex native 会话等待派发',
        payload: {
          conversationId: conversation.id,
          providerThreadId: effect.providerThreadId,
          providerTurnId: effect.providerTurnId,
          adapterId: 'codex',
          transportKind: 'codex_native',
          operationStatus: effect.operationStatus,
          commandId,
        },
      });
      appendAuditLog({
        actorType: 'local_api',
        action: effect.operationStatus === 'active' ? 'native.conversation.started' : 'native.conversation.queued',
        resourceType: 'conversation',
        resourceId: conversation.id,
        payload: { taskId: updated.id, projectId: project.id, providerThreadId: effect.providerThreadId, providerTurnId: effect.providerTurnId, source: effect.eventType, commandId },
      });
      if (updated.status !== previousStatus) {
        appendAuditLog({
          actorType: 'local_api',
          action: 'task.status.changed',
          resourceType: 'task',
          resourceId: updated.id,
          payload: { taskId: updated.id, projectId: updated.projectId, from: previousStatus, to: updated.status, source: effect.eventType, commandId },
        });
      }
      return {
        task: updated,
        conversation: toConversationHistoryItem(conversation),
        ...(effect.operationStatus === 'queued' ? { queued: true as const, reason: 'Codex native dispatch is pending.' } : {}),
      };
    }

    const startingConversation = createTaskRuntimeConversation(effect.invocation.adapterId, effect.invocation.command, project, task, effect.prompt, effect.eventType);
    const runningConversation = conversations.updateRuntimeState(startingConversation.id, {
      sessionId: effect.session.id,
      status: 'running',
      summary: `Runtime 会话 ${effect.session.id}`,
    });
    const updated = moveTaskTowardRunning(task.id, effect.eventType);
    recordTaskEvent({
      taskId: updated.id,
      eventType: effect.eventType,
      title: effect.eventTitle,
      payload: {
        runtimeSessionId: effect.session.id,
        conversationId: runningConversation.id,
        projectId: project.id,
        adapterId: effect.invocation.adapterId,
        argCount: effect.invocation.args.length,
        commandId,
      },
    });
    appendAuditLog({
      actorType: 'local_api',
      action: 'runtime.session.created',
      resourceType: 'runtime_session',
      resourceId: effect.session.id,
      payload: { sessionId: effect.session.id, projectId: project.id, taskId: updated.id, conversationId: runningConversation.id, command: effect.session.command, cwd: effect.session.cwd, source: effect.eventType, commandId },
    });
    if (updated.status !== previousStatus) {
      appendAuditLog({
        actorType: 'local_api',
        action: 'task.status.changed',
        resourceType: 'task',
        resourceId: updated.id,
        payload: { taskId: updated.id, projectId: updated.projectId, from: previousStatus, to: updated.status, source: effect.eventType, commandId },
      });
    }
    db.afterCommit(() => publishRuntimeSessionEvent('runtime.session.created', effect.session, { source: effect.eventType, conversationId: runningConversation.id }));
    return { task: updated, runtimeSession: effect.session, conversation: toConversationHistoryItem(runningConversation) };
  }

  async function startTaskNativeConversation(project: ZeusProjectRecord, task: ZeusTaskRecord, eventType: string, eventTitle: string, instruction?: string, operationIdentity?: string) {
    const prompt = createTaskRuntimePrompt(task, instruction);
    const attachmentInput = normalizeTaskPushAttachments(task, project.localPath);
    const operation = await codexNativeCoordinator.startTaskConversation({
      projectId: project.id,
      projectLocalPath: project.localPath,
      taskId: task.id,
      executionWorkspaceMode: 'direct',
      taskTitle: task.title,
      prompt,
      attachments: attachmentInput.attachments,
      allowedAttachmentRoots: attachmentInput.allowedRoots,
      model: await resolveCodexModel(),
      allowCodeChanges: task.allowCodeChanges,
      allowTests: task.allowTests,
      allowGitCommit: task.allowGitCommit,
      idempotencyKey: operationIdentity ? `work-management-runtime:${operationIdentity}` : randomUUID(),
      clientUserMessageId: operationIdentity ? `work-management-runtime-message:${operationIdentity}` : randomUUID(),
    });
    const conversation = conversations.getById(operation.conversationId);
    if (!conversation) throw new Error(`Zeus native conversation not found: ${operation.conversationId}`);
    const nextTask = operation.status === 'active' ? moveTaskTowardRunning(task.id, eventType) : task.status === 'ready' ? task : transitionTaskStatus(task, 'ready', `${eventType}.queued`);
    recordTaskEvent({
      taskId: nextTask.id,
      eventType: operation.status === 'active' ? eventType : 'task.runtime.queued',
      title: operation.status === 'active' ? eventTitle : 'Codex native 会话等待派发',
      payload: {
        conversationId: conversation.id,
        providerThreadId: operation.providerThreadId,
        providerTurnId: operation.providerTurnId,
        adapterId: 'codex',
        transportKind: 'codex_native',
        operationStatus: operation.status,
      },
    });
    appendAuditLog({
      actorType: 'local_api',
      action: operation.status === 'active' ? 'native.conversation.started' : 'native.conversation.queued',
      resourceType: 'conversation',
      resourceId: conversation.id,
      payload: {
        taskId: nextTask.id,
        projectId: project.id,
        providerThreadId: operation.providerThreadId,
        providerTurnId: operation.providerTurnId,
        source: eventType,
      },
    });
    await db.save();
    return { task: nextTask, conversation: toConversationHistoryItem(conversation), nativeOperation: operation, ...(operation.status === 'queued' ? { queued: true as const, reason: 'Codex native dispatch is pending.' } : {}) };
  }

  function stopRunningTaskRuntimeSessions(taskId: string): number {
    let stoppedSessionCount = 0;
    for (const session of aiRuntimeManager.listSessions().filter((item: AiRuntimeSession) => item.taskId === taskId && item.status === 'running')) {
      aiRuntimeManager.stopSession(session.id);
      stoppedSessionCount += 1;
    }
    return stoppedSessionCount;
  }

  function transitionTaskStatus(task: ZeusTaskRecord, target: TaskStatus, eventType: string): ZeusTaskRecord {
    const updated = tasks.updateStatus(task.id, getNextTaskStatus(task.status, target));
    recordTaskEvent({
      taskId: updated.id,
      eventType,
      title: taskStatusEventTitle(updated.status),
      payload: { from: task.status, to: updated.status },
    });
    appendAuditLog({
      actorType: 'local_api',
      action: 'task.status.changed',
      resourceType: 'task',
      resourceId: updated.id,
      payload: {
        taskId: updated.id,
        projectId: updated.projectId,
        from: task.status,
        to: updated.status,
        source: eventType,
      },
    });
    publishTaskStatusChanged(updated, task.status, updated.status, eventType);
    return updated;
  }

  function publishTaskStatusChanged(task: ZeusTaskRecord, from: TaskStatus, to: TaskStatus, source: string): void {
    publishRealtimeEvent('task.status.changed', {
      taskId: task.id,
      projectId: task.projectId,
      title: task.title,
      from,
      to,
      status: task.status,
      source,
    });
  }

  function publishRuntimeSessionEvent(type: 'runtime.session.created' | 'runtime.session.stop_requested' | 'runtime.session.stopped', session: AiRuntimeSession, extra: Record<string, unknown> = {}): void {
    publishRealtimeEvent(type, {
      sessionId: session.id,
      projectId: session.projectId,
      taskId: session.taskId ?? null,
      command: session.command,
      status: session.status,
      cwd: session.cwd,
      ...extra,
    });
  }

  function publishRuntimeLogEvent(log: AiRuntimeLogEntry, terminalText?: string): void {
    if (log.stream !== 'stdout' && log.stream !== 'stderr') return;
    const realtimeByteBudget = 64 * 1024;
    const realtimeMarker = '[实时事件仅携带该日志块末尾，完整内容已写入 Runtime 日志]\n';
    const text = Buffer.byteLength(log.text) <= realtimeByteBudget ? log.text : `${realtimeMarker}${compactUtf8Tail(log.text, realtimeByteBudget - Buffer.byteLength(realtimeMarker))}`;
    publishRealtimeEvent(log.stream === 'stderr' ? 'runtime.session.error' : 'runtime.session.output', {
      sessionId: log.sessionId,
      logId: log.id,
      stream: log.stream,
      text,
      textTruncated: text !== log.text,
      ...(terminalText === undefined ? {} : { terminalText }),
      createdAt: log.createdAt,
    });
  }

  function publishRuntimeSessionEnded(session: AiRuntimeSession): void {
    publishRealtimeEvent('runtime.session.ended', {
      sessionId: session.id,
      projectId: session.projectId,
      taskId: session.taskId ?? null,
      command: session.command,
      status: session.status,
      exitCode: session.exitCode ?? null,
      endedAt: session.endedAt ?? null,
    });
  }

  function parseTaskSourceContext(task: ZeusTaskRecord): Record<string, unknown> {
    try {
      const parsed = JSON.parse(task.sourceContextJson) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  function findProjectByRef(projectRef: string): ZeusProjectRecord | undefined {
    return projects.getById(projectRef) ?? projects.list().find((project: ZeusProjectRecord) => project.name === projectRef || project.localPath === projectRef);
  }

  /** 将任务推进到运行态，提交后通知桌面端读取新的任务版本。 */
  function moveTaskTowardRunning(taskId: string, eventType = 'telegram.status.changed'): ZeusTaskRecord {
    const found: ZeusTaskRecord | undefined = tasks.getById(taskId);
    if (!found) throw new Error(`Task not found: ${taskId}`);
    let current: ZeusTaskRecord = found;
    if (current.status === 'completed') return current;
    if (current.status === 'running') return current;
    const path: Partial<Record<TaskStatus, TaskStatus[]>> = {
      draft: ['ready', 'running'],
      ready: ['running'],
      paused: ['running'],
      waiting_confirmation: ['running'],
      failed: ['ready', 'running'],
      cancelled: ['ready', 'running'],
    };
    for (const target of path[current.status] ?? []) {
      const nextStatus = getNextTaskStatus(current.status, target);
      current = tasks.updateStatus(current.id, nextStatus);
      recordTaskEvent({
        taskId: current.id,
        eventType,
        title: taskStatusEventTitle(nextStatus),
        payload: { to: nextStatus },
      });
    }
    if (current.updatedAt !== found.updatedAt) {
      db.afterCommit(() => {
        publishRealtimeEvent('task.updated', { taskId: current.id, projectId: current.projectId, changedFields: ['status'], updatedAt: current.updatedAt });
      });
    }
    return current;
  }

  function moveTaskToPushedManagementStatus(taskId: string): ZeusTaskRecord {
    const current = tasks.getById(taskId);
    if (!current) throw new Error(`Task not found: ${taskId}`);
    const statusConfig = resolveTaskManagementStatusConfigForProject(current.projectId);
    if (current.managementStatus !== statusConfig.roles.defaultStatusId || current.managementStatus === statusConfig.roles.pushedStatusId) return current;
    const updated = tasks.updateManagementStatus(current.id, statusConfig.roles.pushedStatusId, current.updatedAt);
    recordTaskEvent({
      taskId: updated.id,
      eventType: 'task.management_status.changed',
      title: '任务已进入推送后状态',
      payload: { from: current.managementStatus, to: updated.managementStatus, source: 'task_push' },
    });
    appendAuditLog({
      actorType: 'local_api',
      action: 'task.management_status.changed',
      resourceType: 'task',
      resourceId: updated.id,
      payload: {
        taskId: updated.id,
        projectId: updated.projectId,
        from: current.managementStatus,
        to: updated.managementStatus,
        source: 'task_push',
      },
    });
    publishRealtimeEvent('task.updated', {
      taskId: updated.id,
      projectId: updated.projectId,
      managementStatus: updated.managementStatus,
      changedFields: ['managementStatus'],
      updatedAt: updated.updatedAt,
    });
    return updated;
  }

  function moveTaskToWaitingConfirmation(taskId: string): ZeusTaskRecord {
    let current = moveTaskTowardRunning(taskId);
    if (current.status !== 'running') return current;
    const nextStatus = getNextTaskStatus(current.status, 'waiting_confirmation');
    current = tasks.updateStatus(current.id, nextStatus);
    recordTaskEvent({
      taskId: current.id,
      eventType: 'telegram.status.changed',
      title: taskStatusEventTitle(nextStatus),
      payload: { to: nextStatus },
    });
    return current;
  }

  function moveTaskToCancelled(taskId: string): ZeusTaskRecord {
    let current = tasks.getById(taskId);
    if (!current) throw new Error(`Task not found: ${taskId}`);
    if (current.status === 'completed' || current.status === 'cancelled') return current;
    if (current.status === 'failed') {
      current = tasks.updateStatus(current.id, getNextTaskStatus(current.status, 'ready'));
    }
    const nextStatus = getNextTaskStatus(current.status, 'cancelled');
    current = tasks.updateStatus(current.id, nextStatus);
    recordTaskEvent({
      taskId: current.id,
      eventType: 'telegram.status.changed',
      title: taskStatusEventTitle(nextStatus),
      payload: { to: nextStatus },
    });
    return current;
  }

  function parseTelegramLogsArgs(args: string[]): {
    taskId: string | undefined;
    full: boolean;
  } {
    const full = args.includes('--full');
    return { taskId: args.find((arg) => arg !== '--full'), full };
  }

  function listTaskRuntimeSessions(task: ZeusTaskRecord): AiRuntimeSession[] {
    const memorySessions = aiRuntimeManager.listSessions().filter((session: AiRuntimeSession) => session.taskId === task.id);
    const persistedSessions = runtimeSessions.list({ taskId: task.id, archived: false }).map(toAiRuntimeSession);
    const sessionsById = new Map<string, AiRuntimeSession>();
    for (const session of [...persistedSessions, ...memorySessions]) sessionsById.set(session.id, session);
    return [...sessionsById.values()];
  }

  function collectRecentTaskRuntimeLogRows(task: ZeusTaskRecord): Array<{ session: AiRuntimeSession; log: AiRuntimeLogEntry }> {
    return listTaskRuntimeSessions(task)
      .flatMap((session) => runtimeSessions.listRecentLogs(session.id, 8).map((log: Parameters<typeof toAiRuntimeLogEntry>[0]) => ({ session, log: toAiRuntimeLogEntry(log) })))
      .sort((left, right) => left.log.createdAt.localeCompare(right.log.createdAt) || left.log.id.localeCompare(right.log.id));
  }

  async function formatTelegramTaskLogs(taskId: string | undefined, options: { full?: boolean } = {}): Promise<string> {
    if (!taskId) return '请提供任务 ID：/logs <taskId>';
    const task = tasks.getById(taskId);
    if (!task) return `未找到任务：${taskId}`;
    const rows = collectRecentTaskRuntimeLogRows(task);
    if (rows.length === 0) return `Runtime 日志为空：任务 ${task.title} (${task.id}) 暂无真实会话日志。`;
    if (options.full) {
      const project = projects.getById(task.projectId);
      if (!project) return `未找到任务所属项目：${task.projectId}`;
      return createTelegramRuntimeConfirmation(
        'logs_full',
        project,
        task,
        async () => {
          const currentTask = tasks.getById(task.id);
          if (!currentTask) return `未找到任务：${task.id}`;
          const currentSessions = listTaskRuntimeSessions(currentTask);
          if (currentSessions.length === 0 || currentSessions.every((session) => runtimeSessions.listRecentLogs(session.id, 1).length === 0)) {
            return `Runtime 日志为空：任务 ${currentTask.title} (${currentTask.id}) 暂无真实会话日志。`;
          }
          return exportTelegramTaskLogs(currentTask, currentSessions);
        },
        { affectsTaskStatus: false },
      );
    }
    const latestRows = rows.slice(-8);
    return [`Runtime 日志：${task.title} (${task.id})`, ...latestRows.map(({ session, log }) => `- ${session.command} · ${log.stream}: ${redactSensitiveText(log.text.trim()).text}`)].join('\n');
  }

  function exportTelegramTaskLogs(task: ZeusTaskRecord, sessions: readonly AiRuntimeSession[]): string {
    const exportDirectory = join(localLogDirectory, 'telegram-exports', sanitizeRuntimeFileName(task.id));
    mkdirSync(exportDirectory, { recursive: true });
    const exportFileName = `${now().toISOString().replace(/[:.]/gu, '-')}-${sanitizeRuntimeFileName(task.id)}.log`;
    const exportPath = join(exportDirectory, exportFileName);
    writeFileSync(exportPath, '', 'utf8');
    let logCount = 0;
    for (const session of sessions) {
      let afterSeq = 0;
      while (true) {
        const page = runtimeSessions.searchLogs(session.id, { afterSeq, limit: 1_000 });
        if (page.items.length === 0) break;
        const body = page.items
          .map((log: Parameters<typeof toAiRuntimeLogEntry>[0]) => {
            const text = redactSensitiveText(log.text.trimEnd()).text;
            return `${log.createdAt} ${session.id} ${session.command} [${log.stream}] ${text}`;
          })
          .join('\n');
        appendFileSync(exportPath, `${body}\n`, 'utf8');
        logCount += page.items.length;
        if (!page.hasMore || page.nextSeq <= afterSeq) break;
        afterSeq = page.nextSeq;
      }
    }
    return [`Runtime 日志已导出：${task.title} (${task.id})`, `会话 ${sessions.length} 个 · 日志 ${logCount} 行`, `文件：${exportPath}`].join('\n');
  }

  async function waitForRuntimeSessionExit(sessionId: string, timeoutMs: number): Promise<void> {
    if (await aiRuntimeManager.waitForSessionCompletion(sessionId, timeoutMs)) return;
    // 超时后必须先请求停止并等待 close 排空；仍不退出时再强制结束，禁止留下后台耗能进程。
    aiRuntimeManager.stopSession(sessionId);
    if (!(await aiRuntimeManager.waitForSessionCompletion(sessionId, 5_000))) {
      aiRuntimeManager.killSession(sessionId, 'SIGKILL');
      if (!(await aiRuntimeManager.waitForSessionCompletion(sessionId, 5_000))) {
        throw Object.assign(new Error('AI Runtime 超时且无法完成日志排空。'), { code: 'ZEUS_AI_RUNTIME_DRAIN_TIMEOUT' });
      }
    }
    throw Object.assign(new Error('AI Runtime 执行超时，已终止后台进程。'), { code: 'ZEUS_AI_RUNTIME_EXECUTION_TIMEOUT' });
  }

  function collectRuntimeAnswer(sessionId: string): string {
    // 自动收集答案也必须有内存上限，避免异常超长 stdout 一次性进入主进程。
    const page = runtimeSessions.searchLogs(sessionId, {
      stream: 'stdout',
      tail: true,
      limit: 2_000,
      byteBudget: 4 * 1024 * 1024,
    });
    const answer = page.items
      .filter((log: { stream: string }) => log.stream === 'stdout')
      .map((log: { text: string }) => log.text.trim())
      .filter(Boolean)
      .join('\n')
      .trim();
    return page.truncated ? `[Runtime 输出过长，仅采用最近 4MB；完整历史请查看 Runtime 日志。]\n${answer}`.trim() : answer;
  }

  async function formatTelegramTaskDiff(taskId: string | undefined): Promise<string> {
    if (!taskId) return '请提供任务 ID：/diff <taskId>';
    const task = tasks.getById(taskId);
    if (!task) return `未找到任务：${taskId}`;
    const project = projects.getById(task.projectId);
    if (!project) return `未找到任务所属项目：${task.projectId}`;
    return createTelegramRuntimeConfirmation('diff', project, task, async () => formatTelegramTaskDiffAfterConfirmation(task.id), { affectsTaskStatus: false });
  }

  async function formatTelegramTaskDiffAfterConfirmation(taskId: string): Promise<string> {
    const task = tasks.getById(taskId);
    if (!task) return `未找到任务：${taskId}`;
    const project = projects.getById(task.projectId);
    if (!project) return `未找到任务所属项目：${task.projectId}`;
    const gitScope = getProjectGitQueries().resolveProjectScope(project);
    if ('limitation' in gitScope) return `Git Diff：${gitScope.limitation}`;
    const diff = await readGitDiff(gitScope.path);
    if (!diff.isRepository) return `Git Diff：${project.localPath} 不是 Git 仓库。`;
    if (diff.files.length === 0) return `Git Diff：${project.localPath} 当前没有未提交变更。`;
    const diffText = redactSensitiveText(diff.diffText).text;
    if (diff.diffText.length > 1200 || diff.files.length > 12) {
      return [
        `Git Diff 摘要：${project.name} (${project.localPath})`,
        `变更文件 ${diff.files.length} 个，diffTextLength=${diff.diffText.length}`,
        ...diff.files.slice(0, 12).map((file: string) => `- ${file}`),
        diff.files.length > 12 ? `…另有 ${diff.files.length - 12} 个文件未在 Telegram 中展开` : '完整 diff 请在 Zeus 桌面端或补丁导出中查看。',
      ].join('\n');
    }
    return [`Git Diff：${project.name} (${project.localPath})`, `变更文件 ${diff.files.length} 个：`, ...diff.files.slice(0, 12).map((file: string) => `- ${file}`), diffText ? diffText.slice(0, 1200) : '无 diff 文本。'].join('\n');
  }

  async function requireTelegramPollingService(): Promise<TelegramPollingService> {
    const token = await readTelegramToken();
    const allowedUserIds = platformMutableState.telegramSecuritySettings.allowedUserIds;
    const state = getTelegramConfigurationState(token, allowedUserIds);
    if (!state.enabled || !token) throw telegramCommandRouteError('ZEUS_TELEGRAM_UNCONFIGURED', state.reason, 400);
    platformMutableState.telegramMessageSender ??= createTelegramBotMessageClient({ token });
    const sender = platformMutableState.telegramMessageSender;
    platformMutableState.telegramPollingService ??= createTelegramPollingService({
      client: createTelegramLongPollingClient({ token }),
      allowedUserIds,
      reply: (chatId, text, replyOptions) => {
        if (replyOptions?.editMessageId && sender.editMessage) {
          return sender.editMessage(chatId, replyOptions.editMessageId, text, { inlineKeyboard: replyOptions.inlineKeyboard });
        }
        return sender.sendMessage(chatId, text, { inlineKeyboard: replyOptions?.inlineKeyboard });
      },
      handleCommand: (command, update) => handleTelegramBusinessCommand(command, update),
    });
    return platformMutableState.telegramPollingService;
  }

  return {
    positiveIntegerOrNull,
    resolveConversationCapabilities,
    assertCodexAccountReady,
    readServiceTierOverride,
    normalizeServiceTierForCapability,
    createTaskCodeReviewPrompt,
    taskPushPromptContent,
    buildTaskPushLayoutForTask,
    taskPushTrustedAttachmentRoots,
    inspectTaskPushAttachment,
    inspectTaskPushAttachments,
    normalizeTaskPushAttachments,
    normalizeTaskPushSupplementalAttachments,
    listTaskPushAncestors,
    resolveTaskPushCurrentConversationState,
    resolveTaskPushParentContextState,
    resolveTaskPushRelatedContextState,
    resolveTaskPushContextState,
    parseTaskPushSelectionStringArray,
    parseTaskPushContextSelections,
    resolveSelectedTaskPushContext,
    mergeTaskPushAttachmentInputs,
    prepareWorkManagementRuntimeStart,
    invokeWorkManagementRuntimeStart,
    finalizeWorkManagementRuntimeStart,
    startTaskNativeConversation,
    stopRunningTaskRuntimeSessions,
    transitionTaskStatus,
    publishTaskStatusChanged,
    publishRuntimeSessionEvent,
    publishRuntimeLogEvent,
    publishRuntimeSessionEnded,
    parseTaskSourceContext,
    findProjectByRef,
    moveTaskTowardRunning,
    moveTaskToPushedManagementStatus,
    moveTaskToWaitingConfirmation,
    moveTaskToCancelled,
    parseTelegramLogsArgs,
    listTaskRuntimeSessions,
    collectRecentTaskRuntimeLogRows,
    formatTelegramTaskLogs,
    exportTelegramTaskLogs,
    waitForRuntimeSessionExit,
    collectRuntimeAnswer,
    formatTelegramTaskDiff,
    formatTelegramTaskDiffAfterConfirmation,
    requireTelegramPollingService,
  };
}

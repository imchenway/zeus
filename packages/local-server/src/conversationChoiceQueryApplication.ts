import { ConversationSearchApplication } from './conversationSearchApplication.js';
import { isAcpAgentKind } from '@zeus/ai-runtime';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { compareConversationWorkStartedDesc } from '@zeus/shared';
import { parseModelRef } from '@zeus/ai-runtime';
import {
  isInFlightSubmission,
  type ConversationAttentionKind,
  type ConversationMessageSearchIndex,
  type ConversationRepository,
  type ConversationRuntimeRepository,
  type ConversationSnapshotV2Repository,
  type ConversationServerRequestRepository,
  type ConversationSubmissionRepository,
  type ConversationTurnRepository,
  type ProjectRepository,
  type TaskRepository,
  type TaskWorkspaceRepository,
  type ZeusConversationRecord,
  type ZeusTaskWorkspaceRecord,
} from '@zeus/storage';
import { automationAgentContextFromRelation } from './automationAgentDynamicTools.js';

export type ProjectConversationAttentionState = 'idle' | 'running' | 'unread' | 'completed' | 'failed' | 'interrupted' | 'reply_required';

type ChoiceSubmission = ReturnType<ConversationSubmissionRepository['listRecoverable']>[number];
type ChoiceTurn = ReturnType<ConversationTurnRepository['listInProgress']>[number];

export interface NativeConversationChoiceProjectionContext {
  /** 同批投影复用项目路径，避免逐条会话重复读取项目活跃聚合。 */
  projectLocalPath: string | null;
  /** 异步问题只影响侧栏注意力，不改变真实运行状态。 */
  pendingAsyncQuestionConversationIds: ReadonlySet<string>;
  pendingRequestKindByConversationId: ReadonlyMap<string, 'approval' | 'user_input'>;
  workspaceById: ReadonlyMap<string, ZeusTaskWorkspaceRecord>;
  recoverableSubmissionsByConversationId: ReadonlyMap<string, readonly ChoiceSubmission[]>;
  inProgressTurnsByConversationId: ReadonlyMap<string, readonly ChoiceTurn[]>;
  /** 有操作代理在队列中或正在执行的主会话身份。 */
  operationRunningConversationIds: ReadonlySet<string>;
  /** 列表批量读取时，未命中的会话没有交付冲突来源。 */
  deliveryConflictOrigins?: ReturnType<ConversationRepository['listDeliveryConflictOriginsByProject']>;
  /** 列表批量预读的最早提交、来源会话与时间元数据，消除逐条 N+1 查询。 */
  earliestSubmissionByConversationId?: ReadonlyMap<string, ChoiceSubmission>;
  sourceConversationIdByConversationId?: ReadonlyMap<string, string>;
  activityMetadataByConversationId?: ReadonlyMap<string, { activityAt: string; workStartedAt: string | null; hasMessages: boolean }>;
}

interface ConversationChoiceQueryPorts {
  /** 正文和异步问题状态复用持久历史 Repository，目录层只读取投影。 */
  snapshots: Pick<ConversationSnapshotV2Repository, 'pendingAsyncQuestionConversationIds'>;
  messageIndex: ConversationMessageSearchIndex;
  projects: Pick<ProjectRepository, 'list' | 'listArchived' | 'getById'>;
  tasks: Pick<TaskRepository, 'getById' | 'listByProject' | 'summariesByIds'>;
  conversations: Pick<
    ConversationRepository,
    'getById' | 'listSearchChoices' | 'getDeliveryConflictOrigin' | 'hasMessages' | 'listDeliveryConflictOriginsByProject' | 'listRecordsByProject' | 'listRecordsByTask' | 'listUnarchivedRecords' | 'meaningfulActivityAt' | 'workStartedAt'
  > &
    Partial<Pick<ConversationRepository, 'listActivityMetadataByIds'>>;
  requests: Pick<ConversationServerRequestRepository, 'listPending' | 'listPendingByConversation'>;
  submissions: Pick<ConversationSubmissionRepository, 'listRecoverable' | 'getEarliestCreatedByConversation' | 'getEarliestOperationIdentityByConversation' | 'getSourceConversationId'> &
    Partial<Pick<ConversationSubmissionRepository, 'listEarliestCreatedByConversations' | 'listSourceConversationIds'>>;
  turns: Pick<ConversationTurnRepository, 'listInProgress'>;
  subagents?: Pick<ConversationRuntimeRepository, 'getSubagent'>;
  workspaces: Pick<TaskWorkspaceRepository, 'listByProject' | 'getById'>;
  codexNativeEnabled: boolean;
  readOnlyValidation: boolean;
}

/**
 * 会话选择、侧边栏注意力与历史列表是同一只读投影。这里集中拥有投影规则，
 * HTTP、Dashboard 和 Command response 只消费结果，不能分别猜测 Provider 运行态。
 */
export class ConversationChoiceQueryApplication {
  readonly search: ConversationSearchApplication;
  constructor(private readonly ports: ConversationChoiceQueryPorts) {
    this.search = new ConversationSearchApplication(this, ports.messageIndex);
  }

  project(projectId: string) {
    return this.ports.projects.getById(projectId);
  }

  task(taskId: string) {
    return this.ports.tasks.getById(taskId);
  }

  /** 列表批量读取冲突来源及会话元数据，单条投影只查自己的归属。 */
  buildContext(projectId: string, batchDeliveryOrigins = false, conversationIds?: readonly string[]): NativeConversationChoiceProjectionContext {
    const pendingRequestKindByConversationId = new Map<string, 'approval' | 'user_input'>();
    for (const request of this.ports.requests.listPending()) {
      if (!pendingRequestKindByConversationId.has(request.conversationId)) {
        pendingRequestKindByConversationId.set(request.conversationId, request.requestKind === 'request_user_input' ? 'user_input' : 'approval');
      }
    }
    const recoverableSubmissionsByConversationId = new Map<string, ChoiceSubmission[]>();
    for (const submission of this.ports.submissions.listRecoverable()) {
      const entries = recoverableSubmissionsByConversationId.get(submission.conversationId) ?? [];
      entries.push(submission);
      recoverableSubmissionsByConversationId.set(submission.conversationId, entries);
    }
    const inProgressTurnsByConversationId = new Map<string, ChoiceTurn[]>();
    for (const turn of this.ports.turns.listInProgress()) {
      const entries = inProgressTurnsByConversationId.get(turn.conversationId) ?? [];
      entries.push(turn);
      inProgressTurnsByConversationId.set(turn.conversationId, entries);
    }
    /** 运行状态沿用已经批量读取的轮次和队列，归属只查活动会话。 */
    const operationRunningConversationIds = new Set<string>();
    const runningConversationIds = new Set([...inProgressTurnsByConversationId.keys(), ...[...recoverableSubmissionsByConversationId].filter(([, submissions]) => submissions.some(isInFlightSubmission)).map(([id]) => id)]);
    for (const id of runningConversationIds) {
      const owner = this.operationOwner(id);
      if (owner) operationRunningConversationIds.add(owner);
    }
    const batchEarliestSubmissions = conversationIds && this.ports.submissions.listEarliestCreatedByConversations ? this.ports.submissions.listEarliestCreatedByConversations(conversationIds) : undefined;
    const batchSourceConversationIds = conversationIds && this.ports.submissions.listSourceConversationIds ? this.ports.submissions.listSourceConversationIds(conversationIds) : undefined;
    const batchActivityMetadata = conversationIds && this.ports.conversations.listActivityMetadataByIds ? this.ports.conversations.listActivityMetadataByIds(conversationIds) : undefined;
    return {
      projectLocalPath: this.ports.projects.getById(projectId)?.localPath ?? null,
      pendingAsyncQuestionConversationIds: this.ports.snapshots.pendingAsyncQuestionConversationIds([projectId]),
      pendingRequestKindByConversationId,
      workspaceById: new Map(this.ports.workspaces.listByProject(projectId).map((workspace) => [workspace.id, workspace])),
      recoverableSubmissionsByConversationId,
      inProgressTurnsByConversationId,
      operationRunningConversationIds,
      ...(batchDeliveryOrigins ? { deliveryConflictOrigins: this.ports.conversations.listDeliveryConflictOriginsByProject(projectId) } : {}),
      ...(batchEarliestSubmissions ? { earliestSubmissionByConversationId: batchEarliestSubmissions } : {}),
      ...(batchSourceConversationIds ? { sourceConversationIdByConversationId: batchSourceConversationIds } : {}),
      ...(batchActivityMetadata ? { activityMetadataByConversationId: batchActivityMetadata } : {}),
    };
  }

  listProjectChoices(projectId: string) {
    const records = this.ports.conversations.listRecordsByProject(projectId);
    const context = this.buildContext(
      projectId,
      true,
      records.map((conversation) => conversation.id),
    );
    return records
      .filter((conversation) => this.isVisibleProjectConversation(conversation, context))
      .sort(compareConversationStageUpdatedDesc)
      .map((conversation) => this.toChoice(conversation, context))
      .sort(compareConversationWorkStartedDesc);
  }

  listTaskChoices(taskId: string, projectId: string) {
    const records = [...this.ports.conversations.listRecordsByTask(taskId), ...this.ports.conversations.listRecordsByTask(taskId, { archived: true })].filter((conversation) => conversation.projectId === projectId);
    const context = this.buildContext(
      projectId,
      true,
      records.map((conversation) => conversation.id),
    );
    return this.toTaskSnapshot(
      taskId,
      projectId,
      records
        .filter((conversation) => this.isMeaningfulTaskHistoryItem(conversation, context))
        .sort(compareConversationStageUpdatedDesc)
        .map((conversation) => this.toChoice(conversation, context)),
    );
  }

  buildProjectGroups(projectId: string, options: { includeArchived?: boolean } = {}) {
    // 侧边栏与后台轮询按需只读取未归档会话；任务详情通过单任务接口按需拉取归档历史。
    const records =
      options.includeArchived === false
        ? this.ports.conversations.listRecordsByProject(projectId)
        : [...this.ports.conversations.listRecordsByProject(projectId), ...this.ports.conversations.listRecordsByProject(projectId, { archived: true })];
    const context = this.buildContext(
      projectId,
      true,
      records.map((conversation) => conversation.id),
    );
    const projectChoices: ReturnType<ConversationChoiceQueryApplication['toChoice']>[] = [];
    const taskChoices = new Map<string, ReturnType<ConversationChoiceQueryApplication['toChoice']>[]>();
    for (const conversation of records) {
      if (conversation.taskId === null) {
        if (this.isVisibleProjectConversation(conversation, context)) projectChoices.push(this.toChoice(conversation, context));
        continue;
      }
      if (!this.isMeaningfulTaskHistoryItem(conversation, context)) continue;
      const choices = taskChoices.get(conversation.taskId) ?? [];
      choices.push(this.toChoice(conversation, context));
      taskChoices.set(conversation.taskId, choices);
    }
    const sortedProjectChoices = projectChoices.sort(compareConversationWorkStartedDesc);
    return {
      projectId,
      projectChoices: { projectId, choices: sortedProjectChoices },
      tasks: this.ports.tasks.summariesByIds(projectId, [...taskChoices.keys()]),
      taskChoicesByTaskId: Object.fromEntries([...taskChoices].map(([taskId, choices]) => [taskId, this.toTaskSnapshot(taskId, projectId, choices, false)])),
    };
  }

  /** 归档列表按项目复用运行态投影上下文与批量元数据，避免随归档会话数量触发 N+1 查询。 */
  listArchivedChoices() {
    const choices: ReturnType<ConversationChoiceQueryApplication['toChoice']>[] = [];
    for (const project of [...this.ports.projects.list(), ...this.ports.projects.listArchived()]) {
      const archived = this.ports.conversations.listRecordsByProject(project.id, { archived: true });
      if (archived.length === 0) continue;
      const context = this.buildContext(
        project.id,
        true,
        archived.map((conversation) => conversation.id),
      );
      const history = archived.filter((conversation) => (conversation.taskId !== null ? this.isMeaningfulTaskHistoryItem(conversation, context) : this.isProjectHistoryItem(conversation, context)));
      if (history.length === 0) continue;
      choices.push(...history.map((conversation) => this.toChoice(conversation, context)));
    }
    return choices.sort(compareConversationWorkStartedDesc);
  }

  toChoice(conversation: ZeusConversationRecord, context: NativeConversationChoiceProjectionContext = this.buildContext(conversation.projectId)) {
    const state = this.projectState(conversation, context);
    const summary = this.toSummary(conversation, context);
    // 运行轮次使用已下发的模型。下轮选择只影响后续执行，不覆盖当前轮次。
    const active =
      context.inProgressTurnsByConversationId.get(conversation.id)?.some((turn) => turn.providerTurnId || turn.nativeRunId) ||
      context.recoverableSubmissionsByConversationId.get(conversation.id)?.some((submission) => submission.status === 'active');
    const nextModel = !active && !conversation.archived && conversation.transportKind === 'codex_native' ? parseJsonObject(conversation.nextTurnSettingsJson).model : undefined;
    const selected = typeof nextModel === 'string' && nextModel.trim() ? nextModel.trim() : null;
    const reference = parseModelRef(selected ?? (!summary.model.sourceId ? (summary.model.id ?? '') : ''));
    const agent = conversation.agentKind ?? conversation.providerId;
    const sourceId = summary.model.sourceId ?? (agent === 'codex' || agent === 'copilot' || isAcpAgentKind(agent) ? agent : null);
    return {
      ...summary,
      /** 当前列表展示身份独立于可供恢复使用的历史模型。 */
      displayModel: { sourceId: reference?.sourceId ?? sourceId, id: reference?.modelId ?? selected ?? summary.model.id },
      /** 单条会话刷新与完整目录共用持久化的列表范围。 */
      listingScope: conversation.listingScope,
      listRuntimeState: state.runtimeState,
      operationAgentRunning: context.operationRunningConversationIds.has(conversation.id),
      taskRunStatus: state.taskRunStatus,
      // 正式数据库副本中的原生会话只允许历史投影；列表本身就必须显式禁用恢复。
      // failed 只表示最近轮次失败；用户明确续发时仍由 Coordinator 核对 Provider 安全边界，closed 才永久不可续接。
      resumable: !this.ports.readOnlyValidation && conversation.transportKind === 'codex_native' && !conversation.archived && conversation.providerState !== 'closed',
      readOnly: this.ports.readOnlyValidation || conversation.transportKind === 'legacy_cli',
    };
  }

  attentionByProject(projectIds: readonly string[]): Record<string, ProjectConversationAttentionState> {
    /** 未回答的异步问题跨页面保留提醒，不依赖消息是否已读。 */
    const pendingAsyncQuestionConversationIds = this.ports.snapshots.pendingAsyncQuestionConversationIds(projectIds);
    const targetProjectIds = new Set(projectIds);
    const states = new Map<string, ProjectConversationAttentionState>(projectIds.map((projectId) => [projectId, 'idle']));
    const pendingRequestConversationIds = new Set(this.ports.requests.listPending().map((request) => request.conversationId));
    const runningSubmissionConversationIds = new Set(
      this.ports.submissions
        .listRecoverable()
        .filter(isInFlightSubmission)
        .map((submission) => submission.conversationId),
    );
    for (const conversation of this.ports.conversations.listUnarchivedRecords()) {
      if (!targetProjectIds.has(conversation.projectId) || this.isEphemeral(conversation)) continue;
      const replyRequired = pendingRequestConversationIds.has(conversation.id) || pendingAsyncQuestionConversationIds.has(conversation.id) || conversation.providerState === 'waiting' || conversation.stage === 'waiting_user';
      const legacyRuntimeRunning = conversation.transportKind === 'legacy_cli' && (conversation.status === 'starting' || conversation.status === 'running');
      const running = runningSubmissionConversationIds.has(conversation.id) || conversation.providerState === 'binding' || conversation.providerState === 'active' || legacyRuntimeRunning;
      // 内部操作的结果由主会话呈现，内部轮次只为项目贡献进行中状态。
      if (conversation.listingScope === 'subagent_internal' && this.operationOwner(conversation.id)) {
        if (running && states.get(conversation.projectId) === 'idle') states.set(conversation.projectId, 'running');
        continue;
      }
      if (replyRequired) {
        states.set(conversation.projectId, 'reply_required');
      } else if (states.get(conversation.projectId) !== 'reply_required' && conversation.attentionUnread) {
        const attentionState = toAttentionState(conversation.attentionKind);
        if (attentionPriority(attentionState) > attentionPriority(states.get(conversation.projectId) ?? 'idle')) states.set(conversation.projectId, attentionState);
      } else if (running && states.get(conversation.projectId) === 'idle') {
        states.set(conversation.projectId, 'running');
      }
    }
    return Object.fromEntries(states);
  }

  unreadCountByProject(projectIds: readonly string[]): Record<string, number> {
    const targetProjectIds = new Set(projectIds);
    const counts = new Map<string, number>(projectIds.map((projectId) => [projectId, 0]));
    for (const conversation of this.ports.conversations.listUnarchivedRecords()) {
      if (!targetProjectIds.has(conversation.projectId) || !conversation.attentionUnread || this.isEphemeral(conversation)) continue;
      if (conversation.listingScope === 'subagent_internal' && this.operationOwner(conversation.id)) continue;
      counts.set(conversation.projectId, (counts.get(conversation.projectId) ?? 0) + 1);
    }
    return Object.fromEntries(counts);
  }

  /** 内部操作代理将用户可见的结果交回此会话。 */
  private operationOwner(conversationId: string): string | undefined {
    return automationAgentContextFromRelation(this.ports.subagents?.getSubagent(conversationId))?.ownerConversationId;
  }

  listTaskHistory(taskId: string, projectId: string): ZeusConversationRecord[] {
    return [...this.ports.conversations.listRecordsByTask(taskId), ...this.ports.conversations.listRecordsByTask(taskId, { archived: true })]
      .filter((conversation) => conversation.projectId === projectId && this.isMeaningfulTaskHistoryItem(conversation))
      .sort(compareConversationStageUpdatedDesc);
  }

  private listProjectHistory(projectId: string): ZeusConversationRecord[] {
    return this.ports.conversations
      .listRecordsByProject(projectId)
      .filter((conversation) => this.isVisibleProjectConversation(conversation))
      .sort(compareConversationStageUpdatedDesc);
  }

  /** 只投影可见目录字段，回送一页结果时也复用相同查询复核其归属。 */
  searchChoices(projectId: string, ids?: readonly string[]) {
    return new Map(this.ports.conversations.listSearchChoices(projectId, ids).map(({ taskTitle, ...conversation }) => [conversation.id, { conversation, taskTitle }]));
  }

  /** 会话活动时间只为元数据命中的条目读取，正文命中由消息自身的时间排序。 */
  searchActivityTimes(ids: string[]) {
    const metadata = this.ports.conversations.listActivityMetadataByIds?.(ids);
    if (metadata) return new Map(Array.from(metadata, ([id, value]) => [id, value.activityAt]));
    return new Map(ids.map((id) => [id, this.ports.conversations.meaningfulActivityAt(id)]));
  }

  searchConversationVisible(projectId: string, conversationId: string): boolean {
    return this.searchChoices(projectId, [conversationId]).has(conversationId);
  }

  private isVisibleProjectConversation(conversation: ZeusConversationRecord, context?: NativeConversationChoiceProjectionContext): boolean {
    return !conversation.archived && this.isProjectHistoryItem(conversation, context);
  }

  private isProjectHistoryItem(conversation: ZeusConversationRecord, context?: NativeConversationChoiceProjectionContext): boolean {
    return conversation.taskId !== null || !this.isEphemeral(conversation, context);
  }

  /**
   * 用户主动归档的会话必须始终保留恢复入口，即使它在首次外发前取消了提交。
   * 只有未归档、Provider 从未绑定且首次提交已被取消/删除的原生壳才不进入任务历史。
   */
  private isMeaningfulTaskHistoryItem(conversation: ZeusConversationRecord, context?: NativeConversationChoiceProjectionContext): boolean {
    if (conversation.archived) return true;
    if (conversation.transportKind !== 'codex_native' || conversation.providerThreadId?.trim()) return true;
    const firstSubmission = context?.earliestSubmissionByConversationId ? context.earliestSubmissionByConversationId.get(conversation.id) : this.ports.submissions.getEarliestCreatedByConversation(conversation.id);
    const activity = context?.activityMetadataByConversationId?.get(conversation.id);
    const hasMessages = activity ? activity.hasMessages : this.ports.conversations.hasMessages(conversation.id);
    return hasMessages || Boolean(firstSubmission && firstSubmission.status !== 'cancelled' && firstSubmission.status !== 'deleted');
  }

  private isEphemeral(conversation: Pick<ZeusConversationRecord, 'id'>, context?: NativeConversationChoiceProjectionContext): boolean {
    const firstSubmission = context?.earliestSubmissionByConversationId ? context.earliestSubmissionByConversationId.get(conversation.id) : this.ports.submissions.getEarliestCreatedByConversation(conversation.id);
    const contextPayload = firstSubmission ? parseJsonObject(firstSubmission.inputJson).context : undefined;
    return isRecord(contextPayload) && contextPayload.ephemeral === true;
  }

  private toTaskSnapshot(taskId: string, projectId: string, choices: ReturnType<ConversationChoiceQueryApplication['toChoice']>[], includeItems = true) {
    const sortedChoices = [...choices].sort(compareConversationWorkStartedDesc);
    return {
      taskId,
      projectId,
      hasHistory: sortedChoices.length > 0,
      requiresChoice: sortedChoices.length > 0,
      choices: sortedChoices,
      ...(includeItems ? { items: sortedChoices } : {}),
    };
  }

  toSummary(conversation: ZeusConversationRecord, context: NativeConversationChoiceProjectionContext = this.buildContext(conversation.projectId)) {
    const pendingRequestKind = context.pendingRequestKindByConversationId.get(conversation.id) ?? null;
    const firstSubmission = context.earliestSubmissionByConversationId ? context.earliestSubmissionByConversationId.get(conversation.id) : this.ports.submissions.getEarliestCreatedByConversation(conversation.id);
    const execution = firstSubmission ? parseJsonObject(firstSubmission.inputJson).context : undefined;
    const projectPath = context.projectLocalPath;
    const workspace = conversation.workspaceId ? (context.workspaceById.get(conversation.workspaceId) ?? this.ports.workspaces.getById(conversation.workspaceId)) : undefined;
    const executionPath = isRecord(execution) && typeof execution.projectLocalPath === 'string' ? execution.projectLocalPath : (workspace?.worktreePath ?? projectPath ?? null);
    const relativeWorktreePath = projectPath && executionPath ? relative(join(dirname(resolve(projectPath)), '.zeus-worktrees'), resolve(executionPath)) : null;
    const managedWorktree = relativeWorktreePath !== null && relativeWorktreePath !== '' && relativeWorktreePath !== '..' && !relativeWorktreePath.startsWith('../') && !isAbsolute(relativeWorktreePath);
    const workspaceMode: 'direct' | 'worktree' | null =
      isRecord(execution) && (execution.executionWorkspaceMode === 'direct' || execution.executionWorkspaceMode === 'worktree')
        ? execution.executionWorkspaceMode
        : conversation.workspaceId || conversation.environmentId || managedWorktree
          ? 'worktree'
          : projectPath && executionPath && resolve(projectPath) === resolve(executionPath)
            ? 'direct'
            : null;

    /** 同一投影只读取一次交付关联，任务和交付入口使用同一来源。 */
    const deliveryOrigin = context.deliveryConflictOrigins ? context.deliveryConflictOrigins.get(conversation.id) : this.ports.conversations.getDeliveryConflictOrigin(conversation.id);
    const sourceConversationId = context.sourceConversationIdByConversationId ? (context.sourceConversationIdByConversationId.get(conversation.id) ?? null) : this.ports.submissions.getSourceConversationId(conversation.id);
    const creationOperationIdentity = context.earliestSubmissionByConversationId ? (firstSubmission?.idempotencyKey ?? null) : this.ports.submissions.getEarliestOperationIdentityByConversation(conversation.id);
    const activity = context.activityMetadataByConversationId?.get(conversation.id);
    return {
      id: conversation.id,
      sourceConversationId,
      workspaceMode,
      executionPath,
      /** 列表与创建回执共用持久创建身份，使提前到达的真实会话归入同一次推送。 */
      creationOperationIdentity,
      projectId: conversation.projectId,
      taskId: conversation.taskId ?? deliveryOrigin?.taskId ?? null,
      /** 交付按钮和快捷键返回原运行，不从冲突隔离目录另建交付。 */
      deliverySourceConversationId: deliveryOrigin?.conversationId ?? null,
      workspaceId: conversation.workspaceId,
      environmentId: conversation.environmentId,
      workspace: conversation.workspaceId ? (context.workspaceById.get(conversation.workspaceId) ?? this.ports.workspaces.getById(conversation.workspaceId) ?? null) : null,
      title: conversation.title,
      summary: conversation.summary,
      status: conversation.status,
      stage: conversation.stage,
      stageUpdatedAt: conversation.stageUpdatedAt,
      transportKind: conversation.transportKind,
      providerId: conversation.providerId,
      providerThreadId: conversation.providerThreadId,
      contextCapacityTokens: conversation.contextCapacityTokens,
      providerModel: conversation.providerModel,
      providerState: conversation.providerState,
      legacySourceConversationId: conversation.legacySourceConversationId,
      permissionMode: conversation.permissionMode,
      collaborationMode: conversation.collaborationMode,
      hasUnreadAttention: conversation.attentionUnread,
      hasPendingAsyncQuestion: context.pendingAsyncQuestionConversationIds.has(conversation.id),
      attentionKind: conversation.attentionKind,
      attentionRevision: conversation.attentionRevision,
      attentionTurnId: conversation.attentionTurnId,
      attentionUpdatedAt: conversation.attentionUpdatedAt,
      pendingRequestKind,
      provider: { id: conversation.providerId, threadId: conversation.providerThreadId, model: conversation.providerModel, state: conversation.providerState },
      agent: {
        kind: conversation.agentKind,
        transport: conversation.agentTransport,
        supportStatus:
          conversation.agentKind === 'codex' && this.ports.codexNativeEnabled ? 'verified' : conversation.agentKind === 'pi' || conversation.agentKind === 'copilot' || isAcpAgentKind(conversation.agentKind) ? 'experimental' : 'unavailable',
        capabilitySnapshotId: conversation.capabilitySnapshotId,
      },
      model: { sourceId: conversation.modelSourceId, id: conversation.modelId ?? conversation.providerModel },
      nativeSession: { id: conversation.nativeSessionId ?? conversation.providerThreadId, path: conversation.nativeSessionPath ?? conversation.providerThreadPath },
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      activityAt: activity ? activity.activityAt : this.ports.conversations.meaningfulActivityAt(conversation.id),
      /** 项目与会话导航共用发起时间，后台状态和历史补齐不推进排序。 */
      workStartedAt: activity ? activity.workStartedAt : this.ports.conversations.workStartedAt(conversation.id),
      archived: conversation.archived,
    };
  }

  private projectState(conversation: ZeusConversationRecord, context: NativeConversationChoiceProjectionContext) {
    if (conversation.transportKind !== 'codex_native') return { runtimeState: 'legacy_readonly' as const, taskRunStatus: 'legacy_readonly' as const };
    const providerState = `${conversation.providerState ?? ''}`.toLowerCase();
    const recordState = conversation.status.toLowerCase();
    if (providerState.includes('failed') || providerState.includes('error') || recordState.includes('failed') || recordState.includes('error')) return { runtimeState: 'error' as const, taskRunStatus: 'failed' as const };
    const submissions = context.recoverableSubmissionsByConversationId.get(conversation.id) ?? [];
    const pendingRequestKind = context.pendingRequestKindByConversationId.get(conversation.id);
    if (providerState === 'archived') {
      const queued = submissions.some((submission) => (submission.status === 'queued' || submission.status === 'paused') && !submission.providerTurnId);
      return queued ? { runtimeState: 'queued' as const, taskRunStatus: 'running' as const } : { runtimeState: 'ready' as const, taskRunStatus: 'idle' as const };
    }
    // `conversation_plan_actions` 与普通 server request 使用不同的持久表，但都会同步
    // 到同一个权威会话阶段。列表只消费该持久投影，避免为计划确认再增加一套接口字段。
    if (conversation.stage === 'waiting_user') return { runtimeState: 'pending_user_input' as const, taskRunStatus: 'waiting_user' as const };
    if (conversation.stage === 'waiting_approval') return { runtimeState: 'pending_approval' as const, taskRunStatus: 'waiting_approval' as const };
    const activeTurn = [...(context.inProgressTurnsByConversationId.get(conversation.id) ?? [])].reverse().find((turn) => (turn.status === 'running' || turn.status === 'dispatching' || turn.status === 'waiting') && turn.providerTurnId);
    if (activeTurn) {
      if (activeTurn.status === 'waiting' && pendingRequestKind === 'user_input') return { runtimeState: 'pending_user_input' as const, taskRunStatus: 'waiting_user' as const };
      if (activeTurn.status === 'waiting' && pendingRequestKind === 'approval') return { runtimeState: 'pending_approval' as const, taskRunStatus: 'waiting_approval' as const };
      return { runtimeState: 'streaming' as const, taskRunStatus: 'running' as const };
    }
    const paused = submissions.filter((submission) => submission.status === 'paused');
    if (paused.some((submission) => submission.pausedReason === 'runtime_rejected'))
      return {
        runtimeState: 'error' as const,
        taskRunStatus: 'failed' as const,
      };
    if (paused.some((submission) => submission.pausedReason === 'recovery_required') || providerState === 'paused') return { runtimeState: 'paused' as const, taskRunStatus: 'paused' as const };
    if (paused.length > 0 && !paused.every((submission) => submission.pausedReason === 'user_confirmation')) return { runtimeState: 'paused' as const, taskRunStatus: 'paused' as const };
    if (pendingRequestKind === 'user_input') return { runtimeState: 'pending_user_input' as const, taskRunStatus: 'waiting_user' as const };
    if (pendingRequestKind === 'approval') return { runtimeState: 'pending_approval' as const, taskRunStatus: 'waiting_approval' as const };
    if (submissions.some((submission) => submission.status === 'dispatching' || submission.status === 'active')) return { runtimeState: 'streaming' as const, taskRunStatus: 'running' as const };
    if (submissions.some((submission) => submission.status === 'queued')) return { runtimeState: 'queued' as const, taskRunStatus: 'running' as const };
    return { runtimeState: 'ready' as const, taskRunStatus: 'idle' as const };
  }
}

export function compareConversationStageUpdatedDesc(left: Pick<ZeusConversationRecord, 'id' | 'stageUpdatedAt' | 'createdAt'>, right: Pick<ZeusConversationRecord, 'id' | 'stageUpdatedAt' | 'createdAt'>): number {
  return right.stageUpdatedAt.localeCompare(left.stageUpdatedAt) || right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id);
}

function toAttentionState(kind: ConversationAttentionKind): ProjectConversationAttentionState {
  return kind === 'none' ? 'unread' : kind;
}

function attentionPriority(state: ProjectConversationAttentionState): number {
  if (state === 'reply_required') return 6;
  if (state === 'failed' || state === 'interrupted') return 5;
  if (state === 'completed') return 4;
  if (state === 'unread') return 3;
  if (state === 'running') return 2;
  return 1;
}

function parseJsonObject(value: string | null): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

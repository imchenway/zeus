import type { ConversationSystemMessage, ConversationSystemMessageInput, ConversationSystemMessagePage, FileReview } from '@zeus/shared';
import type { SendConversationMessageResult } from './conversationContracts.js';
import type { ConversationNavigationSnapshot, ConversationSearchChoice, ConversationSearchPage } from '@zeus/shared';
import type { ConversationHistoryItem } from '../conversations/conversationContracts.js';
import type {
  ArchivedConversationChoicesSnapshot,
  CodexConversationCapabilities,
  ConversationResourcePreview,
  NativeCollaborationMode,
  NativeConversationAttachment,
  NativeConversationChangeFileV2Item,
  NativeConversationChangeSetV2Summary,
  NativeConversationChoice,
  NativeConversationChoicesSnapshot,
  NativeConversationContentV2Page,
  NativeConversationEventPage,
  NativeConversationModelHistoryV2Item,
  NativeConversationProcessV2Item,
  NativeConversationReadableSnapshot,
  NativeConversationExecutionContext,
  NativeConversationResourceV2Item,
  NativeConversationSnapshotV2Page,
  NativeConversationStartDispatchResult,
  NativeConversationToolResultPage,
  NativeConversationTranscriptPlacementBatch,
  NativeGoalResponse,
  NativeNextTurnSettings,
  NativeOperationAcceptance,
  NativePendingInteractionsSnapshot,
  NativePendingRequest,
  NativePermissionMode,
  NativePlanImplementationResponseAcceptance,
  NativeProjectConversationChoicesSnapshot,
  NativeQueueSnapshot,
  NativeSubmissionReceipt,
  NativeSessionMetricsSnapshot,
  NativeSubagentListSnapshot,
  NativeSubagentThreadSnapshot,
  SendNativeMessageRequest,
  StartNativeConversationRequest,
  StartProjectConversationRequest,
  TurnChangeSet,
  TurnChangeSetOperationResult,
} from '../../session/sessionTypes.js';
import type { ZeusRealtimeEvent } from '../../transport/dashboardClientContracts.js';
import type { NativeProjectConversationChoiceGroupsSnapshot } from './conversationContracts.js';
import { jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';
import { buildConversationCommandRequest, conversationClientCommandTypes } from './conversationCommandClient.js';
import { buildConversationDispatchCommandRequest, conversationDispatchClientCommandTypes, forgetConversationDispatchCommandRequest } from './conversationDispatchCommandClient.js';
import { buildConversationStartCommandRequest, conversationStartClientCommandTypes } from './conversationStartCommandClient.js';

export interface ConversationApiClient {
  /** 分页读取 Zeus 系统消息，不请求模型历史。 */
  loadConversationSystemMessages(projectId: string, conversationId: string, cursor?: string): Promise<ConversationSystemMessagePage>;
  /** 通过公开命令保存系统消息及其恢复事实。 */
  saveConversationSystemMessage(projectId: string, conversationId: string, input: ConversationSystemMessageInput): Promise<ConversationSystemMessage>;
  /** 自动建议只提交轮次身份；主动润色才传草稿，模型和历史由服务端读取。 */
  generateInputSuggestion: (input: import('@zeus/shared').InputSuggestionRequest, signal: AbortSignal, diagnosticId?: string) => Promise<import('@zeus/shared').InputSuggestionResult>;
  /** 只读取 Core 的持久自动建议，断开此请求不会取消生成。 */
  loadAutomaticInputSuggestion: (projectId: string, conversationId: string, signal: AbortSignal) => Promise<{ suggestion: import('@zeus/shared').AutomaticInputSuggestionState | null }>;
  /** 当前会话或配置恢复时幂等登记任务，持续读取状态本身不产生用量。 */
  ensureAutomaticInputSuggestion: (projectId: string, conversationId: string, signal: AbortSignal) => Promise<{ ok: boolean }>;
  /** 明确取消绑定原轮次，旧窗口不能取消新回复的建议。 */
  dismissAutomaticInputSuggestion: (projectId: string, conversationId: string, completedTurnId: string, signal: AbortSignal) => Promise<{ ok: boolean }>;
  /** 读取全部用户发言目录，不拉取正文。 */
  loadConversationNavigation: (projectId: string, conversationId: string) => Promise<ConversationNavigationSnapshot>;
  /** 读取旧会话正文，保留已有历史查看行为。 */
  loadLegacyConversation: (projectId: string, conversationId: string) => Promise<ConversationHistoryItem>;
  /** 向既有普通会话发送消息。 */
  sendConversationMessage: (projectId: string, conversationId: string, content: string) => Promise<SendConversationMessageResult>;
  loadArchivedConversations: () => Promise<ArchivedConversationChoicesSnapshot>;
  loadProjectConversationChoices: (projectId: string) => Promise<NativeProjectConversationChoicesSnapshot>;
  loadProjectConversationChoiceGroups: (projectId: string, options?: { includeArchived?: boolean }) => Promise<NativeProjectConversationChoiceGroupsSnapshot>;
  /** 按旧调用契约返回持久正文命中的会话身份。 */
  searchConversationContent: (projectId: string, query: string, options?: { signal?: AbortSignal }) => Promise<{ conversationIds: string[]; skipped: boolean }>;
  /** 分页搜索会话或单个会话内的消息，扫描未完成时使用同一接口续读。 */
  searchConversationPage: (projectId: string, query: string, options: { view: 'groups' | 'messages'; conversationId?: string; cursor?: string; signal: AbortSignal }) => Promise<ConversationSearchPage<ConversationSearchChoice>>;
  /** 关闭或替换查询时释放 Core 暂存的匹配结果。 */
  releaseConversationSearch: (projectId: string, cursor: string) => Promise<void>;
  startProjectConversation: (projectId: string, input: StartProjectConversationRequest, onDispatch?: () => void) => Promise<NativeConversationStartDispatchResult>;
  loadTaskConversationChoices: (taskId: string) => Promise<NativeConversationChoicesSnapshot>;
  loadCodexConversationCapabilities: (projectId: string) => Promise<CodexConversationCapabilities>;
  startNativeConversation: (taskId: string, input: StartNativeConversationRequest, onDispatch?: () => void) => Promise<NativeConversationStartDispatchResult>;
  /** 一次取得同一事件进度下的会话结构与消息尾页。 */
  loadNativeConversationReadableSnapshot: (projectId: string, conversationId: string, options?: { signal?: AbortSignal }) => Promise<NativeConversationReadableSnapshot>;
  loadNativeConversationSessionMetrics: (projectId: string, conversationId: string) => Promise<NativeSessionMetricsSnapshot>;
  /** 按需读取完整会话明细，关闭浮层时允许取消请求。 */
  loadNativeConversationInformation: (projectId: string, conversationId: string, signal?: AbortSignal) => Promise<import('@zeus/shared').ConversationInformation>;
  /** 有界核对已加载条目的持久位置代次。 */
  loadNativeConversationTranscriptPlacements: (projectId: string, conversationId: string, entryIds: string[], expectedOrderEpoch?: number) => Promise<NativeConversationTranscriptPlacementBatch>;
  /** 单独刷新执行现场，避免命令事件触发正文重载。 */
  loadNativeConversationExecutionContext: (projectId: string, conversationId: string) => Promise<NativeConversationExecutionContext>;
  loadNativeConversationModelHistoryV2: (
    projectId: string,
    conversationId: string,
    options?: { cursor?: string; limit?: number; byteLimit?: number; direction?: 'forward' | 'tail' },
  ) => Promise<NativeConversationSnapshotV2Page<NativeConversationModelHistoryV2Item>>;
  loadNativeConversationTurnModelHistoryV2: (
    projectId: string,
    conversationId: string,
    turnId: string,
    options?: { cursor?: string; direction?: 'forward' | 'tail'; limit?: number; byteLimit?: number },
  ) => Promise<NativeConversationSnapshotV2Page<NativeConversationModelHistoryV2Item>>;
  loadNativeConversationProcessV2: (
    projectId: string,
    conversationId: string,
    turnId: string,
    options?: { cursor?: string; direction?: 'forward' | 'tail'; limit?: number; byteLimit?: number; kind?: NativeConversationProcessV2Item['kind']; afterEntryId?: string; beforeEntryId?: string },
  ) => Promise<NativeConversationSnapshotV2Page<NativeConversationProcessV2Item>>;
  loadNativeConversationResourcesV2: (
    projectId: string,
    conversationId: string,
    options?: { cursor?: string; direction?: 'forward' | 'tail'; limit?: number; byteLimit?: number; signal?: AbortSignal; recoverEntryIds?: readonly string[] },
  ) => Promise<NativeConversationSnapshotV2Page<NativeConversationResourceV2Item>>;
  loadNativeConversationChangeSetV2: (projectId: string, conversationId: string, turnId: string) => Promise<NativeConversationChangeSetV2Summary>;
  loadNativeConversationChangeFilesV2: (
    projectId: string,
    conversationId: string,
    turnId: string,
    changeSetId: string,
    options?: { cursor?: string; limit?: number; byteLimit?: number },
  ) => Promise<NativeConversationSnapshotV2Page<NativeConversationChangeFileV2Item>>;
  loadNativeConversationContentV2: (projectId: string, conversationId: string, handle: string, options?: { offset?: number; byteLimit?: number }) => Promise<NativeConversationContentV2Page>;
  loadNativeConversationToolResult: (projectId: string, conversationId: string, handle: string, options?: { offset?: number; limit?: number }) => Promise<NativeConversationToolResultPage>;
  loadNativeConversationQueueV2: (projectId: string, conversationId: string) => Promise<NativeQueueSnapshot>;
  loadNativeSubmissionReceipt: (projectId: string, conversationId: string, submissionId: string) => Promise<NativeSubmissionReceipt>;
  loadNativeConversationEvents: (projectId: string, conversationId: string, options: { afterSequence: number; limit?: number; byteLimit?: number; syncStreamGeneration?: string }) => Promise<NativeConversationEventPage>;
  loadNativePendingRequests: (projectId: string, conversationId: string) => Promise<NativePendingInteractionsSnapshot>;
  loadNativeSubagents: (projectId: string, conversationId: string) => Promise<NativeSubagentListSnapshot>;
  loadNativeSubagentThread: (projectId: string, conversationId: string, threadId: string) => Promise<NativeSubagentThreadSnapshot>;
  loadNativeConversationChoice: (projectId: string, conversationId: string, from?: 'search') => Promise<NativeConversationChoice>;
  archiveNativeConversation: (projectId: string, conversationId: string, options?: { confirmWorktreeCleanup?: boolean }) => Promise<ConversationHistoryItem>;
  restoreConversationArchive: (projectId: string, conversationId: string) => Promise<ConversationHistoryItem>;
  loadConversationResourcePreview: (projectId: string, conversationId: string, resourceId: string, part?: 'content') => Promise<ConversationResourcePreview>;
  /** 正文显示后读取同一已登记文件的 Git 状态与差异。 */
  loadConversationResourceReview: (projectId: string, conversationId: string, resourceId: string) => Promise<FileReview | null>;
  loadTurnChangeFilePreview: (projectId: string, conversationId: string, turnId: string, changeSetId: string, fileId: string) => Promise<ConversationResourcePreview>;
  loadTurnChangeSet: (projectId: string, conversationId: string, turnId: string) => Promise<TurnChangeSet>;
  operateTurnChangeSet: (
    projectId: string,
    conversationId: string,
    turnId: string,
    action: 'undo' | 'reapply',
    input: { changeSetId: string; expectedState: 'applied' | 'undone'; idempotencyKey: string },
  ) => Promise<TurnChangeSetOperationResult>;
  acknowledgeNativeConversationAttention: (projectId: string, conversationId: string, expectedRevision: number) => Promise<{ acknowledged: boolean; conversation: NativeConversationChoice }>;
  /** 重命名会话 */
  renameConversation: (projectId: string, conversationId: string, title: string) => Promise<NativeConversationChoice>;
  restoreArchivedNativeConversation: (projectId: string, conversationId: string) => Promise<{ acknowledged: true }>;
  updateNativePermissionMode: (projectId: string, conversationId: string, permissionMode: NativePermissionMode) => Promise<{ acknowledged: true }>;
  updateNativeCollaborationMode: (projectId: string, conversationId: string, collaborationMode: NativeCollaborationMode) => Promise<{ acknowledged: true }>;
  loadNativeGoal: (projectId: string, conversationId: string) => Promise<NativeGoalResponse>;
  setNativeGoal: (projectId: string, conversationId: string, objective: string) => Promise<NativeGoalResponse>;
  pauseNativeGoal: (projectId: string, conversationId: string) => Promise<NativeGoalResponse>;
  resumeNativeGoal: (projectId: string, conversationId: string) => Promise<NativeGoalResponse>;
  clearNativeGoal: (projectId: string, conversationId: string, confirmUnfinished: boolean) => Promise<NativeGoalResponse & { cleared: boolean }>;
  updateNativeNextTurnSettings: (projectId: string, conversationId: string, settings: NativeNextTurnSettings) => Promise<NativeNextTurnSettings>;
  sendNativeMessage: (projectId: string, conversationId: string, input: SendNativeMessageRequest) => Promise<NativeOperationAcceptance>;
  forgetNativeMessageCommand: (projectId: string, conversationId: string, idempotencyKey: string) => void;
  editNativeQueuedSubmission: (projectId: string, conversationId: string, submissionId: string, content: string, attachments?: NativeConversationAttachment[]) => Promise<NativeQueueSnapshot>;
  retryNativeQueuedSubmission: (projectId: string, conversationId: string, submissionId: string) => Promise<NativeQueueSnapshot>;
  rerouteNativeQueuedSubmission: (projectId: string, conversationId: string, submissionId: string, settings: NativeNextTurnSettings) => Promise<NativeQueueSnapshot>;
  deleteNativeQueuedSubmission: (projectId: string, conversationId: string, submissionId: string, returnToDraft?: boolean) => Promise<NativeQueueSnapshot>;
  /** 输入和附件恢复后清理稳定删除命令。 */
  forgetNativeDraftReturnCommand?: (submissionId: string) => void;
  /** 提交编号和指定轮次共同限定本次引导。 */
  sendNativeQueuedNow: (projectId: string, conversationId: string, submissionId: string, expectedTurnId: string) => Promise<NativeOperationAcceptance>;
  interruptNativeTurn: (projectId: string, conversationId: string, turnId: string) => Promise<NativeOperationAcceptance>;
  respondToNativeRequest: (projectId: string, conversationId: string, requestId: string, response: Record<string, unknown>) => Promise<{ operation: Record<string, unknown>; request: NativePendingRequest }>;
  snoozeNativeRequest: (
    projectId: string,
    conversationId: string,
    requestId: string,
  ) => Promise<{
    request: NativePendingRequest;
  }>;
  respondToPlanImplementationRequest: (
    projectId: string,
    conversationId: string,
    requestId: string,
    input: { action: 'implement' | 'refine' | 'dismiss'; feedback?: string; attachments?: NativeConversationAttachment[] },
  ) => Promise<NativePlanImplementationResponseAcceptance>;
  resumeNativeQueue: (projectId: string, conversationId: string) => Promise<NativeQueueSnapshot>;
  recoverNativeQueue: (projectId: string, conversationId: string, intent: 'check' | 'continue') => Promise<NativeQueueSnapshot>;
  reorderNativeQueue: (projectId: string, conversationId: string, orderedSubmissionIds: string[]) => Promise<NativeQueueSnapshot>;
  connectEvents: (onEvent: (event: ZeusRealtimeEvent) => void, options?: { afterEventId?: string; conversationId?: string; afterSequence?: number; syncStreamGeneration?: string }) => WebSocket;
}

export function createConversationApiClient(transport: LocalApiTransport): ConversationApiClient {
  return {
    generateInputSuggestion: (input, signal, diagnosticId) => transport.request('/api/input-suggestions/generate', { ...jsonRequest('POST', input), signal, traceId: diagnosticId }),
    loadAutomaticInputSuggestion: (projectId, conversationId, signal) => transport.request(`/api/input-suggestions/automatic?${new URLSearchParams({ projectId, conversationId })}`, { signal }),
    ensureAutomaticInputSuggestion: (projectId, conversationId, signal) => transport.request('/api/input-suggestions/automatic/ensure', { ...jsonRequest('POST', { projectId, conversationId }), signal }),
    dismissAutomaticInputSuggestion: (projectId, conversationId, completedTurnId, signal) => transport.request('/api/input-suggestions/automatic/dismiss', { ...jsonRequest('POST', { projectId, conversationId, completedTurnId }), signal }),
    loadLegacyConversation: (projectId, conversationId) => transport.request<ConversationHistoryItem>(`/api/projects/${projectId}/conversations/${conversationId}`),
    sendConversationMessage: (projectId, conversationId, content) =>
      transport.request<SendConversationMessageResult>(`/api/projects/${projectId}/conversations/${conversationId}/messages`, { method: 'POST', body: JSON.stringify({ content }) }),
    loadArchivedConversations: () => transport.request<ArchivedConversationChoicesSnapshot>('/api/conversations/archived'),
    loadProjectConversationChoices: (projectId) => transport.request(`/api/projects/${encodeURIComponent(projectId)}/conversation-choices`),
    loadProjectConversationChoiceGroups: (projectId, options) => transport.request(`/api/projects/${encodeURIComponent(projectId)}/conversation-choice-groups${options?.includeArchived === false ? '?includeArchived=false' : ''}`),
    searchConversationContent: (projectId, query, options) => transport.request(`/api/projects/${encodeURIComponent(projectId)}/conversation-content-search?${new URLSearchParams({ query })}`, { signal: options?.signal }),
    searchConversationPage: (projectId, query, { view, conversationId, cursor, signal }) => {
      const params = new URLSearchParams({ query, view });
      if (conversationId) params.set('conversationId', conversationId);
      if (cursor) params.set('cursor', cursor);
      return transport.request(`/api/projects/${encodeURIComponent(projectId)}/conversation-content-search?${params}`, { signal });
    },
    releaseConversationSearch: (projectId, cursor) => transport.request(`/api/projects/${encodeURIComponent(projectId)}/conversation-content-search?${new URLSearchParams({ cursor })}`, { method: 'DELETE' }),
    startProjectConversation: async (projectId, input, onDispatch) => {
      const { idempotencyKey, ...body } = input;
      const commandBody = await buildConversationStartCommandRequest({
        commandType: conversationStartClientCommandTypes.projectConversationCreate,
        scopeKind: 'project',
        scopeId: projectId,
        operationSeed: idempotencyKey,
        reconnectIdentity: idempotencyKey,
        value: body,
      });
      const path = conversationCollectionPath(projectId);
      const request = jsonRequest('POST', commandBody);
      onDispatch?.();
      const acceptance = await transport.request<NativeOperationAcceptance>(path, request);
      return { acceptance, operationIdentity: commandBody.command.payload.operationIdentity };
    },
    loadTaskConversationChoices: (taskId) => transport.request(`/api/tasks/${encodeURIComponent(taskId)}/conversation-choices`),
    loadCodexConversationCapabilities: async (projectId) => normalizeCapabilities(await transport.request<CodexConversationCapabilities>(`/api/projects/${encodeURIComponent(projectId)}/codex-conversation-capabilities`)),
    startNativeConversation: async (taskId, input, onDispatch) => {
      const { idempotencyKey, ...body } = input;
      const commandBody = await buildConversationStartCommandRequest({
        commandType: conversationStartClientCommandTypes.taskConversationCreate,
        scopeKind: 'task',
        scopeId: taskId,
        operationSeed: idempotencyKey,
        reconnectIdentity: idempotencyKey,
        value: body,
      });
      const path = `/api/tasks/${encodeURIComponent(taskId)}/conversations`;
      const request = { ...jsonRequest('POST', commandBody), waitForLateReceipt: true };
      onDispatch?.();
      const acceptance = await transport.request<NativeOperationAcceptance>(path, request);
      return { acceptance, operationIdentity: commandBody.command.payload.operationIdentity };
    },
    // 会话恢复只读取组合结果，不再让两个独立请求碰运气对齐事件进度。
    loadNativeConversationReadableSnapshot: (projectId, conversationId, options) =>
      transport.request<NativeConversationReadableSnapshot>(`${conversationPath(projectId, conversationId)}/readable-snapshot`, {
        headers: { 'x-zeus-snapshot-caller': 'renderer-session-v2' },
        signal: options?.signal,
      }),
    loadConversationSystemMessages: (projectId, conversationId, cursor) =>
      transport.request<ConversationSystemMessagePage>(`${conversationPath(projectId, conversationId)}/system-messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`),
    saveConversationSystemMessage: async (projectId, conversationId, input) =>
      transport.request<ConversationSystemMessage>(
        `${conversationPath(projectId, conversationId)}/system-messages`,
        jsonRequest('POST', await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.systemMessageSave, conversationId, value: input })),
      ),
    loadConversationNavigation: (projectId, conversationId) => transport.request<ConversationNavigationSnapshot>(`${conversationPath(projectId, conversationId)}/navigation`),
    loadNativeConversationSessionMetrics: (projectId, conversationId) => transport.request<NativeSessionMetricsSnapshot>(`${conversationPath(projectId, conversationId)}/session-metrics`),
    /** 浮层关闭或会话切换后可取消读取，不阻塞消息加载。 */
    loadNativeConversationInformation: (projectId, conversationId, signal) => transport.request<import('@zeus/shared').ConversationInformation>(`${conversationPath(projectId, conversationId)}/information`, { signal }),
    loadNativeConversationTranscriptPlacements: (projectId, conversationId, entryIds, expectedOrderEpoch) =>
      transport.request<NativeConversationTranscriptPlacementBatch>(`${conversationPath(projectId, conversationId)}/transcript/placements`, {
        ...jsonRequest('POST', { entryIds, ...(expectedOrderEpoch === undefined ? {} : { expectedOrderEpoch }) }),
      }),
    loadNativeConversationExecutionContext: (projectId, conversationId) => transport.request<NativeConversationExecutionContext>(`${conversationPath(projectId, conversationId)}/execution-context`),
    loadNativeConversationModelHistoryV2: (projectId, conversationId, options) =>
      transport.request<NativeConversationSnapshotV2Page<NativeConversationModelHistoryV2Item>>(`${conversationPath(projectId, conversationId)}/model-history${pageQuery(options)}`),
    loadNativeConversationTurnModelHistoryV2: (projectId, conversationId, turnId, options) =>
      transport.request<NativeConversationSnapshotV2Page<NativeConversationModelHistoryV2Item>>(`${conversationPath(projectId, conversationId)}/turns/${encodeURIComponent(turnId)}/model-history${pageQuery(options)}`),
    loadNativeConversationProcessV2: (projectId, conversationId, turnId, options) =>
      transport.request<NativeConversationSnapshotV2Page<NativeConversationProcessV2Item>>(`${conversationPath(projectId, conversationId)}/turns/${encodeURIComponent(turnId)}/process${pageQuery(options)}`),
    loadNativeConversationResourcesV2: (projectId, conversationId, options) =>
      options?.recoverEntryIds?.length
        ? transport.request<NativeConversationSnapshotV2Page<NativeConversationResourceV2Item>>(`${conversationPath(projectId, conversationId)}/resources/recover${pageQuery(options)}`, {
            method: 'POST',
            body: JSON.stringify({ entryIds: options.recoverEntryIds }),
            signal: options.signal,
          })
        : transport.request<NativeConversationSnapshotV2Page<NativeConversationResourceV2Item>>(`${conversationPath(projectId, conversationId)}/resources/page${pageQuery(options)}`, { signal: options?.signal }),
    loadNativeConversationChangeSetV2: (projectId, conversationId, turnId) => transport.request<NativeConversationChangeSetV2Summary>(`${conversationPath(projectId, conversationId)}/turns/${encodeURIComponent(turnId)}/change-set/summary`),
    loadNativeConversationChangeFilesV2: (projectId, conversationId, turnId, changeSetId, options) =>
      transport.request<NativeConversationSnapshotV2Page<NativeConversationChangeFileV2Item>>(
        `${conversationPath(projectId, conversationId)}/turns/${encodeURIComponent(turnId)}/change-set/${encodeURIComponent(changeSetId)}/files${pageQuery(options)}`,
      ),
    loadNativeConversationContentV2: (projectId, conversationId, handle, options) => transport.request<NativeConversationContentV2Page>(`${conversationPath(projectId, conversationId)}/content${contentQuery(handle, options)}`),
    loadNativeConversationToolResult: (projectId, conversationId, handle, options) => transport.request<NativeConversationToolResultPage>(`${conversationPath(projectId, conversationId)}/tool-results${toolResultQuery(handle, options)}`),
    loadNativeConversationQueueV2: (projectId, conversationId) => transport.request<NativeQueueSnapshot>(`${conversationPath(projectId, conversationId)}/queue-state`),
    loadNativeSubmissionReceipt: (projectId, conversationId, submissionId) => transport.request<NativeSubmissionReceipt>(`${conversationPath(projectId, conversationId)}/submissions/${encodeURIComponent(submissionId)}/receipt`),
    loadNativeConversationEvents: (projectId, conversationId, options) => {
      const query = new URLSearchParams({ afterSequence: String(options.afterSequence) });
      if (options.limit !== undefined) query.set('limit', String(options.limit));
      if (options.byteLimit !== undefined) query.set('byteLimit', String(options.byteLimit));
      if (options.syncStreamGeneration) query.set('syncStreamGeneration', options.syncStreamGeneration);
      return transport.request<NativeConversationEventPage>(`${conversationPath(projectId, conversationId)}/events?${query.toString()}`);
    },
    loadNativePendingRequests: (projectId, conversationId) => transport.request<NativePendingInteractionsSnapshot>(`${conversationPath(projectId, conversationId)}/pending-requests`),
    loadNativeSubagents: (projectId, conversationId) => transport.request<NativeSubagentListSnapshot>(`${conversationPath(projectId, conversationId)}/subagents`),
    loadNativeSubagentThread: (projectId, conversationId, threadId) => transport.request<NativeSubagentThreadSnapshot>(`${conversationPath(projectId, conversationId)}/subagents/${encodeURIComponent(threadId)}`),
    loadNativeConversationChoice: (projectId, conversationId, from) => transport.request(`${conversationPath(projectId, conversationId)}/choice${from ? '?from=search' : ''}`),
    archiveNativeConversation: async (projectId, conversationId, options) => {
      const body = await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.archive, conversationId, value: options?.confirmWorktreeCleanup === true ? { confirmWorktreeCleanup: true } : {} });
      return transport.request<ConversationHistoryItem>(`${conversationPath(projectId, conversationId)}/archive`, jsonRequest('POST', body));
    },
    restoreConversationArchive: async (projectId, conversationId) => {
      const body = await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.restore, conversationId, value: {} });
      return transport.request<ConversationHistoryItem>(`${conversationPath(projectId, conversationId)}/restore`, jsonRequest('POST', body));
    },
    loadConversationResourcePreview: (projectId, conversationId, resourceId, part) =>
      transport.request<ConversationResourcePreview>(`${conversationPath(projectId, conversationId)}/resources/${encodeURIComponent(resourceId)}/preview${part ? '?part=content' : ''}`),
    loadConversationResourceReview: (projectId, conversationId, resourceId) => transport.request<FileReview | null>(`${conversationPath(projectId, conversationId)}/resources/${encodeURIComponent(resourceId)}/preview?part=review`),
    loadTurnChangeFilePreview: (projectId, conversationId, turnId, changeSetId, fileId) =>
      transport.request<ConversationResourcePreview>(`${conversationPath(projectId, conversationId)}/turns/${encodeURIComponent(turnId)}/change-set/${encodeURIComponent(changeSetId)}/files/${encodeURIComponent(fileId)}/preview`),
    loadTurnChangeSet: (projectId, conversationId, turnId) => transport.request<TurnChangeSet>(`${conversationPath(projectId, conversationId)}/turns/${encodeURIComponent(turnId)}/change-set`),
    operateTurnChangeSet: async (projectId, conversationId, turnId, action, input) => {
      const body = await buildConversationDispatchCommandRequest({
        commandType: action === 'undo' ? conversationDispatchClientCommandTypes.changeSetUndo : conversationDispatchClientCommandTypes.changeSetReapply,
        scopeKind: 'turn',
        scopeId: turnId,
        reconnectIdentity: input.idempotencyKey,
        value: { changeSetId: input.changeSetId, expectedState: input.expectedState },
      });
      return transport.request<TurnChangeSetOperationResult>(`${conversationPath(projectId, conversationId)}/turns/${encodeURIComponent(turnId)}/change-set/${action}`, jsonRequest('POST', body));
    },
    acknowledgeNativeConversationAttention: async (projectId, conversationId, expectedRevision) => {
      const body = await buildConversationCommandRequest({
        commandType: conversationClientCommandTypes.attentionAcknowledge,
        conversationId,
        expectedRevision,
        value: { expectedRevision },
      });
      return transport.request(`${conversationPath(projectId, conversationId)}/attention-acknowledgement`, jsonRequest('PUT', body));
    },
    renameConversation: async (projectId, conversationId, title) => {
      const body = await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.rename, conversationId, value: { title } });
      return transport.request<NativeConversationChoice>(`${conversationPath(projectId, conversationId)}/rename`, jsonRequest('PUT', body));
    },
    restoreArchivedNativeConversation: async (projectId, conversationId) => {
      const body = await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.providerThreadRestore, conversationId, value: {} });
      await transport.request<unknown>(`${conversationPath(projectId, conversationId)}/provider-thread/restore`, jsonRequest('POST', body));
      return { acknowledged: true };
    },
    updateNativePermissionMode: async (projectId, conversationId, permissionMode) => {
      const body = await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.permissionModeUpdate, conversationId, value: { permissionMode } });
      await transport.request<unknown>(`${conversationPath(projectId, conversationId)}/permission-mode`, jsonRequest('PATCH', body));
      return { acknowledged: true };
    },
    updateNativeCollaborationMode: async (projectId, conversationId, collaborationMode) => {
      const body = await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.collaborationModeUpdate, conversationId, value: { collaborationMode } });
      await transport.request<unknown>(`${conversationPath(projectId, conversationId)}/collaboration-mode`, jsonRequest('PATCH', body));
      return { acknowledged: true };
    },
    loadNativeGoal: (projectId, conversationId) => transport.request<NativeGoalResponse>(`${conversationPath(projectId, conversationId)}/goal`),
    setNativeGoal: async (projectId, conversationId, objective) => {
      const body = await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.goalSet, conversationId, value: { objective } });
      return transport.request<NativeGoalResponse>(`${conversationPath(projectId, conversationId)}/goal`, jsonRequest('PUT', body));
    },
    pauseNativeGoal: async (projectId, conversationId) => {
      const body = await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.goalPause, conversationId, value: {} });
      return transport.request<NativeGoalResponse>(`${conversationPath(projectId, conversationId)}/goal/pause`, jsonRequest('POST', body));
    },
    resumeNativeGoal: async (projectId, conversationId) => {
      const body = await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.goalResume, conversationId, value: {} });
      return transport.request<NativeGoalResponse>(`${conversationPath(projectId, conversationId)}/goal/resume`, jsonRequest('POST', body));
    },
    clearNativeGoal: async (projectId, conversationId, confirmUnfinished) => {
      const body = await buildConversationCommandRequest({ commandType: conversationClientCommandTypes.goalClear, conversationId, value: { confirmUnfinished } });
      return transport.request<NativeGoalResponse & { cleared: boolean }>(`${conversationPath(projectId, conversationId)}/goal`, jsonRequest('DELETE', body));
    },
    updateNativeNextTurnSettings: async (projectId, conversationId, settings) => {
      // 运行时选择还含 agentKind 等发送参数，保存设置只传接口定义的字段。
      const { model, effort, serviceTier, permissionMode, collaborationMode, contextCapacityTokens } = settings;
      const body = await buildConversationCommandRequest({
        commandType: conversationClientCommandTypes.nextTurnSettingsUpdate,
        conversationId,
        value: { model, effort, serviceTier, permissionMode, collaborationMode, contextCapacityTokens },
      });
      return transport.request<NativeNextTurnSettings>(`${conversationPath(projectId, conversationId)}/next-turn-settings`, jsonRequest('PATCH', body));
    },
    connectEvents: (onEvent, options) => transport.connectEvents(onEvent, options),
    sendNativeMessage: async (projectId, conversationId, input) => {
      /** 续接只发送目标和稳定身份，模型指令由服务端生成。 */
      const value = input.retryOfTurnId ? { retryOfTurnId: input.retryOfTurnId, idempotencyKey: input.idempotencyKey, clientUserMessageId: input.clientUserMessageId } : input;
      const body = await buildConversationDispatchCommandRequest({
        commandType: conversationDispatchClientCommandTypes.messageSubmit,
        scopeKind: 'product_conversation',
        scopeId: conversationId,
        reconnectIdentity: input.idempotencyKey,
        value,
      });
      return transport.request<NativeOperationAcceptance>(`${conversationPath(projectId, conversationId)}/messages`, { ...jsonRequest('POST', body), waitForLateReceipt: true });
    },
    forgetNativeMessageCommand: (_projectId, conversationId, idempotencyKey) =>
      forgetConversationDispatchCommandRequest({
        commandType: conversationDispatchClientCommandTypes.messageSubmit,
        scopeKind: 'product_conversation',
        scopeId: conversationId,
        reconnectIdentity: idempotencyKey,
      }),
    editNativeQueuedSubmission: async (projectId, conversationId, submissionId, content, attachments) => {
      const body = await buildConversationDispatchCommandRequest({
        commandType: conversationDispatchClientCommandTypes.queueUpdate,
        scopeKind: 'submission',
        scopeId: submissionId,
        value: { content, ...(attachments !== undefined ? { attachments } : {}) },
      });
      return transport.request<NativeQueueSnapshot>(queueSubmissionPath(projectId, conversationId, submissionId), jsonRequest('PATCH', body));
    },
    retryNativeQueuedSubmission: async (projectId, conversationId, submissionId) => {
      const body = await buildConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.queueRetry, scopeKind: 'submission', scopeId: submissionId, value: {} });
      return transport.request<NativeQueueSnapshot>(`${queueSubmissionPath(projectId, conversationId, submissionId)}/retry`, jsonRequest('POST', body));
    },
    rerouteNativeQueuedSubmission: async (projectId, conversationId, submissionId, settings) => {
      const body = await buildConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.queueReroute, scopeKind: 'submission', scopeId: submissionId, value: settings });
      return transport.request<NativeQueueSnapshot>(`${queueSubmissionPath(projectId, conversationId, submissionId)}/reroute`, jsonRequest('POST', body));
    },
    deleteNativeQueuedSubmission: async (projectId, conversationId, submissionId, returnToDraft) => {
      /** 取回动作要等同一删除命令的回执，重连不能新建另一条命令。 */
      const body = await buildConversationDispatchCommandRequest({
        commandType: conversationDispatchClientCommandTypes.queueDelete,
        scopeKind: 'submission',
        scopeId: submissionId,
        ...(returnToDraft ? { reconnectIdentity: 'return-to-draft' } : {}),
        value: returnToDraft ? { returnToDraft: true } : {},
      });
      return transport.request<NativeQueueSnapshot>(queueSubmissionPath(projectId, conversationId, submissionId), jsonRequest('DELETE', body));
    },
    forgetNativeDraftReturnCommand: (submissionId) =>
      forgetConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.queueDelete, scopeKind: 'submission', scopeId: submissionId, reconnectIdentity: 'return-to-draft' }),
    /** 引导目标参与命令身份计算，重试保持同一条消息和轮次。 */
    sendNativeQueuedNow: async (projectId, conversationId, submissionId, expectedTurnId) => {
      const body = await buildConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.queueSendNow, scopeKind: 'submission', scopeId: submissionId, value: { expectedTurnId } });
      return transport.request<NativeOperationAcceptance>(`${queueSubmissionPath(projectId, conversationId, submissionId)}/send-now`, jsonRequest('POST', body));
    },
    interruptNativeTurn: async (projectId, conversationId, turnId) => {
      const body = await buildConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.turnInterrupt, scopeKind: 'turn', scopeId: turnId, value: {} });
      return transport.request<NativeOperationAcceptance>(`${conversationPath(projectId, conversationId)}/turns/${encodeURIComponent(turnId)}/interrupt`, jsonRequest('POST', body));
    },
    respondToNativeRequest: async (projectId, conversationId, requestId, response) => {
      const body = await buildConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.serverRequestRespond, scopeKind: 'approval', scopeId: requestId, value: response });
      return transport.request<{ operation: Record<string, unknown>; request: NativePendingRequest }>(`${conversationPath(projectId, conversationId)}/requests/${encodeURIComponent(requestId)}/respond`, jsonRequest('POST', body));
    },
    snoozeNativeRequest: async (projectId, conversationId, requestId) => {
      const body = await buildConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.requestSnooze, scopeKind: 'approval', scopeId: requestId, value: {} });
      return transport.request<{ request: NativePendingRequest }>(`${conversationPath(projectId, conversationId)}/requests/${encodeURIComponent(requestId)}/snooze`, jsonRequest('POST', body));
    },
    respondToPlanImplementationRequest: async (projectId, conversationId, requestId, input) => {
      const body = await buildConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.planImplementationRespond, scopeKind: 'approval', scopeId: requestId, value: input });
      const result = await transport.request<NativePlanImplementationResponseAcceptance>(`${conversationPath(projectId, conversationId)}/plan-implementation-requests/${encodeURIComponent(requestId)}/respond`, jsonRequest('POST', body));
      return result;
    },
    resumeNativeQueue: async (projectId, conversationId) => {
      const body = await buildConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.queueResume, scopeKind: 'product_conversation', scopeId: conversationId, value: {} });
      return transport.request<NativeQueueSnapshot>(`${conversationPath(projectId, conversationId)}/queue/resume`, jsonRequest('POST', body));
    },
    recoverNativeQueue: async (projectId, conversationId, intent) => {
      const body = await buildConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.queueRecover, scopeKind: 'product_conversation', scopeId: conversationId, value: { intent } });
      return transport.request<NativeQueueSnapshot>(`${conversationPath(projectId, conversationId)}/queue/recover`, jsonRequest('POST', body));
    },
    reorderNativeQueue: async (projectId, conversationId, orderedSubmissionIds) => {
      const body = await buildConversationDispatchCommandRequest({ commandType: conversationDispatchClientCommandTypes.queueReorder, scopeKind: 'product_conversation', scopeId: conversationId, value: { orderedSubmissionIds } });
      return transport.request<NativeQueueSnapshot>(`${conversationPath(projectId, conversationId)}/queue/reorder`, jsonRequest('POST', body));
    },
  };
}

function conversationCollectionPath(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/conversations`;
}

function conversationPath(projectId: string, conversationId: string): string {
  return `${conversationCollectionPath(projectId)}/${encodeURIComponent(conversationId)}`;
}

function queueSubmissionPath(projectId: string, conversationId: string, submissionId: string): string {
  return `${conversationPath(projectId, conversationId)}/queue/${encodeURIComponent(submissionId)}`;
}

function pageQuery(options?: { cursor?: string; limit?: number; byteLimit?: number; direction?: 'forward' | 'tail'; kind?: string; afterEntryId?: string; beforeEntryId?: string }): string {
  if (!options) return '';
  const query = new URLSearchParams();
  if (options.cursor) query.set('cursor', options.cursor);
  if (options.limit !== undefined) query.set('limit', String(options.limit));
  if (options.byteLimit !== undefined) query.set('byteLimit', String(options.byteLimit));
  if (options.direction) query.set('direction', options.direction);
  if (options.kind) query.set('kind', options.kind);
  if (options.afterEntryId) query.set('afterEntryId', options.afterEntryId);
  if (options.beforeEntryId) query.set('beforeEntryId', options.beforeEntryId);
  return query.size > 0 ? `?${query.toString()}` : '';
}

function contentQuery(handle: string, options?: { offset?: number; byteLimit?: number }): string {
  const query = new URLSearchParams({ handle });
  if (options?.offset !== undefined) query.set('offset', String(options.offset));
  if (options?.byteLimit !== undefined) query.set('byteLimit', String(options.byteLimit));
  return `?${query.toString()}`;
}

function toolResultQuery(handle: string, options?: { offset?: number; limit?: number }): string {
  const query = new URLSearchParams({ handle });
  if (options?.offset !== undefined) query.set('offset', String(options.offset));
  if (options?.limit !== undefined) query.set('limit', String(options.limit));
  return `?${query.toString()}`;
}

function normalizeCapabilities(capabilities: CodexConversationCapabilities): CodexConversationCapabilities {
  if (capabilities.goals && typeof capabilities.goals.supported === 'boolean' && typeof capabilities.goals.enabled === 'boolean') return capabilities;
  return { ...capabilities, goals: { supported: false, enabled: false, stage: null } };
}

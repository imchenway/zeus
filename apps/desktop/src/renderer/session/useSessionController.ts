import type { ConversationSystemMessage, ConversationSystemMessageInput, ConversationSystemMessagePage } from '@zeus/shared';
import type { ConversationProcessGroup } from '@zeus/shared';
import { restoreSessionViewCache } from './sessionHotCache.js';
import { attachV2ResourcesToSnapshot } from './conversationResourceProjection.js';
import { asyncMessageQuestions, formatAsyncQuestionAnswer, validateCanonicalRequestUserInputAnswers, type AsyncQuestionAnswer, type AsyncQuestionResponse } from '@zeus/shared';
import { conversationSnapshotV2StructureGeneration, reasoningTextSource, userFacingErrorCause } from '@zeus/shared';
import type { ConversationTranscriptEnvelope, ConversationTranscriptPlacementBatch, ConversationNavigationSnapshot } from '@zeus/shared';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ConversationControllerRetentionContext, ConversationVisibilityContext } from './ConversationWorkspaceCache.js';
import { mergeBrowserSubmissions, serializeBrowserComments, type ConversationContextDraft, emptyConversationContextDraft, hasConversationContext, serializeConversationContext, type ZeusBrowserPreparedSubmission } from '@zeus/shared';
import { createInitialSessionState, durableUserMessageIdentity, sessionReducer, sessionTranscriptEntryId } from './sessionReducer.js';
import {
  type CodexConversationCapabilities,
  type ConversationResourcePreview,
  isNativeConversationEvent,
  type NativeCollaborationMode,
  type NativeConversationAttachment,
  type NativeConversationChangeFileV2Item,
  type NativeConversationChangeSetV2Summary,
  type NativeConversationChoice,
  type NativeConversationContentV2Page,
  type NativeConversationEvent,
  type NativeConversationEventPage,
  type NativeConversationModelHistoryV2Item,
  type NativeConversationProcessV2Item,
  type NativeConversationReadableSnapshot,
  type NativeConversationExecutionContext,
  type NativeConversationResourceV2Item,
  type NativeConversationSnapshot,
  type NativeConversationSnapshotV2Page,
  type NativeConversationToolResultPage,
  type NativeGoalResponse,
  type NativeNextTurnSettings,
  type NativeOperationAcceptance,
  type NativePendingDraftReturn,
  type NativePendingInteractionsSnapshot,
  type NativePendingRequest,
  type NativePermissionMode,
  type NativePlanImplementationResponseAcceptance,
  type NativeQueuedSubmission,
  type NativeSubmissionReceipt,
  type NativeQueueSnapshot,
  type NativeRealtimeEventEnvelope,
  type NativeSessionError,
  type NativeSessionItemBuffer,
  type NativeSessionMetricsSnapshot,
  type NativeSessionState,
  type NativeSubagentListSnapshot,
  type NativeSubagentThreadSnapshot,
  type NativeTurnSettingsSelection,
  type PluginSkillReference,
  type SendNativeMessageRequest,
  type TurnChangeSet,
  type TurnChangeSetOperationResult,
} from './sessionTypes.js';
import { adaptConversationSnapshotV2, mergeConversationHistoryV2, mergeConversationProcessV2, mergeConversationTurnHistoryV2, resumeCachedConversationSnapshot, updateConversationV2Paging } from './conversationSnapshotV2Adapter.js';
import { selectHasConfirmedUserMessage } from './sessionSelectors.js';
import { handledMessageDeliveryErrors } from './conversationSystemMessages.js';
import { reorderableQueuedSubmissions } from './conversationQueuePresentation.js';
import { reportApplicationError } from '../ui/ApplicationErrorDialog.js';

/** 会话前台恢复先退避五次，之后转入低频后台恢复。 */
export const reconnectBackoffMs = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
/** 前台恢复预算用尽后只做低频读取，不重放写入，单位毫秒。 */
const backgroundReconnectDelayMs = 30_000;
/** 常规只读核对次数；已接收消息阻挡待发队列时继续后台核对，不重放旧消息。 */
export const pendingSendReconcileAttempts = 5 as const;
/** 首次后台核对前的等待时间。 */
export const pendingSendReconcileBaseDelayMs = 1_000 as const;
/** 持续核对的最大间隔，避免断线期间密集读取。 */
export const pendingSendReconcileMaxDelayMs = 16_000 as const;
// 同一个会话项的增量按一帧窗口合并，兼顾 Markdown 成本与首字可见延迟。
const RENDER_DELTA_COALESCE_MS = 16;
const CONVERSATION_SCHEMA_GENERATION = '2026-08-16-unified-conversation-segments' as const;
const CONVERSATION_SYNC_STREAM_GENERATION = 'zeus-conversation-sync-v2' as const;
export const conversationHydrationTimeoutMs = 20_000;
export const conversationRealtimeOpenTimeoutMs = 5_000;
/** 单条消息等待接纳的上限，单位毫秒；超时仅触发只读核对。 */
export const conversationSendAcceptanceTimeoutMs = 20_000;
export const conversationGoalHydrationTimeoutMs = 1_000;

/** 接纳超时不能证明消息未执行，原消息继续保留供核对。 */
class ConversationSendAcceptanceTimeoutError extends Error {
  /** 送达组件按此错误保留结果未知，而非明确失败。 */
  readonly code = 'ZEUS_CONVERSATION_SEND_ACCEPTANCE_TIMEOUT';

  /** 提示用户当前等待的是接纳结果。 */
  constructor() {
    super('消息接纳未在 20 秒内确认，正在核对发送结果。');
    this.name = 'ConversationSendAcceptanceTimeoutError';
  }
}

class ConversationHydrationTimeoutError extends Error {
  readonly code = 'ZEUS_CONVERSATION_HYDRATION_TIMEOUT';

  constructor() {
    super('会话在 20 秒内未完成读取，请重新加载。');
    this.name = 'ConversationHydrationTimeoutError';
  }
}

/** 正常准备超过本轮恢复预算，与服务端真实失败分开呈现。 */
class ConversationInitializationPendingError extends Error {
  /** 允许用户稍后重新读取，不表示需要重新执行模型。 */
  readonly code = 'ZEUS_CONVERSATION_TRANSCRIPT_INITIALIZATION_PENDING';
  /** 预算用尽可以明确重试读取。 */
  readonly retryable = true;
  /** 创建可读的等待结果。 */
  constructor() {
    super('会话历史仍在准备，可稍后重试。');
    this.name = 'ConversationInitializationPendingError';
  }
}

/** 一个恢复操作的取消与预算上下文，不跨会话复用。 */
interface TranscriptHydrationContext {
  /** 可取消当前请求和重读等待。 */
  controller: AbortController;
  /** 本轮绝对截止时间，不在每次 503 后重置。 */
  deadline: number;
  /** 最后一次可读结果是否为正常初始化状态。 */
  initializing: boolean;
  /** 结果只允许应用到建立上下文时的连接代次。 */
  token: number;
}

/** 等待 Promise 时响应取消，清理监听器且消费迟到结果。 */
function withHydrationAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    /** 取消时只结束本次读取，不重发任何业务命令。 */
    const abort = (): void => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

/** 有界的准备等待，取消后立即清除计时器。 */
function waitForTranscriptRetry(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    /** 两种结束路径共用清理，不留下下一次请求的计时器。 */
    const finish = (): void => {
      globalThis.clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      resolve();
    };
    /** 取消保留原因，供上层识别切换或预算结束。 */
    const abort = (): void => {
      globalThis.clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    /** 当前恢复上下文同时最多安装一个重读计时器。 */
    const timer = globalThis.setTimeout(finish, milliseconds);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

class ConversationRealtimeOpenTimeoutError extends Error {
  readonly code = 'ZEUS_CONVERSATION_REALTIME_OPEN_TIMEOUT';

  constructor() {
    super('会话历史已读取，但实时连接在 5 秒内未就绪。');
    this.name = 'ConversationRealtimeOpenTimeoutError';
  }
}

class ConversationGoalHydrationTimeoutError extends Error {
  constructor() {
    super('Conversation goal hydration exceeded the readable first-screen deadline.');
    this.name = 'ConversationGoalHydrationTimeoutError';
  }
}

function withSessionTimeout<T>(operation: Promise<T>, timeoutMs: number, errorFactory: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => reject(errorFactory()), timeoutMs);
    operation.then(
      (value) => {
        globalThis.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        globalThis.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export const sessionRealtimeBufferBudget = Object.freeze({
  maxEntries: 2_048,
  maxBytes: 8 * 1024 * 1024,
});

type RealtimeBufferKind = 'hydration' | 'targeted-hydration' | 'sync-gap' | 'render-delta';

interface BufferedRealtimeEvents {
  readonly kind: RealtimeBufferKind;
  readonly events: NativeRealtimeEventEnvelope[];
  bytes: number;
  overflowed: boolean;
}

export function reconnectDelayMs(attempt: number): number {
  return reconnectBackoffMs[Math.min(Math.max(0, Math.floor(attempt) - 1), reconnectBackoffMs.length - 1)]!;
}

/**
 * 返回可保守用于硬预算的 JSON 传输字节上界。字符串按每个 UTF-16 code unit
 * 最多 3 个 UTF-8 字节计，不复制可能很大的累计流式正文。
 */
export function estimateNativeRealtimeEventBytes(event: NativeRealtimeEventEnvelope): number {
  return estimateJsonBytes(event, new WeakSet<object>(), sessionRealtimeBufferBudget.maxBytes + 1);
}

function estimateJsonBytes(value: unknown, seen: WeakSet<object>, stopAfter: number): number {
  if (value === null) return 4;
  if (typeof value === 'string') return 2 + value.length * 3;
  if (typeof value === 'number') return 24;
  if (typeof value === 'boolean') return 5;
  if (typeof value !== 'object') return 4;
  if (seen.has(value)) return stopAfter;
  seen.add(value);
  let bytes = 2;
  if (Array.isArray(value)) {
    for (const entry of value) {
      bytes += 1 + estimateJsonBytes(entry, seen, stopAfter - bytes);
      if (bytes >= stopAfter) return stopAfter;
    }
    return bytes;
  }
  for (const [key, entry] of Object.entries(value)) {
    bytes += 4 + key.length * 3 + estimateJsonBytes(entry, seen, stopAfter - bytes);
    if (bytes >= stopAfter) return stopAfter;
  }
  return bytes;
}

function createRealtimeEventBuffer(kind: BufferedRealtimeEvents['kind']): BufferedRealtimeEvents {
  return { kind, events: [], bytes: 0, overflowed: false };
}

function appendRealtimeEvent(buffer: BufferedRealtimeEvents, event: NativeRealtimeEventEnvelope): boolean {
  if (buffer.overflowed) return false;
  const bytes = estimateNativeRealtimeEventBytes(event);
  if (buffer.events.length >= sessionRealtimeBufferBudget.maxEntries || bytes > sessionRealtimeBufferBudget.maxBytes - buffer.bytes) {
    buffer.overflowed = true;
    return false;
  }
  buffer.events.push(event);
  buffer.bytes += bytes;
  return true;
}

function realtimeBufferBudgetError(kind: RealtimeBufferKind): Error {
  const error = new Error(`会话 ${kind} 缓冲已达到 ${sessionRealtimeBufferBudget.maxEntries} 条或 ${sessionRealtimeBufferBudget.maxBytes} 字节硬上限；已停止增量投影并回到权威 Snapshot V2。`);
  error.name = 'ZeusRealtimeBufferBudgetExceededError';
  return error;
}

export interface SessionControllerClient {
  /** 侧边栏首发复用正式项目与任务会话命令，不改变主导航。 */
  startProjectConversation?: import('../features/conversations/conversationApiClient.js').ConversationApiClient['startProjectConversation'];
  /** 任务侧边提问保留任务归属。 */
  startNativeConversation?: import('../features/conversations/conversationApiClient.js').ConversationApiClient['startNativeConversation'];
  /** 独立生成建议或润色候选；只读客户端可省略此能力。 */
  generateInputSuggestion?(input: import('@zeus/shared').InputSuggestionRequest, signal: AbortSignal, diagnosticId?: string): Promise<import('@zeus/shared').InputSuggestionResult>;
  /** 独立读取全历史目录，不参与事件消费。 */
  /** 持久系统消息的独立命令与读取端口。 */
  saveConversationSystemMessage?(projectId: string, conversationId: string, input: ConversationSystemMessageInput): Promise<ConversationSystemMessage>;
  /** 有界读取更早系统消息。 */
  loadConversationSystemMessages?(projectId: string, conversationId: string, cursor?: string): Promise<ConversationSystemMessagePage>;
  loadConversationNavigation?(projectId: string, conversationId: string): Promise<ConversationNavigationSnapshot>;
  loadCodexConversationCapabilities?(projectId: string): Promise<CodexConversationCapabilities>;

  activateCodexConfig?(): Promise<unknown>;
  /** 首次加载、重连和发送后核对共用同一份结构与消息读取结果。 */
  loadNativeConversationReadableSnapshot(projectId: string, conversationId: string, options?: { signal?: AbortSignal }): Promise<NativeConversationReadableSnapshot>;
  /** 核对全部已加载位置的服务端代次。 */
  loadNativeConversationTranscriptPlacements?(projectId: string, conversationId: string, entryIds: string[], expectedOrderEpoch?: number): Promise<ConversationTranscriptPlacementBatch>;
  loadNativeConversationSessionMetrics?(projectId: string, conversationId: string): Promise<NativeSessionMetricsSnapshot>;
  /** 会话浮层按需读取完整费用拆分和实际使用清单。 */
  loadNativeConversationInformation?(projectId: string, conversationId: string, signal?: AbortSignal): Promise<import('@zeus/shared').ConversationInformation>;
  /** 有界读取环境事实，不影响正文和队列状态。 */
  loadNativeConversationExecutionContext?(projectId: string, conversationId: string): Promise<NativeConversationExecutionContext>;
  loadNativeConversationChoice(projectId: string, conversationId: string): Promise<NativeConversationChoice>;
  loadNativeConversationQueueV2(projectId: string, conversationId: string): Promise<NativeQueueSnapshot>;
  loadNativeSubmissionReceipt?(projectId: string, conversationId: string, submissionId: string): Promise<NativeSubmissionReceipt>;
  loadNativeConversationModelHistoryV2(
    projectId: string,
    conversationId: string,
    options?: { cursor?: string; limit?: number; byteLimit?: number; direction?: 'forward' | 'tail' },
  ): Promise<NativeConversationSnapshotV2Page<NativeConversationModelHistoryV2Item>>;
  loadNativeConversationTurnModelHistoryV2?(
    projectId: string,
    conversationId: string,
    turnId: string,
    options?: { cursor?: string; direction?: 'forward' | 'tail'; limit?: number; byteLimit?: number },
  ): Promise<NativeConversationSnapshotV2Page<NativeConversationModelHistoryV2Item>>;
  loadNativeConversationProcessV2?(
    projectId: string,
    conversationId: string,
    turnId: string,
    options?: { cursor?: string; direction?: 'forward' | 'tail'; limit?: number; byteLimit?: number; kind?: NativeConversationProcessV2Item['kind']; afterEntryId?: string; beforeEntryId?: string },
  ): Promise<NativeConversationSnapshotV2Page<NativeConversationProcessV2Item>>;
  loadNativeConversationResourcesV2?(
    projectId: string,
    conversationId: string,
    options?: { cursor?: string; direction?: 'forward' | 'tail'; limit?: number; byteLimit?: number; signal?: AbortSignal; recoverEntryIds?: readonly string[] },
  ): Promise<NativeConversationSnapshotV2Page<NativeConversationResourceV2Item>>;
  loadNativeConversationChangeSetV2?(projectId: string, conversationId: string, turnId: string): Promise<NativeConversationChangeSetV2Summary>;
  loadNativeConversationChangeFilesV2?(
    projectId: string,
    conversationId: string,
    turnId: string,
    changeSetId: string,
    options?: { cursor?: string; limit?: number; byteLimit?: number },
  ): Promise<NativeConversationSnapshotV2Page<NativeConversationChangeFileV2Item>>;
  loadNativeConversationContentV2?(projectId: string, conversationId: string, handle: string, options?: { offset?: number; byteLimit?: number }): Promise<NativeConversationContentV2Page>;
  loadNativeConversationToolResult?(projectId: string, conversationId: string, handle: string, options?: { offset?: number; limit?: number }): Promise<NativeConversationToolResultPage>;
  loadNativeConversationEvents(projectId: string, conversationId: string, options: { afterSequence: number; limit?: number; byteLimit?: number; syncStreamGeneration?: string }): Promise<NativeConversationEventPage>;

  loadNativePendingRequests(projectId: string, conversationId: string): Promise<NativePendingInteractionsSnapshot>;
  loadNativeSubagents?(projectId: string, conversationId: string): Promise<NativeSubagentListSnapshot>;
  loadNativeSubagentThread?(projectId: string, conversationId: string, threadId: string): Promise<NativeSubagentThreadSnapshot>;
  loadConversationResourcePreview?(projectId: string, conversationId: string, resourceId: string, part?: 'content'): Promise<ConversationResourcePreview>;
  /** 源码工具栏按资源身份补读 Git 信息。 */
  loadConversationResourceReview?(projectId: string, conversationId: string, resourceId: string): Promise<import('@zeus/shared').FileReview | null>;
  invokePluginAppTool?(conversationId: string, pluginId: string, serverId: string, toolName: string, argumentsValue: Record<string, unknown>): Promise<{ text?: string; structuredContent?: unknown; isError?: boolean }>;
  loadTurnChangeFilePreview?(projectId: string, conversationId: string, turnId: string, changeSetId: string, fileId: string): Promise<ConversationResourcePreview>;
  loadTurnChangeSet?(projectId: string, conversationId: string, turnId: string): Promise<TurnChangeSet>;
  operateTurnChangeSet?(
    projectId: string,
    conversationId: string,
    turnId: string,
    action: 'undo' | 'reapply',
    input: { changeSetId: string; expectedState: 'applied' | 'undone'; idempotencyKey: string },
  ): Promise<TurnChangeSetOperationResult>;

  restoreArchivedNativeConversation(projectId: string, conversationId: string): Promise<{ acknowledged: true }>;
  updateNativePermissionMode(projectId: string, conversationId: string, permissionMode: NativePermissionMode): Promise<{ acknowledged: true }>;

  updateNativeCollaborationMode(projectId: string, conversationId: string, collaborationMode: NativeCollaborationMode): Promise<{ acknowledged: true }>;
  loadNativeGoal(projectId: string, conversationId: string): Promise<NativeGoalResponse>;
  setNativeGoal(projectId: string, conversationId: string, objective: string): Promise<NativeGoalResponse>;
  pauseNativeGoal(projectId: string, conversationId: string): Promise<NativeGoalResponse>;
  resumeNativeGoal(projectId: string, conversationId: string): Promise<NativeGoalResponse>;
  clearNativeGoal(projectId: string, conversationId: string, confirmUnfinished: boolean): Promise<NativeGoalResponse & { cleared: boolean }>;
  updateNativeNextTurnSettings(projectId: string, conversationId: string, settings: NativeNextTurnSettings): Promise<NativeNextTurnSettings>;
  connectEvents(onEvent: (event: NativeRealtimeEventEnvelope) => void, options?: { afterEventId?: string; conversationId?: string; afterSequence?: number; syncStreamGeneration?: string }): WebSocket;
  sendNativeMessage(projectId: string, conversationId: string, input: SendNativeMessageRequest): Promise<NativeOperationAcceptance>;

  forgetNativeMessageCommand?(projectId: string, conversationId: string, idempotencyKey: string): void;
  /** 附件列表参与命令摘要，省略时保留服务端原附件。 */
  editNativeQueuedSubmission(projectId: string, conversationId: string, submissionId: string, content: string, attachments?: NativeConversationAttachment[]): Promise<NativeQueueSnapshot>;
  retryNativeQueuedSubmission(projectId: string, conversationId: string, submissionId: string): Promise<NativeQueueSnapshot>;
  rerouteNativeQueuedSubmission(projectId: string, conversationId: string, submissionId: string, settings: NativeNextTurnSettings): Promise<NativeQueueSnapshot>;
  deleteNativeQueuedSubmission(projectId: string, conversationId: string, submissionId: string, returnToDraft?: boolean): Promise<NativeQueueSnapshot>;
  /** 草稿已持久保存后，才释放原删除命令的重放身份。 */
  forgetNativeDraftReturnCommand?(submissionId: string): void;
  reorderNativeQueue(projectId: string, conversationId: string, orderedSubmissionIds: string[]): Promise<NativeQueueSnapshot>;
  /** 原提交与点击时的轮次一起交由服务端核对。 */
  sendNativeQueuedNow(projectId: string, conversationId: string, submissionId: string, expectedTurnId: string): Promise<NativeOperationAcceptance>;
  resumeNativeQueue(projectId: string, conversationId: string): Promise<NativeQueueSnapshot>;
  recoverNativeQueue(projectId: string, conversationId: string, intent: 'check' | 'continue'): Promise<NativeQueueSnapshot>;
  interruptNativeTurn(projectId: string, conversationId: string, turnId: string): Promise<NativeOperationAcceptance>;
  respondToNativeRequest(projectId: string, conversationId: string, requestId: string, response: Record<string, unknown>): Promise<{ operation: Record<string, unknown>; request: NativePendingRequest }>;

  snoozeNativeRequest(
    projectId: string,
    conversationId: string,
    requestId: string,
  ): Promise<{
    request: NativePendingRequest;
  }>;

  respondToPlanImplementationRequest(
    projectId: string,
    conversationId: string,
    requestId: string,
    input: { action: 'implement' | 'refine' | 'dismiss'; feedback?: string; attachments?: NativeConversationAttachment[] },
  ): Promise<NativePlanImplementationResponseAcceptance>;
}

export interface SessionDraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface CreateSessionControllerOptions {
  client: SessionControllerClient;
  projectId: string;
  conversationId: string;
  /** 本地首发工作面尚未绑定真实身份时只构造状态，不连接服务端。 */
  enabled?: boolean;
  /** 历史展示态先只读取权威快照；用户真正发送时才按需建立实时连接。 */
  realtimePolicy?: 'auto' | 'lazy';
  initialCachedState?: NativeSessionState;
  initialOptimisticState?: NativeSessionState;
  /** 已选中的持久会话只供首屏展示，交互仍等待最新服务端事实。 */
  initialConversation?: NativeConversationChoice;
  storage?: SessionDraftStorage;
  createId?: () => string;
  reconnectDelay?: (delayMs: number) => Promise<void>;
  markBrowserCommentsSent?: (input: { conversationId: string; tabId: string; commentIds: string[] }) => Promise<unknown>;
}

export interface SessionController {
  start(): Promise<void>;
  /** 恢复可见页面的读取，复用仍在工作的实时订阅。 */
  refreshAfterReveal(readLive: boolean): void;
  reconnect(): Promise<void>;
  dispose(): void;
  subscribe(listener: () => void): () => void;
  getState(): NativeSessionState;
  /** 信息浮层可以独立补读已记账的历史统计，无需重连正文。 */
  refreshSessionMetrics(): Promise<void>;
  /** 只读、有界且不含正文的实时同步诊断，用于现场确认 fail-closed 与恢复水位。 */
  getDiagnostics(): SessionControllerDiagnostics;
  setDraft(draft: string): void;
  setAttachments(attachments: NativeConversationAttachment[]): void;
  setBrowserSubmission(browserSubmission: ZeusBrowserPreparedSubmission | null): void;
  /** 新确认的评论按身份加入已有草稿，保留其他网页和输入内容。 */
  stageBrowserComments(prepared: ZeusBrowserPreparedSubmission): void;
  /** 网页删除只移除对应评论，不影响其他草稿内容。 */
  removeBrowserComments(commentIds: string[]): void;
  setContextDraft(contextDraft: ConversationContextDraft): void;

  /** 普通发送消费输入框；独立选区输入保留输入框草稿并复用相同发送队列。 */
  send(
    delivery: 'queue' | 'steer_now',
    expectedTurnId?: string,
    settings?: NativeTurnSettingsSelection,
    message?: {
      /** 本次直接发送的正文。 */
      content: string;
      /** 本次直接发送的引用。 */
      conversationContext: ConversationContextDraft;
    },
  ): Promise<NativeOperationAcceptance | void>;
  /** 回答绑定原问题，独立于 Composer 普通消息草稿。 */
  answerAsyncQuestion(item: NativeSessionItemBuffer, answers: AsyncQuestionAnswer['answers'], asNewMessage?: boolean, answerAttachments?: Record<string, NativeConversationAttachment[]>): Promise<NativeOperationAcceptance | void>;
  retryPendingSend(clientUserMessageId: string, intent: 'check' | 'continue'): Promise<NativeOperationAcceptance | void>;
  /** 已失败轮次显式续跑，保留草稿与原轮次的发送事实。 */
  retryFailedTurn(providerTurnId: string): Promise<NativeOperationAcceptance | void>;
  cancelPendingSend(clientUserMessageId: string, returnToDraft?: boolean): Promise<void>;
  /** 临时卡片保存前需取得服务端提交身份。 */
  editQueuedSubmission(submissionId: string, content: string, attachments?: NativeConversationAttachment[], localOnly?: boolean): Promise<NativeQueueSnapshot>;
  retryQueuedSubmission(submissionId: string, rerouteSettings?: NativeNextTurnSettings, intent?: 'check' | 'continue'): Promise<NativeQueueSnapshot>;
  rerouteQueuedSubmission(submissionId: string, settings: NativeNextTurnSettings): Promise<NativeQueueSnapshot>;
  /** 删除仅作用于原消息对应的服务端提交。 */
  deleteQueuedSubmission(submissionId: string, localOnly?: boolean, returnToDraft?: boolean): Promise<NativeQueueSnapshot>;
  /** 调序保留完整队列，并等待被移动的本地消息接纳。 */
  reorderQueue(orderedSubmissionIds: string[], localMessageIds?: ReadonlySet<string>): Promise<NativeQueueSnapshot>;
  /** 接纳本地队列身份后，将原提交引导到指定轮次。 */
  sendQueuedNow(submissionId: string, expectedTurnId: string, localOnly?: boolean): Promise<NativeOperationAcceptance>;
  resumeQueue(): Promise<NativeQueueSnapshot>;
  recoverQueue(intent: 'check' | 'continue'): Promise<NativeQueueSnapshot>;

  restoreArchivedConversation(): Promise<NativeConversationSnapshot>;
  interruptActiveTurn(targetTurnId?: string): Promise<NativeOperationAcceptance>;
  respondToRequest(requestId: string, response: Record<string, unknown>): Promise<{ operation: Record<string, unknown>; request: NativePendingRequest }>;

  snoozeRequest(requestId: string): Promise<{ request: NativePendingRequest }>;

  respondToPlanImplementationRequest(
    requestId: string,
    input: {
      action: 'implement' | 'refine' | 'dismiss';
      feedback?: string;
      /** 随修改意见交付的附件。 */
      attachments?: NativeConversationAttachment[];
    },
  ): Promise<void>;
  setPermissionMode(permissionMode: NativePermissionMode): Promise<NativeConversationSnapshot>;

  setCollaborationMode(collaborationMode: NativeCollaborationMode): Promise<NativeConversationSnapshot>;
  setNextTurnSettings(settings: NativeNextTurnSettings): Promise<NativeNextTurnSettings>;
  loadEarlierHistory(): Promise<void>;
  /** 全历史目录由工作面按进入、重连和稳定消息变化刷新。 */
  /** 系统消息回执归入当前会话，不触发 Provider。 */
  saveSystemMessage(input: ConversationSystemMessageInput): Promise<ConversationSystemMessage>;
  /** 系统消息历史独立补页。 */
  loadEarlierSystemMessages(): Promise<void>;
  loadNavigation(): Promise<ConversationNavigationSnapshot>;
  /** 导航只补齐指定轮次模型正文，处理过程继续由展开入口读取。 */
  loadNavigationTurn(turnId: string): Promise<void>;
  /** 仅首次读取采用指定方向；已有详情始终沿原游标补齐。 */
  loadTurnProcess(turnId: string, startAtBeginning?: boolean, group?: ConversationProcessGroup): Promise<void>;
  loadConversationResources(recoverEntryIds?: readonly string[]): Promise<void>;
  loadTurnArtifacts(turnId: string): Promise<void>;
  loadV2Content(handle: string): Promise<void>;
  loadV2ToolResult(handle: string, offset?: number): Promise<NativeConversationToolResultPage>;
}

export interface SessionControllerDiagnostics {
  syncProjectionSuspended: boolean;
  lastAppliedSyncEventSequence: number;
  pendingSyncGapEntries: number;
  pendingSyncGapBytes: number;
  pendingRenderDeltaEntries: number;
  pendingRenderDeltaBytes: number;
  hydrationBufferEntries: number;
  hydrationBufferBytes: number;
  realtimeBufferWatermarks: Readonly<Record<string, { entries: number; bytes: number }>>;
}

interface PendingSendEnvelope {
  /** 绑定原始异步问题，沿用现有提交及确认链路。 */
  questionAnswer?: AsyncQuestionAnswer;
  /** 发送或入队时已经释放输入框，后续发送与确认不得再清空用户的新草稿。 */
  composerConsumed?: boolean;
  fingerprint: string;
  content: string;
  displayText: string;
  draft: string;
  attachments: NativeConversationAttachment[];
  composerAttachments: NativeConversationAttachment[];
  browserSubmission: ZeusBrowserPreparedSubmission | null;
  contextDraft: ConversationContextDraft;
  delivery: 'queue' | 'steer_now';
  expectedTurnId?: string;
  model?: string;
  agentKind?: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok';
  effort?: string;
  /** 本次发送冻结的窗口容量。 */
  contextCapacityTokens?: number | null;
  serviceTier?: string | null;
  permissionMode?: NativePermissionMode;
  collaborationMode: NativeCollaborationMode;
  pluginReferences?: PluginSkillReference[];
  expertMentions?: Array<{ employeeId: string }>;
  skillReferences?: Array<{ id: string }>;
  computerUseRequested?: boolean;
  idempotencyKey: string;
  clientUserMessageId: string;
  startedAt?: string;
  deliveryState?: 'pending' | 'accepted' | 'failed' | 'uncertain';
  deliveryError?: NativeSessionError;
  acceptance?: NativeOperationAcceptance;
  browserCommentsMarked?: boolean;
}

/** 失败输入的完整编辑内容，删除确认前不进入可发送的草稿。 */
type FailedDraftInput = Omit<NativePendingDraftReturn, 'submission'>;

interface PendingBrowserCommentMark {
  id: string;
  groups: Array<{
    tabId: string;
    commentIds: string[];
  }>;
}

type FailedSendReconciliation = { kind: 'durable'; acceptance: NativeOperationAcceptance } | { kind: 'terminal' } | { kind: 'absent' } | { kind: 'unknown' };

interface PersistedDraft {
  draft: string;
  attachments: NativeConversationAttachment[];
  browserSubmission?: ZeusBrowserPreparedSubmission | null;
  contextDraft?: ConversationContextDraft;
  /** 旧草稿的单消息发送槽，仅用于读取迁移。 */
  pendingSend?: PendingSendEnvelope;
  /** 每条未完成发送按自己的客户端消息身份保存，彼此不构成互斥。 */
  recoverableSends?: PendingSendEnvelope[];
  deferredSends?: PendingSendEnvelope[];
  /** 已由服务端接纳、但尚未被持久正文接管的本地显示记录。 */
  acceptedDisplaySends?: PendingSendEnvelope[];
  pendingBrowserCommentMarks?: PendingBrowserCommentMark[];
  pendingDraftReturn?: NativePendingDraftReturn;
}

interface SocketLifecycle {
  opened: Promise<void>;
  isDisconnected(): boolean;
  markInactive(): void;
}

/** 历史读取只需要准确轮次身份和状态，不补造首屏之外的完整轮次记录。 */
interface SessionTurnReadIdentity {
  /** 服务端本地轮次身份，正文与过程接口共用。 */
  id: string;
  /** 真实目录或已加载轮次提供的 Provider 身份。 */
  providerTurnId: string | null;
  /** 准确轮次状态仅用于选择首次读取方向。 */
  status: string;
}

class SocketDisconnectedDuringHydrationError extends Error {
  constructor() {
    super('Zeus event socket disconnected during authoritative conversation hydration.');
    this.name = 'SocketDisconnectedDuringHydrationError';
  }
}

export function createSessionController(options: CreateSessionControllerOptions): SessionController {
  const storage = options.storage ?? browserStorage();
  const storageKey = conversationDraftStorageKey(options.projectId, options.conversationId);
  const persisted = readPersistedDraft(storage, storageKey);
  /** 重启后没有请求仍在本进程发送；旧单槽记录按自身状态迁入独立消息账本。 */
  const legacySend = persisted.pendingSend
    ? {
        ...persisted.pendingSend,
        deliveryState: !persisted.pendingSend.deliveryState || persisted.pendingSend.deliveryState === 'pending' ? ('uncertain' as const) : persisted.pendingSend.deliveryState,
      }
    : null;
  /** 客户端消息身份唯一；每条消息独立保留重试、取消和只读核对所需的冻结 envelope。 */
  let recoverableSends: PendingSendEnvelope[] = [
    ...new Map(
      [...(persisted.recoverableSends ?? []), ...(legacySend ? [legacySend] : [])].map((envelope) => [
        envelope.clientUserMessageId,
        !envelope.deliveryState || envelope.deliveryState === 'pending' || envelope.deliveryError?.code === 'ZEUS_NATIVE_ACCEPTANCE_HYDRATION_PENDING'
          ? { ...envelope, deliveryState: 'uncertain' as const, deliveryError: undefined }
          : envelope,
      ]),
    ).values(),
  ];
  let deferredSends: PendingSendEnvelope[] = (persisted.deferredSends ?? []).map((envelope) => ({
    ...envelope,
    composerConsumed: true,
    startedAt: envelope.startedAt ?? new Date().toISOString(),
  }));
  /** 上次进程留下的待发请求先等权威队列，避免正文首帧触发历史重发。 */
  const restoredDeferredSends = new Set(deferredSends);
  /** 发送占用释放后，显示记录独立保留到同一持久正文到达。 */
  let acceptedDisplaySends: PendingSendEnvelope[] = persisted.acceptedDisplaySends ?? [];
  let pendingBrowserCommentMarks = persisted.pendingBrowserCommentMarks ?? [];
  const cachedStateCandidate =
    options.initialCachedState?.projectId === options.projectId &&
    options.initialCachedState.conversationId === options.conversationId &&
    options.initialCachedState.snapshot?.projectId === options.projectId &&
    options.initialCachedState.snapshot.id === options.conversationId
      ? options.initialCachedState
      : undefined;
  const initialCachedState = cachedStateCandidate?.snapshot
    ? {
        ...cachedStateCandidate,
        snapshot: resumeCachedConversationSnapshot(cachedStateCandidate.snapshot),
      }
    : undefined;
  const cachedItems = initialCachedState?.items ?? {};
  /**
   * 缓存里已经有同一条消息的持久条目时，本地乐观副本必须直接退休。
   * 否则同一句话会被画成两个气泡，而没有位置的那个会被排队规则钉在记录末尾。
   */
  const durableCachedIdentities = new Set(
    Object.values(cachedItems)
      .filter((item) => !item.optimistic)
      .map((item) => durableUserMessageIdentity(item))
      .filter((identity): identity is string => identity !== null),
  );
  /** 同一身份只能由发送账本或显示账本中的一方持有。 */
  const activeSendIdentities = new Set([...recoverableSends.map((envelope) => envelope.clientUserMessageId), ...deferredSends.map((envelope) => envelope.clientUserMessageId)]);
  acceptedDisplaySends = acceptedDisplaySends.filter((envelope) => !activeSendIdentities.has(envelope.clientUserMessageId) && !durableCachedIdentities.has(`user-message:${envelope.clientUserMessageId}`));
  /** 上个进程的接纳缓存只用于核对原回执，不能直接恢复成发送中的气泡。 */
  const restoredDisplays = new Set(acceptedDisplaySends);
  let checkingRestoredDisplays = false;
  const initialOptimisticItems = (options.initialOptimisticState?.itemOrder ?? [])
    .map((key) => options.initialOptimisticState?.items[key])
    .filter((item): item is NonNullable<typeof item> => Boolean(item?.optimistic && item.conversationId === options.conversationId))
    .filter((item) => {
      const identity = durableUserMessageIdentity(item);
      return identity === null || !durableCachedIdentities.has(identity);
    });
  const optimisticItems = Object.fromEntries(initialOptimisticItems.map((item) => [item.key, { ...item }]));
  const itemOrder = [...new Set([...(initialCachedState?.itemOrder ?? []), ...initialOptimisticItems.map((item) => item.key)])];
  let state: NativeSessionState = {
    ...(initialCachedState ?? createInitialSessionState()),
    transportState: 'disconnected',
    reconnectAttempt: 0,
    projectId: options.projectId,
    conversationId: options.conversationId,
    providerThreadId: initialCachedState?.providerThreadId ?? (initialOptimisticItems.length > 0 ? (options.initialOptimisticState?.providerThreadId ?? null) : null),
    conversationState: initialCachedState?.conversationState ?? options.initialOptimisticState?.conversationState ?? (initialOptimisticItems.length > 0 ? 'starting_turn' : 'native_loading'),
    items: { ...cachedItems, ...optimisticItems },
    itemOrder,
    providerSettings: initialCachedState?.providerSettings ?? (initialOptimisticItems.length > 0 ? (options.initialOptimisticState?.providerSettings ?? null) : null),
    transcriptRevision: (initialCachedState?.transcriptRevision ?? 0) + initialOptimisticItems.filter((item) => !(item.key in cachedItems)).length,
    queue: initialCachedState?.queue ?? options.initialOptimisticState?.queue ?? null,
    draft: persisted.draft || options.initialOptimisticState?.draft || '',
    attachments: persisted.attachments.length > 0 ? persisted.attachments : (options.initialOptimisticState?.attachments ?? []),
    browserSubmission: persisted.browserSubmission ?? options.initialOptimisticState?.browserSubmission ?? null,
    contextDraft: persisted.contextDraft ?? options.initialOptimisticState?.contextDraft ?? structuredClone(emptyConversationContextDraft),
    pendingDraftReturn: persisted.pendingDraftReturn ?? null,
    busyOperation: null,
    error: initialCachedState?.error?.recoveryRequired ? null : (initialCachedState?.error ?? null),
  };
  /** 每条历史发送只恢复自己的气泡和操作，不改变 Composer，也不改变其他消息状态。 */
  for (const recoveredSend of recoverableSends) {
    const previousConversationState = state.conversationState;
    const startedAt = recoveredSend.startedAt ?? new Date().toISOString();
    recoveredSend.startedAt = startedAt;
    state = sessionReducer(state, {
      type: 'send_started',
      clientUserMessageId: recoveredSend.clientUserMessageId,
      durableClientUserMessageId: recoveredSend.clientUserMessageId,
      draft: recoveredSend.displayText,
      composerDraft: recoveredSend.draft,
      attachments: recoveredSend.composerAttachments,
      submittedAttachments: recoveredSend.attachments,
      browserSubmission: recoveredSend.browserSubmission,
      contextDraft: recoveredSend.contextDraft,
      browserComments: recoveredSend.browserSubmission?.comments ?? [],
      delivery: recoveredSend.delivery,
      ...(recoveredSend.questionAnswer ? { questionAnswer: recoveredSend.questionAnswer } : {}),
      previousConversationState,
      startedAt,
      restored: true,
      preserveComposer: true,
    });
    if (recoveredSend.deliveryState === 'failed') {
      state = sessionReducer(state, {
        type: 'send_failed',
        clientUserMessageId: recoveredSend.clientUserMessageId,
        previousConversationState,
        error: recoveredSend.deliveryError ?? { code: 'ZEUS_CONVERSATION_SEND_FAILED', message: '消息发送失败。', recoveryRequired: false, retryable: true },
      });
    } else if (recoveredSend.deliveryState === 'accepted' && recoveredSend.acceptance) {
      /** 恢复数据只采纳明确字符串身份，避免旧草稿中的宽类型污染消息归属。 */
      const recoveredProviderTurnId = recoveredSend.acceptance.submission?.providerTurnId ?? recoveredSend.acceptance.operation.providerTurnId;
      state = sessionReducer(state, {
        type: 'send_accepted',
        clientUserMessageId: recoveredSend.clientUserMessageId,
        status: acceptedStatus(recoveredSend.acceptance),
        ...(recoveredSend.acceptance.submission?.id ? { submissionId: recoveredSend.acceptance.submission.id } : {}),
        ...(typeof recoveredProviderTurnId === 'string' && recoveredProviderTurnId ? { providerTurnId: recoveredProviderTurnId } : {}),
      });
    } else {
      state = sessionReducer(state, {
        type: 'send_uncertain',
        clientUserMessageId: recoveredSend.clientUserMessageId,
        previousConversationState,
        ...(recoveredSend.deliveryError ? { error: recoveredSend.deliveryError } : {}),
      });
    }
  }
  if (deferredSends.length > 0) {
    const currentDraft = state.draft;
    const currentAttachments = state.attachments;
    const currentBrowserSubmission = state.browserSubmission;
    const currentContextDraft = state.contextDraft;
    for (const envelope of deferredSends) {
      state = sessionReducer(state, {
        type: 'send_started',
        clientUserMessageId: envelope.clientUserMessageId,
        durableClientUserMessageId: envelope.clientUserMessageId,
        draft: envelope.displayText,
        composerDraft: envelope.draft,
        attachments: envelope.composerAttachments,
        submittedAttachments: envelope.attachments,
        browserSubmission: envelope.browserSubmission,
        contextDraft: envelope.contextDraft,
        browserComments: envelope.browserSubmission?.comments ?? [],
        delivery: envelope.delivery,
        ...(envelope.questionAnswer ? { questionAnswer: envelope.questionAnswer, preserveComposer: true } : {}),
        previousConversationState: state.conversationState,
        startedAt: envelope.startedAt ?? new Date().toISOString(),
        restored: true,
        queuedUntilHydrated: true,
      });
    }
    state = { ...state, draft: currentDraft, attachments: currentAttachments, browserSubmission: currentBrowserSubmission, contextDraft: currentContextDraft };
  }
  let socket: WebSocket | null = null;
  let socketLifecycle: SocketLifecycle | null = null;
  let realtimeSubscribed = false;
  let realtimeConnectionPromise: Promise<void> | null = null;
  let connectionToken = 0;
  /** 同一连接、同一正文水位的渐进快照只触发一次附属信息读取。 */
  let metadataHydrationConnection = -1;
  /** 连接换代或销毁时取消所有正在读取的恢复上下文。 */
  const transcriptHydrations = new Set<TranscriptHydrationContext>();
  let sessionMetricsHydrationToken = 0;
  /** 同时只允许一个环境读取，连续命令合并为读取后的下一次刷新。 */
  let executionContextHydrationPending = false;
  /** 读取期间有更新时丢弃旧结果，继续取得最新执行目录。 */
  let executionContextHydrationRequested = false;
  let identityEpoch = 0;
  let disposed = false;
  let startPromise: Promise<void> | null = null;
  /** 所有连接入口正在接管的快照与事件流，正文读取复用同一水合任务。 */
  let hydrationPromise: Promise<void> | null = null;
  let reconnectLoopPromise: Promise<void> | null = null;
  /** 磁盘显示缓存不能充当恢复事件订阅的权威基线。 */
  let hasCompleteSnapshot = false;
  let reconnectLoopEpoch = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveReconnectTimer: ((shouldContinue: boolean) => void) | null = null;
  let requestRefresh: Promise<void> | null = null;
  let requestRefreshAgain = false;
  let requestRefreshRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let requestRefreshRetryAttempt = 0;
  /** 发送结果待核对的静默读取任务；同一时刻只读一份会话快照。 */
  let pendingSendReconcileRun: Promise<void> | null = null;
  /** 每条消息独立排队核对；Map 保证同一客户端消息身份只保留最新 envelope。 */
  const pendingSendReconcileQueue = new Map<string, PendingSendEnvelope>();
  /** 会话销毁时立即结束退避等待，不留下后台计时器。 */
  let finishPendingSendReconcileWait: (() => void) | null = null;
  const requestsAwaitingDetails = new Set<string>();
  const resolvedRequestIds = new Set<string>();
  let targetedHydrationBuffer: BufferedRealtimeEvents | null = null;
  let lastAppliedSyncEventSequence = 0;
  let syncProjectionSuspended = false;
  const pendingSyncGapEvents = new Map<number, NativeRealtimeEventEnvelope>();
  const pendingSyncGapEventBytes = new Map<number, number>();
  let pendingSyncGapBytes = 0;
  let syncGapRecoveryPromise: Promise<void> | null = null;
  const pendingRenderDeltas = new Map<string, NativeConversationEvent>();
  const pendingRenderDeltaBytes = new Map<string, number>();
  let pendingRenderBytes = 0;
  const fullChangeSetHydrationRevisions = new Map<string, string>();
  /** 同一 Snapshot 内容句柄只允许一个完整读取任务。 */
  const completeContentLoads = new Map<string, Promise<void>>();
  /** 当前会话最多复用六十四个不可变输出页，折叠后再次阅读无需重发已读请求。 */
  const toolResultPageLoads = new Map<string, Promise<NativeConversationToolResultPage>>();
  /** 同轮过程重建时让旧方向的迟到响应失效，避免覆盖新的首屏游标。 */
  const turnDetailLoadRevisions = new Map<string, number>();
  /** 连接换代时立即唤醒完整内容读取的重试等待。 */
  const completeContentRetryWaiters = new Set<() => void>();
  // steer 请求确认前保留队列中的可见占位；只有 steering 事件或明确回队事件到达后才交给正常投影。
  let renderDeltaTimer: ReturnType<typeof setTimeout> | null = null;
  /** 消息发送按客户端消息身份独立执行，不占用会话级操作锁。 */
  const sendOperations = new Map<string, Promise<NativeOperationAcceptance | void>>();
  /** 权威事件可独立结束接纳等待，不必等待原 HTTP 连接关闭。 */
  const sendAcceptanceResolvers = new Map<string, (acceptance: NativeOperationAcceptance | void) => void>();
  let activeOperation: { key: string; promise: Promise<unknown> } | null = null;
  /** 卡片动作按点击顺序执行，等待发送接纳时不占用会话操作锁。 */
  let queueMutationTail = Promise.resolve();
  let browserCommentMarkFlush: Promise<void> | null = null;
  let nextTurnSettingsWrite: Promise<NativeNextTurnSettings> | null = null;
  let nextTurnSettingsRevision = 0;
  const listeners = new Set<() => void>();
  /** 资源请求属于当前会话控制器，退出或重连时终止旧网络读取。 */
  const resourceRequests = new Set<AbortController>();
  const createId = options.createId ?? defaultCreateId;
  const realtimeBufferWatermarks = new Map<RealtimeBufferKind, { entries: number; bytes: number; entryBucket: number; byteBucket: number }>();

  function observeRealtimeBufferWatermark(kind: RealtimeBufferKind, entries: number, bytes: number): void {
    const entryBucket = entries > 0 ? Math.floor(Math.log2(entries)) : 0;
    const byteBucket = bytes > 0 ? Math.floor(Math.log2(bytes)) : 0;
    const previous = realtimeBufferWatermarks.get(kind);
    const next = {
      entries: Math.max(previous?.entries ?? 0, entries),
      bytes: Math.max(previous?.bytes ?? 0, bytes),
      entryBucket: Math.max(previous?.entryBucket ?? 0, entryBucket),
      byteBucket: Math.max(previous?.byteBucket ?? 0, byteBucket),
    };
    realtimeBufferWatermarks.set(kind, next);
    if (previous && entryBucket <= previous.entryBucket && byteBucket <= previous.byteBucket) return;
    try {
      performance.measure('zeus.session.realtime_buffer.high_watermark', {
        start: performance.now(),
        duration: 0,
        detail: { kind, entries: next.entries, bytes: next.bytes, ...sessionRealtimeBufferBudget },
      });
    } catch {
      // Performance Timeline 不可用时不改变会话投影语义。
    }
  }

  function clearPendingSyncGapEvents(): void {
    pendingSyncGapEvents.clear();
    pendingSyncGapEventBytes.clear();
    pendingSyncGapBytes = 0;
  }

  function deletePendingSyncGapEvent(sequence: number): void {
    const bytes = pendingSyncGapEventBytes.get(sequence) ?? 0;
    if (!pendingSyncGapEvents.delete(sequence)) return;
    pendingSyncGapEventBytes.delete(sequence);
    pendingSyncGapBytes = Math.max(0, pendingSyncGapBytes - bytes);
  }

  function queuePendingSyncGapEvent(sequence: number, event: NativeRealtimeEventEnvelope): boolean {
    const existingBytes = pendingSyncGapEventBytes.get(sequence) ?? 0;
    const bytes = estimateNativeRealtimeEventBytes(event);
    const nextEntries = pendingSyncGapEvents.has(sequence) ? pendingSyncGapEvents.size : pendingSyncGapEvents.size + 1;
    const nextBytes = pendingSyncGapBytes - existingBytes + bytes;
    if (nextEntries > sessionRealtimeBufferBudget.maxEntries || nextBytes > sessionRealtimeBufferBudget.maxBytes) {
      clearPendingSyncGapEvents();
      failConversationSync(realtimeBufferBudgetError('sync-gap'));
      return false;
    }
    pendingSyncGapEvents.set(sequence, event);
    pendingSyncGapEventBytes.set(sequence, bytes);
    pendingSyncGapBytes = nextBytes;
    observeRealtimeBufferWatermark('sync-gap', nextEntries, nextBytes);
    return true;
  }

  function clearPendingRenderDeltas(): void {
    pendingRenderDeltas.clear();
    pendingRenderDeltaBytes.clear();
    pendingRenderBytes = 0;
  }

  /** 批次内只归约状态，批次结束时统一通知订阅者。 */
  let renderBatchActive = false;
  let renderBatchChanged = false;

  /** 位置换代期间保留旧历史，服务端动作按原顺序接管；本地输入不等待位置读取。 */
  let placementRecovery: Promise<void> | null = null;
  let placementEpoch = Math.max(1, state.currentReasoningItem?.transcript?.placement.orderEpoch ?? 1, ...Object.values(state.items).map((item) => item.transcript?.placement.orderEpoch ?? 1));
  const placementActions: Parameters<typeof sessionReducer>[1][] = [];
  let placementBufferBytes = 0;
  /** 作废已失败或已关闭的异步位置请求，避免旧请求接管新一轮状态。 */
  let placementRecoveryGeneration = 0;

  /** 收集动作中实际出现的持久身份，包含等待接管时新到的条目。 */
  function actionTranscripts(action: Parameters<typeof sessionReducer>[1]): ConversationTranscriptEnvelope[] {
    if (action.type === 'system_messages_loaded') return action.page.items.map((message) => message.transcript);
    if (action.type === 'snapshot_hydrated' || action.type === 'snapshot_v2_page_merged')
      return [...action.snapshot.items, ...action.snapshot.requests, ...(action.snapshot.systemMessages?.items ?? [])].flatMap((item) => (item.transcript ? [item.transcript] : []));
    if (action.type === 'pending_requests_hydrated') return [...action.requests, ...(action.items ?? [])].flatMap((item) => (item.transcript ? [item.transcript] : []));
    if (action.type === 'event_received') {
      const payload = action.event.payload;
      const candidates = [
        payload,
        ...('message' in payload && payload.message && typeof payload.message === 'object' ? [payload.message] : []),
        ...('request' in payload && payload.request ? [payload.request] : []),
        ...('execution' in payload ? [payload.execution] : []),
        ...('executions' in payload && Array.isArray(payload.executions) ? payload.executions : []),
      ];
      return candidates.flatMap((item) => (item && typeof item === 'object' && 'transcript' in item && item.transcript ? [item.transcript as ConversationTranscriptEnvelope] : []));
    }
    return [];
  }

  /** 缓冲动作尚未进入状态，也必须同时核对用户正式身份与事件携带的 Provider 别名。 */
  function actionTranscriptEntryIds(action: Parameters<typeof sessionReducer>[1]): string[] {
    /** 原始身份用于确认别名退休，不能只请求替换后的正式身份。 */
    const ids = new Set(actionTranscripts(action).map((envelope) => envelope.placement.entryId));
    /** 快照、分页和待处理交互沿用同一份用户身份解析。 */
    const items = action.type === 'snapshot_hydrated' || action.type === 'snapshot_v2_page_merged' ? action.snapshot.items : action.type === 'pending_requests_hydrated' ? (action.items ?? []) : [];
    for (const item of items) {
      /** 只使用显式客户端关联，不用消息内容或时间推测身份。 */
      const identity = durableUserMessageIdentity(item);
      if (identity) ids.add(identity);
    }
    if (action.type === 'event_received' && (action.event.type === 'conversation.item.started' || action.event.type === 'conversation.item.delta' || action.event.type === 'conversation.item.completed')) {
      /** 首次用户回显可能与位置重排同时到达，此时旧状态还没有这条消息。 */
      const payload = action.event.payload;
      /** 将实时字段映射到共享身份读取器，保持与快照和缓存的规则一致。 */
      const identity = durableUserMessageIdentity({ type: payload.itemType, payload: payload.itemPayload, transcript: payload.transcript });
      if (identity) ids.add(identity);
    }
    return [...ids];
  }

  /** 分批核对同一代次；跨批又发生重编号时丢弃整批证据重新读取。 */
  async function recoverTranscriptPlacements(generation: number): Promise<void> {
    if (!options.client.loadNativeConversationTranscriptPlacements) throw new Error('当前客户端缺少位置核对接口。');
    const placements = new Map<string, ConversationTranscriptPlacementBatch['placements'][number]>();
    const removed = new Set<string>();
    let epoch = 0;
    let revision = 0;
    let earliestRevision = Number.MAX_SAFE_INTEGER;
    while (!disposed && generation === placementRecoveryGeneration) {
      const ids = new Set([
        ...Object.values(state.items).flatMap((item) => {
          /** 正式位置与旧别名一起核对，合并身份时原位交接正文，并阻止旧事件重新引入别名。 */
          const entryId = sessionTranscriptEntryId(item);
          return [...(entryId ? [entryId] : []), ...(item.transcript ? [item.transcript.placement.entryId] : [])];
        }),
        ...(state.currentReasoningItem?.transcript ? [state.currentReasoningItem.transcript.placement.entryId] : []),
        ...Object.values(state.systemMessages ?? {}).map((message) => message.transcript.placement.entryId),
        ...state.pendingRequests.flatMap((request) => (request.transcript ? [request.transcript.placement.entryId] : [])),
      ]);
      for (const action of placementActions) for (const entryId of actionTranscriptEntryIds(action)) ids.add(entryId);
      const remaining = [...ids].filter((id) => !placements.has(id) && !removed.has(id));
      if (remaining.length === 0) {
        const notices = placementActions.flatMap((action) => (action.type === 'event_received' && action.event.type === 'conversation.transcript.placement.changed' ? [action.event.payload] : []));
        const requestedEpoch = Math.max(placementEpoch, ...notices.map((notice) => notice.orderEpoch), ...placementActions.flatMap(actionTranscripts).map((envelope) => envelope.placement.orderEpoch));
        if (ids.size && (epoch < requestedEpoch || notices.some((notice) => notice.revision > earliestRevision))) {
          placements.clear();
          removed.clear();
          earliestRevision = Number.MAX_SAFE_INTEGER;
          continue;
        }
        const actions = placementActions.splice(0);
        placementBufferBytes = 0;
        placementEpoch = epoch || requestedEpoch;
        placementRecovery = null;
        dispatch({
          type: 'transcript_placements_hydrated',
          actions,
          batch: { conversationId: options.conversationId, orderEpoch: placementEpoch, revision, placements: [...placements.values()], removedEntryIds: [...removed], uncoveredEntryIds: [] },
        });
        return;
      }
      const batch = await options.client.loadNativeConversationTranscriptPlacements(options.projectId, options.conversationId, remaining.slice(0, 256), epoch || undefined);
      if (disposed || generation !== placementRecoveryGeneration) return;
      if (batch.uncoveredEntryIds.length > 0 && batch.placements.length === 0 && batch.removedEntryIds.length === 0) throw new Error('已加载消息的位置无法核对，保留原画面等待重新同步。');
      if (epoch && batch.orderEpoch !== epoch) {
        placements.clear();
        removed.clear();
        earliestRevision = Number.MAX_SAFE_INTEGER;
      }
      epoch = batch.orderEpoch;
      earliestRevision = Math.min(earliestRevision, batch.revision);
      revision = Math.max(revision, batch.revision);
      for (const placement of batch.placements) placements.set(placement.entryId, placement);
      for (const id of batch.removedEntryIds) removed.add(id);
    }
  }

  /** 连接与本地输入同步更新，服务端历史与位置继续在同一次归约中接管。 */
  function dispatch(action: Parameters<typeof sessionReducer>[1]): void {
    /** 连接就绪不能等待正文位置，否则续发会读到旧连接状态并失去唤醒；本地输入同样不依赖持久位置。 */
    const immediateAction =
      action.type === 'transport_changed' ||
      ((action.type === 'operation_started' || action.type === 'operation_finished') && action.operation.startsWith('queue:return-to-draft:')) ||
      action.type === 'reasoning_text_page' ||
      action.type === 'draft_changed' ||
      action.type === 'attachments_changed' ||
      action.type === 'browser_submission_changed' ||
      action.type === 'context_draft_changed' ||
      action.type === 'draft_return_pending' ||
      action.type === 'send_started' ||
      action.type === 'send_failed' ||
      action.type === 'send_reconcile_progress' ||
      action.type === 'send_uncertain';
    /** 历史接管前补齐已加载用户输入的位置，不能先把它排到有位置的回复之后。 */
    const missingInputPlacement =
      (action.type === 'snapshot_hydrated' || action.type === 'snapshot_v2_page_merged') &&
      Object.values(state.items).some((item) => (!item.transcript || item.transcript.placement.order === null) && sessionTranscriptEntryId(item) !== null);
    /** 本次动作携带的持久位置同时用于判断缺项和代次。 */
    const transcripts = actionTranscripts(action);
    /** 冷加载时旧状态还没有本次快照条目，需直接核对入站条目是否缺整数位置。 */
    const incomingMissingPlacement = (action.type === 'snapshot_hydrated' || action.type === 'snapshot_v2_page_merged') && transcripts.some((envelope) => envelope.placement.order === null);
    const incomingEpoch =
      action.type === 'event_received' && action.event.type === 'conversation.transcript.placement.changed' ? action.event.payload.orderEpoch : Math.max(0, ...transcripts.map((envelope) => envelope.placement.orderEpoch));
    /** 只有完整首屏可以建立初始顺序，分页和实时事件仍需与已有消息核对。 */
    const snapshot = action.type === 'snapshot_hydrated' ? action.snapshot : undefined;
    /** 快照头带有代次，空正文也能确定后来消息应沿用的顺序。 */
    const snapshotEpoch = snapshot?.snapshotV2?.orderEpoch;
    // 空白会话没有旧顺序需要换代。首份权威快照已为全部条目提供同代位置时，直接接管该代次。
    if (
      snapshot &&
      snapshotEpoch !== undefined &&
      snapshotEpoch > placementEpoch &&
      !placementRecovery &&
      !state.snapshot &&
      !Object.keys(state.items).length &&
      !state.pendingRequests.length &&
      !Object.keys(state.systemMessages ?? {}).length &&
      transcripts.length === snapshot.items.length + snapshot.requests.length + (snapshot.systemMessages?.items.length ?? 0) &&
      transcripts.every(({ placement }) => placement.orderEpoch === snapshotEpoch && Number.isSafeInteger(placement.order))
    ) {
      placementEpoch = snapshotEpoch;
    }
    if (
      !immediateAction &&
      action.type !== 'transcript_placements_hydrated' &&
      (placementRecovery ||
        missingInputPlacement ||
        incomingMissingPlacement ||
        (incomingEpoch > 0 && incomingEpoch !== placementEpoch) ||
        (action.type === 'event_received' && action.event.type === 'conversation.transcript.placement.changed'))
    ) {
      placementBufferBytes += new TextEncoder().encode(JSON.stringify(action)).byteLength;
      placementActions.push(action);
      if (placementActions.length > sessionRealtimeBufferBudget.maxEntries || placementBufferBytes > sessionRealtimeBufferBudget.maxBytes) {
        placementActions.length = 0;
        placementBufferBytes = 0;
        placementRecovery = null;
        placementRecoveryGeneration += 1;
        failConversationSync(new Error('位置接管期间的消息缓冲超过预算。'));
        return;
      }
      if (!placementRecovery) {
        const generation = ++placementRecoveryGeneration;
        const recovery = Promise.resolve()
          .then(() => recoverTranscriptPlacements(generation))
          .catch((error: unknown) => {
            if (disposed || generation !== placementRecoveryGeneration) return;
            placementActions.length = 0;
            placementBufferBytes = 0;
            placementRecovery = null;
            failConversationSync(error);
          })
          .finally(() => {
            if (placementRecovery === recovery) placementRecovery = null;
          });
        placementRecovery = recovery;
      }
      return;
    }
    const previousThreadId = state.providerThreadId;
    const previousTransportKind = state.snapshot?.transportKind ?? null;
    const next = sessionReducer(state, action);
    if (next === state) return;
    state = next;
    if (reconcileAcceptedDisplays()) persistDraft();
    if (state.providerThreadId !== previousThreadId || (state.snapshot?.transportKind ?? null) !== previousTransportKind) identityEpoch += 1;
    if (renderBatchActive) renderBatchChanged = true;
    else for (const listener of listeners) listener();
  }

  /** 只有存活的控制器可以保存草稿，避免迟到回执覆盖重新打开后的输入与评论。 */
  function persistDraft(): void {
    if (disposed || (!storage && typeof window === 'undefined')) return;
    /** 正文、附件和评论作为同一份草稿写入，不能只保存其中一部分。 */
    const { draft, attachments, browserSubmission, contextDraft, pendingDraftReturn } = state;
    try {
      if (!storage) throw new Error('本地草稿存储不可用。');
      if (
        !draft &&
        attachments.length === 0 &&
        !browserSubmission &&
        !pendingDraftReturn &&
        !hasConversationContext(contextDraft) &&
        recoverableSends.length === 0 &&
        deferredSends.length === 0 &&
        acceptedDisplaySends.length === 0 &&
        pendingBrowserCommentMarks.length === 0
      ) {
        storage.removeItem(storageKey);
        return;
      }
      storage.setItem(
        storageKey,
        JSON.stringify({
          draft,
          attachments,
          ...(browserSubmission ? { browserSubmission } : {}),
          ...(hasConversationContext(contextDraft) ? { contextDraft } : {}),
          ...(pendingDraftReturn ? { pendingDraftReturn } : {}),
          ...(recoverableSends.length > 0 ? { recoverableSends } : {}),
          ...(deferredSends.length > 0 ? { deferredSends } : {}),
          ...(acceptedDisplaySends.length > 0 ? { acceptedDisplaySends } : {}),
          ...(pendingBrowserCommentMarks.length > 0 ? { pendingBrowserCommentMarks } : {}),
        } satisfies PersistedDraft),
      );
    } catch (error) {
      reportApplicationError(error, { title: '草稿保存失败', summary: '输入和评论仍保留在当前窗口，但未能保存到本地。请先保留内容再退出 Zeus。' });
      throw error;
    }
  }

  /** 持久正文或明确终态清理显示账本；替代提交按权威队列同步换代。 */
  function reconcileAcceptedDisplays(): boolean {
    let changed = false;
    const retained = acceptedDisplaySends.flatMap((envelope) => {
      const restoredInHistory = state.queue?.recoveredSubmissions?.some((submission) => submission.clientUserMessageId === envelope.clientUserMessageId);
      if (restoredInHistory || selectHasConfirmedUserMessage(state, envelope.clientUserMessageId) || (state.snapshot && envelopeWasTerminalWithoutProviderFact(state.snapshot, envelope))) {
        restoredDisplays.delete(envelope);
        changed = true;
        return [];
      }
      const submissionId = envelope.acceptance?.submission?.id;
      const replacement = submissionId ? state.queue?.submissions.find((submission) => submission.replacementOfSubmissionId === submissionId) : undefined;
      if (!replacement) return [envelope];
      const replacementDisplay = replacementDisplayEnvelope(envelope, replacement);
      changed = true;
      return replacementDisplay ? [replacementDisplay] : [];
    });
    if (!changed) return false;
    acceptedDisplaySends = retained;
    return true;
  }

  /** 接纳回执释放发送占用时，按稳定身份保存唯一显示记录。 */
  function retainAcceptedDisplay(envelope: PendingSendEnvelope): void {
    if (selectHasConfirmedUserMessage(state, envelope.clientUserMessageId)) return;
    acceptedDisplaySends = [...acceptedDisplaySends.filter((candidate) => candidate.clientUserMessageId !== envelope.clientUserMessageId), envelope];
  }

  /** 明确删除或替换提交时同步移除旧显示记录，防止冷恢复复活。 */
  function removeAcceptedDisplay(submissionId: string, clientUserMessageId?: string): PendingSendEnvelope | undefined {
    const removed = acceptedDisplaySends.find((envelope) => envelope.acceptance?.submission?.id === submissionId || (clientUserMessageId ? envelope.clientUserMessageId === clientUserMessageId : false));
    if (!removed) return undefined;
    acceptedDisplaySends = acceptedDisplaySends.filter((envelope) => envelope !== removed);
    return removed;
  }

  function clearDraftIfItStillMatches(envelope: PendingSendEnvelope): void {
    if (envelope.questionAnswer) return;
    if (
      state.draft !== envelope.draft ||
      !sameAttachments(state.attachments, envelope.composerAttachments) ||
      !sameBrowserSubmission(state.browserSubmission, envelope.browserSubmission) ||
      !sameContextDraft(state.contextDraft, envelope.contextDraft)
    ) {
      return;
    }
    dispatch({ type: 'draft_changed', draft: '' });
    dispatch({ type: 'attachments_changed', attachments: [] });
    dispatch({ type: 'browser_submission_changed', browserSubmission: null });
    dispatch({ type: 'context_draft_changed', contextDraft: structuredClone(emptyConversationContextDraft) });
  }

  /** 当前编辑内容与本次取回不同时，原消息仍留在队列。 */
  function requireFailedDraftSlot(input: FailedDraftInput): void {
    if ((state.draft.trim() && state.draft !== input.draft) || (hasConversationContext(state.contextDraft) && !sameContextDraft(state.contextDraft, input.contextDraft))) {
      throw Object.assign(new Error('请先处理输入框中的草稿，再取回这条消息。'), { code: 'ZEUS_CONVERSATION_COMPOSER_DRAFT_OCCUPIED' });
    }
  }

  /** 确认原提交已退出发送后，一起恢复正文与附件。 */
  function restoreFailedInput(input: FailedDraftInput): void {
    dispatch({ type: 'draft_changed', draft: input.draft });
    dispatch({ type: 'attachments_changed', attachments: mergeAttachments(state.attachments, input.composerAttachments) });
    if (input.browserSubmission) dispatch({ type: 'browser_submission_changed', browserSubmission: mergeBrowserSubmissions(state.browserSubmission, input.browserSubmission) });
    /** 取回期间新增的引用保留，按原身份合并引用与改动批注。 */
    const currentContext = state.contextDraft;
    dispatch({
      type: 'context_draft_changed',
      contextDraft: {
        ...input.contextDraft,
        ...(currentContext.sourceConversation ? { sourceConversation: currentContext.sourceConversation } : {}),
        responseAnnotations: dedupeById([...input.contextDraft.responseAnnotations, ...currentContext.responseAnnotations]),
        codeComments: dedupeById([...input.contextDraft.codeComments, ...currentContext.codeComments]),
      },
    });
  }

  /** 用权威替代提交更新同一条本地显示记录，旧提交身份不会在冷恢复中复活。 */
  function replacementDisplayEnvelope(previous: PendingSendEnvelope | undefined, submission: NativeQueuedSubmission): PendingSendEnvelope | null {
    if (!submission.clientUserMessageId) return null;
    /** 替代提交返回的附件和上下文已经是当前权威输入。 */
    const attachments = submission.attachments ?? previous?.attachments ?? [];
    /** 显示账本只恢复正文，不参与再次发送；回执身份用于后续明确删除和持久正文接管。 */
    const acceptance: NativeOperationAcceptance = {
      operation: { status: submission.status, clientUserMessageId: submission.clientUserMessageId, ...(submission.providerTurnId ? { providerTurnId: submission.providerTurnId } : {}) },
      conversation: { id: options.conversationId },
      submission: {
        id: submission.id,
        status: submission.status,
        clientUserMessageId: submission.clientUserMessageId,
        ...(submission.providerTurnId ? { providerTurnId: submission.providerTurnId } : {}),
        ...(submission.createdAt ? { createdAt: submission.createdAt } : {}),
      },
    };
    return {
      ...(previous ?? {
        fingerprint: `accepted-display:${submission.id}`,
        draft: submission.composerDraft ?? submission.content,
        browserSubmission: null,
        pluginReferences: [],
        collaborationMode: state.snapshot?.collaborationMode ?? 'default',
        idempotencyKey: submission.clientUserMessageId,
      }),
      content: submission.content,
      displayText: submission.content,
      attachments,
      composerAttachments: attachments,
      contextDraft: submission.conversationContext ?? previous?.contextDraft ?? structuredClone(emptyConversationContextDraft),
      delivery: submission.delivery ?? previous?.delivery ?? 'queue',
      expectedTurnId: submission.expectedTurnId ?? undefined,
      ...(submission.questionAnswer ? { questionAnswer: submission.questionAnswer } : {}),
      clientUserMessageId: submission.clientUserMessageId,
      startedAt: submission.createdAt ?? previous?.startedAt ?? new Date().toISOString(),
      composerConsumed: true,
      deliveryState: 'accepted',
      acceptance,
    };
  }

  /** 将接纳显示记录投影到当前状态；持久正文稍后按同一身份原位接管。 */
  function projectAcceptedDisplay(envelope: PendingSendEnvelope, restored = false): void {
    if (!envelope.acceptance) return;
    dispatch({
      type: 'send_started',
      clientUserMessageId: envelope.clientUserMessageId,
      durableClientUserMessageId: envelope.clientUserMessageId,
      draft: envelope.displayText,
      composerDraft: envelope.draft,
      attachments: envelope.composerAttachments,
      submittedAttachments: envelope.attachments,
      browserSubmission: envelope.browserSubmission,
      contextDraft: envelope.contextDraft,
      browserComments: envelope.browserSubmission?.comments ?? [],
      delivery: envelope.delivery,
      ...(envelope.questionAnswer ? { questionAnswer: envelope.questionAnswer } : {}),
      previousConversationState: state.conversationState,
      startedAt: envelope.startedAt ?? new Date().toISOString(),
      restored,
      queuedUntilHydrated: true,
      preserveComposer: true,
    });
    dispatchSendAccepted(envelope.clientUserMessageId, envelope.acceptance);
  }

  /** 统一收敛队列和已确认替换的本地消息投影。 */
  async function applyAuthoritativeQueue(queue: NativeQueueSnapshot, replacedSubmissionId?: string): Promise<void> {
    const projectedQueue = queue;
    // 替换成功才移除原提交的本地气泡；编辑、改路由与重试共用已有移除逻辑。
    if (replacedSubmissionId) {
      /** 替换前先保存旧身份，队列回执可能已经不再包含原提交。 */
      const replacedSubmission = state.queue?.submissions.find((submission) => submission.id === replacedSubmissionId);
      /** 冷恢复账本与当前队列按同一提交身份一起换代。 */
      const previousDisplay = removeAcceptedDisplay(replacedSubmissionId, replacedSubmission?.clientUserMessageId);
      const replacement = projectedQueue.submissions.find((submission) => submission.replacementOfSubmissionId === replacedSubmissionId);
      dispatch({
        type: 'queued_submission_deleted',
        submissionId: replacedSubmissionId,
        ...(previousDisplay?.clientUserMessageId || replacedSubmission?.clientUserMessageId ? { clientUserMessageId: previousDisplay?.clientUserMessageId ?? replacedSubmission?.clientUserMessageId } : {}),
        queue: projectedQueue,
      });
      const replacementDisplay = replacement ? replacementDisplayEnvelope(previousDisplay, replacement) : null;
      if (replacementDisplay) {
        retainAcceptedDisplay(replacementDisplay);
        projectAcceptedDisplay(replacementDisplay);
      }
      persistDraft();
    }
    dispatch({ type: 'queue_hydrated', queue: projectedQueue });
    // 空闲历史没有实时连接；替换后补齐正文并接收后续进展，读取失败不改判已成功的替换。
    if (replacedSubmissionId) await ensureRealtimeConnection().catch(() => undefined);
  }

  /** 原子接管权威会话正文，并在首帧之后渐进补齐非正文信息。 */
  async function applyAuthoritativeSnapshot(snapshot: NativeConversationSnapshot): Promise<void> {
    const token = connectionToken;
    if (snapshot.conversationSchemaGeneration !== CONVERSATION_SCHEMA_GENERATION || snapshot.syncStreamGeneration !== CONVERSATION_SYNC_STREAM_GENERATION || !Number.isSafeInteger(snapshot.throughEventSeq) || snapshot.throughEventSeq < 0) {
      throw new Error('Zeus Renderer 与本地服务的会话结构代次不匹配，已拒绝猜测旧新字段。');
    }
    /** 首屏与完整快照共用正文水位，补齐队列不重复读取 Git 环境和统计。 */
    const refreshMetadata = metadataHydrationConnection !== connectionToken || state.snapshot?.throughEventSeq !== snapshot.throughEventSeq;
    lastAppliedSyncEventSequence = Math.max(lastAppliedSyncEventSequence, snapshot.throughEventSeq);
    for (const sequence of pendingSyncGapEvents.keys()) {
      if (sequence <= snapshot.throughEventSeq) deletePendingSyncGapEvent(sequence);
    }
    /** 首屏不再等待 Git；热切换先保留旧环境，冷切换在正文显示后独立补齐。 */
    const snapshotWithExecutionContext =
      !snapshot.executionContext && state.snapshot?.executionContext
        ? { ...snapshot, executionContext: state.snapshot.executionContext, snapshotV2: snapshot.snapshotV2 ? { ...snapshot.snapshotV2, executionContext: state.snapshot.executionContext } : undefined }
        : snapshot;
    const projectedSnapshot = withoutResolvedRequests(snapshotWithExecutionContext);
    dispatch({ type: 'snapshot_hydrated', snapshot: projectedSnapshot });
    void reconcileRestoredDisplays();
    if (placementRecovery) await placementRecovery;
    if (disposed || token !== connectionToken) return;
    if (refreshMetadata) {
      metadataHydrationConnection = connectionToken;
      if (!snapshot.executionContext) void hydrateExecutionContext();
      void hydrateSessionMetrics(projectedSnapshot.id);
    }
  }

  async function hydrateSessionMetrics(conversationId: string): Promise<void> {
    const load = options.client.loadNativeConversationSessionMetrics;
    if (!load) return;
    const token = ++sessionMetricsHydrationToken;
    try {
      const sessionMetrics = await load(options.projectId, conversationId);
      if (disposed || token !== sessionMetricsHydrationToken || state.snapshot?.id !== conversationId) return;
      dispatch({ type: 'session_metrics_hydrated', conversationId, sessionMetrics });
    } catch {
      // 聚合指标是渐进增强；失败不能遮住已经取得的会话正文，后续稳定事件仍会刷新指标。
    }
  }

  /** 命令开始、结束及轮次结束时更新两处环境展示，查询失败保留已有事实。 */
  async function hydrateExecutionContext(): Promise<void> {
    /** 老客户端缺少此只读能力时沿用首屏环境。 */
    const load = options.client.loadNativeConversationExecutionContext;
    if (!load || disposed) return;
    executionContextHydrationRequested = true;
    if (executionContextHydrationPending) return;
    executionContextHydrationPending = true;
    try {
      while (executionContextHydrationRequested && !disposed) {
        executionContextHydrationRequested = false;
        /** 重连前的读取不得覆盖新连接的执行现场。 */
        const token = connectionToken;
        try {
          /** 路径由当前会话的只读接口提供，禁止从工具正文猜测。 */
          const executionContext = await load(options.projectId, options.conversationId);
          if (!disposed && token === connectionToken && !executionContextHydrationRequested) dispatch({ type: 'execution_context_hydrated', conversationId: options.conversationId, executionContext });
        } catch {
          // 环境读取失败不影响正在执行的命令；下次命令事件继续刷新。
        }
      }
    } finally {
      executionContextHydrationPending = false;
    }
  }

  function flushRenderDeltas(): void {
    if (renderDeltaTimer) clearTimeout(renderDeltaTimer);
    renderDeltaTimer = null;
    if (pendingRenderDeltas.size === 0) return;
    const events = [...pendingRenderDeltas.values()];
    clearPendingRenderDeltas();
    renderBatchActive = true;
    try {
      for (const event of events) applyEventImmediately(event);
    } finally {
      renderBatchActive = false;
      if (renderBatchChanged) {
        renderBatchChanged = false;
        for (const listener of listeners) listener();
      }
    }
  }

  function queueRenderDelta(event: NativeConversationEvent): void {
    if (!isEventForController(event)) return;
    const key = renderDeltaKey(event);
    if (!key) {
      flushRenderDeltas();
      applyEventImmediately(event);
      return;
    }
    // Map 的删除再写入保留“最后一次到达”的顺序，避免合并后出现跨 item 的旧顺序。
    const existingBytes = pendingRenderDeltaBytes.get(key) ?? 0;
    const eventBytes = estimateNativeRealtimeEventBytes(event);
    const nextEntries = pendingRenderDeltas.has(key) ? pendingRenderDeltas.size : pendingRenderDeltas.size + 1;
    const nextBytes = pendingRenderBytes - existingBytes + eventBytes;
    if (nextEntries > sessionRealtimeBufferBudget.maxEntries || nextBytes > sessionRealtimeBufferBudget.maxBytes) {
      clearPendingRenderDeltas();
      failConversationSync(realtimeBufferBudgetError('render-delta'));
      return;
    }
    pendingRenderDeltas.delete(key);
    pendingRenderDeltas.set(key, event);
    pendingRenderDeltaBytes.set(key, eventBytes);
    pendingRenderBytes = nextBytes;
    observeRealtimeBufferWatermark('render-delta', nextEntries, nextBytes);
    if (!renderDeltaTimer) renderDeltaTimer = setTimeout(flushRenderDeltas, RENDER_DELTA_COALESCE_MS);
  }

  function applyRealtimeEvent(event: NativeRealtimeEventEnvelope): void {
    if (syncProjectionSuspended) return;
    if (targetedHydrationBuffer) {
      if (!appendRealtimeEvent(targetedHydrationBuffer, event)) {
        failConversationSync(realtimeBufferBudgetError('targeted-hydration'));
      } else {
        observeRealtimeBufferWatermark('targeted-hydration', targetedHydrationBuffer.events.length, targetedHydrationBuffer.bytes);
      }
      return;
    }
    if (event.type === 'conversation.sync.baseline_required' || event.type === 'conversation.sync.catch_up_required') {
      if (event.payload.conversationId === options.conversationId) scheduleConversationSyncGapRecovery();
      return;
    }
    if (event.payload.projectId !== options.projectId || event.payload.conversationId !== options.conversationId) return;
    const syncSequence = event.payload.sequence;
    if (!Number.isSafeInteger(syncSequence) || (syncSequence as number) <= 0 || event.payload.conversationSchemaGeneration !== CONVERSATION_SCHEMA_GENERATION || event.payload.syncStreamGeneration !== CONVERSATION_SYNC_STREAM_GENERATION) {
      failConversationSync(new Error('收到无法验证结构代次或连续序号的会话事件，已拒绝继续投影。'));
      return;
    }
    const sequence = syncSequence as number;
    if (sequence <= lastAppliedSyncEventSequence) return;
    if (syncGapRecoveryPromise || sequence !== lastAppliedSyncEventSequence + 1) {
      if (!queuePendingSyncGapEvent(sequence, event)) return;
      flushRenderDeltas();
      scheduleConversationSyncGapRecovery();
      return;
    }
    acceptContiguousRealtimeEvent(event);
  }

  function acceptContiguousRealtimeEvent(event: NativeRealtimeEventEnvelope): void {
    if (
      event.payload.conversationId !== options.conversationId ||
      event.payload.projectId !== options.projectId ||
      event.payload.conversationSchemaGeneration !== CONVERSATION_SCHEMA_GENERATION ||
      event.payload.syncStreamGeneration !== CONVERSATION_SYNC_STREAM_GENERATION ||
      !((typeof event.payload.entityRevision === 'number' && Number.isSafeInteger(event.payload.entityRevision)) || (typeof event.payload.entityRevision === 'string' && event.payload.entityRevision.length > 0))
    ) {
      throw new Error('会话增量事件的会话身份或协议代次不一致。');
    }
    const sequence = event.payload.sequence;
    if (!Number.isSafeInteger(sequence) || (sequence as number) <= lastAppliedSyncEventSequence) return;
    if ((sequence as number) !== lastAppliedSyncEventSequence + 1) throw new Error('会话增量事件序号不连续，已拒绝越过缺口。');
    lastAppliedSyncEventSequence = sequence as number;
    if (!isNativeConversationEvent(event) || !isEventForController(event)) return;
    if (event.type === 'conversation.item.delta') {
      queueRenderDelta(event);
      return;
    }
    // 完成态、请求态和 turn 边界必须先看到之前所有增量；完成事件本身仍立即到达 reducer。
    flushRenderDeltas();
    applyEventImmediately(event);
    queueMicrotask(releaseIdleRealtimeSubscription);
  }

  function scheduleConversationSyncGapRecovery(): void {
    if (disposed || syncGapRecoveryPromise) return;
    const token = connectionToken;
    const recovery = recoverConversationSyncGap(token);
    syncGapRecoveryPromise = recovery;
    void recovery
      .catch((error) => {
        if (!disposed && token === connectionToken) failConversationSync(error);
      })
      .finally(() => {
        if (syncGapRecoveryPromise === recovery) syncGapRecoveryPromise = null;
      });
  }

  async function recoverConversationSyncGap(token: number): Promise<void> {
    let stalledReads = 0;
    while (!disposed && token === connectionToken) {
      const page = await options.client.loadNativeConversationEvents(options.projectId, options.conversationId, {
        afterSequence: lastAppliedSyncEventSequence,
        limit: 1_000,
        byteLimit: 4 * 1024 * 1024,
        syncStreamGeneration: CONVERSATION_SYNC_STREAM_GENERATION,
      });
      if (disposed || token !== connectionToken || syncProjectionSuspended) return;
      if (
        page.conversationId !== options.conversationId ||
        page.conversationSchemaGeneration !== CONVERSATION_SCHEMA_GENERATION ||
        page.syncStreamGeneration !== CONVERSATION_SYNC_STREAM_GENERATION ||
        !Number.isSafeInteger(page.throughEventSeq) ||
        !Number.isSafeInteger(page.nextCursor)
      ) {
        throw new Error('会话增量补拉响应的身份、代次或游标无效。');
      }
      let progressed = false;
      if (page.requestedBeforeBaseline) {
        const snapshot = await loadConversationForHydration();
        if (disposed || token !== connectionToken || syncProjectionSuspended) return;
        await applyAuthoritativeSnapshot(snapshot);
        progressed = true;
      } else {
        for (const event of page.events) {
          const sequence = event.payload.sequence;
          if (!Number.isSafeInteger(sequence)) throw new Error('会话增量补拉响应包含无效序号。');
          if ((sequence as number) <= lastAppliedSyncEventSequence) continue;
          acceptContiguousRealtimeEvent(event);
          progressed = true;
        }
      }
      if (page.hasMore) {
        stalledReads = progressed ? 0 : stalledReads + 1;
        if (stalledReads >= 2) throw new Error('会话增量补拉没有推进游标。');
        continue;
      }

      const buffered = [...pendingSyncGapEvents.entries()].sort(([left], [right]) => left - right);
      clearPendingSyncGapEvents();
      for (const [sequence, event] of buffered) {
        if (sequence <= lastAppliedSyncEventSequence) continue;
        if (sequence !== lastAppliedSyncEventSequence + 1) {
          if (!queuePendingSyncGapEvent(sequence, event)) return;
          continue;
        }
        acceptContiguousRealtimeEvent(event);
        progressed = true;
      }
      if (pendingSyncGapEvents.size === 0) return;
      stalledReads = progressed ? 0 : stalledReads + 1;
      if (stalledReads >= 2) throw new Error('会话增量补拉后仍存在不可跨越的序号缺口。');
    }
  }

  function failConversationSync(error: unknown): void {
    if (disposed || syncProjectionSuspended) return;
    syncProjectionSuspended = true;
    if (renderDeltaTimer) clearTimeout(renderDeltaTimer);
    renderDeltaTimer = null;
    clearPendingRenderDeltas();
    clearPendingSyncGapEvents();
    const token = connectionToken;
    socketLifecycle?.markInactive();
    socketLifecycle = null;
    realtimeSubscribed = false;
    const failedSocket = socket;
    socket = null;
    failedSocket?.close();
    dispatch({ type: 'transport_changed', transportState: 'failed', error: toSessionError(error, true) });
    scheduleReconnect(token);
  }

  function applyEventImmediately(event: NativeConversationEvent): void {
    if (!isEventForController(event)) return;
    // 正文消息必须携带正式位置；旧事件通过现有重连快照恢复，不再混入无位置正文。
    if (
      (event.type === 'conversation.item.started' || event.type === 'conversation.item.delta' || event.type === 'conversation.item.completed') &&
      (event.payload.itemType === 'userMessage' || event.payload.itemType === 'agentMessage') &&
      !event.payload.transcript
    ) {
      failConversationSync(new Error('实时消息缺少正式显示位置，正在重新同步会话。'));
      return;
    }
    const requestId = eventRequestId(event);
    if (event.type === 'conversation.request.resolved' && requestId) {
      markRequestResolved(requestId, event);
      return;
    }
    const suppressRequestAuthority = event.type === 'conversation.request.created' && requestId !== null && resolvedRequestIds.has(requestId);
    dispatch({ type: 'event_received', event, ...(suppressRequestAuthority ? { suppressRequestAuthority: true } : {}) });
    if (state.snapshot && (event.type === 'conversation.queue.changed' || event.type === 'conversation.turn.started' || event.type === 'conversation.item.completed')) {
      void reconcilePersistedAcceptance({ ...state.snapshot, submissions: state.queue?.submissions ?? state.snapshot.submissions }).catch(failConversationSync);
    }
    if (event.type === 'conversation.turn.completed' || ((event.type === 'conversation.item.started' || event.type === 'conversation.item.completed') && event.payload.itemType === 'commandExecution')) void hydrateExecutionContext();
    if (event.type === 'conversation.turn.change_set.changed') hydrateFullTerminalChangeSet(event);
    if (event.type === 'conversation.request.created' && !suppressRequestAuthority && requestId) {
      if (eventCarriesRequestDetails(event, requestId)) {
        requestsAwaitingDetails.delete(requestId);
      } else {
        requestsAwaitingDetails.add(requestId);
        void refreshPendingRequests();
      }
    }
  }

  /** 终态摘要通过读取动作补齐正文，不能重放已经去重的原始事件。 */
  function hydrateFullTerminalChangeSet(event: Extract<NativeConversationEvent, { type: 'conversation.turn.change_set.changed' }>): void {
    const summary = event.payload.changeSet;
    const load = options.client.loadTurnChangeSet;
    if (!load || summary.contentProjection !== 'summary' || summary.state === 'capturing') return;
    const turnId = summary.providerTurnId || event.payload.turnId;
    const revision = summary.updatedAt;
    if (!turnId || !revision || fullChangeSetHydrationRevisions.get(turnId) === revision) return;
    // 同一修订已有全文时，后续摘要不重复触发读取。
    const loaded = state.changeSetsByProviderId[turnId];
    if (loaded?.id === summary.id && loaded.contentProjection !== 'summary' && loaded.updatedAt >= revision) return;
    fullChangeSetHydrationRevisions.set(turnId, revision);
    // 重连后旧请求不再拥有当前会话投影。
    const generation = connectionToken;
    void load(options.projectId, options.conversationId, turnId)
      .then((changeSet) => {
        if (disposed || generation !== connectionToken || fullChangeSetHydrationRevisions.get(turnId) !== revision || changeSet.id !== summary.id || changeSet.updatedAt < revision) return;
        dispatch({ type: 'turn_change_set_loaded', changeSet });
      })
      .catch(() => {
        // 摘要卡仍是可读事实；完整 diff 可在下一次权威水合或后续终态事件中重试。
      })
      .finally(() => {
        // 请求结束即释放去重占位，重连后仍能补齐同一修订。
        if (fullChangeSetHydrationRevisions.get(turnId) === revision) fullChangeSetHydrationRevisions.delete(turnId);
      });
  }

  function markRequestResolved(requestId: string, event?: NativeConversationEvent): void {
    resolvedRequestIds.add(requestId);
    requestsAwaitingDetails.delete(requestId);
    if (requestsAwaitingDetails.size === 0) cancelPendingRequestRefreshRetry();
    dispatch(event ? { type: 'event_received', event } : { type: 'request_resolved', requestId });
  }

  function resumeEventsAfterRequestResponse(requestId: string): void {
    markRequestResolved(requestId);
    // 用户可能在请求卡片前停留很久，期间本机 WebSocket 已经失活却尚未触发 close。
    // 回答成功后重新建立事件流并读取权威快照，保证行为与 Codex App 一致：
    // 请求解除后继续接收同一轮的后续事件，直到 turn/completed。
    cancelReconnectLoop();
    const attempt = hydrate(true, 'required');
    const token = connectionToken;
    void attempt.catch(() => scheduleReconnect(token));
  }

  function withoutResolvedRequests(snapshot: NativeConversationSnapshot): NativeConversationSnapshot {
    const requests = snapshot.requests.filter((request) => request.status !== 'pending' || !resolvedRequestIds.has(request.id));
    return requests.length === snapshot.requests.length ? snapshot : { ...snapshot, requests };
  }

  /** 回答消息不在首屏时，原问题携带的送达记录同样是已写入的证据。 */
  function envelopeHasProviderUserFact(snapshot: NativeConversationSnapshot, envelope: PendingSendEnvelope): boolean {
    return (
      snapshot.messages.some((message) => message.metadata.clientUserMessageId === envelope.clientUserMessageId) ||
      snapshot.items.some((item) => {
        if (snapshotItemClientUserMessageId(item) === envelope.clientUserMessageId) return true;
        /** 只接受同一问题、轮次与发送方式的明确送达结果。 */
        const response = item.payload.questionResponse as AsyncQuestionResponse | undefined;
        return Boolean(
          envelope.questionAnswer &&
          response &&
          ['resolved', 'completed'].includes(response.status) &&
          response.answer?.providerItemId === envelope.questionAnswer.providerItemId &&
          response.answer.providerTurnId === envelope.questionAnswer.providerTurnId &&
          Boolean(response.answer.asNewMessage) === Boolean(envelope.questionAnswer.asNewMessage),
        );
      })
    );
  }

  function matchingEnvelopeSubmissions(snapshot: NativeConversationSnapshot, envelope: PendingSendEnvelope): NativeQueuedSubmission[] {
    return snapshot.submissions.filter((submission) => submission.clientUserMessageId === envelope.clientUserMessageId);
  }

  function submissionIsDurableEnvelopeEvidence(submission: NativeSubmissionReceipt): boolean {
    return ['queued', 'dispatching', 'active', 'paused', 'completed', 'resolved'].includes(submission.status) && !isManualConfirmationSubmission(submission);
  }

  function acceptedEnvelopeIsDurable(snapshot: NativeConversationSnapshot, envelope: PendingSendEnvelope): boolean {
    if (selectHasConfirmedUserMessage(state, envelope.clientUserMessageId) || envelopeHasProviderUserFact(snapshot, envelope)) return true;
    return matchingEnvelopeSubmissions(snapshot, envelope).some(submissionIsDurableEnvelopeEvidence);
  }

  function envelopeWasTerminalWithoutProviderFact(snapshot: NativeConversationSnapshot, envelope: PendingSendEnvelope): boolean {
    if (selectHasConfirmedUserMessage(state, envelope.clientUserMessageId) || envelopeHasProviderUserFact(snapshot, envelope)) return false;
    if (snapshot.queue.recoveredSubmissions?.some((submission) => submission.clientUserMessageId === envelope.clientUserMessageId)) return true;
    const matchingSubmissions = matchingEnvelopeSubmissions(snapshot, envelope);
    return matchingSubmissions.length > 0 && matchingSubmissions.every((submission) => submission.status === 'failed' || submission.status === 'deleted' || submission.status === 'cancelled' || isManualConfirmationSubmission(submission));
  }

  /** 按客户端消息身份读取当前 envelope；其他消息的状态不参与判断。 */
  function recoverableSend(clientUserMessageId: string): PendingSendEnvelope | null {
    return recoverableSends.find((candidate) => candidate.clientUserMessageId === clientUserMessageId) ?? null;
  }

  /** 同一消息的状态更新留在原位置，避免后台核对改变消息顺序。 */
  function retainRecoverableSend(envelope: PendingSendEnvelope): void {
    recoverableSends = recoverableSends.some((candidate) => candidate.clientUserMessageId === envelope.clientUserMessageId)
      ? recoverableSends.map((candidate) => (candidate.clientUserMessageId === envelope.clientUserMessageId ? envelope : candidate))
      : [...recoverableSends, envelope];
  }

  /** 终态只清理对应消息的本地账本，不触碰任何后续消息。 */
  function finalizeTerminalEnvelope(envelope: PendingSendEnvelope): void {
    if (!recoverableSend(envelope.clientUserMessageId)) return;
    recoverableSends = recoverableSends.filter((candidate) => candidate.clientUserMessageId !== envelope.clientUserMessageId);
    removeAcceptedDisplay(envelope.acceptance?.submission?.id ?? '', envelope.clientUserMessageId);
    dispatch({ type: 'send_terminal', clientUserMessageId: envelope.clientUserMessageId });
    persistDraft();
    options.client.forgetNativeMessageCommand?.(options.projectId, options.conversationId, envelope.idempotencyKey);
    sendAcceptanceResolvers.get(envelope.clientUserMessageId)?.();
    void flushDeferredSends();
  }

  function acceptedStatus(acceptance: NativeOperationAcceptance): string {
    const submissionStatus = acceptance.submission?.status;
    return typeof submissionStatus === 'string' ? submissionStatus : typeof acceptance.operation.status === 'string' ? acceptance.operation.status : 'accepted';
  }

  function dispatchSendAccepted(clientUserMessageId: string, acceptance: NativeOperationAcceptance): void {
    // 回执携带读取时的水位；过期队列交给 reducer 拒绝，禁止回放初始排队副本。
    if (acceptance.queue) dispatch({ type: 'queue_hydrated', queue: acceptance.queue });
    const providerTurnIdValue = acceptance.submission?.providerTurnId ?? acceptance.operation.providerTurnId;
    dispatch({
      type: 'send_accepted',
      clientUserMessageId,
      status: acceptedStatus(acceptance),
      ...(typeof acceptance.submission?.createdAt === 'string' ? { messageCreatedAt: acceptance.submission.createdAt } : {}),
      ...(acceptance.submission?.id ? { submissionId: acceptance.submission.id } : {}),
      ...(typeof providerTurnIdValue === 'string' && providerTurnIdValue ? { providerTurnId: providerTurnIdValue } : {}),
    });
    sendAcceptanceResolvers.get(clientUserMessageId)?.(acceptance);
    reportSendState(clientUserMessageId, 'accepted');
    void flushDeferredSends();
  }

  /** 同一身份的接纳事实只向前推进，迟到 HTTP 成功不能复活已销账的消息。 */
  function recordSendAcceptance(envelope: PendingSendEnvelope, acceptance: NativeOperationAcceptance): void {
    const current = recoverableSend(envelope.clientUserMessageId);
    if (disposed || !current || current.deliveryState === 'accepted') return;
    const acceptedEnvelope: PendingSendEnvelope = { ...current, deliveryState: 'accepted', acceptance };
    retainRecoverableSend(acceptedEnvelope);
    dispatchSendAccepted(envelope.clientUserMessageId, acceptance);
    persistDraft();
    schedulePendingSendReconcile(acceptedEnvelope);
  }

  function browserCommentMarkFromEnvelope(envelope: PendingSendEnvelope): PendingBrowserCommentMark | null {
    const browserSubmission = envelope.browserSubmission;
    if (!browserSubmission || envelope.browserCommentsMarked) return null;
    const commentTabById = new Map(browserSubmission.comments.map((comment) => [comment.id, comment.tabId]));
    const commentIdsByTab = new Map<string, Set<string>>();
    for (const commentId of browserSubmission.commentIds) {
      const tabId = commentTabById.get(commentId) || browserSubmission.tabId;
      const commentIds = commentIdsByTab.get(tabId) ?? new Set<string>();
      commentIds.add(commentId);
      commentIdsByTab.set(tabId, commentIds);
    }
    const groups = [...commentIdsByTab].map(([tabId, commentIds]) => ({ tabId, commentIds: [...commentIds] }));
    if (groups.length === 0) return null;
    return {
      id: envelope.clientUserMessageId || envelope.idempotencyKey,
      groups,
    };
  }

  function enqueueBrowserCommentMark(envelope: PendingSendEnvelope): boolean {
    const task = browserCommentMarkFromEnvelope(envelope);
    if (!task) return false;
    const merged = mergePendingBrowserCommentMarks([...pendingBrowserCommentMarks, task]);
    if (JSON.stringify(merged) === JSON.stringify(pendingBrowserCommentMarks)) return false;
    pendingBrowserCommentMarks = merged;
    return true;
  }

  function flushPendingBrowserCommentMarks(): Promise<void> {
    if (browserCommentMarkFlush) return browserCommentMarkFlush;
    const mark =
      options.markBrowserCommentsSent ??
      (typeof window !== 'undefined' && window.zeus?.markBrowserCommentsSent ? (input: { conversationId: string; tabId: string; commentIds: string[] }) => window.zeus!.markBrowserCommentsSent!(input) : undefined);
    if (!mark || pendingBrowserCommentMarks.length === 0) return Promise.resolve();

    const attempted = new Set<string>();
    const attempt = (async () => {
      while (!disposed) {
        const next = pendingBrowserCommentMarks.flatMap((task) => task.groups.map((group) => ({ task, group }))).find(({ task, group }) => !attempted.has(`${task.id}\u0000${group.tabId}`));
        if (!next) return;
        const { task, group } = next;
        attempted.add(`${task.id}\u0000${group.tabId}`);
        try {
          await mark({
            conversationId: options.conversationId,
            tabId: group.tabId,
            commentIds: group.commentIds,
          });
        } catch {
          // 页面暂时不可用时保留独立账本；它不占用发送 envelope，也不会阻塞后续消息。
          continue;
        }
        if (disposed) return;
        pendingBrowserCommentMarks = pendingBrowserCommentMarks.flatMap((candidate) => {
          if (candidate.id !== task.id) return [candidate];
          const groups = candidate.groups.filter((candidateGroup) => candidateGroup.tabId !== group.tabId);
          return groups.length > 0 ? [{ ...candidate, groups }] : [];
        });
        try {
          persistDraft();
        } catch {
          // BrowserHost 已完成幂等标记；旧持久记录会在下次启动时安全重试。
        }
      }
    })();
    const tracked = attempt.finally(() => {
      if (browserCommentMarkFlush === tracked) browserCommentMarkFlush = null;
    });
    browserCommentMarkFlush = tracked;
    return tracked;
  }

  /** 只清理已确认的发送账本；输入框已交出后不再按旧内容清空新草稿。 */
  function finalizeDurableEnvelope(envelope: PendingSendEnvelope): void {
    if (!recoverableSend(envelope.clientUserMessageId)) return;
    const queuedBrowserMark = enqueueBrowserCommentMark(envelope);
    // 先让 accepted envelope 与补偿账本同时落盘；第二阶段失败时仍可从任一身份安全重放。
    if (queuedBrowserMark) persistDraft();
    if (!envelope.composerConsumed) clearDraftIfItStillMatches(envelope);
    retainAcceptedDisplay(envelope);
    recoverableSends = recoverableSends.filter((candidate) => candidate.clientUserMessageId !== envelope.clientUserMessageId);
    persistDraft();
    options.client.forgetNativeMessageCommand?.(options.projectId, options.conversationId, envelope.idempotencyKey);
    sendAcceptanceResolvers.get(envelope.clientUserMessageId)?.(envelope.acceptance);
    void flushDeferredSends();
    void flushPendingBrowserCommentMarks();
  }

  function reservedBrowserCommentIds(): Set<string> {
    const reserved = new Set<string>();
    recoverableSends.forEach((envelope) => envelope.browserSubmission?.commentIds.forEach((commentId) => reserved.add(commentId)));
    deferredSends.forEach((envelope) => envelope.browserSubmission?.commentIds.forEach((commentId) => reserved.add(commentId)));
    pendingBrowserCommentMarks.forEach((task) => task.groups.forEach((group) => group.commentIds.forEach((commentId) => reserved.add(commentId))));
    return reserved;
  }

  function browserSubmissionUsesReservedComments(browserSubmission: ZeusBrowserPreparedSubmission | null): boolean {
    if (!browserSubmission) return false;
    const reserved = reservedBrowserCommentIds();
    return browserSubmission.commentIds.some((commentId) => reserved.has(commentId));
  }

  async function reconcilePersistedAcceptance(snapshot: NativeConversationSnapshot): Promise<void> {
    for (const persistedEnvelope of [...recoverableSends]) {
      let envelope = recoverableSend(persistedEnvelope.clientUserMessageId);
      if (!envelope) continue;
      if (envelopeWasTerminalWithoutProviderFact(snapshot, envelope)) {
        finalizeTerminalEnvelope(envelope);
        continue;
      }
      if (acceptedEnvelopeIsDurable(snapshot, envelope)) {
        // Renderer 可能在 HTTP acceptance 返回前重载。Snapshot 已有同一 client identity 时，
        // 从耐久 submission 派生 acceptance，不能把已经送达的正文继续留在 Composer。
        if (envelope.deliveryState !== 'accepted' || !envelope.acceptance) {
          const acceptance = acceptanceFromDurableSnapshot(snapshot, envelope);
          envelope = { ...envelope, deliveryState: 'accepted', acceptance };
          retainRecoverableSend(envelope);
          dispatchSendAccepted(envelope.clientUserMessageId, acceptance);
        }
        finalizeDurableEnvelope(envelope);
        continue;
      }
      if (envelope.deliveryState === 'uncertain' || (envelope.deliveryState === 'accepted' && envelope.acceptance)) schedulePendingSendReconcile(envelope);
    }
  }

  /** 历史分页不能决定已接收消息的送达状态；只读回执也不会重放旧消息。 */
  async function readEnvelopeSubmissionReceipt(envelope: PendingSendEnvelope): Promise<NativeSubmissionReceipt | null> {
    const load = options.client.loadNativeSubmissionReceipt;
    const submissionId = envelope.acceptance?.submission?.id;
    if (!load || !submissionId) return null;
    const receipt = await withSessionTimeout(load(options.projectId, options.conversationId, submissionId), conversationHydrationTimeoutMs, () => new ConversationHydrationTimeoutError());
    if (receipt.id !== submissionId || receipt.conversationId !== options.conversationId || receipt.clientUserMessageId !== envelope.clientUserMessageId) {
      throw new Error('消息提交回执身份不一致，已保留草稿，请重新连接后再试。');
    }
    return receipt;
  }

  /** 冷开只核对仍缺权威记录的旧显示缓存，队列与正文自行接管已持久化的消息。 */
  async function reconcileRestoredDisplays(): Promise<void> {
    if (checkingRestoredDisplays || restoredDisplays.size === 0 || disposed) return;
    checkingRestoredDisplays = true;
    try {
      for (const envelope of restoredDisplays) {
        if (disposed) break;
        try {
          const receipt = await readEnvelopeSubmissionReceipt(envelope);
          if (disposed || !acceptedDisplaySends.includes(envelope)) continue;
          if (!receipt) continue;
          restoredDisplays.delete(envelope);
          if (receipt.providerTurnId) {
            /** 回显未接管前保留已确认送达的原正文，状态只来自本次回执。 */
            const status = receipt.status === 'active' ? 'active' : 'completed';
            projectAcceptedDisplay(
              {
                ...envelope,
                acceptance: { conversation: { id: options.conversationId }, operation: { status }, submission: { ...receipt, status } },
              },
              true,
            );
            continue;
          }
          if (!['cancelled', 'deleted', 'failed'].includes(receipt.status)) continue;
          removeAcceptedDisplay(receipt.id, envelope.clientUserMessageId);
          dispatch({ type: 'send_terminal', clientUserMessageId: envelope.clientUserMessageId });
          persistDraft();
        } catch {
          // 只读核对失败保留原信封，后续权威快照可以继续收口。
        }
      }
    } finally {
      checkingRestoredDisplays = false;
    }
  }

  /** 核对本进程尚未完成的发送，沿用原回执身份。 */
  async function reconcileSubmissionReceipt(envelope: PendingSendEnvelope): Promise<boolean> {
    const receipt = await readEnvelopeSubmissionReceipt(envelope);
    if (disposed || !recoverableSend(envelope.clientUserMessageId)) return true;
    if (!receipt) return false;
    if (submissionIsDurableEnvelopeEvidence(receipt)) {
      finalizeDurableEnvelope(envelope);
      return true;
    }
    if (['failed', 'deleted', 'cancelled'].includes(receipt.status) || isManualConfirmationSubmission(receipt)) {
      finalizeTerminalEnvelope(envelope);
      return true;
    }
    return false;
  }

  /** 已接收消息只核对回执与权威快照；销账成功返回 true，仍未收敛返回 false 交给静默重试。 */
  async function reconcileAcceptedSend(envelope: PendingSendEnvelope): Promise<boolean> {
    if (envelope.deliveryState !== 'accepted' || !envelope.acceptance || disposed || !recoverableSend(envelope.clientUserMessageId)) return true;
    const buffered = createRealtimeEventBuffer('targeted-hydration');
    const token = connectionToken;
    targetedHydrationBuffer = buffered;
    try {
      if (await reconcileSubmissionReceipt(envelope)) return true;
      const snapshot = await withSessionTimeout(loadConversationForHydration(), conversationHydrationTimeoutMs, () => new ConversationHydrationTimeoutError());
      if (disposed || token !== connectionToken || !recoverableSend(envelope.clientUserMessageId)) return true;
      await applyAuthoritativeSnapshot(snapshot);
      if (disposed || token !== connectionToken) return false;
      if (!recoverableSend(envelope.clientUserMessageId)) return true;
      if (envelopeWasTerminalWithoutProviderFact(snapshot, envelope)) {
        finalizeTerminalEnvelope(envelope);
        return true;
      }
      if (acceptedEnvelopeIsDurable(snapshot, envelope)) {
        finalizeDurableEnvelope(envelope);
        return true;
      }
      persistDraft();
      // 权威快照还没包含这条已接收消息；后台静默退避核对，不把内部状态当成用户可见错误。
      schedulePendingSendReconcile(envelope);
      return false;
    } catch {
      if (!disposed && recoverableSend(envelope.clientUserMessageId)) {
        persistDraft();
        schedulePendingSendReconcile(envelope);
      }
      return false;
    } finally {
      if (targetedHydrationBuffer === buffered) targetedHydrationBuffer = null;
      if (!disposed && token === connectionToken && !buffered.overflowed) {
        for (const event of buffered.events) applyRealtimeEvent(event);
      }
      buffered.events.length = 0;
      buffered.bytes = 0;
      flushRenderDeltas();
    }
  }

  /** 发送结果按消息排队只读核对；核对串行，但任何消息都不占用其他消息的发送入口。 */
  function schedulePendingSendReconcile(envelope: PendingSendEnvelope): void {
    if (disposed || !recoverableSend(envelope.clientUserMessageId) || envelope.deliveryState === 'failed') return;
    pendingSendReconcileQueue.set(envelope.clientUserMessageId, envelope);
    if (pendingSendReconcileRun) return;
    pendingSendReconcileRun = (async () => {
      while (!disposed && pendingSendReconcileQueue.size > 0) {
        const [clientUserMessageId] = pendingSendReconcileQueue.keys();
        pendingSendReconcileQueue.delete(clientUserMessageId);
        let resolved = false;
        for (let attempt = 0; attempt < pendingSendReconcileAttempts; attempt += 1) {
          // 每轮退避期间显示本次连接次数；已接纳消息继续静默核对。
          if (recoverableSend(clientUserMessageId)?.deliveryState === 'uncertain') {
            dispatch({ type: 'send_reconcile_progress', clientUserMessageId, attempt: attempt + 1, maxAttempts: pendingSendReconcileAttempts });
          }
          await waitForPendingSendReconcile(attempt);
          /** 每轮都读取该消息最新状态，忽略排队时的旧引用。 */
          const current = recoverableSend(clientUserMessageId);
          if (disposed || !current || current.deliveryState === 'failed') {
            resolved = true;
            break;
          }
          // 同一消息正在明确重试时停止旧核对；新请求会按自己的结果重新安排读取。
          if (sendOperations.has(clientUserMessageId)) {
            resolved = true;
            break;
          }
          // 会话级写操作期间只让位本次读取，不影响消息发送或其他消息的状态。
          if (activeOperation) continue;
          if (await reconcilePendingSendOnce(current)) {
            resolved = true;
            break;
          }
        }
        // 核对结束仍未知时交回原错误组件；接纳和明确失败已由 reducer 排除。
        dispatch({ type: 'send_reconcile_progress', clientUserMessageId, attempt: 0, maxAttempts: pendingSendReconcileAttempts });
        if (!resolved && recoverableSend(clientUserMessageId)) window.zeus?.reportRendererRuntimeError?.(`消息 ${clientUserMessageId} 连续 ${pendingSendReconcileAttempts} 次未取得权威状态，已保留原消息。`);
      }
    })().finally(() => {
      pendingSendReconcileRun = null;
      if (!disposed && pendingSendReconcileQueue.size > 0) {
        /** 新排入的首条消息负责启动下一轮读取。 */
        const next = pendingSendReconcileQueue.values().next().value;
        if (next) schedulePendingSendReconcile(next);
      }
    });
  }

  /** 核对间隔逐步增至十六秒；会话关闭时取消计时并释放等待。 */
  function waitForPendingSendReconcile(attempt: number): Promise<void> {
    /** 达到上限后保持固定间隔，避免长期等待产生指数溢出。 */
    const delay = Math.min(pendingSendReconcileMaxDelayMs, pendingSendReconcileBaseDelayMs * 2 ** Math.min(attempt, pendingSendReconcileAttempts));
    return new Promise((resolve) => {
      /** 当前核对独占的计时器。 */
      const timer = setTimeout(finish, delay);
      /** 自然到期与主动销毁共用同一释放入口。 */
      function finish(): void {
        clearTimeout(timer);
        if (finishPendingSendReconcileWait === finish) finishPendingSendReconcileWait = null;
        resolve();
      }
      finishPendingSendReconcileWait = finish;
    });
  }

  /** 单次只读核对：拿到权威结论返回 true；仍未收敛返回 false，交给下一次退避重试。 */
  async function reconcilePendingSendOnce(envelope: PendingSendEnvelope): Promise<boolean> {
    if (envelope.deliveryState === 'accepted') return reconcileAcceptedSend(envelope);
    const reconciliation = await reconcileFailedSend(envelope);
    if (reconciliation.kind === 'unknown') return false;
    if (reconciliation.kind === 'absent') {
      /** 权威快照确认未写入后只更新本消息为失败，允许独立重试或取消。 */
      /** 失败副本沿用原身份和冻结内容，只改变该消息的送达状态。 */
      const failedEnvelope: PendingSendEnvelope = { ...envelope, deliveryState: 'failed' };
      retainRecoverableSend(failedEnvelope);
      dispatch({
        type: 'send_failed',
        clientUserMessageId: envelope.clientUserMessageId,
        previousConversationState: state.conversationState,
        error: envelope.deliveryError ?? { code: 'ZEUS_CONVERSATION_SEND_FAILED', message: '消息发送失败。', recoveryRequired: false, retryable: true },
      });
      persistDraft();
      return true;
    }
    if (reconciliation.kind === 'durable') {
      /** 使用核对后写回账本的最新 acceptance，不复用旧 envelope。 */
      const accepted = recoverableSend(envelope.clientUserMessageId);
      if (accepted) await reconcileAcceptedSend(accepted);
    }
    // terminal 与 absent 都是权威结论：前者已销账，后者证明未写入，是否重发由用户决定。
    return true;
  }

  function acceptanceFromDurableSnapshot(snapshot: NativeConversationSnapshot, envelope: PendingSendEnvelope): NativeOperationAcceptance {
    const submission = snapshot.submissions.find((candidate) => candidate.clientUserMessageId === envelope.clientUserMessageId);
    return {
      operation: {
        status: submission?.status ?? 'accepted',
        recovered: true,
        clientUserMessageId: envelope.clientUserMessageId,
      },
      conversation: {
        id: snapshot.id,
        recovered: true,
      },
      ...(submission
        ? {
            submission: {
              id: submission.id,
              status: submission.status,
              ...(submission.clientUserMessageId ? { clientUserMessageId: submission.clientUserMessageId } : {}),
              ...(submission.providerTurnId ? { providerTurnId: submission.providerTurnId } : {}),
            },
          }
        : {}),
    };
  }

  async function reconcileFailedSend(envelope: PendingSendEnvelope): Promise<FailedSendReconciliation> {
    const token = connectionToken;
    const buffered = createRealtimeEventBuffer('targeted-hydration');
    targetedHydrationBuffer = buffered;
    try {
      const snapshot = await withSessionTimeout(loadConversationForHydration(), conversationHydrationTimeoutMs, () => new ConversationHydrationTimeoutError());
      if (disposed || token !== connectionToken || sendOperations.has(envelope.clientUserMessageId) || !recoverableSend(envelope.clientUserMessageId)) return { kind: 'unknown' };
      await applyAuthoritativeSnapshot(snapshot);
      if (disposed || token !== connectionToken) return { kind: 'unknown' };
      // 位置恢复期间可能已收到成功回执或发起明确重试，旧读取不能重新写回账本。
      if (recoverableSend(envelope.clientUserMessageId) !== envelope || sendOperations.has(envelope.clientUserMessageId)) return { kind: 'unknown' };
      if (envelopeWasTerminalWithoutProviderFact(snapshot, envelope)) {
        finalizeTerminalEnvelope(envelope);
        return { kind: 'terminal' };
      }
      // 快照没有消息不代表仍在途的提交不会稍后入账；未知请求不能据此改判失败。
      if (!acceptedEnvelopeIsDurable(snapshot, envelope)) return { kind: envelope.deliveryState === 'uncertain' ? 'unknown' : 'absent' };

      const acceptance = acceptanceFromDurableSnapshot(snapshot, envelope);
      retainRecoverableSend({ ...envelope, deliveryState: 'accepted', acceptance });
      dispatchSendAccepted(envelope.clientUserMessageId, acceptance);
      persistDraft();
      return { kind: 'durable', acceptance };
    } catch {
      return { kind: 'unknown' };
    } finally {
      if (targetedHydrationBuffer === buffered) targetedHydrationBuffer = null;
      if (!disposed && token === connectionToken && !buffered.overflowed) {
        for (const event of buffered.events) applyRealtimeEvent(event);
      }
      buffered.events.length = 0;
      buffered.bytes = 0;
      flushRenderDeltas();
    }
  }

  function isEventForController(event: NativeConversationEvent): boolean {
    if (event.payload.projectId !== options.projectId || event.payload.conversationId !== options.conversationId) return false;
    if (event.type === 'conversation.transport.changed' || event.type === 'conversation.thread.changed') return true;
    const currentThread = !event.payload.threadId || !state.providerThreadId || event.payload.threadId === state.providerThreadId;
    if (event.type === 'conversation.turn.started' || event.type === 'conversation.queue.changed') {
      const submissionId = typeof event.payload.submissionId === 'string' ? event.payload.submissionId : null;
      if (submissionId) return true;
    }
    return currentThread;
  }

  async function refreshPendingRequests(): Promise<void> {
    if (disposed) return;
    if (requestRefresh) {
      requestRefreshAgain = true;
      return requestRefresh;
    }
    const token = connectionToken;
    requestRefresh = (async () => {
      do {
        requestRefreshAgain = false;
        const refreshIdentityEpoch = identityEpoch;
        const snapshot = await options.client.loadNativePendingRequests(options.projectId, options.conversationId);
        if (disposed || token !== connectionToken) return;
        if (refreshIdentityEpoch !== identityEpoch || snapshot.conversationId !== options.conversationId) {
          if (requestRefreshAgain) continue;
          return;
        }
        const requests = snapshot.requests.filter((request) => request.status !== 'pending' || !resolvedRequestIds.has(request.id));
        dispatch({
          type: 'pending_requests_hydrated',
          requests,
          ...(snapshot.planImplementationRequests ? { planImplementationRequests: snapshot.planImplementationRequests } : {}),
        });
        for (const request of requests) requestsAwaitingDetails.delete(request.id);
      } while (requestRefreshAgain && !disposed && token === connectionToken);
    })()
      .catch(() => {
        schedulePendingRequestRefreshRetry();
      })
      .finally(() => {
        const shouldRefreshAgain = requestRefreshAgain && !disposed;
        requestRefresh = null;
        if (shouldRefreshAgain) {
          requestRefreshAgain = false;
          void refreshPendingRequests();
        } else if (requestsAwaitingDetails.size > 0) {
          schedulePendingRequestRefreshRetry();
        } else {
          cancelPendingRequestRefreshRetry();
        }
      });
    return requestRefresh;
  }

  function schedulePendingRequestRefreshRetry(): void {
    if (disposed || requestsAwaitingDetails.size === 0 || requestRefreshRetryTimer) return;
    const delay = Math.min(4_000, 250 * 2 ** requestRefreshRetryAttempt);
    requestRefreshRetryAttempt = Math.min(5, requestRefreshRetryAttempt + 1);
    requestRefreshRetryTimer = setTimeout(() => {
      requestRefreshRetryTimer = null;
      void refreshPendingRequests();
    }, delay);
  }

  function cancelPendingRequestRefreshRetry(): void {
    if (requestRefreshRetryTimer) clearTimeout(requestRefreshRetryTimer);
    requestRefreshRetryTimer = null;
    requestRefreshRetryAttempt = 0;
  }

  function cancelReconnectLoop(): void {
    reconnectLoopEpoch += 1;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    resolveReconnectTimer?.(false);
    resolveReconnectTimer = null;
    reconnectLoopPromise = null;
  }

  async function waitForReconnectDelay(delayMs: number, epoch: number): Promise<boolean> {
    if (options.reconnectDelay) {
      try {
        await options.reconnectDelay(delayMs);
      } catch {
        return false;
      }
      return !disposed && epoch === reconnectLoopEpoch;
    }
    return new Promise<boolean>((resolve) => {
      resolveReconnectTimer = resolve;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        resolveReconnectTimer = null;
        resolve(!disposed && epoch === reconnectLoopEpoch);
      }, delayMs);
    });
  }

  function scheduleReconnect(token: number): void {
    if (disposed || token !== connectionToken || reconnectLoopPromise || !needsConnectionRecovery()) {
      if (!disposed && token === connectionToken && state.snapshot && !needsConnectionRecovery()) {
        dispatch({ type: 'transport_changed', transportState: 'ready', error: null });
      }
      return;
    }
    const epoch = ++reconnectLoopEpoch;
    const loop = (async () => {
      let attempt = 0;
      while (!disposed && epoch === reconnectLoopEpoch && needsConnectionRecovery()) {
        dispatch({ type: 'transport_changed', transportState: 'reconnecting', reconnectAttempt: attempt < reconnectBackoffMs.length ? attempt + 1 : 0, error: null });
        const delayMs = (attempt < reconnectBackoffMs.length ? reconnectDelayMs(attempt + 1) : backgroundReconnectDelayMs) * (0.8 + Math.random() * 0.4);
        if (!(await waitForReconnectDelay(delayMs, epoch))) return;
        try {
          await hydrate(true, stateNeedsRealtime() ? 'required' : 'auto');
          if (!disposed && epoch === reconnectLoopEpoch && state.transportState === 'ready') return;
        } catch (error) {
          const failure = toSessionError(error, true);
          if (!failure.retryable || failure.recoveryRequired || (failure.status !== undefined && failure.status >= 400 && failure.status < 500 && ![408, 429].includes(failure.status))) return;
        }
        attempt += 1;
      }
    })();
    reconnectLoopPromise = loop;
    void loop.finally(() => {
      if (reconnectLoopPromise === loop) reconnectLoopPromise = null;
    });
  }

  function observeSocket(nextSocket: WebSocket, token: number, onDisconnected: () => void): SocketLifecycle {
    let active = true;
    let disconnected = false;
    let opened = nextSocket.readyState === 1;
    let resolveOpen!: () => void;
    let rejectOpen!: (error: Error) => void;
    const openedPromise = opened
      ? Promise.resolve()
      : new Promise<void>((resolve, reject) => {
          resolveOpen = resolve;
          rejectOpen = reject;
        });
    const eventTarget = nextSocket as WebSocket & {
      addEventListener?: (type: string, listener: () => void) => void;
      removeEventListener?: (type: string, listener: () => void) => void;
    };

    if (typeof eventTarget.addEventListener !== 'function') {
      return { opened: Promise.resolve(), isDisconnected: () => false, markInactive: () => undefined };
    }

    const handleOpen = (): void => {
      if (!active || opened) return;
      opened = true;
      resolveOpen();
    };
    const handleDisconnect = (): void => {
      if (!active || disconnected) return;
      disconnected = true;
      if (!opened) rejectOpen(new Error('Zeus event socket disconnected before opening.'));
      onDisconnected();
    };
    eventTarget.addEventListener('open', handleOpen);
    eventTarget.addEventListener('close', handleDisconnect);
    eventTarget.addEventListener('error', handleDisconnect);

    return {
      opened: openedPromise,
      isDisconnected: () => disconnected,
      markInactive() {
        active = false;
        disconnected = true;
        eventTarget.removeEventListener?.('open', handleOpen);
        eventTarget.removeEventListener?.('close', handleDisconnect);
        eventTarget.removeEventListener?.('error', handleDisconnect);
      },
    };
  }

  async function loadConversationForHydration(): Promise<NativeConversationSnapshot> {
    return loadConversationForProgressiveHydration();
  }

  async function loadConversationForProgressiveHydration(hooks?: { onReadable?: (snapshot: NativeConversationSnapshot) => void | Promise<void>; onGoal?: (response: NativeGoalResponse) => void }): Promise<NativeConversationSnapshot> {
    /** 预算覆盖读取、重读等待和相关状态合并，不能按尝试次数续期。 */
    const context: TranscriptHydrationContext = { controller: new AbortController(), deadline: Date.now() + conversationHydrationTimeoutMs, initializing: false, token: connectionToken };
    transcriptHydrations.add(context);
    /** 外层超时也取消网络请求，避免只 reject 而内部继续轮询。 */
    const timer = globalThis.setTimeout(() => context.controller.abort(context.initializing ? new ConversationInitializationPendingError() : new ConversationHydrationTimeoutError()), conversationHydrationTimeoutMs);
    try {
      return await withHydrationAbort(
        (async () => {
          /** 侧栏已确认的身份可先显示正文，最新目录事实与交互状态并行补齐。 */
          const choicePromise = options.client.loadNativeConversationChoice(options.projectId, options.conversationId);
          void choicePromise.catch(() => undefined);
          /** 队列若早于正文到达，首帧即可放回退出消息的原位置。 */
          let currentInteraction: Awaited<ReturnType<typeof loadConversationInteractionForHydration>> | undefined;
          const interactionPromise = loadConversationInteractionForHydration().then((interaction) => {
            currentInteraction = interaction;
            return interaction;
          });
          // 队列或确认项即使比正文更早失败，也由稍后的权威阶段统一处理，不能制造未处理 Promise。
          void interactionPromise.catch(() => undefined);
          let latestGoal: NativeGoalResponse | null = null;
          const goalPromise = loadGoalForHydration().then((response) => {
            latestGoal = response;
            return response;
          });
          if (hooks?.onGoal) void goalPromise.then(hooks.onGoal).catch(() => undefined);
          const goalAtReadableDeadline = withSessionTimeout(goalPromise, conversationGoalHydrationTimeoutMs, () => new ConversationGoalHydrationTimeoutError()).catch(() => fallbackGoalForHydration());
          const readable = await loadConversationReadableForHydration(context, choicePromise);
          context.controller.signal.throwIfAborted();
          if (hooks?.onReadable) {
            await hooks.onReadable(
              adaptConversationSnapshotV2({
                ...readable,
                queue: currentInteraction?.queue ?? state.queue ?? emptyQueueWhileHydrating(),
                requests: state.pendingRequests,
                planImplementationRequests: state.planImplementationRequests,
                goal: latestGoal ?? fallbackGoalForHydration(),
              }),
            );
          }
          const [interaction, goalAtDeadline, choice] = await Promise.all([interactionPromise, goalAtReadableDeadline, choicePromise]);
          context.controller.signal.throwIfAborted();
          return adaptConversationSnapshotV2({
            ...readable,
            choice,
            queue: interaction.queue,
            requests: interaction.pending.requests,
            planImplementationRequests: interaction.pending.planImplementationRequests ?? [],
            goal: latestGoal ?? goalAtDeadline,
          });
        })(),
        context.controller.signal,
      );
    } finally {
      globalThis.clearTimeout(timer);
      context.controller.abort(new DOMException('会话读取已结束。', 'AbortError'));
      transcriptHydrations.delete(context);
      if (!disposed && context.token === connectionToken && ![...transcriptHydrations].some((pending) => pending.initializing && pending.token === connectionToken))
        dispatch({ type: 'transcript_initialization_changed', initializing: false });
    }
  }

  /** 后台负责结构与消息的一致性；适配器继续校验身份和事件进度，后续更新沿用现有缓冲与补拉。 */
  async function loadConversationReadableForHydration(context: TranscriptHydrationContext, choicePromise: Promise<NativeConversationChoice>): Promise<NativeConversationReadableSnapshot & { choice: NativeConversationChoice }> {
    try {
      /** 列表身份必须同时匹配项目和会话；它不替代完整水合的权限与队列核验。 */
      const initialChoice = options.initialConversation?.projectId === options.projectId && options.initialConversation.id === options.conversationId ? options.initialConversation : null;
      const [readable, choice] = await Promise.all([loadReadableUntilInitialized(context), initialChoice ?? choicePromise]);
      return { ...readable, choice };
    } catch (error) {
      if (context.controller.signal.aborted) throw context.controller.signal.reason;
      /** 准备预算用尽和真实失败保留业务错误码，不包装成笼统读取错误。 */
      const code = toSessionError(error, false).code;
      if (code === 'ZEUS_CONVERSATION_TRANSCRIPT_INITIALIZATION_PENDING') throw error;
      if (code === 'ZEUS_CONVERSATION_TRANSCRIPT_INITIALIZATION_FAILED') throw Object.assign(new Error(errorMessage(error)), { code, retryable: false, cause: userFacingErrorCause(error) });
      const failure = toSessionError(error, true);
      throw Object.assign(new Error('会话内容暂时无法刷新'), {
        code: 'ZEUS_CONVERSATION_READ_FAILED',
        cause: userFacingErrorCause(error),
        retryable: failure.retryable,
        recoveryRequired: failure.recoveryRequired,
        ...(failure.status !== undefined ? { status: failure.status } : {}),
      });
    }
  }

  /** 仅专属初始化状态可在原预算内重读，其他错误立即交给既有恢复流程。 */
  async function loadReadableUntilInitialized(context: TranscriptHydrationContext): Promise<NativeConversationReadableSnapshot> {
    while (true) {
      context.controller.signal.throwIfAborted();
      if (disposed || context.token !== connectionToken) throw new DOMException('会话读取已取消。', 'AbortError');
      try {
        /** 请求取消信号贯通到已有传输层。 */
        const readable = await options.client.loadNativeConversationReadableSnapshot(options.projectId, options.conversationId, { signal: context.controller.signal });
        context.controller.signal.throwIfAborted();
        context.initializing = false;
        return readable;
      } catch (error) {
        if (context.controller.signal.aborted) throw context.controller.signal.reason;
        if (toSessionError(error, false).code !== 'ZEUS_CONVERSATION_TRANSCRIPT_INITIALIZING') throw error;
        context.initializing = true;
        if (!disposed && context.token === connectionToken) dispatch({ type: 'transcript_initialization_changed', initializing: true });
        /** 服务端等待提示无效时采用当前协议的一秒间隔。 */
        const hint = (error as { retryAfterMs?: unknown }).retryAfterMs;
        const delay = typeof hint === 'number' && Number.isFinite(hint) && hint >= 0 ? Math.max(1_000, hint) : 1_000;
        if (delay >= context.deadline - Date.now()) throw new ConversationInitializationPendingError();
        await waitForTranscriptRetry(delay, context.controller.signal);
      }
    }
  }

  async function loadConversationInteractionForHydration(): Promise<{ queue: NativeQueueSnapshot; pending: NativePendingInteractionsSnapshot }> {
    let missingPlanConfirmation = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const [queue, pending] = await Promise.all([options.client.loadNativeConversationQueueV2(options.projectId, options.conversationId), options.client.loadNativePendingRequests(options.projectId, options.conversationId)]);
      const planImplementationRequests = pending.planImplementationRequests ?? [];
      if (queue.waitReason === 'plan_confirmation' && !planImplementationRequests.some((request) => request.status === 'pending')) {
        missingPlanConfirmation = true;
        continue;
      }
      return { queue, pending };
    }
    if (missingPlanConfirmation) throw new Error('会话正在等待计划确认，但计划操作没有随首屏恢复；已停止显示不可操作的排队状态，请重试加载会话。');
    throw new Error('会话队列与待处理操作未能稳定读取，请重试。');
  }

  async function loadGoalForHydration(): Promise<NativeGoalResponse> {
    try {
      return await options.client.loadNativeGoal(options.projectId, options.conversationId);
    } catch {
      // 目标是附属 Provider 能力，旧 thread 丢失、Provider 离线或能力探测失败都不能
      // 推翻已经取得的 Snapshot V2。重连时保留本地已知投影，冷打开则明确标为未验证。
      return fallbackGoalForHydration();
    }
  }

  function fallbackGoalForHydration(): NativeGoalResponse {
    return {
      goal: state.snapshot?.goal ?? null,
      timeline: state.snapshot?.goalTimeline ?? [],
      capability: state.snapshot?.goalCapability ?? { supported: false, enabled: false, stage: null, reason: 'unverified' },
    };
  }

  function emptyQueueWhileHydrating(): NativeQueueSnapshot {
    return {
      throughEventSeq: 0,
      // Transport 仍保持 hydrating，因此所有写操作都 fail-closed；这里不能伪造恢复失败横幅。
      state: { type: 'idle' },
      submissions: [],
    };
  }

  function snapshotNeedsRealtime(snapshot: NativeConversationSnapshot): boolean {
    // 活跃目标在两轮之间仍会自动续跑，必须保留后续状态通知。
    if (snapshot.goal?.status === 'active') return true;
    if (snapshot.requests.some((request) => request.status === 'pending')) return true;
    if (snapshot.planImplementationRequests.some((request) => request.status === 'pending')) return true;
    if (snapshot.queue.state.type === 'dispatching' || snapshot.queue.state.type === 'active' || snapshot.queue.state.type === 'waiting') return true;
    if (snapshot.queue.submissions.some((submission) => submission.status === 'queued' || submission.status === 'dispatching' || submission.status === 'active')) return true;
    return snapshot.turns.some((turn) => turn.status === 'running' || turn.status === 'waiting' || turn.status === 'dispatching');
  }

  function queueNeedsRealtime(queue: NativeQueueSnapshot): boolean {
    if (queue.state.type === 'dispatching' || queue.state.type === 'active' || queue.state.type === 'waiting') return true;
    return queue.submissions.some((submission) => submission.status === 'queued' || submission.status === 'dispatching' || submission.status === 'active');
  }

  function stateNeedsRealtime(): boolean {
    // 目标仍在执行时不能按短暂空闲释放订阅。
    if (state.snapshot?.goal?.status === 'active') return true;
    // Provider 断流恢复依赖后续只读核对事件，计数归零前必须保持订阅。
    if (state.providerReconnectAttempt > 0) return true;
    if (recoverableSends.some((envelope) => envelope.deliveryState !== 'failed') || deferredSends.length > 0 || sendOperations.size > 0) return true;
    if (state.pendingRequests.some((request) => request.status === 'pending')) return true;
    if (state.planImplementationRequests.some((request) => request.status === 'pending')) return true;
    if (state.queue?.state.type === 'dispatching' || state.queue?.state.type === 'active' || state.queue?.state.type === 'waiting') return true;
    if (state.queue?.submissions.some((submission) => submission.status === 'queued' || submission.status === 'dispatching' || submission.status === 'active')) return true;
    return (
      state.conversationState === 'starting_turn' ||
      state.conversationState === 'active_prework' ||
      state.conversationState === 'active_final_answer' ||
      state.conversationState === 'waiting_approval' ||
      state.conversationState === 'waiting_user_input'
    );
  }

  /** 已选中的历史会话读取失败也需恢复，不能因没有运行轮次而放弃刷新。 */
  function needsConnectionRecovery(): boolean {
    return stateNeedsRealtime() || state.transportState === 'failed' || state.transportState === 'reconnecting';
  }

  function releaseIdleRealtimeSubscription(): void {
    if (disposed || !realtimeSubscribed || stateNeedsRealtime()) return;
    cancelReconnectLoop();
    connectionToken += 1;
    socketLifecycle?.markInactive();
    socketLifecycle = null;
    const idleSocket = socket;
    socket = null;
    realtimeSubscribed = false;
    idleSocket?.close();
    // 本地快照仍然可读且可发送，释放实时订阅不等于会话断线。
    dispatch({ type: 'transport_changed', transportState: 'ready', error: null });
  }

  function ensureRealtimeConnection(): Promise<void> {
    if (disposed || (realtimeSubscribed && state.transportState === 'ready' && state.snapshot?.id === options.conversationId)) return Promise.resolve();
    if (realtimeConnectionPromise) return realtimeConnectionPromise;
    cancelReconnectLoop();
    const attempt = hydrate(true, 'required');
    const tracked = attempt.finally(() => {
      if (realtimeConnectionPromise === tracked) realtimeConnectionPromise = null;
    });
    realtimeConnectionPromise = tracked;
    return tracked;
  }

  /** 统一登记自动重连、手动重连和请求答复后的水合，旧任务结束不清除新任务。 */
  function hydrate(reconnecting: boolean, realtimeMode: 'auto' | 'required' = 'auto'): Promise<void> {
    /** 快照和事件订阅共同完成本轮连接接管。 */
    const attempt = hydrateSnapshotAndEvents(reconnecting, realtimeMode);
    /** 后续连接可能先接管，只释放仍属于本轮的等待入口。 */
    const tracked = attempt.finally(() => {
      if (hydrationPromise === tracked) hydrationPromise = null;
    });
    hydrationPromise = tracked;
    return tracked;
  }

  /** 读取权威快照并按会话活动状态接管实时事件订阅。 */
  async function hydrateSnapshotAndEvents(reconnecting: boolean, realtimeMode: 'auto' | 'required'): Promise<void> {
    if (disposed) return;
    flushRenderDeltas();
    // 连接代次更换会取消旧分页请求，保留已显示内容并释放旧请求的读取标记。
    if (state.snapshot?.snapshotV2) dispatchV2Snapshot(resumeCachedConversationSnapshot(state.snapshot));
    for (const context of transcriptHydrations) context.controller.abort(new DOMException('会话连接已更换。', 'AbortError'));
    const token = ++connectionToken;
    dispatch({ type: 'transcript_initialization_changed', initializing: false });
    socketLifecycle?.markInactive();
    socket?.close();
    socket = null;
    socketLifecycle = null;
    realtimeSubscribed = false;
    dispatch({ type: 'transport_changed', transportState: reconnecting ? 'reconnecting' : 'connecting', error: null });

    const buffered = createRealtimeEventBuffer('hydration');
    let hydrationOverflowError: Error | null = null;
    let hydrating = true;
    let ready = false;
    const onEvent = (event: NativeRealtimeEventEnvelope): void => {
      if (disposed || token !== connectionToken) return;
      const isConversationControl = event.type === 'conversation.sync.baseline_required' || event.type === 'conversation.sync.catch_up_required';
      const isConversationEvent = event.payload.conversationId === options.conversationId && event.payload.projectId === options.projectId;
      if (!isConversationControl && !isConversationEvent) return;
      if (!hydrating) {
        applyRealtimeEvent(event);
        return;
      }
      if (appendRealtimeEvent(buffered, event)) {
        observeRealtimeBufferWatermark('hydration', buffered.events.length, buffered.bytes);
        return;
      }
      if (!hydrationOverflowError) {
        hydrationOverflowError = realtimeBufferBudgetError('hydration');
        failConversationSync(hydrationOverflowError);
      }
    };
    try {
      // 冷打开时先取得完整快照及其事件水位，再从该水位订阅增量。
      // 这样既不会遗漏快照读取期间发生的事件，也不会从 0 重放整段历史并反复撞上 WebSocket 高水位。
      // 已有权威快照时保持稳定的重连状态，不能在 reconnecting/hydrating 间反复切换并触发整页同步闪烁。
      if (!reconnecting || !state.snapshot) dispatch({ type: 'transport_changed', transportState: 'hydrating' });
      /** 已核验过的会话优先按连续事件游标续接，缺失基线时由既有补读协议接管。 */
      const resumeSnapshot = reconnecting && realtimeMode === 'required' && hasCompleteSnapshot && !syncProjectionSuspended ? state.snapshot : null;
      const progressiveHydration = resumeSnapshot
        ? Promise.resolve(resumeSnapshot)
        : loadConversationForProgressiveHydration({
            // 命中旧缓存也立即接管最新正文与摘要，不等待队列、确认项和目标读取。
            onReadable: async (readableSnapshot: NativeConversationSnapshot): Promise<void> => {
              if (disposed || token !== connectionToken || (state.snapshot && state.snapshot.throughEventSeq > readableSnapshot.throughEventSeq)) return;
              await applyAuthoritativeSnapshot(readableSnapshot);
              void flushDeferredSends();
            },
            onGoal: (response) => {
              if (disposed || token !== connectionToken) return;
              dispatch({ type: 'goal_hydrated', conversationId: options.conversationId, response });
            },
          });
      const snapshot = await withSessionTimeout(progressiveHydration, conversationHydrationTimeoutMs, () => new ConversationHydrationTimeoutError());
      if (disposed || token !== connectionToken) return;
      const lazySnapshotHydration = options.realtimePolicy === 'lazy' && realtimeMode !== 'required';
      const subscribeRealtime = realtimeMode === 'required' || (!lazySnapshotHydration && (snapshotNeedsRealtime(snapshot) || recoverableSends.some((envelope) => envelope.deliveryState !== 'failed') || deferredSends.length > 0));
      if (!subscribeRealtime) {
        await applyAuthoritativeSnapshot(snapshot);
        hasCompleteSnapshot = true;
        if (disposed || token !== connectionToken) return;
        // 浏览历史只能读取持久事实；首次发送进入 required 水合后才允许恢复发送账本和实时副作用。
        if (!lazySnapshotHydration) await reconcilePersistedAcceptance(snapshot);
        if (disposed || token !== connectionToken) return;
        syncProjectionSuspended = false;
        hydrating = false;
        ready = true;
        dispatch({ type: 'transport_changed', transportState: 'ready', error: null });
        if (!lazySnapshotHydration) void flushPendingBrowserCommentMarks();
        return;
      }
      const eventOptions = {
        conversationId: options.conversationId,
        afterSequence: resumeSnapshot ? Math.max(snapshot.throughEventSeq, lastAppliedSyncEventSequence) : snapshot.throughEventSeq,
        syncStreamGeneration: CONVERSATION_SYNC_STREAM_GENERATION,
        ...(reconnecting && state.lastEventId ? { afterEventId: state.lastEventId } : {}),
      };
      const nextSocket = options.client.connectEvents(onEvent, eventOptions);
      socket = nextSocket;
      const lifecycle = observeSocket(nextSocket, token, () => {
        realtimeSubscribed = false;
        if (ready) scheduleReconnect(token);
      });
      socketLifecycle = lifecycle;
      if (hydrationOverflowError) {
        lifecycle.markInactive();
        nextSocket.close();
        throw hydrationOverflowError;
      }
      // Snapshot 已经权威且可独立阅读；实时连接只负责后续增量，不能继续遮住已取得的历史。
      // 正文可能已在同一事件水位提前显示，完整快照仍须接管队列与交互状态。
      if (!resumeSnapshot) await applyAuthoritativeSnapshot(snapshot);
      hasCompleteSnapshot = true;
      if (disposed || token !== connectionToken || socket !== nextSocket) return;
      if (!resumeSnapshot) await reconcilePersistedAcceptance(snapshot);
      if (disposed || token !== connectionToken || socket !== nextSocket) return;
      try {
        await withSessionTimeout(lifecycle.opened, conversationRealtimeOpenTimeoutMs, () => new ConversationRealtimeOpenTimeoutError());
      } catch (socketError) {
        if (disposed || token !== connectionToken || socket !== nextSocket) return;
        lifecycle.markInactive();
        if (socket === nextSocket) socket = null;
        nextSocket.close();
        throw socketError;
      }

      if (disposed || token !== connectionToken || socket !== nextSocket) return;
      if (lifecycle.isDisconnected()) throw new SocketDisconnectedDuringHydrationError();
      if (hydrationOverflowError) throw hydrationOverflowError;
      realtimeSubscribed = true;
      syncProjectionSuspended = false;
      for (const event of buffered.events) applyRealtimeEvent(event);
      buffered.events.length = 0;
      buffered.bytes = 0;
      hydrating = false;
      ready = true;
      dispatch({ type: 'transport_changed', transportState: 'ready', error: null });
      void flushPendingBrowserCommentMarks();
      void flushDeferredSends();
    } catch (error) {
      hydrating = false;
      if (disposed || token !== connectionToken) return;
      const failure = toSessionError(error, true);
      const shouldScheduleReconnect =
        failure.retryable &&
        !failure.recoveryRequired &&
        !(failure.status !== undefined && failure.status >= 400 && failure.status < 500 && ![408, 429].includes(failure.status)) &&
        (error instanceof ConversationRealtimeOpenTimeoutError ||
          error instanceof ConversationHydrationTimeoutError ||
          error instanceof SocketDisconnectedDuringHydrationError ||
          failure.code === 'ZEUS_CONVERSATION_READ_FAILED' ||
          socketLifecycle?.isDisconnected() === true);
      if (!disposed && token === connectionToken) {
        socketLifecycle?.markInactive();
        socketLifecycle = null;
        const failedSocket = socket;
        socket = null;
        realtimeSubscribed = false;
        failedSocket?.close();
        dispatch({ type: 'transport_changed', transportState: shouldScheduleReconnect && state.snapshot ? 'reconnecting' : 'failed', error: shouldScheduleReconnect && state.snapshot ? null : toSessionError(error, true) });
      }
      if (shouldScheduleReconnect) scheduleReconnect(token);
      throw error;
    }
  }

  function runOperation<T>(key: string, execute: () => Promise<T>, apply: (result: T) => void | Promise<void>, clearErrorOnSuccess = true): Promise<T> {
    if (activeOperation) {
      if (activeOperation.key === key) return activeOperation.promise as Promise<T>;
      return Promise.reject(new Error(`Session operation already in progress: ${activeOperation.key}`));
    }
    dispatch({ type: 'operation_started', operation: key });
    const promise = execute()
      .then(async (result) => {
        await apply(result);
        dispatch({ type: 'operation_finished', operation: key, ...(clearErrorOnSuccess ? { error: null } : {}) });
        return result;
      })
      .catch((error) => {
        const sessionError = toSessionError(error, true);
        dispatch({ type: 'operation_finished', operation: key, error: sessionError });
        persistDraft();
        throw error;
      })
      .finally(() => {
        if (activeOperation?.promise === promise) activeOperation = null;
        // 操作占用可能挡住连接完成时的续发，释放后沿原消息身份继续排空。
        for (const envelope of recoverableSends) {
          if (!disposed && !activeOperation && (envelope.deliveryState === 'uncertain' || envelope.deliveryState === 'accepted')) schedulePendingSendReconcile(envelope);
        }
        void flushDeferredSends();
      });
    activeOperation = { key, promise };
    return promise;
  }

  /** 以原发送身份等待 HTTP 或实时事件接纳，保留原有送达超时。 */
  function resolveQueueSubmissionId(id: string, localOnly = false): Promise<string> {
    /** 回执可能先于用户点击到达，同一客户端消息仍定位到当初那条提交。 */
    const admitted = () => state.queue?.submissions.find((entry) => entry.clientUserMessageId === id || (!localOnly && entry.id === id))?.id;
    /** 连续发送中，原信封可能还在等待前一条消息的接纳。 */
    const pending = () => {
      const send = recoverableSend(id);
      return deferredSends.some((entry) => entry.clientUserMessageId === id) || Boolean(send && send.deliveryState !== 'failed' && send.deliveryState !== 'uncertain');
    };
    /** 当前队列已知的提交可立即使用。 */
    const existingId = admitted();
    if (existingId) return Promise.resolve(existingId);
    /** 发送失败或超时时只报告用户这次操作，继续由送达链路核对原消息。 */
    const unavailable = () => new Error('排队消息尚未接纳，操作未保存。');
    /** 队列快照缺失时，只有原服务端提交身份可直达操作接口。 */
    if (!pending()) return localOnly ? Promise.reject(unavailable()) : Promise.resolve(id);
    /** 一次监听同时接收发送状态和队列接管，完成后立即释放。 */
    let listener: () => void;
    const acceptance = new Promise<string>((resolve, reject) => {
      listener = () => {
        const submissionId = admitted();
        if (submissionId) resolve(submissionId);
        else if (!pending()) reject(unavailable());
      };
      listeners.add(listener);
    });
    return withSessionTimeout(acceptance, conversationSendAcceptanceTimeoutMs, unavailable).finally(() => listeners.delete(listener));
  }

  /** 串行保存卡片动作，保存期间输入框仍可继续编辑和发送。 */
  function enqueueQueueMutation<T>(ids: string[], localMessageIds: ReadonlySet<string> | undefined, mutate: (submissionIds: string[]) => Promise<T>): Promise<T> {
    /** 立即订阅客户端身份，避免等前一操作结束时错过发送接纳。 */
    const identities = Promise.all(ids.map((id) => resolveQueueSubmissionId(id, localMessageIds?.has(id))));
    void identities.catch(() => undefined);
    /** 失败只拒绝本次操作，后续点击仍可继续。 */
    const result = queueMutationTail.then(async () => {
      const resolvedIds = await identities;
      while (activeOperation) await activeOperation.promise.catch(() => undefined);
      if (disposed) throw new DOMException('会话已关闭。', 'AbortError');
      return mutate(resolvedIds);
    });
    queueMutationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** 发送入口拒绝由 Composer 记录，不写入会话级错误或其他消息。 */
  function rejectSend(error: Error): Promise<never> {
    return Promise.reject(error);
  }

  /** 有明确 HTTP 拒绝且无需恢复时才标记失败；网络和恢复类错误保留为结果未知。 */
  function sendFailureIsExplicit(error: NativeSessionError): boolean {
    return error.recoveryRequired === false && typeof error.status === 'number' && [400, 401, 403, 404, 422].includes(error.status);
  }

  /** 每条消息按自己的身份提交和持久化，不占用会话级操作锁。 */
  function submitEnvelope(envelope: PendingSendEnvelope): Promise<NativeOperationAcceptance | void> {
    /** 同一消息的重复点击复用自身请求，不影响其他消息。 */
    const existing = sendOperations.get(envelope.clientUserMessageId);
    if (existing) return existing;
    /** 每次提交先写入该消息自己的发送中状态。 */
    const trackedEnvelope: PendingSendEnvelope = { ...envelope, deliveryState: 'pending', startedAt: envelope.startedAt ?? new Date().toISOString() };
    delete trackedEnvelope.acceptance;
    delete trackedEnvelope.deliveryError;
    retainRecoverableSend(trackedEnvelope);
    persistDraft();
    const previousConversationState = state.conversationState;
    reportSendState(trackedEnvelope.clientUserMessageId, 'submitting');
    /** 实时回执与 HTTP 返回竞争同一条消息的接纳结果。 */
    const observedAcceptance = new Promise<NativeOperationAcceptance | void>((resolve) => sendAcceptanceResolvers.set(trackedEnvelope.clientUserMessageId, resolve));
    /** 请求 Promise 仅由该客户端消息身份持有。 */
    const operation = (async () => {
      dispatch({
        type: 'send_started',
        clientUserMessageId: trackedEnvelope.clientUserMessageId,
        durableClientUserMessageId: trackedEnvelope.clientUserMessageId,
        draft: trackedEnvelope.displayText,
        composerDraft: trackedEnvelope.draft,
        attachments: trackedEnvelope.composerAttachments,
        submittedAttachments: trackedEnvelope.attachments,
        browserSubmission: trackedEnvelope.browserSubmission,
        contextDraft: trackedEnvelope.contextDraft,
        browserComments: trackedEnvelope.browserSubmission?.comments ?? [],
        delivery: trackedEnvelope.delivery,
        ...(trackedEnvelope.questionAnswer ? { questionAnswer: trackedEnvelope.questionAnswer } : {}),
        // 待发消息已经交出过输入框，自动续发只更新原气泡。
        preserveComposer: Boolean(trackedEnvelope.questionAnswer || trackedEnvelope.composerConsumed),
        previousConversationState,
        startedAt: trackedEnvelope.startedAt!,
      });
      // 本次输入已经交出；之后即使用户再次输入同样内容，旧回执也不能清空新草稿。
      trackedEnvelope.composerConsumed = true;
      retainRecoverableSend(trackedEnvelope);
      persistDraft();
      try {
        const request = options.client
          .sendNativeMessage(options.projectId, options.conversationId, {
            content: trackedEnvelope.content,
            ...(trackedEnvelope.displayText ? { displayText: trackedEnvelope.displayText } : {}),
            composerDraft: trackedEnvelope.draft,
            attachments: trackedEnvelope.attachments,
            ...(trackedEnvelope.browserSubmission?.comments.length ? { browserComments: trackedEnvelope.browserSubmission.comments } : {}),
            ...(trackedEnvelope.browserSubmission ? { browserCommentContent: trackedEnvelope.browserSubmission.content } : {}),
            ...(hasConversationContext(trackedEnvelope.contextDraft) ? { conversationContext: trackedEnvelope.contextDraft } : {}),
            delivery: trackedEnvelope.delivery,
            ...(trackedEnvelope.questionAnswer ? { questionAnswer: trackedEnvelope.questionAnswer } : {}),
            ...(trackedEnvelope.expectedTurnId ? { expectedTurnId: trackedEnvelope.expectedTurnId } : {}),
            ...(trackedEnvelope.model ? { model: trackedEnvelope.model } : {}),
            ...(trackedEnvelope.agentKind ? { agentKind: trackedEnvelope.agentKind } : {}),
            ...(trackedEnvelope.effort ? { effort: trackedEnvelope.effort } : {}),
            ...(trackedEnvelope.contextCapacityTokens !== undefined ? { contextCapacityTokens: trackedEnvelope.contextCapacityTokens } : {}),
            ...(Object.prototype.hasOwnProperty.call(trackedEnvelope, 'serviceTier') ? { serviceTier: trackedEnvelope.serviceTier } : {}),
            ...(trackedEnvelope.permissionMode ? { permissionMode: trackedEnvelope.permissionMode } : {}),
            collaborationMode: trackedEnvelope.collaborationMode,
            ...(trackedEnvelope.pluginReferences?.length ? { pluginReferences: trackedEnvelope.pluginReferences } : {}),
            ...(trackedEnvelope.expertMentions?.length ? { expertMentions: trackedEnvelope.expertMentions } : {}),
            ...(trackedEnvelope.skillReferences?.length ? { skillReferences: trackedEnvelope.skillReferences } : {}),
            ...(trackedEnvelope.computerUseRequested ? { computerUseRequested: true } : {}),
            idempotencyKey: trackedEnvelope.idempotencyKey,
            clientUserMessageId: trackedEnvelope.clientUserMessageId,
          })
          .then((acceptance) => {
            // 超时之后仍接收迟到的成功事实；失败只由本次有界等待处理。
            recordSendAcceptance(trackedEnvelope, acceptance);
            return acceptance;
          });
        return await withSessionTimeout(Promise.race([request, observedAcceptance]), conversationSendAcceptanceTimeoutMs, () => new ConversationSendAcceptanceTimeoutError());
      } catch (error) {
        const current = recoverableSend(trackedEnvelope.clientUserMessageId);
        // 快照或实时事件可能先于 HTTP 失败确认消息，禁止恢复旧的失败副本。
        if (disposed || !current || current.deliveryState === 'accepted') return current?.acceptance;
        /** 统一错误结构只写入当前消息气泡。 */
        const failure = toSessionError(error, true);
        /** 明确拒绝可继续接纳后续消息，未知结果必须先核对顺序。 */
        const explicitFailure = sendFailureIsExplicit(failure) || failure.code === 'ZEUS_ASYNC_QUESTION_TURN_ENDED';
        /** 失败副本保留原附件、消息身份和幂等键。 */
        const unresolvedEnvelope: PendingSendEnvelope = {
          ...trackedEnvelope,
          deliveryState: explicitFailure ? 'failed' : 'uncertain',
          deliveryError: failure,
        };
        retainRecoverableSend(unresolvedEnvelope);
        reportSendState(trackedEnvelope.clientUserMessageId, explicitFailure ? 'failed' : 'uncertain');
        dispatch(
          explicitFailure
            ? {
                type: 'send_failed',
                clientUserMessageId: trackedEnvelope.clientUserMessageId,
                previousConversationState,
                error: failure,
              }
            : {
                type: 'send_uncertain',
                clientUserMessageId: trackedEnvelope.clientUserMessageId,
                previousConversationState,
                error: failure,
              },
        );
        persistDraft();
        // 结果未知保留原身份并只读核对；普通待发消息继续保持接纳顺序。
        if (!explicitFailure) {
          dispatch({ type: 'send_reconcile_progress', clientUserMessageId: trackedEnvelope.clientUserMessageId, attempt: 1, maxAttempts: pendingSendReconcileAttempts });
          schedulePendingSendReconcile(unresolvedEnvelope);
        }
        // 错误继续向调用方传播，但 Composer 不重复记录已由原消息接管的提示。
        if (error && typeof error === 'object') handledMessageDeliveryErrors.add(error);
        throw error;
      }
    })().finally(() => {
      if (sendOperations.get(trackedEnvelope.clientUserMessageId) === operation) {
        sendOperations.delete(trackedEnvelope.clientUserMessageId);
        sendAcceptanceResolvers.delete(trackedEnvelope.clientUserMessageId);
      }
      void flushDeferredSends();
    });
    sendOperations.set(trackedEnvelope.clientUserMessageId, operation);
    return operation;
  }

  /** 普通消息的未知接纳结果不能被后续普通消息越过；直接引导仍独立提交。 */
  function hasUnresolvedAdmission(): boolean {
    return sendOperations.size > 0 || recoverableSends.some((envelope) => envelope.delivery === 'queue' && (envelope.deliveryState === 'pending' || envelope.deliveryState === 'uncertain'));
  }

  /** 记录送达迁移及实际阻塞条件，不记录正文、附件或上下文内容。 */
  function reportSendState(clientUserMessageId: string, phase: string): void {
    if (typeof window === 'undefined') return;
    window.zeus?.reportRendererRuntimeError?.(
      JSON.stringify({
        kind: 'conversation_delivery',
        conversationId: options.conversationId,
        clientUserMessageId,
        phase,
        at: new Date().toISOString(),
        connectionToken,
        transportState: state.transportState,
        realtimeSubscribed,
        snapshotMatches: state.snapshot?.id === options.conversationId,
        activeOperation: activeOperation?.key.split(':')[0] ?? null,
        inFlightCount: sendOperations.size,
        unresolvedAdmission: hasUnresolvedAdmission(),
        deferredCount: deferredSends.length,
      }),
    );
  }

  /** 普通消息与问题回答共用待发队列；只冻结一次内容，内部等待结束后自动接续。 */
  function sendOrDeferEnvelope(envelope: PendingSendEnvelope): Promise<NativeOperationAcceptance | void> {
    /** 普通连续发送按意图顺序接纳；直接引导不等待普通提交的回执。 */
    const waitingForAcceptance = envelope.delivery === 'queue' && (deferredSends.length > 0 || hasUnresolvedAdmission());
    /** 普通排队只依赖会话身份；直接引导仍须等实时状态完成核验。 */
    const waitingForConnection = state.snapshot?.id !== options.conversationId || (envelope.delivery !== 'queue' && (state.transportState !== 'ready' || !realtimeSubscribed));
    if (waitingForAcceptance || waitingForConnection) {
      /** 待发副本已交出 Composer，后续回执不能清空新草稿。 */
      const queuedEnvelope = { ...envelope, composerConsumed: true };
      deferredSends = [...deferredSends.filter((candidate) => candidate.clientUserMessageId !== envelope.clientUserMessageId), queuedEnvelope];
      dispatch({
        type: 'send_started',
        clientUserMessageId: envelope.clientUserMessageId,
        durableClientUserMessageId: envelope.clientUserMessageId,
        draft: envelope.displayText,
        composerDraft: envelope.draft,
        attachments: envelope.composerAttachments,
        submittedAttachments: envelope.attachments,
        browserSubmission: envelope.browserSubmission,
        contextDraft: envelope.contextDraft,
        browserComments: envelope.browserSubmission?.comments ?? [],
        delivery: envelope.delivery,
        preserveComposer: Boolean(envelope.composerConsumed),
        ...(envelope.questionAnswer ? { questionAnswer: envelope.questionAnswer, preserveComposer: true } : {}),
        previousConversationState: state.conversationState,
        startedAt: envelope.startedAt ?? new Date().toISOString(),
        queuedUntilHydrated: waitingForConnection,
      });
      persistDraft();
      reportSendState(envelope.clientUserMessageId, 'deferred');
      if (waitingForConnection) {
        void ensureRealtimeConnection().catch(() => undefined);
      } else {
        void flushDeferredSends();
      }
      return Promise.resolve();
    }
    const submitted = submitEnvelope(envelope);
    if (!realtimeSubscribed) void ensureRealtimeConnection().catch(() => undefined);
    return submitted;
  }

  /** 正文身份已知后按保存顺序接纳待发消息，不等待实时订阅。 */
  async function flushDeferredSends(): Promise<void> {
    // 接纳完成会继续排空；重连、续发和回执回调不能并行取走后续消息。
    if (disposed) return;
    if (state.snapshot?.id !== options.conversationId || activeOperation || hasUnresolvedAdmission()) {
      if (deferredSends[0]) reportSendState(deferredSends[0].clientUserMessageId, 'waiting');
      return;
    }
    while (!disposed && state.snapshot?.id === options.conversationId && deferredSends.length > 0 && !activeOperation && !hasUnresolvedAdmission()) {
      const envelope = deferredSends[0]!;
      if (restoredDeferredSends.has(envelope) && !hasCompleteSnapshot) return;
      // 重启前已接纳并被退出收口的原消息由持久历史接管，不能再次进入发送。
      if (state.queue?.recoveredSubmissions?.some((submission) => submission.clientUserMessageId === envelope.clientUserMessageId)) {
        deferredSends = deferredSends.slice(1);
        restoredDeferredSends.delete(envelope);
        dispatch({ type: 'send_terminal', clientUserMessageId: envelope.clientUserMessageId });
        persistDraft();
        continue;
      }
      if (envelope.delivery !== 'queue' && (state.transportState !== 'ready' || !realtimeSubscribed)) return;
      deferredSends = deferredSends.slice(1);
      restoredDeferredSends.delete(envelope);
      try {
        await submitEnvelope(envelope);
      } catch {
        // 明确失败允许继续；结果未知由接纳门控保留顺序。
      }
    }
  }

  async function retryPendingSend(clientUserMessageId: string, intent: 'check' | 'continue'): Promise<NativeOperationAcceptance | void> {
    const envelope = recoverableSend(clientUserMessageId);
    if (!envelope || envelope.deliveryState === 'accepted') {
      throw new Error('这条本地消息已经不在待发送状态。');
    }
    /** 未知送达只查原消息，网络恢复不构成再次写入的证据。 */
    if (intent === 'check') {
      if (!(await reconcilePendingSendOnce(envelope)) && recoverableSend(clientUserMessageId)?.deliveryState === 'uncertain') {
        throw Object.assign(new Error('仍无法确认消息是否送达。请稍后再核对。'), { code: 'ZEUS_CONVERSATION_SEND_DELIVERY_UNCONFIRMED' });
      }
      return;
    }
    /** 重试只复用目标消息自己的在途请求。 */
    const existing = sendOperations.get(clientUserMessageId);
    if (existing) return existing;
    pendingSendReconcileQueue.delete(clientUserMessageId);
    /** 重试副本保留原身份和内容，仅重置当前消息的送达状态。 */
    const retry: PendingSendEnvelope = { ...envelope, deliveryState: 'pending' };
    delete retry.acceptance;
    delete retry.deliveryError;
    recoverableSends = recoverableSends.filter((candidate) => candidate.clientUserMessageId !== clientUserMessageId);
    // 用户明确重试原消息时，它必须先于此前等待它的后续输入重新接纳。
    if (state.snapshot?.id === options.conversationId && (retry.delivery === 'queue' || (state.transportState === 'ready' && realtimeSubscribed))) return submitEnvelope(retry);
    deferredSends = [retry, ...deferredSends.filter((candidate) => candidate.clientUserMessageId !== clientUserMessageId)];
    persistDraft();
    void ensureRealtimeConnection().catch(() => undefined);
    void flushDeferredSends();
  }

  async function cancelPendingSend(clientUserMessageId: string, returnToDraft?: boolean): Promise<void> {
    /** 取消只清理明确失败的目标消息；在途、未知和已接收消息不能伪装成未发送。 */
    const envelope = recoverableSend(clientUserMessageId);
    if (!envelope || envelope.deliveryState !== 'failed') {
      throw new Error('这条本地消息已经不在可取消状态。');
    }
    if (returnToDraft && !envelope.questionAnswer) requireFailedDraftSlot(envelope);
    recoverableSends = recoverableSends.filter((candidate) => candidate.clientUserMessageId !== clientUserMessageId);
    dispatch({
      type: 'queued_submission_deleted',
      submissionId: envelope.clientUserMessageId,
      clientUserMessageId: envelope.clientUserMessageId,
      queue: state.queue ?? emptyQueueWhileHydrating(),
    });
    options.client.forgetNativeMessageCommand?.(options.projectId, options.conversationId, envelope.idempotencyKey);
    if (returnToDraft && !envelope.questionAnswer) restoreFailedInput(envelope);
    persistDraft();
  }

  /** 同一连接和轮次的并发导航读取共用请求，不重复翻页。 */
  const navigationTurnLoads = new Map<string, Promise<void>>();

  /** 导航与过程展开共用正文单页请求，避免相同轮次的迟到页面覆盖游标。 */
  const turnHistoryPageLoads = new Map<string, Promise<void>>();

  /** 完整目录补齐深历史的身份映射，不扩大首屏轮次和运行状态。 */
  const navigationTurnIdentities = new Map<string, SessionTurnReadIdentity>();

  /** 同一连接的目录读取共用请求，显式刷新仍从服务端获取最新结果。 */
  let navigationLoad: { generation: number; request: Promise<ConversationNavigationSnapshot> } | null = null;

  /** 读取独立目录；请求失效后不能把另一连接的结果发布到工作面。 */
  function loadNavigation(): Promise<ConversationNavigationSnapshot> {
    /** 记录连接代次，不把目录进度写回同步控制器。 */
    const generation = connectionToken;
    if (!options.client.loadConversationNavigation) return Promise.reject(new Error('当前会话暂时无法读取历史目录。'));
    if (navigationLoad?.generation === generation) return navigationLoad.request;
    /** 返回完整真实目录，同时记录当前首屏之外的准确轮次别名。 */
    const request = (async () => {
      /** 目录和正文独立读取，不把目录进度写回实时同步水位。 */
      const result = await options.client.loadConversationNavigation!(options.projectId, options.conversationId);
      if (disposed) throw new DOMException('目录读取已取消。', 'AbortError');
      // 连接换代属于内部读取失效，直接读取当前目录，不要求用户处理。
      if (generation !== connectionToken) return loadNavigation();
      for (const entry of result.entries) {
        /** 多次发言属于同一真实轮次，别名复用同一份轻量身份。 */
        const identity = { id: entry.turnId, providerTurnId: entry.providerTurnId, status: entry.status };
        navigationTurnIdentities.set(identity.id, identity);
        if (identity.providerTurnId) navigationTurnIdentities.set(identity.providerTurnId, identity);
      }
      return result;
    })();
    navigationLoad = { generation, request };
    /** 请求结束释放占位，下一次目录刷新不复用陈旧响应。 */
    const clear = () => {
      if (navigationLoad?.request === request) navigationLoad = null;
    };
    void request.then(clear, clear);
    return request;
  }

  /** 先使用已确认轮次，再用真实目录解析首屏范围之外的历史别名。 */
  async function loadTurnReadIdentity(turnIdentity: string, generation: number): Promise<SessionTurnReadIdentity> {
    /** 已加载轮次有准确完整状态，优先于目录摘要。 */
    const current = state.snapshot?.turns.find((turn) => turn.id === turnIdentity || turn.providerTurnId === turnIdentity) ?? navigationTurnIdentities.get(turnIdentity);
    if (current) return { id: current.id, providerTurnId: current.providerTurnId ?? null, status: current.status };
    if (options.client.loadConversationNavigation) await loadNavigation();
    if (disposed || generation !== connectionToken) throw new Error('会话连接已变化，请重新定位。');
    // 老客户端没有目录时仍保留服务端允许的原身份读取，不猜测 Provider 关系。
    return navigationTurnIdentities.get(turnIdentity) ?? { id: turnIdentity, providerTurnId: null, status: 'unknown' };
  }

  /** 深历史正文仍按本地身份展示，只有已有完整轮次时才沿其 Provider 分页键。 */
  function turnReadPagingKey(snapshot: NativeConversationSnapshot | null | undefined, turn: SessionTurnReadIdentity): string {
    return snapshot?.turns.find((candidate) => candidate.id === turn.id || candidate.providerTurnId === turn.providerTurnId)?.providerTurnId ?? turn.id;
  }

  /** 复用已缓存的连续正文范围，补齐目录映射不能使旧游标倒退到第一页。 */
  function turnReadPaging(snapshot: NativeConversationSnapshot | null | undefined, turn: SessionTurnReadIdentity, kind: 'historyByTurn' | 'processByTurn') {
    return snapshot?.v2Paging?.[kind]?.[turnReadPagingKey(snapshot, turn)] ?? snapshot?.v2Paging?.[kind]?.[turn.id] ?? (turn.providerTurnId ? snapshot?.v2Paging?.[kind]?.[turn.providerTurnId] : undefined);
  }

  /** 准确别名统一后仅保留当前分页键，旧缓存不能在后续水合时重新接管过期游标。 */
  function canonicalizeTurnReadPaging(snapshot: NativeConversationSnapshot, turn: SessionTurnReadIdentity): NativeConversationSnapshot {
    /** 正文和过程各自保留连续范围，只统一其准确所属轮次。 */
    let next = snapshot;
    /** 当前展示轮次决定唯一分页键，不改消息或位置身份。 */
    const pagingKey = turnReadPagingKey(snapshot, turn);
    for (const kind of ['historyByTurn', 'processByTurn'] as const) {
      /** 当前已有范围沿原方向继续，未读取的集合不补造进度。 */
      const page = turnReadPaging(next, turn, kind);
      if (!page) continue;
      /** 同一轮次的旧别名全部收回准确分页键。 */
      const pages: NonNullable<NativeConversationSnapshot['v2Paging']>['processByTurn'] = { ...next.v2Paging?.[kind] };
      delete pages[turn.id];
      if (turn.providerTurnId) delete pages[turn.providerTurnId];
      pages[pagingKey] = page;
      next = updateConversationV2Paging(next, (paging) => ({ ...paging, [kind]: pages }));
    }
    return next;
  }

  /** 只补齐被浏览的轮次，不展开或读取过程表中的工具正文。 */
  async function loadNavigationTurn(turnId: string): Promise<void> {
    /** 连接重建后旧请求不再复用。 */
    const generation = connectionToken;
    try {
      /** 本地和 Provider 轮次别名共用同一份分页请求。 */
      const turn = await loadTurnReadIdentity(turnId, generation);
      /** 轮次身份与代次共同隔离按需读取。 */
      const key = `${generation}:${turn.id}`;
      /** 点击与进入视口可能同时请求同一轮。 */
      const existing = navigationTurnLoads.get(key);
      if (existing) return await existing;
      /** 页只合并展示投影，不推进实时同步进度。 */
      const request = (async () => {
        /** 沿用已有按轮次模型历史接口。 */
        const load = options.client.loadNativeConversationTurnModelHistoryV2;
        if (!load || !state.snapshot?.snapshotV2) throw new Error('会话正文尚未就绪，请重试。');
        /** 冻结游标必须严格前进，失败不能无界重试。 */
        const seenCursors = new Set<string>();
        while (true) {
          // 页面与游标可能仍在等待位置接管；只有实际归约完成后才能决定下一页。
          await waitForTranscriptPlacementRecovery(generation);
          /** 导航沿已有连续范围和读取方向补齐，不重新从第一页覆盖进度。 */
          const paging = turnReadPaging(state.snapshot, turn, 'historyByTurn');
          if (paging?.loaded && !paging.hasMore) return;
          /** 空游标代表该轮第一页。 */
          const cursor = paging?.nextCursor ?? '';
          if (seenCursors.has(cursor)) throw new Error('历史正文分页没有推进。');
          seenCursors.add(cursor);
          /** 展开过程时已选择的方向继续使用，首个导航请求按正序开始。 */
          const direction = paging?.direction ?? turnReadPaging(state.snapshot, turn, 'processByTurn')?.direction ?? 'forward';
          await loadTurnHistoryPageV2(turn, direction);
        }
      })();
      navigationTurnLoads.set(key, request);
      /** 失败保留在调用方的局部状态，允许下一次明确重试。 */
      const clear = () => {
        if (navigationTurnLoads.get(key) === request) navigationTurnLoads.delete(key);
      };
      void request.then(clear, clear);
      return await request;
    } catch (error) {
      // 已关闭的控制器不再拥有阅读请求；连接换代沿当前分页继续，不向用户报告内部取消。
      if (disposed) return;
      if (generation !== connectionToken) return loadNavigationTurn(turnId);
      throw error;
    }
  }

  function dispatchV2Snapshot(snapshot: NativeConversationSnapshot): void {
    if (disposed || state.snapshot?.id !== snapshot.id || snapshot.id !== options.conversationId) return;
    // 按需页不拥有 durable event 水位，只合并展示投影；不得重置 gap-recovery 游标。
    dispatch({ type: 'snapshot_v2_page_merged', snapshot });
  }

  /** 分页等待位置核对及其触发的连接恢复，内部同步暂停不产生正文读取错误。 */
  async function waitForTranscriptPlacementRecovery(generation: number): Promise<void> {
    while (placementRecovery || syncProjectionSuspended) {
      /** 位置核对失败会转入既有连接恢复，正文读取等待同一恢复任务继续。 */
      const recovery = placementRecovery ?? hydrationPromise ?? reconnectLoopPromise;
      if (!recovery) throw new Error(state.error?.message ?? '会话内容暂时无法刷新');
      await recovery;
      if (disposed || generation !== connectionToken) throw new Error('会话连接已变化，请重新定位。');
    }
    if (disposed || generation !== connectionToken || state.snapshot?.id !== options.conversationId) throw new Error('会话连接已变化，请重新定位。');
  }

  /** 正文页和分页进度作为同一动作接管，调用方不会先于真实状态继续读取。 */
  async function commitV2Snapshot(snapshot: NativeConversationSnapshot, generation: number): Promise<void> {
    dispatchV2Snapshot(snapshot);
    await waitForTranscriptPlacementRecovery(generation);
  }

  /** 按轮次串行补载一页正文，导航和过程展开复用同一游标、方向及错误状态。 */
  function loadTurnHistoryPageV2(turn: SessionTurnReadIdentity, preferredDirection: 'forward' | 'tail'): Promise<void> {
    /** 请求只属于当前连接，旧连接返回不能推进新页面。 */
    const generation = connectionToken;
    /** API 接受本地轮次，分页缓存沿用 Provider 身份。 */
    const localTurnId = turn.id;
    /** 同一轮次的所有正文读取使用相同去重键。 */
    const pagingKey = turnReadPagingKey(state.snapshot, turn);
    /** 连接代次隔离重新接管后的读请求。 */
    const key = `${generation}:${localTurnId}`;
    /** 并发导航与展开只等待现有正文请求，不从旧游标发起第二页。 */
    const existing = turnHistoryPageLoads.get(key);
    if (existing) return existing;
    /** 每次仅补充一页，正文大小仍使用过程展开的既有预算。 */
    const request = (async () => {
      await waitForTranscriptPlacementRecovery(generation);
      /** 先前读取可能刚完成，只从最新状态取得当前游标。 */
      const current = state.snapshot;
      /** 正文接口不依赖读取工具过程。 */
      const load = options.client.loadNativeConversationTurnModelHistoryV2;
      if (!load || !current?.snapshotV2 || !current.v2Paging) return;
      /** 已读完整轮次无需再次访问接口。 */
      const paging = turnReadPaging(current, turn, 'historyByTurn');
      if (paging?.loaded && !paging.hasMore) return;
      /** 首次确定方向后持续使用同一连续范围，不更换游标签发方向。 */
      const direction = paging?.direction ?? preferredDirection;
      await commitV2Snapshot(
        canonicalizeTurnReadPaging(
          updateConversationV2Paging(current, (value) => ({
            ...value,
            historyByTurn: {
              ...value.historyByTurn,
              [pagingKey]: { direction, nextCursor: paging?.nextCursor ?? null, hasMore: paging?.hasMore ?? true, loading: true, loaded: paging?.loaded ?? false, error: null },
            },
          })),
          turn,
        ),
        generation,
      );
      try {
        /** 首次与后续请求共用相同单页预算，不因导航加载大量工具正文。 */
        const page = await load(options.projectId, options.conversationId, localTurnId, { ...(paging?.nextCursor ? { cursor: paging.nextCursor } : {}), direction, limit: 48, byteLimit: 96 * 1024 });
        if (disposed || generation !== connectionToken) throw new Error('会话连接已变化，请重新定位。');
        /** 按响应到达时的最新快照合并，保留同期实时消息。 */
        const latest = state.snapshot;
        if (!latest) throw new Error('会话已关闭。');
        await commitV2Snapshot(canonicalizeTurnReadPaging(mergeConversationTurnHistoryV2(latest, pagingKey, page), turn), generation);
      } catch (error) {
        /** 真实失败保留已读范围；位置接管失败由共用同步恢复处理。 */
        const latest = state.snapshot;
        if (!disposed && generation === connectionToken && !syncProjectionSuspended && latest?.v2Paging) {
          await commitV2Snapshot(
            canonicalizeTurnReadPaging(
              updateConversationV2Paging(latest, (value) => ({
                ...value,
                historyByTurn: {
                  ...value.historyByTurn,
                  [pagingKey]: { ...value.historyByTurn?.[pagingKey], direction, nextCursor: paging?.nextCursor ?? null, hasMore: paging?.hasMore ?? true, loading: false, loaded: paging?.loaded ?? false, error: errorMessage(error) },
                },
              })),
              turn,
            ),
            generation,
          );
        }
        throw error;
      }
    })();
    turnHistoryPageLoads.set(key, request);
    /** 无论成功或失败均释放请求占位，下一次明确重试继续原游标。 */
    const clear = () => {
      if (turnHistoryPageLoads.get(key) === request) turnHistoryPageLoads.delete(key);
    };
    void request.then(clear, clear);
    return request;
  }

  /** 按已读码点续读正在增长的 AGY 原文，实时更新和短暂重连都保留已收到的前缀。 */
  async function loadReasoningTextPages(key: string, handle: string): Promise<void> {
    const load = options.client.loadNativeConversationContentV2;
    if (!load) throw new Error('当前会话不支持 Snapshot V2 内容分页。');
    let retryAttempt = 0;
    while (!disposed) {
      const source = reasoningTextSource(state.items[key]?.payload ?? {});
      if (!source || source.handle !== handle || source.readCharacters >= source.totalCharacters) return;
      const offset = source.readCharacters;
      const generation = connectionToken;
      try {
        const page = await load(options.projectId, options.conversationId, handle, { offset, byteLimit: 64 * 1024 });
        if (disposed) return;
        if (generation !== connectionToken) continue;
        if (page.schemaVersion !== 2 || page.structureGeneration !== conversationSnapshotV2StructureGeneration || page.conversationId !== options.conversationId || page.kind !== 'reasoning_text' || page.offset !== offset)
          throw new Error('思考正文分页与当前条目不匹配。');
        const nextOffset = page.nextOffset ?? page.totalCharacters;
        if (!Number.isSafeInteger(page.totalCharacters) || !Number.isSafeInteger(nextOffset) || nextOffset <= offset || nextOffset > page.totalCharacters || (!page.redacted && Array.from(page.text).length !== nextOffset - offset))
          throw new Error('思考正文分页位置无效。');
        dispatch({ type: 'reasoning_text_page', conversationId: options.conversationId, key, handle, offset, nextOffset, totalCharacters: page.totalCharacters, text: page.text });
        retryAttempt = 0;
      } catch {
        if (!disposed && generation === connectionToken) await waitForCompleteContentRetry(++retryAttempt);
      }
    }
  }

  /** 实时状态和历史正文对同一个句柄只发起一次分页读取。 */
  function loadCompleteContentV2(handle: string): Promise<void> {
    const existing = completeContentLoads.get(handle);
    if (existing) return existing;
    const request = (async () => {
      const thought = Object.values(state.items).find((item) => reasoningTextSource(item.payload)?.handle === handle);
      if (thought) return loadReasoningTextPages(thought.key, handle);
      let retryAttempt = 0;
      // 正文属于本地不可变历史记录。瞬时连接、超时或 host 换代只影响读取过程，
      // 不应把失败状态交给用户；每轮从第一页重新读取并重新执行完整性校验。
      while (!disposed) {
        const load = options.client.loadNativeConversationContentV2;
        const current = state.snapshot;
        const generation = connectionToken;
        const structureGeneration = current?.snapshotV2?.structureGeneration;
        const contentItem = current?.items.find((item) => item.payload.v2ContentHandle === handle && (item.payload.v2ContentKind === 'model_history' || item.payload.v2ContentKind === 'process_detail'));
        const expectedPageKind = contentItem?.payload.v2ContentKind === 'process_detail' ? 'process_detail' : 'model_content';
        if (!load || !current?.snapshotV2 || !structureGeneration) throw new Error('当前会话不支持 Snapshot V2 内容分页。');
        if (!contentItem || contentItem.payload.v2ContentTruncated !== true || contentItem.payload.v2ContentCompleteHandle === handle) return;

        try {
          let offset = 0;
          let text = '';
          let redacted = false;
          let totalCharacters: number | null = null;
          let totalBytes: number | null = null;
          let generationChanged = false;
          const seenOffsets = new Set<number>();
          while (true) {
            if (seenOffsets.has(offset)) throw new Error('完整正文分页位置没有推进。');
            seenOffsets.add(offset);
            const page = await load(options.projectId, options.conversationId, handle, { offset, byteLimit: 64 * 1024 });
            if (disposed) return;
            if (generation !== connectionToken) {
              generationChanged = true;
              break;
            }
            if (page.schemaVersion !== 2 || page.structureGeneration !== structureGeneration || page.conversationId !== options.conversationId || page.kind !== expectedPageKind || page.offset !== offset)
              throw new Error('完整内容分页响应与当前条目不匹配。');
            if (!Number.isSafeInteger(page.totalCharacters) || page.totalCharacters < 0 || !Number.isSafeInteger(page.totalBytes) || page.totalBytes < 0 || page.offset > page.totalCharacters) throw new Error('完整正文分页大小无效。');
            if (totalCharacters !== null && (page.totalCharacters !== totalCharacters || page.totalBytes !== totalBytes)) throw new Error('完整正文在分页期间发生变化。');
            totalCharacters ??= page.totalCharacters;
            totalBytes ??= page.totalBytes;
            text += page.text;
            redacted ||= page.redacted;
            if (page.nextOffset === null) break;
            if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset || page.nextOffset > page.totalCharacters) throw new Error('完整正文分页位置无效。');
            offset = page.nextOffset;
          }
          if (generationChanged) {
            retryAttempt = 0;
            continue;
          }
          if (!redacted) {
            const assembledCharacters = Array.from(text).length;
            const assembledBytes = new TextEncoder().encode(text).byteLength;
            if (assembledCharacters !== totalCharacters || assembledBytes !== totalBytes) throw new Error('完整正文分页结果不完整。');
          }
          if (disposed) return;
          if (generation !== connectionToken) {
            retryAttempt = 0;
            continue;
          }
          const latest = state.snapshot;
          if (!latest?.snapshotV2 || latest.snapshotV2.structureGeneration !== structureGeneration) {
            retryAttempt = 0;
            continue;
          }
          const latestItem = latest.items.find((item) => item.payload.v2ContentHandle === handle && item.payload.v2ContentKind === contentItem.payload.v2ContentKind);
          if (!latestItem || latestItem.payload.v2ContentTruncated !== true || latestItem.payload.v2ContentCompleteHandle === handle) return;
          dispatch({ type: 'v2_content_loaded', conversationId: options.conversationId, handle, text, redacted });
          return;
        } catch {
          if (disposed) return;
          const latestItem = state.snapshot?.items.find((item) => item.payload.v2ContentHandle === handle && (item.payload.v2ContentKind === 'model_history' || item.payload.v2ContentKind === 'process_detail'));
          if (!latestItem || latestItem.payload.v2ContentTruncated !== true || latestItem.payload.v2ContentCompleteHandle === handle) return;
          retryAttempt += 1;
          await waitForCompleteContentRetry(retryAttempt);
        }
      }
    })();
    completeContentLoads.set(handle, request);
    void request.then(
      () => {
        if (completeContentLoads.get(handle) === request) completeContentLoads.delete(handle);
      },
      () => {
        if (completeContentLoads.get(handle) === request) completeContentLoads.delete(handle);
      },
    );
    return request;
  }

  /** 在瞬时读取失败后等待可被连接换代提前唤醒的重试窗口。 */
  function waitForCompleteContentRetry(attempt: number): Promise<void> {
    const delayMs = reconnectDelayMs(attempt);
    if (options.reconnectDelay) return options.reconnectDelay(delayMs);
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (): void => {
        if (timer) clearTimeout(timer);
        timer = null;
        completeContentRetryWaiters.delete(finish);
        resolve();
      };
      timer = setTimeout(finish, delayMs);
      completeContentRetryWaiters.add(finish);
    });
  }

  async function loadEarlierHistoryV2(): Promise<void> {
    const load = options.client.loadNativeConversationModelHistoryV2;
    const current = state.snapshot;
    const generation = connectionToken;
    const history = current?.v2Paging?.history;
    if (!load || !current?.snapshotV2 || !history || history.loading || !history.hasMore || !history.nextCursor) return;
    dispatchV2Snapshot(
      updateConversationV2Paging(current, (paging) => ({
        ...paging,
        history: { ...paging.history, loading: true, error: null },
      })),
    );
    try {
      const page = await load(options.projectId, options.conversationId, { cursor: history.nextCursor, direction: 'tail', limit: 48, byteLimit: 96 * 1024 });
      if (disposed || generation !== connectionToken) return;
      const latest = state.snapshot;
      if (!latest?.snapshotV2 || !latest.v2Paging) return;
      dispatchV2Snapshot(mergeConversationHistoryV2(latest, page));
    } catch (error) {
      if (disposed || generation !== connectionToken) return;
      const latest = state.snapshot;
      if (latest?.v2Paging) {
        dispatchV2Snapshot(
          updateConversationV2Paging(latest, (paging) => ({
            ...paging,
            history: { ...paging.history, loading: false, error: errorMessage(error) },
          })),
        );
      }
      throw error;
    }
  }

  /** 展开只补齐操作详情，不借过程补读改变主消息列表和当前状态。 */
  async function loadTurnProcessV2(turnIdentity: string, startAtBeginning = false, group?: ConversationProcessGroup): Promise<void> {
    const loadProcess = options.client.loadNativeConversationProcessV2;
    const generation = connectionToken;
    /** 完整目录为深历史提供准确身份，导航与展开不能按别名各自读取。 */
    const turn = await loadTurnReadIdentity(turnIdentity, generation).catch((error: unknown) => {
      // 连接换代或关闭后由当前视图接管，旧身份请求不产生可见错误。
      if (disposed || generation !== connectionToken) return null;
      throw error;
    });
    if (!turn || disposed || generation !== connectionToken) return;
    const current = state.snapshot;
    if (!loadProcess || !current?.snapshotV2 || !current.v2Paging) return;
    // Snapshot V2 的固定首屏只携带最近闭合轮次；更早模型历史仍保留本地 turn id，
    // 服务端过程入口同时接受本地和 Provider 身份，因此旧轮次可以直接按历史身份读取。
    const localTurnId = turn.id;
    const pagingKey = group?.id ?? turnReadPagingKey(current, turn);
    const currentProcessPage = group ? current.v2Paging.processByTurn[group.id] : turnReadPaging(current, turn, 'processByTurn');
    /** 失败和中断需要优先看到末尾错误上下文；只有正常完成态切换为从头阅读。 */
    const preferredDirection = startAtBeginning || turn?.status === 'completed' ? 'forward' : 'tail';
    /** 已存在的连续范围沿原方向续读；首次完成态直接从最早一页开始。 */
    const direction = currentProcessPage?.direction ?? preferredDirection;
    if (currentProcessPage?.loading) return;
    if (currentProcessPage?.loaded && !currentProcessPage.hasMore) return;
    /** 每次真正发起读取都换代，丢弃已失效的旧请求结果。 */
    const loadRevision = (turnDetailLoadRevisions.get(pagingKey) ?? 0) + 1;
    turnDetailLoadRevisions.set(pagingKey, loadRevision);
    dispatchV2Snapshot(
      updateConversationV2Paging(current, (paging) => ({
        ...paging,
        processByTurn: {
          ...paging.processByTurn,
          [pagingKey]: {
            direction,
            nextCursor: currentProcessPage?.nextCursor ?? null,
            hasMore: currentProcessPage?.hasMore ?? true,
            loading: true,
            loaded: currentProcessPage?.loaded ?? false,
            error: null,
          },
        },
      })),
    );
    /** 完成轮次一次交付所选分组的完整预览，活动、失败及中断轮次继续逐页读取。 */
    const completeBeforeDisplay = turn.status === 'completed' || startAtBeginning;
    /** 有界预览先留在本次读取中，不逐页改写用户看到的操作数量。 */
    const processPages: NativeConversationSnapshotV2Page<NativeConversationProcessV2Item>[] = [];
    /** 游标沿同一冻结范围推进，重复或缺失游标不能触发无限读取。 */
    const seenCursors = new Set<string | null>();
    /** 已读页面继续复用，只补齐尚未取得的范围。 */
    let cursor = currentProcessPage?.nextCursor ?? null;
    /** 失败保留原先的完整画面和已读游标，不展示本次尚未齐全的数量。 */
    let processError: unknown = null;
    try {
      do {
        if (seenCursors.has(cursor)) throw new Error('处理过程分页没有推进，请重新读取。');
        seenCursors.add(cursor);
        /** 每次请求仍只读取短预览，完整工具输出由展开单项时的独立入口负责。 */
        const page = await loadProcess(options.projectId, options.conversationId, localTurnId, {
          ...(group ? { afterEntryId: group.afterEntryId, ...(group.beforeEntryId ? { beforeEntryId: group.beforeEntryId } : {}) } : {}),
          ...(cursor ? { cursor } : {}),
          direction,
          limit: 48,
          byteLimit: 96 * 1024,
        });
        if (disposed || generation !== connectionToken || turnDetailLoadRevisions.get(pagingKey) !== loadRevision) return;
        processPages.push(page);
        if (!completeBeforeDisplay || !page.hasMore) break;
        if (!page.nextCursor) throw new Error('处理过程分页缺少后续位置，请重新读取。');
        cursor = page.nextCursor;
      } while (completeBeforeDisplay);
    } catch (error: unknown) {
      processError = error;
    }

    if (disposed || generation !== connectionToken || turnDetailLoadRevisions.get(pagingKey) !== loadRevision) return;
    const latest = state.snapshot;
    if (!latest?.snapshotV2 || !latest.v2Paging) return;
    let next = latest;
    /** 同一次读取只提交一个最终投影，期间到达的实时消息及资源保留在最新快照中。 */
    try {
      if (!processError) for (const page of processPages) next = mergeConversationProcessV2(next, pagingKey, page);
    } catch (error: unknown) {
      /** 页面身份无效时整批放弃，错误状态也必须结束读取提示。 */
      next = latest;
      processError = error;
    }
    if (processError) {
      next = updateConversationV2Paging(next, (paging) => ({
        ...paging,
        processByTurn: {
          ...paging.processByTurn,
          [pagingKey]: {
            direction,
            nextCursor: currentProcessPage?.nextCursor ?? null,
            hasMore: currentProcessPage?.hasMore ?? true,
            loading: false,
            loaded: currentProcessPage?.loaded ?? false,
            error: errorMessage(processError),
          },
        },
      }));
    }
    try {
      await commitV2Snapshot(canonicalizeTurnReadPaging(next, turn), generation);
    } catch (error: unknown) {
      // 等待位置接管期间的连接换代由当前视图接管，不报告旧过程请求的内部取消。
      if (disposed || generation !== connectionToken) return;
      throw error;
    }
    if (processError) throw processError;
  }

  async function loadTurnArtifactsV2(turnIdentity: string, refreshResources = false, recoverEntryIds?: readonly string[]): Promise<void> {
    const current = state.snapshot;
    if (!current?.snapshotV2 || !current.v2Paging) return;
    const generation = connectionToken;
    const turn = current.turns.find((candidate) => candidate.id === turnIdentity || candidate.providerTurnId === turnIdentity);
    // 资源页属于整个会话，不依赖首屏保留的 recentClosedTurns。深历史正文已经分页
    // 进入 items 后，其 turn 可能不在有界 turns 列表中；此时仍须读取并挂接资源。
    // 只有 change set 读取需要完整 turn DTO。
    const pagingKey = turn?.providerTurnId ?? turn?.id ?? turnIdentity;
    const currentChange = current.v2Paging.changeSetsByTurn[pagingKey];
    const resources = current.v2Paging.resources;
    if (currentChange?.loading) return;
    const v2Turn = turn ? [...current.snapshotV2.recentClosedTurns, ...(current.snapshotV2.activeTurn ? [current.snapshotV2.activeTurn] : [])].find((candidate) => candidate.id === turn.id) : undefined;
    const shouldLoadResources = Boolean(!resources.loading && options.client.loadNativeConversationResourcesV2 && (refreshResources || !resources.loaded || resources.hasMore));
    // 摘要只说明有变更，不能被当作已经加载全文；点击审阅时也允许按实时轮次重试。
    const knownChangeSet = state.changeSetsByProviderId[pagingKey];
    const shouldLoadChange = Boolean((v2Turn?.changeSetAvailable || knownChangeSet) && options.client.loadTurnChangeSet && (!knownChangeSet || knownChangeSet.contentProjection === 'summary'));
    if (!shouldLoadResources && !shouldLoadChange) {
      if (resources.loading) return;
      const merged = await attachV2ResourcesToSnapshot(current, resources.items, Object.values(state.items));
      if (!disposed && generation === connectionToken && merged !== current) dispatchV2Snapshot(merged);
      return;
    }
    dispatchV2Snapshot(
      updateConversationV2Paging(current, (paging) => ({
        ...paging,
        resources: shouldLoadResources ? { ...paging.resources, loading: true, error: null } : paging.resources,
        changeSetsByTurn:
          shouldLoadChange || currentChange
            ? {
                ...paging.changeSetsByTurn,
                [pagingKey]: shouldLoadChange
                  ? {
                      loading: true,
                      loaded: currentChange?.loaded ?? false,
                      error: null,
                      summary: currentChange?.summary ?? null,
                      files: currentChange?.files ?? [],
                      nextCursor: currentChange?.nextCursor ?? null,
                      hasMore: currentChange?.hasMore ?? true,
                    }
                  : currentChange!,
              }
            : paging.changeSetsByTurn,
      })),
    );
    const loads: Promise<void>[] = [];
    if (shouldLoadResources) {
      loads.push(
        (async () => {
          const request = new AbortController();
          resourceRequests.add(request);
          try {
            let items = resources.items;
            /** 资源页读完之后仍可能新增图片，明确补读必须从首页核对。 */
            let cursor = refreshResources ? null : resources.nextCursor;
            let hasMore = refreshResources || !resources.loaded || resources.hasMore;
            const seenCursors = new Set<string>();
            while (hasMore) {
              if (cursor && seenCursors.has(cursor)) throw new Error('会话资源分页游标没有推进。');
              if (cursor) seenCursors.add(cursor);
              if (disposed || generation !== connectionToken) return;
              const page = await options.client.loadNativeConversationResourcesV2!(options.projectId, options.conversationId, {
                ...(cursor ? { cursor } : { recoverEntryIds }),
                limit: 32,
                byteLimit: 64 * 1024,
                signal: request.signal,
              });
              if (page.conversationId !== options.conversationId || page.schemaVersion !== 2 || page.structureGeneration !== current.snapshotV2!.structureGeneration || page.kind !== 'resources')
                throw new Error('会话资源分页响应的身份或结构代次无效。');
              items = dedupeById([...items, ...page.items]);
              cursor = page.nextCursor;
              hasMore = page.hasMore;
              if (hasMore && !cursor) throw new Error('会话资源分页缺少下一页游标。');
              if (disposed || generation !== connectionToken) return;
            }
            let latest = state.snapshot;
            if (!latest?.snapshotV2 || !latest.v2Paging) return;
            let merged = await attachV2ResourcesToSnapshot(latest, items, Object.values(state.items));
            if (disposed || generation !== connectionToken) return;
            // 等待资源挂接期间变更集可能已先写回，须基于最新快照重放一次。
            if (state.snapshot !== latest) {
              latest = state.snapshot;
              if (!latest?.snapshotV2 || !latest.v2Paging) return;
              merged = await attachV2ResourcesToSnapshot(latest, items, Object.values(state.items));
              if (disposed || generation !== connectionToken) return;
            }
            dispatchV2Snapshot(
              updateConversationV2Paging(merged, (paging) => ({
                ...paging,
                resources: { nextCursor: cursor, hasMore, loading: false, loaded: true, error: null, items },
              })),
            );
          } catch (error) {
            if (disposed || generation !== connectionToken || request.signal.aborted) return;
            const latest = state.snapshot;
            if (latest?.v2Paging) {
              dispatchV2Snapshot(
                updateConversationV2Paging(latest, (paging) => ({
                  ...paging,
                  resources: { ...paging.resources, loading: false, error: errorMessage(error) },
                })),
              );
            }
            throw error;
          } finally {
            resourceRequests.delete(request);
          }
        })(),
      );
    }
    if (shouldLoadChange) {
      loads.push(
        (async () => {
          try {
            const changeSet = await options.client.loadTurnChangeSet!(options.projectId, options.conversationId, turn?.id ?? pagingKey);
            if (disposed || generation !== connectionToken) return;
            const latest = state.snapshot;
            if (!latest?.snapshotV2 || !latest.v2Paging) return;
            dispatchV2Snapshot(
              updateConversationV2Paging({ ...latest, changeSets: dedupeById([...(latest.changeSets ?? []), changeSet]) }, (paging) => {
                const page = paging.changeSetsByTurn[pagingKey];
                return {
                  ...paging,
                  changeSetsByTurn: {
                    ...paging.changeSetsByTurn,
                    [pagingKey]: {
                      loading: false,
                      loaded: true,
                      error: null,
                      summary: page?.summary ?? null,
                      files: page?.files ?? [],
                      nextCursor: null,
                      hasMore: false,
                    },
                  },
                };
              }),
            );
          } catch (error) {
            const latest = state.snapshot;
            if (latest?.v2Paging) {
              dispatchV2Snapshot(
                updateConversationV2Paging(latest, (paging) => ({
                  ...paging,
                  changeSetsByTurn: {
                    ...paging.changeSetsByTurn,
                    [pagingKey]: {
                      ...(paging.changeSetsByTurn[pagingKey] ?? { loaded: false, summary: null, files: [], nextCursor: null, hasMore: true }),
                      loading: false,
                      error: errorMessage(error),
                    },
                  },
                })),
              );
            }
            throw error;
          }
        })(),
      );
    }
    const settled = await Promise.allSettled(loads);
    const failed = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failed) throw failed.reason;
  }

  async function loadConversationResourcesV2(recoverEntryIds?: readonly string[]): Promise<void> {
    // 资源页属于整个会话。传入不存在的轮次身份可复用同一套分页、并发保护和
    // 资源挂接逻辑，同时不会触发任何轮次 change set 读取。
    await loadTurnArtifactsV2('__conversation_resources__', true, recoverEntryIds);
  }

  /** 网络恢复或重新查看窗口时立即续接读取；不重发任何业务操作。 */
  const restoreConnection = (): void => {
    const failure = state.error;
    if (
      !disposed &&
      needsConnectionRecovery() &&
      state.transportState !== 'ready' &&
      !failure?.recoveryRequired &&
      failure?.retryable !== false &&
      !(failure?.status !== undefined && failure.status >= 400 && failure.status < 500 && ![408, 429].includes(failure.status))
    )
      void ensureRealtimeConnection().catch(() => undefined);
  };
  globalThis.addEventListener?.('online', restoreConnection);
  globalThis.addEventListener?.('focus', restoreConnection);

  const controller: SessionController = {
    start() {
      if (state.transportState === 'ready') return Promise.resolve();
      if (!startPromise) {
        cancelReconnectLoop();
        // 与真实读取并行；任何权威内容或本地消息先到达，都禁止缓存再占位。
        if (!state.snapshot && state.itemOrder.length === 0 && typeof window !== 'undefined') {
          void window.zeus
            ?.loadSessionViewCache?.({ projectId: options.projectId, conversationId: options.conversationId })
            .then((value) => {
              if (disposed || state.snapshot || state.itemOrder.length > 0 || state.transportState === 'ready') return;
              const cached = restoreSessionViewCache(value, options);
              if (!cached?.snapshot) return;
              /** 首帧同时恢复只读运行摘要，不恢复缓存中的队列或交互权限。 */
              state = {
                ...state,
                snapshot: cached.snapshot,
                items: cached.items,
                itemOrder: cached.itemOrder,
                transcriptRevision: state.transcriptRevision + 1,
                conversationState: cached.conversationState,
                activeTurnId: cached.activeTurnId,
                startedTurnId: cached.startedTurnId,
                currentReasoningItem: cached.currentReasoningItem,
                terminalTurnIds: cached.terminalTurnIds,
              };
              for (const listener of listeners) listener();
            })
            .catch(() => undefined);
        }
        const attempt = hydrate(false);
        const tracked = attempt.finally(() => {
          if (startPromise === tracked) startPromise = null;
        });
        startPromise = tracked;
      }
      return startPromise;
    },
    /** 历史页可刷新已读事实；活动会话优先保留已有事件水位。 */
    refreshAfterReveal(readLive) {
      if (disposed || hydrationPromise || reconnectLoopPromise || realtimeSubscribed) return;
      if (state.transportState !== 'ready') {
        restoreConnection();
        return;
      }
      void hydrate(false, readLive && options.realtimePolicy === 'lazy' ? 'required' : 'auto').catch(() => undefined);
    },
    reconnect() {
      for (const request of resourceRequests) request.abort();
      cancelReconnectLoop();
      dispatch({ type: 'transport_changed', transportState: 'reconnecting', reconnectAttempt: 1 });
      return hydrate(true, state.snapshot ? 'required' : 'auto');
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      globalThis.removeEventListener?.('online', restoreConnection);
      globalThis.removeEventListener?.('focus', restoreConnection);
      for (const resolve of sendAcceptanceResolvers.values()) resolve();
      sendAcceptanceResolvers.clear();
      for (const request of resourceRequests) request.abort();
      finishPendingSendReconcileWait?.();
      for (const context of transcriptHydrations) context.controller.abort(new DOMException('会话已关闭。', 'AbortError'));
      placementActions.length = 0;
      placementBufferBytes = 0;
      placementRecovery = null;
      placementRecoveryGeneration += 1;
      if (renderDeltaTimer) clearTimeout(renderDeltaTimer);
      renderDeltaTimer = null;
      clearPendingRenderDeltas();
      clearPendingSyncGapEvents();
      if (targetedHydrationBuffer) {
        targetedHydrationBuffer.events.length = 0;
        targetedHydrationBuffer.bytes = 0;
      }
      targetedHydrationBuffer = null;
      syncGapRecoveryPromise = null;
      for (const finish of [...completeContentRetryWaiters]) finish();
      completeContentLoads.clear();
      toolResultPageLoads.clear();
      navigationTurnLoads.clear();
      turnHistoryPageLoads.clear();
      navigationTurnIdentities.clear();
      navigationLoad = null;
      cancelPendingRequestRefreshRetry();
      requestsAwaitingDetails.clear();
      cancelReconnectLoop();
      connectionToken += 1;
      socketLifecycle?.markInactive();
      socketLifecycle = null;
      socket?.close();
      socket = null;
      realtimeSubscribed = false;
      realtimeConnectionPromise = null;
      listeners.clear();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    getDiagnostics: () => ({
      syncProjectionSuspended,
      lastAppliedSyncEventSequence,
      pendingSyncGapEntries: pendingSyncGapEvents.size,
      pendingSyncGapBytes,
      pendingRenderDeltaEntries: pendingRenderDeltas.size,
      pendingRenderDeltaBytes: pendingRenderBytes,
      hydrationBufferEntries: targetedHydrationBuffer?.events.length ?? 0,
      hydrationBufferBytes: targetedHydrationBuffer?.bytes ?? 0,
      realtimeBufferWatermarks: Object.fromEntries([...realtimeBufferWatermarks].map(([kind, value]) => [kind, { entries: value.entries, bytes: value.bytes }])),
    }),
    setDraft(draft) {
      dispatch({ type: 'draft_changed', draft });
      persistDraft();
    },
    setAttachments(attachments) {
      dispatch({ type: 'attachments_changed', attachments: [...attachments] });
      persistDraft();
    },
    setBrowserSubmission(browserSubmission) {
      if (browserSubmission && !sameBrowserSubmission(state.browserSubmission, browserSubmission) && browserSubmissionUsesReservedComments(browserSubmission)) {
        throw new Error('These browser comments already belong to a pending or delivered message.');
      }
      dispatch({
        type: 'browser_submission_changed',
        browserSubmission: browserSubmission ? structuredClone(browserSubmission) : null,
      });
      persistDraft();
    },
    removeBrowserComments(commentIds) {
      /** 会话中未引用这些评论时无需写入草稿。 */
      const submission = state.browserSubmission;
      if (!submission || !submission.commentIds.some((id) => commentIds.includes(id))) return;
      /** 保留其余网页评论与仍被引用的截图。 */
      const comments = submission.comments.filter((comment) => !commentIds.includes(comment.id));
      dispatch({
        type: 'browser_submission_changed',
        browserSubmission: comments.length
          ? {
              ...submission,
              comments,
              commentIds: comments.map((comment) => comment.id),
              content: serializeBrowserComments(comments),
              attachments: submission.attachments.filter((attachment) => comments.some((comment) => comment.screenshotPath === attachment.localPath)),
            }
          : null,
      });
      persistDraft();
    },
    stageBrowserComments(prepared) {
      /** 已进入待发送或已发送消息的评论无需重复加入草稿。 */
      if (browserSubmissionUsesReservedComments(prepared)) return;
      dispatch({ type: 'browser_submission_changed', browserSubmission: mergeBrowserSubmissions(state.browserSubmission, structuredClone(prepared)) });
      persistDraft();
    },
    setContextDraft(contextDraft) {
      dispatch({ type: 'context_draft_changed', contextDraft: structuredClone(contextDraft) });
      persistDraft();
    },
    setPermissionMode(permissionMode) {
      if (state.conversationState !== 'native_idle' || state.transportState !== 'ready') return Promise.reject(new Error('Conversation permission mode can change only while the conversation is idle.'));
      return runOperation(
        `permission-mode:${permissionMode}`,
        async () => {
          await options.client.updateNativePermissionMode(options.projectId, options.conversationId, permissionMode);
          return loadConversationForHydration();
        },
        (snapshot) => applyAuthoritativeSnapshot(snapshot),
      );
    },
    setCollaborationMode(collaborationMode) {
      return runOperation(
        `collaboration-mode:${collaborationMode}`,
        async () => {
          await options.client.updateNativeCollaborationMode(options.projectId, options.conversationId, collaborationMode);
          return loadConversationForHydration();
        },
        (snapshot) => applyAuthoritativeSnapshot(snapshot),
      );
    },
    setNextTurnSettings(settings) {
      const revision = ++nextTurnSettingsRevision;
      // 同一会话的快速连续选择必须按用户操作顺序落盘，避免较慢的旧请求最后返回并覆盖新选择。
      const previous = nextTurnSettingsWrite;
      const write = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(() => options.client.updateNativeNextTurnSettings(options.projectId, options.conversationId, settings));
      nextTurnSettingsWrite = write;
      return write.then((updated) => {
        if (!disposed && revision === nextTurnSettingsRevision) dispatch({ type: 'next_turn_settings_changed', settings: updated });
        return updated;
      });
    },
    /** 接收一次发送意图；内部确认未完成时保存到已有队列并自动接续。 */
    send(delivery, expectedTurnId, settings, message) {
      const normalizedExpectedTurnId = expectedTurnId || undefined;
      const requestedCollaborationMode = settings?.collaborationMode ?? state.snapshot?.collaborationMode ?? 'default';
      if (activeOperation) return rejectSend(new Error(`Session operation already in progress: ${activeOperation.key}`));
      const draft = message ? message.content : state.draft;
      const composerAttachments = message ? [] : [...state.attachments];
      const browserSubmission = !message && state.browserSubmission ? structuredClone(state.browserSubmission) : null;
      const contextDraft = structuredClone(message ? message.conversationContext : state.contextDraft);
      if (!draft.trim() && composerAttachments.length === 0 && !browserSubmission && !hasConversationContext(contextDraft)) {
        return rejectSend(new Error('请输入消息，或添加附件、评论后再发送。'));
      }
      const attachments = mergeAttachments(composerAttachments, browserSubmission?.attachments ?? []);
      const appliedSettings = delivery === 'queue' ? settings : undefined;
      /** 结构化评论才使用说明文字；纯附件消息保持空正文，由附件摘要承担展示。 */
      const contextDisplayText = contextDraft.codeComments.length ? '代码评论' : contextDraft.responseAnnotations.length ? '回答评论' : '';
      /** 展示正文只从真实输入来源派生，不能给纯附件消息伪造评论文案。 */
      const displayText = appliedSettings?.displayText?.trim() || draft.trim() || (browserSubmission ? `Browser comments (${browserSubmission.commentIds.length})` : '') || contextDisplayText;
      const content = [appliedSettings?.promptText?.trim() ?? draft.trim(), browserSubmission?.content.trim(), serializeConversationContext(contextDraft)].filter(Boolean).join('\n\n');
      const fingerprint = sendFingerprint({
        content,
        displayText,
        attachments,
        ...(browserSubmission?.comments.length ? { browserComments: browserSubmission.comments } : {}),
        ...(hasConversationContext(contextDraft) ? { conversationContext: contextDraft } : {}),
        delivery,
        ...(normalizedExpectedTurnId ? { expectedTurnId: normalizedExpectedTurnId } : {}),
        ...(appliedSettings?.model ? { model: appliedSettings.model } : {}),
        ...(appliedSettings?.agentKind ? { agentKind: appliedSettings.agentKind } : {}),
        ...(appliedSettings?.effort ? { effort: appliedSettings.effort } : {}),
        ...(appliedSettings?.contextCapacityTokens !== undefined ? { contextCapacityTokens: appliedSettings.contextCapacityTokens } : {}),
        ...(appliedSettings && Object.prototype.hasOwnProperty.call(appliedSettings, 'serviceTier') ? { serviceTier: appliedSettings.serviceTier } : {}),
        ...(appliedSettings ? { permissionMode: appliedSettings.permissionMode } : {}),
        collaborationMode: requestedCollaborationMode,
        ...(appliedSettings?.pluginReferences?.length ? { pluginReferences: appliedSettings.pluginReferences } : {}),
        ...(appliedSettings?.expertMentions?.length ? { expertMentions: appliedSettings.expertMentions } : {}),
        ...(appliedSettings?.skillReferences?.length ? { skillReferences: appliedSettings.skillReferences } : {}),
        ...(appliedSettings?.computerUseRequested ? { computerUseRequested: true } : {}),
      });
      if (browserSubmissionUsesReservedComments(browserSubmission)) {
        return rejectSend(new Error('这些浏览器评论已属于待确认或已送达的消息。'));
      }
      /** 每次发送创建独立身份；只有该消息自己的“重试”入口才复用原身份。 */
      const envelope: PendingSendEnvelope = {
        fingerprint,
        content,
        displayText,
        draft,
        attachments,
        composerAttachments,
        browserSubmission,
        contextDraft,
        delivery,
        // 直接发送的选区不属于输入框，接纳、重连和重试均保留原草稿。
        ...(message ? { composerConsumed: true } : {}),
        ...(normalizedExpectedTurnId ? { expectedTurnId: normalizedExpectedTurnId } : {}),
        ...(appliedSettings?.model ? { model: appliedSettings.model } : {}),
        ...(appliedSettings?.agentKind ? { agentKind: appliedSettings.agentKind } : {}),
        ...(appliedSettings?.effort ? { effort: appliedSettings.effort } : {}),
        ...(appliedSettings?.contextCapacityTokens !== undefined ? { contextCapacityTokens: appliedSettings.contextCapacityTokens } : {}),
        ...(appliedSettings && Object.prototype.hasOwnProperty.call(appliedSettings, 'serviceTier') ? { serviceTier: appliedSettings.serviceTier } : {}),
        ...(appliedSettings ? { permissionMode: appliedSettings.permissionMode } : {}),
        collaborationMode: requestedCollaborationMode,
        ...(appliedSettings?.pluginReferences?.length ? { pluginReferences: appliedSettings.pluginReferences } : {}),
        ...(appliedSettings?.expertMentions?.length ? { expertMentions: appliedSettings.expertMentions } : {}),
        ...(appliedSettings?.skillReferences?.length ? { skillReferences: appliedSettings.skillReferences } : {}),
        ...(appliedSettings?.computerUseRequested ? { computerUseRequested: true } : {}),
        idempotencyKey: createId(),
        clientUserMessageId: createId(),
        startedAt: new Date().toISOString(),
      };
      return sendOrDeferEnvelope(envelope);
    },
    async answerAsyncQuestion(item, answers, asNewMessage = false, answerAttachments = {}) {
      const questions = asyncMessageQuestions(item.payload);
      const validation = validateCanonicalRequestUserInputAnswers({ questions }, answers);
      if (validation || !questions.length || !Object.keys(answers).length) throw new Error(validation ?? '请完整回答原问题。');
      const providerItemId = item.providerItemId ?? item.itemId;
      const providerTurnId = item.turnId;
      /** 沿用普通消息附件链路，分组仅保存位置，不复制附件或创建第二次发送。 */
      const attachments = Object.values(answerAttachments).flat();
      let attachmentOffset = 0;
      const answerAttachmentIndices = Object.fromEntries(
        Object.entries(answerAttachments)
          .filter(([, entries]) => entries.length > 0)
          .map(([id, entries]) => [id, entries.map(() => attachmentOffset++)]),
      );
      const questionAnswer: AsyncQuestionAnswer = { providerItemId, providerTurnId, answers, ...(attachments.length ? { answerAttachmentIndices } : {}), ...(asNewMessage ? { asNewMessage: true } : {}) };
      /** 实时队列和历史账本都保存上一份回答；明确终态后才允许创建新尝试。 */
      const previousSubmissions =
        state.queue?.submissions.filter(
          (candidate) => candidate.questionAnswer?.providerItemId === providerItemId && candidate.questionAnswer.providerTurnId === providerTurnId && Boolean(candidate.questionAnswer.asNewMessage) === asNewMessage,
        ) ?? [];
      /** 队列可能保留旧失败审计，已有在途尝试不能借用旧失败生成另一份答案。 */
      const previousSubmission = previousSubmissions.find((candidate) => !['failed', 'cancelled', 'deleted'].includes(candidate.status)) ?? previousSubmissions.at(-1);
      /** 原题账本在删除回执和重启后仍携带同一个持久身份。 */
      const previousResponse = item.payload.questionResponse as AsyncQuestionResponse | undefined;
      /** 同轮次模式互不借用发送身份，未知送达不能通过重答绕过。 */
      const retryOf =
        previousSubmission && ['failed', 'cancelled', 'deleted'].includes(previousSubmission.status)
          ? previousSubmission.id
          : previousResponse && ['failed', 'cancelled', 'deleted'].includes(previousResponse.status) && Boolean(previousResponse.answer.asNewMessage) === asNewMessage
            ? previousResponse.submissionId
            : undefined;
      /** 同一次尝试跨点击和重启保持身份，上一份明确结束后使用新的稳定身份。 */
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([options.conversationId, providerTurnId, providerItemId, asNewMessage, ...(retryOf ? [retryOf] : [])])));
      let identity = `question:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
      const content = formatAsyncQuestionAnswer(questions, answers, answerAttachments);
      const delivery = asNewMessage ? ('queue' as const) : ('steer_now' as const);
      const fingerprint = JSON.stringify({ questionAnswer, content, delivery, attachments });
      /** 同一内容重试原消息；明确失败后修改答案会创建新身份，不要求先清理旧失败消息。 */
      const trackedAnswer = recoverableSend(identity);
      if (trackedAnswer?.fingerprint === fingerprint) {
        return retryPendingSend(identity, 'continue');
      }
      if (trackedAnswer?.deliveryState === 'failed') identity = `question:${createId()}`;
      else if (trackedAnswer) throw new Error('该问题的回答正在提交或已经被接收，本次未重复发送。');
      if (activeOperation) await activeOperation.promise;
      /** 同一问题已经排队时复用原发送意图，不重复加入答案。 */
      const queuedAnswer = deferredSends.find((entry) => entry.clientUserMessageId === identity);
      if (queuedAnswer) {
        if (queuedAnswer.fingerprint !== fingerprint) throw new Error('该问题的回答已经提交，本次未重复发送。请通过普通消息补充。');
        return;
      }
      /** 原轮次身份随答案一起保存，等待期间结束也不能擅自改为新消息。 */
      const envelope: PendingSendEnvelope = {
        fingerprint,
        content,
        displayText: content,
        draft: content,
        attachments,
        composerAttachments: [],
        browserSubmission: null,
        contextDraft: structuredClone(emptyConversationContextDraft),
        delivery,
        ...(asNewMessage ? {} : { expectedTurnId: providerTurnId }),
        questionAnswer,
        collaborationMode: state.snapshot?.collaborationMode ?? 'default',
        idempotencyKey: identity,
        clientUserMessageId: identity,
        startedAt: new Date().toISOString(),
      };
      return sendOrDeferEnvelope(envelope);
    },
    retryPendingSend,
    /** 用户点击重试后，沿用已有耐久发送链路继续最新失败请求。 */
    async retryFailedTurn(providerTurnId) {
      /** 历史浏览按需订阅实时事件，续接前先接入，保留后续回复与重连进度。 */
      await ensureRealtimeConnection();
      /** 先取得权威终态；旧失败卡片不能在其他轮次运行时重新派发。 */
      await applyAuthoritativeSnapshot(await loadConversationForHydration());
      /** 只续跑最新的明确失败，不自动重放未知送达或已完成的请求。 */
      const turn = state.snapshot?.turns.toSorted((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)).at(-1);
      if (turn?.providerTurnId !== providerTurnId || turn.status !== 'failed') throw new Error('该轮次已改变，请检查当前会话后重试。');
      if (activeOperation || sendOperations.size > 0 || deferredSends.length || state.queue?.submissions.some((submission) => ['queued', 'paused', 'dispatching', 'active'].includes(submission.status)))
        throw new Error('请先处理尚未确认的消息。');
      /** 同一失败轮次的重复点击和重启复用发送身份。 */
      const identity = `connection-retry:${providerTurnId}`;
      // 恢复是系统动作，不创建本地用户气泡，也不消耗正在编辑的草稿。
      return runOperation(
        identity,
        () =>
          options.client.sendNativeMessage(options.projectId, options.conversationId, {
            retryOfTurnId: providerTurnId,
            content: '',
            attachments: [],
            delivery: 'queue',
            collaborationMode: 'default',
            idempotencyKey: identity,
            clientUserMessageId: identity,
          }),
        async (acceptance) => {
          if (acceptance.queue) await applyAuthoritativeQueue(acceptance.queue);
          await applyAuthoritativeSnapshot(await loadConversationForHydration());
        },
      );
    },
    cancelPendingSend,
    editQueuedSubmission(id, content, attachments, localOnly) {
      return enqueueQueueMutation([id], localOnly ? new Set([id]) : undefined, async ([submissionId]) => {
        const queue = await options.client.editNativeQueuedSubmission(options.projectId, options.conversationId, submissionId!, content, attachments);
        await applyAuthoritativeQueue(queue, submissionId);
        return queue;
      });
    },
    retryQueuedSubmission(submissionId, rerouteSettings, intent = 'continue') {
      return runOperation(
        `queue:${intent === 'check' ? 'check' : 'retry'}:${submissionId}`,
        async () => {
          /** 旧消息的核对和重试是两个动作，只有明确点击重试才允许重新提交。 */
          if (intent === 'check') {
            const queue = await options.client.recoverNativeQueue(options.projectId, options.conversationId, 'check');
            await applyAuthoritativeQueue(queue);
            return queue;
          }
          const recoveredStatus = state.queue?.recoveredSubmissions?.find((entry) => entry.id === submissionId)?.status;
          const deliveryUnknown = state.queue?.submissions.some((entry) => entry.id === submissionId && entry.pausedReason === 'outcome_unknown');
          const queue = recoveredStatus === 'failed' && state.queue ? state.queue : await options.client.recoverNativeQueue(options.projectId, options.conversationId, 'check');
          await applyAuthoritativeQueue(queue);
          if (deliveryUnknown || recoveredStatus === 'unconfirmed' || recoveredStatus === 'completed') return queue;
          /** 仅核对当前被点击的提交，不能借重试恢复其他失败消息。 */
          const submission = queue.submissions.find((entry) => entry.id === submissionId);
          // 核对尚无结论时保留原气泡及恢复入口，不把同一状态再次抛成操作失败，更不能自动重发。
          if (submission?.pausedReason === 'outcome_unknown') return queue;
          if (recoveredStatus !== 'failed' && (!submission || submission.providerTurnId || !['paused', 'failed'].includes(submission.status))) {
            await applyAuthoritativeSnapshot(await loadConversationForHydration());
            return state.queue ?? queue;
          }
          // 服务端在同一事务内再次核对未发送证据和队首身份，防止检查后的竞态。
          /** 写前失败的普通提交按当前输入框模型改路由重建，避免切模型后重试仍沿用失效快照。 */
          const shouldReroute = Boolean(recoveredStatus !== 'failed' && submission && !submission.internalOperation && submission.pausedReason !== 'recovered_unsent' && rerouteSettings?.model.trim());
          /** 老版本在冻结模型前失败的首发，仍能用已明确选择的模型取回原提交。 */
          const reroute = () => options.client.rerouteNativeQueuedSubmission(options.projectId, options.conversationId, submissionId, pickRerouteSettings(rerouteSettings!));
          const replacementQueue = shouldReroute
            ? await reroute()
            : await options.client.retryNativeQueuedSubmission(options.projectId, options.conversationId, submissionId).catch((error: unknown) => {
                if (
                  (recoveredStatus === 'failed' || (submission?.pausedReason === 'recovered_unsent' && !submission.internalOperation)) &&
                  rerouteSettings?.model.trim() &&
                  toSessionError(error, false).code === 'ZEUS_NATIVE_SUBMISSION_REROUTE_REQUIRED'
                )
                  return reroute();
                throw error;
              });
          await applyAuthoritativeQueue(replacementQueue, submissionId);
          return replacementQueue;
        },
        () => undefined,
      );
    },
    rerouteQueuedSubmission(submissionId, settings) {
      const normalized = pickRerouteSettings(settings);
      return runOperation(
        `queue:reroute:${submissionId}:${JSON.stringify(normalized)}`,
        () => options.client.rerouteNativeQueuedSubmission(options.projectId, options.conversationId, submissionId, normalized),
        (queue) => applyAuthoritativeQueue(queue, submissionId),
      );
    },
    deleteQueuedSubmission(id, localOnly, returnToDraft) {
      return enqueueQueueMutation([id], localOnly ? new Set([id]) : undefined, async (ids) => {
        const submissionId = ids[0]!;
        /** 回执可能晚于队列事件，先捕获原提交，期间用会话操作占用保护输入框。 */
        const remove = async (): Promise<NativeQueueSnapshot> => {
          const submission = state.queue?.submissions.find((candidate) => candidate.id === submissionId) ?? state.queue?.recoveredSubmissions?.find((candidate) => candidate.id === submissionId);
          const previousDraftReturn = state.pendingDraftReturn;
          if (returnToDraft && previousDraftReturn && previousDraftReturn.submission.id !== submissionId) {
            throw Object.assign(new Error('请先确认上一次草稿取回。'), { code: 'ZEUS_CONVERSATION_DRAFT_RETURN_PENDING' });
          }
          const pending = returnToDraft ? (previousDraftReturn ?? failedDraftFromSubmission(submission)) : null;
          if (pending) {
            requireFailedDraftSlot(pending);
            if (!previousDraftReturn) {
              dispatch({ type: 'draft_return_pending', pending });
              persistDraft();
            }
          }
          /** 结果未知保留原输入和同一命令身份，直到取得明确回执。 */
          let queue: NativeQueueSnapshot;
          try {
            queue = await options.client.deleteNativeQueuedSubmission(options.projectId, options.conversationId, submissionId, returnToDraft);
          } catch (error) {
            const failure = toSessionError(error, false);
            /** 只有原删除事务明确拒绝时才清理待取回记录，连接和认证错误无此证据。 */
            if (
              pending &&
              !disposed &&
              ['ZEUS_CONVERSATION_STRUCTURED_SUBMISSION_NOT_DRAFT', 'ZEUS_NATIVE_SUBMISSION_DELIVERY_UNCONFIRMED', 'ZEUS_NATIVE_SUBMISSION_NOT_EDITABLE', 'ZEUS_PLAN_CONTROL_SUBMISSION_IMMUTABLE'].includes(failure.code ?? '')
            ) {
              dispatch({ type: 'draft_return_pending', pending: null });
              persistDraft();
              options.client.forgetNativeDraftReturnCommand?.(submissionId);
            }
            throw error;
          }
          if (disposed) return queue;
          if (pending) {
            restoreFailedInput(pending);
            dispatch({ type: 'draft_return_pending', pending: null });
          }
          const clientUserMessageId = pending?.submission.clientUserMessageId ?? submission?.clientUserMessageId;
          dispatch({ type: 'queued_submission_deleted', submissionId, ...(clientUserMessageId ? { clientUserMessageId } : {}), ...(submission?.questionAnswer ? { questionAnswer: submission.questionAnswer } : {}), queue });
          removeAcceptedDisplay(submissionId, clientUserMessageId);
          persistDraft();
          if (pending) options.client.forgetNativeDraftReturnCommand?.(submissionId);
          return queue;
        };
        return returnToDraft ? runOperation(`queue:return-to-draft:${submissionId}`, remove, () => undefined) : remove();
      });
    },
    reorderQueue(orderedSubmissionIds, localMessageIds) {
      return enqueueQueueMutation(orderedSubmissionIds, localMessageIds, async (resolvedIds) => {
        /** 新到达的成员和隐藏项仍占据服务端队列的原位置。 */
        const current = reorderableQueuedSubmissions(state.queue);
        /** 编辑在原位置换代，仍可承接保存之前发出的调序。 */
        const byPreviousId = new Map(current.map((entry) => [entry.replacementOfSubmissionId, entry.id]));
        const currentIds = new Set(current.map((entry) => entry.id));
        const requested = new Set(resolvedIds.map((id) => byPreviousId.get(id) ?? id).filter((id) => currentIds.has(id)));
        const target = requested.values();
        const ordered = current.map((entry) => (requested.has(entry.id) ? target.next().value! : entry.id));
        const queue = await options.client.reorderNativeQueue(options.projectId, options.conversationId, ordered);
        await applyAuthoritativeQueue(queue);
        return queue;
      });
    },
    /** 实时订阅恢复期间仍可通过命令接口引导，目标轮次由服务端核对。 */
    sendQueuedNow(id, expectedTurnId, localOnly) {
      return enqueueQueueMutation([id], localOnly ? new Set([id]) : undefined, async ([submissionId]) => {
        /** 先用原消息身份完成入队交接，再发起一次引导。 */
        const acceptance = await options.client.sendNativeQueuedNow(options.projectId, options.conversationId, submissionId!, expectedTurnId);
        // 引导回执交接队列，正文由 Provider 接纳事件生成。
        if (acceptance.queue) await applyAuthoritativeQueue(acceptance.queue);
        if (acceptance.submission?.status === 'queued') throw new Error('原轮次已结束或已交付，消息仍按队列处理。');
        return acceptance;
      });
    },
    resumeQueue() {
      return runOperation(
        'queue:resume',
        () => options.client.resumeNativeQueue(options.projectId, options.conversationId),
        (queue) => applyAuthoritativeQueue(queue),
      );
    },
    recoverQueue(intent) {
      return runOperation(
        `queue:recover:${intent}`,
        () => options.client.recoverNativeQueue(options.projectId, options.conversationId, intent),
        (queue) => applyAuthoritativeQueue(queue),
        true,
      );
    },
    restoreArchivedConversation() {
      return runOperation(
        'provider-thread:restore',
        async () => {
          await options.client.restoreArchivedNativeConversation(options.projectId, options.conversationId);
          return loadConversationForHydration();
        },
        (snapshot) => applyAuthoritativeSnapshot(snapshot),
      );
    },
    interruptActiveTurn(targetTurnId) {
      const turnId = targetTurnId ?? state.activeTurnId;
      if (turnId && state.queue?.contextCompaction?.turnId === turnId) {
        return runOperation(
          `interrupt:${turnId}`,
          () => options.client.interruptNativeTurn(options.projectId, options.conversationId, turnId),
          () => undefined,
        );
      }
      if (!turnId || state.activeTurnId !== turnId || state.startedTurnId !== turnId) return Promise.reject(new Error('A matching started turn is required before interrupt.'));
      const operation = `interrupt:${turnId}`;
      if (activeOperation) {
        if (activeOperation.key === operation) return activeOperation.promise as Promise<NativeOperationAcceptance>;
        return Promise.reject(new Error(`Session operation already in progress: ${activeOperation.key}`));
      }
      const previousConversationState = state.conversationState;
      const token = connectionToken;
      dispatch({ type: 'interrupt_started', turnId });
      return runOperation(
        operation,
        () => options.client.interruptNativeTurn(options.projectId, options.conversationId, turnId),
        () => undefined,
      ).catch((error) => {
        if (!disposed && token === connectionToken) dispatch({ type: 'interrupt_failed', turnId, previousConversationState, error: toSessionError(error, true) });
        throw error;
      });
    },
    respondToRequest(requestId, response) {
      return runOperation(
        `request:respond:${requestId}:${JSON.stringify(response)}`,
        () => options.client.respondToNativeRequest(options.projectId, options.conversationId, requestId, response),
        () => resumeEventsAfterRequestResponse(requestId),
      );
    },
    snoozeRequest(requestId) {
      return runOperation(
        `request:snooze:${requestId}`,
        () => options.client.snoozeNativeRequest(options.projectId, options.conversationId, requestId),
        ({ request }) =>
          dispatch({
            type: 'pending_requests_hydrated',
            requests: state.pendingRequests.map((candidate) => (candidate.id === request.id ? request : candidate)),
          }),
      );
    },
    respondToPlanImplementationRequest(requestId, input) {
      return runOperation(
        `plan-request:${requestId}:${JSON.stringify(input)}`,
        () => options.client.respondToPlanImplementationRequest(options.projectId, options.conversationId, requestId, input),
        (response) => {
          dispatch({
            type: 'plan_implementation_response_accepted',
            request: response.request,
            queue: response.queue,
            ...(input.action === 'refine' ? { collaborationMode: 'plan' as const } : input.action === 'implement' ? { collaborationMode: 'default' as const } : {}),
          });
        },
      ).then((response) => {
        // POST 已经证明控制回答和本地 submission 耐久落库。后续全量水合只是后台收敛，
        // account/read 等附属读取失败不能反过来把这次回答改判成失败或再画一条消息。
        void (async () => {
          try {
            const snapshot = await loadConversationForHydration();
            if (disposed) return;
            await applyAuthoritativeSnapshot(snapshot);
            if (snapshotNeedsRealtime(snapshot)) await ensureRealtimeConnection();
          } catch {
            if (!disposed && queueNeedsRealtime(response.queue)) await ensureRealtimeConnection().catch(() => undefined);
          }
        })();
      });
    },
    loadEarlierHistory: loadEarlierHistoryV2,
    async saveSystemMessage(input) {
      if (!options.client.saveConversationSystemMessage) throw new Error('系统消息存储暂不可用。');
      /** 回执和后续实时事件按相同消息身份合并。 */
      const message = await options.client.saveConversationSystemMessage(options.projectId, options.conversationId, input);
      if (message.conversationId !== options.conversationId) throw new Error('系统消息回执会话不一致。');
      if (!disposed) dispatch({ type: 'system_messages_loaded', page: { conversationId: options.conversationId, items: [message], nextCursor: null } });
      return message;
    },
    async loadEarlierSystemMessages() {
      /** 以调用时已确认的游标读取，不用页号推算。 */
      const cursor = state.systemMessagesCursor;
      if (!cursor || !options.client.loadConversationSystemMessages) return;
      /** 分页失败交回原读取入口，不递归创建系统消息。 */
      const page = await options.client.loadConversationSystemMessages(options.projectId, options.conversationId, cursor);
      if (!disposed && page.conversationId === options.conversationId && state.systemMessagesCursor === cursor) dispatch({ type: 'system_messages_loaded', page, history: true });
    },
    loadNavigation,
    loadNavigationTurn,
    loadTurnProcess: loadTurnProcessV2,
    loadConversationResources: loadConversationResourcesV2,
    refreshSessionMetrics: () => hydrateSessionMetrics(options.conversationId),
    loadTurnArtifacts: loadTurnArtifactsV2,
    loadV2Content: loadCompleteContentV2,
    /** 每次只读取一个有界输出页，命令反复折叠共享已读页与在途请求。 */
    loadV2ToolResult(handle, offset) {
      const load = options.client.loadNativeConversationToolResult;
      if (!load || disposed || !state.snapshot?.snapshotV2) return Promise.reject(new Error('当前会话不支持完整工具结果分页。'));
      /** 默认首段与显式首段共享同一请求位置。 */
      const requestedOffset = offset ?? 0;
      /** 句柄与偏移共同标识不可变页，读取范围不跨会话共享。 */
      const key = JSON.stringify([handle, requestedOffset]);
      /** 并发与重复展开共用同一页，最近阅读的结果保留在有界范围内。 */
      const existing = toolResultPageLoads.get(key);
      if (existing) {
        toolResultPageLoads.delete(key);
        toolResultPageLoads.set(key, existing);
        return existing;
      }
      /** 验证读取位置后才复用，协议无效与读取失败都允许重新打开恢复。 */
      const request = load(options.projectId, options.conversationId, handle, { offset: requestedOffset, limit: 16_384 })
        .then((page) => {
          if (
            page.offset !== requestedOffset ||
            !Number.isSafeInteger(page.offset) ||
            page.offset < 0 ||
            !Number.isSafeInteger(page.totalCharacters) ||
            page.totalCharacters < page.offset + page.text.length ||
            (page.nextOffset !== null && (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= page.offset || page.nextOffset > page.totalCharacters))
          )
            throw new Error('工具输出分页位置无效。');
          return page;
        })
        .catch((error: unknown) => {
          if (toolResultPageLoads.get(key) === request) toolResultPageLoads.delete(key);
          throw error;
        });
      toolResultPageLoads.set(key, request);
      if (toolResultPageLoads.size > 64) toolResultPageLoads.delete(toolResultPageLoads.keys().next().value!);
      return request;
    },
  };
  return controller;
}

export interface UseSessionControllerResult {
  state: NativeSessionState;
  controller: SessionController;
}

/**
 * 只管理 controller 生命周期，不订阅完整会话状态。正文、输入、队列等高频区域应在各自
 * 组件边界通过 useSessionControllerSelector 订阅所需 slice。
 */
export function useSessionControllerInstance(options: CreateSessionControllerOptions): SessionController {
  /** 只将主页面的真实会话交给页面缓存，子会话关闭时仍立即释放。 */
  const retention = useContext(ConversationControllerRetentionContext);
  /** 保留槽位重新切回前台时才补齐后台状态，隐藏态不主动发起刷新。 */
  const retainedVisible = useContext(ConversationVisibilityContext);
  /** 导航别名和子会话身份不能冒用主页面的控制器所有权。 */
  const retainedOwner = retention?.conversationId === options.conversationId ? retention : null;
  /** 页面恢复时使用最新显示缓存，普通更新只改变初始输入，不重建活动控制器。 */
  const latest = useRef(options);
  latest.current = options;
  /** 身份决定控制器边界；初始数据与读取策略在创建或恢复时采样，不重建活动控制器。 */
  const lifecycle = useMemo(
    () => ({ controller: createSessionController(options), disposed: false, registered: false, shown: false }),
    [options.client, options.projectId, options.conversationId, options.enabled, options.storage, options.createId, retainedOwner],
  );
  /** Activity 恢复后在绘制前交接新控制器，原有正文和输入 DOM 保持不变。 */
  const [, refreshController] = useState(0);
  useLayoutEffect(() => {
    // 尚未启动的控制器没有连接资源可释放；启用时会按新状态构造可工作的实例。
    if (options.enabled === false) {
      for (const prior of retainedOwner?.controllers ?? []) prior.dispose();
      retainedOwner?.controllers.clear();
      return;
    }
    // StrictMode 的真正清理也会释放所有者；不能重新启动已被释放的实例。
    if (retainedOwner && lifecycle.registered && !retainedOwner.controllers.has(lifecycle.controller)) lifecycle.disposed = true;
    if (lifecycle.disposed) {
      /** 隐藏前已加载的历史与本地显示身份不能丢失。 */
      const retained = lifecycle.controller.getState();
      /** 后台较新的事件水位优先，较旧缓存不能覆盖保留的正文。 */
      const cached = latest.current.initialCachedState;
      lifecycle.controller = createSessionController({
        ...latest.current,
        initialCachedState: cached?.snapshot && cached.snapshot.throughEventSeq >= (retained.snapshot?.throughEventSeq ?? 0) ? cached : retained,
      });
      lifecycle.disposed = false;
      lifecycle.shown = false;
      refreshController((revision) => revision + 1);
    }
    /** 清理始终释放本次实际启动的实例，不会误关恢复后的连接。 */
    const controller = lifecycle.controller;
    if (retainedOwner) {
      for (const prior of retainedOwner.controllers)
        if (prior !== controller) {
          prior.dispose();
          retainedOwner.controllers.delete(prior);
        }
      retainedOwner.controllers.add(controller);
      lifecycle.registered = true;
    }
    if (!lifecycle.shown) void controller.start().catch(() => undefined);
    return () => {
      if (!retainedOwner) {
        lifecycle.disposed = true;
        controller.dispose();
      }
    };
  }, [lifecycle, options.enabled, retainedOwner]);
  /** 当前 render 使用已交接的控制器，选择器会重新订阅其持久状态。 */
  const controller = lifecycle.controller;
  useEffect(() => {
    if (!retainedOwner || options.enabled === false || !retainedVisible) return;
    if (!lifecycle.shown) {
      lifecycle.shown = true;
      return;
    }
    /** 先完成切入首帧动画，再按当前查看方式补齐缺失的实时或历史事实。 */
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        controller.refreshAfterReveal(latest.current.realtimePolicy !== 'lazy');
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [controller, lifecycle, retainedOwner, retainedVisible, options.enabled]);
  useEffect(() => {
    if (options.enabled === false) return;
    // 浏览器订阅属于可选宿主能力；桥接对象存在时也可能没有此接口。
    // 控制器持有最新草稿，连续确认无需等待 React 重绘，也不关闭浏览器。
    return window.zeus?.onBrowserEvent?.((event) => {
      if ((event.type !== 'comments_saved' && event.type !== 'comments_removed') || event.conversationId !== options.conversationId) return;
      if (event.type === 'comments_saved') controller.stageBrowserComments(event.prepared);
      else controller.removeBrowserComments(event.commentIds);
    });
  }, [controller, options.enabled, options.conversationId]);
  return controller;
}

/** useSyncExternalStore 的有缓存 selector；未命中的 store 更新不会触发该组件 commit，后台隐藏槽位暂停响应流式刷新。 */
export function useSessionControllerSelector<Selection>(controller: SessionController, selector: (state: NativeSessionState) => Selection, isEqual: (left: Selection, right: Selection) => boolean = Object.is): Selection {
  const retainedVisible = useContext(ConversationVisibilityContext);
  const selectionCache = useMemo<{ state: NativeSessionState | null; selection?: Selection }>(() => ({ state: null }), [controller, selector, isEqual]);
  const subscribe = useCallback((listener: () => void) => (retainedVisible ? controller.subscribe(listener) : () => undefined), [controller, retainedVisible]);
  const getSnapshot = useCallback(() => {
    if (!retainedVisible && selectionCache.selection !== undefined) return selectionCache.selection;
    const nextState = controller.getState();
    if (selectionCache.state === nextState && selectionCache.selection !== undefined) return selectionCache.selection;
    const nextSelection = selector(nextState);
    if (selectionCache.selection === undefined || !isEqual(selectionCache.selection, nextSelection)) selectionCache.selection = nextSelection;
    selectionCache.state = nextState;
    return selectionCache.selection;
  }, [controller, isEqual, retainedVisible, selectionCache, selector]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const selectCompleteSessionState = (state: NativeSessionState): NativeSessionState => state;

export function useSessionController(options: CreateSessionControllerOptions): UseSessionControllerResult {
  const controller = useSessionControllerInstance(options);
  const state = useSessionControllerSelector(controller, selectCompleteSessionState);
  return { state, controller };
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  return [...new Map(items.map((item) => [item.id, item])).values()];
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message : '按需读取失败。';
}

/** 输入框与后台建议共用草稿身份，不能另建一份草稿键规则。 */
function conversationDraftStorageKey(projectId: string, conversationId: string): string {
  return `zeus.native-session-draft:${projectId}:${conversationId}`;
}

function browserStorage(): SessionDraftStorage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** 输入框可显示安全空值，后台调用方同时接收读取失败，避免误启动模型。 */
function readPersistedDraft(storage: SessionDraftStorage | undefined, key: string, onReadError?: () => void): PersistedDraft {
  /** 没有磁盘记录时保留上下文缺省，让会话接管继续使用已有的创建期评论。 */
  const empty: PersistedDraft = { draft: '', attachments: [] };
  if (!storage) return empty;
  try {
    const raw = storage.getItem(key);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<PersistedDraft>;
    const attachments = Array.isArray(parsed.attachments) ? parsed.attachments.filter(isNativeAttachment) : [];
    const browserSubmission = isBrowserPreparedSubmission(parsed.browserSubmission) ? parsed.browserSubmission : null;
    const contextDraft = isConversationContextDraft(parsed.contextDraft) ? parsed.contextDraft : structuredClone(emptyConversationContextDraft);
    const pendingCandidate = isPendingSendEnvelope(parsed.pendingSend) ? parsed.pendingSend : undefined;
    const pending = pendingCandidate ? { ...pendingCandidate, collaborationMode: pendingCandidate.collaborationMode ?? 'default' } : undefined;
    /** 每条消息独立恢复；无状态或发送中记录会在控制器创建时转为结果待核对。 */
    const recoverableSends = Array.isArray(parsed.recoverableSends) ? parsed.recoverableSends.filter(isPendingSendEnvelope).map((envelope) => ({ ...envelope, collaborationMode: envelope.collaborationMode ?? 'default' })) : [];
    const deferredSends = Array.isArray(parsed.deferredSends) ? parsed.deferredSends.filter(isPendingSendEnvelope).map((envelope) => ({ ...envelope, collaborationMode: envelope.collaborationMode ?? 'default' })) : [];
    const acceptedDisplaySends = Array.isArray(parsed.acceptedDisplaySends) ? parsed.acceptedDisplaySends.filter(isPendingSendEnvelope).filter((envelope) => envelope.deliveryState === 'accepted' && envelope.acceptance) : [];
    const pendingBrowserCommentMarks = Array.isArray(parsed.pendingBrowserCommentMarks)
      ? mergePendingBrowserCommentMarks(parsed.pendingBrowserCommentMarks.map(normalizePendingBrowserCommentMark).filter((task): task is PendingBrowserCommentMark => task !== null))
      : [];
    const persistedDraft = typeof parsed.draft === 'string' ? parsed.draft : '';
    return {
      draft: persistedDraft,
      attachments,
      browserSubmission,
      contextDraft,
      ...(pending ? { pendingSend: pending } : {}),
      ...(recoverableSends.length > 0 ? { recoverableSends } : {}),
      ...(deferredSends.length > 0 ? { deferredSends } : {}),
      ...(acceptedDisplaySends.length > 0 ? { acceptedDisplaySends } : {}),
      ...(pendingBrowserCommentMarks.length > 0 ? { pendingBrowserCommentMarks } : {}),
      ...(isPendingDraftReturn(parsed.pendingDraftReturn) ? { pendingDraftReturn: parsed.pendingDraftReturn } : {}),
    };
  } catch {
    onReadError?.();
    return empty;
  }
}

function normalizePendingBrowserCommentMark(value: unknown): PendingBrowserCommentMark | null {
  if (typeof value !== 'object' || value === null) return null;
  const task = value as { id?: unknown; groups?: unknown };
  if (typeof task.id !== 'string' || !task.id || !Array.isArray(task.groups) || task.groups.length === 0) return null;
  const commentIdsByTab = new Map<string, Set<string>>();
  for (const valueGroup of task.groups) {
    if (typeof valueGroup !== 'object' || valueGroup === null) return null;
    const group = valueGroup as { tabId?: unknown; commentIds?: unknown };
    if (typeof group.tabId !== 'string' || !group.tabId || !Array.isArray(group.commentIds) || group.commentIds.length === 0) return null;
    if (!group.commentIds.every((commentId) => typeof commentId === 'string' && Boolean(commentId))) return null;
    const commentIds = commentIdsByTab.get(group.tabId) ?? new Set<string>();
    group.commentIds.forEach((commentId) => commentIds.add(commentId as string));
    commentIdsByTab.set(group.tabId, commentIds);
  }
  return {
    id: task.id,
    groups: [...commentIdsByTab].map(([tabId, commentIds]) => ({ tabId, commentIds: [...commentIds] })),
  };
}

function mergePendingBrowserCommentMarks(tasks: PendingBrowserCommentMark[]): PendingBrowserCommentMark[] {
  const groupsByTask = new Map<string, Map<string, Set<string>>>();
  for (const task of tasks) {
    const groupsByTab = groupsByTask.get(task.id) ?? new Map<string, Set<string>>();
    for (const group of task.groups) {
      const commentIds = groupsByTab.get(group.tabId) ?? new Set<string>();
      group.commentIds.forEach((commentId) => commentIds.add(commentId));
      groupsByTab.set(group.tabId, commentIds);
    }
    groupsByTask.set(task.id, groupsByTab);
  }
  return [...groupsByTask].map(([id, groupsByTab]) => ({
    id,
    groups: [...groupsByTab].map(([tabId, commentIds]) => ({ tabId, commentIds: [...commentIds] })),
  }));
}

function isPendingSendEnvelope(value: unknown): value is PendingSendEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const pending = value as Partial<PendingSendEnvelope>;
  return (
    typeof pending.fingerprint === 'string' &&
    typeof pending.content === 'string' &&
    typeof pending.displayText === 'string' &&
    typeof pending.draft === 'string' &&
    Array.isArray(pending.attachments) &&
    pending.attachments.every(isNativeAttachment) &&
    Array.isArray(pending.composerAttachments) &&
    pending.composerAttachments.every(isNativeAttachment) &&
    (pending.browserSubmission === null || isBrowserPreparedSubmission(pending.browserSubmission)) &&
    isConversationContextDraft(pending.contextDraft) &&
    (pending.delivery === 'queue' || pending.delivery === 'steer_now') &&
    (pending.expectedTurnId === undefined || typeof pending.expectedTurnId === 'string') &&
    (pending.model === undefined || typeof pending.model === 'string') &&
    (pending.effort === undefined || typeof pending.effort === 'string') &&
    (pending.serviceTier === undefined || pending.serviceTier === null || typeof pending.serviceTier === 'string') &&
    (pending.contextCapacityTokens === undefined || pending.contextCapacityTokens === null || (Number.isSafeInteger(pending.contextCapacityTokens) && pending.contextCapacityTokens > 0)) &&
    (pending.permissionMode === undefined || pending.permissionMode === 'read-only' || pending.permissionMode === 'auto' || pending.permissionMode === 'auto-review' || pending.permissionMode === 'full-access') &&
    (pending.collaborationMode === undefined || pending.collaborationMode === 'default' || pending.collaborationMode === 'plan') &&
    (pending.pluginReferences === undefined || isPluginSkillReferences(pending.pluginReferences)) &&
    (pending.expertMentions === undefined || isStableIdReferences(pending.expertMentions, 'employeeId')) &&
    (pending.skillReferences === undefined || isStableIdReferences(pending.skillReferences, 'id')) &&
    (pending.computerUseRequested === undefined || typeof pending.computerUseRequested === 'boolean') &&
    typeof pending.idempotencyKey === 'string' &&
    typeof pending.clientUserMessageId === 'string' &&
    (pending.startedAt === undefined || typeof pending.startedAt === 'string') &&
    (pending.deliveryState === undefined || pending.deliveryState === 'pending' || pending.deliveryState === 'accepted' || pending.deliveryState === 'failed' || pending.deliveryState === 'uncertain') &&
    (pending.deliveryError === undefined || isNativeSessionError(pending.deliveryError)) &&
    (pending.acceptance === undefined || isNativeOperationAcceptance(pending.acceptance)) &&
    (pending.browserCommentsMarked === undefined || typeof pending.browserCommentsMarked === 'boolean') &&
    (pending.deliveryState !== 'accepted' || isNativeOperationAcceptance(pending.acceptance)) &&
    /** 弱网关闭产生的 uncertain 可能没有错误对象；只有明确 failed 必须携带失败原因。 */
    (pending.deliveryState !== 'failed' || isNativeSessionError(pending.deliveryError))
  );
}

function isNativeSessionError(value: unknown): value is NativeSessionError {
  if (typeof value !== 'object' || value === null) return false;
  const error = value as Partial<NativeSessionError>;
  return (
    typeof error.message === 'string' &&
    (error.code === null || typeof error.code === 'string') &&
    typeof error.recoveryRequired === 'boolean' &&
    typeof error.retryable === 'boolean' &&
    (error.status === undefined || typeof error.status === 'number')
  );
}

/** 本地保留的待确认草稿须带有原提交身份和完整可编辑资源。 */
function isPendingDraftReturn(value: unknown): value is NativePendingDraftReturn {
  if (!value || typeof value !== 'object') return false;
  const pending = value as Partial<NativePendingDraftReturn>;
  return (
    Boolean(pending.submission && typeof pending.submission.id === 'string' && typeof pending.submission.content === 'string') &&
    typeof pending.draft === 'string' &&
    Array.isArray(pending.composerAttachments) &&
    pending.composerAttachments.every(isNativeAttachment) &&
    (pending.browserSubmission === null || isBrowserPreparedSubmission(pending.browserSubmission)) &&
    isConversationContextDraft(pending.contextDraft)
  );
}

function isBrowserPreparedSubmission(value: unknown): value is ZeusBrowserPreparedSubmission {
  if (typeof value !== 'object' || value === null) return false;
  const submission = value as Partial<ZeusBrowserPreparedSubmission>;
  return (
    typeof submission.tabId === 'string' &&
    Boolean(submission.tabId) &&
    typeof submission.content === 'string' &&
    Array.isArray(submission.commentIds) &&
    submission.commentIds.length > 0 &&
    submission.commentIds.every((id) => typeof id === 'string' && Boolean(id)) &&
    Array.isArray(submission.comments) &&
    submission.comments.length === submission.commentIds.length &&
    submission.comments.every((comment) => typeof comment === 'object' && comment !== null && typeof comment.id === 'string' && typeof comment.body === 'string') &&
    Array.isArray(submission.attachments) &&
    submission.attachments.every(isNativeAttachment)
  );
}

function isNativeOperationAcceptance(value: unknown): value is NativeOperationAcceptance {
  if (typeof value !== 'object' || value === null) return false;
  const acceptance = value as Partial<NativeOperationAcceptance>;
  return typeof acceptance.operation === 'object' && acceptance.operation !== null && typeof acceptance.conversation === 'object' && acceptance.conversation !== null && typeof acceptance.conversation.id === 'string';
}

function isNativeAttachment(value: unknown): value is NativeConversationAttachment {
  if (typeof value !== 'object' || value === null) return false;
  const attachment = value as { name?: unknown; mime?: unknown; size?: unknown; localPath?: unknown; uploadRef?: unknown };
  const paths = (typeof attachment.localPath === 'string' && attachment.localPath ? 1 : 0) + (typeof attachment.uploadRef === 'string' && attachment.uploadRef ? 1 : 0);
  return typeof attachment.name === 'string' && typeof attachment.mime === 'string' && Number.isSafeInteger(attachment.size) && Number(attachment.size) >= 0 && paths === 1;
}

function sendFingerprint(input: Omit<SendNativeMessageRequest, 'idempotencyKey' | 'clientUserMessageId'>): string {
  return JSON.stringify(input);
}

function sameAttachments(left: NativeConversationAttachment[], right: NativeConversationAttachment[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameBrowserSubmission(left: ZeusBrowserPreparedSubmission | null, right: ZeusBrowserPreparedSubmission | null): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameContextDraft(left: ConversationContextDraft, right: ConversationContextDraft): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isStableIdReferences(value: unknown, key: 'employeeId' | 'id'): boolean {
  return (
    Array.isArray(value) &&
    value.length <= 8 &&
    value.every((entry) => typeof entry === 'object' && entry !== null && !Array.isArray(entry) && typeof (entry as Record<string, unknown>)[key] === 'string' && Boolean((entry as Record<string, unknown>)[key]))
  );
}

function isPluginSkillReferences(value: unknown): value is PluginSkillReference[] {
  return (
    Array.isArray(value) &&
    value.length <= 64 &&
    value.every(
      (reference) =>
        typeof reference === 'object' &&
        reference !== null &&
        'kind' in reference &&
        (reference.kind === 'plugin' || reference.kind === 'skill') &&
        'id' in reference &&
        typeof reference.id === 'string' &&
        Boolean(reference.id.trim()) &&
        reference.id.length <= 512,
    )
  );
}

function isConversationContextDraft(value: unknown): value is ConversationContextDraft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Partial<ConversationContextDraft>;
  return Array.isArray(draft.responseAnnotations) && Array.isArray(draft.codeComments);
}

function mergeAttachments(left: NativeConversationAttachment[], right: NativeConversationAttachment[]): NativeConversationAttachment[] {
  const merged = new Map<string, NativeConversationAttachment>();
  for (const attachment of [...left, ...right]) {
    const key = 'localPath' in attachment ? `local:${attachment.localPath}` : `upload:${attachment.uploadRef}`;
    if (!merged.has(key)) merged.set(key, attachment);
  }
  return [...merged.values()];
}

/** 按持久队列输入还原批注、截图与普通附件，不从渲染的消息正文猜测。 */
function failedDraftFromSubmission(submission: NativeQueuedSubmission | undefined): NativePendingDraftReturn {
  if (!submission) throw new Error('原提交状态已变化，请刷新会话后重试。');
  if (submission.internalOperation || submission.taskPushSubmission || submission.questionAnswer || submission.recoveryKind) {
    throw Object.assign(new Error('此消息包含结构化操作，不能退回普通草稿。'), { code: 'ZEUS_CONVERSATION_STRUCTURED_SUBMISSION_NOT_DRAFT' });
  }
  const comments = submission.browserComments ?? [];
  const allAttachments = submission.attachments ?? [];
  const screenshotPaths = new Set(comments.map((comment) => comment.screenshotPath));
  const screenshots = allAttachments.flatMap((attachment) =>
    attachment.localPath && attachment.mime === 'image/png' && screenshotPaths.has(attachment.localPath) ? [{ name: attachment.name, mime: 'image/png' as const, size: attachment.size, localPath: attachment.localPath }] : [],
  );
  return {
    submission: { id: submission.id, clientUserMessageId: submission.clientUserMessageId, content: submission.content, createdAt: submission.createdAt },
    draft: submission.composerDraft ?? submission.content,
    composerAttachments: allAttachments.filter((attachment) => !screenshots.some((screenshot) => screenshot.localPath === attachment.localPath)),
    contextDraft: submission.conversationContext ?? emptyConversationContextDraft,
    browserSubmission: comments[0]
      ? { tabId: comments[0].tabId, commentIds: comments.map((comment) => comment.id), comments, attachments: screenshots, content: submission.browserCommentContent ?? serializeBrowserComments(comments) }
      : null,
  };
}

function eventRequestId(event: NativeConversationEvent): string | null {
  const requestId = event.payload.requestId;
  return typeof requestId === 'string' && requestId.trim() ? requestId : null;
}

function eventCarriesRequestDetails(event: NativeConversationEvent, requestId: string): boolean {
  if (event.type !== 'conversation.request.created' || typeof event.payload.request !== 'object' || event.payload.request === null) return false;
  const request = event.payload.request as Partial<NativePendingRequest>;
  return request.id === requestId && typeof request.payload === 'object' && request.payload !== null && Object.keys(request.payload).length > 0;
}

function renderDeltaKey(event: NativeConversationEvent): string | null {
  if (event.type !== 'conversation.item.delta') return null;
  const { conversationId, generationId, threadId, turnId, itemId } = event.payload;
  if (!threadId || !turnId || !itemId) return null;
  return [conversationId, generationId, threadId, turnId, itemId].join(':');
}

function snapshotItemClientUserMessageId(item: { type: string; payload: Record<string, unknown> }): string | null {
  const normalizedType = item.type.toLocaleLowerCase().replace(/[\s_\-/]+/gu, '');
  if (normalizedType !== 'usermessage' && normalizedType !== 'user') return null;
  const clientId = item.payload.clientId ?? item.payload.clientUserMessageId;
  return typeof clientId === 'string' && clientId.trim() ? clientId : null;
}

function isManualConfirmationSubmission(submission: NativeSubmissionReceipt): boolean {
  return (submission.status === 'queued' || submission.status === 'paused') && submission.pausedReason === 'user_confirmation' && !submission.providerTurnId;
}

/** 改路由接口仅接受模型与模式 5 项白名单字段，剥离 contextCapacityTokens 等扩展项。 */
function pickRerouteSettings(settings: NativeNextTurnSettings): NativeNextTurnSettings {
  return {
    model: settings.model,
    ...(settings.effort !== undefined ? { effort: settings.effort } : {}),
    ...(settings.serviceTier !== undefined ? { serviceTier: settings.serviceTier } : {}),
    permissionMode: settings.permissionMode,
    collaborationMode: settings.collaborationMode,
  };
}

function toSessionError(error: unknown, retryable: boolean): NativeSessionError {
  if (typeof error === 'object' && error !== null) {
    const value = error as { message?: unknown; error?: unknown; code?: unknown; status?: unknown; recoveryRequired?: unknown; retryable?: unknown; cause?: unknown };
    const code = typeof value.code === 'string' ? value.code : typeof value.error === 'string' ? value.error : null;
    return {
      message: typeof value.message === 'string' ? value.message : String(error),
      code,
      ...(value.cause ? { cause: userFacingErrorCause(value.cause) } : {}),
      recoveryRequired: typeof value.recoveryRequired === 'boolean' ? value.recoveryRequired : false,
      retryable: typeof value.retryable === 'boolean' ? value.retryable : retryable,
      ...(typeof value.status === 'number' ? { status: value.status } : {}),
    };
  }
  return { message: String(error), code: null, recoveryRequired: false, retryable };
}

function defaultCreateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

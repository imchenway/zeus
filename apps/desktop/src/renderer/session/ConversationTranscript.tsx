import { reasoningTextSource, redactUserFacingErrorDetails } from '@zeus/shared';
import { markConversationNavigationRenderReady } from '../performanceTraceContext.js';
import type { ConversationSystemMessage, ConversationSystemMessageInput, ConversationTranscriptEnvelope, PortableContextCompactionProgress } from '@zeus/shared';
import { systemMessageScope, useConversationSystemMessages, recordSystemMessage, recoverSystemMessage, setSystemMessageAnchor } from './conversationSystemMessages.js';
import type { ConversationProcessGroup, ConversationTurnUsage } from '@zeus/shared';
import { matchingInlineResource } from './ConversationMarkdown.js';
import { inlineResourceRequestSignature } from './conversationResourceProjection.js';
import { createTranscriptProjection, reuseTranscriptRows, reuseTranscriptTurnRows, updateTranscriptProjection, type TranscriptProjection } from './transcriptProjection.js';
import { asyncQuestionAnswerHistory, AsyncQuestionMessage } from './AsyncQuestionMessage.js';
import { classifyAssistantMessage, conversationNavigationExcerpt, conversationQuestionNavigationExcerpt, type ConversationNavigationSnapshot, type AsyncQuestionAnswer } from '@zeus/shared';
import type { UserFacingErrorCause } from '@zeus/shared';
import { describeUserFacingError, userFacingErrorCause } from '@zeus/shared';
import { type ReactNode, type RefObject, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ConversationVisibilityContext } from './ConversationWorkspaceCache.js';
import {
  activityItemTitle,
  liveProcessItemLimit,
  SessionLiveProcessFeed,
  SessionProcessSummary,
  SessionProcessStatusHeader,
  activityCategory,
  isActiveSessionTurn,
  isLiveActivityItem,
  isOperationalActivityItem,
  type SessionActivityCategory,
  SessionActivityGroup,
  SessionTurnDuration,
  SessionTurnProcessDisclosure,
} from './SessionActivity.js';
import { itemRole, type SessionUiLanguage, ThreadItemView, transcriptItemText, visibleThreadItemError } from './ThreadItemView.js';
import { ModelSwitchDivider, routeSwitchForTranscriptItem } from './ModelSwitchDivider.js';
import { PlanSummary } from './PlanSummary.js';
import { SubagentAvatarStack, subagentSummary } from './SubagentAvatar.js';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ArrowDownIcon } from '@phosphor-icons/react/dist/csr/ArrowDown';
import { ArrowUUpLeftIcon } from '@phosphor-icons/react/dist/csr/ArrowUUpLeft';
import { WifiHighIcon } from '@phosphor-icons/react/dist/csr/WifiHigh';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { ClockIcon } from '@phosphor-icons/react/dist/csr/Clock';
import { StopIcon } from '@phosphor-icons/react/dist/csr/Stop';
import type {
  CodexTaskPushModelCapability,
  ConversationResource,
  ConversationResourcePreview,
  NativeConversationToolResultPage,
  NativePendingRequest,
  NativeQueuedSubmission,
  NativeQueueSnapshot,
  NativeSessionError,
  NativeSessionItemBuffer,
  NativeSessionState,
  NativeSubagentSummary,
  NativeTurnFailureSnapshot,
  NativeTurnSnapshot,
  TurnChangeSet,
  TurnChangeSetOperationResult,
} from './sessionTypes.js';
import { activeNativeSubagentStatuses, isAssistantDeliverableItem } from './sessionTypes.js';
import {
  conversationMarkdownReferences,
  conversationResourceRecoveryBatchLimit,
  type ConversationFileLocation,
  type ConversationOpenTarget,
  type ConversationResponseAnnotation,
  type ConversationResponseTextAnchor,
  parseCanonicalRequestUserInputQuestions,
} from '@zeus/shared';
import { useThreadScrollController } from './useThreadScrollController.js';
import { TurnChangeCard } from './TurnChanges.js';
import { parseReasoningPresentation } from './reasoningSummary.js';
import { SessionReasoningText } from './SessionReasoningText.js';
import { reasoningSummaryStatus, SessionReasoningSummary } from './SessionReasoningSummary.js';
import { AnsweredRequestHistory, isAnsweredUserInputRequest, type AnsweredRequestHistoryProps } from './AnsweredRequestHistory.js';
import { newItemMotionDurationMs, useNewItemMotionIds } from '../ui/useNewItemMotion.js';
import {
  captureTranscriptViewportAnchor,
  restoreTranscriptViewportAnchor,
  type TranscriptViewportAnchor,
  transcriptViewportEstimatedRowHeightPx,
  transcriptViewportReadingRowKey,
  useTranscriptViewportVirtualizer,
} from './transcriptViewportVirtualizer.js';
import { reportApplicationError, resolveInlineApplicationError } from '../ui/ApplicationErrorDialog.js';
import { isImageResource } from './ConversationResources.js';
import { ConversationImageResourcesContext } from './ConversationMarkdown.js';
import { composerQueuedSubmissions, isHistoricalFailedTranscriptMessage, isPreDispatchFailedPausedReason, isUnacceptedTranscriptMessage, orderTranscriptItemsWithQueue, visibleQueuedSubmissions } from './conversationQueuePresentation.js';
import { selectHasActiveProviderTurn, selectPendingExecutionMessage } from './sessionSelectors.js';
import type { McpAppToolCall, McpAppToolResult } from './McpAppFrame.js';
import { ConversationNavigation, mergeNavigationEntries, navigationRowKey, useConversationNavigation, type ConversationSearchTarget, type TranscriptNavigationEntry } from './ConversationNavigation.js';
import { ReadingStateScope, useReadingSnapshot, useReadingState } from '../ui/readingState.js';
import { Button } from '../ui/Button.js';
import { InlineNotice, NoticeActionButton, type InlineNoticeTone } from '../ui/InlineNotice.js';

export interface ConversationTranscriptProps {
  /** 创建前使用原草稿身份读取系统消息，不借用尚未生成的会话或任务身份。 */
  draftSystemMessageScope?: string;
  /** 首发失败时正文会恢复为空，草稿保留实际发送时间来显示该次失败。 */
  draftFirstSubmittedAt?: string;
  /** 系统消息保存只写会话历史，不触发模型请求。 */
  onSaveSystemMessage?: (message: ConversationSystemMessageInput) => Promise<ConversationSystemMessage>;
  /** 搜索定位请求仅由当前显示的目标会话消费。 */
  searchTurnNavigation?: { target: ConversationSearchTarget; onSettled(target: ConversationSearchTarget): void };
  /** 主会话读取完整目录，独立子线程不传此入口。 */
  onLoadNavigation?: () => Promise<ConversationNavigationSnapshot>;
  /** 按需读取选中轮次的正文，不展开工具过程。 */
  onLoadNavigationTurn?: (turnId: string) => Promise<void>;
  state: NativeSessionState;
  language: SessionUiLanguage;
  /** 模型目录用于还原切换分割线中的模型展示名与来源名称；缺省时回退快照原始标识。 */
  models?: readonly CodexTaskPushModelCapability[];
  /** 创建期与持久会话交接共用导航身份，只有真正切换会话才重建正文。 */
  navigationId?: string;
  assistantLabel?: string;
  historyOnly?: boolean;
  /** 输入框排队区实际挂载时才允许它接管正文中的同一用户消息。 */
  composerQueueVisible?: boolean;
  /** 子线程等只读投影没有主会话快照时，仍可明确声明时间线已完成水合。 */
  transcriptHydrated?: boolean;
  /** 从历史入口打开后持续补齐已持久化计划；首次续聊不能让旧计划从时间线消失。 */
  projectPersistedPlans?: boolean;
  onEditUserItem?: (item: NativeSessionItemBuffer, content: string) => void | Promise<void>;
  openPlanItem?: NativeSessionItemBuffer | null;
  /** 选中计划以打开预览，传空值时收起并归还入口焦点。 */
  onSelectPlan?: (item: NativeSessionItemBuffer | null, trigger: HTMLButtonElement | null) => void;
  onOpenResource?: (resource: ConversationResource, target: ConversationOpenTarget, location?: ConversationFileLocation) => void | Promise<void>;
  onLoadResourcePreview?: (resource: ConversationResource) => Promise<ConversationResourcePreview>;
  onCallMcpAppTool?: (input: McpAppToolCall) => Promise<McpAppToolResult>;
  /** 只标记当前显示在审阅区中的轮次。 */
  reviewedTurnId?: string | null;
  onReviewTurnChanges?: (changeSet: TurnChangeSet, trigger: HTMLButtonElement) => void;
  onOperateTurnChangeSet?: (changeSet: TurnChangeSet, action: 'undo' | 'reapply') => Promise<TurnChangeSetOperationResult>;
  /** 有未读轮次时，回执绑定实际进入视口的结果。 */
  attentionTurnId?: string | null;
  /** 子智能体目录，按派发轮次显示当前与已结束的成员。 */
  subagents?: readonly NativeSubagentSummary[];
  /** 后续派发更新目录归属后，首轮仍保留当时创建的成员。 */
  spawnTurnByThread?: ReadonlyMap<string, string>;
  /** 持久归属用于识别写入展示标记前的交接正文。 */
  operationHandoffTurnIds?: readonly string[];
  /** 目录根据子会话的实际队列和轮次状态判断是否仍在执行。 */
  operationAgentRunning?: boolean;
  /** 已在右侧展开的子智能体对话。 */
  selectedSubagentThreadId?: string | null;
  /** 点击进度入口时直接打开该子线程。 */
  onOpenSubagent?: (trigger: HTMLButtonElement, threadId: string) => void;
  /** 悬浮底栏容器，用于测量底部占位并同步正文底缘与有效视口。 */
  bottomDockRef?: RefObject<HTMLDivElement | null>;
  /** 第二个参数为已看见的提醒轮次，普通贴底可见性没有轮次。 */
  onLatestContentVisibilityChange?: (visible: boolean, turnId?: string | null) => void;
  historyLoading?: boolean;
  creationStatus?: SessionCreationStatus;
  /** 选区暂存或直接发送到右侧会话，不写入主会话草稿。 */
  onAskInSidebar?: (anchor: ConversationResponseTextAnchor, sendImmediately?: boolean) => void;
  onAddResponseAnnotation?: (anchor: ConversationResponseTextAnchor) => string;
  onUpdateResponseAnnotation?: (id: string, note: string) => void;
  onRemoveResponseAnnotation?: (id: string) => void;
  onLoadEarlierHistory?: () => void | Promise<void>;
  /** 深历史可能没有有界轮次 DTO，展开入口同时传递是否应从头读取。 */
  onLoadTurnProcess?: (turnId: string, startAtBeginning?: boolean, group?: ConversationProcessGroup) => void | Promise<void>;
  onLoadConversationResources?: (recoverEntryIds?: readonly string[]) => void | Promise<void>;
  onLoadTurnArtifacts?: (turnId: string) => void | Promise<void>;
  onLoadV2Content?: (handle: string) => Promise<void>;
  onLoadV2ToolResult?: (handle: string, offset?: number) => Promise<NativeConversationToolResultPage>;
  /** 打开现有登录或模型设置页，不代替用户修改配置。 */
  onOpenAiSettings?: (section: 'runtime' | 'models') => void;
  /** 本地连接预算耗尽后由用户手动重新连接。 */
  onReconnect?: () => void | Promise<void>;
  /** 最新网络失败轮次的显式续跑入口。 */
  onRetryFailedTurn?: (providerTurnId: string) => void | Promise<void>;
  onReconnectCodex?: () => void | Promise<void>;
  onInterrupt?: (turnId: string) => void | Promise<void>;
  onRetryQueuedSubmission?: (submissionId: string, intent?: 'check' | 'continue') => void | Promise<void>;
  onRetryPendingSend?: (clientUserMessageId: string, intent: 'check' | 'continue') => void | Promise<void>;
  onCancelPendingSend?: (clientUserMessageId: string, returnToDraft?: boolean) => void | Promise<void>;
  onCancelQueuedSubmission?: (submissionId: string, returnToDraft?: boolean) => void | Promise<void>;
  /** 时间线入口只打开底部答题区，不在历史中展开表单。 */
  onOpenAsyncQuestion?: (item: NativeSessionItemBuffer) => void;
  /** 当前会话工作面每次本地提交或编辑重发后递增；不依赖异步 Provider 投影推断用户发送。 */
  localSubmissionRevision?: number;
}

export interface SessionCreationStatus {
  /** 创建失败的可选原始原因。 */
  errorCause?: UserFacingErrorCause;
  state: 'creating' | 'retrying' | 'failed' | 'warning';
  message: string;
  retryAttempt?: number;
  maxRetries?: number;
  error?: string | null;
  retryLabel?: string;
  onRetry?: () => void | Promise<void>;
}

/** 连接与创建重试共用库内无线图标，动效由现有状态容器控制。 */
const sessionConnectionSymbol = (
  <span className="session-connection-symbol" aria-hidden="true">
    <WifiHighIcon weight="regular" />
  </span>
);

const emptyResponseAnnotations: ConversationResponseAnnotation[] = [];
const userScrollIntentIdleMs = 180;
const latestPositionFallbackMs = 80;
/** 邻近视口历史占位自动预读边界（单位：CSS 像素），与占位 IntersectionObserver rootMargin 一致。 */
const navigationPlaceholderPrefetchMarginPx = 200;
const transcriptVerticalScrollKeys = new Set(['ArrowDown', 'ArrowUp', 'End', 'Home', 'PageDown', 'PageUp', ' ', 'Spacebar']);

interface PendingNavigationPlaceholder {
  element: HTMLElement;
  run: () => Promise<void>;
}

/** 操作明细自行接收焦点与滚动手势，会话仅响应明细区外的翻页意图。 */
function isProcessScrollTarget(target: EventTarget): boolean {
  return target instanceof Element && target.closest('.session-turn-process-scroll') !== null;
}

function imageAttachmentDescriptors(item: NativeSessionItemBuffer): Array<{ name: string; taskPushAttachmentKey: string | null }> {
  const content = typeof item.payload.content === 'object' && item.payload.content !== null && !Array.isArray(item.payload.content) ? (item.payload.content as Record<string, unknown>) : null;
  const sources = [item.payload.attachments, content?.attachments].filter(Array.isArray);
  const descriptors = sources.flatMap((source) =>
    source.flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
      const attachment = entry as Record<string, unknown>;
      const name = typeof attachment.name === 'string' ? attachment.name : '';
      const mime = typeof attachment.mime === 'string' ? attachment.mime : typeof attachment.mimeType === 'string' ? attachment.mimeType : '';
      const image = attachment.kind === 'image' || mime.startsWith('image/');
      if (!name || !image) return [];
      return [
        {
          name,
          taskPushAttachmentKey: typeof attachment.taskPushAttachmentKey === 'string' && attachment.taskPushAttachmentKey ? attachment.taskPushAttachmentKey : null,
        },
      ];
    }),
  );
  return [...new Map(descriptors.map((descriptor) => [`${descriptor.taskPushAttachmentKey ?? ''}\u0000${descriptor.name}`, descriptor])).values()];
}

/** 正文中的受信链接与图片都需要资源登记，不能等待用户展开处理过程。 */
function itemNeedsInlineResources(item: NativeSessionItemBuffer): boolean {
  /** 与服务端共用引用解析，代码示例和页内锚点不触发补载。 */
  if (
    conversationMarkdownReferences(transcriptItemText(item)).some(({ label, href, image }) => {
      if (!image && href.startsWith('#')) return false;
      const resource = matchingInlineResource(item.resources, label, href, image ? 'image' : 'link');
      if (!resource || (image && !isImageResource(resource))) return true;
      /** 旧答复已有外部 HTML 链接时，也补登记对应的网页卡片。 */
      if (image || resource.kind !== 'file' || resource.iconKind !== 'html' || !resource.externalReference) return false;
      return item.status === 'completed' && isFinalAnswerItem(item) && !item.resources.some((candidate) => candidate.kind === 'file' && candidate.presentation === 'card' && candidate.externalReference === resource.externalReference);
    })
  )
    return true;
  if (item.optimistic) return false;
  return imageAttachmentDescriptors(item).some(
    (attachment) =>
      !item.resources.some(
        (resource) => resource.kind === 'attachment' && isImageResource(resource) && ((attachment.taskPushAttachmentKey && resource.taskPushAttachmentKey === attachment.taskPushAttachmentKey) || resource.displayName === attachment.name),
      ),
  );
}

function isRecoveredRequestUserInputItem(item: NativeSessionItemBuffer): boolean {
  return normalizeItemType(item.type) === 'requestuserinput' && item.payload.recovery === 'content_only';
}

function requestUserInputQuestionIdentity(payload: unknown): string | null {
  const parsed = parseCanonicalRequestUserInputQuestions(payload);
  if (!parsed.ok) return null;
  return JSON.stringify(
    parsed.questions.map((question) => ({
      id: question.id,
      header: question.header,
      question: question.question,
      options: question.options,
    })),
  );
}

function authoritativeRequestMatchesRecoveredItem(request: NativePendingRequest, item: NativeSessionItemBuffer): boolean {
  if (normalizeItemType(request.type) !== 'requestuserinput') return false;
  const recoveredProviderItemId = typeof item.payload.providerItemId === 'string' ? item.payload.providerItemId : null;
  if (recoveredProviderItemId && request.itemId === recoveredProviderItemId) return true;
  const recoveredProviderTurnId = typeof item.payload.providerTurnId === 'string' ? item.payload.providerTurnId : null;
  const requestProviderTurnId = typeof request.payload.turnId === 'string' ? request.payload.turnId : null;
  if (recoveredProviderTurnId && requestProviderTurnId && recoveredProviderTurnId !== requestProviderTurnId) return false;
  const recoveredIdentity = requestUserInputQuestionIdentity(item.payload);
  return recoveredIdentity !== null && recoveredIdentity === requestUserInputQuestionIdentity(request.payload);
}

export function hasUnclaimedRecoveredRequestUserInput(state: NativeSessionState): boolean {
  return Object.values(state.items).some(
    (item) =>
      isRecoveredRequestUserInputItem(item) &&
      item.payload.outcome === 'pending' &&
      (!state.activeTurnId || item.turnId === state.activeTurnId) &&
      !state.pendingRequests.some((request) => authoritativeRequestMatchesRecoveredItem(request, item)),
  );
}

/** 展开只读取过程页，正文补页由历史读取和导航入口拥有。 */
function turnDetailPaging(snapshot: NativeSessionState['snapshot'], turnId: string) {
  const process = snapshot?.v2Paging?.processByTurn[turnId];
  if (!process) return undefined;
  return {
    ...process,
    cursor: process.nextCursor ?? null,
  };
}

/** 完成轮次先补齐预览再显示数量；其余轮次仍由可见边界自动补页。 */
function turnProcessNeedsLoad(paging: ReturnType<typeof turnDetailPaging>, completeBeforeDisplay = false): boolean {
  return !paging?.loading && (!paging?.loaded || Boolean(paging.error) || (completeBeforeDisplay && paging.hasMore));
}

function turnProcessAvailable(snapshot: NativeSessionState['snapshot'], turnId: string): boolean {
  const v2 = snapshot?.snapshotV2;
  if (!v2) return false;
  const turn = [...v2.recentClosedTurns, ...(v2.activeTurn ? [v2.activeTurn] : [])].find((candidate) => candidate.id === turnId || candidate.providerTurnId === turnId);
  return turn?.process.available ?? false;
}

function availableTurnProcessIds(snapshot: NativeSessionState['snapshot']): ReadonlySet<string> {
  const v2 = snapshot?.snapshotV2;
  if (!v2) return new Set();
  return new Set([...v2.recentClosedTurns, ...(v2.activeTurn ? [v2.activeTurn] : [])].filter((turn) => turn.process.available).map((turn) => turn.providerTurnId ?? turn.id));
}

function availableClosedTurnChangeSetIds(snapshot: NativeSessionState['snapshot']): readonly string[] {
  return snapshot?.snapshotV2?.recentClosedTurns.filter((turn) => turn.changeSetAvailable).map((turn) => turn.providerTurnId ?? turn.id) ?? [];
}

function useStableOptionalCallback<Arguments extends unknown[], Result>(callback: ((...args: Arguments) => Result) | undefined): ((...args: Arguments) => Result) | undefined {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const stableCallback = useCallback((...args: Arguments): Result => callbackRef.current!(...args), []);
  return callback ? stableCallback : undefined;
}

/** 会话身份隔离滚动、展开和动效状态；主会话与子线程共用同一切换边界。 */
export function ConversationTranscript(props: ConversationTranscriptProps) {
  return (
    <ReadingStateScope id={props.draftSystemMessageScope ?? systemMessageScope(props.state.projectId ?? '', props.navigationId ?? props.state.conversationId)}>
      <ConversationTranscriptContent {...props} />
    </ReadingStateScope>
  );
}

/** 离开会话时只记录阅读锚点和最新条目标识，不复制消息正文。 */
interface TranscriptReadingPosition {
  /** 可见条目在容器内的像素偏移。 */
  anchor: TranscriptViewportAnchor;
  /** 离开时最新消息的稳定身份。 */
  latestItem: string;
  /** 深历史锚点所属轮次，空值表示没有可补读轮次。 */
  turnId: string | null;
}

/** 渲染会话正文、渐进资源、完整目录和历史定位。 */
function ConversationTranscriptContent(props: ConversationTranscriptProps) {
  /** 保留槽位位于后台时暂停视口测量、观察器与非首屏补读。 */
  const retainedVisible = useContext(ConversationVisibilityContext);
  /** 只保存手动翻阅的历史位置；没有记录时直接跟随最新消息。 */
  const savedReading = useReadingSnapshot<TranscriptReadingPosition>('viewport');
  /** 首次恢复的目标不随本次阅读过程中的保存而变化。 */
  const initialReading = useRef(savedReading.current).current;
  /** 产品会话隔离待确认消息，子线程只读投影不接管主会话写入。 */
  const systemScope = props.draftSystemMessageScope ?? systemMessageScope(props.state.projectId ?? '', props.state.conversationId);
  /** 补写中的消息与权威回执共享身份。 */
  const pendingSystemMessages = useConversationSystemMessages(systemScope, props.onSaveSystemMessage, props.state.systemMessages);
  /** 恢复中的待确认记录覆盖同身份旧状态，但不复制一条消息。 */
  const systemMessages = useMemo(
    () => [
      ...new Map<string, ConversationSystemMessageInput & { transcript?: ConversationTranscriptEnvelope }>([
        ...Object.values(props.state.systemMessages ?? {}).map((message) => [message.id, message] as const),
        ...pendingSystemMessages.map((message) => [message.id, { ...props.state.systemMessages?.[message.id], ...message, recoveredAt: props.state.systemMessages?.[message.id]?.recoveredAt ?? message.recoveredAt }] as const),
      ]).values(),
    ],
    [props.state.systemMessages, pendingSystemMessages],
  );
  /** 首次失败捕获最近的真实正文位置，系统消息自身不成为锚点。 */
  useEffect(() => {
    const latest = Object.values(props.state.items)
      .filter((item) => (item.type === 'userMessage' || item.type === 'agentMessage') && item.transcript?.placement.order != null)
      .sort((left, right) => left.transcript!.placement.order! - right.transcript!.placement.order!)
      .at(-1);
    setSystemMessageAnchor(systemScope, latest?.transcript?.placement.entryId ?? null);
  }, [systemScope, props.state.items]);
  /** 导航和预览共用会话外壳，不被正文滚动裁切。 */
  const shellRef = useRef<HTMLDivElement | null>(null);
  /** 悬浮底栏当前占用的像素高度，供尾台与已读视口判定扣除。 */
  const dockClearanceRef = useRef(0);
  /** 显式跳转目标先加入虚拟列表，挂载后再校准。 */
  const [navigationTargetKey, setNavigationTargetKey] = useState<string | null>(null);
  /** 仅在阅读位置跨过发言时更新当前刻度。 */
  const [activeNavigationKey, setActiveNavigationKey] = useState<string | null>(null);
  /** 跳转读取失败留在当前工作面，不覆盖正文错误状态。 */

  /** 连续点击和会话切换后，旧读取错误不能覆盖当前目标。 */
  const navigationRequestRef = useRef(0);
  const containerRef = useRef<HTMLElement | null>(null);
  const latestContentMarkerRef = useRef<HTMLSpanElement | null>(null);
  /** 第 2/N 轮发送时的动态尾部舞台占位，随内容生长逐帧等量收缩。 */
  const tailSpacerRef = useRef<HTMLDivElement | null>(null);
  /** 当前顶部锚定舞台锁定的用户消息行键，切换会话或冷加载时清空。 */
  const stagedUserRowKeyRef = useRef<string | null>(null);
  /** 临界阻尼弹簧平滑滚动状态，用户手滚时 0ms 立即取消；followBottom=true 时每帧追踪最新底高。 */
  const scrollSpringRef = useRef<{ val: number; vel: number; target: number; omega: number; followBottom: boolean; lastTs: number; raf: number } | null>(null);
  const latestPositionFrameRef = useRef<number | null>(null);
  const latestPositionFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPositionConvergenceRequestedRef = useRef(false);
  const maintainLatestPositionRef = useRef<() => void>(() => undefined);
  const latestVisibilityFrameRef = useRef<number | null>(null);
  const readingRowFrameRef = useRef<number | null>(null);
  const lastReportedLatestVisibilityRef = useRef<boolean | null>(null);
  /** 前一帧确认的正文轮次，用于同一位置上结果更新后重新上报。 */
  const lastReportedAttentionTurnRef = useRef<string | null>(null);
  /** 当前要确认的轮次和对应的真实结果行。 */
  const attentionTargetRef = useRef<{ turnId: string | null; rowKey: string | null; waiting: boolean }>({ turnId: null, rowKey: null, waiting: false });
  /** 加载占位和读取失败不能作为正文已查看的证据。 */
  const latestContentReadyRef = useRef(false);
  const latestVisibilityCallbackRef = useRef(props.onLatestContentVisibilityChange);
  latestVisibilityCallbackRef.current = props.onLatestContentVisibilityChange;
  /** 到达顶部再加载历史时，记录前插前的阅读点和分页游标。 */
  const historyPrependAnchorRef = useRef<(TranscriptViewportAnchor & { frozenCursor: string }) | null>(null);
  /** 显式开合过程时保持按钮的屏内位置，单位为 CSS 像素。 */
  const pendingProcessAnchorRef = useRef<{ trigger: HTMLButtonElement; top: number } | null>(null);
  const previousTurnIdRef = useRef<string | null>(null);
  const activeTurnTrackingInitializedRef = useRef(false);
  const scrollController = useThreadScrollController(initialReading ? 'static' : 'user_follow');
  const [returnToLatestVisible, setReturnToLatestVisible] = useState(false);
  const [historyPagingGate, setHistoryPagingGate] = useState<{ conversationId: string | null; positioned: boolean; userIntent: boolean }>({ conversationId: null, positioned: false, userIntent: false });
  const [historyPagingRequestedConversationId, setHistoryPagingRequestedConversationId] = useState<string | null>(null);
  const [historySentinelIntersection, setHistorySentinelIntersection] = useState<{ conversationId: string | null; intersecting: boolean }>({ conversationId: null, intersecting: false });
  const [completedAnnouncement, setCompletedAnnouncement] = useState<{ key: string; text: string } | null>(null);
  const completedAnnouncementTrackerRef = useRef<CompletedItemAnnouncementTracker>({ hydrated: false, lastCompletedKey: null });
  const positionedConversationIdRef = useRef<string | null>(null);
  /** 首次布局恢复阅读位置后即显示正文，后续行高变化沿用有界贴底校准。 */
  const [historyPositioned, setHistoryPositioned] = useState(false);
  /** 本地首发一旦已显示，后续历史接管也不能重新播放整段淡入。 */
  const initialLocalSubmissionRef = useRef(false);
  /** 冷读取等待正文；本地创建和读取失败仍可展示已有消息与恢复入口。 */
  const canRevealHistoryRef = useRef(false);
  const trackedUserMessageRef = useRef<{ conversationId: string | null; key: string | null; initialized: boolean }>({ conversationId: null, key: null, initialized: false });
  const awaitingReplyMessageIdsRef = useRef<Set<string>>(new Set());
  const awaitingReplyConversationIdRef = useRef<string | null>(null);
  const trackedLocalSubmissionRef = useRef<{ conversationId: string | null; revision: number }>({ conversationId: null, revision: 0 });
  /** 实时过程跨 key 切换为 completed 入口时，保留上一帧活体流快照与高度以完成 240ms 平滑收口和信标交接。 */
  const liveHandoffByTurnRef = useRef<Map<string, { node: ReactNode; height: number }>>(new Map());
  const liveHeaderSeenTurnsRef = useRef<Set<string>>(new Set());
  const completedHandoffConsumedRef = useRef<Set<string>>(new Set());
  /** 本地点击发送时若新用户行尚未入列，记录旧末行键并在新行挂载当帧再触发顶锚，避免先回弹到上一轮。 */
  const pendingStageBaselineKeyRef = useRef<string | null>(null);
  const userScrollIntentRef = useRef(false);
  const userScrollPointerActiveRef = useRef(false);
  const userScrollIntentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const automaticResourceLoadAttemptRef = useRef<string | null>(null);
  const [rowExpansionOverrides, setRowExpansionOverrides] = useReadingState<ReadonlyMap<string, boolean>>('expanded-rows', () => new Map());
  const [focusedRowKey, setFocusedRowKey] = useState<string | null>(null);
  const [historyAnchorRowKey, setHistoryAnchorRowKey] = useState<string | null>(null);
  /** 保留当前阅读行的 DOM，让浏览器在虚拟窗口重算后仍能找到正文。 */
  const [readingRowKey, setReadingRowKey] = useState<string | null>(initialReading?.anchor.rowKey ?? null);
  const historyPagingArmed = historyPagingGate.conversationId === props.state.conversationId && historyPagingGate.positioned && historyPagingGate.userIntent;
  const historyPagingRequested = historyPagingRequestedConversationId === props.state.conversationId;
  const historySentinelIntersecting = historySentinelIntersection.conversationId === props.state.conversationId && historySentinelIntersection.intersecting;
  const armHistoryPaging = useCallback(() => {
    const conversationId = props.state.conversationId;
    setHistoryPagingGate((current) => {
      if (current.conversationId !== conversationId || !current.positioned || current.userIntent) return current;
      return { ...current, userIntent: true };
    });
  }, [props.state.conversationId]);
  /** 同步用户滚动意图到容器 DOM 属性，在 180ms 惯性期内保留浏览器原生滚动锚定且不触发重渲染。 */
  const setUserScrollIntent = useCallback((active: boolean) => {
    userScrollIntentRef.current = active;
    const container = containerRef.current;
    if (!container) return;
    if (active) container.dataset.userScrolling = 'true';
    else delete container.dataset.userScrolling;
  }, []);
  const scheduleUserScrollIntentEnd = useCallback(() => {
    if (userScrollIntentTimerRef.current) clearTimeout(userScrollIntentTimerRef.current);
    userScrollIntentTimerRef.current = setTimeout(() => {
      userScrollIntentTimerRef.current = null;
      if (!userScrollPointerActiveRef.current) {
        setUserScrollIntent(false);
        if (scrollController.getState().mode !== 'static') maintainLatestPositionRef.current();
      }
    }, userScrollIntentIdleMs);
  }, [scrollController, setUserScrollIntent]);
  const cancelScrollSpring = useCallback(() => {
    if (!scrollSpringRef.current) return;
    cancelAnimationFrame(scrollSpringRef.current.raf);
    scrollSpringRef.current = null;
  }, []);
  const beginUserScrollIntent = useCallback(
    (pointerActive = false) => {
      cancelScrollSpring();
      setUserScrollIntent(true);
      if (pointerActive) {
        userScrollPointerActiveRef.current = true;
        if (userScrollIntentTimerRef.current) clearTimeout(userScrollIntentTimerRef.current);
        userScrollIntentTimerRef.current = null;
        return;
      }
      scheduleUserScrollIntentEnd();
    },
    [cancelScrollSpring, scheduleUserScrollIntentEnd, setUserScrollIntent],
  );
  const finishUserScrollPointerIntent = useCallback(() => {
    if (!userScrollPointerActiveRef.current) return;
    userScrollPointerActiveRef.current = false;
    scheduleUserScrollIntentEnd();
  }, [scheduleUserScrollIntentEnd]);
  const clearUserScrollIntent = useCallback(() => {
    setUserScrollIntent(false);
    userScrollPointerActiveRef.current = false;
    if (userScrollIntentTimerRef.current) clearTimeout(userScrollIntentTimerRef.current);
    userScrollIntentTimerRef.current = null;
  }, [setUserScrollIntent]);
  const updateHistorySentinelIntersection = useCallback((intersecting: boolean) => setHistorySentinelIntersection({ conversationId: props.state.conversationId, intersecting }), [props.state.conversationId]);
  const activeTurnId = props.historyOnly ? null : props.state.activeTurnId;
  /** 原始思考条目由轮次状态维护，最终展示还需对照当前可见正文顺序筛选。 */
  const rawReasoningItem = props.state.currentReasoningItem?.turnId === activeTurnId ? props.state.currentReasoningItem : null;
  /** 正文先接管首帧；完整目录只能在已有可见历史后渐进读取。 */
  const historyHydrated = props.transcriptHydrated ?? props.state.snapshot !== null;
  /** 本地首发已经有正文，不等历史读取或后台定位循环才向用户显示。 */
  const hasLocalSubmission = !historyHydrated && props.state.itemOrder.some((key) => props.state.items[key]?.optimistic && itemRole(props.state.items[key]!) === 'user');
  if (!historyPositioned && hasLocalSubmission) initialLocalSubmissionRef.current = true;
  /** 本地首帧直接可见；定位完成后保持可见，不随服务端身份接管重新隐藏。 */
  const historyReady = historyPositioned || hasLocalSubmission;
  /** 首帧计时以真实正文就绪为准，保留界面重新切回前台时也立即记录，不等待后台快照请求。 */
  useLayoutEffect(() => {
    if (retainedVisible && historyReady && historyHydrated && props.state.projectId && props.state.conversationId) markConversationNavigationRenderReady(props.state.projectId, props.state.conversationId);
  }, [retainedVisible, historyReady, historyHydrated, props.state.projectId, props.state.conversationId]);
  /** 最新轮次取实时状态，不能等待旧首屏快照刷新后才开放重试。 */
  const latestTurn = useMemo(
    () =>
      Object.values(props.state.turnsByProviderId)
        .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
        .at(-1),
    [props.state.turnsByProviderId],
  );
  const queuedSubmissions = useMemo(() => visibleQueuedSubmissions(props.state.queue), [props.state.queue]);
  /** 正文与排队卡片使用同一轮次状态；接管的提交不能同时出现在会话时间线。 */
  const composerQueue = useMemo(
    () => (props.composerQueueVisible === false ? [] : composerQueuedSubmissions(props.state)),
    [props.composerQueueVisible, props.state.activeTurnId, props.state.itemOrder, props.state.items, props.state.queue, props.state.snapshot?.providerState, props.state.terminalTurnIds],
  );
  /** 稳定提交身份覆盖冷开时由持久 submission 重建的本地消息。 */
  const composerQueueSubmissionIds = useMemo(() => new Set(composerQueue.map((submission) => submission.id)), [composerQueue]);
  /** 客户端消息身份覆盖首次提交后尚未取得本地提交身份的乐观消息。 */
  const composerQueueClientUserMessageIds = useMemo(() => new Set(composerQueue.map((submission) => submission.clientUserMessageId).filter((value): value is string => Boolean(value))), [composerQueue]);
  /** 引导、失败和恢复项仍由时间线承载，只有普通等待项进入输入框卡片。 */
  const transcriptQueuedSubmissions = useMemo(() => {
    const entries = [...queuedSubmissions.filter((submission) => !composerQueueSubmissionIds.has(submission.id)), ...(props.state.queue?.recoveredSubmissions ?? [])];
    const pending = props.state.pendingDraftReturn;
    if (!pending || entries.some((submission) => submission.id === pending.submission.id)) return entries;
    /** 队列先消失只说明快照较新，本地取回条目仍显示直到原命令回执到达。 */
    return [
      ...entries,
      {
        ...pending.submission,
        position: entries.length + 1,
        status: 'failed',
        pausedReason: null,
        composerDraft: pending.draft,
        attachments: [...pending.composerAttachments, ...(pending.browserSubmission?.attachments ?? [])],
        ...(pending.browserSubmission ? { browserComments: pending.browserSubmission.comments } : {}),
        conversationContext: pending.contextDraft,
      },
    ];
  }, [composerQueueSubmissionIds, props.state.pendingDraftReturn, props.state.queue?.recoveredSubmissions, queuedSubmissions]);
  /** 新沟通消息形成过程边界；工具增量和旧历史补页不重复读取目录。 */
  const latestNavigationMessage = props.state.itemOrder.map((key) => props.state.items[key]).findLast((item) => item && ['user', 'assistant', 'commentary'].includes(itemRole(item)) && normalizeItemType(item.type) !== 'reasoning');
  /** 只观察最新发言的身份与结束状态，活动轮次同时跟进模型请求计数以补齐阶段账单。 */
  const navigationRefreshKey = `${props.state.transportState}:${latestNavigationMessage?.clientUserMessageId ?? latestNavigationMessage?.itemId ?? ''}:${latestNavigationMessage?.status ?? ''}:${props.state.activeTurnId ? (props.state.sessionMetrics?.activity.modelRequestCount ?? 0) : ''}:${Object.entries(
    props.state.terminalTurnIds,
  )
    .map(([id, status]) => `${id}:${status}`)
    .join('|')}:${props.state.pendingRequests
    .filter(isAnsweredUserInputRequest)
    .map((request) => `${request.id}:${request.resolvedAt}`)
    .join('|')}`;
  /** 首次打开待正文首帧落位后再请求全历史目录，避免与首屏快照争抢单线程服务。 */
  const [navigationArmed, setNavigationArmed] = useState(false);
  useEffect(() => {
    if (!historyHydrated || !retainedVisible) return;
    if (navigationArmed) return;
    const frame = requestAnimationFrame(() => setNavigationArmed(true));
    return () => cancelAnimationFrame(frame);
  }, [historyHydrated, navigationArmed, retainedVisible]);
  /** 完整目录覆盖深历史，但不能与首屏正文争抢 Core 的同步读取。 */
  const navigation = useConversationNavigation({ scopeKey: props.state.conversationId, refreshKey: navigationRefreshKey, load: historyHydrated && navigationArmed ? props.onLoadNavigation : undefined });
  useEffect(() => {
    if (!navigation.error) return;
    /** 后台目录失败只写诊断，不能打断已加载正文的阅读。 */
    const diagnostic = `会话目录后台读取失败。\n会话：${props.state.conversationId}\n${redactUserFacingErrorDetails(navigation.error)}`;
    console.warn('[Zeus runtime]', diagnostic);
    window.zeus?.reportRendererRuntimeError?.(diagnostic);
  }, [navigation.error, props.state.conversationId]);
  /** 内容批次复用已建立的输入、阶段和父组索引。 */
  const previousProjection = useRef<TranscriptProjection | null>(null);
  /** 会话轮次和 Provider 轮次都可能出现在不同历史入口。 */
  const knownHandoffTurnIds = useMemo(() => {
    const ids = new Set(props.operationHandoffTurnIds ?? []);
    for (const turn of Object.values(props.state.turnsByProviderId)) {
      if (!turn.operationHandoff && !ids.has(turn.id) && !(turn.providerTurnId && ids.has(turn.providerTurnId))) continue;
      ids.add(turn.id);
      if (turn.providerTurnId) ids.add(turn.providerTurnId);
    }
    return ids;
  }, [props.operationHandoffTurnIds, props.state.turnsByProviderId]);
  const projectionContext = [
    navigation.snapshot?.processGroups,
    props.state.conversationId,
    props.state.itemOrder,
    props.state.activeTurnId,
    props.state.conversationState,
    props.state.queue,
    props.state.pendingDraftReturn,
    props.state.pendingRequests,
    props.state.planImplementationRequests,
    props.state.terminalTurnIds,
    props.state.turnsByProviderId,
    props.state.snapshot?.snapshotV2,
    props.state.snapshot?.providerState,
    props.historyOnly,
    props.composerQueueVisible,
    props.projectPersistedPlans,
    props.creationStatus,
    knownHandoffTurnIds,
  ];
  const contentProjection = updateTranscriptProjection(previousProjection.current, props.state, projectionContext);
  const persistedItems = useMemo(
    () =>
      contentProjection?.items ??
      coalesceTranscriptUserMessages(
        props.state.itemOrder
          .map((key) => props.state.items[key])
          .filter(
            (entry): entry is NativeSessionItemBuffer =>
              Boolean(entry) &&
              (!props.historyOnly || !entry.optimistic) &&
              isVisibleTranscriptItem(entry) &&
              isFormalPlanTranscriptItem(entry, props.state) &&
              !isComposerQueuedUserItem(entry, composerQueueSubmissionIds, composerQueueClientUserMessageIds),
          )
          .map((entry) => (knownHandoffTurnIds.has(entry.turnId) && isFinalAnswerItem(entry) ? { ...entry, payload: { ...entry.payload, operationHandoff: true } } : entry)),
      ),
    [composerQueueClientUserMessageIds, composerQueueSubmissionIds, knownHandoffTurnIds, props.historyOnly, props.state.activeTurnId, props.state.itemOrder, props.state.items, props.state.planImplementationRequests],
  );
  const queuedSubmissionItems = useMemo(() => projectQueuedSubmissionItems(props.state, transcriptQueuedSubmissions, persistedItems), [persistedItems, props.state.conversationId, props.state.providerThreadId, transcriptQueuedSubmissions]);
  /** 历史补页、正文补载和连接状态变化不算新消息。 */
  const latestReadingItem = persistedItems.at(-1);
  /** 只比较最新消息身份，避免有界快照的文本长度影响位置恢复。 */
  const latestReadingSignature = latestReadingItem?.key ?? '';
  const projectedItems = useMemo(() => {
    if (contentProjection) return contentProjection.items;
    // 已确认消息沿用历史时间；仍在排队的补充留在记录末尾，避免切换后藏到旧回复上方。
    const durableItems = [...persistedItems, ...queuedSubmissionItems];
    return orderTranscriptItemsWithQueue(props.projectPersistedPlans ? projectPersistedTurnPlans(props.state, durableItems) : durableItems, props.state.queue);
  }, [
    persistedItems,
    props.projectPersistedPlans,
    props.state.conversationId,
    props.state.planImplementationRequests,
    props.state.providerThreadId,
    props.state.queue,
    props.state.snapshot?.snapshotV2,
    props.state.terminalTurnIds,
    props.state.turnsByProviderId,
    queuedSubmissionItems,
  ]);
  const collapsedErrorItems = useMemo(() => contentProjection?.items ?? collapseRepeatedErrorItems(projectedItems), [projectedItems]);
  const transcriptItems = useMemo(
    () =>
      contentProjection?.items ??
      collapsedErrorItems.filter((item) => {
        if (itemRole(item) === 'error') {
          /** 轮次失败卡只有在覆盖同一原因时才接管行内错误。 */
          const turn = turnByAnyIdentity(props.state.turnsByProviderId, item.turnId);
          if (turn?.status === 'failed' && turn.error && (turn.error.code !== 'ZEUS_MODEL_RESPONSE_RETRYING' || turn.id === latestTurn?.id)) {
            // 旧的轮次错误条目已经有终态表示，只有独立的运行警告需要核对诊断。
            if (item.payload.processKind !== 'warning') return false;
            /** 同一原因需要有实际内容，空诊断不能彼此替代。 */
            const reason = transcriptErrorFingerprint(visibleThreadItemError(item));
            if (reason && reason === transcriptErrorFingerprint(turn.error)) return false;
          }
        }
        // rollout 恢复项只承担缺失 server request 时的内容展示。真实请求一旦到达，
        // 无论仍在等待还是已经回答，都由带当前世代权限的请求投影接管。
        if (isRecoveredRequestUserInputItem(item) && props.state.pendingRequests.some((request) => authoritativeRequestMatchesRecoveredItem(request, item))) return false;
        return true;
      }),
    [collapsedErrorItems, latestTurn, props.state.pendingRequests, props.state.turnsByProviderId],
  );
  // 原始思考摘要完整保留在会话状态中；会话记录的当前态选择统一交给行投影处理。
  const items = transcriptItems;
  /** 实时条目自带已接纳的标记，旧历史使用持久子会话的父轮次。 */
  const handoffTurnIds = useMemo(() => new Set([...knownHandoffTurnIds, ...items.filter((item) => item.payload.operationHandoff === true).map((item) => item.turnId)]), [items, knownHandoffTurnIds]);
  /** 子任务活动与主模型的 Provider 轮次使用各自的真实状态。 */
  const activeOperation = props.subagents?.find((agent) => agent.parentTurnId && agent.operation && !agent.startupBlock && !agent.dispatchUnconfirmed && activeNativeSubagentStatuses.has(agent.status));
  /** 原生和本地的轮次编号归到同一组，派发完成的成员仍保留。 */
  const subagentsByTurn = useMemo(() => {
    const groups = new Map<string, NativeSubagentSummary[]>();
    for (const agent of props.subagents ?? []) {
      const turns = new Set<string>();
      for (const id of [agent.parentTurnId, props.spawnTurnByThread?.get(agent.id)]) {
        if (id) turns.add(turnByAnyIdentity(props.state.turnsByProviderId, id)?.id ?? id);
      }
      for (const turnId of turns) {
        const group = groups.get(turnId);
        if (group) group.push(agent);
        else groups.set(turnId, [agent]);
      }
    }
    return groups;
  }, [props.subagents, props.spawnTurnByThread, props.state.turnsByProviderId]);
  /** 隐藏的结果提交尚未派发时，仍处于本次操作的接续阶段。 */
  const operationReturnPending = props.state.queue?.submissions.some(
    (submission) => submission.internalOperation === true && submission.clientUserMessageId?.startsWith('automation-result:') && (submission.status === 'queued' || submission.status === 'dispatching'),
  );
  const waitingForOperation = props.operationAgentRunning === true || Boolean(activeOperation) || operationReturnPending === true;
  const latestTurnId = latestTurn?.providerTurnId ?? latestTurn?.id;
  const pendingOperationTurnId = activeOperation?.parentTurnId ?? (waitingForOperation && latestTurnId && handoffTurnIds.has(latestTurnId) ? latestTurnId : undefined);
  const pendingOperationTurn = pendingOperationTurnId ? turnByAnyIdentity(props.state.turnsByProviderId, pendingOperationTurnId) : undefined;
  /** 同一个父轮次可能以本地编号或 Provider 编号出现在摘要中。 */
  const operationProcessingLabel = props.language === 'zh-CN' ? '处理中' : 'Processing';
  const isPendingOperationTurn = (turnId: string): boolean =>
    Boolean(waitingForOperation && pendingOperationTurnId && (turnId === pendingOperationTurnId || turnId === pendingOperationTurn?.id || turnId === pendingOperationTurn?.providerTurnId));
  canRevealHistoryRef.current = historyHydrated || !props.historyLoading;
  latestContentReadyRef.current = historyPositioned && historyHydrated && !props.historyLoading && props.state.transportState === 'ready';
  const enteringItemIds = useNewItemMotionIds(
    // 空的助手事件尚无正文可展示；首段文字或资源到达时才启动已有入场动效。
    items.filter((item) => !['assistant', 'commentary'].includes(itemRole(item)) || Boolean(transcriptItemText(item, props.language).trim()) || item.resources.length > 0).map((item) => item.key),
    newItemMotionDurationMs,
    historyHydrated,
    // 本地发送和实时回执共用同一入场资格；历史首次水合仍由动效钩子建立基线。
    [...(props.state.transcriptLiveItemKeys ?? []), ...items.filter((item) => item.optimistic).map((item) => item.key)],
  );
  /** 输入样式也承载智能体来信，不能把后台来信当作当前用户发送。 */
  const lastUserItem = [...items].reverse().find((entry) => `${entry.type}`.toLocaleLowerCase().includes('user'));
  /** 可见输入身份仍用于消息样式和动画。 */
  const lastUserKey = lastUserItem?.key;
  /** 远程指令沿用当前滚动模式，保留静态阅读位置。 */
  const lastInputFromAgent = Boolean(lastUserItem?.payload.subagentInput);
  const answeredRequests = useMemo(() => props.state.pendingRequests.filter(isAnsweredUserInputRequest), [props.state.pendingRequests]);
  // 当前状态始终读取完整会话事件，不受活动列表的展示筛选影响。
  const activeStatusKind = transcriptRunStatus(props.state);
  // 创建中的会话尚未建立真实轮次时，由连接提示承担当前进度。
  const creatingSession = props.creationStatus?.state === 'creating' || props.creationStatus?.state === 'retrying';
  // 创建失败时保留创建错误，不再显示独立运行状态。
  const creationFailed = props.creationStatus?.state === 'failed';
  // 本地创建工作面使用合成轮次保持可交互；只有权威快照里的轮次才能接管创建进度。
  const realTurnStarted = Boolean(activeTurnId && props.state.snapshot);
  // 创建期只保留一个主进度；失败原因已归属原消息时不再追加创建错误。
  const showCreationStatus = Boolean(props.creationStatus) && !(creatingSession && realTurnStarted) && !(creationFailed && items.some((item) => item.optimistic && item.payload.taskPushLayout && hasScopedDeliveryFailure(item)));
  /** 占位、动效和正文操作共用实际显示的运行状态，不再单独推断思考阶段。 */
  const showActiveStatus = !props.historyOnly && Boolean(activeStatusKind) && !creationFailed && !(creatingSession && !realTurnStarted);
  /** 可见助手正文接管末尾时，屏蔽早于它的旧思考和底部执行占位。 */
  const activeStatusPresentation = useMemo(
    () => resolveActiveStatusPresentation(props.state.itemOrder, props.state.turnsByProviderId, items, activeTurnId, activeStatusKind, rawReasoningItem),
    [activeStatusKind, activeTurnId, items, props.state.itemOrder, props.state.turnsByProviderId, rawReasoningItem],
  );
  const currentReasoningItem = activeStatusPresentation.reasoningItem;
  const backgroundOperationCount = activeStatusPresentation.backgroundOperationCount;
  const showBottomActiveStatus = showActiveStatus && !activeStatusPresentation.hideStatus;
  // 只筛选底部已承载的同轮进行中整理；完成、失败、历史及其他活动继续参与原有投影。
  const transcriptRows = useMemo(() => {
    if (contentProjection) return contentProjection.rows;
    // 此列表仅用于生成可见行，原始条目及身份不做删除或合并。
    const visibleItems = showActiveStatus && activeStatusKind === 'compacting' ? items.filter((item) => item.turnId !== activeTurnId || normalizeItemType(item.type) !== 'contextcompaction' || item.status !== 'in_progress') : items;
    return reuseTranscriptRows(previousProjection.current?.rows ?? [], projectTranscriptRows(visibleItems, answeredRequests, activeTurnId, props.historyOnly, props.state.terminalTurnIds));
  }, [activeStatusKind, activeTurnId, answeredRequests, items, props.historyOnly, props.state.terminalTurnIds, showActiveStatus]);
  const processAvailableTurnIds = useMemo(() => availableTurnProcessIds(props.state.snapshot), [props.state.snapshot?.snapshotV2]);
  /** 完整目录按轮次汇总已落库的操作，历史明细尚未展开也能显示总数。 */
  const operationCountsByTurn = useMemo(() => {
    const counts = new Map<string, number>();
    for (const group of navigation.snapshot?.processGroups ?? []) {
      const total = (counts.get(group.turnId) ?? 0) + group.itemCount;
      counts.set(group.turnId, total);
      if (group.providerTurnId) counts.set(group.providerTurnId, total);
    }
    return counts;
  }, [navigation.snapshot?.processGroups]);
  const closedTurnChangeSetIds = useMemo(() => availableClosedTurnChangeSetIds(props.state.snapshot), [props.state.snapshot?.snapshotV2]);
  const baseTurnRows = useMemo(
    () =>
      contentProjection?.turnRows ??
      reuseTranscriptTurnRows(previousProjection.current?.turnRows ?? [], projectTranscriptTurnRows(transcriptRows, activeTurnId, props.state.terminalTurnIds, processAvailableTurnIds, navigation.snapshot?.processGroups)),
    [activeTurnId, processAvailableTurnIds, props.state.terminalTurnIds, transcriptRows, navigation.snapshot?.processGroups],
  );
  previousProjection.current = contentProjection ?? createTranscriptProjection(props.state, projectionContext, items, transcriptRows, baseTurnRows);

  /** 真实投影提供已加载身份，目录只补齐缺失历史。 */
  const liveNavigationEntries = useMemo(() => transcriptNavigationEntries(baseTurnRows, props.state), [baseTurnRows, props.state.turnsByProviderId, props.state.terminalTurnIds]);
  /** 摘录不变时复用目录，流式长正文不会反复刷新全部刻度。 */
  const previousNavigationEntriesRef = useRef<TranscriptNavigationEntry[]>([]);
  /** 目录与实时发送按稳定身份合并。 */
  const navigationEntries = useMemo(() => {
    /** 所有成员均为标量字段，字段比较不读取正文。 */
    const next = mergeNavigationEntries(navigation.snapshot?.entries ?? [], liveNavigationEntries, (entry) => {
      /** 逐轮完整读取或覆盖开场的连续尾页才代表历史完整，用户气泡不能代替此判断。 */
      const paging = props.state.snapshot?.v2Paging;
      const turnPage = paging?.historyByTurn?.[entry.providerTurnId ?? entry.turnId] ?? paging?.historyByTurn?.[entry.turnId];
      return Boolean((turnPage?.loaded && !turnPage.hasMore) || (paging?.history.oldestLoadedSequence != null && paging.history.oldestLoadedSequence <= entry.sequence));
    });
    /** 保持旧对象以隔离刻度与正文的刷新频率。 */
    const previous = previousNavigationEntriesRef.current;
    if (next.length === previous.length && next.every((entry, index) => Object.keys(entry).every((key) => entry[key as keyof TranscriptNavigationEntry] === previous[index]?.[key as keyof TranscriptNavigationEntry]))) return previous;
    previousNavigationEntriesRef.current = next;
    return next;
  }, [navigation.snapshot, liveNavigationEntries, props.state.snapshot?.v2Paging]);
  /** 普通发言和已提交答题卡合计至少两次互动才显示刻度，单次互动保留原生滚动。 */
  const showNavigation = Boolean(props.onLoadNavigation && navigation.snapshot && navigationEntries.length > 1);
  /** 失败记录与历史占位一同进入时间线，后续发言不能越过已发生的错误。 */
  const turnRows = useMemo(
    () => projectSystemMessageRows(projectTranscriptFailureRows(props.onLoadNavigation ? projectNavigationRows(baseTurnRows, navigationEntries) : baseTurnRows, props.state.turnsByProviderId), systemMessages, props.draftFirstSubmittedAt),
    [baseTurnRows, navigationEntries, props.onLoadNavigation, props.state.turnsByProviderId, systemMessages, props.draftFirstSubmittedAt],
  );
  /** 回执以本轮结果为准。失败或没有正文的轮次使用实际可见的过程结果。 */
  const attentionTurnId = props.onLatestContentVisibilityChange ? (props.attentionTurnId ?? latestTurn?.providerTurnId ?? latestTurn?.id ?? null) : null;
  /** 审批和待答问题以正文末尾是否可见为准。 */
  const attentionTurn = attentionTurnId ? turnByAnyIdentity(props.state.turnsByProviderId, attentionTurnId) : undefined;
  const attentionWaiting = attentionTurn?.status === 'waiting';
  const attentionRowKey = useMemo(() => {
    if (!attentionTurnId) return null;
    /** 现场数据可能以 Provider 轮次或持久轮次标识同一条正文。 */
    const matchingRows = turnRows.filter((row) => {
      const rowTurnId = transcriptTurnRowTurnId(row);
      return rowTurnId !== null && (rowTurnId === attentionTurnId || rowTurnId === attentionTurn?.id || rowTurnId === attentionTurn?.providerTurnId);
    });
    return (
      (
        matchingRows.findLast((row) => row.kind === 'turn_failure' || (row.kind === 'item' && isTurnCompletionOutputItem(row.item) && (transcriptItemText(row.item).trim() || row.item.resources.length > 0))) ??
        matchingRows.findLast((row) => row.kind === 'turn_work' && !row.live)
      )?.key ?? null
    );
  }, [attentionTurnId, attentionTurn?.id, attentionTurn?.providerTurnId, turnRows]);
  attentionTargetRef.current = { turnId: attentionTurnId, rowKey: attentionRowKey, waiting: attentionWaiting };
  /** 任意正文行映射到其前方最近一次用户发言，长回答内滚动也能维持当前刻度。 */
  const navigationKeyByRow = useMemo(() => {
    /** 目录身份同时标记已加载行与未加载占位。 */
    const keys = new Set(navigationEntries.map((entry) => entry.rowKey));
    /** 按正文顺序仅构建一次映射，滚动时不用遍历完整历史。 */
    const result = new Map<string, string>();
    /** 首屏可能从某轮回答中途开始，默认对应目录首项。 */
    let current = navigationEntries[0]?.rowKey;
    for (const row of turnRows) {
      if (keys.has(row.key)) current = row.key;
      if (current) result.set(row.key, current);
      /** 过程之后的答复对应其中最后一张答题卡。 */
      if (row.kind === 'turn_work') current = navigationEntries.filter((entry) => entry.parentRowKey === row.key).at(-1)?.rowKey ?? current;
    }
    return result;
  }, [turnRows, navigationEntries]);
  const defaultExpandedRowKeys = useMemo(() => defaultExpandedTurnProcessKeys(baseTurnRows, props.state.turnsByProviderId, props.state.terminalTurnIds), [props.state.terminalTurnIds, props.state.turnsByProviderId, baseTurnRows]);
  const expandedRowKeys = useMemo(() => {
    const expanded = new Set(defaultExpandedRowKeys);
    for (const [rowKey, open] of rowExpansionOverrides) {
      if (open) expanded.add(rowKey);
      else expanded.delete(rowKey);
    }
    return expanded;
  }, [defaultExpandedRowKeys, rowExpansionOverrides]);
  /** 文本变化不重建虚拟窗口键数组。 */
  const previousTurnRowKeys = useRef<string[]>([]);
  const turnRowKeys = useMemo(() => {
    const previous = previousTurnRowKeys.current;
    if (previous.length === turnRows.length && turnRows.every((row, index) => row.key === previous[index])) return previous;
    return (previousTurnRowKeys.current = turnRows.map((row) => row.key));
  }, [turnRows]);
  const turnRowsByKey = useMemo(() => new Map(turnRows.map((row) => [row.key, row])), [turnRows]);
  /** 深历史不一定在首屏快照中；按原轮次补回后才恢复锚点。 */
  const [readingTurnLoaded, setReadingTurnLoaded] = useState(false);
  /** 按需补读不随普通正文重绘重新发起。 */
  const loadReadingTurn = useStableOptionalCallback(props.onLoadNavigationTurn);
  /** 只为静态历史阅读补回缺失锚点；跟随最新消息时无需恢复旧位置。 */
  const readingTurnMissing = Boolean(
    historyHydrated &&
    !positionedConversationIdRef.current &&
    !props.searchTurnNavigation?.target.turnId &&
    initialReading?.turnId &&
    initialReading.latestItem === latestReadingSignature &&
    initialReading.anchor.rowKey &&
    !turnRowsByKey.has(initialReading.anchor.rowKey) &&
    !readingTurnLoaded,
  );
  // 原锚点补读完成前不展示错误的默认位置。
  if (readingTurnMissing && loadReadingTurn) canRevealHistoryRef.current = false;
  useEffect(() => {
    if (!readingTurnMissing || !initialReading?.turnId || !loadReadingTurn) return;
    /** 切走后不再把迟到回执写入已卸载视图。 */
    let active = true;
    void loadReadingTurn(initialReading.turnId)
      .catch((error) => {
        // 正文恢复失败归属原轮次，目录刷新成功不能将其误标为已恢复。
        if (active) recordSystemMessage(systemScope, error, 'navigation_body', '阅读位置恢复失败。', { turnId: initialReading.turnId });
      })
      .finally(() => {
        if (active) setReadingTurnLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [initialReading, loadReadingTurn, readingTurnMissing, systemScope]);
  /** 卸载时读取最后一次已提交的正文与展开状态。 */
  const readingCaptureRef = useRef({ historyPositioned, latestReadingSignature, turnRowsByKey });
  useLayoutEffect(() => {
    readingCaptureRef.current = { historyPositioned, latestReadingSignature, turnRowsByKey };
  });
  useLayoutEffect(() => {
    /** 清理时 React 尚未移除正文，仍可读取可见条目的真实位置。 */
    const container = containerRef.current;
    return () => {
      if (!container || !readingCaptureRef.current.historyPositioned) return;
      // 跟随最新消息时会按新正文高度贴底，离开前无需逐条读取旧正文的屏内坐标。
      if (scrollController.getState().mode !== 'static') {
        savedReading.current = undefined;
        return;
      }
      /** 锚点同时记录内部条目和外层虚拟行。 */
      const anchor = captureTranscriptViewportAnchor(container);
      /** 轮次身份用于缓存失效后的按需补读。 */
      const row = anchor.rowKey ? readingCaptureRef.current.turnRowsByKey.get(anchor.rowKey) : undefined;
      savedReading.current = { anchor, latestItem: readingCaptureRef.current.latestReadingSignature, turnId: row ? transcriptTurnRowTurnId(row) : null };
    };
  }, [savedReading, scrollController]);
  /** 整轮耗时和当前阶段只由最后一段过程呈现，避免插话分段后重复提示。 */
  const projectedTurnWorkKeyByTurn = useMemo(() => new Map(turnRows.filter((row): row is TranscriptTurnWorkRow => row.kind === 'turn_work').map((row) => [row.turnId, row.key])), [turnRows]);
  const completionAnchorKeyByTurn = useMemo(() => turnArtifactAnchorKeyByTurn(transcriptRows), [transcriptRows]);
  /** 耗时入口优先锚定最终正文；资源交付仍沿用原有的轮次收尾位置。 */
  const turnSummaryAnchorKeyByTurn = useMemo(() => {
    /** 没有最终正文的轮次保留计划、图片或最后记录作为展示位置。 */
    const anchors = { ...completionAnchorKeyByTurn };
    for (const row of transcriptRows) {
      if (row.kind === 'item' && isFinalAnswerItem(row.item)) anchors[row.item.turnId] = row.item.key;
    }
    return anchors;
  }, [completionAnchorKeyByTurn, transcriptRows]);
  /** 轮次尚未加载时先复用正文状态，摘要出现后由摘要承载进行中。 */
  const operationSummaryVisible = waitingForOperation && [...projectedTurnWorkKeyByTurn.keys(), ...Object.keys(turnSummaryAnchorKeyByTurn)].some(isPendingOperationTurn);
  /** 只有末尾相邻阶段接管实时状态；前序阶段与回复沿用各自的阅读入口。 */
  const waitingForUser = activeStatusKind === 'waiting_input' || activeStatusKind === 'waiting_approval';
  const lastProcessKey = activeTurnId && projectedTurnWorkKeyByTurn.get(activeTurnId);
  const connectedStatus = useRef<{ turnId: string | null; rowKey?: string; value: ReturnType<typeof buildLiveProcessDescriptor> } | null>(null);
  const reconnectingTurn = useRef<string | null>(null);
  const reconnectVisible = useDelayedReconnectStatus(activeStatusKind === 'reconnecting', props.state.providerReconnectTurnId ?? activeTurnId);
  const frozenStatus = activeStatusKind === 'reconnecting' && !reconnectVisible && connectedStatus.current?.turnId === activeTurnId ? connectedStatus.current : null;
  const tailCandidate = frozenStatus ? (frozenStatus.rowKey ? turnRowsByKey.get(frozenStatus.rowKey) : undefined) : waitingForUser && lastProcessKey ? turnRowsByKey.get(lastProcessKey) : turnRows.at(-1);
  const activeTail =
    showBottomActiveStatus && activeTurnId && !(operationSummaryVisible && isPendingOperationTurn(activeTurnId)) && tailCandidate?.kind === 'turn_work' && tailCandidate.live && tailCandidate.turnId === activeTurnId ? tailCandidate : null;
  const tailSegments = activeTail?.segments;
  const liveItems = useMemo(() => collectLiveTurnWorkItems(tailSegments), [tailSegments]);
  // 恢复连接的首帧直接显示已收到的思考，再从下一次增量开始落笔。
  const liveReasoning = historyPositioned && activeStatusKind === 'executing' && !(activeTurnId && reconnectingTurn.current === activeTurnId);
  const nextStatus =
    showBottomActiveStatus && activeStatusKind
      ? buildLiveProcessDescriptor({
          kind: activeStatusKind,
          language: props.language,
          compaction: props.state.queue?.contextCompaction,
          reasoningItem: currentReasoningItem,
          reasoningItems: activeStatusPresentation.reasoningItems,
          liveItems,
          itemOrder: props.state.itemOrder,
          backgroundOperationCount,
          liveReasoning,
          reconnectAttempt: props.state.providerReconnectAttempt || props.state.reconnectAttempt,
          reconnectAttempts: props.state.providerReconnectAttempt > 0 ? props.state.providerReconnectAttempts : 5,
          reconnectVisible,
        })
      : null;
  // 重连防抖期冻结上次已显示的阶段，批次进度和工具标题也不会闪回「正在执行」。
  useLayoutEffect(() => {
    reconnectingTurn.current = activeStatusKind === 'reconnecting' ? activeTurnId : null;
    if (activeStatusKind !== 'reconnecting') connectedStatus.current = nextStatus ? { turnId: activeTurnId, rowKey: activeTail?.key, value: nextStatus } : null;
  }, [activeStatusKind, activeTurnId, activeTail?.key, nextStatus]);
  const status = nextStatus && frozenStatus ? { ...frozenStatus.value, paused: true } : nextStatus;
  const activeHeaderOnly = status?.showFeed === false;
  const liveLayout = status?.showFeed ? `${Math.min(liveProcessItemLimit, status.items.length)}:${status.items.length > liveProcessItemLimit}:${Boolean(status.liveThought)}:${status.earlierHeadings.length}` : '';
  const latestUserRowIndex = useMemo(() => {
    for (let index = turnRows.length - 1; index >= 0; index -= 1) {
      const candidate = turnRows[index]!;
      if (candidate.kind === 'item' && itemRole(candidate.item) === 'user' && !candidate.item.payload.subagentInput) return index;
    }
    return -1;
  }, [turnRows]);
  const latestUserRowKey = latestUserRowIndex >= 0 ? turnRows[latestUserRowIndex]!.key : null;
  const activeTurnRowKeys = useMemo(() => new Set(turnRows.filter((row) => activeTurnId && transcriptTurnRowTurnId(row) === activeTurnId).map((row) => row.key)), [activeTurnId, turnRows]);
  const pinnedRowKeys = useMemo(() => {
    const pinned = new Set([...activeTurnRowKeys, ...expandedRowKeys]);
    if (latestUserRowKey) pinned.add(latestUserRowKey);
    if (focusedRowKey) pinned.add(focusedRowKey);
    if (historyAnchorRowKey) pinned.add(historyAnchorRowKey);
    if (readingRowKey) pinned.add(readingRowKey);
    if (navigationTargetKey) pinned.add(navigationEntries.find((entry) => entry.rowKey === navigationTargetKey)?.parentRowKey ?? navigationTargetKey);
    return pinned;
  }, [activeTurnRowKeys, expandedRowKeys, latestUserRowKey, focusedRowKey, historyAnchorRowKey, readingRowKey, navigationTargetKey, navigationEntries]);
  const isFollowingLatest = useCallback(() => scrollController.getState().mode !== 'static', [scrollController]);
  const requestLatestPositionAfterGeometryChange = useCallback(() => maintainLatestPositionRef.current(), []);
  /** 仅在测量缓存命中时检查短布局元数据，正文不参与序列化。 */
  const rowLayoutSignature = useCallback(
    (key: string): string => {
      const row = turnRowsByKey.get(key);
      if (!row) return 'absent';
      if (row.kind === 'navigation_placeholder') return 'placeholder';
      if (key === activeTail?.key && (activeHeaderOnly || !expandedRowKeys.has(turnProcessExpansionKey(key)))) return `live:${liveLayout}`;
      if (row.kind === 'system_message') return `${row.message.id}:${row.message.recoveredAt ?? ''}`;
      const rows = row.kind === 'turn_work' ? row.segments.flatMap((segment) => [...(segment.summary ? [segment.summary] : []), ...segment.rows]) : [row];
      let revision = 0;
      let length = 0;
      for (const child of rows) {
        const contents = child.kind === 'item' ? [child.item] : child.kind === 'activity' ? child.items : [];
        for (const item of contents) {
          length += item.text.length;
          for (const source of item.transcript?.sources ?? []) revision = Math.max(revision, source.contentRevision);
        }
      }
      return `${revision}:${length}:${rows.length}:${expandedRowKeys.has(turnProcessExpansionKey(row.kind === 'turn_work' ? row.key : row.kind === 'item' ? row.item.turnId : key))}`;
    },
    [turnRowsByKey, expandedRowKeys, activeTail?.key, activeHeaderOnly, liveLayout],
  );
  /** 未加载的历史占位实际渲染为 1px 哨兵，预估高度与真实布局对齐，避免进入缓冲区时集中塌缩。 */
  const estimateRowHeight = useCallback((key: string): number => (turnRowsByKey.get(key)?.kind === 'navigation_placeholder' ? 1 : transcriptViewportEstimatedRowHeightPx), [turnRowsByKey]);
  const viewportVirtualizer = useTranscriptViewportVirtualizer({
    scopeKey: props.navigationId ?? props.state.conversationId,
    visible: retainedVisible,
    rowKeys: turnRowKeys,
    rowLayoutSignature,
    estimateRowHeight,
    pinnedRowKeys,
    containerRef,
    isFollowingLatest,
    onFollowingLatestGeometryChange: requestLatestPositionAfterGeometryChange,
  });
  const synchronizeTranscriptViewport = viewportVirtualizer.synchronizeViewport;
  const getTranscriptRowElement = viewportVirtualizer.rowElement;
  /** 虚拟列表存在顶占位时记录连续底窗首行键，回底弹簧据此跳过未挂载空白区。 */
  const firstBottomWindowRowKeyRef = useRef<string | null>(null);
  firstBottomWindowRowKeyRef.current = viewportVirtualizer.projection.windowStartIndex > 0 ? (turnRowKeys[viewportVirtualizer.projection.windowStartIndex] ?? null) : null;
  /** 滚离顶部时才激活顶缘微羽化，直接更新外壳属性不触发重渲染。 */
  const syncScrolledTop = useCallback((container: HTMLElement | null): void => {
    const shell = shellRef.current;
    if (!shell || !container) return;
    if (container.scrollTop > 8) shell.dataset.scrolledTop = 'true';
    else delete shell.dataset.scrolledTop;
  }, []);
  /** 超长虚拟列表回底时先跃过未挂载顶占位，仅滑过已挂载连续底窗行，避免白屏与中途挂载卡顿。 */
  const alignFollowBottomSpringStart = useCallback(
    (container: HTMLElement): void => {
      const spring = scrollSpringRef.current;
      if (!spring?.followBottom) return;
      const firstKey = firstBottomWindowRowKeyRef.current;
      if (!firstKey) return;
      const firstRow = getTranscriptRowElement(firstKey);
      if (!firstRow) return;
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const floorTop = Math.min(maxScroll, Math.max(0, Math.round(container.scrollTop + (firstRow.getBoundingClientRect().top - container.getBoundingClientRect().top))));
      if (spring.val < floorTop) {
        spring.val = floorTop;
        spring.vel = 0;
        container.scrollTop = floorTop;
        syncScrolledTop(container);
      }
    },
    [getTranscriptRowElement, syncScrolledTop],
  );
  const springScrollTo = useCallback(
    (container: HTMLElement, targetTop: number, omega = 13, options?: { followBottom?: boolean }): void => {
      const followBottom = options?.followBottom === true;
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const clamped = followBottom ? maxScroll : Math.max(0, Math.min(maxScroll, targetTop));
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || Math.abs(container.scrollTop - clamped) < 1) {
        cancelScrollSpring();
        container.scrollTop = clamped;
        synchronizeTranscriptViewport(container);
        syncScrolledTop(container);
        if (followBottom) maintainLatestPositionRef.current();
        return;
      }
      if (scrollSpringRef.current) {
        scrollSpringRef.current.target = clamped;
        scrollSpringRef.current.omega = omega;
        scrollSpringRef.current.followBottom = followBottom;
        if (followBottom) alignFollowBottomSpringStart(container);
        return;
      }
      const spring = { val: container.scrollTop, vel: 0, target: clamped, omega, followBottom, lastTs: performance.now(), raf: 0 };
      scrollSpringRef.current = spring;
      if (followBottom) alignFollowBottomSpringStart(container);
      const step = (now: number) => {
        if (scrollSpringRef.current !== spring || userScrollIntentRef.current) {
          if (scrollSpringRef.current === spring) scrollSpringRef.current = null;
          return;
        }
        const dt = Math.min(0.04, Math.max(0.001, (now - spring.lastTs) / 1000));
        spring.lastTs = now;
        const limit = Math.max(0, container.scrollHeight - container.clientHeight);
        const goal = spring.followBottom ? limit : Math.max(0, Math.min(limit, spring.target));
        const displacement = spring.val - goal;
        const decay = Math.exp(-spring.omega * dt);
        const slope = spring.vel + spring.omega * displacement;
        spring.val = goal + (displacement + slope * dt) * decay;
        spring.vel = (spring.vel - spring.omega * slope * dt) * decay;
        container.scrollTop = spring.val;
        if (!spring.followBottom) synchronizeTranscriptViewport(container);
        syncScrolledTop(container);
        if (Math.abs(spring.val - goal) < 0.5 && Math.abs(spring.vel) < 2) {
          container.scrollTop = goal;
          synchronizeTranscriptViewport(container);
          syncScrolledTop(container);
          scrollSpringRef.current = null;
          if (spring.followBottom) maintainLatestPositionRef.current();
          return;
        }
        spring.raf = requestAnimationFrame(step);
      };
      spring.raf = requestAnimationFrame(step);
    },
    [alignFollowBottomSpringStart, cancelScrollSpring, synchronizeTranscriptViewport, syncScrolledTop],
  );
  /** 仅在多轮发送后按窗口与消息高度自适应锚定：小屏保底回复跑道自然贴顶，中屏居中，超大屏封顶跑道防大片留白。 */
  const syncTailStage = useCallback(
    (container: HTMLElement, animate = false): boolean => {
      const spacer = tailSpacerRef.current;
      const anchorKey = stagedUserRowKeyRef.current;
      if (!spacer || !anchorKey) return false;
      const anchorEl = viewportVirtualizer.rowElement(anchorKey);
      const marker = latestContentMarkerRef.current;
      if (!anchorEl || !marker) return false;
      const anchorRect = anchorEl.getBoundingClientRect();
      const markerRect = marker.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const turnHeight = Math.max(0, markerRect.top - anchorRect.top);
      const visibleHeight = Math.max(0, container.clientHeight - dockClearanceRef.current);
      // 下方回复跑道：小屏保底 260px，中屏约 45%，超大屏封顶 420px；顶部安全线 24px、底部呼吸区 72px。
      const runway = Math.min(420, Math.max(260, Math.round((visibleHeight - 72) * 0.45)));
      const anchorOffset = Math.max(24, visibleHeight - Math.round(anchorRect.height) - runway - 72);
      const rawTargetTop = container.scrollTop + (anchorRect.top - containerRect.top - anchorOffset);
      // 历史较短、消息自然已位于目标锚线之上时不加尾台，避免凭空撑出多余滚动条。
      const needed = rawTargetTop > 0 ? Math.max(0, Math.round(visibleHeight - anchorOffset - turnHeight - 72)) : 0;
      spacer.style.blockSize = `${needed}px`;
      if (needed > 0) {
        const targetTop = Math.max(0, rawTargetTop);
        if (animate) {
          springScrollTo(container, targetTop, 13);
        } else if (!scrollSpringRef.current && Math.abs(container.scrollTop - targetTop) > 1) {
          container.scrollTop = targetTop;
          synchronizeTranscriptViewport(container);
        }
        return true;
      }
      stagedUserRowKeyRef.current = null;
      scrollController.onStageFilled();
      return false;
    },
    [scrollController, springScrollTo, synchronizeTranscriptViewport, viewportVirtualizer],
  );
  const positionLatest = useCallback(
    (container: HTMLElement): void => {
      // 硬贴底前先停止残留弹簧，防止旧动画结束后把滚动条往回拽。
      cancelScrollSpring();
      if (scrollController.getState().mode !== 'turn_stage_top' && tailSpacerRef.current && tailSpacerRef.current.style.blockSize !== '0px') {
        stagedUserRowKeyRef.current = null;
        tailSpacerRef.current.style.blockSize = '0px';
      }
      scrollToLatest(container);
      // scrollTop 可能已被浏览器随高度变化钳制到同一数值，此时不会再产生 scroll 事件。
      // 程序化贴底必须同时刷新虚拟窗口，不能等用户滚轮来补这次投影。
      synchronizeTranscriptViewport(container);
      syncScrolledTop(container);
    },
    [cancelScrollSpring, scrollController, synchronizeTranscriptViewport, syncScrolledTop],
  );
  const motionFocus = props.historyOnly ? null : resolveSessionMotionFocus(props.state, transcriptItems, showActiveStatus);
  const interactionAuthorityMissing = props.state.queue?.state.type === 'paused' && props.state.queue.state.reason === 'interaction_authority_missing' && Boolean(props.state.activeTurnId);
  const awaitingReplyMessageIdsKey = items
    .filter(isOptimisticMessageAwaitingReply)
    .map((item) => item.clientUserMessageId)
    .filter((value): value is string => Boolean(value))
    .join('\u0000');
  const awaitingReplyMessageIds = useMemo(() => (awaitingReplyMessageIdsKey ? awaitingReplyMessageIdsKey.split('\u0000') : []), [awaitingReplyMessageIdsKey]);
  const latestSubmittedMessageId = awaitingReplyMessageIds.at(-1) ?? null;
  const responseAnnotationsByItemId = useMemo(() => {
    const byItemId = new Map<string, ConversationResponseAnnotation[]>();
    for (const annotation of props.state.contextDraft.responseAnnotations) {
      const annotations = byItemId.get(annotation.anchor.itemId);
      if (annotations) annotations.push(annotation);
      else byItemId.set(annotation.anchor.itemId, [annotation]);
    }
    return byItemId;
  }, [props.state.contextDraft.responseAnnotations]);
  const renderProps: ConversationTranscriptProps = {
    ...props,
    onEditUserItem: useStableOptionalCallback(props.onEditUserItem),
    onSelectPlan: useStableOptionalCallback(props.onSelectPlan),
    onOpenResource: useStableOptionalCallback(props.onOpenResource),
    onLoadResourcePreview: useStableOptionalCallback(props.onLoadResourcePreview),
    onReviewTurnChanges: useStableOptionalCallback(props.onReviewTurnChanges),
    onOperateTurnChangeSet: useStableOptionalCallback(props.onOperateTurnChangeSet),
    onAskInSidebar: useStableOptionalCallback(props.onAskInSidebar),
    onAddResponseAnnotation: useStableOptionalCallback(props.onAddResponseAnnotation),
    onUpdateResponseAnnotation: useStableOptionalCallback(props.onUpdateResponseAnnotation),
    onRemoveResponseAnnotation: useStableOptionalCallback(props.onRemoveResponseAnnotation),
    onLoadEarlierHistory: useStableOptionalCallback(props.onLoadEarlierHistory),
    onLoadTurnProcess: useStableOptionalCallback(props.onLoadTurnProcess),
    onLoadConversationResources: useStableOptionalCallback(props.onLoadConversationResources),
    onLoadTurnArtifacts: useStableOptionalCallback(props.onLoadTurnArtifacts),
    onLoadV2Content: useStableOptionalCallback(props.onLoadV2Content),
    onLoadV2ToolResult: useStableOptionalCallback(props.onLoadV2ToolResult),
    onReconnectCodex: useStableOptionalCallback(props.onReconnectCodex),
    onRetryQueuedSubmission: useStableOptionalCallback(props.onRetryQueuedSubmission),
  };
  // 冷恢复时目录可能只有数量。只为未填满的活动预览读取一页尾部，完整历史由展开动作加载。
  const previewGroup =
    retainedVisible &&
    liveReasoning &&
    status?.showFeed &&
    activeTail?.processGroup &&
    activeTail.loadedOperationCountBeforeSplit === undefined &&
    !expandedRowKeys.has(turnProcessExpansionKey(activeTail.key)) &&
    status.items.length < Math.min(liveProcessItemLimit, activeTail.processGroup.itemCount)
      ? activeTail.processGroup
      : null;
  const previewPage = previewGroup && props.state.snapshot?.v2Paging?.processByTurn[previewGroup.id];
  const loadPreviewPage = renderProps.onLoadTurnProcess;
  useEffect(() => {
    if (previewGroup && !previewPage && loadPreviewPage) void Promise.resolve(loadPreviewPage(previewGroup.providerTurnId ?? previewGroup.turnId, false, previewGroup)).catch(() => undefined);
  }, [loadPreviewPage, previewGroup, previewPage]);
  const itemsNeedingInlineResources = useMemo(() => items.filter(itemNeedsInlineResources), [items]);
  /** 当前显示的完成正文按持久身份补登记，单次只提交有界条目。 */
  const resourceRecoveryEntryIds = useMemo(
    () => [...new Set(itemsNeedingInlineResources.flatMap((item) => (item.status === 'completed' && item.transcript && isFinalAnswerItem(item) ? [item.transcript.placement.entryId] : [])))].slice(0, conversationResourceRecoveryBatchLimit),
    [itemsNeedingInlineResources],
  );
  const resourcePaging = props.state.snapshot?.v2Paging?.resources;
  /** 仅资源状态变化才通知图片节点，不随正文流式渲染重新创建上下文。 */
  const imageResourceContext = useMemo(
    () => ({
      state: resourcePaging?.error
        ? ('failed' as const)
        : (resourcePaging && (!resourcePaging.loaded || resourcePaging.loading || resourcePaging.hasMore)) || props.state.transportState !== 'ready'
          ? ('loading' as const)
          : ('ready' as const),
      reload: renderProps.onLoadConversationResources,
    }),
    [resourcePaging?.error, resourcePaging?.loaded, resourcePaging?.loading, resourcePaging?.hasMore, props.state.transportState, renderProps.onLoadConversationResources],
  );
  /** 完整链接、权威身份和完成状态决定补载；正文逐字变化不会触发循环请求。 */
  const inlineResourceSignature = useMemo(
    () => inlineResourceRequestSignature(itemsNeedingInlineResources.map((item) => ({ key: item.key, turnId: item.turnId, providerItemId: item.providerItemId, status: item.status, text: transcriptItemText(item) }))),
    [itemsNeedingInlineResources],
  );
  const assistantDeliverablesAvailable = Boolean(props.state.snapshot?.snapshotV2?.collections.resources.assistantDeliverablesAvailable);
  /** 最新保留页可见标记，供异步回调在读取布局前立即判断。 */
  const retainedVisibleRef = useRef(retainedVisible);
  retainedVisibleRef.current = retainedVisible;
  /** 串行调度视口附近未加载历史占位，避免多个 1px 占位并发拉起整批历史正文展开。 */
  const placeholderPrefetchRef = useRef<{
    pending: Map<string, PendingNavigationPlaceholder>;
    inFlight: boolean;
    drainFrame: number | null;
    generation: number;
  }>({ pending: new Map(), inFlight: false, drainFrame: null, generation: 0 });
  const drainPlaceholderPrefetch = useCallback(() => {
    const scheduler = placeholderPrefetchRef.current;
    if (scheduler.inFlight || !retainedVisibleRef.current) return;
    const container = containerRef.current;
    if (!container) return;
    const containerRect = container.getBoundingClientRect();
    if (containerRect.height <= 0) return;
    const bandTop = containerRect.top - navigationPlaceholderPrefetchMarginPx;
    const bandBottom = containerRect.bottom + navigationPlaceholderPrefetchMarginPx;
    const viewportCenter = (containerRect.top + containerRect.bottom) / 2;
    let bestKey: string | null = null;
    let bestEntry: PendingNavigationPlaceholder | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const [key, entry] of scheduler.pending) {
      if (!entry.element.isConnected) {
        scheduler.pending.delete(key);
        continue;
      }
      const rect = entry.element.getBoundingClientRect();
      if (rect.bottom < bandTop || rect.top > bandBottom) continue;
      const distance = Math.abs((rect.top + rect.bottom) / 2 - viewportCenter);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestKey = key;
        bestEntry = entry;
      }
    }
    if (!bestKey || !bestEntry) return;
    scheduler.pending.delete(bestKey);
    scheduler.inFlight = true;
    const generation = scheduler.generation;
    void bestEntry.run().finally(() => {
      if (scheduler.generation !== generation) return;
      // 等一帧让刚展开的轮次完成提交与排版，再判断剩余占位是否仍位于预读边界内。
      scheduler.drainFrame = requestAnimationFrame(() => {
        if (scheduler.generation !== generation) return;
        scheduler.drainFrame = null;
        scheduler.inFlight = false;
        drainPlaceholderPrefetch();
      });
    });
  }, []);
  const schedulePlaceholderPrefetch = useCallback(
    (key: string, entry: PendingNavigationPlaceholder | null) => {
      const scheduler = placeholderPrefetchRef.current;
      if (!entry) {
        scheduler.pending.delete(key);
        return;
      }
      scheduler.pending.set(key, entry);
      if (!scheduler.inFlight && scheduler.drainFrame === null) {
        // 合并同一帧内的相交回调，确保最靠近视口中心的占位先读取。
        const generation = scheduler.generation;
        scheduler.drainFrame = requestAnimationFrame(() => {
          if (scheduler.generation !== generation) return;
          scheduler.drainFrame = null;
          drainPlaceholderPrefetch();
        });
      }
    },
    [drainPlaceholderPrefetch],
  );
  useEffect(() => {
    const scheduler = placeholderPrefetchRef.current;
    return () => {
      scheduler.generation += 1;
      if (scheduler.drainFrame !== null) {
        cancelAnimationFrame(scheduler.drainFrame);
        scheduler.drainFrame = null;
      }
      scheduler.inFlight = false;
      scheduler.pending.clear();
    };
  }, [props.navigationId, props.state.conversationId]);
  useEffect(() => {
    if (retainedVisible && placeholderPrefetchRef.current.pending.size > 0) drainPlaceholderPrefetch();
  }, [retainedVisible, drainPlaceholderPrefetch]);

  useEffect(() => {
    const loadTurnArtifacts = renderProps.onLoadTurnArtifacts;
    if (!retainedVisible || props.state.transportState !== 'ready' || !loadTurnArtifacts || closedTurnChangeSetIds.length === 0) return;
    // 最近完成轮次彼此独立；延后一帧避免与首屏排版及切换动画争抢资源。
    const frame = requestAnimationFrame(() => {
      void Promise.allSettled(closedTurnChangeSetIds.map(loadTurnArtifacts));
    });
    return () => cancelAnimationFrame(frame);
  }, [closedTurnChangeSetIds, props.state.conversationId, props.state.transportState, renderProps.onLoadTurnArtifacts, retainedVisible]);
  useEffect(() => {
    const loadTurnArtifacts = renderProps.onLoadTurnArtifacts;
    const loadConversationResources: ConversationTranscriptProps['onLoadConversationResources'] =
      renderProps.onLoadConversationResources ??
      (itemsNeedingInlineResources.length && loadTurnArtifacts
        ? async () => {
            await Promise.all([...new Set(itemsNeedingInlineResources.map((item) => item.turnId))].map(loadTurnArtifacts));
          }
        : undefined);
    const assistantDeliverablesNeedLoading = Boolean(assistantDeliverablesAvailable && resourcePaging && (!resourcePaging.loaded || resourcePaging.hasMore));
    // 资源补齐后解除本次尝试锁。若后续权威快照异常丢失展示资源，可再次自愈；
    // 真正失败且状态未变化时仍保留尝试键，避免无界重试。
    if (!itemsNeedingInlineResources.length && !assistantDeliverablesNeedLoading) {
      automaticResourceLoadAttemptRef.current = null;
      return;
    }
    // 渐进水合会先投影可读正文，再发布完整交互快照。若在 hydrating 阶段读取，
    // 连接代次切换会丢弃该页且相同正文不会再触发一次；必须等权威水合完成。
    if (!retainedVisible || props.state.transportState !== 'ready' || !loadConversationResources || !resourcePaging || resourcePaging.loading) return;
    // 正文取得权威身份或进入终态后允许补齐迟到资源；资源页返回本身不触发重复读取。
    const attemptKey = `${props.state.conversationId}:${assistantDeliverablesAvailable ? 'assistant-deliverables' : 'ordinary-resources'}:${inlineResourceSignature}`;
    if (automaticResourceLoadAttemptRef.current === attemptKey) return;
    automaticResourceLoadAttemptRef.current = attemptKey;
    // Markdown 链接、图片和已持久用户附件都属于正文，不应要求用户先展开“处理过程”
    // 才能取得资源元数据。
    // 失败保留现有占位与手动重试入口，避免 React 重渲染形成无界请求循环。
    void Promise.resolve(loadConversationResources(resourceRecoveryEntryIds)).catch(() => undefined);
  }, [
    assistantDeliverablesAvailable,
    inlineResourceSignature,
    itemsNeedingInlineResources,
    props.state.conversationId,
    props.state.transportState,
    renderProps.onLoadConversationResources,
    renderProps.onLoadTurnArtifacts,
    resourcePaging,
    resourceRecoveryEntryIds,
    retainedVisible,
  ]);
  /** 浏览器在滚动偏移为零时不锚定，只有顶端前插需要保存阅读点。 */
  const loadEarlierHistory = useCallback(async (): Promise<void> => {
    const loadEarlier = renderProps.onLoadEarlierHistory;
    const container = containerRef.current;
    const frozenCursor = props.state.snapshot?.v2Paging?.history.nextCursor;
    if (!loadEarlier || !container || !frozenCursor || historyPrependAnchorRef.current) return;
    const anchor = container.scrollTop === 0 ? { frozenCursor, ...captureTranscriptViewportAnchor(container) } : null;
    historyPrependAnchorRef.current = anchor;
    setHistoryPagingRequestedConversationId(props.state.conversationId);
    setHistoryAnchorRowKey(anchor?.rowKey ?? null);
    try {
      await loadEarlier();
    } catch (error) {
      if (anchor && historyPrependAnchorRef.current === anchor) {
        historyPrependAnchorRef.current = null;
        setHistoryAnchorRowKey(null);
      }
      throw error;
    }
  }, [props.state.conversationId, props.state.snapshot?.v2Paging?.history.nextCursor, renderProps.onLoadEarlierHistory]);

  useLayoutEffect(() => {
    const anchor = historyPrependAnchorRef.current;
    const container = containerRef.current;
    if (!anchor || !container || props.state.snapshot?.v2Paging?.history.loading) return;
    historyPrependAnchorRef.current = null;
    setHistoryAnchorRowKey(null);
    /** 读取成功并且用户仍在顶端时，只恢复一次前插前的位置。 */
    if (!anchor.rowKey || container.scrollTop !== 0 || anchor.frozenCursor === props.state.snapshot?.v2Paging?.history.nextCursor) return;
    restoreTranscriptViewportAnchor(container, anchor);
    synchronizeTranscriptViewport(container);
  }, [props.state.itemOrder.length, props.state.snapshot?.v2Paging?.history.loading, props.state.snapshot?.v2Paging?.history.nextCursor, synchronizeTranscriptViewport]);

  /** 当帧测量阅读目标，滚动区的底部留白不参与已读判定。 */
  const publishLatestContentVisibility = useCallback(() => {
    const container = containerRef.current;
    const { turnId, rowKey, waiting } = attentionTargetRef.current;
    /** 隐藏保留页直接回报不可见，避免读取隐藏容器布局。 */
    let visible = false;
    if (retainedVisibleRef.current && latestContentReadyRef.current && container) {
      /** 结果轮次使用已挂载的目标行，审批和待答问题使用正文末尾。 */
      const target = turnId && !waiting ? (rowKey ? container.querySelector<HTMLElement>('[data-transcript-attention-target]') : null) : latestContentMarkerRef.current;
      if (target && container.clientHeight > 0) {
        /** 视口从滚动区边框内侧开始，与目标使用同一组 CSS 像素坐标；扣除底部浮岛遮挡高度。 */
        const viewportTop = container.getBoundingClientRect().top + container.clientTop;
        const visibleBottom = viewportTop + Math.max(0, container.clientHeight - dockClearanceRef.current);
        const targetBounds = target.getBoundingClientRect();
        visible = targetBounds.height > 0 && targetBounds.bottom > viewportTop && targetBounds.top < visibleBottom;
      }
    }
    if (lastReportedLatestVisibilityRef.current === visible && lastReportedAttentionTurnRef.current === turnId) return;
    lastReportedLatestVisibilityRef.current = visible;
    lastReportedAttentionTurnRef.current = turnId;
    latestVisibilityCallbackRef.current?.(visible, turnId);
  }, []);

  const scheduleLatestContentVisibility = useCallback(() => {
    if (latestVisibilityFrameRef.current !== null) return;
    latestVisibilityFrameRef.current = requestAnimationFrame(() => {
      latestVisibilityFrameRef.current = null;
      publishLatestContentVisibility();
    });
  }, [publishLatestContentVisibility]);

  // 阅读回执仅用于未读提醒，放在绘制后的副作用提交，避免切走旧槽位时在 useLayoutEffect 内触发整页同步二次重渲染。
  useEffect(() => {
    // 即使底部位置未变化，加载完成、可见性切换或会话身份变化后也必须重新报告可见事实。
    lastReportedLatestVisibilityRef.current = null;
    if (!retainedVisible) {
      if (latestVisibilityFrameRef.current !== null) {
        cancelAnimationFrame(latestVisibilityFrameRef.current);
        latestVisibilityFrameRef.current = null;
      }
      publishLatestContentVisibility();
      return;
    }
    scheduleLatestContentVisibility();
  }, [
    attentionTurnId,
    attentionRowKey,
    attentionWaiting,
    historyHydrated,
    historyPositioned,
    props.historyLoading,
    props.state.transportState,
    props.state.conversationId,
    props.onLatestContentVisibilityChange,
    publishLatestContentVisibility,
    retainedVisible,
    scheduleLatestContentVisibility,
  ]);

  /** 根据可见内容保留阅读行，并更新对应的导航刻度；非滚动的投影重算只补齐缺失钉选，不反复改写已有钉选。 */
  const updateVisibleReadingRow = useCallback(
    (container: HTMLElement, syncPinnedRow = true) => {
      // 首次恢复完成前，已保存的阅读行必须保留在虚拟窗口中。
      if (!historyPositioned) return;
      const readingHistory = !isFollowingLatest();
      const rowKey = readingHistory || props.onLoadNavigation ? transcriptViewportReadingRowKey(container) : null;
      setReadingRowKey((current) => {
        if (!readingHistory) return null;
        if (syncPinnedRow || !current || !turnRowsByKey.has(current)) return rowKey;
        return current;
      });
      if (!props.onLoadNavigation) return;
      /** 底部留白仍属于最后一次发言。 */
      let next = rowKey ? (navigationKeyByRow.get(rowKey) ?? null) : (navigationEntries.at(-1)?.rowKey ?? null);
      /** 展开的过程只检查当前已挂载卡片，滚动时同步对应刻度。 */
      const activeRow = rowKey ? getTranscriptRowElement(rowKey) : null;
      if (activeRow) {
        const containerTop = container.getBoundingClientRect().top;
        for (const child of activeRow.querySelectorAll<HTMLElement>('[data-navigation-row-key]')) {
          if (child.getBoundingClientRect().top > containerTop + 25) break;
          if (navigationEntries.some((entry) => entry.rowKey === child.dataset.navigationRowKey)) next = child.dataset.navigationRowKey!;
        }
      }
      setActiveNavigationKey((current) => (current === next ? current : next));
    },
    [getTranscriptRowElement, historyPositioned, isFollowingLatest, navigationEntries, navigationKeyByRow, props.onLoadNavigation, turnRowsByKey],
  );
  const updateVisibleReadingRowRef = useRef(updateVisibleReadingRow);
  updateVisibleReadingRowRef.current = updateVisibleReadingRow;
  /** 将滚动期阅读行与导航刻度采样合并到同一动画帧，避免每次 scroll 同步扫全量 DOM。 */
  const scheduleVisibleReadingRow = useCallback(() => {
    if (readingRowFrameRef.current !== null) return;
    readingRowFrameRef.current = requestAnimationFrame(() => {
      readingRowFrameRef.current = null;
      if (retainedVisibleRef.current && containerRef.current) updateVisibleReadingRowRef.current(containerRef.current);
    });
  }, []);

  /** 搜索和目录都先退出贴底模式，再把目标行钉入虚拟列表。 */
  const revealHistoryRow = useCallback(
    (rowKey: string) => {
      scrollController.onExplicitHistoryRequest();
      positionedConversationIdRef.current = props.state.conversationId;
      clearUserScrollIntent();
      cancelScrollSpring();
      setNavigationTargetKey(rowKey);
      setReturnToLatestVisible(true);
    },
    [cancelScrollSpring, clearUserScrollIntent, props.state.conversationId, scrollController],
  );

  const navigateToEntry = useCallback(
    (entry: TranscriptNavigationEntry) => {
      revealHistoryRow(entry.rowKey);
      /** 历史卡片仍留在处理过程里；明确导航时才展开所属过程。 */
      const processKey = turnProcessExpansionKey(entry.parentRowKey ?? `turn-work:${encodeURIComponent(entry.providerTurnId ?? entry.turnId)}`);
      setRowExpansionOverrides((previous) => new Map(previous).set(processKey, true));
      setActiveNavigationKey(entry.rowKey);
      /** 请求只服务当前跳转，旧回执不影响后来的点击。 */
      const request = ++navigationRequestRef.current;
      // 显式跳转立即读取目标轮次，不等待虚拟占位进入观察区域；控制器会合并并发请求。
      if (props.onLoadNavigationTurn)
        void props
          .onLoadNavigationTurn(entry.turnId)
          .then(() => {
            for (const message of systemMessages) if (message.operation === 'navigation_body' && message.targetTurnId === entry.turnId && !message.recoveredAt) recoverSystemMessage(systemScope, message);
          })
          .catch((error: unknown) => {
            if (request === navigationRequestRef.current) recordSystemMessage(systemScope, error, 'navigation_body', '会话正文读取失败。', { entryId: entry.placement?.entryId ?? null, turnId: entry.turnId });
          });
    },
    [revealHistoryRow, props.onLoadNavigationTurn, systemScope, systemMessages],
  );

  useLayoutEffect(() => {
    /** pinnedRowKeys 确保远处目标可以先挂载，再使用实际高度定位。 */
    const container = containerRef.current;
    if (!container || !navigationTargetKey) return;
    /** 占位替换为真实用户消息时沿用同一行身份。 */
    const entry = navigationEntries.find((candidate) => candidate.rowKey === navigationTargetKey);
    /** 未加载目录先保留目标，真实卡片挂载后才完成定位。 */
    const parentKey = entry?.parentRowKey ?? navigationTargetKey;
    const parent = viewportVirtualizer.rowElement(parentKey);
    const target = entry?.parentRowKey ? parent?.querySelector<HTMLElement>(`[data-navigation-row-key="${CSS.escape(navigationTargetKey)}"]`) : parent;
    if (!target || !parent || (entry && !entry.loaded)) return;
    container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top - 24;
    setReadingRowKey(parentKey);
    setNavigationTargetKey(null);
    viewportVirtualizer.synchronizeViewport(container);
    scheduleLatestContentVisibility();
  }, [navigationTargetKey, navigationEntries, expandedRowKeys, viewportVirtualizer.projection, scheduleLatestContentVisibility]);

  useEffect(() => {
    if (!retainedVisible) {
      if (readingRowFrameRef.current !== null) {
        cancelAnimationFrame(readingRowFrameRef.current);
        readingRowFrameRef.current = null;
      }
      return;
    }
    // 投影变化后延后到下一帧刷新目录刻度并保留已有阅读钉选，避免与 pinnedRowKeys 形成同步重绘环。
    const frame = requestAnimationFrame(() => {
      if (retainedVisibleRef.current && containerRef.current) updateVisibleReadingRow(containerRef.current, false);
    });
    return () => cancelAnimationFrame(frame);
  }, [retainedVisible, viewportVirtualizer.projection, updateVisibleReadingRow]);

  useEffect(() => {
    navigationRequestRef.current += 1;
    setNavigationTargetKey(null);
    cancelScrollSpring();
    pendingStageBaselineKeyRef.current = null;
    stagedUserRowKeyRef.current = null;
    liveHandoffByTurnRef.current.clear();
    liveHeaderSeenTurnsRef.current.clear();
    completedHandoffConsumedRef.current.clear();
    if (tailSpacerRef.current) tailSpacerRef.current.style.blockSize = '0px';
    return () => {
      navigationRequestRef.current += 1;
    };
  }, [cancelScrollSpring, props.state.conversationId]);

  const searchTurn = props.searchTurnNavigation?.target;
  const finishSearchNavigation = props.searchTurnNavigation?.onSettled;
  const searchReady = Boolean(searchTurn && retainedVisible && historyHydrated && historyPositioned && props.state.snapshot?.id === searchTurn.conversationId);
  /** 用户或助手的命中都先定位到该轮开头。 */
  const searchEntry = useMemo(() => searchTurn?.turnId && navigationEntries.find((entry) => entry.turnId === searchTurn.turnId || entry.providerTurnId === searchTurn.turnId), [navigationEntries, searchTurn]);
  const needsSearchTurn = searchReady && !searchEntry;
  const [loadedSearchTurn, setLoadedSearchTurn] = useState<ConversationSearchTarget | null>(null);
  useEffect(() => {
    if (!needsSearchTurn || !searchTurn?.turnId || !loadReadingTurn || !finishSearchNavigation) return;
    let current = true;
    void loadReadingTurn(searchTurn.turnId).then(
      () => {
        if (current) setLoadedSearchTurn(searchTurn);
      },
      (error: unknown) => {
        if (!current) return;
        recordSystemMessage(systemScope, error, 'navigation_body', '会话正文读取失败。', { turnId: searchTurn.turnId });
        finishSearchNavigation(searchTurn);
      },
    );
    return () => {
      current = false;
    };
  }, [needsSearchTurn, searchTurn, loadReadingTurn, finishSearchNavigation, systemScope]);

  useEffect(() => {
    if (!searchReady || !searchTurn || !finishSearchNavigation) return;
    if (!searchTurn.turnId) {
      finishSearchNavigation(searchTurn);
      return;
    }
    if (searchEntry) {
      navigateToEntry(searchEntry);
    } else if (loadedSearchTurn === searchTurn) {
      /** 没有开场发言的轮次可直接落在实际正文行上。 */
      const providerId = props.state.snapshot?.turns.find((turn) => turn.id === searchTurn.turnId)?.providerTurnId;
      const row = turnRows.find((candidate) => {
        const turnId = transcriptTurnRowTurnId(candidate);
        return candidate.kind !== 'navigation_placeholder' && candidate.kind !== 'system_message' && (turnId === searchTurn.turnId || Boolean(providerId && turnId === providerId));
      });
      if (row) revealHistoryRow(row.key);
    } else {
      return;
    }
    finishSearchNavigation(searchTurn);
  }, [searchReady, searchTurn, searchEntry, loadedSearchTurn, props.state.snapshot?.turns, turnRows, navigateToEntry, revealHistoryRow, finishSearchNavigation]);

  const maintainLatestPosition = useCallback(() => {
    /** 高度变化和贴底在绘制前同时生效，不能先显示新布局、下一帧再把整段正文拉回底部。 */
    const container = containerRef.current;
    if (container && !userScrollIntentRef.current) {
      const immediate = scrollController.onDelta();
      if (immediate.type === 'stage_latest_turn') {
        if (!syncTailStage(container, false)) positionLatest(container);
      } else if (immediate.type === 'scroll_to_bottom') {
        if (scrollSpringRef.current?.followBottom) {
          alignFollowBottomSpringStart(container);
          if (canRevealHistoryRef.current) setHistoryPositioned(true);
          return;
        }
        positionLatest(container);
      }
    }
    latestPositionConvergenceRequestedRef.current = true;
    if (latestPositionFrameRef.current !== null || latestPositionFallbackTimerRef.current !== null) return;
    let pass = 0;
    let stableFrames = 0;
    let previousGeometry = '';
    const schedulePass = (): void => {
      let handled = false;
      const run = (): void => {
        if (handled) return;
        handled = true;
        if (latestPositionFrameRef.current !== null && latestPositionFrameRef.current >= 0) cancelAnimationFrame(latestPositionFrameRef.current);
        if (latestPositionFallbackTimerRef.current) clearTimeout(latestPositionFallbackTimerRef.current);
        latestPositionFallbackTimerRef.current = null;
        converge();
      };
      latestPositionFrameRef.current = requestAnimationFrame(run);
      // Electron 窗口被系统短暂遮挡时 rAF 可能暂停；恢复前仍以低频后备任务
      // 收敛 scrollTop，避免再次显示窗口时停留在旧的最大滚动位置。
      latestPositionFallbackTimerRef.current = setTimeout(run, latestPositionFallbackMs);
    };
    const converge = (): void => {
      // rAF 已经开始执行，但在本轮决策结束前仍保持“有任务”，让同时到达的
      // ResizeObserver/投影回调只标记 dirty，而不是并发创建第二条循环。
      latestPositionFrameRef.current = -1;
      const container = containerRef.current;
      if (!container) {
        latestPositionFrameRef.current = null;
        latestPositionConvergenceRequestedRef.current = false;
        return;
      }
      // 用户滚动先于浏览器 scroll 事件到达；此时继续贴底会抵消原生位移，
      // 使离底距离始终无法越过历史阅读门槛。意图结束后仅跟随态会重新收敛。
      if (userScrollIntentRef.current) {
        latestPositionFrameRef.current = null;
        latestPositionConvergenceRequestedRef.current = false;
        if (canRevealHistoryRef.current) setHistoryPositioned(true);
        return;
      }
      const effect = scrollController.onDelta();
      if (effect.type === 'none') {
        latestPositionFrameRef.current = null;
        latestPositionConvergenceRequestedRef.current = false;
        if (canRevealHistoryRef.current) setHistoryPositioned(true);
        scheduleLatestContentVisibility();
        return;
      }
      if (effect.type === 'scroll_to_bottom' && scrollSpringRef.current?.followBottom) {
        alignFollowBottomSpringStart(container);
        latestPositionFrameRef.current = null;
        latestPositionConvergenceRequestedRef.current = false;
        if (canRevealHistoryRef.current) setHistoryPositioned(true);
        return;
      }
      const externallyRequested = latestPositionConvergenceRequestedRef.current;
      latestPositionConvergenceRequestedRef.current = false;
      const staged = effect.type === 'stage_latest_turn' && syncTailStage(container, false);
      if (!staged) positionLatest(container);
      setReturnToLatestVisible(false);
      scheduleLatestContentVisibility();
      const current = metrics(container);
      const geometry = `${Math.round(current.scrollHeight)}:${Math.round(current.clientHeight)}:${Math.round(current.scrollTop)}`;
      const settledPosition = staged ? !scrollSpringRef.current : current.scrollHeight - current.clientHeight - current.scrollTop <= 1;
      stableFrames = settledPosition && geometry === previousGeometry && !externallyRequested ? stableFrames + 1 : 0;
      previousGeometry = geometry;
      pass += 1;
      if (pass < 12 && (stableFrames < 2 || latestPositionConvergenceRequestedRef.current)) {
        schedulePass();
        return;
      }
      latestPositionFrameRef.current = null;
      latestPositionConvergenceRequestedRef.current = false;
      // 沿用有上限的定位循环；不额外等待网络、图片或持续输出结束。
      if (canRevealHistoryRef.current) setHistoryPositioned(true);
    };
    schedulePass();
  }, [alignFollowBottomSpringStart, positionLatest, scheduleLatestContentVisibility, scrollController, syncTailStage]);
  maintainLatestPositionRef.current = maintainLatestPosition;

  useEffect(() => {
    if (!retainedVisible) return;
    const container = containerRef.current;
    const marker = latestContentMarkerRef.current;
    if (!container || !marker || typeof IntersectionObserver === 'undefined') {
      scheduleLatestContentVisibility();
      return;
    }
    const observer = new IntersectionObserver(
      () => {
        // 活动状态收起、Markdown 完成布局等变化可能只移动底部标记，既不改变
        // 固定高度滚动容器的 border box，也不保证产生可观察的正文 DOM 变更。
        // 跟随态下标记一旦离开视口，就必须重新唤醒统一贴底调度器；历史阅读态
        // 仍由 controller 门禁，不会被 IntersectionObserver 接管。
        if (isFollowingLatest()) maintainLatestPosition();
        scheduleLatestContentVisibility();
      },
      { root: container, threshold: 0 },
    );
    observer.observe(marker);
    scheduleLatestContentVisibility();
    return () => observer.disconnect();
  }, [isFollowingLatest, maintainLatestPosition, retainedVisible, scheduleLatestContentVisibility]);

  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!retainedVisible || !shell) return;
    syncScrolledTop(containerRef.current);
    const dock = props.bottomDockRef?.current;
    if (!dock) return;
    const applyClearance = (maintainOnChange: boolean): void => {
      const next = Math.round(dock.getBoundingClientRect().height);
      const changed = next !== dockClearanceRef.current;
      dockClearanceRef.current = next;
      shell.style.setProperty('--session-dock-clearance', `${next}px`);
      if (next > 0) shell.dataset.dockFloating = 'true';
      else delete shell.dataset.dockFloating;
      if (changed && maintainOnChange && isFollowingLatest()) maintainLatestPosition();
      if (changed) scheduleLatestContentVisibility();
    };
    applyClearance(dockClearanceRef.current > 0 || positionedConversationIdRef.current !== null);
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => applyClearance(true));
    observer.observe(dock);
    return () => observer.disconnect();
  }, [isFollowingLatest, maintainLatestPosition, props.bottomDockRef, retainedVisible, scheduleLatestContentVisibility, syncScrolledTop]);

  useEffect(() => {
    if (!retainedVisible) {
      clearUserScrollIntent();
      return;
    }
    window.addEventListener('pointerup', finishUserScrollPointerIntent);
    window.addEventListener('pointercancel', finishUserScrollPointerIntent);
    return () => {
      window.removeEventListener('pointerup', finishUserScrollPointerIntent);
      window.removeEventListener('pointercancel', finishUserScrollPointerIntent);
    };
  }, [clearUserScrollIntent, finishUserScrollPointerIntent, retainedVisible]);

  useEffect(
    () => () => {
      cancelScrollSpring();
      if (latestPositionFrameRef.current !== null && latestPositionFrameRef.current >= 0) cancelAnimationFrame(latestPositionFrameRef.current);
      if (latestPositionFallbackTimerRef.current) clearTimeout(latestPositionFallbackTimerRef.current);
      if (latestVisibilityFrameRef.current !== null) cancelAnimationFrame(latestVisibilityFrameRef.current);
      // 缓存会话隐藏时会清理副作用并保留引用，重新显示后必须能安排新的测量。
      latestVisibilityFrameRef.current = null;
      if (readingRowFrameRef.current !== null) cancelAnimationFrame(readingRowFrameRef.current);
      readingRowFrameRef.current = null;
      if (userScrollIntentTimerRef.current) clearTimeout(userScrollIntentTimerRef.current);
      lastReportedLatestVisibilityRef.current = false;
      latestVisibilityCallbackRef.current?.(false);
    },
    [cancelScrollSpring],
  );

  useLayoutEffect(() => {
    if (!hasLocalSubmission || !containerRef.current) return;
    // 本地消息在绘制前直接贴底；后续资源仍沿用原有滚动收敛，不重新隐藏正文。
    positionLatest(containerRef.current);
    setHistoryPositioned(true);
  }, [hasLocalSubmission, positionLatest]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const conversationId = props.state.conversationId;
    if (!container || !historyHydrated || !conversationId || positionedConversationIdRef.current === conversationId) return;
    /** 没有新消息时恢复阅读点；首次打开和新消息仍沿用最新内容入口。 */
    const restore = !props.searchTurnNavigation?.target.turnId && initialReading && initialReading.latestItem === latestReadingSignature;
    if (restore && initialReading.anchor.rowKey && !turnRowsByKey.has(initialReading.anchor.rowKey) && initialReading.turnId && props.onLoadNavigationTurn && !readingTurnLoaded) return;
    positionedConversationIdRef.current = conversationId;
    clearUserScrollIntent();
    if (restore) {
      scrollController.onExplicitHistoryRequest();
      container.scrollTop = initialReading.anchor.scrollTop;
      restoreTranscriptViewportAnchor(container, initialReading.anchor);
      synchronizeTranscriptViewport(container);
    } else {
      const effect = scrollController.onExplicitLatestRequest();
      if (effect.type === 'scroll_to_bottom') positionLatest(container);
    }
    // 已恢复缓存的锚点或完成首次贴底，直接接管首帧，不再隐藏正文等待后续定位帧。
    setHistoryPositioned(true);
    maintainLatestPosition();
    setReturnToLatestVisible(Boolean(restore));
    setHistoryPagingGate({ conversationId, positioned: true, userIntent: false });
    setHistoryPagingRequestedConversationId(null);
    setHistorySentinelIntersection({ conversationId, intersecting: false });
  }, [
    clearUserScrollIntent,
    historyHydrated,
    initialReading,
    latestReadingSignature,
    maintainLatestPosition,
    positionLatest,
    props.onLoadNavigationTurn,
    props.state.conversationId,
    props.state.transcriptRevision,
    props.searchTurnNavigation?.target.turnId,
    readingTurnLoaded,
    scrollController,
    synchronizeTranscriptViewport,
    turnRowsByKey,
  ]);

  /** 首条消息直接贴顶自然生长，第 2/N 条进入自适应动态尾台并弹簧滚动至合适阅读位。 */
  const submitFollowLatest = useCallback(
    (container: HTMLElement) => {
      pendingStageBaselineKeyRef.current = null;
      clearUserScrollIntent();
      const hasPriorHistory = latestUserRowIndex > 0 && Boolean(latestUserRowKey);
      const effect = scrollController.onMessageSubmitted(hasPriorHistory);
      if (effect.type === 'stage_latest_turn' && latestUserRowKey) {
        if (stagedUserRowKeyRef.current !== latestUserRowKey) cancelScrollSpring();
        stagedUserRowKeyRef.current = latestUserRowKey;
        setReturnToLatestVisible(false);
        if (!syncTailStage(container, true)) positionLatest(container);
        maintainLatestPosition();
        return;
      }
      cancelScrollSpring();
      stagedUserRowKeyRef.current = null;
      if (tailSpacerRef.current) tailSpacerRef.current.style.blockSize = '0px';
      if (effect.type === 'scroll_to_bottom') {
        positionLatest(container);
        setReturnToLatestVisible(false);
        maintainLatestPosition();
      }
    },
    [cancelScrollSpring, clearUserScrollIntent, latestUserRowIndex, latestUserRowKey, maintainLatestPosition, positionLatest, scrollController, syncTailStage],
  );

  useLayoutEffect(() => {
    const container = containerRef.current;
    const conversationId = props.state.conversationId;
    const revision = props.localSubmissionRevision ?? 0;
    const tracked = trackedLocalSubmissionRef.current;
    if (!conversationId || tracked.conversationId !== conversationId) {
      trackedLocalSubmissionRef.current = { conversationId, revision };
      return;
    }
    if (!container || revision <= tracked.revision) return;
    tracked.revision = revision;
    if (latestUserRowKey && latestUserRowKey !== trackedUserMessageRef.current.key) {
      submitFollowLatest(container);
      return;
    }
    pendingStageBaselineKeyRef.current = latestUserRowKey ?? '__empty__';
  }, [latestUserRowKey, props.localSubmissionRevision, props.state.conversationId, submitFollowLatest]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const baseline = pendingStageBaselineKeyRef.current;
    if (!container || baseline === null || !latestUserRowKey || latestUserRowKey === baseline) return;
    submitFollowLatest(container);
  }, [latestUserRowKey, submitFollowLatest]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const conversationId = props.state.conversationId;
    if (awaitingReplyConversationIdRef.current !== conversationId) {
      awaitingReplyConversationIdRef.current = conversationId;
      awaitingReplyMessageIdsRef.current = new Set();
    }
    const previousIds = awaitingReplyMessageIdsRef.current;
    const newlyAwaitingIds = awaitingReplyMessageIds.filter((clientId) => !previousIds.has(clientId));
    awaitingReplyMessageIdsRef.current = new Set(awaitingReplyMessageIds);
    const newestSubmittedMessageId = newlyAwaitingIds.at(-1);
    if (!container || !newestSubmittedMessageId) return;
    // 首次水合带回的旧排队消息只按普通历史定位；只有当前工作面明确提交的新消息才建立新轮次锚点。
    if (historyHydrated && !activeTurnTrackingInitializedRef.current) return;
    submitFollowLatest(container);
  }, [awaitingReplyMessageIds, historyHydrated, props.state.conversationId, submitFollowLatest]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const conversationId = props.state.conversationId;
    if (!container || !historyHydrated || !conversationId) return;
    const tracked = trackedUserMessageRef.current;
    if (!tracked.initialized || tracked.conversationId !== conversationId) {
      trackedUserMessageRef.current = { conversationId, key: lastUserKey ?? null, initialized: true };
      return;
    }
    const previousKey = tracked.key;
    tracked.key = lastUserKey ?? null;
    if (!lastUserKey || lastUserKey === previousKey || lastInputFromAgent) return;

    // 以可见用户消息身份作为发送锚点，覆盖“发送后很快被 accepted/完成，来不及进入 awaitingReply 列表”的快速路径。
    submitFollowLatest(container);
  }, [historyHydrated, lastInputFromAgent, lastUserKey, props.state.conversationId, submitFollowLatest]);

  useEffect(() => {
    const resolution = resolveCompletedItemAnnouncement(completedAnnouncementTrackerRef.current, items, props.language);
    completedAnnouncementTrackerRef.current = resolution.tracker;
    if (resolution.announcement) setCompletedAnnouncement(resolution.announcement);
  }, [items, props.language, props.state.transcriptRevision]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !historyHydrated) return;
    if (!activeTurnTrackingInitializedRef.current) {
      // 首次水合得到的活动轮次属于既有会话现场，不能误当成当前页面刚开始的新轮次。
      activeTurnTrackingInitializedRef.current = true;
      previousTurnIdRef.current = activeTurnId;
      return;
    }
    if (activeTurnId && previousTurnIdRef.current !== activeTurnId) {
      const effect = scrollController.onTurnStarted();
      if (effect.type === 'stage_latest_turn') {
        if (!syncTailStage(container, false)) positionLatest(container);
        setReturnToLatestVisible(false);
        maintainLatestPosition();
      } else if (effect.type === 'scroll_to_bottom') {
        positionLatest(container);
        setReturnToLatestVisible(false);
        maintainLatestPosition();
      }
    }
    previousTurnIdRef.current = activeTurnId;
  }, [activeTurnId, historyHydrated, latestSubmittedMessageId, maintainLatestPosition, positionLatest, scrollController, syncTailStage]);

  /** 记录上次已完成贴底收敛的内容指纹；热切回且隐藏期间内容未变时跳过同步 scrollHeight 强制回流。 */
  const lastMaintainedSignatureRef = useRef<string | null>(null);
  const previousMaintainVisibleRef = useRef(retainedVisible);
  useLayoutEffect(() => {
    const wasVisible = previousMaintainVisibleRef.current;
    previousMaintainVisibleRef.current = retainedVisible;
    if (!retainedVisible) return;
    const signature = `${props.state.conversationId}:${props.state.transcriptRevision}:${props.state.itemOrder.length}:${props.state.itemOrder.at(-1) ?? ''}:${historyHydrated}:${Boolean(props.historyLoading)}:${props.creationStatus?.state ?? ''}:${props.creationStatus?.error ?? ''}`;
    if (!wasVisible && historyPositioned && lastMaintainedSignatureRef.current === signature) return;
    lastMaintainedSignatureRef.current = signature;
    // 原位文字变化由实际行高和 DOM 观察器接管，只有条目增删或重排需要主动贴底。
    maintainLatestPosition();
  }, [
    historyHydrated,
    historyPositioned,
    maintainLatestPosition,
    props.creationStatus?.error,
    props.creationStatus?.state,
    props.historyLoading,
    props.state.conversationId,
    props.state.itemOrder,
    props.state.transcriptRevision,
    retainedVisible,
  ]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !historyHydrated || !retainedVisible || typeof MutationObserver !== 'function') return;
    // 会话切换时，快照行可以先以稳定 key 进入虚拟窗口，Markdown 再在后续
    // 微任务中补入正文。此时 transcriptRevision、行 key 和初次尺寸都可能不变，
    // 仅靠 React effect / ResizeObserver 会漏掉这次内容水合。DOM 正文变化只负责
    // 唤醒统一的按帧调度器；是否贴底仍由 scroll controller 的两态决定。
    const observer = new MutationObserver((records) => {
      // 思考引擎合并文字节点不会改变外层位置，实际行高变化由尺寸观察器负责。
      if (records.some(({ target }) => container.contains(target) && !(target instanceof Element ? target : target.parentElement)?.closest('[data-reasoning-stream="true"]'))) maintainLatestPosition();
    });
    observer.observe(container, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [historyHydrated, maintainLatestPosition, props.state.conversationId, retainedVisible]);

  /** 用户主动展开过程时进入静态阅读，避免内容增高后的自动贴底移动入口。 */
  const beginProcessReading = useCallback(() => {
    cancelScrollSpring();
    clearUserScrollIntent();
    scrollController.onExplicitHistoryRequest();
    setReturnToLatestVisible(true);
  }, [cancelScrollSpring, clearUserScrollIntent, scrollController]);

  /** 整轮开合时记录按钮位置，以便本次操作完成后保留入口。 */
  const setTranscriptRowExpanded = useCallback(
    (rowKey: string, open: boolean, trigger: HTMLButtonElement): void => {
      beginProcessReading();
      pendingProcessAnchorRef.current = { trigger, top: trigger.getBoundingClientRect().top };
      setRowExpansionOverrides((current) => {
        if (current.get(rowKey) === open) return current;
        const next = new Map(current);
        next.set(rowKey, open);
        return next;
      });
    },
    [beginProcessReading],
  );

  useLayoutEffect(() => {
    /** 只对本次点击定位一次，后续内容变化由浏览器锚定。 */
    const pendingAnchor = pendingProcessAnchorRef.current;
    /** 会话切换或卸载期间不再补偿旧容器。 */
    const container = containerRef.current;
    if (!pendingAnchor || !container) return;
    pendingProcessAnchorRef.current = null;
    if (!container.contains(pendingAnchor.trigger) || userScrollIntentRef.current) return;
    const displacement = pendingAnchor.trigger.getBoundingClientRect().top - pendingAnchor.top;
    if (displacement !== 0) container.scrollTop += displacement;
    synchronizeTranscriptViewport(container);
  }, [expandedRowKeys, synchronizeTranscriptViewport]);

  /** 每轮一个入口，面板选择该轮任一成员时保持高亮。 */
  function renderTurnSubagents(turnId: string): ReactNode {
    if (!props.onOpenSubagent || !subagentsByTurn.size) return null;
    const agents = subagentsByTurn.get(turnByAnyIdentity(props.state.turnsByProviderId, turnId)?.id ?? turnId);
    if (!agents?.length) return null;
    const selected = agents.find((agent) => agent.id === props.selectedSubagentThreadId);
    const summary = subagentSummary(agents, props.language);
    const targetId = selected?.id ?? summary.targetId ?? agents[0]!.id;
    const count = props.language === 'zh-CN' ? `${agents.length} 个智能体` : `${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}`;
    return (
      <Button unstyled type="button" className="session-turn-subagent-summary" aria-expanded={Boolean(selected)} onClick={(event) => props.onOpenSubagent?.(event.currentTarget, targetId)}>
        <SubagentAvatarStack agents={agents} />
        <span className="session-turn-subagent-label">
          {count} ·{' '}
          <span className="session-subagent-summary" data-tone={summary.tone}>
            {summary.label}
          </span>
        </span>
        <CaretRightIcon size={13} aria-hidden="true" />
      </Button>
    );
  }

  /** 正文已外置流式输出但所属轮次仍在运行时，统一判定是否保持顶部单一活体标题（兼容本地与 Provider 双轮次身份）。 */
  const isStreamingReplyTurn = (turnId: string, turn: NativeTurnSnapshot | undefined, replyVisible: boolean, handoff: boolean): boolean => {
    if (!replyVisible || handoff || !showActiveStatus || !activeTurnId) return false;
    if (activeStatusKind !== 'executing' && activeStatusKind !== 'cached_summary') return false;
    if (activeTurnId !== turnId && activeTurnId !== turn?.id && activeTurnId !== turn?.providerTurnId) return false;
    if (props.state.terminalTurnIds[turnId] || (turn?.id && props.state.terminalTurnIds[turn.id]) || (turn?.providerTurnId && props.state.terminalTurnIds[turn.providerTurnId])) return false;
    return turn ? isActiveSessionTurn(turn) : true;
  };
  const turnUsageFor = (turnId: string | null | undefined, turn?: NativeTurnSnapshot): ConversationTurnUsage | null =>
    (turnId ? props.state.sessionMetrics?.turnUsage?.[turnId] : undefined) ??
    (turn?.providerTurnId ? props.state.sessionMetrics?.turnUsage?.[turn.providerTurnId] : undefined) ??
    (turn?.id ? props.state.sessionMetrics?.turnUsage?.[turn.id] : undefined) ??
    null;
  const renderStreamingReplyHeader = (turn: NativeTurnSnapshot | undefined, itemCount?: number, usage?: ConversationTurnUsage | null): ReactNode => (
    <SessionProcessStatusHeader
      language={props.language}
      titleText={props.language === 'zh-CN' ? '正在执行' : 'Executing'}
      waiting={false}
      paused={activeStatusKind === 'cached_summary'}
      compacting={false}
      compactingRatio={null}
      turn={turn}
      requests={props.state.pendingRequests}
      itemCount={itemCount}
      usage={usage}
    />
  );

  const renderTranscriptTurnRow = (row: TranscriptViewportRow): ReactNode => {
    if (row.kind === 'system_message')
      return (
        <SystemMessageNotice
          message={row.message}
          language={props.language}
          onRetry={
            row.message.operation === 'navigation_body' && row.message.targetTurnId && props.onLoadNavigationTurn
              ? async () => {
                  await props.onLoadNavigationTurn!(row.message.targetTurnId!);
                  recoverSystemMessage(systemScope, row.message);
                }
              : undefined
          }
        />
      );
    if (row.kind === 'turn_failure') {
      /** 最新明确失败的轮次允许手动续跑；错误分类只解释原因，不隐藏恢复入口。 */
      const retryable =
        row.status === 'failed' &&
        // 送达尚未核对的提交只开放原恢复入口，不能从旧失败卡发起另一条续接。
        !props.state.queue?.submissions.some((submission) => ['queued', 'paused', 'dispatching', 'active'].includes(submission.status)) &&
        !props.state.activeTurnId &&
        latestTurn?.providerTurnId === row.turnId;
      return <TurnFailureCard failure={row.failure} status={row.status} occurredAt={row.occurredAt} language={props.language} onRetry={retryable && props.onRetryFailedTurn ? () => props.onRetryFailedTurn?.(row.turnId) : undefined} />;
    }
    /** 邻近视口的预读失败留在原位；只有显式跳转失败才生成系统消息。 */
    if (row.kind === 'navigation_placeholder')
      return (
        <NavigationHistoryPlaceholder
          rowKey={row.key}
          onReadSuccess={() => {
            for (const message of systemMessages) if (message.operation === 'navigation_body' && message.targetTurnId === row.entry.turnId) recoverSystemMessage(systemScope, message);
          }}
          entry={row.entry}
          language={props.language}
          readError={props.state.snapshot?.v2Paging?.historyByTurn?.[row.entry.providerTurnId ?? row.entry.turnId]?.error ?? props.state.snapshot?.v2Paging?.historyByTurn?.[row.entry.turnId]?.error}
          onLoad={historyHydrated ? props.onLoadNavigationTurn : undefined}
          onScheduleAutoLoad={schedulePlaceholderPrefetch}
          onReadError={
            props.onSaveSystemMessage && navigationTargetKey === row.entry.rowKey
              ? (error) => recordSystemMessage(systemScope, error, 'navigation_body', '会话正文读取失败。', { entryId: row.entry.placement?.entryId ?? null, turnId: row.entry.turnId })
              : undefined
          }
        />
      );
    if (row.kind === 'answered_request') return <AnsweredRequestHistory request={row.request} language={props.language} />;
    if (row.kind === 'turn_work') {
      const turn = props.state.turnsByProviderId[row.turnId];
      /** 分段的轮次只在最后一处过程摘要下显示进度。 */
      const isTurnSummary = projectedTurnWorkKeyByTurn.get(row.turnId) === row.key;
      const agentSummary = isTurnSummary ? renderTurnSubagents(row.turnId) : null;
      const summaryLabel = isTurnSummary && isPendingOperationTurn(row.turnId) ? operationProcessingLabel : undefined;
      const handoff = handoffTurnIds.has(row.turnId);
      /** 缺少过程详情时仍保留同一轮次的进度位置。 */
      const progressWithoutDisclosure =
        summaryLabel || agentSummary ? (
          <div className="session-turn-process-control">
            {summaryLabel}
            {agentSummary}
          </div>
        ) : null;
      /** 过程沿已有分页范围补齐，展开本身不改变读取方向。 */
      const processPaging = turnDetailPaging(props.state.snapshot, row.processGroup?.id ?? turn?.providerTurnId ?? row.turnId);
      /** 只有首次读取时，正常完成态优先从头阅读。 */
      const turnCompleted = props.state.terminalTurnIds[row.turnId] === 'completed' || turn?.status === 'completed';
      const processPageComplete = processPaging?.loaded && !processPaging.hasMore;
      /** 只有可补读的完成轮次需要等待最终数量，普通只读投影仍直接展示现有完整数据。 */
      const processContentPending = Boolean(row.loadMore && turnCompleted && props.state.snapshot?.snapshotV2 && renderProps.onLoadTurnProcess && !processPageComplete);
      /** 倒序读取时，自动补页边界放在已读过程之前。 */
      const earlierProcess = processPaging?.direction === 'tail';
      /** 活动、失败及中断轮次展开后，进入缺页边界时继续补读。 */
      const pageSentinel =
        row.loadMore && processPaging && ((processPaging.loaded && processPaging.hasMore) || processPaging.error) && renderProps.onLoadTurnProcess ? (
          <TurnProcessPageSentinel enabled={expandedRowKeys.has(turnProcessExpansionKey(row.key))} paging={processPaging} turnId={row.turnId} group={row.processGroup} onLoad={renderProps.onLoadTurnProcess} />
        ) : null;
      const expansionKey = turnProcessExpansionKey(row.key);
      const containsCompletionAnchor = row.segments.some(
        (segment) =>
          Boolean(segment.summary && transcriptRowContainsItemKey(segment.summary, completionAnchorKeyByTurn[row.turnId])) || segment.rows.some((child) => transcriptRowContainsItemKey(child, completionAnchorKeyByTurn[row.turnId])),
      );
      /** 缺少轮次快照时沿用过程行自身的实时状态。 */
      const turnActive = turn ? isActiveSessionTurn(turn) : row.live;
      /** 只有当前输入所属的活动轮次显示外置进展。 */
      const processLive = row.live && turnActive;
      /** 整轮优先使用目录总数，只有完整明细才能兜底；系统消息两侧的普通阶段仍按本段计数。 */
      const isReplySummary = Boolean(row.replyVisible && isTurnSummary);
      const catalogCount = isReplySummary ? operationCountsByTurn.get(row.turnId) : row.processGroup?.itemCount;
      let processActivityCount: number | undefined;
      if (isReplySummary) {
        const completeDetails = props.state.snapshot?.snapshotV2 ? processPageComplete : Boolean(props.state.snapshot);
        processActivityCount = completeDetails ? Math.max(catalogCount ?? 0, row.loadedOperationCountBeforeSplit ?? turnProcessActivityCount(row.segments)) : catalogCount;
      } else {
        const groupCount = row.loadedOperationCountBeforeSplit === undefined ? catalogCount : undefined;
        processActivityCount = Math.max(groupCount ?? 0, turnProcessActivityCount(row.segments));
      }
      /** 过程展开后保留原始顺序；完成轮次的中途说明也在这里回看。 */
      const renderProcessSegments = (active: boolean): ReactNode =>
        row.segments.map((segment, segmentIndex) => {
          /** 阶段说明属于过程内容，模型回复正文始终独立显示。 */
          const summary = segment.summary;
          /** 完成后包含中途说明，运行中只包含思考与操作明细。 */
          const rows = segment.rows;
          if (!summary && rows.length === 0) return null;
          return (
            <section className="session-turn-process-stage" data-current={row.live && projectedTurnWorkKeyByTurn.get(row.turnId) === row.key && segmentIndex === row.segments.length - 1 ? true : undefined} key={segment.key}>
              {summary ? (
                <div className="session-turn-stage-summary">
                  {renderTranscriptRow(summary, transcriptRowRenderOptions(renderProps, items, false, motionFocus, lastUserKey, 'inline', enteringItemIds, maintainLatestPosition, responseAnnotationsByItemId, liveReasoning))}
                </div>
              ) : null}
              {rows.map((child) => {
                const content = renderTranscriptRow(
                  child,
                  transcriptRowRenderOptions(
                    renderProps,
                    items,
                    !row.replyVisible && showActiveStatus && activeTurnId === row.turnId,
                    motionFocus,
                    lastUserKey,
                    /** 整轮展开在统一细轨内直接平铺全部阶段与操作，避免点开用时后再嵌套二次折叠。 */
                    'inline',
                    enteringItemIds,
                    maintainLatestPosition,
                    responseAnnotationsByItemId,
                    liveReasoning,
                  ),
                );
                return active ? (
                  <div className="session-live-turn-row" key={child.key} data-navigation-row-key={child.key}>
                    {content}
                  </div>
                ) : (
                  <div key={child.key} data-navigation-row-key={child.key}>
                    {content}
                  </div>
                );
              })}
            </section>
          );
        });
      const hasProcessDetails = catalogCount !== undefined || row.segments.length > 0 || (row.loadMore && turnProcessAvailable(props.state.snapshot, turn?.providerTurnId ?? turn?.id ?? row.turnId));
      const tailStatus = activeTail?.key === row.key ? status : null;
      const headerOnly = tailStatus?.showFeed === false;
      const rowExpanded = !headerOnly && expandedRowKeys.has(expansionKey);
      const loadFullProcess = turnCompleted || Boolean(tailStatus);
      const count = handoff && isTurnSummary ? undefined : processActivityCount || undefined;
      const replyStillStreaming = Boolean(!tailStatus && isTurnSummary && turnActive && isStreamingReplyTurn(row.turnId, turn, Boolean(row.replyVisible), handoff));
      if (tailStatus || replyStillStreaming) liveHeaderSeenTurnsRef.current.add(row.turnId);
      const completedFromLive = !tailStatus && !replyStillStreaming && Boolean(row.replyVisible) && liveHeaderSeenTurnsRef.current.has(row.turnId);
      const closingLiveSnapshot = (completedFromLive || replyStillStreaming) && !completedHandoffConsumedRef.current.has(row.turnId) ? liveHandoffByTurnRef.current.get(row.turnId) : undefined;
      const turnUsage = turnUsageFor(row.turnId, turn);
      const stageDurationMs = row.stageAttached && !row.replyVisible ? (row.processGroup?.durationMs ?? fallbackSegmentDurationMs(row.segments)) : null;
      const summaryUsage = row.stageAttached ? row.processGroup?.usage : isTurnSummary && (row.replyVisible || !turnActive) ? turnUsage : null;
      const activeSummaryHeader = tailStatus ? (
        <SessionProcessStatusHeader {...tailStatus} turn={turn} requests={props.state.pendingRequests} itemCount={count} usage={turnUsage} />
      ) : replyStillStreaming ? (
        renderStreamingReplyHeader(turn, count, turnUsage)
      ) : null;
      return (
        <>
          {hasProcessDetails ? (
            <SessionTurnProcessDisclosure
              language={props.language}
              afterSummary={agentSummary}
              summaryLabel={summaryLabel}
              turn={handoff || (turnActive && !row.replyVisible) || !isTurnSummary || (row.stageAttached && turnActive) ? undefined : turn}
              replyVisible={row.replyVisible}
              requests={props.state.pendingRequests}
              itemCount={count}
              stageAttached={row.stageAttached}
              stageDurationMs={stageDurationMs}
              usage={summaryUsage}
              loading={Boolean(row.loadMore && processPaging?.loading)}
              error={row.loadMore ? processPaging?.error : null}
              contentPending={processContentPending}
              open={rowExpanded}
              headerOnly={headerOnly}
              completedFromLive={completedFromLive}
              closingLiveStream={closingLiveSnapshot}
              onClosingLiveStreamDone={() => {
                completedHandoffConsumedRef.current.add(row.turnId);
                liveHandoffByTurnRef.current.delete(row.turnId);
              }}
              statusHeader={activeSummaryHeader}
              renderLiveStream={
                tailStatus?.showFeed
                  ? () => {
                      const feed = (
                        <TranscriptV2ContentBoundary item={tailStatus.liveThought?.item} onLoadContent={renderProps.onLoadV2Content}>
                          <SessionLiveProcessFeed
                            {...tailStatus}
                            totalCount={count}
                            enteringItemKeys={enteringItemIds}
                            onOpenResource={renderProps.onOpenResource}
                            onLoadResourcePreview={renderProps.onLoadResourcePreview}
                            onLoadToolResult={renderProps.onLoadV2ToolResult}
                            onLoadContent={renderProps.onLoadV2Content}
                            renderThoughtDetail={(item) => (
                              <TranscriptV2ContentBoundary item={item} onLoadContent={renderProps.onLoadV2Content}>
                                <SessionReasoningText className="session-reasoning-original" text={item.text} streaming={false} />
                              </TranscriptV2ContentBoundary>
                            )}
                          />
                        </TranscriptV2ContentBoundary>
                      );
                      const measuredHeight = containerRef.current?.querySelector<HTMLElement>('.session-live-stream-shell')?.getBoundingClientRect().height ?? 96;
                      completedHandoffConsumedRef.current.delete(row.turnId);
                      liveHandoffByTurnRef.current.set(row.turnId, { node: feed, height: Math.max(36, Math.round(measuredHeight)) });
                      return feed;
                    }
                  : undefined
              }
              onOpenChange={(open, trigger) => setTranscriptRowExpanded(expansionKey, open, trigger)}
              loadKey={tailStatus && processPaging?.loaded && processPaging.hasMore ? `${row.key}:partial` : row.processGroup?.id}
              onOpen={async () => {
                if (!row.loadMore) return;
                if (turnProcessNeedsLoad(processPaging, loadFullProcess) && (row.replyVisible || row.processGroup || !props.onLoadNavigation)) await renderProps.onLoadTurnProcess?.(row.turnId, loadFullProcess, row.processGroup);
                await renderProps.onLoadTurnArtifacts?.(row.turnId);
              }}
            >
              {earlierProcess ? pageSentinel : null}
              {rowExpanded || (!headerOnly && !tailStatus?.showFeed) ? renderProcessSegments(processLive) : null}
              {rowExpanded && tailStatus?.liveThought && !tailStatus.thoughtInProcess ? (
                <TranscriptV2ContentBoundary item={tailStatus.liveThought.item} onLoadContent={renderProps.onLoadV2Content}>
                  <SessionReasoningText
                    key={tailStatus.liveThought.key}
                    className="session-current-status-text"
                    text={isReasoningProcessText(tailStatus.liveThought.item) ? tailStatus.liveThought.item.text : tailStatus.liveThought.text}
                    streaming={tailStatus.liveThought.streaming}
                    paused={tailStatus.paused}
                  />
                </TranscriptV2ContentBoundary>
              ) : null}
              {earlierProcess ? null : pageSentinel}
            </SessionTurnProcessDisclosure>
          ) : (
            progressWithoutDisclosure
          )}
          {!turnActive && containsCompletionAnchor ? renderTurnArtifacts(row.turnId, renderProps, completionAnchorKeyByTurn[row.turnId]) : null}
        </>
      );
    }
    const rowItems = row.kind === 'item' ? [row.item] : row.items;
    const lastRowItem = rowItems[rowItems.length - 1]!;
    const turn = props.state.turnsByProviderId[lastRowItem.turnId];
    const anchorsTurnArtifacts = completionAnchorKeyByTurn[lastRowItem.turnId] === lastRowItem.key;
    /** 正文之后还有交付资源时，耗时仍显示在正文之前。 */
    const anchorsTurnSummary = turnSummaryAnchorKeyByTurn[lastRowItem.turnId] === lastRowItem.key;
    /** 未加载过程的轮次使用已有的摘要回退位置。 */
    const isTurnSummary = anchorsTurnSummary && !projectedTurnWorkKeyByTurn.has(lastRowItem.turnId);
    const turnUsage = isTurnSummary ? turnUsageFor(lastRowItem.turnId, turn) : null;
    const agentSummary = isTurnSummary ? renderTurnSubagents(lastRowItem.turnId) : null;
    const summaryLabel = isTurnSummary && isPendingOperationTurn(lastRowItem.turnId) ? operationProcessingLabel : undefined;
    const handoff = handoffTurnIds.has(lastRowItem.turnId);
    /** 未加载过程或没有操作的轮次，也在非空正文出现时显示耗时。 */
    const replyVisible = (isFinalAnswerItem(lastRowItem) || (lastRowItem.turnId === activeTurnId && isStreamingSdkReply(lastRowItem))) && Boolean(transcriptItemText(lastRowItem).trim());
    const v2PagingKey = turn?.providerTurnId ?? turn?.id ?? lastRowItem.turnId;
    const deferredItemCount = handoff ? undefined : operationCountsByTurn.get(v2PagingKey);
    const expansionKey = turnProcessExpansionKey(v2PagingKey);
    const v2ProcessPaging = turnDetailPaging(props.state.snapshot, v2PagingKey);
    /** 没有详情的完成轮次首次从头读取，已有末页继续复用。 */
    const turnCompleted = props.state.terminalTurnIds[lastRowItem.turnId] === 'completed' || turn?.status === 'completed';
    const v2Turn = props.state.snapshot?.snapshotV2
      ? [...props.state.snapshot.snapshotV2.recentClosedTurns, ...(props.state.snapshot.snapshotV2.activeTurn ? [props.state.snapshot.snapshotV2.activeTurn] : [])].find(
          (candidate) => candidate.id === turn?.id || (turn?.providerTurnId && candidate.providerTurnId === turn.providerTurnId),
        )
      : undefined;
    // 入口只能来自可见过程事实。缺少 turn summary 或仅有历史视图会隐藏的 reasoning，
    // 都不能凭最终回答臆造一个展开后为空的“查看处理过程”。
    const historicalProcessAvailable = Boolean(v2Turn?.process.available) || operationCountsByTurn.has(v2PagingKey);
    const showV2DeferredDetails = Boolean(isTurnSummary && historicalProcessAvailable && (replyVisible || !turn || !isActiveSessionTurn(turn)));
    const deferredReplyStillStreaming = isTurnSummary && isStreamingReplyTurn(lastRowItem.turnId, turn, replyVisible, handoff);
    if (deferredReplyStillStreaming) liveHeaderSeenTurnsRef.current.add(lastRowItem.turnId);
    const deferredCompletedFromLive = !deferredReplyStillStreaming && replyVisible && liveHeaderSeenTurnsRef.current.has(lastRowItem.turnId);
    const summaryTurn = handoff ? undefined : turn;
    const showStaticMetrics = (summaryTurn || turnUsage) && (replyVisible || (turn && !isActiveSessionTurn(turn)));
    /** 只剩用户输入的结束轮次仍先显示输入，随后显示其耗时。 */
    const opensWithUserMessage = itemRole(lastRowItem) === 'user';
    /** 同一消息仅渲染一次，根据消息角色决定它与轮次摘要的先后关系。 */
    const content = renderTranscriptRow(row, transcriptRowRenderOptions(renderProps, items, showActiveStatus, motionFocus, lastUserKey, 'detail', enteringItemIds, maintainLatestPosition, responseAnnotationsByItemId, liveReasoning));
    return (
      <>
        {opensWithUserMessage ? content : null}
        {showV2DeferredDetails ? (
          <SessionTurnProcessDisclosure
            language={props.language}
            afterSummary={agentSummary}
            summaryLabel={summaryLabel}
            turn={summaryTurn}
            replyVisible={replyVisible}
            requests={props.state.pendingRequests}
            labelKind={historicalProcessAvailable ? 'process' : 'details'}
            itemCount={deferredItemCount}
            usage={turnUsage}
            loading={Boolean(v2ProcessPaging?.loading)}
            error={v2ProcessPaging?.error}
            contentPending={Boolean(turnCompleted && renderProps.onLoadTurnProcess && (!v2ProcessPaging?.loaded || v2ProcessPaging.hasMore))}
            open={expandedRowKeys.has(expansionKey)}
            completedFromLive={deferredCompletedFromLive}
            statusHeader={deferredReplyStillStreaming ? renderStreamingReplyHeader(turn, deferredItemCount, turnUsage) : undefined}
            onOpenChange={(open, trigger) => setTranscriptRowExpanded(expansionKey, open, trigger)}
            onOpen={async () => {
              if (turnProcessNeedsLoad(v2ProcessPaging, turnCompleted)) await renderProps.onLoadTurnProcess?.(lastRowItem.turnId, turnCompleted);
              await renderProps.onLoadTurnArtifacts?.(lastRowItem.turnId);
            }}
          >
            {null}
          </SessionTurnProcessDisclosure>
        ) : null}
        {/* 无过程明细时，整轮指标和智能体入口可各自独立显示。 */}
        {isTurnSummary && !showV2DeferredDetails && (summaryLabel || showStaticMetrics || agentSummary) ? (
          <div className="session-turn-process-control" data-before-message={(replyVisible && !deferredReplyStillStreaming && !summaryLabel) || undefined}>
            {summaryLabel ??
              (showStaticMetrics &&
                (deferredReplyStillStreaming ? (
                  renderStreamingReplyHeader(turn, deferredItemCount, turnUsage)
                ) : (
                  <SessionProcessSummary language={props.language} usage={turnUsage} scope="turn" focusableUsage>
                    {summaryTurn ? <SessionTurnDuration turn={summaryTurn} requests={props.state.pendingRequests} language={props.language} replyVisible={replyVisible} wrapMetric prefix={<ClockIcon aria-hidden="true" />} /> : null}
                  </SessionProcessSummary>
                )))}
            {agentSummary}
          </div>
        ) : null}
        {opensWithUserMessage ? null : content}
        {anchorsTurnArtifacts ? renderTurnArtifacts(lastRowItem.turnId, renderProps, lastRowItem.key) : null}
      </>
    );
  };

  return (
    <ConversationImageResourcesContext.Provider value={imageResourceContext}>
      <output className="session-sr-only session-transcript-announcement" aria-live="polite" aria-atomic="true">
        {completedAnnouncement ? <span key={completedAnnouncement.key}>{completedAnnouncement.text}</span> : null}
      </output>
      {resourcePaging?.error ? (
        <InlineNotice
          variant="strip"
          edge="docked"
          tone="error"
          busy={resourcePaging.loading}
          className="session-resource-load-error"
          actions={
            <NoticeActionButton
              action="primary"
              disabled={resourcePaging.loading}
              onClick={() => {
                return Promise.resolve(renderProps.onLoadConversationResources?.(resourceRecoveryEntryIds)).catch(() => undefined);
              }}
            >
              <ArrowClockwiseIcon aria-hidden="true" />
              {props.language === 'zh-CN' ? '重试' : 'Retry'}
            </NoticeActionButton>
          }
        >
          {props.language === 'zh-CN' ? '链接与附件信息读取失败。' : 'Unable to load links and attachments.'}
        </InlineNotice>
      ) : null}
      <div
        ref={shellRef}
        className="session-transcript-shell"
        data-history-hydrated={historyHydrated || undefined}
        data-history-ready={historyReady || undefined}
        data-history-loading={!historyReady || undefined}
        data-local-submission={initialLocalSubmissionRef.current || undefined}
        aria-busy={!historyReady || undefined}
        data-navigation-ready={(showNavigation && !navigation.error) || undefined}
      >
        <section
          ref={containerRef}
          className="session-transcript"
          data-reading-history={returnToLatestVisible || undefined}
          role="log"
          tabIndex={-1}
          aria-live="off"
          aria-label={props.language === 'zh-CN' ? '对话记录' : 'Conversation transcript'}
          onClickCapture={(event) => {
            /** 嵌套操作入口也进入历史阅读，键盘与鼠标沿用同一行为。 */
            const trigger =
              event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.session-activity-group .session-turn-process-control > button, .session-activity-item-detail > summary, .session-activity-images > summary') : null;
            if (trigger) beginProcessReading();
          }}
          onWheel={(event) => {
            if (isProcessScrollTarget(event.target)) return;
            if (event.deltaY !== 0) beginUserScrollIntent();
            if (event.deltaY < 0) armHistoryPaging();
          }}
          onTouchStart={(event) => {
            if (!isProcessScrollTarget(event.target)) beginUserScrollIntent();
          }}
          onPointerDown={(event) => {
            if (isProcessScrollTarget(event.target)) return;
            const container = event.currentTarget;
            const rect = container.getBoundingClientRect();
            const scrollbarEdgeWidth = Math.max(12, container.offsetWidth - container.clientWidth);
            const scrollbarPointer = event.pointerType === 'mouse' && event.clientX >= rect.right - scrollbarEdgeWidth;
            const interactiveTarget = event.target instanceof Element && event.target.closest('button, input, textarea, select, a, [contenteditable="true"]');
            if (event.pointerType === 'mouse' && !scrollbarPointer && !interactiveTarget) container.focus({ preventScroll: true });
            if (event.pointerType !== 'mouse' || scrollbarPointer) beginUserScrollIntent(true);
          }}
          onKeyDown={(event) => {
            if (!transcriptVerticalScrollKeys.has(event.key) || isProcessScrollTarget(event.target)) return;
            const target = event.target;
            if (target instanceof Element && target.closest('button, input, textarea, select, a, [contenteditable="true"]')) return;
            beginUserScrollIntent();
          }}
          onScroll={(event) => {
            const container = event.currentTarget;
            const userDriven = userScrollIntentRef.current;
            const mode = userDriven ? scrollController.onUserScroll(metrics(container)) : scrollController.getState();
            if (mode.mode === 'static' && tailSpacerRef.current && tailSpacerRef.current.offsetHeight > 0) {
              // 尾台已完全落在视口下方时无感归零，防止回滑底部时出现残留空白区。
              const realMaxScroll = container.scrollHeight - tailSpacerRef.current.offsetHeight - container.clientHeight;
              if (container.scrollTop <= realMaxScroll - 24) {
                stagedUserRowKeyRef.current = null;
                tailSpacerRef.current.style.blockSize = '0px';
              }
            }
            setReturnToLatestVisible(mode.mode === 'static');
            if (userDriven && mode.mode === 'static') armHistoryPaging();
            if (userDriven && mode.mode !== 'static') maintainLatestPosition();
            if (userDriven && !userScrollPointerActiveRef.current) scheduleUserScrollIntentEnd();
            viewportVirtualizer.synchronizeViewport(container);
            syncScrolledTop(container);
            scheduleVisibleReadingRow();
            scheduleLatestContentVisibility();
          }}
        >
          <V2HistoryPageSentinel
            key={props.state.conversationId}
            state={props.state}
            enabled={historyPagingArmed && !navigation.snapshot}
            onIntersectionChange={updateHistorySentinelIntersection}
            onLoadEarlier={renderProps.onLoadEarlierHistory ? loadEarlierHistory : undefined}
          />
          {turnRows.length > 0 ? (
            <div
              ref={viewportVirtualizer.windowRef}
              className="session-transcript-window"
              data-rendered-row-count={viewportVirtualizer.projection.renderedRowCount}
              data-total-row-count={turnRows.length}
              data-measurement-cache-count={viewportVirtualizer.measurementCacheSize}
            >
              {viewportVirtualizer.projection.slots.map((slot) => {
                if (slot.kind === 'spacer') {
                  return <div key={slot.key} className="session-transcript-window-spacer" style={{ blockSize: slot.height }} aria-hidden="true" />;
                }
                const row = turnRowsByKey.get(slot.rowKey);
                if (!row) return null;
                return (
                  <div
                    key={slot.key}
                    ref={viewportVirtualizer.rowRef(row.key)}
                    className="session-transcript-window-row"
                    data-transcript-row-key={row.key}
                    data-transcript-attention-target={row.key === attentionRowKey || undefined}
                    data-pinned={pinnedRowKeys.has(row.key) || undefined}
                    onFocusCapture={() => setFocusedRowKey(row.key)}
                    onBlurCapture={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) setFocusedRowKey((current) => (current === row.key ? null : current));
                    }}
                  >
                    {renderTranscriptTurnRow(row)}
                  </div>
                );
              })}
            </div>
          ) : !showActiveStatus && !waitingForOperation && queuedSubmissions.length === 0 && historyHydrated ? (
            <p className="session-transcript-empty">
              {props.historyOnly
                ? props.language === 'zh-CN'
                  ? '这条历史会话没有可显示的消息。'
                  : 'This historical conversation has no visible messages.'
                : props.language === 'zh-CN'
                  ? '发送消息，开始对话。'
                  : 'Send a message to start a conversation.'}
            </p>
          ) : null}
          {showCreationStatus && props.creationStatus ? <SessionCreationNotice key={props.state.conversationId} status={props.creationStatus} language={props.language} /> : null}
          {status && !activeTail && !(operationSummaryVisible && activeTurnId && isPendingOperationTurn(activeTurnId)) ? (
            <TranscriptV2ContentBoundary item={status.liveThought?.item} onLoadContent={renderProps.onLoadV2Content}>
              <TranscriptActiveStatus
                key={props.state.providerReconnectTurnId ?? activeTurnId ?? props.state.conversationId}
                status={status}
                turn={activeTurnId ? turnByAnyIdentity(props.state.turnsByProviderId, activeTurnId) : undefined}
                requests={props.state.pendingRequests}
                usage={turnUsageFor(activeTurnId, activeTurnId ? turnByAnyIdentity(props.state.turnsByProviderId, activeTurnId) : undefined)}
                onResize={requestLatestPositionAfterGeometryChange}
              />
            </TranscriptV2ContentBoundary>
          ) : null}
          {!showActiveStatus && waitingForOperation && !operationSummaryVisible ? <TranscriptActiveStatus status={buildLiveProcessDescriptor({ language: props.language, kind: 'executing' })} /> : null}
          {!props.historyOnly && props.state.transportState === 'failed' && props.state.error?.code === 'ZEUS_SESSION_CONNECTION_RETRIES_EXHAUSTED' ? (
            <ConversationNotice
              label={props.language === 'zh-CN' ? '连接失败' : 'Connection failed'}
              actions={
                props.onReconnect ? (
                  <NoticeActionButton action="primary" onClick={() => props.onReconnect?.()}>
                    <ArrowClockwiseIcon aria-hidden="true" />
                    {props.language === 'zh-CN' ? '重试' : 'Retry'}
                  </NoticeActionButton>
                ) : null
              }
            >
              {props.language === 'zh-CN' ? '连接已断开。' : 'Connection lost.'}
            </ConversationNotice>
          ) : null}
          {interactionAuthorityMissing && props.state.activeTurnId ? <InteractionAuthorityMissingNotice language={props.language} turnId={props.state.activeTurnId} onInterrupt={props.onInterrupt} /> : null}
          <span ref={latestContentMarkerRef} className="session-latest-content-marker" aria-hidden="true" />
          <div ref={tailSpacerRef} className="session-tail-stage-spacer" aria-hidden="true" />
        </section>
        {showNavigation ? <ConversationNavigation key={props.state.conversationId} entries={navigationEntries} activeRowKey={activeNavigationKey} language={props.language} shellRef={shellRef} onNavigate={navigateToEntry} /> : null}
        <V2HistoryPageStatus state={props.state} language={props.language} enabled={historyPagingArmed && historyPagingRequested} intersecting={historySentinelIntersecting} />
        <Button
          unstyled
          type="button"
          className="session-return-latest"
          data-visible={returnToLatestVisible || undefined}
          aria-hidden={!returnToLatestVisible}
          aria-label={props.language === 'zh-CN' ? '返回最新消息' : 'Return to latest'}
          data-icon-tooltip={props.language === 'zh-CN' ? '返回最新消息' : 'Return to latest'}
          tabIndex={returnToLatestVisible ? 0 : -1}
          onClick={() => {
            const container = containerRef.current;
            if (!container) return;
            const effect = scrollController.onExplicitLatestRequest();
            if (effect.type !== 'scroll_to_bottom') return;
            stagedUserRowKeyRef.current = null;
            if (tailSpacerRef.current) tailSpacerRef.current.style.blockSize = '0px';
            clearUserScrollIntent();
            setReturnToLatestVisible(false);
            springScrollTo(container, container.scrollHeight - container.clientHeight, 14, { followBottom: true });
          }}
        >
          <ArrowDownIcon size={16} weight="bold" aria-hidden="true" />
        </Button>
        <TranscriptHistoryLoading
          visible={!historyReady && (Boolean(props.historyLoading) || (!props.creationStatus && props.state.transportState !== 'failed'))}
          initializing={Boolean(props.state?.transcriptInitializing)}
          language={props.language}
        />
      </div>
    </ConversationImageResourcesContext.Provider>
  );
}

/** 冷读取沿用原加载层，只区分位置准备与普通历史读取。 */
function TranscriptHistoryLoading(props: { visible: boolean; initializing: boolean; language: SessionUiLanguage }) {
  return (
    <section className="session-transcript-loading" data-visible={props.visible || undefined} role={props.visible ? 'status' : undefined} aria-hidden={!props.visible} aria-live={props.visible ? 'polite' : undefined}>
      <span className="session-transcript-loading-content" aria-hidden="true">
        <span className="session-transcript-loading-turn" data-speaker="user">
          <span className="session-loading-line" />
        </span>
        <span className="session-transcript-loading-turn" data-speaker="assistant">
          <span className="session-loading-line" />
          <span className="session-loading-line" />
          <span className="session-loading-line" />
        </span>
      </span>
      <strong>{props.initializing ? (props.language === 'zh-CN' ? '正在准备会话历史' : 'Preparing conversation history') : props.language === 'zh-CN' ? '正在加载会话' : 'Loading conversation'}</strong>
    </section>
  );
}

function V2HistoryPageSentinel(props: { state: NativeSessionState; enabled: boolean; onIntersectionChange: (intersecting: boolean) => void; onLoadEarlier?: () => void | Promise<void> }) {
  const paging = props.state.snapshot?.v2Paging?.history;
  const sentinelRef = useRef<HTMLSpanElement | null>(null);
  const requestedCursorRef = useRef<string | null>(null);
  const [intersecting, setIntersecting] = useState(false);
  const cursor = [paging?.nextCursor ?? '', props.state.systemMessagesCursor ?? ''].join(':');
  const visible = Boolean(props.state.snapshot?.snapshotV2 && paging && (paging.hasMore || paging.error || props.state.systemMessagesCursor));
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    if (typeof IntersectionObserver === 'undefined') {
      setIntersecting(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        setIntersecting(entries.some((entry) => entry.isIntersecting));
      },
      { root: sentinel.closest('.session-transcript'), rootMargin: '0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => props.onIntersectionChange(intersecting), [intersecting, props.onIntersectionChange]);
  useEffect(() => {
    if (!props.enabled || !intersecting || cursor === ':' || (!paging?.hasMore && !props.state.systemMessagesCursor) || paging?.loading || paging?.error || !props.onLoadEarlier || requestedCursorRef.current === cursor) return;
    requestedCursorRef.current = cursor;
    void Promise.resolve(props.onLoadEarlier()).catch(() => undefined);
  }, [cursor, intersecting, paging?.error, paging?.hasMore, paging?.loading, props.enabled, props.onLoadEarlier, props.state.systemMessagesCursor]);
  if (!visible) return null;
  return <span ref={sentinelRef} className="session-v2-history-sentinel" aria-hidden="true" />;
}

function V2HistoryPageStatus(props: { state: NativeSessionState; language: SessionUiLanguage; enabled: boolean; intersecting: boolean }) {
  const paging = props.state.snapshot?.v2Paging?.history;
  if (!props.enabled || !props.intersecting || !props.state.snapshot?.snapshotV2 || !paging || (!paging.loading && !paging.hasMore && !paging.error)) return null;
  if (paging.error) {
    const zh = props.language === 'zh-CN';
    const { summary, openDetails } = resolveInlineApplicationError(paging.error, { language: zh ? 'zh-CN' : 'en' });
    return (
      <InlineNotice
        variant="strip"
        tone="error"
        className="session-v2-history-status"
        data-state="error"
        role="alert"
        actions={
          openDetails ? (
            <NoticeActionButton action="details" onClick={openDetails}>
              {zh ? '查看详情' : 'View details'}
            </NoticeActionButton>
          ) : null
        }
      >
        {summary}
      </InlineNotice>
    );
  }
  return (
    <section className="session-v2-history-status" data-state="loading" role="status" aria-live="polite">
      {props.language === 'zh-CN' ? '正在读取更早消息…' : 'Loading earlier messages…'}
    </section>
  );
}

/** 只在缺页边界进入会话视口时补读，过程内不增加分页或重试按钮。 */
function TurnProcessPageSentinel(props: {
  enabled: boolean;
  paging: NonNullable<ReturnType<typeof turnDetailPaging>>;
  turnId: string;
  group?: ConversationProcessGroup;
  onLoad: NonNullable<ConversationTranscriptProps['onLoadTurnProcess']>;
}) {
  /** 观察真实的缺页位置，收起或滚动其他容器不触发读取。 */
  const sentinelRef = useRef<HTMLSpanElement>(null);
  /** 同一游标最多请求一次，失败或没有推进时停止自动补页。 */
  const requestedCursorRef = useRef<string | null>(null);
  /** 可见性独立于已读数据，重新展开复用控制器保留的分页范围。 */
  const [intersecting, setIntersecting] = useState(false);
  useEffect(() => {
    /** 缺页标记随折叠内容挂载，观察器随内容卸载释放。 */
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    /** 沿用时间线的滚动容器与边界观察方式。 */
    const observer = new IntersectionObserver((entries) => setIntersecting(entries.some((entry) => entry.isIntersecting)), { root: sentinel.closest('.session-transcript') });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!props.enabled || !intersecting || !props.paging.hasMore || props.paging.loading || props.paging.error || requestedCursorRef.current === props.paging.cursor) return;
    requestedCursorRef.current = props.paging.cursor;
    void Promise.resolve(props.onLoad(props.turnId, false, props.group)).catch(() => undefined);
  }, [intersecting, props.enabled, props.onLoad, props.paging.cursor, props.paging.error, props.paging.hasMore, props.paging.loading, props.turnId, props.group]);
  return <span ref={sentinelRef} className="session-turn-process-page-sentinel" data-process-page aria-hidden="true" />;
}

/** 创建与重试共用执行状态顶栏，失败继续保留原位恢复入口。 */
function SessionCreationNotice(props: { status: SessionCreationStatus; language: SessionUiLanguage }) {
  const reconnectVisible = useDelayedReconnectStatus(props.status.state === 'retrying');
  const zh = props.language === 'zh-CN';
  if (props.status.state !== 'creating' && props.status.state !== 'retrying') {
    const errorValue = props.status.errorCause ?? props.status.error ?? props.status.message;
    const tone: InlineNoticeTone = props.status.state === 'warning' ? 'warning' : 'error';
    const { summary, openDetails } = resolveInlineApplicationError(errorValue, { language: zh ? 'zh-CN' : 'en' });
    return (
      <InlineNotice
        variant="beacon"
        tone={tone}
        className={`session-creation-status is-${props.status.state}`}
        aria-live="assertive"
        actions={
          props.status.onRetry || openDetails ? (
            <>
              {props.status.onRetry ? (
                <NoticeActionButton action="primary" onClick={() => props.status.onRetry?.()}>
                  <ArrowClockwiseIcon aria-hidden="true" />
                  {props.status.retryLabel ?? (zh ? '重试' : 'Retry')}
                </NoticeActionButton>
              ) : null}
              {openDetails ? (
                <NoticeActionButton action="details" onClick={openDetails}>
                  {zh ? '查看详情' : 'View details'}
                </NoticeActionButton>
              ) : null}
            </>
          ) : null
        }
      >
        {summary}
      </InlineNotice>
    );
  }
  return (
    <TranscriptActiveStatus
      status={buildLiveProcessDescriptor({
        language: props.language,
        kind: props.status.state === 'retrying' ? 'reconnecting' : 'executing',
        reconnectAttempt: props.status.retryAttempt ?? 1,
        reconnectAttempts: props.status.maxRetries ?? 5,
        reconnectVisible,
      })}
    />
  );
}

/** 暂停等待沿用底部状态行；报错与异常提示统一使用墨轨信标（一律分行）。 */
function ConversationNotice(props: {
  children: ReactNode;
  label: string;
  role?: 'alert' | 'status';
  tone?: InlineNoticeTone;
  busy?: boolean;
  prefix?: ReactNode;
  detail?: ReactNode;
  actions?: ReactNode;
  deliveryState?: 'unconfirmed' | 'failed' | 'provider-stop-pending' | 'interaction-recovery-pending';
}) {
  if (props.role === 'status' && !props.prefix && !props.actions) {
    return (
      <section className={`session-transcript-thinking${props.deliveryState ? ' session-message-delivery-feedback' : ''}`} data-state={props.deliveryState} role="status" aria-live="polite" aria-label={props.label}>
        {props.children}
      </section>
    );
  }
  const tone: InlineNoticeTone = props.tone ?? (props.role === 'status' ? 'neutral' : props.deliveryState === 'unconfirmed' ? 'warning' : 'error');
  return (
    <InlineNotice
      variant="beacon"
      tone={tone}
      busy={props.busy}
      prefix={props.prefix}
      detail={props.detail}
      actions={props.actions}
      className={`session-turn-failure${props.deliveryState ? ' session-message-delivery-feedback' : ''}`}
      data-state={props.deliveryState}
      role={props.role ?? 'alert'}
      aria-live={props.role === 'status' ? 'polite' : 'assertive'}
      aria-label={props.label}
    >
      {props.children}
    </InlineNotice>
  );
}

/** 会话运行错误和轮次失败共用墨轨信标；动作按「主恢复 → 次处置 → 查看详情」排列。 */
function ConversationErrorNotice(props: { error: unknown; language: SessionUiLanguage; label: string; tone?: InlineNoticeTone; busy?: boolean; children?: ReactNode }) {
  const zh = props.language === 'zh-CN';
  const { summary, openDetails } = resolveInlineApplicationError(props.error, { language: zh ? 'zh-CN' : 'en' });
  return (
    <ConversationNotice
      label={props.label}
      tone={props.tone}
      busy={props.busy}
      actions={
        props.children || openDetails ? (
          <>
            {props.children}
            {openDetails ? (
              <NoticeActionButton action="details" onClick={openDetails}>
                {zh ? '查看详情' : 'View details'}
              </NoticeActionButton>
            ) : null}
          </>
        ) : null
      }
    >
      {summary}
    </ConversationNotice>
  );
}

/** 系统消息沿用墨轨信标外观；恢复后退回中性信标并隐藏重试入口。 */
export function SystemMessageNotice(props: { message: ConversationSystemMessageInput; language: SessionUiLanguage; busy?: boolean; onRetry?: () => void | Promise<void> }) {
  /** 防止用户重复点击同一读取操作。 */
  const [pending, setPending] = useState(false);
  /** 重试失败只更新原消息的交互反馈，不生成嵌套错误。 */
  const [retryFailed, setRetryFailed] = useState(false);
  /** 重试只由当前消息提供真实操作，绝不推断模型续跑。 */
  async function retry(): Promise<void> {
    if (!props.onRetry || pending || props.busy) return;
    setPending(true);
    setRetryFailed(false);
    try {
      await props.onRetry();
    } catch {
      setRetryFailed(true);
    } finally {
      setPending(false);
    }
  }
  const zh = props.language === 'zh-CN';
  const recovered = Boolean(props.message.recoveredAt);
  const errorPayload = {
    message: props.message.detail,
    code: props.message.errorCode,
    traceId: props.message.traceId,
    operation: props.message.operation,
    occurredAt: props.message.occurredAt,
    commandDelivery: props.message.commandDelivery,
  };
  const showDetails = () => reportApplicationError(errorPayload, { language: zh ? 'zh-CN' : 'en', summary: props.message.summary, title: zh ? 'Zeus 系统消息' : 'Zeus system message', showDetails: true });
  return (
    <ConversationNotice
      label={zh ? 'Zeus 系统消息' : 'Zeus system message'}
      role={recovered ? 'status' : 'alert'}
      tone={recovered ? 'neutral' : 'error'}
      busy={pending || props.busy}
      prefix={zh ? 'Zeus 系统消息' : 'Zeus'}
      detail={retryFailed ? (zh ? '重试未成功。' : 'Retry failed.') : undefined}
      actions={
        !recovered ? (
          <>
            {props.onRetry ? (
              <NoticeActionButton action="primary" busy={pending || props.busy} disabled={pending || props.busy} onClick={() => retry()}>
                <ArrowClockwiseIcon aria-hidden="true" />
                {pending || props.busy ? (zh ? '正在重试…' : 'Retrying…') : zh ? '重试' : 'Retry'}
              </NoticeActionButton>
            ) : null}
            <NoticeActionButton action="details" onClick={showDetails}>
              {zh ? '查看详情' : 'View details'}
            </NoticeActionButton>
          </>
        ) : undefined
      }
    >
      {props.message.summary}
    </ConversationNotice>
  );
}

/** 终态说明沿用本轮发生时间及用户发起的恢复操作。 */
function TurnFailureCard(props: { failure: NativeTurnFailureSnapshot; status?: 'failed' | 'interrupted'; occurredAt: string; language: SessionUiLanguage; onRetry?: () => void | Promise<void> }) {
  /** 请求提交期间禁用重复点击，失败原因保留在原提示中。 */
  const [pending, setPending] = useState(false);
  /** 手动续跑失败不能覆盖原轮次的官方错误。 */
  const [retryError, setRetryError] = useState<unknown>(null);
  /** 续跑沿用会话的耐久发送链路，未知结果不产生第二个提交。 */
  async function retry(): Promise<void> {
    if (pending || !props.onRetry) return;
    setPending(true);
    setRetryError(null);
    try {
      await props.onRetry();
    } catch (error) {
      setRetryError(error);
    } finally {
      setPending(false);
    }
  }
  /** 错误名称和详情入口使用同一语言。 */
  const zh = props.language === 'zh-CN';
  const label = props.status === 'interrupted' ? (zh ? '本轮已中断' : 'Turn interrupted') : zh ? '本轮执行失败' : 'Turn failed';
  return (
    <ConversationErrorNotice error={{ ...props.failure, occurredAt: props.occurredAt }} language={props.language} label={label} tone={props.status === 'interrupted' ? 'warning' : 'error'} busy={pending}>
      {props.onRetry ? (
        <NoticeActionButton action="primary" busy={pending} disabled={pending} onClick={() => retry()}>
          <ArrowClockwiseIcon aria-hidden="true" />
          {pending ? (zh ? '正在重试…' : 'Retrying…') : zh ? '重试' : 'Retry'}
        </NoticeActionButton>
      ) : null}
      {retryError ? (
        <NoticeActionButton action="details" onClick={() => reportApplicationError(retryError, { language: zh ? 'zh-CN' : 'en', showDetails: true })}>
          {zh ? '重试失败原因' : 'Retry failure details'}
        </NoticeActionButton>
      ) : null}
    </ConversationErrorNotice>
  );
}

export type TranscriptRow =
  | {
      kind: 'item';
      key: string;
      item: NativeSessionItemBuffer;
      /** 结构化回答与 PLAN 已答题共用回显，作为处理过程行参与分组。 */
      questionAnswer?: AnsweredRequestHistoryProps['request'];
    }
  | { kind: 'answered_request'; key: string; request: NativePendingRequest }
  | {
      kind: 'activity';
      key: string;
      items: NativeSessionItemBuffer[];
      category: SessionActivityCategory;
      motionActive: boolean;
    };

/** 同轮同原因的运行错误只显示首次，完整诊断仍在会话记录中。 */
function collapseRepeatedErrorItems(items: readonly NativeSessionItemBuffer[]): NativeSessionItemBuffer[] {
  const seen = new Set<string>();
  const result: NativeSessionItemBuffer[] = [];
  for (const item of items) {
    if (itemRole(item) !== 'error') {
      result.push(item);
      continue;
    }
    // Provider 事件异常仍保留首条原始诊断；后续相同错误只在展示层合并，避免一轮出现多张相同红卡。
    const key = `${item.turnId}\u0000${transcriptErrorFingerprint(visibleThreadItemError(item)) || item.providerItemId || item.key}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

/** 核对错误码、消息和原因链，避免把共用一个错误码的不同故障合并。 */
function transcriptErrorFingerprint(error: unknown): string {
  /** 统一空白以兼容轮次诊断与原始事件的格式差异。 */
  const reasons: string[][] = [];
  for (let reason: UserFacingErrorCause | undefined = userFacingErrorCause(error); reason; reason = reason.cause) {
    if (reason.code || reason.message) reasons.push([reason.code ?? '', reason.message.replace(/\s+/gu, ' ').trim()]);
  }
  return reasons.length ? JSON.stringify(reasons) : '';
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function primitiveValue(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
}

export interface TranscriptTurnWorkRow {
  /** 系统消息切段前已加载的操作数，只有明细完整时可用于整轮摘要。 */
  loadedOperationCountBeforeSplit?: number;
  /** 局部组使用持久边界与权威总数；整轮回看不限定局部边界。 */
  processGroup?: ConversationProcessGroup;
  /** 已由下一条同轮说明结束的阶段，在说明上方显示操作摘要。 */
  stageAttached?: boolean;
  kind: 'turn_work';
  key: string;
  turnId: string;
  segments: TranscriptTurnProcessSegment[];
  live: boolean;
  loadMore: boolean;
  /** 最终正文已可见时切换过程展示，Provider 轮次仍可能继续流式输出。 */
  replyVisible?: boolean;
}

export interface TranscriptTurnProcessSegment {
  key: string;
  summary: TranscriptRow | null;
  rows: TranscriptRow[];
}

export type TranscriptTurnRow = TranscriptRow | TranscriptTurnWorkRow;

/** 目录补齐尚未读取的发言位置，不伪造一条可编辑或可发送的消息。 */
type TranscriptViewportRow =
  | TranscriptTurnRow
  | { kind: 'system_message'; key: string; message: ConversationSystemMessageInput & { transcript?: ConversationTranscriptEnvelope } }
  | { kind: 'navigation_placeholder'; key: string; entry: TranscriptNavigationEntry }
  | { kind: 'turn_failure'; key: string; turnId: string; status: 'failed' | 'interrupted'; occurredAt: string; failure: NativeTurnFailureSnapshot };

/** 从真实可见行取得已有位置，不用更新时间重排普通消息。 */
function systemMessageRowPlacement(row: TranscriptViewportRow): { entryId: string; order: number | null } | undefined {
  if (row.kind === 'system_message') return row.message.transcript?.placement;
  if (row.kind === 'navigation_placeholder') return row.entry.placement;
  if (row.kind === 'turn_failure' || row.kind === 'answered_request') return undefined;
  if (row.kind === 'turn_work') {
    /** 过程行使用首个真实子行的位置。 */
    const first = row.segments.flatMap((segment) => [...(segment.summary ? [segment.summary] : []), ...segment.rows])[0];
    return first ? systemMessageRowPlacement(first) : undefined;
  }
  return (row.kind === 'item' ? row.item : row.items[0])?.transcript?.placement;
}

/** 系统消息从首条用户发言之后按原位置插入，首发前的诊断不进入正文。 */
export function projectSystemMessageRows(
  rows: readonly TranscriptViewportRow[],
  messages: readonly (ConversationSystemMessageInput & { transcript?: ConversationTranscriptEnvelope })[],
  draftFirstSubmittedAt?: string,
): TranscriptViewportRow[] {
  /** 保持原正文顺序，只插入系统消息。 */
  const result = [...rows];
  if (!messages.length) return result;
  /** 未加载的历史发言也有目录占位，草稿、系统操作和答题卡都不能替代用户首发。 */
  const firstInput = rows.find((row) => (row.kind === 'item' && !row.questionAnswer && itemRole(row.item) === 'user') || (row.kind === 'navigation_placeholder' && !row.entry.requestId));
  /** 创建失败后仍以实际发送时间为界，已保存的会话使用首条用户消息。 */
  const firstSentAt = draftFirstSubmittedAt ?? (firstInput ? transcriptViewportRowTime(firstInput) : undefined);
  if (firstSentAt === undefined) return result;
  /** 已保存的首条发言还可按持久位置判断。 */
  const firstOrder = firstInput && systemMessageRowPlacement(firstInput)?.order;
  for (const message of [...messages].sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id))) {
    /** 旧的后台目录错误保留诊断记录，不再占用聊天正文。 */
    if (message.operation === 'navigation') continue;
    /** 草稿错误即使在首发后才补写，也不能重新进入正文。 */
    const order = message.transcript?.placement.order;
    if (order != null && firstOrder != null && order < firstOrder) continue;
    if ((!message.relatedEntryId || order == null || firstOrder == null) && message.occurredAt < firstSentAt) continue;
    /** 折叠的过程也不能吞掉消息边界；后续工具流式追加留在提示之后。 */
    for (let rowIndex = 0; rowIndex < result.length; rowIndex += 1) {
      const row = result[rowIndex]!;
      if (row.kind !== 'turn_work') continue;
      const children = row.segments.flatMap((segment) => [...(segment.summary ? [segment.summary] : []), ...segment.rows]);
      const relatedIndex = children.findIndex((child) => systemMessageRowPlacement(child)?.entryId === message.relatedEntryId);
      const boundary =
        order != null
          ? children.findIndex((child) => (systemMessageRowPlacement(child)?.order ?? -Infinity) > order)
          : relatedIndex >= 0
            ? relatedIndex + 1
            : children.findIndex((child) => transcriptViewportRowTime(child) > message.occurredAt);
      if (boundary <= 0 || boundary >= children.length) continue;
      /** 原组身份留在前段，后段以固定系统消息身份命名。 */
      const suffix = `${row.key}:after-system:${message.id}`;
      const loadedOperationCountBeforeSplit = row.loadedOperationCountBeforeSplit ?? turnProcessActivityCount(row.segments);
      result.splice(
        rowIndex,
        1,
        { ...row, loadedOperationCountBeforeSplit, segments: [{ key: row.key, summary: null, rows: children.slice(0, boundary) }], live: false },
        { ...row, key: suffix, loadedOperationCountBeforeSplit, segments: [{ key: suffix, summary: null, rows: children.slice(boundary) }] },
      );
      rowIndex += 1;
    }
    const anchorIndex = message.relatedEntryId ? result.findIndex((row) => systemMessageRowPlacement(row)?.entryId === message.relatedEntryId) : -1;
    let index =
      order != null
        ? result.findIndex((row) => {
            const placement = systemMessageRowPlacement(row);
            return placement?.order != null && placement.order > order;
          })
        : anchorIndex >= 0
          ? anchorIndex + 1
          : result.findIndex((row) => transcriptViewportRowTime(row) > message.occurredAt);
    if (index < 0) index = result.length;
    /** 相同消息后的多个待确认提示保持首次发生顺序。 */
    while (order == null && index < result.length && result[index]?.kind === 'system_message' && transcriptViewportRowTime(result[index]!) <= message.occurredAt) index += 1;
    result.splice(index, 0, { kind: 'system_message', key: `system-message:${message.id}`, message });
  }
  return result;
}

/** 失败属于发生时的会话记录，不依附最后一条消息或整个列表的底部。 */
export function projectTranscriptFailureRows(rows: readonly TranscriptViewportRow[], turns: NativeSessionState['turnsByProviderId']): TranscriptViewportRow[] {
  /** 本地与服务端身份可能指向同一轮，失败记录按持久轮次身份去重。 */
  const knownTurns = [...new Map(Object.values(turns).map((turn) => [turn.id, turn])).values()].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
  /** 已由后续轮次接管的旧续接错误不进入虚拟列表，避免空行留下估算高度。 */
  const latestTurn = knownTurns.at(-1);
  /** 重连进度由活动轮次显示，终态失败与带明确原因的中断共用原轮次提示。 */
  const failures: Extract<TranscriptViewportRow, { kind: 'turn_failure' }>[] = knownTurns
    .filter((turn) => (turn.status === 'failed' || turn.status === 'interrupted') && turn.error && (turn.error.code !== 'ZEUS_MODEL_RESPONSE_RETRYING' || turn === latestTurn))
    .map<Extract<TranscriptViewportRow, { kind: 'turn_failure' }>>((turn) => ({
      kind: 'turn_failure',
      key: `turn-failure:${turn.id}`,
      turnId: turn.providerTurnId ?? turn.id,
      status: turn.status === 'interrupted' ? 'interrupted' : 'failed',
      occurredAt: turn.completedAt ?? turn.updatedAt ?? turn.createdAt,
      failure: turn.error!,
    }))
    .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
  /** 顺序归并只插入失败记录，不重排既有消息、过程或历史占位。 */
  const result: TranscriptViewportRow[] = [];
  /** 每条失败只消费一次，长历史不会逐轮重复扫描。 */
  let cursor = 0;
  for (const row of rows) {
    /** 结束时间不会被后续流式刷新覆盖，普通记录使用首次进入时间线的时间。 */
    const occurredAt = transcriptViewportRowTime(row);
    while (cursor < failures.length) {
      /** 未被模型接手的后续消息仍属于队尾，即使排队提交早于本轮失败。 */
      const failure = failures[cursor]!;
      /** 同轮开场消息和已归位的历史失败消息不能被误判为队尾待发消息。 */
      const pendingAfterFailure = row.kind === 'item' && isUnacceptedTranscriptMessage(row.item) && !isHistoricalFailedTranscriptMessage(row.item) && row.item.turnId !== failure.turnId;
      if (!pendingAfterFailure && (occurredAt < failure.occurredAt || (occurredAt === failure.occurredAt && transcriptTurnRowTurnId(row) === failure.turnId))) break;
      result.push(failure);
      cursor += 1;
    }
    result.push(row);
  }
  result.push(...failures.slice(cursor));
  return result;
}

/** 各类可见行共用稳定时间，折叠过程取首条记录，缺页占位取持久发言时间。 */
function transcriptViewportRowTime(row: TranscriptViewportRow): string {
  if (row.kind === 'system_message') return row.message.occurredAt;
  if (row.kind === 'turn_failure') return row.occurredAt;
  if (row.kind === 'navigation_placeholder') return row.entry.occurredAt;
  if (row.kind === 'turn_work') {
    /** 空过程没有可用于提前插入记录的时间。 */
    const first = row.segments.flatMap((segment) => [...(segment.summary ? [segment.summary] : []), ...segment.rows])[0];
    return first ? transcriptViewportRowTime(first) : '';
  }
  if (row.kind === 'answered_request') return row.request.resolvedAt ?? row.request.createdAt;
  return transcriptTimelineAt(row.kind === 'item' ? row.item : row.items[0]!);
}

/** 时间只用于失败提示和导航摘录，不参与正文条目排序。 */
function transcriptTimelineAt(item: NativeSessionItemBuffer): string {
  return item.timelineAt ?? item.updatedAt ?? '';
}

/** 真实正文行提供目录所需的身份、状态和短摘录。 */
function transcriptNavigationEntries(rows: readonly TranscriptTurnRow[], state: NativeSessionState): TranscriptNavigationEntry[] {
  /** 同轮补充发言共享最终答复，正式计划只作次选。 */
  const answers = new Map<string, { text: string; final: boolean }>();
  for (const row of rows) {
    if (row.kind !== 'item') continue;
    /** 使用会话已有的最终答复分类，不把思考和工具结果当回答。 */
    const final = isFinalAnswerItem(row.item);
    if (final || (row.item.type === 'plan' && !answers.get(row.item.turnId)?.final)) answers.set(row.item.turnId, { text: conversationNavigationExcerpt(transcriptItemText(row.item), 320), final });
  }
  return rows.flatMap((row): TranscriptNavigationEntry[] => {
    if (row.kind === 'turn_work')
      return transcriptNavigationEntries(
        row.segments.flatMap((segment) => [...(segment.summary ? [segment.summary] : []), ...segment.rows]),
        state,
      ).map((entry) => ({ ...entry, parentRowKey: row.key }));
    if (row.kind === 'answered_request') {
      /** 同步答题卡复用请求身份，整张卡只生成一条刻度。 */
      const excerpt = conversationQuestionNavigationExcerpt(row.request.payload, row.request.response, row.request.containsSecret);
      if (!excerpt || !row.request.turnId) return [];
      /** 正文使用模型轮次，历史加载使用本地轮次。 */
      const turn = state.turnsByProviderId[row.request.turnId];
      /** 与持久目录共享请求身份，不借用工具消息身份。 */
      const entry = {
        id: `request:${row.request.id}`,
        requestId: row.request.id,
        turnId: turn?.id ?? row.request.turnId,
        providerTurnId: turn?.providerTurnId ?? row.request.turnId,
        clientUserMessageId: null,
        providerItemId: null,
        sequence: 1,
        occurredAt: row.request.resolvedAt ?? row.request.createdAt,
        ...excerpt,
        status: row.request.status,
        loaded: true,
      };
      return [{ ...entry, rowKey: navigationRowKey(entry) }];
    }
    if (row.kind !== 'item' || itemRole(row.item) !== 'user') return [];
    /** 已显示的答题卡也属于已加载正文；等待回显不能再插入同身份的历史占位。 */
    const item = row.item;
    /** 无文字发言仍可按附件名称辨认。 */
    const attachments = Array.isArray(item.payload.attachments)
      ? item.payload.attachments
          .map((entry) => primitiveValue(recordValue(entry)?.name))
          .filter(Boolean)
          .join('、')
      : '';
    /** 已确认轮次优先使用模型身份，目录合并后保留本地读取身份。 */
    const turn = state.turnsByProviderId[item.turnId];
    /** 答题卡预览展示原问题和用户答案。 */
    const questionExcerpt = row.questionAnswer ? conversationQuestionNavigationExcerpt(row.questionAnswer.payload, row.questionAnswer.response, row.questionAnswer.containsSecret) : null;
    /** 持久行身份独立于模型编号；目录先于模型确认返回时仍能接管同一条正文。 */
    const entry = {
      id: item.localItemId ?? item.itemId,
      turnId: turn?.id ?? item.turnId,
      providerTurnId: turn?.providerTurnId ?? item.turnId,
      clientUserMessageId: item.clientUserMessageId ?? item.durableClientUserMessageId ?? null,
      providerItemId: item.providerItemId ?? null,
      sequence: typeof item.payload.v2Sequence === 'number' ? item.payload.v2Sequence : 0,
      occurredAt: transcriptTimelineAt(item),
      prompt: questionExcerpt?.prompt ?? conversationNavigationExcerpt(transcriptItemText(item) || attachments || item.resources.map((resource) => resource.displayName).join('、'), 160),
      response: questionExcerpt?.response ?? answers.get(item.turnId)?.text ?? '',
      status: state.terminalTurnIds[item.turnId] ?? turn?.status ?? item.status,
      loaded: true,
    };
    return [{ ...entry, rowKey: navigationRowKey(entry) }];
  });
}

/** 将缺失发言插回原有顺序，加载后的真实消息接管同一占位身份。 */
function projectNavigationRows(rows: readonly TranscriptTurnRow[], entries: readonly TranscriptNavigationEntry[]): TranscriptViewportRow[] {
  /** 模型、客户端和历史身份分别建索引，不按正文猜测关联。 */
  const byIdentity = new Map<string, TranscriptNavigationEntry>();
  for (const entry of entries) {
    byIdentity.set(`history:${entry.id}`, entry);
    if (entry.providerItemId) byIdentity.set(`provider:${entry.providerItemId}`, entry);
    if (entry.clientUserMessageId) byIdentity.set(`client:${entry.clientUserMessageId}`, entry);
  }
  /** 仅缺失正文的发言需要占位，重复标题的独立发送仍分别保留。 */
  const pending = entries.filter((entry) => !entry.loaded);
  /** 顺序合并保持原有处理过程与交付卡的相对次序。 */
  const result: TranscriptViewportRow[] = [];
  /** 顺序指针避免为每条历史重新扫描所有正文行。 */
  let cursor = 0;
  for (const row of rows) {
    /** 过程组以首条记录的时间确定其在用户发言之间的位置。 */
    const first = row.kind === 'turn_work' ? row.segments.flatMap((segment) => [...(segment.summary ? [segment.summary] : []), ...segment.rows])[0] : row;
    /** 稳定首次时间来自既有投影，不使用流式文本更新时间重排。 */
    const timestamp = transcriptViewportRowTime(row);
    /** 持久消息优先比较会话顺序，批量恢复的相同时间不能把后续占位提前。 */
    const sequence = first && first.kind !== 'answered_request' ? (first.kind === 'item' ? first.item : first.items[0])?.payload.v2Sequence : undefined;
    while (cursor < pending.length && (!pending[cursor]!.requestId && typeof sequence === 'number' && sequence > 0 ? pending[cursor]!.sequence < sequence : pending[cursor]!.occurredAt <= timestamp)) {
      /** 占位与未来真实行使用相同 key，保持阅读锚点。 */
      const entry = pending[cursor++]!;
      result.push({ kind: 'navigation_placeholder', key: entry.rowKey, entry });
    }
    if (row.kind === 'turn_work') {
      /** 仅投影已加载子行的身份，不在折叠过程内再插一份历史占位。 */
      const loadedEntries = entries.filter((entry) => entry.parentRowKey === row.key).map((entry) => ({ ...entry, loaded: true }));
      result.push({ ...row, segments: row.segments.map((segment) => ({ ...segment, rows: projectNavigationRows(segment.rows, loadedEntries) as TranscriptRow[] })) });
    } else if (row.kind === 'answered_request') {
      /** 卡片所在的真实行直接接管目录身份，点击不会停在占位上。 */
      const entry = byIdentity.get(`history:request:${row.request.id}`);
      result.push(entry ? { ...row, key: entry.rowKey } : row);
    } else if (row.kind === 'item' && itemRole(row.item) === 'user') {
      /** 客户端身份优先，历史页接管时不重建用户气泡所在的行。 */
      const entry =
        [row.item.clientUserMessageId, row.item.durableClientUserMessageId]
          .filter(Boolean)
          .map((id) => byIdentity.get(`client:${id}`))
          .find(Boolean) ??
        (row.item.providerItemId ? byIdentity.get(`provider:${row.item.providerItemId}`) : undefined) ??
        byIdentity.get(`history:${row.item.localItemId ?? row.item.itemId}`);
      result.push(entry ? { ...row, key: entry.rowKey } : row);
      // 用户消息已经接管占位时，仍为后续分页中的回复保留独立的可见补读入口。
      if (entry?.needsTurnContent) result.push({ kind: 'navigation_placeholder', key: `content:${entry.rowKey}`, entry });
    } else result.push(row);
  }
  for (; cursor < pending.length; cursor += 1) {
    /** 尾部尚未读取的发言仍占有真实位置。 */
    const entry = pending[cursor]!;
    result.push({ kind: 'navigation_placeholder', key: entry.rowKey, entry });
  }
  return result;
}

/** 只在占位真正靠近视口时读取对应轮次；失败保留在原位，等待用户重试。 */
function NavigationHistoryPlaceholder(props: {
  rowKey: string;
  entry: TranscriptNavigationEntry;
  language: SessionUiLanguage;
  /** 已有分页错误随会话保存，虚拟行重建不能自动重试同一次失败。 */
  readError?: string | null;
  onLoad?: (turnId: string) => Promise<void>;
  /** 自动预读交由父容器串行调度，显式点击重试直接执行。 */
  onScheduleAutoLoad?: (key: string, pending: PendingNavigationPlaceholder | null) => void;
  onReadError?: (error: unknown) => void;
  onReadSuccess?: () => void;
}) {
  /** 观察真实占位，虚拟列表远处保留的节点不能触发无关读取。 */
  const ref = useRef<HTMLElement | null>(null);
  /** 回调变化不触发再次读取；失败仍归属本次目标。 */
  const onReadError = useRef(props.onReadError);
  onReadError.current = props.onReadError;
  /** 成功回执也更新原错误，回调身份不触发重复读取。 */
  const onReadSuccess = useRef(props.onReadSuccess);
  onReadSuccess.current = props.onReadSuccess;
  /** 同一占位失败后不因重复相交自动重放。 */
  const [attempt, setAttempt] = useState(0);
  /** 错误回填不重新启动观察器，避免一次重试失败后再次自动读取。 */
  const readError = useRef(props.readError);
  readError.current = props.readError;
  /** 状态只影响此处占位，不覆盖整个会话。 */
  const [status, setStatus] = useState<{ loading: boolean; error: string | null }>({ loading: !props.readError, error: props.readError ? redactUserFacingErrorDetails(props.readError) : null });
  useEffect(() => {
    // 沿用真实分页失败；只有用户点击原位重试才再次进入读取流程。
    if (readError.current && attempt === 0) {
      setStatus({ loading: false, error: redactUserFacingErrorDetails(readError.current) });
      return;
    }
    if (!ref.current || !props.onLoad) return;
    /** 卸载或切换目标后不处理旧结果。 */
    let cancelled = false;
    /** 一次相交或重试只发起一次读取，避免调度复用后重复请求。 */
    let started = false;
    let observer: IntersectionObserver | null = null;
    const executeLoad = (): Promise<void> => {
      if (cancelled || started) return Promise.resolve();
      started = true;
      observer?.disconnect();
      setStatus({ loading: true, error: null });
      // 正文合并后由真实行接管；请求完成先于 React 提交，不能在这段间隙制造一次错误闪烁。
      /** 固定本次读取归属，切换会话后不借用新回调。 */
      const succeeded = onReadSuccess.current;
      return Promise.resolve()
        .then(() => props.onLoad!(props.entry.turnId))
        .then(() => {
          if (!cancelled) succeeded?.();
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setStatus({ loading: false, error: redactUserFacingErrorDetails(error instanceof Error ? error.message : '正文读取失败。') });
            if (onReadError.current) onReadError.current(error);
            else {
              /** 预读失败保留脱敏诊断，用户滚动到占位时可原位重试。 */
              const diagnostic = `会话正文预读失败。\n轮次：${props.entry.turnId}\n${redactUserFacingErrorDetails(error instanceof Error ? error.message : String(error))}`;
              console.warn('[Zeus runtime]', diagnostic);
              window.zeus?.reportRendererRuntimeError?.(diagnostic);
            }
          }
        });
    };
    if (attempt > 0) {
      void executeLoad();
      return () => {
        cancelled = true;
      };
    }
    observer = new IntersectionObserver(
      (entries) => {
        const isIntersecting = entries[entries.length - 1]?.isIntersecting ?? false;
        if (props.onScheduleAutoLoad) {
          props.onScheduleAutoLoad(props.rowKey, isIntersecting && !started && ref.current ? { element: ref.current, run: executeLoad } : null);
        } else if (isIntersecting) {
          void executeLoad();
        }
      },
      { root: ref.current.closest('.session-transcript'), rootMargin: `${navigationPlaceholderPrefetchMarginPx}px 0px` },
    );
    observer.observe(ref.current);
    return () => {
      cancelled = true;
      observer?.disconnect();
      props.onScheduleAutoLoad?.(props.rowKey, null);
    };
  }, [props.rowKey, props.entry.turnId, props.onLoad, props.onScheduleAutoLoad, props.language, attempt]);
  return (
    <section ref={ref} className="session-navigation-placeholder" aria-busy={status.loading}>
      {status.error && !props.onReadError ? (
        <InlineNotice
          variant="beacon"
          tone="error"
          actions={
            <NoticeActionButton action="primary" onClick={() => setAttempt((current) => current + 1)}>
              <ArrowClockwiseIcon aria-hidden="true" />
              {props.language === 'zh-CN' ? '重试' : 'Retry'}
            </NoticeActionButton>
          }
        >
          {status.error}
        </InlineNotice>
      ) : null}
    </section>
  );
}

interface TranscriptRowRenderOptions {
  props: ConversationTranscriptProps;
  items: readonly NativeSessionItemBuffer[];
  /** 正文操作和发送反馈服从同一处运行提示。 */
  showActiveStatus: boolean;
  motionFocus: SessionMotionFocus;
  lastUserKey: string | undefined;
  activityPresentation: 'inline' | 'detail';
  enteringItemIds: ReadonlySet<string>;
  onVisibleContentChange: () => void;
  responseAnnotationsByItemId: ReadonlyMap<string, ConversationResponseAnnotation[]>;
  liveReasoning: boolean;
}

/** 所有正文行共享当前运行提示与动效归属，避免重复占位。 */
function transcriptRowRenderOptions(
  props: ConversationTranscriptProps,
  items: readonly NativeSessionItemBuffer[],
  showActiveStatus: boolean,
  motionFocus: SessionMotionFocus,
  lastUserKey: string | undefined,
  activityPresentation: 'inline' | 'detail',
  enteringItemIds: ReadonlySet<string>,
  onVisibleContentChange: () => void,
  responseAnnotationsByItemId: ReadonlyMap<string, ConversationResponseAnnotation[]>,
  liveReasoning: boolean,
): TranscriptRowRenderOptions {
  return { props, items, showActiveStatus, motionFocus, lastUserKey, activityPresentation, enteringItemIds, onVisibleContentChange, responseAnnotationsByItemId, liveReasoning };
}

/** 按消息种类复用展示组件；阶段摘要保持原顺序，操作列表与命令详情分别按需展开。 */
function renderTranscriptRow(row: TranscriptRow, options: TranscriptRowRenderOptions): ReactNode {
  if (row.kind === 'answered_request') return <AnsweredRequestHistory request={row.request} language={options.props.language} />;
  if (row.kind === 'activity') {
    return (
      <SessionActivityGroup
        items={row.items}
        category={row.category}
        collapsible={options.activityPresentation === 'detail'}
        language={options.props.language}
        enteringItemKeys={options.enteringItemIds}
        motionActive={row.motionActive || row.items.some(isLiveActivityItem) || row.items.some((item) => item.key === options.motionFocus?.itemKey)}
        onOpenResource={options.props.onOpenResource}
        onLoadResourcePreview={options.props.onLoadResourcePreview}
        onLoadToolResult={options.props.onLoadV2ToolResult}
        onLoadContent={options.props.onLoadV2Content}
      />
    );
  }
  if (row.item.payload.processKind === 'warning' && itemRole(row.item) === 'error') {
    return <ConversationErrorNotice error={visibleThreadItemError(row.item)} language={options.props.language} label={options.props.language === 'zh-CN' ? '会话运行错误' : 'Conversation runtime error'} />;
  }
  // 已送达的异步回答直接使用 PLAN 已答题组件，不再套用户消息及其操作栏。
  if (row.questionAnswer && row.item.status === 'completed' && !row.item.optimistic) return <AnsweredRequestHistory request={row.questionAnswer} language={options.props.language} />;
  if (itemRole(row.item) === 'assistant' && classifyAssistantMessage(row.item.payload, row.item.phase) === 'question') {
    return <AsyncQuestionMessage item={row.item} state={options.props.state} language={options.props.language} onOpen={row.item.status === 'completed' ? options.props.onOpenAsyncQuestion : undefined} />;
  }
  if (row.item.type === 'plan') {
    return (
      <TranscriptV2ContentBoundary item={row.item} onLoadContent={options.props.onLoadV2Content}>
        <PlanSummary
          item={row.item}
          language={options.props.language}
          motionActive={row.item.key === options.motionFocus?.itemKey}
          panelOpen={isSameTranscriptItem(options.props.openPlanItem, row.item)}
          onSelectPlan={options.props.onSelectPlan}
        />
      </TranscriptV2ContentBoundary>
    );
  }
  // 持久思考正文沿用下面的共享过程消息；只有短暂运行摘要使用专门的状态行。
  if (normalizeItemType(row.item.type) === 'reasoning' && !isReasoningProcessText(row.item)) {
    return (
      <TranscriptV2ContentBoundary item={row.item} onLoadContent={options.props.onLoadV2Content}>
        <SessionReasoningSummary
          item={row.item}
          language={options.props.language}
          status={reasoningSummaryStatus(row.item, options.props.state)}
          motionActive={row.item.key === options.motionFocus?.itemKey}
          historyOnly={options.props.historyOnly}
          liveReasoning={options.liveReasoning}
        />
      </TranscriptV2ContentBoundary>
    );
  }
  /** 任务首发的失败也使用原消息反馈，重试期间由连接状态接管。 */
  const taskCreation = row.item.payload.taskPushLayout ? options.props.creationStatus : undefined;
  const queuedSubmission = queuedSubmissionForItem(row.item, options.props.state.queue);
  const pendingDraft = options.props.state.pendingDraftReturn?.submission;
  const draftReturn =
    pendingDraft && (transcriptPayloadString(row.item, 'submissionId') === pendingDraft.id || (pendingDraft.clientUserMessageId && transcriptUserMessageClientIds(row.item).includes(pendingDraft.clientUserMessageId))) ? pendingDraft : null;
  const showPendingDeliveryFeedback = Boolean(draftReturn) || (row.item.optimistic && (!taskCreation || taskCreation.state === 'failed') && shouldShowPendingMessageDeliveryFeedback(row.item, options.showActiveStatus));
  if (row.item.payload.internalOperation === true) {
    return (
      <MessageDeliveryOutcomeFeedback
        item={row.item}
        submissionId={queuedSubmission?.id}
        language={options.props.language}
        onRetryQueuedSubmission={options.props.onRetryQueuedSubmission}
        onReconnectCodex={options.props.onReconnectCodex}
        onCancelQueuedSubmission={options.props.onCancelQueuedSubmission}
        onOpenAiSettings={options.props.onOpenAiSettings}
      />
    );
  }
  const routeSwitch = options.activityPresentation === 'detail' ? routeSwitchForTranscriptItem(row.item, options.props.state.turnsByProviderId) : null;
  return (
    <TranscriptV2ContentBoundary item={row.item} onLoadContent={options.props.onLoadV2Content}>
      {routeSwitch ? <ModelSwitchDivider routeSwitch={routeSwitch} language={options.props.language} models={options.props.models} /> : null}
      <ThreadItemView
        item={row.item}
        activeReasoning={!options.props.historyOnly && options.liveReasoning && row.item.status === 'in_progress' && normalizeItemType(row.item.type) === 'reasoning' && reasoningSummaryStatus(row.item, options.props.state) === 'active'}
        questionAnswer={row.questionAnswer}
        language={options.props.language}
        assistantLabel={options.props.assistantLabel}
        isLatest={options.activityPresentation === 'detail' && row.item.key === options.items[options.items.length - 1]?.key && !options.showActiveStatus}
        animateEntrance={options.enteringItemIds.has(row.item.key)}
        // 最终回复的底栏只按自身内容类型显示，新一轮运行状态不能隐藏历史回复的时间与用量。
        showAssistantActions={options.activityPresentation === 'detail' && isFinalAnswerItem(row.item)}
        isLatestUser={row.item.key === options.lastUserKey}
        motionActive={row.item.key === options.motionFocus?.itemKey}
        onEdit={options.props.onEditUserItem}
        onOpenResource={options.props.onOpenResource}
        onLoadResourcePreview={options.props.onLoadResourcePreview}
        onLoadResources={options.props.onLoadTurnArtifacts}
        onCallMcpAppTool={options.props.onCallMcpAppTool}
        onVisibleContentChange={options.onVisibleContentChange}
        responseAnnotations={options.responseAnnotationsByItemId.get(row.item.itemId) ?? emptyResponseAnnotations}
        onAskInSidebar={options.props.onAskInSidebar}
        onAddResponseAnnotation={options.props.onAddResponseAnnotation}
        onUpdateResponseAnnotation={options.props.onUpdateResponseAnnotation}
        onRemoveResponseAnnotation={options.props.onRemoveResponseAnnotation}
        onRetryExpertExecution={options.props.onRetryQueuedSubmission}
      />
      {showPendingDeliveryFeedback ? (
        <MessageDeliveryOutcomeFeedback
          item={row.item}
          submissionId={draftReturn?.id ?? queuedSubmission?.id ?? (row.item.payload.recoveredAfterQuit ? transcriptPayloadString(row.item, 'submissionId') : undefined)}
          draftReturnState={draftReturn ? (options.props.state.busyOperation === `queue:return-to-draft:${draftReturn.id}` ? 'running' : 'unconfirmed') : undefined}
          language={options.props.language}
          onOpenAiSettings={options.props.onOpenAiSettings}
          onReconnectCodex={options.props.onReconnectCodex}
          onRetryQueuedSubmission={options.props.onRetryQueuedSubmission}
          onCancelQueuedSubmission={options.props.onCancelQueuedSubmission}
          clientUserMessageId={row.item.clientUserMessageId ?? row.item.durableClientUserMessageId}
          onRetryPendingSend={taskCreation?.state === 'failed' ? taskCreation.onRetry : options.props.onRetryPendingSend}
          onCancelPendingSend={options.props.onCancelPendingSend}
        />
      ) : null}
    </TranscriptV2ContentBoundary>
  );
}

/** 正文首次可见或 AGY 继续追加时自动补读，等待期间仍显示已有文字。 */
function TranscriptV2ContentBoundary(props: { item?: NativeSessionItemBuffer | null; onLoadContent?: (handle: string) => Promise<void>; children: ReactNode }): ReactNode {
  const payload = props.item?.payload;
  const source = payload && reasoningTextSource(payload);
  const handle = source?.handle ?? (typeof payload?.v2ContentHandle === 'string' ? payload.v2ContentHandle : null);
  // 过程展开后规则与思考正文共用全文加载，长规则不截断为预览或要求第二次展开。
  const truncated = source
    ? source.readCharacters < source.totalCharacters
    : props.item && (payload?.v2ContentKind === 'model_history' || isReasoningProcessText(props.item) || normalizeItemType(props.item.type) === 'contextupdate') && payload?.v2ContentTruncated === true;
  /** AGY 同一条原文还会增长；新总长即使沿用句柄也须接着加载。 */
  const totalCharacters = source?.totalCharacters;

  useEffect(() => {
    if (!truncated || !handle || !props.onLoadContent) return;
    // 完整正文恢复由 Controller 持续收敛；消息组件不把本地读取失败转嫁成用户操作。
    void props.onLoadContent(handle).catch(() => undefined);
  }, [handle, props.onLoadContent, totalCharacters, truncated]);

  return props.children;
}

function isSameTranscriptItem(openItem: NativeSessionItemBuffer | null | undefined, item: NativeSessionItemBuffer): boolean {
  if (!openItem) return false;
  if (openItem.key === item.key || (openItem.transcript && openItem.transcript.placement.entryId === item.transcript?.placement.entryId)) return true;
  if (openItem.providerItemId && item.providerItemId && openItem.providerItemId === item.providerItemId) return true;
  if (openItem.localItemId && item.localItemId && openItem.localItemId === item.localItemId) return true;
  return openItem.itemId === item.itemId && openItem.turnId === item.turnId;
}

/** 本地发送即时反馈，缓存摘要静态显示；权威运行、连接和失败状态到达后接管。 */
export function transcriptRunStatus(state: NativeSessionState): 'starting' | 'checking_plugin' | 'executing' | 'cached_summary' | 'compacting' | 'waiting_input' | 'waiting_approval' | 'reconnecting' | null {
  // 原题缺少可操作的权威请求时等待交互恢复，不能继续显示执行动画。
  if (hasUnclaimedRecoveredRequestUserInput(state)) return null;
  // 暂停或未知送达不代表模型继续运行，错误与核对入口由系统操作行承载。
  if (state.queue?.state.type === 'paused' || state.queue?.submissions.some((submission) => submission.internalOperation && submission.pausedReason === 'outcome_unknown')) return null;
  if (state.providerReconnectAttempt > 0 && state.providerReconnectTurnId && !state.terminalTurnIds[state.providerReconnectTurnId]) return 'reconnecting';
  /** 本地提交提供连接或准备反馈，执行状态仍由已开始的 Provider 轮次决定。 */
  const pendingMessage = selectPendingExecutionMessage(state);
  if (state.transportState === 'failed') return null;
  if (state.transportState === 'reconnecting' && pendingMessage && pendingMessage.status !== 'unconfirmed') return 'reconnecting';
  if (state.queue?.state.type === 'dispatching' && state.queue.waitReason === 'plugin_hook' && !selectHasActiveProviderTurn(state)) return 'checking_plugin';
  if (state.transportState === 'ready' && state.queue?.contextCompaction) return 'compacting';
  if (state.conversationState === 'starting_turn') return 'starting';
  /** 安全队首已经保存但尚未交给模型时，继续使用底部准备状态，不能因运行态暂为空闲而隐藏。 */
  const head = visibleQueuedSubmissions(state.queue).find((submission) => submission.status === 'queued' && !submission.providerTurnId);
  if (
    state.transportState === 'ready' &&
    state.conversationState === 'native_idle' &&
    state.queue?.state.type === 'idle' &&
    head &&
    !head.error &&
    (!state.queue.waitReason || state.queue.waitReason === 'dispatch_pending' || state.queue.waitReason === 'execution_context_preparing' || state.queue.waitReason === 'conversation_restoring')
  )
    return 'starting';
  if (!selectHasActiveProviderTurn(state)) {
    // 用户消息和准备反馈同帧出现，等服务端队列或轮次接手后再更新进度。
    return state.transportState === 'ready' && pendingMessage && pendingMessage.status !== 'unconfirmed' ? 'starting' : null;
  }
  // 切回会话需要重新订阅和读取权威状态，只有明确的重连状态才说明连接中断。
  if (state.transportState === 'reconnecting') return 'reconnecting';
  if (state.transportState !== 'ready') {
    // 活动快照先显示同轮摘要或执行状态，实时事件就绪后再开启扫光。
    return ['disconnected', 'connecting', 'hydrating'].includes(state.transportState) && state.snapshot?.id === state.conversationId && (state.conversationState === 'active_prework' || state.conversationState === 'active_final_answer')
      ? 'cached_summary'
      : null;
  }
  if (state.conversationState === 'waiting_user_input') return 'waiting_input';
  if (state.conversationState === 'waiting_approval') return 'waiting_approval';
  if (state.conversationState !== 'active_prework' && state.conversationState !== 'active_final_answer') return null;
  if (Object.values(state.items).some((item) => item.turnId === state.activeTurnId && normalizeItemType(item.type) === 'contextcompaction' && item.status === 'in_progress')) return 'compacting';
  return 'executing';
}

/** 判断条目是否携带可读的助手文字或资源，排除思考、规则更新、交接与异步提问。 */
function hasVisibleAssistantContent(item: NativeSessionItemBuffer): boolean {
  if (item.status === 'failed' || item.payload.operationHandoff === true) return false;
  const type = normalizeItemType(item.type);
  if (type === 'reasoning' || type === 'contextupdate') return false;
  const role = itemRole(item);
  if (role !== 'assistant' && role !== 'commentary') return false;
  if (role === 'assistant' && classifyAssistantMessage(item.payload, item.phase) === 'question') return false;
  return Boolean(transcriptItemText(item).trim()) || item.resources.length > 0;
}

/** 判断条目是否为外置展示的助手正文（最终回答、计划或尚未定型的 SDK 流式回复）；中途说明统一归入过程块。 */
function isVisibleAssistantReplyItem(item: NativeSessionItemBuffer): boolean {
  if (!hasVisibleAssistantContent(item)) return false;
  return isFinalAnswerItem(item) || isStreamingSdkReply(item) || normalizeItemType(item.type) === 'plan';
}

/** 比较同轮两条记录在时间线中的先后，优先采用同一代次的持久化显示全序。 */
function isItemStrictlyAfter(candidate: NativeSessionItemBuffer, reference: NativeSessionItemBuffer, itemOrder: readonly string[]): boolean {
  const candidatePlacement = candidate.transcript?.placement;
  const referencePlacement = reference.transcript?.placement;
  if (candidatePlacement?.order != null && referencePlacement?.order != null && candidatePlacement.orderEpoch === referencePlacement.orderEpoch) {
    return candidatePlacement.order > referencePlacement.order;
  }
  const candidateIndex = itemOrder.indexOf(candidate.key);
  const referenceIndex = itemOrder.indexOf(reference.key);
  if (candidateIndex >= 0 && referenceIndex >= 0) return candidateIndex > referenceIndex;
  return (candidate.timelineAt ?? candidate.updatedAt ?? '') > (reference.timelineAt ?? reference.updatedAt ?? '');
}

/** 根据本轮最新可见正文位置收敛底部状态：早于正文的思考不再挂到底部，流式或最终正文接管末尾时隐藏执行占位；若正文前仍有未结束的后台操作则保留可见进度。 */
function resolveActiveStatusPresentation(
  itemOrder: readonly string[],
  turnsByProviderId: NativeSessionState['turnsByProviderId'],
  items: readonly NativeSessionItemBuffer[],
  activeTurnId: string | null,
  activeStatusKind: ReturnType<typeof transcriptRunStatus>,
  rawReasoningItem: NativeSessionItemBuffer | null,
): { reasoningItem: NativeSessionItemBuffer | null; reasoningItems: NativeSessionItemBuffer[]; hideStatus: boolean; backgroundOperationCount: number } {
  if (!activeTurnId) return { reasoningItem: rawReasoningItem, reasoningItems: [], hideStatus: false, backgroundOperationCount: 0 };
  const activeTurn = turnByAnyIdentity(turnsByProviderId, activeTurnId);
  const activeTurnIds = new Set([activeTurnId, activeTurn?.id, activeTurn?.providerTurnId].filter((id): id is string => Boolean(id)));
  const activeItems = items.filter((item) => activeTurnIds.has(item.turnId));
  const isSummaryReasoning = (item: NativeSessionItemBuffer) => normalizeItemType(item.type) === 'reasoning' && !isReasoningProcessText(item) && item.status !== 'failed';
  let latestReplyIndex = -1;
  for (let index = activeItems.length - 1; index >= 0; index -= 1) {
    if (isVisibleAssistantReplyItem(activeItems[index]!)) {
      latestReplyIndex = index;
      break;
    }
  }
  if (latestReplyIndex < 0) {
    /** 外置中途说明已经收束前段阶段时，底部活体思考标题仅聚合其后的新思考。 */
    const latestStageNote = [...activeItems].reverse().find((item) => isStageCommentaryItem(item));
    const stageReasoning = latestStageNote ? activeItems.filter((item) => isSummaryReasoning(item) && isItemStrictlyAfter(item, latestStageNote, itemOrder)) : activeItems.filter(isSummaryReasoning);
    const activeReasoning = rawReasoningItem && (!latestStageNote || isItemStrictlyAfter(rawReasoningItem, latestStageNote, itemOrder)) ? rawReasoningItem : null;
    return { reasoningItem: activeReasoning, reasoningItems: stageReasoning, hideStatus: false, backgroundOperationCount: 0 };
  }

  const latestReply = activeItems[latestReplyIndex]!;
  if ((isFinalAnswerItem(latestReply) || (latestReplyIndex === activeItems.length - 1 && isStreamingSdkReply(latestReply))) && (activeStatusKind === 'executing' || activeStatusKind === 'cached_summary')) {
    return { reasoningItem: null, reasoningItems: [], hideStatus: true, backgroundOperationCount: 0 };
  }
  const reasoningItem = rawReasoningItem && isItemStrictlyAfter(rawReasoningItem, latestReply, itemOrder) ? rawReasoningItem : null;
  const reasoningItems = activeItems.slice(latestReplyIndex + 1).filter((item) => isSummaryReasoning(item) && isItemStrictlyAfter(item, latestReply, itemOrder));
  const hasLaterWork = Boolean(reasoningItem) || activeItems.slice(latestReplyIndex + 1).some((item) => !isHiddenTranscriptProcessItem(item) && isItemStrictlyAfter(item, latestReply, itemOrder));
  /** 早于正文启动且仍未结束的操作（如超时转入后台的命令）会阻塞轮次结束，需在正文下方明示。 */
  const backgroundOperationCount = !hasLaterWork
    ? activeItems.slice(0, latestReplyIndex).filter((item) => !isHiddenTranscriptProcessItem(item) && isOperationalActivityItem(item) && normalizeItemType(item.type) !== 'contextcompaction' && isLiveActivityItem(item)).length
    : 0;
  const replyOwnsTail = !hasLaterWork && backgroundOperationCount === 0 && (latestReply.status === 'in_progress' || isFinalAnswerItem(latestReply) || normalizeItemType(latestReply.type) === 'plan');
  const hideStatus = replyOwnsTail && (activeStatusKind === 'executing' || activeStatusKind === 'cached_summary');
  return { reasoningItem, reasoningItems, hideStatus, backgroundOperationCount };
}

/** 阶段中工具与原文思考保持原有顺序，全供应商共用同一实时过程轨。 */
function collectLiveTurnWorkItems(segments?: readonly TranscriptTurnProcessSegment[]) {
  const items: NativeSessionItemBuffer[] = [];
  for (const segment of segments ?? []) {
    for (const row of segment.rows) {
      if (row.kind === 'activity') items.push(...row.items);
      else if (row.kind === 'item' && isReasoningProcessText(row.item) && row.item.text.trim()) items.push(row.item);
    }
  }
  return items;
}

/** 短暂重连沿用当前过程；同一次重连的重试次数变化不重置十秒计时。 */
function useDelayedReconnectStatus(reconnecting: boolean, turnId?: string | null) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setVisible(false);
    if (!reconnecting) return;
    const timer = window.setTimeout(() => setVisible(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [reconnecting, turnId]);
  return reconnecting && visible;
}

/** 单次思考阶段最多保留八条前序标题，避免长思考无限撑高实时窗口。 */
const liveHeadingHistoryLimit = 8;

/** 顶栏与实时窗口取自同一次投影，按持久顺序交接正在思考和正在运行的工具。 */
function buildLiveProcessDescriptor(input: {
  language: SessionUiLanguage;
  kind: NonNullable<ReturnType<typeof transcriptRunStatus>>;
  compaction?: PortableContextCompactionProgress | null;
  reasoningItem?: NativeSessionItemBuffer | null;
  reasoningItems?: readonly NativeSessionItemBuffer[];
  itemOrder?: readonly string[];
  liveItems?: NativeSessionItemBuffer[];
  backgroundOperationCount?: number;
  liveReasoning?: boolean;
  reconnectAttempt?: number;
  reconnectAttempts?: number;
  reconnectVisible?: boolean;
}) {
  const { kind, language } = input;
  const zh = language === 'zh-CN';
  const compacting = kind === 'compacting';
  const waiting = kind === 'waiting_input' || kind === 'waiting_approval';
  const reconnecting = kind === 'reconnecting' && input.reconnectVisible;
  const reconnectPending = kind === 'reconnecting' && !reconnecting;
  const liveItems = input.liveItems ?? [];
  const showFeed = waiting || reconnectPending || kind === 'executing' || kind === 'cached_summary' || ((kind === 'checking_plugin' || kind === 'starting') && liveItems.length > 0);
  const itemOrder = input.itemOrder ?? [];
  const tail = liveItems.at(-1);
  const reasoningItem = input.reasoningItem ?? (tail && isReasoningProcessText(tail) && tail.status === 'in_progress' ? tail : null);
  const lastOp = liveItems.findLast(isOperationalActivityItem);
  const running = liveItems.findLast((item) => isOperationalActivityItem(item) && isLiveActivityItem(item));
  const afterThought = (item: NativeSessionItemBuffer) => !reasoningItem || isItemStrictlyAfter(item, reasoningItem, itemOrder);
  /** 最近操作晚于当前思考时，旧思考标题仅作阶段名参考，不再把过期思考挂在操作下方。 */
  const thinkingActive = Boolean(showFeed && reasoningItem && (!lastOp || !afterThought(lastOp)));
  const parsed = showFeed && reasoningItem && (thinkingActive || !isReasoningProcessText(reasoningItem)) ? parseReasoningPresentation(reasoningItem) : null;
  /** 聚合当前思考阶段内连续的 Codex 推理块，避免每次新开块都把前序标题清零。 */
  let activeHeading = parsed?.heading ?? null;
  let earlierHeadings: string[] = [];
  if (thinkingActive && reasoningItem && !isReasoningProcessText(reasoningItem)) {
    const burstItems = (input.reasoningItems ?? []).filter((entry) => !lastOp || isItemStrictlyAfter(entry, lastOp, itemOrder));
    const matchedIndex = burstItems.findIndex((entry) => isSameTranscriptItem(entry, reasoningItem));
    if (matchedIndex >= 0) burstItems[matchedIndex] = reasoningItem;
    else burstItems.push(reasoningItem);
    const burstHeadings: string[] = [];
    for (const entry of burstItems) {
      const entryParsed = entry === reasoningItem ? parsed : parseReasoningPresentation(entry);
      if (!entryParsed) continue;
      for (const title of [...entryParsed.earlierHeadings, ...(entryParsed.heading ? [entryParsed.heading] : [])]) {
        if (title && burstHeadings.at(-1) !== title) burstHeadings.push(title);
      }
    }
    activeHeading = burstHeadings.pop() ?? activeHeading;
    earlierHeadings = burstHeadings.slice(-liveHeadingHistoryLimit);
  }
  const liveThought =
    thinkingActive && parsed?.body && reasoningItem
      ? {
          key: reasoningItem.key,
          item: reasoningItem,
          text: parsed.body,
          rollingTail: Boolean(reasoningItem.payload.liveTail),
          streaming: input.liveReasoning === true && kind === 'executing' && reasoningItem.status === 'in_progress' && reasoningItem.payload.v2SnapshotContentComplete !== true,
        }
      : null;
  const thoughtInProcess = liveThought ? liveItems.find((item) => isReasoningProcessText(item) && isSameTranscriptItem(liveThought.item, item)) : undefined;
  const items = thoughtInProcess ? liveItems.filter((item) => item !== thoughtInProcess) : liveItems;
  const progress = compacting ? input.compaction : null;
  let titleText = zh ? '正在执行' : 'Executing';
  if (compacting) {
    if (progress?.stopping) titleText = zh ? '正在停止整理历史' : 'Stopping history compaction';
    else if (progress?.totalBatches) titleText = zh ? `正在整理历史（第 ${progress.batch}/${progress.totalBatches} 批）` : `Organizing history (${progress.batch}/${progress.totalBatches})`;
    else titleText = zh ? '正在整理较早对话以继续工作' : 'Organizing earlier conversation to continue';
  } else if (kind === 'waiting_input') titleText = zh ? '等待回答，请处理问题表单' : 'Waiting for your answer';
  else if (kind === 'waiting_approval') titleText = zh ? '等待审批，请处理审批事项' : 'Waiting for your approval';
  else if (reconnecting) {
    titleText = zh ? '正在连接...' : 'Connecting...';
    if (input.reconnectAttempt && input.reconnectAttempts) titleText += ` (${input.reconnectAttempt}/${input.reconnectAttempts})`;
  } else if (kind === 'starting') titleText = zh ? '正在准备' : 'Preparing';
  else if (kind === 'checking_plugin') titleText = zh ? '正在检查插件' : 'Checking plugins';
  else if (running && (!parsed || afterThought(running))) {
    /** 正在运行的操作已在下方活体轨展示时，顶栏改为阶段短语避免与末行复读。 */
    titleText = items.slice(-liveProcessItemLimit).includes(running) ? (activeHeading ?? liveRunningPhaseLabel(running, language)) : activityItemTitle(running, language);
  } else if (activeHeading) titleText = activeHeading;
  else if (liveThought) titleText = zh ? '思考中' : 'Thinking';
  else if (input.backgroundOperationCount) {
    const count = input.backgroundOperationCount;
    titleText = zh ? `仍有 ${count} 项后台操作运行中` : `${count} background ${count === 1 ? 'operation' : 'operations'} still running`;
  }
  return {
    language,
    titleText,
    waiting,
    compacting,
    compactingRatio: progress?.totalBatches ? Math.min(1, progress.batch / progress.totalBatches) : null,
    leadingIcon: reconnecting ? sessionConnectionSymbol : undefined,
    paused: waiting || kind === 'reconnecting',
    showFeed,
    liveThought,
    thoughtInProcess: Boolean(thoughtInProcess),
    earlierHeadings,
    items,
  };
}

/** 活体轨已直接列出当前操作时，顶栏显示简洁阶段词以保持视觉层次。 */
function liveRunningPhaseLabel(item: NativeSessionItemBuffer, language: SessionUiLanguage): string {
  const zh = language === 'zh-CN';
  const type = normalizeItemType(item.type);
  if (type === 'filechange' || type === 'file') return zh ? '正在编辑文件' : 'Editing files';
  if (type === 'websearch') return zh ? '正在搜索网页' : 'Searching the web';
  if (type === 'commandexecution' || type === 'command') {
    const firstAction = Array.isArray(item.payload.commandActions) ? (item.payload.commandActions[0] as Record<string, unknown> | undefined) : undefined;
    const actionType = typeof firstAction?.type === 'string' ? firstAction.type : '';
    if (actionType === 'read' || actionType === 'listFiles') return zh ? '正在读取上下文' : 'Reading context';
    if (actionType === 'search') return zh ? '正在检索代码' : 'Searching code';
    return zh ? '正在执行命令' : 'Running command';
  }
  return zh ? '正在调用工具' : 'Running tool';
}

/** 尚无活动过程行时也显示同一顶栏；只在实际尺寸变化时通知时间线贴底。 */
function TranscriptActiveStatus(props: { status: ReturnType<typeof buildLiveProcessDescriptor>; turn?: NativeTurnSnapshot; requests?: NativePendingRequest[]; usage?: ConversationTurnUsage | null; onResize?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!props.onResize || !ref.current) return;
    const observer = new ResizeObserver(props.onResize);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [props.onResize]);
  return (
    <div className="session-transcript-thinking" ref={ref}>
      <div role="status" className="session-standalone-status">
        <SessionProcessStatusHeader {...props.status} turn={props.turn} requests={props.requests} usage={props.usage} />
      </div>
      {props.status.showFeed ? <SessionLiveProcessFeed {...props.status} /> : null}
    </div>
  );
}

/** 问题暂不可用时保留停止入口，外观与其他会话提示一致。 */
function InteractionAuthorityMissingNotice(props: { language: SessionUiLanguage; turnId: string; onInterrupt?: (turnId: string) => void | Promise<void> }): ReactNode {
  /** 等待停止完成期间禁用重复操作。 */
  const [stopping, setStopping] = useState(false);
  /** 沿用当前轮次的停止操作，不改变回答或队列状态。 */
  const stop = async () => {
    if (!props.onInterrupt || stopping) return;
    setStopping(true);
    try {
      await props.onInterrupt(props.turnId);
    } finally {
      setStopping(false);
    }
  };
  return (
    <ConversationNotice
      deliveryState="unconfirmed"
      tone="warning"
      busy={stopping}
      label={props.language === 'zh-CN' ? '问题暂不可用' : 'Question unavailable'}
      actions={
        <NoticeActionButton action="primary" busy={stopping} disabled={!props.onInterrupt || stopping} onClick={stop}>
          <StopIcon aria-hidden="true" />
          {stopping ? (props.language === 'zh-CN' ? '正在停止…' : 'Stopping…') : props.language === 'zh-CN' ? '停止当前任务' : 'Stop current turn'}
        </NoticeActionButton>
      }
    >
      {props.language === 'zh-CN' ? 'AI 正在等待你的回答，但 Zeus 暂时无法显示可回答的问题。' : 'The AI is waiting for your answer, but Zeus cannot currently display a question you can respond to.'}
    </ConversationNotice>
  );
}

/** 错误只显示一次；手动重试沿用控制器的送达检查，避免重复发送。 */
export function MessageDeliveryOutcomeFeedback(props: {
  item: NativeSessionItemBuffer;
  submissionId?: string;
  /** 回执未确认时保留原消息和核对入口，过期队列不能把它变成可发草稿。 */
  draftReturnState?: 'running' | 'unconfirmed';
  language: SessionUiLanguage;
  /** 打开现有登录或模型设置页，不代替用户修改配置。 */
  onOpenAiSettings?: (section: 'runtime' | 'models') => void;
  onReconnectCodex?: () => void | Promise<void>;
  onRetryQueuedSubmission?: (submissionId: string, intent?: 'check' | 'continue') => void | Promise<void>;
  onCancelQueuedSubmission?: (submissionId: string, returnToDraft?: boolean) => void | Promise<void>;
  clientUserMessageId?: string;
  onRetryPendingSend?: (clientUserMessageId: string, intent: 'check' | 'continue') => void | Promise<void>;
  onCancelPendingSend?: (clientUserMessageId: string, returnToDraft?: boolean) => void | Promise<void>;
}): ReactNode {
  /** 同一失败消息一次只执行一个恢复动作，失败原因仍留在原消息旁。 */
  const [pendingAction, setPendingAction] = useState<'retry' | 'replay' | 'cancel' | null>(null);
  /** 保留本次重试或核对的错误，不覆盖原消息的持久送达记录。 */
  const [actionError, setActionError] = useState<unknown>(null);
  /** 次数由发送控制器的真实只读核对循环提供，结束后恢复既有错误操作。 */
  const deliveryReconnectAttempt = Number(props.item.payload.deliveryReconnectAttempt) || 0;
  const reconnecting = !props.draftReturnState && props.item.status === 'unconfirmed' && deliveryReconnectAttempt > 0;
  const reconnectVisible = useDelayedReconnectStatus(reconnecting, props.item.key);
  if (reconnecting) {
    return (
      <TranscriptActiveStatus
        status={buildLiveProcessDescriptor({ language: props.language, kind: 'reconnecting', reconnectAttempt: deliveryReconnectAttempt, reconnectAttempts: Number(props.item.payload.deliveryReconnectAttempts) || 5, reconnectVisible })}
      />
    );
  }
  const pausedReason = props.item.payload.pausedReason;
  const interactionResponseRecovery = props.item.payload.recoveryKind === 'interaction_response';
  if (interactionResponseRecovery && props.item.status === 'queued') {
    return (
      <ConversationNotice deliveryState="interaction-recovery-pending" role="status" label={props.language === 'zh-CN' ? '请稍候' : 'Please wait'}>
        {props.language === 'zh-CN' ? '请稍候…' : 'Please wait…'}
      </ConversationNotice>
    );
  }
  if (pausedReason === 'provider_stop_pending') {
    return (
      <ConversationNotice deliveryState="provider-stop-pending" role="status" label={props.language === 'zh-CN' ? '请稍候' : 'Please wait'}>
        {props.language === 'zh-CN' ? '请稍候…' : 'Please wait…'}
      </ConversationNotice>
    );
  }
  const deliveryError = nativeSessionErrorFrom(props.item.payload.deliveryError) ?? nativeSessionErrorFrom(props.item.payload.error);
  /** 运行内核和发送前检查明确拒绝时，持久暂停状态也表示未发送。 */
  const failed = !props.draftReturnState && (props.item.status === 'failed' || pausedReason === 'recovered_unsent' || isPreDispatchFailedPausedReason(pausedReason));
  /** 只有尚无明确拒绝事实的暂停或未知状态才显示待确认。 */
  const unconfirmed = !failed && (Boolean(props.draftReturnState) || props.item.status === 'unconfirmed' || props.item.status === 'paused');
  /** 未知送达使用只读核对，明确未发送时才提供重试。 */
  const checkingDelivery = unconfirmed && (props.item.status === 'unconfirmed' || pausedReason === 'outcome_unknown');
  // 正常内部续接由底部运行状态承载，不再额外显示带感叹号的系统操作横条。
  if (!failed && !unconfirmed) return null;
  const feedbackState = failed ? 'failed' : 'unconfirmed';
  /** 最新错误接管同一处提示，原始诊断只在用户打开详情时展示。 */
  const feedbackError = actionError ?? (props.draftReturnState ? null : deliveryError);
  /** 错误摘要和操作使用同一语言。 */
  const zh = props.language === 'zh-CN';
  /** 已知失败用业务提示，诊断原文在「查看原因」中。 */
  const fallback =
    props.draftReturnState === 'running'
      ? zh
        ? '正在取回草稿…'
        : 'Returning to draft…'
      : props.draftReturnState === 'unconfirmed'
        ? zh
          ? '草稿取回待确认。'
          : 'Draft return is unconfirmed.'
        : unconfirmed
          ? zh
            ? '消息送达状态待核对。'
            : 'Message delivery is unconfirmed.'
          : zh
            ? '消息未发送。'
            : 'Message not sent.';
  const message = feedbackError ? describeUserFacingError(feedbackError, zh ? 'zh-CN' : 'en', fallback).message : fallback;
  /** 核对和重试使用当前消息对应的动作名称。 */
  const retryLabel = checkingDelivery ? (zh ? '核对状态' : 'Check status') : zh ? '重试' : 'Retry';
  const pendingRetryLabel = checkingDelivery ? (zh ? '正在核对…' : 'Checking…') : zh ? '正在重试…' : 'Retrying…';
  /** 已落库消息沿用提交身份，本地发送失败沿用原客户端消息身份。 */
  const canRetry = !props.draftReturnState && (props.submissionId ? Boolean(props.onRetryQueuedSubmission) : Boolean(props.clientUserMessageId && props.onRetryPendingSend));
  /** 退出后也只有确认未发送的消息可以取消。 */
  const canCancelQueued = (failed || props.draftReturnState === 'unconfirmed') && Boolean(props.submissionId && props.onCancelQueuedSubmission);
  const canCancelLocalSend = failed && !props.submissionId && Boolean(props.clientUserMessageId && props.onCancelPendingSend);
  const canCancel = canCancelQueued || canCancelLocalSend;
  /** 普通消息退回原输入，结构化回答仍使用取消动作。 */
  const returnToDraft =
    Boolean(props.draftReturnState) || (!props.item.payload.internalOperation && !props.item.payload.questionAnswer && !props.item.payload.taskPushLayout && !props.item.payload.taskPushSubmission && !interactionResponseRecovery);
  /** 未知本地命令完成核对后可显式重放原命令，服务端仍核对同一账本身份。 */
  const canReplay = checkingDelivery && !props.submissionId && canRetry && (pendingAction === 'replay' || nativeSessionErrorFrom(actionError)?.code === 'ZEUS_CONVERSATION_SEND_DELIVERY_UNCONFIRMED');
  /** 现有重试先读取原请求，只有确认未发送才发送；组件不创建新的恢复或重发流程。 */
  async function retryDelivery(replay = false): Promise<void> {
    if (pendingAction || !canRetry) return;
    setPendingAction(replay ? 'replay' : 'retry');
    setActionError(null);
    /** 核对和重试的用户意图随动作传递，状态变化不能把核对改成发送。 */
    const intent = checkingDelivery && !replay ? 'check' : 'continue';
    try {
      if (props.submissionId) {
        await props.onRetryQueuedSubmission?.(props.submissionId, intent);
      } else if (props.clientUserMessageId) {
        await props.onRetryPendingSend?.(props.clientUserMessageId, intent);
      }
    } catch (error) {
      setActionError(error);
    } finally {
      setPendingAction(null);
    }
  }

  /** 取消只清理原消息；明确失败已经提前释放会话发送锁。 */
  async function cancelDelivery(): Promise<void> {
    if (pendingAction || !canCancel) return;
    setPendingAction('cancel');
    setActionError(null);
    try {
      if (canCancelQueued && props.submissionId) {
        await props.onCancelQueuedSubmission?.(props.submissionId, returnToDraft);
      } else if (props.clientUserMessageId) {
        await props.onCancelPendingSend?.(props.clientUserMessageId, returnToDraft);
      }
    } catch (error) {
      setActionError(error);
    } finally {
      setPendingAction(null);
    }
  }

  return (
    <ConversationNotice
      deliveryState={feedbackState}
      tone={failed ? 'error' : 'warning'}
      busy={pendingAction !== null || props.draftReturnState === 'running'}
      label={zh ? '请求错误' : 'Request error'}
      actions={
        canRetry || canReplay || canCancel || feedbackError ? (
          <>
            {canRetry ? (
              <NoticeActionButton action="primary" busy={pendingAction === 'retry'} disabled={pendingAction !== null} onClick={() => retryDelivery()}>
                {checkingDelivery ? <ClockIcon aria-hidden="true" /> : <ArrowClockwiseIcon aria-hidden="true" />}
                {pendingAction === 'retry' ? pendingRetryLabel : retryLabel}
              </NoticeActionButton>
            ) : null}
            {canReplay ? (
              <NoticeActionButton action="primary" busy={pendingAction === 'replay'} disabled={pendingAction !== null} onClick={() => retryDelivery(true)}>
                <ArrowClockwiseIcon aria-hidden="true" />
                {pendingAction === 'replay' ? (zh ? '正在重试…' : 'Retrying…') : zh ? '重试原请求' : 'Retry original request'}
              </NoticeActionButton>
            ) : null}
            {canCancel ? (
              <NoticeActionButton action="secondary" busy={pendingAction === 'cancel'} disabled={pendingAction !== null} onClick={() => cancelDelivery()}>
                {returnToDraft ? <ArrowUUpLeftIcon aria-hidden="true" /> : null}
                {pendingAction === 'cancel' ? (zh ? '正在取消…' : 'Cancelling…') : props.draftReturnState ? (zh ? '确认取回' : 'Check draft return') : returnToDraft ? (zh ? '退回草稿' : 'Return to draft') : zh ? '取消发送' : 'Cancel send'}
              </NoticeActionButton>
            ) : null}
            {feedbackError ? (
              <NoticeActionButton action="details" onClick={() => reportApplicationError(feedbackError, { language: zh ? 'zh-CN' : 'en', summary: message, showDetails: true })}>
                {zh ? '查看原因' : 'View details'}
              </NoticeActionButton>
            ) : null}
          </>
        ) : null
      }
    >
      {message}
    </ConversationNotice>
  );
}

function shouldShowPendingMessageDeliveryFeedback(item: NativeSessionItemBuffer, showActiveStatus: boolean): boolean {
  if (item.payload.recoveryKind === 'interaction_response' && item.status === 'queued') return true;
  if (item.status === 'failed' || item.status === 'unconfirmed') return true;
  if (item.status === 'queued') return false;
  if (item.status === 'paused')
    return (
      Boolean(item.payload.deliveryError || item.payload.error) ||
      isPreDispatchFailedPausedReason(item.payload.pausedReason) ||
      item.payload.pausedReason === 'outcome_unknown' ||
      item.payload.pausedReason === 'recovery_required' ||
      item.payload.pausedReason === 'provider_stop_pending' ||
      item.payload.pausedReason === 'recovered_unsent'
    );
  return !showActiveStatus;
}

function isOptimisticMessageAwaitingReply(item: NativeSessionItemBuffer): boolean {
  if (!item.optimistic || itemRole(item) !== 'user' || item.status === 'failed' || item.status === 'unconfirmed') return false;
  if (item.status !== 'paused') return true;
  const reason = item.payload.pausedReason;
  // 只有会自动恢复的暂停态继续为即将到来的回复保留空间；需要用户处理或结果待确认时撤销空白区。
  return reason === undefined || reason === 'conflict_preparing' || reason === 'transport_unavailable';
}

function nativeSessionErrorFrom(value: unknown): NativeSessionError | null {
  if (!value || typeof value !== 'object') return null;
  const error = value as Partial<NativeSessionError>;
  if (typeof error.message !== 'string') return null;
  return {
    ...(error.cause ? { cause: userFacingErrorCause(error.cause) } : {}),
    message: error.message,
    code: typeof error.code === 'string' ? error.code : null,
    recoveryRequired: error.recoveryRequired === true,
    retryable: error.retryable !== false,
    ...(typeof error.status === 'number' ? { status: error.status } : {}),
  };
}

function renderTurnArtifacts(turnId: string, props: ConversationTranscriptProps, lastItemKey: string | undefined): ReactNode {
  if (!lastItemKey) return null;
  const turn = props.state.turnsByProviderId[turnId];
  if (!turn) return null;
  const changeSet = props.state.changeSetsByProviderId[turnId];
  // 全部路径被拒绝时没有可列出的文件，仍在本轮保留局部原因与详情入口。
  return (
    <>
      {changeSet && changeSet.state !== 'capturing' && (changeSet.fileCount > 0 || changeSet.state === 'conflicted' || changeSet.conflict) ? (
        <TurnChangeCard changeSet={changeSet} language={props.language} reviewActive={props.reviewedTurnId === changeSet.providerTurnId} onReview={props.onReviewTurnChanges} onOperate={props.onOperateTurnChangeSet} />
      ) : null}
    </>
  );
}

/** 运行中按沟通边界展示进展；非空最终正文出现时把过程收在它上方。 */
export function projectTranscriptTurnRows(
  rows: readonly TranscriptRow[],
  activeTurnId: string | null = null,
  terminalTurnIds: Readonly<Record<string, 'completed' | 'interrupted' | 'failed'>> = {},
  processAvailableTurnIds: ReadonlySet<string> = new Set(),
  processGroups: readonly ConversationProcessGroup[] = [],
): TranscriptTurnRow[] {
  const orderedRows = projectDeliverablesAfterFinalAnswer(rows);
  const completionOutputTurnIds = new Set(orderedRows.flatMap((row) => (row.kind === 'item' && isTurnCompletionOutputItem(row.item) ? [row.item.turnId] : [])));
  /** 活动轮次和已结束轮次共用消息边界，展开与收起都不能改变沟通顺序。 */
  const projectedTurnIds = new Set([...completionOutputTurnIds, ...Object.keys(terminalTurnIds), ...processGroups.flatMap((group) => [group.turnId, group.providerTurnId ?? group.turnId]), ...(activeTurnId ? [activeTurnId] : [])]);
  const projected: TranscriptTurnRow[] = [];
  /** 已加载过程用于判断是否还需生成一个空的按需加载入口。 */
  const loadedProcessTurnIds = new Set<string>();
  /** 每个轮次只检索自己的沟通区间，长会话不扫描其他轮次。 */
  const groupsByTurn = Map.groupBy(processGroups, (group) => group.turnId);
  /** 已显示的新边界会使跨越它的目录区间失效，不能再复用该区间的身份和补读范围。 */
  const supersededProcessGroupIds = new Set<string>();
  /** 原始沟通行与已加载详情共用持久边界，按有序区间二分查找。 */
  const groupForRow = (row: TranscriptRow): ConversationProcessGroup | undefined => {
    /** 操作行中的成员按持久顺序排列。 */
    const item = row.kind === 'item' ? row.item : row.kind === 'activity' ? row.items[0] : undefined;
    /** 普通发言、已答询问与操作使用同一持久位置校验目录区间。 */
    const placement = row.kind === 'answered_request' ? row.request.transcript?.placement : item?.transcript?.placement;
    if (placement?.order == null || !placement.turnId) return undefined;
    /** 目录按顺序返回，查找起点小于条目位置的最后一组。 */
    const groups = groupsByTurn.get(placement.turnId) ?? [];
    /** 二分区间左端。 */
    let low = 0;
    /** 二分区间右端，不包含该位置。 */
    let high = groups.length;
    while (low < high) {
      /** 中点只决定搜索范围，不改写目录。 */
      const middle = (low + high) >>> 1;
      if (groups[middle]!.afterOrder < placement.order) low = middle + 1;
      else high = middle;
    }
    /** 结束边界排除下一段沟通后的详情。 */
    const group = groups[low - 1];
    return group && !supersededProcessGroupIds.has(group.id) && (group.beforeOrder === null || placement.order < group.beforeOrder) ? group : undefined;
  };
  /** 目录异步刷新期间，先按当前可见边界分组，避免旧范围让多个过程块共享身份。 */
  for (const row of orderedRows) {
    if (isTurnProcessRow(row)) continue;
    /** 区间内出现非过程行，说明它已不能代表一段连续的可见操作。 */
    const group = groupForRow(row);
    if (group) supersededProcessGroupIds.add(group.id);
  }
  /** 失效区间也不能以空摘要重新插入正文。 */
  const groupByBoundary = new Map(processGroups.filter((group) => !supersededProcessGroupIds.has(group.id)).map((group) => [group.afterEntryId, group]));
  /** Provider 事件早于开场消息落库时，持久输入身份仍负责把过程放回用户消息之后。 */
  const userAnchorByOpeningInputId = new Map<string, { index: number; rowKey: string; turnId: string }>();
  /** 缺少持久输入身份的旧记录只兼容同轮第一条普通用户消息。 */
  const firstUserAnchorByTurn = new Map<string, { index: number; rowKey: string; turnId: string }>();
  orderedRows.forEach((row, index) => {
    if (row.kind !== 'item' || row.questionAnswer || itemRole(row.item) !== 'user') return;
    firstUserAnchorByTurn.set(row.item.turnId, firstUserAnchorByTurn.get(row.item.turnId) ?? { index, rowKey: row.key, turnId: row.item.turnId });
    const openingInputId = itemOpeningInputId(row.item);
    if (openingInputId) userAnchorByOpeningInputId.set(openingInputId, { index, rowKey: row.key, turnId: row.item.turnId });
  });
  /** 延迟项只改变乱序到达的摆放位置，不改写其持久顺序或身份。 */
  const deferredWorkByUserRowKey = new Map<string, TranscriptTurnWorkRow[]>();
  for (let index = 0; index < orderedRows.length; index += 1) {
    const row = orderedRows[index]!;
    /** 没有轮次身份或不属于可归组轮次的内容保持原位。 */
    const turnId = transcriptRowTurnId(row);
    if (!turnId || !projectedTurnIds.has(turnId) || !isTurnProcessRow(row)) {
      projected.push(row);
      /** 前置过程等到对应用户消息出现后立即恢复，不跨越后续助手沟通。 */
      const deferred = deferredWorkByUserRowKey.get(row.key);
      if (deferred) projected.push(...deferred);
      continue;
    }
    /** 记录本组在持久时间线中的起点，用于判断是否真的早于用户消息到达。 */
    const chunkStartIndex = index;
    /** 即使输入正文尚未补齐，持久输入归属也必须切断不同输入的过程。 */
    const openingInputId = transcriptRowOpeningInputId(row);
    /** 只收拢相邻的过程行；任意用户输入、助手沟通、交互或交付物都会结束本组。 */
    const chunk = [row];
    /** 详情在冷读与补页后都归属同一个已登记分组。 */
    const processGroup = groupForRow(row);
    while (index + 1 < orderedRows.length) {
      const candidate = orderedRows[index + 1]!;
      if (transcriptRowTurnId(candidate) !== turnId || transcriptRowOpeningInputId(candidate) !== openingInputId || !isTurnProcessRow(candidate) || groupForRow(candidate)?.id !== processGroup?.id) break;
      chunk.push(candidate);
      index += 1;
    }
    /** Pi 工具条目可能携带本地轮次编号；同一开场输入统一沿用用户消息的 Provider 轮次身份。 */
    const userAnchor = openingInputId ? userAnchorByOpeningInputId.get(openingInputId) : firstUserAnchorByTurn.get(turnId);
    const projectedTurnId = userAnchor?.turnId ?? turnId;
    loadedProcessTurnIds.add(turnId);
    loadedProcessTurnIds.add(projectedTurnId);
    const boundaryIdentity = openingInputId ?? turnId;
    /** 沟通边界以消息身份区分，补入更早过程不能给后续组重新编号。 */
    const boundaryRow = orderedRows[chunkStartIndex - 1];
    /** 首组沿用开场身份；后续组绑定真正切断过程的消息。 */
    const boundaryKey = boundaryRow && boundaryRow.key !== userAnchor?.rowKey ? boundaryRow.key : null;
    /** 相同持久历史在冷读和补页后生成同一个过程身份。 */
    /** 目录返回前也沿用同一消息身份，保留已经展开的选择。 */
    const boundaryEntryId = boundaryRow?.kind === 'item' ? boundaryRow.item.transcript?.placement.entryId : boundaryRow?.kind === 'answered_request' ? boundaryRow.request.transcript?.placement.entryId : undefined;
    const key = processGroup?.id ?? (boundaryEntryId ? `turn-work-group:${boundaryEntryId}` : `turn-work:${encodeURIComponent(boundaryIdentity)}${boundaryKey ? `:after:${encodeURIComponent(boundaryKey)}` : ''}`);
    const workRow: TranscriptTurnWorkRow = {
      ...(processGroup ? { processGroup } : {}),
      kind: 'turn_work',
      key,
      turnId: projectedTurnId,
      // 行投影已经确定顺序与相邻操作组，此处只包裹显示，不按阶段再次收集或合并。
      segments: [{ key: `${key}:content`, summary: null, rows: chunk }],
      live: false,
      // 每段都可补齐同轮历史；新页沿持久位置加入原有顺序。
      loadMore: true,
    };
    /** 只有明确晚到的用户消息才接管位置；正常顺序的过程原位输出。 */
    if (userAnchor && userAnchor.index > chunkStartIndex) {
      const deferred = deferredWorkByUserRowKey.get(userAnchor.rowKey) ?? [];
      deferred.push(workRow);
      deferredWorkByUserRowKey.set(userAnchor.rowKey, deferred);
    } else {
      projected.push(workRow);
    }
  }

  /** 摘要入口独立于详情，未展开的兄弟组在补页前后保持原位与数量。 */
  const projectedKeys = new Set(projected.map((row) => row.key));
  for (let index = projected.length - 1; index >= 0; index -= 1) {
    const boundary = projected[index]!;
    if (boundary.kind !== 'item' && boundary.kind !== 'answered_request') continue;
    /** 普通消息与答题卡共用持久边界。 */
    const entryId = boundary.kind === 'item' ? boundary.item.transcript?.placement.entryId : boundary.request.transcript?.placement.entryId;
    const group = groupByBoundary.get(entryId ?? '');
    if (!group) continue;
    loadedProcessTurnIds.add(group.turnId);
    loadedProcessTurnIds.add(group.providerTurnId ?? group.turnId);
    if (projectedKeys.has(group.id)) continue;
    projected.splice(index + 1, 0, { kind: 'turn_work', key: group.id, turnId: transcriptRowTurnId(boundary) ?? group.providerTurnId ?? group.turnId, segments: [], live: false, loadMore: true, processGroup: group });
  }

  /** 尚未加载过程正文时保留一个入口，避免 Snapshot 明确有过程却无处展开。 */
  for (const turnId of processAvailableTurnIds) {
    if (!projectedTurnIds.has(turnId) || loadedProcessTurnIds.has(turnId)) continue;
    /** 空入口跟随该轮最后一条普通用户输入，兼容过程尚未分页回来的历史会话。 */
    let anchorIndex = -1;
    let boundaryIdentity = turnId;
    for (let index = 0; index < projected.length; index += 1) {
      const candidate = projected[index]!;
      if (candidate.kind !== 'item' || candidate.item.turnId !== turnId || candidate.questionAnswer || itemRole(candidate.item) !== 'user') continue;
      anchorIndex = index;
      boundaryIdentity = itemOpeningInputId(candidate.item) ?? turnId;
    }
    /** 没有开场消息的旧记录放在该轮最后一条可见内容之后。 */
    if (anchorIndex < 0) for (let index = 0; index < projected.length; index += 1) if (transcriptTurnRowTurnId(projected[index]!) === turnId) anchorIndex = index;
    const placeholder: TranscriptTurnWorkRow = {
      kind: 'turn_work',
      key: `turn-work:${encodeURIComponent(boundaryIdentity)}`,
      turnId,
      segments: [],
      live: false,
      loadMore: true,
    };
    projected.splice(anchorIndex < 0 ? projected.length : anchorIndex + 1, 0, placeholder);
  }

  /** 最终正文可见即收拢过程；计划仍需轮次完成，空正文不提前切换。 */
  const completedReplyKeys = new Map<string, string>();
  const tail = projected.at(-1);
  // SDK 只在消息结束时确认用途。当前文字先接管视图，后续工具若到达再恢复分段；持久消息类型不变。
  const streamingReply = tail?.kind === 'item' && tail.item.turnId === activeTurnId && isStreamingSdkReply(tail.item) ? tail : null;
  for (const row of projected) {
    if (row.kind !== 'item') continue;
    if (row !== streamingReply && !(isFinalAnswerItem(row.item) || (terminalTurnIds[row.item.turnId] === 'completed' && isTurnCompletionOutputItem(row.item)))) continue;
    if (!transcriptItemText(row.item).trim()) continue;
    if (!completedReplyKeys.has(row.item.turnId)) completedReplyKeys.set(row.item.turnId, row.key);
  }
  /** 使用现有过程子行，保留操作和中途说明的先后顺序，不再按阶段重新排列。 */
  const completedProcessRows = new Map<string, TranscriptRow[]>();
  /** 被收拢的行只移入过程一次，用户输入、问题、错误和交付物继续独立显示。 */
  const completedProcessKeys = new Set<string>();
  for (const row of projected) {
    /** 操作组已经归一到开场用户消息所属轮次。 */
    const turnId = transcriptTurnRowTurnId(row);
    if (!turnId || !completedReplyKeys.has(turnId) || completedReplyKeys.get(turnId) === row.key || (row.kind !== 'turn_work' && !isTurnProcessRow(row, true))) continue;
    /** 空的历史过程入口也保留，展开后仍能按需补齐。 */
    const processRows = completedProcessRows.get(turnId) ?? [];
    if (row.kind === 'turn_work') {
      for (const segment of row.segments) processRows.push(...(segment.summary ? [segment.summary, ...segment.rows] : segment.rows));
    } else processRows.push(row);
    completedProcessRows.set(turnId, processRows);
    completedProcessKeys.add(row.key);
  }
  /** 正文出现时换成独立的折叠身份，后续流式输出与轮次结束不重置用户选择。 */
  const displayRows = projected.flatMap((row): TranscriptTurnRow[] => {
    if (completedProcessKeys.has(row.key)) return [];
    /** 模型正文原有身份不变，过程入口只放在它前面。 */
    const turnId = transcriptTurnRowTurnId(row);
    /** 未加载的过程允许为空，但无过程的轮次不新增空入口。 */
    const processRows = turnId ? completedProcessRows.get(turnId) : undefined;
    if (!turnId || completedReplyKeys.get(turnId) !== row.key || !processRows) return [row];
    /** 同一轮次在正文出现及结束后沿用稳定入口，单条命令详情默认收起。 */
    const key = `turn-work:${encodeURIComponent(turnId)}:completed`;
    return [{ kind: 'turn_work', key, turnId, segments: processRows.length ? [{ key: `${key}:content`, summary: null, rows: processRows }] : [], live: false, loadMore: true, replyVisible: true }, row];
  });

  /** 同轮说明结束前一段操作，只有尚未结束的尾段展示实时状态。 */
  const liveTurnId = activeTurnId && !terminalTurnIds[activeTurnId] && !completedReplyKeys.has(activeTurnId) ? activeTurnId : null;
  let liveProcessIndex = -1;
  for (let index = 0; index < displayRows.length; index += 1) {
    const current = displayRows[index]!;
    if (current.kind !== 'turn_work') continue;
    const next = displayRows[index + 1];
    if (!current.replyVisible && next?.kind === 'item' && !next.questionAnswer && next.item.turnId === current.turnId && isStageCommentaryItem(next.item)) {
      displayRows[index] = { ...current, stageAttached: true };
    } else if (current.turnId === liveTurnId) {
      liveProcessIndex = index;
    }
  }
  return displayRows.map((row, index) => (row.kind === 'turn_work' && row.live !== (index === liveProcessIndex) ? { ...row, live: index === liveProcessIndex } : row));
}

/** 运行中尚未收到目录分组耗时时，从本段已加载条目的真实起止时间兜底计算（不虚构耗时）。 */
function fallbackSegmentDurationMs(segments: readonly TranscriptTurnProcessSegment[]): number | null {
  let minMs = Infinity;
  let maxMs = -Infinity;
  for (const segment of segments) {
    for (const row of segment.rows) {
      const entries = row.kind === 'activity' ? row.items : row.kind === 'item' ? [row.item] : [];
      for (const item of entries) {
        const start = Date.parse(item.timelineAt ?? item.updatedAt ?? '');
        const end = Date.parse(item.updatedAt ?? item.timelineAt ?? '');
        if (Number.isFinite(start) && start < minMs) minMs = start;
        if (Number.isFinite(end) && end > maxMs) maxMs = end;
      }
    }
  }
  return Number.isFinite(minMs) && Number.isFinite(maxMs) && maxMs >= minMs ? maxMs - minMs : null;
}

/** 识别运行中外置展示的中途进度说明（排除最终回答、提问、交接、计划和未定型 SDK 流式回复）。 */
function isStageCommentaryItem(item: NativeSessionItemBuffer): boolean {
  if (item.payload.operationHandoff === true || isRecoveredRequestUserInputItem(item)) return false;
  if (item.type === 'plan' || isAssistantDeliverableItem(item)) return false;
  const type = normalizeItemType(item.type);
  if (type === 'reasoning' || type === 'contextupdate') return false;
  const role = itemRole(item);
  if (role !== 'assistant' && role !== 'commentary') return false;
  if (role === 'assistant' && classifyAssistantMessage(item.payload, item.phase) !== 'progress') return false;
  return !isFinalAnswerItem(item) && !isStreamingSdkReply(item) && Boolean(transcriptItemText(item).trim());
}

/** 操作数按原生条目计数，不用命令文本去重。 */
function turnProcessActivityCount(segments: readonly TranscriptTurnProcessSegment[]): number {
  return segments.reduce((count, segment) => count + segment.rows.reduce((segmentCount, row) => segmentCount + (row.kind === 'activity' ? row.items.length : 0), 0), 0);
}

/** 读取一行过程内容所属的持久普通输入。 */
function transcriptRowOpeningInputId(row: TranscriptRow): string | null {
  if (row.kind === 'answered_request') return null;
  const items = row.kind === 'item' ? [row.item] : row.items;
  return items.map(itemOpeningInputId).find((openingInputId): openingInputId is string => Boolean(openingInputId)) ?? null;
}

/** 正文图片接管同源交付，其余产物统一放在该轮最终正文之后。 */
function projectDeliverablesAfterFinalAnswer(rows: readonly TranscriptRow[]): readonly TranscriptRow[] {
  /** 只在同一轮次中接管图片，用户再次引用图片仍保留正文原位。 */
  const finalAnswerKeyByTurn = new Map<string, string>();
  /** 只有已登记且能实际渲染的正文图片才接管工具交付。 */
  const inlineImageRefsByTurn = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.kind !== 'item' || !isFinalAnswerItem(row.item)) continue;
    finalAnswerKeyByTurn.set(row.item.turnId, row.key);
    if (row.item.status !== 'completed') continue;
    /** 同轮多个正文段落共用资源身份，不合并正文内容。 */
    const refs = inlineImageRefsByTurn.get(row.item.turnId) ?? new Set<string>();
    /** 与 Markdown 图片节点使用同一套受信资源匹配规则。 */
    for (const match of conversationMarkdownReferences(transcriptItemText(row.item))) {
      if (!match.image) continue;
      /** 标签与地址共同选择当前真正显示的图片。 */
      const resource = matchingInlineResource(row.item.resources, match.label, match.href, 'image');
      if (resource?.kind === 'attachment' && isImageResource(resource) && /^assistant_image_[a-f0-9]{64}$/u.test(resource.attachmentRef)) refs.add(resource.attachmentRef);
    }
    inlineImageRefsByTurn.set(row.item.turnId, refs);
  }

  /** 同一图片的多个工具身份只保留一个独立交付。 */
  const deliveredImageRefsByTurn = new Map<string, Set<string>>();
  /** 仅调整展示资源，持久条目和工具过程保留原始身份。 */
  const distinctRows = rows.flatMap((row): TranscriptRow[] => {
    if (row.kind !== 'item' || row.item.status !== 'completed' || isFinalAnswerItem(row.item) || !isAssistantDeliverableItem(row.item)) return [row];
    /** 已展示的同轮图片身份不影响其他轮次。 */
    const deliveredRefs = deliveredImageRefsByTurn.get(row.item.turnId) ?? new Set<string>();
    /** 只有重复交付需要替换展示对象。 */
    let changed = false;
    /** 混合交付逐张核对，未被正文引用的图片继续展示。 */
    const resources = row.item.resources.map((resource) => {
      if (resource.delivery !== 'assistant' || resource.kind !== 'attachment' || !isImageResource(resource) || !/^assistant_image_[a-f0-9]{64}$/u.test(resource.attachmentRef)) return resource;
      if (!inlineImageRefsByTurn.get(row.item.turnId)?.has(resource.attachmentRef) && !deliveredRefs.has(resource.attachmentRef)) {
        deliveredRefs.add(resource.attachmentRef);
        return resource;
      }
      changed = true;
      /** 已被正文接管的工具图片仍可在处理过程中查看。 */
      return { ...resource, delivery: undefined };
    });
    deliveredImageRefsByTurn.set(row.item.turnId, deliveredRefs);
    if (!changed) return [row];
    if (typeof row.item.payload.v2SyntheticAssistantDeliverableItemId === 'string' && !resources.some((resource) => resource.delivery === 'assistant')) return [];
    return [{ ...row, item: { ...row.item, resources } }];
  });
  if (finalAnswerKeyByTurn.size === 0) return distinctRows;

  /** 未被正文接管的交付仍沿用最终回答后的摆放规则。 */
  const deliverablesByTurn = new Map<string, TranscriptRow[]>();
  for (const row of distinctRows) {
    if (row.kind !== 'item' || isFinalAnswerItem(row.item) || !isAssistantDeliverableItem(row.item) || !finalAnswerKeyByTurn.has(row.item.turnId)) continue;
    const deliverables = deliverablesByTurn.get(row.item.turnId) ?? [];
    deliverables.push(row);
    deliverablesByTurn.set(row.item.turnId, deliverables);
  }
  if (deliverablesByTurn.size === 0) return distinctRows;

  /** 保留原有正文顺序和资源交付位置。 */
  const projected: TranscriptRow[] = [];
  for (const row of distinctRows) {
    const turnId = transcriptRowTurnId(row);
    if (turnId && deliverablesByTurn.get(turnId)?.some((deliverable) => deliverable.key === row.key)) continue;
    projected.push(row);
    if (!turnId || finalAnswerKeyByTurn.get(turnId) !== row.key) continue;
    projected.push(...(deliverablesByTurn.get(turnId) ?? []));
  }
  return projected;
}

/** 只有完成态才收拢中途助手说明，最终正文与需要用户处理的消息保持外置。 */
function isTurnProcessRow(row: TranscriptRow, collapseAssistantMessages = false): boolean {
  // 已回答询问属于用户沟通正文，运行中和完成后都保持直接可见。
  if (row.kind === 'answered_request') return false;
  if (row.kind === 'activity') return true;
  // 思考过程中提交的结构化答复同样是用户消息，不能被完成态重新收进处理过程。
  if (row.questionAnswer) return false;
  // 缺少实时回答权限的恢复问题必须直接出现在时间线，不能折叠进普通工具过程。
  if (isRecoveredRequestUserInputItem(row.item) || (itemRole(row.item) === 'assistant' && classifyAssistantMessage(row.item.payload, row.item.phase) === 'question')) return false;
  // 交接仅在摘要折叠的过程里提供回看，即使 Provider 还在流式发送。
  if (row.item.payload.operationHandoff === true) return true;
  // 计划和明确交付资源属于最终产物，必须独立展示，不能折叠进“已处理”过程。
  if (row.item.type === 'plan' || isAssistantDeliverableItem(row.item)) return false;
  // 思考与规则更新都归入处理过程，实际类型分别保留。
  if (normalizeItemType(row.item.type) === 'reasoning' || normalizeItemType(row.item.type) === 'contextupdate') return true;
  // 运行中保留中途助手说明外置可见；最终正文出现后统一收进整轮过程回看。
  if (itemRole(row.item) === 'assistant' || itemRole(row.item) === 'commentary') {
    return collapseAssistantMessages && !isFinalAnswerItem(row.item);
  }
  // 明确失败需要直接可见，不能因为没有最终答复而藏进过程入口。
  if (itemRole(row.item) === 'error') return false;
  return itemRole(row.item) !== 'user' && !isFinalAnswerItem(row.item);
}

function transcriptRowTurnId(row: TranscriptRow): string | null {
  if (row.kind === 'answered_request') return row.request.turnId;
  return row.kind === 'item' ? row.item.turnId : (row.items[0]?.turnId ?? null);
}

function turnProcessExpansionKey(identity: string): string {
  return `turn-process:${identity}`;
}

function turnByAnyIdentity(turnsByProviderId: NativeSessionState['turnsByProviderId'], identity: string) {
  return turnsByProviderId[identity] ?? Object.values(turnsByProviderId).find((turn) => turn.id === identity || turn.providerTurnId === identity);
}

function defaultExpandedTurnProcessKeys(rows: readonly TranscriptTurnRow[], turnsByProviderId: NativeSessionState['turnsByProviderId'], terminalTurnIds: NativeSessionState['terminalTurnIds']): ReadonlySet<string> {
  /** 运行中与已完成过程统一默认收起，仅异常中断仍主动暴露最后现场。 */
  const expanded = new Set<string>();
  let latestTurnId: string | null = null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    latestTurnId = transcriptTurnRowTurnId(rows[index]!);
    if (latestTurnId) break;
  }
  if (!latestTurnId) return expanded;

  const turn = turnByAnyIdentity(turnsByProviderId, latestTurnId);
  const providerTurnId = turn?.providerTurnId;
  const interrupted = terminalTurnIds[latestTurnId] === 'interrupted' || (providerTurnId ? terminalTurnIds[providerTurnId] === 'interrupted' : false) || turn?.status === 'interrupted';
  if (!interrupted) return expanded;

  // 编排层会把意外退出后的轮次写成 interrupted 终态，但产品语义仍是“过程没有正常结束”。
  // 只让最后一轮中断过程默认展开，避免旧中断记录把整段历史长期撑开；用户仍可手动收起。
  const interruptedTurnIds = new Set([latestTurnId, providerTurnId, turn?.id].filter((turnId): turnId is string => Boolean(turnId)));
  const latestInterruptedProcess = [...rows].reverse().find((row): row is TranscriptTurnWorkRow => row.kind === 'turn_work' && interruptedTurnIds.has(row.turnId));
  if (latestInterruptedProcess) expanded.add(turnProcessExpansionKey(latestInterruptedProcess.key));
  return expanded;
}

function transcriptTurnRowTurnId(row: TranscriptViewportRow): string | null {
  if (row.kind === 'system_message') return row.message.transcript?.placement.turnId ?? null;
  if (row.kind === 'navigation_placeholder') return row.entry.providerTurnId ?? row.entry.turnId;
  return row.kind === 'turn_work' || row.kind === 'turn_failure' ? row.turnId : transcriptRowTurnId(row);
}

function transcriptRowContainsItemKey(row: TranscriptRow, itemKey: string | undefined): boolean {
  if (!itemKey || row.kind === 'answered_request') return false;
  return row.kind === 'item' ? row.item.key === itemKey : row.items.some((item) => item.key === itemKey);
}

export function isFinalAnswerItem(item: NativeSessionItemBuffer): boolean {
  return itemRole(item) === 'assistant' && classifyAssistantMessage(item.payload, item.phase) === 'final';
}

/** SDK 不带最终用途的流式正文先接管显示，明确的工具交接、提问和阶段说明仍走原入口。 */
function isStreamingSdkReply(item: NativeSessionItemBuffer): boolean {
  return item.status === 'in_progress' && item.payload.pendingReplyPhase === true && hasVisibleAssistantContent(item);
}

function isTurnCompletionOutputItem(item: NativeSessionItemBuffer): boolean {
  // 非正式 plan 已在 isFormalPlanTranscriptItem 中从正式会话投影过滤；能进入这里的 plan
  // 与普通 final answer 一样，都是本轮明确交付给用户的完成态输出。
  return isFinalAnswerItem(item) || normalizeItemType(item.type) === 'plan';
}

/** 持久输入身份跨分页保持不变，缺失时不从时间猜测。 */
function itemOpeningInputId(item: NativeSessionItemBuffer): string | null {
  const value = item.transcript?.placement.openingInputId;
  return typeof value === 'string' && value.trim() ? value : null;
}

/** 新旧记录中的持久思考正文统一作为阶段说明；旧折叠标记不再决定显示样式。 */
function isReasoningProcessText(item: NativeSessionItemBuffer): boolean {
  return normalizeItemType(item.type) === 'reasoning' && [item.payload.reasoningPresentation, recordValue(item.payload.detail)?.reasoningPresentation].some((value) => value === 'process_text' || value === 'details_collapsed');
}

/** 隐藏状态和移入侧栏的协调事件既不渲染，也不打断可见操作的连续性。 */
function isHiddenTranscriptProcessItem(item: NativeSessionItemBuffer): boolean {
  // 空助手事件不再承担思考占位；待补正文、问题、附件和图片仍须保留加载入口。
  if (
    itemRole(item) === 'assistant' &&
    item.status === 'in_progress' &&
    classifyAssistantMessage(item.payload, item.phase) !== 'question' &&
    !transcriptItemText(item).trim() &&
    !item.payload.v2ContentHandle &&
    item.resources.length === 0 &&
    ![item.payload.attachments, item.payload.images].some((entries) => Array.isArray(entries) && entries.length > 0)
  )
    return true;
  return isSubagentCoordinationItem(item) || (normalizeItemType(item.type) === 'reasoning' && !isReasoningProcessText(item));
}

export function projectTranscriptRows(
  items: readonly NativeSessionItemBuffer[],
  answeredRequests: readonly NativePendingRequest[] = [],
  activeTurnId: string | null = null,
  historyOnly = false,
  terminalTurnIds: NativeSessionState['terminalTurnIds'] = {},
): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  /** 问答关系只计算一次，同时决定卡片内容、所在位置和原问题去重。 */
  const questionAnswers = new Map(items.map((item) => [item.key, asyncQuestionAnswerHistory(item, items)]));
  /** 只有能完整展示的有效回答才接管原问题，失败答案保留重新回答入口。 */
  const answeredQuestionIds = new Set(
    items.flatMap((item) => {
      if (!questionAnswers.get(item.key)) return [];
      /** 已校验的结构化身份不使用正文、时间或当前轮次猜测关联。 */
      const answer = item.payload.questionAnswer as AsyncQuestionAnswer;
      return [`${answer.providerTurnId}/${answer.providerItemId}`];
    }),
  );
  const candidateActiveTurnId = historyOnly ? null : activeTurnId && items.some((item) => item.turnId === activeTurnId) ? activeTurnId : latestLiveTurnId(items);
  // Provider 可能在终态到达后仍留下一条 in_progress reasoning；终态表优先，不能把旧摘要重新判成当前执行。
  const effectiveActiveTurnId = candidateActiveTurnId && !terminalTurnIds[candidateActiveTurnId] ? candidateActiveTurnId : null;
  const currentActivityItemKey = latestCurrentActivityItemKey(items, effectiveActiveTurnId);
  const timeline: Array<{ kind: 'item'; item: NativeSessionItemBuffer } | { kind: 'answered_request'; request: NativePendingRequest }> = items.map((item) => ({ kind: 'item', item }));
  for (const request of [...answeredRequests].sort((left, right) => {
    const leftOrder = left.transcript?.placement.order ?? null;
    const rightOrder = right.transcript?.placement.order ?? null;
    if (leftOrder !== null && rightOrder !== null) return leftOrder - rightOrder || left.id.localeCompare(right.id);
    if (leftOrder !== null) return -1;
    if (rightOrder !== null) return 1;
    return left.id.localeCompare(right.id);
  })) {
    // 缺少轮次身份的旧记录不能靠时间猜测归属，也不能重新污染主会话时间线。
    if (!request.turnId) continue;
    const requestOrder = request.transcript?.placement.order ?? null;
    // 已回答询问与正文共用持久位置；旧协议缺少位置时只追加，不再根据时间猜测。
    const insertionIndex = requestOrder === null ? -1 : timeline.findIndex((entry) => entry.kind === 'item' && (entry.item.transcript?.placement.order ?? Number.MAX_SAFE_INTEGER) > requestOrder);
    timeline.splice(insertionIndex < 0 ? timeline.length : insertionIndex, 0, { kind: 'answered_request', request });
  }

  /** 分组只读取持久输入归属；隐藏思考产生的阶段变化不代表可见边界。 */
  const inputIdentityByTimelineIndex = new Map<number, string>();
  /** 同一轮次也不能跨越普通用户插话合并工具活动。 */
  const inputBoundaryByTurn = new Map<string, string>();
  timeline.forEach((entry, index) => {
    if (entry.kind === 'item' && isHiddenTranscriptProcessItem(entry.item)) return;
    const turnId = entry.kind === 'item' ? entry.item.turnId : entry.request.turnId;
    if (!turnId) return;
    const persistentOpeningInputId = entry.kind === 'item' ? itemOpeningInputId(entry.item) : null;
    if (persistentOpeningInputId) inputBoundaryByTurn.set(turnId, persistentOpeningInputId);
    if (entry.kind === 'item' && itemRole(entry.item) === 'user' && !questionAnswers.get(entry.item.key)) {
      inputBoundaryByTurn.set(turnId, persistentOpeningInputId ?? `${turnId}\u0000input:${transcriptItemRenderKey(entry.item)}`);
    }
    /** 缺少持久输入身份的旧记录仍由真实用户消息形成边界。 */
    const inputBoundary = inputBoundaryByTurn.get(turnId) ?? turnId;
    inputIdentityByTimelineIndex.set(index, inputBoundary);
  });

  /** 同一输入下连续可见的操作合并；可见沟通和持久思考正文才切断分组。 */
  const activityRunByStartIndex = new Map<number, { inputIdentity: string; items: NativeSessionItemBuffer[] }>();
  /** 当前组不跨越可见内容，隐藏条目不改变其边界。 */
  let currentActivityRun: { startIndex: number; inputIdentity: string; items: NativeSessionItemBuffer[] } | null = null;
  timeline.forEach((entry, index) => {
    if (entry.kind === 'item' && isHiddenTranscriptProcessItem(entry.item)) return;
    if (entry.kind !== 'item' || !isOperationalActivityItem(entry.item)) {
      currentActivityRun = null;
      return;
    }
    /** 首条操作身份负责唯一性，输入身份负责禁止跨输入合并。 */
    const inputIdentity = inputIdentityByTimelineIndex.get(index) ?? entry.item.turnId;
    if (!currentActivityRun || currentActivityRun.inputIdentity !== inputIdentity) {
      currentActivityRun = { startIndex: index, inputIdentity, items: [] };
      activityRunByStartIndex.set(index, currentActivityRun);
    }
    currentActivityRun.items.push(entry.item);
  });
  for (let index = 0; index < timeline.length; index += 1) {
    const entry = timeline[index]!;
    if (entry.kind === 'answered_request') {
      rows.push({ kind: 'answered_request', key: `answered-request:${entry.request.id}`, request: entry.request });
    } else {
      const item = entry.item;
      // 答案卡片已完整承载原题和选项，不在主会话流重复展示同一个问题。
      if (itemRole(item) === 'assistant' && classifyAssistantMessage(item.payload, item.phase) === 'question' && answeredQuestionIds.has(`${item.turnId}/${item.providerItemId ?? item.itemId}`)) continue;
      // 多智能体协调事件统一进入右侧智能体面板，不在主会话重复暴露协议载荷。
      if (!isHiddenTranscriptProcessItem(item)) {
        /** 分组与渲染使用同一套隐藏规则，不能留下没有说明的空边界。 */
        const inputIdentity = inputIdentityByTimelineIndex.get(index) ?? item.turnId;
        if (!isOperationalActivityItem(item)) {
          rows.push({ kind: 'item', key: transcriptItemRenderKey(item), item, questionAnswer: questionAnswers.get(item.key) });
        } else {
          /** 只有连续组首项负责渲染，后续项仍保留在该组的原始顺序中。 */
          const activityRun = activityRunByStartIndex.get(index);
          if (!activityRun) continue;
          const groupedItems = activityRun.items;
          const categories = new Set(groupedItems.map(activityCategory));
          rows.push({
            kind: 'activity',
            key: `activity:${encodeURIComponent(inputIdentity)}:${encodeURIComponent(transcriptItemRenderKey(groupedItems[0]!))}`,
            items: groupedItems,
            category: categories.size === 1 ? activityCategory(groupedItems[0]!) : 'mixed',
            motionActive: groupedItems.some((candidate) => candidate.key === currentActivityItemKey),
          });
        }
      }
    }
  }
  return rows;
}

function latestCurrentActivityItemKey(items: readonly NativeSessionItemBuffer[], activeTurnId: string | null): string | null {
  if (!activeTurnId) return null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.turnId === activeTurnId && isOperationalActivityItem(item) && item.status !== 'completed' && item.status !== 'failed') return item.key;
  }
  return null;
}

function latestLiveTurnId(items: readonly NativeSessionItemBuffer[]): string | null {
  return [...items].reverse().find((item) => item.status !== 'completed' && item.status !== 'failed' && item.status !== 'interrupted')?.turnId ?? null;
}

function lastVisibleItemKeyByTurn(rows: readonly TranscriptRow[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const row of rows) {
    if (row.kind === 'answered_request') continue;
    const item = row.kind === 'item' ? row.item : row.items.at(-1);
    if (item) result[item.turnId] = item.key;
  }
  return result;
}

/** 交付卡跟随该轮最终产物：优先在正文后的显式交付资源下方，无正文时才退回时间线末项。 */
function turnArtifactAnchorKeyByTurn(rows: readonly TranscriptRow[]): Record<string, string> {
  const result = lastVisibleItemKeyByTurn(rows);
  const turnsWithFinalAnswer = new Set<string>();
  for (const row of projectDeliverablesAfterFinalAnswer(rows)) {
    if (row.kind !== 'item') continue;
    if (isFinalAnswerItem(row.item)) {
      turnsWithFinalAnswer.add(row.item.turnId);
      result[row.item.turnId] = row.item.key;
      continue;
    }
    if (turnsWithFinalAnswer.has(row.item.turnId) && isAssistantDeliverableItem(row.item)) result[row.item.turnId] = row.item.key;
  }
  return result;
}

export function isSubagentCoordinationItem(item: Pick<NativeSessionItemBuffer, 'type' | 'payload'>): boolean {
  const rawType = typeof item.payload.type === 'string' ? item.payload.type : item.type;
  const type = rawType.toLowerCase().replaceAll(/[^a-z]/gu, '');
  return type === 'collabagenttoolcall' || type === 'subagentactivity';
}

/** 持久思考正文和普通消息保留各自的稳定身份。 */
function transcriptItemRenderKey(item: NativeSessionItemBuffer): string {
  const entryId = item.transcript?.placement.entryId;
  const clientUserMessageId = itemRole(item) === 'user' ? (item.clientUserMessageId ?? item.durableClientUserMessageId) : null;
  // 用户消息的可见身份来自客户端消息 id；Provider 技术条目接管时不能替换整个消息节点。
  return clientUserMessageId ? `user-message:${encodeURIComponent(clientUserMessageId)}` : entryId ? `transcript:${encodeURIComponent(entryId)}` : item.key;
}

/** 共享时间线隐藏内部协作事件与不可读输入，原始记录仍保留在会话状态中。 */
export function isVisibleTranscriptItem(item: NativeSessionItemBuffer): boolean {
  if (isSubagentCoordinationItem(item)) return false;
  if (recordValue(item.payload.subagentInput)?.contentState === 'unavailable') return false;
  if (typeof item.payload.requestAnswerId === 'string') return false;
  if (itemRole(item) !== 'commentary') return true;
  return transcriptItemText(item).trim().length > 0;
}

function isFormalPlanTranscriptItem(item: NativeSessionItemBuffer, state: NativeSessionState): boolean {
  if (normalizeItemType(item.type) !== 'plan') return true;
  if (item.payload.formalPlan === true) return true;
  return state.planImplementationRequests.some((request) => request.planItemId === item.localItemId || request.planItemId === item.itemId || request.planItemId === item.providerItemId);
}

/** V2 把 PLAN 持久化在轮次快照而不是模型正文中；历史视图必须把它还原为该轮的正式产物。 */
function projectPersistedTurnPlans(state: NativeSessionState, items: readonly NativeSessionItemBuffer[]): NativeSessionItemBuffer[] {
  const turnsWithVisiblePlan = new Set(items.filter((item) => normalizeItemType(item.type) === 'plan').map((item) => item.turnId));
  const requestByTurn = new Map(state.planImplementationRequests.map((request) => [request.turnId, request]));
  const planItems = Object.values(state.turnsByProviderId).flatMap((turn) => {
    const turnId = turn.providerTurnId ?? turn.id;
    const formalPlan = requestByTurn.has(turn.id) || requestByTurn.has(turnId);
    if (!turn.plan || !formalPlan || turnsWithVisiblePlan.has(turnId)) return [];
    const request = requestByTurn.get(turnId) ?? requestByTurn.get(turn.id);
    const itemId = request?.planItemId || `${turn.id}:plan`;
    const updatedAt = turn.completedAt ?? turn.updatedAt ?? turn.createdAt;
    const explanation = turn.plan.explanation?.trim() ?? '';
    const steps = turn.plan.steps.map((step, index) => `${index + 1}. ${step.step.trim()}`).filter((step) => step.length > 3);
    const text = [explanation, steps.join('\n')].filter(Boolean).join('\n\n');
    if (!text) return [];
    return [
      {
        key: `turn-plan:${encodeURIComponent(state.conversationId ?? '')}:${encodeURIComponent(turnId)}`,
        conversationId: state.conversationId ?? '',
        threadId: state.providerThreadId ?? 'unbound-thread',
        turnId,
        itemId,
        localItemId: itemId,
        type: 'plan',
        status: state.terminalTurnIds[turnId] ? 'completed' : turn.status,
        phase: 'final_answer',
        text,
        payload: { phase: 'final_answer', formalPlan: true, plan: turn.plan },
        resources: [],
        optimistic: false,
        timelineAt: updatedAt,
        updatedAt,
      } satisfies NativeSessionItemBuffer,
    ];
  });
  if (planItems.length === 0) return [...items];
  const projected = [...items];
  for (const plan of planItems) {
    let lastTurnIndex = -1;
    for (let index = 0; index < projected.length; index += 1) {
      if (projected[index]?.turnId === plan.turnId) lastTurnIndex = index;
    }
    projected.splice(lastTurnIndex < 0 ? projected.length : lastTurnIndex + 1, 0, plan);
  }
  return projected;
}

function transcriptPayloadString(item: NativeSessionItemBuffer, key: string): string | undefined {
  const value = item.payload[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function transcriptUserMessageClientIds(item: NativeSessionItemBuffer): string[] {
  return [item.clientUserMessageId, item.durableClientUserMessageId, transcriptPayloadString(item, 'clientId'), transcriptPayloadString(item, 'clientUserMessageId')].filter(
    (value, index, values): value is string => Boolean(value) && values.indexOf(value) === index,
  );
}

function transcriptUserMessageIdentities(item: NativeSessionItemBuffer): string[] {
  return [
    ...transcriptUserMessageClientIds(item).map((value) => `client:${value}`),
    ...(transcriptPayloadString(item, 'submissionId') ? [`submission:${transcriptPayloadString(item, 'submissionId')}`] : []),
    ...(item.providerItemId ? [`provider:${item.providerItemId}`] : []),
  ];
}

function hasScopedDeliveryFailure(item: NativeSessionItemBuffer): boolean {
  if (item.status !== 'failed' && item.status !== 'unconfirmed' && item.status !== 'paused') return false;
  return Boolean(nativeSessionErrorFrom(item.payload.deliveryError) ?? nativeSessionErrorFrom(item.payload.error));
}

/** 同一持久 submission 即使从本地消息、队列和 Provider 三条路径到达，也只保留一个稳定气泡。 */
function coalesceTranscriptUserMessages(items: readonly NativeSessionItemBuffer[]): NativeSessionItemBuffer[] {
  const projected: NativeSessionItemBuffer[] = [];
  const indexByIdentity = new Map<string, number>();
  for (const item of items) {
    if (itemRole(item) !== 'user') {
      projected.push(item);
      continue;
    }
    const identities = transcriptUserMessageIdentities(item);
    const existingIndex = identities.map((identity) => indexByIdentity.get(identity)).find((index): index is number => index !== undefined);
    if (existingIndex === undefined) {
      const index = projected.push(item) - 1;
      for (const identity of identities) indexByIdentity.set(identity, index);
      continue;
    }
    const existing = projected[existingIndex]!;
    const durable = !existing.optimistic ? existing : !item.optimistic ? item : existing;
    const delivery = hasScopedDeliveryFailure(item) ? item : hasScopedDeliveryFailure(existing) ? existing : durable;
    const merged: NativeSessionItemBuffer = {
      ...durable,
      key: existing.key,
      text: durable.text || existing.text || item.text,
      status: delivery.status,
      payload: { ...existing.payload, ...item.payload },
      resources: durable.resources.length ? durable.resources : existing.resources.length ? existing.resources : item.resources,
      optimistic: hasScopedDeliveryFailure(delivery) ? true : durable.optimistic,
      clientUserMessageId: durable.clientUserMessageId ?? existing.clientUserMessageId ?? item.clientUserMessageId,
      durableClientUserMessageId: durable.durableClientUserMessageId ?? existing.durableClientUserMessageId ?? item.durableClientUserMessageId,
      timelineAt: existing.timelineAt ?? item.timelineAt,
      updatedAt: item.updatedAt ?? existing.updatedAt,
    };
    projected[existingIndex] = merged;
    for (const identity of [...transcriptUserMessageIdentities(existing), ...identities, ...transcriptUserMessageIdentities(merged)]) indexByIdentity.set(identity, existingIndex);
  }
  return projected;
}

function isComposerQueuedUserItem(item: NativeSessionItemBuffer, submissionIds: ReadonlySet<string>, clientUserMessageIds: ReadonlySet<string>): boolean {
  if (!item.optimistic || itemRole(item) !== 'user') return false;
  /** 提交身份覆盖冷开后由持久队列重建的本地消息。 */
  const itemSubmissionIds = [item.localItemId, item.itemId, transcriptPayloadString(item, 'submissionId')].filter((value): value is string => Boolean(value));
  if (itemSubmissionIds.some((identity) => submissionIds.has(identity))) return true;
  /** 客户端身份覆盖首次入队后尚未补齐提交身份的乐观消息。 */
  return transcriptUserMessageClientIds(item).some((identity) => clientUserMessageIds.has(identity));
}

/** 提交身份和客户端身份都可定位原消息，接纳回执先后到达不影响重试入口。 */
function queuedSubmissionForItem(item: NativeSessionItemBuffer, queue: NativeQueueSnapshot | null): NativeQueuedSubmission | null {
  /** 本地和持久投影的提交身份。 */
  const submissionIds = [item.localItemId, item.itemId, primitiveValue(item.payload.submissionId)].filter((value): value is string => Boolean(value));
  /** 原客户端身份覆盖尚未补齐提交身份的消息。 */
  const clientIds = transcriptUserMessageClientIds(item);
  /** 身份集合只用于精确匹配，不根据正文猜测归属。 */
  const identities = new Set(submissionIds);
  return queue?.submissions.find((submission) => identities.has(submission.id) || Boolean(submission.clientUserMessageId && clientIds.includes(submission.clientUserMessageId))) ?? null;
}

/**
 * Provider 轮次建立前就暂停的提交同样是已落库历史。它们不能只存在于队列状态里，
 * 否则冷开会话会过滤掉乐观消息，并把用户已经发送的内容渲染成整页空白。
 */
/** 从当前权威队列即时派生展示，删除后不保留任何正文副本。 */
export function projectQueuedSubmissionItems(state: NativeSessionState, submissions: ReturnType<typeof visibleQueuedSubmissions>, persistedItems: readonly NativeSessionItemBuffer[]): NativeSessionItemBuffer[] {
  const visibleSubmissionIds = new Set(persistedItems.flatMap((item) => [item.localItemId, item.itemId, transcriptPayloadString(item, 'submissionId')]).filter((value): value is string => Boolean(value)));
  const visibleClientMessageIds = new Set(
    persistedItems
      .filter((item) => itemRole(item) === 'user')
      .flatMap(transcriptUserMessageClientIds)
      .filter((value): value is string => Boolean(value)),
  );
  /** 退出恢复的提交沿用原正文和时间线位置。 */
  const recoveredIds = new Set(state.queue?.recoveredSubmissions?.map((submission) => submission.id));
  return submissions.flatMap((submission) => {
    if (visibleSubmissionIds.has(submission.id) || visibleSubmissionIds.has(`queued-submission:${submission.id}`)) return [];
    if (submission.clientUserMessageId && visibleClientMessageIds.has(submission.clientUserMessageId)) return [];
    const recoveredAfterQuit = recoveredIds.has(submission.id);
    const text = recoveredAfterQuit ? submission.content : submission.composerDraft?.trim() || submission.content.trim();
    const hasVisibleResources = Boolean(submission.attachments?.length || submission.browserComments?.length || submission.conversationContext);
    if (!text && !hasVisibleResources) return [];
    const timestamp = submission.createdAt ?? '';
    const deliveryError = submission.error
      ? {
          code: submission.error.code,
          ...(submission.error.cause ? { cause: userFacingErrorCause(submission.error.cause) } : {}),
          message: submission.error.message,
          recoveryRequired: submission.error.recoveryRequired,
          retryable: false,
        }
      : null;
    return [
      {
        key: `queued-submission:${encodeURIComponent(submission.id)}`,
        conversationId: state.conversationId ?? submission.conversationId ?? '',
        threadId: state.providerThreadId ?? '',
        turnId: `pending:${submission.id}`,
        itemId: `queued-submission:${submission.id}`,
        localItemId: submission.id,
        type: submission.internalOperation ? 'systemOperation' : 'userMessage',
        status: submission.status,
        phase: 'user',
        text,
        payload: {
          role: submission.internalOperation ? 'system' : 'user',
          ...(submission.internalOperation ? { internalOperation: true } : {}),
          content: text,
          submissionId: submission.id,
          delivery: submission.delivery ?? 'queue',
          ...(recoveredAfterQuit ? { recoveredAfterQuit: true } : {}),
          pausedReason: submission.pausedReason,
          // 冷开与实时发送使用同一份题目和答案，不能把结构化回答恢复成普通引导消息。
          ...(submission.questionAnswer ? { questionAnswer: submission.questionAnswer } : {}),
          ...(submission.taskPushSubmission ? { taskPushSubmission: true } : {}),
          ...(submission.attachments?.length ? { attachments: submission.attachments } : {}),
          ...(submission.browserComments?.length ? { browserComments: submission.browserComments } : {}),
          ...(submission.browserComments?.length && submission.composerDraft !== undefined ? { composerDraft: submission.composerDraft } : {}),
          ...(submission.conversationContext ? { conversationContext: submission.conversationContext } : {}),
          ...(deliveryError ? { deliveryError } : {}),
        },
        resources: [],
        optimistic: !recoveredAfterQuit || submission.status !== 'completed',
        ...(submission.clientUserMessageId ? { clientUserMessageId: submission.clientUserMessageId, durableClientUserMessageId: submission.clientUserMessageId } : {}),
        messageCreatedAt: submission.createdAt,
        ...(timestamp ? { timelineAt: timestamp, updatedAt: submission.updatedAt ?? timestamp } : {}),
      },
    ];
  });
}

/** 执行提示和真实内容动效使用同一焦点集合。 */
type SessionMotionFocusKind = 'executing' | 'reasoning' | 'activity' | 'plan' | 'image' | 'streaming';

interface ActiveSessionMotionFocus {
  kind: SessionMotionFocusKind;
  itemKey?: string;
}

type SessionMotionFocus = ActiveSessionMotionFocus | null;

const nonRunningMotionStatuses = new Set(['completed', 'failed', 'interrupted', 'waiting', 'pending', 'queued', 'paused', 'unconfirmed']);
const userBlockingConversationStates = new Set(['waiting_approval', 'waiting_user_input', 'interrupt_confirm']);

/** 真实内容优先取得动效；没有内容时由统一执行提示承担。 */
function resolveSessionMotionFocus(state: NativeSessionState, items: readonly NativeSessionItemBuffer[], showActiveStatus: boolean): SessionMotionFocus {
  const interactionAuthorityMissing = state.queue?.state.type === 'paused' && state.queue.state.reason === 'interaction_authority_missing';
  if (!state.activeTurnId || interactionAuthorityMissing || userBlockingConversationStates.has(state.conversationState)) return showActiveStatus ? { kind: 'executing' } : null;
  const activeItems = items.filter((item) => item.turnId === state.activeTurnId && !nonRunningMotionStatuses.has(item.status.toLocaleLowerCase()));

  // 最终回答已经开始时，它是离用户结果最近的活动，优先接管仍未终止的过程条目。
  const finalAnswer = [...activeItems].reverse().find(isFinalAnswerItem);
  if (finalAnswer) return { kind: 'streaming', itemKey: finalAnswer.key };

  for (let index = activeItems.length - 1; index >= 0; index -= 1) {
    const item = activeItems[index]!;
    const kind = sessionMotionKind(item);
    if (kind) return { kind, itemKey: item.key };
  }
  return showActiveStatus ? { kind: 'executing' } : null;
}

/** 按已有消息种类选择内容动效，不生成额外运行提示。 */
function sessionMotionKind(item: NativeSessionItemBuffer): Exclude<SessionMotionFocusKind, 'executing'> | null {
  const type = normalizeItemType(item.type);
  if (isOperationalActivityItem(item)) return 'activity';
  if (type === 'plan') return 'plan';
  if (type === 'reasoning') return 'reasoning';
  const role = itemRole(item);
  if (role === 'image') return 'image';
  if (role === 'assistant' || role === 'commentary') return 'streaming';
  return null;
}

export interface CompletedItemAnnouncementTracker {
  hydrated: boolean;
  lastCompletedKey: string | null;
}

export function resolveCompletedItemAnnouncement(
  tracker: CompletedItemAnnouncementTracker,
  items: readonly Pick<NativeSessionItemBuffer, 'key' | 'status' | 'optimistic' | 'text'>[],
  language: SessionUiLanguage,
): { tracker: CompletedItemAnnouncementTracker; announcement: { key: string; text: string } | null } {
  const completed = [...items].reverse().find((entry) => entry.status === 'completed' && !entry.optimistic);
  if (!tracker.hydrated) {
    return { tracker: { hydrated: true, lastCompletedKey: completed?.key ?? null }, announcement: null };
  }
  if (!completed || completed.key === tracker.lastCompletedKey) return { tracker, announcement: null };
  const label = language === 'zh-CN' ? '新内容已完成' : 'New content completed';
  return {
    tracker: { hydrated: true, lastCompletedKey: completed.key },
    announcement: { key: completed.key, text: `${label}: ${completed.text.slice(0, 180)}` },
  };
}

function metrics(element: HTMLElement) {
  return { scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight };
}

/** 只移动正文自己的滚动容器，不能通过 scrollIntoView 连带滚动外层工作面。 */
function scrollToLatest(container: Pick<HTMLElement, 'clientHeight' | 'scrollHeight' | 'scrollTop'>): void {
  // 虚拟列表已负责屏外占位；直接读取本容器高度，不再唤醒或移动祖先滚动区域。
  container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
}

function normalizeItemType(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s_\-/]+/gu, '');
}

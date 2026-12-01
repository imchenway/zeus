import { copyText } from '../ui/clipboard.js';
export { copyText } from '../ui/clipboard.js';
import { BrowserCommentPreview } from './BrowserCommentPreview.js';
import { isAntigravityReasoningText } from './reasoningSummary.js';
import type { ConversationTurnUsage, ZeusBrowserComment } from '@zeus/shared';
import { formatRuntimeCosts, formatTokenCount } from './tokenUsageFormat.js';
import { AnimatedSize } from '../ui/AnimatedSize.js';
import { type FormEvent, type KeyboardEvent, memo, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { useReadingState } from '../ui/readingState.js';
import { ArrowBendUpRightIcon as ArrowBendUpRight } from '@phosphor-icons/react/dist/csr/ArrowBendUpRight';
import { ClockIcon as Clock } from '@phosphor-icons/react/dist/csr/Clock';
import { TrashIcon as Trash } from '@phosphor-icons/react/dist/csr/Trash';
import { TerminalWindowIcon as TerminalWindow } from '@phosphor-icons/react/dist/csr/TerminalWindow';
import { MessageCheckIcon, MessageCopyIcon, MessageCostIcon, MessageEditIcon, MessageExpandIcon, MessageRemoteDeviceIcon, MessageThumbIcon, MessageTokenIcon } from './SessionMessageIcons.js';
import { isAssistantDeliverableItem, type NativeConversationAttachment, type NativeSessionItemBuffer } from './sessionTypes.js';
import {
  formatZeusDateTime,
  type ConversationContextDraft,
  type ConversationFileLocation,
  type ConversationOpenTarget,
  type ConversationResource,
  type ConversationResourcePreview,
  type ConversationResponseAnnotation,
  type ConversationResponseTextAnchor,
  parseCanonicalRequestUserInputQuestions,
  type TaskPushMessageLayout,
} from '@zeus/shared';
import { ConversationGeneratedImage, ConversationPendingAttachmentImages, ConversationResourceCards, isImageResource, isPendingImageAttachment } from './ConversationResources.js';
import { ResponseSelectionActions } from './ResponseSelectionActions.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { ConversationMarkdown, ConversationImageResourcesContext, conversationMarkdownPhaseForStatus, type StructuredMessageToken } from './ConversationMarkdown.js';
import { ResourceLoading } from '../ui/ResourceLoading.js';
import { pendingResourceDisplayName } from '../ui/pendingResourcePolicy.js';
import { McpAppFrame, type McpAppToolCall, type McpAppToolResult } from './McpAppFrame.js';
import { AnsweredRequestHistory, type AnsweredRequestHistoryProps } from './AnsweredRequestHistory.js';
import { ConversationComposerAttachments } from './ConversationComposerAttachments.js';
import { SessionSweepText } from './SessionSweepText.js';
import { Button } from '../ui/Button.js';
import { Form } from '../ui/Form.js';

export type SessionUiLanguage = 'zh-CN' | 'en-US';
export type ThreadItemRole = 'user' | 'assistant' | 'commentary' | 'notice' | 'tool' | 'file' | 'image' | 'request' | 'error' | 'unknown';
const STREAM_IDLE_FLUSH_MS = 32;
const STREAM_MAX_FLUSH_MS = 64;
const STREAM_MIN_BATCH_CHARACTERS = 4;
const STREAM_IMMEDIATE_CHUNK_CHARACTERS = 24;
const STREAM_CATCH_UP_CHARACTERS = 64;
const STREAM_STRUCTURED_IDLE_FLUSH_MS = 180;

const copy = {
  'zh-CN': {
    user: '你',
    assistant: 'Codex',
    commentary: 'Codex',
    notice: '速度提示',
    tool: '工具调用',
    file: '文件变更',
    request: '等待操作',
    error: '本轮错误',
    unknown: '未识别的处理记录',
    expand: '展开全文',
    collapse: '收起',
    copy: '复制消息',
    copied: '已复制',
    copyCommand: '复制命令',
    edit: '编辑并重新发送',
    editInput: '在原消息中编辑',
    cancelEdit: '取消',
    sendEdit: '发送编辑内容',
    good: '好的回答',
    bad: '不好的回答',
    expandMessage: '展开消息',
    collapseMessage: '收起消息',
    image: '生成的图片',
    conversationImage: '会话图片',
    attachments: '附件',
    details: '技术详情',
    queued: '排队中',
    conflictPreparing: '正在准备冲突现场',
    conflictPreparationFailed: '冲突现场准备失败',
    deliveryPaused: '发送已暂停',
    preflightFailed: '发送前检查未通过，消息尚未发送',
    waitingConnection: '等待连接恢复',
    providerArchived: '等待恢复原会话',
    providerStopPending: '正在确认上次运行已停止',
    steering: '引导中',
    steerUnconfirmed: '引导结果待确认',
    queuedActions: '排队消息操作',
    steerQueued: '引导',
    steerQueuedHelp: '补充给当前回复，不中断当前执行',
    deleteQueued: '删除',
    steeringQueued: '正在引导…',
    deletingQueued: '正在删除…',
    remoteDevice: '由远程设备发送',
    retryExpert: '重试该专家',
    retryingExpert: '正在重试…',
  },
  'en-US': {
    user: 'You',
    assistant: 'Codex',
    commentary: 'Codex',
    notice: 'Speed notice',
    tool: 'Tool call',
    file: 'File change',
    request: 'Action pending',
    error: 'Turn error',
    unknown: 'Unrecognized activity',
    expand: 'Expand full text',
    collapse: 'Collapse',
    copy: 'Copy message',
    copied: 'Copied',
    copyCommand: 'Copy command',
    edit: 'Edit and resend',
    editInput: 'Edit in the original message',
    cancelEdit: 'Cancel',
    sendEdit: 'Send edited message',
    good: 'Good response',
    bad: 'Bad response',
    expandMessage: 'Expand message',
    collapseMessage: 'Collapse message',
    image: 'Generated image',
    conversationImage: 'Conversation image',
    attachments: 'Attachments',
    details: 'Technical details',
    queued: 'Queued',
    conflictPreparing: 'Preparing conflict workspace',
    conflictPreparationFailed: 'Conflict workspace preparation failed',
    deliveryPaused: 'Sending paused',
    preflightFailed: 'Preflight failed; the message was not sent',
    waitingConnection: 'Waiting for connection',
    providerArchived: 'Waiting for conversation restore',
    providerStopPending: 'Confirming the previous run has stopped',
    steering: 'Steering',
    steerUnconfirmed: 'Steer outcome unconfirmed',
    queuedActions: 'Queued message actions',
    steerQueued: 'Steer',
    steerQueuedHelp: 'Add this to the current response without interrupting it',
    deleteQueued: 'Delete',
    steeringQueued: 'Steering…',
    deletingQueued: 'Deleting…',
    remoteDevice: 'Sent from a remote device',
    retryExpert: 'Retry this expert',
    retryingExpert: 'Retrying…',
  },
} as const;

export interface ThreadItemViewProps {
  item: NativeSessionItemBuffer;
  /** 所属轮次的累计消耗，不能用单次请求或会话累计值代替。 */
  turnUsage?: ConversationTurnUsage;
  /** 异步回答复用询问历史卡片，消息操作与真实送达状态仍由本组件保留。 */
  questionAnswer?: AnsweredRequestHistoryProps['request'];
  language: SessionUiLanguage;
  assistantLabel?: string;
  isLatest?: boolean;
  animateEntrance?: boolean;
  motionActive?: boolean;
  showAssistantActions?: boolean;
  isLatestUser?: boolean;
  onEdit?: (item: NativeSessionItemBuffer, content: string) => void | Promise<void>;
  onOpenResource?: (resource: ConversationResource, target: ConversationOpenTarget, location?: ConversationFileLocation) => void | Promise<void>;
  onLoadResourcePreview?: (resource: ConversationResource) => Promise<ConversationResourcePreview>;
  onLoadResources?: (turnId: string) => void | Promise<void>;
  onCallMcpAppTool?: (input: McpAppToolCall) => Promise<McpAppToolResult>;
  onVisibleContentChange?: () => void;
  responseAnnotations?: ConversationResponseAnnotation[];
  /** 选区暂存或直接发送到右侧会话，不写入主会话草稿。 */
  onAskInSidebar?: (anchor: ConversationResponseTextAnchor, sendImmediately?: boolean) => void;
  onAddResponseAnnotation?: (anchor: ConversationResponseTextAnchor) => string;
  onUpdateResponseAnnotation?: (id: string, note: string) => void;
  onRemoveResponseAnnotation?: (id: string) => void;
  queuedSubmissionId?: string;
  /** 排队提示与操作共用真实等待事实，避免正常发送交接时短暂出现。 */
  waitingInQueue?: boolean;
  queuedSteerDisabledReason?: string | null;
  onSteerQueuedSubmission?: (submissionId: string) => void | Promise<void>;
  onDeleteQueuedSubmission?: (submissionId: string) => void | Promise<void>;
  onRetryExpertExecution?: (executionId: string) => void | Promise<void>;
}

function taskPushMessageLayout(value: unknown): TaskPushMessageLayout | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<TaskPushMessageLayout>;
  return candidate.kind === 'task_push' && Array.isArray(candidate.blocks) && typeof candidate.supplementalInfo === 'string' && (candidate.supplementalAttachments === undefined || Array.isArray(candidate.supplementalAttachments))
    ? ({ ...candidate, supplementalAttachments: candidate.supplementalAttachments ?? [] } as TaskPushMessageLayout)
    : null;
}

function digitalEmployeeActor(value: unknown): { name: string; role: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const actor = value as Record<string, unknown>;
  if (actor.kind !== 'digital_employee' || typeof actor.name !== 'string' || !actor.name.trim()) return null;
  return { name: actor.name.trim(), role: typeof actor.role === 'string' ? actor.role.trim() : '' };
}

function resourceTaskPushAttachmentKey(resource: ConversationResource): string | null {
  return 'taskPushAttachmentKey' in resource && typeof resource.taskPushAttachmentKey === 'string' ? resource.taskPushAttachmentKey : null;
}

/** 任务正文按字段左对齐，附件紧跟对应正文并复用统一资源操作。 */
function TaskPushMessageContent(
  props: Pick<ThreadItemViewProps, 'language' | 'onOpenResource' | 'onLoadResourcePreview' | 'onVisibleContentChange'> & {
    layout: TaskPushMessageLayout;
    streamIdPrefix: string;
    resources: ConversationResource[];
    pendingAttachments: NativeConversationAttachment[];
  },
) {
  const resourcesByKey = new Map(
    props.resources.flatMap((resource) => {
      const key = resourceTaskPushAttachmentKey(resource);
      return key ? [[key, resource] as const] : [];
    }),
  );
  /** 原始文件与图片都保留打开入口，权威资源返回后按字段身份接管。 */
  const pendingAttachmentsByKey = new Map(props.pendingAttachments.flatMap((attachment) => (attachment.taskPushAttachmentKey ? [[attachment.taskPushAttachmentKey, attachment] as const] : [])));
  const supplementalAttachments = props.layout.supplementalAttachments ?? [];
  return (
    <div className="session-task-push-layout">
      {props.layout.blocks.map((block) => (
        <section key={`${block.contextKind}:${block.taskId ?? 'current'}`} className="session-task-push-block">
          <header>
            <strong>
              {block.contextKind === 'current'
                ? block.taskTitle
                : `${block.contextKind === 'parent' ? (props.language === 'zh-CN' ? '父任务' : 'Parent task') : props.language === 'zh-CN' ? '关联任务' : 'Related task'}：${block.taskCode ?? block.taskId} · ${block.taskTitle}`}
            </strong>
          </header>
          {block.fields.map((field) => {
            const markdownResources = field.attachmentKeys.flatMap((key) => {
              const resource = resourcesByKey.get(key);
              return resource ? [resource] : [];
            });
            // 乐观消息尚未落库时使用本地图片；一旦权威资源到达就立即接管。历史
            // payload 会永久保留原始 localPath，但该路径在 Test 数据根、迁移或清理
            // 后不再受信，不能反过来遮住已经可用的耐久资源。
            const authoritativeImageKeys = new Set(field.attachmentKeys.filter((key) => resourcesByKey.has(key)));
            const resources = markdownResources;
            /** 缺少预览来源时仍按附件类型展示，图片不暴露自动文件名。 */
            const attachmentsByKey = new Map(block.attachments.map((attachment) => [attachment.key, attachment]));
            const pendingAttachments = field.attachmentKeys.flatMap((key) => {
              const attachment = pendingAttachmentsByKey.get(key);
              return attachment && !authoritativeImageKeys.has(key) ? [attachment] : [];
            });
            const missingAttachmentKeys = field.attachmentKeys.filter((key) => !resourcesByKey.has(key) && !pendingAttachmentsByKey.has(key));
            return (
              <section key={field.field} className="session-task-push-field">
                <strong>{field.field === 'note' && props.language === 'en-US' ? 'Notes:' : `${field.label}：`}</strong>
                {field.text ? (
                  <ConversationMarkdown
                    text={field.text}
                    streamId={`${props.streamIdPrefix}:${block.contextKind}:${block.taskId ?? 'current'}:${field.field}`}
                    phase="final"
                    language={props.language}
                    documentMode={field.field === 'note'}
                    showDocumentOutline={false}
                    resources={markdownResources}
                    onOpenResource={props.onOpenResource}
                    onLoadResourcePreview={props.onLoadResourcePreview}
                    onVisibleContentChange={props.onVisibleContentChange}
                  />
                ) : null}
                <ConversationResourceCards resources={resources} language={props.language} compact onOpenResource={props.onOpenResource} onLoadResourcePreview={props.onLoadResourcePreview} />
                <ConversationPendingAttachmentImages attachments={pendingAttachments} language={props.language} compact onVisibleContentChange={props.onVisibleContentChange} />
                <ConversationComposerAttachments attachments={pendingAttachments.filter((attachment) => !isPendingImageAttachment(attachment))} language={props.language} disabled={false} />
                {missingAttachmentKeys.map((key) => (
                  <span key={key} className="session-task-push-resource-placeholder">
                    {attachmentsByKey.get(key)?.kind === 'image'
                      ? props.language === 'zh-CN'
                        ? '图片预览不可用'
                        : 'Image preview unavailable'
                      : `${props.language === 'zh-CN' ? '附件' : 'Attachments'} · ${pendingResourceDisplayName(attachmentsByKey.get(key)?.name ?? key, props.language)}`}
                  </span>
                ))}
              </section>
            );
          })}
          {block.conversationHistory?.length || block.conversationPaths.length > 0 ? (
            <section className="session-task-push-field">
              <strong>{props.language === 'zh-CN' ? '历史会话' : 'Conversation history'}</strong>
              {block.conversationHistory?.map((conversation) => (
                <p key={conversation.id}>{conversation.title}</p>
              ))}
              {block.conversationPaths.map((path) => (
                <code key={path}>{path}</code>
              ))}
            </section>
          ) : null}
        </section>
      ))}
      {props.layout.supplementalInfo || supplementalAttachments.length > 0 ? (
        <section className="session-task-push-field">
          <strong>{props.language === 'zh-CN' ? '补充信息：' : 'Additional information:'}</strong>
          {props.layout.supplementalInfo ? (
            <ConversationMarkdown
              text={props.layout.supplementalInfo}
              streamId={`${props.streamIdPrefix}:supplemental`}
              phase="final"
              language={props.language}
              resources={supplementalAttachments.flatMap((attachment) => {
                const resource = resourcesByKey.get(attachment.key);
                return resource ? [resource] : [];
              })}
              onOpenResource={props.onOpenResource}
              onLoadResourcePreview={props.onLoadResourcePreview}
              onVisibleContentChange={props.onVisibleContentChange}
            />
          ) : null}
          <ConversationResourceCards
            resources={supplementalAttachments.flatMap((attachment) => {
              const resource = resourcesByKey.get(attachment.key);
              return resource ? [resource] : [];
            })}
            language={props.language}
            compact
            onOpenResource={props.onOpenResource}
            onLoadResourcePreview={props.onLoadResourcePreview}
          />
          <ConversationPendingAttachmentImages
            attachments={supplementalAttachments.flatMap((attachment) => {
              if (resourcesByKey.has(attachment.key)) return [];
              const pending = pendingAttachmentsByKey.get(attachment.key);
              return pending ? [pending] : [];
            })}
            language={props.language}
            compact
            onVisibleContentChange={props.onVisibleContentChange}
          />
          <ConversationComposerAttachments
            attachments={supplementalAttachments.flatMap((attachment) => {
              if (resourcesByKey.has(attachment.key)) return [];
              const pending = pendingAttachmentsByKey.get(attachment.key);
              return pending && !isPendingImageAttachment(pending) ? [pending] : [];
            })}
            language={props.language}
            disabled={false}
          />
          {supplementalAttachments
            .filter((attachment) => !resourcesByKey.has(attachment.key) && !pendingAttachmentsByKey.has(attachment.key))
            .map((attachment) => (
              <span key={attachment.key} className="session-task-push-resource-placeholder">
                {attachment.kind === 'image'
                  ? props.language === 'zh-CN'
                    ? '图片预览不可用'
                    : 'Image preview unavailable'
                  : `${props.language === 'zh-CN' ? '附件' : 'Attachments'} · ${pendingResourceDisplayName(attachment.name, props.language)}`}
              </span>
            ))}
        </section>
      ) : null}
    </div>
  );
}

/** 按实际交付阶段显示提示；历史加载不显示状态，内部入队不等同于用户需要等待。 */
function optimisticDeliveryStatus(item: NativeSessionItemBuffer, labels: (typeof copy)[SessionUiLanguage], waitingInQueue = false): string | null {
  // 接纳或终态已由权威记录确认，不再展示发送途中的提示。
  if (item.providerItemId || item.status === 'active' || item.status === 'completed' || item.status === 'resolved') return null;
  const delivery = primitiveText(item.payload.delivery);
  const pausedReason = primitiveText(item.payload.pausedReason);
  if (item.status === 'failed' || item.status === 'unconfirmed' || pausedReason === 'recovery_required' || pausedReason === 'recovered_unsent' || pausedReason === 'conflict_preparation_failed' || pausedReason === 'user_confirmation')
    return null;
  if (delivery === 'steer_now') {
    return item.status === 'paused' ? null : labels.steering;
  }
  if (item.status === 'paused') {
    if (pausedReason === 'conflict_preparing') return labels.conflictPreparing;
    if (pausedReason === 'transport_unavailable') return labels.waitingConnection;
    if (pausedReason === 'provider_archived') return labels.providerArchived;
    if (pausedReason === 'provider_stop_pending') return labels.providerStopPending;
    if (pausedReason === 'preflight_failed') {
      // 失败原因由同一消息下方的发送状态提示承载（含错误详情），底栏只说明消息尚未发出。
      return labels.preflightFailed;
    }
    return labels.deliveryPaused;
  }
  if (item.status !== 'queued') return null;
  return item.payload.queuedUntilHydrated === true ? null : waitingInQueue ? labels.queued : null;
}

function recoveredRequestAnswers(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) return {};
  const entries = Object.entries(value).flatMap(([questionId, rawAnswer]) => {
    if (!isRecord(rawAnswer) || !Array.isArray(rawAnswer.answers) || !rawAnswer.answers.every((answer) => typeof answer === 'string')) return [];
    return [[questionId, rawAnswer.answers as string[]] as const];
  });
  return Object.fromEntries(entries);
}

const RecoveredRequestUserInputItem = memo(function RecoveredRequestUserInputItem(props: { item: NativeSessionItemBuffer; language: SessionUiLanguage }) {
  const parsed = parseCanonicalRequestUserInputQuestions(props.item.payload);
  if (!parsed.ok) return null;
  const zh = props.language === 'zh-CN';
  const outcome = primitiveText(props.item.payload.outcome) ?? 'pending';
  const answers = recoveredRequestAnswers(props.item.payload.answers);
  const identity = `recovered-request-${props.item.itemId.replace(/[^A-Za-z0-9_-]/gu, '-')}`;
  const statusCopy =
    outcome === 'answered'
      ? zh
        ? '断线期间的询问与回答结果已恢复；此卡片只读。'
        : 'The question and answer were recovered from the disconnected session. This card is read-only.'
      : outcome === 'aborted'
        ? zh
          ? '该询问已在断线期间中止；此卡片只读。'
          : 'This question was aborted while disconnected. This card is read-only.'
        : outcome === 'resolved'
          ? zh
            ? '该询问已随轮次结束；此卡片只读。'
            : 'This question ended with the turn. This card is read-only.'
          : zh
            ? '断线恢复内容，当前没有可提交的实时请求通道。'
            : 'Recovered after disconnection. No live request channel is available for submission.';
  return (
    <section className="session-recovered-request" aria-labelledby={`${identity}-title`} aria-describedby={`${identity}-status`}>
      <header>
        <strong id={`${identity}-title`}>{zh ? '等待用户操作' : 'User input requested'}</strong>
        <span>{zh ? '断线恢复 · 只读' : 'Recovered · Read-only'}</span>
      </header>
      <p id={`${identity}-status`} className="session-recovered-request-status">
        {statusCopy}
      </p>
      <ol className="session-recovered-request-questions">
        {parsed.questions.map((question) => {
          const selectedAnswers = answers[question.id] ?? [];
          const optionLabels = new Set(question.options?.map((option) => option.label) ?? []);
          const customAnswers = selectedAnswers.filter((answer) => !optionLabels.has(answer));
          return (
            <li key={question.id}>
              <section aria-labelledby={`${identity}-${question.id}-header`}>
                <h3 id={`${identity}-${question.id}-header`}>{question.header}</h3>
                <p>{question.question}</p>
                {question.options ? (
                  <ul className="session-recovered-request-options" aria-label={zh ? '只读选项' : 'Read-only options'}>
                    {question.options.map((option) => {
                      const selected = selectedAnswers.includes(option.label);
                      return (
                        <li key={option.label} data-selected={selected || undefined}>
                          <span aria-hidden="true" />
                          <span>
                            <strong>{option.label}</strong>
                            {option.description ? <small>{option.description}</small> : null}
                          </span>
                          {selected ? <em>{zh ? '已选择' : 'Selected'}</em> : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {outcome === 'answered' && question.isSecret ? <p className="session-recovered-request-answer">{zh ? '已回答；敏感内容未写入会话历史。' : 'Answered; secret content was not persisted to conversation history.'}</p> : null}
                {outcome === 'answered' && !question.isSecret && (question.options === null || customAnswers.length > 0) ? (
                  <p className="session-recovered-request-answer">
                    <strong>{zh ? '恢复的回答：' : 'Recovered answer: '}</strong>
                    {(question.options === null ? selectedAnswers : customAnswers).join(zh ? '、' : ', ')}
                  </p>
                ) : null}
              </section>
            </li>
          );
        })}
      </ol>
    </section>
  );
});

export const ThreadItemView = memo(function ThreadItemView(props: ThreadItemViewProps) {
  const labels = copy[props.language];
  const [expanded, setExpanded] = useReadingState(`user-message:${props.item.key}`, false);
  const [messageExpanded, setMessageExpanded] = useReadingState(`message-width:${props.item.key}`, false);
  const [feedback, setFeedback] = useState<'good' | 'bad' | null>(null);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [editError, setEditError] = useState<unknown>(null);
  const [queuedAction, setQueuedAction] = useState<'steer' | 'delete' | null>(null);
  const [queuedActionError, setQueuedActionError] = useState<unknown>(null);
  const [submittingEdit, setSubmittingEdit] = useState(false);
  const [retryingExpert, setRetryingExpert] = useState(false);
  /** 当前 Markdown 渲染组件报告的正文就绪状态。 */
  const [markdownSettled, setMarkdownSettled] = useState(false);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const articleRef = useRef<HTMLElement | null>(null);
  const role = itemRole(props.item);
  const recoveredRequestUserInput = role === 'request' && normalizeType(props.item.type) === 'requestuserinput' && props.item.payload.recovery === 'content_only';
  /** 显式显示正文优先，内部任务布局仍保留在发送快照中供模型使用。 */
  const hasDisplayText = typeof props.item.payload.displayText === 'string' && Boolean(props.item.payload.displayText.trim());
  /** Provider 回显和历史快照均携带同一份任务显示正文。 */
  const persistedTaskPushLayout = role === 'user' ? taskPushMessageLayout(props.item.payload.taskPushLayout) : null;
  const taskPushLayout = hasDisplayText || persistedTaskPushLayout?.displayText?.trim() ? null : persistedTaskPushLayout;
  /** 持久批注自带截图身份，统一交给专属预览，普通附件继续原有流程。 */
  const browserComments = role === 'user' && Array.isArray(props.item.payload.browserComments) ? (props.item.payload.browserComments as ZeusBrowserComment[]) : [];
  /** 防止同一批注截图又出现一张无法读取的普通附件卡。 */
  const browserScreenshotNames = new Set(browserComments.flatMap((comment) => (comment.screenshotPath ? [comment.screenshotPath.split('/').pop()] : [])));
  const pendingAttachments = role === 'user' ? nativeConversationAttachments(props.item.payload.attachments).filter((attachment) => !browserScreenshotNames.has(attachment.name)) : [];
  const conversationContext = role === 'user' ? conversationContextDraft(props.item.payload.conversationContext) : null;
  /** 权威资源按附件接管，不能因一份附件已返回而隐藏其他图片。 */
  const pendingImageAttachments = !taskPushLayout
    ? pendingAttachments.filter(
        (attachment) =>
          isPendingImageAttachment(attachment) &&
          !props.item.resources.some(
            (resource) =>
              resource.kind === 'attachment' &&
              resource.presentation === 'card' &&
              ((attachment.taskPushAttachmentKey && resource.taskPushAttachmentKey === attachment.taskPushAttachmentKey) || resource.attachmentRef === attachment.uploadRef || resource.displayName === attachment.name),
          ),
      )
    : [];
  /** 文本与普通文件也需要补载权威资源，不能只为图片恢复可点击入口。 */
  const needsAuthoritativeAttachmentResources =
    role === 'user' &&
    !props.item.optimistic &&
    (Array.isArray(props.item.payload.attachments) ? props.item.payload.attachments : []).some(
      (attachment) =>
        isRecord(attachment) &&
        !browserScreenshotNames.has(primitiveText(attachment.name) ?? undefined) &&
        !props.item.resources.some(
          (resource) =>
            resource.kind === 'attachment' &&
            ((attachment.taskPushAttachmentKey && resource.taskPushAttachmentKey === attachment.taskPushAttachmentKey) || resource.attachmentRef === attachment.uploadRef || resource.displayName === attachment.name),
        ),
    );
  const showUserMessageAttachmentGroup = role === 'user' && !taskPushLayout;
  const taskPushAttachmentKeys = new Set([...(taskPushLayout?.blocks.flatMap((block) => block.attachments.map((attachment) => attachment.key)) ?? []), ...(taskPushLayout?.supplementalAttachments ?? []).map((attachment) => attachment.key)]);
  const itemResources = taskPushLayout
    ? props.item.resources.filter((resource) => {
        const key = resourceTaskPushAttachmentKey(resource);
        return !key || !taskPushAttachmentKeys.has(key);
      })
    : props.item.resources.filter((resource) => !browserScreenshotNames.has(resource.displayName));
  const unplacedResources = isAssistantDeliverableItem(props.item) ? itemResources.filter((resource) => resource.delivery === 'assistant') : itemResources;
  /** 子智能体输入保留发送方，原文不可读时展示本地化说明。 */
  const subagentInput = role === 'user' && isRecord(props.item.payload.subagentInput) ? props.item.payload.subagentInput : null;
  const itemText = transcriptItemText(props.item, props.language);
  const commentary = role === 'commentary';
  const naturalLanguageStream = role === 'assistant' || commentary;
  // 重进会话时，Snapshot V2 给出的活动项预览在当前水位已经完整，必须首屏直出；
  // 实时事件接管后 reducer 会清掉标记，后续文本仍按 streaming 平滑更新。
  const markdownPhase = props.item.payload.v2SnapshotContentComplete === true ? 'final' : conversationMarkdownPhaseForStatus(props.item.status);
  const streamActive = naturalLanguageStream && markdownPhase === 'streaming';
  const contextOnlyPlaceholder = role === 'user' && conversationContext ? isConversationContextPlaceholder(itemText) : false;
  const longUserMessage = role === 'user' && !taskPushLayout && !contextOnlyPlaceholder && itemText.length > 640;
  const visibleText = contextOnlyPlaceholder ? '' : longUserMessage && !expanded ? `${itemText.slice(0, 620).trimEnd()}…` : itemText;
  const structuredUserTokens = role === 'user' && !taskPushLayout && !contextOnlyPlaceholder ? structuredMessageTokens(itemText) : [];
  const expertActor = role === 'assistant' ? digitalEmployeeActor(props.item.payload.actor) : null;
  const expertExecutionId = typeof props.item.payload.expertExecutionId === 'string' ? props.item.payload.expertExecutionId : null;
  const expertFailed = Boolean(expertActor && expertExecutionId && props.item.payload.expertStatus === 'failed');
  const label = subagentInput
    ? subagentInput.fromParent === true
      ? props.language === 'zh-CN'
        ? '来自主智能体'
        : 'From parent agent'
      : `${props.language === 'zh-CN' ? '来自智能体' : 'From agent'} ${typeof subagentInput.sender === 'string' ? subagentInput.sender : ''}`
    : expertActor
      ? [expertActor.name, expertActor.role].filter(Boolean).join(' · ')
      : (providerRoleLabel(props.item, role, props.assistantLabel) ?? roleLabel(role, labels));
  const command = normalizeType(props.item.type) === 'commandexecution' || normalizeType(props.item.type) === 'command';
  const mcpApp = normalizeType(props.item.type) === 'pluginmcpapp';
  /** 规则正文复用阶段正文样式，读屏名称保留其输入来源。 */
  const accessibleLabel = command
    ? props.language === 'zh-CN'
      ? '命令执行'
      : 'Command execution'
    : normalizeType(props.item.type) === 'contextupdate'
      ? props.language === 'zh-CN'
        ? 'AGENTS.md 规则更新'
        : 'AGENTS.md instruction update'
      : label;
  const showVisibleRoleLabel = Boolean(subagentInput || expertActor) || (role !== 'user' && role !== 'assistant' && role !== 'commentary' && role !== 'error');
  // 任务首发消息已经是工作面的稳定内容，内部创建进度只在底部统一呈现。
  const optimisticStatus = props.item.optimistic && !taskPushLayout ? optimisticDeliveryStatus(props.item, labels, props.waitingInQueue) : null;
  /** 排队操作沿用父级传入的权限，不从外观或本地状态推断可发送性。 */
  const showQueuedActions = Boolean(props.waitingInQueue && props.queuedSubmissionId && (props.onSteerQueuedSubmission || props.onDeleteQueuedSubmission));
  /** 状态与操作共同决定底栏；已确认未发送可只有操作，未知送达可只有状态。 */
  const showQueuedFooter = role === 'user' && Boolean(props.waitingInQueue && (optimisticStatus || showQueuedActions));
  const showMeta = !command && !recoveredRequestUserInput && (showVisibleRoleLabel || (!showQueuedFooter && Boolean(optimisticStatus)));
  const timestampSource = role === 'user' ? props.item.messageCreatedAt : props.item.updatedAt;
  const messageTimestamp = formatMessageTimestamp(timestampSource, props.language);
  const canEdit = role === 'user' && props.isLatestUser && Boolean(props.onEdit) && !props.item.optimistic;
  const showRoleActions = role === 'user' || (role === 'assistant' && Boolean(props.showAssistantActions ?? props.isLatest));
  const remoteDeviceInput = role === 'user' && props.item.payload.inputOrigin === 'remote_device';
  const hasActions = !editing && showRoleActions && (Boolean(visibleText) || longUserMessage || Boolean(messageTimestamp) || canEdit);

  useEffect(() => {
    if (!editing) return;
    const textarea = editTextareaRef.current;
    if (!textarea) return;
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [editing]);

  useEffect(() => {
    if (!needsAuthoritativeAttachmentResources || !props.onLoadResources) return;
    void Promise.resolve(props.onLoadResources(props.item.turnId)).catch(() => undefined);
  }, [needsAuthoritativeAttachmentResources, props.item.turnId, props.onLoadResources]);

  async function submitEditedMessage(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!props.onEdit || !editDraft.trim() || submittingEdit) return;
    setEditError(null);
    setSubmittingEdit(true);
    try {
      await props.onEdit(props.item, editDraft);
      setEditing(false);
    } catch (error) {
      setEditError(error);
    } finally {
      setSubmittingEdit(false);
    }
  }

  function cancelEditing(): void {
    setEditing(false);
    setEditError(null);
    setEditDraft('');
  }

  function handleEditKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelEditing();
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  async function runQueuedAction(action: 'steer' | 'delete', operation: (() => void | Promise<void>) | undefined): Promise<void> {
    if (!operation || queuedAction) return;
    setQueuedActionError(null);
    setQueuedAction(action);
    try {
      await operation();
    } catch (error) {
      setQueuedActionError(error);
    } finally {
      setQueuedAction(null);
    }
  }

  /** 消息正文只组装一次，轮次指标与消息操作统一放在正文底栏。 */
  const messageBody = (
    <>
      {showMeta ? (
        <header className="session-thread-item-meta">
          {showVisibleRoleLabel ? <strong className={expertActor ? 'session-expert-actor-label' : undefined}>{label}</strong> : null}
          {optimisticStatus ? (
            <span className="session-item-state" role="status" aria-live="polite" aria-atomic="true">
              {optimisticStatus}
            </span>
          ) : null}
        </header>
      ) : null}
      {/* 结构化问答已按题展示附件，提交中也不重复绘制普通消息附件区。 */}
      {showUserMessageAttachmentGroup && !props.questionAnswer ? (
        <div className="session-user-message-attachments">
          <ItemAttachments item={props.item} language={props.language} hideImages={pendingImageAttachments.length > 0} excludedNames={browserScreenshotNames} onLoadResources={props.onLoadResources} />
          <ConversationPendingAttachmentImages attachments={pendingImageAttachments} language={props.language} onVisibleContentChange={props.onVisibleContentChange} />
          <ConversationResourceCards resources={unplacedResources} language={props.language} onOpenResource={props.onOpenResource} onLoadResourcePreview={props.onLoadResourcePreview} />
          <ItemImages item={props.item} label={labels.conversationImage} />
        </div>
      ) : null}
      {browserComments.length > 0 ? <BrowserCommentPreview comments={browserComments} zh={props.language === 'zh-CN'} /> : null}
      {editing ? (
        <Form className="session-user-message-editor" onSubmit={(event) => submitEditedMessage(event)}>
          <label className="session-sr-only" htmlFor={`session-edit-${props.item.itemId}`}>
            {labels.editInput}
          </label>
          <textarea
            id={`session-edit-${props.item.itemId}`}
            ref={editTextareaRef}
            aria-keyshortcuts="Meta+Enter Control+Enter Escape"
            value={editDraft}
            disabled={submittingEdit}
            onChange={(event) => setEditDraft(event.currentTarget.value)}
            onKeyDown={handleEditKeyDown}
          />
          {editError ? (
            <span role="alert">
              <VisibleApplicationError error={editError} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
            </span>
          ) : null}
          <footer>
            <span />
            <Button unstyled type="button" onClick={cancelEditing} disabled={submittingEdit}>
              {labels.cancelEdit}
            </Button>
            <Button unstyled type="submit" className="session-user-message-editor-submit" disabled={!editDraft.trim() || submittingEdit}>
              {labels.sendEdit}
            </Button>
          </footer>
        </Form>
      ) : props.questionAnswer ? (
        <AnsweredRequestHistory request={props.questionAnswer} language={props.language} />
      ) : recoveredRequestUserInput ? (
        <RecoveredRequestUserInputItem item={props.item} language={props.language} />
      ) : role === 'error' ? (
        <VisibleApplicationError error={visibleThreadItemError(props.item)} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
      ) : role === 'image' ? (
        <GeneratedImageItem
          item={props.item}
          language={props.language}
          motionActive={props.motionActive}
          onOpenResource={props.onOpenResource}
          onLoadResourcePreview={props.onLoadResourcePreview}
          onVisibleContentChange={props.onVisibleContentChange}
        />
      ) : mcpApp ? (
        <McpAppFrame value={props.item.payload.app} context={props.item.payload} language={props.language} onCallTool={props.onCallMcpAppTool} />
      ) : command ? (
        <CommandExecutionItem item={props.item} language={props.language} />
      ) : normalizeType(props.item.type) === 'reasoning' && isAntigravityReasoningText(props.item.payload) ? (
        <div className="session-commentary-flow session-reasoning-original">{props.item.text}</div>
      ) : commentary && (visibleText || (streamActive && itemText)) ? (
        <div className="session-commentary-flow" data-streaming={streamActive || undefined}>
          <ConversationMarkdown
            text={visibleText}
            streamId={`thread-item:${props.item.key}`}
            phase={markdownPhase}
            animateArrival={props.animateEntrance}
            language={props.language}
            resources={props.item.resources}
            resourceEntryId={props.item.transcript?.placement.entryId}
            onOpenResource={props.onOpenResource}
            onLoadResourcePreview={props.onLoadResourcePreview}
            onVisibleContentChange={props.onVisibleContentChange}
            onRenderSettledChange={setMarkdownSettled}
          />
        </div>
      ) : role === 'user' && taskPushLayout ? (
        <TaskPushMessageContent
          layout={taskPushLayout}
          streamIdPrefix={`task-push:${props.item.key}`}
          resources={props.item.resources}
          pendingAttachments={pendingAttachments}
          language={props.language}
          onOpenResource={props.onOpenResource}
          onLoadResourcePreview={props.onLoadResourcePreview}
          onVisibleContentChange={props.onVisibleContentChange}
        />
      ) : role === 'user' && visibleText ? (
        <div className="session-user-message-content">
          <AnimatedSize changeKey={expanded}>
            <ConversationMarkdown
              text={visibleText}
              streamId={`thread-item:${props.item.key}`}
              phase="final"
              language={props.language}
              resources={props.item.resources}
              structuredTokens={structuredUserTokens}
              onOpenResource={props.onOpenResource}
              onLoadResourcePreview={props.onLoadResourcePreview}
              onVisibleContentChange={props.onVisibleContentChange}
            />
          </AnimatedSize>
          {longUserMessage ? (
            <Button unstyled type="button" className="session-user-message-disclosure" aria-expanded={expanded} onClick={() => setExpanded((current) => !current)}>
              {expanded ? labels.collapse : labels.expand}
            </Button>
          ) : null}
        </div>
      ) : role === 'notice' && visibleText ? (
        <div className="session-service-tier-notice" role="status">
          <ConversationMarkdown
            text={visibleText}
            streamId={`thread-item:${props.item.key}`}
            phase="final"
            language={props.language}
            resources={props.item.resources}
            onOpenResource={props.onOpenResource}
            onLoadResourcePreview={props.onLoadResourcePreview}
            onVisibleContentChange={props.onVisibleContentChange}
          />
        </div>
      ) : naturalLanguageStream && (visibleText || (streamActive && itemText)) ? (
        <ConversationMarkdown
          text={visibleText}
          streamId={`thread-item:${props.item.key}`}
          phase={markdownPhase}
          showMedia={role === 'assistant'}
          animateArrival={props.animateEntrance}
          language={props.language}
          resources={props.item.resources}
          resourceEntryId={props.item.transcript?.placement.entryId}
          onOpenResource={props.onOpenResource}
          onLoadResourcePreview={props.onLoadResourcePreview}
          onVisibleContentChange={props.onVisibleContentChange}
          onRenderSettledChange={setMarkdownSettled}
        />
      ) : null}
      {!command && !mcpApp && !recoveredRequestUserInput ? <TypedItemFacts item={props.item} role={role} language={props.language} /> : null}
      {role !== 'error' && conversationContext ? <UserConversationContextSummary draft={conversationContext} language={props.language} /> : null}
      {role !== 'error' && !showUserMessageAttachmentGroup && !taskPushLayout ? (
        <ItemAttachments item={props.item} language={props.language} hideImages={pendingImageAttachments.length > 0} excludedNames={browserScreenshotNames} onLoadResources={props.onLoadResources} />
      ) : null}
      {role !== 'error' && !showUserMessageAttachmentGroup ? <ConversationPendingAttachmentImages attachments={pendingImageAttachments} language={props.language} onVisibleContentChange={props.onVisibleContentChange} /> : null}
      {role !== 'error' && !showUserMessageAttachmentGroup && role !== 'image' ? (
        <ConversationResourceCards
          resources={unplacedResources}
          language={props.language}
          showVideos={role === 'assistant' && markdownPhase === 'final'}
          onOpenResource={props.onOpenResource}
          onLoadResourcePreview={props.onLoadResourcePreview}
        />
      ) : null}
      {role !== 'error' && !showUserMessageAttachmentGroup && !taskPushLayout ? <ItemImages item={props.item} label={labels.conversationImage} /> : null}
      {remoteDeviceInput ? (
        <span className="session-message-remote-origin" aria-label={labels.remoteDevice} data-icon-tooltip={labels.remoteDevice}>
          <MessageRemoteDeviceIcon />
        </span>
      ) : null}
      {expertFailed && props.onRetryExpertExecution ? (
        <Button
          unstyled
          type="button"
          className="session-expert-retry"
          disabled={retryingExpert}
          onClick={() => {
            setRetryingExpert(true);
            setQueuedActionError(null);
            return Promise.resolve(props.onRetryExpertExecution?.(expertExecutionId!))
              .catch(setQueuedActionError)
              .finally(() => setRetryingExpert(false));
          }}
        >
          {retryingExpert ? labels.retryingExpert : labels.retryExpert}
        </Button>
      ) : null}
    </>
  );

  /** 原有操作在排队时复用到同一底栏，保留显隐规则；原文不可读时不提供复制。 */
  const messageActions = hasActions ? (
    <footer className="session-thread-item-actions" data-message-actions={role}>
      {role === 'user' && messageTimestamp && timestampSource ? <MessageTimestamp dateTime={timestampSource} value={messageTimestamp} /> : null}
      {visibleText && subagentInput?.contentState !== 'unavailable' ? <CopyIconButton label={labels.copy} copiedLabel={labels.copied} text={itemText} /> : null}
      {role === 'assistant' ? (
        <>
          <MessageIconButton
            label={feedback === 'good' ? (props.language === 'zh-CN' ? '取消好评' : 'Remove positive feedback') : labels.good}
            pressed={feedback === 'good'}
            onClick={() => setFeedback((current) => (current === 'good' ? null : 'good'))}
          >
            <MessageThumbIcon direction="up" selected={feedback === 'good'} />
          </MessageIconButton>
          <MessageIconButton
            label={feedback === 'bad' ? (props.language === 'zh-CN' ? '取消差评' : 'Remove negative feedback') : labels.bad}
            pressed={feedback === 'bad'}
            onClick={() => setFeedback((current) => (current === 'bad' ? null : 'bad'))}
          >
            <MessageThumbIcon direction="down" selected={feedback === 'bad'} />
          </MessageIconButton>
          <MessageIconButton label={messageExpanded ? labels.collapseMessage : labels.expandMessage} expanded={messageExpanded} onClick={() => setMessageExpanded((current) => !current)}>
            <MessageExpandIcon collapsed={messageExpanded} />
          </MessageIconButton>
          {messageTimestamp && timestampSource ? <MessageTimestamp dateTime={timestampSource} value={messageTimestamp} /> : null}
        </>
      ) : null}
      {canEdit ? (
        <MessageIconButton
          label={labels.edit}
          onClick={() => {
            setEditDraft(itemText);
            setEditError(null);
            setEditing(true);
          }}
        >
          <MessageEditIcon />
        </MessageIconButton>
      ) : null}
    </footer>
  ) : null;

  return (
    <article
      ref={articleRef}
      className={`session-thread-item session-thread-item-${role}${props.isLatest ? ' is-latest' : ''}${props.animateEntrance ? ' is-entering' : ''}${messageExpanded ? ' is-message-expanded' : ''}${hasActions ? ' has-message-actions' : ''}${showQueuedFooter ? ' has-queued-footer' : ''}${editing ? ' is-editing' : ''}`}
      data-item-status={props.item.status}
      data-item-phase={props.item.phase}
      data-item-type={props.item.type}
      data-transcript-item-key={props.item.transcript?.placement.entryId ?? props.item.key}
      data-question-answer={Boolean(props.questionAnswer) || undefined}
      data-queued-submission={props.queuedSubmissionId || undefined}
      data-motion-active={props.motionActive || undefined}
      data-motion-block="markdown"
      aria-label={accessibleLabel}
    >
      {showQueuedFooter || (role === 'user' && hasActions) ? <div className="session-user-message-bubble">{messageBody}</div> : messageBody}
      {showQueuedFooter ? (
        <div className="session-queued-thread-footer">
          {optimisticStatus ? (
            <span className="session-item-state" role="status" aria-live="polite" aria-atomic="true">
              <Clock aria-hidden="true" weight="regular" />
              <span>{optimisticStatus}</span>
            </span>
          ) : null}
          {messageActions}
          {showQueuedActions ? (
            <div className="session-queued-thread-actions" role="group" aria-label={labels.queuedActions} aria-busy={queuedAction !== null}>
              {props.onSteerQueuedSubmission ? (
                <Button
                  unstyled
                  type="button"
                  className="session-queued-thread-steer"
                  aria-disabled={Boolean(queuedAction || props.queuedSteerDisabledReason)}
                  aria-label={`${labels.steerQueued}: ${props.queuedSteerDisabledReason ?? labels.steerQueuedHelp}`}
                  data-icon-tooltip={props.queuedSteerDisabledReason ?? labels.steerQueuedHelp}
                  onClick={() => {
                    if (queuedAction || props.queuedSteerDisabledReason) return;
                    return runQueuedAction('steer', () => props.onSteerQueuedSubmission?.(props.queuedSubmissionId!));
                  }}
                >
                  <ArrowBendUpRight aria-hidden="true" weight="bold" />
                  {queuedAction === 'steer' ? labels.steeringQueued : labels.steerQueued}
                </Button>
              ) : null}
              {props.onDeleteQueuedSubmission ? (
                <Button
                  unstyled
                  type="button"
                  className="session-queued-thread-delete"
                  disabled={queuedAction !== null}
                  aria-label={props.language === 'zh-CN' ? '删除排队消息' : 'Delete queued message'}
                  onClick={() => runQueuedAction('delete', () => props.onDeleteQueuedSubmission?.(props.queuedSubmissionId!))}
                >
                  <Trash aria-hidden="true" weight="regular" />
                  {queuedAction === 'delete' ? labels.deletingQueued : labels.deleteQueued}
                </Button>
              ) : null}
            </div>
          ) : null}
          {queuedActionError ? (
            <span role="alert">
              <VisibleApplicationError error={queuedActionError} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
            </span>
          ) : null}
        </div>
      ) : null}
      <ResponseSelectionActions
        articleRef={articleRef}
        itemId={props.item.itemId}
        enabled={role === 'assistant' && props.item.status === 'completed' && markdownSettled && Boolean(visibleText) && Boolean(props.onAddResponseAnnotation || props.onAskInSidebar)}
        language={props.language}
        annotations={props.responseAnnotations ?? []}
        onAskInSidebar={props.onAskInSidebar}
        onAddAnnotation={props.onAddResponseAnnotation}
        onUpdateAnnotation={props.onUpdateResponseAnnotation}
        onRemoveAnnotation={props.onRemoveResponseAnnotation}
      />
      {!showQueuedFooter ? (
        role === 'assistant' && hasActions ? (
          <div className="session-assistant-message-footer">
            {messageActions}
            {props.turnUsage && messageTimestamp && timestampSource ? <MessageTurnUsage language={props.language} usage={props.turnUsage} /> : null}
          </div>
        ) : (
          messageActions
        )
      ) : null}
    </article>
  );
});

export function itemRole(item: NativeSessionItemBuffer): ThreadItemRole {
  const type = normalizeType(item.type);
  if (type === 'servicetiernotice' || (type === 'systemmessage' && item.payload.kind === 'service_tier_downgrade')) return 'notice';
  if (isAssistantDeliverableItem(item)) {
    const deliverables = item.resources.filter((resource) => resource.delivery === 'assistant');
    return deliverables.length > 0 && deliverables.every(isImageResource) ? 'image' : 'assistant';
  }
  if (type === 'usermessage' || type === 'user') return 'user';
  if (type === 'agentmessage' || type === 'assistantmessage' || type === 'assistant' || type === 'message') return 'assistant';
  if (type === 'reasoning' || type === 'plan' || type === 'commentary' || type === 'analysis' || type === 'contextupdate') return 'commentary';
  if (type === 'filechange' || type === 'file') return 'file';
  if (type === 'imagegeneration') return item.status === 'failed' ? 'error' : 'image';
  if (['commandexecution', 'command', 'mcptoolcall', 'dynamictoolcall', 'websearch', 'imageview', 'toolcall', 'tool', 'providerevent', 'hookprompt', 'sleep', 'enteredreviewmode', 'exitedreviewmode'].includes(type)) return 'tool';
  if (type.includes('request') || type.includes('approval')) return 'request';
  if (type === 'error' || type.endsWith('error') || item.status === 'failed') return 'error';
  return 'unknown';
}

/** 发送后的用户消息从展示文本恢复结构化标签，普通文本不受影响。 */
function structuredMessageTokens(text: string): StructuredMessageToken[] {
  const tokens: StructuredMessageToken[] = [];
  const seen = new Set<string>();
  const computerLabel = '/Computer Use';
  const searchableText = text.includes(computerLabel) ? text.replaceAll(computerLabel, ' ') : text;
  if (text.includes(computerLabel)) {
    tokens.push({ label: computerLabel, kind: 'computer' });
    seen.add(computerLabel);
  }
  const pattern = /(^|\s)([/@][^\s]+)/gu;
  for (const match of searchableText.matchAll(pattern)) {
    const label = match[2]?.trim();
    if (!label || seen.has(label)) continue;
    // 文件路径保留为普通正文，不能套用技能标签的高亮和禁止换行样式。
    // ponytail: 历史标签仍由文本推断，单段路径有歧义时需保存引用位置。
    if (label.startsWith('/') && /[/\\.]/u.test(label.slice(1))) continue;
    seen.add(label);
    tokens.push({
      label,
      kind: label === '/Computer Use' ? 'computer' : label.startsWith('@') ? 'expert' : 'skill',
    });
  }
  return tokens;
}

/** 行内摘要和详情共用同一份错误，旧条目沿用自身记录的时间。 */
export function visibleThreadItemError(item: NativeSessionItemBuffer): unknown {
  /** 已投影的错误带发生时间，旧错误沿用进入时间线的时间。 */
  const occurredAt = item.timelineAt ?? item.updatedAt;
  /** 消息投递和运行失败都能附带结构化诊断。 */
  const nested = [item.payload.deliveryError, item.payload.error].find((value) => typeof value === 'string' || isRecord(value));
  if (isRecord(nested)) return { ...nested, occurredAt: nested.occurredAt ?? occurredAt };
  /** 具体原因优先于条目的展示标题。 */
  const code = primitiveText(item.payload.code ?? item.payload.errorCode);
  /** 旧错误可能只有一段文字，仍沿用该文字作为诊断。 */
  const message = primitiveText(nested) ?? primitiveText(item.payload.message) ?? item.text.trim();
  return { code, message, occurredAt, cause: item.payload.cause };
}

export function transcriptItemText(item: NativeSessionItemBuffer, language: SessionUiLanguage = 'zh-CN'): string {
  /** 不可读输入仍是一条真实消息，不能因缺少正文被时间线过滤。 */
  const input = isRecord(item.payload.subagentInput) ? item.payload.subagentInput : null;
  if (input?.contentState === 'unavailable') {
    return language === 'zh-CN'
      ? input.fromParent === true
        ? '主智能体已发送指令，原文暂不可读取'
        : '智能体已发送消息，原文暂不可读取'
      : input.fromParent === true
        ? 'The parent agent sent instructions; the original text is currently unavailable.'
        : 'The agent sent a message; the original text is currently unavailable.';
  }
  if (typeof item.payload.displayText === 'string' && item.payload.displayText.trim()) return item.payload.displayText;
  const historicalContent = isRecord(item.payload.content) ? item.payload.content : null;
  if (typeof historicalContent?.displayText === 'string' && historicalContent.displayText.trim()) return historicalContent.displayText;
  /** 结构化任务回显可能不含顶层 displayText，沿用任务快照中的用户原文。 */
  const taskLayout = taskPushMessageLayout(item.payload.taskPushLayout ?? historicalContent?.taskPushLayout);
  if (typeof taskLayout?.displayText === 'string' && taskLayout.displayText.trim()) return taskLayout.displayText;
  if (normalizeType(item.type) === 'reasoning') {
    if (isAntigravityReasoningText(item.payload)) return item.text;
    if (item.text.trim()) return item.text;
    return transcriptTextFragments(item.payload.summary).join('\n\n');
  }
  if (item.text.trim()) return item.text;
  if (itemRole(item) !== 'commentary') return item.text;
  return transcriptTextFragments([item.payload.summary, item.payload.content]).join('\n\n');
}

type AdaptiveFlushMode = 'semantic' | 'chunk' | 'catch_up' | 'idle' | 'max_wait';

export function useAdaptiveTranscriptText(text: string, enabled: boolean): { text: string; revision: number } {
  const [visible, setVisible] = useState(() => ({ text, revision: 0 }));
  const visibleTextRef = useRef(text);
  const targetTextRef = useRef(text);
  const previousTargetTextRef = useRef(text);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const structuredIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearShortTimers(): void {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    if (maxTimerRef.current) clearTimeout(maxTimerRef.current);
    idleTimerRef.current = null;
    maxTimerRef.current = null;
  }

  function clearTimers(): void {
    clearShortTimers();
    if (structuredIdleTimerRef.current) clearTimeout(structuredIdleTimerRef.current);
    structuredIdleTimerRef.current = null;
  }

  function commitVisibleText(next: string): void {
    if (next === visibleTextRef.current) return;
    clearShortTimers();
    if (next === targetTextRef.current && structuredIdleTimerRef.current) {
      clearTimeout(structuredIdleTimerRef.current);
      structuredIdleTimerRef.current = null;
    }
    visibleTextRef.current = next;
    setVisible((current) => ({ text: next, revision: current.revision + 1 }));
  }

  function commitTarget(mode: AdaptiveFlushMode): boolean {
    const target = targetTextRef.current;
    const current = visibleTextRef.current;
    if (!target.startsWith(current)) {
      commitVisibleText(target);
      return true;
    }
    const safeEnd = structuredTailStart(target, current.length) ?? target.length;
    if (safeEnd <= current.length) return false;
    const safePending = target.slice(current.length, safeEnd);
    const commitLength = adaptiveCommitLength(safePending, mode);
    if (commitLength <= 0) return false;
    commitVisibleText(target.slice(0, current.length + commitLength));
    return true;
  }

  useEffect(() => {
    const previousTarget = previousTargetTextRef.current;
    previousTargetTextRef.current = text;
    targetTextRef.current = text;
    if (structuredIdleTimerRef.current) {
      clearTimeout(structuredIdleTimerRef.current);
      structuredIdleTimerRef.current = null;
    }
    const prefixCompatible = text.startsWith(visibleTextRef.current);
    if (!enabled || !prefixCompatible) {
      clearTimers();
      commitVisibleText(text);
      return;
    }
    if (text === visibleTextRef.current) {
      clearTimers();
      return;
    }
    const addedCharacters = text.startsWith(previousTarget) ? text.length - previousTarget.length : text.length - visibleTextRef.current.length;
    commitTarget('semantic');
    if (text === visibleTextRef.current) return;
    if (addedCharacters >= STREAM_IMMEDIATE_CHUNK_CHARACTERS) commitTarget('chunk');
    if (text === visibleTextRef.current) return;
    const pendingText = text.slice(visibleTextRef.current.length);
    if (pendingText.length >= STREAM_CATCH_UP_CHARACTERS) commitTarget('catch_up');
    if (text === visibleTextRef.current) return;
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = setTimeout(() => {
      idleTimerRef.current = null;
      commitTarget('idle');
    }, STREAM_IDLE_FLUSH_MS);
    maxTimerRef.current ??= setTimeout(() => {
      maxTimerRef.current = null;
      commitTarget('max_wait');
    }, STREAM_MAX_FLUSH_MS);
    if (structuredTailStart(text, visibleTextRef.current.length) !== null) {
      structuredIdleTimerRef.current = setTimeout(() => {
        structuredIdleTimerRef.current = null;
        commitVisibleText(targetTextRef.current);
      }, STREAM_STRUCTURED_IDLE_FLUSH_MS);
    }
  }, [enabled, text]);

  useEffect(() => () => clearTimers(), []);

  return visible;
}

function adaptiveCommitLength(value: string, mode: AdaptiveFlushMode): number {
  if (!value) return 0;
  if (mode === 'chunk') return value.length;
  const semanticBoundary = lastSemanticFlushBoundary(value);
  if (semanticBoundary > 0) return semanticBoundary;
  if (mode === 'semantic') return 0;
  // 最长等待必须刷出不足一个批次的尾字，避免短句在 Provider 停顿时一直不可见。
  if (mode === 'max_wait') return value.length;
  if (mode === 'idle' && value.length < STREAM_MIN_BATCH_CHARACTERS) return 0;
  if (mode === 'idle') return value.length;
  if (mode === 'catch_up' && value.length < STREAM_CATCH_UP_CHARACTERS) return 0;
  return readableBatchBoundary(value);
}

function lastSemanticFlushBoundary(value: string): number {
  const matches = value.matchAll(/(?:\n|[。！？；!?;](?:\s|$)|\.(?:\s|$))/gu);
  let boundary = 0;
  for (const match of matches) boundary = (match.index ?? 0) + match[0].length;
  return boundary;
}

function readableBatchBoundary(value: string): number {
  for (let index = value.length - 1; index >= STREAM_MIN_BATCH_CHARACTERS; index -= 1) {
    if (/\s/u.test(value[index] ?? '')) return index + 1;
  }
  return value.length;
}

function structuredTailStart(value: string, visibleLength: number): number | null {
  const lineStart = Math.max(visibleLength, value.lastIndexOf('\n') + 1);
  const tail = value.slice(lineStart);
  const candidates: number[] = [];
  const markdownLinkTarget = tail.lastIndexOf('](');
  if (markdownLinkTarget >= 0 && tail.indexOf(')', markdownLinkTarget + 2) < 0) {
    const labelStart = tail.lastIndexOf('[', markdownLinkTarget);
    candidates.push(lineStart + (labelStart >= 0 ? labelStart : markdownLinkTarget));
  }
  const bracketStart = tail.lastIndexOf('[');
  if (bracketStart > tail.lastIndexOf(']')) candidates.push(lineStart + Math.max(0, bracketStart - (tail[bracketStart - 1] === '!' ? 1 : 0)));
  const inlineCodeTicks = [...tail.matchAll(/(?<!`)`(?!`)/gu)];
  if (inlineCodeTicks.length % 2 === 1) candidates.push(lineStart + (inlineCodeTicks.at(-1)?.index ?? 0));
  const pathMatch = tail.match(/(?:^|[\s[(<{])((?:file:\/\/|https?:\/\/|~\/|\.{1,2}\/|\/(?:[^/\s)]+\/)+|[A-Za-z]:[\\/])[^\s)]*)$/u);
  if (pathMatch?.index !== undefined) candidates.push(lineStart + pathMatch.index + pathMatch[0].length - pathMatch[1].length);
  return candidates.length > 0 ? Math.min(...candidates) : null;
}

function transcriptTextFragments(value: unknown, depth = 0): string[] {
  if (depth > 4 || value === null || value === undefined) return [];
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) return value.flatMap((entry) => transcriptTextFragments(entry, depth + 1));
  if (!isRecord(value)) return [];
  return ['text', 'value', 'content', 'summary'].flatMap((key) => transcriptTextFragments(value[key], depth + 1));
}

function normalizeType(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s_\-/]+/g, '');
}
function roleLabel(role: ThreadItemRole, labels: (typeof copy)[SessionUiLanguage]): string {
  return labels[role];
}

function providerRoleLabel(item: NativeSessionItemBuffer, role: ThreadItemRole, fallback?: string): string | null {
  if (role !== 'assistant' && role !== 'commentary') return null;
  const sourceName = primitiveText(item.payload.modelSourceName);
  if (sourceName) return sourceName;
  const agentKind = primitiveText(item.payload.agentKind);
  if (agentKind === 'pi') return 'Pi';
  if (agentKind === 'copilot') return 'GitHub Copilot';
  if (agentKind === 'antigravity') return 'Google Antigravity';
  if (agentKind === 'claude') return 'Claude';
  if (agentKind === 'codex') return 'Codex';
  return fallback?.trim() || null;
}

function TypedItemFacts(props: { item: NativeSessionItemBuffer; role: ThreadItemRole; language: SessionUiLanguage }) {
  if (props.role === 'user' || props.role === 'assistant' || props.role === 'commentary' || props.role === 'notice' || props.role === 'image' || props.role === 'error') return null;
  const facts = itemFacts(props.item, props.role);
  if (facts.length === 0 && props.role !== 'unknown') return null;
  return (
    <details className="session-item-facts">
      <summary>{copy[props.language].details}</summary>
      {facts.length > 0 ? (
        <dl>
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {props.role === 'unknown' ? <pre>{safePayloadJson(props.item.payload)}</pre> : null}
    </details>
  );
}

function GeneratedImageItem(props: {
  item: NativeSessionItemBuffer;
  language: SessionUiLanguage;
  /** 只让当前活动消息播放扫光，历史或失焦消息沿用静态显示。 */
  motionActive?: boolean;
  onOpenResource?: (resource: ConversationResource, target: ConversationOpenTarget, location?: ConversationFileLocation) => void | Promise<void>;
  onLoadResourcePreview?: (resource: ConversationResource) => Promise<ConversationResourcePreview>;
  onVisibleContentChange?: () => void;
}) {
  if (props.item.status !== 'completed') {
    return (
      <div className="session-generated-image-progress" role="status">
        <SessionSweepText className="session-current-status-text" text={props.language === 'zh-CN' ? '正在生成图片' : 'Generating image'} active={Boolean(props.motionActive)} />
      </div>
    );
  }
  const deliverableImages = props.item.resources.filter((resource) => resource.delivery === 'assistant' && isImageResource(resource));
  const images = deliverableImages.length > 0 ? deliverableImages : props.item.resources.filter(isImageResource);
  if (images.length === 0) {
    return (
      <div className="session-generated-image-unavailable" role="status">
        {props.language === 'zh-CN' ? '生成图片文件不可用' : 'Generated image file unavailable'}
      </div>
    );
  }
  return (
    <div className="session-generated-image-list">
      {images.map((resource, index) => (
        <ConversationGeneratedImage
          key={resource.id}
          resource={resource}
          label={images.length > 1 ? `${copy[props.language].image} ${index + 1}` : copy[props.language].image}
          language={props.language}
          onOpenResource={props.onOpenResource}
          onLoadResourcePreview={props.onLoadResourcePreview}
          onVisibleContentChange={props.onVisibleContentChange}
        />
      ))}
    </div>
  );
}

function CommandExecutionItem(props: { item: NativeSessionItemBuffer; language: SessionUiLanguage }) {
  const payload = props.item.payload;
  const command = commandText(payload.command) ?? (props.item.text.trim() || null);
  const cwd = primitiveText(payload.cwd);
  const status = primitiveText(payload.status) ?? props.item.status;
  const exitCode = primitiveText(payload.exitCode);
  const duration = typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) ? `${Math.max(0, Math.round(payload.durationMs))} ms` : null;
  const output = primitiveText(payload.aggregatedOutput ?? payload.output ?? payload.stdout ?? payload.stderr);
  const copyLabel = copy[props.language].copyCommand;
  const outputLabel = props.language === 'zh-CN' ? '命令输出' : 'Command output';
  const cwdLabel = props.language === 'zh-CN' ? '工作目录' : 'Working directory';

  return (
    <section className="session-command-item" aria-label={props.language === 'zh-CN' ? '命令执行' : 'Command execution'}>
      <details className="session-command-disclosure">
        <summary className="session-command-summary">
          <span className="session-command-terminal-icon" aria-hidden="true">
            <TerminalWindow weight="regular" />
          </span>
          <span className="session-command-summary-copy">
            <strong>{props.language === 'zh-CN' ? '命令执行' : 'Command execution'}</strong>
            {command ? <code>{command}</code> : null}
          </span>
          <span className="session-command-status" data-status={status}>
            {status}
          </span>
        </summary>
        <div className="session-command-body">
          {command ? <code className="session-command-line">{command}</code> : null}
          <dl className="session-command-meta">
            {cwd ? (
              <div>
                <dt>{cwdLabel}</dt>
                <dd>{cwd}</dd>
              </div>
            ) : null}
            <div>
              <dt>{props.language === 'zh-CN' ? '状态' : 'Status'}</dt>
              <dd>{status}</dd>
            </div>
            {duration ? (
              <div>
                <dt>{props.language === 'zh-CN' ? '耗时' : 'Duration'}</dt>
                <dd>{duration}</dd>
              </div>
            ) : null}
            {exitCode ? (
              <div>
                <dt>{props.language === 'zh-CN' ? '退出码' : 'Exit code'}</dt>
                <dd>{exitCode}</dd>
              </div>
            ) : null}
          </dl>
          {output ? (
            <section className="session-command-output" aria-label={outputLabel}>
              <strong>{outputLabel}</strong>
              <pre>{output}</pre>
            </section>
          ) : null}
        </div>
      </details>
      {command ? <CopyIconButton label={copyLabel} copiedLabel={copy[props.language].copied} text={command} /> : null}
    </section>
  );
}

/** 消息和命令共用复制按钮及柔化图标，保留复制成功反馈。 */
function CopyIconButton(props: { label: string; copiedLabel: string; text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      unstyled
      type="button"
      className="session-copy-button"
      aria-label={copied ? props.copiedLabel : props.label}
      data-icon-tooltip={copied ? props.copiedLabel : props.label}
      data-copied={copied || undefined}
      onClick={async () => setCopied(await copyText(props.text))}
    >
      {copied ? <MessageCheckIcon /> : <MessageCopyIcon />}
    </Button>
  );
}

function MessageIconButton(props: { label: string; pressed?: boolean; expanded?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      unstyled
      type="button"
      className="session-message-action-button"
      aria-label={props.label}
      data-icon-tooltip={props.label}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed}
      aria-expanded={props.expanded === undefined ? undefined : props.expanded}
      data-selected={props.pressed || undefined}
      onClick={props.onClick}
    >
      {props.children}
    </Button>
  );
}

/** 时间保留在消息操作栏，使用所属正文原有的时间来源。 */
function MessageTimestamp(props: { dateTime: string; value: string }) {
  return (
    <time className="session-message-timestamp" dateTime={props.dateTime}>
      {props.value}
    </time>
  );
}

/** 有账本的助手正文显示轮次指标，输入与输出明细放在悬停和无障碍说明中。 */
function MessageTurnUsage(props: { language: SessionUiLanguage; usage: ConversationTurnUsage }) {
  /** 展示文案沿用当前会话语言。 */
  const zh = props.language === 'zh-CN';
  /** 可见文本保留总量，浮层使用精确数值。 */
  const tokens = formatTokenCount(props.usage.totalTokens, props.language);
  /** 用量与价格完整性分别提示，运行中显示当前已记录值。 */
  const partial = zh ? '（部分）' : ' (partial)';
  /** 金额复用运行详情的两位小数和原币符号，不引入汇率。 */
  const cost = props.usage.costs.length ? formatRuntimeCosts(props.usage.costs, props.language) : null;
  /** 共享提示支持换行，按账本口径分别列出本轮输入与输出。 */
  const reportedCount = (field: 'inputTokens' | 'outputTokens') =>
    props.usage.reportedTokenFields && !props.usage.reportedTokenFields.includes(field) ? (zh ? '未上报' : 'Not reported') : `${formatTokenCount(props.usage[field], props.language).exact} Token`;
  const tokenLabel = `${zh ? '本轮消耗' : 'Turn usage'} ${tokens.exact} Token${props.usage.usageComplete ? '' : partial}\n${zh ? '输入' : 'Input'} ${reportedCount('inputTokens')}\n${zh ? '输出' : 'Output'} ${reportedCount('outputTokens')}`;
  /** 缺少拆分依据时明确显示暂无明细，与真实零费用区分。 */
  const unavailableBreakdown = zh ? '暂无明细' : 'Breakdown unavailable';
  /** 输入费用包含缓存读取与写入，沿用账本逐请求价格快照。 */
  const inputCost = props.usage.inputCosts?.length ? `${formatRuntimeCosts(props.usage.inputCosts, props.language)}${props.usage.inputCostComplete ? '' : partial}` : unavailableBreakdown;
  /** 输出费用单独展示，输入侧缺价不影响输出侧的完整性。 */
  const outputCost = props.usage.outputCosts?.length ? `${formatRuntimeCosts(props.usage.outputCosts, props.language)}${props.usage.outputCostComplete ? '' : partial}` : unavailableBreakdown;
  /** 费用与 Token 使用同一三行提示结构；总费用继续保留缺价和部分标识。 */
  const costLabel = `${zh ? '本轮费用' : 'Turn cost'} ${cost ? `${cost}${props.usage.costComplete ? '' : partial}` : zh ? '暂无价格' : 'Price unavailable'}\n${zh ? '输入' : 'Input'} ${inputCost}\n${zh ? '输出' : 'Output'} ${outputCost}`;
  return (
    <div className="session-message-turn-usage">
      <span role="group" aria-label={tokenLabel} data-icon-tooltip={tokenLabel} tabIndex={0}>
        <MessageTokenIcon />
        <span>{`${tokens.compact}${props.usage.usageComplete ? '' : '*'}`}</span>
      </span>
      <span role="group" aria-label={costLabel} data-icon-tooltip={costLabel} tabIndex={0}>
        <MessageCostIcon />
        <span>{cost ? `${cost}${props.usage.costComplete ? '' : '*'}` : '—'}</span>
      </span>
    </div>
  );
}

/** 只格式化已确定来源的时间，用户消息不以状态更新时间兜底。 */
function formatMessageTimestamp(source: string | undefined, language: SessionUiLanguage): string | null {
  if (!source) return null;
  const date = new Date(source);
  if (Number.isNaN(date.getTime())) return null;
  const now = new Date();
  const isToday = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return formatZeusDateTime(date, language, {
    ...(isToday ? {} : { year: 'numeric', month: '2-digit', day: '2-digit' }),
    hour: '2-digit',
    minute: '2-digit',
  });
}

function commandText(value: unknown): string | null {
  if (Array.isArray(value)) {
    const parts = value.filter((part): part is string => typeof part === 'string' && Boolean(part.trim()));
    return parts.length > 0 ? parts.join(' ') : null;
  }
  return primitiveText(value);
}

function itemFacts(item: NativeSessionItemBuffer, role: ThreadItemRole): Array<[string, string]> {
  const payload = item.payload;
  const pairs: Array<[string, unknown]> =
    role === 'file'
      ? [
          ['Path', payload.path ?? payload.filePath],
          ['Action', payload.action ?? payload.changeType],
          ['Status', payload.status ?? item.status],
        ]
      : role === 'tool'
        ? [
            ['Tool', payload.toolName ?? payload.name ?? payload.server],
            ['Command', Array.isArray(payload.command) ? payload.command.join(' ') : payload.command],
            ['Working directory', payload.cwd],
            ['Path', payload.path ?? payload.filePath ?? payload.imagePath],
            ['Query', payload.query],
            ['URL', payload.url],
            ['Status', payload.status ?? item.status],
          ]
        : role === 'error'
          ? [
              ['Code', payload.code],
              ['Message', payload.message ?? item.text],
              ['Status', item.status],
            ]
          : role === 'request'
            ? [
                ['Request', payload.requestType ?? payload.type ?? item.type],
                ['Status', item.status],
              ]
            : [
                ['Provider type', item.type],
                ['Status', item.status],
              ];
  return pairs.flatMap(([label, value]) => (primitiveText(value) ? [[label, primitiveText(value)!]] : []));
}

/** 未入库附件也复用可点击卡片，打开只使用已校验的受信引用。 */
function ItemAttachments(props: { item: NativeSessionItemBuffer; language: SessionUiLanguage; hideImages?: boolean; excludedNames?: Set<string | undefined>; onLoadResources?: (turnId: string) => void | Promise<void> }) {
  /** 历史元数据没有读取权限时等待权威资源，不能拼出一个可打开路径。 */
  const resourceContext = useContext(ConversationImageResourcesContext);
  /** 已补齐的资源按原身份接管，其他附件继续展示，避免整组消失。 */
  const attachments = nativeConversationAttachments(props.item.payload.attachments).filter(
    (attachment) =>
      !props.excludedNames?.has(attachment.name) &&
      !(props.hideImages && isPendingImageAttachment(attachment)) &&
      !props.item.resources.some(
        (resource) =>
          resource.kind === 'attachment' &&
          resource.presentation === 'card' &&
          ((attachment.taskPushAttachmentKey && resource.taskPushAttachmentKey === attachment.taskPushAttachmentKey) || resource.attachmentRef === attachment.uploadRef || resource.displayName === attachment.name),
      ),
  );
  /** 未解析的元数据仍显示恢复状态，避免附件在等待期间无声消失。 */
  const unresolved = (Array.isArray(props.item.payload.attachments) ? props.item.payload.attachments : []).filter(
    (entry) =>
      isRecord(entry) &&
      Boolean(primitiveText(entry.name)) &&
      !props.excludedNames?.has(primitiveText(entry.name) ?? undefined) &&
      !nativeConversationAttachments([entry]).length &&
      !props.item.resources.some((resource) => resource.kind === 'attachment' && resource.presentation === 'card' && resource.displayName === entry.name),
  );
  /** 加载失败和最终缺失均提供显式恢复入口，既有资源不受影响。 */
  const restoring = resourceContext?.state === 'loading';
  return (
    <>
      <ConversationComposerAttachments attachments={attachments} language={props.language} disabled={false} />
      {unresolved.length > 0 ? (
        <div className="session-resource-card" role="status" aria-busy={restoring || undefined}>
          <span className="session-resource-card-copy">
            <small>{props.language === 'zh-CN' ? (restoring ? '正在恢复附件' : '附件暂不可用') : restoring ? 'Restoring attachments' : 'Attachments unavailable'}</small>
          </span>
          {!restoring && props.onLoadResources ? (
            <Button unstyled type="button" className="session-open-with-trigger" onClick={() => props.onLoadResources?.(props.item.turnId)}>
              {props.language === 'zh-CN' ? '重试' : 'Retry'}
            </Button>
          ) : null}
          {restoring ? <ResourceLoading label={props.language === 'zh-CN' ? '正在恢复附件' : 'Restoring attachments'} overlay /> : null}
        </div>
      ) : null}
    </>
  );
}

/** 消息附件必须有唯一的授权引用，元数据本身不能作为可打开路径。 */
function nativeConversationAttachments(value: unknown): NativeConversationAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const name = typeof entry.name === 'string' ? entry.name : '';
    const mime = typeof entry.mime === 'string' ? entry.mime : '';
    const size = typeof entry.size === 'number' ? entry.size : NaN;
    const localPath = typeof entry.localPath === 'string' && entry.localPath ? entry.localPath : undefined;
    const uploadRef = typeof entry.uploadRef === 'string' && entry.uploadRef ? entry.uploadRef : undefined;
    if (!name || !mime || !Number.isSafeInteger(size) || size < 0 || (localPath ? 1 : 0) + (uploadRef ? 1 : 0) !== 1) return [];
    const kind = entry.kind === 'image' || entry.kind === 'file' || entry.kind === 'directory' || entry.kind === 'pasted_text' ? entry.kind : undefined;
    const taskPushAttachmentKey = typeof entry.taskPushAttachmentKey === 'string' && entry.taskPushAttachmentKey ? entry.taskPushAttachmentKey : undefined;
    /** 粘贴文本保留字符数，卡片无需暴露自动生成的文件名。 */
    const characterCount = typeof entry.characterCount === 'number' && Number.isSafeInteger(entry.characterCount) && entry.characterCount >= 0 ? entry.characterCount : undefined;
    return [
      {
        name,
        mime,
        size,
        ...(characterCount !== undefined ? { characterCount } : {}),
        ...(kind ? { kind } : {}),
        ...(taskPushAttachmentKey ? { taskPushAttachmentKey } : {}),
        ...(localPath ? { localPath } : { uploadRef: uploadRef! }),
      } as NativeConversationAttachment,
    ];
  });
}

function ItemImages(props: { item: NativeSessionItemBuffer; label: string }) {
  const images = Array.isArray(props.item.payload.images) ? props.item.payload.images : [];
  const safeImages = images.filter((value): value is string => typeof value === 'string' && (value.startsWith('data:image/') || value.startsWith('file://')));
  return safeImages.length > 0 ? (
    <div className="session-item-images">
      {safeImages.map((source) => (
        <img key={source} src={source} alt={props.label} loading="lazy" />
      ))}
    </div>
  ) : null;
}

function safePayloadJson(payload: Record<string, unknown>): string {
  try {
    return JSON.stringify(payload, null, 2).slice(0, 20_000);
  } catch {
    return '[unavailable]';
  }
}

function conversationContextDraft(value: unknown): ConversationContextDraft | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.responseAnnotations) || !Array.isArray(record.codeComments)) return null;
  return record as unknown as ConversationContextDraft;
}

/** 识别结构化评论的摘要正文，历史记录的原有标题也交由评论卡片展示。 */
function isConversationContextPlaceholder(value: string): boolean {
  return /^(?:回答(?:批注|评论)|代码评论|Response (?:annotations|comments) \(\d+\)|Code comments \(\d+\))$/u.test(value.trim());
}

/** 历史消息统一展示评论名称，回答原文和代码来源继续保留。 */
function UserConversationContextSummary(props: { draft: ConversationContextDraft; language: SessionUiLanguage }) {
  const annotations = props.draft.responseAnnotations;
  /** 代码评论保留文件、位置、引用原文和可选评论正文。 */
  const codeComments = props.draft.codeComments;
  if (!annotations.length && !codeComments.length) return null;
  const zh = props.language === 'zh-CN';
  /** 标题区统一显示回答和文件评论的总数。 */
  const count = annotations.length + codeComments.length;
  return (
    <section className="session-message-context-summary" aria-label={zh ? '评论' : 'Comments'}>
      <header>
        <strong>{zh ? '评论' : 'Comments'}</strong>
        <span>{count}</span>
      </header>
      <div className="session-message-response-annotations">
        {codeComments.map((comment, index) => (
          <article key={comment.id}>
            <span>
              {zh ? `文件评论 ${index + 1}` : `File comment ${index + 1}`} · {comment.position.path}:
              {comment.position.startLine && comment.position.startLine !== comment.position.line ? `${comment.position.startLine}-${comment.position.line}` : comment.position.line}
            </span>
            {comment.position.selectedText?.trim() ? (
              <blockquote>
                <span className="session-response-annotation-label">{zh ? '引用原文' : 'Quoted text'}</span>
                {comment.position.selectedText}
              </blockquote>
            ) : null}
            {comment.body.trim() ? (
              <p>
                {comment.position.selectedText?.trim() ? <span className="session-response-annotation-label">{zh ? '我的评论' : 'My comment'}</span> : null}
                {comment.body.trim()}
              </p>
            ) : null}
          </article>
        ))}
        {annotations.map((annotation, index) => (
          <article key={annotation.id}>
            <span>{zh ? `回答评论 ${index + 1}` : `Response comment ${index + 1}`}</span>
            <blockquote>
              <span className="session-response-annotation-label">{zh ? '引用原文' : 'Quoted text'}</span>
              {annotation.anchor.selectedText}
            </blockquote>
            {annotation.note?.trim() ? (
              <p>
                <span className="session-response-annotation-label">{zh ? '我的评论' : 'My comment'}</span>
                {annotation.note.trim()}
              </p>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}
function primitiveText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : null;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

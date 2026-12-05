import type { NativeConversationChoice } from '../session/sessionTypes.js';
import { compareConversationCreatedAsc } from '../session/conversationOrdering.js';
import { filterOutAttachedSideConversations } from '../session/sideQuestionContext.js';
import { TaskDeadlineEditor } from './TaskDeadlineField.js';
import { DotsThreeIcon } from '@phosphor-icons/react/dist/csr/DotsThree';
import { CopySimpleIcon } from '@phosphor-icons/react/dist/csr/CopySimple';
import { FolderOpenIcon } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { LinkSimpleIcon } from '@phosphor-icons/react/dist/csr/LinkSimple';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { GitBranchIcon } from '@phosphor-icons/react/dist/csr/GitBranch';
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash';
import { PaperclipIcon } from '@phosphor-icons/react/dist/csr/Paperclip';
import { retainInputFocus } from '../ui/retainInputFocus.js';
import { type ClipboardEvent as ReactClipboardEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { isTaskPriority, taskAttachmentLimit, taskNoteMaxLength, type TaskAttachmentField, type TaskAttachmentReference, type TaskManagementStatusDefinition } from '@zeus/shared';
import { type ProjectRecord, type TaskEventRecord, type TaskManagementStatus, type TaskPriority, type TaskRecord, type TaskType, type UpdateTaskRelationshipsRequest, type UpdateTaskRequest, ZeusApiError } from '../apiClient.js';
import { Button } from '../ui/Button.js';
import { IconTooltip } from '../ui/IconTooltip.js';
import { FormDialog } from '../ui/FormDialog.js';
import { formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { PENDING_RESOURCE_LONG_TEXT_THRESHOLD } from '../ui/pendingResourcePolicy.js';
import { clipboardNeedsResourceRead, clipboardTextAfterResources, dataTransferFiles, usePendingResourcePreviews } from '../ui/usePendingResourcePreviews.js';
import type { PendingResourceCardItem } from '../ui/PendingResourceCards.js';
import { MarkdownComposerEditor, type ComposerInputHandle } from '../session/MarkdownComposerEditor.js';
import { ConversationMarkdown } from '../session/ConversationMarkdown.js';
import { useComposerInputResources } from '../session/useConversationInputResources.js';
import type { StructuredToken } from '../session/StructuredComposerInput.js';
import { ZeusSelect } from '../ZeusSelect.js';
import { TaskAttachmentPreviewList } from './TaskAttachmentPreviewList.js';
import { TaskManagementStatusSelect } from './TaskManagementStatusSelect.js';
import {
  mergeTaskAttachments,
  parseTaskAttachments,
  type TaskAttachmentCandidate,
  taskAttachmentsForField,
  type TaskAttachmentView,
  type TaskResourceAuthorizationResult,
  type TaskResourcePayload,
  toPersistedTaskAttachment,
} from './taskAttachments.js';
import { formatTaskEventTitle, formatTaskSource, formatTaskType, formatTaskUpdatedAt, resolveTaskManagementStatus, type TaskSourceLabels, taskTypes } from './taskWorkspaceModel.js';

import type { DashboardClient } from '../dashboardClient.js';
import type { WorkspacePageProps } from '../features/workspace/workspaceContracts.js';
import { readTaskZentaoLink, ZentaoPushModal } from './ZentaoSyncModal.js';
import { ZentaoEffortModal } from './ZentaoEffortModal.js';
import { useZentaoInstances } from './useZentaoInstances.js';
import { TaskDetailDeliverables } from './TaskDetailDeliverables.js';
import './task-detail.css';

export interface TaskDetailPaneCopy {
  requestTitle: string;
  noRequest: string;
  eventsTitle: string;
  noEvents: string;
  /** 推送及会话导航沿用任务工作区文案。 */
  pushNewConversation: string;
  taskActionChecking: string;
  taskActionRetry: string;
  taskActionTerminalHelp: string;
  conversationsTitle: string;
  conversationEmptyTitle: string;
  conversationLoading: string;
  archivedConversation: string;
  retryConversationLoad: string;
  detailStatusSelectAria: string;
  primaryActionsTitle: string;
  metadataTitle: string;
  taskCodeLabel?: string;
  priorityLabel?: string;
  sourceLabel?: string;
  updatedAtLabel?: string;
  latestEvidenceLabel?: string;
  noEvidence?: string;
  attachmentsTitle?: string;
  imageAttachmentLabel?: string;
  fileAttachmentLabel?: string;
  openFileAttachmentLabel?: string;
  previewAttachmentLabel?: string;
  previewCloseLabel?: string;
  previewLoadingLabel?: string;
  previewUnavailableLabel?: string;
  previewLoadFailedLabel?: string;
  previewRetryLabel?: string;
  localPathLabel?: string;
  sourceLabels?: TaskSourceLabels;
  updatedAtMissing?: string;
}

export interface TaskDetailPaneContentProps {
  /** 各种详情呈现方式共用同一禅道客户端。 */
  zentaoClient?: DashboardClient;
  /** 限定当前任务的工作记录、交付物和处理命令。 */
  deliverableClient?: DashboardClient;
  /** 任务详情打开期间接收本任务的工作和交付物变化。 */
  subscribeTaskWork?: WorkspacePageProps['onSubscribeRealtimeEvents'];
  /** 同步后合并完整任务到现有共享缓存。 */
  onZentaoTaskUpdated?: (task: TaskRecord) => void;
  /** 可选择的项目来自当前工作区快照。 */
  projects: ProjectRecord[];
  /** 复制先打开可编辑草稿，提交后才创建独立任务。 */
  onCopyTask: (task: TaskRecord) => void;
  language: 'zh-CN' | 'en-US';
  task: TaskRecord;
  allTasks: TaskRecord[];
  events: TaskEventRecord[];
  copy: TaskDetailPaneCopy;
  statusLabels: Record<TaskManagementStatus | '', string>;
  statusDefinitions: readonly TaskManagementStatusDefinition[];
  priorityOptions: ReadonlyArray<{ value: TaskPriority; label: string }>;
  busy: boolean;
  /** 与任务表格一致的推送检查状态及终态限制。 */
  pushState?: 'checking' | 'error';
  /** 终态任务的工作项只读，也不能推送新会话。 */
  terminalReadOnly: boolean;
  onPushNewConversation: (taskId: string) => void;
  /** 服务端返回的原会话记录，含可阅读的归档会话。 */
  conversations: readonly NativeConversationChoice[];
  conversationsLoading: boolean;
  conversationsError?: string | null;
  /** 成功导航后关闭任务详情，用户取消离开时保留当前界面。 */
  onOpenConversation: (taskId: string, conversationId: string) => Promise<boolean>;
  onReloadConversations: (taskId: string) => void;
  onOpenCodeDelivery?: (taskId: string) => void;
  onUpdateTaskContent: (taskId: string, input: UpdateTaskRequest) => Promise<TaskEditResult>;
  onUpdateRelationships: (taskId: string, input: UpdateTaskRelationshipsRequest) => Promise<TaskEditResult>;
  onCreateChild: (taskId: string) => void;
  /** 父子和关联任务复用当前任务详情入口。 */
  onOpenRelatedTask: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onManagementStatusChange: (taskId: string, status: TaskManagementStatus, expectedUpdatedAt: string) => Promise<TaskEditResult | undefined>;
  /** 附件导入复用任务原生授权，支持粘贴和拖放。 */
  onAuthorizeFiles?: (files: File[], source: 'paste' | 'drop') => Promise<TaskResourceAuthorizationResult>;
  /** 为备注草稿选择任务附件。 */
  onChooseAttachments?: () => Promise<TaskAttachmentCandidate[]>;
  onMaterializeResources?: (resources: TaskResourcePayload[]) => Promise<TaskAttachmentCandidate[]>;
  /** 备注可将原生粘贴中的长文本保留在正文中。 */
  onReadClipboardResources?: (keepLongText?: boolean) => Promise<{ resources: TaskAttachmentCandidate[]; text: string }>;
  onLoadAttachmentPreview?: (path: string) => Promise<{ previewUrl: string; mimeType: string } | null>;
  onOpenAttachment?: (path: string) => Promise<{ opened: boolean; error?: string }>;
}

export type TaskEditResult = { kind: 'updated'; task: TaskRecord } | { kind: 'conflict'; latest: TaskRecord };

type TaskFieldSaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string } | { kind: 'conflict'; latest: TaskRecord };

type TaskEditCopy = {
  editTitle: string;
  editDescription: string;
  editTags: string;
  titleRequired: string;
  noTags: string;
  addAttachment: string;
  removeAttachment: string;
  undoAttachment: string;
  retry: string;
  loadLatest: string;
  saveFailed: string;
  conflict: string;
};

type TaskTypedContentField = {
  key: string;
  field: TaskAttachmentField;
  label: string;
  value: string;
  buildPatch: (value: string) => Omit<UpdateTaskRequest, 'expectedUpdatedAt'>;
  valueFromTask: (task: TaskRecord) => string;
};

/** 当前字段的一次粘贴载荷，快捷键兜底附带事件归属校验。 */
type TaskAttachmentPasteRequest = {
  files: File[];
  plainText: string;
  readNativeClipboard: boolean;
  /** 普通粘贴到达后，已开始读取的快捷键兜底不得继续保存或插入文字。 */
  isCurrent?: () => boolean;
};

type TaskAttachmentPasteResult = {
  insertText?: string;
  updatedAt?: string;
};

const taskEditCopies: Record<'zh-CN' | 'en-US', TaskEditCopy> = {
  'zh-CN': {
    editTitle: '编辑任务标题',
    editDescription: '编辑任务说明',
    editTags: '编辑任务标签',
    titleRequired: '标题不能为空。',
    noTags: '添加标签',
    addAttachment: '添加附件',
    removeAttachment: '移除附件关联',
    undoAttachment: '撤销移除',
    retry: '重试',
    loadLatest: '载入最新值',
    saveFailed: '保存失败',
    conflict: '任务已在其他位置更新。请选择保留本地内容重试，或载入最新值。',
  },
  'en-US': {
    editTitle: 'Edit task title',
    editDescription: 'Edit task description',
    editTags: 'Edit task tags',
    titleRequired: 'Title cannot be empty.',
    noTags: 'Add tags',
    addAttachment: 'Add attachment',
    removeAttachment: 'Remove attachment link',
    undoAttachment: 'Undo removal',
    retry: 'Retry',
    loadLatest: 'Load latest value',
    saveFailed: 'Save failed',
    conflict: 'This task changed elsewhere. Retry with the local value or load the latest value.',
  },
};

function taskEditErrorMessage(error: unknown, fallback: string, language: 'zh-CN' | 'en'): string {
  return error === null || error === undefined || error === '' ? fallback : formatVisibleApplicationError(error, language);
}

function normalizeTaskTagsInput(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[,，\n]+/u)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  );
}

function taskTagsDraft(tags: string[] | undefined): string {
  return (tags ?? []).join(', ');
}

function readTaskClipboardText(clipboardData: DataTransfer): string {
  try {
    return clipboardData.getData('text/plain');
  } catch {
    return '';
  }
}

function TaskEditFeedback(props: { state: TaskFieldSaveState; copy: TaskEditCopy; statusId: string; onRetry?: () => void; onLoadLatest?: () => void }) {
  if (props.state.kind !== 'error' && props.state.kind !== 'conflict') return null;
  const message = props.state.kind === 'conflict' ? props.copy.conflict : props.state.message;
  return (
    <span className="task-inline-edit-feedback is-error">
      <small id={props.statusId} role="status" aria-live="polite">
        {message}
      </small>
      {props.state.kind === 'error' && props.onRetry ? (
        <Button variant="secondary" size="compact" onClick={props.onRetry}>
          {props.copy.retry}
        </Button>
      ) : null}
      {props.state.kind === 'conflict' ? (
        <span className="task-inline-edit-conflict-actions">
          {props.onRetry ? (
            <Button variant="secondary" size="compact" onClick={props.onRetry}>
              {props.copy.retry}
            </Button>
          ) : null}
          {props.onLoadLatest ? (
            <Button variant="secondary" size="compact" onClick={props.onLoadLatest}>
              {props.copy.loadLatest}
            </Button>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

function TaskSaveSpinner() {
  return <span className="task-save-spinner" aria-hidden="true" />;
}

function TaskDetailFieldAttachments(props: {
  /** 附件文案缺省值也跟随页面语言。 */
  zh: boolean;
  field: TaskAttachmentField;
  attachments: TaskAttachmentView[];
  /** 当前字段的导入卡片与成功缩略图。 */
  pendingResources?: PendingResourceCardItem[];
  copy: TaskDetailPaneCopy;
  editCopy: TaskEditCopy;
  disabled: boolean;
  /** 保存态只读，有移除回调时才提供编辑动作。 */
  onRemove?: (path: string) => void;
  onLoadPreview?: (path: string) => Promise<{ previewUrl: string; mimeType: string } | null>;
  onOpenAttachment?: (path: string) => Promise<{ opened: boolean; error?: string }>;
}) {
  const attachments = taskAttachmentsForField(props.attachments, props.field);
  /** 未确认卡片按字段显示，成功预览按真实路径复用。 */
  const previews = props.pendingResources?.filter((resource) => !resource.pending || !resource.scope || resource.scope === props.field);
  if (attachments.length === 0 && !previews?.some((resource) => resource.pending)) return null;
  return (
    <div className="task-detail-field-attachments">
      <TaskAttachmentPreviewList
        attachments={attachments}
        pendingResources={previews}
        mode={props.onRemove ? 'editable' : 'readonly'}
        disabled={props.disabled}
        onRemove={props.onRemove}
        onLoadPreview={props.onLoadPreview}
        onOpenAttachment={props.onOpenAttachment}
        copy={{
          imageLabel: props.copy.imageAttachmentLabel ?? (props.zh ? '图片' : 'Image'),
          fileLabel: props.copy.fileAttachmentLabel ?? (props.zh ? '文件' : 'File'),
          openFileLabel: props.copy.openFileAttachmentLabel ?? (props.zh ? '打开附件' : 'Open attachment'),
          openPreviewLabel: props.copy.previewAttachmentLabel ?? (props.zh ? '放大预览附件' : 'Enlarge attachment preview'),
          closePreviewLabel: props.copy.previewCloseLabel ?? (props.zh ? '关闭附件预览' : 'Close attachment preview'),
          previewLoading: props.copy.previewLoadingLabel ?? (props.zh ? '正在加载图片预览…' : 'Loading image preview…'),
          previewUnavailable:
            props.copy.previewUnavailableLabel ?? (props.zh ? '无法显示这张图片的预览，具体原因尚未确定。可尝试在外部应用中打开文件。' : 'The preview cannot be displayed, and the cause is unknown. Try opening the file in another app.'),
          previewLoadFailed: props.copy.previewLoadFailedLabel ?? (props.zh ? '无法读取这张图片，具体原因尚未确定。' : 'The image cannot be read, and the cause is unknown.'),
          retryPreviewLabel: props.copy.previewRetryLabel ?? (props.zh ? '重试预览' : 'Reload preview'),
          localPathLabel: props.copy.localPathLabel ?? (props.zh ? '本机路径' : 'Local path'),
          removeLabel: props.editCopy.removeAttachment,
        }}
      />
    </div>
  );
}

/** 备注使用会话编辑器的 Markdown 能力，正文中的 @ 与斜杠命令按原文保留。 */
const taskNoteTokens: StructuredToken[] = [];

/** 备注的附件与其他字段共用任务附件记录和预览。 */
type TaskNoteSectionProps = Pick<
  TaskDetailPaneContentProps,
  'task' | 'language' | 'copy' | 'busy' | 'onUpdateTaskContent' | 'onAuthorizeFiles' | 'onChooseAttachments' | 'onReadClipboardResources' | 'onLoadAttachmentPreview' | 'onOpenAttachment'
> & {
  attachments: TaskAttachmentView[];
  editCopy: TaskEditCopy;
};

/** 详情默认展示保存后的备注；进入编辑时才创建输入草稿。 */
function TaskNoteSection(props: TaskNoteSectionProps) {
  const [editing, setEditing] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const zh = props.language === 'zh-CN';
  const label = zh ? '备注' : 'Notes';
  const hasContent = Boolean(props.task.note || props.attachments.some((attachment) => attachment.field === 'note'));

  /** 收起后焦点回到原入口，保留当前详情的滚动位置。 */
  function closeEditor(): void {
    setEditing(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  return (
    <section className="task-detail-block task-note-section session-codex-parity-v1" aria-labelledby={titleId}>
      <div className="task-detail-section-heading">
        <strong id={titleId}>{label}</strong>
        {!editing && hasContent ? (
          <Button ref={trigger} variant="secondary" size="compact" onClick={() => setEditing(true)} disabled={props.busy || props.task.note === undefined}>
            {zh ? '编辑' : 'Edit'}
          </Button>
        ) : null}
      </div>
      {editing ? (
        <TaskNoteEditor {...props} onClose={closeEditor} />
      ) : (
        <>
          {props.task.note ? <ConversationMarkdown text={props.task.note} streamId={`${props.task.id}-note`} phase="final" language={props.language} documentMode showDocumentOutline={false} renderImmediately /> : null}
          <TaskDetailFieldAttachments
            zh={zh}
            field="note"
            attachments={props.attachments}
            copy={props.copy}
            editCopy={props.editCopy}
            disabled={false}
            onLoadPreview={props.onLoadAttachmentPreview}
            onOpenAttachment={props.onOpenAttachment}
          />
          {!hasContent ? (
            <span className="task-inline-edit">
              <Button ref={trigger} unstyled type="button" className="task-inline-edit-trigger" onClick={() => setEditing(true)} disabled={props.busy || props.task.note === undefined}>
                <span className="task-detail-request-text task-inline-edit-empty">{zh ? '添加备注' : 'Add a note'}</span>
              </Button>
            </span>
          ) : null}
        </>
      )}
    </section>
  );
}

/** 编辑期间正文和附件留在同一草稿，提交时只写发生变化的部分。 */
function TaskNoteEditor(props: TaskNoteSectionProps & { onClose(): void }) {
  const zh = props.language === 'zh-CN';
  const editLabel = zh ? '编辑备注' : 'Edit notes';
  const statusId = useId();
  const inputRef = useRef<ComposerInputHandle | null>(null);
  const [original] = useState(() => ({ note: props.task.note ?? '', updatedAt: props.task.updatedAt ?? '', attachments: taskAttachmentsForField(props.attachments, 'note') }));
  const [draft, setDraft] = useState(original.note);
  const [attachments, setAttachments] = useState(original.attachments);
  const [saveState, setSaveState] = useState<TaskFieldSaveState>({ kind: 'idle' });
  const [resourceError, setResourceError] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const saving = saveState.kind === 'saving';
  const inputResources = useComposerInputResources<TaskAttachmentCandidate>({
    attachments,
    language: zh ? 'zh-CN' : 'en',
    textareaRef: inputRef,
    text: draft,
    disabled: saving || props.busy,
    backend: {
      describe: (attachment) => ({ id: attachment.path, name: attachment.name, kind: attachment.kind }),
      choose: props.onChooseAttachments ?? (async () => []),
      authorizeFiles: props.onAuthorizeFiles ?? (async (files) => ({ resources: [], failedCount: files.length })),
      readClipboard: async () => (await props.onReadClipboardResources?.(true)) ?? { resources: [], text: '' },
      readNativeClipboardOnPaste: true,
    },
    onTextChange: setDraft,
    onAddAttachments: (resources) => {
      setResourceError(null);
      setAttachments((current) =>
        mergeTaskAttachments(
          current,
          resources.map((resource) => ({ ...resource, field: 'note' })),
        ),
      );
    },
    onError: setResourceError,
  });
  const noteChanged = draft !== original.note;
  const attachmentsChanged = attachments.length !== original.attachments.length || attachments.some((attachment, index) => attachment.path !== original.attachments[index].path);
  const attachmentCount = props.attachments.filter((attachment) => attachment.field !== 'note').length + attachments.length;
  const lengthLimit = taskNoteMaxLength.toLocaleString(props.language);
  const validationError =
    draft.length > taskNoteMaxLength
      ? zh
        ? `备注最多可保存 ${lengthLimit} 个字符。`
        : `Notes can contain up to ${lengthLimit} characters.`
      : attachmentsChanged && attachmentCount > taskAttachmentLimit
        ? zh
          ? `此任务最多可保存 ${taskAttachmentLimit} 个附件。`
          : `This task can contain up to ${taskAttachmentLimit} attachments.`
        : null;
  const blocked = saving || props.busy || inputResources.processing || composing;
  const canSave = !blocked && !validationError && Boolean(original.updatedAt) && (noteChanged || attachmentsChanged);

  /** 沿用任务版本冲突处理，失败时保留当前输入和全部待保存附件。 */
  async function save(expectedUpdatedAt: string): Promise<void> {
    if (!canSave) return;
    setSaveState({ kind: 'saving' });
    try {
      const result = await props.onUpdateTaskContent(props.task.id, {
        expectedUpdatedAt,
        ...(noteChanged ? { note: draft } : {}),
        ...(attachmentsChanged ? { noteAttachments: attachments.map(toPersistedTaskAttachment) } : {}),
      });
      if (result.kind === 'conflict') setSaveState({ kind: 'conflict', latest: result.latest });
      else props.onClose();
    } catch (error) {
      setSaveState({ kind: 'error', message: taskEditErrorMessage(error, props.editCopy.saveFailed, zh ? 'zh-CN' : 'en') });
    }
  }

  return (
    <div
      className="session-composer-input-frame task-note-input"
      aria-busy={saving || inputResources.processing || undefined}
      data-resource-dragging={inputResources.dragging || undefined}
      onDragEnter={inputResources.handleDragEnter}
      onDragOver={inputResources.handleDragOver}
      onDragLeave={inputResources.handleDragLeave}
      onDrop={inputResources.handleDrop}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.stopPropagation();
        if (!blocked && !event.nativeEvent.isComposing) props.onClose();
      }}
    >
      <TaskDetailFieldAttachments
        zh={zh}
        field="note"
        attachments={attachments}
        pendingResources={inputResources.pendingResources}
        copy={props.copy}
        editCopy={props.editCopy}
        disabled={saving || inputResources.processing}
        onRemove={(path) => setAttachments((current) => current.filter((attachment) => attachment.path !== path))}
        onLoadPreview={props.onLoadAttachmentPreview}
        onOpenAttachment={props.onOpenAttachment}
      />
      <MarkdownComposerEditor
        value={draft}
        inputRef={inputRef}
        tokens={taskNoteTokens}
        autoFocus
        disabled={saving}
        language={props.language}
        ariaLabel={editLabel}
        placeholder={zh ? '写下备注…' : 'Write a note…'}
        onChange={setDraft}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={(value) => {
          setDraft(value);
          setComposing(false);
        }}
        onPaste={inputResources.handlePaste}
        onKeyDown={inputResources.handlePasteShortcut}
      />
      {validationError || resourceError ? (
        <small className="task-inline-edit-feedback is-error" role="status">
          {validationError || resourceError}
        </small>
      ) : null}
      <TaskEditFeedback
        state={saveState}
        copy={props.editCopy}
        statusId={statusId}
        onRetry={canSave ? () => void save(saveState.kind === 'conflict' ? (saveState.latest.updatedAt ?? '') : original.updatedAt) : undefined}
        onLoadLatest={saveState.kind === 'conflict' && !blocked ? props.onClose : undefined}
      />
      <div className="task-note-actions">
        <IconTooltip label={props.editCopy.addAttachment}>
          <Button
            unstyled
            type="button"
            className="session-attachment-button task-note-attachment-button"
            aria-label={props.editCopy.addAttachment}
            disabled={blocked || !props.onChooseAttachments}
            onClick={inputResources.chooseAttachments}
          >
            <PaperclipIcon aria-hidden="true" />
          </Button>
        </IconTooltip>
        <Button variant="secondary" size="compact" disabled={blocked} onClick={props.onClose}>
          {zh ? '取消' : 'Cancel'}
        </Button>
        <Button variant="primary" size="compact" busy={saving} disabled={!canSave || saveState.kind === 'conflict'} onClick={() => void save(original.updatedAt)}>
          {zh ? '保存' : 'Save'}
        </Button>
      </div>
    </div>
  );
}

function InlineTaskTextField(props: {
  task: TaskRecord;
  label: string;
  value: string;
  display: ReactNode;
  multiline?: boolean;
  enterSeparates?: boolean;
  required?: boolean;
  copy: TaskEditCopy;
  className?: string;
  disabled?: boolean;
  /** 附件保存期间正文可编辑，字段提交等待资源完成。 */
  resourcesProcessing?: boolean;
  buildPatch: (value: string) => Omit<UpdateTaskRequest, 'expectedUpdatedAt'>;
  valueFromTask: (task: TaskRecord) => string;
  onSave: (input: UpdateTaskRequest) => Promise<TaskEditResult>;
  onPasteResources?: (request: TaskAttachmentPasteRequest) => Promise<TaskAttachmentPasteResult>;
}) {
  const statusId = `${useId()}-status`;
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const baseUpdatedAtRef = useRef(props.task.updatedAt ?? '');
  const composingRef = useRef(false);
  const suppressBlurRef = useRef(false);
  /** 普通粘贴和卸载使旧快捷键兜底失效，包括已经开始的异步读取。 */
  const pasteShortcutFallbackTokenRef = useRef(0);
  /** 附件保存期间的失焦保存延后，避免正文使用过期任务版本提交。 */
  const deferredBlurSave = useRef(false);
  /** 延迟保存读取当前草稿和回填后的任务版本。 */
  const commitLatest = useRef(() => undefined);
  /** 正文切换前的纵向滚动位置和鼠标点中的文字位置，仅用于首次聚焦。 */
  const editStartRef = useRef<{
    scrollPositions: { container: HTMLElement; top: number }[];
    caret: number | null;
  } | null>(null);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(props.value);
  const [saveState, setSaveState] = useState<TaskFieldSaveState>({ kind: 'idle' });

  useEffect(() => {
    if (editing) return;
    setDraft(props.value);
    baseUpdatedAtRef.current = props.task.updatedAt ?? '';
  }, [editing, props.task.id, props.task.updatedAt, props.value]);

  /** 编辑控件挂载后在绘制前恢复正文位置，避免聚焦时先跳到控件开头。 */
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!editing || !input) return;
    const start = editStartRef.current;
    input.focus({ preventScroll: start !== null });
    if (input instanceof HTMLInputElement) input.select();
    if (!start) return;
    if (start.caret !== null) input.setSelectionRange(start.caret, start.caret);
    for (const { container, top } of start.scrollPositions) container.scrollTop = top;
    editStartRef.current = null;
  }, [editing]);

  useEffect(
    () => () => {
      pasteShortcutFallbackTokenRef.current += 1;
    },
    [],
  );

  /** 点击正文时保留当前阅读位置，并在对应文字处放置光标。 */
  function beginEditing(event: ReactMouseEvent<HTMLButtonElement>): void {
    if (props.disabled) return;
    if (props.multiline) {
      const trigger = event.currentTarget;
      /** 宽窗口由正文列滚动，窄窗口由详情布局滚动。 */
      const containers = [trigger.closest<HTMLElement>('.task-detail-body'), trigger.closest<HTMLElement>('.task-detail-layout')];
      /** 使用查看态的文字偏移映射到输入框已规范化的换行。 */
      const hit = event.detail > 0 ? trigger.ownerDocument.caretPositionFromPoint?.(event.clientX, event.clientY) : null;
      const caret = hit?.offsetNode.nodeType === Node.TEXT_NODE && trigger.contains(hit.offsetNode) ? props.value.slice(0, hit.offset).replace(/\r\n?/g, '\n').length : null;
      editStartRef.current = {
        scrollPositions: containers.flatMap((container) => (container ? [{ container, top: container.scrollTop }] : [])),
        caret,
      };
    }
    setDraft(props.value);
    baseUpdatedAtRef.current = props.task.updatedAt ?? '';
    setSaveState({ kind: 'idle' });
    setEditing(true);
  }

  function cancelEditing(): void {
    if (props.resourcesProcessing) return;
    deferredBlurSave.current = false;
    suppressBlurRef.current = true;
    setDraft(props.value);
    setSaveState({ kind: 'idle' });
    setEditing(false);
  }

  async function commitDraft(expectedUpdatedAt = baseUpdatedAtRef.current): Promise<void> {
    if (saveState.kind === 'saving' || props.resourcesProcessing) return;
    deferredBlurSave.current = false;
    const nextValue = props.required ? draft.trim() : draft;
    if (props.required && !nextValue) {
      setSaveState({ kind: 'error', message: props.copy.titleRequired });
      return;
    }
    if (nextValue === props.value) {
      setSaveState({ kind: 'idle' });
      setEditing(false);
      return;
    }
    if (!expectedUpdatedAt) {
      setSaveState({ kind: 'error', message: props.copy.saveFailed });
      return;
    }
    setSaveState({ kind: 'saving' });
    try {
      const result = await props.onSave({ ...props.buildPatch(nextValue), expectedUpdatedAt });
      if (result.kind === 'conflict') {
        setSaveState({ kind: 'conflict', latest: result.latest });
        return;
      }
      setDraft(props.valueFromTask(result.task));
      baseUpdatedAtRef.current = result.task.updatedAt ?? expectedUpdatedAt;
      setSaveState({ kind: 'saved' });
      setEditing(false);
    } catch (error) {
      setSaveState({ kind: 'error', message: taskEditErrorMessage(error, props.copy.saveFailed, props.copy === taskEditCopies['zh-CN'] ? 'zh-CN' : 'en') });
    }
  }

  commitLatest.current = () => {
    void commitDraft();
  };
  useEffect(() => {
    if (props.resourcesProcessing || !deferredBlurSave.current) return;
    deferredBlurSave.current = false;
    // 用户已回到原输入框时继续编辑；仍在其他位置才补做失焦保存。
    if (document.activeElement !== inputRef.current) commitLatest.current();
  }, [props.resourcesProcessing]);

  function handleBlur(event: { relatedTarget: EventTarget | null; currentTarget: HTMLInputElement | HTMLTextAreaElement }): void {
    // 在文本与保存、取消按钮之间移动焦点时，等待用户明确操作。
    if (event.relatedTarget instanceof Node && event.currentTarget.closest('.task-inline-edit')?.contains(event.relatedTarget)) return;
    if (suppressBlurRef.current) {
      suppressBlurRef.current = false;
      return;
    }
    if (props.resourcesProcessing) {
      deferredBlurSave.current = true;
      return;
    }
    void commitDraft();
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void {
    handlePasteShortcutFallback(event);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelEditing();
      return;
    }
    if (event.key === 'Enter' && props.enterSeparates && !composingRef.current && !event.nativeEvent.isComposing) {
      event.preventDefault();
      setDraft((current) => {
        const trimmed = current.trimEnd();
        return trimmed ? `${trimmed.replace(/[,，]$/u, '')}, ` : current;
      });
      return;
    }
    if (!props.multiline && event.key === 'Enter' && !composingRef.current && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.blur();
    }
  }

  function insertPastedText(control: HTMLInputElement | HTMLTextAreaElement, text: string, selectionStart: number, selectionEnd: number): void {
    if (!text) return;
    const nextCaretPosition = selectionStart + text.length;
    setDraft((current) => `${current.slice(0, selectionStart)}${text}${current.slice(selectionEnd)}`);
    window.requestAnimationFrame(() => {
      if (document.activeElement !== control) return;
      control.setSelectionRange(nextCaretPosition, nextCaretPosition);
    });
  }

  async function applyPasteRequest(control: HTMLInputElement | HTMLTextAreaElement, request: TaskAttachmentPasteRequest, selectionStart: number, selectionEnd: number): Promise<void> {
    if (!props.onPasteResources) {
      insertPastedText(control, request.plainText, selectionStart, selectionEnd);
      return;
    }
    /** 保存附件和更新任务后保留当前编辑位置，主动切换字段时不抢焦点。 */
    const restoreFocus = retainInputFocus(control);
    try {
      const result = await props.onPasteResources(request);
      if (result.updatedAt) baseUpdatedAtRef.current = result.updatedAt;
      if (result.insertText) insertPastedText(control, result.insertText, selectionStart, selectionEnd);
    } finally {
      restoreFocus();
    }
  }

  /** 原生文件未派发普通粘贴事件时读取剪贴板，回执仍须校验事件归属。 */
  function handlePasteShortcutFallback(event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void {
    if (!props.onPasteResources || saveState.kind === 'saving' || typeof window === 'undefined') return;
    if (event.key.toLowerCase() !== 'v' || (!event.metaKey && !event.ctrlKey) || event.altKey) return;
    const control = event.currentTarget;
    const selectionStart = control.selectionStart ?? control.value.length;
    const selectionEnd = control.selectionEnd ?? selectionStart;
    /** 固定这次快捷键身份，后续普通粘贴可以取消正在读取的兜底。 */
    const fallbackToken = pasteShortcutFallbackTokenRef.current + 1;
    pasteShortcutFallbackTokenRef.current = fallbackToken;
    // Finder 与 Paste.app 有时只触发粘贴快捷键；正常 paste 到达时会取消这次原生兜底。
    window.setTimeout(() => {
      if (pasteShortcutFallbackTokenRef.current !== fallbackToken) return;
      void applyPasteRequest(control, { files: [], plainText: '', readNativeClipboard: true, isCurrent: () => pasteShortcutFallbackTokenRef.current === fallbackToken }, selectionStart, selectionEnd)
        .catch(() => undefined)
        .finally(() => {
          if (pasteShortcutFallbackTokenRef.current === fallbackToken) pasteShortcutFallbackTokenRef.current += 1;
        });
    }, 0);
  }

  function handlePaste(event: ReactClipboardEvent<HTMLInputElement | HTMLTextAreaElement>): void {
    if (!props.onPasteResources || saveState.kind === 'saving') return;
    pasteShortcutFallbackTokenRef.current += 1;
    const control = event.currentTarget;
    const selectionStart = control.selectionStart ?? control.value.length;
    const selectionEnd = control.selectionEnd ?? selectionStart;
    const request: TaskAttachmentPasteRequest = {
      files: dataTransferFiles(event.clipboardData),
      plainText: readTaskClipboardText(event.clipboardData),
      readNativeClipboard: false,
    };
    request.readNativeClipboard = request.files.length === 0 && clipboardNeedsResourceRead(event.clipboardData, request.plainText);
    if (request.files.length === 0 && request.plainText.length < PENDING_RESOURCE_LONG_TEXT_THRESHOLD && !request.readNativeClipboard) return;
    event.preventDefault();
    void applyPasteRequest(control, request, selectionStart, selectionEnd).catch(() => {
      if (request.files.length === 0) insertPastedText(control, request.plainText, selectionStart, selectionEnd);
    });
  }

  function retrySave(): void {
    suppressBlurRef.current = false;
    const expectedUpdatedAt = saveState.kind === 'conflict' ? (saveState.latest.updatedAt ?? '') : baseUpdatedAtRef.current;
    void commitDraft(expectedUpdatedAt);
  }

  function loadLatestValue(): void {
    if (saveState.kind !== 'conflict') return;
    setDraft(props.valueFromTask(saveState.latest));
    baseUpdatedAtRef.current = saveState.latest.updatedAt ?? '';
    setSaveState({ kind: 'idle' });
    setEditing(false);
  }

  const editorProps = {
    'aria-label': props.label,
    'aria-describedby': saveState.kind === 'error' || saveState.kind === 'conflict' ? statusId : undefined,
    'aria-busy': saveState.kind === 'saving' || undefined,
    'aria-invalid': saveState.kind === 'error' || saveState.kind === 'conflict' ? true : undefined,
    className: 'task-inline-edit-control',
    disabled: saveState.kind === 'saving',
    value: draft,
    onBlur: handleBlur,
    onChange: (event: { currentTarget: { value: string } }) => setDraft(event.currentTarget.value),
    onCompositionStart: () => {
      composingRef.current = true;
    },
    onCompositionEnd: () => {
      composingRef.current = false;
    },
    onKeyDown: handleKeyDown,
    onPaste: handlePaste,
  };

  /** 多行正文的错误和冲突提示随保存操作停在可见区。 */
  const feedback = <TaskEditFeedback state={saveState} copy={props.copy} statusId={statusId} onRetry={retrySave} onLoadLatest={loadLatestValue} />;

  return (
    <span className={['task-inline-edit', props.className].filter(Boolean).join(' ')} data-state={saveState.kind}>
      {editing ? (
        <span className="task-inline-edit-control-shell" aria-busy={saveState.kind === 'saving' || undefined}>
          {props.multiline ? (
            <textarea
              {...editorProps}
              ref={(node) => {
                inputRef.current = node;
              }}
              rows={1}
            />
          ) : (
            <input
              {...editorProps}
              ref={(node) => {
                inputRef.current = node;
              }}
            />
          )}
          {!props.multiline && saveState.kind === 'saving' ? <TaskSaveSpinner /> : null}
          {props.multiline ? (
            <span className="task-inline-edit-actions">
              {feedback}
              <Button variant="secondary" size="compact" disabled={saveState.kind === 'saving' || props.resourcesProcessing} onPointerDown={(event) => event.preventDefault()} onClick={cancelEditing}>
                {props.copy === taskEditCopies['zh-CN'] ? '取消' : 'Cancel'}
              </Button>
              <Button variant="primary" size="compact" busy={saveState.kind === 'saving'} disabled={props.resourcesProcessing} onPointerDown={(event) => event.preventDefault()} onClick={() => commitDraft()}>
                {props.copy === taskEditCopies['zh-CN'] ? '保存' : 'Save'}
              </Button>
            </span>
          ) : null}
        </span>
      ) : (
        <Button unstyled type="button" className="task-inline-edit-trigger" onClick={beginEditing} disabled={props.disabled} aria-label={props.label}>
          {props.display}
        </Button>
      )}
      {props.multiline ? null : feedback}
    </span>
  );
}

function TaskImmediateSelect<T extends string>(props: {
  task: TaskRecord;
  value: T;
  options: ReadonlyArray<{ value: T; label: string; color?: string; disabled?: boolean }>;
  ariaLabel: string;
  copy: TaskEditCopy;
  disabled?: boolean;
  className?: string;
  colorized?: boolean;
  /** 行内属性通过图标区分含义，菜单行为仍由共用选择器管理。 */
  triggerIcon?: ReactNode;
  /** 状态切换静默保存，其他属性仍沿用加载动效。 */
  showSaveSpinner?: boolean;
  onSave: (value: T, expectedUpdatedAt: string) => Promise<TaskEditResult | undefined>;
}) {
  const statusId = `${useId()}-status`;
  const desiredValueRef = useRef<T | null>(null);
  const [displayValue, setDisplayValue] = useState(props.value);
  const [saveState, setSaveState] = useState<TaskFieldSaveState>({ kind: 'idle' });

  /** 加载动效与保存保护分开，静默保存时保留下拉箭头。 */
  const showSaveSpinner = saveState.kind === 'saving' && props.showSaveSpinner !== false;
  /** 状态字段复用任务状态外观，行内类型和优先级共用通用下拉。 */
  const Select = props.colorized ? TaskManagementStatusSelect<T> : ZeusSelect<T>;

  useEffect(() => {
    if (saveState.kind === 'saving' || saveState.kind === 'error' || saveState.kind === 'conflict') return;
    setDisplayValue(props.value);
  }, [props.value, saveState.kind]);

  async function saveValue(value: T, expectedUpdatedAt: string): Promise<void> {
    desiredValueRef.current = value;
    setDisplayValue(value);
    setSaveState({ kind: 'saving' });
    try {
      const result = await props.onSave(value, expectedUpdatedAt);
      if (!result) {
        desiredValueRef.current = null;
        setDisplayValue(props.value);
        setSaveState({ kind: 'idle' });
        return;
      }
      if (result.kind === 'conflict') {
        setSaveState({ kind: 'conflict', latest: result.latest });
        return;
      }
      desiredValueRef.current = null;
      setSaveState({ kind: 'saved' });
    } catch (error) {
      setSaveState({ kind: 'error', message: taskEditErrorMessage(error, props.copy.saveFailed, props.copy === taskEditCopies['zh-CN'] ? 'zh-CN' : 'en') });
    }
  }

  function retrySave(): void {
    const desiredValue = desiredValueRef.current;
    if (!desiredValue) return;
    const expectedUpdatedAt = saveState.kind === 'conflict' ? (saveState.latest.updatedAt ?? '') : (props.task.updatedAt ?? '');
    if (!expectedUpdatedAt) return;
    void saveValue(desiredValue, expectedUpdatedAt);
  }

  function loadLatestValue(): void {
    desiredValueRef.current = null;
    setDisplayValue(props.value);
    setSaveState({ kind: 'idle' });
  }

  return (
    <span
      className={['task-immediate-select', showSaveSpinner ? 'is-saving' : '', props.className].filter(Boolean).join(' ')}
      aria-busy={saveState.kind === 'saving' || undefined}
      aria-describedby={saveState.kind === 'error' || saveState.kind === 'conflict' ? statusId : undefined}
    >
      <Select
        size="compact"
        ariaLabel={props.ariaLabel}
        value={displayValue}
        options={props.options}
        triggerIcon={props.triggerIcon}
        triggerClassName={props.colorized ? undefined : 'task-detail-property-trigger'}
        onChange={(value) => {
          const expectedUpdatedAt = props.task.updatedAt ?? '';
          if (value === props.value) return;
          if (!expectedUpdatedAt) {
            desiredValueRef.current = value;
            setDisplayValue(value);
            setSaveState({ kind: 'error', message: props.copy.saveFailed });
            return;
          }
          return saveValue(value, expectedUpdatedAt);
        }}
        disabled={props.disabled || saveState.kind === 'saving'}
        searchable={false}
      />
      {showSaveSpinner ? <TaskSaveSpinner /> : null}
      <TaskEditFeedback state={saveState} copy={props.copy} statusId={statusId} onRetry={retrySave} onLoadLatest={loadLatestValue} />
    </span>
  );
}

/** 移动通过共用表单提交；失败保留目标项目，不占用任务正文。 */
function TaskProjectMoveDialog(props: Pick<TaskDetailPaneContentProps, 'task' | 'projects' | 'language' | 'busy' | 'onUpdateTaskContent'> & { onClose(): void }) {
  /** 明确选定其他项目后才允许提交。 */
  const [projectId, setProjectId] = useState('');
  /** 保存期间禁止关闭和重复提交。 */
  const [saving, setSaving] = useState(false);
  /** 具体失败原因在选择器下展示。 */
  const [error, setError] = useState('');
  /** 跟随应用的语言设置。 */
  const zh = props.language === 'zh-CN';

  /** 保存沿用串行编辑队列；冲突和拒绝移动均保留当前表单。 */
  async function moveTask(): Promise<void> {
    if (saving || props.busy || !projectId || projectId === props.task.projectId) return;
    setSaving(true);
    setError('');
    try {
      const result = await props.onUpdateTaskContent(props.task.id, { projectId, expectedUpdatedAt: props.task.updatedAt ?? '' });
      if (result.kind === 'conflict') {
        setError(zh ? '任务已被修改，请检查最新内容后重新移动。' : 'The task changed. Review the latest content before moving again.');
      } else {
        props.onClose();
      }
    } catch (cause) {
      setError(
        cause instanceof ZeusApiError && cause.error === 'ZEUS_TASK_PROJECT_CHANGE_UNAVAILABLE'
          ? zh
            ? '此任务已有会话或执行资源，无法直接修改项目。请使用“复制任务”保留原任务的执行历史。'
            : 'This task has conversations or execution resources. Copy the task to preserve its history.'
          : taskEditErrorMessage(cause, zh ? '修改项目失败，请重试。' : 'Could not change the project. Try again.', zh ? 'zh-CN' : 'en'),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormDialog
      title={zh ? '移动任务' : 'Move task'}
      className="task-project-move-dialog"
      zh={zh}
      busy={saving || props.busy}
      submitLabel={zh ? '移动任务' : 'Move task'}
      submitDisabled={!projectId || projectId === props.task.projectId}
      onClose={props.onClose}
      onSubmit={(event) => {
        event.preventDefault();
        return moveTask();
      }}
    >
      <label>
        <span>{zh ? '目标项目' : 'Target project'}</span>
        <ZeusSelect
          size="regular"
          ariaLabel={zh ? '选择目标项目' : 'Choose target project'}
          value={projectId}
          options={[{ value: '', label: zh ? '选择项目' : 'Choose a project', disabled: true }, ...props.projects.filter((project) => project.id !== props.task.projectId).map((project) => ({ value: project.id, label: project.name }))]}
          searchPlaceholder={zh ? '搜索项目' : 'Search projects'}
          emptyLabel={zh ? '没有其他项目' : 'No other projects'}
          onChange={(value) => {
            setProjectId(value);
            setError('');
          }}
          disabled={props.busy || saving}
        />
      </label>
      {projectId ? (
        <p className="task-flow-context">
          {zh
            ? '移动后使用目标项目的新编号与初始状态，解除原项目内的父子和关联关系。子任务留在原项目。'
            : 'Moving assigns a new project number and initial status, and removes parent, child and related-task links. Child tasks stay in the original project.'}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="task-inline-edit-feedback is-error">
          {error}
        </p>
      ) : null}
    </FormDialog>
  );
}

/** 展示任务详情及其内容、项目和执行操作。 */
export function TaskDetailPaneContent(props: TaskDetailPaneContentProps) {
  /** 登录验证控制所有禅道操作，不因旧任务含关联就展示入口。 */
  const zentaoInstances = useZentaoInstances(props.zentaoClient);
  /** 从任务来源上下文读取的受控关联。 */
  const zentaoLink = readTaskZentaoLink(props.task);
  /** 仅对当前已登录实例显示任务操作。 */
  const zentaoAvailable = zentaoInstances.length > 0 && (!zentaoLink || zentaoInstances.some((instance) => instance.id === zentaoLink.instanceId));
  /** 手动同步弹窗的打开状态。 */
  const [zentaoSyncOpen, setZentaoSyncOpen] = useState(false);
  /** 工时弹窗的打开状态。 */
  const [zentaoEffortOpen, setZentaoEffortOpen] = useState(false);
  /** 项目移动只在任务菜单明确选择后进入表单。 */
  const [projectMoveOpen, setProjectMoveOpen] = useState(false);
  useEffect(() => {
    if (!zentaoAvailable) {
      setZentaoSyncOpen(false);
      setZentaoEffortOpen(false);
    }
  }, [zentaoAvailable]);
  const zh = props.language === 'zh-CN';
  const editCopy = taskEditCopies[props.language];
  const managementStatus = resolveTaskManagementStatus(props.task);
  /** 会话按创建顺序展示任务的发展时间线，不重复平铺附带侧边栏会话。 */
  const conversations = filterOutAttachedSideConversations(props.conversations).sort(compareConversationCreatedAsc);
  /** 重试仍进入原推送流程，避免产生第二套提交状态。 */
  const pushLabel = props.pushState === 'checking' ? props.copy.taskActionChecking : props.pushState === 'error' ? props.copy.taskActionRetry : props.copy.pushNewConversation;
  const taskAttachments = parseTaskAttachments(props.task.sourceContextJson);
  /** 任务详情的所有正文与标签字段共用即时预览和场景清理。 */
  const previews = usePendingResourcePreviews(
    taskAttachments.map((attachment) => ({ id: attachment.path, name: attachment.name, kind: attachment.kind })),
    props.task.id,
  );
  /** 正文继续编辑，但任何字段保存都等待附件回写版本。 */
  const resourcesProcessing = previews.processing;
  /** 当前任务身份用于阻止旧任务的排队回执修改新详情。 */
  const latestTask = useRef(props.task);
  latestTask.current = props.task;

  const attachmentStatusId = `${useId()}-status`;
  /** 原生弹出层自动处理点击外部和 Escape，标识在多个详情入口间保持独立。 */
  const moreActionsId = useId();
  /** 进入原有交付或删除流程前先关闭低频操作弹出层。 */
  const moreActionsRef = useRef<HTMLElement | null>(null);
  const desiredAttachmentsRef = useRef<TaskAttachmentReference[]>(taskAttachments.map(toPersistedTaskAttachment));
  const attachmentPasteRetryRef = useRef<(() => Promise<void>) | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const [attachmentSaveState, setAttachmentSaveState] = useState<TaskFieldSaveState>({ kind: 'idle' });
  const [undoAttachment, setUndoAttachment] = useState<TaskAttachmentView | null>(null);
  const [relationshipSaveState, setRelationshipSaveState] = useState<TaskFieldSaveState>({ kind: 'idle' });
  /** Escape 优先关闭当前操作层，避免外层任务弹窗同时关闭。 */
  function closeMoreActionsOnEscape(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'Escape' || !moreActionsRef.current?.matches(':popover-open')) return;
    event.preventDefault();
    event.stopPropagation();
    moreActionsRef.current.hidePopover();
  }
  useEffect(() => {
    setAttachmentSaveState({ kind: 'idle' });
    setUndoAttachment(null);
    setRelationshipSaveState({ kind: 'idle' });
    setProjectMoveOpen(false);
    moreActionsRef.current?.hidePopover();
    attachmentPasteRetryRef.current = null;
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
  }, [props.task.id]);
  useEffect(() => {
    if (resourcesProcessing || attachmentSaveState.kind === 'saving' || attachmentSaveState.kind === 'error' || attachmentSaveState.kind === 'conflict') return;
    desiredAttachmentsRef.current = parseTaskAttachments(props.task.sourceContextJson).map(toPersistedTaskAttachment);
  }, [resourcesProcessing, attachmentSaveState.kind, props.task.id, props.task.updatedAt, props.task.sourceContextJson]);
  useEffect(
    () => () => {
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    },
    [],
  );
  const taskById = new Map(props.allTasks.map((task) => [task.id, task]));
  const directChildren = props.allTasks.filter((task) => task.parentTaskId === props.task.id).sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''));
  const relatedTasks = (props.task.relatedTaskIds ?? [])
    .map((taskId) => taskById.get(taskId))
    .filter((task): task is TaskRecord => Boolean(task))
    .sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''));
  const relatedCandidateTasks = props.allTasks.filter((task) => task.id !== props.task.id && !(props.task.relatedTaskIds ?? []).includes(task.id));
  const currentBranchTaskIds = new Set<string>([props.task.id]);
  let branchChanged = true;
  while (branchChanged) {
    branchChanged = false;
    for (const task of props.allTasks) {
      if (task.parentTaskId && currentBranchTaskIds.has(task.parentTaskId) && !currentBranchTaskIds.has(task.id)) {
        currentBranchTaskIds.add(task.id);
        branchChanged = true;
      }
    }
  }
  /** 父任务候选只排除当前子树，循环和同项目约束由服务端统一校验。 */
  const validParentTasks = props.allTasks.filter((task) => task.projectId === props.task.projectId && !currentBranchTaskIds.has(task.id));
  let currentTaskDepth = 1;
  let currentParentTaskId = props.task.parentTaskId ?? null;
  const visitedParentTaskIds = new Set<string>();
  while (currentParentTaskId && !visitedParentTaskIds.has(currentParentTaskId)) {
    visitedParentTaskIds.add(currentParentTaskId);
    currentTaskDepth += 1;
    currentParentTaskId = taskById.get(currentParentTaskId)?.parentTaskId ?? null;
  }

  async function saveRelationships(input: Omit<UpdateTaskRelationshipsRequest, 'expectedUpdatedAt'>): Promise<void> {
    const expectedUpdatedAt = props.task.updatedAt ?? '';
    if (!expectedUpdatedAt) {
      setRelationshipSaveState({ kind: 'error', message: editCopy.saveFailed });
      return;
    }
    setRelationshipSaveState({ kind: 'saving' });
    try {
      const result = await props.onUpdateRelationships(props.task.id, { ...input, expectedUpdatedAt });
      setRelationshipSaveState(result.kind === 'conflict' ? { kind: 'conflict', latest: result.latest } : { kind: 'saved' });
    } catch (error) {
      const relationshipMessage =
        error instanceof ZeusApiError && error.error === 'ZEUS_TASK_PARENT_CYCLE' ? (zh ? '不能把当前任务移动到它自己下面。' : 'A task cannot be moved below itself.') : taskEditErrorMessage(error, editCopy.saveFailed, zh ? 'zh-CN' : 'en');
      setRelationshipSaveState({ kind: 'error', message: relationshipMessage });
    }
  }

  /** 保存集中在一个队列里，版本校验与冲突处理保持原契约。 */
  async function saveAttachmentReferences(attachments: TaskAttachmentReference[], expectedUpdatedAt: string): Promise<TaskEditResult | null> {
    if (!expectedUpdatedAt) {
      setAttachmentSaveState({ kind: 'error', message: editCopy.saveFailed });
      return null;
    }
    /** 记录本次目标，后续粘贴基于它合并，避免覆盖先到的附件。 */
    desiredAttachmentsRef.current = attachments;
    /** 固定此次授权操作的任务，不跟随之后切换的详情。 */
    const taskId = props.task.id;
    setAttachmentSaveState({ kind: 'saving' });
    try {
      // 工作区已有按任务串行队列和本地版本接续，详情不再另建一层队列。
      const result = await props.onUpdateTaskContent(taskId, { expectedUpdatedAt, attachments });
      if (latestTask.current.id !== taskId) return null;
      if (result.kind === 'conflict') {
        setAttachmentSaveState({ kind: 'conflict', latest: result.latest });
        return result;
      }
      setAttachmentSaveState({ kind: 'saved' });
      return result;
    } catch (error) {
      if (latestTask.current.id === taskId) setAttachmentSaveState({ kind: 'error', message: taskEditErrorMessage(error, editCopy.saveFailed, zh ? 'zh-CN' : 'en') });
      return null;
    }
  }

  function taskPasteErrorMessage(failedCount?: number): string {
    if (failedCount && failedCount > 0) {
      return zh ? `${failedCount} 个粘贴资源读取失败，请重试。` : `${failedCount} pasted resource(s) could not be read. Try again.`;
    }
    return zh ? '无法添加粘贴的附件。请使用“添加附件”选择文件。' : 'The pasted attachment could not be added. Use Add attachment to select the file.';
  }

  /** 导入当前字段资源，取消的快捷键兜底不再写入任务或显示失败。 */
  async function pasteTaskDetailResources(field: TaskAttachmentField, request: TaskAttachmentPasteRequest): Promise<TaskAttachmentPasteResult> {
    /** 用户主动重试属于新操作，不沿用已结束的快捷键身份。 */
    const retryOperation = async () => {
      await pasteTaskDetailResources(field, { ...request, isCurrent: undefined });
    };
    let additions: TaskAttachmentCandidate[] = [];
    let failedCount = 0;
    /** 部分成功时仍显示失败项的读取或保存原因。 */
    let failureMessage: string | undefined;
    let text = request.plainText;
    let nativeReadFailed = false;

    /** 卡片先出现，保持到文件授权和任务记录保存都结束。 */
    const pending = previews.begin(request.files, request.plainText, field);
    try {
      if (request.files.length === 0 && request.readNativeClipboard && props.onReadClipboardResources) {
        try {
          const nativeResult = await props.onReadClipboardResources();
          if (!pending.current()) return {};
          additions = nativeResult.resources;
          // 剪贴板正文已经被附件消费时，只补回剩余说明文字；没有附件才回填整段粘贴原文。
          text = additions.length > 0 ? nativeResult.text : nativeResult.text || text;
        } catch {
          nativeReadFailed = true;
        }
      }

      // 普通 paste 可以在系统读取期间到达；成功或失败的旧回执均不得重复操作任务。
      if (!pending.current() || request.isCurrent?.() === false) return {};

      if (additions.length === 0 && request.files.length > 0) {
        if (!props.onAuthorizeFiles) throw new Error('Task attachment authorization is unavailable.');
        const result = await props.onAuthorizeFiles(request.files, 'paste');
        if (!pending.current()) return {};
        additions = result.resources;
        failedCount = result.failedCount;
        failureMessage = result.failureMessage;
        text = result.text ?? clipboardTextAfterResources(text, additions);
      }

      if (additions.length === 0 && text.length >= PENDING_RESOURCE_LONG_TEXT_THRESHOLD) {
        if (!props.onMaterializeResources) throw new Error('Task attachment materialization is unavailable.');
        additions = await props.onMaterializeResources([{ name: 'Pasted text.txt', type: 'text/plain', text, kind: 'pasted_text' }]);
        if (!pending.current()) return {};
        if (additions.length === 0) throw new Error('Task attachment materialization returned no resource.');
        text = '';
      }

      if (additions.length === 0) {
        if (failedCount > 0 || request.files.length > 0 || (nativeReadFailed && !text)) {
          attachmentPasteRetryRef.current = retryOperation;
          setAttachmentSaveState({
            kind: 'error',
            message: failureMessage || taskPasteErrorMessage(failedCount || request.files.length),
          });
          return {};
        }
        attachmentPasteRetryRef.current = null;
        setAttachmentSaveState({ kind: 'idle' });
        return { insertText: text };
      }

      const nextAttachments = mergeTaskAttachments(
        desiredAttachmentsRef.current,
        additions.map((attachment) => ({ ...attachment, field })),
      );
      const result = await saveAttachmentReferences(nextAttachments, props.task.updatedAt ?? '');
      if (!pending.current()) return {};
      if (!result) {
        attachmentPasteRetryRef.current = null;
        return {};
      }
      if (result.kind === 'conflict') {
        attachmentPasteRetryRef.current = null;
        return { updatedAt: result.latest.updatedAt };
      }

      pending.complete(
        additions.map((attachment) => ({ id: attachment.path, name: attachment.name, kind: attachment.kind })),
        failedCount,
      );
      if (failedCount > 0) {
        attachmentPasteRetryRef.current = retryOperation;
        setAttachmentSaveState({
          kind: 'error',
          message: [taskPasteErrorMessage(failedCount), failureMessage].filter(Boolean).join('\n'),
        });
      } else {
        attachmentPasteRetryRef.current = null;
      }
      /** 有待重试的失败项时先不写回正文，重试成功后再插入，避免同一段文字进入两次。 */
      return { updatedAt: result.task.updatedAt, ...(failedCount === 0 && text ? { insertText: text } : {}) };
    } catch (error) {
      if (!pending.current()) return {};
      if (request.files.length === 0 && request.plainText.length >= PENDING_RESOURCE_LONG_TEXT_THRESHOLD && additions.length === 0) {
        // 物化失败时保留原文，不让重试再重复插入同一段文字。
        attachmentPasteRetryRef.current = null;
        setAttachmentSaveState({
          kind: 'error',
          message: taskEditErrorMessage(error, taskPasteErrorMessage(), zh ? 'zh-CN' : 'en'),
        });
        return { insertText: request.plainText };
      }
      const resourceLikePaste = request.files.length > 0 || text.length >= PENDING_RESOURCE_LONG_TEXT_THRESHOLD;
      if (!resourceLikePaste && request.plainText) {
        attachmentPasteRetryRef.current = null;
        setAttachmentSaveState({ kind: 'idle' });
        return { insertText: request.plainText };
      }
      attachmentPasteRetryRef.current = retryOperation;
      setAttachmentSaveState({
        kind: 'error',
        message: taskEditErrorMessage(error, taskPasteErrorMessage(), zh ? 'zh-CN' : 'en'),
      });
      return {};
    } finally {
      pending.finish();
    }
  }

  async function removeAttachment(path: string): Promise<void> {
    const removed = taskAttachments.find((attachment) => attachment.path === path);
    if (!removed) return;
    const nextAttachments = taskAttachments.filter((attachment) => attachment.path !== path).map(toPersistedTaskAttachment);
    const result = await saveAttachmentReferences(nextAttachments, props.task.updatedAt ?? '');
    if (result?.kind !== 'updated') return;
    setUndoAttachment(removed);
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => setUndoAttachment(null), 8000);
  }

  async function restoreRemovedAttachment(): Promise<void> {
    if (!undoAttachment) return;
    const nextAttachments = mergeTaskAttachments(taskAttachments, [undoAttachment]);
    const result = await saveAttachmentReferences(nextAttachments, props.task.updatedAt ?? '');
    if (result?.kind !== 'updated') return;
    setUndoAttachment(null);
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
  }

  function retryAttachmentSave(): void {
    if (attachmentPasteRetryRef.current) {
      void attachmentPasteRetryRef.current();
      return;
    }
    const expectedUpdatedAt = attachmentSaveState.kind === 'conflict' ? (attachmentSaveState.latest.updatedAt ?? '') : (props.task.updatedAt ?? '');
    void saveAttachmentReferences(desiredAttachmentsRef.current, expectedUpdatedAt);
  }

  function loadLatestAttachments(): void {
    desiredAttachmentsRef.current = taskAttachments.map(toPersistedTaskAttachment);
    attachmentPasteRetryRef.current = null;
    setAttachmentSaveState({ kind: 'idle' });
  }

  const taskPriority = props.task.priority ?? 'p3';
  const priorityOptions: ReadonlyArray<{ value: string; label: string; disabled?: boolean }> = isTaskPriority(taskPriority)
    ? props.priorityOptions
    : [{ value: taskPriority, label: `${taskPriority.toUpperCase()} (${zh ? '历史值' : 'legacy'})`, disabled: true }, ...props.priorityOptions];
  const taskTypeOptions: ReadonlyArray<{ value: TaskType; label: string }> = taskTypes.map((taskType) => ({ value: taskType, label: formatTaskType(taskType, props.language) }));
  const typedContentFields: TaskTypedContentField[] =
    props.task.taskType === 'defect'
      ? [
          {
            key: 'defect-current-state',
            field: 'defectCurrentState',
            label: zh ? '现状' : 'Current state',
            value: props.task.defectCurrentState ?? '',
            buildPatch: (defectCurrentState) => ({ defectCurrentState }),
            valueFromTask: (task) => task.defectCurrentState ?? '',
          },
          {
            key: 'defect-expected-outcome',
            field: 'defectExpectedOutcome',
            label: zh ? '预期' : 'Expected outcome',
            value: props.task.defectExpectedOutcome ?? '',
            buildPatch: (defectExpectedOutcome) => ({ defectExpectedOutcome }),
            valueFromTask: (task) => task.defectExpectedOutcome ?? '',
          },
          {
            key: 'defect-reproduction-steps',
            field: 'defectReproductionSteps',
            label: zh ? '复现步骤' : 'Reproduction steps',
            value: props.task.defectReproductionSteps ?? '',
            buildPatch: (defectReproductionSteps) => ({ defectReproductionSteps }),
            valueFromTask: (task) => task.defectReproductionSteps ?? '',
          },
        ]
      : props.task.taskType === 'optimization'
        ? [
            {
              key: 'optimization-current-state',
              field: 'optimizationCurrentState',
              label: zh ? '现状' : 'Current state',
              value: props.task.optimizationCurrentState ?? '',
              buildPatch: (optimizationCurrentState) => ({ optimizationCurrentState }),
              valueFromTask: (task) => task.optimizationCurrentState ?? '',
            },
            {
              key: 'optimization-expected-outcome',
              field: 'optimizationExpectedOutcome',
              label: zh ? '预期' : 'Expected outcome',
              value: props.task.optimizationExpectedOutcome ?? '',
              buildPatch: (optimizationExpectedOutcome) => ({ optimizationExpectedOutcome }),
              valueFromTask: (task) => task.optimizationExpectedOutcome ?? '',
            },
          ]
        : [
            {
              key: 'requirement-description',
              field: 'description',
              label: props.task.taskType === 'task' ? (zh ? '任务描述' : 'Task description') : zh ? '需求描述' : 'Requirement description',
              value: props.task.description ?? '',
              buildPatch: (description) => ({ description }),
              valueFromTask: (task) => task.description ?? '',
            },
          ];

  /** 任务正文完整展开，复用原有编辑和附件入口。 */
  const taskOverview = (
    <div className="task-detail-overview">
      {typedContentFields.map((field) => (
        <section key={field.key} className="task-detail-block task-detail-request-block" aria-label={field.label}>
          <span className="task-detail-section-heading">
            <strong>{field.label}</strong>
          </span>
          <TaskDetailFieldAttachments
            zh={zh}
            field={field.field}
            attachments={taskAttachments}
            pendingResources={previews.pendingResources}
            copy={props.copy}
            editCopy={editCopy}
            disabled={props.busy || resourcesProcessing || attachmentSaveState.kind === 'saving'}
            onRemove={(path) => removeAttachment(path)}
            onLoadPreview={props.onLoadAttachmentPreview}
            onOpenAttachment={props.onOpenAttachment}
          />
          <InlineTaskTextField
            resourcesProcessing={resourcesProcessing}
            task={props.task}
            label={`${zh ? '编辑' : 'Edit'}${zh ? '' : ' '}${field.label}`}
            value={field.value}
            display={<span className={`task-detail-request-text zeus-fidelity-text${field.value ? '' : ' task-inline-edit-empty'}`}>{field.value || (zh ? '点击补充' : 'Click to add details')}</span>}
            multiline
            copy={editCopy}
            disabled={props.busy}
            buildPatch={field.buildPatch}
            valueFromTask={field.valueFromTask}
            onSave={(input) => props.onUpdateTaskContent(props.task.id, input)}
            onPasteResources={(request) => pasteTaskDetailResources(field.field, request)}
          />
        </section>
      ))}
      <TaskNoteSection {...props} attachments={taskAttachments} editCopy={editCopy} />
    </div>
  );

  return (
    <section className="product-drawer-pane task-detail-pane-content task-detail-pane-shell" aria-label={props.task.title}>
      {zentaoAvailable && zentaoSyncOpen ? (
        <ZentaoPushModal open instances={zentaoInstances} language={props.language} client={props.zentaoClient} task={props.task} onUpdated={(task) => props.onZentaoTaskUpdated?.(task)} onClose={() => setZentaoSyncOpen(false)} />
      ) : null}
      {zentaoAvailable && zentaoEffortOpen && props.zentaoClient && zentaoLink?.kind === 'task' ? (
        <ZentaoEffortModal language={props.language} client={props.zentaoClient} task={props.task} onClose={() => setZentaoEffortOpen(false)} />
      ) : null}
      {projectMoveOpen ? (
        <TaskProjectMoveDialog key={props.task.id} task={props.task} projects={props.projects} language={props.language} busy={props.busy} onUpdateTaskContent={props.onUpdateTaskContent} onClose={() => setProjectMoveOpen(false)} />
      ) : null}
      <header className="task-detail-header">
        <div className="task-detail-titlebar">
          <span className="task-detail-title">
            <InlineTaskTextField
              resourcesProcessing={resourcesProcessing}
              task={props.task}
              label={editCopy.editTitle}
              value={props.task.title}
              display={<strong>{props.task.title}</strong>}
              required
              copy={editCopy}
              disabled={props.busy}
              buildPatch={(title) => ({ title: title.trim() })}
              valueFromTask={(task) => task.title}
              onSave={(input) => props.onUpdateTaskContent(props.task.id, input)}
            />
          </span>
          <span className="task-detail-header-status">
            <TaskImmediateSelect
              task={props.task}
              value={managementStatus}
              options={props.statusDefinitions.map((status) => ({
                value: status.id,
                label: props.statusLabels[status.id] ?? status.id,
                color: status.color,
              }))}
              colorized
              showSaveSpinner={false}
              ariaLabel={props.copy.detailStatusSelectAria}
              copy={editCopy}
              disabled={props.busy}
              onSave={(status, expectedUpdatedAt) => props.onManagementStatusChange(props.task.id, status, expectedUpdatedAt)}
            />
          </span>
          <div className="task-detail-header-actions" aria-label={props.copy.primaryActionsTitle} onKeyDown={closeMoreActionsOnEscape}>
            <Button
              variant="primary"
              size="compact"
              busy={props.pushState === 'checking'}
              disabled={props.busy || props.terminalReadOnly}
              title={props.terminalReadOnly ? props.copy.taskActionTerminalHelp : undefined}
              onClick={() => props.onPushNewConversation(props.task.id)}
            >
              {pushLabel}
            </Button>
            <Button variant="secondary" size="compact" className="task-detail-more-trigger" popoverTarget={moreActionsId} aria-label={zh ? '更多任务操作' : 'More task actions'} data-icon-tooltip={zh ? '更多任务操作' : 'More task actions'}>
              <DotsThreeIcon size={22} weight="bold" aria-hidden="true" />
            </Button>
            <section
              ref={moreActionsRef}
              id={moreActionsId}
              popover="auto"
              className="task-detail-more-popover"
              aria-label={zh ? '更多任务操作' : 'More task actions'}
              onToggle={(event) => {
                // 展开后从首个可用操作开始键盘导航，收起时由原生弹出层恢复焦点。
                if (event.newState === 'open') moreActionsRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
              }}
            >
              {props.onOpenCodeDelivery ? (
                <Button
                  variant="secondary"
                  size="regular"
                  onClick={() => {
                    moreActionsRef.current?.hidePopover();
                    return props.onOpenCodeDelivery?.(props.task.id);
                  }}
                  busy={props.busy}
                >
                  <GitBranchIcon size={16} aria-hidden="true" />
                  {zh ? '代码交付…' : 'Code delivery…'}
                </Button>
              ) : null}
              {zentaoAvailable ? (
                <Button
                  variant="secondary"
                  size="regular"
                  onClick={() => {
                    moreActionsRef.current?.hidePopover();
                    setZentaoSyncOpen(true);
                  }}
                  disabled={props.busy}
                >
                  {zh ? '同步到禅道…' : 'Sync to ZenTao…'}
                </Button>
              ) : null}
              {zentaoAvailable && zentaoLink?.kind === 'task' ? (
                <Button
                  variant="secondary"
                  size="regular"
                  onClick={() => {
                    moreActionsRef.current?.hidePopover();
                    setZentaoEffortOpen(true);
                  }}
                  disabled={props.busy}
                >
                  {zh ? '禅道工时…' : 'ZenTao hours…'}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="regular"
                onClick={() => {
                  moreActionsRef.current?.hidePopover();
                  setProjectMoveOpen(true);
                }}
                disabled={props.busy}
              >
                <FolderOpenIcon size={16} aria-hidden="true" />
                {zh ? '移动到其他项目…' : 'Move to another project…'}
              </Button>
              <Button
                data-busy-behavior="background"
                variant="secondary"
                size="regular"
                onClick={() => {
                  moreActionsRef.current?.hidePopover();
                  return props.onCopyTask(props.task);
                }}
                disabled={props.busy}
              >
                <CopySimpleIcon size={16} aria-hidden="true" />
                {zh ? '复制任务…' : 'Copy task…'}
              </Button>
              <Button
                variant="danger"
                size="regular"
                onClick={() => {
                  moreActionsRef.current?.hidePopover();
                  return props.onDeleteTask(props.task.id);
                }}
                disabled={props.busy}
              >
                <TrashIcon size={16} aria-hidden="true" />
                {zh ? '删除任务…' : 'Delete task…'}
              </Button>
            </section>
          </div>
        </div>
      </header>

      <div className="task-detail-layout">
        {/* 正文依次展示说明、属性和关系，右侧保留完整事件历史。 */}
        <div className="task-detail-body">
          <section className="task-detail-requirements" aria-label={zh ? '任务说明' : 'Requirements'}>
            {taskOverview}
          </section>
          {props.deliverableClient ? (
            <TaskDetailDeliverables
              key={props.task.id}
              taskId={props.task.id}
              client={props.deliverableClient}
              language={props.language}
              revision={props.events[0]?.id ?? props.task.updatedAt}
              readOnly={props.terminalReadOnly}
              subscribe={props.subscribeTaskWork}
              onOpenConversation={(conversationId) => props.onOpenConversation(props.task.id, conversationId)}
            />
          ) : null}
          <section className="task-detail-block" aria-label={props.copy.conversationsTitle} aria-busy={props.conversationsLoading}>
            <h2 className="task-detail-section-heading">{props.copy.conversationsTitle}</h2>
            {props.conversationsError ? (
              <div role="alert" className="task-inline-edit-feedback is-error">
                {props.conversationsError}
                <Button variant="secondary" size="compact" disabled={props.conversationsLoading} onClick={() => props.onReloadConversations(props.task.id)}>
                  {props.copy.retryConversationLoad}
                </Button>
              </div>
            ) : null}
            {conversations.length ? (
              <ul className="task-detail-linked-list">
                {conversations.map((conversation) => (
                  <li key={conversation.id}>
                    <Button unstyled type="button" className="task-detail-linked-task" onClick={() => props.onOpenConversation(props.task.id, conversation.id)}>
                      <span>{conversation.title}</span>
                      {conversation.archived ? <small>{props.copy.archivedConversation}</small> : null}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : props.conversationsLoading ? (
              <p role="status">{props.copy.conversationLoading}</p>
            ) : !props.conversationsError ? (
              <p>{props.copy.conversationEmptyTitle}</p>
            ) : null}
          </section>
          <section className="task-detail-attributes" aria-label={props.copy.metadataTitle}>
            <h2 className="task-detail-attributes-title">{props.copy.metadataTitle}</h2>
            <div className="task-detail-attribute task-detail-inline-select">
              <span className="task-detail-attribute-label">{zh ? '类型' : 'Type'}</span>
              <TaskImmediateSelect
                task={props.task}
                value={props.task.taskType}
                options={taskTypeOptions}
                ariaLabel={zh ? '修改任务类型' : 'Change task type'}
                copy={editCopy}
                disabled={props.busy}
                onSave={(taskType, expectedUpdatedAt) => props.onUpdateTaskContent(props.task.id, { expectedUpdatedAt, taskType })}
              />
            </div>
            <div className="task-detail-attribute task-detail-inline-select">
              <span className="task-detail-attribute-label">{props.copy.priorityLabel ?? (zh ? '优先级' : 'Priority')}</span>
              <TaskImmediateSelect
                task={props.task}
                value={taskPriority}
                options={priorityOptions}
                ariaLabel={zh ? '修改任务优先级' : 'Change task priority'}
                copy={editCopy}
                disabled={props.busy}
                onSave={(priority, expectedUpdatedAt) =>
                  isTaskPriority(priority) ? props.onUpdateTaskContent(props.task.id, { expectedUpdatedAt, priority }) : Promise.reject(new Error(zh ? '无效的任务优先级。' : 'Invalid task priority.'))
                }
              />
            </div>
            <div className="task-detail-attribute task-detail-deadline" aria-label={zh ? '截止时间' : 'Deadline'}>
              <span className="task-detail-attribute-label">{zh ? '截止时间' : 'Deadline'}</span>
              <TaskDeadlineEditor key={props.task.id} task={props.task} language={props.language} disabled={props.busy} onSave={(deadline, expectedUpdatedAt) => props.onUpdateTaskContent(props.task.id, { deadline, expectedUpdatedAt })} />
            </div>
            <div className="task-detail-labels" aria-label={zh ? '任务标签' : 'Task tags'}>
              <span className="task-detail-attribute-label">{zh ? '标签' : 'Tags'}</span>
              <div className="task-detail-tag-value">
                <TaskDetailFieldAttachments
                  zh={zh}
                  field="tags"
                  attachments={taskAttachments}
                  pendingResources={previews.pendingResources}
                  copy={props.copy}
                  editCopy={editCopy}
                  disabled={props.busy || resourcesProcessing || attachmentSaveState.kind === 'saving'}
                  onRemove={(path) => removeAttachment(path)}
                  onLoadPreview={props.onLoadAttachmentPreview}
                  onOpenAttachment={props.onOpenAttachment}
                />
                <InlineTaskTextField
                  resourcesProcessing={resourcesProcessing}
                  task={props.task}
                  label={editCopy.editTags}
                  value={taskTagsDraft(props.task.tags)}
                  display={
                    props.task.tags && props.task.tags.length > 0 ? (
                      <span className="task-detail-tag-list">
                        {props.task.tags.map((tag) => (
                          <span key={tag}>{tag}</span>
                        ))}
                      </span>
                    ) : (
                      <span className="task-inline-edit-empty">{editCopy.noTags}</span>
                    )
                  }
                  copy={editCopy}
                  disabled={props.busy}
                  enterSeparates
                  buildPatch={(tags) => ({ tags: normalizeTaskTagsInput(tags) })}
                  valueFromTask={(task) => taskTagsDraft(task.tags)}
                  onSave={(input) => props.onUpdateTaskContent(props.task.id, input)}
                  onPasteResources={(request) => pasteTaskDetailResources('tags', request)}
                />
              </div>
            </div>
            <dl className="task-detail-provenance">
              <div>
                <dt>{zh ? '项目' : 'Project'}</dt>
                <dd>{props.projects.find((project) => project.id === props.task.projectId)?.name ?? props.task.projectId}</dd>
              </div>
              <div>
                <dt>{props.copy.sourceLabel ?? (zh ? '来源' : 'Source')}</dt>
                <dd>{formatTaskSource(props.task, props.copy.sourceLabels)}</dd>
              </div>
              <div>
                <dt>{props.copy.updatedAtLabel ?? (zh ? '更新于' : 'Updated')}</dt>
                <dd>
                  <time dateTime={props.task.updatedAt ?? undefined}>{formatTaskUpdatedAt(props.task.updatedAt, props.copy.updatedAtMissing ?? (zh ? '未记录' : 'Not recorded'))}</time>
                </dd>
              </div>
            </dl>
          </section>
          <section className="task-detail-relations" aria-label={zh ? '任务关系' : 'Task relationships'}>
            <header className="task-detail-relations-heading">
              <h2>{zh ? '任务关系' : 'Relationships'}</h2>
              <div className="task-detail-relations-actions">
                <ZeusSelect
                  className="task-detail-inline-select task-detail-link-picker"
                  triggerClassName="task-detail-property-trigger"
                  size="compact"
                  ariaLabel={zh ? '关联任务' : 'Link a task'}
                  value=""
                  triggerLabel={zh ? '关联任务' : 'Link task'}
                  triggerIcon={<LinkSimpleIcon size={14} aria-hidden="true" />}
                  options={relatedCandidateTasks.map((task) => ({ value: task.id, label: `${task.taskCode ?? task.id} · ${task.title}` }))}
                  searchPlaceholder={zh ? '搜索任务' : 'Search tasks'}
                  emptyLabel={zh ? '没有可关联的任务' : 'No tasks available to link'}
                  popoverMinWidth={300}
                  onChange={(taskId) => saveRelationships({ relatedTaskIds: [...(props.task.relatedTaskIds ?? []), taskId] })}
                  disabled={props.busy || relationshipSaveState.kind === 'saving'}
                />
                <Button className="task-detail-text-action" variant="secondary" size="compact" onClick={() => props.onCreateChild(props.task.id)} disabled={props.busy}>
                  <PlusIcon size={14} aria-hidden="true" />
                  {zh ? '子任务' : 'Subtask'}
                </Button>
              </div>
            </header>
            <div className="task-detail-parent">
              <small>{zh ? '父任务' : 'Parent'}</small>
              <ZeusSelect
                className="task-detail-inline-select"
                triggerClassName="task-detail-property-trigger"
                size="compact"
                ariaLabel={zh ? '更换父任务' : 'Change parent task'}
                value={props.task.parentTaskId ?? ''}
                options={[{ value: '', label: zh ? '根任务' : 'Root task' }, ...validParentTasks.map((task) => ({ value: task.id, label: `${task.taskCode ?? task.id} · ${task.title}` }))]}
                searchPlaceholder={zh ? '搜索任务' : 'Search tasks'}
                popoverMinWidth={300}
                onChange={(parentTaskId) => saveRelationships({ parentTaskId: parentTaskId || null })}
                disabled={props.busy || relationshipSaveState.kind === 'saving'}
              />
              {currentTaskDepth > 1 ? <small>{zh ? `第 ${currentTaskDepth} 级` : `Level ${currentTaskDepth}`}</small> : null}
            </div>
            {directChildren.length > 0 ? (
              <div className="task-detail-linked-group">
                <h3>
                  {zh ? '子任务' : 'Subtasks'} <small>{directChildren.length}</small>
                </h3>
                <ul className="task-detail-linked-list">
                  {directChildren.map((task) => (
                    <li key={task.id}>
                      <Button
                        data-busy-behavior="background"
                        unstyled
                        type="button"
                        className="task-detail-linked-task"
                        onClick={() => props.onOpenRelatedTask(task.id)}
                        aria-label={zh ? `打开任务详情：${task.title}` : `Open task details: ${task.title}`}
                      >
                        <small>{task.taskCode ?? task.id}</small>
                        <span>{task.title}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {relatedTasks.length > 0 ? (
              <div className="task-detail-linked-group">
                <h3>
                  {zh ? '关联任务' : 'Linked tasks'} <small>{relatedTasks.length}</small>
                </h3>
                <ul className="task-detail-linked-list">
                  {relatedTasks.map((task) => (
                    <li key={task.id}>
                      <Button
                        data-busy-behavior="background"
                        unstyled
                        type="button"
                        className="task-detail-linked-task"
                        onClick={() => props.onOpenRelatedTask(task.id)}
                        aria-label={zh ? `打开任务详情：${task.title}` : `Open task details: ${task.title}`}
                      >
                        <small>{task.taskCode ?? task.id}</small>
                        <span>{task.title}</span>
                      </Button>
                      <Button
                        className="task-detail-unlink"
                        variant="secondary"
                        size="compact"
                        aria-label={zh ? `解除关联：${task.title}` : `Unlink task: ${task.title}`}
                        title={zh ? '解除关联' : 'Unlink task'}
                        onClick={() => saveRelationships({ relatedTaskIds: (props.task.relatedTaskIds ?? []).filter((taskId) => taskId !== task.id) })}
                        disabled={props.busy || relationshipSaveState.kind === 'saving'}
                      >
                        <XIcon size={14} aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <TaskEditFeedback state={relationshipSaveState} copy={editCopy} statusId={`${attachmentStatusId}-relationships`} />
          </section>
        </div>
        <aside className="task-detail-activity" aria-label={props.copy.eventsTitle} tabIndex={0}>
          <section className="task-detail-block task-detail-events" aria-label={props.copy.eventsTitle}>
            <header className="task-detail-section-heading">
              <strong>{props.copy.eventsTitle}</strong>
              <small>{props.events.length}</small>
            </header>
            {props.events.length === 0 ? (
              <p>{props.copy.noEvents}</p>
            ) : (
              <ol className="task-detail-event-list">
                {/* 直接展示已加载的完整历史，数量必须与标题计数一致。 */}
                {props.events.map((event) => (
                  <li className="task-detail-event-row" key={event.id}>
                    <span>
                      <strong>{formatTaskEventTitle(event, props.language)}</strong>
                    </span>
                    <time dateTime={event.createdAt}>{formatTaskUpdatedAt(event.createdAt, props.copy.updatedAtMissing ?? (zh ? '未记录' : 'Not recorded'))}</time>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </aside>
      </div>
      {undoAttachment || attachmentSaveState.kind === 'saving' || attachmentSaveState.kind === 'error' || attachmentSaveState.kind === 'conflict' ? (
        <section className="task-detail-attachment-feedback" aria-live="polite" aria-busy={attachmentSaveState.kind === 'saving' || undefined}>
          {attachmentSaveState.kind === 'saving' ? <TaskSaveSpinner /> : null}
          {undoAttachment ? (
            <span className="task-detail-attachment-undo">
              <small role="status">{zh ? `已解除 ${undoAttachment.name} 的任务关联。` : `Removed ${undoAttachment.name} from this task.`}</small>
              <Button variant="secondary" size="compact" onClick={() => restoreRemovedAttachment()}>
                {editCopy.undoAttachment}
              </Button>
            </span>
          ) : null}
          <TaskEditFeedback state={attachmentSaveState} copy={editCopy} statusId={attachmentStatusId} onRetry={retryAttachmentSave} onLoadLatest={loadLatestAttachments} />
        </section>
      ) : null}
    </section>
  );
}

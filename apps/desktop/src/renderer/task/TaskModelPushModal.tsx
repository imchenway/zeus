import { contextCapacitySelectionAllowed, contextCapacitySelectionOptions, contextCapacitySelectionFromValue, contextCapacitySelectionValue } from '../session/contextCapacitySelection.js';
import { usePresenceOpen } from '../ui/MotionPresence.js';
import { BranchPicker } from '../git/GitRepositoryControls.js';
import { UnavailableTaskRepositories } from './TaskWorkspaceBranchList.js';
import { type Dispatch, type FormEvent, type SetStateAction, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatZeusDateTime,
  buildTaskPushLayout,
  type TaskPushContextConversationOption,
  type TaskPushConversationHistory,
  type TaskPushContextOption,
  type TaskPushMessageLayout,
  type TaskPushNoteOption,
  type TaskPushParentContextOption,
  type TaskPushPromptAttachment,
  type TaskPushPromptParentContext,
  type TaskPushPromptRelatedContext,
  type TaskPushRelatedContextOption,
  type TaskPushSupplementalAttachment,
} from '@zeus/shared';
import type { TaskRecord } from '../apiClient.js';
import { ConversationComposerAttachments } from '../session/ConversationComposerAttachments.js';
import { ConversationMarkdown } from '../session/ConversationMarkdown.js';
import { FileTypeIcon } from '../code/FileTypeIcon.js';
import { pendingResourceDisplayName } from '../ui/pendingResourcePolicy.js';
import type {
  CodexConversationCapabilities,
  CodexTaskPushCapabilities,
  NativeConversationAttachment,
  NativePermissionMode,
  NativeServiceTierSelection,
  TaskPushSupplementalAttachmentDraft,
  TaskPushSupplementalAttachmentInput,
  TaskWorkspaceIndexCollection,
} from '../session/sessionTypes.js';
import { useConversationInputResources } from '../session/useConversationInputResources.js';
import { ConversationPendingAttachmentImages } from '../session/ConversationResources.js';
import { normalizeServiceTierSelection, serviceTierOptions, selectionFromEffectiveServiceTier, serviceTierPickerValue } from '../session/serviceTierSelection.js';
import { hasAvailableConversationModel, resolveModelCapability } from '../session/modelSelection.js';
import { Button } from '../ui/Button.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { ZeusSelect } from '../ZeusSelect.js';
import { modelProviderOptionForRef, presentModelOptions } from '../modelOptionPresentation.js';
import { TaskPushSupplementalAttachmentCards } from './TaskPushSupplementalAttachmentCards.js';
import { SkillSelector } from '../features/skills/SkillSelector.js';
import { readSkillWorkflowDefault } from '../features/skills/skillWorkflowPreferences.js';
import type { CodexApiClient } from '../features/codex/codexApiClient.js';
import { browserProjectModelPreferenceStorage, readProjectModelPreferences, writeProjectModelPreferences } from '../session/projectModelPreferences.js';
import { Form } from '../ui/Form.js';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';

export interface TaskModelPushForm {
  /** 缺省使用模型默认，具体数值仅用于本次工作。 */
  contextCapacityTokens?: number | null;
  stageId?: string;
  model: string;
  effort: string;
  serviceTier: NativeServiceTierSelection;
  serviceTierDowngraded: boolean;
  workMode: 'default' | 'plan';
  permissionMode: NativePermissionMode;
  skillId: string;
  workspaceMode: 'direct' | 'worktree';
  /** 工作方式经过用户选择或来自项目记忆时，不再被后台发现覆盖。 */
  workspaceModeSelected?: boolean;
  /** 首次发现 Git 后固定默认方式，不因后台清单变空而静默切换成直接目录。 */
  workspaceModeResolved?: boolean;
  /** 已展示的仓库集合发生变化时，创建前要求用户核对新清单。 */
  repositorySelectionNeedsReview?: boolean;
  taskBranchMode: 'create' | 'existing';
  environmentId: string;
  directConcurrencyConfirmed: boolean;
  repositorySelections: Record<string, { sourceRef: string; branchName: string; includeLocalChanges: boolean }>;
  currentConversationIds: string[];
  /** 当前窗口的备注发送选择，不作为项目偏好保存。 */
  includeNote?: boolean;
  parentContextSelections: Record<string, { selected: boolean; conversationIds: string[]; attachmentKeys: string[] }>;
  relatedContextSelections: Record<string, { selected: boolean; conversationIds: string[]; attachmentKeys: string[] }>;
  supplementalInfo: string;
  supplementalAttachments: TaskPushSupplementalAttachmentDraft[];
}

export type TaskModelPushModalStatus = 'loading' | 'ready' | 'submitting' | 'error';

/** 入口只根据已读取的账号和项目目录选择下一步，不替换模型或启动执行。 */
export function resolveTaskModelPushEntry(capabilities: CodexConversationCapabilities, hasConfiguredProvider: boolean): 'confirmation' | 'choose' | 'custom' {
  if (hasAvailableConversationModel(capabilities)) return 'confirmation';
  return hasConfiguredProvider ? 'custom' : 'choose';
}

/** 项目内复用推送选项，不保存分支、历史会话、补充信息和并发确认。 */
export type TaskModelPushPreferences = Pick<TaskModelPushForm, 'model' | 'effort' | 'serviceTier' | 'workMode' | 'permissionMode'> & Partial<Pick<TaskModelPushForm, 'workspaceMode' | 'contextCapacityTokens' | 'skillId'>>;

type TaskPushRepositoryCapability = CodexTaskPushCapabilities['repositories'][number];
type TaskPushSourceRef = TaskPushRepositoryCapability['sourceRefs'][number];
type TaskPushContextCapability = CodexTaskPushCapabilities['parentContextOptions'][number] | CodexTaskPushCapabilities['relatedContextOptions'][number];
type TaskPushEnvironmentCapability = NonNullable<CodexTaskPushCapabilities['existingEnvironments']>[number];

interface TaskPushCommonSource {
  /** 分支树展示去掉完整引用命名空间后的名称。 */
  ref: string;
  label: string;
  kind: TaskPushSourceRef['kind'];
  group: string;
  refsByRepository: Record<string, string>;
}

/** 统一兼容混合版本运行服务缺失的可选上下文集合；模型与仓库等创建必需能力仍保持严格校验。 */
export function normalizeTaskModelPushCapabilities(capabilities: CodexTaskPushCapabilities): CodexTaskPushCapabilities {
  const normalizeContext = <T extends TaskPushContextCapability>(option: T): T => ({
    ...option,
    conversations: Array.isArray(option.conversations) ? option.conversations : [],
    attachments: Array.isArray(option.attachments) ? option.attachments : [],
  });
  return {
    ...capabilities,
    currentAttachmentOptions: Array.isArray(capabilities.currentAttachmentOptions) ? capabilities.currentAttachmentOptions : [],
    currentConversationOptions: Array.isArray(capabilities.currentConversationOptions) ? capabilities.currentConversationOptions : [],
    parentContextOptions: Array.isArray(capabilities.parentContextOptions) ? capabilities.parentContextOptions.map(normalizeContext) : [],
    relatedContextOptions: Array.isArray(capabilities.relatedContextOptions) ? capabilities.relatedContextOptions.map(normalizeContext) : [],
    existingEnvironments: Array.isArray(capabilities.existingEnvironments) ? capabilities.existingEnvironments : [],
  };
}

function taskPushSourceIdentity(source: TaskPushSourceRef): string {
  return JSON.stringify([source.kind, source.kind === 'remote' ? source.group : '', source.label]);
}

/** 分支树使用短引用，表单通过原候选恢复完整引用。 */
function taskPushBranchRef(source: TaskPushSourceRef): string {
  return source.ref.replace(/^refs\/(?:heads|remotes)\//u, '');
}

/** 只聚合每个仓库都唯一存在的同来源分支，避免批量选择时猜测真实 Git 引用。 */
function resolveTaskPushCommonSources(repositories: TaskPushRepositoryCapability[]): TaskPushCommonSource[] {
  if (repositories.length < 2) return [];
  const sourcesByRepository = repositories.map((repository) => {
    const sourcesByIdentity = new Map<string, TaskPushSourceRef[]>();
    for (const source of repository.sourceRefs) {
      const key = taskPushSourceIdentity(source);
      const matches = sourcesByIdentity.get(key) ?? [];
      matches.push(source);
      sourcesByIdentity.set(key, matches);
    }
    return sourcesByIdentity;
  });
  const commonSources: TaskPushCommonSource[] = [];
  for (const [key, firstMatches] of sourcesByRepository[0] ?? []) {
    if (firstMatches.length !== 1) continue;
    const refsByRepository: Record<string, string> = {};
    let complete = true;
    for (let index = 0; index < repositories.length; index += 1) {
      const repository = repositories[index];
      const matches = sourcesByRepository[index]?.get(key);
      if (!repository || matches?.length !== 1) {
        complete = false;
        break;
      }
      refsByRepository[repository.id] = matches[0]!.ref;
    }
    if (!complete) continue;
    const source = firstMatches[0]!;
    commonSources.push({ ref: taskPushBranchRef(source), label: source.label, kind: source.kind, group: source.kind === 'remote' ? source.group : '', refsByRepository });
  }
  return commonSources.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'local' ? -1 : 1;
    return left.group.localeCompare(right.group) || left.label.localeCompare(right.label);
  });
}

export function taskPushEnvironmentLabel(environment: TaskPushEnvironmentCapability, zh: boolean, availableAfterStop = false): string {
  const branches = Array.from(new Set(environment.repositories.map((repository) => repository.branchName)));
  const branchLabel = branches.length === 1 ? branches[0]! : branches.join(zh ? '、' : ', ');
  const repositoryLabel = environment.repositories.length === 1 ? environment.repositories[0]!.repositoryName : zh ? `${environment.repositories.length} 个仓库` : `${environment.repositories.length} repositories`;
  const unavailableLabel = availableAfterStop
    ? zh
      ? ' · 停止后继续'
      : ' · continue after stop'
    : environment.unavailableReason === 'active_conversation'
      ? zh
        ? ' · 正有会话使用'
        : ' · active conversation'
      : environment.unavailableReason === 'closed_workspace'
        ? zh
          ? ' · 已部分关闭'
          : ' · partially closed'
        : '';
  return `${branchLabel} · ${repositoryLabel}${unavailableLabel}`;
}

/** 推送确认与待创建会话共用首发内容，备注参数由本次选择提供。 */
export function buildTaskModelPushLayout(
  task: Pick<TaskRecord, 'id' | 'taskCode' | 'title' | 'taskType' | 'description' | 'defectCurrentState' | 'defectExpectedOutcome' | 'defectReproductionSteps' | 'optimizationCurrentState' | 'optimizationExpectedOutcome' | 'tags'>,
  supplementalInfo: string,
  currentAttachments: TaskPushPromptAttachment[] = [],
  currentConversationHistory: TaskPushConversationHistory[] = [],
  parentContexts: TaskPushPromptParentContext[] = [],
  relatedContexts: TaskPushPromptRelatedContext[] = [],
  supplementalAttachments: TaskPushSupplementalAttachment[] = [],
  note?: TaskPushNoteOption,
): TaskPushMessageLayout {
  return buildTaskPushLayout({
    taskId: task.id,
    taskCode: task.taskCode,
    taskTitle: task.title,
    taskType: task.taskType,
    taskDescription: task.description,
    defectCurrentState: task.defectCurrentState,
    defectExpectedOutcome: task.defectExpectedOutcome,
    defectReproductionSteps: task.defectReproductionSteps,
    optimizationCurrentState: task.optimizationCurrentState,
    optimizationExpectedOutcome: task.optimizationExpectedOutcome,
    tags: task.tags,
    note: note?.text,
    attachments: note ? [...currentAttachments, ...note.attachments] : currentAttachments,
    conversationHistory: currentConversationHistory,
    supplementalInfo,
    supplementalAttachments,
    parentContexts,
    relatedContexts,
  });
}

export function taskPushSupplementalLayoutAttachments(attachments: TaskPushSupplementalAttachmentDraft[]): TaskPushSupplementalAttachment[] {
  return attachments.map((attachment) => ({
    key: attachment.taskPushAttachmentKey,
    name: attachment.name,
    kind: attachment.kind ?? (attachment.mime === 'inode/directory' ? 'directory' : attachment.mime.startsWith('image/') ? 'image' : 'file'),
    mimeType: attachment.mime,
    size: attachment.size,
  }));
}

export function taskPushSupplementalRequestAttachments(attachments: TaskPushSupplementalAttachmentDraft[]): TaskPushSupplementalAttachmentInput[] {
  return attachments.map((attachment) => {
    const metadata = {
      taskPushAttachmentKey: attachment.taskPushAttachmentKey,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
      kind: attachment.kind ?? (attachment.mime === 'inode/directory' ? ('directory' as const) : attachment.mime.startsWith('image/') ? ('image' as const) : ('file' as const)),
    };
    if (attachment.localPath) return { ...metadata, localPath: attachment.localPath };
    if (attachment.uploadRef) return { ...metadata, uploadRef: attachment.uploadRef };
    throw new Error('本次推送附件缺少本机资源身份。');
  });
}

export function taskPushSupplementalAttachmentIdentity(attachment: NativeConversationAttachment): string {
  return attachment.localPath ?? attachment.uploadRef;
}

function createSupplementalAttachmentKey(): string {
  const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `task-push-supplemental-${id}`;
}

export function mergeTaskPushSupplementalAttachments(current: TaskPushSupplementalAttachmentDraft[], added: NativeConversationAttachment[]): TaskPushSupplementalAttachmentDraft[] {
  const byIdentity = new Map(current.map((attachment) => [taskPushSupplementalAttachmentIdentity(attachment), attachment]));
  for (const attachment of added) {
    const identity = taskPushSupplementalAttachmentIdentity(attachment);
    if (byIdentity.has(identity)) continue;
    byIdentity.set(identity, { ...attachment, taskPushAttachmentKey: createSupplementalAttachmentKey() });
  }
  return [...byIdentity.values()];
}

/** 预览只投影用户选中的会话身份，正文由服务端在发送时读取。 */
export function selectedTaskPushConversationHistory(options: TaskPushContextConversationOption[], conversationIds: string[]): TaskPushConversationHistory[] {
  const selectedConversationIds = new Set(conversationIds);
  return options.filter((conversation) => selectedConversationIds.has(conversation.id) && conversation.available).map(({ id, title }) => ({ id, title }));
}

/** 按服务端给出的根到父顺序生成正文上下文；附件只走结构化通道，不进入文本。 */
export function selectedTaskPushParentContexts(options: TaskPushParentContextOption[], selections: TaskModelPushForm['parentContextSelections']): TaskPushPromptParentContext[] {
  return selectedTaskPushContexts(options, selections);
}

export function selectedTaskPushRelatedContexts(options: TaskPushRelatedContextOption[], selections: TaskModelPushForm['relatedContextSelections']): TaskPushPromptRelatedContext[] {
  return selectedTaskPushContexts(options, selections);
}

function selectedTaskPushContexts<T extends TaskPushContextOption>(
  options: T[],
  selections: Record<string, { selected: boolean; conversationIds: string[]; attachmentKeys: string[] }>,
): Array<TaskPushPromptParentContext | TaskPushPromptRelatedContext> {
  return options.flatMap((option) => {
    const selection = selections[option.taskId];
    if (!selection?.selected) return [];
    const selectedAttachmentKeys = new Set(selection.attachmentKeys);
    return [
      {
        taskId: option.taskId,
        taskCode: option.taskCode,
        taskTitle: option.taskTitle,
        taskType: option.taskType,
        taskDescription: option.taskDescription,
        defectCurrentState: option.defectCurrentState,
        defectExpectedOutcome: option.defectExpectedOutcome,
        defectReproductionSteps: option.defectReproductionSteps,
        optimizationCurrentState: option.optimizationCurrentState,
        optimizationExpectedOutcome: option.optimizationExpectedOutcome,
        tags: option.tags,
        attachments: option.attachments.filter((attachment) => selectedAttachmentKeys.has(attachment.key) && attachment.available),
        conversationHistory: selectedTaskPushConversationHistory(option.conversations, selection.conversationIds),
      },
    ];
  });
}

type TaskPushContextSelections = TaskModelPushForm['parentContextSelections'];

function TaskPushCurrentConversationPicker(props: { options: TaskPushContextConversationOption[]; selectedIds: string[]; busy: boolean; zh: boolean; onChange: (conversationIds: string[]) => void }) {
  const selectedIds = new Set(props.selectedIds);
  return (
    <section className="task-model-push-parent-context task-model-push-current-conversations" aria-label={props.zh ? '当前任务历史会话信息' : 'Current task conversation history'}>
      <span className="task-model-push-section-heading">
        <strong>{props.zh ? '当前任务历史会话信息' : 'Current task conversation history'}</strong>
        <small>{props.zh ? '选择本次需要发送的历史会话' : 'Select the previous conversations to send with this task'}</small>
      </span>
      <div className="task-model-push-parent-list">
        {props.options.length > 0 ? (
          <fieldset className="task-model-push-parent is-selected">
            <div className="task-model-push-parent-resources">
              <div>
                {props.options.map((conversation) => (
                  <label key={conversation.id} className={!conversation.available ? 'is-unavailable' : undefined}>
                    <input
                      type="checkbox"
                      checked={selectedIds.has(conversation.id)}
                      onChange={(event) => props.onChange(event.currentTarget.checked ? [...props.selectedIds.filter((id) => id !== conversation.id), conversation.id] : props.selectedIds.filter((id) => id !== conversation.id))}
                      disabled={props.busy || !conversation.available}
                    />
                    <span>
                      <strong>{conversation.title}</strong>
                      <small>
                        {props.zh ? '最后更新：' : 'Last updated: '}
                        <time dateTime={conversation.activityAt}>{formatZeusDateTime(conversation.activityAt, props.zh ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'medium' })}</time>
                      </small>
                      {conversation.archived || conversation.unavailableReason ? <small>{[conversation.archived ? (props.zh ? '已归档' : 'Archived') : '', conversation.unavailableReason].filter(Boolean).join(' · ')}</small> : null}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          </fieldset>
        ) : (
          <p className="task-model-push-context-empty" role="status">
            {props.zh ? '此任务还没有会话。创建会话后，可以在这里选择要提供给 AI 的历史对话。' : 'This task has no conversations yet. After creating one, you can select past conversations here to share with the AI.'}
          </p>
        )}
      </div>
    </section>
  );
}

function taskPushAttachmentFieldLabel(field: TaskPushPromptAttachment['field'], zh: boolean): string {
  const labels = zh
    ? { description: '需求描述', defectCurrentState: '现状', defectExpectedOutcome: '预期', defectReproductionSteps: '复现步骤', optimizationCurrentState: '现状', optimizationExpectedOutcome: '预期', tags: '标签', note: '备注' }
    : {
        description: 'Description',
        defectCurrentState: 'Current state',
        defectExpectedOutcome: 'Expected outcome',
        defectReproductionSteps: 'Reproduction steps',
        optimizationCurrentState: 'Current state',
        optimizationExpectedOutcome: 'Expected outcome',
        tags: 'Tags',
        note: 'Notes',
      };
  return labels[field];
}

function TaskPushContextPicker(props: {
  kind: 'parent' | 'related';
  options: TaskPushContextOption[];
  selections: TaskPushContextSelections;
  busy: boolean;
  zh: boolean;
  onChange: (taskId: string, selection: TaskPushContextSelections[string]) => void;
}) {
  if (props.options.length === 0) return null;
  const title = props.kind === 'parent' ? (props.zh ? '父任务上下文' : 'Parent task context') : props.zh ? '关联任务上下文' : 'Related task context';
  const attachmentTitle = props.kind === 'parent' ? (props.zh ? '父任务附件' : 'Parent attachments') : props.zh ? '关联任务附件' : 'Related attachments';
  return (
    <section className="task-model-push-parent-context" aria-label={title}>
      <span className="task-model-push-section-heading">
        <strong>{title}</strong>
        <small>{props.zh ? '默认全部不选；任务、会话和附件均需本次手动勾选' : 'Nothing is selected by default; select tasks, sessions, and attachments manually for this push'}</small>
      </span>
      <div className="task-model-push-parent-list">
        {props.options.map((option) => {
          const selection = props.selections[option.taskId] ?? { selected: false, conversationIds: [], attachmentKeys: [] };
          const selectedConversations = new Set(selection.conversationIds);
          const selectedAttachments = new Set(selection.attachmentKeys);
          const updateResource = (field: 'conversationIds' | 'attachmentKeys', value: string, selected: boolean): void => {
            const values = selection[field];
            props.onChange(option.taskId, { ...selection, [field]: selected ? [...values.filter((entry) => entry !== value), value] : values.filter((entry) => entry !== value) });
          };
          return (
            <fieldset key={option.taskId} className={selection.selected ? 'task-model-push-parent is-selected' : 'task-model-push-parent'}>
              <legend>
                <label>
                  <input type="checkbox" checked={selection.selected} onChange={(event) => props.onChange(option.taskId, { selected: event.currentTarget.checked, conversationIds: [], attachmentKeys: [] })} disabled={props.busy} />
                  <span>
                    <strong>
                      {option.taskCode} · {option.taskTitle}
                    </strong>
                    <small>{option.taskType === 'defect' ? (props.zh ? '缺陷' : 'Defect') : option.taskType === 'optimization' ? (props.zh ? '优化' : 'Optimization') : props.zh ? '需求' : 'Requirement'}</small>
                  </span>
                </label>
              </legend>
              {selection.selected ? (
                <div className="task-model-push-parent-resources">
                  <div>
                    <strong>{props.zh ? '内部会话' : 'Sessions'}</strong>
                    {option.conversations.length > 0 ? (
                      option.conversations.map((conversation) => (
                        <label key={conversation.id} className={!conversation.available ? 'is-unavailable' : undefined}>
                          <input
                            type="checkbox"
                            checked={selectedConversations.has(conversation.id)}
                            onChange={(event) => updateResource('conversationIds', conversation.id, event.currentTarget.checked)}
                            disabled={props.busy || !conversation.available}
                          />
                          <span>
                            <strong>{conversation.title}</strong>
                            <small>
                              {props.zh ? '最后更新：' : 'Last updated: '}
                              <time dateTime={conversation.activityAt}>{formatZeusDateTime(conversation.activityAt, props.zh ? 'zh-CN' : 'en-US', { dateStyle: 'medium', timeStyle: 'medium' })}</time>
                            </small>
                            {conversation.archived || conversation.unavailableReason ? <small>{[conversation.archived ? (props.zh ? '已归档' : 'Archived') : '', conversation.unavailableReason].filter(Boolean).join(' · ')}</small> : null}
                          </span>
                        </label>
                      ))
                    ) : (
                      <small>{props.zh ? '没有会话' : 'No sessions'}</small>
                    )}
                  </div>
                  <div>
                    <strong>{attachmentTitle}</strong>
                    {option.attachments.length > 0 ? (
                      option.attachments.map((attachment, index) => (
                        <label key={attachment.key} className={!attachment.available ? 'is-unavailable' : undefined}>
                          <input
                            type="checkbox"
                            checked={selectedAttachments.has(attachment.key)}
                            onChange={(event) => updateResource('attachmentKeys', attachment.key, event.currentTarget.checked)}
                            disabled={props.busy || !attachment.available}
                          />
                          <span>
                            <strong>{attachment.kind === 'image' ? `${props.zh ? '图片' : 'Image'} ${index + 1}` : pendingResourceDisplayName(attachment.name, props.zh ? 'zh-CN' : 'en-US')}</strong>
                            <small>
                              {attachment.available ? `${taskPushAttachmentFieldLabel(attachment.field, props.zh)} · ${attachment.kind}${attachment.size !== undefined ? ` · ${attachment.size} B` : ''}` : attachment.unavailableReason}
                            </small>
                          </span>
                        </label>
                      ))
                    ) : (
                      <small>{props.zh ? '没有附件' : 'No attachments'}</small>
                    )}
                  </div>
                </div>
              ) : null}
            </fieldset>
          );
        })}
      </div>
    </section>
  );
}

/** 根据已选布局匹配独立图片来源，复用会话缩略图与放大弹窗。 */
export function TaskPushLayoutPreview(props: { layout: TaskPushMessageLayout; language: 'zh-CN' | 'en-US'; previewAttachments: NativeConversationAttachment[] }) {
  const supplementalAttachments = props.layout.supplementalAttachments ?? [];
  const attachmentsByKey = new Map([...props.layout.blocks.flatMap((block) => block.attachments), ...supplementalAttachments].map((attachment) => [attachment.key, attachment]));
  // 不按文件名匹配，也不将本机预览路径写回布局。
  const previewAttachmentsByKey = new Map(props.previewAttachments.map((attachment) => [attachment.taskPushAttachmentKey, attachment]));

  /** 当前字段和补充附件共用可点击预览，文本附件不再退回名称文案。 */
  function renderAttachment(key: string) {
    // 元数据决定是否为图片，来源只负责提供受控预览输入。
    const attachment = attachmentsByKey.get(key);
    const previewAttachment = previewAttachmentsByKey.get(key);
    if (!attachment) return null;
    if (attachment.kind === 'image' && previewAttachment) {
      return <ConversationPendingAttachmentImages key={key} attachments={[{ ...previewAttachment, kind: 'image' }]} language={props.language} compact />;
    }
    if (previewAttachment) return <ConversationComposerAttachments key={key} attachments={[previewAttachment]} language={props.language} disabled={false} />;
    return (
      <span key={key} className="task-push-layout-attachment">
        {attachment.kind === 'image' ? (props.language === 'zh-CN' ? '图片预览不可用' : 'Image preview unavailable') : `${props.language === 'zh-CN' ? '附件' : 'Attachment'} · ${pendingResourceDisplayName(attachment.name, props.language)}`}
      </span>
    );
  }
  return (
    <section className="task-model-push-canonical task-push-layout" aria-label={props.language === 'zh-CN' ? '将发送的任务内容' : 'Task content to send'}>
      <strong>{props.language === 'zh-CN' ? '将发送的任务内容' : 'Task content to send'}</strong>
      {props.layout.blocks.map((block) => (
        <article key={`${block.contextKind}:${block.taskId ?? 'current'}`} className="task-push-layout-block">
          <header>
            <strong>
              {block.contextKind === 'current'
                ? block.taskTitle
                : `${block.contextKind === 'parent' ? (props.language === 'zh-CN' ? '父任务' : 'Parent task') : props.language === 'zh-CN' ? '关联任务' : 'Related task'}：${block.taskCode ?? block.taskId} · ${block.taskTitle}`}
            </strong>
          </header>
          {block.fields.map((field) => (
            <section key={field.field} className="task-push-layout-field">
              <strong>{field.field === 'note' && props.language === 'en-US' ? 'Notes:' : `${field.label}：`}</strong>
              {field.attachmentKeys.map(renderAttachment)}
              {field.text ? (
                field.field === 'note' ? (
                  <div className="session-codex-parity-v1">
                    <ConversationMarkdown text={field.text} streamId={`${block.taskId}-push-note`} language={props.language} phase="final" documentMode showDocumentOutline={false} renderImmediately />
                  </div>
                ) : (
                  <p>{field.text}</p>
                )
              ) : null}
            </section>
          ))}
          {block.conversationHistory?.length || block.conversationPaths.length > 0 ? (
            <section className="task-push-layout-field">
              <strong>{props.language === 'zh-CN' ? '历史会话：' : 'Conversation history:'}</strong>
              {block.conversationHistory?.map((conversation) => (
                <div key={conversation.id} className="task-push-history-card">
                  <span className="task-push-history-card-icon">
                    <FileTypeIcon path={`${conversation.title}.jsonl`} size={22} />
                  </span>
                  <span className="task-push-history-card-copy">
                    <strong>{conversation.title}</strong>
                    <small>{props.language === 'zh-CN' ? 'JSONL · 推送时导出' : 'JSONL · Exported on push'}</small>
                  </span>
                </div>
              ))}
              {block.conversationPaths.map((path) => (
                <code key={path}>{path}</code>
              ))}
            </section>
          ) : null}
        </article>
      ))}
      {props.layout.supplementalInfo || supplementalAttachments.length > 0 ? (
        <section className="task-push-layout-field">
          <strong>{props.language === 'zh-CN' ? '补充信息：' : 'Additional information:'}</strong>
          {supplementalAttachments.map((attachment) => renderAttachment(attachment.key))}
          {props.layout.supplementalInfo ? <p>{props.layout.supplementalInfo}</p> : null}
        </section>
      ) : null}
    </section>
  );
}

/** 恢复当前项目最近模型或指定模型的选项。 */
export function readTaskModelPushPreferences(storage: Pick<Storage, 'getItem'> | undefined, projectId: string, model?: string): TaskModelPushPreferences | null {
  return readProjectModelPreferences(storage, projectId, model);
}

/** 确认推送时保存该项目与模型的选择。 */
export function writeTaskModelPushPreferences(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined, projectId: string, form: TaskModelPushForm): void {
  writeProjectModelPreferences(storage, projectId, {
    model: form.model,
    effort: form.effort,
    serviceTier: form.serviceTier,
    contextCapacityTokens: form.contextCapacityTokens ?? null,
    skillId: form.skillId,
    workMode: form.workMode,
    permissionMode: form.permissionMode,
    ...(form.workspaceModeSelected ? { workspaceMode: form.workspaceMode } : {}),
  });
}

/** 模型下拉和接入模型共用同一套项目记忆恢复规则。 */
export function selectTaskModelPushModel(form: TaskModelPushForm, models: ReadonlyArray<CodexConversationCapabilities['models'][number]>, projectId: string, model: string): TaskModelPushForm {
  /** 能力目录确认模型来源及可选推理等级。 */
  const capability = resolveModelCapability(models, model);
  /** 使用目录中的完整身份区分同名模型。 */
  const modelId = capability?.id ?? model;
  /** 推送和对话共用本机项目记忆。 */
  const storage = browserProjectModelPreferenceStorage();
  /** 旧记录可能只包含模型名，需用能力目录确认其来源。 */
  const last = readTaskModelPushPreferences(storage, projectId);
  /** 指定模型优先；旧模型名只在目录中唯一匹配时恢复。 */
  const remembered = readTaskModelPushPreferences(storage, projectId, modelId) ?? (resolveModelCapability(models, last?.model)?.id === modelId ? last : null);
  /** 不支持的速度仍沿用现有降级提示。 */
  const normalizedTier = normalizeServiceTierSelection(remembered?.serviceTier ?? { type: 'standard' }, capability);
  return {
    ...form,
    model: modelId,
    effort: remembered && capability?.supportedReasoningEfforts.includes(remembered.effort) ? remembered.effort : (capability?.defaultReasoningEffort ?? capability?.supportedReasoningEfforts[0] ?? ''),
    serviceTier: normalizedTier.selection,
    serviceTierDowngraded: normalizedTier.downgraded,
    contextCapacityTokens: remembered?.contextCapacityTokens ?? null,
    workMode: remembered?.workMode ?? 'default',
    permissionMode: remembered?.permissionMode ?? 'read-only',
    skillId: remembered?.skillId ?? readSkillWorkflowDefault('task_push'),
    workspaceMode: remembered?.workspaceMode ?? form.workspaceMode,
    workspaceModeSelected: remembered?.workspaceMode ? true : form.workspaceModeSelected,
  };
}

/** 模型目录可先初始化配置；仓库和上下文仍由完整任务查询补齐。 */
export function resolveTaskModelPushInitialForm(
  capabilities: Pick<CodexConversationCapabilities, 'models' | 'preferredModel'> & Partial<Pick<CodexTaskPushCapabilities, 'repositories' | 'existingEnvironments'>>,
  remembered: TaskModelPushPreferences | null,
  skillId = '',
): TaskModelPushForm {
  /** 未读取仓库时不猜测工作区方式，完整查询会继续执行原有协调。 */
  const repositories = capabilities.repositories ?? [];
  const rememberedModel = resolveModelCapability(capabilities.models, remembered?.model);
  // 已记住或已配置的模型失效时等待用户明确选择。
  const requestedModel = remembered?.model || capabilities.preferredModel;
  const candidate = requestedModel ? resolveModelCapability(capabilities.models, requestedModel) : capabilities.models.find((model) => model.available !== false);
  const selectedModel = candidate?.available !== false ? candidate : null;
  const effort = rememberedModel && remembered && selectedModel?.supportedReasoningEfforts.includes(remembered.effort) ? remembered.effort : (selectedModel?.defaultReasoningEffort ?? selectedModel?.supportedReasoningEfforts[0] ?? '');
  // 模型目录未就绪不能阻断本地仓库表单，模型到达后由既有选择器补齐模型能力。
  const normalizedServiceTier = selectedModel ? normalizeServiceTierSelection(remembered?.serviceTier ?? { type: 'standard' }, selectedModel) : { selection: remembered?.serviceTier ?? { type: 'standard' as const }, downgraded: false };
  const firstAvailableEnvironment = capabilities.existingEnvironments?.find((environment) => environment.available);
  return {
    contextCapacityTokens: remembered?.contextCapacityTokens ?? null,
    model: selectedModel?.id ?? requestedModel ?? '',
    effort,
    serviceTier: normalizedServiceTier.selection,
    serviceTierDowngraded: normalizedServiceTier.downgraded,
    workMode: remembered?.workMode ?? 'default',
    // 当前项目没有选择记忆时，权限必须回退为只读。
    permissionMode: remembered?.permissionMode ?? 'read-only',
    skillId: remembered?.skillId ?? skillId,
    workspaceMode: remembered?.workspaceMode ?? (repositories.length > 0 ? 'worktree' : 'direct'),
    workspaceModeSelected: Boolean(remembered?.workspaceMode),
    workspaceModeResolved: repositories.length > 0,
    taskBranchMode: 'create',
    environmentId: firstAvailableEnvironment?.id ?? '',
    directConcurrencyConfirmed: false,
    repositorySelections: Object.fromEntries(
      repositories.map((repository) => {
        const currentSourceRef = repository.sourceRefs.find((source) => source.current)?.ref ?? '';
        return [
          repository.id,
          {
            // 来源默认使用真实当前本地分支，远端来源始终由用户明确选择。
            sourceRef: currentSourceRef,
            branchName: repository.suggestedBranchName,
            includeLocalChanges: !repository.headSha,
          },
        ];
      }),
    ),
    currentConversationIds: [],
    includeNote: false,
    parentContextSelections: {},
    relatedContextSelections: {},
    supplementalInfo: '',
    supplementalAttachments: [],
  };
}

/** 只更新仓库选择，保留整张推送草稿；仓库或来源消失时要求重新核对。 */
export function reconcileTaskPushRepositories(form: TaskModelPushForm, capabilities: CodexTaskPushCapabilities): TaskModelPushForm {
  /** 旧选择的键集合用于识别仓库新增或移除，首次加载不触发复核。 */
  const previousIds = Object.keys(form.repositorySelections);
  /** 已展示清单变化后不能静默改变本次隔离范围。 */
  const changed = previousIds.length > 0 && (previousIds.length !== capabilities.repositories.length || capabilities.repositories.some((repository) => !previousIds.includes(repository.id)));
  /** 已选来源消失后明确要求重选，禁止切换到其他默认分支。 */
  const sourceMissing = capabilities.repositories.some((repository) => {
    const sourceRef = form.repositorySelections[repository.id]?.sourceRef;
    return Boolean(sourceRef) && !repository.sourceRefs.some((source) => source.ref === sourceRef);
  });
  return {
    ...form,
    workspaceMode: form.workspaceModeSelected || form.workspaceModeResolved ? form.workspaceMode : capabilities.repositories.length > 0 ? 'worktree' : 'direct',
    workspaceModeResolved: form.workspaceModeResolved || capabilities.repositories.length > 0,
    repositorySelectionNeedsReview: form.repositorySelectionNeedsReview || changed || sourceMissing,
    repositorySelections: Object.fromEntries(
      capabilities.repositories.map((repository) => {
        /** 保留仍存在的来源及用户填写的新分支名，失效来源清空以要求重选。 */
        const previous = form.repositorySelections[repository.id];
        /** 来源失效时同时撤销带入原目录改动，避免重选来源后沿用旧勾选。 */
        const sourceAvailable = repository.sourceRefs.some((source) => source.ref === previous?.sourceRef);
        return [
          repository.id,
          previous
            ? { ...previous, sourceRef: sourceAvailable ? previous.sourceRef : '', includeLocalChanges: sourceAvailable && (!repository.headSha || previous.includeLocalChanges) }
            : {
                sourceRef: repository.sourceRefs.find((source) => source.current)?.ref ?? '',
                branchName: repository.suggestedBranchName,
                includeLocalChanges: !repository.headSha,
              },
        ];
      }),
    ),
  };
}

/** 左栏配置任务内容，右栏配置工作区，两栏复用原有资源与分支处理。 */
export function TaskModelPushModal(props: {
  open: boolean;
  language: 'zh-CN' | 'en-US';
  task: TaskRecord | null;
  projectName?: string;
  capabilities: CodexTaskPushCapabilities | null;
  runtimeCapabilities: CodexConversationCapabilities | null;
  form: TaskModelPushForm;
  status: TaskModelPushModalStatus;
  refreshingRepositoryId: string | null;
  error: string | null;
  skillClient: Pick<CodexApiClient, 'loadSkills'> | null;
  /** 已有环境的仓库配置独立于代码交付，新增成员仅由用户明确补入。 */
  environmentClient?: Pick<CodexApiClient, 'loadTaskGitWorkspaceIndex' | 'attachTaskRepository'> | null;
  onChange: Dispatch<SetStateAction<TaskModelPushForm>>;
  onRefreshRepository: (repositoryId: string) => void;
  /** 本地发现与各仓远端拉取分别操作。 */
  onRefreshLocalRepositories: () => void;
  /** 接入在同一任务流程内完成，不提交表单。 */
  onConnectModel?: () => void;
  /** 查询失败原地重新读取，不重建表单。 */
  onRetryModels?: () => void;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  /** 退出时立即停用附件输入与焦点恢复。 */
  const interactionOpen = usePresenceOpen() && props.open;
  /** 已有环境使用权威成员清单，不因项目新增仓库自动扩容。 */
  const [environmentRepositoryIndex, setEnvironmentRepositoryIndex] = useState<TaskWorkspaceIndexCollection | null>(null);
  /** 补入结果通过重新读取索引确认，不在前端拼接成员。 */
  const [environmentRepositoryRevision, setEnvironmentRepositoryRevision] = useState(0);
  /** 补入期间锁定环境与表单，避免请求中途切换任务。 */
  const [attachingRepositoryId, setAttachingRepositoryId] = useState<string | null>(null);
  /** 配置读取失败只影响可选补入，不阻断原有环境继续工作。 */
  const [environmentRepositoryError, setEnvironmentRepositoryError] = useState<unknown>(null);
  /** 在 React 更新前阻止同一补入操作重复进入。 */
  const attachmentPendingRef = useRef(false);
  useEffect(() => {
    setEnvironmentRepositoryIndex(null);
    setEnvironmentRepositoryError(null);
    if (!interactionOpen || !props.task || !props.environmentClient || props.form.workspaceMode !== 'worktree' || props.form.taskBranchMode !== 'existing' || !props.form.environmentId) return;
    /** 读取绑定到当前任务和环境；退出或切换后丢弃旧响应。 */
    let cancelled = false;
    void props.environmentClient.loadTaskGitWorkspaceIndex(props.task.id).then(
      (index) => {
        if (!cancelled) setEnvironmentRepositoryIndex(index);
      },
      (reason: unknown) => {
        if (!cancelled) setEnvironmentRepositoryError(reason);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [interactionOpen, props.task?.id, props.environmentClient, props.form.workspaceMode, props.form.taskBranchMode, props.form.environmentId, environmentRepositoryRevision]);
  const commonSources = useMemo(() => resolveTaskPushCommonSources(props.capabilities?.repositories ?? []), [props.capabilities?.repositories]);
  /** 窄窗口由正文统一滚动，接入模型返回后恢复原位置。 */
  const bodyRef = useRef<HTMLDivElement>(null);
  /** 宽窗口左栏独立滚动，不给任务预览增加内部滚动层。 */
  const mainRef = useRef<HTMLDivElement>(null);
  /** 工作区独立保存阅读位置，避免左栏阅读带动分支配置。 */
  const workspaceRef = useRef<HTMLElement>(null);
  /** 阅读位置只属于当前任务，使用引用保存以避免滚动时重新渲染。 */
  const readingPositionRef = useRef({ taskId: props.task?.id, scrollTop: 0, mainScrollTop: 0, workspaceScrollTop: 0, focusSelector: '[data-task-push-primary]' });
  if (readingPositionRef.current.taskId !== props.task?.id) readingPositionRef.current = { taskId: props.task?.id, scrollTop: 0, mainScrollTop: 0, workspaceScrollTop: 0, focusSelector: '[data-task-push-primary]' };
  useEffect(() => {
    if (!interactionOpen) return;
    /** 接入返回后恢复触发位置；原控件不存在时回到确认操作。 */
    const frame = window.requestAnimationFrame(() => {
      /** 表单重新挂载后按稳定标识找到控件，不保留已卸载的节点。 */
      const form = bodyRef.current?.closest('form');
      const target = form?.querySelector<HTMLElement>(readingPositionRef.current.focusSelector) ?? form?.querySelector<HTMLElement>('[data-task-push-primary]');
      target?.focus({ preventScroll: true });
      if (bodyRef.current) bodyRef.current.scrollTop = readingPositionRef.current.scrollTop;
      if (mainRef.current) mainRef.current.scrollTop = readingPositionRef.current.mainScrollTop;
      if (workspaceRef.current) workspaceRef.current.scrollTop = readingPositionRef.current.workspaceScrollTop;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [interactionOpen, props.task?.id]);
  const supplementalTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [supplementalResourceError, setSupplementalResourceError] = useState<string | null>(null);
  const repositoryRefreshError = props.capabilities?.repositories.find((repository) => repository.remoteRefreshError)?.remoteRefreshError ?? null;
  const resourceInputDisabled = !interactionOpen || props.status === 'submitting';
  const inputResources = useConversationInputResources({
    attachments: props.form.supplementalAttachments,
    language: props.language === 'zh-CN' ? 'zh-CN' : 'en',
    textareaRef: supplementalTextareaRef,
    text: props.form.supplementalInfo,
    disabled: resourceInputDisabled,
    onTextChange: (supplementalInfo) => props.onChange((current) => ({ ...current, supplementalInfo })),
    onAddAttachments: (attachments) => {
      setSupplementalResourceError(null);
      props.onChange((current) => ({ ...current, supplementalAttachments: mergeTaskPushSupplementalAttachments(current.supplementalAttachments, attachments) }));
    },
    onError: setSupplementalResourceError,
  });
  useEffect(() => {
    setSupplementalResourceError(null);
  }, [interactionOpen, props.task?.id]);
  const runtimeCapabilities = props.capabilities ?? props.runtimeCapabilities;
  const codexAccount = props.runtimeCapabilities?.codexAccount ?? props.capabilities?.codexAccount;
  const requestedModel = resolveModelCapability(runtimeCapabilities?.models, props.form.model);
  /** 目录选项使用稳定引用，历史型号已解析时也用它匹配选中项。 */
  const modelValue = requestedModel?.id ?? props.form.model;
  const modelPresentation = useMemo(() => presentModelOptions(runtimeCapabilities?.models ?? [], modelValue, props.language, { preserveMissingSelection: Boolean(modelValue) }), [modelValue, props.language, runtimeCapabilities?.models]);
  // 目录变化不能静默替换用户选中的模型；失效时保留原选择并请求处理。
  const selectedModel = requestedModel?.available === false ? undefined : requestedModel;
  if (!props.open || !props.task) return null;
  const zh = props.language === 'zh-CN';
  /** 模型等级始终保留位置，能力加载与模型切换只改变选项和可用状态。 */
  const supportedReasoningEfforts = selectedModel?.supportedReasoningEfforts ?? [];
  const busy = props.status === 'submitting' || inputResources.processing || attachingRepositoryId !== null;
  const codexLoginRequired = selectedModel?.agentKind !== 'pi' && selectedModel?.sourceId === 'codex' && codexAccount?.requiresOpenaiAuth === true && !codexAccount.signedIn;
  /** 只有已完成的能力查询才能判定需要接入；查询失败保持为失败。 */
  const modelSetupRequired = Boolean(props.capabilities) && (!selectedModel || codexLoginRequired);
  const repositories = props.capabilities?.repositories ?? [];
  /** 后台扫描状态不清空上一次可用仓库，也不限制直接目录和已有环境。 */
  const discovery = props.capabilities?.repositoryDiscovery;
  const existingEnvironments = props.capabilities?.existingEnvironments ?? [];
  const availableEnvironments = existingEnvironments.filter((environment) => environment.available);
  const selectedEnvironment = existingEnvironments.find((environment) => environment.id === props.form.environmentId);
  /** 只在当前选中环境展示可补入项，避免重复列出其他历史环境。 */
  const pendingEnvironmentRepositories = environmentRepositoryIndex?.pendingRepositories?.filter((repository) => repository.environmentId === props.form.environmentId) ?? [];
  /** 成员优先采用补入后重读的权威索引。 */
  const environmentRepositories = environmentRepositoryIndex?.items.filter((workspace) => workspace.environmentId === props.form.environmentId) ?? selectedEnvironment?.repositories ?? [];
  /** 补入复用既有耐久 Git 命令入口；失败保留错误且不自动重试。 */
  async function attachEnvironmentRepository(repositoryId: string): Promise<void> {
    if (!props.task || !props.environmentClient || !selectedEnvironment?.available || busy || attachmentPendingRef.current) return;
    attachmentPendingRef.current = true;
    setAttachingRepositoryId(repositoryId);
    setEnvironmentRepositoryError(null);
    try {
      await props.environmentClient.attachTaskRepository(props.task.id, { environmentId: selectedEnvironment.id, repositoryId });
      setEnvironmentRepositoryRevision((revision) => revision + 1);
      props.onRefreshLocalRepositories();
    } catch (reason: unknown) {
      setEnvironmentRepositoryError(reason);
    } finally {
      attachmentPendingRef.current = false;
      setAttachingRepositoryId(null);
    }
  }
  /** 批量选择只在各仓选中的完整引用都匹配时显示选中。 */
  const selectedCommonSource = commonSources.find((source) => repositories.every((repository) => props.form.repositorySelections[repository.id]?.sourceRef === source.refsByRepository[repository.id]));
  const hasRepositorySourceSelection = repositories.some((repository) => Boolean(props.form.repositorySelections[repository.id]?.sourceRef));
  const directWorkspaceBusy = (props.capabilities?.directWorkspace.activeWritableConversationCount ?? 0) > 0;
  const directWorkspaceNeedsConfirmation = directWorkspaceBusy && props.form.permissionMode !== 'read-only';
  const parentContextOptions = props.capabilities?.parentContextOptions ?? [];
  const relatedContextOptions = props.capabilities?.relatedContextOptions ?? [];
  const currentAttachments = props.capabilities?.currentAttachmentOptions ?? [];
  const currentNote = props.capabilities?.currentNote;
  const selectedNote = props.form.includeNote ? currentNote : undefined;
  const unavailableNoteAttachment = selectedNote?.attachments.find((attachment) => !attachment.available);
  const currentConversationOptions = props.capabilities?.currentConversationOptions ?? [];
  const selectedCurrentConversationHistory = selectedTaskPushConversationHistory(currentConversationOptions, props.form.currentConversationIds);
  const selectedParentContexts = selectedTaskPushParentContexts(parentContextOptions, props.form.parentContextSelections);
  const selectedRelatedContexts = selectedTaskPushRelatedContexts(relatedContextOptions, props.form.relatedContextSelections);
  const taskPushLayout = buildTaskModelPushLayout(
    props.task,
    props.form.supplementalInfo,
    currentAttachments,
    selectedCurrentConversationHistory,
    selectedParentContexts,
    selectedRelatedContexts,
    taskPushSupplementalLayoutAttachments(props.form.supplementalAttachments),
    selectedNote,
  );

  /** 切换模型时恢复该模型在当前项目中确认过的选项。 */
  function onModelChange(model: string): void {
    if (props.task) props.onChange((current) => selectTaskModelPushModel(current, runtimeCapabilities?.models ?? [], props.task!.projectId, model));
  }

  function changeContextSelection(kind: 'parent' | 'related', taskId: string, next: { selected: boolean; conversationIds: string[]; attachmentKeys: string[] }): void {
    const field = kind === 'parent' ? 'parentContextSelections' : 'relatedContextSelections';
    props.onChange({ ...props.form, [field]: { ...props.form[field], [taskId]: next } });
  }

  function applyCommonSource(ref: string, kind: TaskPushSourceRef['kind']): void {
    const commonSource = commonSources.find((source) => source.ref === ref && source.kind === kind);
    if (!commonSource) return;
    const repositorySelections = { ...props.form.repositorySelections };
    for (const repository of repositories) {
      const sourceRef = commonSource.refsByRepository[repository.id];
      if (!sourceRef) return;
      const current = repositorySelections[repository.id] ?? {
        sourceRef: '',
        branchName: repository.suggestedBranchName,
        includeLocalChanges: false,
      };
      repositorySelections[repository.id] = { ...current, sourceRef };
    }
    props.onChange({ ...props.form, repositorySelections });
  }

  const modal = (
    <ModalPortal
      systemWindow="task-push"
      windowTitle={zh ? '推送任务' : 'Push task'}
      rootClassName="task-model-push-portal-root"
      backdropClassName="task-model-push-backdrop"
      dismissDisabled={busy}
      onDismiss={props.onClose}
      role="dialog"
      aria-labelledby="task-model-push-title"
    >
      <Form
        className="task-model-push-modal zeus-solid-form-surface"
        aria-busy={props.status === 'loading' || undefined}
        onSubmit={props.onSubmit}
        onFocusCapture={(event) => {
          /** 保存接入按钮或具备稳定标识的输入框，返回时保持键盘位置。 */
          const target = event.target;
          if (!(target as HTMLElement).matches) return;
          if (target.matches('.task-model-connect-link')) readingPositionRef.current.focusSelector = '.task-model-connect-link';
          else if (target.matches('[data-task-push-primary]')) readingPositionRef.current.focusSelector = '[data-task-push-primary]';
          else if (target.id) readingPositionRef.current.focusSelector = `#${CSS.escape(target.id)}`;
        }}
        data-modal-surface="dialog"
      >
        <header className="task-model-push-header">
          <span>
            <strong id="task-model-push-title">{zh ? '推送任务' : 'Push task'}</strong>
            <small>{props.projectName ? `${props.projectName} · ${props.task.taskCode ?? props.task.id}` : (props.task.taskCode ?? props.task.id)}</small>
          </span>
          <Button unstyled type="button" aria-label={zh ? '关闭' : 'Close'} onClick={props.onClose} disabled={busy}>
            <XIcon size={16} aria-hidden="true" />
          </Button>
        </header>

        <div
          ref={bodyRef}
          className="task-model-push-body"
          onScroll={(event) => {
            readingPositionRef.current.scrollTop = event.currentTarget.scrollTop;
          }}
        >
          <div
            ref={mainRef}
            className="task-model-push-main"
            role="region"
            aria-label={zh ? '任务内容与模型配置' : 'Task content and model configuration'}
            tabIndex={0}
            onScroll={(event) => {
              readingPositionRef.current.mainScrollTop = event.currentTarget.scrollTop;
            }}
          >
            <div className="task-model-push-toolbar">
              <strong id="task-model-push-model-heading">{zh ? '模型选择' : 'Model selection'}</strong>
              {/* 等待模型目录时保留按钮位置；已有目录不受仓库读取阻塞。 */}
              {props.onConnectModel && !modelSetupRequired ? (
                <Button className="task-model-connect-link" variant="secondary" size="compact" onClick={props.onConnectModel} disabled={busy || (props.status === 'loading' && !runtimeCapabilities)}>
                  {zh ? '接入其他模型' : 'Connect another model'}
                </Button>
              ) : null}
            </div>
            {props.error || supplementalResourceError || repositoryRefreshError ? (
              <div className="task-flow-feedback" role="status">
                <VisibleApplicationError error={props.error ?? supplementalResourceError ?? repositoryRefreshError} language={zh ? 'zh-CN' : 'en'} />
                {props.error && props.onRetryModels ? (
                  <Button variant="secondary" size="compact" onClick={props.onRetryModels} disabled={busy || props.status === 'loading'}>
                    {zh ? '重新检查' : 'Check again'}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {modelSetupRequired ? (
              <p className="task-flow-feedback" role="status">
                {zh ? '连接一个可用模型后即可推送。当前任务与填写内容会保留。' : 'Connect an available model to push. Your task and entered details will be preserved.'}
              </p>
            ) : null}
            <div className="task-model-push-config-grid" role="group" aria-labelledby="task-model-push-model-heading">
              <label className="task-model-push-model-field">
                <span>{zh ? '模型' : 'Model'}</span>
                <ZeusSelect
                  size="regular"
                  ariaLabel={zh ? '模型' : 'Model'}
                  value={modelValue}
                  options={modelPresentation.options}
                  pinning={modelPresentation.pinning}
                  triggerLabel={modelValue ? modelPresentation.triggerLabel : zh ? '选择或接入模型' : 'Choose or connect a model'}
                  triggerIcon={modelValue ? modelProviderOptionForRef(modelValue).icon : undefined}
                  onChange={onModelChange}
                  disabled={!runtimeCapabilities || modelPresentation.options.length === 0 || busy || Boolean(props.form.stageId)}
                  searchPlaceholder={zh ? '搜索供应商或模型' : 'Search providers or models'}
                  emptyLabel={zh ? '没有匹配模型' : 'No matching models'}
                />
              </label>
              <label className="task-model-push-model-field">
                <span>{zh ? '上下文容量' : 'Context capacity'}</span>
                <ZeusSelect
                  size="regular"
                  ariaLabel={zh ? '上下文容量' : 'Context capacity'}
                  value={contextCapacitySelectionValue(props.form.contextCapacityTokens)}
                  options={contextCapacitySelectionOptions(selectedModel?.contextCapacity, zh)}
                  disabled={busy}
                  onChange={(value) => props.onChange((current) => ({ ...current, contextCapacityTokens: contextCapacitySelectionFromValue(value) }))}
                />
              </label>
              <label className="task-model-push-effort-field">
                <span>{zh ? '模型等级' : 'Reasoning effort'}</span>
                <ZeusSelect
                  size="regular"
                  ariaLabel={zh ? '模型等级' : 'Reasoning effort'}
                  value={props.form.effort}
                  options={supportedReasoningEfforts.map((effort) => ({
                    value: effort,
                    label: effort,
                  }))}
                  triggerLabel={!selectedModel ? (props.status === 'loading' ? (zh ? '加载中…' : 'Loading…') : '—') : supportedReasoningEfforts.length === 0 ? (zh ? '不支持' : 'Not supported') : undefined}
                  onChange={(effort) => props.onChange({ ...props.form, effort })}
                  disabled={supportedReasoningEfforts.length === 0 || busy || Boolean(props.form.stageId)}
                  searchable={false}
                />
              </label>
              <label>
                <span>{zh ? '速度' : 'Speed'}</span>
                <ZeusSelect
                  size="regular"
                  ariaLabel={zh ? '速度' : 'Speed'}
                  value={serviceTierPickerValue(props.form.serviceTier, selectedModel)}
                  options={serviceTierOptions(selectedModel, 'en-US')}
                  onChange={(value) => {
                    if (!selectedModel) return;
                    const selection = selectionFromEffectiveServiceTier(value);
                    return props.onChange({
                      ...props.form,
                      serviceTier: selection,
                      serviceTierDowngraded: normalizeServiceTierSelection(selection, selectedModel).downgraded,
                    });
                  }}
                  disabled={!selectedModel || busy || Boolean(props.form.stageId)}
                  searchable={false}
                />
              </label>
              <label>
                <span>Skill</span>
                <SkillSelector
                  client={props.skillClient}
                  projectId={props.task.projectId}
                  value={props.form.skillId}
                  onChange={(skillId) => props.onChange({ ...props.form, skillId })}
                  language={props.language}
                  disabled={busy}
                  ariaLabel={zh ? '推送任务使用的 Skill' : 'Skill for task push'}
                />
              </label>
              <label>
                <span>{zh ? '工作模式' : 'Work mode'}</span>
                <ZeusSelect
                  size="regular"
                  ariaLabel={zh ? '工作模式' : 'Work mode'}
                  value={props.form.workMode}
                  options={[
                    { value: 'default', label: zh ? '默认' : 'Default' },
                    { value: 'plan', label: zh ? '规划' : 'Plan' },
                  ]}
                  onChange={(workMode) => props.onChange({ ...props.form, workMode })}
                  disabled={busy || Boolean(props.form.stageId)}
                  searchable={false}
                />
              </label>
              <label>
                <span>{zh ? '权限模式' : 'Permission mode'}</span>
                <ZeusSelect<NativePermissionMode>
                  size="regular"
                  ariaLabel={zh ? '权限模式' : 'Permission mode'}
                  value={props.form.permissionMode}
                  options={[
                    { value: 'read-only', label: zh ? '只读' : 'Read only' },
                    { value: 'auto', label: zh ? '请求批准' : 'Request approval' },
                    { value: 'auto-review', label: zh ? '替我批准' : 'Approve for me', disabled: !selectedModel || selectedModel.agentKind === 'pi' || selectedModel.agentKind === 'copilot' || Boolean(props.form.stageId) },
                    { value: 'full-access', label: zh ? '完全访问' : 'Full access' },
                  ]}
                  onChange={(permissionMode) => props.onChange({ ...props.form, permissionMode })}
                  disabled={busy || Boolean(props.form.stageId)}
                  searchable={false}
                />
              </label>
            </div>
            {props.form.serviceTierDowngraded ? (
              <p className="task-model-push-warning" role="status">
                {zh ? '当前模型不支持所选档位，本次将使用标准速度。' : 'This model does not support the selected speed. This request will use standard speed.'}
              </p>
            ) : null}
            {props.form.stageId ? (
              <small className="task-model-push-stage-lock">
                {zh
                  ? '本次使用任务阶段中设定的模型、速度和权限。若需调整，请返回任务详情修改尚未启动的阶段。'
                  : 'This run uses the model, speed, and permissions set for the task stage. To change them, return to the task details and edit a stage that has not started.'}
              </small>
            ) : null}

            <section className="task-model-push-supplement" aria-busy={inputResources.processing || undefined} aria-labelledby="task-model-push-supplement-label">
              <label id="task-model-push-supplement-label" htmlFor="task-model-push-supplement-input">
                {zh ? '补充信息（可选）' : 'Supplemental information (optional)'}
              </label>
              <TaskPushSupplementalAttachmentCards
                attachments={props.form.supplementalAttachments}
                pendingResources={inputResources.pendingResources}
                language={props.language}
                disabled={busy}
                onRemove={(attachment) => {
                  const identity = taskPushSupplementalAttachmentIdentity(attachment);
                  return props.onChange((current) => ({ ...current, supplementalAttachments: current.supplementalAttachments.filter((candidate) => taskPushSupplementalAttachmentIdentity(candidate) !== identity) }));
                }}
                onError={setSupplementalResourceError}
              />
              <textarea
                ref={supplementalTextareaRef}
                id="task-model-push-supplement-input"
                value={props.form.supplementalInfo}
                maxLength={20_000}
                onChange={(event) => props.onChange({ ...props.form, supplementalInfo: event.target.value })}
                onPaste={inputResources.handlePaste}
                onKeyDown={inputResources.handlePasteShortcut}
                disabled={resourceInputDisabled}
                placeholder={zh ? '仅影响本次推送，不会修改任务本身。' : 'Applies only to this push and does not modify the task.'}
              />
            </section>

            {currentNote ? (
              <div>
                <label className="task-model-push-parent task-model-push-note">
                  <input
                    type="checkbox"
                    checked={Boolean(selectedNote)}
                    disabled={busy || props.status === 'loading'}
                    onChange={(event) => {
                      const includeNote = event.currentTarget.checked;
                      props.onChange((current) => ({ ...current, includeNote }));
                    }}
                  />
                  <strong>{zh ? '随任务发送备注' : 'Send notes with the task'}</strong>
                </label>
                {unavailableNoteAttachment ? (
                  <p className="task-model-push-warning" role="status">
                    {zh ? `备注附件「${unavailableNoteAttachment.name}」不可用。` : `The note attachment “${unavailableNoteAttachment.name}” is unavailable.`}
                  </p>
                ) : null}
              </div>
            ) : null}

            <TaskPushCurrentConversationPicker
              options={currentConversationOptions}
              selectedIds={props.form.currentConversationIds}
              busy={busy}
              zh={zh}
              onChange={(currentConversationIds) => props.onChange((current) => ({ ...current, currentConversationIds }))}
            />

            <TaskPushContextPicker kind="parent" options={parentContextOptions} selections={props.form.parentContextSelections} busy={busy} zh={zh} onChange={(taskId, selection) => changeContextSelection('parent', taskId, selection)} />
            <TaskPushContextPicker kind="related" options={relatedContextOptions} selections={props.form.relatedContextSelections} busy={busy} zh={zh} onChange={(taskId, selection) => changeContextSelection('related', taskId, selection)} />

            <TaskPushLayoutPreview layout={taskPushLayout} language={props.language} previewAttachments={[...(props.capabilities?.attachmentPreviewSources ?? []), ...props.form.supplementalAttachments]} />
            {props.status === 'loading' ? (
              <p className="task-model-push-message" role="status" aria-live="polite" aria-atomic="true">
                {zh ? '正在准备模型、任务上下文与工作区…' : 'Preparing models, task context, and workspace…'}
              </p>
            ) : null}
          </div>

          <section
            ref={workspaceRef}
            className="task-model-push-workspace"
            aria-label={zh ? '本次推送工作区' : 'Workspace for this push'}
            tabIndex={0}
            onScroll={(event) => {
              readingPositionRef.current.workspaceScrollTop = event.currentTarget.scrollTop;
            }}
          >
            <span className="task-model-push-section-heading">
              <strong>{zh ? '本次推送工作区' : 'Workspace for this push'}</strong>
            </span>
            <div className="task-model-push-mode-group">
              <fieldset className="task-model-push-mode-choice" aria-describedby="task-model-push-workspace-description">
                <legend>{zh ? '工作方式' : 'Workspace mode'}</legend>
                <label className={props.form.workspaceMode === 'direct' ? 'is-selected' : undefined}>
                  <input
                    type="radio"
                    name="task-workspace-mode"
                    value="direct"
                    checked={props.form.workspaceMode === 'direct'}
                    onChange={() => props.onChange({ ...props.form, workspaceMode: 'direct', workspaceModeSelected: true, directConcurrencyConfirmed: false })}
                    disabled={busy}
                  />
                  <span>{zh ? '直接使用项目目录' : 'Use project directory directly'}</span>
                </label>
                <label className={props.form.workspaceMode === 'worktree' ? 'is-selected' : undefined}>
                  <input
                    type="radio"
                    name="task-workspace-mode"
                    value="worktree"
                    checked={props.form.workspaceMode === 'worktree'}
                    onChange={() => props.onChange({ ...props.form, workspaceMode: 'worktree', workspaceModeSelected: true, directConcurrencyConfirmed: false })}
                    disabled={busy}
                  />
                  <span>Worktree</span>
                </label>
              </fieldset>
              <p id="task-model-push-workspace-description" className="task-model-push-mode-description">
                {props.form.workspaceMode === 'direct'
                  ? zh
                    ? '修改会直接写入项目文件'
                    : 'Changes are written directly to the project files'
                  : zh
                    ? '自动发现全部 Git 仓库，并创建或继续独立任务分支'
                    : 'Discover all Git repositories, then create or continue isolated task branches'}
              </p>
            </div>
            <div className="task-model-push-toolbar">
              <span role="status" className={discovery?.status === 'failed' ? 'task-model-push-error' : 'task-model-push-message'}>
                {discovery?.status === 'running'
                  ? zh
                    ? '正在发现项目中的 Git 仓库…'
                    : 'Discovering Git repositories in this project…'
                  : discovery?.status === 'failed'
                    ? discovery.error
                    : discovery?.status === 'not_started'
                      ? zh
                        ? '尚未发现本地仓库，可刷新后选择分支。'
                        : 'Local repositories have not been discovered yet. Refresh to select branches.'
                      : zh
                        ? '本地 Git 仓库'
                        : 'Local Git repositories'}
              </span>
              <Button variant="secondary" size="compact" onClick={props.onRefreshLocalRepositories} busy={discovery?.status === 'running'} disabled={busy || discovery?.status === 'running'}>
                {zh ? (discovery?.status === 'failed' ? '重试发现仓库' : '刷新本地仓库') : discovery?.status === 'failed' ? 'Retry discovery' : 'Refresh local repositories'}
              </Button>
            </div>
            {props.form.workspaceMode === 'worktree' && props.form.taskBranchMode === 'create' && props.form.repositorySelectionNeedsReview ? (
              <label className="task-model-push-concurrency-confirm">
                <input type="checkbox" checked={false} disabled={busy} onChange={() => props.onChange({ ...props.form, repositorySelectionNeedsReview: false })} />
                <span>{zh ? '仓库清单或已选来源分支已变化，请重新选择失效来源，并核对下方清单后勾选确认。' : 'Repositories or selected source branches changed. Reselect unavailable sources, review the list below, then confirm.'}</span>
              </label>
            ) : null}
            {props.form.workspaceMode === 'worktree' && existingEnvironments.length > 0 ? (
              <div className="task-model-push-mode-group">
                <fieldset className="task-model-push-mode-choice task-model-push-branch-choice" aria-describedby="task-model-push-branch-description">
                  <legend>{zh ? '任务分支方式' : 'Task branch mode'}</legend>
                  <label className={props.form.taskBranchMode === 'create' ? 'is-selected' : undefined}>
                    <input type="radio" name="task-branch-mode" value="create" checked={props.form.taskBranchMode === 'create'} onChange={() => props.onChange({ ...props.form, taskBranchMode: 'create' })} disabled={busy} />
                    <span>{zh ? '创建新的任务分支' : 'Create new task branches'}</span>
                  </label>
                  <label className={props.form.taskBranchMode === 'existing' ? 'is-selected' : undefined}>
                    <input
                      type="radio"
                      name="task-branch-mode"
                      value="existing"
                      checked={props.form.taskBranchMode === 'existing'}
                      onChange={() => props.onChange({ ...props.form, taskBranchMode: 'existing', environmentId: availableEnvironments[0]?.id ?? '' })}
                      disabled={busy || availableEnvironments.length === 0}
                      aria-describedby={availableEnvironments.length === 0 ? 'task-model-push-branch-unavailable' : undefined}
                    />
                    <span>{zh ? '继续已有任务分支' : 'Continue existing task branches'}</span>
                  </label>
                </fieldset>
                <p id="task-model-push-branch-description" className="task-model-push-mode-description">
                  {props.form.taskBranchMode === 'create'
                    ? zh
                      ? '从下方所选分支创建任务专用分支'
                      : 'Create a task branch from the source branch selected below'
                    : zh
                      ? '创建新对话，继续使用原来的独立工作目录和分支'
                      : 'Start a new conversation using the existing separate working folder and branch'}
                </p>
                {availableEnvironments.length === 0 ? (
                  <p id="task-model-push-branch-unavailable" className="task-model-push-mode-description">
                    {zh ? '现有任务分支正在写入或已部分关闭' : 'Existing task branches are active or partially closed'}
                  </p>
                ) : null}
              </div>
            ) : null}
            {props.form.workspaceMode === 'direct' ? (
              <div className="task-model-push-direct-summary">
                <small>
                  {zh ? '工作目录' : 'Working directory'}：{props.capabilities?.directWorkspace.path ?? '—'}
                </small>
                <p className="task-model-push-warning">{zh ? 'AI 将直接修改此目录中的文件，影响当前项目和 Git 分支。' : 'The AI will edit files directly in this folder, affecting the current project and Git branch.'}</p>
                {directWorkspaceNeedsConfirmation ? (
                  <label className="task-model-push-concurrency-confirm">
                    <input type="checkbox" checked={props.form.directConcurrencyConfirmed} onChange={(event) => props.onChange({ ...props.form, directConcurrencyConfirmed: event.currentTarget.checked })} disabled={busy} />
                    <span>
                      {zh
                        ? `当前已有 ${props.capabilities?.directWorkspace.activeWritableConversationCount ?? 0} 条可写会话使用这个目录；我了解并发修改可能互相覆盖。`
                        : `${props.capabilities?.directWorkspace.activeWritableConversationCount ?? 0} writable conversation(s) already use this directory; I understand concurrent changes may overwrite each other.`}
                    </span>
                  </label>
                ) : null}
              </div>
            ) : props.form.taskBranchMode === 'existing' ? (
              <section className="task-model-push-existing-environment" aria-labelledby="task-model-push-existing-environment-title">
                <span className="task-model-push-section-heading">
                  <strong id="task-model-push-existing-environment-title">{zh ? '选择已有任务分支' : 'Choose existing task branches'}</strong>
                  <small>{zh ? '多仓库任务会继续使用原来的全部工作目录' : 'Tasks with multiple repositories will keep using all their original working folders'}</small>
                </span>
                <ZeusSelect
                  size="regular"
                  ariaLabel={zh ? '选择已有任务分支' : 'Choose existing task branches'}
                  value={props.form.environmentId}
                  options={existingEnvironments.map((environment) => ({
                    value: environment.id,
                    label: taskPushEnvironmentLabel(environment, zh),
                    group: environment.available ? (zh ? '可继续' : 'Available') : zh ? '暂不可用' : 'Unavailable',
                    disabled: !environment.available,
                  }))}
                  onChange={(environmentId) => props.onChange({ ...props.form, environmentId })}
                  disabled={busy || availableEnvironments.length === 0}
                  searchPlaceholder={zh ? '搜索任务分支或仓库' : 'Search task branches or repositories'}
                  emptyLabel={zh ? '没有匹配的任务分支' : 'No matching task branches'}
                />
                {selectedEnvironment ? (
                  <ul className="task-model-push-existing-repositories">
                    {environmentRepositories.map((repository) => (
                      <li key={`${repository.repositoryId ?? repository.repositoryRelativePath}:${repository.branchName}`}>
                        <span>{repository.repositoryName}</span>
                        <code>{repository.branchName}</code>
                        <small>{'unavailable' in repository && repository.unavailable ? (zh ? '不可用' : 'Unavailable') : zh ? `来源：${repository.sourceBranch}` : `Source: ${repository.sourceBranch}`}</small>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="task-model-push-error" role="alert">
                    {zh ? '请选择一组当前可继续的任务分支。' : 'Choose a task branch environment that is currently available.'}
                  </p>
                )}
                <UnavailableTaskRepositories repositories={environmentRepositoryIndex?.unavailableRepositories?.filter((entry) => entry.environmentId === props.form.environmentId && !entry.workspaceId)} zh={zh} />
                {environmentRepositoryError ? <VisibleApplicationError error={environmentRepositoryError} language={zh ? 'zh-CN' : 'en'} /> : null}
                {pendingEnvironmentRepositories.length > 0 ? (
                  <details>
                    <summary>{zh ? `按需补入仓库（${pendingEnvironmentRepositories.length}）` : `Add repositories as needed (${pendingEnvironmentRepositories.length})`}</summary>
                    <ul className="task-model-push-existing-repositories">
                      {pendingEnvironmentRepositories.map((repository) => (
                        <li key={repository.repositoryId}>
                          <span data-icon-tooltip={repository.relativePath}>{repository.repositoryName}</span>
                          <Button
                            variant="secondary"
                            size="compact"
                            busy={attachingRepositoryId === repository.repositoryId}
                            disabled={busy || !selectedEnvironment?.available}
                            onClick={() => attachEnvironmentRepository(repository.repositoryId)}
                          >
                            {zh ? '补入当前环境' : 'Add to this environment'}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </section>
            ) : !props.capabilities ? (
              <p className={props.status === 'error' ? 'task-model-push-error' : 'task-model-push-message'} role={props.status === 'error' ? 'alert' : undefined}>
                {props.status === 'error' ? (
                  <VisibleApplicationError error={props.error ?? (zh ? 'Git 仓库检查未完成。' : 'The Git repository check did not complete.')} language={zh ? 'zh-CN' : 'en'} />
                ) : zh ? (
                  '正在读取任务工作区与 Git 仓库…'
                ) : (
                  'Loading the task workspace and Git repositories…'
                )}
              </p>
            ) : repositories.length > 0 ? (
              <div className="task-model-push-repository-list">
                {repositories.length > 1 ? (
                  <section className="task-model-push-batch-source" aria-labelledby="task-model-push-batch-source-title">
                    <span className="task-model-push-batch-source-heading">
                      <strong id="task-model-push-batch-source-title">{zh ? '批量选择来源分支' : 'Select source branch for all repositories'}</strong>
                      <small>{zh ? `${repositories.length} 个仓库` : `${repositories.length} repositories`}</small>
                    </span>
                    {commonSources.length > 0 ? (
                      <BranchPicker
                        zh={zh}
                        ariaLabel={zh ? '批量选择来源分支' : 'Select source branch for all repositories'}
                        ariaDescribedBy="task-model-push-batch-source-description"
                        value={selectedCommonSource}
                        triggerLabel={
                          selectedCommonSource ? selectedCommonSource.ref : hasRepositorySourceSelection ? (zh ? '逐仓选择不一致' : 'Repository selections differ') : zh ? '批量选择来源分支' : 'Select a source branch for all repositories'
                        }
                        localBranches={commonSources.filter((source) => source.kind === 'local').map((source) => source.ref)}
                        remoteBranches={commonSources.filter((source) => source.kind === 'remote').map((source) => source.ref)}
                        onChange={applyCommonSource}
                        disabled={busy || props.refreshingRepositoryId !== null}
                      />
                    ) : (
                      <p className="task-model-push-batch-source-empty" role="status">
                        {zh ? '没有全部仓库共同拥有且来源一致的分支，请继续逐仓选择。' : 'No source branch with the same origin exists in every repository. Select each repository below.'}
                      </p>
                    )}
                    <small id="task-model-push-batch-source-description" aria-live="polite">
                      {selectedCommonSource
                        ? zh
                          ? `已将 ${selectedCommonSource.label} 应用到全部仓库；仍可逐仓调整。`
                          : `${selectedCommonSource.label} is applied to every repository. You can still adjust repositories individually.`
                        : commonSources.length > 0 && hasRepositorySourceSelection
                          ? zh
                            ? '当前逐仓选择不一致；可重新批量应用，也可保留现状。'
                            : 'Repository selections currently differ. Apply a common branch again or keep the individual choices.'
                          : zh
                            ? '这里只显示全部仓库都存在的同来源分支；应用后仍可逐仓调整。'
                            : 'Only branches with the same origin in every repository are shown. You can still adjust repositories individually.'}
                    </small>
                  </section>
                ) : null}
                {repositories.map((repository) => {
                  const selection = props.form.repositorySelections[repository.id] ?? {
                    sourceRef: '',
                    branchName: repository.suggestedBranchName,
                    includeLocalChanges: false,
                  };
                  const selectedSource = repository.sourceRefs.find((source) => source.ref === selection.sourceRef);
                  const currentLocalSource = repository.sourceRefs.find((source) => source.kind === 'local' && source.current);
                  /** 选中态使用原引用对应的短名称和分支类型。 */
                  const selectedBranch = selectedSource ? { ref: taskPushBranchRef(selectedSource), kind: selectedSource.kind } : undefined;
                  /** unborn 来源的项目文件就是初始代码，不作为可选的“未提交修改”。 */
                  const selectedSourceUnborn = !repository.headSha && selectedSource?.kind === 'local' && selectedSource.current;
                  const refreshing = props.refreshingRepositoryId === repository.id;
                  return (
                    <section key={repository.id} className="task-model-push-repository" aria-label={repository.name}>
                      <div className="task-model-push-repository-heading">
                        <span>
                          <strong>{repository.name}</strong>
                          <small>{repository.relativePath}</small>
                        </span>
                        <Button variant="secondary" size="compact" busy={refreshing} onClick={() => props.onRefreshRepository(repository.id)} disabled={busy || refreshing || !repository.defaultRemoteName}>
                          {refreshing ? (zh ? '正在刷新…' : 'Refreshing…') : zh ? '刷新远端分支' : 'Refresh remote branches'}
                        </Button>
                      </div>
                      {repository.unavailableReason ? (
                        <p className="task-model-push-error" role="alert">
                          {repository.unavailableReason}
                        </p>
                      ) : null}
                      <div className="task-model-push-workspace-grid">
                        <label>
                          <span>{zh ? '来源分支（必选）' : 'Source branch (required)'}</span>
                          <BranchPicker
                            zh={zh}
                            ariaLabel={`${repository.name} ${zh ? '来源分支' : 'source branch'}`}
                            triggerLabel={selectedBranch?.ref ?? (zh ? '选择来源分支' : 'Select source branch')}
                            value={selectedBranch}
                            currentBranch={currentLocalSource ? taskPushBranchRef(currentLocalSource) : undefined}
                            localBranches={repository.sourceRefs.filter((source) => source.kind === 'local').map(taskPushBranchRef)}
                            remoteBranches={repository.sourceRefs.filter((source) => source.kind === 'remote').map(taskPushBranchRef)}
                            onChange={(ref, kind) => {
                              /** 返回给推送表单的值必须是既有候选的完整引用。 */
                              const sourceRef = repository.sourceRefs.find((source) => source.kind === kind && taskPushBranchRef(source) === ref)?.ref;
                              if (!sourceRef) return;
                              props.onChange({
                                ...props.form,
                                repositorySelections: { ...props.form.repositorySelections, [repository.id]: { ...selection, sourceRef } },
                              });
                            }}
                            disabled={!props.capabilities || busy || refreshing}
                          />
                        </label>
                        <label>
                          <span>{zh ? '新分支' : 'New branch'}</span>
                          <input
                            value={selection.branchName}
                            onChange={(event) =>
                              props.onChange({
                                ...props.form,
                                repositorySelections: { ...props.form.repositorySelections, [repository.id]: { ...selection, branchName: event.target.value } },
                              })
                            }
                            disabled={busy}
                            spellCheck={false}
                          />
                        </label>
                      </div>
                      <p className={repository.remoteRefreshError ? 'task-model-push-error' : 'task-model-push-warning'}>
                        {repository.remoteRefreshError ? (
                          <VisibleApplicationError error={repository.remoteRefreshError} language={zh ? 'zh-CN' : 'en'} />
                        ) : repository.remoteRefreshStatus === 'succeeded' ? (
                          zh ? (
                            '远端分支已手动刷新。来源分支仍由你选择。'
                          ) : (
                            'Remote branches were refreshed manually. The source branch remains your choice.'
                          )
                        ) : repository.defaultRemoteName ? (
                          zh ? (
                            '当前展示本地分支和本机已知的远端分支；需要最新远端状态时再手动刷新。'
                          ) : (
                            'Local branches and locally known remote branches are shown. Refresh manually when current remote state is needed.'
                          )
                        ) : selectedSourceUnborn ? (
                          zh ? (
                            '该仓库尚无首次提交，将把当前项目文件带入独立工作树。完成提交后可直接交付到来源分支。'
                          ) : (
                            'This repository has no first commit. Current project files will seed the isolated worktree and can be delivered back after commit.'
                          )
                        ) : zh ? (
                          '该仓库没有远端，将使用本地分支的代码。默认不包含未提交的修改。'
                        ) : (
                          'This repository has no remote, so local branch code will be used. Uncommitted changes are excluded by default.'
                        )}
                      </p>
                      {selectedSource?.kind === 'local' && repository.clean === false && !selectedSourceUnborn ? (
                        <label className="task-model-push-concurrency-confirm">
                          <input
                            type="checkbox"
                            checked={selection.includeLocalChanges}
                            onChange={(event) =>
                              props.onChange({
                                ...props.form,
                                repositorySelections: {
                                  ...props.form.repositorySelections,
                                  [repository.id]: {
                                    ...selection,
                                    includeLocalChanges: event.currentTarget.checked,
                                  },
                                },
                              })
                            }
                            disabled={busy}
                          />
                          <span>{zh ? '包含当前项目目录中尚未提交的修改。' : 'Include uncommitted changes from the current project folder.'}</span>
                        </label>
                      ) : null}
                    </section>
                  );
                })}
              </div>
            ) : discovery?.status === 'completed' ? (
              <p className="task-model-push-error" role="alert">
                {zh ? '项目目录下没有发现 Git 仓库。请先自行初始化仓库，或改用“直接使用项目目录”。' : 'No Git repository was found. Initialize one first, or use the project directory directly.'}
              </p>
            ) : null}
            {props.form.workspaceMode === 'worktree' && props.form.taskBranchMode === 'create' ? (
              <small className="task-model-push-worktree-root">
                {zh ? '新工作区路径' : 'New workspace path'}：{props.capabilities?.git.worktreeRoot ?? '—'}/&lt;{zh ? '项目' : 'project'}&gt;/&lt;{zh ? '推送标识' : 'push-id'}&gt;/{props.task.taskCode ?? props.task.id}
              </small>
            ) : null}
          </section>
        </div>

        <footer className="task-model-push-footer">
          <small>
            {modelSetupRequired
              ? zh
                ? '接入完成后返回这里，再次确认才会开始。'
                : 'After setup, return here and confirm again to start.'
              : zh
                ? '确认后创建会话，开始执行这个任务。'
                : 'Confirm to create a conversation and start this task.'}
          </small>
          <span>
            <Button variant="secondary" size="regular" onClick={props.onClose} disabled={busy}>
              {zh ? '取消' : 'Cancel'}
            </Button>
            <Button
              data-task-push-primary
              type={modelSetupRequired && props.onConnectModel ? 'button' : 'submit'}
              onClick={modelSetupRequired ? props.onConnectModel : undefined}
              variant="primary"
              size="regular"
              busy={busy}
              disabled={
                busy ||
                !props.capabilities ||
                props.status === 'loading' ||
                (!modelSetupRequired && Boolean(unavailableNoteAttachment)) ||
                (!modelSetupRequired && (!props.form.model || !selectedModel)) ||
                (!modelSetupRequired && !contextCapacitySelectionAllowed(props.form.contextCapacityTokens, selectedModel?.contextCapacity)) ||
                (!modelSetupRequired &&
                  (props.form.workspaceMode === 'direct'
                    ? directWorkspaceNeedsConfirmation && !props.form.directConcurrencyConfirmed
                    : props.form.taskBranchMode === 'existing'
                      ? !selectedEnvironment?.available
                      : !discovery?.completedAt ||
                        Boolean(props.form.repositorySelectionNeedsReview) ||
                        repositories.length === 0 ||
                        repositories.some((repository) => {
                          const selection = props.form.repositorySelections[repository.id];
                          return !selection?.sourceRef || !selection.branchName.trim();
                        })))
              }
            >
              {props.status === 'submitting' ? (zh ? '正在推送…' : 'Pushing…') : modelSetupRequired ? (zh ? '连接模型' : 'Connect a model') : zh ? '推送任务' : 'Push task'}
            </Button>
          </span>
        </footer>
      </Form>
    </ModalPortal>
  );
  return modal;
}

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowClockwiseIcon as Refresh } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ClockCountdownIcon as Clock } from '@phosphor-icons/react/dist/csr/ClockCountdown';
import { PauseIcon as Pause } from '@phosphor-icons/react/dist/csr/Pause';
import { PlayIcon as Play } from '@phosphor-icons/react/dist/csr/Play';
import { PlusIcon as Plus } from '@phosphor-icons/react/dist/csr/Plus';
import { TrashIcon as Trash } from '@phosphor-icons/react/dist/csr/Trash';
import {
  Button,
  ClockTimeInput,
  FormDialog,
  MotionPresence,
  SkillSelector,
  ZeusSelect,
  codexCapabilitiesChangedEvent,
  formatAutomationOnceInput,
  formatVisibleApplicationError,
  formatZeusDateTime,
  hasValidAutomationWeekdays,
  isAcpAgentKind,
  parseAutomationOnceInput,
  temporaryWorkspaceId,
  type AutomationBlockStrategy,
  type AutomationConversationMode,
  type AutomationPermissionMode,
  type AutomationTaskInput,
  type AutomationTaskRecord,
  type AutomationTriggerKind,
  type CodexTaskPushModelCapability,
  type DashboardClient,
  type ProjectRecord,
} from '../toolPageHost.js';

/** 表单保留当地时间文本，避免输入过程中反复转换 UTC 并改变回显。 */
type Draft = Omit<AutomationTaskInput, 'pluginIds'> & {
  onceAtText: string;
  pluginIds: string[];
  maxRunsPerDayText: string;
  maxTokensPerDayText: string;
};

const allProjectsValue = '__all_projects__';
/** 无项目选项只改变用户目标范围，运行时目录由服务端托管。 */
const noProjectValue = '__no_project__';
/** 选项按周一至周日显示，值沿用排程的星期编号。 */
const weekdayOptions = [
  { value: '1', zh: '周一', en: 'Mon' },
  { value: '2', zh: '周二', en: 'Tue' },
  { value: '3', zh: '周三', en: 'Wed' },
  { value: '4', zh: '周四', en: 'Thu' },
  { value: '5', zh: '周五', en: 'Fri' },
  { value: '6', zh: '周六', en: 'Sat' },
  { value: '0', zh: '周日', en: 'Sun' },
];

const acpRuntimeLabels = { antigravity: 'Google Antigravity', grok: 'Grok Build' } as const;

/** 每周排程需要有效执行日，表单提交与旧规则恢复使用同一口径。 */
function weeklyScheduleNeedsDays(rule: Pick<Draft, 'triggerKind' | 'triggerConfig'>): boolean {
  return rule.triggerKind === 'weekly' && !hasValidAutomationWeekdays(rule.triggerConfig?.weekdays);
}

/** 使用来源与模型双键定位能力目录中的准确模型，避免跨供应商同名冲突。 */
function encodeModelKey(sourceId: string, modelId: string): string {
  return `${sourceId}\0${modelId}`;
}

function modelSourceKey(model: CodexTaskPushModelCapability): string {
  return model.sourceId || model.agentKind || 'codex';
}

function findAutomationModel(models: readonly CodexTaskPushModelCapability[], sourceId?: string, modelId?: string): CodexTaskPushModelCapability | undefined {
  if (!modelId || modelId === 'inherit') return undefined;
  const targetSource = sourceId && sourceId !== 'inherit' ? sourceId : 'codex';
  return models.find((candidate) => modelSourceKey(candidate) === targetSource && candidate.model === modelId) ?? models.find((candidate) => candidate.id === modelId);
}

/** 选取默认可用模型：优先服务端首选模型，其次首个可用模型。 */
function pickDefaultModel(models: readonly CodexTaskPushModelCapability[], preferredModel?: string | null): CodexTaskPushModelCapability | undefined {
  if (preferredModel) {
    const matched = models.find((candidate) => (candidate.id === preferredModel || candidate.model === preferredModel) && candidate.available !== false);
    if (matched) return matched;
  }
  return models.find((candidate) => candidate.available !== false) ?? models[0];
}

/** ACP 运行时在非完全访问下执行命令会暂停等待审批，列表与编辑表单共用同一判定。 */
function acpApprovalRuntime(permissionMode: AutomationPermissionMode | undefined, modelSourceId?: string | null, selectedModel?: CodexTaskPushModelCapability): string | null {
  if ((permissionMode ?? 'read-only') === 'full-access') return null;
  const agentKind = selectedModel?.agentKind ?? modelSourceId;
  return isAcpAgentKind(agentKind) ? acpRuntimeLabels[agentKind] : null;
}

/** 自动化仅管理规则；通知中心负责查看运行结果。 */
export function AutomationsWorkspace(props: { client: DashboardClient | null; projects: ProjectRecord[]; language: 'zh-CN' | 'en-US' }) {
  const zh = props.language === 'zh-CN';
  /** 临时会话是技术工作区，不得作为用户项目出现在目标列表。 */
  const userProjects = props.projects.filter((project) => project.id !== temporaryWorkspaceId);
  const [tasks, setTasks] = useState<AutomationTaskRecord[]>([]);
  /** 模型目录来自全局只读接口，与设置页和会话共享同一来源。 */
  const [models, setModels] = useState<CodexTaskPushModelCapability[]>([]);
  const [preferredModel, setPreferredModel] = useState<string | null>(null);
  /** 追问原会话时，仅读取当前单个目标项目的未归档原生会话。 */
  const [projectConversations, setProjectConversations] = useState<Array<{ id: string; title: string }>>([]);
  const [projectConversationsLoading, setProjectConversationsLoading] = useState(false);
  const [projectConversationsError, setProjectConversationsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 读取失败只影响列表新鲜度，不能覆盖已确认的写入结果。 */
  const [refreshError, setRefreshError] = useState<string | null>(null);
  /** 较早的刷新或已卸载页面不能覆盖当前目录。 */
  const refreshRevision = useRef(0);
  /** 旧客户端的迟到回执只确认原操作，不能改写当前页面。 */
  const viewOwner = useRef(props.client);
  viewOwner.current = props.client;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(props.projects));
  /** 一次性输入按规则时区解析，未改动的已保存时间保留原精度。 */
  const onceAt = draft.triggerKind === 'once' ? resolveDraftOnceAt(draft) : null;
  /** 表单和提交入口共用校验，单次需要执行时间，每周需要执行日。 */
  const triggerValid = (draft.triggerKind !== 'once' || onceAt !== null) && !weeklyScheduleNeedsDays(draft);
  const [fullAccessAcknowledged, setFullAccessAcknowledged] = useState(false);
  /** 删除前保留任务，只有确认成功才关闭弹窗。 */
  const [pendingDelete, setPendingDelete] = useState<AutomationTaskRecord | null>(null);

  async function refresh(): Promise<void> {
    if (!props.client) return;
    const revision = ++refreshRevision.current;
    setLoading(true);
    setRefreshError(null);
    try {
      const [nextTasks, nextModels] = await Promise.allSettled([props.client.loadAutomations(), props.client.loadGlobalModelCapabilities()]);
      if (revision !== refreshRevision.current) return;
      if (nextTasks.status === 'fulfilled') setTasks(nextTasks.value);
      if (nextModels.status === 'fulfilled') {
        setModels(nextModels.value.models);
        setPreferredModel(nextModels.value.preferredModel ?? null);
      }
      const failure = nextTasks.status === 'rejected' ? nextTasks : nextModels.status === 'rejected' ? nextModels : null;
      if (failure) setRefreshError(`${zh ? '目录暂未更新：' : 'Directory could not be refreshed: '}${formatVisibleApplicationError(failure.reason, zh ? 'zh-CN' : 'en')}`);
    } finally {
      if (revision === refreshRevision.current) setLoading(false);
    }
  }

  useEffect(() => {
    viewOwner.current = props.client;
    setBusyId(null);
    void refresh();
    const reloadModels = (): void => {
      if (!props.client) return;
      void props.client
        .loadGlobalModelCapabilities()
        .then((snapshot) => {
          if (viewOwner.current !== props.client) return;
          setModels(snapshot.models);
          setPreferredModel(snapshot.preferredModel ?? null);
        })
        .catch(() => undefined);
    };
    window.addEventListener(codexCapabilitiesChangedEvent, reloadModels);
    return () => {
      refreshRevision.current += 1;
      window.removeEventListener(codexCapabilitiesChangedEvent, reloadModels);
      if (viewOwner.current === props.client) viewOwner.current = null;
    };
  }, [props.client]);

  const singleProjectId = draft.projectIds.length === 1 ? draft.projectIds[0] : null;

  useEffect(() => {
    setProjectConversations([]);
    setProjectConversationsError(null);
    if (!props.client || !editingId || draft.conversationMode !== 'original' || !singleProjectId) {
      setProjectConversationsLoading(false);
      return;
    }
    let active = true;
    setProjectConversationsLoading(true);
    void props.client
      .loadProjectConversationChoices(singleProjectId)
      .then((snapshot) => {
        if (!active) return;
        const choices = (snapshot.choices ?? snapshot.items ?? []).filter((item) => !item.archived && item.transportKind === 'codex_native');
        setProjectConversations(choices.map((item) => ({ id: item.id, title: item.title || item.id })));
      })
      .catch((cause: unknown) => {
        if (active) setProjectConversationsError(formatVisibleApplicationError(cause, zh ? 'zh-CN' : 'en'));
      })
      .finally(() => {
        if (active) setProjectConversationsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [draft.conversationMode, editingId, props.client, singleProjectId, zh]);

  /** 模型目录就绪后，为尚未指定模型的新建草稿补填默认模型。 */
  useEffect(() => {
    if (editingId !== 'new' || draft.modelId || !models.length) return;
    const defaultModel = pickDefaultModel(models, preferredModel);
    if (!defaultModel) return;
    setDraft((current) => (current.modelId ? current : applyModelToDraft(current, defaultModel)));
  }, [draft.modelId, editingId, models, preferredModel]);

  const selectedModel = useMemo(() => findAutomationModel(models, draft.modelSourceId, draft.modelId), [draft.modelId, draft.modelSourceId, models]);
  const selectedModelValue = draft.modelSourceId && draft.modelId && draft.modelId !== 'inherit' ? encodeModelKey(draft.modelSourceId, draft.modelId) : '';
  const modelOptions = useMemo(() => {
    const items = models.map((model) => ({
      value: encodeModelKey(modelSourceKey(model), model.model),
      label: model.displayName || model.model,
      group: model.sourceName || model.agentKind || 'Codex',
      disabled: model.available === false,
      searchText: `${model.model} ${model.displayName ?? ''} ${model.sourceName ?? ''}`,
    }));
    if (selectedModelValue && !items.some((item) => item.value === selectedModelValue)) {
      items.unshift({
        value: selectedModelValue,
        label: zh ? `${draft.modelId}（当前不可用，请重选）` : `${draft.modelId} (unavailable, reselect)`,
        group: zh ? '需要重选' : 'Reselect',
        disabled: true,
        searchText: draft.modelId ?? '',
      });
    }
    return items;
  }, [draft.modelId, models, selectedModelValue, zh]);

  const acpApprovalRuntimeName = acpApprovalRuntime(draft.permissionMode, draft.modelSourceId, selectedModel);
  const allProjectsSelected = userProjects.length > 0 && userProjects.every((project) => draft.projectIds.includes(project.id));
  const projectOptions = [
    { value: noProjectValue, label: zh ? '不使用任何项目' : 'Work without a project', group: zh ? '工作范围' : 'Work scope' },
    ...(userProjects.length > 0 ? [{ value: allProjectsValue, label: zh ? `全选项目（${userProjects.length}）` : `Select all projects (${userProjects.length})`, group: zh ? '批量选择' : 'Bulk selection' }] : []),
    ...userProjects.map((project) => ({ value: project.id, label: project.name, group: zh ? '项目' : 'Projects', searchText: project.localPath })),
  ];
  const projectSelectionValues = draft.projectIds.length === 0 ? [noProjectValue] : allProjectsSelected ? [allProjectsValue, ...draft.projectIds] : draft.projectIds;
  const selectedProjectNames = draft.projectIds.map((id) => userProjects.find((project) => project.id === id)?.name ?? id);
  const projectTriggerLabel = allProjectsSelected
    ? zh
      ? `全部 ${userProjects.length} 个项目`
      : `All ${userProjects.length} projects`
    : selectedProjectNames.length === 0
      ? zh
        ? '不使用任何项目'
        : 'Work without a project'
      : selectedProjectNames.length === 1
        ? selectedProjectNames[0]
        : zh
          ? `已选择 ${selectedProjectNames.length} 个项目`
          : `${selectedProjectNames.length} projects selected`;

  /** 必须选择可用模型；追加原会话时必须选中当前单项目的未归档会话。 */
  const modelValid = Boolean(selectedModel && selectedModel.available !== false);
  const conversationValid = draft.conversationMode !== 'original' || (Boolean(singleProjectId) && !projectConversationsLoading && Boolean(draft.originalConversationId) && projectConversations.some((item) => item.id === draft.originalConversationId));
  const configValid = modelValid && conversationValid;

  /** 创建时重置草稿并预填默认模型，弹窗负责初始焦点。 */
  function startCreate(): void {
    const defaultModel = pickDefaultModel(models, preferredModel);
    const initial = emptyDraft(props.projects);
    setEditingId('new');
    setDraft(defaultModel ? applyModelToDraft(initial, defaultModel) : initial);
    setFullAccessAcknowledged(false);
    setError(null);
  }

  /** 编辑沿用已保存配置，不改变运行状态。 */
  function startEdit(task: AutomationTaskRecord): void {
    const hasExplicitModel = Boolean(task.modelId && task.modelId !== 'inherit' && task.modelSourceId && task.modelSourceId !== 'inherit');
    const matched = hasExplicitModel ? findAutomationModel(models, task.modelSourceId, task.modelId) : undefined;
    const fallbackModel = !hasExplicitModel ? pickDefaultModel(models, preferredModel) : undefined;
    const baseDraft: Draft = {
      name: task.name,
      description: task.description,
      prompt: task.prompt,
      projectIds: task.projectIds,
      action: { kind: 'conversation' },
      triggerKind: task.triggerKind,
      triggerConfig: task.triggerConfig,
      onceAtText: formatAutomationOnceInput(task.triggerConfig.at, task.timezone),
      timezone: task.timezone,
      conversationMode: task.projectIds.length === 1 ? task.conversationMode : 'independent',
      originalConversationId: task.projectIds.length === 1 && task.conversationMode === 'original' ? task.originalConversationId : null,
      permissionMode: task.permissionMode,
      modelSourceId: matched ? modelSourceKey(matched) : hasExplicitModel ? task.modelSourceId : '',
      modelId: matched ? matched.model : hasExplicitModel ? task.modelId : '',
      reasoningEffort: task.reasoningEffort,
      serviceTier: task.serviceTier,
      fastMode: task.fastMode,
      skillId: task.skillId,
      pluginIds: task.pluginIds,
      blockStrategy: task.blockStrategy,
      queueCapacity: task.queueCapacity,
      maxRunsPerDay: task.maxRunsPerDay,
      maxRunsPerDayText: task.maxRunsPerDay?.toString() ?? '',
      maxTokensPerDay: task.maxTokensPerDay,
      maxTokensPerDayText: task.maxTokensPerDay?.toString() ?? '',
      retentionDays: task.retentionDays,
      notifications: task.notifications,
    };
    setEditingId(task.id);
    setDraft(fallbackModel ? applyModelToDraft(baseDraft, fallbackModel) : baseDraft);
    setFullAccessAcknowledged(false);
    setError(null);
  }

  /** 保存期间锁定表单，权限确认仍按既有服务流程执行。 */
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!props.client || !editingId || busyId || !configValid || !triggerValid) return;
    setBusyId(editingId);
    setError(null);
    const owner = props.client;
    try {
      const input = normalizeDraft(draft, onceAt);
      const saved = editingId === 'new' ? await props.client.createAutomation(input) : await props.client.updateAutomation(editingId, tasks.find((task) => task.id === editingId)!.revision, input);
      if (viewOwner.current !== owner) return;
      /** 授权保存属于后续写入；其失败不能让重试再次创建已经保存的规则。 */
      setTasks((current) => (current.some((task) => task.id === saved.id) ? current.map((task) => (task.id === saved.id ? saved : task)) : [saved, ...current]));
      setEditingId(saved.id);
      refreshRevision.current += 1;
      setLoading(false);
      if (saved.permissionMode === 'full-access' && fullAccessAcknowledged) await props.client.setAutomationFullAccessGrant(saved.id, saved.revision, true);
      if (viewOwner.current !== owner) return;
      setEditingId(null);
      await refresh();
    } catch (cause) {
      if (viewOwner.current === owner) setError(formatVisibleApplicationError(cause, zh ? 'zh-CN' : 'en'));
    } finally {
      if (viewOwner.current === owner) setBusyId(null);
    }
  }

  /** 所有列表操作共用等待状态，避免同时提交后互相覆盖反馈。 */
  async function mutate(id: string, operation: () => Promise<unknown>): Promise<boolean> {
    if (busyId) return false;
    setBusyId(id);
    setError(null);
    const owner = props.client;
    try {
      await operation();
      if (viewOwner.current !== owner) return false;
      await refresh();
      return viewOwner.current === owner;
    } catch (cause) {
      if (viewOwner.current === owner) setError(formatVisibleApplicationError(cause, zh ? 'zh-CN' : 'en'));
      return false;
    } finally {
      if (viewOwner.current === owner) setBusyId(null);
    }
  }

  if (!props.client) {
    return (
      <section className="automations-workspace">
        <p role="alert">{zh ? '自动化服务尚未连接。' : 'Automation service is not connected.'}</p>
      </section>
    );
  }

  const editingTask = editingId && editingId !== 'new' ? tasks.find((task) => task.id === editingId) : undefined;

  return (
    <section className="automations-workspace" aria-labelledby="automations-title">
      <header className="automations-header">
        <div>
          <h1 id="automations-title">{zh ? '自动化' : 'Automations'}</h1>
          <p>{zh ? '按计划或事件自动发起模型会话，在通知中心查看运行结果。' : 'Schedule or trigger model conversations automatically and view results in notifications.'}</p>
        </div>
        <div className="automations-header-actions">
          <Button aria-label={zh ? '刷新自动化' : 'Refresh automations'} onClick={() => refresh()} busy={loading} disabled={loading || Boolean(busyId)}>
            <Refresh aria-hidden="true" />
            {zh ? '刷新' : 'Refresh'}
          </Button>
          <Button variant="primary" onClick={startCreate} disabled={loading || Boolean(busyId)}>
            <Plus aria-hidden="true" />
            {zh ? '新建自动化' : 'New automation'}
          </Button>
        </div>
      </header>

      {(error || refreshError) && !editingId && !pendingDelete ? (
        <p className="automations-error" role="alert">
          {error ?? refreshError}
        </p>
      ) : null}
      <div className="automations-layout">
        <div className="automations-list" aria-busy={loading}>
          {loading && !tasks.length ? (
            <div className="automations-empty" role="status">
              {zh ? '正在读取自动化…' : 'Loading automations…'}
            </div>
          ) : tasks.length ? (
            tasks.map((task) => {
              const rowModel = findAutomationModel(models, task.modelSourceId, task.modelId);
              const rowAcpRuntime = acpApprovalRuntime(task.permissionMode, task.modelSourceId, rowModel);
              const hasModel = Boolean(task.modelId && task.modelId !== 'inherit' && task.modelSourceId && task.modelSourceId !== 'inherit');
              const modelLabel = rowModel?.displayName || (hasModel ? task.modelId : zh ? '待确认模型' : 'Model required');
              return (
                <article className="automation-row" key={task.id} data-status={task.status}>
                  <Button unstyled type="button" className="automation-row-main" disabled={Boolean(busyId)} onClick={() => startEdit(task)}>
                    <span className="automation-status-dot" aria-hidden="true" />
                    <span>
                      <strong>{task.name}</strong>
                      <small>
                        {projectNames(task.projectIds, props.projects, zh)} · {modelLabel}
                      </small>
                      {task.migrationIssue ? <small className="automation-warning">{task.migrationIssue}</small> : null}
                      {weeklyScheduleNeedsDays(task) ? <small className="automation-warning">{zh ? '请补选执行日后继续。' : 'Select run days before resuming.'}</small> : null}
                      {rowAcpRuntime ? <small className="automation-warning">{zh ? `${rowAcpRuntime}：非完全访问下执行命令会暂停审批。` : `${rowAcpRuntime}: commands pause for approval outside Full access.`}</small> : null}
                    </span>
                    <span className="automation-row-schedule">{scheduleLabel(task, zh)}</span>
                  </Button>
                  <div className="automation-row-actions">
                    {task.status === 'active' && hasModel ? (
                      <Button
                        className="automation-icon-action"
                        data-icon-tooltip={zh ? '立即运行' : 'Run now'}
                        aria-label={`${zh ? '立即运行' : 'Run'} ${task.name}`}
                        busy={busyId === `run:${task.id}`}
                        disabled={Boolean(busyId)}
                        onClick={() => mutate(`run:${task.id}`, () => props.client!.runAutomation(task.id))}
                      >
                        <Play aria-hidden="true" />
                      </Button>
                    ) : null}
                    <Button
                      className="automation-icon-action"
                      data-icon-tooltip={task.status === 'active' ? (zh ? '暂停' : 'Pause') : zh ? '继续' : 'Resume'}
                      aria-label={`${task.status === 'active' ? (zh ? '暂停' : 'Pause') : zh ? '继续' : 'Resume'} ${task.name}`}
                      busy={busyId === `status:${task.id}`}
                      disabled={Boolean(busyId) || (task.status === 'paused' && (weeklyScheduleNeedsDays(task) || Boolean(task.migrationIssue) || !hasModel))}
                      onClick={() => mutate(`status:${task.id}`, () => props.client!.setAutomationStatus(task.id, task.status === 'active' ? 'paused' : 'active'))}
                    >
                      {task.status === 'active' ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
                    </Button>
                    <Button
                      className="automation-icon-action"
                      variant="danger"
                      data-icon-tooltip={zh ? '删除' : 'Delete'}
                      aria-label={`${zh ? '删除' : 'Delete'} ${task.name}`}
                      disabled={Boolean(busyId)}
                      onClick={() => setPendingDelete(task)}
                    >
                      <Trash aria-hidden="true" />
                    </Button>
                  </div>
                </article>
              );
            })
          ) : (
            <EmptyState title={zh ? '还没有自动化' : 'No automations yet'} body={zh ? '创建自动化，让重复工作按时执行。' : 'Create an automation to run recurring work on a schedule.'} />
          )}
        </div>
      </div>
      <MotionPresence>
        {editingId ? (
          <FormDialog
            className="automation-editor"
            title={editingId === 'new' ? (zh ? '新建自动化' : 'New automation') : zh ? '编辑自动化' : 'Edit automation'}
            zh={zh}
            busy={Boolean(busyId)}
            submitLabel={editingId === 'new' ? (zh ? '创建并启用' : 'Create and enable') : zh ? '保存更改' : 'Save changes'}
            submitBusyLabel={editingId === 'new' ? undefined : zh ? '保存中…' : 'Saving…'}
            submitDisabled={!draft.name.trim() || !draft.prompt.trim() || !configValid || !triggerValid || (draft.permissionMode === 'full-access' && !fullAccessAcknowledged)}
            onClose={() => setEditingId(null)}
            onSubmit={(event) => submit(event)}
          >
            {error ? (
              <p className="automations-error" role="alert">
                {error}
              </p>
            ) : null}
            {/* 内容与设置共用滚动区域，窄窗口按原顺序排列。 */}
            <div className="automation-editor-layout">
              <fieldset className="automation-form-section automation-editor-content">
                <legend>{zh ? '执行内容' : 'Instructions and projects'}</legend>
                <label>
                  <span>{zh ? '名称' : 'Name'}</span>
                  <input required maxLength={120} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })} />
                </label>
                <label>
                  <span>{zh ? '指令' : 'Instruction'}</span>
                  <textarea required rows={7} value={draft.prompt} onChange={(event) => setDraft({ ...draft, prompt: event.currentTarget.value })} />
                </label>
                <div className="automation-form-field">
                  <span>{zh ? '目标项目' : 'Target projects'}</span>
                  <ZeusSelect
                    size="regular"
                    ariaLabel={zh ? '选择目标项目' : 'Choose target projects'}
                    value=""
                    selectedValues={projectSelectionValues}
                    options={projectOptions}
                    onChange={(value) => {
                      const nextProjectIds =
                        value === noProjectValue
                          ? []
                          : value === allProjectsValue
                            ? allProjectsSelected
                              ? []
                              : userProjects.map((project) => project.id)
                            : draft.projectIds.includes(value)
                              ? draft.projectIds.filter((id) => id !== value)
                              : [...draft.projectIds, value];
                      const keepOriginal = nextProjectIds.length === 1 && nextProjectIds[0] === singleProjectId && draft.conversationMode === 'original';
                      setDraft({
                        ...draft,
                        projectIds: nextProjectIds,
                        conversationMode: keepOriginal ? 'original' : 'independent',
                        originalConversationId: keepOriginal ? draft.originalConversationId : null,
                      });
                    }}
                    triggerLabel={projectTriggerLabel}
                    searchable={userProjects.length > 8}
                    searchPlaceholder={zh ? '搜索项目' : 'Search projects'}
                    emptyLabel={zh ? '没有匹配的项目' : 'No matching projects'}
                  />
                  {draft.projectIds.length === 0 ? <small>{zh ? '本次运行不会读取或修改任何用户项目，仅使用 Zeus 临时工作区。' : 'This run cannot read or modify user projects and only uses the Zeus temporary workspace.'}</small> : null}
                </div>
              </fieldset>
              <div className="automation-editor-settings">
                <fieldset className="automation-form-section">
                  <legend>{zh ? '模型与会话' : 'Model and conversation'}</legend>
                  {editingTask?.migrationIssue ? <p role="status">{editingTask.migrationIssue}</p> : null}
                  <div className="automation-form-field">
                    <span>{zh ? '执行模型' : 'Model'}</span>
                    <ZeusSelect
                      size="regular"
                      ariaLabel={zh ? '选择执行模型' : 'Choose model'}
                      value={selectedModelValue}
                      options={modelOptions}
                      searchable={modelOptions.length > 8}
                      searchPlaceholder={zh ? '搜索模型' : 'Search models'}
                      emptyLabel={zh ? '暂无可用模型，请先在设置中接入模型' : 'No available models; configure one in Settings first'}
                      triggerLabel={selectedModel?.displayName || selectedModel?.model || (draft.modelId && draft.modelId !== 'inherit' ? draft.modelId : zh ? '选择模型' : 'Select model')}
                      onChange={(value) => {
                        const chosen = models.find((candidate) => encodeModelKey(modelSourceKey(candidate), candidate.model) === value);
                        if (!chosen) return;
                        setDraft((current) => applyModelToDraft(current, chosen));
                      }}
                    />
                  </div>
                  {selectedModel && (selectedModel.supportedReasoningEfforts.length > 0 || selectedModel.serviceTiers.length > 0) ? (
                    <div className="automation-form-grid">
                      {selectedModel.supportedReasoningEfforts.length > 0 ? (
                        <SelectField
                          label={zh ? '思考深度' : 'Reasoning effort'}
                          value={draft.reasoningEffort ?? selectedModel.defaultReasoningEffort ?? selectedModel.supportedReasoningEfforts[0] ?? ''}
                          options={selectedModel.supportedReasoningEfforts.map((effort): [string, string] => [effort, reasoningEffortLabel(effort, zh)])}
                          onChange={(value) => setDraft({ ...draft, reasoningEffort: value || null })}
                        />
                      ) : null}
                      {selectedModel.serviceTiers.length > 0 ? (
                        <SelectField
                          label={zh ? '速度档位' : 'Service tier'}
                          value={draft.serviceTier ?? ''}
                          options={[['', zh ? '标准' : 'Standard'], ...selectedModel.serviceTiers.map((tier): [string, string] => [tier.id, tier.name || tier.id])]}
                          onChange={(value) => setDraft({ ...draft, serviceTier: value || null, fastMode: value === 'fast' })}
                        />
                      ) : null}
                    </div>
                  ) : null}
                  <SelectField
                    label={zh ? '会话方式' : 'Conversation mode'}
                    value={draft.conversationMode ?? 'independent'}
                    options={[
                      ['independent', zh ? '每次新建独立会话' : 'New independent conversation'],
                      ...(singleProjectId ? [['original', zh ? '追加到已有会话' : 'Append to existing conversation'] as [string, string]] : []),
                    ]}
                    onChange={(value) =>
                      setDraft({
                        ...draft,
                        conversationMode: value as AutomationConversationMode,
                        originalConversationId: value === 'original' ? draft.originalConversationId : null,
                      })
                    }
                  />
                  {draft.conversationMode === 'original' && singleProjectId ? (
                    <div className="automation-form-field">
                      <span>{zh ? '目标会话' : 'Target conversation'}</span>
                      <ZeusSelect
                        size="regular"
                        ariaLabel={zh ? '选择目标会话' : 'Select target conversation'}
                        value={draft.originalConversationId ?? ''}
                        disabled={projectConversationsLoading}
                        options={[
                          { value: '', label: zh ? '选择已有会话' : 'Select conversation' },
                          ...projectConversations.map((conversation) => ({ value: conversation.id, label: conversation.title })),
                          ...(draft.originalConversationId && !projectConversations.some((item) => item.id === draft.originalConversationId)
                            ? [{ value: draft.originalConversationId, label: zh ? '原会话不可用，请重选' : 'Saved conversation unavailable; reselect', disabled: true }]
                            : []),
                        ]}
                        onChange={(value) => setDraft({ ...draft, originalConversationId: value || null })}
                        searchable={projectConversations.length > 8}
                      />
                      {projectConversationsLoading ? <small role="status">{zh ? '正在读取会话…' : 'Loading conversations…'}</small> : null}
                      {projectConversationsError ? <small role="alert">{projectConversationsError}</small> : null}
                    </div>
                  ) : (
                    <div className="automation-form-field">
                      <span>{zh ? 'Skill（可选）' : 'Skill (optional)'}</span>
                      <SkillSelector client={props.client} projectId={singleProjectId ?? undefined} value={draft.skillId ?? ''} onChange={(skillId) => setDraft({ ...draft, skillId: skillId || null })} language={props.language} ariaLabel={zh ? '选择自动化 Skill' : 'Choose automation skill'} />
                    </div>
                  )}
                  {!configValid ? (
                    <small role="status">
                      {zh ? (!modelValid ? '请选择可用的执行模型。' : '请选择一个未归档的目标会话。') : !modelValid ? 'Select an available model.' : 'Select an active target conversation.'}
                    </small>
                  ) : null}
                </fieldset>
                <fieldset className="automation-form-section">
                  <legend>{zh ? '运行安排' : 'Schedule'}</legend>
                  <div className="automation-form-grid">
                    <SelectField label={zh ? '触发方式' : 'Trigger'} value={draft.triggerKind ?? 'manual'} options={triggerOptions(zh)} onChange={(value) => setDraft({ ...draft, triggerKind: value as AutomationTriggerKind })} />
                    <SelectField
                      label={zh ? '重复触发时' : 'Overlapping triggers'}
                      value={draft.blockStrategy ?? 'serial'}
                      options={[
                        ['serial', zh ? '依次执行' : 'Queue'],
                        ['discard', zh ? '跳过新触发' : 'Discard new'],
                        ['cover', zh ? '替换待执行项' : 'Replace queued'],
                      ]}
                      onChange={(value) => setDraft({ ...draft, blockStrategy: value as AutomationBlockStrategy })}
                    />
                  </div>
                  <TriggerFields draft={draft} setDraft={setDraft} triggerValid={triggerValid} zh={zh} />
                  <small>{zh ? `按 ${draft.timezone || 'UTC'} 时间运行` : `Runs in ${draft.timezone || 'UTC'}`}</small>
                </fieldset>
                <fieldset className="automation-form-section">
                  <legend>{zh ? '执行权限' : 'Permissions'}</legend>
                  <div className="automation-form-grid">
                    <SelectField
                      label={zh ? '权限' : 'Permission'}
                      value={draft.permissionMode ?? 'read-only'}
                      options={[
                        ['read-only', zh ? '只读' : 'Read only'],
                        ['auto', zh ? '需审批写入' : 'Approve writes'],
                        ['full-access', zh ? '完全访问' : 'Full access'],
                      ]}
                      onChange={(value) => {
                        setDraft({ ...draft, permissionMode: value as AutomationPermissionMode });
                        setFullAccessAcknowledged(false);
                      }}
                    />
                  </div>
                  {acpApprovalRuntimeName ? (
                    <small role="status">
                      {zh
                        ? `当前运行后端为 ${acpApprovalRuntimeName}：非完全访问模式下执行命令或访问工作区外文件会暂停等待审批；如需无人值守自动执行，请改用完全访问或切换为 Codex。`
                        : `This automation uses ${acpApprovalRuntimeName}: commands and access outside the workspace pause for approval outside Full access. Use Full access or Codex for unattended runs.`}
                    </small>
                  ) : null}
                  {draft.permissionMode === 'full-access' ? (
                    <label className="automation-risk-ack">
                      <input type="checkbox" checked={fullAccessAcknowledged} onChange={(event) => setFullAccessAcknowledged(event.currentTarget.checked)} />
                      <span>{zh ? '允许此自动化使用完全访问权限' : 'Allow full access for this automation.'}</span>
                    </label>
                  ) : null}
                </fieldset>
              </div>
            </div>
            {/* 时区与执行上限直接展示，避免隐藏影响定时执行的设置。 */}
            <div className="automation-form-section">
              <label>
                <span>{zh ? '时区（如 Asia/Shanghai）' : 'Time zone (for example, Asia/Shanghai)'}</span>
                <input value={draft.timezone ?? ''} onChange={(event) => setDraft({ ...draft, timezone: event.currentTarget.value })} />
              </label>
              <div className="automation-form-grid">
                <label>
                  <span>{zh ? '每日运行上限' : 'Runs per day'}</span>
                  <input type="number" min="1" value={draft.maxRunsPerDayText} placeholder={zh ? '不限' : 'Unlimited'} onChange={(event) => setDraft({ ...draft, maxRunsPerDayText: event.currentTarget.value })} />
                </label>
                <label>
                  <span>{zh ? '每日用量上限（Token）' : 'Daily usage limit (tokens)'}</span>
                  <input type="number" min="1" value={draft.maxTokensPerDayText} placeholder={zh ? '不限' : 'Unlimited'} onChange={(event) => setDraft({ ...draft, maxTokensPerDayText: event.currentTarget.value })} />
                </label>
              </div>
            </div>
          </FormDialog>
        ) : null}
      </MotionPresence>
      <MotionPresence>
        {pendingDelete ? (
          <FormDialog
            title={zh ? `删除“${pendingDelete.name}”？` : `Delete “${pendingDelete.name}”?`}
            description={zh ? '此自动化将不再接受新的运行，历史运行记录会保留。' : 'This automation will no longer accept new runs. Run history is kept.'}
            zh={zh}
            busy={Boolean(busyId)}
            danger
            submitLabel={zh ? '删除自动化' : 'Delete automation'}
            onClose={() => setPendingDelete(null)}
            onSubmit={(event) => {
              event.preventDefault();
              return mutate(`delete:${pendingDelete.id}`, () => props.client!.deleteAutomation(pendingDelete.id)).then((deleted) => {
                if (deleted) setPendingDelete(null);
              });
            }}
          >
            {error ? (
              <p className="automations-error" role="alert">
                {error}
              </p>
            ) : null}
          </FormDialog>
        ) : null}
      </MotionPresence>
    </section>
  );
}

/** 切换模型时对齐思考深度与服务档位，避免向新模型提交不支持的参数。 */
function applyModelToDraft(current: Draft, model: CodexTaskPushModelCapability): Draft {
  const effort = current.reasoningEffort && model.supportedReasoningEfforts.includes(current.reasoningEffort) ? current.reasoningEffort : (model.defaultReasoningEffort ?? model.supportedReasoningEfforts[0] ?? null);
  const serviceTier = current.serviceTier && model.serviceTiers.some((tier) => tier.id === current.serviceTier) ? current.serviceTier : (model.defaultServiceTier ?? null);
  return {
    ...current,
    modelSourceId: modelSourceKey(model),
    modelId: model.model,
    reasoningEffort: effort,
    serviceTier,
    fastMode: serviceTier === 'fast',
  };
}

function reasoningEffortLabel(effort: string, zh: boolean): string {
  const labels: Record<string, [string, string]> = {
    minimal: ['极简', 'Minimal'],
    low: ['低', 'Low'],
    medium: ['中', 'Medium'],
    high: ['高', 'High'],
    xhigh: ['超高', 'Extra high'],
  };
  const pair = labels[effort];
  return pair ? (zh ? pair[0] : pair[1]) : effort;
}

function EmptyState(props: { title: string; body: string }) {
  return (
    <section className="automations-empty">
      <Clock aria-hidden="true" />
      <strong>{props.title}</strong>
      <p>{props.body}</p>
    </section>
  );
}

function SelectField(props: { label: string; value: string; options: Array<[string, string]>; onChange(value: string): void }) {
  return (
    <label>
      <span>{props.label}</span>
      <ZeusSelect size="regular" ariaLabel={props.label} value={props.value} options={props.options.map(([value, label]) => ({ value, label }))} onChange={props.onChange} searchable={false} />
    </label>
  );
}

/** 根据触发方式展示输入，一次性时间使用规则时区的原始表单文本。 */
function TriggerFields(props: { draft: Draft; setDraft(value: Draft): void; triggerValid: boolean; zh: boolean }) {
  const { draft } = props;
  if (draft.triggerKind === 'interval')
    return (
      <label>
        <span>{props.zh ? '间隔分钟' : 'Interval minutes'}</span>
        <input type="number" min="1" value={draft.triggerConfig?.everyMinutes ?? 60} onChange={(event) => props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, everyMinutes: event.currentTarget.valueAsNumber } })} />
      </label>
    );
  if (draft.triggerKind === 'once') {
    /** 日期独立使用原生选择器，合并后继续沿用现有的时区解析。 */
    const [date = '', time = ''] = draft.onceAtText.split('T');
    const updateOnce = (nextDate: string, nextTime: string) => props.setDraft({ ...draft, onceAtText: nextDate || nextTime ? `${nextDate}T${nextTime}` : '' });
    return (
      <div className="automation-form-field">
        <div className="automation-form-grid">
          <label>
            <span>{props.zh ? '执行日期' : 'Run date'}</span>
            <input type="date" required value={date} onChange={(event) => updateOnce(event.currentTarget.value, time)} />
          </label>
          <label>
            <span>{props.zh ? '执行时间' : 'Run time'}</span>
            <ClockTimeInput required aria-invalid={Boolean(date && time) && !props.triggerValid} value={time} onChange={(event) => updateOnce(date, event.currentTarget.value)} />
          </label>
        </div>
        {date && time && !props.triggerValid ? <small role="alert">{props.zh ? '执行时间或时区无效。' : 'The run time or time zone is invalid.'}</small> : null}
      </div>
    );
  }
  if (draft.triggerKind === 'daily' || draft.triggerKind === 'weekly') {
    /** 每日和每周沿用同一当地时间输入。 */
    const localTime = (
      <label>
        <span>{props.zh ? '当地时间' : 'Local time'}</span>
        <ClockTimeInput value={draft.triggerConfig?.localTime ?? '09:00'} onChange={(event) => props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, localTime: event.currentTarget.value } })} />
      </label>
    );
    if (draft.triggerKind === 'daily') return localTime;
    /** 仅回显有效的已保存执行日，缺失或无效的旧配置留空供用户补选。 */
    const weekdays = draft.triggerConfig?.weekdays;
    const selected = hasValidAutomationWeekdays(weekdays) ? weekdays.map(String) : [];
    const options = weekdayOptions.map(({ value, zh, en }) => ({ value, label: props.zh ? zh : en }));
    const label = props.zh ? '执行日' : 'Run days';
    return (
      <div className="automation-form-grid">
        <label>
          <span>{label}</span>
          <ZeusSelect
            size="regular"
            ariaLabel={label}
            value=""
            selectedValues={selected}
            options={options}
            searchable={false}
            triggerLabel={
              selected.length
                ? options
                    .filter((option) => selected.includes(option.value))
                    .map((option) => option.label)
                    .join(props.zh ? '、' : ', ')
                : props.zh
                  ? '选择星期'
                  : 'Select days'
            }
            onChange={(value) => {
              /** 重新点击已选日期会移除该日，最后一项取消后必须重新选择才能保存。 */
              const next = selected.includes(value) ? selected.filter((day) => day !== value) : [...selected, value];
              props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, weekdays: next.map(Number) } });
            }}
          />
        </label>
        {localTime}
      </div>
    );
  }
  if (draft.triggerKind === 'rrule')
    return (
      <label>
        <span>RFC 5545 RRULE</span>
        <input placeholder="FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9" value={draft.triggerConfig?.rrule ?? ''} onChange={(event) => props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, rrule: event.currentTarget.value } })} />
      </label>
    );
  if (draft.triggerKind === 'event') {
    /** 任务事件和代码事件使用独立流，选择代码时明确替换原流。 */
    const eventOptions = [
      { value: 'task_created', label: props.zh ? '任务创建' : 'Task created' },
      { value: 'task_updated', label: props.zh ? '任务更新' : 'Task updated' },
      { value: 'task_status_changed', label: props.zh ? '任务状态改变' : 'Task status changed' },
      { value: 'code_changed', label: props.zh ? '代码变化' : 'Code changed' },
    ];
    /** 保存过的精确筛选不能在简化界面时被丢弃。 */
    const selected = draft.triggerConfig?.eventKinds ?? [];
    return (
      <label>
        <span>{props.zh ? '触发事件' : 'Trigger events'}</span>
        <ZeusSelect
          size="regular"
          ariaLabel={props.zh ? '选择触发事件' : 'Choose trigger events'}
          value=""
          selectedValues={selected}
          options={[{ value: '', label: props.zh ? '全部任务事件' : 'All task events' }, ...eventOptions, ...selected.filter((value) => !eventOptions.some((option) => option.value === value)).map((value) => ({ value, label: value }))]}
          triggerLabel={selected.length ? selected.map((value) => eventOptions.find((option) => option.value === value)?.label ?? value).join('、') : props.zh ? '全部任务事件' : 'All task events'}
          onChange={(value) => {
            const taskEvents = selected.filter((kind) => kind !== 'code_changed');
            const eventKinds = !value ? [] : value === 'code_changed' ? ['code_changed'] : taskEvents.includes(value) ? taskEvents.filter((kind) => kind !== value) : [...taskEvents, value];
            props.setDraft({ ...draft, triggerConfig: { ...draft.triggerConfig, eventKinds } });
          }}
        />
      </label>
    );
  }
  return null;
}

/** 新建自动化默认以独立会话模式执行。 */
function emptyDraft(projects: ProjectRecord[]): Draft {
  /** 新建时仍沿用首个真实项目；用户可显式切换为无项目。 */
  const firstProject = projects.find((project) => project.id !== temporaryWorkspaceId);
  return {
    action: { kind: 'conversation' },
    name: '',
    description: '',
    prompt: '',
    projectIds: firstProject ? [firstProject.id] : [],
    triggerKind: 'manual',
    triggerConfig: {},
    onceAtText: '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    conversationMode: 'independent',
    originalConversationId: null,
    permissionMode: 'read-only',
    modelSourceId: '',
    modelId: '',
    reasoningEffort: null,
    serviceTier: null,
    fastMode: false,
    skillId: null,
    pluginIds: [],
    blockStrategy: 'serial',
    queueCapacity: 10,
    maxRunsPerDay: null,
    maxRunsPerDayText: '',
    maxTokensPerDay: null,
    maxTokensPerDayText: '',
    retentionDays: 30,
    notifications: { success: true, failure: true, blocked: true },
  };
}

/** 提交直选模型与会话配置。 */
function normalizeDraft(draft: Draft, onceAt: string | null): AutomationTaskInput {
  return {
    name: draft.name,
    description: draft.description,
    prompt: draft.prompt,
    projectIds: draft.projectIds,
    action: { kind: 'conversation' },
    triggerKind: draft.triggerKind,
    triggerConfig: draft.triggerKind === 'once' ? { ...draft.triggerConfig, at: onceAt ?? undefined } : draft.triggerConfig,
    timezone: draft.timezone,
    conversationMode: draft.projectIds.length === 1 ? draft.conversationMode : 'independent',
    originalConversationId: draft.projectIds.length === 1 && draft.conversationMode === 'original' ? draft.originalConversationId : null,
    permissionMode: draft.permissionMode,
    modelSourceId: draft.modelSourceId,
    modelId: draft.modelId,
    reasoningEffort: draft.reasoningEffort ?? null,
    serviceTier: draft.serviceTier ?? null,
    fastMode: draft.fastMode,
    skillId: draft.conversationMode === 'original' ? null : (draft.skillId ?? null),
    pluginIds: draft.pluginIds,
    blockStrategy: draft.blockStrategy,
    notifications: draft.notifications,
    maxRunsPerDay: draft.maxRunsPerDayText ? Number(draft.maxRunsPerDayText) : null,
    maxTokensPerDay: draft.maxTokensPerDayText ? Number(draft.maxTokensPerDayText) : null,
  };
}

/** 未改动当地时间时保留已保存的秒和毫秒，否则按当前规则时区转换。 */
function resolveDraftOnceAt(draft: Draft): string | null {
  if (!draft.onceAtText) return null;
  if (draft.triggerConfig?.at && formatAutomationOnceInput(draft.triggerConfig.at, draft.timezone || 'UTC') === draft.onceAtText) return draft.triggerConfig.at;
  return parseAutomationOnceInput(draft.onceAtText, draft.timezone || 'UTC');
}

function triggerOptions(zh: boolean): Array<[string, string]> {
  return [
    ['manual', zh ? '仅手动' : 'Manual only'],
    ['once', zh ? '单次' : 'Once'],
    ['interval', zh ? '固定间隔' : 'Interval'],
    ['daily', zh ? '每日' : 'Daily'],
    ['weekly', zh ? '每周' : 'Weekly'],
    ['rrule', zh ? '自定义重复规则（RRULE）' : 'Custom recurrence rule (RRULE)'],
    ['event', zh ? '事件触发' : 'Event'],
  ];
}

/** 把空目标明确展示成无项目，避免空白被误解为加载失败。 */
function projectNames(ids: string[], projects: ProjectRecord[], zh: boolean): string {
  return ids.length === 0 ? (zh ? '无项目' : 'No project') : ids.map((id) => projects.find((project) => project.id === id)?.name ?? id).join(', ');
}

function formatDate(value: string): string {
  return formatZeusDateTime(value, undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** 复用列表排程文案，区分已暂停与自定义规则已无后继时间。 */
function scheduleLabel(task: AutomationTaskRecord, zh: boolean): string {
  if (task.status === 'paused') return zh ? '已暂停' : 'Paused';
  if (task.triggerKind === 'manual') return zh ? '手动触发' : 'Manual';
  if (task.triggerKind === 'rrule' && !task.nextRunAt) return zh ? '无后续计划' : 'No upcoming schedule';
  return task.nextRunAt ? formatDate(task.nextRunAt) : zh ? '等待计算' : 'Awaiting schedule';
}

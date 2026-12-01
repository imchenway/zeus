import { TextFilePreview } from '../code/TextFilePreview.js';
import { FileFindButton, fileFindShortcut, openFileFindIn } from '../code/fileFind.js';
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CachedQuery } from '../cachedQuery.js';
import { ResourceLoading } from '../ui/ResourceLoading.js';
import type { CodexTaskPushCapabilities, CodexTaskPushModelCapability } from '../session/sessionTypes.js';
import { resolveModelCapability } from '../session/modelSelection.js';
import type { TaskApiClient } from '../features/tasks/taskApiClient.js';
import type { CreateTaskStageRequest, TaskRecord, TaskStageDeliverableRecord, TaskStageRecord, TaskWorkflowSnapshot, UpdateTaskStageRequest } from '../features/tasks/taskContracts.js';
import { Button } from '../ui/Button.js';
import { formatVisibleApplicationError, VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { ZeusSelect } from '../ZeusSelect.js';
import { compareModelOptions, modelProviderOption, modelProviderOptionForRef } from '../modelOptionPresentation.js';
import { codexCapabilitiesChangedEvent, modelCatalogGeneration } from '../features/integrations/modelCatalogEvents.js';

export type TaskWorkflowClient = Pick<
  TaskApiClient,
  | 'loadTaskWorkflow'
  | 'initializeTaskWorkflow'
  | 'updateTaskStage'
  | 'captureTaskStageDeliverable'
  | 'createTaskStageDeliverable'
  | 'acceptTaskStageDeliverable'
  | 'requestTaskStageChanges'
  | 'skipTaskStage'
  | 'loadTaskStageDeliverableContent'
>;

export interface TaskWorkflowSectionProps {
  language: 'zh-CN' | 'en-US';
  task: TaskRecord;
  terminalReadOnly: boolean;
  client: TaskWorkflowClient;
  loadCapabilities: () => Promise<CodexTaskPushCapabilities>;
  onStartStage: (stage: TaskStageRecord) => Promise<void>;
  onOpenConversation: (conversationId: string) => void;
}

const stageStatusCopy = {
  pending: ['待上游完成', 'Waiting'],
  ready: ['可启动', 'Ready'],
  running: ['执行中', 'Running'],
  awaiting_acceptance: ['待验收', 'Review output'],
  accepted: ['已验收', 'Accepted'],
  changes_requested: ['待返工', 'Changes requested'],
  failed: ['启动失败', 'Failed'],
  cancelled: ['已取消', 'Cancelled'],
  skipped: ['已跳过', 'Skipped'],
} as const;

export function TaskWorkflowSection(props: TaskWorkflowSectionProps) {
  const zh = props.language === 'zh-CN';
  /** 初读、手动刷新和轮询共用在途请求；切换任务后旧读取只能更新旧缓存。 */
  const workflowQuery = useMemo(() => new CachedQuery(() => props.client.loadTaskWorkflow(props.task.id), 2_000), [props.client, props.task.id]);
  const workflowSnapshot = useSyncExternalStore(workflowQuery.subscribe, workflowQuery.getSnapshot);
  const workflow = workflowSnapshot.hasValue ? workflowSnapshot.value : undefined;
  const currentQueryRef = useRef(workflowQuery);
  currentQueryRef.current = workflowQuery;
  const [capabilities, setCapabilities] = useState<CodexTaskPushCapabilities | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editingStageId, setEditingStageId] = useState<string | null>(null);
  const [manualStageId, setManualStageId] = useState<string | null>(null);
  const [manualContent, setManualContent] = useState('');
  /** 阅读独立于工作流写操作，关闭或切换后不能被迟到正文重新打开。 */
  const [openedDeliverable, setOpenedDeliverable] = useState<{ item: TaskStageDeliverableRecord; content?: string; error?: unknown } | null>(null);
  /** 查找只作用于当前打开的交付物。 */
  const deliverablePreview = useRef<HTMLElement>(null);
  const deliverableRequestRef = useRef(0);
  /** 只保留最近一份正文，按客户端、任务及内容指纹命中，不复制大文本。 */
  const deliverableCacheRef = useRef<{ client: TaskWorkflowClient; taskId: string; sha256: string; content: string } | null>(null);
  const [operationError, setError] = useState<string | null>(null);
  const error = operationError ?? (workflowSnapshot.error ? visibleError(workflowSnapshot.error, zh) : null);
  /** 目录通知使用当前任务的读取函数，父组件重绘不取消同一任务的请求。 */
  const loadEditorCapabilities = useEffectEvent(() => props.loadCapabilities());

  useEffect(() => {
    let active = true;
    /** 编辑中的列表原地刷新，阶段已选模型和其他表单值继续由工作流记录持有。 */
    const refresh = () => {
      if (!editingStageId) {
        setCapabilities(null);
        return;
      }
      const generation = modelCatalogGeneration();
      void loadEditorCapabilities()
        .then((loaded) => {
          if (active && currentQueryRef.current === workflowQuery && generation === modelCatalogGeneration()) setCapabilities(loaded);
        })
        .catch((caught: unknown) => {
          if (active && currentQueryRef.current === workflowQuery && generation === modelCatalogGeneration()) setError(visibleError(caught, zh));
        });
    };
    window.addEventListener(codexCapabilitiesChangedEvent, refresh);
    return () => {
      active = false;
      window.removeEventListener(codexCapabilitiesChangedEvent, refresh);
    };
  }, [editingStageId, workflowQuery, zh]);

  useEffect(() => {
    deliverableRequestRef.current += 1;
    setError(null);
    setBusyKey(null);
    setCapabilities(null);
    setEditingStageId(null);
    setManualStageId(null);
    setOpenedDeliverable(null);
    void workflowQuery.load().catch(() => undefined);
    return () => {
      deliverableRequestRef.current += 1;
    };
  }, [workflowQuery, zh]);

  useEffect(() => {
    if (!workflow || workflow.workflow.status !== 'active') return;
    const timer = window.setInterval(() => {
      void workflowQuery.load(true).catch(() => undefined);
    }, 8_000);
    return () => window.clearInterval(timer);
  }, [workflowQuery, workflow?.workflow.id, workflow?.workflow.status]);

  const acceptedCount = workflow?.stages.filter((stage) => stage.status === 'accepted' || stage.status === 'skipped').length ?? 0;

  async function ensureCapabilities(): Promise<CodexTaskPushCapabilities> {
    if (capabilities) return capabilities;
    const generation = modelCatalogGeneration();
    const loaded = await props.loadCapabilities();
    if (currentQueryRef.current === workflowQuery && generation === modelCatalogGeneration()) setCapabilities(loaded);
    return loaded;
  }

  async function run(key: string, operation: () => Promise<TaskWorkflowSnapshot | null | void>): Promise<void> {
    setBusyKey(key);
    setError(null);
    try {
      const result = await operation();
      if (result !== undefined) workflowQuery.set(result);
    } catch (caught) {
      if (currentQueryRef.current === workflowQuery) setError(visibleError(caught, zh));
    } finally {
      if (currentQueryRef.current === workflowQuery) setBusyKey(null);
    }
  }

  async function initialize(): Promise<void> {
    await run('initialize', async () => {
      const catalog = await ensureCapabilities();
      return props.client.initializeTaskWorkflow(props.task.id, defaultStages(catalog));
    });
  }

  async function beginEdit(stage: TaskStageRecord): Promise<void> {
    await run(`catalog:${stage.id}`, async () => {
      await ensureCapabilities();
      setEditingStageId(stage.id);
    });
  }

  async function updateStage(stage: TaskStageRecord, patch: Omit<UpdateTaskStageRequest, 'expectedRevision'>): Promise<void> {
    await run(`save:${stage.id}`, () => props.client.updateTaskStage(props.task.id, stage.id, { expectedRevision: stage.revision, ...patch }));
  }

  async function start(stage: TaskStageRecord): Promise<void> {
    await run(`start:${stage.id}`, async () => {
      await props.onStartStage(stage);
      return props.client.loadTaskWorkflow(props.task.id);
    });
  }

  async function requestChanges(stage: TaskStageRecord, deliverable: TaskStageDeliverableRecord): Promise<void> {
    const reason = window.prompt(zh ? '说明需要修改的内容' : 'Describe the requested changes');
    if (!reason?.trim()) return;
    await run(`changes:${deliverable.id}`, () => props.client.requestTaskStageChanges(props.task.id, deliverable.id, stage.revision, reason.trim()));
  }

  async function skip(stage: TaskStageRecord): Promise<void> {
    const reason = window.prompt(zh ? '说明跳过原因' : 'Explain why this stage is skipped');
    if (!reason?.trim()) return;
    await run(`skip:${stage.id}`, () => props.client.skipTaskStage(props.task.id, stage.id, stage.revision, reason.trim()));
  }

  async function openDeliverable(deliverable: TaskStageDeliverableRecord): Promise<void> {
    const request = ++deliverableRequestRef.current;
    const cached = deliverableCacheRef.current;
    if (cached?.client === props.client && cached.taskId === props.task.id && cached.sha256 === deliverable.contentSha256) {
      setOpenedDeliverable({ item: deliverable, content: cached.content });
      return;
    }
    setOpenedDeliverable({ item: deliverable });
    try {
      const loaded = await props.client.loadTaskStageDeliverableContent(props.task.id, deliverable.id);
      if (request !== deliverableRequestRef.current) return;
      deliverableCacheRef.current = { client: props.client, taskId: props.task.id, sha256: deliverable.contentSha256, content: loaded.content };
      setOpenedDeliverable({ item: deliverable, content: loaded.content });
    } catch (caught) {
      if (request === deliverableRequestRef.current) setOpenedDeliverable({ item: deliverable, error: caught });
    }
  }

  if (error && workflow === undefined) {
    return (
      <section className="task-detail-block task-workflow-section" aria-label={zh ? '阶段交付' : 'Stage delivery'} role="alert">
        <VisibleApplicationError error={error} language={zh ? 'zh-CN' : 'en'} />
      </section>
    );
  }

  if (workflow === undefined) {
    return (
      <section className="task-detail-block task-workflow-section" aria-label={zh ? '阶段交付' : 'Stage delivery'}>
        <span className="task-detail-section-heading">
          <strong>{zh ? '阶段交付' : 'Stage delivery'}</strong>
          <small>{zh ? '载入中…' : 'Loading…'}</small>
        </span>
      </section>
    );
  }

  if (workflow === null) {
    return (
      <section className="task-detail-block task-workflow-section task-workflow-empty" aria-label={zh ? '阶段交付' : 'Stage delivery'}>
        <span className="task-detail-section-heading">
          <span>
            <strong>{zh ? '阶段交付' : 'Stage delivery'}</strong>
            <small>{zh ? '计划 → 实施 → 代码审查' : 'Plan → Implement → Code review'}</small>
          </span>
          <Button variant="secondary" size="compact" disabled={props.terminalReadOnly || busyKey !== null} onClick={() => initialize()}>
            {busyKey === 'initialize' ? (zh ? '正在启用…' : 'Enabling…') : zh ? '启用阶段工作流' : 'Enable workflow'}
          </Button>
        </span>
      </section>
    );
  }

  return (
    <section className="task-detail-block task-workflow-section" aria-label={zh ? '阶段交付' : 'Stage delivery'}>
      <span className="task-detail-section-heading task-workflow-heading">
        <span>
          <strong>{zh ? '阶段交付' : 'Stage delivery'}</strong>
          <small>
            {acceptedCount}/{workflow.stages.length} · {workflow.workflow.status === 'completed' ? (zh ? '已完成' : 'Complete') : zh ? '进行中' : 'Active'}
          </small>
        </span>
        <Button variant="secondary" size="compact" disabled={busyKey !== null} onClick={() => run('refresh', () => workflowQuery.load(true))}>
          {zh ? '刷新' : 'Refresh'}
        </Button>
      </span>

      <ol className="task-workflow-stage-list">
        {workflow.stages.map((stage) => (
          <TaskStageItem
            key={stage.id}
            stage={stage}
            language={props.language}
            models={capabilities?.models ?? []}
            editing={editingStageId === stage.id}
            busy={busyKey !== null}
            terminalReadOnly={props.terminalReadOnly}
            manualOpen={manualStageId === stage.id}
            manualContent={manualContent}
            onManualContent={setManualContent}
            onBeginEdit={() => beginEdit(stage)}
            onCancelEdit={() => setEditingStageId(null)}
            onUpdate={(patch) => updateStage(stage, patch)}
            onStart={() => start(stage)}
            onOpenConversation={(conversationId) => props.onOpenConversation(conversationId)}
            onCapture={() => run(`capture:${stage.id}`, () => props.client.captureTaskStageDeliverable(props.task.id, stage.id))}
            onToggleManual={() => {
              setManualStageId((current) => (current === stage.id ? null : stage.id));
              setManualContent('');
            }}
            onSubmitManual={() =>
              run(`manual:${stage.id}`, async () => {
                const result = await props.client.createTaskStageDeliverable(props.task.id, stage.id, manualContent);
                setManualStageId(null);
                setManualContent('');
                return result;
              })
            }
            onAccept={(deliverable) => run(`accept:${deliverable.id}`, () => props.client.acceptTaskStageDeliverable(props.task.id, deliverable.id, stage.revision))}
            onRequestChanges={(deliverable) => requestChanges(stage, deliverable)}
            onSkip={() => skip(stage)}
            onOpenDeliverable={(deliverable) => openDeliverable(deliverable)}
          />
        ))}
      </ol>

      {openedDeliverable ? (
        <section ref={deliverablePreview} className="task-workflow-deliverable-preview" aria-label={openedDeliverable.item.title} aria-busy={openedDeliverable.content === undefined && !openedDeliverable.error} onKeyDown={fileFindShortcut}>
          <span className="task-detail-section-heading">
            <strong>{openedDeliverable.item.title}</strong>
            {openedDeliverable.content !== undefined ? <FileFindButton zh={zh} onFind={() => openFileFindIn(deliverablePreview.current)} /> : null}
            <Button
              variant="secondary"
              size="compact"
              onClick={() => {
                deliverableRequestRef.current += 1;
                setOpenedDeliverable(null);
              }}
            >
              {zh ? '关闭' : 'Close'}
            </Button>
          </span>
          {openedDeliverable.error ? (
            <>
              <VisibleApplicationError error={openedDeliverable.error} language={zh ? 'zh-CN' : 'en'} />
              <Button size="compact" onClick={() => openDeliverable(openedDeliverable.item)}>
                {zh ? '重试' : 'Retry'}
              </Button>
            </>
          ) : openedDeliverable.content === undefined ? (
            <ResourceLoading label={zh ? '正在读取正文…' : 'Loading content…'} />
          ) : (
            <TextFilePreview id={openedDeliverable.item.id} title={openedDeliverable.item.title} content={openedDeliverable.content} zh={zh} />
          )}
        </section>
      ) : null}
    </section>
  );
}

function TaskStageItem(props: {
  stage: TaskStageRecord;
  language: 'zh-CN' | 'en-US';
  models: CodexTaskPushModelCapability[];
  editing: boolean;
  busy: boolean;
  terminalReadOnly: boolean;
  manualOpen: boolean;
  manualContent: string;
  onManualContent: (content: string) => void;
  onBeginEdit: () => void;
  onCancelEdit: () => void;
  onUpdate: (patch: Omit<UpdateTaskStageRequest, 'expectedRevision'>) => void;
  onStart: () => void;
  onOpenConversation: (conversationId: string) => void;
  onCapture: () => void;
  onToggleManual: () => void;
  onSubmitManual: () => void;
  onAccept: (deliverable: TaskStageDeliverableRecord) => void;
  onRequestChanges: (deliverable: TaskStageDeliverableRecord) => void;
  onSkip: () => void;
  onOpenDeliverable: (deliverable: TaskStageDeliverableRecord) => void;
}) {
  const zh = props.language === 'zh-CN';
  const stage = props.stage;
  const [promptDraft, setPromptDraft] = useState(stage.prompt);
  useEffect(() => setPromptDraft(stage.prompt), [stage.id, stage.prompt]);
  const editable = !props.terminalReadOnly && (stage.status === 'pending' || stage.status === 'ready') && stage.attempts.length === 0;
  const selectedModel = resolveModelCapability(props.models, stage.modelRef);
  /** 阶段保留已保存的模型引用，能查到目录时优先使用实际连接图标。 */
  const selectedModelProvider = selectedModel ? modelProviderOption(selectedModel) : modelProviderOptionForRef(stage.modelRef);
  const latestAttempt = stage.attempts.at(-1);
  const currentDeliverable = [...stage.deliverables].reverse().find((deliverable) => deliverable.status === 'submitted' || deliverable.status === 'accepted');
  const canStart = !props.terminalReadOnly && Boolean(stage.modelRef) && (stage.status === 'ready' || stage.status === 'changes_requested' || stage.status === 'failed');
  const statusText = stageStatusCopy[stage.status][zh ? 0 : 1];
  /** 模型展示共用名称排序，当前配置的缺失项仍单独保留。 */
  const modelOptions = props.models
    .filter((model) => model.agentKind !== 'grok')
    .filter((model) => model.available !== false)
    .sort(compareModelOptions)
    .map((model) => ({ value: model.id, label: model.displayName ? `${model.displayName} · ${model.sourceName ?? model.agentKind ?? ''}` : model.id, ...modelProviderOption(model) }));
  if (stage.modelRef && !modelOptions.some((option) => option.value === stage.modelRef)) {
    modelOptions.unshift({ value: stage.modelRef, label: `${stage.modelRef} · ${zh ? '当前配置' : 'Current'}`, ...selectedModelProvider });
  }
  const effortOptions = selectedModel?.supportedReasoningEfforts.map((effort) => ({ value: effort, label: effort })) ?? [];

  return (
    <li className={`task-workflow-stage task-workflow-stage-${stage.status}`}>
      <span className="task-workflow-stage-marker" aria-hidden="true">
        {stage.sequence}
      </span>
      <div className="task-workflow-stage-body">
        <header>
          <span>
            <strong>{stage.title}</strong>
            <small>{stage.description}</small>
          </span>
          <span className="task-workflow-stage-status">{statusText}</span>
        </header>

        {props.editing ? (
          <div className="task-workflow-stage-editor">
            <label>
              <small>{zh ? '模型' : 'Model'}</small>
              <ZeusSelect
                size="regular"
                ariaLabel={zh ? '阶段模型' : 'Stage model'}
                value={stage.modelRef}
                options={[{ value: '', label: zh ? '请选择模型' : 'Select a model', disabled: true }, ...modelOptions]}
                onChange={(modelRef) => {
                  const model = props.models.find((candidate) => candidate.id === modelRef);
                  if (model?.agentKind === 'grok') return;
                  return props.onUpdate({
                    modelRef,
                    agentKind: model?.agentKind ?? stage.agentKind,
                    effort: model?.defaultReasoningEffort ?? model?.supportedReasoningEfforts[0] ?? null,
                    serviceTier: null,
                  });
                }}
              />
            </label>
            <label>
              <small>{zh ? '推理强度' : 'Reasoning effort'}</small>
              <ZeusSelect
                size="regular"
                ariaLabel={zh ? '阶段推理强度' : 'Stage reasoning effort'}
                value={stage.effort ?? ''}
                options={[{ value: '', label: zh ? '模型默认' : 'Model default' }, ...effortOptions]}
                onChange={(effort) => props.onUpdate({ effort: effort || null })}
              />
            </label>
            {stage.kind === 'implementation' ? (
              <label>
                <small>{zh ? '权限' : 'Permission'}</small>
                <ZeusSelect
                  size="regular"
                  ariaLabel={zh ? '阶段权限' : 'Stage permission'}
                  value={stage.permissionMode}
                  options={[
                    { value: 'read-only', label: zh ? '只读' : 'Read only' },
                    { value: 'auto', label: zh ? '自动批准' : 'Auto' },
                    { value: 'full-access', label: zh ? '完全访问' : 'Full access' },
                  ]}
                  onChange={(permissionMode) => props.onUpdate({ permissionMode: permissionMode as TaskStageRecord['permissionMode'] })}
                />
              </label>
            ) : null}
            <label>
              <small>{zh ? '推进方式' : 'Progression'}</small>
              <ZeusSelect
                size="regular"
                ariaLabel={zh ? '阶段推进方式' : 'Stage progression'}
                value={stage.advanceMode}
                options={[
                  { value: 'manual', label: zh ? '人工验收' : 'Manual acceptance' },
                  { value: 'auto', label: zh ? '提交后自动推进' : 'Auto after submit' },
                ]}
                onChange={(advanceMode) => props.onUpdate({ advanceMode: advanceMode as TaskStageRecord['advanceMode'] })}
              />
            </label>
            <label className="task-workflow-stage-prompt">
              <small>{zh ? '阶段指令' : 'Stage instructions'}</small>
              <textarea value={promptDraft} rows={4} onChange={(event) => setPromptDraft(event.target.value)} />
            </label>
            <span className="task-workflow-stage-editor-actions">
              <Button variant="secondary" size="compact" onClick={props.onCancelEdit}>
                {zh ? '取消' : 'Cancel'}
              </Button>
              <Button
                size="compact"
                disabled={props.busy || promptDraft === stage.prompt}
                onClick={() => {
                  props.onUpdate({ prompt: promptDraft });
                  return props.onCancelEdit();
                }}
              >
                {zh ? '保存指令' : 'Save instructions'}
              </Button>
            </span>
          </div>
        ) : (
          <div className="task-workflow-stage-meta">
            {stage.modelRef ? (
              <span className="model-provider-labelled">
                {selectedModelProvider.icon}
                {stage.modelRef}
              </span>
            ) : (
              <span>{zh ? '尚未选择模型' : 'No model selected'}</span>
            )}
            <span>{stage.effort || (zh ? '默认强度' : 'Default effort')}</span>
            <span>{stage.advanceMode === 'manual' ? (zh ? '人工验收' : 'Manual') : zh ? '自动推进' : 'Auto'}</span>
          </div>
        )}

        <div className="task-workflow-stage-actions">
          {editable && !props.editing ? (
            <Button variant="secondary" size="compact" disabled={props.busy} onClick={props.onBeginEdit}>
              {zh ? '配置' : 'Configure'}
            </Button>
          ) : null}
          {canStart ? (
            <Button size="compact" disabled={props.busy} onClick={props.onStart}>
              {stage.status === 'changes_requested' || stage.status === 'failed' ? (zh ? '新建返工尝试' : 'Start new attempt') : zh ? '启动阶段' : 'Start stage'}
            </Button>
          ) : null}
          {editable && stage.status === 'ready' ? (
            <Button variant="secondary" size="compact" disabled={props.busy} onClick={props.onSkip}>
              {zh ? '跳过' : 'Skip'}
            </Button>
          ) : null}
          {latestAttempt?.conversationId ? (
            <Button variant="secondary" size="compact" onClick={() => props.onOpenConversation(latestAttempt.conversationId!)}>
              {zh ? '打开阶段会话' : 'Open conversation'}
            </Button>
          ) : null}
          {stage.status === 'running' && latestAttempt?.conversationId ? (
            <>
              <Button variant="secondary" size="compact" disabled={props.busy} onClick={props.onCapture}>
                {zh ? '将最新回复作为交付物' : 'Use the latest reply as a deliverable'}
              </Button>
              <Button variant="secondary" size="compact" disabled={props.busy} onClick={props.onToggleManual}>
                {zh ? '手动交付' : 'Manual deliverable'}
              </Button>
            </>
          ) : null}
          {stage.status === 'awaiting_acceptance' && currentDeliverable ? (
            <>
              <Button size="compact" disabled={props.busy} onClick={() => props.onAccept(currentDeliverable)}>
                {zh ? '验收并推进' : 'Accept and continue'}
              </Button>
              <Button variant="secondary" size="compact" disabled={props.busy} onClick={() => props.onRequestChanges(currentDeliverable)}>
                {zh ? '要求修改' : 'Request changes'}
              </Button>
            </>
          ) : null}
          {stage.status === 'accepted' && currentDeliverable ? (
            <Button variant="secondary" size="compact" disabled={props.busy} onClick={() => props.onRequestChanges(currentDeliverable)}>
              {stage.kind === 'code_review' ? (zh ? '审查不通过并返工' : 'Reopen implementation') : zh ? '重新打开阶段' : 'Reopen stage'}
            </Button>
          ) : null}
        </div>

        {props.manualOpen ? (
          <div className="task-workflow-manual-deliverable">
            <textarea rows={7} value={props.manualContent} onChange={(event) => props.onManualContent(event.target.value)} placeholder={zh ? '粘贴或撰写正式 Markdown 交付物…' : 'Paste or write the final Markdown deliverable…'} />
            <Button size="compact" disabled={props.busy || !props.manualContent.trim()} onClick={props.onSubmitManual}>
              {zh ? '提交交付物' : 'Submit deliverable'}
            </Button>
          </div>
        ) : null}

        {stage.deliverables.length > 0 ? (
          <ol className="task-workflow-deliverable-list">
            {[...stage.deliverables].reverse().map((deliverable) => (
              <li key={deliverable.id}>
                <Button unstyled data-busy-behavior="background" type="button" onClick={() => props.onOpenDeliverable(deliverable)}>
                  <span>
                    <strong>
                      v{deliverable.version} · {deliverable.title}
                    </strong>
                    <small>{deliverable.summary || (zh ? '无摘要' : 'No summary')}</small>
                  </span>
                  <small>{deliverableStatus(deliverable.status, zh)}</small>
                </Button>
              </li>
            ))}
          </ol>
        ) : null}
      </div>
    </li>
  );
}

function defaultStages(capabilities: CodexTaskPushCapabilities): CreateTaskStageRequest[] {
  const available = capabilities.models.filter((model): model is TaskWorkflowModel => model.available !== false && model.agentKind !== 'grok');
  const preferred = available.find((model) => model.id === capabilities.preferredModel) ?? available[0];
  if (!preferred) throw new Error('当前没有可用于任务阶段的模型。');
  const gpt = available.find((model) => /(?:^|[/:._-])gpt(?:[/:._-]|$)|codex/iu.test(`${model.id} ${model.model} ${model.displayName ?? ''}`)) ?? preferred;
  const deepSeek = available.find((model) => /deepseek/iu.test(`${model.id} ${model.model} ${model.displayName ?? ''}`));
  return [
    createDefaultStage('plan', 'plan', '计划', '明确范围、步骤、风险与验收方式。', gpt, 'plan', 'read-only', '产出可执行的任务计划；不修改代码或数据。', ['目标与范围', '实施步骤', '风险与验收']),
    createDefaultStage('implementation', 'implementation', '实施', '依据已验收计划完成实现并报告验证结果。', deepSeek, 'default', 'auto', '严格依据上游已验收计划实施；报告实际变更、验证证据和剩余风险。', [
      '实现摘要',
      '变更文件',
      '验证结果',
      '剩余风险',
    ]),
    createDefaultStage('code_review', 'code_review', '代码审查', '在同一实施现场中独立审查，并决定通过或返工。', gpt, 'default', 'read-only', '审查完整任务语义、实现差异和验证证据；明确阻断问题与结论。', [
      '审查结论',
      '阻断问题',
      '改进建议',
      '验证证据',
    ]),
  ];
}

type TaskWorkflowModel = CodexTaskPushModelCapability & { agentKind: Exclude<CodexTaskPushModelCapability['agentKind'], 'grok'> };

function createDefaultStage(
  stageKey: string,
  kind: CreateTaskStageRequest['kind'],
  title: string,
  description: string,
  model: TaskWorkflowModel | undefined,
  workMode: CreateTaskStageRequest['workMode'],
  permissionMode: CreateTaskStageRequest['permissionMode'],
  prompt: string,
  requiredSections: string[],
): CreateTaskStageRequest {
  return {
    stageKey,
    kind,
    title,
    description,
    agentKind: model?.agentKind ?? 'codex',
    modelRef: model?.id ?? '',
    effort: model?.defaultReasoningEffort ?? model?.supportedReasoningEfforts[0] ?? null,
    serviceTier: null,
    workMode,
    permissionMode,
    advanceMode: 'manual',
    prompt,
    outputContract: { format: 'markdown', requiredSections },
  };
}

function deliverableStatus(status: TaskStageDeliverableRecord['status'], zh: boolean): string {
  if (status === 'accepted') return zh ? '已验收' : 'Accepted';
  if (status === 'submitted') return zh ? '待验收' : 'Submitted';
  if (status === 'changes_requested') return zh ? '需修改' : 'Changes requested';
  return zh ? '已被新版本替代' : 'Superseded';
}

function visibleError(error: unknown, zh: boolean): string {
  return formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en');
}

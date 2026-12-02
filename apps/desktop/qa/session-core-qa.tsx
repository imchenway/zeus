import { reconcileCurrentReasoningItem } from '../src/renderer/session/reasoningSummary.js';
import { SystemMessagesQa } from './system-messages-qa.js';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ModelSelectQa } from './model-select-qa.js';
import { asyncMessageQuestions, conversationQuestionNavigationExcerpt, buildTaskPushLayout, describeUserFacingError, formatAsyncQuestionAnswer, type ConversationNavigationEntry, type UserFacingErrorCause } from '@zeus/shared';
import { ConversationTranscript, MessageDeliveryOutcomeFeedback, transcriptRunStatus, type SessionCreationStatus } from '../src/renderer/session/ConversationTranscript.js';
import { ApplicationErrorDialogHost, VisibleApplicationError } from '../src/renderer/ui/ApplicationErrorDialog.js';
import { GoalPanel, GoalRail } from '../src/renderer/session/GoalPanel.js';
import type { NativeGoalSnapshot, NativeConversationReadableSnapshot } from '../src/renderer/session/sessionTypes.js';
import { ConnectedSessionWorkspace, SessionWorkspace } from '../src/renderer/session/SessionWorkspace.js';
import { createConversationApiClient } from '../src/renderer/features/conversations/conversationApiClient.js';
import { Button } from '../src/renderer/ui/Button.js';
import { ConversationMarkdown } from '../src/renderer/session/ConversationMarkdown.js';
import { FilePreview } from '../src/renderer/code/FilePreview.js';
import { ProjectSourceRenderedPreview } from '../src/renderer/code/ProjectSourceRenderedPreview.js';
import { SourceWorkspace, type SourceWorkspaceState } from '../src/renderer/session/SourceWorkspace.js';
import { TaskDeliverableContent } from '../src/renderer/features/digital-employees/TaskDeliverableReader.js';
import '../src/renderer/code/projectSourceWorkspace.css';
import '../src/renderer/features/digital-employees/digitalEmployees.css';
import { ConversationInlineResource, ConversationResourceCards, defaultOpenTarget } from '../src/renderer/session/ConversationResources.js';
import { ConversationComposer, type ComposerRuntimeSettings } from '../src/renderer/session/ConversationComposer.js';
import type { ZeusBrowserPreparedSubmission } from '@zeus/shared';
import { QueuedConversationMessages } from '../src/renderer/session/QueuedConversationMessages.js';
import { composerQueuedSubmissions } from '../src/renderer/session/conversationQueuePresentation.js';
import { SessionActivityGroup } from '../src/renderer/session/SessionActivity.js';
import { SubagentWorkspace } from '../src/renderer/session/SubagentWorkspace.js';
import { RuntimeDetails } from '../src/renderer/session/RuntimeDetails.js';
import type { NativeConversationAttachment, NativeRuntimeDetailsSnapshot, NativeSessionItemBuffer, NativeSessionState, NativeSubagentSummary, NativeSubagentThreadSnapshot } from '../src/renderer/session/sessionTypes.js';
import { TaskPushLayoutPreview, readTaskModelPushPreferences, writeTaskModelPushPreferences, type TaskModelPushForm } from '../src/renderer/task/TaskModelPushModal.js';
import { writeConversationRuntimePreferences } from '../src/renderer/session/conversationRuntimePreferences.js';
import { TurnChangeCard, TurnDiffWorkspace } from '../src/renderer/session/TurnChanges.js';
import { ThreadItemView } from '../src/renderer/session/ThreadItemView.js';
import { ProjectConversationTree } from '../src/renderer/session/ProjectConversationTree.js';
import type { NativeConversationChoice } from '../src/renderer/session/sessionTypes.js';
import { TaskGitDiffTable } from '../src/renderer/task/TaskGitDiffTable.js';
import type { ConversationCodeComment, ConversationOpenTarget, ConversationResource, ConversationResourcePreview, ConversationResponseAnnotation, TurnChangeSet } from '@zeus/shared';
import { ModalPortal } from '../src/renderer/ui/ModalPortal.js';
import { AsyncQuestionPanel } from '../src/renderer/session/AsyncQuestionMessage.js';
import { normalizeRequestQuestions, RequestUserInputPanel } from '../src/renderer/session/PendingRequestSurface.js';
import { PlanImplementationRequestSurface } from '../src/renderer/session/PlanImplementationRequestSurface.js';
import { createInitialSessionState, sessionReducer } from '../src/renderer/session/sessionReducer.js';
import type { ComposerInputHandle } from '../src/renderer/session/MarkdownComposerEditor.js';
import { buildTaskCreateInitialForm, getLanguageCopy, TaskCreateModal } from '../src/renderer/features/workspace/workspaceSupport.js';

interface QaScene {
  query: string;
  title: string;
  summary: string;
  answer: string;
  activities: Array<{ type: string; status: string; text?: string; payload?: Record<string, unknown> }>;
}

const scenes: QaScene[] = [
  {
    query: 'tool-design',
    title: '工具操作与文件资源',
    summary: '真实会话组件的图标、状态和资源展示。',
    answer: '',
    activities: [
      { type: 'dynamicToolCall', status: 'completed', payload: { namespace: 'zeus_browser', tool: 'open', arguments: { url: 'https://example.com/orders' }, success: true } },
      { type: 'dynamicToolCall', status: 'completed', payload: { toolName: 'zeus_computer_get_window_state', arguments: { pid: 42, window_id: 7 }, output: JSON.stringify({ app_name: 'Zeus Test' }) } },
      {
        type: 'dynamicToolCall',
        status: 'completed',
        payload: { namespace: 'zeus_computer', tool: 'click', arguments: { pid: 42, window_id: 7 }, contentItems: [{ type: 'inputText', text: JSON.stringify({ action: { outcome: 'unknown' } }) }] },
      },
      { type: 'dynamicToolCall', status: 'completed', payload: { namespace: 'zeus_browser', tool: 'click', success: false } },
      { type: 'commandExecution', status: 'completed', payload: { commandActions: [{ type: 'read', path: '/skills/accessibility/SKILL.md' }] } },
      { type: 'commandExecution', status: 'completed', payload: { command: 'pnpm lint', exitCode: 2 } },
    ],
  },
  // 复用用户附件原文，覆盖时序图、流程图、语法错误与普通代码。
  {
    query: 'mermaid',
    title: '会话图表预览',
    summary: '共用 Markdown 渲染器的 Mermaid 预览与源码回退。',
    answer:
      '## 表格复制验收\n\n| 名称 | 值 |\n| :--- | ---: |\n| **中文** | `a\\|b` |\n| 空值 | |\n\n## 附件原始时序图\n\n```mermaid\nsequenceDiagram\n    autonumber\n    participant U as 用户(前端)\n    participant A as SocialImportLogApplication<br/>(@Transactional)\n    participant P as SocialImportProvider\n    participant E as socialGoodsImportLookupExecutor<br/>(10 线程，独立池)\n    participant X as 第三方接口\n\n    U->>A: 提交 40 行文件 (needLookup=true)\n    A->>P: prepareProcessQuery(rows)\n    Note over P: 条码去重 40 → 20\n\n    par 滑动窗口，最多 10 个在飞\n        P->>E: submit(条码1)\n        P->>E: submit(条码2)\n        P->>E: ... 最多 10 个\n    end\n    E->>X: HTTP 并发查询\n    X-->>E: 结果\n    E-->>P: 完成一个 → 立刻补下一个\n    Note over P: 20 次外呼全部完成(约 222ms)\n\n    P->>P: 按 barcode → payload 回写 40 行\n    P-->>A: query 已填充\n    Note over A: 之后才是原有的批量落库逻辑\n    A-->>U: 导入结果\n```\n\n## 流程图\n\n```mermaid\nflowchart LR\n  A[开始] --> B{检查格式}\n  B -->|正确| C[显示预览]\n  B -->|错误| D[保留源码]\n```\n\n## 错误语法回退\n\n```mermaid\nflowchart LR\n  A[未闭合\n```\n\n## 普通代码保持原样\n\n```text\nsequenceDiagram\n  A->>B: 普通代码\n```',
    activities: [],
  },
  { query: 'goal', title: '目标状态与继续执行', summary: '生产组件的目标详情和输入框对齐检查。', answer: '', activities: [] },
  { query: 'navigation', title: '完整历史刻度', summary: '生产时间线的长历史定位与动效记录。', answer: '', activities: [] },
  { query: 'queue-actions', title: '排队消息操作', summary: '按真实送达状态核对删除、引导和状态检查入口。', answer: '', activities: [] },
  { query: 'conversation-visibility', title: '进行中会话展示', summary: '进行中的会话不受普通会话数量限制。', answer: '', activities: [] },
  { query: 'message-layout', title: '消息间距与耗时', summary: '真实时间线的耗时入口与悬停操作栏。', answer: '', activities: [] },
  { query: 'model-select', title: '模型选择与置顶', summary: '共享选择框的分组、焦点、搜索和持久置顶。', answer: '', activities: [] },
  { query: 'paste-focus', title: '附件粘贴焦点', summary: '真实任务输入的异步附件与光标保持。', answer: '', activities: [] },
  { query: 'composer', title: '粘贴 Markdown', summary: '真实输入组件的 Markdown 排版、直接编辑和发送原文。', answer: '', activities: [] },
  { query: 'system-messages', title: 'Zeus 系统消息', summary: '持久化、恢复和草稿归属。', answer: '', activities: [] },
  { query: 'error-order', title: '报错后的消息顺序', summary: '失败记录固定在发生位置。', answer: '', activities: [] },
  { query: 'error-layout', title: '会话错误提示预览', summary: '已确认的提示样式直接来自会话组件。', answer: '', activities: [] },
  { query: 'send-feedback', title: '发送状态反馈', summary: '本地发送、连接恢复与错误使用生产组件。', answer: '', activities: [] },
  { query: 'review', title: 'Markdown 变更审核', summary: '真实审核组件的预览、差异与读取状态。', answer: '', activities: [] },
  { query: 'questions', title: '询问表单', summary: 'PLAN 和异步询问复用相同组件；这里仅模拟提交结果。', answer: '', activities: [] },
  { query: 'plan-implementation', title: '计划确认与修改', summary: '真实计划确认卡片的单行尺寸、自适应输入和行尾操作。', answer: '', activities: [] },
  { query: 'images', title: '推送图片预览', summary: '检查四类同名图片、失败态、重渲染和嵌套弹窗。', answer: '', activities: [] },
  { query: 'copy', title: '提示语与错误操作', summary: '中英文真实消息提示组件', answer: '', activities: [] },
  {
    query: 'overview',
    title: '会话核心组件',
    summary: '一份数据同时驱动浅色和深色真实组件。',
    answer: '已收缩为一个场景表：\n\n- 正文使用 `ConversationMarkdown`\n- 活动使用 `SessionActivityGroup`\n- 样式直接来自生产 Renderer',
    activities: [
      { type: 'commandExecution', status: 'completed', payload: { command: ['pnpm', 'lint'] } },
      { type: 'fileChange', status: 'completed', payload: { path: 'apps/desktop/src/renderer/session/ConversationTranscript.tsx' } },
    ],
  },
  {
    query: 'motion',
    title: '进行中活动焦点',
    summary: '只保留会话动效的最小真实组件链。',
    answer: '正在收口最后一项工作。',
    activities: [
      { type: 'commandExecution', status: 'completed', payload: { command: ['pnpm', 'typecheck'] } },
      { type: 'webSearch', status: 'completed', payload: { query: 'Zeus 会话视觉验收' } },
      { type: 'commandExecution', status: 'in_progress', payload: { command: ['pnpm', 'build'] } },
    ],
  },
  {
    query: 'error',
    title: '失败态可读性',
    summary: '用一条真实失败活动核对文字、层级和对比度。',
    answer: '操作未完成，错误详情保持可见。',
    activities: [{ type: 'commandExecution', status: 'failed', payload: { command: ['pnpm', 'package:mac'], error: 'Package probe failed.' } }],
  },
];

function activity(scene: QaScene, index: number): NativeSessionItemBuffer {
  const source = scene.activities[index]!;
  const id = `${scene.query}-${index + 1}`;
  return {
    key: `qa:${id}`,
    conversationId: 'qa-conversation',
    threadId: 'qa-thread',
    turnId: 'qa-turn',
    itemId: id,
    type: source.type,
    status: source.status,
    phase: 'prework',
    text: source.text ?? '',
    payload: source.payload ?? {},
    resources: [],
    updatedAt: '2026-09-02T00:00:00.000Z',
  };
}

export function sceneFromSearch(search: string): QaScene {
  const parameters = new URLSearchParams(search);
  return scenes.find((scene) => parameters.has(scene.query)) ?? scenes[0]!;
}

/** 用生产正文组件直接检查原图、错误回退、流式完成与主题可读性。 */
function MermaidPreviewQa(props: { answer: string }) {
  /** 可编辑输入便于重放真实附件和异常语法。 */
  const [text, setText] = useState(props.answer);
  /** 显式切换完成状态，检查未闭合代码块到完整图表的过渡。 */
  const [streaming, setStreaming] = useState(false);
  /** 同一正文按应用实际主题容器显示。 */
  const [dark, setDark] = useState(false);
  return (
    <main className={`macos-ai-app zeus-shell session-codex-parity-v1 qa-error-layout theme-${dark ? 'dark' : 'light'}`} data-theme={dark ? 'dark' : 'light'}>
      <header className="qa-error-layout-heading">
        <h1>会话图表预览</h1>
        <nav>
          <button type="button" onClick={() => setDark(!dark)}>
            {dark ? '切换浅色' : '切换深色'}
          </button>
          <button type="button" onClick={() => setStreaming(!streaming)}>
            {streaming ? '完成生成' : '开始流式生成'}
          </button>
          <button type="button" onClick={() => setText(props.answer)}>
            恢复附件场景
          </button>
        </nav>
      </header>
      <section className="qa-error-layout-note">
        <details>
          <summary>编辑 Markdown</summary>
          <textarea aria-label="图表 Markdown" value={text} onChange={(event) => setText(event.currentTarget.value)} rows={8} style={{ width: '100%' }} />
        </details>
        <ConversationMarkdown text={text} streamId="qa:mermaid" phase={streaming ? 'streaming' : 'final'} language="zh-CN" />
      </section>
    </main>
  );
}

/** 统一挂载验收场景，界面就绪回报覆盖每个入口。 */
export function SessionQaApp(props: { scene: QaScene }) {
  // 完整测试包通过开发入口承载 QA 时，只有组件实际挂载后才报告界面就绪。
  useEffect(() => {
    window.zeus?.reportRendererBootstrapReady?.();
  }, []);
  if (props.scene.query === 'tool-design') return <ToolDesignQa scene={props.scene} />;
  if (props.scene.query === 'mermaid') return <MermaidPreviewQa answer={props.scene.answer} />;
  if (props.scene.query === 'goal') return <GoalQa />;
  if (props.scene.query === 'navigation') return <NavigationQa />;
  if (props.scene.query === 'conversation-visibility') return <ConversationVisibilityQa />;

  if (props.scene.query === 'queue-actions') return <QueueActionsQa />;
  if (props.scene.query === 'message-layout') return <MessageLayoutQa />;
  if (props.scene.query === 'model-select') return <ModelSelectQa />;
  if (props.scene.query === 'system-messages') return <SystemMessagesQa />;
  if (props.scene.query === 'error-order') return <ErrorOrderQa />;
  if (props.scene.query === 'error-layout') return <ErrorLayoutQa />;
  if (props.scene.query === 'send-feedback') return <SendFeedbackQa />;
  if (props.scene.query === 'paste-focus') return <TaskPasteFocusQa />;
  if (props.scene.query === 'composer') return <ComposerMarkdownQa />;
  if (props.scene.query === 'review') return new URLSearchParams(window.location.search).has('long') ? <LongMarkdownFileQa /> : <MarkdownReviewQa />;
  if (props.scene.query === 'questions') return <QuestionQa />;
  if (props.scene.query === 'plan-implementation') return <PlanImplementationQa />;
  if (props.scene.query === 'images') return <TaskPushImagesQa />;
  if (props.scene.query === 'copy') return <CopyErrorQa />;
  const items = props.scene.activities.map((_, index) => activity(props.scene, index));
  return (
    <main className="macos-ai-app zeus-shell qa-page">
      <header className="qa-heading">
        <p>2026-09-02 · 数据驱动视觉验收</p>
        <h1>{props.scene.title}</h1>
        <span>{props.scene.summary}</span>
      </header>
      <div className="qa-themes">
        {(['light', 'dark'] as const).map((theme) => (
          <section className={`qa-theme theme-${theme}`} data-theme={theme} key={theme}>
            <p className="qa-user-message">请检查当前会话状态。</p>
            <SessionActivityGroup items={items} language="zh-CN" category="mixed" motionActive />
            <article className="qa-answer">
              <ConversationMarkdown text={props.scene.answer} streamId={`qa:${props.scene.query}`} phase="final" language="zh-CN" />
            </article>
          </section>
        ))}
      </div>
      <nav className="qa-scenes" aria-label="QA 场景">
        {scenes.map((scene) => (
          <a href={`?${scene.query}`} aria-current={scene === props.scene ? 'page' : undefined} key={scene.query}>
            {scene.title}
          </a>
        ))}
      </nav>
    </main>
  );
}

/** 直接挂载生产组件，切换主题和窄列检查，不复制图标或链接实现。 */
function ToolDesignQa(props: { scene: QaScene }) {
  /** 两种主题使用同一批操作，便于比较对比度。 */
  const [dark, setDark] = useState(true);
  /** 窄列覆盖长文件名换行，不改动生产正文列宽。 */
  const [narrow, setNarrow] = useState(false);
  /** 记录真实组件发出的打开目标；此页不冒充宿主文件打开验收。 */
  const [opened, setOpened] = useState('尚未打开资源');
  /** 与真实会话相同的资源结构，不依赖项目文件存在。 */
  const document: ConversationResource = {
    id: 'tool-design-doc',
    kind: 'file',
    presentation: 'inline',
    displayName: '本轮设计记录',
    projectRelativePath: 'docs/设计记录.md',
    iconKind: 'markdown',
    location: { line: 253 },
    projectId: 'qa',
    conversationId: 'qa',
    turnId: 'qa',
    itemId: 'qa',
    createdAt: '',
    updatedAt: '',
  };
  /** HTML 卡和源文件链接引用同一个本地资源。 */
  const page: ConversationResource = { ...document, id: 'tool-design-html', displayName: '业务流程图', projectRelativePath: 'docs/流程图.html', iconKind: 'html', presentation: 'card', location: undefined };
  /** 点击后核对组件的默认打开目标。 */
  function open(resource: ConversationResource, target: ConversationOpenTarget): void {
    setOpened(`${resource.displayName} → ${target}`);
  }
  return (
    <main className={`macos-ai-app zeus-shell session-codex-parity-v1 qa-error-layout theme-${dark ? 'dark' : 'light'}`} data-theme={dark ? 'dark' : 'light'}>
      <header className="qa-error-layout-heading">
        <h1>{props.scene.title}</h1>
        <nav>
          <button type="button" onClick={() => setDark(!dark)}>
            {dark ? '切换浅色' : '切换深色'}
          </button>
          <button type="button" onClick={() => setNarrow(!narrow)}>
            {narrow ? '恢复宽列' : '检查窄列'}
          </button>
        </nav>
      </header>
      <section className="qa-error-layout-note" style={{ maxWidth: narrow ? 320 : 800 }}>
        {props.scene.activities.map((_, index) => (
          <SessionActivityGroup key={index} items={[activity(props.scene, index)]} language="zh-CN" category="tools" />
        ))}
        <p>
          请查看 <ConversationInlineResource resource={document} label="本轮设计记录 (line 253)" language="zh-CN" onOpenResource={open} />。
        </p>
        <p>
          <ConversationInlineResource resource={{ ...page, presentation: 'inline' }} label="订单与库存同步流程说明及异常处理记录文件名称换行验证.html" language="zh-CN" onOpenResource={open} />
        </p>
        <ConversationResourceCards resources={[page]} language="zh-CN" onOpenResource={open} />
        <p role="status">{opened}</p>
      </section>
    </main>
  );
}

/** 使用生产会话树检查数量截断、实时状态、搜索和展开更多。 */
function ConversationVisibilityQa() {
  /** 沿用侧栏默认普通会话额度与每次追加数量。 */
  const [limit, setLimit] = useState(6);
  /** 运行结束后恢复普通会话额度，避免永久保留旧运行标记。 */
  const [running, setRunning] = useState(true);
  /** 搜索结果应全部展示，不受额度影响。 */
  const [query, setQuery] = useState('');
  /** 选择记录用于验证额外显示的会话可以正常进入。 */
  const [selected, setSelected] = useState<string | null>(null);
  /** 人工检查直接读取生产树的可见条目。 */
  const surface = useRef<HTMLDivElement>(null);
  /** 将检查结果显示在页面，便于保存运行证据。 */
  const [result, setResult] = useState('等待检查');
  /** 运行会话故意排在 14 条普通会话之后，复现旧截断隐藏活动现场。 */
  const conversations: NativeConversationChoice[] = Array.from({ length: 24 }, (_, index) => ({
    id: `qa-sidebar-${index + 1}`,
    navigationId: `qa-navigation-${index + 1}`,
    projectId: 'qa-project',
    taskId: null,
    title: `${index < 14 ? '普通会话' : '运行会话'} ${index + 1}`,
    summary: null,
    status: 'ready',
    stage: 'completed',
    stageUpdatedAt: new Date(Date.UTC(2026, 8, 10, 2, 0, 24 - index)).toISOString(),
    transportKind: 'codex_native',
    providerId: 'qa-provider',
    providerThreadId: null,
    providerModel: null,
    providerState: null,
    createdAt: '2026-09-10T02:00:00Z',
    updatedAt: '2026-09-10T02:00:00Z',
    archived: false,
    hasUnreadAttention: false,
    attentionKind: null,
    attentionRevision: 0,
    attentionTurnId: null,
    attentionUpdatedAt: null,
    pendingRequestKind: null,
    listRuntimeState: running && index >= 14 && index < 23 ? (['streaming', 'queued', 'connecting', 'reconnecting'] as const)[index % 4] : 'ready',
    resumable: true,
    readOnly: false,
  }));
  /** 同一个项目混合直属会话和任务会话，验证合并后的统一截断。 */
  const group = {
    projectId: 'qa-project',
    projectName: '会话可见性预览',
    conversations: conversations.slice(0, 12),
    taskStatuses: [],
    tasks: conversations.slice(12).map((conversation) => ({ taskId: conversation.id, taskCode: '预览任务', taskTitle: conversation.title, managementStatus: 'running', conversations: [conversation] })),
  };
  /** 精确检查结果身份与顺序，最后一条的实时导航状态覆盖目录中的 ready。 */
  function checkVisible(): void {
    /** 预览期望保留前若干普通会话和全部运行会话，搜索时不截断。 */
    const expected = conversations
      .filter((conversation, index) => (query.trim() ? conversation.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) : (running && index >= 14) || index < limit))
      .map((conversation) => conversation.title);
    /** 读取完整标题，避免可见数量正确但条目身份或顺序错误。 */
    const actual = [...(surface.current?.querySelectorAll('.session-conversation-title') ?? [])].map((element) => element.textContent);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`会话展示检查失败：${JSON.stringify(actual)}`);
    setResult(`运行检查通过：展示 ${actual.length} 条会话，普通额度 ${limit}，${running ? '10 条进行中' : '运行已结束'}`);
  }
  return (
    <main className="macos-ai-app zeus-shell session-codex-parity-v1 qa-error-layout theme-light" data-theme="light">
      <header className="qa-error-layout-heading">
        <div>
          <h1>进行中会话展示</h1>
          <p>14 条普通会话之后排列 10 条进行中的会话，默认额度为 6。</p>
        </div>
        <nav aria-label="预览设置">
          <input type="search" aria-label="搜索会话" value={query} onChange={(event) => setQuery(event.target.value)} />
          <Button aria-pressed={!running} onClick={() => setRunning((current) => !current)}>
            切换运行结束
          </Button>
          <Button
            onClick={() => {
              setLimit(6);
              setQuery('');
              setRunning(true);
            }}
          >
            恢复默认
          </Button>
          <Button onClick={checkVisible}>检查会话展示</Button>
        </nav>
      </header>
      <p role="status" className="qa-error-layout-note">
        {result}
        {selected ? `；已选择 ${selected}` : ''}
      </p>
      <div ref={surface} style={{ maxWidth: 340, marginInline: 'auto' }}>
        <ProjectConversationTree
          groups={[group]}
          language="zh-CN"
          compactProjectLabel
          query={query}
          visibleConversationCount={limit}
          conversationStates={{ 'qa-navigation-24': running ? 'streaming' : 'ready' }}
          selectedConversationId={selected}
          onSelectConversation={(conversation) => setSelected(conversation.navigationId!)}
          onShowMore={() => setLimit((current) => current + 10)}
        />
      </div>
    </main>
  );
}

/** 复现真实队列投影与消息布局，只操作预览数据，不连接模型或正式数据。 */
function QueueActionsQa() {
  /** 地址参数可直接定位待验收状态。 */
  const parameters = new URLSearchParams(window.location.search);
  /** 正常排队作为默认视觉对照，其他状态用于验证权限和恢复提示。 */
  const [scenario, setScenario] = useState(parameters.get('state') ?? 'queued');
  /** 复现消息已保存、模型尚未接手时的真实空闲队首。 */
  const preparing = scenario === 'preparing';
  /** 恢复前后共用生产归约器，连接提示只随权威结束事件清除。 */
  const connectionFeedback = scenario === 'reconnecting' || scenario === 'reconnected';
  /** 内容样本覆盖短消息、长文本、图文、纯附件和连续排队。 */
  const [sample, setSample] = useState(parameters.get('sample') ?? 'reference');
  /** 主题与窄栏只改变本页，不写入应用设置。 */
  const [dark, setDark] = useState(parameters.has('dark'));
  /** 通过真实内容容器复现任务窄分栏。 */
  const [narrow, setNarrow] = useState(parameters.has('narrow'));
  /** 中英文沿用生产组件的文案。 */
  const [language, setLanguage] = useState<'zh-CN' | 'en-US'>(parameters.has('en') ? 'en-US' : 'zh-CN');
  /** 可复现异步操作中的禁用与失败反馈。 */
  const [failAction, setFailAction] = useState(false);
  /** 保留每条原提交的操作结果，便于检查连续队列。 */
  const [outcomes, setOutcomes] = useState<Record<string, 'accepted' | 'deleted'>>({});
  /** 编辑结果继续绑定原提交身份，便于核对单行摘要即时更新。 */
  const [editedContent, setEditedContent] = useState<Record<string, string>>({});
  /** 保存后的附件投影独立于原场景，重新编辑时读取同一份草稿。 */
  const [editedAttachments, setEditedAttachments] = useState<Record<string, NativeConversationAttachment[]>>({});
  /** 人工重排结果按服务端完整身份列表模拟回写。 */
  const [queueOrder, setQueueOrder] = useState<string[]>([]);
  /** 输入框草稿只服务当前预览，不触碰正式会话。 */
  const [composerDraft, setComposerDraft] = useState('');
  /** 检查只读取当前场景中的生产组件。 */
  const surface = useRef<HTMLDivElement>(null);
  /** 显示操作回调与人工运行检查结果。 */
  const [result, setResult] = useState('等待检查');
  useEffect(() => {
    /** 浏览器场景只模拟宿主资源桥；Electron 保留真实选择、授权和预览能力。 */
    if (window.zeus) return;
    window.zeus = {
      chooseConversationResources: async () => [{ name: '新增附件.txt', mime: 'text/plain', size: 12, kind: 'file', uploadRef: 'qa:queue-picked' }],
      authorizeConversationFiles: async (files, source) => {
        await nextQaTask();
        return {
          resources: files.map((file) => ({ name: file.name, mime: file.type || 'application/octet-stream', size: file.size, kind: file.type.startsWith('image/') ? 'image' : 'file', source, uploadRef: `qa:queue:${file.name}` })),
          failedCount: 0,
        };
      },
      materializeConversationResources: async (resources) =>
        resources.map((resource) => ({ name: resource.name ?? 'Pasted text.txt', mime: 'text/plain', size: new Blob([resource.text ?? '']).size, kind: 'pasted_text', restorableText: resource.text, uploadRef: 'qa:queue:text' })),
    } as NonNullable<Window['zeus']>;
    return () => {
      delete window.zeus;
    };
  }, []);
  /** 定稿对照文本与英文文本具有同一含义。 */
  const reference = language === 'zh-CN' ? '而且主智能体发送给子智能体的提示词为什么没显示?' : 'Why are the prompts sent from the main agent to subagents not displayed?';
  /** 长文本保留 Markdown 结构，并触发原有展开全文入口。 */
  const content =
    sample === 'attachment-only'
      ? ''
      : sample === 'short'
        ? language === 'zh-CN'
          ? '好'
          : 'OK'
        : sample === 'long'
          ? `${reference}\n\n${(language === 'zh-CN' ? '请保留每条消息的原始顺序，并确认附件与执行状态清晰可见。\n\n' : 'Keep the original message order, with attachments and execution state clearly visible.\n\n').repeat(26)}`
          : reference;
  /** 多条消息共享权威队列，队首之外的引导由生产逻辑禁用。 */
  /** 场景先生成稳定身份，再按人工重排结果更新权威 position。 */
  const baseSubmissions = (sample === 'multiple' ? [content, language === 'zh-CN' ? '好' : 'OK', language === 'zh-CN' ? '也请检查深色主题。' : 'Also check the dark theme.'] : [content])
    .map((text, index) => ({
      id: `qa-submission-${index + 1}`,
      content: editedContent[`qa-submission-${index + 1}`] ?? text,
      position: index + 1,
      status:
        scenario === 'accepted' || outcomes[`qa-submission-${index + 1}`] === 'accepted'
          ? 'resolved'
          : scenario === 'queued' || scenario === 'restoring' || preparing || connectionFeedback
            ? 'queued'
            : scenario === 'failed'
              ? 'failed'
              : 'paused',
      pausedReason: ['queued', 'accepted', 'restoring'].includes(scenario) || preparing || connectionFeedback ? null : scenario,
      providerTurnId: scenario === 'accepted' || outcomes[`qa-submission-${index + 1}`] === 'accepted' ? 'qa-turn' : null,
      createdAt: '2026-09-10T02:00:00Z',
      attachments:
        editedAttachments[`qa-submission-${index + 1}`] ??
        (sample === 'attachment' || sample === 'attachment-only'
          ? [
              { name: '排队消息说明.md', mime: 'text/markdown', size: 128, kind: 'file' as const, localPath: '/qa/排队消息说明.md' },
              { name: '界面参考图.png', mime: 'image/png', size: 2048, kind: 'image' as const, localPath: '/qa/界面参考图.png' },
            ]
          : []),
      error:
        scenario === 'outcome_unknown'
          ? { code: 'ZEUS_CODEX_RPC_PROTOCOL_ERROR', message: 'Codex 响应无法读取，已发出的操作需要核对结果。', recoveryRequired: true }
          : scenario === 'recovery_required'
            ? { code: 'ZEUS_NATIVE_PROVIDER_STATE_UNCONFIRMED', message: 'Provider thread state cannot confirm a safe idle dispatch boundary.' }
            : scenario === 'failed' || scenario === 'preflight_failed'
              ? { code: 'ZEUS_NATIVE_SUBMISSION_NOT_DISPATCHED', message: '消息在发送前失败。' }
              : null,
    }))
    .filter((submission) => outcomes[submission.id] !== 'deleted');
  /** 仅可重排状态参与服务端顺序，已接纳消息不应让人工重排结果失效。 */
  const reorderableSubmissionIds = baseSubmissions.filter((submission) => ['queued', 'paused', 'failed'].includes(submission.status)).map((submission) => submission.id);
  /** 删除消息后从既有顺序中剔除对应身份，模拟服务端回写剩余队列。 */
  const persistedQueueOrder = queueOrder.filter((submissionId) => reorderableSubmissionIds.includes(submissionId));
  /** 未重排身份沿用初始队列，已重排身份按完整可重排列表覆盖。 */
  const orderedSubmissionIds = persistedQueueOrder.length === reorderableSubmissionIds.length ? persistedQueueOrder : reorderableSubmissionIds;
  /** 最终快照与真实接口一样用 position 表达权威顺序。 */
  const submissions = baseSubmissions
    .map((submission) => {
      /** 已完成消息不再占用排队位置，只保留原始历史位置。 */
      const queuedPosition = orderedSubmissionIds.indexOf(submission.id);
      return { ...submission, position: queuedPosition >= 0 ? queuedPosition + 1 : submission.position };
    })
    .sort((left, right) => left.position - right.position);
  /** 已接纳消息恢复为普通历史，检查底栏消失后不会重复正文或遗留占位。 */
  const acceptedItems: NativeSessionItemBuffer[] = submissions
    .filter((submission) => submission.status === 'resolved')
    .map((submission) => ({
      key: submission.id,
      itemId: submission.id,
      localItemId: submission.id,
      conversationId: 'qa-queue',
      threadId: 'qa-thread',
      turnId: 'qa-turn',
      type: 'userMessage',
      status: 'completed',
      phase: 'user',
      text: submission.content,
      payload: { submissionId: submission.id, attachments: submission.attachments },
      resources: [],
      updatedAt: submission.createdAt,
    }));
  /** 活动轮次确保普通队列正在等待，恢复原因直接传给生产投影。 */
  const previewState: NativeSessionState = {
    ...createInitialSessionState(),
    draft: composerDraft,
    conversationId: 'qa-queue',
    providerThreadId: 'qa-thread',
    transportState: 'ready',
    providerReconnectAttempt: connectionFeedback ? 4 : 0,
    providerReconnectAttempts: connectionFeedback ? 5 : 0,
    providerReconnectTurnId: connectionFeedback ? 'qa-turn' : null,
    activeTurnId: preparing ? null : 'qa-turn',
    startedTurnId: 'qa-turn',
    conversationState: preparing ? 'native_idle' : scenario === 'interrupted' ? 'paused' : 'active_prework',
    items: Object.fromEntries(acceptedItems.map((item) => [item.key, item])),
    itemOrder: acceptedItems.map((item) => item.key),
    queue: {
      state: preparing ? { type: 'idle' } : scenario === 'interrupted' ? { type: 'paused', reason: 'interrupted' } : { type: 'active', turnId: 'qa-turn', phase: 'prework' },
      submissions,
      waitReason: preparing ? 'dispatch_pending' : scenario === 'restoring' ? 'conversation_restoring' : null,
    },
  };
  /** 收到实际恢复事件后仍保留活动轮次，核对执行提示及时接手。 */
  const state =
    scenario === 'reconnected'
      ? sessionReducer(previewState, {
          type: 'event_received',
          event: {
            id: 'qa-recovery-complete',
            type: 'conversation.transport.changed',
            createdAt: '2026-10-12T04:00:00Z',
            payload: {
              conversationId: 'qa-queue',
              threadId: 'qa-thread',
              generationId: 'qa-generation',
              sequence: 1,
              providerThreadId: 'qa-thread',
              providerTurnId: 'qa-turn',
              recoveryState: 'idle',
              reconnectAttempt: 0,
              reconnectAttempts: 5,
            },
          },
        })
      : previewState;
  /** 切换场景时清除本页模拟结果，避免上一场景影响新的操作检查。 */
  function resetPreview(): void {
    setOutcomes({});
    setEditedContent({});
    setQueueOrder([]);
    setResult('等待检查');
  }
  /** 延迟只用于观察真实按钮的处理中状态；失败不改变原提交。 */
  async function runAction(id: string, outcome: 'accepted' | 'deleted'): Promise<void> {
    setResult(`操作处理中：${id}`);
    await new Promise((resolve) => window.setTimeout(resolve, 1200));
    if (failAction) {
      setResult(`操作失败，原消息保留：${id}`);
      throw new Error('预览操作失败，原消息保留。');
    }
    setOutcomes((current) => ({ ...current, [id]: outcome }));
    setResult(`${outcome === 'accepted' ? '发送' : '删除'}回调已触发：${id}`);
  }
  /** 沿用既有运行检查，确认状态变化没有重新开放未知送达消息的操作。 */
  function checkActions(): void {
    checkImmediateSendProjection();
    /** 已接纳消息退出队列操作，其余按真实状态计算可见入口。 */
    const pendingCount = submissions.filter((submission) => submission.status !== 'resolved').length;
    /** 只有普通 queued 和安全 paused 项进入输入框卡片。 */
    const expectedCards = preparing ? Math.max(0, pendingCount - 1) : ['queued', 'restoring', 'interrupted', 'preflight_failed', 'reconnecting', 'reconnected'].includes(scenario) ? pendingCount : 0;
    /** 送达未知只检查；写前失败和待恢复消息提供先核对再发送的重试。 */
    const expectedCheck = scenario === 'outcome_unknown' ? pendingCount : 0;
    /** 无需错误详情也能重试已确认未发送的消息。 */
    const expectedRetry = ['failed', 'preflight_failed', 'recovery_required', 'recovered_unsent'].includes(scenario) ? pendingCount : 0;
    /** 每条卡片固定提供五个操作入口；不可执行的箭头和引导保持可见但有禁用语义。 */
    const queuedActionCount = surface.current?.querySelectorAll('.session-queued-message-actions button').length ?? 0;
    if (
      surface.current?.querySelectorAll('.session-queued-message').length !== expectedCards ||
      queuedActionCount !== expectedCards * 5 ||
      [...(surface.current?.querySelectorAll('button') ?? [])].filter((button) => button.textContent === (language === 'zh-CN' ? '检查处理状态' : 'Check processing status')).length !== expectedCheck ||
      [...(surface.current?.querySelectorAll('button') ?? [])].filter((button) => button.textContent === (language === 'zh-CN' ? '重试' : 'Retry')).length !== expectedRetry
    )
      throw new Error(`队列操作检查失败：${scenario}`);
    /** 普通多消息样本同时核对实际行序，防止回调成功但页面仍按原顺序排列。 */
    if (scenario === 'queued' && sample === 'multiple') {
      /** 只读取排队区，正文历史不参与顺序比较。 */
      const rows = [...(surface.current?.querySelectorAll('.session-queued-message-preview') ?? [])];
      /** 已接纳项退出待发送区，剩余项沿用模拟权威快照的位置。 */
      const pending = submissions.filter((submission) => submission.status !== 'resolved');
      if (rows.some((row, index) => row.textContent !== pending[index]?.content)) throw new Error('排队消息显示顺序与回执不一致');
    }
    setResult(`运行检查通过：${scenario} / ${sample} / ${language}`);
  }
  return (
    <main className={`macos-ai-app zeus-shell session-codex-parity-v1 qa-error-layout ${dark ? 'theme-dark' : 'theme-light'}`} data-theme={dark ? 'dark' : 'light'}>
      <header className="qa-error-layout-heading">
        <div>
          <h1>排队消息操作</h1>
          <p>使用生产消息组件，检查定稿布局、状态与操作。</p>
        </div>
        <nav aria-label="预览设置">
          <label>
            消息状态{' '}
            <select
              value={scenario}
              onChange={(event) => {
                setScenario(event.target.value);
                resetPreview();
              }}
            >
              {['queued', 'restoring', 'outcome_unknown', 'recovery_required', 'recovered_unsent', 'accepted', 'failed', 'preflight_failed', 'interrupted', 'preparing', 'reconnecting', 'reconnected'].map((value, index) => (
                <option key={value} value={value}>
                  {['正常排队', '正在恢复', '送达未知', '等待恢复', '已确认未发送', '已接纳', '发送失败', '发送前准备失败', '中断后暂停', '模型接手前准备', '连接中', '模型已恢复输出'][index]}
                </option>
              ))}
            </select>
          </label>
          <label>
            消息内容{' '}
            <select
              value={sample}
              onChange={(event) => {
                setSample(event.target.value);
                resetPreview();
              }}
            >
              {['reference', 'short', 'long', 'attachment', 'attachment-only', 'multiple'].map((value, index) => (
                <option key={value} value={value}>
                  {['定稿正文', '短消息', '长文本', '图文消息', '纯附件', '多条排队'][index]}
                </option>
              ))}
            </select>
          </label>
          <Button aria-pressed={dark} onClick={() => setDark((current) => !current)}>
            深色
          </Button>
          <Button aria-pressed={narrow} onClick={() => setNarrow((current) => !current)}>
            窄分栏
          </Button>
          <Button aria-pressed={language === 'en-US'} onClick={() => setLanguage((current) => (current === 'zh-CN' ? 'en-US' : 'zh-CN'))}>
            English
          </Button>
          <Button aria-pressed={failAction} onClick={() => setFailAction((current) => !current)}>
            操作失败
          </Button>
          <Button onClick={checkActions}>检查操作入口</Button>
        </nav>
      </header>
      <p role="status" className="qa-error-layout-note">
        {result}
      </p>
      <div ref={surface} className="ai-workspace" style={{ display: 'flex', flexDirection: 'column', height: 620, maxWidth: narrow ? 360 : 960, marginInline: 'auto' }}>
        <ConversationTranscript state={state} language={language} transcriptHydrated onCancelQueuedSubmission={(id) => runAction(id, 'deleted')} onRetryQueuedSubmission={(id) => runAction(id, 'accepted')} />
        <div className="session-composer-stack">
          <QueuedConversationMessages
            state={state}
            language={language}
            onEdit={async (id, nextContent, attachments) => {
              if (failAction) throw new Error('保存失败，编辑内容已保留。');
              setEditedContent((current) => ({ ...current, [id]: nextContent }));
              setEditedAttachments((current) => ({ ...current, [id]: attachments }));
              setResult(`编辑回调已触发：${id}`);
            }}
            onDelete={(id) => runAction(id, 'deleted')}
            onSendNow={(id) => runAction(id, 'accepted')}
            onResumeQueue={() => {
              if (failAction) throw new Error('继续发送失败，原队列已保留。');
              setScenario('queued');
              setResult('继续发送回调已触发，原消息恢复排队');
            }}
            onReorder={async (orderedIds) => {
              await nextQaTask();
              if (failAction) throw new Error('排序失败，原队列已保留。');
              setQueueOrder(orderedIds);
              setResult(`重排回调已触发：${orderedIds.join(' → ')}`);
            }}
          />
          <ConversationComposer
            state={state}
            language={language}
            permissionMode="read-only"
            collaborationMode="default"
            onDraftChange={setComposerDraft}
            onSubmit={() => setResult('输入框发送回调已触发')}
            onInterrupt={() => setResult('停止回调已触发')}
          />
        </div>
      </div>
      <ApplicationErrorDialogHost />
    </main>
  );
}

/** 用生产时间线复现消息间距与耗时布局，状态切换仅影响预览数据。 */
function MessageLayoutQa() {
  /** 地址参数支持直接打开英文、窄分栏、深色和无最终答复场景。 */
  const parameters = new URLSearchParams(window.location.search);
  /** 链接场景直接呈现最终答复，复现历史资源只有名称和编号的恢复结果。 */
  const links = parameters.has('links');
  /** 延迟过程页晚于首次展开动画抵达，复现加载完成后的二次增高。 */
  const delayedProcess = parameters.has('delayed-process');
  /** 长过程覆盖九十三项操作和三十段思考，复现多屏内容的展开动效。 */
  const longProcess = parameters.has('long-process') || delayedProcess;
  /** 多阶段场景复现摘要、不同数量操作和外层折叠的延迟挂载。 */
  const processGroups = parameters.has('process-groups') || longProcess;
  /** 单条无详情的上下文整理也必须经过同一段操作折叠入口。 */
  const compactOperation = parameters.has('compaction');
  /** 文件过程复用真实 Markdown 资源及打开回调，核对文字样式和键盘聚焦。 */
  const activityFile = parameters.has('activity-file');
  /** 沿用第一条操作，分别预览文件读取和目录浏览的真实图标映射。 */
  const activityAction = parameters.get('activity-action');
  /** 分页场景保留已读范围，缺页边界可见时沿用真实组件自动补齐。 */
  const processPaging = parameters.has('process-paging') || delayedProcess;
  /** 同一条命令分别核对本地长输出和不可变结果分页。 */
  const outputPaging = parameters.has('output-paging');
  /** 复现旧活动首屏丢失命令预览、但历史详情句柄仍可读取的场景。 */
  const deferredCommand = parameters.has('deferred-command');
  /** 同一条命令读取完成后继续保留展示身份和用户展开状态。 */
  const [commandDetailLoaded, setCommandDetailLoaded] = useState(false);
  /** 命令标题未打开前不得触发全文读取。 */
  const commandDetailReadCount = useRef(0);
  /** 本地完整输出不需要读取，但也应随阅读位置逐段显示。 */
  const longOutput = parameters.has('long-output');
  /** 连接场景沿用生产提示，对照执行文字及原位失败恢复。 */
  const connecting = parameters.has('connecting');
  /** 预览官方连接事件对应的生产状态与失败后的原位续跑入口。 */
  const providerConnecting = parameters.has('provider-connection');
  /** 单轮恢复计数可逐项推进，固定总数与产品一致。 */
  const [providerRetryAttempt, setProviderRetryAttempt] = useState(1);
  /** 第五次失败后转为停止，点击生产重试入口再进入连接状态。 */
  const [providerConnectionFailed, setProviderConnectionFailed] = useState(parameters.has('connection-failed'));
  /** 直接展示时间线的场景使用与应用相同的有限滚动视口。 */
  const directTranscript = links || processPaging || outputPaging || longOutput || connecting || providerConnecting || deferredCommand || activityFile;
  /** 首段和末尾标记用于确认没有截断、重复或缺失正文。 */
  const fullOutput = useMemo(
    () => (outputPaging || longOutput ? `${Array.from({ length: 1200 }, (_, index) => `输出第 ${index + 1} 行：${'连续阅读命令输出。'.repeat(10)}`).join('\n')}\n命令输出末尾标记` : '阶段检查通过'),
    [longOutput, outputPaging],
  );
  /** 预览读取次数与显示状态分开，关闭命令不会触发新请求。 */
  const outputReadCount = useRef(0);
  /** 保持轮次运行，通过手动追加正文预览真正的流式展示切换。 */
  const replyTransition = parameters.has('reply-transition');
  /** 空正文与首段正文共用消息身份，后续追加不得重置过程入口。 */
  const [replyText, setReplyText] = useState('');
  /** 流式预览从当前时间附近开始，避免固定历史时间造成数百小时的活动耗时。 */
  const [replyStartedAt] = useState(() => new Date(Date.now() - 181_000).toISOString());
  /** 读取次数独立于渲染，用于核对反复展开没有隐式请求。 */
  const processReadCount = useRef(0);
  /** 读取回调只推进未读范围，不依赖额外分页按钮。 */
  const [processPageFinished, setProcessPageFinished] = useState(false);
  /** 加载提示与真实内容分两次提交，覆盖异步尺寸变化。 */
  const [processPageLoading, setProcessPageLoading] = useState(false);
  /** 失败预览保留原有过程，通过重新打开原有入口恢复未读页。 */
  const [processPageError, setProcessPageError] = useState<string | null>(null);
  /** 手动切换运行终态，检查每种耗时文案及过程折叠。 */
  const [status, setStatus] = useState<'running' | 'completed' | 'failed' | 'interrupted'>(links || parameters.has('completed') ? 'completed' : 'running');
  /** 原有运行态入口接管连接，重试继续显示实际次数。 */
  const [connectionState, setConnectionState] = useState<SessionCreationStatus['state'] | null>(connecting ? (parameters.has('connection-failed') ? 'failed' : parameters.has('connection-retry') ? 'retrying' : 'creating') : null);
  /** 检查真实正文节点与资源打开回调，不连接原生宿主或模型。 */
  const contentRef = useRef<HTMLDivElement>(null);
  /** 保留手动检查和点击的结果，便于在页面核对资源身份。 */
  const [linkResult, setLinkResult] = useState('等待检查或点击链接');
  /** 批注沿用真实选区与编辑组件，草稿只保留在当前预览中。 */
  const [responseAnnotations, setResponseAnnotations] = useState<ConversationResponseAnnotation[]>([]);
  /** 预览主题不修改应用设置。 */
  const [dark, setDark] = useState(parameters.has('dark'));
  /** 通过内容列宽复现任务侧栏空间，不依赖浏览器窗口尺寸。 */
  const [narrow, setNarrow] = useState(parameters.has('narrow'));
  /** 同一份消息切换主会话和子智能体，直接对照共享展示。 */
  const [subagent, setSubagent] = useState(parameters.has('subagent'));
  /** 后台补入指令用于核验静态阅读位置，保持已有消息身份不变。 */
  const [followupCount, setFollowupCount] = useState(0);
  /** 运行中新增操作只改变当前阶段内容，不重置外层展开选择。 */
  const [extraOperation, setExtraOperation] = useState(false);
  /** 运行态只显示过程，结束后才加入最终答复。 */
  const active = status === 'running';
  /** 固定起止时间用于确认耗时始终为三分一秒。 */
  const startedAt = replyTransition ? replyStartedAt : '2026-09-09T05:48:00Z';
  /** 固定完成时间同时作为答复时间戳。 */
  const completedAt = replyTransition ? new Date(Date.parse(replyStartedAt) + 181_000).toISOString() : '2026-09-09T05:51:01Z';
  /** 第一项沿用历史资源投影的名称占位，第二项保留实时资源的真实网址。 */
  const resources: ConversationResource[] = [
    { id: 'preview-resource', displayName: '交互预览', url: '交互预览' },
    { id: 'website-resource', displayName: '网站', url: 'https://example.com/' },
  ].map((resource) => ({
    ...resource,
    kind: 'website',
    presentation: 'inline',
    projectId: 'qa',
    conversationId: 'qa-layout',
    turnId: 'qa-layout-turn',
    itemId: 'layout-3',
    domain: resource.displayName,
    local: false,
    createdAt: completedAt,
    updatedAt: completedAt,
  }));
  // 文件链接与两侧正文同排，检查前置文件图标是否影响文字基线。
  resources.unshift({
    id: 'document-resource',
    projectId: 'qa',
    conversationId: 'qa-layout',
    turnId: 'qa-layout-turn',
    itemId: 'layout-3',
    kind: 'file',
    presentation: 'inline',
    displayName: '分析文档',
    projectRelativePath: 'docs/分析文档.md',
    iconKind: 'markdown',
    createdAt: completedAt,
    updatedAt: completedAt,
  });
  /** 图片操作使用现有资源卡片验证折叠时不挂载重节点。 */
  const processImageResource: ConversationResource = {
    ...resources[0]!,
    id: 'process-image-resource',
    itemId: 'layout-process-image',
    displayName: '阶段截图.png',
    projectRelativePath: 'artifacts/阶段截图.png',
    iconKind: 'image',
  };
  /** 真实节点必须可点击，已知网址不匹配或没有受信资源的链接继续保持不可打开。 */
  function checkLinks(): void {
    /** 标题不含后缀时仍按真实路径审阅，图片与网页保留各自默认入口。 */
    const documentResource = resources[0]!;
    if (documentResource.kind !== 'file') throw new Error('文档场景缺少文件资源');
    for (const extension of ['md', 'MARKDOWN', 'mdx']) {
      if (defaultOpenTarget({ ...documentResource, iconKind: 'file', projectRelativePath: `docs/说明.${extension}` }) !== 'zeus_source') throw new Error(`Markdown 打开目标错误：${extension}`);
    }
    if (defaultOpenTarget({ ...documentResource, iconKind: 'image', projectRelativePath: 'image.png' }) !== 'zeus_source' || defaultOpenTarget(resources[1]!) !== 'zeus_browser') throw new Error('图片或网页未进入右侧面板');
    /** 只读取本场景正文，不将来源入口计入结果。 */
    const buttons = [...(contentRef.current?.querySelectorAll('.session-conversation-markdown .session-inline-resource') ?? [])].map((button) => button.textContent);
    if (buttons.join('|') !== '分析文档|交互预览|访问网站') throw new Error(`正文链接检查失败：${buttons.join('|')}`);
    setLinkResult('运行检查通过：历史链接和实时链接均可点击，未登记及同名不同网址的链接不可打开');
  }
  /** 手动检查真实批注入口在布局通知后仍可点击，选区取消后正常关闭。 */
  async function checkSelectionToolbar(): Promise<void> {
    /** 使用当前预览的真实正文，不创建替代组件。 */
    const paragraph = contentRef.current?.querySelector('.session-thread-item-assistant .session-markdown p');
    /** 浏览器原生选区驱动生产入口。 */
    const selection = window.getSelection();
    if (!paragraph || !selection) throw new Error('评论检查失败：正文尚未就绪');
    /** 等待选区事件与 React 提交完成，不改变生产帧调度。 */
    const settle = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    /** 选中首段，覆盖正反向选择结束后的真实松手坐标。 */
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    for (const backward of [false, true]) {
      selection.setBaseAndExtent(backward ? range.endContainer : range.startContainer, backward ? range.endOffset : range.startOffset, backward ? range.startContainer : range.endContainer, backward ? range.startOffset : range.endOffset);
      /** 多行选择使用松手一端的片段，不使用整个选区外框。 */
      const fragments = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
      const releaseRect = (backward ? fragments[0] : fragments.at(-1)) ?? range.getBoundingClientRect();
      /** 松手点放在文字行内，验证右侧与上方各保留 6px。 */
      const clientX = backward ? releaseRect.left + 1 : releaseRect.right - 1;
      const clientY = releaseRect.bottom - 2;
      paragraph.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX, clientY }));
      paragraph.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX, clientY }));
      await settle();
      window.dispatchEvent(new Event('resize'));
      paragraph.closest('.session-transcript')?.dispatchEvent(new Event('scroll'));
      await settle();
      /** 核对生产按钮与布局通知后的定位结果。 */
      const toolbar = document.querySelector<HTMLElement>('.session-selection-toolbar:popover-open[data-motion-state="open"]:not([inert])');
      if (!toolbar || toolbar.textContent !== '评论' || toolbar.offsetWidth > 100 || toolbar.offsetHeight < 24 || toolbar.offsetHeight > 34) throw new Error('评论入口文案或尺寸不符合预期');
      /** 右侧放不下时仅夹紧到会话边界，避免按钮溢出。 */
      const bounds = paragraph.closest('.session-transcript')?.getBoundingClientRect();
      const expectedLeft = Math.max(Math.max(0, bounds?.left ?? 0), Math.min(clientX + 6, Math.min(window.innerWidth, bounds?.right ?? window.innerWidth) - toolbar.offsetWidth));
      if (Math.abs(Number.parseFloat(toolbar.style.left) - expectedLeft) > 1 || toolbar.dataset.placement !== 'above' || Math.abs(Number.parseFloat(toolbar.style.top) - clientY + 6) > 1)
        throw new Error('评论入口未对齐鼠标松手位置的右上方');
    }
    selection.removeAllRanges();
    window.dispatchEvent(new Event('resize'));
    await settle();
    if (document.querySelector('.session-selection-toolbar[data-motion-state="open"]')) throw new Error('评论检查失败：取消选区后入口未关闭');
    setLinkResult('运行检查通过：正反向选择均定位到松手点右上方，布局通知保留入口，取消选区后关闭');
  }
  /** 正文与来源入口应传回同一个受信编号，目标由产品原有打开流程决定。 */
  function openResource(resource: ConversationResource, target: ConversationOpenTarget): void {
    if (!resources.some((candidate) => candidate.id === resource.id)) throw new Error('资源打开检查失败：编号未登记');
    if (resource.id === 'document-resource' && target !== 'zeus_source') throw new Error('Markdown 未进入会话审阅');
    setLinkResult(`打开回调：${resource.id} → ${target}`);
  }
  /** 手动运行生产布局检查，覆盖计时合并、缺失过程与缺失时间的展示边界。 */
  function checkLayout(): void {
    /** 不可读输入不能留下气泡，可读首条指令和每次追加的指令仍须保留。 */
    if (subagent && contentRef.current?.querySelectorAll('.session-thread-item-user').length !== 1 + followupCount) throw new Error('不可读指令未隐藏或可读指令丢失');
    /** 完成态仅保留一个耗时，时间未知或仍运行时不显示完成耗时。 */
    const durations = contentRef.current?.querySelectorAll('time.session-turn-duration') ?? [];
    /** 无过程的答复不能出现展开按钮。 */
    const controls = [...(contentRef.current?.querySelectorAll('.session-turn-process > .session-turn-process-control > button') ?? [])].filter((button) => !button.closest('.session-activity-group'));
    /** 最终正文明确显示后，整轮入口使用用时；逐段进展继续显示数量。 */
    const answer = contentRef.current?.querySelector('.session-thread-item-assistant[data-item-phase="final_answer"] .session-markdown');
    /** 空的流式占位不代表最终正文已经开始。 */
    const hasVisibleReply = Boolean(answer?.textContent?.trim());
    /** 全部入口都是纯数量时才没有轮次总耗时。 */
    const countOnlyControl = controls.length > 0 && controls.every((control) => /\d+\s*(?:项操作|operations?)/u.test(control.textContent?.trim() ?? ''));
    /** 长过程在两个基础阶段之外增加三十段进展。 */
    const phaseCount = 2 + (longProcess ? 30 : 0);
    /** 运行态与完成态共享过程入口；有最终正文后整轮归并为单个入口。 */
    const expectedControlCount = parameters.has('no-process') ? 0 : processGroups && !hasVisibleReply ? phaseCount : 1;
    /** 活动顶栏与终态摘要均复用真实计时；仅重连十秒后或无起止时间时隐藏。 */
    const reconnectingHeaderOnly = Boolean(contentRef.current?.querySelector('.session-turn-process[data-active="true"] > .session-turn-process-control > button[aria-disabled="true"]'));
    const expectedDurationCount = !parameters.has('no-time') && (active ? !connectionState && !reconnectingHeaderOnly : !parameters.has('no-end-time') && !countOnlyControl && (!parameters.has('no-process') || hasVisibleReply)) ? 1 : 0;
    if (durations.length !== expectedDurationCount || controls.length !== expectedControlCount) throw new Error('耗时或过程入口数量不正确');
    if (durations.length && !active && durations[0]?.getAttribute('datetime') !== 'PT181S') throw new Error('耗时未沿用真实轮次的起止时间');
    /** 有后续交付资源时，耗时仍应位于最终正文前面。 */
    if (durations[0] && answer && !(durations[0].compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING)) throw new Error('耗时入口没有放在最终正文之前');
    if (parameters.has('long-path')) {
      /** 路径须完整保留在气泡内，技能与员工标签仍能恢复。 */
      const message = contentRef.current?.querySelector('.session-user-message-content');
      /** 仅检查真实消息组件产出的标签，不模拟识别结果。 */
      const labels = [...(message?.querySelectorAll('.session-user-message-token') ?? [])].map((token) => token.textContent);
      if (!message?.textContent?.includes('782491bde91c.jsonl') || labels.join('|') !== '/review|@审查员' || message.scrollWidth > message.clientWidth + 1) throw new Error('长路径正文、标签识别或气泡宽度检查失败');
      /** 使用真实详情节点验证内部点击保留展开、外部点击收起，最后恢复原状态。 */
      const details = contentRef.current?.querySelector<HTMLDetailsElement>('.session-runtime-details');
      if (details) {
        /** 检查结束后不改变用户正在查看的展开状态。 */
        const wasOpen = details.open;
        try {
          details.open = true;
          details.querySelector('.session-runtime-copy-button')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          if (!details.open) throw new Error('详情内部点击误触发收起');
          details.parentElement?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          if (details.open) throw new Error('详情外部点击未收起');
        } finally {
          details.open = wasOpen;
        }
      }
    }
    setLinkResult('运行检查通过：耗时只显示一次，过程入口与轮次状态一致');
  }
  /** 逐层点击现有数量入口，核对摘要、操作列表与命令详情的默认折叠。 */
  async function checkProcessContent(): Promise<void> {
    /** 后台页会限制定时器；消息队列等待 React 提交，不依赖可见帧或计时器。 */
    const settle = () =>
      new Promise<void>((resolve) => {
        /** 每次等待独立关闭两个端口，不给验收页留下后台资源。 */
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          channel.port2.close();
          resolve();
        };
        channel.port2.postMessage(null);
      });
    /** 后台 React 提交可能晚于定时器；以真实状态为准，超时保留失败结果。 */
    const waitForState = async (ready: () => boolean): Promise<void> => {
      /** 单个状态最多等待三秒，避免验收入口无限挂起。 */
      const deadline = performance.now() + 3000;
      while (!ready() && performance.now() < deadline) await settle();
      if (!ready()) throw new Error('等待折叠状态提交超时');
    };
    /** 所有断言读取同一次提交后的真实内容根节点。 */
    const content = contentRef.current;
    if (!content) throw new Error('过程检查缺少会话内容');
    /** 每段真实操作数量同时生成外层总数与展开后的分组数据。 */
    const expectedCounts = [1, extraOperation ? 3 : 2, ...(longProcess ? Array.from({ length: 30 }, () => 3) : [])];
    /** 每段数量文案不随开合动作改变。 */
    const expectedLabels = expectedCounts.map((count) => (parameters.has('en') ? `${count} ${count === 1 ? 'operation' : 'operations'}` : `${count} 项操作`));
    if ((active && !replyText) || parameters.has('no-answer')) {
      const readsBeforeOpen = processReadCount.current;
      /** 逐段进展已有数量入口，里面不能再套同一段数量。 */
      const phaseControls = [...content.querySelectorAll<HTMLButtonElement>('.session-turn-process-control > button')].filter((control) => !control.closest('.session-activity-group'));
      if (
        phaseControls.length !== expectedLabels.length ||
        phaseControls.some((control, index) => {
          const activePhase = control.closest('.session-turn-process')?.getAttribute('data-active') === 'true';
          const text = control.textContent?.trim() ?? '';
          if (activePhase && control.getAttribute('aria-disabled') === 'true') return !text;
          if (!active && index === phaseControls.length - 1) return !control.querySelector('time.session-turn-duration') && text !== (parameters.has('en') ? 'View process' : '查看处理过程');
          return activePhase ? !text.endsWith(expectedLabels[index]!) : text !== expectedLabels[index];
        })
      )
        throw new Error('逐段过程未显示真实数量入口');
      for (const control of phaseControls) if (control.getAttribute('aria-expanded') === 'true') control.click();
      await settle();
      content.querySelectorAll('[data-animate-height]').forEach((node) => node.getAnimations().forEach((animation) => animation.finish()));
      await waitForState(() => !content.querySelector('.session-activity-group'));
      /** 非活动前置阶段收起后零挂载；活动末尾阶段保留最多五条活体预览且不展开详情。 */
      const inactivePhases = [...content.querySelectorAll<HTMLElement>('.session-turn-process:not([data-active])')];
      if (inactivePhases.some((phase) => phase.querySelector('.session-activity-item-title, .session-activity-live, .session-activity-images, .session-activity-item-detail-body'))) throw new Error('非活动阶段收起操作后仍挂载命令或图片');
      const activePhase = content.querySelector<HTMLElement>('.session-turn-process[data-active="true"]');
      const activeHeaderOnly = activePhase?.querySelector('.session-turn-process-control > button')?.getAttribute('aria-disabled') === 'true';
      if (activePhase && !activeHeaderOnly) {
        const liveRows = activePhase.querySelectorAll('.session-live-stream-shell .session-live-ops-list > li');
        if (liveRows.length === 0 || liveRows.length > 5 || activePhase.querySelector('.session-activity-item-detail-body')) throw new Error('活动末尾阶段收起态活体行数超限或自动展开了详情');
      } else if (activePhase?.querySelector('.session-live-stream-shell, .session-turn-process-body')) {
        throw new Error('仅顶栏态仍残留活体流或过程明细');
      }
      /** 操作开合不能改变既有会话行的位置与身份。 */
      const phaseStructure = [...content.querySelectorAll<HTMLElement>('[data-transcript-row-key]')].map((node) => node.dataset.transcriptRowKey).join('|');
      for (const control of phaseControls) {
        if (control.getAttribute('aria-disabled') === 'true') continue;
        /** 直接点击该段入口必须得到列表，不能再要求点击一次相同数量。 */
        const phase = control.closest('.session-turn-process')!;
        const isActivePhase = phase.dataset.active === 'true';
        control.click();
        await waitForState(() => Boolean(phase.querySelector('.session-activity-group .session-activity-item-title, .session-activity-group .session-activity-live')));
        if (isActivePhase && phase.querySelector('.session-live-stream-shell')) throw new Error('活动阶段展开全量时未卸载活体过程流');
        if (phase.querySelector('.session-activity-group .session-turn-process-control, .session-activity-item-detail-body')) throw new Error('逐段入口重复嵌套或自动打开了命令输出');
        control.click();
        await settle();
        phase
          .querySelector('[data-animate-height]')
          ?.getAnimations()
          .forEach((animation) => animation.finish());
        await waitForState(() => !phase.querySelector('.session-activity-group'));
      }
      if ([...content.querySelectorAll<HTMLElement>('[data-transcript-row-key]')].map((node) => node.dataset.transcriptRowKey).join('|') !== phaseStructure) throw new Error('逐段开合改变了消息位置或顺序');
      if (processPaging && processReadCount.current !== readsBeforeOpen) throw new Error('逐段展开触发了已读过程补页');
      setLinkResult('运行检查通过：非活动阶段零挂载、活动末尾阶段最多保留五条活体行，重复展开保持消息顺序、分组身份和数量，未隐式补页');
      return;
    }
    /** 外层关闭时，命令标题、输出和图片资源都不能进入 DOM。 */
    const outerControl = content.querySelector<HTMLButtonElement>('.session-turn-process[data-label-kind="process"] > .session-turn-process-control > button');
    if (!outerControl) throw new Error('过程检查缺少外层处理过程入口');
    /** 用时来自实际轮次；时间缺失时保留过程入口，不以内部操作数量替代。 */
    const checkOuterLabel = (): void => {
      /** 正文可见但仍运行的轮次继续使用当前真实时间。 */
      const duration = outerControl.querySelector('time.session-turn-duration');
      if (parameters.has('no-time') || (!active && parameters.has('no-end-time'))) {
        /** 没有有效耗时才显示原有查看或收起文案。 */
        const expanded = outerControl.getAttribute('aria-expanded') === 'true';
        /** 缺时场景仍通过同一个箭头控制真实过程。 */
        const fallback = parameters.has('en') ? (expanded ? 'Hide process' : 'View process') : expanded ? '收起处理过程' : '查看处理过程';
        if (duration || outerControl.textContent?.trim() !== fallback) throw new Error('缺少耗时时显示了虚构时间或操作总数');
        return;
      }
      /** 完成、失败和中断保留各自状态文案，不把错误表现为正常完成。 */
      const prefix = parameters.has('en') ? (status === 'failed' ? 'Failed after ' : status === 'interrupted' ? 'Interrupted after ' : 'Took ') : status === 'failed' ? '处理失败（' : status === 'interrupted' ? '处理已中断（' : '用时 ';
      if (!duration?.textContent?.startsWith(prefix) || outerControl.textContent?.trim() !== duration.textContent.trim()) throw new Error('整轮入口未独立显示实际用时与轮次状态');
      if (!active && duration.getAttribute('datetime') !== 'PT181S') throw new Error('整轮用时没有保留真实起止时间');
    };
    checkOuterLabel();
    /** 首次检查覆盖外层折叠时的延迟挂载，重复检查沿用用户当前展开状态。 */
    const outerInitiallyClosed = outerControl.getAttribute('aria-expanded') !== 'true';
    if (outerInitiallyClosed) {
      if (content.querySelector('.session-activity-item-title, .session-activity-live, .session-activity-images')) throw new Error('外层折叠时提前挂载了操作详情');
      outerControl.click();
      await settle();
      /** 手动检查同时核对真实高度动画：长内容不能在一帧内全部展开。 */
      const disclosure = outerControl.closest('.session-turn-process')?.querySelector<HTMLElement>('[data-animate-height]');
      /** 后台页面不依赖逐帧回调，通过原生动画时间点验证中间展开状态。 */
      const animation = disclosure?.getAnimations()[0];
      if (disclosure && animation) {
        /** 先锁定终点，再检查中途确实只显露部分内容，最后恢复正常展开状态。 */
        const frames = animation.effect?.getKeyframes() ?? [];
        /** 高度终点必须等于完整自然内容，不能在结束帧跳到另一高度。 */
        const targetHeight = Number.parseFloat(String(frames.at(-1)?.blockSize));
        animation.pause();
        animation.currentTime = 70;
        /** 实际中间高度应介于零和目标高度之间。 */
        const middleHeight = disclosure.getBoundingClientRect().height;
        animation.finish();
        if (!(targetHeight > 0 && middleHeight > 0 && middleHeight < targetHeight && Math.abs(disclosure.getBoundingClientRect().height - targetHeight) < 1)) throw new Error('处理过程高度过渡不连续');
        await settle();
      }
    }
    if (delayedProcess && !processPageFinished) {
      /** 请求完成后仍须由同一个外壳衔接高度，不能直接跳到完整正文。 */
      const disclosure = outerControl.closest('.session-turn-process')?.querySelector<HTMLElement>('[data-animate-height]');
      await waitForState(() => content.querySelectorAll('.session-activity-group').length === expectedCounts.length && Boolean(disclosure?.getAnimations().length));
      /** 比较延迟到达后动画的终点和实际布局，排除一屏终点造成的尾帧跳变。 */
      const animation = disclosure!.getAnimations()[0]!;
      /** 原生动画关键帧记录实际接续高度。 */
      const frames = animation.effect!.getKeyframes();
      /** 请求结果包含三十段正文，终点应大于最初已读部分。 */
      const targetHeight = Number.parseFloat(String(frames.at(-1)?.blockSize));
      if (!(targetHeight > Number.parseFloat(String(frames[0]?.blockSize)))) throw new Error('异步内容未接续展开动画');
      animation.finish();
      if (Math.abs(disclosure!.getBoundingClientRect().height - targetHeight) >= 1) throw new Error('异步展开结束时高度跳变');
      await settle();
    }
    /** 每段摘要只保留一个固定数量入口，不提前展示命令标题。 */
    const nestedControls = [...content.querySelectorAll<HTMLButtonElement>('.session-activity-group .session-turn-process-control > button')];
    if (nestedControls.length !== expectedCounts.length || nestedControls.some((control, index) => control.textContent?.trim() !== expectedLabels[index])) throw new Error('阶段操作入口未显示固定的真实数量');
    /** 阶段数量沿真实操作投影，不能把整轮数量套到各段。 */
    const groups = [...content.querySelectorAll<HTMLElement>('.session-activity-group')];
    if (groups.length !== expectedCounts.length || groups.some((group, index) => Number(group.dataset.itemCount) !== expectedCounts[index])) throw new Error('阶段操作没有按真实数量直接展示');
    /** 数量入口之外不再重复添加静态计数。 */
    if (content.querySelector('.session-activity-group-count')) throw new Error('处理过程内部仍重复显示操作数量');
    checkOuterLabel();
    /** 已读范围无须重读；可见的缺页边界自动补齐且没有手动分页入口。 */
    if (processPaging && !longProcess) {
      await waitForState(() => processReadCount.current === 1 && !content.querySelector('[data-process-page]'));
      if (content.querySelector('.session-turn-process-body .session-v2-page-action')) throw new Error('处理过程仍包含额外分页按钮');
    }
    /** 首次打开外层只显示摘要和数量，命令列表、图片与输出都保持折叠。 */
    if (
      outerInitiallyClosed &&
      (nestedControls.some((control) => control.getAttribute('aria-expanded') !== 'false') || content.querySelector('.session-activity-item-title, .session-activity-live, .session-activity-images, .session-activity-item-detail-body'))
    )
      throw new Error('打开处理过程自动展开了操作列表');
    /** 记录消息身份及顺序，折叠卸载后重新挂载仍必须得到同一结构。 */
    const structure = () => [...content.querySelectorAll<HTMLElement>('.session-turn-process [data-navigation-row-key]')].map((node) => node.dataset.navigationRowKey).join('|');
    /** 此时的结构已经完成操作、思考和资源投影。 */
    const beforeStructure = structure();
    /** 后台页可能暂停动画时间线；显式结束退出动画，只核对真实卸载与重建结果。 */
    const readsBeforeToggle = processReadCount.current;
    outerControl.click();
    await waitForState(() => outerControl.getAttribute('aria-expanded') === 'false');
    content
      .querySelector('[data-animate-height]')
      ?.getAnimations()
      .forEach((animation) => animation.finish());
    await waitForState(() => !content.querySelector('.session-activity-group'));
    outerControl.click();
    await waitForState(() => outerControl.getAttribute('aria-expanded') === 'true' && Boolean(content.querySelector('.session-activity-group')));
    if (structure() !== beforeStructure) throw new Error('重复展开改变了消息顺序、分组身份或操作数');
    checkOuterLabel();
    /** 重新打开过程后，操作列表继续默认收起；检查入口不代替用户展开。 */
    if (content.querySelector('.session-activity-group button[aria-expanded="true"], .session-activity-item-title, .session-activity-live, .session-activity-images, .session-activity-item-detail-body'))
      throw new Error('重新打开处理过程自动展开了操作列表');
    if (processPaging && processReadCount.current !== readsBeforeToggle) throw new Error('重复展开触发了已读过程补页');
    setLinkResult('运行检查通过：操作列表默认收起，重复展开保持消息顺序、分组身份和数量，已读范围没有重复请求');
  }
  /** 合成数据仅经过真实渲染链，不连接或调用模型。 */
  const items: NativeSessionItemBuffer[] = [
    {
      type: 'userMessage',
      phase: 'user',
      text: parameters.has('long-path')
        ? '这个会话走的是 Pi：\n/Users/david/.zeus/providers/pi/sessions/2026-09-14T02-59-37-786Z_zeus_e08878f3-7135-491a-81d3-782491bde91c.jsonl\n请用 /review 和 @审查员 检查。'
        : '请检查浏览器中的会话布局。\n保留主智能体下发的完整指令。',
      payload: subagent ? { subagentInput: { sender: '/root', fromParent: true, contentState: 'available' } } : {},
      status: 'completed',
    },
    ...(parameters.has('no-process')
      ? []
      : processGroups
        ? [
            { type: 'agentMessage', phase: 'prework', stageId: 'inspect', text: '先核对现有投影与分组边界。', payload: { role: 'commentary' }, status: 'completed' },
            {
              type: compactOperation ? 'contextCompaction' : activityFile ? 'fileChange' : 'commandExecution',
              phase: 'prework',
              stageId: 'inspect',
              text: '',
              ...(activityFile ? { resources: [resources[0]!] } : {}),
              payload: activityFile
                ? { path: 'docs/分析文档.md' }
                : compactOperation
                  ? {}
                  : deferredCommand && !commandDetailLoaded
                    ? { v2ContentKind: 'process_detail', processKind: 'command', v2ContentHandle: 'qa-deferred-command', v2ContentTruncated: true }
                    : {
                        command:
                          activityAction === 'read'
                            ? ['cat', 'apps/desktop/src/renderer/session/SessionActivity.tsx']
                            : activityAction === 'listFiles'
                              ? ['ls', 'apps/desktop/src/renderer/session']
                              : ['rg', '-n', 'SessionTurnProcessDisclosure', 'apps/desktop/src'],
                        ...(activityAction === 'read' || activityAction === 'listFiles'
                          ? { commandActions: [{ type: activityAction, path: activityAction === 'read' ? 'apps/desktop/src/renderer/session/SessionActivity.tsx' : 'apps/desktop/src/renderer/session' }] }
                          : {}),
                        cwd: '/Users/david/hypha/zeus',
                        aggregatedOutput: outputPaging ? fullOutput.slice(0, 300) : fullOutput,
                        ...(deferredCommand ? { v2ContentKind: 'process_detail', processKind: 'command', v2ContentHandle: 'qa-deferred-command', v2ContentTruncated: false, v2ContentCompleteHandle: 'qa-deferred-command' } : {}),
                        ...(outputPaging ? { toolResult: { handle: 'qa-command-output', projection: fullOutput.slice(0, 300), projectionTruncated: true } } : {}),
                      },
              status: 'completed',
            },
            { type: 'agentMessage', phase: 'prework', stageId: 'verify', text: '再验证失败、图片和长命令。', payload: { role: 'commentary' }, status: 'completed' },
            {
              type: 'commandExecution',
              phase: 'prework',
              stageId: 'verify',
              text: '',
              payload: {
                command: ['pnpm', 'exec', 'playwright', 'test', '--project=chromium', '--grep', '处理过程分层折叠在窄窗口和英文环境保持可读'],
                cwd: '/Users/david/hypha/zeus',
                aggregatedOutput: '浏览器检查失败：示例失败操作',
                exitCode: 1,
              },
              status: 'failed',
            },
            { type: 'imageView', phase: 'prework', stageId: 'verify', text: '', payload: { path: 'artifacts/阶段截图.png' }, resources: [processImageResource], status: 'completed' },
            ...(extraOperation ? [{ type: 'webSearch', phase: 'prework', stageId: 'verify', text: '', payload: { query: 'Zeus 处理过程折叠' }, status: active ? 'in_progress' : 'completed' }] : []),
            ...(longProcess && (!delayedProcess || processPageFinished)
              ? Array.from({ length: 30 }, (_, index) => [
                  {
                    type: 'agentMessage',
                    phase: 'prework',
                    stageId: `long-${index}`,
                    text: `第 ${index + 1} 阶段：检查处理过程展开与静态阅读位置。\n\n${'核对阶段摘要、操作记录与正文的展示顺序，确认长内容展开后可以从开头连续阅读。\n\n'.repeat(3)}`,
                    payload: { role: 'commentary' },
                    status: 'completed',
                  },
                  { type: 'reasoning', phase: 'prework', stageId: `long-${index}`, text: '核对阶段摘要、操作记录与正文的展示顺序，确认长内容展开后可以从开头连续阅读。\n\n'.repeat(6), payload: {}, status: 'completed' },
                  ...Array.from({ length: 3 }, (_, operation) => ({
                    type: 'commandExecution',
                    phase: 'prework',
                    stageId: `long-${index}`,
                    text: '',
                    payload: { command: ['rg', '-n', `阶段-${index + 1}-操作-${operation + 1}`, 'apps/desktop/src'], cwd: '/Users/david/hypha/zeus', aggregatedOutput: '阶段检查通过' },
                    status: 'completed',
                  })),
                ]).flat()
              : []),
          ]
        : [
            { type: 'commandExecution', phase: 'prework', text: '', payload: { command: ['pnpm', 'build'] }, status: 'completed' },
            { type: 'reasoning', phase: 'prework', text: 'Inspecting browser snapshot', payload: {}, status: active ? 'in_progress' : 'completed' },
          ]),
    ...(subagent ? [{ type: 'userMessage', phase: 'user', text: '', payload: { subagentInput: { sender: '/root', fromParent: true, contentState: 'unavailable' } }, status: 'completed' }] : []),
    ...((!active || replyTransition) && !parameters.has('no-answer')
      ? [
          {
            type: 'agentMessage',
            phase: 'final_answer',
            text:
              active && replyTransition
                ? replyText
                : links
                  ? '边界已补充到[分析文档](docs/分析文档.md)。\n\n[交互预览](http://127.0.0.1:4529/qa/session-styles.html?model-select) · [访问网站](https://example.com)\n\n[未登记链接](https://unregistered.example/) · [网站](https://different.example/)'
                  : '已检查会话布局，正文前显示真实用时；展开处理过程后，各段操作仍按需查看。',
            payload: {},
            status: active ? 'in_progress' : 'completed',
          },
        ]
      : []),
    ...(!active && parameters.has('deliverable') ? [{ type: 'fileChange', phase: 'prework', text: '', payload: {}, status: 'completed' }] : []),
    // 评论样例只使用本地预览数据，由生产消息组件展示引用和用户输入。
    ...(parameters.has('response-comments')
      ? [
          {
            type: 'userMessage',
            phase: 'user',
            text: '回答评论',
            payload: {
              conversationContext: {
                responseAnnotations: [
                  {
                    id: 'qa-sent-response-comment',
                    anchor: { itemId: 'qa-response', startOffset: 0, endOffset: 28, selectedText: '已检查会话布局，正文前显示真实用时；展开处理过程后，各段操作仍按需查看。' },
                    note: '请保留处理过程的展开状态。\n窄窗口下也要能看清引用和我的评论。',
                  },
                ],
                codeComments: [],
              },
            },
            status: 'completed',
          },
        ]
      : []),
    ...Array.from({ length: followupCount }, (_, index) => ({
      type: 'userMessage',
      phase: 'user',
      text: `后续指令 ${index + 1}：继续检查消息展示。`,
      payload: { subagentInput: { sender: '/root', fromParent: true, contentState: 'available' } },
      status: 'completed',
    })),
  ].map((item, index) => {
    /** 场景显式资源优先，避免通用交付资源覆盖图片操作。 */
    const itemResources =
      'resources' in item && Array.isArray(item.resources)
        ? item.resources
        : item.type === 'imageView'
          ? [processImageResource]
          : item.type === 'fileChange'
            ? [{ ...resources[1]!, delivery: 'assistant' as const }]
            : links && item.phase === 'final_answer'
              ? resources
              : [];
    return {
      ...item,
      key: `layout-${index}`,
      itemId: `layout-${index}`,
      conversationId: 'qa-layout',
      threadId: 'qa-layout',
      turnId: 'qa-layout-turn',
      resources: itemResources,
      updatedAt: completedAt,
    };
  });
  /** 计时与终态均使用生产会话结构，覆盖无答复和缺少计时信息的轮次。 */
  const state: NativeSessionState = {
    ...createInitialSessionState(),
    conversationId: 'qa-layout',
    contextDraft: { responseAnnotations, codeComments: [] },
    activeTurnId: active ? 'qa-layout-turn' : null,
    startedTurnId: active ? 'qa-layout-turn' : null,
    transportState: 'ready',
    conversationState: active ? 'active_prework' : 'idle',
    items: Object.fromEntries(items.map((item) => [item.key, item])),
    itemOrder: items.map((item) => item.key),
    /** 手动输出与真实实时消息使用相同的动效资格，空正文仍等待首段文字。 */
    transcriptLiveItemKeys: replyTransition ? items.filter((item) => item.type === 'agentMessage').map((item) => item.key) : [],
    turnsByProviderId: {
      'qa-layout-turn': {
        id: 'qa-layout-turn',
        providerTurnId: 'qa-layout-turn',
        submissionId: null,
        status,
        startedAt: parameters.has('no-time') ? null : startedAt,
        completedAt: active || parameters.has('no-end-time') ? null : completedAt,
        createdAt: startedAt,
        updatedAt: completedAt,
      },
    },
    terminalTurnIds: active ? {} : { 'qa-layout-turn': status },
  };
  if (providerConnecting) {
    /** 使用生产轮次错误结构，不从预览文案推断停止状态。 */
    const turn = state.turnsByProviderId['qa-layout-turn']!;
    turn.status = providerConnectionFailed ? 'failed' : 'running';
    turn.error = providerConnectionFailed ? { category: 'network', code: 'ZEUS_SESSION_CONNECTION_RETRIES_EXHAUSTED', message: '连接重试五次均失败，会话已停止。请检查网络后重试。', providerStatus: 'failed', additionalDetails: [] } : null;
    state.providerReconnectAttempt = providerConnectionFailed ? 0 : providerRetryAttempt;
    state.providerReconnectAttempts = 5;
    state.providerReconnectTurnId = providerConnectionFailed ? null : 'qa-layout-turn';
    state.activeTurnId = providerConnectionFailed ? null : 'qa-layout-turn';
    state.startedTurnId = providerConnectionFailed ? null : 'qa-layout-turn';
    state.conversationState = providerConnectionFailed ? 'turn_failed' : 'active_prework';
    state.terminalTurnIds = providerConnectionFailed ? { 'qa-layout-turn': 'failed' } : {};
    state.snapshot = { id: state.conversationId, turns: [turn] } as NativeSessionState['snapshot'];
  }
  /** 本场景只提供分页元数据；消息仍由上方生产时间线状态承载。 */
  if (processPaging)
    state.snapshot = {
      id: state.conversationId,
      turns: Object.values(state.turnsByProviderId),
      items: [],
      v2Paging: {
        history: { nextCursor: null, hasMore: false, loading: false, error: null, loadedThroughSequence: 0, oldestLoadedSequence: null },
        historyByTurn: {},
        processByTurn: {
          'qa-layout-turn': {
            direction: parameters.has('process-forward') ? 'forward' : 'tail',
            loaded: !delayedProcess || processPageFinished,
            loading: processPageLoading,
            hasMore: !processPageFinished,
            nextCursor: processPageFinished ? null : 'qa-next',
            error: processPageError,
          },
        },
        resources: { nextCursor: null, hasMore: false, loading: false, loaded: true, error: null, items: [] },
        changeSetsByTurn: {},
      } satisfies NonNullable<NonNullable<NativeSessionState['snapshot']>['v2Paging']>,
    } as NativeSessionState['snapshot'];
  if (parameters.has('workspace')) return <ResourceWorkspaceQa state={state} resources={resources} />;
  return (
    <main className={`macos-ai-app zeus-shell session-codex-parity-v1 qa-error-layout theme-${dark ? 'dark' : 'light'}`} data-theme={dark ? 'dark' : 'light'}>
      <header className="qa-error-layout-heading">
        <div>
          <h1>会话消息布局</h1>
          <p>生产时间线组件 · 预览数据</p>
        </div>
        <nav aria-label="消息布局场景">
          {(['running', 'completed', 'failed', 'interrupted'] as const).map((value, index) => (
            <Button
              key={value}
              aria-pressed={status === value}
              onClick={() => {
                setConnectionState(null);
                setStatus(value);
              }}
            >
              {['进行中', '已完成', '失败', '中断'][index]}
            </Button>
          ))}
          <Button aria-pressed={dark} onClick={() => setDark(!dark)}>
            深色
          </Button>
          <Button aria-pressed={narrow} onClick={() => setNarrow(!narrow)}>
            窄分栏
          </Button>
          <Button aria-pressed={subagent} onClick={() => setSubagent(!subagent)}>
            子智能体
          </Button>
          <Button onClick={checkLayout}>检查耗时入口</Button>
          {providerConnecting ? <Button onClick={() => (providerRetryAttempt < 5 ? setProviderRetryAttempt(providerRetryAttempt + 1) : setProviderConnectionFailed(true))}>下一次连接失败</Button> : null}
          {processGroups ? <Button onClick={() => void checkProcessContent().catch((error: unknown) => setLinkResult(String(error)))}>检查过程内容</Button> : null}
          {processGroups ? <Button onClick={() => setExtraOperation((value) => !value)}>{extraOperation ? '移除运行操作' : '新增运行操作'}</Button> : null}
          {replyTransition ? <Button onClick={() => setReplyText((text) => (text ? `${text}\n\n正文继续输出，过程入口保持原状态。` : '最终正文已经开始输出，轮次仍在运行。'))}>{replyText ? '继续输出正文' : '开始输出正文'}</Button> : null}
          {subagent ? <Button onClick={() => setFollowupCount(followupCount + 1)}>补充指令</Button> : null}
          {links ? <Button onClick={checkLinks}>检查链接</Button> : null}
          {links ? <Button onClick={() => void checkSelectionToolbar().catch((error: unknown) => setLinkResult(String(error)))}>检查评论入口</Button> : null}
        </nav>
      </header>
      <div ref={contentRef} style={{ maxWidth: narrow ? 360 : 1000, margin: 'auto', ...(directTranscript ? { blockSize: 'min(600px, calc(100vh - 240px))', display: 'flex', flexDirection: 'column' as const } : {}) }}>
        {directTranscript ? (
          <ConversationTranscript
            state={state}
            language={parameters.has('en') ? 'en-US' : 'zh-CN'}
            transcriptHydrated
            onRetryFailedTurn={
              providerConnecting
                ? async () => {
                    setProviderRetryAttempt(1);
                    setProviderConnectionFailed(false);
                  }
                : undefined
            }
            creationStatus={
              connectionState
                ? {
                    state: connectionState,
                    message: parameters.has('en') ? 'Connecting' : '正在连接',
                    retryAttempt: 2,
                    maxRetries: 5,
                    error: connectionState === 'failed' ? '连接示例失败' : null,
                    onRetry: () => setConnectionState('retrying'),
                  }
                : undefined
            }
            onLoadTurnProcess={
              processPaging
                ? async () => {
                    processReadCount.current += 1;
                    if (delayedProcess) {
                      setProcessPageLoading(true);
                      await new Promise<void>((resolve) => setTimeout(resolve, 600));
                      setProcessPageLoading(false);
                    }
                    if (parameters.has('process-error') && processReadCount.current === 1) {
                      setProcessPageError('过程分页示例失败');
                      throw new Error('过程分页示例失败');
                    }
                    setProcessPageError(null);
                    setProcessPageFinished(true);
                    setLinkResult(`边界自动补页 ${processReadCount.current} 次，原消息保持显示`);
                  }
                : undefined
            }
            onLoadV2ToolResult={
              outputPaging
                ? async (_handle, offset = 0) => {
                    outputReadCount.current += 1;
                    if (parameters.has('output-error') && outputReadCount.current === 1) throw new Error('输出分页示例失败');
                    /** 每次只返回一个真实大小的字符页，最后一页结束读取。 */
                    const end = Math.min(fullOutput.length, offset + 16_384);
                    setLinkResult(`输出补页 ${outputReadCount.current} 次，读取范围 ${offset} 至 ${end}`);
                    return { text: fullOutput.slice(offset, end), offset, nextOffset: end < fullOutput.length ? end : null, totalCharacters: fullOutput.length, sha256: 'qa-immutable-output' };
                  }
                : undefined
            }
            onLoadV2Content={
              deferredCommand
                ? async () => {
                    commandDetailReadCount.current += 1;
                    setCommandDetailLoaded(true);
                    setLinkResult(`完整命令读取 ${commandDetailReadCount.current} 次，原命令身份和展开状态保持不变`);
                  }
                : undefined
            }
            onOpenResource={openResource}
            onAddResponseAnnotation={(anchor) => {
              /** 同一编号贯穿标记、编辑、保存和删除。 */
              const id = crypto.randomUUID();
              setResponseAnnotations((current) => [...current, { id, anchor }]);
              return id;
            }}
            onUpdateResponseAnnotation={(id, note) => setResponseAnnotations((current) => current.map((annotation) => (annotation.id === id ? { ...annotation, note } : annotation)))}
            onRemoveResponseAnnotation={(id) => setResponseAnnotations((current) => current.filter((annotation) => annotation.id !== id))}
          />
        ) : (
          <ThreadLayoutQa state={state} subagent={subagent} language={parameters.has('en') ? 'en-US' : 'zh-CN'} narrow={narrow} onNarrowChange={setNarrow} onClose={() => setSubagent(false)} />
        )}
      </div>
      <div className="qa-error-layout-note">
        <p role="status">{linkResult}</p>
        {links ? (
          <>
            <span>来源：</span>
            <ConversationInlineResource resource={resources[1]!} label="交互预览" language="zh-CN" onOpenResource={openResource} />
            <ConversationResourceCards resources={[{ ...resources[0]!, presentation: 'card' }]} language="zh-CN" onOpenResource={openResource} />
          </>
        ) : null}
      </div>
    </main>
  );
}

/** 使用真实会话工作面检查资源去向，仅在文件读取和原生打开边界提供演示数据。 */
function ResourceWorkspaceQa(props: { state: NativeSessionState; resources: ConversationResource[] }) {
  /** 边缘场景仍使用真实工作面、输入框和计划右栏。 */
  const parameters = new URLSearchParams(window.location.search);
  /** 既有资源验收保持原样，边缘场景按参数追加计划。 */
  const edges = parameters.has('edges');
  /** 本页主题和宽度不修改应用设置。 */
  const [dark, setDark] = useState(parameters.has('dark'));
  /** 窄容器复现右侧工作面占用空间。 */
  const [narrow, setNarrow] = useState(parameters.has('narrow'));
  /** 只测量当前验收工作面的真实节点。 */
  const surface = useRef<HTMLElement>(null);
  /** 记录显式资源动作；通用文件直接由工作面调用预览读取。 */
  const [opened, setOpened] = useState('等待打开资源');
  /** 行评论保留在演示会话中，验证源码审阅能力。 */
  const [comments, setComments] = useState<ConversationCodeComment[]>([]);
  /** 计划沿用同一轮消息身份，正文覆盖长文本、链接和代码控件。 */
  const plan: NativeSessionItemBuffer = {
    ...props.state.items[props.state.itemOrder[0]!]!,
    key: 'qa-edge-plan',
    itemId: 'qa-edge-plan',
    type: 'plan',
    phase: 'final_answer',
    text: '# 会话边缘对齐与计划预览\n\n## 修改方案\n\n回复正文左侧、用户气泡右侧和计划卡片两侧与底部输入框外边框对齐。\n\n- 普通消息和已提交答题卡合计两次互动后显示刻度。\n- 标题、正文、空白处均打开右侧计划。\n\n[文档链接](#qa-plan-link)\n\n```text\n计划中的代码复制按钮保留独立操作。\n```\n\n## 验收\n\n检查宽窗口、窄分栏、浅色、深色，以及右栏开关后的边界。',
    payload: { formalPlan: true },
    resources: [],
  };
  /** 页面内保留可重复检查，不依赖外部脚本或模拟布局。 */
  function checkEdges(): void {
    /** 输入框可见外边框是唯一测量基准。 */
    const composer = surface.current?.querySelector('.session-composer-input-frame')?.getBoundingClientRect();
    /** 右栏打开后主时间线以计划入口代替完整卡片。 */
    const card = surface.current?.querySelector('.session-plan-summary, .session-plan-entry')?.getBoundingClientRect();
    /** 普通用户气泡不包含结构化答题卡。 */
    const users = [...(surface.current?.querySelectorAll('.session-thread-item-user:not([data-question-answer])') ?? [])];
    /** 正文与处理中摘要均需要保持左缘。 */
    const replies = [...(surface.current?.querySelectorAll('.session-thread-item-assistant > .session-markdown, .session-thread-item-commentary > .session-markdown, .session-transcript-thinking, .session-turn-process-control') ?? [])];
    if (!composer || !card || !users.length || !replies.length) throw new Error('边缘检查缺少真实输入框、计划或消息');
    /** 窄分栏沿用全宽审阅；隐藏在右栏背后的会话不作为可见边界测量。 */
    const conversationVisible = getComputedStyle(users[0]!).visibility !== 'hidden';
    /** 保留有方向的差值，便于识别额外内缩。 */
    const delta = conversationVisible
      ? {
          replyLeft: replies.map((node) => node.getBoundingClientRect().left - composer.left),
          userRight: users.map((node) => node.getBoundingClientRect().right - composer.right),
          planLeft: card.left - composer.left,
          planRight: card.right - composer.right,
        }
      : null;
    /** 每个滚动容器分别检查，不能用外壳裁剪掩盖横向溢出。 */
    const overflow = [...(surface.current?.querySelectorAll('.session-conversation-pane, .session-transcript, .session-transcript-window, .session-plan-summary, .session-plan-workspace') ?? [])].some(
      (node) => getComputedStyle(node).visibility !== 'hidden' && node.scrollWidth > node.clientWidth + 1,
    );
    /** 已打开的右栏必须实际可见，不能把零宽占位当成预览成功。 */
    const preview = surface.current?.querySelector('.session-plan-workspace');
    /** 同时记录真实右栏宽度，便于区分展开过渡和最终布局。 */
    const previewWidth = preview?.getBoundingClientRect().width ?? 0;
    /** 一像素容差只允许浏览器亚像素取整。 */
    const passed = !overflow && (!preview || previewWidth > 1) && (delta ? [...delta.replyLeft, ...delta.userRight, delta.planLeft, delta.planRight].every((value) => Math.abs(value) <= 1) : Boolean(preview));
    setOpened(
      JSON.stringify({
        passed,
        theme: dark ? 'dark' : 'light',
        surfaceWidth: surface.current?.getBoundingClientRect().width,
        composerWidth: conversationVisible ? composer.width : null,
        delta,
        overflow,
        previewOpen: Boolean(preview),
        previewWidth,
      }),
    );
    if (!passed) throw new Error(`会话边界未对齐：${JSON.stringify(delta)}`);
  }
  /** 固定文件资源身份，显示标题刻意不带扩展名。 */
  const documentResource = props.resources[0]!;
  if (documentResource.kind !== 'file') throw new Error('缺少文档资源');
  /** 同时覆盖正文文件链接、图片和 PDF 卡片。 */
  const resources: ConversationResource[] = [
    documentResource,
    { ...documentResource, id: 'code-resource', displayName: '代码说明', projectRelativePath: 'src/example.ts', iconKind: 'typescript' },
    { ...documentResource, id: 'image-resource', displayName: '示意图', projectRelativePath: 'diagram.png', iconKind: 'image', presentation: 'card' },
    { ...documentResource, id: 'pdf-resource', displayName: '报告', projectRelativePath: 'report.pdf', iconKind: 'pdf', presentation: 'card' },
    props.resources[2]!,
  ];
  /** 极小图片只用于检查实际预览组件的加载与关闭。 */
  const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
  /** 单页 PDF 验证右侧媒体容器，不调用外部阅读器。 */
  const pdfUrl =
    'data:application/pdf;base64,JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAyMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCAwID4+CnN0cmVhbQoKZW5kc3RyZWFtCmVuZG9iagp4cmVmCjAgNQowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyMDIgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA1IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgoyNTEKJSVFT0Y=';
  useEffect(() => {
    /** 原生验收保留预加载提供的只读接口；浏览器独立页面才安装文件预览数据。 */
    if (window.zeus) return;
    /** 页面退出恢复原桥接，不连接正式数据。 */
    const previous = window.zeus;
    window.zeus = {
      ...previous,
      loadFilePreview: async (request) => {
        setOpened(`文件读取：${request.kind === 'resource' ? request.resourceId : request.kind}`);
        /** 按请求身份返回对应格式，验证实际图片和 PDF 组件。 */
        const pdf = request.kind === 'resource' && request.resourceId === 'pdf-resource';
        return [{ id: 'qa-file', name: pdf ? 'report.pdf' : 'diagram.png', label: '会话文件', kind: pdf ? 'pdf' : 'image', mime: pdf ? 'application/pdf' : 'image/png', byteLength: pdf ? 413 : 69, url: pdf ? pdfUrl : imageUrl }];
      },
      releaseFilePreview: async () => {},
    } as NonNullable<typeof window.zeus>;
    return () => {
      window.zeus = previous;
    };
  }, []);
  /** 完整会话身份使生产工作面提供右侧布局和资源动作。 */
  const conversation: NativeConversationChoice = {
    id: 'qa-layout',
    projectId: 'qa',
    taskId: null,
    title: '会话资源右侧审阅',
    summary: null,
    status: 'ready',
    stage: 'completed',
    stageUpdatedAt: '2026-09-15T04:00:00Z',
    transportKind: 'codex_native',
    providerId: 'codex',
    providerThreadId: 'qa-layout',
    providerModel: null,
    providerState: 'idle',
    createdAt: '2026-09-15T04:00:00Z',
    updatedAt: '2026-09-15T04:00:00Z',
    archived: false,
    hasUnreadAttention: false,
    attentionKind: 'none',
    attentionRevision: 0,
    attentionTurnId: null,
    attentionUpdatedAt: null,
    pendingRequestKind: null,
    resumable: true,
    readOnly: false,
    agent: { kind: 'codex', transport: 'app_server', supportStatus: 'verified', capabilitySnapshotId: null },
  };
  /** 将同一组正文资源交给生产时间线，附件也通过会话提供的预览入口。 */
  const state: NativeSessionState = {
    ...props.state,
    ...(parameters.has('browser-comments') ? { browserSubmission: browserCommentQaSubmission() } : {}),
    attachments: [{ name: '附件图片.png', kind: 'image', mime: 'image/png', size: 68, uploadRef: 'qa-image' }],
    contextDraft: { ...props.state.contextDraft, codeComments: comments },
    itemOrder: [...props.state.itemOrder, ...(edges ? [plan.key] : [])],
    items: Object.fromEntries(
      Object.entries({ ...props.state.items, ...(edges ? { [plan.key]: plan } : {}) }).map(([key, item]) => [
        key,
        item.phase === 'final_answer' && item.type !== 'plan'
          ? { ...item, text: '[分析文档](docs/分析文档.md) · [代码说明](src/example.ts) · [访问网站](https://example.com/)', resources }
          : item.phase === 'user'
            ? { ...item, payload: { ...item.payload, attachments: [{ name: '历史附件.png', kind: 'image', mime: 'image/png', size: 69, uploadRef: 'qa-history-image' }] } }
            : item,
      ]),
    ),
  };
  return (
    <main
      ref={surface}
      className={`macos-ai-app zeus-shell project-navigation-rail-shell session-codex-parity-v1 theme-${dark ? 'dark' : 'light'}`}
      data-theme={dark ? 'dark' : 'light'}
      style={{ width: narrow ? 420 : '100%', maxWidth: '100%', height: '100vh', display: 'flex', flexDirection: 'column', marginInline: 'auto' }}
    >
      {edges ? (
        <nav aria-label="会话边缘验收" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, padding: 8 }}>
          <Button aria-pressed={dark} onClick={() => setDark((value) => !value)}>
            深色
          </Button>
          <Button aria-pressed={narrow} onClick={() => setNarrow((value) => !value)}>
            窄分栏
          </Button>
          <Button onClick={checkEdges}>检查布局</Button>
        </nav>
      ) : null}
      <p role="status" style={edges ? { overflowWrap: 'anywhere' } : undefined}>
        {opened}
      </p>
      <SessionWorkspace
        language="zh-CN"
        state={state}
        conversation={conversation}
        quickActionsSuppressed={edges}
        task={null}
        owner={{ kind: 'project', projectId: 'qa', projectName: '资源验收' }}
        actions={{
          onOpenResource: async (resource, target) => {
            if (target !== (resource.kind === 'website' ? 'zeus_browser' : 'zeus_source')) throw new Error('资源没有进入右侧目标');
            setOpened(`${resource.id} → ${target}`);
            if (resource.kind === 'website') return { opened: true, mode: 'zeus_browser' };
            return {
              opened: true,
              mode: 'zeus_source',
              preview: {
                kind: 'source',
                resource,
                language: resource.iconKind === 'markdown' ? 'markdown' : 'typescript',
                content: resource.iconKind === 'markdown' ? '# 分析文档\n\n右侧阅读内容。' : '// 示例代码\nconst value = 1;',
                lineCount: 3,
                truncated: false,
              },
            };
          },
          onLoadResourcePreview: async (resource) => {
            if (resource.kind === 'website') throw new Error('网站不是图片');
            return { kind: 'image', resource, mimeType: 'image/png', dataUrl: imageUrl, byteLength: 68 };
          },
          onContextDraftChange: (draft) => setComments(draft.codeComments),
        }}
      />
      <ApplicationErrorDialogHost language="zh-CN" />
    </main>
  );
}

/** 主、子线程使用同一组场景数据；只模拟读取回调，不连接真实模型。 */
function ThreadLayoutQa(props: { state: NativeSessionState; subagent: boolean; language: 'zh-CN' | 'en-US'; narrow: boolean; onNarrowChange: (narrow: boolean) => void; onClose: () => void }) {
  /** 过程图片使用可辨认的内嵌图，避免布局验收把缺少读取回调误报成产品不可预览。 */
  const processPreviewSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" rx="16" fill="#111827"/><rect x="20" y="20" width="280" height="24" rx="6" fill="#334155"/><circle cx="36" cy="32" r="5" fill="#fb7185"/><circle cx="52" cy="32" r="5" fill="#fbbf24"/><circle cx="68" cy="32" r="5" fill="#4ade80"/><rect x="24" y="66" width="170" height="10" rx="5" fill="#60a5fa"/><rect x="24" y="88" width="245" height="10" rx="5" fill="#94a3b8"/><rect x="24" y="110" width="215" height="10" rx="5" fill="#94a3b8"/><text x="24" y="150" fill="#e2e8f0" font-family="system-ui" font-size="18">Stage screenshot</text></svg>';
  /** 浏览器可直接读取的图片地址只服务当前隔离 QA。 */
  const processPreviewDataUrl = `data:image/svg+xml,${encodeURIComponent(processPreviewSvg)}`;
  /** 按生产回调形状返回图片，确认活动资源会进入真实缩略图分支。 */
  async function loadProcessImagePreview(resource: ConversationResource): Promise<ConversationResourcePreview> {
    return { kind: 'image', resource, mimeType: 'image/svg+xml', dataUrl: processPreviewDataUrl, byteLength: processPreviewSvg.length };
  }
  /** 预览中的缺失指标沿用真实不可用值。 */
  const missing = { state: 'unavailable' as const, reason: '预览未提供该项数据' };
  /** 完整详情覆盖缺失指标、长目录与可复制的线程身份。 */
  const runtime: NativeRuntimeDetailsSnapshot = {
    model: { state: 'available', value: 'gpt-5.6-sol' },
    effort: { state: 'available', value: 'high' },
    serviceTier: { state: 'available', value: 'priority' },
    usage: {
      serviceTier: missing,
      totalTokens: { state: 'available', value: 124000 },
      inputTokens: missing,
      outputTokens: missing,
      reasoningOutputTokens: missing,
      contextTokens: { state: 'available', value: 47500 },
      contextWindow: { state: 'available', value: 258000 },
      cacheHitRate: { state: 'available', value: 0.613 },
      apiEquivalentUsd: missing,
      priceCoverage: missing,
      pricingCatalogDate: missing,
      pricingSourceUrls: missing,
      historyComplete: missing,
    },
    performance: { latestOutputTokensPerSecond: missing, latestFirstVisibleResponseMs: missing, cumulativeProcessedDurationMs: missing },
    activity: { turnCount: { state: 'available', value: 1 }, modelRequestCount: missing, toolOrCommandCount: missing, retryCount: missing, failedTurnCount: missing },
    changeSummary: missing,
    environment: {
      cwd: { state: 'available', value: '/workspace/zeus/tasks/ZEUS-0541/long-directory-for-layout-verification' },
      branch: { state: 'available', value: 'zeus/ZEUS-0541-task-02' },
      nativeSessionId: { state: 'available', value: 'qa-agent-thread' },
      nativeSessionPath: { state: 'available', value: '/workspace/provider/sessions/2026/09/10/qa-agent-thread.jsonl' },
    },
  };
  /** 标题与原生轮次使用相同终态，改变场景时详情需重新读取才更新。 */
  const turn = props.state.turnsByProviderId['qa-layout-turn']!;
  /** 面板列表由生产组件打开，确保导航和最终刷新都经过真实路径。 */
  const agent: NativeSubagentSummary = {
    id: 'qa-agent-thread',
    parentThreadId: 'qa-parent',
    title: 'Kierkegaard',
    nickname: 'Kierkegaard',
    role: null,
    path: '/root/worker',
    preview: '',
    status: turn.status as NativeSubagentSummary['status'],
    createdAt: turn.createdAt,
    updatedAt: turn.updatedAt,
  };
  /** 旧指令字段故意提供内容，确认已移除独立栏且不拿它替代加密输入。 */
  const prompt = { state: 'available' as const, text: '独立任务指令栏不应再出现', source: 'provider_thread_source' as const, reason: null };
  /** 消息仍经子线程适配器进入共享时间线。 */
  const thread: NativeSubagentThreadSnapshot = {
    conversationId: 'qa-layout',
    parentThreadId: 'qa-parent',
    agent,
    taskInstruction: prompt,
    inheritedContext: prompt,
    runtime,
    historyBoundary: { state: 'confirmed', createdAt: turn.createdAt, ownedTurnCount: 1, hiddenInheritedTurnCount: 0, hiddenAmbiguousTurnCount: 0, reason: null },
    turns: [
      {
        id: turn.id,
        status: turn.status,
        startedAt: turn.startedAt,
        completedAt: turn.completedAt,
        items: props.state.itemOrder.map((key) => {
          /** 每条输入保留自身身份，完成场景仅追加最终答复。 */
          const item = props.state.items[key]!;
          return { ...item, id: item.itemId, providerItemId: item.itemId, startedAt: turn.startedAt, completedAt: turn.completedAt, updatedAt: item.updatedAt ?? turn.updatedAt };
        }),
      },
    ],
  };
  return (
    <div className="session-workspace-root" style={{ display: 'flex', flexDirection: 'column', height: 560, minWidth: 0 }}>
      {props.subagent ? (
        <SubagentWorkspace
          language={props.language}
          conversationId="qa-layout"
          activityRevision={turn.status}
          hintCount={1}
          initialSnapshot={{ conversationId: 'qa-layout', parentThreadId: 'qa-parent', items: [agent] }}
          fullWidth={!props.narrow}
          onFullWidthChange={(wide) => props.onNarrowChange(!wide)}
          onClose={props.onClose}
          loadList={async () => ({ conversationId: 'qa-layout', parentThreadId: 'qa-parent', items: [agent] })}
          loadThread={async () => thread}
        />
      ) : (
        <>
          <header className="session-thread-header">
            <div className="session-thread-title-copy">
              <span className="session-thread-title-row">
                <strong>会话消息布局</strong>
              </span>
            </div>
            <div className="session-thread-subtitle-row">
              <RuntimeDetails runtime={runtime} scope="session" language={props.language} />
            </div>
          </header>
          <ConversationTranscript state={props.state} language={props.language} transcriptHydrated onLoadResourcePreview={loadProcessImagePreview} />
        </>
      )}
    </div>
  );
}

/** 用真实时间线复现失败后继续发送，支持没有消息可依附的失败轮次。 */
function ErrorOrderQa() {
  /** 后续发言由按钮追加，便于观察旧错误是否被移动。 */
  const [sent, setSent] = useState(0);
  /** 缺失消息的轮次沿用同一份失败事实。 */
  const [orphan, setOrphan] = useState(false);
  /** 主题切换覆盖错误条的两种外观。 */
  const [dark, setDark] = useState(false);
  /** 固定时间隔离真实账号与模型，不向服务端提交消息。 */
  const at = (second: number) => new Date(Date.UTC(2026, 8, 16, 0, 0, second)).toISOString();
  /** 每条消息保留自己的首次显示时间与轮次身份。 */
  const message = (id: string, turnId: string, text: string, second: number): NativeSessionItemBuffer => ({
    key: id,
    itemId: id,
    providerItemId: id,
    conversationId: 'qa-error-order',
    threadId: 'qa-error-order',
    turnId,
    type: 'userMessage',
    phase: 'user',
    status: 'completed',
    text,
    payload: {},
    resources: [],
    timelineAt: at(second),
    updatedAt: at(second),
  });
  /** 失败之后的输入使用独立轮次，也覆盖连续多次追加。 */
  const items = [...(orphan ? [] : [message('opening', 'failed-turn', '报错前发送的消息', 0)]), ...Array.from({ length: sent }, (_, index) => message(`after-${index}`, `next-${index}`, `报错后发送的消息 ${index + 1}`, index + 2))];
  /** 生产组件仅消费合成快照；失败详情仍走正式弹窗。 */
  const state: NativeSessionState = {
    ...createInitialSessionState(),
    conversationId: 'qa-error-order',
    transportState: 'ready',
    items: Object.fromEntries(items.map((item) => [item.key, item])),
    itemOrder: items.map((item) => item.key),
    terminalTurnIds: { 'failed-turn': 'failed' },
    turnsByProviderId: {
      'failed-turn': {
        id: 'local-failed-turn',
        providerTurnId: 'failed-turn',
        submissionId: null,
        status: 'failed',
        createdAt: at(0),
        startedAt: at(0),
        completedAt: at(1),
        updatedAt: at(1),
        error: { category: 'rate_limit', code: 'insufficient_quota', message: 'You exceeded your current quota, please check your plan and billing details.', providerStatus: 'failed', additionalDetails: [] },
      },
    },
  };
  return (
    <main className={`macos-ai-app zeus-shell session-codex-parity-v1 qa-error-layout theme-${dark ? 'dark' : 'light'}`} data-theme={dark ? 'dark' : 'light'}>
      <header className="qa-error-layout-heading">
        <h1>报错后的消息顺序</h1>
        <nav aria-label="预览操作">
          <Button onClick={() => setSent((count) => count + 1)}>追加后续消息</Button>
          <Button aria-pressed={orphan} onClick={() => setOrphan(!orphan)}>
            切换缺失原消息
          </Button>
          <Button onClick={() => setDark(!dark)}>{dark ? '浅色' : '深色'}</Button>
        </nav>
      </header>
      <ConversationTranscript state={state} language="zh-CN" transcriptHydrated />
      <ApplicationErrorDialogHost language="zh-CN" />
    </main>
  );
}

/** 仅在本页切换发送阶段，复用真实归约器和展示组件，不访问 Provider。 */
function SendFeedbackQa() {
  /** 连接次数和失败由显式操作触发，便于逐帧观察替换关系。 */
  const [stage, setStage] = useState('pending');
  /** 窄窗口使用同一组件，尺寸仅限制预览容器。 */
  const [narrow, setNarrow] = useState(false);
  /** 连续更新经过共享归约，观察空载荷和旧摘要到达时的布局。 */
  const [summaryRevision, setSummaryRevision] = useState(0);
  useEffect(() => {
    if (stage !== 'live-summary') return;
    setSummaryRevision(0);
    /** 每 50 毫秒推进一次，共 120 次；离开场景时释放计时器。 */
    let revision = 0;
    /** 浏览器预览内的更新源，不读取或发送真实会话。 */
    const timer = window.setInterval(() => {
      revision += 1;
      setSummaryRevision(revision);
      if (revision >= 120) window.clearInterval(timer);
    }, 50);
    return () => window.clearInterval(timer);
  }, [stage]);
  /** 每个阶段都从同一个本地发送动作开始，保留原消息身份。 */
  let state = sessionReducer(
    { ...createInitialSessionState(), transportState: 'ready', conversationState: 'native_idle', conversationId: 'send-preview' },
    {
      type: 'send_started',
      clientUserMessageId: 'send-preview-message',
      durableClientUserMessageId: 'send-preview-message',
      draft: '整理这个会话相关的改动，把对应的流程图画给我看下',
      attachments: [],
      submittedAttachments: [],
      browserSubmission: null,
      contextDraft: { responseAnnotations: [], codeComments: [] },
      browserComments: [],
      delivery: 'queue',
      previousConversationState: 'native_idle',
      startedAt: '2026-10-27T07:00:00.000Z',
    },
  );
  /** 思考与空回复均已进入真实轮次，不能再次生成独立思考占位。 */
  const generating = stage === 'reasoning' || stage === 'empty-reply' || stage === 'live-summary' || stage === 'summary-retry';
  if (generating) {
    state = sessionReducer(state, { type: 'send_accepted', clientUserMessageId: 'send-preview-message', status: 'active', providerTurnId: 'send-preview-turn' });
    /** 过程保留真实摘要，空助手事件只用于观察正文到达前的布局。 */
    const item: NativeSessionItemBuffer = {
      key: 'preview-model',
      conversationId: 'send-preview',
      threadId: 'send-preview',
      turnId: 'send-preview-turn',
      itemId: 'preview-model',
      type: stage === 'reasoning' || stage === 'summary-retry' ? 'reasoning' : 'agentMessage',
      status: 'in_progress',
      phase: stage === 'reasoning' || stage === 'summary-retry' ? 'prework' : 'final',
      text: stage === 'reasoning' || stage === 'summary-retry' ? '正在整理本次改动并核对调用链。' : '',
      payload: stage === 'reasoning' || stage === 'summary-retry' ? { reasoningPresentation: 'process_text', v2SnapshotContentComplete: true } : {},
      resources: [],
    };
    state = {
      ...state,
      activeTurnId: item.turnId,
      startedTurnId: item.turnId,
      conversationState: stage === 'reasoning' || stage === 'summary-retry' ? 'active_prework' : 'active_final_answer',
      currentReasoningItem: stage === 'reasoning' || stage === 'summary-retry' ? item : null,
      items: { ...state.items, [item.key]: item },
      itemOrder: [...state.itemOrder, item.key],
    };
    if (stage === 'summary-retry') {
      state.providerReconnectAttempt = 1;
      state.providerReconnectAttempts = 3;
      state.providerReconnectTurnId = item.turnId;
    }
    if (stage === 'live-summary') {
      /** 交替投递有效摘要、缺项、旧条目和空载荷，复用快照与事件使用的归约规则。 */
      for (let revision = 1; revision <= summaryRevision; revision += 1) {
        /** 每四次更新开始一段新摘要，其余更新不应撤销当前有效内容。 */
        const order = Math.ceil(revision / 4);
        /** 已发布摘要用稳定位置区分；修订号仅描述同一条目的正文。 */
        const incoming: NativeSessionItemBuffer = {
          ...item,
          itemId: `preview-summary-${revision % 4 === 3 ? order - 1 : order}`,
          type: 'reasoning',
          phase: 'prework',
          text: revision % 4 === 0 ? '' : `正在核对第 ${revision % 4 === 3 ? order - 1 : order} 组调用链。` + '检查共享展示、摘要更新与连接状态。'.repeat(3),
          transcript: {
            placement: { entryId: `summary-${revision % 4 === 3 ? order - 1 : order}`, order: revision % 4 === 3 ? order - 1 : order, orderEpoch: 1, placementRevision: 1, turnId: item.turnId, openingInputId: null, displayStageId: null },
            sources: [{ domain: 'provider_item', scope: 'send-preview', sourceId: 'summary', facet: 'reasoning_block', revision: 1, contentRevision: revision % 4 === 3 ? 100 : 1 }],
          },
        };
        state.currentReasoningItem = reconcileCurrentReasoningItem(state.currentReasoningItem, revision % 4 === 2 ? null : incoming, item.turnId);
        // 旧摘要的修订号即使更大，也不能覆盖位置更晚的另一条摘要。
        if (state.currentReasoningItem?.itemId !== `preview-summary-${order}`) throw new Error('摘要被空载荷或旧条目替换。');
      }
      // 换轮和终态必须释放临时摘要，避免在下一条消息下显示旧内容。
      if (reconcileCurrentReasoningItem(state.currentReasoningItem, null, null) || reconcileCurrentReasoningItem(state.currentReasoningItem, null, 'next-turn')) throw new Error('摘要未在轮次结束或切换时清理。');
      state.conversationState = 'active_prework';
    }
  } else if (stage !== 'pending') {
    state = sessionReducer(state, {
      type: stage === 'failed' ? 'send_failed' : 'send_uncertain',
      clientUserMessageId: 'send-preview-message',
      previousConversationState: 'native_idle',
      error: { code: 'ZEUS_CONVERSATION_SEND_FAILED', message: '连接已断开，请重试。', retryable: true, recoveryRequired: stage !== 'failed' },
    });
    if (stage === '1' || stage === '5') state = sessionReducer(state, { type: 'send_reconcile_progress', clientUserMessageId: 'send-preview-message', attempt: Number(stage), maxAttempts: 5 });
  }
  // 预览入口同时保留最小状态检查，错误或核对阶段不能继续显示独立执行提示。
  if (transcriptRunStatus(state) !== (stage === 'summary-retry' ? 'reconnecting' : stage === 'pending' || generating ? 'executing' : null)) throw new Error('发送状态未被连接或错误正确接管。');
  return (
    <main className="macos-ai-app zeus-shell session-codex-parity-v1 qa-error-layout theme-light" data-theme="light" data-summary-revision={summaryRevision}>
      <nav className="qa-error-layout-heading" aria-label="发送阶段预览">
        {['pending', 'reasoning', 'empty-reply', '1', '5', 'failed', 'exhausted', 'live-summary', 'summary-retry'].map((value, index) => (
          <Button key={value} aria-pressed={stage === value} onClick={() => setStage(value)}>
            {['发送', '思考过程', '空回复', '连接 1/5', '连接 5/5', '明确失败', '恢复耗尽', '连续摘要', '摘要期间重连'][index]}
          </Button>
        ))}
        <Button aria-pressed={narrow} onClick={() => setNarrow(!narrow)}>
          窄窗口
        </Button>
      </nav>
      <section style={{ width: narrow ? 360 : 1000, maxWidth: '100%', margin: '24px auto' }}>
        <div style={{ display: 'flex', height: 320 }}>
          <ConversationTranscript state={state} language="zh-CN" transcriptHydrated onRetryPendingSend={() => setStage('pending')} />
        </div>
        <ConversationComposer state={state} language="zh-CN" permissionMode="read-only" collaborationMode="default" onDraftChange={() => {}} onSubmit={() => setStage('pending')} onInterrupt={() => {}} onChooseAttachments={() => {}} />
      </section>
      <ApplicationErrorDialogHost language="zh-CN" />
    </main>
  );
}

/** 展示已确认的会话提示；错误、正文和变更卡片均使用真实组件。 */
function ErrorLayoutQa() {
  /** 主题只影响预览，不修改应用设置。 */
  const [dark, setDark] = useState(false);
  /** 文件审核只展示预览反馈，不读取或操作工作区。 */
  const [review, setReview] = useState(false);
  /** 记录真实反馈组件的点击结果，不连接账号或发送模型消息。 */
  const [retryCount, setRetryCount] = useState(0);
  /** 同一预览覆盖普通发送和任务首次推送两条生产入口。 */
  const [taskPush, setTaskPush] = useState(true);
  /** 沿用用户截图中的错误码和原始说明，不假设消息已经发送或取消。 */
  const error = { message: 'failed to load configuration: model_providers contains reserved built-in provider IDs: `openai`. Built-in providers cannot be overridden.' };
  /** 合成消息复现明确未发送，使用生产反馈组件与重试按钮。 */
  const pending: NativeSessionItemBuffer = {
    key: 'preview-pending',
    conversationId: 'preview',
    threadId: 'preview',
    turnId: 'preview-turn',
    itemId: 'preview-pending',
    type: 'userMessage',
    phase: 'user',
    text: '请修复 Codex 模型发送报错。',
    status: 'failed',
    optimistic: true,
    resources: [],
    clientUserMessageId: 'preview-client-message',
    payload: { deliveryError: error, ...(taskPush ? { taskPushLayout: buildTaskPushLayout({ taskTitle: 'Codex 发送失败', taskType: 'requirement', taskDescription: '请修复 Codex 模型发送报错。' }) } : {}) },
  };
  /** 回复文字用于对照截图中的正文边缘，不代表本次新增交付结果。 */
  const answer: NativeSessionItemBuffer = {
    ...pending,
    key: 'preview-answer',
    itemId: 'preview-answer',
    type: 'agentMessage',
    phase: 'final',
    status: 'completed',
    optimistic: false,
    payload: {},
    updatedAt: '2026-09-08T12:16:00Z',
    text: '已实现：粘贴 Markdown 后自动显示格式，表格支持横向滚动；点击“编辑原文”可继续修改。\n\nlint、类型检查、构建及模拟粘贴、编辑、提交检查通过。真实剪贴板、原生快捷键、输入法和截图仍待验收。',
  };
  /** 固定文件摘要只提供截图相同的视觉参照，撤销限制保持可见。 */
  const changeSet: TurnChangeSet = {
    id: 'preview-changes',
    projectId: 'preview',
    conversationId: 'preview',
    turnId: 'preview-turn',
    providerTurnId: 'preview-turn',
    state: 'unavailable',
    fileCount: 7,
    addedLines: 225,
    deletedLines: 57,
    unifiedDiff: '',
    preImageDigest: null,
    postImageDigest: null,
    conflict: null,
    unavailableReason: '连续修改之间的文件内容或权限不一致，无法安全撤销或重新应用。',
    createdAt: '2026-09-08T12:16:00Z',
    updatedAt: '2026-09-08T12:16:00Z',
    files: [
      ['apps/desktop/qa/session-core-qa.tsx', 63, 7],
      ['apps/desktop/src/renderer/session/ConversationComposer.tsx', 4, 4],
      ['apps/desktop/src/renderer/session/session.css', 21, 27],
      ['apps/desktop/src/renderer/session/StructuredComposerInput.tsx', 110, 15],
      ['apps/desktop/src/renderer/session/useConversationInputResources.ts', 20, 1],
      ['apps/desktop/src/renderer/session/SessionWorkspace.tsx', 7, 1],
      ['docs/ZEUS-0375_输入框粘贴Markdown展示.md', 0, 2],
    ].map(([path, addedLines, deletedLines], index) => ({
      id: String(index),
      oldPath: String(path),
      newPath: String(path),
      changeType: 'modified',
      addedLines: Number(addedLines),
      deletedLines: Number(deletedLines),
      unifiedDiff: '',
      preHash: null,
      postHash: null,
      reversible: false,
      unavailableReason: null,
    })),
  };
  return (
    <main className={`macos-ai-app zeus-shell session-codex-parity-v1 qa-error-layout theme-${dark ? 'dark' : 'light'}`} data-theme={dark ? 'dark' : 'light'}>
      <header className="qa-error-layout-heading">
        <div>
          <h1>会话错误提示</h1>
          <p>已确认样式 · 直接展示会话组件</p>
        </div>
        <nav aria-label="预览切换">
          <Button aria-pressed={taskPush} onClick={() => setTaskPush(!taskPush)}>
            {taskPush ? '检查普通消息' : '检查任务推送'}
          </Button>
          <Button aria-pressed={dark} onClick={() => setDark(!dark)}>
            {dark ? '浅色' : '深色'}
          </Button>
        </nav>
      </header>
      <div className="session-transcript">
        <ConversationTranscript
          state={{ ...createInitialSessionState(), conversationId: 'preview', transportState: 'ready', items: { [pending.key]: pending }, itemOrder: [pending.key] }}
          language="zh-CN"
          transcriptHydrated
          creationStatus={taskPush ? { state: 'failed', message: '会话创建失败', errorCause: error, onRetry: () => setRetryCount((count) => count + 1) } : undefined}
          onRetryPendingSend={() => setRetryCount((count) => count + 1)}
        />
        <p role="status">已请求重试 {retryCount} 次</p>
        <ThreadItemView item={answer} language="zh-CN" showAssistantActions />
        <TurnChangeCard changeSet={changeSet} language="zh-CN" onReview={() => setReview(true)} />
      </div>
      {review ? (
        <p className="qa-error-layout-note" role="status">
          这是文件摘要预览，未读取工作区或执行撤销。<Button onClick={() => setReview(false)}>收起</Button>
        </p>
      ) : null}
      <ApplicationErrorDialogHost language="zh-CN" />
    </main>
  );
}

/** 计划确认使用真实卡片，响应只显示在页面内，便于检查布局、快捷键及重复操作。 */
function PlanImplementationQa() {
  /** 地址参数沿用其他预览的主题、语言和窄宽度入口。 */
  const parameters = new URLSearchParams(window.location.search);
  /** 手动保持处理态，检查禁用按钮的尺寸及颜色。 */
  const [busy, setBusy] = useState(false);
  /** 记录每次真实回调，输入法确认和换行不应增加提交次数。 */
  const [responses, setResponses] = useState<Array<{ action: 'implement' | 'refine' | 'dismiss'; feedback?: string; attachments?: NativeConversationAttachment[] }>>([]);
  /** 复用既有粘贴焦点检查，在页面内显示结果。 */
  const [pasteResult, setPasteResult] = useState('');
  /** 浏览器预览模拟资源桥，真实应用仍使用原生授权和文件读取。 */
  useEffect(() => {
    if (window.zeus) return;
    window.zeus = {
      authorizeConversationFiles: async (files, source) => {
        await nextQaTask();
        await nextQaTask();
        if (parameters.has('resource-error')) throw new Error('附件读取失败（预览）');
        return {
          resources: files.map((file) => ({ name: file.name, kind: file.type.startsWith('image/') ? 'image' : 'file', mime: file.type || 'application/octet-stream', size: file.size, source, uploadRef: `qa:${file.name}` })),
          failedCount: 0,
        };
      },
      materializeConversationResources: async (resources) =>
        resources.map((resource) => ({
          name: resource.name ?? 'Pasted text.txt',
          kind: 'pasted_text',
          mime: 'text/plain',
          size: new Blob([resource.text ?? '']).size,
          source: 'paste',
          characterCount: resource.text?.length,
          restorableText: resource.text,
          uploadRef: 'qa:pasted-text',
        })),
      readConversationClipboardResources: async () => ({ resources: [{ name: '剪贴板附件.txt', kind: 'file', mime: 'text/plain', size: 12, source: 'paste', uploadRef: 'qa:clipboard-file' }], text: '' }),
    } as NonNullable<Window['zeus']>;
    return () => {
      delete window.zeus;
    };
  }, []);
  return (
    <main
      className={`macos-ai-app zeus-shell session-codex-parity-v1 theme-${parameters.has('dark') ? 'dark' : 'light'}`}
      data-theme={parameters.has('dark') ? 'dark' : 'light'}
      style={{ display: 'block', boxSizing: 'border-box', minHeight: '100vh', padding: 24 }}
    >
      <h1>计划确认与修改</h1>
      <label>
        <input type="checkbox" checked={busy} onChange={(event) => setBusy(event.currentTarget.checked)} />
        处理中
      </label>
      <button
        type="button"
        onClick={async () => {
          /** 检查真实计划输入节点，不读取系统剪贴板或用户文件。 */
          const textarea = document.querySelector('.session-plan-refinement textarea');
          if (!(textarea instanceof HTMLTextAreaElement)) return setPasteResult('先展开修改意见');
          try {
            setPasteResult(await checkAttachmentFocus(textarea, textarea));
          } catch (error) {
            setPasteResult(error instanceof Error ? error.message : String(error));
          }
        }}
      >
        检查附件粘贴与焦点
      </button>
      <output>{pasteResult}</output>
      <div className="ai-workspace" style={{ display: 'block', height: 'auto', blockSize: 'auto', padding: 0, width: parameters.has('narrow') ? 360 : 900, maxWidth: '100%', margin: '24px auto' }}>
        <div className="session-interaction-dock" style={{ inlineSize: '100%' }}>
          <PlanImplementationRequestSurface
            request={{ id: 'qa-plan-implementation', conversationId: 'qa-plan', turnId: 'qa-turn', planItemId: 'qa-plan-item', status: 'pending', submissionId: null, createdAt: '', resolvedAt: null, updatedAt: '' }}
            language={parameters.has('en') ? 'en-US' : 'zh-CN'}
            busy={busy}
            onRespond={(_id, response) => setResponses((current) => [...current, response])}
            onChooseAttachments={chooseComposerQaAttachments}
          />
        </div>
      </div>
      <pre aria-label="计划响应记录" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {JSON.stringify(responses, null, 2)}
      </pre>
      <ApplicationErrorDialogHost language={parameters.has('en') ? 'en' : 'zh-CN'} />
    </main>
  );
}

/** 固定附件只进入预览草稿，不读取用户文件或打开原生文件选择器。 */
async function chooseComposerQaAttachments(): Promise<NativeConversationAttachment[]> {
  // 同一生产附件组件覆盖长文件名、多文件与图片缩略图布局。
  if (new URLSearchParams(window.location.search).has('attachment-gallery'))
    return [
      { name: '会话交互与附件展示优化说明.pdf', kind: 'file', mime: 'application/pdf', size: 245760, uploadRef: `qa:${crypto.randomUUID()}` },
      { name: '页面参考.png', kind: 'image', mime: 'image/png', size: 18240, uploadRef: `qa:${crypto.randomUUID()}` },
      { name: '一份用于确认窄分栏中文长文件名不会撑破布局的补充材料.md', kind: 'file', mime: 'text/markdown', size: 2048, uploadRef: `qa:${crypto.randomUUID()}` },
    ];
  return [{ name: '对齐检查.txt', kind: 'file', mime: 'text/plain', size: 12, uploadRef: `qa:${crypto.randomUUID()}` }];
}

/** 固定网页评论覆盖元素原文、长评论和截图不可用，不读取用户历史。 */
function browserCommentQaSubmission(): ZeusBrowserPreparedSubmission {
  return {
    tabId: 'qa-browser',
    commentIds: ['qa-comment'],
    content: '网页评论',
    attachments: [],
    comments: [
      {
        id: 'qa-comment',
        number: 1,
        conversationId: 'qa-layout',
        tabId: 'qa-browser',
        body: '请说明三个场景如何经过这段流程：单一问题、多问题混合、同时命中高频意图和知识库。发送后仍须显示这条评论和批注原文。',
        anchor: {
          kind: 'element',
          pageUrl: 'https://example.com/flow',
          frameUrl: 'https://example.com/flow',
          pageTitle: '意图识别流程',
          frameDepth: 0,
          immediateText: '文字意图识别：用户选择与规则优先，无法判断时再由 AI 分类。',
          rect: { x: 0, y: 0, width: 320, height: 180 },
          viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
          scroll: { x: 0, y: 0 },
          fixed: false,
        },
        designChanges: [],
        screenshotPath: '/qa/comment-unavailable.png',
        status: 'draft',
        createdAt: '',
        updatedAt: '',
      },
    ],
  };
}

/** 使用真实会话输入组件验收工具栏及粘贴，只在本页记录发送结果，不调用模型。 */
function ComposerMarkdownQa() {
  /** 地址参数覆盖窄分栏、深色和英文。 */
  const parameters = new URLSearchParams(window.location.search);
  /** 草稿沿用真实输入框回写路径。 */
  const [state, setState] = useState(() => {
    /** 长记录与输入框放在同一真实容器内，核对返回最新按钮的悬停与滚动。 */
    const initial = createInitialSessionState();
    if (parameters.has('browser-comments')) initial.browserSubmission = browserCommentQaSubmission();
    /** 固定评论仅用于真实摘要悬浮详情的交互验收。 */
    const contextDraft = parameters.has('context-draft')
      ? {
          responseAnnotations: [
            {
              id: 'qa-response-annotation',
              anchor: { itemId: 'qa-context-response', startOffset: 0, endOffset: 12, selectedText: '浏览器的评论功能需要和会话保持一致。' },
              note: '悬浮后应显示选中文字和这条用户评论。',
            },
          ],
          codeComments: [],
        }
      : initial.contextDraft;
    if (!parameters.has('history')) return { ...initial, contextDraft };
    /** 单条长回复足以产生滚动距离，不连接模型或读取用户历史。 */
    const item = activity(
      {
        query: 'composer-history',
        title: '',
        summary: '',
        answer: '',
        activities: [{ type: 'agentMessage', status: 'completed', text: Array.from({ length: 24 }, (_, index) => `第 ${index + 1} 段会话记录：检查返回最新消息按钮，鼠标悬停和键盘聚焦时保持位置，点击后回到末尾。`).join('\n\n') }],
      },
      0,
    );
    item.phase = 'final_answer';
    return { ...initial, contextDraft, conversationId: item.conversationId, items: { [item.key]: item }, itemOrder: [item.key], terminalTurnIds: { [item.turnId]: 'completed' as const } };
  });
  /** 展示提交内容，便于比较缩进、转义和技能调用是否保留。 */
  const [submitted, setSubmitted] = useState('');
  /** 只读状态可在编辑期间切换，核对发送和编辑禁用条件。 */
  const [readOnly, setReadOnly] = useState(false);
  /** 真实设置回写控制选中状态，模型切换后不会被旧属性还原。 */
  const [settings, setSettings] = useState<ComposerRuntimeSettings>({ model: 'qa-model', effort: 'max', permissionMode: 'auto', collaborationMode: 'default' });
  /** 保留统一输入接口，样例通过真实编辑器的粘贴处理插入，不访问系统剪贴板。 */
  const textareaRef = useRef<ComposerInputHandle | null>(null);
  /** 用户提供的十二列表格，保留转义、长编号及前导零。 */
  const sample = String.raw`| id | batch\_tag | pick\_bill\_date | delivery\_spot\_id | pick\_bill\_id | pick\_bill\_no | collect\_status | begin\_collect\_time | end\_collect\_time | allocate\_dtl | delete\_flag | update\_time |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 2093161985053044748 | 2093161985044656133 | 20260828 | 00000852 | 2093161972491100160 | 000126082800428 | 5 | 2026-08-28 15:40:15 | 2026-08-28 15:40:44 | 1 | 0 | 2026-08-28 18:07:13 |`;
  /** 可以替换样例，检查普通文本、命令及 Markdown 的同一粘贴路径。 */
  const [pasteSample, setPasteSample] = useState(sample);
  /** 使用真实任务消息组件复现网格字段中的宽表，避免只验证普通正文。 */
  const message = activity(
    {
      query: 'composer-bubble',
      title: '',
      summary: '',
      answer: '',
      activities: [{ type: 'userMessage', status: 'completed', text: sample, payload: { taskPushLayout: buildTaskPushLayout({ taskTitle: '宽表消息', taskType: 'requirement', taskDescription: sample }) } }],
    },
    0,
  );
  // 历史消息通过真实用户消息组件展示原文、评论和按需截图。
  if (parameters.has('browser-comments')) {
    message.text = '';
    message.payload = { browserComments: browserCommentQaSubmission().comments };
  }
  /** 仅普通浏览器 QA 注入附件返回值，不接触原生剪贴板或磁盘。 */
  useEffect(() => {
    if (window.zeus) return;
    window.zeus = {
      authorizeConversationFiles: async () => {
        await nextQaTask();
        await nextQaTask();
        return { resources: [{ name: '焦点检查.txt', kind: 'file', mime: 'text/plain', uploadRef: `qa:${crypto.randomUUID()}` }], failedCount: 0 };
      },
    } as NonNullable<Window['zeus']>;
    return () => {
      delete window.zeus;
    };
  }, []);
  /** 焦点检查结果直接显示，明确区分模拟附件与原生剪贴板。 */
  const [focusResult, setFocusResult] = useState('');
  return (
    <main
      className={`macos-ai-app zeus-shell session-codex-parity-v1 theme-${parameters.has('dark') ? 'dark' : 'light'}`}
      data-theme={parameters.has('dark') ? 'dark' : 'light'}
      style={{ display: 'block', boxSizing: 'border-box', minHeight: '100vh', padding: 24 }}
    >
      <h1>会话输入框与工具栏</h1>
      <p>Markdown 默认排版，点击内容直接修改；Shift+Enter 换行，Enter 记录发送原文。</p>
      <textarea aria-label="粘贴样例" value={pasteSample} onChange={(event) => setPasteSample(event.currentTarget.value)} style={{ display: 'block', width: '100%', height: 72, marginBlock: 12 }} />
      <label>
        <input type="checkbox" checked={readOnly} onChange={(event) => setReadOnly(event.currentTarget.checked)} />
        只读
      </label>
      <label>
        <input
          type="checkbox"
          checked={state.activeTurnId !== null}
          onChange={(event) =>
            setState((current) => ({
              ...current,
              conversationState: event.target.checked ? 'active_prework' : 'native_loading',
              activeTurnId: event.target.checked ? 'qa-turn' : null,
              startedTurnId: event.target.checked ? 'qa-turn' : null,
            }))
          }
        />
        响应进行中（清空草稿显示停止）
      </label>
      <button
        type="button"
        disabled={readOnly}
        onClick={() => {
          textareaRef.current?.focus();
          /** 目标为真实编辑节点，CodeMirror 的粘贴处理负责插入与撤销。 */
          const editor = document.querySelector('.structured-composer-editor [contenteditable="true"]');
          if (!editor) return;
          /** 仅使用固定样例构造粘贴内容。 */
          const data = new DataTransfer();
          data.setData('text/plain', pasteSample);
          editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        }}
      >
        模拟粘贴
      </button>
      <button
        type="button"
        disabled={readOnly}
        onClick={() => {
          if (textareaRef.current) void checkComposerTableEditing(textareaRef.current, sample).then(setFocusResult, (error) => setFocusResult(`失败：${String(error)}`));
        }}
      >
        检查表格单元格编辑
      </button>
      <button
        type="button"
        onClick={() => {
          try {
            setFocusResult(checkTaskPushPreferenceIsolation());
          } catch (error) {
            setFocusResult(`失败：${String(error)}`);
          }
        }}
      >
        检查推送偏好隔离
      </button>
      <button
        type="button"
        disabled={readOnly}
        onClick={() => {
          const control = document.querySelector<HTMLElement>('.structured-composer-editor [role="textbox"]');
          if (control && textareaRef.current) void checkAttachmentFocus(control, textareaRef.current).then(setFocusResult, (error) => setFocusResult(`失败：${String(error)}`));
        }}
      >
        检查附件粘贴焦点
      </button>
      <button
        type="button"
        disabled={readOnly}
        onClick={() => {
          const control = document.querySelector<HTMLElement>('.structured-composer-editor [role="textbox"]');
          const other = document.querySelector<HTMLElement>('textarea[aria-label="粘贴样例"]');
          if (control && textareaRef.current && other) void checkAttachmentFocus(control, textareaRef.current, other).then(setFocusResult, (error) => setFocusResult(`失败：${String(error)}`));
        }}
      >
        检查主动转移焦点
      </button>
      <button
        type="button"
        disabled={readOnly}
        onClick={() => {
          const control = document.querySelector<HTMLElement>('.structured-composer-editor [role="textbox"]');
          if (control && textareaRef.current) void checkAttachmentFocus(control, textareaRef.current, null).then(setFocusResult, (error) => setFocusResult(`失败：${String(error)}`));
        }}
      >
        检查意外失焦恢复
      </button>
      <output aria-label="附件焦点检查">{focusResult}</output>
      <div className="ai-workspace" style={{ display: 'block', height: 'auto', blockSize: 'auto', boxSizing: 'border-box', width: parameters.has('narrow') ? 360 : 1000, maxWidth: '100%', marginBlock: 24 }}>
        {parameters.has('history') ? (
          <div style={{ display: 'flex', height: 300 }}>
            <ConversationTranscript state={state} language={parameters.has('en') ? 'en-US' : 'zh-CN'} transcriptHydrated />
          </div>
        ) : null}
        <ConversationComposer
          textareaRef={textareaRef}
          state={state}
          language={parameters.has('en') ? 'en-US' : 'zh-CN'}
          readOnly={readOnly}
          permissionMode={settings.permissionMode}
          collaborationMode={settings.collaborationMode}
          runtimeSettings={settings}
          onRuntimeSettingsChange={setSettings}
          goalAvailable
          onSetGoal={(objective) => {
            setSubmitted(`目标：${objective}`);
            return true;
          }}
          capabilities={{
            generationId: 'qa',
            initializedAt: '',
            projectId: 'qa',
            preferredModel: 'qa-model',
            models: [
              {
                id: 'qa-model',
                model: 'GPT-6-Astra',
                sourceName: 'Codex',
                displayName: 'GPT-6-Astra',
                supportedReasoningEfforts: ['xhigh', 'max'],
                defaultReasoningEffort: 'max',
                serviceTiers: [{ id: 'priority', name: 'Fast', description: '预览速度状态' }],
              },
              {
                id: 'qa-long-model',
                model: 'Model with a deliberately long name for narrow window inspection',
                sourceName: 'Long provider name',
                supportedReasoningEfforts: ['xhigh', 'max'],
                defaultReasoningEffort: 'xhigh',
                serviceTiers: [],
              },
            ],
            codexAccount: { generationId: 'qa', requiresOpenaiAuth: false, signedIn: false, accountType: null, planType: null },
          }}
          onChooseAttachments={async () => {
            /** 通过真实附件草稿路径加入固定样例。 */
            const attachments = await chooseComposerQaAttachments();
            setState((current) => ({ ...current, attachments: [...current.attachments, ...attachments] }));
          }}
          onAddAttachments={(attachments) => setState((current) => ({ ...current, attachments: [...current.attachments, ...attachments] }))}
          onRemoveAttachment={(attachment) => setState((current) => ({ ...current, attachments: current.attachments.filter((candidate) => candidate !== attachment) }))}
          onContextDraftChange={(contextDraft) => setState((current) => ({ ...current, contextDraft }))}
          onRemoveBrowserSubmission={() => setState((current) => ({ ...current, browserSubmission: null }))}
          onDraftChange={(draft) => setState((current) => ({ ...current, draft }))}
          onSubmit={(_delivery, settings) => {
            // 当前验收页不加载技能目录，提交正文必须逐字符等于原始草稿。
            if (settings?.promptText !== state.draft) throw new Error('格式预览改变了发送原文。');
            setSubmitted(`原文逐字符一致：是\n${JSON.stringify(settings, null, 2)}`);
            setState((current) => ({ ...current, draft: '' }));
          }}
          onInterrupt={async () => {
            /** 保留停止请求的等待阶段，核对真实按钮的加载动画与重复点击禁用。 */
            setState((current) => ({ ...current, busyOperation: 'interrupt' }));
            setSubmitted('正在停止预览响应…');
            await new Promise((resolve) => window.setTimeout(resolve, 1200));
            setSubmitted('已停止预览响应');
            setState((current) => ({ ...current, busyOperation: null, conversationState: 'native_loading', activeTurnId: null, startedTurnId: null }));
          }}
        />
      </div>
      <div className="qa-composer-message-preview" style={{ display: 'flex', flexDirection: 'column', width: parameters.has('narrow') ? 360 : 1000, maxWidth: '100%' }}>
        <ThreadItemView item={message} language="zh-CN" />
      </div>
      <output aria-label="当前草稿" style={{ display: 'block', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {JSON.stringify(state.draft)}
      </output>
      <pre aria-label="发送内容" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {submitted}
      </pre>
    </main>
  );
}

/** 让浏览器提交本轮 React 更新，模拟附件读取跨越事件循环。 */
function nextQaTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 复用实际 Reducer 核对本地首帧与交错回执，不连接 Provider 或创建真实提交。 */
export function checkImmediateSendProjection(): void {
  /** 已结束轮次的队列刷新尚未到达，是误显示排队的关键状态。 */
  const idle: NativeSessionState = {
    ...createInitialSessionState(),
    conversationId: 'qa-send-continuity',
    conversationState: 'native_idle',
    queue: { throughEventSeq: 0, state: { type: 'active', turnId: 'previous-turn', phase: 'prework' }, submissions: [] },
    terminalTurnIds: { 'previous-turn': 'completed' },
  };
  /** 首次发送与连接恢复复用同一消息身份和原文。 */
  const action = {
    type: 'send_started' as const,
    clientUserMessageId: 'qa-immediate-send',
    draft: '这条输入应立即出现在会话正文。',
    attachments: [],
    submittedAttachments: [],
    browserSubmission: null,
    browserComments: [],
    contextDraft: idle.contextDraft,
    delivery: 'queue' as const,
    previousConversationState: idle.conversationState,
    startedAt: '2026-10-20T02:00:00Z',
  };
  /** 首帧直接拥有正文，旧队列不能接管它。 */
  const submitted = sessionReducer(idle, action);
  if (submitted.items[submitted.itemOrder[0]!]!.text !== action.draft || composerQueuedSubmissions(submitted).length) throw new Error('已结束轮次后的发送未立即进入正文');
  /** 权威排队回执先到、旧轮次队列未清理时，队首同样保留在正文。 */
  const receipt = { id: 'qa-submission', clientUserMessageId: action.clientUserMessageId, content: action.draft, status: 'queued', delivery: 'queue' as const, position: 0, pausedReason: null };
  if (composerQueuedSubmissions({ ...submitted, queue: { ...idle.queue!, waitReason: 'current_turn', submissions: [receipt] } }).length) throw new Error('接纳回执把空闲队首误移入排队区');
  /** 自身派发后再次投影原消息，不能将它改成等待自身结束。 */
  const active: NativeSessionState = { ...submitted, activeTurnId: 'own-turn', queue: { throughEventSeq: 1, state: { type: 'active', turnId: 'own-turn', phase: 'prework' }, submissions: [] } };
  if (composerQueuedSubmissions(sessionReducer(active, action)).length) throw new Error('原消息被自己的运行状态移入队列');
  if (composerQueuedSubmissions({ ...active, queue: { ...active.queue!, submissions: [receipt] } }).length !== 1) throw new Error('权威活动队列的等待输入被隐藏');
  /** 真正追加到活动轮次后的另一条输入仍保留排队语义。 */
  const queued = sessionReducer(active, { ...action, clientUserMessageId: 'qa-next-message' });
  if (composerQueuedSubmissions(queued).length !== 1) throw new Error('活动轮次后的真实排队丢失');
  if (composerQueuedSubmissions({ ...queued, terminalTurnIds: { ...queued.terminalTurnIds, 'own-turn': 'completed' } }).length) throw new Error('轮次结束后本地消息仍卡在队列');
}

/** 在既有浏览器场景中重放真实输入事件，核对表格编辑、撤销和原文一致性。 */
async function checkComposerTableEditing(input: ComposerInputHandle, sample: string): Promise<string> {
  /** 宽表必须在气泡内滚动，外层网格不能按表格最小内容宽度撑开。 */
  const bubble = document.querySelector<HTMLElement>('.qa-composer-message-preview .session-thread-item')!;
  /** 只允许表格自身承载超出气泡的列。 */
  const scroll = bubble.querySelector<HTMLElement>('.table-node-wrapper')!;
  if (bubble.clientWidth <= 0 || bubble.scrollWidth > bubble.clientWidth + 2 || scroll.scrollWidth <= scroll.clientWidth) throw new Error('宽表未限制在气泡内滚动');
  scroll.scrollLeft = 100;
  if (scroll.scrollLeft <= 0) throw new Error('宽表无法横向滚动');
  scroll.scrollLeft = 0;
  /** 等待独立表格渲染根提交，不将静态 DOM 视为交互结果。 */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  /** 样例通过当前编辑器的真实粘贴链路替换，检查也可重复运行。 */
  async function paste(text: string): Promise<void> {
    input.focus();
    input.setSelectionRange(0, input.value.length);
    const editor = document.querySelector('.structured-composer-editor .cm-content');
    const data = new DataTransfer();
    data.setData('text/plain', text);
    editor?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    await settle();
    if (input.value !== text) throw new Error('粘贴原文发生变化');
  }
  /** 点击真实单元格后写入原生输入事件，验证重绘仍复用同一输入节点。 */
  async function edit(row: number, column: number, value: string): Promise<HTMLInputElement> {
    const cell = document.querySelectorAll<HTMLTableRowElement>('.composer-md-table tr')[row]?.cells[column];
    cell?.click();
    await settle();
    const field = cell?.querySelector('input');
    if (!field) throw new Error(`第 ${row + 1} 行第 ${column + 1} 列未进入单元格编辑`);
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    if (!field.isConnected || document.activeElement !== field || document.querySelectorAll('.composer-md-table table').length !== 1) throw new Error('编辑时重建输入节点或撤掉表格');
    return field;
  }
  await paste(sample);
  const changed = sample.replace('00000852', '00000999');
  const field = await edit(1, 3, '00000999');
  if (input.value !== changed) throw new Error('修改单元格损坏其他原文');
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true }));
  await settle();
  if (input.value !== sample) throw new Error('撤销没有恢复原文');
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await settle();
  if (input.value !== changed) throw new Error('重做没有恢复编辑');
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle();
  if (input.value !== changed || document.querySelector('.composer-md-cell-input')) throw new Error('单元格回车误发送或未完成编辑');
  await paste('| a | b | c |\n| --- | --- | --- |\n| 1 | | 3 |\n| only |');
  await edit(1, 1, 'A | B');
  if (!input.value.includes('| 1 | A \\| B| 3 |')) throw new Error('空列定位或竖线转义失败');
  await edit(2, 2, '尾列');
  if (!input.value.endsWith('| only |  | 尾列')) throw new Error('缺失尾列定位失败');
  await paste('| a | b |\n| --- | --- |\n| # 字面文本 | **粗体** |');
  if (document.querySelector('.composer-md-table h1') || !document.querySelector('.composer-md-table strong')) throw new Error('单元格内联格式被当作整篇 Markdown 解析');
  await edit(1, 0, 'A ');
  await edit(1, 0, 'A B');
  if (!input.value.includes('| A B | **粗体** |')) throw new Error('单元格内空格输入丢失');
  await paste(sample);
  await edit(1, 3, '00000999');
  return '通过：气泡内横向滚动、十二列表格原位编辑、长编号与前导零、节点和焦点保持、撤销重做、回车不发送、空列及缺失尾列、竖线转义、单元格内联格式。';
}

/** 用隔离存储重放推送后再改会话配置，不接触用户偏好或执行真实任务。 */
function checkTaskPushPreferenceIsolation(): string {
  /** 复用生产写入接口，存储只在本次检查期间存在。 */
  const records = new Map<string, string>();
  /** 使用与浏览器存储一致的最小读写接口。 */
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => {
      records.set(key, value);
    },
  };
  /** 仅偏好字段参与保存，其余任务内容不进入本场景。 */
  const form = { model: 'push-model', effort: 'high', serviceTier: { type: 'standard' }, workMode: 'plan', permissionMode: 'auto', workspaceMode: 'worktree', workspaceModeSelected: true } as TaskModelPushForm;
  writeTaskModelPushPreferences(storage, 'qa-project', form);
  writeConversationRuntimePreferences(storage, 'qa-project', 'task_development', { model: 'conversation-model', effort: 'low', serviceTier: { type: 'standard' }, collaborationMode: 'default', permissionMode: 'read-only' });
  /** 会话偏好已被改写，推送仍应恢复自己的选择。 */
  const restored = readTaskModelPushPreferences(storage, 'qa-project');
  if (restored?.model !== form.model || restored.effort !== form.effort || restored.workMode !== form.workMode || restored.permissionMode !== form.permissionMode || restored.workspaceMode !== form.workspaceMode)
    throw new Error('会话配置覆盖了上次推送选择');
  if (readTaskModelPushPreferences(storage, 'other-project') !== null) throw new Error('推送偏好跨项目串用');
  /** 未配置推送的项目继续使用既有会话默认值。 */
  for (const key of records.keys()) if (key.includes('task-model-push-preferences')) records.delete(key);
  if (readTaskModelPushPreferences(storage, 'qa-project')?.model !== 'conversation-model') throw new Error('首次推送未恢复会话默认值');
  return '通过：模型、等级、工作模式、权限和工作区选择不被会话覆盖，项目隔离及首次推送默认值正常。';
}

/** 在真实编辑节点上粘贴文件，检查处理中可输入、完成后的焦点和原选区。 */
async function checkAttachmentFocus(control: HTMLElement, input: ComposerInputHandle, other?: HTMLElement | null): Promise<string> {
  input.focus();
  input.setSelectionRange(0, Math.min(2, input.value.length));
  /** 原文选区不应因为添加附件而移动到末尾。 */
  const start = input.selectionStart;
  const end = input.selectionEnd;
  const count = document.querySelectorAll('.pending-resource-card').length;
  const data = new DataTransfer();
  data.items.add(new File(['qa'], '焦点检查.txt', { type: 'text/plain' }));
  control.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  await nextQaTask();
  if (control.matches(':disabled') || document.activeElement !== control) throw new Error('附件处理中输入框丢失焦点或被禁用');
  if (other) other.focus();
  else if (other === null) control.blur();
  // 读取结果、附件回写和焦点完成回调分别推进，不用延长固定等待掩盖失败。
  await nextQaTask();
  await nextQaTask();
  await nextQaTask();
  if (document.querySelectorAll('.pending-resource-card').length <= count) throw new Error('附件未进入真实输入组件');
  if (document.activeElement !== (other ?? control)) throw new Error(other ? '主动转移焦点后被抢回' : '附件完成后光标丢失');
  if (!other && (input.selectionStart !== start || input.selectionEnd !== end)) throw new Error('附件改变了原选区');
  return other ? '通过：附件已加入，用户新焦点保持不变' : other === null ? '通过：意外失焦后恢复原输入框及选区' : '通过：附件已加入，处理中可输入，光标与选区保持不变';
}

/** 粘贴“文件路径 + 说明文字”：路径变成附件，说明文字必须留在同一个字段里。 */
async function checkAttachmentPasteText(control: HTMLInputElement | HTMLTextAreaElement, pathLine: string, note: string): Promise<string> {
  const before = control.value;
  const cardsBefore = document.querySelectorAll('.task-create-modal .pending-resource-card').length;
  control.focus();
  control.setSelectionRange(before.length, before.length);
  const data = new DataTransfer();
  data.setData('text/plain', `${pathLine}\n${note}`);
  control.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  // 读取回执、附件回写和 React 重渲染分别推进，不用固定等待掩盖失败。
  await nextQaTask();
  await nextQaTask();
  await nextQaTask();
  await nextQaTask();
  if (control.value !== `${before}${note}`) throw new Error(`正文未按预期回填，当前内容为 ${JSON.stringify(control.value)}`);
  if (document.querySelectorAll('.task-create-modal .pending-resource-card').length <= cardsBefore) throw new Error('剪贴板里的文件路径没有变成附件');
  return '通过：路径变成附件，说明文字完整留在原字段，路径本身没有混进正文';
}

/** 真实任务创建表单；地址参数选择需求、缺陷或优化，以及对应粘贴字段。 */
function TaskPasteFocusQa() {
  /** 本页只更新草稿，不提交任务。 */
  const parameters = new URLSearchParams(window.location.search);
  /** 粘贴“文件路径 + 说明文字”的验收样例，路径行模拟剪贴板里的会话文件绝对路径。 */
  const clipboardPathLine = '/Users/qa/.zeus/providers/codex/sessions/2026/09/20/rollout-qa.jsonl';
  /** 路径被附件消费后应当留在字段里的说明文字。 */
  const clipboardNote = '读取会话文件，分析显示效果是否有优化空间。';
  const [form, setForm] = useState(() => ({
    ...buildTaskCreateInitialForm('zh-CN'),
    projectId: 'qa',
    taskType: (parameters.get('type') ?? 'requirement') as 'requirement' | 'defect' | 'optimization',
    title: '附件焦点检查',
    description: '继续输入任务说明',
    defectCurrentState: '当前状态',
    defectExpectedOutcome: '预期结果',
    defectReproductionSteps: '复现步骤',
    optimizationCurrentState: '当前状态',
    optimizationExpectedOutcome: '预期结果',
    tags: '焦点',
    ...(parameters.has('images')
      ? { attachments: Array.from({ length: 6 }, (_, index) => ({ path: `qa:image-${index}`, name: `页面参考 ${index + 1}.svg`, kind: 'image' as const, field: 'description' as const, mimeType: 'image/svg+xml' })) }
      : {}),
  }));
  /** 保留真实标题控件供弹窗初始焦点使用。 */
  const titleRef = useRef<HTMLInputElement | null>(null);
  /** 页面打开后运行一次现有组件的粘贴检查，结果显示在弹窗提示区。 */
  const [result, setResult] = useState(parameters.has('images') ? '' : '正在检查附件粘贴焦点');
  useEffect(() => {
    if (parameters.has('images')) return;
    const timer = setTimeout(() => {
      const control = document.getElementById(`task-create-${parameters.get('field') ?? 'description'}-input`);
      if (!(control instanceof HTMLTextAreaElement) && !(control instanceof HTMLInputElement)) {
        setResult('失败：目标字段未挂载');
        return;
      }
      const pending = parameters.has('paste-text') ? checkAttachmentPasteText(control, clipboardPathLine, clipboardNote) : checkAttachmentFocus(control, control, parameters.has('move') ? (titleRef.current ?? undefined) : undefined);
      void pending.then(setResult, (error) => setResult(`失败：${String(error)}`));
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  return (
    <TaskCreateModal
      open
      projects={[]}
      copy={getLanguageCopy('zh-CN').taskWorkspace}
      form={form}
      busy={false}
      titleInputRef={titleRef}
      parentTasks={[]}
      error={result}
      onProjectChange={(projectId) => setForm((current) => ({ ...current, projectId }))}
      onFormChange={(field, value) => setForm((current) => ({ ...current, [field]: value }))}
      onTaskTypeChange={(taskType) => setForm((current) => ({ ...current, taskType: taskType as typeof current.taskType }))}
      onPriorityChange={(priority) => setForm((current) => ({ ...current, priority }))}
      onParentChange={(parentTaskId) => setForm((current) => ({ ...current, parentTaskId }))}
      onReadClipboardResources={async () => {
        await nextQaTask();
        await nextQaTask();
        return {
          resources: [{ path: `qa:${crypto.randomUUID()}`, name: '焦点检查.txt', kind: 'file', mimeType: 'text/plain' }],
          // 真实 Main 在路径变成附件后只回传剩余正文；这里按同一契约返回验收样例。
          text: parameters.has('paste-text') ? clipboardNote : '',
        };
      }}
      onAuthorizeFiles={async (files) => {
        // 浏览器已经给出 File 时模拟授权回执，不再依赖系统剪贴板读取。
        await nextQaTask();
        await nextQaTask();
        return {
          resources: files.map((file) => ({ path: `qa:${crypto.randomUUID()}`, name: file.name, kind: file.type.startsWith('image/') ? ('image' as const) : ('file' as const), mimeType: file.type, size: file.size })),
          failedCount: 0,
        };
      }}
      onMaterializeResources={async () => []}
      onLoadAttachmentPreview={
        parameters.has('images')
          ? async (path) => {
              // 固定等待和失败样例用于检查占位；其他缩略图直接由真实组件解码。
              if (path === 'qa:image-4' && parameters.has('loading')) return new Promise(() => {});
              if (path === 'qa:image-5' && parameters.has('loading')) return null;
              return {
                mimeType: 'image/svg+xml',
                previewUrl: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#f2f1fb"/><rect x="20" y="20" width="280" height="64" rx="8" fill="white" stroke="#c5bfea"/><text x="36" y="58" font-size="18" fill="#4e4591">页面参考 ${path.slice(-1)}</text><path d="M160 84v26" stroke="#9185ca"/><rect x="70" y="110" width="180" height="44" rx="8" fill="white" stroke="#c5bfea"/></svg>`)}`,
              };
            }
          : undefined
      }
      onAddAttachments={(attachments) => setForm((current) => ({ ...current, attachments: [...current.attachments, ...attachments] }))}
      onRemoveAttachment={(path) => setForm((current) => ({ ...current, attachments: current.attachments.filter((attachment) => attachment.path !== path) }))}
      onParseThirdPartyLink={async () => ({ kind: 'unsupported' })}
      onApplyThirdPartyTaskInfo={() => undefined}
      onOpenThirdPartyLink={async () => false}
      onClose={() => undefined}
      onSubmit={(event) => event.preventDefault()}
    />
  );
}

/** 复用真实询问组件的手动验收入口，不连接或冒充真实模型。 */
function QuestionQa() {
  /** 同一真实组件入口覆盖语言、主题和窄分栏。 */
  const parameters = new URLSearchParams(window.location.search);
  /** 语言只控制展示，不改变问题与答案内容。 */
  const language = parameters.has('en') ? 'en-US' : 'zh-CN';
  /** 场景通过地址参数切换，刷新可重置本次提交次数。 */
  const scenario = parameters.get('case') ?? 'single';
  /** 保留生产表单交出的附件，供提交与历史回显核对。 */
  const [answerAttachments, setAnswerAttachments] = useState<Record<string, NativeConversationAttachment[]>>({});
  /** 预览消息使用同一附件顺序构建每题位置。 */
  const attachments = Object.values(answerAttachments).flat();
  let attachmentOffset = 0;
  const answerAttachmentIndices = Object.fromEntries(Object.entries(answerAttachments).map(([id, entries]) => [id, entries.map(() => attachmentOffset++)]));
  /** PLAN 真实已答题记录用于对照，跨轮次场景复现用户反馈。 */
  const synchronous = scenario === 'plan' || scenario === 'multiple' || scenario === 'plan-freeform';
  /** 另发消息属于新的执行轮次，不能依赖原题仍在首屏。 */
  const asNewMessage = scenario === 'newturn' || scenario === 'closed';
  /** 独立问题身份避免各场景草稿串用。 */
  const identity = `qa-question-${scenario}`;
  /** 答复送达通过按钮推进，以便观察接收和送达的区别。 */
  const [delivery, setDelivery] = useState(parameters.has('pending') ? 'dispatching' : scenario === 'delivered' || parameters.has('answered') ? 'resolved' : '');
  /** 已接收的表单立即收起，可手动重新挂载检查草稿。 */
  const [open, setOpen] = useState(true);
  /** 次数与正文是浏览器交互检查的可见证据。 */
  const [calls, setCalls] = useState(0);
  /** 保存当前已接收的回答。 */
  const [answers, setAnswers] = useState<Record<string, { answers: string[] }>>({
    question_1: { answers: [scenario === 'newturn' ? '0.3.111' : scenario === 'freeform' || parameters.has('custom') ? '不需要你测\n请继续完成样式优化，并保留长文本换行。' : '手动调整后，关闭再打开同一个任务的代码交付窗口'] },
    ...(scenario === 'multi' ? { question_2: { answers: ['上次的屏幕'] } } : {}),
  });
  /** 与截图一致的长标题和选项，也覆盖只有自由输入的问题。 */
  const questions = [
    {
      title:
        scenario === 'newturn'
          ? '能看到最新模型的那位用户，Zeus「关于」里显示的具体版本号是多少？需要确认是否也是 0.3.111，才能排除安装包版本差异。'
          : '尺寸会在哪一步变回去？我已确认本机有保存记录，这个信息能帮我区分保存错误和重新打开时的恢复错误。',
      ...(scenario === 'freeform' || scenario === 'newturn' || scenario === 'plan-freeform' ? {} : { options: ['手动调整后，关闭再打开同一个任务的代码交付窗口', '重启 Zeus 后，再打开代码交付窗口', '切换到另一个任务的代码交付窗口'] }),
    },
    ...(scenario === 'multi' ? [{ title: '第二个问题：请选择窗口位置。', options: ['上次的屏幕', '当前屏幕'] }] : []),
  ];
  /** 活动问题携带答复账本；ledger 参数单独覆盖未载入用户回答的历史。 */
  const item: NativeSessionItemBuffer = {
    key: identity,
    conversationId: 'qa-questions',
    threadId: 'qa-thread',
    turnId: 'qa-turn',
    itemId: identity,
    providerItemId: identity,
    type: 'agentMessage',
    status: 'completed',
    phase: 'prework',
    text: questions.map((question) => question.title).join('\n'),
    resources: [],
    payload: { delivery: 'async', questions, ...(delivery ? { questionResponse: { status: delivery, answer: { providerItemId: identity, providerTurnId: 'qa-turn', answers } } } : {}) },
  };
  /** 合成用户消息经过完整生产时间线，检查回答卡片及消息操作。 */
  const reply: NativeSessionItemBuffer = {
    ...item,
    key: `${identity}-reply`,
    turnId: asNewMessage ? 'qa-answer-turn' : item.turnId,
    itemId: `${identity}-reply`,
    providerItemId: delivery === 'resolved' ? `${identity}-reply` : undefined,
    type: 'userMessage',
    phase: 'user',
    status: delivery === 'resolved' ? 'completed' : 'steering',
    optimistic: delivery !== 'resolved',
    text: formatAsyncQuestionAnswer(asyncMessageQuestions(item.payload), answers),
    payload: {
      delivery: asNewMessage ? 'queue' : 'steer_now',
      attachments,
      questionAnswer: { providerItemId: identity, providerTurnId: item.turnId, answers, answerAttachmentIndices, questions: asyncMessageQuestions(item.payload), ...(asNewMessage ? { asNewMessage: true } : {}) },
    },
  };
  /** 单独保留账本模式，避免只验同一页同时有问答的情况。 */
  const showReply = Boolean(delivery) && !parameters.has('ledger') && !synchronous;
  /** 只建立组件需要的会话状态，其余沿用生产初始值。 */
  const state: NativeSessionState = {
    ...createInitialSessionState(),
    conversationId: item.conversationId,
    activeTurnId: asNewMessage && delivery ? reply.turnId : item.turnId,
    transportState: 'ready',
    conversationState: 'active_prework',
    items: { ...(parameters.has('orphan') || synchronous ? {} : { [identity]: item }), ...(showReply ? { [reply.key]: reply } : {}) },
    itemOrder: [...(parameters.has('orphan') || synchronous ? [] : [identity]), ...(showReply ? [reply.key] : [])],
    terminalTurnIds: { ...(asNewMessage ? { [item.turnId]: 'completed' as const } : {}), ...(parameters.has('finished') ? { [reply.turnId]: 'completed' as const } : {}) },
    pendingRequests:
      synchronous && delivery
        ? [
            {
              id: identity,
              conversationId: item.conversationId,
              turnId: item.turnId,
              itemId: identity,
              generationId: 'qa',
              type: 'request_user_input',
              status: 'resolved',
              payload: { questions: asyncMessageQuestions(item.payload) },
              response: { answers, answerAttachments },
              containsSecret: false,
              expiresAt: null,
              createdAt: '',
              resolvedAt: '',
            },
          ]
        : [],
  };

  /** 模拟有延迟的接收；失败场景必须保留真实表单中的选择和输入。 */
  async function accept(_item: NativeSessionItemBuffer, nextAnswers: Record<string, { answers: string[] }>, _asNewMessage: boolean, nextAttachments: Record<string, NativeConversationAttachment[]> = {}): Promise<void> {
    /** 附件验收模式要求实际表单提交文件，防止开了入口却漏传。 */
    if (parameters.has('attachments') && !Object.values(nextAttachments).some((entries) => entries.length > 0)) throw new Error('附件未随答案提交');
    setAnswerAttachments(nextAttachments);
    setCalls((count) => count + 1);
    await new Promise((resolve) => window.setTimeout(resolve, 800));
    if (scenario === 'failed') throw Object.assign(new Error('验收用提交失败'), { code: 'ZEUS_COMMAND_DELIVERY_IDEMPOTENCY_CONFLICT' });
    setAnswers(nextAnswers);
    setDelivery('dispatching');
  }

  return (
    <main className={`macos-ai-app zeus-shell qa-page theme-${parameters.has('dark') ? 'dark' : 'light'}`} data-theme={parameters.has('dark') ? 'dark' : 'light'}>
      <style>{'.qa-page { display: block !important; box-sizing: border-box; width: 100%; height: auto; overflow: auto; min-width: 0; }'}</style>
      <h1>PLAN 与异步询问共用表单验收</h1>
      <nav aria-label="询问场景">
        {['single', 'plan', 'plan-freeform', 'multi', 'multiple', 'freeform', 'failed', 'closed', 'delivered', 'newturn'].map((name) => (
          <a key={name} href={`?questions&case=${name}`} style={{ marginRight: 16 }}>
            {name}
          </a>
        ))}
      </nav>
      <p role="status">
        提交次数：{calls}；送达状态：{delivery || '未提交'}
      </p>
      <button type="button" onClick={() => setOpen((value) => !value)}>
        切换表单挂载
      </button>
      <button type="button" disabled={!delivery} onClick={() => setDelivery('resolved')}>
        确认送达
      </button>
      <section
        className={`workspace-detail-pane session-codex-parity-v1 theme-${parameters.has('dark') ? 'dark' : 'light'}`}
        data-theme={parameters.has('dark') ? 'dark' : 'light'}
        style={{ maxWidth: parameters.has('narrow') ? 360 : 900, margin: '24px auto' }}
      >
        <ConversationTranscript state={state} language={language} transcriptHydrated onOpenAsyncQuestion={() => setOpen(true)} />
        {open && !delivery ? (
          <div className="session-interaction-dock">
            {synchronous ? (
              <RequestUserInputPanel
                request={{ id: identity, expiresAt: null }}
                questions={normalizeRequestQuestions({ payload: { questions: asyncMessageQuestions(item.payload).map((question) => ({ ...question, multiple: scenario === 'multiple' })) } })}
                language={language}
                autoFocus
                onChooseAttachments={chooseComposerQaAttachments}
                onRespond={async (_id, response) => {
                  await accept(item, response.answers as typeof answers, false, response.answerAttachments as Record<string, NativeConversationAttachment[]> | undefined);
                  setOpen(false);
                }}
              />
            ) : (
              <AsyncQuestionPanel item={item} state={state} language={language} onChooseAttachments={chooseComposerQaAttachments} onAnswer={accept} onDismiss={() => setOpen(false)} />
            )}
          </div>
        ) : null}
      </section>
      <ApplicationErrorDialogHost language="zh-CN" />
    </main>
  );
}

/** 浏览器使用合成图片；已有原生桥时保持真实读取，不覆盖 Electron 的能力。 */
function TaskPushImagesQa() {
  /** 读取次数用于发现重渲染导致的重复加载。 */
  const [reads, setReads] = useState(0);
  /** 只在浏览器预览桥就绪后挂载图片组件。 */
  const [ready, setReady] = useState(false);
  /** 模拟推送配置变化，图片身份保持不变。 */
  const [revision, setRevision] = useState(0);
  /** 外层弹窗必须在图片关闭后保持打开。 */
  const [open, setOpen] = useState(false);
  /** 四个来源故意使用同名文件，以稳定标识区分。 */
  const sources = ['current', 'parent', 'related', 'supplemental'];
  /** 原生验收可指向当前 Test 身份下已准备的附件目录。 */
  const imageRoot = new URLSearchParams(window.location.search).get('imageRoot') ?? '/qa';
  /** 来源仅传入预览组件，不写回任务布局。 */
  const attachments: NativeConversationAttachment[] = [...sources, 'missing'].map((source) => ({ name: '同名.png', mime: 'image/png', size: 1, kind: 'image', localPath: `${imageRoot}/${source}.png`, taskPushAttachmentKey: source }));
  /** 每个字段只通过附件标识绑定来源。 */
  const promptAttachment = (source: string) => ({ key: source, name: '同名.png', kind: 'image' as const, field: 'description' as const });
  /** 使用实际布局构建器，覆盖字段图片和补充图片的共同入口。 */
  const layout = buildTaskPushLayout({
    taskTitle: '当前任务',
    taskType: 'requirement',
    taskDescription: '蓝色图片',
    attachments: [promptAttachment('current')],
    parentContexts: [{ taskId: 'parent', taskCode: '父任务', taskTitle: '父任务', taskType: 'requirement', taskDescription: '绿色图片', attachments: [promptAttachment('parent')], conversationPaths: [] }],
    relatedContexts: [{ taskId: 'related', taskCode: '关联任务', taskTitle: '关联任务', taskType: 'requirement', taskDescription: '红色图片', attachments: [promptAttachment('related')], conversationPaths: [] }],
    supplementalAttachments: [promptAttachment('supplemental'), promptAttachment('missing')],
    supplementalInfo: '紫色图片；缺失图片明确失败。',
  });

  useEffect(() => {
    if (window.zeus) {
      setReady(true);
      return;
    }
    /** 固定色块只用于人工组件检查，不访问文件或模型服务。 */
    const colors: Record<string, string> = { current: '#2878d4', parent: '#24844b', related: '#ca4848', supplemental: '#804ac4' };
    /** 按请求路径返回不同图片，缺失来源返回明确失败。 */
    const loadPreview = async (path: string) => {
      setReads((count) => count + 1);
      const source = path.split('/').at(-1)?.replace('.png', '') ?? '';
      if (!colors[source]) return null;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="${colors[source]}"/><text x="12" y="84" fill="white" font-size="25">${source}</text></svg>`;
      return { previewUrl: `data:image/svg+xml,${encodeURIComponent(svg)}`, mimeType: 'image/svg+xml' };
    };
    window.zeus = { getTaskAttachmentPreview: loadPreview } as NonNullable<Window['zeus']>;
    setReady(true);
    return () => {
      delete window.zeus;
    };
  }, []);

  return (
    <main className="macos-ai-app zeus-shell qa-page">
      <h1>推送图片预览验收</h1>
      <Button disabled={!ready} onClick={() => setOpen(true)}>
        打开推送预览
      </Button>
      <output>
        读取次数：{reads}；配置更新：{revision}；推送弹窗：{open ? '打开' : '关闭'}
      </output>
      {open ? (
        <ModalPortal onDismiss={() => setOpen(false)}>
          <form
            className="task-model-push-modal zeus-solid-form-surface"
            role="dialog"
            aria-label="图片验收推送弹窗"
            onSubmit={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setOpen(false);
            }}
          >
            <div className="task-model-push-body">
              <Button onClick={() => setRevision((value) => value + 1)}>更新配置</Button>
              <TaskPushLayoutPreview layout={layout} language="zh-CN" previewAttachments={attachments} />
              <Button onClick={() => setOpen(false)}>关闭推送预览</Button>
            </div>
          </form>
        </ModalPortal>
      ) : null}
    </main>
  );
}

/** 人工验收使用的错误来源；合成内容不调用 AI 服务或修改任务。 */
const copyErrorScenes: Array<{ id: string; title: string; error: UserFacingErrorCause; archive?: boolean }> = [
  { id: 'login', title: '未登录', error: { code: 'ZEUS_UNIFIED_QUEUE_HEAD_FAILED', message: 'Queue paused', cause: { code: 'ZEUS_CODEX_LOGIN_REQUIRED', message: 'Sign-in required' } } },
  { id: 'permission', title: '权限不足', error: { code: 'EACCES', message: 'Permission denied: /Users/example/private/data' } },
  { id: 'connection', title: '连接中断', error: { code: 'ECONNRESET', message: 'Connection reset' } },
  {
    id: 'stream',
    title: '回复流断开',
    error: {
      code: 'ZEUS_CODEX_TURN_FAILED',
      message: 'stream disconnected before completion: Please include the request ID 5a794051-cd4c-45b3-8f47-8187e7cd7a75.',
      cause: { code: 'responseStreamDisconnected', message: 'stream disconnected before completion: Please include the request ID 5a794051-cd4c-45b3-8f47-8187e7cd7a75.' },
    },
  },
  { id: 'quota', title: '用量限制', error: { code: 'insufficient_quota', message: 'Usage limit reached' } },
  { id: 'rejected', title: '模型拒绝', error: { code: 'content_filter', message: 'Request declined by model service' } },
  { id: 'configuration', title: '配置错误', error: { code: 'ZEUS_MODEL_API_KEY_REQUIRED', message: 'API key missing' } },
  {
    id: 'archive',
    title: '归档受阻',
    archive: true,
    error: { code: 'ZEUS_NATIVE_CONVERSATION_IN_PROGRESS', message: 'Conversation has unfinished work', cause: { code: 'ZEUS_CONVERSATION_ARCHIVE_PENDING_REQUEST', message: 'Pending approval' } },
  },
  { id: 'unknown', title: '原因未知与脱敏', error: { code: 'ZEUS_UNRECOGNIZED_EXAMPLE', message: 'Unexpected failure api_key=qa-secret-value token=qa-token-value /Users/example/private-file\nBearer qa-bearer-value' } },
  { id: 'outcome', title: '结果未确认', error: { code: 'ZEUS_CONVERSATION_DISPATCH_COMMAND_OUTCOME_UNKNOWN', message: 'Result unconfirmed', cause: { code: 'ECONNRESET', message: 'Connection interrupted after write' } } },
  { id: 'unsent', title: '恢复未发消息', error: { code: 'ZEUS_RECOVERED_UNSENT_CONFIRMATION_REQUIRED', message: 'Recovered unsent message' } },
];

/** 构造回复流断开的真实会话消息预览；恢复只改变显示状态，不重发原请求。 */
function createStreamRecoveryQaState(error: UserFacingErrorCause, recovering: boolean): NativeSessionState {
  /** 同一轮保留用户输入、已收到的回答和失败终态。 */
  const items: NativeSessionItemBuffer[] = [
    {
      key: 'stream-user',
      conversationId: 'copy-stream-qa',
      threadId: 'copy-stream-thread',
      turnId: 'copy-stream-turn',
      itemId: 'stream-user',
      type: 'userMessage',
      phase: 'user',
      text: '请继续完成当前任务。',
      status: 'completed',
      payload: {},
      resources: [],
      updatedAt: '2026-09-23T09:59:30.000Z',
    },
    {
      key: 'stream-answer',
      conversationId: 'copy-stream-qa',
      threadId: 'copy-stream-thread',
      turnId: 'copy-stream-turn',
      itemId: 'stream-answer',
      type: 'agentMessage',
      phase: 'final_answer',
      text: '已经完成主要处理，并保留了当前回答。',
      status: 'completed',
      payload: {},
      resources: [],
      updatedAt: '2026-09-23T09:59:33.000Z',
    },
  ];
  return {
    ...createInitialSessionState(),
    conversationId: 'copy-stream-qa',
    transportState: 'ready',
    conversationState: 'idle',
    items: Object.fromEntries(items.map((item) => [item.key, item])),
    itemOrder: items.map((item) => item.key),
    turnsByProviderId: {
      'copy-stream-turn': {
        id: 'copy-stream-turn',
        providerTurnId: 'copy-stream-turn',
        submissionId: null,
        status: 'failed',
        error: {
          category: 'network',
          code: error.code ?? null,
          message: error.message,
          providerStatus: 'failed',
          additionalDetails: [],
          cause: error.cause,
        },
        startedAt: '2026-09-23T09:59:30.000Z',
        completedAt: '2026-09-23T09:59:34.000Z',
        createdAt: '2026-09-23T09:59:30.000Z',
        updatedAt: '2026-09-23T09:59:34.000Z',
      },
    },
    terminalTurnIds: { 'copy-stream-turn': 'failed' },
    providerReconnectAttempt: recovering ? 1 : 0,
    providerReconnectAttempts: recovering ? 5 : 0,
    providerReconnectTurnId: recovering ? 'copy-stream-turn' : null,
  };
}

/** 切换状态并驱动生产组件，核对失败、检查、恢复和再次失败的操作语义。 */
function CopyErrorQa() {
  const [language, setLanguage] = useState<'zh-CN' | 'en'>(new URLSearchParams(window.location.search).get('language') === 'en' ? 'en' : 'zh-CN');
  const [selected, setSelected] = useState(copyErrorScenes[0]!);
  const [phase, setPhase] = useState<'failed' | 'checking' | 'waiting' | 'complete'>('failed');
  const [action, setAction] = useState('尚未执行操作');
  const checkCompletion = useRef<((error?: Error) => void) | null>(null);
  const zh = language === 'zh-CN';
  const error = selected.error;
  /** 回复流场景复用生产时间线，直接核对计数动画和回答保留提示。 */
  const streamTranscriptState = selected.id === 'stream' ? createStreamRecoveryQaState(error, phase === 'checking') : null;
  const item: NativeSessionItemBuffer = {
    key: 'copy-message',
    conversationId: 'copy-qa',
    threadId: '',
    turnId: 'copy-turn',
    itemId: 'copy-item',
    localItemId: 'copy-submission',
    type: 'userMessage',
    phase: 'user',
    text: '请继续处理这项任务。',
    status: phase === 'waiting' ? 'queued' : 'paused',
    optimistic: true,
    resources: [],
    updatedAt: '2026-09-05T00:00:00.000Z',
    payload: {
      pausedReason: selected.id === 'unsent' ? 'recovered_unsent' : 'recovery_required',
      recoveryKind: phase === 'waiting' ? 'interaction_response' : undefined,
      deliveryError: { ...error, recoveryRequired: true, retryable: false },
    },
  };
  const check = () =>
    new Promise<void>((resolve, reject) => {
      setPhase('checking');
      setAction('正在核对；未重发消息');
      checkCompletion.current = (failure) => {
        checkCompletion.current = null;
        if (failure) reject(failure);
        else resolve();
      };
    });
  const finishCheck = (failed: boolean) => {
    checkCompletion.current?.(failed ? Object.assign(new Error('Second attempt failed'), { code: 'ECONNRESET' }) : undefined);
    setPhase(failed ? 'failed' : 'waiting');
    setAction(failed ? '检查再次失败；未重发消息' : '检查完成，进入恢复等待');
  };
  return (
    <main className="macos-ai-app zeus-shell qa-page">
      <header className="qa-heading">
        <h1>{zh ? '用户提示语验收' : 'User message review'}</h1>
        <Button onClick={() => setLanguage(zh ? 'en' : 'zh-CN')}>{zh ? 'Switch to English' : '切换中文'}</Button>
        <nav className="qa-scenes" aria-label="错误场景">
          {copyErrorScenes.map((scene) => (
            <Button
              key={scene.id}
              disabled={phase === 'checking'}
              onClick={() => {
                setSelected(scene);
                setPhase('failed');
                setAction('尚未执行操作');
              }}
            >
              {scene.title}
            </Button>
          ))}
        </nav>
      </header>
      <div className="qa-themes">
        <section className="qa-theme theme-light session-codex-parity-v1" data-theme="light">
          <h2>{zh ? '消息处理' : 'Message processing'}</h2>
          {phase === 'complete' ? (
            <p role="status">{zh ? '已完成处理。' : 'Processing complete.'}</p>
          ) : selected.archive ? (
            <VisibleApplicationError error={error} language={language} />
          ) : (
            <MessageDeliveryOutcomeFeedback
              key={selected.id}
              item={item}
              submissionId="copy-submission"
              language={zh ? 'zh-CN' : 'en-US'}
              onOpenAiSettings={(section) => setAction(section === 'runtime' ? '导航：设置 → AI 连接' : '导航：设置 → 模型供应商')}
              onReconnectCodex={() => setAction('请求连接 Codex；未重发消息')}
              onRetryQueuedSubmission={check}
              onCancelQueuedSubmission={() => {
                setAction('请求取消此消息');
                setPhase('complete');
              }}
            />
          )}
          <p role="status" aria-label="操作记录">
            {action}
          </p>
          {streamTranscriptState ? <ConversationTranscript state={streamTranscriptState} language={zh ? 'zh-CN' : 'en-US'} transcriptHydrated /> : null}
        </section>
        <section className="qa-theme theme-dark" data-theme="dark">
          <h2>{zh ? '相同原因的深色显示' : 'The same cause in dark appearance'}</h2>
          <VisibleApplicationError error={error} language={language} />
          <p>{describeUserFacingError(error, language).outcomeUnconfirmed ? (zh ? '上次操作结果未确认' : 'The previous result is unconfirmed') : ''}</p>
        </section>
      </div>
      <nav className="qa-scenes" aria-label="验收状态控制">
        <Button
          disabled={selected.id !== 'stream' || phase === 'checking'}
          onClick={() => {
            setPhase('checking');
            setAction('正在只读核对 Provider 状态；未重发原请求');
          }}
        >
          显示恢复 1/5
        </Button>
        <Button disabled={phase !== 'checking'} onClick={() => finishCheck(false)}>
          完成检查：恢复
        </Button>
        <Button disabled={phase !== 'checking'} onClick={() => finishCheck(true)}>
          完成检查：仍失败
        </Button>
        <Button disabled={phase === 'checking'} onClick={() => setPhase('complete')}>
          显示正常完成
        </Button>
        <Button disabled={phase === 'checking'} onClick={() => setPhase('failed')}>
          再次失败
        </Button>
      </nav>
      <ApplicationErrorDialogHost language={language} />
    </main>
  );
}

/** 用真实文件预览检查长文档；浏览器数据同时超过原字符、节点和代码块限制。 */
function LongMarkdownFileQa() {
  /** 同一入口覆盖完整长文、无标题和重复标题，语言和主题沿用既有参数。 */
  const parameters = new URLSearchParams(window.location.search);
  /** 只切换真实预览组件，不替换其中的大纲实现。 */
  const [surface, setSurface] = useState('file');
  /** 会话预览的标签与原文切换由原组件管理。 */
  const [sourceState, setSourceState] = useState<SourceWorkspaceState | null>(null);
  /** 文案与实际 Markdown 组件使用相同语言。 */
  const language = parameters.has('en') ? 'en-US' : 'zh-CN';
  /** 检查只读取当前样本渲染结果。 */
  const root = useRef<HTMLElement>(null);
  /** 仅在模拟读取能力安装后挂载真实预览，避免读取结果受挂载顺序影响。 */
  const [ready, setReady] = useState(false);
  /** 文末检查结果供人工核对。 */
  const [checked, setChecked] = useState(false);
  /** 预览内容与当前主题、窗口尺寸无关，切换展示不会重建样本。 */
  const content = useMemo(
    () =>
      parameters.has('empty')
        ? '此文档只有正文，没有标题。'
        : parameters.has('outline')
          ? '# Markdown 阅读\n\n文件正文保持完整。\n\n## 开始阅读\n\n点击右侧目录可以定位。\n\n### macOS\n\n沿用系统入口。\n\n### Windows\n\n沿用系统入口。\n\n## 操作说明\n\n第一处相同标题。\n\n## 操作说明\n\n第二处相同标题。\n\n```markdown\n# 代码块里的标题不进入目录\n```\n\n## 结束\n\n完整文档结束标记'
          : `# 长文档阅读检查\n\n${Array.from({ length: 600 }, (_, index) => `## 第 ${index + 1} 节\n\n**重点**与\`数据\`保留格式。${'此段用于检查文件超过会话限制后仍能阅读。'.repeat(20)}\n\n`).join('')}\n\n\`\`\`text\n${'代码正文\n'.repeat(12_000)}代码结束标记\n\`\`\`\n\n完整文档结束标记`,
    [],
  );
  /** 会话入口使用真实资源结构，避免预览状态随普通重渲染变化。 */
  const preview = useMemo<ConversationResourcePreview>(
    () => ({
      kind: 'source',
      language: 'markdown',
      content,
      lineCount: content.split('\n').length,
      truncated: false,
      resource: {
        id: 'qa-outline-resource',
        kind: 'file',
        presentation: 'inline',
        displayName: '长文档.md',
        projectRelativePath: '长文档.md',
        iconKind: 'markdown',
        projectId: 'qa-project',
        conversationId: 'qa',
        turnId: 'qa',
        itemId: 'qa',
        createdAt: '',
        updatedAt: '',
      },
    }),
    [content],
  );
  useEffect(() => {
    /** 独立浏览器页面使用固定内容，禁止替换原生应用桥接。 */
    if (window.zeus) return;
    /** 离开场景时撤销模拟能力，不连接正式数据。 */
    const previous = window.zeus;
    window.zeus = {
      loadFilePreview: async () => [{ id: `qa-long-${crypto.randomUUID()}`, name: '长文档.md', label: '完整文件', kind: 'text', mime: 'text/markdown', byteLength: new TextEncoder().encode(content).length, content }],
      releaseFilePreview: async () => {},
      prepareProjectSourcePreview: async () => ({ id: 'qa-source-grant', url: `${location.origin}/qa/长文档.md`, rootUrl: `${location.origin}/qa/` }),
      releaseProjectSourcePreview: async () => {},
    } as NonNullable<typeof window.zeus>;
    setReady(true);
    return () => {
      window.zeus = previous;
    };
  }, [content]);
  /** 真实正文、章节数和代码尾部缺失时立即报错，防止只隐藏截断提示。 */
  function checkEnd() {
    /** 查询范围限定在当前真实文件预览。 */
    const markdown = root.current?.querySelector('.session-conversation-markdown > .markstream-react');
    if (
      markdown?.querySelectorAll('h2').length !== 600 ||
      !markdown.textContent?.endsWith('完整文档结束标记') ||
      !markdown.querySelector('.session-code-block code')?.textContent?.includes('代码结束标记') ||
      markdown.parentElement?.hasAttribute('data-truncated')
    )
      throw new Error('长文档正文或代码被截断。');
    /** 展开目录时必须覆盖全部章节，避免大纲另设节点上限。 */
    const outline = root.current?.querySelector('.session-markdown-outline');
    if (outline && outline.querySelectorAll('li').length !== 601) throw new Error('大纲未包含全部标题。');
    markdown.lastElementChild?.scrollIntoView({ block: 'end' });
    setChecked(true);
  }
  return (
    <main
      ref={root}
      className={`macos-ai-app session-codex-parity-v1${parameters.has('dark') ? ' theme-dark' : ''}`}
      data-theme={parameters.has('dark') ? 'dark' : 'light'}
      style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}
    >
      <div style={{ display: 'flex', flexShrink: 0, gap: 8 }}>
        <select aria-label="预览入口" value={surface} onChange={(event) => setSurface(event.target.value)}>
          <option value="file">文件预览</option>
          <option value="session">会话审阅</option>
          <option value="project">项目源码预览</option>
          <option value="deliverable">成果阅读</option>
        </select>
        {!parameters.has('empty') && !parameters.has('outline') ? (
          <Button onClick={checkEnd} disabled={!ready}>
            {checked ? '文末检查通过' : '检查文末'}
          </Button>
        ) : null}
      </div>
      {!ready ? (
        <p role="status">正在准备长文档…</p>
      ) : surface === 'session' ? (
        <SourceWorkspace preview={preview} viewMode="preview" onViewModeChange={() => {}} language={language} fullWidth onFullWidthChange={() => {}} onClose={() => {}} state={sourceState} onStateChange={setSourceState} />
      ) : surface === 'project' ? (
        <ProjectSourceRenderedPreview projectId="qa-project" path="长文档.md" kind="markdown" draft={content} language={language} openFile={async () => {}} />
      ) : surface === 'deliverable' ? (
        <div className="task-deliverable-reader-body">
          <TaskDeliverableContent id="qa-deliverable" title="成果文档" content={content} language={language} />
        </div>
      ) : (
        <FilePreview request={{ kind: 'source', projectId: 'qa-project', path: '长文档.md' }} zh={language === 'zh-CN'} />
      )}
    </main>
  );
}

/** 在既有验收入口运行真实审核组件；仅模拟文件读取与撤销结果。 */
function MarkdownReviewQa() {
  /** 通过查询参数覆盖窄分栏、深色和英文场景。 */
  const parameters = new URLSearchParams(window.location.search);
  /** 保持与实际会话一致的语言类型。 */
  const language = parameters.has('en') ? 'en-US' : 'zh-CN';
  /** 预览中的慢响应同时覆盖快速切换文件后的结果隔离。 */
  const [reads, setReads] = useState(0);
  /** 记录真实行号回调，核对撤销前后的左右定位。 */
  const [openedLine, setOpenedLine] = useState('');
  /** 每个失败样本第一次报错，显式重试后恢复读取。 */
  const failed = useRef(false);
  /** 全宽切换复用审核页真实按钮。 */
  const [fullWidth, setFullWidth] = useState(!parameters.has('narrow'));
  /** 本地评论保留在预览切换期间。 */
  const [comments, setComments] = useState<ConversationCodeComment[]>([]);
  /** 固定验收文件不依赖用户工作区或外部服务。 */
  const [changeSet, setChangeSet] = useState<TurnChangeSet>(() => ({
    id: 'qa-review',
    projectId: 'qa-project',
    conversationId: 'qa-conversation',
    turnId: 'qa-turn',
    providerTurnId: 'qa-turn',
    state: 'applied',
    fileCount: 5,
    addedLines: 10,
    deletedLines: 5,
    unifiedDiff: '',
    preImageDigest: null,
    postImageDigest: null,
    unavailableReason: null,
    conflict: null,
    createdAt: '2026-09-08T00:00:00Z',
    updatedAt: '2026-09-08T00:00:00Z',
    files: ['docs/TASK_20260908_002_可逆界面操作速度实测.md', 'docs/第二份.MARKDOWN', 'docs/重试.mdx', 'docs/空文件.md', 'src/index.ts'].map((path, index) => ({
      id: String(index),
      oldPath: path,
      newPath: path,
      changeType: 'modified',
      addedLines: 2,
      deletedLines: 1,
      unifiedDiff:
        index === 4
          ? "diff --git a/src/index.ts b/src/index.ts\nindex 123..456 100644\n--- a/src/index.ts\n+++ b/src/index.ts\n@@ -10,3 +10,4 @@\n export function demo() {\n-  const value = 'old';\n+  const value = 'new';\n+  const extra = true;\n }\n@@ -30 +31 @@\n---old marker\n\\ No newline at end of file\n+++new marker\n\\ No newline at end of file\n"
          : `@@ -1,2 +1,3 @@\n # 审核样例\n-旧内容\n+新内容\n+第二行`,
      preHash: null,
      postHash: null,
      reversible: true,
      unavailableReason: null,
    })),
  }));
  return (
    <main className={`macos-ai-app ${parameters.has('dark') ? 'theme-dark' : ''}`} data-theme={parameters.has('dark') ? 'dark' : 'light'}>
      <p role="status">
        Markdown 审核验收 · 读取次数：{reads} · 打开位置：{openedLine || '无'}
      </p>
      <div className="session-codex-parity-v1" style={{ display: 'flex', width: fullWidth ? '100%' : 640, maxWidth: '100%', height: 'calc(100vh - 64px)' }}>
        {parameters.has('delivery') ? (
          <TaskGitDiffTable
            hasSelection
            zh={language === 'zh-CN'}
            diff={{
              oldPath: 'src/index.ts',
              newPath: 'src/index.ts',
              changeType: 'modified',
              addedLines: 1,
              deletedLines: 1,
              hunks: [
                {
                  header: '@@ -1,2 +1,2 @@',
                  oldStart: 1,
                  oldLines: 2,
                  newStart: 1,
                  newLines: 2,
                  lines: [
                    { type: 'context', content: 'export const demo = true;', oldLineNumber: 1, newLineNumber: 1 },
                    { type: 'deletion', content: 'const value = 1;', oldLineNumber: 2, newLineNumber: null },
                    { type: 'addition', content: 'const value = 2;', oldLineNumber: null, newLineNumber: 2 },
                  ],
                },
              ],
            }}
          />
        ) : (
          <TurnDiffWorkspace
            changeSet={changeSet}
            language={language}
            fullWidth={fullWidth}
            onFullWidthChange={setFullWidth}
            onClose={() => setReads(0)}
            comments={comments}
            onCommentsChange={setComments}
            onOpenFile={(file, line) => setOpenedLine(`${file.newPath ?? file.oldPath}:${line ?? '全文'}`)}
            onOperate={async (current, action) => {
              /** 模拟持久状态更新，让预览经过与产品相同的刷新边界。 */
              const next = { ...current, state: action === 'undo' ? ('undone' as const) : ('applied' as const), updatedAt: new Date().toISOString() };
              setChangeSet(next);
              return { changeSet: next, auditEventId: null };
            }}
            onLoadPreview={async (current, file) => {
              setReads((value) => value + 1);
              await new Promise((resolve) => setTimeout(resolve, file.id === '0' ? 1500 : 100));
              if (file.id === '2' && !failed.current) {
                failed.current = true;
                throw new Error('预览文件读取失败，请重试。');
              }
              /** 全文包含补丁外上下文，便于辨认完整预览和差异片段。 */
              const content =
                file.id === '3'
                  ? ''
                  : `# ${file.id === '1' ? '第二份文档' : 'Zeus Test 本轮实测'}\n\n${current.state === 'undone' ? '撤销后的内容' : '当前完整内容'}，含补丁外的开头段落。\n\n## 操作统计\n\n| 流程 | 操作调用秒 | 读取调用秒 |\n| --- | ---: | ---: |\n| 自动化 → 扩展管理 | 0.258 | 0.820 |\n| 搜索 → 清空 | 0.180 | 0.296 |\n\n正文中的 \`Date.now()\` 应当保持行内显示。\n\n- 保留差异审核\n- 支持 Markdown 预览\n\n\`\`\`ts\nconst elapsed = Date.now();\n\`\`\`\n\n> 结束语：完整文档可正常阅读。`;
              return {
                kind: 'source',
                content,
                language: 'markdown',
                lineCount: content.split('\n').length,
                truncated: false,
                resource: {
                  id: file.id,
                  projectId: current.projectId,
                  conversationId: current.conversationId,
                  turnId: current.turnId,
                  itemId: file.id,
                  kind: 'file',
                  presentation: 'inline',
                  displayName: file.newPath!,
                  projectRelativePath: file.newPath!,
                  iconKind: 'markdown',
                  createdAt: current.createdAt,
                  updatedAt: current.updatedAt,
                },
              };
            }}
          />
        )}
      </div>
    </main>
  );
}

/** 完整目录与延迟正文使用模拟数据，交互、虚拟化和动画均使用生产组件。 */
function NavigationQa() {
  /** 地址允许独立核对超过七条、长历史和窄窗口。 */
  const parameters = useMemo(() => new URLSearchParams(window.location.search), []);
  /** 缓存会话保留正文，按地址分别检查普通订阅和真实重连提示。 */
  const sessionTransport = parameters.get('session-transport');
  /** 模拟先取得历史目录、随后模型确认编号的任务推送恢复。 */
  const taskHistory = parameters.has('task-history');
  /** 同一目录混合普通发言、同步答题卡和异步答题卡。 */
  const questionHistory = parameters.has('question-history');
  /** 答题卡在回执等待、结果未知和历史确认之间保持同一目录身份。 */
  const [questionDelivery, setQuestionDelivery] = useState(parameters.get('question-delivery') ?? 'completed');
  /** 一张卡含两道题，核对聚合数量及预览答案。 */
  const questionPayload = useMemo(
    () => ({
      questions: ['首批运行节点按哪一组落地？', '代码节点允许用户执行到什么程度？'].map((question, index) => ({
        id: `question-${index}`,
        header: '方案选择',
        question,
        isSecret: false,
        isOther: true,
        options: [
          { label: '完整常见节点', description: '' },
          { label: '受限 JavaScript', description: '' },
        ],
      })),
    }),
    [],
  );
  /** 规范答案沿用真实请求响应结构。 */
  const questionResponse = useMemo(() => ({ answers: { 'question-0': { answers: ['完整常见节点'] }, 'question-1': { answers: ['受限 JavaScript'] } } }), []);
  /** 旧记录可能只保留已回答事实，用于确认界面不再补充脱敏占位文案。 */
  const oldQuestionResponse = useMemo(() => ({ answers: {} }), []);
  /** 任务正文沿用发送时的布局快照，两条相同文字的独立发送仍分别保留。 */
  const taskLayout = useMemo(
    () =>
      buildTaskPushLayout({
        taskTitle: '任务详情页优化',
        taskType: 'optimization',
        optimizationCurrentState: '优化信息布局，可以考虑增加 1/3 宽度来重构布局。\n保留任务说明的分段和完整内容。',
        conversationPaths: ['/workspace/history/任务详情页优化.jsonl'],
        supplementalInfo: '根据历史对话中的功能点进行验收。',
      }),
    [],
  );
  /** 目录总量可自然增减，不改变生产导航规则。 */
  const [count, setCount] = useState(Math.max(0, Math.min(10000, Number(parameters.get('count') ?? 1000) || 0)));
  /** 在同一个组件内切换会话，检查旧目录不会残留。 */
  const [conversationId, setConversationId] = useState('qa-navigation');
  /** 冷切换由按钮分别开始和完成，便于观察加载接管且不需要网络或计时脚本。 */
  const [historyLoading, setHistoryLoading] = useState(false);
  /** 启动时只读取最后四轮正文。 */
  const [loaded, setLoaded] = useState(() => new Set(Array.from({ length: 4 }, (_, index) => count - 4 + index).filter((index) => index >= 0)));
  /** 持续生成只向最后一轮追加文字。 */
  const [revision, setRevision] = useState(0);
  /** 手动控制持续生成，便于比较静止和生成中的帧耗时。 */
  const [streaming, setStreaming] = useState(false);
  /** 两种主题使用正式主题变量。 */
  const [dark, setDark] = useState(parameters.has('dark'));
  /** 窄容器模拟应用侧栏占用空间。 */
  const [narrow, setNarrow] = useState(parameters.has('narrow'));
  /** 失败由下一次真实读取回调抛出，重试仍经过生产入口。 */
  const directoryFailure = useRef(parameters.has('directory-failure'));
  /** 正文失败只作用于最早轮次。 */
  const bodyFailure = useRef(parameters.has('body-failure'));
  /** 挂载节点用于只读采样实际滚动、帧和长任务。 */
  const surface = useRef<HTMLDivElement>(null);
  /** 运行记录不写入应用数据。 */
  const [report, setReport] = useState('等待运行检查');
  /** 计时器在离开验收页时停止。 */
  const frameRef = useRef(0);
  /** 目录本身与正文加载集合互不依赖。 */
  const entries = useMemo<ConversationNavigationEntry[]>(
    () =>
      Array.from({ length: count }, (_, index) => ({
        id: `history-${index}`,
        turnId: `turn-${index}`,
        providerTurnId: `turn-${index}`,
        clientUserMessageId: taskHistory ? null : `client-${index}`,
        providerItemId: taskHistory ? null : `user-${index}`,
        sequence: index * 2 + 1,
        occurredAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
        /** 示例使用普通发言，避免把验收序号误当成产品标题。 */
        prompt: taskHistory
          ? '任务详情页优化 现状： 优化信息布局，可以考虑增加 1/3 宽度来重构布局 当前任务历史会话信息：…'
          : ['任务说明直接收起来了吗？', '请保留完整的任务说明。', '鼠标移出后应该回到原来的阅读位置。', '预览里只显示发言和答复。'][index % 4]!,
        response: '任务说明已保留，可以继续阅读完整内容。请连续移动鼠标，检查内容切换是否平稳、预览是否保持在窗口内，以及正文阅读位置是否保持。',
        status: 'completed',
        ...(questionHistory && index > 0
          ? {
              ...conversationQuestionNavigationExcerpt(questionPayload, index === count - 1 ? oldQuestionResponse : questionResponse),
              ...(index === count - 1 ? { id: `request:request-${index}`, requestId: `request-${index}`, clientUserMessageId: null, providerItemId: null } : {}),
            }
          : {}),
      })),
    [count, oldQuestionResponse, taskHistory, questionHistory, questionPayload, questionResponse],
  );
  /** 目录首次读取与正文独立。 */
  const loadNavigation = useCallback(async () => {
    if (parameters.has('directory-delay')) await new Promise<void>((resolve) => window.setTimeout(resolve, 15_000));
    if (directoryFailure.current) throw new Error('验收注入：目录读取失败');
    return { conversationId, throughEventSeq: 1, entries };
  }, [conversationId, entries, parameters]);
  /** 延迟补齐目标轮次，让锚点补偿经历真实组件尺寸变化。 */
  const loadTurn = useCallback(async (turnId: string) => {
    await new Promise((resolve) => setTimeout(resolve, 120));
    if (bodyFailure.current && turnId === 'turn-0') throw new Error('验收注入：最早正文读取失败');
    /** 目录身份直接映射示例轮次。 */
    const index = Number(turnId.slice(5));
    setLoaded((previous) => (previous.has(index) ? previous : new Set([...previous, index])));
  }, []);
  useEffect(() => {
    if (!streaming) return;
    /** 每秒十次增量复现持续生成，计数不影响稳定消息身份。 */
    const timer = setInterval(() => setRevision((value) => value + 1), 100);
    return () => clearInterval(timer);
  }, [streaming]);
  useEffect(() => () => cancelAnimationFrame(frameRef.current), []);
  /** 实际正文只投影已经读取的轮次。 */
  const baseState = useMemo<NativeSessionState>(() => {
    /** 时间线保持用户与答复的真实相对顺序。 */
    const items: NativeSessionItemBuffer[] = [...loaded]
      .sort((a, b) => a - b)
      .flatMap((index) => {
        /** 超出当前目录的旧验收项不会进入新场景。 */
        const entry = entries[index];
        if (!entry || entry.requestId) return [];
        /** 已公开答案与旧空答案分别进入同步、异步卡片，复用同一生产投影。 */
        const visibleQuestionResponse = index === count - 1 ? oldQuestionResponse : questionResponse;
        /** 普通发言与最终答复保持原有目录身份。 */
        const messages: NativeSessionItemBuffer[] = ['user', 'assistant'].map((role) => ({
          key: `${role}-${index}`,
          conversationId,
          threadId: 'qa-navigation',
          turnId: entry.turnId,
          itemId: role === 'user' ? (taskHistory ? `user-${index}` : entry.id) : `answer-${index}`,
          providerItemId: role === 'user' ? `user-${index}` : `answer-${index}`,
          ...(role === 'user' ? { localItemId: entry.id, ...(entry.clientUserMessageId ? { clientUserMessageId: entry.clientUserMessageId } : {}) } : {}),
          type: role === 'user' ? 'userMessage' : 'agentMessage',
          phase: role === 'user' ? 'user' : 'final_answer',
          status: questionHistory && index === 1 && role === 'user' ? questionDelivery : 'completed',
          ...(questionHistory && index === 1 && role === 'user' ? { optimistic: questionDelivery !== 'completed' } : {}),
          text: role === 'user' ? entry.prompt : entry.response.repeat(3),
          payload: {
            v2Sequence: entry.sequence + (role === 'user' ? 0 : 1),
            ...(questionHistory && index === 1 && role === 'user' ? { delivery: 'steer_now' } : {}),
            ...(taskHistory && role === 'user' ? { taskPushLayout: taskLayout } : {}),
            ...(questionHistory && index > 0 && role === 'user'
              ? { questionAnswer: { providerTurnId: entry.turnId, providerItemId: `question-source-${index}`, questions: questionPayload.questions, answers: visibleQuestionResponse.answers } }
              : {}),
          },
          resources: [],
          transcript: {
            placement: {
              entryId: role === 'user' ? `user-message:${entry.clientUserMessageId ?? index}` : `answer-${index}`,
              order: (index * 2 + (role === 'user' ? 1 : 2)) * 1024,
              orderEpoch: 1,
              placementRevision: 1,
              turnId: entry.turnId,
              openingInputId: `user-message:${entry.clientUserMessageId ?? index}`,
              displayStageId: null,
            },
            sources: [{ domain: 'provider_item', scope: 'qa-navigation', sourceId: role === 'user' ? `user-${index}` : `answer-${index}`, facet: 'body', revision: 1, contentRevision: 1 }],
          },
          updatedAt: entry.occurredAt,
        }));
        if (!questionHistory || index !== 0) return messages;
        /** 独立工具活动保留一个真实处理过程，确认回答外置没有取消过程折叠。 */
        const processItem: NativeSessionItemBuffer = {
          key: `process-${index}`,
          conversationId,
          threadId: 'qa-navigation',
          turnId: entry.turnId,
          itemId: `process-${index}`,
          providerItemId: `process-${index}`,
          type: 'commandExecution',
          phase: 'prework',
          status: 'completed',
          text: '',
          payload: { command: ['pnpm', 'typecheck'] },
          resources: [],
          transcript: {
            placement: {
              entryId: `process-${index}`,
              order: (index * 2 + 1) * 1024 + 512,
              orderEpoch: 1,
              placementRevision: 1,
              turnId: entry.turnId,
              openingInputId: `user-message:${entry.clientUserMessageId ?? index}`,
              displayStageId: null,
            },
            sources: [{ domain: 'provider_item', scope: 'qa-navigation', sourceId: `process-${index}`, facet: 'activity', revision: 1, contentRevision: 1 }],
          },
          updatedAt: entry.occurredAt,
        };
        return [messages[0]!, processItem, messages[1]!];
      });
    return {
      ...createInitialSessionState(),
      conversationId,
      activeTurnId: sessionTransport ? entries[count - 1]!.turnId : null,
      transportState: ['disconnected', 'connecting', 'hydrating', 'ready', 'reconnecting', 'failed'].includes(sessionTransport ?? '') ? (sessionTransport as NativeSessionState['transportState']) : 'ready',
      providerReconnectAttempt: parameters.has('provider-retry') ? 2 : 0,
      providerReconnectAttempts: parameters.has('provider-retry') ? 5 : 0,
      conversationState: sessionTransport ? 'active_prework' : 'idle',
      transcriptRevision: 0,
      pendingRequests: entries.flatMap((entry, index) =>
        entry.requestId && loaded.has(index)
          ? [
              {
                id: entry.requestId,
                conversationId,
                turnId: entry.turnId,
                itemId: null,
                generationId: 'qa-generation',
                type: 'userInput',
                status: 'resolved',
                payload: questionPayload,
                response: index === count - 1 ? oldQuestionResponse : questionResponse,
                containsSecret: false,
                expiresAt: null,
                createdAt: entry.occurredAt,
                resolvedAt: entry.occurredAt,
              },
            ]
          : [],
      ),
      items: Object.fromEntries(items.map((item) => [item.key, item])),
      itemOrder: items.map((item) => item.key),
      turnsByProviderId: Object.fromEntries(
        entries.map((entry) => [
          entry.turnId,
          {
            id: entry.turnId,
            providerTurnId: entry.turnId,
            submissionId: null,
            status: sessionTransport && entry === entries[count - 1] ? 'running' : 'completed',
            startedAt: entry.occurredAt,
            completedAt: sessionTransport && entry === entries[count - 1] ? null : entry.occurredAt,
            createdAt: entry.occurredAt,
            updatedAt: entry.occurredAt,
          },
        ]),
      ),
      terminalTurnIds: Object.fromEntries(entries.filter((entry) => !sessionTransport || entry !== entries[count - 1]).map((entry) => [entry.turnId, 'completed'])),
    };
  }, [loaded, entries, count, taskHistory, taskLayout, questionHistory, questionDelivery, questionPayload, questionResponse, oldQuestionResponse, conversationId, sessionTransport, parameters]);

  /** 持续生成经过正式归约器，使浏览器回归覆盖内容修订和增量投影。 */
  const projectedState = useRef<{ base: NativeSessionState; state: NativeSessionState } | null>(null);
  const state = useMemo(() => {
    if (projectedState.current?.base !== baseState) projectedState.current = { base: baseState, state: baseState };
    const previous = projectedState.current.state;
    const answer = previous.items[`assistant-${count - 1}`];
    if (!answer || !revision) return previous;
    const transcript = { ...answer.transcript!, sources: answer.transcript!.sources.map((source) => ({ ...source, revision: revision + 1, contentRevision: revision + 1 })) };
    const next = sessionReducer(previous, {
      type: 'event_received',
      event: {
        id: `qa-delta-${revision}`,
        type: 'conversation.item.completed',
        createdAt: answer.updatedAt!,
        payload: {
          projectId: previous.projectId ?? '',
          conversationId,
          threadId: 'qa-navigation',
          turnId: answer.turnId,
          itemId: answer.providerItemId!,
          itemType: answer.type,
          textContent: entries[count - 1]!.response.repeat(3) + ' 生成内容。'.repeat(revision % 200),
          transcript,
        },
      },
    });
    projectedState.current.state = next;
    return next;
  }, [baseState, revision, count, conversationId, entries]);

  /** 记录真实帧间隔、长任务和预览容器身份；采样本身不移动鼠标或正文。 */
  function recordFrames() {
    cancelAnimationFrame(frameRef.current);
    /** 宿主元素只在开始时读取，采样不逐帧测量布局。 */
    const transcript = surface.current?.querySelector<HTMLElement>('.session-transcript');
    /** 起始滚动用于核对悬停是否误触发正文定位。 */
    const initialScroll = transcript?.scrollTop ?? 0;
    /** 帧间隔来自浏览器实际时钟。 */
    const frames: number[] = [];
    /** 长任务记录主线程阻塞。 */
    const tasks: number[] = [];
    /** 卡片重建数用于检查相邻预览是否闪回入场。 */
    const cards = new Set<Element>();
    /** 只在有长任务时回调，不逐帧扫描正文。 */
    const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries().map((entry) => entry.duration)));
    observer.observe({ type: 'longtask', buffered: false });
    /** 有限采样便于比较不同操作。 */
    const started = performance.now();
    /** 上一帧时刻用于计算间隔。 */
    let previous = started;
    setReport('采样 10 秒：可扫过、反向、移出重入和进入卡片。');
    /** 只读取帧时钟、滚动值与容器身份，不写入被验收界面。 */
    const sample = (now: number) => {
      frames.push(now - previous);
      previous = now;
      /** 单个已知浮层选择器与正文列表无关。 */
      const card = document.querySelector('.session-navigation-preview');
      if (card) cards.add(card);
      if (now - started < 10000) {
        frameRef.current = requestAnimationFrame(sample);
        return;
      }
      observer.disconnect();
      frames.sort((a, b) => a - b);
      /** 中位数估算当前浏览器实际帧节奏，不冒充显示器规格。 */
      const median = frames[Math.floor(frames.length / 2)] ?? 0;
      setReport(
        JSON.stringify(
          {
            frames: frames.length,
            medianMs: median,
            p95Ms: frames[Math.floor(frames.length * 0.95)],
            maxMs: frames[frames.length - 1],
            overOneAndHalfFrames: frames.filter((value) => value > median * 1.5).length,
            longTasks: tasks,
            previewContainers: cards.size,
            scrollDelta: (transcript?.scrollTop ?? 0) - initialScroll,
            ticks: surface.current?.querySelectorAll('.session-navigation-tick').length,
            renderedRows: surface.current?.querySelectorAll('[data-transcript-row-key]').length,
            reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
          },
          null,
          2,
        ),
      );
    };
    frameRef.current = requestAnimationFrame(sample);
  }
  return (
    <main
      className={`macos-ai-app zeus-shell session-codex-parity-v1 theme-${dark ? 'dark' : 'light'}`}
      data-theme={dark ? 'dark' : 'light'}
      style={{ padding: '48px 16px 16px', height: '100vh', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      <nav aria-label="刻度验收控制" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button onClick={() => setDark(!dark)}>深色</Button>
        <Button onClick={() => setNarrow(!narrow)}>窄窗口</Button>
        <Button
          onClick={() => {
            setLoaded((previous) => new Set([...previous, count]));
            setCount(count + 1);
          }}
        >
          新增发言
        </Button>
        <Button onClick={() => setStreaming(!streaming)}>{streaming ? '停止生成' : '持续生成'}</Button>
        <Button
          onClick={() => {
            directoryFailure.current = false;
            bodyFailure.current = false;
            setReport('故障已解除，可在目录或目标占位点击重试。');
          }}
        >
          解除故障
        </Button>
        <Button onClick={recordFrames}>记录帧耗时</Button>
        <Button
          onClick={() => {
            if (!historyLoading) setConversationId((value) => (value === 'qa-navigation' ? 'qa-navigation-next' : 'qa-navigation'));
            setHistoryLoading(!historyLoading);
          }}
        >
          {historyLoading ? '显示已加载正文' : '开始冷切换'}
        </Button>
        <Button
          onClick={() => {
            setConversationId((value) => (value === 'qa-navigation' ? 'qa-navigation-next' : 'qa-navigation'));
            setCount(1);
            setLoaded(new Set([0]));
          }}
        >
          切换单次互动会话
        </Button>
        <a href="?navigation&count=0">空会话</a>
        <a href="?navigation&count=1">单条发言</a>
        <a href="?navigation&count=3&question-history">答题卡导航</a>
        {questionHistory ? (
          <label>
            异步回答送达状态
            <select value={questionDelivery} onChange={(event) => setQuestionDelivery(event.currentTarget.value)}>
              <option value="dispatching">等待回执</option>
              <option value="steering">等待回显</option>
              <option value="unconfirmed">结果待确认</option>
              <option value="completed">已确认</option>
            </select>
          </label>
        ) : null}
        <a href="?navigation&count=7">短历史</a>
        <a href="?navigation&count=1000">长历史</a>
        <a href="?navigation&count=8&directory-failure">目录故障</a>
        <a href="?navigation&count=8&body-failure">正文故障</a>
        <a href="?navigation&count=8&task-history">任务推送恢复</a>
        <Button
          onClick={() => {
            /** 几何检查读取真实样式，不修改被验收的生产元素。 */
            const ticks = surface.current?.querySelectorAll<HTMLElement>('.session-navigation-tick');
            /** 采样第一条刻度的真实样式与相邻位置差。 */
            const first = ticks?.[0];
            /** 正文虚拟窗口的节点数独立于目录总量。 */
            const rows = surface.current?.querySelectorAll('[data-transcript-row-key]');
            /** 首屏接管必须完成定位且原位显示，隐藏或位移残留直接报告失败。 */
            const transcript = surface.current?.querySelector<HTMLElement>('.session-transcript');
            /** 读取浏览器实际计算样式，避免只核对 React 标记。 */
            const transcriptStyle = transcript ? getComputedStyle(transcript) : null;
            setReport(
              JSON.stringify(
                {
                  ticks: ticks?.length,
                  expectedTicks: count > 1 ? count : 0,
                  navigationThresholdCheck: ticks?.length === (count > 1 ? count : 0) ? '通过' : '失败：互动门槛异常',
                  navigationReady: surface.current?.querySelector('.session-transcript-shell')?.getAttribute('data-navigation-ready') === 'true',
                  tickHeight: first?.getBoundingClientRect().height,
                  pitch: first && ticks?.[1] ? ticks[1].getBoundingClientRect().top - first.getBoundingClientRect().top : null,
                  lineWidth: first?.firstElementChild?.getBoundingClientRect().width,
                  lineHeight: first?.firstElementChild?.getBoundingClientRect().height,
                  renderedRows: rows?.length,
                  transcriptPresentationCheck: historyLoading
                    ? '等待读取完成'
                    : transcript?.parentElement?.dataset.historyReady === 'true' && transcriptStyle?.opacity === '1' && transcriptStyle.transform === 'none'
                      ? '通过'
                      : '失败：正文仍被隐藏或滚动容器存在位移',
                  distanceFromBottom: transcript ? transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop : null,
                  loadedTurns: loaded.size,
                  railHeight: surface.current?.querySelector('.session-navigation-rail')?.getBoundingClientRect().height,
                  ...(questionHistory
                    ? {
                        questionHistoryCheck:
                          ticks?.length === (count > 1 ? count : 0) &&
                          surface.current?.querySelectorAll('.session-answered-request').length === Math.max(0, count - 1) &&
                          surface.current?.querySelectorAll('.session-turn-process').length === 1 &&
                          !surface.current?.querySelector('.session-turn-process .session-answered-request') &&
                          !surface.current?.textContent?.includes('回答已提交，历史内容已脱敏') &&
                          !surface.current?.querySelector('.session-navigation-placeholder')
                            ? '通过'
                            : '失败：答题卡、处理过程或旧记录展示异常',
                      }
                    : {}),
                  ...(taskHistory
                    ? {
                        taskHistoryCheck:
                          loaded.has(0) && ticks?.length === count && Boolean(surface.current?.querySelector('.session-task-push-field')) && !surface.current?.querySelector('.session-navigation-placeholder')
                            ? '通过'
                            : '失败：目录重复、任务布局缺失或正文尚未恢复',
                      }
                    : {}),
                },
                null,
                2,
              ),
            );
          }}
        >
          检查布局
        </Button>
      </nav>
      <pre role="status" style={{ margin: 0, maxHeight: 180, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 11 }}>
        {report}
      </pre>
      <div ref={surface} className="ai-workspace" style={{ width: narrow ? 360 : '100%', maxWidth: '100%', flex: 1, minHeight: 0, display: 'flex' }}>
        <ConversationTranscript state={state} language="zh-CN" transcriptHydrated={!historyLoading} historyLoading={historyLoading} onLoadNavigation={loadNavigation} onLoadNavigationTurn={loadTurn} />
      </div>
    </main>
  );
}

/** 使用生产组件验证目标暂停、继续和编辑；演示数据不连接真实 Provider。 */
function GoalQa() {
  /** 查询参数覆盖窄分栏和深色模式。 */
  const parameters = new URLSearchParams(window.location.search);
  /** 深色同步到门户实际读取的根节点属性。 */
  const dark = parameters.has('dark');
  /** 演示目标保持与服务端快照相同的结构。 */
  const [goal, setGoal] = useState<NativeGoalSnapshot>({
    conversationId: 'qa',
    providerThreadId: 'qa',
    objective: '真机验收这份功能清单，并截图关键界面发我，下拉框的样式、按钮的样式、布局的错误换行等等，也都要验收。',
    status: 'active',
    tokenBudget: null,
    tokensUsed: 3459697,
    timeUsedSeconds: 35760,
    providerCreatedAt: 0,
    providerUpdatedAt: 0,
    updatedAt: '2026-09-14T01:00:00Z',
  });
  /** 弹窗显示由摘要入口控制。 */
  const [open, setOpen] = useState(false);
  /** 真实输入框的可编辑草稿。 */
  const [state, setState] = useState(createInitialSessionState);
  /** 标准编辑器焦点接口。 */
  const composerRef = useRef<ComposerInputHandle | null>(null);
  useEffect(() => {
    document.documentElement.dataset.zeusTheme = dark ? 'dark' : 'light';
  }, [dark]);
  if (parameters.has('history')) return <GoalHistoryQa initialGoal={goal} />;
  return (
    <main className={`macos-ai-app zeus-shell session-codex-parity-v1 theme-${dark ? 'dark' : 'light'} qa-error-layout`}>
      <header className="qa-error-layout-heading">
        <h1>目标状态与继续执行</h1>
        <nav>
          <a href="?goal">宽屏</a>
          <a href="?goal&narrow">窄分栏</a>
          <a href="?goal&dark">深色</a>
          <a href="?goal&history">历史会话操作</a>
        </nav>
      </header>
      <div style={{ width: parameters.has('narrow') ? 420 : '100%', maxWidth: '100%', margin: '40px auto', display: 'flex', flexDirection: 'column' }}>
        <GoalRail goal={goal} language="zh-CN" onOpen={() => setOpen(true)} />
        <ConversationComposer
          textareaRef={composerRef}
          state={state}
          language="zh-CN"
          inputBlocked={false}
          onDraftChange={(draft) => setState({ ...state, draft })}
          onSubmit={() => {}}
          onInterrupt={() => {}}
          goalAvailable
          goal={goal}
          onOpenGoal={() => setOpen(true)}
          permissionMode="read-only"
          collaborationMode="default"
        />
      </div>
      <GoalPanel
        open={open}
        language="zh-CN"
        goal={goal}
        timeline={[
          {
            id: 'created',
            conversationId: 'qa',
            providerThreadId: 'qa',
            providerTurnId: null,
            kind: 'created',
            objective: goal.objective,
            status: 'active',
            tokenBudget: null,
            tokensUsed: 0,
            timeUsedSeconds: 0,
            occurredAt: '2026-09-13T01:57:00Z',
          },
        ]}
        capability={{ supported: true, enabled: true, stage: 'stable', reason: 'available' }}
        onDismiss={() => setOpen(false)}
        onSave={(objective) => setGoal({ ...goal, objective })}
        onPause={() => setGoal({ ...goal, status: 'paused' })}
        onResume={() => setGoal({ ...goal, status: 'active' })}
        onClear={() => setOpen(false)}
      />
    </main>
  );
}

/** 通过真实工作面和命令客户端复验历史目标操作；只替换传输边界，不连接真实 Provider。 */
function GoalHistoryQa(props: { initialGoal: NativeGoalSnapshot }) {
  /** 页面显示实际发出的目标命令，避免只改演示状态就判定成功。 */
  const [commands, setCommands] = useState<string[]>([]);
  /** 显示存活订阅，确认自动续跑的轮次间隔不会断开。 */
  const [connections, setConnections] = useState(0);
  /** 固定会话身份与传输响应，重绘不重建会话控制器。 */
  const fixture = useMemo(() => {
    /** 查询参数覆盖只读与服务端拒绝。 */
    const parameters = new URLSearchParams(window.location.search);
    /** 操作前保持受阻状态，直接覆盖用户截图中的入口。 */
    let goal: NativeGoalSnapshot | null = { ...props.initialGoal, status: 'blocked' };
    /** 演示会话提供完整权限和归属，真实工作面自行判断是否可继续。 */
    const conversation: NativeConversationChoice = {
      id: 'qa',
      projectId: 'qa-project',
      taskId: null,
      title: '历史目标恢复检查',
      summary: null,
      status: 'ready',
      stage: 'completed',
      stageUpdatedAt: '2026-09-14T01:00:00Z',
      transportKind: 'codex_native',
      providerId: 'codex',
      providerThreadId: 'qa',
      providerModel: null,
      providerState: 'idle',
      createdAt: '2026-09-14T01:00:00Z',
      updatedAt: '2026-09-14T01:00:00Z',
      archived: parameters.has('archived'),
      hasUnreadAttention: false,
      attentionKind: 'none',
      attentionRevision: 0,
      attentionTurnId: null,
      attentionUpdatedAt: null,
      pendingRequestKind: null,
      resumable: true,
      readOnly: parameters.has('readonly'),
      agent: { kind: 'codex', transport: 'app_server', supportStatus: 'verified', capabilitySnapshotId: null },
    };
    /** 会话首屏沿用生产协议，由真实适配器处理。 */
    const readable: NativeConversationReadableSnapshot = {
      snapshot: {
        schemaVersion: 2,
        structureGeneration: '2026-09-16-transcript-placement',
        conversationSchemaGeneration: '2026-08-16-unified-conversation-segments',
        throughEventSeq: 0,
        eventStreamGeneration: null,
        conversation: { ...conversation, titleRedacted: false, providerState: 'idle', providerSettings: null, nextTurnSettings: null, agentKind: 'codex' },
        openSegment: null,
        activeTurn: null,
        recentClosedTurns: [],
        sessionMetrics: null,
        collections: { timeline: { throughSequence: 0 }, modelHistory: { throughSequence: 0 }, process: { throughSequence: 0 }, resources: { available: false } },
        limits: { closedTurnLimit: 10, byteLimit: 10000, returnedTurnCount: 0, responseBytes: 0 },
      },
      history: {
        schemaVersion: 2,
        structureGeneration: '2026-09-16-transcript-placement',
        conversationId: 'qa',
        kind: 'model_history',
        throughEventSeq: 0,
        throughSequence: 0,
        items: [],
        hasMore: false,
        nextCursor: null,
        limits: { entryLimit: 10, byteLimit: 10000, returnedItems: 0, responseBytes: 0 },
      },
    };
    /** 未覆盖的网络操作直接报错，防止演示页面隐式连接真实服务。 */
    const unsupported = (): never => {
      throw new Error('此验收场景不支持该操作');
    };
    /** 客户端仍构造真实命令信封，传输边界记录次数并返回目标快照。 */
    const client = createConversationApiClient({
      protocol: 'zeus-local-api-v1',
      async request<T>(path: string, init?: RequestInit): Promise<T> {
        /** 只模拟目标命令的接纳或拒绝，不替换工作面回调。 */
        if (path.includes('/goal') && init?.method) {
          /** 校验点击确实经过命令客户端并形成可送达请求。 */
          const body = JSON.parse(String(init.body));
          if (body.command?.scope?.id !== 'qa' || !body.command?.idempotencyKey) throw new Error('目标命令身份缺失');
          setCommands((current) => [...current, body.command.commandType]);
          await new Promise((resolve) => window.setTimeout(resolve, 500));
          if (parameters.has('reject')) throw new Error('演示：继续执行失败，请稍后重试');
          if (init.method === 'DELETE') goal = null;
          else if (goal) goal = { ...goal, status: path.endsWith('/pause') ? 'paused' : path.endsWith('/resume') ? 'active' : goal.status, objective: body.input.objective ?? goal.objective };
        }
        /** 每次刷新回读同一份目标状态。 */
        const response = path.includes('/goal')
          ? { goal, timeline: [], capability: { supported: true, enabled: true, stage: 'stable', reason: 'available' } }
          : path.endsWith('/readable-snapshot')
            ? readable
            : path.endsWith('/choice')
              ? conversation
              : path.endsWith('/queue-state')
                ? { state: { type: 'idle' }, submissions: [] }
                : path.endsWith('/pending-requests')
                  ? { conversationId: 'qa', requests: [], planImplementationRequests: [] }
                  : path.endsWith('/navigation')
                    ? { conversationId: 'qa', throughEventSeq: 0, entries: [] }
                    : path.includes('/events')
                      ? {
                          conversationId: 'qa',
                          conversationSchemaGeneration: '2026-08-16-unified-conversation-segments',
                          events: [],
                          baseSequence: null,
                          throughEventSeq: 0,
                          nextCursor: 0,
                          hasMore: false,
                          requestedBeforeBaseline: false,
                          syncStreamGeneration: 'zeus-conversation-sync-v2',
                        }
                      : unsupported();
        return response as T;
      },
      requestBlob: unsupported,
      requestStream: unsupported,
      connectEvents: () => {
        setConnections((current) => current + 1);
        /** 每个连接只计一次关闭，便于检查重连和释放。 */
        let closed = false;
        /** 空闲演示连接仅供控制器订阅生命周期，不产生模型事件。 */
        const socket = Object.assign(new EventTarget(), {
          readyState: WebSocket.OPEN,
          close() {
            if (closed) return;
            closed = true;
            setConnections((current) => current - 1);
          },
        });
        return socket as WebSocket;
      },
    });
    return { client, conversation };
  }, [props.initialGoal]);
  return (
    <main className="macos-ai-app zeus-shell session-codex-parity-v1 theme-light" style={{ width: '100%', height: '100vh', display: 'flex', flexDirection: 'column' }}>
      <div role="status" style={{ padding: '8px 16px', fontSize: 12 }}>
        实际目标请求：{commands.length} {commands.join(' → ')}；实时订阅：{connections}
      </div>
      <nav aria-label="目标验收场景" style={{ padding: '0 16px 8px', fontSize: 12 }}>
        <a href="?goal&history">历史会话</a> <a href="?goal&history&readonly">只读</a> <a href="?goal&history&archived">归档</a> <a href="?goal&history&reject">请求失败</a> <a href="?goal">样式</a>
      </nav>
      <ConnectedSessionWorkspace language="zh-CN" client={fixture.client} conversation={fixture.conversation} task={null} owner={{ kind: 'project', projectId: 'qa-project', projectName: '目标验收' }} historyOnly />
      <ApplicationErrorDialogHost language="zh-CN" />
    </main>
  );
}

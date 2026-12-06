import { conversationUsedResources } from '@zeus/shared';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftIcon as ArrowLeft } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { ArrowsClockwiseIcon as ArrowsClockwise } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { ArrowsInIcon as ArrowsIn } from '@phosphor-icons/react/dist/csr/ArrowsIn';
import { ArrowsOutIcon as ArrowsOut } from '@phosphor-icons/react/dist/csr/ArrowsOut';
import { StopIcon as Stop } from '@phosphor-icons/react/dist/csr/Stop';
import { UsersThreeIcon as UsersThree } from '@phosphor-icons/react/dist/csr/UsersThree';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import type { NativeSessionItemBuffer, NativeSessionState, NativeSubagentListSnapshot, NativeSubagentStatus, NativeSubagentSummary, NativeSubagentThreadSnapshot, NativeTurnSnapshot } from './sessionTypes.js';
import { activeNativeSubagentStatuses as activeStatuses } from './sessionTypes.js';
import { itemRole, transcriptItemText, type SessionUiLanguage } from './ThreadItemView.js';
import { ConversationMarkdown } from './ConversationMarkdown.js';
import { ConversationTranscript, isSubagentCoordinationItem, isVisibleTranscriptItem } from './ConversationTranscript.js';
import { RuntimeDetails } from './RuntimeDetails.js';
import { formatDuration } from './SessionActivity.js';
import { SubagentAvatar, subagentDisplayStatus } from './SubagentAvatar.js';
import { ConversationVisibilityContext } from './ConversationWorkspaceCache.js';
import { resolveInlineApplicationError } from '../ui/ApplicationErrorDialog.js';
import { createInitialSessionState } from './sessionReducer.js';
import { useReadingScroll, useReadingState } from '../ui/readingState.js';
import { Button } from '../ui/Button.js';
import { InlineNotice, NoticeActionButton } from '../ui/InlineNotice.js';

/** 子智能体工作面只提供原生线程的查看与刷新。 */
interface SubagentWorkspaceProps {
  language: SessionUiLanguage;
  conversationId: string;
  initialSnapshot?: NativeSubagentListSnapshot | null;
  /** 父轮次已确认收件线程的派发指令。 */
  taskPreviews?: ReadonlyMap<string, string>;
  /** 轮次入口发起的一次直接选择。 */
  threadRequest?: { threadId: string };
  /** 向轮次入口同步用户已打开的线程；列表模式可继续从轮次钻入。 */
  onSelectedThreadChange?: (threadId: string | null) => void;
  /** 会话顶栏中与侧栏正文同宽的挂载点。 */
  toolbarHost: HTMLElement | null;
  /** 窄窗口直接使用全宽工作面。 */
  canSplit: boolean;
  fullWidth: boolean;
  onFullWidthChange: (fullWidth: boolean) => void;
  onClose: () => void;
  loadList: () => Promise<NativeSubagentListSnapshot>;
  loadThread: (threadId: string) => Promise<NativeSubagentThreadSnapshot>;
  /** 操作代理通过已有中断命令停止，不给原生线程猜测产品身份。 */
  onStopOperationAgent?: (threadId: string) => Promise<void>;
}

/** 复用主会话消息与详情，面板只保留子线程导航。 */
export function SubagentWorkspace(props: SubagentWorkspaceProps) {
  /** 子线程列表和线程正文分别保存各自的位置。 */
  const listScroll = useReadingScroll('subagent-list');
  const zh = props.language === 'zh-CN';
  const [snapshot, setSnapshot] = useState<NativeSubagentListSnapshot | null>(props.initialSnapshot ?? null);
  const [selectedThreadId, setSelectedThreadId] = useReadingState<string | null>(`subagent:${props.conversationId}`, null);
  const [drilled, setDrilled] = useState(Boolean(props.threadRequest));
  /** 仅在 Swarm 原生结构总览/看板数据存在时展示双页签。 */
  const [listTab, setListTab] = useState<'board' | 'members'>('board');
  const [boardFilter, setBoardFilter] = useState('all');
  const titleRef = useRef<HTMLSpanElement>(null);
  const selectedRowRef = useRef<HTMLButtonElement>(null);
  const focusTarget = useRef<'title' | 'row' | null>(null);
  const [loadedThread, setThread] = useState<NativeSubagentThreadSnapshot | null>(null);
  const thread = loadedThread?.agent.id === selectedThreadId ? loadedThread : null;
  const [loadingList, setLoadingList] = useState(!props.initialSnapshot);
  const [listError, setListError] = useState<unknown>(null);
  const [threadError, setThreadError] = useState<unknown>(null);
  const [stopError, setStopError] = useState<{ id: string; cause: unknown } | null>(null);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const listRequestRef = useRef(0);
  const threadRequestRef = useRef(0);
  const loadListRef = useRef(props.loadList);
  const loadThreadRef = useRef(props.loadThread);
  /** 记录已观察的状态边沿，结束时只追加一次最终详情读取。 */
  const previousAgentRef = useRef<{ id: string; status: NativeSubagentStatus } | null>(null);
  loadListRef.current = props.loadList;
  loadThreadRef.current = props.loadThread;
  useEffect(() => {
    if (!props.initialSnapshot || props.initialSnapshot.conversationId !== props.conversationId) return;
    setSnapshot(props.initialSnapshot);
    setListError(null);
    setLoadingList(false);
  }, [props.conversationId, props.initialSnapshot]);

  const refreshList = useCallback(async (foreground: boolean) => {
    const requestId = ++listRequestRef.current;
    if (foreground) setLoadingList(true);
    try {
      const next = await loadListRef.current();
      if (listRequestRef.current !== requestId) return;
      setSnapshot(next);
      setListError(null);
    } catch (cause) {
      if (listRequestRef.current !== requestId) return;
      setListError(cause);
    } finally {
      if (listRequestRef.current === requestId) setLoadingList(false);
    }
  }, []);

  const readThread = useCallback(async (threadId: string) => {
    const requestId = ++threadRequestRef.current;
    try {
      const next = await loadThreadRef.current(threadId);
      if (threadRequestRef.current !== requestId) return;
      setThread(next);
      setThreadError(null);
    } catch (cause) {
      if (threadRequestRef.current === requestId) setThreadError(cause);
    }
  }, []);

  /** 主会话已经预读时直接使用同一份列表。 */
  const hasInitialSnapshot = Boolean(props.initialSnapshot);
  useEffect(() => {
    if (!hasInitialSnapshot) void refreshList(true);
  }, [hasInitialSnapshot, props.conversationId, refreshList]);

  const grouped = useMemo(() => {
    const items = snapshot?.items ?? [];
    return {
      active: items.filter((item) => activeStatuses.has(item.status)),
      done: items.filter((item) => !activeStatuses.has(item.status)),
    };
  }, [snapshot?.items]);
  const firstAgentId = grouped.active[0]?.id ?? grouped.done[0]?.id;
  useEffect(() => {
    if (props.threadRequest) {
      setSelectedThreadId(props.threadRequest.threadId);
      setDrilled(true);
      titleRef.current?.focus();
    }
  }, [props.threadRequest, setSelectedThreadId]);

  useEffect(() => {
    if (!props.threadRequest && !selectedThreadId && firstAgentId) setSelectedThreadId(firstAgentId);
  }, [firstAgentId, props.threadRequest, selectedThreadId, setSelectedThreadId]);

  useEffect(() => {
    props.onSelectedThreadChange?.(drilled ? selectedThreadId : null);
  }, [drilled, props.onSelectedThreadChange, selectedThreadId]);

  useLayoutEffect(() => {
    if (focusTarget.current === 'title') titleRef.current?.focus();
    if (focusTarget.current === 'row') selectedRowRef.current?.focus();
    focusTarget.current = null;
  }, [selectedThreadId, drilled]);

  useEffect(
    () => () => {
      listRequestRef.current += 1;
    },
    [props.conversationId],
  );
  useEffect(() => {
    setThread(null);
    setThreadError(null);
    if (selectedThreadId) void readThread(selectedThreadId);
    return () => {
      threadRequestRef.current += 1;
    };
  }, [readThread, selectedThreadId, props.conversationId]);

  const selectedAgent = snapshot?.items.find((item) => item.id === selectedThreadId) ?? thread?.agent;
  const selectedStatus = selectedAgent?.status;
  useEffect(() => {
    if (!thread || !selectedThreadId || !selectedStatus || !activeStatuses.has(selectedStatus)) return;
    const timer = setTimeout(() => void readThread(selectedThreadId), 2_000);
    return () => clearTimeout(timer);
  }, [readThread, selectedStatus, selectedThreadId, thread]);

  useEffect(() => {
    const previous = previousAgentRef.current;
    previousAgentRef.current = selectedThreadId && selectedStatus ? { id: selectedThreadId, status: selectedStatus } : null;
    if (selectedThreadId && selectedStatus && previous?.id === selectedThreadId && activeStatuses.has(previous.status) && !activeStatuses.has(selectedStatus)) {
      void readThread(selectedThreadId);
    }
  }, [readThread, selectedStatus, selectedThreadId]);

  const threadItems = useMemo(() => {
    if (!thread) return [];
    const items = thread.turns.flatMap((turn) =>
      turn.items
        .filter((item) => !isSubagentCoordinationItem(item))
        .map<NativeSessionItemBuffer>((item) => ({
          key: `${thread.agent.id}:${turn.id}:${item.id}`,
          conversationId: props.conversationId,
          threadId: thread.agent.id,
          turnId: turn.id,
          itemId: item.id,
          providerItemId: item.providerItemId ?? undefined,
          type: item.type,
          status: item.status,
          phase: item.phase,
          text: item.text,
          payload: item.payload,
          resources: item.resources ?? [],
          timelineAt: item.startedAt ?? item.updatedAt,
          updatedAt: item.updatedAt,
        })),
    );
    const firstTurn = thread.turns[0];
    const task = thread.taskInstruction;
    // 优先使用真实输入，包括不可读的输入占位；仅给确有归属的首轮补上已知任务。
    if (firstTurn && thread.historyBoundary.state === 'confirmed' && task.state === 'available' && task.text && !items.some((item) => item.turnId === firstTurn.id && itemRole(item) === 'user')) {
      const itemId = `subagent-task:${thread.agent.id}`;
      items.unshift({
        key: itemId,
        itemId,
        conversationId: props.conversationId,
        threadId: thread.agent.id,
        turnId: firstTurn.id,
        type: 'userMessage',
        status: 'completed',
        phase: '',
        text: task.text,
        payload: {},
        resources: [],
        timelineAt: firstTurn.startedAt ?? undefined,
      });
    }
    return items;
  }, [props.conversationId, thread]);
  const transcriptState = useMemo(() => (thread ? projectSubagentTranscriptState(props.conversationId, thread, threadItems) : null), [props.conversationId, thread, threadItems]);
  const hasVisibleItems = threadItems.some(isVisibleTranscriptItem);
  const task = thread && !thread.turns.length ? thread.taskInstruction : null;
  const startupBlock = selectedAgent?.startupBlock;
  const firstInput = threadItems.find((item) => item.turnId === thread?.turns[0]?.id && itemRole(item) === 'user');
  const selectedTask = firstInput ? (isVisibleTranscriptItem(firstInput) ? transcriptItemText(firstInput, props.language) : null) : task?.text;
  /** 保留已读到的任务摘录，切换成员时列表仍能显示它。 */
  const readPreviews = useRef(new Map<string, string>());
  useEffect(() => {
    if (!thread) return;
    if (selectedTask) readPreviews.current.set(thread.agent.id, selectedTask.slice(0, 240));
    else readPreviews.current.delete(thread.agent.id);
  }, [thread, selectedTask]);
  const title = zh ? '智能体' : 'Agents';
  const toggleLabel = props.fullWidth ? (zh ? '恢复分栏' : 'Restore split') : zh ? '扩展为全宽' : 'Expand full width';

  function selectAgent(agent: NativeSubagentSummary) {
    focusTarget.current = 'title';
    setDrilled(true);
    setSelectedThreadId(agent.id);
  }

  const header = (
    <header className="session-context-workspace-header session-subagent-header" data-drilled={drilled}>
      <span className="session-context-workspace-title" ref={titleRef} tabIndex={-1}>
        <Button
          unstyled
          className="session-subagent-back"
          data-icon-tooltip={zh ? '返回智能体列表' : 'Back to agent list'}
          type="button"
          aria-label={zh ? '返回智能体列表' : 'Back to agent list'}
          onClick={() => {
            focusTarget.current = 'row';
            setDrilled(false);
          }}
        >
          <ArrowLeft aria-hidden="true" />
        </Button>
        <UsersThree aria-hidden="true" />
        <strong className="session-subagent-heading-list">{title}</strong>
        {snapshot ? <small className="session-subagent-count">{snapshot.items.length}</small> : null}
        <strong className="session-subagent-heading-detail">{selectedAgent?.title ?? title}</strong>
      </span>
      <nav aria-label={zh ? '智能体面板操作' : 'Agent panel actions'}>
        <Button
          unstyled
          type="button"
          aria-label={zh ? '刷新智能体' : 'Refresh agents'}
          data-icon-tooltip={zh ? '刷新智能体' : 'Refresh agents'}
          onClick={() => Promise.all([refreshList(true), selectedThreadId ? readThread(selectedThreadId) : undefined])}
        >
          <ArrowsClockwise aria-hidden="true" />
        </Button>
        {props.canSplit ? (
          <Button unstyled type="button" aria-label={toggleLabel} data-icon-tooltip={toggleLabel} onClick={() => props.onFullWidthChange(!props.fullWidth)}>
            {props.fullWidth ? <ArrowsIn aria-hidden="true" /> : <ArrowsOut aria-hidden="true" />}
          </Button>
        ) : null}
        <Button unstyled type="button" aria-label={zh ? '关闭智能体面板' : 'Close agent panel'} data-icon-tooltip={zh ? '关闭' : 'Close'} onClick={props.onClose}>
          <X aria-hidden="true" />
        </Button>
      </nav>
    </header>
  );

  const model = thread?.runtime.model;
  const effort = thread?.runtime.effort;
  const identityMeta = [selectedAgent?.role, model?.state === 'available' ? model.value : null, effort?.state === 'available' ? effort.value : null].filter(Boolean).join(' · ');
  const selectedRun = selectedAgent && subagentDisplayStatus(selectedAgent) === 'running';
  const ticking = grouped.active.some((agent) => subagentDisplayStatus(agent) === 'running' && agent.createdAt) || Boolean(selectedRun && selectedAgent.createdAt);
  const finishedTime = thread?.agent.status === 'completed' && selectedStatus === 'completed' ? durationBetween(thread.turns[0]?.startedAt, thread.turns.at(-1)?.completedAt) : null;

  function renderError(error: unknown, retry: () => Promise<void>) {
    const { summary, openDetails } = resolveInlineApplicationError(error, { language: zh ? 'zh-CN' : 'en' });
    return (
      <InlineNotice
        variant="strip"
        edge="docked"
        tone="error"
        className="session-subagent-error"
        actions={
          <>
            <NoticeActionButton action="primary" onClick={retry}>
              <ArrowsClockwise aria-hidden="true" />
              {zh ? '重新读取' : 'Reload'}
            </NoticeActionButton>
            {openDetails ? (
              <NoticeActionButton action="details" onClick={openDetails}>
                {zh ? '详情' : 'Details'}
              </NoticeActionButton>
            ) : null}
          </>
        }
      >
        {summary}
      </InlineNotice>
    );
  }

  return (
    <aside className="session-subagent-workspace" data-full-width={props.fullWidth || undefined} aria-label={title}>
      {props.toolbarHost ? createPortal(header, props.toolbarHost) : header}
      <SubagentClock running={ticking}>
        <div className="session-subagent-body" data-drilled={drilled}>
          <nav ref={listScroll} className="session-subagent-list" aria-label={zh ? '智能体列表' : 'Agent list'}>
            {listError ? renderError(listError, () => refreshList(true)) : null}
            {loadingList && !snapshot ? <SubagentStatus busy label={zh ? '正在读取智能体…' : 'Loading agents…'} /> : null}
            {snapshot?.swarmOverview ? (
              <div className="session-subagent-swarm-tabs" role="tablist" aria-label={zh ? 'Swarm 视图切换' : 'Swarm views'}>
                <Button unstyled type="button" role="tab" className="session-subagent-swarm-tab" aria-selected={listTab === 'board'} onClick={() => setListTab('board')}>
                  {zh ? `看板 (${snapshot.swarmOverview.posts.length})` : `Board (${snapshot.swarmOverview.posts.length})`}
                </Button>
                <Button unstyled type="button" role="tab" className="session-subagent-swarm-tab" aria-selected={listTab === 'members'} onClick={() => setListTab('members')}>
                  {zh ? `成员 (${snapshot.items.length})` : `Members (${snapshot.items.length})`}
                </Button>
              </div>
            ) : null}
            {snapshot?.swarmOverview && listTab === 'board' ? (
              <div className="session-subagent-swarm-board">
                {snapshot.swarmOverview.goal || snapshot.swarmOverview.threads?.length ? (
                  <section className="session-subagent-swarm-plan">
                    {snapshot.swarmOverview.goal ? (
                      <>
                        <strong>{snapshot.swarmOverview.goal.title}</strong>
                        {snapshot.swarmOverview.goal.line ? <p>{snapshot.swarmOverview.goal.line}</p> : null}
                      </>
                    ) : null}
                    {snapshot.swarmOverview.threads?.length ? (
                      <div className="session-subagent-swarm-threads">
                        {snapshot.swarmOverview.threads.map((item) => (
                          <span key={item.id} className="session-subagent-swarm-thread" title={item.goal || item.title}>
                            {item.title}
                            {item.tasks.length ? ` · ${item.tasks.map((name) => `@${name.replace(/^@+/u, '')}`).join(' ')}` : ''}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </section>
                ) : null}
                {snapshot.swarmOverview.posts.length > 0 ? (
                  <>
                    <div className="session-subagent-swarm-filters">
                      {['all', ...new Set(snapshot.swarmOverview.posts.flatMap((post) => [post.from, post.to]).filter((handle) => handle && handle !== '@all'))].map((handle) => (
                        <Button unstyled key={handle} type="button" className="session-subagent-swarm-filter" aria-pressed={boardFilter === handle} onClick={() => setBoardFilter(handle)}>
                          {handle === 'all' ? (zh ? '全部' : 'All') : handle}
                        </Button>
                      ))}
                    </div>
                    <div className="session-subagent-swarm-posts">
                      {snapshot.swarmOverview.posts
                        .filter((post) => boardFilter === 'all' || post.from === boardFilter || post.to === boardFilter)
                        .map((post) => (
                          <article key={post.id} className="session-subagent-swarm-post">
                            <header>
                              <span>
                                <strong>{post.from}</strong> → <strong>{post.to}</strong>
                              </span>
                              {post.timestamp ? <time>{new Date(post.timestamp).toLocaleTimeString(props.language, { hour: '2-digit', minute: '2-digit' })}</time> : null}
                            </header>
                            <p>{post.text}</p>
                          </article>
                        ))}
                    </div>
                  </>
                ) : (
                  <SubagentStatus label={zh ? '暂无共享消息板记录' : 'No board posts yet'} />
                )}
              </div>
            ) : (
              <>
                {!loadingList && snapshot && !snapshot.items.length ? <SubagentStatus label={zh ? '暂无智能体' : 'No agents'} /> : null}
                {(
                  [
                    ['active', zh ? '进行中' : 'Active'],
                    ['done', zh ? '已结束' : 'Finished'],
                  ] as const
                ).map(([key, label]) =>
                  grouped[key].length ? (
                    <section className="session-subagent-group" key={key}>
                      <header>
                        <strong>{label}</strong>
                        <span>{grouped[key].length}</span>
                      </header>
                      {grouped[key].map((agent) => {
                        const selected = selectedThreadId === agent.id;
                        const preview = props.taskPreviews?.get(agent.id) ?? (selected && thread ? selectedTask : readPreviews.current.get(agent.id)) ?? (agent.preview || undefined);
                        return (
                          <Button key={agent.id} ref={selected ? selectedRowRef : undefined} unstyled type="button" className="session-subagent-row" aria-current={selected} onClick={() => selectAgent(agent)}>
                            <SubagentAvatar agent={agent} />
                            <span className="session-subagent-row-copy">
                              <span className="session-subagent-row-heading">
                                <strong title={agent.title}>{agent.title}</strong>
                                {agent.role ? <small title={agent.role}>{agent.role}</small> : null}
                                <span className="session-subagent-row-meta" data-tone={agentTone(agent)} title={statusLabel(agent, props.language)}>
                                  <AgentRowTime agent={agent} language={props.language} />
                                </span>
                              </span>
                              {preview ? <span className="session-subagent-row-preview">{preview}</span> : null}
                            </span>
                          </Button>
                        );
                      })}
                    </section>
                  ) : null,
                )}
              </>
            )}
          </nav>
          <div className="session-subagent-detail">
            {selectedAgent ? (
              <header className="session-subagent-identity">
                <SubagentAvatar agent={selectedAgent} size="large" />
                <div className="session-subagent-identity-copy">
                  <div className="session-subagent-identity-name">
                    <h2 title={selectedAgent.title}>{selectedAgent.title}</h2>
                    {thread ? <RuntimeDetails key={thread.agent.id} runtime={thread.runtime} language={props.language} scope="subagent" resources={conversationUsedResources(thread.turns.flatMap((turn) => turn.items))} /> : null}
                  </div>
                  {identityMeta ? <small title={identityMeta}>{identityMeta}</small> : null}
                </div>
                {selectedAgent.operation && activeStatuses.has(selectedAgent.status) && props.onStopOperationAgent ? (
                  <Button
                    unstyled
                    type="button"
                    className="session-subagent-stop"
                    disabled={stoppingId !== null}
                    aria-busy={stoppingId === selectedAgent.id}
                    onClick={async () => {
                      const id = selectedAgent.id;
                      setStoppingId(id);
                      setStopError(null);
                      try {
                        await props.onStopOperationAgent!(id);
                        await refreshList(false);
                      } catch (cause) {
                        setStopError({ id, cause });
                      } finally {
                        setStoppingId((current) => (current === id ? null : current));
                      }
                    }}
                  >
                    <Stop aria-hidden="true" />
                    {selectedAgent.dispatchUnconfirmed ? (zh ? '核对并停止' : 'Check and stop') : zh ? '停止' : 'Stop'}
                  </Button>
                ) : null}
                <span className="session-subagent-pill" data-tone={agentTone(selectedAgent)}>
                  {statusLabel(selectedAgent, props.language)}
                  {selectedRun && selectedAgent.createdAt ? <AgentElapsed since={selectedAgent.createdAt} prefix=" · " /> : finishedTime ? ` · ${finishedTime}` : null}
                </span>
              </header>
            ) : null}
            {stopError && stopError.id === selectedThreadId
              ? (() => {
                  const { summary, openDetails } = resolveInlineApplicationError(stopError.cause, { language: zh ? 'zh-CN' : 'en' });
                  return (
                    <InlineNotice
                      variant="strip"
                      edge="docked"
                      tone="error"
                      className="session-subagent-error"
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
                })()
              : null}
            {threadError && selectedThreadId ? renderError(threadError, () => readThread(selectedThreadId)) : null}
            {selectedThreadId && !thread && !threadError ? <SubagentStatus busy label={zh ? '正在读取智能体会话…' : 'Loading agent conversation…'} /> : null}
            {thread?.historyBoundary.state === 'unavailable' ? (
              <InlineNotice
                variant="strip"
                edge="docked"
                tone="warning"
                role="status"
                className="session-subagent-boundary-notice"
                prefix={zh ? '部分历史归属不可确认' : 'Some history could not be attributed'}
                detail={thread.historyBoundary.reason || undefined}
              >
                {zh ? '无法确认属于此智能体的内容已隐藏。' : 'Content that could not be confirmed as belonging to this agent is hidden.'}
              </InlineNotice>
            ) : null}
            {task?.state === 'available' && task.text ? (
              <div className="session-subagent-task">
                <article className="session-thread-item session-thread-item-user">
                  <ConversationMarkdown text={task.text} streamId={`subagent-task:${selectedThreadId}`} phase="final" language={props.language} />
                </article>
              </div>
            ) : null}
            {startupBlock && selectedAgent
              ? (() => {
                  const resolved = startupBlock.error ? resolveInlineApplicationError(startupBlock.error, { language: zh ? 'zh-CN' : 'en' }) : null;
                  return (
                    <InlineNotice
                      variant="strip"
                      edge="docked"
                      tone="error"
                      className="session-subagent-error"
                      prefix={resolved ? statusLabel(selectedAgent, props.language) : undefined}
                      actions={
                        resolved?.openDetails ? (
                          <NoticeActionButton action="details" onClick={resolved.openDetails}>
                            {zh ? '查看详情' : 'View details'}
                          </NoticeActionButton>
                        ) : null
                      }
                    >
                      {resolved ? resolved.summary : statusLabel(selectedAgent, props.language)}
                    </InlineNotice>
                  );
                })()
              : null}
            {thread && transcriptState && hasVisibleItems ? (
              <section className="session-subagent-thread" aria-label={zh ? '智能体会话' : 'Agent conversation'}>
                <ConversationTranscript state={transcriptState} language={props.language} historyOnly={Boolean(startupBlock) || !activeStatuses.has(thread.agent.status)} transcriptHydrated />
              </section>
            ) : thread && !startupBlock ? (
              <SubagentStatus
                busy={thread.agent.status === 'pending' || thread.agent.status === 'running'}
                label={thread.agent.status === 'completed' ? (zh ? '已完成 · 暂无可显示消息' : 'Completed · No visible messages') : statusLabel(thread.agent, props.language)}
              />
            ) : null}
          </div>
        </div>
      </SubagentClock>
    </aside>
  );
}

/** 子线程仅适配原生状态与身份，展示规则交给共享时间线。 */
function projectSubagentTranscriptState(conversationId: string, thread: NativeSubagentThreadSnapshot, items: readonly NativeSessionItemBuffer[]): NativeSessionState {
  const base = createInitialSessionState();
  const terminalTurnIds: NativeSessionState['terminalTurnIds'] = {};
  const turnsByProviderId: Record<string, NativeTurnSnapshot> = {};
  for (const turn of thread.turns) {
    const turnItems = items.filter((item) => item.turnId === turn.id);
    const timeline = turnItems
      .map((item) => item.timelineAt ?? item.updatedAt)
      .filter((value): value is string => Boolean(value))
      .sort();
    const updated = turnItems
      .map((item) => item.updatedAt)
      .filter((value): value is string => Boolean(value))
      .sort();
    const status = normalizeSubagentTurnStatus(turn.status);
    const terminal = terminalSubagentTurnStatus(status);
    if (terminal) terminalTurnIds[turn.id] = terminal;
    const createdAt = timeline[0] ?? thread.agent.createdAt ?? thread.agent.updatedAt ?? new Date(0).toISOString();
    const updatedAt = updated.at(-1) ?? timeline.at(-1) ?? thread.agent.updatedAt ?? createdAt;
    turnsByProviderId[turn.id] = {
      id: turn.id,
      providerTurnId: turn.id,
      submissionId: null,
      status,
      startedAt: turn.startedAt,
      completedAt: turn.completedAt,
      createdAt,
      updatedAt,
    };
  }
  // Agent 汇总状态可能比具体轮次晚到；不能把最后一个已终结轮次重新标成活动轮次并回显旧 reasoning。
  const activeTurnId = activeStatuses.has(thread.agent.status) ? ([...thread.turns].reverse().find((turn) => !terminalSubagentTurnStatus(normalizeSubagentTurnStatus(turn.status)))?.id ?? null) : null;
  const itemMap = Object.fromEntries(items.map((item) => [item.key, item]));
  const latestUpdatedAt = items
    .map((item) => item.updatedAt)
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1);
  return {
    ...base,
    transportState: 'ready',
    conversationState: thread.agent.status === 'pending' ? 'starting_turn' : thread.agent.status === 'running' ? 'active_prework' : thread.agent.status === 'waiting' ? 'waiting_user_input' : 'native_idle',
    conversationId: `${conversationId}:subagent:${thread.agent.id}`,
    providerThreadId: thread.agent.id,
    activeTurnId,
    startedTurnId: activeTurnId,
    turnsByProviderId,
    terminalTurnIds,
    items: itemMap,
    itemOrder: items.map((item) => item.key),
    transcriptRevision: latestUpdatedAt ? Date.parse(latestUpdatedAt) || items.length : items.length,
  };
}

/** 归一化原生线程状态，不将已结束轮次重新变为运行。 */
function normalizeSubagentTurnStatus(status: string): string {
  const normalized = status.trim().toLowerCase();
  if (normalized === 'in_progress' || normalized === 'inprogress' || normalized === 'active') return 'running';
  if (normalized === 'cancelled' || normalized === 'canceled') return 'interrupted';
  return normalized || 'running';
}

function terminalSubagentTurnStatus(status: string): 'completed' | 'interrupted' | 'failed' | null {
  if (status === 'completed') return 'completed';
  if (status === 'interrupted') return 'interrupted';
  if (status === 'failed') return 'failed';
  return null;
}

const ElapsedClock = createContext(0);

/** 全面板共享一个时钟，只有显示运行时长的文字订阅秒级刷新。 */
function SubagentClock(props: { running: boolean; children: ReactNode }) {
  const visible = useContext(ConversationVisibilityContext);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!props.running || !visible) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [props.running, visible]);
  return <ElapsedClock.Provider value={now}>{props.children}</ElapsedClock.Provider>;
}

function durationBetween(start: string | null | undefined, end: string | number | null | undefined) {
  if (!start || !end) return null;
  const elapsed = (typeof end === 'number' ? end : Date.parse(end)) - Date.parse(start);
  return Number.isFinite(elapsed) && elapsed >= 0 ? formatDuration(Math.floor(elapsed / 1_000)) : null;
}

function AgentElapsed(props: { since: string; prefix?: string }) {
  const duration = durationBetween(props.since, useContext(ElapsedClock));
  return duration ? (
    <>
      {props.prefix}
      {duration}
    </>
  ) : null;
}

function agentTone(agent: NativeSubagentSummary) {
  const status = subagentDisplayStatus(agent);
  if (status === 'running') return 'active';
  if (status === 'failed' || status === 'blocked') return 'danger';
}

function AgentRowTime(props: { agent: NativeSubagentSummary; language: SessionUiLanguage }) {
  const status = subagentDisplayStatus(props.agent);
  if (status === 'running' && props.agent.createdAt) return <AgentElapsed since={props.agent.createdAt} />;
  if (status === 'completed' && props.agent.updatedAt) {
    const updated = new Date(props.agent.updatedAt);
    if (Number.isFinite(updated.getTime())) return <time dateTime={props.agent.updatedAt}>{updated.toLocaleTimeString(props.language, { hour: '2-digit', minute: '2-digit' })}</time>;
  }
  return <>{statusLabel(props.agent, props.language)}</>;
}

/** 列表和详情共用紧凑状态行，只有正在读取或运行时显示进度。 */
function SubagentStatus(props: { label: string; busy?: boolean }) {
  return (
    <p className="session-subagent-status" role="status">
      {props.busy ? <span className="session-command-spinner" aria-hidden="true" /> : null}
      {props.label}
    </p>
  );
}

/** 已暂停的提交在列表和无可见轮次的详情中使用同一个标签。 */
function statusLabel({ status, startupBlock, dispatchUnconfirmed }: NativeSubagentSummary, language: SessionUiLanguage): string {
  const zh = language === 'zh-CN';
  if (startupBlock) return zh ? '启动受阻' : 'Startup blocked';
  if (dispatchUnconfirmed) return zh ? '派发待核对' : 'Dispatch unconfirmed';
  if (status === 'pending') return zh ? '准备中' : 'Preparing';
  if (status === 'running') return zh ? '运行中' : 'Running';
  if (status === 'waiting') return zh ? '等待中' : 'Waiting';
  if (status === 'completed') return zh ? '已完成' : 'Completed';
  if (status === 'interrupted') return zh ? '已中断' : 'Interrupted';
  if (status === 'failed') return zh ? '失败' : 'Failed';
  return zh ? '状态未知' : 'Unknown';
}

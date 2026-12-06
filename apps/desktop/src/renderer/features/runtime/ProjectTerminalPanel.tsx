import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { isInteractiveShellSession } from '@zeus/shared';
import type { AiRuntimeSession, DashboardClient, ProjectRecord } from '../../apiClient.js';
import { HugeiconsIcon } from '../../ui/HugeiconsIcon.js';
import '../../commandCenter.css';
import { createPortal } from 'react-dom';
import { isMacOSPlatform, platformShortcutLabel } from '../../platform.js';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { ArrowClockwiseIcon as ArrowClockwise } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { StopIcon as Stop } from '@phosphor-icons/react/dist/csr/Stop';
import { TerminalTabs } from './TerminalTabs.js';
import { observeTerminalTheme, terminalDisplayOptions } from './terminalPresentation.js';
import { VisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';
import { TerminalSearchBar, TerminalSearchButton, useTerminalSearch } from './TerminalSearch.js';
import { Button } from '../../ui/Button.js';
import { useNativeViewportOverlay } from '../../ui/nativeViewport.js';

/** 终端面板状态持久化存储键前缀。 */
const TERMINAL_STATE_STORAGE_KEY_PREFIX = 'zeus.terminal-panel-state.';

/** 从本地存储读取终端面板状态。 */
function readTerminalPanelState(projectId: string): { heightShare: number } {
  try {
    const stored = window.localStorage.getItem(`${TERMINAL_STATE_STORAGE_KEY_PREFIX}${projectId}`);
    if (!stored) return { heightShare: 42 };
    const parsed = JSON.parse(stored);
    return {
      heightShare: typeof parsed.heightShare === 'number' ? Math.min(70, Math.max(25, parsed.heightShare)) : 42,
    };
  } catch {
    return { heightShare: 42 };
  }
}

/** 将终端面板状态保存到本地存储。 */
function saveTerminalPanelState(projectId: string, state: { heightShare: number }): void {
  try {
    window.localStorage.setItem(`${TERMINAL_STATE_STORAGE_KEY_PREFIX}${projectId}`, JSON.stringify(state));
  } catch {
    // 忽略存储失败
  }
}

/** 右侧项目入口打开独立终端底栏，收起不结束后台进程。 */
export function ProjectTerminalPanel(props: {
  project: ProjectRecord;
  client: DashboardClient;
  language: 'zh-CN' | 'en-US';
  dockHost: HTMLDivElement | null;
  /** 显示状态由工作区协调，避免与 Git 底栏重叠。 */ open: boolean;
  /** 打开或收起只改变显示，不更改后台进程。 */ onOpenChange(open: boolean): void;
}) {
  /** 当前界面语言。 */
  const zh = props.language === 'zh-CN';
  /** 搜索绑定当前标签的现有终端，独立于启停和连接状态。 */
  const search = useTerminalSearch();
  /** 工具栏与底栏使用同一个显示状态。 */
  const open = props.open;
  /** 首次打开后保留显示实例，收起不重新回放或连接。 */
  const [opened, setOpened] = useState(false);
  /** 高度比例按项目ID持久化。 */
  const [heightShare, setHeightShare] = useState(() => readTerminalPanelState(props.project.id).heightShare);
  /** 收起后把键盘焦点还给入口。 */
  const entryRef = useRef<HTMLButtonElement>(null);
  /** 标签与输出面板的无障碍关联保持唯一。 */
  const panelId = useId();
  /** 当前项目的交互 shell 与选中身份。 */
  const [sessions, setSessions] = useState<AiRuntimeSession[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 首次读取完成后才能决定恢复会话还是新建。 */
  const [loading, setLoading] = useState(true);
  /** 启停期间防止重复提交。 */
  const [busy, setBusy] = useState(false);
  /** 连续点击与快捷键在 React 更新前也只提交一次启动。 */
  const startInFlightRef = useRef(false);
  /** 列表故障直接显示，操作故障沿用应用错误弹窗。 */
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** 重连只重建显示端，不重启进程。 */
  const [connection, setConnection] = useState(0);
  /** 最新选中会话始终来自后台状态。 */
  const selected = sessions.find((session) => session.id === selectedId);
  /** 启停结果不能被更早发出的列表读取覆盖。 */
  const revisionRef = useRef(0);
  /** 本次挂载已关闭的标签不再被轮询或重连恢复。 */
  const closedIdsRef = useRef(new Set<string>());
  /** 关闭请求的进度与同步互斥保护。 */
  const [closingId, setClosingId] = useState<string | null>(null);
  /** 同一轮事件中也不能重复发出关闭请求。 */
  const closeInFlightRef = useRef(false);
  /** 异步关闭完成时读取最新列表，保留期间新发现的终端。 */
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  /** 当项目ID变化时，从持久化存储恢复状态。 */
  useEffect(() => {
    const savedState = readTerminalPanelState(props.project.id);
    setHeightShare(savedState.heightShare);
  }, [props.project.id]);

  /** 只持久化高度，重新进入项目不会自动开启终端。 */
  useEffect(() => {
    saveTerminalPanelState(props.project.id, { heightShare });
  }, [props.project.id, heightShare]);

  useEffect(() => {
    /** 卸载后不回写，轮询之间不并发。 */
    let disposed = false;
    let refreshing = false;
    /** 从项目归属和精确 shell 参数恢复终端列表。 */
    async function refresh(): Promise<void> {
      if (refreshing) return;
      refreshing = true;
      const revision = revisionRef.current;
      try {
        const items = (await props.client.loadRuntimeSessions({ projectId: props.project.id })).filter(
          (session) => session.projectId === props.project.id && isInteractiveShellSession(session) && !session.archived && !session.deletedAt && !closedIdsRef.current.has(session.id),
        );
        if (disposed || revision !== revisionRef.current) return;
        setSessions(items);
        setSelectedId((current) => (items.some((session) => session.id === current) ? current : ((items.find((session) => session.status === 'running') ?? items[0])?.id ?? null)));
        setLoadFailed(false);
      } catch {
        if (!disposed) setLoadFailed(true);
      } finally {
        refreshing = false;
        if (!disposed) setLoading(false);
      }
    }
    void refresh();
    /** 事件负责及时更新，轮询负责断线补偿。 */
    const timer = open ? window.setInterval(() => void refresh(), 2_000) : undefined;
    const unsubscribe = props.client.subscribeEvents(
      (event) => {
        if (event.payload.projectId === props.project.id && ['runtime.session.created', 'runtime.session.ended', 'runtime.session.stopped'].includes(event.type)) void refresh();
      },
      (state) => {
        if (state === 'connected') void refresh();
      },
    );
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearInterval(timer);
      unsubscribe();
    };
  }, [props.client, props.project.id, open]);

  /** 点击即授权开启终端，沿用后台权限与一次性确认记录，不再弹二次提示。 */
  async function start(): Promise<void> {
    if (busy || startInFlightRef.current || loadFailed) return;
    startInFlightRef.current = true;
    setBusy(true);
    setError(null);
    try {
      /** 能力与项目配置检查互不依赖。 */
      const [status, config] = await Promise.all([props.client.loadRuntimeStatus(), props.client.loadProjectConfig(props.project.id)]);
      if (status.terminal?.provider !== 'node-pty' || !status.terminal.pty.available || !status.terminal.shell)
        throw new Error(zh ? '当前终端组件不可用，请检查应用安装后重试。' : 'The terminal backend is unavailable. Check the app installation and retry.');
      if (!config.security.allowShell)
        await props.client.saveProjectConfig(props.project.id, {
          database: config.database,
          security: { ...config.security, allowShell: true },
        });
      /** 不拼接路径到 shell 命令；后台从当前项目记录解析默认目录。 */
      const sessionInput = { projectId: props.project.id, ...status.terminal.shell };
      const confirmation = await props.client.createRuntimeConfirmation({ action: 'start_generic_session', reason: '用户点击开启项目终端', session: sessionInput });
      await props.client.confirmRuntimeOperation(confirmation.id);
      const session = await props.client.startRuntimeSession({ ...sessionInput, confirmationId: confirmation.id });
      revisionRef.current += 1;
      setSessions((current) => [session, ...current.filter((item) => item.id !== session.id)]);
      setSelectedId(session.id);
    } catch (failure) {
      setError(failure);
    } finally {
      startInFlightRef.current = false;
      setBusy(false);
    }
  }

  /** 保留当前标签与历史输出；只有明确读取到空列表时首次创建。 */
  function show(): void {
    if (loading || busy) return;
    setOpened(true);
    props.onOpenChange(true);
    if (selected) return;
    /** 无选中标签时优先恢复运行会话，再恢复已有输出。 */
    const existing = sessions.find((session) => session.status === 'running') ?? sessions[0];
    if (existing) setSelectedId(existing.id);
    else if (!loadFailed) void start();
  }

  useEffect(() => {
    /** 数字快捷键与按钮使用同一入口及忙碌保护，不把按键传给 Shell。 */
    function toggleFromKeyboard(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey || event.key !== '5') return;
      if (!(isMacOSPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
      if (document.querySelector('[aria-modal="true"]:not([aria-hidden="true"])')) return;
      event.preventDefault();
      event.stopPropagation();
      entryRef.current?.click();
    }
    window.addEventListener('keydown', toggleFromKeyboard, true);
    return () => window.removeEventListener('keydown', toggleFromKeyboard, true);
  }, []);

  /** 只结束选中终端及其进程树，已产生的输出仍可查看。 */
  async function stop(): Promise<void> {
    if (!selected || busy) return;
    setBusy(true);
    setError(null);
    try {
      const session = await props.client.stopRuntimeSession(selected.id);
      revisionRef.current += 1;
      setSessions((current) => current.map((item) => (item.id === session.id ? session : item)));
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  /** 关闭标签直接结束运行进程；只有成功后才移除，失败保留标签和错误。 */
  async function closeTab(session: AiRuntimeSession): Promise<void> {
    if (busy || closeInFlightRef.current) return;
    closeInFlightRef.current = true;
    setBusy(true);
    setClosingId(session.id);
    setError(null);
    try {
      if (['running', 'orphan_detected'].includes(session.status)) await props.client.stopRuntimeSession(session.id);
      closedIdsRef.current.add(session.id);
      revisionRef.current += 1;
      /** 按屏幕上的顺序选择右邻标签，末尾关闭时选择左邻标签。 */
      const displayed = sessionsRef.current.slice().reverse();
      /** 当前标签在最新列表中的位置。 */
      const index = displayed.findIndex((item) => item.id === session.id);
      /** 保留所有未关闭的终端，输出与历史记录不做删除。 */
      const remaining = displayed.filter((item) => item.id !== session.id);
      setSessions((current) => current.filter((item) => item.id !== session.id));
      setSelectedId((current) => (current === session.id ? (remaining[Math.max(0, Math.min(index, remaining.length - 1))]?.id ?? null) : current));
      if (remaining.length === 0) hide();
    } catch (failure) {
      setError(failure);
    } finally {
      closeInFlightRef.current = false;
      setClosingId(null);
      setBusy(false);
    }
  }

  /** 根据工作区高度调整分屏比例，保留上方页面的操作空间。 */
  function resize(clientY: number): void {
    const rect = props.dockHost?.getBoundingClientRect();
    if (rect?.height) setHeightShare(Math.min(70, Math.max(25, ((rect.bottom - clientY) / rect.height) * 100)));
  }

  /** 只收起显示端，不终止后台 shell。 */
  function hide(): void {
    props.onOpenChange(false);
    entryRef.current?.focus();
  }

  return (
    <>
      <Button
        unstyled
        ref={entryRef}
        type="button"
        className={open ? 'is-active' : ''}
        data-project-tool="terminal"
        aria-label={platformShortcutLabel(zh ? '终端（⌘5）' : 'Terminal (⌘5)')}
        data-icon-tooltip={platformShortcutLabel(zh ? '终端（⌘5）' : 'Terminal (⌘5)')}
        aria-keyshortcuts={`${isMacOSPlatform() ? 'Meta' : 'Control'}+5`}
        aria-controls={panelId}
        onClick={() => (open ? hide() : show())}
        disabled={loading || busy}
        aria-expanded={open}
      >
        <HugeiconsIcon name="terminal" />
      </Button>
      {opened && props.dockHost
        ? createPortal(
            <TerminalDock open={open} heightShare={heightShare} label={zh ? '项目终端' : 'Project terminal'} search={search}>
              <div
                className="project-terminal-resizer"
                role="separator"
                aria-label={zh ? '调整终端高度' : 'Resize terminal'}
                aria-orientation="horizontal"
                aria-valuemin={25}
                aria-valuemax={70}
                aria-valuenow={Math.round(heightShare)}
                tabIndex={0}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  resize(event.clientY);
                }}
                onPointerMove={(event) => {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(event.clientY);
                }}
                onPointerUp={(event) => {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                }}
                onPointerCancel={(event) => {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                }}
                onKeyDown={(event) => {
                  if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                  event.preventDefault();
                  setHeightShare((current) => Math.min(70, Math.max(25, current + (event.key === 'ArrowUp' ? 2 : -2))));
                }}
              />
              <header className="zeus-terminal-toolbar">
                <TerminalTabs
                  sessions={sessions.slice().reverse()}
                  activeId={selectedId}
                  panelId={panelId}
                  language={props.language}
                  visible={open}
                  starting={busy && !closingId && !selected}
                  newDisabled={busy || loadFailed}
                  closingId={closingId}
                  closeDisabled={busy || loadFailed}
                  onSelect={setSelectedId}
                  onNew={() => start()}
                  onClose={(session) => closeTab(session)}
                />
                <TerminalSearchButton search={search} language={props.language} />
                {selected ? (
                  <>
                    <Button unstyled className="zeus-terminal-action" type="button" data-icon-tooltip={zh ? '重新连接' : 'Reconnect'} aria-label={zh ? '重新连接' : 'Reconnect'} onClick={() => setConnection((value) => value + 1)}>
                      <ArrowClockwise aria-hidden="true" />
                    </Button>
                    <Button
                      unstyled
                      className="zeus-terminal-action"
                      type="button"
                      data-icon-tooltip={zh ? '结束会话' : 'End session'}
                      aria-label={zh ? '结束会话' : 'End session'}
                      disabled={busy || loadFailed || !['running', 'orphan_detected'].includes(selected.status)}
                      onClick={() => stop()}
                    >
                      <Stop aria-hidden="true" />
                    </Button>
                  </>
                ) : null}
                <Button unstyled className="zeus-terminal-action" type="button" data-icon-tooltip={zh ? '收起终端' : 'Hide terminal'} aria-label={zh ? '收起终端' : 'Hide terminal'} onClick={hide}>
                  <X aria-hidden="true" />
                </Button>
              </header>
              <TerminalSearchBar search={search} language={props.language} />
              <div className="project-terminal-content" role="tabpanel" id={panelId} aria-labelledby={selectedId ? `${panelId}-${selectedId}` : undefined}>
                {loadFailed ? <p role="status">{zh ? '终端列表连接中断，正在重连…' : 'Terminal list disconnected. Reconnecting…'}</p> : null}
                {error ? (
                  <p role="alert">
                    <VisibleApplicationError error={error} language={zh ? 'zh-CN' : 'en'} />
                  </p>
                ) : null}
                {selected ? (
                  <InteractiveTerminalPane key={`${selected.id}:${connection}`} client={props.client} session={selected} zh={zh} bindSearch={search.bind} />
                ) : (
                  <p role="status">{busy ? (zh ? '正在开启终端…' : 'Opening terminal…') : zh ? '尚无终端会话' : 'No terminal sessions'}</p>
                )}
              </div>
            </TerminalDock>,
            props.dockHost,
          )
        : null}
    </>
  );
}

/** 保留终端显示实例；高度动效结束后隐藏表面，收起期间立即退出交互。 */
function TerminalDock(props: { open: boolean; heightShare: number; label: string; children: ReactNode; search: ReturnType<typeof useTerminalSearch> }) {
  /** 高度变化直接发生在分屏表面，与浏览器的宽度展开对应。 */
  const ref = useRef<HTMLElement>(null);
  useNativeViewportOverlay(ref, props.open);
  /** 打开即取得焦点，连接期间 Cmd+W 也归属终端。 */
  useEffect(() => {
    if (props.open) (ref.current?.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea') ?? ref.current)?.focus();
  }, [props.open]);
  return (
    <section
      ref={ref}
      className="project-terminal"
      data-zeus-primitive="overlay"
      aria-label={props.label}
      tabIndex={-1}
      aria-hidden={!props.open}
      inert={!props.open}
      data-open={props.open}
      data-terminal-search-open={props.search.open || undefined}
      onKeyDownCapture={props.search.onKeyDownCapture}
      style={{ height: props.open ? `${props.heightShare}%` : 0 }}
    >
      {props.children}
    </section>
  );
}

/** xterm 按日志游标增量渲染，键盘输入及尺寸变更通过同一有序队列发送。 */
function InteractiveTerminalPane(props: { client: DashboardClient; session: AiRuntimeSession; zh: boolean; bindSearch: ReturnType<typeof useTerminalSearch>['bind'] }) {
  /** 终端容器只绑定当前会话。 */
  const containerRef = useRef<HTMLDivElement>(null);
  /** 后台状态变化无需重建终端缓冲区。 */
  const runningRef = useRef(props.session.status === 'running');
  runningRef.current = props.session.status === 'running';
  /** 断线和输入故障显式展示；未知结果不自动重放输入。 */
  const [state, setState] = useState<'connecting' | 'ready' | 'disconnected' | 'input_failed'>('connecting');

  useEffect(() => {
    /** 异步导入、查询和队列都检查卸载状态。 */
    let disposed = false;
    let terminal: import('@xterm/xterm').Terminal | undefined;
    /** 由 xterm 的实际字符网格计算可见行列数。 */
    let fitAddon: import('@xterm/addon-fit').FitAddon | undefined;
    let observer: ResizeObserver | undefined;
    let disposeTheme: (() => void) | undefined;
    /** 搜索与当前显示实例一同释放，重连不留下旧缓冲区引用。 */
    let disposeSearch: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;
    let pollTimer: number | undefined;
    let refreshTimer: number | undefined;
    let loading = false;
    let offset: number | undefined;
    let ready = false;
    let inputFailed = false;
    let writes = Promise.resolve();

    function send(operation: () => Promise<unknown>): void {
      writes = writes.then(async () => {
        if (disposed || inputFailed || !runningRef.current) return;
        try {
          await operation();
        } catch {
          inputFailed = true;
          if (!disposed && terminal) {
            terminal.options.disableStdin = true;
            setState('input_failed');
          }
        }
      });
    }

    function resize(): void {
      if (!terminal || !fitAddon || !containerRef.current || !ready || !runningRef.current) return;
      // 收起动画和隐藏状态不能把零尺寸同步给后台终端。
      if (containerRef.current.closest('[inert]') || !containerRef.current.clientHeight) return;
      /** 只在字体和容器已可测量时同步，避免用初始默认值覆盖真实 PTY 尺寸。 */
      const proposed = fitAddon.proposeDimensions();
      if (!proposed) return;
      fitAddon.fit();
      send(() => props.client.resizeRuntimeSession(props.session.id, { cols: terminal!.cols, rows: terminal!.rows }));
    }

    async function refresh(): Promise<void> {
      if (disposed || loading || !terminal) return;
      loading = true;
      try {
        if (offset === undefined) {
          const head = await props.client.loadRuntimeSessionLogsPage(props.session.id, { limit: 1 });
          if (disposed) return;
          offset = Math.max(0, head.total - 2_000);
          if (offset > 0) terminal.writeln(props.zh ? '…仅回放最近的终端输出。' : '…Replaying recent terminal output only.');
        }
        const page = await props.client.loadRuntimeSessionLogsPage(props.session.id, { offset, limit: 200 });
        if (disposed) return;
        const output = page.items
          .filter((entry) => entry.stream !== 'system')
          .map((entry) => entry.text)
          .join('');
        if (output) await new Promise<void>((resolve) => terminal!.write(output, resolve));
        if (disposed) return;
        offset += page.items.length;
        const caughtUp = offset >= page.total;
        if (caughtUp && !ready) {
          ready = true;
          resize();
          if (!containerRef.current?.closest('[inert]')) terminal.focus();
        }
        // 首屏回放完成后，后续输出积压不代表连接断开，也不重复禁用输入。
        terminal.options.disableStdin = !ready || !runningRef.current || inputFailed;
        if (!inputFailed) setState(ready ? 'ready' : 'connecting');
        if (!caughtUp && page.items.length) scheduleRefresh();
      } catch {
        if (!disposed) {
          terminal.options.disableStdin = true;
          if (!inputFailed) setState('disconnected');
        }
      } finally {
        loading = false;
      }
    }

    function scheduleRefresh(): void {
      if (disposed || refreshTimer !== undefined) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        void refresh();
      }, 50);
    }

    void Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')])
      .then(([{ Terminal }, { FitAddon }]) => {
        if (disposed || !containerRef.current) return;
        terminal = new Terminal({ ...terminalDisplayOptions, disableStdin: true, screenReaderMode: true, scrollback: 5_000, rows: 24, cols: 100 });
        fitAddon = new FitAddon();
        terminal.loadAddon(fitAddon);
        disposeTheme = observeTerminalTheme(terminal, containerRef.current);
        terminal.open(containerRef.current);
        disposeSearch = props.bindSearch(terminal);
        terminal.textarea?.setAttribute('aria-label', props.zh ? '终端输入' : 'Terminal input');
        terminal.onData((input) => {
          if (!terminal!.options.disableStdin) send(() => props.client.sendRuntimeInput(props.session.id, input));
        });
        observer = new ResizeObserver(resize);
        observer.observe(containerRef.current);
        unsubscribe = props.client.subscribeEvents(
          (event) => {
            if (event.payload.sessionId === props.session.id) scheduleRefresh();
          },
          (connection) => {
            if (connection === 'connected') scheduleRefresh();
            else {
              terminal!.options.disableStdin = true;
              if (!inputFailed) setState('disconnected');
            }
          },
        );
        pollTimer = window.setInterval(() => void refresh(), 1_000);
        void refresh();
      })
      .catch(() => {
        if (!disposed) setState('disconnected');
      });
    return () => {
      disposed = true;
      observer?.disconnect();
      disposeTheme?.();
      unsubscribe?.();
      window.clearInterval(pollTimer);
      window.clearTimeout(refreshTimer);
      disposeSearch?.();
      terminal?.dispose();
    };
  }, [props.client, props.session.id, props.zh, props.bindSearch]);

  return (
    <>
      <div className="zeus-terminal-screen" ref={containerRef} />
      {state !== 'ready' || props.session.status !== 'running' ? (
        <p role="status">
          {state === 'input_failed'
            ? props.zh
              ? '输入发送失败，未自动重发。请重新连接并检查终端输出。'
              : 'Input failed and was not replayed. Reconnect and check the output.'
            : state === 'disconnected'
              ? props.zh
                ? '连接中断，正在重连；暂不可输入。'
                : 'Disconnected. Reconnecting; input is paused.'
              : state === 'connecting'
                ? props.zh
                  ? '正在连接终端…'
                  : 'Connecting…'
                : `${props.zh ? '会话已结束' : 'Session ended'}${props.session.exitCode == null ? '' : ` · ${props.zh ? '退出码' : 'Exit code'} ${props.session.exitCode}`}`}
        </p>
      ) : null}
    </>
  );
}

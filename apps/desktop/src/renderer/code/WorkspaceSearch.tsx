import { Fragment, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import {
  compareConversationSearchGroups,
  compareConversationSearchRank,
  matchConversationSearch,
  prepareConversationSearch,
  type ConversationSearchGroup,
  type ConversationSearchChoice,
  type ConversationSearchHit,
  type ProjectSourceContentMatch,
} from '@zeus/shared';
import type { DashboardClient, ProjectRecord, TaskRecord } from '../apiClient.js';
import type { TaskSummary } from '../features/tasks/taskContracts.js';
import type { NativeConversationChoice } from '../session/sessionTypes.js';
import type { ProjectConversationGroup } from '../session/ProjectConversationTree.js';
import { conversationDisplayTitle } from '../session/conversationDisplayTitle.js';
import { useConversationSearchPages } from '../features/conversations/useConversationSearchPages.js';
import { ZeusSelect } from '../ZeusSelect.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import { MotionPresence } from '../ui/MotionPresence.js';
import { Button } from '../ui/Button.js';
import { FileTypeIcon } from './FileTypeIcon.js';
import { SourceMatchPreview, WorkspaceSearchSourceContext } from './WorkspaceSearchSourceContext.js';
import { projectGitFileStatuses } from '../git/projectGitWorkbenchState.js';
import type { ProjectGitWorkbenchSnapshot } from '../features/git/gitContracts.js';
import './projectCodeSearch.css';

export type WorkspaceSearchOrigin = 'workspace' | 'conversation' | 'source';
/** 项目、任务与代码按批展开，限制首屏挂载的结果行数。 */
const resultPageSize = 100;
type Scope = 'all' | 'project' | 'task' | 'conversation' | 'source';
type Group = ConversationSearchGroup<ConversationSearchChoice>;
type Row = { kind: 'project'; project: ProjectRecord } | { kind: 'task'; task: TaskSummary } | { kind: 'conversation'; group: Group; hit?: ConversationSearchHit } | { kind: 'source'; match: ProjectSourceContentMatch };

interface WorkspaceSearchProps {
  origin: WorkspaceSearchOrigin;
  initialProjectId?: string;
  /** 源码入口只读取当前页面绑定的授权目录。 */
  sourceProject?: ProjectRecord | null;
  projects: ProjectRecord[];
  tasks: TaskRecord[];
  conversationGroups: ProjectConversationGroup[];
  loadTaskSearchPage?: DashboardClient['tasks']['loadTaskSummaries'];
  searchConversationPage?: DashboardClient['conversations']['searchConversationPage'];
  releaseConversationSearch?: DashboardClient['conversations']['releaseConversationSearch'];
  gitSnapshot?: ProjectGitWorkbenchSnapshot | null;
  open: boolean;
  language: 'zh-CN' | 'en-US';
  onClose(openedResult?: boolean): void;
  onOpenProject(project: ProjectRecord): void;
  onOpenTask(taskId: string, projectId: string): void;
  onOpenConversation(conversation: ConversationSearchChoice, turnId?: string): Promise<boolean | void> | void;
  onOpenSourceMatch(project: ProjectRecord, match: ProjectSourceContentMatch): void;
}

/** 消息级身份在渐进排序和返回结果时跟随原消息，不跟随旧行号。 */
function rowKey(row: Row) {
  switch (row.kind) {
    case 'conversation':
      return JSON.stringify([row.kind, row.group.conversation.id, row.hit?.id]);
    case 'project':
      return JSON.stringify([row.kind, row.project.id]);
    case 'task':
      return JSON.stringify([row.kind, row.task.id]);
    case 'source':
      return JSON.stringify([row.kind, row.match.relativePath, row.match.line, row.match.column]);
  }
}

/** 只高亮本条结果实际命中的词，保留原文字形。 */
function highlight(text: string, terms?: string[]) {
  if (!terms?.length) return text;
  const escaped = [...new Set(terms)].sort((a, b) => b.length - a.length).map((term) => Array.from(term, (c) => ('.^$*+?()[]{}|\\'.includes(c) ? '\\' + c : c)).join(''));
  return text.split(new RegExp('(' + escaped.join('|') + ')', 'giu')).map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part));
}

/** 按唤起页面绑定搜索源，保留结果所在的会话、消息和编辑器位置。 */
export const WorkspaceSearch = memo(
  function WorkspaceSearch(props: WorkspaceSearchProps) {
    const zh = props.language === 'zh-CN';
    const id = useId();
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const [query, setQuery] = useState('');
    const [category, setCategory] = useState<Scope>('all');
    const [projectId, setProjectId] = useState(props.initialProjectId ?? '');
    const [caseSensitive, setCaseSensitive] = useState(false);
    const [wholeWord, setWholeWord] = useState(false);
    const [revision, setRevision] = useState(0);
    const [detail, setDetail] = useState<Group | null>(null);
    const [activeKey, setActiveKey] = useState('');
    const [openError, setOpenError] = useState('');
    const [opening, setOpening] = useState(false);
    const [visibleLimit, setVisibleLimit] = useState(resultPageSize);
    const groupPosition = useRef<{ key: string; top: number; moreId?: string } | null>(null);
    const restore = useRef<{ key: string; top: number; moreId?: string } | null>(null);
    const scope = props.origin === 'workspace' ? category : props.origin;
    const includeConversations = scope === 'conversation' || scope === 'all';
    const includeTasks = scope === 'task' || scope === 'all';
    const source = props.origin === 'source' ? props.sourceProject : null;
    const normalized = query.trim().toLowerCase();
    const hasQuery = scope === 'source' ? Boolean(query) : Boolean(normalized);
    const projectIds = props.projects.filter((project) => !projectId || project.id === projectId).map((project) => project.id);
    const projectIdsKey = JSON.stringify(projectIds);
    const projectNames = useMemo(() => new Map(props.projects.map((project) => [project.id, project.name])), [props.projects]);
    const queryKey = JSON.stringify([scope, projectIdsKey, query, caseSensitive, wholeWord, source?.id, revision]);
    const prepared = useMemo(() => prepareConversationSearch(normalized), [normalized]);
    const groupSearch = useConversationSearchPages({ open: props.open && includeConversations, projectIdsKey, query: normalized, revision, release: props.releaseConversationSearch, search: props.searchConversationPage });
    const details = useConversationSearchPages({
      open: props.open && Boolean(detail),
      projectIdsKey: JSON.stringify(detail ? [detail.conversation.projectId] : []),
      query: normalized,
      conversationId: detail?.conversation.id,
      revision,
      release: props.releaseConversationSearch,
      search: props.searchConversationPage,
    });

    type OtherResults = { key: string; tasks: TaskSummary[]; code: ProjectSourceContentMatch[]; truncated: boolean; errors: string[] };
    const [other, setOther] = useState<OtherResults | null>(null);
    const current = other?.key === queryKey ? other : null;
    useEffect(() => {
      if (!props.open || !hasQuery || (!includeTasks && scope !== 'source')) return;
      const controller = new AbortController();
      const timer = window.setTimeout(async () => {
        const next: OtherResults = { key: queryKey, tasks: [], code: [], truncated: false, errors: [] };
        if (scope === 'source') {
          try {
            if (!source?.id || !window.zeus?.searchProjectSourceContent) throw new Error();
            const page = await window.zeus.searchProjectSourceContent({ projectId: source.id, query, contentOnly: true, caseSensitive, wholeWord });
            next.code = page.matches;
            next.truncated = page.truncated;
          } catch {
            next.errors.push(zh ? '代码搜索暂不可用' : 'Code search unavailable');
          }
        } else {
          const ids: string[] = JSON.parse(projectIdsKey);
          await Promise.all(
            ids.map(async (id) => {
              try {
                if (!props.loadTaskSearchPage) throw new Error();
                let cursor: string | undefined;
                do {
                  const page = await props.loadTaskSearchPage({ projectId: id, query: normalized, cursor, signal: controller.signal });
                  next.tasks.push(...page.items);
                  cursor = page.hasMore && page.nextCursor ? page.nextCursor : undefined;
                } while (cursor && !controller.signal.aborted);
              } catch {
                next.errors.push(zh ? '部分任务搜索失败' : 'Some tasks could not be searched');
              }
            }),
          );
        }
        if (!controller.signal.aborted) setOther(next);
      }, 180);
      return () => {
        controller.abort();
        window.clearTimeout(timer);
        setOther(null);
      };
    }, [props.open, props.loadTaskSearchPage, hasQuery, includeTasks, scope, queryKey, projectIdsKey, normalized, query, caseSensitive, wholeWord, source?.id, zh]);

    const groups = useMemo(() => {
      if (!includeConversations || !hasQuery) return [];
      if (props.searchConversationPage) return groupSearch.current?.groups ?? [];
      // 离线目录仅提供本地标题命中，界面同时标明全文查询不可用。
      const ids = new Set<string>(JSON.parse(projectIdsKey));
      const matches = new Map<string, Group>();
      function add(conversation: NativeConversationChoice, taskTitle: string) {
        const rank = [matchConversationSearch(conversation.title, prepared, true), matchConversationSearch(conversation.summary ?? '', prepared), matchConversationSearch(taskTitle, prepared)]
          .filter((item) => item !== null)
          .sort(compareConversationSearchRank)[0];
        if (rank) matches.set(conversation.id, { conversation, taskTitle, rank, matchedAt: conversation.activityAt ?? conversation.updatedAt, hitCount: 0, preview: [] });
      }
      for (const directory of props.conversationGroups) {
        if (!ids.has(directory.projectId)) continue;
        for (const conversation of directory.conversations ?? []) add(conversation, '');
        for (const task of directory.tasks) for (const conversation of task.conversations) add(conversation, task.taskTitle);
      }
      return [...matches.values()].sort(compareConversationSearchGroups);
    }, [includeConversations, hasQuery, props.searchConversationPage, groupSearch.current, projectIdsKey, prepared, props.conversationGroups]);

    const allRows = useMemo<Row[]>(() => {
      if (!hasQuery) return [];
      if (detail) return (details.current?.messages ?? []).map((hit) => ({ kind: 'conversation', group: detail, hit }));
      const result: Row[] = [];
      const projectMatches = (p: ProjectRecord) => !projectId || p.id === projectId;
      const hasText = (fields: Array<string | null | undefined>) => fields.some((field) => field?.toLowerCase().includes(normalized));
      if (scope === 'project' || scope === 'all') {
        for (const project of props.projects) if (projectMatches(project) && hasText([project.name, project.localPath])) result.push({ kind: 'project', project });
      }
      if (includeTasks) {
        const tasks = new Map<string, TaskSummary>();
        for (const task of props.tasks) if ((!projectId || projectId === task.projectId) && hasText([task.title, task.taskCode, task.description, task.tags?.join(' ')])) tasks.set(task.id, task);
        for (const task of current?.tasks ?? []) tasks.set(task.id, task);
        for (const task of [...tasks.values()].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))) result.push({ kind: 'task', task });
      }
      for (const group of groups) {
        if (group.preview.length) for (const hit of group.preview) result.push({ kind: 'conversation', group, hit });
        else result.push({ kind: 'conversation', group });
      }
      for (const match of current?.code ?? []) result.push({ kind: 'source', match });
      return result;
    }, [hasQuery, detail, details.current, projectId, normalized, scope, props.projects, includeTasks, props.tasks, current, groups]);
    const rows = useMemo(() => {
      const counts = { task: 0, source: 0, project: 0 };
      return allRows.filter((row) => row.kind === 'conversation' || ++counts[row.kind] <= visibleLimit);
    }, [allRows, visibleLimit]);

    const activeIndex = Math.max(
      0,
      rows.findIndex((row) => rowKey(row) === activeKey),
    );
    const activeRow = rows[activeIndex];
    const page = detail ? details : groupSearch;
    const busy = page.loading || (!detail && props.open && hasQuery && (includeTasks || scope === 'source') && !current);
    const failures = page.current?.errors.map((projectId) => (projectNames.get(projectId) ?? projectId) + (zh ? ' · 会话搜索失败' : ' · Conversation search failed')) ?? [];
    if (includeConversations && hasQuery && !props.searchConversationPage) failures.push(zh ? '会话正文搜索暂不可用' : 'Conversation history search unavailable');
    const errors = [...new Set([...(current?.errors ?? []), ...failures, ...(openError ? [openError] : [])])];
    const fileStatus = useMemo(() => source && projectGitFileStatuses(props.gitSnapshot, source.id), [props.gitSnapshot, source?.id]);
    const dates = useMemo(() => new Intl.DateTimeFormat(props.language, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }), [props.language]);
    const names: Record<Scope, string> = { all: zh ? '全部' : 'All', project: zh ? '项目' : 'Projects', task: zh ? '任务' : 'Tasks', conversation: zh ? '会话' : 'Conversations', source: zh ? '代码' : 'Code' };
    const title = detail
      ? conversationDisplayTitle(detail.conversation.title, detail.taskTitle, props.language)
      : props.origin === 'source'
        ? zh
          ? '搜索代码'
          : 'Search code'
        : props.origin === 'conversation'
          ? zh
            ? '搜索会话'
            : 'Search conversations'
          : zh
            ? '搜索'
            : 'Search';
    const resultId = (index: number) => id + '-match-' + index;
    const moreId = (group: Group) => id + '-more-' + group.conversation.id;
    const navigation = useRef(0);
    useEffect(() => {
      setOpenError('');
      setOpening(false);
      return () => {
        navigation.current++;
      };
    }, [props.open, queryKey, detail?.conversation.id]);

    useLayoutEffect(() => {
      if (props.open && detail) listRef.current?.focus({ preventScroll: true });
    }, [props.open, detail]);
    useLayoutEffect(() => {
      if (!props.open || !restore.current || !listRef.current || !rows.length) return;
      const position = restore.current;
      if (busy && position.key && !rows.some((row) => rowKey(row) === position.key)) return;
      listRef.current.scrollTop = position.top;
      if (position.moreId) (document.getElementById(position.moreId) ?? inputRef.current)?.focus({ preventScroll: true });
      restore.current = null;
    }, [props.open, rows, busy]);

    function resetList() {
      setVisibleLimit(resultPageSize);
      setActiveKey('');
      setDetail(null);
      groupPosition.current = null;
      restore.current = null;
      if (listRef.current) listRef.current.scrollTop = 0;
    }
    function showGroup(group: Group) {
      const row = activeRow?.kind === 'conversation' && activeRow.group.conversation.id === group.conversation.id ? activeRow : { kind: 'conversation' as const, group, hit: group.preview[0] };
      groupPosition.current = { key: rowKey(row), top: listRef.current?.scrollTop ?? 0, moreId: moreId(group) };
      setDetail(group);
      setActiveKey('');
      if (listRef.current) listRef.current.scrollTop = 0;
    }
    function back() {
      setDetail(null);
      setActiveKey(groupPosition.current?.key ?? '');
      restore.current = groupPosition.current;
    }
    function dismiss(opened = false) {
      restore.current = { key: activeKey, top: listRef.current?.scrollTop ?? 0 };
      props.onClose(opened);
    }
    async function openRow(row: Row) {
      if (opening) return;
      const ticket = ++navigation.current;
      const key = rowKey(row);
      setActiveKey(key);
      setOpenError('');
      try {
        if (row.kind === 'conversation') {
          setOpening(true);
          if ((await props.onOpenConversation(row.group.conversation, row.hit?.turnId ?? undefined)) === false || ticket !== navigation.current) return;
        } else if (row.kind === 'source' && source) props.onOpenSourceMatch(source, row.match);
        else if (row.kind === 'project') props.onOpenProject(row.project);
        else if (row.kind === 'task') props.onOpenTask(row.task.id, row.task.projectId);
        restore.current = { key, top: listRef.current?.scrollTop ?? 0 };
        props.onClose(true);
      } catch (error) {
        if (ticket === navigation.current) setOpenError(error instanceof Error ? error.message : zh ? '无法打开结果' : 'Unable to open result');
      } finally {
        if (ticket === navigation.current) setOpening(false);
      }
    }
    function handleKeys(event: KeyboardEvent<HTMLElement>) {
      if (event.nativeEvent.isComposing || !activeRow) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const index = (activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
        setActiveKey(rowKey(rows[index]!));
        document.getElementById(resultId(index))?.scrollIntoView({ block: 'nearest' });
      } else if (event.key === 'Enter') {
        event.preventDefault();
        void openRow(activeRow);
      }
    }

    return (
      <MotionPresence>
        {props.open ? (
          <ModalPortal role="dialog" aria-labelledby={id + '-title'} rootClassName="project-code-search-portal" onDismiss={() => dismiss()}>
            <section
              className="project-code-search-dialog zeus-solid-form-surface"
              data-scoped={props.origin !== 'workspace'}
              data-modal-surface="dialog"
              onKeyDown={(event) => {
                if (detail && event.key === 'Escape' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  back();
                }
              }}
            >
              <header className="project-code-search-heading">
                {detail && (
                  <Button unstyled type="button" className="workspace-search-action" onClick={back}>
                    {zh ? '← 全部结果' : '← All results'}
                  </Button>
                )}
                <strong id={id + '-title'}>{title}</strong>
                {!detail && props.origin !== 'source' && (
                  <ZeusSelect
                    size="compact"
                    ariaLabel={zh ? '搜索项目范围' : 'Project scope'}
                    value={projectId}
                    options={[{ value: '', label: zh ? '全部项目' : 'All projects' }, ...props.projects.map((project) => ({ value: project.id, label: project.name, searchText: project.localPath }))]}
                    onChange={(value) => {
                      resetList();
                      setProjectId(value);
                    }}
                  />
                )}
                <Button unstyled type="button" className="project-code-search-close" aria-label={zh ? '关闭搜索' : 'Close search'} onClick={() => dismiss()}>
                  <XIcon aria-hidden="true" />
                </Button>
              </header>
              <div className="project-code-search-controls" hidden={Boolean(detail)}>
                <div className="project-code-search-field">
                  <MagnifyingGlassIcon aria-hidden="true" />
                  <input
                    ref={(node) => {
                      inputRef.current = node;
                      node?.setAttribute('autofocus', '');
                    }}
                    type="text"
                    role="combobox"
                    aria-label={title}
                    aria-autocomplete="list"
                    aria-expanded={Boolean(rows.length)}
                    aria-controls={id + '-results'}
                    aria-activedescendant={activeRow ? resultId(activeIndex) : undefined}
                    maxLength={scope === 'source' ? 512 : 256}
                    spellCheck={false}
                    placeholder={
                      scope === 'source'
                        ? zh
                          ? '搜索代码正文…'
                          : 'Search code…'
                        : scope === 'conversation'
                          ? zh
                            ? '搜索会话标题、摘要或消息…'
                            : 'Search titles, summaries or messages…'
                          : zh
                            ? '搜索项目、任务或会话…'
                            : 'Search projects, tasks or conversations…'
                    }
                    value={query}
                    onChange={(event) => {
                      resetList();
                      setQuery(event.target.value);
                    }}
                    onKeyDown={handleKeys}
                  />
                  {query && (
                    <Button
                      unstyled
                      type="button"
                      aria-label={zh ? '清空搜索' : 'Clear search'}
                      onClick={() => {
                        resetList();
                        setQuery('');
                        inputRef.current?.focus();
                      }}
                    >
                      <XIcon aria-hidden="true" />
                    </Button>
                  )}
                </div>
                {props.origin === 'workspace' && (
                  <div className="workspace-search-filters">
                    <div className="workspace-search-scopes" role="group" aria-label={zh ? '搜索内容类型' : 'Content type'}>
                      {(['all', 'project', 'task', 'conversation'] as const).map((value) => (
                        <Button
                          unstyled
                          key={value}
                          type="button"
                          aria-pressed={scope === value}
                          onClick={() => {
                            resetList();
                            setCategory(value);
                          }}
                        >
                          {names[value]}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
                {scope === 'source' && (
                  <div className="project-code-search-options">
                    <label>
                      <input
                        type="checkbox"
                        checked={caseSensitive}
                        onChange={(event) => {
                          resetList();
                          setCaseSensitive(event.target.checked);
                        }}
                      />
                      {zh ? '区分大小写' : 'Match case'}
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={wholeWord}
                        onChange={(event) => {
                          resetList();
                          setWholeWord(event.target.checked);
                        }}
                      />
                      {zh ? '整词匹配' : 'Whole words'}
                    </label>
                    <span className="workspace-search-source-name" title={source?.localPath}>
                      {source?.name}
                    </span>
                  </div>
                )}
              </div>
              {detail && <div className="project-code-search-status">“{query}”</div>}
              {(busy || (!rows.length && !errors.length && !current?.truncated)) && (
                <div className="project-code-search-status" role="status">
                  {busy
                    ? includeConversations
                      ? zh
                        ? '正在搜索历史消息…'
                        : 'Searching message history…'
                      : zh
                        ? '正在搜索…'
                        : 'Searching…'
                    : hasQuery
                      ? zh
                        ? '没有找到匹配内容。'
                        : 'No matches found.'
                      : zh
                        ? '输入关键词开始搜索'
                        : 'Enter a search term'}
                </div>
              )}
              {errors.length > 0 && (
                <div className="project-code-search-error" role="alert">
                  {errors.join(' · ')}{' '}
                  <Button unstyled type="button" className="workspace-search-action" onClick={() => setRevision((value) => value + 1)}>
                    {zh ? '重试' : 'Retry'}
                  </Button>
                </div>
              )}
              <div
                ref={listRef}
                id={id + '-results'}
                className="project-code-search-results"
                role="listbox"
                aria-label={zh ? '搜索结果' : 'Search results'}
                aria-busy={busy}
                tabIndex={detail ? 0 : -1}
                aria-activedescendant={activeRow ? resultId(activeIndex) : undefined}
                onKeyDown={(event) => {
                  if (event.target === event.currentTarget || (event.target as HTMLElement).closest('[role=option]')) handleKeys(event);
                }}
              >
                {rows.map((row, index) => {
                  const previous = rows[index - 1];
                  const group = row.kind === 'conversation' ? row.group : null;
                  const conversationTitle = group && conversationDisplayTitle(group.conversation.title, group.taskTitle, props.language);
                  const firstInGroup = group && !detail && row.kind === 'conversation' && row.hit && (previous?.kind !== 'conversation' || previous.group.conversation.id !== group.conversation.id);
                  const firstInFile = row.kind === 'source' && (previous?.kind !== 'source' || previous.match.relativePath !== row.match.relativePath);
                  const hit = row.kind === 'conversation' ? row.hit : undefined;
                  const text = row.kind === 'project' ? row.project.name : row.kind === 'task' ? row.task.title : (hit?.snippet ?? conversationTitle ?? '');
                  const description =
                    row.kind === 'project'
                      ? row.project.localPath
                      : row.kind === 'task'
                        ? [projectNames.get(row.task.projectId), row.task.taskCode, row.task.contentPreview]
                        : hit
                          ? [
                              hit.role === 'user' ? (zh ? '你' : 'You') : zh ? '助手' : 'Assistant',
                              Number.isFinite(Date.parse(hit.createdAt)) && dates.format(new Date(hit.createdAt)),
                              !hit.turnId && (zh ? '仅可打开会话' : 'Opens conversation'),
                            ]
                          : group
                            ? [!projectId && projectNames.get(group.conversation.projectId), group.taskTitle, group.conversation.summary]
                            : [];
                  return (
                    <Fragment key={rowKey(row)}>
                      {scope === 'all' && !detail && previous?.kind !== row.kind && (
                        <div className="workspace-search-group" role="presentation">
                          {names[row.kind]}
                        </div>
                      )}
                      {firstInGroup && group && (
                        <div className="project-code-search-file workspace-search-group-heading">
                          <Button unstyled type="button" className="workspace-search-group-title" onClick={() => void openRow({ kind: 'conversation', group })}>
                            {highlight(conversationTitle ?? '', matchConversationSearch(conversationTitle ?? '', prepared, true)?.terms)}
                          </Button>
                          {!projectId && <small>{projectNames.get(group.conversation.projectId)}</small>}
                          {group.hitCount > 2 && (
                            <Button unstyled type="button" className="workspace-search-action" id={moreId(group)} onClick={() => showGroup(group)}>
                              {busy || failures.length ? (zh ? '查看全部 ›' : 'View all ›') : zh ? '查看全部 ' + group.hitCount + ' 条 ›' : 'View all ' + group.hitCount + ' ›'}
                            </Button>
                          )}
                        </div>
                      )}
                      {firstInFile && row.kind === 'source' && (
                        <div className="project-code-search-file">
                          <FileTypeIcon path={row.match.relativePath} />
                          <span data-file-status={fileStatus?.[row.match.relativePath]} data-file-root={source?.localPath} data-file-path={row.match.relativePath} title={row.match.relativePath}>
                            {row.match.relativePath}
                          </span>
                        </div>
                      )}
                      <Button
                        unstyled
                        type="button"
                        role="option"
                        aria-selected={index === activeIndex}
                        id={resultId(index)}
                        tabIndex={-1}
                        className={'project-code-search-match' + (row.kind === 'source' ? '' : ' workspace-search-item')}
                        onFocus={() => setActiveKey(rowKey(row))}
                        onPointerMove={(event) => {
                          if (event.pointerType === 'mouse' && index !== activeIndex) setActiveKey(rowKey(row));
                        }}
                        onClick={() => void openRow(row)}
                      >
                        {row.kind === 'source' ? (
                          <>
                            <span className="project-code-search-line">
                              {row.match.line}:{row.match.column}
                            </span>
                            <code>
                              <SourceMatchPreview match={row.match} />
                            </code>
                          </>
                        ) : (
                          <>
                            <strong>{highlight(text, hit?.terms ?? matchConversationSearch(text, prepared, true)?.terms)}</strong>
                            <small>{Array.isArray(description) ? description.filter(Boolean).join(' · ') : description}</small>
                          </>
                        )}
                      </Button>
                    </Fragment>
                  );
                })}
              </div>
              {scope === 'source' && source && activeRow?.kind === 'source' && <WorkspaceSearchSourceContext projectId={source.id} match={activeRow.match} zh={zh} />}
              <footer className="project-code-search-footer">
                {rows.length < allRows.length && (
                  <Button unstyled type="button" className="workspace-search-action" onClick={() => setVisibleLimit((value) => value + resultPageSize)}>
                    {zh ? '显示更多结果' : 'Show more results'}
                  </Button>
                )}
                {page.current?.nextCursor && !busy && (
                  <Button unstyled type="button" className="workspace-search-action" onClick={page.more}>
                    {detail ? (zh ? '更多匹配消息' : 'More messages') : zh ? '更多会话' : 'More conversations'}
                  </Button>
                )}
                {!busy && rows.length > 0 && !errors.length && (
                  <span>
                    {detail
                      ? zh
                        ? '已显示 ' + rows.length + ' 条消息'
                        : rows.length + ' messages shown'
                      : scope === 'conversation'
                        ? zh
                          ? '已显示 ' + groups.length + ' 个会话'
                          : groups.length + ' conversations shown'
                        : zh
                          ? '已显示 ' + rows.length + ' 条结果'
                          : rows.length + ' results shown'}
                  </span>
                )}
                {current?.truncated && <p role="status">{zh ? '代码搜索未完成，部分文件未读或已达搜索上限。' : 'Code search is incomplete. Some files could not be read or a search limit was reached.'}</p>}
                {scope === 'source' && <span>{zh ? '仅已保存的 UTF-8 文件' : 'Saved UTF-8 files only'}</span>}
                <span>{zh ? '↑ ↓ 选择 · Enter 打开 · Esc ' + (detail ? '返回' : '关闭') : '↑ ↓ Select · Enter Open · Esc ' + (detail ? 'Back' : 'Close')}</span>
              </footer>
            </section>
          </ModalPortal>
        ) : null}
      </MotionPresence>
    );
  },
  (previous, next) => !previous.open && !next.open,
);

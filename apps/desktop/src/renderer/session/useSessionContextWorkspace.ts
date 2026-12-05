import type { SideQuestionState } from './SideQuestionWorkspace.js';
import { ProjectToolContext } from '../features/workspace/projectToolContext.js';
import { useCallback, useContext, useRef, useSyncExternalStore, type SetStateAction } from 'react';
import type { ConversationFileLocation, FilePreviewRequest } from '@zeus/shared';
import type { NativeConversationChoice, NativeSessionItemBuffer, NativeSessionState } from './sessionTypes.js';
import type { SourceWorkspacePreview, SourceWorkspaceState, SourceWorkspaceViewMode } from './SourceWorkspace.js';

/** 会话右侧工作区保存当前内容和随页面恢复的展示状态。 */
export type SessionContextWorkspace =
  | { kind: 'none' }
  | { kind: 'question' }
  | { kind: 'browser' }
  /** 从轮次直接打开时带上本次请求的子线程身份。 */
  | { kind: 'subagents'; threadRequest?: { threadId: string } }
  | { kind: 'plan'; item: NativeSessionItemBuffer }
  | { kind: 'file'; request: FilePreviewRequest; location?: ConversationFileLocation; commentPath?: string }
  | { kind: 'source'; preview: SourceWorkspacePreview; viewMode: SourceWorkspaceViewMode }
  | { kind: 'turn_diff'; turnId: string; filesOpen: boolean };

/** 保存右侧工作区和环境卡片的会话展示状态。 */
interface SessionContextState {
  /** 当前打开的工作区及其已授权资源。 */
  workspace: SessionContextWorkspace;
  /** 右侧工作区是否占满会话工作区。 */
  fullWidth: boolean;
  /** 有常驻空间时，是否仍收起环境卡片。 */
  environmentCollapsed: boolean;
  /** 独立于右侧工作区的图片预览入口。 */
  imagePreviewRequest: FilePreviewRequest | null;
  /** 源码标签与当前阅读模式。 */
  sourceState: SourceWorkspaceState | null;
  /** 右侧会话及未发送评论跨面板关闭和会话切换保留。 */
  questionState: SideQuestionState | null;
}

/** 未打开内容的会话共用稳定空快照。 */
const emptyState: SessionContextState = {
  workspace: { kind: 'none' },
  fullWidth: false,
  environmentCollapsed: false,
  imagePreviewRequest: null,
  sourceState: null,
  questionState: null,
};
/** 冷切已知已打开内置浏览器的会话共用稳定首帧快照，避免首帧满屏再跳分栏。 */
const restoredBrowserState: SessionContextState = {
  ...emptyState,
  workspace: { kind: 'browser' },
};
/** 与终端可见性一致，状态跨组件卸载保留到当前窗口结束。 */
const workspaces = new Map<string, SessionContextState>();
/** 只有正在展示的工作区订阅变化。 */
const listeners = new Set<() => void>();
/** 按主会话持久保存右侧边栏会话上次切出时的开闭状态。 */
const sideQuestionOpenStorageKey = 'zeus.session-side-question.open';
/** 仅保留最近访问的 200 条主会话开闭记录，避免本地存储无限增长。 */
const sideQuestionOpenLimit = 200;
/** 仅在展开中的侧栏会话集合变化时替换快照，供左侧列表订阅且不引起无关重渲染。 */
let openSideQuestionWorkspaceKeysSnapshot: ReadonlySet<string> = new Set();

function sideQuestionPreferenceKey(projectId: string, conversationId: string): string {
  return JSON.stringify([projectId, conversationId]);
}

function readSideQuestionOpenMap(): Record<string, boolean> {
  try {
    const raw = globalThis.localStorage?.getItem(sideQuestionOpenStorageKey);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
  } catch {
    return {};
  }
}

/** 读取该主会话上次切出时侧边栏会话的开闭偏好，无记录返回 undefined。 */
export function readSideQuestionOpenPreference(projectId: string, conversationId: string): boolean | undefined {
  return readSideQuestionOpenMap()[sideQuestionPreferenceKey(projectId, conversationId)];
}

/** 写入该主会话侧边栏会话的最新开闭状态，供跨会话切换与重启恢复。 */
export function writeSideQuestionOpenPreference(projectId: string, conversationId: string, open: boolean): void {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    const key = sideQuestionPreferenceKey(projectId, conversationId);
    const map = readSideQuestionOpenMap();
    delete map[key];
    map[key] = open;
    const keys = Object.keys(map);
    if (keys.length > sideQuestionOpenLimit) {
      for (const stale of keys.slice(0, keys.length - sideQuestionOpenLimit)) delete map[stale];
    }
    storage.setItem(sideQuestionOpenStorageKey, JSON.stringify(map));
  } catch {
    // 本地存储不可用时仍保留当前窗口内的开闭状态。
  }
}

function notifyWorkspaceListeners(): void {
  let changed = false;
  const next = new Set<string>();
  for (const [key, entry] of workspaces) {
    if (entry.workspace.kind === 'question') next.add(key);
  }
  if (next.size !== openSideQuestionWorkspaceKeysSnapshot.size) changed = true;
  else {
    for (const key of next) {
      if (!openSideQuestionWorkspaceKeysSnapshot.has(key)) {
        changed = true;
        break;
      }
    }
  }
  if (changed) openSideQuestionWorkspaceKeysSnapshot = next;
  for (const listener of listeners) listener();
}

/** 订阅当前窗口中已展开侧边栏会话的主会话集合（键为 JSON([projectId, navigationId])）。 */
export function useOpenSideQuestionWorkspaceKeys(): ReadonlySet<string> {
  return useSyncExternalStore(
    subscribe,
    () => openSideQuestionWorkspaceKeysSnapshot,
    () => openSideQuestionWorkspaceKeysSnapshot,
  );
}

/** 首发受理后，把草稿的浏览器分栏交给新会话。 */
export function restoreBrowserWorkspace(conversation: NativeConversationChoice, fullWidth: boolean): void {
  const key = JSON.stringify([conversation.projectId, conversation.navigationId ?? conversation.id]);
  const current = workspaces.get(key) ?? emptyState;
  if (current.workspace.kind !== 'none') return;
  workspaces.set(key, { ...current, workspace: { kind: 'browser' }, fullWidth });
  notifyWorkspaceListeners();
}

/** 打开空侧栏只建立本地草稿，首次发送才创建产品会话。 */
export function createSideQuestionState(): SideQuestionState {
  return { id: crypto.randomUUID(), draft: '', annotations: [], attachments: [], conversation: null };
}

/** 返回主会话时按上次切出状态恢复侧栏；明确直达子会话（通知/搜索）时强制展开右栏。 */
export function restoreSideQuestionWorkspace(
  source: NativeConversationChoice,
  conversation: NativeConversationChoice,
  selectConversation = false,
  fallbackWorkspace?: SessionContextWorkspace,
): void {
  if (conversation.sourceConversationId !== source.id || conversation.projectId !== source.projectId || conversation.taskId !== source.taskId || source.archived || conversation.archived) return;
  /** 创建期的导航身份继续承载原主会话的分栏和草稿。 */
  const key = JSON.stringify([source.projectId, source.navigationId ?? source.id]);
  const current = workspaces.get(key) ?? (fallbackWorkspace ? { ...emptyState, workspace: fallbackWorkspace } : emptyState);
  if (selectConversation) {
    writeSideQuestionOpenPreference(source.projectId, source.id, true);
    workspaces.set(key, {
      ...current,
      workspace: { kind: 'question' },
      fullWidth: false,
      questionState: { ...(current.questionState ?? createSideQuestionState()), conversation },
    });
    notifyWorkspaceListeners();
    return;
  }
  /** 本窗口已有本地状态优先，目录刷新不覆盖用户当前的开闭选择。 */
  if (current.questionState) return;
  const shouldOpen = readSideQuestionOpenPreference(source.projectId, source.id) === true;
  const openQuestion = shouldOpen && current.workspace.kind === 'none';
  workspaces.set(key, {
    ...current,
    workspace: openQuestion ? { kind: 'question' } : current.workspace,
    fullWidth: openQuestion ? false : current.fullWidth,
    questionState: { ...createSideQuestionState(), conversation },
  });
  notifyWorkspaceListeners();
}

/** 归档回执同步到所有主会话保存的侧栏引用，未挂载的侧栏也不能继续复用旧会话。 */
export function markSideQuestionConversationArchived(conversationId: string): void {
  /** 仅在有引用变化时通知页面，重复回执不触发重绘。 */
  let changed = false;
  for (const [key, current] of workspaces) {
    /** 同一窗口内的会话身份唯一，项目切换不影响归档定位。 */
    const question = current.questionState;
    if (question?.conversation?.id !== conversationId || question.conversation.archived) continue;
    workspaces.set(key, { ...current, questionState: { ...question, conversation: { ...question.conversation, archived: true } } });
    changed = true;
  }
  if (changed) notifyWorkspaceListeners();
}

/** 已确认归档后转入独立首发草稿，迟到的旧会话通知不能替换新的侧栏。 */
export function replaceArchivedSideQuestion(current: SideQuestionState | null, conversationId: string, state: Pick<NativeSessionState, 'draft' | 'attachments' | 'contextDraft'>): SideQuestionState | null {
  if (current?.conversation?.id !== conversationId) return current;
  return {
    ...current,
    id: crypto.randomUUID(),
    conversation: null,
    attempt: undefined,
    draft: state.draft || current.draft,
    attachments: [...new Map([...state.attachments, ...current.attachments].map((attachment) => [attachment.localPath ?? attachment.uploadRef, attachment])).values()],
    annotations: [...new Map([...state.contextDraft.responseAnnotations, ...current.annotations].map((annotation) => [annotation.id, annotation])).values()],
    codeComments: [...new Map([...state.contextDraft.codeComments, ...(current.codeComments ?? [])].map((comment) => [comment.id, comment])).values()],
  };
}

/** 离开会话只取消订阅，不关闭已打开内容。 */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 按项目和稳定会话身份恢复工作区，手动关闭后释放对应资源引用。 */
export function useSessionContextWorkspace(projectId: string | undefined, conversationId: string | undefined, initialBrowserOpen = false, persistedConversationId = conversationId) {
  /** 用户主动打开会话内容时，让出项目工具占用的右侧区域。 */
  const { revealSessionContext } = useContext(ProjectToolContext);
  /** 临时会话接管为真实会话时沿用同一导航身份。 */
  const key = projectId && conversationId ? JSON.stringify([projectId, conversationId]) : null;
  /** 仅在当前会话首次挂载且尚未写入外部存储时应用冷恢复默认值，关闭后立即回落到空态避免无法关闭。 */
  const defaultStateRef = useRef<{ key: string | null; state: SessionContextState }>({ key: null, state: emptyState });
  if (defaultStateRef.current.key !== key) {
    defaultStateRef.current = { key, state: initialBrowserOpen ? restoredBrowserState : emptyState };
  }
  /** 同一状态始终返回同一快照，避免订阅产生重复渲染。 */
  const getSnapshot = useCallback(() => (key === null ? emptyState : (workspaces.get(key) ?? (defaultStateRef.current.key === key ? defaultStateRef.current.state : emptyState))), [key]);
  /** 会话切换在首次渲染时就读取目标状态，避免显示前一个会话的内容。 */
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  /** 更新只作用于回调所属会话，迟到结果不会写入新会话。 */
  const setState = useCallback(
    (update: (current: SessionContextState) => SessionContextState): void => {
      if (key === null) return;
      /** 更新基于最新状态，保留同一轮中的其他界面操作。 */
      const current = workspaces.get(key) ?? (defaultStateRef.current.key === key ? defaultStateRef.current.state : emptyState);
      /** 状态不变时无需通知订阅方。 */
      const next = update(current);
      if (next === current) return;
      defaultStateRef.current = { key, state: emptyState };
      if (next.workspace.kind === 'none' && !next.environmentCollapsed && !next.imagePreviewRequest && !next.questionState) workspaces.delete(key);
      else workspaces.set(key, next);
      notifyWorkspaceListeners();
    },
    [key],
  );
  /** 关闭工作区同时释放源码标签；切换到浏览器等工作区仍保留文件标签。 */
  const setContextWorkspace = useCallback(
    (update: SetStateAction<SessionContextWorkspace>): void => {
      if (typeof update !== 'function' && update.kind !== 'none') revealSessionContext();
      setState((current) => {
        /** 函数更新接收本会话最新的工作区。 */
        const workspace = typeof update === 'function' ? update(current.workspace) : update;
        if (projectId && persistedConversationId && (workspace.kind === 'question' || current.workspace.kind === 'question')) {
          writeSideQuestionOpenPreference(projectId, persistedConversationId, workspace.kind === 'question');
        }
        return { ...current, workspace, sourceState: workspace.kind === 'none' ? null : current.sourceState };
      });
    },
    [persistedConversationId, projectId, setState, revealSessionContext],
  );
  /** 全宽选择跟随会话，不被导航重置。 */
  const setContextFullWidth = useCallback(
    (update: SetStateAction<boolean>) =>
      setState((current) => {
        const fullWidth = typeof update === 'function' ? update(current.fullWidth) : update;
        return fullWidth === current.fullWidth ? current : { ...current, fullWidth };
      }),
    [setState],
  );
  /** 常驻卡片的手动收起选择随会话恢复。 */
  const setEnvironmentCollapsed = useCallback((environmentCollapsed: boolean) => setState((current) => ({ ...current, environmentCollapsed })), [setState]);
  /** 图片关闭只改变图片预览，不改变右侧内容。 */
  const setImagePreviewRequest = useCallback((request: FilePreviewRequest | null) => setState((current) => ({ ...current, imagePreviewRequest: request })), [setState]);
  /** 源码组件卸载后保留已打开标签及选择。 */
  const setSourceWorkspaceState = useCallback(
    (update: SetStateAction<SourceWorkspaceState | null>) =>
      setState((current) => {
        /** 恢复已有标签时保持快照不变，避免无效通知。 */
        const sourceState = typeof update === 'function' ? update(current.sourceState) : update;
        return sourceState === current.sourceState ? current : { ...current, sourceState };
      }),
    [setState],
  );
  /** 评论草稿和已创建会话只更新所属主会话。 */
  const setSideQuestionState = useCallback((update: SetStateAction<SideQuestionState | null>) => setState((current) => ({ ...current, questionState: typeof update === 'function' ? update(current.questionState) : update })), [setState]);
  return {
    sideQuestionState: state.questionState,
    setSideQuestionState,
    contextWorkspace: state.workspace,
    setContextWorkspace,
    contextFullWidth: state.fullWidth,
    setContextFullWidth,
    environmentCollapsed: state.environmentCollapsed,
    setEnvironmentCollapsed,
    imagePreviewRequest: state.imagePreviewRequest,
    setImagePreviewRequest,
    sourceWorkspaceState: state.sourceState,
    setSourceWorkspaceState,
  };
}

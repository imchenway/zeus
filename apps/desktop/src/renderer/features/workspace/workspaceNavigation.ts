import type { ConversationHistoryItem, DashboardClient, ProjectRecord, TaskRecord, WorkspaceSnapshot } from '../../apiClient.js';
import { readWindowConversationDraft } from '../../session/newConversationDraftStorage.js';
import type { NativeConversationChoice } from '../../session/sessionTypes.js';
import { isLikelyLocalServerConnectionError, ZeusApiError } from '../../transport/localApiTransport.js';
import type { MainNavTarget, ProjectWorkspaceSection } from './workspaceSupport.js';

/** 当前窗口已经显示的工作面，供工作台文档重载时恢复。 */
export type WorkspaceNavigation = {
  target: MainNavTarget;
  settingsReturnTarget: Exclude<MainNavTarget, 'settings'>;
  section: ProjectWorkspaceSection;
  projectId?: string;
  conversationId?: string;
  /** 可编辑首发只保存入口身份，正文由当前窗口草稿保存。 */
  draft?: { taskId?: string };
};

/** 恢复实际会话时使用同一份项目、任务和历史正文归属。 */
export type RestoredWorkspaceSelection = {
  project: ProjectRecord;
  task?: TaskRecord;
  conversation?: NativeConversationChoice;
  legacyConversation?: { sourceId: string; detail: ConversationHistoryItem };
};

/** 只允许已注册的工作面作为重载和设置返回目标。 */
const workspaceTargets = new Set<MainNavTarget>(['projects', 'conversations', 'automations', 'skills', 'digital-employees', 'digital-teams']);

/** 同一地址既可用于首次打开，也可用于已有窗口的历史导航。 */
export function workspaceSectionFromHash(hash: string): ProjectWorkspaceSection | undefined {
  if (hash === '#project-sessions' || hash === '#conversations') return 'sessions';
  if (hash === '#project-tasks' || hash === '#tasks') return 'tasks';
  if (hash === '#project-code' || hash === '#project-code-source') return 'code';
  return undefined;
}

/** 地址片段改变时不套用另一条历史记录的选择。 */
export function readWorkspaceNavigation(): WorkspaceNavigation | undefined {
  const saved = window.history.state?.zeusWorkspace as (WorkspaceNavigation & { hash?: string }) | undefined;
  if (!saved || saved.hash !== window.location.hash || (saved.target !== 'settings' && !workspaceTargets.has(saved.target)) || !workspaceTargets.has(saved.settingsReturnTarget)) return undefined;
  if (saved.section !== 'tasks' && saved.section !== 'code' && saved.section !== 'sessions') return undefined;
  /** 项目没有打开会话时，默认输入框也可能已有编辑内容。 */
  const target = saved.target === 'settings' ? saved.settingsReturnTarget : saved.target;
  if (!saved.conversationId && !saved.draft && saved.projectId && saved.section === 'sessions' && (target === 'projects' || target === 'conversations') && readWindowConversationDraft('project', saved.projectId)) {
    return { ...saved, draft: {} };
  }
  return saved;
}

/** 把真实工作面与当前历史记录一起保存，多个桌面窗口各自恢复。 */
export function writeWorkspaceNavigation(navigation: WorkspaceNavigation, hash: string): void {
  window.history.replaceState({ ...window.history.state, zeusWorkspace: { ...navigation, hash } }, '', hash);
}

/** 只自动重读已知连接故障及明确临时 HTTP 错误，普通 TypeError 也可能是程序错误。 */
export function shouldRetryWorkspaceSelection(error: unknown): boolean {
  if (error instanceof ZeusApiError) return !error.recoveryRequired && ([408, 429, 502, 503, 504].includes(error.status) || isLikelyLocalServerConnectionError(error));
  if (error instanceof TypeError) return /failed to fetch|fetch failed|networkerror|connection refused|connection reset/iu.test(error.message);
  return isLikelyLocalServerConnectionError(error);
}

/** 只有接口确认不存在时才停止恢复，连接错误交给当前页面重试。 */
async function loadIfPresent<T>(load: () => Promise<T>): Promise<T | undefined> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof ZeusApiError && (error.status === 404 || error.status === 410)) return undefined;
    throw error;
  }
}

/** 恢复链接只打开现有项目及其会话，历史正文和任务必须按原身份读取。 */
export async function loadWorkspaceSelection(client: DashboardClient, navigation: WorkspaceNavigation, home: WorkspaceSnapshot | Promise<WorkspaceSnapshot>): Promise<RestoredWorkspaceSelection | undefined> {
  const { projectId, conversationId, draft } = navigation;
  if (!projectId) return undefined;
  const [snapshot, choice] = await Promise.all([home, conversationId ? loadIfPresent(() => client.loadNativeConversationChoice(projectId, conversationId)) : undefined]);
  const project = snapshot.projects.find((item) => item.id === projectId) ?? (await loadIfPresent(() => client.projects.loadProject(projectId)));
  if (!project || project.id !== projectId) return undefined;
  if (!choice || choice.id !== conversationId || choice.projectId !== projectId || choice.listingScope === 'subagent_internal' || choice.listingScope === 'expert_internal') {
    const taskId = draft?.taskId;
    const task = taskId ? (snapshot.tasks.find((item) => item.id === taskId) ?? (await loadIfPresent(() => client.tasks.loadTask(taskId)))) : undefined;
    return { project, ...(task && task.id === taskId && task.projectId === project.id ? { task } : {}) };
  }
  /** 补读超过首页分页范围的任务；旧会话需要其旧版来源正文。 */
  const taskId = choice.taskId;
  const sourceId = choice.transportKind !== 'codex_native' ? (choice.legacySourceConversationId ?? choice.id) : undefined;
  const [task, detail] = await Promise.all([
    taskId ? (snapshot.tasks.find((item) => item.id === taskId) ?? loadIfPresent(() => client.tasks.loadTask(taskId))) : undefined,
    sourceId ? loadIfPresent(() => client.loadLegacyConversation(projectId, sourceId)) : undefined,
  ]);
  if ((taskId && (task?.id !== taskId || task.projectId !== projectId)) || (sourceId && !detail)) return { project };
  return { project, task, conversation: choice, legacyConversation: sourceId && detail ? { sourceId, detail } : undefined };
}

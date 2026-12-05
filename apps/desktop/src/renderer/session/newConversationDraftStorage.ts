import type { NewConversationDraft } from './SessionWorkspace.js';

/** 沿用项目与任务草稿槽位，窗口关闭后由 sessionStorage 释放。 */
function draftStorageKey(scope: string): string {
  return `zeus.new-conversation-draft:${scope}`;
}

/** 当前窗口重载只恢复原项目中的可编辑内容。 */
export function readWindowConversationDraft(scope: string, projectId: string): NewConversationDraft | undefined {
  try {
    const raw = window.sessionStorage.getItem(draftStorageKey(scope));
    if (!raw) return undefined;
    const saved = JSON.parse(raw) as { projectId?: string; draft?: NewConversationDraft } | null;
    const draft = saved?.draft;
    if (saved?.projectId !== projectId || !draft || draft.submitted || typeof draft.content !== 'string' || !Array.isArray(draft.attachments) || !Array.isArray(draft.tokenDraft?.current)) return undefined;
    return draft;
  } catch {
    // 存储不可用时继续使用工作区的内存草稿。
    return undefined;
  }
}

/** 已保存草稿必须先从编辑槽清除，再交给首发命令。 */
export function clearWindowConversationDraft(scope: string, projectId: string): void {
  if (readWindowConversationDraft(scope, projectId)) window.sessionStorage.removeItem(draftStorageKey(scope));
}

/** 附件只保存现有路径或上传引用，不读取文件内容。 */
export function writeWindowConversationDraft(scope: string, projectId: string, draft?: NewConversationDraft): void {
  try {
    if (!draft || draft.submitted || (!draft.content && !draft.attachments.length && !draft.browserOpen && !draft.browserDraft?.submission && !draft.goalInputOpen)) {
      clearWindowConversationDraft(scope, projectId);
      return;
    }
    const attachments = draft.attachments.map(({ restorableText: _restorableText, ...attachment }) => attachment);
    window.sessionStorage.setItem(draftStorageKey(scope), JSON.stringify({ projectId, draft: { ...draft, attachments } }));
  } catch {
    // 窗口存储故障不阻止当前编辑，也不影响首发回执。
  }
}

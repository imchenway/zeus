import { createContext } from 'react';
import type { ConversationCodeComment, ConversationCodeCommentPosition, ConversationContextDraft, ConversationResponseAnnotation } from '@zeus/shared';
import type { NativeConversationChoice } from './sessionTypes.js';

/** 文件阅览沿所属会话交付选区；没有可用侧栏的窗口不提供该动作。 */
export const FileSelectionQuestionContext = createContext<((position: ConversationCodeCommentPosition, sendImmediately: boolean) => void) | null>(null);

/** 解释队列保留引用的真实来源，不把文件选区伪装为会话回答。 */
export type SideQuestionReference = ConversationResponseAnnotation | ConversationCodeComment;

/** 首发和后续解释共用同一上下文转换，保留文件位置与回答来源身份。 */
export function sideQuestionReferenceContext(reference: SideQuestionReference): ConversationContextDraft {
  return 'anchor' in reference ? { responseAnnotations: [reference], codeComments: [] } : { responseAnnotations: [], codeComments: [reference] };
}

/** 内部子智能体和专家会话不作为侧栏主会话来源。 */
export function isInternalConversationChoice(conversation: Pick<NativeConversationChoice, 'listingScope'>): boolean {
  return conversation.listingScope === 'subagent_internal' || conversation.listingScope === 'expert_internal';
}

/** 识别父会话仍活跃的侧边栏会话，供主会话列表去重与状态合并共用。 */
export function indexActiveSideConversations(conversations: readonly NativeConversationChoice[]): {
  attachedIds: ReadonlySet<string>;
  byParentId: ReadonlyMap<string, NativeConversationChoice[]>;
} {
  const parents = new Map<string, Pick<NativeConversationChoice, 'projectId' | 'taskId'>>();
  for (const conversation of conversations) {
    if (conversation.archived || isInternalConversationChoice(conversation)) continue;
    parents.set(conversation.id, { projectId: conversation.projectId, taskId: conversation.taskId });
  }
  const attachedIds = new Set<string>();
  const byParentId = new Map<string, NativeConversationChoice[]>();
  for (const conversation of conversations) {
    if (conversation.archived || !conversation.sourceConversationId || conversation.sourceConversationId === conversation.id) continue;
    const parent = parents.get(conversation.sourceConversationId);
    if (!parent || parent.projectId !== conversation.projectId || parent.taskId !== conversation.taskId) continue;
    attachedIds.add(conversation.id);
    const list = byParentId.get(conversation.sourceConversationId);
    if (list) list.push(conversation);
    else byParentId.set(conversation.sourceConversationId, [conversation]);
  }
  return { attachedIds, byParentId };
}

/** 过滤父会话未归档的侧边栏会话；父会话已归档的子会话保留独立可见。 */
export function filterOutAttachedSideConversations(conversations: readonly NativeConversationChoice[]): NativeConversationChoice[] {
  const { attachedIds } = indexActiveSideConversations(conversations);
  return attachedIds.size === 0 ? [...conversations] : conversations.filter((conversation) => !attachedIds.has(conversation.id));
}

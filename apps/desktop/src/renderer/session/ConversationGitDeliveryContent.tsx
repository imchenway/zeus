import type { DashboardClient, ProjectRecord } from '../apiClient.js';
import type { NativeConversationChoice } from './sessionTypes.js';
import { RepositoryGitDeliveryContent } from '../git/RepositoryGitDeliveryContent.js';

/** 会话交付沿用绑定客户端和真实会话身份，与项目 Git 共享完整交付内容。 */
export function ConversationGitDeliveryContent(props: {
  client: DashboardClient;
  project: ProjectRecord;
  conversation: NativeConversationChoice;
  language: 'zh-CN' | 'en-US';
  active?: boolean;
  revealSequence?: number;
  onClose: () => void;
}) {
  return (
    <RepositoryGitDeliveryContent
      client={props.client}
      project={props.project}
      language={props.language}
      active={props.active}
      revealSequence={props.revealSequence}
      conversation={{ id: props.conversation.id, title: props.conversation.title, taskId: props.conversation.taskId, client: props.client }}
      conversationWorkspaceMode={props.conversation.workspaceMode}
      onClose={props.onClose}
    />
  );
}

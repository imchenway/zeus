import type { CommandEnvelope, CommandScopeKind } from './commandEnvelope.js';

export const conversationDispatchWireCommandTypes = {
  changeSetUndo: 'conversation.turn.change_set.undo',
  changeSetReapply: 'conversation.turn.change_set.reapply',
  messageSubmit: 'conversation.message.submit',
  queueUpdate: 'conversation.queue.update',
  queueRetry: 'conversation.queue.retry',
  queueReroute: 'conversation.queue.reroute',
  queueDelete: 'conversation.queue.delete',
  queueSendNow: 'conversation.queue.send_now',
  queueResume: 'conversation.queue.resume',
  queueRecover: 'conversation.queue.recover',
  queueReorder: 'conversation.queue.reorder',
  turnInterrupt: 'conversation.turn.interrupt',
  serverRequestRespond: 'conversation.server_request.respond',
  planImplementationRespond: 'conversation.plan_implementation.respond',
  requestSnooze: 'conversation.request.snooze',
} as const;

export type ConversationDispatchWireCommandType = (typeof conversationDispatchWireCommandTypes)[keyof typeof conversationDispatchWireCommandTypes];
export type ConversationDispatchWireScopeKind = Extract<CommandScopeKind, 'product_conversation' | 'submission' | 'turn' | 'approval'>;

export interface ConversationDispatchWirePayload extends Record<string, unknown> {
  operationIdentity: string;
  inputSha256: string;
}

export interface ConversationDispatchWireRequest<TInput extends object> {
  command: CommandEnvelope<ConversationDispatchWirePayload>;
  input: TInput;
}

/** 命令审批须有可展示的命令文本或完整参数列表。 */
export function hasApprovalCommand(command: unknown): boolean {
  return typeof command === 'string' ? Boolean(command.trim()) : Array.isArray(command) && command.length > 0 && command.every((part) => typeof part === 'string' && Boolean(part.trim()));
}

/** 轮次和会话授权只从普通命令、文件审批发起；工具独立确认保留原范围。 */
export function isScopedExecutionApproval(kind: string, payload: Record<string, unknown>): kind is 'command' | 'file' {
  if (payload.taskWorkAssignment || payload.zeusPluginToolApproval === true || payload.nativeTool === true) return false;
  if (typeof payload.toolName === 'string' && (payload.toolName.startsWith('zeus_mcp_') || payload.toolName === 'zeus_plugin_invoke')) return false;
  return kind === 'command' ? hasApprovalCommand(payload.command) : kind === 'file' && payload.grantRoot == null;
}

/** Codex 可通过轮次和条目关联文件目标，这种原生请求允许省略选项列表。 */
export function hasCanonicalLinkedFileApprovalDetails(payload: Record<string, unknown>): boolean {
  return (
    Object.keys(payload).every((key) => ['threadId', 'turnId', 'itemId', 'startedAtMs', 'reason', 'grantRoot', 'availableDecisions'].includes(key)) &&
    [payload.threadId, payload.turnId, payload.itemId].every((id) => typeof id === 'string' && Boolean(id.trim())) &&
    typeof payload.startedAtMs === 'number' &&
    Number.isFinite(payload.startedAtMs) &&
    payload.startedAtMs >= 0 &&
    (payload.reason == null || typeof payload.reason === 'string') &&
    payload.grantRoot == null
  );
}

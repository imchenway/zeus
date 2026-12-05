import { modelRef } from '@zeus/shared';
export { resolveModelCapability } from '@zeus/shared';
import type { CodexConversationCapabilities } from './sessionTypes.js';

/** 会话和任务推送共用接入判断；已知未登录的 Codex 不算可用，账户未知交由实际请求认证。 */
export function hasAvailableConversationModel(capabilities: CodexConversationCapabilities): boolean {
  /** 模型目录已限定就绪世代；缺少账户缓存不等于未登录，自定义供应商独立判断。 */
  const codexReady = !capabilities.codexAccount.requiresOpenaiAuth || capabilities.codexAccount.signedIn;
  return capabilities.models.some((model) => model.available !== false && (model.agentKind === 'pi' || model.sourceId !== 'codex' || codexReady));
}

/** Codex 会话目录使用裸 ID，文本功能始终携带实际供应商及运行型号。 */
export function conversationSuggestionModelRef(model: { id: string; model: string; sourceId?: string } | null): string | null {
  if (!model) return null;
  return model.sourceId === 'codex' ? modelRef('codex', model.model) : model.id;
}

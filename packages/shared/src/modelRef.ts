/** 组合供应商和模型身份，保留裸型号中的冒号等特殊字符。 */
export function modelRef(sourceId: string, modelId: string): string {
  return `${encodeURIComponent(sourceId)}:${encodeURIComponent(modelId)}`;
}

/** 按持久化模型引用还原连接和模型，保留模型 ID 中原有的冒号等字符。 */
export function parseModelRef(value: string): { sourceId: string; modelId: string } | null {
  const boundary = value.indexOf(':');
  if (boundary <= 0 || boundary >= value.length - 1) return null;
  try {
    const sourceId = decodeURIComponent(value.slice(0, boundary));
    const modelId = decodeURIComponent(value.slice(boundary + 1));
    return sourceId && modelId ? { sourceId, modelId } : null;
  } catch {
    return null;
  }
}

/** 设置和会话共用目录身份；带来源的引用只匹配本来源，旧裸名须唯一。 */
export function resolveModelCapability<T extends { id: string; model: string; sourceId?: string }>(models: readonly T[] | null | undefined, identity: string | null | undefined): T | null {
  const normalized = identity?.trim();
  if (!models?.length || !normalized) return null;
  const exact = models.find((model) => model.id === normalized);
  if (exact) return exact;
  const reference = parseModelRef(normalized);
  const qualified = reference && (['codex', 'antigravity', 'grok', 'copilot', 'claude'].includes(reference.sourceId) || reference.sourceId.startsWith('model_connection_') || models.some((model) => model.sourceId === reference.sourceId));
  const matches = qualified ? models.filter((model) => model.sourceId === reference.sourceId && (model.id === reference.modelId || model.model === reference.modelId)) : models.filter((model) => model.model === normalized);
  return matches.length === 1 ? matches[0]! : null;
}

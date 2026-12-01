import { isAcpAgentKind } from '@zeus/ai-runtime';
import { piSdkBinaryVersion } from '@zeus/ai-runtime';
import { contextCapacityChoices, type ContextCapacityCapability } from '@zeus/shared';
import type { CodexCapabilitiesSnapshot, ModelConnectionRecord } from '@zeus/ai-runtime';

/** 选项由引擎窗口配置能力及模型目录上限共同决定。 */
export function readContextCapacitySupport(identity: {
  runtime: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok';
  runtimeVersion: string | null;
  sourceId: string;
  sourceRevision: string;
  modelId: string;
  contextWindow: number | null;
}): ContextCapacityCapability {
  if (identity.runtime === 'grok') return { choices: [], reason: 'Grok Build 由原生 CLI 管理上下文容量。' };
  if (identity.runtime === 'antigravity') return { choices: [], reason: 'Antigravity 由 agy 管理上下文容量。' };
  if (identity.runtime === 'copilot') return { choices: [], reason: 'Copilot SDK 当前只报告模型窗口，不提供修改上下文容量的会话配置。' };
  const maximum = identity.contextWindow;
  const choices = maximum && identity.runtimeVersion ? [...new Set([...contextCapacityChoices.filter((capacity) => capacity <= maximum), maximum])].sort((a, b) => a - b) : [];
  return { choices, reason: choices.length ? '按当前引擎的模型目录设置上下文容量，压缩由引擎管理。' : '当前接入的上下文容量未知，请使用默认。' };
}

/** 新建、恢复、下一轮及界面共用同一容量来源。 */
export function resolveContextCapacityPolicy(
  native: CodexCapabilitiesSnapshot | null,
  connection: ModelConnectionRecord | undefined,
  modelId: string,
  runtime: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok',
  managedContextWindow: number | null = null,
) {
  const model = connection?.models.find((candidate) => candidate.id === modelId);
  const budget = native?.modelBudgets[modelId];
  const contextWindow = model?.contextWindow ?? (runtime === 'codex' ? (budget?.maximumContextWindowTokens ?? budget?.contextWindowTokens) : runtime === 'copilot' ? managedContextWindow : null) ?? null;
  const identity = {
    runtime,
    runtimeVersion: runtime === 'pi' ? piSdkBinaryVersion : runtime === 'copilot' ? 'copilot-sdk' : isAcpAgentKind(runtime) ? 'acp' : (native?.providerVersion ?? null),
    sourceId: connection?.id ?? runtime,
    sourceRevision: connection?.updatedAt ?? `${runtime}-managed-account`,
    modelId,
    contextWindow,
  };
  return {
    ...identity,
    ...readContextCapacitySupport(identity),
    capacitySource: model ? `model_connection:${connection!.id}:${connection!.updatedAt}` : runtime === 'copilot' && contextWindow ? 'copilot_sdk_model_catalog' : (budget?.contextWindowSource ?? null),
  };
}

/** 历史交接使用实际派发容量；Codex 的可选最大窗口可能大于默认生效值。 */
export function resolvePortableHistoryWindow(
  runtime: 'codex' | 'pi' | 'copilot' | 'antigravity' | 'grok',
  modelId: string,
  selectedCapacity: unknown,
  catalogWindow: number | null | undefined,
  native: CodexCapabilitiesSnapshot | null,
): number | null {
  if (isAcpAgentKind(runtime)) return catalogWindow ?? null;
  if (typeof selectedCapacity === 'number' && Number.isSafeInteger(selectedCapacity) && selectedCapacity > 0) return selectedCapacity;
  return (runtime === 'codex' ? native?.modelBudgets[modelId]?.contextWindowTokens : null) ?? catalogWindow ?? null;
}

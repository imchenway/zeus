import { createElement } from 'react';
import { compareModelNames, compareModelOptions, parseModelRef, resolveModelCapability } from '@zeus/shared';
export { compareModelNames, compareModelOptions } from '@zeus/shared';
import type { ZeusSelectGroupRail, ZeusSelectOption, ZeusSelectPinning } from './ZeusSelect.js';
import { ModelProviderBadge } from './modelProviderAppearance.js';
import { ModelProviderQuotaFooter } from './modelProviderQuota.js';

export interface ModelOptionSource {
  id: string;
  model: string;
  displayName?: string;
  sourceName?: string;
  /** 指向实际供应商连接，同名模型可以来自不同来源。 */
  sourceId?: string;
  /** 接入草稿尚未登记连接时使用模板或上传图标。 */
  templateId?: Parameters<typeof ModelProviderBadge>[0]['templateId'];
  iconDataUrl?: string | null;
  available?: boolean;
  supports1MContext?: boolean;
  speedLabel?: 'standard' | 'high_speed' | 'flash' | 'turbo';
}

export interface PresentedModelGroup<Model extends ModelOptionSource> {
  providerName: string;
  models: readonly Model[];
}

export interface PresentedModelOption extends Pick<ZeusSelectOption<string>, 'icon' | 'showIconInTrigger' | 'badges' | 'groupSourceId'> {
  value: string;
  label: string;
  group?: string;
  searchText: string;
  /** 置顶区仍需标明供应商，单供应商目录也保留来源。 */
  description: string;
}

/** 手工构造选项的入口与共享目录使用同一个供应商图标。 */
export function modelProviderOption({ sourceId, sourceName, templateId, iconDataUrl }: Parameters<typeof ModelProviderBadge>[0]): Pick<ZeusSelectOption<string>, 'icon' | 'showIconInTrigger'> {
  return { icon: createElement(ModelProviderBadge, { sourceId, sourceName, templateId, iconDataUrl }), showIconInTrigger: true };
}

/** 目录暂时缺失时，已保存的复合引用仍带有供应商身份。 */
export function modelProviderOptionForRef(reference: string): Pick<ZeusSelectOption<string>, 'icon' | 'showIconInTrigger'> {
  return modelProviderOption({ sourceId: parseModelRef(reference)?.sourceId });
}

export interface ModelOptionPresentation<Model extends ModelOptionSource> {
  models: readonly Model[];
  groups: readonly PresentedModelGroup<Model>[];
  options: readonly PresentedModelOption[];
  selectedId: string;
  /** 可执行的唯一目录项；缺失或歧义时只能保留原引用。 */
  selectedModel: Model | null;
  triggerLabel: string;
  showProviderGroups: boolean;
  /** 所有运行模型入口共享本机置顶身份。 */
  pinning: ZeusSelectPinning;
  /** 多供应商启用左侧快捷栏，所有模型入口共用底部官方额度条。 */
  groupRail: ZeusSelectGroupRail;
}

function providerName(model: ModelOptionSource, zh: boolean): string {
  const name = model.sourceName?.trim();
  if (!name) return zh ? '未命名供应商' : 'Unnamed provider';
  /** 下拉与触发器中精简品牌前缀，避免在窄侧栏和工具栏截断核心名称。 */
  return name.replace(/^Google\s+Antigravity$/iu, 'Antigravity');
}

function modelName(model: ModelOptionSource): string {
  return model.displayName?.trim() || model.model;
}

/** 模型名称已带有规格时，菜单和触发器都不重复附加同一标签。 */
function modelHasBadge(name: string, badge: string): boolean {
  return name
    .toLowerCase()
    .split(/[\s·/()_-]+/u)
    .includes(badge.toLowerCase());
}

function speedLabel(model: ModelOptionSource, zh: boolean): string | null {
  if (!model.speedLabel || model.speedLabel === 'standard') return null;
  if (model.speedLabel === 'high_speed') return zh ? '高速' : 'High-speed';
  if (model.speedLabel === 'flash') return 'Flash';
  return 'Turbo';
}

/**
 * 所有模型选择入口共用这套排序和文案，避免供应商、连接或 Agent 语义在不同页面漂移。
 */
export function presentModelOptions<Model extends ModelOptionSource>(
  models: readonly Model[],
  selectedId: string,
  language: 'zh-CN' | 'en-US',
  presentationOptions: { preserveMissingSelection?: boolean } = {},
): ModelOptionPresentation<Model> {
  const zh = language === 'zh-CN';
  const availableModels = models.filter((model) => model.available !== false);
  /** 先按完整目录消歧，避免旧会话在原模型禁用后误选其他供应商的同名模型。 */
  const savedModel = resolveModelCapability(models, selectedId);
  const resolvedSelectedId = savedModel && savedModel.available !== false ? savedModel.id : presentationOptions.preserveMissingSelection && selectedId ? selectedId : (availableModels[0]?.id ?? '');
  const providerModels = new Map<string, Model[]>();

  for (const model of availableModels) {
    const name = providerName(model, zh);
    const current = providerModels.get(name);
    if (current) current.push(model);
    else providerModels.set(name, [model]);
  }

  const providerNames = [...providerModels.keys()].sort(compareModelNames);
  const showProviderGroups = providerNames.length > 1;
  const groups = providerNames.map((name) => {
    const sortedModels = [...(providerModels.get(name) ?? [])].sort(compareModelOptions);
    return { providerName: name, models: sortedModels } satisfies PresentedModelGroup<Model>;
  });
  const sortedModels = groups.flatMap((group) => group.models);
  const options = groups.flatMap((group) =>
    group.models.map((model) => {
      const displayName = modelName(model);
      const speed = speedLabel(model, zh);
      const contextBadge = model.supports1MContext ? '1M' : null;
      const badges = [speed, contextBadge].filter((item): item is string => Boolean(item && !modelHasBadge(displayName, item)));
      return {
        value: model.id,
        ...modelProviderOption(model),
        label: displayName,
        ...(badges.length > 0 ? { badges } : {}),
        ...(showProviderGroups ? { group: group.providerName } : {}),
        ...(model.sourceId ? { groupSourceId: model.sourceId } : {}),
        searchText: `${model.sourceName ?? ''} ${group.providerName} ${displayName} ${model.model}${badges.length > 0 ? ` ${badges.join(' ')}` : ''}`,
        description: group.providerName,
      } satisfies PresentedModelOption;
    }),
  );
  const resolvedSelectedModel = sortedModels.find((model) => model.id === resolvedSelectedId);
  /** 目录缺失也保留原选择，待可以确认不可用时再标出状态。 */
  const missingName = savedModel ? `${providerName(savedModel, zh)} / ${modelName(savedModel)}` : resolvedSelectedId;
  const missingLabel = savedModel?.available === false ? `${missingName} · ${zh ? '不可用' : 'Unavailable'}` : models.length ? `${missingName} · ${zh ? '目录未确认' : 'Unconfirmed in catalog'}` : missingName;

  return {
    models: sortedModels,
    groups,
    options,
    selectedId: resolvedSelectedId,
    selectedModel: resolvedSelectedModel ?? null,
    triggerLabel: resolvedSelectedModel
      ? `${providerName(resolvedSelectedModel, zh)} / ${modelName(resolvedSelectedModel)}${resolvedSelectedModel.supports1MContext && !modelHasBadge(modelName(resolvedSelectedModel), '1M') ? ' · 1M' : ''}`
      : resolvedSelectedId
        ? missingLabel
        : zh
          ? '没有可运行模型'
          : 'No runnable models',
    showProviderGroups,
    groupRail: {
      ariaLabel: zh ? '供应商' : 'Providers',
      renderQuota: ({ activeSourceId, selectedSourceId, open }) =>
        createElement(ModelProviderQuotaFooter, {
          sourceId: activeSourceId || undefined,
          fallbackSourceId: selectedSourceId || undefined,
          language,
          open,
        }),
    },
    pinning: {
      storageKey: 'zeus.model-pins',
      groupLabel: zh ? '已置顶' : 'Pinned',
      pinLabel: zh ? '置顶' : 'Pin',
      unpinLabel: zh ? '取消置顶' : 'Unpin',
      saveErrorLabel: zh ? '无法保存置顶设置，请重试。' : 'Could not save pins. Please try again.',
    },
  };
}

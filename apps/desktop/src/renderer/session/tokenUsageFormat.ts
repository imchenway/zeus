import type { SessionUiLanguage } from './ThreadItemView.js';
import type { ConversationTurnUsage, EstimatedMoney } from '@zeus/shared';

const TOKEN_USAGE_UNITS = [
  { suffix: '', divisor: 1 },
  { suffix: 'K', divisor: 1_000 },
  { suffix: 'M', divisor: 1_000_000 },
  { suffix: 'B', divisor: 1_000_000_000 },
] as const;
const TOKEN_USAGE_SIGNIFICANT_DIGITS = 3;
const TOKEN_USAGE_COMPACT_FORMATTER = new Intl.NumberFormat('en-US', { maximumSignificantDigits: TOKEN_USAGE_SIGNIFICANT_DIGITS, useGrouping: false });
const TOKEN_USAGE_EXACT_FORMATTERS = {
  'zh-CN': new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 }),
  'en-US': new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }),
} satisfies Record<SessionUiLanguage, Intl.NumberFormat>;

/** Token 数量同时给出 K/M 紧凑形态与精确形态；紧凑值用于可见文本，精确值留给无障碍标签与悬停标题。 */
export function formatTokenCount(count: number, language: SessionUiLanguage): { compact: string; exact: string } {
  let unitIndex = 0;
  for (let index = 1; index < TOKEN_USAGE_UNITS.length; index += 1) {
    if (count < TOKEN_USAGE_UNITS[index].divisor) break;
    unitIndex = index;
  }

  let unit = TOKEN_USAGE_UNITS[unitIndex];
  let rounded = Number((count / unit.divisor).toPrecision(TOKEN_USAGE_SIGNIFICANT_DIGITS));
  if (rounded >= 1_000 && unitIndex < TOKEN_USAGE_UNITS.length - 1) {
    unitIndex += 1;
    unit = TOKEN_USAGE_UNITS[unitIndex];
    rounded = Number((count / unit.divisor).toPrecision(TOKEN_USAGE_SIGNIFICANT_DIGITS));
  }

  const exact = TOKEN_USAGE_EXACT_FORMATTERS[language].format(count);
  return {
    compact: unitIndex === 0 ? exact : `${TOKEN_USAGE_COMPACT_FORMATTER.format(rounded)}${unit.suffix}`,
    exact,
  };
}

/** 正文与运行详情共用等价费用格式，人民币和美元使用符号，其他币种保留代码。 */
export function formatRuntimeCosts(costs: EstimatedMoney[], language: SessionUiLanguage): string {
  return costs
    .map(({ currency, amount }) => {
      /** 只替换币种显示，不进行汇率换算。 */
      const symbol = currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : `${currency} `;
      /** 保留两位小数，小额以阈值表达，不能把正消耗显示成零。 */
      const value = new Intl.NumberFormat(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
      return amount > 0 && amount < 0.01 ? `~<${symbol}0.01` : `~${symbol}${value}`;
    })
    .join(' + ');
}

/** 仅有历史美元字段时仍走相同的两位小数与小额规则。 */
export function formatUsdEstimate(value: number, language: SessionUiLanguage): string {
  return formatRuntimeCosts([{ currency: 'USD', amount: value }], language);
}

/** 阶段轻槽、活体顶栏与正文底栏共用同一套用量文案与三行悬停明细。 */
export function describeUsageMetrics(
  usage: ConversationTurnUsage,
  language: SessionUiLanguage,
  scope: 'turn' | 'stage' = 'turn',
): {
  tokenText: string;
  costText: string | null;
  tokenLabel: string;
  costLabel: string;
  inputCompact: string | null;
  outputCompact: string | null;
} {
  const zh = language === 'zh-CN';
  const tokens = formatTokenCount(usage.totalTokens, language);
  const partial = zh ? '（部分）' : ' (partial)';
  const cost = usage.costs.length ? formatRuntimeCosts(usage.costs, language) : null;
  const hasField = (field: 'inputTokens' | 'outputTokens') => !usage.reportedTokenFields || usage.reportedTokenFields.includes(field);
  const reportedCount = (field: 'inputTokens' | 'outputTokens') => (!hasField(field) ? (zh ? '未上报' : 'Not reported') : `${formatTokenCount(usage[field], language).exact} Token`);
  const usagePrefix = scope === 'stage' ? (zh ? '本阶段消耗' : 'Stage usage') : zh ? '本轮消耗' : 'Turn usage';
  const costPrefix = scope === 'stage' ? (zh ? '本阶段费用' : 'Stage cost') : zh ? '本轮费用' : 'Turn cost';
  const tokenLabel = `${usagePrefix} ${tokens.exact} Token${usage.usageComplete ? '' : partial}\n${zh ? '输入' : 'Input'} ${reportedCount('inputTokens')}\n${zh ? '输出' : 'Output'} ${reportedCount('outputTokens')}`;
  const unavailableBreakdown = zh ? '暂无明细' : 'Breakdown unavailable';
  const inputCost = usage.inputCosts?.length ? `${formatRuntimeCosts(usage.inputCosts, language)}${usage.inputCostComplete ? '' : partial}` : unavailableBreakdown;
  const outputCost = usage.outputCosts?.length ? `${formatRuntimeCosts(usage.outputCosts, language)}${usage.outputCostComplete ? '' : partial}` : unavailableBreakdown;
  const costLabel = `${costPrefix} ${cost ? `${cost}${usage.costComplete ? '' : partial}` : zh ? '暂无价格' : 'Price unavailable'}\n${zh ? '输入' : 'Input'} ${inputCost}\n${zh ? '输出' : 'Output'} ${outputCost}`;
  return {
    tokenText: `${tokens.compact}${usage.usageComplete ? '' : '*'}`,
    costText: cost ? `${cost}${usage.costComplete ? '' : '*'}` : null,
    tokenLabel,
    costLabel,
    inputCompact: hasField('inputTokens') ? formatTokenCount(usage.inputTokens, language).compact : null,
    outputCompact: hasField('outputTokens') ? formatTokenCount(usage.outputTokens, language).compact : null,
  };
}

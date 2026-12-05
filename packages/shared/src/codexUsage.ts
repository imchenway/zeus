import type { UsageCostBreakdown } from './modelPricing.js';

export interface TokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

/** 可观测的 Token 分类与账本字段一致；缺失分类不能展示为零。 */
export const tokenUsageFields = Object.keys(emptyTokenUsageBreakdown()) as (keyof TokenUsageBreakdown)[];

/** 读取旧快照时允许缺项，新快照只接受账本认识的分类。 */
export function isReportedTokenFields(value: unknown): value is (keyof TokenUsageBreakdown)[] {
  return Array.isArray(value) && value.every((field) => tokenUsageFields.includes(field));
}

/** 助手正文底部的轮次消耗，缺少账本时不生成摘要。 */
export interface ConversationTurnUsage extends UsageCostBreakdown {
  /** 本轮有上报依据的分类，旧账本沿用原统计口径。 */
  reportedTokenFields?: (keyof TokenUsageBreakdown)[];
  /** 本轮已记录的 Token 总数，不是单条正文或会话累计量。 */
  totalTokens: number;
  /** 本轮账本记录的输入 Token，沿用供应商的输入统计口径。 */
  inputTokens: number;
  /** 本轮账本记录的输出 Token，沿用供应商的输出统计口径。 */
  outputTokens: number;
  /** 已记录用量是否覆盖完整轮次。 */
  usageComplete: boolean;
  /** 按请求价格快照汇总的原币等价费用，不表示实际扣款。 */
  costs: import('./modelPricing.js').EstimatedMoney[];
  /** 用量与价格均完整时才为真。 */
  costComplete: boolean;
}

/** 固定字段顺序比较供应商用量，避免对象字段顺序影响请求关联。 */
export function tokenUsageSignature(usage: TokenUsageBreakdown): string {
  return JSON.stringify([usage.inputTokens, usage.cachedInputTokens, usage.cacheWriteInputTokens, usage.outputTokens, usage.reasoningOutputTokens, usage.totalTokens]);
}

/** 累计进度相同的通知是同一次观察；相同单次用量但累计进度不同的请求保持独立。 */
export function codexUsageObservationIdentity(threadId: string, turnId: string, total: TokenUsageBreakdown): string {
  return `codex-usage:${threadId}:${turnId}:${tokenUsageSignature(total)}`;
}

export interface CodexUsageRateSnapshot {
  /** 其他供应商的原币公开费率及依据。 */
  price?: import('./modelPricing.js').ModelPrice;
  /** 自动获取公开价格的时间，不代表供应商价格生效时间。 */
  retrievedAt?: string;
  /** 历史缺价记录完成补算的时间。 */
  backfilledAt?: string;
  catalogDate: string;
  model: string;
  normalizedModel: string | null;
  serviceTier: string | null;
  longContext: boolean;
  creditsPerMillion: { input: number; cachedInput: number; cacheWrite: number | null; output: number } | null;
  usdPerMillion: { input: number; cachedInput: number; cacheWrite: number | null; output: number } | null;
  sourceUrls: string[];
}

export interface CodexUsageEstimate {
  /** 此账本实际取得的用量分类，空数组表示供应商未提供用量。 */
  reportedTokenFields?: (keyof TokenUsageBreakdown)[];
  /** 原币估算金额，币种之间不直接相加。 */
  costs?: import('./modelPricing.js').EstimatedMoney[];
  /** 每次真实请求的不可变价格依据。 */
  requests?: import('./modelPricing.js').UsageRequestPriceSnapshot[];
  credits: number | null;
  apiEquivalentUsd: number | null;
  cacheSavingsUsd: number | null;
  pricedTokens: number;
  billableTokens: number;
  coverage: number | null;
  rateSnapshot: CodexUsageRateSnapshot;
}

export interface NativeTokenUsageSnapshot {
  /** 按原币汇总的会话费用。 */
  costs?: import('./modelPricing.js').EstimatedMoney[];
  generationId: string;
  sequence: number;
  serviceTier?: string | null;
  total: TokenUsageBreakdown;
  last: TokenUsageBreakdown;
  /** 原生上下文占用数，单位 Token；null 表示此轮未报告，缺项沿用最近请求。 */
  contextUsedTokens?: number | null;
  /** 累计用量中至少有一笔已上报的分类。 */
  reportedTokenFields?: (keyof TokenUsageBreakdown)[];
  modelContextWindow: number | null;
  cacheHitRate: number | null;
  estimatedCredits: number | null;
  apiEquivalentUsd: number | null;
  lastApiEquivalentUsd: number | null;
  cacheSavingsUsd: number | null;
  priceCoverage: number | null;
  pricingCatalogDate: string | null;
  pricingSourceUrls: string[];
  historyComplete: boolean;
}

export interface CodexOfficialRateWindow {
  limitId: string | null;
  limitName: string | null;
  /** 额度池涵盖的模型或补充说明，官方返回时展示。 */
  limitDescription?: string | null;
  kind: 'primary' | 'secondary';
  usedPercent: number;
  remainingPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

/** 按官方额度池标识归组，保留原始分组和窗口顺序。 */
export function groupOfficialRateWindows(windows: readonly CodexOfficialRateWindow[]): Array<[string, CodexOfficialRateWindow[]]> {
  const groups = new Map<string, CodexOfficialRateWindow[]>();
  for (const window of windows) {
    const key = window.limitId || window.limitName || '';
    const group = groups.get(key);
    if (group) group.push(window);
    else groups.set(key, [window]);
  }
  return [...groups];
}

/** 仅在剩余比例明显吃紧时切换预警色，日常保持品牌主色。 */
export function officialQuotaRemainingTone(remainingPercent: number): 'danger' | 'warn' | undefined {
  if (remainingPercent <= 5) return 'danger';
  if (remainingPercent <= 20) return 'warn';
  return undefined;
}

/** 将秒级重置时间戳格式化为紧凑相对倒计时，适用于窄卡片与明细行。 */
export function formatRelativeQuotaReset(timestamp: number, language: 'zh-CN' | 'en-US', nowMs = Date.now()): string {
  const remainingSeconds = Math.max(0, Math.round(timestamp - nowMs / 1_000));
  const totalMinutes = Math.ceil(remainingSeconds / 60);
  if (totalMinutes <= 1) return language === 'zh-CN' ? '即将重置' : 'Resets soon';
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const span = days > 0 ? (hours > 0 ? `${days}d ${hours}h` : `${days}d`) : hours > 0 ? (minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`) : `${minutes}m`;
  return language === 'zh-CN' ? `${span} 后重置` : `Resets in ${span}`;
}

export interface CodexOfficialUsageSnapshot {
  state: 'available' | 'signed_out' | 'unsupported' | 'unavailable';
  accountScopeId: string | null;
  accountType: string | null;
  planType: string | null;
  lifetimeTokens: number | null;
  peakDailyTokens: number | null;
  longestRunningTurnSec: number | null;
  currentStreakDays: number | null;
  longestStreakDays: number | null;
  dailyUsageBuckets: Array<{ startDate: string; tokens: number }> | null;
  rateLimitWindows: CodexOfficialRateWindow[];
  /** 官方点数可用状态；未返回时为未知，不从余额推断。 */
  hasCredits: boolean | null;
  /** Codex 对应额度 bucket 返回的官方点数余额，不累加其他 bucket。 */
  creditBalance: string | null;
  /** Codex 官方是否返回无限点数。 */
  creditsUnlimited: boolean;
  fetchedAt: string | null;
  stale: boolean;
  error: string | null;
}

export type UsageProviderKind = 'subscription' | 'api';

/** 菜单栏费用明细使用的不可变单价，不引用供应商当前价格。 */
export interface UsageModelRate {
  currency: string;
  perMillion: { input: number; output: number; cachedInput: number | null; cacheWrite: number | null } | null;
  perRequest: number | null;
  /** 已保存的通用计量单价。 */
  charges?: import('./meteredPricing.js').MeteredCharge[];
}

/** 同一计费条件下本地已记录的价格周期；日期不代表官方生效日。 */
export interface UsageModelPricePeriod {
  /** 该价格第一次出现的目录日期，格式固定为 YYYY-MM-DD。 */
  from: string;
  /** 同条件下一次记录不同单价的前一天；尚未记录调价时为空。 */
  to: string | null;
}

/** 同一模型、计费档位和价格快照归为一行，调价后的记录保持分开。 */
export interface UsageModelCostBreakdown {
  /** 该费用行的价格依据；缺价时仍可展示已配置的公开页面。 */
  sourceUrls?: string[];
  /** 缺价原因独立于账户连接状态，全部费用明细入口共用。 */
  missingPriceReason?: 'sync_failed' | 'unconfirmed' | 'missing_usage';
  model: string;
  rate: UsageModelRate | null;
  /** Codex 请求快照的服务档位，统一普通和快速档位别名；其他供应源为空。 */
  serviceTier: string | null;
  /** Codex 请求快照是否采用长上下文价格，不根据累计 Token 推断。 */
  longContext: boolean;
  /** 只展示账本能够证明的价格目录周期，缺少有效目录日期时不猜测。 */
  pricePeriod: UsageModelPricePeriod | null;
  usage: TokenUsageBreakdown;
  /** 该行按请求价格快照汇总的原币估算费用。 */
  estimatedCosts: import('./modelPricing.js').EstimatedMoney[];
}

/** 同一模型和速度档位的可测速文本请求按真实时长加权后的输出速率。 */
export interface UsageModelOutputRateBreakdown {
  /** 请求实际使用的模型标识。 */
  model: string;
  /** 归一化的请求速度档位；缺少请求级档位依据时为空。 */
  serviceTier: string | null;
  /** 首个可见 Token 之后的平均生成速率。 */
  outputTokensPerSecond: number;
}

/** 菜单栏概览支持的快捷时间范围。 */
export type UsageOverviewRange = 'today' | '7d' | '30d' | 'all';

/** 单个快捷时间范围的本地汇总与费用明细。 */
export interface UsageOverviewRangeSummary {
  /** 当前范围内的本地用量汇总。 */
  local: CodexLocalUsageTotals;
  /** 当前范围内按模型和历史单价归组的费用依据。 */
  costBreakdown: UsageModelCostBreakdown[];
  /** 当前周期的费用统计缺项，旧版概览没有具体数量。 */
  costCoverage?: {
    /** 已入账但用量不完整的轮数。 */
    incompleteTurnCount: number;
    /** 已记录的可计费 Token 中尚未计价的数量。 */
    unpricedTokens: number;
    /** 仍有未补齐的账本写入，涉及的轮数未知。 */
    hasWriteFailure: boolean;
  };
  /** 当前范围内按实际请求模型和速度档位归组的输出速率。 */
  outputRateBreakdown: UsageModelOutputRateBreakdown[];
  /** 当前范围内有完整用量，且没有未补齐的写入失败。 */
  complete: boolean;
}

/** Kilo Pass 本周期额度，金额单位均为美元；与账户充值余额分别统计。 */
export interface KiloPassUsage {
  /** 本周期付费基础额度。 */
  currentPeriodBaseCreditsUsd: number;
  /** 本周期已发放的赠送额度。 */
  currentPeriodBonusCreditsUsd: number;
  /** 官方统计的本周期消耗。 */
  currentPeriodUsageUsd: number;
  /** 下次账单时间；官方未提供时为空。 */
  nextBillingAt: string | null;
}

/** Kilo 官方账户快照；查询失败保留已有数据并标明错误，不生成零额度。 */
export interface KiloAccountUsage {
  /** 账户可用余额，单位美元；尚未成功查询时为空。 */
  balanceUsd: number | null;
  /** 没有有效订阅或尚未取得订阅数据时为空，失败由 error 区分。 */
  pass: KiloPassUsage | null;
  /** 最近一次查询结束时间；尚未查询时为空。 */
  checkedAt: string | null;
  /** 任一数据查询失败或超过刷新间隔时为真。 */
  stale: boolean;
  /** 查询失败的安全摘要，不含接口正文或凭据。 */
  error: string | null;
}

/** 独立用量表格所需的供应商外观，按实际用量来源传递。 */
export interface UsageModelProviderAppearance {
  sourceId: string;
  sourceName: string;
  templateId?: string;
  iconDataUrl?: string;
}

export interface UsageProviderSummary {
  providerId: string;
  sourceId: string;
  name: string;
  kind: UsageProviderKind;
  deleted: boolean;
  cacheUsageAvailable: boolean;
  /** 当前订阅的本地费用来自公开 API 费率。 */
  equivalentCost?: boolean;
  planType: string | null;
  officialState: CodexOfficialUsageSnapshot['state'] | null;
  rateLimitWindows: CodexOfficialRateWindow[];
  officialCreditBalance: string | null;
  officialCreditsUnlimited: boolean;
  /** 仅 Kilo 官方连接提供，保持充值余额与 Pass 额度各自的计量口径。 */
  kiloAccount?: KiloAccountUsage;
  accountTodayTokens: number | null;
  accountSevenDayTokens: number | null;
  dailyAccount: Array<{ date: string; totalTokens: number }> | null;
  /** 菜单栏快捷时间筛选所需的轻量汇总。 */
  overviewRanges: Record<UsageOverviewRange, UsageOverviewRangeSummary>;
  dailyLocal: CodexLocalUsageDay[];
  /** 本地自然日内有缺报用量或未补齐的账本写入。 */
  incompleteLocalDates?: string[];
  collectionStartedAt: string | null;
  /** 有本机 Token 的最后一笔用量时间，用于识别本小时首次使用。 */
  lastLocalUsageAt?: string | null;
  updatedAt: string;
  stale: boolean;
  error: string | null;
}

/** 菜单栏仅对 Codex 订阅使用等价费用口径，API 认证和其他供应商保持原展示。 */
export function isCodexSubscriptionUsage(provider: Pick<UsageProviderSummary, 'providerId' | 'kind' | 'officialState'>): boolean {
  return provider.providerId === 'codex' && provider.kind === 'subscription' && provider.officialState !== 'unsupported';
}

/** 订阅用量展示等价费用，官方额度仍由各自的账号能力决定。 */
export function hasEquivalentUsageCost(provider: Pick<UsageProviderSummary, 'providerId' | 'kind' | 'officialState' | 'equivalentCost'>): boolean {
  return provider.equivalentCost === true || isCodexSubscriptionUsage(provider);
}

/** 官方点数余额仅展示有限正数，零值、缺失和非法值不占位。 */
export function hasPositiveCodexCredits(value: string | number | null | undefined): boolean {
  /** 官方数值字符串统一校验，空白和空值同样不展示。 */
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0;
}

/** 点数使用本地化短数字；缺失或非法余额显示未知，小数点数不被舍入成零。 */
export function formatCodexCredits(value: string | number | null | undefined, language: 'zh-CN' | 'en-US'): string {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return '—';
  /** 官方余额保持数值校验，不能把未知字符串误显示成零。 */
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? new Intl.NumberFormat(language, { notation: 'compact', maximumSignificantDigits: 4 }).format(amount) : '—';
}

export interface UsageOverviewSnapshot {
  /** 当前正在后台读取的官方来源；不属于账本或持久化统计。 */
  refreshingSources?: string[];
  providers: UsageProviderSummary[];
  updatedAt: string;
  providerCoverage: 'all-recorded' | 'codex-only-compatibility';
}

export interface CodexLocalUsageTotals extends TokenUsageBreakdown {
  /** 按原币汇总的费用。 */
  costs?: import('./modelPricing.js').EstimatedMoney[];
  /** 汇总中包含历史缺价补算的金额。 */
  hasBackfilledPricing?: boolean;
  conversationCount: number;
  turnCount: number;
  cacheHitRate: number | null;
  /** 当前范围内可测文本请求按生成间隔与真实时长加权后的输出速率。 */
  outputTokensPerSecond: number | null;
  estimatedCredits: number | null;
  apiEquivalentUsd: number | null;
  cacheSavingsUsd: number | null;
  priceCoverage: number | null;
}

export interface CodexLocalUsageGroup extends CodexLocalUsageTotals {
  id: string;
  label: string;
  deleted: boolean;
}

export interface CodexLocalUsageDay extends CodexLocalUsageTotals {
  date: string;
}

export type CodexUsageRange = '7d' | '30d' | '90d' | 'all';

/** 用量详情的通用供应商数据；Codex 官方账户字段只对 Codex 有值。 */
export interface UsageProviderAnalytics {
  provider: UsageProviderSummary;
  range: CodexUsageRange;
  projectId: string | null;
  model: string | null;
  official: CodexOfficialUsageSnapshot | null;
  /** 当前供应商的筛选目录，不受时间、项目和模型裁剪，空范围不会擅自清除选择。 */
  filters: {
    /** 模型目录仅包含该当前供应商的历史记录。 */
    models: Array<Pick<CodexLocalUsageGroup, 'id' | 'label'>>;
    /** 项目目录保留历史项目名称的现有解析规则。 */
    projects: Array<Pick<CodexLocalUsageGroup, 'id' | 'label'>>;
  };
  local: {
    totals: CodexLocalUsageTotals;
    /** 当前时间、项目和模型筛选下的用量是否完整。 */
    complete?: boolean;
    /** 筛选范围内有未补齐写入的本地日期。 */
    incompleteDates?: string[];
    daily: CodexLocalUsageDay[];
    byModel: CodexLocalUsageGroup[];
    byProject: CodexLocalUsageGroup[];
    byConversation: CodexLocalUsageGroup[];
    collectionStartedAt: string | null;
  };
  pricing: {
    catalogDate: string | null;
    sourceUrls: string[];
    note: string;
    /** 官方价格同步状态，与账户用量刷新分开记录。 */
    sync?: { checkedAt: string | null; succeededAt: string | null; error: string | null };
  };
}

export interface UsageAnalyticsSnapshot {
  range: CodexUsageRange;
  projectId: string | null;
  model: string | null;
  providers: UsageProviderAnalytics[];
  updatedAt: string;
}

export interface CodexUsageSummarySnapshot {
  providerId: 'codex';
  official: CodexOfficialUsageSnapshot;
  officialTodayTokens: number | null;
  officialSevenDayTokens: number | null;
  localSevenDay: CodexLocalUsageTotals;
  updatedAt: string;
}

export interface CodexUsageAnalyticsSnapshot {
  providerId: 'codex';
  range: CodexUsageRange;
  projectId: string | null;
  model: string | null;
  official: CodexOfficialUsageSnapshot;
  local: {
    totals: CodexLocalUsageTotals;
    daily: CodexLocalUsageDay[];
    byModel: CodexLocalUsageGroup[];
    byProject: CodexLocalUsageGroup[];
    byConversation: CodexLocalUsageGroup[];
    collectionStartedAt: string | null;
  };
  pricing: {
    catalogDate: string;
    sourceUrls: string[];
    note: string;
    /** 官方价格同步状态，与账户用量刷新分开记录。 */
    sync?: { checkedAt: string | null; succeededAt: string | null; error: string | null };
  };
  updatedAt: string;
}

interface CodexModelPrice {
  id: string;
  aliases: string[];
  credits: { input: number; cachedInput: number; cacheWrite: number | null; output: number };
  standardUsd: { input: number; cachedInput: number; cacheWrite: number | null; output: number };
  fastUsd: { input: number; cachedInput: number; cacheWrite: number | null; output: number } | null;
  fastLongUsd: { input: number; cachedInput: number; cacheWrite: number | null; output: number } | null;
  longUsd: { input: number; cachedInput: number; cacheWrite: number | null; output: number } | null;
  fastCreditsMultiplier: number | null;
}

interface DeepSeekModelPrice {
  id: string;
  beforeWindowPricing: { input: number; cachedInput: number; output: number };
  offPeak: { input: number; cachedInput: number; output: number };
  peak: { input: number; cachedInput: number; output: number };
}

export const CODEX_USAGE_PRICE_CATALOG_DATE = '2026-08-10';
export const CODEX_USAGE_PRICE_SOURCE_URLS = [
  'https://developers.openai.com/api/docs/pricing',
  'https://developers.openai.com/api/docs/guides/prompt-caching',
  'https://learn.chatgpt.com/docs/pricing#what-are-tokens-and-credits',
  'https://learn.chatgpt.com/docs/agent-configuration/speed',
] as const;

export const DEEPSEEK_USAGE_PRICE_CATALOG_DATE = '2026-08-15';
export const DEEPSEEK_USAGE_PRICE_SOURCE_URLS = ['https://api-docs.deepseek.com/quick_start/pricing/'] as const;

const deepSeekWindowPricingStartsAt = Date.parse('2026-08-16T16:00:00Z');
const deepSeekPrices: DeepSeekModelPrice[] = [
  {
    id: 'deepseek-v4-flash',
    beforeWindowPricing: { input: 0.14, cachedInput: 0.0028, output: 0.28 },
    offPeak: { input: 0.22, cachedInput: 0.007, output: 0.66 },
    peak: { input: 0.44, cachedInput: 0.014, output: 1.32 },
  },
  {
    id: 'deepseek-v4-pro',
    beforeWindowPricing: { input: 0.435, cachedInput: 0.003625, output: 0.87 },
    offPeak: { input: 0.66, cachedInput: 0.022, output: 1.98 },
    peak: { input: 1.32, cachedInput: 0.044, output: 3.96 },
  },
];

const prices: CodexModelPrice[] = [
  {
    id: 'gpt-5.6-sol',
    aliases: ['gpt-5.6-sol'],
    credits: { input: 125, cachedInput: 12.5, cacheWrite: 156.25, output: 750 },
    standardUsd: { input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 30 },
    fastUsd: { input: 10, cachedInput: 1, cacheWrite: 12.5, output: 60 },
    fastLongUsd: { input: 20, cachedInput: 2, cacheWrite: 25, output: 90 },
    longUsd: { input: 10, cachedInput: 1, cacheWrite: 12.5, output: 45 },
    fastCreditsMultiplier: 2.5,
  },
  {
    id: 'gpt-5.6-terra',
    aliases: ['gpt-5.6-terra'],
    credits: { input: 50, cachedInput: 5, cacheWrite: 62.5, output: 300 },
    standardUsd: { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 12 },
    fastUsd: { input: 4, cachedInput: 0.4, cacheWrite: 5, output: 24 },
    fastLongUsd: { input: 8, cachedInput: 0.8, cacheWrite: 10, output: 36 },
    longUsd: { input: 4, cachedInput: 0.4, cacheWrite: 5, output: 18 },
    fastCreditsMultiplier: 2.5,
  },
  {
    id: 'gpt-5.6-luna',
    aliases: ['gpt-5.6-luna'],
    credits: { input: 5, cachedInput: 0.5, cacheWrite: 6.25, output: 30 },
    standardUsd: { input: 0.2, cachedInput: 0.02, cacheWrite: 0.25, output: 1.2 },
    fastUsd: { input: 0.4, cachedInput: 0.04, cacheWrite: 0.5, output: 2.4 },
    fastLongUsd: { input: 0.8, cachedInput: 0.08, cacheWrite: 1, output: 3.6 },
    longUsd: { input: 0.4, cachedInput: 0.04, cacheWrite: 0.5, output: 1.8 },
    fastCreditsMultiplier: 2.5,
  },
  {
    id: 'gpt-5.5',
    aliases: ['gpt-5.5'],
    credits: { input: 125, cachedInput: 12.5, cacheWrite: null, output: 750 },
    standardUsd: { input: 5, cachedInput: 0.5, cacheWrite: null, output: 30 },
    fastUsd: { input: 12.5, cachedInput: 1.25, cacheWrite: null, output: 75 },
    fastLongUsd: null,
    longUsd: { input: 10, cachedInput: 1, cacheWrite: null, output: 45 },
    fastCreditsMultiplier: 2.5,
  },
  {
    id: 'gpt-5.4',
    aliases: ['gpt-5.4'],
    credits: { input: 62.5, cachedInput: 6.25, cacheWrite: null, output: 375 },
    standardUsd: { input: 2.5, cachedInput: 0.25, cacheWrite: null, output: 15 },
    fastUsd: { input: 5, cachedInput: 0.5, cacheWrite: null, output: 30 },
    fastLongUsd: null,
    longUsd: { input: 5, cachedInput: 0.5, cacheWrite: null, output: 22.5 },
    fastCreditsMultiplier: 2,
  },
  {
    id: 'gpt-5.4-mini',
    aliases: ['gpt-5.4-mini'],
    credits: { input: 18.75, cachedInput: 1.875, cacheWrite: null, output: 113 },
    standardUsd: { input: 0.75, cachedInput: 0.075, cacheWrite: null, output: 4.5 },
    fastUsd: { input: 1.5, cachedInput: 0.15, cacheWrite: null, output: 9 },
    fastLongUsd: null,
    longUsd: null,
    fastCreditsMultiplier: 2,
  },
];

export function emptyTokenUsageBreakdown(): TokenUsageBreakdown {
  return { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };
}

export function calculateCacheHitRate(usage: Pick<TokenUsageBreakdown, 'inputTokens' | 'cachedInputTokens'>): number | null {
  return usage.inputTokens > 0 ? Math.min(1, Math.max(0, usage.cachedInputTokens / usage.inputTokens)) : null;
}

/** 缓存分项必须齐全；旧快照如把普通输入当作总输入，也不能用于计算命中率。 */
export function hasReportedCacheUsage(usage: TokenUsageBreakdown, fields?: readonly (keyof TokenUsageBreakdown)[]): boolean {
  if (!fields) return true;
  return fields.includes('inputTokens') && fields.includes('cachedInputTokens') && (!fields.includes('totalTokens') || !fields.includes('outputTokens') || usage.totalTokens === usage.inputTokens + usage.outputTokens);
}

/** 仅按具备完整缓存口径的记录计算加权命中率，避免少量历史缺口遮盖已有有效数据。 */
export function ledgerCacheHitRate(total: TokenUsageBreakdown, rows: readonly { usage: TokenUsageBreakdown; estimate: CodexUsageEstimate }[]): number | null {
  if (rows.every((row) => hasReportedCacheUsage(row.usage, row.estimate.reportedTokenFields))) return calculateCacheHitRate(total);
  let inputTokens = 0;
  let cachedInputTokens = 0;
  for (const row of rows) {
    if (!hasReportedCacheUsage(row.usage, row.estimate.reportedTokenFields) || row.usage.inputTokens <= 0) continue;
    inputTokens += row.usage.inputTokens;
    cachedInputTokens += row.usage.cachedInputTokens;
  }
  return calculateCacheHitRate({ inputTokens, cachedInputTokens });
}

/** 未命中输入包含普通输入，不重复计算已经单列的缓存读取和缓存写入。 */
export function calculateUncachedInputTokens(usage: Pick<TokenUsageBreakdown, 'inputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens'>): number {
  return Math.max(0, usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteInputTokens);
}

export function estimateCodexUsage(input: { model: string; serviceTier?: string | null; usage: TokenUsageBreakdown }): CodexUsageEstimate {
  const model = resolvePrice(input.model);
  const serviceTier = input.serviceTier ?? null;
  const isFast = serviceTier === 'priority' || serviceTier === 'fast';
  /** 内置表只有普通与快速档位；其他档位等待对应公开价格，不能套用普通单价。 */
  const supportedTier = serviceTier === null || serviceTier === 'default' || serviceTier === 'standard' || isFast;
  const longContext = input.usage.inputTokens > 272_000 && model?.longUsd !== null;
  const usdRates = model && supportedTier ? (isFast ? (longContext ? model.fastLongUsd : model.fastUsd) : longContext ? model.longUsd : model.standardUsd) : null;
  const creditsMultiplier = isFast && model?.fastCreditsMultiplier ? model.fastCreditsMultiplier : 1;
  const creditRates =
    model && supportedTier
      ? {
          input: model.credits.input * creditsMultiplier,
          cachedInput: model.credits.cachedInput * creditsMultiplier,
          cacheWrite: model.credits.cacheWrite === null ? null : model.credits.cacheWrite * creditsMultiplier,
          output: model.credits.output * creditsMultiplier,
        }
      : null;
  const rateSnapshot: CodexUsageRateSnapshot = {
    catalogDate: CODEX_USAGE_PRICE_CATALOG_DATE,
    model: input.model,
    normalizedModel: model?.id ?? null,
    serviceTier,
    longContext,
    creditsPerMillion: creditRates,
    usdPerMillion: usdRates,
    sourceUrls: [...CODEX_USAGE_PRICE_SOURCE_URLS],
  };
  return estimateCodexUsageWithRateSnapshot(input.usage, rateSnapshot);
}

/** 按 DeepSeek 官方公开单价和请求发生时间估算费用，并把当时费率固化到账本。 */
export function estimateDeepSeekUsage(input: { model: string; usage: TokenUsageBreakdown; occurredAt: string }): CodexUsageEstimate {
  const model = resolveDeepSeekPrice(input.model);
  const occurredAt = Date.parse(input.occurredAt);
  const rate = model && Number.isFinite(occurredAt) ? resolveDeepSeekRate(model, occurredAt) : null;
  const rateSnapshot: CodexUsageRateSnapshot = {
    catalogDate: DEEPSEEK_USAGE_PRICE_CATALOG_DATE,
    model: input.model,
    normalizedModel: model?.id ?? null,
    serviceTier: null,
    longContext: false,
    creditsPerMillion: null,
    // DeepSeek 不单独收取缓存写入费；若运行内核单列缓存写入 token，按未命中输入计价。
    usdPerMillion: rate ? { input: rate.input, cachedInput: rate.cachedInput, cacheWrite: rate.input, output: rate.output } : null,
    sourceUrls: [...DEEPSEEK_USAGE_PRICE_SOURCE_URLS],
  };
  return estimateCodexUsageWithRateSnapshot(input.usage, rateSnapshot);
}

/** 用原始费率快照重算同一轮的增量通知，避免 Zeus 升级后改写历史价格口径。 */
export function estimateCodexUsageWithRateSnapshot(usage: TokenUsageBreakdown, rateSnapshot: CodexUsageRateSnapshot): CodexUsageEstimate {
  const usdRates = rateSnapshot.usdPerMillion;
  const creditRates = rateSnapshot.creditsPerMillion;
  const uncachedInput = calculateUncachedInputTokens(usage);
  const billableTokens = uncachedInput + usage.cachedInputTokens + usage.cacheWriteInputTokens + usage.outputTokens;
  if (!usdRates) {
    return { credits: null, apiEquivalentUsd: null, cacheSavingsUsd: null, pricedTokens: 0, billableTokens, coverage: billableTokens > 0 ? 0 : null, rateSnapshot };
  }
  const usdWritePriced = usage.cacheWriteInputTokens === 0 || usdRates.cacheWrite !== null;
  const apiEquivalentUsd = usdWritePriced
    ? perMillion(uncachedInput * usdRates.input + usage.cachedInputTokens * usdRates.cachedInput + usage.cacheWriteInputTokens * (usdRates.cacheWrite ?? 0) + usage.outputTokens * usdRates.output)
    : null;
  const creditsWritePriced = usage.cacheWriteInputTokens === 0 || creditRates?.cacheWrite !== null;
  const credits =
    creditRates && creditsWritePriced
      ? perMillion(uncachedInput * creditRates.input + usage.cachedInputTokens * creditRates.cachedInput + usage.cacheWriteInputTokens * (creditRates.cacheWrite ?? 0) + usage.outputTokens * creditRates.output)
      : null;
  const pricedTokens = billableTokens - (usdWritePriced ? 0 : usage.cacheWriteInputTokens);
  const cacheSavingsUsd = perMillion(usage.cachedInputTokens * Math.max(0, usdRates.input - usdRates.cachedInput));
  return {
    credits,
    apiEquivalentUsd,
    cacheSavingsUsd,
    pricedTokens,
    billableTokens,
    coverage: billableTokens > 0 ? pricedTokens / billableTokens : null,
    rateSnapshot,
  };
}

function resolvePrice(model: string): CodexModelPrice | null {
  const normalized = model.trim().toLowerCase();
  return prices.find((price) => price.aliases.some((alias) => normalized === alias || normalized.startsWith(`${alias}-20`))) ?? null;
}

function resolveDeepSeekPrice(model: string): DeepSeekModelPrice | null {
  const normalized = model.trim().toLowerCase();
  return deepSeekPrices.find((price) => price.id === normalized) ?? null;
}

function resolveDeepSeekRate(model: DeepSeekModelPrice, occurredAt: number): DeepSeekModelPrice['beforeWindowPricing'] {
  if (occurredAt < deepSeekWindowPricingStartsAt) return model.beforeWindowPricing;
  const hour = new Date(occurredAt).getUTCHours();
  const peak = (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
  return peak ? model.peak : model.offPeak;
}

function perMillion(value: number): number {
  return value / 1_000_000;
}

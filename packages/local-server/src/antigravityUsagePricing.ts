import { aggregateRequestPrices, estimateCodexUsageWithRateSnapshot, unavailableRateSnapshot, type CodexUsageEstimate, type TokenUsageBreakdown } from '@zeus/shared';
import type { CodexUsageLedgerRecord, UpsertCodexUsageLedgerInput } from '@zeus/storage';

/** Google Cloud 全球标准 API 的美元单价快照，每百万 Token 计价。 */
const googlePricesUrl = 'https://cloud.google.com/model-garden/pricing';
/** Claude 在同一渠道的公开费率，缓存写入另按保存时长定价。 */
const partnerPricesUrl = 'https://cloud.google.com/model-garden/partner-models/pricing';
/** 官方页面最后核对日期，随每笔价格一同冻结。 */
const catalogDate = '2026-11-30';

/** 按实际型号、请求日期和输入规模取全球标准等价价格，订阅积分独立结算。 */
export function estimateAntigravityUsage(model: string, usage: TokenUsageBreakdown, at: string, categoriesKnown: boolean): CodexUsageEstimate {
  const snapshot = unavailableRateSnapshot(model);
  const day = at.slice(0, 10);
  const id = model.toLowerCase();
  const partner = id.startsWith('claude-');
  if (partner || id.startsWith('gemini-')) snapshot.sourceUrls = [partner ? partnerPricesUrl : googlePricesUrl];
  if (categoriesKnown) {
    /** 普通输入、缓存读取、输出、缓存写入；未明确写入时长的请求保留缺价。 */
    let rates: [number, number, number, number | null] | undefined;
    if (id === 'gemini-4-neon') rates = [3, 0.15, 15, day >= '2027-01-12' ? 3.75 : null];
    else if (id === 'gemini-4-hydrogen') rates = [1.5, 0.075, 7.5, day >= '2027-01-12' ? 1.875 : null];
    else if (id === 'gemini-4-carbon' || id === 'gemini-4-argon') rates = day < '2026-12-01' ? [2, 0.1, 10, null] : [4, 0.2, 20, null];
    else if (/^gemini-3\.[678]-flash$/u.test(id)) rates = day < '2027-01-01' ? [0.75, 0.075, 3.75, null] : [1.5, 0.15, 7.5, null];
    else if (id === 'gemini-3.1-pro-preview') {
      snapshot.longContext = usage.inputTokens > 200_000;
      rates = snapshot.longContext ? [4, 0.4, 18, null] : [2, 0.2, 12, null];
    } else if (/^claude-sonnet-5[.-]5(?:-(?:thinking|low|medium|high|xhigh|max))*$/u.test(id)) rates = [2, 0.1, 10, null];
    else if (/^claude-opus-5[.-]5(?:-(?:thinking|low|medium|high|xhigh|max))*$/u.test(id)) rates = [4, 0.2, 20, null];
    if (rates) {
      const [input, cachedInput, output, cacheWrite] = rates;
      snapshot.catalogDate = catalogDate;
      snapshot.normalizedModel = model;
      snapshot.usdPerMillion = { input, cachedInput, output, cacheWrite };
    }
  }
  return estimateCodexUsageWithRateSnapshot(usage, snapshot);
}

/** 单日固定单价可按完整轮次折算；阶梯价需要单次请求，部分回执只保留可核对的总数。 */
export function estimateAntigravityTurn(model: string, usage: TokenUsageBreakdown, reported: (keyof TokenUsageBreakdown)[], complete: boolean, startedAt: string | null, occurredAt: string): CodexUsageEstimate {
  const flatPrice =
    complete &&
    model.toLowerCase() !== 'gemini-3.1-pro-preview' &&
    startedAt?.slice(0, 10) === occurredAt.slice(0, 10) &&
    (['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens'] as const).every((field) => reported.includes(field));
  const estimate = estimateAntigravityUsage(model, usage, occurredAt, flatPrice);
  estimate.reportedTokenFields = reported;
  estimate.billableTokens = Math.max(estimate.billableTokens, usage.totalTokens);
  estimate.coverage = estimate.billableTokens ? estimate.pricedTokens / estimate.billableTokens : null;
  return estimate;
}

/** 缺少原生文件时，只修复可由旧账本各项精确还原的输入；被截断的缓存不能按比例分摊。 */
export function repairAntigravityTurn(row: CodexUsageLedgerRecord, startedAt: string | null, backfilledAt: string): UpsertCodexUsageLedgerInput | null {
  const reported = row.estimate.reportedTokenFields;
  if (!row.usageComplete || !reported?.includes('totalTokens') || !reported.includes('outputTokens') || row.estimate.apiEquivalentUsd !== null) return null;
  const inputTokens = row.usage.totalTokens - row.usage.outputTokens;
  if (inputTokens !== row.usage.inputTokens && inputTokens !== row.usage.inputTokens + row.usage.cachedInputTokens + row.usage.cacheWriteInputTokens) return null;
  const usage = { ...row.usage, inputTokens };
  const estimate = estimateAntigravityTurn(row.model, usage, reported, true, startedAt, row.occurredAt);
  if (estimate.apiEquivalentUsd === null && inputTokens === row.usage.inputTokens) return null;
  if (estimate.apiEquivalentUsd !== null) estimate.rateSnapshot.backfilledAt = backfilledAt;
  return { ...row, usage, estimate };
}

/** 已有请求级明细但存在缺价请求时，按补充后的公开费率仅重算缺价项。 */
export function repriceAntigravityRequests(row: CodexUsageLedgerRecord, backfilledAt: string): UpsertCodexUsageLedgerInput | null {
  const requests = row.estimate.requests;
  if (!requests?.length) return null;
  let updated = false;
  const nextRequests = requests.map((request) => {
    if (request.estimate.apiEquivalentUsd !== null || !request.usage.totalTokens) return request;
    const model = request.estimate.rateSnapshot.model || row.model;
    const estimate = estimateAntigravityUsage(model, request.usage, request.startedAt ?? request.occurredAt, Boolean(model));
    if (estimate.apiEquivalentUsd === null) return request;
    estimate.rateSnapshot.backfilledAt = backfilledAt;
    updated = true;
    return { ...request, estimate };
  });
  if (!updated) return null;
  return {
    ...row,
    estimate: {
      ...aggregateRequestPrices(nextRequests),
      ...(row.estimate.reportedTokenFields ? { reportedTokenFields: row.estimate.reportedTokenFields } : {}),
    },
  };
}

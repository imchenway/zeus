import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  formatCodexCredits,
  formatRelativeQuotaReset,
  groupOfficialRateWindows,
  hasPositiveCodexCredits,
  isCodexSubscriptionUsage,
  officialQuotaRemainingTone,
  type CodexOfficialRateWindow,
  type UsageOverviewSnapshot,
  type UsageProviderSummary,
} from '@zeus/shared';
import type { DashboardClient } from './apiClient.js';
import { CachedQuery } from './cachedQuery.js';
import { ModelProviderBadge } from './modelProviderAppearance.js';

type Language = 'zh-CN' | 'en-US';
type QuotaClient = Pick<DashboardClient, 'loadUsageOverview' | 'subscribeEvents'>;

/** 复用菜单栏已缓存的本机用量快照，确保下拉框首次打开即可零延迟显示额度。 */
const snapshotStorageKey = 'zeus.menu-bar-usage.snapshot';

interface ModelProviderQuotaContextValue {
  providers: ReadonlyMap<string, UsageProviderSummary>;
  refresh: () => void;
}

const emptyProviders: ReadonlyMap<string, UsageProviderSummary> = new Map();
const quotaContext = createContext<ModelProviderQuotaContextValue>({ providers: emptyProviders, refresh: () => undefined });

function readCachedSnapshot(): UsageOverviewSnapshot | null {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(snapshotStorageKey) ?? 'null');
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as UsageOverviewSnapshot).providers)) return null;
    return parsed as UsageOverviewSnapshot;
  } catch {
    return null;
  }
}

function indexProviders(snapshot: UsageOverviewSnapshot | null): ReadonlyMap<string, UsageProviderSummary> {
  if (!snapshot?.providers.length) return emptyProviders;
  const map = new Map<string, UsageProviderSummary>();
  for (const provider of snapshot.providers) {
    if (provider.deleted) continue;
    map.set(provider.sourceId, provider);
    if (!map.has(provider.providerId)) map.set(provider.providerId, provider);
  }
  return map;
}

function hasOfficialQuota(provider: UsageProviderSummary | undefined): provider is UsageProviderSummary {
  if (!provider) return false;
  if (provider.rateLimitWindows.length > 0) return true;
  if (provider.kiloAccount && (provider.kiloAccount.balanceUsd !== null || provider.kiloAccount.pass !== null)) return true;
  return false;
}

/** 共享官方额度缓存；不阻塞冷启动，首次展开模型下拉或收到用量事件时静默刷新。 */
export function ModelProviderQuotaScope({ client, children }: { client: QuotaClient; children: ReactNode }) {
  const [cached, setCached] = useState<UsageOverviewSnapshot | null>(() => (typeof window === 'undefined' ? null : readCachedSnapshot()));
  const query = useMemo(() => new CachedQuery<UsageOverviewSnapshot>(() => client.loadUsageOverview('if-stale'), 30_000), [client]);
  const { value } = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot);

  const refresh = useCallback(() => {
    void query.load().catch(() => undefined);
  }, [query]);

  useEffect(() => {
    const unsubscribe = client.subscribeEvents(
      (event) => {
        if (event.type !== 'usage.changed' && event.type !== 'codex.usage.changed') return;
        query.invalidate();
      },
      () => undefined,
    );
    const onStorage = (event: StorageEvent) => {
      if (event.key === snapshotStorageKey) setCached(readCachedSnapshot());
    };
    window.addEventListener('storage', onStorage);
    return () => {
      unsubscribe();
      window.removeEventListener('storage', onStorage);
    };
  }, [client, query]);

  const providers = useMemo(() => indexProviders(value ?? cached), [cached, value]);
  const contextValue = useMemo(() => ({ providers, refresh }), [providers, refresh]);
  return <quotaContext.Provider value={contextValue}>{children}</quotaContext.Provider>;
}

function shortQuotaProviderName(provider: UsageProviderSummary): string {
  const raw = provider.name?.trim() || provider.providerId;
  return raw.replace(/^Google\s+Antigravity$/iu, 'Antigravity');
}

function isCodexQuotaWindow(window: CodexOfficialRateWindow): boolean {
  return window.limitId?.toLowerCase() === 'codex' || window.limitName?.toLowerCase() === 'codex';
}

function shortPoolName(name: string): string {
  if (/gemini/iu.test(name)) return 'Gemini';
  if (/claude/iu.test(name)) return 'Claude';
  return name;
}

function shortDurationLabel(window: CodexOfficialRateWindow, language: Language): string {
  const zh = language === 'zh-CN';
  if (!window.windowDurationMins) return window.kind === 'primary' ? (zh ? '主' : '1st') : zh ? '次' : '2nd';
  if (window.windowDurationMins >= 1_440) {
    const days = Math.round(window.windowDurationMins / 1_440);
    return zh ? `${days}日` : `${days}d`;
  }
  const hours = Math.round(window.windowDurationMins / 60);
  return `${hours}h`;
}

function formatUsd(amount: number, language: Language): string {
  return new Intl.NumberFormat(language, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(amount);
}

function QuotaRing({ percent, tone }: { percent: number; tone?: 'danger' | 'warn' }) {
  const radius = 4.4;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percent));
  const offset = circumference * (1 - clamped / 100);
  return (
    <svg className="zeus-select-quota-ring" data-tone={tone ?? 'ok'} viewBox="0 0 12 12" aria-hidden="true">
      <circle className="zeus-select-quota-ring-track" cx="6" cy="6" r={radius} />
      <circle className="zeus-select-quota-ring-fill" cx="6" cy="6" r={radius} strokeDasharray={circumference.toFixed(1)} strokeDashoffset={offset.toFixed(1)} />
    </svg>
  );
}

/** 模型下拉最底部的只读官方额度条；无官方额度时保持安静不占位。 */
export function ModelProviderQuotaFooter(props: { sourceId?: string; fallbackSourceId?: string; language: Language; open: boolean }) {
  const { providers, refresh } = useContext(quotaContext);
  const zh = props.language === 'zh-CN';

  useEffect(() => {
    if (props.open) refresh();
  }, [props.open, refresh]);

  const direct = props.sourceId ? providers.get(props.sourceId) : undefined;
  const fallback = props.fallbackSourceId ? providers.get(props.fallbackSourceId) : undefined;
  const provider = hasOfficialQuota(direct) ? direct : hasOfficialQuota(fallback) ? fallback : undefined;
  if (!provider) return null;

  const displayName = shortQuotaProviderName(provider);

  if (provider.kiloAccount) {
    const { balanceUsd, pass } = provider.kiloAccount;
    const total = pass ? pass.currentPeriodBaseCreditsUsd + pass.currentPeriodBonusCreditsUsd : 0;
    const remaining = pass ? Math.max(0, total - pass.currentPeriodUsageUsd) : null;
    const passPct = remaining !== null && total > 0 ? Math.min(100, Math.round((remaining / total) * 100)) : null;
    if (balanceUsd === null && passPct === null) return null;
    const tone = passPct !== null ? officialQuotaRemainingTone(passPct) : undefined;
    const passTooltip = pass && remaining !== null ? `Kilo Pass ${formatUsd(remaining, props.language)} / ${formatUsd(total, props.language)}` : undefined;
    return (
      <span className="zeus-select-quota-footer" role="status" aria-label={`${displayName} ${zh ? '官方额度' : 'quota'}`}>
        <span className="zeus-select-quota-who">
          <ModelProviderBadge sourceId={provider.sourceId} sourceName={displayName} />
          <span>{displayName}</span>
        </span>
        <span className="zeus-select-quota-pools">
          {balanceUsd !== null ? (
            <span className="zeus-select-quota-cell">
              <span className="zeus-select-quota-k">{zh ? '余额' : 'Bal'}</span>
              <span className="zeus-select-quota-v">{formatUsd(balanceUsd, props.language)}</span>
            </span>
          ) : null}
          {balanceUsd !== null && passPct !== null ? <span className="zeus-select-quota-sep" aria-hidden="true" /> : null}
          {passPct !== null ? (
            <span className="zeus-select-quota-cell" data-icon-tooltip={passTooltip}>
              <span className="zeus-select-quota-k">Pass</span>
              <QuotaRing percent={passPct} tone={tone} />
              <span className="zeus-select-quota-v" data-tone={tone ?? 'ok'}>
                {passPct}%
              </span>
            </span>
          ) : null}
        </span>
      </span>
    );
  }

  const orderedGroups = groupOfficialRateWindows(provider.rateLimitWindows);
  if (provider.providerId === 'codex') {
    const codexIndex = orderedGroups.findIndex(([, windows]) => isCodexQuotaWindow(windows[0]!));
    if (codexIndex > 0) orderedGroups.unshift(...orderedGroups.splice(codexIndex, 1));
  }
  const visibleGroups = orderedGroups.slice(0, 2);
  const showCredits = isCodexSubscriptionUsage(provider) && provider.officialState === 'available' && hasPositiveCodexCredits(provider.officialCreditBalance);
  const showPoolNames = visibleGroups.length > 1;

  return (
    <span className="zeus-select-quota-footer" role="status" aria-label={`${displayName} ${zh ? '剩余额度' : 'remaining quota'}`}>
      <span className="zeus-select-quota-who">
        <ModelProviderBadge sourceId={provider.sourceId} sourceName={displayName} />
        <span>{displayName}</span>
      </span>
      <span className="zeus-select-quota-pools">
        {visibleGroups.map(([id, windows], groupIndex) => {
          const fullName = windows[0]?.limitName || id || displayName;
          const orderedWindows =
            provider.providerId === 'antigravity'
              ? [...windows].sort((left, right) => (right.windowDurationMins ?? -1) - (left.windowDurationMins ?? -1))
              : windows;
          return (
            <Fragment key={id}>
              {groupIndex > 0 ? <span className="zeus-select-quota-sep" aria-hidden="true" /> : null}
              <span className="zeus-select-quota-group">
                {showPoolNames ? <span className="zeus-select-quota-gname">{shortPoolName(fullName)}</span> : null}
                {orderedWindows.slice(0, 2).map((item, windowIndex) => {
                  const pct = Math.max(0, Math.min(100, Math.round(item.remainingPercent)));
                  const tone = officialQuotaRemainingTone(item.remainingPercent);
                  const duration = shortDurationLabel(item, props.language);
                  const resetText = item.resetsAt ? formatRelativeQuotaReset(item.resetsAt, props.language) : zh ? '满额可用' : 'Full';
                  const tooltip = `${fullName} · ${duration} · ${pct}% · ${resetText}`;
                  return (
                    <span className="zeus-select-quota-cell" key={`${item.kind}-${windowIndex}`} data-icon-tooltip={tooltip}>
                      <span className="zeus-select-quota-k">{duration}</span>
                      <QuotaRing percent={pct} tone={tone} />
                      <span className="zeus-select-quota-v" data-tone={tone ?? 'ok'}>
                        {pct}%
                      </span>
                    </span>
                  );
                })}
              </span>
            </Fragment>
          );
        })}
        {showCredits ? (
          <>
            <span className="zeus-select-quota-sep" aria-hidden="true" />
            <span className="zeus-select-quota-cell">
              <span className="zeus-select-quota-k">{zh ? '点数' : 'Credits'}</span>
              <span className="zeus-select-quota-v">{formatCodexCredits(provider.officialCreditBalance, props.language)}</span>
            </span>
          </>
        ) : null}
      </span>
    </span>
  );
}

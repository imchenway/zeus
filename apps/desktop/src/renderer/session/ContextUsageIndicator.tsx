import { useMotionPresence } from '../ui/useMotionPresence.js';
import { useNativeViewportOverlay } from '../ui/nativeViewport.js';
import { type CSSProperties, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { NativeUnifiedUsageSnapshot } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { formatTokenCount } from './tokenUsageFormat.js';

type ContextUsageSeverity = 'unavailable' | 'normal' | 'warning' | 'danger';

/** 显示真实上下文占用，容量与使用量共用名称和值的列表格式。 */
export function ContextUsageIndicator(props: {
  /** 下一轮选择的容量，独立于真实使用量。 */ contextCapacityTokens?: number | null;
  contextCapacityEvidence?: import('@zeus/shared').ContextCapacityEvidence | null;
  /** 当前选中的模型身份及目录已知窗口，用于在切换模型时立即对齐上下文状态。 */
  selectedModel?: { sourceId?: string | null; model: string; contextWindow?: number | null } | null;
  unifiedUsage: NativeUnifiedUsageSnapshot | null;
  language: SessionUiLanguage;
}) {
  const tooltipId = `session-context-usage-${useId().replaceAll(':', '')}`;
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  /** 上下文占用恢复即时查看，鼠标移入或获得焦点时直接展开。 */
  const [tooltipOpen, setTooltipOpen] = useState(false);
  /** 鼠标移开后平滑退出，并且不把最后位置重置到页面左上角。 */
  const { ref: tooltipRef, present: tooltipPresent } = useMotionPresence<HTMLSpanElement>(tooltipOpen);
  useNativeViewportOverlay(tooltipRef, tooltipPresent);
  const [tooltipPosition, setTooltipPosition] = useState<{ left: number; top: number } | null>(null);
  // 优先消费服务端按当前运行分段投影的实时上下文占用；仅在旧快照缺少该字段时回退到 latestModelRequest。
  const hasSegmentContext = Boolean(props.unifiedUsage && props.unifiedUsage.currentContext !== undefined);
  const currentContext = props.unifiedUsage?.currentContext ?? null;
  const latestRequest = props.unifiedUsage?.latestModelRequest ?? null;
  const observedContext = hasSegmentContext
    ? currentContext
    : latestRequest && latestRequest.totalTokens !== null && latestRequest.contextWindow !== null && latestRequest.contextWindow > 0
      ? {
          usedTokens: latestRequest.totalTokens,
          contextWindow: latestRequest.contextWindow,
          modelId: latestRequest.modelId,
          sourceId: null,
          observedAt: latestRequest.occurredAt,
        }
      : null;
  /** 切换模型后，上一轮旧模型的上下文占用不再代表新模型窗口，待新模型回复后刷新。 */
  const modelChanged = Boolean(
    props.selectedModel &&
    observedContext &&
    (observedContext.modelId !== props.selectedModel.model || (observedContext.sourceId !== null && props.selectedModel.sourceId != null && observedContext.sourceId !== props.selectedModel.sourceId)),
  );
  /** 所选容量变更后，旧请求的窗口只属于上一轮，不能继续充当当前值。 */
  const evidence = props.unifiedUsage?.contextCapacityEvidence !== undefined ? props.unifiedUsage.contextCapacityEvidence : props.contextCapacityEvidence;
  const pending = modelChanged || (evidence ? evidence.contextCapacityTokens !== (props.contextCapacityTokens ?? null) || !observedContext || observedContext.observedAt < evidence.observedAt : props.contextCapacityTokens != null);
  const used = pending ? null : (observedContext?.usedTokens ?? null);
  const capacity = pending ? null : (observedContext?.contextWindow ?? null);
  const available = used !== null && capacity !== null && capacity > 0;
  const ratio = available ? used / capacity : null;
  const rawEstimate = props.unifiedUsage?.preflightEstimate ?? null;
  const estimate = rawEstimate && (!props.selectedModel || rawEstimate.modelId === props.selectedModel.model) ? rawEstimate : null;
  const compaction = modelChanged ? null : (props.unifiedUsage?.latestContextCompaction ?? null);
  const progress = ratio === null ? 0 : Math.min(100, Math.max(0, ratio * 100));
  const severity = contextUsageSeverity(ratio);
  const copy = contextUsageCopy(props.language, used, capacity, ratio, severity, estimate?.estimatedHeadroomTokens ?? null, compaction?.status ?? null, modelChanged);
  /** 所选容量复用使用量的紧凑数字格式，精确值保留在说明中。 */
  const selectedCapacity = props.contextCapacityTokens == null ? null : formatTokenCount(props.contextCapacityTokens, props.language);
  /** 默认容量下若目录已知当前模型窗口，一并标出默认窗口，切换模型时立即可见。 */
  const defaultModelCapacity = props.contextCapacityTokens == null && props.selectedModel?.contextWindow != null && props.selectedModel.contextWindow > 0 ? formatTokenCount(props.selectedModel.contextWindow, props.language) : null;
  const selectedCapacityLabel = selectedCapacity
    ? `${selectedCapacity.compact} Token`
    : defaultModelCapacity
      ? props.language === 'zh-CN'
        ? `默认（${defaultModelCapacity.compact} Token）`
        : `Default (${defaultModelCapacity.compact} Token)`
      : props.language === 'zh-CN'
        ? '默认'
        : 'Default';
  const selectedCapacityTooltip = selectedCapacity ? `${selectedCapacity.exact} Token` : defaultModelCapacity ? `${defaultModelCapacity.exact} Token` : undefined;
  /** 引擎回报的容量使用相同数字格式与单位。 */
  const engineCapacity = capacity === null ? null : formatTokenCount(capacity, props.language);

  useLayoutEffect(() => {
    if (!tooltipOpen) {
      return;
    }
    const position = (): void => {
      const indicator = indicatorRef.current;
      const tooltip = tooltipRef.current;
      if (!indicator || !tooltip) return;
      const indicatorRect = indicator.getBoundingClientRect();
      const tooltipRect = tooltip.getBoundingClientRect();
      const margin = 8;
      const gap = 8;
      const left = Math.max(margin, Math.min(indicatorRect.right - tooltipRect.width, window.innerWidth - tooltipRect.width - margin));
      const above = indicatorRect.top - tooltipRect.height - gap;
      const below = indicatorRect.bottom + gap;
      const top = above >= margin ? above : Math.max(margin, Math.min(below, window.innerHeight - tooltipRect.height - margin));
      setTooltipPosition({ left, top });
    };
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [capacity, compaction?.status, defaultModelCapacity?.compact, estimate?.estimatedHeadroomTokens, modelChanged, props.contextCapacityTokens, props.language, tooltipOpen, used]);

  const tooltip = (
    <span
      ref={tooltipRef}
      id={tooltipId}
      className="session-context-usage-tooltip"
      role="tooltip"
      data-motion-surface="popover"
      data-motion-state={tooltipOpen ? 'open' : 'closing'}
      aria-hidden={!tooltipOpen}
      style={contextUsageTooltipPositionStyle(tooltipPosition)}
    >
      <strong aria-hidden="true">{copy.title}</strong>
      {/* 容量与占用明细共用普通字重的标题列和右对齐的值列。 */}
      <dl>
        <div>
          <dt>{props.language === 'zh-CN' ? '所选容量' : 'Selected capacity'}</dt>
          <dd data-icon-tooltip={selectedCapacityTooltip}>{selectedCapacityLabel}</dd>
        </div>
        {available && engineCapacity ? (
          <div>
            <dt>{props.language === 'zh-CN' ? '引擎回报的可用空间' : 'Engine usable window'}</dt>
            <dd data-icon-tooltip={`${engineCapacity.exact} Token`}>{engineCapacity.compact} Token</dd>
          </div>
        ) : null}
        {available ? (
          <>
            <div>
              <dt>{copy.percentageLabel}</dt>
              <dd>{copy.percentage}</dd>
            </div>
            <div>
              <dt>{copy.usedLabel}</dt>
              <dd data-icon-tooltip={copy.usedTitle}>{copy.used}</dd>
            </div>
            <div>
              <dt>{copy.remainingLabel}</dt>
              <dd data-icon-tooltip={copy.remainingTitle}>{copy.remaining}</dd>
            </div>
          </>
        ) : null}
        {copy.estimatedHeadroom ? (
          <div>
            <dt>{copy.estimatedHeadroomLabel}</dt>
            <dd data-icon-tooltip={copy.estimatedHeadroomTitle}>{copy.estimatedHeadroom}</dd>
          </div>
        ) : null}
        {copy.compaction ? (
          <div>
            <dt>{copy.compactionLabel}</dt>
            <dd>{copy.compaction}</dd>
          </div>
        ) : null}
      </dl>
      {available && props.contextCapacityTokens != null && capacity !== props.contextCapacityTokens ? (
        <small>{props.language === 'zh-CN' ? '引擎回报的可用空间已扣除引擎保留空间。' : 'The engine usable window excludes reserved space.'}</small>
      ) : null}
      {!available && !copy.estimatedHeadroom && !copy.compaction ? <span>{copy.empty}</span> : null}
      {copy.risk ? <small>{copy.risk}</small> : null}
    </span>
  );

  return (
    <span
      ref={indicatorRef}
      className="session-context-usage-indicator"
      data-available={available ? 'true' : 'false'}
      data-severity={severity}
      tabIndex={0}
      role="img"
      aria-label={copy.accessibleLabel}
      aria-describedby={tooltipOpen ? tooltipId : undefined}
      onPointerEnter={() => setTooltipOpen(true)}
      onPointerLeave={(event) => {
        if (document.activeElement !== event.currentTarget) setTooltipOpen(false);
      }}
      onFocus={() => setTooltipOpen(true)}
      onBlur={() => setTooltipOpen(false)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setTooltipOpen(false);
        }
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle className="session-context-usage-track" cx="12" cy="12" r="8.5" />
        <circle className="session-context-usage-value" cx="12" cy="12" r="8.5" pathLength="100" strokeDasharray={`${progress} 100`} />
        <circle className="session-context-usage-core" cx="12" cy="12" r="1.7" />
      </svg>
      {tooltipPresent && typeof document !== 'undefined' && document.body ? createPortal(<span className={contextUsagePortalClassName(indicatorRef.current)}>{tooltip}</span>, document.body) : null}
    </span>
  );
}

function contextUsageTooltipPositionStyle(position: { left: number; top: number } | null): CSSProperties {
  return position ? { left: position.left, top: position.top } : { left: 0, top: 0, visibility: 'hidden' };
}

function contextUsagePortalClassName(indicator: HTMLElement | null): string {
  const app = indicator?.closest('.session-codex-parity-v1') ?? document.querySelector('.macos-ai-app.zeus-shell');
  const theme = app?.classList.contains('theme-dark') ? 'theme-dark' : app?.classList.contains('theme-light') ? 'theme-light' : 'theme-system';
  return `macos-ai-app session-context-usage-tooltip-portal session-codex-parity-v1 ${theme}`;
}

function contextUsageSeverity(ratio: number | null): ContextUsageSeverity {
  if (ratio === null) return 'unavailable';
  if (ratio >= 0.9) return 'danger';
  if (ratio >= 0.75) return 'warning';
  return 'normal';
}

function contextUsageCopy(
  language: SessionUiLanguage,
  used: number | null,
  capacity: number | null,
  ratio: number | null,
  severity: ContextUsageSeverity,
  estimatedHeadroomTokens: number | null,
  compactionStatus: 'in_progress' | 'completed' | 'failed' | null,
  modelChanged: boolean,
) {
  const zh = language === 'zh-CN';
  const title = zh ? '上下文占用' : 'Context usage';
  const estimatedHeadroom = estimatedHeadroomTokens === null ? '' : `${estimatedHeadroomTokens < 0 ? '-' : ''}${formatTokenCount(Math.abs(estimatedHeadroomTokens), language).compact} Token`;
  const estimatedHeadroomExact = estimatedHeadroomTokens === null ? '' : `${new Intl.NumberFormat(language).format(estimatedHeadroomTokens)} Token (${zh ? '估算' : 'estimated'})`;
  const compaction =
    compactionStatus === 'in_progress' ? (zh ? '压缩中' : 'Compacting') : compactionStatus === 'completed' ? (zh ? '最近一次已完成' : 'Latest completed') : compactionStatus === 'failed' ? (zh ? '最近一次失败' : 'Latest failed') : '';
  if (used === null || capacity === null || capacity <= 0 || ratio === null) {
    const empty = modelChanged
      ? zh
        ? '已切换模型，收到新模型回复后显示上下文用量。'
        : 'Model switched. Context usage appears after the next response.'
      : zh
        ? '收到首次回复后显示模型报告的用量。'
        : 'Usage reported by the model appears after the first response.';
    const estimateAccessible = estimatedHeadroom ? `；${zh ? '下一请求估算安全余量' : 'Estimated next-request safe headroom'} ${estimatedHeadroomExact}` : '';
    const compactionAccessible = compaction ? `；${zh ? '压缩状态' : 'Compaction status'} ${compaction}` : '';
    return {
      title,
      accessibleLabel: `${title}：${empty}${estimateAccessible}${compactionAccessible}`,
      percentageLabel: '',
      percentage: '',
      usedLabel: '',
      used: '',
      usedTitle: '',
      remainingLabel: '',
      remaining: '',
      remainingTitle: '',
      estimatedHeadroomLabel: zh ? '下次请求可用容量（估算）' : 'Available capacity for the next request (estimated)',
      estimatedHeadroom,
      estimatedHeadroomTitle: estimatedHeadroomExact,
      compactionLabel: zh ? '压缩状态' : 'Compaction status',
      compaction,
      empty,
      risk:
        estimatedHeadroomTokens !== null && estimatedHeadroomTokens < 0
          ? zh
            ? '对话长度预计接近模型上限，发送前将先整理较早的内容。'
            : 'The conversation is estimated to be near the model’s limit. Earlier content will be summarized before sending.'
          : null,
    };
  }

  const percentage = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(Math.max(0, ratio));
  const usedTokens = formatTokenCount(Math.max(0, used), language);
  const capacityTokens = formatTokenCount(Math.max(0, capacity), language);
  const remainingTokens = formatTokenCount(Math.max(0, capacity - used), language);
  const risk =
    estimatedHeadroomTokens !== null && estimatedHeadroomTokens < 0
      ? zh
        ? '下一条请求预计接近模型的长度上限，发送前将先整理较早的对话内容。'
        : 'The next request is estimated to be near the model’s length limit. Earlier conversation content will be summarized before sending.'
      : severity === 'danger'
        ? zh
          ? '上下文接近上限'
          : 'Context is near its limit'
        : severity === 'warning'
          ? zh
            ? '上下文占用较高'
            : 'Context usage is high'
          : null;
  // 可见文本用 K/M 紧凑单位，精确位数只留在无障碍标签与悬停标题里，避免长数字撑破气泡。
  const usedDetail = `${usedTokens.compact} / ${capacityTokens.compact} Token`;
  const usedDetailExact = `${usedTokens.exact} / ${capacityTokens.exact} Token`;
  const remainingDetail = `${remainingTokens.compact} Token`;
  const remainingDetailExact = `${remainingTokens.exact} Token`;
  const estimateAccessible = estimatedHeadroom ? `；${zh ? '下一请求估算安全余量' : 'Estimated next-request safe headroom'} ${estimatedHeadroomExact}` : '';
  const compactionAccessible = compaction ? `；${zh ? '压缩状态' : 'Compaction status'} ${compaction}` : '';
  const accessibleLabel = `${title}：${percentage}；${zh ? '已用' : 'Used'} ${usedDetailExact}；${zh ? '剩余' : 'Remaining'} ${remainingDetailExact}${estimateAccessible}${compactionAccessible}${risk ? `；${risk}` : ''}`;

  return {
    title,
    accessibleLabel,
    percentageLabel: zh ? '占用' : 'Usage',
    percentage,
    usedLabel: zh ? '已用 / 容量' : 'Used / capacity',
    used: usedDetail,
    usedTitle: usedDetailExact,
    remainingLabel: zh ? '剩余' : 'Remaining',
    remaining: remainingDetail,
    remainingTitle: remainingDetailExact,
    estimatedHeadroomLabel: zh ? '下次请求可用容量（估算）' : 'Available capacity for the next request (estimated)',
    estimatedHeadroom,
    estimatedHeadroomTitle: estimatedHeadroomExact,
    compactionLabel: zh ? '压缩状态' : 'Compaction status',
    compaction,
    empty: '',
    risk,
  };
}

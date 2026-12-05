import type { ConversationInformation } from '@zeus/shared';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { InfoIcon as Info } from '@phosphor-icons/react/dist/csr/Info';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { CheckIcon as Check } from '@phosphor-icons/react/dist/csr/Check';
import { CopyIcon as Copy } from '@phosphor-icons/react/dist/csr/Copy';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { PopoverSurface } from '../ui/MotionPresence.js';
import { resolveInlineApplicationError } from '../ui/ApplicationErrorDialog.js';
import type { NativeRuntimeDetailsSnapshot, NativeRuntimeFact } from './sessionTypes.js';
import { copyText } from '../ui/clipboard.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { formatRuntimeCosts, formatTokenCount } from './tokenUsageFormat.js';
import { SessionModelUsageTable, UsageFigure } from './SessionModelUsageTable.js';
import { Button } from '../ui/Button.js';
import { InlineNotice, NoticeActionButton } from '../ui/InlineNotice.js';

/** 主会话和智能体共用信息浮层，环境字段保留各自已有的入口。 */
interface RuntimeDetailsProps {
  /** 已有实时指标不需要等待浮层补载。 */
  runtime: NativeRuntimeDetailsSnapshot;
  /** 显示语言。 */
  language: SessionUiLanguage;
  /** 决定累计指标名称与智能体环境补充。 */
  scope: 'session' | 'subagent';
  /** 完整费用与使用记录只在打开后读取。 */
  onLoadInformation?: (signal: AbortSignal) => Promise<ConversationInformation>;
  /** 智能体历史已经读取时直接复用其工具事实。 */
  resources?: ConversationInformation['resources'];
}

/** 原生浮层不参与正文排版，关闭、外部点击与 Esc 由浏览器统一处理。 */
export function RuntimeDetails(props: RuntimeDetailsProps) {
  /** 每个工作面的锚点独立，避免抽屉和底层页面互相定位。 */
  const id = useId();
  /** 锚点名称只使用 React 身份，不包含业务路径。 */
  const anchor = `--session-information-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  /** 浮层展开状态控制按需读取与无障碍状态。 */
  const [open, setOpen] = useState(false);
  /** 只保存当前挂载会话的完整明细。 */
  const [information, setInformation] = useState<ConversationInformation | null>(null);
  /** 失败事实由共享错误组件展示。 */
  const [error, setError] = useState<unknown>(null);
  /** 重试只重读浮层，不重建正文。 */
  const [reload, setReload] = useState(0);
  /** 最新读取入口不让每次文本增量重新触发请求。 */
  const loadRef = useRef(props.onLoadInformation);
  useEffect(() => {
    loadRef.current = props.onLoadInformation;
  });
  /** 请求完成或工具数量变化时，已打开的明细重新核对。 */
  const thread = props.runtime.environment.nativeSessionId;
  const revision = JSON.stringify([
    thread.state === 'available' ? thread.value : null,
    numberFact(props.runtime.usage.totalTokens),
    props.runtime.usage.costs,
    numberFact(props.runtime.usage.priceCoverage),
    props.runtime.usage.historyComplete,
    numberFact(props.runtime.usage.cacheHitRate),
    numberFact(props.runtime.performance.latestOutputTokensPerSecond),
    numberFact(props.runtime.activity.modelRequestCount),
    numberFact(props.runtime.activity.toolOrCommandCount),
  ]);
  useEffect(() => {
    if (!open || !loadRef.current) return;
    /** 关闭和切换后不让旧结果回写新会话。 */
    const abort = new AbortController();
    // 同一会话刷新期间保留已读明细，避免列表短暂清空和浮层高度跳动。
    setError(null);
    void loadRef
      .current(abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setInformation(value);
      })
      .catch((cause: unknown) => {
        if (!abort.signal.aborted) setError(cause);
      });
    return () => abort.abort();
  }, [open, revision, reload]);
  /** 所有标签共用同一语言分支。 */
  const zh = props.language === 'zh-CN';
  /** 主入口只显示图标，名称保留给悬浮提示与读屏。 */
  const title = zh ? '会话信息' : 'Conversation information';
  /** 价格合计沿用已有币种与历史完整性口径。 */
  const costs = props.runtime.usage.costs?.length ? props.runtime.usage.costs : props.runtime.usage.apiEquivalentUsd.state === 'available' ? [{ currency: 'USD', amount: props.runtime.usage.apiEquivalentUsd.value }] : [];
  /** 无金额时用计价覆盖率区分未计价和暂无费用数据。 */
  const coverage = numberFact(props.runtime.usage.priceCoverage);
  const unpriced = coverage !== null && coverage < 1;
  /** 模型明细与会话合计取自同一响应，避免刷新时混入新旧两套数字；没有用量和费用的模型不占行。 */
  const usedModels = information?.modelUsage?.models.filter((model) => Boolean(model.totalTokens) || model.costs.length > 0) ?? [];
  const modelUsage = information?.modelUsage && usedModels.length > 1 ? { ...information.modelUsage, models: usedModels } : null;
  /** 缓存命中率同时用于数字和进度条。 */
  const cacheHitRate = numberFact(props.runtime.usage.cacheHitRate);
  const outputRate = numberFact(props.runtime.performance.latestOutputTokensPerSecond);
  /** 明细区只显示当前会话可确认的使用记录。 */
  const resources = information?.resources ?? props.resources;
  /** 按当前线程取原生文件；模型切换期间保留各自的文件身份。 */
  const file = information?.nativeSessionFile;
  const filePath: NativeRuntimeFact<string> = file && thread.state === 'available' && file.sessionId === thread.value ? { state: 'available', value: file.path } : props.runtime.environment.nativeSessionPath;
  /** 浮层和快照刷新不同步时，同一线程只展示一次。 */
  const historicalFiles = information?.historicalSessionFiles?.filter((file) => thread.state !== 'available' || file.sessionId !== thread.value);
  /** 明细未返回前资源项显示读取中。 */
  const resourcesLoading = Boolean(props.onLoadInformation && !information && !error);
  /** 简短提示同时供鼠标和键盘读取。 */
  const tokenHint = `${zh ? '累计输入' : 'Total input'}: ${tokenText(props.runtime.usage.inputTokens, props.language, false)}\n${zh ? '累计输出' : 'Total output'}: ${tokenText(props.runtime.usage.outputTokens, props.language, false)}`;
  /** 未完成读取时不将缺失明细显示成零费用。 */
  const costHint = information
    ? costBreakdownText(information.cost, props.language)
    : zh
      ? error
        ? '费用明细读取失败'
        : props.onLoadInformation
          ? '正在读取费用明细…'
          : '暂无费用明细'
      : error
        ? 'Cost details could not be loaded'
        : props.onLoadInformation
          ? 'Loading cost details…'
          : 'Cost details unavailable';
  return (
    <>
      <Button unstyled type="button" className="session-information-trigger" aria-label={title} aria-haspopup="dialog" aria-expanded={open} aria-controls={id} data-icon-tooltip={title} popoverTarget={id} style={{ anchorName: anchor }}>
        <Info aria-hidden="true" />
      </Button>
      <PopoverSurface
        id={id}
        popover="auto"
        role="dialog"
        aria-labelledby={`${id}-title`}
        className="session-information-popover"
        data-by-model={modelUsage ? true : undefined}
        style={{ positionAnchor: anchor }}
        onToggle={(event) => setOpen(event.currentTarget.matches(':popover-open'))}
      >
        <header>
          <strong id={`${id}-title`}>{title}</strong>
          <Button unstyled type="button" popoverTarget={id} popoverTargetAction="hide" aria-label={zh ? '关闭会话信息' : 'Close conversation information'} data-icon-tooltip={zh ? '关闭' : 'Close'}>
            <X aria-hidden="true" />
          </Button>
        </header>
        {modelUsage ? (
          <SessionModelUsageTable usage={modelUsage} language={props.language} costHint={costHint} />
        ) : (
          <dl className="session-information-metrics">
            <RuntimeUsageRow
              label={props.scope === 'subagent' ? (zh ? '智能体累计 Token' : 'Agent tokens') : zh ? '累计 Token' : 'Session tokens'}
              value={<UsageFigure text={tokenText(props.runtime.usage.totalTokens, props.language)} />}
              hint={tokenHint}
            />
            <RuntimeUsageRow label={zh ? '估算费用' : 'Estimated cost'} value={costs.length ? formatRuntimeCosts(costs, props.language) : unpriced ? (zh ? '未计价' : 'Unpriced') : '—'} hint={costHint} />
            <RuntimeUsageRow label={zh ? '输出速率' : 'Output rate'} value={outputRate === null ? '—' : <UsageFigure text={new Intl.NumberFormat(props.language, { maximumFractionDigits: 1 }).format(outputRate)} unit="t/s" />} />
            <RuntimeUsageRow
              label={zh ? '缓存命中率' : 'Cache hit rate'}
              value={cacheHitRate === null ? '—' : <UsageFigure text={new Intl.NumberFormat(props.language, { style: 'percent', maximumFractionDigits: 1 }).format(cacheHitRate)} />}
              meter={cacheHitRate}
            />
          </dl>
        )}
        <dl className="session-information-identities">
          <RuntimeUsageRow
            label={zh ? '线程 ID' : 'Thread ID'}
            value={<RuntimeCode fact={props.runtime.environment.nativeSessionId} language={props.language} copyLabel={zh ? '复制线程 ID' : 'Copy thread ID'} copiedLabel={zh ? '线程 ID 已复制' : 'Thread ID copied'} />}
          />
          <RuntimeSessionFileRow fact={filePath} language={props.language} />
          {historicalFiles?.map(({ sessionId, path }) => (
            <RuntimeSessionFileRow key={`${sessionId}:${path}`} fact={{ state: 'available', value: path }} language={props.language} historical />
          ))}
          {props.scope === 'subagent' ? (
            <>
              <RuntimeUsageRow
                label={zh ? '工作目录' : 'Directory'}
                value={<RuntimeCode fact={props.runtime.environment.cwd} language={props.language} copyLabel={zh ? '复制工作目录' : 'Copy directory'} copiedLabel={zh ? '工作目录已复制' : 'Directory copied'} />}
              />
              <RuntimeUsageRow
                label={zh ? '工作分支' : 'Branch'}
                value={<RuntimeCode fact={props.runtime.environment.branch} language={props.language} copyLabel={zh ? '复制工作分支' : 'Copy branch'} copiedLabel={zh ? '工作分支已复制' : 'Branch copied'} />}
              />
            </>
          ) : null}
        </dl>
        <div className="session-information-resources">
          <RuntimeResourceList label={zh ? '已触发 MCP' : 'MCP tools used'} values={resources?.mcp} loading={resourcesLoading} />
          <RuntimeResourceList label={zh ? '已使用 Skills' : 'Skills used'} values={resources?.skills} loading={resourcesLoading} />
          {error
            ? (() => {
                const { summary, openDetails } = resolveInlineApplicationError(error, { language: zh ? 'zh-CN' : 'en' });
                return (
                  <InlineNotice
                    variant="inline"
                    tone="error"
                    className="session-information-error"
                    actions={
                      <>
                        <NoticeActionButton action="primary" onClick={() => setReload((value) => value + 1)}>
                          <ArrowClockwiseIcon aria-hidden="true" />
                          {zh ? '重试' : 'Retry'}
                        </NoticeActionButton>
                        {openDetails ? (
                          <NoticeActionButton action="details" onClick={openDetails}>
                            {zh ? '详情' : 'Details'}
                          </NoticeActionButton>
                        ) : null}
                      </>
                    }
                  >
                    {summary}
                  </InlineNotice>
                );
              })()
            : null}
        </div>
      </PopoverSurface>
    </>
  );
}

/** 指标提示使用全局悬浮管理器，并支持键盘聚焦读取；meter 为 0–1 比例时在数值下方画进度条。 */
function RuntimeUsageRow(props: { label: string; value: ReactNode; hint?: string; meter?: number | null }) {
  return (
    <div>
      <dt>{props.label}</dt>
      <dd>
        <span tabIndex={props.hint ? 0 : undefined} data-icon-tooltip={props.hint}>
          {props.value}
        </span>
        {props.meter == null ? null : <meter className="session-information-meter" value={props.meter} aria-hidden="true" />}
      </dd>
    </div>
  );
}

/** 资源平铺为标签；未采集或读取失败时整行不显示，失败原因由浮层底部错误说明。 */
function RuntimeResourceList(props: { label: string; values?: string[] | null; loading: boolean }) {
  if (!props.values && !props.loading) return null;
  return (
    <section>
      <h3>
        {props.label}
        <span>{props.values ? props.values.length : '…'}</span>
      </h3>
      {props.values?.length ? (
        <ul>
          {props.values.map((value) => (
            <li key={value}>{value}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** 无数据保持缺失状态，不将未知值转换为零。 */
function numberFact(fact: NativeRuntimeFact<number>): number | null {
  return fact.state === 'available' ? fact.value : null;
}

/** 指标使用紧凑数字，悬浮明细保留完整数量。 */
function tokenText(fact: NativeRuntimeFact<number>, language: SessionUiLanguage, compact = true): string {
  if (fact.state !== 'available') return '—';
  /** 复用累计用量的统一格式。 */
  const value = formatTokenCount(fact.value, language);
  return compact ? value.compact : value.exact;
}

/** 费用明细保留按次项目及缺价提示，不将无法拆分的费用归给输入。 */
function costBreakdownText(cost: ConversationInformation['cost'], language: SessionUiLanguage): string {
  /** 标签与主浮层保持同一种语言。 */
  const zh = language === 'zh-CN';
  return [
    `${zh ? '输入（含缓存）' : 'Input (including cache)'}: ${cost.input.length ? formatRuntimeCosts(cost.input, language) : '—'}`,
    `${zh ? '输出' : 'Output'}: ${cost.output.length ? formatRuntimeCosts(cost.output, language) : '—'}`,
    ...(cost.perRequest.length ? [`${zh ? '按次费用' : 'Per-request cost'}: ${formatRuntimeCosts(cost.perRequest, language)}`] : []),
    ...(cost.complete ? [] : [zh ? '缺少可拆分的费用记录' : 'Itemized costs are unavailable for some usage']),
  ].join('\n');
}

/** 缺失标识保留可访问说明。 */
function unavailableValue(language: SessionUiLanguage): ReactNode {
  return (
    <span className="session-runtime-unavailable" aria-label={language === 'zh-CN' ? '暂无数据' : 'Data unavailable'}>
      —
    </span>
  );
}

/** 当前与历史记录共用文件格式、路径缩略和复制行为。 */
function RuntimeSessionFileRow({ fact, language, historical }: { fact: NativeRuntimeFact<string>; language: SessionUiLanguage; historical?: boolean }) {
  const zh = language === 'zh-CN';
  const label = fact.state === 'available' && /\.db$/iu.test(fact.value) ? 'SQLite' : fact.state === 'available' && /\.jsonl$/iu.test(fact.value) ? 'JSONL' : zh ? '会话文件' : 'Session file';
  return (
    <RuntimeUsageRow
      label={historical ? `${zh ? '历史' : 'Prior'} ${label}` : label}
      value={<RuntimeCode fact={fact} language={language} copyLabel={zh ? '复制会话文件路径' : 'Copy session file path'} copiedLabel={zh ? '会话文件路径已复制' : 'Session file path copied'} />}
    />
  );
}

/** 长值按首尾两段显示，由容器宽度决定中间省略；提示与复制保留原文。 */
function RuntimeCode(props: { fact: NativeRuntimeFact<string>; language: SessionUiLanguage; copyLabel?: string; copiedLabel?: string }) {
  if (props.fact.state === 'unavailable') return unavailableValue(props.language);
  /** 按完整字符拆分，避免拆开代理对。 */
  const characters = Array.from(props.fact.value);
  /** 首尾均保留内容，溢出时只在两段交界处省略。 */
  const midpoint = Math.ceil(characters.length / 2);
  return (
    <span className="session-runtime-code-value">
      <code data-icon-tooltip={props.fact.value} aria-label={props.fact.value}>
        <span className="session-runtime-code-start" aria-hidden="true">
          {characters.slice(0, midpoint).join('')}
        </span>
        <span className="session-runtime-code-end" aria-hidden="true">
          <span>{characters.slice(midpoint).join('')}</span>
        </span>
      </code>
      {props.copyLabel && props.copiedLabel ? <RuntimeCopyButton text={props.fact.value} label={props.copyLabel} copiedLabel={props.copiedLabel} /> : null}
    </span>
  );
}

/** 运行标识与环境字段共用复制反馈。 */
export function RuntimeCopyButton(props: {
  text: string;
  label: string;
  copiedLabel: string;
  /** 调用方可提供与所在面板风格一致的复制图标。 */
  icon?: ReactNode;
}) {
  /** 复制完成后短暂保留成功反馈。 */
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    /** 反馈到期后恢复复制入口。 */
    const timer = setTimeout(() => setCopied(false), 1_400);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      unstyled
      type="button"
      className="session-runtime-copy-button"
      aria-label={copied ? props.copiedLabel : props.label}
      data-icon-tooltip={copied ? props.copiedLabel : props.label}
      data-copied={copied || undefined}
      onClick={async () => setCopied(await copyText(props.text))}
    >
      {copied ? <Check aria-hidden="true" weight="bold" /> : (props.icon ?? <Copy aria-hidden="true" weight="regular" />)}
    </Button>
  );
}

import type { ConversationInformation, ConversationUsageFigures } from '@zeus/shared';
import { compareModelNames } from '../modelOptionPresentation.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { formatRuntimeCosts, formatTokenCount } from './tokenUsageFormat.js';

/** 多模型会话用同一组列比较各模型，末行显示整个会话的加权结果。 */
export function SessionModelUsageTable(props: { usage: NonNullable<ConversationInformation['modelUsage']>; language: SessionUiLanguage; costHint: string }) {
  const zh = props.language === 'zh-CN';
  const labels = { tokens: 'Token', cost: zh ? '估算费用' : 'Estimated cost', rate: zh ? '输出速率' : 'Output rate', cache: zh ? '缓存命中率' : 'Cache hit rate' };
  const percent = new Intl.NumberFormat(props.language, { style: 'percent', maximumFractionDigits: 1 });
  const rate = new Intl.NumberFormat(props.language, { maximumFractionDigits: 1 });
  /** 有名称的模型使用费用明细的自然顺序，没有归属的历史用量放在末尾。 */
  const models = props.usage.models.toSorted((a, b) => Number(a.model === null) - Number(b.model === null) || compareModelNames(a.model ?? '', b.model ?? '', 'ascending'));
  /** 合计与各模型共用金额和单位格式，未计价的用量在对应模型上可见。 */
  function row(figures: ConversationUsageFigures, name: string, key: string, total = false) {
    const tokens = figures.totalTokens === null ? null : formatTokenCount(figures.totalTokens, props.language);
    /** 悬浮和键盘焦点展示未缩写的输入及输出。 */
    const exact = (count: number | null) => (count === null ? '—' : formatTokenCount(count, props.language).exact);
    const tokenHint = tokens ? `${tokens.exact} Token\n${zh ? '输入' : 'Input'}: ${exact(figures.inputTokens)}\n${zh ? '输出' : 'Output'}: ${exact(figures.outputTokens)}` : undefined;
    /** 已计价比例只用于存在计费分母的用量；按次费用可以没有 Token。 */
    const priceCoverage = figures.priceCoverage;
    const unpriced = priceCoverage !== null && priceCoverage < 1;
    const amount = figures.costs.length ? formatRuntimeCosts(figures.costs, props.language) : null;
    let costNote: string | null = null;
    if (amount && unpriced) {
      /** 正数和缺价比例在显示精度内也不能舍入成零或全额。 */
      const coverage = priceCoverage > 0.999 ? '>99.9%' : priceCoverage > 0 && priceCoverage < 0.001 ? '<0.1%' : percent.format(priceCoverage);
      costNote = total ? (zh ? '已计价小计' : 'Priced subtotal') : zh ? `${coverage} Token 已计价` : `${coverage} of tokens priced`;
    } else if (amount && total && !figures.historyComplete) {
      costNote = zh ? '已记录费用' : 'Recorded cost';
    }
    return (
      <tr key={key}>
        <th scope="row">
          {name}
          {!figures.historyComplete && !total ? <small>{zh ? '用量记录不全' : 'Usage incomplete'}</small> : null}
        </th>
        <td data-label={labels.tokens}>
          <span tabIndex={tokenHint ? 0 : undefined} data-icon-tooltip={tokenHint}>
            {tokens?.compact ?? '—'}
          </span>
        </td>
        <td data-label={labels.cost}>
          <span className={amount ? undefined : 'session-model-usage-unknown'} tabIndex={total ? 0 : undefined} data-icon-tooltip={total ? props.costHint : undefined}>
            {amount ?? (unpriced ? (zh ? '未计价' : 'Unpriced') : '—')}
          </span>
          {costNote ? <small>{costNote}</small> : null}
        </td>
        <td data-label={labels.rate}>
          {figures.outputTokensPerSecond === null ? (
            '—'
          ) : (
            <>
              {rate.format(figures.outputTokensPerSecond)}
              <span className="session-model-rate-unit"> t/s</span>
            </>
          )}
        </td>
        <td data-label={labels.cache}>{figures.cacheHitRate === null ? '—' : percent.format(figures.cacheHitRate)}</td>
      </tr>
    );
  }
  return (
    <table className="session-model-usage" aria-label={zh ? '按模型统计的会话用量' : 'Session usage by model'}>
      <thead>
        <tr>
          <th scope="col">{zh ? '模型' : 'Model'}</th>
          {Object.values(labels).map((label) => (
            <th key={label} scope="col">
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{models.map((model) => row(model, model.model ?? (zh ? '模型未记录' : 'Unknown model'), model.model ?? ''))}</tbody>
      <tfoot>{row(props.usage.total, zh ? '会话合计' : 'Session total', 'total', true)}</tfoot>
    </table>
  );
}

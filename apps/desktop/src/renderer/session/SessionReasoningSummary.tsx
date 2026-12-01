import { memo } from 'react';
import type { NativeSessionItemBuffer, NativeSessionState } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { reasoningSummaryText } from './reasoningSummary.js';
import { SessionReasoningText } from './SessionReasoningText.js';

export type ReasoningSummaryStatus = 'active' | 'waiting' | 'completed' | 'failed' | 'interrupted';

/** 过程中的摘要和底部执行状态共用同一种文字渐显。 */
export const SessionReasoningSummary = memo(function SessionReasoningSummary(props: {
  item: NativeSessionItemBuffer;
  language: SessionUiLanguage;
  status: ReasoningSummaryStatus;
  motionActive?: boolean;
  historyOnly?: boolean;
  /** 首屏定位且实时通道就绪后才启用逐字渐显，与底部状态栏口径一致。 */
  liveReasoning?: boolean;
}) {
  const sourceText = reasoningSummaryText(props.item);
  if (!sourceText) return null;
  const statusLabel = reasoningStatusLabel(props.status, props.language);

  return (
    <div className="session-reasoning-summary" data-status={props.status} data-motion-active={props.motionActive || undefined} aria-label={`${statusLabel}：${sourceText}`}>
      <SessionReasoningText
        className="zeus-fidelity-text"
        text={sourceText}
        streaming={props.liveReasoning !== false && !props.historyOnly && props.status === 'active' && props.item.payload.v2SnapshotContentComplete !== true}
      />
    </div>
  );
});

export function reasoningSummaryStatus(item: NativeSessionItemBuffer, state: Pick<NativeSessionState, 'activeTurnId' | 'conversationState' | 'queue' | 'terminalTurnIds'>): ReasoningSummaryStatus {
  const terminal = state.terminalTurnIds[item.turnId];
  if (terminal) return terminal;
  if (item.status === 'failed') return 'failed';
  if (state.activeTurnId !== item.turnId) return 'completed';
  if (state.queue?.state.type === 'paused' && state.queue.state.reason === 'interaction_authority_missing') return 'waiting';
  if (state.conversationState === 'waiting_approval' || state.conversationState === 'waiting_user_input' || state.conversationState === 'interrupt_confirm') return 'waiting';
  return 'active';
}

/** 历史过程保留摘要内容，活动语义统一使用执行状态。 */
function reasoningStatusLabel(status: ReasoningSummaryStatus, language: SessionUiLanguage): string {
  if (language === 'zh-CN') {
    if (status === 'active') return '正在执行';
    if (status === 'waiting') return '思考摘要等待继续';
    if (status === 'failed') return '思考摘要生成失败';
    if (status === 'interrupted') return '思考摘要已中断';
    return '思考摘要';
  }
  if (status === 'active') return 'Executing';
  if (status === 'waiting') return 'Waiting to continue';
  if (status === 'failed') return 'Reasoning failed';
  if (status === 'interrupted') return 'Reasoning interrupted';
  return 'Reasoning completed';
}

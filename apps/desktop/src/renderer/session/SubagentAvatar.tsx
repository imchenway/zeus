import type { CSSProperties } from 'react';
import { CheckIcon as Check } from '@phosphor-icons/react/dist/csr/Check';
import { ExclamationMarkIcon as ExclamationMark } from '@phosphor-icons/react/dist/csr/ExclamationMark';
import type { NativeSubagentSummary } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';

/** 头像状态：启动受阻按失败呈现，派发待核对按等待呈现。 */
export function subagentDisplayStatus(agent: NativeSubagentSummary) {
  if (agent.startupBlock) return 'blocked';
  if (agent.dispatchUnconfirmed) return 'unconfirmed';
  return agent.status;
}

/** 色相按线程身份固定，面板、轮次入口和环境卡片中同一智能体颜色一致。 */
function agentHue(id: string): number {
  let hue = 0;
  for (const char of id) hue = (hue * 31 + char.charCodeAt(0)) % 360;
  return hue;
}

/** 首字母头像，外圈与角标表达运行状态。 */
export function SubagentAvatar(props: { agent: NativeSubagentSummary; size?: 'large' }) {
  const status = subagentDisplayStatus(props.agent);
  return (
    <span
      className="session-subagent-avatar"
      data-size={props.size}
      data-status={status === 'blocked' ? 'failed' : status}
      title={props.agent.title}
      style={{ '--subagent-hue': agentHue(props.agent.id) } as CSSProperties}
      aria-hidden="true"
    >
      {Array.from(props.agent.title.trim())[0]?.toUpperCase() ?? '?'}
      {status === 'completed' ? (
        <span className="session-subagent-avatar-badge">
          <Check weight="bold" />
        </span>
      ) : status === 'failed' || status === 'blocked' ? (
        <span className="session-subagent-avatar-badge">
          <ExclamationMark weight="bold" />
        </span>
      ) : null}
    </span>
  );
}

/** 外侧入口的头像叠放，最多三个，其余折算为数量。 */
export function SubagentAvatarStack(props: { agents: readonly NativeSubagentSummary[] }) {
  const hidden = props.agents.length - 3;
  return (
    <span className="session-subagent-avatar-stack" aria-hidden="true">
      {props.agents.slice(0, 3).map((agent) => (
        <SubagentAvatar key={agent.id} agent={agent} />
      ))}
      {hidden > 0 ? (
        <span
          className="session-subagent-avatar session-subagent-avatar-more"
          title={props.agents
            .slice(3)
            .map((agent) => agent.title)
            .join(', ')}
        >
          +{hidden}
        </span>
      ) : null}
    </span>
  );
}

/** 外侧入口按运行、异常、等待的顺序选择摘要与默认成员。 */
const summaryStates = [
  ['running', '个运行中', 'running', 'active'],
  ['failed', '个失败', 'failed', 'danger'],
  ['blocked', '个启动受阻', 'blocked', 'danger'],
  ['unconfirmed', '个派发待核对', 'unconfirmed'],
  ['pending', '个准备中', 'preparing'],
  ['waiting', '个等待中', 'waiting'],
  ['unknown', '个状态未知', 'unknown'],
] as const;

/** 优先报告运行、异常及等待，并让入口直接打开对应成员。 */
export function subagentSummary(agents: readonly NativeSubagentSummary[], language: SessionUiLanguage): { label: string; tone?: 'active' | 'danger'; targetId?: string } {
  const zh = language === 'zh-CN';
  for (const [status, chinese, english, tone] of summaryStates) {
    const matches = agents.filter((agent) => subagentDisplayStatus(agent) === status);
    if (matches.length) return { label: `${matches.length} ${zh ? chinese : english}`, tone, targetId: matches[0]?.id };
  }
  const interrupted = agents.find((agent) => agent.status === 'interrupted');
  if (interrupted) return { label: zh ? '已结束' : 'Finished', targetId: interrupted.id };
  return { label: zh ? '全部完成' : 'All completed', targetId: agents[0]?.id };
}

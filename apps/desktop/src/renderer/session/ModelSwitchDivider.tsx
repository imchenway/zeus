import { memo } from 'react';
import { modelRef, parseConversationRouteSwitch, resolveModelCapability, type ConversationRouteSwitch, type ConversationRouteSwitchEndpoint } from '@zeus/shared';
import { ArrowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { InfoIcon } from '@phosphor-icons/react/dist/csr/Info';
import { builtinModelProviderName, ModelProviderBadge, useModelProviderAppearances } from '../modelProviderAppearance.js';
import { Button } from '../ui/Button.js';
import type { CodexTaskPushModelCapability, NativeSessionItemBuffer, NativeTurnSnapshot } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';

const SWITCH_NOTICE_COPY: Record<SessionUiLanguage, string> = {
  'zh-CN': '中途切换模型可能会影响回复质量，并需要重新建立上下文。',
  'en-US': 'Switching models mid-conversation may affect response quality and rebuild context.',
};

interface ResolvedSwitchEndpoint {
  sourceId: string | null;
  sourceName: string;
  displayName: string;
}

/** 读取条目或所属首轮上已接纳的模型切换事实；同轮插话不重复渲染分割线。 */
export function routeSwitchForTranscriptItem(
  item: NativeSessionItemBuffer,
  turnsByProviderId: Readonly<Record<string, NativeTurnSnapshot>>,
): ConversationRouteSwitch | null {
  const type = item.type.toLowerCase();
  if (type !== 'usermessage' && type !== 'user') return null;
  const direct = parseConversationRouteSwitch(item.payload.routeSwitch);
  if (direct) return direct;
  const turn =
    turnsByProviderId[item.turnId] ??
    Object.values(turnsByProviderId).find((candidate) => candidate.id === item.turnId || candidate.providerTurnId === item.turnId);
  if (!turn?.routeSwitch) return null;
  const itemSubmissionId = typeof item.payload.submissionId === 'string' && item.payload.submissionId.trim() ? item.payload.submissionId.trim() : null;
  if (turn.submissionId && itemSubmissionId && itemSubmissionId !== turn.submissionId) return null;
  return turn.routeSwitch;
}

function resolveSwitchEndpoint(
  endpoint: ConversationRouteSwitchEndpoint,
  models: readonly CodexTaskPushModelCapability[] | undefined,
  appearances: ReturnType<typeof useModelProviderAppearances>,
): ResolvedSwitchEndpoint {
  const preferredSourceId = endpoint.sourceId ?? endpoint.runtimeKind;
  const matched =
    models?.find(
      (candidate) =>
        candidate.model === endpoint.modelId &&
        (candidate.sourceId === preferredSourceId || (!candidate.sourceId && candidate.agentKind === endpoint.runtimeKind)),
    ) ??
    (models?.length
      ? resolveModelCapability(models, endpoint.sourceId && endpoint.sourceId !== 'codex' ? modelRef(endpoint.sourceId, endpoint.modelId) : endpoint.modelId)
      : null);
  const sourceId = matched?.sourceId ?? preferredSourceId ?? null;
  const displayName = matched?.displayName?.trim() || matched?.model || endpoint.modelId;
  const sourceName =
    matched?.sourceName?.trim() ||
    (sourceId ? appearances.get(sourceId)?.name || builtinModelProviderName(sourceId) : undefined) ||
    builtinModelProviderName(endpoint.runtimeKind) ||
    sourceId ||
    '';
  return { sourceId, sourceName, displayName };
}

/** 会话中途切换模型的时间线分割线，复用品牌徽标与全局图标提示。 */
export const ModelSwitchDivider = memo(function ModelSwitchDivider(props: {
  routeSwitch: ConversationRouteSwitch;
  language: SessionUiLanguage;
  models?: readonly CodexTaskPushModelCapability[];
}) {
  const appearances = useModelProviderAppearances();
  const from = resolveSwitchEndpoint(props.routeSwitch.from, props.models, appearances);
  const to = resolveSwitchEndpoint(props.routeSwitch.to, props.models, appearances);
  /** 同名模型跨供应商/连接切换时展示来源前缀消歧，其余只保留简洁模型名。 */
  const disambiguate = from.displayName === to.displayName && from.sourceId !== to.sourceId;
  const fromFull = from.sourceName ? `${from.sourceName} / ${from.displayName}` : from.displayName;
  const toFull = to.sourceName ? `${to.sourceName} / ${to.displayName}` : to.displayName;
  const notice = SWITCH_NOTICE_COPY[props.language];
  const dividerLabel = props.language === 'zh-CN' ? `模型已从 ${fromFull} 切换为 ${toFull}` : `Model switched from ${fromFull} to ${toFull}`;

  return (
    <div className="session-model-switch-divider" role="separator" aria-label={dividerLabel}>
      <div className="session-model-switch-center">
        <span className="session-model-switch-token is-source">
          <ModelProviderBadge sourceId={from.sourceId} sourceName={from.sourceName} />
          <span className="session-model-switch-name" data-icon-tooltip={fromFull}>
            {disambiguate && from.sourceName ? <span className="session-model-switch-source">{from.sourceName} / </span> : null}
            {from.displayName}
          </span>
        </span>
        <span className="session-model-switch-arrow" aria-hidden="true">
          <ArrowRightIcon weight="regular" />
        </span>
        <span className="session-model-switch-token is-target">
          <ModelProviderBadge sourceId={to.sourceId} sourceName={to.sourceName} />
          <span className="session-model-switch-name" data-icon-tooltip={toFull}>
            {disambiguate && to.sourceName ? <span className="session-model-switch-source">{to.sourceName} / </span> : null}
            {to.displayName}
          </span>
        </span>
        <Button unstyled type="button" className="session-model-switch-info" aria-label={notice} data-icon-tooltip={notice}>
          <InfoIcon weight="regular" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
});

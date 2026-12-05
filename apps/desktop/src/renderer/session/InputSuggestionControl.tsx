import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { diffArrays } from 'diff';
import { SparkleIcon } from '@phosphor-icons/react/dist/csr/Sparkle';
import { CircleNotchIcon } from '@phosphor-icons/react/dist/csr/CircleNotch';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { CheckIcon } from '@phosphor-icons/react/dist/csr/Check';
import { inputSuggestionNeedsModelSettings, type InputSuggestionResult } from '@zeus/shared';
import { IconTooltip } from '../ui/IconTooltip.js';
import { formatVisibleApplicationError, reportApplicationError } from '../ui/ApplicationErrorDialog.js';
import type { ComposerInputHandle } from './MarkdownComposerEditor.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import type { useInputSuggestion } from './useInputSuggestion.js';
import { Button } from '../ui/Button.js';

/** 已有会话和新建草稿共用同一交互状态。 */
type SuggestionState = ReturnType<typeof useInputSuggestion>;

/** 状态文字独立于正文，不能被 Tab 采纳或随消息发送。 */
const feedback: Record<NonNullable<InputSuggestionResult['reason']>, Record<SessionUiLanguage, string>> = {
  /** 自动开关关闭不影响主动入口。 */
  disabled: { 'zh-CN': '自动输入建议已关闭。', 'en-US': 'Automatic input suggestions are off.' },
  /** 没有对话时仍可输入草稿后主动润色。 */
  context_unavailable: { 'zh-CN': '暂无可用的对话内容。可先输入目标，再点击生成输入建议。', 'en-US': 'No conversation context is available. Enter your goal, then click to generate an input suggestion.' },
  /** 专用模型失效时不切换供应商。 */
  model_unavailable: { 'zh-CN': '输入建议模型不可用，请检查通用设置。', 'en-US': 'The suggestion model is unavailable. Check General settings.' },
  /** 显式档位失效需要用户重新选择。 */
  effort_unavailable: { 'zh-CN': '该模型不支持已选推理深度，请在通用设置中重新选择。', 'en-US': 'The selected reasoning effort is unavailable. Choose another in General settings.' },
  /** Fast 能力变化时说明实际限制，不静默降级并产生不同用量。 */
  service_tier_unavailable: { 'zh-CN': '该模型不支持所选速度，请在通用设置中更改速度或模型。', 'en-US': 'This model does not support the selected speed. Change the speed or model in General settings.' },
  /** 原文可直接使用，不创建没有差异的候选。 */
  no_change: { 'zh-CN': '当前表达已清楚，可以直接使用。', 'en-US': 'Your draft is already clear and ready to use.' },
  /** 准备与模型响应分别限时，失败不修改原文。 */
  timed_out: { 'zh-CN': '本次生成超时。原文已保留。', 'en-US': 'The generation attempt timed out. Your draft is unchanged.' },
  /** 具体原因由应用共用错误入口显示。 */
  failed: { 'zh-CN': '生成失败。', 'en-US': 'Generation failed.' },
  /** 用户取消不额外打扰输入。 */
  cancelled: { 'zh-CN': '', 'en-US': '' },
};

/** 补全中，主星转动舒展，两颗小星依次向外点亮。 */
function CompletionSparkle() {
  /** 主星上侧使用亮紫，底部回到当前主题的品牌强调色。 */
  const gradientId = useId();

  return (
    <svg className="session-suggestion-completion-sparkle" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} x1="158" y1="39" x2="64" y2="205" gradientUnits="userSpaceOnUse">
          <stop stopColor="var(--zeus-brand-highlight)" />
          <stop offset="0.88" stopColor="currentColor" />
        </linearGradient>
      </defs>
      <path
        className="session-suggestion-sparkle-body"
        fill={`url(#${gradientId})`}
        d="M105 39C107 39 108 41 109 44C118 89 138 111 179 122C183 123 185 125 185 128C185 131 183 133 179 134
           C138 145 118 169 109 217C108 220 107 222 105 222C103 222 102 220 101 217C92 169 72 145 31 134
           C27 133 25 131 25 128C25 125 27 123 31 122C72 111 92 89 101 44C102 41 103 39 105 39Z"
      />
      <path className="session-suggestion-sparkle-accent" d="M186 16C191 34 199 41 215 46C199 51 191 59 186 76C181 59 173 51 157 46C173 41 181 34 186 16Z" />
      <path className="session-suggestion-sparkle-accent session-suggestion-sparkle-right" d="M227 74C230 85 235 90 246 93C235 96 230 101 227 112C224 101 219 96 208 93C219 90 224 85 227 74Z" />
    </svg>
  );
}

/** 星光按钮固定在输入区右上角，忙碌时同一个入口取消生成。 */
export function InputSuggestionButton(props: {
  suggestion: SuggestionState;
  draft: string;
  inputRef: RefObject<ComposerInputHandle | null>;
  language: SessionUiLanguage;
  configured: boolean;
  onOpenSettings?: () => void;
  onChooseModel?: () => void;
}) {
  /** 每个输入框独立关联图标和浮层，不与其他会话共用 DOM 身份。 */
  const previewId = useId();
  /** 浮层关闭后键盘焦点可返回原图标。 */
  const triggerRef = useRef<HTMLButtonElement>(null);
  /** 原生浮层负责顶层绘制、外部点击和窗口边缘翻转。 */
  const previewRef = props.suggestion.previewRef;
  /** 展开状态反映原生浮层，关闭即放弃该候选。 */
  const [previewOpen, setPreviewOpen] = useState(false);
  /** 润色通过浮层比较，空输入建议使用星光按钮的位置提供采用动作。 */
  const hasPreview = Boolean(props.suggestion.requestId && props.suggestion.polishedText && props.suggestion.sourceDraft !== null);
  /** 只有当前空草稿匹配的建议可直接采用。 */
  const readyToUse = Boolean(props.suggestion.text);
  /** 鼠标与键盘使用同一个采用名称。 */
  const useLabel = props.language === 'zh-CN' ? '采用输入建议' : 'Use input suggestion';
  useEffect(() => {
    // 每个有效手动请求只展开一次，不因输入法状态、相同文本或组件挂载而重放。
    if (hasPreview && previewRef.current && props.suggestion.requestId && props.suggestion.claimPreview(props.suggestion.requestId)) previewRef.current.showPopover();
  }, [hasPreview, previewRef, props.suggestion.requestId, props.suggestion.claimPreview]);
  /** 配置、超时和生成失败仍占用原图标区域，不在输入框下方增加错误行。 */
  const failed = ['failed', 'timed_out', 'model_unavailable', 'effort_unavailable', 'service_tier_unavailable'].includes(props.suggestion.reason ?? '');
  /** 只有可能从重试恢复的生成失败才使用重试入口。 */
  const canRetry = failed && !props.suggestion.permanentFailure && props.suggestion.available;
  /** 已知配置故障直接打开能修正它的入口，其余故障展示诊断。 */
  const chooseConversationModel = props.suggestion.reason === 'model_unavailable' && props.suggestion.followsConversation && Boolean(props.onChooseModel);
  const configurationFailure = inputSuggestionNeedsModelSettings(props.suggestion.reason);
  const configure = chooseConversationModel ? props.onChooseModel : configurationFailure || !props.configured ? props.onOpenSettings : undefined;
  /** 自动补全复用星光状态，等待中的输入建议与失败操作优先。 */
  const completing = props.suggestion.completionPending && !props.suggestion.pending && !failed;
  /** 加载、无需改写和错误只进入提示及读屏说明，不进入用户草稿。 */
  const outcomeMessage = props.suggestion.pending
    ? props.language === 'zh-CN'
      ? props.suggestion.mode === 'polish'
        ? '正在润色，修改原文将取消生成…'
        : '正在生成输入建议…'
      : props.suggestion.mode === 'polish'
        ? 'Polishing your draft; editing cancels generation…'
        : 'Generating an input suggestion…'
    : completing
      ? props.language === 'zh-CN'
        ? '正在补全…'
        : 'Completing your draft…'
      : props.suggestion.reason === 'model_unavailable'
        ? props.language === 'zh-CN'
          ? `输入建议模型 ${props.suggestion.modelRef} 不可用。${chooseConversationModel ? '请在输入框的模型菜单中选择可用模型。' : '请在「设置 → 通用 → 输入建议」中选择可用模型。'}`
          : `Suggestion model ${props.suggestion.modelRef} is unavailable. ${chooseConversationModel ? 'Choose an available model in the composer.' : 'Choose an available model in Settings → General → Input suggestions.'}`
        : props.suggestion.reason === 'failed' && props.suggestion.cause
          ? formatVisibleApplicationError(props.suggestion.cause, props.language === 'zh-CN' ? 'zh-CN' : 'en')
          : props.suggestion.reason
            ? feedback[props.suggestion.reason][props.language]
            : '';
  /** 自动建议持续重试；手动操作显示原有两次重试上限。 */
  const retryProgress = `${props.suggestion.retryAttempt}${props.suggestion.trigger === 'automatic' ? '' : '/2'}`;
  /** 重试进度仍使用同一个图标和提示，等待期间允许取消且不闪现错误。 */
  const message = props.suggestion.waitingForNetwork
    ? props.language === 'zh-CN'
      ? '网络已断开，联网后继续生成…'
      : 'Offline. Generation will resume when the network reconnects…'
    : props.suggestion.pending && props.suggestion.retryAttempt > 0
      ? props.language === 'zh-CN'
        ? `${props.suggestion.retryAt ? '暂未生成成功，等待自动重试' : '正在自动重试'}（${retryProgress}）${props.suggestion.mode === 'polish' ? '，修改原文将取消' : ''}…`
        : `${props.suggestion.retryAt ? 'Waiting to retry' : 'Retrying'} (${retryProgress})${props.suggestion.mode === 'polish' ? '; editing cancels generation' : ''}…`
      : !props.suggestion.pending && failed && props.suggestion.retryAttempt > 0
        ? `${props.language === 'zh-CN' ? '自动重试后仍未成功。' : 'Automatic retry did not succeed. '}${outcomeMessage}`
        : outcomeMessage;
  /** 提示说明点击时将执行的操作，图标不代替名称。 */
  const actionLabel = configure
    ? chooseConversationModel
      ? props.language === 'zh-CN'
        ? '选择会话模型'
        : 'Choose conversation model'
      : props.language === 'zh-CN'
        ? '打开输入建议设置'
        : 'Open input suggestion settings'
    : failed
      ? canRetry
        ? props.language === 'zh-CN'
          ? '点击重试生成'
          : 'Retry generation'
        : props.language === 'zh-CN'
          ? '查看详情'
          : 'View details'
      : !props.configured
        ? props.language === 'zh-CN'
          ? '请先在通用设置选择输入建议模型'
          : 'Choose a suggestion model in General settings'
        : props.suggestion.pending
          ? props.language === 'zh-CN'
            ? '取消生成'
            : 'Cancel generation'
          : readyToUse
            ? useLabel
            : hasPreview
              ? props.language === 'zh-CN'
                ? '重新生成输入建议'
                : 'Regenerate input suggestion'
              : props.language === 'zh-CN'
                ? '生成输入建议'
                : 'Generate input suggestion';
  /** 读屏名称保留实际动作和状态，不重复解释快捷键操作。 */
  const label = [message, actionLabel].filter(Boolean).join(' ');
  /** 生成期间统一显示简短状态，常态保留名称和快捷键，故障保留具体反馈。 */
  const tooltip = props.suggestion.pending
    ? props.suggestion.waitingForNetwork
      ? message
      : props.language === 'zh-CN'
        ? '生成中...'
        : 'Generating...'
    : completing
      ? message
      : failed || !props.configured || props.suggestion.reason === 'no_change'
        ? label
        : [readyToUse ? useLabel : props.language === 'zh-CN' ? '输入建议' : 'Input suggestions', props.suggestion.available && (!props.draft || props.suggestion.completion || hasPreview) ? 'Tab' : ''].filter(Boolean).join(' · ');
  // 容器标记忙碌，按钮保留取消操作，避免全局忙碌按钮样式追加圆点并屏蔽点击。
  return (
    <span className="session-suggestion-action" aria-busy={props.suggestion.pending || undefined}>
      <IconTooltip label={tooltip}>
        <Button
          unstyled
          ref={triggerRef}
          type="button"
          className="session-suggestion-button"
          aria-label={label}
          data-error={(failed && props.suggestion.trigger === 'manual') || undefined}
          data-ready={hasPreview || readyToUse || undefined}
          aria-haspopup={hasPreview ? 'dialog' : undefined}
          aria-expanded={hasPreview ? previewOpen : undefined}
          aria-controls={hasPreview ? previewId : undefined}
          disabled={!props.suggestion.available && !props.suggestion.pending && !failed && !configure}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            if (props.suggestion.pending) props.suggestion.dismiss(props.suggestion.requestId ?? undefined);
            else if (configure) configure();
            else if (canRetry) {
              // 复用主动生成入口，立即进入加载状态；错误原因仍可在重试前悬停或聚焦查看。
              event.preventDefault();
              props.suggestion.requestManual();
            } else if (failed)
              reportApplicationError(props.suggestion.cause ?? message, {
                language: props.language === 'zh-CN' ? 'zh-CN' : 'en',
                title: props.language === 'zh-CN' ? '输入建议生成失败' : 'Input suggestion failed',
                summary: outcomeMessage,
                showDetails: true,
              });
            else if (readyToUse) {
              if (props.suggestion.accept(props.inputRef.current)) props.inputRef.current?.focus();
            } else {
              // 每次点击都按当前输入生成，不通过原生按钮默认行为重开旧候选。
              event.preventDefault();
              props.suggestion.requestManual();
            }
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            if (props.suggestion.requestId) props.suggestion.dismiss(props.suggestion.requestId);
          }}
        >
          {props.suggestion.pending ? (
            <CircleNotchIcon className={props.suggestion.waitingForNetwork ? undefined : 'session-suggestion-spinner'} aria-hidden="true" />
          ) : canRetry ? (
            <ArrowClockwiseIcon aria-hidden="true" />
          ) : failed ? (
            <WarningCircleIcon aria-hidden="true" />
          ) : readyToUse ? (
            <CheckIcon aria-hidden="true" />
          ) : completing ? (
            <CompletionSparkle />
          ) : (
            <SparkleIcon aria-hidden="true" />
          )}
        </Button>
      </IconTooltip>
      <span className="visually-hidden" role="status">
        {message || (props.suggestion.text || props.suggestion.completion || (hasPreview && previewOpen) ? (props.language === 'zh-CN' ? '输入建议已生成，按 Tab 采用。' : 'Suggestion ready. Press Tab to use it.') : '')}
      </span>
      {hasPreview ? <InputSuggestionPreview {...props} key={props.suggestion.requestId} requestId={props.suggestion.requestId!} id={previewId} previewRef={previewRef} triggerRef={triggerRef} onOpenChange={setPreviewOpen} /> : null}
    </span>
  );
}

/** 候选只在明确采用后进入编辑器，替换使用可撤销的编辑事务。 */
function InputSuggestionPreview(props: {
  /** 原生关闭事件只放弃所属请求，不能取消后来发起的生成。 */
  requestId: string;
  /** 候选和原文必须来自同一次请求。 */
  suggestion: SuggestionState;
  /** 实际编辑器负责原文校验、引用保留及撤销事务。 */
  inputRef: RefObject<ComposerInputHandle | null>;
  /** 控件说明沿用界面语言。 */
  language: SessionUiLanguage;
  /** 原生浮层与触发按钮共用唯一身份。 */
  id: string;
  /** 候选到达时通过原生方法展开。 */
  previewRef: RefObject<HTMLDivElement | null>;
  /** 关闭后返回原图标，不抢占用户在其他区域的焦点。 */
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** 按钮的展开语义跟随原生浮层同步。 */
  onOpenChange: (open: boolean) => void;
}) {
  /** 只在候选变化时对比，按自然词分段并保留空格、换行和完整字符。 */
  const changes = useMemo(() => {
    /** 缺少有效候选时不创建差异内容。 */
    const { sourceDraft, polishedText } = props.suggestion;
    if (sourceDraft === null || !polishedText) return [];
    /** 中英文均使用原生分词，避免把中文整句视为一个词或拆开表情。 */
    const segmenter = new Intl.Segmenter(props.language, { granularity: 'word' });
    /** 所有片段参与比较，空白变化也不能被静默忽略。 */
    const tokenize = (text: string) => Array.from(segmenter.segment(text), (part) => part.segment);
    /** 预览只读最终候选，删除内容仍可在下方原输入框对照。 */
    const parts = (diffArrays(tokenize(sourceDraft), tokenize(polishedText), { timeout: 20, maxEditLength: 1000 }) ?? [{ value: [polishedText], added: true, removed: false }])
      .filter((change) => !change.removed)
      .map((change) => ({ text: change.value.join(''), changed: change.added }));
    /** 合并短小的词间间隔，避免“了”等单字把同一处改写割成色块。 */
    for (let index = 1; index < parts.length - 1; index += 1) {
      if (!parts[index].changed && !parts[index].text.includes('\n') && Array.from(parts[index].text).length <= 2 && parts[index - 1].changed && parts[index + 1].changed) parts[index].changed = true;
    }
    return parts.reduce<Array<{ text: string; changed: boolean }>>((result, part) => {
      /** 单独的标点不染色，改写句段使用连续的轻量强调。 */
      const changed = part.changed && /[\p{L}\p{N}\p{S}]/u.test(part.text);
      /** 相邻同类片段合并，减少视觉边界和 DOM 节点。 */
      const previous = result.at(-1);
      if (previous?.changed === changed) previous.text += part.text;
      else result.push({ text: part.text, changed });
      return result;
    }, []);
  }, [props.suggestion.sourceDraft, props.suggestion.polishedText, props.language]);
  /** 悬浮提示与读屏共用采用说明，预览正文不再重复展示。 */
  const adoptionHint = props.language === 'zh-CN' ? '点击或按下 Tab 采用，可撤消' : 'Click or press Tab to use; you can undo this change';
  if (!props.suggestion.polishedText || props.suggestion.sourceDraft === null) return null;
  return (
    <div
      id={props.id}
      ref={props.previewRef}
      popover="auto"
      role="dialog"
      className="session-suggestion-preview"
      aria-label={props.language === 'zh-CN' ? '输入候选预览' : 'Draft preview'}
      onToggle={(event) => {
        props.onOpenChange(event.newState === 'open');
        if (event.newState === 'closed') props.suggestion.dismiss(props.requestId);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        props.previewRef.current?.hidePopover();
        props.suggestion.dismiss(props.requestId);
        props.triggerRef.current?.focus({ preventScroll: true });
      }}
    >
      <Button
        unstyled
        type="button"
        className="session-suggestion-preview-text"
        aria-label={`${props.language === 'zh-CN' ? '采用建议' : 'Use suggestion'}: ${props.suggestion.polishedText}`}
        aria-description={adoptionHint}
        data-icon-tooltip={adoptionHint}
        onClick={() => {
          // 点击和 Tab 通过同一入口核对当前输入及引用，替换可以撤销。
          if (!props.suggestion.accept(props.inputRef.current)) return;
          props.inputRef.current?.focus();
        }}
      >
        {changes.map((change, index) => (change.changed ? <mark key={index}>{change.text}</mark> : change.text))}
      </Button>
      {props.suggestion.adoptionFailed ? (
        <div role="status">
          {props.language === 'zh-CN'
            ? '当前输入无法替换，或候选未保留引用标签。原文已保留，可点击建议图标按当前输入重新生成。'
            : 'The draft cannot be replaced or a reference tag was altered. Your text is unchanged. Use the suggestion icon to generate again from the current draft.'}
        </div>
      ) : null}
    </div>
  );
}

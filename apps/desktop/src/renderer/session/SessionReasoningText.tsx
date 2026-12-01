import { memo, useContext, useEffect, useRef, useState, type ComponentProps } from 'react';
import { Streamdown, type AnimateOptions, type StreamdownProps } from 'streamdown';
import 'streamdown/styles.css';
import { ConversationVisibilityContext } from './ConversationWorkspaceCache.js';

/** 每字渐显 500 毫秒；一批字最多按 20 毫秒错开，积压时向 250 毫秒的目标收紧。 */
const reasoningAnimation: AnimateOptions = {
  animation: 'fadeIn',
  sep: 'char',
  duration: 500,
  easing: 'linear',
  stagger: 20,
  maxBacklogMs: 250,
};

/** 流式结束后等待最后一批字符自然淡入，再卸载动画节点，单位为毫秒。 */
const reasoningSettleDelayMs = (reasoningAnimation.duration ?? 500) + (reasoningAnimation.maxBacklogMs ?? 250);

/** 纯文本思考区不走 Markdown 语法扩展，避免每帧空跑 GFM 解析。 */
const emptyRemarkPlugins: NonNullable<StreamdownProps['remarkPlugins']> = [];

/** 按原始片段生成纯文本节点，保留缩进和换行，模型返回的标记和链接均作为文字。 */
const reasoningTextPlugins: NonNullable<StreamdownProps['rehypePlugins']> = [
  function preserveReasoningText() {
    return (_tree, file) => ({ type: 'root', children: [{ type: 'text', value: file.toString() }] });
  },
];

/** 保留原有换行；已写完的行可以复用，视觉换行仍由窗口宽度决定。 */
function reasoningLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
}

/** 锁定首次挂载时的动画样式；后续并入尾空格或换行时，仍平滑播完当前淡入。 */
const ReasoningCharacter = memo(function ReasoningCharacter({ children, style }: ComponentProps<'span'>) {
  const initialStyle = useRef(style).current;
  return (
    <span data-sd-animate="" style={initialStyle}>
      {children}
    </span>
  );
});

/** 纯文本解析只会生成 Streamdown 的字符节点。 */
const reasoningComponents = { span: ReasoningCharacter };

/** 快照、回看和重连时直接显示原文；实时输出及收尾期间仅让新增部分渐显。 */
export const SessionReasoningText = memo(function SessionReasoningText(props: { text: string; streaming: boolean; className: string; hidden?: boolean }) {
  const { text, streaming } = props;
  /** 后台隐藏槽位不运行逐字动画；切回前台时后台累积的文字直接并入静态前缀。 */
  const retainedVisible = useContext(ConversationVisibilityContext);
  /** 记录上一轮流状态，仅在实时流刚结束时触发短暂收尾，历史首屏直接静态显示。 */
  const [previousStreaming, setPreviousStreaming] = useState(streaming);
  const [previousVisible, setPreviousVisible] = useState(retainedVisible);
  const [draining, setDraining] = useState(false);
  const revealedFromHidden = retainedVisible && !previousVisible;
  if (streaming !== previousStreaming) {
    setPreviousStreaming(streaming);
    setDraining(retainedVisible && !revealedFromHidden && !streaming);
  }
  if (retainedVisible !== previousVisible) {
    setPreviousVisible(retainedVisible);
    if (!retainedVisible && draining) setDraining(false);
  }
  useEffect(() => {
    if (!draining) return;
    const timer = window.setTimeout(() => setDraining(false), reasoningSettleDelayMs);
    return () => window.clearTimeout(timer);
  }, [draining]);

  const animating = retainedVisible && (streaming || draining);
  /** 暂停、收尾或从后台恢复后已存在的前缀使用一个静态文本节点，避免一次性挂载大量字符动画节点。 */
  const [settledText, setSettledText] = useState(animating ? '' : text);
  if ((!animating || revealedFromHidden) && settledText !== text) setSettledText(text);
  const prefix = animating && text.startsWith(settledText) ? settledText : '';
  const tail = animating ? text.slice(prefix.length) : '';
  return (
    <div className={`session-reasoning-text ${props.className}`} hidden={props.hidden}>
      {animating ? prefix : text}
      {tail && (
        <Streamdown
          className="session-reasoning-stream"
          isAnimating
          animated={reasoningAnimation}
          components={reasoningComponents}
          parseIncompleteMarkdown={false}
          parseMarkdownIntoBlocksFn={reasoningLines}
          remarkPlugins={emptyRemarkPlugins}
          rehypePlugins={reasoningTextPlugins}
        >
          {tail}
        </Streamdown>
      )}
    </div>
  );
});

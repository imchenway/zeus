import { memo, useState, type ComponentProps } from 'react';
import { Streamdown, type AnimateOptions, type StreamdownProps } from 'streamdown';
import 'streamdown/styles.css';

/** 每字渐显 500 毫秒；一批字最多按 20 毫秒错开，积压时向 250 毫秒的目标收紧。 */
const reasoningAnimation: AnimateOptions = {
  animation: 'fadeIn',
  sep: 'char',
  duration: 500,
  easing: 'linear',
  stagger: 20,
  maxBacklogMs: 250,
};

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

/** 下一批文字到达时，已挂载的字继续按首次收到的延迟和时长渐显。 */
const ReasoningCharacter = memo(
  function ReasoningCharacter({ children, style }: ComponentProps<'span'>) {
    return (
      <span data-sd-animate="" style={style}>
        {children}
      </span>
    );
  },
  (previous, next) => previous.children === next.children,
);

/** 纯文本解析只会生成 Streamdown 的字符节点。 */
const reasoningComponents = { span: ReasoningCharacter };

/** 快照、回看和重连时直接显示原文；恢复实时输出后只让新追加的部分渐显。 */
export const SessionReasoningText = memo(function SessionReasoningText(props: { text: string; streaming: boolean; className: string; hidden?: boolean }) {
  const { text, streaming } = props;
  /** 暂停时已显示过的前缀在恢复后仍然使用一个静态文本节点。 */
  const [settledText, setSettledText] = useState(streaming ? '' : text);
  if (!streaming && settledText !== text) setSettledText(text);
  const prefix = streaming && text.startsWith(settledText) ? settledText : '';
  const tail = streaming ? text.slice(prefix.length) : '';
  return (
    <div className={`session-reasoning-text ${props.className}`} hidden={props.hidden}>
      {streaming ? prefix : text}
      {tail && (
        <Streamdown
          className="session-reasoning-stream"
          isAnimating
          animated={reasoningAnimation}
          components={reasoningComponents}
          parseIncompleteMarkdown={false}
          parseMarkdownIntoBlocksFn={reasoningLines}
          rehypePlugins={reasoningTextPlugins}
        >
          {tail}
        </Streamdown>
      )}
    </div>
  );
});

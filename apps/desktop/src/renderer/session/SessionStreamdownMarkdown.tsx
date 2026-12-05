import { conversationCjkBoundary, type ConversationFileLocation, type ConversationOpenTarget, type ConversationResource, type ConversationResourcePreview } from '@zeus/shared';
import { createContext, createElement, isValidElement, cloneElement, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type JSX, type ReactElement, type ReactNode } from 'react';
import { defaultRemarkPlugins, Streamdown, useIsCodeFenceIncomplete, type AnimateOptions, type Components, type StreamdownProps } from 'streamdown';
import 'streamdown/styles.css';
import { Button } from '../ui/Button.js';
import {
  ConversationImageResourcesContext,
  ConversationMermaidBlock,
  MAX_CONVERSATION_MARKDOWN_CHARACTERS,
  MAX_CONVERSATION_MARKDOWN_CODE_CHARACTERS,
  matchingInlineResource,
  type ConversationMarkdownPhase,
} from './ConversationMarkdown.js';
import { ConversationInlineResource, ConversationMarkdownImage, ConversationResourceCard, ConversationResourceVideo, isImageResource, isVideoResource } from './ConversationResources.js';
import { SessionCodeBlock, SessionMarkdownTable } from './SessionMarkdownBlocks.js';
import type { SessionUiLanguage } from './ThreadItemView.js';

/** 富文本流式渐显配置：英文按词、CJK 自动按单字错开淡入，列表与图片同步入场。 */
const richStreamAnimation: AnimateOptions = {
  animation: 'fadeIn',
  sep: 'word',
  duration: 400,
  easing: 'ease-out',
  stagger: 20,
  maxBacklogMs: 250,
};

/** 流式结束后等待最后一批词句完成淡入再拆除动画节点，单位为毫秒。 */
const richStreamSettleDelayMs = (richStreamAnimation.duration ?? 400) + (richStreamAnimation.maxBacklogMs ?? 250);

/** 跳过 rehype-raw 以保持与 htmlPolicy="escape" 一致：原始 HTML 自动转为纯文本且不吞掉代码泛型。 */
const safePlainRehypePlugins: NonNullable<StreamdownProps['rehypePlugins']> = [];

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
}

interface HastElementLike {
  type?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastElementLike[];
}

/** 将紧贴 CJK 或全角标点的未解析双星号配对为加粗节点，保留代码与已解析语法不变。 */
function transformCjkStrongChildren(children: MdastNode[]): MdastNode[] {
  if (!children.some((child) => child.type === 'text' && child.value?.includes('**'))) return children;
  type DelimToken = { kind: 'delim'; canOpen: boolean; canClose: boolean; cjk: boolean };
  type Piece = { kind: 'node'; node: MdastNode } | DelimToken;
  const pieces: Piece[] = [];

  for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
    const child = children[childIndex]!;
    if (child.type !== 'text' || !child.value?.includes('**')) {
      pieces.push({ kind: 'node', node: child });
      continue;
    }
    const text = child.value;
    let cursor = 0;
    let index = 0;
    while (index < text.length) {
      if (text.charCodeAt(index) !== 0x2a) {
        index += 1;
        continue;
      }
      let end = index;
      while (end < text.length && text.charCodeAt(end) === 0x2a) end += 1;
      // 只补齐双星号；单星号斜体与三星号以上交给原解析器。
      if (end - index === 2) {
        if (index > cursor) pieces.push({ kind: 'node', node: { type: 'text', value: text.slice(cursor, index) } });
        const before = index > 0 ? (Array.from(text.slice(Math.max(0, index - 2), index)).at(-1) ?? '') : childIndex > 0 && children[childIndex - 1]?.type !== 'break' ? 'x' : '';
        const after = end < text.length ? (Array.from(text.slice(end, Math.min(text.length, end + 2)))[0] ?? '') : childIndex < children.length - 1 && children[childIndex + 1]?.type !== 'break' ? 'x' : '';
        pieces.push({
          kind: 'delim',
          canOpen: Boolean(after) && !/\s/u.test(after),
          canClose: Boolean(before) && !/\s/u.test(before),
          cjk: conversationCjkBoundary.test(before) || conversationCjkBoundary.test(after),
        });
        cursor = end;
      }
      index = end;
    }
    if (cursor < text.length) pieces.push({ kind: 'node', node: { type: 'text', value: text.slice(cursor) } });
  }

  const output: MdastNode[] = [];
  const openers: Array<{ outputIndex: number; cjk: boolean }> = [];
  let changed = false;

  for (const piece of pieces) {
    if (piece.kind === 'node') {
      output.push(piece.node);
      continue;
    }
    let matched = -1;
    if (piece.canClose) {
      for (let slot = openers.length - 1; slot >= 0; slot -= 1) {
        const candidate = openers[slot]!;
        if ((candidate.cjk || piece.cjk) && candidate.outputIndex < output.length - 1) {
          matched = slot;
          break;
        }
      }
    }
    if (matched >= 0) {
      const opener = openers[matched]!;
      openers.length = matched;
      const inner = output.splice(opener.outputIndex + 1);
      output[opener.outputIndex] = { type: 'strong', children: inner };
      changed = true;
    } else if (piece.canOpen) {
      openers.push({ outputIndex: output.length, cjk: piece.cjk });
      output.push({ type: 'text', value: '**' });
    } else {
      output.push({ type: 'text', value: '**' });
    }
  }

  if (!changed) return children;
  const merged: MdastNode[] = [];
  for (const node of output) {
    const previous = merged.at(-1);
    if (node.type === 'text' && previous?.type === 'text') {
      previous.value = `${previous.value ?? ''}${node.value ?? ''}`;
    } else {
      merged.push(node);
    }
  }
  return merged;
}

/** 补齐 remark-parse 在 CJK 标点处漏判的加粗语法，与共享解析规则保持一致。 */
// ponytail: 在 mdast 阶段补配双星号，无法区分反斜杠转义后且紧贴 CJK 的成对 \*\*；若需词法级精确度再接入 micromark 扩展。
function remarkCjkStrong() {
  return (tree: unknown) => {
    const visit = (node: MdastNode) => {
      if (!node.children || node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') return;
      for (const child of node.children) visit(child);
      if (node.type !== 'strong') node.children = transformCjkStrongChildren(node.children);
    };
    if (tree && typeof tree === 'object') visit(tree as MdastNode);
  };
}

/** 在默认 GFM 与代码元信息插件后补入 CJK 加粗兼容规则。 */
const streamdownRemarkPlugins: NonNullable<StreamdownProps['remarkPlugins']> = [...Object.values(defaultRemarkPlugins), remarkCjkStrong];

const emptyResources: ConversationResource[] = [];

export interface SessionStreamdownMarkdownProps {
  text: string;
  streamId: string;
  phase: ConversationMarkdownPhase;
  animateArrival?: boolean;
  /** 助手正文的独立媒体链接可在完成态原段落位置展开。 */
  showMedia?: boolean;
  language: SessionUiLanguage;
  resources?: ConversationResource[];
  resourceEntryId?: string;
  onOpenResource?: (resource: ConversationResource, target: ConversationOpenTarget, location?: ConversationFileLocation) => void | Promise<void>;
  onLoadResourcePreview?: (resource: ConversationResource) => Promise<ConversationResourcePreview>;
  onVisibleContentChange?: () => void;
  onRenderSettledChange?: (settled: boolean) => void;
}

interface StreamdownRuntimeContextValue {
  language: SessionUiLanguage;
  phase: ConversationMarkdownPhase;
  showMedia: boolean;
  resources: ConversationResource[];
  resourceEntryId?: string;
  onOpenResource?: SessionStreamdownMarkdownProps['onOpenResource'];
  onLoadResourcePreview?: SessionStreamdownMarkdownProps['onLoadResourcePreview'];
}

const StreamdownRuntimeContext = createContext<StreamdownRuntimeContextValue | null>(null);

/** 提取子节点纯文本，用于权威资源匹配与代码块源码读取。 */
function extractReactText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractReactText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return extractReactText(node.props.children);
  return '';
}

/** 剥离末尾单换行，与围栏代码块的原始源码保持一致。 */
function trimTrailingNewline(value: string): string {
  return value.endsWith('\n') ? value.slice(0, -1) : value;
}

/** 锁定 Streamdown 动画节点的首次样式，防止词尾并入空格或标点时中断淡入。 */
const StreamdownSpan = memo(function StreamdownSpan(props: ComponentProps<'span'> & { node?: unknown }) {
  const { node: _node, style, children, ...rest } = props;
  const animated = 'data-sd-animate' in rest;
  const initialStyle = useRef(style).current;
  return (
    <span {...rest} style={animated ? initialStyle : style}>
      {children}
    </span>
  );
});

/** 仅允许页内锚点或已登记权威资源变为可点击链接；流式未闭合占位只显示文本。 */
function StreamdownSecureLink(props: ComponentProps<'a'> & { node?: unknown }) {
  const runtime = useContext(StreamdownRuntimeContext);
  const href = typeof props.href === 'string' ? props.href : '';
  const plainLabel = extractReactText(props.children).trim();
  if (!href || href.startsWith('streamdown:')) {
    return <span className="session-markdown-unavailable-resource">{props.children}</span>;
  }
  if (runtime) {
    const resource = matchingInlineResource(runtime.resources, plainLabel || href, href, 'link');
    if (resource) {
      return <ConversationInlineResource resource={resource} label={plainLabel || resource.displayName} language={runtime.language} onOpenResource={runtime.onOpenResource} />;
    }
  }
  if (href.startsWith('#')) return <a href={href}>{props.children}</a>;
  return (
    <span className="session-markdown-unavailable-resource" data-icon-tooltip={href}>
      {props.children}
    </span>
  );
}

/** 仅允许已登记的权威图片资源发起渲染，未授权外图与流式占位保持明确状态。 */
function StreamdownSecureImage(props: ComponentProps<'img'> & { node?: unknown }) {
  const runtime = useContext(StreamdownRuntimeContext);
  const imageResources = useContext(ConversationImageResourcesContext);
  const zh = (runtime?.language ?? 'en-US') === 'zh-CN';
  const src = typeof props.src === 'string' ? props.src : '';
  const fallbackLabel = zh ? '图片' : 'Image';
  const label = (typeof props.alt === 'string' && props.alt.trim()) || (typeof props.title === 'string' && props.title.trim()) || fallbackLabel;
  const incompletePlaceholder = !src || src.startsWith('streamdown:');
  const resource = !incompletePlaceholder && runtime ? matchingInlineResource(runtime.resources, label, src, 'image') : null;
  if (runtime && resource && isImageResource(resource)) {
    return <ConversationMarkdownImage resource={resource} label={label} language={runtime.language} onOpenResource={runtime.onOpenResource} onLoadResourcePreview={runtime.onLoadResourcePreview} />;
  }
  const preparing = incompletePlaceholder || runtime?.phase === 'streaming' || imageResources?.state === 'loading';
  const status = preparing ? (zh ? '正在准备图片' : 'Preparing image') : imageResources?.state === 'failed' ? (zh ? '图片加载失败' : 'Image loading failed') : zh ? '图片引用未登记' : 'Image reference is not registered';
  return (
    <span className="session-markdown-image-unavailable" role="status" aria-busy={preparing || undefined}>
      <span>{`${status}：${label}`}</span>
      {!preparing && imageResources?.reload ? (
        <Button unstyled type="button" onClick={() => Promise.resolve(imageResources.reload?.(runtime?.resourceEntryId ? [runtime.resourceEntryId] : undefined)).catch(() => undefined)}>
          {zh ? '重新加载' : 'Retry'}
        </Button>
      ) : null}
    </span>
  );
}

/** 围栏代码块复用共享 Lezer 高亮与手绘 Mermaid；行内代码沿用 .session-markdown 样式。 */
function StreamdownCode(props: ComponentProps<'code'> & { node?: unknown; 'data-block'?: string }) {
  const runtime = useContext(StreamdownRuntimeContext);
  const fenceIncomplete = useIsCodeFenceIncomplete();
  const { node: _node, className, children, ...rest } = props;
  if (!('data-block' in rest)) {
    return (
      <code className={className} {...rest}>
        {children}
      </code>
    );
  }
  const code = trimTrailingNewline(extractReactText(children));
  const codeLanguage = className?.match(/language-([^\s]+)/u)?.[1] ?? '';
  const uiLanguage = runtime?.language ?? 'en-US';
  if (codeLanguage.toLocaleLowerCase() === 'mermaid') {
    return <ConversationMermaidBlock code={code} language={uiLanguage} phase={runtime?.phase ?? 'final'} loading={fenceIncomplete} />;
  }
  return <SessionCodeBlock code={code} language={codeLanguage} uiLanguage={uiLanguage} loading={fenceIncomplete} maxCharacters={MAX_CONVERSATION_MARKDOWN_CODE_CHARACTERS} />;
}

/** 表格外层套用共享容器与 Markdown / CSV / TSV 导出工具栏。 */
function StreamdownTable(props: ComponentProps<'table'> & { node?: unknown }) {
  const runtime = useContext(StreamdownRuntimeContext);
  const { node: _node, children, ...rest } = props;
  return (
    <SessionMarkdownTable language={runtime?.language ?? 'en-US'}>
      <div className="table-node-wrapper">
        <table className="table-node" {...rest}>
          {children}
        </table>
      </div>
    </SessionMarkdownTable>
  );
}

/** 去掉 Streamdown 附带的 Tailwind 类名，透传原有语义属性和动画数据标记，直接接入 Zeus 排版样式。 */
function cleanElement<Tag extends keyof JSX.IntrinsicElements>(tag: Tag) {
  return function StreamdownNativeElement(props: ComponentProps<Tag> & { node?: unknown }) {
    const { node: _node, ...rest } = props as Record<string, unknown>;
    return createElement(tag, rest);
  };
}

/** 仅向围栏代码块的子 code 注入 data-block 标记，不额外套外层 pre。 */
function StreamdownPre(props: ComponentProps<'pre'> & { node?: unknown }) {
  const child = props.children;
  if (isValidElement(child)) {
    return cloneElement(child as ReactElement<Record<string, unknown>>, { 'data-block': 'true' });
  }
  return <pre>{child}</pre>;
}

/** 完成答复中独占段落的视频和本地网站按已登记的身份升级为块级资源。 */
function StreamdownParagraph(props: ComponentProps<'p'> & { node?: unknown }) {
  const runtime = useContext(StreamdownRuntimeContext);
  const { node, children, ...rest } = props;
  const hastNode = node && typeof node === 'object' ? (node as HastElementLike) : null;
  if (runtime?.showMedia && runtime.phase === 'final' && runtime.onOpenResource && hastNode?.children?.length === 1) {
    const only = hastNode.children[0];
    const href = only?.type === 'element' && only.tagName === 'a' && typeof only.properties?.href === 'string' ? only.properties.href : '';
    if (href && !href.startsWith('streamdown:')) {
      const label = extractReactText(children).trim();
      const resource = matchingInlineResource(runtime.resources, label || href, href, 'link');
      if (resource && isVideoResource(resource)) {
        return <ConversationResourceVideo key={`${resource.id}:${resource.updatedAt}`} resource={resource} language={runtime.language} onOpenResource={runtime.onOpenResource} />;
      }
      if (resource?.kind === 'website' && resource.local) {
        return <ConversationResourceCard resource={resource} language={runtime.language} onOpenResource={runtime.onOpenResource} />;
      }
    }
  }
  return <p {...rest}>{children}</p>;
}

const streamdownComponents: Components = {
  a: StreamdownSecureLink,
  img: StreamdownSecureImage,
  pre: StreamdownPre,
  code: StreamdownCode,
  span: StreamdownSpan,
  table: StreamdownTable,
  thead: cleanElement('thead'),
  tbody: cleanElement('tbody'),
  tr: cleanElement('tr'),
  th: cleanElement('th'),
  td: cleanElement('td'),
  p: StreamdownParagraph,
  h1: cleanElement('h1'),
  h2: cleanElement('h2'),
  h3: cleanElement('h3'),
  h4: cleanElement('h4'),
  h5: cleanElement('h5'),
  h6: cleanElement('h6'),
  ul: cleanElement('ul'),
  ol: cleanElement('ol'),
  li: cleanElement('li'),
  blockquote: cleanElement('blockquote'),
  hr: cleanElement('hr'),
  strong: cleanElement('strong'),
  sup: cleanElement('sup'),
  sub: cleanElement('sub'),
  section: cleanElement('section'),
};

/** 基于 Streamdown 的会话富文本流式组件，用于助手回复、计划与阶段说明：启用渐显、remend 防闪烁、Lezer 高亮与多格式表格导出。 */
export const SessionStreamdownMarkdown = memo(function SessionStreamdownMarkdown(props: SessionStreamdownMarkdownProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onVisibleContentChangeRef = useRef(props.onVisibleContentChange);
  const onRenderSettledChangeRef = useRef(props.onRenderSettledChange);
  onVisibleContentChangeRef.current = props.onVisibleContentChange;
  onRenderSettledChangeRef.current = props.onRenderSettledChange;

  const streaming = props.phase === 'streaming';
  const [trackedStreamId, setTrackedStreamId] = useState(props.streamId);
  const [enteredStreaming, setEnteredStreaming] = useState(streaming || Boolean(props.animateArrival));
  const [previousStreaming, setPreviousStreaming] = useState(streaming);
  const [draining, setDraining] = useState(!streaming && Boolean(props.animateArrival));

  if (trackedStreamId !== props.streamId) {
    setTrackedStreamId(props.streamId);
    setEnteredStreaming(streaming || Boolean(props.animateArrival));
    setPreviousStreaming(streaming);
    setDraining(!streaming && Boolean(props.animateArrival));
  } else {
    if ((streaming || props.animateArrival) && !enteredStreaming) {
      setEnteredStreaming(true);
      if (!streaming) setDraining(true);
    }
    if (streaming !== previousStreaming) {
      setPreviousStreaming(streaming);
      setDraining(!streaming);
    }
  }

  useEffect(() => {
    if (!draining) return;
    const timer = window.setTimeout(() => setDraining(false), richStreamSettleDelayMs);
    return () => window.clearTimeout(timer);
  }, [draining]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => onVisibleContentChangeRef.current?.());
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  const settled = props.phase === 'final' && !draining;
  useEffect(() => {
    onRenderSettledChangeRef.current?.(settled);
  }, [settled]);

  const bounded = useMemo(() => {
    if (props.text.length <= MAX_CONVERSATION_MARKDOWN_CHARACTERS) return { text: props.text, truncated: false };
    const notice = props.language === 'zh-CN' ? '内容过于复杂，已截断' : 'Content complexity truncated';
    return { text: `${props.text.slice(0, MAX_CONVERSATION_MARKDOWN_CHARACTERS)}\n\n[${notice}]`, truncated: true };
  }, [props.language, props.text]);

  const runtimeValue = useMemo<StreamdownRuntimeContextValue>(
    () => ({
      language: props.language,
      phase: props.phase,
      showMedia: Boolean(props.showMedia),
      resources: props.resources ?? emptyResources,
      resourceEntryId: props.resourceEntryId,
      onOpenResource: props.onOpenResource,
      onLoadResourcePreview: props.onLoadResourcePreview,
    }),
    [props.language, props.onLoadResourcePreview, props.onOpenResource, props.phase, props.resourceEntryId, props.resources, props.showMedia],
  );

  const isAnimating = streaming || draining;
  const streamMode = enteredStreaming ? 'streaming' : 'static';

  return (
    <StreamdownRuntimeContext.Provider value={runtimeValue}>
      <div
        ref={rootRef}
        className="session-markdown zeus-fidelity-markdown session-conversation-markdown session-streamdown-markdown"
        data-markdown-phase={props.phase}
        data-render-settled={settled || undefined}
        data-stream-id={props.streamId}
        data-truncated={bounded.truncated || undefined}
      >
        <Streamdown
          className="session-streamdown-root"
          mode={streamMode}
          isAnimating={isAnimating}
          animated={isAnimating ? richStreamAnimation : false}
          parseIncompleteMarkdown={streaming}
          components={streamdownComponents}
          remarkPlugins={streamdownRemarkPlugins}
          rehypePlugins={safePlainRehypePlugins}
        >
          {bounded.text}
        </Streamdown>
      </div>
    </StreamdownRuntimeContext.Provider>
  );
});

import type { ConversationFileLocation, ConversationOpenTarget, ConversationResource, ConversationResourcePreview } from '@zeus/shared';
import { conversationFileLocationFromReference, conversationMarkdownReferences, enableConversationCjkStrong, filePreviewLimits, normalizeConversationResourceReference } from '@zeus/shared';
import MarkdownRender, { ParagraphNode, TableNode, setCustomComponents, type CustomComponentMap, type NodeComponentProps, type NodeRendererProps } from 'markstream-react';
import 'markstream-react/index.css';
// 公式与字体资源随应用打包，供所有 Markdown 展示入口共用。
import 'katex/dist/katex.min.css';
import { memo, createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { ConversationMermaidBlock, preloadConversationDiagram } from './ConversationMermaid.js';
import { ConversationInlineResource, ConversationMarkdownImage, ConversationResourceCard, ConversationResourceVideo, isImageResource, isVideoResource } from './ConversationResources.js';
import { SessionCodeBlock, SessionMarkdownTable } from './SessionMarkdownBlocks.js';
import { MarkdownDocumentOutline } from './MarkdownDocumentOutline.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { Button } from '../ui/Button.js';

export { ConversationMermaidBlock, preloadConversationDiagram };

export type ConversationMarkdownPhase = 'streaming' | 'final';

export function conversationMarkdownPhaseForStatus(status: string): ConversationMarkdownPhase {
  return status === 'completed' || status === 'failed' || status === 'interrupted' ? 'final' : 'streaming';
}

export const MAX_CONVERSATION_MARKDOWN_CHARACTERS = 200_000;
export const MAX_CONVERSATION_MARKDOWN_CODE_CHARACTERS = 50_000;
export const MAX_CONVERSATION_MARKDOWN_TOP_LEVEL_NODES = 512;
export const MAX_CONVERSATION_MARKDOWN_NODES = 4_096;

const CUSTOM_COMPONENTS_ID = 'zeus-conversation-markdown';
const STRUCTURED_CUSTOM_COMPONENTS_ID = 'zeus-conversation-markdown-structured';
/** 媒体段落仅在助手正文中覆盖默认段落渲染。 */
const MEDIA_CUSTOM_COMPONENTS_ID = 'zeus-conversation-markdown-media';
const EMPTY_RESOURCES: ConversationResource[] = [];
const CHILD_ARRAY_FIELDS = ['children', 'items', 'rows', 'cells', 'term', 'definition'] as const;
/** 由运行库按帧释放增量；小片段平滑呈现，积压与完成内容及时追齐。 */
const SMOOTH_STREAMING_OPTIONS = {
  /** 正常片段每帧约呈现一到两字，避免一次刷新耗尽整个片段。 */
  minCharsPerSecond: 60,
  /** 大批到达仍允许快速追赶，不用固定打字速度拖延完整回复。 */
  maxCharsPerSecond: 100_000,
  /** 以短缓冲平摊收包间隔，单位为毫秒。 */
  targetLatencyMs: 180,
  /** 积压时缩短目标延迟，单位为毫秒。 */
  catchUpLatencyMs: 80,
  /** 普通句子保持平滑，超过此字数才进入快速追赶。 */
  catchUpThreshold: 256,
  /** 跟随浏览器绘制，限制每秒 Markdown 更新次数。 */
  maxCommitFps: 60,
  /** 首个片段到达后立即开始呈现，不额外等待启动计时。 */
  startDelayMs: 0,
  /** 保留大段输出的单帧追赶能力。 */
  maxCharsPerCommit: 2_048,
  /** 完成时立即显示剩余内容，不继续播放打字效果。 */
  flushOnFinish: true,
} as const;

/** Markdown 内容和操作提示统一跟随当前界面语言。 */
const labels = {
  'zh-CN': {
    image: '图片',
    contentTruncated: '内容过于复杂，已截断',
    codeTruncated: '代码块过长，已截断',
  },
  'en-US': {
    image: 'Image',
    contentTruncated: 'Content complexity truncated',
    codeTruncated: 'Code block truncated',
  },
} as const;

export interface ConversationMarkdownProps {
  text: string;
  streamId: string;
  phase: ConversationMarkdownPhase;
  /** 实时首段一次性完成时仍淡入；历史水合和虚拟列表恢复不重播。 */
  animateArrival?: boolean;
  language: SessionUiLanguage;
  resources?: ConversationResource[];
  /** 原消息的持久身份，用于补登记尚无资源编号的图片。 */
  resourceEntryId?: string;
  onOpenResource?: (resource: ConversationResource, target: ConversationOpenTarget, location?: ConversationFileLocation) => void | Promise<void>;
  onLoadResourcePreview?: (resource: ConversationResource) => Promise<ConversationResourcePreview>;
  onVisibleContentChange?: () => void;
  /** 报告最终正文是否已渲染完成，可用于启用依赖正文位置的操作。 */
  onRenderSettledChange?: (ready: boolean) => void;
  /** 助手正文的独立媒体链接可在原段落位置展开。 */
  showMedia?: boolean;
  /** 用户消息中的结构化引用标签，按原标签文本渲染为胶囊而不是普通 Markdown 文本。 */
  structuredTokens?: readonly StructuredMessageToken[];
  /** 编辑器等场景可主动关闭流式分批；已完成正文默认一次呈现。 */
  renderImmediately?: boolean;
  /** 文件阅读使用读取上限和屏外延迟绘制，不套用会话的正文、代码与节点截断。 */
  documentMode?: boolean;
  /** 备注等内嵌正文可沿用文档渲染而不占用大纲控件。 */
  showDocumentOutline?: boolean;
  /** 输入框可替换表格交互，单元格解析、安全链接和内联格式仍沿用正文渲染。 */
  customComponentsId?: string;
  /** 源码页提供自己的已授权相对资源解析，不伪造会话资源身份。 */
  filePreview?: {
    /** 只返回当前文件预览授权下的图片地址。 */
    imageUrl(path: string): string | undefined;
    /** 文件链接由源码页打开，不改变会话路由。 */
    openLink(path: string): void | Promise<void>;
  };
}

export type StructuredMessageToken = {
  label: string;
  kind: 'skill' | 'plugin' | 'plugin-skill' | 'computer' | 'native-command';
};

interface MarkdownRuntimeContextValue {
  /** 缺失图片的重试目标属于当前正文。 */
  resourceEntryId?: string;
  language: SessionUiLanguage;
  /** 正文整体是否已经结束生成，用于判断图表代码块是否还会继续增长。 */
  phase: ConversationMarkdownPhase;
  /** 文件代码块保留读取到的完整源码，仍按纯文本显示。 */
  documentMode?: boolean;
  resources: ConversationResource[];
  onOpenResource?: ConversationMarkdownProps['onOpenResource'];
  onLoadResourcePreview?: ConversationMarkdownProps['onLoadResourcePreview'];
  structuredTokens?: readonly StructuredMessageToken[];
  /** 文件预览能力只由受信源码页提供。 */
  filePreview?: ConversationMarkdownProps['filePreview'];
}

interface MarkstreamNode {
  type: string;
  raw?: string;
  loading?: boolean;
  content?: string;
  text?: string;
  code?: string;
  diff?: boolean;
  href?: string;
  src?: string;
  alt?: string;
  title?: string | null;
  language?: string;
  header?: MarkstreamNode | boolean;
  children?: MarkstreamNode[];
  items?: MarkstreamNode[];
  rows?: MarkstreamNode[];
  cells?: MarkstreamNode[];
  term?: MarkstreamNode[];
  definition?: MarkstreamNode[];
  [key: string]: unknown;
}

const MarkdownRuntimeContext = createContext<MarkdownRuntimeContextValue | null>(null);

/** 同一会话中的图片共用资源水合状态和显式重读入口，不触及正文身份。 */
export const ConversationImageResourcesContext = createContext<{
  /** 资源页未读取或正在恢复时不能声称图片不可用。 */
  state: 'loading' | 'ready' | 'failed';
  /** 按持久消息补登记资源后重新读取。 */
  reload?: (recoverEntryIds?: readonly string[]) => void | Promise<void>;
} | null>(null);

/** 每张 Markdown 图片分别核对，已有一张图片不能掩盖其余缺失资源。 */
export function hasMissingMarkdownImages(text: string, resources: ConversationResource[]): boolean {
  for (const match of conversationMarkdownReferences(text).filter((reference) => reference.image)) {
    /** 解析仅用于发现缺失，真正加载仍走已授权资源编号。 */
    const resource = matchingInlineResource(resources, match.label, match.href, 'image');
    if (!resource || !isImageResource(resource)) return true;
  }
  return false;
}

/** 会话正文共用安全 Markdown 渲染与增量显示策略。 */
export const ConversationMarkdown = memo(function ConversationMarkdown(props: ConversationMarkdownProps) {
  /** 本次挂载中收到实时正文后，完成事件只结束节流，不截断文字淡入。 */
  const motion = useRef({ streamId: props.streamId, enabled: false });
  if (motion.current.streamId !== props.streamId) motion.current = { streamId: props.streamId, enabled: false };
  motion.current.enabled ||= props.phase === 'streaming' || Boolean(props.animateArrival);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onVisibleContentChangeRef = useRef(props.onVisibleContentChange);
  /** 回调更新不影响当前正文的渲染状态。 */
  const onRenderSettledChangeRef = useRef(props.onRenderSettledChange);
  const [settled, setSettled] = useState(() => props.phase === 'final');
  const lastReportedSettledRef = useRef<boolean | null>(null);
  const languageLabels = labels[props.language];
  onVisibleContentChangeRef.current = props.onVisibleContentChange;
  onRenderSettledChangeRef.current = props.onRenderSettledChange;

  const bounded = useMemo(() => boundConversationMarkdown(props.text, props.language, props.documentMode), [props.documentMode, props.language, props.text]);
  const customId = props.customComponentsId ?? (props.structuredTokens?.length ? STRUCTURED_CUSTOM_COMPONENTS_ID : props.showMedia ? MEDIA_CUSTOM_COMPONENTS_ID : CUSTOM_COMPONENTS_ID);
  const parseOptions = useMemo<NonNullable<NodeRendererProps['parseOptions']>>(
    () => ({
      reuseStableTopLevelNodes: true,
      streamParse: 'auto',
      // 所有链接都进入 Zeus 自定义节点；节点仅在页内锚点或权威资源匹配成功后才会变为可点击。
      validateLink: (href: string) => Boolean(href.trim()),
      // 文件保留完整语法树，由浏览器延迟绘制屏外内容；会话继续限制语法树规模。
      postTransformNodes: props.documentMode ? undefined : (nodes: MarkstreamNode[]) => limitParsedNodes(nodes, languageLabels.contentTruncated),
    }),
    [languageLabels.contentTruncated, props.documentMode],
  );
  const contextValue = useMemo<MarkdownRuntimeContextValue>(
    () => ({
      language: props.language,
      phase: props.phase,
      documentMode: props.documentMode,
      resources: props.resources ?? EMPTY_RESOURCES,
      resourceEntryId: props.resourceEntryId,
      onOpenResource: props.onOpenResource,
      onLoadResourcePreview: props.onLoadResourcePreview,
      structuredTokens: props.structuredTokens,
      filePreview: props.filePreview,
    }),
    [props.documentMode, props.language, props.onLoadResourcePreview, props.onOpenResource, props.phase, props.resources, props.resourceEntryId, props.structuredTokens, props.filePreview],
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    // ResizeObserver 已在绘制前合并尺寸变化；此处再等一帧会把正文增高与贴底拆开。
    const observer = new ResizeObserver(() => onVisibleContentChangeRef.current?.());
    observer.observe(root);
    return () => {
      observer.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    /** 正文标记和依赖选区的操作使用同一次渲染检查，避免重复触发同值重绘。 */
    const reportSettled = (ready: boolean) => {
      setSettled((current) => (current === ready ? current : ready));
      if (lastReportedSettledRef.current !== ready) {
        lastReportedSettledRef.current = ready;
        onRenderSettledChangeRef.current?.(ready);
      }
    };
    if (props.phase !== 'final') {
      reportSettled(false);
      return;
    }
    // 绝大多数历史正文无占位节点，首帧同步确认稳定后直接结束，避免全列表二次重绘和常驻 MutationObserver。
    if (!root.querySelector('.node-placeholder')) {
      reportSettled(true);
      return () => {
        if (lastReportedSettledRef.current) {
          lastReportedSettledRef.current = false;
          onRenderSettledChangeRef.current?.(false);
        }
      };
    }
    reportSettled(false);
    let frame = 0;
    const inspect = () => {
      frame = 0;
      const ready = !root.querySelector('.node-placeholder');
      reportSettled(ready);
      if (ready) observer.disconnect();
    };
    const scheduleInspect = () => {
      if (!frame) frame = requestAnimationFrame(inspect);
    };
    const observer = new MutationObserver(scheduleInspect);
    observer.observe(root, { childList: true, subtree: true });
    scheduleInspect();
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      if (lastReportedSettledRef.current) {
        lastReportedSettledRef.current = false;
        onRenderSettledChangeRef.current?.(false);
      }
    };
  }, [bounded.text, props.phase, props.streamId]);

  return (
    <MarkdownRuntimeContext.Provider value={contextValue}>
      <div
        ref={rootRef}
        className="session-markdown zeus-fidelity-markdown session-conversation-markdown"
        data-markdown-phase={props.phase}
        data-render-settled={settled || undefined}
        data-stream-id={props.streamId}
        data-truncated={bounded.truncated || undefined}
        data-document-mode={props.documentMode || undefined}
      >
        {props.documentMode && props.showDocumentOutline !== false ? <MarkdownDocumentOutline key={props.streamId} root={rootRef} language={props.language} /> : null}
        <MarkdownRender
          content={bounded.text}
          final={props.phase === 'final'}
          parseOptions={parseOptions}
          customMarkdownIt={enableConversationCjkStrong}
          customId={customId}
          indexKey={props.streamId}
          htmlPolicy="escape"
          typewriter={false}
          // 最终批次仍淡入新增文字，完整历史与已经读过的文字不重复入场。
          fade={motion.current.enabled && !props.renderImmediately}
          smoothStreaming={props.phase === 'streaming' && !props.renderImmediately}
          smoothStreamingOptions={SMOOTH_STREAMING_OPTIONS}
          // 文字已有按帧调度；节点直接挂载，避免每个新段落先闪占位条再改变高度。
          batchRendering={false}
          deferNodesUntilVisible={false}
          maxLiveNodes={0}
          renderCodeBlocksAsPre
          codeBlockStream={false}
          showTooltips={false}
        />
      </div>
    </MarkdownRuntimeContext.Provider>
  );
});

/** 完成答复中独占段落的视频和本地网站按已登记的身份呈现。 */
function ConversationParagraphNode(props: ComponentProps<typeof ParagraphNode>) {
  /** 流式正文的最后一段可能继续追加文字，完成后再确定它是否独占一段。 */
  const runtime = useContext(MarkdownRuntimeContext);
  if (runtime?.phase === 'final' && runtime.onOpenResource && props.node.children?.length === 1) {
    /** 只有普通 Markdown 链接可以升级为块级资源。 */
    const link = props.node.children[0];
    if (link?.type === 'link' && link.href) {
      /** 使用和普通内联链接一致的身份匹配。 */
      const resource = matchingInlineResource(runtime.resources, link.text || link.href, link.href, 'link');
      if (resource && isVideoResource(resource)) {
        return <ConversationResourceVideo key={`${resource.id}:${resource.updatedAt}`} resource={resource} language={runtime.language} onOpenResource={runtime.onOpenResource} />;
      }
      if (resource?.kind === 'website' && resource.local) {
        return <ConversationResourceCard resource={resource} language={runtime.language} onOpenResource={runtime.onOpenResource} />;
      }
    }
  }
  return <ParagraphNode {...props} />;
}

/** 链接以授权资源是否就绪为准，解析器缓存的流式标记不能遮住已完成链接。 */
function SecureLinkNode(props: NodeComponentProps<MarkstreamNode>) {
  const runtime = useContext(MarkdownRuntimeContext);
  const href = typeof props.node.href === 'string' ? props.node.href : '';
  const label = typeof props.node.text === 'string' && props.node.text ? props.node.text : href;
  if (!runtime || !href) {
    return <span className="session-markdown-unavailable-resource">{label}</span>;
  }
  const resource = matchingInlineResource(runtime.resources, label, href, 'link');
  if (resource) {
    return <ConversationInlineResource resource={resource} label={label || resource.displayName} language={runtime.language} onOpenResource={runtime.onOpenResource} />;
  }
  if (runtime.filePreview) {
    return (
      <a
        href="#"
        onClick={(event) => {
          event.preventDefault();
          return runtime.filePreview?.openLink(href);
        }}
      >
        {label}
      </a>
    );
  }
  if (href.startsWith('#')) return <a href={href}>{label}</a>;
  return (
    <span className="session-markdown-unavailable-resource" data-icon-tooltip={href}>
      {label}
    </span>
  );
}

function SecureImageNode(props: NodeComponentProps<MarkstreamNode>) {
  const runtime = useContext(MarkdownRuntimeContext);
  /** 流式节点和资源归档各自就绪，不能由节点缓存的 loading 标记阻挡已授权图片。 */
  const imageResources = useContext(ConversationImageResourcesContext);
  const src = typeof props.node.src === 'string' ? props.node.src : '';
  const fallbackLabel = runtime?.language === 'zh-CN' ? labels['zh-CN'].image : labels['en-US'].image;
  const label = (typeof props.node.alt === 'string' && props.node.alt.trim()) || (typeof props.node.title === 'string' && props.node.title.trim()) || fallbackLabel;
  const resource = runtime ? matchingInlineResource(runtime.resources, label, src, 'image') : null;
  /** 项目文件图片使用已授权的预览 URL，会话资源仍走原有链路。 */
  const fileImage = !resource ? runtime?.filePreview?.imageUrl(src) : undefined;
  if (fileImage) return <SourcePreviewImage key={fileImage} url={fileImage} label={label} language={runtime?.language ?? 'en-US'} />;
  if (!runtime || !resource || !isImageResource(resource)) {
    /** 正文生成与资源水合均未结束时保持真实的准备状态。 */
    const preparing = runtime?.phase === 'streaming' || imageResources?.state === 'loading';
    /** 已结束但元数据缺失与实际读取失败使用不同提示。 */
    const status = preparing
      ? runtime?.language === 'zh-CN'
        ? '正在准备图片'
        : 'Preparing image'
      : imageResources?.state === 'failed'
        ? runtime?.language === 'zh-CN'
          ? '图片加载失败'
          : 'Image loading failed'
        : runtime?.language === 'zh-CN'
          ? '图片引用未登记'
          : 'Image reference is not registered';
    return (
      <span className="session-markdown-image-unavailable" role="status" aria-busy={preparing || undefined}>
        <span>{`${status}：${label}`}</span>
        {!preparing && imageResources?.reload ? (
          <Button
            unstyled
            type="button"
            onClick={() => {
              return Promise.resolve(imageResources.reload?.(runtime?.resourceEntryId ? [runtime.resourceEntryId] : undefined)).catch(() => undefined);
            }}
          >
            {runtime?.language === 'zh-CN' ? '重新加载' : 'Retry'}
          </Button>
        ) : null}
      </span>
    );
  }
  return <ConversationMarkdownImage resource={resource} label={label} language={runtime.language} onOpenResource={runtime.onOpenResource} onLoadResourcePreview={runtime.onLoadResourcePreview} />;
}

/** 图片解码失败时保留文件说明，不影响文档其余部分。 */
function SourcePreviewImage(props: { url: string; label: string; language: SessionUiLanguage }) {
  /** 图片身份变化通过 key 重新开始解码。 */
  const [failed, setFailed] = useState(false);
  return failed ? (
    <span role="status">
      {props.language === 'zh-CN' ? '图片不可用：' : 'Image unavailable: '}
      {props.label}
    </span>
  ) : (
    <img className="project-source-markdown-image" src={props.url} alt={props.label} loading="lazy" onError={() => setFailed(true)} />
  );
}

/** diff 围栏使用原文显示和复制，保留增删标记、补丁头和缩进。 */
function SecureCodeBlockNode({ node }: NodeComponentProps<MarkstreamNode>) {
  const runtime = useContext(MarkdownRuntimeContext);
  const code = node.diff ? node.raw : node.code;
  const language = node.diff ? 'diff' : node.language;
  return (
    <SessionCodeBlock
      code={typeof code === 'string' ? code : ''}
      language={typeof language === 'string' ? language : ''}
      uiLanguage={runtime?.language ?? 'en-US'}
      loading={Boolean(node.loading)}
      maxCharacters={runtime?.documentMode ? undefined : MAX_CONVERSATION_MARKDOWN_CODE_CHARACTERS}
    />
  );
}

/** 会话正文中的 Mermaid 围栏直接转交缓存化图表组件。 */
function ConversationMermaidNode({ node }: NodeComponentProps<MarkstreamNode>) {
  const runtime = useContext(MarkdownRuntimeContext);
  return <ConversationMermaidBlock code={typeof node.code === 'string' ? node.code : ''} language={runtime?.language ?? 'en-US'} phase={runtime?.phase ?? 'streaming'} loading={Boolean(node.loading)} />;
}

/** 表格沿用原生渲染并复用共享表格容器与多格式导出，保留对齐和内联格式。 */
function ConversationTableNode(props: ComponentProps<typeof TableNode>) {
  const language = useContext(MarkdownRuntimeContext)?.language ?? 'en-US';
  /** 解析器会移除分隔行和竖线转义，按单元格重建完整表格语法。 */
  const header: MarkstreamNode[] = props.node.header?.cells ?? [];
  /** 单元格原文保留内联格式；恢复被表格解析器消耗的竖线转义。 */
  const rows = [header, ...(props.node.rows ?? []).map((row: MarkstreamNode) => row.cells ?? [])].map((cells: MarkstreamNode[]) => `| ${cells.map((cell) => (cell.raw ?? '').replaceAll('|', '\\|')).join(' | ')} |`);
  /** 分隔行保留每列显式对齐方式。 */
  const separator = `| ${header.map((cell) => (cell.align === 'center' ? ':---:' : cell.align === 'right' ? '---:' : cell.align === 'left' ? ':---' : '---')).join(' | ')} |`;
  /** 空表头尚未完成时不提供无效的复制内容。 */
  const markdown = header.length ? [rows[0], separator, ...rows.slice(1)].join('\n') : '';
  return (
    <SessionMarkdownTable language={language} markdown={markdown}>
      <TableNode {...props} />
    </SessionMarkdownTable>
  );
}

/** 用户消息已完成的文本节点只按原标签切出结构化胶囊，普通 Markdown 结构仍由外层节点处理。 */
function StructuredTextNode(props: NodeComponentProps<MarkstreamNode>) {
  const runtime = useContext(MarkdownRuntimeContext);
  const content = typeof props.node.content === 'string' ? props.node.content : '';
  if (!runtime?.structuredTokens?.length || !content) return <>{content}</>;
  return <>{renderStructuredInlineText(content, runtime.structuredTokens)}</>;
}

function renderStructuredInlineText(content: string, tokens: readonly StructuredMessageToken[]): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = 0;
  while (cursor < content.length) {
    let nextIndex = content.length;
    let nextToken: StructuredMessageToken | null = null;
    for (const token of tokens) {
      if (!token.label) continue;
      const index = content.indexOf(token.label, cursor);
      if (index >= 0 && index < nextIndex) {
        nextIndex = index;
        nextToken = token;
      }
    }
    if (!nextToken) {
      parts.push(content.slice(cursor));
      break;
    }
    if (nextIndex > cursor) parts.push(content.slice(cursor, nextIndex));
    parts.push(
      <span key={`${nextIndex}:${nextToken.label}`} className="session-user-message-token" data-kind={nextToken.kind}>
        {nextToken.label}
      </span>,
    );
    cursor = nextIndex + nextToken.label.length;
  }
  return parts;
}

/** 各 Markdown 展示入口共用安全节点，输入框只扩展表格的编辑交互。 */
export const conversationMarkdownComponents = {
  link: SecureLinkNode,
  image: SecureImageNode,
  code_block: SecureCodeBlockNode,
  table: ConversationTableNode,
  // 所有服务商共用图表预览；普通代码块仍保留原有复制与长度限制。
  mermaid: ConversationMermaidNode,
  infographic: SecureCodeBlockNode,
  d2: SecureCodeBlockNode,
  d2lang: SecureCodeBlockNode,
} as unknown as CustomComponentMap;

setCustomComponents(CUSTOM_COMPONENTS_ID, conversationMarkdownComponents);
setCustomComponents(MEDIA_CUSTOM_COMPONENTS_ID, { ...conversationMarkdownComponents, paragraph: ConversationParagraphNode });
setCustomComponents(STRUCTURED_CUSTOM_COMPONENTS_ID, { ...conversationMarkdownComponents, text: StructuredTextNode } as CustomComponentMap);

/** 文件遵守现有读取上限；会话额外限制正文和代码块，避免流式输出持续增长。 */
function boundConversationMarkdown(text: string, language: SessionUiLanguage, documentMode = false): { text: string; truncated: boolean } {
  const languageLabels = labels[language];
  /** 文件读取已经限制字节数，此处再限制字符数，保护独立使用组件的调用方。 */
  const characterLimit = documentMode ? filePreviewLimits.text : MAX_CONVERSATION_MARKDOWN_CHARACTERS;
  const documentTruncated = text.length > characterLimit;
  const boundedText = documentTruncated ? `${text.slice(0, characterLimit)}\n\n[${languageLabels.contentTruncated}]` : text;
  const codeBounded = documentMode ? { text: boundedText, truncated: false } : boundMarkdownCodeBlocks(boundedText, languageLabels.codeTruncated);
  return { text: codeBounded.text, truncated: documentTruncated || codeBounded.truncated };
}

function boundMarkdownCodeBlocks(text: string, truncationLabel: string): { text: string; truncated: boolean } {
  const lines = text.replace(/\r\n?/gu, '\n').split('\n');
  const output: string[] = [];
  let fence: string | null = null;
  let codeCharacters = 0;
  let blockTruncated = false;
  let truncated = false;
  for (const line of lines) {
    const marker = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1] ?? null;
    if (!fence && marker) {
      fence = marker;
      codeCharacters = 0;
      blockTruncated = false;
      output.push(line);
      continue;
    }
    if (fence && marker?.startsWith(fence[0]!) && marker.length >= fence.length) {
      if (blockTruncated) output.push(`[${truncationLabel}]`);
      output.push(line);
      fence = null;
      continue;
    }
    if (!fence) {
      output.push(line);
      continue;
    }
    const remaining = MAX_CONVERSATION_MARKDOWN_CODE_CHARACTERS - codeCharacters;
    if (remaining > 0) output.push(line.slice(0, remaining));
    codeCharacters += line.length + 1;
    if (codeCharacters > MAX_CONVERSATION_MARKDOWN_CODE_CHARACTERS) {
      blockTruncated = true;
      truncated = true;
    }
  }
  if (fence && blockTruncated) output.push(`[${truncationLabel}]`);
  return { text: output.join('\n'), truncated };
}

function limitParsedNodes<T>(rawNodes: T, truncationLabel: string): T {
  if (!Array.isArray(rawNodes)) return rawNodes;
  const nodes = rawNodes as MarkstreamNode[];
  const totalNodes = countNodes(nodes, MAX_CONVERSATION_MARKDOWN_NODES + 1);
  if (nodes.length <= MAX_CONVERSATION_MARKDOWN_TOP_LEVEL_NODES && totalNodes <= MAX_CONVERSATION_MARKDOWN_NODES) return rawNodes;

  const budget = { remaining: MAX_CONVERSATION_MARKDOWN_NODES - 2, truncated: nodes.length > MAX_CONVERSATION_MARKDOWN_TOP_LEVEL_NODES };
  const limited: MarkstreamNode[] = [];
  for (const node of nodes.slice(0, MAX_CONVERSATION_MARKDOWN_TOP_LEVEL_NODES - 1)) {
    if (budget.remaining < minimumNodeCost(node)) {
      budget.truncated = true;
      break;
    }
    limited.push(limitNode(node, budget));
    if (budget.remaining <= 0) break;
  }
  if (limited.length < nodes.length) budget.truncated = true;
  if (budget.truncated) {
    limited.push({
      type: 'paragraph',
      raw: truncationLabel,
      children: [{ type: 'text', raw: truncationLabel, content: truncationLabel }],
    });
  }
  return limited as T;
}

function limitNode(node: MarkstreamNode, budget: { remaining: number; truncated: boolean }): MarkstreamNode {
  budget.remaining -= 1;
  const limited: MarkstreamNode = { ...node };
  if (isMarkstreamNode(node.header)) limited.header = limitNode(node.header, budget);
  for (const field of CHILD_ARRAY_FIELDS) {
    const children = node[field];
    if (!Array.isArray(children)) continue;
    const limitedChildren: MarkstreamNode[] = [];
    for (const child of children) {
      if (budget.remaining < minimumNodeCost(child)) {
        budget.truncated = true;
        break;
      }
      limitedChildren.push(limitNode(child, budget));
    }
    if (limitedChildren.length < children.length) budget.truncated = true;
    limited[field] = limitedChildren;
  }
  return limited;
}

function minimumNodeCost(node: MarkstreamNode): number {
  return isMarkstreamNode(node.header) ? 2 : 1;
}

function countNodes(nodes: MarkstreamNode[], stopAfter: number): number {
  let count = 0;
  const visit = (node: MarkstreamNode) => {
    count += 1;
    if (count >= stopAfter) return;
    if (isMarkstreamNode(node.header)) visit(node.header);
    for (const field of CHILD_ARRAY_FIELDS) {
      const children = node[field];
      if (!Array.isArray(children)) continue;
      for (const child of children) {
        visit(child);
        if (count >= stopAfter) return;
      }
    }
  };
  for (const node of nodes) {
    visit(node);
    if (count >= stopAfter) break;
  }
  return count;
}

function isMarkstreamNode(value: unknown): value is MarkstreamNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && typeof (value as { type?: unknown }).type === 'string';
}

/** 正文渲染与缺失资源检测共用匹配规则，打开仍使用登记身份。 */
export function matchingInlineResource(resources: ConversationResource[], label: string, href: string, referenceKind?: 'image' | 'link'): ConversationResource | null {
  /** 完整引用优先于旧记录的相对路径匹配，同名文件可以各自打开。 */
  const reference = normalizeConversationResourceReference(href);
  /** 图片按完整来源匹配，同说明不能替代资源身份。 */
  const exactImage = resources.find((candidate) => candidate.presentation === 'inline' && candidate.kind === 'attachment' && candidate.sourceReference && normalizeConversationResourceReference(candidate.sourceReference) === reference);
  /** 文件的完整 Markdown 目标优先于相对路径或文件名。 */
  const exactFile = resources.find((candidate) => {
    if (candidate.presentation !== 'inline' || candidate.kind !== 'file') return false;
    const source = candidate.externalReference ?? candidate.sourceReference;
    return source && normalizeConversationResourceReference(source) === reference;
  });
  /** 图片与下载可引用同一原文件，sandbox 下载仍须找到自己的文件授权。 */
  const sandbox = /^sandbox:/iu.test(reference);
  const exact = referenceKind === 'link' ? (exactFile ?? (sandbox ? undefined : exactImage)) : (exactImage ?? exactFile);
  if (sandbox && !exact) return null;
  /** 旧记录若存在同说明图片则拒绝猜测；新记录始终按完整引用匹配。 */
  const legacyImages = resources.filter((candidate) => candidate.kind === 'attachment' && !candidate.sourceReference && candidate.displayName === label);
  const candidates = legacyImages.length > 1 ? resources.filter((candidate) => !legacyImages.includes(candidate)) : resources;
  const resource =
    exact ??
    candidates.find((candidate) => candidate.presentation === 'inline' && candidate.displayName === label && inlineResourceMatches(candidate, label, href)) ??
    candidates.find((candidate) => candidate.presentation === 'inline' && inlineResourceMatches(candidate, label, href));
  if (!resource) return null;
  /** 位置属于本次点击，访问权限始终使用已登记的资源身份。 */
  const location = resource.kind === 'file' ? (conversationFileLocationFromReference(href) ?? conversationFileLocationFromReference(label) ?? resource.location) : undefined;
  return resource.kind === 'file' && location ? { ...resource, location } : resource;
}

/** 按已登记资源核对链接目标，说明标签不充当文件路径。 */
function inlineResourceHrefMatches(resource: ConversationResource, href: string): boolean {
  if (resource.presentation !== 'inline') return false;
  if (resource.kind === 'website') {
    try {
      return new URL(href).href === resource.url;
    } catch {
      return false;
    }
  }
  if (resource.kind === 'attachment' || resource.externalReference || resource.sourceReference) return false;
  const reference = decodeReferencePath(href);
  // 带目录的引用按完整路径匹配，只有裸文件名才允许省略目录。
  return reference === resource.projectRelativePath || reference.endsWith(`/${resource.projectRelativePath}`) || (!reference.includes('/') && reference === resource.projectRelativePath.split('/').at(-1));
}

/** 正文与资源卡共用受信资源；历史元数据未提供网址时按名称回接，打开仍使用资源编号。 */
function inlineResourceMatches(resource: ConversationResource, label: string, href: string): boolean {
  if (resource.kind === 'website') {
    try {
      return new URL(href).href === new URL(resource.url).href;
    } catch {
      return resource.displayName === label;
    }
  }
  if (resource.kind === 'attachment') return resource.sourceReference ? normalizeConversationResourceReference(resource.sourceReference) === normalizeConversationResourceReference(href) : resource.displayName === label;
  // 相同的“代码位置”标签不能把另一份文件的行号带入当前文件。
  return inlineResourceHrefMatches(resource, href);
}

/** 先规范化路径编码，再分离引用位置，访问仍要求匹配已登记资源。 */
function decodeReferencePath(href: string): string {
  let value = href.replace(/^file:\/\//iu, '');
  try {
    value = decodeURIComponent(value);
  } catch {
    // 非法编码保留原值，且仍需匹配权威资源后才能获得打开权限。
  }
  /** 与服务端在 Windows 返回的项目相对路径使用相同分隔符。 */
  if (typeof navigator !== 'undefined' && navigator.platform.startsWith('Win')) value = value.replace(/\\/gu, '/');
  // 先解码再去除位置，百分号编码的行号也必须落在同一文件上。
  return value
    .replace(/#L\d+(?:-L?\d+)?$/iu, '')
    .replace(/:L\d+(?:-L?\d+)?$/iu, '')
    .replace(/:\d+(?::\d+)?$/u, '');
}

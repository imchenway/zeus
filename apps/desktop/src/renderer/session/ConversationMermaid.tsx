import { CopyIcon as Copy } from '@phosphor-icons/react/dist/csr/Copy';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import { Button } from '../ui/Button.js';
import { copyText } from '../ui/clipboard.js';
import { MessageCheckIcon } from './SessionMessageIcons.js';
import type { SessionUiLanguage } from './ThreadItemView.js';
import './conversationMermaid.css';

type MermaidRuntime = (typeof import('mermaid'))['default'];
type MermaidFlowchartLayout = keyof typeof handDrawnFlowchartLayouts;
type MermaidRenderPriority = 'high' | 'low';

interface MermaidStyleMeta {
  useDefaultTheme: boolean;
  handDrawn: boolean;
  horizontalDirectionOffset?: number;
}

interface CachedMermaidSvg {
  svg: string;
  renderId: string;
  bytes: number;
  minimumWidth?: number;
}

/** 成品 SVG 的进程级 LRU 上限：控制常驻内存同时覆盖多会话高频切换。 */
const MAX_MERMAID_SVG_CACHE_ENTRIES = 80;
/** 成品 SVG 缓存估算字节上限（UTF-16），约 8 MiB。 */
const MAX_MERMAID_SVG_CACHE_BYTES = 8 * 1024 * 1024;
/** 单张超大图不入缓存，避免挤占大量常规图表空间。 */
const MAX_SINGLE_MERMAID_SVG_BYTES = 1 * 1024 * 1024;
/** 样式元信息与横图宽度阈值缓存上限。 */
const MAX_MERMAID_META_CACHE_ENTRIES = 256;
/** 流式未闭合图表防抖间隔，单位为毫秒；完成态固定 0 毫秒立即渲染。 */
const STREAMING_RENDER_DEBOUNCE_MS = 150;
/** 后台预热单次最多渲染末尾的闭合图表数，优先覆盖首屏可见区域。 */
const PRELOAD_MAX_DIAGRAMS = 3;
/** 单帧连续渲染队列的时间预算，超出后让出一帧避免阻塞交互，单位为毫秒。 */
const QUEUE_FRAME_BUDGET_MS = 12;
/** 横排布局的最小显示字号，单位为 CSS 像素。 */
const MIN_HORIZONTAL_FLOWCHART_FONT_SIZE = 14;
/** 缩放上下限与步进比例。 */
const MIN_MERMAID_ZOOM = 0.5;
const MAX_MERMAID_ZOOM = 3;
const MERMAID_ZOOM_STEP = 0.1;

/** Mermaid 图表共用的深浅手绘色板，也用于识别作者强调色。 */
const handDrawnMermaidColors = {
  light: { canvas: '#ffffff', node: '#e7f0fa', group: '#f3f6fa', border: '#6382a0', groupBorder: '#7898b8', line: '#65798e', text: '#233e5a' },
  dark: { canvas: '#181818', node: '#23354a', group: '#202b38', border: '#6f8da8', groupBorder: '#6f8da8', line: '#8b9cb1', text: '#e1eeff' },
} as const;

/** 西文优先用系统手写字体，中文优先用楷体，缺字时回退到系统界面字体。 */
const handDrawnMermaidFont = '"Chalkboard SE", "Segoe Print", "Kaiti SC", KaiTi, STKaiti, system-ui, sans-serif';

/** 横排缩短节点间距并提早换行，纵排为长标签留出更多宽度，单位均为 CSS 像素。 */
const handDrawnFlowchartLayouts = {
  horizontal: { rankSpacing: 22, wrappingWidth: 150 },
  vertical: { rankSpacing: 24, wrappingWidth: 248 },
} as const;

/** 图表操作与错误提示统一跟随当前界面语言。 */
const mermaidLabels = {
  'zh-CN': {
    copied: '已复制',
    copyFailed: '复制失败，请重试',
    copyDiagram: '复制图表源码',
    diagram: '图表',
    showDiagramSource: '查看源码',
    showDiagramPreview: '返回图表',
    zoomIn: '放大',
    zoomOut: '缩小',
    resetZoom: '重置缩放',
    diagramRuntimeUnavailable: '图表运行库未加载，只能显示源码',
    diagramRenderFailed: '图表渲染失败：',
    diagramSyntaxInvalid: 'Mermaid 语法不完整或无效，已保留源码',
  },
  'en-US': {
    copied: 'Copied',
    copyFailed: 'Copy failed, try again',
    copyDiagram: 'Copy diagram source',
    diagram: 'Diagram',
    showDiagramSource: 'View source',
    showDiagramPreview: 'Back to diagram',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    resetZoom: 'Reset zoom',
    diagramRuntimeUnavailable: 'Diagram runtime unavailable; showing source',
    diagramRenderFailed: 'Diagram failed to render: ',
    diagramSyntaxInvalid: 'Incomplete or invalid Mermaid syntax; showing source',
  },
} as const;

/** SVG 预览中可独立恢复的着色和笔触属性。 */
type MermaidPaintCorrection = { element: SVGElement; property: 'fill' | 'stroke' | 'stroke-width' | 'filter'; replacement: string };

/** 进程级图表成品缓存（已清洗、已完成对比度与手绘后处理）。 */
const renderedSvgCache = new Map<string, CachedMermaidSvg>();
let renderedSvgCacheBytes = 0;
/** 含自定义配置图表的样式解析缓存。 */
const parsedStyleCache = new Map<string, MermaidStyleMeta>();
/** 横向流程图保底字号所需的最小列宽缓存（单位：CSS 像素）。 */
const horizontalThresholdCache = new Map<string, number>();
/** 正在执行的真实 mermaid.render 去重表（仅登记已启动的不可中止渲染，避免后台中止误伤前台）。 */
const activeRenders = new Map<string, Promise<CachedMermaidSvg>>();
/** 最近一次观测到的图表列宽，用于首帧与后台预热直接命中横竖排缓存。 */
let lastKnownMermaidWidth = 0;
let renderIdSequence = 0;
let instanceIdSequence = 0;

/** 复用单像素画布解析 CSS 颜色，避免每张图重复创建画布。 */
let sharedColorCanvasContext: CanvasRenderingContext2D | null = null;
/** 复用离屏测量容器，确保后处理和宽度测量继承应用主题与字体变量。 */
let offscreenHostElement: HTMLDivElement | null = null;

/** 单例主题同步状态，避免每张图表各建 MutationObserver 与 matchMedia 监听。 */
let darkModeSnapshot: boolean | null = null;
let darkModeObserver: MutationObserver | null = null;
let darkModeObservedTarget: Element | null = null;
let darkModeMedia: MediaQueryList | null = null;
const darkModeListeners = new Set<() => void>();

/** 按需加载并严格初始化 Mermaid 运行库，失败允许下次重试。 */
let mermaidRuntimePromise: Promise<MermaidRuntime | null> | null = null;
let mermaidRuntimeInitialized = false;

function ensureMermaidRuntime(): Promise<MermaidRuntime | null> {
  if (mermaidRuntimePromise) return mermaidRuntimePromise;
  mermaidRuntimePromise = import('mermaid')
    .then((module) => {
      const api = module.default;
      if (api && !mermaidRuntimeInitialized) {
        api.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          suppressErrorRendering: true,
          htmlLabels: false,
          flowchart: { htmlLabels: false },
        });
        mermaidRuntimeInitialized = true;
      }
      return api ?? null;
    })
    .catch(() => {
      mermaidRuntimePromise = null;
      return null;
    });
  return mermaidRuntimePromise;
}

/** 同步读取当前应用实际生效的深浅色，避免深色主题首帧按浅色绘制再重画。 */
function readDocumentDarkMode(): boolean {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return false;
  const host = document.querySelector<HTMLElement>('.zeus-shell') ?? document.documentElement;
  return getComputedStyle(host).colorScheme === 'dark';
}

function notifyDarkModeChange(): void {
  const next = readDocumentDarkMode();
  if (next === darkModeSnapshot) return;
  darkModeSnapshot = next;
  for (const listener of darkModeListeners) listener();
}

function attachDarkModeObservers(): void {
  if (typeof document === 'undefined') return;
  const target = document.querySelector('.zeus-shell') ?? document.documentElement;
  if (darkModeObserver && darkModeObservedTarget !== target) {
    darkModeObserver.disconnect();
    darkModeObserver = null;
    darkModeObservedTarget = null;
  }
  if (!darkModeObserver && typeof MutationObserver === 'function') {
    darkModeObserver = new MutationObserver(notifyDarkModeChange);
    darkModeObserver.observe(target, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    darkModeObservedTarget = target;
  }
  if (!darkModeMedia && typeof matchMedia === 'function') {
    darkModeMedia = matchMedia('(prefers-color-scheme: dark)');
    darkModeMedia.addEventListener('change', notifyDarkModeChange);
  }
}

function subscribeDocumentDarkMode(listener: () => void): () => void {
  darkModeListeners.add(listener);
  attachDarkModeObservers();
  return () => {
    darkModeListeners.delete(listener);
    if (darkModeListeners.size === 0) {
      darkModeObserver?.disconnect();
      darkModeObserver = null;
      darkModeObservedTarget = null;
      darkModeMedia?.removeEventListener('change', notifyDarkModeChange);
      darkModeMedia = null;
      darkModeSnapshot = null;
    }
  };
}

function getDocumentDarkModeSnapshot(): boolean {
  darkModeSnapshot ??= readDocumentDarkMode();
  return darkModeSnapshot;
}

function useMermaidDarkMode(): boolean {
  return useSyncExternalStore(subscribeDocumentDarkMode, getDocumentDarkModeSnapshot, () => false);
}

/** 与既有 Markstream 行为一致，修正常见的双冒号类绑定写法。 */
function normalizeMermaidSource(code: string): string {
  return code.replace(/\]::([^:])/gu, ']:::$1').replace(/:::subgraphNode$/gmu, '::subgraphNode');
}

function readCachedSvg(key: string): CachedMermaidSvg | undefined {
  const cached = renderedSvgCache.get(key);
  if (!cached) return undefined;
  renderedSvgCache.delete(key);
  renderedSvgCache.set(key, cached);
  return cached;
}

function writeCachedSvg(key: string, entry: CachedMermaidSvg): void {
  if (entry.bytes > MAX_SINGLE_MERMAID_SVG_BYTES) return;
  const existing = renderedSvgCache.get(key);
  if (existing) {
    renderedSvgCacheBytes -= existing.bytes;
    renderedSvgCache.delete(key);
  }
  renderedSvgCache.set(key, entry);
  renderedSvgCacheBytes += entry.bytes;
  while (renderedSvgCache.size > MAX_MERMAID_SVG_CACHE_ENTRIES || renderedSvgCacheBytes > MAX_MERMAID_SVG_CACHE_BYTES) {
    const oldestKey = renderedSvgCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = renderedSvgCache.get(oldestKey);
    renderedSvgCache.delete(oldestKey);
    if (oldest) renderedSvgCacheBytes -= oldest.bytes;
  }
}

function rememberBoundedMap<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function mermaidCacheKey(normalizedCode: string, isDark: boolean, layout?: MermaidFlowchartLayout): string {
  return `${isDark ? 'dark' : 'light'}:${layout ?? 'default'}:${normalizedCode}`;
}

/** 不含自定义 init 或 YAML 头时直接同步确定手绘样式，跳过无意义的 mermaid.parse。 */
function resolveMermaidStyleSync(normalizedCode: string): MermaidStyleMeta | null {
  const cached = parsedStyleCache.get(normalizedCode);
  if (cached) return cached;
  if (!normalizedCode.includes('%%{') && !normalizedCode.trimStart().startsWith('---')) {
    return {
      useDefaultTheme: false,
      handDrawn: true,
      horizontalDirectionOffset: horizontalFlowchartDirectionOffset(normalizedCode),
    };
  }
  return null;
}

/** 仅对含自定义 init/YAML 头的图表执行一次解析并缓存样式元信息。 */
async function resolveMermaidStyleAsync(normalizedCode: string, mermaid: MermaidRuntime, streaming: boolean): Promise<MermaidStyleMeta | null> {
  const immediate = resolveMermaidStyleSync(normalizedCode);
  if (immediate) return immediate;
  const parsed = await mermaid.parse(normalizedCode, { suppressErrors: true });
  if (parsed === false) return null;
  const authoredTheme = Boolean(parsed.config.theme) || Object.keys(parsed.config.themeVariables ?? {}).length > 0;
  const handDrawn = !authoredTheme && !parsed.config.themeCSS && (!parsed.config.look || parsed.config.look === 'handDrawn') && !normalizedCode.trimStart().startsWith('---');
  const horizontalDirectionOffset = handDrawn && /^flowchart(?:-|$)/u.test(parsed.diagramType) ? horizontalFlowchartDirectionOffset(normalizedCode) : undefined;
  const meta: MermaidStyleMeta = {
    useDefaultTheme: !authoredTheme,
    handDrawn,
    horizontalDirectionOffset,
  };
  if (!streaming) rememberBoundedMap(parsedStyleCache, normalizedCode, meta, MAX_MERMAID_META_CACHE_ENTRIES);
  return meta;
}

/** 返回横图声明中方向字样的位置，供预览切换方向时保留其余源码。 */
function horizontalFlowchartDirectionOffset(source: string): number | undefined {
  /** 只取第一条图声明，兼容前置注释和同一行结束的初始化指令。 */
  const header = /(?:^|\}%%)[ \t]*(?:flowchart|graph)(?:\s+(LR|RL|TB|BT|TD))?(?=[\s;]|$)/mu.exec(source);
  return header?.[1] === 'LR' || header?.[1] === 'RL' ? header.index + header[0].length - 2 : undefined;
}

/** 为图表预览设置共享字体和色板，流程图的绘制参数由当前布局决定。 */
function handDrawnMermaidSource(source: string, isDark: boolean, layout?: MermaidFlowchartLayout): string {
  const colors = handDrawnMermaidColors[isDark ? 'dark' : 'light'];
  const flowchartLayout = layout ? handDrawnFlowchartLayouts[layout] : undefined;
  /** 分组标题依赖 Dagre 的 rankSpacing / 2 顶部留白；含 subgraph 时省略紧凑间距，沿用 Mermaid 默认 50px（ponytail: 仅保单行标题安全，多行/折行分组标题若仍遮挡再做 SVG 后置调整）。 */
  const flowchart = flowchartLayout && /(?:^|;)[ \t]*subgraph\b/mu.test(source) ? { wrappingWidth: flowchartLayout.wrappingWidth } : flowchartLayout;
  const config = {
    look: 'handDrawn',
    handDrawnSeed: 1,
    theme: 'base',
    fontFamily: handDrawnMermaidFont,
    /** 部分渲染器给标签单独设字体，绘制前覆盖其字体族以保持测量与显示一致。 */
    themeCSS: `text, tspan, .nodeLabel, .edgeLabel { font-family: ${handDrawnMermaidFont} !important; }`,
    /** 原生纵图与含分组的响应式流程图沿用 Mermaid 默认节点间距。 */
    flowchart,
    themeVariables: {
      darkMode: isDark,
      fontFamily: handDrawnMermaidFont,
      radius: 12,
      background: colors.canvas,
      primaryColor: colors.node,
      primaryBorderColor: colors.border,
      primaryTextColor: colors.text,
      secondaryColor: colors.group,
      secondaryTextColor: colors.text,
      tertiaryColor: colors.group,
      tertiaryBorderColor: colors.groupBorder,
      tertiaryTextColor: colors.text,
      lineColor: colors.line,
      arrowheadColor: colors.line,
      edgeLabelBackground: colors.canvas,
      actorLineColor: colors.line,
      signalColor: colors.line,
      labelBoxBkgColor: colors.group,
      labelBoxBorderColor: colors.groupBorder,
      noteBkgColor: colors.group,
      noteBorderColor: colors.groupBorder,
      noteTextColor: colors.text,
      activationBorderColor: colors.border,
      sequenceNumberColor: colors.canvas,
    },
  };
  return `%%{init: ${JSON.stringify(config)}}%%\n${source}`;
}

/** 生成实际提交给 mermaid.render 的源码，保留 YAML 头与作者显式主题。 */
function prepareMermaidRenderSource(normalizedCode: string, style: MermaidStyleMeta, isDark: boolean, layout?: MermaidFlowchartLayout): string {
  const source = layout === 'vertical' && style.horizontalDirectionOffset !== undefined ? `${normalizedCode.slice(0, style.horizontalDirectionOffset)}TB${normalizedCode.slice(style.horizontalDirectionOffset + 2)}` : normalizedCode;
  if (style.handDrawn) return handDrawnMermaidSource(source, isDark, layout);
  const trimmedStart = source.trimStart();
  if (isDark && style.useDefaultTheme && trimmedStart.startsWith('---')) {
    return `${source}\n%%{init: {"theme":"dark"}}%%`;
  }
  if (/^(?:%%\{|---(?:\s|$))/u.test(trimmedStart)) return source;
  return `%%{init: {"theme": "${isDark ? 'dark' : 'default'}"}}%%\n${source}`;
}

/** 流式未闭合时裁掉尾部尚未写完的连线或声明行，尽量保留可预览的前缀。 */
function stripIncompleteMermaidTail(code: string): string {
  const lines = code.split(/\r?\n/u);
  while (lines.length > 0) {
    const tail = lines[lines.length - 1]!.trimEnd();
    if (!tail) {
      lines.pop();
      continue;
    }
    if (/^[-=~>|<\s]+$/u.test(tail.trim()) || /(?:--|==|~~|->|<-|-\||-\)|-x|o-|\|-|\.-)\s*$/u.test(tail) || /[-|><]$/u.test(tail) || /(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt)\s*$/iu.test(tail)) {
      lines.pop();
      continue;
    }
    break;
  }
  return lines.join('\n');
}

/** 在惰性 template 文档片段内解析并严格清洗 SVG，禁止脚本、内联事件与危险协议链接。 */
function parseAndSanitizeMermaidSvg(doc: Document, svgMarkup: string): SVGSVGElement | null {
  const template = doc.createElement('template');
  template.innerHTML = svgMarkup;
  const svg = template.content.querySelector<SVGSVGElement>('svg');
  if (!svg || svg.tagName.toLowerCase() !== 'svg') return null;
  for (const forbidden of svg.querySelectorAll('script, iframe, object, embed, link, meta, base')) forbidden.remove();
  const sanitizeElement = (element: Element): void => {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith('on')) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === 'href' || name === 'xlink:href' || name === 'src' || name === 'action' || name === 'formaction') {
        const normalized = [...attribute.value.toLowerCase()].filter((character) => character.charCodeAt(0) > 0x20).join('');
        if (normalized.startsWith('javascript:') || normalized.startsWith('vbscript:') || normalized.startsWith('data:')) {
          element.removeAttribute(attribute.name);
        }
        continue;
      }
      if (name === 'style' && /(?:expression\s*\(|javascript\s*:)/iu.test(attribute.value)) {
        element.removeAttribute(attribute.name);
      }
    }
  };
  sanitizeElement(svg);
  for (const descendant of svg.querySelectorAll('*')) sanitizeElement(descendant);
  return svg;
}

/** 用单像素画布把 CSS 实色转换为 sRGB，无法解析的颜色保留为透明像素。 */
function getSharedColorContext(doc: Document): CanvasRenderingContext2D | null {
  if (sharedColorCanvasContext) return sharedColorCanvasContext;
  const canvas = doc.createElement('canvas');
  canvas.width = canvas.height = 1;
  sharedColorCanvasContext = canvas.getContext('2d', { willReadFrequently: true });
  return sharedColorCanvasContext;
}

function readMermaidColor(context: CanvasRenderingContext2D, color: string): Uint8ClampedArray | null {
  if (!CSS.supports('color', color)) return null;
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = 'transparent';
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  return context.getImageData(0, 0, 1, 1).data;
}

function readMermaidFill(context: CanvasRenderingContext2D, element: SVGElement): Uint8ClampedArray | null {
  const style = getComputedStyle(element);
  if (style.opacity !== '1' || style.fillOpacity !== '1') return null;
  return readMermaidColor(context, style.fill === 'currentcolor' ? style.color : style.fill);
}

/** WCAG 相对亮度使用线性 sRGB，半透明文字先与节点底色混合。 */
function mermaidFillLuminance(fill: Uint8ClampedArray, background = fill): number {
  const alpha = fill[3]! / 255;
  const linear = (channel: number): number => {
    const value = (fill[channel]! * alpha + background[channel]! * (1 - alpha)) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(0) + 0.7152 * linear(1) + 0.0722 * linear(2);
}

/** 分离手绘轮廓与斜纹的着色，让作者强调色保留可读的文字。 */
function handDrawnHighlightCorrections(diagram: SVGSVGElement, context: CanvasRenderingContext2D, isDark: boolean): MermaidPaintCorrection[] {
  const defaults = handDrawnMermaidColors[isDark ? 'dark' : 'light'];
  const corrections: MermaidPaintCorrection[] = [];
  for (const group of diagram.querySelectorAll('g.rough-node > g:not(.label)')) {
    const paths = group.querySelectorAll<SVGPathElement>(':scope > path[fill="none"][stroke][stroke-width]');
    if (!paths.length) continue;
    const [hatch, outline] = paths.length === 2 ? paths : [];
    const outlineStroke = outline?.getAttribute('stroke');
    const hatchStroke = hatch?.getAttribute('stroke');
    const accent = (outlineStroke?.toLowerCase() !== defaults.border && outlineStroke) || (hatchStroke?.toLowerCase() !== defaults.node && hatchStroke);
    const color = accent ? readMermaidColor(context, accent) : null;
    const tone = color?.[3] ? (lightness: number, chroma: number) => `oklch(from rgb(${color[0]} ${color[1]} ${color[2]}) ${lightness} min(c, ${chroma}) h)` : undefined;
    for (const path of paths) {
      const stroke = tone ? (path === hatch ? tone(isDark ? 0.29 : 0.96, 0.04) : tone(isDark ? 0.78 : 0.49, 0.14)) : path.getAttribute('stroke')!;
      corrections.push({ element: path, property: 'fill', replacement: 'none' }, { element: path, property: 'stroke', replacement: stroke }, { element: path, property: 'stroke-width', replacement: path.getAttribute('stroke-width')! });
    }
    if (!tone) continue;
    const textColor = isDark ? tone(0.94, 0.055) : tone(0.3, 0.07);
    for (const label of group.parentElement!.querySelectorAll<SVGTextContentElement>('text, tspan')) {
      if (readMermaidFill(context, label)?.[3]) corrections.push({ element: label, property: 'fill', replacement: textColor });
    }
  }
  return corrections;
}

/** 深色主题下将过亮的背景色块压暗并保留原色相，保证其上的浅色文字与连线可读。 */
function darkMermaidBackgroundCorrections(diagram: SVGSVGElement, context: CanvasRenderingContext2D): MermaidPaintCorrection[] {
  const canvas = readMermaidColor(context, handDrawnMermaidColors.dark.canvas);
  const text = readMermaidColor(context, handDrawnMermaidColors.dark.text);
  if (!canvas || !text) return [];
  const textLevel = mermaidFillLuminance(text) + 0.05;
  const corrections: MermaidPaintCorrection[] = [];
  for (const surface of diagram.querySelectorAll<SVGElement>('rect.rect, g.cluster > rect')) {
    const style = getComputedStyle(surface);
    const fill = readMermaidColor(context, style.fill === 'currentcolor' ? style.color : style.fill);
    const alpha = fill ? (fill[3]! / 255) * Number.parseFloat(style.opacity) * Number.parseFloat(style.fillOpacity) : 0;
    if (!fill || !Number.isFinite(alpha) || alpha <= 0) continue;
    const effective = new Uint8ClampedArray([fill[0]!, fill[1]!, fill[2]!, Math.round(Math.min(1, alpha) * 255)]);
    const backgroundLevel = mermaidFillLuminance(effective, canvas) + 0.05;
    if (Math.max(backgroundLevel, textLevel) / Math.min(backgroundLevel, textLevel) >= 4.5) continue;
    const fillAlpha = fill[3]! < 255 ? ` / ${Number((fill[3]! / 255).toFixed(2))}` : '';
    corrections.push({
      element: surface,
      property: 'fill',
      replacement: `oklch(from rgb(${fill[0]} ${fill[1]} ${fill[2]}) 0.26 min(c * 2, 0.065) h${fillAlpha})`,
    });
  }
  return corrections;
}

/** 一次性把对比度修正烘焙到 SVG 内联样式中，供缓存复用。 */
function applyMermaidPreviewContrast(diagram: SVGSVGElement, isDark: boolean, handDrawn: boolean): void {
  const context = getSharedColorContext(diagram.ownerDocument);
  if (!context) return;
  const corrections = [...(handDrawn ? handDrawnHighlightCorrections(diagram, context, isDark) : []), ...(isDark ? darkMermaidBackgroundCorrections(diagram, context) : [])];
  for (const node of isDark ? diagram.querySelectorAll('g.node') : []) {
    const shape = node.querySelector<SVGElement>(':is(rect, path, polygon, circle, ellipse).label-container, .label-container path');
    if (!shape) continue;
    const background = readMermaidFill(context, shape);
    if (!background || background[3] !== 255) continue;
    const backgroundLevel = mermaidFillLuminance(background) + 0.05;
    for (const label of node.querySelectorAll<SVGTextContentElement>('text, tspan')) {
      const foreground = readMermaidFill(context, label);
      if (!foreground || foreground[3] === 0) continue;
      const foregroundLevel = mermaidFillLuminance(foreground, background) + 0.05;
      if (Math.max(backgroundLevel, foregroundLevel) / Math.min(backgroundLevel, foregroundLevel) >= 4.5) continue;
      corrections.push({
        element: label,
        property: 'fill',
        replacement: backgroundLevel / 0.05 >= 1.05 / backgroundLevel ? '#000' : '#fff',
      });
    }
  }
  for (const { element, property, replacement } of corrections) {
    element.style.setProperty(property, replacement, 'important');
  }
}

/** 为独立渲染器的 SVG 图形一次性烘焙手绘笔触，保留文本和图表的几何坐标。 */
function applySketchMermaidGeometry(diagram: SVGSVGElement, isDark: boolean): void {
  const type = diagram.getAttribute('aria-roledescription') ?? '';
  if (!diagram.id || type === 'venn' || type === 'ishikawa' || diagram.querySelector('g.rough-node')) return;
  const shapes = diagram.querySelectorAll<SVGGraphicsElement>(':is(path, rect, circle, ellipse, line, polygon, polyline):not(:is(defs, marker, symbol, clipPath, mask, pattern, foreignObject, text) *)');
  if (!shapes.length) return;
  const defs = diagram.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'defs');
  defs.innerHTML = `
    <filter x="-35%" y="-35%" width="170%" height="170%" color-interpolation-filters="sRGB">
      <feTurbulence type="fractalNoise" baseFrequency="0.045" numOctaves="2" seed="1" result="ink"/>
      <feDisplacementMap in="SourceGraphic" in2="ink" scale="${type === 'sequence' ? 4 : 3}" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
  `;
  const areaFilter = defs.querySelector('filter')!;
  areaFilter.id = `${diagram.id}-zeus-ink`;
  const lineFilter = areaFilter.cloneNode(true) as SVGFilterElement;
  lineFilter.id = `${diagram.id}-zeus-line-ink`;
  const lineBounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const corrections: MermaidPaintCorrection[] = [];
  for (const shape of shapes) {
    let box: DOMRect;
    try {
      box = shape.getBBox();
    } catch {
      continue;
    }
    const thin = box.width < 8 || box.height < 8;
    if (thin) {
      lineBounds.left = Math.min(lineBounds.left, box.x);
      lineBounds.top = Math.min(lineBounds.top, box.y);
      lineBounds.right = Math.max(lineBounds.right, box.x + box.width);
      lineBounds.bottom = Math.max(lineBounds.bottom, box.y + box.height);
    }
    corrections.push({ element: shape, property: 'filter', replacement: `url("#${CSS.escape(thin ? lineFilter.id : areaFilter.id)}")` });
  }
  if (Number.isFinite(lineBounds.left)) {
    const margin = 16;
    lineFilter.setAttribute('filterUnits', 'userSpaceOnUse');
    lineFilter.setAttribute('x', String(lineBounds.left - margin));
    lineFilter.setAttribute('y', String(lineBounds.top - margin));
    lineFilter.setAttribute('width', String(lineBounds.right - lineBounds.left + 2 * margin));
    lineFilter.setAttribute('height', String(lineBounds.bottom - lineBounds.top + 2 * margin));
    defs.append(lineFilter);
  }
  if (type === 'sequence') {
    const hatch = diagram.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'pattern');
    hatch.id = `${diagram.id}-zeus-hatch`;
    hatch.setAttribute('patternUnits', 'userSpaceOnUse');
    hatch.setAttribute('width', '5');
    hatch.setAttribute('height', '5');
    hatch.setAttribute('patternTransform', 'rotate(41)');
    hatch.setAttribute('stroke', handDrawnMermaidColors[isDark ? 'dark' : 'light'].node);
    hatch.innerHTML = '<path d="M 2.5 0 V 5" stroke-width="3"/>';
    const style = diagram.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.textContent = `#${CSS.escape(diagram.id)} rect.actor { fill: url("#${CSS.escape(hatch.id)}"); stroke-width: 1.6px; rx: 12px; ry: 12px; }`;
    defs.append(hatch, style);
  }
  diagram.append(defs);
  for (const { element, property, replacement } of corrections) {
    element.style.setProperty(property, replacement, 'important');
  }
}

/** 挂载在应用主题容器内的不可见测量槽，用于一次性完成对比度修正、手绘滤镜与横图宽度阈值计算。 */
function ensureOffscreenHost(doc: Document, useDefaultTheme: boolean): HTMLDivElement {
  const parent = doc.querySelector<HTMLElement>('.session-codex-parity-v1') ?? doc.querySelector<HTMLElement>('.zeus-shell') ?? doc.body;
  if (!offscreenHostElement || !offscreenHostElement.isConnected || offscreenHostElement.ownerDocument !== doc || offscreenHostElement.parentElement !== parent) {
    offscreenHostElement?.remove();
    const host = doc.createElement('div');
    host.className = 'session-mermaid-preview';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;inset-inline-start:-100000px;inset-block-start:0;inline-size:720px;visibility:hidden;pointer-events:none;contain:layout style;';
    parent.append(host);
    offscreenHostElement = host;
  }
  offscreenHostElement.dataset.defaultTheme = String(useDefaultTheme);
  return offscreenHostElement;
}

/** 按帧错峰与高低优先级调度队列：前台图表优先，多图冷开时逐帧让出避免主线程冻结。 */
interface QueuedRenderTask {
  priority: MermaidRenderPriority;
  signal?: AbortSignal;
  run: () => Promise<void>;
  cancel: () => void;
}

const highPriorityQueue: QueuedRenderTask[] = [];
const lowPriorityQueue: QueuedRenderTask[] = [];
let queueRunning = false;

function scheduleQueueYield(priority: MermaidRenderPriority): Promise<void> {
  return new Promise((resolve) => {
    if (priority === 'low' && typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => resolve(), { timeout: 250 });
    } else if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, priority === 'low' ? 32 : 0);
    }
  });
}

async function drainRenderQueue(): Promise<void> {
  if (queueRunning) return;
  queueRunning = true;
  try {
    let sliceStart = performance.now();
    while (highPriorityQueue.length > 0 || lowPriorityQueue.length > 0) {
      const task = highPriorityQueue.shift() ?? lowPriorityQueue.shift();
      if (!task) break;
      if (task.signal?.aborted) {
        task.cancel();
        continue;
      }
      if (task.priority === 'low') {
        await scheduleQueueYield('low');
        if (task.signal?.aborted) {
          task.cancel();
          continue;
        }
        // 低优等待期间若前台有新图入队，把低优任务放回队头优先让位给前台。
        if (highPriorityQueue.length > 0) {
          lowPriorityQueue.unshift(task);
          continue;
        }
        sliceStart = performance.now();
      } else if (performance.now() - sliceStart >= QUEUE_FRAME_BUDGET_MS) {
        await scheduleQueueYield('high');
        sliceStart = performance.now();
      }
      if (task.signal?.aborted) {
        task.cancel();
        continue;
      }
      await task.run();
    }
  } finally {
    queueRunning = false;
  }
}

function enqueueMermaidRender<T>(priority: MermaidRenderPriority, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const task: QueuedRenderTask = {
      priority,
      signal,
      run: async () => {
        try {
          resolve(await work());
        } catch (error) {
          reject(error);
        }
      },
      cancel: () => reject(new DOMException('Aborted', 'AbortError')),
    };
    (priority === 'high' ? highPriorityQueue : lowPriorityQueue).push(task);
    void drainRenderQueue();
  });
}

/** 渲染单张图表并完成安全清洗、后处理烘焙与缓存写入；已启动渲染跨调用共享。 */
function renderMermaidCached(input: {
  normalizedCode: string;
  style: MermaidStyleMeta;
  isDark: boolean;
  layout?: MermaidFlowchartLayout;
  priority: MermaidRenderPriority;
  cacheResult: boolean;
  signal?: AbortSignal;
  ownerDocument?: Document;
}): Promise<CachedMermaidSvg> {
  const key = mermaidCacheKey(input.normalizedCode, input.isDark, input.layout);
  if (input.cacheResult) {
    const hit = readCachedSvg(key);
    if (hit) return Promise.resolve(hit);
    const active = activeRenders.get(key);
    if (active) return active;
  }
  return enqueueMermaidRender(input.priority, input.signal, async (): Promise<CachedMermaidSvg> => {
    if (input.cacheResult) {
      const hit = readCachedSvg(key);
      if (hit) return hit;
      const active = activeRenders.get(key);
      if (active) return active;
    }
    const run = (async (): Promise<CachedMermaidSvg> => {
      const doc = input.ownerDocument ?? document;
      const mermaid = await ensureMermaidRuntime();
      if (!mermaid) throw new Error('MERMAID_RUNTIME_UNAVAILABLE');
      const renderId = `zeus-mmd-${++renderIdSequence}`;
      const prepared = prepareMermaidRenderSource(input.normalizedCode, input.style, input.isDark, input.layout);
      let rawSvg: string;
      try {
        const rendered = await mermaid.render(renderId, prepared);
        rawSvg = rendered.svg;
      } catch (error) {
        doc.getElementById(`d${renderId}`)?.remove();
        throw error;
      }
      const svg = parseAndSanitizeMermaidSvg(doc, rawSvg);
      if (!svg) throw new Error('Invalid SVG output');
      let minimumWidth = horizontalThresholdCache.get(input.normalizedCode);
      const needsMeasure = input.layout === 'horizontal' && minimumWidth === undefined;
      const needsPaint = input.isDark || input.style.handDrawn;
      if (needsPaint || needsMeasure) {
        const host = ensureOffscreenHost(doc, input.style.useDefaultTheme && !input.style.handDrawn);
        host.replaceChildren(svg);
        try {
          if (needsPaint) {
            applyMermaidPreviewContrast(svg, input.isDark, input.style.handDrawn);
            if (input.style.handDrawn) applySketchMermaidGeometry(svg, input.isDark);
          }
          if (needsMeasure) {
            const naturalFontSize = Number.parseFloat(getComputedStyle(svg).fontSize);
            const threshold = (svg.viewBox.baseVal.width * MIN_HORIZONTAL_FLOWCHART_FONT_SIZE) / naturalFontSize;
            if (Number.isFinite(threshold) && threshold > 0) {
              minimumWidth = threshold;
              rememberBoundedMap(horizontalThresholdCache, input.normalizedCode, threshold, MAX_MERMAID_META_CACHE_ENTRIES);
            }
          }
        } finally {
          host.replaceChildren();
        }
      }
      const finishedSvg = svg.outerHTML;
      const entry: CachedMermaidSvg = {
        svg: finishedSvg,
        renderId,
        bytes: finishedSvg.length * 2,
        minimumWidth,
      };
      if (input.cacheResult) writeCachedSvg(key, entry);
      return entry;
    })().finally(() => {
      if (input.cacheResult && activeRenders.get(key) === run) activeRenders.delete(key);
    });
    if (input.cacheResult) activeRenders.set(key, run);
    return run;
  });
}

/** 在浏览器空闲时预渲染末尾最近闭合的 Mermaid 图表入缓存，前台切换时立即让位。 */
export async function preloadConversationDiagram(text: string, signal?: AbortSignal): Promise<void> {
  if (typeof document === 'undefined' || signal?.aborted) return;
  const matcher = /^ {0,3}(`{3,}|~{3,})[ \t]*mermaid[ \t]*\r?\n([\s\S]*?)^ {0,3}\1[ \t]*\r?$/gimu;
  const sources: string[] = [];
  for (const match of text.matchAll(matcher)) {
    const body = match[2]?.trim();
    if (body) sources.push(normalizeMermaidSource(match[2]!));
  }
  if (sources.length === 0) return;
  const recent = sources.slice(-PRELOAD_MAX_DIAGRAMS).reverse();
  const mermaid = await ensureMermaidRuntime();
  if (!mermaid || signal?.aborted) return;
  const isDark = readDocumentDarkMode();
  for (const normalizedCode of recent) {
    if (signal?.aborted) return;
    try {
      const style = await resolveMermaidStyleAsync(normalizedCode, mermaid, false);
      if (!style || signal?.aborted) continue;
      const responsive = style.horizontalDirectionOffset !== undefined;
      const knownThreshold = responsive ? horizontalThresholdCache.get(normalizedCode) : undefined;
      const initialLayout: MermaidFlowchartLayout | undefined = !responsive ? undefined : knownThreshold !== undefined && lastKnownMermaidWidth > 0 && lastKnownMermaidWidth < knownThreshold ? 'vertical' : 'horizontal';
      const rendered = await renderMermaidCached({
        normalizedCode,
        style,
        isDark,
        layout: initialLayout,
        priority: 'low',
        cacheResult: true,
        signal,
      });
      if (signal?.aborted) return;
      // 已知当前聊天列宽且横图超阈值时顺手预热纵排版本，保证首开即命中成品缓存。
      if (initialLayout === 'horizontal' && rendered.minimumWidth !== undefined && lastKnownMermaidWidth > 0 && lastKnownMermaidWidth < rendered.minimumWidth) {
        await renderMermaidCached({
          normalizedCode,
          style,
          isDark,
          layout: 'vertical',
          priority: 'low',
          cacheResult: true,
          signal,
        });
      }
    } catch {
      // 预热遇到异常或抢占中止时静默跳过，正式挂载再报告语法诊断。
    }
  }
}

/** 供会话正文、计划与文档预览共用的缓存化手绘 Mermaid 预览组件。 */
export const ConversationMermaidBlock = memo(function ConversationMermaidBlock(props: { code: string; language: SessionUiLanguage; phase: 'streaming' | 'final'; loading?: boolean }) {
  const languageLabels = mermaidLabels[props.language];
  const isDark = useMermaidDarkMode();
  const streaming = props.phase === 'streaming' && Boolean(props.loading);
  const normalizedCode = normalizeMermaidSource(props.code);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const rawId = useId();
  const instanceIdRef = useRef<string | null>(null);
  if (instanceIdRef.current === null) {
    instanceIdRef.current = `zeus-mmd-i-${rawId.replace(/[^a-zA-Z0-9_-]/gu, '')}-${++instanceIdSequence}`;
  }
  const instanceId = instanceIdRef.current;

  const [diagnostic, setDiagnostic] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panRef = useRef(pan);
  panRef.current = pan;
  const [dragging, setDragging] = useState(false);

  /** 含自定义配置时异步解析样式并存入状态；普通图表首帧同步得出。 */
  const syncStyle = resolveMermaidStyleSync(normalizedCode);
  const [asyncStyle, setAsyncStyle] = useState<{ code: string; style: MermaidStyleMeta } | null>(null);
  const styleMeta = syncStyle ?? (asyncStyle?.code === normalizedCode ? asyncStyle.style : null);
  const handDrawn = styleMeta?.handDrawn ?? false;
  const useDefaultTheme = (styleMeta?.useDefaultTheme ?? true) && !handDrawn;
  const responsive = !streaming && styleMeta?.horizontalDirectionOffset !== undefined;

  /** 横图列宽阈值命中缓存时首帧即决定横竖排，避免先画横图再推倒重画。 */
  const [availableWidth, setAvailableWidth] = useState(() => lastKnownMermaidWidth);
  const [measuredThreshold, setMeasuredThreshold] = useState<{ code: string; width: number } | null>(null);
  const minimumWidth = responsive ? (horizontalThresholdCache.get(normalizedCode) ?? (measuredThreshold?.code === normalizedCode ? measuredThreshold.width : undefined)) : undefined;
  const flowchartLayout: MermaidFlowchartLayout | undefined = !responsive ? undefined : minimumWidth !== undefined && availableWidth > 0 && availableWidth < minimumWidth ? 'vertical' : 'horizontal';

  /** 同步命中进程级成品 SVG 缓存时，首帧绘制前即完成 DOM 写入（0ms 延迟）。 */
  const cacheKey = styleMeta && normalizedCode.trim() ? mermaidCacheKey(normalizedCode, isDark, flowchartLayout) : null;
  const syncCachedSvg = !streaming && cacheKey ? readCachedSvg(cacheKey) : undefined;
  const [asyncRendered, setAsyncRendered] = useState<{ key: string; entry: CachedMermaidSvg } | null>(null);
  const activeEntry = syncCachedSvg ?? (cacheKey && asyncRendered?.key === cacheKey ? asyncRendered.entry : undefined);
  const lastPaintedEntryRef = useRef<CachedMermaidSvg | null>(null);
  const renderedEntry = activeEntry ?? (streaming ? lastPaintedEntryRef.current : null);
  if (activeEntry) lastPaintedEntryRef.current = activeEntry;
  else if (!streaming) lastPaintedEntryRef.current = null;

  const zoomedOrPanned = Math.abs(zoom - 1) > 0.001 || Math.abs(pan.x) > 0.5 || Math.abs(pan.y) > 0.5;
  const pannable = zoom > 1.001 || Math.abs(pan.x) > 0.5 || Math.abs(pan.y) > 0.5;

  const responsiveRef = useRef(responsive);
  responsiveRef.current = responsive;

  /** 监听预览容器宽度变化，记录全局列宽并在横图跨过字号阈值时切换布局。 */
  useLayoutEffect(() => {
    const preview = previewRef.current;
    if (!preview) return;
    const syncWidth = (): void => {
      const width = preview.clientWidth;
      if (width <= 0) return;
      lastKnownMermaidWidth = width;
      if (responsiveRef.current) setAvailableWidth((current) => (Math.abs(current - width) < 1 ? current : width));
    };
    syncWidth();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(syncWidth);
    observer.observe(preview);
    return () => observer.disconnect();
  }, []);

  /** 图表源码、主题或方向切换时重置缩放与平移，保持从 100% 整体视图开始阅读。 */
  useLayoutEffect(() => {
    setZoom((current) => (current === 1 ? current : 1));
    setPan((current) => (current.x === 0 && current.y === 0 ? current : { x: 0, y: 0 }));
  }, [cacheKey]);

  /** 在浏览器绘制前将成品 SVG 同步写入容器，缓存命中时首帧无空白闪烁。 */
  const mountedSvgRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    if (!renderedEntry) {
      if (mountedSvgRef.current !== null) {
        wrapper.replaceChildren();
        mountedSvgRef.current = null;
      }
      return;
    }
    const scopedSvg = renderedEntry.svg.replaceAll(renderedEntry.renderId, instanceId);
    if (mountedSvgRef.current === scopedSvg) return;
    const svgNode = parseAndSanitizeMermaidSvg(wrapper.ownerDocument, scopedSvg);
    if (!svgNode) return;
    wrapper.replaceChildren(svgNode);
    mountedSvgRef.current = scopedSvg;
  }, [instanceId, renderedEntry]);

  /** 仅在缓存未命中或流式增长时进入按帧渲染队列；完成态 0ms 立即开始。 */
  useEffect(() => {
    if (!normalizedCode.trim()) {
      setDiagnostic((current) => (current === null ? current : null));
      return;
    }
    if (!streaming && syncCachedSvg) {
      setDiagnostic((current) => (current === null ? current : null));
      return;
    }
    const abortController = new AbortController();
    let active = true;
    setDiagnostic((current) => (current === null ? current : null));
    const runRender = async (): Promise<void> => {
      try {
        const mermaid = await ensureMermaidRuntime();
        if (!active || abortController.signal.aborted) return;
        if (!mermaid) {
          setDiagnostic(languageLabels.diagramRuntimeUnavailable);
          return;
        }
        let resolvedStyle = styleMeta;
        if (!resolvedStyle) {
          resolvedStyle = await resolveMermaidStyleAsync(normalizedCode, mermaid, streaming);
          if (!active || abortController.signal.aborted) return;
          if (!resolvedStyle) {
            if (!streaming) setDiagnostic(`${languageLabels.diagramRenderFailed}${languageLabels.diagramSyntaxInvalid}`);
            return;
          }
          setAsyncStyle({ code: normalizedCode, style: resolvedStyle });
        }
        const renderSource = streaming ? stripIncompleteMermaidTail(normalizedCode) || normalizedCode : normalizedCode;
        if (!renderSource.trim()) return;
        const targetResponsive = !streaming && resolvedStyle.horizontalDirectionOffset !== undefined;
        const knownThreshold = targetResponsive ? horizontalThresholdCache.get(normalizedCode) : undefined;
        const width = previewRef.current?.clientWidth || lastKnownMermaidWidth;
        const targetLayout: MermaidFlowchartLayout | undefined = !targetResponsive ? undefined : knownThreshold !== undefined && width > 0 && width < knownThreshold ? 'vertical' : 'horizontal';
        const targetKey = mermaidCacheKey(normalizedCode, isDark, targetLayout);
        const ownerDocument = previewRef.current?.ownerDocument;
        const entry = await renderMermaidCached({
          normalizedCode: renderSource,
          style: resolvedStyle,
          isDark,
          layout: targetLayout,
          priority: 'high',
          cacheResult: !streaming,
          signal: abortController.signal,
          ownerDocument,
        });
        if (!active || abortController.signal.aborted) return;
        if (entry.minimumWidth !== undefined) {
          setMeasuredThreshold((current) => (current?.code === normalizedCode && current.width === entry.minimumWidth ? current : { code: normalizedCode, width: entry.minimumWidth! }));
        }
        // 首次冷测发现横图在当前列宽下字号偏小时，不展示中间横图，直接续画纵排并双份缓存。
        if (!streaming && targetLayout === 'horizontal' && entry.minimumWidth !== undefined && width > 0 && width < entry.minimumWidth) {
          const verticalEntry = await renderMermaidCached({
            normalizedCode,
            style: resolvedStyle,
            isDark,
            layout: 'vertical',
            priority: 'high',
            cacheResult: true,
            signal: abortController.signal,
            ownerDocument,
          });
          if (!active || abortController.signal.aborted) return;
          setAsyncRendered({ key: mermaidCacheKey(normalizedCode, isDark, 'vertical'), entry: verticalEntry });
          return;
        }
        setAsyncRendered({ key: targetKey, entry });
      } catch (error) {
        if (!active || abortController.signal.aborted) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (error instanceof Error && error.message === 'MERMAID_RUNTIME_UNAVAILABLE') {
          setDiagnostic(languageLabels.diagramRuntimeUnavailable);
          return;
        }
        if (!streaming) {
          const reason = error instanceof Error ? error.message : String(error);
          setDiagnostic(`${languageLabels.diagramRenderFailed}${reason.slice(0, 200)}`);
        }
      }
    };
    const timer = streaming ? window.setTimeout(() => void runRender(), STREAMING_RENDER_DEBOUNCE_MS) : undefined;
    if (!streaming) void runRender();
    return () => {
      active = false;
      abortController.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [flowchartLayout, isDark, languageLabels.diagramRenderFailed, languageLabels.diagramRuntimeUnavailable, languageLabels.diagramSyntaxInvalid, normalizedCode, streaming, styleMeta, syncCachedSvg]);

  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => dragCleanupRef.current?.(), []);

  /** 仅在放大或已平移状态下拖动空白区域平移；默认 100% 视图与文字节点保留原生划选复制。 */
  const handleStagePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || !pannable) return;
      const target = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement : null;
      if (!target || target.closest('button, text, tspan, textPath, foreignObject')) return;
      event.preventDefault();
      dragCleanupRef.current?.();
      const originX = event.clientX - panRef.current.x;
      const originY = event.clientY - panRef.current.y;
      setDragging(true);
      const handleMove = (moveEvent: PointerEvent): void => {
        setPan({ x: moveEvent.clientX - originX, y: moveEvent.clientY - originY });
      };
      const finish = (): void => {
        dragCleanupRef.current = null;
        setDragging(false);
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
      };
      dragCleanupRef.current = finish;
      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    },
    [pannable],
  );

  const adjustZoom = (delta: number): void => {
    const next = Math.min(MAX_MERMAID_ZOOM, Math.max(MIN_MERMAID_ZOOM, Math.round((zoom + delta) * 10) / 10));
    setZoom(next);
    if (next <= 1.001) setPan({ x: 0, y: 0 });
  };

  const resetZoom = (): void => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div
      className="session-code-block session-mermaid-block"
      aria-label={languageLabels.diagram}
      role="group"
      data-source={showSource || Boolean(diagnostic) || undefined}
      data-error={diagnostic ? 'true' : undefined}
      aria-busy={streaming || undefined}
    >
      <div className="session-mermaid-content">
        <div
          ref={previewRef}
          className="session-mermaid-preview"
          data-default-theme={useDefaultTheme}
          data-rendered={Boolean(renderedEntry) || undefined}
          data-pannable={pannable || undefined}
          data-dragging={dragging || undefined}
          hidden={Boolean(diagnostic)}
          inert={showSource}
        >
          <div className="session-mermaid-stage" onPointerDown={handleStagePointerDown}>
            <div ref={wrapperRef} data-mermaid-wrapper="" style={zoomedOrPanned ? { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` } : undefined} />
          </div>
        </div>
        {showSource || diagnostic ? (
          <pre>
            <code>{props.code}</code>
          </pre>
        ) : null}
      </div>
      {diagnostic ? (
        <small className="session-markdown-code-truncated" role="status">
          {diagnostic}
        </small>
      ) : null}
      <div className="session-mermaid-toolbar">
        {!showSource && !diagnostic ? (
          <div className="session-mermaid-zoom-controls">
            <Button unstyled type="button" aria-label={languageLabels.zoomIn} data-icon-tooltip={languageLabels.zoomIn} onClick={() => adjustZoom(MERMAID_ZOOM_STEP)}>
              +
            </Button>
            <Button unstyled type="button" aria-label={languageLabels.zoomOut} data-icon-tooltip={languageLabels.zoomOut} onClick={() => adjustZoom(-MERMAID_ZOOM_STEP)}>
              −
            </Button>
            <Button unstyled type="button" className="session-mermaid-zoom-reset" aria-label={languageLabels.resetZoom} data-icon-tooltip={languageLabels.resetZoom} onClick={resetZoom}>
              {Math.round(zoom * 100)}%
            </Button>
          </div>
        ) : null}
        {!diagnostic ? (
          <Button unstyled type="button" onClick={() => setShowSource((current) => !current)}>
            {showSource ? languageLabels.showDiagramPreview : languageLabels.showDiagramSource}
          </Button>
        ) : null}
        <MermaidCopyButton label={languageLabels.copyDiagram} copiedLabel={languageLabels.copied} failedLabel={languageLabels.copyFailed} text={props.code} />
      </div>
    </div>
  );
});

/** 图表复制按钮只在剪贴板写入成功后确认，并向辅助阅读用户同步结果。 */
function MermaidCopyButton(props: { label: string; copiedLabel: string; failedLabel: string; text: string }) {
  const [result, setResult] = useState<{ text: string; written: boolean } | null>(null);
  const copied = result?.text === props.text && result.written;
  const feedback = result?.text === props.text ? (result.written ? props.copiedLabel : props.failedLabel) : '';
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 1_400);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <Button
      unstyled
      type="button"
      className="session-copy-button"
      aria-label={feedback || props.label}
      data-icon-tooltip={feedback || props.label}
      data-copied={copied || undefined}
      disabled={!props.text}
      onClick={async () => {
        try {
          setResult({ text: props.text, written: await copyText(props.text) });
        } catch {
          setResult({ text: props.text, written: false });
        }
      }}
    >
      {copied ? <MessageCheckIcon /> : <Copy aria-hidden="true" weight="regular" />}
      <span className="session-sr-only" role="status">
        {feedback}
      </span>
    </Button>
  );
}

/// <reference types="vite/client" />
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { installIconTooltips } from './iconTooltip.js';
import { installMarkdownListInput } from './markdownListInput.js';
import { selectionCommentIcons } from './selectionCommentIcons.js';
import selectionCommentStyles from '../renderer/session/selectionComment.css?inline';
import { createBrowserPageTranslation, translationSourceElement, sourceText, isTranslationNode } from './browserTranslation.js';
import { browserAnnotationOverlayRootId as overlayRootId, type BrowserTranslationSegment, type ZeusBrowserPageAnchor as PageAnchor, type ZeusBrowserRect as Rect } from '@zeus/shared';
import { installBrowserPasswordAutofill } from './browserPasswordAutofill.js';
import { canvasSurfaceAt, resolveCanvasObject, semanticAnnotationElement } from './browserCanvasTarget.js';
import { createCanvasPicker, stillMatchesCanvasObject } from './browserCanvasPicker.js';
import { createCanvasCapture, waitForAnnotationPaint } from './browserCanvasCapture.js';

/** HTTP 页面同样使用浏览器随机数生成命令标识。 */
function createPageCommandId(): string {
  return globalThis.crypto.randomUUID?.() ?? globalThis.crypto.getRandomValues(new Uint32Array(4)).join('-');
}

function invokeBrowserPageCommand(commandType: string, body: unknown, channel: string, commandId = createPageCommandId()): Promise<unknown> {
  const envelope = Object.freeze({
    schemaGeneration: 'zeus-command-envelope-v1',
    commandId,
    commandType,
    actor: Object.freeze({ kind: 'user', id: 'desktop-browser-page-user' }),
    scope: Object.freeze({ kind: 'artifact', id: channel === 'zeus:browser-page:save-comment' ? 'browser-page-comment' : 'browser-passwords' }),
    expectedRevision: null,
    idempotencyKey: `desktop-browser-page:${commandId}`,
    issuedAt: new Date().toISOString(),
    payload: Object.freeze({ transport: 'electron-ipc', channel }),
  });
  return ipcRenderer.invoke(channel, Object.freeze({ envelope, body }));
}

/** 原生弹层复用沙箱 preload，只在宿主创建的本地文档中安装选择接口。 */
const isBrowserPrompt = process.isMainFrame && location.protocol === 'data:' && process.argv.includes('--zeus-browser-prompt');
if (isBrowserPrompt) {
  contextBridge.exposeInMainWorld('zeusBrowserPrompt', {
    /** 回传选择序号，关闭弹层时回传空选择。 */
    choose: (index: number | null) => ipcRenderer.send('zeus:browser-prompt:choose', index),
  });
} else {
  /** Electron 的会话设置只修改请求头。页面及各 frame 同步读取相同的首选语言。 */
  const languages = ipcRenderer.sendSync('zeus:browser-page:languages') as string[] | null;
  if (languages) {
    contextBridge.executeInMainWorld({
      /** 在网页脚本开始前安装当前文档的语言偏好，刷新时重新读取。 */
      func: (values: string[]) => {
        /** 与 Navigator.languages 一致，网页可读取但无法修改偏好列表。 */
        const preferred = Object.freeze(values);
        Object.defineProperties(navigator, {
          language: { configurable: true, get: () => preferred[0] },
          languages: { configurable: true, get: () => preferred },
        });
      },
      args: [languages],
    });
  }
  installBrowserPasswordAutofill((documentId) => invokeBrowserPageCommand('desktop.browser.autofill', { documentId }, 'zeus:browser-page:show-passwords'));
}

type Point = { x: number; y: number };
type DesignChange = { kind: 'text' | 'style'; selector?: string; property?: string; previous: string; next: string };
type BrowserComment = {
  id: string;
  number: number;
  body: string;
  anchor: PageAnchor;
  designChanges: DesignChange[];
  status: 'draft' | 'sent';
};
type SpeechRecognitionResultLike = { isFinal?: boolean; 0?: { transcript?: string } };
type SpeechRecognitionEventLike = { results: ArrayLike<SpeechRecognitionResultLike> };
type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
};
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

const state = {
  enabled: false,
  comments: [] as BrowserComment[],
  pointerSurface: null as Element | null,
  picking: false,
  pickRevision: 0,
  framePath: undefined as number[] | undefined,
  pageUrl: '',
  captureToken: undefined as string | undefined,
  editorLocated: true,
  pointerStart: null as { x: number; y: number } | null,
  pointerCurrent: null as { x: number; y: number } | null,
  suppressNextClick: false,
  /** 已有评论编辑时沿用身份，避免再次确认新增一条。 */
  editingCommentId: undefined as string | undefined,
  editorAnchor: null as PageAnchor | null,
  editorPoint: null as { x: number; y: number } | null,
  editorTarget: null as HTMLElement | null,
  /** 当前保存命令独占编辑器，截图准备请求须与本次提交匹配。 */
  savingCommentCommandId: undefined as string | undefined,
  renderScheduled: false,
};

/** 主进程同步到页内 Shadow DOM 的自动化视觉状态。 */
interface PageAutomationPayload {
  active?: boolean;
  tone?: 'brand' | 'warn';
  actionActive?: boolean;
  tool?: string;
  point?: { x: number; y: number };
}

const pagePreferredZh = !(typeof navigator !== 'undefined' && navigator.language && !navigator.language.toLowerCase().startsWith('zh'));

const automationState = {
  active: false,
  tone: 'brand' as 'brand' | 'warn',
  actionActive: false,
  tool: '',
  fadeTimer: null as ReturnType<typeof setTimeout> | null,
};

let rootHost: HTMLDivElement | null = null;
let shadow: ShadowRoot | null = null;
let hoverOutline: HTMLDivElement | null = null;
let regionOutline: HTMLDivElement | null = null;
let markerLayer: HTMLDivElement | null = null;
let editorPin: HTMLDivElement | null = null;
let editor: HTMLDivElement | null = null;
let captureNotice: HTMLDivElement | null = null;
let agentAura: HTMLDivElement | null = null;
let agentTargetBox: HTMLDivElement | null = null;
let agentTargetTag: HTMLSpanElement | null = null;
let agentRipple: HTMLDivElement | null = null;
let agentCursor: SVGSVGElement | null = null;
let speechRecognition: SpeechRecognitionLike | null = null;
let annotationTrackingActive = false;
let annotationMutationObserver: MutationObserver | null = null;

const {
  capture: captureCanvas,
  release: releaseCapture,
  checkSnapshot,
} = createCanvasCapture(
  () => rootHost,
  () => state.pickRevision,
  () => state.enabled,
);
const canvasPicker = createCanvasPicker(
  (surface, point) => captureCanvas<Rect>('detect', toRect(surface.getBoundingClientRect()), point),
  (rect) => (rect ? drawRect(hoverOutline, rect) : hide(hoverOutline)),
  (surface, point) => captureCanvas<{ rect: Rect; token: string }>('pick', toRect(surface.getBoundingClientRect()), point),
  releaseCapture,
);
/** 无稳定对象标识的编号仅在已核实的当前画面中显示。 */
const snapshotMarkers = new Set<string>();

/** 普通元素和画布共用悬停框，编辑中的选框仍属于当前批注。 */
function clearHover(): void {
  canvasPicker.clear();
  if (!state.editorAnchor) hide(hoverOutline);
}

function cancelCanvasPick(): void {
  state.pickRevision++;
  state.picking = false;
  clearHover();
}

/** 平移缩放时撤下静态编号，稳定对象的编号由当前边界恢复。 */
function canvasViewChanged(event?: Event): void {
  if (event && isOverlayEvent(event)) return;
  if (state.pointerSurface) {
    state.pointerStart = state.pointerSurface = null;
    state.suppressNextClick = true;
    hide(regionOutline);
  }
  cancelCanvasPick();
  // 同一文档短暂进入后台只暂停复核，视口或文档变更才使旧坐标失效。
  if (event?.type !== 'visibilitychange') {
    snapshotMarkers.clear();
    if (state.editorAnchor?.canvasTarget && !state.editorAnchor.canvasTarget.objectId) state.editorLocated = false;
  }
  scheduleRender();
}

/** 翻译走隔离预加载与 Main；网页不获得模型调用接口。 */
const pageTranslation = createBrowserPageTranslation({
  translate: async (runId, segments) => {
    /** 业务错误不带 Electron IPC 前缀，工具栏直接显示可操作的原因。 */
    const result = (await ipcRenderer.invoke('zeus:browser-page:translate', { runId, segments })) as { segments?: BrowserTranslationSegment[]; error?: string };
    if (!result.segments) throw new Error(result.error || '翻译失败，请重试。');
    return result.segments;
  },
  report: (runId, state, message) => ipcRenderer.send('zeus:browser-page:translation-state', { runId, state, message }),
  onLayout: () => render(),
});
function install(): void {
  if (document.getElementById(overlayRootId)) return;
  rootHost = document.createElement('div');
  rootHost.id = overlayRootId;
  rootHost.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  shadow = rootHost.attachShadow({ mode: 'closed' });
  /** 评论浮层使用共享提示机制，监听只作用于自己的 ShadowRoot。 */
  const disposeIconTooltips = installIconTooltips(shadow);
  /** 仅增强 Zeus 评论影子根，不修改所浏览网站自己的输入框。 */
  const disposeListInput = installMarkdownListInput(shadow);
  window.addEventListener('pagehide', disposeIconTooltips, { once: true });
  window.addEventListener('pagehide', disposeListInput, { once: true });
  /** 将同一份评论样式放入封闭 ShadowRoot，不影响被审阅网页。 */
  const style = document.createElement('style');
  style.textContent = `
    ${selectionCommentStyles}
    :host { all: initial; color-scheme: light dark; }
    :host([data-capture-hidden="true"]) { display: none !important; }
    * { box-sizing: border-box; }
    .outline { position: fixed; pointer-events: none; border: 2px solid #6155d8; border-radius: 4px; background: rgb(97 85 216 / 14%); display: none; }
    .region { border-style: dashed; border-radius: 8px; background: rgb(97 85 216 / 12%); }
    .markers { position: fixed; inset: 0; pointer-events: none; }
    .marker { position: fixed; pointer-events: auto; }
    .editor-pin { position: fixed; width: 26px; height: 26px; border: 2px solid white; border-radius: 999px; background: #6155d8; box-shadow: 0 3px 12px rgb(15 23 42 / 24%); display: none; pointer-events: none; transform: translate(-50%, -50%); }
    .editor-pin::after { position: absolute; left: 2px; bottom: -3px; width: 8px; height: 8px; border: 2px solid white; border-top: 0; border-right: 0; border-radius: 0 0 0 6px; background: #6155d8; content: ""; transform: rotate(-18deg); }
    .marker[hidden] { display: none; }
    .capture-notice { position: fixed; max-width: calc(100vw - 16px); padding: 5px 8px; border-radius: 5px; color: white; background: #29283b; font: 13px/1.4 system-ui; }
    .editor { pointer-events: auto; }
    :host([data-comment-screenshot]) :is(.editor, .editor-pin, .zeus-icon-tooltip) { opacity: 0; }
    .editor button[data-listening="true"] { background: rgb(97 85 216 / 12%); color: #6155d8; }
    /* A1 柔雾紫呼吸光晕与操作落点：全穿透不拦截网页交互，截图前通过 data-capture-hidden 整层隐藏。 */
    .agent-aura {
      --aura-rim: rgb(97 85 216 / 56%);
      --aura-mid: rgb(122 111 240 / 28%);
      --aura-far: rgb(180 169 255 / 14%);
      --aura-wash-peak: rgb(122 111 240 / 40%);
      --aura-wash-mid: rgb(97 85 216 / 18%);
      --aura-wash-edge: rgb(97 85 216 / 22%);
      position: fixed;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
      opacity: 0;
      transition: opacity 260ms ease;
    }
    .agent-aura[data-active="true"] { opacity: 1; }
    .agent-aura-edges {
      position: absolute;
      inset: 0;
      background:
        linear-gradient(180deg, var(--aura-mid) 0%, var(--aura-far) 28px, transparent 56px),
        linear-gradient(90deg, var(--aura-mid) 0%, var(--aura-far) 28px, transparent 56px),
        linear-gradient(270deg, var(--aura-mid) 0%, var(--aura-far) 28px, transparent 56px),
        linear-gradient(0deg, var(--aura-mid) 0%, var(--aura-far) 34px, transparent 72px);
      box-shadow:
        inset 0 0 0 2px var(--aura-rim),
        inset 0 0 28px 4px var(--aura-mid),
        inset 0 0 56px 10px var(--aura-far);
      animation: zeus-aura-inhale 2.4s ease-in-out infinite;
    }
    .agent-aura-bottom {
      position: absolute;
      left: -6%;
      right: -6%;
      bottom: 0;
      height: 112px;
      background:
        radial-gradient(64% 126% at 50% 108%, var(--aura-wash-peak) 0%, var(--aura-wash-mid) 48%, transparent 78%),
        linear-gradient(180deg, transparent 0%, var(--aura-far) 54%, var(--aura-wash-edge) 100%);
      animation: zeus-wash-inhale 2.4s ease-in-out infinite;
    }
    .agent-aura[data-tone="warn"] .agent-aura-edges {
      background:
        linear-gradient(180deg, rgb(217 119 6 / 24%) 0%, transparent 48px),
        linear-gradient(90deg, rgb(217 119 6 / 22%) 0%, transparent 44px),
        linear-gradient(270deg, rgb(217 119 6 / 22%) 0%, transparent 44px),
        linear-gradient(0deg, rgb(217 119 6 / 26%) 0%, transparent 56px);
      box-shadow:
        inset 0 0 0 2px rgb(217 119 6 / 60%),
        inset 0 0 28px 3px rgb(217 119 6 / 24%);
      animation: none;
      opacity: 0.92;
    }
    .agent-aura[data-tone="warn"] .agent-aura-bottom {
      background: radial-gradient(64% 124% at 50% 108%, rgb(217 119 6 / 32%) 0%, rgb(217 119 6 / 12%) 52%, transparent 78%);
      animation: none;
      opacity: 0.9;
    }
    .agent-target-box {
      position: fixed;
      pointer-events: none;
      border: 2px solid #7a6ff0;
      background: rgb(97 85 216 / 12%);
      border-radius: 6px;
      box-shadow: 0 0 0 3px rgb(122 111 240 / 20%), 0 0 18px rgb(122 111 240 / 30%);
      opacity: 0;
      transition: left 220ms cubic-bezier(.2,.8,.2,1), top 220ms cubic-bezier(.2,.8,.2,1), width 220ms, height 220ms, opacity 200ms ease;
    }
    .agent-target-box[data-show="true"] { opacity: 1; }
    .agent-target-tag {
      position: absolute;
      right: -2px;
      top: -21px;
      background: #6155d8;
      color: #ffffff;
      font: 600 10.5px/1.4 -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif;
      padding: 1px 6px;
      border-radius: 4px;
      white-space: nowrap;
    }
    .agent-cursor {
      position: fixed;
      pointer-events: none;
      width: 18px;
      height: 18px;
      transform: translate(-2px, -2px);
      opacity: 0;
      filter: drop-shadow(0 2px 5px rgb(97 85 216 / 48%));
      transition: left 280ms cubic-bezier(.22,1,.36,1), top 280ms cubic-bezier(.22,1,.36,1), opacity 200ms ease;
    }
    .agent-cursor[data-show="true"] { opacity: 1; }
    .agent-ripple {
      position: fixed;
      pointer-events: none;
      width: 30px;
      height: 30px;
      margin-left: -15px;
      margin-top: -15px;
      border-radius: 999px;
      border: 2px solid #7a6ff0;
      opacity: 0;
    }
    .agent-ripple.fire { animation: zeus-agent-ripple 580ms ease-out forwards; }
    @media (prefers-color-scheme: dark) {
      .agent-aura {
        --aura-rim: rgb(145 134 255 / 72%);
        --aura-mid: rgb(122 111 240 / 42%);
        --aura-far: rgb(97 85 216 / 22%);
        --aura-wash-peak: rgb(138 126 255 / 50%);
        --aura-wash-mid: rgb(97 85 216 / 26%);
        --aura-wash-edge: rgb(122 111 240 / 30%);
      }
    }
    @keyframes zeus-aura-inhale {
      0%, 100% { opacity: 0.28; transform: scale(1.012); }
      50% { opacity: 1; transform: scale(1); }
    }
    @keyframes zeus-wash-inhale {
      0%, 100% { opacity: 0.26; transform: translateY(18px) scaleY(0.86); }
      50% { opacity: 1; transform: translateY(0) scaleY(1.06); }
    }
    @keyframes zeus-agent-ripple {
      0% { transform: scale(0.35); opacity: 0.92; }
      100% { transform: scale(1.75); opacity: 0; }
    }
    @media (prefers-reduced-motion: reduce) {
      .agent-aura-edges, .agent-aura-bottom, .agent-ripple.fire { animation: none !important; opacity: 0.9; }
      .agent-aura, .agent-target-box, .agent-cursor { transition: none !important; }
    }
  `;
  shadow.append(style);
  if (process.isMainFrame) {
    agentAura = document.createElement('div');
    agentAura.className = 'agent-aura';
    agentAura.setAttribute('aria-hidden', 'true');
    const edges = document.createElement('div');
    edges.className = 'agent-aura-edges';
    const bottom = document.createElement('div');
    bottom.className = 'agent-aura-bottom';
    agentAura.append(edges, bottom);
    agentTargetBox = document.createElement('div');
    agentTargetBox.className = 'agent-target-box';
    agentTargetBox.setAttribute('aria-hidden', 'true');
    agentTargetTag = document.createElement('span');
    agentTargetTag.className = 'agent-target-tag';
    agentTargetBox.append(agentTargetTag);
    agentRipple = document.createElement('div');
    agentRipple.className = 'agent-ripple';
    agentRipple.setAttribute('aria-hidden', 'true');
    agentCursor = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    agentCursor.setAttribute('class', 'agent-cursor');
    agentCursor.setAttribute('viewBox', '0 0 24 24');
    agentCursor.setAttribute('aria-hidden', 'true');
    const cursorPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    cursorPath.setAttribute('d', 'M4 3L19 11.5L12.2 13.4L9.3 20L4 3Z');
    cursorPath.setAttribute('fill', '#6155d8');
    cursorPath.setAttribute('stroke', '#ffffff');
    cursorPath.setAttribute('stroke-width', '1.8');
    cursorPath.setAttribute('stroke-linejoin', 'round');
    agentCursor.append(cursorPath);
    shadow.append(agentAura, agentTargetBox, agentRipple, agentCursor);
  }
  hoverOutline = document.createElement('div');
  hoverOutline.className = 'outline';
  regionOutline = document.createElement('div');
  regionOutline.className = 'outline region';
  markerLayer = document.createElement('div');
  markerLayer.className = 'markers';
  editorPin = document.createElement('div');
  editorPin.className = 'editor-pin';
  editor = document.createElement('div');
  editor.className = 'editor session-response-annotation-editor';
  // 批注控件目前使用中文，不继承网页或 ShadowRoot 重置后的字体语言规则。
  editor.lang = 'zh-CN';
  editor.hidden = true;
  captureNotice = document.createElement('div');
  captureNotice.className = 'capture-notice';
  captureNotice.setAttribute('role', 'status');
  captureNotice.hidden = true;
  shadow.append(hoverOutline, regionOutline, markerLayer, editorPin, editor, captureNotice);
  (document.documentElement || document.body).append(rootHost);
  window.addEventListener(
    'pointercancel',
    () => {
      state.pointerStart = state.pointerSurface = null;
      cancelCanvasPick();
      hide(regionOutline);
    },
    true,
  );
  window.addEventListener(
    'pointerout',
    (event) => {
      if ((!event.relatedTarget || isFrameElement(event.relatedTarget)) && !state.picking && !state.pointerStart && !state.editorAnchor) {
        cancelCanvasPick();
      }
    },
    true,
  );
  render();
}

/** 仅在开启批注或存在未发送评论时追踪整页滚动与 DOM 变动，普通浏览不产生额外回调。 */
function syncAnnotationTracking(): void {
  const needed = Boolean(rootHost && (state.enabled || state.comments.length > 0 || (editor && !editor.hidden)));
  if (needed === annotationTrackingActive) return;
  annotationTrackingActive = needed;
  if (needed) {
    window.addEventListener('wheel', canvasViewChanged, { capture: true, passive: true });
    window.addEventListener('scroll', canvasViewChanged, true);
    window.addEventListener('resize', canvasViewChanged, true);
    document.addEventListener('visibilitychange', canvasViewChanged);
    window.addEventListener('pagehide', canvasViewChanged);
    annotationMutationObserver = new MutationObserver((records) => {
      if (records.some((record) => !isOverlayNode(record.target))) scheduleRender();
    });
    if (document.documentElement) {
      annotationMutationObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
    }
  } else {
    window.removeEventListener('wheel', canvasViewChanged, true);
    window.removeEventListener('scroll', canvasViewChanged, true);
    window.removeEventListener('resize', canvasViewChanged, true);
    document.removeEventListener('visibilitychange', canvasViewChanged);
    window.removeEventListener('pagehide', canvasViewChanged);
    annotationMutationObserver?.disconnect();
    annotationMutationObserver = null;
  }
}

async function hydrateFromHost(): Promise<void> {
  try {
    const message = await ipcRenderer.invoke('zeus:browser-page:get-state');
    handleBrowserPageCommand(null, { ...message, type: 'hydrate_comments' });
    if (process.isMainFrame && message?.automation) applyAutomationState(message.automation as PageAutomationPayload);
  } catch {
    // 页面关闭或导航竞态时由下一次 dom-ready 同步恢复。
  }
}

/** 将工具名映射为页内落点右上角的极简动词。 */
function automationActionTag(tool: string): string {
  if (tool === 'type') return pagePreferredZh ? '输入' : 'Type';
  if (tool === 'hover') return pagePreferredZh ? '悬停' : 'Hover';
  if (tool === 'drag') return pagePreferredZh ? '拖拽' : 'Drag';
  return pagePreferredZh ? '点击' : 'Click';
}

function clearAgentCue(): void {
  if (automationState.fadeTimer) {
    clearTimeout(automationState.fadeTimer);
    automationState.fadeTimer = null;
  }
  agentTargetBox?.removeAttribute('data-show');
  agentCursor?.removeAttribute('data-show');
}

function scheduleAgentCueFade(delayMs: number): void {
  if (automationState.fadeTimer) clearTimeout(automationState.fadeTimer);
  automationState.fadeTimer = setTimeout(() => {
    automationState.fadeTimer = null;
    agentTargetBox?.removeAttribute('data-show');
    agentCursor?.removeAttribute('data-show');
  }, delayMs);
}

/** 在目标元素或视口坐标处渲染短时高亮框、点击涟漪和微光标；画布与超大容器只显落点不框整屏。 */
function showAgentCue(point: Point | null, target: Element | null, tool: string, withRipple: boolean): void {
  if (!process.isMainFrame || !automationState.active) return;
  if (!rootHost && document.documentElement) install();
  let boxRect: Rect | null = null;
  if (target && target !== document.documentElement && target !== document.body && target.tagName !== 'CANVAS') {
    const rect = target.getBoundingClientRect();
    const area = rect.width * rect.height;
    const viewportArea = Math.max(1, window.innerWidth * window.innerHeight);
    if (rect.width >= 6 && rect.height >= 6 && area <= viewportArea * 0.65) {
      boxRect = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    }
  }
  if (agentTargetBox && agentTargetTag) {
    if (boxRect) {
      agentTargetBox.style.left = `${Math.max(2, boxRect.x - 3)}px`;
      agentTargetBox.style.top = `${Math.max(2, boxRect.y - 3)}px`;
      agentTargetBox.style.width = `${boxRect.width + 6}px`;
      agentTargetBox.style.height = `${boxRect.height + 6}px`;
      agentTargetTag.style.top = boxRect.y < 24 ? '4px' : '-21px';
      agentTargetTag.textContent = automationActionTag(tool);
      agentTargetBox.setAttribute('data-show', 'true');
    } else {
      agentTargetBox.removeAttribute('data-show');
    }
  }
  const cursorPoint = point ?? (boxRect ? { x: boxRect.x + boxRect.width * 0.65, y: boxRect.y + boxRect.height * 0.55 } : null);
  if (cursorPoint && agentCursor) {
    agentCursor.style.left = `${cursorPoint.x}px`;
    agentCursor.style.top = `${cursorPoint.y}px`;
    agentCursor.setAttribute('data-show', 'true');
  }
  if (withRipple && cursorPoint && agentRipple) {
    agentRipple.style.left = `${cursorPoint.x}px`;
    agentRipple.style.top = `${cursorPoint.y}px`;
    agentRipple.classList.remove('fire');
    void agentRipple.offsetWidth;
    agentRipple.classList.add('fire');
  }
  scheduleAgentCueFade(1_200);
}

/** 同步宿主推送的自动化光晕与当前动作落点。 */
function applyAutomationState(payload: PageAutomationPayload): void {
  if (!process.isMainFrame) return;
  const active = payload.active === true;
  if (active && !rootHost && document.documentElement) install();
  automationState.active = active;
  automationState.tone = payload.tone === 'warn' ? 'warn' : 'brand';
  automationState.actionActive = active && payload.actionActive === true;
  automationState.tool = typeof payload.tool === 'string' ? payload.tool : '';
  if (agentAura) {
    agentAura.setAttribute('data-active', String(active));
    agentAura.setAttribute('data-tone', automationState.tone);
  }
  render();
  if (!active) {
    clearAgentCue();
    return;
  }
  if (automationState.actionActive && payload.point && Number.isFinite(payload.point.x) && Number.isFinite(payload.point.y)) {
    const target = document.elementFromPoint(payload.point.x, payload.point.y);
    showAgentCue(payload.point, target, automationState.tool, automationState.tool === 'click' || automationState.tool === 'drag');
  } else if (!automationState.actionActive) {
    scheduleAgentCueFade(650);
  }
}

/** 被动捕获动作期间的可信鼠标落点，兼容 eN 引用点击与坐标点击。 */
function handleAutomationPointerDown(event: PointerEvent): void {
  if (!automationState.active || !automationState.actionActive || !event.isTrusted || isOverlayEvent(event)) return;
  const target = event.target instanceof Element ? event.target : null;
  showAgentCue({ x: event.clientX, y: event.clientY }, target, automationState.tool || 'click', true);
}

/** 被动捕获输入期间的聚焦元素，兼容 CUA 按 eN 引用填表。 */
function handleAutomationFocusIn(event: FocusEvent): void {
  if (!automationState.active || !automationState.actionActive || automationState.tool !== 'type' || isOverlayEvent(event)) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target) showAgentCue(null, target, 'type', false);
}

function handlePointerMove(event: PointerEvent): void {
  if (!state.enabled || !event.isTrusted || isOverlayEvent(event) || state.picking || state.editorAnchor) return;
  state.pointerCurrent = { x: event.clientX, y: event.clientY };
  if (state.pointerStart && distance(state.pointerStart, state.pointerCurrent) > 7) {
    clearHover();
    drawRect(regionOutline, rectangleFromPoints(state.pointerStart, state.pointerCurrent));
    if (state.pointerSurface) event.stopImmediatePropagation();
  } else {
    if (state.pointerStart) hide(regionOutline);
    const raw = annotationTargetFromEvent(event);
    // 子文档负责自己的悬停，父页的高亮框会遮住嵌入画面。
    const target = isFrameElement(raw) ? null : raw;
    const surface = target && canvasSurfaceAt(target, state.pointerCurrent);
    if (surface) canvasPicker.hover(surface, state.pointerCurrent);
    else if (target) {
      canvasPicker.clear();
      drawTargetRect(hoverOutline, semanticAnnotationElement(target));
    } else clearHover();
  }
}

function handlePointerDown(event: PointerEvent): void {
  if (!event.isTrusted || event.button !== 0 || isOverlayEvent(event)) return;
  if (!state.enabled) {
    if (snapshotMarkers.size) canvasViewChanged();
    return;
  }
  if (editorHasChanges()) {
    state.suppressNextClick = true;
    state.pointerStart = state.pointerSurface = null;
    event.preventDefault();
    event.stopImmediatePropagation();
    editor?.querySelector('textarea')?.focus({ preventScroll: true });
    return;
  }
  if (state.editorAnchor) closeEditor();
  if (state.picking) cancelCanvasPick();
  else state.pickRevision++;
  if (captureNotice) captureNotice.hidden = true;
  state.pointerStart = { x: event.clientX, y: event.clientY };
  state.pointerCurrent = state.pointerStart;
  const raw = annotationTargetFromEvent(event);
  state.pointerSurface = raw && canvasSurfaceAt(raw, state.pointerStart);
  if (state.pointerSurface) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}

function handlePointerUp(event: PointerEvent): void {
  if (!state.enabled || !event.isTrusted || event.button !== 0 || isOverlayEvent(event) || !state.pointerStart) return;
  state.pointerCurrent = { x: event.clientX, y: event.clientY };
  const start = state.pointerStart;
  const current = state.pointerCurrent;
  const surface = state.pointerSurface;
  state.pointerSurface = null;
  state.pointerStart = null;
  hide(regionOutline);
  hide(hoverOutline);
  const selection = window.getSelection();
  if (!surface && selection && !selection.isCollapsed && selection.toString().trim()) {
    const anchor = textAnchor(selection);
    anchor.marker = current;
    state.suppressNextClick = true;
    openEditor(anchor, commonSelectionElement(selection), current);
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  if (distance(start, current) > 7) {
    canvasPicker.clear();
    const anchor = regionAnchor(rectangleFromPoints(start, current));
    anchor.marker = current;
    state.suppressNextClick = true;
    openEditor(anchor, null, current);
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  if (surface) {
    event.preventDefault();
    event.stopImmediatePropagation();
    state.suppressNextClick = true;
    void pickCanvas(surface, current);
    return;
  }
  const raw = annotationTargetFromEvent(event);
  const target = raw && semanticAnnotationElement(raw);
  if (target) {
    const anchor = elementAnchor(target);
    anchor.marker = current;
    state.suppressNextClick = true;
    openEditor(anchor, target instanceof HTMLElement ? target : null, current);
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}

/** 点击锁定已高亮的对象，先保存目标画面，再显示输入框。 */
async function pickCanvas(surface: Element, point: Point): Promise<void> {
  const revision = ++state.pickRevision;
  state.picking = true;
  try {
    const hit = await canvasPicker.pick(surface, point);
    if (!hit || revision !== state.pickRevision || !surface.isConnected) {
      releaseCapture(hit?.captureToken);
      if (!hit && revision === state.pickRevision) showPickNotice('未能确定此处的单个对象。', point);
      return;
    }
    const token = hit.captureToken ?? (await captureCanvas<string>('capture', hit.rect, point));
    if (revision !== state.pickRevision || !state.enabled || !surface.isConnected) {
      releaseCapture(token ?? undefined);
      return;
    }
    if (!token) {
      showPickNotice('未能截取选中的画面，请再次点选。', point);
      return;
    }
    if (hit.target.source === 'object' && !stillMatchesCanvasObject(hit, point)) {
      releaseCapture(token);
      showPickNotice('对象位置已变化，请再次点选。', point);
      return;
    }
    const anchor = baseAnchor(hit.target.source === 'object' ? 'element' : 'region', hit.rect, {
      canvasTarget: hit.target,
      marker: point,
      selector: selectorFor(surface),
      shadowHostPath: shadowHostPath(surface),
      ...(hit.name ? { accessibleName: hit.name } : {}),
    });
    openEditor(anchor, null, point, undefined, token ?? undefined);
  } finally {
    if (state.pickRevision === revision) state.picking = false;
  }
}

/** 只有本次点击无法建立批注时，才在落点附近短暂显示原因。 */
let noticeTimer: number | undefined;
function showPickNotice(message: string, point: Point): void {
  if (!captureNotice) return;
  captureNotice.textContent = message;
  captureNotice.hidden = false;
  captureNotice.style.left = `${Math.max(4, Math.min(point.x, innerWidth - captureNotice.offsetWidth - 4))}px`;
  captureNotice.style.top = `${Math.max(4, Math.min(point.y + 12, innerHeight - captureNotice.offsetHeight - 4))}px`;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    if (captureNotice) captureNotice.hidden = true;
  }, 2500);
}

function handleClick(event: MouseEvent): void {
  const externalUrl = process.isMainFrame ? systemBrowserUrlFromEvent(event) : null;
  if (externalUrl) {
    event.preventDefault();
    event.stopImmediatePropagation();
    void ipcRenderer.invoke('zeus:browser-page:open-system-browser-link', externalUrl).catch(() => undefined);
    return;
  }
  if (!state.enabled || isOverlayEvent(event)) return;
  if (!state.suppressNextClick) return;
  state.suppressNextClick = false;
  event.preventDefault();
  event.stopImmediatePropagation();
}

function editorHasChanges(): boolean {
  if (!state.editorAnchor) return false;
  return Boolean(state.savingCommentCommandId) || editor?.querySelector('textarea')?.value !== (state.comments.find((item) => item.id === state.editingCommentId)?.body ?? '');
}

function systemBrowserUrlFromEvent(event: MouseEvent): string | null {
  if (!event.isTrusted || event.button !== 0 || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || state.enabled || isOverlayEvent(event)) return null;
  const anchor = event
    .composedPath()
    .filter((candidate): candidate is Element => candidate instanceof Element)
    .map((candidate) => candidate.closest('a[href]'))
    .find((candidate): candidate is HTMLAnchorElement => candidate instanceof HTMLAnchorElement);
  if (!anchor) return null;
  try {
    const url = new URL(anchor.href, document.baseURI);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** 网页评论只采集评论文本，与会话评论使用相同的确认和取消操作。 */
function openEditor(
  anchor: PageAnchor,
  target: HTMLElement | null,
  point: Point | null = anchor.marker ?? {
    x: anchor.rect.x + anchor.rect.width / 2,
    y: anchor.rect.y,
  },
  existing?: BrowserComment,
  captureToken?: string,
): void {
  if (!editor || state.savingCommentCommandId) {
    releaseCapture(captureToken);
    return;
  }
  cancelCanvasPick();
  releaseCapture(state.captureToken);
  state.captureToken = captureToken;
  state.editingCommentId = existing?.id;
  state.editorAnchor = anchor;
  // 本次无法核对位置时仍可编辑正文，居中打开且不绘制旧坐标。
  state.editorLocated = point !== null;
  state.editorPoint = point ?? { x: innerWidth / 2, y: innerHeight / 2 };
  state.editorTarget = target;
  editor.dataset.expanded = 'false';
  editor.innerHTML = `
    <div class="session-response-annotation-row">
      <button type="button" data-action="options" aria-label="评论选项" aria-expanded="false" data-icon-tooltip="评论选项">
        <svg aria-hidden="true" viewBox="${selectionCommentIcons.viewBox}" fill="currentColor"><path d="${selectionCommentIcons.options}"></path></svg>
      </button>
      <textarea rows="1" aria-label="评论内容" placeholder="添加评论…" maxlength="20000"></textarea>
      <button type="button" class="session-response-annotation-save" data-action="save" aria-label="完成评论" data-icon-tooltip="完成评论并添加到输入框">
        <svg aria-hidden="true" viewBox="${selectionCommentIcons.viewBox}" fill="currentColor"><path d="${selectionCommentIcons.save}"></path></svg>
      </button>
    </div>
    <div class="session-response-annotation-options" hidden>
      <button type="button" data-action="voice" aria-label="语音输入">语音输入</button>
      <button type="button" data-action="cancel">取消</button>
    </div>
  `;
  /** 网页专属操作放在共用的选项区，主输入行与会话、文件保持一致。 */
  const optionsButton = editor.querySelector<HTMLButtonElement>('[data-action="options"]')!;
  /** 展开状态由当前编辑器持有，关闭后随 DOM 一同清理。 */
  const options = editor.querySelector<HTMLDivElement>('.session-response-annotation-options')!;
  const textarea = editor.querySelector<HTMLTextAreaElement>('textarea')!;
  textarea.value = existing?.body ?? '';
  optionsButton.addEventListener('click', () => {
    options.hidden = !options.hidden;
    optionsButton.setAttribute('aria-expanded', String(!options.hidden));
    syncEditorActions(textarea);
  });
  editor.querySelector('[data-action="cancel"]')?.addEventListener('click', () => closeEditor());
  editor.querySelector('[data-action="save"]')?.addEventListener('click', () => void saveComment());
  const voiceButton = editor.querySelector<HTMLButtonElement>('[data-action="voice"]');
  if (voiceButton) installVoiceInput(voiceButton, textarea);
  textarea.addEventListener('input', () => {
    textarea.setCustomValidity('');
    syncEditorActions(textarea);
  });
  textarea.addEventListener('keydown', (event) => {
    // 评论框内的按键不应冒泡触发画布快捷键。
    event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeEditor();
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void saveComment();
    }
  });
  editor.hidden = false;
  if (!state.editorLocated) hide(hoverOutline);
  else if (target) drawTargetRect(hoverOutline, target);
  else drawRect(hoverOutline, anchor.rect);
  positionEditor(anchor);
  syncEditorActions(textarea);
  queueMicrotask(() => textarea.focus({ preventScroll: true }));
}

function positionEditor(anchor: PageAnchor): void {
  if (!editor || editor.hidden) return;
  const width = Math.min(editor.offsetWidth || 296, Math.max(1, window.innerWidth - 24));
  const height = editor.offsetHeight || 46;
  const point = state.editorPoint ??
    anchor.marker ?? {
      x: anchor.rect.x + anchor.rect.width / 2,
      y: anchor.rect.y,
    };
  const gap = 24;
  const preferredRight = point.x + gap;
  const preferredLeft = point.x - width - gap;
  const preferredX = state.editorLocated ? (preferredRight + width + 12 <= window.innerWidth ? preferredRight : preferredLeft) : (window.innerWidth - width) / 2;
  const x = Math.max(12, Math.min(window.innerWidth - width - 12, preferredX));
  const y = Math.max(12, Math.min(window.innerHeight - height - 12, point.y - height / 2));
  editor.style.left = `${x}px`;
  editor.style.top = `${y}px`;
  if (editorPin) {
    editorPin.style.display = state.editorLocated ? 'block' : 'none';
    editorPin.style.left = `${point.x}px`;
    editorPin.style.top = `${point.y}px`;
  }
}

/** 输入框按内容增长，选项展开时保留统一圆角并重新定位。 */
function syncEditorActions(textarea: HTMLTextAreaElement): void {
  if (!editor) return;
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.min(112, Math.max(28, textarea.scrollHeight))}px`;
  const hasBody = Boolean(textarea.value.trim());
  const saveButton = editor.querySelector<HTMLButtonElement>('[data-action="save"]');
  if (saveButton) saveButton.disabled = Boolean(state.savingCommentCommandId) || !hasBody;
  editor.dataset.expanded = String(textarea.scrollHeight > 36 || editor.querySelector('[data-action="options"]')?.getAttribute('aria-expanded') === 'true');
  if (state.editorAnchor) positionEditor(state.editorAnchor);
}

function installVoiceInput(button: HTMLButtonElement, textarea: HTMLTextAreaElement): void {
  const Recognition =
    (window as unknown as { webkitSpeechRecognition?: SpeechRecognitionConstructor; SpeechRecognition?: SpeechRecognitionConstructor }).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: SpeechRecognitionConstructor }).webkitSpeechRecognition;
  if (!Recognition) {
    button.dataset.iconTooltip = '聚焦输入框后使用系统听写';
    button.setAttribute('aria-label', button.dataset.iconTooltip);
    button.addEventListener('click', () => textarea.focus());
    return;
  }
  button.addEventListener('click', () => {
    if (speechRecognition) {
      speechRecognition.stop();
      return;
    }
    const recognition = new Recognition();
    speechRecognition = recognition;
    recognition.lang = document.documentElement.lang || navigator.language || 'en-US';
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      if (state.savingCommentCommandId || editor?.querySelector('textarea') !== textarea) return;
      const transcript = [...Array(event.results.length).keys()]
        .map((index) => event.results[index]?.[0]?.transcript ?? '')
        .join(' ')
        .trim();
      if (!transcript) return;
      textarea.value = [textarea.value.trim(), transcript].filter(Boolean).join(' ');
      syncEditorActions(textarea);
    };
    const finish = (): void => {
      button.dataset.listening = 'false';
      button.dataset.iconTooltip = '语音输入';
      button.setAttribute('aria-label', '语音输入');
      if (speechRecognition === recognition) speechRecognition = null;
    };
    recognition.onend = finish;
    recognition.onerror = finish;
    button.dataset.listening = 'true';
    // 常见停止操作不新增气泡，辅助名称继续说明当前动作。
    delete button.dataset.iconTooltip;
    button.setAttribute('aria-label', '停止语音输入');
    recognition.start();
  });
}

async function saveComment(): Promise<void> {
  if (!editor || !state.editorAnchor || state.savingCommentCommandId) return;
  const textarea = editor.querySelector<HTMLTextAreaElement>('textarea');
  const body = textarea?.value.trim() ?? '';
  // 输入法提交和重复点击不得创建多条相同评论。
  if (editor.hidden) return;
  if (!body) {
    textarea?.focus();
    return;
  }
  const buttons = [...editor.querySelectorAll<HTMLButtonElement>('button')];
  /** 已显示的正文在本地回执前保留，失败时仍可原地编辑与重试。 */
  const commandId = createPageCommandId();
  state.savingCommentCommandId = commandId;
  speechRecognition?.stop();
  for (const button of buttons) button.disabled = true;
  editor.setAttribute('aria-busy', 'true');
  editor.querySelector('[data-action="save"]')?.setAttribute('aria-busy', 'true');
  if (textarea) textarea.readOnly = true;
  renderMarkers();
  try {
    const saved = (await invokeBrowserPageCommand(
      'desktop.browser.save_comment',
      {
        commentId: state.editingCommentId,
        body,
        anchor: state.editorAnchor,
        captureToken: state.captureToken,
        // 保留旧评论的已存调整信息，新评论只记录用户内容。
        designChanges: state.comments.find((comment) => comment.id === state.editingCommentId)?.designChanges ?? [],
      },
      'zeus:browser-page:save-comment',
      commandId,
    )) as BrowserComment;
    if (state.editorLocated && state.captureToken && saved.anchor.canvasTarget && !saved.anchor.canvasTarget.objectId) snapshotMarkers.add(saved.id);
    state.savingCommentCommandId = undefined;
    closeEditor();
  } catch (error) {
    rootHost?.removeAttribute('data-comment-screenshot');
    if (textarea) textarea.readOnly = false;
    textarea?.focus({ preventScroll: true });
    textarea?.setCustomValidity(error instanceof Error ? error.message : String(error));
    textarea?.reportValidity();
  } finally {
    state.savingCommentCommandId = undefined;
    rootHost?.removeAttribute('data-comment-screenshot');
    editor.removeAttribute('aria-busy');
    editor.querySelector('[data-action="save"]')?.removeAttribute('aria-busy');
    for (const button of buttons) button.disabled = false;
    if (textarea) {
      textarea.readOnly = false;
      syncEditorActions(textarea);
    }
    renderMarkers();
  }
}

/** 关闭评论仅清理浮层，不修改被评论的网页内容。 */
function closeEditor(): void {
  if (state.savingCommentCommandId) return;
  cancelCanvasPick();
  if (speechRecognition) {
    speechRecognition.stop();
    speechRecognition = null;
  }
  if (editor) {
    editor.hidden = true;
    editor.innerHTML = '';
    editor.dataset.expanded = 'false';
  }
  hide(editorPin);
  hide(hoverOutline);
  hide(regionOutline);
  state.editingCommentId = undefined;
  state.editorAnchor = null;
  state.editorPoint = null;
  state.editorTarget = null;
  releaseCapture(state.captureToken);
  state.captureToken = undefined;
  window.getSelection()?.removeAllRanges();
}

function elementAnchor(element: Element): PageAnchor {
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const role = element.getAttribute('role') || implicitRole(element);
  const explicitAccessibleName = element.getAttribute('aria-label') || element.getAttribute('alt') || element.getAttribute('title') || '';
  const inputValue = element instanceof HTMLInputElement ? element.value : '';
  const semanticText = element instanceof HTMLElement ? firstVisibleTextNode(element)?.data : sourceText(element);
  const accessibleName = explicitAccessibleName || (role === 'button' || role === 'link' || role === 'heading' ? normalizedText(inputValue || semanticText || sourceText(element), 1_000) : '');
  return baseAnchor('element', rect, {
    selector: selectorFor(element),
    elementPath: elementPath(element),
    shadowHostPath: shadowHostPath(element),
    role,
    accessibleName,
    tagName: element.tagName,
    immediateText: normalizedText(sourceText(element), 2_000),
    nearbyText: normalizedText(sourceText(element.parentElement), 2_000),
    fixed: style.position === 'fixed' || style.position === 'sticky',
  });
}

function regionAnchor(rect: Rect): PageAnchor {
  const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  /** 译文浮层所在区域使用原文元素保存定位。 */
  const element = target ? translationSourceElement(target) : null;
  return baseAnchor('region', rect, {
    ...(element ? { selector: selectorFor(element), elementPath: elementPath(element), nearbyText: normalizedText(sourceText(element.parentElement), 2_000) } : {}),
  });
}

function textAnchor(selection: Selection): PageAnchor {
  const range = selection.getRangeAt(0);
  const rects = [...range.getClientRects()].map(toRect);
  const rect = unionRects(rects);
  const startElement = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const endElement = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
  // 译文字数与原文偏移不同，保存原文元素锚点，避免恢复原文后留下失效的文本范围。
  if (startElement && (isTranslationNode(range.startContainer) || isTranslationNode(range.endContainer))) return elementAnchor(translationSourceElement(startElement));
  return baseAnchor('text', rect, {
    ...(startElement ? { selector: selectorFor(startElement), elementPath: elementPath(startElement), nearbyText: normalizedText(sourceText(startElement.parentElement), 2_000) } : {}),
    immediateText: normalizedText(selection.toString(), 20_000),
    textRange: {
      text: selection.toString(),
      ...(startElement ? { startSelector: selectorFor(startElement) } : {}),
      startOffset: range.startOffset,
      ...(endElement ? { endSelector: selectorFor(endElement) } : {}),
      endOffset: range.endOffset,
      direction: selection.anchorNode === range.startContainer && selection.anchorOffset === range.startOffset ? 'forward' : 'backward',
      rects,
    },
  });
}

function baseAnchor(kind: PageAnchor['kind'], rect: DOMRect | Rect, details: Partial<PageAnchor>): PageAnchor {
  return {
    kind,
    pageUrl: state.pageUrl || topPageUrl(),
    frameUrl: location.href,
    pageTitle: document.title,
    frameDepth: frameDepth(),
    framePath: state.framePath,
    rect: toRect(rect),
    viewport: { width: window.innerWidth, height: window.innerHeight, deviceScaleFactor: window.devicePixelRatio || 1 },
    scroll: { x: window.scrollX, y: window.scrollY },
    fixed: false,
    ...details,
  };
}

function selectorFor(element: Element): string {
  const root = element.getRootNode();
  const scope = root instanceof ShadowRoot ? root : document;
  if (element.id && scope.querySelectorAll(`#${CSS.escape(element.id)}`).length === 1) return `#${CSS.escape(element.id)}`;
  for (const attribute of ['data-shape-id', 'data-object-id', 'data-testid', 'data-test', 'data-cy', 'name', 'aria-label']) {
    const value = element.getAttribute(attribute);
    if (!value) continue;
    const selector = `${element.tagName.toLowerCase()}[${attribute}="${CSS.escape(value)}"]`;
    if (scope.querySelectorAll(selector).length === 1) return selector;
  }
  const parts: string[] = [];
  let current: Element | null = element;
  while (current && current !== document.documentElement && parts.length < 10) {
    let part = current.tagName.toLowerCase();
    const siblings = current.parentElement ? [...current.parentElement.children].filter((candidate) => candidate.tagName === current!.tagName) : [];
    if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
    parts.unshift(part);
    const candidate = parts.join(' > ');
    try {
      if (scope.querySelectorAll(candidate).length === 1) return candidate;
    } catch {
      // 继续构造父路径。
    }
    current = current.parentElement;
  }
  return parts.join(' > ') || element.tagName.toLowerCase();
}

function elementPath(element: Element): string {
  const parts: string[] = [];
  let current: Node | null = element;
  while (current instanceof Element && parts.length < 24) {
    const parent: Element | null = current.parentElement;
    const index = parent ? [...parent.children].indexOf(current) : 0;
    parts.unshift(`${current.tagName.toLowerCase()}[${index}]`);
    const root: Node = current.getRootNode();
    if (root instanceof ShadowRoot) {
      current = root.host;
      parts.unshift('::shadow');
    } else {
      current = parent;
    }
  }
  return parts.join('/');
}

function shadowHostPath(element: Element): string[] {
  const hosts: string[] = [];
  let current: Node = element;
  while (true) {
    const root = current.getRootNode();
    if (!(root instanceof ShadowRoot)) break;
    hosts.unshift(selectorFor(root.host));
    current = root.host;
  }
  return hosts;
}

function implicitRole(element: Element): string {
  const tag = element.tagName.toLowerCase();
  if (tag === 'button') return 'button';
  if (tag === 'a' && element.hasAttribute('href')) return 'link';
  if (element instanceof HTMLInputElement) {
    if (['button', 'submit', 'reset', 'image'].includes(element.type)) return 'button';
    if (element.type === 'checkbox') return 'checkbox';
    if (element.type === 'radio') return 'radio';
    if (element.type === 'range') return 'slider';
    if (element.type === 'number') return 'spinbutton';
    if (element.type === 'search') return 'searchbox';
    return 'textbox';
  }
  if (tag === 'textarea') return 'textbox';
  if (tag === 'select') return 'combobox';
  if (/^h[1-6]$/u.test(tag)) return 'heading';
  if (tag === 'img') return 'img';
  return '';
}

function topPageUrl(): string {
  try {
    return window.top?.location.href || location.href;
  } catch {
    return document.referrer || location.href;
  }
}

function frameDepth(): number {
  let depth = 0;
  let current: Window = window;
  try {
    while (current !== current.top && depth < 32) {
      depth += 1;
      current = current.parent;
    }
  } catch {
    return Math.max(1, depth);
  }
  return depth;
}

function hydrateComments(comments: BrowserComment[]): void {
  state.comments = comments.filter((comment) => comment.status === 'draft' && comment.anchor.frameUrl === location.href);
  for (const id of snapshotMarkers) if (!state.comments.some((comment) => comment.id === id)) snapshotMarkers.delete(id);
  renderMarkers();
}

/** 仅为正在保存的这条批注隐藏输入浮层，等来源页面画出编号再允许整页截图。 */
async function prepareCommentScreenshot({ ports: [reply] }: IpcRendererEvent, { commandId, commentId, comments }: { commandId: string; commentId: string; comments: BrowserComment[] }): Promise<void> {
  if (!reply) return;
  let ready = false;
  try {
    if (!rootHost || document.hidden || state.savingCommentCommandId !== commandId) return;
    rootHost.setAttribute('data-comment-screenshot', '');
    if (!state.comments.some((comment) => comment.id === commentId)) hydrateComments(comments);
    await waitForAnnotationPaint();
    const marker = markerLayer?.querySelector(`[data-comment-id="${CSS.escape(commentId)}"]`);
    ready = !document.hidden && state.savingCommentCommandId === commandId && Boolean(marker?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  } finally {
    reply.postMessage(ready);
    reply.close();
  }
}

/** 主动定位时重新核对快照。空值可居中编辑，过期的操作不再打开编辑器。 */
async function locateCommentTarget(comment: BrowserComment): Promise<Rect | null | undefined> {
  cancelCanvasPick();
  const anchor = comment.anchor;
  if (!snapshotMarkers.has(comment.id)) return liveAnchorRect(anchor, false);
  const revision = state.pickRevision;
  const matches = await captureCanvas<boolean>('matches', anchor.rect, anchor.marker ?? anchor.rect, comment.id);
  if (revision !== state.pickRevision || editorHasChanges() || !state.comments.some((item) => item.id === comment.id)) return undefined;
  if (matches === false) snapshotMarkers.delete(comment.id);
  return liveAnchorRect(anchor, matches === true);
}

function renderMarkers(): void {
  if (!markerLayer) return;
  markerLayer.replaceChildren();
  for (const comment of state.comments) {
    const marker = document.createElement('button');
    marker.className = 'marker session-response-annotation-marker';
    marker.type = 'button';
    marker.disabled = Boolean(state.savingCommentCommandId);
    marker.textContent = String(comment.number);
    marker.dataset.commentId = comment.id;
    marker.dataset.iconTooltip = `编辑第${comment.number}条网页评论`;
    marker.setAttribute('aria-label', `${marker.dataset.iconTooltip}：${comment.body}`);
    marker.addEventListener('click', async () => {
      if (editorHasChanges()) return;
      const anchor = comment.anchor;
      const rect = await locateCommentTarget(comment);
      if (rect === undefined || !marker.isConnected) return;
      openEditor(anchor, null, rect ? anchorMarker(anchor, rect) : null, comment);
      render();
    });
    markerLayer.append(marker);
  }
  render();
}

async function focusComment(commentId: string): Promise<void> {
  const comment = state.comments.find((candidate) => candidate.id === commentId);
  if (!comment || editorHasChanges()) return;
  if (comment.anchor.canvasTarget) {
    const rect = await locateCommentTarget(comment);
    if (rect === undefined) return;
    if (!inViewport(rect)) {
      openEditor(comment.anchor, null, null, comment);
      render();
      return;
    }
  }
  if (comment.anchor.selector) {
    try {
      elementForAnchor(comment.anchor)?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    } catch {
      // 失效锚点仍保留编号和结构化上下文。
    }
  }
  for (const marker of markerLayer?.querySelectorAll<HTMLElement>('.marker') ?? []) marker.dataset.focus = String(marker.dataset.commentId === commentId);
  setTimeout(() => {
    for (const marker of markerLayer?.querySelectorAll<HTMLElement>('.marker') ?? []) delete marker.dataset.focus;
  }, 1200);
}

function scheduleRender(): void {
  if (state.renderScheduled) return;
  state.renderScheduled = true;
  requestAnimationFrame(render);
}

// 画布相机与对象的移动可能完全不触发 DOM 变动。
let objectRefresh: number | undefined;
let snapshotRefresh: number | undefined;

/** 逐个复核可见的快照编号，协同画布重绘可能完全没有 DOM 事件。 */
async function refreshSnapshotMarker(): Promise<void> {
  try {
    if (document.hidden || state.picking || state.editorAnchor || !shadow) return;
    const id = snapshotMarkers.values().next().value;
    if (!id) return;
    snapshotMarkers.delete(id);
    snapshotMarkers.add(id);
    const anchor = state.comments.find((comment) => comment.id === id)?.anchor;
    if (!anchor || (await checkSnapshot(id, anchor.rect, anchor.marker ?? anchor.rect, shadow.querySelectorAll('.marker,.outline,.capture-notice'))) === false) {
      snapshotMarkers.delete(id);
    }
  } finally {
    snapshotRefresh = undefined;
    scheduleRender();
  }
}

function render(): void {
  state.renderScheduled = false;
  if (rootHost) rootHost.style.display = state.enabled || state.comments.length || !editor?.hidden || automationState.active ? 'block' : 'none';
  syncAnnotationTracking();
  if (state.editorAnchor && editor && !editor.hidden) {
    const anchor = state.editorAnchor;
    const rect = liveAnchorRect(anchor, state.editorLocated);
    if (rect && (!anchor.canvasTarget || inViewport(rect))) {
      state.editorLocated = true;
      if (state.editorTarget) drawTargetRect(hoverOutline, state.editorTarget);
      else drawRect(hoverOutline, rect);
      if (anchor.canvasTarget) state.editorPoint = anchorMarker(anchor, rect);
      positionEditor({ ...anchor, rect });
    } else {
      state.editorLocated = false;
      state.editorPoint = { x: innerWidth / 2, y: innerHeight / 2 };
      positionEditor(anchor);
      hide(hoverOutline);
      hide(editorPin);
    }
  }
  for (const marker of markerLayer?.querySelectorAll<HTMLElement>('.marker') ?? []) {
    const comment = state.comments.find((candidate) => candidate.id === marker.dataset.commentId);
    if (!comment) continue;
    const rect = liveAnchorRect(comment.anchor, snapshotMarkers.has(comment.id));
    marker.hidden = Boolean(comment.anchor.canvasTarget && !inViewport(rect));
    if (!rect || marker.hidden) continue;
    const point = anchorMarker(comment.anchor, rect);
    marker.style.left = `${Math.max(3, Math.min(window.innerWidth - 26, point.x - 11))}px`;
    marker.style.top = `${Math.max(3, Math.min(window.innerHeight - 26, point.y - 11))}px`;
  }
  const followsObject = state.editorAnchor?.canvasTarget?.objectId || state.comments.some((item) => item.anchor.canvasTarget?.objectId);
  if (objectRefresh === undefined && followsObject && !document.hidden) {
    objectRefresh = window.setTimeout(() => {
      objectRefresh = undefined;
      scheduleRender();
    }, 180);
  }
  if (snapshotRefresh === undefined && snapshotMarkers.size && !document.hidden && !state.editorAnchor) {
    snapshotRefresh = window.setTimeout(() => void refreshSnapshotMarker(), 2000);
  }
}

function inViewport(rect: Rect | null): boolean {
  return Boolean(rect && rect.x + rect.width > 0 && rect.y + rect.height > 0 && rect.x < innerWidth && rect.y < innerHeight);
}

function elementForAnchor(anchor: PageAnchor): Element | null {
  if (anchor.selector) {
    try {
      let scope: Document | ShadowRoot | null = document;
      for (const selector of anchor.shadowHostPath ?? []) scope = scope?.querySelector(selector)?.shadowRoot ?? null;
      return scope?.querySelector(anchor.selector) ?? null;
    } catch {
      // 使用保存时几何回退。
    }
  }
  return null;
}

/** 对象边界以编辑器本次返回为准；区域永远保留自己的范围。 */
function liveAnchorRect(anchor: PageAnchor, snapshotVisible: boolean): Rect | null {
  if (anchor.canvasTarget) {
    const { engine, objectId } = anchor.canvasTarget;
    if (!objectId || !engine) return snapshotVisible ? anchor.rect : null;
    const surface = elementForAnchor(anchor);
    return surface ? (resolveCanvasObject(surface, engine, objectId)?.rect ?? null) : null;
  }
  const element = anchor.kind !== 'region' && elementForAnchor(anchor);
  if (element) return toRect(element.getBoundingClientRect());
  return {
    ...anchor.rect,
    x: anchor.fixed ? anchor.rect.x : anchor.rect.x + anchor.scroll.x - window.scrollX,
    y: anchor.fixed ? anchor.rect.y : anchor.rect.y + anchor.scroll.y - window.scrollY,
  };
}

function anchorMarker(anchor: PageAnchor, rect: Rect): Point {
  const marker = anchor.marker ?? { x: anchor.rect.x + anchor.rect.width - 1, y: anchor.rect.y };
  return {
    x: rect.x + (marker.x - anchor.rect.x) * (anchor.canvasTarget ? rect.width / (anchor.rect.width || 1) : 1),
    y: rect.y + (marker.y - anchor.rect.y) * (anchor.canvasTarget ? rect.height / (anchor.rect.height || 1) : 1),
  };
}

function isOverlayEvent(event: Event): boolean {
  return event.composedPath().some((candidate) => isOverlayNode(candidate));
}

function isFrameElement(target: EventTarget | null): boolean {
  return target instanceof HTMLIFrameElement || target instanceof HTMLFrameElement;
}

function annotationTargetFromEvent(event: Event): Element | null {
  const target = event.composedPath().find((candidate): candidate is Element => candidate instanceof Element && !isOverlayNode(candidate));
  return target ? translationSourceElement(target) : null;
}

function isOverlayNode(value: unknown): boolean {
  return value === rootHost || value === shadow || (value instanceof Node && Boolean(shadow?.contains(value)));
}

function drawRect(element: HTMLElement | null, rect: DOMRect | Rect): void {
  if (!element) return;
  element.style.display = 'block';
  element.style.left = `${rect.x}px`;
  element.style.top = `${rect.y}px`;
  element.style.width = `${Math.max(0, rect.width)}px`;
  element.style.height = `${Math.max(0, rect.height)}px`;
}

function drawTargetRect(outline: HTMLElement | null, target: Element): void {
  if (!outline) return;
  drawRect(outline, target.getBoundingClientRect());
  const radius = getComputedStyle(target).borderRadius;
  outline.style.borderRadius = radius && radius !== '0px' ? radius : '4px';
}

function hide(element: HTMLElement | null): void {
  if (element) element.style.display = 'none';
}

function rectangleFromPoints(start: { x: number; y: number }, end: { x: number; y: number }): Rect {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) };
}

function distance(left: { x: number; y: number }, right: { x: number; y: number }): number {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

function toRect(rect: DOMRect | Rect): Rect {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function unionRects(rects: Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function normalizedText(value: string | null | undefined, maximum: number): string {
  return (value || '').replace(/\s+/gu, ' ').trim().slice(0, maximum);
}

/** 读取元素的可见语义文本用于保存锚点，不修改网页节点。 */
function firstVisibleTextNode(element: HTMLElement): Text | null {
  /** 遍历当前元素内的文本节点。 */
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  /** 当前待检查的文本。 */
  let node = walker.nextNode();
  while (node) {
    if (node instanceof Text && node.data.trim()) {
      /** 隐藏、脚本和样式内容不作为批注原文。 */
      const parent = node.parentElement;
      /** 样式只用于判断可见性。 */
      const style = parent ? getComputedStyle(parent) : null;
      if (parent && !isTranslationNode(node) && !parent.closest('script,style,noscript,[aria-hidden="true"]') && style?.display !== 'none' && style?.visibility !== 'hidden') return node;
    }
    node = walker.nextNode();
  }
  return null;
}

function commonSelectionElement(selection: Selection): HTMLElement | null {
  if (!selection.rangeCount) return null;
  const container = selection.getRangeAt(0).commonAncestorContainer;
  /** 选择译文时，编辑器和保存锚点都跟随原文。 */
  const element = container instanceof HTMLElement ? container : container.parentElement;
  /** 上游把每个译文容器映射回对应的原文宿主。 */
  const source = element ? translationSourceElement(element) : null;
  return source instanceof HTMLElement ? source : null;
}

/** 批注由目标 frame 自己处理，整页翻译仍由顶层发起。 */
function handleBrowserPageCommand(_event: unknown, message: unknown): void {
  if (!message || typeof message !== 'object') return;
  const command = message as { type?: unknown; enabled?: unknown; comments?: unknown; annotationMode?: unknown; commentId?: unknown; runId?: unknown; serviceId?: unknown; framePath?: number[]; pageUrl?: string };
  if (command.framePath) state.framePath = command.framePath;
  if (command.pageUrl) state.pageUrl = command.pageUrl;
  if (process.isMainFrame && command.type === 'start_translation' && typeof command.runId === 'string' && typeof command.serviceId === 'string') {
    pageTranslation.start(command.runId, command.serviceId);
  } else if (process.isMainFrame && command.type === 'stop_translation') {
    pageTranslation.stop();
  } else if (command.type === 'set_annotation_mode') {
    state.enabled = command.enabled === true;
    if (state.enabled && !rootHost && document.documentElement) install();
    if (!state.enabled) {
      if (captureNotice) captureNotice.hidden = true;
      state.pointerSurface = state.pointerStart = null;
      cancelCanvasPick();
      hide(hoverOutline);
      hide(regionOutline);
      closeEditor();
    }
    render();
  } else if (command.type === 'hydrate_comments') {
    state.enabled = command.annotationMode === true;
    const comments = Array.isArray(command.comments) ? (command.comments as BrowserComment[]) : [];
    if ((state.enabled || comments.length) && !rootHost && document.documentElement) install();
    hydrateComments(comments);
  } else if (process.isMainFrame && command.type === 'set_automation_state') {
    applyAutomationState(command as PageAutomationPayload);
  } else if (command.type === 'focus_comment' && typeof command.commentId === 'string') {
    void focusComment(command.commentId);
  }
}

if (!isBrowserPrompt) {
  // 在页面注册绘图手势前接入捕获阶段，批注单击不会触发网站的画笔。
  window.addEventListener('pointermove', handlePointerMove, true);
  window.addEventListener('pointerdown', handlePointerDown, true);
  window.addEventListener('pointerup', handlePointerUp, true);
  window.addEventListener('click', handleClick, true);
  window.addEventListener(
    'keydown',
    (event) => {
      if (!event.isTrusted || !(event.metaKey || event.ctrlKey) || event.key !== '.') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void ipcRenderer.invoke('zeus:browser-page:set-annotation-mode', !state.enabled);
    },
    true,
  );
  if (process.isMainFrame) {
    window.addEventListener('pointerdown', handleAutomationPointerDown, { capture: true, passive: true });
    window.addEventListener('focusin', handleAutomationFocusIn, { capture: true, passive: true });
    window.addEventListener(
      'pagehide',
      () => {
        clearAgentCue();
        pageTranslation.stop();
      },
      { once: true },
    );
  }
  ipcRenderer.on('zeus-browser-page:command', handleBrowserPageCommand);
  ipcRenderer.on('zeus:browser-page:prepare-comment-screenshot', prepareCommentScreenshot);
  const ready = () => {
    void hydrateFromHost();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true });
  else ready();
}

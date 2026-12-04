import type { ZeusBrowserPageAnchor, ZeusBrowserRect as Rect } from '@zeus/shared';
import { canvasObjectAt } from './browserCanvasTarget.js';

type Point = Pick<Rect, 'x' | 'y'>;

/** 鼠标命中的画布对象或像素区域，边界单位为视口 CSS 像素。 */
export type CanvasPick = {
  surface: Element;
  rect: Rect;
  target: NonNullable<ZeusBrowserPageAnchor['canvasTarget']>;
  name?: string;
  /** 像素点选时与识别结果来自同一帧的截图凭据。 */
  captureToken?: string;
};

function contains(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.y >= rect.y && point.x < rect.x + rect.width && point.y < rect.y + rect.height;
}

/** 文档几何允许一个 CSS 像素的舍入差。 */
function sameRect(a: Rect, b: Rect): boolean {
  return Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
}

/** 局部截图缩采样后，容许边缘有界漂移，同时要求两个区间大部分重合。 */
function sameVisualSpan(start: number, size: number, nextStart: number, nextSize: number): boolean {
  const end = start + size;
  const nextEnd = nextStart + nextSize;
  const tolerance = Math.min(6, Math.max(2, Math.min(size, nextSize) * 0.04));
  const overlap = Math.min(end, nextEnd) - Math.max(start, nextStart);
  return Math.abs(start - nextStart) <= tolerance && Math.abs(end - nextEnd) <= tolerance && overlap >= Math.max(size, nextSize) * 0.8;
}

function sameVisualRect(a: Rect, b: Rect): boolean {
  return sameVisualSpan(a.x, a.width, b.x, b.width) && sameVisualSpan(a.y, a.height, b.y, b.height);
}

function objectPick(surface: Element, point: Point): CanvasPick | null {
  const hit = canvasObjectAt(surface, point);
  // 白板引擎可为细线、控制柄设置比可见图形更宽的命中范围。
  if (!hit || (hit.engine === 'dom' && !contains(hit.rect, point))) return null;
  return { surface, rect: hit.rect, name: hit.name, target: { source: 'object', engine: hit.engine, objectId: hit.objectId } };
}

/** 点击时重新命中，避免在旧高亮位置打开另一个对象的批注。 */
function sameTarget(previous: CanvasPick, current: CanvasPick): boolean {
  if (previous.surface !== current.surface || previous.target.source !== current.target.source || previous.target.engine !== current.target.engine) return false;
  if (previous.target.source === 'visual') return sameVisualRect(previous.rect, current.rect);
  if (previous.target.objectId || current.target.objectId) return previous.target.objectId === current.target.objectId;
  return previous.name === current.name && sameRect(previous.rect, current.rect);
}

/** 截图完成后再核对鼠标下的对象与截图位置，画布重排后丢弃已过期的截图。 */
export function stillMatchesCanvasObject(pick: CanvasPick, point: Point): boolean {
  if (pick.target.source !== 'object' || !pick.surface.isConnected) return false;
  const current = objectPick(pick.surface, point);
  return current !== null && sameTarget(pick, current) && sameVisualRect(pick.rect, current.rect);
}

/** 对象读取按帧合并；指针停稳 120 毫秒后才为没有对象模型的画布请求截图。 */
export function createCanvasPicker(
  detect: (surface: Element, point: Point) => Promise<Rect | null>,
  onHover: (rect: Rect | null) => void,
  select: (surface: Element, point: Point) => Promise<{ rect: Rect; token: string } | null>,
  release: (token?: string) => void,
) {
  let generation = 0;
  let frame: number | undefined;
  let timer: number | undefined;
  let latest: { surface: Element; point: Point } | null = null;
  let shown: CanvasPick | null = null;
  let samplePoint: Point | null = null;
  let picking = false;

  function show(candidate: CanvasPick | null): void {
    const wasVisible = shown !== null;
    shown = candidate;
    if (candidate || wasVisible) onHover(candidate?.rect ?? null);
  }

  function cancelScheduled(): void {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    frame = undefined;
    timer = undefined;
    latest = null;
  }

  async function visualPick(surface: Element, point: Point, request: number, capture: boolean): Promise<CanvasPick | null> {
    const bounds = surface.getBoundingClientRect();
    const url = surface.ownerDocument.URL;
    const sample = await (capture ? select(surface, point) : detect(surface, point).then((rect) => rect && { rect, token: undefined })).catch(() => null);
    if (!sample) return null;
    const { rect, token } = sample;
    const validSurface = generation === request && surface.isConnected && surface.ownerDocument.URL === url && sameRect(bounds, surface.getBoundingClientRect());
    if (validSurface && contains(rect, point) && !objectPick(surface, point)) {
      return { surface, rect, target: { source: 'visual' }, ...(token ? { captureToken: token } : {}) };
    }
    if (token) release(token);
    return null;
  }

  function hover(surface: Element, point: Point): void {
    if (picking) return;
    generation++;
    // 网页普通元素和画布共用高亮框，移入画布后先撤掉上一处网页高亮。
    if (!latest && !shown) onHover(null);
    latest = { surface, point };
    window.clearTimeout(timer);
    if (shown && (shown.surface !== surface || (shown.target.source === 'visual' && !contains(shown.rect, point)))) show(null);
    if (frame !== undefined) return;
    frame = window.requestAnimationFrame(() => {
      frame = undefined;
      if (!latest) return;
      const { surface, point } = latest;
      const request = generation;
      const object = objectPick(surface, point);
      if (object) {
        show(object);
        return;
      }
      if (shown?.target.source === 'object') show(null);
      if (shown && samplePoint) {
        // 框内轻微移动复用高亮，大幅移动再检查是否命中了内层图形。
        const radius = Math.min(32, Math.max(8, Math.min(shown.rect.width, shown.rect.height) / 3));
        if (Math.hypot(point.x - samplePoint.x, point.y - samplePoint.y) < radius) return;
      }
      timer = window.setTimeout(async () => {
        const candidate = await visualPick(surface, point, request, false);
        if (generation !== request) return;
        samplePoint = point;
        show(candidate);
      }, 120);
    });
  }

  async function pick(surface: Element, point: Point): Promise<CanvasPick | null> {
    const locked = shown;
    const request = ++generation;
    picking = true;
    cancelScheduled();
    show(null);
    try {
      if (!surface.isConnected || (locked && locked.surface !== surface)) return null;
      let candidate = objectPick(surface, point);
      if (!candidate && locked?.target.source !== 'object') candidate = await visualPick(surface, point, request, true);
      if (candidate && generation === request && (!locked || sameTarget(locked, candidate))) return candidate;
      if (candidate?.captureToken) release(candidate.captureToken);
      return null;
    } finally {
      if (generation === request) picking = false;
    }
  }

  /** 退出批注、切换页面或画布视口变化时，同时作废未结束的点选与悬停。 */
  function clear(): void {
    generation++;
    picking = false;
    cancelScheduled();
    show(null);
  }
  return { hover, pick, clear };
}

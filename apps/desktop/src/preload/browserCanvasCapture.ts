import { ipcRenderer } from 'electron';
import type { ZeusBrowserRect as Rect } from '@zeus/shared';

type Point = Pick<Rect, 'x' | 'y'>;
type CaptureMode = 'detect' | 'capture' | 'matches' | 'pick';
const channel = 'zeus:browser-page:canvas-capture';

/** 两次动画帧之间让浏览器绘制更新后的批注浮层。 */
export function waitForAnnotationPaint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/** 把批注浮层与选区的交集映射到单位矩形，留出 3 像素的描边与阴影。 */
function overlayMasks(rect: Rect, elements: Element[]): Rect[] | null {
  const masks: Rect[] = [];
  // 主进程比较 16×16 个样本；同一格被多个标记遮挡时仅计一次。
  const covered = new Uint8Array(16 * 16);
  let count = 0;
  for (const element of elements) {
    if (!element.isConnected || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const bounds = element.getBoundingClientRect();
    if (!bounds.width || !bounds.height) continue;
    const x = Math.max(0, (bounds.left - 3 - rect.x) / rect.width);
    const y = Math.max(0, (bounds.top - 3 - rect.y) / rect.height);
    const right = Math.min(1, (bounds.right + 3 - rect.x) / rect.width);
    const bottom = Math.min(1, (bounds.bottom + 3 - rect.y) / rect.height);
    if (x >= right || y >= bottom) continue;
    if (masks.length >= 12) return null;
    masks.push({ x, y, width: right - x, height: bottom - y });
    for (let row = Math.floor(y * 16); row < Math.ceil(bottom * 16); row++) {
      for (let column = Math.floor(x * 16); column < Math.ceil(right * 16); column++) {
        const index = row * 16 + column;
        if (!covered[index]) {
          covered[index] = 1;
          if (++count > 128) return null;
        }
      }
    }
  }
  return masks;
}

/** 主动点选需要干净的截图；后台核对通过遮罩排除浮层并保留其可见状态。 */
export function createCanvasCapture(root: () => HTMLElement | null, isCurrent: () => number, enabled: () => boolean) {
  let captureCount = 0;
  let captureVersion = 0;

  function release(token?: string): void {
    if (token) void ipcRenderer.invoke(channel, { mode: 'release', token }).catch(() => {});
  }

  async function capture<T>(mode: CaptureMode, rect: Rect, point: Point, commentId?: string): Promise<T | null> {
    const host = root();
    if (!host || document.hidden) return null;
    const revision = isCurrent();
    captureCount++;
    captureVersion++;
    host.style.opacity = '0';
    try {
      await waitForAnnotationPaint();
      if (document.hidden || (mode !== 'matches' && (!enabled() || revision !== isCurrent()))) return null;
      return (await ipcRenderer.invoke(channel, { mode, rect, point, commentId })) as T | null;
    } catch {
      return null;
    } finally {
      if (--captureCount === 0) host.style.removeProperty('opacity');
    }
  }

  /** 由页面轮流核对当前编号；返回空值表示画面暂时不可比，稍后再核对。 */
  async function checkSnapshot(commentId: string, rect: Rect, point: Point, overlays: Iterable<Element>): Promise<boolean | null> {
    if (!root() || document.hidden || captureCount || rect.width <= 0 || rect.height <= 0 || rect.x < 0 || rect.y < 0 || rect.x + rect.width > innerWidth || rect.y + rect.height > innerHeight) return null;
    const revision = isCurrent();
    const version = captureVersion;
    const elements = Array.from(overlays);
    const masks = overlayMasks(rect, elements);
    if (!masks) return null;
    try {
      const result: unknown = await ipcRenderer.invoke(channel, { mode: 'matches', rect, point, commentId, masks });
      if (typeof result !== 'boolean' || document.hidden || revision !== isCurrent() || version !== captureVersion) return null;
      // 截图过程中悬停框可能移动，旧遮罩不能证明画布内容发生变化。
      const latest = overlayMasks(rect, elements);
      if (
        !latest ||
        latest.length !== masks.length ||
        latest.some((mask, i) => {
          const original = masks[i];
          return mask.x !== original.x || mask.y !== original.y || mask.width !== original.width || mask.height !== original.height;
        })
      )
        return null;
      return result;
    } catch {
      return null;
    }
  }

  return { capture, release, checkSnapshot };
}

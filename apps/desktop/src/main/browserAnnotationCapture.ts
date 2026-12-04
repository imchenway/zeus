import { nativeImage, type NativeImage, type Rectangle, type WebContentsView, type WebFrameMain } from 'electron';
import { detectBrowserVisualTarget } from './browserVisualTarget.js';

type Point = { x: number; y: number };
type ViewportProjection = (frame: WebFrameMain, rect: Rectangle) => Promise<Rectangle | undefined>;

/** 把页面 CSS 矩形裁到当前可见区域，截图参数使用视图 DIP。 */
async function captureViewport(view: WebContentsView, frame: WebFrameMain, rect: Rectangle, project: ViewportProjection, complete = false) {
  const projected = await project(frame, rect);
  if (!projected || frame.isDestroyed() || frame.detached || view.webContents.isDestroyed()) return;
  const zoom = view.webContents.getZoomFactor();
  const bounds = view.getBounds();
  const embedded = Boolean(frame.parent);
  const start = embedded ? Math.ceil : Math.floor;
  const end = embedded ? Math.floor : Math.ceil;
  const left = start(projected.x * zoom);
  const top = start(projected.y * zoom);
  const right = end((projected.x + projected.width) * zoom);
  const bottom = end((projected.y + projected.height) * zoom);
  if (complete && (left < 0 || top < 0 || right > bounds.width || bottom > bounds.height)) return;
  const x = Math.max(0, left);
  const y = Math.max(0, top);
  const width = Math.min(bounds.width, right) - x;
  const height = Math.min(bounds.height, bottom) - y;
  if (width <= 0 || height <= 0) return;
  const image = await view.webContents.capturePage({ x, y, width, height });
  if (complete) {
    const latest = view.getBounds();
    if (right > latest.width || bottom > latest.height || view.webContents.getZoomFactor() !== zoom) return;
  }
  if (embedded) {
    const after = await project(frame, rect);
    if (!after || after.x !== projected.x || after.y !== projected.y || after.width !== projected.width || after.height !== projected.height || view.webContents.getZoomFactor() !== zoom) return;
  }
  if (!image.isEmpty()) return { image, x: x / zoom, y: y / zoom, width: width / zoom, height: height / zoom };
}

/** 统一按指定像素数采样，屏幕的 1x/2x 表示不进入识别坐标。 */
function sample(image: NativeImage, width: number, height: number): Buffer {
  const small = image.resize({ width, height, quality: 'good' });
  const bitmap = small.toBitmap({ scaleFactor: 1 });
  if (bitmap.length === width * height * 4) return bitmap;
  return nativeImage.createFromBuffer(small.toPNG()).resize({ width, height }).toBitmap();
}

/** 只有当前画面和用户选中的局部截图仍吻合时才重新显示视觉标记。 */
export function matchesBrowserAnnotation(current: NativeImage, previous: Buffer, masks: Rectangle[]): boolean | null {
  const reference = nativeImage.createFromBuffer(previous);
  if (reference.isEmpty()) return false;
  const oldSize = reference.getSize();
  const newSize = current.getSize();
  if (Math.abs((oldSize.width * newSize.height) / (oldSize.height * newSize.width) - 1) > 0.02) return null;
  const before = sample(reference, 16, 16);
  const after = sample(current, 16, 16);
  if (before.length !== 16 * 16 * 4 || before.length !== after.length) return null;
  let total = 0;
  let changed = 0;
  let features = 0;
  let count = 0;
  for (let i = 0; i < before.length; i += 4) {
    const x = (i / 4) % 16;
    const y = Math.floor(i / 64);
    if (masks.some((mask) => x < 16 * (mask.x + mask.width) && x + 1 > 16 * mask.x && y < 16 * (mask.y + mask.height) && y + 1 > 16 * mask.y)) continue;
    count++;
    const difference = Math.max(Math.abs(before[i] - after[i]), Math.abs(before[i + 1] - after[i + 1]), Math.abs(before[i + 2] - after[i + 2]));
    total += difference;
    if (difference > 12) changed++;
    if ((x > 0 && differentPixel(before, i, i - 4)) || (y > 0 && differentPixel(before, i, i - 64))) features++;
  }
  if (count < 128) return null;
  if (total > count * 3 || changed > count * 0.025) return false;
  // 纯色区域不足以证明对象身份，留给下一次画面变化处理。
  return features >= 4 ? true : null;
}

function differentPixel(bitmap: Buffer, first: number, second: number): boolean {
  return Math.max(Math.abs(bitmap[first] - bitmap[second]), Math.abs(bitmap[first + 1] - bitmap[second + 1]), Math.abs(bitmap[first + 2] - bitmap[second + 2])) > 18;
}

/** 取局部截图或在点击附近提取一个候选；识别结果换算回调用 frame 的 CSS 坐标。 */
export async function captureBrowserAnnotation(
  view: WebContentsView,
  frame: WebFrameMain,
  rect: Rectangle,
  point: Point,
  mode: 'capture' | 'detect' | 'pick' | 'matches',
  project: ViewportProjection,
): Promise<NativeImage | Rectangle | { rect: Rectangle; image: NativeImage } | null> {
  if (![rect.x, rect.y, rect.width, rect.height, point.x, point.y].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) return null;
  if (mode === 'capture' || mode === 'matches') return (await captureViewport(view, frame, rect, project, mode === 'matches'))?.image ?? null;
  if (point.x < rect.x || point.y < rect.y || point.x >= rect.x + rect.width || point.y >= rect.y + rect.height) return null;
  const x = Math.max(rect.x, point.x - 512);
  const y = Math.max(rect.y, point.y - 512);
  const sampleRect = { x, y, width: Math.min(rect.x + rect.width, point.x + 512) - x, height: Math.min(rect.y + rect.height, point.y + 512) - y };
  let previous: Rectangle | undefined;
  for (const area of [sampleRect, rect]) {
    if (previous) {
      if (rect.width === sampleRect.width && rect.height === sampleRect.height) return null;
      const full = await project(frame, rect);
      if (!full) return null;
      const zoom = view.webContents.getZoomFactor();
      const bounds = view.getBounds();
      const tolerance = 1 / zoom;
      const right = Math.min(bounds.width / zoom, full.x + full.width);
      const bottom = Math.min(bounds.height / zoom, full.y + full.height);
      if (Math.max(0, full.x) >= previous.x - tolerance && Math.max(0, full.y) >= previous.y - tolerance && right <= previous.x + previous.width + tolerance && bottom <= previous.y + previous.height + tolerance) return null;
    }
    const [capture, click] = await Promise.all([captureViewport(view, frame, area, project), project(frame, { ...point, width: 1, height: 1 })]);
    if (!capture || !click) return null;
    const ratio = Math.min(1, 768 / Math.max(capture.width, capture.height));
    const width = Math.max(1, Math.round(capture.width * ratio));
    const height = Math.max(1, Math.round(capture.height * ratio));
    const px = width / capture.width;
    const py = height / capture.height;
    // 单击时取最高分辨率的同一帧，转为 1x 表示后按实际物理像素裁图。
    const pixels = mode === 'pick' ? nativeImage.createFromBuffer(capture.image.toPNG({ scaleFactor: Math.max(1, ...capture.image.getScaleFactors()) })) : capture.image;
    const bitmap = sample(pixels, width, height);
    if (bitmap.length !== width * height * 4) return null;
    const target = detectBrowserVisualTarget(bitmap, width, height, { x: (click.x - capture.x) * px, y: (click.y - capture.y) * py });
    if (!target) {
      previous = { x: capture.x, y: capture.y, width: capture.width, height: capture.height };
      continue;
    }
    const local = {
      x: point.x + (capture.x + target.x / px - click.x) / click.width,
      y: point.y + (capture.y + target.y / py - click.y) / click.height,
      width: target.width / px / click.width,
      height: target.height / py / click.height,
    };
    // 全幅降采样只补回被小窗截断的大轮廓，不能把本来含混的小目标当成命中。
    if (previous && local.x >= sampleRect.x && local.y >= sampleRect.y && local.x + local.width <= sampleRect.x + sampleRect.width && local.y + local.height <= sampleRect.y + sampleRect.height) return null;
    if (mode === 'detect') return local;
    const size = pixels.getSize();
    const left = Math.floor((target.x * size.width) / width);
    const top = Math.floor((target.y * size.height) / height);
    const right = Math.ceil(((target.x + target.width) * size.width) / width);
    const bottom = Math.ceil(((target.y + target.height) * size.height) / height);
    const image = pixels.crop({ x: left, y: top, width: right - left, height: bottom - top });
    return image.isEmpty() ? null : { rect: local, image };
  }
  return null;
}

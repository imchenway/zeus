type Rect = { x: number; y: number; width: number; height: number };
type Outline = Rect & { label: number };

/** 相邻像素至少相差 6 个色阶才计入轮廓，兼顾浅色边框与截图中的轻微渐变。 */
const edgeContrast = 6;

function differentColor(bitmap: Uint8Array, first: number, second: number, contrast: number): boolean {
  return Math.abs(bitmap[first] - bitmap[second]) >= contrast || Math.abs(bitmap[first + 1] - bitmap[second + 1]) >= contrast || Math.abs(bitmap[first + 2] - bitmap[second + 2]) >= contrast;
}

/** 只补中间色真正过渡的边缘，避免把周围的背景网点扩大。 */
function softEdge(bitmap: Uint8Array, middle: number, span: number): boolean {
  return differentColor(bitmap, middle - span, middle + span, edgeContrast * 2) && differentColor(bitmap, middle - span, middle, 2) && differentColor(bitmap, middle, middle + span, 2);
}

/** 点击处须落在该笔划上，或确实由该轮廓封闭；折线包围盒内的空白不算命中。 */
function hitsOutline(outline: Outline, point: number, labels: Int32Array, stride: number, queue: Int32Array, visited: Uint8Array, pass: number): boolean {
  if (labels[point] === outline.label) return true;
  const left = outline.x + 1;
  const right = left + outline.width - 1;
  const top = outline.y + 1;
  const bottom = top + outline.height - 1;
  const neighbors = [-1, 1, -stride, stride];
  queue[0] = point;
  visited[point] = pass;
  let end = 1;
  for (let head = 0; head < end; head++) {
    const pixel = queue[head];
    const x = pixel % stride;
    const y = Math.floor(pixel / stride);
    if (x === left || x === right || y === top || y === bottom) return false;
    for (const offset of neighbors) {
      const next = pixel + offset;
      if (labels[next] === outline.label || visited[next] === pass) continue;
      visited[next] = pass;
      queue[end++] = next;
    }
  }
  return true;
}

/** 从本地 BGRA 截图提取点击处的可见轮廓。输入和返回坐标均为采样图像素。 */
export function detectBrowserVisualTarget(bitmap: Uint8Array, width: number, height: number, point: { x: number; y: number }): Rect | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 768 || height > 768 || bitmap.length !== width * height * 4) return null;
  const x = Math.floor(point.x);
  const y = Math.floor(point.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= width || y >= height) return null;

  // 图像四周保留一圈空像素，八邻域遍历在行尾不会绕到下一行。
  const stride = width + 2;
  const labels = new Int32Array(stride * (height + 2));
  for (let row = 0; row < height; row++) {
    let pixel = (row + 1) * stride + 1;
    let byte = row * width * 4;
    for (let column = 0; column < width; column++, pixel++, byte += 4) {
      if (column > 0 && differentColor(bitmap, byte, byte - 4, edgeContrast)) labels[pixel] = labels[pixel - 1] = -1;
      if (row > 0 && differentColor(bitmap, byte, byte - width * 4, edgeContrast)) labels[pixel] = labels[pixel - stride] = -1;
      // 浅色卡片缩小后，边界色差可能分摊在多个像素中。
      if (!labels[pixel] && ((column > 1 && column + 2 < width && softEdge(bitmap, byte, 8)) || (row > 1 && row + 2 < height && softEdge(bitmap, byte, width * 8)))) labels[pixel] = -1;
    }
  }

  const queue = new Int32Array(width * height);
  const neighbors = [-stride - 1, -stride, -stride + 1, -1, 1, stride - 1, stride, stride + 1];
  const candidates: Outline[] = [];
  let label = 0;
  for (let start = stride + 1; start < labels.length - stride; start++) {
    if (labels[start] !== -1) continue;
    labels[start] = ++label;
    queue[0] = start;
    let left = width,
      right = -1,
      top = height,
      bottom = -1;
    let end = 1;
    for (let head = 0; head < end; head++) {
      const pixel = queue[head];
      const column = (pixel % stride) - 1;
      const row = Math.floor(pixel / stride) - 1;
      left = Math.min(left, column);
      right = Math.max(right, column);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
      for (const offset of neighbors) {
        const next = pixel + offset;
        if (labels[next] !== -1) continue;
        labels[next] = label;
        queue[end++] = next;
      }
    }
    // 截片边缘的轮廓可能仍向外延伸。过滤背景网点，保留至少跨 6 个采样像素的细线。
    if (left === 0 || top === 0 || right === width - 1 || bottom === height - 1 || Math.max(right - left, bottom - top) < 5) continue;
    if (x < left || x > right || y < top || y > bottom) continue;
    candidates.push({ label, x: left, y: top, width: right - left + 1, height: bottom - top + 1 });
    // 密集嵌套时像素无法决定用户想点哪一层，同时限制封闭性检查的次数。
    if (candidates.length > 8) return null;
  }

  if (!candidates.length) return null;
  const pointIndex = (y + 1) * stride + x + 1;
  const visited = new Uint8Array(labels.length);
  const hits = candidates.filter((outline, index) => hitsOutline(outline, pointIndex, labels, stride, queue, visited, index + 1));
  hits.sort((a, b) => b.width * b.height - a.width * a.height);
  const outer = hits[0];
  if (!outer) return null;
  for (const inner of hits.slice(1)) {
    const insets = [inner.x - outer.x, inner.y - outer.y, outer.x + outer.width - inner.x - inner.width, outer.y + outer.height - inner.y - inner.height];
    const narrowest = Math.min(...insets);
    const widest = Math.max(...insets);
    // 同一粗描边会形成两条平行轮廓。仅合并各边间距相近且相对图形足够窄的内外框。
    if (narrowest >= -3 && (widest <= 3 || (widest - narrowest <= 2 && widest <= Math.min(12, outer.width / 6, outer.height / 6)))) continue;
    if (inner.width * inner.height < (outer.width * outer.height) / 16) {
      if (Math.max(inner.width, inner.height) <= 12) continue;
      // 缩略图中的一行文字可连成一个长轮廓；其中有多段不相连的横向笔划，区别于单条线段或小矩形。
      if (inner.height <= 12 && inner.width > inner.height * 2) {
        let runs = 0;
        const offset = (inner.y + Math.floor(inner.height / 2) + 1) * stride + inner.x + 1;
        for (let i = 0; i < inner.width; i++) {
          if (labels[offset + i] === inner.label && (i === 0 || labels[offset + i - 1] !== inner.label)) runs++;
        }
        if (runs >= 3) continue;
      }
    }
    return null;
  }
  return { x: outer.x, y: outer.y, width: outer.width, height: outer.height };
}

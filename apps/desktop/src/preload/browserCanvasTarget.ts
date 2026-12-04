import { contextBridge } from 'electron';

type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };

/** 单个画布对象在当前文档视口中的 CSS 像素边界。 */
export type CanvasHit = { rect: Rect; engine: string; objectId?: string; name?: string };

const controls =
  'button,a[href],input,textarea,select,summary,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[role="button"],[role="link"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],[role="option"],[role="textbox"],[role="spinbutton"],[role="tab"],[role="treeitem"],[role="slider"]';
const shapeNodes = '[data-shape-id],[data-object-id],[role="graphics-symbol"],[role="graphics-object"]';
const editorSurfaces = '.tl-canvas,.konvajs-content';
const labels = '[aria-label],[aria-labelledby]';
const svgGeometry = 'path,line,polyline,polygon,rect,circle,ellipse,use,image,text,foreignObject';
const svgDefinitions = 'defs,clipPath,mask,marker,pattern,symbol';

/** 图标归属控件，画布里的图形归属其有语义的对象。 */
export function semanticAnnotationElement(target: Element): Element {
  const control = target.closest(controls);
  if (control) return control;
  const shape = target.closest(shapeNodes);
  if (shape) return shape;
  if (target instanceof SVGElement) {
    return target.closest('g[aria-label],g[aria-labelledby],g[role],svg[role="img"]') ?? target;
  }
  const parentRole = target.closest('[role]');
  return parentRole?.matches('[role="application"],[role="presentation"],[role="none"]') ? target : (parentRole ?? target);
}

function containsPoint(element: Element, point: Point): boolean {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom;
}

function paintsBackground(style: CSSStyleDeclaration): boolean {
  const color = style.backgroundColor;
  const transparent = color === 'transparent' || (color.startsWith('rgba(') && color.endsWith(', 0)')) || color.endsWith(' / 0)');
  return style.opacity !== '0' && (!transparent || style.backgroundImage !== 'none');
}

/** 直接命中绘图节点时，以包含它的画布作为截图和对象重定位的坐标范围。 */
function drawingSurface(element: Element, point: Point): Element | null {
  const editor = element.closest(editorSurfaces);
  const shape = element.closest(shapeNodes);
  if (shape && editor) return editor;
  if (element instanceof SVGElement) {
    if (element.closest(svgDefinitions)) return null;
    let svg = element instanceof SVGSVGElement ? element : element.ownerSVGElement;
    while (svg?.ownerSVGElement) svg = svg.ownerSVGElement;
    if (!svg || (!editor && svg.closest('[role="img"],[aria-hidden="true"]'))) return null;
    if (editor || shape || svg.matches('[role="application"],[role="graphics-document"]')) return editor ?? svg;
    const rect = svg.getBoundingClientRect();
    if (Math.max(rect.width, rect.height) <= 40) {
      // 保留小型单图元图标；即使缩小，多图元绘图仍可直接选中。
      const walker = svg.ownerDocument.createTreeWalker(svg, NodeFilter.SHOW_ELEMENT, {
        acceptNode(node) {
          const child = node as Element;
          if (child.matches(svgDefinitions)) return NodeFilter.FILTER_REJECT;
          return child.matches(svgGeometry) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
      });
      if (!walker.nextNode() || !walker.nextNode()) return null;
    } else if (!svg.querySelector(svgGeometry)) return null;
    return svg;
  }
  if (shape) {
    const board = shape.parentElement?.closest('[role="application"],[role="graphics-document"],[data-canvas]');
    if (board && containsPoint(board, point)) return board;
    const parent = shape.parentElement;
    if (shape.hasAttribute('data-shape-id') && parent && parent !== document.body && containsPoint(parent, point)) return parent;
  }
  return null;
}

/** 将绘图表面和盖在它上面的透明收事件层归到同一画布。 */
export function canvasSurfaceAt(target: Element, point: Point): Element | null {
  if (target.closest(controls) || target.closest('[role="toolbar"],[role="menu"],[role="menubar"]')) return null;
  const editor = target.closest(editorSurfaces);
  const drawing = drawingSurface(target, point);
  if (drawing) return drawing;
  if (target instanceof HTMLCanvasElement) return editor ?? target;
  if (target.closest(shapeNodes) || target instanceof SVGElement) return null;
  if (target !== editor && target.matches('img,video,iframe,' + labels) && !target.matches('[role="application"]')) return null;
  if (editor) return editor;
  if (target.closest('[role="dialog"],[role="menu"]')) return null;
  for (const child of target.childNodes) {
    if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) return null;
  }
  const style = getComputedStyle(target);
  if (paintsBackground(style)) return null;
  const stack = document.elementsFromPoint(point.x, point.y);
  // 共用背景位于其绘图子节点后方；其他有内容的前景层会挡住底下的白板。
  function visibleSurface(surface: Element, stop: number): boolean {
    for (let i = 0; i < stop; i++) {
      const front = stack[i];
      if (front.contains(surface) || front === target) continue;
      if (front.closest(controls) || front.matches('img,video,iframe') || paintsBackground(getComputedStyle(front))) return false;
    }
    return true;
  }
  for (let i = 0; i < stack.length; i++) {
    const element = stack[i];
    let surface: Element | null = null;
    if (element instanceof HTMLCanvasElement || element.matches(editorSurfaces)) surface = element.closest(editorSurfaces) ?? element;
    else if (!element.closest(controls)) surface = drawingSurface(element, point);
    if (surface) return visibleSurface(element, i) && !element.closest(controls) ? surface : null;
  }
  if (style.position !== 'absolute' && style.position !== 'fixed' && !target.closest('[role="application"]') && !target.getElementsByTagName('canvas').length) return null;
  // pointer-events:none 的绘图层未入栈，以最近的在栈容器确定叠放顺序。
  let best: HTMLCanvasElement | null = null;
  let bestIndex = stack.length;
  for (const canvas of document.getElementsByTagName('canvas')) {
    if (!containsPoint(canvas, point) || canvas.closest(controls)) continue;
    const canvasStyle = getComputedStyle(canvas);
    if (canvasStyle.pointerEvents !== 'none' || canvasStyle.visibility !== 'visible' || canvasStyle.opacity === '0') continue;
    const index = stack.findIndex((element) => element.contains(canvas));
    if (index >= 0 && index < bestIndex && visibleSurface(canvas, index)) {
      best = canvas;
      bestIndex = index;
    }
  }
  return best?.closest(editorSurfaces) ?? best;
}

type KonvaShape = { id(): string; name(): string; getClassName(): string; getClientRect(): Rect; isVisible(): boolean };
type KonvaStage = {
  getContent(): Element;
  getIntersection(point: Point): KonvaShape | null;
  findOne(selector: (shape: KonvaShape) => boolean): KonvaShape | undefined;
};
type TlShape = { id: string; type: string };
type TlEditor = {
  getContainer(): Element;
  screenToPage(point: Point): Point;
  pageToScreen(point: Point): Point;
  getShapeAtPoint(point: Point, options: { hitInside: boolean; hitLabels: boolean }): TlShape | undefined;
  getShape(id: string): TlShape | undefined;
  getAncestorPageId(shape: TlShape): string | undefined;
  getCurrentPageId(): string;
  getShapeMaskedPageBounds(shape: TlShape): (Point & { w: number; h: number }) | undefined;
};
type Engine = 'tldraw' | 'konva';

/** Electron 把函数本体放到网页主世界；只调用页面公开的查询方法，不携带预加载上下文。 */
function readEditorObject(engine: Engine, boardIndex: number, point: Point | null, id: string | null): CanvasHit | null {
  try {
    const globals = window as Window & { editor?: TlEditor; Konva?: { stages?: KonvaStage[] } };
    const board = document.querySelectorAll(engine === 'konva' ? '.konvajs-content' : '.tl-canvas')[boardIndex];
    if (!board) return null;
    let rect: Rect;
    let objectId: string;
    let name: string;
    if (engine === 'konva') {
      const stage = globals.Konva?.stages?.find((item) => item.getContent() === board);
      if (!stage) return null;
      const viewport = board.getBoundingClientRect();
      if (!board.clientWidth || !board.clientHeight || !viewport.width || !viewport.height) return null;
      const scaleX = viewport.width / board.clientWidth;
      const scaleY = viewport.height / board.clientHeight;
      const shape = point ? stage.getIntersection({ x: (point.x - viewport.x) / scaleX, y: (point.y - viewport.y) / scaleY }) : stage.findOne((node) => node.id() === id);
      if (!shape?.isVisible()) return null;
      const bounds = shape.getClientRect();
      rect = { x: viewport.x + bounds.x * scaleX, y: viewport.y + bounds.y * scaleY, width: bounds.width * scaleX, height: bounds.height * scaleY };
      objectId = shape.id();
      name = shape.name() || shape.getClassName();
    } else {
      // tldraw 的 onMount 由网站决定是否向页面公开 editor。
      const editor = globals.editor;
      if (typeof editor?.getContainer !== 'function' || !editor.getContainer().contains(board)) return null;
      const shape = point ? editor.getShapeAtPoint(editor.screenToPage(point), { hitInside: true, hitLabels: true }) : id ? editor.getShape(id) : undefined;
      if (!shape || editor.getAncestorPageId(shape) !== editor.getCurrentPageId()) return null;
      const bounds = editor.getShapeMaskedPageBounds(shape);
      if (!bounds) return null;
      const start = editor.pageToScreen({ x: bounds.x, y: bounds.y });
      const end = editor.pageToScreen({ x: bounds.x + bounds.w, y: bounds.y + bounds.h });
      rect = { x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y };
      objectId = shape.id;
      name = shape.type;
    }
    // 字段先收敛为原始值再跨世界，避免复制网站返回的 SDK 实例、代理或任意大小的对象。
    if (typeof rect.x !== 'number' || typeof rect.y !== 'number' || typeof rect.width !== 'number' || typeof rect.height !== 'number') return null;
    return {
      engine,
      rect,
      objectId: typeof objectId === 'string' && objectId.length <= 512 ? objectId : undefined,
      name: typeof name === 'string' && name.length <= 200 ? name : undefined,
    };
  } catch {
    // 页面方法抛出的值也不跨世界复制。
    return null;
  }
}

function editorObject(surface: Element, engine: Engine, point: Point | null, id: string | null): CanvasHit | null {
  const selector = engine === 'konva' ? '.konvajs-content' : '.tl-canvas';
  const board = surface.closest(selector);
  if (!board) return null;
  const index = Array.from(document.querySelectorAll(selector)).indexOf(board);
  if (index < 0) return null;
  try {
    const hit: CanvasHit | null = contextBridge.executeInMainWorld({ func: readEditorObject, args: [engine, index, point, id] });
    if (!hit || hit.engine !== engine) return null;
    const rect = hit.rect;
    if (!rect || ![rect.x, rect.y, rect.width, rect.height, rect.x + rect.width, rect.y + rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) return null;
    const viewport = board.getBoundingClientRect();
    if (rect.x >= viewport.right || rect.y >= viewport.bottom || rect.x + rect.width <= viewport.left || rect.y + rect.height <= viewport.top) return null;
    if (id && hit.objectId !== id) return null;
    const value: CanvasHit = { engine, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
    if (typeof hit.objectId === 'string' && hit.objectId && hit.objectId.length <= 512) value.objectId = hit.objectId;
    if (typeof hit.name === 'string') value.name = hit.name.slice(0, 200);
    return value;
  } catch {
    // 网站没有公开匹配的编辑器实例时，交给视觉命中。
    return null;
  }
}

/** 浏览器的网站命中结果已考虑叠放与裁剪。优先使用最近的对象或有语义的图组。 */
function drawingNode(element: Element): Element | null {
  if (element.closest(controls) || element.closest(svgDefinitions)) return null;
  const shape = element.closest(shapeNodes);
  if (shape) return shape;
  if (element instanceof SVGElement) {
    return element.closest('g[aria-label],g[aria-labelledby]') ?? element.closest(svgGeometry);
  }
  return element.closest(labels);
}

/** SVG 几何边界常不含描边。水平线、垂直线也需要有面积的可见选框和截图。 */
function drawingRect(node: Element): Rect {
  const { x, y, width, height } = node.getBoundingClientRect();
  const rect = { x, y, width, height };
  if (!(node instanceof SVGGraphicsElement)) return rect;
  if (node instanceof SVGGElement && (!width || !height)) {
    // 一组共线图元可能各用自己的描边，图组本身的几何高度或宽度为零。
    let left = x,
      right = x + width,
      top = y,
      bottom = y + height;
    for (const child of node.querySelectorAll(svgGeometry)) {
      if (child.closest(svgDefinitions) || !child.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const bounds = drawingRect(child);
      left = Math.min(left, bounds.x);
      right = Math.max(right, bounds.x + bounds.width);
      top = Math.min(top, bounds.y);
      bottom = Math.max(bottom, bounds.y + bounds.height);
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
  }
  const style = getComputedStyle(node);
  let stroke = parseFloat(style.strokeWidth);
  const matrix = node.getScreenCTM();
  if (style.stroke === 'none' || !(stroke > 0) || !matrix) return rect;
  const svg = node.ownerSVGElement;
  if (style.strokeWidth.endsWith('%') && svg) {
    const box = svg.viewBox.baseVal;
    stroke *= Math.hypot(box.width || svg.width.baseVal.value, box.height || svg.height.baseVal.value) / (Math.SQRT2 * 100);
  }
  const fixed = style.vectorEffect === 'non-scaling-stroke';
  const padX = (stroke * (fixed ? 1 : Math.hypot(matrix.a, matrix.c))) / 2;
  const padY = (stroke * (fixed ? 1 : Math.hypot(matrix.b, matrix.d))) / 2;
  return { x: x - padX, y: y - padY, width: width + 2 * padX, height: height + 2 * padY };
}

/** 从实际命中栈选择画布内图形，透过收事件层也能找到独立节点。 */
function domObject(surface: Element, point: Point | null, id: string | null): CanvasHit | null {
  const scope = surface instanceof HTMLCanvasElement ? surface.parentElement : surface;
  if (!scope || scope === document.body || scope === document.documentElement) return null;
  let node: Element | null = null;
  if (point) {
    const root = scope.getRootNode();
    const documentRoot = root instanceof ShadowRoot ? root : scope.ownerDocument;
    for (const element of documentRoot.elementsFromPoint(point.x, point.y)) {
      if (!scope.contains(element) || element === scope || element.contains(surface)) continue;
      if (element instanceof HTMLCanvasElement && !element.closest(shapeNodes)) continue;
      const candidate = drawingNode(element);
      if (!candidate || candidate.matches('[role="application"],[role="presentation"],[role="none"]')) continue;
      if (scope.contains(candidate) && candidate !== scope && !candidate.contains(surface)) {
        if (!candidate.matches(shapeNodes) && !(candidate instanceof SVGGraphicsElement)) {
          const rect = candidate.getBoundingClientRect();
          const board = surface.getBoundingClientRect();
          if (rect.left <= board.left && rect.top <= board.top && rect.right >= board.right && rect.bottom >= board.bottom) continue;
        }
        node = candidate;
        break;
      }
    }
  } else if (id) {
    const separator = id.indexOf('=');
    if (separator < 1 || separator === id.length - 1) return null;
    const attribute = id.slice(0, separator);
    if (!['id', 'data-shape-id', 'data-object-id'].includes(attribute)) return null;
    const matches = scope.querySelectorAll('[' + attribute + '="' + CSS.escape(id.slice(separator + 1)) + '"]');
    if (matches.length === 1) node = matches[0];
  }
  if (!node || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
  const rect = drawingRect(node);
  if (rect.width <= 0 || rect.height <= 0) return null;
  let objectId = id;
  if (!objectId) {
    for (const attribute of ['data-shape-id', 'data-object-id', 'id']) {
      const value = node.getAttribute(attribute);
      if (value && value.length + attribute.length < 512 && scope.querySelectorAll('[' + attribute + '="' + CSS.escape(value) + '"]').length === 1) {
        objectId = attribute + '=' + value;
        break;
      }
    }
  }
  const name = node.getAttribute('aria-label') || node.getAttribute('title') || node.tagName;
  return { engine: 'dom', rect, ...(objectId ? { objectId } : {}), name: name.slice(0, 200) };
}

/** 用当前画布的公开对象模型查询单个对象。 */
export function canvasObjectAt(surface: Element, point: Point): CanvasHit | null {
  const dom = domObject(surface, point, null);
  if (dom) return dom;
  const editor = surface.closest(editorSurfaces);
  return editor ? editorObject(editor, editor.matches('.tl-canvas') ? 'tldraw' : 'konva', point, null) : null;
}

/** 白板平移、缩放或对象移动后，以同一对象身份重新取边界。 */
export function resolveCanvasObject(surface: Element, engine: string, id: string): CanvasHit | null {
  if (!id || id.length > 512) return null;
  if (engine === 'dom') return domObject(surface, null, id);
  if (engine !== 'konva' && engine !== 'tldraw') return null;
  return editorObject(surface, engine, null, id);
}

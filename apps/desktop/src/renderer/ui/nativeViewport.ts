import { useLayoutEffect, type RefObject } from 'react';

/** 单个文档内的原生视口浮层注册表，避免在 document.body 上挂全树 MutationObserver。 */
interface DocumentOverlayRegistry {
  readonly doc: Document;
  readonly overlays: Set<HTMLElement>;
  readonly listeners: Set<() => void>;
  bodyObserver: MutationObserver | null;
  overlayObserver: MutationObserver | null;
  resizeObserver: ResizeObserver | null;
  readonly notify: () => void;
}

const overlayRegistries = new WeakMap<Document, DocumentOverlayRegistry>();

function isModalOrDrawer(element: Element): boolean {
  const primitive = element.getAttribute('data-zeus-primitive');
  return primitive === 'modal' || primitive === 'drawer';
}

function getOverlayRegistry(doc: Document): DocumentOverlayRegistry {
  let registry = overlayRegistries.get(doc);
  if (!registry) {
    const listeners = new Set<() => void>();
    registry = {
      doc,
      overlays: new Set(),
      listeners,
      bodyObserver: null,
      overlayObserver: null,
      resizeObserver: null,
      notify: () => {
        for (const listener of [...listeners]) listener();
      },
    };
    overlayRegistries.set(doc, registry);
  }
  return registry;
}

function attachOverlayObservers(registry: DocumentOverlayRegistry, element: HTMLElement): void {
  registry.overlayObserver?.observe(element, { attributes: true, attributeFilter: ['style', 'hidden', 'inert', 'data-motion-state'] });
  if (!isModalOrDrawer(element)) registry.resizeObserver?.observe(element);
  if (element.hasAttribute('popover')) element.addEventListener('toggle', registry.notify);
}

function startRegistryObservers(registry: DocumentOverlayRegistry): void {
  if (registry.overlayObserver) return;
  const view = registry.doc.defaultView;
  if (typeof MutationObserver === 'function') {
    registry.overlayObserver = new MutationObserver(registry.notify);
    if (registry.doc.body) {
      // 仅观察 body 直接子节点（非全树），兜底未登记的模态或抽屉门户。
      registry.bodyObserver = new MutationObserver((records) => {
        for (let i = 0; i < records.length; i += 1) {
          const record = records[i]!;
          for (const list of [record.addedNodes, record.removedNodes]) {
            for (let j = 0; j < list.length; j += 1) {
              const node = list[j]!;
              if (node.nodeType === 1 && isModalOrDrawer(node as Element)) {
                registry.notify();
                return;
              }
            }
          }
        }
      });
      registry.bodyObserver.observe(registry.doc.body, { childList: true });
    }
  }
  const ResizeObserverCtor = view?.ResizeObserver ?? (typeof ResizeObserver === 'function' ? ResizeObserver : undefined);
  if (ResizeObserverCtor) registry.resizeObserver = new ResizeObserverCtor(registry.notify);
  for (const element of registry.overlays) {
    if (element.isConnected) attachOverlayObservers(registry, element);
  }
}

function stopRegistryObservers(registry: DocumentOverlayRegistry): void {
  registry.bodyObserver?.disconnect();
  registry.bodyObserver = null;
  registry.overlayObserver?.disconnect();
  registry.overlayObserver = null;
  registry.resizeObserver?.disconnect();
  registry.resizeObserver = null;
  for (const element of registry.overlays) {
    if (element.hasAttribute('popover')) element.removeEventListener('toggle', registry.notify);
  }
}

/** 登记可能遮挡原生子视图的浮层表面；仅对已登记节点做单节点属性与尺寸观察。 */
export function registerNativeViewportOverlay(element: HTMLElement): () => void {
  const registry = getOverlayRegistry(element.ownerDocument);
  if (registry.overlays.has(element)) return () => undefined;
  registry.overlays.add(element);
  if (registry.listeners.size > 0) {
    attachOverlayObservers(registry, element);
    registry.notify();
  }
  return () => {
    if (!registry.overlays.delete(element)) return;
    registry.resizeObserver?.unobserve(element);
    if (element.hasAttribute('popover')) element.removeEventListener('toggle', registry.notify);
    if (registry.listeners.size > 0) {
      // MutationObserver 不支持单独取消观察某个节点，卸载时按当前活跃浮层重连以释放引用。
      registry.overlayObserver?.disconnect();
      for (const remaining of registry.overlays) {
        if (remaining.isConnected) {
          registry.overlayObserver?.observe(remaining, { attributes: true, attributeFilter: ['style', 'hidden', 'inert', 'data-motion-state'] });
        }
      }
      registry.notify();
    }
  };
}

/** 在浮层原语与独立弹层挂载期间登记到原生视口遮挡表。 */
export function useNativeViewportOverlay(ref: RefObject<HTMLElement | null>, active = true): void {
  useLayoutEffect(() => {
    if (!active) return;
    const element = ref.current;
    if (!element) return;
    return registerNativeViewportOverlay(element);
  }, [active, ref]);
}

/** 订阅浮层变化及视口自身祖先链的 hidden/inert 状态，避免扫描无关页面 DOM。 */
export function subscribeNativeViewportOverlays(viewport: HTMLElement, onChange: () => void): () => void {
  const registry = getOverlayRegistry(viewport.ownerDocument);
  const firstListener = registry.listeners.size === 0;
  registry.listeners.add(onChange);
  if (firstListener) startRegistryObservers(registry);
  let ancestorObserver: MutationObserver | null = null;
  if (typeof MutationObserver === 'function') {
    ancestorObserver = new MutationObserver(onChange);
    for (let current: HTMLElement | null = viewport; current && current !== viewport.ownerDocument.body; current = current.parentElement) {
      ancestorObserver.observe(current, { attributes: true, attributeFilter: ['hidden', 'inert'] });
    }
  }
  return () => {
    ancestorObserver?.disconnect();
    registry.listeners.delete(onChange);
    if (registry.listeners.size === 0) stopRegistryObservers(registry);
  };
}

/** 前台对话框与实际覆盖正文的浮层会临时接管原生视图区域；无活跃浮层时不触发同步回流。 */
export function nativeViewportOccluded(viewport: HTMLElement): boolean {
  if (viewport.closest('[hidden], [inert]')) return true;
  const doc = viewport.ownerDocument;
  const body = doc.body;
  if (body) {
    for (let child = body.firstElementChild; child; child = child.nextElementSibling) {
      if (isModalOrDrawer(child) && (!child.hasAttribute('inert') || child.getAttribute('data-motion-state') === 'closing') && !child.contains(viewport)) {
        return true;
      }
    }
  }
  const registry = overlayRegistries.get(doc);
  if (!registry || registry.overlays.size === 0) return false;
  let bounds: DOMRect | null = null;
  for (const surface of registry.overlays) {
    if (!surface.isConnected) continue;
    if (isModalOrDrawer(surface)) {
      if ((!surface.hasAttribute('inert') || surface.dataset.motionState === 'closing') && !surface.contains(viewport)) return true;
      continue;
    }
    if (surface.hidden || surface.closest('[hidden]')) continue;
    if (surface.hasAttribute('popover') && !surface.matches(':popover-open')) continue;
    if (surface.closest('[inert]') && surface.dataset.motionState !== 'closing') continue;
    bounds ??= viewport.getBoundingClientRect();
    const rect = surface.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.left < bounds.right && rect.right > bounds.left && rect.top < bounds.bottom && rect.bottom > bounds.top) {
      return true;
    }
  }
  return false;
}

/** 分栏入场位移未落定时延后挂载原生视图，落定后只按终态坐标定位一次。 */
export function waitForNativeViewportSidecarEnter(viewport: HTMLElement, onSettled: () => void): boolean {
  const sidecar = viewport.closest<HTMLElement>('.session-context-sidecar[data-context-open="true"]');
  if (!sidecar) return false;
  const view = viewport.ownerDocument.defaultView;
  const style = view?.getComputedStyle(sidecar);
  if (!view || !style) return false;
  const animations = sidecar.getAnimations().filter((animation) => animation.playState === 'running');
  if (animations.length > 0) {
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(onSettled);
    return true;
  }
  // 首帧 @starting-style 刚解析时过渡可能下一帧才进入动画列表，下一帧复查避免读取偏移坐标。
  if (style.translate !== 'none' && style.translate !== '0px') {
    view.requestAnimationFrame(onSettled);
    return true;
  }
  return false;
}

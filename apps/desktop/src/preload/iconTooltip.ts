import { createHoverIntent } from './hoverIntent.js';

/** 图标提示的共享样式；网页评论在自己的 ShadowRoot 内复用，并沿用应用主题或系统明暗色。 */
export const iconTooltipStyles = `
.zeus-icon-tooltip {
  background: var(--zeus-product-panel, light-dark(#fff, #202124));
  border: 1px solid var(--zeus-product-line, light-dark(#dedee3, #48484e));
  border-radius: 7px; box-shadow: 0 6px 20px rgb(0 0 0 / 16%); box-sizing: border-box;
  color: var(--zeus-product-text, light-dark(#202124, #f1f1f3));
  font: 500 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  width: max-content; max-width: min(300px, calc(100vw - 16px)); max-height: calc(100vh - 16px); padding: 6px 9px;
  position: fixed; inset: auto; margin: 0; white-space: pre-line; z-index: 2147483647;
  pointer-events: auto; overflow: auto; overflow-wrap: anywhere;
}
[data-icon-tooltip]:disabled { pointer-events: auto; }
@media (forced-colors: active) {
  .zeus-icon-tooltip { background: Canvas; border-color: CanvasText; color: CanvasText; }
}`;

/** 在页面或评论 ShadowRoot 内管理明确标记的图标提示，不增加包裹层或逐按钮监听。 */
export function installIconTooltips(root: Document | ShadowRoot): () => void {
  /** 提示只访问触发控件所属的文档。 */
  const document = root.ownerDocument ?? (root as Document);
  /** 当前窗口提供视口尺寸与窗口事件。 */
  const window = document.defaultView!;
  /** 跨窗口门户中的节点必须使用所属窗口的构造器判断。 */
  const { Document, HTMLElement, Node } = window as Window & typeof globalThis;
  /** 样式只注入当前根，避免污染被评论的网页。 */
  const style = document.createElement('style');
  style.textContent = iconTooltipStyles;
  (root instanceof Document ? root.head : root).append(style);
  /** 一个根内只显示一个提示，并关联到实际控件。 */
  const tooltip = document.createElement('span');
  tooltip.id = `zeus-icon-tooltip-${window.crypto.randomUUID()}`;
  tooltip.className = 'zeus-icon-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.setAttribute('popover', 'manual');
  /** 当前触发器包括工具栏的包裹层和直接标记的按钮。 */
  let active: HTMLElement | null = null;
  /** 缓存已绘制内容，避免浮层自身的 DOM 变化反复触发更新。 */
  let contentKey = '';
  /** 无障碍说明挂在实际可聚焦控件上。 */
  let described: HTMLElement | null = null;
  /** 鼠标所属触发器用于判断失焦后是否继续显示。 */
  let hovered: HTMLElement | null = null;
  /** 鼠标跨过图标与气泡的间隙时短暂保留，便于移入气泡阅读。 */
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  /** 普通按钮、文本提示与网页评论统一等待，目标内部移动不重置。 */
  const hoverIntent = createHoverIntent();
  /** 合并同帧多次属性/子节点变更，避免流式渲染期间触发同步强制回流。 */
  let updateFrame: number | undefined;
  function scheduleUpdate(): void {
    if (updateFrame !== undefined) return;
    updateFrame = window.requestAnimationFrame(() => {
      updateFrame = undefined;
      if (active?.isConnected && active.getAttribute('data-icon-tooltip')) update();
      else if (active) hide();
    });
  }
  /** 只在提示显示时监听卸载与目标自身变化，忽略页面无关区域的流式 DOM 更新。 */
  const observer = new MutationObserver((records) => {
    if (!active?.isConnected || !active.getAttribute('data-icon-tooltip')) {
      hide();
      return;
    }
    for (let i = 0; i < records.length; i += 1) {
      const record = records[i]!;
      if (record.type === 'attributes' || active.contains(record.target) || record.target === active.parentElement) {
        scheduleUpdate();
        return;
      }
    }
  });

  /** 只有回到触发器或提示内容时才撤销离开计时。 */
  function cancelClose(): void {
    clearTimeout(leaveTimer);
    leaveTimer = undefined;
  }

  /** 离开后的关闭只安排一次，空白区域内的连续移动不延后收起。 */
  function closeLater(): void {
    if (!active || leaveTimer !== undefined || described?.matches(':focus-visible')) return;
    leaveTimer = setTimeout(hide, 200);
  }

  /** 关闭提示并保留其他功能建立的说明。 */
  function hide(): void {
    hoverIntent.cancel();
    cancelClose();
    if (updateFrame !== undefined) {
      window.cancelAnimationFrame(updateFrame);
      updateFrame = undefined;
    }
    observer.disconnect();
    if (described) {
      /** 其他功能的说明仍然保留。 */
      const remaining = described
        .getAttribute('aria-describedby')
        ?.split(/\s+/u)
        .filter((id) => id !== tooltip.id)
        .join(' ');
      if (remaining) described.setAttribute('aria-describedby', remaining);
      else described.removeAttribute('aria-describedby');
    }
    if (tooltip.matches(':popover-open')) tooltip.hidePopover();
    tooltip.remove();
    active = null;
    described = null;
  }

  /** 实测尺寸后限制窗口边界；优先上方，顶部不足时改到下方。 */
  function update(): void {
    if (!active) return;
    /** 只有显式标记的模型字段才复制共享图标，其他提示仍用纯文本。 */
    const label = active.getAttribute('data-icon-tooltip') ?? '';
    const providerScope = active.getAttribute('data-icon-tooltip-provider') === 'parent' ? active.parentElement : active;
    const badges = active.hasAttribute('data-icon-tooltip-provider') ? Array.from(providerScope?.querySelectorAll('.model-provider-badge') ?? []) : [];
    const nextContent = JSON.stringify([label, ...badges.map((badge) => badge.outerHTML)]);
    if (contentKey !== nextContent) {
      contentKey = nextContent;
      tooltip.toggleAttribute('data-model-provider', badges.length > 0);
      if (badges.length) {
        const text = document.createElement('span');
        text.textContent = label;
        tooltip.replaceChildren(...badges.map((badge) => badge.cloneNode(true)), text);
      } else tooltip.textContent = label;
    }
    /** 提示与图标之间留出八像素。 */
    const margin = 8;
    /** 当前触发器在视口中的位置。 */
    const triggerRect = active.getBoundingClientRect();
    /** 文案换行后的实际尺寸。 */
    const tooltipRect = tooltip.getBoundingClientRect();
    /** 优先采用上方位置。 */
    const above = triggerRect.top - tooltipRect.height - margin;
    tooltip.style.left = `${Math.max(margin, Math.min(triggerRect.left + (triggerRect.width - tooltipRect.width) / 2, window.innerWidth - tooltipRect.width - margin))}px`;
    tooltip.style.top = `${Math.max(margin, Math.min(above >= margin ? above : triggerRect.bottom + margin, window.innerHeight - tooltipRect.height - margin))}px`;
  }

  /** 提示跟随当前模态或菜单，并使用顶层浮层避免裁切。 */
  function show(trigger: HTMLElement, focused?: HTMLElement): void {
    if (!trigger.getAttribute('data-icon-tooltip')) return;
    if (labelFullyVisible(trigger)) {
      hide();
      return;
    }
    cancelClose();
    /** 文本可能位于按钮内部；键盘入口始终关联实际获得焦点的控件。 */
    const control = focused ?? trigger.closest<HTMLElement>('button, input, select, [tabindex]') ?? trigger.querySelector<HTMLElement>('button, input, select, [tabindex]');
    if (active === trigger && described === control) {
      update();
      return;
    }
    hide();
    active = trigger;
    described = control;
    /** 原有说明和当前提示共同关联控件。 */
    const description = described?.getAttribute('aria-describedby');
    described?.setAttribute('aria-describedby', [description, tooltip.id].filter(Boolean).join(' '));
    /** 保持在当前焦点隔离范围内，避免模态打开时说明变成 inert。 */
    const host = trigger.closest(':popover-open, .macos-ai-app') ?? (root instanceof Document ? root.body : root);
    host.append(tooltip);
    tooltip.showPopover();
    update();
    observer.observe(root, { childList: true, subtree: true });
    observer.observe(trigger, { attributes: true, subtree: trigger.hasAttribute('data-icon-tooltip-provider'), attributeFilter: ['data-icon-tooltip', 'data-icon-tooltip-provider', 'data-brand', 'data-initial', 'src'] });
  }

  /** 已完整展示的同文提示没有补充信息；图标说明和被裁切的文字继续保留。 */
  function labelFullyVisible(trigger: HTMLElement): boolean {
    /** 忽略布局换行与空白，不改变提示的实际文字。 */
    const label = trigger.getAttribute('data-icon-tooltip')?.replace(/\s+/gu, ' ').trim();
    if (!label) return false;
    /** 同时检查完整标签与文字节点，兼容高亮片段、状态图标和计数。 */
    const walker = document.createTreeWalker(trigger, window.NodeFilter.SHOW_ELEMENT | window.NodeFilter.SHOW_TEXT);
    for (let node: Node | null = trigger; node; node = walker.nextNode()) {
      if (node.textContent?.replace(/\s+/gu, ' ').trim() !== label) continue;
      // 以实际文字容器判断裁切，不能把图标旁的读屏专用标签当成可见标题。
      if (node instanceof HTMLElement && [...node.children].some((child) => child.textContent?.replace(/\s+/gu, ' ').trim() === label)) continue;
      /** Range 保留被 ellipsis 裁掉的文字宽度，用于判断全文是否可见。 */
      const range = document.createRange();
      range.selectNodeContents(node);
      const bounds = range.getBoundingClientRect();
      if (!bounds.width || !bounds.height) continue;
      let visible = true;
      for (let parent = node instanceof HTMLElement ? node : node.parentElement; parent; parent = parent.parentElement) {
        const style = window.getComputedStyle(parent);
        const rect = parent.getBoundingClientRect();
        if (
          style.visibility !== 'visible' ||
          (style.overflowX !== 'visible' && (bounds.left < rect.left - 1 || bounds.right > rect.right + 1)) ||
          (style.overflowY !== 'visible' && (bounds.top < rect.top - 1 || bounds.bottom > rect.bottom + 1))
        ) {
          visible = false;
          break;
        }
      }
      if (visible) return true;
    }
    return false;
  }

  /** 事件路径支持 SVG 和 ShadowRoot 内动态生成的控件。 */
  function triggerFor(event: Event): HTMLElement | null {
    for (const node of event.composedPath()) {
      if (node instanceof HTMLElement && node.hasAttribute('data-icon-tooltip')) return node;
    }
    return null;
  }

  /** 移动时按真实目标维护等待；同目标不重计时，取消后须有新的鼠标移动才能再等待。 */
  function enter(event: Event): void {
    if ((event as PointerEvent).pointerType === 'touch' || (event as PointerEvent).buttons > 0) return;
    if (event.composedPath().includes(tooltip)) {
      cancelClose();
      hoverIntent.cancel();
      hovered = active;
      return;
    }
    /** 子节点之间的移动仍属于同一个真实触发器。 */
    const next = triggerFor(event);
    if (!next) {
      hoverIntent.cancel();
      hovered = null;
      closeLater();
      return;
    }
    cancelClose();
    // 同目标的子节点或布局变化不重启已取消的等待；恢复等待由真实移动负责。
    if (next === hovered && event.type === 'pointerover') return;
    if (next !== hovered) hoverIntent.cancel();
    if (active && active !== next) hide();
    hovered = next;
    if (active === next) {
      // 气泡已显示时，连续移动不重复测量布局；重入时再校准位置。
      if (event.type === 'pointerover') update();
    } else hoverIntent.schedule(next, () => show(next));
  }

  /** 鼠标离开控件和气泡后关闭，键盘焦点仍在时保留。 */
  function leave(event: Event): void {
    /** 下一步目标可以是图标内部节点或提示文字。 */
    const next = (event as PointerEvent).relatedTarget;
    if (next instanceof Node && (hovered?.contains(next) || active?.contains(next) || tooltip.contains(next))) return;
    hoverIntent.cancel();
    hovered = null;
    closeLater();
  }

  /** 键盘聚焦显示，鼠标点击产生的焦点不会重新打开提示。 */
  function focus(event: Event): void {
    hoverIntent.cancel();
    /** 聚焦节点可能是图标内部的选择框。 */
    const trigger = triggerFor(event);
    if (trigger && event.target instanceof HTMLElement && event.target.matches(':focus-visible')) show(trigger, event.target);
  }

  /** 焦点离开后，仅在鼠标仍悬停时保留提示。 */
  function blur(): void {
    if (hovered !== active) hide();
  }

  /** Tab 自动滚入视口后重新定位；鼠标滚动或控件已离开视口时关闭。 */
  function scroll(event: Event): void {
    // 尚未显示时由共用控制器判断滚动范围，避免相邻区域滚动取消等待。
    if (!active) return;
    // 原生长标题迁移后允许在气泡内滚动阅读，不关闭正在阅读的提示。
    if (event.composedPath().includes(tooltip)) return;
    hoverIntent.cancel();
    if (active && described?.matches(':focus-visible')) {
      /** 聚焦控件仍可见时保留说明，避免自动滚动立即吞掉键盘提示。 */
      const rect = active.getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth) {
        update();
        return;
      }
    }
    hide();
  }

  /** Escape 只关闭已显示的提示，避免同次按键继续关闭模态或操作会话。 */
  function keydown(event: Event): void {
    if ((event as KeyboardEvent).key !== 'Escape') return;
    hoverIntent.cancel();
    if (!active) return;
    event.preventDefault();
    event.stopPropagation();
    hide();
  }

  root.addEventListener('pointerover', enter, true);
  root.addEventListener('pointermove', enter, true);
  root.addEventListener('pointerout', leave, true);
  root.addEventListener('pointercancel', hide, true);
  root.addEventListener('focusin', focus, true);
  root.addEventListener('focusout', blur, true);
  root.addEventListener('keydown', keydown, true);
  root.addEventListener('pointerdown', hide, true);
  root.addEventListener('click', hide, true);
  root.addEventListener('scroll', scroll, true);
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
  /** 页面退出时释放提示和全部监听。 */
  return () => {
    hide();
    style.remove();
    root.removeEventListener('pointerover', enter, true);
    root.removeEventListener('pointermove', enter, true);
    root.removeEventListener('pointerout', leave, true);
    root.removeEventListener('pointercancel', hide, true);
    root.removeEventListener('focusin', focus, true);
    root.removeEventListener('focusout', blur, true);
    root.removeEventListener('keydown', keydown, true);
    root.removeEventListener('pointerdown', hide, true);
    root.removeEventListener('click', hide, true);
    root.removeEventListener('scroll', scroll, true);
    window.removeEventListener('resize', hide);
    window.removeEventListener('blur', hide);
  };
}

import { useLayoutEffect, useRef } from 'react';

/** 连接带只需要当前可见区块的边界和语义颜色。 */
interface VisibleDiffBlock {
  /** 新增、删除或修改使用共享色板。 */
  tone: string;
  /** 实际绘制范围包含对齐补白。 */
  top: number;
  bottom: number;
}

/** 只读双栏各自滚动，可编辑双栏使用 MergeView 的共享滚动容器。 */
interface DiffConnectorLayerProps {
  /** 左侧 CodeMirror 滚动节点。 */
  leftScroller?: HTMLElement;
  /** 右侧 CodeMirror 滚动节点。 */
  rightScroller?: HTMLElement;
}

/** 只读取已挂载代码行，不为整份长文件创建连接节点。 */
function visibleBlocks(editor: HTMLElement, origin: number): Map<string, VisibleDiffBlock> {
  /** 同一连续改动在可见行之间合并。 */
  const blocks = new Map<string, VisibleDiffBlock>();
  editor.querySelectorAll<HTMLElement>('[data-diff-block]:not(.cm-mergeSpacer), .code-diff-alignment').forEach((element) => {
    /** 空身份属于上下文行，不产生连接带。 */
    const id = element.dataset.diffBlock ?? (element.classList.contains('code-diff-alignment') ? (element.previousElementSibling as HTMLElement | null)?.dataset.diffBlock : undefined);
    if (!id) return;
    /** 补白与真实行使用相同区块分类。 */
    const tone = element.dataset.diffTone ?? ['addition', 'deletion', 'replacement'].find((value) => element.classList.contains(`is-${value}`));
    if (!tone) return;
    /** 编辑器虚拟滚动只提供可见行的实际像素。 */
    const rect = element.getBoundingClientRect();
    if (!rect.height) return;
    /** 同一区块的首末可见边界。 */
    const previous = blocks.get(id);
    blocks.set(id, { tone, top: Math.min(previous?.top ?? Infinity, rect.top - origin), bottom: Math.max(previous?.bottom ?? -Infinity, rect.bottom - origin) });
  });
  return blocks;
}

/** 两种 Diff 共用中缝与空侧补位色带，连接层不接收输入事件。 */
export function DiffConnectorLayer({ leftScroller, rightScroller }: DiffConnectorLayerProps) {
  /** SVG 由 React 挂载，内部路径由本组件按实际布局更新。 */
  const svgRef = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    /** SVG 相对父容器定位，可编辑双栏的父容器随正文滚动。 */
    const svg = svgRef.current;
    const root = svg?.parentElement;
    const owner = root?.ownerDocument.defaultView;
    if (!svg || !root || !owner) return;
    /** MergeView 的外层限制 SVG 切片的绘制高度。 */
    const scrollPort = root.classList.contains('cm-mergeViewEditors') ? root.parentElement : null;
    /** 编辑和重排合并到同一帧测量。 */
    let frame = 0;
    /** 相同路径不重复写入 DOM。 */
    let previous = '';
    /** 按已挂载的区块和当前布局更新连接层。 */
    const paint = () => {
      frame = 0;
      /** 单栏视图不会挂载此连接层。 */
      const editors = [...root.querySelectorAll<HTMLElement>('.cm-editor')];
      if (editors.length !== 2) {
        previous = '';
        svg.style.height = '';
        svg.replaceChildren();
        return;
      }
      /** 可编辑双栏使用内容坐标，只读双栏使用视口坐标。 */
      const bounds = root.getBoundingClientRect();
      const left = editors[0]!;
      const right = editors[1]!;
      const leftBounds = left.getBoundingClientRect();
      const rightBounds = right.getBoundingClientRect();
      const x1 = leftBounds.right - bounds.left;
      const x2 = rightBounds.left - bounds.left;
      /** 对应区块依靠来源身份配对，不能依赖可见 DOM 顺序。 */
      const before = visibleBlocks(left, bounds.top);
      const after = visibleBlocks(right, bounds.top);
      /** 视口上下各留一屏，让已绘制的路径能随正文继续滚动。 */
      const viewportTop = scrollPort ? scrollPort.getBoundingClientRect().top + scrollPort.clientTop - bounds.top : 0;
      const viewportHeight = scrollPort?.clientHeight ?? bounds.height;
      const margin = scrollPort ? viewportHeight : 0;
      const minY = Math.max(0, viewportTop - margin);
      const maxY = Math.min(bounds.height, viewportTop + viewportHeight + margin);
      /** 合并已绘制路径的可见范围，SVG 不占整份文档的高度。 */
      const paths: Array<{ className: string; d: string }> = [];
      let paintedTop = maxY;
      let paintedBottom = minY;
      /** 路径可以跨出切片，SVG 只显示与切片重合的部分。 */
      const addPath = (className: string, d: string, top: number, bottom: number) => {
        const clippedTop = Math.max(top, minY);
        const clippedBottom = Math.min(bottom, maxY);
        if (clippedBottom <= clippedTop) return;
        paintedTop = Math.min(paintedTop, clippedTop);
        paintedBottom = Math.max(paintedBottom, clippedBottom);
        paths.push({ className, d });
      };
      /** 可编辑双栏的补位与空行号一起着色。 */
      for (const [editor, editorBounds, own, opposite] of [
        [left, leftBounds, before, after],
        [right, rightBounds, after, before],
      ] as const) {
        const edge = editorBounds.left - bounds.left;
        /** 只读补位和行号由 CodeMirror 的背景着色。 */
        editor.querySelectorAll<HTMLElement>('.cm-mergeSpacer[data-diff-block]').forEach((element) => {
          const { diffBlock: id, diffTone: tone } = element.dataset;
          const other = id ? opposite.get(id) : undefined;
          if (!id || !tone || tone === 'replacement' || other?.tone !== tone) return;
          const rect = element.getBoundingClientRect();
          /** 补位只给与对侧变更重合的部分着色。 */
          const top = Math.max(rect.top - bounds.top, other.top);
          const bottom = Math.min(rect.bottom - bounds.top, other.bottom);
          if (bottom <= top) return;
          const end = Math.min(rect.right, editorBounds.right) - bounds.left;
          const previous = own.get(id);
          own.set(id, { tone, top: Math.min(previous?.top ?? top, top), bottom: Math.max(previous?.bottom ?? bottom, bottom) });
          addPath(`is-${tone}`, `M${edge} ${top} H${end} V${bottom} H${edge} Z`, top, bottom);
        });
        /** 行号区固定在栏边，横向滚动后的折叠控件左缘不能代表行号区右缘。 */
        const gutterBounds = editor.querySelector('.cm-gutters')?.getBoundingClientRect();
        const gutterEnd = Math.min(gutterBounds?.right ?? editorBounds.left, editorBounds.right) - bounds.left;
        if (gutterEnd > edge) {
          editor.querySelectorAll<HTMLElement>('.code-diff-fold, .cm-collapsedLines').forEach((element) => {
            const y = element.getBoundingClientRect().top - bounds.top + 4;
            addPath('is-fold', foldWave(edge, gutterEnd, y), y - 4, y + 4);
          });
        }
      }
      if (x2 > x1) {
        for (const [id, a] of before) {
          const b = after.get(id);
          if (!b) continue;
          addPath(`is-${a.tone}`, `M${x1} ${a.top} L${x2} ${b.top} L${x2} ${b.bottom} L${x1} ${a.bottom} Z`, Math.min(a.top, b.top), Math.max(a.bottom, b.bottom));
        }
        /** 折叠边界在中缝继续绘制，左右按当前可见高度对应。 */
        const rightFolds = [...right.querySelectorAll<HTMLElement>('.code-diff-fold, .cm-collapsedLines')].map((element) => element.getBoundingClientRect().top - bounds.top + 4);
        left.querySelectorAll<HTMLElement>('.code-diff-fold, .cm-collapsedLines').forEach((element) => {
          const y = element.getBoundingClientRect().top - bounds.top + 4;
          if (!rightFolds.some((other) => Math.abs(other - y) < 2)) return;
          addPath('is-fold', foldWave(x1, x2, y), y - 4, y + 4);
        });
      }
      /** 内容切片的起点既是 CSS 顶端也是 viewBox 原点，路径无需随滚动换算。 */
      const top = scrollPort && paths.length ? paintedTop : 0;
      const height = scrollPort ? (paths.length ? paintedBottom - paintedTop : 0) : bounds.height;
      const signature = JSON.stringify([bounds.width, top, height, paths]);
      if (signature === previous) return;
      previous = signature;
      if (scrollPort) {
        svg.style.top = `${top}px`;
        svg.style.height = `${height}px`;
      }
      svg.setAttribute('viewBox', `0 ${top} ${bounds.width} ${height}`);
      svg.replaceChildren(
        ...paths.map(({ className, d }) => {
          const path = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
          path.setAttribute('class', className);
          path.setAttribute('d', d);
          return path;
        }),
      );
    };
    /** 所属窗口负责调度，独立交付窗口不依赖主窗口刷新时钟。 */
    const schedule = () => {
      if (!frame) frame = owner.requestAnimationFrame(paint);
    };
    /** 监听真实代码布局，忽略连接层自身更新以避免循环。 */
    const mutations = new MutationObserver((records) => {
      if (records.some((record) => !svg.contains(record.target))) schedule();
    });
    mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'data-diff-block', 'data-diff-tone'] });
    /** 容器和栏宽变化都要重新计算边界。 */
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    /** 直接监听只读滚动节点，在 CodeMirror 同步另一栏后校准中缝。 */
    const onScroll = scrollPort
      ? schedule
      : () => {
          if (frame) owner.cancelAnimationFrame(frame);
          paint();
        };
    /** 共享滚动节点限制纵向切片，栏内节点提供横向位置与栏宽。 */
    const scrollers = scrollPort ? [scrollPort, ...root.querySelectorAll<HTMLElement>('.cm-scroller')] : [leftScroller, rightScroller];
    for (const scroller of scrollers) {
      if (!scroller) continue;
      resize.observe(scroller);
      scroller.addEventListener('scroll', onScroll, { passive: true });
    }
    paint();
    return () => {
      mutations.disconnect();
      resize.disconnect();
      for (const scroller of scrollers) scroller?.removeEventListener('scroll', onScroll);
      if (frame) owner.cancelAnimationFrame(frame);
    };
  }, [leftScroller, rightScroller]);
  return <svg ref={svgRef} className="code-diff-connectors" aria-hidden="true" />;
}

/** 波浪周期与共享 CSS 一致，末段在行号区或中缝边缘收束。 */
function foldWave(start: number, end: number, y: number): string {
  /** 路径只跨越当前空白宽度，不延伸到代码正文。 */
  let d = `M${start} ${y}`;
  for (let x = start; x < end; x += 8) d += ` Q${Math.min(x + 4, end)} ${y + (Math.floor((x - start) / 8) % 2 ? 5 : -5)} ${Math.min(x + 8, end)} ${y}`;
  return d;
}

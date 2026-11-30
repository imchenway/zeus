import { useLayoutEffect, useRef, type ReactNode } from 'react';

/** 内容更新保留原有语义与组件身份，只在调用方标记的真实变化间平滑调整整体高度。 */
export function AnimatedSize({ changeKey, children }: { changeKey: unknown; children: ReactNode }) {
  /** 动画只作用于这一组内容，不接管内部流式正文。 */
  const ref = useRef<HTMLDivElement>(null);
  /** 记录上一帧的真实高度，快速反向操作从当前可见位置继续。 */
  const previousHeight = useRef<number | null>(null);
  /** 当前高度动画可以被后续点击立即接管。 */
  const animationRef = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    /** 内容自然增长只更新测量，不触发额外入场。 */
    const observer = new ResizeObserver(([entry]) => {
      previousHeight.current = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
    });
    observer.observe(element, { box: 'border-box' });
    return () => {
      observer.disconnect();
      animationRef.current?.cancel();
      animationRef.current = null;
      previousHeight.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const from = previousHeight.current;
    // 首次显示和从缓存恢复时直接使用自然高度，由浏览器在排版后提供起点。
    if (from === null) return;
    animationRef.current?.cancel();
    animationRef.current = null;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const to = element.getBoundingClientRect().height;
    previousHeight.current = to;
    if (Math.abs(from - to) < 1) return;
    /** 时长和缓动来自同一品牌动效配置。 */
    const style = getComputedStyle(element);
    const duration = Number.parseFloat(style.getPropertyValue('--zeus-motion-duration-layer-enter')) || 220;
    const easing = style.getPropertyValue('--zeus-motion-ease-out').trim() || 'ease-out';
    const animation = element.animate(
      [
        { height: `${from}px`, overflow: 'clip' },
        { height: `${to}px`, overflow: 'clip' },
      ],
      { duration, easing },
    );
    animationRef.current = animation;
    void animation.finished
      .then(() => {
        if (animationRef.current === animation) animationRef.current = null;
      })
      .catch(() => {
        /* 连续点击接管旧动画属于正常路径。 */
      });
  }, [changeKey]);
  return (
    <div ref={ref} data-zeus-primitive="animated-size" style={{ display: 'flow-root' }}>
      {children}
    </div>
  );
}

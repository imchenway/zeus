import { useLayoutEffect, useRef, useState } from 'react';

/** 连续高度过渡在展开和收起时使用的时序。 */
export type HeightMotionTiming = Readonly<{
  /** 展开时长，单位为毫秒。 */
  enterMs: number;
  /** 收起时长，单位为毫秒。 */
  exitMs: number;
  /** 两个方向共用的 CSS 缓动曲线。 */
  easing: string;
}>;

/** 等待元素自身的退出过渡后卸载；重新打开会接管过渡，减少动态效果时立即卸载。 */
export function useMotionPresence<T extends HTMLElement>(open: boolean, animateHeight = false, heightMotionTiming?: HeightMotionTiming) {
  /** 当前动画所属的真实元素，避免等待子内容或循环装饰。 */
  const ref = useRef<T>(null);
  /** 独立测量自然内容，外层高度动画不会反过来触发自身测量。 */
  const contentRef = useRef<HTMLDivElement>(null);
  /** 退出期间保留内容，业务开关仍然立即生效。 */
  const [retained, setRetained] = useState(open);
  /** 高度过渡可被连续开合从当前位置接管。 */
  const revealAnimation = useRef<Animation | null>(null);
  useLayoutEffect(
    () => () => {
      revealAnimation.current?.cancel();
      revealAnimation.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    if (animateHeight) {
      /** 外层始终保留上次高度，异步内容到达后从当前可见高度接续。 */
      const element = ref.current;
      /** 自然内容保持独立排版，同时覆盖 Markdown、图片和嵌套展开。 */
      const content = contentRef.current;
      if (!element || !content) return;
      /** 首次挂载和虚拟列表恢复不重复播放入场。 */
      let targetHeight = Number.parseFloat(element.style.blockSize);
      if (open) setRetained(true);
      /** 内容增减只改变高度，不反复淡入已经显示的正文。 */
      const resize = (to: number): void => {
        if (to === targetHeight) {
          if (!open && !revealAnimation.current) setRetained(false);
          return;
        }
        /** 无旧高度表示首次挂载，虚拟列表恢复不重复播放入场。 */
        const initial = !Number.isFinite(targetHeight);
        /** 只有正在播放的动画需要读取当前位置与透明度，其余情况复用上次真实高度。 */
        const activeAnimation = revealAnimation.current;
        const from = initial ? to : activeAnimation ? element.getBoundingClientRect().height : targetHeight;
        const fromOpacity = from < 1 ? 0 : activeAnimation ? Number.parseFloat(getComputedStyle(element).opacity) || 1 : 1;
        const toOpacity = to < 1 ? 0 : 1;
        targetHeight = to;
        activeAnimation?.cancel();
        revealAnimation.current = null;
        element.style.blockSize = `${to}px`;
        const delta = Math.abs(from - to);
        if (initial || delta < 1 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
          element.style.contain = '';
          if (!open) setRetained(false);
          return;
        }
        /** 只有实际播放过渡时才读取共享样式中的时长和缓动。 */
        const style = getComputedStyle(element);
        const baseDuration =
          (open ? heightMotionTiming?.enterMs : heightMotionTiming?.exitMs) ?? (Number.parseFloat(style.getPropertyValue(open ? '--zeus-motion-duration-layer-enter' : '--zeus-motion-duration-layer-exit')) || (open ? 160 : 120));
        /** 大幅展开或收起按位移适度放缓并封顶 320ms，小幅增量保持原节奏。 */
        const duration = delta > 320 ? Math.min(320, Math.round(baseDuration + (delta - 320) * 0.08)) : baseDuration;
        const easing = heightMotionTiming?.easing ?? (style.getPropertyValue('--zeus-motion-ease-out').trim() || 'ease-out');
        /** 过渡期间隔离布局与绘制范围，避免长过程列表开合触发外层连锁重绘。 */
        element.style.contain = 'layout paint';
        /** 开合与异步补载共用同一条可中断的高度过渡。 */
        const animation = element.animate(
          [
            { blockSize: `${from}px`, opacity: fromOpacity, overflow: 'clip' },
            { blockSize: `${to}px`, opacity: toOpacity, overflow: 'clip' },
          ],
          { duration, easing },
        );
        revealAnimation.current = animation;
        void animation.finished
          .then(() => {
            if (revealAnimation.current !== animation) return;
            revealAnimation.current = null;
            element.style.contain = '';
            if (!open) setRetained(false);
          })
          .catch(() => {
            /* 连续开合或卸载取消旧动画属于正常路径。 */
          });
      };
      if (!open) {
        resize(0);
        return;
      }
      /** 展开区首帧使用 CSS 自然高度，排版后复用浏览器提供的尺寸。 */
      const observer = new ResizeObserver(([entry]) => resize(entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height));
      observer.observe(content, { box: 'border-box' });
      return () => {
        observer.disconnect();
      };
    }
    if (open) {
      setRetained(true);
      return;
    }
    /** 读取本次样式变更生成的过渡，不另写一份时长。 */
    const animations = ref.current?.getAnimations() ?? [];
    if (animations.length === 0) {
      setRetained(false);
      return;
    }
    /** 快速重开或离开页面后，旧动画回执不能卸载新内容。 */
    let cancelled = false;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (!cancelled) setRetained(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, animateHeight, heightMotionTiming]);
  return { ref, contentRef, present: open || retained };
}

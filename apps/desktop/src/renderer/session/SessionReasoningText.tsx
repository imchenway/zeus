import { memo, useContext, useEffect, useRef, useState } from 'react';
import { ConversationVisibilityContext } from './ConversationWorkspaceCache.js';

/** 视窗高度默认柔和上限：屏幕 35vh，下限 200px，日常短思考零截断。 */
const defaultHorizonViewportRatio = 0.35;
const minimumHorizonMaxHeightPx = 200;
/** 顶部柔焦遮罩在溢出 0..28px 之间连续线性融出，避免突变硬切。 */
const topMaskFadeRangePx = 28;
/** 单字墨迹微湿入场时长，单位毫秒。 */
const inkSettleDurationMs = 350;
/** 水平光丝恒定像素基础速率（px/s），保证窄窗、标准与超宽手感一致。 */
const filamentBaseSpeedPx = 210;
const filamentMaxBoostPx = 420;

interface SpringState {
  value: number;
  velocity: number;
}

interface PendingUnitEntry {
  node: HTMLSpanElement | Text;
  text: string;
  doneAt: number;
  isText: boolean;
}

interface ParagraphRecord {
  el: HTMLParagraphElement;
  settled: Text;
  queue: PendingUnitEntry[];
}

/** 解析临界阻尼弹簧：跨 60/120/144Hz 与掉帧保持完全一致的收敛曲线，无过冲。 */
function stepCriticalSpring(state: SpringState, target: number, dt: number, omega: number): boolean {
  const displacement = state.value - target;
  const decay = Math.exp(-omega * dt);
  const slope = state.velocity + omega * displacement;
  state.value = target + (displacement + slope * dt) * decay;
  state.velocity = (state.velocity - omega * slope * dt) * decay;
  if (Math.abs(state.value - target) < 0.08 && Math.abs(state.velocity) < 0.35) {
    state.value = target;
    state.velocity = 0;
    return true;
  }
  return false;
}

/** 英文词/路径按词，中日韩按字，空白与换行独立保留，确保合并纯文本时 0px 折行抖动。 */
function tokenizeReasoningUnits(chunk: string): string[] {
  return chunk.match(/[A-Za-z0-9_./:-]+|[ \t]+|\n|./gu) ?? [];
}

/** 读取当前主题的落笔微湿色与平静灰阶色，保证 WAAPI 浅/深色切换准确插值。 */
function readInkPalette(element: HTMLElement): { fresh: string; settled: string } {
  const styles = window.getComputedStyle(element);
  return {
    fresh: styles.getPropertyValue('--session-reasoning-ink-fresh').trim() || styles.color || 'currentColor',
    settled: styles.getPropertyValue('--session-reasoning-ink-settled').trim() || styles.color || 'currentColor',
  };
}

function prefersReducedMotionNow(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && (window.matchMedia('(prefers-reduced-motion: reduce)').matches || window.matchMedia('(forced-colors: active)').matches);
}

function resolveDefaultHorizonMaxHeight(): number {
  if (typeof window === 'undefined') return 260;
  return Math.max(minimumHorizonMaxHeightPx, Math.round(window.innerHeight * defaultHorizonViewportRatio));
}

/**
 * 轻量思考流式渲染引擎（零 Streamdown 依赖）：
 * - 实时增量通过 120Hz 自适应稳速器按帧释出，WAAPI 墨迹微湿入场后同帧合回纯文本 TextNode（O(1) DOM）；
 * - `horizon` 模式驱动 35vh 柔和上限弹簧生长、平滑上推与像素级连续顶部羽化，并向底部水平光丝回报实时流速；
 * - 快照、回看、离屏、隐藏会话与减弱动效自动直出静态文本，零重播零空转。
 */
export const SessionReasoningText = memo(function SessionReasoningText(props: {
  text: string;
  streaming: boolean;
  className: string;
  hidden?: boolean;
  /** `horizon` 用于底部水平光丝上方的有界柔焦浮升；`inline` 用于展开过程与历史回看。 */
  mode?: 'inline' | 'horizon';
  /** `horizon` 模式下的高度上限（像素）；传 `null` 表示展开态取消上限，默认 `35vh`。 */
  maxHeightPx?: number | null;
  /** 断线保画或等待审批期间暂停动画推进与吐字。 */
  paused?: boolean;
  /** 将瞬时吐字速率写入共享 ref，驱动水平光丝滑块动态伸缩而不触发 React 重绘。 */
  velocityRef?: { current: number };
}) {
  const retainedVisible = useContext(ConversationVisibilityContext);
  const mode = props.mode ?? 'inline';
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef(props.text);
  const streamingRef = useRef(props.streaming);
  const pausedRef = useRef(Boolean(props.paused));
  const maxHeightPropRef = useRef<number | null | undefined>(props.maxHeightPx);
  const retainedVisibleRef = useRef(retainedVisible);
  const velocityOutRef = useRef(props.velocityRef);

  textRef.current = props.text;
  streamingRef.current = props.streaming;
  pausedRef.current = Boolean(props.paused);
  maxHeightPropRef.current = props.maxHeightPx;
  retainedVisibleRef.current = retainedVisible;
  velocityOutRef.current = props.velocityRef;

  const engineRef = useRef<{
    committed: string;
    pending: string[];
    credit: number;
    paras: ParagraphRecord[];
    activeSpans: number;
    hSpring: SpringState;
    ySpring: SpringState;
    fSpring: SpringState;
    rafId: number | null;
    lastTs: number;
    offscreen: boolean;
    reduced: boolean;
    initialized: boolean;
    syncText: (nextText: string, streaming: boolean) => void;
    nudge: () => void;
    reconcileEnvironment: () => void;
    dispose: () => void;
  } | null>(null);

  useEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return;

    const state = {
      committed: '',
      pending: [] as string[],
      credit: 0,
      paras: [] as ParagraphRecord[],
      activeSpans: 0,
      hSpring: { value: 0, velocity: 0 },
      ySpring: { value: 0, velocity: 0 },
      fSpring: { value: 0, velocity: 0 },
      rafId: null as number | null,
      lastTs: 0,
      offscreen: false,
      reduced: prefersReducedMotionNow(),
      initialized: false,
    };

    const resolveCap = (): number => {
      if (mode !== 'horizon') return Number.POSITIVE_INFINITY;
      if (maxHeightPropRef.current === null) return Number.POSITIVE_INFINITY;
      if (typeof maxHeightPropRef.current === 'number') return maxHeightPropRef.current;
      return resolveDefaultHorizonMaxHeight();
    };

    const applyTopMask = (ratio: number): void => {
      if (mode !== 'horizon') return;
      const clamped = Math.max(0, Math.min(1, ratio));
      if (clamped < 0.005) {
        viewport.style.webkitMaskImage = 'none';
        viewport.style.maskImage = 'none';
        return;
      }
      const edge = (1 - clamped).toFixed(3);
      const mid = (1 - clamped * 0.56).toFixed(3);
      const gradient = `linear-gradient(to bottom, rgba(0, 0, 0, ${edge}) 0%, rgba(0, 0, 0, ${mid}) ${(clamped * 14).toFixed(1)}%, #000 ${(clamped * 32).toFixed(1)}%, #000 100%)`;
      viewport.style.webkitMaskImage = gradient;
      viewport.style.maskImage = gradient;
    };

    const clearDom = (): void => {
      for (const para of state.paras) para.el.remove();
      state.paras = [];
      state.pending = [];
      state.credit = 0;
      state.activeSpans = 0;
    };

    const createParagraph = (initialText = ''): ParagraphRecord => {
      const el = document.createElement('p');
      el.className = 'session-reasoning-para';
      const settled = document.createTextNode(initialText);
      el.appendChild(settled);
      track.appendChild(el);
      const record: ParagraphRecord = { el, settled, queue: [] };
      state.paras.push(record);
      return record;
    };

    const renderStatic = (fullText: string): void => {
      clearDom();
      state.committed = fullText;
      if (fullText) {
        const lines = fullText.split('\n');
        for (const line of lines) createParagraph(line);
      }
      if (mode === 'horizon') {
        const cap = resolveCap();
        const contentHeight = track.scrollHeight;
        const targetH = Math.min(cap, contentHeight);
        const overflow = Number.isFinite(cap) ? Math.max(0, contentHeight - cap) : 0;
        const targetFade = Number.isFinite(cap) ? Math.min(1, overflow / topMaskFadeRangePx) : 0;
        state.hSpring.value = targetH;
        state.hSpring.velocity = 0;
        state.ySpring.value = overflow;
        state.ySpring.velocity = 0;
        state.fSpring.value = targetFade;
        state.fSpring.velocity = 0;
        viewport.style.height = fullText ? `${targetH}px` : '0px';
        track.style.transform = `translate3d(0, ${-overflow}px, 0)`;
        applyTopMask(targetFade);
      }
      if (velocityOutRef.current) velocityOutRef.current.current = 0;
    };

    const isAwake = (): boolean => retainedVisibleRef.current && !state.offscreen && (typeof document === 'undefined' || !document.hidden);

    const emitUnit = (unit: string, now: number, palette: { fresh: string; settled: string }): void => {
      if (unit === '\n') {
        createParagraph('');
        return;
      }
      const para = state.paras.length > 0 ? state.paras[state.paras.length - 1]! : createParagraph('');
      if (state.reduced || !isAwake() || /^[ \t]+$/u.test(unit)) {
        if (para.queue.length === 0) {
          para.settled.data += unit;
        } else {
          const textNode = document.createTextNode(unit);
          para.el.appendChild(textNode);
          para.queue.push({ node: textNode, text: unit, doneAt: now, isText: true });
        }
        return;
      }
      const span = document.createElement('span');
      span.className = 'session-reasoning-unit';
      span.textContent = unit;
      para.el.appendChild(span);
      if (typeof span.animate === 'function') {
        span.animate(
          [
            { opacity: 0, color: palette.fresh, filter: 'blur(0.9px)' },
            { opacity: 0.94, color: palette.fresh, filter: 'blur(0px)', offset: 0.34 },
            { opacity: 1, color: palette.settled, filter: 'blur(0px)' },
          ],
          { duration: inkSettleDurationMs, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
        );
      }
      state.activeSpans += 1;
      para.queue.push({ node: span, text: unit, doneAt: now + inkSettleDurationMs + 16, isText: false });
    };

    const drainFinished = (now: number, flushAll = false): void => {
      for (const para of state.paras) {
        let merged = '';
        while (para.queue.length > 0 && (flushAll || para.queue[0]!.doneAt <= now)) {
          const item = para.queue.shift()!;
          merged += item.text;
          if (item.node.isConnected) item.node.remove();
          if (!item.isText) state.activeSpans = Math.max(0, state.activeSpans - 1);
        }
        if (merged) para.settled.data += merged;
      }
    };

    const ensureLoop = (): void => {
      if (state.rafId !== null) return;
      state.lastTs = performance.now();
      state.rafId = window.requestAnimationFrame(tick);
    };

    const tick = (now: number): void => {
      state.rafId = null;
      const awake = isAwake();
      const dt = Math.min(0.05, Math.max(0.001, (now - state.lastTs) / 1000));
      state.lastTs = now;

      let rate = 0;
      if (!pausedRef.current && state.pending.length > 0) {
        if (!awake || state.reduced) {
          const palette = readInkPalette(viewport);
          while (state.pending.length > 0) emitUnit(state.pending.shift()!, now, palette);
        } else {
          const backlog = state.pending.length;
          const finishing = !streamingRef.current;
          rate = finishing ? Math.max(160, backlog * 14) : backlog > 36 ? Math.min(260, 52 + backlog * 3.4) : 38 + backlog * 2.1;
          state.credit += rate * dt;
          const emitCount = Math.min(state.pending.length, Math.floor(state.credit));
          if (emitCount > 0) {
            state.credit -= emitCount;
            const palette = readInkPalette(viewport);
            for (let index = 0; index < emitCount; index += 1) emitUnit(state.pending.shift()!, now, palette);
          }
        }
      }
      if (velocityOutRef.current) velocityOutRef.current.current = pausedRef.current ? 0 : rate;

      drainFinished(now, !awake || state.reduced);

      let settledGeometry = true;
      if (mode === 'horizon') {
        const cap = resolveCap();
        if (Number.isFinite(cap) && viewport.scrollTop !== 0) viewport.scrollTop = 0;
        const contentHeight = track.scrollHeight;
        const targetH = Math.min(cap, contentHeight);
        const overflow = Number.isFinite(cap) ? Math.max(0, contentHeight - cap) : 0;
        const targetFade = Number.isFinite(cap) ? Math.min(1, overflow / topMaskFadeRangePx) : 0;

        if (!awake || state.reduced) {
          state.hSpring.value = targetH;
          state.hSpring.velocity = 0;
          state.ySpring.value = overflow;
          state.ySpring.velocity = 0;
          state.fSpring.value = targetFade;
          state.fSpring.velocity = 0;
        } else {
          const hs = stepCriticalSpring(state.hSpring, targetH, dt, 15);
          const ys = stepCriticalSpring(state.ySpring, overflow, dt, 13);
          const fs = stepCriticalSpring(state.fSpring, targetFade, dt, 13);
          settledGeometry = hs && ys && fs;
        }
        viewport.style.height = contentHeight > 0 ? `${state.hSpring.value.toFixed(2)}px` : '0px';
        track.style.transform = `translate3d(0, ${(-state.ySpring.value).toFixed(2)}px, 0)`;
        applyTopMask(state.fSpring.value);
      }

      if (awake && ((!pausedRef.current && state.pending.length > 0) || state.activeSpans > 0 || !settledGeometry)) {
        state.rafId = window.requestAnimationFrame(tick);
      } else if (velocityOutRef.current) {
        velocityOutRef.current.current = 0;
      }
    };

    const syncText = (nextText: string, streaming: boolean): void => {
      if (!state.initialized) {
        state.initialized = true;
        // 非实时流或已有较长前缀（快照、热恢复、历史）直接静态定位，零重播；全新首片短增量正常入场。
        if (!streaming || nextText.length > 240) {
          renderStatic(nextText);
          return;
        }
      }
      if (nextText === state.committed) {
        if (!streaming && state.pending.length > 0) ensureLoop();
        return;
      }
      if (!streaming || !nextText.startsWith(state.committed)) {
        // 文本被重置或已非实时流：静态落地，避免前缀不单调引发抖动。
        if (!streaming && nextText.startsWith(state.committed) && state.committed.length > 0 && isAwake() && !state.reduced) {
          const tail = nextText.slice(state.committed.length);
          state.committed = nextText;
          for (const unit of tokenizeReasoningUnits(tail)) state.pending.push(unit);
          ensureLoop();
          return;
        }
        renderStatic(nextText);
        return;
      }
      const delta = nextText.slice(state.committed.length);
      state.committed = nextText;
      if (!delta) return;
      if (!isAwake() || state.reduced) {
        renderStatic(nextText);
        return;
      }
      for (const unit of tokenizeReasoningUnits(delta)) state.pending.push(unit);
      ensureLoop();
    };

    const reconcileEnvironment = (): void => {
      state.reduced = prefersReducedMotionNow();
      if (!isAwake()) {
        if (state.rafId !== null) {
          window.cancelAnimationFrame(state.rafId);
          state.rafId = null;
        }
        if (state.pending.length > 0 || state.activeSpans > 0) renderStatic(state.committed);
      } else {
        ensureLoop();
      }
    };

    const observer =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              const nextOffscreen = !entries.some((entry) => entry.isIntersecting);
              if (nextOffscreen === state.offscreen) return;
              state.offscreen = nextOffscreen;
              reconcileEnvironment();
            },
            { threshold: 0.01 },
          )
        : null;
    observer?.observe(viewport);

    const onVisibility = () => reconcileEnvironment();
    document.addEventListener('visibilitychange', onVisibility);
    const reducedQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    reducedQuery?.addEventListener('change', onVisibility);
    const onResize = () => {
      if (mode === 'horizon') ensureLoop();
    };
    window.addEventListener('resize', onResize, { passive: true });
    // 侧栏折叠与超宽切换只改变容器宽度不触发 window.resize，监听 track 尺寸变化及时回弹视窗高度。
    const resizeObserver = mode === 'horizon' && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    resizeObserver?.observe(track);

    const engine = {
      ...state,
      syncText,
      nudge: ensureLoop,
      reconcileEnvironment,
      dispose: () => {
        if (state.rafId !== null) window.cancelAnimationFrame(state.rafId);
        observer?.disconnect();
        resizeObserver?.disconnect();
        document.removeEventListener('visibilitychange', onVisibility);
        reducedQuery?.removeEventListener('change', onVisibility);
        window.removeEventListener('resize', onResize);
        clearDom();
      },
    };
    engineRef.current = engine;
    syncText(textRef.current, streamingRef.current);

    return () => {
      engine.dispose();
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, [mode]);

  useEffect(() => {
    engineRef.current?.syncText(props.text, props.streaming);
  }, [props.text, props.streaming]);

  useEffect(() => {
    engineRef.current?.nudge();
  }, [props.maxHeightPx, props.paused]);

  useEffect(() => {
    engineRef.current?.reconcileEnvironment();
  }, [retainedVisible]);

  return (
    <div
      ref={viewportRef}
      className={`session-reasoning-text ${mode === 'horizon' ? 'session-horizon-viewport' : ''} ${props.className}`}
      data-mode={mode}
      data-expanded={mode === 'horizon' && props.maxHeightPx === null ? 'true' : undefined}
      hidden={props.hidden}
    >
      <div ref={trackRef} className="session-reasoning-track" />
    </div>
  );
});

/**
 * 底部 1.5px 中性银墨水平光丝基线：
 * - 普通流式态以恒定像素速度（px/s）穿梭，并随真实吐字速度动态伸缩；
 * - 上下文整理等确定分批进度切换为确定比例填充；
 * - 暂停、离屏、隐藏会话与减弱动效自动休眠停帧（0 CPU）。
 */
export const SessionHorizonFilament = memo(function SessionHorizonFilament(props: {
  active: boolean;
  paused?: boolean;
  closed?: boolean;
  /** 0..1 确定进度（如上下文分批整理）；缺省时运行恒定像素速度滑块。 */
  progressRatio?: number | null;
  velocityRef?: { current: number };
}) {
  const retainedVisible = useContext(ConversationVisibilityContext);
  const seamRef = useRef<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);
  const gliderRef = useRef<HTMLDivElement | null>(null);
  const velocityRef = props.velocityRef;
  const deterministic = typeof props.progressRatio === 'number' && Number.isFinite(props.progressRatio);

  useEffect(() => {
    if (!props.active || props.paused || props.closed || deterministic || !retainedVisible || prefersReducedMotionNow()) return;
    const seam = seamRef.current;
    const rail = railRef.current;
    const glider = gliderRef.current;
    if (!seam || !rail || !glider) return;

    let rafId: number | null = null;
    let lastTs = performance.now();
    let gliderX = -90;
    let smoothRate = 0;
    let offscreen = false;

    const tick = (now: number) => {
      rafId = null;
      if (offscreen || document.hidden) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      const incomingRate = velocityRef?.current ?? 0;
      smoothRate += (incomingRate - smoothRate) * Math.min(1, dt * 7);
      const railWidth = Math.max(120, rail.clientWidth);
      const gliderWidth = Math.round(72 + Math.min(110, smoothRate * 0.85));
      const speedPx = filamentBaseSpeedPx + Math.min(filamentMaxBoostPx, smoothRate * 2.4);
      gliderX += speedPx * dt;
      if (gliderX > railWidth) gliderX = -gliderWidth;
      glider.style.width = `${gliderWidth}px`;
      glider.style.transform = `translate3d(${gliderX.toFixed(1)}px, 0, 0)`;
      rafId = window.requestAnimationFrame(tick);
    };

    const start = () => {
      if (rafId !== null || offscreen || document.hidden) return;
      lastTs = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const observer =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              offscreen = !entries.some((entry) => entry.isIntersecting);
              if (!offscreen) start();
            },
            { threshold: 0.01 },
          )
        : null;
    observer?.observe(seam);
    const onVisibility = () => {
      if (!document.hidden) start();
    };
    document.addEventListener('visibilitychange', onVisibility);
    start();

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [deterministic, props.active, props.closed, props.paused, retainedVisible, velocityRef]);

  return (
    <div ref={seamRef} className="session-filament-seam" data-closed={props.closed || !props.active ? 'true' : undefined} data-paused={props.paused ? 'true' : undefined} aria-hidden="true">
      <div className="session-filament-uplight" />
      <div ref={railRef} className="session-filament-rail">
        {deterministic ? <div className="session-filament-progress" style={{ width: `${Math.max(0, Math.min(100, Math.round((props.progressRatio ?? 0) * 100)))}%` }} /> : <div ref={gliderRef} className="session-filament-glider" />}
      </div>
    </div>
  );
});

/** 光丝下方单行标题：双层交叉上滑切换（零空白断层）+ 笔画级流光。 */
export const SessionHorizonTitle = memo(function SessionHorizonTitle(props: { text: string; shimmer: boolean; tone?: 'default' | 'warning' | 'danger' }) {
  const [layers, setLayers] = useState<{ current: { id: number; text: string }; leaving: { id: number; text: string } | null }>(() => ({
    current: { id: 1, text: props.text },
    leaving: null,
  }));
  const nextIdRef = useRef(2);

  useEffect(() => {
    setLayers((previous) => {
      if (previous.current.text === props.text) return previous;
      return {
        current: { id: nextIdRef.current++, text: props.text },
        leaving: previous.current,
      };
    });
  }, [props.text]);

  useEffect(() => {
    if (!layers.leaving) return;
    const timer = window.setTimeout(() => {
      setLayers((previous) => (previous.leaving ? { ...previous, leaving: null } : previous));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [layers.leaving]);

  return (
    <span className="session-horizon-title-stage" data-tone={props.tone ?? 'default'}>
      <span className="session-horizon-title-sizer" aria-hidden="true">
        {layers.current.text}
      </span>
      {layers.leaving ? (
        <span key={layers.leaving.id} className="session-horizon-title-layer is-leaving" aria-hidden="true">
          <span>{layers.leaving.text}</span>
        </span>
      ) : null}
      <span key={layers.current.id} className="session-horizon-title-layer is-current" data-swapped={layers.current.id > 1 ? 'true' : undefined}>
        <span className={props.shimmer ? 'session-stroke-glint' : undefined}>{layers.current.text}</span>
      </span>
    </span>
  );
});

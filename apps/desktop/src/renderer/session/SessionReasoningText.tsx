import { memo, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ConversationVisibilityContext } from './ConversationWorkspaceCache.js';

/** 实时思考窗口约十三行，单位为 CSS 像素。 */
const liveHeightPx = 280;
/** 墨迹落定后并回段落文本，单位为毫秒。 */
const inkSettleDurationMs = 300;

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
  if (!dt) {
    state.value = target;
    state.velocity = 0;
    return true;
  }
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

/** 滑动尾窗只追加与上一帧重叠部分之后的文字，没有交集时重新定位到最新快照。 */
function nextReasoningChunk(previous: string, text: string, rolling: boolean): string | null {
  if (text.startsWith(previous)) return text.slice(previous.length);
  if (!rolling || !text) return null;
  const tail = previous.slice(-text.length);
  for (let start = tail.indexOf(text[0]!); start >= 0; start = tail.indexOf(text[0]!, start + 1)) {
    const overlap = tail.slice(start);
    if (text.startsWith(overlap)) return text.slice(overlap.length);
  }
  return null;
}

/** 读取当前主题的落笔微湿色与平静灰阶色，保证 WAAPI 浅/深色切换准确插值。 */
function readInkPalette(element: HTMLElement): { fresh: string; settled: string } {
  const styles = window.getComputedStyle(element);
  return {
    fresh: styles.getPropertyValue('--session-reasoning-ink-fresh').trim() || styles.color || 'currentColor',
    settled: styles.getPropertyValue('--session-reasoning-ink-settled').trim() || styles.color || 'currentColor',
  };
}

/** 增量就地落笔，回看和快照直接排版；实时窗口只保留可见段落及少量上文。 */
export const SessionReasoningText = memo(function SessionReasoningText(props: {
  text: string;
  streaming: boolean;
  className: string;
  hidden?: boolean;
  mode?: 'inline' | 'live';
  /** 实时窗口高度上限（像素）；null 表示不限高。 */
  maxHeightPx?: number | null;
  /** 提供方达到实时载荷上限后只推送最新一段正文。 */
  rollingTail?: boolean;
  paused?: boolean;
}) {
  const visible = useContext(ConversationVisibilityContext);
  const mode = props.mode ?? 'inline';
  const cap = mode === 'inline' || props.maxHeightPx === null ? Infinity : (props.maxHeightPx ?? liveHeightPx);
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ text: props.text, streaming: props.streaming, rollingTail: props.rollingTail, paused: props.paused, visible });
  latest.current = { text: props.text, streaming: props.streaming, rollingTail: props.rollingTail, paused: props.paused, visible };
  const syncRef = useRef<(() => void) | null>(null);

  /** 在浏览器首帧排版与折叠容器测高之前填充静态段落，避免展开过程动画中途被高度突变打断。 */
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return;
    const bounded = Number.isFinite(cap);
    const paras: ParagraphRecord[] = [];
    const pending: string[] = [];
    const height = { value: 0, velocity: 0 };
    const offset = { value: 0, velocity: 0 };
    const fade = { value: 0, velocity: 0 };
    let committed = '';
    let pendingNewlines = 0;
    let initialized = false;
    let offscreen = false;
    let resumeFromSnapshot = false;
    let clipped = false;
    let maskStep = -1;
    let activeSpans = 0;
    let credit = 0;
    let frame = 0;
    let lastTs = 0;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
    const awake = () => latest.current.visible && !offscreen && !document.hidden;

    function createParagraph(text = '', paraBreak = false) {
      const el = document.createElement('p');
      el.className = 'session-reasoning-para';
      if (paraBreak) el.dataset.paraBreak = 'true';
      const settled = document.createTextNode(text);
      el.appendChild(settled);
      track!.appendChild(el);
      const para: ParagraphRecord = { el, settled, queue: [] };
      paras.push(para);
      return para;
    }

    /** 同帧移走完全离屏且墨迹已落定的段落，平移量同步扣除被移走的真实高度。 */
    function trimScrolledParagraphs() {
      let count = 0;
      while (paras.length - count > 7 && !paras[count]!.queue.length && paras[count + 1]!.el.offsetTop < offset.value - 24) count++;
      if (!count) return;
      offset.value -= paras[count]!.el.offsetTop - paras[0]!.el.offsetTop;
      for (const para of paras.splice(0, count)) para.el.remove();
      clipped = true;
    }

    function layout(dt: number) {
      if (!bounded) return true;
      trimScrolledParagraphs();
      const contentHeight = track!.scrollHeight;
      const overflow = Math.max(0, contentHeight - cap);
      const heightSettled = stepCriticalSpring(height, Math.min(cap, contentHeight), dt, 15);
      const offsetSettled = stepCriticalSpring(offset, overflow, dt, 13);
      const fadeSettled = stepCriticalSpring(fade, clipped ? 1 : Math.min(1, overflow / 28), dt, 13);
      viewport!.style.height = `${height.value.toFixed(2)}px`;
      track!.style.transform = `translate3d(0, ${(-offset.value).toFixed(2)}px, 0)`;
      const step = Math.round(fade.value * 20);
      if (step !== maskStep) {
        maskStep = step;
        viewport!.style.maskImage = step ? `linear-gradient(to bottom, rgb(0 0 0 / ${1 - step / 20}), black ${step * 1.6}%)` : 'none';
      }
      return heightSettled && offsetSettled && fadeSettled;
    }

    function renderStatic(text: string) {
      track!.replaceChildren();
      paras.length = 0;
      pending.length = 0;
      activeSpans = credit = 0;
      committed = text;
      const unified = text.replace(/\r\n?/gu, '\n');
      pendingNewlines = unified.match(/\n+$/u)?.[0].length ?? 0;
      const normalized = pendingNewlines ? unified.slice(0, -pendingNewlines) : unified;
      // 快照只从末尾取足以填满窗口的非空行，展开全文时另用原始正文。
      let start = 0;
      if (bounded) {
        let newline = normalized.length;
        for (let lines = Math.ceil(cap / 22) + 4; lines > 0 && newline > 0; lines--) newline = normalized.lastIndexOf('\n', newline - 1);
        start = newline > 0 ? newline + 1 : 0;
      }
      clipped = start > 0;
      offset.value = 0;
      if (normalized) {
        let blankSeen = false;
        for (const line of normalized.slice(start).split('\n')) {
          if (!line.trim()) {
            if (paras.length) blankSeen = true;
            continue;
          }
          createParagraph(line, blankSeen);
          blankSeen = false;
        }
      }
      layout(0);
    }

    function emitUnit(unit: string, now: number, palette: ReturnType<typeof readInkPalette>) {
      if (unit === '\r') return;
      if (unit === '\n') {
        // 延迟到下一段真实正文到达再建段落，避免尾部 \n\n 生成空 <p> 撑出底部残轨。
        if (paras.length) pendingNewlines++;
        return;
      }
      const isText = /^[ \t]+$/u.test(unit);
      if (isText && (!paras.length || pendingNewlines > 0)) return;
      const para = !paras.length || pendingNewlines > 0 ? createParagraph('', paras.length > 0 && pendingNewlines >= 2) : paras.at(-1)!;
      pendingNewlines = 0;
      if (isText && !para.queue.length) {
        para.settled.appendData(unit);
        return;
      }
      const node = isText ? document.createTextNode(unit) : document.createElement('span');
      node.textContent = unit;
      para.el.appendChild(node);
      if (node instanceof HTMLSpanElement) {
        node.animate(
          [
            { opacity: 0.08, color: palette.fresh },
            { opacity: 1, color: palette.settled },
          ],
          { duration: inkSettleDurationMs, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        );
        activeSpans++;
      }
      para.queue.push({ node, text: unit, doneAt: now + (isText ? 0 : inkSettleDurationMs), isText });
    }

    function drainFinished(now: number) {
      if (!activeSpans && now !== Infinity) return;
      for (const para of paras) {
        let merged = '';
        while (para.queue.length && para.queue[0]!.doneAt <= now) {
          const unit = para.queue.shift()!;
          unit.node.remove();
          merged += unit.text;
          if (!unit.isText) activeSpans--;
        }
        if (merged) para.settled.appendData(merged);
      }
    }

    function tick(now: number) {
      frame = 0;
      if (!awake() || latest.current.paused) return;
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      if (pending.length) {
        const rate = pending.length > 36 ? Math.min(260, 52 + pending.length * 3.4) : 38 + pending.length * 2.1;
        credit += rate * dt;
        const count = Math.min(pending.length, Math.floor(credit));
        if (count) {
          credit -= count;
          const palette = readInkPalette(viewport!);
          for (const unit of pending.splice(0, count)) emitUnit(unit, now, palette);
        }
      }
      drainFinished(now);
      const settled = layout(reduced.matches ? 0 : dt);
      if (pending.length || activeSpans || !settled) frame = requestAnimationFrame(tick);
    }

    function schedule() {
      if (frame || !awake() || latest.current.paused || (!pending.length && !activeSpans && !bounded)) return;
      lastTs = performance.now();
      frame = requestAnimationFrame(tick);
    }

    function sync() {
      const { text, streaming, rollingTail, paused } = latest.current;
      if (!awake() || paused) {
        cancelAnimationFrame(frame);
        frame = 0;
        if (!awake()) resumeFromSnapshot = true;
        else if (!initialized) {
          initialized = true;
          renderStatic(text);
        } else drainFinished(Infinity);
        return;
      }
      const chunk = nextReasoningChunk(committed, text, Boolean(rollingTail));
      const needsResumeStatic = resumeFromSnapshot && (!initialized || streaming || text !== committed || pending.length > 0 || activeSpans > 0);
      if (needsResumeStatic || (!initialized && (!streaming || text.length > 240)) || chunk === null || ((!streaming || reduced.matches) && (text !== committed || pending.length || activeSpans))) {
        renderStatic(text);
      } else if (chunk) {
        for (const unit of tokenizeReasoningUnits(chunk)) pending.push(unit);
        committed = text;
      }
      initialized = true;
      resumeFromSnapshot = false;
      schedule();
    }

    const observer = new IntersectionObserver((entries) => {
      offscreen = !entries.some((entry) => entry.isIntersecting);
      sync();
    });
    observer.observe(viewport);
    const resize = bounded ? new ResizeObserver(schedule) : null;
    resize?.observe(track);
    document.addEventListener('visibilitychange', sync);
    reduced.addEventListener('change', sync);
    syncRef.current = sync;
    sync();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      resize?.disconnect();
      document.removeEventListener('visibilitychange', sync);
      reduced.removeEventListener('change', sync);
      syncRef.current = null;
      track.replaceChildren();
    };
  }, [cap]);

  useLayoutEffect(() => syncRef.current?.(), [props.text, props.streaming, props.rollingTail, props.paused, visible]);
  return (
    <div ref={viewportRef} className={`session-reasoning-text ${props.className}`} data-mode={mode} data-reasoning-stream="true" hidden={props.hidden}>
      <div ref={trackRef} className="session-reasoning-track" />
    </div>
  );
});

/** 同一动作的后续字在原位追加，只有更换动作时才交叉淡入。 */
export const SessionStatusTitle = memo(function SessionStatusTitle(props: { text: string; paused?: boolean }) {
  const [title, setTitle] = useState({ current: props.text, leaving: '', revision: 0 });
  if (title.current !== props.text) {
    const growing = props.text.startsWith(title.current);
    setTitle({ current: props.text, leaving: props.paused ? '' : growing ? title.leaving : title.current, revision: title.revision + (growing ? 0 : 1) });
  }
  /** 后台切换槽位或减弱动效导致动画事件未触发时，限时清理过渡态以恢复扫光。 */
  useEffect(() => {
    if (!title.leaving || props.paused) return;
    const timer = window.setTimeout(() => setTitle((value) => (value.revision === title.revision ? { ...value, leaving: '' } : value)), 260);
    return () => window.clearTimeout(timer);
  }, [title.leaving, title.revision, props.paused]);
  return (
    <span className="session-status-title-stage" title={props.text}>
      {title.leaving && !props.paused ? (
        <span key={`old:${title.revision}`} aria-hidden="true" className="session-status-title-leaving">
          {title.leaving}
        </span>
      ) : null}
      <span
        key={title.revision}
        className="session-status-title-current"
        data-swapped={Boolean(title.leaving && !props.paused) || undefined}
        onAnimationEnd={() => setTitle((value) => (value.revision === title.revision ? { ...value, leaving: '' } : value))}
      >
        {props.text}
      </span>
    </span>
  );
});

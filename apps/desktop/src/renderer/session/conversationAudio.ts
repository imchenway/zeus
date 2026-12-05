import { useContext, useEffect, useRef, type RefObject } from 'react';
import { ConversationVisibilityContext } from './ConversationWorkspaceCache.js';

/** 桌面桥接仅传递频谱测量值，不传递原始音频。 */
type Spectrum = { hzPerBin: number; rms: number; powers: string };
/** 空帧表示采集已中断，所有活动刻度复位到静置样式。 */
const spectrumListeners = new Set<(frame: Spectrum | null) => void>();
/** 每个渲染进程只维护一次共享订阅，由可见导航条复用。 */
let captureRequested = false;
/** 最后一个可见导航条离开时释放 IPC 监听。 */
let releaseBridge: (() => void) | undefined;

/** 刻度 DOM 引用、平滑强度与对数频段边界，独立于音频订阅生命周期更新。 */
type TickSpectrumState = {
  rowKeys: string[];
  ticks: (HTMLButtonElement | undefined)[];
  levels: Float32Array;
  edges: number[];
};

const EMPTY_TICK_STATE: TickSpectrumState = { rowKeys: [], ticks: [], levels: new Float32Array(0), edges: [] };

/** Reconcile rail mounts in the same turn before touching the shared tap. */
function reconcileCapture(): void {
  queueMicrotask(() => {
    const active = spectrumListeners.size > 0;
    if (active === captureRequested) return;
    const bridge = window.zeus;
    if (!bridge?.subscribeConversationAudio || !bridge.onConversationAudioFrame || !bridge.onConversationAudioUnavailable) return;
    captureRequested = active;
    if (active) {
      const stopFrames = bridge.onConversationAudioFrame((frame) => {
        for (const listener of spectrumListeners) listener(frame);
      });
      const stopStatus = bridge.onConversationAudioUnavailable(() => {
        for (const listener of spectrumListeners) listener(null);
      });
      releaseBridge = () => {
        stopFrames();
        stopStatus();
      };
    } else {
      releaseBridge?.();
      releaseBridge = undefined;
    }
    void bridge.subscribeConversationAudio(active).catch(() => undefined);
  });
}

/** Send spectra to mounted rails without scheduling React renders. */
function listenSpectrum(listener: (frame: Spectrum | null) => void): () => void {
  spectrumListeners.add(listener);
  reconcileCapture();
  return () => {
    spectrumListeners.delete(listener);
    reconcileCapture();
  };
}

/** Read integrated spectrum energy at a fractional FFT-bin boundary. */
function powerAt(prefix: Float64Array, edge: number): number {
  const index = Math.min(Math.floor(edge), prefix.length - 1);
  const power = prefix[index] ?? 0;
  return power + ((prefix[index + 1] ?? power) - power) * (edge - index);
}

/** Attach independent frequency motion to the existing session navigation buttons. */
export function useConversationAudio(railRef: RefObject<HTMLElement | null>, buttonsRef: RefObject<Map<string, HTMLButtonElement>>, entries: readonly { rowKey: string }[]): void {
  /** 隐藏保留页不订阅音频频谱，切回前台再恢复。 */
  const retainedVisible = useContext(ConversationVisibilityContext);
  /** 仅按条目是否存在驱动订阅，流式摘录变化不再重建观察器与采集进程。 */
  const hasEntries = entries.length > 0;
  /** 频谱帧实时读取当前刻度与频段边界，不触发 React 重渲染。 */
  const tickStateRef = useRef<TickSpectrumState>(EMPTY_TICK_STATE);

  useEffect(() => {
    const previous = tickStateRef.current;
    const nextTicks = entries.map((entry) => buttonsRef.current.get(entry.rowKey));
    if (nextTicks.length === previous.ticks.length && nextTicks.every((tick, index) => tick === previous.ticks[index] && entries[index]?.rowKey === previous.rowKeys[index])) {
      return;
    }
    const previousLevels = new Map<string, number>();
    for (let index = 0; index < previous.rowKeys.length; index += 1) {
      previousLevels.set(previous.rowKeys[index]!, previous.levels[index] ?? 0);
    }
    const nextTickSet = new Set(nextTicks);
    for (const oldTick of previous.ticks) {
      if (oldTick && !nextTickSet.has(oldTick)) oldTick.style.removeProperty('--conversation-audio-level');
    }
    const nextRowKeys = entries.map((entry) => entry.rowKey);
    const nextLevels = new Float32Array(nextTicks.length);
    for (let index = 0; index < nextRowKeys.length; index += 1) {
      nextLevels[index] = previousLevels.get(nextRowKeys[index]!) ?? 0;
    }
    const nextEdges = nextTicks.length > 0 ? Array.from({ length: nextTicks.length + 1 }, (_, index) => (50 / 12000) ** (index / nextTicks.length)) : [];
    tickStateRef.current = { rowKeys: nextRowKeys, ticks: nextTicks, levels: nextLevels, edges: nextEdges };
  }, [buttonsRef, entries]);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail || !hasEntries || !retainedVisible) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let release: (() => void) | undefined;
    let intersecting = false;

    /** Return to the built-in idle style when capture stops. */
    function reset(): void {
      const { ticks, levels } = tickStateRef.current;
      levels.fill(0);
      rail?.removeAttribute('data-audio-playing');
      for (const tick of ticks) tick?.style.removeProperty('--conversation-audio-level');
    }

    /** Map one distinct frequency range to each tick and write only visible widths. */
    function update(frame: Spectrum | null): void {
      if (!rail) return;
      const { ticks, levels, edges } = tickStateRef.current;
      if (ticks.length === 0) return reset();
      // Keep the silence threshold and give quiet playback more of the width range.
      const volume = frame ? Math.sqrt(Math.min(1, Math.max(0, (frame.rms - 0.008) * 16))) : 0;
      if (!frame || volume === 0) return reset();
      const bytes = Uint8Array.from(atob(frame.powers), (character) => character.charCodeAt(0));
      if (bytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) return reset();
      const powers = new Float32Array(bytes.buffer);
      const prefix = new Float64Array(powers.length + 1);
      for (const [index, value] of powers.entries()) prefix[index + 1] = prefix[index]! + value;
      const upper = Math.min(powers.length, 12000 / frame.hzPerBin);
      const total = powerAt(prefix, upper) - powerAt(prefix, upper * edges[ticks.length]!);
      if (!(total > 0)) return reset();
      const rowHeight = ticks[0]?.offsetHeight || 10;
      const start = Math.max(0, Math.floor(rail.scrollTop / rowHeight) - 1);
      const end = Math.min(ticks.length, Math.ceil((rail.scrollTop + rail.clientHeight) / rowHeight) + 1);
      rail.setAttribute('data-audio-playing', '');
      for (let index = start; index < end; index += 1) {
        const energy = powerAt(prefix, upper * edges[index]!) - powerAt(prefix, upper * edges[index + 1]!);
        // Give dominant bands room to stand out even when many ticks share the spectrum.
        const bandLevel = Math.min(1, Math.max(0, (8 * energy) / total) ** 0.32);
        const target = volume * bandLevel;
        const previous = levels[index]!;
        const next = previous + (target - previous) * (target > previous ? 0.62 : 0.28);
        levels[index] = next;
        ticks[index]?.style.setProperty('--conversation-audio-level', next.toFixed(3));
      }
    }

    /** Observe an active rail only while it is visible and animation is allowed. */
    function reconcileVisibility(): void {
      if (intersecting && document.visibilityState === 'visible' && !reducedMotion.matches) {
        release ??= listenSpectrum(update);
      } else if (release) {
        release();
        release = undefined;
        reset();
      }
    }

    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry?.isIntersecting ?? false;
      reconcileVisibility();
    });
    observer.observe(rail);
    document.addEventListener('visibilitychange', reconcileVisibility);
    reducedMotion.addEventListener('change', reconcileVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', reconcileVisibility);
      reducedMotion.removeEventListener('change', reconcileVisibility);
      release?.();
      reset();
    };
  }, [hasEntries, railRef, retainedVisible]);
}

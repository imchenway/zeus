import { useRef } from 'react';
import type { ThreadFollowMode } from './sessionTypes.js';

export interface ThreadScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface ThreadScrollState {
  mode: ThreadFollowMode;
  suppressBounceUntil: number;
}

export type ThreadScrollEffect = { type: 'none' } | { type: 'scroll_to_bottom' } | { type: 'stage_latest_turn' };

export interface ThreadScrollController {
  getState(): ThreadScrollState;
  onUserScroll(metrics: ThreadScrollMetrics): ThreadScrollState;
  onExplicitLatestRequest(): ThreadScrollEffect;
  /** 明确定位历史时先暂停跟随，等待目标真实挂载。 */
  onExplicitHistoryRequest(): void;
  onDelta(): ThreadScrollEffect;
  /** 多轮会话发送新消息进入自适应动态尾台；首轮直接贴顶自然生长。 */
  onMessageSubmitted(hasPriorHistory?: boolean): ThreadScrollEffect;
  /** 本轮内容撑满视口且动态尾台归零后，无缝交棒给底部跟随。 */
  onStageFilled(): void;
  onTurnStarted(): ThreadScrollEffect;
}

const FOLLOW_DISTANCE_PX = 24;

/** 首次打开默认跟随最新内容；恢复历史阅读时从 static 状态开始。 */
export function createThreadScrollController(initialMode: ThreadFollowMode = 'user_follow'): ThreadScrollController {
  let state: ThreadScrollState = { mode: initialMode, suppressBounceUntil: 0 };

  return {
    getState: () => state,
    onUserScroll(metrics) {
      const nearBottom = distanceFromBottom(metrics) <= FOLLOW_DISTANCE_PX;
      if (state.mode === 'turn_stage_top') {
        state = {
          ...state,
          mode: nearBottom ? 'turn_stage_top' : 'static',
        };
        return state;
      }
      state = {
        ...state,
        mode: nearBottom ? 'user_follow' : 'static',
      };
      return state;
    },
    onExplicitLatestRequest() {
      state = { mode: 'user_follow', suppressBounceUntil: 0 };
      return { type: 'scroll_to_bottom' };
    },
    onExplicitHistoryRequest() {
      state = { mode: 'static', suppressBounceUntil: 0 };
    },
    onDelta() {
      if (state.mode === 'static') return { type: 'none' };
      if (state.mode === 'turn_stage_top') return { type: 'stage_latest_turn' };
      return { type: 'scroll_to_bottom' };
    },
    onMessageSubmitted(hasPriorHistory = false) {
      if (hasPriorHistory) {
        state = { mode: 'turn_stage_top', suppressBounceUntil: 0 };
        return { type: 'stage_latest_turn' };
      }
      state = { mode: 'user_follow', suppressBounceUntil: 0 };
      return { type: 'scroll_to_bottom' };
    },
    onStageFilled() {
      if (state.mode === 'turn_stage_top') state = { mode: 'user_follow', suppressBounceUntil: 0 };
    },
    onTurnStarted() {
      // 新轮次不能按“离底部不远”抢走历史阅读位置；本地提交会先通过
      // onMessageSubmitted 明确恢复跟随，其他轮次只沿用当前状态。
      if (state.mode === 'static') return { type: 'none' };
      if (state.mode === 'turn_stage_top') return { type: 'stage_latest_turn' };
      return { type: 'scroll_to_bottom' };
    },
  };
}

/** 每个挂载周期只建立一个滚动控制器，后续变化由用户动作驱动。 */
export function useThreadScrollController(initialMode: ThreadFollowMode = 'user_follow'): ThreadScrollController {
  const controller = useRef<ThreadScrollController | null>(null);
  controller.current ??= createThreadScrollController(initialMode);
  return controller.current;
}

export type SessionEscapeLayer = 'mention' | 'template' | 'approval' | 'terminal';

export interface SessionEscapeInput {
  repeat: boolean;
  openLayers: readonly SessionEscapeLayer[];
  inputFocused: boolean;
  responding: boolean;
  activeTurnId: string | null;
  startedTurnId: string | null;
  now: number;
}

export type SessionEscapeResult =
  | { consumed: false; action: 'none' }
  | { consumed: true; action: 'close_mention' | 'close_template' | 'close_approval' | 'close_terminal' | 'await_turn_started' }
  | { consumed: true; action: 'confirm_interrupt'; confirmUntil: number }
  | { consumed: true; action: 'interrupt'; turnId: string };

export interface SessionEscapeController {
  handleEscape(input: SessionEscapeInput): SessionEscapeResult;
  reset(): void;
}

const INTERRUPT_CONFIRM_MS = 2_000;
const escapeLayerPriority: readonly SessionEscapeLayer[] = ['mention', 'template', 'approval', 'terminal'];

export function createSessionEscapeController(): SessionEscapeController {
  let armed: { turnId: string; until: number } | null = null;

  return {
    handleEscape(input) {
      if (input.repeat) return { consumed: false, action: 'none' };

      const openLayer = escapeLayerPriority.find((layer) => input.openLayers.includes(layer));
      if (openLayer) return { consumed: true, action: `close_${openLayer}` as const };

      if (!input.inputFocused || !input.responding || !input.activeTurnId) {
        armed = null;
        return { consumed: false, action: 'none' };
      }
      if (input.startedTurnId !== input.activeTurnId) return { consumed: true, action: 'await_turn_started' };

      if (armed?.turnId === input.activeTurnId && input.now <= armed.until) {
        const turnId = input.activeTurnId;
        armed = null;
        return { consumed: true, action: 'interrupt', turnId };
      }

      const confirmUntil = input.now + INTERRUPT_CONFIRM_MS;
      armed = { turnId: input.activeTurnId, until: confirmUntil };
      return { consumed: true, action: 'confirm_interrupt', confirmUntil };
    },
    reset() {
      armed = null;
    },
  };
}

function distanceFromBottom(metrics: ThreadScrollMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.clientHeight - metrics.scrollTop);
}

import { createContext, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { retainedConversationDomSlotLimit } from './sessionHotCache.js';
import type { SessionController } from './useSessionController.js';

/** 会话载出动画的兜底清理时间，略大于 120ms 退场动画，单位为毫秒。 */
const CONVERSATION_EXIT_FALLBACK_MS = 145;

/** 保留槽位的展示阶段：visible 正在阅读、exiting 正在载出、hidden 已进入后台休眠。 */
type RetainedViewVisibility = 'visible' | 'exiting' | 'hidden';

/** 主页面控制器由保留页面持有；子会话仍沿用自身的挂载生命周期。 */
export const ConversationControllerRetentionContext = createContext<{ conversationId: string; controllers: Set<SessionController> } | null>(null);

/** 当前保留槽位是否处于前台可见；非缓存挂载默认视为可见。 */
export const ConversationVisibilityContext = createContext<boolean>(true);

/** 系统开启减少动态效果时跳过退场保留，直接完成切换。 */
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 保留页面的真实 DOM 与组件状态；隐藏通过 visibility、contain 与 inert 保留排版缓存并隔离交互，不拆建编辑器与布局副作用。 */
const RetainedConversationView = memo(function RetainedConversationView(props: {
  slotKey: string;
  conversationId?: string;
  visibility: RetainedViewVisibility;
  switched: boolean;
  onExitEnd: (key: string) => void;
  children: ReactNode;
}) {
  const visible = props.visibility === 'visible';
  /** 真实身份更换时释放旧控制器，稳定导航别名不混用其运行状态。 */
  const owner = useMemo(() => (props.conversationId ? { conversationId: props.conversationId, controllers: new Set<SessionController>() } : null), [props.conversationId]);
  useEffect(
    () => () => {
      for (const controller of owner?.controllers ?? []) controller.dispose();
      owner?.controllers.clear();
    },
    [owner],
  );
  return (
    <div
      className="conversation-workspace-slot"
      data-visibility={props.visibility}
      data-switched={props.switched || undefined}
      inert={!visible}
      aria-hidden={!visible}
      onAnimationEnd={
        props.visibility === 'exiting'
          ? (event) => {
              if (event.target === event.currentTarget) props.onExitEnd(props.slotKey);
            }
          : undefined
      }
    >
      <ConversationControllerRetentionContext.Provider value={owner}>
        <ConversationVisibilityContext.Provider value={visible}>{props.children}</ConversationVisibilityContext.Provider>
      </ConversationControllerRetentionContext.Provider>
    </div>
  );
});

/** 保留最近会话的 DOM 和组件状态；切换时在同一叠放容器内直接执行合成层载出与载入，并支持单槽悬停离屏预挂载。 */
export function ConversationWorkspaceCache(props: {
  /** 真实项目与稳定导航身份共同隔离页面；新建或旧协议页面不进入保留队列。 */
  conversationKey?: string;
  /** 控制器按真实身份保留，导航别名只用于页面节点复用。 */
  conversationId?: string;
  /** 悬停且已命中热缓存的未驻留会话离屏预挂载槽位；不挤占活跃驻留槽，点击命中后按原 key 无缝转正。 */
  premount?: {
    key: string;
    conversationId?: string;
    content: ReactNode;
  } | null;
  /** 当前会话始终使用本次导航的新权限和操作回调。 */
  children: ReactNode;
}) {
  /** 只保留已提交的页面，避免未提交渲染占用缓存或覆盖有效回调。 */
  const views = useRef(new Map<string, { content: ReactNode; conversationId?: string }>());
  /** 访问顺序独立于 DOM 顺序，切回最近页面时不移动已有节点或重建嵌入预览。 */
  const recency = useRef<string[]>([]);
  /** 超出最近会话数量时，在绘制前移除最旧页面及其 DOM。 */
  const [, refreshViews] = useState(0);
  /** 直接同步切换当前槽位，避免并发过渡被旧会话流式更新或侧栏副作用反复打断。 */
  const activeKey = props.conversationKey;
  /** 跟踪当前可见页与唯一退场页；连续点击会立即打断上一次载出，避免动画堆积。 */
  const [transition, setTransition] = useState<{ activeKey?: string; exitingKey: string | null; switched: boolean }>({
    activeKey,
    exitingKey: null,
    switched: false,
  });
  if (transition.activeKey !== activeKey) {
    const previousKey = transition.activeKey;
    const exitingKey = previousKey && views.current.has(previousKey) && !prefersReducedMotion() ? previousKey : null;
    setTransition({
      activeKey,
      exitingKey,
      switched: Boolean(previousKey || views.current.size > 0),
    });
  }
  const exitingKey = transition.exitingKey;
  /** 仅结束本次退场槽位，回调引用永久稳定，避免退场结束连带重渲染已隐藏槽位。 */
  const finishExit = useCallback((key: string) => {
    setTransition((current) => (current.exitingKey === key ? { ...current, exitingKey: null } : current));
  }, []);

  useEffect(() => {
    if (!exitingKey) return;
    // 兜底结束退场，避免窗口失焦或动画被跳过后旧槽位长期滞留。
    const timer = window.setTimeout(() => finishExit(exitingKey), CONVERSATION_EXIT_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [exitingKey, finishExit]);

  useLayoutEffect(() => {
    if (!activeKey) return;
    views.current.set(activeKey, { content: props.children, conversationId: props.conversationId });
    recency.current = [...recency.current.filter((key) => key !== activeKey), activeKey];
    if (views.current.size > retainedConversationDomSlotLimit) {
      // 淘汰最久未访问且既非当前页也非正在载出的槽位。
      const evictIndex = recency.current.findIndex((key) => key !== activeKey && key !== exitingKey);
      if (evictIndex >= 0) {
        const [evictedKey] = recency.current.splice(evictIndex, 1);
        if (evictedKey) {
          views.current.delete(evictedKey);
          refreshViews((revision) => revision + 1);
        }
      }
    }
  }, [activeKey, props.conversationId, props.children, exitingKey]);

  /** 新目标在当前提交中直接显示，已有页面保持原有 React 身份；未驻留的悬停预挂槽追加在末尾并在点击命中时原地转正。 */
  const keys = [...views.current.keys()];
  if (activeKey && !views.current.has(activeKey)) keys.push(activeKey);
  const premountKey = props.premount && props.premount.key !== activeKey && !views.current.has(props.premount.key) ? props.premount.key : null;
  if (premountKey) keys.push(premountKey);
  return (
    <div className="conversation-workspace-cache">
      {keys.map((key) => {
        const isPremount = key === premountKey;
        const visibility: RetainedViewVisibility = key === activeKey ? 'visible' : key === exitingKey ? 'exiting' : 'hidden';
        const stored = views.current.get(key);
        return (
          <RetainedConversationView
            key={key}
            slotKey={key}
            conversationId={key === activeKey ? props.conversationId : isPremount ? props.premount?.conversationId : stored?.conversationId}
            visibility={visibility}
            switched={transition.switched}
            onExitEnd={finishExit}
          >
            {key === activeKey ? props.children : isPremount ? props.premount?.content : stored?.content}
          </RetainedConversationView>
        );
      })}
      {!activeKey ? (
        <div key="transient-conversation" className="conversation-workspace-slot" data-visibility="visible" data-switched={transition.switched || undefined}>
          <ConversationVisibilityContext.Provider value={true}>{props.children}</ConversationVisibilityContext.Provider>
        </div>
      ) : null}
    </div>
  );
}

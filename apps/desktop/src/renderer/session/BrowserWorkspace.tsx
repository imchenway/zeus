import { nativeViewportOccluded, nativeViewportOverlaysChanged, nativeViewportPopoverSelector, waitForNativeViewportSidecarEnter } from '../ui/nativeViewport.js';
import { platformShortcutLabel } from '../platform.js';
import { createPortal } from 'react-dom';
import { memo, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { ArrowLeftIcon as ArrowLeft } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { ArrowRightIcon as ArrowRight } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { ArrowUpIcon as ArrowUp } from '@phosphor-icons/react/dist/csr/ArrowUp';
import { ArrowDownIcon as ArrowDown } from '@phosphor-icons/react/dist/csr/ArrowDown';
import { ArrowsClockwiseIcon as ArrowsClockwise } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { ArrowsInSimpleIcon as ArrowsInSimple } from '@phosphor-icons/react/dist/csr/ArrowsInSimple';
import { ArrowsOutSimpleIcon as ArrowsOutSimple } from '@phosphor-icons/react/dist/csr/ArrowsOutSimple';
import { BellIcon as Bell } from '@phosphor-icons/react/dist/csr/Bell';
import { ChatCircleIcon as ChatCircle } from '@phosphor-icons/react/dist/csr/ChatCircle';
import { CrosshairSimpleIcon as CrosshairSimple } from '@phosphor-icons/react/dist/csr/CrosshairSimple';
import { DotsThreeVerticalIcon as DotsThreeVertical } from '@phosphor-icons/react/dist/csr/DotsThreeVertical';
import { DownloadSimpleIcon as DownloadSimple } from '@phosphor-icons/react/dist/csr/DownloadSimple';
import { GlobeSimpleIcon as GlobeSimple } from '@phosphor-icons/react/dist/csr/GlobeSimple';
import { PlusIcon as Plus } from '@phosphor-icons/react/dist/csr/Plus';
import { PuzzlePieceIcon as PuzzlePiece } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import { ShieldIcon as Shield } from '@phosphor-icons/react/dist/csr/Shield';
import { SidebarSimpleIcon as SidebarSimple } from '@phosphor-icons/react/dist/csr/SidebarSimple';
import { StopIcon as Stop } from '@phosphor-icons/react/dist/csr/Stop';
import { TrashIcon as Trash } from '@phosphor-icons/react/dist/csr/Trash';
import { TranslateIcon as Translate } from '@phosphor-icons/react/dist/csr/Translate';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { KeyIcon as Key } from '@phosphor-icons/react/dist/csr/Key';
import type { ZeusBrowserCommand, ZeusBrowserConversationSnapshot, ZeusBrowserEvent, ZeusBrowserNativePage, ZeusBrowserPreparedSubmission, ZeusBrowserTabAutomation } from '@zeus/shared';
import { modelSetupRequestedEvent, VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { Form } from '../ui/Form.js';
import { Button } from '../ui/Button.js';
import { MenuSurface } from '../ui/MenuSurface.js';
import { ModelProviderBadge, modelProviderMenuIcons, useModelProviderAppearanceQuery } from '../modelProviderAppearance.js';
import { BrowserDownloadsPanel } from './BrowserDownloadsPanel.js';
import { ConversationVisibilityContext } from './ConversationWorkspaceCache.js';

/** 进程内内置浏览器快照镜像上限，避免长期运行无限增长。 */
const BROWSER_SNAPSHOT_CACHE_LIMIT = 48;
/** 按真实会话编号保存最近内置浏览器快照，供冷切首帧同步判断分栏并免等首轮 IPC。 */
const browserSnapshotCache = new Map<string, ZeusBrowserConversationSnapshot>();
/** 同会话并发预取去重表。 */
const browserSnapshotInFlight = new Map<string, Promise<ZeusBrowserConversationSnapshot | null>>();
let browserSnapshotMirrorInstalled = false;

/** 懒订阅全局浏览器快照推送，持续保持内存镜像最新。 */
function ensureBrowserSnapshotMirror(): void {
  if (browserSnapshotMirrorInstalled || typeof window === 'undefined' || !window.zeus?.onBrowserEvent) return;
  browserSnapshotMirrorInstalled = true;
  window.zeus.onBrowserEvent((event) => {
    if (event.type === 'snapshot') rememberBrowserSnapshot(event.snapshot);
  });
}

/** 写入或刷新会话内置浏览器快照镜像。 */
export function rememberBrowserSnapshot(snapshot: ZeusBrowserConversationSnapshot): void {
  browserSnapshotCache.delete(snapshot.conversationId);
  browserSnapshotCache.set(snapshot.conversationId, snapshot);
  while (browserSnapshotCache.size > BROWSER_SNAPSHOT_CACHE_LIMIT) {
    const oldest = browserSnapshotCache.keys().next().value;
    if (oldest === undefined) break;
    browserSnapshotCache.delete(oldest);
  }
}

/** 关闭会话浏览器后清除缓存镜像，防止切换回来误判为仍打开。 */
export function forgetBrowserSnapshot(conversationId: string): void {
  browserSnapshotCache.delete(conversationId);
}

/** 同步读取当前会话已知的内置浏览器快照。 */
export function readCachedBrowserSnapshot(conversationId: string | undefined): ZeusBrowserConversationSnapshot | null {
  ensureBrowserSnapshotMirror();
  return conversationId ? (browserSnapshotCache.get(conversationId) ?? null) : null;
}

/** 悬停或后台预热内置浏览器快照，让冷切首帧免等 IPC 往返。 */
export function preloadBrowserSnapshot(conversationId: string): Promise<ZeusBrowserConversationSnapshot | null> {
  ensureBrowserSnapshotMirror();
  const bridge = typeof window !== 'undefined' ? window.zeus : undefined;
  if (!bridge?.getBrowserSnapshot) return Promise.resolve(null);
  const existing = browserSnapshotInFlight.get(conversationId);
  if (existing) return existing;
  const request = bridge
    .getBrowserSnapshot(conversationId)
    .then((snapshot) => {
      if (snapshot) rememberBrowserSnapshot(snapshot);
      return snapshot ?? null;
    })
    .catch(() => null)
    .finally(() => {
      if (browserSnapshotInFlight.get(conversationId) === request) browserSnapshotInFlight.delete(conversationId);
    });
  browserSnapshotInFlight.set(conversationId, request);
  return request;
}

/** 读取槽位入场动画的纵向位移（像素），避免首帧挂载原生视图因 5px 进场位移产生二次跳动。 */
function readSlotTranslateY(viewport: HTMLElement): number {
  const slot = viewport.closest<HTMLElement>('.conversation-workspace-slot');
  if (!slot || typeof DOMMatrixReadOnly === 'undefined') return 0;
  const transform = viewport.ownerDocument.defaultView?.getComputedStyle(slot).transform;
  if (!transform || transform === 'none') return 0;
  try {
    const offset = new DOMMatrixReadOnly(transform).m42;
    return Number.isFinite(offset) ? offset : 0;
  } catch {
    return 0;
  }
}

/** 浏览器正文保持原生视图，标签栏可挂到会话顶栏。 */
interface BrowserWorkspaceProps {
  /** 会话顶栏的固定挂载位置；独立预览时直接显示在正文上方。 */
  toolbarHost?: HTMLElement | null;
  conversationId: string;
  initialSnapshot?: ZeusBrowserConversationSnapshot | null;
  language: 'zh-CN' | 'en-US';
  disabled?: boolean;
  expanded?: boolean;
  /** 窄窗口自动全宽，避免提供点击后没有变化的分栏操作。 */
  canSplit?: boolean;
  /** 关闭分栏前由宿主触发，将当前原生网页冻结为静态快照供滑出动画使用。 */
  prepareCloseRef?: RefObject<(() => Promise<void>) | null>;
  onClose: () => void;
  onToggleExpanded: () => void;
  onResetSize: () => void;
  onStageComments: (prepared: ZeusBrowserPreparedSubmission) => void | Promise<void>;
  /** 点击地址栏停止按钮时联动中断对应自动化轮次或操作代理。 */
  onStopAutomation?: (turnId?: string) => void | Promise<void>;
}

/** 浏览器工具栏的中英文文案。 */
const copy = {
  'zh-CN': {
    title: '内置浏览器',
    address: '搜索或输入网址',
    stop: '停止加载',
    splitUnavailable: '窗口较窄，已自动全宽显示',
    newTab: '新建标签',
    back: '后退',
    forward: '前进',
    reload: '重新加载',
    annotate: '评论',
    translate: '中英对照',
    translating: '正在翻译 · 点击恢复原文',
    restoreOriginal: '恢复原文',
    retryTranslation: '翻译失败 · 点击重试',
    annotatingMode: '正在评论',
    annotating: (url: string) => `正在评论 · ${url}`,
    comments: '评论',
    stage: '添加到输入框',
    staging: '正在添加',
    noComments: '当前页面还没有未发送评论。',
    commentHelp: '点击元素、选择文本或拖选区域，然后保存评论。',
    delete: '删除评论',
    clear: '清空当前页面评论',
    clearConfirm: '确定清空当前页面的全部未发送评论吗？',
    exit: '退出评论模式',
    focusNext: '定位下一条评论',
    showComments: '显示评论列表',
    hideComments: '隐藏评论列表',
    notificationPermission: '通知权限',
    webPermission: '网页权限',
    closeTab: '关闭标签',
    close: '关闭浏览器',
    expand: '展开浏览器',
    collapse: '恢复左右分栏',
    more: '更多浏览器操作',
    find: '在页面中查找',
    findPrevious: '上一个匹配',
    findNext: '下一个匹配',
    closeFind: '关闭查找',
    unavailable: '此处无法使用内置浏览器。',
    loading: '正在打开内置浏览器…',
    loadFailed: '浏览器状态加载失败。',
    stageFailed: '无法将评论添加到输入框，你仍可在浏览器中查看和编辑这些评论。',
    stopAutomation: '停止操作',
    backgroundAutomation: (title: string) => `Zeus 正在后台操作「${title}」`,
    jumpToAutomationTab: '查看该标签',
  },
  'en-US': {
    title: 'Built-in browser',
    address: 'Search or enter a URL',
    stop: 'Stop loading',
    splitUnavailable: 'This window is too narrow for split view',
    newTab: 'New tab',
    back: 'Back',
    forward: 'Forward',
    reload: 'Reload',
    annotate: 'Comment',
    translate: 'Translate to Chinese',
    translating: 'Translating · Click to restore original',
    restoreOriginal: 'Restore original',
    retryTranslation: 'Translation failed · Click to retry',
    annotatingMode: 'Annotating',
    annotating: (url: string) => `Annotating · ${url}`,
    comments: 'Comments',
    stage: 'Add to input',
    staging: 'Staging',
    noComments: 'This page has no unsent comments.',
    commentHelp: 'Click an element, select text, or drag an area, then save the comment.',
    delete: 'Delete comment',
    clear: 'Clear page comments',
    clearConfirm: 'Clear all unsent comments on this page?',
    exit: 'Exit comment mode',
    focusNext: 'Focus next comment',
    showComments: 'Show comments',
    hideComments: 'Hide comments',
    notificationPermission: 'Notifications',
    webPermission: 'Site permission',
    closeTab: 'Close tab',
    close: 'Close browser',
    expand: 'Expand browser',
    collapse: 'Restore split view',
    more: 'More browser actions',
    find: 'Find on page',
    findPrevious: 'Previous match',
    findNext: 'Next match',
    closeFind: 'Close find',
    unavailable: 'The built-in browser is unavailable here.',
    loading: 'Opening the built-in browser…',
    loadFailed: 'The browser state could not be loaded.',
    stageFailed: 'The comments could not be added to the composer. You can still view and edit them in the browser.',
    stopAutomation: 'Stop automation',
    backgroundAutomation: (title: string) => `Zeus is operating “${title}” in the background`,
    jumpToAutomationTab: 'Switch to tab',
  },
} as const;

/** 同步会话标签与原生网页，最后一个标签关闭时退出浏览器工作面。 */
export const BrowserWorkspace = memo(function BrowserWorkspace(props: BrowserWorkspaceProps) {
  const labels = copy[props.language];
  const providerQuery = useModelProviderAppearanceQuery();
  /** BrowserOS 直接打开 Chromium 原生管理页。 */
  const nativeBrowser = Boolean(window.zeus?.openNativeBrowserPage);
  const chinese = props.language === 'zh-CN';
  const downloadsLabel = chinese ? '下载' : 'Downloads';
  const extensionsLabel = chinese ? '扩展程序' : 'Extensions';
  /** 下载开关和列表配对，关闭时归还键盘焦点。 */
  const downloadsPanelId = useId();
  const downloadsTrigger = useRef<HTMLButtonElement>(null);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  /** 原生扩展菜单跟随工具栏按钮定位。 */
  const [extensionsAnchor, setExtensionsAnchor] = useState<{ left: number; top: number; button: HTMLButtonElement } | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  /** 标签横向溢出时始终将当前标签带回可见区域。 */
  /** 保留槽位位于后台时隐藏原生网页并断开全局浮层监听，避免切换会话触发无用截屏。 */
  const retainedVisible = useContext(ConversationVisibilityContext);
  const activeTabElementRef = useRef<HTMLDivElement | null>(null);
  const focusCursorRef = useRef(0);
  const closedTabIdsRef = useRef(new Set<string>());
  const stageRef = useRef(props.onStageComments);
  stageRef.current = props.onStageComments;
  /** 事件始终使用最新关闭回调，不因父界面刷新而重新订阅或打开标签。 */
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;
  const stopAutomationRef = useRef(props.onStopAutomation);
  stopAutomationRef.current = props.onStopAutomation;
  const [stoppingAutomation, setStoppingAutomation] = useState(false);
  const [snapshot, setSnapshot] = useState<ZeusBrowserConversationSnapshot | null>(() => {
    const initial = props.initialSnapshot?.conversationId === props.conversationId ? props.initialSnapshot : readCachedBrowserSnapshot(props.conversationId);
    return initial;
  });
  const [address, setAddress] = useState('');
  const [addressFocused, setAddressFocused] = useState(false);
  /** 地址输入框接收权限入口消失后的键盘焦点。 */
  const addressInputRef = useRef<HTMLInputElement>(null);
  /** 当前权限入口同时是原生小窗的定位锚点。 */
  const permissionTrigger = useRef<HTMLButtonElement>(null);
  /** 通知在用户主动选择后展开，设备权限可直接展示。 */
  const [openedPermissionId, setOpenedPermissionId] = useState<string | null>(null);
  /** 手动打开的入口移除后把焦点交回地址输入框。 */
  const permissionFocus = useRef<string | null>(null);
  /** 权限变化触发布局更新时保留已经挂载的网页。 */
  const permissionPromptRef = useRef<{ requestId: string; focus: boolean } | null>(null);
  const applyLayoutRef = useRef<(() => void) | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  /** 查找栏占用真实高度，避免原生网页盖住输入框。 */
  const [findOpen, setFindOpen] = useState(false);
  /** 查询仅在用户提交时执行，避免每个字符产生跨进程写入。 */
  const [findText, setFindText] = useState('');
  /** 打开查找后将键盘焦点交给输入框。 */
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const [staging, setStaging] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** 原生网页为浮层或关闭滑出让位时，保留当前标签的无交互画面。 */
  const [viewportPreview, setViewportPreview] = useState<{ tabId: string; imageUrl: string } | null>(null);
  const viewportPreviewRef = useRef<{ tabId: string; imageUrl: string } | null>(null);
  viewportPreviewRef.current = viewportPreview;
  const activeTab = snapshot?.tabs.find((tab) => tab.id === snapshot.activeTabId) ?? null;
  const activeAutomation = activeTab?.automation ?? null;
  const backgroundAutomationTab = !activeAutomation ? (snapshot?.tabs.find((tab) => tab.id !== activeTab?.id && Boolean(tab.automation)) ?? null) : null;
  const downloads = snapshot?.downloads ?? [];
  const hasActiveDownloads = downloads.some((download) => download.state === 'downloading');
  const draftComments = activeTab?.comments.filter((comment) => comment.status === 'draft') ?? [];
  /** 一次展示当前标签的一项请求，主动展开的请求先完成。 */
  const pendingPermissions = snapshot?.pendingApprovals.filter((request) => request.tabId === activeTab?.id) ?? [];
  const permission = pendingPermissions.find((request) => request.id === openedPermissionId) ?? pendingPermissions.find((request) => request.permission !== 'notifications') ?? pendingPermissions[0];
  const notificationPermission = permission?.permission === 'notifications';
  const permissionLabel = notificationPermission ? labels.notificationPermission : labels.webPermission;
  /** 批注工具栏没有地址栏，待处理请求在正常工具栏恢复后展示。 */
  const annotationToolbar = Boolean(activeTab?.annotationMode && draftComments.length);
  const permissionPromptId = !annotationToolbar && permission && (!notificationPermission || permission.id === openedPermissionId) ? permission.id : null;
  const focusPermissionPrompt = Boolean(permissionPromptId && openedPermissionId === permissionPromptId);

  useEffect(() => {
    if (findOpen) findInputRef.current?.focus();
  }, [findOpen, activeTab?.id]);

  useEffect(() => {
    activeTabElementRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTab?.id, props.toolbarHost]);

  useEffect(() => {
    let active = true;
    /** 实时下载和标签状态优先于订阅开始前的补读。 */
    let snapshotReceived = false;
    const bridge = window.zeus;
    if (!bridge?.getBrowserSnapshot || !bridge.openBrowserTab || !bridge.onBrowserEvent) {
      setError(labels.unavailable);
      return;
    }
    const handleEvent = (event: ZeusBrowserEvent): void => {
      if (!active) return;
      if (event.type === 'snapshot' && event.snapshot.conversationId === props.conversationId) {
        snapshotReceived = true;
        rememberBrowserSnapshot(event.snapshot);
        if (event.snapshot.tabs.length === 0) {
          // 工具关闭最后一个标签与手动关闭一致；迟到的初始化结果不得重新打开工作面。
          active = false;
          closeRef.current();
          return;
        }
        setSnapshot(event.snapshot);
      } else if (event.type === 'error' && event.conversationId === props.conversationId) {
        setError(event.message);
      }
    };
    const unsubscribe = bridge.onBrowserEvent(handleEvent);
    void bridge
      .getBrowserSnapshot(props.conversationId)
      .then(async (current) => {
        if (!active || snapshotReceived) return;
        const resolved = current.tabs.length ? current : await bridge.openBrowserTab!({ conversationId: props.conversationId });
        rememberBrowserSnapshot(resolved);
        if (active && !snapshotReceived) setSnapshot(resolved);
      })
      .catch((loadError) => {
        if (active) setError(loadError instanceof Error ? loadError : labels.loadFailed);
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [labels.loadFailed, labels.unavailable, props.conversationId]);

  useEffect(() => {
    if (!activeTab) return;
    setAddress(activeTab.url === 'about:blank' ? '' : activeTab.url);
  }, [activeTab?.id, activeTab?.url]);

  useEffect(() => {
    if (!retainedVisible) return;
    const tabId = activeTab?.id;
    const annotationMode = activeTab?.annotationMode;
    const handleShortcut = (event: KeyboardEvent): void => {
      // 保留挂载但暂时隐藏的会话浏览器不接管快捷键。
      if (viewportRef.current?.closest('[hidden], [inert], [data-tool-covered="true"]')) return;
      if (!tabId || !window.zeus?.runBrowserCommand || !(event.metaKey || event.ctrlKey) || event.key !== '.') return;
      event.preventDefault();
      void window.zeus
        .runBrowserCommand({
          conversationId: props.conversationId,
          tabId,
          command: { action: 'set_annotation_mode', enabled: !annotationMode },
        })
        .then(setSnapshot)
        .catch(setError);
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [activeTab?.annotationMode, activeTab?.id, props.conversationId, retainedVisible]);

  useEffect(() => {
    if (!retainedVisible) return;
    const tabId = activeTab?.id;
    const bridge = window.zeus;
    if (!tabId || !bridge?.onNativeCloseActiveContextTab) return;
    return bridge.onNativeCloseActiveContextTab((owner) => {
      if (owner && owner !== props.conversationId) return;
      if (!viewportRef.current?.getClientRects().length || viewportRef.current.closest('[hidden], [inert], [data-tool-covered="true"]')) return;
      void closeTab(tabId);
    });
  }, [activeTab?.id, props.conversationId, retainedVisible, snapshot?.tabs.length]);

  useEffect(() => {
    const targetRef = props.prepareCloseRef;
    if (!targetRef) return;
    targetRef.current = async () => {
      const bridge = window.zeus;
      const viewport = viewportRef.current;
      const tabId = activeTab?.id;
      if (!bridge?.setBrowserLayout || !viewport || !tabId || closedTabIdsRef.current.has(tabId)) return;
      if (viewportPreviewRef.current?.tabId === tabId) return;
      const rect = viewport.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0 || nativeViewportOccluded(viewport, document.querySelectorAll<HTMLElement>(nativeViewportPopoverSelector))) return;
      const result = await bridge
        .setBrowserLayout({
          conversationId: props.conversationId,
          tabId,
          visible: true,
          capturePreview: true,
          bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        })
        .catch(() => null);
      const imageUrl = result?.previewImageUrl;
      if (!imageUrl || closedTabIdsRef.current.has(tabId)) return;
      // 先完成图片解码再提交 DOM，避免卸载原生视图后首帧闪白。
      const image = new Image();
      image.src = imageUrl;
      await image.decode().catch(() => undefined);
      if (closedTabIdsRef.current.has(tabId)) return;
      const preview = { tabId, imageUrl };
      viewportPreviewRef.current = preview;
      setViewportPreview(preview);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    };
    return () => {
      targetRef.current = null;
    };
  }, [activeTab?.id, props.conversationId, props.prepareCloseRef]);

  useLayoutEffect(() => {
    // 沿用当前标签的原生布局通道，隐藏期间保留网页实例与页面状态。
    const bridge = window.zeus;
    // 原生网页在应用界面中的布局占位节点。
    const viewport = viewportRef.current;
    // 本次布局订阅只服务于当前标签，切换时由清理函数解除。
    const tabId = activeTab?.id;
    if (!bridge?.setBrowserLayout || !viewport || !tabId || !retainedVisible) return;
    // 只保留最新一帧的显示请求，弹窗出现时立即取消。
    let frame = 0;
    /** 旧标签或旧布局订阅返回的截图不能写入当前工作面。 */
    let disposed = false;
    /** 过滤重复布局同步，避免属性变化但区域未变时多余跨进程调用。 */
    let lastLayoutKey = '';
    // 只订阅存活浮层的尺寸，移除后解除观察。
    const popovers = new Set<HTMLElement>();
    /** 与其他原生预览统一处理前台浮层的遮挡。 */
    const isSuspended = (): boolean => nativeViewportOccluded(viewport, popovers);
    const cancelPendingFrames = (): void => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    // 每次提交都重新读取弹窗状态和尺寸，避免延迟回调把网页重新盖到弹窗上。
    const syncLayout = (): void => {
      if (closedTabIdsRef.current.has(tabId)) return;
      // 恢复时使用当前布局，保持弹窗期间缩放后的网页位置正确。
      const rect = viewport.getBoundingClientRect();
      /** 零尺寸及被浮层遮挡的网页继续立即隐藏。 */
      const visible = !isSuspended() && rect.width > 0 && rect.height > 0;
      if (
        visible &&
        waitForNativeViewportSidecarEnter(viewport, () => {
          if (!disposed) apply();
        })
      ) {
        return;
      }
      /** 同一轮布局提交网页和权限锚点，浮窗不参与网页尺寸测量；抵消槽位入场 5px 位移避免落定跳动。 */
      const permissionPrompt = permissionPromptRef.current;
      const anchor = visible && permissionPrompt ? permissionTrigger.current?.getBoundingClientRect() : null;
      const slotOffsetY = visible ? readSlotTranslateY(viewport) : 0;
      const bounds = { x: rect.x, y: rect.y - slotOffsetY, width: rect.width, height: rect.height };
      const layoutKey = JSON.stringify({
        visible,
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height),
        permissionPrompt: permissionPrompt && anchor ? { ...permissionPrompt, x: Math.round(anchor.x), y: Math.round(anchor.y) } : null,
      });
      if (lastLayoutKey === layoutKey) return;
      lastLayoutKey = layoutKey;
      void bridge.setBrowserLayout!({
        conversationId: props.conversationId,
        tabId,
        // 无剩余空间时隐藏原生网页，不能把零高区域归一化为可见窗口。
        visible,
        capturePreview: !visible && viewportPreviewRef.current?.tabId !== tabId && rect.width > 0 && rect.height > 0,
        bounds,
        ...(permissionPrompt && anchor ? { permissionPrompt: { ...permissionPrompt, anchor: { x: anchor.x, y: anchor.y, width: anchor.width, height: anchor.height } } } : {}),
      })
        .then((result) => {
          if (disposed) return;
          if (!result.applied) lastLayoutKey = '';
          if (visible && result.applied && !isSuspended()) {
            viewportPreviewRef.current = null;
            setViewportPreview(null);
          } else if (result.previewImageUrl && isSuspended()) {
            const preview = { tabId, imageUrl: result.previewImageUrl };
            viewportPreviewRef.current = preview;
            setViewportPreview(preview);
          }
        })
        .catch((layoutError) => {
          if (!disposed) {
            lastLayoutKey = '';
            setError(layoutError);
          }
        });
    };
    // 隐藏立即提交；切入首帧等一帧提交目标 DOM 后即发起原生挂载，减少切页黑框时长。
    const apply = (): void => {
      cancelPendingFrames();
      if (isSuspended()) syncLayout();
      else frame = requestAnimationFrame(syncLayout);
    };
    // 占位区尺寸变化继续复用同一布局入口。
    const observer = new ResizeObserver(apply);
    observer.observe(viewport);
    // 同步菜单的尺寸订阅，搜索结果变化后重新判断是否覆盖网页。
    const observePopovers = (): void => {
      for (const surface of popovers) {
        if (surface.isConnected) continue;
        observer.unobserve(surface);
        popovers.delete(surface);
      }
      for (const surface of document.querySelectorAll<HTMLElement>(nativeViewportPopoverSelector)) {
        if (popovers.has(surface)) continue;
        popovers.add(surface);
        observer.observe(surface);
      }
    };
    // 下拉可挂在应用内部；只处理浮层增删和自身状态变化，不随正文更新提交原生布局。
    const overlayObserver = new MutationObserver((records) => {
      // 普通文本、图标和输入内容的变化不影响原生视图的覆盖关系。
      if (!nativeViewportOverlaysChanged(records, viewport)) return;
      observePopovers();
      apply();
    });
    overlayObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'hidden', 'inert', 'data-motion-state'] });
    observePopovers();
    // 槽位入场位移动画结束后补校一次原生边界，消除入场位移期间的像素偏差。
    const slot = viewport.closest<HTMLElement>('.conversation-workspace-slot');
    const handleSlotAnimationEnd = (event: AnimationEvent): void => {
      if (event.target === slot) apply();
    };
    slot?.addEventListener('animationend', handleSlotAnimationEnd);
    window.addEventListener('resize', apply);
    applyLayoutRef.current = apply;
    apply();
    return () => {
      disposed = true;
      cancelPendingFrames();
      observer.disconnect();
      overlayObserver.disconnect();
      slot?.removeEventListener('animationend', handleSlotAnimationEnd);
      window.removeEventListener('resize', apply);
      applyLayoutRef.current = null;
      if (closedTabIdsRef.current.has(tabId)) return;
      const rect = viewport.getBoundingClientRect();
      void bridge
        .setBrowserLayout?.({
          conversationId: props.conversationId,
          tabId,
          visible: false,
          bounds: { x: rect.x, y: rect.y, width: Math.max(1, rect.width), height: Math.max(1, rect.height) },
        })
        .catch(() => undefined);
    };
  }, [activeTab?.id, commentsOpen, props.conversationId, retainedVisible]);

  useLayoutEffect(() => {
    permissionPromptRef.current = permissionPromptId ? { requestId: permissionPromptId, focus: focusPermissionPrompt } : null;
    applyLayoutRef.current?.();
  }, [focusPermissionPrompt, permissionPromptId]);

  useLayoutEffect(() => {
    const previous = permissionFocus.current;
    if (!previous || snapshot?.pendingApprovals.some((request) => request.id === previous)) return;
    permissionFocus.current = null;
    if (document.hasFocus() && document.activeElement === document.body) addressInputRef.current?.focus();
  }, [snapshot?.pendingApprovals]);

  /** 使用系统菜单覆盖网页；动作继续复用已有命令和分栏状态。 */
  async function openMoreMenu(trigger: HTMLButtonElement): Promise<void> {
    if (moreOpen || !activeTab) return;
    /** 接入弹窗打开后由弹窗管理焦点。 */
    let openedSetup = false;
    setMoreOpen(true);
    try {
      // 原生菜单使用同一份已保存外观，首次打开时复用在途读取。
      const providers = await providerQuery?.load().catch(() => providerQuery.getSnapshot().value);
      const providerIcons = await modelProviderMenuIcons(providers ?? new Map());
      const rect = trigger.getBoundingClientRect();
      const action = await window.zeus!.showBrowserMenu({
        x: rect.left,
        y: rect.bottom,
        conversationId: props.conversationId,
        tabId: activeTab.id,
        language: props.language,
        canSplit: props.canSplit !== false,
        expanded: Boolean(props.expanded),
        providerIcons,
      });
      if (action && typeof action === 'object') await command(action);
      else if (action === 'new_tab') await addTab();
      else if (action === 'close_tab') await closeTab(activeTab.id);
      else if (action === 'close_other_tabs') {
        for (const tab of snapshot?.tabs ?? []) {
          if (tab.id !== activeTab.id) await closeTab(tab.id);
        }
      } else if (action === 'find') {
        setFindOpen(true);
        requestAnimationFrame(() => findInputRef.current?.focus());
      } else if (action === 'toggle_expanded') props.onToggleExpanded();
      else if (action === 'reset_size') props.onResetSize();
      else if (action === 'close') props.onClose();
      else if (action === 'translation_login') {
        openedSetup = true;
        window.dispatchEvent(new CustomEvent(modelSetupRequestedEvent, { detail: { browserStep: 'codex' } }));
      } else if (action) await command({ action });
    } catch (menuError) {
      setError(menuError);
    } finally {
      setMoreOpen(false);
      if (!openedSetup && trigger.isConnected) trigger.focus();
    }
  }

  /** 收起查找时清理当前页面的搜索高亮。 */
  async function closeFind(): Promise<void> {
    setFindOpen(false);
    await command({ action: 'stop_find' });
  }

  async function command(commandValue: ZeusBrowserCommand): Promise<void> {
    if (!activeTab || !window.zeus?.runBrowserCommand) return;
    setError(null);
    try {
      setSnapshot(
        await window.zeus.runBrowserCommand({
          conversationId: props.conversationId,
          tabId: activeTab.id,
          command: commandValue,
        }),
      );
    } catch (commandError) {
      setError(commandError);
    }
  }

  /** 收起下载面板后，把焦点交回原工具栏按钮。 */
  function closeDownloads(): void {
    setDownloadsOpen(false);
    downloadsTrigger.current?.focus();
  }

  /** 只在 Chromium 宿主中调用原生路径，失败时显示现有错误提示。 */
  async function openNativePage(page: ZeusBrowserNativePage): Promise<void> {
    setExtensionsAnchor(null);
    setError(null);
    try {
      if (!(await window.zeus?.openNativeBrowserPage?.(page))) {
        throw new Error(chinese ? '无法打开浏览器管理页。' : 'Could not open the browser page.');
      }
    } catch (pageError) {
      setError(pageError);
    }
  }

  async function navigate(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (address.trim()) await command({ action: 'navigate', url: address });
  }

  async function activateTab(tabId: string): Promise<void> {
    try {
      if (window.zeus?.activateBrowserTab) setSnapshot(await window.zeus.activateBrowserTab({ conversationId: props.conversationId, tabId }));
    } catch (activationError) {
      setError(activationError);
    }
  }

  async function addTab(): Promise<void> {
    try {
      if (window.zeus?.openBrowserTab) setSnapshot(await window.zeus.openBrowserTab({ conversationId: props.conversationId }));
    } catch (openError) {
      setError(openError);
    }
  }

  async function closeTab(tabId: string): Promise<void> {
    if (!window.zeus?.closeBrowserTab || closedTabIdsRef.current.has(tabId)) return;
    /** 最后一个网页由分栏关闭流程释放，先缩完原生视区再关闭标签。 */
    if (snapshot?.tabs.length === 1 && snapshot.tabs[0]?.id === tabId) {
      closeRef.current();
      return;
    }
    closedTabIdsRef.current.add(tabId);
    let next: ZeusBrowserConversationSnapshot;
    try {
      next = await window.zeus.closeBrowserTab({ conversationId: props.conversationId, tabId });
    } catch (closeError) {
      closedTabIdsRef.current.delete(tabId);
      setError(closeError);
      return;
    }
    if (next.tabs.length === 0) {
      closeRef.current();
      return;
    }
    setSnapshot(next);
  }

  async function stageComments(): Promise<void> {
    if (!activeTab || !window.zeus?.prepareBrowserComments || staging || props.disabled || draftComments.length === 0) return;
    setStaging(true);
    setError(null);
    try {
      const prepared = await window.zeus.prepareBrowserComments({
        conversationId: props.conversationId,
        tabId: activeTab.id,
      });
      await stageRef.current(prepared);
    } catch (stageError) {
      setError(stageError instanceof Error ? stageError : labels.stageFailed);
    } finally {
      setStaging(false);
    }
  }

  async function clearComments(): Promise<void> {
    if (!draftComments.length || !window.confirm(labels.clearConfirm)) return;
    setCommentsOpen(false);
    await command({ action: 'clear_comments' });
  }

  async function focusNextComment(): Promise<void> {
    if (!draftComments.length) return;
    const comment = draftComments[focusCursorRef.current % draftComments.length];
    focusCursorRef.current = (focusCursorRef.current + 1) % draftComments.length;
    if (comment) await command({ action: 'focus_comment', commentId: comment.id });
  }

  /** 先立即撤销当前标签控制会话，再联动中断操作代理或主会话活跃轮次。 */
  async function stopAutomation(): Promise<void> {
    if (!activeTab?.automation || stoppingAutomation) return;
    const turnId = activeTab.automation.turnId;
    setStoppingAutomation(true);
    try {
      await command({ action: 'stop_automation' });
      await stopAutomationRef.current?.(turnId);
    } catch (stopError) {
      setError(stopError);
    } finally {
      setStoppingAutomation(false);
    }
  }

  if (!snapshot || !activeTab) {
    return (
      <section className="browser-workspace browser-workspace-loading" data-loading={!error || undefined} aria-label={labels.title}>
        {!error ? (
          <span className="browser-workspace-loading-symbol" aria-hidden="true">
            <GlobeSimple weight="regular" />
          </span>
        ) : null}
        <p>{error ? <VisibleApplicationError error={error} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} /> : labels.loading}</p>
      </section>
    );
  }

  /** 标签由浏览器自身管理，移到顶栏后仍复用原有切换和关闭动作。 */
  const tabStrip = (
    <div className="browser-tab-strip">
      <div className="browser-tabs zeus-workspace-tabs" role="tablist" aria-label={labels.title}>
        {snapshot.tabs.map((tab, index) => (
          <div key={tab.id} ref={tab.id === snapshot.activeTabId ? activeTabElementRef : undefined} className="zeus-workspace-tab-shell" data-active={tab.id === snapshot.activeTabId || undefined}>
            <Button
              unstyled
              type="button"
              role="tab"
              data-icon-tooltip={tab.url}
              aria-selected={tab.id === snapshot.activeTabId}
              tabIndex={tab.id === snapshot.activeTabId ? 0 : -1}
              className="zeus-workspace-tab"
              onClick={() => activateTab(tab.id)}
              onKeyDown={(event) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                /** 与文件和终端标签保持相同的键盘切换方式。 */
                const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? snapshot.tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + snapshot.tabs.length) % snapshot.tabs.length;
                void activateTab(snapshot.tabs[nextIndex]!.id);
                event.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]?.focus();
              }}
            >
              {tab.automation ? (
                <span className="browser-tab-agent-dot" data-tone={tab.automation.phase === 'attention' ? 'warn' : undefined} aria-hidden="true" />
              ) : (
                <GlobeSimple aria-hidden="true" weight="regular" />
              )}
              <span>{tab.url === 'about:blank' ? labels.newTab : tab.title || tab.url}</span>
              {tab.loading ? <span className="browser-tab-loading" aria-hidden="true" /> : null}
            </Button>
            <Button unstyled type="button" className="zeus-workspace-tab-close" aria-label={`${labels.closeTab}: ${tab.title || tab.url}`} data-icon-tooltip={labels.closeTab} onClick={() => closeTab(tab.id)}>
              <X size={14} aria-hidden="true" weight="regular" />
            </Button>
          </div>
        ))}
      </div>
      <Button unstyled type="button" className="browser-new-tab" aria-label={labels.newTab} data-icon-tooltip={labels.newTab} onClick={() => addTab()}>
        <Plus aria-hidden="true" weight="bold" />
      </Button>
      <span className="browser-tab-strip-spacer" aria-hidden="true" />
      <span className="browser-view-actions">
        <Button
          unstyled
          type="button"
          disabled={props.canSplit === false}
          aria-label={props.expanded ? labels.collapse : labels.expand}
          data-icon-tooltip={props.canSplit === false ? labels.splitUnavailable : props.expanded ? labels.collapse : labels.expand}
          onClick={props.onToggleExpanded}
        >
          {props.expanded ? <ArrowsInSimple aria-hidden="true" weight="regular" /> : <ArrowsOutSimple aria-hidden="true" weight="regular" />}
        </Button>
        <Button unstyled type="button" aria-label={labels.close} data-icon-tooltip={labels.close} onClick={props.onClose}>
          <X aria-hidden="true" weight="regular" />
        </Button>
      </span>
    </div>
  );

  return (
    <section className="browser-workspace" aria-label={labels.title}>
      {props.toolbarHost ? createPortal(tabStrip, props.toolbarHost) : tabStrip}
      {error ? (
        <p role="alert">
          <VisibleApplicationError error={error} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
        </p>
      ) : null}
      {activeTab.translation?.state === 'error' ? (
        <p role="alert">
          <VisibleApplicationError error={activeTab.translation.message || labels.retryTranslation} language={props.language === 'zh-CN' ? 'zh-CN' : 'en'} />
        </p>
      ) : null}

      {annotationToolbar ? (
        <div className="browser-toolbar browser-annotation-toolbar">
          <span className="browser-annotation-actions browser-annotation-actions-leading">
            <Button unstyled type="button" aria-label={labels.exit} data-icon-tooltip={labels.exit} onClick={() => command({ action: 'set_annotation_mode', enabled: false })}>
              <X aria-hidden="true" weight="bold" />
            </Button>
            <Button unstyled type="button" aria-label={labels.clear} data-icon-tooltip={labels.clear} disabled={draftComments.length === 0} onClick={() => clearComments()}>
              <Trash aria-hidden="true" weight="regular" />
            </Button>
          </span>
          <span className="browser-annotation-context" data-icon-tooltip={activeTab.url}>
            {labels.annotating(activeTab.url)}
          </span>
          <span className="browser-annotation-actions browser-annotation-actions-trailing">
            <Button unstyled type="button" aria-label={labels.focusNext} data-icon-tooltip={labels.focusNext} disabled={draftComments.length === 0} onClick={() => focusNextComment()}>
              <CrosshairSimple aria-hidden="true" weight="regular" />
            </Button>
            <Button
              unstyled
              type="button"
              aria-label={commentsOpen ? labels.hideComments : labels.showComments}
              data-icon-tooltip={commentsOpen ? labels.hideComments : labels.showComments}
              aria-pressed={commentsOpen}
              className={commentsOpen ? 'selected' : ''}
              onClick={() => setCommentsOpen((open) => !open)}
            >
              <SidebarSimple aria-hidden="true" weight="regular" />
            </Button>
            <Button unstyled type="button" className="browser-stage-comments" disabled={draftComments.length === 0 || staging || props.disabled} onClick={() => stageComments()}>
              <span>{staging ? labels.staging : labels.stage}</span>
              <span className="browser-stage-count" aria-label={String(draftComments.length)}>
                {draftComments.length}
              </span>
            </Button>
          </span>
        </div>
      ) : (
        <div
          className="browser-toolbar browser-navigation-toolbar"
          data-agent-control={activeAutomation ? 'true' : undefined}
          data-agent-tone={activeAutomation?.phase === 'attention' ? 'warn' : undefined}
        >
          <span className="browser-navigation-actions">
            <Button unstyled type="button" aria-label={labels.back} data-icon-tooltip={labels.back} disabled={!activeTab.canGoBack} onClick={() => command({ action: 'back' })}>
              <ArrowLeft aria-hidden="true" weight="regular" />
            </Button>
            <Button unstyled type="button" aria-label={labels.forward} data-icon-tooltip={labels.forward} disabled={!activeTab.canGoForward} onClick={() => command({ action: 'forward' })}>
              <ArrowRight aria-hidden="true" weight="regular" />
            </Button>
            <Button
              unstyled
              type="button"
              aria-label={activeTab.loading ? labels.stop : labels.reload}
              data-icon-tooltip={activeTab.loading ? labels.stop : labels.reload}
              onClick={() => command(activeTab.loading ? { action: 'stop' } : { action: 'reload' })}
            >
              {activeTab.loading ? <X aria-hidden="true" weight="regular" /> : <ArrowsClockwise aria-hidden="true" weight="regular" />}
            </Button>
          </span>
          <Form className="browser-address-form" onSubmit={(event) => navigate(event)}>
            <GlobeSimple aria-hidden="true" />
            <input
              ref={addressInputRef}
              value={addressFocused ? address : displayBrowserAddress(address)}
              aria-label={labels.address}
              placeholder={labels.address}
              onFocus={(event) => {
                const input = event.currentTarget;
                setAddressFocused(true);
                requestAnimationFrame(() => input.select());
              }}
              onBlur={() => setAddressFocused(false)}
              onChange={(event) => setAddress(event.currentTarget.value)}
            />
            {activeAutomation ? (
              <span className="browser-automation-pill" data-tone={activeAutomation.phase === 'attention' ? 'warn' : undefined} role="status">
                <span className="browser-automation-dot" aria-hidden="true" />
                <span className="browser-automation-label">{automationPhaseLabel(activeAutomation, props.language)}</span>
                <Button
                  unstyled
                  type="button"
                  className="browser-automation-stop"
                  disabled={stoppingAutomation}
                  aria-busy={stoppingAutomation || undefined}
                  aria-label={labels.stopAutomation}
                  data-icon-tooltip={labels.stopAutomation}
                  onClick={() => void stopAutomation()}
                >
                  <Stop aria-hidden="true" weight="fill" />
                </Button>
              </span>
            ) : null}
            {permission ? (
              <Button
                unstyled
                ref={permissionTrigger}
                type="button"
                className="browser-permission-trigger"
                aria-label={permissionLabel}
                aria-haspopup="dialog"
                aria-expanded={permissionPromptId === permission.id}
                data-icon-tooltip={permissionLabel}
                onClick={() => {
                  permissionFocus.current = permission.id;
                  setOpenedPermissionId(permission.id);
                }}
              >
                {notificationPermission ? <Bell aria-hidden="true" /> : <Shield aria-hidden="true" />}
                <span>{permissionLabel}</span>
              </Button>
            ) : null}
          </Form>
          <span className="browser-navigation-trailing">
            <Button
              unstyled
              type="button"
              className="browser-more-trigger"
              aria-label={props.language === 'zh-CN' ? '填充已保存的密码' : 'Fill saved password'}
              data-icon-tooltip={props.language === 'zh-CN' ? '填充已保存的密码' : 'Fill saved password'}
              aria-haspopup="dialog"
              disabled={activeTab.loading || activeTab.crashed || !/^https?:/u.test(activeTab.url)}
              onClick={() => command({ action: 'autofill' })}
            >
              <Key aria-hidden="true" />
            </Button>
            <Button
              unstyled
              type="button"
              className="browser-more-trigger browser-translate-trigger"
              aria-label={activeTab.translation?.state === 'error' ? labels.retryTranslation : activeTab.translation?.state === 'working' ? labels.translating : activeTab.translation ? labels.restoreOriginal : labels.translate}
              data-icon-tooltip={
                activeTab.translation?.state === 'error'
                  ? labels.retryTranslation
                  : activeTab.translation?.state === 'working'
                    ? labels.translating
                    : activeTab.translation
                      ? `${labels.restoreOriginal} · ${activeTab.translation.serviceLabel}`
                      : labels.translate
              }
              aria-pressed={Boolean(activeTab.translation)}
              data-icon-tooltip-provider={activeTab.translation?.state === 'ready' && Boolean(activeTab.translation.modelSourceId) ? true : undefined}
              aria-busy={activeTab.translation?.state === 'working'}
              disabled={activeTab.loading || activeTab.crashed || !/^(https?:|file:)/u.test(activeTab.url)}
              onClick={() => command({ action: activeTab.translation && activeTab.translation.state !== 'error' ? 'restore_original' : 'translate' })}
            >
              <Translate aria-hidden="true" weight={activeTab.translation ? 'fill' : 'regular'} />
              {activeTab.translation?.state === 'ready' && activeTab.translation.modelSourceId ? (
                <span hidden>
                  <ModelProviderBadge sourceId={activeTab.translation.modelSourceId} />
                </span>
              ) : null}
            </Button>
            <Button
              unstyled
              type="button"
              className={`browser-annotate-button ${activeTab.annotationMode ? 'selected' : ''}`}
              aria-label={activeTab.annotationMode ? labels.annotatingMode : labels.annotate}
              aria-pressed={activeTab.annotationMode}
              data-icon-tooltip={`${activeTab.annotationMode ? labels.annotatingMode : labels.annotate} (${platformShortcutLabel('⌘.')})`}
              onClick={() => command({ action: 'set_annotation_mode', enabled: !activeTab.annotationMode })}
            >
              <span className="browser-annotate-icon" aria-hidden="true">
                <ChatCircle weight="regular" />
                <Plus weight="bold" />
              </span>
            </Button>
            {nativeBrowser ? (
              <Button
                unstyled
                type="button"
                className="browser-more-trigger"
                aria-label={extensionsLabel}
                aria-haspopup="menu"
                aria-expanded={Boolean(extensionsAnchor)}
                data-icon-tooltip={extensionsLabel}
                onClick={(event) => {
                  event.currentTarget.focus();
                  const { left, bottom } = event.currentTarget.getBoundingClientRect();
                  setExtensionsAnchor(extensionsAnchor ? null : { left, top: bottom + 4, button: event.currentTarget });
                }}
              >
                <PuzzlePiece aria-hidden="true" />
              </Button>
            ) : null}
            <Button
              unstyled
              type="button"
              ref={downloadsTrigger}
              className="browser-more-trigger browser-downloads-trigger"
              aria-label={downloadsLabel}
              aria-expanded={nativeBrowser ? undefined : downloadsOpen}
              aria-controls={downloadsOpen ? downloadsPanelId : undefined}
              data-icon-tooltip={downloadsLabel}
              data-downloading={hasActiveDownloads || undefined}
              onClick={() => (nativeBrowser ? openNativePage('downloads') : setDownloadsOpen(!downloadsOpen))}
            >
              <DownloadSimple aria-hidden="true" />
            </Button>
            <Button unstyled type="button" className="browser-more-trigger" aria-label={labels.more} data-icon-tooltip={labels.more} aria-haspopup="menu" aria-expanded={moreOpen} onClick={(event) => openMoreMenu(event.currentTarget)}>
              <DotsThreeVertical aria-hidden="true" weight="bold" />
            </Button>
          </span>
        </div>
      )}

      {extensionsAnchor
        ? createPortal(
            <MenuSurface
              aria-label={extensionsLabel}
              className="zeus-context-menu conversation-context-menu"
              style={{ left: extensionsAnchor.left, top: extensionsAnchor.top }}
              toggleAnchor={extensionsAnchor.button}
              onClose={() => setExtensionsAnchor(null)}
            >
              <Button unstyled type="button" role="menuitem" onClick={() => openNativePage('extensions')}>
                <PuzzlePiece aria-hidden="true" />
                <span>{chinese ? '管理扩展程序' : 'Manage extensions'}</span>
              </Button>
              <Button unstyled type="button" role="menuitem" onClick={() => openNativePage('store')}>
                <GlobeSimple aria-hidden="true" />
                <span>{chinese ? '访问 Chrome 网上应用店' : 'Visit Chrome Web Store'}</span>
              </Button>
            </MenuSurface>,
            document.querySelector('.macos-ai-app.zeus-shell') ?? document.body,
          )
        : null}
      {downloadsOpen && !nativeBrowser ? <BrowserDownloadsPanel id={downloadsPanelId} language={props.language} downloads={downloads} onClose={closeDownloads} onCommand={command} /> : null}

      {findOpen ? (
        <Form
          className="browser-find-bar"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            if (findText.trim()) return command({ action: 'find', text: findText });
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            return closeFind();
          }}
        >
          <input ref={findInputRef} aria-label={labels.find} placeholder={labels.find} value={findText} maxLength={1000} onChange={(event) => setFindText(event.currentTarget.value)} />
          <Button unstyled type="button" aria-label={labels.findPrevious} data-icon-tooltip={labels.findPrevious} disabled={!findText.trim()} onClick={() => command({ action: 'find', text: findText, forward: false })}>
            <ArrowUp aria-hidden="true" />
          </Button>
          <Button unstyled type="submit" aria-label={labels.findNext} data-icon-tooltip={labels.findNext} disabled={!findText.trim()}>
            <ArrowDown aria-hidden="true" />
          </Button>
          <Button unstyled type="button" aria-label={labels.closeFind} data-icon-tooltip={labels.closeFind} onClick={() => closeFind()}>
            <X aria-hidden="true" />
          </Button>
        </Form>
      ) : null}

      {backgroundAutomationTab ? (
        <div
          className="browser-bg-automation-banner"
          data-tone={backgroundAutomationTab.automation?.phase === 'attention' ? 'warn' : undefined}
          role="status"
        >
          <span className="browser-automation-dot" data-tone={backgroundAutomationTab.automation?.phase === 'attention' ? 'warn' : undefined} aria-hidden="true" />
          <span className="browser-bg-automation-text">{labels.backgroundAutomation(backgroundAutomationTab.title || backgroundAutomationTab.url)}</span>
          <Button unstyled type="button" className="browser-bg-automation-jump" onClick={() => void activateTab(backgroundAutomationTab.id)}>
            {labels.jumpToAutomationTab}
          </Button>
        </div>
      ) : null}

      <div className="browser-content-row">
        <div
          className="browser-viewport-frame"
          data-agent-control={activeAutomation ? 'true' : undefined}
          data-agent-tone={activeAutomation?.phase === 'attention' ? 'warn' : undefined}
        >
          <div ref={viewportRef} className="browser-native-viewport" aria-label={activeTab.title || activeTab.url}>
            {viewportPreview?.tabId === activeTab.id ? <img className="browser-native-viewport-preview" src={viewportPreview.imageUrl} alt="" aria-hidden="true" draggable={false} /> : null}
          </div>
        </div>
        {commentsOpen ? (
          <aside className="browser-comments-rail" aria-label={labels.comments}>
            {draftComments.length === 0 ? (
              <div className="browser-comments-empty">
                <strong>{labels.noComments}</strong>
                <p>{labels.commentHelp}</p>
              </div>
            ) : (
              <ol className="browser-comment-list">
                {draftComments.map((comment) => (
                  <li key={comment.id}>
                    <Button unstyled type="button" className="browser-comment-focus" onClick={() => command({ action: 'focus_comment', commentId: comment.id })}>
                      <span>{comment.number}</span>
                      <strong>{comment.body}</strong>
                      <small>{comment.anchor.accessibleName || comment.anchor.immediateText || comment.anchor.kind}</small>
                    </Button>
                    <Button unstyled type="button" className="browser-comment-delete" aria-label={labels.delete} data-icon-tooltip={labels.delete} onClick={() => command({ action: 'delete_comment', commentId: comment.id })}>
                      <Trash aria-hidden="true" weight="regular" />
                    </Button>
                  </li>
                ))}
              </ol>
            )}
          </aside>
        ) : null}
      </div>
    </section>
  );
});

/** 将运行期自动化阶段与工具名映射为紧凑状态动词，避免在工具栏堆砌说明文字。 */
function automationPhaseLabel(automation: ZeusBrowserTabAutomation, language: 'zh-CN' | 'en-US'): string {
  const zh = language === 'zh-CN';
  if (automation.phase === 'attention') return zh ? '需确认' : 'Needs attention';
  if (automation.phase === 'thinking') return zh ? '正在操作' : 'Operating';
  switch (automation.tool) {
    case 'click':
      return zh ? '正在点击' : 'Clicking';
    case 'type':
    case 'press':
      return zh ? '正在输入' : 'Typing';
    case 'hover':
      return zh ? '正在悬停' : 'Hovering';
    case 'drag':
      return zh ? '正在拖拽' : 'Dragging';
    case 'scroll':
      return zh ? '正在滚动' : 'Scrolling';
    case 'wait':
      return zh ? '等待结果' : 'Waiting';
    case 'open':
    case 'navigate':
    case 'history':
      return zh ? '正在跳转' : 'Navigating';
    case 'snapshot':
    case 'element':
    case 'screenshot':
      return zh ? '读取页面' : 'Reading';
    default:
      return zh ? '正在操作' : 'Operating';
  }
}

function displayBrowserAddress(value: string): string {
  if (!value.startsWith('file://')) return value;
  try {
    return decodeURIComponent(new URL(value).pathname);
  } catch {
    return value.replace(/^file:\/\//u, '');
  }
}

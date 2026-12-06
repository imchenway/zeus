import { useWindowDocument } from './ui/windowDocument.js';
import { matchesSearchTokens, routeTypeToSearch, triggerTypeToSearchChar } from './ui/typeToSearch.js';
import { createPortal } from 'react-dom';
import { PushPinIcon } from '@phosphor-icons/react/dist/csr/PushPin';
import { useMotionPresence } from './ui/useMotionPresence.js';
import { useNativeViewportOverlay } from './ui/nativeViewport.js';

import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Button } from './ui/Button.js';

export interface ZeusSelectOption<T extends string> {
  value: T;
  label: string;
  /** 身份类选项可提供头像，名称仍作为搜索与无障碍标签。 */
  icon?: ReactNode;
  /** 模型选中值与展开项显示同一个供应商图标。 */
  showIconInTrigger?: boolean;
  color?: string;
  disabled?: boolean;
  group?: string;
  /** 分组对应的真实供应商连接身份，供底部只读额度条精确匹配。 */
  groupSourceId?: string;
  /** 紧跟标题的紧凑能力标签，如 1M、高速、Flash。 */
  badges?: readonly string[];
  searchText?: string;
  /** 置顶后仍显示来源，避免不同供应商的同名选项混淆。 */
  description?: string;
}

/** 可选的本机置顶偏好；相同存储键的选择入口共用顺序。 */
export interface ZeusSelectPinning {
  /** 持久化完整选项身份，不按显示名称合并。 */
  storageKey: string;
  /** 顶部分组标题。 */
  groupLabel: string;
  /** 置顶操作文案。 */
  pinLabel: string;
  /** 取消置顶操作文案。 */
  unpinLabel: string;
  /** 存储失败时的可见说明。 */
  saveErrorLabel: string;
}

/** 可选的左侧分组快捷栏；多分组且空间足够时支持悬停切换，并可在底栏展示当前分组只读额度。 */
export interface ZeusSelectGroupRail {
  /** 左侧分组栏的无障碍名称。 */
  ariaLabel: string;
  /** 可选的最底部只读额度栏渲染器，随当前悬停分组动态切换。 */
  renderQuota?: (context: { activeSourceId: string; selectedSourceId: string; open: boolean }) => ReactNode;
}

export interface ZeusSelectProps<T extends string> {
  ariaLabel: string;
  ariaDescribedBy?: string;
  value: T;
  selectedValues?: readonly T[];
  options: readonly ZeusSelectOption<T>[];
  onChange: (value: T) => void;
  triggerLabel?: string;
  triggerIcon?: ReactNode;
  /** 触发器文字后的紧凑状态标记（如加速闪电与当前推理档位）。 */
  triggerSuffix?: ReactNode;
  triggerClassName?: string;
  triggerTitle?: string;
  /** 显式功能提示优先于 triggerTitle，两种入口均使用统一延迟气泡。 */
  triggerTooltip?: string;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  hideSelectedLabel?: boolean;
  className?: string;
  style?: CSSProperties;
  disabled?: boolean;
  searchPlaceholder?: string;
  emptyLabel?: string;
  searchable?: boolean;
  popoverMinWidth?: number;
  /** 浮层横向限制在触发器最近匹配的面板内，未匹配时沿用窗口边界。 */
  popoverBoundarySelector?: string;
  /** 浮层箭头对齐触发器的起始、中部或末端交互区。 */
  popoverArrowAlignment?: 'start' | 'center' | 'end';
  /** 启用后使用包含选择与置顶按钮的对话框，避免在选项内嵌套按钮。 */
  pinning?: ZeusSelectPinning;
  /** 启用后在多分组且宽屏时展示左侧分组快捷栏，支持悬停零点击切换。 */
  groupRail?: ZeusSelectGroupRail;
  /** 弹层的局部外观，不影响同一选择器的其他使用位置。 */
  popoverClassName?: string;
  /** 列表之外的标题和操作区域，清除操作不应作为可选值。 */
  header?: ReactNode;
  /** 列表之外的独立操作区域，例如筛选结果的显示开关。 */
  footer?: ReactNode;
  size: 'compact' | 'regular' | 'roomy';
  /** 临时入口挂载后直接展示选项。 */
  defaultOpen?: boolean;
  /** 通知临时入口浮层已关闭。 */
  onOpenChange?: (open: boolean) => void;
}

interface ZeusSelectPopoverLayout {
  top: number;
  left: number;
  width: number;
  arrowLeft: number;
  placement: 'top' | 'bottom';
  /** 当前可用宽度足够时启用双栏分组模式。 */
  dualPane: boolean;
}

/** 左侧快捷栏置顶分组的内部键值，与真实供应商名称隔离。 */
const pinnedRailKey = '__zeus_select_pinned__';
/** 双栏最小可用宽度（CSS 像素），窄于此值自动退回单列。 */
const groupRailMinPopoverWidth = 400;
/** 双栏紧凑模式默认宽度（CSS 像素），保证底部通栏额度单行舒展。 */
const groupRailDefaultWidth = 458;
/** 鼠标斜向移向右栏列表时的防误触保护时长（毫秒）。 */
const groupRailAimDelayMs = 170;

interface PointerPoint {
  x: number;
  y: number;
}

function triangleCross(p1: PointerPoint, p2: PointerPoint, p3: PointerPoint): number {
  return (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
}

/** 判断指针是否正从左栏斜向移向右栏列表，避免擦过相邻分组时误切。 */
function isMovingTowardRightPane(current: PointerPoint, trail: readonly PointerPoint[], listbox: HTMLElement | null): boolean {
  if (trail.length < 2 || !listbox) return false;
  const prev = trail[0]!;
  if (current.x <= prev.x + 1) return false;
  const rect = listbox.getBoundingClientRect();
  const topCorner: PointerPoint = { x: rect.left, y: rect.top - 12 };
  const bottomCorner: PointerPoint = { x: rect.left, y: rect.bottom + 12 };
  const d1 = triangleCross(current, prev, topCorner);
  const d2 = triangleCross(current, topCorner, bottomCorner);
  const d3 = triangleCross(current, bottomCorner, prev);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

const tabbableSelector = ['a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])', 'textarea:not([disabled])', '[contenteditable="true"]', '[tabindex]:not([tabindex="-1"])'].join(',');

/** 焦点立即转交，关闭后不留下可回到旧菜单的延迟任务。 */
function focusElement(element: HTMLElement | undefined): void {
  if (!element || typeof window === 'undefined') return;
  element.focus({ preventScroll: true });
}

/** 本机偏好按字符串数组读取；损坏或不可访问的存储不影响模型选择。 */
function readPinnedValues(storageKey: string): string[] {
  try {
    /** 外部存储只接受非空字符串身份，并去除重复记录。 */
    const values: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(values) ? [...new Set(values.filter((value): value is string => typeof value === 'string' && value.length > 0))] : [];
  } catch {
    return [];
  }
}

function filterSelectOptions<T extends string>(options: readonly ZeusSelectOption<T>[], query: string): readonly ZeusSelectOption<T>[] {
  if (!query.trim()) return options;
  return options.filter((option) => matchesSearchTokens(`${option.group ?? ''} ${option.label} ${option.searchText ?? ''} ${option.value}`, query));
}

function parseCssPixel(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 利用测量态 max-content 样式一次性量取弹层自然宽度，避免逐项克隆 DOM 触发 O(N) 强制回流。 */
function measurePopoverContentWidth(popover: HTMLElement, maxWidth: number): number {
  const previousWidth = popover.style.width;
  const previousMinWidth = popover.style.minWidth;
  const previousMaxWidth = popover.style.maxWidth;
  const previousMeasuringState = popover.dataset.zeusSelectMeasuring;
  popover.dataset.zeusSelectMeasuring = 'true';
  popover.style.width = 'max-content';
  popover.style.minWidth = '0px';
  popover.style.maxWidth = `${maxWidth}px`;

  try {
    const measuredWidth = popover.getBoundingClientRect().width;
    const searchRow = popover.querySelector<HTMLElement>('.zeus-select-search-row');
    const searchMeasure = popover.querySelector<HTMLElement>('.zeus-select-search-width-measure');
    let searchRowWidth = 0;
    if (searchRow && searchMeasure) {
      const view = popover.ownerDocument.defaultView!;
      const popoverStyle = view.getComputedStyle(popover);
      const popoverHorizontalInset = parseCssPixel(popoverStyle.paddingInlineStart) + parseCssPixel(popoverStyle.paddingInlineEnd) + parseCssPixel(popoverStyle.borderInlineStartWidth) + parseCssPixel(popoverStyle.borderInlineEndWidth);
      const searchRowStyle = view.getComputedStyle(searchRow);
      const searchIcon = searchRow.querySelector<HTMLElement>('.zeus-select-search-icon');
      const firstGridTrack = searchRowStyle.gridTemplateColumns.split(' ')[0];
      const searchIconWidth = Math.max(searchIcon?.getBoundingClientRect().width ?? 0, parseCssPixel(firstGridTrack));
      searchRowWidth =
        popoverHorizontalInset + parseCssPixel(searchRowStyle.paddingInlineStart) + parseCssPixel(searchRowStyle.paddingInlineEnd) + searchIconWidth + parseCssPixel(searchRowStyle.columnGap) + searchMeasure.getBoundingClientRect().width;
    }
    return Math.min(Math.max(measuredWidth, searchRowWidth), maxWidth);
  } finally {
    popover.style.width = previousWidth;
    popover.style.minWidth = previousMinWidth;
    popover.style.maxWidth = previousMaxWidth;
    if (previousMeasuringState === undefined) delete popover.dataset.zeusSelectMeasuring;
    else popover.dataset.zeusSelectMeasuring = previousMeasuringState;
  }
}

export function ZeusSelect<T extends string>(props: ZeusSelectProps<T>) {
  /** 下拉的定位、键盘和外部点击使用触发器所在系统窗口。 */
  const document = useWindowDocument();
  /** 业务桥接仍由原 Renderer 管理，这里仅使用目标窗口的 DOM 能力。 */
  const window = document.defaultView!;
  const generatedId = useId();
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const fallbackTriggerRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = props.triggerRef ?? fallbackTriggerRef;
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listboxRef = useRef<HTMLSpanElement | null>(null);
  const optionRefs = useRef(new Map<T, HTMLButtonElement>());
  const railButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const pointerTrailRef = useRef<PointerPoint[]>([]);
  const aimTimerRef = useRef<number | undefined>(undefined);
  const popoverContentWidthRef = useRef(0);
  const enabledOptions = useMemo(() => props.options.filter((option) => !option.disabled), [props.options]);
  const selectedValues = useMemo(() => new Set(props.selectedValues), [props.selectedValues]);
  const multiple = props.selectedValues !== undefined;
  const searchable = props.searchable ?? props.options.length > 8;
  const selectedOption = props.options.find((option) => option.value === props.value);
  const triggerIcon = (selectedOption?.showIconInTrigger ? selectedOption.icon : undefined) ?? props.triggerIcon;
  const [open, setOpen] = useState(false);
  /** 下拉关闭立即结束交互，视觉内容在退出过渡结束后卸载。 */
  const { ref: popoverRef, present: popoverPresent } = useMotionPresence<HTMLSpanElement>(open);
  const [activeValue, setActiveValue] = useState<T>(props.value);
  const [query, setQuery] = useState('');
  /** 每次打开重新读取，其他模型入口的最新置顶立即可见。 */
  const [pinnedValues, setPinnedValues] = useState<string[]>([]);
  /** 只有持久化成功才更新置顶状态。 */
  const [pinSaveFailed, setPinSaveFailed] = useState(false);
  const [popoverLayout, setPopoverLayout] = useState<ZeusSelectPopoverLayout | null>(null);
  /** 左侧分组栏当前停靠的分组键（置顶区或具体供应商名）。 */
  const [activeRailGroup, setActiveRailGroup] = useState('');
  /** 已不可用的身份只保留偏好，不重新插入当前可选目录。 */
  const pinnedOptions = useMemo(() => {
    if (!props.pinning) return [];
    /** 置顶只改变所属分组，组内沿用业务目录顺序，不按置顶时间重排。 */
    const pinned = new Set(pinnedValues);
    return props.options.filter((option) => !option.disabled && pinned.has(option.value));
  }, [pinnedValues, props.options, props.pinning]);
  /** 提取多分组目录与无分组前置项（如项目默认模型），供左侧快捷栏和右栏顶部复用。 */
  const { providerGroups, ungroupedOptions } = useMemo(() => {
    const groupMap = new Map<string, { key: string; label: string; icon?: ReactNode; sourceId?: string; options: ZeusSelectOption<T>[] }>();
    const ungrouped: ZeusSelectOption<T>[] = [];
    for (const option of props.options) {
      if (!option.group) {
        ungrouped.push(option);
        continue;
      }
      const existing = groupMap.get(option.group);
      if (existing) {
        existing.options.push(option);
        if (!existing.sourceId && option.groupSourceId) existing.sourceId = option.groupSourceId;
      } else {
        groupMap.set(option.group, { key: option.group, label: option.group, icon: option.icon, sourceId: option.groupSourceId, options: [option] });
      }
    }
    return { providerGroups: [...groupMap.values()], ungroupedOptions: ungrouped };
  }, [props.options]);
  const hasMultipleGroups = Boolean(props.groupRail && providerGroups.length > 1);
  const isSearching = Boolean(searchable && query.trim());
  /** 首次隐藏测量按双栏试算，避免宽屏打开首帧先按单列高度定位再跳动。 */
  const dualPaneLayout = hasMultipleGroups && (popoverLayout ? popoverLayout.dualPane : true);
  const showGroupRail = dualPaneLayout && !isSearching;
  const railEntries = useMemo(() => {
    if (!hasMultipleGroups) return [];
    const isSelected = (option: ZeusSelectOption<T>) => (multiple ? selectedValues.has(option.value) : option.value === props.value);
    const entries: Array<{ key: string; label: string; icon?: ReactNode; isPinned: boolean; hasSelected: boolean }> = [];
    if (props.pinning && pinnedOptions.length > 0) {
      entries.push({ key: pinnedRailKey, label: props.pinning.groupLabel, isPinned: true, hasSelected: pinnedOptions.some(isSelected) });
    }
    for (const group of providerGroups) {
      entries.push({ key: group.key, label: group.label, icon: group.icon, isPinned: false, hasSelected: group.options.some(isSelected) });
    }
    return entries;
  }, [hasMultipleGroups, multiple, pinnedOptions, props.pinning, props.value, providerGroups, selectedValues]);
  /** 兜底确保左侧当前分组始终有效；取消最后一项置顶时自动落回当前模型所属供应商。 */
  const effectiveRailGroup = useMemo(() => {
    if (!showGroupRail) return '';
    if (railEntries.some((entry) => entry.key === activeRailGroup)) return activeRailGroup;
    if (props.pinning && pinnedOptions.length > 0) return pinnedRailKey;
    const selectedGroup = props.options.find((option) => option.value === props.value)?.group;
    return selectedGroup && railEntries.some((entry) => entry.key === selectedGroup) ? selectedGroup : (railEntries[0]?.key ?? '');
  }, [activeRailGroup, pinnedOptions.length, props.options, props.pinning, props.value, railEntries, showGroupRail]);
  /** 置顶项只出现一次，未置顶项沿用业务原有分组顺序。 */
  const orderedOptions = useMemo(() => [...pinnedOptions, ...props.options.filter((option) => !pinnedOptions.includes(option))], [pinnedOptions, props.options]);
  const visibleOptions = useMemo(() => {
    if (isSearching) return filterSelectOptions(orderedOptions, query);
    if (showGroupRail) {
      const railItems = effectiveRailGroup === pinnedRailKey ? pinnedOptions : (providerGroups.find((group) => group.key === effectiveRailGroup)?.options ?? []);
      return [...ungroupedOptions, ...railItems];
    }
    return orderedOptions;
  }, [effectiveRailGroup, isSearching, orderedOptions, pinnedOptions, providerGroups, query, showGroupRail, ungroupedOptions]);
  const enabledVisibleOptions = useMemo(() => visibleOptions.filter((option) => !option.disabled), [visibleOptions]);
  const rootId = `zeus-select-${generatedId}`;
  const listboxId = `${rootId}-listbox`;
  const activeOptionIndex = visibleOptions.findIndex((option) => option.value === activeValue);
  const activeOptionId = activeOptionIndex >= 0 ? `${listboxId}-option-${activeOptionIndex}` : undefined;
  const searchPlaceholder = props.searchPlaceholder ?? props.ariaLabel;
  const emptyLabel = props.emptyLabel ?? 'No matching options';
  const dialogPopover = Boolean(props.pinning || props.groupRail);
  const compositePopover = Boolean(dialogPopover || props.header || props.footer);

  const focusOption = (value: T) => focusElement(optionRefs.current.get(value));

  const clearAimTimer = useCallback(() => {
    if (aimTimerRef.current !== undefined) {
      window.clearTimeout(aimTimerRef.current);
      aimTimerRef.current = undefined;
    }
  }, [window]);

  const switchRailGroup = useCallback(
    (key: string) => {
      clearAimTimer();
      setActiveRailGroup((current) => {
        if (current !== key && listboxRef.current) listboxRef.current.scrollTop = 0;
        return key;
      });
    },
    [clearAimTimer],
  );

  useEffect(() => () => clearAimTimer(), [clearAimTimer]);

  const focusAdjacentTabStop = (direction: 1 | -1): boolean => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return false;
    const tabbableElements = Array.from(trigger.ownerDocument.querySelectorAll<HTMLElement>(tabbableSelector)).filter((element) => {
      if (popoverRef.current?.contains(element) || element.hidden || element.closest('[inert], [aria-hidden="true"]')) return false;
      const style = window.getComputedStyle(element);
      return element.checkVisibility() && style.display !== 'none' && style.visibility !== 'hidden' && element.getAttribute('aria-disabled') !== 'true';
    });
    const triggerIndex = tabbableElements.indexOf(trigger);
    const nextElement = triggerIndex >= 0 ? tabbableElements[triggerIndex + direction] : undefined;
    if (!nextElement) return false;
    focusElement(nextElement);
    return true;
  };

  const syncPopoverLayout = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return;
    const triggerRect = trigger.getBoundingClientRect();
    const viewportPadding = 8;
    const popoverGap = 6;
    /** 所属面板的边界避免菜单越过分栏，触发相邻原生网页整体隐藏。 */
    const boundaryRect = props.popoverBoundarySelector ? trigger.closest(props.popoverBoundarySelector)?.getBoundingClientRect() : undefined;
    /** 左侧留白同时受窗口和所属面板约束，单位为 CSS 像素。 */
    const minLeft = Math.max(0, boundaryRect?.left ?? 0) + viewportPadding;
    /** 右侧留白同时受窗口和所属面板约束，单位为 CSS 像素。 */
    const maxRight = Math.min(window.innerWidth, boundaryRect?.right ?? window.innerWidth) - viewportPadding;
    const availableWidth = Math.max(0, maxRight - minLeft);
    const dualPane = Boolean(hasMultipleGroups && availableWidth >= groupRailMinPopoverWidth);
    let width: number;
    if (dualPane) {
      /** 双栏采用稳定宽度，悬停切换供应商或搜索时浮层不左右跳动。 */
      width = Math.min(Math.max(triggerRect.width, props.popoverMinWidth ?? 0, groupRailDefaultWidth), availableWidth);
    } else {
      /** 模型长名称截断显示，避免单个长名称把菜单撑成横跨页面的大面板。 */
      const maxWidth = Math.max(0, Math.min(availableWidth, props.pinning ? 360 : Number.POSITIVE_INFINITY));
      if (popoverRef.current) {
        popoverContentWidthRef.current = Math.max(popoverContentWidthRef.current, measurePopoverContentWidth(popoverRef.current, maxWidth));
      }
      width = Math.min(Math.max(triggerRect.width, props.popoverMinWidth ?? 0, popoverContentWidthRef.current), maxWidth);
    }
    const left = Math.min(Math.max(triggerRect.left, minLeft), Math.max(minLeft, maxRight - width));
    const triggerInset = Math.min(14, triggerRect.width / 2);
    const arrowAnchor = props.popoverArrowAlignment === 'start' ? triggerRect.left + triggerInset : props.popoverArrowAlignment === 'end' ? triggerRect.right - triggerInset : triggerRect.left + triggerRect.width / 2;
    /** 旋转方块以左上角定位，减去半边长后再限制在浮层圆角以内。 */
    const arrowLeft = Math.min(Math.max(arrowAnchor - left - 4, 12), Math.max(12, width - 20));
    const popoverHeight = popoverRef.current?.offsetHeight ?? 0;
    const bottomTop = triggerRect.bottom + popoverGap;
    const availableBottomHeight = Math.max(0, window.innerHeight - bottomTop - viewportPadding);
    const placement = popoverHeight > 0 && popoverHeight > availableBottomHeight ? 'top' : 'bottom';
    const top = Math.max(viewportPadding, placement === 'top' ? triggerRect.top - popoverGap - popoverHeight : bottomTop);
    const nextLayout: ZeusSelectPopoverLayout = {
      top,
      left,
      width,
      arrowLeft,
      placement,
      dualPane,
    };
    setPopoverLayout((currentLayout) => {
      if (
        currentLayout?.top === nextLayout.top &&
        currentLayout.left === nextLayout.left &&
        currentLayout.width === nextLayout.width &&
        currentLayout.arrowLeft === nextLayout.arrowLeft &&
        currentLayout.placement === nextLayout.placement &&
        currentLayout.dualPane === nextLayout.dualPane
      ) {
        return currentLayout;
      }
      return nextLayout;
    });
  }, [hasMultipleGroups, props.popoverArrowAlignment, props.popoverBoundarySelector, props.popoverMinWidth, props.pinning]);

  const closeListbox = (restoreFocus = true) => {
    clearAimTimer();
    pointerTrailRef.current = [];
    setOpen(false);
    if (restoreFocus) focusElement(triggerRef.current ?? undefined);
    props.onOpenChange?.(false);
  };

  const openListbox = (nextActiveValue = props.value, initialQuery = '') => {
    if (props.disabled || enabledOptions.length === 0) return;
    const filtered = initialQuery && searchable ? filterSelectOptions(orderedOptions, initialQuery).filter((option) => !option.disabled) : enabledOptions;
    const resolvedActiveValue = filtered.some((option) => option.value === nextActiveValue) ? nextActiveValue : (filtered[0]?.value ?? enabledOptions[0]?.value);
    if (resolvedActiveValue === undefined) return;
    setQuery(initialQuery);
    const nextPinnedValues = props.pinning ? readPinnedValues(props.pinning.storageKey) : [];
    if (props.pinning) setPinnedValues(nextPinnedValues);
    if (hasMultipleGroups) {
      const nextPinnedSet = new Set(nextPinnedValues);
      const hasPinned = Boolean(props.pinning && props.options.some((option) => !option.disabled && nextPinnedSet.has(option.value)));
      const targetGroup = props.options.find((option) => option.value === resolvedActiveValue)?.group;
      setActiveRailGroup(hasPinned ? pinnedRailKey : (targetGroup ?? providerGroups[0]?.key ?? ''));
    }
    setPinSaveFailed(false);
    setActiveValue(resolvedActiveValue);
    popoverContentWidthRef.current = 0;
    pointerTrailRef.current = [];
    setPopoverLayout(null);
    setOpen(true);
    props.onOpenChange?.(true);
    // 长列表优先聚焦搜索；任务工具栏这类短列表直接聚焦选项，避免顶部搜索灰区抢占视觉。
    focusElement(searchable ? (searchRef.current ?? undefined) : (optionRefs.current.get(resolvedActiveValue) ?? undefined));
  };

  /** 等触发器挂载后再打开，浮层直接进入所属应用容器。 */
  useEffect(() => {
    if (props.defaultOpen) openListbox();
  }, []);

  const selectOption = (value: T) => {
    props.onChange(value);
    setActiveValue(value);
    if (!multiple) closeListbox();
  };

  /** 置顶只保存显示偏好，不触发模型切换，也不关闭浮层。 */
  const togglePin = (option: ZeusSelectOption<T>, button: HTMLButtonElement) => {
    if (!props.pinning || !option.value || option.disabled) return;
    /** 写入前读取最新偏好，保留其他入口或项目中暂不可见的置顶。 */
    const current = readPinnedValues(props.pinning.storageKey);
    /** 新置顶排在末尾，已有置顶的相对顺序保持稳定。 */
    const next = current.includes(option.value) ? current.filter((value) => value !== option.value) : [...current, option.value];
    try {
      window.localStorage.setItem(props.pinning.storageKey, JSON.stringify(next));
      setPinnedValues(next);
      setPinSaveFailed(false);
      window.requestAnimationFrame(() => {
        if (button.isConnected) {
          button.focus({ preventScroll: true });
          // 单列模式新置顶先展示顶部分组；双栏在具体供应商内保持当前滚动位置。
          if (!showGroupRail && next.includes(option.value)) listboxRef.current?.scrollTo({ top: 0 });
          button.scrollIntoView({ block: 'nearest' });
        } else {
          focusElement(optionRefs.current.values().next().value ?? searchRef.current ?? undefined);
        }
      });
    } catch {
      setPinSaveFailed(true);
    }
  };

  /** 两段式 Escape：有检索词先清空并留焦搜索框，空词再关闭浮层。 */
  const handleEscape = (event: ReactKeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (searchable && query) {
      handleSearchChange('');
      focusElement(searchRef.current ?? undefined);
    } else {
      closeListbox();
    }
  };

  /** 顶部操作、分组栏、选项、置顶与底部开关共用 Tab 顺序，并支持任意非输入焦点键入自动回流搜索框。 */
  const handlePopoverKeyDown = (event: ReactKeyboardEvent<HTMLSpanElement>) => {
    if (event.defaultPrevented) return;
    if (compositePopover && event.key === 'Escape') {
      handleEscape(event);
      return;
    }
    if (compositePopover && event.key === 'Tab') {
      event.preventDefault();
      /** 普通列表保留单焦点导航，置顶对话框保留每个可用按钮的停靠点。 */
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(tabbableSelector)).filter((element) => element.tabIndex >= 0 && !element.matches(':disabled, [aria-disabled="true"]') && element.checkVisibility());
      /** 当前焦点可能落在控件内部，按所属控件计算前后顺序。 */
      const index = controls.findIndex((element) => element.contains(event.target as Node));
      /** 移动方向沿用浏览器的 Tab 与 Shift+Tab 约定。 */
      const direction = event.shiftKey ? -1 : 1;
      /** 到达边界才关闭，列表与独立操作之间可以连续切换。 */
      const next = index >= 0 ? controls[index + direction] : undefined;
      if (next) focusElement(next);
      else {
        closeListbox(false);
        if (!focusAdjacentTabStop(direction)) focusElement(triggerRef.current ?? undefined);
      }
      return;
    }
    if (searchable) {
      routeTypeToSearch(event, {
        container: popoverRef.current,
        input: searchRef.current,
        query,
        onQueryChange: handleSearchChange,
      });
    }
  };

  const moveActiveOption = (direction: 1 | -1 | 'first' | 'last') => {
    if (enabledVisibleOptions.length === 0) return;
    const currentIndex = enabledVisibleOptions.findIndex((option) => option.value === activeValue);
    const nextIndex = direction === 'first' ? 0 : direction === 'last' ? enabledVisibleOptions.length - 1 : Math.min(Math.max(currentIndex + direction, 0), enabledVisibleOptions.length - 1);
    const nextValue = enabledVisibleOptions[nextIndex]?.value;
    if (nextValue === undefined) return;
    setActiveValue(nextValue);
    focusOption(nextValue);
  };

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (open && event.key === 'Escape') {
      handleEscape(event);
    } else if (open && event.key === 'Tab') {
      event.preventDefault();
      closeListbox(false);
      if (!focusAdjacentTabStop(event.shiftKey ? -1 : 1)) focusElement(triggerRef.current ?? undefined);
    } else if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openListbox(props.value);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      openListbox(enabledOptions.at(-1)?.value ?? props.value);
    } else if (!open && searchable) {
      const char = triggerTypeToSearchChar(event);
      if (char) {
        event.preventDefault();
        event.stopPropagation();
        openListbox(props.value, char);
      }
    }
  };

  const handleRailKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'Escape') {
      handleEscape(event);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? railEntries.length - 1 : Math.min(Math.max(index + (event.key === 'ArrowDown' ? 1 : -1), 0), railEntries.length - 1);
      const nextEntry = railEntries[nextIndex];
      if (nextEntry) {
        switchRailGroup(nextEntry.key);
        focusElement(railButtonRefs.current.get(nextEntry.key));
      }
    } else if (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const firstOption = enabledVisibleOptions[0]?.value;
      if (firstOption !== undefined) {
        setActiveValue(firstOption);
        focusOption(firstOption);
      }
    }
  };

  const handleOptionKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, option: ZeusSelectOption<T>) => {
    if (event.key === 'Escape') {
      handleEscape(event);
    } else if (showGroupRail && event.key === 'ArrowLeft') {
      event.preventDefault();
      focusElement(railButtonRefs.current.get(effectiveRailGroup));
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveActiveOption(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveActiveOption(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      moveActiveOption('first');
    } else if (event.key === 'End') {
      event.preventDefault();
      moveActiveOption('last');
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!option.disabled) selectOption(option.value);
    } else if (event.key === 'Tab' && !compositePopover) {
      event.preventDefault();
      closeListbox(false);
      if (!focusAdjacentTabStop(event.shiftKey ? -1 : 1)) focusElement(triggerRef.current ?? undefined);
    }
  };

  const handleSearchChange = (value: string) => {
    setQuery(value);
    const nextVisibleOptions = filterSelectOptions(orderedOptions, value).filter((option) => !option.disabled);
    const selectedVisibleOption = nextVisibleOptions.find((option) => option.value === props.value);
    setActiveValue(selectedVisibleOption?.value ?? nextVisibleOptions[0]?.value ?? props.value);
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      handleEscape(event);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      const nextValue = enabledVisibleOptions.find((option) => option.value === activeValue)?.value ?? enabledVisibleOptions[0]?.value;
      if (nextValue !== undefined) {
        setActiveValue(nextValue);
        focusOption(nextValue);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const nextValue = enabledVisibleOptions.at(-1)?.value;
      if (nextValue !== undefined) {
        setActiveValue(nextValue);
        focusOption(nextValue);
      }
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      const activeOption = enabledVisibleOptions.find((option) => option.value === activeValue);
      if (activeOption && query.trim()) {
        event.preventDefault();
        selectOption(activeOption.value);
      }
    } else if (event.key === 'Tab' && !compositePopover) {
      event.preventDefault();
      closeListbox(false);
      if (!focusAdjacentTabStop(event.shiftKey ? -1 : 1)) focusElement(triggerRef.current ?? undefined);
    }
  };

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsidePointerDown = (event: PointerEvent) => {
      if (event.target && (rootRef.current?.contains(event.target as Node) || popoverRef.current?.contains(event.target as Node))) return;
      closeListbox(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePointerDown, true);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointerDown, true);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    syncPopoverLayout();
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncPopoverLayout);
    if (triggerRef.current) resizeObserver?.observe(triggerRef.current);
    if (popoverRef.current) resizeObserver?.observe(popoverRef.current);
    /** 拖动分栏时触发器宽度可以不变，仍需随所属面板重新定位。 */
    const boundary = props.popoverBoundarySelector ? triggerRef.current?.closest(props.popoverBoundarySelector) : null;
    if (boundary) resizeObserver?.observe(boundary);
    window.addEventListener('resize', syncPopoverLayout);
    document.addEventListener('scroll', syncPopoverLayout, true);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncPopoverLayout);
      document.removeEventListener('scroll', syncPopoverLayout, true);
    };
  }, [dualPaneLayout ? null : visibleOptions, open, props.popoverBoundarySelector, searchPlaceholder, searchable, syncPopoverLayout]);

  useEffect(() => {
    if (showGroupRail && effectiveRailGroup && activeRailGroup !== effectiveRailGroup) {
      setActiveRailGroup(effectiveRailGroup);
    }
  }, [activeRailGroup, effectiveRailGroup, showGroupRail]);

  // 只在打开时自动聚焦；方向键移动后不能把焦点抢回搜索框。
  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    // 选项已挂载即可聚焦，避免旧帧在关闭后把焦点带回退出中的菜单。
    focusElement(searchable ? (searchRef.current ?? undefined) : (optionRefs.current.get(activeValue) ?? undefined));
  }, [open, searchable]);
  useEffect(() => {
    setActiveValue(props.value);
  }, [props.value]);

  useEffect(() => {
    if (!open) return;
    if (enabledVisibleOptions.some((option) => option.value === activeValue)) return;
    setActiveValue(enabledVisibleOptions[0]?.value ?? props.value);
  }, [activeValue, enabledVisibleOptions, open, props.value]);

  const portalHost = typeof document === 'undefined' ? null : (rootRef.current?.closest('.macos-ai-app') ?? document.body);
  useNativeViewportOverlay(popoverRef, popoverPresent);
  const activeRailLabel = effectiveRailGroup === pinnedRailKey ? props.pinning?.groupLabel : effectiveRailGroup;
  const selectedSourceId = selectedOption?.groupSourceId ?? '';
  const activeSourceId = showGroupRail
    ? effectiveRailGroup === pinnedRailKey
      ? selectedSourceId
      : (providerGroups.find((group) => group.key === effectiveRailGroup)?.sourceId ?? '')
    : selectedSourceId;
  const listbox = (
    <span
      ref={listboxRef}
      id={listboxId}
      className="zeus-select-listbox"
      role={props.pinning ? 'list' : 'listbox'}
      aria-label={props.ariaLabel}
      aria-multiselectable={(!props.pinning && multiple) || undefined}
      onPointerEnter={showGroupRail ? clearAimTimer : undefined}
    >
      {visibleOptions.length > 0 ? (
        visibleOptions.map((option, index) => {
          const selected = multiple ? selectedValues.has(option.value) : option.value === props.value;
          /** 置顶区与供应商区分开判断，避免名称碰巧相同时合并标题。 */
          const pinned = pinnedOptions.includes(option);
          /** 跨供应商置顶使用统一标题，来源仍显示在模型名称下面。 */
          const group = pinned ? props.pinning?.groupLabel : option.group;
          /** 操作文案包含来源与能力标签，读屏与悬停均能区分同名模型。 */
          const badgeText = option.badges?.length ? ` ${option.badges.join(' ')}` : '';
          const optionLabel = `${option.description ?? option.group ?? ''} ${option.label}${badgeText}`.trim();
          /** 双栏切到单一供应商时隐藏每行下方重复的供应商小字，仅置顶区、搜索和单列保留。 */
          const showDescription = !showGroupRail || effectiveRailGroup === pinnedRailKey;
          const isRailGroupStart = showGroupRail && index === ungroupedOptions.length;
          return (
            <Fragment key={option.value}>
              {isRailGroupStart && ungroupedOptions.length > 0 ? <span className="zeus-select-group-divider" role="presentation" /> : null}
              {isRailGroupStart && activeRailLabel ? (
                <span className="zeus-select-pane-heading" role="presentation">
                  {effectiveRailGroup === pinnedRailKey ? <PushPinIcon size={12} weight="fill" aria-hidden="true" /> : null}
                  {activeRailLabel}
                </span>
              ) : null}
              {!showGroupRail && group && (index === 0 || pinned !== pinnedOptions.includes(visibleOptions[index - 1]!) || (!pinned && visibleOptions[index - 1]?.group !== group)) ? (
                <span className="zeus-select-option-group" role="presentation">
                  {pinned ? <PushPinIcon size={12} weight="fill" aria-hidden="true" /> : null}
                  {group}
                </span>
              ) : null}
              <span className={props.pinning ? 'zeus-select-option-row' : undefined} role={props.pinning ? 'listitem' : 'presentation'}>
                <Button
                  unstyled
                  ref={(element) => {
                    if (element) optionRefs.current.set(option.value, element);
                    else optionRefs.current.delete(option.value);
                  }}
                  id={`${listboxId}-option-${index}`}
                  type="button"
                  className="zeus-select-option"
                  role={props.pinning ? undefined : 'option'}
                  aria-label={optionLabel}
                  aria-selected={props.pinning ? undefined : selected}
                  aria-pressed={props.pinning ? selected : undefined}
                  data-selected={selected}
                  tabIndex={open && (props.pinning || option.value === activeValue) ? 0 : -1}
                  disabled={option.disabled}
                  data-value={option.value}
                  data-icon-tooltip={optionLabel}
                  data-icon-tooltip-provider={option.showIconInTrigger || undefined}
                  onFocus={() => setActiveValue(option.value)}
                  onClick={() => selectOption(option.value)}
                  onKeyDown={(event) => handleOptionKeyDown(event, option)}
                >
                  {option.icon ? (
                    <span className="zeus-select-option-icon" aria-hidden="true">
                      {option.icon}
                    </span>
                  ) : null}
                  {option.color ? <span className="zeus-select-option-color" style={{ backgroundColor: option.color }} aria-hidden="true" /> : null}
                  <span className="zeus-select-option-label">
                    {option.badges?.length ? (
                      <span className="zeus-select-option-title-line">
                        <span className="zeus-select-option-title-text">{option.label}</span>
                        {option.badges.map((badge) => (
                          <span className="zeus-select-option-badge" key={badge}>
                            {badge}
                          </span>
                        ))}
                      </span>
                    ) : (
                      option.label
                    )}
                    {showDescription && (option.description || (pinned && option.group)) ? <small className="zeus-select-option-description">{option.description ?? option.group}</small> : null}
                  </span>
                  <span className="zeus-select-option-check" aria-hidden="true">
                    {selected ? '✓' : ''}
                  </span>
                </Button>
                {props.pinning && option.value && !option.disabled ? (
                  <Button
                    unstyled
                    type="button"
                    className="zeus-select-pin"
                    aria-label={`${pinned ? props.pinning.unpinLabel : props.pinning.pinLabel} ${optionLabel}`}
                    data-icon-tooltip={`${pinned ? props.pinning.unpinLabel : props.pinning.pinLabel} ${optionLabel}`}
                    data-icon-tooltip-provider={option.showIconInTrigger ? 'parent' : undefined}
                    aria-pressed={pinned}
                    onClick={(event) => togglePin(option, event.currentTarget)}
                  >
                    <PushPinIcon size={15} weight={pinned ? 'fill' : 'regular'} aria-hidden="true" />
                  </Button>
                ) : null}
              </span>
            </Fragment>
          );
        })
      ) : (
        <span className="zeus-select-empty" role="status">
          {emptyLabel}
        </span>
      )}
    </span>
  );
  const popover = popoverPresent ? (
    <span className={portalHost === document.body ? 'macos-ai-app zeus-select-portal-root' : 'zeus-select-portal-root'} data-zeus-primitive="select-popover" data-control-size={props.size} inert={!open} aria-hidden={!open}>
      <span
        ref={popoverRef}
        id={dialogPopover ? `${rootId}-dialog` : undefined}
        role={dialogPopover ? 'dialog' : undefined}
        aria-label={dialogPopover ? props.ariaLabel : undefined}
        className={`zeus-select-popover${props.popoverClassName ? ` ${props.popoverClassName}` : ''}`}
        data-pinnable={props.pinning ? 'true' : undefined}
        data-dual-pane={dualPaneLayout ? 'true' : undefined}
        onKeyDown={handlePopoverKeyDown}
        onPointerMove={
          showGroupRail
            ? (event) => {
                const trail = pointerTrailRef.current;
                trail.push({ x: event.clientX, y: event.clientY });
                if (trail.length > 3) trail.shift();
              }
            : undefined
        }
        data-motion-surface="popover"
        data-motion-state={open ? 'open' : 'closing'}
        data-zeus-select-placement={popoverLayout?.placement ?? 'bottom'}
        style={
          popoverLayout
            ? ({
                top: popoverLayout.top,
                left: popoverLayout.left,
                width: popoverLayout.width,
                '--zeus-select-arrow-left': `${popoverLayout.arrowLeft}px`,
              } as CSSProperties)
            : { visibility: 'hidden' }
        }
      >
        {props.header ? <span className="zeus-select-header">{props.header}</span> : null}
        {searchable ? (
          <span className="zeus-select-search-row">
            <span className="zeus-select-search-icon" aria-hidden="true" />
            <input
              ref={searchRef}
              className="zeus-select-search-input"
              type="search"
              aria-label={searchPlaceholder}
              aria-controls={listboxId}
              placeholder={searchPlaceholder}
              value={query}
              onChange={(event) => handleSearchChange(event.currentTarget.value)}
              onKeyDown={handleSearchKeyDown}
            />
            <span className="zeus-select-search-width-measure" aria-hidden="true">
              {searchPlaceholder}
            </span>
          </span>
        ) : null}
        {pinSaveFailed ? (
          <span className="zeus-select-empty" role="alert">
            {props.pinning?.saveErrorLabel}
          </span>
        ) : null}
        {dualPaneLayout ? (
          <span className="zeus-select-split-body" data-searching={isSearching ? 'true' : undefined}>
            {showGroupRail ? (
              <span className="zeus-select-group-rail" role="tablist" aria-label={props.groupRail?.ariaLabel} aria-orientation="vertical" onPointerLeave={clearAimTimer}>
                {railEntries.map((entry, index) => (
                  <Fragment key={entry.key}>
                    {index === 1 && railEntries[0]?.isPinned ? <span className="zeus-select-group-rail-divider" role="presentation" /> : null}
                    <Button
                      unstyled
                      ref={(element) => {
                        if (element) railButtonRefs.current.set(entry.key, element);
                        else railButtonRefs.current.delete(entry.key);
                      }}
                      type="button"
                      role="tab"
                      className="zeus-select-group-rail-item"
                      aria-selected={entry.key === effectiveRailGroup}
                      tabIndex={open && entry.key === effectiveRailGroup ? 0 : -1}
                      data-icon-tooltip={entry.label}
                      data-icon-tooltip-provider={entry.isPinned ? undefined : true}
                      onPointerEnter={(event) => {
                        if (entry.key === effectiveRailGroup) {
                          clearAimTimer();
                          return;
                        }
                        clearAimTimer();
                        const point: PointerPoint = { x: event.clientX, y: event.clientY };
                        const target = event.currentTarget;
                        if (isMovingTowardRightPane(point, pointerTrailRef.current, listboxRef.current)) {
                          aimTimerRef.current = window.setTimeout(() => {
                            aimTimerRef.current = undefined;
                            if (target.isConnected && target.matches(':hover')) switchRailGroup(entry.key);
                          }, groupRailAimDelayMs);
                        } else {
                          switchRailGroup(entry.key);
                        }
                      }}
                      onClick={() => switchRailGroup(entry.key)}
                      onKeyDown={(event) => handleRailKeyDown(event, index)}
                    >
                      <span className="zeus-select-group-rail-icon" aria-hidden="true">
                        {entry.isPinned ? <PushPinIcon size={13} weight="fill" aria-hidden="true" /> : entry.icon}
                      </span>
                      <span className="zeus-select-group-rail-name">{entry.label}</span>
                      {entry.hasSelected ? <span className="zeus-select-group-rail-dot" aria-hidden="true" /> : null}
                    </Button>
                  </Fragment>
                ))}
              </span>
            ) : null}
            {listbox}
          </span>
        ) : (
          listbox
        )}
        {props.footer ? <span className="zeus-select-footer">{props.footer}</span> : null}
        {props.groupRail?.renderQuota?.({ activeSourceId, selectedSourceId, open })}
      </span>
    </span>
  ) : null;

  return (
    <span
      className={props.className ? `zeus-select ${props.className}` : 'zeus-select'}
      data-zeus-primitive="select"
      data-zeus-select-placement={open ? (popoverLayout?.placement ?? 'bottom') : 'bottom'}
      data-control-size={props.size}
      data-open={open || undefined}
      data-value={props.value}
      data-icon-only={props.hideSelectedLabel || undefined}
      style={props.style}
      ref={rootRef}
    >
      {/* 触发器只保留在业务布局中；popover 通过 portal 提升到应用壳层，禁止扩大表单滚动区域。 */}
      <Button
        unstyled
        ref={triggerRef}
        type="button"
        className={props.triggerClassName ? `zeus-select-trigger ${props.triggerClassName}` : 'zeus-select-trigger'}
        role={dialogPopover ? undefined : 'combobox'}
        aria-label={props.ariaLabel}
        aria-describedby={props.ariaDescribedBy}
        aria-haspopup={dialogPopover ? 'dialog' : 'listbox'}
        aria-expanded={open}
        aria-controls={dialogPopover ? `${rootId}-dialog` : listboxId}
        aria-activedescendant={open && !dialogPopover ? activeOptionId : undefined}
        data-icon-tooltip={props.triggerTooltip || props.triggerTitle}
        data-icon-tooltip-provider={selectedOption?.showIconInTrigger || undefined}
        disabled={props.disabled}
        onClick={() => (open ? closeListbox(false) : openListbox(props.value))}
        onKeyDown={handleTriggerKeyDown}
      >
        {triggerIcon ? (
          <span className="zeus-select-trigger-icon" aria-hidden="true">
            {triggerIcon}
          </span>
        ) : null}
        {selectedOption?.color ? <span className="zeus-select-value-color" style={{ backgroundColor: selectedOption.color }} aria-hidden="true" /> : null}
        {props.hideSelectedLabel ? null : <span className="zeus-select-value">{props.triggerLabel ?? selectedOption?.label ?? props.value}</span>}
        {!props.hideSelectedLabel && props.triggerSuffix ? <span className="zeus-select-trigger-suffix">{props.triggerSuffix}</span> : null}
        <span className="zeus-select-chevron" aria-hidden="true" />
      </Button>
      {popover && portalHost ? createPortal(popover, portalHost) : popover}
    </span>
  );
}

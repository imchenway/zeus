import { type RefCallback, type RefObject, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

export const transcriptViewportEstimatedRowHeightPx = 132;
export const transcriptViewportRowGapPx = 14;
export const transcriptViewportOverscanPx = 900;
export const transcriptViewportMaximumWindowRows = 48;
export const transcriptViewportMeasurementCacheLimit = 384;
/** 最近访问的会话测量缓存上限，与普通会话热缓存上限对齐，避免频繁回退估高。 */
export const transcriptViewportConversationCacheLimit = 12;
/** 冷打开长会话首帧直接全量保留的行数上限，刚好覆盖首屏底部视口，减少首次切入时的 Markdown 同步解析量。 */
const transcriptViewportInitialColdRows = 6;
/** 冷打开首帧使用紧凑预渲染缓冲（单位：CSS 像素），动画结束后再于空闲期补齐完整缓冲。 */
const transcriptViewportColdOverscanPx = 200;
/** 错开切页入场动画（160ms）后再于空闲期补挂短会话剩余行，避免动画期掉帧。 */
const transcriptViewportWarmExpandDelayMs = 190;
/** 后台窗口可能暂停动画帧，测量投影最多等待 80 毫秒。 */
const transcriptViewportUpdateFallbackMs = 80;
/** 忽略小于 1 像素的视口浮点抖动，避免与行高 0.5 像素更新阈值冲突形成同步重绘环。 */
const transcriptViewportScrollEpsilonPx = 1;
/** 滚动停稳后再采集宽变阅读锚点，避免连续滚动期间同步扫描整页块级 DOM。 */
const transcriptViewportWidthAnchorDelayMs = 120;

/** 比较两次视口坐标是否在亚像素误差范围内，避免高分屏滚动锚定引发无意义重绘。 */
function sameViewportMetric(left: number | null, right: number | null): boolean {
  if (left === right) return true;
  return left !== null && right !== null && Math.abs(left - right) < transcriptViewportScrollEpsilonPx;
}

/** 一份会话缓存同时记录适用宽度，宽度变化会使 Markdown 高度失效。 */
interface TranscriptConversationMeasurementCache {
  measurements: TranscriptRowMeasurementCache;
  width: number | null;
  /** 字体和缩放变化使同一宽度的测量也失效。 */
  typography: string | null;
  /** 只保存布局签名，不保存行、正文或 DOM。 */
  signatures: Map<string, string>;
}

/** 模块级小型 LRU，只保存数值测量，不持有 DOM 或正文。 */
const transcriptConversationMeasurementCaches = new Map<string, TranscriptConversationMeasurementCache>();

export type TranscriptViewportSlot = { kind: 'row'; key: string; rowKey: string; index: number } | { kind: 'spacer'; key: string; height: number; startIndex: number; endIndex: number };

export interface TranscriptViewportProjection {
  slots: TranscriptViewportSlot[];
  renderedRowCount: number;
  pinnedRowCount: number;
  windowStartIndex: number;
  windowEndIndex: number;
  estimatedTotalHeight: number;
}

/** 比较两次投影的可见行与占位高度是否等价，等价时跳过无意义的整树重渲染。 */
function sameProjectionSlots(left: TranscriptViewportProjection, right: TranscriptViewportProjection): boolean {
  if (
    left.renderedRowCount !== right.renderedRowCount ||
    left.pinnedRowCount !== right.pinnedRowCount ||
    left.windowStartIndex !== right.windowStartIndex ||
    left.windowEndIndex !== right.windowEndIndex ||
    left.slots.length !== right.slots.length
  ) {
    return false;
  }
  for (let index = 0; index < left.slots.length; index += 1) {
    const a = left.slots[index]!;
    const b = right.slots[index]!;
    if (a.kind !== b.kind || a.key !== b.key) return false;
    if (a.kind === 'spacer' && b.kind === 'spacer' && Math.abs(a.height - b.height) >= 0.5) return false;
  }
  return true;
}

/** 只保存最近测量值；淘汰后按稳定行身份和保守估高恢复，不保留 DOM 或正文。 */
export class TranscriptRowMeasurementCache {
  private readonly entries = new Map<string, number>();

  constructor(readonly limit = transcriptViewportMeasurementCacheLimit) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Transcript measurement cache limit must be a positive integer.');
  }

  get size(): number {
    return this.entries.size;
  }

  /** 内容布局变化时只丢弃该行的旧尺寸。 */
  forget(key: string): void {
    this.entries.delete(key);
  }

  peek(key: string): number | undefined {
    return this.entries.get(key);
  }

  /** 零高度也是有效测量，空行移出窗口后不能恢复为估高占位。 */
  remember(key: string, height: number): void {
    if (!key || !Number.isFinite(height) || height < 0) return;
    this.entries.delete(key);
    this.entries.set(key, height);
    while (this.entries.size > this.limit) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

/**
 * 稳定身份的变高行布局。滚动时只做二分和窗口投影；行集合变化时才重建前缀树。
 * 基础 DOM 永远不超过 maximumWindowRows，活动、展开和焦点行作为显式保留项附加。
 */
export class TranscriptViewportLayout {
  private rowKeys: string[] = [];
  private readonly indexByKey = new Map<string, number>();
  private heights = new Float64Array(0);
  private heightTree = new Float64Array(1);

  constructor(
    private readonly estimatedRowHeight = transcriptViewportEstimatedRowHeightPx,
    private readonly rowGap = transcriptViewportRowGapPx,
  ) {
    if (!Number.isFinite(estimatedRowHeight) || estimatedRowHeight <= 0) throw new Error('Transcript estimated row height must be positive.');
    if (!Number.isFinite(rowGap) || rowGap < 0) throw new Error('Transcript row gap must be non-negative.');
  }

  syncKeys(rowKeys: readonly string[], measurements: TranscriptRowMeasurementCache, estimateRowHeight?: (rowKey: string) => number): void {
    if (this.sameKeys(rowKeys)) return;
    this.rowKeys = [...rowKeys];
    this.indexByKey.clear();
    this.heights = new Float64Array(rowKeys.length);
    this.heightTree = new Float64Array(rowKeys.length + 1);
    rowKeys.forEach((key, index) => {
      if (this.indexByKey.has(key)) throw new Error(`Transcript row identity is not unique: ${key}`);
      this.indexByKey.set(key, index);
      const height = measurements.peek(key) ?? nonNegativeMetric(estimateRowHeight?.(key), this.estimatedRowHeight);
      this.heights[index] = height;
      this.addHeight(index, height);
    });
  }

  /** 仅使一个屏外行回到估高，不重建全会话高度树。 */
  invalidateRow(rowKey: string, estimatedHeight?: number): void {
    const index = this.indexByKey.get(rowKey);
    if (index === undefined) return;
    const nextHeight = nonNegativeMetric(estimatedHeight, this.estimatedRowHeight);
    const previous = this.heights[index] ?? this.estimatedRowHeight;
    this.heights[index] = nextHeight;
    this.addHeight(index, nextHeight - previous);
  }

  /** 返回行在当前虚拟列表中的位置，用于按文档顺序累计上方行高变化。 */
  rowIndex(rowKey: string): number | undefined {
    return this.indexByKey.get(rowKey);
  }

  /** 返回指定行当前记录的高度（单位：CSS 像素）。 */
  rowHeight(rowKey: string): number | undefined {
    const index = this.indexByKey.get(rowKey);
    return index === undefined ? undefined : this.heights[index];
  }

  /** 同步真实高度，包括收起后的空行，保持挂载行与占位层的滚动尺度一致。 */
  updateMeasuredHeight(rowKey: string, height: number, measurements: TranscriptRowMeasurementCache): boolean {
    const index = this.indexByKey.get(rowKey);
    if (index === undefined || !Number.isFinite(height) || height < 0) return false;
    measurements.remember(rowKey, height);
    const previous = this.heights[index] ?? this.estimatedRowHeight;
    if (Math.abs(previous - height) < 0.5) return false;
    this.heights[index] = height;
    this.addHeight(index, height - previous);
    return true;
  }

  project(input: {
    scrollTop: number | null;
    viewportHeight: number;
    pinnedRowKeys?: ReadonlySet<string>;
    overscanPx?: number;
    maximumWindowRows?: number;
    /** 低于此行数的短会话完整保留在 DOM 中，避免滚动时重建图片、图表和失败状态。 */
    eagerRetainLimit?: number;
  }): TranscriptViewportProjection {
    const rowCount = this.rowKeys.length;
    const estimatedTotalHeight = this.totalHeight();
    if (rowCount === 0) {
      return { slots: [], renderedRowCount: 0, pinnedRowCount: 0, windowStartIndex: 0, windowEndIndex: -1, estimatedTotalHeight };
    }
    const viewportHeight = positiveMetric(input.viewportHeight, 720);
    const overscan = nonNegativeMetric(input.overscanPx, transcriptViewportOverscanPx);
    const maximumWindowRows = positiveInteger(input.maximumWindowRows, transcriptViewportMaximumWindowRows);
    const eagerRetainLimit = Math.min(maximumWindowRows, nonNegativeMetric(input.eagerRetainLimit, maximumWindowRows));
    const scrollTop = input.scrollTop === null ? Math.max(0, estimatedTotalHeight - viewportHeight) : Math.min(Math.max(0, input.scrollTop), Math.max(0, estimatedTotalHeight - viewportHeight));
    const targetStart = Math.max(0, scrollTop - overscan);
    const targetEnd = Math.min(estimatedTotalHeight, scrollTop + viewportHeight + overscan);
    // 已在 DOM 预算内的短会话完整保留，滚动不能反复重建图片、图表和读取失败状态。
    let windowStartIndex = rowCount <= eagerRetainLimit ? 0 : this.firstIndexEndingAtOrAfter(targetStart);
    let windowEndIndex = rowCount <= eagerRetainLimit ? rowCount - 1 : this.lastIndexStartingAtOrBefore(targetEnd);
    if (windowEndIndex < windowStartIndex) windowEndIndex = windowStartIndex;
    if (windowEndIndex - windowStartIndex + 1 > maximumWindowRows) {
      const centerIndex = this.firstIndexEndingAtOrAfter(scrollTop + viewportHeight / 2);
      windowStartIndex = Math.max(windowStartIndex, centerIndex - Math.floor(maximumWindowRows / 2));
      windowEndIndex = Math.min(rowCount - 1, windowStartIndex + maximumWindowRows - 1);
      windowStartIndex = Math.max(0, windowEndIndex - maximumWindowRows + 1);
    }

    const renderedIndices = new Set<number>();
    for (let index = windowStartIndex; index <= windowEndIndex; index += 1) renderedIndices.add(index);
    let pinnedRowCount = 0;
    for (const rowKey of input.pinnedRowKeys ?? []) {
      const index = this.indexByKey.get(rowKey);
      if (index === undefined || renderedIndices.has(index)) continue;
      renderedIndices.add(index);
      pinnedRowCount += 1;
    }
    const ordered = [...renderedIndices].sort((left, right) => left - right);
    const slots: TranscriptViewportSlot[] = [];
    let nextIndex = 0;
    for (const index of ordered) {
      if (index > nextIndex) slots.push(this.spacer(nextIndex, index - 1));
      const rowKey = this.rowKeys[index]!;
      slots.push({ kind: 'row', key: `row:${rowKey}`, rowKey, index });
      nextIndex = index + 1;
    }
    if (nextIndex < rowCount) slots.push(this.spacer(nextIndex, rowCount - 1));
    return {
      slots,
      renderedRowCount: ordered.length,
      pinnedRowCount,
      windowStartIndex,
      windowEndIndex,
      estimatedTotalHeight,
    };
  }

  private sameKeys(next: readonly string[]): boolean {
    return this.rowKeys.length === next.length && this.rowKeys.every((key, index) => key === next[index]);
  }

  private spacer(startIndex: number, endIndex: number): TranscriptViewportSlot {
    // 顶/底占位固定复用同一 DOM 节点，窗口移动时仅更新高度，避免频繁卸载重插干扰浏览器滚动锚定。
    const key = startIndex === 0 ? 'spacer:top' : endIndex === this.rowKeys.length - 1 ? 'spacer:bottom' : `spacer:${this.rowKeys[startIndex] ?? String(startIndex)}:${this.rowKeys[endIndex] ?? String(endIndex)}`;
    return {
      kind: 'spacer',
      key,
      height: Math.max(0, this.rowEnd(endIndex) - this.rowStart(startIndex)),
      startIndex,
      endIndex,
    };
  }

  private totalHeight(): number {
    if (this.rowKeys.length === 0) return 0;
    return this.prefixHeight(this.rowKeys.length) + this.rowGap * (this.rowKeys.length - 1);
  }

  private rowStart(index: number): number {
    return this.prefixHeight(index) + this.rowGap * index;
  }

  private rowEnd(index: number): number {
    return this.rowStart(index) + (this.heights[index] ?? this.estimatedRowHeight);
  }

  private firstIndexEndingAtOrAfter(offset: number): number {
    let low = 0;
    let high = this.rowKeys.length - 1;
    let result = high;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (this.rowEnd(middle) >= offset) {
        result = middle;
        high = middle - 1;
      } else {
        low = middle + 1;
      }
    }
    return result;
  }

  private lastIndexStartingAtOrBefore(offset: number): number {
    let low = 0;
    let high = this.rowKeys.length - 1;
    let result = 0;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (this.rowStart(middle) <= offset) {
        result = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return result;
  }

  private addHeight(index: number, delta: number): void {
    for (let cursor = index + 1; cursor < this.heightTree.length; cursor += cursor & -cursor) this.heightTree[cursor] += delta;
  }

  private prefixHeight(exclusiveIndex: number): number {
    let total = 0;
    for (let cursor = exclusiveIndex; cursor > 0; cursor -= cursor & -cursor) total += this.heightTree[cursor] ?? 0;
    return total;
  }
}

interface RowBinding {
  element: HTMLElement | null;
  callback: RefCallback<HTMLElement>;
}

export interface TranscriptViewportAnchor {
  itemKey: string | null;
  rowKey: string | null;
  topOffset: number | null;
  /** 条目被正文接管后，仍可按同一外层行的位置补偿；单位为 CSS 像素。 */
  rowTopOffset?: number | null;
  scrollHeight: number;
  scrollTop: number;
  /** 原条目被删除时，依次尝试后继和前驱；只保存可见窗口的短位置元数据。 */
  neighbors?: Array<{ itemKey: string; topOffset: number }>;
}

/** 解析视口首条真实内容和它所在的虚拟行。 */
function findTranscriptViewportAnchor(container: HTMLElement) {
  const containerRect = container.getBoundingClientRect();
  /** 先锚定过程组内的真实条目，找不到时再退回虚拟行。 */
  const visible = (element: HTMLElement): boolean => {
    const rect = element.getBoundingClientRect();
    return rect.bottom >= containerRect.top && rect.top <= containerRect.bottom;
  };
  const itemElements = [...container.querySelectorAll<HTMLElement>('[data-transcript-item-key]')];
  const itemElement = itemElements.find(visible);
  const anchorElement = itemElement ?? [...container.querySelectorAll<HTMLElement>('.session-transcript-window-row[data-transcript-row-key]')].find(visible);
  const rowElement = anchorElement?.closest<HTMLElement>('.session-transcript-window-row[data-transcript-row-key]');
  return { containerRect, itemElements, itemElement, anchorElement, rowElement };
}

/** 滚动时只需要行身份，避免为导航刻度测量所有邻近条目的偏移。 */
export function transcriptViewportReadingRowKey(container: HTMLElement): string | null {
  return findTranscriptViewportAnchor(container).rowElement?.dataset.transcriptRowKey ?? null;
}

/** 记录一次恢复所需的条目身份和屏内坐标。 */
export function captureTranscriptViewportAnchor(container: HTMLElement): TranscriptViewportAnchor {
  const { containerRect, itemElements, itemElement, anchorElement, rowElement } = findTranscriptViewportAnchor(container);
  const itemIndex = itemElement ? itemElements.indexOf(itemElement) : -1;
  return {
    itemKey: itemElement?.dataset.transcriptItemKey ?? null,
    rowKey: rowElement?.dataset.transcriptRowKey ?? null,
    topOffset: anchorElement ? anchorElement.getBoundingClientRect().top - containerRect.top : null,
    rowTopOffset: rowElement ? rowElement.getBoundingClientRect().top - containerRect.top : null,
    scrollHeight: container.scrollHeight,
    scrollTop: container.scrollTop,
    neighbors:
      itemIndex < 0
        ? []
        : [...itemElements.slice(itemIndex + 1), ...itemElements.slice(0, itemIndex).reverse()].map((element) => ({ itemKey: element.dataset.transcriptItemKey!, topOffset: element.getBoundingClientRect().top - containerRect.top })),
  };
}

/** 恢复会话阅读点或顶端前插前的可见内容。 */
export function restoreTranscriptViewportAnchor(container: HTMLElement, anchor: TranscriptViewportAnchor): void {
  let anchorElement = anchor.itemKey
    ? [...container.querySelectorAll<HTMLElement>('[data-transcript-item-key]')].find((item) => item.dataset.transcriptItemKey === anchor.itemKey)
    : anchor.rowKey
      ? [...container.querySelectorAll<HTMLElement>('.session-transcript-window-row[data-transcript-row-key]')].find((row) => row.dataset.transcriptRowKey === anchor.rowKey)
      : undefined;
  let topOffset = anchor.topOffset;
  if (!anchorElement) {
    const elements = new Map([...container.querySelectorAll<HTMLElement>('[data-transcript-item-key]')].map((element) => [element.dataset.transcriptItemKey, element]));
    const neighbor = anchor.neighbors?.find((candidate) => elements.has(candidate.itemKey));
    if (neighbor) {
      anchorElement = elements.get(neighbor.itemKey);
      topOffset = neighbor.topOffset;
    }
  }
  // 图片、正文异步接管内部条目时，优先保住仍在窗口中的外层行。
  if (!anchorElement && anchor.rowKey && anchor.rowTopOffset != null) {
    anchorElement = [...container.querySelectorAll<HTMLElement>('.session-transcript-window-row[data-transcript-row-key]')].find((row) => row.dataset.transcriptRowKey === anchor.rowKey);
    topOffset = anchor.rowTopOffset;
  }
  if (anchorElement && topOffset !== null) {
    const nextOffset = anchorElement.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTop += nextOffset - topOffset;
  } else {
    container.scrollTop = anchor.scrollTop + (container.scrollHeight - anchor.scrollHeight);
  }
}

/** 仅存内存的宽变阅读锚点，优先锚定长消息内首个可见块元素，避免折行漂移。 */
interface ViewportWidthAnchor {
  rowKey: string | null;
  itemKey: string | null;
  blockElement: HTMLElement | null;
  blockTopOffset: number | null;
  itemTopOffset: number | null;
  rowTopOffset: number | null;
}

/** 可在长消息内部精确锚定的块级内容选择器，覆盖普通 Markdown、markstream 与 Streamdown 容器。 */
const viewportAnchorBlockSelector =
  ':is(.session-markdown, .session-markdown > .markstream-react > .node-slot, .session-markdown > .markstream-react > .node-slot > .node-content, .session-markdown > .session-streamdown-root) > :where(h1, h2, h3, h4, h5, h6, p, ul, ol, blockquote, pre, .session-markdown-table-block, .session-code-block)';

/** 采集当前首条可见阅读块（优先块顶完全在视口内），供宽变重排或虚拟列表失锚后复原。 */
function captureViewportWidthAnchor(container: HTMLElement): ViewportWidthAnchor | null {
  const { containerRect, itemElement, rowElement } = findTranscriptViewportAnchor(container);
  if (!itemElement && !rowElement) return null;
  const scope = itemElement ?? rowElement!;
  let blockElement: HTMLElement | null = null;
  let partialBlockElement: HTMLElement | null = null;
  for (const candidate of scope.querySelectorAll<HTMLElement>(viewportAnchorBlockSelector)) {
    const rect = candidate.getBoundingClientRect();
    if (rect.height < 1) continue;
    if (rect.bottom < containerRect.top) continue;
    if (rect.top > containerRect.bottom) break;
    if (!partialBlockElement) {
      partialBlockElement = candidate;
      // 大表格顶部已滚出视口时，进一步精确锚定视口顶端可见行。
      if (candidate.classList.contains('session-markdown-table-block') && rect.top < containerRect.top) {
        for (const tr of candidate.querySelectorAll<HTMLElement>('tbody > tr')) {
          const trRect = tr.getBoundingClientRect();
          if (trRect.height >= 1 && trRect.bottom >= containerRect.top && trRect.top <= containerRect.bottom) {
            partialBlockElement = tr;
            break;
          }
        }
      }
    }
    if (rect.top >= containerRect.top) {
      blockElement = candidate;
      break;
    }
  }
  blockElement ??= partialBlockElement;
  return {
    rowKey: rowElement?.dataset.transcriptRowKey ?? null,
    itemKey: itemElement?.dataset.transcriptItemKey ?? null,
    blockElement,
    blockTopOffset: blockElement ? blockElement.getBoundingClientRect().top - containerRect.top : null,
    itemTopOffset: itemElement ? itemElement.getBoundingClientRect().top - containerRect.top : null,
    rowTopOffset: rowElement ? rowElement.getBoundingClientRect().top - containerRect.top : null,
  };
}

/** 重排后把原阅读块拉回相同视口纵坐标；仅在偏移超过阈值时写入 scrollTop 并返回 true。 */
function restoreViewportWidthAnchor(container: HTMLElement, anchor: ViewportWidthAnchor, thresholdPx = 0.5): boolean {
  const containerTop = container.getBoundingClientRect().top;
  if (anchor.blockElement?.isConnected && container.contains(anchor.blockElement) && anchor.blockTopOffset !== null) {
    const delta = anchor.blockElement.getBoundingClientRect().top - containerTop - anchor.blockTopOffset;
    if (Math.abs(delta) >= thresholdPx) {
      container.scrollTop += delta;
      return true;
    }
    return false;
  }
  const itemElement = anchor.itemKey ? [...container.querySelectorAll<HTMLElement>('[data-transcript-item-key]')].find((element) => element.dataset.transcriptItemKey === anchor.itemKey) : undefined;
  if (itemElement && anchor.itemTopOffset !== null) {
    const delta = itemElement.getBoundingClientRect().top - containerTop - anchor.itemTopOffset;
    if (Math.abs(delta) >= thresholdPx) {
      container.scrollTop += delta;
      return true;
    }
    return false;
  }
  const rowElement = anchor.rowKey ? [...container.querySelectorAll<HTMLElement>('.session-transcript-window-row[data-transcript-row-key]')].find((row) => row.dataset.transcriptRowKey === anchor.rowKey) : undefined;
  if (rowElement && anchor.rowTopOffset !== null) {
    const delta = rowElement.getBoundingClientRect().top - containerTop - anchor.rowTopOffset;
    if (Math.abs(delta) >= thresholdPx) {
      container.scrollTop += delta;
      return true;
    }
    return false;
  }
  return false;
}

export function useTranscriptViewportVirtualizer(input: {
  scopeKey: string | null;
  rowKeys: readonly string[];
  pinnedRowKeys: ReadonlySet<string>;
  containerRef: RefObject<HTMLElement | null>;
  /** 会话处于后台驻留隐藏态时暂停测量与观察，防止 0 宽读数清空行高缓存。 */
  visible?: boolean;
  isFollowingLatest?: () => boolean;
  onFollowingLatestGeometryChange?: () => void;
  /** 当前行的内容与展开元数据签名。 */
  rowLayoutSignature?: (rowKey: string) => string;
  /** 未测量行的初始估高（单位：CSS 像素），避免 1px 占位按 132px 估高导致挂载塌陷。 */
  estimateRowHeight?: (rowKey: string) => number;
}) {
  const visible = input.visible ?? true;
  const visibleRef = useRef(visible);
  /** 记录上一轮提交的可见态，用于区分热切回前台与持续可见期更新。 */
  const previousLayoutVisibleRef = useRef(visible);
  visibleRef.current = visible;
  const scopeRef = useRef(input.scopeKey);
  const layoutSignatureRef = useRef(input.rowLayoutSignature);
  layoutSignatureRef.current = input.rowLayoutSignature;
  const estimateRowHeightRef = useRef(input.estimateRowHeight);
  estimateRowHeightRef.current = input.estimateRowHeight;
  const cacheRef = useRef(conversationMeasurementCache(input.scopeKey).measurements);
  const layoutRef = useRef(new TranscriptViewportLayout());
  const bindingsRef = useRef(new Map<string, RowBinding>());
  const rowObserverRef = useRef<ResizeObserver | null>(null);
  const windowElementRef = useRef<HTMLElement | null>(null);
  const windowObserverRef = useRef<ResizeObserver | null>(null);
  const updateFrameRef = useRef<number | null>(null);
  /** 动画帧暂停时仍提交待处理行高，不留下过期的空白占位窗口。 */
  const updateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 历史阅读态在投影提交后按帧对账滚动位置，避免在 useLayoutEffect 中形成同步更新环。 */
  const viewportSyncFrameRef = useRef<number | null>(null);
  /** 稳定宽度下记录的最近阅读锚点，供容器缩宽/扩宽后恢复位置。 */
  const lastWidthAnchorRef = useRef<ViewportWidthAnchor | null>(null);
  /** 宽度变化期间待二次校准的阅读锚点，避免虚拟投影更新后再产生漂移。 */
  const pendingWidthAnchorRef = useRef<ViewportWidthAnchor | null>(null);
  /** 虚拟窗口或行集提交前采集的屏内锚点，仅在浏览器原生锚定失锚时绘制前补回残差。 */
  const pendingCommitAnchorRef = useRef<ViewportWidthAnchor | null>(null);
  /** 历史阅读态最近一次已知的真实 scrollTop，供上方已挂载行异步变高时核对原生锚定残差。 */
  const lastObservedScrollTopRef = useRef<number | null>(null);
  /** 记录上一轮已提交的预热阶段，避免并发过渡渲染采集过期视口锚点。 */
  const previousWarmModeRef = useRef<'full' | 'scrolling' | null>(null);
  const widthAnchorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 最新视口坐标留在 ref，仅当窗口槽位或占位高度变化时才递增版本触发 React 重渲染。 */
  const viewportRef = useRef<{ scopeKey: string | null; scrollTop: number | null; viewportHeight: number }>({ scopeKey: input.scopeKey, scrollTop: null, viewportHeight: 720 });
  const committedProjectionRef = useRef<{ scopeKey: string | null; projection: TranscriptViewportProjection } | null>(null);
  const projectionConfigRef = useRef<{ pinnedRowKeys: ReadonlySet<string>; overscanPx: number; eagerRetainLimit: number }>({
    pinnedRowKeys: input.pinnedRowKeys,
    overscanPx: transcriptViewportOverscanPx,
    eagerRetainLimit: transcriptViewportMaximumWindowRows,
  });
  const [projectionVersion, setProjectionVersion] = useState(0);
  /** 冷打开长会话首帧仅挂载末尾视口行，待切页入场动画结束再按空闲期展开剩余短会话行。 */
  const [warmStage, setWarmStage] = useState<{ scopeKey: string | null; mode: 'full' | 'scrolling' } | null>(null);

  if (scopeRef.current !== input.scopeKey) {
    rowObserverRef.current?.disconnect();
    bindingsRef.current.clear();
    if (viewportSyncFrameRef.current !== null) {
      cancelAnimationFrame(viewportSyncFrameRef.current);
      viewportSyncFrameRef.current = null;
    }
    if (widthAnchorTimerRef.current !== null) {
      clearTimeout(widthAnchorTimerRef.current);
      widthAnchorTimerRef.current = null;
    }
    cacheRef.current = conversationMeasurementCache(input.scopeKey).measurements;
    layoutRef.current = new TranscriptViewportLayout();
    viewportRef.current = { scopeKey: input.scopeKey, scrollTop: null, viewportHeight: 720 };
    committedProjectionRef.current = null;
    lastWidthAnchorRef.current = null;
    pendingWidthAnchorRef.current = null;
    pendingCommitAnchorRef.current = null;
    lastObservedScrollTopRef.current = null;
    previousWarmModeRef.current = null;
    scopeRef.current = input.scopeKey;
  }
  const layout = layoutRef.current;
  layout.syncKeys(input.rowKeys, cacheRef.current, estimateRowHeightRef.current);

  const activeWarmMode = warmStage?.scopeKey === input.scopeKey ? warmStage.mode : null;
  const needsColdWarmup = activeWarmMode === null && input.rowKeys.length > transcriptViewportInitialColdRows;

  useEffect(() => {
    if (!visible || !needsColdWarmup) return;
    let idleHandle: number | null = null;
    const commitWarmup = () => {
      idleHandle = null;
      if (!visibleRef.current) return;
      // 仍在底部跟随时补齐完整短会话保留预算；若用户已上滑则只恢复大缓冲，避免顶部插入引发位移。
      const mode = input.isFollowingLatest?.() === false ? 'scrolling' : 'full';
      startTransition(() => {
        setWarmStage({ scopeKey: input.scopeKey, mode });
      });
    };
    const timer = window.setTimeout(() => {
      if (typeof window.requestIdleCallback === 'function') {
        idleHandle = window.requestIdleCallback(commitWarmup, { timeout: 300 });
      } else {
        commitWarmup();
      }
    }, transcriptViewportWarmExpandDelayMs);
    return () => {
      window.clearTimeout(timer);
      if (idleHandle !== null && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleHandle);
    };
  }, [input.isFollowingLatest, input.scopeKey, needsColdWarmup, visible]);

  const clearWidthAnchorTimer = useCallback(() => {
    if (widthAnchorTimerRef.current !== null) {
      clearTimeout(widthAnchorTimerRef.current);
      widthAnchorTimerRef.current = null;
    }
  }, []);

  /** 滚动停稳后再采集宽变阅读锚点，避免连续滚动期间高频扫描块级 DOM。 */
  const scheduleWidthAnchorCapture = useCallback(
    (container: HTMLElement) => {
      clearWidthAnchorTimer();
      if (input.isFollowingLatest?.()) {
        lastWidthAnchorRef.current = null;
        return;
      }
      widthAnchorTimerRef.current = setTimeout(() => {
        widthAnchorTimerRef.current = null;
        if (!visibleRef.current || !container.isConnected || pendingWidthAnchorRef.current) return;
        const cachedWidth = conversationMeasurementCache(scopeRef.current).width;
        if (cachedWidth !== null && Math.abs(cachedWidth - container.clientWidth) > 1) return;
        lastWidthAnchorRef.current = input.isFollowingLatest?.() ? null : captureViewportWidthAnchor(container);
      }, transcriptViewportWidthAnchorDelayMs);
    },
    [clearWidthAnchorTimer, input.isFollowingLatest],
  );

  /** 按最新坐标与高度树试算窗口，仅当渲染行集合或占位高度变化时才提交 React 重渲染。 */
  const commitProjectionIfChanged = useCallback(() => {
    const committed = committedProjectionRef.current;
    if (!committed || committed.scopeKey !== scopeRef.current) {
      setProjectionVersion((version) => version + 1);
      return;
    }
    const following = Boolean(input.isFollowingLatest?.());
    const container = input.containerRef.current;
    // 测量更新的 rAF 可能早于滚动对账执行，历史阅读态投影前先同步实时 scrollTop，避免用过期坐标错算窗口。
    if (!following && visibleRef.current && container?.isConnected && container.clientHeight >= 1) {
      const liveScrollTop = container.scrollTop;
      const liveViewportHeight = positiveMetric(container.clientHeight, viewportRef.current.viewportHeight);
      viewportRef.current = { scopeKey: scopeRef.current, scrollTop: liveScrollTop, viewportHeight: liveViewportHeight };
      lastObservedScrollTopRef.current = liveScrollTop;
    }
    const currentViewport = viewportRef.current.scopeKey === scopeRef.current ? viewportRef.current : { scopeKey: scopeRef.current, scrollTop: null, viewportHeight: 720 };
    const config = projectionConfigRef.current;
    const next = layoutRef.current.project({
      scrollTop: following ? null : currentViewport.scrollTop,
      viewportHeight: currentViewport.viewportHeight,
      pinnedRowKeys: config.pinnedRowKeys,
      overscanPx: config.overscanPx,
      eagerRetainLimit: config.eagerRetainLimit,
    });
    if (!sameProjectionSlots(committed.projection, next)) {
      setProjectionVersion((version) => version + 1);
    }
  }, [input.containerRef, input.isFollowingLatest]);

  /** 一帧内多行的高度变化只试算并按需提交一次占位投影。 */
  const scheduleMeasurementUpdate = useCallback(() => {
    if (updateFrameRef.current !== null) return;
    /** 动画帧与后备定时器只允许其中一个提交本批测量。 */
    const flush = (): void => {
      if (updateFrameRef.current !== null) cancelAnimationFrame(updateFrameRef.current);
      if (updateTimerRef.current !== null) clearTimeout(updateTimerRef.current);
      updateFrameRef.current = null;
      updateTimerRef.current = null;
      commitProjectionIfChanged();
    };
    updateFrameRef.current = requestAnimationFrame(flush);
    updateTimerRef.current = setTimeout(flush, transcriptViewportUpdateFallbackMs);
  }, [commitProjectionIfChanged]);

  /** 记录行的实测高度并返回本次变化量（单位：CSS 像素）；未变化时返回 0。 */
  const measureElement = useCallback(
    (element: HTMLElement, measuredHeight?: number): number => {
      // 未进入布局或祖先隐藏时没有有效尺寸；有布局框的零高度行仍须记录。
      if (!visibleRef.current || element.getClientRects().length === 0) return 0;
      const rowKey = element.dataset.transcriptRowKey;
      if (!rowKey) return 0;
      const height = measuredHeight ?? element.getBoundingClientRect().height;
      const cache = conversationMeasurementCache(scopeRef.current);
      if (layoutSignatureRef.current) cache.signatures.set(rowKey, layoutSignatureRef.current(rowKey));
      while (cache.signatures.size > transcriptViewportMeasurementCacheLimit) cache.signatures.delete(cache.signatures.keys().next().value!);
      const previous = layoutRef.current.rowHeight(rowKey);
      if (!layoutRef.current.updateMeasuredHeight(rowKey, height, cacheRef.current)) return 0;
      scheduleMeasurementUpdate();
      if (input.isFollowingLatest?.()) input.onFollowingLatestGeometryChange?.();
      return previous === undefined ? 0 : height - previous;
    },
    [input.isFollowingLatest, input.onFollowingLatestGeometryChange, scheduleMeasurementUpdate],
  );

  /** 对严格位于视口上方的已挂载行高度变化执行绘制前残差补偿，仅在原生 overflow-anchor 未完全抵消时写入 scrollTop。 */
  const compensateAboveViewportDeltas = useCallback(
    (container: HTMLElement | null, changedRows: Array<{ rowKey: string; bottom: number; delta: number }>): void => {
      if (!container?.isConnected || input.isFollowingLatest?.() || pendingWidthAnchorRef.current) return;
      const baselineScrollTop = lastObservedScrollTopRef.current;
      if (baselineScrollTop === null || baselineScrollTop < transcriptViewportScrollEpsilonPx) {
        lastObservedScrollTopRef.current = container.scrollTop;
        return;
      }
      if (changedRows.length > 1) {
        changedRows.sort((left, right) => (layoutRef.current.rowIndex(left.rowKey) ?? 0) - (layoutRef.current.rowIndex(right.rowKey) ?? 0));
      }
      const containerTop = container.getBoundingClientRect().top;
      const scrollDelta = container.scrollTop - baselineScrollTop;
      let aboveDelta = 0;
      for (const row of changedRows) {
        // 按文档序还原该行变化前的视口底边；首次进入视口即可停止，避免依赖未测量的估高树索引。
        const previousBottom = row.bottom - row.delta - aboveDelta + scrollDelta;
        if (previousBottom > containerTop + transcriptViewportScrollEpsilonPx) break;
        aboveDelta += row.delta;
      }
      if (Math.abs(aboveDelta) >= transcriptViewportScrollEpsilonPx) {
        const rawResidual = aboveDelta - scrollDelta;
        const residual = aboveDelta > 0 ? Math.max(0, Math.min(aboveDelta, rawResidual)) : Math.min(0, Math.max(aboveDelta, rawResidual));
        if (Math.abs(residual) >= transcriptViewportScrollEpsilonPx) {
          container.scrollTop += residual;
          viewportRef.current = {
            scopeKey: scopeRef.current,
            scrollTop: container.scrollTop,
            viewportHeight: positiveMetric(container.clientHeight, viewportRef.current.viewportHeight),
          };
        }
      }
      lastObservedScrollTopRef.current = container.scrollTop;
    },
    [input.isFollowingLatest],
  );

  useLayoutEffect(() => {
    if (!visible || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver((entries) => {
      if (!visibleRef.current) return;
      const changedRows: Array<{ rowKey: string; bottom: number; delta: number }> = [];
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        const rowKey = element.dataset.transcriptRowKey;
        if (!rowKey || element.getClientRects().length === 0) continue;
        const rect = element.getBoundingClientRect();
        const delta = measureElement(element, rect.height);
        if (delta !== 0) changedRows.push({ rowKey, bottom: rect.bottom, delta });
      }
      if (changedRows.length > 0) compensateAboveViewportDeltas(input.containerRef.current, changedRows);
    });
    rowObserverRef.current = observer;
    for (const binding of bindingsRef.current.values()) {
      if (binding.element) observer.observe(binding.element);
    }
    return () => {
      observer.disconnect();
      if (rowObserverRef.current === observer) rowObserverRef.current = null;
    };
  }, [compensateAboveViewportDeltas, input.containerRef, input.scopeKey, measureElement, visible]);

  useLayoutEffect(() => {
    const liveKeys = new Set(input.rowKeys);
    for (const [key, binding] of bindingsRef.current) {
      if (liveKeys.has(key)) continue;
      if (binding.element) rowObserverRef.current?.unobserve(binding.element);
      bindingsRef.current.delete(key);
    }
  }, [input.rowKeys]);

  /** 容器宽度或字体变化时重建高度树，并在历史阅读态下以宽变前锚点锁住视口位置。 */
  const rebuildLayoutForWidth = useCallback(
    (container: HTMLElement, nextCache: TranscriptConversationMeasurementCache, nextWidth: number, typography?: string): void => {
      clearWidthAnchorTimer();
      const anchor = !input.isFollowingLatest?.() ? (pendingWidthAnchorRef.current ?? lastWidthAnchorRef.current) : null;
      if (anchor) {
        pendingWidthAnchorRef.current = anchor;
        restoreViewportWidthAnchor(container, anchor);
      }
      nextCache.measurements = new TranscriptRowMeasurementCache();
      nextCache.width = nextWidth;
      if (typography !== undefined) nextCache.typography = typography;
      cacheRef.current = nextCache.measurements;
      layoutRef.current = new TranscriptViewportLayout();
      layoutRef.current.syncKeys(input.rowKeys, cacheRef.current, estimateRowHeightRef.current);
      // 复用已挂载行在新宽度下的真实高度，避免首帧全部退回估高加剧占位跳动。
      for (const [rowKey, binding] of bindingsRef.current) {
        const element = binding.element;
        if (!element?.isConnected || element.getClientRects().length === 0) continue;
        layoutRef.current.updateMeasuredHeight(rowKey, element.getBoundingClientRect().height, cacheRef.current);
      }
      if (anchor) {
        viewportRef.current = {
          scopeKey: scopeRef.current,
          scrollTop: container.scrollTop,
          viewportHeight: positiveMetric(container.clientHeight, 720),
        };
        lastObservedScrollTopRef.current = container.scrollTop;
      }
      setProjectionVersion((version) => version + 1);
    },
    [clearWidthAnchorTimer, input.isFollowingLatest, input.rowKeys],
  );

  useLayoutEffect(() => {
    const wasVisible = previousLayoutVisibleRef.current;
    previousLayoutVisibleRef.current = visible;
    if (!visible) return;
    const container = input.containerRef.current;
    if (!container) return;
    const cached = conversationMeasurementCache(input.scopeKey);
    const reconcileGeometry = (): void => {
      if (!visibleRef.current || !container.isConnected) return;
      const width = container.clientWidth;
      // 隐藏态过渡瞬间或容器尚未排版时宽度为 0，不可误清空已有行高测量缓存。
      if (width < 1) return;
      const style = getComputedStyle(container);
      const typography = [style.fontFamily, style.fontSize, style.lineHeight, style.letterSpacing, style.zoom, window.devicePixelRatio].join('|');
      if (cached.typography !== typography || (cached.width !== null && Math.abs(cached.width - width) > 1)) {
        rebuildLayoutForWidth(container, cached, width, typography);
      } else {
        cached.width = width;
        cached.typography = typography;
      }
      if (input.rowLayoutSignature) {
        let invalidated = false;
        const changedRows: Array<{ rowKey: string; bottom: number; delta: number }> = [];
        for (const [key, signature] of cached.signatures) {
          if (cached.measurements.peek(key) === undefined) {
            cached.signatures.delete(key);
            continue;
          }
          if (input.rowLayoutSignature(key) !== signature) {
            const element = bindingsRef.current.get(key)?.element;
            if (element && element.getClientRects().length > 0) {
              const rect = element.getBoundingClientRect();
              const delta = measureElement(element, rect.height);
              if (delta !== 0) changedRows.push({ rowKey: key, bottom: rect.bottom, delta });
            } else if (!element) {
              cached.measurements.forget(key);
              cached.signatures.delete(key);
              layoutRef.current.invalidateRow(key, estimateRowHeightRef.current?.(key));
              invalidated = true;
            }
          }
        }
        if (changedRows.length > 0) compensateAboveViewportDeltas(container, changedRows);
        if (invalidated) commitProjectionIfChanged();
      }
      const current = viewportRef.current;
      const nextScrollTop = current.scopeKey === input.scopeKey ? current.scrollTop : null;
      const nextViewportHeight = positiveMetric(container.clientHeight, current.viewportHeight);
      if (current.scopeKey !== input.scopeKey || !sameViewportMetric(current.scrollTop, nextScrollTop) || !sameViewportMetric(current.viewportHeight, nextViewportHeight)) {
        viewportRef.current = {
          scopeKey: input.scopeKey,
          scrollTop: nextScrollTop,
          viewportHeight: nextViewportHeight,
        };
        commitProjectionIfChanged();
      }
    };
    let revealFrame: number | null = null;
    // 已有排版缓存的热驻留槽位切回前台时，不在点击当帧同步强读几何属性；交由下一帧与 ResizeObserver 异步校验。
    if (!wasVisible && cached.width !== null && cached.typography !== null) {
      revealFrame = requestAnimationFrame(() => {
        revealFrame = null;
        reconcileGeometry();
      });
    } else {
      reconcileGeometry();
    }
    if (typeof ResizeObserver !== 'function') {
      return () => {
        if (revealFrame !== null) cancelAnimationFrame(revealFrame);
      };
    }
    const observer = new ResizeObserver(() => {
      if (!visibleRef.current) return;
      const nextWidth = container.clientWidth;
      if (nextWidth < 1) return;
      const nextCache = conversationMeasurementCache(input.scopeKey);
      if (nextCache.width !== null && Math.abs(nextCache.width - nextWidth) > 1) {
        rebuildLayoutForWidth(container, nextCache, nextWidth);
      } else {
        nextCache.width = nextWidth;
      }
      const current = viewportRef.current;
      const nextViewportHeight = positiveMetric(container.clientHeight, current.viewportHeight);
      if (!sameViewportMetric(current.viewportHeight, nextViewportHeight)) {
        viewportRef.current = { ...current, scopeKey: scopeRef.current, viewportHeight: nextViewportHeight };
        commitProjectionIfChanged();
      }
      if (input.isFollowingLatest?.()) input.onFollowingLatestGeometryChange?.();
    });
    observer.observe(container);
    return () => {
      if (revealFrame !== null) cancelAnimationFrame(revealFrame);
      observer.disconnect();
    };
  }, [
    commitProjectionIfChanged,
    compensateAboveViewportDeltas,
    input.containerRef,
    input.isFollowingLatest,
    input.onFollowingLatestGeometryChange,
    input.rowKeys,
    input.rowLayoutSignature,
    input.scopeKey,
    measureElement,
    rebuildLayoutForWidth,
    visible,
  ]);

  useLayoutEffect(() => {
    if (!visible || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => {
      if (!visibleRef.current) return;
      if (input.isFollowingLatest?.()) input.onFollowingLatestGeometryChange?.();
    });
    windowObserverRef.current = observer;
    if (windowElementRef.current) observer.observe(windowElementRef.current);
    return () => {
      observer.disconnect();
      if (windowObserverRef.current === observer) windowObserverRef.current = null;
    };
  }, [input.isFollowingLatest, input.onFollowingLatestGeometryChange, input.scopeKey, visible]);

  useLayoutEffect(
    () => () => {
      if (updateFrameRef.current !== null) cancelAnimationFrame(updateFrameRef.current);
      if (updateTimerRef.current !== null) clearTimeout(updateTimerRef.current);
      if (viewportSyncFrameRef.current !== null) cancelAnimationFrame(viewportSyncFrameRef.current);
      clearWidthAnchorTimer();
      updateFrameRef.current = null;
      updateTimerRef.current = null;
      viewportSyncFrameRef.current = null;
    },
    [clearWidthAnchorTimer],
  );

  const rowRef = useCallback(
    (rowKey: string): RefCallback<HTMLElement> => {
      const existing = bindingsRef.current.get(rowKey);
      if (existing) return existing.callback;
      const binding: RowBinding = {
        element: null,
        callback: (element) => {
          if (binding.element) rowObserverRef.current?.unobserve(binding.element);
          binding.element = element;
          if (!element) {
            bindingsRef.current.delete(rowKey);
            return;
          }
          bindingsRef.current.set(rowKey, binding);
          // 恢复已有行时先复用有效测量，尺寸观察会在实际高度变化后更新；不逐行强制布局。
          if (cacheRef.current.peek(rowKey) === undefined || (layoutSignatureRef.current && conversationMeasurementCache(scopeRef.current).signatures.get(rowKey) !== layoutSignatureRef.current(rowKey))) measureElement(element);
          rowObserverRef.current?.observe(element);
        },
      };
      bindingsRef.current.set(rowKey, binding);
      return binding.callback;
    },
    [measureElement],
  );

  /** 用户滚动和程序定位直接更新可见窗口，仅在槽位变化时重渲染，避免滚动每像素重建整页。 */
  const synchronizeViewport = useCallback(
    (container: HTMLElement): void => {
      if (!visibleRef.current || container.clientHeight < 1) return;
      // 仅在容器宽度稳定时于滚动停稳后刷新阅读锚点，避免宽变瞬间副产物 scroll 覆盖原始锚点。
      const cachedWidth = conversationMeasurementCache(scopeRef.current).width;
      if (!pendingWidthAnchorRef.current && (cachedWidth === null || Math.abs(cachedWidth - container.clientWidth) <= 1)) {
        scheduleWidthAnchorCapture(container);
      }
      const scrollTop = container.scrollTop;
      lastObservedScrollTopRef.current = scrollTop;
      const viewportHeight = positiveMetric(container.clientHeight, 720);
      const current = viewportRef.current;
      if (current.scopeKey === scopeRef.current && sameViewportMetric(current.scrollTop, scrollTop) && sameViewportMetric(current.viewportHeight, viewportHeight)) return;
      viewportRef.current = { scopeKey: scopeRef.current, scrollTop, viewportHeight };
      commitProjectionIfChanged();
    },
    [commitProjectionIfChanged, scheduleWidthAnchorCapture],
  );

  /** 将普通投影变更后的滚动位置对账合并到下一帧，切断布局副作用中的同步重绘环。 */
  const scheduleViewportSync = useCallback(
    (container: HTMLElement): void => {
      if (viewportSyncFrameRef.current !== null) return;
      viewportSyncFrameRef.current = requestAnimationFrame(() => {
        viewportSyncFrameRef.current = null;
        if (!visibleRef.current || !container.isConnected || input.isFollowingLatest?.()) return;
        synchronizeViewport(container);
      });
    },
    [input.isFollowingLatest, synchronizeViewport],
  );

  const windowRef = useCallback((element: HTMLElement | null): void => {
    if (windowElementRef.current) windowObserverRef.current?.unobserve(windowElementRef.current);
    windowElementRef.current = element;
    if (element) windowObserverRef.current?.observe(element);
  }, []);

  const rowElement = useCallback((rowKey: string): HTMLElement | null => bindingsRef.current.get(rowKey)?.element ?? null, []);

  const effectiveViewport = viewportRef.current.scopeKey === input.scopeKey ? viewportRef.current : { scopeKey: input.scopeKey, scrollTop: null, viewportHeight: 720 };
  /** 跟随最新内容时按当前行高定位末尾，避免旧 scrollTop 将末尾行移出渲染窗口。 */
  const projectionScrollTop = input.isFollowingLatest?.() ? null : effectiveViewport.scrollTop;
  const overscanPx = needsColdWarmup ? transcriptViewportColdOverscanPx : transcriptViewportOverscanPx;
  const eagerRetainLimit = activeWarmMode === 'full' || input.rowKeys.length <= transcriptViewportInitialColdRows ? transcriptViewportMaximumWindowRows : transcriptViewportInitialColdRows;
  /** 宽变校准期间临时钉住原阅读行，防止新建空高度树时将其移出渲染窗口。 */
  const pendingWidthRowKey = pendingWidthAnchorRef.current?.rowKey ?? null;
  const effectivePinnedRowKeys = useMemo(() => {
    if (!pendingWidthRowKey || input.pinnedRowKeys.has(pendingWidthRowKey)) return input.pinnedRowKeys;
    const pinned = new Set(input.pinnedRowKeys);
    pinned.add(pendingWidthRowKey);
    return pinned;
  }, [input.pinnedRowKeys, pendingWidthRowKey]);
  projectionConfigRef.current = { pinnedRowKeys: effectivePinnedRowKeys, overscanPx, eagerRetainLimit };
  /** 测量值和行集合变化后，按当前滚动位置重算可见行与占位。 */
  const projection = useMemo(() => {
    const next = layout.project({ scrollTop: projectionScrollTop, viewportHeight: effectiveViewport.viewportHeight, pinnedRowKeys: effectivePinnedRowKeys, overscanPx, eagerRetainLimit });
    const committed = committedProjectionRef.current;
    if (!pendingWidthAnchorRef.current && committed && committed.scopeKey === input.scopeKey && sameProjectionSlots(committed.projection, next)) {
      return committed.projection;
    }
    return next;
  }, [eagerRetainLimit, effectivePinnedRowKeys, effectiveViewport.viewportHeight, input.rowKeys, input.scopeKey, layout, overscanPx, projectionScrollTop, projectionVersion]);

  const warmModeChanged = previousWarmModeRef.current !== activeWarmMode;
  const committedForScope = committedProjectionRef.current?.scopeKey === input.scopeKey ? committedProjectionRef.current.projection : null;
  if (
    visible &&
    !warmModeChanged &&
    !pendingWidthAnchorRef.current &&
    !input.isFollowingLatest?.() &&
    committedForScope &&
    committedForScope !== projection &&
    input.containerRef.current?.isConnected &&
    input.containerRef.current.clientHeight >= 1 &&
    input.containerRef.current.scrollTop >= transcriptViewportScrollEpsilonPx
  ) {
    // 槽位或行集即将提交前采样当前可见块坐标；仅在绘制前发现原生锚定失锚时补回残差。
    pendingCommitAnchorRef.current = captureViewportWidthAnchor(input.containerRef.current);
  } else if (pendingCommitAnchorRef.current) {
    pendingCommitAnchorRef.current = null;
  }

  useLayoutEffect(() => {
    previousWarmModeRef.current = activeWarmMode;
    committedProjectionRef.current = { scopeKey: input.scopeKey, projection };
    const commitAnchor = pendingCommitAnchorRef.current;
    pendingCommitAnchorRef.current = null;
    if (!visible) {
      if (viewportSyncFrameRef.current !== null) {
        cancelAnimationFrame(viewportSyncFrameRef.current);
        viewportSyncFrameRef.current = null;
      }
      clearWidthAnchorTimer();
      lastObservedScrollTopRef.current = null;
      return;
    }
    // 行测量会先修改高度树、再提交新的 spacer/窗口投影。必须在投影真正进入 DOM 后
    // 再通知一次底部跟随，否则首次请求只会滚到旧 scrollHeight 的底部。
    if (input.isFollowingLatest?.()) {
      if (viewportSyncFrameRef.current !== null) {
        cancelAnimationFrame(viewportSyncFrameRef.current);
        viewportSyncFrameRef.current = null;
      }
      clearWidthAnchorTimer();
      pendingWidthAnchorRef.current = null;
      lastWidthAnchorRef.current = null;
      lastObservedScrollTopRef.current = null;
      input.onFollowingLatestGeometryChange?.();
    } else if (input.containerRef.current) {
      const container = input.containerRef.current;
      const pendingAnchor = pendingWidthAnchorRef.current;
      if (pendingAnchor) {
        restoreViewportWidthAnchor(container, pendingAnchor);
        pendingWidthAnchorRef.current = null;
        lastObservedScrollTopRef.current = container.scrollTop;
        // 宽变锚点只消费一次，需在绘制前立即对齐窗口；后续非锚定位移交由下一帧对账，避免触发 React #185。
        synchronizeViewport(container);
      } else {
        if (commitAnchor && restoreViewportWidthAnchor(container, commitAnchor, transcriptViewportScrollEpsilonPx)) {
          viewportRef.current = {
            scopeKey: input.scopeKey,
            scrollTop: container.scrollTop,
            viewportHeight: positiveMetric(container.clientHeight, viewportRef.current.viewportHeight),
          };
        }
        lastObservedScrollTopRef.current = container.scrollTop;
        scheduleViewportSync(container);
      }
    }
  }, [activeWarmMode, clearWidthAnchorTimer, input.containerRef, input.isFollowingLatest, input.onFollowingLatestGeometryChange, input.scopeKey, projection, scheduleViewportSync, synchronizeViewport, visible]);

  return {
    projection,
    windowRef,
    rowRef,
    rowElement,
    synchronizeViewport,
    measurementCacheSize: cacheRef.current.size,
  };
}

/** 读取并刷新一份会话级 LRU 测量缓存。 */
function conversationMeasurementCache(scopeKey: string | null): TranscriptConversationMeasurementCache {
  const key = scopeKey ?? 'unbound-conversation';
  const existing = transcriptConversationMeasurementCaches.get(key);
  if (existing) {
    transcriptConversationMeasurementCaches.delete(key);
    transcriptConversationMeasurementCaches.set(key, existing);
    return existing;
  }
  const created = { measurements: new TranscriptRowMeasurementCache(), width: null, typography: null, signatures: new Map<string, string>() };
  transcriptConversationMeasurementCaches.set(key, created);
  while (transcriptConversationMeasurementCaches.size > transcriptViewportConversationCacheLimit) {
    const oldest = transcriptConversationMeasurementCaches.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    transcriptConversationMeasurementCaches.delete(oldest);
  }
  return created;
}

function positiveMetric(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) > 0 ? (value as number) : fallback;
}

function nonNegativeMetric(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) >= 0 ? (value as number) : fallback;
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : fallback;
}

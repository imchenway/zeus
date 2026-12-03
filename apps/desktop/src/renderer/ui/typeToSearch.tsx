import { Fragment, type ReactNode } from 'react';

/** 兼容原生 KeyboardEvent 与 React 合成键盘事件的最小键位结构。 */
export interface TypeToSearchKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean };
  preventDefault(): void;
  stopPropagation(): void;
}

export interface RouteTypeToSearchOptions {
  /** 浮层根容器，用于区分其他可编辑控件和菜单按钮的空格激活。 */
  container?: HTMLElement | null;
  /** 目标搜索输入框；加载中暂不可聚焦时可配合 allowBuffered 预缓冲字符。 */
  input?: HTMLInputElement | null;
  /** 当前关键词，用于决定 Backspace 是否回流删除。 */
  query: string;
  /** 允许在搜索框尚未就绪（如冷加载）时先缓冲关键词。 */
  allowBuffered?: boolean;
  /** 首次键入接管前的回调，例如锁定悬停态、收起子菜单。 */
  onActivate?: () => void;
  /** 写入更新后的关键词。 */
  onQueryChange: (nextQuery: string) => void;
}

/** 按空白拆分为小写检索词，供所有下拉搜索共用同一分词口径。 */
export function searchTokens(query: string): string[] {
  return query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
}

/** 要求全部检索词均命中目标文本，支持“仓名 + 分支片段”等多词组合搜索。 */
export function matchesSearchTokens(haystack: string, query: string): boolean {
  const tokens = searchTokens(query);
  if (!tokens.length) return true;
  const normalized = haystack.toLocaleLowerCase();
  return tokens.every((token) => normalized.includes(token));
}

/** 高亮文本中所有命中的检索词区间，保留原始大小写并合并重叠片段。 */
export function highlightSearchText(text: string, query?: string): ReactNode {
  const tokens = query ? searchTokens(query) : [];
  if (!tokens.length || !text) return text;
  const lower = text.toLocaleLowerCase();
  const spans: Array<[number, number]> = [];
  for (const token of tokens) {
    let from = 0;
    while (from < lower.length) {
      const index = lower.indexOf(token, from);
      if (index < 0) break;
      const end = Math.min(index + token.length, text.length);
      if (end > index) spans.push([index, end]);
      from = index + token.length;
    }
  }
  if (!spans.length) return text;
  spans.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const merged: Array<[number, number]> = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous && span[0] <= previous[1]) previous[1] = Math.max(previous[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(<mark key={start}>{text.slice(start, end)}</mark>);
    cursor = end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <Fragment>{parts}</Fragment>;
}

/** 触发按钮聚焦且未展开时，识别可直接展开并写入搜索框的首字符（排除空格以保留按钮激活）。 */
export function triggerTypeToSearchChar(event: TypeToSearchKeyEvent): string | null {
  const composing = Boolean(event.isComposing || event.nativeEvent?.isComposing || event.key === 'Process');
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || composing) return null;
  return event.key.length === 1 && event.key !== ' ' ? event.key : null;
}

/** 弹框展开期间，把非输入框焦点上的字符键入、Backspace 与输入法组合自动转入搜索框。 */
export function routeTypeToSearch(event: TypeToSearchKeyEvent, options: RouteTypeToSearchOptions): boolean {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return false;
  const ownerDocument = options.input?.ownerDocument ?? options.container?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const active = (ownerDocument?.activeElement as HTMLElement | null) ?? null;
  if (options.input && active === options.input) return false;
  if (active && options.container?.contains(active) && active.matches('input, textarea, select, [contenteditable="true"]')) return false;
  if (event.key === ' ' && active && options.container?.contains(active) && active.matches('button, summary, [role="menuitem"], [role="option"]')) return false;

  const canFocusInput = Boolean(options.input && !options.input.disabled);
  if (!canFocusInput && !options.allowBuffered) return false;

  const composing = Boolean(event.isComposing || event.nativeEvent?.isComposing || event.key === 'Process');
  if (composing) {
    if (!canFocusInput) return false;
    options.onActivate?.();
    options.input!.focus({ preventScroll: true });
    return true;
  }
  if (event.key.length === 1) {
    event.preventDefault();
    event.stopPropagation();
    options.onActivate?.();
    options.onQueryChange(options.query + event.key);
    if (canFocusInput) options.input!.focus({ preventScroll: true });
    return true;
  }
  if (event.key === 'Backspace' && options.query) {
    event.preventDefault();
    event.stopPropagation();
    options.onActivate?.();
    options.onQueryChange(options.query.slice(0, -1));
    if (canFocusInput) options.input!.focus({ preventScroll: true });
    return true;
  }
  return false;
}

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '../ui/Button.js';
import './fileWorkspaceToolbar.css';

/** 文件路径可在所属工作区提供逐级目录定位。 */
interface FilePathBreadcrumbsProps {
  /** 已授权文件的展示路径，不用于文件读写。 */
  path: string;
  /** 相对路径显示时保留调用方原有的复制路径。 */
  copyPath?: string;
  /** 文件名用于路径菜单和无障碍提示。 */
  name?: string;
  /** 当前文件的实际 Git 状态。 */
  status?: string;
  /** 上方标签已经显示当前文件名，路径栏只显示目录。 */
  fileNameInTab?: boolean;
  /** 路径与操作区域的中英文名称。 */
  zh: boolean;
  /** 只接收当前文件的工作区相对父目录。 */
  onRevealDirectory?: (path: string) => void | Promise<void>;
}

/** 面包屑单个有效路径段。 */
interface PathSegment {
  part: string;
  index: number;
  isFile: boolean;
}

/** 复用单张离屏画布按真实字体计算路径段宽度，避免触发 DOM 回流。 */
let measureContext: CanvasRenderingContext2D | null | undefined;

function measureTextWidth(text: string, font: string): number {
  if (measureContext === undefined) {
    measureContext = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  }
  if (!measureContext) return text.length * 7.5;
  if (measureContext.font !== font) measureContext.font = font;
  return Math.ceil(measureContext.measureText(text).width);
}

/** 根据容器可用宽度计算中间折叠区间：优先完整保留首段与靠近文件的末级目录。 */
function resolveBreadcrumbCollapse(segments: readonly PathSegment[], availableWidth: number, font: string, separator: string, itemGap: number, innerGap: number): { keepFirst: boolean; tailStart: number } {
  const count = segments.length;
  if (count <= 2 || availableWidth <= 0) return { keepFirst: true, tailStart: 1 };
  const sepWidth = measureTextWidth(separator, font) + innerGap;
  const widths = segments.map((segment) => measureTextWidth(segment.part, font));
  const fullWidth = widths.reduce((sum, width, idx) => sum + width + (idx > 0 ? itemGap + sepWidth : 0), 0);
  if (fullWidth <= availableWidth) return { keepFirst: true, tailStart: 1 };

  const ellipsisWidth = measureTextWidth('…', font);
  const firstWidth = widths[0]!;
  // 至少保留首段、省略号和末段；尽量从右向左多保留靠近文件的完整祖先目录。
  let tailStart = count - 1;
  let used = firstWidth + (itemGap + sepWidth + ellipsisWidth) + (itemGap + sepWidth + widths[count - 1]!);
  if (used <= availableWidth) {
    for (let idx = count - 2; idx >= 1; idx -= 1) {
      const needed = itemGap + sepWidth + widths[idx]!;
      if (used + needed > availableWidth) break;
      used += needed;
      tailStart = idx;
    }
    return { keepFirst: true, tailStart };
  }
  // 极窄空间放不下“首段 + … + 末段”时，优先退为“… + 末段”，并尽量保留倒数几段。
  let narrowUsed = ellipsisWidth + (itemGap + sepWidth + widths[count - 1]!);
  for (let idx = count - 2; idx >= 1; idx -= 1) {
    const needed = itemGap + sepWidth + widths[idx]!;
    if (narrowUsed + needed > availableWidth) break;
    narrowUsed += needed;
    tailStart = idx;
  }
  return { keepFirst: false, tailStart };
}

/** 源码、预览和审阅共享单行可点击的路径，空间不足时折叠中间祖先目录。 */
export function FilePathBreadcrumbs({ path, copyPath, name, status, fileNameInTab, zh, onRevealDirectory, compact }: FilePathBreadcrumbsProps & { /** 项目源码页使用原有紧凑行高。 */ compact?: boolean }) {
  /** 完整路径用于定位、复制和显示提示。 */
  const parts = useMemo(() => path.split('/'), [path]);
  /** 文件名位于标签时，路径栏只占用目录所需的空间。 */
  const segments = useMemo<PathSegment[]>(() => {
    const displayed = fileNameInTab ? parts.slice(0, -1) : parts;
    const list: PathSegment[] = [];
    displayed.forEach((part, index) => {
      if (part) list.push({ part, index, isFile: index === parts.length - 1 });
    });
    return list;
  }, [fileNameInTab, parts]);
  const navRef = useRef<HTMLElement | null>(null);
  const separator = compact ? '/' : '›';
  const [collapse, setCollapse] = useState<{ keepFirst: boolean; tailStart: number }>({ keepFirst: true, tailStart: 1 });

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || segments.length <= 2) {
      setCollapse((current) => (current.keepFirst && current.tailStart === 1 ? current : { keepFirst: true, tailStart: 1 }));
      return;
    }
    const update = (): void => {
      const style = getComputedStyle(nav);
      const paddingX = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
      const availableWidth = Math.max(0, nav.clientWidth - paddingX - 2);
      const font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const itemGap = Number.parseFloat(style.columnGap) || (compact ? 4 : 6);
      const innerGap = compact ? 4 : 6;
      const next = resolveBreadcrumbCollapse(segments, availableWidth, font, separator, itemGap, innerGap);
      setCollapse((current) => (current.keepFirst === next.keepFirst && current.tailStart === next.tailStart ? current : next));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [compact, segments, separator]);

  if (!segments.length) return null;

  const showFirst = collapse.keepFirst && segments.length > 0;
  const hiddenStart = showFirst ? 1 : 0;
  const hiddenEnd = segments.length <= 1 ? segments.length : Math.min(segments.length - 1, Math.max(hiddenStart, collapse.tailStart));
  const hiddenSegments = segments.slice(hiddenStart, hiddenEnd);
  const visibleTail = segments.slice(hiddenEnd);

  const renderSegment = (segment: PathSegment, showSeparator: boolean) => {
    const label = <span className="file-path-label">{segment.part}</span>;
    return (
      <span key={segment.index} className="file-path-segment" aria-current={segment.isFile ? 'page' : undefined} data-file-status={segment.isFile ? status : undefined} data-icon-tooltip={segment.part}>
        {showSeparator ? (
          <span className="file-path-separator" aria-hidden="true">
            {separator}
          </span>
        ) : null}
        {onRevealDirectory && !segment.isFile ? (
          <Button unstyled type="button" className="file-path-directory" aria-label={segment.part} data-icon-tooltip={segment.part} onClick={() => onRevealDirectory(parts.slice(0, segment.index + 1).join('/'))}>
            {label}
          </Button>
        ) : (
          label
        )}
      </span>
    );
  };

  return (
    <nav
      ref={navRef}
      className={compact ? 'session-source-breadcrumbs project-source-breadcrumbs' : 'session-source-breadcrumbs'}
      aria-label={zh ? '文件路径' : 'File path'}
      tabIndex={0}
      data-file-path={copyPath ?? path}
      data-file-name={name}
      data-icon-tooltip={parts.filter(Boolean).join(compact ? ' / ' : ' › ')}
    >
      {showFirst ? renderSegment(segments[0]!, false) : null}
      {hiddenSegments.length > 0 ? (
        <span
          className="file-path-ellipsis"
          data-icon-tooltip={hiddenSegments.map((segment) => segment.part).join(compact ? ' / ' : ' › ')}
          aria-label={zh ? `已折叠 ${hiddenSegments.length} 级目录` : `${hiddenSegments.length} parent folders collapsed`}
        >
          {showFirst ? (
            <span className="file-path-separator" aria-hidden="true">
              {separator}
            </span>
          ) : null}
          <span>…</span>
        </span>
      ) : null}
      {visibleTail.map((segment, index) => renderSegment(segment, showFirst || hiddenSegments.length > 0 || index > 0))}
    </nav>
  );
}

/** 源码预览和文件审阅共用路径、操作布局及窄面板换行规则。 */
export function FileWorkspaceToolbar({
  children,
  ...breadcrumbs
}: FilePathBreadcrumbsProps & {
  /** 文件所属页面提供的操作，保留原授权和事件处理。 */
  children: ReactNode;
}) {
  return (
    <div className="session-source-toolbar">
      <FilePathBreadcrumbs {...breadcrumbs} />
      <div className="session-source-actions" role="group" aria-label={breadcrumbs.zh ? '文件操作' : 'File actions'}>
        {children}
      </div>
    </div>
  );
}

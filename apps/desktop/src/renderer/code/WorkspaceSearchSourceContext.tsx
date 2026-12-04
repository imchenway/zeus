import { useEffect, useState } from 'react';
import type { ProjectSourceContentMatch } from '@zeus/shared';

/** 代码行使用搜索服务给出的 UTF-16 偏移，与编辑器跳转列一致。 */
export function SourceMatchPreview({ match }: { match: ProjectSourceContentMatch }) {
  const { preview, previewMatchStart: start, previewMatchLength: length } = match;
  if (start === undefined || length === undefined) return <>{preview}</>;
  return (
    <>
      {preview.slice(0, start)}
      <mark>{preview.slice(start, start + length)}</mark>
      {preview.slice(start + length)}
    </>
  );
}

/** 仅为当前选中的文件读取已保存正文，同文件内移动选区复用同一份行文本。 */
export function WorkspaceSearchSourceContext({ projectId, match, zh }: { projectId: string; match: ProjectSourceContentMatch; zh: boolean }) {
  const path = match.relativePath;
  const key = JSON.stringify([projectId, path]);
  const [document, setDocument] = useState<{ key: string; lines: string[] | null } | null>(null);
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const file = await window.zeus?.readProjectSourceFile({ projectId, relativePath: path });
        if (current) setDocument({ key, lines: file && !file.readOnlyReason ? file.content.split(/\r\n|\n|\r/) : null });
      } catch {
        if (current) setDocument({ key, lines: null });
      }
    }, 90);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [key, projectId, path]);

  if (document?.key !== key) return null;
  const lines = document.lines;
  const start = Math.max(0, match.line - 3);
  const end = match.line + 2;
  return (
    <section className="workspace-search-code-context" aria-label={zh ? '选中代码的上下文' : 'Selected code context'}>
      <div className="project-code-search-file">{path.split('/').pop()}</div>
      {lines && match.line <= lines.length ? (
        lines.slice(start, end).map((line, index) => {
          const number = start + index + 1;
          const active = number === match.line;
          const column = match.column - 1;
          const length = match.previewMatchLength ?? 0;
          const matched = match.preview.slice(match.previewMatchStart ?? 0, (match.previewMatchStart ?? 0) + length);
          const from = active ? Math.max(0, column - 160) : 0;
          const until = active ? Math.max(from + 320, column + length + 40) : 320;
          const showMark = active && length > 0 && line.slice(column, column + length) === matched;
          return (
            <div key={number} className={active ? 'is-current' : undefined}>
              <span className="project-code-search-line">{number}</span>
              <code>
                {from > 0 && '…'}
                {showMark ? (
                  <>
                    {line.slice(from, column)}
                    <mark>{matched}</mark>
                    {line.slice(column + length, until)}
                  </>
                ) : (
                  line.slice(from, until)
                )}
                {line.length > until && '…'}
              </code>
            </div>
          );
        })
      ) : (
        <p className="project-code-search-status">{zh ? '文件上下文暂不可用' : 'File context unavailable'}</p>
      )}
    </section>
  );
}

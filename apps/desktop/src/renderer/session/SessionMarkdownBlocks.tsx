import { ArrowElbowDownLeftIcon as ArrowElbowDownLeft } from '@phosphor-icons/react/dist/csr/ArrowElbowDownLeft';
import { ArrowLineRightIcon as ArrowLineRight } from '@phosphor-icons/react/dist/csr/ArrowLineRight';
import { CodeIcon as Code } from '@phosphor-icons/react/dist/csr/Code';
import { CopyIcon as Copy } from '@phosphor-icons/react/dist/csr/Copy';
import { DownloadIcon as Download } from '@phosphor-icons/react/dist/csr/Download';
import type { Parser } from '@lezer/common';
import { detectSourceLanguage, isSourceLanguageId, type SourceLanguageId } from '@zeus/shared';
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { extractTableDataFromElement, tableDataToCSV, tableDataToMarkdown, tableDataToTSV } from 'streamdown';
import { Button } from '../ui/Button.js';
import { copyText } from '../ui/clipboard.js';
import { MessageCheckIcon } from './SessionMessageIcons.js';
import type { SessionUiLanguage } from './ThreadItemView.js';

/** 共享块级操作与提示文案，跟随当前会话语言。 */
const blockLabels = {
  'zh-CN': {
    plainText: '纯文本',
    copied: '已复制',
    copyFailed: '复制失败，请重试',
    copyCode: '复制代码',
    enableWordWrap: '启用自动换行',
    disableWordWrap: '关闭自动换行',
    codeTruncated: '代码块过长，已截断',
    copyMarkdown: '复制 Markdown',
    copyCsv: '复制 CSV',
    copyTsv: '复制 TSV',
    downloadCsv: '下载 CSV',
    tableActions: '表格导出操作',
  },
  'en-US': {
    plainText: 'Plain text',
    copied: 'Copied',
    copyFailed: 'Copy failed, try again',
    copyCode: 'Copy code',
    enableWordWrap: 'Enable word wrap',
    disableWordWrap: 'Disable word wrap',
    codeTruncated: 'Code block truncated',
    copyMarkdown: 'Copy Markdown',
    copyCsv: 'Copy CSV',
    copyTsv: 'Copy TSV',
    downloadCsv: 'Download CSV',
    tableActions: 'Table export actions',
  },
} as const;

/** 纯文本、终端与图表围栏不套用源码语法着色。 */
const nonHighlightedCodeLanguages = new Set(['', 'text', 'plain', 'plaintext', 'txt', 'ascii', 'ansi', 'console', 'output', 'mermaid', 'd2', 'd2lang', 'infographic']);

/** 复用现有 Lezer 高亮与语言注册表，按需动态加载以免拖大首屏包体积。 */
interface CodeHighlightRuntime {
  highlightTree: typeof import('@lezer/highlight').highlightTree;
  classHighlighter: typeof import('@lezer/highlight').classHighlighter;
  readLoadedSourceLanguage: typeof import('../code/sourceLanguageRegistry.js').readLoadedSourceLanguage;
  loadSourceLanguage: typeof import('../code/sourceLanguageRegistry.js').loadSourceLanguage;
}

let highlightRuntimePromise: Promise<CodeHighlightRuntime> | null = null;
let loadedHighlightRuntime: CodeHighlightRuntime | null = null;

/** 同一进程内只加载一次高亮运行库，失败后允许下次重试。 */
function loadCodeHighlightRuntime(): Promise<CodeHighlightRuntime> {
  if (loadedHighlightRuntime) return Promise.resolve(loadedHighlightRuntime);
  if (highlightRuntimePromise) return highlightRuntimePromise;
  highlightRuntimePromise = Promise.all([import('@lezer/highlight'), import('../code/sourceLanguageRegistry.js')])
    .then(([highlight, registry]) => {
      loadedHighlightRuntime = {
        highlightTree: highlight.highlightTree,
        classHighlighter: highlight.classHighlighter,
        readLoadedSourceLanguage: registry.readLoadedSourceLanguage,
        loadSourceLanguage: registry.loadSourceLanguage,
      };
      return loadedHighlightRuntime;
    })
    .catch((error) => {
      highlightRuntimePromise = null;
      throw error;
    });
  return highlightRuntimePromise;
}

/** 将 Markdown 代码围栏语言名规范化为仓库已安装的 Lezer 语言标识。 */
export function resolveCodeHighlightLanguage(rawLanguage: string | null | undefined): SourceLanguageId | null {
  const token =
    (rawLanguage ?? '')
      .trim()
      .split(/[\s,{]+/u)[0]
      ?.toLocaleLowerCase() ?? '';
  if (!token || nonHighlightedCodeLanguages.has(token)) return null;
  if (isSourceLanguageId(token)) return token;
  if (token === 'c++') return 'cpp';
  if (token === 'c#') return 'csharp';
  if (token === 'objective-c' || token === 'objc') return 'c';
  if (token === 'shellscript') return 'shell';
  return detectSourceLanguage(`snippet.${token}`);
}

/** 代码高亮结果进程级 LRU 缓存上限，避免未命中 DOM 槽位时重复同步解析长代码块。 */
const MAX_CODE_HIGHLIGHT_CACHE_ENTRIES = 128;
const MAX_CODE_HIGHLIGHT_CACHE_BYTES = 2 * 1024 * 1024;
const MAX_CACHED_CODE_HIGHLIGHT_CHARACTERS = 24_000;
const codeHighlightCache = new Map<string, { node: ReactNode; bytes: number }>();
let codeHighlightCacheBytes = 0;

function readCachedHighlightedCode(key: string): ReactNode | undefined {
  const cached = codeHighlightCache.get(key);
  if (!cached) return undefined;
  codeHighlightCache.delete(key);
  codeHighlightCache.set(key, cached);
  return cached.node;
}

function writeCachedHighlightedCode(key: string, node: ReactNode, codeLength: number): void {
  if (codeLength > MAX_CACHED_CODE_HIGHLIGHT_CHARACTERS) return;
  const bytes = codeLength * 4;
  const existing = codeHighlightCache.get(key);
  if (existing) {
    codeHighlightCacheBytes -= existing.bytes;
    codeHighlightCache.delete(key);
  }
  codeHighlightCache.set(key, { node, bytes });
  codeHighlightCacheBytes += bytes;
  while (codeHighlightCache.size > MAX_CODE_HIGHLIGHT_CACHE_ENTRIES || codeHighlightCacheBytes > MAX_CODE_HIGHLIGHT_CACHE_BYTES) {
    const oldestKey = codeHighlightCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = codeHighlightCache.get(oldestKey);
    codeHighlightCache.delete(oldestKey);
    if (oldest) codeHighlightCacheBytes -= oldest.bytes;
  }
}

/** 使用 Lezer classHighlighter 生成与 CodeEditor 同源的 .tok-* 语法节点并写入进程级 LRU。 */
function renderHighlightedCode(code: string, languageId: SourceLanguageId, parser: Parser, runtime: CodeHighlightRuntime): ReactNode {
  const key = `${languageId}\0${code}`;
  const cached = readCachedHighlightedCode(key);
  if (cached !== undefined) return cached;
  try {
    const tree = parser.parse(code);
    const parts: ReactNode[] = [];
    let cursor = 0;
    runtime.highlightTree(tree, runtime.classHighlighter, (from, to, classes) => {
      if (from > cursor) parts.push(code.slice(cursor, from));
      if (classes) {
        parts.push(
          <span key={from} className={classes}>
            {code.slice(from, to)}
          </span>,
        );
      } else {
        parts.push(code.slice(from, to));
      }
      cursor = to;
    });
    if (cursor < code.length) parts.push(code.slice(cursor));
    const result = parts.length > 0 ? parts : code;
    writeCachedHighlightedCode(key, result, code.length);
    return result;
  } catch {
    // 任意解析异常静默回退纯文本，避免不完整流式片段中断渲染。
    return code;
  }
}

type DiffLineKind = 'addition' | 'deletion' | 'meta' | 'context';

/** 识别 unified diff 行语义；避免把 SQL 注释删除（--- comment）误判成文件头。 */
function classifyDiffLine(line: string, previousLine?: string, nextLine?: string): { kind: DiffLineKind; sign: string; text: string } {
  if (
    /^(?:diff --git |index [0-9a-f]+\.\.[0-9a-f]+|@@\s|\\ No newline|--- (?:a\/|\/dev\/null)|\+\+\+ (?:b\/|\/dev\/null))/u.test(line) ||
    (line.startsWith('--- ') && Boolean(nextLine?.startsWith('+++ '))) ||
    (line.startsWith('+++ ') && Boolean(previousLine?.startsWith('--- ')))
  ) {
    return { kind: 'meta', sign: '', text: line };
  }
  if (line.startsWith('+')) return { kind: 'addition', sign: '+', text: line.slice(1) };
  if (line.startsWith('-')) return { kind: 'deletion', sign: '-', text: line.slice(1) };
  if (line.startsWith(' ')) return { kind: 'context', sign: ' ', text: line.slice(1) };
  return { kind: 'context', sign: '', text: line };
}

/** 按行渲染 diff 围栏并保留逐字换行，使选区定位与复制原文保持一致。 */
function renderDiffCode(code: string): ReactNode {
  const lines = code.split('\n');
  const nodes: ReactNode[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (index > 0) nodes.push('\n');
    const { kind, sign, text } = classifyDiffLine(lines[index]!, lines[index - 1], lines[index + 1]);
    nodes.push(
      <span key={index} className="session-diff-line" data-diff-kind={kind}>
        {sign ? <span className="session-diff-sign">{sign}</span> : null}
        <span className="session-diff-text">{text}</span>
      </span>,
    );
  }
  return nodes;
}

/** 会话代码块语法高亮节点；diff 按行即时着色，其他语言首帧同步命中缓存或异步加载解析器。 */
export const SessionCodeHighlight = memo(function SessionCodeHighlight(props: { code: string; language?: string | null }) {
  const languageId = resolveCodeHighlightLanguage(props.language);
  const isDiff = languageId === 'diff';
  const [loadedRevision, setLoadedRevision] = useState(0);
  const runtime = loadedHighlightRuntime;
  const parser = languageId && !isDiff && runtime ? (runtime.readLoadedSourceLanguage(languageId)?.parser ?? null) : null;

  useEffect(() => {
    if (!languageId || isDiff || parser) return;
    let cancelled = false;
    void loadCodeHighlightRuntime()
      .then((loaded) => loaded.loadSourceLanguage(languageId))
      .then((language) => {
        if (!cancelled && language) setLoadedRevision((current) => current + 1);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isDiff, languageId, parser]);

  const content = useMemo(() => {
    if (!props.code || !languageId) return props.code;
    if (isDiff) return renderDiffCode(props.code);
    const cached = readCachedHighlightedCode(`${languageId}\0${props.code}`);
    if (cached !== undefined) return cached;
    if (!parser || !runtime) return props.code;
    return renderHighlightedCode(props.code, languageId, parser, runtime);
  }, [isDiff, languageId, loadedRevision, parser, props.code, runtime]);

  return <>{content}</>;
});

/** 会话与计划共用的代码块容器，提供语言标识、36 语言语法高亮、软换行与复制。 */
export const SessionCodeBlock = memo(function SessionCodeBlock(props: {
  code: string;
  language?: string | null;
  uiLanguage: SessionUiLanguage;
  loading?: boolean;
  /** 非文档模式下限制超长代码块字符数，防止单块撑卡渲染器。 */
  maxCharacters?: number;
}) {
  const languageLabels = blockLabels[props.uiLanguage];
  const codeTruncated = props.maxCharacters !== undefined && props.code.length > props.maxCharacters;
  const code = codeTruncated ? props.code.slice(0, props.maxCharacters) : props.code;
  const codeLanguage = (props.language ?? '').trim();
  const isDiff = resolveCodeHighlightLanguage(codeLanguage) === 'diff';
  const isPlainText = ['', 'text', 'plain', 'plaintext'].includes(codeLanguage.toLocaleLowerCase());
  const title = isPlainText ? languageLabels.plainText : codeLanguage;
  /** 手动切换只作用于当前块，流式更新时保留选择。 */
  const [wrapPreference, setWrapPreference] = useState<boolean>();
  const wrap = wrapPreference ?? isPlainText;
  const wrapLabel = wrap ? languageLabels.disableWordWrap : languageLabels.enableWordWrap;

  return (
    <div className="session-code-block session-markdown-code-block" data-language={codeLanguage || undefined} data-diff={isDiff || undefined} data-wrap={wrap} aria-busy={props.loading || undefined}>
      <div className="session-code-toolbar">
        <span className="session-code-title">
          <Code aria-hidden="true" weight="regular" />
          <span>{title}</span>
        </span>
        <Button unstyled type="button" aria-label={wrapLabel} aria-pressed={wrap} data-icon-tooltip={wrapLabel} onClick={() => setWrapPreference((current) => !(current ?? isPlainText))}>
          {wrap ? <ArrowElbowDownLeft aria-hidden="true" weight="regular" /> : <ArrowLineRight aria-hidden="true" weight="regular" />}
        </Button>
        <SessionBlockCopyButton label={languageLabels.copyCode} copiedLabel={languageLabels.copied} failedLabel={languageLabels.copyFailed} text={code} />
      </div>
      <pre>
        <code>
          <SessionCodeHighlight code={code} language={codeLanguage} />
        </code>
      </pre>
      {codeTruncated ? <small className="session-markdown-code-truncated">{languageLabels.codeTruncated}</small> : null}
    </div>
  );
});

/** 会话与计划共用的增强表格容器：全行展开并保留宽表横向滚动，支持 Markdown / CSV / TSV 复制与 CSV 下载。 */
export const SessionMarkdownTable = memo(function SessionMarkdownTable(props: {
  language: SessionUiLanguage;
  /** 若上游已有保留对齐与内联格式的 Markdown 原文，复制 Markdown 时优先使用。 */
  markdown?: string;
  children: ReactNode;
}) {
  const languageLabels = blockLabels[props.language];
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [copyState, setCopyState] = useState<{ format: 'md' | 'csv' | 'tsv'; written: boolean } | null>(null);

  useEffect(() => {
    if (!copyState) return;
    const timer = window.setTimeout(() => setCopyState(null), 1_400);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  /** 仅在点击操作时从真实 DOM 读取单元格数据，流式输出期间零解析开销。 */
  const serializeTable = (format: 'md' | 'csv' | 'tsv'): string => {
    if (format === 'md' && props.markdown) return props.markdown;
    const table = containerRef.current?.querySelector('table');
    if (!table) return '';
    const data = extractTableDataFromElement(table);
    if (data.headers.length === 0 && data.rows.length === 0) return '';
    if (format === 'csv') return tableDataToCSV(data);
    if (format === 'tsv') return tableDataToTSV(data);
    return tableDataToMarkdown(data);
  };

  const handleCopy = async (format: 'md' | 'csv' | 'tsv'): Promise<void> => {
    const content = serializeTable(format);
    if (!content) return;
    try {
      setCopyState({ format, written: await copyText(content) });
    } catch {
      setCopyState({ format, written: false });
    }
  };

  const handleDownloadCsv = (): void => {
    const csv = serializeTable('csv');
    if (!csv) return;
    // 写入 UTF-8 BOM，确保 macOS Numbers 与 Windows Excel 打开中文表格均不乱码。
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'table.csv';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const formatFeedback = (format: 'md' | 'csv' | 'tsv', idleLabel: string): string => (copyState?.format === format ? (copyState.written ? languageLabels.copied : languageLabels.copyFailed) : idleLabel);

  return (
    <div ref={containerRef} className="session-markdown-table-block">
      <div className="session-table-toolbar" role="toolbar" aria-label={languageLabels.tableActions}>
        <Button
          unstyled
          type="button"
          className="session-table-action"
          aria-label={formatFeedback('md', languageLabels.copyMarkdown)}
          data-icon-tooltip={formatFeedback('md', languageLabels.copyMarkdown)}
          data-copied={(copyState?.format === 'md' && copyState.written) || undefined}
          onClick={() => handleCopy('md')}
        >
          {copyState?.format === 'md' && copyState.written ? <MessageCheckIcon /> : <Copy aria-hidden="true" weight="regular" />}
          <span>Markdown</span>
        </Button>
        <Button
          unstyled
          type="button"
          className="session-table-action"
          aria-label={formatFeedback('csv', languageLabels.copyCsv)}
          data-icon-tooltip={formatFeedback('csv', languageLabels.copyCsv)}
          data-copied={(copyState?.format === 'csv' && copyState.written) || undefined}
          onClick={() => handleCopy('csv')}
        >
          {copyState?.format === 'csv' && copyState.written ? <MessageCheckIcon /> : null}
          <span>CSV</span>
        </Button>
        <Button
          unstyled
          type="button"
          className="session-table-action"
          aria-label={formatFeedback('tsv', languageLabels.copyTsv)}
          data-icon-tooltip={formatFeedback('tsv', languageLabels.copyTsv)}
          data-copied={(copyState?.format === 'tsv' && copyState.written) || undefined}
          onClick={() => handleCopy('tsv')}
        >
          {copyState?.format === 'tsv' && copyState.written ? <MessageCheckIcon /> : null}
          <span>TSV</span>
        </Button>
        <Button unstyled type="button" className="session-table-action session-table-action-icon" aria-label={languageLabels.downloadCsv} data-icon-tooltip={languageLabels.downloadCsv} onClick={handleDownloadCsv}>
          <Download aria-hidden="true" weight="regular" />
        </Button>
        <span className="session-sr-only" role="status">
          {copyState ? (copyState.written ? languageLabels.copied : languageLabels.copyFailed) : ''}
        </span>
      </div>
      {props.children}
    </div>
  );
});

/** 块级复制按钮只在写入成功后确认，并向键盘和读屏用户报告结果。 */
function SessionBlockCopyButton(props: { label: string; copiedLabel: string; failedLabel: string; text: string }) {
  const [result, setResult] = useState<{ text: string; written: boolean } | null>(null);
  const copied = result?.text === props.text && result.written;
  const feedback = result?.text === props.text ? (result.written ? props.copiedLabel : props.failedLabel) : '';
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), 1_400);
    return () => window.clearTimeout(timer);
  }, [result]);
  return (
    <Button
      unstyled
      type="button"
      className="session-copy-button"
      aria-label={feedback || props.label}
      data-icon-tooltip={feedback || props.label}
      data-copied={copied || undefined}
      disabled={!props.text}
      onClick={async () => {
        try {
          setResult({ text: props.text, written: await copyText(props.text) });
        } catch {
          setResult({ text: props.text, written: false });
        }
      }}
    >
      {copied ? <MessageCheckIcon /> : <Copy aria-hidden="true" weight="regular" />}
      <span className="session-sr-only" role="status">
        {feedback}
      </span>
    </Button>
  );
}

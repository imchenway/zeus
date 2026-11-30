import { PdfPreview } from './PdfPreview.js';
import { FileSelectionQuestionContext } from '../session/sideQuestionContext.js';
import { useWindowDocument } from '../ui/windowDocument.js';
import { createPortal } from 'react-dom';
import { createContext, useContext, Fragment, lazy, Suspense, useEffect, useMemo, useState, useRef, useCallback, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { ReadingStateScope, useReadingScroll, useReadingState } from '../ui/readingState.js';
import { isMacOSPlatform } from '../platform.js';
import { ArrowClockwiseIcon as ArrowClockwise } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ArrowCounterClockwiseIcon as ArrowCounterClockwise } from '@phosphor-icons/react/dist/csr/ArrowCounterClockwise';
import { ArrowSquareOutIcon as ArrowSquareOut } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import { ArrowsInSimpleIcon as ArrowsInSimple } from '@phosphor-icons/react/dist/csr/ArrowsInSimple';
import { ArrowsOutSimpleIcon as ArrowsOutSimple } from '@phosphor-icons/react/dist/csr/ArrowsOutSimple';
import { CopyIcon as Copy } from '@phosphor-icons/react/dist/csr/Copy';
import { DownloadSimpleIcon as DownloadSimple } from '@phosphor-icons/react/dist/csr/DownloadSimple';
import { EyeIcon as Eye } from '@phosphor-icons/react/dist/csr/Eye';
import { FileCodeIcon as FileCode } from '@phosphor-icons/react/dist/csr/FileCode';
import { FolderOpenIcon as FolderOpen } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { GitDiffIcon as GitDiff } from '@phosphor-icons/react/dist/csr/GitDiff';
import { MinusIcon as Minus } from '@phosphor-icons/react/dist/csr/Minus';
import { PlusIcon as Plus } from '@phosphor-icons/react/dist/csr/Plus';
import { PencilSimpleIcon as PencilSimple } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import {
  sourceLanguageOptions,
  filePreviewTextEncodings,
  type FilePreviewTextEncoding,
  detectSourceLanguage,
  userFacingErrorCause,
  type FilePreviewItem,
  type FilePreviewRequest,
  type FilePreviewChangeRange,
  type FileReview,
  type ConversationFileLocation,
  type ConversationCodeComment,
  type ConversationCodeCommentSide,
  type UserFacingErrorCause,
} from '@zeus/shared';
import { ModalPortal } from '../ui/ModalPortal.js';
import { Button } from '../ui/Button.js';
import { MenuSurface } from '../ui/MenuSurface.js';
import { ResourceLoading } from '../ui/ResourceLoading.js';
import { VisibleApplicationError, reportApplicationError } from '../ui/ApplicationErrorDialog.js';
import { FileWorkspaceToolbar } from './FileWorkspaceToolbar.js';
import { sourceLocationDecorations } from './sourceLocationDecorations.js';
import './filePreview.css';
import { useFilePreviewDraft } from './useFilePreviewDraft.js';
import { useFilePreviewRefresh } from './useFilePreviewRefresh.js';
import { useGitBlame } from './useGitBlame.js';
import type { PreparedFilePreview } from './preparedFilePreview.js';
import { FileFindButton, fileFindShortcut, openFileFindIn } from './fileFind.js';

/** 会话统一选择预览容器：图片可用弹窗，其他文件进入右侧审阅。 */
export const FilePreviewOpenContext = createContext<((request: FilePreviewRequest, image?: boolean) => void) | null>(null);
/** 文本差异复用已经读取的准确前后版本，不重复申请文件或改变授权范围。 */
export const FilePreviewDataContext = createContext<{
  /** 已授权的两端内容与显示偏好。 */
  items: FilePreviewItem[] | null;
  full: boolean;
  zh: boolean;
  unified: boolean;
  /** 本页恢复后按新快照重建差异。 */
  reverted?: boolean;
  /** 可写当前版本的草稿与保存状态，历史侧仍只读。 */
  editing?: ReturnType<typeof useFilePreviewDraft>;
  /** 只有工作区配对授权可写；调用期间由共享 Diff 阻止重复操作。 */
  onRevert?: (range: FilePreviewChangeRange) => Promise<void>;
  /** 工具栏放入现有标题行，避免重复占用垂直空间。 */
  toolbarTarget: HTMLElement | null;
  onFullChange: (full: boolean) => void;
  onUnifiedChange: (unified: boolean) => void;
  onPreview?: () => void;
  onRefresh?: () => void;
} | null>(null);

/** 文本编辑器仅在真正查看文本时加载。 */
const CodeEditor = lazy(() => import('./CodeEditor.js').then((module) => ({ default: module.CodeEditor })));
/** Git 差异继续使用既有的虚拟化增删行视图。 */
const CodeDiffView = lazy(() => import('./CodeDiffView.js').then((module) => ({ default: module.CodeDiffView })));
/** Markdown 沿用受限渲染器，不加载任意活动 HTML。 */
const Markdown = lazy(() => import('../session/ConversationMarkdown.js').then((module) => ({ default: module.ConversationMarkdown })));
/** 只有会话文件允许评论时才加载评论编辑器和门户。 */
const CommentableSourceCodePreview = lazy(() => import('../session/CommentableSourceCodePreview.js').then((module) => ({ default: module.CommentableSourceCodePreview })));
/** 工作簿视图仅在打开 Excel 时挂载，解析器驻留独立 Worker。 */
const SpreadsheetPreview = lazy(() => import('./SpreadsheetPreview.js').then((module) => ({ default: module.SpreadsheetPreview })));

/** 图标按钮只接受一个功能名称，同时用于悬浮提示和无障碍名称。 */
export function PreviewIconButton({
  label,
  children,
  tooltip = true,
  ...buttonProps
}: { label: string; children: ReactNode; /** 保留调用接口；普通图标与常见操作现在共用延迟提示。 */ tooltip?: boolean } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'className' | 'title' | 'type'>) {
  // 不把提示样式参数透传给原生按钮，所有已有提示使用统一气泡。
  void tooltip;
  return (
    <Button unstyled {...buttonProps} className="file-preview-icon-button" type="button" aria-label={label} data-icon-tooltip={label}>
      {children}
    </Button>
  );
}

/** 已经有独立源码预览的页面按需申请编辑目标，不提前重复读取整份文件。 */
export function FileSourceEditButton(props: { request: FilePreviewRequest; zh: boolean }) {
  /** 等待源码页导航时禁止重复申请。 */
  const [busy, setBusy] = useState(false);
  /** 源码页保存独立授权后立即释放本次临时预览。 */
  async function openEditor() {
    if (!window.zeus || busy) return;
    setBusy(true);
    /** 释放的令牌只来自本次操作，不影响原页面预览。 */
    let ids: string[] = [];
    try {
      /** 主进程重新检查当前文件存在性和工作区边界。 */
      const items = await window.zeus.loadFilePreview(props.request);
      ids = items.map((item) => item.id).filter(Boolean);
      /** 历史比较优先定位右侧当前工作区。 */
      const item = items.findLast((candidate) => candidate.canEdit);
      if (!item) throw new Error(props.zh ? '此文件没有可编辑的工作区版本。' : 'No editable workspace file is available.');
      await window.zeus.actOnFilePreview(item.id, 'edit');
    } catch (error) {
      reportApplicationError(error, { language: props.zh ? 'zh-CN' : 'en' });
    } finally {
      if (ids.length) await window.zeus.releaseFilePreview(ids).catch(() => undefined);
      setBusy(false);
    }
  }
  return (
    <PreviewIconButton label={props.zh ? '编辑工作区文件' : 'Edit workspace file'} disabled={busy} onClick={() => openEditor()}>
      <PencilSimple size={16} aria-hidden="true" />
    </PreviewIconButton>
  );
}

/** 打开引用先阅读文件；有 Git 改动时通过标准按钮进入比较，读取失败仍保留说明。 */
export function FileReviewContent(props: {
  review?: FileReview;
  zh: boolean;
  /** 会话源码对比时使用同一资源授权读取前后全文。 */
  previewRequest?: FilePreviewRequest;
  /** 保存比较中的当前版本后，所属源码预览重新读取正文。 */
  onSaved?: () => void | Promise<void>;
  /** 审阅操作并入调用方的文件工具栏，不再生成独立一行。 */
  toolbar: (actions: ReactNode) => ReactNode;
  children: ReactNode;
}) {
  /** 文件内容是默认入口，只有用户主动查看改动才显示差异。 */
  const [showDiff, setShowDiff] = useReadingState(`review-diff:${JSON.stringify(props.review?.location)}`, false);
  /** 恢复同一个行号入口时不覆盖之后手动选择的比较模式。 */
  const initialLocation = useRef(props.review?.location).current;
  /** 图标模式和完整按钮使用同一个操作名称。 */
  const diffActionLabel = showDiff ? (props.zh ? '返回文件' : 'Back to file') : props.zh ? '查看改动' : 'View changes';
  useEffect(() => {
    // 再次点击同一引用也回到源码，不能停留在上次切换的差异页。
    if (props.review?.location?.line && props.review.location !== initialLocation) setShowDiff(false);
  }, [props.review?.location]);
  return (
    <>
      {props.toolbar(
        props.review?.diff ? (
          <>
            <Button
              size="compact"
              aria-label={diffActionLabel}
              title={showDiff ? (props.zh ? '返回文件内容' : 'Back to file content') : props.zh ? '与上次提交比较（含暂存与未暂存改动）' : 'Compare with the last commit (staged and unstaged changes)'}
              onClick={() => setShowDiff(!showDiff)}
            >
              {showDiff ? <FileCode aria-hidden="true" /> : <GitDiff aria-hidden="true" />}
              <span className="file-toolbar-action-label">{diffActionLabel}</span>
            </Button>
            <span className="file-review-stats">
              <span className="is-addition" aria-label={`${props.zh ? '新增行数' : 'Added lines'}: ${props.review.diff.addedLines}`}>
                +{props.review.diff.addedLines}
              </span>
              <span className="is-deletion" aria-label={`${props.zh ? '删除行数' : 'Deleted lines'}: ${props.review.diff.deletedLines}`}>
                −{props.review.diff.deletedLines}
              </span>
            </span>
          </>
        ) : null,
      )}
      {props.review?.error ? (
        <p role="status">
          {props.zh ? 'Git 差异读取失败：' : 'Could not read Git diff: '}
          {props.review.error}
        </p>
      ) : null}
      {showDiff && props.review?.diff ? (
        <Suspense fallback={null}>
          {props.previewRequest ? (
            <FilePreview request={props.previewRequest} revision={JSON.stringify(props.review.diff)} zh={props.zh} onSaved={props.onSaved}>
              <CodeDiffView file={props.review.diff} unified hideFindButton label={props.zh ? '文件 Git 差异' : 'File Git diff'} />
            </FilePreview>
          ) : (
            <CodeDiffView file={props.review.diff} unified hideFindButton label={props.zh ? '文件 Git 差异' : 'File Git diff'} />
          )}
        </Suspense>
      ) : (
        props.children
      )}
    </>
  );
}

/** 所有文件入口共用加载、版本选择、失败重试和令牌释放。 */
export function FilePreview(props: {
  /** 业务身份同时作为缓存与异步隔离边界。 */
  request: FilePreviewRequest;
  /** 每次点击独立的位置，不作为文件读取权限发送。 */
  location?: ConversationFileLocation;
  /** 中英文文案。 */
  zh: boolean;
  /** 调用方顶栏使用本次预览结果，无需另外读取文件。 */
  renderHeader?: (item: FilePreviewItem | null) => ReactNode;
  /** 调用方的标签已显示文件名。 */
  fileNameInTab?: boolean;
  /** 文本继续复用原差异与评论界面。 */
  children?: ReactNode | ((toolbar: ReactNode, items: FilePreviewItem[] | null) => ReactNode);
  /** 调用方已有的关闭等操作并入预览工具栏。 */
  actions?: ReactNode;
  /** 已在源码页时直接定位其文件树。 */
  onRevealDirectory?: (path: string) => void;
  /** Git 比较已知的变更状态同时用于媒体文件名称。 */
  fileStatus?: string;
  /** 按当前审查宽度选择初始差异布局，已手动切换的布局优先。 */
  defaultUnified?: boolean;
  /** 外部已知的修订用于显式刷新当前文件。 */
  revision?: string | number;
  /** 交付页的补丁与授权全文共用一次读取。 */
  preparedPreview?: PreparedFilePreview;
  /** 在已知全文类型后只挂载一次差异编辑器。 */
  waitForContent?: boolean;
  /** 独立窗口的文本差异还在准备，媒体可直接显示。 */
  pendingDiff?: boolean;
  /** 文件保存成功后由所属页面刷新文件列表与统计。 */
  onSaved?: () => void | Promise<void>;
  /** 会话评论使用的稳定文件路径，附件缺省使用预览名称。 */
  commentPath?: string;
  /** 当前会话全部代码评论。 */
  comments?: ConversationCodeComment[];
  /** 缺省表示只读预览，不展示逐行评论入口。 */
  onCommentsChange?: (comments: ConversationCodeComment[]) => void;
}) {
  /** 序列化的请求避免父组件重渲染触发重复读取。 */
  const identity = JSON.stringify(props.request);
  return (
    <ReadingStateScope id={`${identity}:${JSON.stringify(props.location)}`}>
      <FilePreviewBody
        key={`${identity}:${JSON.stringify(props.location)}`}
        identity={identity}
        revision={props.revision}
        preparedPreview={props.preparedPreview}
        waitForContent={props.waitForContent}
        pendingDiff={props.pendingDiff}
        location={props.location}
        zh={props.zh}
        renderHeader={props.renderHeader}
        fileNameInTab={props.fileNameInTab}
        actions={props.actions}
        onRevealDirectory={props.onRevealDirectory}
        fileStatus={props.fileStatus}
        defaultUnified={props.defaultUnified}
        commentPath={props.commentPath}
        comments={props.comments}
        onCommentsChange={props.onCommentsChange}
        onSaved={props.onSaved}
      >
        {props.children}
      </FilePreviewBody>
    </ReadingStateScope>
  );
}

/** 一个挂载周期只对应一个文件身份。 */
function FilePreviewBody(props: {
  location?: ConversationFileLocation;
  identity: string;
  /** 同一文件的外部修订只触发后台读取。 */
  revision?: string | number;
  /** 同一文件预读所得的正文与授权生命周期。 */
  preparedPreview?: PreparedFilePreview;
  /** 避免只读补丁随后被整棵可编辑视图替换。 */
  waitForContent?: boolean;
  /** 文本差异需要补丁，媒体无需等它。 */
  pendingDiff?: boolean;
  zh: boolean;
  /** 顶栏与正文使用同一份已授权预览。 */
  renderHeader?: (item: FilePreviewItem | null) => ReactNode;
  /** 路径栏不再重复外部标签中的文件名。 */
  fileNameInTab?: boolean;
  children?: ReactNode | ((toolbar: ReactNode, items: FilePreviewItem[] | null) => ReactNode);
  /** 嵌入预览的附加操作。 */ actions?: ReactNode;
  /** 已在源码页时直接定位其文件树。 */ onRevealDirectory?: (path: string) => void;
  /** 文件的实际 Git 变更状态。 */ fileStatus?: string;
  /** 当前工作面在用户选择布局前采用的差异布局。 */ defaultUnified?: boolean;
  /** 弹窗提供关闭动作，单张图片据此使用纯预览布局。 */ onClose?: () => void;
  /** 会话评论使用的稳定文件路径。 */ commentPath?: string;
  /** 当前会话全部代码评论。 */ comments?: ConversationCodeComment[];
  /** 缺省表示只读预览，不展示逐行评论入口。 */ onCommentsChange?: (comments: ConversationCodeComment[]) => void;
  /** 正文回执已核实后通知所属页面，不把列表刷新失败当作保存失败。 */ onSaved?: () => void | Promise<void>;
}) {
  /** 系统标题栏使用当前文件名，嵌入式预览不改主工作区标题。 */
  const ownerDocument = useWindowDocument();
  /** 同一文件后台读取时保留内容，文件身份变化由外层重新挂载。 */
  const [items, setItems] = useState<FilePreviewItem[] | null>(() => props.preparedPreview?.items ?? null);
  /** 本次操作的可见错误。 */
  const [error, setError] = useState<UserFacingErrorCause | string>('');
  /** 主动刷新和磁盘变更都重新读取当前授权版本。 */
  const [attempt, setAttempt] = useState(0);
  useFilePreviewRefresh(
    JSON.parse(props.identity) as FilePreviewRequest,
    () => setAttempt((value) => value + 1),
    (cause) => setError(userFacingErrorCause(cause)),
    { items },
  );
  /** 编码选择仅重载只读预览，不影响源码保存。 */
  const [textEncoding, setTextEncoding] = useReadingState<FilePreviewTextEncoding | ''>('encoding', () => (JSON.parse(props.identity) as FilePreviewRequest).textEncoding ?? '');
  /** 当前选择的版本侧。 */
  const [selected, setSelected] = useReadingState('version', 1);
  /** 当前差异或内容展示方式。 */
  const [mode, setMode] = useReadingState<'auto' | 'preview' | 'diff'>('mode', 'auto');
  /** 全文只改变显示范围，不改变 Git 比较端点。 */
  const [full, setFull] = useReadingState('full', false);
  /** 仅记住手动选择，工作面变宽时仍可采用新的默认布局。 */
  const [unifiedPreference, setUnified] = useReadingState<boolean | undefined>('unified', undefined);
  /** 没有手动选择时使用当前工作面的布局，其他入口默认双列。 */
  const unified = unifiedPreference ?? props.defaultUnified ?? false;
  /** 实际差异组件将公共控件挂到同一标题行。 */
  const [toolbarTarget, setToolbarTarget] = useState<HTMLElement | null>(null);
  /** 读取和保存共享代次，保存回执不能被较早读取覆盖。 */
  const readRevision = useRef(0);
  /** 接纳后即登记令牌，关闭发生在 React 提交前也能完整释放。 */
  const ownedIds = useRef(new Set<string>());
  /** 可见版本持有独立引用，后台淘汰不会撤销正在使用的授权。 */
  const ownedPreparedReads = useRef(new Map<FilePreviewItem[], () => void>());
  /** 只按打开文件时是否已有补丁决定读取时机，迟到的补丁不会重启全文读取。 */
  const [deferRead] = useState(() => Boolean(props.children) && !props.waitForContent);
  useEffect(() => {
    const revision = ++readRevision.current;
    /** 卸载后拒绝迟到结果。 */
    let active = true;
    /** 当前窗口的受信主进程桥接。 */
    const bridge = window.zeus;
    setError('');
    if (!bridge?.loadFilePreview) {
      setError(props.zh ? '当前环境没有文件预览服务。' : 'File preview service is unavailable.');
      return;
    }
    /** 主动刷新与编码切换重新授权；正常切换复用同一快照的预读。 */
    const prepared = attempt === 0 && !textEncoding ? props.preparedPreview : undefined;
    /** 在读取完成前也持有引用，关闭或换文件后的迟到回执会归还。 */
    const releasePrepared = prepared?.retain();
    /** 无补丁的图片或正文立即读取，有补丁时等其完成一次浏览器绘制。 */
    const load = () => {
      void (prepared?.read ?? bridge.loadFilePreview({ ...(JSON.parse(props.identity) as FilePreviewRequest), textEncoding: textEncoding || undefined }))
        .then((result) => {
          const ids = result.map((item) => item.id).filter(Boolean);
          if (active && revision === readRevision.current) {
            if (releasePrepared) {
              if (ownedPreparedReads.current.has(result)) releasePrepared();
              else ownedPreparedReads.current.set(result, releasePrepared);
            } else for (const id of ids) ownedIds.current.add(id);
            setItems(result);
            // 后台与主动刷新都以新正文重建补丁，避免把不同读取批次拼在一起。
            if (!prepared) setReverted(true);
          } else if (releasePrepared) releasePrepared();
          else void bridge.releaseFilePreview(ids).catch(() => undefined);
        })
        .catch((cause: unknown) => {
          releasePrepared?.();
          if (active && revision === readRevision.current) setError(userFacingErrorCause(cause));
        });
    };
    /** 两帧间隔保证补丁至少绘制一次，关闭时取消尚未开始的全文读取。 */
    let firstFrame = 0;
    let secondFrame = 0;
    if (deferRead && !prepared) firstFrame = requestAnimationFrame(() => (secondFrame = requestAnimationFrame(load)));
    else load();
    return () => {
      active = false;
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, [props.identity, props.revision, props.zh, attempt, textEncoding, deferRead, props.preparedPreview]);
  // 内容替换完成或关闭后再释放上一版令牌，后台读取失败仍保留可用预览。
  useEffect(() => {
    const ids = items?.map((item) => item.id).filter(Boolean) ?? [];
    /** 缓存授权归还引用，本地新读和保存回执直接归还令牌。 */
    const shared = items && items === props.preparedPreview?.items;
    return () => {
      const releasePrepared = items ? ownedPreparedReads.current.get(items) : undefined;
      if (releasePrepared) {
        ownedPreparedReads.current.delete(items!);
        releasePrepared();
        return;
      }
      if (shared) return;
      for (const id of ids) ownedIds.current.delete(id);
      if (ids.length) void window.zeus?.releaseFilePreview(ids).catch(() => undefined);
    };
  }, [items]);
  /** 文字默认差异；有媒体时优先展示实际内容。 */
  const textOnly = items?.some((item) => item.kind === 'text') && items.every((item) => item.kind === 'text' || item.kind === 'unavailable');
  /** 正文未返回时先显示已有补丁；识别媒体后仍自动使用真实媒体预览。 */
  const showDiff = Boolean(props.children) && (!props.waitForContent || items || error) && (mode === 'diff' || (mode === 'auto' && (!items || textOnly)));
  /** 图片两端使用并排展示。 */
  const images = items && items.length === 2 && items.some((item) => item.kind === 'image') && items.every((item) => item.kind === 'image' || item.kind === 'unavailable');
  /** 当前可用版本侧。 */
  const current = items?.[Math.min(selected, items.length - 1)];
  /** 优先编辑右侧的当前工作区文件；历史版本也只能打开已授权的当前文件。 */
  const editableItem = items?.findLast((item) => item.canEdit);
  /** 完整前后端都存在或明确为空时，才允许宣称左右全文。 */
  const fullAvailable = items?.length === 2 && items.every((item) => item.missing || (item.kind === 'text' && item.content !== undefined && !item.truncated));
  /** 异步恢复回执不再更新已关闭的预览。 */
  const active = useRef(true);
  /** 保存、恢复或主动刷新后，差异由新读取的两端正文接管。 */
  const [reverted, setReverted] = useState(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      void window.zeus?.releaseFilePreview([...ownedIds.current]).catch(() => undefined);
      ownedIds.current.clear();
      for (const release of ownedPreparedReads.current.values()) release();
      ownedPreparedReads.current.clear();
    };
  }, []);
  /** 保存与恢复回执统一接管授权，关闭后的迟到结果立即释放。 */
  const acceptItems = useCallback(
    (result: FilePreviewItem[]) => {
      const ids = result.map((item) => item.id).filter(Boolean);
      if (!active.current) {
        void window.zeus?.releaseFilePreview(ids).catch(() => undefined);
        return;
      }
      ++readRevision.current;
      for (const id of ids) ownedIds.current.add(id);
      setReverted(true);
      setItems(result);
      void Promise.resolve()
        .then(() => props.onSaved?.())
        .catch((cause) => reportApplicationError(cause, { language: props.zh ? 'zh-CN' : 'en' }));
    },
    [props.onSaved, props.zh],
  );
  /** 草稿跨文件切换保留，重新载入仍使用主进程的新版本授权。 */
  const editing = useFilePreviewDraft(props.identity, items, acceptItems);
  /** 后端从旧侧读取替换文本，页面只传原始行范围。 */
  const revertBlock = useCallback(
    async (range: FilePreviewChangeRange) => {
      if (editing.dirty || editing.saving) throw new Error('请先保存或放弃当前草稿。');
      if (!items?.[0]?.id || !items[1]?.canRevert || !window.zeus?.revertFilePreviewBlock) throw new Error('当前差异没有可恢复的工作区版本。');
      acceptItems(await window.zeus.revertFilePreviewBlock({ ...range, beforeId: items[0].id, afterId: items[1].id }));
    },
    [items, acceptItems, editing.dirty, editing.saving],
  );
  /** 内容和显示范围通过上下文传给全部差异入口。 */
  const previewData = useMemo(
    () => ({
      items,
      reverted,
      editing,
      onRevert: items?.[1]?.canRevert && window.zeus?.revertFilePreviewBlock ? revertBlock : undefined,
      full: full && Boolean(fullAvailable),
      zh: props.zh,
      unified,
      toolbarTarget,
      onFullChange: setFull,
      onUnifiedChange: setUnified,
      onPreview: () => setMode('preview'),
      onRefresh: () => setAttempt((value) => value + 1),
    }),
    [items, reverted, editing, revertBlock, full, fullAvailable, props.zh, unified, toolbarTarget],
  );
  /** 只精简单图弹窗，仓库内容、版本对比与其他文件仍使用完整操作。 */
  const simpleImage = Boolean(props.onClose && items?.length === 1 && current?.kind === 'image' && current.url);
  useEffect(() => {
    if (props.onClose && ownerDocument !== document && current) ownerDocument.title = `${current.name} · ${props.zh ? '文件预览' : 'File preview'}`;
  }, [ownerDocument, current, props.onClose, props.zh]);
  /** 目录附件或不可解码附件仍保留既有受信打开操作。 */
  const attachment = JSON.parse(props.identity) as FilePreviewRequest;
  /** 继续通过附件凭据打开，不根据错误状态放宽路径权限。 */
  async function openAttachment() {
    if (attachment.kind !== 'attachment') return;
    try {
      if (!(await window.zeus?.openConversationInputResource(attachment))?.opened) throw new Error(props.zh ? '附件无法打开。' : 'Could not open attachment.');
    } catch (cause) {
      setError(userFacingErrorCause(cause));
    }
  }
  /** 版本预览里的按钮切回差异，窄工具栏以图标保留该入口。 */
  const viewDiffLabel = props.zh ? '查看差异' : 'View changes';
  /** 单文件的刷新、版本切换与系统操作放在同一行；比较视图保留公共操作栏。 */
  const toolbar = (
    <>
      {showDiff ? (
        <span className="diff-review-toolbar-slot" ref={setToolbarTarget} />
      ) : props.children ? (
        <Button size="compact" aria-label={viewDiffLabel} data-icon-tooltip={viewDiffLabel} onClick={() => setMode('diff')}>
          <GitDiff size={16} aria-hidden="true" />
          <span className="file-toolbar-action-label">{viewDiffLabel}</span>
        </Button>
      ) : null}
      {!showDiff && !images && items && items.length > 1
        ? items.map((item, index) => (
            <PreviewIconButton key={index} label={item.label} aria-pressed={current === item} onClick={() => setSelected(index)}>
              {index === 0 ? <ArrowCounterClockwise size={16} aria-hidden="true" /> : <ArrowClockwise size={16} aria-hidden="true" />}
            </PreviewIconButton>
          ))
        : null}
      {attachment.kind === 'attachment' && items?.every((item) => item.kind === 'unavailable') ? (
        <PreviewIconButton label={props.zh ? '打开附件' : 'Open attachment'} onClick={() => openAttachment()}>
          <ArrowSquareOut size={16} aria-hidden="true" />
        </PreviewIconButton>
      ) : null}
      {!showDiff ? (
        <PreviewIconButton label={error ? (props.zh ? '重试' : 'Retry') : props.zh ? '刷新' : 'Refresh'} onClick={() => setAttempt((value) => value + 1)}>
          <ArrowClockwise size={16} aria-hidden="true" />
        </PreviewIconButton>
      ) : null}
      {editableItem ? (
        <PreviewIconButton
          label={editing.dirty ? (props.zh ? '请先保存或放弃 Diff 草稿' : 'Save or discard the diff draft first') : props.zh ? '在源码页编辑工作区文件' : 'Edit workspace file in Source'}
          disabled={editing.dirty || editing.saving}
          onClick={() => {
            return window.zeus
              ?.actOnFilePreview(editableItem.id, 'edit')
              .then(() => props.onClose?.())
              .catch((cause: unknown) => setError(userFacingErrorCause(cause)));
          }}
        >
          <PencilSimple size={16} aria-hidden="true" />
        </PreviewIconButton>
      ) : null}
      {props.actions}
    </>
  );
  return (
    <FilePreviewDataContext.Provider value={previewData}>
      {props.renderHeader?.(current ?? null)}
      <section className={`file-preview${simpleImage ? ' file-preview-simple-image' : ''}`} aria-label={props.zh ? '文件预览' : 'File preview'}>
        {props.onClose ? (
          <header className="file-preview-dialog-header">
            <strong>{simpleImage ? (props.zh ? '图片预览' : 'Image preview') : props.zh ? '文件预览' : 'File preview'}</strong>
            <Button unstyled type="button" className="file-preview-close" aria-label={props.zh ? '关闭' : 'Close'} data-icon-tooltip={props.zh ? '关闭' : 'Close'} onClick={props.onClose}>
              <X size={18} aria-hidden="true" />
            </Button>
          </header>
        ) : null}
        {showDiff && error ? (
          <p role="alert">
            <VisibleApplicationError error={error} language={props.zh ? 'zh-CN' : 'en'} />
          </p>
        ) : null}
        {showDiff && items?.some((item) => item.truncated || (item.kind === 'unavailable' && !item.missing)) ? (
          <p role="status">{props.zh ? '部分版本不可用或已截断，无法显示两侧全文。' : 'A version is unavailable or truncated. Full-file comparison is unavailable.'}</p>
        ) : null}
        {(!simpleImage || error) && !(showDiff && typeof props.children === 'function') && (showDiff || images || !current || error) ? (
          <nav className="file-preview-toolbar" aria-label={props.zh ? '预览操作' : 'Preview actions'}>
            {toolbar}
          </nav>
        ) : null}
        {showDiff ? (
          typeof props.children === 'function' ? (
            props.children(toolbar, items)
          ) : (
            props.children
          )
        ) : error ? (
          <p role="alert">{simpleImage && typeof error === 'string' ? error : <VisibleApplicationError error={error} language={props.zh ? 'zh-CN' : 'en'} />}</p>
        ) : !items || (props.pendingDiff && textOnly) ? (
          <p role="status">{items ? (props.zh ? '正在读取差异…' : 'Loading diff…') : props.zh ? '正在读取文件…' : 'Loading file…'}</p>
        ) : simpleImage && current?.url ? (
          <PreviewImage url={current.url} name={current.name} previewId={current.id} zh={props.zh} compact onError={() => setError(props.zh ? '图片已损坏或无法解码，请重试。' : 'The image could not be decoded. Please retry.')} />
        ) : (
          <div className={images ? 'file-preview-pair' : 'file-preview-single'}>
            {(images ? items : current ? [current] : []).map((item, index) => (
              <ReadingStateScope key={`${index}:${item.label}`} id={item.label}>
                <FilePreviewContent
                  onSaved={() => setAttempt((value) => value + 1)}
                  key={`${index}:${item.label}`}
                  item={props.location ? { ...item, review: { ...item.review, location: props.location } } : item}
                  request={attachment}
                  onRevealDirectory={props.onRevealDirectory}
                  fileNameInTab={props.fileNameInTab}
                  zh={props.zh}
                  fileStatus={props.fileStatus}
                  commentPath={props.commentPath}
                  commentSide={items.length > 1 && current === items[0] ? 'left' : 'right'}
                  comments={props.comments}
                  onCommentsChange={props.onCommentsChange}
                  encoding={textEncoding}
                  onEncodingChange={(encoding) => {
                    // 用户选择编码时保留内容预览，避免文本解码成功后跳回默认差异页。
                    setMode('preview');
                    setTextEncoding(encoding);
                  }}
                  toolbar={images ? undefined : toolbar}
                />
              </ReadingStateScope>
            ))}
          </div>
        )}
      </section>
    </FilePreviewDataContext.Provider>
  );
}

/** 图片菜单的线图标区分复制、保存和本地文件操作。 */
const imagePreviewMenuIcons = { copy: Copy, export: DownloadSimple, open: ArrowSquareOut, reveal: FolderOpen };

/** 可复用的透明背景图片视图，支持原尺寸与放大检查小图标。 */
export function PreviewImage(props: {
  url: string;
  name: string;
  zh: boolean;
  onError?: () => void;
  /** 文件令牌用于另存原文件、打开和定位；截图没有本地文件身份。 */ previewId?: string;
  /** 会话资源按操作申请短期文件授权，复用其已有释放流程。 */ onFileAction?: (action: 'export' | 'open' | 'reveal') => Promise<void>;
  /** 单图弹窗将尺寸和缩放收在底部一行。 */ compact?: boolean;
}) {
  /** 菜单和图片转换使用预览所属窗口，不向主窗口转移焦点。 */
  const ownerDocument = useWindowDocument();
  /** 图片所在弹层决定菜单的挂载位置。 */
  const imageRef = useRef<HTMLImageElement>(null);
  /** 右键或键盘菜单的窗口内坐标。 */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** 图片操作失败在当前预览内显示。 */
  const [error, setError] = useState<UserFacingErrorCause | string>('');
  /** 图片原始尺寸和放大模式下保留画布内的位置。 */
  const imageScroll = useReadingScroll('image');
  /** 零代表适应窗口，正值代表原尺寸倍率。 */
  const [zoom, setZoom] = useReadingState('image-zoom', 0);
  /** 解码后的真实像素尺寸。 */
  const [dimensions, setDimensions] = useState('');
  /** 记录当前图片解码失败。 */
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    setDimensions('');
    setMenu(null);
    setError('');
  }, [props.url]);
  /** 有文件身份时保留原格式导出，截图按当前像素复制或另存为 PNG。 */
  async function action(value: 'copy' | 'export' | 'open' | 'reveal') {
    setMenu(null);
    setError('');
    try {
      if (!window.zeus) throw new Error(props.zh ? '当前环境不支持图片操作。' : 'Image actions are unavailable in this environment.');
      if (value === 'open' || value === 'reveal' || (value === 'export' && (props.previewId || props.onFileAction))) {
        if (props.onFileAction) return await props.onFileAction(value);
        if (!props.previewId) throw new Error(props.zh ? '图片没有本地文件。' : 'This image has no local file.');
        await window.zeus.actOnFilePreview(props.previewId, value);
        return;
      }
      /** 重新读取已授权图片，避免直接绘制跨源图片导致画布不可导出。 */
      const response = await fetch(props.url);
      if (!response.ok) throw new Error(props.zh ? '图片读取失败，请重试。' : 'Could not read the image. Please retry.');
      /** 按原始像素解码，不把预览缩放倍率写入剪贴板。 */
      const bitmap = await createImageBitmap(await response.blob());
      try {
        /** PNG 同时适用于透明图片、剪贴板与无本地文件的截图。 */
        const canvas = Object.assign(ownerDocument.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
        /** 只使用二维像素画布，不读取或执行图片中的活动内容。 */
        const context = canvas.getContext('2d');
        if (!context) throw new Error(props.zh ? '无法读取图片像素。' : 'Could not read image pixels.');
        context.drawImage(bitmap, 0, 0);
        await window.zeus.actOnImagePreview(canvas.toDataURL('image/png'), value, `${props.name.replace(/\.[^./\\]+$/u, '') || 'image'}.png`);
      } finally {
        bitmap.close();
      }
    } catch (cause) {
      setError(userFacingErrorCause(cause));
    }
  }
  /** 没有本地文件的截图只提供可执行的复制和另存操作。 */
  const actions: Array<'copy' | 'export' | 'open' | 'reveal'> = props.previewId || props.onFileAction ? ['copy', 'export', 'open', 'reveal'] : ['copy', 'export'];
  /** 同一菜单使用简短动词，不重复图片名称。 */
  const labels = props.zh ? { copy: '复制图片', export: '另存为…', open: '打开文件', reveal: '定位文件' } : { copy: 'Copy image', export: 'Save image as…', open: 'Open file', reveal: 'Reveal file' };
  return (
    <div className={`file-preview-image${props.compact ? ' file-preview-image-compact' : ''}`}>
      <div className="file-preview-toolbar" role="group" aria-label={props.zh ? '图片缩放' : 'Image zoom'}>
        <span>{dimensions}</span>
        {props.compact ? (
          <PreviewIconButton label={zoom ? (props.zh ? '适应窗口' : 'Fit') : props.zh ? '原始尺寸' : 'Actual size'} onClick={() => setZoom(zoom ? 0 : 1)}>
            {zoom ? <ArrowsInSimple size={18} aria-hidden="true" /> : <ArrowsOutSimple size={18} aria-hidden="true" />}
          </PreviewIconButton>
        ) : (
          <>
            <PreviewIconButton label={props.zh ? '适应窗口' : 'Fit'} aria-pressed={zoom === 0} onClick={() => setZoom(0)}>
              <ArrowsInSimple size={18} aria-hidden="true" />
            </PreviewIconButton>
            <PreviewIconButton label={props.zh ? '原始尺寸' : 'Actual size'} aria-pressed={zoom === 1} onClick={() => setZoom(1)}>
              <ArrowsOutSimple size={18} aria-hidden="true" />
            </PreviewIconButton>
          </>
        )}
        <PreviewIconButton tooltip={false} label={props.zh ? '缩小' : 'Zoom out'} onClick={() => setZoom((value) => Math.max(0.25, (value || 1) / 2))}>
          <Minus size={18} aria-hidden="true" />
        </PreviewIconButton>
        <PreviewIconButton tooltip={false} label={props.zh ? '放大' : 'Zoom in'} onClick={() => setZoom((value) => Math.min(16, (value || 1) * 2))}>
          <Plus size={18} aria-hidden="true" />
        </PreviewIconButton>
        {zoom && !props.compact ? <span>{zoom * 100}%</span> : null}
      </div>
      {error ? (
        <p role="alert">
          <VisibleApplicationError error={error} language={props.zh ? 'zh-CN' : 'en'} />
        </p>
      ) : null}
      <div
        ref={imageScroll}
        className="file-preview-checker"
        tabIndex={failed || !dimensions ? undefined : 0}
        aria-label={props.name}
        aria-haspopup={failed || !dimensions ? undefined : 'menu'}
        onContextMenu={(event) => {
          if (failed || !dimensions) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.focus({ preventScroll: true });
          setMenu({ x: event.clientX, y: event.clientY });
        }}
        onKeyDown={(event) => {
          if (failed || !dimensions || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
          event.preventDefault();
          event.stopPropagation();
          /** 键盘菜单放在画布左上角，定位继续由共享菜单限制在窗口内。 */
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({ x: rect.left + 16, y: rect.top + 16 });
        }}
      >
        {failed ? (
          <p role="alert">{props.zh ? '图片已损坏或无法解码。请使用“打开文件”。' : 'The image could not be decoded. Use Open to view it in a system app.'}</p>
        ) : (
          <img
            ref={imageRef}
            src={props.url}
            alt={props.name}
            className={zoom ? 'is-actual-size' : ''}
            style={zoom ? { zoom } : undefined}
            onLoad={(event) => setDimensions(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)}
            onError={() => {
              setFailed(true);
              setMenu(null);
              return props.onError?.();
            }}
          />
        )}
      </div>
      {menu
        ? createPortal(
            <MenuSurface className="zeus-context-menu" aria-label={props.zh ? '图片操作' : 'Image actions'} style={{ left: menu.x, top: menu.y }} onClose={() => setMenu(null)} onContextMenu={(event) => event.preventDefault()}>
              {actions.map((value) => {
                /** 图标与当前图片动作对应，按钮名称来自文字。 */
                const Icon = imagePreviewMenuIcons[value];
                return (
                  <Fragment key={value}>
                    {value === 'open' ? <hr /> : null}
                    <Button unstyled type="button" role="menuitem" onClick={() => action(value)}>
                      <Icon aria-hidden="true" />
                      <span>{labels[value]}</span>
                    </Button>
                  </Fragment>
                );
              })}
            </MenuSurface>,
            imageRef.current?.closest('[data-zeus-primitive="modal"], .macos-ai-app') ?? ownerDocument.body,
          )
        : null}
    </div>
  );
}

/** 已授权内容和系统操作共用明确的失败状态，绝不自动打开外部应用。 */
function FilePreviewContent(props: {
  item: FilePreviewItem;
  /** 嵌套 Git 比较保存后刷新当前资源预览。 */
  onSaved: () => void;
  /** 会话资源的文件审阅继续使用原业务身份。 */
  request: FilePreviewRequest;
  /** 已在源码页时直接定位其文件树。 */
  onRevealDirectory?: (path: string) => void;
  /** 文件名已由外部源码或审阅标签显示。 */
  fileNameInTab?: boolean;
  zh: boolean;
  /** 比较视图提供的真实 Git 状态。 */ fileStatus?: string;
  /** 当前用户选择的解码方式。 */ encoding: FilePreviewTextEncoding | '';
  /** 会话评论使用的稳定文件路径。 */ commentPath?: string;
  /** 当前文件版本对应的评论侧。 */ commentSide: ConversationCodeCommentSide;
  /** 当前会话全部代码评论。 */ comments?: ConversationCodeComment[];
  /** 缺省表示只读预览，不展示逐行评论入口。 */ onCommentsChange?: (comments: ConversationCodeComment[]) => void;
  /** 编码切换重读已授权文件。 */ onEncodingChange(encoding: FilePreviewTextEncoding | ''): void;
  /** 刷新和编辑操作与系统文件操作共用路径栏。 */ toolbar?: ReactNode;
}) {
  /** 当前已授权的文件描述。 */
  const [loadedReview, setLoadedReview] = useState<{ id: string; review: FileReview } | null>(null);
  /** 审阅结果绑定预览令牌，切换文件后不会把旧 Git 信息贴到新正文。 */
  const item = loadedReview?.id === props.item.id ? { ...props.item, review: { ...loadedReview.review, location: props.item.review?.location ?? loadedReview.review.location } } : props.item;
  useEffect(() => {
    if (props.request.kind !== 'resource' || props.request.comparison || props.item.kind !== 'text' || !props.item.id || !window.zeus?.loadFilePreviewReview) return;
    let active = true;
    void window.zeus
      .loadFilePreviewReview(props.item.id)
      .then((review) => {
        if (active && review) setLoadedReview({ id: props.item.id, review });
      })
      .catch((cause: unknown) => {
        if (active) reportApplicationError(cause, { language: props.zh ? 'zh-CN' : 'en', background: true });
      });
    return () => {
      active = false;
    };
  }, [props.item.id, props.item.kind, props.request.kind, props.request.kind === 'resource' ? props.request.comparison : undefined, props.zh]);
  /** 优先展示会话或仓库相对路径，打开操作仍只使用资源令牌。 */
  const displayPath = props.commentPath ?? ('path' in props.request ? props.request.path : (item.path ?? item.name));
  /** 阅读身份不使用每次读取都会更换的授权令牌。 */
  const readingIdentity = `${JSON.stringify(props.request)}:${item.label}`;
  /** 归属绑定预览版本令牌，不根据显示名称猜测目录。 */
  const blame = useGitBlame({ previewId: item.blame === undefined && !item.blameError ? item.id || undefined : undefined });
  /** 通用文本入口与会话源码使用同一行定位高亮，保留范围终点。 */
  const locationDecorations = useMemo(() => (item.review?.location?.line ? sourceLocationDecorations(() => item.review?.location) : []), [item.review?.location]);
  /** 自动识别可切换为已支持语法或纯文本，不改变文件正文。 */
  const [language, setLanguage] = useReadingState('language', () => detectSourceLanguage(item.name, item.content) ?? 'text'); /** 用户选择的源码展示状态。 */
  const [source, setSource] = useReadingState(`source:${item.label}`, Boolean(item.review?.location?.line));
  /** 二进制正文使用各自支持的文字查找范围。 */
  const documentFind = Boolean(item.url && (item.kind === 'pdf' || (item.kind === 'spreadsheet' && item.byteLength > 0)));
  const canFind = item.content !== undefined || documentFind;
  /** 正文挂载后响应来自预览工具栏的查找。 */
  const [searchRequest, setSearchRequest] = useState(0);
  /** 搜索对象只从当前文件的正文或差异中选取。 */
  const fileRef = useRef<HTMLElement>(null);
  /** Markdown 各版本分别恢复，不使用每次加载都会变化的资源令牌。 */
  const markdownScroll = useReadingScroll(`markdown:${item.label}`);
  /** 本次操作的可见错误。 */
  const [error, setError] = useState<UserFacingErrorCause | string>('');
  /** Markdown 使用已有受限阅读组件。 */
  const markdown = /\.(md|markdown)$/iu.test(item.name);
  /** 文件选区交付给所属会话的侧栏。 */
  const onAskInSidebar = useContext(FileSelectionQuestionContext);
  /** 文件阅览在有侧栏时共用选区工具栏，不要求评论可写。 */
  const selectionPreviewVisible = props.comments !== undefined || props.onCommentsChange !== undefined || Boolean(onAskInSidebar);
  /** 文本效果页切到源码，已显示的差异保持当前视图。 */
  function openSourceFind(): void {
    if (item.content !== undefined) setSource(true);
    setSearchRequest((request) => request + 1);
  }
  /** 用户动作只发送资源令牌，主进程再次检查所属窗口与文件身份。 */
  async function action(value: 'quick-look' | 'open' | 'reveal' | 'export' | 'reveal-directory', directoryPath?: string) {
    setError('');
    try {
      await window.zeus?.actOnFilePreview(item.id, value, directoryPath);
    } catch (cause) {
      setError(userFacingErrorCause(cause));
    }
  }
  return (
    <article ref={fileRef} className="file-preview-content" onKeyDown={(event) => fileFindShortcut(event, canFind ? openSourceFind : undefined, documentFind)}>
      <FileReviewContent
        onSaved={props.onSaved}
        previewRequest={props.request.kind === 'resource' ? { ...props.request, comparison: 'head' } : undefined}
        review={item.kind === 'text' ? item.review : undefined}
        zh={props.zh}
        toolbar={(reviewActions) => (
          <>
            <FileWorkspaceToolbar
              path={props.onRevealDirectory ? displayPath : (item.workspaceRelativePath ?? displayPath)}
              copyPath={displayPath}
              name={item.name}
              fileNameInTab={props.fileNameInTab}
              status={props.fileStatus ?? item.review?.status ?? item.review?.diff?.changeType}
              zh={props.zh}
              onRevealDirectory={props.onRevealDirectory ?? (item.workspaceRelativePath ? (path) => action('reveal-directory', path) : undefined)}
            >
              {reviewActions}
              {props.toolbar}
              {canFind ? (
                <FileFindButton
                  zh={props.zh}
                  onFind={() => {
                    if (!openFileFindIn(fileRef.current)) openSourceFind();
                  }}
                />
              ) : null}
              {item.id ? (
                <>
                  {(markdown || item.mime === 'image/svg+xml') && item.content !== undefined ? (
                    <PreviewIconButton label={source ? (props.zh ? '查看效果' : 'Rendered') : props.zh ? '查看源码' : 'Source'} aria-pressed={source} onClick={() => setSource(!source)}>
                      {source ? <Eye size={18} aria-hidden="true" /> : <FileCode size={18} aria-hidden="true" />}
                    </PreviewIconButton>
                  ) : null}
                  {/* Quick Look 仅有 macOS 原生入口，其他系统使用相邻的打开文件操作。 */}
                  {isMacOSPlatform() ? (
                    <PreviewIconButton label={props.zh ? '系统预览' : 'Quick Look'} onClick={() => action('quick-look')}>
                      <Eye size={18} aria-hidden="true" />
                    </PreviewIconButton>
                  ) : null}
                  <PreviewIconButton label={props.zh ? '定位文件' : 'Reveal'} onClick={() => action('reveal')}>
                    <FolderOpen size={18} aria-hidden="true" />
                  </PreviewIconButton>
                  <PreviewIconButton label={props.zh ? '导出此版本' : 'Export version'} onClick={() => action('export')}>
                    <DownloadSimple size={18} aria-hidden="true" />
                  </PreviewIconButton>
                  <Button size="compact" aria-label={props.zh ? '打开文件' : 'Open file'} onClick={() => action('open')}>
                    <ArrowSquareOut size={18} aria-hidden="true" />
                    {props.zh ? '打开' : 'Open'}
                  </Button>
                </>
              ) : null}
            </FileWorkspaceToolbar>
            {error ? (
              <p role="alert">
                <VisibleApplicationError error={error} language={props.zh ? 'zh-CN' : 'en'} />
              </p>
            ) : null}
            {item.reason ? <p role="status">{item.reason}</p> : item.id && item.byteLength === 0 ? <p role="status">{props.zh ? '此版本是空文件。' : 'This version is an empty file.'}</p> : null}
          </>
        )}
      >
        {(item.kind === 'text' || source) && item.content !== undefined ? (
          <Suspense fallback={null}>
            {markdown && !source ? (
              <div ref={markdownScroll} className="file-preview-markdown">
                <Markdown text={item.content} streamId={readingIdentity} phase="final" language={props.zh ? 'zh-CN' : 'en-US'} documentMode />
              </div>
            ) : (
              <div className="file-preview-text">
                {selectionPreviewVisible ? (
                  <CommentableSourceCodePreview
                    searchRequest={searchRequest}
                    key={readingIdentity}
                    identity={readingIdentity}
                    path={props.commentPath ?? item.name}
                    content={item.content}
                    blame={item.blame}
                    language={language}
                    label={item.name}
                    side={props.commentSide}
                    locale={props.zh ? 'zh-CN' : 'en-US'}
                    blameLines={item.blame ?? blame?.lines}
                    location={item.review?.location}
                    comments={props.comments}
                    onCommentsChange={props.onCommentsChange}
                  />
                ) : (
                  <CodeEditor
                    searchRequest={searchRequest}
                    path={item.name}
                    label={item.name}
                    language={language}
                    content={item.content}
                    location={item.review?.location}
                    extensions={locationDecorations}
                    blame={item.blame ?? blame?.lines}
                    blameLocale={props.zh ? 'zh-CN' : 'en-US'}
                    blameLines={item.blame ?? blame?.lines}
                    locale={props.zh ? 'zh-CN' : 'en-US'}
                    readOnly
                  />
                )}
              </div>
            )}
          </Suspense>
        ) : item.kind === 'spreadsheet' && item.url && item.byteLength > 0 ? (
          <Suspense fallback={<ResourceLoading label={props.zh ? '正在读取 Excel…' : 'Reading workbook…'} />}>
            <SpreadsheetPreview key={item.url} url={item.url} name={item.name} readingKey={item.label} zh={props.zh} searchRequest={searchRequest} />
          </Suspense>
        ) : item.kind === 'image' && item.url ? (
          <PreviewImage url={item.url} name={item.name} previewId={item.id} zh={props.zh} />
        ) : item.kind === 'pdf' && item.url ? (
          <PdfPreview key={item.id} id={item.id} name={item.name} zh={props.zh} searchRequest={searchRequest} onOpenFind={openSourceFind} />
        ) : item.kind === 'audio' && item.url ? (
          <audio controls preload="metadata" src={item.url} aria-label={item.name} onError={() => setError(props.zh ? '音频无法解码，请使用“打开文件”。' : 'Audio could not be decoded. Use Open to play it in a system app.')} />
        ) : item.kind === 'video' && item.url ? (
          <video controls preload="metadata" src={item.url} aria-label={item.name} onError={() => setError(props.zh ? '视频无法解码，请使用“打开文件”。' : 'Video could not be decoded. Use Open to play it in a system app.')} />
        ) : null}
      </FileReviewContent>
      <footer className="file-preview-statusbar">
        <small title={item.mime}>
          {item.label}
          {item.submodule ? '' : ` · ${item.byteLength.toLocaleString()} B`}
          {item.encoding ? ` · ${item.encoding.toUpperCase()}` : ''}
        </small>
        <div className="file-preview-settings">
          {item.id && (item.kind === 'text' || item.mime === 'application/octet-stream' || item.mime === 'image/svg+xml') ? (
            <label className="file-preview-setting">
              <span>{props.zh ? '编码' : 'Encoding'}</span>
              <select aria-label={props.zh ? '预览编码' : 'Preview encoding'} value={props.encoding} onChange={(event) => props.onEncodingChange(event.currentTarget.value as FilePreviewTextEncoding | '')}>
                <option value="">{props.zh ? '自动识别' : 'Automatic'}</option>
                {filePreviewTextEncodings.map((encoding) => (
                  <option key={encoding} value={encoding}>
                    {encoding.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {item.content !== undefined && !item.submodule && (item.kind === 'text' || source) ? (
            <label className="file-preview-setting">
              <span>{props.zh ? '语言' : 'Language'}</span>
              <select
                aria-label={props.zh ? '预览高亮语言' : 'Preview syntax language'}
                value={language}
                onChange={(event) => {
                  // 阅读模式下选择高亮语言时打开源码，使语言选择立即可见。
                  setLanguage(event.currentTarget.value);
                  if (markdown) setSource(true);
                }}
              >
                <option value="text">{props.zh ? '纯文本' : 'Plain text'}</option>
                {sourceLanguageOptions.map((language) => (
                  <option key={language} value={language}>
                    {language}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </footer>
    </article>
  );
}

/** 文件弹窗复用产品现有焦点管理和 Escape 关闭行为。 */
export function FilePreviewDialog(props: { request: FilePreviewRequest; zh: boolean; onClose(): void }) {
  /** 弹窗与嵌入视图共用加载和释放流程，以请求身份隔离异步结果。 */
  const identity = JSON.stringify(props.request);
  /** 弹窗引用交付后关闭阅览窗口，让所属会话的侧栏接管焦点。 */
  const onAskInSidebar = useContext(FileSelectionQuestionContext);
  return (
    <ModalPortal
      systemWindow="file-preview"
      windowActivation={identity}
      windowTitle={props.zh ? '文件预览' : 'File preview'}
      rootClassName="file-preview-portal"
      onDismiss={props.onClose}
      role="dialog"
      aria-label={props.zh ? '文件预览' : 'File preview'}
    >
      <section className="file-preview-dialog" data-modal-surface="dialog">
        <FileSelectionQuestionContext.Provider
          value={
            onAskInSidebar
              ? (position, sendImmediately) => {
                  props.onClose();
                  onAskInSidebar(position, sendImmediately);
                }
              : null
          }
        >
          <FilePreviewBody key={identity} identity={identity} zh={props.zh} onClose={props.onClose} />
        </FileSelectionQuestionContext.Provider>
      </section>
    </ModalPortal>
  );
}

/** 无文本片段时明确说明已知变更类型，不能从空补丁推断二进制内容。 */
export function fileDiffEmptyMessage(file: { changeType: string; oldPath: string; newPath: string }, zh: boolean): string {
  if (file.changeType === 'added') return zh ? '新增文件，没有文本行变化；内容预览可查看文件。' : 'Added file with no changed text lines. Open the content preview.';
  if (file.changeType === 'deleted') return zh ? '文件已删除；内容预览可查看变更前版本。' : 'Deleted file. Preview the previous version.';
  if (file.changeType === 'renamed') return zh ? `文件已重命名：${file.oldPath} → ${file.newPath}，没有文本行变化。` : `Renamed: ${file.oldPath} → ${file.newPath}; no changed text lines.`;
  if (file.changeType === 'copied') return zh ? `文件已复制：${file.oldPath} → ${file.newPath}。` : `Copied: ${file.oldPath} → ${file.newPath}.`;
  return zh ? '文件发生变化，但没有文本行变化；内容预览可检查文件，属性变化不产生文本差异。' : 'The file changed without changed text lines. Preview its content; attribute changes have no text diff.';
}

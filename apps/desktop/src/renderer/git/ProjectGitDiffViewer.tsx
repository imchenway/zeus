import { GitPaneSeparator } from './GitPaneSeparator.js';
import { ZeusSelect } from '../ZeusSelect.js';
import { FilePreview, FilePreviewDataContext, PreviewIconButton, fileDiffEmptyMessage } from '../code/FilePreview.js';
import type { FilePreviewRequest, FilePreviewItem } from '@zeus/shared';
import { lazy, Suspense, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { fullFileDiff, refreshedFileDiff } from '../code/fullFileDiff.js';
import { FileTypeIcon } from '../code/FileTypeIcon.js';
import type { FileStatus } from '../code/fileStatus.js';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import type { DashboardClient, GitDiffHunk, GitDiffSummary, GitFileDiff } from '../apiClient.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { ResourceLoading } from '../ui/ResourceLoading.js';
import type { PreparedFilePreview } from '../code/preparedFilePreview.js';
/** 与会话和交付共用按可视区域渲染的差异视图。 */
const CodeDiffView = lazy(() => import('../code/CodeDiffView.js').then((module) => ({ default: module.CodeDiffView })));

import '../styles.css';
import '../ui/primitives.css';
import '../agentdesk-theme.css';
import { Button } from '../ui/Button.js';
import { SystemWindowTitleBar } from '../ui/SystemWindowPortal.js';

interface SideBySideDiffProps {
  /** 已知工作区状态优先于补丁类型，避免未跟踪文件被显示为已暂存新增。 */
  fileStatus?: FileStatus;
  /** 准确的仓库与比较范围。 */
  previewRequest?: FilePreviewRequest;
  /** 外部快照刷新时释放旧内容。 */
  revision?: string | number;
  /** 文件树已准备好同一业务范围的授权全文。 */
  preparedPreview?: PreparedFilePreview;
  /** 固定文件的正文已开始读取，文本差异等待同范围补丁。 */
  pendingDiff?: boolean;
  /** 等待授权全文时可以先显示已经取得的文本补丁。 */
  showPatchEarly?: boolean;
  /** 保存当前版本后刷新所属文件清单。 */
  onSaved?: () => void | Promise<void>;
  diff: GitDiffSummary | null;
  zh: boolean;
  title?: string;
  fill?: boolean;
  hunkActionsDisabled?: boolean;
  onHunkAction?: (file: GitFileDiff, hunk: GitDiffHunk, index: number) => void;
  hunkActionLabel?: string;
  /** 源码临时对比的关闭操作与文件操作保持在同一行。 */
  onClose?: () => void;
}

/** 项目、任务和推送快照共用系统差异窗口，只展示明确来源的内容。 */
export function ProjectGitDiffWindow(props: {
  /** 已有只读接口负责解析仓库和任务工作区。 */
  client: Pick<DashboardClient, 'loadProjectGitWorkbench' | 'loadProjectGitCommit' | 'loadProjectGitComparisonDiff' | 'loadTaskWorkspaceFileDiff' | 'loadTaskGitWorkspaceSnapshot'>;
  /** 快照只展示已选范围；任务与项目来源继续按业务身份读取。 */
  source: Extract<FilePreviewRequest, { kind: 'project-git' | 'task-git' }> | { kind: 'snapshot'; path: string; diff: GitDiffSummary };
  language: 'zh-CN' | 'en-US';
  /** 独立窗口沿用应用外观，系统模式由主题样式实时跟随。 */
  appearance: 'light' | 'dark' | 'system';
}) {
  /** 项目 Git 工作区发起的差异窗口与 Git 菜单共用英文界面。 */
  const zh = props.source.kind !== 'project-git' && props.language === 'zh-CN';
  /** 初始设置用于首帧，后续变化沿用既有窗口通知机制。 */
  const [appearance, setAppearance] = useState(props.appearance);
  useEffect(() => window.zeus?.onProjectGitDiffAppearance?.(setAppearance), []);
  /** 将主题同步给正文之外的菜单和错误弹层。 */
  useEffect(() => {
    /** 文档主题使门户内容与独立窗口保持一致。 */
    const root = document.documentElement;
    root.dataset.zeusTheme = appearance;
    return () => {
      if (root.dataset.zeusTheme === appearance) delete root.dataset.zeusTheme;
    };
  }, [appearance]);
  const [diff, setDiff] = useState<GitDiffSummary | null>(null);
  /** 独立窗口按自己的读取结果识别未跟踪文件，不沿用打开前的旧状态。 */
  const [fileStatuses, setFileStatuses] = useState<Record<string, FileStatus>>({});
  const [title, setTitle] = useState(props.source.path || (zh ? 'Git 差异' : 'Git diff'));
  const [selectedPath, setSelectedPath] = useState(props.source.path);
  const [error, setError] = useState<unknown>(null);
  /** 独立窗口保存后重新读取真实仓库范围与文件状态。 */
  const [savedRevision, setSavedRevision] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setDiff(null);
    setFileStatuses({});
    /** 捕获本轮来源；窗口永远按打开时的任务、文件及比较范围读取。 */
    const source = props.source;
    if (source.kind === 'task-git') {
      setTitle(source.scope === 'working' ? (zh ? '本机未提交' : 'Local uncommitted') : zh ? '已提交成果' : 'Committed result');
    }
    const request =
      source.kind === 'snapshot'
        ? Promise.resolve(source.diff)
        : source.kind === 'task-git'
          ? props.client.loadTaskWorkspaceFileDiff(source.taskId, source.workspaceId, source.path, source.scope).then((result) => result.diff)
          : source.commitHash
            ? props.client.loadProjectGitCommit(source.projectId, source.repositoryId, source.commitHash).then((detail) => {
                if (!cancelled) setTitle(detail.commit.subject);
                return detail.diff;
              })
            : source.comparisonRef
              ? props.client.loadProjectGitComparisonDiff(source.projectId, source.repositoryId, source.comparisonRef, source.comparisonMode ?? 'current', source.path).then((summary) => {
                  if (!cancelled) setTitle(`${source.comparisonRef} · ${zh ? '分支差异' : 'Branch diff'}`);
                  return summary;
                })
              : (() => {
                  // 文件补丁与仓库状态独立回填，其他仓库扫描不延迟当前差异。
                  void props.client
                    .loadProjectGitWorkbench(source.projectId, false, true)
                    .then((workbench) => {
                      if (cancelled) return;
                      const repository = workbench.repositories.find((candidate) => candidate.id === source.repositoryId);
                      if (!repository) return;
                      setTitle(repository.name);
                      setFileStatuses(Object.fromEntries(repository.snapshot.fileStatuses.filter((file) => file.category === 'untracked' || file.category === 'conflict').map((file) => [file.path, file.category])));
                    })
                    .catch((cause: unknown) => {
                      if (!cancelled) console.warn('Git file status refresh failed', cause);
                    });
                  return props.client.loadProjectGitComparisonDiff(source.projectId, source.repositoryId, 'HEAD', source.stage === 'staged' || source.stage === 'unstaged' ? source.stage : 'working-tree', source.path);
                })();
    void request
      .then((next) => {
        if (cancelled) return;
        setDiff(next);
        // 明确选择的非文本或未跟踪文件即使没有补丁，也必须保留其身份。
        setSelectedPath((current) => props.source.path || (next.fileDiffs.some((file) => file.newPath === current || file.oldPath === current) ? current : next.fileDiffs[0]?.newPath || next.fileDiffs[0]?.oldPath || ''));
        /** 状态色可随后补齐，优先完成独立窗口请求的单文件差异。 */
        if (source.kind === 'task-git' && source.scope === 'working') {
          void props.client
            .loadTaskGitWorkspaceSnapshot(source.taskId, source.workspaceId)
            .then(({ workspace }) => {
              const review = workspace.review;
              if (!cancelled && review) setFileStatuses(Object.fromEntries([...review.stagedFiles, ...review.unstagedFiles, ...review.untrackedFiles].map((file) => [file.path, file.category])));
            })
            .catch((cause: unknown) => {
              if (!cancelled) console.warn('Git file status refresh failed', cause);
            });
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason);
      });
    return () => {
      cancelled = true;
    };
  }, [props.client, props.source, zh, savedRevision]);

  /** 系统任务切换和可见标题显示同一个差异范围。 */
  const windowTitle = selectedPath && selectedPath !== title ? `${title} · ${selectedPath}` : title;
  useEffect(() => {
    document.title = windowTitle;
  }, [windowTitle]);

  const selectedDiff = useMemo(() => (diff && selectedPath ? selectFileDiff(diff, selectedPath) : diff), [diff, selectedPath]);
  /** 固定路径的授权正文和 Git 补丁从同一首帧独立开始，保存回执已带新正文。 */
  const previewRequest = props.source.kind !== 'snapshot' && selectedPath ? { ...props.source, path: selectedPath } : undefined;
  const viewer =
    selectedDiff || previewRequest ? (
      <SideBySideDiff
        fileStatus={fileStatuses[selectedPath]}
        previewRequest={previewRequest}
        diff={selectedDiff}
        revision={selectedPath}
        pendingDiff={!diff && !error}
        showPatchEarly
        zh={zh}
        title={selectedPath || title}
        onSaved={() => setSavedRevision((value) => value + 1)}
        fill
      />
    ) : null;

  return (
    <main className={`macos-ai-app zeus-shell theme-${appearance} project-git-diff-window`} aria-label={zh ? 'Git 差异窗口' : 'Git diff window'}>
      <SystemWindowTitleBar title={windowTitle} />
      {error != null ? (
        <div className="project-git-diff-window-error">
          <VisibleApplicationError error={error} language={zh ? 'zh-CN' : 'en'} action={{ label: zh ? '重试' : 'Retry', onClick: () => setSavedRevision((value) => value + 1) }} />
        </div>
      ) : null}
      <div className={diff && diff.fileDiffs.length > 1 ? 'project-git-diff-window-layout' : undefined} style={!diff || diff.fileDiffs.length <= 1 ? { display: 'contents' } : undefined}>
        {diff && diff.fileDiffs.length > 1 ? (
          <>
            <aside className="project-git-diff-window-files" aria-label={zh ? '变更文件' : 'Changed files'}>
              <header>
                <strong>{title}</strong>
                <small>
                  {diff.fileDiffs.length} {zh ? '个文件' : 'files'}
                </small>
              </header>
              <div>
                {props.source.path && !diff.fileDiffs.some((file) => file.newPath === props.source.path || file.oldPath === props.source.path) ? (
                  <Button unstyled type="button" data-file-path={props.source.path} className={props.source.path === selectedPath ? 'is-current' : ''} onClick={() => setSelectedPath(props.source.path)}>
                    <FileTypeIcon path={props.source.path} />
                    <span data-file-status={fileStatuses[props.source.path]}>{props.source.path}</span>
                  </Button>
                ) : null}
                {diff.fileDiffs.map((file) => {
                  const path = file.newPath || file.oldPath;
                  return (
                    <Button unstyled key={`${file.oldPath}:${file.newPath}`} type="button" data-file-path={path} className={path === selectedPath ? 'is-current' : ''} onClick={() => setSelectedPath(path)}>
                      <FileTypeIcon path={path} kind={file.isSubmodule ? 'submodule' : undefined} />
                      <span data-icon-tooltip={path} data-file-status={fileStatuses[path] ?? file.changeType}>
                        {path}
                      </span>
                      <em>+{file.addedLines}</em>
                      <i>-{file.deletedLines}</i>
                    </Button>
                  );
                })}
              </div>
            </aside>
            <GitPaneSeparator name="diff-files" label={zh ? '调整文件列表宽度' : 'Resize file list'} initial={24} min={15} max={50} />
          </>
        ) : null}
        {viewer ??
          (!error ? (
            <p className="project-git-diff-loading" role="status">
              {zh ? '正在读取差异…' : 'Loading diff…'}
            </p>
          ) : null)}
      </div>
    </main>
  );
}

/** 标题、模式切换与布局操作共用一行，空文本差异仍能切换到内容预览。 */
function TextSideBySideDiff(props: SideBySideDiffProps & { /** 共享文件操作由预览容器提供。 */ toolbar?: ReactNode; /** 已授权的前后两版完整正文。 */ items?: FilePreviewItem[] | null }) {
  /** 左右布局由共享工具栏控制。 */
  const preview = useContext(FilePreviewDataContext);
  const unified = preview?.unified ?? false;
  const original = props.diff?.fileDiffs[0] ?? null;
  /** 子模块以本次读取的版本和脏状态为准；普通文件继续校验原始补丁。 */
  const file = useMemo(() => (original ? refreshedFileDiff(original, preview?.items ?? null, preview?.reverted || preview?.items?.some((item) => Boolean(item.submodule))) : null), [original, preview?.items, preview?.reverted]);
  /** 片段操作仍使用原始补丁，连续正文不改变暂存范围。 */
  const [hunkIndex, setHunkIndex] = useState(0);
  /** 选择片段时只滚动到原始行，不创建第二个差异编辑器。 */
  const [revealLine, setRevealLine] = useState<{ line: number; side: 'left' | 'right' }>();
  /** 内容与补丁不一致时拒绝拼接，提示刷新而不是展示错位行。 */
  const continuous = useMemo(() => {
    if (!file || !props.items) return null;
    try {
      return { file: continuousDiffFile(file, props.items), error: '' };
    } catch (error) {
      return { file: null, error: error instanceof Error ? error.message : '文件读取失败。' };
    }
  }, [file, props.items]);
  if (!file) return <p className="project-git-empty-copy">{props.zh ? '选择一个文件查看差异。' : 'Select a file to inspect its diff.'}</p>;
  const oldPath = file.changeType === 'added' ? (props.zh ? '变更前（空文件）' : 'Before (empty file)') : file.oldPath;
  const newPath = file.changeType === 'deleted' ? (props.zh ? '变更后（空文件）' : 'After (empty file)') : file.newPath;
  /** 刷新后片段数减少时仍保持有效索引。 */
  const selectedIndex = Math.min(hunkIndex, Math.max(0, file.hunks.length - 1));
  /** 操作目标始终来自原始片段，不能使用补齐后的全文补丁。 */
  const selectedHunk = file.hunks[selectedIndex];
  /** 没有完整预览来源的快照只展示已有片段，并明确说明范围。 */
  const visibleFile = continuous?.file ?? file;
  /** 正文读取失败或发生变化时禁止对旧片段执行操作。 */
  const actionsDisabled = props.hunkActionsDisabled || preview?.editing?.dirty || preview?.editing?.saving || Boolean(props.previewRequest && !continuous?.file);
  return (
    <section className={`project-git-diff-preview${props.fill ? ' is-fill' : ''}`} aria-label={props.zh ? '文件差异' : 'File diff'}>
      <header>
        <FileTypeIcon path={file.newPath || file.oldPath} kind={original?.isSubmodule || props.items?.some((item) => Boolean(item.submodule)) ? 'submodule' : undefined} />
        <strong tabIndex={0} data-file-path={file.newPath || file.oldPath} data-icon-tooltip={props.title ?? (file.newPath || file.oldPath)} data-file-status={props.fileStatus ?? file.changeType}>
          {props.title ?? (file.newPath || file.oldPath)}
        </strong>
        {props.toolbar ? (
          <nav className="file-preview-toolbar" aria-label={props.zh ? '文件操作' : 'File actions'}>
            {props.toolbar}
          </nav>
        ) : null}
        <span>+{file.addedLines}</span>
        <em>-{file.deletedLines}</em>
      </header>
      <div className="project-git-diff-side-by-side">
        {!unified ? (
          <div className="project-git-diff-side-head">
            <span tabIndex={0} data-file-path={oldPath} data-icon-tooltip={oldPath}>
              {props.items?.some((item) => item.submodule) ? props.items[0]?.label : oldPath}
            </span>
            <span tabIndex={0} data-file-path={newPath} data-icon-tooltip={newPath}>
              {props.items?.some((item) => item.submodule) ? props.items[1]?.label : newPath}
            </span>
          </div>
        ) : null}
        {props.items?.some((item) => item.blameError) ? (
          <p role="status">
            {props.zh ? '提交归属读取失败：' : 'Could not read line history: '}
            {props.items.find((item) => item.blameError)?.blameError}
          </p>
        ) : null}
        {continuous?.error ? (
          <p role="alert">{props.zh ? continuous.error : 'The complete file could not be matched to this diff. Refresh the file and try again.'}</p>
        ) : (
          <>
            {!props.previewRequest ? <p role="status">{props.zh ? '此快照仅包含差异片段。' : 'This snapshot contains changed sections only.'}</p> : null}
            {selectedHunk && props.onHunkAction && !props.items?.some((item) => item.submodule) ? (
              <div className="project-git-diff-hunk-commands">
                <ZeusSelect
                  ariaLabel={props.zh ? '选择改动片段' : 'Select changed section'}
                  value={String(selectedIndex)}
                  size="compact"
                  className="project-git-diff-hunk-select"
                  options={file.hunks.map((hunk, index) => ({ value: String(index), label: props.zh ? `改动 ${index + 1} · 行 ${hunk.newStart || hunk.oldStart}` : `Change ${index + 1} · line ${hunk.newStart || hunk.oldStart}` }))}
                  onChange={(value) => {
                    /** 只接受当前展示的原始片段索引，定位第一条实际改动。 */
                    const index = Number(value);
                    if (!Number.isInteger(index) || !file.hunks[index]) return;
                    setHunkIndex(index);
                    /** 删除片段使用旧文件行号，其余片段使用新文件行号。 */
                    const changed = file.hunks[index]?.lines.find((line) => line.type === 'addition' || line.type === 'deletion');
                    if (changed) setRevealLine(changed.newLineNumber !== null ? { line: changed.newLineNumber, side: 'right' } : { line: changed.oldLineNumber!, side: 'left' });
                  }}
                />
                {props.onHunkAction ? (
                  <Button unstyled type="button" disabled={actionsDisabled} onClick={() => props.onHunkAction?.(file, selectedHunk, selectedIndex)}>
                    {props.hunkActionLabel}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {visibleFile.hunks.length === 0 ? <p className="project-git-empty-copy">{fileDiffEmptyMessage(file, props.zh)}</p> : null}
            <Suspense fallback={<ResourceLoading label={props.zh ? '正在读取差异…' : 'Loading diff…'} />}>
              <CodeDiffView
                file={file}
                completeFile={continuous?.file ?? null}
                unified={unified}
                revertDisabled={props.hunkActionsDisabled || Boolean(props.previewRequest && !continuous?.file)}
                resizable
                omitHunkHeaders={Boolean(continuous?.file)}
                blameLocale={props.zh ? 'zh-CN' : 'en-US'}
                revealLine={revealLine}
                label={props.zh ? '文件差异' : 'File diff'}
              />
            </Suspense>
          </>
        )}
      </div>
    </section>
  );
}

/** 用授权全文补齐未修改行；逐行校验旧补丁，拒绝把不同版本拼在一起。 */
function continuousDiffFile(file: GitFileDiff, items: FilePreviewItem[]): GitFileDiff {
  /** 与会话和交付共用全文核对，保留原始文件统计及操作片段。 */
  const complete = fullFileDiff(file, items);
  if (!complete) throw new Error('完整文件暂不可用或内容已经变化，请刷新 Git 差异。');
  return { ...file, hunks: complete.hunks };
}

/** 独立差异窗口只把选中文件交给代码视图。 */
function selectFileDiff(diff: GitDiffSummary, path: string): GitDiffSummary {
  return { ...diff, fileDiffs: diff.fileDiffs.filter((file) => file.newPath === path || file.oldPath === path) };
}

/** 仓库各入口共用媒体预览；新补丁重读正文，文本保留原来的区块操作。 */
export function SideBySideDiff(props: SideBySideDiffProps) {
  return props.previewRequest ? (
    <FilePreview
      request={props.previewRequest}
      revision={props.revision ?? props.diff?.diffText}
      preparedPreview={props.preparedPreview}
      waitForContent={!props.showPatchEarly}
      pendingDiff={props.pendingDiff}
      onSaved={props.onSaved}
      zh={props.zh}
      fileStatus={props.fileStatus ?? props.diff?.fileDiffs[0]?.changeType}
      actions={
        props.onClose ? (
          <PreviewIconButton tooltip={false} label={props.zh ? '关闭对比' : 'Close diff'} onClick={props.onClose}>
            <X size={16} aria-hidden="true" />
          </PreviewIconButton>
        ) : null
      }
    >
      {props.diff?.fileDiffs.length ? (toolbar, items) => <TextSideBySideDiff {...props} toolbar={toolbar} items={items} /> : null}
    </FilePreview>
  ) : (
    <TextSideBySideDiff {...props} />
  );
}

import { usePresenceOpen } from '../ui/MotionPresence.js';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { buildTaskCommitMessageSuggestion } from '@zeus/shared';
import { type DashboardClient, type TaskRecord } from '../apiClient.js';
import type { BatchTaskWorkspaceResponse, TaskGitDiffSummary, TaskGitFileStatus, TaskWorkspaceIndexCollection, TaskWorkspaceIndexSnapshot, TaskWorkspaceSnapshot } from '../session/sessionTypes.js';
import { Button } from '../ui/Button.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import { formatVisibleApplicationError, VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { TaskWorkspaceBranchList } from './TaskWorkspaceBranchList.js';
import { TaskGitDiffTable } from './TaskGitDiffTable.js';
import { FileTypeIcon } from '../code/FileTypeIcon.js';
import { fileStatusLabel } from '../code/fileStatus.js';

type ReviewMode = 'commit' | 'commit-only' | 'push-only' | 'delivery';
type ReviewStatus = 'loading' | 'ready' | 'submitting' | 'error';
const closedWorkspaceStates = new Set(['reclaimed', 'merged', 'discarded']);

interface TaskGitReviewModalProps {
  open: boolean;
  language: 'zh-CN' | 'en-US';
  task: TaskRecord | null;
  projectName?: string;
  client: Pick<
    DashboardClient,
    | 'loadTaskGitWorkspaceIndex'
    | 'loadTaskGitWorkspaceSnapshot'
    | 'loadTaskWorkspaceFileDiff'
    | 'commitTaskWorkspace'
    | 'commitAllTaskWorkspaces'
    | 'pushTaskWorkspace'
    | 'pushAllTaskWorkspaces'
    | 'reclaimTaskWorkspace'
    | 'discardTaskWorkspace'
  > | null;
  mode: ReviewMode;
  preferredWorkspaceId?: string | null;
  onClose: () => void;
}

type TaskGitReviewModalContentProps = Omit<TaskGitReviewModalProps, 'task'> & { task: TaskRecord };

export function TaskGitReviewModal(props: TaskGitReviewModalProps) {
  if (!props.open || !props.task) return null;
  const contextKey = `${props.task.id}:${props.mode}:${props.preferredWorkspaceId ?? ''}`;
  // 提交、推送和指定工作区分别拥有独立瞬态状态，关闭或切换入口时不得复用旧任务的选择与异步请求。
  return <TaskGitReviewModalContent key={contextKey} {...props} task={props.task} />;
}

function TaskGitReviewModalContent(props: TaskGitReviewModalContentProps) {
  /** 退出立即取消旧读取，快速重开时重新加载当前任务。 */
  const interactionOpen = usePresenceOpen() && props.open;
  const zh = props.language === 'zh-CN';
  const [workspaceIndex, setWorkspaceIndex] = useState<TaskWorkspaceIndexCollection | null>(null);
  const [workspaceDetails, setWorkspaceDetails] = useState<Record<string, TaskWorkspaceSnapshot>>({});
  const [detailStates, setDetailStates] = useState<Record<string, 'loading' | 'error'>>({});
  const [activeWorkspaceId, setActiveWorkspaceId] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [selectedFile, setSelectedFile] = useState('');
  /** 同仓库保存刷新只移除失效选择，不能重新勾选用户排除的文件。 */
  const selectionWorkspace = useRef('');
  const [fileDiff, setFileDiff] = useState<TaskGitDiffSummary | null>(null);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<ReviewStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [discardConfirmation, setDiscardConfirmation] = useState('');
  const [batchResult, setBatchResult] = useState<BatchTaskWorkspaceResponse | null>(null);

  const activeWorkspaceIndex = workspaceIndex?.items.find((workspace) => workspace.id === activeWorkspaceId) ?? null;
  const activeWorkspace = activeWorkspaceIndex?.unavailable ? null : (workspaceDetails[activeWorkspaceId] ?? null);
  const files = useMemo(() => collectReviewFiles(activeWorkspace), [activeWorkspace]);
  /** 按整个任务执行的提交或推送须能核对全部仓库。 */
  const batchUnavailable = !workspaceIndex?.items.length || Boolean(workspaceIndex.unavailableRepositories?.length);

  useEffect(() => {
    if (!interactionOpen || !props.task || !props.client) return;
    let cancelled = false;
    setStatus('loading');
    setWorkspaceIndex(null);
    setWorkspaceDetails({});
    setDetailStates({});
    setActiveWorkspaceId('');
    setSelectedPaths([]);
    setSelectedFile('');
    selectionWorkspace.current = '';
    setFileDiff(null);
    setBatchResult(null);
    setError(null);
    setMessage(
      buildTaskCommitMessageSuggestion({
        taskType: props.task.taskType,
        taskCode: props.task.taskCode ?? props.task.id,
        taskTitle: props.task.title,
      }),
    );
    void props.client
      .loadTaskGitWorkspaceIndex(props.task.id)
      .then((next) => {
        if (cancelled) return;
        setWorkspaceIndex(next);
        const preferredWorkspace = next.items.find((workspace) => workspace.id === props.preferredWorkspaceId);
        if (props.mode === 'delivery' && preferredWorkspace && closedWorkspaceStates.has(preferredWorkspace.state)) {
          props.onClose();
          return;
        }
        if (props.mode === 'delivery' && next.items.every((workspace) => closedWorkspaceStates.has(workspace.state))) {
          props.onClose();
          return;
        }
        /** 保留失效行，默认审阅焦点落到仍可读取的仓库。 */
        const available = next.items.filter((workspace) => !workspace.unavailable);
        const preferred = available.find((workspace) => workspace.id === props.preferredWorkspaceId && (props.mode === 'commit' || !closedWorkspaceStates.has(workspace.state)));
        const first = preferred ?? available.find((workspace) => !closedWorkspaceStates.has(workspace.state)) ?? available[0];
        setActiveWorkspaceId(first?.id ?? '');
        setStatus('ready');
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setStatus('error');
        setError(errorMessage(reason, zh));
      });
    return () => {
      cancelled = true;
    };
  }, [interactionOpen, props.task?.id, props.client, props.mode, props.preferredWorkspaceId]);

  useEffect(() => {
    if (!interactionOpen || !props.task || !props.client || !activeWorkspaceId || activeWorkspaceIndex?.unavailable || activeWorkspace) return;
    let cancelled = false;
    setDetailStates((current) => ({ ...current, [activeWorkspaceId]: 'loading' }));
    void props.client
      .loadTaskGitWorkspaceSnapshot(props.task.id, activeWorkspaceId)
      .then(({ workspace }) => {
        if (cancelled) return;
        setWorkspaceDetails((current) => ({ ...current, [workspace.id]: workspace }));
        setDetailStates((current) => {
          const next = { ...current };
          delete next[workspace.id];
          return next;
        });
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setDetailStates((current) => ({ ...current, [activeWorkspaceId]: 'error' }));
        setError(errorMessage(reason, zh));
      });
    return () => {
      cancelled = true;
    };
  }, [interactionOpen, props.task?.id, props.client, activeWorkspaceId, activeWorkspaceIndex?.unavailable, activeWorkspace]);

  useEffect(() => {
    if (!activeWorkspace) return;
    const nextFiles = collectReviewFiles(activeWorkspace);
    /** 进入另一仓库使用默认范围，同仓库重读保留勾选与阅读位置。 */
    const sameWorkspace = selectionWorkspace.current === activeWorkspaceId;
    selectionWorkspace.current = activeWorkspaceId;
    setSelectedPaths((current) => (sameWorkspace ? current.filter((path) => nextFiles.some((file) => file.path === path)) : nextFiles.map((file) => file.path)));
    setSelectedFile((current) => (sameWorkspace && nextFiles.some((file) => file.path === current) ? current : (nextFiles[0]?.path ?? '')));
    setFileDiff(null);
    setDiscardOpen(false);
    setDiscardConfirmation('');
  }, [activeWorkspaceId, activeWorkspace]);

  useEffect(() => {
    if (!interactionOpen || !props.task || !props.client || !activeWorkspace || !selectedFile || !activeWorkspace.review) {
      setFileDiff(null);
      return;
    }
    let cancelled = false;
    void props.client
      .loadTaskWorkspaceFileDiff(props.task.id, activeWorkspace.id, selectedFile)
      .then((result) => {
        if (!cancelled) setFileDiff(result.diff);
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(errorMessage(reason, zh));
      });
    return () => {
      cancelled = true;
    };
  }, [interactionOpen, props.task?.id, props.client, activeWorkspace, selectedFile]);

  async function reload(preferredWorkspaceId?: string, invalidatedWorkspaceId = preferredWorkspaceId): Promise<void> {
    if (!props.task || !props.client) throw new Error('Task Git client is unavailable.');
    const next = await props.client.loadTaskGitWorkspaceIndex(props.task.id);
    setWorkspaceIndex(next);
    /** 清除已断开仓库的缓存；恢复连接后按新索引重新取详情。 */
    const available = next.items.filter((workspace) => !workspace.unavailable);
    const availableIds = new Set(available.map((workspace) => workspace.id));
    setWorkspaceDetails((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== invalidatedWorkspaceId && availableIds.has(id))));
    const preferred = available.find((workspace) => workspace.id === preferredWorkspaceId && !closedWorkspaceStates.has(workspace.state));
    const firstPending = preferred ?? available.find((workspace) => !closedWorkspaceStates.has(workspace.state));
    setActiveWorkspaceId(firstPending?.id ?? available[0]?.id ?? '');
  }

  async function commit(): Promise<void> {
    if (!interactionOpen || !props.task || !props.client || !activeWorkspace) return;
    setStatus('submitting');
    setError(null);
    try {
      await props.client.commitTaskWorkspace(props.task.id, activeWorkspace.id, {
        message,
        selectedPaths,
      });
      await reload(activeWorkspace.id);
      setStatus('ready');
    } catch (reason) {
      setStatus('error');
      setError(errorMessage(reason, zh));
      await reload(activeWorkspace.id).catch(() => undefined);
    }
  }

  async function push(): Promise<void> {
    if (!interactionOpen || !props.task || !props.client || !activeWorkspace || props.mode !== 'push-only') return;
    setStatus('submitting');
    setError(null);
    try {
      await props.client.pushTaskWorkspace(props.task.id, activeWorkspace.id);
      await reload(activeWorkspace.id);
      setStatus('ready');
    } catch (reason) {
      setStatus('error');
      setError(errorMessage(reason, zh));
      await reload(activeWorkspace.id).catch(() => undefined);
    }
  }

  async function reclaimWithoutCommit(): Promise<void> {
    if (!interactionOpen || !props.task || !props.client || !activeWorkspace || props.mode === 'commit' || props.mode === 'commit-only' || props.mode === 'push-only') return;
    if (activeWorkspace.activeConversationCount > 0 && !confirmActiveSessionRisk('reclaim', activeWorkspace.activeConversationCount, zh)) return;
    setStatus('submitting');
    setError(null);
    try {
      await props.client.reclaimTaskWorkspace(props.task.id, activeWorkspace.id);
      await reload(undefined, activeWorkspace.id);
      if (props.mode === 'delivery') {
        props.onClose();
        return;
      }
      setStatus('ready');
    } catch (reason) {
      setStatus('error');
      setError(errorMessage(reason, zh));
    }
  }

  async function discard(): Promise<void> {
    if (!interactionOpen || !props.task || !props.client || !activeWorkspace || props.mode === 'commit' || props.mode === 'commit-only' || props.mode === 'push-only') return;
    if (activeWorkspace.activeConversationCount > 0 && !confirmActiveSessionRisk('discard', activeWorkspace.activeConversationCount, zh)) return;
    setStatus('submitting');
    setError(null);
    try {
      await props.client.discardTaskWorkspace(props.task.id, activeWorkspace.id, discardConfirmation);
      await reload(undefined, activeWorkspace.id);
      if (props.mode === 'delivery') {
        props.onClose();
        return;
      }
      setStatus('ready');
    } catch (reason) {
      setStatus('error');
      setError(errorMessage(reason, zh));
    }
  }

  async function commitAll(): Promise<void> {
    if (!props.client) return;
    setStatus('submitting');
    setError(null);
    setBatchResult(null);
    try {
      const result = await props.client.commitAllTaskWorkspaces(props.task.id, { message });
      setBatchResult(result);
      setWorkspaceDetails({});
      await reload(activeWorkspaceId);
      setStatus('ready');
    } catch (reason) {
      setStatus('error');
      setError(errorMessage(reason, zh));
    }
  }

  async function pushAll(): Promise<void> {
    if (!props.client) return;
    setStatus('submitting');
    setError(null);
    setBatchResult(null);
    try {
      const result = await props.client.pushAllTaskWorkspaces(props.task.id);
      setBatchResult(result);
      setWorkspaceDetails({});
      await reload(activeWorkspaceId);
      setStatus('ready');
    } catch (reason) {
      setStatus('error');
      setError(errorMessage(reason, zh));
    }
  }

  const busy = status === 'submitting';
  const activeReview = activeWorkspace?.review;
  const canReclaimUnchanged = props.mode !== 'commit' && props.mode !== 'commit-only' && props.mode !== 'push-only' && activeReview?.clean === true && activeReview.headSha === activeWorkspace?.sourceHeadSha;

  return (
    <ModalPortal rootClassName="task-git-review-portal-root" backdropClassName="task-git-review-backdrop" dismissDisabled={busy} onDismiss={props.onClose} role="dialog" aria-labelledby="task-git-review-title">
      <section className="task-git-review-modal" data-modal-surface="dialog">
        <header className="task-git-review-header">
          <span>
            <strong id="task-git-review-title">
              {props.mode === 'commit'
                ? zh
                  ? '提交变更'
                  : 'Commit Changes'
                : props.mode === 'commit-only'
                  ? zh
                    ? '提交代码'
                    : 'Commit Code'
                  : props.mode === 'push-only'
                    ? zh
                      ? '推送代码'
                      : 'Push Code'
                    : zh
                      ? '准备代码交付'
                      : 'Prepare Code Delivery'}
            </strong>
            <small>
              {props.projectName ? `${props.projectName} · ` : ''}
              {props.task.taskCode ?? props.task.id} · {props.task.title}
            </small>
          </span>
          <Button unstyled type="button" aria-label={zh ? '关闭' : 'Close'} onClick={props.onClose} disabled={busy}>
            ×
          </Button>
        </header>

        <div className="task-git-review-layout">
          <TaskWorkspaceBranchList
            workspaces={workspaceIndex?.items ?? []}
            unavailableRepositories={workspaceIndex?.unavailableRepositories?.filter((repository) => !repository.workspaceId)}
            selectedWorkspaceId={activeWorkspaceId}
            zh={zh}
            disabled={busy}
            stateLabel={(workspace, languageIsChinese) => workspaceStateLabel(workspace, workspaceDetails[workspace.id], detailStates[workspace.id], languageIsChinese)}
            onSelect={(workspaceId) => {
              setActiveWorkspaceId(workspaceId);
              setError(null);
            }}
          />

          <main className="task-git-review-main">
            <section className="task-git-review-changes" aria-label={zh ? '变更文件' : 'Changed files'}>
              <span className="task-git-review-pane-title">
                <strong>{props.mode === 'push-only' ? (zh ? '本机未提交变更' : 'Local uncommitted changes') : zh ? '变更' : 'Changes'}</strong>
                <small>{files.length}</small>
              </span>
              {error && detailStates[activeWorkspaceId] !== 'error' ? (
                <p className="task-git-review-error" role="alert">
                  <VisibleApplicationError error={error} language={zh ? 'zh-CN' : 'en'} />
                </p>
              ) : null}
              {status === 'loading' || detailStates[activeWorkspaceId] === 'loading' ? <p>{zh ? '正在读取当前仓库 Git 状态…' : 'Loading Git status for this repository…'}</p> : null}
              {detailStates[activeWorkspaceId] === 'error' ? (
                <p className="task-git-review-error" role="alert">
                  <VisibleApplicationError error={error} language={zh ? 'zh-CN' : 'en'} />
                </p>
              ) : null}
              {activeReview?.conflictFiles.length ? (
                <p className="task-git-review-error">{zh ? `存在 ${activeReview.conflictFiles.length} 个冲突文件，请先进入冲突处理。` : `${activeReview.conflictFiles.length} conflicted files require resolution.`}</p>
              ) : null}
              <ol className="task-git-review-file-tree">
                {[false, true].map((untracked) => {
                  /** 分组仅改变展示顺序，选择和提交继续使用原文件路径。 */
                  const groupedFiles = files.filter((file) => (file.category === 'untracked') === untracked);
                  /** 复用现有审阅文件行，保留选中与提交范围。 */
                  const rows = groupedFiles.map((file) => (
                    <li key={file.path} className={selectedFile === file.path ? 'is-active' : ''}>
                      <label>
                        {props.mode !== 'push-only' ? (
                          <input
                            type="checkbox"
                            checked={selectedPaths.includes(file.path)}
                            onChange={(event) => setSelectedPaths((current) => (event.target.checked ? Array.from(new Set([...current, file.path])) : current.filter((path) => path !== file.path)))}
                            disabled={busy}
                          />
                        ) : null}
                        <Button
                          unstyled
                          type="button"
                          data-file-root={activeWorkspace?.worktreePath ?? activeWorkspace?.repositoryPath}
                          data-file-path={file.path}
                          data-icon-tooltip={file.path}
                          aria-label={`${file.path} · ${fileStatusLabel(file.category, zh)}`}
                          onClick={() => setSelectedFile(file.path)}
                        >
                          <FileTypeIcon path={file.path} />
                          <span data-file-status={file.category}>{file.path}</span>
                        </Button>
                      </label>
                    </li>
                  ));
                  if (!groupedFiles.length) return null;
                  return untracked ? (
                    <li key="untracked">
                      <details open>
                        <summary>
                          {zh ? '未跟踪文件' : 'Unversioned Files'} <small>{groupedFiles.length}</small>
                        </summary>
                        <ol className="task-git-review-file-tree">{rows}</ol>
                      </details>
                    </li>
                  ) : (
                    <Fragment key="tracked">{rows}</Fragment>
                  );
                })}
              </ol>
              {files.length === 0 ? <p className="task-git-review-empty">{zh ? '工作区没有未提交变更。' : 'The workspace has no uncommitted changes.'}</p> : null}
            </section>

            <section className="task-git-review-diff" aria-label={zh ? '差异对比' : 'Diff'}>
              <span className="task-git-review-pane-title">
                <strong data-file-status={files.find((file) => file.path === selectedFile)?.category}>{selectedFile || (zh ? '选择文件查看差异' : 'Select a file to view its diff')}</strong>
                {fileDiff?.fileDiffs[0] ? (
                  <small>
                    +{fileDiff.fileDiffs[0].addedLines} −{fileDiff.fileDiffs[0].deletedLines}
                  </small>
                ) : null}
              </span>
              <TaskGitDiffTable
                fileStatus={files.find((file) => file.path === selectedFile)?.category}
                previewRequest={activeWorkspace && props.task && selectedFile ? { kind: 'task-git', taskId: props.task.id, workspaceId: activeWorkspace.id, path: selectedFile, scope: 'working' } : undefined}
                diff={fileDiff?.fileDiffs[0] ?? null}
                hasSelection={Boolean(selectedFile)}
                onSaved={() => reload(activeWorkspaceId)}
                zh={zh}
              />
            </section>
          </main>

          <aside className="task-git-review-options">
            <span>
              <strong>Git</strong>
              <small>{activeWorkspace?.branchName ?? activeWorkspaceIndex?.branchName ?? '—'}</small>
            </span>
            <dl>
              <div>
                <dt>{zh ? '来源分支' : 'Source'}</dt>
                <dd>{activeWorkspace?.sourceBranch ?? activeWorkspaceIndex?.sourceBranch ?? '—'}</dd>
              </div>
              <div>
                <dt>{zh ? '远端' : 'Remote'}</dt>
                <dd>{!activeWorkspaceIndex ? '—' : !activeWorkspaceIndex.remoteName ? (zh ? '未配置远端' : 'No remote configured') : `${activeWorkspaceIndex.remoteName}/${activeWorkspaceIndex.remoteBranch}`}</dd>
              </div>
              <div>
                <dt>{zh ? '领先 / 落后' : 'Ahead / behind'}</dt>
                <dd>{activeReview ? `${activeReview.ahead} / ${activeReview.behind}` : '—'}</dd>
              </div>
            </dl>
            {props.mode !== 'push-only' ? (
              <section>
                <strong>{zh ? '提交检查' : 'Commit checks'}</strong>
                <small>{zh ? '项目未配置额外提交前检查。' : 'No additional project commit checks are configured.'}</small>
              </section>
            ) : null}
            {props.mode === 'push-only' ? (
              <section className="task-git-review-push-scope">
                <strong>{zh ? '本次推送范围' : 'Push scope'}</strong>
                <small>
                  {zh ? '只推送当前分支已提交的代码。未提交的修改仍留在本机，不会包含在本次推送中。' : 'Only committed code on the current branch will be pushed. Uncommitted changes stay on this computer and are excluded from this push.'}
                </small>
              </section>
            ) : null}
            {activeWorkspace && activeWorkspace.activeConversationCount > 0 ? (
              <section className="task-git-review-active-sessions">
                <strong>{zh ? '仍有会话可能继续修改代码' : 'Conversations may still change the code'}</strong>
                <small>
                  {zh
                    ? `还有 ${activeWorkspace.activeConversationCount} 个会话可能修改此分支。本次只提交当前文件中的内容，后续修改需要再次提交。`
                    : `Another ${activeWorkspace.activeConversationCount} conversation(s) may modify this branch. This commit includes the files as they are now. Later changes need another commit.`}
                </small>
              </section>
            ) : null}
            {activeWorkspace?.remoteRefreshError ? (
              <section className="task-git-review-active-sessions" role="alert">
                <VisibleApplicationError error={activeWorkspace.remoteRefreshError} language={zh ? 'zh-CN' : 'en'} />
              </section>
            ) : null}
          </aside>
        </div>

        {props.mode !== 'push-only' ? (
          <label className="task-git-review-message">
            <span>{zh ? '提交说明' : 'Commit message'}</span>
            <textarea value={message} onChange={(event) => setMessage(event.target.value)} disabled={busy} />
          </label>
        ) : null}

        {discardOpen && activeWorkspace ? (
          <section className="task-git-review-discard">
            <strong>{zh ? '放弃本地任务分支' : 'Discard local task branch'}</strong>
            <small>{zh ? `输入 ${activeWorkspace.branchName} 确认。远端分支不会被删除。` : `Type ${activeWorkspace.branchName} to confirm. The remote branch is preserved.`}</small>
            <input value={discardConfirmation} onChange={(event) => setDiscardConfirmation(event.target.value)} disabled={busy} />
            <Button variant="danger" size="compact" onClick={() => discard()} disabled={discardConfirmation !== activeWorkspace.branchName || busy}>
              {zh ? '确认放弃' : 'Discard branch'}
            </Button>
          </section>
        ) : null}

        {batchResult ? (
          <section className="task-git-review-batch-result" aria-live="polite">
            <strong>
              {zh
                ? `批量结果：成功 ${batchResult.summary.succeeded}，跳过 ${batchResult.summary.skipped}，失败 ${batchResult.summary.failed}`
                : `Batch result: ${batchResult.summary.succeeded} succeeded, ${batchResult.summary.skipped} skipped, ${batchResult.summary.failed} failed`}
            </strong>
            <ol>
              {batchResult.items.map((item) => (
                <li key={item.workspaceId} data-status={item.status}>
                  <span>{item.repositoryName || item.repositoryRelativePath}</span>
                  <small>{item.message}</small>
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        <footer className="task-git-review-footer">
          <span>
            {props.mode !== 'commit' && props.mode !== 'commit-only' && props.mode !== 'push-only' && activeWorkspace && !closedWorkspaceStates.has(activeWorkspace.state) ? (
              <Button variant="secondary" size="regular" onClick={() => setDiscardOpen((current) => !current)} disabled={busy}>
                {zh ? '放弃分支…' : 'Discard branch…'}
              </Button>
            ) : null}
          </span>
          <span>
            {props.mode === 'commit' || props.mode === 'commit-only' ? (
              <Button variant="secondary" size="regular" busy={busy} onClick={() => commitAll()} disabled={busy || batchUnavailable}>
                {zh ? '提交全部有变化仓库' : 'Commit all changed repositories'}
              </Button>
            ) : props.mode === 'push-only' ? (
              <Button variant="secondary" size="regular" busy={busy} onClick={() => pushAll()} disabled={busy || batchUnavailable}>
                {zh ? '推送全部已提交仓库' : 'Push all committed repositories'}
              </Button>
            ) : null}
            <Button variant="secondary" size="regular" onClick={props.onClose} disabled={busy}>
              {zh ? '取消' : 'Cancel'}
            </Button>
            {props.mode === 'commit' ? (
              <Button variant="primary" size="regular" busy={busy} onClick={() => commit()} disabled={busy || !activeWorkspace || files.length === 0 || selectedPaths.length === 0 || activeReview?.conflictFiles.length !== 0}>
                {zh ? '提交' : 'Commit'}
              </Button>
            ) : props.mode === 'commit-only' ? (
              <Button variant="primary" size="regular" busy={busy} onClick={() => commit()} disabled={busy || !activeWorkspace || files.length === 0 || selectedPaths.length === 0 || activeReview?.conflictFiles.length !== 0}>
                {zh ? '提交代码' : 'Commit Code'}
              </Button>
            ) : props.mode === 'push-only' ? (
              <Button
                variant="primary"
                size="regular"
                busy={busy}
                onClick={() => push()}
                disabled={busy || !activeWorkspace || !activeWorkspace.remoteName || activeReview?.conflictFiles.length !== 0 || closedWorkspaceStates.has(activeWorkspace.state)}
              >
                {zh ? '推送代码' : 'Push Code'}
              </Button>
            ) : canReclaimUnchanged ? (
              <Button variant="primary" size="regular" busy={busy} onClick={() => reclaimWithoutCommit()} disabled={busy}>
                {zh ? '保留本地分支并回收目录' : 'Keep local branch and remove working folder'}
              </Button>
            ) : (
              <Button variant="primary" size="regular" busy={busy} onClick={() => commit()} disabled={busy || !activeWorkspace || activeReview?.conflictFiles.length !== 0 || (files.length > 0 && selectedPaths.length === 0)}>
                {zh ? '提交代码' : 'Commit Code'}
              </Button>
            )}
          </span>
        </footer>
      </section>
    </ModalPortal>
  );
}

function collectReviewFiles(workspace: TaskWorkspaceSnapshot | null): TaskGitFileStatus[] {
  if (!workspace?.review) return [];
  const byPath = new Map<string, TaskGitFileStatus>();
  for (const file of [...workspace.review.stagedFiles, ...workspace.review.unstagedFiles, ...workspace.review.untrackedFiles]) {
    byPath.set(file.path, file);
  }
  return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path));
}

function workspaceStateLabel(workspace: TaskWorkspaceIndexSnapshot, detail: TaskWorkspaceSnapshot | undefined, loadState: 'loading' | 'error' | undefined, zh: boolean): string {
  if (workspace.state === 'reclaimed') return zh ? '本地分支已保留 · 独立工作目录已移除' : 'Local branch preserved · separate working folder removed';
  if (workspace.state === 'merged') return zh ? '已合入' : 'Merged';
  if (workspace.state === 'discarded') return zh ? '已放弃' : 'Discarded';
  if (loadState === 'loading') return zh ? '正在读取…' : 'Loading…';
  if (loadState === 'error') return '';
  if (!detail) return zh ? '尚未读取' : 'Not loaded';
  if (detail.review?.conflictFiles.length) return zh ? '存在冲突' : 'Conflicted';
  if (detail.remoteRefreshError && detail.review?.clean) return zh ? '没有未提交修改 · 远端操作受阻' : 'No uncommitted changes · remote action blocked';
  if (detail.review?.clean) return zh ? '没有未提交修改' : 'No uncommitted changes';
  return zh ? '待审查' : 'Review required';
}

function confirmActiveSessionRisk(action: 'reclaim' | 'discard', activeConversationCount: number, zh: boolean): boolean {
  const actionLabel = action === 'reclaim' ? (zh ? '移除独立工作目录' : 'Remove the separate working folder') : zh ? '放弃本地分支' : 'discard the local branch';
  return window.confirm(
    zh
      ? `还有 ${activeConversationCount} 个会话可能修改此分支。继续${actionLabel}可能导致后续修改失败或未提交内容丢失；现有修改不会自动提交。继续吗？`
      : `Another ${activeConversationCount} conversation(s) may modify this branch. Continuing to ${actionLabel} may cause later changes to fail or uncommitted work to be lost. Existing changes will not be committed automatically. Continue?`,
  );
}

function errorMessage(error: unknown, zh: boolean): string {
  return formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en');
}

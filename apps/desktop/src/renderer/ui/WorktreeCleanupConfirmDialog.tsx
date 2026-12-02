import { useId } from 'react';
import type { WorktreeCleanupConfirmation } from '@zeus/shared';
import { WarningCircleIcon as WarningCircle } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { VisibleApplicationError } from './ApplicationErrorDialog.js';
import { Button } from './Button.js';
import { ModalPortal } from './ModalPortal.js';

/** 供交付卡片与共享清理弹窗共用的单条阻塞事实。 */
export interface WorktreeCleanupFactRow {
  key: string;
  /** 弹窗中前置显示的仓库名；非工作区条目为空。 */
  repositoryName?: string;
  /** 分支名或阻塞类别标题。 */
  label: string;
  /** 右侧紧凑状态徽标。 */
  badge: string;
  /** 游离目录不可读或存在活动执行时采用危险语义色。 */
  danger: boolean;
  /** 分支名使用等宽字体展示。 */
  mono: boolean;
}

/** 将服务端清理确认载荷转换为仅含非零项的展示行，兼容仅含计数的历史记录。 */
export function buildWorktreeCleanupFacts(details: WorktreeCleanupConfirmation | null | undefined, zh: boolean): WorktreeCleanupFactRow[] {
  if (!details) return [];
  const rows: WorktreeCleanupFactRow[] = [];
  if (details.dirtyWorkspaces?.length) {
    details.dirtyWorkspaces.forEach((workspace, index) => {
      const hasBranch = Boolean(workspace.branchName);
      rows.push({
        key: `workspace:${index}:${workspace.repositoryName}:${workspace.branchName}`,
        ...(hasBranch && workspace.repositoryName ? { repositoryName: workspace.repositoryName } : {}),
        label: workspace.branchName || workspace.repositoryName || (zh ? '未命名工作区' : 'Unnamed worktree'),
        badge:
          workspace.reason === 'unreadable'
            ? zh
              ? '不可读'
              : 'Unreadable'
            : workspace.changedFileCount
              ? zh
                ? `${workspace.changedFileCount} 个未提交`
                : `${workspace.changedFileCount} dirty`
              : zh
                ? '未提交'
                : 'Dirty',
        danger: workspace.reason === 'unreadable',
        mono: hasBranch,
      });
    });
  } else if (details.dirtyWorkspaceCount > 0) {
    rows.push({
      key: 'dirty-count',
      label: zh ? '未提交工作区' : 'Modified worktrees',
      badge: String(details.dirtyWorkspaceCount),
      danger: false,
      mono: false,
    });
  }
  if ((details.integrationWorktreeCount ?? 0) > 0) {
    rows.push({
      key: 'integration',
      label: zh ? '残留合入目录' : 'Leftover merge directory',
      badge: String(details.integrationWorktreeCount),
      danger: false,
      mono: false,
    });
  }
  if (details.activeConversationCount > 0) {
    rows.push({
      key: 'conversations',
      label: zh ? '活动会话' : 'Active conversations',
      badge: String(details.activeConversationCount),
      danger: true,
      mono: false,
    });
  }
  if (details.activeRuntimeSessionCount > 0) {
    rows.push({
      key: 'runtimes',
      label: zh ? '运行中进程' : 'Running processes',
      badge: String(details.activeRuntimeSessionCount),
      danger: true,
      mono: false,
    });
  }
  return rows;
}

/** 交付收尾、任务状态、看板与会话归档共用的纯事实清理确认弹窗。 */
export function WorktreeCleanupConfirmDialog(props: {
  /** 目标管理状态显示名；会话归档不传。 */
  statusLabel?: string;
  /** 批量状态变更的任务数；单任务与归档不传。 */
  taskCount?: number;
  /** 单会话归档确认。 */
  archiveConversation?: boolean;
  /** 服务端返回的清理阻塞事实。 */
  details?: WorktreeCleanupConfirmation | null;
  zh: boolean;
  busy?: boolean;
  error?: unknown;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const titleId = useId();
  const busy = props.busy === true;
  const facts = buildWorktreeCleanupFacts(props.details, props.zh);
  const hasDirtyWorkspace = (props.details?.dirtyWorkspaceCount ?? 0) > 0 || Boolean(props.details?.dirtyWorkspaces?.length);
  const title = props.archiveConversation
    ? hasDirtyWorkspace
      ? props.zh
        ? '丢弃未提交改动并归档会话？'
        : 'Discard uncommitted changes and archive?'
      : props.zh
        ? '清理工作现场并归档会话？'
        : 'Clean up worktrees and archive?'
    : props.taskCount !== undefined
      ? props.zh
        ? `清理并标记 ${props.taskCount} 个任务为「${props.statusLabel ?? ''}」？`
        : `Clean up and mark ${props.taskCount} tasks "${props.statusLabel ?? ''}"?`
      : props.statusLabel
        ? hasDirtyWorkspace
          ? props.zh
            ? `丢弃未提交改动并标记「${props.statusLabel}」？`
            : `Discard uncommitted changes and mark "${props.statusLabel}"?`
          : props.zh
            ? `清理工作现场并标记「${props.statusLabel}」？`
            : `Clean up workspace and mark "${props.statusLabel}"?`
        : hasDirtyWorkspace
          ? props.zh
            ? '丢弃未提交改动并清理工作区？'
            : 'Discard uncommitted changes and clean up?'
          : props.zh
            ? '清理任务工作现场？'
            : 'Clean up task workspace?';

  return (
    <ModalPortal
      rootClassName="task-terminal-cleanup-dialog-portal"
      backdropClassName="task-create-modal-backdrop"
      dismissDisabled={busy}
      onDismiss={props.onClose}
      role="alertdialog"
      aria-labelledby={titleId}
    >
      <section className="worktree-cleanup-dialog zeus-solid-form-surface" data-modal-surface="alertdialog">
        <header className="worktree-cleanup-dialog-header">
          <span className="worktree-cleanup-dialog-icon" aria-hidden="true">
            <WarningCircle weight="fill" />
          </span>
          <h2 id={titleId}>{title}</h2>
          <Button className="zeus-form-dialog-close" aria-label={props.zh ? '关闭' : 'Close'} onClick={props.onClose} disabled={busy}>
            <X aria-hidden="true" />
          </Button>
        </header>
        {facts.length > 0 ? (
          <ul className="worktree-cleanup-dialog-list">
            {facts.map((fact) => (
              <li key={fact.key} className="worktree-cleanup-dialog-item">
                <span className="worktree-cleanup-dialog-item-main">
                  {fact.repositoryName ? <span className="worktree-cleanup-dialog-repo">{fact.repositoryName}</span> : null}
                  <span className={fact.mono ? 'worktree-cleanup-dialog-branch' : 'worktree-cleanup-dialog-label'} title={fact.label}>
                    {fact.label}
                  </span>
                </span>
                <span className="worktree-cleanup-dialog-pill" data-tone={fact.danger ? 'danger' : 'warning'}>
                  {fact.badge}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {props.error ? <VisibleApplicationError error={props.error} language={props.zh ? 'zh-CN' : 'en'} /> : null}
        <footer className="worktree-cleanup-dialog-footer">
          <Button variant="secondary" onClick={props.onClose} disabled={busy}>
            {props.zh ? '取消' : 'Cancel'}
          </Button>
          <Button variant="danger" busy={busy} busyLabel={props.zh ? '清理中…' : 'Cleaning…'} onClick={() => props.onConfirm()}>
            {props.zh ? '确认清理' : 'Confirm clean'}
          </Button>
        </footer>
      </section>
    </ModalPortal>
  );
}

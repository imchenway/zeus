import { useMemo } from 'react';
import type { UnavailableTaskRepository } from '@zeus/shared';
import type { TaskWorkspaceIndexSnapshot } from '../session/sessionTypes.js';
import { Button } from '../ui/Button.js';

interface TaskWorkspaceBranchGroup<Workspace extends TaskWorkspaceIndexSnapshot> {
  branchName: string;
  workspaces: Workspace[];
}

/** 工作树未能登记或 Git 目录不可读时，使用当前界面语言显示原因。 */
const unavailableReasons = {
  branch_unavailable: ['无法核对工作树或当前本地分支', 'Cannot verify the worktree or its local branch'],
  detached_head: ['游离 HEAD，未检出本地分支', 'Detached HEAD with no local branch'],
  worktree_unregistered: ['Git 未登记这个工作树', 'Git does not list this worktree'],
  source_mismatch: ['工作树与原仓身份不一致', 'The worktree belongs to a different repository'],
  git_directory_unavailable: ['无法读取工作树的 Git 目录', 'Cannot read the Git directory for this worktree'],
} as const;

/** 无法操作的仓库仍显示实际相对路径，不为未登记的仓库生成操作入口。 */
export function UnavailableTaskRepositories(props: { repositories?: UnavailableTaskRepository[]; zh: boolean }) {
  if (!props.repositories?.length) return null;
  return (
    <ul className="task-model-push-existing-repositories" aria-label={props.zh ? '不可用的仓库' : 'Unavailable repositories'}>
      {props.repositories.map(({ environmentId, relativePath, reason }) => (
        <li key={`${environmentId}:${relativePath}`}>
          <span style={{ gridColumn: '1 / -1', overflowWrap: 'anywhere' }}>{relativePath}</span>
          <small style={{ whiteSpace: 'normal' }}>
            {props.zh ? '不可用' : 'Unavailable'} · {unavailableReasons[reason ?? 'git_directory_unavailable'][props.zh ? 0 : 1]}
          </small>
        </li>
      ))}
    </ul>
  );
}

export function TaskWorkspaceBranchList<Workspace extends TaskWorkspaceIndexSnapshot>(props: {
  workspaces: Workspace[];
  /** 尚无工作区身份的失效路径不能选择分支。 */
  unavailableRepositories?: UnavailableTaskRepository[];
  selectedWorkspaceId: string;
  currentConversationWorkspaceId?: string | null;
  zh: boolean;
  disabled?: boolean;
  stateLabel: (workspace: Workspace, zh: boolean) => string;
  onSelect: (workspaceId: string) => void;
  onCopyBranch?: (branchName: string) => void | Promise<void>;
}) {
  const groups = useMemo(() => groupTaskWorkspacesByCurrentBranch(props.workspaces), [props.workspaces]);

  return (
    <aside className="task-git-review-workspaces" aria-label={props.zh ? '任务分支' : 'Task branches'}>
      <strong>
        {props.zh ? '任务分支' : 'Task branches'} <small>{groups.length}</small>
      </strong>
      {groups.map((group) => {
        const selected = group.workspaces.some((workspace) => workspace.id === props.selectedWorkspaceId);
        const currentConversation = group.workspaces.some((workspace) => workspace.id === props.currentConversationWorkspaceId);
        return (
          <section
            key={group.branchName}
            className={`task-git-workspace-branch-group${selected ? ' is-active' : ''}${currentConversation ? ' is-current-conversation' : ''}`}
            aria-label={props.zh ? `${group.branchName}，${group.workspaces.length} 个仓库` : `${group.branchName}, ${group.workspaces.length} ${group.workspaces.length === 1 ? 'repository' : 'repositories'}`}
          >
            <header>
              <span>
                <strong>{group.branchName}</strong>
                <span className="task-git-workspace-branch-actions">
                  {currentConversation ? <small className="task-git-current-conversation-badge">{props.zh ? '当前会话' : 'Current session'}</small> : null}
                  {props.onCopyBranch ? (
                    <Button unstyled type="button" onClick={() => props.onCopyBranch?.(group.branchName)} disabled={props.disabled} aria-label={props.zh ? `复制分支名 ${group.branchName}` : `Copy branch name ${group.branchName}`}>
                      {props.zh ? '复制' : 'Copy'}
                    </Button>
                  ) : null}
                </span>
              </span>
              <small>{props.zh ? `${group.workspaces.length} 个仓库` : `${group.workspaces.length} ${group.workspaces.length === 1 ? 'repository' : 'repositories'}`}</small>
            </header>
            <div>
              {group.workspaces.map((workspace) => {
                const repositoryLabel = workspace.repositoryName || workspace.repositoryRelativePath || (props.zh ? '项目仓库' : 'Project repository');
                const showRelativePath = Boolean(workspace.repositoryRelativePath && workspace.repositoryRelativePath !== repositoryLabel);
                const active = workspace.id === props.selectedWorkspaceId;
                return (
                  <Button
                    data-busy-behavior="background"
                    unstyled
                    type="button"
                    key={workspace.id}
                    className={active ? 'is-active' : ''}
                    aria-pressed={active}
                    onClick={() => props.onSelect(workspace.id)}
                    disabled={props.disabled || workspace.unavailable}
                  >
                    <span>{repositoryLabel}</span>
                    {showRelativePath ? <small>{workspace.repositoryRelativePath}</small> : null}
                    <small>{workspace.unavailable ? (props.zh ? '不可用' : 'Unavailable') : props.stateLabel(workspace, props.zh)}</small>
                  </Button>
                );
              })}
            </div>
          </section>
        );
      })}
      <UnavailableTaskRepositories repositories={props.unavailableRepositories} zh={props.zh} />
    </aside>
  );
}

function groupTaskWorkspacesByCurrentBranch<Workspace extends TaskWorkspaceIndexSnapshot>(workspaces: Workspace[]): TaskWorkspaceBranchGroup<Workspace>[] {
  const groups = new Map<string, Workspace[]>();
  for (const workspace of workspaces) {
    const branchName = workspace.branchName;
    const existing = groups.get(branchName);
    if (existing) existing.push(workspace);
    else groups.set(branchName, [workspace]);
  }
  return [...groups].map(([branchName, groupedWorkspaces]) => ({ branchName, workspaces: groupedWorkspaces }));
}

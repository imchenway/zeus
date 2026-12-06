/** Git blame 公共契约由 Git Core 统一定义，渲染层只消费只读数据。 */
export type { GitBlameLine, GitFileBlame } from '@zeus/git-core';
import type { GitFileStatusCategory, ProjectGitHistoryAction } from '@zeus/git-core';

export interface GitDiffSummary {
  isRepository: boolean;
  files: string[];
  diffText: string;
  fileDiffs: GitFileDiff[];
}

export type GitDiffFileChangeType = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';

export type GitDiffLineType = 'context' | 'addition' | 'deletion' | 'metadata';

export interface GitDiffLine {
  type: GitDiffLineType;
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface GitDiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: GitDiffLine[];
}

export interface GitFileDiff {
  /** Git 模式明确标记的子模块引用。 */
  isSubmodule?: boolean;
  oldPath: string;
  newPath: string;
  changeType: GitDiffFileChangeType;
  addedLines: number;
  deletedLines: number;
  hunks: GitDiffHunk[];
}

export interface GitPatchExport {
  fileName: string;
  mimeType: 'text/x-patch';
  patchText: string;
  files: string[];
  createdAt: string;
}

export interface ProjectGitSnapshotResult {
  projectId: string;
  taskId: string;
  snapshotType: 'readonly_diff';
  isRepository: boolean;
  fileCount: number;
  diffTextLength: number;
}

export interface GitCommitSummary {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  authoredAt: string;
  parentHashes: string[];
  /** 提交时间、作者邮箱及完整引用由 Git 历史提供。 */
  committedAt?: string;
  authorEmail?: string;
  refs?: string[];
}

export interface GitFileStatusSummary {
  /** 来自 Git 原始模式的子模块类型。 */
  isSubmodule?: boolean;
  path: string;
  originalPath?: string;
  indexStatus: string;
  workingTreeStatus: string;
  /** 沿用 Git Core 分类，避免展示层丢失未跟踪与已暂存新增的区别。 */
  category: GitFileStatusCategory;
}

export interface GitStatusSummary {
  isRepository: boolean;
  branch: string;
  clean?: boolean;
  changedFiles: string[];
  conflictFiles?: string[];
  fileStatuses?: GitFileStatusSummary[];
  remoteBranches?: string[];
  recentCommits?: GitCommitSummary[];
}

export interface ProjectGitStashEntry {
  ref: string;
  hash: string;
  subject: string;
  author: string;
  authoredAt: string;
}

export interface ProjectGitRecentRef {
  ref: string;
  kind: 'local' | 'remote' | 'tag' | 'revision';
}

export interface ProjectGitRepositorySnapshot {
  /** 当前分支创建时的固定提交；null 表示无法确定起点。 */
  sourceHeadSha?: string | null;
  submodules?: { path: string; initialized: boolean }[];
  branch: string;
  detached: boolean;
  headTags: string[];
  headSha: string;
  upstream: string | null;
  integrationState?: ProjectGitIntegrationKind | null;
  /** 停在 Edit 时可 amend 的完整提交 ID。 */
  rebaseEditHead?: string;
  ahead: number;
  behind: number;
  clean: boolean;
  fileStatuses: NonNullable<GitStatusSummary['fileStatuses']>;
  conflictFiles: string[];
  localBranches: string[];
  /** 同一 Git 仓库中已经由任一 worktree 检出的本地分支；混合版本宿主缺失时按空集合降级。 */
  checkedOutBranches?: string[];
  remoteDetails?: Array<{ name: string; fetchUrl: string; pushUrl: string }>;
  branchUpstreams?: Record<string, string>;
  /** 混合版本宿主缺失时仅降级为不显示非当前分支的差异标识。 */
  branchDivergences?: Record<string, { ahead: number; behind: number }>;
  remoteBranches: string[];
  remotes: string[];
  tags: string[];
  recentRefs: ProjectGitRecentRef[];
  recentCommits: NonNullable<GitStatusSummary['recentCommits']>;
  outgoingCommits: NonNullable<GitStatusSummary['recentCommits']>;
  stashes: ProjectGitStashEntry[];
  diff: GitDiffSummary;
  stagedDiff: GitDiffSummary;
  unstagedDiff: GitDiffSummary;
}

export interface ProjectGitRepositoryWorkbenchItem {
  /** 创建会话工作树时记录的来源；普通目录或历史缺失为空。 */
  sourceBranch?: string | null;
  /** 服务端校验过的会话工作树目录。 */
  localPath?: string;
  id: string;
  name: string;
  relativePath: string;
  isSubmodule?: boolean;
  subtreePaths?: string[];
  snapshot: ProjectGitRepositorySnapshot;
}

/** 桌面操作历史共用 Git 公共契约，避免桥接两端各自定义状态。 */
export type { ProjectGitOperationPage, ProjectGitOperationRecord } from '@zeus/git-core';

export interface ProjectGitWorkbenchSnapshot {
  projectId: string;
  projectName: string;
  refreshedAt: string;
  /** 工作树已回收，仅展示已提交成果范围。 */
  committedOnly?: true;
  /** 工作树已回收且本地分支已不存在，仅支持只读审阅。 */
  readOnly?: true;
  /** Git 元数据已失效、未纳入当前只读快照的仓库相对路径。 */
  unavailableRepositories?: string[];
  repositories: ProjectGitRepositoryWorkbenchItem[];
}

/** 需要用户在 Git 工作区继续的 Git 操作。 */
export type ProjectGitIntegrationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

export type ProjectGitAction =
  | { type: 'discard'; paths: string[] }
  /** 恢复所选文件的暂存与工作区版本。 */
  | { type: 'rollback'; paths: string[] }
  | { type: 'rename_branch'; branchName: string; newName: string }
  | { type: 'create_tag'; tagName: string; revision: string; message?: string }
  | { type: 'push_tag'; tagName: string; remote: string }
  | { type: 'delete_tag'; tagName: string }
  | { type: 'subtree'; operation: 'add' | 'pull' | 'push'; path: string; remote: string; branch: string }
  | { type: 'submodule_update'; path: string }
  | { type: 'fetch'; remote?: string }
  | { type: 'stage'; paths: string[] }
  | { type: 'unstage'; paths: string[] }
  | { type: 'apply_patch'; patch: string; reverse?: boolean; target?: 'index' | 'worktree' }
  | { type: 'commit'; message: string; paths?: string[]; expectedHeadSha?: string; expectedBranch?: string }
  | { type: 'push'; remote?: string; sourceBranch?: string; targetBranch?: string; setUpstream?: boolean; forceWithLease?: boolean; pushTags?: boolean; pushAllTags?: boolean }
  | { type: 'pull'; remote?: string; targetBranch?: string; strategy: 'rebase' | 'merge'; commitMerge?: boolean; includeMergeLog?: boolean; noFastForward?: boolean }
  | { type: 'update'; strategy: 'merge' | 'rebase' | 'reset'; smart?: boolean }
  /** 将所选本地分支同步到其上游。 */
  | { type: 'update_branch'; branchName: string; strategy: 'merge' | 'rebase' }
  | { type: 'checkout'; branchName: string; smart?: boolean }
  /** 两步使用同一仓库操作，变基目标由用户操作时的 HEAD 固定。 */
  | { type: 'checkout_rebase'; branchName: string; baseRef?: string; expectedBranch: string; expectedHeadSha: string }
  | { type: 'checkout_revision'; revision: string; smart?: boolean }
  | { type: 'create_branch'; branchName: string; baseRef?: string; trackRemote?: boolean; smart?: boolean; checkout?: boolean }
  | { type: 'delete_branch'; branchName: string }
  | { type: 'revert'; revision: string }
  | { type: 'cherry_pick'; revision: string }
  | {
      /** 将来源分支合并到已确认的目标快照。 */
      type: 'merge';
      /** 待合并的本地或远端跟踪分支。 */
      branchName: string;
      /** 用户确认时的目标本地分支，不能改用执行时的分支。 */
      expectedBranch: string;
      /** 用户确认时的目标完整提交 SHA。 */
      expectedHeadSha: string;
    }
  /** 通过分支右键发起时校验用户确认的当前分支与 HEAD。 */
  | { type: 'rebase'; branchName: string; expectedBranch?: string; expectedHeadSha?: string }
  | { type: 'stash'; message?: string; includeUntracked?: boolean; keepIndex?: boolean }
  | { type: 'apply_stash'; stashRef: string; pop?: boolean }
  | { type: 'drop_stash'; stashRef: string }
  | ProjectGitHistoryAction
  /** Shelf 动作保存和使用独立的 Git 引用。 */
  | { type: 'shelve'; message: string; paths?: string[] }
  | { type: 'unshelve'; shelfRef: string; revision: string; paths?: string[]; remove?: boolean }
  | { type: 'delete_shelf'; shelfRef: string; revision: string }
  | { type: 'continue_integration' | 'abort_integration' | 'skip_integration'; kind: ProjectGitIntegrationKind };

export interface ProjectGitActionResponse {
  projectId: string;
  repositoryId: string;
  repositoryName: string;
  result: {
    action: ProjectGitAction['type'];
    outcome: 'completed' | 'conflict' | 'blocked';
    branch: string;
    headSha: string;
    conflictFiles: string[];
    stdout: string;
    stderr: string;
    /** Git 在仓库锁内记录的更新两端。 */
    updateRange?: { before: string; after: string };
  };
  snapshot: ProjectGitRepositorySnapshot;
}

/** 推送预览契约与 Git 核心共用，类型导出不会加载 Node 实现。 */
export type { ProjectGitPushPreview, ProjectGitPushPreviewInput } from '@zeus/git-core';

export interface ProjectGitCommitDetail {
  commit: NonNullable<GitStatusSummary['recentCommits']>[number];
  body: string;
  parentHashes: string[];
  files: Array<{ path: string; additions: number; deletions: number }>;
  diff: GitDiffSummary;
  /** 含有该提交的本地与远端跟踪分支。 */
  containingBranches?: string[];
}

export type HighRiskGitOperation = 'commit' | 'stash' | 'apply_stash' | 'rollback' | 'branch' | 'switch_branch' | 'pull' | 'push';

export interface GitOperationConfirmation {
  id: string;
  operation: HighRiskGitOperation;
  cwd: string;
  reason: string;
  message?: string;
  status: 'pending' | 'confirmed' | 'rejected';
  riskLevel: 'high';
  confirmationText: string;
  createdAt: string;
  expiresAt: string;
  confirmedAt?: string;
  rejectedAt?: string;
  rejectedReason?: string;
}

export interface CreateGitConfirmationRequest {
  operation: HighRiskGitOperation;
  reason: string;
  message?: string;
}

export interface ExecuteGitOperationRequest {
  confirmationId: string;
  operation: HighRiskGitOperation;
  message?: string;
  branchName?: string;
  baseRef?: string;
  stashRef?: string;
  remote?: string;
  targetRef?: string;
}

export interface ExecutedGitOperationResult {
  operation: HighRiskGitOperation;
  cwd: string;
  args: string[];
  stdout: string;
  stderr: string;
}

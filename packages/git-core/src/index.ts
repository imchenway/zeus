import { withGitRepositoryOperation } from './repositoryOperation.js';
export { withGitRepositoryOperation } from './repositoryOperation.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { constants, realpathSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { defaultTaskBranchPrefix, normalizeTaskBranchPrefix, type FilePreviewSource, type FileReview } from '@zeus/shared';
import { businessProcessEnvironment, spawnManagedProcess } from '@zeus/ai-runtime';

/** 非 Windows 保留原有 execFile 的编码、输出和错误约定。 */
const execFilePosix = promisify(execFile);

/** Windows 所有 Git 和格式化程序均归属原生 Job，超时或取消收口凭据助手等后代。 */
async function execFileAsync(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number } = {}): Promise<{ stdout: string; stderr: string }> {
  if (process.platform !== 'win32') return execFilePosix(command, args, { ...options, env: businessProcessEnvironment(options.env) });
  /** 当前工作台操作的取消和凭据仍与其他并发操作隔离。 */
  const execution = projectGitExecution.getStore();
  execution?.signal?.throwIfAborted();
  return new Promise((resolveResult, reject) => {
    /** 同一启动入口解析 git.exe 与 PATH，并负责 Job 生命周期。 */
    const child = spawnManagedProcess(command, args, { cwd: options.cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...execution?.env, ...options.env } });
    /** 与 execFile 相同，输出按 UTF-8 解码并保留 stdout/stderr 错误字段。 */
    let stdout = '';
    /** 错误输出保持独立，交给既有调用方分类。 */
    let stderr = '';
    /** 记录先发生的超时或取消，后续退出不会覆盖原因。 */
    let stopped: Error | undefined;
    /** 输出限制沿用 execFile 的每条流独立计算。 */
    const bytes = { stdout: 0, stderr: 0 };
    /** 只停止当前 Job，不通过进程名称或可复用 PID 搜索进程。 */
    const stop = (reason: string) => {
      stopped ??= new Error(reason);
      child.kill('SIGKILL');
    };
    /** 当前工作台取消只影响本次子程序。 */
    const cancel = () => stop('Git 操作已中止。');
    /** 未指定超时时沿用工作台命令的两分钟上限。 */
    const timer = setTimeout(() => stop('ETIMEDOUT: Git 操作超时。'), options.timeout || 120_000);
    /** 所有退出路径都移除定时器和取消监听。 */
    const cleanup = () => {
      clearTimeout(timer);
      execution?.signal?.removeEventListener('abort', cancel);
    };
    execution?.signal?.addEventListener('abort', cancel, { once: true });
    if (execution?.signal?.aborted) cancel();
    for (const stream of ['stdout', 'stderr'] as const) {
      child[stream].setEncoding('utf8');
      child[stream].on('data', (text: string) => {
        bytes[stream] += Buffer.byteLength(text);
        if (bytes[stream] > (options.maxBuffer ?? 1024 * 1024)) {
          stop(`Git ${stream} 超过输出上限。`);
          return;
        }
        if (stream === 'stdout') stdout += text;
        else stderr += text;
      });
    }
    child.once('error', (error) => {
      cleanup();
      reject(error);
    });
    child.once('close', (code) => {
      cleanup();
      if (stopped || code !== 0) reject(Object.assign(stopped ?? new Error(stderr || `Git 命令退出码：${code}`), { code, stdout, stderr, interrupted: Boolean(stopped) }));
      else resolveResult({ stdout, stderr });
    });
    child.stdin.end();
  });
}
/** 当前工作台操作的取消、凭据环境和命令记录回调，彼此隔离。 */
const projectGitExecution = new AsyncLocalStorage<{ signal?: AbortSignal; env?: NodeJS.ProcessEnv; onCommand?: ProjectGitCommandObserver }>();

/**
 * Git Core 对外暴露的真实 mutation capability 单一来源。
 *
 * 上层机器清单按这里的名字动态发现调用点；新增 Git 写能力若未进入该表，或进入该表后
 * 没有在独立内部副作用清单中取得精确恢复边界，架构门禁都会失败关闭。
 */
export const gitMutatingCapabilityNames = [
  'prepareTaskWorktree',
  'prepareWorkflowCandidate',
  'cleanupPreparedTaskWorktree',
  'refreshConflictTaskWorkspace',
  'fetchGitRemote',
  'commitTaskWorkspace',
  'pushTaskWorkspace',
  'pushLocalBranch',
  'reclaimTaskWorktree',
  'reclaimDeliveredTaskWorktree',
  'removeTaskWorktreeForTerminalStatus',
  'discardTaskWorktree',
  'startTaskBranchIntegration',
  'startTaskIntegrationAttempt',
  'writeTaskIntegrationResolution',
  'writeTaskIntegrationDraft',
  'completeTaskIntegrationCommit',
  'finalizeTaskBranchIntegration',
  'cleanupTaskIntegrationWorktree',
  'executeHighRiskGitOperation',
  'executeProjectGitAction',
] as const;

export interface GitStatusSummary {
  isRepository: boolean;
  branch: string;
  clean: boolean;
  changedFiles: string[];
  conflictFiles: string[];
  fileStatuses: GitFileStatus[];
  remoteBranches: string[];
  recentCommits: GitRecentCommit[];
}

export interface GitWorkingContext {
  isRepository: boolean;
  branch: string | null;
}

export interface GitWorktreeEntry {
  path: string;
  headSha: string;
  branch: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

export interface GitRepositoryContext {
  isRepository: boolean;
  topLevel: string;
  branch: string;
  detached: boolean;
  headSha: string;
  localBranches: string[];
  remoteBranches: string[];
  remotes: string[];
  worktrees: GitWorktreeEntry[];
}

/** 桌面发现目录与会话工作树准备共用仓库身份，绑定项目及仓库相对位置。 */
export function projectGitRepositoryId(projectId: string, relativePath: string): string {
  return `project_git_repository_${createHash('sha256').update(`${projectId}\0${relativePath}`).digest('hex').slice(0, 24)}`;
}

export interface DiscoveredGitRepository {
  name: string;
  relativePath: string;
  localPath: string;
  branch: string;
  headSha: string;
  clean: boolean;
  localBranches: string[];
  remotes: string[];
  context: GitRepositoryContext;
}

export interface PrepareTaskWorktreeInput {
  repositoryPath: string;
  repositoryContext?: GitRepositoryContext;
  projectSlug: string;
  taskCode: string;
  taskTitle: string;
  workspaceId: string;
  branchName: string;
  /** 新建或接管分支时要求的命名空间；null 仅用于恢复已登记工作区。 */
  branchPrefix?: string | null;
  sourceRef: string;
  sourceKind?: 'local' | 'remote';
  sourceBranch?: string;
  existingBranch: boolean;
  existingRemoteRef?: string;
  worktreePath?: string;
  includeLocalChanges?: boolean;
  ignoredPaths?: string[];
  /** 仅恢复已交付或已回收的任务时，允许完整保留失去 Git 登记的残留目录后重建。 */
  preserveUnregisteredDirectory?: boolean;
  /** 补入新增仓库时只挂接 Git 身份，保留既有普通任务目录的全部文件。 */
  adoptUnregisteredDirectory?: { nestedPaths: string[] };
}

export interface PreparedTaskWorktree {
  topLevel: string;
  worktreePath: string;
  branchName: string;
  sourceBranch: string;
  sourceHeadSha: string;
  headSha: string;
  reused: boolean;
  localChangesApplied: boolean;
  /** 原目录完整保留的位置；上层必须记录，不能把残留文件静默当作已恢复的代码。 */
  preservedDirectory?: string;
}

/** 从冻结代码事实准备数字团队内部候选版本的输入。 */
export interface PrepareWorkflowCandidateInput {
  /** 已登记项目仓库或其中任意工作区的路径。 */
  repositoryPath: string;
  /** 用于隔离候选工作区目录的项目标识。 */
  projectSlug: string;
  /** 当前工作流候选的稳定身份；相同身份只恢复同一物理工作区。 */
  candidateId: string;
  /** 仅供当前工作流内部使用的稳定候选分支。 */
  branchName: string;
  /** 创建候选分支所依据的冻结提交。 */
  baseSha: string;
  /** 按工作流拓扑顺序排列的精确上游交付提交。 */
  upstreamCommitShas: string[];
}

/** 数字团队内部候选工作区的可恢复结果。 */
export interface PreparedWorkflowCandidate {
  /** 项目真实 Git 根目录。 */
  topLevel: string;
  /** 稳定候选 worktree 的绝对路径。 */
  worktreePath: string;
  /** 候选 worktree 绑定的本地分支。 */
  branchName: string;
  /** 已校验存在的冻结基础提交。 */
  baseSha: string;
  /** 已校验存在且保持调用顺序的上游提交。 */
  upstreamCommitShas: string[];
  /** 无冲突时的候选提交；冲突现场尚未形成候选提交时为空。 */
  candidateSha: string | null;
  /** 候选已经可验证，或仍保留待处理冲突。 */
  state: 'ready' | 'conflicted';
  /** 以 Git 原始相对路径返回的未解决冲突文件。 */
  conflictFiles: string[];
  /** 是否复用了已经登记的候选分支或 worktree。 */
  reused: boolean;
}

export interface TaskWorkspaceReview {
  cwd: string;
  branch: string;
  headSha: string;
  /** 正在合并的另一端提交；用于区分不同冲突现场。 */
  mergeHeadSha: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  clean: boolean;
  conflictFiles: string[];
  stagedFiles: GitFileStatus[];
  unstagedFiles: GitFileStatus[];
  untrackedFiles: GitFileStatus[];
  stagedDiff: GitDiffSummary;
  unstagedDiff: GitDiffSummary;
}

export interface CommitTaskWorkspaceInput {
  cwd: string;
  /** 已登记的任务分支，在暂存及格式化前核对。 */
  expectedBranch?: string;
  /** 原仓须与提交目录共用 Git 数据。 */
  repositoryPath?: string;
  /** 独立子仓的未跟踪目录占位由子仓提交，父仓保留其已跟踪引用。 */
  nestedPaths?: string[];
  message: string;
  selectedPaths: string[];
  ignoredPaths?: string[];
}

export interface CommitTaskWorkspaceResult {
  branch: string;
  headSha: string;
  committed: boolean;
  formattedPaths: string[];
}

export interface PushTaskWorkspaceInput {
  cwd: string;
  ignoredPaths?: string[];
  remoteName?: string;
  remoteBranch?: string;
}

export interface PushTaskWorkspaceResult {
  branch: string;
  headSha: string;
  remoteName: string;
  remoteBranch: string;
  remoteHeadSha: string;
}

export interface PushLocalBranchInput {
  repositoryPath: string;
  remoteName: string;
  branchName: string;
}

export interface TaskWorkspaceFileDiff {
  path: string;
  diff: GitDiffSummary;
}

export interface TaskBranchFileChange {
  /** 父仓库记录的子模块版本变更。 */
  isSubmodule?: boolean;
  path: string;
  originalPath?: string;
  changeType: GitDiffFileChangeType;
  additions: number;
  deletions: number;
}

export interface TaskBranchComparison {
  sourceBranch: string;
  taskBranch: string;
  sourceHeadSha: string;
  taskHeadSha: string;
  mergeBaseSha: string;
  ahead: number;
  behind: number;
  files: TaskBranchFileChange[];
}

export interface TaskBranchIntegrationStartResult {
  integrationPath: string;
  targetBranch: string;
  targetHeadSha: string;
  taskBranch: string;
  taskHeadSha: string;
  mode: 'merge' | 'squash';
  state: 'ready' | 'conflicted';
  resultHeadSha: string | null;
  conflictFiles: string[];
  /** 冲突是否来自来源工作区未提交草稿与任务成果的叠加。 */
  localChangesConflict?: boolean;
}

export interface TaskIntegrationConflictFile {
  path: string;
  fingerprint: string;
  base: string;
  source: string;
  task: string;
  result: string;
}

export interface FinalizedTaskBranchIntegration {
  targetBranch: string;
  targetHeadSha: string;
  resultHeadSha: string;
  remoteName: string;
  remoteHeadSha: string | null;
  localSyncStatus: 'synced' | 'pending';
  localHeadSha: string;
  localWorktreePath: string | null;
  /** 来源草稿与任务成果产生的真实冲突；为空时只表示同步完成或仍有其他阻碍。 */
  conflictFiles: string[];
}

/** 来源工作区草稿在隔离合入现场中的持久恢复信息。 */
interface TaskIntegrationLocalChangesState {
  /** 原来源工作区绝对路径，落回时必须仍绑定同一目标分支。 */
  sourceWorktreePath: string;
  /** 来源分支开始合入时的提交。 */
  targetHeadSha: string;
  /** 只包含任务分支已提交成果的合入提交。 */
  resultHeadSha: string;
  /** 以来源提交为父节点、只用于三方合并的临时快照提交。 */
  sourceSnapshotCommitSha: string;
  /** 来源工作区完整未提交内容对应的 Git 树。 */
  sourceSnapshotTreeSha: string;
  /** 来源工作区原暂存区对应的 Git 树，用于失败回滚。 */
  sourceIndexTreeSha: string;
  /** 快照时未跟踪的普通文件，用于精确清理后再落回。 */
  sourceUntrackedPaths: string[];
}

/** 来源工作区同步结果同时承载可续办的冲突文件。 */
interface TaskIntegrationLocalSync {
  /** 本地来源分支是否已经推进。 */
  localSyncStatus: 'synced' | 'pending';
  /** 本地来源分支当前提交。 */
  localHeadSha: string;
  /** 来源分支当前检出目录；未检出时为空。 */
  localWorktreePath: string | null;
  /** 隔离现场中的来源草稿冲突文件。 */
  conflictFiles: string[];
}

/** 一次来源工作区快照的 Git 对象与未跟踪文件清单。 */
interface TaskIntegrationLocalChangesSnapshot {
  /** 完整工作区内容对应的临时提交。 */
  commitSha: string;
  /** 完整工作区内容对应的树。 */
  treeSha: string;
  /** 原暂存区对应的树。 */
  indexTreeSha: string;
  /** 不受忽略规则排除的未跟踪普通文件。 */
  untrackedPaths: string[];
}

/** 每个合入 worktree 独立保存来源草稿快照，不污染业务文件。 */
const taskIntegrationLocalChangesStateName = 'zeus-local-changes.json';

export type GitFileStatusCategory = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflict' | 'other';

export interface GitFileStatus {
  /** Git 模式识别的子模块，包括新增与删除的引用。 */
  isSubmodule?: boolean;
  path: string;
  originalPath?: string;
  indexStatus: string;
  workingTreeStatus: string;
  category: GitFileStatusCategory;
}

export interface GitRecentCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  authoredAt: string;
  parentHashes: string[];
  /** Git 提交人时间，ISO 8601。 */
  committedAt?: string;
  /** Git 作者邮箱，用于作者筛选和提交详情。 */
  authorEmail?: string;
  /** 指向该提交的完整 Git 引用。 */
  refs?: string[];
}

/** 单行 Git blame 归属信息；时间使用 Git 返回的 Unix 秒级时间戳。 */
export interface GitBlameLine {
  commitHash: string;
  shortHash: string;
  author: string;
  authorTime: number;
  subject: string;
  line: number;
}

export interface GitFileBlame {
  path: string;
  lines: GitBlameLine[];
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
  integrationState?: ProjectGitIntegrationKind | null;
  /** 停在 Edit 时可 amend 的完整提交 ID。 */
  rebaseEditHead?: string;
  branch: string;
  detached: boolean;
  headTags: string[];
  headSha: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  clean: boolean;
  fileStatuses: GitFileStatus[];
  conflictFiles: string[];
  localBranches: string[];
  checkedOutBranches: string[];
  /** 仅用于展示的脱敏远端地址。 */
  remoteDetails?: Array<{ name: string; fetchUrl: string; pushUrl: string }>;
  /** 各本地分支的真实跟踪关系，用于展示和解析该分支的推送目标。 */
  branchUpstreams?: Record<string, string>;
  /** 每个已设置上游的本地分支，相对其远端跟踪分支的提交差异。 */
  branchDivergences?: Record<string, { ahead: number; behind: number }>;
  remoteBranches: string[];
  remotes: string[];
  tags: string[];
  recentRefs: ProjectGitRecentRef[];
  recentCommits: GitRecentCommit[];
  outgoingCommits: GitRecentCommit[];
  stashes: ProjectGitStashEntry[];
  diff: GitDiffSummary;
  stagedDiff: GitDiffSummary;
  unstagedDiff: GitDiffSummary;
}

/** 分支菜单只需要 HEAD 和引用；清单字段缺失表示尚未读取。 */
export type ProjectGitBranchSnapshot = Pick<ProjectGitRepositorySnapshot, 'branch' | 'detached' | 'headSha' | 'submodules'> &
  Partial<Pick<ProjectGitRepositorySnapshot, 'localBranches' | 'remoteBranches' | 'remotes' | 'checkedOutBranches' | 'headTags' | 'tags' | 'recentRefs'>>;

/** 分支选择沿用项目工作台的仓库身份和相对位置。 */
export interface ProjectGitBranchRepository {
  id: string;
  name: string;
  relativePath: string;
  snapshot: ProjectGitBranchSnapshot;
}

/** 当前分支与展开后的清单使用同一份仓库范围。 */
export interface ProjectGitBranchSelection {
  projectId: string;
  repositories: ProjectGitBranchRepository[];
}

/** Git 操作暂停时，决定继续、跳过和终止所用的 Git 子命令。 */
export type ProjectGitIntegrationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

export type ProjectGitAction =
  | { type: 'discard'; paths: string[] }
  /** 回滚所选文件的暂存与未暂存修改；未跟踪文件不参与。 */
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
  /** 更新明确指向的本地分支，当前分支沿用工作区更新策略。 */
  | { type: 'update_branch'; branchName: string; strategy: 'merge' | 'rebase' }
  | { type: 'checkout'; branchName: string; smart?: boolean }
  /** 签出所选分支并变基到用户选择操作时的 HEAD。baseRef 用于新建远端跟踪分支。 */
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
  /** 交互入口可固定用户确认的当前分支和 HEAD。 */
  | { type: 'rebase'; branchName: string; expectedBranch?: string; expectedHeadSha?: string }
  | { type: 'stash'; message?: string; includeUntracked?: boolean; keepIndex?: boolean }
  | { type: 'apply_stash'; stashRef: string; pop?: boolean }
  | { type: 'drop_stash'; stashRef: string }
  /** 对已确认的历史版本执行整仓或单文件操作。 */
  | ProjectGitHistoryAction
  /** Shelf 使用单独引用，避免和 Git Stash 的栈互相影响。 */
  | { type: 'shelve'; message: string; paths?: string[] }
  /** 仅在所有选中文件成功恢复之后移除 Shelf 中相应文件。 */
  | { type: 'unshelve'; shelfRef: string; revision: string; paths?: string[]; remove?: boolean }
  | { type: 'delete_shelf'; shelfRef: string; revision: string }
  | { type: 'continue_integration' | 'abort_integration' | 'skip_integration'; kind: ProjectGitIntegrationKind };

/** 交互式变基编辑的白名单行，完整哈希由原计划提供。 */
export interface GitRebasePlanEntry {
  revision: string;
  action: 'pick' | 'edit' | 'reword' | 'squash' | 'fixup' | 'drop';
  /** Reword 的完整正文，允许多行。 */
  message?: string;
}

/** 历史写操作携带用户确认时的当前分支与固定 HEAD。 */
export type ProjectGitHistoryAction = {
  type: 'history_edit';
  operation: 'reset' | 'undo' | 'message' | 'fixup' | 'squash' | 'drop' | 'interactive' | 'push' | 'revert_file' | 'amend_rebase';
  revision: string;
  expectedBranch: string;
  expectedHeadSha: string;
  mode?: 'soft' | 'mixed' | 'hard' | 'keep';
  message?: string;
  plan?: GitRebasePlanEntry[];
  remote?: string;
  targetBranch?: string;
  /** 新入口批量回滚，历史命令的单路径仍可读取。 */
  paths?: string[];
  path?: string;
};

export interface ProjectGitActionResult extends GitRunnerResult {
  action: ProjectGitAction['type'];
  outcome: 'completed' | 'conflict';
  branch: string;
  headSha: string;
  conflictFiles: string[];
  /** Update Info 使用锁内实际更新范围，未签出分支不借用当前 HEAD。 */
  updateRange?: { before: string; after: string };
}

/** 进程实际工作目录和命令发起时间，时间单位是 Unix 毫秒。 */
export interface ProjectGitConsoleStart {
  cwd: string;
  startedAt: number;
}

/** 进程输出按接收次序保存，标准输出和错误输出保留各自颜色。 */
export interface ProjectGitConsoleOutput {
  at: number;
  stream: 'stdout' | 'stderr';
  text: string;
}

/** 先记录命令开始，返回的回调将对应输出写回同一条记录。 */
export type ProjectGitCommandObserver = (command: string, start: ProjectGitConsoleStart) => Promise<void | ((output: ProjectGitConsoleOutput[], truncated: boolean) => Promise<void>)>;

/** 桌面控制台只接收操作展示信息，不携带完整仓库快照。 */
export interface ProjectGitOperationRecord {
  /** 耐久命令身份，用于合并刷新结果和去重。 */
  id: string;
  /** 当前项目内的稳定仓库身份。 */
  repositoryId: string;
  /** 仓库名称来自当前项目发现结果。 */
  repositoryName: string;
  /** 历史记录未保存动作时保持未知，不从输出猜测。 */
  action: string | null;
  /** 开始接纳操作的真实时间，亦为历史排序时间。 */
  startedAt: string;
  /** 保存操作终态的真实时间，控制台据此放置错误和取消信息。 */
  updatedAt?: string;
  /** 终态耗时；仍在执行时不展示虚假的固定耗时。 */
  durationMs: number | null;
  /** 忠实区分确定结果、写前失败与写出后未知。 */
  status: 'running' | 'completed' | 'paused' | 'conflict' | 'blocked' | 'failed_before_write' | 'unknown_after_write' | 'recorded';
  /** 原有脱敏输出或账本保留的错误摘要。 */
  output: string;
  /** 账本记录的标准输出与错误输出，旧记录可能只有合并文本。 */
  stdout?: string;
  stderr?: string;
  /** 实际调用的 Git 命令；旧账本未保存时保持空值。 */
  commands: string[] | null;
  /** 新记录与 commands 按位置对应，历史字符串继续正常显示。 */
  commandDetails?: Array<(ProjectGitConsoleStart & { output?: ProjectGitConsoleOutput[]; truncated?: boolean }) | null>;
  /** 明示历史信息缺失和本页输出的展示上限。 */
  limitations: Array<'action_unavailable' | 'output_not_saved' | 'output_truncated' | 'commands_not_saved' | 'commands_truncated'>;
}

/** 控制台历史页固定 50 条，计数始终代表整个项目的历史总量。 */
export interface ProjectGitOperationPage {
  /** 本页按时间和命令身份倒序排列。 */
  items: ProjectGitOperationRecord[];
  /** 当前查询范围内的真实记录总数。 */
  total: number;
  /** 服务端生成的不透明分页位置，空值表示已到末尾。 */
  nextCursor: string | null;
}

export interface ProjectGitCommitDetail {
  commit: GitRecentCommit;
  body: string;
  parentHashes: string[];
  files: Array<{ path: string; additions: number; deletions: number }>;
  diff: GitDiffSummary;
  /** 含有该提交的本地与远端跟踪分支。 */
  containingBranches?: string[];
}

/** 推送预览只接受分支与已配置远端，不接受本机路径或任意 Git 参数。 */
export interface ProjectGitPushPreviewInput {
  /** 要推送的本地分支。 */
  sourceBranch: string;
  /** 推送到所选提交时，固定来源分支历史中的提交 ID。 */
  sourceRevision?: string;
  /** 仓库已配置的远端名称。 */
  remote: string;
  /** 远端目标分支，不含远端前缀。 */
  targetBranch: string;
  /** 提交列表的分页位置，默认从头读取。 */
  offset?: number;
}

/** 预览依据本地远端跟踪记录；不会抓取远端或改变工作区。 */
export interface ProjectGitPushPreview {
  /** 本次读取固定的来源提交，供分页一致性核对。 */
  sourceHeadSha: string;
  /** 本地记录的目标提交；空值表示本地没有该目标记录。 */
  targetHeadSha: string | null;
  /** 来源分支中尚未包含在目标记录内的提交。 */
  commits: GitRecentCommit[];
  /** 待推送提交总数，不受分页上限影响。 */
  total: number;
  /** 目标记录中尚未包含在来源分支内的提交数。 */
  behind: number;
  /** 是否还有下一页提交。 */
  hasMore: boolean;
  /** 第一页携带整个范围的净差异；后续页不重复读取补丁。 */
  diff: GitDiffSummary | null;
}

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
  /** Git 的 160000 模式表示子模块引用，不是普通文件。 */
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

/** HEAD 同时保留分支名和提交身份，允许首次提交前的本地分支。 */
async function readGitRepositoryHead(cwd: string): Promise<Pick<GitRepositoryContext, 'branch' | 'detached' | 'headSha'>> {
  const [branch, headSha] = await Promise.all([requireGitStdout(cwd, ['branch', '--show-current']), readGitStdout(cwd, ['rev-parse', '--verify', 'HEAD'])]);
  return { branch: branch || 'detached', detached: !branch, headSha };
}

/** 读取仓库登记的工作树及其可用状态，供分支选择和目录归属校验共用。 */
export async function getGitWorktrees(cwd: string): Promise<GitWorktreeEntry[]> {
  return parseGitWorktreeList(await requireGitStdout(cwd, ['worktree', 'list', '--porcelain']));
}

/** 按命名空间提取分支名。菜单传入严格读取，以便报告并重试失败。 */
async function readGitRepositoryReferences(cwd: string, readReferences = readGitStdout): Promise<Pick<GitRepositoryContext, 'localBranches' | 'remoteBranches' | 'remotes' | 'worktrees'>> {
  const [local, remote, remotes, worktrees] = await Promise.all([
    readReferences(cwd, ['for-each-ref', '--format=%(refname)', 'refs/heads']),
    readReferences(cwd, ['for-each-ref', '--format=%(refname)', 'refs/remotes']),
    readReferences(cwd, ['remote']),
    getGitWorktrees(cwd),
  ]);
  return {
    localBranches: splitLines(local).map((ref) => ref.slice('refs/heads/'.length)),
    remoteBranches: splitLines(remote)
      .filter((ref) => !ref.endsWith('/HEAD'))
      .map((ref) => ref.slice('refs/remotes/'.length)),
    remotes: splitLines(remotes),
    worktrees,
  };
}

/** 读取仓库、分支和 worktree 身份；该快照不修改 refs 或工作区。 */
export async function getGitRepositoryContext(cwd: string): Promise<GitRepositoryContext> {
  try {
    const topLevel = await requireGitStdout(cwd, ['rev-parse', '--show-toplevel']);
    const [head, references] = await Promise.all([readGitRepositoryHead(topLevel), readGitRepositoryReferences(topLevel)]);
    return { isRepository: true, topLevel, ...head, ...references };
  } catch {
    return { isRepository: false, topLevel: '', branch: '', detached: false, headSha: '', localBranches: [], remoteBranches: [], remotes: [], worktrees: [] };
  }
}

/** 新对话首读 HEAD；只有展开菜单才读取本机分支引用和检出约束。 */
export async function getProjectGitBranchSnapshot(cwd: string, includeReferences: boolean): Promise<ProjectGitBranchSnapshot> {
  const topLevel = await requireGitStdout(cwd, ['rev-parse', '--show-toplevel']);
  if (canonicalFilesystemPath(topLevel) !== canonicalFilesystemPath(cwd)) throw new Error(`无法读取 Git 仓库 ${cwd}，请检查目录权限和仓库状态。`);
  if (!includeReferences) return readGitRepositoryHead(topLevel);
  const [head, { worktrees, ...references }, submodules] = await Promise.all([readGitRepositoryHead(topLevel), readGitRepositoryReferences(topLevel, requireGitStdout), readRegisteredSubmodules(topLevel)]);
  return { ...head, ...references, submodules, checkedOutBranches: worktrees.flatMap((worktree) => (worktree.branch ? [worktree.branch] : [])) };
}

/** 解析全部 worktree 共用的 Git 目录；真实路径统一系统路径别名，读取失败不生成虚假身份。 */
export async function getGitCommonDirectory(cwd: string): Promise<string> {
  return realpath(await requireGitStdout(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
}

/** 在处于游离 HEAD 的工作树原地切出本地分支，保留全部未提交改动。 */
export async function createTaskBranchAtDetachedWorktree(worktreePath: string, branchName: string): Promise<{ branchName: string; headSha: string }> {
  const branch = await assertGitBranchFormat(worktreePath, branchName, 'task branch');
  const [resolvedPath, context] = await Promise.all([realpath(worktreePath), getGitRepositoryContext(worktreePath)]);
  if (!context.isRepository || !context.detached || (await realpath(context.topLevel)) !== resolvedPath) {
    throw gitCoreError('ZEUS_TASK_WORKTREE_CHANGED', '当前工作树未处于游离 HEAD 状态，无法切出任务分支。');
  }
  if (!context.headSha) {
    throw gitCoreError('ZEUS_TASK_WORKTREE_UNAVAILABLE', '当前游离工作树缺少提交起点，无法切出任务分支。');
  }
  if (context.localBranches.includes(branch)) {
    throw gitCoreError('ZEUS_TASK_BRANCH_ALREADY_EXISTS', `仓库已存在同名本地分支 ${branch}，请先核对其归属。`);
  }
  if ((await getGitStatus(worktreePath)).conflictFiles.length > 0) {
    throw gitCoreError('ZEUS_GIT_CHECKOUT_CONFLICTED', '当前游离工作树存在未解决冲突，请先处理后再切出任务分支。');
  }
  await runGit(worktreePath, ['switch', '-c', branch]);
  return { branchName: branch, headSha: context.headSha };
}

/**
 * 在项目容器内发现独立 Git 仓库目录；同仓库优先保留较浅路径，只返回候选，不替用户登记仓库。
 * 扫描跳过依赖、构建产物和 Zeus 自己的 worktree 根，避免把缓存仓库误纳入项目。
 * 目录或仓库不可读时抛出错误；只读调用方可收集 Git 路径已不存在的工作树。
 */
export async function discoverGitRepositoryRoots(
  containerPath: string,
  maxDepth = 6,
  signal?: AbortSignal,
  onDanglingWorktree?: (relativePath: string) => void,
): Promise<Array<Pick<DiscoveredGitRepository, 'name' | 'relativePath' | 'localPath'>>> {
  /** 拒绝把文件系统根目录作为项目递归发现范围。 */
  const containerRoot = canonicalFilesystemPath(containerPath);
  if (dirname(containerRoot) === containerRoot) throw new Error('请选择实际项目目录，不能在文件系统根目录发现仓库。');
  const candidates: string[] = [];
  const seen = new Set<string>();
  const skippedDirectories = new Set(['.git', '.tmp', '.zeus-worktrees', 'node_modules', 'dist', 'build', 'target', '.next', '.turbo', '.cache']);

  let currentLevel = [containerRoot];
  for (let depth = 0; depth <= maxDepth && currentLevel.length > 0; depth += 1) {
    const nested = await mapWithConcurrency(currentLevel, 8, async (directoryPath) => {
      signal?.throwIfAborted();
      try {
        const [gitMarker, entries] = await Promise.all([
          lstat(join(directoryPath, '.git')).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null;
            throw error;
          }),
          readdir(directoryPath, { withFileTypes: true }),
        ]);
        if (gitMarker?.isDirectory() || gitMarker?.isFile()) {
          const repositoryRoot = canonicalFilesystemPath(directoryPath);
          if (!seen.has(repositoryRoot)) {
            seen.add(repositoryRoot);
            candidates.push(repositoryRoot);
          }
        }
        if (depth === maxDepth) return [];
        return entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && !skippedDirectories.has(entry.name)).map((entry) => join(directoryPath, entry.name));
      } catch (error) {
        /** 权限错误码放在消息开头，跨进程丢失错误属性后仍能显示明确原因。 */
        const permissionCode = error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM') ? `${error.code}: ` : '';
        throw new Error(`${permissionCode}无法完整读取项目目录 ${directoryPath}：${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
    });
    currentLevel = nested.flat();
  }
  /** 先按深度和路径固定顺序，使主目录优先于嵌套工作树，结果不受并发读取顺序影响。 */
  const identities = (
    await mapWithConcurrency(
      candidates.sort((left, right) => left.split(sep).length - right.split(sep).length || left.localeCompare(right)),
      4,
      async (localPath) => {
        signal?.throwIfAborted();
        try {
          return { localPath, commonDirectory: await getGitCommonDirectory(localPath) };
        } catch (cause) {
          /** 相对路径在诊断脱敏后仍能标识失败的仓库。 */
          const repository = relative(containerRoot, localPath).split(sep).join('/') || '.';
          if (onDanglingWorktree && (await hasMissingGitFileTarget(localPath))) {
            onDanglingWorktree(repository);
            return null;
          }
          const reason = cause instanceof Error ? cause.message.trim() : String(cause);
          throw Object.assign(new Error(`无法读取仓库 ${repository} 的 Git 公共目录：${reason}`, { cause }), { code: (cause as NodeJS.ErrnoException | null)?.code });
        }
      },
    )
  ).filter((identity) => identity !== null);
  /** 同一公共 Git 目录只占一个项目仓库身份。 */
  const commonDirectories = new Set<string>();
  /** 重复工作树内的子仓库属于那份副本，不扩展当前项目的仓库范围。 */
  const excludedWorktrees: string[] = [];
  /** 独立子仓库拥有不同的公共 Git 目录，继续保留。 */
  const independentCandidates = identities.filter(({ localPath, commonDirectory }) => {
    if (excludedWorktrees.some((worktree) => isPathInside(worktree, localPath))) return false;
    if (commonDirectories.has(commonDirectory)) {
      excludedWorktrees.push(localPath);
      return false;
    }
    commonDirectories.add(commonDirectory);
    return true;
  });
  return independentCandidates
    .flatMap(({ localPath }) => {
      const repositoryRelativePath = relative(containerRoot, localPath);
      if (repositoryRelativePath === '..' || repositoryRelativePath.startsWith(`..${sep}`) || isAbsolute(repositoryRelativePath)) return [];
      return [
        {
          name: basename(localPath),
          relativePath: repositoryRelativePath ? repositoryRelativePath.split(sep).join('/') : '.',
          localPath,
        },
      ];
    })
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

/** 只识别普通 Git 指针文件明确指向不存在的目录；权限或 I/O 错误沿用原失败。 */
async function hasMissingGitFileTarget(localPath: string): Promise<boolean> {
  try {
    const marker = join(localPath, '.git');
    const stat = await lstat(marker);
    if (!stat.isFile() || stat.size > 32_768) return false;
    const gitDir = /^gitdir: ([^\r\n]+)(?:\r?\n)?$/u.exec(await readFile(marker, 'utf8'))?.[1];
    if (!gitDir) return false;
    return realpath(resolve(localPath, gitDir)).then(
      () => false,
      (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
    );
  } catch {
    return false;
  }
}

/** 完整仓库发现为需要工作区状态的调用者补齐分支和未提交更改。 */
export async function discoverGitRepositories(containerPath: string, maxDepth = 6, signal?: AbortSignal, onDanglingWorktree?: (relativePath: string) => void): Promise<DiscoveredGitRepository[]> {
  return mapWithConcurrency(await discoverGitRepositoryRoots(containerPath, maxDepth, signal, onDanglingWorktree), 4, async (repository) => {
    signal?.throwIfAborted();
    const { localPath } = repository;
    const [context, clean] = await Promise.all([getGitRepositoryContext(localPath), getGitWorktreeClean(localPath)]);
    if (!context.isRepository || canonicalFilesystemPath(context.topLevel) !== localPath) throw new Error(`无法读取 Git 仓库 ${localPath}，请检查目录权限和仓库状态。`);
    return {
      ...repository,
      branch: context.branch,
      headSha: context.headSha,
      clean,
      localBranches: context.localBranches,
      remotes: context.remotes,
      context,
    };
  });
}

async function mapWithConcurrency<Input, Output>(items: Input[], concurrency: number, operation: (item: Input, index: number) => Promise<Output>): Promise<Output[]> {
  const results = new Array<Output>(items.length);
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await operation(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, () => worker()));
  return results;
}

/** 为一次任务推送生成共同根目录；逐仓 worktree 会按原相对路径放在该根目录内。 */
export function buildTaskEnvironmentRootPath(projectContainerPath: string, projectSlug: string, taskCode: string, pushId: string): string {
  const containerRoot = resolve(projectContainerPath);
  const root = join(dirname(containerRoot), '.zeus-worktrees');
  const safeProject = safePathSegment(projectSlug || basename(containerRoot));
  const safeTask = safePathSegment(taskCode);
  const safePush = safePathSegment(pushId).slice(-20) || 'push';
  return join(root, safeProject, safePush, safeTask);
}

/** 从任务编码、名称和开发线序号生成可读分支；调用方可用只读占用查询跳过已有名称。 */
export function buildTaskBranchName(taskCode: string, taskTitle: string, sequence: number, branchPrefix = defaultTaskBranchPrefix, isUnavailable?: (branchName: string) => boolean): string {
  /** 非拉丁名称使用固定可读短名，任务编码和开发线序号继续区分分支。 */
  const slug =
    taskTitle
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-+|-+$/gu, '')
      .slice(0, 36) || 'task';
  /** 同一任务的候选名称只递增开发线序号，不改写任何已有分支。 */
  const prefix = `${buildTaskBranchPrefix(taskCode, branchPrefix)}${slug}-`;
  /** 从调用方建议的下一条开发线开始查找。 */
  let candidateSequence = Math.max(1, Math.trunc(sequence));
  /** 最终合法性和创建时占用仍由 Git 校验。 */
  let branchName = `${prefix}${String(candidateSequence).padStart(2, '0')}`;
  while (isUnavailable?.(branchName)) branchName = `${prefix}${String(++candidateSequence).padStart(2, '0')}`;
  return branchName;
}

/** 用任务编码限定可接管的既有本地任务分支，避免把其他任务分支登记到当前任务。 */
export function buildTaskBranchPrefix(taskCode: string, branchPrefix = defaultTaskBranchPrefix): string {
  /** 调用方只应传入设置层已校验的值；这里仍失败关闭，避免生成无命名空间的分支。 */
  const normalizedPrefix = normalizeTaskBranchPrefix(branchPrefix);
  if (!normalizedPrefix) throw gitCoreError('ZEUS_TASK_BRANCH_PREFIX_INVALID', 'Task branch prefix is invalid.');
  /** 任务编码继续使用既有清洗规则，避免外部任务系统字符污染分支路径。 */
  const normalizedCode =
    taskCode
      .trim()
      .replace(/[^A-Za-z0-9._-]+/gu, '-')
      .replace(/^-+|-+$/gu, '') || 'TASK';
  return `${normalizedPrefix}/${normalizedCode}-`;
}

/** 使用 Git 自己的规则校验分支名，避免复制一份会漂移的手写正则。 */
export async function assertValidGitBranchName(cwd: string, branchName: string, branchPrefix: string | null = defaultTaskBranchPrefix): Promise<string> {
  const normalized = branchName.trim();
  if (branchPrefix !== null) {
    /** 前缀校验与自动命名共用规范化规则，避免两条路径接受范围不同。 */
    const normalizedPrefix = normalizeTaskBranchPrefix(branchPrefix);
    if (!normalizedPrefix) throw gitCoreError('ZEUS_TASK_BRANCH_PREFIX_INVALID', 'Task branch prefix is invalid.');
    if (!normalized.startsWith(`${normalizedPrefix}/`) || normalized.length <= normalizedPrefix.length + 1) {
      throw gitCoreError('ZEUS_TASK_BRANCH_PREFIX_REQUIRED', `Task branches must use the ${normalizedPrefix}/ prefix.`);
    }
  }
  try {
    return await assertGitBranchFormat(cwd, normalized, 'task branch');
  } catch {
    throw gitCoreError('ZEUS_TASK_BRANCH_INVALID', `Invalid task branch name: ${normalized}`);
  }
}

/** 读取创建分支时记录的来源；缺项表示历史未记录，不以 upstream 或当前项目分支推测。 */
export async function readGitBranchSource(cwd: string, branchName: string): Promise<string | null> {
  /** 使用本地分支配置，避免用户全局配置混入工作树来源。 */
  const branch = await assertGitBranchFormat(cwd, branchName, 'branch');
  try {
    /** Git 未找到配置时退出码为 1，其余错误继续交给调用方呈现。 */
    const result = await execFileAsync('git', ['config', '--local', '--get', `branch.${branch}.zeus-source-branch`], { cwd, timeout: 15_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
    return result.stdout.trim() || null;
  } catch (error) {
    if ((error as { code?: number }).code === 1) return null;
    throw error;
  }
}

/** 新建独立会话分支时保存已核验的来源引用；分支重命名和删除沿用 Git 的配置生命周期。 */
export async function recordGitBranchSource(cwd: string, branchName: string, sourceBranch: string, sourceHeadSha?: string): Promise<void> {
  /** 来源可以是本地分支名或包含 remote 名称的远端跟踪分支名。 */
  const branch = await assertGitBranchFormat(cwd, branchName, 'branch');
  const source = await assertGitBranchFormat(cwd, sourceBranch, 'source branch');
  await runGit(cwd, ['config', '--local', '--replace-all', `branch.${branch}.zeus-source-branch`, source]);
  if (sourceHeadSha) await recordGitBranchSourceHead(cwd, branch, sourceHeadSha);
}

/** 创建日志同时记录固定起点和 Git 收到的引用。HEAD 与提交号只证明起点。 */
export async function readGitBranchCreation(cwd: string, branchName: string): Promise<{ headSha: string; sourceRef: string } | null> {
  const branch = await assertGitBranchFormat(cwd, branchName, 'branch');
  const reflog = await requireGitStdout(cwd, ['reflog', 'show', '--format=%H%x09%gs', localBranchRef(branch)]);
  const creation = splitLines(reflog)
    .map((line) => /^([a-f0-9]+)\tbranch: Created from (.+)$/u.exec(line))
    .find(Boolean);
  return creation ? { headSha: creation[1]!, sourceRef: creation[2]! } : null;
}

/** 读取固定分支起点；历史分支只采用明确的创建记录，不以移动的上游推测。 */
export async function readGitBranchSourceHead(cwd: string, branchName: string): Promise<string | null> {
  /** 分支名先经 Git 校验，再用于配置键和完整引用。 */
  const branch = await assertGitBranchFormat(cwd, branchName, 'branch');
  try {
    /** 本地配置随分支重命名和删除，不受全局 Git 配置影响。 */
    const result = await execFileAsync('git', ['config', '--local', '--get', `branch.${branch}.zeus-source-head`], { cwd, timeout: 15_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
    return await resolveCommit(cwd, result.stdout.trim());
  } catch (error) {
    if ((error as { code?: number }).code !== 1) throw error;
  }
  const creation = await readGitBranchCreation(cwd, branch);
  return creation ? resolveCommit(cwd, creation.headSha) : null;
}

/** 创建分支时保存固定提交，后续推送和合入不会移动成果比较起点。 */
async function recordGitBranchSourceHead(cwd: string, branchName: string, sourceHeadSha: string): Promise<void> {
  const branch = await assertGitBranchFormat(cwd, branchName, 'branch');
  const head = await resolveCommit(cwd, sourceHeadSha);
  await runGit(cwd, ['config', '--local', '--replace-all', `branch.${branch}.zeus-source-head`, head]);
}

/**
 * 创建或恢复任务 worktree。已注册的同名分支 worktree 会直接复用，
 * 从而保证一个任务开发分支同时只有一个物理写工作区。
 */
export async function prepareTaskWorktree(input: PrepareTaskWorktreeInput): Promise<PreparedTaskWorktree> {
  const context = input.repositoryContext ?? (await getGitRepositoryContext(input.repositoryPath));
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  const branchName = await assertValidGitBranchName(context.topLevel, input.branchName, input.branchPrefix === undefined ? defaultTaskBranchPrefix : input.branchPrefix);
  /** unborn 来源只有分支名而没有引用；它仍是可用的本地开发起点。 */
  const sourceUnborn =
    input.sourceKind !== 'remote' && !context.detached && !context.headSha && (input.sourceRef.trim() === context.branch || (input.existingBranch && !input.sourceRef.trim() && input.sourceBranch?.trim() === context.branch));
  const registered = context.worktrees.find((entry) => entry.branch === branchName);
  if (registered) {
    if (!input.existingBranch) {
      throw gitCoreError('ZEUS_TASK_BRANCH_ALREADY_EXISTS', `Task branch already has a registered worktree: ${branchName}`);
    }
    /** orphan 任务分支在首次提交前没有 refs/heads 引用，登记的 worktree 才是其稳定身份。 */
    const headSha = (await readCommitIfPresent(registered.path, 'HEAD')) ?? '';
    return {
      topLevel: context.topLevel,
      worktreePath: registered.path,
      branchName,
      sourceBranch: input.sourceBranch?.trim() || input.sourceRef.trim() || context.branch,
      sourceHeadSha: input.sourceRef.trim(),
      headSha,
      reused: true,
      localChangesApplied: false,
    };
  }
  // 新建工作区按调用方选中的本机可用引用冻结精确提交；恢复只接受持久化对象 ID。
  const adoptLocalBranch = input.existingBranch && input.sourceKind === 'local';
  const sourceRef = sourceUnborn ? context.branch : input.existingBranch && !adoptLocalBranch ? requireGitObjectId(input.sourceRef, 'source commit') : input.sourceRef.trim();
  const sourceBranch = sourceUnborn
    ? await assertGitBranchFormat(context.topLevel, input.sourceBranch?.trim() || context.branch, 'source branch')
    : adoptLocalBranch
      ? await assertNamedBranchExists(context.topLevel, sourceRef, 'task branch')
      : input.existingBranch
        ? input.sourceBranch?.trim() || sourceRef
        : input.sourceKind === 'remote'
          ? await assertRemoteBranchExists(context.topLevel, sourceRef, input.sourceBranch)
          : await assertNamedBranchExists(context.topLevel, sourceRef, 'source branch');
  const sourceHeadSha = sourceUnborn ? '' : await resolveCommit(context.topLevel, input.existingBranch && !adoptLocalBranch ? sourceRef : input.sourceKind === 'remote' ? `refs/remotes/${sourceRef}` : localBranchRef(sourceRef));

  const worktreePath = input.worktreePath ? resolve(input.worktreePath) : buildTaskWorktreePath(context.topLevel, input.projectSlug, input.taskCode, input.workspaceId);
  /** 先识别原目录；任何读取失败都不能当成目录不存在。 */
  const existingPath = await lstat(worktreePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  /** 仅普通非空目录可能属于失败回收的残留；符号链接和文件始终拒绝接管。 */
  const occupiedDirectory = existingPath?.isDirectory() && (await readdir(worktreePath)).length > 0;
  if (occupiedDirectory && input.adoptUnregisteredDirectory && !input.existingBranch) {
    return adoptTaskDirectory(context, worktreePath, branchName, sourceBranch, sourceHeadSha, input.adoptUnregisteredDirectory.nestedPaths);
  }
  /** 包括嵌套仓库在内，任何 Git 身份都不能随回收残留移动；递归读取不跟随符号链接。 */
  const containsGitIdentity = occupiedDirectory && input.existingBranch && input.preserveUnregisteredDirectory && (await readdir(worktreePath, { recursive: true, withFileTypes: true })).some((entry) => entry.name === '.git');
  /** Git 仍登记该路径时，即使标记文件丢失，也不能移动另一个分支或游离工作区。 */
  const pathRegistered = context.worktrees.some((entry) => canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(worktreePath));
  if (existingPath && (!existingPath.isDirectory() || (occupiedDirectory && (!input.existingBranch || !input.preserveUnregisteredDirectory || containsGitIdentity || pathRegistered)))) {
    throw gitCoreError('ZEUS_TASK_WORKTREE_PATH_OCCUPIED', `任务工作目录已有内容，且未登记为所需分支的工作区；已保留原文件：${worktreePath}`);
  }
  await mkdir(dirname(worktreePath), { recursive: true });
  const localBranchExists = context.localBranches.includes(branchName);
  if (localBranchExists && !input.existingBranch) {
    throw gitCoreError('ZEUS_TASK_BRANCH_ALREADY_EXISTS', `Task branch already exists locally: ${branchName}`);
  }
  /** 只有 Git 确认创建成功后，才拥有失败回滚时清理该目录的权限。 */
  let worktreeCreated = false;
  /** 保留目录位于任务环境外，后续回收环境或创建失败回滚都不会删除它。 */
  let preservedDirectory: string | undefined;
  try {
    if (occupiedDirectory) {
      // 分支不可恢复时不移动原文件；只使用本机已有的任务分支或记录的远端引用。
      if (!localBranchExists && !context.remoteBranches.includes(input.existingRemoteRef?.trim() ?? '')) {
        throw gitCoreError('ZEUS_TASK_BRANCH_NOT_FOUND', `Existing task branch is not available locally or on its recorded remote: ${branchName}`);
      }
      /** 在仓库旁的独立保留区创建唯一目录，不覆盖任何旧备份。 */
      const preservationRoot = join(dirname(context.topLevel), '.zeus-preserved-worktrees');
      await mkdir(preservationRoot, { recursive: true });
      /** 原目录整体移动，保留文件、权限、符号链接和未提交内容。 */
      const preservedPath = join(await mkdtemp(join(preservationRoot, `${safePathSegment(input.taskCode)}-`)), basename(worktreePath));
      await rename(worktreePath, preservedPath);
      preservedDirectory = preservedPath;
    }
    if (input.existingBranch) {
      if (localBranchExists) {
        await runGit(context.topLevel, ['worktree', 'add', worktreePath, branchName]);
      } else if (sourceUnborn) {
        await createUnbornTaskWorktree(context.topLevel, worktreePath, branchName);
      } else {
        const remoteRef = input.existingRemoteRef?.trim() ?? '';
        if (!remoteRef || !context.remoteBranches.includes(remoteRef)) {
          throw gitCoreError('ZEUS_TASK_BRANCH_NOT_FOUND', `Existing task branch is not available locally or on its recorded remote: ${branchName}`);
        }
        await runGit(context.topLevel, ['worktree', 'add', '-b', branchName, worktreePath, remoteRef]);
      }
    } else if (sourceUnborn) {
      await createUnbornTaskWorktree(context.topLevel, worktreePath, branchName);
    } else {
      await runGit(context.topLevel, ['worktree', 'add', '-b', branchName, worktreePath, sourceHeadSha]);
    }
    worktreeCreated = true;
    /** 空仓库的全部项目文件都是来源内容，不能再要求用户额外勾选“未提交修改”。 */
    const localChangesApplied = (sourceUnborn || input.includeLocalChanges === true) && (!input.existingBranch || sourceUnborn) ? await applyLocalChangesToTaskWorktree(context.topLevel, worktreePath, input.ignoredPaths) : false;
    const headSha = (await readCommitIfPresent(worktreePath, 'HEAD')) ?? '';
    return {
      topLevel: context.topLevel,
      worktreePath,
      branchName,
      sourceBranch,
      sourceHeadSha,
      headSha,
      reused: false,
      localChangesApplied,
      ...(preservedDirectory ? { preservedDirectory } : {}),
    };
  } catch (error) {
    if (worktreeCreated) await cleanupPreparedTaskWorktree({ repositoryPath: context.topLevel, worktreePath, branchName, removeBranch: !input.existingBranch }).catch(() => undefined);
    if (preservedDirectory) throw new Error(`任务工作区恢复未完成；原目录保留在 ${preservedDirectory}。${commandFailureDetail(error)}`, { cause: error });
    throw error;
  }
}

/** 为已有普通目录挂接独立工作区；只新增 .git 和索引，不检出或覆盖任何业务文件。 */
async function adoptTaskDirectory(context: GitRepositoryContext, worktreePath: string, branchName: string, sourceBranch: string, sourceHeadSha: string, nestedPaths: string[]): Promise<PreparedTaskWorktree> {
  if (
    context.worktrees.some((entry) => canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(worktreePath)) ||
    (await readdir(worktreePath, { recursive: true, withFileTypes: true })).some((entry) => entry.name === '.git' && !nestedPaths.some((path) => resolve(worktreePath, requireSafeWorkspacePath(path)) === resolve(entry.parentPath)))
  ) {
    throw gitCoreError('ZEUS_TASK_WORKTREE_PATH_OCCUPIED', '任务目录已包含 Git 身份，不能作为普通目录补入。');
  }
  /** 临时工作区只建立 Git 元数据，最终目录中的代码始终留在原处。 */
  const temporaryPath = await mkdtemp(join(dirname(worktreePath), '.zeus-attach-'));
  /** 挂接后失败必须保留现场，不能用通用回滚删除用户目录或分支。 */
  let attached = false;
  /** 只清理本次确实创建的 Git 登记，禁止误删已有同名分支。 */
  let created = false;
  try {
    if (sourceHeadSha) await runGit(context.topLevel, ['worktree', 'add', '--no-checkout', '-b', branchName, temporaryPath, sourceHeadSha]);
    else await createUnbornTaskWorktree(context.topLevel, temporaryPath, branchName);
    created = true;
    if (sourceHeadSha) await runGit(temporaryPath, ['read-tree', 'HEAD']);
    await copyFile(join(temporaryPath, '.git'), join(worktreePath, '.git'), constants.COPYFILE_EXCL);
    attached = true;
    await runGit(context.topLevel, ['worktree', 'repair', worktreePath]);
    await rm(temporaryPath, { recursive: true, force: true });
    return { topLevel: context.topLevel, worktreePath, branchName, sourceBranch, sourceHeadSha, headSha: sourceHeadSha, reused: false, localChangesApplied: false };
  } catch (error) {
    if (attached) throw new Error(`任务目录的原文件已保留；Git 挂接尚未确认完成，请检查 ${worktreePath} 和 ${temporaryPath}。${commandFailureDetail(error)}`, { cause: error });
    if (created) await cleanupPreparedTaskWorktree({ repositoryPath: context.topLevel, worktreePath: temporaryPath, branchName, removeBranch: true });
    else await rm(temporaryPath, { recursive: true, force: true });
    throw error;
  }
}

/**
 * 与 Codex 托管 worktree 一致，把来源工作目录的 staged、unstaged、未跟踪文件和
 * `.worktreeinclude` 命中的忽略文件应用到新任务工作区。来源合入快照可关闭忽略文件复制，
 * 因为目标分支推进不会改写它们。任一步失败都会由调用方回收。
 */
async function applyLocalChangesToTaskWorktree(sourcePath: string, targetPath: string, ignoredPaths: string[] = [], includeConfiguredIgnored = true): Promise<boolean> {
  const ignored = ignoredPaths.map((path) => requireSafeWorkspacePath(path));
  const pathspec = ['.', ...ignored.flatMap((path) => [`:(exclude)${path}`, `:(exclude)${path}/**`])];
  const stagedPatch = await readGitDiffAllowChanges(sourcePath, ['diff', '--cached', '--binary', '--', ...pathspec]);
  const unstagedPatch = await readGitDiffAllowChanges(sourcePath, ['diff', '--binary', '--', ...pathspec]);
  const untracked = splitNullRecords((await runGit(sourcePath, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...pathspec])).stdout);
  const includeFile = join(sourcePath, '.worktreeinclude');
  const includeExists = await lstat(includeFile)
    .then((entry) => entry.isFile())
    .catch(() => false);
  const includedIgnored = includeConfiguredIgnored && includeExists ? splitNullRecords((await runGit(sourcePath, ['ls-files', '--others', '--ignored', `--exclude-from=${includeFile}`, '-z', '--', ...pathspec])).stdout) : [];
  const copyPaths = Array.from(new Set([...untracked, ...includedIgnored]));
  const hasChanges = Boolean(stagedPatch || unstagedPatch || copyPaths.length > 0);
  if (!hasChanges) return false;

  const patchRoot = dirname(targetPath);
  if (stagedPatch) {
    const patchPath = join(patchRoot, `.zeus-staged-${process.pid}-${Date.now()}.patch`);
    await writeFile(patchPath, stagedPatch, 'utf8');
    try {
      await runGit(targetPath, ['apply', '--index', '--binary', patchPath]);
    } finally {
      await rm(patchPath, { force: true });
    }
  }
  if (unstagedPatch) {
    const patchPath = join(patchRoot, `.zeus-unstaged-${process.pid}-${Date.now()}.patch`);
    await writeFile(patchPath, unstagedPatch, 'utf8');
    try {
      await runGit(targetPath, ['apply', '--binary', patchPath]);
    } finally {
      await rm(patchPath, { force: true });
    }
  }
  for (const relativePath of copyPaths) {
    const safePath = requireSafeWorkspacePath(relativePath);
    const sourceFile = resolve(sourcePath, safePath);
    const targetFile = resolve(targetPath, safePath);
    if (!isPathInside(sourcePath, sourceFile) || !isPathInside(targetPath, targetFile)) throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Local change path escapes its repository: ${relativePath}`);
    const sourceEntry = await lstat(sourceFile);
    if (!sourceEntry.isFile() || sourceEntry.isSymbolicLink()) continue;
    const targetEntry = await lstat(targetFile).catch(() => null);
    if (targetEntry) throw gitCoreError('ZEUS_TASK_LOCAL_CHANGE_CONFLICT', `Local untracked file conflicts with the selected source branch: ${relativePath}`);
    await mkdir(dirname(targetFile), { recursive: true });
    await copyFile(sourceFile, targetFile);
  }
  return true;
}

/** 已完成的工作树删除按真实根目录通知本进程的订阅方。 */
const worktreeEvents = new EventEmitter<{ removed: [string] }>();

/** 订阅已移除的工作树；取消订阅后不再持有服务实例。 */
export function onGitWorktreeRemoved(listener: (root: string) => void): () => void {
  worktreeEvents.on('removed', listener);
  return () => worktreeEvents.off('removed', listener);
}

/** Git 成功移除登记后发布原来的真实路径，目录删除后无法再解析其符号链接。 */
async function removeRegisteredWorktree(repositoryPath: string, worktreePath: string, force = false): Promise<void> {
  const root = canonicalFilesystemPath(worktreePath);
  await runGit(repositoryPath, ['worktree', 'remove', ...(force ? ['--force'] : []), worktreePath]);
  worktreeEvents.emit('removed', root);
}

/** 无 Git 登记的清理路径由调用方核实，磁盘回收成功后才通知窗口。 */
async function removeOrphanWorktree(worktreePath: string): Promise<void> {
  const root = canonicalFilesystemPath(worktreePath);
  await rm(worktreePath, { recursive: true, force: true });
  worktreeEvents.emit('removed', root);
}

/** 精确回收本次刚创建的任务 worktree；只在创建失败回滚或用户显式回收时调用。 */
export async function cleanupPreparedTaskWorktree(input: { repositoryPath: string; worktreePath: string; branchName: string; removeBranch: boolean }): Promise<void> {
  const context = await getGitRepositoryContext(input.repositoryPath);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'Task workspace repository is unavailable during cleanup.');
  const targetPath = canonicalFilesystemPath(input.worktreePath);
  const registered = context.worktrees.find((entry) => canonicalFilesystemPath(entry.path) === targetPath);
  if (registered) await removeRegisteredWorktree(context.topLevel, registered.path, true);
  else await removeOrphanWorktree(input.worktreePath);
  if (input.removeBranch && context.localBranches.includes(input.branchName)) await runGit(context.topLevel, ['branch', '-D', input.branchName]);
}

/** 汇总 IDEA 式提交窗口所需的 staged、unstaged、untracked 与冲突状态；交付列表可关闭行统计以省去未跟踪文件子进程。 */
export async function getTaskWorkspaceReview(cwd: string, ignoredPaths: string[] = [], repositoryContext?: GitRepositoryContext, nestedPaths: string[] = [], includeDiffStats = true): Promise<TaskWorkspaceReview> {
  /** 工作区摘要只需当前分支和 HEAD，不枚举所有分支、远端和工作树。 */
  const context: Pick<GitRepositoryContext, 'isRepository' | 'branch' | 'headSha'> =
    repositoryContext ??
    (await Promise.all([requireGitStdout(cwd, ['branch', '--show-current']), readGitStdout(cwd, ['rev-parse', '--verify', 'HEAD'])]).then(([branch, headSha]) => ({ isRepository: true, branch: branch || 'detached', headSha })));
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'Task workspace is not a Git repository.');
  const ignored = ignoredPaths.map((path) => requireSafeWorkspacePath(path));
  const isIgnored = (path: string): boolean => ignored.some((ignoredPath) => path === ignoredPath || path.startsWith(`${ignoredPath}/`));
  const diffPathspec = ['.', ...ignored.flatMap((path) => [`:(exclude)${path}`, `:(exclude)${path}/**`])];
  /** 仅需文件列表与子模块类型时只读 raw 元数据，避免逐个文件内容计算增删行数。 */
  const diffFlags = includeDiffStats ? ['--raw', '--numstat', '-z'] : ['--raw', '--no-ext-diff', '-z'];
  // Porcelain 的前两列包含有意义的空格，不能经过通用 splitLines 的 trim。
  const porcelainPromise = runGit(cwd, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall', '--', ...diffPathspec]).then((result) => result.stdout);
  const upstreamPromise = readGitStdout(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']).then((value) => value || null);
  const unstagedStatPromise = runGit(cwd, ['diff', ...diffFlags, '--', ...diffPathspec]).then((result) => result.stdout);
  const stagedStatPromise = runGit(cwd, ['diff', '--cached', ...diffFlags, '--', ...diffPathspec]).then((result) => result.stdout);
  /** 尚未结束的合并用于标识当前冲突现场，不能把已暂存等同于已合入。 */
  const mergeHeadPromise = readGitStdout(cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  const [porcelain, upstream, unstagedStat, stagedStat, mergeHeadSha] = await Promise.all([porcelainPromise, upstreamPromise, unstagedStatPromise, stagedStatPromise, mergeHeadPromise]);
  /** 原始模式与统计同次读取，删除后的子模块也保留类型。 */
  const submodulePaths = new Set([...gitRawSubmodulePaths(stagedStat), ...gitRawSubmodulePaths(unstagedStat)]);
  const fileStatuses = parseGitPorcelainEntries(porcelain)
    .filter((file) => !isIgnored(file.path) && (!file.originalPath || !isIgnored(file.originalPath)))
    .filter((file) => !isNestedRepositoryPlaceholder(file, nestedPaths))
    .map((file) => ({ ...file, isSubmodule: submodulePaths.has(file.path) }));
  const counts = upstream ? parseAheadBehind(await readGitStdout(cwd, ['rev-list', '--left-right', '--count', `${upstream}...HEAD`])) : { ahead: 0, behind: 0 };
  const stagedFiles = fileStatuses.filter((file) => file.indexStatus !== ' ' && file.indexStatus !== '?');
  const unstagedFiles = fileStatuses.filter((file) => file.workingTreeStatus !== ' ' && file.workingTreeStatus !== '?');
  const untrackedFiles = fileStatuses.filter((file) => file.indexStatus === '?' && file.workingTreeStatus === '?');
  /** 新文件与空文件比较行数，最多并发 4 次、单文件限时 15 秒；目录占位不递归扫描，交付文件树跳过此项。 */
  const untrackedStats = includeDiffStats
    ? await mapWithConcurrency(
        untrackedFiles.filter((file) => !file.path.endsWith('/')),
        4,
        async (file) => {
          try {
            return (await execFileAsync('git', ['diff', '--no-index', '--numstat', '-z', '--', '/dev/null', requireSafeWorkspacePath(file.path)], { cwd, timeout: 15_000 })).stdout;
          } catch (error) {
            /** Git 比较发现变化时退出码为 1；其他错误必须保留，不能当作零行。 */
            const result = error as { code?: unknown; stdout?: unknown };
            if (result.code === 1 && typeof result.stdout === 'string') return result.stdout;
            throw error;
          }
        },
      )
    : [];
  const emptyDiffSummary = (files: GitFileStatus[]): GitDiffSummary => ({ isRepository: true, files: files.map((file) => file.path), diffText: '', fileDiffs: [] });
  return {
    cwd: resolve(cwd),
    branch: context.branch,
    headSha: context.headSha,
    mergeHeadSha: mergeHeadSha || null,
    upstream,
    ...counts,
    clean: fileStatuses.length === 0,
    conflictFiles: fileStatuses.filter((file) => file.category === 'conflict').map((file) => file.path),
    stagedFiles,
    unstagedFiles,
    untrackedFiles,
    stagedDiff: includeDiffStats ? gitDiffStatSummary(stagedStat, stagedFiles) : emptyDiffSummary(stagedFiles),
    unstagedDiff: includeDiffStats
      ? gitDiffStatSummary([unstagedStat, ...untrackedStats].join(''), [...unstagedFiles, ...untrackedFiles.map((file) => ({ ...file, category: 'added' as const }))])
      : emptyDiffSummary([...unstagedFiles, ...untrackedFiles]),
  };
}

/** 统计工作区未提交与未跟踪路径数量，不生成完整差异。 */
export async function countGitWorktreeChanges(cwd: string, ignoredPaths: string[] = [], nestedPaths: string[] = []): Promise<number> {
  const ignored = ignoredPaths.map((path) => requireSafeWorkspacePath(path));
  const pathspec = ['.', ...ignored.flatMap((path) => [`:(exclude)${path}`, `:(exclude)${path}/**`])];
  // 能力读取和后台发现不得让 Git 顺便刷新索引文件。
  const porcelain = (await runGit(cwd, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall', '--', ...pathspec])).stdout;
  if (!porcelain.length) return 0;
  const entries = parseGitPorcelainEntries(porcelain);
  // 嵌套仓库自身单独检查，只忽略父仓的未跟踪目录占位，保留父仓已跟踪文件。
  return nestedPaths.length ? entries.filter((file) => !isNestedRepositoryPlaceholder(file, nestedPaths)).length : entries.length;
}

/** 只读取工作区是否干净，避免为能力列表生成完整差异。 */
export async function getGitWorktreeClean(cwd: string, ignoredPaths: string[] = [], nestedPaths: string[] = []): Promise<boolean> {
  return (await countGitWorktreeChanges(cwd, ignoredPaths, nestedPaths)) === 0;
}

/** 只过滤嵌套 Git 仓库的未跟踪占位，父仓已跟踪的子模块引用仍可提交。 */
function isNestedRepositoryPlaceholder(file: GitFileStatus, nestedPaths: string[]): boolean {
  return file.indexStatus === '?' && file.path.endsWith('/') && nestedPaths.includes(file.path.slice(0, -1));
}

function gitDiffStatSummary(stdout: string, statuses: GitFileStatus[]): GitDiffSummary {
  const statusByPath = new Map(statuses.map((status) => [status.path, status]));
  const fileDiffs = parseGitNumStat(stdout).map((entry): GitFileDiff => {
    const status = statusByPath.get(entry.path);
    const changeType: GitDiffFileChangeType = status?.category === 'added' || status?.category === 'deleted' || status?.category === 'renamed' ? status.category : 'modified';
    const originalPath = entry.originalPath ?? status?.originalPath;
    return {
      oldPath: changeType === 'added' ? '' : (originalPath ?? entry.path),
      newPath: changeType === 'deleted' ? '' : entry.path,
      changeType,
      isSubmodule: entry.isSubmodule,
      addedLines: entry.additions,
      deletedLines: entry.deletions,
      hunks: [],
    };
  });
  return { isRepository: true, files: fileDiffs.map((file) => file.newPath || file.oldPath), diffText: '', fileDiffs };
}

/** 原始模式记录使用零分隔路径，重命名保留两个路径，不从文件名猜测子模块。 */
function gitRawSubmodulePaths(stdout: string): Set<string> {
  /** 只记录这次比较实际出现的子模块路径。 */
  const paths = new Set<string>();
  /** 路径可以包含空格、制表符和换行，不能按行拆分。 */
  const records = stdout.split('\0');
  for (let index = 0; index < records.length; index += 1) {
    /** 模式与状态来自 Git 原始记录头。 */
    const match = records[index]?.match(/^:(\d{6}) (\d{6}) [a-f0-9]+ [a-f0-9]+ ([A-Z])\d*$/u);
    if (!match) break;
    /** 非重命名记录只有一个路径，重命名与复制使用新路径。 */
    const original = records[++index] ?? '';
    /** 目标路径保持 Git 原始字节解码，不去除空白。 */
    const path = match[3] === 'R' || match[3] === 'C' ? (records[++index] ?? original) : original;
    if (match[1] === '160000' || match[2] === '160000') paths.add(path);
  }
  return paths;
}

/** 零分隔行数统计保留特殊路径，原始模式只用于补充子模块类型。 */
function parseGitNumStat(stdout: string): Array<{ path: string; originalPath?: string; additions: number; deletions: number; isSubmodule?: boolean }> {
  const records = stdout.split('\0');
  const entries: Array<{ path: string; originalPath?: string; additions: number; deletions: number; isSubmodule?: boolean }> = [];
  /** 与 numstat 一起返回的原始模式无需另读补丁正文。 */
  const submodulePaths = gitRawSubmodulePaths(stdout);
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? '';
    if (!record) continue;
    if (record.startsWith(':')) {
      index += / [RC]\d+$/u.test(record) ? 2 : 1;
      continue;
    }
    const firstTab = record.indexOf('\t');
    const secondTab = firstTab >= 0 ? record.indexOf('\t', firstTab + 1) : -1;
    if (firstTab < 0 || secondTab < 0) continue;
    const additions = Number.parseInt(record.slice(0, firstTab), 10);
    const deletions = Number.parseInt(record.slice(firstTab + 1, secondTab), 10);
    const inlinePath = record.slice(secondTab + 1);
    if (inlinePath) {
      entries.push({ path: inlinePath, isSubmodule: submodulePaths.has(inlinePath), additions: Number.isFinite(additions) ? additions : 0, deletions: Number.isFinite(deletions) ? deletions : 0 });
      continue;
    }
    const originalPath = records[++index] ?? '';
    const path = records[++index] ?? originalPath;
    if (path)
      entries.push({
        path,
        ...(originalPath && originalPath !== path ? { originalPath } : {}),
        isSubmodule: submodulePaths.has(path),
        additions: Number.isFinite(additions) ? additions : 0,
        deletions: Number.isFinite(deletions) ? deletions : 0,
      });
  }
  return entries;
}

/** 读取提交窗口当前文件的 HEAD 对比；未跟踪文件以 /dev/null 为旧版本。 */
export async function getTaskWorkspaceFileDiff(cwd: string, path: string): Promise<TaskWorkspaceFileDiff> {
  const safePath = requireSafeWorkspacePath(path);
  /** 任务和普通会话复用单文件读取，不为预览重算整个工作区审核。 */
  return { path: safePath, diff: await getGitDiff(cwd, safePath) };
}

/** 统计与单文件预览共用引用校验，不为读取比较端点枚举全部 worktree。 */
async function resolveTaskBranchComparisonRefs(repositoryPath: string, sourceBranch: string, taskBranch: string, frozenSourceHeadSha?: string, repositoryContext?: GitRepositoryContext) {
  const context = repositoryContext ?? {
    isRepository: true,
    topLevel: await requireGitStdout(repositoryPath, ['rev-parse', '--show-toplevel']).catch(() => {
      throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
    }),
  };
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  /** 已知创建提交即可审阅任务成果，即使合入来源分支尚未确认。 */
  const [safeSourceBranch, safeTaskBranch] = await Promise.all([
    !sourceBranch && frozenSourceHeadSha ? '' : assertGitBranchFormat(context.topLevel, sourceBranch, 'source branch'),
    assertNamedBranchExists(context.topLevel, taskBranch, 'task branch'),
  ]);
  /** 显式空字符串表示任务从 unborn 来源开始；undefined 才表示读取当前来源分支。 */
  const sourceUnborn = frozenSourceHeadSha !== undefined && frozenSourceHeadSha.trim() === '';
  const sourceBranchRef = sourceUnborn
    ? await createEmptyRootCommit(context.topLevel)
    : frozenSourceHeadSha
      ? requireGitObjectId(frozenSourceHeadSha, 'source commit')
      : localBranchRef(await assertNamedBranchExists(context.topLevel, safeSourceBranch, 'source branch'));
  const taskBranchRef = localBranchRef(safeTaskBranch);
  const [resolvedSourceHeadSha, taskHeadSha] = await Promise.all([resolveCommit(context.topLevel, sourceBranchRef), resolveCommit(context.topLevel, taskBranchRef)]);
  return { context, safeSourceBranch, safeTaskBranch, sourceUnborn, sourceBranchRef, taskBranchRef, resolvedSourceHeadSha, taskHeadSha };
}

/** 单文件补丁和全文预览只解析固定比较端点，不重新统计整个任务分支。 */
export async function getTaskBranchDiffRange(repositoryPath: string, sourceBranch: string, taskBranch: string, frozenSourceHeadSha?: string): Promise<{ mergeBaseSha: string; taskHeadSha: string }> {
  const refs = await resolveTaskBranchComparisonRefs(repositoryPath, sourceBranch, taskBranch, frozenSourceHeadSha);
  const mergeBaseSha = refs.sourceUnborn ? refs.resolvedSourceHeadSha : await requireGitStdout(refs.context.topLevel, ['merge-base', refs.sourceBranchRef, refs.taskBranchRef]);
  return { mergeBaseSha, taskHeadSha: refs.taskHeadSha };
}

/** 读取任务分支相对来源分支共同起点产生的已提交代码成果。 */
export async function getTaskBranchComparison(repositoryPath: string, sourceBranch: string, taskBranch: string, frozenSourceHeadSha?: string, repositoryContext?: GitRepositoryContext): Promise<TaskBranchComparison> {
  const { context, safeSourceBranch, safeTaskBranch, sourceUnborn, sourceBranchRef, taskBranchRef, resolvedSourceHeadSha, taskHeadSha } = await resolveTaskBranchComparisonRefs(
    repositoryPath,
    sourceBranch,
    taskBranch,
    frozenSourceHeadSha,
    repositoryContext,
  );
  /** 两个独立根提交没有 merge-base；空来源以确定性空提交直接比较任务历史。 */
  const [mergeBaseSha, rawCounts, numStat, nameStatus] = sourceUnborn
    ? await Promise.all([
        Promise.resolve(resolvedSourceHeadSha),
        requireGitStdout(context.topLevel, ['rev-list', '--count', taskBranchRef]).then((ahead) => `0 ${ahead}`),
        runGit(context.topLevel, ['diff', '--raw', '--numstat', '-z', sourceBranchRef, taskBranchRef, '--', '.']).then((result) => result.stdout),
        runGit(context.topLevel, ['diff', '--name-status', '-z', sourceBranchRef, taskBranchRef, '--', '.']).then((result) => result.stdout),
      ])
    : await Promise.all([
        requireGitStdout(context.topLevel, ['merge-base', sourceBranchRef, taskBranchRef]),
        readGitStdout(context.topLevel, ['rev-list', '--left-right', '--count', `${sourceBranchRef}...${taskBranchRef}`]),
        runGit(context.topLevel, ['diff', '--raw', '--numstat', '-z', `${sourceBranchRef}...${taskBranchRef}`, '--', '.']).then((result) => result.stdout),
        runGit(context.topLevel, ['diff', '--name-status', '-z', `${sourceBranchRef}...${taskBranchRef}`, '--', '.']).then((result) => result.stdout),
      ]);
  const counts = sourceUnborn ? { ahead: Number.parseInt(rawCounts.split(/\s+/u)[1] ?? '0', 10) || 0, behind: 0 } : parseAheadBehind(rawCounts);
  const statsByPath = new Map(parseGitNumStat(numStat).map((entry) => [entry.path, entry]));
  const files = parseGitNameStatus(nameStatus).map((entry) => {
    const stats = statsByPath.get(entry.path);
    return {
      path: entry.path,
      ...(entry.originalPath ? { originalPath: entry.originalPath } : {}),
      changeType: entry.changeType,
      additions: stats?.additions ?? 0,
      deletions: stats?.deletions ?? 0,
      isSubmodule: stats?.isSubmodule,
    };
  });
  return {
    sourceBranch: safeSourceBranch,
    taskBranch: safeTaskBranch,
    sourceHeadSha: sourceUnborn ? '' : resolvedSourceHeadSha,
    taskHeadSha,
    mergeBaseSha,
    ...counts,
    files,
  };
}

function parseGitNameStatus(stdout: string): Array<{ path: string; originalPath?: string; changeType: GitDiffFileChangeType }> {
  const records = stdout.split('\0');
  const entries: Array<{ path: string; originalPath?: string; changeType: GitDiffFileChangeType }> = [];
  for (let index = 0; index < records.length;) {
    const status = records[index++] ?? '';
    if (!status) continue;
    const code = status[0] ?? 'M';
    if (code === 'R' || code === 'C') {
      const originalPath = records[index++] ?? '';
      const path = records[index++] ?? '';
      if (path) entries.push({ path, ...(originalPath ? { originalPath } : {}), changeType: code === 'R' ? 'renamed' : 'copied' });
      continue;
    }
    const path = records[index++] ?? '';
    if (!path) continue;
    const changeType: GitDiffFileChangeType = code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified';
    entries.push({ path, changeType });
  }
  return entries;
}

/** 固定提交对复用最近十六份重命名清单；可变工作区只合并并发读取。 */
const gitPreviewRenameReads = new Map<string, Promise<ReturnType<typeof parseGitNameStatus>>>();

/** 普通修改无需全仓扫描，增删候选才需要匹配另一条路径。 */
async function readGitPreviewRename(cwd: string, comparison: string[], path: string, committed = false) {
  /** 补丁与全文使用相同的比较参数和字面量路径。 */
  const args = ['diff', '--no-ext-diff', '--no-textconv', ...comparison, '--name-status', '-z'];
  const changed = await runGit(cwd, [...args, '--no-renames', '--diff-filter=AD', '--', `:(literal)${path}`]);
  if (!changed.stdout) return undefined;
  /** 以仓库和完整比较端点隔离缓存，避免跨工作树复用。 */
  const key = JSON.stringify([cwd, comparison, committed]);
  let read = gitPreviewRenameReads.get(key);
  if (!read) {
    const scan = runGit(cwd, [...args, '--find-renames', '--diff-filter=RC', '--']).then((result) => parseGitNameStatus(result.stdout));
    read = scan.then(
      (entries) => {
        if (!committed && gitPreviewRenameReads.get(key) === read) gitPreviewRenameReads.delete(key);
        return entries;
      },
      (error: unknown) => {
        if (gitPreviewRenameReads.get(key) === read) gitPreviewRenameReads.delete(key);
        throw error;
      },
    );
    gitPreviewRenameReads.set(key, read);
    if (gitPreviewRenameReads.size > 16) gitPreviewRenameReads.delete(gitPreviewRenameReads.keys().next().value!);
  }
  return (await read).find((entry) => entry.path === path || entry.originalPath === path);
}

/** 读取任务分支单个文件的已提交差异，不依赖任务 worktree 是否仍然存在。 */
export async function getTaskBranchFileDiff(repositoryPath: string, sourceBranch: string, taskBranch: string, path: string, frozenSourceHeadSha?: string): Promise<TaskWorkspaceFileDiff> {
  const safePath = requireSafeWorkspacePath(path);
  const comparison = await getTaskBranchDiffRange(repositoryPath, sourceBranch, taskBranch, frozenSourceHeadSha);
  /** 名称映射保留重命名两端，补丁正文仍只读取所选文件。 */
  const endpoints = [comparison.mergeBaseSha, comparison.taskHeadSha];
  const args = ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--find-renames', ...endpoints];
  const entry = await readGitPreviewRename(repositoryPath, endpoints, safePath, true);
  const paths = [...new Set([safePath, ...(entry?.originalPath ? [entry.originalPath, entry.path] : [])])].map((path) => `:(literal)${path}`);
  const diffText = await readGitDiffAllowChanges(repositoryPath, [...args, '--binary', '--', ...paths]);
  return { path: safePath, diff: diffSummaryFromText(diffText) };
}

/** 读取本地命名分支提交，供服务端建立合入并发基线。 */
export async function getGitBranchHead(repositoryPath: string, branchName: string, repositoryContext?: GitRepositoryContext): Promise<string> {
  const context = repositoryContext ?? (await getGitRepositoryContext(repositoryPath));
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  const safeBranch = await assertNamedBranchExists(context.topLevel, branchName);
  return resolveCommit(context.topLevel, localBranchRef(safeBranch));
}

/**
 * 代码交付前让冲突处理开发线同时包含最新来源分支和原任务分支。
 * 新冲突保留在当前命名 worktree，交回原会话继续处理。
 */
export async function refreshConflictTaskWorkspace(input: { cwd: string; sourceBranch: string; taskBranch: string }): Promise<{ headSha: string; conflictFiles: string[]; updatedBranch: string | null }> {
  const review = await getTaskWorkspaceReview(input.cwd);
  if (review.branch === 'detached') throw gitCoreError('ZEUS_TASK_WORKSPACE_DETACHED', 'Conflict workspace must stay on a named branch.');
  if (review.conflictFiles.length > 0) return { headSha: review.headSha, conflictFiles: review.conflictFiles, updatedBranch: null };
  if (!review.clean) throw gitCoreError('ZEUS_TASK_WORKSPACE_DIRTY', 'Commit or discard every conflict workspace change before refreshing its branches.');

  for (const branch of [input.sourceBranch, input.taskBranch]) {
    const safeBranch = await assertNamedBranchExists(input.cwd, branch);
    const branchHeadSha = await resolveCommit(input.cwd, localBranchRef(safeBranch));
    if (await gitCommitIsAncestor(input.cwd, branchHeadSha, 'HEAD')) continue;
    try {
      await runGit(input.cwd, ['-c', 'merge.conflictStyle=diff3', 'merge', '--no-ff', '--no-edit', branchHeadSha]);
    } catch (error) {
      const conflictFiles = await readTaskIntegrationConflictPaths(input.cwd);
      if (conflictFiles.length === 0) throw error;
      return { headSha: await resolveCommit(input.cwd, 'HEAD'), conflictFiles, updatedBranch: safeBranch };
    }
  }
  return { headSha: await resolveCommit(input.cwd, 'HEAD'), conflictFiles: [], updatedBranch: null };
}

/**
 * 刷新一个明确远端并返回该次刷新后的分支快照。
 * 刷新失败必须由调用方阻断当前动作，不能继续使用旧的远端跟踪引用。
 */
export async function fetchGitRemote(
  cwd: string,
  remoteName: string,
): Promise<{
  remoteName: string;
  branches: string[];
}> {
  const remote = requireSafeGitRef(remoteName, 'remote');
  const context = await getGitRepositoryContext(cwd);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  if (!context.remotes.includes(remote)) throw gitCoreError('ZEUS_TASK_GIT_REMOTE_UNAVAILABLE', `Git remote is not configured: ${remote}`);
  try {
    await execFileAsync('git', ['fetch', '--prune', '--no-tags', remote, `+refs/heads/*:refs/remotes/${remote}/*`], {
      cwd: context.topLevel,
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : `Failed to refresh ${remote}.`;
    throw gitCoreError('ZEUS_GIT_REMOTE_REFRESH_FAILED', message);
  }
  const refreshed = await getGitRepositoryContext(context.topLevel);
  return {
    remoteName: remote,
    branches: refreshed.remoteBranches.filter((ref) => ref.startsWith(`${remote}/`)),
  };
}

/** 读取已经刷新到本机的远端跟踪分支提交；不会再次访问网络。 */
export async function getRemoteTrackingBranchHead(cwd: string, remoteName: string, remoteBranch: string): Promise<string | null> {
  const remote = requireSafeGitRef(remoteName, 'remote');
  const branch = await assertGitBranchFormat(cwd, remoteBranch, 'remote branch');
  return readCommitIfPresent(cwd, `refs/remotes/${remote}/${branch}`);
}

/**
 * 先整理用户选中的路径，再应用到 index 并创建本地提交。
 * 该函数不会选择文件、猜测提交说明、访问远端或静默合并来源分支。
 */
export async function commitTaskWorkspace(input: CommitTaskWorkspaceInput): Promise<CommitTaskWorkspaceResult> {
  /** 提交前重新读取文件状态，不把页面打开时的路径当作当前事实。 */
  const review = await getTaskWorkspaceReview(input.cwd, input.ignoredPaths, undefined, input.nestedPaths);
  if (review.branch === 'detached') throw gitCoreError('ZEUS_TASK_WORKSPACE_DETACHED', 'Task workspace is detached and cannot be committed.');
  if (input.expectedBranch && review.branch !== input.expectedBranch) throw gitCoreError('ZEUS_TASK_COMMIT_SELECTION_CHANGED', '任务工作树已切换分支，请重新读取后提交。');
  if (input.repositoryPath && resolve(input.repositoryPath) !== resolve(input.cwd)) {
    const [taskGit, sourceGit] = await Promise.all([getGitCommonDirectory(input.cwd), getGitCommonDirectory(input.repositoryPath)]);
    if (taskGit !== sourceGit) throw gitCoreError('ZEUS_TASK_COMMIT_SELECTION_CHANGED', '任务工作树已指向其他 Git 仓库，请重新读取后提交。');
  }
  if (review.conflictFiles.length > 0) throw gitCoreError('ZEUS_TASK_WORKSPACE_CONFLICTED', `提交尚未开始，请先处理并确认以下冲突文件：${review.conflictFiles.join('、')}`);
  /** 共享目录和子仓库仍由各自的工作区负责提交。 */
  const ignored = (input.ignoredPaths ?? []).map((path) => requireSafeWorkspacePath(path));
  /** 用户勾选的是当前文件名，保留特殊字符并去重。 */
  const selectedPaths = [...new Set(input.selectedPaths.map((path) => requireSafeWorkspacePath(path)))];
  /** 同一文件可以同时存在暂存和未暂存修改。 */
  const filesByPath = new Map([...review.stagedFiles, ...review.unstagedFiles, ...review.untrackedFiles].map((file) => [file.path, file]));
  /** 已消失或已提交的选择必须在格式化和暂存前明确拒绝。 */
  const stalePaths = selectedPaths.filter((path) => !filesByPath.has(path));
  /** 重命名必须同时提交旧路径的删除，复制操作则不包含来源文件。 */
  const paths = [
    ...new Set(
      selectedPaths.flatMap((path) => {
        /** 使用本次读取的 Git 重命名关系，不接受前端自行指定来源路径。 */
        const file = filesByPath.get(path);
        return file?.originalPath && (file.indexStatus === 'R' || file.workingTreeStatus === 'R') ? [requireSafeWorkspacePath(file.originalPath), path] : [path];
      }),
    ),
  ];
  if (paths.some((path) => ignored.some((ignoredPath) => path === ignoredPath || path.startsWith(`${ignoredPath}/`)))) {
    throw gitCoreError('ZEUS_TASK_GIT_PATH_INVALID', 'Shared paths and nested repositories cannot be committed from their parent workspace.');
  }
  if (stalePaths.length > 0) throw gitCoreError('ZEUS_TASK_COMMIT_SELECTION_CHANGED', `所选文件状态已变化，本次未提交。请刷新代码交付页后重新选择：${stalePaths.join(', ')}`);
  // 重命名旧位置若又出现文件，按路径提交会夹带其内容，必须先让用户明确选择。
  for (const path of paths.filter((path) => !selectedPaths.includes(path))) {
    /** 仅不存在的旧路径可以随重命名自动纳入删除；读取失败不能当作不存在。 */
    const entry = await lstat(resolve(input.cwd, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (entry) throw gitCoreError('ZEUS_TASK_COMMIT_SELECTION_CHANGED', `重命名来源位置又出现文件，本次未提交。请刷新并确认是否同时选择：${path}`);
  }
  /** 合并提交仍要求完整选择，且先校验再改写文件。 */
  const mergeHeadSha = await readGitStdout(input.cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  if (mergeHeadSha) {
    /** 展开的重命名路径也属于本次选择。 */
    const selected = new Set(paths);
    /** 沿用父仓库的共享目录排除规则。 */
    const mergePaths = [...review.stagedFiles, ...review.unstagedFiles, ...review.untrackedFiles].map((file) => file.path).filter((path) => !ignored.some((ignoredPath) => path === ignoredPath || path.startsWith(`${ignoredPath}/`)));
    /** 缺少任一修改时，不开始格式化或暂存。 */
    const omitted = mergePaths.filter((path) => !selected.has(path));
    if (omitted.length > 0) {
      throw gitCoreError('ZEUS_TASK_MERGE_COMMIT_INCOMPLETE', `Merge commits must include every changed path: ${omitted.join(', ')}`);
    }
  }
  /** 只整理用户选择的现存文件，不格式化重命名来源处可能重新创建的文件。 */
  const formattedPaths = await formatTaskCommitPaths(input.cwd, selectedPaths);
  // 来源目录里的暂存改动可能先被带入 worktree；共享目录和子仓库必须从父仓 index 中明确退出。
  if (ignored.length > 0 && review.headSha) await runGit(input.cwd, ['--literal-pathspecs', 'reset', '-q', 'HEAD', '--', ...ignored]);
  await stageRepositoryPaths(input.cwd, paths);
  /** 从暂存结果确定最终路径；关闭重命名折叠以保留两端，排除新增后又删除的空变化。 */
  const stagedNames = paths.length > 0 ? splitNullRecords((await runGit(input.cwd, ['--literal-pathspecs', 'diff', '--cached', '--name-only', '--no-renames', '-z', '--', ...paths])).stdout) : [];
  /** 仅在 Git 提交成功返回后标记完成。 */
  let committed = false;
  if (mergeHeadSha) {
    // 合并提交不能按路径局部提交；即使冲突全部选择来源侧而没有净差异，也必须结束 MERGE_HEAD。
    await runGit(input.cwd, ['commit', '-m', requireSafeGitText(input.message, 'commit message')]);
    committed = true;
  } else if (stagedNames.length > 0) {
    // 只提交用户本次选中的路径；其他预先暂存的改动继续留在 index，不得绕过本次门禁混入提交。
    await runGit(input.cwd, ['--literal-pathspecs', 'commit', '-m', requireSafeGitText(input.message, 'commit message'), '--', ...stagedNames]);
    committed = true;
  }

  /** 返回真实分支提交，供上层更新交付状态。 */
  const headSha = await resolveCommit(input.cwd, 'HEAD');
  return { branch: review.branch, headSha, committed, formattedPaths };
}

/**
 * 只把任务开发线当前 HEAD 推送到记录的远端分支。
 * 该函数不读取或写入 index，也不会把未提交和已暂存改动带入远端。
 */
export async function pushTaskWorkspace(input: PushTaskWorkspaceInput): Promise<PushTaskWorkspaceResult> {
  const review = await getTaskWorkspaceReview(input.cwd, input.ignoredPaths);
  if (review.branch === 'detached') throw gitCoreError('ZEUS_TASK_WORKSPACE_DETACHED', 'Task workspace is detached and cannot be pushed.');
  if (review.conflictFiles.length > 0) throw gitCoreError('ZEUS_TASK_WORKSPACE_CONFLICTED', 'Resolve all conflicts before pushing.');

  const headSha = review.headSha;
  const remoteName = requireSafeGitRef(input.remoteName || 'origin', 'remote');
  const remoteBranch = await assertGitBranchFormat(input.cwd, input.remoteBranch || review.branch, 'remote branch');
  const remoteHeadSha = await pushBranchHead(input.cwd, remoteName, remoteBranch, headSha);
  return { branch: review.branch, headSha, remoteName, remoteBranch, remoteHeadSha };
}

/** 推送明确的本地命名分支；任务分支与合入后的来源分支共用同一套非强制保护。 */
export async function pushLocalBranch(input: PushLocalBranchInput): Promise<PushTaskWorkspaceResult> {
  const context = await getGitRepositoryContext(input.repositoryPath);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  const branch = await assertNamedBranchExists(context.topLevel, input.branchName, 'local branch');
  const headSha = await resolveCommit(context.topLevel, localBranchRef(branch));
  const remoteName = requireSafeGitRef(input.remoteName, 'remote');
  const remoteHeadSha = await pushBranchHead(context.topLevel, remoteName, branch, headSha);
  return { branch, headSha, remoteName, remoteBranch: branch, remoteHeadSha };
}

/** 刷新并校验指定远端分支后执行普通推送；远端领先或分叉时拒绝覆盖。 */
async function pushBranchHead(cwd: string, remoteName: string, remoteBranch: string, headSha: string): Promise<string> {
  await fetchGitRemote(cwd, remoteName);
  const trackingRef = `refs/remotes/${remoteName}/${remoteBranch}`;
  const remoteHeadBeforePush = await readCommitIfPresent(cwd, trackingRef);
  if (remoteHeadBeforePush && remoteHeadBeforePush !== headSha) {
    const { remoteOnly } = await compareCommits(cwd, remoteHeadBeforePush, headSha);
    if (remoteOnly > 0) {
      throw gitCoreError('ZEUS_TASK_REMOTE_DIVERGED', `Remote branch ${remoteName}/${remoteBranch} contains commits that are not in local HEAD.`);
    }
  }
  // 保留原推送回执，后续读取到的分支变化无法证明这次推送被拒绝。
  await runGit(cwd, ['push', remoteName, `${headSha}:refs/heads/${remoteBranch}`]);
  const remoteHeadSha = await readRemoteHead(cwd, remoteName, remoteBranch);
  if (remoteHeadSha !== headSha) {
    throw gitCoreError('ZEUS_TASK_REMOTE_VERIFICATION_FAILED', `Remote ${remoteName}/${remoteBranch} does not match local HEAD after push.`);
  }
  return remoteHeadSha;
}

/** 仅当工作区干净且本地命名分支保留完整提交时回收目录；不依赖远端。 */
export async function reclaimTaskWorktree(input: {
  repositoryPath: string;
  worktreePath: string;
  remoteName: string;
  remoteBranch: string;
  sourceHeadSha: string;
  ignoredPaths?: string[];
}): Promise<{ headSha: string; remoteHeadSha: string | null; unchanged: boolean }> {
  const review = await getTaskWorkspaceReview(input.worktreePath, input.ignoredPaths);
  if (!review.clean) throw gitCoreError('ZEUS_TASK_WORKSPACE_DIRTY', 'Task worktree still contains uncommitted changes.');
  const unchanged = review.headSha === input.sourceHeadSha;
  const context = await getGitRepositoryContext(input.repositoryPath);
  const registered = context.worktrees.find((entry) => canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(input.worktreePath));
  if (!registered) throw gitCoreError('ZEUS_TASK_WORKTREE_NOT_REGISTERED', 'Task worktree is not registered in the project repository.');
  /** 未产生任何文件的 orphan 任务没有分支引用，登记身份和空 HEAD 足以证明它仍未改变。 */
  const registeredHeadSha = registered.branch ? await readCommitIfPresent(context.topLevel, localBranchRef(registered.branch)) : null;
  const registeredUnborn = registered.branch === review.branch && !review.headSha && !input.sourceHeadSha;
  if (!registered.branch || (!registeredUnborn && registeredHeadSha !== review.headSha)) {
    throw gitCoreError('ZEUS_TASK_LOCAL_BRANCH_UNAVAILABLE', '本地任务分支未完整保留当前提交，不能回收工作目录。');
  }
  await removeRegisteredWorktree(context.topLevel, input.worktreePath, Boolean(input.ignoredPaths?.length));
  await rm(input.worktreePath, { recursive: true, force: true });
  return { headSha: review.headSha, remoteHeadSha: null, unchanged };
}

/** 目标分支已完成交付后回收干净的任务 worktree；任务分支不要求存在远端副本。 */
export async function reclaimDeliveredTaskWorktree(input: { repositoryPath: string; worktreePath: string; ignoredPaths?: string[] }): Promise<{
  headSha: string;
}> {
  const review = await getTaskWorkspaceReview(input.worktreePath, input.ignoredPaths);
  if (!review.clean) throw gitCoreError('ZEUS_TASK_WORKSPACE_DIRTY', 'Task worktree still contains uncommitted changes.');
  const context = await getGitRepositoryContext(input.repositoryPath);
  const registered = context.worktrees.find((entry) => canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(input.worktreePath));
  if (!registered) throw gitCoreError('ZEUS_TASK_WORKTREE_NOT_REGISTERED', 'Task worktree is not registered in the project repository.');
  await removeRegisteredWorktree(context.topLevel, input.worktreePath, Boolean(input.ignoredPaths?.length));
  await rm(input.worktreePath, { recursive: true, force: true });
  return { headSha: review.headSha };
}

/**
 * 任务进入终态时只移除物理 worktree，保留本地任务分支和远端分支。
 * 脏目录必须由调用方完成用户确认后显式传入 force，不能静默丢弃本机变化。
 */
export async function removeTaskWorktreeForTerminalStatus(input: { repositoryPath: string; worktreePath: string; force: boolean }): Promise<{ removed: boolean }> {
  const context = await getGitRepositoryContext(input.repositoryPath);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  const registered = context.worktrees.find((entry) => canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(input.worktreePath));
  if (!registered) {
    const pathExists = await lstat(input.worktreePath).then(
      () => true,
      (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      },
    );
    if (pathExists) throw gitCoreError('ZEUS_TASK_WORKTREE_NOT_REGISTERED', 'Task worktree path exists but is not registered in the project repository.');
    return { removed: false };
  }
  await removeRegisteredWorktree(context.topLevel, registered.path, input.force);
  await rm(registered.path, { recursive: true, force: true });
  return { removed: true };
}

/**
 * 明确放弃任务分支时删除 worktree 与本地分支。
 * 不删除远端分支，避免把本机任务处置扩散为远端不可逆动作。
 */
export async function discardTaskWorktree(input: {
  repositoryPath: string;
  worktreePath: string | null;
  branchName: string;
  confirmationText: string;
}): Promise<{ branchName: string; removedWorktree: boolean; removedLocalBranch: boolean }> {
  if (input.confirmationText !== input.branchName) throw gitCoreError('ZEUS_TASK_DISCARD_CONFIRMATION_INVALID', 'Type the exact task branch name to discard it.');
  const context = await getGitRepositoryContext(input.repositoryPath);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  let removedWorktree = false;
  const registered = context.worktrees.find((entry) => entry.branch === input.branchName || (input.worktreePath && canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(input.worktreePath)));
  if (registered) {
    await removeRegisteredWorktree(context.topLevel, registered.path, true);
    await rm(registered.path, { recursive: true, force: true });
    removedWorktree = true;
  }
  const refreshed = await getGitRepositoryContext(context.topLevel);
  const removedLocalBranch = refreshed.localBranches.includes(input.branchName);
  if (removedLocalBranch) await runGit(context.topLevel, ['branch', '-D', input.branchName]);
  return { branchName: input.branchName, removedWorktree, removedLocalBranch };
}

/**
 * 从冻结基础提交创建或恢复数字团队内部候选，并按给定顺序合入精确上游提交。
 * 该能力只维护独立候选分支和 worktree，不更新目标分支、不推送，也不触发正式交付。
 */
export async function prepareWorkflowCandidate(input: PrepareWorkflowCandidateInput): Promise<PreparedWorkflowCandidate> {
  /** 真实仓库上下文用于约束候选分支和 worktree 身份。 */
  const context = await getGitRepositoryContext(input.repositoryPath);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  /** 候选分支沿用 Zeus 任务分支命名边界，避免接管普通业务分支。 */
  const branchName = await assertValidGitBranchName(context.topLevel, input.branchName);
  /** 候选身份必须生成非空目录段，防止多个无效身份落到同一路径。 */
  const candidateSegment = safePathSegment(input.candidateId);
  if (!candidateSegment) throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_ID_INVALID', 'Workflow candidate ID must contain a safe path segment.');
  /** 基础提交只接受并解析调用方冻结的完整对象 ID。 */
  const baseSha = await resolveCommit(context.topLevel, requireGitObjectId(input.baseSha, 'workflow candidate base'));
  /** 上游提交逐项解析为仓库中的真实提交，同时保留调用方给定顺序。 */
  const upstreamCommitShas = await Promise.all(input.upstreamCommitShas.map((sha, index) => resolveCommit(context.topLevel, requireGitObjectId(sha, `workflow candidate upstream ${index + 1}`))));
  /** 候选目录完全由仓库、项目和候选身份决定，重启后不会漂移。 */
  const worktreePath = join(dirname(context.topLevel), '.zeus-worktrees', safePathSegment(input.projectSlug || basename(context.topLevel)), '.workflow-candidates', candidateSegment);
  /** 同一路径只能属于当前候选分支。 */
  const registeredByPath = context.worktrees.find((entry) => canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(worktreePath));
  /** 同一候选分支只能绑定当前稳定路径。 */
  const registeredByBranch = context.worktrees.find((entry) => entry.branch === branchName);
  if (registeredByPath && (registeredByPath.detached || registeredByPath.branch !== branchName)) {
    throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_WORKTREE_MISMATCH', 'Workflow candidate path is registered to another branch or a detached worktree.');
  }
  if (registeredByBranch && canonicalFilesystemPath(registeredByBranch.path) !== canonicalFilesystemPath(worktreePath)) {
    throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_WORKTREE_MISMATCH', 'Workflow candidate branch is registered at another worktree path.');
  }
  /** 已存在的候选分支或登记工作区均视为恢复，不重新创建提交。 */
  const reused = Boolean(registeredByPath || registeredByBranch || context.localBranches.includes(branchName));

  if (!registeredByPath) {
    /** 未登记目录只能是不存在或空目录，任何现有文件都原样保留并拒绝接管。 */
    const existingPath = await lstat(worktreePath).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (existingPath && (!existingPath.isDirectory() || existingPath.isSymbolicLink() || (await readdir(worktreePath)).length > 0)) {
      throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_PATH_OCCUPIED', `候选工作目录已有未登记内容，已保留原文件：${worktreePath}`);
    }
    /** Git worktree add 要求目标目录不存在；这里只移除已确认的空普通目录。 */
    if (existingPath) await rm(worktreePath, { recursive: true });
    await mkdir(dirname(worktreePath), { recursive: true });
    if (context.localBranches.includes(branchName)) await runGit(context.topLevel, ['worktree', 'add', worktreePath, branchName]);
    else await runGit(context.topLevel, ['worktree', 'add', '-b', branchName, worktreePath, baseSha]);
  }

  /** worktree 必须仍附着于持久化候选分支，不能在恢复期间变成游离 HEAD。 */
  const activeBranch = await requireGitStdout(worktreePath, ['branch', '--show-current']);
  if (activeBranch !== branchName) throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_BRANCH_MISMATCH', 'Workflow candidate worktree is not attached to its recorded branch.');

  /** 未完成 merge 的另一端必须正好是有序输入中的下一项。 */
  const mergeHeadSha = await readGitStdout(worktreePath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  if (mergeHeadSha) {
    /** 既有第一父链决定本次应恢复哪一个上游提交。 */
    const nextIndex = await readWorkflowCandidateProgress(worktreePath, baseSha, upstreamCommitShas);
    if (nextIndex >= upstreamCommitShas.length || mergeHeadSha !== upstreamCommitShas[nextIndex]) {
      throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_INPUT_MISMATCH', 'Workflow candidate merge state does not match its frozen upstream commits.');
    }
    /** 未解决冲突保持 Git 原始现场，等待显式处理。 */
    const conflictFiles = await readTaskIntegrationConflictPaths(worktreePath);
    if (conflictFiles.length > 0) {
      return { topLevel: context.topLevel, worktreePath, branchName, baseSha, upstreamCommitShas, candidateSha: null, state: 'conflicted', conflictFiles, reused };
    }
    /** 冲突已全部暂存后完成原 merge；额外未暂存或未跟踪文件不得混入候选。 */
    const review = await getTaskWorkspaceReview(worktreePath);
    if (review.unstagedFiles.length > 0 || review.untrackedFiles.length > 0) {
      throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_DIRTY', 'Workflow candidate contains changes outside the recorded merge resolution.');
    }
    await runGit(worktreePath, ['commit', '--no-edit']);
  } else if (!(await getGitWorktreeClean(worktreePath))) {
    throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_DIRTY', 'Workflow candidate contains uncommitted changes outside a recorded merge.');
  }

  /** 每轮重新读取已完成前缀，既能跳过祖先提交，也能从进程中断点继续。 */
  let nextIndex = await readWorkflowCandidateProgress(worktreePath, baseSha, upstreamCommitShas);
  while (nextIndex < upstreamCommitShas.length) {
    /** 当前轮只合入有序输入中的一个精确提交。 */
    const upstreamCommitSha = upstreamCommitShas[nextIndex]!;
    /** 候选已核对内容干净；合并阶段忽略易抖动的亚秒级文件元数据，避免新工作区被 Git 误判为需要 stash。 */
    await runGitPreservingConflict(worktreePath, ['-c', 'core.checkStat=minimal', '-c', 'merge.conflictStyle=diff3', 'merge', '--no-ff', '--no-edit', upstreamCommitSha]);
    /** Git 报冲突时直接返回，绝不自动清理或切换输入。 */
    const conflictFiles = await readTaskIntegrationConflictPaths(worktreePath);
    if (conflictFiles.length > 0) {
      return { topLevel: context.topLevel, worktreePath, branchName, baseSha, upstreamCommitShas, candidateSha: null, state: 'conflicted', conflictFiles, reused };
    }
    nextIndex = await readWorkflowCandidateProgress(worktreePath, baseSha, upstreamCommitShas);
  }

  /** 最终候选 SHA 只来自隔离分支 HEAD，不同步任何目标引用。 */
  const candidateSha = await resolveCommit(worktreePath, 'HEAD');
  return { topLevel: context.topLevel, worktreePath, branchName, baseSha, upstreamCommitShas, candidateSha, state: 'ready', conflictFiles: [], reused };
}

/**
 * 按第一父链校验候选是否严格由基础提交和有序上游提交生成，并返回下一项输入位置。
 * 非候选提交、乱序提交或不同输入生成的旧分支都会被拒绝恢复。
 */
async function readWorkflowCandidateProgress(cwd: string, baseSha: string, upstreamCommitShas: string[]): Promise<number> {
  /** 当前候选分支头用于界定已经形成的第一父链。 */
  const headSha = await resolveCommit(cwd, 'HEAD');
  if (!(await gitCommitIsAncestor(cwd, baseSha, headSha))) {
    throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_BASE_MISMATCH', 'Workflow candidate is not based on its frozen base commit.');
  }
  /** 正序第一父提交应当逐个对应本能力创建的双亲 merge。 */
  const firstParentCommits = splitLines(await readGitStdout(cwd, ['rev-list', '--first-parent', '--reverse', `${baseSha}..${headSha}`]));
  /** 已验证候选链的游标从冻结基础提交开始。 */
  let cursorSha = baseSha;
  /** 第一父提交游标与上游输入游标分离，祖先输入不会生成多余提交。 */
  let historyIndex = 0;
  for (let upstreamIndex = 0; upstreamIndex < upstreamCommitShas.length; upstreamIndex += 1) {
    /** 当前有序上游提交必须保持调用方冻结的精确对象身份。 */
    const upstreamCommitSha = upstreamCommitShas[upstreamIndex]!;
    if (await gitCommitIsAncestor(cwd, upstreamCommitSha, cursorSha)) continue;
    /** 第一父链耗尽表示应从当前上游输入继续执行。 */
    const mergeCommitSha = firstParentCommits[historyIndex];
    if (!mergeCommitSha) return upstreamIndex;
    /** 候选 merge 必须只有“前一候选 + 当前精确上游”两个父提交。 */
    const parents = (await requireGitStdout(cwd, ['show', '-s', '--format=%P', mergeCommitSha])).split(/\s+/u).filter(Boolean);
    if (parents.length !== 2 || parents[0] !== cursorSha || parents[1] !== upstreamCommitSha) {
      throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_INPUT_MISMATCH', 'Workflow candidate history does not match its frozen upstream commit order.');
    }
    cursorSha = mergeCommitSha;
    historyIndex += 1;
  }
  if (historyIndex !== firstParentCommits.length || cursorSha !== headSha) {
    throw gitCoreError('ZEUS_WORKFLOW_CANDIDATE_INPUT_MISMATCH', 'Workflow candidate contains commits outside its frozen upstream inputs.');
  }
  return upstreamCommitShas.length;
}

/** 压缩提交使用合入开始时固定的分支和提交身份。 */
type TaskIntegrationCommitContext = Pick<TaskBranchIntegrationStartResult, 'targetBranch' | 'targetHeadSha' | 'taskBranch' | 'taskHeadSha'>;

/** 用来源提交的标题和分支信息生成并写入压缩提交。 */
async function commitSquashIntegration(integrationPath: string, input: TaskIntegrationCommitContext, commitMessage?: string): Promise<void> {
  /** 只读取来源可达、目标不可达的提交。 */
  const range = `${requireGitObjectId(input.targetHeadSha, 'target head')}..${requireGitObjectId(input.taskHeadSha, 'task head')}`;
  /** 标题保留 Git 日志顺序，正文逐条列出。 */
  const subjects = splitLines(await requireGitStdout(integrationPath, ['log', '--topo-order', '--no-show-signature', '--no-notes', '--encoding=UTF-8', '--format=%s', range, '--']));
  /** 自动摘要组合去重后的标题，按 Unicode 字符计算长度。 */
  const summary = Array.from([...new Set(subjects)].join(' / ') || `合入 ${input.taskBranch} 的改动`);
  /** 自动摘要至多 72 个字符，超长时保留完整的正文清单。 */
  const defaultTitle = summary.length > 72 ? `${summary.slice(0, 71).join('').trimEnd()}…` : summary.join('');
  /** 保留自填说明，并在正文末尾记录来源和目标分支。 */
  const message = [commitMessage?.trim() || defaultTitle, '', '原始提交', ...subjects.map((subject) => `- ${subject}`), '', `Source-Branch: ${input.taskBranch}`, `Target-Branch: ${input.targetBranch}`].join('\n');
  await runGit(integrationPath, ['commit', '-F', '-'], requireSafeGitText(message, 'commit message'));
}

/**
 * 在隔离 worktree 内执行任务分支合入。无冲突时只产出候选结果，
 * 最终更新来源分支前仍需调用 finalizeTaskBranchIntegration 重新校验主工作区。
 */
export async function startTaskBranchIntegration(input: {
  repositoryPath: string;
  projectSlug: string;
  integrationId: string;
  targetBranch: string;
  targetRef?: string;
  taskBranch: string;
  mode: 'merge' | 'squash';
  /** 调用方填写的压缩提交说明。 */
  commitMessage?: string;
}): Promise<TaskBranchIntegrationStartResult> {
  const context = await getGitRepositoryContext(input.repositoryPath);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  const [targetBranch, taskBranch] = await Promise.all([assertGitBranchFormat(context.topLevel, input.targetBranch, 'target branch'), assertNamedBranchExists(context.topLevel, input.taskBranch, 'task branch')]);
  /** 当前检出的 unborn 分支是合法首次交付目标，不能用 show-ref 存在性把它排除。 */
  const targetRef = input.targetRef?.trim() || localBranchRef(targetBranch);
  const resolvedTargetHeadSha = await readCommitIfPresent(context.topLevel, targetRef);
  const targetUnborn = !resolvedTargetHeadSha && !input.targetRef?.trim() && !context.detached && !context.headSha && context.branch === targetBranch;
  if (!resolvedTargetHeadSha && !targetUnborn) throw gitCoreError('ZEUS_GIT_BRANCH_NOT_FOUND', `Local branch does not exist: ${targetBranch}`);
  const targetHeadSha = resolvedTargetHeadSha ?? '';
  const taskHeadSha = await resolveCommit(context.topLevel, localBranchRef(taskBranch));
  const integrationPath = join(dirname(context.topLevel), '.zeus-worktrees', safePathSegment(input.projectSlug || basename(context.topLevel)), '.integration', safePathSegment(input.integrationId));
  const registered = context.worktrees.find((entry) => canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(integrationPath));
  if (!registered) {
    await mkdir(dirname(integrationPath), { recursive: true });
    await runGit(context.topLevel, ['worktree', 'add', '--detach', integrationPath, targetUnborn ? taskHeadSha : targetHeadSha]);
  } else if (targetUnborn) {
    /** 重用首次交付候选时重新固定当前任务提交，避免旧现场返回过期结果。 */
    await runGit(integrationPath, ['reset', '--hard', taskHeadSha]);
  }
  /** 首次交付没有既有历史可合并；任务根提交本身就是唯一候选结果。 */
  if (targetUnborn) {
    return {
      integrationPath,
      targetBranch,
      targetHeadSha: '',
      taskBranch,
      taskHeadSha,
      mode: input.mode,
      state: 'ready',
      resultHeadSha: taskHeadSha,
      conflictFiles: [],
    };
  }
  try {
    if (input.mode === 'merge') {
      await runGit(integrationPath, ['-c', 'merge.conflictStyle=diff3', 'merge', '--no-ff', '--no-edit', taskHeadSha]);
    } else {
      await runGit(integrationPath, ['-c', 'merge.conflictStyle=diff3', 'merge', '--squash', taskHeadSha]);
      const staged = splitLines(await readGitStdout(integrationPath, ['diff', '--cached', '--name-only']));
      if (staged.length > 0) await commitSquashIntegration(integrationPath, { targetBranch, targetHeadSha, taskBranch, taskHeadSha }, input.commitMessage);
    }
  } catch (error) {
    const conflictFiles = await readTaskIntegrationConflictPaths(integrationPath);
    if (conflictFiles.length === 0) throw error;
    return {
      integrationPath,
      targetBranch,
      targetHeadSha,
      taskBranch,
      taskHeadSha,
      mode: input.mode,
      state: 'conflicted',
      resultHeadSha: null,
      conflictFiles,
    };
  }
  return {
    integrationPath,
    targetBranch,
    targetHeadSha,
    taskBranch,
    taskHeadSha,
    mode: input.mode,
    state: 'ready',
    resultHeadSha: await resolveCommit(integrationPath, 'HEAD'),
    conflictFiles: [],
  };
}

/** 为一次 AI 冲突处理创建独立命名分支和持久 worktree。 */
export async function startTaskIntegrationAttempt(input: {
  repositoryPath: string;
  projectSlug: string;
  integrationId: string;
  attemptId: string;
  targetBranch: string;
  targetHeadSha: string;
  taskBranch: string;
  taskHeadSha: string;
  conflictBranch: string;
  mode: 'merge' | 'squash';
  /** 调用方填写的压缩提交说明。 */
  commitMessage?: string;
  /** 来源草稿冲突需要从原隔离现场复制同一份快照。 */
  localChangesFromPath?: string;
}): Promise<TaskBranchIntegrationStartResult> {
  const context = await getGitRepositoryContext(input.repositoryPath);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  const targetBranch = await assertGitBranchFormat(context.topLevel, input.targetBranch, 'target branch');
  const taskBranch = await assertGitBranchFormat(context.topLevel, input.taskBranch, 'task branch');
  const conflictBranch = await assertGitBranchFormat(context.topLevel, input.conflictBranch, 'conflict branch');
  const targetHeadSha = await resolveCommit(context.topLevel, requireGitObjectId(input.targetHeadSha, 'target head'));
  const taskHeadSha = await resolveCommit(context.topLevel, requireGitObjectId(input.taskHeadSha, 'task head'));
  const integrationPath = join(dirname(context.topLevel), '.zeus-worktrees', safePathSegment(input.projectSlug || basename(context.topLevel)), '.integration-attempts', safePathSegment(input.integrationId), safePathSegment(input.attemptId));
  const registered = context.worktrees.find((entry) => canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(integrationPath));
  if (registered) {
    if (registered.branch !== conflictBranch || registered.detached) {
      throw gitCoreError('ZEUS_TASK_CONFLICT_BRANCH_MISMATCH', 'The conflict worktree is not attached to its recorded conflict branch.');
    }
    const [conflictFiles, localChanges] = await Promise.all([readTaskIntegrationConflictPaths(integrationPath), readTaskIntegrationLocalChangesState(integrationPath)]);
    return {
      integrationPath,
      targetBranch,
      targetHeadSha,
      taskBranch,
      taskHeadSha,
      mode: input.mode,
      state: conflictFiles.length > 0 ? 'conflicted' : 'ready',
      resultHeadSha: conflictFiles.length > 0 ? null : await resolveCommit(integrationPath, 'HEAD'),
      conflictFiles,
      localChangesConflict: Boolean(localChanges),
    };
  }
  await mkdir(dirname(integrationPath), { recursive: true });
  if (context.localBranches.includes(conflictBranch)) await runGit(context.topLevel, ['worktree', 'add', integrationPath, conflictBranch]);
  else await runGit(context.topLevel, ['worktree', 'add', '-b', conflictBranch, integrationPath, targetHeadSha]);
  try {
    if (input.mode === 'merge') {
      await runGit(integrationPath, ['-c', 'merge.conflictStyle=diff3', 'merge', '--no-ff', '--no-edit', taskHeadSha]);
    } else {
      await runGit(integrationPath, ['-c', 'merge.conflictStyle=diff3', 'merge', '--squash', taskHeadSha]);
      const staged = splitLines(await readGitStdout(integrationPath, ['diff', '--cached', '--name-only']));
      if (staged.length > 0) await commitSquashIntegration(integrationPath, { targetBranch, targetHeadSha, taskBranch, taskHeadSha }, input.commitMessage);
    }
  } catch (error) {
    const conflictFiles = await readTaskIntegrationConflictPaths(integrationPath);
    if (conflictFiles.length === 0) {
      await cleanupTaskIntegrationWorktree({ repositoryPath: context.topLevel, integrationPath }).catch(() => undefined);
      throw error;
    }
    return { integrationPath, targetBranch, targetHeadSha, taskBranch, taskHeadSha, mode: input.mode, state: 'conflicted', resultHeadSha: null, conflictFiles };
  }
  const resultHeadSha = await resolveCommit(integrationPath, 'HEAD');
  const localChanges = input.localChangesFromPath ? await readTaskIntegrationLocalChangesState(input.localChangesFromPath) : null;
  if (localChanges) {
    const conflictFiles = await prepareTaskIntegrationLocalChangesMerge(integrationPath, { ...localChanges, resultHeadSha });
    return {
      integrationPath,
      targetBranch,
      targetHeadSha,
      taskBranch,
      taskHeadSha,
      mode: input.mode,
      state: conflictFiles.length > 0 ? 'conflicted' : 'ready',
      resultHeadSha: conflictFiles.length > 0 ? null : resultHeadSha,
      conflictFiles,
      localChangesConflict: true,
    };
  }
  return {
    integrationPath,
    targetBranch,
    targetHeadSha,
    taskBranch,
    taskHeadSha,
    mode: input.mode,
    state: 'ready',
    resultHeadSha,
    conflictFiles: [],
  };
}

/** 以 NUL 分隔读取真实冲突路径，保留中文、引号和空白；查询失败时抛错，不能误报冲突已清空。 */
export async function readTaskIntegrationConflictPaths(cwd: string): Promise<string[]> {
  return splitNullRecords((await runGit(cwd, ['diff', '--name-only', '--diff-filter=U', '-z'])).stdout);
}

/** 读取三方冲突内容：source 是来源分支，task 是任务分支，result 是当前可编辑结果。 */
export async function readTaskIntegrationConflict(integrationPath: string, path: string): Promise<TaskIntegrationConflictFile> {
  const safePath = requireSafeWorkspacePath(path);
  const conflicts = await readTaskIntegrationConflictPaths(integrationPath);
  if (!conflicts.includes(safePath)) throw gitCoreError('ZEUS_TASK_CONFLICT_NOT_FOUND', `Conflict file is no longer unresolved: ${safePath}`);
  const [base, second, third, result, localChanges] = await Promise.all([
    readGitStageText(integrationPath, 1, safePath),
    readGitStageText(integrationPath, 2, safePath),
    readGitStageText(integrationPath, 3, safePath),
    readWorkspaceText(integrationPath, safePath),
    readTaskIntegrationLocalChangesState(integrationPath),
  ]);
  /** 来源草稿叠加在任务成果上时，Git 的 ours/theirs 顺序与产品两栏相反。 */
  const source = localChanges ? third : second;
  /** 任务侧始终展示任务分支已经提交的结果。 */
  const task = localChanges ? second : third;
  const fingerprint = createHash('sha256').update(safePath).update('\0').update(base).update('\0').update(source).update('\0').update(task).digest('hex');
  return { path: safePath, fingerprint, base, source, task, result };
}

/** 保存用户确认后的中间结果并暂存；未解决的其他文件保持冲突态。 */
export async function writeTaskIntegrationResolution(integrationPath: string, path: string, content: string): Promise<{ path: string; remainingConflictFiles: string[] }> {
  const safePath = requireSafeWorkspacePath(path);
  if (content.includes('\0')) throw gitCoreError('ZEUS_TASK_CONFLICT_BINARY_UNSUPPORTED', 'Binary conflict resolution is not supported in the text editor.');
  const absolutePath = resolve(integrationPath, safePath);
  if (!isPathInside(integrationPath, absolutePath)) throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Conflict path escapes the integration worktree: ${safePath}`);
  await writeFile(absolutePath, content, 'utf8');
  await stageRepositoryPaths(integrationPath, [safePath]);
  const remainingConflictFiles = await readTaskIntegrationConflictPaths(integrationPath);
  return { path: safePath, remainingConflictFiles };
}

/** AI 接管前只把当前三栏草稿写入隔离工作区，保留未解决 marker，不暂存也不生成提交。 */
export async function writeTaskIntegrationDraft(integrationPath: string, path: string, content: string): Promise<{ path: string }> {
  const safePath = requireSafeWorkspacePath(path);
  if (content.includes('\0')) throw gitCoreError('ZEUS_TASK_CONFLICT_BINARY_UNSUPPORTED', 'Binary conflict resolution is not supported in the text editor.');
  const absolutePath = resolve(integrationPath, safePath);
  if (!isPathInside(integrationPath, absolutePath)) throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Conflict path escapes the integration worktree: ${safePath}`);
  await writeFile(absolutePath, content, 'utf8');
  return { path: safePath };
}

/** 冲突全部解决后生成合入候选提交；仍有冲突时拒绝继续。 */
export async function completeTaskIntegrationCommit(
  input: {
    integrationPath: string;
    /** 调用方填写的压缩提交说明。 */
    commitMessage?: string;
  } & ({ mode: 'merge' } | ({ mode: 'squash' } & TaskIntegrationCommitContext)),
): Promise<{ resultHeadSha: string }> {
  const conflicts = await readTaskIntegrationConflictPaths(input.integrationPath);
  if (conflicts.length > 0) throw gitCoreError('ZEUS_TASK_WORKSPACE_CONFLICTED', 'Resolve every conflict before completing the integration commit.');
  const localChanges = await readTaskIntegrationLocalChangesState(input.integrationPath);
  if (localChanges) {
    // 来源草稿只形成最终工作区内容，不能被提交进目标分支历史。
    await runGit(input.integrationPath, ['add', '-A']);
    const mergeHead = await readGitStdout(input.integrationPath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
    if (mergeHead) await runGit(input.integrationPath, ['merge', '--quit']);
    const resultHeadSha = await resolveCommit(input.integrationPath, 'HEAD');
    if (resultHeadSha !== localChanges.resultHeadSha) throw gitCoreError('ZEUS_TARGET_HEAD_CHANGED', 'Integration result changed while local source changes were being resolved.');
    return { resultHeadSha };
  }
  /** 已解决冲突之外的新修改必须先暂存，不能在完成合入和清理现场时被遗漏。 */
  const review = await getTaskWorkspaceReview(input.integrationPath);
  if (review.unstagedFiles.length > 0 || review.untrackedFiles.length > 0) {
    throw gitCoreError('ZEUS_TASK_WORKSPACE_DIRTY', '合入现场仍有未暂存或未跟踪文件，请核对并暂存全部有效修改后继续；当前现场已保留。');
  }
  const mergeHead = await readGitStdout(input.integrationPath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  const staged = splitLines(await readGitStdout(input.integrationPath, ['diff', '--cached', '--name-only']));
  if (mergeHead) {
    await runGit(input.integrationPath, ['commit', '--no-edit']);
  } else if (input.mode === 'squash' && staged.length > 0) {
    await commitSquashIntegration(input.integrationPath, input, input.commitMessage);
  } else if (staged.length > 0) {
    throw gitCoreError('ZEUS_TASK_WORKSPACE_DIRTY', '合入现场存在已暂存修改，但原合并状态已丢失；请核对现场后继续，不能忽略这些修改完成交付。');
  }
  return { resultHeadSha: await resolveCommit(input.integrationPath, 'HEAD') };
}

/** 重新校验来源分支提交后只同步本地来源分支；远端推送由独立用户动作完成。 */
export async function finalizeTaskBranchIntegration(input: { repositoryPath: string; integrationPath: string; targetBranch: string; targetHeadSha: string; resultHeadSha: string }): Promise<FinalizedTaskBranchIntegration> {
  const targetBranch = await assertGitBranchFormat(input.repositoryPath, input.targetBranch, 'target branch');
  const resultHeadSha = requireGitObjectId(input.resultHeadSha, 'integration result');
  const targetHeadSha = await readCommitIfPresent(input.repositoryPath, localBranchRef(targetBranch));
  const resolvedTargetHeadSha = targetHeadSha ?? input.targetHeadSha;
  if (resolvedTargetHeadSha !== input.targetHeadSha) throw gitCoreError('ZEUS_TARGET_HEAD_CHANGED', 'Target branch advanced while the integration was being prepared.');

  const localChanges = await readTaskIntegrationLocalChangesState(input.integrationPath);
  if (localChanges && (localChanges.targetHeadSha !== input.targetHeadSha || localChanges.resultHeadSha !== resultHeadSha)) {
    throw gitCoreError('ZEUS_TASK_LOCAL_CHANGE_STATE_INVALID', 'Local source change snapshot does not match the recorded integration commits.');
  }
  const localSync = localChanges
    ? await finalizeTaskIntegrationLocalChanges({ repositoryPath: input.repositoryPath, integrationPath: input.integrationPath, targetBranch, state: localChanges })
    : input.targetHeadSha
      ? await syncLocalTargetBranch({
          repositoryPath: input.repositoryPath,
          integrationPath: input.integrationPath,
          targetBranch,
          targetHeadSha: input.targetHeadSha,
          resultHeadSha,
        })
      : await syncUnbornLocalTargetBranch({ repositoryPath: input.repositoryPath, targetBranch, resultHeadSha });
  // 本地来源分支暂时不安全时保留隔离合入结果，待用户清理原工作区后重试同步。
  if (localSync.localSyncStatus === 'synced') {
    const context = await getGitRepositoryContext(input.repositoryPath);
    const registered = context.worktrees.find((entry) => canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(input.integrationPath));
    if (registered) {
      await removeRegisteredWorktree(context.topLevel, input.integrationPath);
      await rm(input.integrationPath, { recursive: true, force: true });
    }
  }
  return {
    targetBranch,
    targetHeadSha: input.targetHeadSha,
    resultHeadSha,
    remoteName: '',
    remoteHeadSha: null,
    ...localSync,
  };
}

/** 校验未登记的合入目录仍是 Zeus 创建的精确目录形态，避免递归删除任意用户路径。 */
async function assertOrphanTaskIntegrationPath(containerRoot: string, integrationPath: string): Promise<void> {
  const relativePath = relative(containerRoot, integrationPath);
  const segments = relativePath.split(sep);
  const matchesIntegration = segments.length === 3 && segments[1] === '.integration';
  const matchesAttempt = segments.length === 4 && segments[1] === '.integration-attempts';
  if ((!matchesIntegration && !matchesAttempt) || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw gitCoreError('ZEUS_GIT_PATH_INVALID', 'Integration worktree path does not match a Zeus-managed layout.');
  }
  const status = await lstat(integrationPath);
  if (!status.isDirectory() || status.isSymbolicLink()) throw gitCoreError('ZEUS_GIT_PATH_INVALID', 'Integration worktree path is not a physical directory.');
  const [realContainerRoot, realIntegrationPath] = await Promise.all([realpath(containerRoot), realpath(integrationPath)]);
  if (!isPathInside(realContainerRoot, realIntegrationPath)) throw gitCoreError('ZEUS_GIT_PATH_INVALID', 'Integration worktree resolves outside the Zeus worktree container.');
}

/** 回收 Zeus worktree 容器内的临时合入目录，并收敛已丢失 Git 登记的孤儿目录。 */
export async function cleanupTaskIntegrationWorktree(input: { repositoryPath: string; integrationPath: string }): Promise<boolean> {
  const context = await getGitRepositoryContext(input.repositoryPath);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected project is not a Git repository.');
  const integrationPath = resolve(input.integrationPath);
  const containerRoot = resolve(join(dirname(context.topLevel), '.zeus-worktrees'));
  if (!isPathInside(containerRoot, integrationPath)) throw gitCoreError('ZEUS_GIT_PATH_INVALID', 'Integration worktree is outside the Zeus worktree container.');
  const registered = context.worktrees.find((entry) => canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(integrationPath));
  if (registered) {
    await removeRegisteredWorktree(context.topLevel, registered.path, true);
    await rm(integrationPath, { recursive: true, force: true });
  } else {
    const exists = await lstat(integrationPath).then(
      () => true,
      (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      },
    );
    if (!exists) return false;
    await assertOrphanTaskIntegrationPath(containerRoot, integrationPath);
    await removeOrphanWorktree(integrationPath);
  }
  return true;
}

/** 返回当前 worktree 私有 Git 目录中的来源草稿状态文件。 */
async function taskIntegrationLocalChangesStatePath(integrationPath: string): Promise<string> {
  const gitDirectory = await requireGitStdout(integrationPath, ['rev-parse', '--absolute-git-dir']);
  return join(gitDirectory, taskIntegrationLocalChangesStateName);
}

/** 读取并校验隔离现场的来源草稿快照状态。 */
async function readTaskIntegrationLocalChangesState(integrationPath: string): Promise<TaskIntegrationLocalChangesState | null> {
  const statePath = await taskIntegrationLocalChangesStatePath(integrationPath);
  const raw = await readFile(statePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<TaskIntegrationLocalChangesState>;
    const sourceWorktreePath = typeof value.sourceWorktreePath === 'string' && isAbsolute(value.sourceWorktreePath) ? resolve(value.sourceWorktreePath) : '';
    const sourceUntrackedPaths = Array.isArray(value.sourceUntrackedPaths) ? value.sourceUntrackedPaths.map((path) => requireSafeWorkspacePath(String(path))) : null;
    if (!sourceWorktreePath || !sourceUntrackedPaths) throw new Error('来源工作区路径或未跟踪文件清单无效。');
    return {
      sourceWorktreePath,
      targetHeadSha: requireGitObjectId(value.targetHeadSha, 'local changes target head'),
      resultHeadSha: requireGitObjectId(value.resultHeadSha, 'local changes integration result'),
      sourceSnapshotCommitSha: requireGitObjectId(value.sourceSnapshotCommitSha, 'local changes snapshot commit'),
      sourceSnapshotTreeSha: requireGitObjectId(value.sourceSnapshotTreeSha, 'local changes snapshot tree'),
      sourceIndexTreeSha: requireGitObjectId(value.sourceIndexTreeSha, 'local changes index tree'),
      sourceUntrackedPaths,
    };
  } catch (error) {
    throw gitCoreError('ZEUS_TASK_LOCAL_CHANGE_STATE_INVALID', error instanceof Error ? error.message : '来源工作区快照状态无效。');
  }
}

/** 持久保存来源草稿快照，使手工与 AI 续办读取同一事实。 */
async function writeTaskIntegrationLocalChangesState(integrationPath: string, state: TaskIntegrationLocalChangesState): Promise<void> {
  await writeFile(await taskIntegrationLocalChangesStatePath(integrationPath), `${JSON.stringify(state)}\n`, 'utf8');
}

/** 完成安全落地后移除 worktree 私有的来源草稿状态。 */
async function clearTaskIntegrationLocalChangesState(integrationPath: string): Promise<void> {
  await rm(await taskIntegrationLocalChangesStatePath(integrationPath), { force: true });
}

/**
 * 在独立临时 worktree 中复制来源草稿并写成不可见的 Git 对象。
 * 原来源目录和索引全程只读；忽略文件不会参与分支合入。
 */
async function captureTaskIntegrationLocalChanges(input: { repositoryPath: string; integrationPath: string; sourcePath: string; targetHeadSha: string }): Promise<TaskIntegrationLocalChangesSnapshot> {
  const sourceHeadSha = await resolveCommit(input.sourcePath, 'HEAD');
  if (sourceHeadSha !== input.targetHeadSha) throw gitCoreError('ZEUS_TARGET_HEAD_CHANGED', 'Source branch advanced while local changes were being captured.');
  const conflictFiles = await readTaskIntegrationConflictPaths(input.sourcePath);
  if (conflictFiles.length > 0) throw gitCoreError('ZEUS_TARGET_WORKTREE_CONFLICTED', 'Source worktree already contains unresolved conflicts.');
  const sourceIndexTreeSha = requireGitObjectId(await requireGitStdout(input.sourcePath, ['write-tree']), 'source index tree');
  const sourceUntrackedPaths = splitNullRecords((await runGit(input.sourcePath, ['ls-files', '--others', '--exclude-standard', '-z'])).stdout).map((path) => requireSafeWorkspacePath(path));
  for (const path of sourceUntrackedPaths) {
    const entry = await lstat(resolve(input.sourcePath, path));
    if (!entry.isFile() || entry.isSymbolicLink()) throw gitCoreError('ZEUS_TARGET_WORKTREE_UNSUPPORTED', `Source worktree contains an unsupported untracked entry: ${path}`);
  }
  const context = await getGitRepositoryContext(input.repositoryPath);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'Source worktree repository is unavailable.');
  const snapshotRoot = await mkdtemp(join(dirname(input.integrationPath), '.source-snapshot-'));
  const snapshotPath = join(snapshotRoot, 'worktree');
  let registered = false;
  try {
    await runGit(context.topLevel, ['worktree', 'add', '--detach', snapshotPath, input.targetHeadSha]);
    registered = true;
    await applyLocalChangesToTaskWorktree(input.sourcePath, snapshotPath, [], false);
    await runGit(snapshotPath, ['add', '-A']);
    const treeSha = requireGitObjectId(await requireGitStdout(snapshotPath, ['write-tree']), 'source snapshot tree');
    const commitSha = requireGitObjectId(await requireGitStdout(snapshotPath, ['commit-tree', treeSha, '-p', input.targetHeadSha, '-m', 'Zeus 来源工作区临时快照']), 'source snapshot commit');
    return { commitSha, treeSha, indexTreeSha: sourceIndexTreeSha, untrackedPaths: sourceUntrackedPaths };
  } finally {
    if (registered) await removeRegisteredWorktree(context.topLevel, snapshotPath, true).catch(() => undefined);
    await rm(snapshotRoot, { recursive: true, force: true });
  }
}

/** 来源工作区普通快进被重叠草稿阻挡时，在原隔离候选上建立三方冲突现场。 */
async function prepareTaskIntegrationLocalChanges(input: { repositoryPath: string; integrationPath: string; targetBranch: string; targetHeadSha: string; resultHeadSha: string }): Promise<string[]> {
  const context = await getGitRepositoryContext(input.repositoryPath);
  const source = context.worktrees.find((entry) => entry.branch === input.targetBranch) ?? null;
  if (!source) throw gitCoreError('ZEUS_TARGET_WORKTREE_UNAVAILABLE', 'Checked-out source worktree is unavailable.');
  const snapshot = await captureTaskIntegrationLocalChanges({ repositoryPath: input.repositoryPath, integrationPath: input.integrationPath, sourcePath: source.path, targetHeadSha: input.targetHeadSha });
  const state: TaskIntegrationLocalChangesState = {
    sourceWorktreePath: resolve(source.path),
    targetHeadSha: input.targetHeadSha,
    resultHeadSha: input.resultHeadSha,
    sourceSnapshotCommitSha: snapshot.commitSha,
    sourceSnapshotTreeSha: snapshot.treeSha,
    sourceIndexTreeSha: snapshot.indexTreeSha,
    sourceUntrackedPaths: snapshot.untrackedPaths,
  };
  return prepareTaskIntegrationLocalChangesMerge(input.integrationPath, state);
}

/** 把同一来源草稿快照叠加到任务合入提交；真实冲突保留在当前隔离 worktree。 */
async function prepareTaskIntegrationLocalChangesMerge(integrationPath: string, state: TaskIntegrationLocalChangesState): Promise<string[]> {
  const currentHeadSha = await resolveCommit(integrationPath, 'HEAD');
  if (currentHeadSha !== state.resultHeadSha) throw gitCoreError('ZEUS_TARGET_HEAD_CHANGED', 'Integration worktree is not at the recorded task result.');
  await writeTaskIntegrationLocalChangesState(integrationPath, state);
  try {
    await runGitPreservingConflict(integrationPath, ['-c', 'merge.conflictStyle=diff3', 'merge', '--no-ff', '--no-commit', state.sourceSnapshotCommitSha]);
    return readTaskIntegrationConflictPaths(integrationPath);
  } catch (error) {
    await runGit(integrationPath, ['reset', '--hard', state.resultHeadSha]).catch(() => undefined);
    await clearTaskIntegrationLocalChangesState(integrationPath).catch(() => undefined);
    throw error;
  }
}

/** 读取两棵 Git 树之间的完整二进制补丁。 */
async function readTaskIntegrationTreePatch(cwd: string, beforeTree: string, afterTree: string): Promise<string> {
  return readGitDiffAllowChanges(cwd, ['diff', '--binary', beforeTree, afterTree, '--', '.']);
}

/** 读取两棵 Git 树之间的字面量相对路径。 */
async function readTaskIntegrationChangedPaths(cwd: string, beforeTree: string, afterTree: string): Promise<string[]> {
  return splitNullRecords((await runGit(cwd, ['diff', '--name-only', '-z', beforeTree, afterTree, '--', '.'])).stdout).map((path) => requireSafeWorkspacePath(path));
}

/** 只清理已快照且当前仍为未跟踪状态的精确路径，禁止扩大到整个工作区。 */
async function cleanTaskIntegrationUntrackedPaths(cwd: string, paths: string[]): Promise<void> {
  const uniquePaths = Array.from(new Set(paths.map((path) => requireSafeWorkspacePath(path))));
  for (let offset = 0; offset < uniquePaths.length; offset += 128) {
    await runGit(cwd, ['--literal-pathspecs', 'clean', '-fd', '--', ...uniquePaths.slice(offset, offset + 128)]);
  }
}

/** 将树补丁应用为未暂存修改；空补丁不启动 Git 写操作。 */
async function applyTaskIntegrationTreePatch(cwd: string, patch: string): Promise<void> {
  if (patch) await runGit(cwd, ['apply', '--binary', '--whitespace=nowarn', '-'], patch);
}

/** 落地失败时用快照对象恢复来源分支、工作区内容和原暂存区。 */
async function restoreTaskIntegrationLocalChanges(input: { sourcePath: string; integrationPath: string; state: TaskIntegrationLocalChangesState; originalPatch: string; cleanupPaths: string[] }): Promise<void> {
  await runGit(input.sourcePath, ['reset', '--hard', input.state.targetHeadSha]);
  await cleanTaskIntegrationUntrackedPaths(input.sourcePath, input.cleanupPaths);
  await applyTaskIntegrationTreePatch(input.sourcePath, input.originalPatch);
  await runGit(input.sourcePath, ['read-tree', input.state.sourceIndexTreeSha]);
  const restored = await captureTaskIntegrationLocalChanges({ repositoryPath: input.sourcePath, integrationPath: input.integrationPath, sourcePath: input.sourcePath, targetHeadSha: input.state.targetHeadSha });
  if (restored.treeSha !== input.state.sourceSnapshotTreeSha || restored.indexTreeSha !== input.state.sourceIndexTreeSha) {
    throw gitCoreError('ZEUS_TARGET_WORKTREE_RESTORE_FAILED', 'Source worktree recovery did not reproduce the protected snapshot.');
  }
}

/**
 * 目标分支只推进到任务提交，再把用户确认后的组合内容落回为未暂存草稿。
 * 写入前后都使用 Git 树校验；任一步失败会恢复原来源现场。
 */
async function finalizeTaskIntegrationLocalChanges(input: { repositoryPath: string; integrationPath: string; targetBranch: string; state: TaskIntegrationLocalChangesState }): Promise<TaskIntegrationLocalSync> {
  const conflictFiles = await readTaskIntegrationConflictPaths(input.integrationPath);
  if (conflictFiles.length > 0) {
    return { localSyncStatus: 'pending', localHeadSha: input.state.targetHeadSha, localWorktreePath: input.state.sourceWorktreePath, conflictFiles };
  }
  const context = await getGitRepositoryContext(input.repositoryPath);
  const source = context.worktrees.find((entry) => entry.branch === input.targetBranch && canonicalFilesystemPath(entry.path) === canonicalFilesystemPath(input.state.sourceWorktreePath));
  if (!source) throw gitCoreError('ZEUS_TARGET_WORKTREE_CHANGED', 'Source branch is no longer checked out in its protected worktree.');
  const current = await captureTaskIntegrationLocalChanges({ repositoryPath: input.repositoryPath, integrationPath: input.integrationPath, sourcePath: source.path, targetHeadSha: input.state.targetHeadSha });
  if (current.treeSha !== input.state.sourceSnapshotTreeSha || current.indexTreeSha !== input.state.sourceIndexTreeSha) {
    throw gitCoreError('ZEUS_TARGET_WORKTREE_CHANGED', 'Source worktree changed while local conflicts were being resolved.');
  }
  await runGit(input.integrationPath, ['add', '-A']);
  const remaining = await readTaskIntegrationConflictPaths(input.integrationPath);
  if (remaining.length > 0) return { localSyncStatus: 'pending', localHeadSha: input.state.targetHeadSha, localWorktreePath: source.path, conflictFiles: remaining };
  const mergeHeadSha = await readGitStdout(input.integrationPath, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  if (mergeHeadSha) await runGit(input.integrationPath, ['merge', '--quit']);
  const combinedTreeSha = requireGitObjectId(await requireGitStdout(input.integrationPath, ['write-tree']), 'resolved local changes tree');
  const [originalPatch, combinedPatch, originalPaths, combinedPaths] = await Promise.all([
    readTaskIntegrationTreePatch(input.integrationPath, input.state.targetHeadSha, input.state.sourceSnapshotTreeSha),
    readTaskIntegrationTreePatch(input.integrationPath, input.state.resultHeadSha, combinedTreeSha),
    readTaskIntegrationChangedPaths(input.integrationPath, input.state.targetHeadSha, input.state.sourceSnapshotTreeSha),
    readTaskIntegrationChangedPaths(input.integrationPath, input.state.resultHeadSha, combinedTreeSha),
  ]);
  const cleanupPaths = Array.from(new Set([...input.state.sourceUntrackedPaths, ...originalPaths, ...combinedPaths]));
  try {
    await runGit(source.path, ['reset', '--hard', input.state.targetHeadSha]);
    await cleanTaskIntegrationUntrackedPaths(source.path, cleanupPaths);
    await runGit(source.path, ['merge', '--ff-only', input.state.resultHeadSha]);
    await applyTaskIntegrationTreePatch(source.path, combinedPatch);
    const verified = await captureTaskIntegrationLocalChanges({ repositoryPath: input.repositoryPath, integrationPath: input.integrationPath, sourcePath: source.path, targetHeadSha: input.state.resultHeadSha });
    if (verified.treeSha !== combinedTreeSha) throw gitCoreError('ZEUS_TARGET_WORKTREE_VERIFICATION_FAILED', 'Resolved source worktree content does not match the isolated result.');
  } catch (error) {
    try {
      await restoreTaskIntegrationLocalChanges({ sourcePath: source.path, integrationPath: input.integrationPath, state: input.state, originalPatch, cleanupPaths });
    } catch (restoreError) {
      throw gitCoreError('ZEUS_TARGET_WORKTREE_RESTORE_FAILED', `Source worktree recovery requires attention: ${commandFailureDetail(restoreError)}`);
    }
    throw error;
  }
  await runGit(input.integrationPath, ['reset', '--hard', input.state.resultHeadSha]);
  await clearTaskIntegrationLocalChangesState(input.integrationPath);
  return { localSyncStatus: 'synced', localHeadSha: input.state.resultHeadSha, localWorktreePath: source.path, conflictFiles: [] };
}

/** 首次交付原子创建来源分支，并让已检出目录保留全部文件内容为相对新 HEAD 的本地修改。 */
async function syncUnbornLocalTargetBranch(input: { repositoryPath: string; targetBranch: string; resultHeadSha: string }): Promise<TaskIntegrationLocalSync> {
  const context = await getGitRepositoryContext(input.repositoryPath);
  const checkedOut = context.worktrees.find((entry) => entry.branch === input.targetBranch) ?? null;
  const targetRef = localBranchRef(input.targetBranch);
  const currentHeadSha = await readCommitIfPresent(context.topLevel, targetRef);
  if (currentHeadSha) return { localSyncStatus: 'pending', localHeadSha: currentHeadSha, localWorktreePath: checkedOut?.path ?? null, conflictFiles: [] };
  try {
    /** create 指令在引用已出现时失败，避免首次交付覆盖并发产生的真实提交。 */
    await runGit(context.topLevel, ['update-ref', '--stdin'], `create ${targetRef} ${input.resultHeadSha}\n`);
    if (checkedOut) {
      try {
        /** mixed reset 只建立新 HEAD 的索引基线，不覆盖来源目录里的任何文件。 */
        await runGit(checkedOut.path, ['reset', '--mixed', input.resultHeadSha]);
      } catch (error) {
        /** 索引同步失败时撤销刚创建的引用，使同一次交付可以安全重试。 */
        await runGit(context.topLevel, ['update-ref', '--stdin'], `delete ${targetRef} ${input.resultHeadSha}\n`).catch(() => undefined);
        throw error;
      }
    }
  } catch {
    const observedHeadSha = await readCommitIfPresent(context.topLevel, targetRef);
    return { localSyncStatus: 'pending', localHeadSha: observedHeadSha ?? '', localWorktreePath: checkedOut?.path ?? null, conflictFiles: [] };
  }
  return { localSyncStatus: 'synced', localHeadSha: input.resultHeadSha, localWorktreePath: checkedOut?.path ?? null, conflictFiles: [] };
}

/** 本地合入完成后尽力同步来源分支；任何本地风险都降级为待同步，不反写用户现场。 */
async function syncLocalTargetBranch(input: { repositoryPath: string; integrationPath: string; targetBranch: string; targetHeadSha: string; resultHeadSha: string }): Promise<TaskIntegrationLocalSync> {
  const context = await getGitRepositoryContext(input.repositoryPath);
  const checkedOut = context.worktrees.find((entry) => entry.branch === input.targetBranch) ?? null;
  if (checkedOut) {
    try {
      // Git 会保留不受快进影响的本机改动，并在可能覆盖改动时自行拒绝；不要把任意脏文件都误判成合入失败。
      await runGit(checkedOut.path, ['merge', '--ff-only', input.resultHeadSha]);
      const localHeadSha = await resolveCommit(checkedOut.path, 'HEAD');
      return localHeadSha === input.resultHeadSha
        ? { localSyncStatus: 'synced', localHeadSha, localWorktreePath: checkedOut.path, conflictFiles: [] }
        : { localSyncStatus: 'pending', localHeadSha, localWorktreePath: checkedOut.path, conflictFiles: [] };
    } catch {
      const review = await getTaskWorkspaceReview(checkedOut.path).catch(() => null);
      if (review && !review.clean && review.conflictFiles.length === 0 && review.headSha === input.targetHeadSha) {
        try {
          const conflictFiles = await prepareTaskIntegrationLocalChanges(input);
          if (conflictFiles.length > 0) {
            return { localSyncStatus: 'pending', localHeadSha: review.headSha, localWorktreePath: checkedOut.path, conflictFiles };
          }
          const state = await readTaskIntegrationLocalChangesState(input.integrationPath);
          if (state) return finalizeTaskIntegrationLocalChanges({ repositoryPath: input.repositoryPath, integrationPath: input.integrationPath, targetBranch: input.targetBranch, state });
        } catch {
          // 无法安全快照或落回时继续保留隔离候选，不触碰来源现场。
        }
      }
      const localHeadSha = await resolveCommit(input.repositoryPath, localBranchRef(input.targetBranch)).catch(() => input.targetHeadSha);
      return {
        localSyncStatus: localHeadSha === input.resultHeadSha ? 'synced' : 'pending',
        localHeadSha,
        localWorktreePath: checkedOut.path,
        conflictFiles: [],
      };
    }
  }

  const currentLocalHead = await readCommitIfPresent(input.repositoryPath, localBranchRef(input.targetBranch));
  try {
    if (currentLocalHead) {
      const { localOnly } = await compareCommits(input.repositoryPath, input.resultHeadSha, currentLocalHead);
      if (localOnly > 0) {
        return { localSyncStatus: 'pending', localHeadSha: currentLocalHead, localWorktreePath: null, conflictFiles: [] };
      }
      await runGit(input.repositoryPath, ['update-ref', `refs/heads/${input.targetBranch}`, input.resultHeadSha, currentLocalHead]);
    } else {
      await runGit(input.repositoryPath, ['update-ref', `refs/heads/${input.targetBranch}`, input.resultHeadSha]);
    }
  } catch {
    const localHeadSha = await resolveCommit(input.repositoryPath, localBranchRef(input.targetBranch)).catch(() => currentLocalHead ?? input.targetHeadSha);
    return {
      localSyncStatus: localHeadSha === input.resultHeadSha ? 'synced' : 'pending',
      localHeadSha,
      localWorktreePath: null,
      conflictFiles: [],
    };
  }
  return { localSyncStatus: 'synced', localHeadSha: input.resultHeadSha, localWorktreePath: null, conflictFiles: [] };
}

export type HighRiskGitOperation = 'commit' | 'stash' | 'apply_stash' | 'rollback' | 'branch' | 'switch_branch' | 'pull' | 'push';
export type GitOperationConfirmationStatus = 'pending' | 'confirmed' | 'rejected';

export interface CreateGitOperationConfirmationInput {
  operation: HighRiskGitOperation;
  cwd: string;
  reason: string;
  message?: string;
}

export interface GitOperationConfirmation extends CreateGitOperationConfirmationInput {
  id: string;
  status: GitOperationConfirmationStatus;
  riskLevel: 'high';
  confirmationText: string;
  createdAt: string;
  expiresAt: string;
  confirmedAt?: string;
  rejectedAt?: string;
  rejectedReason?: string;
}

export interface CreateGitOperationConfirmationOptions {
  createdAt?: Date;
  ttlMs?: number;
}

export interface GitRunnerResult {
  stdout: string;
  stderr: string;
}

export type GitCommandRunner = (cwd: string, args: string[]) => Promise<GitRunnerResult>;

export interface ExecuteHighRiskGitOperationInput {
  confirmation: GitOperationConfirmation;
  operation: HighRiskGitOperation;
  message?: string;
  branchName?: string;
  baseRef?: string;
  stashRef?: string;
  remote?: string;
  targetRef?: string;
  runner?: GitCommandRunner;
}

export interface ExecutedGitOperationResult extends GitRunnerResult {
  operation: HighRiskGitOperation;
  cwd: string;
  args: string[];
}

/**
 * 为 Git 写操作创建二次确认记录；该函数只生成确认意图，不执行任何 Git 命令。
 */
export function createGitOperationConfirmation(input: CreateGitOperationConfirmationInput, options: CreateGitOperationConfirmationOptions = {}): GitOperationConfirmation {
  const createdAtDate = options.createdAt ?? new Date();
  const ttlMs = options.ttlMs ?? 10 * 60 * 1000;
  const createdAt = createdAtDate.toISOString();
  const expiresAt = new Date(createdAtDate.getTime() + ttlMs).toISOString();
  return {
    ...input,
    id: `git-confirm-${createdAt}-${input.operation}`.replace(/[^a-zA-Z0-9_-]/g, '-'),
    status: 'pending',
    riskLevel: 'high',
    confirmationText: gitConfirmationText(input.operation),
    createdAt,
    expiresAt,
  };
}

/** 将等待确认的 Git 操作标记为已确认，调用方拿到确认后才能执行真实 Git 写命令。 */
export function confirmGitOperation(confirmation: GitOperationConfirmation, confirmedAt = new Date()): GitOperationConfirmation {
  return {
    ...confirmation,
    status: 'confirmed',
    confirmedAt: confirmedAt.toISOString(),
  };
}

/** 将等待确认的 Git 操作标记为已拒绝；拒绝只记录用户意图，不执行任何 Git 写命令。 */
export function rejectGitOperation(confirmation: GitOperationConfirmation, rejectedAt = new Date(), rejectedReason?: string): GitOperationConfirmation {
  return {
    ...confirmation,
    status: 'rejected',
    rejectedAt: rejectedAt.toISOString(),
    rejectedReason,
  };
}

/** 判断 Git 高风险确认是否已过期；过期确认不能再用于执行写操作。 */
export function isGitConfirmationExpired(confirmation: GitOperationConfirmation, now = new Date()): boolean {
  return now.getTime() >= new Date(confirmation.expiresAt).getTime();
}

function gitConfirmationText(operation: HighRiskGitOperation): string {
  const labels: Record<HighRiskGitOperation, string> = {
    commit: 'Git commit',
    stash: 'Git stash',
    apply_stash: 'Git stash apply',
    rollback: 'Git rollback',
    branch: 'Git branch',
    switch_branch: 'Git switch',
    pull: 'Git pull',
    push: 'Git push',
  };
  return `确认执行 ${labels[operation]}`;
}

/** 在确认完成后执行受控 Git 写操作；参数由白名单构造，调用方不能传入任意 git 子命令。 */
export async function executeHighRiskGitOperation(input: ExecuteHighRiskGitOperationInput): Promise<ExecutedGitOperationResult> {
  if (input.confirmation.status !== 'confirmed') {
    throw new Error('Git operation requires a confirmed confirmation');
  }
  if (input.confirmation.operation !== input.operation) {
    throw new Error('Git operation must match the confirmed operation');
  }
  const args = buildHighRiskGitOperationArgs(input);
  const runner = input.runner ?? defaultGitCommandRunner;
  const output = await runner(input.confirmation.cwd, args);
  return {
    operation: input.operation,
    cwd: input.confirmation.cwd,
    args,
    stdout: output.stdout,
    stderr: output.stderr,
  };
}

function buildHighRiskGitOperationArgs(input: ExecuteHighRiskGitOperationInput): string[] {
  switch (input.operation) {
    case 'commit':
      return ['commit', '-m', requireSafeGitText(input.message ?? input.confirmation.message, 'commit message')];
    case 'stash':
      return ['stash', 'push', '-m', requireSafeGitText(input.message ?? input.confirmation.message ?? input.confirmation.reason, 'stash message')];
    case 'apply_stash':
      return ['stash', 'apply', requireSafeGitRef(input.stashRef ?? 'stash@{0}', 'stash ref')];
    case 'rollback':
      return ['restore', '--source', requireSafeGitRef(input.targetRef ?? 'HEAD', 'rollback ref'), '--', '.'];
    case 'branch':
      return ['switch', '-c', requireSafeGitRef(input.branchName, 'branch name'), ...(input.baseRef ? [requireSafeGitRef(input.baseRef, 'base ref')] : [])];
    case 'switch_branch':
      return ['switch', requireSafeGitRef(input.branchName, 'branch name')];
    case 'pull':
      return ['pull', '--ff-only', requireSafeGitRef(input.remote ?? 'origin', 'remote'), requireSafeGitRef(input.targetRef ?? 'HEAD', 'pull ref')];
    case 'push':
      return ['push', requireSafeGitRef(input.remote ?? 'origin', 'remote'), requireSafeGitRef(input.targetRef ?? 'HEAD', 'push ref')];
  }
}

function requireSafeGitText(value: string | undefined, label: string): string {
  const normalized = value?.trim() ?? '';
  if (!normalized) throw new Error(`Git ${label} is required`);
  if (normalized.includes('\0')) throw new Error(`Git ${label} contains unsafe characters`);
  return normalized;
}

function requireSafeGitRef(value: string | undefined, label: string): string {
  const normalized = value?.trim() ?? '';
  if (!normalized) throw new Error(`Git ${label} is required`);
  if (!/^[A-Za-z0-9._/@{}:+~-]+$/u.test(normalized) || normalized.includes('..') || normalized.startsWith('-')) {
    throw new Error(`Git ${label} contains unsafe characters`);
  }
  return normalized;
}

function requireGitObjectId(value: string | undefined, label: string): string {
  const normalized = value?.trim() ?? '';
  if (!/^[0-9a-f]{40,64}$/u.test(normalized)) throw gitCoreError('ZEUS_GIT_OBJECT_ID_INVALID', `Git ${label} must be an exact object ID.`);
  return normalized;
}

/** 分支名称只服从 Git 自身规则，避免手写字符白名单拒绝中文或 # 等合法字符。 */
async function assertGitBranchFormat(cwd: string, branchName: string | undefined, label: string): Promise<string> {
  const normalized = branchName?.trim() ?? '';
  if (!normalized) throw gitCoreError('ZEUS_GIT_BRANCH_REQUIRED', `Git ${label} is required.`);
  try {
    await execFileAsync('git', ['check-ref-format', '--branch', normalized], { cwd });
  } catch {
    throw gitCoreError('ZEUS_GIT_BRANCH_INVALID', `Invalid Git ${label}: ${normalized}`);
  }
  return normalized;
}

function localBranchRef(branchName: string): string {
  return `refs/heads/${branchName}`;
}

/** 创建不挂到任何引用的确定性空提交，只为旧版 Git 建立 linked worktree 和空树比较基线。 */
async function createEmptyRootCommit(cwd: string): Promise<string> {
  /** mktree 会把空树写入对象库，后续 diff/show 可以按普通 Git 对象读取。 */
  const emptyTreeSha = requireGitObjectId((await runGit(cwd, ['mktree'], '')).stdout.trim(), 'empty tree');
  /** 内部对象使用固定身份和时间，既不依赖用户 Git 配置，也不会产生重复对象。 */
  const execution = projectGitExecution.getStore();
  return projectGitExecution.run(
    {
      ...execution,
      env: {
        ...execution?.env,
        GIT_AUTHOR_NAME: 'Zeus',
        GIT_AUTHOR_EMAIL: 'zeus@localhost',
        GIT_COMMITTER_NAME: 'Zeus',
        GIT_COMMITTER_EMAIL: 'zeus@localhost',
        GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
        GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
      },
    },
    async () => requireGitObjectId((await runGit(cwd, ['commit-tree', emptyTreeSha, '-m', 'Zeus 空仓库工作树起点'])).stdout.trim(), 'empty root commit'),
  );
}

/** 在兼容旧版 Git 的前提下创建 orphan linked worktree，不向用户分支历史写入引导提交。 */
async function createUnbornTaskWorktree(repositoryPath: string, worktreePath: string, branchName: string): Promise<void> {
  const bootstrapSha = await createEmptyRootCommit(repositoryPath);
  await runGit(repositoryPath, ['worktree', 'add', '--detach', worktreePath, bootstrapSha]);
  try {
    await runGit(worktreePath, ['checkout', '--orphan', branchName]);
  } catch (error) {
    await removeRegisteredWorktree(repositoryPath, worktreePath, true).catch(() => undefined);
    throw error;
  }
}

/** 两端共用 Git 进程边界，保留取消状态与脱敏的命令诊断。 */
async function defaultGitCommandRunner(cwd: string, args: string[], input?: string): Promise<GitRunnerResult> {
  const execution = projectGitExecution.getStore();
  execution?.signal?.throwIfAborted();
  // 由实际参数生成命令；先耐久记录调用，再启动 Git，失败和中断也能追溯。
  const record = await execution?.onCommand?.(formatGitCommand(args, input !== undefined), { cwd: redactGitOutput(cwd), startedAt: performance.timeOrigin + performance.now() });
  execution?.signal?.throwIfAborted();
  return new Promise((resolveResult, reject) => {
    const child =
      process.platform === 'win32'
        ? spawnManagedProcess('git', args, {
            cwd,
            env: businessProcessEnvironment({ ...process.env, GIT_TERMINAL_PROMPT: '0', ...execution?.env }),
          })
        : spawn('git', args, {
            cwd,
            detached: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: businessProcessEnvironment({ ...process.env, GIT_TERMINAL_PROMPT: '0', ...execution?.env }),
          });
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let stopped: string | undefined;
    let launchError: Error | undefined;
    /** 保留输出完成行的到达时序，跨进程块的凭据先拼全再脱敏。 */
    const output: ProjectGitConsoleOutput[] = [];
    const partial = { stdout: '', stderr: '' };
    let remaining = 64 * 1024;
    let truncated = false;
    let written = 0;
    let recordedTruncation = false;
    let pendingConsoleWrite = Promise.resolve();
    let consoleWriteError: unknown;
    /** 合并短时间内的完整输出行，长操作执行时控制台也能读取进度。 */
    const flushConsole = () => {
      if (!record || (written === output.length && truncated === recordedTruncation)) return;
      const pending = output.slice(written);
      const clipped = truncated;
      written = output.length;
      recordedTruncation = clipped;
      pendingConsoleWrite = pendingConsoleWrite
        .then(() => record(pending, clipped))
        .catch((error: unknown) => {
          consoleWriteError ??= error;
        });
    };
    const saveOutput = (stream: ProjectGitConsoleOutput['stream'], text: string) => {
      if (!record || !text) return;
      const clean = redactGitOutput(text).replaceAll('\0', '\uFFFD');
      if (remaining > 0) output.push({ at: performance.timeOrigin + performance.now(), stream, text: clean.slice(0, remaining) });
      if (clean.length > remaining) truncated = true;
      remaining = Math.max(0, remaining - clean.length);
    };
    const stop = (reason: string) => {
      stopped ??= reason;
      // 同时终止 SSH、凭据助手等子进程，防止取消后仍在后台写入。
      try {
        if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        /* 进程可能已经退出。 */
      }
    };
    const cancel = () => stop('Git 操作已中止。');
    const timer = setTimeout(() => stop('ETIMEDOUT: Git 操作超过两分钟。'), 120_000);
    const consoleTimer = record ? setInterval(flushConsole, 400) : undefined;
    execution?.signal?.addEventListener('abort', cancel, { once: true });
    if (execution?.signal?.aborted) cancel();
    const cleanup = () => {
      clearTimeout(timer);
      clearInterval(consoleTimer);
      execution?.signal?.removeEventListener('abort', cancel);
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    if (input !== undefined) {
      child.stdin.setDefaultEncoding('utf8');
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
    const append = (text: string, error: boolean) => {
      bytes += Buffer.byteLength(text);
      if (bytes > 10 * 1024 * 1024) {
        stop('Git 输出超过 10 MB 上限。');
        return;
      }
      const stream = error ? 'stderr' : 'stdout';
      if (error) stderr += text;
      else stdout += text;
      if (!record) return;
      if (!remaining) {
        truncated = true;
        return;
      }
      const buffered = partial[stream] + text;
      const end = Math.max(buffered.lastIndexOf('\n'), buffered.lastIndexOf('\r')) + 1;
      saveOutput(stream, buffered.slice(0, end));
      partial[stream] = buffered.slice(end);
    };
    child.stdout.on('data', (text: string) => append(text, false));
    child.stderr.on('data', (text: string) => append(text, true));
    child.once('error', (error) => {
      launchError = error;
    });
    child.once('close', (code) => {
      cleanup();
      saveOutput('stdout', partial.stdout);
      saveOutput('stderr', partial.stderr);
      if (launchError || stopped) saveOutput('stderr', (launchError?.message ?? stopped) + '\n');
      flushConsole();
      void pendingConsoleWrite.then(() => {
        if (consoleWriteError) reject(consoleWriteError);
        else if (launchError) reject(launchError);
        else if (stopped || code !== 0)
          reject(
            Object.assign(gitCoreError('ZEUS_GIT_COMMAND_FAILED', stopped ?? (stderr || `Git 命令退出码：${code}`), [formatGitCommand(args, input !== undefined), `退出码：${code}`, stdout, stderr].filter(Boolean).join('\n')), {
              interrupted: Boolean(stopped),
              stdout: redactGitOutput(stdout),
              stderr: redactGitOutput(stderr),
            }),
          );
        else resolveResult({ stdout, stderr });
      }, reject);
    });
  });
}

/** 命令仅用于展示；参数按 shell 单引号转义，敏感信息先经过统一脱敏。 */
function formatGitCommand(args: string[], hasInput: boolean): string {
  /** 保留参数边界，避免空格、引号或命令替换字符改变展示语义。 */
  const words = args.map((argument) => {
    /** 凭据不进入耐久账本，真实执行仍使用未经修改的参数。 */
    const safe = redactGitOutput(argument);
    return /^[A-Za-z0-9_./:@%+=,-]+$/u.test(safe) ? safe : `'${safe.replaceAll("'", "'\\''")}'`;
  });
  return `git ${words.join(' ')}${hasInput ? ' # input via stdin' : ''}`;
}

/** 保留 Git 执行器的完整错误，启动失败也附带实际请求的命令。 */
async function runGit(cwd: string, args: string[], input?: string): Promise<GitRunnerResult> {
  try {
    return await defaultGitCommandRunner(cwd, args, input);
  } catch (error) {
    if ((error as { code?: string }).code === 'ZEUS_GIT_COMMAND_FAILED') throw error;
    const message = error instanceof Error ? error.message : 'Git command failed.';
    /** 详情保留实际失败命令与输出，摘要仍沿用统一错误解释。 */
    const output = error as { stdout?: string; stderr?: string };
    throw gitCoreError('ZEUS_GIT_COMMAND_FAILED', message, [formatGitCommand(args, input !== undefined), output.stdout, output.stderr || message].filter(Boolean).join('\n'));
  }
}

/** 已跟踪文件使用 update，避免被父目录忽略规则拦截；新文件仍遵守忽略规则。 */
async function stageRepositoryPaths(cwd: string, paths: string[]): Promise<GitRunnerResult> {
  if (!paths.length) return { stdout: '', stderr: '' };
  /** Git 返回确切文件名，保留特殊字符及已暂存删除，不扩大用户选择。 */
  const [trackedResult, untrackedResult, stagedResult] = await Promise.all([
    runGit(cwd, ['--literal-pathspecs', 'ls-files', '--cached', '-z', '--', ...paths]),
    runGit(cwd, ['--literal-pathspecs', 'ls-files', '--others', '--exclude-standard', '-z', '--', ...paths]),
    runGit(cwd, ['--literal-pathspecs', 'diff', '--cached', '--name-only', '--no-renames', '-z', '--', ...paths]),
  ]);
  /** 未解决冲突的多个 index stage 可能返回同一路径，暂存时只处理一次。 */
  const tracked = [...new Set(splitNullRecords(trackedResult.stdout))];
  /** 只有 Git 确认未被忽略的新文件可以纳入暂存。 */
  const untracked = splitNullRecords(untrackedResult.stdout);
  /** 已暂存删除无需再次 add，但仍是有效选择。 */
  const known = [...tracked, ...untracked, ...splitNullRecords(stagedResult.stdout)];
  if (paths.some((path) => !known.some((file) => file === path || file.startsWith(`${path}/`)))) throw gitCoreError('ZEUS_GIT_SELECTION_CHANGED', '所选文件已变化或被忽略，请刷新后重新选择。');
  /** 合并两次 Git 输出，普通暂存入口仍可展示真实操作结果。 */
  const results: GitRunnerResult[] = [];
  if (tracked.length) results.push(await runGit(cwd, ['--literal-pathspecs', 'add', '-u', '--', ...tracked]));
  if (untracked.length) results.push(await runGit(cwd, ['--literal-pathspecs', 'add', '-A', '--', ...untracked]));
  return combineGitRunnerResults(...results);
}

async function gitCommitIsAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['merge-base', '--is-ancestor', ancestor, descendant], { cwd, env: { ...process.env, ...projectGitExecution.getStore()?.env } });
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return false;
    const message = error instanceof Error ? error.message : 'Git ancestry check failed.';
    throw gitCoreError('ZEUS_GIT_COMMAND_FAILED', message);
  }
}

/** 合并类命令遇到真实冲突时保留现场并返回输出；其他失败仍按错误处理。 */
async function runGitPreservingConflict(cwd: string, args: string[], pausedKind?: ProjectGitIntegrationKind): Promise<GitRunnerResult> {
  try {
    return await runGit(cwd, args);
  } catch (error) {
    if (projectGitExecution.getStore()?.signal?.aborted || (error as { interrupted?: boolean }).interrupted) throw error;
    const status = await getGitStatus(cwd).catch(() => emptyGitStatus());
    if (status.conflictFiles.length === 0 && (!pausedKind || (await readIntegrationState(cwd)) !== pausedKind)) throw error;
    const candidate = error as { stdout?: unknown; stderr?: unknown; message?: unknown };
    return {
      stdout: typeof candidate.stdout === 'string' ? candidate.stdout : '',
      stderr: typeof candidate.stderr === 'string' ? candidate.stderr : typeof candidate.message === 'string' ? candidate.message : 'Git operation stopped on conflicts.',
    };
  }
}

async function requireGitStdout(cwd: string, args: string[]): Promise<string> {
  /** 内部探测不占用操作控制台，仍复用取消和错误处理。 */
  const execution = projectGitExecution.getStore();
  const result = execution?.onCommand ? await projectGitExecution.run({ ...execution, onCommand: undefined }, () => runGit(cwd, args)) : await runGit(cwd, args);
  return result.stdout.trim();
}

async function resolveCommit(cwd: string, ref: string): Promise<string> {
  const normalized = requireSafeGitText(ref, 'Git revision');
  try {
    return await requireGitStdout(cwd, ['rev-parse', '--verify', '--end-of-options', `${normalized}^{commit}`]);
  } catch {
    throw gitCoreError('ZEUS_GIT_REF_NOT_FOUND', `Git ref does not resolve to a commit: ${normalized}`);
  }
}

async function assertNamedBranchExists(cwd: string, branchName: string, label = 'branch name'): Promise<string> {
  const branch = await assertGitBranchFormat(cwd, branchName, label);
  const exists = await readGitStdout(cwd, ['show-ref', '--verify', '--hash', localBranchRef(branch)]);
  if (!exists) throw gitCoreError('ZEUS_GIT_BRANCH_NOT_FOUND', `Local branch does not exist: ${branch}`);
  return branch;
}

/** 校验一次远端刷新快照中的分支，并返回不含远端名前缀的业务分支名。 */
async function assertRemoteBranchExists(cwd: string, remoteRef: string, expectedBranch?: string): Promise<string> {
  const normalized = remoteRef.trim();
  const separator = normalized.indexOf('/');
  if (separator <= 0) throw gitCoreError('ZEUS_TASK_SOURCE_BRANCH_INVALID', `Remote source branch is invalid: ${normalized}`);
  const remoteName = requireSafeGitRef(normalized.slice(0, separator), 'remote');
  const branch = await assertGitBranchFormat(cwd, expectedBranch?.trim() || normalized.slice(separator + 1), 'source branch');
  if (normalized !== `${remoteName}/${branch}`) throw gitCoreError('ZEUS_TASK_SOURCE_BRANCH_INVALID', `Remote source branch does not match its selected remote: ${normalized}`);
  const exists = await readGitStdout(cwd, ['show-ref', '--verify', '--hash', `refs/remotes/${remoteName}/${branch}`]);
  if (!exists) throw gitCoreError('ZEUS_GIT_BRANCH_NOT_FOUND', `Remote branch does not exist in the refreshed snapshot: ${normalized}`);
  return branch;
}

async function readCommitIfPresent(cwd: string, ref: string): Promise<string | null> {
  const stdout = await readGitStdout(cwd, ['rev-parse', '--verify', `${ref}^{commit}`]);
  return /^[0-9a-f]{40,64}$/u.test(stdout) ? stdout : null;
}

async function compareCommits(
  cwd: string,
  remoteCommit: string,
  localCommit: string,
): Promise<{
  remoteOnly: number;
  localOnly: number;
}> {
  const [remoteOnlyText = '0', localOnlyText = '0'] = (await requireGitStdout(cwd, ['rev-list', '--left-right', '--count', `${remoteCommit}...${localCommit}`])).split(/\s+/u);
  return {
    remoteOnly: Number.parseInt(remoteOnlyText, 10) || 0,
    localOnly: Number.parseInt(localOnlyText, 10) || 0,
  };
}

function parseGitWorktreeList(stdout: string): GitWorktreeEntry[] {
  const entries: GitWorktreeEntry[] = [];
  let current: GitWorktreeEntry | null = null;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (current) entries.push(current);
      current = {
        path: line.slice('worktree '.length),
        headSha: '',
        branch: null,
        bare: false,
        detached: false,
        locked: false,
        prunable: false,
      };
    } else if (!current) {
      continue;
    } else if (line.startsWith('HEAD ')) {
      current.headSha = line.slice('HEAD '.length);
    } else if (line.startsWith('branch refs/heads/')) {
      current.branch = line.slice('branch refs/heads/'.length);
    } else if (line === 'bare') {
      current.bare = true;
    } else if (line === 'detached') {
      current.detached = true;
    } else if (line.startsWith('locked')) {
      current.locked = true;
    } else if (line.startsWith('prunable')) {
      current.prunable = true;
    }
  }
  if (current) entries.push(current);
  return entries;
}

function buildTaskWorktreePath(topLevel: string, projectSlug: string, taskCode: string, workspaceId: string): string {
  const root = join(dirname(topLevel), '.zeus-worktrees');
  const safeProject = safePathSegment(projectSlug || basename(topLevel));
  const safeTask = safePathSegment(taskCode);
  const safeWorkspace = safePathSegment(workspaceId).slice(-16) || 'workspace';
  return join(root, safeProject, safeWorkspace, safeTask);
}

function safePathSegment(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[^\p{Letter}\p{Number}._-]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 64);
}

/** 校验工作区相对路径并保留原始文件名，首尾空白也是合法路径的一部分。 */
function requireSafeWorkspacePath(value: string): string {
  if (!value || isAbsolute(value) || value === '..' || value.startsWith(`..${sep}`) || relative('.', value).startsWith(`..${sep}`) || value.includes('\0')) {
    throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Invalid workspace-relative path: ${value}`);
  }
  return value;
}

/** 项目显式使用本地 Prettier 时，只整理本次提交选中的现存普通文件。 */
async function formatTaskCommitPaths(cwd: string, selectedPaths: string[]): Promise<string[]> {
  if (!(await projectDeclaresPrettier(cwd))) return [];

  const prettierPath = await resolveTaskPrettierPath(cwd);
  if (!prettierPath) throw gitCoreError('ZEUS_TASK_PRECOMMIT_FORMAT_UNAVAILABLE', '项目配置了 Prettier，但仓库尚未安装本地 Prettier。请先安装项目依赖再提交。');
  const prettierEntrypoint = await resolveTaskPrettierEntrypoint(prettierPath);
  if (!prettierEntrypoint) throw gitCoreError('ZEUS_TASK_PRECOMMIT_FORMAT_UNAVAILABLE', '项目配置了 Prettier，但本地 Prettier 入口无法解析。请先安装项目依赖再提交。');

  const existingFiles: string[] = [];
  const before = new Map<string, Buffer>();
  for (const path of selectedPaths) {
    const absolutePath = resolve(cwd, path);
    if (!isPathInside(cwd, absolutePath)) throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Workspace path escapes the task worktree: ${path}`);
    const entry = await lstat(absolutePath).catch(() => null);
    // 符号链接不交给格式化器，避免跟随链接改写任务工作区之外的目标。
    if (!entry?.isFile() || entry.isSymbolicLink()) continue;
    existingFiles.push(path);
    before.set(path, await readFile(absolutePath));
  }
  if (existingFiles.length === 0) return [];

  const ignorePath = join(cwd, '.prettierignore');
  const ignoreEntry = await lstat(ignorePath).catch(() => null);
  const commonArgs = [...(ignoreEntry?.isFile() ? ['--ignore-path', '.prettierignore'] : []), '--ignore-unknown'];
  const absoluteFiles = existingFiles.map((path) => resolve(cwd, path));
  const prettierEnvironment = process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
  try {
    await execFileAsync(process.execPath, [prettierEntrypoint, '--write', ...commonArgs, ...absoluteFiles], {
      cwd,
      env: prettierEnvironment,
      maxBuffer: 20 * 1024 * 1024,
    });
    await execFileAsync(process.execPath, [prettierEntrypoint, '--check', ...commonArgs, ...absoluteFiles], {
      cwd,
      env: prettierEnvironment,
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    throw gitCoreError('ZEUS_TASK_PRECOMMIT_FORMAT_FAILED', `提交前 Prettier 格式化失败：${commandFailureDetail(error)}`);
  }

  const formattedPaths: string[] = [];
  for (const path of existingFiles) {
    const previous = before.get(path);
    const current = await readFile(resolve(cwd, path));
    if (previous && !previous.equals(current)) formattedPaths.push(path);
  }
  return formattedPaths;
}

async function resolveTaskPrettierPath(cwd: string): Promise<string | null> {
  const candidates = [join(cwd, 'node_modules', '.bin', 'prettier')];
  // Git worktree 默认不复制 node_modules；允许复用同一仓库主工作区已经安装的固定版本。
  const commonGitDirectory = await readGitStdout(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => null);
  if (commonGitDirectory) candidates.push(join(dirname(commonGitDirectory), 'node_modules', '.bin', 'prettier'));
  for (const candidate of new Set(candidates)) {
    const entry = await lstat(candidate).catch(() => null);
    if (entry && !entry.isDirectory()) return candidate;
  }
  return null;
}

/** 解析项目本地 Prettier 的 JavaScript 入口，避免执行依赖外部 node 命令的 shell 包装器。 */
async function resolveTaskPrettierEntrypoint(prettierPath: string): Promise<string | null> {
  const resolvedPath = await realpath(prettierPath).catch(() => null);
  if (resolvedPath && isJavaScriptEntrypoint(resolvedPath)) return resolvedPath;

  const packageRoot = resolve(dirname(prettierPath), '..', 'prettier');
  const packageManifest = await readFile(join(packageRoot, 'package.json'), 'utf8').catch(() => null);
  if (!packageManifest) return null;

  let binPath: string | null = null;
  try {
    const manifest = JSON.parse(packageManifest) as { bin?: unknown };
    binPath = readPrettierBinPath(manifest.bin);
  } catch {
    return null;
  }
  if (!binPath) return null;

  const entrypoint = resolve(packageRoot, binPath);
  if (!isPathInside(packageRoot, entrypoint)) return null;
  const entry = await lstat(entrypoint).catch(() => null);
  return entry && !entry.isDirectory() ? entrypoint : null;
}

function readPrettierBinPath(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;
  const entries = value as Record<string, unknown>;
  const preferred = entries.prettier;
  if (typeof preferred === 'string') return preferred;
  const firstPath = Object.values(entries).find((entry) => typeof entry === 'string');
  return typeof firstPath === 'string' ? firstPath : null;
}

function isJavaScriptEntrypoint(value: string): boolean {
  return /\.(?:cjs|mjs|js)$/iu.test(value);
}

async function projectDeclaresPrettier(cwd: string): Promise<boolean> {
  const packageJsonPath = join(cwd, 'package.json');
  const packageJson = await readFile(packageJsonPath, 'utf8').catch(() => null);
  if (!packageJson) return false;
  try {
    const manifest = JSON.parse(packageJson) as Record<string, unknown>;
    return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some((field) => {
      const dependencies = manifest[field];
      return typeof dependencies === 'object' && dependencies !== null && Object.prototype.hasOwnProperty.call(dependencies, 'prettier');
    });
  } catch {
    // package.json 正在编辑且暂时不是合法 JSON 时，仍识别显式声明，交由 Prettier 给出准确错误。
    return /"prettier"\s*:/u.test(packageJson);
  }
}

function commandFailureDetail(error: unknown): string {
  const failure = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
  const detail = [failure.stderr, failure.stdout, failure.message].find((value) => typeof value === 'string' && value.trim());
  return typeof detail === 'string' ? detail.trim().slice(0, 4_000) : '命令执行失败。';
}

/** 统一 macOS 等系统上的符号链接路径，避免同一 worktree 因 /tmp 与 /private/tmp 被误判。 */
function canonicalFilesystemPath(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return resolve(value);
  }
}

function isPathInside(root: string, candidate: string): boolean {
  const relativePath = relative(resolve(root), resolve(candidate));
  return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath));
}

function parseAheadBehind(stdout: string): { ahead: number; behind: number } {
  const [behindText = '0', aheadText = '0'] = stdout.trim().split(/\s+/u);
  return {
    ahead: Number.parseInt(aheadText, 10) || 0,
    behind: Number.parseInt(behindText, 10) || 0,
  };
}

async function readGitDiffAllowChanges(cwd: string, args: string[]): Promise<string> {
  try {
    return (await execFileAsync('git', args, { cwd, maxBuffer: 20 * 1024 * 1024 })).stdout;
  } catch (error) {
    const output = (error as { stdout?: unknown }).stdout;
    if (typeof output === 'string') return output;
    throw error;
  }
}

function diffSummaryFromText(diffText: string): GitDiffSummary {
  const fileDiffs = parseGitUnifiedDiff(diffText);
  return {
    isRepository: true,
    files: Array.from(new Set(fileDiffs.flatMap((file) => [file.newPath || file.oldPath]).filter(Boolean))),
    diffText,
    fileDiffs,
  };
}

async function readRemoteHead(cwd: string, remoteName: string, remoteBranch: string): Promise<string | null> {
  const remote = requireSafeGitRef(remoteName, 'remote');
  const branch = await assertGitBranchFormat(cwd, remoteBranch, 'remote branch');
  const stdout = await readGitStdout(cwd, ['ls-remote', '--heads', remote, localBranchRef(branch)]);
  const [sha = ''] = stdout.trim().split(/\s+/u);
  return /^[0-9a-f]{40,64}$/u.test(sha) ? sha : null;
}

async function readGitStageText(cwd: string, stage: 1 | 2 | 3, path: string): Promise<string> {
  try {
    return (await execFileAsync('git', ['show', `:${stage}:${path}`], { cwd, maxBuffer: 4 * 1024 * 1024 })).stdout;
  } catch {
    return '';
  }
}

async function readWorkspaceText(cwd: string, path: string): Promise<string> {
  const absolutePath = resolve(cwd, path);
  if (!isPathInside(cwd, absolutePath)) throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Workspace path escapes the integration worktree: ${path}`);
  const bytes = await readFile(absolutePath);
  if (bytes.includes(0)) throw gitCoreError('ZEUS_TASK_CONFLICT_BINARY_UNSUPPORTED', 'Binary conflict resolution is not supported in the text editor.');
  if (bytes.byteLength > 4 * 1024 * 1024) throw gitCoreError('ZEUS_TASK_CONFLICT_TOO_LARGE', 'Conflict file is too large for the built-in editor.');
  return bytes.toString('utf8');
}

/** 只清洗操作诊断；不改写用户文件和差异正文。 */
export function redactGitOutput(message: string): string {
  return message
    .replace(/(https?:\/\/)[^\s/@]+(?::[^\s/@]*)?@/giu, '$1[已隐藏]@')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/giu, '$1 [已隐藏]')
    .replace(/((?:access_token|private_token|token|password|passwd|authorization|client_secret)[=:]\s*)[^\s&]+/giu, '$1[已隐藏]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|glpat-[A-Za-z0-9_-]+)\b/gu, '[已隐藏]');
}

/** 消息保留错误身份，确保只传递消息的跨进程入口仍能解释原因。 */
function gitCoreError(code: string, message: string, details?: string): Error & { code: string; details?: string } {
  return Object.assign(new Error(redactGitOutput(message.startsWith(`${code}:`) ? message : `${code}: ${message}`)), { code, ...(details ? { details: redactGitOutput(details) } : {}) });
}

/** 只读获取 Git 状态，不执行提交、回退、合并等高风险写操作。 */
export async function getGitStatus(cwd: string): Promise<GitStatusSummary> {
  try {
    const branch = (await execFileAsync('git', ['branch', '--show-current'], { cwd })).stdout.trim() || 'detached';
    // 后台读取不写回索引缓存，避免目录监听把读取误认为修改并再次刷新交付窗口。
    const porcelain = (await execFileAsync('git', ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all'], { cwd })).stdout;
    const parsedStatus = parseGitPorcelainStatus(porcelain);
    const remoteBranches = splitLines(await readGitStdout(cwd, ['branch', '-r', '--format=%(refname:short)']));
    const recentCommits = parseRecentCommits(await readGitStdout(cwd, ['-c', 'core.quotePath=false', 'log', '-n', '5', '--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%P']));
    return {
      isRepository: true,
      branch,
      remoteBranches,
      recentCommits,
      ...parsedStatus,
    };
  } catch {
    return emptyGitStatus();
  }
}

/** 读取本机仓库状态；交付列表可省略补丁及历史/标签/贮藏等无关查询，正文按选中文件另读。 */
export async function getProjectGitRepositorySnapshot(cwd: string, includePatches = true, repositoryContext?: GitRepositoryContext, deliveryOnly = false): Promise<ProjectGitRepositorySnapshot> {
  /** 同一次仓库发现已取得的身份可复用，避免重复枚举分支和 worktree。 */
  const context = repositoryContext ?? (await getGitRepositoryContext(cwd));
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected directory is not a Git repository.');
  const readPatches = includePatches && !deliveryOnly;
  const [sourceHeadSha, porcelain, diff, stagedDiffText, unstagedDiffText, upstreamText, tagsText, headTagsText, reflogText, stashText, recentText, remoteDetails, branchTracking, integrationState, submodules, rawModes] = await Promise.all([
    context.detached || !context.headSha ? Promise.resolve(null) : readGitBranchSourceHead(context.topLevel, context.branch),
    // porcelain 的首列空格是文件状态，不能 trim。
    runGit(context.topLevel, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all']).then((result) => result.stdout),
    readPatches ? getGitDiff(context.topLevel) : Promise.resolve(null),
    readPatches ? readGitStdout(context.topLevel, ['-c', 'core.quotePath=false', 'diff', '--cached', '--', '.']) : Promise.resolve(''),
    readPatches ? readGitStdout(context.topLevel, ['-c', 'core.quotePath=false', 'diff', '--', '.']) : Promise.resolve(''),
    readGitStdout(context.topLevel, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']),
    deliveryOnly ? Promise.resolve('') : readGitStdout(context.topLevel, ['tag', '--sort=-creatordate']),
    deliveryOnly ? Promise.resolve('') : readGitStdout(context.topLevel, ['tag', '--points-at', 'HEAD', '--sort=-creatordate']),
    deliveryOnly ? Promise.resolve('') : readGitStdout(context.topLevel, ['reflog', '-n', '120', '--format=%gs']),
    deliveryOnly ? Promise.resolve('') : readGitStdout(context.topLevel, ['stash', 'list', '--format=%gd%x1f%H%x1f%s%x1f%an%x1f%aI']),
    deliveryOnly
      ? Promise.resolve('')
      : readGitStdout(context.topLevel, [
          '-c',
          'core.quotePath=false',
          'log',
          '--branches',
          '--remotes',
          '--tags',
          '--topo-order',
          '-n',
          '200',
          '--date=iso-strict',
          '--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%P',
          ...(context.headSha ? [context.headSha] : []),
        ]),
    Promise.all(
      context.remotes.map(async (name) => {
        const [fetchUrl, pushUrl] = await Promise.all([readGitStdout(context.topLevel, ['remote', 'get-url', name]), readGitStdout(context.topLevel, ['remote', 'get-url', '--push', name])]);
        return { name, fetchUrl: redactGitOutput(fetchUrl), pushUrl: redactGitOutput(pushUrl) };
      }),
    ),
    deliveryOnly ? Promise.resolve('') : readGitStdout(context.topLevel, ['for-each-ref', '--format=%(refname:short)%09%(upstream:short)%09%(upstream:track)', 'refs/heads/'], { ...process.env, LANG: 'C', LC_ALL: 'C' }),
    readIntegrationState(context.topLevel),
    readRegisteredSubmodules(context.topLevel),
    // 清单模式只补读原始类型，不扫描所有文件的文本差异。
    readPatches ? Promise.resolve('') : runGit(context.topLevel, ['diff', '--raw', '--no-ext-diff', ...(context.headSha ? ['HEAD'] : ['--cached']), '-z', '--', '.']).then((result) => result.stdout),
  ]);
  /** 文件状态只解析一次，不重复读取状态接口的分支及最近提交。 */
  const status = parseGitPorcelainStatus(porcelain);
  const upstream = upstreamText || null;
  const tags = splitLines(tagsText);
  /** 上游统计与最近引用互不依赖，不串行增加首屏等待；交付模式跳过待推提交历史与最近引用。 */
  const [divergence, outgoingText, recentRefs] = await Promise.all([
    upstream ? readGitStdout(context.topLevel, ['rev-list', '--left-right', '--count', `${upstream}...HEAD`]) : Promise.resolve(''),
    !deliveryOnly && upstream
      ? readGitStdout(context.topLevel, ['-c', 'core.quotePath=false', 'log', '--topo-order', '-n', '200', '--date=iso-strict', '--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%P', `${upstream}..HEAD`])
      : Promise.resolve(''),
    deliveryOnly ? Promise.resolve<ProjectGitRecentRef[]>([]) : readProjectGitRecentRefs(context.topLevel, reflogText, context, tags),
  ]);
  const [behindText = '0', aheadText = '0'] = divergence.split(/\s+/u);
  const parsedBranchTracking = parseProjectGitBranchTracking(branchTracking);
  /** 类型索引只计算一次，清单模式沿用不读取补丁正文的路径。 */
  const submodulePaths = readPatches ? new Set(diff?.fileDiffs.filter((file) => file.isSubmodule).flatMap((file) => [file.oldPath, file.newPath])) : gitRawSubmodulePaths(rawModes);
  return {
    branch: context.branch,
    detached: context.detached,
    headTags: splitLines(headTagsText),
    headSha: context.headSha,
    sourceHeadSha,
    upstream,
    integrationState,
    ...(integrationState === 'rebase' && !status.conflictFiles.length ? { rebaseEditHead: await readRebaseEditHead(context.topLevel) } : {}),
    submodules,
    ahead: Number.parseInt(aheadText, 10) || 0,
    behind: Number.parseInt(behindText, 10) || 0,
    clean: status.clean,
    fileStatuses: status.fileStatuses.map((file) => ({ ...file, isSubmodule: submodulePaths.has(file.path) })),
    conflictFiles: status.conflictFiles,
    localBranches: context.localBranches,
    checkedOutBranches: context.worktrees.flatMap((worktree) => (worktree.branch ? [worktree.branch] : [])),
    remoteDetails,
    branchUpstreams: parsedBranchTracking.upstreams,
    branchDivergences: parsedBranchTracking.divergences,
    remoteBranches: context.remoteBranches,
    remotes: context.remotes,
    tags,
    recentRefs,
    recentCommits: parseRecentCommits(recentText),
    outgoingCommits: parseRecentCommits(outgoingText),
    stashes: parseProjectGitStashes(stashText),
    // 交付文件树只需要状态；正文由选中文件的读取请求提供。
    diff: diff ?? { isRepository: true, files: status.fileStatuses.map((file) => file.path), diffText: '', fileDiffs: [] },
    stagedDiff: diffSummaryFromText(stagedDiffText),
    unstagedDiff: diffSummaryFromText(unstagedDiffText),
  };
}

/** 分页读取拓扑历史；分支引用先解析为提交，避免被解释为命令选项。 */
export async function getProjectGitHistory(cwd: string, offset = 0, ref?: string, filters?: ProjectGitComparisonPageQuery): Promise<{ commits: GitRecentCommit[]; hasMore: boolean }> {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) throw gitCoreError('ZEUS_GIT_HISTORY_OFFSET_INVALID', '历史分页位置无效。');
  const context = await getGitRepositoryContext(cwd);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', '仓库不可用。');
  if (!context.headSha && !context.localBranches.length && !context.remoteBranches.length) return { commits: [], hasMore: false };
  // 工作区历史只包含分支、标签与当前 HEAD，贮藏的内部提交在贮藏页查看。
  return withLocalGitObjects(async () => {
    if (ref === 'HEAD' && !context.headSha) return { commits: [], hasMore: false };
    const include = ref ? await resolveCommit(cwd, ref) : undefined;
    const revisions = include ? [include] : ['--branches', '--remotes', '--tags', ...(context.headSha ? [context.headSha] : [])];
    return readGitHistoryPage(cwd, revisions, { ...filters, offset }, include);
  });
}

/** 单侧提交列表的分页与筛选。日期按本地日历，路径相对于仓库根目录。 */
export interface ProjectGitComparisonPageQuery {
  offset?: number;
  text?: string;
  regex?: boolean;
  matchCase?: boolean;
  author?: string;
  /** 从作者选择器选定的邮箱，多个作者按 OR 组合。 */
  authors?: string[];
  /** 将仓库实际 Git 作者身份加入当前筛选。 */
  me?: boolean;
  since?: string;
  until?: string;
  paths?: string | string[];
  sort?: 'date' | 'topo';
  firstParent?: boolean;
  noMerges?: boolean;
  /** 文件历史跟随该路径的重命名。 */
  follow?: boolean;
}

/** 首次读取解析分支和 HEAD；分页及筛选传入同一对完整提交 ID。 */
export interface ProjectGitBranchComparisonQuery {
  branchRef: string;
  headRef: string;
  branch?: ProjectGitComparisonPageQuery;
  head?: ProjectGitComparisonPageQuery;
}

/** 比较结果携带两端的固定提交 ID，页为 null 表示本次未请求该侧。 */
export interface ProjectGitBranchComparison {
  branchSha: string;
  headSha: string;
  branch: Awaited<ReturnType<typeof getProjectGitHistory>> | null;
  head: Awaited<ReturnType<typeof getProjectGitHistory>> | null;
}

/** 两侧分别读取 Git 提交差集，读取过程只使用本地对象。 */
export async function getProjectGitBranchComparison(cwd: string, query: ProjectGitBranchComparisonQuery): Promise<ProjectGitBranchComparison> {
  return withLocalGitObjects(async () => {
    const [branchSha, headSha] = await Promise.all([resolveCommit(cwd, query.branchRef), resolveCommit(cwd, query.headRef)]);
    const [branch, head] = await Promise.all([
      query.branch ? readGitHistoryPage(cwd, [`${headSha}..${branchSha}`], query.branch, branchSha, headSha) : null,
      query.head ? readGitHistoryPage(cwd, [`${branchSha}..${headSha}`], query.head, headSha, branchSha) : null,
    ]);
    return { branchSha, headSha, branch, head };
  });
}

/** 在 Git 分页前应用筛选。能解析的十六进制输入按提交哈希查找。 */
async function readGitHistoryPage(cwd: string, revisions: string[], query: ProjectGitComparisonPageQuery, include?: string, exclude?: string): Promise<NonNullable<ProjectGitBranchComparison['branch']>> {
  const offset = query.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) throw gitCoreError('ZEUS_GIT_HISTORY_OFFSET_INVALID', 'Invalid commit history offset.');
  const text = query.text?.trim() ?? '';
  const author = query.author?.trim() ?? '';
  const paths = (typeof query.paths === 'string' ? query.paths.split('\n') : (query.paths ?? [])).filter(Boolean).map(requireSafeWorkspacePath);
  const args = ['--literal-pathspecs', 'log', query.sort === 'date' ? '--date-order' : '--topo-order', `--skip=${offset}`, '-n', '201', '--decorate=full', gitHistoryCommitFormat];
  if (query.firstParent) args.push('--first-parent');
  if (query.noMerges) args.push('--no-merges');
  args.push(query.regex ? '--extended-regexp' : '--fixed-strings');
  if (!query.matchCase) args.push('--regexp-ignore-case');
  const identities = [...(query.authors ?? [])];
  if (query.me) {
    const email = await readGitStdout(cwd, ['config', '--get', 'user.email']);
    if (email) identities.push(email);
    else if (!identities.length && !author) return { commits: [], hasMore: false };
  }
  for (const identity of [...(author ? [author] : []), ...identities.map((email) => `<${email}>`)]) {
    args.push(`--author=${query.regex ? identity.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') : identity}`);
  }
  if (query.since) args.push(`--since=${query.since.length === 10 ? `${query.since}T00:00:00` : query.since}`);
  if (query.until) args.push(`--until=${query.until.length === 10 ? `${query.until}T23:59:59` : query.until}`);
  if (query.follow && paths.length === 1) args.push('--follow');
  else if (paths.length) args.push('--full-history');
  const hash = !query.regex && /^[a-f0-9]{4,64}$/iu.test(text) ? await readGitStdout(cwd, ['rev-parse', '--verify', '--end-of-options', `${text.toLowerCase()}^{commit}`]) : '';
  if (hash && hash.startsWith(text.toLowerCase())) {
    /** 定位哈希不能绕开原分支范围，First Parent 只沿第一父线遍历包含端。 */
    const included =
      query.firstParent || !include
        ? (await requireGitStdout(cwd, ['rev-list', ...(query.firstParent ? ['--first-parent'] : []), ...(include ? [include] : revisions), '--'])).split('\n').includes(hash)
        : await gitCommitIsAncestor(cwd, hash, include);
    const excluded = exclude && (await gitCommitIsAncestor(cwd, hash, exclude));
    if (!included || excluded) return { commits: [], hasMore: false };
    args.push(`${hash}^!`);
  } else {
    if (text) args.push(`--grep=${text}`);
    args.push(...revisions);
  }
  const commits = parseRecentCommits(await requireGitStdout(cwd, [...args, '--', ...paths]));
  return { commits: commits.slice(0, 200), hasMore: commits.length > 200 };
}

/** 两种历史视图共用的提交元数据顺序，采用 Git ISO 时间和完整引用。 */
const gitHistoryCommitFormat = '--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%P%x1f%ae%x1f%cI%x1f%D';

/** Log 只读选择器和检查器的请求范围。 */
export interface ProjectGitLogRead {
  kind: 'authors' | 'identity' | 'tree' | 'history_paths' | 'message' | 'patch' | 'rebase' | 'shelf' | 'update' | 'resolve' | 'cherry' | 'children';
  ref?: string;
  before?: string;
  /** Update Info 下一页的提交偏移。 */
  offset?: number;
}

/** 不同只读入口返回的可选结果，由请求 kind 决定。 */
export interface ProjectGitLogInfo {
  authors?: Array<{ name: string; email: string }>;
  email?: string;
  paths?: string[];
  revision?: string;
  content?: string;
  patch?: string;
  commits?: GitRecentCommit[];
  hasMore?: boolean;
  /** 交互式线性重放会移除的合并提交数。 */
  rebaseMerges?: number;
  revisions?: string[];
  entries?: ProjectGitStashEntry[];
  diff?: GitDiffSummary;
  /** Shelf 文件包含只在原暂存区中有差异的文件。 */
  shelfFiles?: Array<{ path: string; originalPath?: string; revision: string }>;
}

/** 读取历史选择器的数据，不触发远端对象获取或切换工作区。 */
export function getProjectGitLogInfo(cwd: string, input: ProjectGitLogRead): Promise<ProjectGitLogInfo> {
  return withLocalGitObjects(async () => {
    if (input.kind === 'identity') return { email: await readGitStdout(cwd, ['config', '--get', 'user.email']) };
    if (input.kind === 'authors') {
      const head = input.ref ? await resolveCommit(cwd, input.ref) : await readGitStdout(cwd, ['rev-parse', '--verify', 'HEAD']);
      const before = input.before ? await resolveCommit(cwd, input.before) : '';
      const revisions = input.ref ? [before ? before + '..' + head : head] : ['--branches', '--remotes', '--tags', ...(head ? [head] : [])];
      const [rows, email] = await Promise.all([requireGitStdout(cwd, ['shortlog', '-sne', ...revisions, '--']), readGitStdout(cwd, ['config', '--get', 'user.email'])]);
      return {
        email,
        authors: splitLines(rows).flatMap((row) => {
          const match = /^\s*\d+\s+(.*) <([^<>]+)>$/u.exec(row);
          return match ? [{ name: match[1]!, email: match[2]! }] : [];
        }),
      };
    }
    if (input.kind === 'shelf') {
      if (input.ref) {
        const revision = await resolveCommit(cwd, input.ref);
        const changes = await readShelfChanges(cwd, revision);
        const files = new Map([
          ...changes.indexFiles.map((file) => [file.path, { path: file.path, originalPath: file.originalPath, revision: changes.indexCommit }] as const),
          ...changes.workingFiles.map((file) => [file.path, { path: file.path, originalPath: file.originalPath, revision }] as const),
        ]);
        return { shelfFiles: [...files.values()] };
      }
      const rows = await requireGitStdout(cwd, ['for-each-ref', '--sort=-creatordate', '--format=%(refname)%09%(objectname)%09%(creatordate:iso-strict)%09%(subject)', 'refs/zeus/shelf']);
      return {
        entries: splitLines(rows).map((row) => {
          const [ref = '', hash = '', authoredAt = '', ...subject] = row.split('\t');
          return { ref, hash, authoredAt, author: '', subject: subject.join('\t').replace(/^On [^:]+: /u, '') };
        }),
      };
    }
    if (input.kind === 'history_paths') return { paths: await readGitHistoryPaths(cwd, input.ref, input.before) };
    const revision = await resolveCommit(cwd, input.ref ?? 'HEAD');
    switch (input.kind) {
      case 'cherry': {
        const upstream = input.before ? await resolveCommit(cwd, input.before) : 'HEAD';
        const rows = await requireGitStdout(cwd, ['cherry', upstream, revision]);
        return {
          revisions: splitLines(rows)
            .filter((row) => row.startsWith('+ '))
            .map((row) => row.slice(2)),
        };
      }
      case 'resolve':
        return { revision };
      case 'children': {
        /** 只遍历 Log 能到达的后代，按原始父 ID 找直接子提交。 */
        const head = await readGitStdout(cwd, ['rev-parse', '--verify', 'HEAD']);
        const rows = await requireGitStdout(cwd, ['rev-list', '--topo-order', '--parents', '--ancestry-path', '--branches', '--remotes', '--tags', ...(head ? [head] : []), '^' + revision, '--']);
        return {
          revisions: splitLines(rows).flatMap((row) => {
            const [child, ...parents] = row.split(' ');
            return child && parents.includes(revision) ? [child] : [];
          }),
        };
      }
      case 'tree':
        return { revision, paths: splitNullRecords((await runGit(cwd, ['ls-tree', '-r', '--name-only', '-z', revision])).stdout) };
      case 'patch':
        return { revision, patch: await gitRevisionPatch(cwd, revision) };
      case 'message':
        return { revision, content: await requireGitStdout(cwd, ['show', '-s', '--format=%B', revision]) };
      case 'rebase': {
        const base = await readRebaseBase(cwd, revision);
        const range = await readRebaseCommits(cwd, base, await resolveCommit(cwd, 'HEAD'));
        if (!range.commits.some((commit) => commit.hash === revision)) throw gitCoreError('ZEUS_GIT_REBASE_RANGE', 'That commit is outside the current branch.');
        return { revision, commits: range.commits, rebaseMerges: range.merges };
      }
      case 'update': {
        const before = await resolveCommit(cwd, input.before ?? 'HEAD');
        const [page, diff] = await Promise.all([
          readGitHistoryPage(cwd, [`${before}..${revision}`], { sort: 'date', offset: input.offset }, revision, before),
          input.offset ? undefined : getProjectGitComparisonDiff(cwd, before, 'current', undefined, true, revision),
        ]);
        return { revision, ...page, diff };
      }
    }
  });
}

/** 历史筛选器包含改名、删除和其他分支的路径，文件名按 Git 的 NUL 记录读取。 */
async function readGitHistoryPaths(cwd: string, ref?: string, excluded?: string): Promise<string[]> {
  const head = ref ? await resolveCommit(cwd, ref) : await readGitStdout(cwd, ['rev-parse', '--verify', 'HEAD']);
  const before = excluded ? await resolveCommit(cwd, excluded) : '';
  const range = ref ? [before ? before + '..' + head : head] : ['--branches', '--remotes', '--tags', ...(head ? [head] : [])];
  const [tree, history] = await Promise.all([
    head ? runGit(cwd, ['ls-tree', '-r', '--name-only', '-z', head]).then(({ stdout }) => stdout) : '',
    runGit(cwd, ['log', '--format=', '--full-history', '--diff-merges=first-parent', '--raw', '-z', '--no-renames', '--diff-filter=AD', ...range, '--']).then(({ stdout }) => stdout),
  ]);
  const paths = new Set(splitNullRecords(tree));
  const records = splitNullRecords(history);
  for (let index = 0; index < records.length; index++) {
    if (/^\s*:[0-7]{6} [0-7]{6} [a-f0-9]+ [a-f0-9]+ [AD]$/u.test(records[index]!) && records[index + 1]) paths.add(records[++index]!);
  }
  return [...paths].sort();
}

/** 使用首父、完整对象 ID 和二进制片段生成可保存或反向应用的补丁。 */
async function gitRevisionPatch(cwd: string, revision: string, paths: string[] = []): Promise<string> {
  return (await runGit(cwd, ['--literal-pathspecs', 'show', '--format=', '--binary', '--full-index', '--diff-merges=first-parent', '--no-ext-diff', '--no-textconv', '--find-renames', revision, '--', ...paths])).stdout;
}

/** IDEA 的入口从选中提交开始，Git 的上游是该提交的父版本。 */
async function readRebaseBase(cwd: string, revision: string): Promise<string | null> {
  const parents = (await requireGitStdout(cwd, ['show', '-s', '--format=%P', revision])).split(/\s+/u).filter(Boolean);
  if (parents.length > 1) throw gitCoreError('ZEUS_GIT_REBASE_RANGE', 'Select a non-merge commit as the start of the rebase.');
  return parents[0] ?? null;
}

/** 读取 Git 线性重放的提交范围及其中的合并，预览与执行使用同一规则。 */
async function readRebaseCommits(cwd: string, base: string | null, head: string): Promise<{ commits: GitRecentCommit[]; merges: number }> {
  if (base && !(await gitCommitIsAncestor(cwd, base, head))) throw gitCoreError('ZEUS_GIT_REBASE_RANGE', 'That commit is outside the current branch.');
  const history = parseRecentCommits(await requireGitStdout(cwd, ['log', '--reverse', '--topo-order', gitHistoryCommitFormat, base ? `${base}..${head}` : head, '--']));
  const commits = history.filter((commit) => commit.parentHashes.length <= 1);
  return { commits, merges: history.length - commits.length };
}

/** 写历史前复核确认快照，进入 Git 的原生命令和冲突恢复流程。 */
async function executeGitHistoryEdit(cwd: string, context: GitRepositoryContext, action: ProjectGitHistoryAction): Promise<GitRunnerResult> {
  const editing = action.operation === 'amend_rebase';
  if (context.headSha !== action.expectedHeadSha || context.branch !== action.expectedBranch || (context.detached && !editing)) {
    throw gitCoreError('ZEUS_GIT_HISTORY_CHANGED', 'The current branch or HEAD changed. Reopen the action to confirm the updated range.');
  }
  const integration = await readIntegrationState(cwd);
  const revision = await resolveCommit(cwd, action.revision);
  if (editing) {
    if (integration !== 'rebase' || (await readRebaseEditHead(cwd)) !== revision || revision !== context.headSha || (await getGitStatus(cwd)).conflictFiles.length) {
      throw gitCoreError('ZEUS_GIT_REBASE_EDIT_CHANGED', 'The rebase is no longer paused at this commit.');
    }
    return runGit(cwd, ['commit', '--amend', '--allow-empty', '--cleanup=verbatim', '-F', '-'], requireSafeGitText(action.message, 'commit message') + '\n');
  }
  if (integration) throw gitCoreError('ZEUS_GIT_INTEGRATION_ACTIVE', 'Finish the current merge or rebase first.');
  if (action.operation === 'reset') {
    if (!action.mode || !['soft', 'mixed', 'hard', 'keep'].includes(action.mode)) throw gitCoreError('ZEUS_GIT_RESET_MODE', 'Choose a reset mode.');
    return runGit(cwd, ['reset', `--${action.mode}`, revision]);
  }
  if (action.operation === 'revert_file') {
    const detail = await withLocalGitObjects(() => getProjectGitCommitDetail(cwd, revision));
    const paths = (action.paths ?? [action.path ?? '']).map(requireSafeWorkspacePath);
    const files = new Map(
      detail.diff.fileDiffs.flatMap(
        (file) =>
          [
            [file.oldPath, file],
            [file.newPath, file],
          ] as const,
      ),
    );
    const patchPaths = new Set<string>();
    if (!paths.length) throw gitCoreError('ZEUS_GIT_FILE_NOT_CHANGED', 'Select at least one changed file.');
    for (const path of paths) {
      const file = files.get(path);
      if (!file) throw gitCoreError('ZEUS_GIT_FILE_NOT_CHANGED', `The selected commit does not change '${path}'.`);
      if (file.oldPath) patchPaths.add(file.oldPath);
      if (file.newPath) patchPaths.add(file.newPath);
    }
    const patch = await withLocalGitObjects(() => gitRevisionPatch(cwd, revision, [...patchPaths]));
    return runGit(cwd, ['apply', '--reverse', '--binary', '--whitespace=nowarn', '-'], patch);
  }
  if (!(await gitCommitIsAncestor(cwd, revision, context.headSha))) throw gitCoreError('ZEUS_GIT_HISTORY_RANGE', 'The commit is outside the current branch.');
  if (action.operation === 'push') {
    const remote = requireKnownRemote(context, action.remote);
    const target = await assertGitBranchFormat(cwd, action.targetBranch, 'push target branch');
    return runGit(cwd, ['push', '--no-follow-tags', remote, `${revision}:${localBranchRef(target)}`]);
  }
  if (action.operation === 'message' && (await readGitStdout(cwd, ['for-each-ref', '--contains', revision, '--format=%(refname)', 'refs/remotes']))) {
    throw gitCoreError('ZEUS_GIT_HISTORY_PUBLISHED', 'This commit is already contained in a remote-tracking branch.');
  }
  const parents = (await requireGitStdout(cwd, ['show', '-s', '--format=%P', revision])).split(/\s+/u).filter(Boolean);
  if (action.operation === 'undo') {
    if (revision !== context.headSha || parents.length !== 1) throw gitCoreError('ZEUS_GIT_UNDO_RANGE', 'Undo Commit requires the latest non-merge commit with a parent.');
    return runGit(cwd, ['reset', '--soft', parents[0]!]);
  }
  const base = await withLocalGitObjects(() => readRebaseBase(cwd, revision));
  const { commits, merges } = await withLocalGitObjects(() => readRebaseCommits(cwd, base, context.headSha));
  if (!commits.some((commit) => commit.hash === revision)) throw gitCoreError('ZEUS_GIT_REBASE_RANGE', 'That commit is outside the current branch.');
  const combineChanges = action.operation === 'fixup' || action.operation === 'squash';
  if (merges && !combineChanges && action.operation !== 'interactive') throw gitCoreError('ZEUS_GIT_REBASE_RANGE', 'Use Interactively Rebase from Here to review a range containing merge commits.');
  const status = await getGitStatus(cwd);
  if (action.operation === 'fixup' || action.operation === 'squash') {
    if (status.conflictFiles.length) throw gitCoreError('ZEUS_GIT_CONFLICTS_REMAIN', 'Resolve conflicts before combining changes.');
    // Autosquash 按完整 Git ID 定位，重复的提交标题不会改变目标。
    const argumentsForMessage = action.operation === 'fixup' ? ['-m', 'fixup! ' + revision] : ['-m', 'squash! ' + revision, '-m', requireSafeGitText(action.message, 'squash message')];
    const selected = action.paths ?? status.fileStatuses.filter((file) => file.indexStatus !== ' ' && file.indexStatus !== '?').map((file) => file.path);
    const paths = await selectedCommitPaths(cwd, selected, status);
    await stageRepositoryPaths(cwd, paths);
    const created = await runGit(cwd, ['--literal-pathspecs', 'commit', '--only', ...argumentsForMessage, '--', ...paths]);
    const rebased = await runWithSmartStash(cwd, action.operation === 'fixup' ? 'Fixup' : 'Squash Into', () => runGitHistoryRebase(cwd, base, undefined, merges > 0));
    return combineGitRunnerResults(created, rebased);
  }
  if (!status.clean) throw gitCoreError('ZEUS_GIT_REBASE_DIRTY', 'Commit or stash working tree changes first.');
  const message = action.operation === 'message' ? requireSafeGitText(action.message, 'commit message') : undefined;
  if (message && revision === context.headSha) return runGit(cwd, ['commit', '--amend', '-m', message]);
  const planned: GitRebasePlanEntry[] =
    action.operation === 'interactive'
      ? (action.plan ?? [])
      : commits.map((commit) => ({
          revision: commit.hash,
          action: commit.hash === revision ? (message ? 'reword' : 'drop') : 'pick',
          ...(commit.hash === revision && message ? { message } : {}),
        }));
  const expected = new Set(commits.map((commit) => commit.hash));
  if (planned.length !== expected.size || planned.some((item) => !expected.delete(item.revision))) {
    throw gitCoreError('ZEUS_GIT_REBASE_PLAN_CHANGED', 'The commit range changed. Reopen the rebase plan.');
  }
  const first = planned.find((item) => item.action !== 'drop');
  if (first?.action === 'squash' || first?.action === 'fixup') throw gitCoreError('ZEUS_GIT_REBASE_PLAN_INVALID', 'The first retained commit cannot be Squash or Fixup.');
  if (!base && !first) throw gitCoreError('ZEUS_GIT_REBASE_PLAN_INVALID', 'A root rebase must retain at least one commit.');
  return runGitHistoryRebase(cwd, base, planned);
}

/** Reword 在 Git 自己的 rebase 目录中保存正文，冲突后继续时仍可读取。 */
async function runGitHistoryRebase(cwd: string, base: string | null, plan?: GitRebasePlanEntry[], keepMerges = false): Promise<GitRunnerResult> {
  const current = projectGitExecution.getStore();
  const args = [
    'rebase',
    '-i',
    keepMerges ? '--rebase-merges' : '--no-rebase-merges',
    '--no-update-refs',
    '--keep-empty',
    '--reapply-cherry-picks',
    '--empty=keep',
    plan ? '--no-autosquash' : '--autosquash',
    ...(base ? [base] : ['--root']),
  ];
  if (!plan) return projectGitExecution.run({ ...current, env: { ...current?.env, GIT_SEQUENCE_EDITOR: 'true', GIT_EDITOR: 'true' } }, () => runGitPreservingConflict(cwd, args));
  const directory = await mkdtemp(join(tmpdir(), 'zeus-git-rebase-'));
  try {
    const todo = join(directory, 'todo');
    const messages = join(directory, 'zeus-messages');
    const editor = join(directory, 'sequence-editor.sh');
    const rewords = plan.filter((entry) => entry.action === 'reword');
    if (rewords.length) {
      await mkdir(messages, { mode: 0o700 });
      for (const entry of rewords) await writeFile(join(messages, entry.revision), requireSafeGitText(entry.message, 'commit message') + '\n', { mode: 0o600 });
    }
    const instructions = plan.map(({ action, revision }) => {
      if (action !== 'reword') return action + ' ' + revision;
      return `pick ${revision}\nexec git commit --amend --allow-empty --cleanup=verbatim -F "$(git rev-parse --git-path rebase-merge/zeus-messages/${revision})"`;
    });
    await writeFile(todo, instructions.join('\n') + '\n', { mode: 0o600 });
    /** 计划和消息与编辑器同目录，路径不依赖宿主私有环境变量。 */
    await writeFile(editor, ['set -eu', 'source_dir=$(dirname -- "$0")', 'if [ -d "$source_dir/zeus-messages" ]; then', '  cp -R "$source_dir/zeus-messages" "$(dirname -- "$1")"', 'fi', 'cat "$source_dir/todo" > "$1"', ''].join('\n'), {
      mode: 0o600,
    });
    /** Git for Windows 的 sh 接受正斜线路径，Shell 单引号保留每个参数边界。 */
    const editorPath = process.platform === 'win32' ? editor.replaceAll('\\', '/') : editor;
    return await projectGitExecution.run(
      {
        ...current,
        env: {
          ...current?.env,
          GIT_SEQUENCE_EDITOR: "sh '" + editorPath.replaceAll("'", "'\\''") + "'",
          GIT_EDITOR: 'true',
        },
      },
      () => runGitPreservingConflict(cwd, [...args, '--reschedule-failed-exec']),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** 原 HEAD、暂存区和工作树分别来自 stash 的两个父提交及 stash 本身。 */
async function readShelfChanges(cwd: string, revision: string) {
  const base = await resolveCommit(cwd, revision + '^1');
  const indexCommit = await resolveCommit(cwd, revision + '^2');
  const files = (target: string) => runGit(cwd, ['diff', '--no-ext-diff', '--numstat', '--find-renames', '-z', base, target, '--']).then(({ stdout }) => parseGitNumStat(stdout));
  const names = (items: Awaited<ReturnType<typeof files>>) => items.flatMap(({ path, originalPath }) => (originalPath ? [path, originalPath] : [path]));
  const [workingFiles, indexFiles, subject] = await Promise.all([files(revision), files(indexCommit), requireGitStdout(cwd, ['show', '-s', '--format=%B', revision])]);
  return { base, indexCommit, workingFiles, indexFiles, working: names(workingFiles), index: names(indexFiles), subject };
}

/** 在临时 index 中生成可由 Git 原生命令恢复的子集，真实 index 不参与投影。 */
async function projectShelf(cwd: string, revision: string, changes: Awaited<ReturnType<typeof readShelfChanges>>, paths: ReadonlySet<string>): Promise<string> {
  /** 保留 Shelf 保存时的身份和时间，部分应用不会改变条目的排序。 */
  const [author, authorEmail, authorDate, committer, committerEmail, committerDate] = (await requireGitStdout(cwd, ['show', '-s', '--format=%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI', revision])).split('\0');
  const directory = await mkdtemp(join(tmpdir(), 'zeus-git-shelf-'));
  const execution = projectGitExecution.getStore();
  try {
    const env = {
      ...execution?.env,
      GIT_INDEX_FILE: join(directory, 'index'),
      GIT_AUTHOR_NAME: author,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_AUTHOR_DATE: authorDate,
      GIT_COMMITTER_NAME: committer,
      GIT_COMMITTER_EMAIL: committerEmail,
      GIT_COMMITTER_DATE: committerDate,
    };
    return await projectGitExecution.run({ ...execution, env }, async () => {
      /** 两棵树分别筛选，以保留同文件的暂存和未暂存差异。 */
      async function tree(source: string, changed: string[]): Promise<string> {
        const selected = changed.filter((path) => paths.has(path));
        await requireGitStdout(cwd, ['read-tree', changes.base]);
        if (selected.length) await requireGitStdout(cwd, ['--literal-pathspecs', 'restore', '--staged', '--source=' + source, '--', ...selected]);
        return requireGitStdout(cwd, ['write-tree']);
      }
      const index = await tree(changes.indexCommit, changes.index);
      const working = await tree(revision, changes.working);
      const parent = await requireGitStdout(cwd, ['commit-tree', index, '-p', changes.base, '-m', 'index for ' + changes.subject]);
      return requireGitStdout(cwd, ['commit-tree', working, '-p', changes.base, '-p', parent, '-m', changes.subject]);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Shelf 保存成功后才恢复所选文件，并保留原 Git Stash 栈。 */
async function shelveProjectGitChanges(cwd: string, message: string, requestedPaths?: string[]): Promise<GitRunnerResult> {
  const status = await getGitStatus(cwd);
  if (status.conflictFiles.length || (await readIntegrationState(cwd))) throw gitCoreError('ZEUS_GIT_SHELF_CONFLICT', 'Finish the current Git operation before shelving.');
  const eligible = status.fileStatuses.filter((file) => file.indexStatus !== '?');
  const files = requestedPaths ? requireRepositoryPaths(cwd, requestedPaths).map((path) => eligible.find((file) => file.path === path)) : eligible;
  if (!files.length || files.some((file) => !file)) throw gitCoreError('ZEUS_GIT_SHELF_EMPTY', 'Select tracked changes that still exist.');
  const saved = await runGit(cwd, ['stash', 'create', requireSafeGitText(message, 'shelf name')]);
  if (!saved.stdout.trim()) throw gitCoreError('ZEUS_GIT_SHELF_EMPTY', 'There are no tracked changes to shelve.');
  const revision = requireGitObjectId(saved.stdout, 'shelf commit');
  const changes = await readShelfChanges(cwd, revision);
  const changedPaths = new Set([...changes.working, ...changes.index]);
  const selected = new Set(files.flatMap((file) => (file?.originalPath ? [file.path, file.originalPath] : file ? [file.path] : [])).filter((path) => changedPaths.has(path)));
  if (!selected.size) throw gitCoreError('ZEUS_GIT_SHELF_EMPTY', 'The selected files have no changes Git can shelve.');
  // Git 的 --others 包含被忽略文件，防止原重命名路径被新文件占用时覆盖内容。
  if ((await runGit(cwd, ['--literal-pathspecs', 'ls-files', '--others', '-z', '--', ...selected])).stdout) {
    throw gitCoreError('ZEUS_GIT_SHELF_OVERWRITE', 'Move untracked files that overlap the selected paths before shelving.');
  }
  const ref = `refs/zeus/shelf/${randomUUID()}`;
  const projected = selected.size === changedPaths.size ? revision : await projectShelf(cwd, revision, changes, selected);
  const stored = await runGit(cwd, ['update-ref', ref, projected]);
  return combineGitRunnerResults(saved, stored, await runGit(cwd, ['--literal-pathspecs', 'restore', '--source=' + changes.base, '--staged', '--worktree', '--', ...selected]));
}

/** 应用选中的 Shelf 对象，索引或工作区发生冲突时保留全部原条目。 */
async function unshelveProjectGitChanges(cwd: string, revision: string, action: Extract<ProjectGitAction, { type: 'unshelve' }>): Promise<GitRunnerResult> {
  if ((await readIntegrationState(cwd)) || (await getGitStatus(cwd)).conflictFiles.length) {
    throw gitCoreError('ZEUS_GIT_SHELF_CONFLICT', 'Finish the current Git operation before unshelving.');
  }
  const changes = await readShelfChanges(cwd, revision);
  const all = new Set([...changes.working, ...changes.index]);
  const selected = action.paths ? new Set(requireRepositoryPaths(cwd, action.paths)) : all;
  if ([...selected].some((path) => !all.has(path))) throw gitCoreError('ZEUS_GIT_SHELF_CHANGED', 'The selected files have changed. Refresh Shelf and try again.');
  // 同一份 Shelf 的暂存区和工作树可能含有不同的重命名关系。
  const renames = [...changes.workingFiles, ...changes.indexFiles].filter((file) => file.originalPath);
  for (let size = 0; size !== selected.size;) {
    size = selected.size;
    for (const { path, originalPath } of renames) {
      if (originalPath && (selected.has(path) || selected.has(originalPath))) {
        selected.add(path);
        selected.add(originalPath);
      }
    }
  }
  const remaining = new Set([...all].filter((path) => !selected.has(path)));
  const source = remaining.size ? await projectShelf(cwd, revision, changes, selected) : revision;
  const remainder = action.remove && remaining.size ? await projectShelf(cwd, revision, changes, remaining) : null;
  const output = await runGitPreservingConflict(cwd, ['stash', 'apply', '--index', source]);
  if (!action.remove || (await getGitStatus(cwd)).conflictFiles.length) return output;
  return combineGitRunnerResults(output, await runGit(cwd, ['update-ref', ...(remainder ? [action.shelfRef, remainder, revision] : ['-d', action.shelfRef, revision])]));
}

/** 按显式推送目标读取提交与净差异，查询全过程不写对象、索引或远端。 */
export async function getProjectGitPushPreview(cwd: string, input: ProjectGitPushPreviewInput): Promise<ProjectGitPushPreview> {
  /** 分页位置与历史查询采用同一边界。 */
  const offset = input.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) throw gitCoreError('ZEUS_GIT_HISTORY_OFFSET_INVALID', '提交分页位置无效。');
  if (typeof input.sourceBranch !== 'string' || typeof input.remote !== 'string' || typeof input.targetBranch !== 'string') throw gitCoreError('ZEUS_GIT_PUSH_PREVIEW_INVALID', '推送预览参数无效。');
  if (!input.remote.trim()) throw gitCoreError('ZEUS_GIT_REMOTE_REQUIRED', '必须选择已配置的远端。');
  /** 仓库身份由调用层解析，此处再次确认 Git 元数据。 */
  const context = await getGitRepositoryContext(cwd);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', '仓库不可用。');
  /** 来源必须是确实存在的本地分支。 */
  const source = await assertNamedBranchExists(context.topLevel, input.sourceBranch);
  /** 远端只从仓库配置中选择，不能将 URL 作为查询输入。 */
  const remote = requireKnownRemote(context, input.remote);
  /** 目标名称沿用实际推送的 Git 校验。 */
  const target = await assertGitBranchFormat(context.topLevel, input.targetBranch, 'push target branch');
  /** 用固定提交号读取，避免同一次查询中分支移动造成范围不一致。 */
  const branchHeadSha = await resolveCommit(context.topLevel, localBranchRef(source));
  const sourceHeadSha = input.sourceRevision ? await resolveCommit(context.topLevel, requireGitObjectId(input.sourceRevision, 'push source commit')) : branchHeadSha;
  if (sourceHeadSha !== branchHeadSha && !(await gitCommitIsAncestor(context.topLevel, sourceHeadSha, branchHeadSha))) {
    throw gitCoreError('ZEUS_GIT_PUSH_RANGE', 'The selected commit is outside the source branch.');
  }
  /** 没有本地记录只表示目标未知，不声明远端分支确实不存在。 */
  const targetHeadSha = context.remoteBranches.includes(`${remote}/${target}`) ? await resolveCommit(context.topLevel, `refs/remotes/${remote}/${target}`) : null;
  /** 已知目标使用提交差集；未知目标展示来源分支完整历史。 */
  const range = targetHeadSha ? `${targetHeadSha}..${sourceHeadSha}` : sourceHeadSha;
  /** 独立读取提交页、总数、远端独有提交与首屏补丁。 */
  const [history, total, behind, diff] = await Promise.all([
    requireGitStdout(context.topLevel, ['log', '--topo-order', `--skip=${offset}`, '-n', '101', '--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1f%P', range, '--']),
    requireGitStdout(context.topLevel, ['rev-list', '--count', range, '--']),
    targetHeadSha ? requireGitStdout(context.topLevel, ['rev-list', '--count', `${sourceHeadSha}..${targetHeadSha}`, '--']) : Promise.resolve('0'),
    offset === 0
      ? (async () => {
          /** hash-object 不带 -w，只计算当前对象格式的空树哈希，兼容不同平台与对象格式。 */
          const base = targetHeadSha ?? (await runGit(context.topLevel, ['hash-object', '-t', 'tree', '--stdin'], '')).stdout.trim();
          return diffSummaryFromText(await requireGitStdout(context.topLevel, ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--find-renames', base, sourceHeadSha, '--']));
        })()
      : Promise.resolve(null),
  ]);
  /** 多读取一条，仅用于判断是否还有下一页。 */
  const commits = parseRecentCommits(history);
  return { sourceHeadSha, targetHeadSha, commits: commits.slice(0, 100), total: Number(total), behind: Number(behind), hasMore: commits.length > 100, diff };
}

async function readRegisteredSubmodules(cwd: string): Promise<{ path: string; initialized: boolean }[]> {
  const raw = await readGitStdout(cwd, ['config', '-z', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']);
  const paths = raw
    .split('\0')
    .filter(Boolean)
    .map((record) => record.slice(record.indexOf('\n') + 1));
  const modules: { path: string; initialized: boolean }[] = [];
  for (const path of paths) {
    requireRepositoryPaths(cwd, [path]);
    const indexEntry = await requireGitStdout(cwd, ['--literal-pathspecs', 'ls-files', '--stage', '--', path]);
    if (!indexEntry.startsWith('160000 ')) continue;
    modules.push({
      path,
      initialized: await lstat(join(cwd, path, '.git')).then(
        () => true,
        () => false,
      ),
    });
  }
  return modules;
}

/** Git 的暂停标记均相对于当前 worktree，不能从同仓库另一工作区读取。 */
async function readIntegrationState(cwd: string): Promise<ProjectGitIntegrationKind | null> {
  const gitDir = await requireGitStdout(cwd, ['rev-parse', '--absolute-git-dir']);
  for (const [marker, state] of [
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase'],
    ['MERGE_HEAD', 'merge'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
  ] as const) {
    if (
      await lstat(join(gitDir, marker)).then(
        () => true,
        () => false,
      )
    )
      return state;
  }
  const pending = await readFile(join(gitDir, 'sequencer/todo'), 'utf8').catch(() => '');
  if (/^pick /mu.test(pending)) return 'cherry-pick';
  if (/^revert /mu.test(pending)) return 'revert';
  return null;
}

/** Git sequencer 在需要 amend 的停顿中保存原 HEAD。 */
async function readRebaseEditHead(cwd: string): Promise<string | undefined> {
  const path = await requireGitStdout(cwd, ['rev-parse', '--git-path', 'rebase-merge/amend']);
  const value = await readFile(resolve(cwd, path), 'utf8').then(
    (text) => text.trim(),
    () => '',
  );
  return /^[a-f0-9]{40,64}$/u.test(value) ? value : undefined;
}

/** 执行项目 Git 工作台白名单动作；调用方不能传入任意子命令或任意工作目录。 */
/** 后台交付退出时沿用 Git runner 的进程组取消，覆盖嵌套任务合入命令。 */
export function withGitOperationSignal<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  return projectGitExecution.run({ ...projectGitExecution.getStore(), signal }, operation);
}

/** 历史比较只读本地 Git 对象，缺失的部分克隆对象不会触发 fetch。 */
export function withLocalGitObjects<T>(operation: () => Promise<T>): Promise<T> {
  const execution = projectGitExecution.getStore();
  return projectGitExecution.run({ ...execution, onCommand: undefined, env: { ...execution?.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' } }, operation);
}

/** 所有工作台写操作在公共仓库锁内执行，并沿用调用方的取消与命令记录。 */
export async function executeProjectGitAction(cwd: string, action: ProjectGitAction, signal?: AbortSignal, env?: NodeJS.ProcessEnv, onCommand?: ProjectGitCommandObserver): Promise<ProjectGitActionResult> {
  return withGitRepositoryOperation(cwd, () => projectGitExecution.run({ signal, env, onCommand }, () => executeProjectGitActionInternal(cwd, action)));
}

/** 在已持有的锁内读取实际仓库状态，校验动作目标后执行 Git。 */
async function executeProjectGitActionInternal(cwd: string, action: ProjectGitAction): Promise<ProjectGitActionResult> {
  const context = await getGitRepositoryContext(cwd);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected directory is not a Git repository.');
  const repositoryPath = context.topLevel;
  let args: string[];
  switch (action.type) {
    case 'history_edit':
      return finishProjectGitAction(repositoryPath, action.type, await executeGitHistoryEdit(repositoryPath, context, action));
    case 'shelve':
      return finishProjectGitAction(repositoryPath, action.type, await shelveProjectGitChanges(repositoryPath, action.message, action.paths));
    case 'unshelve':
    case 'delete_shelf': {
      if (!/^refs\/zeus\/shelf\/[a-f0-9-]{36}$/u.test(action.shelfRef)) throw gitCoreError('ZEUS_GIT_SHELF_INVALID', 'Select a shelf entry.');
      const revision = await resolveCommit(repositoryPath, action.shelfRef);
      if (revision !== action.revision) throw gitCoreError('ZEUS_GIT_SHELF_CHANGED', 'The shelf entry changed. Refresh Shelf and try again.');
      return finishProjectGitAction(
        repositoryPath,
        action.type,
        action.type === 'unshelve' ? await unshelveProjectGitChanges(repositoryPath, revision, action) : await runGit(repositoryPath, ['update-ref', '-d', action.shelfRef, revision]),
      );
    }
    case 'subtree': {
      const [path] = requireRepositoryPaths(repositoryPath, [action.path]);
      if (!path || relative(repositoryPath, resolve(repositoryPath, path)) === '') throw gitCoreError('ZEUS_GIT_SUBTREE_INVALID', '子树必须使用仓库内的子目录。');
      const remote = requireKnownRemote(context, action.remote);
      const branch = await assertGitBranchFormat(repositoryPath, action.branch, 'subtree branch');
      if (action.operation !== 'push' && !(await getGitStatus(repositoryPath)).clean) throw gitCoreError('ZEUS_GIT_DIRTY', '添加或拉取子树前，请先提交或贮藏本地修改。');
      if (action.operation !== 'add') {
        const history = await requireGitStdout(repositoryPath, ['log', '--all', '--format=%b', '--grep=git-subtree-dir:']);
        if (![...history.matchAll(/^git-subtree-dir:\s*(.+)$/gm)].some((match) => match[1]!.trim() === path)) throw gitCoreError('ZEUS_GIT_SUBTREE_INVALID', '该目录没有子树记录，请先确认子树路径。');
      }
      args = ['subtree', action.operation, `--prefix=${path}`, ...(action.operation === 'push' ? [] : ['--squash']), remote, branch];
      break;
    }
    case 'submodule_update': {
      const modules = await readRegisteredSubmodules(repositoryPath);
      if (!modules.some((item) => item.path === action.path)) throw gitCoreError('ZEUS_GIT_SUBMODULE_INVALID', '该路径不是当前仓库登记的子模块。');
      args = ['--literal-pathspecs', 'submodule', 'update', '--init', '--', action.path];
      break;
    }
    case 'continue_integration':
    case 'skip_integration':
    case 'abort_integration': {
      if ((await readIntegrationState(repositoryPath)) !== action.kind) throw gitCoreError('ZEUS_GIT_INTEGRATION_CHANGED', 'The Git operation changed. Refresh and try again.');
      if (action.type === 'skip_integration' && action.kind === 'merge') throw gitCoreError('ZEUS_GIT_INTEGRATION_CHANGED', 'Merge does not support Skip.');
      const flag = action.type === 'abort_integration' ? '--abort' : action.type === 'skip_integration' ? '--skip' : '--continue';
      const command = ['-c', 'core.editor=true', action.kind, flag];
      const mayPauseAgain = action.kind === 'cherry-pick' || action.kind === 'revert' ? action.kind : undefined;
      const output = flag === '--abort' ? await runGit(repositoryPath, command) : await runGitPreservingConflict(repositoryPath, command, mayPauseAgain);
      return finishProjectGitAction(repositoryPath, action.type, combineGitRunnerResults(output, await resumeSmartStash(repositoryPath)));
    }
    case 'fetch': {
      const remote = requireKnownRemote(context, action.remote);
      args = ['fetch', '--prune', remote];
      break;
    }
    case 'rollback': {
      /** 实际状态决定重命名关联，调用方不能额外指定旧路径。 */
      const selected = requireRepositoryPaths(repositoryPath, action.paths);
      const status = await getGitStatus(repositoryPath);
      const entries = selected.map((path) => status.fileStatuses.find((file) => file.path === path));
      if (status.conflictFiles.length || entries.some((file) => !file || file.indexStatus === '?')) throw gitCoreError('ZEUS_GIT_ROLLBACK_INVALID', '文件状态已变化或存在冲突，请刷新后回滚已跟踪文件。');
      /** 恢复重命名的旧路径之前，不覆盖该位置重新出现的文件。 */
      for (const file of entries) {
        if (file?.originalPath && file.indexStatus === 'R') {
          const present = await lstat(resolve(repositoryPath, file.originalPath)).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null;
            throw error;
          });
          if (present) throw gitCoreError('ZEUS_GIT_ROLLBACK_INVALID', `重命名来源位置已有文件：${file.originalPath}`);
        }
      }
      const paths = requireRepositoryPaths(
        repositoryPath,
        entries.flatMap((file) => (file!.originalPath && file!.indexStatus === 'R' ? [file!.originalPath, file!.path] : [file!.path])),
      );
      // 首次提交前只移除索引记录；--cached 保留工作区，包括暂存后继续编辑的内容。
      args = context.headSha ? ['--literal-pathspecs', 'restore', '--source=HEAD', '--staged', '--worktree', '--', ...paths] : ['--literal-pathspecs', 'rm', '--cached', '--force', '--', ...paths];
      break;
    }
    case 'discard': {
      const paths = requireRepositoryPaths(repositoryPath, action.paths);
      const status = await getGitStatus(repositoryPath);
      if (status.conflictFiles.length || paths.some((path) => !status.fileStatuses.some((file) => file.path === path && file.indexStatus !== '?')))
        throw gitCoreError('ZEUS_GIT_DISCARD_INVALID', '只能丢弃已跟踪文件的未暂存修改；未跟踪文件和冲突文件不会被删除。');
      args = ['--literal-pathspecs', 'restore', '--worktree', '--', ...paths];
      break;
    }
    case 'rename_branch': {
      const branch = await assertNamedBranchExists(repositoryPath, action.branchName, 'branch');
      const name = await assertGitBranchFormat(repositoryPath, action.newName, 'new branch');
      args = ['branch', '-m', branch, name];
      break;
    }
    case 'create_tag':
    case 'push_tag':
    case 'delete_tag': {
      const name = requireSafeGitRef(action.tagName, 'tag');
      await requireGitStdout(repositoryPath, ['check-ref-format', `refs/tags/${name}`]);
      if (action.type === 'push_tag') {
        const remote = requireKnownRemote(context, action.remote);
        await requireGitStdout(repositoryPath, ['rev-parse', '--verify', `refs/tags/${name}`]);
        args = ['push', '--no-follow-tags', remote, `refs/tags/${name}:refs/tags/${name}`];
      } else if (action.type === 'delete_tag') args = ['tag', '-d', name];
      else {
        const revision = requireSafeGitRef(action.revision, 'revision');
        const sha = await requireGitStdout(repositoryPath, ['rev-parse', '--verify', `${revision}^{commit}`]);
        args = ['tag', '-a', name, '-m', requireSafeGitText(action.message?.trim() || name, 'tag message'), sha.trim()];
      }
      break;
    }
    case 'stage':
      return finishProjectGitAction(repositoryPath, action.type, await stageRepositoryPaths(repositoryPath, requireRepositoryPaths(repositoryPath, action.paths)));
    case 'unstage':
      args = context.headSha
        ? ['--literal-pathspecs', 'restore', '--staged', '--', ...requireRepositoryPaths(repositoryPath, action.paths)]
        : ['--literal-pathspecs', 'rm', '--cached', '--', ...requireRepositoryPaths(repositoryPath, action.paths)];
      break;
    case 'apply_patch': {
      const patch = action.patch;
      if (!patch.trim() || patch.length > 2 * 1024 * 1024 || patch.includes('\0') || (!patch.includes('\ndiff --git ') && !patch.startsWith('diff --git '))) {
        throw gitCoreError('ZEUS_GIT_PATCH_INVALID', 'Git hunk patch is invalid or exceeds the size limit.');
      }
      if (action.target === 'worktree' && !action.reverse) throw gitCoreError('ZEUS_GIT_PATCH_TARGET_INVALID', 'Working-tree patches may only discard an existing hunk.');
      args = ['apply', ...(action.target === 'worktree' ? [] : ['--cached']), ...(action.reverse ? ['--reverse'] : []), '--whitespace=nowarn', '-'];
      return finishProjectGitAction(repositoryPath, action.type, await runGit(repositoryPath, args, patch));
    }
    case 'commit': {
      const message = requireSafeGitText(action.message, 'commit message');
      if (action.paths !== undefined) {
        // 源码侧勾选代表本次提交范围，不改变未勾选文件的暂存状态。
        if ((action.expectedHeadSha !== undefined && action.expectedHeadSha !== context.headSha) || (action.expectedBranch !== undefined && action.expectedBranch !== context.branch)) {
          throw gitCoreError('ZEUS_GIT_SELECTION_CHANGED', '当前分支或提交已变化，请刷新更改后重新确认提交范围。');
        }
        if (await readIntegrationState(repositoryPath)) throw gitCoreError('ZEUS_GIT_INTEGRATION_ACTIVE', '合并或变基期间请在 Git 工作区解决冲突并继续操作。');
        const status = await getGitStatus(repositoryPath);
        if (status.conflictFiles.length) throw gitCoreError('ZEUS_GIT_CONFLICTS_REMAIN', '请先解决仓库中的冲突。');
        const paths = await selectedCommitPaths(repositoryPath, action.paths, status);
        await stageRepositoryPaths(repositoryPath, paths);
        args = ['--literal-pathspecs', 'commit', '--only', '-m', message, '--', ...paths];
      } else args = ['commit', '-m', message];
      break;
    }
    case 'push': {
      if (!action.sourceBranch) requireNamedCurrentBranch(context);
      const sourceBranch = await assertNamedBranchExists(repositoryPath, action.sourceBranch || context.branch);
      const trackingRemote = await readGitStdout(repositoryPath, ['config', '--get', `branch.${sourceBranch}.remote`]);
      const trackingRef = await readGitStdout(repositoryPath, ['config', '--get', `branch.${sourceBranch}.merge`]);
      const remote = requireKnownRemote(context, action.remote || (trackingRemote === '.' ? undefined : trackingRemote));
      const trackingBranch = (!action.remote || action.remote === trackingRemote) && trackingRef.startsWith('refs/heads/') ? trackingRef.slice(11) : '';
      const targetBranch = await assertGitBranchFormat(repositoryPath, action.targetBranch?.trim() || trackingBranch || sourceBranch, 'push target branch');
      args = [
        'push',
        ...((action.setUpstream ?? !trackingRef) ? ['--set-upstream'] : []),
        ...(action.forceWithLease ? [`--force-with-lease=refs/heads/${targetBranch}:${await readGitStdout(repositoryPath, ['rev-parse', '--verify', `refs/remotes/${remote}/${targetBranch}`])}`] : []),
        ...(action.pushAllTags ? ['--tags'] : action.pushTags ? ['--follow-tags'] : []),
        remote,
        `refs/heads/${sourceBranch}:refs/heads/${targetBranch}`,
      ];
      break;
    }
    case 'pull': {
      requireNamedCurrentBranch(context);
      const trackingRemote = await readGitStdout(repositoryPath, ['config', '--get', `branch.${context.branch}.remote`]);
      const trackingRef = await readGitStdout(repositoryPath, ['config', '--get', `branch.${context.branch}.merge`]);
      const remote = requireKnownRemote(context, action.remote || (trackingRemote === '.' ? undefined : trackingRemote));
      const trackingBranch = (!action.remote || action.remote === trackingRemote) && trackingRef.startsWith('refs/heads/') ? trackingRef.slice(11) : '';
      const targetBranch = await assertGitBranchFormat(repositoryPath, action.targetBranch?.trim() || trackingBranch || context.branch, 'pull branch');
      args = [
        'pull',
        action.strategy === 'rebase' ? '--rebase' : '--no-rebase',
        ...(action.strategy === 'merge' ? [action.commitMerge === false ? '--no-commit' : '--commit', '--no-edit', action.includeMergeLog ? '--log' : '--no-log', action.noFastForward ? '--no-ff' : '--ff'] : []),
        remote,
        targetBranch,
      ];
      break;
    }
    case 'update':
      return finishProjectGitAction(repositoryPath, action.type, await executeProjectGitUpdate(repositoryPath, action.strategy, action.smart === true), { before: context.headSha });
    case 'update_branch': {
      const branch = await assertNamedBranchExists(repositoryPath, action.branchName);
      if (!context.detached && branch === context.branch) return finishProjectGitAction(repositoryPath, action.type, await executeProjectGitUpdate(repositoryPath, action.strategy, false), { before: context.headSha });
      const [remote, upstream, trackingRef] = await Promise.all([
        readGitStdout(repositoryPath, ['config', '--get', `branch.${branch}.remote`]),
        readGitStdout(repositoryPath, ['config', '--get', `branch.${branch}.merge`]),
        requireGitStdout(repositoryPath, ['for-each-ref', '--format=%(upstream)', localBranchRef(branch)]),
      ]);
      if (!remote || !upstream.startsWith('refs/heads/') || !trackingRef.startsWith('refs/remotes/')) throw gitCoreError('ZEUS_GIT_UPSTREAM_REQUIRED', `Branch '${branch}' does not track a remote branch.`);
      const upstreamRef = localBranchRef(await assertGitBranchFormat(repositoryPath, upstream.slice(11), 'upstream branch'));
      /** 从该分支自己的跟踪引用读取结果，避免借用共享的 FETCH_HEAD。 */
      const fetched = await runGit(repositoryPath, ['fetch', '--no-tags', '--no-write-fetch-head', '--', requireKnownRemote(context, remote), upstreamRef]);
      const [upstreamSha, localSha] = await Promise.all([resolveCommit(repositoryPath, trackingRef), resolveCommit(repositoryPath, localBranchRef(branch))]);
      if (await gitCommitIsAncestor(repositoryPath, upstreamSha, localSha)) return finishProjectGitAction(repositoryPath, action.type, fetched, { before: localSha, after: localSha });
      if (!(await gitCommitIsAncestor(repositoryPath, localSha, upstreamSha))) {
        throw gitCoreError('ZEUS_GIT_UPDATE_BRANCH_DIVERGED', `Branch '${branch}' has diverged. Check it out before updating with Merge or Rebase.`);
      }
      /** 无强制标记的本地 fetch 让 Git 同时保护快进和其他 worktree 中的签出。 */
      const updated = await runGit(repositoryPath, ['fetch', '--no-tags', '--no-write-fetch-head', '.', `${upstreamSha}:${localBranchRef(branch)}`]);
      return finishProjectGitAction(repositoryPath, action.type, combineGitRunnerResults(fetched, updated), { before: localSha, after: upstreamSha });
    }
    case 'checkout':
      // 子模块跟随父仓库记录的提交，Git 拒绝覆盖其本地修改。
      args = ['switch', '--recurse-submodules', await assertGitBranchFormat(repositoryPath, action.branchName, 'branch')];
      break;
    case 'checkout_rebase': {
      if (context.detached || context.branch !== action.expectedBranch || context.headSha !== action.expectedHeadSha || !context.headSha) {
        throw gitCoreError('ZEUS_GIT_CHECKOUT_REBASE_CONTEXT_CHANGED', 'The current branch or HEAD changed. Refresh before starting Checkout and Rebase.');
      }
      const branchName = action.baseRef ? await assertGitBranchFormat(repositoryPath, action.branchName, 'branch') : await assertNamedBranchExists(repositoryPath, action.branchName);
      const output = await runWithSmartStash(repositoryPath, 'Checkout and Rebase', async () => {
        const switched = await executeProjectGitActionInternal(repositoryPath, action.baseRef ? { type: 'create_branch', branchName, baseRef: action.baseRef, trackRemote: true } : { type: 'checkout', branchName });
        if (switched.outcome !== 'completed') return switched;
        try {
          return combineGitRunnerResults(switched, await runGitPreservingConflict(repositoryPath, ['rebase', context.headSha], 'rebase'));
        } catch (error) {
          throw gitCoreError('ZEUS_GIT_CHECKOUT_REBASE_FAILED', `Checked out '${branchName}', but the rebase did not complete.`, gitErrorOutput(error));
        }
      });
      return finishProjectGitAction(repositoryPath, action.type, output);
    }
    case 'checkout_revision':
      args = ['switch', '--recurse-submodules', '--detach', await resolveCommit(repositoryPath, action.revision)];
      break;
    case 'create_branch': {
      const branchName = await assertGitBranchFormat(repositoryPath, action.branchName, 'branch');
      const requestedBase = action.baseRef?.trim() || '';
      const baseRef = requestedBase ? (action.trackRemote ? await assertGitBranchFormat(repositoryPath, requestedBase, 'base branch') : await resolveCommit(repositoryPath, requestedBase)) : null;
      if (action.trackRemote && baseRef) await resolveCommit(repositoryPath, baseRef);
      const tracking = action.trackRemote ? ['--track'] : [];
      args = action.checkout === false ? ['branch', ...tracking, branchName] : ['switch', '--recurse-submodules', ...tracking, '-c', branchName];
      if (baseRef) args.push(baseRef);
      break;
    }
    case 'delete_branch':
      args = ['branch', '-d', await assertNamedBranchExists(repositoryPath, action.branchName)];
      break;
    case 'revert':
      args = ['revert', '--no-edit', await resolveCommit(repositoryPath, action.revision)];
      break;
    case 'cherry_pick':
      args = ['cherry-pick', await resolveCommit(repositoryPath, action.revision)];
      break;
    case 'merge':
      if (typeof action.expectedBranch !== 'string' || !action.expectedBranch.trim() || typeof action.expectedHeadSha !== 'string' || !action.expectedHeadSha.trim()) {
        throw gitCoreError('ZEUS_GIT_MERGE_CONTEXT_REQUIRED', '合并必须提供已确认的目标分支与提交，请刷新仓库后重新确认。');
      }
      if (context.detached || action.expectedBranch !== context.branch || action.expectedHeadSha !== context.headSha) {
        throw gitCoreError('ZEUS_GIT_MERGE_CONTEXT_CHANGED', '目标分支或提交已变化，本次合并未执行。请刷新仓库后重新确认。');
      }
      args = ['merge', '--no-edit', await assertGitBranchFormat(repositoryPath, action.branchName, 'merge branch')];
      break;
    case 'rebase':
      if ((action.expectedBranch !== undefined || action.expectedHeadSha !== undefined) && (context.detached || context.branch !== action.expectedBranch || context.headSha !== action.expectedHeadSha)) {
        throw gitCoreError('ZEUS_GIT_REBASE_CONTEXT_CHANGED', 'The current branch or HEAD changed. Refresh before starting Rebase.');
      }
      args = ['rebase', await assertGitBranchFormat(repositoryPath, action.branchName, 'rebase branch')];
      break;
    case 'stash':
      args = ['stash', 'push', ...(action.includeUntracked ? ['-u'] : []), ...(action.keepIndex ? ['--keep-index'] : []), '-m', requireSafeGitText(action.message || 'Zeus shelf', 'stash message')];
      break;
    case 'apply_stash':
      args = ['stash', action.pop ? 'pop' : 'apply', requireStashRef(action.stashRef)];
      break;
    case 'drop_stash':
      args = ['stash', 'drop', requireStashRef(action.stashRef)];
      break;
  }
  const conflictCapable =
    (action.type === 'subtree' && action.operation === 'pull') || action.type === 'pull' || action.type === 'merge' || action.type === 'rebase' || action.type === 'apply_stash' || action.type === 'revert' || action.type === 'cherry_pick';
  const pausedKind = action.type === 'cherry_pick' ? 'cherry-pick' : action.type === 'revert' ? 'revert' : undefined;
  const operation = () => (conflictCapable ? runGitPreservingConflict(repositoryPath, args, pausedKind) : runGit(repositoryPath, args));
  const switchingAction = action.type === 'checkout' || action.type === 'checkout_revision' || (action.type === 'create_branch' && action.checkout !== false) ? action : null;
  if (switchingAction && (await getGitStatus(repositoryPath)).conflictFiles.length > 0) {
    throw gitCoreError('ZEUS_GIT_CHECKOUT_CONFLICTED', `当前仓库存在未解决的冲突，无法切换到${projectGitSwitchTarget(switchingAction)}。请先处理并确认冲突文件；本次切换未执行。`);
  }
  try {
    const output = switchingAction?.smart ? await runWithSmartStash(repositoryPath, 'Smart Checkout', operation) : await operation();
    if (action.type === 'create_branch' && context.headSha) await recordGitBranchSourceHead(repositoryPath, action.branchName, await resolveCommit(repositoryPath, localBranchRef(action.branchName)));
    return finishProjectGitAction(repositoryPath, action.type, output, action.type === 'pull' ? { before: context.headSha } : undefined);
  } catch (error) {
    if (switchingAction && !switchingAction.smart) throw classifyGitSwitchFailure(switchingAction, error);
    throw error;
  }
}

/** 提交路径与选择时的状态对应，并纳入被重命名文件原来的路径。 */
async function selectedCommitPaths(cwd: string, requested: string[], status: GitStatusSummary): Promise<string[]> {
  const paths = requireRepositoryPaths(cwd, requested);
  for (const path of [...paths]) {
    const file = status.fileStatuses.find((item) => item.path === path);
    if (!file || path.endsWith('/')) throw gitCoreError('ZEUS_GIT_SELECTION_CHANGED', 'Refresh Local Changes and select changed files.');
    if (file.category !== 'renamed' || !file.originalPath || paths.includes(file.originalPath)) continue;
    const entry = await lstat(resolve(cwd, file.originalPath)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (entry) throw gitCoreError('ZEUS_GIT_SELECTION_CHANGED', 'The renamed source path exists again. Select that path too, or resolve its changes.');
    paths.push(file.originalPath);
  }
  return paths;
}

type ProjectGitSwitchAction = Extract<ProjectGitAction, { type: 'checkout' | 'checkout_revision' | 'create_branch' }>;

function projectGitSwitchTarget(action: ProjectGitSwitchAction): string {
  if (action.type === 'checkout') return `分支“${action.branchName}”`;
  if (action.type === 'checkout_revision') return `所选提交“${action.revision}”`;
  return `新分支“${action.branchName}”`;
}

/** 把 Git 的保护性拒绝转换为可执行的用户提示；原始输出只进入详情，不作为摘要。 */
function classifyGitSwitchFailure(action: ProjectGitSwitchAction, error: unknown): Error & { code: string; details?: string } {
  const output = gitErrorOutput(error);
  const target = projectGitSwitchTarget(action);
  if (/(?:already (?:used by|checked out(?: in| at)?|in use).*worktree|is already used by worktree|is already checked out)/iu.test(output)) {
    return gitCoreError('ZEUS_GIT_CHECKOUT_BRANCH_IN_USE', `无法切换到${target}：该分支已在其他工作区中使用。请先在其他工作区切换到别的分支，或在对应工作区继续操作；本次切换未执行。`, output);
  }
  const trackedChanges =
    /(?:local changes to the following files would be overwritten by (?:checkout|switch)|your local changes[\s\S]*would be overwritten by (?:checkout|switch)|please commit your changes or stash them before you switch branches)/iu.test(
      output,
    );
  const untrackedFiles = /(?:following )?untracked working tree files would be overwritten by (?:checkout|switch)/iu.test(output);
  if (trackedChanges || untrackedFiles) {
    const kind = trackedChanges && untrackedFiles ? '未提交修改和未跟踪文件' : trackedChanges ? '未提交修改' : '未跟踪文件';
    return gitCoreError('ZEUS_GIT_CHECKOUT_BLOCKED', `无法切换到${target}：当前工作区的${kind}会被目标内容覆盖。切换未执行；请先提交、贮藏，或检查后放弃/移开相关文件。`, output);
  }
  return gitCoreError('ZEUS_GIT_SWITCH_FAILED', `切换到${target}未完成，Git 未确认是否修改了工作区。请刷新仓库状态并查看错误详情后再继续。`, output);
}

function gitErrorOutput(error: unknown): string {
  if (!error || typeof error !== 'object') return typeof error === 'string' ? error : 'Git 命令执行失败。';
  const candidate = error as { message?: unknown; stderr?: unknown; stdout?: unknown };
  return (
    [candidate.stderr, candidate.stdout, candidate.message]
      .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
      .map((value) => value.trim())
      .join('\n') || 'Git 命令执行失败。'
  );
}

async function finishProjectGitAction(repositoryPath: string, action: ProjectGitAction['type'], output: GitRunnerResult, update?: { before: string; after?: string }): Promise<ProjectGitActionResult> {
  const nextContext = await getGitRepositoryContext(repositoryPath);
  const nextStatus = await getGitStatus(repositoryPath);
  const integration = action === 'cherry_pick' || action === 'revert' || action === 'continue_integration' || action === 'skip_integration' ? await readIntegrationState(repositoryPath) : null;
  return {
    action,
    outcome: nextStatus.conflictFiles.length > 0 || integration === 'cherry-pick' || integration === 'revert' ? 'conflict' : 'completed',
    branch: nextContext.branch,
    headSha: nextContext.headSha,
    conflictFiles: nextStatus.conflictFiles,
    stdout: redactGitOutput(output.stdout),
    stderr: redactGitOutput(output.stderr),
    ...(update ? { updateRange: { before: update.before, after: update.after ?? nextContext.headSha } } : {}),
  };
}

async function executeProjectGitUpdate(repositoryPath: string, strategy: 'merge' | 'rebase' | 'reset', smart: boolean): Promise<GitRunnerResult> {
  const context = await getGitRepositoryContext(repositoryPath);
  requireNamedCurrentBranch(context);
  const upstream = await readGitStdout(repositoryPath, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
  if (!upstream) throw gitCoreError('ZEUS_GIT_UPSTREAM_REQUIRED', `Current branch ${context.branch} does not track a remote branch.`);
  await resolveCommit(repositoryPath, upstream);
  const operation = async (): Promise<GitRunnerResult> => {
    const fetched = await runGit(repositoryPath, ['fetch', '--all', '--prune']);
    const integrated =
      strategy === 'reset'
        ? await runGit(repositoryPath, ['reset', '--hard', upstream])
        : strategy === 'rebase'
          ? await runGitPreservingConflict(repositoryPath, ['rebase', upstream])
          : await runGitPreservingConflict(repositoryPath, ['merge', '--no-edit', upstream]);
    return combineGitRunnerResults(fetched, integrated);
  };
  return smart ? runWithSmartStash(repositoryPath, 'Smart Update', operation) : operation();
}

/** 本地改动在 Git 操作暂停期间保留在可从 Stash 访问的对象中。 */
async function runWithSmartStash(repositoryPath: string, label: string, operation: () => Promise<GitRunnerResult>): Promise<GitRunnerResult> {
  const before = await getGitStatus(repositoryPath);
  if (before.conflictFiles.length > 0 || (await readIntegrationState(repositoryPath))) throw gitCoreError('ZEUS_GIT_CONFLICT_IN_PROGRESS', 'Finish the current Git operation before continuing.');
  if (before.clean) return operation();
  const marker = await smartStashMarker(repositoryPath);
  // 在终端结束的操作仍可从 Stash 手动恢复，旧标记不能用于本次操作。
  await rm(marker, { force: true });
  const message = `Zeus ${label} ${new Date().toISOString()}`;
  const previousStash = await readGitStdout(repositoryPath, ['rev-parse', '--verify', 'refs/stash']);
  const saved = await runGit(repositoryPath, ['stash', 'push', '-u', '-m', message]);
  const stashHash = await readGitStdout(repositoryPath, ['rev-parse', '--verify', 'refs/stash']);
  if (!stashHash || stashHash === previousStash) throw gitCoreError('ZEUS_GIT_SMART_STASH_UNAVAILABLE', 'Git could not save these local changes to a new Stash.', saved.stdout);
  await writeFile(marker, stashHash, { flag: 'wx' });
  let operated: GitRunnerResult;
  try {
    operated = await operation();
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Git operation failed.';
    const restored = await resumeSmartStash(repositoryPath).catch((restoreError: unknown) => {
      throw gitCoreError('ZEUS_GIT_SMART_OPERATION_FAILED', reason, gitErrorOutput(restoreError));
    });
    if ((await getGitStatus(repositoryPath)).conflictFiles.length > 0) {
      return combineGitRunnerResults(saved, restored, { stdout: '', stderr: reason });
    }
    throw gitCoreError('ZEUS_GIT_SMART_OPERATION_FAILED', reason, [restored.stdout, restored.stderr].filter(Boolean).join('\n'));
  }
  return combineGitRunnerResults(saved, operated, await resumeSmartStash(repositoryPath));
}

/** 暂存恢复标记属于发起操作的 worktree。 */
async function smartStashMarker(cwd: string): Promise<string> {
  return resolve(cwd, await requireGitStdout(cwd, ['rev-parse', '--git-path', 'zeus-smart-stash']));
}

/** Git 完成或终止当前操作后恢复原来的暂存区和工作树。 */
async function resumeSmartStash(repositoryPath: string): Promise<GitRunnerResult> {
  const marker = await smartStashMarker(repositoryPath);
  const stashHash = await readFile(marker, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  if (!/^[a-f0-9]{40,64}$/u.test(stashHash)) return { stdout: '', stderr: '' };
  if ((await readIntegrationState(repositoryPath)) || (await getGitStatus(repositoryPath)).conflictFiles.length > 0) {
    return { stdout: '', stderr: `Local changes are saved in stash ${stashHash.slice(0, 8)} while Git is paused.` };
  }
  await rm(marker);
  try {
    const restoration = await restoreSmartStash(repositoryPath, stashHash);
    return restoration.conflict ? combineGitRunnerResults(restoration.output, { stdout: '', stderr: `Restoring local changes caused conflicts. Stash ${stashHash.slice(0, 8)} was preserved.` }) : restoration.output;
  } catch (error) {
    throw gitCoreError('ZEUS_GIT_SMART_RESTORE_FAILED', `Local changes remain saved in stash ${stashHash.slice(0, 8)}.`, gitErrorOutput(error));
  }
}

async function restoreSmartStash(repositoryPath: string, stashHash: string): Promise<{ output: GitRunnerResult; conflict: boolean }> {
  const restored = await runGitPreservingConflict(repositoryPath, ['stash', 'apply', '--index', stashHash]);
  const restoredStatus = await getGitStatus(repositoryPath);
  if (restoredStatus.conflictFiles.length > 0) return { output: restored, conflict: true };
  const stashList = await readGitStdout(repositoryPath, ['stash', 'list', '--format=%gd%x1f%H']);
  const stashRef = splitLines(stashList)
    .map((line) => line.split('\x1f'))
    .find(([, hash]) => hash === stashHash)?.[0];
  let dropped: GitRunnerResult = { stdout: '', stderr: '' };
  if (stashRef) {
    try {
      dropped = await runGit(repositoryPath, ['stash', 'drop', stashRef]);
    } catch (error) {
      dropped = { stdout: '', stderr: `Local changes were restored, but temporary stash ${stashHash.slice(0, 8)} could not be removed: ${error instanceof Error ? error.message : 'unknown error'}` };
    }
  }
  return { output: combineGitRunnerResults(restored, dropped), conflict: false };
}

function combineGitRunnerResults(...results: GitRunnerResult[]): GitRunnerResult {
  return {
    stdout: results
      .map((result) => result.stdout.trim())
      .filter(Boolean)
      .join('\n'),
    stderr: results
      .map((result) => result.stderr.trim())
      .filter(Boolean)
      .join('\n'),
  };
}

function requireNamedCurrentBranch(context: GitRepositoryContext): string {
  if (context.detached) throw gitCoreError('ZEUS_GIT_NAMED_BRANCH_REQUIRED', 'This action requires a current named branch. Create or check out a local branch first.');
  return context.branch;
}

/** 读取一个精确提交或贮藏的文件和差异，供独立 Repository Diff 与历史检查器复用。 */
export async function getProjectGitCommitDetail(cwd: string, commitHash: string): Promise<ProjectGitCommitDetail> {
  const context = await getGitRepositoryContext(cwd);
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected directory is not a Git repository.');
  const requestedRevision = commitHash.trim();
  const stashRef = /^stash@\{\d+\}$/u.test(requestedRevision) ? requireStashRef(requestedRevision) : null;
  const commit = await resolveCommit(context.topLevel, stashRef ?? requestedRevision);
  const [metadata, numstat, diffText, containingBranches] = await Promise.all([
    requireGitStdout(context.topLevel, ['-c', 'core.quotePath=false', 'show', '-s', '--decorate=full', `${gitHistoryCommitFormat}%x1f%B`, commit]),
    stashRef
      ? requireGitStdout(context.topLevel, ['-c', 'core.quotePath=false', 'stash', 'show', '--include-untracked', '--find-renames', '--numstat', '-z', stashRef])
      : requireGitStdout(context.topLevel, ['-c', 'core.quotePath=false', 'show', '--format=', '--diff-merges=first-parent', '--find-renames', '--numstat', '-z', commit]),
    stashRef
      ? requireGitStdout(context.topLevel, ['-c', 'core.quotePath=false', 'stash', 'show', '--include-untracked', '--patch', '--no-ext-diff', '--find-renames', stashRef])
      : runGit(context.topLevel, ['-c', 'core.quotePath=false', 'show', '--format=', '--diff-merges=first-parent', '--no-ext-diff', '--no-textconv', '--find-renames', commit]).then((result) => result.stdout),
    stashRef ? '' : readGitStdout(context.topLevel, ['for-each-ref', '--contains', commit, '--format=%(refname)', 'refs/heads', 'refs/remotes']),
  ]);
  const [hash = commit, shortHash = commit.slice(0, 8), subject = '', author = '', authoredAt = '', parents = '', authorEmail, committedAt, decoration, ...bodyParts] = metadata.split('\x1f');
  const files = parseGitNumStat(numstat);
  return {
    commit: { hash, shortHash, subject, author, authoredAt, parentHashes: splitLines(parents.replace(/\s+/gu, '\n')), authorEmail, committedAt, refs: decoration?.split(', ').filter(Boolean) },
    body: bodyParts.join('\x1f').trim(),
    parentHashes: splitLines(parents.replace(/\s+/gu, '\n')),
    files,
    diff: { isRepository: true, files: files.map((file) => file.path), diffText, fileDiffs: parseGitUnifiedDiff(diffText) },
    containingBranches: splitLines(containingBranches),
  };
}

/** 读取 Git 差异；回收的工作树通过固定目标提交比较，不读取来源仓库的工作目录。 */
export async function getProjectGitComparisonDiff(cwd: string, branchName: string, mode: 'current' | 'working-tree' | 'staged' | 'unstaged', path?: string, summaryOnly = false, targetCommit?: string): Promise<GitDiffSummary> {
  /** 单文件范围使用字面量路径，不能由文件名注入 Git pathspec。 */
  const paths = path === undefined ? ['.'] : [`:(literal)${requireSafeWorkspacePath(path)}`];
  if (path !== undefined && mode === 'working-tree' && branchName === 'HEAD') return getGitDiff(cwd, path);
  /** 比较只依赖 Git 根和固定引用，不重复枚举分支、远端和 worktree。 */
  const topLevel = await requireGitStdout(cwd, ['rev-parse', '--show-toplevel']).catch(() => {
    throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected directory is not a Git repository.');
  });
  const revision = mode === 'current' || mode === 'working-tree' ? await resolveCommit(topLevel, branchName) : null;
  /** 选中已提交文件时固定两端，供补丁和授权全文共用重命名结果。 */
  const committedHead = mode === 'current' && (targetCommit || (path !== undefined && !summaryOnly)) ? await resolveCommit(topLevel, targetCommit ?? 'HEAD') : null;
  /** 文件清单保留真实增删统计和重命名，不生成全部文件的补丁。 */
  const comparison = committedHead ? [revision!, committedHead] : mode === 'staged' ? ['--cached'] : mode === 'unstaged' ? [] : [mode === 'working-tree' ? revision! : `${revision}..HEAD`];
  const args = ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--find-renames', ...comparison];
  if (!summaryOnly) {
    if (path !== undefined) {
      /** 重命名检测先读取名称，补丁仍限定为选中文件的两个路径。 */
      const entry = await readGitPreviewRename(topLevel, comparison, requireSafeWorkspacePath(path), Boolean(committedHead));
      if (entry?.originalPath) paths.push(`:(literal)${entry.originalPath}`, `:(literal)${entry.path}`);
    }
    return diffSummaryFromText((await runGit(topLevel, [...args, '--', ...paths])).stdout);
  }
  /** 两项统计独立读取，不传输补丁正文。 */
  const [names, stats] = await Promise.all([
    runGit(topLevel, [...args, '--name-status', '-z', '--', ...paths]).then((result) => result.stdout),
    runGit(topLevel, [...args, '--raw', '--numstat', '-z', '--', ...paths]).then((result) => result.stdout),
  ]);
  /** 行数按新路径与名称状态对齐，保留重命名身份。 */
  const statsByPath = new Map(parseGitNumStat(stats).map((entry) => [entry.path, entry]));
  /** 空 hunks 仅表示本次只读统计，预览仍独立读取真实补丁。 */
  const fileDiffs = parseGitNameStatus(names).map((entry): GitFileDiff => ({
    oldPath: entry.changeType === 'added' ? '' : (entry.originalPath ?? entry.path),
    newPath: entry.changeType === 'deleted' ? '' : entry.path,
    changeType: entry.changeType,
    isSubmodule: statsByPath.get(entry.path)?.isSubmodule,
    addedLines: statsByPath.get(entry.path)?.additions ?? 0,
    deletedLines: statsByPath.get(entry.path)?.deletions ?? 0,
    hunks: [],
  }));
  return { isRepository: true, files: fileDiffs.map((file) => file.newPath || file.oldPath), diffText: '', fileDiffs };
}

/** 读取已授权源码路径在所属工作树 HEAD 中的普通文件字节；已暂存的新文件使用空基线。 */
export async function readGitHeadFile(absolutePath: string, maximumBytes: number): Promise<Buffer | null> {
  /** 从文件所在目录解析 HEAD，嵌套仓库和独立 worktree 使用自己的提交。 */
  const cwd = dirname(absolutePath);
  /** 只读本地对象，部分克隆缺少对象时不触发取回。 */
  const env = { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' };
  /** 元数据调用只读取一个文件，超时单位为毫秒。 */
  const options = { cwd, env, timeout: 5_000, maxBuffer: 16 * 1024 };
  /** Git 路径参数相对于 cwd，并按字面量解释名称中的通配符。 */
  const path = basename(absolutePath);
  /** 固定提交对象；首次提交前的索引仍可提供跟踪状态。 */
  const head = await execFileAsync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], options)
    .then(({ stdout }) => stdout.trim())
    .catch((error: { code?: number; stderr?: string }) => {
      if (error.code === 1 && !error.stderr) return '';
      throw error;
    });
  /** 提交树记录保留文件模式，防止把符号链接目标当成旧正文。 */
  const entry = head ? (await execFileAsync('git', ['--literal-pathspecs', 'ls-tree', '-z', head, '--', path], options)).stdout : '';
  if (!entry) {
    /** 只有索引中的普通文件有空基线，未跟踪文件和冲突索引不生成标记。 */
    const { stdout } = await execFileAsync('git', ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', path], options);
    return /^100(?:644|755) [a-f0-9]{40,64} 0\t/u.test(stdout) ? Buffer.alloc(0) : null;
  }
  /** 对象 ID 取自当前提交树，传给 Git 时不再包含文件名。 */
  const blob = /^100(?:644|755) blob ([a-f0-9]{40,64})\t/u.exec(entry)?.[1];
  if (!blob) return null;

  return new Promise((resolveResult, reject) => {
    /** 保留原始字节，源码服务可使用相同的 UTF-8 校验。 */
    const child = spawnManagedProcess('git', ['cat-file', 'blob', blob], { cwd, env });
    /** 历史正文与当前源码采用相同的字节上限。 */
    const chunks: Buffer[] = [];
    /** 已收到的正文字节数。 */
    let size = 0;
    /** 限制单次本地对象读取时间，单位为毫秒。 */
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeout);
    child.stdin.end();
    child.stderr.resume();
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maximumBytes) child.kill('SIGKILL');
      else chunks.push(chunk);
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolveResult(code === 0 && size <= maximumBytes ? Buffer.concat(chunks, size) : null);
    });
  });
}

/** 读取文件当前版本的逐行归属；只读命令不修改工作区、索引或引用。 */
export async function getFileBlame(cwd: string, filePath: string, ref?: string, expectedSha256?: string): Promise<GitFileBlame> {
  const projectRoot = canonicalFilesystemPath(cwd);
  const requestedPath = filePath;
  if (!requestedPath || requestedPath.includes('\0') || isAbsolute(requestedPath) || requestedPath.includes('\\')) {
    throw gitCoreError('ZEUS_GIT_PATH_INVALID', 'A source file path must be a safe relative path.');
  }
  const normalizedPath = requestedPath;
  const pathSegments = normalizedPath.split(sep).filter(Boolean);
  if (pathSegments.some((segment) => segment === '.' || segment === '..' || segment === '.git')) {
    throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Invalid source file path: ${filePath}`);
  }
  const absolutePath = canonicalFilesystemPath(resolve(projectRoot, normalizedPath));
  if (!isPathInside(projectRoot, absolutePath) || absolutePath === projectRoot) {
    throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Source file path escapes the selected project: ${filePath}`);
  }

  // 文件可能位于子模块或独立子仓库，授权边界仍由项目根目录约束。
  if (relative(projectRoot, absolutePath).split(sep).includes('.git')) throw gitCoreError('ZEUS_GIT_PATH_INVALID', '不能读取 Git 管理目录的归属。');
  const context = await getGitRepositoryContext(dirname(absolutePath));
  if (!context.isRepository) throw gitCoreError('ZEUS_GIT_REPOSITORY_REQUIRED', 'The selected directory is not a Git repository.');
  const repositoryRoot = canonicalFilesystemPath(context.topLevel);
  if (!isPathInside(repositoryRoot, absolutePath) || absolutePath === repositoryRoot) {
    throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Source file path is outside the Git repository: ${filePath}`);
  }
  const repositoryPath = relative(repositoryRoot, absolutePath);
  if (!repositoryPath || isAbsolute(repositoryPath) || repositoryPath === '..' || repositoryPath.startsWith(`..${sep}`)) {
    throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Invalid repository-relative source path: ${filePath}`);
  }

  const revision = ref?.trim() ? await resolveCommit(repositoryRoot, ref) : undefined;
  const verifyContent = async () => {
    if (expectedSha256 === undefined) return;
    if (revision || !/^[a-f0-9]{64}$/u.test(expectedSha256)) throw gitCoreError('ZEUS_GIT_BLAME_REVISION_INVALID', '源码版本校验参数无效。');
    const bytes = await readFile(absolutePath);
    const actual = createHash('sha256').update(bytes).digest('hex');
    // 会话预览的 UTF-8 解码会去除 BOM，兼容正文摘要和项目编辑器的原始字节摘要。
    const previewHash = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? createHash('sha256').update(bytes.subarray(3)).digest('hex') : actual;
    if (actual !== expectedSha256 && previewHash !== expectedSha256) throw gitCoreError('ZEUS_GIT_BLAME_STALE', '文件内容已经变化，请重新打开文件后查看归属。');
  };
  await verifyContent();
  const args = ['-c', 'core.quotePath=false', '--no-pager', 'blame', '--line-porcelain', ...(revision ? [revision] : []), '--', repositoryPath];
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync('git', args, { cwd: repositoryRoot, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }));
  } catch (error) {
    throw gitCoreError('ZEUS_GIT_BLAME_FAILED', `Unable to read Git blame for ${filePath}.`, commandFailureDetail(error));
  }
  await verifyContent();
  return {
    path: relative(projectRoot, absolutePath).split(sep).join('/'),
    lines: parseGitBlamePorcelain(stdout),
  };
}

/** 解析 `git blame --line-porcelain` 的记录块，兼容多行归属块和逐行归属输出。 */
export function parseGitBlamePorcelain(stdout: string): GitBlameLine[] {
  const records = stdout.split('\n');
  const result: GitBlameLine[] = [];
  let index = 0;
  while (index < records.length) {
    const header = records[index]?.match(/^([0-9a-f]{40,64})\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/u);
    if (!header) {
      index += 1;
      continue;
    }
    index += 1;
    const metadata: Record<string, string> = {};
    while (index < records.length && !records[index]!.startsWith('\t')) {
      const separator = records[index]!.indexOf(' ');
      if (separator > 0) metadata[records[index]!.slice(0, separator)] = records[index]!.slice(separator + 1);
      index += 1;
    }
    const firstLine = Number.parseInt(header[3]!, 10);
    const lineCount = Math.max(1, Number.parseInt(header[4] ?? '1', 10) || 1);
    const authorTime = Number.parseInt(metadata['author-time'] ?? '', 10);
    for (let offset = 0; offset < lineCount && index < records.length; offset += 1) {
      if (!records[index]!.startsWith('\t')) break;
      index += 1;
      const commitHash = header[1]!;
      result.push({
        commitHash,
        shortHash: commitHash.slice(0, 8),
        author: metadata.author?.trim() || 'Unknown',
        authorTime: Number.isFinite(authorTime) ? authorTime : 0,
        subject: metadata.summary?.trim() || '',
        line: firstLine + offset,
      });
    }
  }
  return result;
}

function parseProjectGitStashes(stdout: string): ProjectGitStashEntry[] {
  return splitLines(stdout)
    .map((line) => {
      const [ref = '', hash = '', subject = '', author = '', authoredAt = ''] = line.split('\x1f');
      return { ref, hash, subject, author, authoredAt };
    })
    .filter((entry) => entry.ref.length > 0 && entry.hash.length > 0);
}

/** Git 一次性返回所有本地分支的上游及差异，避免为每个分支额外启动 rev-list。 */
function parseProjectGitBranchTracking(stdout: string): {
  upstreams: Record<string, string>;
  divergences: Record<string, { ahead: number; behind: number }>;
} {
  const rows = splitLines(stdout).map((line) => {
    const [branch = '', upstream = '', track = ''] = line.split('\t');
    const ahead = Number.parseInt(track.match(/\bahead (\d+)\b/u)?.[1] ?? '0', 10) || 0;
    const behind = Number.parseInt(track.match(/\bbehind (\d+)\b/u)?.[1] ?? '0', 10) || 0;
    return { branch, upstream, ahead, behind };
  });
  return {
    upstreams: Object.fromEntries(rows.filter((row) => row.branch).map((row) => [row.branch, row.upstream])),
    divergences: Object.fromEntries(rows.filter((row) => row.branch && row.upstream).map((row) => [row.branch, { ahead: row.ahead, behind: row.behind }])),
  };
}

async function readProjectGitRecentRefs(cwd: string, reflog: string, context: GitRepositoryContext, tags: string[]): Promise<ProjectGitRecentRef[]> {
  const local = new Set(context.localBranches);
  const remote = new Set(context.remoteBranches);
  const tagSet = new Set(tags);
  const candidates = splitLines(reflog)
    .flatMap((subject) => {
      const match = /^checkout: moving from .+ to (.+)$/u.exec(subject);
      return match?.[1]?.trim() ? [match[1].trim()] : [];
    })
    .filter((ref, index, values) => ref !== context.branch && values.indexOf(ref) === index)
    .slice(0, 12);
  const resolved = await Promise.all(
    candidates.map(async (ref): Promise<ProjectGitRecentRef | null> => {
      const kind: ProjectGitRecentRef['kind'] = local.has(ref) ? 'local' : remote.has(ref) ? 'remote' : tagSet.has(ref) ? 'tag' : 'revision';
      try {
        await resolveCommit(cwd, ref);
        return { ref, kind };
      } catch {
        return null;
      }
    }),
  );
  return resolved.filter((item): item is ProjectGitRecentRef => item !== null);
}

function requireKnownRemote(context: GitRepositoryContext, requested?: string): string {
  const remote = requested?.trim() || (context.remotes.includes('origin') ? 'origin' : context.remotes[0]);
  if (!remote || remote.startsWith('-') || remote.includes('\0') || !context.remotes.includes(remote)) throw gitCoreError('ZEUS_GIT_REMOTE_REQUIRED', 'A configured repository remote is required.');
  return remote;
}

function requireRepositoryPaths(repositoryPath: string, paths: string[]): string[] {
  const normalized = Array.from(new Set(paths));
  if (normalized.length === 0) throw gitCoreError('ZEUS_GIT_PATH_REQUIRED', 'At least one repository path is required.');
  for (const path of normalized) {
    if (!path || isAbsolute(path) || path.includes('\0')) throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Invalid repository path: ${path}`);
    const target = resolve(repositoryPath, path);
    const targetRelative = relative(repositoryPath, target);
    if (targetRelative === '..' || targetRelative.startsWith(`..${sep}`) || isAbsolute(targetRelative)) throw gitCoreError('ZEUS_GIT_PATH_INVALID', `Repository path is outside the selected repository: ${path}`);
  }
  return normalized;
}

function requireStashRef(value: string): string {
  const normalized = value.trim();
  if (!/^stash@\{\d+\}$/u.test(normalized)) throw gitCoreError('ZEUS_GIT_STASH_REF_INVALID', `Invalid stash reference: ${normalized}`);
  return normalized;
}

/** 只读获取指定目录此刻所在的 Git 分支，供会话界面展示真实执行现场。 */
export async function getGitWorkingContext(cwd: string): Promise<GitWorkingContext> {
  try {
    await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd });
    const branch = (await execFileAsync('git', ['branch', '--show-current'], { cwd })).stdout.trim();
    return { isRepository: true, branch: branch || 'detached' };
  } catch {
    return { isRepository: false, branch: null };
  }
}

/** 解析 `git status --porcelain` 输出，提供设计书要求的新增/修改/删除/冲突等只读状态分类。 */
export function parseGitPorcelainStatus(porcelain: string): Pick<GitStatusSummary, 'clean' | 'changedFiles' | 'conflictFiles' | 'fileStatuses'> {
  const fileStatuses = parseGitPorcelainEntries(porcelain);
  const changedFiles = fileStatuses.map((item) => item.path);
  const conflictFiles = fileStatuses.filter((item) => item.category === 'conflict').map((item) => item.path);
  return {
    clean: changedFiles.length === 0,
    changedFiles,
    conflictFiles,
    fileStatuses,
  };
}

function parseGitPorcelainEntries(porcelain: string): GitFileStatus[] {
  if (!porcelain.includes('\0')) {
    return porcelain
      .split(/\r?\n/u)
      .filter((line) => line.length >= 3)
      .map(parseGitPorcelainLine);
  }
  const records = porcelain.split('\0');
  const statuses: GitFileStatus[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? '';
    if (record.length < 3) continue;
    const indexStatus = record[0] ?? ' ';
    const workingTreeStatus = record[1] ?? ' ';
    const path = record.slice(3);
    const renamed = indexStatus === 'R' || indexStatus === 'C' || workingTreeStatus === 'R' || workingTreeStatus === 'C';
    const originalPath = renamed ? records[++index] : undefined;
    statuses.push({
      path,
      ...(originalPath ? { originalPath } : {}),
      indexStatus,
      workingTreeStatus,
      category: classifyGitFileStatus(indexStatus, workingTreeStatus),
    });
  }
  return statuses;
}

function parseGitPorcelainLine(line: string): GitFileStatus {
  const indexStatus = line[0] ?? ' ';
  const workingTreeStatus = line[1] ?? ' ';
  const rawPath = line.slice(3);
  const [originalPath, renamedPath] = rawPath.split(' -> ');
  const path = renamedPath ?? originalPath;
  return {
    path,
    ...(renamedPath ? { originalPath } : {}),
    indexStatus,
    workingTreeStatus,
    category: classifyGitFileStatus(indexStatus, workingTreeStatus),
  };
}

function classifyGitFileStatus(indexStatus: string, workingTreeStatus: string): GitFileStatusCategory {
  const code = `${indexStatus}${workingTreeStatus}`;
  if (indexStatus === '?' && workingTreeStatus === '?') return 'untracked';
  if (['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(code) || indexStatus === 'U' || workingTreeStatus === 'U') return 'conflict';
  if (indexStatus === 'R' || workingTreeStatus === 'R') return 'renamed';
  if (indexStatus === 'A' || workingTreeStatus === 'A') return 'added';
  if (indexStatus === 'D' || workingTreeStatus === 'D') return 'deleted';
  if (indexStatus === 'M' || workingTreeStatus === 'M') return 'modified';
  return 'other';
}

async function readGitStdout(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  try {
    return (await execFileAsync('git', args, { cwd, env, timeout: 30_000, maxBuffer: 20 * 1024 * 1024 })).stdout.trim();
  } catch {
    return '';
  }
}

function parseRecentCommits(stdout: string): GitRecentCommit[] {
  return splitLines(stdout)
    .map((line) => {
      const [hash = '', shortHash = '', subject = '', author = '', authoredAt = '', parents = '', authorEmail, committedAt, decoration] = line.split('\x1f');
      return { hash, shortHash, subject, author, authoredAt, parentHashes: parents.trim() ? parents.trim().split(/\s+/u) : [], authorEmail, committedAt, refs: decoration?.split(', ').filter(Boolean) };
    })
    .filter((commit) => commit.hash.length > 0);
}

function emptyGitStatus(): GitStatusSummary {
  return {
    isRepository: false,
    branch: '',
    clean: true,
    changedFiles: [],
    conflictFiles: [],
    fileStatuses: [],
    remoteBranches: [],
    recentCommits: [],
  };
}

/** 只读获取当前工作区 diff；不执行 add、commit、checkout、stash 等写操作。 */
export async function getGitDiff(cwd: string, path?: string): Promise<GitDiffSummary> {
  /** 交付预览只读取当前文件；其他调用继续读取完整仓库。 */
  const paths = path === undefined ? ['.'] : [`:(literal)${requireSafeWorkspacePath(path)}`];
  try {
    /** 单文件名称直接取补丁；状态与基准互不依赖，避免逐条等待 Git 子进程。 */
    const [names, stagedNames, porcelain, headSha] = await Promise.all([
      path === undefined ? execFileAsync('git', ['-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--', ...paths], { cwd }).then((result) => result.stdout) : Promise.resolve(''),
      path === undefined ? execFileAsync('git', ['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only', '-z', '--', ...paths], { cwd }).then((result) => result.stdout) : Promise.resolve(''),
      // 禁止只读状态查询写回索引，避免触发重复目录刷新。
      execFileAsync('git', ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all', '--', ...paths], { cwd }).then((result) => result.stdout),
      path === undefined ? Promise.resolve('') : readGitStdout(cwd, ['rev-parse', '--verify', 'HEAD']),
    ]);
    /** 同一份状态同时确定未跟踪文件和重命名来源。 */
    const status = parseGitPorcelainStatus(porcelain);
    const untrackedPaths = status.fileStatuses.filter((file) => file.indexStatus === '?').map((file) => file.path);
    /** 单文件预览与正文使用相同的 HEAD → 工作区范围；空仓库使用只计算、不写入的空树。 */
    const baseline = path === undefined ? null : headSha || (await runGit(cwd, ['hash-object', '-t', 'tree', '--stdin'], '')).stdout.trim();
    /** 重命名的两端共同参与路径限定，避免新路径被误报为新增。 */
    const originalPath = path === undefined ? undefined : status.fileStatuses.find((file) => file.path === path)?.originalPath;
    if (originalPath) paths.push(`:(literal)${originalPath}`);
    /** 补丁、暂存补丁和未跟踪文件互不依赖，共同完成后只解析一次。 */
    const [diffText, stagedDiffText, untrackedDiffs] = await Promise.all([
      execFileAsync('git', ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', ...(baseline ? [baseline] : []), '--', ...paths], {
        cwd,
        maxBuffer: 10 * 1024 * 1024,
      }).then((result) => result.stdout),
      path !== undefined
        ? Promise.resolve('')
        : execFileAsync('git', ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--cached', '--', ...paths], {
            cwd,
            maxBuffer: 10 * 1024 * 1024,
          }).then((result) => result.stdout),
      mapWithConcurrency(untrackedPaths.slice(0, 200), 4, (path) => readGitDiffAllowChanges(cwd, ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-index', '--', '/dev/null', path])),
    ]);
    const combinedDiffText = [diffText, stagedDiffText, ...untrackedDiffs].filter(Boolean).join('\n');
    /** HEAD 到工作区的单文件补丁同时包含暂存和未暂存变化。 */
    const fileDiffs = parseGitUnifiedDiff(combinedDiffText);
    return {
      isRepository: true,
      files: path === undefined ? Array.from(new Set([...splitNullRecords(names), ...splitNullRecords(stagedNames), ...untrackedPaths])) : Array.from(new Set([...fileDiffs.map((file) => file.newPath || file.oldPath), ...untrackedPaths])),
      diffText: combinedDiffText,
      fileDiffs,
    };
  } catch (error) {
    if (path !== undefined) throw error;
    return { isRepository: false, files: [], diffText: '', fileDiffs: [] };
  }
}

/** 将 unified diff 解析成文件、hunk 和行级记录；该函数只解析文本，不执行任何 Git 写操作。 */
export function parseGitUnifiedDiff(diffText: string): GitFileDiff[] {
  const files: GitFileDiff[] = [];
  let currentFile: GitFileDiff | undefined;
  let currentHunk: GitDiffHunk | undefined;
  let oldLine = 0;
  let newLine = 0;

  for (const line of diffText.split('\n')) {
    if (line.startsWith('diff --git ')) {
      currentFile = createFileDiffFromHeader(line);
      files.push(currentFile);
      currentHunk = undefined;
      continue;
    }
    if (!currentFile) continue;

    // 只从补丁头的真实模式识别子模块，不从源码中的相似文字猜测类型。
    if (!currentHunk && /^(?:index .+ |(?:new file|deleted file|old|new) mode )160000$/u.test(line)) currentFile.isSubmodule = true;

    if (line.startsWith('rename from ')) {
      currentFile.oldPath = stripDiffPathPrefix(line.slice('rename from '.length));
      currentFile.changeType = 'renamed';
      continue;
    }
    if (line.startsWith('rename to ')) {
      currentFile.newPath = stripDiffPathPrefix(line.slice('rename to '.length));
      currentFile.changeType = 'renamed';
      continue;
    }
    if (line.startsWith('new file mode ')) {
      currentFile.changeType = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode ')) {
      currentFile.changeType = 'deleted';
      continue;
    }
    if (line.startsWith('copy from ') || line.startsWith('copy to ')) {
      currentFile.changeType = 'copied';
      continue;
    }
    // 文件头只出现在首个区块前；区块内的 Markdown 分隔线也是普通删除正文。
    if (!currentHunk && line.startsWith('--- ')) {
      const path = parseDiffMarkerPath(line.slice(4));
      if (path && path !== '/dev/null') currentFile.oldPath = path;
      continue;
    }
    if (!currentHunk && line.startsWith('+++ ')) {
      const path = parseDiffMarkerPath(line.slice(4));
      if (path && path !== '/dev/null') currentFile.newPath = path;
      if (path === '/dev/null') currentFile.changeType = 'deleted';
      continue;
    }
    if (line.startsWith('@@ ')) {
      currentHunk = parseGitDiffHunkHeader(line);
      currentFile.hunks.push(currentHunk);
      oldLine = currentHunk.oldStart;
      newLine = currentHunk.newStart;
      continue;
    }
    if (!currentHunk) continue;

    if (line.startsWith('+')) {
      currentHunk.lines.push({
        type: 'addition',
        content: line.slice(1),
        oldLineNumber: null,
        newLineNumber: newLine,
      });
      currentFile.addedLines += 1;
      newLine += 1;
      continue;
    }
    if (line.startsWith('-')) {
      currentHunk.lines.push({
        type: 'deletion',
        content: line.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: null,
      });
      currentFile.deletedLines += 1;
      oldLine += 1;
      continue;
    }
    if (line.startsWith(' ')) {
      currentHunk.lines.push({
        type: 'context',
        content: line.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      });
      oldLine += 1;
      newLine += 1;
      continue;
    }
    if (line.startsWith('\\')) {
      currentHunk.lines.push({
        type: 'metadata',
        content: line,
        oldLineNumber: null,
        newLineNumber: null,
      });
    }
  }

  return files;
}

function createFileDiffFromHeader(header: string): GitFileDiff {
  const match = /^diff --git a\/(.+) b\/(.+)$/u.exec(header);
  return {
    oldPath: match?.[1] ?? '',
    newPath: match?.[2] ?? '',
    changeType: 'modified',
    addedLines: 0,
    deletedLines: 0,
    hunks: [],
  };
}

function parseGitDiffHunkHeader(header: string): GitDiffHunk {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(header);
  return {
    header,
    oldStart: Number(match?.[1] ?? 0),
    oldLines: Number(match?.[2] ?? 1),
    newStart: Number(match?.[3] ?? 0),
    newLines: Number(match?.[4] ?? 1),
    lines: [],
  };
}

function parseDiffMarkerPath(value: string): string {
  return value === '/dev/null' ? value : stripDiffPathPrefix(value);
}

function stripDiffPathPrefix(value: string): string {
  return value.replace(/^[ab]\//u, '');
}

/** 基于只读 diff 构造 patch 导出负载；不执行任何 Git 写操作。 */
export function buildGitPatchExport(diff: GitDiffSummary, createdAt = new Date().toISOString()): GitPatchExport {
  const timestamp = createdAt.replace(/[^0-9A-Za-z]/g, '-');
  return {
    fileName: `zeus-diff-${timestamp}.patch`,
    mimeType: 'text/x-patch',
    patchText: diff.diffText,
    files: diff.files,
    createdAt,
  };
}

function splitLines(value: string): string[] {
  return value ? value.split('\n').filter(Boolean) : [];
}

/** 拆分 Git 原始路径记录，仅丢弃结尾的空记录，不裁剪文件名。 */
function splitNullRecords(value: string): string[] {
  return value.split('\0').filter(Boolean);
}

/** 只读取指定文件的状态与相对 HEAD 的差异；未跟踪文件不伪装成已暂存新增。 */
export async function getFileReview(absolutePath: string): Promise<FileReview> {
  /** Git 返回真实仓库路径，先统一 macOS 临时目录等符号链接别名。 */
  absolutePath = await realpath(absolutePath);
  /** 从文件目录识别所属仓库，支持嵌套仓库与独立工作树。 */
  const cwd = dirname(absolutePath);
  /** 非仓库文件保留普通预览，不伪装成干净仓库。 */
  const root = await readGitStdout(cwd, ['rev-parse', '--show-toplevel']);
  if (!root) return {};
  /** 只允许字面量相对路径，不将文件名解释成 Git 路径表达式。 */
  const path = requireSafeWorkspacePath(relative(root, absolutePath));
  if (path.split('/').includes('.git')) throw new Error('不能审阅 Git 管理目录。');
  /** 使用零分隔记录保留含空格、中文的路径；禁止状态读取刷新索引。 */
  const porcelain = await execFileAsync('git', ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all', '--ignored', '--', `:(literal)${path}`], { cwd: root, timeout: 30_000, maxBuffer: 20 * 1024 * 1024 });
  /** 忽略目录可能由 Git 汇总返回，单文件路径限定确保结果只属于本次审阅。 */
  const entry = parseGitPorcelainEntries(porcelain.stdout)[0];
  /** 干净文件没有状态行，忽略文件的状态码为双感叹号。 */
  const status: FileReview['status'] = entry?.indexStatus === '!' ? 'ignored' : (entry?.category ?? 'unchanged');
  if (status === 'ignored') return { status };
  /** HEAD 中存在该文件时合并展示暂存与未暂存结果。 */
  const tracked = await readGitStdout(root, ['ls-tree', '-z', 'HEAD', '--', `:(literal)${path}`]);
  /** 禁用外部差异程序与文本转换，避免读取文件时执行仓库配置的命令。 */
  const args = tracked ? ['diff', '--no-ext-diff', '--no-textconv', 'HEAD', '--', `:(literal)${path}`] : ['diff', '--no-ext-diff', '--no-textconv', '--no-index', '--', '/dev/null', absolutePath];
  /** no-index 的退出码 1 表示存在差异，其他失败必须报告。 */
  let output: string;
  try {
    output = (await execFileAsync('git', args, { cwd: root, maxBuffer: 20 * 1024 * 1024 })).stdout;
  } catch (error) {
    if (!tracked && (error as { code?: unknown }).code === 1 && typeof (error as { stdout?: unknown }).stdout === 'string') output = (error as { stdout: string }).stdout;
    else throw error;
  }
  /** 复用 Git 解析器，新增文件的显示路径仍保持仓库相对路径。 */
  const diff = parseGitUnifiedDiff(output)[0];
  return { status, diff: diff ? { ...diff, oldPath: tracked ? diff.oldPath : '/dev/null', newPath: path } : null };
}

/** 按差异语义解析可预览的两端；仅返回文件授权和固定对象，不读取二进制到补丁中。 */
export async function getGitFilePreviewSources(
  cwd: string,
  input: {
    /** 项目更新比较只读，任务交付仍能编辑由调用方授权的工作树。 */
    kind?: 'project-git';
    /** 仓库相对路径。 */
    path: string;
    /** 工作区、索引或提交比较范围。 */
    stage?: 'combined' | 'staged' | 'unstaged';
    /** 历史提交或贮藏。 */
    commitHash?: string;
    /** 仓库历史浏览只查看固定提交的一侧。 */
    snapshotRef?: string;
    /** 指定比较基线。 */
    comparisonRef?: string;
    /** 比较右侧是否使用工作区。 */
    comparisonMode?: 'current' | 'working-tree';
    /** 已确认的任务分支两端。 */
    revisions?: [string, string];
  },
): Promise<FilePreviewSource[]> {
  /** 路径沿用工作区校验，Git 管理目录不作为用户文件开放。 */
  const path = requireSafeWorkspacePath(input.path);
  if (path.split('/').includes('.git')) throw new Error('不能预览 Git 管理目录。');
  /** 将引用固定为提交，空仓库允许没有 HEAD。 */
  const head = await readGitStdout(cwd, ['rev-parse', '--verify', 'HEAD']);
  /** 两端分别为提交、索引或工作区；null 表示不存在。 */
  let before: string | null = head || null;
  let after = 'worktree';
  /** 贮藏第三父提交保存未跟踪文件，独立于普通提交树。 */
  let untrackedTree: string | null = null;
  if (input.snapshotRef !== undefined) {
    before = null;
    after = await resolveCommit(cwd, input.snapshotRef);
  } else if (input.revisions) {
    before = await resolveCommit(cwd, input.revisions[0]);
    after = await resolveCommit(cwd, input.revisions[1]);
  } else if (input.commitHash) {
    after = await resolveCommit(cwd, input.commitHash);
    before = (await readGitStdout(cwd, ['rev-parse', '--verify', `${after}^1`])) || null;
    if (/^stash@\{\d+\}$/u.test(input.commitHash)) untrackedTree = (await readGitStdout(cwd, ['rev-parse', '--verify', `${after}^3`])) || null;
  } else if (input.comparisonRef) {
    before = await resolveCommit(cwd, input.comparisonRef);
    after = input.comparisonMode === 'working-tree' ? 'worktree' : head;
  } else if (input.stage === 'staged') after = 'index';
  else if (input.stage === 'unstaged') before = 'index';
  /** 空基线没有重命名；其他范围只为实际增删候选读取重命名配对。 */
  const comparison = after === 'index' ? ['--cached', ...(before ? [before] : [])] : after === 'worktree' ? (before && before !== 'index' ? [before] : []) : [before!, after];
  const rename = before ? await readGitPreviewRename(cwd, comparison, path, after !== 'index' && after !== 'worktree') : undefined;
  /** 默认同名读取；新增和删除由对象或文件的存在性判定。 */
  const oldPath = rename?.originalPath ?? path;
  const newPath = rename?.path ?? path;
  /** 未暂存比较可能建立在已暂存的重命名上，归属仍追溯 HEAD 的原路径。 */
  const stagedRename = before === 'index' && head ? await readGitPreviewRename(cwd, ['--cached', head], oldPath) : undefined;
  const blamePath = stagedRename?.path === oldPath ? (stagedRename.originalPath ?? oldPath) : oldPath;
  /** 使用 Git 模式区分普通文件与子模块，符号链接和冲突索引不作为正文解码。 */
  async function side(revision: string | null, name: string, prefix: string, fallback?: string | null): Promise<FilePreviewSource> {
    const label = input.snapshotRef !== undefined ? (revision?.slice(0, 12) ?? 'Revision') : `${prefix} · ${revision === 'worktree' ? '工作区' : revision === 'index' ? '暂存区' : (revision?.slice(0, 12) ?? '不存在')}`;
    /** 所有历史侧编辑都指向当前工作区的新路径，不打开历史副本。 */
    const edit = input.snapshotRef !== undefined || (input.kind === 'project-git' && input.revisions) ? undefined : { root: cwd, path: resolve(cwd, requireSafeWorkspacePath(newPath)) };
    if (!revision) return { name, label, edit, missing: true, reason: '此版本中不存在该文件。' };
    const output = revision === 'index' || revision === 'worktree' ? (await runGit(cwd, ['ls-files', '--stage', '-z', '--', `:(literal)${name}`])).stdout : (await runGit(cwd, ['ls-tree', '-z', revision, '--', `:(literal)${name}`])).stdout;
    const entry = output.split('\0').find((item) => item.slice(item.indexOf('\t') + 1) === name);
    /** 提交树和索引都只接受确定的子模块版本，冲突索引仍保留原错误。 */
    const gitlink = entry?.match(/^160000 (?:commit )?([a-f0-9]{40,64})(?: 0)?\t/u);
    if (gitlink) {
      /** 历史版本来自父仓库记录，工作区版本另从已初始化子模块读取。 */
      const submodule: NonNullable<FilePreviewSource['submodule']> = { commit: gitlink[1]! };
      /** 目录路径只用于核实子仓库身份和展示，不授予普通文件操作。 */
      const directory = resolve(cwd, requireSafeWorkspacePath(name));
      if (revision === 'worktree') {
        /** 先核对真实路径边界，再读取目录内的仓库标记；缺失目录保留未初始化状态。 */
        const actualDirectory = await realpath(directory).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
          return null;
        });
        if (actualDirectory && !isPathInside(await realpath(cwd), actualDirectory)) throw new Error('子模块超出授权目录。');
        /** 未初始化的子模块不向上回退到父仓库的 HEAD。 */
        const marker =
          actualDirectory &&
          (await lstat(join(actualDirectory, '.git')).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
            return null;
          }));
        submodule.initialized = Boolean(marker);
        if (marker && actualDirectory) {
          if (canonicalFilesystemPath(await requireGitStdout(actualDirectory, ['rev-parse', '--show-toplevel'])) !== canonicalFilesystemPath(actualDirectory)) throw new Error('子模块目录与仓库身份不一致。');
          submodule.commit = await resolveCommit(actualDirectory, 'HEAD');
          submodule.dirty = Boolean(await requireGitStdout(actualDirectory, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']));
        }
      }
      return { name, label, root: cwd, path: directory, submodule };
    }
    if (entry?.startsWith('160000 ')) return { name, label, reason: '子模块存在未解决的版本冲突，请先处理冲突。' };
    if (revision === 'worktree') {
      /** 已从索引删除的子模块即使还留有目录，也不作为当前父仓库的文件读取。 */
      if (!entry && head && /^160000 /u.test(await requireGitStdout(cwd, ['ls-tree', head, '--', `:(literal)${name}`]))) return { name, label, missing: true, reason: '此版本中不存在该子模块。' };
      return { name, label, edit, root: cwd, path: resolve(cwd, requireSafeWorkspacePath(name)), git: { root: cwd, path: blamePath, baseRef: head } };
    }
    const match = entry?.match(/^(100[0-7]{3}) (?:blob )?([a-f0-9]{40,64})(?: 0)?\t/u);
    if (!match && !entry && fallback) return side(fallback, name, prefix);
    return match
      ? { name, label, edit, root: cwd, blob: match[2], git: { root: cwd, path: revision === 'index' ? blamePath : name, ...(revision === 'index' ? { baseRef: head } : { ref: revision }) } }
      : { name, label, edit, missing: !entry, reason: entry ? '符号链接或未解决的冲突索引不能作为普通文件预览。' : '此版本中不存在该文件。' };
  }
  if (input.snapshotRef !== undefined) return [await side(after, path, 'Revision')];
  return Promise.all([side(before, oldPath, '变更前'), side(after, newPath, '变更后', untrackedTree)]);
}

/** 按已授权预览版本计算逐行归属；工作区与索引使用固定内容，历史使用固定提交。 */
export async function getFilePreviewBlame(source: NonNullable<FilePreviewSource['git']>, contentPath: string): Promise<GitFileBlame> {
  /** 路径只作为 Git 的路径参数，不参与 shell 或版本表达式拼接。 */
  const requested = requireSafeWorkspacePath(source.path);
  if (requested.split('/').includes('.git')) throw new Error('不能读取 Git 管理目录的归属。');
  /** Git 返回真实根目录，先统一 macOS 临时目录或工作区别名，避免合法路径被误判为越界。 */
  const sourceRoot = await realpath(source.root);
  /** 当前文件可能属于项目下的独立子仓库；历史路径所在目录可以已经删除。 */
  const context = await getGitRepositoryContext(source.ref || source.baseRef !== undefined ? sourceRoot : dirname(resolve(sourceRoot, requested)));
  if (!context.isRepository) throw new Error('此文件不属于 Git 仓库。');
  /** Git 命令始终使用实际仓库根及其相对路径。 */
  const root = context.topLevel;
  const path = relative(root, resolve(sourceRoot, requested)).split(sep).join('/');
  requireSafeWorkspacePath(path);
  /** 固定历史提交；当前内容使用 HEAD 作为归属基线。 */
  const ref = source.ref ? await resolveCommit(root, source.ref) : await readGitStdout(root, ['rev-parse', '--verify', 'HEAD']);
  if (source.baseRef !== undefined && source.baseRef !== ref) throw new Error('Git 基线已变化，请刷新后查看提交人。');
  /** 未跟踪文件与空仓库没有历史作者，所有真实行明确标为未提交。 */
  const tracked = ref ? await readGitStdout(root, ['ls-tree', '-z', ref, '--', `:(literal)${path}`]) : '';
  if (!source.ref && !tracked) {
    /** 未提交记录保持与 Git porcelain 相同的全零身份。 */
    const content = (await readFile(contentPath, 'utf8')).split(/\r\n?|\n/u);
    if (content.at(-1) === '') content.pop();
    return { path, lines: content.map((_line, index) => ({ line: index + 1, author: '', authorTime: 0, commitHash: '0'.repeat(40), shortHash: '0000000', subject: '' })) };
  }
  /** 禁用文本转换，统一作者编码并保留根提交；两端均读取当前授权版本。 */
  const { stdout } = await execFileAsync(
    'git',
    ['-c', 'core.quotePath=false', '-c', 'blame.blankBoundary=false', '--no-pager', 'blame', '--encoding=UTF-8', '--root', '--no-textconv', '--line-porcelain', ...(source.ref ? [ref] : ['--contents', contentPath]), '--', path],
    {
      cwd: root,
      timeout: 30_000,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (!source.ref && ref !== (await readGitStdout(root, ['rev-parse', '--verify', 'HEAD']))) throw new Error('归属读取期间 Git 基线已变化，请刷新。');
  return { path, lines: parseGitBlamePorcelain(stdout) };
}

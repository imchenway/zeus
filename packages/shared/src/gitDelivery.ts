import type { CodexServiceTierId } from './codexServiceTier.js';
import type { UserFacingErrorCause } from './userFacingError.js';

/** 任务目录中无法使用的仓库；中途加入且尚未登记的仓库只有环境和相对路径。 */
export interface UnavailableTaskRepository {
  /** 同一相对路径可以出现在多个任务环境中。 */
  environmentId: string;
  /** 相对于任务工作目录的 Git 仓库位置。 */
  relativePath: string;
  /** 已登记工作树保留原身份，以便定位同目录的其他仓库。 */
  workspaceId?: string;
  /** 未能登记新仓库的原因；缺省表示工作树的 Git 目录不可用。 */
  reason?: 'branch_unavailable' | 'detached_head' | 'worktree_unregistered' | 'source_mismatch';
}

/** 交付入口固定到真实任务或会话，不接受客户端提供的绝对目录。 */
export type GitDeliveryScope = { kind: 'task'; taskId: string } | { kind: 'conversation'; conversationId: string };

/** 项目级组合偏好；每次运行保存独立快照。 */
export interface GitDeliverySettings {
  /** 是否提交本次交付范围内勾选的文件。 */
  commit: boolean;
  /** 提交前按所选文件自动生成说明，默认关闭。 */
  generateCommitMessage: boolean;
  /** 是否执行本入口的合入。 */
  merge: boolean;
  /** 是否推送对应分支。 */
  push: boolean;
  /** 推送成功后按此顺序执行的已配置命令；旧偏好缺项表示不运行命令。 */
  postPushCommandIds?: string[];
  /** 合入冲突是否自动启动 AI。 */
  resolveConflicts: boolean;
  /** AI 使用用户明确选择的现有权限。 */
  permissionMode: 'auto' | 'full-access';
  /** 可选的冲突处理 Skill 身份。 */
  skillId: string | null;
  /** 全部成功后变更的管理状态；普通会话必须为空。 */
  finalTaskStatus: string | null;
  /** 无任务会话在全部交付步骤成功后归档；缺项表示不归档。 */
  archiveConversation?: boolean;
}

/** 初次交付默认处理全部仓库的合入冲突，避免停在首个冲突仓库；已保存的用户设置仍优先。 */
export const defaultGitDeliverySettings: GitDeliverySettings = {
  commit: true,
  generateCommitMessage: false,
  merge: true,
  push: true,
  postPushCommandIds: [],
  resolveConflicts: true,
  permissionMode: 'auto',
  skillId: null,
  finalTaskStatus: null,
  archiveConversation: false,
};

/** 一次运行固定的仓库及相对路径。 */
export interface GitDeliverySelection {
  /** 任务工作区身份或项目、会话仓库身份。 */
  repositoryId: string;
  /** 精确勾选的仓库相对路径。 */
  paths: string[];
  /** 用户审阅时的当前分支。 */
  expectedBranch: string;
  /** 用户审阅时的提交身份；首次提交可以为空。 */
  expectedHeadSha: string;
  /** 本地合入目标；空值用于非合入操作，或已核实没有成果需要合入的任务仓库。 */
  mergeBranch: string;
}

/** 未确认来源的仓库只有在分支、工作区和创建起点都无变化时才可跳过合入。 */
export function canSkipTaskMergeWithoutSource(
  workspace: { sourceBranch: string; sourceHeadSha: string; branchName: string; state: string; worktreePath: string | null },
  review: { clean: boolean; branch: string; headSha: string; mergeHeadSha?: string | null } | null | undefined,
  reclaimedHead?: string,
): boolean {
  if (workspace.sourceBranch) return false;
  if (review) return review.clean && !review.mergeHeadSha && review.branch === workspace.branchName && review.headSha === workspace.sourceHeadSha;
  /** 干净回收后仍可用保留的分支引用证明它停在创建起点。 */
  return workspace.state === 'reclaimed' && !workspace.worktreePath && reclaimedHead !== undefined && reclaimedHead === workspace.sourceHeadSha;
}

/** 接纳请求冻结本次全部输入，不随页面刷新改变。 */
export interface GitDeliveryInput {
  /** 真实入口归属。 */
  scope: GitDeliveryScope;
  /** 本次操作选择。 */
  settings: GitDeliverySettings;
  /** 所选命令的审阅版本，只在启用推送时冻结；不复制脚本或参数。 */
  postPushCommands?: Array<{ commandId: string; expectedRevision: number }>;
  /** 现有提交说明。 */
  message: string;
  /** AI 提交使用点击运行时的模型设置；未启用时不读取模型。 */
  commitMessageGeneration?: {
    /** 提交说明的默认语言。 */
    language: 'zh-CN' | 'en';
    /** 复用现有提交入口选择的完整模型身份。 */
    modelRef: string;
    /** 模型目录中已选的推理档位。 */
    effort: string;
    /** 使用模型目录中已选的加速档位，空值表示标准速度。 */
    serviceTier: CodexServiceTierId | null;
  };
  /** 本次交付在准备和完成合入时使用的方式。 */
  mode: 'merge' | 'squash';
  /** 本次冻结的已勾选仓库与文件，严格遵守左侧文件树选择。 */
  repositories: GitDeliverySelection[];
}

/** 新交付默认把任务改动合成一个提交。 */
export const defaultGitDeliveryMergeMode: GitDeliveryInput['mode'] = 'squash';

/** AI 是合入的条件处理，任务状态是全局最后一步。 */
export type GitDeliveryAction = 'commit' | 'merge' | 'push' | 'command' | 'task_status' | 'conversation_archive';
/** 未知结果与确定失败分开，不能直接重放。 */
export type GitDeliveryStepState = 'pending' | 'running' | 'waiting' | 'attention' | 'unknown' | 'succeeded';

/** 清理确认中单个受影响工作区的只读事实，不包含服务端绝对路径。 */
export interface WorktreeCleanupWorkspaceItem {
  /** 仓库显示名。 */
  repositoryName: string;
  /** 分支名；游离 HEAD 时为空串。 */
  branchName: string;
  /** 未提交修改或目录状态不可读。 */
  reason: 'dirty' | 'unreadable';
  /** 未提交与未跟踪文件数；目录不可读时省略。 */
  changedFileCount?: number;
}

/** 终态清理与会话归档共用的二次确认载荷，兼容仅含计数的历史记录。 */
export interface WorktreeCleanupConfirmation {
  dirtyWorkspaceCount: number;
  activeConversationCount: number;
  activeRuntimeSessionCount: number;
  integrationWorktreeCount?: number;
  dirtyWorkspaces?: WorktreeCleanupWorkspaceItem[];
  targetStatus?: string;
  targetStatusLabel?: string | null;
}

/** 从 409 响应或历史步骤快照提取清理确认载荷，忽略无效字段。 */
export function parseWorktreeCleanupConfirmation(value: unknown): WorktreeCleanupConfirmation | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const count = (key: string): number => (typeof record[key] === 'number' && Number.isFinite(record[key]) && record[key] >= 0 ? Math.trunc(record[key]) : 0);
  const workspaces = Array.isArray(record.dirtyWorkspaces)
    ? record.dirtyWorkspaces.flatMap((entry): WorktreeCleanupWorkspaceItem[] => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
        const item = entry as Record<string, unknown>;
        if (typeof item.repositoryName !== 'string' || typeof item.branchName !== 'string' || (item.reason !== 'dirty' && item.reason !== 'unreadable')) return [];
        return [
          {
            repositoryName: item.repositoryName,
            branchName: item.branchName,
            reason: item.reason,
            ...(typeof item.changedFileCount === 'number' && Number.isFinite(item.changedFileCount) && item.changedFileCount > 0 ? { changedFileCount: Math.trunc(item.changedFileCount) } : {}),
          },
        ];
      })
    : undefined;
  const integrationWorktreeCount = count('integrationWorktreeCount');
  return {
    dirtyWorkspaceCount: count('dirtyWorkspaceCount'),
    activeConversationCount: count('activeConversationCount'),
    activeRuntimeSessionCount: count('activeRuntimeSessionCount'),
    ...(integrationWorktreeCount > 0 ? { integrationWorktreeCount } : {}),
    ...(workspaces ? { dirtyWorkspaces: workspaces } : {}),
    ...(typeof record.targetStatus === 'string' && record.targetStatus ? { targetStatus: record.targetStatus } : {}),
    ...(typeof record.targetStatusLabel === 'string' ? { targetStatusLabel: record.targetStatusLabel } : {}),
  };
}

/** Renderer 只接收显示所需事实，不接收服务端工作目录。 */
export interface GitDeliveryStep {
  /** 持久步骤身份。 */
  id: string;
  /** 任务状态步骤为空，其余为本次选择身份。 */
  repositoryId: string | null;
  /** 命令步骤绑定定义身份，其他步骤为空或缺项。 */
  commandDefinitionId?: string | null;
  /** 已持久接纳的命令执行身份，用于打开该次执行的记录。 */
  commandRunId?: string;
  /** 可读仓库名；命令步骤使用命令标题。 */
  repositoryName: string;
  /** 固定操作类型。 */
  action: GitDeliveryAction;
  /** 与本次选择不同的任务合入记录方式，用于说明暂停或已交付结果。 */
  mergeMode?: GitDeliveryInput['mode'];
  /** 实际执行状态。 */
  state: GitDeliveryStepState;
  /** 真实错误或待处理原因。 */
  message: string | null;
  /** AI 生成提交说明失败，尚未进入本次 Git 提交。 */
  commitMessageFailed?: boolean;
  /** 此步骤是用户终止交付时保留的进度断点。 */
  stopped?: boolean;
  /** 原命令回执中的脱敏失败详情，不被后续结果核对提示覆盖。 */
  error?: UserFacingErrorCause;
  /** 终态清理需要用户再次确认，保留服务端实际受影响范围。 */
  cleanupConfirmation?: WorktreeCleanupConfirmation;
  /** 可打开的冲突会话。 */
  conversationId: string | null;
  /** 可打开的任务冲突现场。 */
  integrationId: string | null;
}

/** 可恢复的后台交付投影。 */
export interface GitDeliveryRun {
  /** 唯一运行身份。 */
  id: string;
  /** 真实项目。 */
  projectId: string;
  /** 固定入口。 */
  scope: GitDeliveryScope;
  /** 固定用户输入。 */
  input: GitDeliveryInput;
  /** 有待处理项时为 attention，有 AI 活动时仍为 running。 */
  state: 'queued' | 'running' | 'attention' | 'succeeded';
  /** 已接纳终止，正在等待当前写入及关联进程的停止结果。 */
  stopping?: boolean;
  /** 用户已终止后续步骤，原有成功回执仍可继续使用。 */
  stopped?: boolean;
  /** 创建时间。 */
  createdAt: string;
  /** 最近变化时间。 */
  updatedAt: string;
  /** 按仓库和步骤排序的实际进度。 */
  steps: GitDeliveryStep[];
}

/** 通知直接引用交付记录，不复制另一份执行状态。 */
export interface GitDeliveryNotification {
  /** 运行身份。 */
  id: string;
  /** 真实项目。 */
  projectId: string;
  /** 真实入口。 */
  scope: GitDeliveryScope;
  /** 用户可读名称。 */
  title: string;
  /** 成功或需要处理。 */
  status: 'succeeded' | 'attention';
  /** 状态变化时递增，单条已读仅确认用户看到的修订。 */
  revision: number;
  /** 状态变更时间。 */
  occurredAt: string;
}

/** 全目录交付只依赖工作区身份和来源关系，桌面与服务端共用。 */
export interface GitDeliveryWorkspace {
  /** 当前开发线的稳定身份。 */
  id: string;
  /** 原任务或冲突处理开发线。 */
  kind: 'task' | 'conflict';
  /** 冲突开发线所继承的上游工作区。 */
  baseWorkspaceId: string | null;
  /** 原工作目录的环境身份。 */
  environmentId: string | null;
  /** 无环境的旧记录使用既有任务分支范围。 */
  branchName: string;
  /** 判断已回收的冲突开发线是否仍拥有修改现场。 */
  state: string;
  /** 当前开发线的物理目录，已回收时为空。 */
  worktreePath: string | null;
}

/** 沿显式关系找到原任务开发线，失效或循环关系不能扩大交付范围。 */
export function resolveGitDeliveryRootWorkspace<Workspace extends GitDeliveryWorkspace>(workspaces: Workspace[], workspaceId: string): Workspace | undefined {
  /** 从当前任务返回的记录中核对身份。 */
  let root = workspaces.find((workspace) => workspace.id === workspaceId);
  /** 记录访问身份，拒绝循环关系。 */
  const visited = new Set<string>();
  while (root?.kind === 'conflict') {
    if (visited.has(root.id)) return undefined;
    visited.add(root.id);
    root = workspaces.find((workspace) => workspace.id === root!.baseWorkspaceId);
  }
  return root;
}

/** 卡片和交付文件树沿原任务环境恢复多仓范围，当前仓库保留所选冲突开发线。 */
export function deliveryWorkspacesForConversationBranch<Workspace extends GitDeliveryWorkspace>(workspaces: Workspace[], currentConversationWorkspaceId: string | null | undefined): Workspace[] {
  if (!currentConversationWorkspaceId) return workspaces;
  /** 冲突分支名不能代表原任务的多仓库环境。 */
  const current = workspaces.find((workspace) => workspace.id === currentConversationWorkspaceId);
  if (!current) return [];
  /** 二次冲突仍以原任务工作目录作为交付范围。 */
  const root = resolveGitDeliveryRootWorkspace(workspaces, current.id);
  if (!root) return [];
  /** 已回收的冲突现场不遮住原任务仓库后续产生的新提交。 */
  const replacement = !current.worktreePath && (current.state === 'merged' || current.state === 'reclaimed') ? root : current;
  return workspaces
    .filter((workspace) => workspace.kind !== 'conflict' && (root.environmentId ? workspace.environmentId === root.environmentId : workspace.branchName === root.branchName))
    .map((workspace) => (workspace.id === root.id ? replacement : workspace));
}

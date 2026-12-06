import { conversationExecutionWorkspace, resolveConversationGitRepository, resolveRecoveredConversationGitRepositories } from './conversationGitWorkspace.js';
import { inspectConversationWorktrees, removeConversationWorktrees } from './conversationWorktreeLifecycle.js';
import { createAiRuntimeSessionManager, isManagedAgentKind, parseModelRef, type AiRuntimeSession, type ManagedAgentKind } from '@zeus/ai-runtime';
import {
  withGitRepositoryOperation,
  buildGitPatchExport,
  buildTaskBranchName,
  buildTaskBranchPrefix,
  buildTaskEnvironmentRootPath,
  cleanupPreparedTaskWorktree,
  cleanupTaskIntegrationWorktree,
  commitTaskWorkspace,
  completeTaskIntegrationCommit,
  createTaskBranchAtDetachedWorktree,
  discardTaskWorktree,
  executeProjectGitAction,
  fetchGitRemote,
  finalizeTaskBranchIntegration,
  getGitBranchHead,
  getGitCommonDirectory,
  getGitRepositoryContext,
  getGitStatus,
  getGitWorktreeClean,
  getProjectGitRepositorySnapshot,
  getRemoteTrackingBranchHead,
  getTaskBranchComparison,
  getTaskBranchDiffRange,
  getTaskWorkspaceReview,
  type GitRepositoryContext,
  type GitWorktreeEntry,
  type ProjectGitAction,
  prepareTaskWorktree,
  pushLocalBranch,
  pushTaskWorkspace,
  readGitBranchCreation,
  readGitBranchSource,
  readGitBranchSourceHead,
  readTaskIntegrationConflict,
  readTaskIntegrationConflictPaths,
  reclaimDeliveredTaskWorktree,
  reclaimTaskWorktree,
  refreshConflictTaskWorkspace,
  removeTaskWorktreeForTerminalStatus,
  startTaskBranchIntegration,
  startTaskIntegrationAttempt,
  writeTaskIntegrationDraft,
  writeTaskIntegrationResolution,
} from '@zeus/git-core';
import { buildTaskCommitMessageSuggestion, defaultGitDeliveryMergeMode, type TaskWorkspaceConflictRecovery, type UnavailableTaskRepository, type WorktreeCleanupWorkspaceItem } from '@zeus/shared';
import {
  ConversationRepository,
  ConversationSubmissionRepository,
  ConversationTurnRepository,
  ConversationWorktreeRecoveryRepository,
  ProjectRepository,
  ProjectRepositoryRegistrationRepository,
  ProjectSharedPathRepository,
  RuntimeSessionRepository,
  SettingRepository,
  TaskEnvironmentRepository,
  TaskIntegrationAttemptRepository,
  TaskIntegrationRepository,
  TaskRepository,
  TaskWorkspaceRepository,
  isCancellableSubmission,
  type ZeusConversationWithMessagesRecord,
  type ZeusDatabase,
  type ZeusProjectRecord,
  type ZeusProjectRepositoryRecord,
  type ZeusTaskEnvironmentRecord,
  type ZeusTaskIntegrationRecord,
  type ZeusTaskRecord,
  type ZeusTaskWorkspaceRecord,
} from '@zeus/storage';
import { type FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { lstat, realpath, readlink, unlink, symlink } from 'node:fs/promises';
import { discoverTaskRepositoryRoots, missingTaskRepositories } from './taskRepositoryMembership.js';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseJsonObject } from './localServerPlatformSupport.js';
import { createCodexNativeConversationCoordinator } from './codexNativeConversationCoordinator.js';
import type { NativeConversationSkillInput } from './codexNativeConversationContracts.js';
import { readNativeSubmissionSkills } from './nativeConversationSubmissionInputs.js';
import { isNativeApiRecord, nativeApiError } from './conversationApplicationOperations.js';
import { isPathInsideRoot } from './conversationResourcePreview.js';
import type { BatchTaskWorkspaceResult, WorkspaceGitExplicitRejection, WorkspaceGitPreparedOpaque } from './index.js';
import { ProjectGitQueryApplication } from './projectGitQueryApplication.js';
import { readProjectRepositoryDiscovery } from './projectRepositoryDiscovery.js';
import { runtimeSessionIsConfirmedTerminal } from './runtimeQueryApplication.js';
import { buildGitConflictIntentContext, buildTaskConflictAiConversationTitle, buildTaskConflictAiPrompt } from './taskConflictAi.js';
import { type WorkspaceGitCommandType, workspaceGitCommandTypes } from './workspaceGitCommandApplication.js';
import { type PreparedWorkspaceGitCommand, type WorkspaceGitRouteExecution } from './workspaceGitCommandRoutes.js';
export { inspectReadOnlyValidationManifest, verifyReadOnlyValidationDescriptor, type ReadOnlyValidationApplicationIdentity } from './readOnlyValidation.js';
// 拆分期间保留结构化工厂依赖，后续按领域端口继续收窄。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type GitIntegrationOperationDependencies = Record<string, any> & {
  aiRuntimeManager: ReturnType<typeof createAiRuntimeSessionManager>;
  codexNativeCoordinator: ReturnType<typeof createCodexNativeConversationCoordinator>;
  conversationSubmissions: ConversationSubmissionRepository;
  conversationTurns: ConversationTurnRepository;
  conversations: ConversationRepository;
  /** 工作树物理回收前归档仍由会话引用的本地 HTML。 */
  archiveWorktreeHtml?(conversationIds: readonly string[], worktrees: readonly string[]): Promise<void>;
  /** 各执行器确认轮次停止后才允许清理目录。 */
  interruptConversationTurn(conversation: import('@zeus/storage').ZeusConversationWithMessagesRecord, providerTurnId: string): Promise<unknown>;
  db: ZeusDatabase;
  getProjectGitQueries(): ProjectGitQueryApplication;
  /** 始终读取当前已生效设置，让保存后的新任务立即使用新前缀。 */
  readTaskBranchPrefix(): string;
  projectRepositories: ProjectRepositoryRegistrationRepository;
  projectSharedPaths: ProjectSharedPathRepository;
  projects: ProjectRepository;
  runtimeSessions: RuntimeSessionRepository;
  /** 复用运行管理的跨重启进程清理，任务结束时无需用户另行停止。 */
  stopPersistedOrphanRuntimeSession(sessionId: string): Promise<AiRuntimeSession | null>;
  /** 创建环境前复验当前目录是否已有完整发现结果。 */
  settings: SettingRepository;
  taskEnvironments: TaskEnvironmentRepository;
  taskIntegrationAttempts: TaskIntegrationAttemptRepository;
  taskIntegrations: TaskIntegrationRepository;
  taskWorkspaces: TaskWorkspaceRepository;
  tasks: TaskRepository;
};

/** 从现存工作区刷新未完成合入的冲突清单，避免继续使用持久记录中的转义路径或已解决路径。 */
export async function readTaskIntegrationSnapshot(integration: ZeusTaskIntegrationRecord): Promise<ZeusTaskIntegrationRecord> {
  if (integration.state !== 'conflicted' || !integration.integrationPath) return integration;
  try {
    return { ...integration, conflictFiles: await readTaskIntegrationConflictPaths(integration.integrationPath) };
  } catch (error) {
    // 单个历史工作区不可读时保留冲突和原因，不能误报已解决或阻断其他仓库的交付页。
    return { ...integration, lastError: error instanceof Error ? error.message : '无法读取合入工作区的冲突清单。' };
  }
}

export function createGitIntegrationOperations(dependencies: GitIntegrationOperationDependencies) {
  const {
    aiRuntimeManager,
    appendAuditLog,
    codexNativeCoordinator,
    conversationSubmissions,
    conversationTurns,
    conversations,
    db,
    executeTaskConversationIdempotent,
    getProjectGitQueries,
    readTaskBranchPrefix,
    mirrorTaskEnvironmentContainer,
    now,
    overlayTaskEnvironmentSharedPaths,
    parseConversationPermissionMode,
    parseProjectGitAction,
    persistReadonlyGitDiffSnapshot,
    projectRepositories,
    projectSharedPaths,
    projects,
    publishGitDiffUpdatedEvent,
    publishRealtimeEvent,
    readGitDiff,
    recordTaskEvent,
    resolveConversationCapabilities,
    resolveDefaultModelServiceTierPlan,
    resolveTaskEnvironmentWritableRoots,
    runtimeSessions,
    stopPersistedOrphanRuntimeSession,
    sendNativeConversationApiError,
    startNativeTaskConversationFromPlan,
    taskConflictAiOperations,
    taskEnvironments,
    taskIntegrationAttempts,
    taskIntegrations,
    taskWorkspaces,
    tasks,
  } = dependencies;
  /** 已回收会话仅允许推送自身仍保留的本地分支，共用同一恢复记录仓库。 */
  const conversationWorktreeRecovery = new ConversationWorktreeRecoveryRepository(db);

  /** 工作台命令优先核验活跃会话工作树；已回收会话只放行保留分支的安全推送。 */
  async function resolveConversationWorkbenchActionRepository(project: ZeusProjectRecord, repositoryKey: string, action: ProjectGitAction) {
    try {
      return { ...(await resolveConversationGitRepository(project, repositoryKey, conversations, conversationSubmissions, false, conversationWorktreeRecovery)), projectId: project.id, recovered: false as const };
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== 'ZEUS_CONVERSATION_WORKTREE_UNAVAILABLE') throw error;
      if (action.type !== 'push' || !action.sourceBranch || action.pushAllTags) throw error;
      const [recovered] = await resolveRecoveredConversationGitRepositories(project, { repositoryKey }, conversations, conversationSubmissions, conversationWorktreeRecovery);
      if (!recovered?.branchRetained || action.sourceBranch !== recovered.branchName) throw error;
      return { ...recovered, projectId: project.id, recovered: true as const };
    }
  }
  function taskPushRepositoryRevision(repositories: ZeusProjectRepositoryRecord[]): string {
    return createHash('sha256')
      .update(
        repositories
          .map((repository) => `${repository.id}\0${repository.relativePath}\0${repository.localPath}`)
          .sort()
          .join('\0'),
      )
      .digest('hex');
  }

  async function mapTaskRepositoriesWithConcurrency<Input, Output>(items: Input[], operation: (item: Input, index: number) => Promise<Output>, concurrency = 4): Promise<Output[]> {
    const results = new Array<Output>(items.length);
    let nextIndex = 0;
    let firstError: unknown;
    const worker = async (): Promise<void> => {
      while (true) {
        if (firstError) return;
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) return;
        try {
          results[index] = await operation(items[index]!, index);
        } catch (error) {
          firstError ??= error;
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, () => worker()));
    if (firstError) throw firstError;
    return results;
  }

  function countDirectProjectActiveWritableConversations(projectId: string): number {
    let offset = 0;
    let count = 0;
    while (true) {
      const page = conversations.listByProject(projectId, { limit: 100, offset });
      count += page.items.filter((conversation) => {
        if (conversation.workspaceId || conversation.environmentId || conversation.permissionMode === 'read-only') return false;
        return taskConversationHasActiveWork(conversation);
      }).length;
      offset += page.items.length;
      if (page.items.length === 0 || offset >= page.total) return count;
    }
  }

  async function resolveTaskPushRepositoryCapability(
    project: ZeusProjectRecord,
    task: ZeusTaskRecord,
    registeredRepository: ZeusProjectRepositoryRecord,
    refreshRemote: boolean,
    observed?: { context: GitRepositoryContext; clean: boolean },
  ) {
    let repository = observed?.context ?? (await getGitRepositoryContext(registeredRepository.localPath));
    let clean = observed?.clean ?? (await getGitWorktreeClean(registeredRepository.localPath, projectRepositoryIgnoredPaths(project.id, registeredRepository.id, registeredRepository.localPath)));
    if (!repository.isRepository) throw nativeApiError('ZEUS_PROJECT_REPOSITORY_UNAVAILABLE', `Project repository is unavailable: ${registeredRepository.relativePath}`);
    const defaultRemoteName = repository.remotes.includes('origin') ? 'origin' : (repository.remotes[0] ?? '');
    let remoteRefreshError: string | null = null;
    let remoteRefreshStatus: 'not_requested' | 'succeeded' | 'failed' = 'not_requested';
    if (refreshRemote && repository.remotes.length > 0) {
      // 同一仓库的多个 fetch 串行执行，避免并发写 FETCH_HEAD 或远端跟踪引用互相抢锁。
      const refreshResults: Array<string | null> = [];
      for (const remoteName of repository.remotes) {
        try {
          await fetchGitRemote(registeredRepository.localPath, remoteName);
          refreshResults.push(null);
        } catch (error) {
          refreshResults.push(taskGitErrorCode(error));
        }
      }
      repository = await getGitRepositoryContext(registeredRepository.localPath);
      clean = await getGitWorktreeClean(registeredRepository.localPath, projectRepositoryIgnoredPaths(project.id, registeredRepository.id, registeredRepository.localPath));
      remoteRefreshError = refreshResults.find((result): result is string => Boolean(result)) ?? null;
      remoteRefreshStatus = remoteRefreshError ? 'failed' : 'succeeded';
    }
    /** unborn 当前分支尚未写入 refs/heads，但仍是本地来源分支。 */
    const localSourceBranches = !repository.detached && !repository.headSha && repository.branch && !repository.localBranches.includes(repository.branch) ? [repository.branch, ...repository.localBranches] : repository.localBranches;
    const sourceRefs = [
      ...localSourceBranches.map((branch) => ({
        ref: `refs/heads/${branch}`,
        label: branch,
        kind: 'local' as const,
        group: 'local',
        current: branch === repository.branch,
      })),
      ...repository.remoteBranches.map((ref) => {
        const separator = ref.indexOf('/');
        const remoteName = separator > 0 ? ref.slice(0, separator) : defaultRemoteName;
        const branch = separator > 0 ? ref.slice(separator + 1) : ref;
        return {
          ref: `refs/remotes/${ref}`,
          label: branch,
          kind: 'remote' as const,
          group: remoteName || 'remote',
          current: false,
        };
      }),
    ];
    return {
      ...registeredRepository,
      branch: repository.branch,
      headSha: repository.headSha,
      clean,
      defaultRemoteName,
      remoteRefreshStatus,
      remoteRefreshError,
      sourceRefs,
      // 单仓远端刷新同样避让本地分支、已检出工作树与既有工作区占用。
      suggestedBranchName: buildTaskBranchName(
        task.taskCode,
        task.title,
        taskEnvironments.listByTask(task.id).length + 1,
        readTaskBranchPrefix(),
        (candidate) => repository.localBranches.includes(candidate) || repository.worktrees.some((worktree) => worktree.branch === candidate) || Boolean(taskWorkspaces.getByRepositoryBranch(registeredRepository.id, candidate)),
      ),
    };
  }

  /**
   * 任务推送提交的轻量能力复验，不读取 Git 仓库或刷新远端。
   * 弹窗读取能力时已经需要完整 Git 快照；真正创建工作区时还会再次刷新远端并冻结来源提交。
   * 提交阶段只复验模型和运行能力，避免在工作区准备前再做一次完整仓库扫描。
   */
  async function resolveTaskPushExecutionCapabilities(project: ZeusProjectRecord, selectedModelRef: string) {
    return resolveConversationCapabilities(project, selectedModelRef);
  }

  async function resolveTaskPushEnvironment(
    project: ZeusProjectRecord,
    task: ZeusTaskRecord,
    selection: unknown,
    stableOperationId: string,
  ): Promise<{ environment: ZeusTaskEnvironmentRecord; workspaces: ZeusTaskWorkspaceRecord[]; cwd: string; writableRoots: string[] }> {
    if (!isNativeApiRecord(selection) || (selection.mode !== 'create' && selection.mode !== 'existing' && selection.mode !== 'local')) {
      throw nativeApiError('ZEUS_TASK_ENVIRONMENT_CHOICE_REQUIRED', 'Choose a new task environment or an existing task environment.');
    }

    if (selection.mode === 'existing') {
      const requestedEnvironmentId = typeof selection.environmentId === 'string' ? selection.environmentId.trim() : '';
      const legacyWorkspaceId = typeof selection.workspaceId === 'string' ? selection.workspaceId.trim() : '';
      const legacyWorkspace = legacyWorkspaceId ? taskWorkspaces.getById(legacyWorkspaceId) : undefined;
      const environment = taskEnvironments.getById(requestedEnvironmentId || legacyWorkspace?.environmentId || '');
      if (!environment || environment.projectId !== project.id || environment.taskId !== task.id) {
        throw nativeApiError('ZEUS_TASK_ENVIRONMENT_INVALID', 'Selected task environment does not belong to this task.');
      }
      if (environment.state === 'reclaimed') throw nativeApiError('ZEUS_TASK_ENVIRONMENT_CLOSED', 'Reclaimed task environments cannot be selected again.');
      assertTaskEnvironmentWritable(environment);
      const members = taskWorkspaces.listByEnvironment(environment.id);
      // 旧环境按已有成员继续工作；新增仓库由用户在环境配置中按需补入。
      if (members.length === 0) throw nativeApiError('ZEUS_TASK_ENVIRONMENT_INVALID', '任务环境没有可继续的仓库工作区。');
      const restored: Array<{ workspace: ZeusTaskWorkspaceRecord; prepared: Awaited<ReturnType<typeof prepareTaskWorktree>> }> = [];
      try {
        for (const workspace of members) {
          if (workspace.state === 'merged' || workspace.state === 'discarded') throw nativeApiError('ZEUS_TASK_WORKSPACE_CLOSED', `Task repository workspace is closed: ${workspace.repositoryRelativePath}`);
          const repositoryPath = workspace.repositoryPath || project.localPath;
          const prepared = await prepareTaskWorktree({
            repositoryPath,
            projectSlug: project.slug,
            taskCode: task.taskCode,
            taskTitle: task.title,
            workspaceId: workspace.id,
            branchName: workspace.branchName,
            branchPrefix: null,
            sourceRef: workspace.sourceHeadSha,
            sourceBranch: workspace.sourceBranch,
            existingBranch: true,
            includeLocalChanges: !workspace.sourceHeadSha,
            ...(workspace.remoteName ? { existingRemoteRef: `${workspace.remoteName}/${workspace.remoteBranch}` } : {}),
            ...(environment.rootPath && workspace.repositoryRelativePath ? { worktreePath: join(environment.rootPath, workspace.repositoryRelativePath) } : {}),
          });
          restored.push({ workspace, prepared });
        }
      } catch (error) {
        for (const entry of [...restored].reverse()) {
          if (entry.prepared.reused) continue;
          await cleanupPreparedTaskWorktree({
            repositoryPath: entry.workspace.repositoryPath || project.localPath,
            worktreePath: entry.prepared.worktreePath,
            branchName: entry.workspace.branchName,
            removeBranch: false,
          }).catch(() => undefined);
        }
        throw error;
      }
      const updated = restored.map(({ workspace, prepared }) => taskWorkspaces.update(workspace.id, { worktreePath: prepared.worktreePath, headSha: prepared.headSha, state: 'ready', lastError: null }));
      await db.save();
      const cwd = environment.rootPath ?? project.localPath;
      return { environment, workspaces: updated, cwd, writableRoots: resolveTaskEnvironmentWritableRoots(project, updated) };
    }

    const adoptLocalBranch = selection.mode === 'local';
    // 首次清单尚未完整时不得创建只隔离部分仓库的任务环境；既有环境继续路径不受影响。
    const discovery = readProjectRepositoryDiscovery(dependencies.settings, project);
    if (!discovery.completedAt) {
      throw nativeApiError('ZEUS_WORKTREE_DISCOVERY_REQUIRED', discovery.error ?? '项目仓库发现尚未完成，请等待发现完成或刷新本地仓库。');
    }
    const registeredRepositories = projectRepositories.listByProject(project.id);
    if (registeredRepositories.length === 0) {
      throw nativeApiError('ZEUS_WORKTREE_REPOSITORY_REQUIRED', 'No Git repository was found in the project directory. Initialize a repository or use the project directory directly.');
    }
    const requestedRepositoryRevision = typeof selection.repositoryRevision === 'string' ? selection.repositoryRevision.trim() : '';
    if (!requestedRepositoryRevision || requestedRepositoryRevision !== taskPushRepositoryRevision(registeredRepositories)) {
      throw nativeApiError('ZEUS_TASK_REPOSITORY_SNAPSHOT_CHANGED', 'Project repositories changed after the task push form was opened. Refresh the repository selection and try again.');
    }
    const requestedRepositories = Array.isArray(selection.repositories) ? selection.repositories : [];
    if (registeredRepositories.length !== requestedRepositories.length) {
      throw nativeApiError('ZEUS_TASK_REPOSITORY_SELECTION_INCOMPLETE', 'Every registered project repository requires an explicit source branch.');
    }
    const requestedById = new Map<string, Record<string, unknown>>();
    for (const requested of requestedRepositories) {
      if (!isNativeApiRecord(requested) || typeof requested.repositoryId !== 'string' || requestedById.has(requested.repositoryId)) {
        throw nativeApiError('ZEUS_TASK_REPOSITORY_SELECTION_INVALID', 'Task repository selections must be explicit and unique.');
      }
      requestedById.set(requested.repositoryId, requested);
    }

    const reservedEnvironmentId = `task_environment_${createHash('sha256').update(`${stableOperationId}\0environment`).digest('hex').slice(0, 24)}`;
    const existingReserved = taskEnvironments.getById(reservedEnvironmentId);
    if (existingReserved) {
      return resolveTaskPushEnvironment(project, task, { mode: 'existing', environmentId: existingReserved.id }, stableOperationId);
    }
    const environmentRoot = registeredRepositories.length > 0 ? buildTaskEnvironmentRootPath(project.localPath, project.slug, task.taskCode, reservedEnvironmentId) : project.localPath;
    const preparedMembers: Array<{
      repository: ZeusProjectRepositoryRecord;
      prepared: Awaited<ReturnType<typeof prepareTaskWorktree>>;
      remoteName: string;
    }> = [];
    /** 存量登记可能包含同仓库的多个工作树；任何目录或 Git 写入之前先核对真实身份。 */
    const repositoryPathsByIdentity = new Map<string, string>();
    const repositoryContexts = await mapTaskRepositoriesWithConcurrency(registeredRepositories, async (registeredRepository) => {
      const projectRelativePath = relative(project.localPath, registeredRepository.localPath);
      if (projectRelativePath === '..' || projectRelativePath.startsWith(`..${sep}`) || isAbsolute(projectRelativePath)) {
        throw nativeApiError('ZEUS_PROJECT_REPOSITORY_UNAVAILABLE', `Project repository path is outside the project directory: ${registeredRepository.relativePath}`);
      }
      const repository = await getGitRepositoryContext(registeredRepository.localPath);
      if (!repository.isRepository || resolve(repository.topLevel) !== resolve(registeredRepository.localPath)) {
        throw nativeApiError('ZEUS_PROJECT_REPOSITORY_UNAVAILABLE', `Project repository is unavailable: ${registeredRepository.relativePath}`);
      }
      /** 公共目录由 Git 和文件系统解析，不把不同工作树路径当成不同仓库。 */
      const commonDirectory = await getGitCommonDirectory(registeredRepository.localPath);
      /** 提示两条重复登记路径，供刷新清单前核对。 */
      const priorPath = repositoryPathsByIdentity.get(commonDirectory);
      if (priorPath !== undefined) {
        throw nativeApiError('ZEUS_PROJECT_REPOSITORY_DUPLICATED', `同一 Git 仓库被重复登记：${priorPath}、${registeredRepository.relativePath}。请刷新本地仓库后重新推送；已有分支和工作区保持不变。`);
      }
      repositoryPathsByIdentity.set(commonDirectory, registeredRepository.relativePath);
      return repository;
    });
    try {
      if (registeredRepositories.length > 0) {
        mkdirSync(environmentRoot, { recursive: true });
        mirrorTaskEnvironmentContainer(project, environmentRoot, registeredRepositories, projectSharedPaths.listByProject(project.id));
      }
      const sequence = taskEnvironments.listByTask(task.id).length + 1;
      /** 同一提交批次冻结当前设置，所有仓库使用相同分支前缀。 */
      const taskBranchPrefix = readTaskBranchPrefix();
      const preparations = registeredRepositories.map((registeredRepository, index) => ({
        registeredRepository,
        repository: repositoryContexts[index]!,
        targetPath: join(environmentRoot, registeredRepository.relativePath),
      }));
      /** 未显式指定分支名时，按本环境全部仓库联合避让生成同一个默认任务分支。 */
      const defaultBranchName = adoptLocalBranch
        ? ''
        : buildTaskBranchName(task.taskCode, task.title, sequence, taskBranchPrefix, (candidate) =>
            preparations.some(
              ({ registeredRepository, repository }) =>
                repository.localBranches.includes(candidate) || repository.worktrees.some((worktree) => worktree.branch === candidate) || Boolean(taskWorkspaces.getByRepositoryBranch(registeredRepository.id, candidate)),
            ),
          );
      const preparationLanes: (typeof preparations)[] = [];
      for (const preparation of preparations) {
        const targetPath = resolve(preparation.targetPath);
        const lane = preparationLanes.find((candidate) =>
          candidate.some((other) => {
            const otherPath = resolve(other.targetPath);
            return targetPath === otherPath || targetPath.startsWith(`${otherPath}${sep}`) || otherPath.startsWith(`${targetPath}${sep}`);
          }),
        );
        if (lane) lane.push(preparation);
        else preparationLanes.push([preparation]);
      }
      await mapTaskRepositoriesWithConcurrency(preparationLanes, async (lane) => {
        lane.sort((left, right) => resolve(left.targetPath).length - resolve(right.targetPath).length);
        for (const { registeredRepository, repository, targetPath } of lane) {
          const requested = requestedById.get(registeredRepository.id);
          if (!requested) throw nativeApiError('ZEUS_TASK_REPOSITORY_SELECTION_INCOMPLETE', `Choose a source branch for ${registeredRepository.relativePath}.`);
          const requestedBranchName = typeof requested.branchName === 'string' ? requested.branchName.trim() : '';
          // 未指定分支时沿用全仓联合避让后的默认名称；用户明确指定的名称继续原样校验。
          const branchName = requestedBranchName || defaultBranchName;
          let sourceKind: 'local' | 'remote' = 'local';
          let sourceRef = branchName;
          let sourceBranch = branchName;
          let sourceRemoteName = '';
          if (adoptLocalBranch) {
            if (!requestedBranchName || !requestedBranchName.startsWith(buildTaskBranchPrefix(task.taskCode, taskBranchPrefix)) || !repository.localBranches.includes(requestedBranchName)) {
              throw nativeApiError('ZEUS_TASK_LOCAL_BRANCH_INVALID', `Choose an existing local branch that belongs to ${task.taskCode}: ${registeredRepository.relativePath}.`);
            }
            if (repository.worktrees.some((worktree) => worktree.branch === requestedBranchName)) {
              throw nativeApiError('ZEUS_TASK_LOCAL_BRANCH_CHECKED_OUT', `The local task branch is already checked out in another worktree: ${requestedBranchName}`);
            }
          } else {
            const requestedSourceRef = typeof requested.sourceRef === 'string' ? requested.sourceRef.trim() : '';
            const localPrefix = 'refs/heads/';
            const remotePrefix = 'refs/remotes/';
            sourceKind = requestedSourceRef.startsWith(remotePrefix) ? 'remote' : 'local';
            sourceRef = requestedSourceRef.startsWith(localPrefix) ? requestedSourceRef.slice(localPrefix.length) : requestedSourceRef.startsWith(remotePrefix) ? requestedSourceRef.slice(remotePrefix.length) : '';
            /** 当前 unborn 分支没有本地引用，但名称和工作目录都已经由 Git 确认。 */
            const sourceUnborn = sourceKind === 'local' && !repository.detached && !repository.headSha && sourceRef === repository.branch;
            const sourceExists = sourceKind === 'remote' ? repository.remoteBranches.includes(sourceRef) : repository.localBranches.includes(sourceRef) || sourceUnborn;
            if (!sourceRef || !sourceExists) {
              throw nativeApiError('ZEUS_TASK_SOURCE_BRANCH_INVALID', `Choose an available local or locally known remote branch for ${registeredRepository.relativePath}.`);
            }
            const sourceRemoteSeparator = sourceKind === 'remote' ? sourceRef.indexOf('/') : -1;
            sourceRemoteName = sourceRemoteSeparator > 0 ? sourceRef.slice(0, sourceRemoteSeparator) : '';
            sourceBranch = sourceRemoteSeparator > 0 ? sourceRef.slice(sourceRemoteSeparator + 1) : sourceRef;
          }
          const remoteName = sourceRemoteName || (repository.remotes.includes('origin') ? 'origin' : (repository.remotes[0] ?? ''));
          if (taskWorkspaces.getByRepositoryBranch(registeredRepository.id, branchName)) {
            throw nativeApiError('ZEUS_TASK_BRANCH_ALREADY_MANAGED', `Task branch is already managed in ${registeredRepository.relativePath}: ${branchName}`);
          }
          const workspaceId = `task_workspace_${createHash('sha256').update(`${stableOperationId}\0${registeredRepository.id}`).digest('hex').slice(0, 24)}`;
          if (resolve(targetPath) !== resolve(environmentRoot) && existsSync(targetPath)) {
            // 父仓 worktree 可能先还原出嵌套仓占位目录；这里只清理本次临时任务环境里的占位内容，再挂载真实子仓 worktree。
            rmSync(targetPath, { recursive: true, force: true });
          }
          const prepared = await prepareTaskWorktree({
            repositoryPath: registeredRepository.localPath,
            repositoryContext: repository,
            projectSlug: project.slug,
            taskCode: task.taskCode,
            taskTitle: task.title,
            workspaceId,
            branchName,
            branchPrefix: taskBranchPrefix,
            sourceRef,
            sourceKind,
            sourceBranch,
            existingBranch: adoptLocalBranch,
            worktreePath: targetPath,
            includeLocalChanges: !adoptLocalBranch && sourceKind === 'local' && (!repository.headSha || requested.includeLocalChanges === true),
            ignoredPaths: projectRepositoryIgnoredPaths(project.id, registeredRepository.id, registeredRepository.localPath),
          });
          preparedMembers.push({ repository: registeredRepository, prepared, remoteName });
        }
      });
      preparedMembers.sort((left, right) => registeredRepositories.findIndex((repository) => repository.id === left.repository.id) - registeredRepositories.findIndex((repository) => repository.id === right.repository.id));
      overlayTaskEnvironmentSharedPaths(environmentRoot, projectSharedPaths.listByProject(project.id));
    } catch (error) {
      for (const member of [...preparedMembers].sort((left, right) => right.prepared.worktreePath.length - left.prepared.worktreePath.length)) {
        await cleanupPreparedTaskWorktree({ repositoryPath: member.repository.localPath, worktreePath: member.prepared.worktreePath, branchName: member.prepared.branchName, removeBranch: !adoptLocalBranch }).catch(() => undefined);
      }
      if (registeredRepositories.length > 0) rmSync(environmentRoot, { recursive: true, force: true });
      throw error;
    }

    let environment: ZeusTaskEnvironmentRecord;
    let workspaces: ZeusTaskWorkspaceRecord[];
    try {
      ({ environment, workspaces } = db.transaction(() => {
        const createdEnvironment = taskEnvironments.create({ id: reservedEnvironmentId, projectId: project.id, taskId: task.id, rootPath: environmentRoot, state: 'ready' });
        const createdWorkspaces = preparedMembers.map(({ repository, prepared, remoteName }) =>
          taskWorkspaces.create({
            id: `task_workspace_${createHash('sha256').update(`${stableOperationId}\0${repository.id}`).digest('hex').slice(0, 24)}`,
            projectId: project.id,
            taskId: task.id,
            environmentId: createdEnvironment.id,
            repositoryId: repository.id,
            repositoryName: repository.name,
            repositoryRelativePath: repository.relativePath,
            repositoryPath: repository.localPath,
            branchName: prepared.branchName,
            sourceBranch: prepared.sourceBranch,
            sourceHeadSha: prepared.sourceHeadSha,
            remoteName,
            remoteBranch: prepared.branchName,
            worktreePath: prepared.worktreePath,
            headSha: prepared.headSha,
            state: 'ready',
          }),
        );
        return { environment: createdEnvironment, workspaces: createdWorkspaces };
      }));
    } catch (error) {
      for (const member of [...preparedMembers].sort((left, right) => right.prepared.worktreePath.length - left.prepared.worktreePath.length)) {
        await cleanupPreparedTaskWorktree({ repositoryPath: member.repository.localPath, worktreePath: member.prepared.worktreePath, branchName: member.prepared.branchName, removeBranch: !adoptLocalBranch }).catch(() => undefined);
      }
      if (registeredRepositories.length > 0) rmSync(environmentRoot, { recursive: true, force: true });
      throw error;
    }
    recordTaskEvent({
      taskId: task.id,
      eventType: 'task.environment.created',
      title: adoptLocalBranch ? '已有本地任务分支已登记' : registeredRepositories.length > 0 ? '多仓任务环境已创建' : '非 Git 任务环境已创建',
      payload: {
        environmentId: environment.id,
        rootPath: environment.rootPath,
        repositories: workspaces.map((workspace) => ({
          workspaceId: workspace.id,
          repositoryId: workspace.repositoryId,
          relativePath: workspace.repositoryRelativePath,
          branchName: workspace.branchName,
          sourceBranch: workspace.sourceBranch,
          localChangesApplied: preparedMembers.find((member) => member.repository.id === workspace.repositoryId)?.prepared.localChangesApplied ?? false,
        })),
      },
    });
    await db.save();
    return { environment, workspaces, cwd: environmentRoot, writableRoots: resolveTaskEnvironmentWritableRoots(project, workspaces) };
  }

  function assertTaskEnvironmentWritable(environment: ZeusTaskEnvironmentRecord): void {
    if (taskEnvironmentHasActiveWritableConversation(environment.id)) {
      throw nativeApiError('ZEUS_TASK_ENVIRONMENT_BUSY', 'The selected task environment already has an active writable Codex turn.');
    }
  }

  function taskEnvironmentHasActiveWritableConversation(environmentId: string): boolean {
    return conversations.listByEnvironment(environmentId).some((conversation) => conversation.providerState === 'binding' || conversation.providerState === 'active' || conversation.providerState === 'waiting');
  }

  /** 父子仓库的代码交付互不联动，但物理目录回收必须先子后父。 */
  function assertNestedTaskWorktreesReclaimed(workspace: ZeusTaskWorkspaceRecord): void {
    const nested = nestedTaskWorkspacesWithWorktree(workspace);
    if (nested.length === 0) return;
    throw nativeApiError('ZEUS_TASK_WORKSPACE_NESTED_BUSY', `请先回收嵌套仓库的 Worktree：${nested.map((entry) => entry.repositoryRelativePath).join('、')}`);
  }

  function nestedTaskWorkspacesWithWorktree(workspace: ZeusTaskWorkspaceRecord): ZeusTaskWorkspaceRecord[] {
    if (!workspace.environmentId || !workspace.worktreePath) return [];
    return taskWorkspaces.listByEnvironment(workspace.environmentId).filter((candidate) => candidate.id !== workspace.id && Boolean(candidate.worktreePath) && isPathInsideRoot(candidate.worktreePath!, workspace.worktreePath!));
  }

  /** 只查未归档会话的主记录；仍可继续开发时，自动回收不能删除其任务目录。 */
  function taskWorkspaceHasOpenConversation(workspace: ZeusTaskWorkspaceRecord): boolean {
    return conversations.listRecordsByTask(workspace.taskId).some((conversation) => (workspace.environmentId ? conversation.environmentId === workspace.environmentId : conversation.workspaceId === workspace.id));
  }

  /** 已归档的会话仍可能保留工作树链接。 */
  function taskWorktreeConversationIds(taskId: string): string[] {
    return [...conversations.listRecordsByTask(taskId), ...conversations.listRecordsByTask(taskId, { archived: true })].map((conversation) => conversation.id);
  }

  /** 本地合入只结束本次交付；仍有关联会话时保留目录，交由显式回收或任务终态清理。 */
  async function markTaskWorkspaceDelivered(workspace: ZeusTaskWorkspaceRecord): Promise<boolean> {
    if (workspace.kind === 'conflict') {
      taskWorkspaces.update(workspace.id, { state: 'ready', lastError: null });
      return false;
    }
    if (!workspace.worktreePath) {
      taskWorkspaces.update(workspace.id, { state: 'merged', lastError: null });
      reconcileTaskEnvironmentState(workspace.environmentId);
      return false;
    }
    if (workspace.worktreePath === workspace.repositoryPath || taskWorkspaceHasOpenConversation(workspace)) {
      taskWorkspaces.update(workspace.id, { state: 'merged', lastError: null });
      return false;
    }
    const nested = nestedTaskWorkspacesWithWorktree(workspace);
    if (nested.length > 0) {
      taskWorkspaces.update(workspace.id, {
        state: 'merged',
        lastError: `来源分支已完成本地合入；等待嵌套仓库 Worktree 先回收：${nested.map((entry) => entry.repositoryRelativePath).join('、')}`,
      });
      return false;
    }
    try {
      await dependencies.archiveWorktreeHtml?.(taskWorktreeConversationIds(workspace.taskId), [workspace.worktreePath]);
      const reclaimed = await reclaimDeliveredTaskWorktree({
        repositoryPath: workspace.repositoryPath || projects.getById(workspace.projectId)?.localPath || '',
        worktreePath: workspace.worktreePath,
        ignoredPaths: taskWorkspaceIgnoredPaths(workspace),
      });
      taskWorkspaces.update(workspace.id, {
        worktreePath: null,
        headSha: reclaimed.headSha,
        state: 'merged',
        lastError: null,
      });
      await reclaimDeferredDeliveredAncestors(workspace.environmentId);
      reconcileTaskEnvironmentState(workspace.environmentId);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Task worktree cleanup failed.';
      taskWorkspaces.update(workspace.id, {
        state: 'merged',
        lastError: `来源分支已交付，但任务 worktree 回收失败：${message}`,
      });
      return false;
    }
  }

  /** 子仓库回收后，自动补收已经交付但此前因目录嵌套而保留的父仓库。 */
  async function reclaimDeferredDeliveredAncestors(environmentId: string | null): Promise<void> {
    if (!environmentId) return;
    const candidates = taskWorkspaces
      .listByEnvironment(environmentId)
      .filter((workspace) => workspace.state === 'merged' && workspace.worktreePath)
      .sort((left, right) => right.repositoryRelativePath.split('/').length - left.repositoryRelativePath.split('/').length);
    for (const candidate of candidates) {
      if (!candidate.worktreePath || candidate.worktreePath === candidate.repositoryPath || taskWorkspaceHasOpenConversation(candidate) || nestedTaskWorkspacesWithWorktree(candidate).length > 0) continue;
      try {
        await dependencies.archiveWorktreeHtml?.(taskWorktreeConversationIds(candidate.taskId), [candidate.worktreePath]);
        const reclaimed = await reclaimDeliveredTaskWorktree({
          repositoryPath: candidate.repositoryPath || projects.getById(candidate.projectId)?.localPath || '',
          worktreePath: candidate.worktreePath,
          ignoredPaths: taskWorkspaceIgnoredPaths(candidate),
        });
        taskWorkspaces.update(candidate.id, { worktreePath: null, headSha: reclaimed.headSha, lastError: null });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Task worktree cleanup failed.';
        taskWorkspaces.update(candidate.id, { lastError: `来源分支已交付，但任务 worktree 回收失败：${message}` });
      }
    }
  }

  /** 仅当环境内所有仓库都完成交付、放弃或无变化回收后，才回收聚合目录。 */
  function reconcileTaskEnvironmentState(environmentId: string | null): void {
    if (!environmentId) return;
    const environment = taskEnvironments.getById(environmentId);
    if (!environment) return;
    const members = taskWorkspaces.listByEnvironment(environment.id);
    if (members.length === 0 || members.some((workspace) => workspace.worktreePath || !['reclaimed', 'merged', 'discarded'].includes(workspace.state))) return;
    const project = projects.getById(environment.projectId);
    // 新增仓库目录尚未加入成员时保留环境，防止按旧清单删除其文件。
    if (project && missingTaskRepositories(projectRepositories.listByProject(project.id), members).length) return;
    if (environment.rootPath && project && resolve(environment.rootPath) !== resolve(project.localPath)) {
      rmSync(environment.rootPath, { recursive: true, force: true });
    }
    taskEnvironments.update(environment.id, { rootPath: null, state: 'reclaimed', lastError: null });
  }

  function countTaskWorkspaceActiveConversations(workspace: ZeusTaskWorkspaceRecord): number {
    let count = 0;
    for (const conversation of listTaskWorkspaceConversations(workspace)) {
      const hasPendingWrite = conversationSubmissions.hasInFlightByConversation(conversation.id);
      const providerBusy = conversation.providerState === 'binding' || conversation.providerState === 'active' || conversation.providerState === 'waiting';
      if (hasPendingWrite || providerBusy) count += 1;
    }
    return count;
  }

  /** 共享目录直接引用真实路径，不应作为所属仓库 worktree 的代码变化进入提交与回收门禁。 */
  function taskWorkspaceIgnoredPaths(workspace: ZeusTaskWorkspaceRecord): string[] {
    const repositoryPath = workspace.repositoryPath;
    if (!repositoryPath) return [];
    return projectRepositoryIgnoredPaths(workspace.projectId, workspace.repositoryId, repositoryPath);
  }

  /** 只排除自动发现的子仓在父仓产生的目录占位，保留父仓的已跟踪引用。 */
  function taskWorkspaceNestedPaths(workspace: ZeusTaskWorkspaceRecord): string[] {
    return workspace.worktreePath ? nestedTaskWorkspacesWithWorktree(workspace).map((nested) => relative(workspace.worktreePath!, nested.worktreePath!).split(sep).join('/')) : [];
  }

  function projectRepositoryIgnoredPaths(projectId: string, repositoryId: string | null, repositoryPath: string): string[] {
    const nestedRepositories = projectRepositories
      .listByProject(projectId)
      .filter((entry) => entry.id !== repositoryId && isPathInsideRoot(entry.localPath, repositoryPath))
      .map((entry) => entry.localPath);
    const sharedPaths = projectSharedPaths
      .listByProject(projectId)
      .filter((entry) => isPathInsideRoot(entry.localPath, repositoryPath))
      .map((entry) => entry.localPath);
    return Array.from(new Set([...nestedRepositories, ...sharedPaths].map((localPath) => relative(repositoryPath, localPath).split(sep).join('/')).filter((path) => Boolean(path) && path !== '.')));
  }

  function readTaskWorkspaceReview(workspace: ZeusTaskWorkspaceRecord, repositoryContext?: GitRepositoryContext, includeDiffStats = true) {
    if (!workspace.worktreePath) throw nativeApiError('ZEUS_TASK_WORKTREE_UNAVAILABLE', 'Task worktree is not available.');
    return getTaskWorkspaceReview(workspace.worktreePath, taskWorkspaceIgnoredPaths(workspace), repositoryContext, taskWorkspaceNestedPaths(workspace), includeDiffStats);
  }

  function summarizeBatchTaskWorkspaceResults(items: BatchTaskWorkspaceResult[]): { succeeded: number; skipped: number; failed: number } {
    return items.reduce(
      (summary, item) => {
        summary[item.status] += 1;
        return summary;
      },
      { succeeded: 0, skipped: 0, failed: 0 },
    );
  }

  /** 只关联原冲突尝试和当前 Git 现场，不另建会话或套用历史候选。 */
  async function readTaskWorkspaceConflictRecovery(workspace: ZeusTaskWorkspaceRecord, review: Awaited<ReturnType<typeof getTaskWorkspaceReview>> | null, updatedBranch?: string | null): Promise<TaskWorkspaceConflictRecovery | null> {
    if (workspace.kind !== 'conflict' || !workspace.worktreePath || !review?.conflictFiles.length) return null;
    /** 会话主记录已足够判断归属，禁止为恢复入口读取完整消息。 */
    const candidates = [...conversations.listRecordsByTask(workspace.taskId), ...conversations.listRecordsByTask(workspace.taskId, { archived: true })].filter((conversation) => {
      if (conversation.workspaceId !== workspace.id || conversation.projectId !== workspace.projectId) return false;
      /** 原尝试必须仍指向此物理目录和原任务工作区。 */
      const attempt = taskIntegrationAttempts.getByConversationId(conversation.id);
      /** 合入关系必须属于当前冲突分支的原任务工作区。 */
      const integration = attempt ? taskIntegrations.getById(attempt.integrationId) : undefined;
      return Boolean(attempt && integration?.workspaceId === workspace.baseWorkspaceId && resolve(attempt.worktreePath) === resolve(workspace.worktreePath!));
    });
    /** 多条原尝试同指一个现场时不任意挑选会话。 */
    const conversation = candidates.length === 1 ? candidates[0] : undefined;
    const attempt = conversation ? taskIntegrationAttempts.getByConversationId(conversation.id) : undefined;
    /** 下一轮设置优先于会话旧设置，避免继续时重置用户选择。 */
    const settings = conversation ? conversations.getNextTurnSettings(conversation.id) : undefined;
    /** squash 冲突现场不存在 MERGE_HEAD，回退使用原尝试冻结的任务端提交作为另一侧身份。 */
    const incomingHeadSha = review.mergeHeadSha ?? attempt?.taskHeadSha ?? null;
    /** 当前合并两端组成稳定身份，逐个暂存文件或重复打开不会多发继续指令。 */
    const recoveryKey = createHash('sha256')
      .update(JSON.stringify([workspace.id, review.headSha, incomingHeadSha]))
      .digest('hex');
    if (updatedBranch === undefined && incomingHeadSha) {
      /** 重开窗口时仅在当前分支提交能证明来源时显示分支名。 */
      const base = workspace.baseWorkspaceId ? taskWorkspaces.getById(workspace.baseWorkspaceId) : undefined;
      /** 仅检查该冲突工作区对应的两条开发分支。 */
      const branches = [workspace.sourceBranch, ...(base ? [base.branchName] : [])];
      /** 分支已移动时不猜测先前冲突的来源名称。 */
      const heads = await Promise.all(branches.map((branch) => getGitBranchHead(workspace.worktreePath!, branch).catch(() => null)));
      updatedBranch = branches.find((_branch, index) => heads[index] === incomingHeadSha) ?? null;
    }
    return {
      recoveryKey,
      workspaceId: workspace.id,
      headSha: review.headSha,
      updatedBranch: updatedBranch ?? null,
      conflictFiles: review.conflictFiles,
      conversationId: conversation?.id ?? null,
      collaborationMode: settings?.collaborationMode ?? conversation?.collaborationMode ?? 'default',
      unavailableReason: !conversation
        ? '找不到唯一的原冲突处理会话，请检查任务会话；当前代码现场已保留。'
        : conversation.archived
          ? '原冲突处理会话已归档，请先恢复该会话；当前代码现场已保留。'
          : conversation.transportKind !== 'codex_native'
            ? '原冲突处理会话无法继续运行，请检查该会话；当前代码现场已保留。'
            : (settings?.permissionMode ?? conversation.permissionMode) === 'read-only'
              ? '原会话当前为只读，请先在该会话调整权限后继续处理。'
              : null,
    };
  }

  async function readTaskWorkspaceSnapshot(project: ZeusProjectRecord, workspace: ZeusTaskWorkspaceRecord): Promise<Record<string, unknown>> {
    const repositoryPath = workspace.repositoryPath || project.localPath;
    const repository = await getGitRepositoryContext(repositoryPath);
    if (!repository.isRepository) throw nativeApiError('ZEUS_PROJECT_REPOSITORY_UNAVAILABLE', `Project repository is unavailable: ${workspace.repositoryRelativePath}`);
    const capture = async <Value>(promise: Promise<Value>): Promise<{ value: Value | null; error?: string }> => {
      try {
        return { value: await promise };
      } catch (error) {
        return { value: null, error: error instanceof Error ? error.message : 'Git state read failed.' };
      }
    };
    const closed = !workspace.worktreePath || workspace.state === 'reclaimed' || workspace.state === 'merged' || workspace.state === 'discarded';
    const [comparison, review, remoteHeadSha, sourceLocalHeadSha, sourceRemoteHeadSha] = await Promise.all([
      workspace.sourceBranch || workspace.sourceHeadSha ? capture(getTaskBranchComparison(repositoryPath, workspace.sourceBranch, workspace.branchName, workspace.sourceHeadSha, repository)) : capture(Promise.resolve(null)),
      // 交付工作区列表不展示未提交行统计，关闭逐个未跟踪文件的 numstat 子进程。
      closed ? capture(Promise.resolve(null)) : capture(readTaskWorkspaceReview(workspace, undefined, false)),
      workspace.remoteName ? getRemoteTrackingBranchHead(repositoryPath, workspace.remoteName, workspace.remoteBranch) : Promise.resolve(null),
      workspace.sourceBranch ? getGitBranchHead(repositoryPath, workspace.sourceBranch, repository).catch(() => null) : Promise.resolve(null),
      workspace.remoteName && workspace.sourceBranch ? getRemoteTrackingBranchHead(repositoryPath, workspace.remoteName, workspace.sourceBranch) : Promise.resolve(null),
    ]);
    const expectedHeadSha = comparison.value?.taskHeadSha ?? workspace.headSha;
    return {
      ...workspace,
      activeConversationCount: countTaskWorkspaceActiveConversations(workspace),
      review: review.value,
      conflictRecovery: await readTaskWorkspaceConflictRecovery(workspace, review.value),
      branchComparison: comparison.value,
      remoteHeadSha,
      remoteVerified: Boolean(expectedHeadSha && remoteHeadSha === expectedHeadSha),
      remoteRefreshError: null,
      sourceLocalHeadSha,
      sourceRemoteHeadSha,
      sourceRemoteVerified: Boolean(sourceLocalHeadSha && sourceRemoteHeadSha === sourceLocalHeadSha),
      primaryBranch: repository.branch || null,
      localBranches: repository.localBranches,
      targetBranches: !repository.detached && !repository.headSha && repository.branch && !repository.localBranches.includes(repository.branch) ? [repository.branch, ...repository.localBranches] : repository.localBranches,
      ...(review.error ? { reviewError: review.error } : {}),
      ...(comparison.error ? { comparisonError: comparison.error } : {}),
    };
  }

  function unavailableTaskWorkspaceSnapshot(workspace: ZeusTaskWorkspaceRecord, error: unknown): Record<string, unknown> {
    const message = error instanceof Error ? error.message : 'Task workspace repository is unavailable.';
    return {
      ...workspace,
      activeConversationCount: countTaskWorkspaceActiveConversations(workspace),
      review: null,
      branchComparison: null,
      remoteHeadSha: null,
      remoteVerified: false,
      remoteRefreshError: null,
      sourceLocalHeadSha: null,
      sourceRemoteHeadSha: null,
      sourceRemoteVerified: false,
      primaryBranch: null,
      localBranches: [],
      targetBranches: [],
      reviewError: message,
      comparisonError: message,
    };
  }

  function listTaskWorkspaceConversations(workspace: ZeusTaskWorkspaceRecord): ZeusConversationWithMessagesRecord[] {
    return workspace.environmentId ? conversations.listByEnvironment(workspace.environmentId) : conversations.listByWorkspace(workspace.id);
  }

  /** 汇总需要二次确认的工作区事实，按物理目录去重。 */
  function collectDirtyWorkspaces(
    workspaces: Array<{ workspace: ZeusTaskWorkspaceRecord; force: boolean; reason?: 'dirty' | 'unreadable'; changedFileCount?: number }>,
    conversationWorktrees: Array<{ repositoryName: string; branchName: string; worktreePath: string; force: boolean; reason?: 'dirty' | 'unreadable'; changedFileCount?: number }>,
  ): WorktreeCleanupWorkspaceItem[] {
    const items: WorktreeCleanupWorkspaceItem[] = [];
    const seen = new Set<string>();
    for (const entry of workspaces) {
      if (!entry.force) continue;
      const key = entry.workspace.worktreePath ? resolve(entry.workspace.worktreePath) : entry.workspace.id;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        repositoryName: entry.workspace.repositoryName || entry.workspace.repositoryRelativePath,
        branchName: entry.workspace.branchName,
        reason: entry.reason ?? 'dirty',
        ...(entry.changedFileCount ? { changedFileCount: entry.changedFileCount } : {}),
      });
    }
    for (const entry of conversationWorktrees) {
      if (!entry.force) continue;
      const key = resolve(entry.worktreePath);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        repositoryName: entry.repositoryName,
        branchName: entry.branchName,
        reason: entry.reason ?? 'dirty',
        ...(entry.changedFileCount ? { changedFileCount: entry.changedFileCount } : {}),
      });
    }
    return items;
  }

  async function inspectTaskTerminalCleanup(taskId: string, fallbackRepositoryPath: string, includeConversationWorktrees = true) {
    const workspacePlans = await Promise.all(
      taskWorkspaces.listByTask(taskId).map(async (workspace) => {
        if (!workspace.worktreePath) return { workspace, repositoryPath: workspace.repositoryPath || fallbackRepositoryPath, headSha: workspace.headSha, force: false };
        try {
          const review = await readTaskWorkspaceReview(workspace);
          const changedFileCount = review.clean ? 0 : new Set([...review.stagedFiles, ...review.unstagedFiles, ...review.untrackedFiles].map((file) => file.path)).size;
          return {
            workspace,
            repositoryPath: workspace.repositoryPath || fallbackRepositoryPath,
            headSha: review.headSha,
            force: !review.clean,
            ...(!review.clean ? { reason: 'dirty' as const, changedFileCount } : {}),
          };
        } catch {
          // 无法读取的任务目录不能被当作干净目录；只有用户确认后才允许强制移除。
          return { workspace, repositoryPath: workspace.repositoryPath || fallbackRepositoryPath, headSha: workspace.headSha, force: true, reason: 'unreadable' as const };
        }
      }),
    );
    /** 合入主现场和每次冲突处理现场都属于任务资源，终态必须统一收口。 */
    const integrationPlans = taskIntegrations.listByTask(taskId).map((integration) => {
      const workspace = taskWorkspaces.getById(integration.workspaceId);
      const project = projects.getById(integration.projectId);
      return {
        integration,
        /** 任务结束关闭整个合入；单会话归档可以只回收一个冲突尝试。 */
        closeIntegration: true,
        attempts: taskIntegrationAttempts.listByIntegration(integration.id),
        repositoryPath: workspace?.repositoryPath || project?.localPath || fallbackRepositoryPath,
      };
    });
    /** 冲突工作区与尝试记录可能指向同一目录，确认数量按物理路径去重。 */
    const integrationWorktreePaths = new Set(
      integrationPlans
        .flatMap((plan) => [plan.integration.integrationPath, ...plan.attempts.map((attempt) => attempt.worktreePath)])
        .filter((path): path is string => Boolean(path && existsSync(path)))
        .map((path) => resolve(path)),
    );
    for (const plan of workspacePlans) {
      if (plan.workspace.kind === 'conflict' && plan.workspace.worktreePath && existsSync(plan.workspace.worktreePath)) integrationWorktreePaths.add(resolve(plan.workspace.worktreePath));
    }
    const taskConversations = conversations.listByTask(taskId);
    /** 新对话创建的任务也可能持有会话自有工作树。 */
    const conversationInspection = includeConversationWorktrees
      ? await inspectConversationWorktrees(dependencies, [...conversations.listRecordsByTask(taskId), ...conversations.listRecordsByTask(taskId, { archived: true })])
      : { worktrees: [], retainedWorktrees: [] };
    const conversationWorktrees = conversationInspection.worktrees;
    const dirtyWorkspaces = collectDirtyWorkspaces(workspacePlans, conversationWorktrees);
    const integrationWorktreeCount = integrationWorktreePaths.size;
    const activeConversationCount = taskConversations.filter((conversation) => taskConversationHasActiveWork(conversation)).length;
    const taskRuntimeSessions = runtimeSessions.list({ taskId, archived: false });
    const activeRuntimeSessionCount = taskRuntimeSessions.filter((session) => !runtimeSessionIsConfirmedTerminal(session)).length;
    return {
      workspaces: workspacePlans,
      integrations: integrationPlans,
      conversations: taskConversations,
      runtimeSessions: taskRuntimeSessions,
      conversationWorktrees,
      retainedConversationWorktrees: conversationInspection.retainedWorktrees,
      dirtyWorkspaces,
      dirtyWorkspaceCount: dirtyWorkspaces.length,
      integrationWorktreeCount,
      activeConversationCount,
      activeRuntimeSessionCount,
      requiresConfirmation: dirtyWorkspaces.length > 0 || integrationWorktreeCount > 0 || activeConversationCount > 0 || activeRuntimeSessionCount > 0,
    };
  }

  function taskConversationHasActiveWork(conversation: ZeusConversationWithMessagesRecord): boolean {
    const hasPendingWrite = conversationSubmissions.hasInFlightByConversation(conversation.id);
    const providerBusy = conversation.providerState === 'binding' || conversation.providerState === 'active' || conversation.providerState === 'waiting';
    return hasPendingWrite || providerBusy;
  }

  /** 停止任务执行并回收可确认的工作区；来源仓库不可用时保留目录和登记。 */
  async function closeTaskResourcesForTerminalStatus(taskId: string | null, cleanup: Awaited<ReturnType<typeof inspectTaskTerminalCleanup>>, beforeExternalWrite?: () => void, archivedConversationId?: string): Promise<void> {
    /** 任务、冲突分支和历史合入现场可能指向同一物理目录。 */
    const cleanupPaths = new Map<string, string>();
    for (const plan of cleanup.workspaces) if (plan.workspace.worktreePath) cleanupPaths.set(resolve(plan.workspace.worktreePath), plan.repositoryPath);
    for (const plan of cleanup.conversationWorktrees) cleanupPaths.set(resolve(plan.worktreePath), plan.repositoryPath);
    for (const plan of cleanup.integrations) {
      for (const path of [plan.closeIntegration ? plan.integration.integrationPath : null, ...plan.attempts.map((attempt) => attempt.worktreePath)]) if (path) cleanupPaths.set(resolve(path), plan.repositoryPath);
    }
    /** 物理目录已不存在时只收口登记，不要求已删除的源仓库继续可用。 */
    const missingPaths = new Set<string>();
    /** 缺少来源仓库的目录可能是唯一代码副本，必须保留。 */
    const orphanedPaths = new Set<string>(cleanup.retainedConversationWorktrees.map((entry) => resolve(entry.path)));
    /** 同一源仓库只读取一次 Git 状态，不为每条历史记录重复扫描。 */
    const repositoryAvailability = new Map<string, boolean>();
    for (const [path, repositoryPath] of cleanupPaths) {
      /** 只把明确不存在视为已清理，权限和 I/O 错误不能伪装成目录丢失。 */
      const present = await lstat(path).then(
        () => true,
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
          throw error;
        },
      );
      if (!repositoryAvailability.has(repositoryPath)) repositoryAvailability.set(repositoryPath, (await getGitRepositoryContext(repositoryPath)).isRepository);
      if (!present) {
        missingPaths.add(path);
        continue;
      }
      /** 普通仓库的任务目录也持有原始 Git 数据，终态清理必须保留它及父目录。 */
      if (path === resolve(repositoryPath) || !repositoryAvailability.get(repositoryPath)) orphanedPaths.add(path);
    }
    /** 同时保留相关父子目录，防止清理父工作区时连带删除已保留的代码。 */
    // ponytail: 任务内路径逐项比较；资源规模增大时可改为目录树索引。
    const retainedPaths = [...cleanupPaths.keys()].filter((path) => !missingPaths.has(path) && [...orphanedPaths].some((orphan) => path === orphan || isPathInsideRoot(path, orphan) || isPathInsideRoot(orphan, path)));
    /** 路径和原因保留在现有资源记录与任务事件中，供后续独立清理。 */
    const retainedReason = '仓库不可回收或包含需保留的目录，相关工作区已保留，需以后单独清理。';
    await Promise.all(
      cleanup.runtimeSessions.map(async (session) => {
        /** 检查准备清理之后的最新状态，已退出的进程无需再次停止。 */
        const latest = runtimeSessions.getById(session.id);
        if (!latest || runtimeSessionIsConfirmedTerminal(latest)) return;
        /** 当前宿主持有进程时等待现有停止流程，否则复用跨重启清理。 */
        const managed = aiRuntimeManager.getSession(session.id);
        if (!managed) {
          await stopPersistedOrphanRuntimeSession(session.id);
        } else {
          if (managed.status === 'running' || managed.status === 'orphan_detected') aiRuntimeManager.stopSession(session.id);
          else if (!runtimeSessionIsConfirmedTerminal(managed)) aiRuntimeManager.killSession(session.id, 'SIGKILL');
          // 管理器已有温和停止、强制终止和退出确认；等待其完成，不把正常等待当成错误。
          await aiRuntimeManager.waitForSessionCompletion(session.id, 10_000);
        }
        /** 退出确认必须先于工作目录删除，避免仍存活的进程继续写入。 */
        const stopped = runtimeSessions.getById(session.id);
        if (stopped && !runtimeSessionIsConfirmedTerminal(stopped)) throw nativeApiError('ZEUS_TASK_RUNTIME_CLEANUP_FAILED', `任务进程 ${session.id} 未能停止，工作目录已保留。`);
      }),
    );

    let interrupted = 0;
    let cancelled = 0;
    for (const conversation of cleanup.conversations) {
      const activeTurn = [...conversationTurns.listByConversation(conversation.id)].reverse().find((turn) => (turn.status === 'running' || turn.status === 'waiting' || turn.status === 'dispatching') && turn.providerTurnId);
      if (activeTurn?.providerTurnId) {
        try {
          await dependencies.interruptConversationTurn(conversation, activeTurn.providerTurnId);
          interrupted += 1;
        } catch (error) {
          const code = error instanceof Error && typeof (error as Error & { code?: unknown }).code === 'string' ? String((error as Error & { code: string }).code) : '';
          if (code !== 'ZEUS_NATIVE_TURN_NOT_ACTIVE') throw error;
        }
      }
      for (const submission of conversationSubmissions.listByConversation(conversation.id)) {
        if (!isCancellableSubmission(submission)) continue;
        conversationSubmissions.updateStatus(submission.id, 'cancelled', { resolvedAt: new Date().toISOString() });
        cancelled += 1;
      }
    }

    /** 进程退出后、删除任何嵌套工作树前，先保存所有将被回收的引用文件。 */
    const conversationIds = new Set([...cleanup.conversations.map((conversation) => conversation.id), ...(taskId ? taskWorktreeConversationIds(taskId) : [])]);
    await dependencies.archiveWorktreeHtml?.(
      [...conversationIds],
      [...cleanupPaths.keys()].filter((path) => !retainedPaths.includes(path) && !missingPaths.has(path)),
    );

    let removedWorktrees = 0;
    let removedIntegrationWorktrees = 0;
    /** 同一冲突目录可同时被工作区、合入记录和尝试记录引用，只允许物理回收一次。 */
    const removedPaths = new Set<string>();
    const environmentIds = new Set<string>();
    const workspacePlans = [...cleanup.workspaces].sort((left, right) => right.workspace.repositoryRelativePath.split('/').length - left.workspace.repositoryRelativePath.split('/').length);
    for (const plan of workspacePlans) {
      if (plan.workspace.worktreePath) {
        const worktreePath = resolve(plan.workspace.worktreePath);
        if (retainedPaths.includes(worktreePath)) {
          taskWorkspaces.update(plan.workspace.id, { state: plan.workspace.state === 'ready' ? 'failed' : plan.workspace.state, lastError: retainedReason });
          continue;
        }
        if (missingPaths.has(worktreePath) && !repositoryAvailability.get(plan.repositoryPath)) {
          removedPaths.add(worktreePath);
        } else if (plan.workspace.kind === 'conflict') {
          if (!removedPaths.has(worktreePath)) {
            const removed = await cleanupTaskIntegrationWorktree({ repositoryPath: plan.repositoryPath, integrationPath: worktreePath });
            if (removed) removedIntegrationWorktrees += 1;
            removedPaths.add(worktreePath);
          }
        } else {
          const result = await removeTaskWorktreeForTerminalStatus({
            repositoryPath: plan.repositoryPath,
            worktreePath,
            force: plan.force || taskWorkspaceIgnoredPaths(plan.workspace).length > 0,
          });
          if (result.removed) removedWorktrees += 1;
          removedPaths.add(worktreePath);
        }
      }
      const terminalState = plan.workspace.state === 'merged' || plan.workspace.state === 'discarded' ? plan.workspace.state : 'reclaimed';
      taskWorkspaces.update(plan.workspace.id, {
        worktreePath: null,
        headSha: plan.headSha,
        state: terminalState,
        lastError: null,
      });
      if (plan.workspace.environmentId) environmentIds.add(plan.workspace.environmentId);
    }
    for (const environmentId of environmentIds) reconcileTaskEnvironmentState(environmentId);

    for (const plan of cleanup.integrations) {
      const integrationPaths = [plan.closeIntegration ? plan.integration.integrationPath : null, ...plan.attempts.map((attempt) => attempt.worktreePath)].filter((path): path is string => Boolean(path));
      /** 合入已完成不代表历史冲突目录可以丢弃，保留路径需继续可追溯。 */
      const hasRetainedPath = integrationPaths.some((path) => retainedPaths.includes(resolve(path)));
      for (const integrationPath of integrationPaths) {
        const normalizedPath = resolve(integrationPath);
        if (removedPaths.has(normalizedPath) || (missingPaths.has(normalizedPath) && !repositoryAvailability.get(plan.repositoryPath)) || retainedPaths.includes(normalizedPath)) continue;
        const removed = await cleanupTaskIntegrationWorktree({ repositoryPath: plan.repositoryPath, integrationPath: normalizedPath });
        if (removed) removedIntegrationWorktrees += 1;
        removedPaths.add(normalizedPath);
      }
      for (const attempt of plan.attempts) {
        taskConflictAiOperations.delete(attempt.id);
        if (attempt.state === 'preparing' || attempt.state === 'active')
          taskIntegrationAttempts.update(attempt.id, { state: 'stale', lastError: retainedPaths.includes(resolve(attempt.worktreePath)) ? retainedReason : '任务已结束，冲突处理现场已回收。' });
      }
      if (plan.closeIntegration)
        taskIntegrations.update(plan.integration.id, {
          integrationPath: plan.integration.integrationPath && retainedPaths.includes(resolve(plan.integration.integrationPath)) ? plan.integration.integrationPath : null,
          state: plan.integration.state === 'merged' ? 'merged' : 'failed',
          conflictFiles: hasRetainedPath ? plan.integration.conflictFiles : [],
          lastError: hasRetainedPath ? retainedReason : plan.integration.state === 'merged' ? null : '任务已结束，合入现场已回收。',
        });
    }

    removedWorktrees += await removeConversationWorktrees(
      db,
      cleanup.conversationWorktrees.filter((plan) => !retainedPaths.includes(resolve(plan.worktreePath))),
      beforeExternalWrite,
    );
    /** 记录本次自动归档的精确版本，恢复时不触碰后来手动重新归档的会话。 */
    const archivedConversationRefs = cleanup.conversations.map((conversation) => {
      /** 归档后的版本用于区分后续手动操作。 */
      const archived = conversations.archive(conversation.id);
      return { id: archived.id, updatedAt: archived.updatedAt };
    });
    for (const session of cleanup.runtimeSessions) {
      const latest = runtimeSessions.getById(session.id);
      if (!latest) continue;
      if (!runtimeSessionIsConfirmedTerminal(latest)) throw new Error(`Runtime 会话 ${latest.id} 的进程树尚未确认退出，不能归档任务资源。`);
      runtimeSessions.archive(session.id);
    }
    if (taskId)
      recordTaskEvent({
        taskId,
        eventType: archivedConversationId ? 'task.conversation_resources.cleaned' : 'task.terminal_resources.cleaned',
        title: retainedPaths.length > 0 || cleanup.retainedConversationWorktrees.length > 0 ? '会话已归档，部分工作区已保留' : archivedConversationId ? '会话归档资源已清理' : '任务终态资源已清理',
        payload: {
          ...(archivedConversationId ? { conversationId: archivedConversationId } : {}),
          removedWorktrees,
          removedIntegrationWorktrees,
          retainedWorktrees: [...cleanup.retainedConversationWorktrees, ...retainedPaths.map((path) => ({ path, reason: retainedReason }))],
          archivedConversations: cleanup.conversations.length,
          archivedConversationRefs,
          archivedRuntimeSessions: cleanup.runtimeSessions.length,
          interrupted,
          cancelled,
        },
      });
  }

  /** 手动归档和交付归档共用任务清理；仅回收本次会话独占的工作目录。 */
  async function prepareConversationArchive(conversation: import('@zeus/storage').ZeusConversationRecord, confirmed: boolean): Promise<(beforeExternalWrite?: () => void) => Promise<void>> {
    const project = projects.getById(conversation.projectId);
    const current = conversations.getById(conversation.id);
    if (!project || !current) throw nativeApiError('ZEUS_CONVERSATION_NOT_FOUND', '会话或项目不存在。');
    const cleanup = conversation.taskId
      ? await inspectTaskTerminalCleanup(conversation.taskId, project.localPath, false)
      : ({
          workspaces: [],
          integrations: [],
          conversations: [],
          runtimeSessions: [],
          conversationWorktrees: [],
          retainedConversationWorktrees: [],
          dirtyWorkspaces: [],
          dirtyWorkspaceCount: 0,
          integrationWorktreeCount: 0,
          activeConversationCount: 0,
          activeRuntimeSessionCount: 0,
          requiresConfirmation: false,
        } as Awaited<ReturnType<typeof inspectTaskTerminalCleanup>>);
    /** 一个会话归档不能回收另一个会话或任务进程仍在使用的环境。 */
    const otherConversations = conversation.taskId ? conversations.listRecordsByTask(conversation.taskId).filter((other) => other.id !== conversation.id) : [];
    /** 冲突尝试可以绑定原工作区，实际执行目录才决定本次回收范围。 */
    const context = conversationExecutionWorkspace(conversation.id, conversationSubmissions);
    const root =
      typeof context?.projectLocalPath === 'string'
        ? context.projectLocalPath
        : ((conversation.environmentId ? taskEnvironments.getById(conversation.environmentId)?.rootPath : undefined) ?? (conversation.workspaceId ? taskWorkspaces.getById(conversation.workspaceId)?.worktreePath : undefined));
    /** 当前会话只拥有其执行根内的工作树，不扩大到同任务其他开发线。 */
    const withinRoot = (path: string | null | undefined): boolean => Boolean(path && root && (resolve(path) === resolve(root) || isPathInsideRoot(path, root)));
    /** 同一执行根或其子目录仍被其他会话使用时保留整个现场。 */
    const sharedRoot = otherConversations.some((other) => {
      const otherContext = conversationExecutionWorkspace(other.id, conversationSubmissions);
      return typeof otherContext?.projectLocalPath === 'string' && withinRoot(otherContext.projectLocalPath);
    });
    cleanup.workspaces = cleanup.workspaces.filter(
      ({ workspace }) =>
        !sharedRoot &&
        withinRoot(workspace.worktreePath) &&
        (workspace.id === conversation.workspaceId || Boolean(conversation.environmentId && workspace.environmentId === conversation.environmentId)) &&
        !otherConversations.some((other) => other.workspaceId === workspace.id || Boolean(workspace.environmentId && other.environmentId === workspace.environmentId)),
    );
    /** 归档一个冲突尝试不终止位于其他目录的主合入现场。 */
    cleanup.integrations = (sharedRoot ? [] : cleanup.integrations).flatMap((plan) => {
      const closeIntegration = withinRoot(plan.integration.integrationPath);
      const attempts = plan.attempts.filter((attempt) => withinRoot(attempt.worktreePath));
      return closeIntegration || attempts.length ? [{ ...plan, closeIntegration, attempts }] : [];
    });
    const conversationInspection = await inspectConversationWorktrees(dependencies, [current]);
    cleanup.conversationWorktrees = conversationInspection.worktrees;
    cleanup.retainedConversationWorktrees = conversationInspection.retainedWorktrees;
    cleanup.conversations = [current];
    /** 只停止将要回收目录中的进程，不影响该任务其他工作目录。 */
    const cleanupRoots = [
      ...cleanup.workspaces.map(({ workspace }) => workspace.worktreePath),
      ...cleanup.retainedConversationWorktrees.map((entry) => entry.path),
      ...cleanup.conversationWorktrees.map((entry) => entry.rootPath),
      ...cleanup.integrations.flatMap(({ integration, attempts, closeIntegration }) => [closeIntegration ? integration.integrationPath : null, ...attempts.map((attempt) => attempt.worktreePath)]),
    ].filter((path): path is string => Boolean(path));
    cleanup.runtimeSessions = runtimeSessions.list({ projectId: conversation.projectId, archived: false }).filter((session) => cleanupRoots.some((root) => resolve(session.cwd) === resolve(root) || isPathInsideRoot(session.cwd, root)));
    cleanup.activeConversationCount = 0;
    cleanup.activeRuntimeSessionCount = cleanup.runtimeSessions.filter((session) => !runtimeSessionIsConfirmedTerminal(session)).length;
    cleanup.dirtyWorkspaces = collectDirtyWorkspaces(cleanup.workspaces, cleanup.conversationWorktrees);
    cleanup.dirtyWorkspaceCount = cleanup.dirtyWorkspaces.length;
    cleanup.integrationWorktreeCount = cleanup.integrations.length;
    cleanup.requiresConfirmation = cleanup.dirtyWorkspaceCount > 0 || cleanup.activeRuntimeSessionCount > 0 || cleanup.integrationWorktreeCount > 0;
    if (cleanup.requiresConfirmation && !confirmed)
      throw Object.assign(new Error('工作树包含未提交内容、合入现场或活动进程。确认归档后将停止相关进程并清理这些工作树；Git 分支会保留。'), {
        code: 'ZEUS_CONVERSATION_WORKTREE_CLEANUP_CONFIRMATION_REQUIRED',
        statusCode: 409,
        dirtyWorkspaces: cleanup.dirtyWorkspaces,
        dirtyWorkspaceCount: cleanup.dirtyWorkspaceCount,
        integrationWorktreeCount: cleanup.integrationWorktreeCount,
        activeRuntimeSessionCount: cleanup.activeRuntimeSessionCount,
      });
    return async (beforeExternalWrite) => {
      if (cleanup.workspaces.length || cleanup.integrations.length || cleanup.conversationWorktrees.length) beforeExternalWrite?.();
      await closeTaskResourcesForTerminalStatus(conversation.taskId, cleanup, beforeExternalWrite, conversation.id);
    };
  }

  function resolveTaskWorkspaceRequest(taskId: string, workspaceId: string): { task: ZeusTaskRecord; project: ZeusProjectRecord; workspace: ZeusTaskWorkspaceRecord } | { status: 404; error: { error: string; message: string } } {
    const task = tasks.getById(taskId);
    if (!task) return { status: 404, error: { error: 'ZEUS_TASK_NOT_FOUND', message: 'Task not found' } };
    const project = projects.getById(task.projectId);
    if (!project) return { status: 404, error: { error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' } };
    const workspace = taskWorkspaces.getById(workspaceId);
    if (!workspace || workspace.taskId !== task.id || workspace.projectId !== project.id) {
      return { status: 404, error: { error: 'ZEUS_TASK_WORKSPACE_NOT_FOUND', message: 'Task workspace not found' } };
    }
    return { task, project, workspace };
  }

  function resolveTaskIntegrationRequest(
    taskId: string,
    integrationId: string,
  ): { task: ZeusTaskRecord; project: ZeusProjectRecord; workspace: ZeusTaskWorkspaceRecord; integration: ZeusTaskIntegrationRecord } | { status: 404; error: { error: string; message: string } } {
    const task = tasks.getById(taskId);
    if (!task) return { status: 404, error: { error: 'ZEUS_TASK_NOT_FOUND', message: 'Task not found' } };
    const project = projects.getById(task.projectId);
    if (!project) return { status: 404, error: { error: 'ZEUS_PROJECT_NOT_FOUND', message: 'Project not found' } };
    const integration = taskIntegrations.getById(integrationId);
    if (!integration || integration.taskId !== task.id || integration.projectId !== project.id) {
      return { status: 404, error: { error: 'ZEUS_TASK_INTEGRATION_NOT_FOUND', message: 'Task integration not found' } };
    }
    const workspace = taskWorkspaces.getById(integration.workspaceId);
    if (!workspace) return { status: 404, error: { error: 'ZEUS_TASK_WORKSPACE_NOT_FOUND', message: 'Task workspace not found' } };
    return { task, project, workspace, integration };
  }

  async function prepareWorkspaceGitCommand(input: {
    commandType: WorkspaceGitCommandType;
    operationIdentity: string;
    projectId?: string;
    taskId?: string;
    repositoryId?: string;
    workspaceId?: string;
    integrationId?: string;
    value: Record<string, unknown>;
  }): Promise<PreparedWorkspaceGitCommand> {
    const opaque: WorkspaceGitPreparedOpaque = {};
    let resourceId = '';
    if (input.commandType === workspaceGitCommandTypes.workbenchAction || input.commandType === workspaceGitCommandTypes.taskPushRepositoryRefreshRemote) {
      const projectId = requireWorkspaceGitIdentity(input.projectId, 'projectId');
      const repositoryId = requireWorkspaceGitIdentity(input.repositoryId, 'repositoryId');
      const project = projects.getById(projectId);
      if (!project) workspaceGitReject(404, 'ZEUS_PROJECT_NOT_FOUND', 'Project not found');
      let parsedAction: ProjectGitAction | undefined;
      if (input.commandType === workspaceGitCommandTypes.workbenchAction) {
        try {
          parsedAction = parseProjectGitAction(input.value);
        } catch (error) {
          workspaceGitReject(400, taskGitErrorCode(error), error instanceof Error ? error.message : 'A supported Git action is required.');
        }
      }
      const repository =
        input.commandType === workspaceGitCommandTypes.workbenchAction && repositoryId.startsWith('conversation:')
          ? await resolveConversationWorkbenchActionRepository(project, repositoryId.slice('conversation:'.length), parsedAction!)
          : projectRepositories.getById(repositoryId);
      if (!repository || repository.projectId !== project.id) workspaceGitReject(404, 'ZEUS_PROJECT_REPOSITORY_NOT_FOUND', 'Project repository not found');
      opaque.projectId = project.id;
      opaque.repositoryId = repository.id;
      resourceId = `git_repository:${repository.id}`;
      if (input.commandType === workspaceGitCommandTypes.taskPushRepositoryRefreshRemote) {
        const taskId = requireWorkspaceGitIdentity(input.value.taskId, 'taskId');
        const task = tasks.getById(taskId);
        if (!task || task.projectId !== project.id) workspaceGitReject(404, 'ZEUS_TASK_NOT_FOUND', 'Task not found');
        opaque.taskId = task.id;
      }
    } else if (
      input.commandType === workspaceGitCommandTypes.taskRepositoryAttach ||
      input.commandType === workspaceGitCommandTypes.taskDetachedWorktreesCheckout ||
      input.commandType === workspaceGitCommandTypes.taskWorkspaceCommitAll ||
      input.commandType === workspaceGitCommandTypes.taskWorkspacePushAll
    ) {
      const taskId = requireWorkspaceGitIdentity(input.taskId, 'taskId');
      const task = tasks.getById(taskId);
      if (!task) workspaceGitReject(404, 'ZEUS_TASK_NOT_FOUND', 'Task not found');
      if (!projects.getById(task.projectId)) workspaceGitReject(404, 'ZEUS_PROJECT_NOT_FOUND', 'Project not found');
      opaque.taskId = task.id;
      resourceId = `task:${task.id}`;
    } else if (
      input.commandType === workspaceGitCommandTypes.taskWorkspaceCommit ||
      input.commandType === workspaceGitCommandTypes.taskWorkspacePush ||
      input.commandType === workspaceGitCommandTypes.taskWorkspaceStopSessions ||
      input.commandType === workspaceGitCommandTypes.taskWorkspaceReclaim ||
      input.commandType === workspaceGitCommandTypes.taskWorkspaceDiscard ||
      input.commandType === workspaceGitCommandTypes.taskWorkspaceIntegrate
    ) {
      const taskId = requireWorkspaceGitIdentity(input.taskId, 'taskId');
      const workspaceId = requireWorkspaceGitIdentity(input.workspaceId, 'workspaceId');
      const resolved = resolveTaskWorkspaceRequest(taskId, workspaceId);
      if ('error' in resolved) workspaceGitReject(resolved.status, resolved.error.error, resolved.error.message);
      opaque.taskId = resolved.task.id;
      opaque.workspaceId = resolved.workspace.id;
      resourceId = `task_workspace:${resolved.workspace.id}`;
    } else if (
      input.commandType === workspaceGitCommandTypes.taskIntegrationConflictAiSession ||
      input.commandType === workspaceGitCommandTypes.taskIntegrationConflictResolve ||
      input.commandType === workspaceGitCommandTypes.taskIntegrationFinalize ||
      input.commandType === workspaceGitCommandTypes.taskIntegrationPush
    ) {
      const taskId = requireWorkspaceGitIdentity(input.taskId, 'taskId');
      const integrationId = requireWorkspaceGitIdentity(input.integrationId, 'integrationId');
      const resolved = resolveTaskIntegrationRequest(taskId, integrationId);
      if ('error' in resolved) workspaceGitReject(resolved.status, resolved.error.error, resolved.error.message);
      opaque.taskId = resolved.task.id;
      opaque.integrationId = resolved.integration.id;
      resourceId = `task_integration:${resolved.integration.id}`;
    } else if (input.commandType === workspaceGitCommandTypes.projectSnapshotCreate || input.commandType === workspaceGitCommandTypes.projectPatchExport) {
      const projectId = requireWorkspaceGitIdentity(input.projectId, 'projectId');
      const project = projects.getById(projectId);
      if (!project) workspaceGitReject(404, 'ZEUS_PROJECT_NOT_FOUND', 'Project not found');
      opaque.projectId = project.id;
      resourceId = `git_repository:project:${project.id}`;
      if (input.commandType === workspaceGitCommandTypes.projectSnapshotCreate) {
        const taskId = requireWorkspaceGitIdentity(input.value.taskId, 'taskId');
        const task = tasks.getById(taskId);
        if (!task || task.projectId !== project.id) workspaceGitReject(404, 'ZEUS_TASK_NOT_FOUND', 'Task not found for this project');
        opaque.taskId = task.id;
      }
    } else {
      workspaceGitReject(400, 'ZEUS_WORKSPACE_GIT_COMMAND_INVALID', `Unsupported Workspace Git command: ${input.commandType}`);
    }
    const externalOperationId = `workspace_git_${createHash('sha256').update(`${input.commandType}\0${resourceId}\0${input.operationIdentity}`).digest('hex')}`;
    return { destinationId: 'workspace-git-command-application', resourceId, externalOperationId, opaque };
  }

  /** 单步入口和后台组合共用跨进程仓库锁。 */
  async function executeWorkspaceGitCommand(input: { commandType: WorkspaceGitCommandType; operationIdentity: string; prepared: PreparedWorkspaceGitCommand; value: Record<string, unknown> }): Promise<WorkspaceGitRouteExecution> {
    /** 只从准备阶段核验后的身份取得目录。 */
    const opaque = input.prepared.opaque as WorkspaceGitPreparedOpaque;
    const integration = opaque.integrationId ? taskIntegrations.getById(opaque.integrationId) : undefined;
    const workspace = opaque.workspaceId ? taskWorkspaces.getById(opaque.workspaceId) : integration ? taskWorkspaces.getById(integration.workspaceId) : undefined;
    if (input.commandType === workspaceGitCommandTypes.taskWorkspaceCommitAll || input.commandType === workspaceGitCommandTypes.taskWorkspacePushAll) {
      /** 批量写入前补齐中途加入的仓库，避免其他仓库已经写出才遇到断开的工作树。 */
      const task = requirePreparedTask(opaque);
      const project = projects.getById(task.projectId);
      if (!project) workspaceGitReject(404, 'ZEUS_PROJECT_NOT_FOUND', 'Project not found');
      const unavailable = await reconcileTaskRepositories(project, task.id, true);
      if (unavailable.length) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_UNAVAILABLE', `以下仓库不可用：${unavailable.map((repository) => repository.relativePath).join('、')}。`);
    }
    /** 游离工作树在发现目标后单独加锁，其他批量操作锁定其任务成员。 */
    const members = !workspace && opaque.taskId && !opaque.repositoryId && input.commandType !== workspaceGitCommandTypes.taskDetachedWorktreesCheckout ? taskWorkspaces.listByTask(opaque.taskId) : [];
    const paths = workspace ? [workspace.repositoryPath || projects.getById(workspace.projectId)!.localPath] : members.map((item) => item.repositoryPath || projects.getById(item.projectId)!.localPath);
    /** 固定顺序消除多仓批量操作之间的锁顺序差异。 */
    const ordered = [...new Set(paths)].sort();
    const executeLocked = (index: number): Promise<WorkspaceGitRouteExecution> => (index === ordered.length ? executeWorkspaceGitCommandUnlocked(input, members) : withGitRepositoryOperation(ordered[index]!, () => executeLocked(index + 1)));
    return executeLocked(0).catch((error) => {
      if ((error as { code?: string }).code === 'ZEUS_GIT_BUSY') workspaceGitReject(409, 'ZEUS_GIT_BUSY', (error as Error).message);
      throw error;
    });
  }

  async function executeWorkspaceGitCommandUnlocked(
    input: { commandType: WorkspaceGitCommandType; operationIdentity: string; prepared: PreparedWorkspaceGitCommand; value: Record<string, unknown> },
    members: ZeusTaskWorkspaceRecord[],
  ): Promise<WorkspaceGitRouteExecution> {
    const opaque = input.prepared.opaque as WorkspaceGitPreparedOpaque;
    switch (input.commandType) {
      case workspaceGitCommandTypes.deliveryRepositoryAction:
        return workspaceGitReject(400, 'ZEUS_GIT_DELIVERY_SCOPE_REQUIRED', '组合交付必须通过已接纳的运行执行。');
      case workspaceGitCommandTypes.taskRepositoryAttach:
        return executeTaskRepositoryAttach(opaque, input.value);
      case workspaceGitCommandTypes.taskDetachedWorktreesCheckout:
        return executeTaskDetachedWorktreesCheckout(opaque, input.value);
      case workspaceGitCommandTypes.workbenchAction:
        return executeWorkspaceGitWorkbenchAction(opaque, input.value);
      case workspaceGitCommandTypes.taskWorkspaceCommitAll:
        return executeWorkspaceGitCommitAll(opaque, input.value, members);
      case workspaceGitCommandTypes.taskWorkspacePushAll:
        return executeWorkspaceGitPushAll(opaque, members);
      case workspaceGitCommandTypes.taskWorkspaceCommit:
        return executeSingleTaskWorkspaceCommit(opaque, input.value);
      case workspaceGitCommandTypes.taskWorkspacePush:
        return executeSingleTaskWorkspacePush(opaque);
      case workspaceGitCommandTypes.taskWorkspaceStopSessions:
        return executeTaskWorkspaceStopSessions(opaque);
      case workspaceGitCommandTypes.taskWorkspaceReclaim:
        return executeTaskWorkspaceReclaim(opaque);
      case workspaceGitCommandTypes.taskWorkspaceDiscard:
        return executeTaskWorkspaceDiscard(opaque, input.value);
      case workspaceGitCommandTypes.taskWorkspaceIntegrate:
        return executeTaskWorkspaceIntegration(opaque, input.value, input.operationIdentity);
      case workspaceGitCommandTypes.taskIntegrationConflictAiSession:
        return executeTaskIntegrationConflictAiSession(opaque, input.value, input.operationIdentity);
      case workspaceGitCommandTypes.taskIntegrationConflictResolve:
        return executeTaskIntegrationConflictResolve(opaque, input.value);
      case workspaceGitCommandTypes.taskIntegrationFinalize:
        return executeTaskIntegrationFinalize(opaque);
      case workspaceGitCommandTypes.taskIntegrationPush:
        return executeTaskIntegrationPush(opaque);
      case workspaceGitCommandTypes.projectSnapshotCreate:
        return executeProjectGitSnapshotCommand(opaque);
      case workspaceGitCommandTypes.projectPatchExport:
        return executeProjectGitPatchCommand(opaque);
      case workspaceGitCommandTypes.taskPushRepositoryRefreshRemote:
        return executeTaskPushRepositoryRefreshRemoteCommand(opaque);
    }
  }

  function requireWorkspaceGitIdentity(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) workspaceGitReject(400, 'ZEUS_WORKSPACE_GIT_COMMAND_INVALID', `${field} is required`);
    return value.trim();
  }

  function workspaceGitReject(statusCode: number, code: string, message: string): never {
    throw Object.assign(new Error(message), {
      workspaceGitExplicitRejection: true as const,
      statusCode,
      payload: { error: code, message },
    }) satisfies WorkspaceGitExplicitRejection;
  }

  function isWorkspaceGitExplicitRejection(error: unknown): error is WorkspaceGitExplicitRejection {
    return Boolean(error) && typeof error === 'object' && (error as { workspaceGitExplicitRejection?: unknown }).workspaceGitExplicitRejection === true;
  }

  function sendWorkspaceGitCommandError(reply: FastifyReply, error: unknown): unknown {
    if (isWorkspaceGitExplicitRejection(error)) return reply.code(error.statusCode).send(error.payload);
    return sendNativeConversationApiError(reply, error);
  }

  function workspaceGitResponse(body: unknown, statusCode = 200, commitAccepted?: () => void): WorkspaceGitRouteExecution {
    return { response: { statusCode, body }, ...(commitAccepted ? { commitAccepted } : {}) };
  }

  function requirePreparedProject(opaque: WorkspaceGitPreparedOpaque): ZeusProjectRecord {
    const project = opaque.projectId ? projects.getById(opaque.projectId) : null;
    if (!project) workspaceGitReject(404, 'ZEUS_PROJECT_NOT_FOUND', 'Project not found');
    return project;
  }

  function requirePreparedTask(opaque: WorkspaceGitPreparedOpaque): ZeusTaskRecord {
    const task = opaque.taskId ? tasks.getById(opaque.taskId) : null;
    if (!task) workspaceGitReject(404, 'ZEUS_TASK_NOT_FOUND', 'Task not found');
    return task;
  }

  function requirePreparedWorkspace(opaque: WorkspaceGitPreparedOpaque) {
    const resolved = resolveTaskWorkspaceRequest(requireWorkspaceGitIdentity(opaque.taskId, 'taskId'), requireWorkspaceGitIdentity(opaque.workspaceId, 'workspaceId'));
    if ('error' in resolved) workspaceGitReject(resolved.status, resolved.error.error, resolved.error.message);
    return resolved;
  }

  function requirePreparedIntegration(opaque: WorkspaceGitPreparedOpaque) {
    const resolved = resolveTaskIntegrationRequest(requireWorkspaceGitIdentity(opaque.taskId, 'taskId'), requireWorkspaceGitIdentity(opaque.integrationId, 'integrationId'));
    if ('error' in resolved) workspaceGitReject(resolved.status, resolved.error.error, resolved.error.message);
    return resolved;
  }

  async function executeWorkspaceGitWorkbenchAction(opaque: WorkspaceGitPreparedOpaque, value: Record<string, unknown>): Promise<WorkspaceGitRouteExecution> {
    const project = requirePreparedProject(opaque);
    const action: ProjectGitAction = parseProjectGitAction(value);
    const repository = opaque.repositoryId?.startsWith('conversation:')
      ? await resolveConversationWorkbenchActionRepository(project, opaque.repositoryId.slice('conversation:'.length), action)
      : opaque.repositoryId
        ? projectRepositories.getById(opaque.repositoryId)
        : null;
    if (!repository || repository.projectId !== project.id) workspaceGitReject(404, 'ZEUS_PROJECT_REPOSITORY_NOT_FOUND', 'Project repository not found');
    const result = await executeProjectGitAction(repository.localPath, action);
    const snapshot =
      'recovered' in repository && repository.recovered
        ? {
            ...(await getProjectGitRepositorySnapshot(repository.localPath, false, undefined, true)),
            branch: repository.branchName,
            headSha: await getGitBranchHead(repository.localPath, repository.branchName),
            detached: false,
            clean: true,
            fileStatuses: [],
            conflictFiles: [],
            integrationState: null,
          }
        : await getProjectGitRepositorySnapshot(repository.localPath);
    return workspaceGitResponse({
      projectId: project.id,
      repositoryId: repository.id,
      repositoryName: repository.name,
      result,
      snapshot,
    });
  }

  async function executeWorkspaceGitCommitAll(opaque: WorkspaceGitPreparedOpaque, value: Record<string, unknown>, members: ZeusTaskWorkspaceRecord[]): Promise<WorkspaceGitRouteExecution> {
    const task = requirePreparedTask(opaque);
    const requestedMessage = value.message;
    if (requestedMessage !== undefined && typeof requestedMessage !== 'string') workspaceGitReject(400, 'ZEUS_GIT_COMMIT_MESSAGE_INVALID', 'message must be a string');
    const commitMessage =
      (typeof requestedMessage === 'string' ? requestedMessage.trim() : '') ||
      buildTaskCommitMessageSuggestion({
        taskType: task.taskType,
        taskCode: task.taskCode,
        taskTitle: task.title,
      });
    const operationResults = await mapTaskRepositoriesWithConcurrency(members, async (workspace) => {
      const base = { workspaceId: workspace.id, repositoryName: workspace.repositoryName, repositoryRelativePath: workspace.repositoryRelativePath };
      if (!workspace.worktreePath || workspace.state === 'discarded' || workspace.state === 'reclaimed') {
        return { publicResult: { ...base, status: 'skipped' as const, message: '任务工作区已关闭或不可用。' } };
      }
      const review = await readTaskWorkspaceReview(workspace);
      if (review.clean) return { publicResult: { ...base, status: 'skipped' as const, message: '工作区没有可提交的变化。' } };
      const selectedPaths = [...new Set([...review.stagedFiles, ...review.unstagedFiles, ...review.untrackedFiles].map((file) => file.path))];
      /** 逐仓保留明确拒绝，不能让一个冲突仓库掩盖其他仓库已成功的提交。 */
      const result = await commitTaskWorkspace({
        cwd: workspace.worktreePath,
        repositoryPath: workspace.repositoryPath,
        expectedBranch: workspace.branchName,
        nestedPaths: taskWorkspaceNestedPaths(workspace),
        ignoredPaths: taskWorkspaceIgnoredPaths(workspace),
        message: commitMessage,
        selectedPaths,
      }).catch((error: unknown) => {
        if (isTaskCommitPreflightRejection(error)) return { rejection: error instanceof Error ? error.message : '提交前检查未通过。' };
        throw error;
      });
      if ('rejection' in result) return { publicResult: { ...base, status: 'failed' as const, message: result.rejection } };
      return { publicResult: { ...base, status: 'succeeded' as const, message: '已提交。', headSha: result.headSha }, result, selectedPaths };
    });
    const items: BatchTaskWorkspaceResult[] = operationResults.map((operation) => operation.publicResult);
    return workspaceGitResponse({ taskId: task.id, items, summary: summarizeBatchTaskWorkspaceResults(items) }, 200, () => {
      for (const operation of operationResults) {
        if (operation.publicResult.status !== 'succeeded' || !operation.result) continue;
        const workspace = taskWorkspaces.getById(operation.publicResult.workspaceId);
        if (!workspace) continue;
        taskWorkspaces.update(workspace.id, { headSha: operation.result.headSha, state: 'ready', lastError: null });
        recordTaskEvent({ taskId: task.id, eventType: 'task.git_workspace.committed', title: '任务分支已提交', payload: { workspaceId: workspace.id, branchName: workspace.branchName, batch: true, ...operation.result } });
        appendAuditLog({
          actorType: 'local_api',
          action: 'task.git_workspace.commit',
          resourceType: 'task_workspace',
          resourceId: workspace.id,
          payload: { taskId: task.id, projectId: task.projectId, branchName: workspace.branchName, batch: true, selectedPaths: operation.selectedPaths, ...operation.result },
          createdAt: new Date().toISOString(),
        });
      }
    });
  }

  async function executeWorkspaceGitPushAll(opaque: WorkspaceGitPreparedOpaque, members: ZeusTaskWorkspaceRecord[]): Promise<WorkspaceGitRouteExecution> {
    const task = requirePreparedTask(opaque);
    const operationResults = await mapTaskRepositoriesWithConcurrency(members, async (workspace) => {
      const base = { workspaceId: workspace.id, repositoryName: workspace.repositoryName, repositoryRelativePath: workspace.repositoryRelativePath };
      if (!workspace.worktreePath || workspace.state === 'discarded' || workspace.state === 'reclaimed') {
        return { publicResult: { ...base, status: 'skipped' as const, message: '任务工作区已关闭或不可用。' } };
      }
      if (!workspace.remoteName) return { publicResult: { ...base, status: 'skipped' as const, message: '仓库没有可用远端。' } };
      const result = await pushTaskWorkspace({ cwd: workspace.worktreePath, ignoredPaths: taskWorkspaceIgnoredPaths(workspace), remoteName: workspace.remoteName, remoteBranch: workspace.remoteBranch });
      return { publicResult: { ...base, status: 'succeeded' as const, message: '已推送并校验远端提交。', headSha: result.headSha }, result };
    });
    const items: BatchTaskWorkspaceResult[] = operationResults.map((operation) => operation.publicResult);
    return workspaceGitResponse({ taskId: task.id, items, summary: summarizeBatchTaskWorkspaceResults(items) }, 200, () => {
      for (const operation of operationResults) {
        if (operation.publicResult.status !== 'succeeded' || !operation.result) continue;
        const workspace = taskWorkspaces.getById(operation.publicResult.workspaceId);
        if (!workspace) continue;
        taskWorkspaces.update(workspace.id, { headSha: operation.result.headSha, state: 'ready', lastError: null });
        recordTaskEvent({ taskId: task.id, eventType: 'task.git_workspace.pushed', title: '任务分支已推送', payload: { workspaceId: workspace.id, branchName: workspace.branchName, batch: true, ...operation.result } });
        appendAuditLog({
          actorType: 'local_api',
          action: 'task.git_workspace.push',
          resourceType: 'task_workspace',
          resourceId: workspace.id,
          payload: { taskId: task.id, projectId: task.projectId, branchName: workspace.branchName, batch: true, ...operation.result },
          createdAt: new Date().toISOString(),
        });
      }
    });
  }

  /** 仅识别共享提交实现中保证发生在格式化和 Git 写入之前的拒绝。 */
  function isTaskCommitPreflightRejection(error: unknown): boolean {
    return ['ZEUS_TASK_COMMIT_SELECTION_CHANGED', 'ZEUS_TASK_WORKSPACE_CONFLICTED'].includes(taskGitErrorCode(error));
  }

  async function executeSingleTaskWorkspaceCommit(opaque: WorkspaceGitPreparedOpaque, value: Record<string, unknown>): Promise<WorkspaceGitRouteExecution> {
    const { task, workspace } = requirePreparedWorkspace(opaque);
    if (!workspace.worktreePath) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_UNAVAILABLE', 'Task worktree is not available.');
    if (value.message !== undefined && typeof value.message !== 'string') workspaceGitReject(400, 'ZEUS_GIT_COMMIT_MESSAGE_INVALID', 'message must be a string');
    if (value.selectedPaths !== undefined && (!Array.isArray(value.selectedPaths) || !value.selectedPaths.every((path) => typeof path === 'string'))) {
      workspaceGitReject(400, 'ZEUS_GIT_PATH_INVALID', 'selectedPaths must be an array of strings');
    }
    const selectedPaths = (value.selectedPaths as string[] | undefined) ?? [];
    const result = await commitTaskWorkspace({
      cwd: workspace.worktreePath,
      repositoryPath: workspace.repositoryPath,
      expectedBranch: workspace.branchName,
      nestedPaths: taskWorkspaceNestedPaths(workspace),
      ignoredPaths: taskWorkspaceIgnoredPaths(workspace),
      message: (typeof value.message === 'string' ? value.message.trim() : '') || buildTaskCommitMessageSuggestion({ taskType: task.taskType, taskCode: task.taskCode, taskTitle: task.title }),
      selectedPaths,
    }).catch((error: unknown) => {
      // 这两个错误只在共享提交入口的格式化和 Git 写入前产生；写入后的失败仍保留结果未知保护。
      if (isTaskCommitPreflightRejection(error)) {
        workspaceGitReject(409, taskGitErrorCode(error), error instanceof Error ? error.message : '提交前检查未通过，请刷新代码交付页。');
      }
      throw error;
    });
    const review = await readTaskWorkspaceReview(workspace);
    return workspaceGitResponse({ workspace: { ...workspace, headSha: result.headSha, state: 'ready', lastError: null }, result, review }, 200, () => {
      taskWorkspaces.update(workspace.id, { headSha: result.headSha, state: 'ready', lastError: null });
      recordTaskEvent({ taskId: task.id, eventType: 'task.git_workspace.committed', title: '任务分支已提交', payload: { workspaceId: workspace.id, branchName: workspace.branchName, ...result } });
      appendAuditLog({
        actorType: 'local_api',
        action: 'task.git_workspace.commit',
        resourceType: 'task_workspace',
        resourceId: workspace.id,
        payload: { taskId: task.id, projectId: task.projectId, branchName: workspace.branchName, selectedPaths, ...result },
        createdAt: new Date().toISOString(),
      });
    });
  }

  async function executeSingleTaskWorkspacePush(opaque: WorkspaceGitPreparedOpaque): Promise<WorkspaceGitRouteExecution> {
    const { task, workspace } = requirePreparedWorkspace(opaque);
    if (!workspace.worktreePath) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_UNAVAILABLE', 'Task worktree is not available.');
    if (!workspace.remoteName) workspaceGitReject(409, 'ZEUS_TASK_GIT_REMOTE_UNAVAILABLE', 'This repository has no Git remote. Configure a remote before pushing.');
    const result = await pushTaskWorkspace({ cwd: workspace.worktreePath, ignoredPaths: taskWorkspaceIgnoredPaths(workspace), remoteName: workspace.remoteName, remoteBranch: workspace.remoteBranch });
    const review = await readTaskWorkspaceReview(workspace);
    return workspaceGitResponse({ workspace: { ...workspace, headSha: result.headSha, state: 'ready', lastError: null }, result, review }, 200, () => {
      taskWorkspaces.update(workspace.id, { headSha: result.headSha, state: 'ready', lastError: null });
      recordTaskEvent({ taskId: task.id, eventType: 'task.git_workspace.pushed', title: '任务分支已推送', payload: { workspaceId: workspace.id, branchName: workspace.branchName, ...result } });
      appendAuditLog({
        actorType: 'local_api',
        action: 'task.git_workspace.push',
        resourceType: 'task_workspace',
        resourceId: workspace.id,
        payload: { taskId: task.id, projectId: task.projectId, branchName: workspace.branchName, ...result },
        createdAt: new Date().toISOString(),
      });
    });
  }

  async function executeTaskWorkspaceStopSessions(opaque: WorkspaceGitPreparedOpaque): Promise<WorkspaceGitRouteExecution> {
    const { task, workspace } = requirePreparedWorkspace(opaque);
    let interrupted = 0;
    const cancellableSubmissionIds: string[] = [];
    for (const conversation of listTaskWorkspaceConversations(workspace)) {
      const activeTurn = [...conversationTurns.listByConversation(conversation.id)].reverse().find((turn) => (turn.status === 'running' || turn.status === 'waiting' || turn.status === 'dispatching') && turn.providerTurnId);
      if (activeTurn?.providerTurnId) {
        await codexNativeCoordinator.interruptTurn({ conversationId: conversation.id, providerTurnId: activeTurn.providerTurnId });
        interrupted += 1;
      }
      for (const submission of conversationSubmissions.listReorderableByConversation(conversation.id)) cancellableSubmissionIds.push(submission.id);
    }
    return workspaceGitResponse({ workspaceId: workspace.id, interrupted, cancelled: cancellableSubmissionIds.length }, 200, () => {
      const resolvedAt = new Date().toISOString();
      for (const submissionId of cancellableSubmissionIds) conversationSubmissions.updateStatus(submissionId, 'cancelled', { resolvedAt });
      recordTaskEvent({ taskId: task.id, eventType: 'task.git_workspace.sessions_stopped', title: '任务分支上的活动会话已停止', payload: { workspaceId: workspace.id, interrupted, cancelled: cancellableSubmissionIds.length } });
    });
  }

  /** 同一环境补入期间拒绝另一次挂接；结果不明时保留锁直到重启核对。 */
  const attachingEnvironments = new Set<string>();

  /** 同一环境的并发 Git 查询共用一次磁盘发现。 */
  const discoveringTaskRepositories = new Map<string, Promise<UnavailableTaskRepository[]>>();
  /** 只读索引复用的短期任务目录发现缓存（毫秒），写操作会强制重扫。 */
  const reconciledTaskRepositoriesCacheTtlMs = 10_000;
  // ponytail: 10s 短 TTL 避免预热后立即打开重复全深度遍历任务工作树；写前强检传 force=true。
  const reconciledTaskRepositoriesCache = new Map<string, { rootPath: string; unavailable: UnavailableTaskRepository[]; expiresAt: number }>();

  /** 只登记 Git 已识别的任务工作树，目录和索引继续由原 checkout 持有。 */
  async function reconcileTaskRepositories(project: ZeusProjectRecord, taskId: string, force = false, selectedEnvironment?: ZeusTaskEnvironmentRecord): Promise<UnavailableTaskRepository[]> {
    const unavailable = await mapTaskRepositoriesWithConcurrency(selectedEnvironment ? [selectedEnvironment] : taskEnvironments.listByTask(taskId), async (environment) => {
      if (environment.projectId !== project.id || environment.state !== 'ready' || !environment.rootPath || attachingEnvironments.has(environment.id)) return [];
      if (force) reconciledTaskRepositoriesCache.delete(environment.id);
      else {
        const cached = reconciledTaskRepositoriesCache.get(environment.id);
        const members = cached && cached.rootPath === environment.rootPath && cached.expiresAt > Date.now() ? taskWorkspaces.listByEnvironment(environment.id) : null;
        if (cached && members && existsSync(environment.rootPath) && members.every((member) => member.state !== 'ready' || !member.worktreePath || existsSync(join(member.worktreePath, '.git')))) {
          return cached.unavailable;
        }
      }
      /** 手动创建与并发读到的同一批仓库最终共用一份工作区记录。 */
      const previous = discoveringTaskRepositories.get(environment.id);
      if (previous) return previous;
      const pending = discoverExistingTaskRepositories(project, environment, environment.rootPath)
        .then((result) => {
          reconciledTaskRepositoriesCache.set(environment.id, { rootPath: environment.rootPath!, unavailable: result, expiresAt: Date.now() + reconciledTaskRepositoriesCacheTtlMs });
          return result;
        })
        .finally(() => discoveringTaskRepositories.delete(environment.id));
      discoveringTaskRepositories.set(environment.id, pending);
      return pending;
    });
    return unavailable.flatMap((entries) => entries.sort((left, right) => left.relativePath.localeCompare(right.relativePath)));
  }

  /** 磁盘证据准备完毕后一次写入任务成员，不修改项目仓库清单。 */
  async function discoverExistingTaskRepositories(project: ZeusProjectRecord, environment: ZeusTaskEnvironmentRecord, rootPath: string): Promise<UnavailableTaskRepository[]> {
    const members = taskWorkspaces.listByEnvironment(environment.id);
    if (!members.some((member) => member.kind === 'task' && member.state === 'ready' && member.worktreePath)) return [];
    if (!existsSync(rootPath)) return members.filter((member) => member.state === 'ready' && member.worktreePath).map((member) => ({ environmentId: environment.id, relativePath: member.repositoryRelativePath, workspaceId: member.id }));
    const root = await realpath(rootPath);
    /** 任务根来自持久记录，并沿用手动补入的隔离目录边界。 */
    const container = join(dirname(project.localPath), '.zeus-worktrees');
    if (!existsSync(container)) return [];
    const containerRoot = await realpath(container);
    if (root === containerRoot || !isPathInsideRoot(root, containerRoot)) return [];
    /** 按实际工作树目录关联登记项，同名仓库和不同环境各自保留身份。 */
    const knownPaths = new Map<string, ZeusTaskWorkspaceRecord>();
    await Promise.all(
      members.map(async (member) => {
        const path = member.worktreePath;
        if (path) knownPaths.set(await realpath(path).catch(() => resolve(path)), member);
      }),
    );
    /** 失效路径仅属于本次读取，不改变工作树登记；恢复关联后下次扫描即可继续。 */
    const unavailable: UnavailableTaskRepository[] = [];
    /** 已登记与中途加入的仓库共用失效路径，后者在身份可核实之前没有工作区 ID。 */
    function markUnavailable(relativePath: string, reason?: UnavailableTaskRepository['reason']): null {
      unavailable.push({ environmentId: environment.id, relativePath, workspaceId: knownPaths.get(resolve(root, relativePath))?.id, reason });
      return null;
    }
    const discovered = await discoverTaskRepositoryRoots(root, markUnavailable);
    const discoveredPaths = new Set(discovered.map((entry) => entry.localPath));
    for (const [path, member] of knownPaths) {
      /** 整个目录或 .git 已移走时，扫描不会遇到指针，但原工作树仍需在列表中显示。 */
      if (member.state === 'ready' && !discoveredPaths.has(path) && !existsSync(join(path, '.git'))) {
        unavailable.push({ environmentId: environment.id, relativePath: member.repositoryRelativePath, workspaceId: member.id });
      }
    }
    const roots = discovered.filter((entry) => !knownPaths.has(entry.localPath));
    if (!roots.length) return unavailable;
    const projectMembers = projectRepositories.listByProject(project.id);
    const candidates = await mapTaskRepositoriesWithConcurrency(roots, async (entry) => {
      const context = await getGitRepositoryContext(entry.localPath);
      /** 目录本身必须是有效的 Git 仓库根；游离 HEAD 在完成登记与原仓校验后单独归类。 */
      if (!context.isRepository || (await realpath(context.topLevel)) !== entry.localPath) return markUnavailable(entry.relativePath, 'branch_unavailable');
      if (!(await hasRegisteredTaskWorktree(context.worktrees, entry.localPath, context))) return markUnavailable(entry.relativePath, 'worktree_unregistered');
      const primary = context.worktrees[0];
      /** 普通 Git 仓库以自己为原仓；只有同一 Git 公共目录中的工作树才允许指向外部原仓。 */
      const repositoryPath = primary && !primary.bare ? await realpath(primary.path).catch(() => entry.localPath) : entry.localPath;
      const commonDirectory = await getGitCommonDirectory(entry.localPath);
      if (repositoryPath !== entry.localPath && (await getGitCommonDirectory(repositoryPath)) !== commonDirectory) return markUnavailable(entry.relativePath, 'source_mismatch');
      if (context.detached) return markUnavailable(entry.relativePath, 'detached_head');
      const [recordedSource, creation] = await Promise.all([readGitBranchSource(entry.localPath, context.branch), context.headSha ? readGitBranchCreation(entry.localPath, context.branch) : Promise.resolve(null)]);
      /** 明确的本地分支引用可以复用；HEAD 和提交号只证明创建起点。 */
      const sourceRef = recordedSource ?? creation?.sourceRef ?? '';
      const localSource = sourceRef.replace(/^refs\/heads\//u, '');
      const sourceIsCommit = !recordedSource && /^[a-f0-9]{4,64}$/iu.test(sourceRef);
      const sourceBranch = !sourceIsCommit && localSource !== 'HEAD' && localSource !== context.branch && context.localBranches.includes(localSource) ? localSource : '';
      const recordedBase = recordedSource && context.headSha ? await readGitBranchSourceHead(entry.localPath, context.branch) : creation?.headSha;
      const sourceHeadSha = recordedBase ?? (sourceBranch && context.headSha ? (await getTaskBranchDiffRange(entry.localPath, sourceBranch, context.branch)).mergeBaseSha : '');
      const repositoryId = projectMembers.find((repository) => resolve(repository.localPath) === repositoryPath)?.id;
      return {
        id: `task_workspace_${createHash('sha256').update(`${environment.id}\0${commonDirectory}`).digest('hex').slice(0, 24)}`,
        projectId: project.id,
        taskId: environment.taskId,
        environmentId: environment.id,
        repositoryId,
        repositoryPath,
        repositoryRelativePath: entry.relativePath,
        repositoryName: entry.name,
        worktreePath: entry.localPath,
        branchName: context.branch,
        sourceBranch,
        sourceHeadSha,
        headSha: context.headSha,
        remoteName: context.remotes.includes('origin') ? 'origin' : (context.remotes[0] ?? ''),
      };
    });
    db.commitCriticalFactSync(() => {
      /** 读取期间环境关闭或手动补入开始时，下一次查询再核对。 */
      const current = taskEnvironments.getById(environment.id);
      if (current?.state !== 'ready' || current.rootPath !== rootPath || attachingEnvironments.has(environment.id)) return;
      const registered = taskWorkspaces.listByEnvironment(environment.id);
      /** 只有新增成员需要通知摘要订阅重新绑定工作树。 */
      let added = false;
      for (const candidate of candidates) {
        if (!candidate) continue;
        if (registered.some((member) => member.id === candidate.id || member.repositoryPath === candidate.repositoryPath || member.worktreePath === candidate.worktreePath)) continue;
        if (candidate.repositoryId && taskWorkspaces.getByRepositoryBranch(candidate.repositoryId, candidate.branchName)) continue;
        const workspace = taskWorkspaces.create(candidate);
        added = true;
        recordTaskEvent({
          taskId: workspace.taskId,
          eventType: 'task.git_workspace.repository_attached',
          title: `已发现任务仓库：${workspace.repositoryName}`,
          payload: { workspaceId: workspace.id, environmentId: environment.id, repositoryId: workspace.repositoryId, worktreePath: workspace.worktreePath, sourceBranch: workspace.sourceBranch },
        });
      }
      if (added) db.afterCommit(() => publishRealtimeEvent('task.git_delivery.changed', { taskId: environment.taskId, projectId: project.id }));
    });
    return unavailable;
  }

  /** 核对当前目录是否在 Git 工作树清单中登记且检出状态匹配（兼容游离 HEAD）。 */
  async function hasRegisteredTaskWorktree(worktrees: GitWorktreeEntry[], localPath: string, context: Pick<GitRepositoryContext, 'branch' | 'detached'>): Promise<boolean> {
    for (const worktree of worktrees) {
      if (worktree.prunable) continue;
      if (context.detached ? !worktree.detached : worktree.branch !== context.branch) continue;
      if ((await realpath(worktree.path).catch(() => '')) === localPath) return true;
    }
    return false;
  }

  /** 将任务隔离目录内已登记但处于游离 HEAD 的工作树统一切到当前任务分支，保留全部未提交改动。 */
  async function executeTaskDetachedWorktreesCheckout(opaque: WorkspaceGitPreparedOpaque, value: Record<string, unknown>): Promise<WorkspaceGitRouteExecution> {
    const task = requirePreparedTask(opaque);
    const project = projects.getById(task.projectId)!;
    const environmentId = requireWorkspaceGitIdentity(value.environmentId, 'environmentId');
    const environment = taskEnvironments.getById(environmentId);
    if (!environment || environment.taskId !== task.id || environment.projectId !== project.id || !environment.rootPath || environment.state !== 'ready')
      workspaceGitReject(409, 'ZEUS_TASK_ENVIRONMENT_INVALID', '只能在当前任务可用的隔离环境中切出任务分支。');
    assertTaskEnvironmentWritable(environment);
    if (attachingEnvironments.has(environment.id)) workspaceGitReject(409, 'ZEUS_TASK_ENVIRONMENT_BUSY', '任务环境正在执行仓库变更，请稍后再试。');
    if (!existsSync(environment.rootPath)) workspaceGitReject(409, 'ZEUS_TASK_ENVIRONMENT_INVALID', '当前任务目录不存在，无法切出任务分支。');
    const members = taskWorkspaces.listByEnvironment(environment.id);
    /** 沿用当前环境的正常任务分支，不把冲突处理分支当成目标分支。 */
    const branchName = members.find((member) => member.kind !== 'conflict' && member.state !== 'discarded')?.branchName;
    if (!branchName) workspaceGitReject(409, 'ZEUS_TASK_ENVIRONMENT_INVALID', '当前环境没有可沿用的任务分支。');
    const container = join(dirname(project.localPath), '.zeus-worktrees');
    if (!existsSync(container)) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_PATH_INVALID', '任务隔离根目录不存在。');
    attachingEnvironments.add(environment.id);
    const switched: string[] = [];
    try {
      const [root, containerRoot] = await Promise.all([realpath(environment.rootPath), realpath(container)]);
      if (root === containerRoot || !isPathInsideRoot(root, containerRoot)) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_PATH_INVALID', '目标目录不在当前项目的任务隔离目录内。');
      const knownPaths = new Set<string>();
      await Promise.all(
        members.map(async (member) => {
          if (member.worktreePath) knownPaths.add(await realpath(member.worktreePath).catch(() => resolve(member.worktreePath!)));
        }),
      );
      const discovered = await discoverTaskRepositoryRoots(root, () => {});
      const roots = discovered.filter((entry) => !knownPaths.has(entry.localPath));
      const inspected = await mapTaskRepositoriesWithConcurrency(roots, async (entry) => {
        const context = await getGitRepositoryContext(entry.localPath);
        if (!context.isRepository || !context.detached || (await realpath(context.topLevel)) !== entry.localPath) return null;
        if (!(await hasRegisteredTaskWorktree(context.worktrees, entry.localPath, context))) return null;
        const primary = context.worktrees[0];
        const repositoryPath = primary && !primary.bare ? await realpath(primary.path).catch(() => entry.localPath) : entry.localPath;
        const commonDirectory = await getGitCommonDirectory(entry.localPath);
        if (repositoryPath !== entry.localPath && (await getGitCommonDirectory(repositoryPath).catch(() => '')) !== commonDirectory) return null;
        const status = await getGitStatus(entry.localPath);
        return { entry, context, repositoryPath, conflictCount: status.conflictFiles.length };
      });
      const targets = inspected.filter((item): item is NonNullable<typeof item> => item !== null);
      if (targets.length) {
        /** 写入前一次性预检全部游离工作树，避免中途失败留下半切换状态。 */
        const unborn = targets.filter((item) => !item.context.headSha).map((item) => item.entry.relativePath);
        if (unborn.length) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_UNAVAILABLE', `以下游离工作树缺少提交起点：${unborn.join('、')}。`);
        const existingBranches = targets.filter((item) => item.context.localBranches.includes(branchName)).map((item) => item.entry.relativePath);
        if (existingBranches.length) workspaceGitReject(409, 'ZEUS_TASK_BRANCH_ALREADY_EXISTS', `以下仓库已存在同名本地分支 ${branchName}：${existingBranches.join('、')}，请先核对其归属。`);
        const conflicted = targets.filter((item) => item.conflictCount > 0).map((item) => item.entry.relativePath);
        if (conflicted.length) workspaceGitReject(409, 'ZEUS_GIT_CHECKOUT_CONFLICTED', `以下游离工作树存在未解决冲突：${conflicted.join('、')}，请先处理后再切出任务分支。`);

        /** 按固定顺序锁定本次切分支的原仓，其他环境的历史目录不参与操作。 */
        const repositoryPaths = [...new Set(targets.map((item) => item.repositoryPath))].sort();
        const runCheckout = async (index: number): Promise<void> => {
          if (index < repositoryPaths.length) {
            await withGitRepositoryOperation(repositoryPaths[index]!, () => runCheckout(index + 1));
            return;
          }
          for (const target of targets) {
            await createTaskBranchAtDetachedWorktree(target.entry.localPath, branchName);
            switched.push(target.entry.relativePath);
          }
        };
        await runCheckout(0);
      }
    } catch (error) {
      /** Git 未能启动且尚无仓库完成切换，能确认本次没有切出分支。 */
      const failure = error as NodeJS.ErrnoException;
      if (!switched.length && failure?.code === 'ENOENT' && failure.syscall === 'spawn git') workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_UNAVAILABLE', '无法在任务工作树启动 Git，请检查 Git 和仓库目录是否可用。');
      throw error;
    } finally {
      attachingEnvironments.delete(environment.id);
    }
    /** 释放环境锁后立即重新核对并纳管新切出的工作树，同步推送实时变更事件。 */
    await reconcileTaskRepositories(project, task.id, true, environment);
    return workspaceGitResponse({ branchName, switched });
  }

  /** 使用既有耐久 Git 命令边界补入仓库，原目录与任务目录各自保留真实内容。 */
  async function executeTaskRepositoryAttach(opaque: WorkspaceGitPreparedOpaque, value: Record<string, unknown>): Promise<WorkspaceGitRouteExecution> {
    /** 所有身份只从当前任务及其项目仓库清单解析。 */
    const task = requirePreparedTask(opaque);
    /** 任务所属项目决定仓库的允许范围。 */
    const project = projects.getById(task.projectId)!;
    /** 客户端只提交已登记环境身份。 */
    const environmentId = requireWorkspaceGitIdentity(value.environmentId, 'environmentId');
    /** 客户端只提交已登记仓库身份。 */
    const repositoryId = requireWorkspaceGitIdentity(value.repositoryId, 'repositoryId');
    /** 从持久记录确认环境归属与状态。 */
    const environment = taskEnvironments.getById(environmentId);
    /** 从项目清单解析真实来源目录。 */
    const repository = projectRepositories.getById(repositoryId);
    if (!environment || environment.taskId !== task.id || environment.projectId !== project.id || !environment.rootPath || environment.state !== 'ready')
      workspaceGitReject(409, 'ZEUS_TASK_ENVIRONMENT_INVALID', '只能向当前任务可用的隔离环境补入仓库。');
    if (!repository || repository.projectId !== project.id || !isPathInsideRoot(repository.localPath, project.localPath)) workspaceGitReject(404, 'ZEUS_PROJECT_REPOSITORY_NOT_FOUND', '项目仓库不存在或路径已变化。');
    assertTaskEnvironmentWritable(environment);
    if (attachingEnvironments.has(environment.id)) workspaceGitReject(409, 'ZEUS_TASK_ENVIRONMENT_BUSY', '任务仓库正在补入，或上次补入结果尚待核对。');
    /** 已登记的同一真实仓库不重复创建分支。 */
    const members = taskWorkspaces.listByEnvironment(environment.id);
    if (!missingTaskRepositories([repository], members).length) return workspaceGitResponse({ workspace: members.find((member) => resolve(member.repositoryPath) === resolve(repository.localPath)) });
    /** 同一环境沿用现有开发线；不把冲突分支当成普通任务分支。 */
    const branchName = members.find((member) => member.kind !== 'conflict' && member.state !== 'discarded')?.branchName;
    if (!branchName) workspaceGitReject(409, 'ZEUS_TASK_ENVIRONMENT_INVALID', '当前环境没有可继续的任务分支。');
    attachingEnvironments.add(environment.id);
    /** Git 写出后不自动重试或删除目录，交由耐久命令保留未知结果。 */
    let writeStarted = false;
    try {
      /** 来源只接受项目内真实仓库；当前 unborn 命名分支同样可以补入任务环境。 */
      const context = await getGitRepositoryContext(repository.localPath);
      if (!context.isRepository || context.detached || !context.branch || (await realpath(context.topLevel)) !== (await realpath(repository.localPath)))
        workspaceGitReject(409, 'ZEUS_PROJECT_REPOSITORY_UNAVAILABLE', '仓库需要检出一个本地命名分支。');
      /** 环境根与最近存在的父目录均复验，拒绝通过符号链接写入原项目或其他任务。 */
      const root = await realpath(environment.rootPath);
      /** 任务目录必须位于项目约定的隔离根内。 */
      const container = await realpath(join(dirname(project.localPath), '.zeus-worktrees'));
      /** 按项目相对布局定位新增任务工作目录。 */
      const target = resolve(root, repository.relativePath);
      if (!isPathInsideRoot(root, container) || (target !== root && !isPathInsideRoot(target, root))) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_PATH_INVALID', '新增仓库必须位于当前隔离环境内部。');
      /** 逐级检查最近存在的父目录，防止穿过外部链接。 */
      let parent = target === root ? root : dirname(target);
      while (!existsSync(parent) && parent !== root) parent = dirname(parent);
      if (!isPathInsideRoot(await realpath(parent), root) && (await realpath(parent)) !== root) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_PATH_INVALID', '仓库父目录指向当前任务以外的位置。');
      /** 只允许把原仓库的镜像链接替换为隔离目录，其他链接一律拒绝。 */
      const entry = await lstat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      /** 保留原链接目标，失败且目标空缺时可恢复链接。 */
      const originalLink = entry?.isSymbolicLink() ? await readlink(target) : null;
      if (originalLink !== null && (await realpath(target)) !== (await realpath(repository.localPath))) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_PATH_OCCUPIED', '该目录链接到其他位置，不能补入仓库。');
      if (context.localBranches.includes(branchName)) workspaceGitReject(409, 'ZEUS_TASK_BRANCH_ALREADY_EXISTS', '新增仓库已有同名任务分支，请先核对其归属和上次补入结果。');
      /** 环境与仓库共同决定稳定身份，与有无远端无关。 */
      const workspaceId = `task_workspace_${createHash('sha256').update(`${environment.id}\0${repository.id}`).digest('hex').slice(0, 24)}`;
      writeStarted = true;
      if (originalLink !== null) await unlink(target);
      /** 既有普通目录原地挂接；新目录复用已有的本机修改复制能力。 */
      const prepared = await prepareTaskWorktree({
        repositoryPath: repository.localPath,
        repositoryContext: context,
        projectSlug: project.slug,
        taskCode: task.taskCode,
        taskTitle: task.title,
        workspaceId,
        branchName: branchName,
        branchPrefix: null,
        sourceRef: context.branch,
        sourceKind: 'local',
        sourceBranch: context.branch,
        existingBranch: false,
        worktreePath: target,
        adoptUnregisteredDirectory: {
          nestedPaths: members.filter((member) => member.worktreePath && resolve(member.worktreePath) !== target && isPathInsideRoot(member.worktreePath, target)).map((member) => relative(target, member.worktreePath!)),
        },
        includeLocalChanges: !entry || originalLink !== null,
        ignoredPaths: projectRepositoryIgnoredPaths(project.id, repository.id, repository.localPath),
      }).catch(async (error: unknown) => {
        // 挂接失败只在目标仍为空缺时恢复原链接，绝不覆盖已产生的代码或 Git 现场。
        if (originalLink !== null && !existsSync(target)) await symlink(originalLink, target, 'dir');
        throw error;
      });
      /** 文件操作完成后，业务成员与命令成功凭证在同一事务保存。 */
      const workspace = {
        id: workspaceId,
        projectId: project.id,
        taskId: task.id,
        environmentId: environment.id,
        repositoryId: repository.id,
        repositoryName: repository.name,
        repositoryRelativePath: repository.relativePath,
        repositoryPath: repository.localPath,
        branchName: prepared.branchName,
        sourceBranch: prepared.sourceBranch,
        sourceHeadSha: prepared.sourceHeadSha,
        remoteName: context.remotes.includes('origin') ? 'origin' : (context.remotes[0] ?? ''),
        remoteBranch: prepared.branchName,
        worktreePath: prepared.worktreePath,
        headSha: prepared.headSha,
        state: 'ready' as const,
      };
      return workspaceGitResponse({ workspace }, 200, () => {
        taskWorkspaces.create(workspace);
        recordTaskEvent({
          taskId: task.id,
          eventType: 'task.git_workspace.repository_attached',
          title: `仓库已补入任务：${repository.name}`,
          payload: { workspaceId, environmentId, repositoryId, worktreePath: target, sourceBranch: context.branch },
        });
        attachingEnvironments.delete(environment.id);
      });
    } catch (error) {
      if (!writeStarted) attachingEnvironments.delete(environment.id);
      throw error;
    }
  }

  async function executeTaskWorkspaceReclaim(opaque: WorkspaceGitPreparedOpaque): Promise<WorkspaceGitRouteExecution> {
    const { task, project, workspace } = requirePreparedWorkspace(opaque);
    if (!workspace.worktreePath) {
      if (workspace.state === 'reclaimed') return workspaceGitResponse({ workspace });
      workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_UNAVAILABLE', 'Task worktree is not available.');
    }
    assertNestedTaskWorktreesReclaimed(workspace);
    await dependencies.archiveWorktreeHtml?.(taskWorktreeConversationIds(task.id), [workspace.worktreePath]);
    const result = await reclaimTaskWorktree({
      repositoryPath: workspace.repositoryPath || project.localPath,
      worktreePath: workspace.worktreePath,
      remoteName: workspace.remoteName,
      remoteBranch: workspace.remoteBranch,
      sourceHeadSha: workspace.sourceHeadSha,
      ignoredPaths: taskWorkspaceIgnoredPaths(workspace),
    });
    const deferredAncestors = await reclaimPredictedDeliveredAncestors(workspace);
    const projected = { ...workspace, worktreePath: null, headSha: result.headSha, state: 'reclaimed' as const, lastError: null };
    return workspaceGitResponse({ workspace: projected, result }, 200, () => {
      taskWorkspaces.update(workspace.id, { worktreePath: null, headSha: result.headSha, state: 'reclaimed', lastError: null });
      applyDeferredAncestorReclaims(deferredAncestors);
      reconcileTaskEnvironmentState(workspace.environmentId);
      recordTaskEvent({ taskId: task.id, eventType: 'task.git_workspace.reclaimed', title: '任务 worktree 已回收', payload: { workspaceId: workspace.id, branchName: workspace.branchName, ...result } });
    });
  }

  async function executeTaskWorkspaceDiscard(opaque: WorkspaceGitPreparedOpaque, value: Record<string, unknown>): Promise<WorkspaceGitRouteExecution> {
    const { task, project, workspace } = requirePreparedWorkspace(opaque);
    try {
      assertNestedTaskWorktreesReclaimed(workspace);
    } catch (error) {
      workspaceGitReject(409, taskGitErrorCode(error), error instanceof Error ? error.message : '嵌套仓库尚未回收。');
    }
    if (value.confirmationText !== undefined && typeof value.confirmationText !== 'string') workspaceGitReject(400, 'ZEUS_GIT_CONFIRMATION_INVALID', 'confirmationText must be a string');
    const result = await discardTaskWorktree({
      repositoryPath: workspace.repositoryPath || project.localPath,
      worktreePath: workspace.worktreePath,
      branchName: workspace.branchName,
      confirmationText: typeof value.confirmationText === 'string' ? value.confirmationText.trim() : '',
    });
    const deferredAncestors = await reclaimPredictedDeliveredAncestors(workspace);
    const projected = { ...workspace, worktreePath: null, state: 'discarded' as const, lastError: null };
    return workspaceGitResponse({ workspace: projected, result }, 200, () => {
      taskWorkspaces.update(workspace.id, { worktreePath: null, state: 'discarded', lastError: null });
      applyDeferredAncestorReclaims(deferredAncestors);
      reconcileTaskEnvironmentState(workspace.environmentId);
      recordTaskEvent({ taskId: task.id, eventType: 'task.git_workspace.discarded', title: '任务本地分支已放弃', payload: { workspaceId: workspace.id, remoteBranchPreserved: true, ...result } });
    });
  }

  async function reclaimPredictedDeliveredAncestors(closingWorkspace: ZeusTaskWorkspaceRecord): Promise<Array<{ workspaceId: string; headSha?: string; lastError?: string }>> {
    if (!closingWorkspace.environmentId) return [];
    const members = taskWorkspaces.listByEnvironment(closingWorkspace.environmentId);
    const removedWorkspaceIds = new Set([closingWorkspace.id]);
    const results: Array<{ workspaceId: string; headSha?: string; lastError?: string }> = [];
    const candidates = members
      .filter((workspace) => workspace.id !== closingWorkspace.id && workspace.state === 'merged' && workspace.worktreePath)
      .sort((left, right) => right.repositoryRelativePath.split('/').length - left.repositoryRelativePath.split('/').length);
    for (const candidate of candidates) {
      if (!candidate.worktreePath || taskWorkspaceHasOpenConversation(candidate)) continue;
      const nestedStillOpen = members.some((member) => member.id !== candidate.id && !removedWorkspaceIds.has(member.id) && Boolean(member.worktreePath) && isPathInsideRoot(member.worktreePath!, candidate.worktreePath!));
      if (nestedStillOpen) continue;
      try {
        await dependencies.archiveWorktreeHtml?.(taskWorktreeConversationIds(candidate.taskId), [candidate.worktreePath]);
        const reclaimed = await reclaimDeliveredTaskWorktree({
          repositoryPath: candidate.repositoryPath || projects.getById(candidate.projectId)?.localPath || '',
          worktreePath: candidate.worktreePath,
          ignoredPaths: taskWorkspaceIgnoredPaths(candidate),
        });
        removedWorkspaceIds.add(candidate.id);
        results.push({ workspaceId: candidate.id, headSha: reclaimed.headSha });
      } catch (error) {
        results.push({ workspaceId: candidate.id, lastError: `来源分支已交付，但任务 worktree 回收失败：${error instanceof Error ? error.message : 'Task worktree cleanup failed.'}` });
      }
    }
    return results;
  }

  function applyDeferredAncestorReclaims(results: Array<{ workspaceId: string; headSha?: string; lastError?: string }>): void {
    for (const result of results) {
      if (result.headSha) taskWorkspaces.update(result.workspaceId, { worktreePath: null, headSha: result.headSha, lastError: null });
      else if (result.lastError) taskWorkspaces.update(result.workspaceId, { lastError: result.lastError });
    }
  }

  async function executeProjectGitSnapshotCommand(opaque: WorkspaceGitPreparedOpaque): Promise<WorkspaceGitRouteExecution> {
    const project = requirePreparedProject(opaque);
    const task = requirePreparedTask(opaque);
    if (task.projectId !== project.id) workspaceGitReject(404, 'ZEUS_TASK_NOT_FOUND', 'Task not found for this project');
    const gitScope = getProjectGitQueries().resolveProjectScope(project);
    if ('limitation' in gitScope) workspaceGitReject(409, 'ZEUS_PROJECT_GIT_SCOPE_UNSUPPORTED', gitScope.limitation);
    const diff = await readGitDiff(gitScope.path);
    const body = {
      projectId: project.id,
      taskId: task.id,
      snapshotType: 'readonly_diff',
      isRepository: diff.isRepository,
      fileCount: diff.files.length,
      diffTextLength: diff.diffText.length,
    };
    return workspaceGitResponse(body, 201, () => {
      publishGitDiffUpdatedEvent(diff, project.id);
      persistReadonlyGitDiffSnapshot({ projectId: project.id, taskId: task.id, diff });
      publishRealtimeEvent('git.snapshot.created', { projectId: project.id, taskId: task.id, snapshotType: 'readonly_diff', fileCount: diff.files.length });
    });
  }

  async function executeProjectGitPatchCommand(opaque: WorkspaceGitPreparedOpaque): Promise<WorkspaceGitRouteExecution> {
    const project = requirePreparedProject(opaque);
    const gitScope = getProjectGitQueries().resolveProjectScope(project);
    if ('limitation' in gitScope) workspaceGitReject(409, 'ZEUS_PROJECT_GIT_SCOPE_UNSUPPORTED', gitScope.limitation);
    const patch = buildGitPatchExport(await readGitDiff(gitScope.path));
    return workspaceGitResponse(patch, 200, () => {
      appendAuditLog({
        actorType: 'local_api',
        action: 'git.patch.exported',
        resourceType: 'git_patch',
        resourceId: patch.fileName,
        payload: { projectId: project.id, fileCount: patch.files.length, patchTextLength: patch.patchText.length, readonly: true },
        createdAt: patch.createdAt,
      });
    });
  }

  async function executeTaskPushRepositoryRefreshRemoteCommand(opaque: WorkspaceGitPreparedOpaque): Promise<WorkspaceGitRouteExecution> {
    const project = requirePreparedProject(opaque);
    const task = requirePreparedTask(opaque);
    if (task.projectId !== project.id) workspaceGitReject(404, 'ZEUS_TASK_NOT_FOUND', 'Task not found');
    const repository = opaque.repositoryId ? projectRepositories.getById(opaque.repositoryId) : null;
    if (!repository || repository.projectId !== project.id) workspaceGitReject(404, 'ZEUS_PROJECT_REPOSITORY_NOT_FOUND', 'Project repository not found');
    const projectRelativePath = relative(project.localPath, repository.localPath);
    if (projectRelativePath === '..' || projectRelativePath.startsWith(`..${sep}`) || isAbsolute(projectRelativePath)) {
      workspaceGitReject(409, 'ZEUS_PROJECT_REPOSITORY_UNAVAILABLE', 'Project repository path is outside the project directory.');
    }
    const repositoryContext = await getGitRepositoryContext(repository.localPath);
    if (!repositoryContext.isRepository || resolve(repositoryContext.topLevel) !== resolve(repository.localPath)) {
      workspaceGitReject(409, 'ZEUS_PROJECT_REPOSITORY_UNAVAILABLE', 'Project repository is unavailable.');
    }
    const clean = await getGitWorktreeClean(repository.localPath, projectRepositoryIgnoredPaths(project.id, repository.id, repository.localPath));
    return workspaceGitResponse(await resolveTaskPushRepositoryCapability(project, task, repository, true, { context: repositoryContext, clean }));
  }

  /** 将任务成果合入所选本地分支；未指定时沿用检出来源，写入前验证目标仍然存在。 */
  async function executeTaskWorkspaceIntegration(opaque: WorkspaceGitPreparedOpaque, value: Record<string, unknown>, operationIdentity: string): Promise<WorkspaceGitRouteExecution> {
    const { task, project, workspace } = requirePreparedWorkspace(opaque);
    if (workspace.state === 'discarded') workspaceGitReject(409, 'ZEUS_TASK_WORKSPACE_CLOSED', 'Discarded task branches cannot be merged.');
    if (value.targetBranch !== undefined && typeof value.targetBranch !== 'string') workspaceGitReject(400, 'ZEUS_TARGET_BRANCH_INVALID', 'targetBranch must be a string');
    /** 省略合入方式的接口请求采用与交付界面一致的默认值。 */
    const mode = value.mode === undefined ? defaultGitDeliveryMergeMode : value.mode;
    if (mode !== 'merge' && mode !== 'squash') workspaceGitReject(400, 'ZEUS_TASK_INTEGRATION_MODE_INVALID', 'mode must be merge or squash');
    if (value.prepareOnly !== undefined && typeof value.prepareOnly !== 'boolean') workspaceGitReject(400, 'ZEUS_TASK_INTEGRATION_PREPARE_ONLY_INVALID', 'prepareOnly must be a boolean');
    const repositoryPath = workspace.repositoryPath || project.localPath;
    const repository = await getGitRepositoryContext(repositoryPath);
    if (!repository.isRepository) workspaceGitReject(409, 'ZEUS_TARGET_BRANCH_UNAVAILABLE', 'Project repository is unavailable.');
    /** 合入目标只能是本地命名分支；当前 unborn 来源也允许完成首次交付。 */
    const targetBranch = typeof value.targetBranch === 'string' ? value.targetBranch.trim() : workspace.sourceBranch;
    if (!targetBranch || targetBranch === workspace.branchName) workspaceGitReject(400, 'ZEUS_TARGET_BRANCH_INVALID', '请选择与任务分支不同的本地目标分支。');
    const targetUnborn = workspace.sourceHeadSha === '' && !repository.detached && !repository.headSha && repository.branch === targetBranch && targetBranch === workspace.sourceBranch;
    if (!repository.localBranches.includes(targetBranch) && !targetUnborn) workspaceGitReject(409, 'ZEUS_TARGET_BRANCH_UNAVAILABLE', '所选目标分支在本地不存在，请刷新后重新选择。');
    if (workspace.worktreePath) {
      const taskReview = await readTaskWorkspaceReview(workspace);
      if (taskReview.branch !== workspace.branchName) workspaceGitReject(409, 'ZEUS_TASK_HEAD_CHANGED', '任务工作树已切换分支，请重新读取后合入。');
      if (resolve(repositoryPath) !== resolve(workspace.worktreePath)) {
        const [taskGit, sourceGit] = await Promise.all([getGitCommonDirectory(workspace.worktreePath), getGitCommonDirectory(repositoryPath)]);
        if (taskGit !== sourceGit) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_UNAVAILABLE', '任务工作树已指向其他 Git 仓库，请重新读取。');
      }
      if (taskReview.conflictFiles.length > 0) {
        if (workspace.kind === 'conflict') return workspaceGitResponse({ conflictRecovery: await readTaskWorkspaceConflictRecovery(workspace, taskReview) }, 202);
        workspaceGitReject(409, 'ZEUS_TASK_WORKSPACE_CONFLICTED', 'Resolve task workspace conflicts before merging.');
      }
      if (!taskReview.clean) workspaceGitReject(409, 'ZEUS_TASK_WORKSPACE_DIRTY', 'Commit or discard every task workspace change before merging.');
    } else if (workspace.state !== 'reclaimed' && workspace.state !== 'merged') {
      workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_UNAVAILABLE', 'Task worktree is unavailable before delivery preparation completed.');
    }
    if (workspace.kind === 'conflict') {
      const baseWorkspace = workspace.baseWorkspaceId ? taskWorkspaces.getById(workspace.baseWorkspaceId) : undefined;
      if (!baseWorkspace || baseWorkspace.taskId !== task.id || baseWorkspace.projectId !== project.id) {
        workspaceGitReject(409, 'ZEUS_CONFLICT_BASE_WORKSPACE_UNAVAILABLE', '冲突处理开发线对应的原任务分支不可用。');
      }
      if (!workspace.worktreePath) workspaceGitReject(409, 'ZEUS_TASK_WORKTREE_UNAVAILABLE', '冲突处理开发线的 Worktree 不可用。');
      const refreshed = await refreshConflictTaskWorkspace({ cwd: workspace.worktreePath, sourceBranch: workspace.sourceBranch, taskBranch: baseWorkspace.branchName });
      taskWorkspaces.update(workspace.id, { headSha: refreshed.headSha, state: 'ready', lastError: null });
      if (refreshed.conflictFiles.length > 0) {
        recordTaskEvent({
          taskId: task.id,
          eventType: 'task.git_workspace.refresh_conflicted',
          title: '冲突处理开发线追赶后出现新冲突',
          payload: { workspaceId: workspace.id, baseWorkspaceId: baseWorkspace.id, conflictFiles: refreshed.conflictFiles, updatedBranch: refreshed.updatedBranch },
        });
        await db.save();
        /** Git 已确定停在新的冲突现场，这是待处理结果而非结果未知的异常。 */
        const conflictRecovery = await readTaskWorkspaceConflictRecovery(workspace, await readTaskWorkspaceReview(workspace), refreshed.updatedBranch);
        publishRealtimeEvent('task.git_delivery.changed', { taskId: task.id, workspaceId: workspace.id });
        return workspaceGitResponse({ conflictRecovery }, 202);
      }
      await db.save();
    }
    const taskHeadSha = await getGitBranchHead(repositoryPath, workspace.branchName);
    /** 使用目标当前提交建立并发基线；unborn 首次交付以空字符串表示尚无提交。 */
    const targetHeadSha = targetUnborn ? '' : await getGitBranchHead(repositoryPath, targetBranch);
    const active = taskIntegrations.findActive(workspace.id, targetBranch);
    if (active) {
      if (active.taskHeadSha === taskHeadSha && active.targetHeadSha === targetHeadSha) return workspaceGitResponse({ integration: await readTaskIntegrationSnapshot(active) }, active.state === 'conflicted' ? 202 : 409);
      /** 冲突开发线或主任务分支可能已更新；仅在确认安全时关闭过期记录，始终保留旧处理现场目录不删除。 */
      const comparison = targetHeadSha ? await getTaskBranchComparison(repositoryPath, targetBranch, workspace.branchName) : null;
      const resolution = await resolveStaleActiveIntegrationSupersedeReason(active, comparison, taskHeadSha, targetHeadSha);
      if (!resolution.supersedeReason) {
        workspaceGitReject(409, 'ZEUS_TASK_HEAD_CHANGED', resolution.blockingMessage ?? '原合入基线已变化，仍有尚未合入的任务提交；请进入原冲突会话保留已有处理成果后继续完整交付。');
      }
      db.transaction(() => {
        taskIntegrations.update(active.id, { state: 'failed', lastError: resolution.supersedeReason });
        for (const attempt of resolution.activeAttempts) {
          taskIntegrationAttempts.update(attempt.id, { state: 'stale', lastError: resolution.supersedeReason });
        }
      });
      await db.save();
    }
    const integrationId = `task_integration_${createHash('sha256').update(`workspace_git_integration\0${workspace.id}\0${targetBranch}\0${operationIdentity}`).digest('hex').slice(0, 24)}`;
    /** 独立合入入口第一次收到明确目标时，也固定同一来源供后续交付复用。 */
    const confirmedSourceHead = workspace.sourceBranch ? null : workspace.sourceHeadSha || (await getTaskBranchDiffRange(repositoryPath, targetBranch, workspace.branchName)).mergeBaseSha;
    const integration = db.transaction(() => {
      if (confirmedSourceHead !== null && !taskWorkspaces.confirmSource(workspace.id, { sourceBranch: targetBranch, sourceHeadSha: confirmedSourceHead }))
        workspaceGitReject(409, 'ZEUS_TASK_HEAD_CHANGED', '任务仓库来源已变化，请重新读取。');
      return taskIntegrations.create({ id: integrationId, projectId: project.id, taskId: task.id, workspaceId: workspace.id, targetBranch, targetHeadSha, taskHeadSha, mode, state: 'preparing' });
    });
    await db.save();
    try {
      const started = await startTaskBranchIntegration({
        repositoryPath,
        projectSlug: project.slug,
        integrationId: integration.id,
        targetBranch,
        taskBranch: workspace.branchName,
        mode,
      });
      if (started.targetHeadSha !== targetHeadSha) throw nativeApiError('ZEUS_TARGET_HEAD_CHANGED', 'Target branch changed while the integration candidate was being created.');
      if (started.taskHeadSha !== taskHeadSha) throw nativeApiError('ZEUS_TASK_HEAD_CHANGED', 'Task branch changed while the integration candidate was being created.');
      let updated = taskIntegrations.update(integration.id, {
        integrationPath: started.integrationPath,
        resultHeadSha: started.resultHeadSha,
        state: started.state === 'conflicted' ? 'conflicted' : 'preparing',
        conflictFiles: started.conflictFiles,
        lastError: null,
      });
      await db.save();
      if (started.state === 'conflicted') {
        recordTaskEvent({
          taskId: task.id,
          eventType: 'task.git_integration.conflicted',
          title: '任务分支合入需要处理冲突',
          payload: { integrationId: integration.id, workspaceId: workspace.id, targetBranch, conflictFiles: started.conflictFiles },
        });
        await db.save();
        return workspaceGitResponse({ integration: updated }, 202);
      }
      if (value.prepareOnly === true) {
        updated = taskIntegrations.update(integration.id, { state: 'conflicted', conflictFiles: [], lastError: null });
        recordTaskEvent({
          taskId: task.id,
          eventType: 'task.git_integration.rebuilt_for_confirmation',
          title: '合入候选已按最新来源分支重建，等待重新确认',
          payload: { integrationId: integration.id, workspaceId: workspace.id, targetBranch, targetHeadSha: started.targetHeadSha },
        });
        await db.save();
        return workspaceGitResponse({ integration: updated }, 202);
      }
      const finalized = await finalizeTaskBranchIntegration({ repositoryPath, integrationPath: started.integrationPath, targetBranch, targetHeadSha: started.targetHeadSha, resultHeadSha: started.resultHeadSha! });
      /** 来源草稿真实冲突优先进入既有冲突工作台，不再伪装成普通待同步。 */
      const localConflict = finalized.conflictFiles.length > 0;
      /** 没有可处理冲突但仍无法安全落地时才保留旧的待同步语义。 */
      const pendingLocalSync = finalized.localSyncStatus === 'pending' && !localConflict;
      updated = taskIntegrations.update(integration.id, {
        integrationPath: pendingLocalSync || localConflict ? started.integrationPath : null,
        resultHeadSha: finalized.resultHeadSha,
        state: localConflict ? 'conflicted' : pendingLocalSync ? 'pending_local_sync' : 'merged',
        localSyncStatus: finalized.localSyncStatus,
        localHeadSha: finalized.localHeadSha,
        localWorktreePath: finalized.localWorktreePath,
        conflictFiles: finalized.conflictFiles,
        lastError: null,
      });
      if (localConflict) {
        recordTaskEvent({
          taskId: task.id,
          eventType: 'task.git_integration.conflicted',
          title: '来源工作区草稿与任务成果需要处理冲突',
          payload: { integrationId: integration.id, workspaceId: workspace.id, targetBranch, conflictFiles: finalized.conflictFiles },
        });
        await db.save();
        return workspaceGitResponse({ integration: updated, result: finalized }, 202);
      }
      if (pendingLocalSync) {
        recordTaskEvent({
          taskId: task.id,
          eventType: 'task.git_integration.local_sync_pending',
          title: '合入结果等待同步到本地来源分支',
          payload: { integrationId: integration.id, workspaceId: workspace.id, targetBranch, resultHeadSha: finalized.resultHeadSha },
        });
        await db.save();
        return workspaceGitResponse({ integration: updated, result: finalized }, 202);
      }
      const taskWorktreeReclaimed = targetBranch === workspace.sourceBranch ? await markTaskWorkspaceDelivered(workspace) : false;
      recordTaskEvent({
        taskId: task.id,
        eventType: 'task.git_integration.merged',
        title: `仓库 ${workspace.repositoryName || workspace.repositoryRelativePath} 已合入 ${targetBranch}`,
        payload: { integrationId: integration.id, workspaceId: workspace.id, mode, sourceDelivered: targetBranch === workspace.sourceBranch, taskWorktreeReclaimed, ...finalized },
      });
      await db.save();
      return workspaceGitResponse({ integration: updated, result: finalized });
    } catch (error) {
      taskIntegrations.update(integration.id, { state: 'failed', lastError: error instanceof Error ? error.message : 'Task branch integration failed.' });
      await db.save();
      throw error;
    }
  }

  async function executeTaskIntegrationConflictAiSession(opaque: WorkspaceGitPreparedOpaque, value: Record<string, unknown>, operationIdentity: string): Promise<WorkspaceGitRouteExecution> {
    const resolved = requirePreparedIntegration(opaque);
    /** 路径来自文件清单，保留文件名中的首尾空白。 */
    const path = typeof value.path === 'string' ? value.path : '';
    if (!path) workspaceGitReject(400, 'ZEUS_GIT_PATH_REQUIRED', 'path is required');
    if (typeof value.content !== 'string') workspaceGitReject(400, 'ZEUS_TASK_CONFLICT_CONTENT_REQUIRED', 'Conflict draft content is required.');
    const fingerprint = typeof value.fingerprint === 'string' ? value.fingerprint.trim() : '';
    if (!fingerprint) workspaceGitReject(400, 'ZEUS_TASK_CONFLICT_FINGERPRINT_REQUIRED', 'Conflict fingerprint is required.');
    const permissionMode = parseConversationPermissionMode(value.permissionMode);
    if (!permissionMode) workspaceGitReject(400, 'ZEUS_INVALID_PERMISSION_MODE', 'permissionMode must be read-only, auto, or full-access.');
    const accepted = await executeTaskConversationIdempotent(
      resolved.project,
      resolved.task,
      {
        mode: 'create',
        source: 'conflict_resolution',
        integrationId: resolved.integration.id,
        conflictPath: path,
        conflictContent: value.content,
        conflictFingerprint: fingerprint,
        permissionMode,
        ...(typeof value.skillId === 'string' && value.skillId ? { skillId: value.skillId } : {}),
      },
      operationIdentity,
    );
    const acceptance = accepted.body;
    if (!isNativeApiRecord(acceptance) || !isNativeApiRecord(acceptance.conversation) || typeof acceptance.conversation.id !== 'string') {
      throw nativeApiError('ZEUS_NATIVE_ACCEPTANCE_NOT_DURABLE', 'Conflict conversation acceptance did not return the reserved conversation.');
    }
    const conversation = conversations.getById(acceptance.conversation.id);
    if (!conversation) throw nativeApiError('ZEUS_NATIVE_ACCEPTANCE_NOT_DURABLE', 'Conflict conversation acceptance was not persisted.');
    return workspaceGitResponse(
      {
        path,
        agentKind: isManagedAgentKind(conversation.agentKind) ? conversation.agentKind : 'codex',
        modelSourceId: conversation.modelSourceId,
        modelId: conversation.modelId ?? conversation.providerModel ?? '',
        conversationId: conversation.id,
        status: conversation.status,
      },
      accepted.statusCode,
    );
  }

  async function executeTaskIntegrationConflictResolve(opaque: WorkspaceGitPreparedOpaque, value: Record<string, unknown>): Promise<WorkspaceGitRouteExecution> {
    const resolved = requirePreparedIntegration(opaque);
    if (!resolved.integration.integrationPath) workspaceGitReject(409, 'ZEUS_TASK_INTEGRATION_PATH_UNAVAILABLE', 'Integration worktree is unavailable.');
    /** 保存时沿用读取时的原始路径，不能裁剪成另一个文件名。 */
    const path = typeof value.path === 'string' ? value.path : '';
    if (!path) workspaceGitReject(400, 'ZEUS_GIT_PATH_REQUIRED', 'path is required');
    if (typeof value.content !== 'string') workspaceGitReject(400, 'ZEUS_TASK_CONFLICT_CONTENT_REQUIRED', 'Resolved content is required.');
    try {
      await assertTaskIntegrationStillCurrent(resolved.project, resolved.workspace, resolved.integration);
    } catch (error) {
      if (isStaleTaskIntegrationError(error)) {
        /** 释放过期候选的活跃唯一约束，让界面可以按最新分支重新建立候选。 */
        taskIntegrations.update(resolved.integration.id, { state: 'failed', lastError: error instanceof Error ? error.message : 'Task integration became stale.' });
        await db.save();
        workspaceGitReject(409, taskGitErrorCode(error), error instanceof Error ? error.message : 'Task integration became stale.');
      }
      throw error;
    }
    const result = await writeTaskIntegrationResolution(resolved.integration.integrationPath, path, value.content);
    const projected = { ...resolved.integration, conflictFiles: result.remainingConflictFiles, state: 'conflicted' as const, lastError: null };
    return workspaceGitResponse({ integration: projected, result }, 200, () => {
      taskIntegrations.update(resolved.integration.id, { conflictFiles: result.remainingConflictFiles, state: 'conflicted', lastError: null });
    });
  }

  async function executeTaskIntegrationFinalize(opaque: WorkspaceGitPreparedOpaque): Promise<WorkspaceGitRouteExecution> {
    const { task, project, integration, workspace } = requirePreparedIntegration(opaque);
    if (!integration.integrationPath) workspaceGitReject(409, 'ZEUS_TASK_INTEGRATION_PATH_UNAVAILABLE', 'Integration worktree is unavailable.');
    /** 核对后用于读取原始提交标题的任务头。 */
    let taskHeadSha: string;
    try {
      taskHeadSha = await assertTaskIntegrationStillCurrent(project, workspace, integration);
    } catch (error) {
      if (isStaleTaskIntegrationError(error)) {
        /** 过期候选不能继续占用活跃槽位；保留隔离现场，仅关闭其业务状态。 */
        taskIntegrations.update(integration.id, { state: 'failed', lastError: error instanceof Error ? error.message : 'Task integration is no longer current.' });
        await db.save();
        workspaceGitReject(409, taskGitErrorCode(error), error instanceof Error ? error.message : 'Task integration is no longer current.');
      }
      throw error;
    }
    /** 续提使用原候选的源和目标提交范围。 */
    const commit = await completeTaskIntegrationCommit({
      integrationPath: integration.integrationPath,
      mode: integration.mode,
      taskBranch: workspace.branchName,
      taskHeadSha,
      targetBranch: integration.targetBranch,
      targetHeadSha: integration.targetHeadSha,
    });
    const finalized = await finalizeTaskBranchIntegration({
      repositoryPath: workspace.repositoryPath || project.localPath,
      integrationPath: integration.integrationPath,
      targetBranch: integration.targetBranch,
      targetHeadSha: integration.targetHeadSha,
      resultHeadSha: commit.resultHeadSha,
    });
    /** 冲突收尾时也可能首次发现来源草稿重叠，继续留在同一处理现场。 */
    const localConflict = finalized.conflictFiles.length > 0;
    /** 只有没有冲突文件的本地阻碍才显示待同步。 */
    const pendingLocalSync = finalized.localSyncStatus === 'pending' && !localConflict;
    const updated = taskIntegrations.update(integration.id, {
      integrationPath: pendingLocalSync || localConflict ? integration.integrationPath : null,
      resultHeadSha: finalized.resultHeadSha,
      state: localConflict ? 'conflicted' : pendingLocalSync ? 'pending_local_sync' : 'merged',
      localSyncStatus: finalized.localSyncStatus,
      localHeadSha: finalized.localHeadSha,
      localWorktreePath: finalized.localWorktreePath,
      conflictFiles: finalized.conflictFiles,
      lastError: null,
    });
    if (localConflict) {
      recordTaskEvent({
        taskId: task.id,
        eventType: 'task.git_integration.conflicted',
        title: '来源工作区草稿与任务成果需要继续处理冲突',
        payload: { integrationId: integration.id, workspaceId: workspace.id, targetBranch: integration.targetBranch, conflictFiles: finalized.conflictFiles },
      });
      await db.save();
      return workspaceGitResponse({ integration: updated, result: finalized }, 202);
    }
    if (pendingLocalSync) {
      recordTaskEvent({
        taskId: task.id,
        eventType: 'task.git_integration.local_sync_pending',
        title: '合入结果等待同步到本地来源分支',
        payload: { integrationId: integration.id, workspaceId: workspace.id, targetBranch: integration.targetBranch, resultHeadSha: finalized.resultHeadSha },
      });
      await db.save();
      return workspaceGitResponse({ integration: updated, result: finalized }, 202);
    }
    const taskWorktreeReclaimed = integration.targetBranch === workspace.sourceBranch ? await markTaskWorkspaceDelivered(workspace) : false;
    recordTaskEvent({
      taskId: task.id,
      eventType: 'task.git_integration.merged',
      title: `仓库 ${workspace.repositoryName || workspace.repositoryRelativePath} 已合入 ${integration.targetBranch}`,
      payload: { integrationId: integration.id, workspaceId: workspace.id, mode: integration.mode, sourceDelivered: integration.targetBranch === workspace.sourceBranch, taskWorktreeReclaimed, ...finalized },
    });
    await db.save();
    return workspaceGitResponse({ integration: updated, result: finalized });
  }

  /** 仅在用户单独推送时，将已完成合入记录中的目标分支推送至该仓库远端。 */
  async function executeTaskIntegrationPush(opaque: WorkspaceGitPreparedOpaque): Promise<WorkspaceGitRouteExecution> {
    const { task, project, integration, workspace } = requirePreparedIntegration(opaque);
    if (integration.state !== 'merged') {
      workspaceGitReject(409, 'ZEUS_TASK_INTEGRATION_NOT_MERGED', '请先完成所选目标分支的本地合入，再执行推送。');
    }
    if (!workspace.remoteName) workspaceGitReject(409, 'ZEUS_TASK_GIT_REMOTE_UNAVAILABLE', 'This repository has no Git remote. Configure a remote before pushing.');
    const result = await pushLocalBranch({ repositoryPath: workspace.repositoryPath || project.localPath, remoteName: workspace.remoteName, branchName: integration.targetBranch });
    return workspaceGitResponse({ integration, workspace, result }, 200, () => {
      recordTaskEvent({ taskId: task.id, eventType: 'task.git_integration.source_pushed', title: `目标分支 ${integration.targetBranch} 已推送`, payload: { integrationId: integration.id, workspaceId: workspace.id, ...result } });
      appendAuditLog({
        actorType: 'local_api',
        action: 'task.git_integration.push_source',
        resourceType: 'task_integration',
        resourceId: integration.id,
        payload: { taskId: task.id, projectId: task.projectId, workspaceId: workspace.id, ...result },
        createdAt: new Date().toISOString(),
      });
    });
  }

  /** 判断过期冲突候选是否可安全让位给最新基线，同时保留旧处理现场目录不删除。 */
  async function resolveStaleActiveIntegrationSupersedeReason(
    active: ZeusTaskIntegrationRecord,
    comparison: Awaited<ReturnType<typeof getTaskBranchComparison>> | null,
    taskHeadSha: string,
    targetHeadSha: string,
  ): Promise<{ supersedeReason: string | null; blockingMessage?: string; activeAttempts: ReturnType<typeof taskIntegrationAttempts.listByIntegration> }> {
    const activeAttempts = taskIntegrationAttempts.listByIntegration(active.id).filter((attempt) => attempt.state === 'preparing' || attempt.state === 'active');
    const exactComparison = Boolean(comparison && comparison.taskHeadSha === taskHeadSha && comparison.sourceHeadSha === targetHeadSha);
    if (exactComparison && comparison!.ahead === 0) {
      return {
        supersedeReason: '当前来源分支已包含任务提交，旧候选已失效；原处理现场保留，由本次完整交付重新记录当前合入事实。',
        activeAttempts,
      };
    }
    if (active.state !== 'conflicted') {
      return { supersedeReason: null, activeAttempts };
    }
    // 关联冲突 AI 会话仍在准备或执行时，不能绕开原现场建立新候选。
    const hasRunningAttempt = activeAttempts.some(
      (attempt) =>
        attempt.state === 'preparing' ||
        conversationSubmissions.hasInFlightByConversation(attempt.conversationId) ||
        conversationTurns.listByConversation(attempt.conversationId).some((turn) => turn.status === 'running' || turn.status === 'waiting' || turn.status === 'dispatching'),
    );
    if (hasRunningAttempt) {
      return {
        supersedeReason: null,
        blockingMessage: '原冲突处理会话仍在运行，请先停止或等待该会话结束后再重新合入。',
        activeAttempts,
      };
    }
    // 主任务分支已合入最新目标分支（behind === 0），说明用户已在任务分支完成同步与解冲突。
    if (exactComparison && comparison!.behind === 0) {
      return {
        supersedeReason: '主任务分支已同步最新目标分支，旧冲突候选已失效；原处理现场保留，按当前分支重新合入。',
        activeAttempts,
      };
    }
    // 所有旧冲突工作树均不存在，或仍残留未解冲突且未产生新提交（如终止交付后未继续解冲突），无已解决成果会丢失。
    const candidatePaths = [...new Set([active.integrationPath, ...activeAttempts.map((attempt) => attempt.worktreePath)].filter((value): value is string => Boolean(value)))];
    let hasResolvedWork = false;
    for (const worktreePath of candidatePaths) {
      if (!existsSync(worktreePath)) continue;
      try {
        const [worktreeContext, conflictFiles] = await Promise.all([getGitRepositoryContext(worktreePath), readTaskIntegrationConflictPaths(worktreePath)]);
        const advancedCommit = Boolean(worktreeContext.headSha && active.targetHeadSha && worktreeContext.headSha !== active.targetHeadSha);
        if (advancedCommit || conflictFiles.length === 0) {
          hasResolvedWork = true;
          break;
        }
      } catch {
        // 无法安全确认旧工作树状态时按保守策略保护原现场。
        hasResolvedWork = true;
        break;
      }
    }
    if (!hasResolvedWork) {
      return {
        supersedeReason: '旧冲突候选已过期且原冲突现场无已完成解决成果；原处理现场保留，按当前最新分支重新建立合入。',
        activeAttempts,
      };
    }
    return {
      supersedeReason: null,
      blockingMessage: '原合入基线已变化，且旧冲突会话已包含处理成果；请进入原冲突会话核对，或在主任务分支合并最新目标分支后重新交付。',
      activeAttempts,
    };
  }

  /** 校验候选使用的任务与来源提交，并返回已核对的任务头。 */
  async function assertTaskIntegrationStillCurrent(project: ZeusProjectRecord, workspace: ZeusTaskWorkspaceRecord, integration: ZeusTaskIntegrationRecord): Promise<string> {
    const repositoryPath = workspace.repositoryPath || project.localPath;
    const taskHeadSha = await getGitBranchHead(repositoryPath, workspace.branchName);
    if (!integration.taskHeadSha || integration.taskHeadSha !== taskHeadSha) {
      throw nativeApiError('ZEUS_TASK_HEAD_CHANGED', 'Task branch changed after the integration candidate was created. Rebuild from the current task HEAD.');
    }
    const targetHeadSha = await getGitBranchHead(repositoryPath, integration.targetBranch).catch(() => (integration.targetBranch === workspace.sourceBranch ? workspace.sourceHeadSha : null));
    if (targetHeadSha !== integration.targetHeadSha) throw nativeApiError('ZEUS_TARGET_HEAD_CHANGED', 'Local target branch advanced while the integration was being prepared.');
    return taskHeadSha;
  }

  function isStaleTaskIntegrationError(error: unknown): boolean {
    const code =
      error instanceof Error &&
      typeof (
        error as Error & {
          code?: unknown;
        }
      ).code === 'string'
        ? String((error as Error & { code: string }).code)
        : '';
    return code === 'ZEUS_TARGET_HEAD_CHANGED' || code === 'ZEUS_TASK_HEAD_CHANGED';
  }

  function sendTaskGitApiError(reply: FastifyReply, error: unknown) {
    const code = taskGitErrorCode(error);
    const status = code.endsWith('_NOT_FOUND')
      ? 404
      : code.endsWith('_INVALID') || code.endsWith('_REQUIRED')
        ? 400
        : /_(?:DIRTY|CONFLICTED|FAILED|BUSY|CHANGED|UNAVAILABLE|ALREADY_EXISTS|ALREADY_MANAGED|CLOSED|VERIFICATION_FAILED|DIVERGED)$/u.test(code)
          ? 409
          : 500;
    return reply.code(status).send({ error: code, message: error instanceof Error ? error.message : 'Task Git operation failed.' });
  }

  function taskGitErrorCode(error: unknown): string {
    return error instanceof Error && typeof (error as Error & { code?: unknown }).code === 'string' ? String((error as Error & { code: string }).code) : 'ZEUS_TASK_GIT_OPERATION_FAILED';
  }

  async function prepareTaskIntegrationAiAttempt(input: {
    attemptId: string;
    integrationId: string;
    conflictPath: string;
    conflictContent: string;
    conflictFingerprint: string;
    idempotencyKey: string;
    clientUserMessageId: string;
    agentKind: 'codex' | ManagedAgentKind;
    model: { sourceId: string | null; modelId: string; displayName: string | null };
    /** 准备重试保留本轮全部 Skill；历史单项由共用读取入口归一化。 */
    skills?: NativeConversationSkillInput[];
    dispatchSubmissionId?: string;
    dispatchIdempotencyKey?: string;
    dispatchClientUserMessageId?: string;
  }): Promise<void> {
    const attempt = taskIntegrationAttempts.getById(input.attemptId);
    const integration = taskIntegrations.getById(input.integrationId);
    if (!attempt || !integration || attempt.integrationId !== integration.id || attempt.state === 'completed') return;
    const resolved = resolveTaskIntegrationRequest(integration.taskId, integration.id);
    if ('error' in resolved) return failTaskIntegrationAiPreparation(input, resolved.error.message);
    const { project, task, workspace } = resolved;
    const repositoryPath = workspace.repositoryPath || project.localPath;
    const conversation = conversations.getById(attempt.conversationId);
    const conflictWorkspace = conversation?.workspaceId ? taskWorkspaces.getById(conversation.workspaceId) : undefined;
    if (!conflictWorkspace || conflictWorkspace.kind !== 'conflict' || conflictWorkspace.baseWorkspaceId !== workspace.id) {
      return failTaskIntegrationAiPreparation(input, '冲突处理会话没有绑定有效的命名冲突开发线。');
    }
    try {
      const [targetHeadSha, taskHeadSha] = await Promise.all([getGitBranchHead(repositoryPath, integration.targetBranch), getGitBranchHead(repositoryPath, workspace.branchName)]);
      const started = await startTaskIntegrationAttempt({
        repositoryPath,
        projectSlug: project.slug,
        integrationId: integration.id,
        attemptId: input.attemptId,
        conflictBranch: conflictWorkspace.branchName,
        targetBranch: integration.targetBranch,
        targetHeadSha,
        taskBranch: workspace.branchName,
        taskHeadSha,
        mode: integration.mode,
        ...(integration.integrationPath ? { localChangesFromPath: integration.integrationPath } : {}),
      });

      if (started.state === 'conflicted' && started.conflictFiles.includes(input.conflictPath)) {
        const latestConflict = await readTaskIntegrationConflict(started.integrationPath, input.conflictPath);
        if (latestConflict.fingerprint === input.conflictFingerprint) {
          await writeTaskIntegrationDraft(started.integrationPath, input.conflictPath, input.conflictContent);
        }
      }
      taskIntegrationAttempts.update(input.attemptId, {
        worktreePath: started.integrationPath,
        targetHeadSha: started.targetHeadSha,
        taskHeadSha: started.taskHeadSha,
        state: 'active',
        lastError: null,
      });
      taskWorkspaces.update(conflictWorkspace.id, {
        worktreePath: started.integrationPath,
        headSha: started.resultHeadSha ?? started.targetHeadSha,
        state: 'ready',
        lastError: null,
      });
      const settings = conversations.getNextTurnSettings(attempt.conversationId);
      const selectedManagedModelRef = isManagedAgentKind(input.agentKind) && settings?.model ? parseModelRef(settings.model) : null;
      const selectedModel = isManagedAgentKind(input.agentKind)
        ? selectedManagedModelRef
          ? { sourceId: selectedManagedModelRef.sourceId, modelId: selectedManagedModelRef.modelId, displayName: null }
          : input.model
        : settings?.model
          ? { sourceId: null, modelId: settings.model, displayName: null }
          : input.model;
      /** 保留阶段 1 已写入冲突会话的加速档位，避免异步准备现场时重置回标准速度。 */
      const serviceTierPlan =
        input.agentKind === 'codex'
          ? settings && Object.prototype.hasOwnProperty.call(settings, 'serviceTier')
            ? { serviceTier: settings.serviceTier ?? null, serviceTierPresent: true as const, requestedServiceTier: settings.serviceTier ?? null }
            : await resolveDefaultModelServiceTierPlan()
          : null;
      const prompt = buildTaskConflictAiPrompt({
        sourceBranch: integration.targetBranch,
        taskBranch: workspace.branchName,
        conflictBranch: conflictWorkspace.branchName,
        mode: integration.mode,
        commitMessage: `${task.taskCode}: 合入 ${workspace.branchName}`,
        sourceLocalChanges: started.localChangesConflict === true,
        sourceHeadSha: started.targetHeadSha,
        taskHeadSha: started.taskHeadSha,
        intentContext: buildGitConflictIntentContext({ conversations, projectId: project.id, scope: { taskId: task.id }, excludedConversationId: attempt.conversationId, task }),
      });
      const operation = await startNativeTaskConversationFromPlan({
        agentKind: input.agentKind,
        conversationId: attempt.conversationId,
        submissionId: input.dispatchSubmissionId ?? attempt.submissionId,
        projectId: project.id,
        taskId: task.id,
        taskTitle: task.title,
        conversationTitle: buildTaskConflictAiConversationTitle({ taskTitle: task.title }),
        cwd: started.integrationPath,
        prompt,
        model: selectedModel,
        ...(input.skills?.length ? { skills: input.skills } : {}),
        ...(settings?.effort ? { effort: settings.effort } : {}),
        ...(serviceTierPlan ?? {}),
        permissionMode: settings?.permissionMode ?? conversations.getById(attempt.conversationId)?.permissionMode ?? 'auto',
        workMode: settings?.collaborationMode ?? 'default',
        workspaceId: conflictWorkspace.id,
        writableRoots: [started.integrationPath],
        allowCodeChanges: true,
        allowTests: true,
        allowGitCommit: false,
        deferInitialDispatch: true,
        idempotencyKey: input.dispatchIdempotencyKey ?? input.idempotencyKey,
        clientUserMessageId: input.dispatchClientUserMessageId ?? input.clientUserMessageId,
        providerWriteLifecycle: { markPrepared: async () => undefined, markRpcStarted: () => undefined },
        ...(input.dispatchSubmissionId ? { internalOperation: true } : {}),
      });
      const tracked = taskConflictAiOperations.get(input.attemptId);
      if (tracked) tracked.running = operation.status === 'active' || operation.status === 'queued';
      recordTaskEvent({
        taskId: task.id,
        eventType: 'task.git_integration.ai_started',
        title: '冲突处理：最新合入现场已准备，AI 开始处理',
        payload: {
          integrationId: integration.id,
          attemptId: input.attemptId,
          workspaceId: conflictWorkspace.id,
          baseWorkspaceId: workspace.id,
          conversationId: attempt.conversationId,
          conflictBranch: conflictWorkspace.branchName,
          targetHeadSha: started.targetHeadSha,
          taskHeadSha: started.taskHeadSha,
        },
      });
      await db.save();
    } catch (error) {
      taskWorkspaces.update(conflictWorkspace.id, { state: 'failed', lastError: error instanceof Error ? error.message : '无法准备冲突处理开发线。' });
      await failTaskIntegrationAiPreparation(input, error instanceof Error ? error.message : '无法准备冲突处理现场。');
    }
  }

  async function retryTaskIntegrationAiPreparation(conversation: ZeusConversationWithMessagesRecord, attempt: NonNullable<ReturnType<TaskIntegrationAttemptRepository['getByConversationId']>>): Promise<void> {
    const submission = conversationSubmissions.getById(attempt.submissionId);
    if (!submission || submission.conversationId !== conversation.id) throw nativeApiError('ZEUS_NATIVE_ACCEPTANCE_NOT_DURABLE', '冲突处理首条消息不存在。');
    const persistedInput = parseJsonObject(submission.inputJson);
    const context = isNativeApiRecord(persistedInput.context) ? persistedInput.context : {};
    const operationContext = isNativeApiRecord(context.operationContext) ? context.operationContext : {};
    const envelope = isNativeApiRecord(operationContext.conflictPreparation) ? operationContext.conflictPreparation : {};
    const required = (key: string): string => {
      const value = envelope[key];
      if (typeof value !== 'string' || !value) throw nativeApiError('ZEUS_CONFLICT_PREPARATION_ENVELOPE_INVALID', `冲突处理准备信封缺少 ${key}。`);
      return value;
    };
    const integrationId = required('integrationId');
    const conflictPath = required('conflictPath');
    const conflictContent = required('conflictContent');
    const conflictFingerprint = required('conflictFingerprint');
    const skills = readNativeSubmissionSkills(submission);
    if (integrationId !== attempt.integrationId) throw nativeApiError('ZEUS_NATIVE_RESERVED_RESOURCE_CONFLICT', '冲突处理准备信封与业务操作身份不一致。');
    taskIntegrationAttempts.update(attempt.id, { state: 'preparing', lastError: null });
    taskConflictAiOperations.set(attempt.id, { conversationId: conversation.id, submissionId: submission.id, running: false, finalizing: false });
    await db.save();
    const originalSubmissionTerminal = submission.status === 'completed' || submission.status === 'resolved' || submission.status === 'cancelled' || submission.status === 'deleted';
    const generationIdentity = originalSubmissionTerminal ? createHash('sha256').update(`${attempt.id}\0${attempt.targetHeadSha}\0${attempt.taskHeadSha}\0${now().toISOString()}`).digest('hex').slice(0, 24) : null;
    setImmediate(() => {
      void prepareTaskIntegrationAiAttempt({
        attemptId: attempt.id,
        integrationId,
        conflictPath,
        conflictContent,
        conflictFingerprint,
        idempotencyKey: submission.idempotencyKey,
        clientUserMessageId: submission.clientMessageId,
        agentKind: isManagedAgentKind(conversation.agentKind) ? conversation.agentKind : 'codex',
        model: { sourceId: conversation.modelSourceId, modelId: conversation.modelId ?? conversation.providerModel ?? '', displayName: null },
        ...(skills.length ? { skills } : {}),
        ...(generationIdentity
          ? {
              dispatchSubmissionId: `conversation_submission_${generationIdentity}`,
              dispatchIdempotencyKey: `conflict-generation:${generationIdentity}`,
              dispatchClientUserMessageId: `conflict-generation-client:${generationIdentity}`,
            }
          : {}),
      });
    });
  }

  async function failTaskIntegrationAiPreparation(input: { attemptId: string; integrationId: string }, message: string): Promise<void> {
    const attempt = taskIntegrationAttempts.getById(input.attemptId);
    const integration = taskIntegrations.getById(input.integrationId);
    if (!attempt) return;
    taskIntegrationAttempts.update(attempt.id, { state: 'failed', lastError: message });
    if (integration) {
      recordTaskEvent({
        taskId: integration.taskId,
        eventType: 'task.git_integration.ai_prepare_failed',
        title: '冲突处理：准备失败，可在当前会话重试',
        payload: { integrationId: integration.id, attemptId: attempt.id, conversationId: attempt.conversationId, error: message },
      });
    }
    await db.save();
    if (integration) publishRealtimeEvent('task.git_delivery.changed', { taskId: integration.taskId, integrationId: integration.id, conversationId: attempt.conversationId });
  }

  function scheduleTaskIntegrationAiFinalization(operationId: string, conversationId: string): void {
    const operation = taskConflictAiOperations.get(operationId);
    if (!operation || operation.conversationId !== conversationId || operation.finalizing) return;
    operation.finalizing = true;
    void finalizeTaskIntegrationAfterAi(operationId, conversationId).finally(() => {
      const current = taskConflictAiOperations.get(operationId);
      if (!current || current.conversationId !== conversationId) return;
      const attempt = taskIntegrationAttempts.getById(operationId);
      if (attempt && (attempt.state === 'completed' || attempt.state === 'failed' || attempt.state === 'stale')) {
        taskConflictAiOperations.delete(operationId);
        return;
      }
      const integration = taskIntegrations.getById(operationId);
      if (!attempt && (!integration || integration.state !== 'conflicted')) {
        taskConflictAiOperations.delete(operationId);
        return;
      }
      current.finalizing = false;
    });
  }

  async function finalizeTaskIntegrationAfterAi(operationId: string, conversationId: string): Promise<void> {
    /** AI 的后台收尾也使用同一仓库写锁。 */
    const attempt = taskIntegrationAttempts.getById(operationId);
    const integration = taskIntegrations.getById(attempt?.integrationId ?? operationId);
    const workspace = integration ? taskWorkspaces.getById(integration.workspaceId) : undefined;
    if (!integration || !workspace) return;
    await withGitRepositoryOperation(workspace.repositoryPath || projects.getById(workspace.projectId)!.localPath, () =>
      attempt ? finalizeTaskIntegrationAttemptAfterAi(attempt.id, conversationId) : finalizeLegacyTaskIntegrationAfterAi(operationId, conversationId),
    ).catch((error) => {
      // 占用时保持原现场；组合运行会在用户继续时再次核对，不能抢占原操作。
      if ((error as { code?: string }).code !== 'ZEUS_GIT_BUSY') throw error;
    });
  }

  async function finalizeTaskIntegrationAttemptAfterAi(attemptId: string, conversationId: string): Promise<void> {
    const attempt = taskIntegrationAttempts.getById(attemptId);
    if (!attempt || attempt.conversationId !== conversationId || attempt.state === 'completed' || attempt.state === 'failed') return;
    const integration = taskIntegrations.getById(attempt.integrationId);
    if (attempt.state === 'stale') {
      if (integration) await cleanupTaskIntegrationAttemptWorktree(attempt.worktreePath, integration).catch(() => undefined);
      return;
    }
    if (!integration || integration.state !== 'conflicted') {
      taskIntegrationAttempts.update(attempt.id, { state: 'stale', lastError: '目标合入已经由其他尝试完成或失效。' });
      await db.save();
      return;
    }
    try {
      const resolved = resolveTaskIntegrationRequest(integration.taskId, integration.id);
      if ('error' in resolved) throw nativeApiError(resolved.error.error, resolved.error.message);
      const { task, project, workspace } = resolved;
      const repositoryPath = workspace.repositoryPath || project.localPath;
      const [latestTargetHeadSha, latestTaskHeadSha] = await Promise.all([getGitBranchHead(repositoryPath, integration.targetBranch), getGitBranchHead(repositoryPath, workspace.branchName)]);
      if (attempt.targetHeadSha !== latestTargetHeadSha || attempt.taskHeadSha !== latestTaskHeadSha) {
        throw nativeApiError('ZEUS_TASK_INTEGRATION_ATTEMPT_STALE', '来源分支或任务分支已推进，已保留当前冲突处理成果；请在原会话代码交付中审阅并同步最新分支后继续。');
      }
      /** 使用 AI 冲突工作树实际纳入的源和目标提交范围。 */
      const commit = await completeTaskIntegrationCommit({
        integrationPath: attempt.worktreePath,
        mode: integration.mode,
        taskBranch: workspace.branchName,
        taskHeadSha: attempt.taskHeadSha,
        targetBranch: integration.targetBranch,
        targetHeadSha: attempt.targetHeadSha,
      });
      const finalized = await finalizeTaskBranchIntegration({
        repositoryPath,
        integrationPath: attempt.worktreePath,
        targetBranch: integration.targetBranch,
        targetHeadSha: attempt.targetHeadSha,
        resultHeadSha: commit.resultHeadSha,
      });
      /** AI 收尾后若来源草稿又形成新冲突，保留当前尝试作为下一轮处理现场。 */
      const localConflict = finalized.conflictFiles.length > 0;
      /** 无可处理冲突时才进入普通待同步。 */
      const pendingLocalSync = finalized.localSyncStatus === 'pending' && !localConflict;
      if (integration.integrationPath && resolve(integration.integrationPath) !== resolve(attempt.worktreePath)) {
        await cleanupTaskIntegrationWorktree({ repositoryPath: workspace.repositoryPath || project.localPath, integrationPath: integration.integrationPath });
      }
      taskIntegrationAttempts.update(attempt.id, { state: 'completed', resultHeadSha: finalized.resultHeadSha, lastError: null });
      taskIntegrations.update(integration.id, {
        integrationPath: pendingLocalSync || localConflict ? attempt.worktreePath : null,
        resultHeadSha: finalized.resultHeadSha,
        state: localConflict ? 'conflicted' : pendingLocalSync ? 'pending_local_sync' : 'merged',
        localSyncStatus: finalized.localSyncStatus,
        localHeadSha: finalized.localHeadSha,
        localWorktreePath: finalized.localWorktreePath,
        conflictFiles: finalized.conflictFiles,
        lastError: null,
      });
      for (const other of taskIntegrationAttempts.listByIntegration(integration.id)) {
        if (other.id === attempt.id || other.state === 'completed' || other.state === 'failed' || other.state === 'stale') continue;
        taskIntegrationAttempts.update(other.id, { state: 'stale', lastError: '另一条冲突处理尝试已先完成安全落地。' });
      }
      if (localConflict) {
        recordTaskEvent({
          taskId: task.id,
          eventType: 'task.git_integration.conflicted',
          title: '冲突处理：来源工作区草稿仍有冲突待处理',
          payload: { integrationId: integration.id, attemptId: attempt.id, workspaceId: workspace.id, conversationId, targetBranch: integration.targetBranch, conflictFiles: finalized.conflictFiles },
        });
        await db.save();
        publishRealtimeEvent('task.git_delivery.changed', { taskId: task.id, integrationId: integration.id, conversationId });
        return;
      }
      if (pendingLocalSync) {
        recordTaskEvent({
          taskId: task.id,
          eventType: 'task.git_integration.local_sync_pending',
          title: '冲突处理：AI 已解决冲突，合入结果等待同步到本地来源分支',
          payload: { integrationId: integration.id, attemptId: attempt.id, workspaceId: workspace.id, conversationId, targetBranch: integration.targetBranch, resultHeadSha: finalized.resultHeadSha },
        });
        await db.save();
        publishRealtimeEvent('task.git_delivery.changed', { taskId: task.id, integrationId: integration.id, conversationId });
        return;
      }
      /** 隔离结果落地并回收后，同步命名冲突工作区的真实生命周期。 */
      const conflictWorkspaceId = conversations.getRecordById(conversationId)?.workspaceId;
      const conflictWorkspace = conflictWorkspaceId ? taskWorkspaces.getById(conflictWorkspaceId) : undefined;
      if (conflictWorkspace?.kind === 'conflict' && conflictWorkspace.baseWorkspaceId === workspace.id) taskWorkspaces.update(conflictWorkspace.id, { worktreePath: null, headSha: finalized.resultHeadSha, state: 'merged', lastError: null });
      const taskWorktreeReclaimed = integration.targetBranch === workspace.sourceBranch ? await markTaskWorkspaceDelivered(workspace) : false;
      recordTaskEvent({
        taskId: task.id,
        eventType: 'task.git_integration.ai_merged',
        title: `仓库 ${workspace.repositoryName || workspace.repositoryRelativePath} 冲突已处理并合入 ${integration.targetBranch}`,
        payload: {
          integrationId: integration.id,
          attemptId: attempt.id,
          workspaceId: workspace.id,
          conversationId,
          mode: integration.mode,
          sourceDelivered: integration.targetBranch === workspace.sourceBranch,
          taskWorktreeReclaimed,
          remotePushed: false,
          ...finalized,
        },
      });
      await db.save();
      publishRealtimeEvent('task.git_delivery.changed', { taskId: task.id, integrationId: integration.id, conversationId });
    } catch (error) {
      /** 分支推进只使旧候选失效，不能据此删除已暂存或未提交的冲突处理成果。 */
      const stale = isStaleTaskIntegrationError(error) || taskGitErrorCode(error) === 'ZEUS_TASK_INTEGRATION_ATTEMPT_STALE';
      taskIntegrationAttempts.update(attempt.id, {
        state: 'active',
        lastError: error instanceof Error ? error.message : 'AI 本地合入未完成。',
      });
      const latestIntegration = taskIntegrations.getById(attempt.integrationId);
      if (latestIntegration) {
        recordTaskEvent({
          taskId: latestIntegration.taskId,
          eventType: 'task.git_integration.ai_failed',
          title: stale ? '冲突处理：分支已推进，已保留成果等待重新审阅' : '冲突处理：AI 本地合入未完成',
          payload: { integrationId: latestIntegration.id, attemptId: attempt.id, workspaceId: latestIntegration.workspaceId, conversationId, error: error instanceof Error ? error.message : 'AI 本地合入未完成。' },
        });
      }
      await db.save();
      if (latestIntegration) publishRealtimeEvent('task.git_delivery.changed', { taskId: latestIntegration.taskId, integrationId: latestIntegration.id, conversationId });
    }
  }

  /** 过期尝试只能回收干净现场；尚未提交的修改必须留在原命名工作区。 */
  async function cleanupTaskIntegrationAttemptWorktree(worktreePath: string, integration: ZeusTaskIntegrationRecord): Promise<void> {
    const workspace = taskWorkspaces.getById(integration.workspaceId);
    const project = projects.getById(integration.projectId);
    if (!workspace || !project || !existsSync(worktreePath)) return;
    if (!(await getGitWorktreeClean(worktreePath))) throw nativeApiError('ZEUS_TASK_WORKSPACE_DIRTY', '冲突处理现场仍有未提交修改，已保留工作区。');
    await cleanupTaskIntegrationWorktree({ repositoryPath: workspace.repositoryPath || project.localPath, integrationPath: worktreePath });
  }

  async function finalizeLegacyTaskIntegrationAfterAi(integrationId: string, conversationId: string): Promise<void> {
    try {
      const currentIntegration = taskIntegrations.getById(integrationId);
      if (!currentIntegration || currentIntegration.state !== 'conflicted') return;
      const resolved = resolveTaskIntegrationRequest(currentIntegration.taskId, currentIntegration.id);
      if ('error' in resolved) throw nativeApiError(resolved.error.error, resolved.error.message);
      const { task, project, integration, workspace } = resolved;
      if (!integration.integrationPath) throw nativeApiError('ZEUS_TASK_INTEGRATION_PATH_UNAVAILABLE', 'Integration worktree is unavailable.');
      /** AI 续提使用当前候选已核对的任务头。 */
      const taskHeadSha = await assertTaskIntegrationStillCurrent(project, workspace, integration);
      /** 沿用当前 AI 会话关联的合入范围。 */
      const commit = await completeTaskIntegrationCommit({
        integrationPath: integration.integrationPath,
        mode: integration.mode,
        taskBranch: workspace.branchName,
        taskHeadSha,
        targetBranch: integration.targetBranch,
        targetHeadSha: integration.targetHeadSha,
      });
      const finalized = await finalizeTaskBranchIntegration({
        repositoryPath: workspace.repositoryPath || project.localPath,
        integrationPath: integration.integrationPath,
        targetBranch: integration.targetBranch,
        targetHeadSha: integration.targetHeadSha,
        resultHeadSha: commit.resultHeadSha,
      });
      /** 旧 AI 记录也必须把来源草稿冲突投影成可继续处理的冲突态。 */
      const localConflict = finalized.conflictFiles.length > 0;
      /** 无冲突文件的安全阻碍继续使用待同步态。 */
      const pendingLocalSync = finalized.localSyncStatus === 'pending' && !localConflict;
      taskIntegrations.update(integration.id, {
        integrationPath: pendingLocalSync || localConflict ? integration.integrationPath : null,
        resultHeadSha: finalized.resultHeadSha,
        state: localConflict ? 'conflicted' : pendingLocalSync ? 'pending_local_sync' : 'merged',
        localSyncStatus: finalized.localSyncStatus,
        localHeadSha: finalized.localHeadSha,
        localWorktreePath: finalized.localWorktreePath,
        conflictFiles: finalized.conflictFiles,
        lastError: null,
      });
      if (localConflict) {
        recordTaskEvent({
          taskId: task.id,
          eventType: 'task.git_integration.conflicted',
          title: '冲突处理：来源工作区草稿仍有冲突待处理',
          payload: { integrationId: integration.id, workspaceId: workspace.id, conversationId, targetBranch: integration.targetBranch, conflictFiles: finalized.conflictFiles },
        });
        await db.save();
        publishRealtimeEvent('task.git_delivery.changed', { taskId: task.id, integrationId: integration.id, conversationId });
        return;
      }
      if (pendingLocalSync) {
        recordTaskEvent({
          taskId: task.id,
          eventType: 'task.git_integration.local_sync_pending',
          title: '冲突处理：AI 已解决冲突，合入结果等待同步到本地来源分支',
          payload: { integrationId: integration.id, workspaceId: workspace.id, conversationId, targetBranch: integration.targetBranch, resultHeadSha: finalized.resultHeadSha },
        });
        await db.save();
        publishRealtimeEvent('task.git_delivery.changed', { taskId: task.id, integrationId: integration.id, conversationId });
        return;
      }
      const taskWorktreeReclaimed = integration.targetBranch === workspace.sourceBranch ? await markTaskWorkspaceDelivered(workspace) : false;
      recordTaskEvent({
        taskId: task.id,
        eventType: 'task.git_integration.ai_merged',
        title: `仓库 ${workspace.repositoryName || workspace.repositoryRelativePath} 冲突已处理并合入 ${integration.targetBranch}`,
        payload: {
          integrationId: integration.id,
          workspaceId: workspace.id,
          conversationId,
          mode: integration.mode,
          sourceDelivered: integration.targetBranch === workspace.sourceBranch,
          taskWorktreeReclaimed,
          remotePushed: false,
          ...finalized,
        },
      });
      await db.save();
      publishRealtimeEvent('task.git_delivery.changed', { taskId: task.id, integrationId: integration.id, conversationId });
    } catch (error) {
      const integration = taskIntegrations.getById(integrationId);
      if (integration && integration.state !== 'merged') {
        taskIntegrations.update(integration.id, {
          state: isStaleTaskIntegrationError(error) ? 'failed' : 'conflicted',
          lastError: error instanceof Error ? error.message : 'AI 本地合入未完成。',
        });
        recordTaskEvent({
          taskId: integration.taskId,
          eventType: 'task.git_integration.ai_failed',
          title: '冲突处理：AI 本地合入未完成',
          payload: {
            integrationId: integration.id,
            workspaceId: integration.workspaceId,
            conversationId,
            error: error instanceof Error ? error.message : 'AI 本地合入未完成。',
          },
        });
        await db.save();
        publishRealtimeEvent('task.git_delivery.changed', { taskId: integration.taskId, integrationId: integration.id, conversationId });
      }
    }
  }

  return {
    taskPushRepositoryRevision,
    mapTaskRepositoriesWithConcurrency,
    countDirectProjectActiveWritableConversations,
    resolveTaskPushRepositoryCapability,
    resolveTaskPushExecutionCapabilities,
    resolveTaskPushEnvironment,
    assertTaskEnvironmentWritable,
    taskEnvironmentHasActiveWritableConversation,
    assertNestedTaskWorktreesReclaimed,
    nestedTaskWorkspacesWithWorktree,
    markTaskWorkspaceDelivered,
    reclaimDeferredDeliveredAncestors,
    reconcileTaskEnvironmentState,
    countTaskWorkspaceActiveConversations,
    taskWorkspaceIgnoredPaths,
    taskWorkspaceNestedPaths,
    reconcileTaskRepositories,
    projectRepositoryIgnoredPaths,
    readTaskWorkspaceReview,
    summarizeBatchTaskWorkspaceResults,
    readTaskWorkspaceSnapshot,
    unavailableTaskWorkspaceSnapshot,
    listTaskWorkspaceConversations,
    inspectTaskTerminalCleanup,
    prepareConversationArchive,
    taskConversationHasActiveWork,
    closeTaskResourcesForTerminalStatus,
    resolveTaskWorkspaceRequest,
    resolveTaskIntegrationRequest,
    prepareWorkspaceGitCommand,
    executeWorkspaceGitCommand,
    requireWorkspaceGitIdentity,
    workspaceGitReject,
    isWorkspaceGitExplicitRejection,
    sendWorkspaceGitCommandError,
    workspaceGitResponse,
    requirePreparedProject,
    requirePreparedTask,
    requirePreparedWorkspace,
    requirePreparedIntegration,
    executeWorkspaceGitWorkbenchAction,
    executeWorkspaceGitCommitAll,
    executeWorkspaceGitPushAll,
    executeSingleTaskWorkspaceCommit,
    executeSingleTaskWorkspacePush,
    executeTaskWorkspaceStopSessions,
    executeTaskWorkspaceReclaim,
    executeTaskWorkspaceDiscard,
    reclaimPredictedDeliveredAncestors,
    applyDeferredAncestorReclaims,
    executeProjectGitSnapshotCommand,
    executeProjectGitPatchCommand,
    executeTaskPushRepositoryRefreshRemoteCommand,
    executeTaskWorkspaceIntegration,
    executeTaskIntegrationConflictAiSession,
    executeTaskIntegrationConflictResolve,
    executeTaskIntegrationFinalize,
    executeTaskIntegrationPush,
    assertTaskIntegrationStillCurrent,
    isStaleTaskIntegrationError,
    sendTaskGitApiError,
    taskGitErrorCode,
    prepareTaskIntegrationAiAttempt,
    retryTaskIntegrationAiPreparation,
    failTaskIntegrationAiPreparation,
    scheduleTaskIntegrationAiFinalization,
    finalizeTaskIntegrationAfterAi,
    finalizeTaskIntegrationAttemptAfterAi,
    cleanupTaskIntegrationAttemptWorktree,
    finalizeLegacyTaskIntegrationAfterAi,
  };
}

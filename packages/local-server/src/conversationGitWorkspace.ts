import { discoverGitRepositoryRoots, getGitWorktrees, getProjectGitBranchSnapshot, projectGitRepositoryId, readGitBranchSource, readGitBranchSourceHead, withLocalGitObjects } from '@zeus/git-core';
import type { GitEnvironmentSummary } from '@zeus/shared';
import type { ConversationRepository, ConversationSubmissionRepository, ConversationWorktreeRecovery, ConversationWorktreeRecoveryRepository, ZeusProjectRecord } from '@zeus/storage';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { mapWithConcurrency } from './localServerPlatformSupport.js';

/** Git 目录身份查询使用只读子进程，不执行仓库修改。 */
const execute = promisify(execFile);

/** 普通仓库与工作树通过真实公共 Git 目录核对归属。 */
async function commonGitDirectory(cwd: string): Promise<string> {
  const result = await execute('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, timeout: 15_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return realpath(result.stdout.trim());
}

/** 环境范围只需仓库目录和当前分支，未提交更改留给范围确定后的读取。 */
export async function discoverGitEnvironmentRepositories(path: string, onDanglingWorktree?: (relativePath: string) => void) {
  return mapWithConcurrency(await discoverGitRepositoryRoots(path, undefined, undefined, onDanglingWorktree), async (repository) => {
    /** 读取 HEAD 同时核对 Git 根，分离的 HEAD 没有当前分支。 */
    const head = await getProjectGitBranchSnapshot(repository.localPath, false);
    return { ...repository, branch: head.detached ? null : head.branch };
  });
}

/** 只接受 Git 登记的有效工作树；登记路径使用别名时再比较真实路径。 */
export async function isRegisteredWorktree(repositoryPath: string, worktreePath: string): Promise<boolean> {
  /** 裸仓库和已失效的登记均不能作为会话工作树。 */
  const entries = (await getGitWorktrees(repositoryPath)).filter((entry) => !entry.bare && !entry.prunable);
  if (entries.some((entry) => entry.path === worktreePath)) return true;
  /** 单条登记可能已经移除，其余登记仍参与路径别名匹配。 */
  const paths = await Promise.all(entries.map((entry) => realpath(entry.path).catch(() => null)));
  return paths.includes(worktreePath);
}

/** 会话 Git 范围的持久仓库身份前缀。 */
export const conversationGitRepositoryPrefix = 'conversation:';

/** 读取第一次持久提交的执行目录，归档、恢复与 Git 查询使用同一来源。 */
export function conversationExecutionWorkspace(conversationId: string, submissions: Pick<ConversationSubmissionRepository, 'listByConversation'>) {
  for (const submission of submissions.listByConversation(conversationId)) {
    try {
      const context = JSON.parse(submission.inputJson).context as { projectLocalPath?: unknown; executionWorkspaceMode?: unknown } | undefined;
      if (typeof context?.projectLocalPath === 'string' && (context.executionWorkspaceMode === 'worktree' || context.executionWorkspaceMode === 'direct' || context.executionWorkspaceMode === undefined)) return context;
    } catch {
      /* 非执行提交不含目录信息。 */
    }
  }
  return undefined;
}

/** 会话工作区发现结果缓存期限（毫秒）；写入或失效通知会立即清除。 */
const conversationGitWorkspaceCacheTtlMs = 15_000;
/** 最多缓存最近访问的会话工作区成员，防止内存持续增长。 */
const conversationGitWorkspaceCacheLimit = 64;

/** 校验通过的会话工作区快照结构，显式声明避免缓存包装与递归调用形成循环类型推断。 */
export interface ResolvedConversationGitWorkspace {
  id: string;
  name: string;
  relativePath: string;
  localPath: string;
  workspaceMode: 'direct' | 'worktree';
  sourceBranches: NonNullable<GitEnvironmentSummary['sourceBranches']>;
  unavailableRepositories: string[];
  repositories: Array<{
    id: string;
    name: string;
    relativePath: string;
    localPath: string;
    branch: string | null;
    repositoryPath: string;
    managedWorktree: boolean;
  }>;
}

// ponytail: 15s 短 TTL + 写操作失效缓存已校验会话工作树成员；若多进程并发改工作树结构再按事件精确失效。
const conversationGitWorkspaceCache = new Map<string, { projectId: string; value: ResolvedConversationGitWorkspace; expiresAt: number }>();
const pendingConversationGitWorkspaces = new Map<string, Promise<ResolvedConversationGitWorkspace>>();

/** 项目发生 Git 写操作或任务/工作区变更后立即失效会话工作区发现缓存。 */
export function invalidateConversationGitWorkspaceCache(projectId?: string): void {
  if (!projectId) {
    conversationGitWorkspaceCache.clear();
    return;
  }
  for (const [key, entry] of conversationGitWorkspaceCache) {
    if (entry.projectId === projectId) conversationGitWorkspaceCache.delete(key);
  }
}

/** 只认服务端持久化的会话目录；单文件对比和预览复用短期校验结果，避免每次双目录递归扫描。 */
export async function resolveConversationGitWorkspace(
  project: ZeusProjectRecord,
  conversationId: string,
  conversations: Pick<ConversationRepository, 'getRecordById' | 'getDeliveryConflictOrigin'>,
  submissions: Pick<ConversationSubmissionRepository, 'listByConversation'>,
  allowPartialRead = false,
  recovery?: Pick<ConversationWorktreeRecoveryRepository, 'list'>,
): Promise<ResolvedConversationGitWorkspace> {
  const key = JSON.stringify([project.id, project.localPath, conversationId, allowPartialRead, Boolean(recovery)]);
  const cached = conversationGitWorkspaceCache.get(key);
  if (cached && cached.expiresAt > Date.now() && existsSync(cached.value.localPath) && cached.value.repositories.every((repo) => existsSync(join(repo.localPath, '.git')))) {
    return cached.value;
  }
  const pending = pendingConversationGitWorkspaces.get(key);
  if (pending) return pending;
  const read = resolveConversationGitWorkspaceUncached(project, conversationId, conversations, submissions, allowPartialRead, recovery)
    .then((value) => {
      conversationGitWorkspaceCache.delete(key);
      conversationGitWorkspaceCache.set(key, { projectId: project.id, value, expiresAt: Date.now() + conversationGitWorkspaceCacheTtlMs });
      if (conversationGitWorkspaceCache.size > conversationGitWorkspaceCacheLimit) {
        conversationGitWorkspaceCache.delete(conversationGitWorkspaceCache.keys().next().value!);
      }
      return value;
    })
    .finally(() => {
      if (pendingConversationGitWorkspaces.get(key) === read) pendingConversationGitWorkspaces.delete(key);
    });
  pendingConversationGitWorkspaces.set(key, read);
  return read;
}

/** 完整核验会话目录与仓库归属。 */
async function resolveConversationGitWorkspaceUncached(
  project: ZeusProjectRecord,
  conversationId: string,
  conversations: Pick<ConversationRepository, 'getRecordById' | 'getDeliveryConflictOrigin'>,
  submissions: Pick<ConversationSubmissionRepository, 'listByConversation'>,
  allowPartialRead = false,
  recovery?: Pick<ConversationWorktreeRecoveryRepository, 'list'>,
): Promise<ResolvedConversationGitWorkspace> {
  /** 会话目录的业务错误码供交付、归档和恢复识别。 */
  const unavailableCode = 'ZEUS_CONVERSATION_WORKTREE_UNAVAILABLE';
  /** HTTP 409 保留失败原因，供既有私有故障上报链路采集。 */
  const unavailable = (cause?: unknown) => Object.assign(new Error('会话工作目录不存在、已回收或不属于当前项目。', { cause }), { code: unavailableCode, statusCode: 409 });
  const conversation = conversations.getRecordById(conversationId);
  if (!conversation || conversation.projectId !== project.id || conversation.workspaceId || conversation.environmentId) throw unavailable();
  /** 沿用最初持久提交的目录，不从最近命令的 cwd 或客户端路径推断操作范围。 */
  const context = conversationExecutionWorkspace(conversation.id, submissions);
  if (!context || typeof context.projectLocalPath !== 'string') throw unavailable();
  /** 只读工作台保留可用仓库，并返回发现的失效仓库相对路径。 */
  const unavailableRepositories = new Set<string>();
  const discover = (path: string) => discoverGitEnvironmentRepositories(path, allowPartialRead ? (relativePath) => unavailableRepositories.add(relativePath) : undefined);
  try {
    const [root, cwd] = await Promise.all([realpath(project.localPath), realpath(context.projectLocalPath)]);
    /** 交付隔离目录按持久步骤校验，不能用项目相对目录布局判定归属。 */
    const conflict = conversations.getDeliveryConflictOrigin(conversation.id);
    if (conflict) {
      if ((await realpath(conflict.integrationPath)) !== cwd) throw unavailable();
      let originalRepositories: Array<{ id: string; relativePath: string; localPath: string; repositoryPath: string }>;
      try {
        const original = await resolveConversationGitWorkspace(project, conflict.conversationId, conversations, submissions, allowPartialRead, recovery);
        originalRepositories = original.repositories;
      } catch (error) {
        if ((error as { code?: string } | null)?.code !== unavailableCode || !recovery) throw error;
        const recovered = await resolveRecoveredConversationGitRepositories(project, { conversationId: conflict.conversationId }, conversations, submissions, recovery);
        if (!recovered.length) throw error;
        originalRepositories = recovered.map((item) => ({ id: item.id, relativePath: item.relativePath, localPath: item.localPath, repositoryPath: item.localPath }));
      }
      /** 普通目录交付还可使用服务端登记身份，路径必须属于原会话的已验证成员。 */
      const registeredPath = conflict.repositoryPath ? await realpath(conflict.repositoryPath) : null;
      const source = originalRepositories.find(
        (member) => matchesConversationRepositoryId(conflict.repositoryId, conflict.conversationId, member) || projectGitRepositoryId(project.id, member.relativePath) === conflict.repositoryId || member.localPath === registeredPath,
      );
      const member = (await discover(cwd)).find((entry) => entry.localPath === cwd);
      if (!source || !member || (await commonGitDirectory(source.localPath)) !== (await commonGitDirectory(cwd))) throw unavailable();
      if (cwd === (await realpath(source.localPath)) || !(await isRegisteredWorktree(cwd, cwd))) throw unavailable();
      return {
        id: conversationRepositoryId(conversation.id, '.'),
        name: conversation.title || '冲突工作目录',
        relativePath: '.',
        localPath: cwd,
        workspaceMode: 'worktree' as const,
        sourceBranches: [],
        unavailableRepositories: [...unavailableRepositories].sort(),
        repositories: [{ ...member, id: conversationRepositoryId(conversation.id, '.'), repositoryPath: source.repositoryPath, managedWorktree: false }],
      };
    }
    /** 普通模式只能复用所属项目的真实目录，不能借持久上下文指向其他目录。 */
    if (context.executionWorkspaceMode === 'direct' || (context.executionWorkspaceMode === undefined && cwd === root)) {
      if (cwd !== root) throw unavailable();
      const repositories = await discover(cwd);
      if (!repositories.length && unavailableRepositories.size) throw unavailable();
      return {
        id: conversationRepositoryId(conversation.id, '.'),
        name: conversation.title || '会话工作目录',
        relativePath: '.',
        localPath: cwd,
        workspaceMode: 'direct' as const,
        sourceBranches: [],
        unavailableRepositories: [...unavailableRepositories].sort(),
        repositories: repositories.map((repository) => ({ ...repository, repositoryPath: repository.localPath, managedWorktree: false, id: conversationRepositoryId(conversation.id, repository.relativePath) })),
      };
    }
    if (cwd === root) throw unavailable();
    /** 只纳入环境里实际存在的 Git 根，不把容器目录或共享符号链接当仓库。 */
    const [sources, members] = await Promise.all([discover(root), discover(cwd)]);
    if (!members.length) throw unavailable();
    /** 来源项目登记的工作树决定环境身份；新增仓库可操作，但不自动获得回收权限。 */
    const managedPaths = new Set<string>();
    /** 各仓独立核验并行执行，返回顺序仍与发现顺序一致。 */
    const sourceBranches: NonNullable<GitEnvironmentSummary['sourceBranches']> = await Promise.all(
      members.map(async (member) => {
        /** 新增仓库也必须是会话真实目录中的独立 Git 根。 */
        const source = sources.find((entry) => entry.relativePath === member.relativePath);
        /** 发现时已核对 Git 根，这里按真实路径确认成员仍在会话目录内。 */
        const memberPath = await realpath(member.localPath);
        const child = relative(cwd, memberPath);
        if (isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`)) throw unavailable();
        if (source) {
          /** 原项目成员仍须匹配相对布局、工作树登记和公共 Git 身份，不能被新增仓库替换。 */
          if (memberPath === (await realpath(source.localPath)) || !(await isRegisteredWorktree(source.localPath, memberPath))) throw unavailable();
          const [projectGit, workspaceGit] = await Promise.all([commonGitDirectory(source.localPath), commonGitDirectory(memberPath)]);
          if (projectGit !== workspaceGit) throw unavailable();
          managedPaths.add(member.localPath);
        }
        return { repositoryRelativePath: member.relativePath, branch: member.branch ? await readGitBranchSource(member.localPath, member.branch) : null };
      }),
    );
    /** 新增仓库不能单独证明一个任意目录属于当前项目的会话工作树。 */
    if (!managedPaths.size) throw unavailable();
    return {
      id: conversationRepositoryId(conversation.id, '.'),
      name: conversation.title || '会话工作树',
      relativePath: '.',
      localPath: cwd,
      workspaceMode: 'worktree' as const,
      sourceBranches,
      unavailableRepositories: [...unavailableRepositories].sort(),
      repositories: members.map((repository) => ({
        ...repository,
        repositoryPath: sources.find((source) => source.relativePath === repository.relativePath)?.localPath ?? repository.localPath,
        managedWorktree: managedPaths.has(repository.localPath),
        id: conversationRepositoryId(conversation.id, repository.relativePath),
      })),
    };
  } catch (cause) {
    if (cause instanceof Error && 'code' in cause && cause.code === unavailableCode) throw cause;
    throw unavailable(cause);
  }
}

/** 保留可路由的仓库身份，过长子仓使用定长摘要。 */
export function conversationRepositoryId(conversationId: string, relativePath: string): string {
  const prefix = `${conversationGitRepositoryPrefix}${conversationId}`;
  if (!relativePath || relativePath === '.') return prefix;
  const existingId = `${prefix}:${Buffer.from(relativePath).toString('base64url')}`;
  /** Fastify 的默认单参数上限为 100，按 URL 编码后的长度保守判断。 */
  return encodeURIComponent(existingId).length <= 100 ? existingId : `${prefix}:.${createHash('sha256').update(relativePath).digest('hex').slice(0, 24)}`;
}

/** 已保存的交付和冲突记录仍可匹配原仓库；旧后缀只与已核验路径比较。 */
export function matchesConversationRepositoryId(repositoryId: string, conversationId: string, repository: { id: string; relativePath: string }): boolean {
  return repository.id === repositoryId || (repository.relativePath !== '.' && repositoryId === `${conversationGitRepositoryPrefix}${conversationId}:${Buffer.from(repository.relativePath).toString('base64url')}`);
}

/** 恢复引用按项目与原工作树隔离。 */
export function recoveryReferencePrefix(plan: ConversationWorktreeRecovery): string {
  return `refs/zeus/conversation-recovery/${createHash('sha256')
    .update(JSON.stringify([plan.projectId, plan.worktreePath]))
    .digest('hex')}/`;
}

/** 比较起点绑定本次回收记录的分支和提交，避免同一目录的其他快照复用。 */
export function recoverySourceHeadReference(plan: ConversationWorktreeRecovery): string {
  const snapshot = createHash('sha256')
    .update(JSON.stringify([plan.branchName, plan.headSha]))
    .digest('hex');
  return `${recoveryReferencePrefix(plan)}source-head/${snapshot}`;
}

/** 回收记录解析后的单仓状态，供只读审阅与保留分支交付共用。 */
export interface RecoveredConversationGitRepository {
  id: string;
  name: string;
  relativePath: string;
  localPath: string;
  branchName: string;
  headSha: string;
  /** 来源仓库中仍存在的本地分支最新提交；分支已删除或原为分离 HEAD 时为空。 */
  liveHeadSha: string | null;
  /** 原本地分支是否仍保留在来源仓库。 */
  branchRetained: boolean;
  /** 分支创建时记录的来源分支名。 */
  sourceBranch: string | null;
  /** 固定比较起点提交。 */
  sourceHeadSha: string | null;
  /** 保留分支配置的上游引用。 */
  upstream: string | null;
  /** 保留分支相对上游领先的提交数。 */
  ahead: number;
  /** 保留分支相对上游落后的提交数。 */
  behind: number;
  /** 比较与只读预览使用的目标提交，优先保留分支当前头。 */
  targetCommit: string;
}

/** 一次查询同时核对保护起点、本地分支存活及上游领先落后状态。 */
async function readRecoveredBranchState(plan: ConversationWorktreeRecovery): Promise<{
  liveHeadSha: string | null;
  branchRetained: boolean;
  sourceBranch: string | null;
  sourceHeadSha: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
}> {
  if (!plan.branchName) return { liveHeadSha: null, branchRetained: false, sourceBranch: null, sourceHeadSha: null, upstream: null, ahead: 0, behind: 0 };
  /** 成果提交引用存在时，本次比较只使用同一快照固定的起点。 */
  const headReference = `${recoveryReferencePrefix(plan)}${plan.headSha}`;
  const sourceHeadReference = recoverySourceHeadReference(plan);
  const branchReference = `refs/heads/${plan.branchName}`;
  const { stdout } = await execute('git', ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(upstream:short)%09%(upstream:track)', headReference, sourceHeadReference, branchReference], {
    cwd: plan.repositoryPath,
    timeout: 15_000,
    env: { ...process.env, LANG: 'C', LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' },
  });
  const rows = new Map(
    stdout
      .trim()
      .split(/\r?\n/u)
      .filter(Boolean)
      .map((line) => {
        const [ref = '', sha = '', upstream = '', track = ''] = line.split('\t');
        return [ref, { sha, upstream, track }] as const;
      }),
  );
  const headEntry = rows.get(headReference);
  const sourceHeadEntry = rows.get(sourceHeadReference);
  const branchEntry = rows.get(branchReference);
  const liveHeadSha = branchEntry?.sha || null;
  const branchRetained = Boolean(liveHeadSha);
  const upstream = branchEntry?.upstream || null;
  const ahead = Number.parseInt(branchEntry?.track.match(/\bahead (\d+)\b/u)?.[1] ?? '0', 10) || 0;
  const behind = Number.parseInt(branchEntry?.track.match(/\bbehind (\d+)\b/u)?.[1] ?? '0', 10) || 0;
  let sourceHeadSha: string | null = null;
  if (headEntry?.sha === plan.headSha) sourceHeadSha = sourceHeadEntry?.sha || null;
  else if (liveHeadSha === plan.headSha) sourceHeadSha = await withLocalGitObjects(() => readGitBranchSourceHead(plan.repositoryPath, plan.branchName));
  const sourceBranch = await readGitBranchSource(plan.repositoryPath, plan.branchName).catch(() => null);
  return { liveHeadSha, branchRetained, sourceBranch, sourceHeadSha, upstream, ahead, behind };
}

/** 回收记录仅指向项目来源仓库；仅当本地分支仍保留时允许合入、推送与组合交付。 */
export async function resolveRecoveredConversationGitRepositories(
  project: ZeusProjectRecord,
  conversationKey: { conversationId: string } | { repositoryKey: string },
  conversations: Pick<ConversationRepository, 'getRecordById'>,
  submissions: Pick<ConversationSubmissionRepository, 'listByConversation'>,
  recovery: Pick<ConversationWorktreeRecoveryRepository, 'list'>,
): Promise<RecoveredConversationGitRepository[]> {
  const conversation = 'conversationId' in conversationKey ? conversations.getRecordById(conversationKey.conversationId) : conversationForRepositoryKey(conversationKey.repositoryKey, conversations);
  if (!conversation || conversation.projectId !== project.id || conversation.workspaceId || conversation.environmentId) return [];
  const context = conversationExecutionWorkspace(conversation.id, submissions);
  if (typeof context?.projectLocalPath !== 'string' || context.executionWorkspaceMode === 'direct') return [];
  const rootPath = resolve(context.projectLocalPath);
  if (rootPath === resolve(project.localPath)) return [];
  const plans = recovery.list(project.id, rootPath);
  if (!plans.length) return [];
  /** 恢复记录先于物理删除落库，仅当保存的工作树均已移除时使用历史。 */
  const removed = await Promise.all(
    plans.map((plan) =>
      lstat(join(plan.worktreePath, '.git')).then(
        () => false,
        (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
      ),
    ),
  );
  if (!removed.every(Boolean)) return [];
  const sources = await discoverGitRepositoryRoots(project.localPath);
  const repositories = plans.flatMap((plan) => {
    const source = sources.find((candidate) => candidate.localPath === plan.repositoryPath && resolve(rootPath, candidate.relativePath) === plan.worktreePath);
    if (!source || !plan.headSha) return [];
    const id = conversationRepositoryId(conversation.id, source.relativePath);
    if ('repositoryKey' in conversationKey && !matchesConversationRepositoryId(`${conversationGitRepositoryPrefix}${conversationKey.repositoryKey}`, conversation.id, { id, relativePath: source.relativePath })) return [];
    return [{ source, id, plan }];
  });
  /** 单个仓库无法核对起点时，交付窗口仍可读取其他仓库。 */
  return mapWithConcurrency(repositories, async ({ source, id, plan }) => {
    const state = await readRecoveredBranchState(plan).catch(() => ({
      liveHeadSha: null,
      branchRetained: false,
      sourceBranch: null,
      sourceHeadSha: null,
      upstream: null,
      ahead: 0,
      behind: 0,
    }));
    const targetCommit = state.liveHeadSha ?? plan.headSha;
    return {
      ...source,
      id,
      branchName: plan.branchName,
      headSha: targetCommit,
      liveHeadSha: state.liveHeadSha,
      branchRetained: state.branchRetained,
      sourceBranch: state.sourceBranch,
      sourceHeadSha: state.sourceHeadSha,
      upstream: state.upstream,
      ahead: state.ahead,
      behind: state.behind,
      targetCommit,
    };
  });
}

/** 先匹配持久会话 ID，成员后缀只用于匹配仓库身份。 */
function conversationForRepositoryKey(repositoryKey: string, conversations: Pick<ConversationRepository, 'getRecordById'>) {
  return conversations.getRecordById(repositoryKey) ?? conversations.getRecordById(repositoryKey.slice(0, repositoryKey.lastIndexOf(':')));
}

/** 文件和 Git 操作只接受环境内一个已验证仓库，不能向容器目录执行仓库命令。 */
export async function resolveConversationGitRepository(
  project: ZeusProjectRecord,
  repositoryKey: string,
  conversations: Pick<ConversationRepository, 'getRecordById' | 'getDeliveryConflictOrigin'>,
  submissions: Pick<ConversationSubmissionRepository, 'listByConversation'>,
  allowPartialRead = false,
  recovery?: Pick<ConversationWorktreeRecoveryRepository, 'list'>,
) {
  const conversationId = conversationForRepositoryKey(repositoryKey, conversations)?.id ?? repositoryKey;
  const workspace = await resolveConversationGitWorkspace(project, conversationId, conversations, submissions, allowPartialRead, recovery);
  const repository = workspace.repositories.find((member) => matchesConversationRepositoryId(`${conversationGitRepositoryPrefix}${repositoryKey}`, conversationId, member));
  if (!repository) throw Object.assign(new Error('仓库已不存在或不属于当前会话工作目录。'), { code: 'ZEUS_CONVERSATION_WORKTREE_UNAVAILABLE', statusCode: 409 });
  return repository;
}

import { createHash } from 'node:crypto';
import { conversationCommandTypes } from './conversationCommandApplication.js';
import { isAbsolute, relative, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import {
  commandEnvelopeSchemaGeneration,
  conversationDispatchWireCommandTypes,
  canonicalCommandInputJson,
  canSkipTaskMergeWithoutSource,
  gitPushRejectionCause,
  normalizeCommandRunParameters,
  parseWorktreeCleanupConfirmation,
  userFacingErrorCause,
  type CommandDefinition,
  type CommandRun,
  resolveGitDeliveryRootWorkspace,
  gitConflictPreservationInstructions,
  isCodexServiceTierId,
  type CommandScopeKind,
  type GitDeliveryInput,
  type GitDeliverySelection,
  type GitDeliveryRun,
} from '@zeus/shared';
import {
  boundGitDeliveryCommandRunId,
  GitDeliveryRepository,
  CommandDeliveryRepository,
  CommandDefinitionRepository,
  CommandRunRepository,
  type GitDeliveryRunRecord,
  type GitDeliveryStepRecord,
  type GitDeliveryMergeResult,
  type ZeusDatabase,
  type ProjectRepositoryRegistrationRepository,
  type ProjectRepository,
  type TaskRepository,
  type TaskWorkspaceRepository,
  type TaskIntegrationRepository,
  type TaskIntegrationAttemptRepository,
  type ConversationRepository,
  type ConversationSubmissionRepository,
  type ConversationTurnRepository,
  type ConversationWorktreeRecoveryRepository,
  type ZeusConversationRecord,
  type ZeusTaskWorkspaceRecord,
} from '@zeus/storage';
import {
  discoverGitRepositories,
  executeProjectGitAction,
  getProjectGitRepositorySnapshot,
  getGitBranchHead,
  getGitRepositoryContext,
  getGitCommonDirectory,
  getTaskBranchDiffRange,
  startTaskBranchIntegration,
  completeTaskIntegrationCommit,
  finalizeTaskBranchIntegration,
  readTaskIntegrationConflictPaths,
  readTaskIntegrationConflict,
  writeTaskIntegrationResolution,
  writeTaskIntegrationDraft,
  withGitRepositoryOperation,
  withGitOperationSignal,
  type ProjectGitAction,
  type TaskWorkspaceReview,
} from '@zeus/git-core';
import { commandCenterCommandTypes } from './commandCenterCommandApplication.js';
import { AutomationMutationApplication } from './automationMutationApplication.js';
import { matchesConversationRepositoryId, resolveConversationGitWorkspace, resolveRecoveredConversationGitRepositories } from './conversationGitWorkspace.js';
import { readCommitFingerprint } from './gitCommitContext.js';
import { buildGitConflictIntentContext, readConversationConflictRuntimeSelection } from './taskConflictAi.js';
import { hasUnwrittenSubmissionEvidence } from './unboundConversationArchiveApplication.js';
import { workspaceGitCommandTypes, type WorkspaceGitCommandApplication } from './workspaceGitCommandApplication.js';

/** 只读核对远端结果，绝不通过恢复路径推送。 */
const readGit = promisify(execFile);

/** 所有目录均由项目、任务或会话身份解析，不接收外部绝对路径。 */
interface DeliveryExecutionDependencies {
  /** 已认证服务和内部命令入口。 */
  server: FastifyInstance;
  /** 内部请求沿用当前宿主认证。 */
  apiToken: string;
  /** 唯一耐久数据库。 */
  db: ZeusDatabase;
  /** 只读诊断禁止运行。 */
  readOnly: boolean;
  /** 原有项目仓库。 */
  projects: ProjectRepository;
  /** 只接受项目已登记且仍在真实发现范围内的仓库。 */
  projectRepositories: ProjectRepositoryRegistrationRepository;
  /** 原有任务仓库。 */
  tasks: TaskRepository;
  /** 原有任务工作区。 */
  taskWorkspaces: TaskWorkspaceRepository;
  /** 交付预检复用工作区差异读取的父子仓边界。 */
  readTaskWorkspaceReview(workspace: ZeusTaskWorkspaceRecord): Promise<TaskWorkspaceReview>;
  /** 原有合入记录。 */
  taskIntegrations: TaskIntegrationRepository;
  /** AI 冲突会话的当前隔离现场，人工处理不回写旧候选。 */
  taskIntegrationAttempts: TaskIntegrationAttemptRepository;
  /** 真实会话与首发工作目录。 */
  conversations: ConversationRepository;
  /** 会话归属和执行目录来源。 */
  conversationSubmissions: ConversationSubmissionRepository;
  /** 已回收工作树保留分支交付依赖的恢复记录。 */
  conversationWorktreeRecovery?: Pick<ConversationWorktreeRecoveryRepository, 'list'>;
  /** 原轮次用于中断与确认无排队消息时可以续跑。 */
  conversationTurns?: Pick<ConversationTurnRepository, 'getLatestActiveByConversation' | 'listByConversation'>;
  /** 按会话执行入口的规则核对恢复目录。 */
  resolveConflictExecutionRoot?(conversation: ZeusConversationRecord): string | null;
  /** 命令停止回执之后仍等待原进程退出，超时不释放项目队首。 */
  waitForCommandExit?: (runtimeSessionId: string) => Promise<boolean>;
  /** Git 写操作复用现有命令回执。 */
  commands: WorkspaceGitCommandApplication;
  /** 命令预检沿用项目命令权限，执行时仍由命令中心再次校验。 */
  commandSecurity(projectId: string): { allowShell: boolean; allowGitWrite: boolean };
  /** 当前项目可选管理状态。 */
  statusOptions(projectId: string): import('@zeus/shared').TaskManagementStatusDefinition[];
  /** 组合已授权合入时，复用原任务冲突结果落地流程。 */
  finalizeTaskConflict(integrationId: string, conversationId: string): Promise<Record<string, unknown>>;
  /** AI 的真实等待、完成与错误状态。 */
  conversationState(id: string): 'running' | 'waiting' | 'completed' | 'failed';
  /** 进度和通知共用现有实时连接。 */
  publish(type: string, payload: Record<string, unknown>): void;
}

/** 内部解析出的单仓操作边界。 */
interface DeliveryRepositoryContext {
  /** 可修改的真实目录。 */
  path: string;
  /** 显示名。 */
  name: string;
  /** 同一仓库公共写锁使用来源目录，不随任务工作树回收变化。 */
  repositoryPath?: string;
  /** 工作树已回收但本地分支仍保留在来源仓库时的分支身份。 */
  recoveredBranch?: { branchName: string; headSha: string; upstream: string | null };
}

/** 对参数或已知前置条件失败给出明确拒绝，不误报未知写入。 */
function deliveryError(message: string, code = 'ZEUS_GIT_DELIVERY_INVALID', statusCode = 409): Error & { code: string; statusCode: number } {
  return Object.assign(new Error(message), { code, statusCode });
}

/** 稳定身份不含目录、正文或密钥。 */
function deliveryIdentity(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

/** 已发出的请求使用原运行身份，新尝试的身份可安全用于命令日志路径。 */
function postPushCommandRunId(step: GitDeliveryStepRecord): string {
  return boundGitDeliveryCommandRunId(step.result) ?? `command_run_${deliveryIdentity(`${step.id}:${step.attempt}:confirmation`)}`;
}

/** 内部调用和 Renderer 使用同一命令信封协议。 */
export function gitDeliveryCommand(commandType: string, scopeKind: CommandScopeKind, scopeId: string, operationIdentity: string, input: object) {
  return {
    command: {
      schemaGeneration: commandEnvelopeSchemaGeneration,
      commandId: `command_delivery_${deliveryIdentity(operationIdentity)}`,
      commandType,
      actor: { kind: 'system' as const, id: 'git-delivery' },
      scope: { kind: scopeKind, id: scopeId },
      expectedRevision: null,
      idempotencyKey: `${commandType}:${operationIdentity}`,
      issuedAt: '2026-10-15T00:00:00.000Z',
      payload: { operationIdentity, inputSha256: createHash('sha256').update(canonicalCommandInputJson(input)).digest('hex') },
    },
    input,
  };
}

/** 输入边界严格校验固定能力，不将任意 JSON 当作工作流执行。 */
export function parseGitDeliveryInput(value: unknown): GitDeliveryInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw deliveryError('交付配置无效。', undefined, 400);
  /** 逐项验证后才作为类型化请求使用。 */
  const input = value as GitDeliveryInput;
  if (!input.scope || !['task', 'conversation'].includes(input.scope.kind)) throw deliveryError('交付入口无效。', undefined, 400);
  /** 所有身份仅是查找键，绝不作为目录使用。 */
  const scopeId = input.scope.kind === 'task' ? input.scope.taskId : input.scope.conversationId;
  if (typeof scopeId !== 'string' || !scopeId || scopeId.length > 256) throw deliveryError('缺少有效交付对象。', undefined, 400);
  if (!input.settings || ['commit', 'merge', 'push', 'resolveConflicts'].some((key) => typeof input.settings[key as 'commit'] !== 'boolean')) throw deliveryError('组合操作必须明确勾选。', undefined, 400);
  if (input.settings.generateCommitMessage !== undefined && typeof input.settings.generateCommitMessage !== 'boolean') throw deliveryError('AI 提交信息选项无效。', undefined, 400);
  /** 项目偏好只记住命令身份和顺序；本次版本快照必须与实际启用的选择完全一致。 */
  const commandIds = input.settings.postPushCommandIds ?? [];
  if (!Array.isArray(commandIds) || commandIds.length > 50 || commandIds.some((id) => typeof id !== 'string' || !id || id.length > 256) || new Set(commandIds).size !== commandIds.length)
    throw deliveryError('推送后命令选择无效或重复。', undefined, 400);
  /** 未启用推送时保留偏好，不接纳任何命令步骤。 */
  const commandSelections = input.postPushCommands ?? [];
  const activeCommandIds = input.settings.push ? commandIds : [];
  if (
    !Array.isArray(commandSelections) ||
    commandSelections.length !== activeCommandIds.length ||
    commandSelections.some((command, index) => !command || command.commandId !== activeCommandIds[index] || !Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 1)
  )
    throw deliveryError('推送后命令已变化，请重新读取并选择。', undefined, 400);
  /** 已保存的旧运行未启用 AI；新运行必须明确携带可核验的模型快照。 */
  const generation = input.commitMessageGeneration;
  if (
    generation !== undefined &&
    (!generation ||
      !['zh-CN', 'en'].includes(generation.language) ||
      typeof generation.modelRef !== 'string' ||
      !generation.modelRef.trim() ||
      generation.modelRef.length > 2000 ||
      typeof generation.effort !== 'string' ||
      generation.effort.length > 100 ||
      (generation.serviceTier !== null && !isCodexServiceTierId(generation.serviceTier)))
  )
    throw deliveryError('AI 提交信息模型设置无效。', undefined, 400);
  if (!input.settings.commit && !input.settings.merge && !input.settings.push) throw deliveryError('至少选择一个 Git 操作。', undefined, 400);
  if (!['auto', 'full-access'].includes(input.settings.permissionMode)) throw deliveryError('冲突 AI 权限无效。', undefined, 400);
  if (
    (input.settings.skillId !== null && (typeof input.settings.skillId !== 'string' || input.settings.skillId.length > 512)) ||
    (input.settings.finalTaskStatus !== null && (typeof input.settings.finalTaskStatus !== 'string' || !input.settings.finalTaskStatus || input.settings.finalTaskStatus.length > 128))
  )
    throw deliveryError('Skill 或任务状态无效。', undefined, 400);
  if (input.settings.archiveConversation !== undefined && typeof input.settings.archiveConversation !== 'boolean') throw deliveryError('会话归档设置无效。', undefined, 400);
  if (input.settings.archiveConversation && (input.scope.kind !== 'conversation' || input.settings.finalTaskStatus)) throw deliveryError('归档会话与任务状态变更不能同时执行。', undefined, 400);
  if (typeof input.message !== 'string' || input.message.length > 100_000 || !['merge', 'squash'].includes(input.mode)) throw deliveryError('提交说明或合入方式无效。', undefined, 400);
  if (!Array.isArray(input.repositories) || input.repositories.length === 0 || input.repositories.length > 200) throw deliveryError('请选择交付仓库。', undefined, 400);
  /** 重复仓库不能造成相同步骤运行两次。 */
  const ids = new Set<string>();
  for (const repository of input.repositories) {
    if (!repository || typeof repository.repositoryId !== 'string' || !repository.repositoryId || repository.repositoryId.length > 256 || ids.has(repository.repositoryId)) throw deliveryError('仓库身份无效或重复。', undefined, 400);
    ids.add(repository.repositoryId);
    if (
      typeof repository.expectedBranch !== 'string' ||
      !repository.expectedBranch ||
      typeof repository.expectedHeadSha !== 'string' ||
      (repository.expectedHeadSha && !/^[a-f0-9]{40,64}$/u.test(repository.expectedHeadSha)) ||
      typeof repository.mergeBranch !== 'string'
    )
      throw deliveryError('仓库分支快照无效。', undefined, 400);
    if (input.settings.merge && repository.mergeBranch === repository.expectedBranch) throw deliveryError('当前分支与目标分支相同，没有可执行的合入。', undefined, 400);
    if (
      !Array.isArray(repository.paths) ||
      repository.paths.length > 100_000 ||
      repository.paths.some((path) => typeof path !== 'string' || !path || path.includes('\0') || isAbsolute(path) || path.split(/[\\/]/u).some((part) => part === '..' || part === '.git'))
    )
      throw deliveryError('提交文件必须属于选中仓库。', undefined, 400);
    if (input.settings.merge && !repository.mergeBranch && (input.scope.kind !== 'task' || repository.paths.length > 0)) throw deliveryError('请选择要合入的分支。', undefined, 400);
  }
  if (input.settings.commit && input.repositories.some((repository) => repository.paths.length > 0)) {
    if (input.settings.generateCommitMessage) {
      if (!generation) throw deliveryError('请先选择 AI 提交信息使用的模型。', undefined, 400);
    } else if (!input.message.trim()) throw deliveryError('请先填写提交说明。', undefined, 400);
  }
  return {
    scope: input.scope.kind === 'task' ? { kind: 'task', taskId: scopeId } : { kind: 'conversation', conversationId: scopeId },
    settings: {
      commit: input.settings.commit,
      generateCommitMessage: input.settings.generateCommitMessage ?? false,
      merge: input.settings.merge,
      push: input.settings.push,
      ...(input.settings.postPushCommandIds !== undefined ? { postPushCommandIds: [...commandIds] } : {}),
      resolveConflicts: input.settings.resolveConflicts,
      permissionMode: input.settings.permissionMode,
      skillId: input.settings.skillId,
      finalTaskStatus: input.settings.finalTaskStatus,
      ...(input.settings.archiveConversation !== undefined ? { archiveConversation: input.settings.archiveConversation } : {}),
    },
    ...(input.postPushCommands !== undefined ? { postPushCommands: commandSelections.map(({ commandId, expectedRevision }) => ({ commandId, expectedRevision })) } : {}),
    message: input.message,
    ...(generation ? { commitMessageGeneration: { language: generation.language, modelRef: generation.modelRef, effort: generation.effort, serviceTier: generation.serviceTier } } : {}),
    mode: input.mode,
    repositories: input.repositories.map((repository) => ({
      repositoryId: repository.repositoryId,
      expectedBranch: repository.expectedBranch,
      expectedHeadSha: repository.expectedHeadSha,
      mergeBranch: repository.mergeBranch,
      paths: [...new Set(repository.paths)],
    })),
  };
}

/** 项目冲突会话只能使用已接纳步骤拥有的隔离目录。 */
export function resolveGitDeliveryConflictWorkspace(
  db: ZeusDatabase,
  projectId: string,
  stepId: unknown,
): { localPath: string; workspaceMode: 'worktree'; permissionMode: 'auto' | 'full-access'; skillId: string | null; taskId: string | null } {
  if (typeof stepId !== 'string') throw deliveryError('缺少冲突步骤身份。');
  /** 数据库身份来自先前经过范围校验的接纳记录。 */
  const row = db.get<{ runId: string }>('SELECT run_id AS runId FROM git_delivery_steps WHERE id = ?', [stepId]);
  const run = row ? new GitDeliveryRepository(db).get(row.runId) : undefined;
  const step = run?.steps.find((item) => item.id === stepId);
  const merge = step?.result?.merge as GitDeliveryMergeResult | undefined;
  if (!run || run.projectId !== projectId || run.scope.kind !== 'conversation' || step?.action !== 'merge' || (!run.input.settings.resolveConflicts && !step.result?.aiAuthorization) || step.state === 'succeeded' || !merge?.integrationPath)
    throw deliveryError('冲突步骤已失效或不属于当前项目。');
  /** 复用本次已接纳的权限和 Skill 选择，不允许另一个首发请求扩大权限。 */
  const settings = (step.result?.aiAuthorization ?? run.input.settings) as { permissionMode: 'auto' | 'full-access'; skillId?: string | null };
  /** 任务只能沿同项目来源会话取得，客户端不能指定关联任务。 */
  const origin = db.get<{ taskId: string }>('SELECT task.id AS taskId FROM conversations origin JOIN tasks task ON task.id = origin.task_id AND task.project_id = origin.project_id WHERE origin.id = ? AND origin.project_id = ?', [
    run.scope.conversationId,
    projectId,
  ]);
  return { localPath: merge.integrationPath, workspaceMode: 'worktree', permissionMode: settings.permissionMode, skillId: settings.skillId ?? null, taskId: origin?.taskId ?? null };
}

/** 执行器只编排现有交付能力，窗口关闭后仍由宿主持有运行。 */
export class GitDeliveryExecution {
  /** 交付事实与通知查询共用同一仓库。 */
  readonly repository: GitDeliveryRepository;
  /** 正在推进的运行防止定时唤醒重复执行。 */
  private readonly active = new Map<string, Promise<void>>();
  /** 只自动推进本次进程已接纳的运行；重启后的运行等待手动核对。 */
  private readonly authorized = new Set<string>();
  /** 服务退出后不能开始新步骤。 */
  private stopped = false;
  /** 退出时终止当前 Git 进程组，未确认写入由重启恢复核对。 */
  private readonly shutdown = new AbortController();
  /** 仅唤醒等待 AI 或命令的运行，进度仍由真实状态决定。 */
  private timer: ReturnType<typeof setInterval> | undefined;
  /** 已发布的进度投影，无业务变化时不重复广播。 */
  private readonly publishedProgress = new Map<string, string>();
  /** 活跃推进期间到达的终态事件，等待本轮结束后再核对。 */
  private readonly pendingWakeups = new Set<string>();
  /** 一次交付包含 AI 和命令等待，期间始终占用项目队首。 */
  private readonly projectOwners = new Map<string, string>();
  /** 终止结果核实前仍保留项目所有权，不让下一项抢占现场。 */
  private readonly stopping = new Map<string, Promise<void>>();

  /** 注入现有命令与查询能力，不启动额外服务。 */
  constructor(private readonly options: DeliveryExecutionDependencies) {
    this.repository = new GitDeliveryRepository(options.db);
  }

  /** 注册窄接口；接纳与副作用执行分离。 */
  register(): void {
    const { server, db } = this.options;
    /** 复用现有 HTTP 幂等事务实现接纳和手动继续。 */
    const mutations = new AutomationMutationApplication(db);
    /** 所有入口都保持真实项目归属。 */
    const requireRun = (projectId: string, id: string, forWrite = false) => {
      const run = this.repository.get(id);
      if (!run || run.projectId !== projectId) throw deliveryError('交付记录不存在。', 'ZEUS_GIT_DELIVERY_NOT_FOUND', 404);
      if (forWrite) {
        if (this.stopping.has(id)) throw deliveryError('正在终止，请等待当前操作确认结束。');
        if (this.repository.latest(projectId, run.scope)?.id !== id) throw deliveryError('这不是最后一次交付，请处理当前最新记录。', 'ZEUS_GIT_DELIVERY_SUPERSEDED');
        this.assertMergeDirection(run);
      }
      return run;
    };
    /** 共享错误映射，不把接纳失败显示为后台运行。 */
    const fail = (reply: import('fastify').FastifyReply, error: unknown) =>
      reply.code((error as { statusCode?: number }).statusCode ?? 500).send({ error: (error as { code?: string }).code ?? 'ZEUS_GIT_DELIVERY_FAILED', message: error instanceof Error ? error.message : '交付失败。' });
    server.get<{ Params: { projectId: string } }>('/api/projects/:projectId/git-delivery-options', async (request, reply) => {
      if (!this.options.projects.getById(request.params.projectId)) return reply.code(404).send({ message: '项目不存在。' });
      return { statuses: this.options.statusOptions(request.params.projectId), commands: new CommandDefinitionRepository(db).listMerged(request.params.projectId, true) };
    });
    server.get<{ Params: { projectId: string }; Querystring: { scopeId?: string } }>('/api/projects/:projectId/git-delivery-runs', async (request, reply) => {
      try {
        if (!this.options.projects.getById(request.params.projectId)) throw deliveryError('项目不存在。', undefined, 404);
        return { items: this.repository.list(request.params.projectId, request.query.scopeId).map((run) => this.view(run)) };
      } catch (error) {
        return fail(reply, error);
      }
    });
    server.post<{ Params: { projectId: string }; Body: GitDeliveryInput }>('/api/projects/:projectId/git-delivery-runs', async (request, reply) => {
      try {
        this.assertWritable();
        const input = parseGitDeliveryInput(request.body);
        const key = request.headers['idempotency-key'];
        if (typeof key !== 'string' || !/^[a-zA-Z0-9:_-]{8,160}$/u.test(key)) throw deliveryError('运行身份无效。', undefined, 400);
        const stableId = `delivery_${deliveryIdentity(`${request.params.projectId}\0${String(key)}`)}`;
        const previous = this.repository.get(stableId);
        if (previous) {
          if (canonicalCommandInputJson(previous.input) !== canonicalCommandInputJson(input)) throw deliveryError('同一次运行身份不能用于不同输入。');
          return reply.code(202).send(this.view(previous));
        }
        const names: Record<string, string> = {};
        /** 只随已接纳的合入请求保存明确选择的来源。 */
        const confirmedSources = new Map<string, { sourceBranch: string; sourceHeadSha: string }>();
        for (const selection of input.repositories) {
          /** 接纳前校验目标属于该仓库，避免提交完成后才发现目标选错。 */
          const context = await this.resolve(request.params.projectId, input, selection);
          names[selection.repositoryId] = context.name;
          if (input.settings.merge) {
            const workspace = input.scope.kind === 'task' ? this.options.taskWorkspaces.getById(selection.repositoryId) : undefined;
            if (!selection.mergeBranch || (workspace && !workspace.sourceBranch)) {
              if (!workspace || !['ready', 'reclaimed'].includes(workspace.state) || (!workspace.worktreePath && workspace.state !== 'reclaimed')) throw deliveryError(`${context.name} 的任务分支不可用，请重新读取。`);
              const review = workspace.worktreePath ? await this.options.readTaskWorkspaceReview(workspace) : null;
              const taskHead = review ? review.headSha : await getGitBranchHead(context.repositoryPath ?? context.path, workspace.branchName);
              if ((review?.branch ?? workspace.branchName) !== workspace.branchName || workspace.branchName !== selection.expectedBranch || taskHead !== selection.expectedHeadSha)
                throw deliveryError(`${context.name} 的分支或 HEAD 已变化，请重新审阅。`);
              if (!selection.mergeBranch) {
                if (!canSkipTaskMergeWithoutSource(workspace, review, taskHead)) throw deliveryError(`请先确认 ${context.name} 的来源分支。`);
                continue;
              }
            }
            const repository = await getGitRepositoryContext(context.repositoryPath ?? context.path);
            const unborn = !repository.detached && !repository.headSha && repository.branch === selection.mergeBranch;
            if (!repository.localBranches.includes(selection.mergeBranch) && !unborn) throw deliveryError('所选目标分支在本地不存在，请刷新后重新选择。');
            if (workspace && !workspace.sourceBranch) {
              const sourceHeadSha = workspace.sourceHeadSha || (selection.expectedHeadSha ? (await getTaskBranchDiffRange(repository.topLevel, selection.mergeBranch, workspace.branchName)).mergeBaseSha : '');
              confirmedSources.set(workspace.id, { sourceBranch: selection.mergeBranch, sourceHeadSha });
            }
          }
        }
        await this.assertTaskRepositorySelections(input);
        for (const selection of input.postPushCommands ?? []) names[selection.commandId] = this.requirePostPushCommand(request.params.projectId, selection).title;
        const taskId = input.scope.kind === 'task' ? input.scope.taskId : this.options.conversations.getRecordById(input.scope.conversationId)?.taskId;
        const task = taskId ? this.options.tasks.getById(taskId) : null;
        if (input.settings.finalTaskStatus && (!task || task.projectId !== request.params.projectId)) throw deliveryError('当前会话未关联本项目任务，不能变更任务状态。', undefined, 400);
        if (input.settings.archiveConversation && taskId) throw deliveryError('关联任务的会话应使用任务状态收尾。', undefined, 400);
        if (input.settings.finalTaskStatus && !this.options.statusOptions(request.params.projectId).some((status) => status.id === input.settings.finalTaskStatus)) throw deliveryError('所选任务状态已不存在，请重新设置。');
        const result = mutations.execute({ method: 'POST', url: request.url, body: input, key }, () => {
          for (const [id, source] of confirmedSources) {
            if (!this.options.taskWorkspaces.confirmSource(id, source)) throw deliveryError('任务仓库来源已变化，请重新读取。');
          }
          return { statusCode: 202, body: this.repository.view(this.repository.create(stableId, request.params.projectId, input, names, task?.managementStatus ?? null, taskId)) };
        });
        const run = result.body as GitDeliveryRun;
        this.authorized.add(run.id);
        setImmediate(() => this.kick(run.id));
        this.changed(run.id);
        return reply.code(result.statusCode).send(this.view(requireRun(request.params.projectId, run.id)));
      } catch (error) {
        return fail(reply, error);
      }
    });
    server.post<{ Params: { projectId: string; runId: string }; Body: { confirmWorktreeCleanup?: boolean } }>('/api/projects/:projectId/git-delivery-runs/:runId/resume', async (request, reply) => {
      try {
        this.assertWritable();
        const run = requireRun(request.params.projectId, request.params.runId, true);
        if (this.active.has(run.id) || this.authorized.has(run.id) || run.state === 'succeeded') return reply.code(202).send(this.view(run));
        let accepted = false;
        const result = mutations.execute({ method: 'POST', url: request.url, body: request.body, key: request.headers['idempotency-key'] }, () => {
          accepted = true;
          for (const step of run.steps) {
            if (step.result?.deliveryStopped) {
              step.result = { ...step.result, deliveryStopped: false };
              step.message = null;
              this.repository.updateStep(step, {});
            }
            if (step.state === 'attention') {
              /** 只有明确未完成的同步阶段可以重做，其余成功回执保持不变。 */
              const phases = { ...((step.result?.phases as Record<string, Record<string, unknown>>) ?? {}) };
              const final = phases.finalize;
              const aiFinal = phases.ai_finalize;
              if (aiFinal && (aiFinal.integration as { state?: string } | undefined)?.state !== 'merged') delete phases.ai_finalize;
              if (final && final.localSyncStatus !== 'synced' && (final.integration as { state?: string } | undefined)?.state !== 'merged') delete phases.finalize;
              // 命令只有明确失败后才接受再次运行；成功 Git 步骤及旧命令运行记录保持不变。
              if (step.action === 'command') {
                this.repository.updateStep(step, { state: 'pending', attempt: step.attempt + 1, commandId: null, message: null, result: null });
                continue;
              }
              this.repository.updateStep(step, {
                state: 'pending',
                attempt: step.attempt + 1,
                message: null,
                result: {
                  ...step.result,
                  phases,
                  commitMessageFailed: undefined,
                  ...(step.result?.cleanupConfirmation && request.body?.confirmWorktreeCleanup === true ? { cleanupConfirmation: undefined, confirmWorktreeCleanup: true } : {}),
                },
              });
            }
          }
          this.repository.updateState(run.id, 'queued');
          return { statusCode: 202, body: this.repository.view(this.repository.get(run.id)!) };
        });
        if (accepted) {
          this.authorized.add(run.id);
          setImmediate(() => this.kick(run.id));
        }
        this.changed(run.id);
        return reply.code(result.statusCode).send(this.view(this.repository.get(run.id)!));
      } catch (error) {
        return fail(reply, error);
      }
    });
    server.post<{ Params: { projectId: string; runId: string }; Body: Record<string, never> }>('/api/projects/:projectId/git-delivery-runs/:runId/stop', async (request, reply) => {
      try {
        this.assertWritable();
        const run = requireRun(request.params.projectId, request.params.runId);
        if (run.state === 'succeeded' || this.stopping.has(run.id) || this.repository.view(run).stopped) return reply.code(202).send(this.view(run));
        let accepted = false;
        mutations.execute({ method: 'POST', url: request.url, body: request.body, key: request.headers['idempotency-key'] }, () => {
          accepted = true;
          this.repository.updateState(run.id, 'attention');
          return { statusCode: 202, body: { id: run.id } };
        });
        if (accepted) this.requestStop(run.id);
        return reply.code(202).send(this.view(this.repository.get(run.id)!));
      } catch (error) {
        return fail(reply, error);
      }
    });
    server.get<{ Params: { projectId: string; runId: string; stepId: string }; Querystring: { path?: string } }>('/api/projects/:projectId/git-delivery-runs/:runId/steps/:stepId/conflict', async (request, reply) => {
      try {
        const run = requireRun(request.params.projectId, request.params.runId);
        const step = run.steps.find((item) => item.id === request.params.stepId);
        if (!step) throw deliveryError('冲突步骤不存在。');
        if (step.integrationId && run.scope.kind === 'task') {
          const integration = this.options.taskIntegrations.getById(step.integrationId);
          const attempt = step.conversationId ? this.options.taskIntegrationAttempts.getByConversationId(step.conversationId) : undefined;
          const path = attempt?.integrationId === integration?.id && attempt?.state !== 'stale' ? attempt?.worktreePath : integration?.integrationPath;
          if (!integration || !path) throw deliveryError('原冲突现场不可用。');
          return {
            files: await readTaskIntegrationConflictPaths(path),
            sourceBranch: this.options.taskWorkspaces.getById(integration.workspaceId)?.branchName ?? '',
            targetBranch: integration.targetBranch,
            file: request.query.path ? await readTaskIntegrationConflict(path, request.query.path) : null,
          };
        }
        const merge = step.result?.merge as GitDeliveryMergeResult | undefined;
        if (!merge) throw deliveryError('冲突现场不存在。');
        const files = await readTaskIntegrationConflictPaths(merge.integrationPath);
        return { files, sourceBranch: merge.sourceBranch, targetBranch: merge.targetBranch, file: request.query.path ? await readTaskIntegrationConflict(merge.integrationPath, request.query.path) : null };
      } catch (error) {
        return fail(reply, error);
      }
    });
    server.put<{ Params: { projectId: string; runId: string; stepId: string }; Body: { path: string; content: string; fingerprint: string } }>(
      '/api/projects/:projectId/git-delivery-runs/:runId/steps/:stepId/conflict',
      async (request, reply) => {
        try {
          this.assertWritable();
          const run = requireRun(request.params.projectId, request.params.runId, true);
          const step = run.steps.find((item) => item.id === request.params.stepId);
          const merge = step?.result?.merge as GitDeliveryMergeResult | undefined;
          const taskIntegration = step?.integrationId ? this.options.taskIntegrations.getById(step.integrationId) : undefined;
          const attempt = step?.conversationId ? this.options.taskIntegrationAttempts.getByConversationId(step.conversationId) : undefined;
          const integrationPath = merge?.integrationPath ?? (attempt && attempt.integrationId === taskIntegration?.id && attempt.state !== 'stale' ? attempt.worktreePath : taskIntegration?.integrationPath);
          if (!step || step.action !== 'merge' || !['attention', 'waiting'].includes(step.state) || !integrationPath || (step.conversationId && ['running', 'waiting'].includes(this.options.conversationState(step.conversationId))))
            throw deliveryError('请先在原冲突会话停止 AI，再进行人工处理；也请确认冲突现场仍然存在。');
          return await withGitRepositoryOperation(integrationPath, async () => {
            const current = await readTaskIntegrationConflict(integrationPath, request.body.path);
            if (current.fingerprint !== request.body.fingerprint) throw deliveryError('冲突现场已变化，请重新读取。');
            if (typeof request.body.content !== 'string') throw deliveryError('冲突内容无效。', undefined, 400);
            const result = await this.external(run, step, `resolve:${request.body.fingerprint}`, request.body, () => writeTaskIntegrationResolution(integrationPath, request.body.path, request.body.content));
            this.repository.updateStep(this.step(step), { result: { ...this.step(step).result, manualResolution: true } });
            return result;
          });
        } catch (error) {
          return fail(reply, error);
        }
      },
    );
    server.post<{ Params: { projectId: string; runId: string; stepId: string }; Body: { path: string; content: string; fingerprint: string; permissionMode: 'auto' | 'full-access'; skillId?: string } }>(
      '/api/projects/:projectId/git-delivery-runs/:runId/steps/:stepId/ai',
      async (request, reply) => {
        try {
          this.assertWritable();
          const run = requireRun(request.params.projectId, request.params.runId, true);
          const step = run.steps.find((item) => item.id === request.params.stepId);
          if (!step || step.action !== 'merge' || step.state !== 'attention' || this.active.has(run.id) || step.conversationId) throw deliveryError('请打开已有冲突会话，或等待当前操作完成。');
          if (!['auto', 'full-access'].includes(request.body.permissionMode) || typeof request.body.path !== 'string' || typeof request.body.content !== 'string' || typeof request.body.fingerprint !== 'string')
            throw deliveryError('冲突 AI 请求无效。', undefined, 400);
          const result = mutations.execute({ method: 'POST', url: request.url, body: request.body, key: request.headers['idempotency-key'] }, () => {
            for (const current of run.steps) if (current.result?.deliveryStopped) this.repository.updateStep(current, { result: { ...current.result, deliveryStopped: false } });
            for (const pending of run.steps.filter((item) => item.action === 'merge' && (item.state === 'attention' || item.state === 'pending') && !item.conversationId)) {
              /** 权限覆盖本次交付全部冲突仓库，手工草稿只属于当前确切步骤。 */
              const authorization = pending.id === step.id ? request.body : { permissionMode: request.body.permissionMode, skillId: request.body.skillId, path: '', content: '', fingerprint: '' };
              this.repository.updateStep(pending, { state: 'pending', message: null, result: { ...pending.result, aiAuthorization: authorization, manualResolution: false } });
            }
            this.repository.updateState(run.id, 'queued');
            return { statusCode: 202, body: this.repository.view(this.repository.get(run.id)!) };
          });
          this.authorized.add(run.id);
          setImmediate(() => this.kick(run.id));
          return reply.code(result.statusCode).send(result.body);
        } catch (error) {
          return fail(reply, error);
        }
      },
    );
  }

  /** 恢复只读取已保存事实，未知步骤不盲目重放。 */
  recover(): void {
    if (this.options.readOnly) return;
    /** 包含已完成运行的旧冲突会话，按持久交付身份补齐任务关联。 */
    for (const row of this.options.db.select<{ id: string }>(
      'SELECT DISTINCT conversation.id FROM conversations conversation JOIN git_delivery_steps step ON step.conversation_id = conversation.id WHERE conversation.task_id IS NULL AND step.action = ?',
      ['merge'],
    ))
      this.options.conversations.attachDeliveryConflictTask(row.id);
    for (const run of this.repository.unfinished()) {
      for (const step of run.steps) {
        if (step.action === 'push' && step.commandId && (step.state === 'running' || step.state === 'unknown')) {
          /** 原命令保留了 Git 拒绝的证据时，可在启动时恢复失败原因。 */
          const receipt = this.options.commands.inspectOutcome(step.commandId)?.attempts.at(-1)?.receipt;
          const evidence = receipt?.evidenceJson ? (JSON.parse(receipt.evidenceJson) as { error?: unknown }) : undefined;
          const rejection = receipt?.outcome === 'explicitly_rejected' && evidence?.error ? userFacingErrorCause(evidence.error) : gitPushRejectionCause(evidence?.error);
          if (rejection) {
            this.repository.updateStep(step, { state: 'attention', message: rejection.message });
            continue;
          }
        }
        if (step.state === 'running') this.repository.updateStep(step, { state: 'unknown', message: '宿主已重启，请继续以核对原命令结果。' });
      }
      this.repository.updateState(run.id, 'attention');
    }
    // 事件遗漏时只核对已授权运行的 AI 和命令状态，不扫描 Git 或重复推进仍在等待的运行。
    this.timer ??= setInterval(() => this.wakeWaiting(), 30_000);
    this.timer.unref();
  }

  /** 会话或命令状态变化唤醒关联交付，仍在运行的步骤不重复推进。 */
  wakeWaiting(conversationId?: string): void {
    if (this.stopped) return;
    /** 停止回执迟到时只核对原运行，原进程确认退出后自动释放队列。 */
    for (const id of this.projectOwners.values()) {
      if (this.authorized.has(id) || this.active.has(id) || this.stopping.has(id)) continue;
      const run = this.repository.get(id);
      if (run && (!conversationId || run.steps.some((step) => step.conversationId === conversationId))) this.requestStop(id);
    }
    for (const id of this.authorized) {
      /** 每次读取当前步骤，不能沿用上一次冲突会话身份。 */
      const run = this.repository.get(id);
      if (
        !run?.steps.some((step) => {
          if (step.state !== 'waiting') return false;
          if (step.action === 'command' && !conversationId) {
            /** 只有命令进入终态或记录缺失才唤醒，不反复刷新仍在运行的进程。 */
            const command = new CommandRunRepository(this.options.db).getById(postPushCommandRunId(step));
            return !command || !['starting', 'running', 'stopping'].includes(command.status);
          }
          return step.conversationId && (!conversationId || step.conversationId === conversationId) && this.options.conversationState(step.conversationId) !== 'running';
        })
      )
        continue;
      if (this.active.has(id)) this.pendingWakeups.add(id);
      else this.kick(id);
    }
  }

  /** 退出时等待已开始的有界操作落盘，不能在数据库关闭后继续下一步。 */
  async close(): Promise<void> {
    this.stopped = true;
    this.shutdown.abort();
    clearInterval(this.timer);
    await Promise.allSettled([...this.active.values(), ...this.stopping.values()]);
  }

  /** 每个项目只推进队首；继续运行按新的接纳时间排到队尾。 */
  private releaseProject(projectId: string, id: string): void {
    if (this.projectOwners.get(projectId) === id) this.projectOwners.delete(projectId);
    if (this.stopped || this.projectOwners.has(projectId)) return;
    for (const candidate of this.authorized) {
      if (this.repository.get(candidate)?.projectId !== projectId) continue;
      this.kick(candidate);
      return;
    }
  }

  /** 终止只撤销尚未发出的写入；已开始的操作先保存原回执，再停止关联进程。 */
  private requestStop(id: string): void {
    this.authorized.delete(id);
    this.pendingWakeups.delete(id);
    const work = (async () => {
      await this.active.get(id);
      const run = this.repository.get(id)!;
      await this.stopBackgroundWork(run);
      const remaining = this.repository.get(id)!.steps.find((step) => step.state !== 'succeeded');
      if (remaining) {
        this.repository.updateStep(remaining, { state: remaining.state === 'unknown' ? 'unknown' : 'attention', message: remaining.message || '已终止，可继续未完成步骤。', result: { ...remaining.result, deliveryStopped: true } });
        this.repository.updateState(id, 'attention');
      } else this.repository.updateState(id, 'succeeded');
    })();
    this.stopping.set(id, work);
    this.changed(id);
    void work.then(
      () => {
        this.stopping.delete(id);
        this.changed(id);
        this.releaseProject(this.repository.get(id)!.projectId, id);
      },
      (error: unknown) => {
        this.stopping.delete(id);
        const run = this.repository.get(id)!;
        const step = run.steps.find((item) => item.state !== 'succeeded');
        if (step) this.repository.updateStep(step, { message: error instanceof Error ? error.message : '终止结果尚未确认，请重新终止或核对原运行。' });
        this.repository.updateState(id, 'attention');
        this.changed(id);
        // 未确认停止时保留项目队首，避免后台进程与下一项同时写入。
      },
    );
  }

  /** 关联命令和冲突 AI 使用各自现有的停止协议及稳定操作身份。 */
  private async stopBackgroundWork(run: GitDeliveryRunRecord): Promise<void> {
    for (const step of run.steps) {
      if (step.state === 'succeeded') continue;
      if (step.action === 'command') {
        const command = new CommandRunRepository(this.options.db).getById(postPushCommandRunId(step));
        if (command && ['starting', 'running', 'stopping'].includes(command.status)) {
          if (command.status !== 'running') throw deliveryError('命令尚未确认停止，请在命令页核对原运行后继续。');
          await this.http('POST', `/api/command-runs/${encodeURIComponent(command.id)}/stop`, gitDeliveryCommand(commandCenterCommandTypes.runStop, 'command_run', command.id, `${run.id}:${step.id}:${step.attempt}:stop`, {}));
          const stopped = new CommandRunRepository(this.options.db).getById(command.id);
          if (!stopped || ['starting', 'running', 'stopping'].includes(stopped.status)) throw deliveryError('命令停止结果尚未确认，请核对原运行。');
        }
        const observed = command ? new CommandRunRepository(this.options.db).getById(command.id) : undefined;
        if (observed && observed.status !== 'pending_confirmation') {
          if (observed.runtimeSessionId && !(await this.options.waitForCommandExit?.(observed.runtimeSessionId))) throw deliveryError('命令进程尚未确认退出，请等待停止结果。');
          this.observePostPushCommand(step, observed);
        }
      }
      /** 暂停可确认未发送的消息，保留原提交、队列位置与执行快照。 */
      const conversationId = step.conversationId;
      if (!conversationId || !['running', 'waiting'].includes(this.options.conversationState(conversationId))) continue;
      const deliveries = new CommandDeliveryRepository(this.options.db);
      const queued = this.options.conversationSubmissions.listDispatchQueueByConversation(conversationId).filter((submission) => submission.status === 'queued' && hasUnwrittenSubmissionEvidence(deliveries, submission));
      const current = this.step(step);
      this.options.db.transaction(() => {
        for (const submission of queued) this.options.conversationSubmissions.updateStatus(submission.id, 'paused', { pausedReason: 'interrupted' });
        this.repository.updateStep(current, { state: current.state === 'unknown' ? 'unknown' : 'attention', result: { ...current.result, resumeStoppedConversation: true } });
      });
      await this.options.db.save();
      if (queued.length > 0) this.options.publish('conversation.queue.changed', { conversationId, queueDispatchRequested: false });
      const base = `/api/projects/${encodeURIComponent(run.projectId)}/conversations/${encodeURIComponent(conversationId)}`;
      const turn = this.options.conversationTurns?.getLatestActiveByConversation(conversationId);
      if (turn) {
        /** 和会话停止入口一致，请求地址和命令信封必须指向同一轮次。 */
        const turnId = turn.providerTurnId ?? turn.id;
        await this.http('POST', `${base}/turns/${encodeURIComponent(turnId)}/interrupt`, gitDeliveryCommand(conversationDispatchWireCommandTypes.turnInterrupt, 'turn', turnId, `${run.id}:${step.attempt}:${turn.id}:stop`, {}));
      }
      /** 接纳中断不等于进程已退出，确认前不能释放项目队首。 */
      const deadline = Date.now() + 10_000;
      while (['running', 'waiting'].includes(this.options.conversationState(conversationId))) {
        if (Date.now() >= deadline) throw deliveryError('冲突 AI 的停止结果尚未确认，请核对原会话。');
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }

  /** 终止中的投影来自当前执行器，已终止标记继续读取耐久步骤结果。 */
  private view(run: GitDeliveryRunRecord): GitDeliveryRun {
    return { ...this.repository.view(run), stopping: this.stopping.has(run.id) };
  }

  /** 同一运行最多一轮推进，仓库之间保留独立结果。 */
  private kick(id: string): void {
    if (this.stopped || !this.authorized.has(id) || this.active.has(id) || this.stopping.has(id)) return;
    const run = this.repository.get(id);
    if (!run || run.state === 'succeeded') {
      this.authorized.delete(id);
      return;
    }
    const owner = this.projectOwners.get(run.projectId);
    if (owner && owner !== id) return;
    this.projectOwners.set(run.projectId, id);
    const work = withGitOperationSignal(this.shutdown.signal, () => this.advance(run))
      .catch((error) => {
        this.authorized.delete(id);
        for (const step of this.repository.get(id)?.steps ?? []) if (step.state === 'running') this.repository.updateStep(step, { state: 'unknown', message: error instanceof Error ? error.message : '结果需要核对。' });
        this.repository.updateState(id, 'attention');
      })
      .finally(() => {
        this.active.delete(id);
        this.changed(id);
        if (this.pendingWakeups.delete(id)) this.wakeWaiting();
        if (!this.authorized.has(id)) this.publishedProgress.delete(id);
        if (!this.authorized.has(id) && !this.stopping.has(id)) this.releaseProject(run.projectId, id);
      });
    this.active.set(id, work);
  }

  /** 旧会话交付曾把来源合入当前分支；保留其回执与隔离目录，禁止反向结果继续进入推送或收尾。 */
  private assertMergeDirection(run: GitDeliveryRunRecord): void {
    if (run.scope.kind !== 'conversation' || !run.input.settings.merge) return;
    for (const selection of run.input.repositories) {
      /** 优先使用完整候选；崩溃恢复可能暂时只有已接纳的 Git 回执。 */
      const step = run.steps.find((candidate) => candidate.repositoryId === selection.repositoryId && candidate.action === 'merge');
      const merge = step?.result?.merge as GitDeliveryMergeResult | undefined;
      const started = (step?.result?.phases as Record<string, Record<string, unknown>> | undefined)?.merge;
      if (!merge && !started && step?.state !== 'succeeded') continue;
      if ((merge?.sourceBranch ?? started?.taskBranch) !== selection.expectedBranch || (merge?.targetBranch ?? started?.targetBranch) !== selection.mergeBranch)
        throw deliveryError(
          `${step?.repositoryName ?? selection.repositoryId} 的旧交付结果不是“${selection.expectedBranch} → ${selection.mergeBranch}”。原结果已保留，请重新发起交付，不能继续复用这次运行。`,
          'ZEUS_GIT_DELIVERY_MERGE_DIRECTION_CHANGED',
        );
    }
  }

  /** 每仓依次推进，失败仓库不阻塞其他仓库。 */
  private async advance(run: GitDeliveryRunRecord): Promise<void> {
    this.assertMergeDirection(run);
    this.repository.updateState(run.id, 'running');
    this.changed(run.id);
    await Promise.all(
      run.input.repositories.map(async (selection) => {
        // 推送后命令等待期间不重读已成功仓库，已完成的 Git 操作不再次进入执行链。
        if (
          this.repository
            .get(run.id)!
            .steps.filter((step) => step.repositoryId === selection.repositoryId)
            .every((step) => step.state === 'succeeded')
        )
          return;
        try {
          const context = await this.resolve(run.projectId, run.input, selection);
          await withGitRepositoryOperation(context.repositoryPath ?? context.path, async () => {
            for (const original of this.repository.get(run.id)!.steps.filter((step) => step.repositoryId === selection.repositoryId)) {
              if (this.stopped || !this.authorized.has(run.id)) return;
              if (original.state === 'succeeded') continue;
              if (original.state === 'attention') return;
              if (original.state === 'waiting' && original.conversationId && this.options.conversationState(original.conversationId) === 'running') return;
              try {
                if (!(await this.executeStep(run, original, selection, context))) return;
                this.changed(run.id);
              } catch (error) {
                const step = this.step(original);
                const message = error instanceof Error ? error.message : '交付操作失败。';
                /** 生成阶段由执行路径确认，底层错误仍作为原因保存。 */
                const code = (error as { code?: string } | null)?.code;
                /** 生成失败发生在 Git 写入前，模型响应未知也可以重试生成。 */
                const commitMessageFailed = code === 'ZEUS_GIT_COMMIT_MESSAGE_FAILED';
                const unknown = step.state === 'unknown' || (!commitMessageFailed && /OUTCOME_UNKNOWN|RESULT_MISSING|结果未知/u.test(`${code ?? ''} ${message}`));
                this.repository.updateStep(step, { state: unknown ? 'unknown' : 'attention', message, ...(commitMessageFailed ? { result: { ...step.result, commitMessageFailed } } : {}) });
                return;
              } finally {
                /** 已执行或尝试写入的步骤使真实仓库状态失效，等待 AI 的检查不会进入这里反复运行。 */
                this.options.publish('project.git.changed', { projectId: run.projectId, repositoryId: selection.repositoryId, ...(run.scope.kind === 'task' ? { taskId: run.scope.taskId } : { conversationId: run.scope.conversationId }) });
              }
            }
          });
        } catch (error) {
          const first = this.repository.get(run.id)!.steps.find((step) => step.repositoryId === selection.repositoryId && step.state !== 'succeeded');
          if (first) this.repository.updateStep(first, { state: first.state === 'unknown' ? 'unknown' : 'attention', message: error instanceof Error ? error.message : '仓库不可用。' });
        }
      }),
    );
    let current = this.repository.get(run.id)!;
    if (!this.stopped && this.authorized.has(run.id) && current.steps.filter((step) => step.repositoryId !== null).every((step) => step.state === 'succeeded')) {
      await this.advancePostPushCommands(current);
      current = this.repository.get(run.id)!;
    }
    if (!this.stopped && this.authorized.has(run.id) && current.steps.filter((step) => step.action !== 'task_status' && step.action !== 'conversation_archive').every((step) => step.state === 'succeeded')) {
      const status = current.steps.find((step) => step.action === 'task_status' || step.action === 'conversation_archive');
      if (status && status.state !== 'succeeded' && status.state !== 'attention') {
        try {
          if (status.action === 'conversation_archive') await this.archiveConversation(current, status);
          else await this.changeTaskStatus(current, status);
        } catch (error) {
          const latest = this.step(status);
          const details = (error as { details?: Record<string, unknown> }).details;
          this.repository.updateStep(latest, {
            state: /OUTCOME_UNKNOWN|RESULT_MISSING/u.test(String((error as { code?: string }).code)) ? 'unknown' : 'attention',
            message: error instanceof Error ? error.message : '交付收尾失败。',
            ...(['ZEUS_TASK_WORKTREE_CLEANUP_CONFIRMATION_REQUIRED', 'ZEUS_CONVERSATION_WORKTREE_CLEANUP_CONFIRMATION_REQUIRED'].includes(String(details?.error))
              ? {
                  result: {
                    ...latest.result,
                    cleanupConfirmation: parseWorktreeCleanupConfirmation(details),
                  },
                }
              : {}),
          });
        }
      }
    }
    current = this.repository.get(run.id)!;
    const state = current.steps.every((step) => step.state === 'succeeded') ? 'succeeded' : this.authorized.has(run.id) && current.steps.some((step) => step.state === 'waiting') ? 'running' : 'attention';
    this.repository.updateState(run.id, state);
    if (state !== 'running') this.authorized.delete(run.id);
  }

  /** 接纳前及真正执行前核对原命令版本、参数与权限，不创建另一份脚本。 */
  private requirePostPushCommand(projectId: string, selection: { commandId: string; expectedRevision: number }): CommandDefinition {
    /** 仅允许当前项目可运行的命令，定义更新不能静默改变已接纳的组合。 */
    const definition = new CommandDefinitionRepository(this.options.db).getById(selection.commandId);
    if (!definition || !definition.enabled || (definition.scope === 'project' && definition.projectId !== projectId)) throw deliveryError('所选推送后命令已停用、删除或不属于当前项目。');
    if (definition.revision !== selection.expectedRevision) throw deliveryError(`命令「${definition.title}」已修改，请重新审阅并运行组合。`);
    /** 已配置的默认参数与独立运行使用同一校验，不把缺参留到推送完成才发现。 */
    const parameters = normalizeCommandRunParameters(definition.parameters, {});
    if ('issues' in parameters) throw deliveryError(`命令「${definition.title}」缺少有效默认参数：${parameters.issues.map((issue) => issue.field).join('、')}。请先在命令页配置。`);
    /** 权限失败发生在 Git 副作用之前，运行时的权限收紧仍由命令中心拦截。 */
    const security = this.options.commandSecurity(projectId);
    if (!security.allowShell || (definition.riskFlags.gitWrite && !security.allowGitWrite)) throw deliveryError(`命令「${definition.title}」缺少项目命令权限，请先在命令页开启。`);
    return definition;
  }

  /** 命令只在全部仓库推送完成后顺序执行，不占用仓库锁。 */
  private async advancePostPushCommands(run: GitDeliveryRunRecord): Promise<void> {
    for (const original of run.steps.filter((step) => step.action === 'command')) {
      if (this.stopped || !this.authorized.has(run.id) || original.state === 'attention') return;
      if (original.state === 'succeeded') continue;
      try {
        if (!(await this.executePostPushCommand(run, original))) return;
        this.changed(run.id);
      } catch (error) {
        /** 已开始的命令交给原运行记录核对，不能把传输异常当成确定未执行。 */
        const step = this.step(original);
        const message = error instanceof Error ? error.message : '推送后命令执行失败。';
        const receipt = step.commandId ? this.options.commands.inspectOutcome(step.commandId)?.attempts.at(-1)?.receipt : undefined;
        /** 命令中心参数校验在持久接纳和进程启动之前拒绝，不属于未知外部结果。 */
        const rejectedBeforeWrite = (error as { code?: string }).code === 'ZEUS_COMMAND_CENTER_COMMAND_INVALID';
        const unknown = !rejectedBeforeWrite && (step.state === 'unknown' || (step.result?.pendingCommand && !receipt) || /OUTCOME_UNKNOWN|RESULT_MISSING/u.test(String((error as { code?: string }).code)));
        this.repository.updateStep(step, { state: unknown ? 'unknown' : 'attention', message });
        return;
      }
    }
  }

  /** 启动使用原命令确认及执行入口，完成只认命令中心持久状态。 */
  private async executePostPushCommand(run: GitDeliveryRunRecord, original: GitDeliveryStepRecord): Promise<boolean> {
    /** 已开始命令在定义后续变化时仍核对自己的冻结快照。 */
    const existing = new CommandRunRepository(this.options.db).getById(postPushCommandRunId(original));
    if (existing && existing.status !== 'pending_confirmation') return this.observePostPushCommand(original, existing);
    if (original.state === 'unknown' || original.state === 'running') {
      await this.reconcile(original);
      if (this.step(original).state === 'unknown') return false;
    }
    /** 从固定输入查找版本，不能从最新命令列表重建授权。 */
    const selection = run.input.postPushCommands?.find((command) => command.commandId === original.commandDefinitionId);
    if (!selection) throw deliveryError('缺少本次命令的固定选择。');
    this.requirePostPushCommand(run.projectId, selection);
    /** 身份和阶段先持久保存，再调用原运行入口。 */
    const step = this.step(original);
    /** 核对明确未接纳的请求会推进尝试次数，运行身份必须取核对后的步骤。 */
    const runId = postPushCommandRunId(step);
    this.repository.updateStep(step, { state: 'running', message: null });
    /** 命令确认紧邻启动生成，不会在漫长 Git 操作期间过期。 */
    const confirmation = await this.command(
      run,
      step,
      'confirmation',
      `/api/projects/${encodeURIComponent(run.projectId)}/commands/${encodeURIComponent(selection.commandId)}/confirmations`,
      commandCenterCommandTypes.confirmationCreate,
      'command_run',
      runId,
      { trigger: 'desktop', expectedRevision: selection.expectedRevision },
    );
    await this.command(run, this.step(step), 'start', `/api/projects/${encodeURIComponent(run.projectId)}/commands/${encodeURIComponent(selection.commandId)}/runs`, commandCenterCommandTypes.runStart, 'command_run', runId, {
      runId,
      confirmationId: confirmation.id,
    });
    /** HTTP 接纳不代表进程成功，重新读取命令中心的运行事实。 */
    const started = new CommandRunRepository(this.options.db).getById(runId);
    if (!started) throw deliveryError('命令已接纳但运行记录不可读，请核对原运行。', 'ZEUS_GIT_DELIVERY_OUTCOME_UNKNOWN');
    return this.observePostPushCommand(this.step(step), started);
  }

  /** 真实退出结果决定交付步骤；失败保留原因，继续时只重试这一条命令。 */
  private observePostPushCommand(original: GitDeliveryStepRecord, command: CommandRun): boolean {
    /** 读取最新阶段回执，不能用进入异步前的快照覆盖启动记录。 */
    const step = this.step(original);
    if (command.status === 'succeeded') {
      this.succeed(step);
      return true;
    }
    // 启动写入未确认时保持未知，不能把未绑定进程的 starting 当成仍在正常运行。
    if (command.status === 'starting' && !command.runtimeSessionId && (!step.commandId || this.options.commands.inspectOutcome(step.commandId)?.attempts.at(-1)?.receipt?.outcome !== 'accepted')) {
      this.repository.updateStep(step, { state: 'unknown', message: command.failureReason || '命令启动结果尚未确认，请在命令页核对原运行。' });
      return false;
    }
    if (['starting', 'running', 'stopping'].includes(command.status)) {
      this.repository.updateStep(step, { state: 'waiting', message: null });
      return false;
    }
    this.repository.updateStep(step, { state: 'attention', message: command.failureReason || `命令未完成（${command.status}${command.exitCode === null ? '' : `，退出码 ${command.exitCode}`}）。` });
    return false;
  }

  /** 重启后仅恢复已经存在的命令结果；没有写出标记才允许重新进入步骤。 */
  private async reconcile(original: GitDeliveryStepRecord, context?: DeliveryRepositoryContext): Promise<void> {
    const step = this.step(original);
    if (!step.commandId) {
      this.repository.updateStep(step, { state: 'pending' });
      return;
    }
    const snapshot = this.options.commands.inspectOutcome(step.commandId);
    const latest = snapshot?.attempts.at(-1);
    if (!snapshot || latest?.receipt?.outcome === 'failed_before_write' || latest?.receipt?.outcome === 'explicitly_rejected') {
      /** 命令重试使用新运行身份，确认和启动回执不能跨尝试复用。 */
      this.repository.updateStep(step, { state: 'pending', attempt: step.attempt + 1, message: null, ...(step.action === 'command' ? { commandId: null, result: null } : {}) });
      return;
    }
    if (latest?.receipt?.outcome !== 'accepted') {
      /** 仅推送具有可直接核验的远端提交事实，不能按本地 ahead 缓存猜测。 */
      const proof = step.result?.pushProof as { remote: string; branch: string; headSha: string } | undefined;
      if (step.action === 'push' && proof && context) {
        const remote = await readGit('git', ['ls-remote', '--heads', '--', proof.remote, `refs/heads/${proof.branch}`], { cwd: context.repositoryPath ?? context.path, timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
        if (remote.stdout.split(/\r?\n/u).some((line) => line === `${proof.headSha}\trefs/heads/${proof.branch}`)) {
          this.repository.updateStep(step, { state: 'pending', message: null, result: { ...step.result, phases: { ...((step.result?.phases as object) ?? {}), push: { verifiedRemoteHeadSha: proof.headSha } } } });
          return;
        }
      }
      /** 核对当前 Git 事实并保存观察，不把状态干净误认为原写入成功。 */
      const observed = context
        ? context.recoveredBranch
          ? await getGitBranchHead(context.repositoryPath ?? context.path, context.recoveredBranch.branchName)
              .then((headSha) => ({ branch: context.recoveredBranch!.branchName, headSha, clean: true, conflictFiles: [] as string[] }))
              .catch(() => null)
          : await getProjectGitRepositorySnapshot(context.path)
              .catch(() => getProjectGitRepositorySnapshot(context.repositoryPath ?? context.path))
              .then((current) => ({ branch: current.branch, headSha: current.headSha, clean: current.clean, conflictFiles: current.conflictFiles }))
              .catch(() => null)
        : null;
      this.repository.updateStep(step, {
        state: 'unknown',
        message: observed ? `已核对分支 ${observed.branch}（${observed.headSha.slice(0, 12)}），仍无法确认原命令结果；已保留现场，不会重复写入。` : '原命令没有确定回执，当前现场也不可读；已保留记录，等待人工处理。',
        result: { ...step.result, reconciliation: { observed, checkedAt: new Date().toISOString() } },
      });
      return;
    }
    const pending = step.result?.pendingCommand as { phase: string; kind: 'http' | 'git'; url: string; method: 'POST' | 'PATCH'; body: object } | undefined;
    if (!pending) throw deliveryError('缺少原命令请求，不能重建执行。', 'ZEUS_GIT_DELIVERY_OUTCOME_UNKNOWN');
    const value = (pending.kind === 'http' ? await this.http(pending.method, pending.url, pending.body) : await this.options.commands.readAcceptedCommand(step.commandId)) as Record<string, unknown>;
    this.repository.updateStep(step, { state: 'pending', message: null, result: { ...step.result, phases: { ...((step.result?.phases as object) ?? {}), [pending.phase]: value } } });
  }

  /** 每步都读取新事实，后续步骤不沿用 Renderer 的按钮计数。 */
  private async executeStep(run: GitDeliveryRunRecord, step: GitDeliveryStepRecord, selection: GitDeliverySelection, context: DeliveryRepositoryContext): Promise<boolean> {
    const scope = run.scope;
    if (step.state === 'unknown') {
      await this.reconcile(step, context);
      step = this.step(step);
      if (step.state === 'unknown') return false;
    }
    const phases = (step.result?.phases ?? {}) as Record<string, Record<string, unknown>>;
    /** 结果核对可能刚恢复旧命令回执，重建候选前再次验证真实合入方向。 */
    this.assertMergeDirection(this.repository.get(run.id)!);
    if ((step.action === 'commit' && phases.commit) || (step.action === 'push' && phases.push)) {
      this.succeed(step);
      return true;
    }
    if (step.action === 'merge' && phases.merge && !step.result?.merge && !step.integrationId) {
      if (scope.kind === 'task') {
        const integration = phases.merge.integration as { id?: string } | undefined;
        if (integration?.id) this.repository.updateStep(step, { integrationId: integration.id });
      } else {
        const saved = phases.merge;
        this.repository.updateStep(step, {
          result: {
            ...step.result,
            merge: {
              integrationPath: saved.integrationPath,
              sourceBranch: selection.expectedBranch,
              targetBranch: selection.mergeBranch,
              sourceHeadSha: saved.taskHeadSha,
              targetHeadSha: saved.targetHeadSha,
              conflictFiles: saved.conflictFiles,
              resultHeadSha: saved.resultHeadSha,
            },
          },
        });
      }
      step = this.step(step);
    }
    if (step.action === 'merge' && (step.integrationId || step.result?.merge)) return this.finishMerge(run, step, selection, context);
    const taskSnapshot =
      scope.kind === 'task'
        ? ((await this.http('GET', `/api/tasks/${scope.taskId}/git-workspaces/${selection.repositoryId}/snapshot`)).workspace as {
            branchName: string;
            sourceBranch: string;
            sourceHeadSha: string;
            headSha: string | null;
            worktreePath: string | null;
            state: string;
            review: Pick<TaskWorkspaceReview, 'clean' | 'branch' | 'headSha' | 'mergeHeadSha' | 'conflictFiles'> | null;
            branchComparison: { taskHeadSha: string } | null;
          })
        : null;
    const actualPath = taskSnapshot?.worktreePath && !['merged', 'reclaimed'].includes(taskSnapshot.state) ? taskSnapshot.worktreePath : taskSnapshot ? context.repositoryPath! : context.path;
    const actual = await getProjectGitRepositorySnapshot(actualPath);
    const recoveredHeadSha = context.recoveredBranch ? await getGitBranchHead(context.repositoryPath ?? context.path, context.recoveredBranch.branchName) : null;
    const snapshot = taskSnapshot
      ? {
          ...actual,
          branch: taskSnapshot.branchName,
          headSha: taskSnapshot.branchComparison?.taskHeadSha ?? taskSnapshot.review?.headSha ?? taskSnapshot.headSha ?? '',
          clean: taskSnapshot.review?.clean ?? true,
          conflictFiles: taskSnapshot.review?.conflictFiles ?? [],
          detached: false,
          integrationState: null,
        }
      : context.recoveredBranch
        ? {
            ...actual,
            branch: context.recoveredBranch.branchName,
            headSha: recoveredHeadSha ?? '',
            clean: true,
            conflictFiles: [],
            detached: !recoveredHeadSha,
            integrationState: null,
            upstream: actual.branchUpstreams?.[context.recoveredBranch.branchName] || context.recoveredBranch.upstream,
          }
        : actual;
    if (snapshot.branch !== selection.expectedBranch || snapshot.detached) throw deliveryError('当前分支已变化，请重新审阅交付范围。');
    const previousSteps = this.repository.get(run.id)!.steps.filter((item) => item.repositoryId === selection.repositoryId && item.state === 'succeeded');
    const committed = previousSteps.find((item) => item.action === 'commit')?.result?.phases as Record<string, Record<string, unknown>> | undefined;
    const committedResult = committed?.commit;
    const committedHead = (committedResult?.result as { headSha?: string } | undefined)?.headSha ?? committedResult?.headSha;
    const mergedStep = previousSteps.find((item) => item.action === 'merge');
    /** 合入推进的是目标分支，当前开发分支仍应停留在已交付的输入提交。 */
    const mergedHead = scope.kind === 'task' && mergedStep?.integrationId ? this.options.taskIntegrations.getById(mergedStep.integrationId)?.taskHeadSha : (mergedStep?.result?.merge as GitDeliveryMergeResult | undefined)?.sourceHeadSha;
    const expectedHead = mergedHead ?? (typeof committedHead === 'string' ? committedHead : selection.expectedHeadSha);
    if (snapshot.headSha !== expectedHead) throw deliveryError('运行范围之外出现了新提交，请重新审阅后运行。');
    if (step.state === 'unknown') throw deliveryError('上次写入结果尚未确定，请核对原命令回执和仓库状态；不会重复执行。', 'ZEUS_GIT_DELIVERY_OUTCOME_UNKNOWN');
    /** 无成果的仓库仍在交付范围内，执行前复核后省略它的合入和推送。 */
    if (taskSnapshot && run.input.settings.merge && !selection.mergeBranch && step.action !== 'commit') {
      if (!canSkipTaskMergeWithoutSource(taskSnapshot, taskSnapshot.review, taskSnapshot.branchComparison?.taskHeadSha)) throw deliveryError(`${step.repositoryName} 已有新改动，请重新核对来源分支。`);
      this.succeed(step);
      return true;
    }
    this.repository.updateStep(step, { state: 'running', message: null });
    if (step.action === 'commit') {
      if (!selection.paths.length) {
        if (!snapshot.clean) throw deliveryError('仓库有未提交修改，但本次没有勾选文件。');
        this.succeed(step);
        return true;
      }
      if (snapshot.headSha !== selection.expectedHeadSha) throw deliveryError('提交前 HEAD 已变化，请重新审阅文件。');
      /** AI 生成成功后才执行原提交命令；失败不会使用旧草稿继续提交。 */
      const message = run.input.settings.generateCommitMessage
        ? await this.generateCommitMessage(run, step, selection, context).catch((error: unknown) => {
            this.assertAdvancing(run.id);
            throw deliveryError(error instanceof Error ? error.message : 'AI 生成提交说明时出错。', 'ZEUS_GIT_COMMIT_MESSAGE_FAILED');
          })
        : run.input.message;
      if (scope.kind === 'task')
        await this.command(run, step, 'commit', `/api/tasks/${scope.taskId}/git-workspaces/${selection.repositoryId}/commit`, workspaceGitCommandTypes.taskWorkspaceCommit, 'task_workspace', selection.repositoryId, {
          message,
          selectedPaths: selection.paths,
        });
      else
        await this.external(run, step, 'commit', { type: 'commit', message, paths: selection.paths, expectedBranch: selection.expectedBranch, expectedHeadSha: selection.expectedHeadSha }, () =>
          executeProjectGitAction(context.path, { type: 'commit', message, paths: selection.paths, expectedBranch: selection.expectedBranch, expectedHeadSha: selection.expectedHeadSha }),
        );
      this.succeed(this.step(step));
      return true;
    }
    if (step.action === 'merge') {
      if (!snapshot.clean || snapshot.conflictFiles.length) throw deliveryError('合入前仍有未提交文件或原仓库冲突，请先处理。');
      if (scope.kind === 'task') {
        let existing = this.options.taskIntegrations
          .listByTask(scope.taskId)
          .find(
            (item) =>
              item.workspaceId === selection.repositoryId &&
              item.targetBranch === selection.mergeBranch &&
              (['preparing', 'conflicted', 'pending_local_sync'].includes(item.state) || (item.state === 'merged' && item.taskHeadSha === snapshot.headSha)),
          );
        /** 新的一次完整交付先核对旧候选基线，避免已由冲突开发线交付的仓库永远卡在旧冲突记录。 */
        if (existing && existing.state !== 'merged' && (existing.taskHeadSha !== snapshot.headSha || existing.targetHeadSha !== (await getGitBranchHead(context.repositoryPath!, selection.mergeBranch)))) existing = undefined;
        if (existing) this.repository.updateStep(this.step(step), { integrationId: existing.id });
        else {
          const response = await this.command(run, step, 'merge', `/api/tasks/${scope.taskId}/git-workspaces/${selection.repositoryId}/integrate`, workspaceGitCommandTypes.taskWorkspaceIntegrate, 'task_workspace', selection.repositoryId, {
            targetBranch: selection.mergeBranch,
            mode: run.input.mode,
          });
          const integration = response.integration as { id?: string } | undefined;
          if (!integration?.id) throw deliveryError('合入仍需处理原工作区冲突。');
          this.repository.updateStep(this.step(step), { integrationId: integration.id });
        }
      } else {
        const result = await this.external(run, step, 'merge', { source: selection.expectedBranch, target: selection.mergeBranch, head: snapshot.headSha }, () =>
          startTaskBranchIntegration({
            repositoryPath: context.repositoryPath ?? context.path,
            projectSlug: run.projectId,
            integrationId: `${step.id}_${step.attempt}`,
            targetBranch: selection.mergeBranch,
            taskBranch: selection.expectedBranch,
            mode: run.input.mode,
            commitMessage: run.input.message,
          }),
        );
        const merge: GitDeliveryMergeResult = {
          integrationPath: result.integrationPath as string,
          sourceBranch: selection.expectedBranch,
          targetBranch: selection.mergeBranch,
          sourceHeadSha: result.taskHeadSha as string,
          targetHeadSha: result.targetHeadSha as string,
          conflictFiles: result.conflictFiles as string[],
          resultHeadSha: result.resultHeadSha as string | null,
        };
        this.repository.updateStep(this.step(step), { result: { ...this.step(step).result, merge } });
      }
      return this.finishMerge(run, this.step(step), selection, context);
    }
    if (step.action === 'push') {
      if (snapshot.conflictFiles.length || snapshot.integrationState) throw deliveryError('合入尚未完成，不能推送。');
      if (scope.kind === 'task') {
        const integration = this.options.taskIntegrations
          .listByTask(scope.taskId)
          .find((item) => item.workspaceId === selection.repositoryId && item.targetBranch === selection.mergeBranch && item.state === 'merged' && item.taskHeadSha === snapshot.headSha);
        if (!integration) throw deliveryError('请先完成对应目标的本地合入。');
        const targetHead = await getGitBranchHead(context.repositoryPath!, integration.targetBranch);
        if (targetHead !== integration.resultHeadSha) throw deliveryError('合入目标出现了新的提交，请重新审阅推送范围。');
        const workspace = this.options.taskWorkspaces.getById(selection.repositoryId)!;
        this.repository.updateStep(this.step(step), { result: { ...this.step(step).result, pushProof: { remote: workspace.remoteName, branch: integration.targetBranch, headSha: targetHead } } });
        await this.command(run, step, 'push', `/api/tasks/${scope.taskId}/integrations/${integration.id}/push`, workspaceGitCommandTypes.taskIntegrationPush, 'task_integration', integration.id, {});
      } else {
        if (!snapshot.remotes.length) throw deliveryError('仓库未配置远端。');
        /** 启用合入时只推送已同步的目标分支；未启用合入才推送当前分支。 */
        const merge = mergedStep?.result?.merge as GitDeliveryMergeResult | undefined;
        const branch = run.input.settings.merge ? selection.mergeBranch : snapshot.branch;
        const headSha = await getGitBranchHead(context.repositoryPath ?? context.path, branch);
        if (run.input.settings.merge && (!merge?.resultHeadSha || merge.targetBranch !== branch || headSha !== merge.resultHeadSha)) throw deliveryError('目标分支尚未完成本次合入或已出现新提交，不能推送。');
        /** 目标分支的上游独立于当前开发分支，不借用当前分支的远端目标。 */
        const upstream = run.input.settings.merge ? snapshot.branchUpstreams?.[branch] : snapshot.upstream;
        const remote = snapshot.remotes.find((name) => upstream?.startsWith(`${name}/`)) ?? snapshot.remotes[0]!;
        const action: ProjectGitAction = {
          type: 'push',
          remote,
          sourceBranch: branch,
          targetBranch: upstream?.startsWith(`${remote}/`) ? upstream.slice(remote.length + 1) : branch,
          setUpstream: !upstream,
        };
        this.repository.updateStep(this.step(step), { result: { ...this.step(step).result, pushProof: { remote: action.remote, branch: action.targetBranch, headSha } } });
        await this.external(run, step, 'push', action, () => executeProjectGitAction(context.path, action, this.shutdown.signal));
      }
      this.succeed(this.step(step));
      return true;
    }
    return false;
  }

  /** 只有真实合入终态允许继续推送，不把 AI 轮次结束等同于成功。 */
  private async finishMerge(run: GitDeliveryRunRecord, original: GitDeliveryStepRecord, selection: GitDeliverySelection, context: DeliveryRepositoryContext): Promise<boolean> {
    let step = this.step(original);
    /** 持久候选的方式对应实际 Git 现场，续办使用同一条合入记录。 */
    const boundIntegration = run.scope.kind === 'task' && step.integrationId ? this.options.taskIntegrations.getById(step.integrationId) : undefined;
    if (boundIntegration && boundIntegration.mode !== run.input.mode) {
      /** 已交付的同一提交可复用，仍未完成的候选只暂停本仓。 */
      const delivered = boundIntegration.state === 'merged';
      /** 错误提示使用与交付方式菜单一致的 Git 名称。 */
      const modeLabel = boundIntegration.mode === 'squash' ? 'Squash' : 'Merge';
      this.repository.updateStep(step, {
        state: delivered ? 'succeeded' : 'attention',
        message: delivered ? null : `原合入方式为 ${modeLabel}，现场已保留。请在任务代码交付中选择 ${modeLabel} 后重新发起合入。`,
        result: { ...step.result, mergeMode: boundIntegration.mode },
      });
      return delivered;
    }
    if (run.scope.kind === 'task' && step.integrationId && !step.conversationId) {
      /** 全目录运行接管已有单仓冲突会话，不为同一现场再启动第二个 AI。 */
      if (boundIntegration?.state === 'merged') {
        this.succeed(step);
        return true;
      }
      /** 只接管同一精确候选的未失效尝试，不能按创建时间猜测使用哪份结果。 */
      const attempts = this.options.taskIntegrationAttempts
        .listByIntegration(step.integrationId)
        .filter((attempt) => (attempt.state === 'preparing' || attempt.state === 'active') && attempt.targetHeadSha === boundIntegration?.targetHeadSha && attempt.taskHeadSha === boundIntegration?.taskHeadSha);
      if (attempts.length > 1) throw deliveryError('同一仓库存在多个有效冲突处理会话，请核对原现场后继续，不能自动选择覆盖。');
      if (attempts[0]) {
        this.repository.updateStep(step, { conversationId: attempts[0].conversationId });
        step = this.step(step);
      }
    }
    const acceptedAi = (step.result?.phases as Record<string, Record<string, unknown>> | undefined)?.ai;
    if (!step.conversationId && acceptedAi) {
      const id = acceptedAi.conversationId ?? (acceptedAi.conversation as { id?: string } | undefined)?.id;
      if (typeof id === 'string') {
        this.repository.updateStep(step, { conversationId: id });
        step = this.step(step);
      }
    }
    /** 用户在冲突页单独确认的 AI 权限不覆盖原组合配置。 */
    const ai = step.result?.aiAuthorization as { permissionMode: 'auto' | 'full-access'; skillId?: string; path: string; content: string; fingerprint: string } | undefined;
    const aiSettings = ai ?? run.input.settings;
    /** 原会话先恢复未完成的处理，再依据真实轮次状态决定是否收尾。 */
    const conversationId = step.conversationId;
    if (conversationId) {
      if (step.result?.resumeStoppedConversation && !step.result.manualResolution && this.options.conversationState(conversationId) === 'failed') {
        await this.resumeStoppedConflict(run, step, selection, context, conversationId);
        step = this.step(step);
      }
      const state = this.options.conversationState(conversationId);
      if (state === 'running') {
        this.repository.updateStep(step, { state: 'waiting' });
        return false;
      }
      if (state !== 'completed' && (state !== 'failed' || !step.result?.manualResolution)) {
        this.repository.updateStep(step, { state: 'attention', message: state === 'waiting' ? 'AI 正在等待输入或权限确认，请打开冲突会话。' : 'AI 处理未完成，请打开原会话处理后继续。' });
        return false;
      }
    }
    if (run.scope.kind === 'task') {
      if (step.conversationId && step.integrationId && this.options.taskIntegrations.getById(step.integrationId)?.state !== 'merged') {
        const result = await this.external(run, step, 'ai_finalize', { integrationId: step.integrationId, conversationId: step.conversationId }, () => this.options.finalizeTaskConflict(step.integrationId!, step.conversationId!));
        if ((result.integration as { state?: string } | undefined)?.state !== 'merged') throw deliveryError(typeof result.message === 'string' ? result.message : 'AI 结果仍需处理，请打开原冲突会话后继续。');
        step = this.step(step);
      }
      const integration = step.integrationId ? this.options.taskIntegrations.getById(step.integrationId) : undefined;
      if (!integration) throw deliveryError('原合入记录不存在。');
      if (integration.state === 'merged') {
        this.succeed(step);
        return true;
      }
      if (integration.state === 'conflicted' && integration.integrationPath) {
        const files = await readTaskIntegrationConflictPaths(integration.integrationPath);
        if (files.length) {
          if ((!run.input.settings.resolveConflicts && !ai) || step.conversationId) throw deliveryError('仍有合入冲突，请打开冲突页或原 AI 会话处理。');
          const conflict = await readTaskIntegrationConflict(integration.integrationPath, files[0]!);
          const startedAi = await this.command(
            run,
            step,
            'ai',
            `/api/tasks/${run.scope.taskId}/integrations/${integration.id}/conflict/ai-session`,
            workspaceGitCommandTypes.taskIntegrationConflictAiSession,
            'task_integration',
            integration.id,
            {
              path: files[0],
              content: ai?.path === conflict.path && ai.fingerprint === conflict.fingerprint ? ai.content : conflict.result,
              fingerprint: conflict.fingerprint,
              permissionMode: aiSettings.permissionMode,
              ...(aiSettings.skillId ? { skillId: aiSettings.skillId } : {}),
            },
          );
          this.repository.updateStep(this.step(step), { state: 'waiting', conversationId: startedAi.conversationId as string, result: { ...this.step(step).result, manualResolution: false } });
          return false;
        }
      }
      const result = await this.command(run, step, 'finalize', `/api/tasks/${run.scope.taskId}/integrations/${integration.id}/finalize`, workspaceGitCommandTypes.taskIntegrationFinalize, 'task_integration', integration.id, {});
      if ((result.integration as { state?: string } | undefined)?.state !== 'merged') throw deliveryError('本地合入仍未完成，请处理原现场后继续。');
      this.succeed(this.step(step));
      return true;
    }
    const merge = step.result?.merge as GitDeliveryMergeResult;
    /** 接收合入的目标分支可以在另一 worktree 检出，也可以没有检出目录。 */
    const repositoryPath = context.repositoryPath ?? context.path;
    const repository = await getGitRepositoryContext(repositoryPath);
    /** 空仓库的来源分支尚无引用，首次交付仍可由原 Git 同步流程创建它。 */
    const targetHead = !merge.targetHeadSha && !repository.detached && repository.branch === merge.targetBranch && !repository.headSha ? '' : await getGitBranchHead(repositoryPath, merge.targetBranch, repository);
    const finalizedBefore = (step.result?.phases as Record<string, Record<string, unknown>> | undefined)?.finalize;
    if (finalizedBefore?.localSyncStatus === 'synced' && targetHead === merge.resultHeadSha) {
      this.succeed(step);
      return true;
    }
    if ((await getGitBranchHead(repositoryPath, merge.sourceBranch)) !== merge.sourceHeadSha) throw deliveryError('待交付的当前分支已推进，请重新审阅后运行；隔离结果已保留。');
    const files = await readTaskIntegrationConflictPaths(merge.integrationPath);
    if (files.length) {
      if ((!run.input.settings.resolveConflicts && !ai) || step.conversationId) throw deliveryError('仍有合入冲突，请打开冲突页处理后继续。');
      if (ai?.path) {
        const current = await readTaskIntegrationConflict(merge.integrationPath, ai.path);
        if (current.fingerprint !== ai.fingerprint) throw deliveryError('冲突草稿已过期，请重新读取。');
        await this.external(run, step, 'ai_draft', { path: ai.path, content: ai.content, fingerprint: ai.fingerprint }, () => writeTaskIntegrationDraft(merge.integrationPath, ai.path, ai.content));
      }
      /** 普通目录会话也可能属于任务，意图来源只沿持久身份扩展到同一项目的本任务。 */
      const origin = this.options.conversations.getRecordById(run.scope.conversationId);
      /** 任务身份仅用于读取意图，不改变已接纳的仓库写入范围。 */
      const originTask = origin?.projectId === run.projectId && origin.taskId ? this.options.tasks.getById(origin.taskId) : undefined;
      /** 防止损坏的跨项目任务关联泄露另一项目的会话内容。 */
      const task = originTask?.projectId === run.projectId ? originTask : undefined;
      /** 沿用原会话当前选择的模型、推理等级和加速档位，不回退到全局默认 Codex。 */
      const originSelection = origin ? readConversationConflictRuntimeSelection(this.options.conversations, origin) : null;
      const squashMode = run.input.mode === 'squash';
      const body = {
        mode: 'create',
        source: 'delivery_conflict',
        deliveryStepId: step.id,
        permissionMode: aiSettings.permissionMode,
        collaborationMode: 'default',
        ...(originSelection?.model ? { model: originSelection.model } : {}),
        ...(originSelection?.effort ? { effort: originSelection.effort } : {}),
        ...(originSelection?.serviceTierPresent ? { serviceTier: originSelection.serviceTier ?? null } : {}),
        content: [
          `处理代码交付的合入冲突：${merge.sourceBranch}（${merge.sourceHeadSha}）→ ${merge.targetBranch}（${merge.targetHeadSha}），合入方式：${squashMode ? 'squash' : 'merge'}。${
            squashMode
              ? `当前是 git merge --squash 冲突现场，Git 不存在 MERGE_HEAD；核对共同祖先与双方提交请直接使用 HEAD 与 ${merge.sourceHeadSha}（或分支 ${merge.sourceBranch}）。`
              : ''
          }仅在当前隔离工作目录内解决全仓冲突。解决后保存并暂存全部已解决文件，保留当前${squashMode ? '暂存结果与 SQUASH_MSG' : '合并状态与 MERGE_HEAD'}；不要自行提交、切换分支、reset、rebase、合入目标分支或推送，后续操作由交付执行器按用户选择完成。`,
          buildGitConflictIntentContext({ conversations: this.options.conversations, projectId: run.projectId, scope: task ? { taskId: task.id } : { conversationId: run.scope.conversationId }, task }),
          gitConflictPreservationInstructions,
        ].join('\n\n'),
        ...(aiSettings.skillId ? { skillReferences: [{ id: aiSettings.skillId }] } : {}),
      };
      const response = await this.command(run, step, 'ai', `/api/projects/${run.projectId}/conversations`, 'conversation.project.create', 'project', run.projectId, body);
      const conversationId = (response.conversation as { id?: string } | undefined)?.id;
      if (!conversationId) throw deliveryError('冲突会话未返回持久身份。');
      this.repository.updateStep(this.step(step), { state: 'waiting', conversationId, result: { ...this.step(step).result, manualResolution: false } });
      this.options.conversations.attachDeliveryConflictTask(conversationId);
      return false;
    }
    if (targetHead !== merge.targetHeadSha) throw deliveryError('接收合入的目标分支已变化，已保留隔离结果，请核对后继续。');
    if (!merge.resultHeadSha) {
      const completed = await this.external(run, step, 'complete', { sourceHeadSha: merge.sourceHeadSha, targetHeadSha: merge.targetHeadSha }, () =>
        completeTaskIntegrationCommit({
          integrationPath: merge.integrationPath,
          mode: run.input.mode,
          taskBranch: merge.sourceBranch,
          taskHeadSha: merge.sourceHeadSha,
          targetBranch: merge.targetBranch,
          targetHeadSha: merge.targetHeadSha,
          commitMessage: run.input.message,
        }),
      );
      merge.resultHeadSha = completed.resultHeadSha as string;
      this.repository.updateStep(this.step(step), { result: { ...this.step(step).result, merge } });
    }
    const finalized = await this.external(run, step, 'finalize', { targetBranch: merge.targetBranch, targetHeadSha: merge.targetHeadSha, resultHeadSha: merge.resultHeadSha }, () =>
      finalizeTaskBranchIntegration({ repositoryPath, integrationPath: merge.integrationPath, targetBranch: merge.targetBranch, targetHeadSha: merge.targetHeadSha, resultHeadSha: merge.resultHeadSha! }),
    );
    if (finalized.localSyncStatus !== 'synced') throw deliveryError('隔离合入已保留，原工作目录尚未安全同步。');
    this.succeed(this.step(step));
    return true;
  }

  /** 恢复原合入会话，未发送消息沿用队列，已中断轮次在原现场续做。 */
  private async resumeStoppedConflict(run: GitDeliveryRunRecord, step: GitDeliveryStepRecord, selection: GitDeliverySelection, context: DeliveryRepositoryContext, conversationId: string): Promise<void> {
    const phase = `resume_ai_${step.attempt}`;
    if (!(step.result?.phases as Record<string, unknown> | undefined)?.[phase]) {
      const conversation = this.options.conversations.getRecordById(conversationId);
      const executionRoot = conversation && this.options.resolveConflictExecutionRoot?.(conversation);
      let baseline = step.result?.merge as Pick<GitDeliveryMergeResult, 'integrationPath' | 'sourceHeadSha' | 'targetHeadSha'> | undefined;
      if (run.scope.kind === 'task') {
        /** 任务冲突会话可能持有自己的隔离目录，但必须沿用本次交付的合入基线。 */
        const integration = step.integrationId ? this.options.taskIntegrations.getById(step.integrationId) : undefined;
        const attempt = this.options.taskIntegrationAttempts.getByConversationId(conversationId);
        if (
          integration?.state !== 'conflicted' ||
          integration.taskId !== run.scope.taskId ||
          integration.workspaceId !== selection.repositoryId ||
          integration.targetBranch !== selection.mergeBranch ||
          (attempt && (attempt.integrationId !== integration.id || attempt.state !== 'active' || attempt.taskHeadSha !== integration.taskHeadSha || attempt.targetHeadSha !== integration.targetHeadSha))
        )
          throw deliveryError('原冲突合入记录已变化，请重新审阅后继续。');
        const integrationPath = attempt?.worktreePath ?? integration.integrationPath;
        baseline = integrationPath && integration.taskHeadSha ? { integrationPath, sourceHeadSha: integration.taskHeadSha, targetHeadSha: integration.targetHeadSha } : undefined;
      }
      if (!conversation || conversation.projectId !== run.projectId || conversation.archived || !executionRoot || !baseline) throw deliveryError('原冲突会话或隔离目录不可用。');
      const repositoryPath = context.repositoryPath ?? context.path;
      const [originalRoot, currentRoot, sourceHead, targetHead] = await Promise.all([
        realpath(baseline.integrationPath).catch(() => null),
        realpath(executionRoot).catch(() => null),
        getGitBranchHead(repositoryPath, selection.expectedBranch),
        getGitBranchHead(repositoryPath, selection.mergeBranch),
      ]);
      if (!originalRoot || originalRoot !== currentRoot) throw deliveryError('原冲突会话的隔离目录已变化。');
      if (sourceHead !== baseline.sourceHeadSha || targetHead !== baseline.targetHeadSha) throw deliveryError('原来源分支或目标分支已推进，请重新审阅；隔离结果已保留。');
      /** 读取 Git 期间若原会话已继续，由原轮次完成本次处理。 */
      this.assertAdvancing(run.id);
      if (this.options.conversationState(conversationId) !== 'failed') return;
      const deliveries = new CommandDeliveryRepository(this.options.db);
      this.restoreStoppedConflictSubmissions(step, conversationId, deliveries);
      /** 送达未知时维持人工核对边界；只释放有明确未发送证据的暂停队列。 */
      const submissions = this.options.conversationSubmissions.listByConversation(conversationId);
      const interrupted = submissions.filter((submission) => submission.status === 'paused' && submission.pausedReason === 'interrupted');
      if (submissions.some((submission) => submission.submissionOutcome === 'outcome_unknown' || submission.pausedReason === 'outcome_unknown') || interrupted.some((submission) => !hasUnwrittenSubmissionEvidence(deliveries, submission))) {
        throw deliveryError('消息是否送达尚未确认，请在原冲突会话核对。', 'ZEUS_NATIVE_SUBMISSION_OUTCOME_UNKNOWN');
      }
      /** 恢复队列为空时，只有确认中断的原轮次可以自动续做。 */
      if (
        interrupted.length === 0 &&
        (this.options.conversationTurns?.listByConversation(conversationId).at(-1)?.status !== 'interrupted' || this.options.conversationSubmissions.listDispatchQueueByConversation(conversationId).length > 0)
      ) {
        throw deliveryError('原冲突会话尚未确认中断或仍有待处理消息，请打开原会话核对。');
      }
      const base = `/api/projects/${encodeURIComponent(run.projectId)}/conversations/${encodeURIComponent(conversationId)}`;
      this.repository.updateStep(this.step(step), { state: 'running', message: null });
      if (interrupted.length > 0) {
        await this.command(run, step, phase, `${base}/queue/resume`, conversationDispatchWireCommandTypes.queueResume, 'product_conversation', conversationId, {});
      } else {
        /** 新轮次只要求接着处理当前现场，权限以原交付授权及会话限制为准。 */
        const authorized = (step.result?.aiAuthorization ?? run.input.settings) as { permissionMode: 'auto' | 'full-access' };
        const squashMode = run.input.mode === 'squash';
        await this.command(run, step, phase, `${base}/messages`, conversationDispatchWireCommandTypes.messageSubmit, 'product_conversation', conversationId, {
          idempotencyKey: `${step.id}:${phase}`,
          content: `请继续处理当前隔离工作目录的合入冲突（合入方式：${squashMode ? `squash，Git 不存在 MERGE_HEAD，核对双方提交请直接使用 HEAD 与 ${baseline.sourceHeadSha}（或分支 ${selection.expectedBranch}）` : 'merge'}），保留已完成的修改。解决并暂存全部冲突后保留当前${squashMode ? '暂存结果与 SQUASH_MSG' : '合并状态与 MERGE_HEAD'}，不要自行提交、切换分支、回退、合入或推送。\n\n${gitConflictPreservationInstructions}`,
          permissionMode: conversation.permissionMode === 'full-access' ? authorized.permissionMode : conversation.permissionMode,
          delivery: 'queue',
        });
      }
    }
    const current = this.step(step);
    this.repository.updateStep(current, { result: { ...current.result, resumeStoppedConversation: false } });
  }

  /** 恢复旧交付终止时移出队列的原提交，按该步骤记录的顺序放回队首。 */
  private restoreStoppedConflictSubmissions(step: GitDeliveryStepRecord, conversationId: string, deliveries: CommandDeliveryRepository): void {
    const stoppedIds = [...new Set((step.result?.stoppedSubmissions as string[] | undefined) ?? [])];
    if (stoppedIds.length === 0) return;
    const submissions = stoppedIds.map((id) => this.options.conversationSubmissions.getById(id));
    if (submissions.some((submission) => !submission || submission.conversationId !== conversationId || submission.status !== 'deleted' || !hasUnwrittenSubmissionEvidence(deliveries, submission))) {
      throw deliveryError('旧终止记录中的消息状态已变化，请在原冲突会话核对。');
    }
    const remainingIds = this.options.conversationSubmissions.listReorderableByConversation(conversationId).map((submission) => submission.id);
    const current = this.step(step);
    /** 一次提交恢复标记和消息，后续用户主动删除时不会被旧终止记录再次恢复。 */
    this.options.db.commitCriticalFactSync(() =>
      this.options.db.transaction(() => {
        for (const id of stoppedIds) this.options.conversationSubmissions.updateStatus(id, 'paused', { pausedReason: 'interrupted' });
        this.options.conversationSubmissions.reorderQueued(conversationId, [...stoppedIds, ...remainingIds]);
        this.repository.updateStep(current, { result: { ...current.result, stoppedSubmissions: undefined } });
      }),
    );
    this.options.publish('conversation.queue.changed', { conversationId, queueDispatchRequested: false });
  }

  /** 接纳前核对已选任务仓库的归属、工作树有效性与开发线唯一性，允许按左侧勾选交付部分仓库。 */
  private async assertTaskRepositorySelections(input: GitDeliveryInput): Promise<void> {
    if (input.scope.kind !== 'task') return;
    /** 所有来源关系限定为本任务，冲突开发线回到原仓库核对开发线唯一性。 */
    const workspaces = this.options.taskWorkspaces.listByTask(input.scope.taskId);
    /** 每个原任务仓库只允许一个交付开发线，避免原分支与冲突分支互相覆盖。 */
    const roots = new Map<string, (typeof workspaces)[number]>();
    for (const selection of input.repositories) {
      /** 合入目标由本次请求冻结；工作区仍必须属于当前任务。 */
      const workspace = workspaces.find((candidate) => candidate.id === selection.repositoryId);
      if (!workspace) throw deliveryError('交付工作区不属于当前任务，请刷新后继续。');
      /** 不通过分支后缀猜测冲突开发线来源。 */
      const root = resolveGitDeliveryRootWorkspace(workspaces, selection.repositoryId);
      if (!root) throw deliveryError('原工作目录关联缺失，请刷新交付范围后继续。');
      if (roots.has(root.id)) throw deliveryError('同一仓库存在多条待交付开发线，请在对应会话中交付，不能同时合入祖先与冲突开发线。');
      roots.set(root.id, root);
      if (workspace.state === 'ready') {
        /** 就绪工作树必须仍指向登记的 Git 公共目录，避免失效工作树进入后台执行。 */
        const commonDirectory = await getGitCommonDirectory(workspace.repositoryPath || this.options.projects.getById(workspace.projectId)!.localPath);
        const worktreeCommonDirectory = workspace.worktreePath ? await getGitCommonDirectory(workspace.worktreePath).catch(() => null) : null;
        if (worktreeCommonDirectory !== commonDirectory) {
          throw deliveryError(`仓库 ${workspace.repositoryRelativePath || workspace.repositoryName} 的工作树不可用，请恢复后再交付。`);
        }
      }
    }
  }

  /** 管理状态只在全部仓库完成后使用现有业务命令更新。 */
  private async changeTaskStatus(run: GitDeliveryRunRecord, step: GitDeliveryStepRecord): Promise<void> {
    const taskId = run.scope.kind === 'task' ? run.scope.taskId : this.options.conversations.getRecordById(run.scope.conversationId)?.taskId;
    if (!taskId || !run.input.settings.finalTaskStatus) throw deliveryError('任务状态步骤归属无效。');
    if (step.state === 'unknown') {
      await this.reconcile(step);
      step = this.step(step);
      if (step.state === 'unknown') return;
    }
    const task = this.options.tasks.getById(taskId);
    if (!task || task.projectId !== run.projectId) throw deliveryError('任务已不存在或已不属于当前项目。');
    if (task.managementStatus === run.input.settings.finalTaskStatus) {
      this.succeed(step);
      return;
    }
    const latestStatusEvent = this.options.db.get<{ id: string }>("SELECT id FROM task_events WHERE task_id=? AND event_type='task.management_status.changed' ORDER BY rowid DESC LIMIT 1", [task.id])?.id ?? null;
    if ((step.result?.phases as Record<string, unknown> | undefined)?.status || latestStatusEvent !== run.initialTaskStatusEventId || task.managementStatus !== run.initialTaskStatus)
      throw deliveryError('运行期间任务状态已被修改，请核对后手动处理。');
    this.repository.updateStep(step, { state: 'running' });
    await this.command(
      run,
      step,
      'status',
      `/api/tasks/${task.id}/management-status`,
      'work_management.task.management_status.update',
      'task',
      task.id,
      { status: run.input.settings.finalTaskStatus, expectedUpdatedAt: task.updatedAt, ...(step.result?.confirmWorktreeCleanup === true ? { confirmWorktreeCleanup: true } : {}) },
      'PATCH',
    );
    this.succeed(this.step(step));
  }

  /** 归档复用公共会话命令及 worktree 清理确认，不直接写归档标记。 */
  private async archiveConversation(run: GitDeliveryRunRecord, step: GitDeliveryStepRecord): Promise<void> {
    if (run.scope.kind !== 'conversation' || !run.input.settings.archiveConversation) throw deliveryError('归档步骤归属无效。');
    if (step.state === 'unknown') {
      await this.reconcile(step);
      step = this.step(step);
      if (step.state === 'unknown') return;
    }
    const conversation = this.options.conversations.getRecordById(run.scope.conversationId);
    if (!conversation || conversation.taskId || conversation.projectId !== run.projectId) throw deliveryError('会话归属已变化，不能自动归档。');
    /** 已归档会话幂等完成，不因重复归档中断组合收尾。 */
    if (conversation.archived) {
      this.succeed(step);
      return;
    }
    this.repository.updateStep(step, { state: 'running' });
    await this.command(
      run,
      step,
      'archive',
      `/api/projects/${run.projectId}/conversations/${conversation.id}/archive`,
      conversationCommandTypes.archive,
      'product_conversation',
      conversation.id,
      step.result?.confirmWorktreeCleanup === true ? { confirmWorktreeCleanup: true } : {},
    );
    this.succeed(this.step(step));
  }

  /** 内部请求仍经过认证、命令幂等和现有业务校验。 */
  private async command(
    run: GitDeliveryRunRecord,
    original: GitDeliveryStepRecord,
    phase: string,
    url: string,
    type: string,
    scopeKind: CommandScopeKind,
    scopeId: string,
    value: object,
    method: 'POST' | 'PATCH' = 'POST',
  ): Promise<Record<string, unknown>> {
    this.assertAdvancing(run.id);
    const step = this.step(original);
    const results = (step.result?.phases ?? {}) as Record<string, Record<string, unknown>>;
    if (results[phase]) return results[phase]!;
    /** 命令中心确认协议要求操作身份与运行身份一致；其他阶段各自保持幂等身份。 */
    const operation = type === commandCenterCommandTypes.confirmationCreate ? scopeId : `${step.id}:${step.attempt}:${phase}`;
    const body = gitDeliveryCommand(type, scopeKind, scopeId, operation, value);
    this.repository.updateStep(step, { commandId: body.command.commandId, result: { ...step.result, pendingCommand: { phase, kind: 'http', url, method, body } } });
    const result = await this.http(method, url, body);
    this.repository.updateStep(this.step(step), { result: { ...this.step(step).result, phases: { ...results, [phase]: result } } });
    return result;
  }

  /** 普通目录使用相同 Git 回执应用层包装隔离操作。 */
  private async external<T extends object>(run: GitDeliveryRunRecord, original: GitDeliveryStepRecord, phase: string, input: object, invoke: () => Promise<T>): Promise<Record<string, unknown>> {
    this.assertAdvancing(run.id);
    const step = this.step(original);
    const results = (step.result?.phases ?? {}) as Record<string, Record<string, unknown>>;
    if (results[phase]) return results[phase]!;
    const operation = `${step.id}:${step.attempt}:${phase}`;
    const body = gitDeliveryCommand(workspaceGitCommandTypes.deliveryRepositoryAction, 'git_repository', step.repositoryId!, operation, input);
    this.repository.updateStep(step, { commandId: body.command.commandId, result: { ...step.result, pendingCommand: { phase, kind: 'git', input } } });
    const parsed = this.options.commands.parse({ value: body, commandType: workspaceGitCommandTypes.deliveryRepositoryAction, scopeKind: 'git_repository', scopeId: step.repositoryId! });
    const result = await this.options.commands.executeExternal({
      parsed,
      destinationId: 'git-delivery-repository',
      resourceId: `git_repository:${step.repositoryId}`,
      externalOperationId: operation,
      invoke,
      isExplicitRejection: (error) =>
        ['ZEUS_GIT_BUSY', 'ZEUS_GIT_DIRTY', 'ZEUS_TARGET_HEAD_CHANGED', 'ZEUS_GIT_SELECTION_CHANGED', 'ZEUS_GIT_INTEGRATION_ACTIVE', 'ZEUS_GIT_CONFLICTS_REMAIN'].includes(String((error as { code?: string }).code)),
    });
    const value = result.result as Record<string, unknown>;
    this.repository.updateStep(this.step(step), { result: { ...this.step(step).result, phases: { ...results, [phase]: value } } });
    return value;
  }

  /** 后台复用原生成接口的模型、脱敏和内容校验；已生成文本随步骤保存。 */
  private async generateCommitMessage(run: GitDeliveryRunRecord, original: GitDeliveryStepRecord, selection: GitDeliverySelection, context: DeliveryRepositoryContext): Promise<string> {
    this.assertAdvancing(run.id);
    /** 恢复时仍核对同一组文件，不能让旧说明用于新的内容。 */
    const fingerprint = await readCommitFingerprint(context.path, selection.paths);
    /** 成功生成后手动继续复用原文本，不重复调用模型。 */
    const step = this.step(original);
    /** 只有生成结果已持久保存且内容指纹一致时才能复用。 */
    const saved = step.result?.generatedCommitMessage as { message: string; fingerprint: string } | undefined;
    if (saved) {
      if (saved.fingerprint !== fingerprint) throw deliveryError('生成提交信息后所选内容已变化，请重新审阅后运行。');
      return saved.message;
    }
    /** 模型由点击运行时的设置确定，服务端生成入口再次核对当前可用性。 */
    const generation = run.input.commitMessageGeneration;
    if (!generation) throw deliveryError('本次运行缺少 AI 提交信息模型设置，请重新运行。');
    /** 普通项目仓库转换为原生成接口的稳定身份；任务与会话工作树沿用自身身份。 */
    const isolated = run.scope.kind === 'task' || selection.repositoryId === `conversation:${run.scope.conversationId}` || selection.repositoryId.startsWith(`conversation:${run.scope.conversationId}:`);
    /** 目录来自本次已经核验的仓库，客户端不能指定任意绝对路径。 */
    const relativePath = isolated
      ? '.'
      : relative(await realpath(this.options.projects.getById(run.projectId)!.localPath), await realpath(context.path))
          .split(sep)
          .join('/') || '.';
    /** 项目登记身份和桌面发现身份统一交给原接口再次验证。 */
    const repositoryId = isolated ? selection.repositoryId : `project_git_repository_${createHash('sha256').update(`${run.projectId}\0${relativePath}`).digest('hex').slice(0, 24)}`;
    this.repository.updateStep(step, { message: '正在 AI 生成提交信息…' });
    this.changed(run.id);
    /** 只为本仓库冻结的勾选文件生成，关闭交付窗口不影响请求。 */
    const result = await this.http(
      'POST',
      `/api/projects/${run.projectId}/git/commit-message`,
      {
        ...generation,
        repositoryId,
        ...(run.scope.kind === 'task' ? { taskId: run.scope.taskId } : {}),
        selection: [{ repositoryId, relativePath, paths: selection.paths }],
      },
      this.shutdown.signal,
    );
    this.assertAdvancing(run.id);
    /** 生成接口已限制标题格式，这里只接受实际成功返回的非空说明。 */
    const message = typeof result.message === 'string' ? result.message.trim() : '';
    if (!message) throw deliveryError('AI 未返回有效提交信息，请手动继续。');
    if (fingerprint !== (await readCommitFingerprint(context.path, selection.paths))) throw deliveryError('生成期间所选内容已变化，请重新审阅后运行。');
    this.repository.updateStep(this.step(step), { message: null, result: { ...this.step(step).result, generatedCommitMessage: { message, fingerprint, model: result.model, truncated: result.truncated === true } } });
    return message;
  }

  /** 仅本机服务内注入，不发送凭据到任何远端；生成请求随宿主退出取消。 */
  private async http(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: object, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const response = await this.options.server.inject({ method, url, headers: { authorization: `Bearer ${this.options.apiToken}` }, ...(body ? { payload: body } : {}), ...(signal ? { signal } : {}) });
    const value = response.json() as Record<string, unknown>;
    if (response.statusCode >= 400)
      throw Object.assign(deliveryError(typeof value.message === 'string' ? value.message : '交付接口失败。', typeof value.error === 'string' ? value.error : 'ZEUS_GIT_DELIVERY_FAILED', response.statusCode), { details: value });
    return value;
  }

  /** 项目根目录重新发现仓库，会话工作树只允许自己的持久目录。 */
  private async resolve(projectId: string, input: GitDeliveryInput, selection: GitDeliverySelection): Promise<DeliveryRepositoryContext> {
    const project = this.options.projects.getById(projectId);
    if (!project) throw deliveryError('项目不存在。', undefined, 404);
    if (input.scope.kind === 'task') {
      const task = this.options.tasks.getById(input.scope.taskId);
      const workspace = this.options.taskWorkspaces.getById(selection.repositoryId);
      if (!task || task.projectId !== projectId || !workspace || workspace.taskId !== task.id || workspace.projectId !== projectId || workspace.state === 'discarded') throw deliveryError('工作区不属于当前任务。');
      return {
        path: workspace.worktreePath || workspace.repositoryPath || project.localPath,
        repositoryPath: workspace.repositoryPath || project.localPath,
        name: workspace.repositoryName || workspace.repositoryRelativePath || project.name,
      };
    }
    const { conversationId } = input.scope;
    let workspace: Awaited<ReturnType<typeof resolveConversationGitWorkspace>>;
    try {
      workspace = await resolveConversationGitWorkspace(project, conversationId, this.options.conversations, this.options.conversationSubmissions, false, this.options.conversationWorktreeRecovery);
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== 'ZEUS_CONVERSATION_WORKTREE_UNAVAILABLE' || !this.options.conversationWorktreeRecovery) throw error;
      if (selection.paths.length > 0) throw deliveryError('工作树已回收，不能提交未提交文件。');
      const recovered = await resolveRecoveredConversationGitRepositories(project, { conversationId }, this.options.conversations, this.options.conversationSubmissions, this.options.conversationWorktreeRecovery);
      const member = recovered.find((repository) => matchesConversationRepositoryId(selection.repositoryId, conversationId, repository));
      if (!member || !member.branchRetained || !member.liveHeadSha) throw deliveryError('仓库本地分支已不存在，无法继续交付。');
      return {
        path: member.localPath,
        repositoryPath: member.localPath,
        name: member.name,
        recoveredBranch: { branchName: member.branchName, headSha: member.liveHeadSha, upstream: member.upstream },
      };
    }
    const member = workspace.repositories.find((repository) => matchesConversationRepositoryId(selection.repositoryId, conversationId, repository));
    if (member) return { path: member.localPath, repositoryPath: member.repositoryPath, name: member.name };
    if (workspace.workspaceMode !== 'direct') throw deliveryError('不能扩大会话工作树的交付范围。');
    const repositories = await discoverGitRepositories(workspace.localPath);
    const registered = this.options.projectRepositories.getById(selection.repositoryId);
    const registeredPath = registered?.projectId === projectId ? await realpath(registered.localPath).catch(() => null) : null;
    const repository = repositories.find((item) => registeredPath === item.localPath || `project_git_repository_${createHash('sha256').update(`${projectId}\0${item.relativePath}`).digest('hex').slice(0, 24)}` === selection.repositoryId);
    if (!repository) throw deliveryError('仓库已不存在或不属于当前会话。');
    return { path: repository.localPath, name: repository.name };
  }

  /** 防止存储故障或只读诊断变成后台写入。 */
  private assertWritable(): void {
    if (this.options.readOnly || this.stopped) throw deliveryError('当前宿主不接受交付操作。');
  }
  /** 每个写入阶段再次核对终止意图，不在当前命令结束后启动下一阶段。 */
  private assertAdvancing(id: string): void {
    this.shutdown.signal.throwIfAborted();
    if (!this.authorized.has(id) || this.stopping.has(id)) throw deliveryError('交付已终止，可继续未完成步骤。', 'ZEUS_GIT_DELIVERY_STOPPED');
  }
  /** 每次更新前读取最新事实，避免旧对象覆盖 AI 身份。 */
  private step(step: GitDeliveryStepRecord): GitDeliveryStepRecord {
    return this.repository.get(step.runId)!.steps.find((item) => item.id === step.id)!;
  }
  /** 成功结果保留回执，不清理后续恢复所需信息。 */
  private succeed(step: GitDeliveryStepRecord): void {
    this.repository.updateStep(step, { state: 'succeeded', message: null });
  }
  /** 主窗口、交付窗口与通知列表读取同一事件。 */
  private changed(id: string): void {
    const run = this.repository.get(id);
    if (!run) return;
    /** 时间戳不代表业务变化，比较对外可见的运行和步骤状态。 */
    const view = this.view(run);
    const progress = JSON.stringify([run.state, view.steps, view.stopping, view.stopped]);
    if (this.publishedProgress.get(id) === progress) return;
    this.publishedProgress.set(id, progress);
    this.options.publish('project.git_delivery.changed', { projectId: run.projectId, runId: run.id, ...(run.scope.kind === 'task' ? { taskId: run.scope.taskId } : { conversationId: run.scope.conversationId }) });
  }
}

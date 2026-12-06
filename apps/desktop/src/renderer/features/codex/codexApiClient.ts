import type { AntigravityAccountCatalog, GrokAccountCatalog } from '@zeus/ai-runtime';
import { codexCapabilitiesChangedEvent } from '../integrations/modelCatalogEvents.js';
import type {
  AgentCatalogSnapshot,
  BatchTaskWorkspaceResponse,
  CodexAccountSnapshot,
  CodexChatGptLogin,
  CodexChatGptLoginStatus,
  CodexTaskPushCapabilities,
  CodexTaskRepositoryCapability,
  NativeOperationAcceptance,
  StartTaskModelPushRequest,
  TaskGitDiffSummary,
  TaskIntegrationConflictAiSession,
  TaskIntegrationConflictFile,
  TaskIntegrationConflictPermissionMode,
  TaskIntegrationPushResult,
  TaskIntegrationRecord,
  TaskIntegrationResult,
  TaskIntegrationStartResponse,
  TaskWorkspaceCommitResult,
  TaskWorkspaceIndexCollection,
  TaskWorkspacePushResult,
  TaskWorkspaceSnapshotResponse,
  TaskWorkspacesSnapshot,
} from '../../session/sessionTypes.js';
import type { CodexSubscriptionConnectionDiagnostic, CodexUsageAnalyticsSnapshot, CodexUsageRange, CodexUsageSummarySnapshot, UsageAnalyticsSnapshot, UsageOverviewSnapshot } from '@zeus/shared';
import type { CodexConfigActivationResult, CodexConfigImportPreview, CodexConfigImportResult, CodexLegacyImportResult, CodexLegacyImportSnapshot, GlobalModelCapabilitiesSnapshot, SkillCatalog, SkillInstallResult, SkillInstallSource } from './codexContracts.js';
import { buildCodexPublicCommandRequest, codexPublicClientCommandTypes, codexPublicClientScopeIds } from './codexPublicCommandClient.js';
import { buildConversationStartCommandRequest, conversationStartClientCommandTypes } from '../conversations/conversationStartCommandClient.js';
import { buildWorkspaceGitCommandRequest, workspaceGitClientCommandTypes } from '../git/workspaceGitCommandClient.js';
import { type LocalApiTransport, ZeusApiError } from '../../transport/localApiTransport.js';

/** Zeus 只接收 agy 公开的连接状态和模型目录。 */
export type { AntigravityAccountCatalog } from '@zeus/ai-runtime';

/** Copilot 账号身份只取自托管 SDK 当前登录状态。 */
export interface CopilotAccountStatus {
  authenticated: boolean;
  login: string | null;
  host: string | null;
  authType: string | null;
  checkedAt: string;
}

/** 设备码流程的可展示信息，不包含 SDK 私有 flow 身份。 */
export interface CopilotLoginStep {
  kind: 'open-url' | 'device-code' | 'awaiting' | 'needs-interaction' | 'input-required' | 'completed' | 'error';
  url?: string;
  verificationUri?: string;
  userCode?: string;
  prompt?: string;
  status?: string;
  message?: string;
}

/** 当前账号返回的 Copilot 模型目录。 */
export interface CopilotAccountCatalog {
  account: CopilotAccountStatus | null;
  models: Array<{ id: string; name: string; policy?: { state?: string } }>;
  quotas: Array<{
    quotaId: string;
    service: string | null;
    observationKind: string | null;
    acquisitionStatus: string | null;
    accessState: string;
    quantityKind: string | null;
    unit: string;
    availableQuantity: number | null;
    entitledQuantity: number | null;
    observedAt: string | null;
  }>;
}

/** 新运行实例就绪后通知当前窗口刷新模型选择器，保留正在编辑的草稿。 */
export { codexCapabilitiesChangedEvent } from '../integrations/modelCatalogEvents.js';

/** Codex 更新阶段通过窗口事件同步给设置页，不创建第二条轮询链路。 */
export const codexRuntimeUpdateProgressEvent = 'zeus:codex-runtime-update-progress';

/** 后台只读检查的结果与设置页共用，不代表已经安装或验证兼容性。 */
export const codexRuntimeUpdateCheckedEvent = 'zeus:codex-runtime-update-checked';

/** 只接受服务端定义的更新阶段。 */
export function isCodexRuntimeUpdateStage(value: unknown): value is CodexRuntimeUpdateProgress['stage'] {
  return ['checking', 'waiting', 'preparing', 'downloading', 'installing', 'verifying', 'switching', 'completed'].includes(String(value));
}

/** 设置页只接收服务端确认完成的真实更新阶段。 */
export interface CodexRuntimeUpdateProgress {
  /** 当前更新阶段。 */
  stage: 'checking' | 'waiting' | 'preparing' | 'downloading' | 'installing' | 'verifying' | 'switching' | 'completed';
  /** 当前阶段有真实总量时返回 0 到 1，否则不伪造数值。 */
  progress: number | null;
}

export interface CodexApiClient {
  /** 读取 agy 已观察到的 Google 账号状态。 */
  loadAntigravityAccount: () => Promise<AntigravityAccountCatalog>;
  /** 用户主动验证时读取一次 Google 的验证链接。 */
  loadAntigravityVerification: () => Promise<{ url: string | null }>;
  /** 从 agy 刷新登录和可选模型。 */
  refreshAntigravityAccount: () => Promise<AntigravityAccountCatalog>;
  /** 发起官方个人 Google 账号授权。 */
  startAntigravityLogin: () => Promise<AntigravityAccountCatalog>;
  /** 停止当前尚未完成的授权。 */
  cancelAntigravityLogin: () => Promise<AntigravityAccountCatalog>;
  /** 退出当前 Zeus 的 Antigravity 账号接入。 */
  logoutAntigravityAccount: () => Promise<AntigravityAccountCatalog>;
  loadGrokAccount: () => Promise<GrokAccountCatalog>;
  refreshGrokAccount: () => Promise<GrokAccountCatalog>;
  startGrokLogin: () => Promise<GrokAccountCatalog>;
  cancelGrokLogin: () => Promise<GrokAccountCatalog>;
  disconnectGrokAccount: () => Promise<GrokAccountCatalog>;
  /** 只读已缓存的 Copilot 登录和模型状态。 */
  loadCopilotAccount: () => Promise<CopilotAccountCatalog>;
  /** 主动从 Copilot SDK 刷新账号和模型目录。 */
  refreshCopilotAccount: () => Promise<CopilotAccountCatalog>;
  /** 开始 GitHub 设备码登录。 */
  startCopilotLogin: () => Promise<{ loginId: string; step: CopilotLoginStep }>;
  /** 读取当前登录 flow 的最新一步。 */
  loadCopilotLoginStep: (loginId: string) => Promise<{ step: CopilotLoginStep }>;
  /** 推进同一设备码登录。 */
  advanceCopilotLogin: (loginId: string, input?: string) => Promise<{ step: CopilotLoginStep }>;
  /** 取消当前设备码登录。 */
  cancelCopilotLogin: (loginId: string) => Promise<void>;
  /** 退出当前 Copilot 账号。 */
  logoutCopilotAccount: () => Promise<CopilotAccountCatalog>;
  loadAgents: () => Promise<AgentCatalogSnapshot>;
  /** 只读当前可用的全局模型目录，不触发任何供应商启动。 */
  loadGlobalModelCapabilities: () => Promise<GlobalModelCapabilitiesSnapshot>;
  loadCodexTaskPushCapabilities: (projectId: string, taskId: string) => Promise<CodexTaskPushCapabilities>;
  refreshTaskPushRepositoryRemote: (projectId: string, taskId: string, repositoryId: string) => Promise<CodexTaskRepositoryCapability>;
  loadCodexAccount: () => Promise<CodexAccountSnapshot>;
  /** 刷新订阅凭据与模型目录，不发送推理请求。 */
  diagnoseCodexConnection: () => Promise<CodexSubscriptionConnectionDiagnostic>;
  loadCodexUsageSummary: () => Promise<CodexUsageSummarySnapshot>;
  loadUsageOverview: (refresh?: 'if-stale' | 'force') => Promise<UsageOverviewSnapshot>;
  loadUsageAnalytics: (input: { range: CodexUsageRange; projectId?: string; model?: string }) => Promise<UsageAnalyticsSnapshot>;
  loadCodexUsageAnalytics: (input: { range: CodexUsageRange; projectId?: string; model?: string }) => Promise<CodexUsageAnalyticsSnapshot>;
  startCodexChatGptLogin: () => Promise<CodexChatGptLogin>;
  /** 只读取指定实例和登录编号对应的结果。 */
  loadCodexChatGptLoginStatus: (login: Pick<CodexChatGptLogin, 'generationId' | 'loginId'>) => Promise<CodexChatGptLoginStatus>;
  cancelCodexChatGptLogin: (loginId: string) => Promise<void>;
  /** 退出 Zeus 当前账户，外部命令不自动重放。 */
  logoutCodexAccount: () => Promise<void>;
  startTaskModelPush: (
    taskId: string,
    input: StartTaskModelPushRequest,
    lifecycle?: { onOperationIdentity?: (operationIdentity: string) => void },
  ) => Promise<{
    acceptance: NativeOperationAcceptance;
    operationIdentity: string;
  }>;
  loadTaskGitWorkspaces: (taskId: string) => Promise<TaskWorkspacesSnapshot>;
  /** 原地补入新增仓库，沿用任务开发线并保留已有文件。 */
  attachTaskRepository: (taskId: string, input: { environmentId: string; repositoryId: string }) => Promise<{ workspace: { id: string } }>;
  checkoutTaskDetachedWorktrees: (taskId: string, input: { environmentId: string }) => Promise<{ branchName: string; switched: string[] }>;
  loadTaskGitWorkspaceIndex: (taskId: string) => Promise<TaskWorkspaceIndexCollection>;
  loadTaskGitWorkspaceSnapshot: (taskId: string, workspaceId: string) => Promise<TaskWorkspaceSnapshotResponse>;
  loadTaskWorkspaceFileDiff: (
    taskId: string,
    workspaceId: string,
    path: string,
    scope?: 'working' | 'committed',
  ) => Promise<{
    path: string;
    diff: TaskGitDiffSummary;
  }>;
  commitTaskWorkspace: (taskId: string, workspaceId: string, input: { message: string; selectedPaths: string[] }) => Promise<TaskWorkspaceCommitResult>;
  commitAllTaskWorkspaces: (taskId: string, input: { message: string }) => Promise<BatchTaskWorkspaceResponse>;
  pushTaskWorkspace: (taskId: string, workspaceId: string) => Promise<TaskWorkspacePushResult>;
  pushAllTaskWorkspaces: (taskId: string) => Promise<BatchTaskWorkspaceResponse>;
  pushTaskIntegration: (taskId: string, integrationId: string) => Promise<TaskIntegrationPushResult>;
  reclaimTaskWorkspace: (taskId: string, workspaceId: string) => Promise<{ workspace: unknown; result?: unknown }>;
  discardTaskWorkspace: (taskId: string, workspaceId: string, confirmationText: string) => Promise<{ workspace: unknown; result: unknown }>;
  stopTaskWorkspaceSessions: (taskId: string, workspaceId: string) => Promise<{ workspaceId: string; interrupted: number; cancelled: number }>;
  loadTaskIntegrations: (taskId: string) => Promise<{ taskId: string; items: TaskIntegrationRecord[]; integrations: TaskIntegrationRecord[] }>;
  startTaskIntegration: (
    taskId: string,
    workspaceId: string,
    input: {
      targetBranch: string;
      mode: 'merge' | 'squash';
      prepareOnly?: boolean;
    },
  ) => Promise<TaskIntegrationStartResponse>;
  loadTaskIntegrationConflict: (taskId: string, integrationId: string, path: string) => Promise<TaskIntegrationConflictFile>;
  startTaskIntegrationConflictAi: (
    taskId: string,
    integrationId: string,
    path: string,
    content: string,
    fingerprint: string,
    permissionMode: TaskIntegrationConflictPermissionMode,
    idempotencyKey: string,
    skillId?: string,
  ) => Promise<TaskIntegrationConflictAiSession>;
  resolveTaskIntegrationConflict: (taskId: string, integrationId: string, path: string, content: string) => Promise<{ integration: TaskIntegrationRecord; result: { path: string; remainingConflictFiles: string[] } }>;
  finalizeTaskIntegration: (
    taskId: string,
    integrationId: string,
  ) => Promise<{
    integration: TaskIntegrationRecord;
    result: TaskIntegrationResult;
  }>;
  loadCodexLegacyImports: () => Promise<CodexLegacyImportSnapshot>;
  startCodexLegacyImport: (sourceConversationIds: string[]) => Promise<CodexLegacyImportResult>;
  loadCodexLegacyImport: (importId: string) => Promise<CodexLegacyImportResult>;
  inspectCodexConfigImport: () => Promise<CodexConfigImportPreview>;
  importCodexConfig: () => Promise<CodexConfigImportResult>;
  activateCodexConfig: (input?: { syncSubscriptionModels?: boolean }) => Promise<CodexConfigActivationResult>;
  /** 历史展示可指定冻结清单；省略时读取当前技能目录。 */
  loadSkills: (projectId?: string, forceReload?: boolean, snapshotId?: string) => Promise<SkillCatalog>;
  installSkill: (source: SkillInstallSource, projectId?: string) => Promise<SkillInstallResult>;
  removeSkill: (skillId: string, projectId?: string) => Promise<{ removed: true; skillId: string; name: string }>;
  loadPlugins: (projectId?: string) => Promise<import('./codexContracts.js').PluginDescriptor[]>;
  loadPluginRuntimeStatus: () => Promise<{ available: boolean; dangerouslyBypassHookTrust: boolean }>;
  installPlugin: (input: { scope: import('./codexContracts.js').PluginScope; projectId?: string | null; source: import('./codexContracts.js').PluginInstallSource }) => Promise<import('./codexContracts.js').PluginDescriptor>;
  updatePlugin: (pluginId: string) => Promise<import('./codexContracts.js').PluginDescriptor>;
  setPluginEnabled: (pluginId: string, enabled: boolean, expectedRevision?: number) => Promise<import('./codexContracts.js').PluginDescriptor>;
  removePlugin: (pluginId: string, expectedRevision?: number) => Promise<{ removed: true; pluginId: string; retainedRevisionIds: string[] }>;
  trustPluginHook: (pluginId: string, pluginRevisionId: string, hookId: string, trusted: boolean) => Promise<import('./codexContracts.js').PluginHookTrust>;
  setPluginHookEnabled: (pluginId: string, pluginRevisionId: string, hookId: string, enabled: boolean) => Promise<import('./codexContracts.js').PluginHookTrust>;
  loadPluginMarketplaces: (projectId?: string) => Promise<import('./codexContracts.js').PluginMarketplaceCatalog[]>;
  addPluginMarketplace: (input: { scope: import('./codexContracts.js').PluginScope; projectId?: string | null; source: import('./codexContracts.js').PluginDirectSource }) => Promise<import('./codexContracts.js').PluginMarketplaceCatalog>;
  refreshPluginMarketplace: (marketplaceId: string) => Promise<import('./codexContracts.js').PluginMarketplaceCatalog>;
  removePluginMarketplace: (marketplaceId: string) => Promise<{ removed: true; marketplaceId: string }>;
  bindPluginConnector: (
    pluginId: string,
    connectorId: string,
    input: { appTechnicalId: string; serverConfig: Record<string, unknown>; secret?: string | null; connected: boolean },
  ) => Promise<import('./codexContracts.js').PluginConnectorBinding>;
  revokePluginConnectorAuthorization: (connectorId: string) => Promise<{ revoked: true; connectorId: string; affectedPluginIds: string[] }>;
  setPluginMcpPolicy: (pluginId: string, serverId: string, input: { toolName?: string | null; enabled: boolean; approvalMode: import('./codexContracts.js').PluginApprovalMode }) => Promise<import('./codexContracts.js').PluginMcpPolicy>;
  invokePluginAppTool: (conversationId: string, pluginId: string, serverId: string, toolName: string, argumentsValue: Record<string, unknown>) => Promise<{ text?: string; structuredContent?: unknown; isError?: boolean }>;
}

export function createCodexApiClient(transport: LocalApiTransport): CodexApiClient {
  /** 同一冻结清单共享请求，最多保留最近 64 轮，随客户端连接隔离。 */
  const frozenSkills = new Map<string, Promise<SkillCatalog>>();
  const loadUsageOverview = async (refresh?: 'if-stale' | 'force'): Promise<UsageOverviewSnapshot> => {
    try {
      return await transport.request<UsageOverviewSnapshot>(refresh ? '/api/usage-overview/refresh' : '/api/usage-overview', refresh ? { method: 'POST', body: JSON.stringify({ force: refresh === 'force' }) } : undefined);
    } catch (error) {
      if (!(error instanceof ZeusApiError) || error.status !== 404) throw error;
      const analytics = await transport.request<CodexUsageAnalyticsSnapshot>('/api/codex/usage-analytics?range=7d');
      return normalizeLegacyCodexUsageOverview(analytics);
    }
  };

  return {
    loadGrokAccount: () => transport.request<GrokAccountCatalog>('/api/grok/account'),
    refreshGrokAccount: () => transport.request<GrokAccountCatalog>('/api/grok/account/refresh', { method: 'POST', body: '{}' }),
    startGrokLogin: () => transport.request<GrokAccountCatalog>('/api/grok/account/login', { method: 'POST', body: '{}' }),
    cancelGrokLogin: () => transport.request<GrokAccountCatalog>('/api/grok/account/cancel', { method: 'POST', body: '{}' }),
    disconnectGrokAccount: () => transport.request<GrokAccountCatalog>('/api/grok/account/disconnect', { method: 'POST', body: '{}' }),
    loadAntigravityAccount: () => transport.request<AntigravityAccountCatalog>('/api/antigravity/account'),
    loadAntigravityVerification: () => transport.request<{ url: string | null }>('/api/antigravity/account/verification'),
    refreshAntigravityAccount: () => transport.request<AntigravityAccountCatalog>('/api/antigravity/account/refresh', { method: 'POST', body: '{}' }),
    startAntigravityLogin: () => transport.request<AntigravityAccountCatalog>('/api/antigravity/account/login', { method: 'POST', body: '{}' }),
    cancelAntigravityLogin: () => transport.request<AntigravityAccountCatalog>('/api/antigravity/account/cancel', { method: 'POST', body: '{}' }),
    logoutAntigravityAccount: () => transport.request<AntigravityAccountCatalog>('/api/antigravity/account/logout', { method: 'POST', body: '{}' }),
    loadCopilotAccount: () => transport.request<CopilotAccountCatalog>('/api/copilot/account'),
    refreshCopilotAccount: () => transport.request<CopilotAccountCatalog>('/api/copilot/account/refresh', { method: 'POST', body: '{}' }),
    startCopilotLogin: () => transport.request<{ loginId: string; step: CopilotLoginStep }>('/api/copilot/account/login', { method: 'POST', body: '{}' }),
    loadCopilotLoginStep: (loginId) => transport.request<{ step: CopilotLoginStep }>(`/api/copilot/account/login/${encodeURIComponent(loginId)}`),
    advanceCopilotLogin: (loginId, loginInput) =>
      transport.request<{ step: CopilotLoginStep }>(`/api/copilot/account/login/${encodeURIComponent(loginId)}/advance`, { method: 'POST', body: JSON.stringify(loginInput === undefined ? {} : { input: loginInput }) }),
    cancelCopilotLogin: async (loginId) => {
      await transport.request(`/api/copilot/account/login/${encodeURIComponent(loginId)}/cancel`, { method: 'POST', body: '{}' });
    },
    logoutCopilotAccount: () => transport.request<CopilotAccountCatalog>('/api/copilot/account/logout', { method: 'POST', body: '{}' }),
    loadAgents: () => transport.request<AgentCatalogSnapshot>('/api/agents'),
    loadGlobalModelCapabilities: () => transport.request<GlobalModelCapabilitiesSnapshot>('/api/model-capabilities'),
    loadCodexTaskPushCapabilities: (projectId, taskId) => transport.request<CodexTaskPushCapabilities>(`/api/projects/${encodeURIComponent(projectId)}/codex-task-push-capabilities?taskId=${encodeURIComponent(taskId)}`),
    refreshTaskPushRepositoryRemote: async (projectId, taskId, repositoryId) => {
      const body = await buildWorkspaceGitCommandRequest({
        commandType: workspaceGitClientCommandTypes.taskPushRepositoryRefreshRemote,
        scopeKind: 'git_repository',
        scopeId: repositoryId,
        value: { taskId },
      });
      return transport.request<CodexTaskRepositoryCapability>(`/api/projects/${encodeURIComponent(projectId)}/codex-task-push-capabilities/repositories/${encodeURIComponent(repositoryId)}/refresh-remote`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    loadCodexAccount: () => transport.request<CodexAccountSnapshot>('/api/codex/account'),
    diagnoseCodexConnection: () => transport.request<CodexSubscriptionConnectionDiagnostic>('/api/codex/connection/diagnose', { method: 'POST', body: '{}' }),
    loadCodexUsageSummary: () => transport.request<CodexUsageSummarySnapshot>('/api/codex/usage-summary'),
    loadUsageOverview,
    loadUsageAnalytics: (input) => {
      const query = new URLSearchParams({ range: input.range });
      if (input.projectId) query.set('projectId', input.projectId);
      if (input.model) query.set('model', input.model);
      return transport.request<UsageAnalyticsSnapshot>(`/api/usage-analytics?${query.toString()}`);
    },
    loadCodexUsageAnalytics: (input) => {
      const query = new URLSearchParams({ range: input.range });
      if (input.projectId) query.set('projectId', input.projectId);
      if (input.model) query.set('model', input.model);
      return transport.request<CodexUsageAnalyticsSnapshot>(`/api/codex/usage-analytics?${query.toString()}`);
    },
    startCodexChatGptLogin: async () => {
      const body = await buildCodexPublicCommandRequest({
        commandType: codexPublicClientCommandTypes.accountLoginStart,
        scopeKind: 'provider_account',
        scopeId: codexPublicClientScopeIds.account,
        operationPrefix: 'codex_account_login',
        value: {},
      });
      return transport.request<CodexChatGptLogin>('/api/codex/account/login/chatgpt', { method: 'POST', body: JSON.stringify(body) });
    },
    /** 查询官方完成通知，不用上次登录留下的账号快照替代。 */
    loadCodexChatGptLoginStatus: (login) => transport.request<CodexChatGptLoginStatus>(`/api/codex/account/login/${encodeURIComponent(login.loginId)}?generationId=${encodeURIComponent(login.generationId)}`),
    logoutCodexAccount: async () => {
      /** 退出无秘密输入，仍携带操作身份用于回执追踪。 */
      const body = await buildCodexPublicCommandRequest({
        commandType: codexPublicClientCommandTypes.accountLogout,
        scopeKind: 'provider_account',
        scopeId: codexPublicClientScopeIds.account,
        operationPrefix: 'codex_account_logout',
        value: {},
      });
      await transport.request('/api/codex/account/logout', { method: 'POST', body: JSON.stringify(body) });
    },
    cancelCodexChatGptLogin: async (loginId) => {
      const body = await buildCodexPublicCommandRequest({
        commandType: codexPublicClientCommandTypes.accountLoginCancel,
        scopeKind: 'provider_account',
        scopeId: codexPublicClientScopeIds.account,
        operationPrefix: 'codex_account_login_cancel',
        value: { loginId },
      });
      await transport.request<{ cancelled: true }>(`/api/codex/account/login/${encodeURIComponent(loginId)}/cancel`, { method: 'POST', body: JSON.stringify(body) });
    },
    startTaskModelPush: async (taskId, input, lifecycle) => {
      const { idempotencyKey, ...body } = input;
      const commandBody = await buildConversationStartCommandRequest({
        commandType: conversationStartClientCommandTypes.taskConversationCreate,
        scopeKind: 'task',
        scopeId: taskId,
        operationSeed: idempotencyKey,
        reconnectIdentity: idempotencyKey,
        value: body,
      });
      lifecycle?.onOperationIdentity?.(commandBody.command.payload.operationIdentity);
      const acceptance = await transport.request<NativeOperationAcceptance>(`/api/tasks/${encodeURIComponent(taskId)}/conversations`, {
        method: 'POST',
        body: JSON.stringify(commandBody),
        // 创建任务工作区可能晚于普通写入期限，继续等待原命令的接纳回执。
        waitForLateReceipt: true,
      });
      return { acceptance, operationIdentity: commandBody.command.payload.operationIdentity };
    },
    loadTaskGitWorkspaces: (taskId) => transport.request<TaskWorkspacesSnapshot>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces`),
    loadTaskGitWorkspaceIndex: (taskId) => transport.request<TaskWorkspaceIndexCollection>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/index`),
    loadTaskGitWorkspaceSnapshot: (taskId, workspaceId) => transport.request<TaskWorkspaceSnapshotResponse>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/${encodeURIComponent(workspaceId)}/snapshot`),
    loadTaskWorkspaceFileDiff: (taskId, workspaceId, path, scope = 'working') =>
      transport.request<{
        path: string;
        diff: TaskGitDiffSummary;
      }>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/${encodeURIComponent(workspaceId)}/file-diff?path=${encodeURIComponent(path)}&scope=${encodeURIComponent(scope)}`),
    commitTaskWorkspace: async (taskId, workspaceId, input) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskWorkspaceCommit, scopeKind: 'task_workspace', scopeId: workspaceId, value: input });
      return transport.request<TaskWorkspaceCommitResult>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/${encodeURIComponent(workspaceId)}/commit`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    /** 使用既有 Git 命令信封补入仓库，连接重发沿用同一身份。 */
    attachTaskRepository: async (taskId, input) => {
      /** 固定本次补入的任务、环境和仓库输入。 */
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskRepositoryAttach, scopeKind: 'task', scopeId: taskId, value: input });
      return transport.request<{ workspace: { id: string } }>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/attach-repository`, { method: 'POST', body: JSON.stringify(body) });
    },
    /** 使用既有 Git 命令信封将游离 HEAD 工作树切到当前任务分支。 */
    checkoutTaskDetachedWorktrees: async (taskId, input) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskDetachedWorktreesCheckout, scopeKind: 'task', scopeId: taskId, value: input });
      return transport.request<{ branchName: string; switched: string[] }>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/checkout-detached`, { method: 'POST', body: JSON.stringify(body) });
    },
    commitAllTaskWorkspaces: async (taskId, input) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskWorkspaceCommitAll, scopeKind: 'task', scopeId: taskId, value: input });
      return transport.request<BatchTaskWorkspaceResponse>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/commit-all`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    pushTaskWorkspace: async (taskId, workspaceId) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskWorkspacePush, scopeKind: 'task_workspace', scopeId: workspaceId, value: {} });
      return transport.request<TaskWorkspacePushResult>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/${encodeURIComponent(workspaceId)}/push`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    pushAllTaskWorkspaces: async (taskId) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskWorkspacePushAll, scopeKind: 'task', scopeId: taskId, value: {} });
      return transport.request<BatchTaskWorkspaceResponse>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/push-all`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    pushTaskIntegration: async (taskId, integrationId) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskIntegrationPush, scopeKind: 'task_integration', scopeId: integrationId, value: {} });
      return transport.request<TaskIntegrationPushResult>(`/api/tasks/${encodeURIComponent(taskId)}/integrations/${encodeURIComponent(integrationId)}/push`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    reclaimTaskWorkspace: async (taskId, workspaceId) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskWorkspaceReclaim, scopeKind: 'task_workspace', scopeId: workspaceId, value: {} });
      return transport.request<{ workspace: unknown; result?: unknown }>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/${encodeURIComponent(workspaceId)}/reclaim`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    discardTaskWorkspace: async (taskId, workspaceId, confirmationText) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskWorkspaceDiscard, scopeKind: 'task_workspace', scopeId: workspaceId, value: { confirmationText } });
      return transport.request<{ workspace: unknown; result: unknown }>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/${encodeURIComponent(workspaceId)}/discard`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    stopTaskWorkspaceSessions: async (taskId, workspaceId) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskWorkspaceStopSessions, scopeKind: 'task_workspace', scopeId: workspaceId, value: {} });
      return transport.request<{ workspaceId: string; interrupted: number; cancelled: number }>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/${encodeURIComponent(workspaceId)}/stop-sessions`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    loadTaskIntegrations: (taskId) => transport.request<{ taskId: string; items: TaskIntegrationRecord[]; integrations: TaskIntegrationRecord[] }>(`/api/tasks/${encodeURIComponent(taskId)}/integrations`),
    startTaskIntegration: async (taskId, workspaceId, input) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskWorkspaceIntegrate, scopeKind: 'task_workspace', scopeId: workspaceId, value: input });
      return transport.request<TaskIntegrationStartResponse>(`/api/tasks/${encodeURIComponent(taskId)}/git-workspaces/${encodeURIComponent(workspaceId)}/integrate`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    loadTaskIntegrationConflict: (taskId, integrationId, path) =>
      transport.request<TaskIntegrationConflictFile>(`/api/tasks/${encodeURIComponent(taskId)}/integrations/${encodeURIComponent(integrationId)}/conflict?path=${encodeURIComponent(path)}`),
    startTaskIntegrationConflictAi: async (taskId, integrationId, path, content, fingerprint, permissionMode, idempotencyKey, skillId) => {
      const body = await buildWorkspaceGitCommandRequest({
        commandType: workspaceGitClientCommandTypes.taskIntegrationConflictAiSession,
        scopeKind: 'task_integration',
        scopeId: integrationId,
        value: { path, content, fingerprint, permissionMode, ...(skillId ? { skillId } : {}) },
        reconnectIdentity: idempotencyKey,
      });
      return transport.request<TaskIntegrationConflictAiSession>(`/api/tasks/${encodeURIComponent(taskId)}/integrations/${encodeURIComponent(integrationId)}/conflict/ai-session`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    resolveTaskIntegrationConflict: async (taskId, integrationId, path, content) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskIntegrationConflictResolve, scopeKind: 'task_integration', scopeId: integrationId, value: { path, content } });
      return transport.request<{ integration: TaskIntegrationRecord; result: { path: string; remainingConflictFiles: string[] } }>(`/api/tasks/${encodeURIComponent(taskId)}/integrations/${encodeURIComponent(integrationId)}/conflict`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
    },
    finalizeTaskIntegration: async (taskId, integrationId) => {
      const body = await buildWorkspaceGitCommandRequest({ commandType: workspaceGitClientCommandTypes.taskIntegrationFinalize, scopeKind: 'task_integration', scopeId: integrationId, value: {} });
      return transport.request<{
        integration: TaskIntegrationRecord;
        result: TaskIntegrationResult;
      }>(`/api/tasks/${encodeURIComponent(taskId)}/integrations/${encodeURIComponent(integrationId)}/finalize`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    loadCodexLegacyImports: () => transport.request<CodexLegacyImportSnapshot>('/api/codex-native/import'),
    startCodexLegacyImport: async (sourceConversationIds) => {
      const body = await buildCodexPublicCommandRequest({
        commandType: codexPublicClientCommandTypes.legacyImportStart,
        scopeKind: 'provider_import',
        scopeId: codexPublicClientScopeIds.legacyImport,
        operationPrefix: 'codex_legacy_import',
        value: { sourceConversationIds },
      });
      return transport.request<CodexLegacyImportResult>('/api/codex-native/import', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    },
    loadCodexLegacyImport: (importId) => transport.request<CodexLegacyImportResult>(`/api/codex-native/import/${encodeURIComponent(importId)}`),
    inspectCodexConfigImport: () => transport.request<CodexConfigImportPreview>('/api/codex-config/import'),
    importCodexConfig: async () => {
      const body = await buildCodexPublicCommandRequest({
        commandType: codexPublicClientCommandTypes.configurationImport,
        scopeKind: 'provider_configuration',
        scopeId: codexPublicClientScopeIds.configuration,
        operationPrefix: 'codex_configuration_import',
        value: {},
      });
      return transport.request<CodexConfigImportResult>('/api/codex-config/import', { method: 'POST', body: JSON.stringify(body) });
    },
    activateCodexConfig: async (input = {}) => {
      const body = await buildCodexPublicCommandRequest({
        commandType: codexPublicClientCommandTypes.configurationActivate,
        scopeKind: 'provider_configuration',
        scopeId: codexPublicClientScopeIds.configuration,
        operationPrefix: 'codex_configuration_activate',
        value: input,
      });
      /** 服务端完成模型目录与容量握手后才发布更新，失败时不宣告可用。 */
      const activation = await transport.request<CodexConfigActivationResult>('/api/codex-config/activate', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      globalThis.window?.dispatchEvent(new Event(codexCapabilitiesChangedEvent));
      return activation;
    },
    loadSkills: (projectId, forceReload = false, snapshotId) => {
      if (snapshotId) {
        /** 冻结清单不可变；失败移除缓存，后续打开仍可重新读取。 */
        let pending = frozenSkills.get(snapshotId);
        if (!pending) {
          pending = transport.request<SkillCatalog>(`/api/skills?snapshotId=${encodeURIComponent(snapshotId)}`).catch((error: unknown) => {
            frozenSkills.delete(snapshotId);
            throw error;
          });
          if (frozenSkills.size >= 64) frozenSkills.delete(frozenSkills.keys().next().value!);
          frozenSkills.set(snapshotId, pending);
        }
        return pending;
      }
      const query = new URLSearchParams();
      if (projectId) query.set('projectId', projectId);
      if (forceReload) query.set('forceReload', 'true');
      const suffix = query.size ? `?${query.toString()}` : '';
      return transport.request<SkillCatalog>(`/api/skills${suffix}`);
    },
    installSkill: async (source, projectId) => {
      const value = { projectId: projectId ?? null, source };
      const body = await buildCodexPublicCommandRequest({
        commandType: codexPublicClientCommandTypes.skillInstall,
        scopeKind: 'provider_configuration',
        scopeId: codexPublicClientScopeIds.skills,
        operationPrefix: 'zeus_skill_install',
        value,
      });
      return transport.request<SkillInstallResult>('/api/skills/install', { method: 'POST', body: JSON.stringify(body) });
    },
    removeSkill: async (skillId, projectId) => {
      const value = { projectId: projectId ?? null, skillId };
      const body = await buildCodexPublicCommandRequest({
        commandType: codexPublicClientCommandTypes.skillRemove,
        scopeKind: 'provider_configuration',
        scopeId: codexPublicClientScopeIds.skills,
        operationPrefix: 'zeus_skill_remove',
        value,
      });
      return transport.request<{ removed: true; skillId: string; name: string }>(`/api/skills/${encodeURIComponent(skillId)}`, { method: 'DELETE', body: JSON.stringify(body) });
    },
    loadPlugins: async (projectId) => {
      const suffix = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
      const result = await transport.request<{ plugins: import('./codexContracts.js').PluginDescriptor[] }>(`/api/plugins${suffix}`);
      return result.plugins;
    },
    loadPluginRuntimeStatus: () => transport.request<{ available: boolean; dangerouslyBypassHookTrust: boolean }>('/api/plugin-runtime-status'),
    installPlugin: (input) => transport.request<import('./codexContracts.js').PluginDescriptor>('/api/plugins/install', { method: 'POST', body: JSON.stringify({ ...input, projectId: input.projectId ?? null }) }),
    updatePlugin: (pluginId) => transport.request<import('./codexContracts.js').PluginDescriptor>(`/api/plugins/${encodeURIComponent(pluginId)}/update`, { method: 'POST' }),
    setPluginEnabled: (pluginId, enabled, expectedRevision) =>
      transport.request<import('./codexContracts.js').PluginDescriptor>(`/api/plugins/${encodeURIComponent(pluginId)}/enabled`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled, ...(expectedRevision === undefined ? {} : { expectedRevision }) }),
      }),
    removePlugin: (pluginId, expectedRevision) =>
      transport.request<{ removed: true; pluginId: string; retainedRevisionIds: string[] }>(`/api/plugins/${encodeURIComponent(pluginId)}`, {
        method: 'DELETE',
        body: JSON.stringify(expectedRevision === undefined ? {} : { expectedRevision }),
      }),
    trustPluginHook: (pluginId, pluginRevisionId, hookId, trusted) =>
      transport.request<import('./codexContracts.js').PluginHookTrust>(`/api/plugins/${encodeURIComponent(pluginId)}/hooks/${encodeURIComponent(hookId)}/trust`, {
        method: 'POST',
        body: JSON.stringify({ pluginRevisionId, trusted }),
      }),
    setPluginHookEnabled: (pluginId, pluginRevisionId, hookId, enabled) =>
      transport.request<import('./codexContracts.js').PluginHookTrust>(`/api/plugins/${encodeURIComponent(pluginId)}/hooks/${encodeURIComponent(hookId)}/enabled`, {
        method: 'PATCH',
        body: JSON.stringify({ pluginRevisionId, enabled }),
      }),
    loadPluginMarketplaces: async (projectId) => {
      const suffix = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
      const result = await transport.request<{ marketplaces: import('./codexContracts.js').PluginMarketplaceCatalog[] }>(`/api/plugin-marketplaces${suffix}`);
      return result.marketplaces;
    },
    addPluginMarketplace: (input) => transport.request<import('./codexContracts.js').PluginMarketplaceCatalog>('/api/plugin-marketplaces', { method: 'POST', body: JSON.stringify({ ...input, projectId: input.projectId ?? null }) }),
    refreshPluginMarketplace: (marketplaceId) => transport.request<import('./codexContracts.js').PluginMarketplaceCatalog>(`/api/plugin-marketplaces/${encodeURIComponent(marketplaceId)}/refresh`, { method: 'POST' }),
    removePluginMarketplace: (marketplaceId) => transport.request<{ removed: true; marketplaceId: string }>(`/api/plugin-marketplaces/${encodeURIComponent(marketplaceId)}`, { method: 'DELETE' }),
    bindPluginConnector: (pluginId, connectorId, input) =>
      transport.request<import('./codexContracts.js').PluginConnectorBinding>(`/api/plugins/${encodeURIComponent(pluginId)}/connectors/${encodeURIComponent(connectorId)}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    revokePluginConnectorAuthorization: (connectorId) =>
      transport.request<{ revoked: true; connectorId: string; affectedPluginIds: string[] }>(`/api/plugin-connectors/${encodeURIComponent(connectorId)}/authorization`, { method: 'DELETE' }),
    setPluginMcpPolicy: (pluginId, serverId, input) =>
      transport.request<import('./codexContracts.js').PluginMcpPolicy>(`/api/plugins/${encodeURIComponent(pluginId)}/mcp/${encodeURIComponent(serverId)}/policy`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    invokePluginAppTool: (conversationId, pluginId, serverId, toolName, argumentsValue) =>
      transport.request<{ text?: string; structuredContent?: unknown; isError?: boolean }>(
        `/api/conversations/${encodeURIComponent(conversationId)}/plugin-app-tools/${encodeURIComponent(pluginId)}/${encodeURIComponent(serverId)}/${encodeURIComponent(toolName)}`,
        { method: 'POST', body: JSON.stringify({ arguments: argumentsValue }) },
      ),
  };
}

function normalizeLegacyCodexUsageOverview(analytics: CodexUsageAnalyticsSnapshot): UsageOverviewSnapshot {
  const currentDate = new Date();
  const today = localDateKey(currentDate);
  const sevenDayStartDate = new Date(currentDate.getFullYear(), currentDate.getMonth(), currentDate.getDate());
  sevenDayStartDate.setDate(sevenDayStartDate.getDate() - 6);
  const sevenDayStart = localDateKey(sevenDayStartDate);
  const dailyAccount = analytics.official.dailyUsageBuckets?.filter((bucket) => bucket.startDate >= sevenDayStart && bucket.startDate <= today).map((bucket) => ({ date: bucket.startDate, totalTokens: bucket.tokens })) ?? null;
  const todayLocal = analytics.local.daily.find((bucket) => bucket.date === today) ?? emptyLocalUsageTotals();
  /** 旧后台只返回七日分析；更长范围沿用已知下限并明确标记为不完整。 */
  const overviewRanges = {
    today: { local: todayLocal, costBreakdown: [], outputRateBreakdown: [], complete: false },
    '7d': { local: analytics.local.totals, costBreakdown: [], outputRateBreakdown: [], complete: false },
    '30d': { local: analytics.local.totals, costBreakdown: [], outputRateBreakdown: [], complete: false },
    all: { local: analytics.local.totals, costBreakdown: [], outputRateBreakdown: [], complete: false },
  };
  return {
    providers: [
      {
        providerId: 'codex',
        sourceId: 'codex',
        name: 'Codex',
        kind: 'subscription',
        deleted: false,
        cacheUsageAvailable: true,
        planType: analytics.official.planType,
        officialState: analytics.official.state,
        rateLimitWindows: analytics.official.rateLimitWindows,
        officialCreditBalance: analytics.official.creditBalance,
        officialCreditsUnlimited: analytics.official.creditsUnlimited,
        accountTodayTokens: dailyAccount?.find((bucket) => bucket.date === today)?.totalTokens ?? null,
        accountSevenDayTokens: dailyAccount && dailyAccount.length > 0 ? dailyAccount.reduce((sum, bucket) => sum + bucket.totalTokens, 0) : null,
        dailyAccount,
        overviewRanges,
        dailyLocal: analytics.local.daily,
        collectionStartedAt: analytics.local.collectionStartedAt,
        updatedAt: analytics.updatedAt,
        stale: analytics.official.stale,
        error: analytics.official.error,
      },
    ],
    updatedAt: analytics.updatedAt,
    providerCoverage: 'codex-only-compatibility',
  };
}

function emptyLocalUsageTotals() {
  return {
    totalTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    conversationCount: 0,
    turnCount: 0,
    cacheHitRate: null,
    outputTokensPerSecond: null,
    estimatedCredits: null,
    apiEquivalentUsd: null,
    cacheSavingsUsd: null,
    priceCoverage: null,
  };
}

function localDateKey(value: Date): string {
  return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-');
}

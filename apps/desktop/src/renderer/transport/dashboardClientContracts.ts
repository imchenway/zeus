import type { ProjectGitAction, ProjectGitActionResponse, ProjectGitCommitDetail, ProjectGitWorkbenchSnapshot, ProjectGitOperationPage, GitDiffSummary } from '../features/git/gitContracts.js';
import type { ZeusClientPerformanceSpan } from './localApiTransport.js';
import type { ProjectGitPushPreview, ProjectGitPushPreviewInput } from '../features/git/gitContracts.js';

export interface DashboardClientOptions {
  baseUrl: string;
  apiToken: string;
  executionHostTransition?: ExecutionHostTransition;
  readOnlyValidation?: ReadOnlyValidationIdentity;
  refreshLocalServerConfig?: () => Promise<DashboardClientOptions>;
  projectGitWorkbench?: ProjectGitWorkbenchBridge;
  onPerformanceSpan?: (span: ZeusClientPerformanceSpan) => void;
}

export interface ReadOnlyValidationIdentity {
  mode: 'read_only_validation';
  runId: string;
  manifestHash: string;
  databaseSha256: string;
}

export interface ProjectGitWorkbenchBridge {
  /** 只通过当前桌面主进程读取操作账本。 */
  loadOperations: (projectId: string, cursor?: string) => Promise<ProjectGitOperationPage>;
  loadWorkbench: (projectId: string, includePatches?: boolean, deliveryOnly?: boolean) => Promise<ProjectGitWorkbenchSnapshot>;
  /** 项目当前分支与候选引用由当前桌面进程读取。 */
  loadBranches?: (projectId: string, includeReferences: boolean) => Promise<import('@zeus/git-core').ProjectGitBranchSelection>;
  loadCommit: (projectId: string, repositoryId: string, commitHash: string) => Promise<ProjectGitCommitDetail>;
  /** 推送预览跟随当前桌面版本，不能交给另一宿主解析仓库身份。 */
  loadPushPreview: (projectId: string, repositoryId: string, input: ProjectGitPushPreviewInput) => Promise<ProjectGitPushPreview>;
  loadComparison: (projectId: string, repositoryId: string, ref: string, mode: 'current' | 'working-tree' | 'staged' | 'unstaged', path?: string, summaryOnly?: boolean) => Promise<GitDiffSummary>;
  execute: (projectId: string, repositoryId: string, action: ProjectGitAction) => Promise<ProjectGitActionResponse>;
}

export interface ExecutionHostTransition {
  state: 'current' | 'draining_previous';
  currentAppVersion: string;
  hostAppVersion: string;
  capabilities: {
    nativeConversationSources: Array<'task_push' | 'code_review' | 'conflict_resolution'>;
    readOnlyValidation?: ReadOnlyValidationIdentity;
  };
}

export interface ZeusRealtimeEvent {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

/** quitting 表示主动退出，界面不再显示断线恢复提示。 */
export type ZeusRealtimeConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'quitting';

import { PushDialog } from '../git/GitPushDialog.js';
import type { PushSelection, OperationTone } from '../git/gitWorkbenchTypes.js';
import type { ProjectGitRepositoryWorkbenchItem } from '../apiClient.js';
import { GitDeliveryRunControl, readGitDeliverySettings, type GitDeliveryClient } from '../git/GitDeliveryRunControl.js';
import { usePresenceOpen } from '../ui/MotionPresence.js';
import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { prefetchGitDiff, useGitDiffReadAhead, useGitDeliveryFileDiff, type GitDiffRead, type GitDiffReadTarget } from '../git/gitDiffReadAhead.js';
import {
  buildTaskCommitMessageSuggestion,
  canSkipTaskMergeWithoutSource,
  defaultGitDeliveryMergeMode,
  gitConflictPreservationInstructions,
  resolveGitDeliveryRootWorkspace,
  type GitDeliveryInput,
  type GitDeliverySettings,
  type TaskWorkspaceConflictRecovery,
} from '@zeus/shared';
import { type DashboardClient, type TaskRecord, ZeusApiError } from '../apiClient.js';
import type {
  TaskBranchFileChange,
  TaskGitFileStatus,
  TaskIntegrationConflictFile,
  TaskIntegrationConflictPermissionMode,
  TaskIntegrationRecord,
  TaskIntegrationResult,
  TaskWorkspaceIndexCollection,
  TaskWorkspaceIndexSnapshot,
  TaskWorkspaceSnapshot,
} from '../session/sessionTypes.js';
import {
  GitDeliveryWorkspace,
  GitDeliveryActions,
  DeliveryRepositoryFileTree,
  DeliveryFeedbackNotice,
  InitialLoadState,
  repositoryLabel,
  type DiffScope,
  type BusyAction,
  type DeliveryFile,
  type DeliveryFeedback,
  type BatchDeliveryResult,
  type BatchDeliveryStatus,
  type DeliveryRepositoryGroup,
} from '../git/GitDeliveryWorkspace.js';
import { Button } from '../ui/Button.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import { formatVisibleApplicationError, VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { TaskGitConflictWorkspace } from './TaskGitConflictWorkspace.js';
import { loadGitCommitModelOptions } from '../git/gitCommitModels.js';
import { useGitDeliveryRefresh } from '../git/useGitDeliveryRefresh.js';
import { deliveryWorkspacesForConversationBranch } from './taskGitWorkspaceScope.js';
import { type ConflictDocument, countUnresolvedConflictBlocks, createConflictDocument, serializeConflictForGit } from './taskConflictModel.js';

type DeliveryClient = GitDeliveryClient &
  Pick<
    DashboardClient,
    | 'loadTaskGitWorkspaceIndex'
    | 'checkoutTaskDetachedWorktrees'
    | 'subscribeEvents'
    | 'loadTaskGitWorkspaceSnapshot'
    | 'loadTaskWorkspaceFileDiff'
    | 'commitTaskWorkspace'
    | 'pushTaskIntegration'
    | 'loadProjectGitWorkbench'
    | 'loadProjectGitPushPreview'
    | 'loadProjectGitCommit'
    | 'loadTaskIntegrations'
    | 'startTaskIntegration'
    | 'loadTaskIntegrationConflict'
    | 'startTaskIntegrationConflictAi'
    | 'resolveTaskIntegrationConflict'
    | 'finalizeTaskIntegration'
    | 'loadSkills'
    | 'sendNativeMessage'
    | 'loadGitCommitModels'
    | 'generateGitCommitMessage'
  >;

export interface PendingConflictAiStart {
  idempotencyKey: string;
  taskId: string;
  projectId: string;
  integrationId: string;
  path: string;
  content: string;
  fingerprint: string;
  permissionMode: TaskIntegrationConflictPermissionMode;
  skillId?: string;
  /** 本次冲突接管同时推进原工作目录的完整交付；旧待办不自动扩大已确认范围。 */
  deliveryInput?: GitDeliveryInput;
}

const pendingConflictAiStartPrefix = 'zeus.conflict-ai-start:';

export function persistPendingConflictAiStart(input: PendingConflictAiStart): () => void {
  if (typeof window === 'undefined') throw new Error('冲突处理准备状态需要本机持久存储。');
  const key = `${pendingConflictAiStartPrefix}${encodeURIComponent(input.idempotencyKey)}`;
  window.localStorage.setItem(key, JSON.stringify(input));
  return () => window.localStorage.removeItem(key);
}

export function listPendingConflictAiStarts(): PendingConflictAiStart[] {
  if (typeof window === 'undefined') return [];
  const pending: PendingConflictAiStart[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (!key?.startsWith(pendingConflictAiStartPrefix)) continue;
    try {
      const parsed = JSON.parse(window.localStorage.getItem(key) ?? '') as Partial<PendingConflictAiStart>;
      if (
        typeof parsed.idempotencyKey === 'string' &&
        typeof parsed.taskId === 'string' &&
        typeof parsed.projectId === 'string' &&
        typeof parsed.integrationId === 'string' &&
        typeof parsed.path === 'string' &&
        typeof parsed.content === 'string' &&
        typeof parsed.fingerprint === 'string' &&
        (parsed.skillId === undefined || (typeof parsed.skillId === 'string' && /^[a-f0-9]{32}$/u.test(parsed.skillId))) &&
        (parsed.permissionMode === 'auto' || parsed.permissionMode === 'full-access')
      ) {
        pending.push(parsed as PendingConflictAiStart);
      }
    } catch {
      // 无法读取的旧信封不参与自动派发，也不影响其他待启动操作。
    }
  }
  return pending;
}

export function clearPendingConflictAiStart(idempotencyKey: string): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(`${pendingConflictAiStartPrefix}${encodeURIComponent(idempotencyKey)}`);
}

interface ConflictDraft {
  fingerprint: string;
  document: ConflictDocument;
}

interface TaskGitMergeModalProps {
  open: boolean;
  /** 隐藏预热期为 false，仅预拉文件清单与首文件；正式显示后才建立目录监听与批量预读。 */
  active?: boolean;
  /** 预热转显示或停泊唤回时递增，驱动后台静默校准最新改动。 */
  revealSequence?: number;
  language: 'zh-CN' | 'en-US';
  task: TaskRecord | null;
  projectName?: string;
  currentConversationWorkspaceId?: string | null;
  refreshRevision?: number;
  client: DeliveryClient | null;
  executionReady?: boolean;
  onChanged?: () => void | Promise<void>;
  onQueueConflictAiStart?: (input: PendingConflictAiStart) => () => void;
  onOpenConversation: (taskId: string, conversationId: string) => void | Promise<void>;
  onClose: () => void;
}

type TaskGitMergeModalContentProps = Omit<TaskGitMergeModalProps, 'task'> & { task: TaskRecord };

/** 代码交付统一入口；关闭或切换任务时重建本次交付选择。 */
export function TaskGitMergeModal(props: TaskGitMergeModalProps) {
  if (!props.open || !props.task) return null;
  // 任务身份隔离弹窗状态；关闭时立即取消旧读取，退出结束后卸载，切换任务不复用旧工作区。
  return <TaskGitMergeModalContent key={props.task.id} {...props} task={props.task} />;
}

/** 组织多仓库审查、目标分支选择及逐仓交付结果。 */
function TaskGitMergeModalContent(props: TaskGitMergeModalContentProps) {
  /** 退出立即取消旧读取，快速重开时重新加载当前任务。 */
  const interactionOpen = usePresenceOpen() && props.open;
  /** 仅正式显示后启用实时目录监听和相邻多文件预读。 */
  const live = interactionOpen && props.active !== false;
  const zh = props.language === 'zh-CN';
  const standaloneWindow = typeof document !== 'undefined' && document.body.dataset.surface === 'task-git-delivery';
  const initialConversationWorkspaceIdRef = useRef(props.currentConversationWorkspaceId);
  /** 异步详情读取与窗口复用始终使用最新会话上下文。 */
  useEffect(() => {
    initialConversationWorkspaceIdRef.current = props.currentConversationWorkspaceId;
  }, [props.currentConversationWorkspaceId]);
  const [workspaceIndex, setWorkspaceIndex] = useState<TaskWorkspaceIndexCollection | null>(null);
  const [workspaceDetails, setWorkspaceDetails] = useState<Record<string, TaskWorkspaceSnapshot>>({});
  const [detailStates, setDetailStates] = useState<Record<string, 'loading' | 'error'>>({});
  const [integrations, setIntegrations] = useState<TaskIntegrationRecord[]>([]);
  const [workspaceId, setWorkspaceId] = useState('');
  const [diffScope, setDiffScope] = useState<DiffScope>('working');
  const [selectedFile, setSelectedFile] = useState('');
  const [selectedWorkspaceIds, setSelectedWorkspaceIds] = useState<string[]>([]);
  const [selectedPathsByWorkspace, setSelectedPathsByWorkspace] = useState<Record<string, string[]>>({});
  const [message, setMessage] = useState('');
  /** 流式结果只作预览，生成失败、停止或手动编辑时保留已有提交说明。 */
  const [generatedMessage, setGeneratedMessage] = useState<string | null>(null);
  /** 提交信息生成结果与提交、合入、推送的反馈分别显示。 */
  const [commitGenerationFeedback, setCommitGenerationFeedback] = useState('');
  /** 请求控制器同时防重复点击，并在关闭或选择变化时取消旧生成。 */
  const commitGenerationController = useRef<AbortController | null>(null);
  /** 单独合入和组合交付共用本次选定的合入方式。 */
  const [mode, setMode] = useState<GitDeliveryInput['mode']>(defaultGitDeliveryMergeMode);
  /** 标题栏承载当前任务交付的设置入口。 */
  const [deliverySettingsHost, setDeliverySettingsHost] = useState<HTMLDivElement | null>(null);
  const [integration, setIntegration] = useState<TaskIntegrationRecord | null>(null);
  const [conflictWorkspaceOpen, setConflictWorkspaceOpen] = useState(false);
  const [conflictPath, setConflictPath] = useState('');
  const [conflict, setConflict] = useState<TaskIntegrationConflictFile | null>(null);
  const [conflictDocument, setConflictDocument] = useState<ConflictDocument | null>(null);
  const conflictDraftsRef = useRef<Record<string, ConflictDraft>>({});
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [loadRevision, setLoadRevision] = useState(0);
  const [snapshotRevision, setSnapshotRevision] = useState(0);
  /** 保存后的读取优先于更早的后台刷新，关闭后禁止旧结果回写。 */
  const reloadRevision = useRef(0);
  /** React 状态刷新前也阻止重复点击；跨窗口重复请求仍由既有消息身份保护。 */
  const continuingConflictRef = useRef(false);
  /** 弹窗只包含已合入成果及其真实项目仓库，不扩大任务推送权限。 */
  const [pushScope, setPushScope] = useState<{ repositories: ProjectGitRepositoryWorkbenchItem[]; targets: Array<{ selection: PushSelection; integrationId: string; workspaceId: string }>; revision: string } | null>(null);
  /** 共享推送弹窗展示逐仓结果。 */
  const [pushResults, setPushResults] = useState<Array<{ repositoryId: string; repositoryName: string; tone: OperationTone; message: string }>>([]);
  const [feedback, setFeedback] = useState<DeliveryFeedback | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** 游离工作树切分支失败时就近显示，避免把局部阻塞推到顶部栏。 */
  const [detachedCheckoutError, setDetachedCheckoutError] = useState<unknown>(null);
  /** 手动调整前，新到达的文件继续参与默认勾选。 */
  const selectionEdited = useRef(false);
  /** 已应用到展示与默认焦点的会话工作区，避免详情刷新覆盖用户在同一分支内的选择。 */
  const appliedConversationWorkspaceIdRef = useRef<string | null | undefined>(undefined);

  const selectedWorkspace = workspaceDetails[workspaceId] ?? null;
  /** 文件路径相同但工作区或比较范围不同仍属于新的预览。 */
  const diffIdentity = JSON.stringify([props.task.id, workspaceId, selectedFile, diffScope]);
  /** 四十八个文件以内复用同一审核快照的结果与在途请求；刷新后重新核验。 */
  const fileDiffReads = useMemo(() => new Map<string, GitDiffRead>(), [props.client, props.task.id, snapshotRevision]);
  /** 任务预读仍使用原工作区与范围接口，不借用项目默认仓库。 */
  const fileDiffTarget = useCallback(
    (id: string, path: string): GitDiffReadTarget | null => {
      const client = props.client;
      if (!client || !path) return null;
      return {
        key: JSON.stringify([props.task.id, id, path, diffScope, snapshotRevision]),
        previewRequest: { kind: 'task-git', taskId: props.task.id, workspaceId: id, path, scope: diffScope },
        load: () => client.loadTaskWorkspaceFileDiff(props.task.id, id, path, diffScope).then((result) => result.diff),
      };
    },
    [props.client, props.task.id, diffScope, snapshotRevision],
  );
  const workspaceError = selectedWorkspace?.comparisonError ?? selectedWorkspace?.reviewError ?? null;
  /** 当前差异标题保留仓库与完整路径，合并工具栏后仍能识别文件来源。 */
  const selectedDiffTitle = selectedWorkspace ? `${repositoryLabel(selectedWorkspace, zh)} / ${selectedFile}` : zh ? '差异对比' : 'Diff';
  /** 交付范围固定为当前工作目录；没有会话定位时使用当前审阅的开发线。 */
  const visibleWorkspaceItems = useMemo(
    () => deliveryWorkspacesForConversationBranch(workspaceIndex?.items ?? [], props.currentConversationWorkspaceId || workspaceId),
    [workspaceIndex?.items, props.currentConversationWorkspaceId, workspaceId],
  );
  /** 冲突开发线沿用原环境；其他任务环境的失效仓库不应阻止当前目录交付。 */
  const environmentIds = new Set(visibleWorkspaceItems.map((workspace) => (workspace.kind === 'conflict' ? resolveGitDeliveryRootWorkspace(workspaceIndex?.items ?? [], workspace.id) : workspace)?.environmentId));
  const unavailableRepositories = workspaceIndex?.unavailableRepositories?.filter((repository) => environmentIds.has(repository.environmentId)) ?? [];
  /** 游离 HEAD 工作树可直接原地切到当前环境的任务分支，保留全部未提交改动。 */
  const detachedRepositories = unavailableRepositories.filter((repository) => repository.reason === 'detached_head');
  const detachedEnvironmentIds = [...new Set(detachedRepositories.map((repository) => repository.environmentId))];
  const recoveryBranchName = visibleWorkspaceItems.find((workspace) => workspace.kind !== 'conflict' && workspace.state !== 'discarded')?.branchName ?? '';
  /** 用户选择只属于当前窗口，刷新目录不覆盖已选目标。 */
  const [selectedTargetBranches, setSelectedTargetBranches] = useState<Record<string, string>>({});
  /** 未手动选择的仓库默认使用创建时记录的来源分支。 */
  const targetBranchesByWorkspace = useMemo(
    () => Object.fromEntries((workspaceIndex?.items ?? []).map((workspace) => [workspace.id, selectedTargetBranches[workspace.id] ?? workspace.sourceBranch])),
    [workspaceIndex?.items, selectedTargetBranches],
  );
  /** 所有交付操作均严格覆盖左侧已勾选的非放弃仓库与文件。 */
  const selectedDeliveryWorkspaceIds = visibleWorkspaceItems.filter((workspace) => workspace.state !== 'discarded' && selectedWorkspaceIds.includes(workspace.id)).map((workspace) => workspace.id);
  /** 已证明无改动的已选仓库仍纳入范围，它无需选择合入来源。 */
  const mergeWorkspaceIds = selectedDeliveryWorkspaceIds.filter((id) => {
    const workspace = workspaceDetails[id];
    return !workspace || !canSkipTaskMergeWithoutSource(workspace, workspace.review, workspace.branchComparison?.taskHeadSha);
  });
  /** 已勾选仓库详情缺失时阻止执行，未勾选的失效仓库不阻断其他已选仓库。 */
  const selectionUnavailable = selectedDeliveryWorkspaceIds.some((id) => !workspaceDetails[id] || workspaceDetails[id].reviewError || workspaceDetails[id].comparisonError);
  /** 冻结本次选定仓库的勾选文件及当前选择的目标分支。 */
  function buildDeliveryInput(workspaceIds: string[]): Omit<GitDeliveryInput, 'settings'> {
    return {
      scope: { kind: 'task', taskId: props.task.id },
      message,
      mode,
      repositories: workspaceIds.map((id) => {
        /** 读取失败时保留仓库身份，接纳前由 selectionUnavailable 阻止执行。 */
        const workspace = workspaceDetails[id];
        const skipMerge = Boolean(workspace && canSkipTaskMergeWithoutSource(workspace, workspace.review, workspace.branchComparison?.taskHeadSha));
        return {
          repositoryId: id,
          paths: selectedPathsByWorkspace[id] ?? [],
          expectedBranch: workspace?.branchName ?? '',
          expectedHeadSha: workspace?.review?.headSha ?? workspace?.branchComparison?.taskHeadSha ?? workspace?.headSha ?? '',
          mergeBranch: skipMerge ? '' : (targetBranchesByWorkspace[id] ?? ''),
        };
      }),
    };
  }
  const deliveryInput = buildDeliveryInput(selectedDeliveryWorkspaceIds);
  /** 接纳结果未知时，同一份完整输入继续使用原幂等身份。 */
  const directoryRequest = useRef<{ json: string; key: string } | null>(null);
  /** 提前列出目标分支不可用或仍有其他目标待办的仓库，不能静默跳过。 */
  const targetIssues = useMemo<BatchDeliveryResult[]>(
    () =>
      mergeWorkspaceIds.flatMap((selectedId) => {
        /** 详情未读取时沿用既有加载和逐仓跳过提示。 */
        const workspace = workspaceDetails[selectedId];
        if (!workspace) return [];
        /** 校验显式目标，禁止续办另一个目标的旧合入。 */
        const targetBranch = targetBranchesByWorkspace[selectedId];
        /** 可选择的未知来源由现有分支选择器提示。 */
        if (!targetBranch && !workspace.sourceBranch && workspace.targetBranches.some((branch) => branch !== workspace.branchName)) return [];
        /** 未完成合入继续保留其真实目标，与当前统一选择分别展示。 */
        const recovery = findRecoverableIntegration(integrations, selectedId);
        /** 用户可见原因也作为批量结果，避免按钮计数和执行反馈采用不同口径。 */
        const message =
          targetBranch === workspace.branchName
            ? zh
              ? `任务分支不能合入自身：${targetBranch}。`
              : `The task branch cannot merge into itself: ${targetBranch}.`
            : !targetBranch
              ? zh
                ? '没有可合入的本地来源分支。'
                : 'No local source branch is available.'
              : !workspace.targetBranches.includes(targetBranch)
                ? zh
                  ? `本地没有目标分支 ${targetBranch}。`
                  : `Local target branch ${targetBranch} is missing.`
                : recovery && recovery.targetBranch !== targetBranch
                  ? zh
                    ? `上次合入 ${recovery.targetBranch} 尚未完成，请先处理原合入。`
                    : `The previous merge into ${recovery.targetBranch} is unfinished. Resolve it first.`
                  : '';
        return message ? [{ workspaceId: selectedId, repositoryName: repositoryLabel(workspace, zh), status: 'skipped' as const, message }] : [];
      }),
    [mergeWorkspaceIds, workspaceDetails, targetBranchesByWorkspace, integrations, zh],
  );
  const workingFiles = useMemo(() => collectWorkingFiles(selectedWorkspace), [selectedWorkspace]);
  const committedFiles = useMemo(() => (selectedWorkspace?.branchComparison?.files ?? []).map(toCommittedDeliveryFile), [selectedWorkspace?.branchComparison?.files]);
  const repositoryGroups = useMemo<DeliveryRepositoryGroup[]>(
    () =>
      visibleWorkspaceItems
        .filter((workspace) => !workspace.unavailable)
        .map((workspace) => {
          const detail = workspaceDetails[workspace.id];
          return {
            workspace,
            localPath: detail?.worktreePath ?? detail?.repositoryPath,
            detail,
            workingPaths: detail && !detail.reviewError && !detailStates[workspace.id] ? collectWorkingFiles(detail).map((file) => file.path) : undefined,
            loadState: detailStates[workspace.id] ?? ((diffScope === 'committed' ? detail?.comparisonError : detail?.reviewError) ? ('error' as const) : undefined),
            statusLabel: workspaceStateLabel(workspace, detail, detailStates[workspace.id], zh, integrations, targetBranchesByWorkspace[workspace.id]),
            files: diffScope === 'committed' ? (detail?.branchComparison?.files ?? []).map(toCommittedDeliveryFile) : collectWorkingFiles(detail).map(toWorkingDeliveryFile),
          };
        }),
    [visibleWorkspaceItems, workspaceDetails, diffScope, zh, detailStates, integrations, targetBranchesByWorkspace],
  );
  /** 预读当前文件附近的条目，首次显示不等待其他仓库或全部文件。 */
  const readAheadTargets = useMemo(() => {
    const group = repositoryGroups.find((group) => group.workspace.id === workspaceId) ?? repositoryGroups[0];
    if (!group) return [];
    const start = Math.max(0, group.files.findIndex((file) => file.path === selectedFile) - 2);
    return group.files.slice(start, start + 32).flatMap((file) => {
      const target = fileDiffTarget(group.workspace.id, file.path);
      return target ? [target] : [];
    });
  }, [repositoryGroups, workspaceId, selectedFile, fileDiffTarget]);
  /** 当前可见工作区的文件立即成为审阅目标，补丁独立更新。 */
  const diffTarget = useMemo(() => (interactionOpen && selectedWorkspace?.id ? fileDiffTarget(selectedWorkspace.id, selectedFile) : null), [interactionOpen, selectedWorkspace?.id, selectedFile, fileDiffTarget]);
  const fileReview = useGitDeliveryFileDiff(fileDiffReads, diffTarget, diffIdentity);
  useGitDiffReadAhead(fileDiffReads, readAheadTargets, live && busyAction === null && !fileReview.diffLoading);

  /** 文件范围变化后审阅首个实际变动，不保留已隐藏目录的差异。 */
  useEffect(() => {
    const current = repositoryGroups.find((group) => group.workspace.id === workspaceId && group.files.length > 0);
    if (current) return;
    const first = repositoryGroups.find((group) => group.files.length > 0);
    if (first && first.workspace.id !== workspaceId) {
      setWorkspaceId(first.workspace.id);
      setSelectedFile(first.files[0]!.path);
    }
    if (!first) {
      setSelectedFile('');
    }
  }, [repositoryGroups, workspaceId]);
  const totalWorkingFiles = useMemo(() => visibleWorkspaceItems.reduce((total, workspace) => total + collectWorkingFiles(workspaceDetails[workspace.id]).length, 0), [visibleWorkspaceItems, workspaceDetails]);
  const totalCommittedFiles = useMemo(() => visibleWorkspaceItems.reduce((total, workspace) => total + (workspaceDetails[workspace.id]?.branchComparison?.files.length ?? 0), 0), [visibleWorkspaceItems, workspaceDetails]);
  const selectedWorkspaceIdSet = useMemo(() => new Set(selectedWorkspaceIds), [selectedWorkspaceIds]);
  const selectedCommitFileCount = useMemo(() => selectedWorkspaceIds.reduce((total, selectedId) => total + (selectedPathsByWorkspace[selectedId]?.length ?? 0), 0), [selectedWorkspaceIds, selectedPathsByWorkspace]);
  /** 多仓提交仅排除仍有冲突的仓库，其余仓库照常交付。 */
  const committableFileCount = selectedWorkspaceIds.reduce((total, selectedId) => total + (workspaceDetails[selectedId]?.review?.conflictFiles.length ? 0 : (selectedPathsByWorkspace[selectedId]?.length ?? 0)), 0);
  /** 仅向模型发送本次真正可提交的勾选文件，冲突仓库沿用提交入口的排除规则。 */
  const commitGenerationSelection = selectedWorkspaceIds.flatMap((selectedId) => {
    /** 已读取详情的仓库才有可验证的任务身份与文件范围。 */
    const workspace = workspaceDetails[selectedId];
    /** 复制选择快照，生成过程中不引用可变的交付范围。 */
    const paths = selectedPathsByWorkspace[selectedId] ?? [];
    return workspace && paths.length && !workspace.review?.conflictFiles.length ? [{ repositoryId: workspace.id, relativePath: '.', paths: [...paths] }] : [];
  });
  /** 分支、HEAD 与文件范围变化时取消生成，避免复用旧现场结果。 */
  const commitGenerationSelectionKey = JSON.stringify(commitGenerationSelection.map((item) => [item, workspaceDetails[item.repositoryId]?.branchName, workspaceDetails[item.repositoryId]?.review?.headSha]));
  useEffect(() => () => commitGenerationController.current?.abort(), [interactionOpen, props.task.id, props.client, props.currentConversationWorkspaceId, commitGenerationSelectionKey]);
  /** 聚焦仓库和勾选仓库均呈现续办入口，避免多仓反馈遗漏需要处理的现场。 */
  const conflictingWorkspaces = Object.values(workspaceDetails).filter((workspace) => (workspace.id === workspaceId || selectedWorkspaceIds.includes(workspace.id)) && Boolean(workspace.review?.conflictFiles.length));
  const selectedPushCandidateCount = useMemo(
    () => selectedWorkspaceIds.filter((selectedId) => Boolean(workspaceDetails[selectedId]?.remoteName && findDeliveredIntegration(workspaceDetails[selectedId], integrations, targetBranchesByWorkspace[selectedId]))).length,
    [selectedWorkspaceIds, workspaceDetails, integrations, targetBranchesByWorkspace],
  );
  const activeConflict = integration?.state === 'conflicted' ? integration : null;
  const unresolvedConflict = conflictWorkspaceOpen && activeConflict && activeConflict.conflictFiles.length > 0 ? activeConflict : null;
  const conflictReadyToFinalize = Boolean(conflictWorkspaceOpen && activeConflict && activeConflict.conflictFiles.length === 0);
  /** 多仓结果并入冲突页标题栏，操作按钮与其他提示仍在原位置可见。 */
  const headerFeedback = conflictWorkspaceOpen && Boolean(feedback?.results?.length) && !feedback?.onAction;
  const pendingLocalSync = integration?.state === 'pending_local_sync' ? integration : null;
  const busy = busyAction !== null;
  const loading = busyAction === 'loading' && workspaceIndex === null;
  /** 已有列表且首选文件已确定，或当前仓库没有可预览文件。 */
  const contentReady = (selectedWorkspace !== null || !Object.values(detailStates).includes('loading')) && (selectedFile !== '' || (diffScope === 'committed' ? committedFiles : workingFiles).length === 0);
  const dismissDisabled = busyAction !== null && busyAction !== 'loading' && busyAction !== 'commit-message';
  const unresolvedConflictBlocks = useMemo(() => countUnresolvedConflictBlocks(conflictDocument), [conflictDocument]);

  /** 首次打开初始化选择状态；预热或停泊复用窗口已有清单时不再清空退回骨架。 */
  useEffect(() => {
    if (!interactionOpen) return;
    selectionEdited.current = false;
    initialConversationWorkspaceIdRef.current = props.currentConversationWorkspaceId;
    if (workspaceIndex === null) {
      setWorkspaceDetails({});
      setDetailStates({});
      setSelectedWorkspaceIds([]);
      setSelectedPathsByWorkspace({});
      setDiffScope('working');
      setSelectedFile('');
    }
  }, [interactionOpen]);

  useEffect(() => {
    if (!interactionOpen || !props.task || !props.client) return;
    const client = props.client;
    const taskId = props.task.id;
    let cancelled = false;
    /** 初次读取与保存后的刷新共用代次，旧详情不能覆盖新结果。 */
    const revision = ++reloadRevision.current;
    setBusyAction('loading');
    setError(null);
    setFeedback(null);
    setConflictWorkspaceOpen(false);
    conflictDraftsRef.current = {};
    appliedConversationWorkspaceIdRef.current = undefined;
    setMessage(
      buildTaskCommitMessageSuggestion({
        taskType: props.task.taskType,
        taskCode: props.task.taskCode ?? props.task.id,
        taskTitle: props.task.title,
      }),
    );
    void Promise.all([client.loadTaskGitWorkspaceIndex(taskId), client.loadTaskIntegrations(taskId)])
      .then(([workspaceSnapshot, integrationSnapshot]) => {
        if (cancelled || revision !== reloadRevision.current) return;
        setWorkspaceIndex(workspaceSnapshot);
        setWorkspaceDetails({});
        setDetailStates(Object.fromEntries(workspaceSnapshot.items.filter((workspace) => !workspace.unavailable).map((workspace) => [workspace.id, 'loading' as const])));
        setIntegrations(integrationSnapshot.items);
        /** 审阅焦点的回退仓库不代表会话范围发生了变化。 */
        const conversationWorkspaceId = initialConversationWorkspaceIdRef.current;
        const preferredWorkspace = workspaceSnapshot.items.find((workspace) => workspace.id === conversationWorkspaceId && workspace.state !== 'discarded');
        const visible = deliveryWorkspacesForConversationBranch(workspaceSnapshot.items, conversationWorkspaceId);
        const firstWorkspace = (preferredWorkspace?.unavailable ? undefined : preferredWorkspace) ?? visible.find((workspace) => !workspace.unavailable && workspace.state !== 'discarded') ?? visible[0];
        initialConversationWorkspaceIdRef.current ||= firstWorkspace?.id;
        const recoverable = findRecoverableIntegration(integrationSnapshot.items, firstWorkspace?.id);
        setWorkspaceId(firstWorkspace?.id ?? '');
        setIntegration(recoverable ?? null);
        setMode(recoverable?.mode ?? defaultGitDeliveryMergeMode);
        setConflictPath('');
        setSnapshotRevision((current) => current + 1);
        setBusyAction(null);
        /** 详情按仓库发布，首个文件不必等待最慢仓库完成。 */
        appliedConversationWorkspaceIdRef.current = conversationWorkspaceId;
        void loadWorkspaceDetailCollection(client, taskId, workspaceSnapshot.items, (id, detail) => {
          if (cancelled || revision !== reloadRevision.current) return;
          if (detail) {
            setWorkspaceDetails((current) => ({ ...current, [id]: detail }));
            /** 文件首次显示时同步默认勾选。用户开始手动选择后，提交范围以其选择为准。 */
            if (!selectionEdited.current && isDeliverableWorkspace(detail) && deliveryWorkspacesForConversationBranch(workspaceSnapshot.items, initialConversationWorkspaceIdRef.current).some((workspace) => workspace.id === id)) {
              /** 默认勾选覆盖该仓库的暂存、未暂存和未跟踪文件。 */
              const paths = collectWorkingFiles(detail).map((file) => file.path);
              setSelectedWorkspaceIds((current) => (current.includes(id) ? current : [...current, id]));
              setSelectedPathsByWorkspace((current) => ({ ...current, [id]: paths }));
            }
          }
          setDetailStates((current) => {
            const next = { ...current };
            if (detail) delete next[id];
            else next[id] = 'error';
            return next;
          });
        }).then(({ details, states }) => {
          if (cancelled || revision !== reloadRevision.current) return;
          setWorkspaceDetails(details);
          setDetailStates(states);
          /** 用户已开始勾选时保留其范围，迟到仓库不重新全选。 */
          reconcileDeliverySelection(details, workspaceSnapshot.items, initialConversationWorkspaceIdRef.current, selectionEdited.current, setSelectedWorkspaceIds, setSelectedPathsByWorkspace);
        });
      })
      .catch((reason: unknown) => {
        if (cancelled || revision !== reloadRevision.current) return;
        setBusyAction(null);
        setError(reason);
      });
    return () => {
      cancelled = true;
      reloadRevision.current += 1;
    };
  }, [interactionOpen, props.task?.id, props.client, zh, loadRevision]);

  /** 独立交付窗口复用后跟随新的当前会话，重新限定分支并选择首个修改文件。 */
  useEffect(() => {
    if (!interactionOpen || !workspaceIndex || Object.keys(workspaceDetails).length === 0 || appliedConversationWorkspaceIdRef.current === props.currentConversationWorkspaceId) return;
    /** 同一组仓库内切换会话时，继续保留该范围内的手动勾选。 */
    const previous = deliveryWorkspacesForConversationBranch(workspaceIndex.items, appliedConversationWorkspaceIdRef.current || workspaceId);
    const scopeId = props.currentConversationWorkspaceId || workspaceId;
    appliedConversationWorkspaceIdRef.current = props.currentConversationWorkspaceId;
    initialConversationWorkspaceIdRef.current = scopeId;
    const visible = deliveryWorkspacesForConversationBranch(workspaceIndex.items, scopeId);
    if (previous.length !== visible.length || previous.some((workspace, index) => workspace.id !== visible[index]?.id)) selectionEdited.current = false;
    reconcileDeliverySelection(workspaceDetails, workspaceIndex.items, scopeId, selectionEdited.current, setSelectedWorkspaceIds, setSelectedPathsByWorkspace);
    setDiffScope('working');
    setWorkspaceId(initialDeliveryReviewWorkspaceId(workspaceDetails, workspaceIndex.items, scopeId, scopeId));
  }, [interactionOpen, props.currentConversationWorkspaceId, workspaceIndex, workspaceDetails, workspaceId]);

  useEffect(() => {
    const nextFiles = diffScope === 'committed' ? committedFiles : workingFiles.map(toWorkingDeliveryFile);
    setSelectedFile((current) => (nextFiles.some((file) => file.path === current) ? current : (nextFiles[0]?.path ?? '')));
  }, [workspaceId, diffScope, committedFiles, workingFiles]);

  useEffect(() => {
    if (!interactionOpen || !props.task || !props.client || !activeConflict || !conflictPath) {
      setConflict(null);
      setConflictDocument(null);
      return;
    }
    let cancelled = false;
    setBusyAction('conflict');
    void props.client
      .loadTaskIntegrationConflict(props.task.id, activeConflict.id, conflictPath)
      .then((next) => {
        if (cancelled) return;
        setConflict(next);
        const savedDraft = conflictDraftsRef.current[next.path];
        if (savedDraft?.fingerprint === next.fingerprint) {
          setConflictDocument(savedDraft.document);
          setFeedback({
            tone: 'warning',
            text: zh ? '目标分支更新后已按最新提交重建；相同冲突的草稿已回填，请重新确认并保存。' : 'The target advanced and the candidate was rebuilt. A matching draft was restored; review and save it again.',
          });
        } else {
          setConflictDocument(createConflictDocument(next));
          if (savedDraft) {
            setFeedback({
              tone: 'warning',
              text: zh ? '目标分支更新后冲突内容已经变化，旧草稿未自动套用，请重新处理。' : 'The conflict changed after rebuilding from the target branch, so the previous draft was not applied.',
            });
          }
        }
        setBusyAction(null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setBusyAction(null);
        setError(reason);
      });
    return () => {
      cancelled = true;
    };
  }, [interactionOpen, props.task?.id, props.client, activeConflict?.id, conflictPath, zh]);

  /** 后台刷新保留当前差异页签和焦点，显式操作仍切回本机改动。 */
  async function reload(preferredWorkspaceId = workspaceId, background = false): Promise<void> {
    if (!props.task || !props.client) return;
    /** 仅最新读取能发布文件列表，防止保存前的结果让文件重新出现。 */
    const revision = ++reloadRevision.current;
    if (!background) setDiffScope('working');
    const [workspaceSnapshot, integrationSnapshot] = await Promise.all([props.client.loadTaskGitWorkspaceIndex(props.task.id), props.client.loadTaskIntegrations(props.task.id)]);
    const { details, states } = await loadWorkspaceDetailCollection(props.client, props.task.id, workspaceSnapshot.items);
    if (revision !== reloadRevision.current) return;
    /** 同分支内刷新保留用户审阅焦点，失效时才选择首个修改仓库。 */
    const visibleWorkspaces = deliveryWorkspacesForConversationBranch(workspaceSnapshot.items, initialConversationWorkspaceIdRef.current);
    /** 新发现的仓库加入文件树时保留用户眼前的提交范围。 */
    if (background && visibleWorkspaces.some((workspace) => !visibleWorkspaceItems.some((previous) => previous.id === workspace.id))) selectionEdited.current = true;
    setWorkspaceIndex(workspaceSnapshot);
    setWorkspaceDetails(details);
    setDetailStates(states);
    setIntegrations(integrationSnapshot.items);
    reconcileDeliverySelection(details, workspaceSnapshot.items, initialConversationWorkspaceIdRef.current, selectionEdited.current, setSelectedWorkspaceIds, setSelectedPathsByWorkspace);
    const recoverable = integrationSnapshot.items.find((candidate) => candidate.workspaceId === preferredWorkspaceId && (candidate.state === 'conflicted' || candidate.state === 'pending_local_sync'));
    setIntegration(recoverable ?? null);
    setSnapshotRevision((current) => current + 1);
    setWorkspaceId((current) => {
      /** 等待读取时用户可能已选择另一个仓库，后台结果不抢回焦点。 */
      const preferred = background ? current : preferredWorkspaceId;
      return visibleWorkspaces.find((workspace) => workspace.id === preferred && !workspace.unavailable)?.id ?? initialDeliveryReviewWorkspaceId(details, workspaceSnapshot.items, initialConversationWorkspaceIdRef.current, preferred);
    });
  }

  /** 预热窗转正式显示或停泊窗再次唤回时，保留已渲染文件树并在后台静默校准最新改动。 */
  const lastRevealSequence = useRef(props.revealSequence ?? 0);
  useEffect(() => {
    const sequence = props.revealSequence ?? 0;
    if (sequence === lastRevealSequence.current) return;
    lastRevealSequence.current = sequence;
    if (interactionOpen && workspaceIndex !== null && !busy && !conflictWorkspaceOpen) {
      void reload(workspaceId, true).catch((reason: unknown) => setError(reason));
    }
  }, [props.revealSequence, interactionOpen, workspaceIndex !== null, busy, conflictWorkspaceOpen]);

  /** 全仓已回收且无工作树时停止目录监听，避免后台空转。 */
  const hasLiveWorktree = Boolean(workspaceIndex?.items.some((workspace) => Boolean(workspace.worktreePath) || !['merged', 'reclaimed', 'discarded'].includes(workspace.state)));
  useGitDeliveryRefresh({
    client: props.client,
    open: live && hasLiveWorktree,
    blocked: busy || conflictWorkspaceOpen || Object.values(detailStates).includes('loading'),
    projectId: props.task.projectId,
    scope: { taskId: props.task.id, workspaceId: props.currentConversationWorkspaceId || workspaceId || undefined },
    refresh: () => reload(workspaceId, true),
    onError: setError,
  });

  useEffect(() => {
    if (!props.refreshRevision || !props.task || !props.client) return;
    void reload(workspaceId).catch((reason: unknown) => setError(reason));
  }, [props.refreshRevision]);

  /** 复用提交模型偏好与生成服务，结果确认成功后才替换原提交说明。 */
  async function generateCommitMessage(): Promise<void> {
    if (!interactionOpen || !props.client || busy || !commitGenerationSelection.length || commitGenerationController.current) return;
    /** 每次生成拥有独立取消身份，不能让旧请求覆盖新的编辑。 */
    const controller = new AbortController();
    commitGenerationController.current = controller;
    setBusyAction('commit-message');
    setGeneratedMessage(null);
    setCommitGenerationFeedback(zh ? '正在生成…' : 'Generating…');
    setError(null);
    try {
      /** 与其他提交入口共用已保存的模型、推理和速率设置。 */
      const models = await loadGitCommitModelOptions(props.client, props.task.projectId, controller.signal);
      controller.signal.throwIfAborted();
      if (!models.modelRef) throw new Error(models.warning || (zh ? '暂无可用模型，请在设置中配置模型连接后重试。' : 'No models available. Configure a model connection in Settings, then retry.'));
      /** 请求包含明确任务身份；服务端根据记录定位每个 Worktree。 */
      const result = await props.client.generateGitCommitMessage(
        props.task.projectId,
        { repositoryId: commitGenerationSelection[0]!.repositoryId, taskId: props.task.id, selection: commitGenerationSelection, language: zh ? 'zh-CN' : 'en', ...models.settings },
        (text) => {
          if (!controller.signal.aborted) setGeneratedMessage(text);
        },
        controller.signal,
      );
      controller.signal.throwIfAborted();
      setMessage(result.message);
      setCommitGenerationFeedback(result.truncated ? (zh ? '已生成；部分改动省略，请核对。' : 'Generated; some changes omitted. Please review.') : zh ? '已生成，请检查。' : 'Generated. Please review.');
    } catch (reason) {
      setCommitGenerationFeedback(controller.signal.aborted ? (zh ? '已停止生成' : 'Generation stopped') : errorMessage(reason, zh));
    } finally {
      if (commitGenerationController.current === controller) {
        commitGenerationController.current = null;
        setBusyAction((current) => (current === 'commit-message' ? null : current));
        setGeneratedMessage(null);
      }
    }
  }

  /** 将当前任务目录中全部游离 HEAD 工作树切到任务分支并刷新纳管。 */
  async function checkoutDetachedWorktrees(): Promise<void> {
    if (!interactionOpen || !props.task || !props.client || !detachedEnvironmentIds.length || busy) return;
    setBusyAction('checkout-detached');
    setDetachedCheckoutError(null);
    try {
      for (const environmentId of detachedEnvironmentIds) {
        await props.client.checkoutTaskDetachedWorktrees(props.task.id, { environmentId });
      }
      await reload(workspaceId);
      await props.onChanged?.();
    } catch (reason) {
      setDetachedCheckoutError(reason);
      await reload(workspaceId, true).catch(() => undefined);
    } finally {
      setBusyAction(null);
    }
  }

  /** 仅提交各仓库勾选文件，先呈现结果再刷新审查数据。 */
  async function commitSelected(): Promise<void> {
    if (!interactionOpen || !props.task || !props.client || selectedCommitFileCount === 0) return;
    const client = props.client;
    const taskId = props.task.id;
    setBusyAction('commit');
    setError(null);
    setFeedback(null);
    try {
      const targets = selectedWorkspaceIds
        .map((selectedId) => ({ workspace: workspaceDetails[selectedId], selectedPaths: selectedPathsByWorkspace[selectedId] ?? [] }))
        .filter((target): target is { workspace: TaskWorkspaceSnapshot; selectedPaths: string[] } => Boolean(target.workspace && target.selectedPaths.length > 0));
      const results = await Promise.all(
        targets.map(async ({ workspace, selectedPaths }): Promise<BatchDeliveryResult> => {
          if (workspace.review?.conflictFiles.length) {
            return {
              workspaceId: workspace.id,
              repositoryName: repositoryLabel(workspace, zh),
              status: 'attention',
              message: zh ? '仍有冲突，已跳过提交；请先继续处理。' : 'Conflicts remain. Commit skipped; continue resolving them first.',
            };
          }
          try {
            const response = await client.commitTaskWorkspace(taskId, workspace.id, { message, selectedPaths });
            const formattedCount = response.result.formattedPaths.length;
            return {
              workspaceId: workspace.id,
              repositoryName: repositoryLabel(workspace, zh),
              status: 'succeeded',
              message: zh
                ? `已提交 ${selectedPaths.length} 个文件 · ${shortSha(response.result.headSha)}${formattedCount > 0 ? ` · 格式化 ${formattedCount} 个` : ''}`
                : `Committed ${selectedPaths.length} file(s) · ${shortSha(response.result.headSha)}`,
            };
          } catch (reason) {
            return {
              workspaceId: workspace.id,
              repositoryName: repositoryLabel(workspace, zh),
              status: reason instanceof ZeusApiError && (reason.recoveryRequired || reason.error === 'ZEUS_TASK_WORKSPACE_CONFLICTED') ? 'attention' : 'failed',
              message: errorMessage(reason, zh),
              error: reason,
            };
          }
        }),
      );
      setFeedback(batchDeliveryFeedback('commit', results, zh));
      await reload(workspaceId);
      await props.onChanged?.();
    } catch (reason) {
      setError(reason);
    } finally {
      setBusyAction(null);
    }
  }

  /** 只读准备共享推送弹窗；此处不执行任何推送命令。 */
  async function openPush(): Promise<void> {
    if (!interactionOpen || !props.client || busyAction) return;
    setBusyAction('loading');
    setError(null);
    try {
      const snapshot = await props.client.loadProjectGitWorkbench(props.task.projectId, false);
      const targets: NonNullable<typeof pushScope>['targets'] = [];
      for (const selectedId of selectedWorkspaceIds) {
        const workspace = workspaceDetails[selectedId];
        const delivered = findDeliveredIntegration(workspace, integrations, targetBranchesByWorkspace[selectedId]);
        if (!workspace?.remoteName || !delivered) continue;
        const repository = snapshot.repositories.find((item) => item.relativePath.replace(/\\/gu, '/').replace(/^\.\/?$/u, '') === workspace.repositoryRelativePath.replace(/\\/gu, '/').replace(/^\.\/?$/u, ''));
        if (!repository) throw new Error(zh ? `找不到交付仓库：${workspace.repositoryName}` : `Delivery repository not found: ${workspace.repositoryName}`);
        targets.push({
          workspaceId: selectedId,
          integrationId: delivered.id,
          selection: { repositoryId: repository.id, remote: workspace.remoteName, sourceBranch: delivered.targetBranch, targetBranch: delivered.targetBranch, setUpstream: false },
        });
      }
      if (!targets.length) throw new Error(zh ? '请先完成本地合入。' : 'Complete the local merge first.');
      setPushResults([]);
      setPushScope({ repositories: snapshot.repositories.filter((repository) => targets.some((target) => target.selection.repositoryId === repository.id)), targets, revision: snapshot.refreshedAt });
    } catch (reason) {
      setError(reason);
    } finally {
      setBusyAction(null);
    }
  }

  /** 共享弹窗确认后仍走任务合入推送接口，保留服务端状态校验和交付记录。 */
  async function pushSelected(selections: PushSelection[], forceWithLease: boolean, pushTags: boolean): Promise<void> {
    if (!interactionOpen || !props.client || !pushScope || busyAction) return;
    if (forceWithLease || pushTags) throw new Error(zh ? '任务交付只推送已合入分支。' : 'Task delivery only pushes merged branches.');
    const client = props.client;
    const taskId = props.task.id;
    const results: typeof pushResults = [];
    setBusyAction('push');
    try {
      for (const selection of selections) {
        const target = pushScope.targets.find(
          (item) => item.selection.repositoryId === selection.repositoryId && item.selection.sourceBranch === selection.sourceBranch && item.selection.remote === selection.remote && item.selection.targetBranch === selection.targetBranch,
        );
        if (!target) throw new Error(zh ? '推送目标已超出所选任务成果。' : 'The push target is outside the selected task results.');
        const workspace = workspaceDetails[target.workspaceId];
        try {
          if (findDeliveredIntegration(workspace, integrations, selection.sourceBranch)?.id !== target.integrationId) throw new Error(zh ? '合入成果已变化，请重新打开推送。' : 'The merged result changed. Reopen the push dialog.');
          const response = await client.pushTaskIntegration(taskId, target.integrationId);
          results.push({
            repositoryId: selection.repositoryId,
            repositoryName: repositoryLabel(workspace, zh),
            tone: 'success',
            message: `${zh ? '已推送到' : 'Pushed to'} ${response.result.remoteName}/${response.result.remoteBranch} · ${shortSha(response.result.remoteHeadSha)}`,
          });
        } catch (reason) {
          results.push({ repositoryId: selection.repositoryId, repositoryName: repositoryLabel(workspace, zh), tone: 'error', message: errorMessage(reason, zh) });
        }
      }
      setPushResults(results);
      await reload(workspaceId);
      await props.onChanged?.();
    } finally {
      setBusyAction(null);
    }
  }

  /** 合入使用同一持久交付执行器，逐仓处理冲突，关闭窗口不会中断其他仓库。 */
  async function mergeSelected(settings?: GitDeliverySettings, requiredWorkspaceId?: string): Promise<void> {
    if (!interactionOpen || !props.client) return;
    setBusyAction('merge');
    setError(null);
    try {
      /** 单独合入完成后应用当前收尾选择，不附带提交或推送。 */
      const input = selectedMergeInput(undefined, undefined, settings, requiredWorkspaceId);
      /** 相同输入的未知接纳结果不能产生第二次运行。 */
      const json = JSON.stringify(input);
      if (directoryRequest.current?.json !== json) directoryRequest.current = { json, key: crypto.randomUUID() };
      await props.client.startGitDeliveryRun(props.task.projectId, input, directoryRequest.current.key);
      directoryRequest.current = null;
      props.onClose();
    } catch (reason) {
      setError(reason);
    } finally {
      setBusyAction(null);
    }
  }

  /** 主合入与冲突接管均严格冻结左侧已勾选仓库；冲突页收尾时保底包含当前冲突仓。 */
  function selectedMergeInput(permissionMode?: TaskIntegrationConflictPermissionMode, skillId?: string, selectedSettings?: GitDeliverySettings, requiredWorkspaceId?: string): GitDeliveryInput {
    const workspaceIds = requiredWorkspaceId && !selectedDeliveryWorkspaceIds.includes(requiredWorkspaceId) ? [...selectedDeliveryWorkspaceIds, requiredWorkspaceId] : selectedDeliveryWorkspaceIds;
    if (!workspaceIds.length) throw new Error(zh ? '请先在左侧勾选要合入的仓库。' : 'Select at least one repository to merge.');
    if (workspaceIds.some((id) => !workspaceDetails[id] || workspaceDetails[id].reviewError || workspaceDetails[id].comparisonError))
      throw new Error(zh ? '所选仓库详情尚未读取完整，请刷新后再试。' : 'Selected repository details are incomplete. Refresh and try again.');
    if (permissionMode && permissionMode !== 'auto' && permissionMode !== 'full-access') throw new Error(zh ? '冲突处理需要选择自动或完全访问权限。' : 'Choose Auto or Full access to resolve conflicts.');
    /** 冲突接管只复用权限；直接合入使用用户当前明确选择的收尾状态。 */
    const settings = selectedSettings ?? readGitDeliverySettings(props.task.projectId);
    return {
      ...buildDeliveryInput(workspaceIds),
      settings: {
        ...settings,
        commit: false,
        generateCommitMessage: false,
        merge: true,
        push: false,
        resolveConflicts: selectedSettings?.resolveConflicts ?? true,
        finalTaskStatus: selectedSettings?.finalTaskStatus ?? null,
        archiveConversation: false,
        ...(permissionMode ? { permissionMode, skillId: skillId ?? null } : {}),
      },
    };
  }

  /** 用户明确点击后在原会话继续；发送回执与导航分别确认，未知结果不重发。 */
  async function continueWorkspaceConflict(workspace: TaskWorkspaceSnapshot): Promise<void> {
    if (!interactionOpen || !props.client || continuingConflictRef.current) return;
    continuingConflictRef.current = true;
    setBusyAction('ai');
    setError(null);
    try {
      /** 点击时重新读取，不能对已解决或已换代的页面快照继续派发。 */
      const latest = (await props.client.loadTaskGitWorkspaceSnapshot(props.task.id, workspace.id)).workspace;
      setWorkspaceDetails((current) => ({ ...current, [workspace.id]: latest }));
      /** 使用服务端核对过归属与可用性的原会话信息。 */
      const recovery = latest.conflictRecovery;
      if (!recovery) {
        setFeedback({ tone: 'info', text: zh ? '冲突状态已变化，已刷新当前仓库。' : 'The conflict state changed. The repository has been refreshed.' });
        return;
      }
      if (recovery.unavailableReason || !recovery.conversationId) throw new Error(recovery.unavailableReason ?? (zh ? '原冲突处理会话不可用。' : 'The original conflict conversation is unavailable.'));
      /** 跨窗口和重开仍识别已发送或结果待核对的同一次处理指令。 */
      const key = `zeus.conflict-ai-continue:${recovery.recoveryKey}`;
      /** 已发送和待核对状态都只允许导航，不再次写入消息。 */
      const previous = window.localStorage.getItem(key);
      if (!previous) {
        /** 写入前先留下待核对标记，断线或关窗不能导致盲目重发。 */
        window.localStorage.setItem(key, 'sending');
        try {
          await props.client.sendNativeMessage(props.task.projectId, recovery.conversationId, {
            content: [
              '代码交付同步最新分支后产生了新的冲突。请在本会话当前命名分支和原工作目录中，读取真实 Git 状态，处理当前仓库全部冲突并用 git add 暂存所有已解决文件。结束前确认 git diff --name-only --diff-filter=U 和 git ls-files -u 均无输出。保留当前合并现场（若存在 MERGE_HEAD 则保留；若为 squash 合并则不存在 MERGE_HEAD，保留已暂存结果与 SQUASH_MSG 并按实际分支引用或提交 SHA 核对双方历史），不要自行提交、切换分支、reset、rebase、更新目标分支或推送。处理完成后仍由用户通过代码交付提交并合入。',
              gitConflictPreservationInstructions,
            ].join('\n\n'),
            attachments: [],
            delivery: 'queue',
            collaborationMode: recovery.collaborationMode,
            idempotencyKey: `conflict-continue-${recovery.recoveryKey}`,
            clientUserMessageId: `conflict_continue_${recovery.recoveryKey}`,
          });
          window.localStorage.setItem(key, 'accepted');
        } catch (reason) {
          setFeedback({
            tone: 'warning',
            text: zh ? '继续处理指令的结果尚未确认，请进入原会话核对；再次点击只打开会话，不重复发送。' : 'The continuation is unconfirmed. Open the original conversation to check; another click only opens it without resending.',
            actionLabel: zh ? '打开原会话核对' : 'Open conversation to check',
            onAction: () => void openOriginalConflictConversation(recovery.conversationId!),
          });
          throw reason;
        }
      }
      /** 原会话继续后恢复其整批交付，保留其他仓库的成功回执与剩余步骤。 */
      const deliveries = (await props.client.loadGitDeliveryRuns(props.task.projectId, props.task.id)).items.filter((run) => run.state !== 'succeeded' && run.steps.some((step) => step.conversationId === recovery.conversationId));
      if (deliveries.length === 1) await props.client.resumeGitDeliveryRun(props.task.projectId, deliveries[0]!.id);
      await openOriginalConflictConversation(recovery.conversationId);
    } catch (reason) {
      setError(reason);
    } finally {
      continuingConflictRef.current = false;
      setBusyAction(null);
    }
  }

  /** 导航单独续办，即使 AI 已解决冲突也不需要重新发送处理指令。 */
  async function openOriginalConflictConversation(conversationId: string): Promise<void> {
    try {
      await props.onOpenConversation(props.task.id, conversationId);
      props.onClose();
    } catch (reason) {
      setFeedback({
        tone: 'warning',
        text: zh ? '未能打开原会话。再次点击只重试打开，不重复发送处理指令。' : 'The original conversation could not be opened. Another click retries navigation without resending.',
        actionLabel: zh ? '重新打开原会话' : 'Retry opening conversation',
        onAction: () => void openOriginalConflictConversation(conversationId),
      });
      setError(reason);
    }
  }

  async function saveResolution(): Promise<void> {
    if (!interactionOpen || !props.task || !props.client || !activeConflict || !conflictPath) return;
    setBusyAction('conflict');
    setError(null);
    const nextDrafts =
      conflict && conflictDocument
        ? {
            ...conflictDraftsRef.current,
            [conflictPath]: { fingerprint: conflict.fingerprint, document: conflictDocument },
          }
        : conflictDraftsRef.current;
    conflictDraftsRef.current = nextDrafts;
    try {
      if (!conflictDocument) return;
      const response = await props.client.resolveTaskIntegrationConflict(props.task.id, activeConflict.id, conflictPath, serializeConflictForGit(conflictDocument));
      setIntegration(response.integration);
      const nextPath = response.result.remainingConflictFiles[0] ?? '';
      setConflictPath(nextPath);
      if (!nextPath) setConflict(null);
      await reload(activeConflict.workspaceId);
      await props.onChanged?.();
    } catch (reason) {
      if (isTargetHeadChanged(reason) && selectedWorkspace) {
        try {
          await rebuildStaleIntegration(selectedWorkspace, nextDrafts);
        } catch (rebuildReason) {
          setError(rebuildReason);
        }
      } else {
        setError(reason);
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function startAiConflictSession(content: string, fingerprint: string, permissionMode: TaskIntegrationConflictPermissionMode, skillId?: string): Promise<void> {
    if (!interactionOpen || !props.task || !props.client || !activeConflict || !conflictPath) throw new Error(zh ? '当前没有可处理的冲突。' : 'No conflict is available.');
    setBusyAction('ai');
    setError(null);
    try {
      const idempotencyKey = crypto.randomUUID();
      /** 冲突页确认一次权限后，其余已选仓库使用同一交付快照继续处理。 */
      const deliveryInput = selectedMergeInput(permissionMode, skillId, undefined, activeConflict.workspaceId);
      if (props.executionReady === false) {
        if (!props.onQueueConflictAiStart) throw new Error(zh ? '当前操作暂时无法进入准备队列。' : 'This operation cannot be queued yet.');
        const cancel = props.onQueueConflictAiStart({
          idempotencyKey,
          taskId: props.task.id,
          projectId: props.task.projectId,
          integrationId: activeConflict.id,
          path: conflictPath,
          content,
          fingerprint,
          permissionMode,
          deliveryInput,
          ...(skillId ? { skillId } : {}),
        });
        setFeedback({
          tone: 'info',
          text: zh ? '正在准备，完成后自动开始。' : 'Preparing. This will start automatically when ready.',
          actionLabel: zh ? '取消' : 'Cancel',
          onAction: () => {
            cancel();
            setFeedback(null);
          },
        });
        return;
      }
      /** 首仓接纳成功但整批接纳未知时，准备队列仍可按两个固定身份核对结果。 */
      persistPendingConflictAiStart({ idempotencyKey, taskId: props.task.id, projectId: props.task.projectId, integrationId: activeConflict.id, path: conflictPath, content, fingerprint, permissionMode, skillId, deliveryInput });
      const operation = await props.client.startTaskIntegrationConflictAi(props.task.id, activeConflict.id, conflictPath, content, fingerprint, permissionMode, idempotencyKey, skillId);
      await props.client.startGitDeliveryRun(props.task.projectId, deliveryInput, `${idempotencyKey}:delivery`);
      clearPendingConflictAiStart(idempotencyKey);
      await props.onOpenConversation(props.task.id, operation.conversationId);
      props.onClose();
    } catch (reason) {
      setError(reason);
      throw reason;
    } finally {
      setBusyAction(null);
    }
  }

  /** 手工解决当前冲突后继续完成已选仓库的合入。 */
  async function finalize(): Promise<void> {
    await mergeSelected(undefined, activeConflict?.workspaceId);
  }

  /** 并发更新后按原合入目标与方式重建，不改回检出来源。 */
  async function rebuildStaleIntegration(workspace: TaskWorkspaceSnapshot, drafts: Record<string, ConflictDraft>): Promise<void> {
    if (!props.task || !props.client) return;
    conflictDraftsRef.current = drafts;
    const response = await props.client.startTaskIntegration(props.task.id, workspace.id, {
      targetBranch: integration?.targetBranch ?? targetBranchesByWorkspace[workspace.id],
      mode: integration?.mode ?? mode,
      prepareOnly: Object.keys(drafts).length > 0,
    });
    if ('conflictRecovery' in response) {
      setConflictWorkspaceOpen(false);
      await reload(workspace.id);
      setFeedback({ tone: 'warning', text: workspaceConflictMessage(response.conflictRecovery, zh) });
      await props.onChanged?.();
      return;
    }
    setIntegration(response.integration);
    setConflictPath(response.integration.conflictFiles[0] ?? '');
    setConflictWorkspaceOpen(response.integration.state === 'conflicted');
    await reload(workspace.id);
    await props.onChanged?.();
    setFeedback(
      response.result
        ? deliveryFeedback(response.result, zh)
        : {
            tone: 'warning',
            text:
              Object.keys(drafts).length > 0
                ? zh
                  ? '目标分支已更新，合入候选已从最新本地提交重建；已有草稿会按冲突指纹逐项核对。'
                  : 'The target advanced. The candidate was rebuilt from the latest local commit, and saved drafts will be checked by conflict fingerprint.'
                : zh
                  ? '目标分支已更新，合入候选已自动从最新本地提交重建。'
                  : 'The target advanced. The candidate was automatically rebuilt from the latest local commit.',
          },
    );
  }

  function rememberConflictDraft(): void {
    if (!conflict || !conflictDocument || !conflictPath) return;
    conflictDraftsRef.current = {
      ...conflictDraftsRef.current,
      [conflictPath]: { fingerprint: conflict.fingerprint, document: conflictDocument },
    };
  }

  function selectConflictPath(nextPath: string): void {
    if (nextPath === conflictPath) return;
    rememberConflictDraft();
    setConflictPath(nextPath);
  }

  function selectWorkspace(nextId: string, nextScope: DiffScope = diffScope, nextFile?: string): void {
    rememberConflictDraft();
    setWorkspaceId(nextId);
    setDiffScope(nextScope);
    if (nextFile) setSelectedFile(nextFile);
    const recoverable = findRecoverableIntegration(integrations, nextId);
    setIntegration(recoverable ?? null);
    /** 合入方式覆盖整个目录。切换到有恢复记录的仓库时沿用记录值。 */
    if (nextId !== workspaceId && recoverable) setMode(recoverable.mode);
    setConflictWorkspaceOpen(false);
    setConflictPath('');
    setError(null);
  }

  /** 单仓与分支批量勾选共用子文件级联逻辑。 */
  function toggleWorkspaceSelection(nextId: string, selected: boolean): void {
    toggleBranchSelection([nextId], selected);
  }

  /** 当前分支内的仓库与子文件在勾选、取消时一并更新。 */
  function toggleBranchSelection(workspaceIds: string[], selected: boolean): void {
    // 已发生手动选择，后续详情读取只能保留该选择。
    selectionEdited.current = true;
    /** 批量更新只影响当前分支包含的仓库。 */
    const workspaceIdSet = new Set(workspaceIds);
    setSelectedWorkspaceIds((current) => (selected ? Array.from(new Set([...current, ...workspaceIds])) : current.filter((candidate) => !workspaceIdSet.has(candidate))));
    if (diffScope === 'working') {
      setSelectedPathsByWorkspace((current) => {
        /** 保留其他分支和仓库的文件选择。 */
        const next = { ...current };
        for (const selectedId of workspaceIds) next[selectedId] = selected ? collectWorkingFiles(workspaceDetails[selectedId]).map((file) => file.path) : [];
        return next;
      });
    }
  }

  /** 文件与目录共用一次选择更新；勾选文件同步启用所属仓库，取消到无文件时同步取消所属仓库。 */
  function toggleFileSelection(nextId: string, paths: string[], selected: boolean): void {
    // 文件勾选优先于尚未完成的默认选择初始化。
    selectionEdited.current = true;
    // 仓库未勾选时旧选择不参与提交，重新勾选目录只纳入该目录。
    const currentPaths = selectedWorkspaceIdSet.has(nextId) ? (selectedPathsByWorkspace[nextId] ?? []) : [];
    const nextPaths = selected ? Array.from(new Set([...currentPaths, ...paths])) : currentPaths.filter((candidate) => !paths.includes(candidate));
    setSelectedPathsByWorkspace((current) => ({ ...current, [nextId]: nextPaths }));
    setSelectedWorkspaceIds((current) => (nextPaths.length > 0 ? Array.from(new Set([...current, nextId])) : current.filter((candidate) => candidate !== nextId)));
  }

  /** 独立窗口直接携带任务工作区身份，不能用项目默认仓库代替任务分支。 */
  async function openFileDiff(nextWorkspaceId: string, path: string): Promise<void> {
    try {
      if (!window.zeus?.openTaskGitDiffWindow) throw new Error(zh ? '独立差异窗口需要桌面应用。' : 'A separate diff window requires the desktop app.');
      await window.zeus.openTaskGitDiffWindow({ kind: 'task-git', taskId: props.task.id, workspaceId: nextWorkspaceId, path, scope: diffScope });
    } catch (reason) {
      setError(reason);
    }
  }

  function openConflictWorkspace(): void {
    if (!activeConflict) return;
    setConflictPath((current) => current || activeConflict.conflictFiles[0] || '');
    setConflictWorkspaceOpen(true);
    setError(null);
    setFeedback(null);
  }

  function returnToDelivery(): void {
    rememberConflictDraft();
    setConflictWorkspaceOpen(false);
    setError(null);
    setFeedback({
      tone: 'info',
      text: zh ? '合入候选仍保留，可继续查看其他任务分支；未保存草稿仅在本次窗口内保留。' : 'The integration candidate is preserved. You can review other task branches; unsaved drafts remain available only in this window.',
    });
  }

  /** 返回实际复制结果，供分支图标显示短暂确认。 */
  async function copyBranchName(branchName: string): Promise<boolean> {
    try {
      if (window.zeus?.writeClipboardText) await window.zeus.writeClipboardText(branchName);
      else await navigator.clipboard.writeText(branchName);
      setFeedback({ tone: 'info', text: zh ? `已复制分支名：${branchName}` : `Copied branch name: ${branchName}` });
      return true;
    } catch {
      setError(zh ? '复制分支名失败，请稍后重试。' : 'The branch name could not be copied. Try again.');
      return false;
    }
  }

  return (
    <ModalPortal rootClassName="task-git-merge-portal-root" backdropClassName="task-git-merge-backdrop" dismissDisabled={dismissDisabled} onDismiss={props.onClose} role="dialog" aria-labelledby="task-git-merge-title">
      <section className={`task-git-merge-modal task-git-delivery-modal${conflictWorkspaceOpen && activeConflict ? ' is-conflicted' : ''}`} data-modal-surface="dialog">
        <header className={`task-git-merge-header${headerFeedback ? ' has-results' : ''}`}>
          <span>
            <strong id="task-git-merge-title">
              {unresolvedConflict ? (zh ? '解决合入冲突' : 'Resolve Merge Conflicts') : conflictReadyToFinalize ? (zh ? '确认完成合入' : 'Confirm Merge Completion') : zh ? '代码交付' : 'Code Delivery'}
            </strong>
            <small>
              {unresolvedConflict
                ? `${selectedWorkspace?.branchName ?? props.task.taskCode ?? props.task.id} → ${unresolvedConflict.targetBranch} · ${zh ? '本地合入' : 'local merge'}`
                : `${props.projectName ? `${props.projectName} · ` : ''}${props.task.taskCode ?? props.task.id} · ${props.task.title}`}
            </small>
          </span>
          {headerFeedback && feedback ? <DeliveryFeedbackNotice feedback={feedback} zh={zh} compactResults /> : null}
          <div className="git-delivery-settings-host" ref={setDeliverySettingsHost} />
          {!standaloneWindow ? (
            <Button unstyled type="button" aria-label={zh ? '关闭' : 'Close'} onClick={props.onClose} disabled={dismissDisabled}>
              ×
            </Button>
          ) : null}
        </header>

        <div className={`task-git-merge-status${feedback ? ` is-${feedback.tone}` : ''}`}>{!headerFeedback && feedback && (!feedback.action || conflictWorkspaceOpen) ? <DeliveryFeedbackNotice feedback={feedback} zh={zh} /> : null}</div>

        {workspaceIndex && (error || workspaceError) ? (
          <div className="task-git-merge-status is-error" role="alert">
            <VisibleApplicationError error={error ?? workspaceError} language={zh ? 'zh-CN' : 'en'} />
          </div>
        ) : null}

        <div className="task-git-merge-content">
          {loading ? (
            <InitialLoadState zh={zh} />
          ) : !workspaceIndex ? (
            <InitialLoadState zh={zh} error={error} onRetry={() => setLoadRevision((current) => current + 1)} />
          ) : unresolvedConflict ? (
            <TaskGitConflictWorkspace
              zh={zh}
              busy={busy}
              aiBusy={busyAction === 'ai'}
              allRepositories
              integration={unresolvedConflict}
              taskBranch={selectedWorkspace?.branchName ?? ''}
              conflictPath={conflictPath}
              onSelectPath={selectConflictPath}
              conflict={conflictDocument}
              onDocumentChange={setConflictDocument}
              onAskAi={startAiConflictSession}
              skillClient={props.client}
              projectId={props.task.projectId}
            />
          ) : conflictReadyToFinalize && activeConflict ? (
            <ConflictCompletion zh={zh} targetBranch={activeConflict.targetBranch} taskBranch={selectedWorkspace?.branchName ?? ''} />
          ) : (
            <GitDeliveryWorkspace
              contentReady={contentReady}
              zh={zh}
              fileBrowser={
                <DeliveryRepositoryFileTree
                  projectId={props.task.projectId}
                  fileRequest={(workspaceId, path) => ({ kind: 'task-git', taskId: props.task.id, workspaceId, path, scope: diffScope })}
                  onRefresh={() => reload(workspaceId, true)}
                  onBusyChange={(busy) => setBusyAction(busy ? 'files' : null)}
                  groups={repositoryGroups}
                  taskDirectory={{ unavailableRepositories }}
                  detailStates={detailStates}
                  diffScope={diffScope}
                  totalWorkingFiles={unavailableRepositories.length ? null : totalWorkingFiles}
                  totalCommittedFiles={
                    unavailableRepositories.length || visibleWorkspaceItems.some((workspace) => !workspaceDetails[workspace.id] || detailStates[workspace.id] || workspaceDetails[workspace.id]?.comparisonError) ? null : totalCommittedFiles
                  }
                  focusedWorkspaceId={workspaceId}
                  selectedFile={selectedFile}
                  selectedWorkspaceIds={selectedWorkspaceIdSet}
                  selectedPathsByWorkspace={selectedPathsByWorkspace}
                  currentConversationWorkspaceId={props.currentConversationWorkspaceId}
                  zh={zh}
                  disabled={busy}
                  onScopeChange={setDiffScope}
                  onSelectFile={(id, path) => {
                    if (id !== workspaceId || path !== selectedFile) selectWorkspace(id, diffScope, path);
                  }}
                  onPrefetchFile={(id, path) => prefetchGitDiff(fileDiffReads, fileDiffTarget(id, path))}
                  onToggleWorkspace={toggleWorkspaceSelection}
                  onToggleBranch={toggleBranchSelection}
                  onToggleFiles={toggleFileSelection}
                  onOpenFile={(nextWorkspaceId, path) => openFileDiff(nextWorkspaceId, path)}
                  onCopyBranch={copyBranchName}
                />
              }
              actions={
                <GitDeliveryActions
                  zh={zh}
                  busyAction={busyAction}
                  generationClient={props.client}
                  projectId={props.task.projectId}
                  hasTask
                  settingsHost={deliverySettingsHost}
                  canGenerate={Boolean(commitGenerationSelection.length)}
                  onGenerate={() => {
                    if (busyAction === 'commit-message') commitGenerationController.current?.abort();
                    else return generateCommitMessage();
                  }}
                  message={generatedMessage ?? message}
                  onMessageChange={(value) => {
                    commitGenerationController.current?.abort();
                    setGeneratedMessage(null);
                    setMessage(value);
                    setCommitGenerationFeedback('');
                  }}
                  generationFeedback={commitGenerationFeedback}
                  commitCount={committableFileCount}
                  onCommit={() => commitSelected()}
                  commitFeedback={feedback?.action === 'commit' ? <DeliveryFeedbackNotice feedback={feedback} zh={zh} /> : null}
                  beforeCommit={
                    <>
                      {selectedWorkspace && selectedWorkspace.activeConversationCount > 0 ? (
                        <small
                          className="task-git-review-active-sessions"
                          data-icon-tooltip={zh ? '合入只包含已提交内容；关联会话未归档时保留工作目录。' : 'Only committed changes are merged. The working folder is preserved while linked conversations remain unarchived.'}
                        >
                          {zh ? `${selectedWorkspace.activeConversationCount} 个会话运行中` : `${selectedWorkspace.activeConversationCount} active conversations`}
                        </small>
                      ) : null}
                      {conflictingWorkspaces.map((workspace) => (
                        <section key={workspace.id} className="task-git-delivery-target-issues" role="status" aria-label={zh ? `${repositoryLabel(workspace, zh)} 的冲突` : `Conflicts in ${repositoryLabel(workspace, zh)}`}>
                          <div>
                            <strong>
                              {repositoryLabel(workspace, zh)} · {zh ? `${workspace.review!.conflictFiles.length} 个冲突` : `${workspace.review!.conflictFiles.length} conflicts`}
                            </strong>
                            <small>{workspace.conflictRecovery ? workspaceConflictMessage(workspace.conflictRecovery, zh) : zh ? '请先解决冲突，再提交。' : 'Resolve conflicts before committing.'}</small>
                            <ul>
                              {workspace.review!.conflictFiles.map((path) => (
                                <li key={path}>
                                  <span>{path}</span>
                                </li>
                              ))}
                            </ul>
                            {workspace.conflictRecovery?.unavailableReason ? <small>{workspace.conflictRecovery.unavailableReason}</small> : null}
                          </div>
                          {workspace.conflictRecovery ? (
                            <>
                              <Button
                                variant="primary"
                                size="compact"
                                busy={busyAction === 'ai'}
                                onClick={() => continueWorkspaceConflict(workspace)}
                                disabled={busy || Boolean(workspace.conflictRecovery.unavailableReason) || !workspace.conflictRecovery.conversationId}
                                title={workspace.conflictRecovery.unavailableReason ?? undefined}
                              >
                                {zh ? '继续 AI 处理' : 'Continue with AI'}
                              </Button>
                            </>
                          ) : null}
                        </section>
                      ))}
                    </>
                  }
                  mergeTargets={mergeWorkspaceIds.map((id) => ({
                    repositoryId: id,
                    label: workspaceDetails[id]?.repositoryName || id,
                    value: targetBranchesByWorkspace[id] ?? '',
                    branches: (workspaceDetails[id]?.targetBranches ?? []).filter((branch) => branch !== workspaceDetails[id]?.branchName),
                  }))}
                  onMergeTargetChange={(id, branch) => setSelectedTargetBranches((current) => ({ ...current, [id]: branch }))}
                  onCopyBranch={copyBranchName}
                  mergeDisabled={selectionUnavailable}
                  mode={mode}
                  onModeChange={setMode}
                  mergeCount={selectionUnavailable ? 0 : mergeWorkspaceIds.length}
                  taskDelivery
                  onMerge={(settings) => mergeSelected(settings)}
                  mergeIssues={
                    <>
                      {unavailableRepositories.length > 0 ? (
                        <section className="task-git-delivery-target-issues" role="status">
                          <strong>
                            {detachedRepositories.length === unavailableRepositories.length
                              ? zh
                                ? `${detachedRepositories.length} 个仓库处于游离 HEAD，暂不可参与交付`
                                : detachedRepositories.length === 1
                                  ? '1 repository is in detached HEAD and unavailable for delivery'
                                  : `${detachedRepositories.length} repositories are in detached HEAD and unavailable for delivery`
                              : zh
                                ? `${unavailableRepositories.length} 个仓库不可用${detachedRepositories.length > 0 ? `（含 ${detachedRepositories.length} 个游离 HEAD）` : ''}，暂不可参与交付`
                                : unavailableRepositories.length === 1
                                  ? '1 repository is unavailable for delivery'
                                  : `${unavailableRepositories.length} repositories are unavailable for delivery${detachedRepositories.length > 0 ? ` (${detachedRepositories.length} detached HEAD)` : ''}`}
                          </strong>
                          {detachedRepositories.length > 0 && recoveryBranchName && props.client ? (
                            <div className="task-git-delivery-target-issue-actions">
                              <Button variant="secondary" size="compact" busy={busyAction === 'checkout-detached'} disabled={busy} onClick={() => checkoutDetachedWorktrees()}>
                                {zh ? '切到任务分支' : 'Switch to task branch'}
                              </Button>
                              <code className="task-git-delivery-recovery-branch">{recoveryBranchName}</code>
                            </div>
                          ) : null}
                          {detachedCheckoutError ? <VisibleApplicationError error={detachedCheckoutError} language={zh ? 'zh-CN' : 'en'} /> : null}
                        </section>
                      ) : null}
                      {targetIssues.length > 0 ? (
                        <section className="task-git-delivery-target-issues" role="status">
                          <strong>{zh ? `${targetIssues.length} 个仓库无法合入` : `${targetIssues.length} repositories cannot merge`}</strong>
                          <ul>
                            {targetIssues.map((issue) => (
                              <li key={issue.workspaceId}>
                                <b>{issue.repositoryName}</b>
                                <span>{issue.message}</span>
                              </li>
                            ))}
                          </ul>
                        </section>
                      ) : null}
                    </>
                  }
                  mergeFeedback={
                    <>
                      {feedback?.action === 'merge' ? <DeliveryFeedbackNotice feedback={feedback} zh={zh} /> : null}
                      {activeConflict ? (
                        <>
                          <small className="task-git-delivery-local-pending">
                            {activeConflict.conflictFiles.length > 0
                              ? zh
                                ? `上次合入 ${activeConflict.targetBranch} 保留了 ${activeConflict.conflictFiles.length} 个冲突文件。`
                                : `The previous merge into ${activeConflict.targetBranch} preserved ${activeConflict.conflictFiles.length} conflicted file(s).`
                              : zh
                                ? `上次合入 ${activeConflict.targetBranch} 的冲突已经处理完，等待确认完成。`
                                : `The previous merge into ${activeConflict.targetBranch} is resolved and waiting for final confirmation.`}
                          </small>
                          <Button variant="primary" size="compact" onClick={openConflictWorkspace} disabled={busy}>
                            {activeConflict.conflictFiles.length > 0 ? (zh ? '继续处理冲突' : 'Resume conflict resolution') : zh ? '确认完成合入' : 'Confirm merge completion'}
                          </Button>
                        </>
                      ) : null}
                      {pendingLocalSync ? (
                        <small className="task-git-delivery-local-pending">
                          {zh
                            ? `上次合入 ${pendingLocalSync.targetBranch} 尚未同步，处理目标目录中的阻碍后，选择该目标再继续合入。`
                            : `The previous merge into ${pendingLocalSync.targetBranch} has not synced. Resolve the blocker, then select that target to continue.`}
                        </small>
                      ) : null}
                    </>
                  }
                  combination={props.client ? <GitDeliveryRunControl client={props.client} projectId={props.task.projectId} zh={zh} disabled={busy || selectionUnavailable} input={deliveryInput} onAccepted={props.onClose} /> : null}
                  pushCount={selectedPushCandidateCount}
                  onPush={() => openPush()}
                />
              }
              selectedFile={selectedFile}
              fileStatus={diffScope === 'working' ? workingFiles.find((file) => file.path === selectedFile)?.category : committedFiles.find((file) => file.path === selectedFile)?.status}
              diffTitle={selectedDiffTitle}
              {...fileReview}
              revision={snapshotRevision}
              onFileSaved={() => reload(workspaceId)}
              previewRequest={selectedWorkspace ? { kind: 'task-git', taskId: props.task.id, workspaceId: selectedWorkspace.id, path: selectedFile, scope: diffScope } : undefined}
              onShowCommitted={diffScope === 'working' && totalCommittedFiles > 0 ? () => setDiffScope('committed') : undefined}
              busy={busy}
            />
          )}
        </div>

        {/* 独立系统窗口使用原生关闭；仅嵌入式弹窗或冲突工作流保留底部操作。 */}
        {!standaloneWindow || conflictWorkspaceOpen ? (
          <footer className="task-git-merge-footer">
            <Button variant="secondary" size="regular" onClick={conflictWorkspaceOpen ? returnToDelivery : props.onClose} disabled={dismissDisabled}>
              {conflictWorkspaceOpen ? (zh ? '返回代码交付' : 'Back to code delivery') : zh ? '关闭' : 'Close'}
            </Button>
            {conflictWorkspaceOpen && activeConflict ? (
              activeConflict.conflictFiles.length > 0 ? (
                <Button variant="primary" size="regular" busy={busyAction === 'conflict'} onClick={() => saveResolution()} disabled={!conflict || unresolvedConflictBlocks > 0}>
                  {unresolvedConflictBlocks > 0 ? (zh ? `还有 ${unresolvedConflictBlocks} 个冲突未处理` : `${unresolvedConflictBlocks} conflict(s) unresolved`) : zh ? '保存该文件并继续' : 'Save file and continue'}
                </Button>
              ) : (
                <Button variant="primary" size="regular" busy={busyAction === 'merge'} onClick={() => finalize()}>
                  {zh ? `完成合入 ${activeConflict.targetBranch}` : `Finish merging into ${activeConflict.targetBranch}`}
                </Button>
              )
            ) : null}
          </footer>
        ) : null}
      </section>
      {pushScope && props.client ? (
        <PushDialog
          open
          fixedTargets
          zh={zh}
          projectId={props.task.projectId}
          client={props.client}
          revision={pushScope.revision}
          repositories={pushScope.repositories}
          selectedRepository={pushScope.repositories[0] ?? null}
          initialSelections={pushScope.targets.map((target) => target.selection)}
          busy={busyAction === 'push' ? { repositoryId: '', action: 'push' } : null}
          results={pushResults}
          onClose={() => setPushScope(null)}
          onPush={pushSelected}
        />
      ) : null}
    </ModalPortal>
  );
}

function ConflictCompletion(props: { zh: boolean; targetBranch: string; taskBranch: string }) {
  return (
    <section className="task-git-conflict-completion" aria-label={props.zh ? '冲突收尾确认' : 'Conflict completion confirmation'}>
      <span aria-hidden="true">✓</span>
      <strong>{props.zh ? '冲突已全部处理' : 'All conflicts are resolved'}</strong>
      <p>
        {props.zh
          ? '合入结果已经准备好。确认后将生成合入提交，并同步到所选本地目标分支；远端推送仍由独立按钮按需执行。'
          : 'The merge result is ready. Confirm to create the merge commit and sync the selected local target branch. Remote push remains an optional separate action.'}
      </p>
      <dl>
        <div>
          <dt>{props.zh ? '目标分支' : 'Target branch'}</dt>
          <dd>{props.targetBranch}</dd>
        </div>
        <div>
          <dt>{props.zh ? '任务分支' : 'Task branch'}</dt>
          <dd>{props.taskBranch || '—'}</dd>
        </div>
      </dl>
    </section>
  );
}

/** 各仓详情独立发布；完整结果仍用于刷新及选择范围核对。 */
async function loadWorkspaceDetailCollection(
  client: DeliveryClient,
  taskId: string,
  workspaces: TaskWorkspaceIndexSnapshot[],
  onLoaded?: (workspaceId: string, detail: TaskWorkspaceSnapshot | null) => void,
): Promise<{ details: Record<string, TaskWorkspaceSnapshot>; states: Record<string, 'error'> }> {
  /** 已确认断开的工作树保留在目录范围内，详情只向能读取的仓库请求。 */
  const available = workspaces.filter((workspace) => !workspace.unavailable);
  const snapshots = await Promise.allSettled(
    available.map((workspace) =>
      client.loadTaskGitWorkspaceSnapshot(taskId, workspace.id).then(
        (result) => {
          onLoaded?.(workspace.id, result.workspace);
          return result;
        },
        (error: unknown) => {
          onLoaded?.(workspace.id, null);
          throw error;
        },
      ),
    ),
  );
  const details: Record<string, TaskWorkspaceSnapshot> = {};
  const states: Record<string, 'error'> = {};
  snapshots.forEach((snapshot, index) => {
    const workspaceId = available[index]?.id;
    if (!workspaceId) return;
    if (snapshot.status === 'fulfilled') details[workspaceId] = snapshot.value.workspace;
    else states[workspaceId] = 'error';
  });
  return { details, states };
}

/** 默认聚焦当前可见分支首个有未提交文件的仓库，由既有文件 effect 选择其第一个文件。 */
function initialDeliveryReviewWorkspaceId(details: Record<string, TaskWorkspaceSnapshot>, workspaces: TaskWorkspaceIndexSnapshot[], currentConversationWorkspaceId: string | null | undefined, fallbackWorkspaceId: string): string {
  /** 与文件树共用同一分支投影，避免聚焦到已隐藏的历史 workspace。 */
  const visibleWorkspaces = deliveryWorkspacesForConversationBranch(workspaces, currentConversationWorkspaceId);
  /** 未提交文件优先；没有修改时保留当前会话仓库或该分支首仓库。 */
  const available = visibleWorkspaces.filter((workspace) => !workspace.unavailable);
  return available.find((workspace) => collectWorkingFiles(details[workspace.id]).length > 0)?.id ?? available.find((workspace) => workspace.id === fallbackWorkspaceId)?.id ?? available[0]?.id ?? visibleWorkspaces[0]?.id ?? '';
}

/** 按当前会话分支勾选可交付文件，用户调整后只移除失效的勾选。 */
function reconcileDeliverySelection(
  details: Record<string, TaskWorkspaceSnapshot>,
  workspaces: TaskWorkspaceIndexSnapshot[],
  currentConversationWorkspaceId: string | null | undefined,
  edited: boolean,
  setSelectedWorkspaceIds: Dispatch<SetStateAction<string[]>>,
  setSelectedPathsByWorkspace: Dispatch<SetStateAction<Record<string, string[]>>>,
): void {
  /** 与文件树共用分支投影，覆盖同分支的多个仓库；工作区缺失时不扩大范围。 */
  const visibleWorkspaces = deliveryWorkspacesForConversationBranch(workspaces, currentConversationWorkspaceId);
  /** 仓库和文件都从当前快照计算，后台刷新不会留下已移走的路径。 */
  const availableFiles = new Map(
    visibleWorkspaces.filter((workspace) => isDeliverableWorkspace(details[workspace.id])).map((workspace) => [workspace.id, new Set(collectWorkingFiles(details[workspace.id]).map((file) => file.path))] as const),
  );
  setSelectedWorkspaceIds((current) => (edited ? current.filter((id) => availableFiles.has(id)) : [...availableFiles.keys()]));
  setSelectedPathsByWorkspace((current) => Object.fromEntries([...availableFiles].map(([id, paths]) => [id, edited ? (current[id] ?? []).filter((path) => paths.has(path)) : [...paths]])));
}

function isDeliverableWorkspace(workspace: TaskWorkspaceSnapshot | undefined): boolean {
  if (!workspace || workspace.state === 'discarded') return false;
  return collectWorkingFiles(workspace).length > 0 || (workspace.branchComparison?.files.length ?? 0) > 0 || workspace.state === 'merged';
}

/** 按仓库、所选目标和当前任务提交判断是否交付，其他目标的结果不能复用。 */
function findDeliveredIntegration(workspace: TaskWorkspaceSnapshot | undefined, integrations: TaskIntegrationRecord[], targetBranch: string): TaskIntegrationRecord | null {
  if (!workspace) return null;
  const currentTaskHeadSha = workspace.branchComparison?.taskHeadSha ?? workspace.review?.headSha ?? workspace.headSha ?? null;
  const workspaceHeadMatchesCurrentBranch = Boolean(workspace.state === 'merged' && workspace.headSha && workspace.headSha === currentTaskHeadSha);
  return (
    integrations.find(
      (candidate) =>
        candidate.workspaceId === workspace.id && candidate.targetBranch === targetBranch && candidate.state === 'merged' && (candidate.taskHeadSha ? candidate.taskHeadSha === currentTaskHeadSha : workspaceHeadMatchesCurrentBranch),
    ) ?? null
  );
}

function collectWorkingFiles(workspace: TaskWorkspaceSnapshot | null | undefined): TaskGitFileStatus[] {
  if (!workspace?.review) return [];
  const byPath = new Map<string, TaskGitFileStatus>();
  for (const file of [...workspace.review.stagedFiles, ...workspace.review.unstagedFiles, ...workspace.review.untrackedFiles]) byPath.set(file.path, file);
  return [...byPath.values()].sort((left, right) => left.path.localeCompare(right.path));
}

/** 已提交文件保留比较类型，供所有交付文件名着色。 */
function toCommittedDeliveryFile(file: TaskBranchFileChange): DeliveryFile {
  return {
    path: file.path,
    status: file.changeType,
    additions: file.additions,
    deletions: file.deletions,
    isSubmodule: file.isSubmodule,
  };
}

/** 工作区保留真实状态，区分未跟踪与已暂存新增。 */
function toWorkingDeliveryFile(file: TaskGitFileStatus): DeliveryFile {
  return { path: file.path, status: file.category, additions: 0, deletions: 0, isSubmodule: file.isSubmodule };
}

/** 仓库列表呈现当前目标的交付状态，远端确认仅使用与该目标对应的证据。 */
function workspaceStateLabel(workspace: TaskWorkspaceIndexSnapshot, detail: TaskWorkspaceSnapshot | undefined, loadState: 'loading' | 'error' | undefined, zh: boolean, integrations: TaskIntegrationRecord[], targetBranch: string): string {
  /** 未结束的合入优先显示续办状态。 */
  const recovery = findRecoverableIntegration(integrations, workspace.id);
  /** 已合入状态必须匹配所选目标与当前提交。 */
  const delivered = findDeliveredIntegration(detail, integrations, targetBranch);
  const activeSuffix = workspace.activeConversationCount > 0 ? (zh ? ` · ${workspace.activeConversationCount} 个会话活动` : ` · ${workspace.activeConversationCount} active session(s)`) : '';
  if (detail?.review?.conflictFiles.length) return `${zh ? `${detail.review.conflictFiles.length} 个冲突待处理` : `${detail.review.conflictFiles.length} conflict(s) pending`}${activeSuffix}`;
  if (recovery?.state === 'conflicted') {
    const status = recovery.conflictFiles.length > 0 ? (zh ? `${recovery.conflictFiles.length} 个冲突待处理` : `${recovery.conflictFiles.length} conflict(s) pending`) : zh ? '冲突已处理 · 待确认' : 'Conflicts resolved · confirm';
    return `${status}${activeSuffix}`;
  }
  if (recovery?.state === 'pending_local_sync') return `${zh ? '目标分支待同步' : 'Target sync pending'}${activeSuffix}`;
  if (delivered) {
    if (!workspace.remoteName) return `${zh ? '已合入 · 无远端' : 'Merged · no remote'}${activeSuffix}`;
    if (!detail) return `${zh ? '已合入 · 远端待读取' : 'Merged · remote not loaded'}${activeSuffix}`;
    return `${targetBranch === workspace.sourceBranch && detail.sourceRemoteVerified ? (zh ? '已合入 · 已推送' : 'Merged · pushed') : zh ? '已合入 · 推送可选' : 'Merged · push optional'}${activeSuffix}`;
  }
  if (workspace.state === 'discarded') return zh ? '已放弃' : 'Discarded';
  if (loadState === 'loading') return `${zh ? '正在读取…' : 'Loading…'}${activeSuffix}`;
  if (loadState === 'error') return `${zh ? '读取失败' : 'Could not load'}${activeSuffix}`;
  if (!detail) return `${zh ? '尚未读取' : 'Not loaded'}${activeSuffix}`;
  const workingCount = collectWorkingFiles(detail).length;
  if (workingCount > 0) return `${zh ? `${workingCount} 个未提交文件` : `${workingCount} uncommitted file(s)`}${activeSuffix}`;
  if (!detail.targetBranches.includes(targetBranch)) return zh ? '目标分支不可用' : 'Target branch unavailable';
  return `${zh ? '已提交 · 可合入' : 'Committed · merge ready'}${activeSuffix}`;
}

/** 区分已保存的提交和仍未完成的合入，不把同步冲突描述成提交失败。 */
function workspaceConflictMessage(recovery: TaskWorkspaceConflictRecovery | null, zh: boolean): string {
  if (!recovery) return zh ? '工作区状态已变化，请查看刷新后的代码交付。' : 'The workspace state changed. Review the refreshed code delivery.';
  return zh
    ? `当前提交 ${shortSha(recovery.headSha)} 已保存，同步${recovery.updatedBranch ? ` ${recovery.updatedBranch} ` : '分支'}后仍有 ${recovery.conflictFiles.length} 个冲突文件，尚未完成合入。`
    : `Commit ${shortSha(recovery.headSha)} is saved. ${recovery.conflictFiles.length} conflict file(s) remain after syncing ${recovery.updatedBranch ?? 'branches'}; the merge is unfinished.`;
}

function findRecoverableIntegration(integrations: TaskIntegrationRecord[], workspaceId?: string): TaskIntegrationRecord | undefined {
  if (!workspaceId) return undefined;
  return integrations.find((candidate) => candidate.workspaceId === workspaceId && (candidate.state === 'conflicted' || candidate.state === 'pending_local_sync'));
}

/** 使用实际合入目标说明完成或待同步状态。 */
function deliveryFeedback(result: TaskIntegrationResult, zh: boolean): DeliveryFeedback {
  return result.localSyncStatus === 'pending'
    ? {
        action: 'merge',
        tone: 'warning',
        summary: zh ? '合入：待处理' : 'Merge: needs attention',
        text: zh ? '合入结果已保存在隔离工作区；目标分支尚未同步，处理目标目录中的阻碍后请重试。' : 'The integration result is preserved until the target worktree can be synced. Resolve the blocker, then retry sync.',
      }
    : {
        action: 'merge',
        tone: 'success',
        summary: zh ? '合入：成功' : 'Merge: succeeded',
        text: zh ? `已合入 ${result.targetBranch} · ${shortSha(result.resultHeadSha)}` : `Merged into ${result.targetBranch} · ${shortSha(result.resultHeadSha)}`,
      };
}

/** 单仓和多仓统一汇总非零状态，完整结果保留在详情浮层中。 */
function batchDeliveryFeedback(action: 'commit' | 'merge' | 'push', results: BatchDeliveryResult[], zh: boolean): DeliveryFeedback {
  /** 异常数量排在成功之前，窄窗口省略尾部时仍能发现失败和待处理。 */
  const labels = zh ? { failed: '失败', attention: '待处理', skipped: '跳过', succeeded: '成功' } : { failed: 'failed', attention: 'need attention', skipped: 'skipped', succeeded: 'succeeded' };
  /** 只列出本次实际出现的状态，避免零值占据提示空间。 */
  const summary = (Object.keys(labels) as BatchDeliveryStatus[])
    .map((status) => {
      /** 每种状态对应的仓库数。 */
      const count = results.filter((result) => result.status === status).length;
      return count > 0 ? (zh ? `${labels[status]} ${count}` : `${count} ${labels[status]}`) : '';
    })
    .filter(Boolean)
    .join(' · ');
  /** 操作名称用于多仓汇总和无结果提示。 */
  const actionLabel = zh ? { commit: '提交', merge: '合入', push: '推送' }[action] : { commit: 'Commit', merge: 'Merge', push: 'Push' }[action];
  return {
    action,
    results,
    tone: results.some((result) => result.status === 'failed' || result.status === 'attention') ? 'warning' : results.some((result) => result.status === 'succeeded') ? 'success' : 'info',
    text: summary ? `${actionLabel}：${summary}` : zh ? `没有可${actionLabel}的仓库` : `No repositories to ${actionLabel.toLowerCase()}`,
  };
}

function shortSha(value: string): string {
  return value.slice(0, 8);
}

function isTargetHeadChanged(error: unknown): boolean {
  return error instanceof ZeusApiError && error.error === 'ZEUS_TARGET_HEAD_CHANGED';
}

function errorMessage(error: unknown, zh: boolean): string {
  return formatVisibleApplicationError(error, zh ? 'zh-CN' : 'en');
}

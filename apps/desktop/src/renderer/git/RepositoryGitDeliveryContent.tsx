import { displayedFilePath } from '../ui/filePathActions.js';
import { defaultGitDeliveryMergeMode, type GitDeliveryInput, type GitDeliverySelection, type GitDeliverySettings } from '@zeus/shared';
import { PushDialog } from './GitPushDialog.js';
import { defaultPushTarget } from './GitRepositoryControls.js';
import type { PushSelection, OperationTone } from './gitWorkbenchTypes.js';
import { GitDeliveryRunControl, type GitDeliveryClient } from './GitDeliveryRunControl.js';
import { useGitCommitDrafts } from './useGitCommitDrafts.js';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { DashboardClient, GitDiffSummary, ProjectGitAction, ProjectGitRepositoryWorkbenchItem, ProjectGitWorkbenchSnapshot, ProjectRecord } from '../apiClient.js';
import { ZeusApiError } from '../apiClient.js';
import { usePresenceOpen } from '../ui/MotionPresence.js';
import { ModalPortal } from '../ui/ModalPortal.js';
import { Button } from '../ui/Button.js';
import { formatVisibleApplicationError, VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { loadGitCommitModelOptions } from './gitCommitModels.js';
import { notifyProjectGitChanged, unavailableGitRepositoriesNotice, visibleRepositoryFiles } from './projectGitWorkbenchState.js';
import { useGitDeliveryRefresh } from './useGitDeliveryRefresh.js';
import { prefetchGitDiff, useGitDiffReadAhead, useGitDeliveryFileDiff, type GitDiffRead, type GitDiffReadTarget } from './gitDiffReadAhead.js';
import {
  DeliveryFeedbackNotice,
  DeliveryRepositoryFileTree,
  GitDeliveryActions,
  GitDeliveryWorkspace,
  InitialLoadState,
  type BatchDeliveryResult,
  type BusyAction,
  type DeliveryFeedback,
  type DeliveryRepositoryGroup,
  type DiffScope,
} from './GitDeliveryWorkspace.js';

/** 项目与会话仓库共用交付读取和写入能力，不要求项目伪造会话身份。 */
export type RepositoryGitDeliveryClient = Pick<
  DashboardClient,
  'subscribeEvents' | 'loadProjectGitWorkbench' | 'loadProjectGitComparisonDiff' | 'executeProjectGitAction' | 'generateGitCommitMessage' | 'loadGitCommitModels' | 'loadProjectGitPushPreview' | 'loadProjectGitCommit'
>;

/** 展示范围与操作权限来自入口已有的项目、仓库或会话。 */
interface RepositoryGitDeliveryContentProps {
  /** 已经限定目录权限的客户端。 */
  client: RepositoryGitDeliveryClient;
  /** 当前真实项目。 */
  project: ProjectRecord;
  /** 界面文案语言。 */
  language: 'zh-CN' | 'en-US';
  /** 仅单仓入口限制仓库；项目和会话入口展示各自范围内的全部仓库。 */
  repositoryId?: string;
  /** 子树入口只筛选该目录内的文件。 */
  pathPrefix?: string;
  /** 用户可以回到当前仓库的全部文件。 */
  onClearPathPrefix?(): void;
  /** 后台组合只接受真实会话范围及其客户端。 */
  conversation?: { id: string; title: string; taskId: string | null; client: GitDeliveryClient };
  /** 普通目录会话监听项目；独立工作树会话监听绑定目录。 */
  conversationWorkspaceMode?: 'direct' | 'worktree' | null;
  /** 隐藏预热期为 false，仅预拉只读文件树与首文件，不建立目录监听和批量预读。 */
  active?: boolean;
  /** 预热转显示或停泊唤回时递增，驱动后台静默校准最新改动。 */
  revealSequence?: number;
  /** 项目与会话交付弹窗共用关闭生命周期。 */
  onClose?(): void;
}

/** 同一交付内容承载项目 Git 与普通会话，任务交付继续复用其下层视图。 */
export function RepositoryGitDeliveryContent(props: RepositoryGitDeliveryContentProps) {
  /** 退出立即停止订阅，未完成的旧读取不回写新会话。 */
  const open = usePresenceOpen();
  /** 正式显示后才启用实时监听与相邻预读；隐藏预热只准备首屏内容。 */
  const live = open && props.active !== false;
  /** 文案与错误沿用当前语言。 */
  const zh = props.language === 'zh-CN';
  /** 普通会话仅挂载到既有独立交付窗口，沿用其系统标题栏与全窗口布局。 */
  const standaloneWindow = document.body.dataset.surface === 'task-git-delivery';
  /** 每个弹窗拥有独立可访问标题。 */
  const titleId = useId();
  /** 工作区和已提交比较使用相同目录边界，文件计数与树节点保持一致。 */
  function fileInScope(path: string): boolean {
    return !props.pathPrefix || path === props.pathPrefix || path.startsWith(`${props.pathPrefix}/`);
  }
  /** 先在完整快照中排除嵌套占位，再限定入口仓库，避免子仓库被重复计算。 */
  function scopedSnapshot(value: ProjectGitWorkbenchSnapshot): ProjectGitWorkbenchSnapshot {
    return {
      ...value,
      repositories: value.repositories
        .filter((repository) => !props.repositoryId || repository.id === props.repositoryId)
        .map((repository) => ({
          ...repository,
          snapshot: { ...repository.snapshot, fileStatuses: visibleRepositoryFiles(repository, value.repositories).filter((file) => fileInScope(file.path)) },
        })),
    };
  }
  /** 仓库快照在原生交付窗口内读取，包含当前分支、文件和提交事实。 */
  const [snapshot, setSnapshot] = useState<ProjectGitWorkbenchSnapshot | null>(null);
  /** 复用现有状态栏显示未能读取的工作树。 */
  const unavailableNotice = unavailableGitRepositoriesNotice(snapshot, zh);
  /** 每个仓库独立保存窗口内的显式目标，刷新不覆盖用户选择。 */
  const [selectedTargetBranches, setSelectedTargetBranches] = useState<Record<string, string>>({});
  /** 接纳结果未知时，相同输入复用原请求身份。 */
  const mergeRequest = useRef<{ json: string; key: string } | null>(null);
  /** 来源为远端跟踪引用时，只默认选择已经存在的对应本地分支。 */
  function mergeTargetBranch(repository: ProjectGitRepositoryWorkbenchItem): string {
    if (selectedTargetBranches[repository.id] !== undefined) return selectedTargetBranches[repository.id]!;
    const source = repository.sourceBranch;
    if (!source) return '';
    if (repository.snapshot.localBranches.includes(source)) return source;
    const remote = repository.snapshot.remotes.find((name) => source.startsWith(`${name}/`));
    const local = remote && repository.snapshot.remoteBranches.includes(source) ? source.slice(remote.length + 1) : '';
    return repository.snapshot.localBranches.includes(local) ? local : '';
  }
  /** 所有入口都比较当前分支的固定起点，推送和合入不改变已提交成果。 */
  function committedBase(repository: ProjectGitRepositoryWorkbenchItem | undefined): string | undefined {
    return repository?.snapshot.sourceHeadSha || undefined;
  }
  /** 文件清单与预览共享同一个已提交比较基线。 */
  const [committed, setCommitted] = useState<Record<string, GitDiffSummary>>({});
  /** 成果比较完成前保留仓库加载状态。 */
  const [comparisonLoading, setComparisonLoading] = useState(false);
  /** 比较失败保留仓库级原因，其余仓库继续显示。 */
  const [comparisonErrors, setComparisonErrors] = useState<Record<string, string>>({});
  /** 本次选择不与其他会话共用。 */
  const [selection, setSelection] = useState<Record<string, string[]>>({});
  /** 仓库选择控制合入和推送，文件选择仅控制提交。 */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  /** 审阅焦点独立于提交勾选。 */
  const [focus, setFocus] = useState({ repositoryId: '', path: '' });
  /** 两种入口采用相同文件范围。 */
  const [selectedScope, setScope] = useState<DiffScope>('working');
  /** 回收的工作树始终展示已提交成果；本地分支已不存在时才降级为只读视图。 */
  const committedOnly = snapshot?.committedOnly === true;
  const readOnly = committedOnly && snapshot?.readOnly === true;
  const scope = committedOnly ? 'committed' : selectedScope;
  /** 单独合入与组合交付使用同一合入方式。 */
  const [mode, setMode] = useState<GitDeliveryInput['mode']>(defaultGitDeliveryMergeMode);
  /** 标题栏承载当前交付操作区的设置入口。 */
  const [deliverySettingsHost, setDeliverySettingsHost] = useState<HTMLDivElement | null>(null);
  /** 手动编辑和生成失败均保留提交说明。 */
  const [drafts, setDrafts] = useGitCommitDrafts(props.conversation ? `${props.project.id}:conversation:${props.conversation.id}` : props.project.id);
  /** 项目全量、单仓和会话分别保存草稿，避免不同提交范围互相覆盖。 */
  const draftKey = props.repositoryId ?? (props.conversation ? `conversation:${props.conversation.id}` : 'project');
  /** 读取现有草稿，不随工作台收起或切换页签丢失。 */
  const message = drafts[draftKey] ?? '';
  /** 手动输入和生成结果都通过同一草稿存储。 */
  function setMessage(value: string): void {
    setDrafts((current) => ({ ...current, [draftKey]: value }));
  }
  /** 生成期间只显示预览，确认完成后更新说明。 */
  const [generated, setGenerated] = useState<string | null>(null);
  /** 模型生成反馈与 Git 操作反馈独立。 */
  const [generationFeedback, setGenerationFeedback] = useState('');
  /** 操作状态同步锁定共用页面。 */
  const [busyAction, setBusyAction] = useState<BusyAction>('loading');
  /** 同步防止 React 更新前重复操作。 */
  const busyRef = useRef<BusyAction>('loading');
  /** 每次读取使用递增身份，防止旧分支结果覆盖新状态。 */
  const readRevision = useRef(0);
  /** 生成取消后不允许旧结果覆盖手动编辑。 */
  const generation = useRef<AbortController | null>(null);
  /** 页面错误保留真实失败原因和重试入口。 */
  const [error, setError] = useState<unknown>(null);
  /** 操作反馈使用任务交付页共用的逐仓明细。 */
  const [feedback, setFeedback] = useState<DeliveryFeedback | null>(null);
  /** 手动调整后，刷新只保留仍存在的勾选。 */
  const selectionEdited = useRef(false);

  /** 仓库及文件读取完成后一次发布，差异直接来自同一快照。 */
  async function refresh(background = false): Promise<void> {
    /** 本轮身份在任何 await 之前固定。 */
    const revision = ++readRevision.current;
    try {
      /** 交付模式跳过历史、标签、贮藏与全仓子树扫描，仅读取交付所需状态。 */
      const complete = await props.client.loadProjectGitWorkbench(props.project.id, false, true);
      if (revision !== readRevision.current) return;
      /** 写入与展示仅使用入口限定后的真实仓库。 */
      const next = scopedSnapshot(complete);
      setSnapshot(next);
      /** 文件事件不清空已提交页签，保留选中文件直到新比较结果到达。 */
      if (!background) {
        setCommitted({});
        setComparisonLoading(true);
        setComparisonErrors({});
      }
      if (busyRef.current === 'loading') {
        busyRef.current = null;
        setBusyAction(null);
      }
      /** 固定刷新前的选择策略，不能让延后的 React 更新读到已经变化的引用。 */
      const preserveSelection = selectionEdited.current;
      setSelectedIds((current) => (preserveSelection ? current.filter((id) => next.repositories.some((repository) => repository.id === id)) : next.repositories.map((repository) => repository.id)));
      setSelection((current) =>
        Object.fromEntries(
          next.repositories.map((repository) => {
            /** 已识别嵌套仓库不作为父仓库的目录占位文件。 */
            const paths = visibleRepositoryFiles(repository, next.repositories).map((file) => file.path);
            return [repository.id, preserveSelection ? (current[repository.id] ?? []).filter((path) => paths.includes(path)) : paths];
          }),
        ),
      );
      setError(null);
      /** 成果比较独立加载，不阻塞本机文件和差异的首屏。 */
      const comparisons = await Promise.allSettled(
        next.repositories.map((repository) => {
          /** 来源缺失必须显式报告，不能伪装成没有成果或退回推送上游。 */
          const base = committedBase(repository);
          if (base) return props.client.loadProjectGitComparisonDiff(props.project.id, repository.id, base, 'current', undefined, true);
          if (!repository.snapshot.headSha) return Promise.resolve(null);
          return Promise.reject(new Error(zh ? '缺少分支创建记录，无法确定已提交成果范围。' : 'Branch creation history is unavailable. The committed result range cannot be determined.'));
        }),
      );
      if (revision !== readRevision.current) return;
      setComparisonLoading(false);
      setCommitted(
        Object.fromEntries(
          comparisons.flatMap((result, index) =>
            result.status === 'fulfilled' && result.value
              ? [[next.repositories[index]!.id, { ...result.value, files: result.value.files.filter(fileInScope), fileDiffs: result.value.fileDiffs.filter((file) => fileInScope(file.newPath || file.oldPath)) }]]
              : [],
          ),
        ),
      );
      setComparisonErrors(Object.fromEntries(comparisons.flatMap((result, index) => (result.status === 'rejected' ? [[next.repositories[index]!.id, formatVisibleApplicationError(result.reason, zh ? 'zh-CN' : 'en')]] : []))));
    } catch (reason) {
      if (revision !== readRevision.current) return;
      setComparisonLoading(false);
      setError(reason);
    } finally {
      if (revision === readRevision.current && busyRef.current === 'loading') {
        busyRef.current = null;
        setBusyAction(null);
      }
    }
  }

  /** 新窗口或会话重新采用默认勾选，后台刷新沿用当前选择。 */
  useEffect(() => {
    selectionEdited.current = false;
  }, [open, props.project.id, props.conversation?.id, props.repositoryId]);

  useEffect(() => {
    if (!open) return;
    void refresh();
    return () => {
      ++readRevision.current;
      generation.current?.abort();
    };
  }, [open, props.client, props.project.id, props.conversation?.id, props.repositoryId, props.pathPrefix]);

  /** 预热窗转正式显示或停泊窗再次唤回时，保留已渲染文件树并在后台静默校准最新改动。 */
  const lastRevealSequence = useRef(props.revealSequence ?? 0);
  useEffect(() => {
    const sequence = props.revealSequence ?? 0;
    if (sequence === lastRevealSequence.current) return;
    lastRevealSequence.current = sequence;
    if (open && snapshot !== null && !busyRef.current) void refresh(true);
  }, [props.revealSequence, open, snapshot !== null]);

  useGitDeliveryRefresh({
    client: props.client,
    /** 首次读取由页面处理；仅正式显示且存在活跃工作树后再订阅后续变化，已回收快照不监听。 */
    open: live && snapshot !== null && !committedOnly,
    blocked: busyAction !== null,
    projectId: props.project.id,
    scope: props.conversation && props.conversationWorkspaceMode !== 'direct' ? { conversationId: props.conversation.id } : {},
    refresh: () => refresh(true),
    onError: setError,
  });

  /** 独立交付窗与页头仅在无保留分支的只读态同步为「已提交成果」。 */
  const windowHeading = readOnly ? (zh ? '已提交成果' : 'Committed result') : zh ? '代码交付' : 'Code Delivery';
  useEffect(() => {
    if (!standaloneWindow || !snapshot) return;
    document.title = `${windowHeading} · ${props.conversation?.title || props.project.name}`;
  }, [standaloneWindow, snapshot, windowHeading, props.conversation?.title, props.project.name]);

  /** 同一仓库文件树用于文件选择、计数和差异定位。 */
  const groups = useMemo<DeliveryRepositoryGroup[]>(
    () =>
      (snapshot?.repositories ?? []).map((repository) => {
        /** 已提交与未提交范围分别来自上游比较及本机快照。 */
        const files =
          scope === 'committed'
            ? (committed[repository.id]?.fileDiffs ?? []).map((file) => ({ path: file.newPath || file.oldPath, status: file.changeType, additions: file.addedLines, deletions: file.deletedLines, isSubmodule: file.isSubmodule }))
            : visibleRepositoryFiles(repository, snapshot!.repositories).map((file) => ({
                path: file.path,
                status: file.category,
                additions: 0,
                deletions: 0,
                isSubmodule: file.isSubmodule || repository.snapshot.submodules?.some((module) => module.path === file.path),
              }));
        return {
          workspace: { id: repository.id, branchName: repository.snapshot.branch, state: 'ready', repositoryName: repository.name, repositoryRelativePath: repository.relativePath },
          localPath: committedOnly ? undefined : (repository.localPath ?? displayedFilePath(repository.relativePath, props.project.localPath)),
          detail: undefined,
          workingPaths: committedOnly || props.pathPrefix ? undefined : visibleRepositoryFiles(repository, snapshot!.repositories).map((file) => file.path),
          files,
          loadState: scope === 'committed' ? (comparisonErrors[repository.id] ? 'error' : comparisonLoading ? 'loading' : undefined) : undefined,
          statusLabel: repository.snapshot.conflictFiles.length
            ? zh
              ? `${repository.snapshot.conflictFiles.length} 个冲突待处理`
              : 'Conflicts pending'
            : ((scope === 'committed' ? comparisonErrors[repository.id] : undefined) ??
              (committedOnly
                ? repository.snapshot.branch && repository.snapshot.localBranches.includes(repository.snapshot.branch)
                  ? zh
                    ? '本地分支已保留'
                    : 'Local branch retained'
                  : ''
                : repository.snapshot.clean
                  ? zh
                    ? '工作目录干净'
                    : 'Clean worktree'
                  : zh
                    ? '有未提交修改'
                    : 'Uncommitted changes')),
        };
      }),
    [snapshot, scope, committedOnly, committed, comparisonErrors, comparisonLoading, zh, props.project.localPath, props.pathPrefix],
  );

  useEffect(() => {
    /** 保留有效焦点，首次打开选中真实变化，切范围后不留下旧文件。 */
    const group = groups.find((item) => item.workspace.id === focus.repositoryId && item.files.some((file) => file.path === focus.path));
    if (group) return;
    /** 没有文件时清空差异，不能停留在无限读取。 */
    const first = groups.find((item) => item.files.length);
    setFocus({ repositoryId: first?.workspace.id ?? '', path: first?.files[0]?.path ?? '' });
  }, [groups, focus.repositoryId, focus.path]);

  /** 单文件补丁独立读取，文件树不等待全部正文。 */
  const focusedRepository = snapshot?.repositories.find((repository) => repository.id === focus.repositoryId);
  /** 已提交文件使用固定起点，工作区比较包括暂存与未暂存变化。 */
  const diffBase = scope === 'working' ? 'HEAD' : committedBase(focusedRepository);
  /** 刷新保留同一文件的可读内容，文件切换时不能显示上一文件。 */
  const diffIdentity = JSON.stringify([props.project.id, focus.repositoryId, focus.path, scope, diffBase]);
  /** 同一快照复用最多四十八个单文件结果和在途读取；刷新或换范围时释放。 */
  const fileDiffReads = useMemo(() => new Map<string, GitDiffRead>(), [props.client, props.project.id, snapshot?.refreshedAt]);
  /** 点击、悬停与空闲预读共用同一文件身份及比较基线。 */
  const fileDiffTarget = useCallback(
    (repositoryId: string, path: string): GitDiffReadTarget | null => {
      const base = scope === 'working' ? 'HEAD' : snapshot?.repositories.find((repository) => repository.id === repositoryId)?.snapshot.sourceHeadSha;
      if (!base || !path) return null;
      return {
        key: JSON.stringify([props.project.id, repositoryId, path, scope, snapshot?.refreshedAt]),
        previewRequest: {
          kind: 'project-git',
          projectId: props.project.id,
          repositoryId,
          path,
          ...(scope === 'committed' ? { comparisonRef: base, comparisonMode: 'current' } : {}),
        },
        load: () => props.client.loadProjectGitComparisonDiff(props.project.id, repositoryId, base, scope === 'working' ? 'working-tree' : 'current', path),
      };
    },
    [props.client, props.project.id, scope, snapshot],
  );
  /** 当前仓库附近三十二项保持可读，后台逐个处理，不并发扫描整个项目。 */
  const readAheadTargets = useMemo(() => {
    const group = groups.find((group) => group.workspace.id === focus.repositoryId) ?? groups[0];
    if (!group) return [];
    const start = Math.max(0, group.files.findIndex((file) => file.path === focus.path) - 2);
    return group.files.slice(start, start + 32).flatMap((file) => {
      const target = fileDiffTarget(group.workspace.id, file.path);
      return target ? [target] : [];
    });
  }, [groups, focus.repositoryId, focus.path, fileDiffTarget]);
  /** 读取跟随审阅焦点，文件选择本身不等待 Git。 */
  const diffTarget = useMemo(() => (open && focus.repositoryId ? fileDiffTarget(focus.repositoryId, focus.path) : null), [open, focus.repositoryId, focus.path, fileDiffTarget]);
  const fileReview = useGitDeliveryFileDiff(fileDiffReads, diffTarget, diffIdentity);
  useGitDiffReadAhead(fileDiffReads, readAheadTargets, live && busyAction === null && !fileReview.diffLoading);
  /** 合入、推送与组合交付均严格使用左侧勾选仓库和文件。 */
  const selected = snapshot?.repositories.filter((repository) => selectedIds.includes(repository.id)) ?? [];
  /** 单步合入与组合交付冻结左侧已勾选的仓库、文件、输入提交和目标分支。 */
  const deliveryRepositories: GitDeliverySelection[] = selected.map((repository) => ({
    repositoryId: repository.id,
    paths: selection[repository.id] ?? [],
    expectedBranch: repository.snapshot.branch,
    expectedHeadSha: repository.snapshot.headSha,
    mergeBranch: mergeTargetBranch(repository),
  }));
  /** 冲突仓库不能提交，其余仓库仍可交付。 */
  const commitSelection = selected
    .filter((repository) => !repository.snapshot.conflictFiles.length)
    .map((repository) => ({ repositoryId: repository.id, relativePath: repository.relativePath, paths: selection[repository.id] ?? [] }))
    .filter((item) => item.paths.length);
  /** 提交数量来自可执行的文件范围。 */
  const commitCount = commitSelection.reduce((count, item) => count + item.paths.length, 0);
  /** 推送沿用 Git 工作区弹窗，入口只初始化当前勾选范围。 */
  const [pushSelections, setPushSelections] = useState<PushSelection[] | null>(null);
  /** 逐仓结果保留在推送弹窗，失败后可审阅原目标。 */
  const [pushResults, setPushResults] = useState<Array<{ repositoryId: string; repositoryName: string; tone: OperationTone; message: string }>>([]);

  /** 共享弹窗确认后才执行推送，权限仍来自当前项目或绑定会话客户端。 */
  async function pushSelected(selections: PushSelection[], forceWithLease: boolean, pushTags: boolean): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = 'push';
    setBusyAction('push');
    const results: typeof pushResults = [];
    try {
      for (const selection of selections) {
        const repository = snapshot?.repositories.find((item) => item.id === selection.repositoryId);
        if (!repository) throw new Error(zh ? '推送仓库不在当前交付范围内。' : 'The repository is outside this delivery scope.');
        try {
          await props.client.executeProjectGitAction(props.project.id, repository.id, {
            type: 'push',
            remote: selection.remote,
            sourceBranch: selection.sourceBranch,
            targetBranch: selection.targetBranch,
            setUpstream: selection.setUpstream,
            forceWithLease,
            pushAllTags: pushTags,
          });
          results.push({ repositoryId: repository.id, repositoryName: `${repository.name} · ${selection.sourceBranch}`, tone: 'success', message: `${zh ? '已推送到' : 'Pushed to'} ${selection.remote}/${selection.targetBranch}` });
        } catch (reason) {
          results.push({ repositoryId: repository.id, repositoryName: `${repository.name} · ${selection.sourceBranch}`, tone: 'error', message: formatVisibleApplicationError(reason, zh ? 'zh-CN' : 'en') });
        }
      }
      setPushResults(results);
      notifyProjectGitChanged(props.project.id);
      await refresh();
    } finally {
      busyRef.current = null;
      setBusyAction(null);
    }
  }

  /** 未配置远端或没有待推送提交时，界面不能宣称可以推送。 */
  const pushCandidates = selected.filter(
    (repository) =>
      !repository.snapshot.detached && !repository.snapshot.integrationState && !repository.snapshot.conflictFiles.length && repository.snapshot.remotes.length && (!repository.snapshot.upstream || repository.snapshot.ahead > 0),
  );
  /** 生成所选文件变化时同时固定分支和 HEAD。 */
  const generationKey = JSON.stringify(
    commitSelection.map((item) => {
      /** 分支可能变化而 HEAD 不变，生成身份必须同时包含两者。 */
      const repository = snapshot?.repositories.find((candidate) => candidate.id === item.repositoryId);
      return [item, repository?.snapshot.branch, repository?.snapshot.headSha];
    }),
  );
  useEffect(() => () => generation.current?.abort(), [generationKey]);

  /** 文件树与合入目标共用分支复制及失败反馈。 */
  async function copyBranchName(branch: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(branch);
      return true;
    } catch (reason) {
      setError(reason);
      return false;
    }
  }

  /** 冻结当前合入方式、已勾选仓库与收尾设置后交给后台执行。 */
  async function mergeSelected(settings: GitDeliverySettings): Promise<void> {
    if (!props.conversation || busyRef.current || !deliveryRepositories.length) return;
    busyRef.current = 'merge';
    setBusyAction('merge');
    setError(null);
    try {
      /** 当前目标与收尾选择一并冻结；未知接纳不能产生第二次运行。 */
      const input = {
        scope: { kind: 'conversation' as const, conversationId: props.conversation.id },
        message,
        mode,
        repositories: deliveryRepositories,
        settings: { ...settings, commit: false, generateCommitMessage: false, merge: true, push: false, postPushCommandIds: [] },
      };
      const json = JSON.stringify(input);
      if (mergeRequest.current?.json !== json) mergeRequest.current = { json, key: crypto.randomUUID() };
      await props.conversation.client.startGitDeliveryRun(props.project.id, input, mergeRequest.current.key);
      mergeRequest.current = null;
      props.onClose?.();
    } catch (reason) {
      setError(reason);
    } finally {
      busyRef.current = null;
      setBusyAction(null);
    }
  }

  /** 仓库与分支勾选同步当前范围内的子文件，不改变审阅焦点。 */
  function toggleRepositories(ids: string[], checked: boolean): void {
    selectionEdited.current = true;
    setSelectedIds((current) => (checked ? [...new Set([...current, ...ids])] : current.filter((id) => !ids.includes(id))));
    if (scope === 'working') {
      setSelection((current) => {
        /** 只更新本次勾选的仓库，保留其他仓库的文件选择。 */
        const next = { ...current };
        for (const group of groups) {
          if (ids.includes(group.workspace.id)) next[group.workspace.id] = checked ? group.files.map((file) => file.path) : [];
        }
        return next;
      });
    }
  }

  /** 文件只决定提交范围，勾选文件同步启用所属仓库；取消到无文件时同步取消所属仓库。 */
  function toggleFiles(id: string, paths: string[], checked: boolean): void {
    selectionEdited.current = true;
    /** 仓库未选中时不恢复隐藏的旧文件选择。 */
    const currentPaths = selectedIds.includes(id) ? (selection[id] ?? []) : [];
    const nextPaths = checked ? [...new Set([...currentPaths, ...paths])] : currentPaths.filter((path) => !paths.includes(path));
    setSelection((current) => ({ ...current, [id]: nextPaths }));
    setSelectedIds((current) => (nextPaths.length > 0 ? [...new Set([...current, id])] : current.filter((candidate) => candidate !== id)));
  }

  /** 批量操作复用现有命令入口，分别显示成功、冲突和失败。 */
  async function commitSelected(repositories: ProjectGitRepositoryWorkbenchItem[]): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = 'commit';
    setBusyAction('commit');
    setFeedback(null);
    try {
      /** 仓库相互独立，单仓失败不撤销其他仓库的成功。 */
      const results = await Promise.all(
        repositories.map(async (repository): Promise<BatchDeliveryResult> => {
          try {
            /** 提交带 HEAD 和分支约束，避免读取后分支切换导致提交错位。 */
            const input: ProjectGitAction = { type: 'commit', message, paths: selection[repository.id] ?? [], expectedBranch: repository.snapshot.branch, expectedHeadSha: repository.snapshot.headSha };
            /** 接口继续验证真实仓库范围及已有命令幂等身份。 */
            const response = await props.client.executeProjectGitAction(props.project.id, repository.id, input);
            return {
              workspaceId: repository.id,
              repositoryName: repository.name,
              status: response.result.outcome === 'conflict' ? 'attention' : 'succeeded',
              message: response.result.outcome === 'conflict' ? (zh ? `${response.result.conflictFiles.length} 个冲突待处理` : 'Conflicts require attention') : `${response.result.branch} · ${response.result.headSha.slice(0, 8)}`,
            };
          } catch (reason) {
            return {
              workspaceId: repository.id,
              repositoryName: repository.name,
              status: reason instanceof ZeusApiError && reason.recoveryRequired ? 'attention' : 'failed',
              message: formatVisibleApplicationError(reason, zh ? 'zh-CN' : 'en'),
              error: reason,
            };
          }
        }),
      );
      if (!open) return;
      if (results.every((result) => result.status === 'succeeded')) setMessage('');
      setFeedback({
        action: 'commit',
        results,
        tone: results.every((result) => result.status === 'succeeded') ? 'success' : 'warning',
        summary: zh ? `${results.filter((result) => result.status === 'succeeded').length}/${results.length} 个仓库成功` : `${results.filter((result) => result.status === 'succeeded').length}/${results.length} repositories succeeded`,
        text: results.map((result) => `${result.repositoryName}: ${result.message}`).join('\n'),
      });
      await refresh();
      notifyProjectGitChanged(props.project.id);
    } finally {
      busyRef.current = null;
      setBusyAction(null);
    }
  }

  /** 复用现有模型入口，只有完成的生成结果才覆盖草稿。 */
  async function generateMessage(): Promise<void> {
    if (generation.current) {
      generation.current.abort();
      return;
    }
    if (busyRef.current || !commitCount) return;
    /** 取消令牌绑定当前提交范围。 */
    const controller = new AbortController();
    generation.current = controller;
    busyRef.current = 'commit-message';
    setBusyAction('commit-message');
    setGenerationFeedback(zh ? '正在生成…' : 'Generating…');
    try {
      /** 与正常交付共用模型选项和流式生成。 */
      const models = await loadGitCommitModelOptions(props.client, props.project.id, controller.signal);
      controller.signal.throwIfAborted();
      if (!models.modelRef) throw new Error(models.warning || (zh ? '暂无可用模型。' : 'No model is available.'));
      /** 无任务目录不传 taskId，使用服务端验证过的仓库身份。 */
      const result = await props.client.generateGitCommitMessage(
        props.project.id,
        { repositoryId: commitSelection[0]!.repositoryId, selection: commitSelection, language: zh ? 'zh-CN' : 'en', ...models.settings },
        (text) => {
          if (!controller.signal.aborted) setGenerated(text);
        },
        controller.signal,
      );
      controller.signal.throwIfAborted();
      setMessage(result.message);
      setGenerationFeedback(zh ? '已生成，请检查。' : 'Generated. Please review.');
    } catch (reason) {
      setGenerationFeedback(controller.signal.aborted ? (zh ? '已停止生成' : 'Generation stopped') : formatVisibleApplicationError(reason, zh ? 'zh-CN' : 'en'));
    } finally {
      generation.current = null;
      setGenerated(null);
      busyRef.current = null;
      setBusyAction(null);
    }
  }

  /** 项目内嵌与会话弹窗使用同一树、操作栏和 Diff 正文。 */
  const content = (
    <>
      {props.pathPrefix ? (
        <div className="git-delivery-folder-filter">
          <span>{props.pathPrefix}</span>
          <Button variant="secondary" size="compact" onClick={props.onClearPathPrefix} disabled={Boolean(busyAction)}>
            {zh ? '清除目录筛选' : 'Clear folder filter'}
          </Button>
        </div>
      ) : null}
      {snapshot && (error || unavailableNotice) ? (
        <div className={`task-git-merge-status ${error ? 'is-error' : 'is-warning'}`} role={error ? 'alert' : 'status'}>
          {error ? <VisibleApplicationError error={error} language={zh ? 'zh-CN' : 'en'} /> : <span style={{ overflowWrap: 'anywhere' }}>{unavailableNotice}</span>}
          <Button variant="secondary" size="compact" onClick={() => refresh()} disabled={Boolean(busyAction)}>
            {zh ? '重新读取' : 'Retry'}
          </Button>
        </div>
      ) : null}
      <div className="task-git-merge-content">
        {!snapshot ? (
          <InitialLoadState zh={zh} error={error} onRetry={error ? () => void refresh() : undefined} />
        ) : (
          <GitDeliveryWorkspace
            contentReady={focus.path !== '' || groups.every((group) => group.files.length === 0)}
            zh={zh}
            busy={Boolean(busyAction)}
            committedOnly={committedOnly}
            readOnly={readOnly}
            fileStatus={groups.find((group) => group.workspace.id === focus.repositoryId)?.files.find((file) => file.path === focus.path)?.status}
            selectedFile={focus.path}
            diffTitle={focusedRepository ? `${focusedRepository.name} / ${focus.path}` : zh ? '差异对比' : 'Diff'}
            {...fileReview}
            revision={snapshot.refreshedAt}
            onFileSaved={() => refresh()}
            previewRequest={
              focusedRepository && focus.path && (!committedOnly || Boolean(committedBase(focusedRepository)))
                ? {
                    kind: 'project-git',
                    projectId: props.project.id,
                    repositoryId: focusedRepository.id,
                    path: focus.path,
                    ...(scope === 'committed' ? { comparisonRef: committedBase(focusedRepository), comparisonMode: 'current' } : {}),
                  }
                : undefined
            }
            onShowCommitted={scope === 'working' && Object.values(committed).some((value) => value.files.length) ? () => setScope('committed') : undefined}
            fileBrowser={
              <DeliveryRepositoryFileTree
                projectId={props.project.id}
                fileRequest={(repositoryId, path) => ({
                  kind: 'project-git',
                  projectId: props.project.id,
                  repositoryId,
                  path,
                  ...(scope === 'committed'
                    ? {
                        comparisonRef: committedBase(snapshot.repositories.find((repository) => repository.id === repositoryId)),
                        comparisonMode: 'current' as const,
                      }
                    : {}),
                })}
                onRefresh={() => refresh()}
                onBusyChange={(busy) => {
                  busyRef.current = busy ? 'files' : null;
                  setBusyAction(busyRef.current);
                }}
                groups={groups}
                detailStates={{}}
                diffScope={scope}
                committedOnly={committedOnly}
                readOnly={readOnly}
                totalWorkingFiles={snapshot.repositories.reduce((count, repository) => count + visibleRepositoryFiles(repository, snapshot.repositories).length, 0)}
                totalCommittedFiles={comparisonLoading || Object.keys(comparisonErrors).length ? null : Object.values(committed).reduce((count, value) => count + value.files.length, 0)}
                focusedWorkspaceId={focus.repositoryId}
                selectedFile={focus.path}
                selectedWorkspaceIds={new Set(selectedIds)}
                selectedPathsByWorkspace={selection}
                zh={zh}
                disabled={Boolean(busyAction)}
                onScopeChange={setScope}
                onSelectFile={(repositoryId, path) => setFocus((current) => (current.repositoryId === repositoryId && current.path === path ? current : { repositoryId, path }))}
                onPrefetchFile={(repositoryId, path) => prefetchGitDiff(fileDiffReads, fileDiffTarget(repositoryId, path))}
                onToggleWorkspace={(id, checked) => toggleRepositories([id], checked)}
                onToggleBranch={toggleRepositories}
                onToggleFiles={toggleFiles}
                onOpenFile={async (repositoryId, path) => {
                  try {
                    if (!window.zeus?.openProjectGitDiffWindow) throw new Error(zh ? '独立差异窗口需要桌面应用。' : 'A separate diff window requires the desktop app.');
                    const comparisonRef = scope === 'committed' ? committedBase(snapshot.repositories.find((repository) => repository.id === repositoryId)) : undefined;
                    /** 缺少比较基线的历史差异回退为补丁快照交给独立窗口。 */
                    const savedDiff = committedOnly && !comparisonRef ? await fileDiffTarget(repositoryId, path)?.load() : undefined;
                    if (committedOnly && !comparisonRef && !savedDiff?.diffText) return;
                    await window.zeus.openProjectGitDiffWindow({
                      conversationId: props.conversationWorkspaceMode !== 'direct' ? props.conversation?.id : undefined,
                      projectId: props.project.id,
                      repositoryId,
                      filePath: path,
                      stage: 'combined',
                      ...(savedDiff ? { diffText: savedDiff.diffText } : {}),
                      ...(comparisonRef ? { comparisonRef, comparisonMode: 'current' } : {}),
                    });
                  } catch (reason) {
                    setError(reason);
                  }
                }}
                onCopyBranch={copyBranchName}
              />
            }
            actions={
              <GitDeliveryActions
                zh={zh}
                busyAction={busyAction}
                generationClient={props.client}
                projectId={props.project.id}
                hasTask={Boolean(props.conversation?.taskId)}
                settingsHost={deliverySettingsHost}
                currentDirectory={props.conversationWorkspaceMode === 'direct'}
                canGenerate={Boolean(commitCount)}
                onGenerate={() => generateMessage()}
                message={generated ?? message}
                onMessageChange={(value) => {
                  generation.current?.abort();
                  setGenerated(null);
                  setMessage(value);
                }}
                generationFeedback={generationFeedback}
                beforeCommit={
                  commitSelection.some((item) =>
                    snapshot.repositories
                      .find((repository) => repository.id === item.repositoryId)
                      ?.snapshot.fileStatuses.some((file) => item.paths.includes(file.path) && file.indexStatus !== ' ' && file.indexStatus !== '?' && file.workingTreeStatus !== ' '),
                  ) ? (
                    <small>{zh ? '将包含所选文件的未暂存修改。' : 'Unstaged edits in selected files will be included.'}</small>
                  ) : undefined
                }
                commitCount={commitCount}
                onCommit={() => commitSelected(selected.filter((repository) => commitSelection.some((item) => item.repositoryId === repository.id)))}
                commitFeedback={feedback?.action === 'commit' ? <DeliveryFeedbackNotice feedback={feedback} zh={zh} /> : null}
                mergeTargets={selected.map((repository) => ({
                  repositoryId: repository.id,
                  label: repository.name,
                  value: mergeTargetBranch(repository),
                  branches: repository.snapshot.localBranches.filter((branch) => branch !== repository.snapshot.branch),
                }))}
                onMergeTargetChange={(id, branch) => setSelectedTargetBranches((current) => ({ ...current, [id]: branch }))}
                onCopyBranch={copyBranchName}
                mergeDisabled={
                  !props.conversation ||
                  selected.length === 0 ||
                  selected.some(
                    (repository) =>
                      repository.snapshot.detached ||
                      Boolean(repository.snapshot.integrationState) ||
                      repository.snapshot.conflictFiles.length > 0 ||
                      (committedOnly && (!repository.snapshot.branch || !repository.snapshot.localBranches.includes(repository.snapshot.branch))),
                  )
                }
                mode={mode}
                onModeChange={setMode}
                mergeCount={props.conversation ? selected.length : 0}
                onMerge={(settings) => mergeSelected(settings)}
                combination={
                  props.conversation ? (
                    <GitDeliveryRunControl
                      client={props.conversation.client}
                      projectId={props.project.id}
                      taskId={props.conversation.taskId}
                      zh={zh}
                      disabled={Boolean(busyAction)}
                      onAccepted={() => props.onClose?.()}
                      input={{
                        scope: { kind: 'conversation', conversationId: props.conversation.id },
                        message,
                        mode,
                        repositories: deliveryRepositories,
                      }}
                    />
                  ) : undefined
                }
                pushCount={pushCandidates.length}
                onPush={() => {
                  setPushResults([]);
                  setPushSelections(pushCandidates.map((repository) => ({ repositoryId: repository.id, sourceBranch: repository.snapshot.branch, ...defaultPushTarget(repository), setUpstream: !repository.snapshot.upstream })));
                }}
              />
            }
          />
        )}
      </div>
      {pushSelections && snapshot && !readOnly ? (
        <PushDialog
          open
          zh={zh}
          projectId={props.project.id}
          client={props.client}
          revision={snapshot.refreshedAt}
          repositories={snapshot.repositories}
          selectedRepository={snapshot.repositories.find((repository) => repository.id === focus.repositoryId) ?? null}
          initialSelections={pushSelections}
          fixedTargets={committedOnly}
          busy={busyAction === 'push' ? { repositoryId: '', action: 'push' } : null}
          results={pushResults}
          onClose={() => setPushSelections(null)}
          onPush={pushSelected}
        />
      ) : null}
    </>
  );
  return (
    <ModalPortal
      rootClassName="task-git-merge-portal-root"
      backdropClassName="task-git-merge-backdrop"
      dismissDisabled={Boolean(busyAction && busyAction !== 'loading' && busyAction !== 'commit-message')}
      onDismiss={props.onClose}
      role="dialog"
      aria-labelledby={titleId}
    >
      <section className="task-git-merge-modal task-git-delivery-modal" data-modal-surface="dialog">
        <header className="task-git-merge-header">
          <span>
            <strong id={titleId}>{windowHeading}</strong>
            <small>
              {props.project.name}
              {props.conversation ? ` · ${props.conversation.title}` : ''}
            </small>
          </span>
          <div className="git-delivery-settings-host" ref={setDeliverySettingsHost} />
          {!standaloneWindow ? (
            <Button unstyled type="button" aria-label={zh ? '关闭' : 'Close'} onClick={props.onClose} disabled={Boolean(busyAction && busyAction !== 'loading' && busyAction !== 'commit-message')}>
              ×
            </Button>
          ) : null}
        </header>
        {content}
        {!standaloneWindow ? (
          <footer className="task-git-merge-footer">
            <Button variant="secondary" size="regular" onClick={props.onClose} disabled={Boolean(busyAction && busyAction !== 'loading' && busyAction !== 'commit-message')}>
              {zh ? '关闭' : 'Close'}
            </Button>
          </footer>
        ) : null}
      </section>
    </ModalPortal>
  );
}

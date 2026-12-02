import { createContext, useContext } from 'react';
import {
  describeUserFacingError,
  formatTaskManagementStatusLabel,
  redactUserFacingErrorDetails,
  type CommandRun,
  type GitDeliveryInput,
  type GitDeliveryRun,
  type GitDeliveryStep,
  type WorktreeCleanupConfirmation,
} from '@zeus/shared';
import { ArrowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { CheckIcon } from '@phosphor-icons/react/dist/csr/Check';
import { CircleNotchIcon } from '@phosphor-icons/react/dist/csr/CircleNotch';
import { StopIcon } from '@phosphor-icons/react/dist/csr/Stop';
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { Button } from '../ui/Button.js';
import { buildWorktreeCleanupFacts } from '../ui/WorktreeCleanupConfirmDialog.js';
import './gitDeliveryProgress.css';

/** 工作台用既有命令页展示步骤指向的原执行记录。 */
export const GitDeliveryCommandRunContext = createContext<((run: Pick<CommandRun, 'id' | 'projectId'>) => void) | null>(null);

/** Git 操作保留英文名称，按钮与进度用同一名称区分 Merge 和 Squash。 */
export function gitDeliveryActionLabel(action: GitDeliveryStep['action'], zh: boolean, mode?: GitDeliveryInput['mode']): string {
  if (action === 'merge' && mode === 'squash') return 'Squash';
  return {
    commit: 'Commit',
    merge: 'Merge',
    push: 'Push',
    command: zh ? '命令' : 'Command',
    task_status: zh ? '任务状态' : 'Task status',
    conversation_archive: zh ? '归档会话' : 'Archive conversation',
  }[action];
}

/** 进度卡片中渲染清理确认的非零阻塞事实行，最多截断展示前若干工作区。 */
function GitDeliveryCleanupFacts({ confirmation, zh, maxWorkspaces }: { confirmation: WorktreeCleanupConfirmation; zh: boolean; maxWorkspaces?: number }) {
  const allFacts = buildWorktreeCleanupFacts(confirmation, zh);
  const workspaceFacts = allFacts.filter((fact) => fact.key.startsWith('workspace:'));
  const otherFacts = allFacts.filter((fact) => !fact.key.startsWith('workspace:'));
  const shownWorkspaces = maxWorkspaces !== undefined ? workspaceFacts.slice(0, maxWorkspaces) : workspaceFacts;
  const hiddenWorkspaceCount = workspaceFacts.length - shownWorkspaces.length;
  const rows = [...shownWorkspaces, ...otherFacts];
  if (!rows.length && hiddenWorkspaceCount <= 0) return null;
  return (
    <span className="git-delivery-cleanup-facts">
      {rows.map((fact) => (
        <span key={fact.key} className="git-delivery-cleanup-fact">
          <span className="git-delivery-cleanup-fact-name" data-mono={fact.mono || undefined} title={fact.repositoryName ? `${fact.repositoryName} · ${fact.label}` : fact.label}>
            {fact.label}
          </span>
          <span className="git-delivery-cleanup-fact-badge" data-tone={fact.danger ? 'danger' : 'warning'}>
            {fact.badge}
          </span>
        </span>
      ))}
      {hiddenWorkspaceCount > 0 ? (
        <span className="git-delivery-cleanup-fact">
          <span className="git-delivery-cleanup-fact-name">{zh ? `另有 ${hiddenWorkspaceCount} 个工作区` : `+${hiddenWorkspaceCount} more worktrees`}</span>
        </span>
      ) : null}
    </span>
  );
}

/** 根据交付步骤与确认载荷推导目标任务状态显示名。 */
export function resolveGitDeliveryTargetStatusLabel(run: GitDeliveryRun, step: GitDeliveryStep | undefined, zh: boolean): string | null {
  const statusId = step?.cleanupConfirmation?.targetStatus ?? run.input.settings.finalTaskStatus;
  if (!statusId) return null;
  return formatTaskManagementStatusLabel({ id: statusId, label: step?.cleanupConfirmation?.targetStatusLabel ?? null }, zh ? 'zh-CN' : 'en-US');
}

/** 两个入口共用失败阶段和脱敏后的具体原因。 */
function gitDeliveryStepErrorSummary(step: GitDeliveryStep, zh: boolean): string | undefined {
  if (step.state === 'attention' && !step.stopped && step.cleanupConfirmation) {
    const facts = buildWorktreeCleanupFacts(step.cleanupConfirmation, zh);
    if (facts.length) return facts.map((fact) => `${fact.label} · ${fact.badge}`).join(zh ? '；' : '; ');
    return zh ? '需要确认清理工作区。' : 'Worktree cleanup confirmation required.';
  }
  if (step.state === 'unknown') {
    if (step.action === 'push') {
      /** 连接错误由 Git 诊断确认，推送结果仍以远端核对为准。 */
      const diagnostic = `${step.message ?? ''}\n${describeUserFacingError(step.error ?? step.message, zh ? 'zh-CN' : 'en').details}`;
      if (diagnostic.includes('SSL_ERROR_SYSCALL')) {
        /** 诊断包含 GitHub 主机时才显示服务名。 */
        const github = diagnostic.includes('in connection to github.com:');
        return zh ? `${github ? '连接 GitHub 失败' : '连接远端仓库失败'}。点击「继续交付」核对推送结果。` : `Could not connect to ${github ? 'GitHub' : 'the remote repository'}. Select Continue delivery to verify the push.`;
      }
      return zh ? '推送结果待核对，点击「继续交付」检查远端分支。' : 'Push result unconfirmed. Select Continue delivery to check the remote branch.';
    }
    return zh ? '这一步的执行结果尚未确认。' : 'The outcome of this step is unconfirmed.';
  }
  if (step.state === 'attention' && step.mergeMode && !step.stopped) {
    /** 按原候选的方式提示续办，旧命令的错误仍可查看。 */
    const mode = gitDeliveryActionLabel('merge', zh, step.mergeMode);
    return zh ? (step.message ?? undefined) : `The existing integration uses ${mode}. Its changes are preserved. Start another task integration with ${mode} to continue.`;
  }
  if (!step.error && !step.message) return undefined;
  /** 生成阶段失败时，说明本次尚未进入 Git 提交。 */
  const reason = describeUserFacingError(step.error ?? step.message, zh ? 'zh-CN' : 'en').message;
  if (!step.commitMessageFailed) return reason;
  return zh ? `AI 生成提交说明失败 · ${reason}\nGit 提交尚未执行。` : `AI commit message generation failed · ${reason}\nGit commit has not run.`;
}

/** 发布报告按行记录阶段和原因，侧栏优先显示具体文件与诊断。 */
function describeGitDeliveryCommandFailure(step: GitDeliveryStep, zh: boolean) {
  const release = /^(发布失败|发布结果未确认)\n阶段：([^\n]+)\n原因：([\s\S]+?)(?=\n(?:影响|下一步|技术详情)：|$)/u.exec(redactUserFacingErrorDetails(step.message ?? ''));
  const reason = release?.[3]?.trim();
  const diagnostic = reason?.match(/^(.+?):(\d+):[ \t]+([^\n]+)$/mu);
  const file = diagnostic && `${diagnostic[1]!.split(/[/\\]/u).at(-1)}:${diagnostic[2]}`;
  return {
    title: step.state === 'unknown' ? (zh ? '命令结果待核对' : 'Command outcome unconfirmed') : release ? `${release[1]} · ${release[2]}` : zh ? '命令执行失败' : 'Command failed',
    reason: diagnostic?.[3] ?? reason ?? gitDeliveryStepErrorSummary(step, zh),
    file,
  };
}

/** 结果待核对时用业务状态作摘要，原始命令与连接错误留在完整说明中。 */
export function GitDeliveryStepError({ step, zh, mode, summary, commandRunLinked = false }: { step: GitDeliveryStep; zh: boolean; mode: GitDeliveryInput['mode']; summary?: string; commandRunLinked?: boolean }) {
  if (step.state === 'attention' && !step.stopped && step.cleanupConfirmation) {
    return <GitDeliveryCleanupFacts confirmation={step.cleanupConfirmation} zh={zh} />;
  }
  /** 首屏使用当前界面语言，详情保留真实错误链。 */
  const language = zh ? 'zh-CN' : 'en';
  const visibleSummary = summary ?? (step.state === 'unknown' || step.commitMessageFailed || step.mergeMode ? gitDeliveryStepErrorSummary(step, zh) : (step.message ?? undefined));
  const cause = step.error ?? step.message;
  if (!cause) return visibleSummary;
  /** 持久步骤已确认写入状态未知，底层连接错误不能覆盖这一事实。 */
  const error = step.state === 'unknown' ? { code: 'ZEUS_GIT_DELIVERY_OUTCOME_UNKNOWN', message: visibleSummary, details: describeUserFacingError(cause, language).details } : cause;
  if (step.action === 'command' && !step.stopped && (step.state === 'attention' || step.state === 'unknown')) {
    const failure = describeGitDeliveryCommandFailure(step, zh);
    return (
      <span className="git-delivery-command-error">
        <strong>{failure.title}</strong>
        {failure.file ? <code>{failure.file}</code> : null}
        {commandRunLinked ? <span className="git-delivery-command-error-reason">{failure.reason}</span> : <VisibleApplicationError error={error} summary={failure.reason} title={step.repositoryName} language={language} />}
      </span>
    );
  }
  return <VisibleApplicationError error={error} summary={visibleSummary} title={`${step.repositoryName} · ${gitDeliveryActionLabel(step.action, zh, step.mergeMode ?? mode)}`} language={language} />;
}

/** 两个入口显示同一已完成步数，等待和异常不虚增进度。 */
export function GitDeliveryProgress({ run, zh, showErrorSummaries = false }: { run: GitDeliveryRun; zh: boolean; showErrorSummaries?: boolean }) {
  /** 点击时间线命令时交给工作台原有的执行详情入口。 */
  const openCommandRun = useContext(GitDeliveryCommandRunContext);
  /** 待处理原因优先于其他仓库正在执行的步骤。 */
  const step = run.steps.find((item) => item.state === 'attention' || item.state === 'unknown') ?? run.steps.find((item) => item.state === 'running' || item.state === 'waiting') ?? run.steps.find((item) => item.state === 'pending');
  /** 进度以已成功的持久步骤为单位。 */
  const completed = run.steps.filter((item) => item.state === 'succeeded').length;
  /** 待核对与失败均停止活动动画，保留实际完成比例。 */
  const attention = run.state === 'attention' || step?.state === 'attention' || step?.state === 'unknown';
  /** 结果未知优先提示核对，明确停止时把步数标成已完成进度。 */
  const stopped = run.stopped && !run.stopping && step?.state !== 'unknown';
  const count = `${completed}/${run.steps.length}`;
  const countLabel = stopped ? (zh ? `已完成 ${count}` : `${count} completed`) : count;
  /** 当前动作与仓库名就近显示，任务收尾无需仓库前缀。 */
  const action = step ? gitDeliveryActionLabel(step.action, zh, step.mergeMode ?? run.input.mode) : '';
  /** 文案依据真实运行状态，不以进度条推测完成。 */
  const label = run.stopping
    ? zh
      ? '正在终止'
      : 'Stopping'
    : run.state === 'queued'
      ? zh
        ? '排队中'
        : 'Queued'
      : step?.state === 'unknown'
        ? zh
          ? '结果待核对'
          : 'Outcome unknown'
        : stopped
          ? zh
            ? '已终止'
            : 'Stopped'
          : attention
            ? zh
              ? '需要处理'
              : 'Needs attention'
            : run.state === 'succeeded'
              ? zh
                ? '已完成'
                : 'Completed'
              : step?.state === 'waiting'
                ? step.action === 'command'
                  ? zh
                    ? '命令运行中'
                    : 'Command running'
                  : zh
                    ? 'AI 处理中'
                    : 'AI running'
                : zh
                  ? '执行中'
                  : 'Running';
  /** 命令名称由步骤快照提供，多仓交付保留当前仓库名称。 */
  const detail = step?.repositoryName && step.action !== 'task_status' && step.action !== 'conversation_archive' ? `${action} · ${step.repositoryName}` : action;
  /** 时间线摘要向辅助技术提供实际完成数量和当前动作。 */
  const progressAttributes = {
    role: 'progressbar' as const,
    'aria-label': zh ? '代码交付进度' : 'Code delivery progress',
    'aria-valuemin': 0,
    'aria-valuemax': Math.max(1, run.steps.length),
    'aria-valuenow': completed,
    'aria-valuetext': [label, detail, countLabel].filter(Boolean).join(' · '),
  };
  /** 多仓 Git 动作汇总为一行，每个命令保留自己可点击的运行身份。 */
  const stepsByGroup = new Map<string, GitDeliveryStep[]>();
  for (const item of run.steps) {
    const key = item.action === 'command' ? item.id : item.action;
    const group = stepsByGroup.get(key);
    if (group) group.push(item);
    else stepsByGroup.set(key, [item]);
  }
  const groups = [...stepsByGroup].map(([key, steps]) => {
    const first = steps[0]!;
    const { action } = first;
    const current = steps.some((item) => item.id === step?.id);
    const commandRunId = action === 'command' ? first.commandRunId : undefined;
    /** 首个仓库的方式用于同方式汇总。 */
    const mode = first.mergeMode ?? run.input.mode;
    /** 混合方式的结果用通用合入标签，不把旧结果标成这次选择。 */
    const mixedModes = action === 'merge' && steps.some((item) => (item.mergeMode ?? run.input.mode) !== mode);
    const targetStatusLabel = action === 'task_status' && first.cleanupConfirmation && first.state === 'attention' && !first.stopped ? resolveGitDeliveryTargetStatusLabel(run, first, zh) : null;
    const baseLabel = action === 'command' ? `${gitDeliveryActionLabel(action, zh)} · ${first.repositoryName}` : current ? detail : mixedModes ? (zh ? '合入' : 'Integration') : gitDeliveryActionLabel(action, zh, mode);
    const label = targetStatusLabel ? `${baseLabel} → ${targetStatusLabel}` : baseLabel;
    /** 分组计数与总进度采用相同的成功状态口径。 */
    const completed = steps.filter((item) => item.state === 'succeeded').length;
    /** 异常优先于活动状态，部分完成不等同于整组完成。 */
    const state = steps.some((item) => item.state === 'unknown' || (item.state === 'attention' && !item.stopped))
      ? 'attention'
      : steps.some((item) => item.stopped)
        ? 'stopped'
        : completed === steps.length
          ? 'succeeded'
          : steps.some((item) => item.state === 'running' || item.state === 'waiting')
            ? 'running'
            : completed
              ? 'partial'
              : 'pending';
    /** 单仓主步骤的名称已在行首显示，多仓原因保留各自的仓库名。 */
    const errors = steps
      .filter((item) => item.state === 'attention' || item.state === 'unknown')
      .flatMap((item) => {
        const reason = gitDeliveryStepErrorSummary(item, zh);
        return reason ? [{ step: item, summary: steps.length > 1 || action !== step?.action ? `${item.repositoryName} · ${reason}` : reason }] : [];
      });
    const tooltip = !showErrorSummaries && action !== 'command' && errors.length ? errors.map((error) => error.summary).join('\n') : undefined;
    return { key, label, current, commandRunId, completed, total: steps.length, state, errors, tooltip };
  });
  return (
    <span className="git-delivery-progress" data-delivery-state={stopped ? 'stopped' : attention ? 'attention' : run.state} data-stopping={run.stopping || undefined}>
      <span className="git-delivery-progress-heading" {...progressAttributes}>
        <span className="git-delivery-progress-caption" title={[label, detail].filter(Boolean).join(' · ')}>
          <span>{label}</span>
        </span>
        <span className="git-delivery-progress-count">{countLabel}</span>
      </span>
      {groups.length > 0 ? (
        <span className="git-delivery-progress-steps" role="list" aria-label={zh ? '交付步骤' : 'Delivery steps'}>
          {groups.map((group) => (
            <span
              className="git-delivery-progress-step"
              role="listitem"
              data-step-state={group.state}
              aria-current={group.current && run.state !== 'queued' && !stopped ? 'step' : undefined}
              key={group.key}
              data-icon-tooltip={group.tooltip}
              tabIndex={group.tooltip ? 0 : undefined}
              title={group.errors.length ? undefined : `${group.label} · ${group.completed}/${group.total}`}
            >
              <span className="git-delivery-progress-step-marker" aria-hidden="true">
                {group.state === 'succeeded' ? (
                  <CheckIcon weight="bold" />
                ) : group.state === 'attention' ? (
                  <WarningCircleIcon />
                ) : group.state === 'stopped' ? (
                  <StopIcon weight="fill" />
                ) : group.state === 'running' ? (
                  <CircleNotchIcon className="git-delivery-progress-spinner" />
                ) : (
                  <span className="git-delivery-progress-step-dot" />
                )}
              </span>
              <span className="git-delivery-progress-step-body">
                {group.commandRunId && openCommandRun ? (
                  <Button
                    unstyled
                    className="git-delivery-command-link"
                    aria-haspopup="dialog"
                    aria-label={`${group.label} · ${zh ? '查看执行记录' : 'Open execution history'}`}
                    onClick={() => openCommandRun({ id: group.commandRunId!, projectId: run.projectId })}
                  >
                    <span>{group.label}</span>
                    <ArrowRightIcon aria-hidden="true" />
                  </Button>
                ) : (
                  group.label
                )}
                {showErrorSummaries
                  ? group.errors.map(({ step, summary }) => (
                      <span key={step.id} className="git-delivery-progress-step-error">
                        {step.state === 'attention' && !step.stopped && step.cleanupConfirmation ? (
                          <GitDeliveryCleanupFacts confirmation={step.cleanupConfirmation} zh={zh} maxWorkspaces={2} />
                        ) : step.state === 'unknown' || step.action === 'command' ? (
                          <GitDeliveryStepError step={step} zh={zh} mode={run.input.mode} summary={summary} commandRunLinked={Boolean(group.commandRunId && openCommandRun)} />
                        ) : (
                          summary
                        )}
                      </span>
                    ))
                  : null}
              </span>
              {group.total > 1 ? (
                <span className="git-delivery-progress-step-count">
                  {group.completed}/{group.total}
                </span>
              ) : null}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}

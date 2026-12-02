import { useRef, useState } from 'react';
import { formatTaskManagementStatusLabel, type GitDeliveryRun, type TaskManagementStatusDefinition } from '@zeus/shared';
import type { DashboardClient } from '../apiClient.js';
import { Button } from '../ui/Button.js';
import { VisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { WorktreeCleanupConfirmDialog } from '../ui/WorktreeCleanupConfirmDialog.js';
import { resolveGitDeliveryTargetStatusLabel } from './GitDeliveryProgress.js';

/** 卡片和交付窗口复用同一共享清理弹窗，继续操作不能绕过工作树删除确认。 */
export function GitDeliveryCleanupConfirmation(props: {
  run: GitDeliveryRun;
  statuses?: readonly TaskManagementStatusDefinition[];
  zh: boolean;
  busy: boolean;
  error: unknown;
  onClose(): void;
  onConfirm(): void | Promise<void>;
}) {
  const step = props.run.steps.find((item) => item.state === 'attention' && item.cleanupConfirmation) ?? props.run.steps.find((item) => item.cleanupConfirmation);
  const statusId = step?.cleanupConfirmation?.targetStatus ?? props.run.input.settings.finalTaskStatus;
  const matchedStatus = statusId ? props.statuses?.find((status) => status.id === statusId) : undefined;
  const statusLabel = matchedStatus
    ? formatTaskManagementStatusLabel(matchedStatus, props.zh ? 'zh-CN' : 'en-US')
    : (resolveGitDeliveryTargetStatusLabel(props.run, step, props.zh) ?? undefined);
  return (
    <WorktreeCleanupConfirmDialog
      statusLabel={step?.action === 'conversation_archive' ? undefined : statusLabel}
      archiveConversation={step?.action === 'conversation_archive'}
      details={step?.cleanupConfirmation}
      zh={props.zh}
      busy={props.busy}
      error={props.error}
      onClose={props.onClose}
      onConfirm={props.onConfirm}
    />
  );
}

/** 两个入口共用终止和继续，后端接纳后立即更新原交付记录。 */
export function GitDeliveryRunActions(props: {
  client: Pick<DashboardClient, 'stopGitDeliveryRun' | 'resumeGitDeliveryRun'>;
  run: GitDeliveryRun;
  zh: boolean;
  disabled?: boolean;
  /** 完整交付窗口保留冲突页共用的继续与确认状态。 */
  onResume?: (run: GitDeliveryRun) => Promise<void>;
  onUpdated?: (run: GitDeliveryRun) => void | Promise<void>;
}) {
  /** 同一帧连续点击也只能提交一个控制请求。 */
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const cleanupStep = props.run.steps.find((step) => step.state === 'attention' && step.cleanupConfirmation);
  const onlyCleanupAttention = Boolean(cleanupStep) && props.run.steps.every((step) => step.id === cleanupStep!.id || (step.state !== 'attention' && step.state !== 'unknown'));
  const resumeLabel = onlyCleanupAttention
    ? cleanupStep!.action === 'conversation_archive'
      ? props.zh
        ? '清理并归档'
        : 'Clean & archive'
      : (cleanupStep!.cleanupConfirmation?.targetStatus ?? props.run.input.settings.finalTaskStatus) === 'completed'
        ? props.zh
          ? '清理并完成'
          : 'Clean & finish'
        : props.zh
          ? '清理并更新'
          : 'Clean & update'
    : props.zh
      ? '继续交付'
      : 'Continue delivery';
  /** 继续只作用于当前运行，后端核对最新身份并重新排队。 */
  async function control(action: 'stop' | 'resume', confirm = false): Promise<void> {
    if (pending.current || props.disabled || props.run.stopping) return;
    if (action === 'resume' && !props.onResume && !confirm && cleanupStep) {
      setConfirmCleanup(true);
      return;
    }
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (action === 'resume' && props.onResume) await props.onResume(props.run);
      else {
        const run =
          action === 'stop' ? await props.client.stopGitDeliveryRun(props.run.projectId, props.run.id) : await props.client.resumeGitDeliveryRun(props.run.projectId, props.run.id, confirm ? { confirmWorktreeCleanup: true } : undefined);
        await props.onUpdated?.(run);
      }
      setConfirmCleanup(false);
    } catch (cause) {
      setError(cause);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  if (props.run.state === 'succeeded') return null;
  return (
    <div className="git-delivery-run-actions">
      {props.run.stopping || !props.run.stopped ? (
        <Button size="compact" disabled={busy || props.disabled || props.run.stopping} onClick={() => control('stop')}>
          {props.run.stopping ? (props.zh ? '正在终止…' : 'Stopping…') : props.zh ? '终止' : 'Stop'}
        </Button>
      ) : null}
      {props.run.state === 'attention' && !props.run.stopping ? (
        <Button size="compact" disabled={busy || props.disabled} onClick={() => control('resume')}>
          {resumeLabel}
        </Button>
      ) : null}
      {error ? (
        <span role="alert">
          <VisibleApplicationError error={error} language={props.zh ? 'zh-CN' : 'en'} />
        </span>
      ) : null}
      {confirmCleanup ? <GitDeliveryCleanupConfirmation run={props.run} zh={props.zh} busy={busy} error={error} onClose={() => setConfirmCleanup(false)} onConfirm={() => control('resume', true)} /> : null}
    </div>
  );
}

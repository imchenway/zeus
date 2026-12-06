import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  AutomationDefinitionSnapshot,
  AutomationRevisionRecord,
  AutomationRunRecord,
  AutomationRunRepository,
  AutomationTaskRecord,
  AutomationTaskRepository,
  ConversationRepository,
  ConversationSubmissionRepository,
  ZeusProjectRecord,
} from '@zeus/storage';
import { automationEventStatusId, localParts, parseAutomationOnceAt, parseAutomationWeekdays, zonedLocalToUtc } from '@zeus/shared';

export interface AutomationDispatchResult {
  conversationId: string;
  submissionId: string;
}

export interface AutomationSchedulerOptions {
  /** 每轮结果持久化后补齐逐会话通知；漏事件和重启均可收敛。 */
  synchronizeNotifications?(): void;
  /** 按原规则修订或原事件序号解释退役项目状态，不扩大多项目筛选范围。 */
  resolveLegacyTaskStatus?(projectId: string, statusId: string, source: { revisionId: string } | { eventSequence: number }): string;
  tasks: AutomationTaskRepository;
  runs: AutomationRunRepository;
  conversations: ConversationRepository;
  submissions: ConversationSubmissionRepository;
  getProject(projectId: string): ZeusProjectRecord | undefined;
  /** 无项目运行按需创建 Zeus 托管的临时会话工作区。 */
  ensureTemporaryWorkspace(runId: string): ZeusProjectRecord;
  /** 一次派发接收整组冻结项目，只能产生一个会话。 */
  dispatch(input: { run: AutomationRunRecord; snapshot: AutomationDefinitionSnapshot; project: ZeusProjectRecord; projects: ZeusProjectRecord[] }): Promise<AutomationDispatchResult>;
  save(): Promise<void>;
  now(): string;
  publish(type: string, payload: Record<string, unknown>): void;
}

export interface AutomationScheduler {
  kick(): void;
  close(): Promise<void>;
}

const interactionConversationStages = new Set(['waiting_user', 'waiting_approval', 'paused', 'archived']);
/** 读取系统原生电源状态，不改变休眠设置或唤醒显示器。 */
const readSystemPowerState = promisify(execFile);

/** macOS 维护唤醒和睡眠切换期间保留原队列，避免短暂联网耗尽 Provider 重试。 */
async function systemReadyForAutomationDispatch(): Promise<boolean> {
  if (process.platform !== 'darwin') return true;
  try {
    /** pmset 的能力行区分正常唤醒与仅提供 CPU、网络的 DarkWake。 */
    const { stdout } = await readSystemPowerState('/usr/bin/pmset', ['-g', 'systemstate'], { timeout: 2_000, maxBuffer: 16_384 });
    /** 仅在系统明确报告过渡状态或缺少正常唤醒能力时延后；未知输出不改变既有行为。 */
    const capabilities = /^Current System Capabilities are:([^\r\n]*)/mu.exec(stdout)?.[1];
    return !/^(?:Current Power State|Desired State):\s*[0-3]\s*$/mu.test(stdout) && (capabilities === undefined || /\bGraphics\b/u.test(capabilities));
  } catch (error) {
    console.warn('Zeus 自动化未能读取 macOS 电源状态，沿用现有派发流程。', error);
    return true;
  }
}

export function createAutomationScheduler(options: AutomationSchedulerOptions): AutomationScheduler {
  let timer: ReturnType<typeof setInterval> | undefined;
  let tickPromise: Promise<void> | null = null;
  let closed = false;
  let recovered = false;
  /** 本次启动之前错过的时间点只推进排程，不补发历史工作。 */
  const startedAt = options.now();

  async function tick(): Promise<void> {
    if (!recovered) {
      recoverInterruptedDispatches();
      reconcileRruleSchedules();
      await options.save();
      recovered = true;
    }
    const now = options.now();
    /** 在接纳和派发前检查活动规则，包括没有缓存时间的旧每周排程。 */
    const activeTasks = options.tasks.list().filter((task) => task.status === 'active');
    for (const task of activeTasks) {
      if (task.triggerKind !== 'weekly') continue;
      try {
        parseAutomationWeekdays(task.triggerConfig.weekdays);
      } catch (error) {
        pauseInvalidSchedule(task, error);
      }
    }
    acceptDue(now);
    acceptEvents(activeTasks);
    options.runs.cancelDeletedQueuedRuns();
    reconcileRunning();
    /** 未完成逐目标派发的原运行优先恢复，不能让排队运行越过它。 */
    for (const candidate of [...options.runs.listInFlight().filter((run) => run.status === 'dispatching'), ...options.runs.listDispatchable(8)]) {
      if (!(await systemReadyForAutomationDispatch())) break;
      await dispatch(candidate);
    }
    await options.save();
    options.synchronizeNotifications?.();
  }

  /** 按原事件的前后状态与来源接纳，不从处理时的任务状态重新推断。 */
  function acceptEvents(activeTasks: AutomationTaskRecord[]): void {
    for (const task of activeTasks) {
      if (task.triggerKind !== 'event') continue;
      /** 条件来源固定到实际作者修订，状态、游标等后续更新时间不能替代。 */
      const revision = options.tasks.getRevision(task.currentRevisionId);
      if (!revision) continue;
      for (const target of options.tasks.listTargets(task.id).filter((entry) => entry.enabled)) {
        const events = task.triggerConfig.eventKinds?.includes('code_changed')
          ? options.tasks.listCodeTriggerEvents(target.projectId, task.eventCursors[target.projectId] ?? 0)
          : options.tasks.listTriggerEvents(target.projectId, task.eventCursors[target.projectId] ?? 0);
        for (const event of events) {
          options.tasks.consumeEvent(task.id, target.projectId, event.sequence, () => {
            /** 项目流程自身生成的任务事件不会反向触发新的自动化。 */
            const source = event.payload.source;
            if (event.eventType === 'task.management_status.migrated' || event.payload.suppressAutomation === true || ['automation', 'task_push'].includes(String(source))) return;
            /** 旧规则与界面均允许使用业务触发名称。 */
            const kinds = task.triggerConfig.eventKinds ?? [];
            const aliases: Record<string, string[]> = {
              task_created: ['task.created'],
              task_updated: ['task.updated', 'task.tags.updated', 'task.relationships.updated'],
              task_status_changed: ['task.status.changed', 'task.management_status.changed'],
            };
            if (kinds.length > 0 && !kinds.some((kind) => kind === event.eventType || aliases[kind]?.includes(event.eventType))) return;
            /** 原事件与原规则分别投影；新全局事件、后来保存的规则不再套旧映射。 */
            const resolveEventStatus = (statusId: string | null): string | null => (statusId ? (options.resolveLegacyTaskStatus?.(target.projectId, statusId, { eventSequence: event.sequence }) ?? statusId) : null);
            const before = resolveEventStatus(automationEventStatusId(event.payload, true));
            const after = resolveEventStatus(automationEventStatusId(event.payload, false));
            /** 原作者修订在本项目要求的发生前状态。 */
            const expectedBefore = resolveRevisionTaskStatus(revision, target.projectId, task.triggerConfig.beforeStatusId);
            /** 原作者修订在本项目要求的发生后状态。 */
            const expectedAfter = resolveRevisionTaskStatus(revision, target.projectId, task.triggerConfig.afterStatusId);
            if (expectedBefore && before !== expectedBefore) return;
            if (expectedAfter && after !== expectedAfter) return;
            options.runs.enqueue({ automationId: task.id, projectIds: [target.projectId], triggerKind: 'event', triggerIdentity: event.identity, scheduledAt: event.occurredAt, sourceEvent: event });
          });
        }
      }
    }
  }

  /** 同名旧状态按规则修订和当前目标项目解析，不能合并其他项目映射。 */
  function resolveRevisionTaskStatus(revision: AutomationRevisionRecord, projectId: string, statusId: string | undefined): string | undefined {
    return statusId ? (options.resolveLegacyTaskStatus?.(projectId, statusId, { revisionId: revision.id }) ?? statusId) : undefined;
  }

  /** 重算旧 RRULE 缓存，截止或周期修正必须在首次接纳之前生效。 */
  function reconcileRruleSchedules(): void {
    /** 启动时刻本身仍可触发；更早的计划时间遵循不补跑规则。 */
    const beforeStartup = new Date(new Date(startedAt).getTime() - 1);
    // 启动时只推进活动规则；暂停规则在显式恢复时重新计算。
    for (const task of options.tasks.list().filter((entry) => entry.status === 'active' && entry.triggerKind === 'rrule')) {
      try {
        options.tasks.setNextRun(task.id, computeNextRun(task, beforeStartup));
      } catch (error) {
        pauseInvalidSchedule(task, error);
      }
    }
  }

  /** 配置错误只暂停对应规则，不接纳工作，也不阻断其他自动化。 */
  function pauseInvalidSchedule(task: AutomationTaskRecord, error: unknown): void {
    options.tasks.setStatus(task.id, 'paused');
    options.tasks.setNextRun(task.id, null);
    options.publish('automation.schedule.failed', { automationId: task.id, code: errorCode(error), message: error instanceof Error ? error.message : String(error) });
  }

  /** 在接纳前计算后继时间，避免非法配置先产生运行再中断调度。 */
  function acceptDue(now: string): void {
    for (const task of options.tasks.listDue(now)) {
      /** 后继时间为空表示本次之后已无有效计划。 */
      let nextRunAt: string | null;
      try {
        nextRunAt = computeNextRun(task, new Date(now));
      } catch (error) {
        pauseInvalidSchedule(task, error);
        continue;
      }
      if (task.nextRunAt && task.nextRunAt < startedAt) {
        options.tasks.setNextRun(task.id, nextRunAt);
        options.publish('automation.schedule.skipped', { automationId: task.id, scheduledAt: task.nextRunAt, reason: '启动前已错过的时间点不补跑' });
        continue;
      }
      /** 定时触发同样把全部启用项目冻结到一条运行。 */
      const projectIds = options.tasks
        .listTargets(task.id)
        .filter((entry) => entry.enabled)
        .map((entry) => entry.projectId);
      const scheduledAt = task.nextRunAt ?? now;
      /** 无项目定时触发必须先建立回执外键所需的托管工作区。 */
      const projectId = projectIds[0] ?? options.ensureTemporaryWorkspace(`schedule:${task.id}:${scheduledAt}`).id;
      options.runs.enqueue({
        automationId: task.id,
        projectIds,
        projectId,
        triggerKind: task.triggerKind,
        triggerIdentity: `schedule:${scheduledAt}`,
        scheduledAt,
      });
      options.tasks.setNextRun(task.id, nextRunAt, now);
    }
  }

  /** 启动时对账派发中断的运行，已接纳会话继续跟踪，未确认的暂停等待核对。 */
  function recoverInterruptedDispatches(): void {
    for (const run of options.runs.listInFlight()) {
      if (run.status !== 'dispatching') continue;
      const accepted = options.runs.findAcceptedSubmission(run);
      if (accepted) options.runs.markRunning(run.id, accepted.conversationId, accepted.submissionId);
      else markOutcomeUnknown(run, '进程在提交期间退出，尚未找到接收回执。请检查会话后再恢复自动化。');
    }
  }

  function markOutcomeUnknown(run: AutomationRunRecord, message: string): void {
    if (run.status === 'outcome_unknown') return;
    if (options.tasks.getById(run.automationId)) options.tasks.setStatus(run.automationId, 'paused');
    options.runs.setTerminal(run.id, 'outcome_unknown', 'ZEUS_AUTOMATION_DISPATCH_OUTCOME_UNKNOWN', message);
    options.publish('automation.run.terminal', { automationId: run.automationId, runId: run.id, projectId: run.projectId, status: 'outcome_unknown', unread: true });
  }

  function reconcileRunning(): void {
    for (const run of options.runs.listInFlight()) {
      if (run.status === 'dispatching' && !options.tasks.getById(run.automationId)) {
        const accepted = options.runs.findAcceptedSubmission(run);
        if (accepted) options.runs.markRunning(run.id, accepted.conversationId, accepted.submissionId);
        else settle(run, 'cancelled', 'ZEUS_AUTOMATION_DELETED', '自动化已删除，尚未接纳的运行已取消。');
        continue;
      }
      if (run.status !== 'running' || !run.conversationId) continue;
      const conversation = options.conversations.getById(run.conversationId);
      if (!conversation) {
        markOutcomeUnknown(run, '运行关联的会话已不可用，请检查实际执行结果后再恢复自动化。');
        continue;
      }
      const submission = run.submissionId ? options.submissions.getById(run.submissionId) : undefined;
      if (!submission) {
        markOutcomeUnknown(run, '运行关联的提交已不可用，请检查实际执行结果后再恢复自动化。');
        continue;
      }
      // 原会话可能同时存在其他轮次，不能用整条会话的完成态替代本次提交结果。
      if (submission.status === 'completed' || submission.status === 'resolved') settle(run, 'succeeded');
      else if (submission.status === 'failed') settle(run, 'failed', 'ZEUS_AUTOMATION_DISPATCH_PROVIDER_FAILED', '模型运行失败。');
      else if (['cancelled', 'deleted', 'paused'].includes(submission.status) || (submission.status === 'active' && interactionConversationStages.has(conversation.stage))) {
        settle(run, 'blocked', 'ZEUS_AUTOMATION_DISPATCH_INTERACTION_REQUIRED', '自动化运行需要用户处理审批、问题或恢复边界。');
      }
    }
  }

  /** 耐久记录准确终态，再发布收件箱变化并由仓储释放串行队列。 */
  function settle(run: AutomationRunRecord, status: 'succeeded' | 'failed' | 'blocked' | 'cancelled', errorCode: string | null = null, errorMessage: string | null = null): void {
    const updated = options.runs.setTerminal(run.id, status, errorCode, errorMessage);
    options.publish('automation.run.terminal', { automationId: updated.automationId, runId: updated.id, projectId: updated.projectId, status: updated.status, unread: true });
  }

  /** 按冻结修订直接派发单条普通会话，异常时先核对幂等回执避免重复创建。 */
  async function dispatch(candidate: AutomationRunRecord): Promise<void> {
    const running = candidate.status === 'dispatching' ? options.runs.getById(candidate.id) : options.runs.markDispatching(candidate.id);
    if (!running || options.tasks.getById(running.automationId)?.status !== 'active') return;
    const revision = options.tasks.getRevision(running.automationRevisionId);
    if (!revision) {
      settle(running, 'blocked', 'ZEUS_AUTOMATION_CONFIG_TARGET_UNAVAILABLE', '运行修订已不可用。');
      return;
    }
    const alreadyAccepted = options.runs.findAcceptedSubmission(running);
    if (alreadyAccepted) {
      options.runs.markRunning(running.id, alreadyAccepted.conversationId, alreadyAccepted.submissionId);
      await options.save();
      return;
    }
    try {
      options.runs.assertDailyTokenBudget(running.automationId, options.now());
      assertFullAccessGrant(running, revision);
      const projects: ZeusProjectRecord[] = [];
      for (const projectId of running.projectIds) {
        const project = options.getProject(projectId);
        if (!project) throw new Error('ZEUS_AUTOMATION_CONFIG_TARGET_UNAVAILABLE: 目标项目已不可用。');
        projects.push(project);
      }
      const anchor = projects[0] ?? options.ensureTemporaryWorkspace(running.id);
      const accepted = await options.dispatch({ run: running, snapshot: revision.snapshot, project: anchor, projects });
      const updated = options.runs.markRunning(running.id, accepted.conversationId, accepted.submissionId);
      await options.save();
      options.publish('automation.run.started', { automationId: updated.automationId, runId: updated.id, conversationId: updated.conversationId, submissionId: updated.submissionId });
    } catch (error) {
      const accepted = options.runs.findAcceptedSubmission(running);
      if (accepted) {
        options.runs.markRunning(running.id, accepted.conversationId, accepted.submissionId);
        await options.save();
        return;
      }
      const code = errorCode(error);
      const message = error instanceof Error ? error.message : String(error);
      const terminalStatus =
        code.startsWith('ZEUS_AUTOMATION_CONFIG_') || code.startsWith('ZEUS_AUTOMATION_PERMISSION_') || code.startsWith('ZEUS_AUTOMATION_BUDGET_') ? 'blocked' : 'failed';
      settle(running, terminalStatus, code, message);
      await options.save();
    }
  }

  /** 逐次接纳核对冻结修订授权，撤销与配置变化立即阻止尚未派发的目标。 */
  function assertFullAccessGrant(run: AutomationRunRecord, revision: AutomationRevisionRecord): void {
    if (revision.snapshot.permissionMode === 'full-access' && !options.tasks.hasFullAccessGrant(run.automationId, revision.revision)) {
      throw new Error('ZEUS_AUTOMATION_PERMISSION_GRANT_REQUIRED: 原运行修订的完全访问授权已失效，请保存并授权新修订后重新运行。');
    }
  }

  function kick(): void {
    if (closed || tickPromise) return;
    tickPromise = tick()
      .catch((error) => options.publish('automation.scheduler.failed', { message: error instanceof Error ? error.message : String(error) }))
      .finally(() => {
        tickPromise = null;
      });
  }

  timer = setInterval(kick, 10_000);
  timer.unref?.();
  kick();

  return {
    kick,
    async close() {
      closed = true;
      if (timer) clearInterval(timer);
      timer = undefined;
      await tickPromise;
    },
  };
}

function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const match = /\b(ZEUS_[A-Z0-9_]+)\b/u.exec(message);
  return match?.[1] ?? 'ZEUS_AUTOMATION_DISPATCH_FAILED';
}

/** 返回严格晚于查询时刻的计划时间；规则已结束时返回空值。 */
export function computeNextRun(task: AutomationTaskRecord, from: Date): string | null {
  if (task.triggerKind === 'manual' || task.triggerKind === 'event') return null;
  if (task.triggerKind === 'once') {
    /** 无效配置必须报错；空排程只表示有效的一次性时间已经结束。 */
    const at = parseAutomationOnceAt(task.triggerConfig.at);
    return at > from ? at.toISOString() : null;
  }
  if (task.triggerKind === 'interval') {
    const minutes = Number(task.triggerConfig.everyMinutes ?? 60);
    if (!Number.isFinite(minutes) || minutes < 1) throw new Error('ZEUS_AUTOMATION_CONFIG_INTERVAL_INVALID: 间隔必须至少一分钟。');
    return new Date(from.getTime() + Math.trunc(minutes) * 60_000).toISOString();
  }
  if (task.triggerKind === 'rrule') return nextRrule(task, from);
  const parts = localParts(from, task.timezone);
  const [hour, minute] = parseLocalTime(task.triggerConfig.localTime ?? '09:00');
  if (task.triggerKind === 'daily' || task.triggerKind === 'weekly') {
    /** 周日对应 0，未配置执行日的规则无法生成计划。 */
    const allowed = task.triggerKind === 'weekly' ? new Set(parseAutomationWeekdays(task.triggerConfig.weekdays)) : null;
    for (let dayOffset = 0; dayOffset <= 8; dayOffset += 1) {
      const localDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + dayOffset, hour, minute));
      if (allowed && !allowed.has(localDate.getUTCDay())) continue;
      const candidate = zonedLocalToUtc(localDate, task.timezone);
      if (candidate > from) return candidate.toISOString();
    }
    return null;
  }
  return null;
}

/** 已校验的规则只包含当前排程支持的字段，时间上限为包含边界的 UTC 毫秒。 */
interface ParsedAutomationRrule {
  /** 重复周期的单位。 */
  frequency: 'MINUTELY' | 'HOURLY' | 'DAILY' | 'WEEKLY';
  /** 相邻活动周期之间的单位数，至少为一。 */
  interval: number;
  /** 日周规则的本地小时列表，按升序排列。 */
  hours: number[];
  /** 日周规则的本地分钟列表，按升序排列。 */
  minutes: number[];
  /** 星期筛选，零表示星期日；空值表示采用对应频率的默认规则。 */
  weekdays: number[] | null;
  /** 每周起始星期，默认星期一。 */
  weekStart: number;
  /** 截止时刻，单位为 UTC 毫秒；空值表示没有截止时间。 */
  until: number | null;
}

/** RRULE 星期缩写与 JavaScript 星期编号的对应关系。 */
const rruleWeekdays = new Map<string, number>([
  ['SU', 0],
  ['MO', 1],
  ['TU', 2],
  ['WE', 3],
  ['TH', 4],
  ['FR', 5],
  ['SA', 6],
]);
/** 当前可完整解释的字段；其余字段必须明确拒绝。 */
const rruleFields = new Set(['FREQ', 'INTERVAL', 'BYHOUR', 'BYMINUTE', 'BYDAY', 'WKST', 'UNTIL']);
/** 日历日期用 UTC 表示以计算天数，避免把夏令时的一天当成固定实时时长。 */
const calendarDayMilliseconds = 86_400_000;
/** RRULE 四位年份所能表示的最后一个日历日期。 */
const lastRruleCalendarDay = Date.UTC(9999, 11, 31);

/** 解析整数列表，不截断非法尾部，也不把越界时间滚动到其他日期。 */
function parseRruleNumbers(value: string, field: string, maximum: number): number[] {
  /** 每个列表项都必须是完整十进制非负整数。 */
  const numbers = value.split(',').map((entry) => {
    /** 转换后仍需核对原文，防止空串或科学计数法被接受。 */
    const number = Number(entry);
    if (!/^\d+$/u.test(entry) || !Number.isInteger(number) || number < 0 || number > maximum) throw new Error(`ZEUS_AUTOMATION_CONFIG_RRULE_INVALID: ${field} 必须是 0 至 ${maximum} 的整数列表。`);
    return number;
  });
  return [...new Set(numbers)].sort((left, right) => left - right);
}

/** 带 IANA 时区的计划仅接收 UTC 截止时刻，防止宿主时区改变边界。 */
function parseRruleUntil(value: string | undefined): number | null {
  if (value === undefined) return null;
  if (!/^\d{8}T\d{6}Z$/u.test(value)) throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_UNTIL_INVALID: UNTIL 必须为 YYYYMMDDTHHMMSSZ 格式的 UTC 时间。');
  /** 显式 UTC 格式供日期解析，随后回写比对以拒绝不存在的日期。 */
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}.000Z`;
  /** 截止时刻，单位为 UTC 毫秒。 */
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== iso) throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_UNTIL_INVALID: UNTIL 必须是有效的 UTC 日期和时间。');
  return timestamp;
}

/** 统一校验规则语法和支持范围，禁止默默忽略未知或重复字段。 */
function parseAutomationRrule(value: string | undefined): ParsedAutomationRrule {
  if (typeof value !== 'string' || !value.trim()) throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_REQUIRED: 高级调度必须提供 RRULE。');
  /** 可选前缀不参与规则字段解析。 */
  const source = value.trim().replace(/^RRULE:/iu, '');
  /** 字段名统一为大写，映射保留重复检查所需的存在性。 */
  const values = new Map<string, string>();
  // 每段必须恰好包含一个非空字段和值。
  for (const part of source.split(';')) {
    /** 字段允许等号两侧空白，不允许多行日历内容。 */
    const match = /^([A-Z]+)\s*=\s*([^=\s]+)$/u.exec(part.trim().toUpperCase());
    if (!match) throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_INVALID: RRULE 必须由分号分隔的字段和值组成。');
    /** 当前字段身份和值。 */
    const [, key, entry] = match;
    if (!rruleFields.has(key)) throw new Error(`ZEUS_AUTOMATION_CONFIG_RRULE_UNSUPPORTED: 不支持 RRULE 字段 ${key}。`);
    if (values.has(key)) throw new Error(`ZEUS_AUTOMATION_CONFIG_RRULE_INVALID: RRULE 字段 ${key} 不能重复。`);
    values.set(key, entry);
  }
  /** 当前只支持四种既有重复单位。 */
  const frequency = values.get('FREQ');
  if (frequency !== 'MINUTELY' && frequency !== 'HOURLY' && frequency !== 'DAILY' && frequency !== 'WEEKLY') throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_UNSUPPORTED: 当前支持 MINUTELY、HOURLY、DAILY 和 WEEKLY。');
  /** INTERVAL 沿用 RFC 整数上限，不截断小数或非法尾部。 */
  const intervalSource = values.get('INTERVAL') ?? '1';
  /** 相邻活动周期的单位数。 */
  const interval = Number(intervalSource);
  if (!/^\d+$/u.test(intervalSource) || !Number.isInteger(interval) || interval < 1 || interval > 2_147_483_647) throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_INVALID: INTERVAL 必须是 1 至 2147483647 的整数。');
  if ((frequency === 'MINUTELY' || frequency === 'HOURLY') && ['BYHOUR', 'BYMINUTE', 'BYDAY', 'WKST'].some((field) => values.has(field)))
    throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_UNSUPPORTED: 分钟和小时规则仅支持 FREQ、INTERVAL、UNTIL。');
  if (frequency !== 'WEEKLY' && values.has('WKST')) throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_UNSUPPORTED: WKST 仅用于每周规则。');
  /** 星期列表中任一无效项都会拒绝整条规则。 */
  const weekdays = values.has('BYDAY')
    ? values
        .get('BYDAY')!
        .split(',')
        .map((day) => {
          /** 已登记的星期编号，零也是有效值。 */
          const weekday = rruleWeekdays.get(day);
          if (weekday === undefined) throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_INVALID: BYDAY 必须是 MO、TU、WE、TH、FR、SA、SU 的列表。');
          return weekday;
        })
    : null;
  /** 默认以星期一划分活动周。 */
  const weekStart = rruleWeekdays.get(values.get('WKST') ?? 'MO');
  if (weekStart === undefined) throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_INVALID: WKST 必须是有效的星期缩写。');
  return {
    frequency,
    interval,
    hours: parseRruleNumbers(values.get('BYHOUR') ?? '9', 'BYHOUR', 23),
    minutes: parseRruleNumbers(values.get('BYMINUTE') ?? '0', 'BYMINUTE', 59),
    weekdays,
    weekStart,
    until: parseRruleUntil(values.get('UNTIL')),
  };
}

/** 用不可变的创建时间确定周期相位，查询时刻只限定搜索下界。 */
function nextRrule(task: AutomationTaskRecord, from: Date): string | null {
  /** 先校验完整规则，即使已截止也不能掩盖错误配置。 */
  const rule = parseAutomationRrule(task.triggerConfig.rrule);
  /** RRULE 以秒为时间精度，创建时间的小数毫秒不参与周期。 */
  const anchor = new Date(Math.floor(Date.parse(task.createdAt) / 1000) * 1000);
  if (!Number.isFinite(anchor.getTime()) || !Number.isFinite(from.getTime())) throw new Error('ZEUS_AUTOMATION_CONFIG_RRULE_ANCHOR_INVALID: 周期基点和查询时间必须有效。');
  if (rule.until !== null && from.getTime() >= rule.until) return null;
  if (rule.frequency === 'MINUTELY' || rule.frequency === 'HOURLY') {
    /** 高频规则按实际经过时长推进，单位为毫秒。 */
    const duration = rule.interval * (rule.frequency === 'MINUTELY' ? 60_000 : 3_600_000);
    /** 直接跳到查询时刻之后的周期，避免枚举历史发生次数。 */
    const step = Math.max(0, Math.floor((from.getTime() - anchor.getTime()) / duration) + 1);
    /** 与创建基点对齐的下一次绝对时刻。 */
    const candidate = new Date(anchor.getTime() + step * duration);
    return Number.isFinite(candidate.getTime()) && candidate.getUTCFullYear() <= 9999 && (rule.until === null || candidate.getTime() <= rule.until) ? candidate.toISOString() : null;
  }
  /** 周期基点在规则时区中的日期。 */
  const anchorParts = localParts(anchor, task.timezone);
  /** 查询下界在同一时区中的日期。 */
  const fromParts = localParts(from, task.timezone);
  /** 本地日历日期以 UTC 零点编码，单位为毫秒。 */
  const anchorDay = Date.UTC(anchorParts.year, anchorParts.month - 1, anchorParts.day);
  /** 搜索开始日期，不用真实经过的毫秒数推断跨日。 */
  const fromDay = Date.UTC(fromParts.year, fromParts.month - 1, fromParts.day);
  /** 周规则未给定 BYDAY 时沿用创建日期的星期。 */
  const anchorWeekday = new Date(anchorDay).getUTCDay();
  /** 当前周期是否以自然周划分。 */
  const weekly = rule.frequency === 'WEEKLY';
  /** 周期第一天的本地日历日期。 */
  const firstPeriod = weekly ? anchorDay - ((anchorWeekday - rule.weekStart + 7) % 7) * calendarDayMilliseconds : anchorDay;
  /** 相邻活动周期的日历跨度，单位为毫秒。 */
  const period = rule.interval * (weekly ? 7 : 1) * calendarDayMilliseconds;
  /** 周内候选日按 WKST 排序，日规则每个周期只有起始日。 */
  const dayOffsets = weekly ? [...new Set((rule.weekdays ?? [anchorWeekday]).map((weekday) => (weekday - rule.weekStart + 7) % 7))].sort((left, right) => left - right) : [0];
  // 日周期的星期相位最多七次重复即可遍历，提前排除永远不匹配的组合。
  if (!weekly && rule.weekdays && !Array.from({ length: 7 }, (_, index) => (anchorWeekday + index * (rule.interval % 7)) % 7).some((weekday) => rule.weekdays!.includes(weekday))) return null;
  /** 截止日期也按规则时区限定搜索，避免无结果时继续扫描。 */
  const untilParts = rule.until === null ? null : localParts(new Date(rule.until), task.timezone);
  /** 四位年份和可选截止日期共同限定最后搜索日。 */
  const lastDay = untilParts ? Math.min(lastRruleCalendarDay, Date.UTC(untilParts.year, untilParts.month - 1, untilParts.day)) : lastRruleCalendarDay;
  // 直接定位查询所在周期；超出日期范围即结束，不使用任意天数的搜索截断。
  for (let periodStart = firstPeriod + Math.max(0, Math.floor((fromDay - firstPeriod) / period)) * period; periodStart <= lastDay; periodStart += period) {
    // 每个活动周期只检查允许的星期。
    for (const dayOffset of dayOffsets) {
      /** 候选日历日期，尚未转换为绝对时刻。 */
      const day = new Date(periodStart + dayOffset * calendarDayMilliseconds);
      if (day.getTime() < fromDay || day.getTime() > lastDay || (!weekly && rule.weekdays && !rule.weekdays.includes(day.getUTCDay()))) continue;
      // 小时和分钟都已排序，首个有效结果就是该日最早的下一次时间。
      for (const hour of rule.hours) {
        for (const minute of rule.minutes) {
          /** 本地钟表时间暂用 UTC 字段承载。 */
          const local = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute));
          /** 规则时区中的候选绝对时刻。 */
          const candidate = zonedLocalToUtc(local, task.timezone);
          /** 回读本地钟表时间，跳过夏令时跳跃中不存在的时刻。 */
          const actual = localParts(candidate, task.timezone);
          if (Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute) !== local.getTime()) continue;
          if (candidate < anchor || candidate <= from) continue;
          if (rule.until !== null && candidate.getTime() > rule.until) return null;
          return candidate.toISOString();
        }
      }
    }
  }
  return null;
}

function parseLocalTime(value: string): [number, number] {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(value);
  const hour = Number(match?.[1]);
  const minute = Number(match?.[2]);
  if (!match || hour < 0 || hour > 23 || minute < 0 || minute > 59) throw new Error('ZEUS_AUTOMATION_CONFIG_LOCAL_TIME_INVALID: 时间必须为 HH:mm。');
  return [hour, minute];
}

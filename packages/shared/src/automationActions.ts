/** 自动化统一以普通会话执行。 */
export type AutomationActionKind = 'conversation';

/** 冻结到自动化修订中的动作配置。 */
export interface AutomationActionConfig {
  /** 本次执行的业务入口。 */
  kind: AutomationActionKind;
}

/** 一次自动化触发对应的会话执行引用。 */
export interface AutomationExecutionReference {
  /** 真实业务运行的种类。 */
  kind: 'conversation';
  /** 真实会话或提交身份。 */
  id: string;
  /** 会话身份，用于回执对账和打开结果。 */
  conversationId?: string;
  /** 普通会话的提交身份，禁止用整条会话终态替代。 */
  submissionId?: string;
}

/** 运行读取保留暂停和未知状态，不把等待审批判为成功。 */
export interface AutomationExecutionState {
  /** 真实运行当前状态。 */
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'outcome_unknown';
  /** 暂停仍是未结束的工作，不释放自动化串行队列。 */
  paused?: boolean;
  /** 原执行失败码。 */
  errorCode?: string | null;
  /** 原执行失败说明。 */
  errorMessage?: string | null;
}

/** 事件触发使用发生时的事实，不重新读取最新状态来替代。 */
export interface AutomationSourceEvent {
  /** 事件所属项目。 */
  projectId: string;
  /** 事件所属任务。 */
  taskId: string;
  /** 原事件业务类型。 */
  eventType: string;
  /** 原发生时间。 */
  occurredAt: string;
  /** 原事件 payload，包含前后状态与来源。 */
  payload: Record<string, unknown>;
}

/** 所有项目事件消费同一提取规则；只读原事件，不重新读取任务当前状态。 */
export function automationEventStatusId(payload: Record<string, unknown>, before: boolean): string | null {
  /** 新旧事件写入器的字段均表达发生时的状态，不改变事实来源。 */
  const value = before
    ? (payload.before ?? payload.fromStatus ?? payload.from ?? payload.previousStatusId ?? payload.previousManagementStatusId ?? payload.fromStatusId ?? payload.previousStatus)
    : (payload.after ?? payload.toStatus ?? payload.to ?? payload.statusId ?? payload.managementStatusId ?? payload.toStatusId ?? payload.status);
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    /** 某些事件保存状态前后快照，此时仍从原快照提取。 */
    const state = value as Record<string, unknown>;
    /** 优先使用项目管理状态，而非任务运行状态。 */
    const status = state.managementStatus ?? state.managementStatusId ?? state.statusId ?? state.status;
    return typeof status === 'string' ? status : null;
  }
  return null;
}

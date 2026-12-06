import { temporaryWorkspaceId, type AutomationNotificationPage, type AutomationNotificationStatus, type NotificationPosition } from '@zeus/shared';
import {
  AutomationNotificationRepository,
  type AutomationNotificationDraft,
  type AutomationRunRecord,
  type AutomationRunRepository,
  type AutomationTaskRepository,
  type ConversationRepository,
  type ProjectRepository,
  type ZeusDatabasePort,
} from '@zeus/storage';

/** 通知使用已有领域仓库解析身份，不向 Renderer 暴露执行表。 */
export interface AutomationNotificationServiceOptions {
  /** 同一数据库的耐久事务。 */
  db: ZeusDatabasePort;
  /** 自动化运行事实。 */
  runs: AutomationRunRepository;
  /** 冻结规则名称。 */
  tasks: AutomationTaskRepository;
  /** 会话元数据，不加载正文。 */
  conversations: ConversationRepository;
  /** 项目显示名称。 */
  projects: ProjectRepository;
  /** 只读诊断不生成新投影。 */
  readOnly: boolean;
  /** 展示前移除异常中的秘密。 */
  redact(message: string): string;
  /** 提交成功后唤醒现有事件连接。 */
  publish(type: string, payload: Record<string, unknown>): void;
}

/** 按真实会话引用生成通知，查询、调度和确认使用同一投影入口。 */
export function createAutomationNotificationService(options: AutomationNotificationServiceOptions) {
  /** 通知状态仅由此仓库管理。 */
  const notifications = new AutomationNotificationRepository(options.db);

  /** 已读和新结果都通过相同事件刷新角标。 */
  function publishChanged(): void {
    options.db.afterCommit(() => options.publish('automation.notifications.changed', {}));
  }

  /** 同次运行按会话去重，未创建会话的执行保留独立异常。 */
  function describe(run: AutomationRunRecord): AutomationNotificationDraft[] {
    const status: AutomationNotificationStatus = run.status === 'dispatching' ? 'blocked' : (run.status as AutomationNotificationStatus);
    const automationName = options.tasks.getRevision(run.automationRevisionId)?.snapshot.name ?? options.tasks.getById(run.automationId)?.name ?? run.automationId;
    const items = new Map<string, AutomationNotificationDraft>();

    function add(key: string, projectId: string, conversationId: string | null, reason?: string | null): void {
      const conversation = conversationId ? options.conversations.getRecordById(conversationId) : undefined;
      const valid = conversation && conversation.projectId === projectId;
      const targetKey = conversationId ? `conversation:${conversationId}` : key;
      const errorMessage = conversationId && !valid ? '原会话已不存在或归属已变化。' : (reason ?? run.errorMessage ?? (!conversationId ? '本次执行没有生成会话。' : null));
      items.set(targetKey, {
        targetKey,
        automationName,
        projectId,
        projectName: projectId === temporaryWorkspaceId ? '' : (options.projects.getById(projectId)?.name ?? projectId),
        conversationId: valid ? conversation.id : null,
        conversationTitle: valid ? conversation.title : '',
        status,
        errorMessage: errorMessage ? options.redact(errorMessage).slice(0, 2048) : null,
        errorCode: conversationId && !valid ? 'ZEUS_AUTOMATION_CONVERSATION_NOT_FOUND' : run.errorCode,
        canResume: false,
      });
    }

    for (const reference of run.status === 'dispatching' ? [] : run.executionReferences) {
      if (reference.kind === 'conversation') add(`execution:conversation:${reference.id}`, run.projectId, reference.conversationId ?? reference.id);
    }
    if (!items.size && run.conversationId) add('run', run.projectId, run.conversationId);
    if (!items.size) add('run', run.projectId, null, run.errorMessage);
    return [...items.values()];
  }

  /** 原始结果和投影之间有耐久游标，重启及漏事件后可以补齐。 */
  function synchronize(): void {
    if (options.readOnly) return;
    let pending = notifications.pending();
    while (pending.length) {
      options.db.commitCriticalFactSync(() => {
        for (const source of pending) {
          const run = options.runs.getById(source.id);
          if (!run) throw new Error('ZEUS_AUTOMATION_RUN_NOT_FOUND: 通知关联的运行不存在。');
          notifications.project(source, describe({ ...run, ...source.snapshot }));
        }
        publishChanged();
      });
      pending = notifications.pending();
    }
  }

  return {
    synchronize,
    list(cursor?: string, before?: NotificationPosition): AutomationNotificationPage {
      synchronize();
      const page = notifications.list(cursor, before);
      page.items = page.items.map((item) => {
        const conversation = item.conversationId ? options.conversations.getRecordById(item.conversationId) : undefined;
        const missing = item.conversationId && (!conversation || conversation.projectId !== item.projectId);
        return {
          ...item,
          ...(missing ? { conversationId: null, errorCode: 'ZEUS_AUTOMATION_CONVERSATION_NOT_FOUND', errorMessage: '原会话已不存在或归属已变化。' } : {}),
          canResume: false,
        };
      });
      return page;
    },
    acknowledgeAll() {
      const result = notifications.acknowledgeAll();
      publishChanged();
      return result;
    },
    acknowledge(id: string, expectedRevision: number) {
      const result = notifications.acknowledge(id, expectedRevision);
      if (result.acknowledged) publishChanged();
      return result;
    },
  };
}

/** 路由只依赖已组装的通知应用服务。 */
export type AutomationNotificationService = ReturnType<typeof createAutomationNotificationService>;

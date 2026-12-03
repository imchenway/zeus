import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AsyncQuestionNotification, AutomationNotification, CommandRun, CommandRunNotification, NotificationItem, NotificationListFilter, TaskReminder } from '@zeus/shared';
import type { DashboardClient } from '../../apiClient.js';
import type { WorkspacePageProps } from '../workspace/workspaceContracts.js';
import { formatVisibleApplicationError } from '../../ui/ApplicationErrorDialog.js';

/** 待答由业务状态消除，不参加任何已读确认。 */
type ReadableNotification = Exclude<NotificationItem, AsyncQuestionNotification>;

/** 各来源共享列表和操作状态，导航后仍等待准确内容可见再确认。 */
export function useNotifications(input: {
  /** 复用已认证的命令客户端。 */
  client: DashboardClient | null;
  /** 所有通知共享已有实时连接。 */
  subscribe: WorkspacePageProps['onSubscribeRealtimeEvents'];
  /** 文案与应用语言保持一致。 */
  language: 'zh-CN' | 'en-US';
  /** 主会话和侧边会话各自报告已显示的正文身份。 */
  visibleConversations: readonly { id: string; projectId: string }[];
  /** 仅当前台窗口保持状态同步时确认会话通知。 */
  contentVisible: boolean;
  /** 实际显示的任务详情身份。 */
  visibleTaskId: string | null;
  /** 任务详情的真实项目，独立于会话选中状态。 */
  visibleTaskProjectId: string | null;
  /** 工作台在前台且准确任务详情已经加载。 */
  taskContentVisible: boolean;
  /** 复用工作台现有离开确认与会话导航，取消返回 false。 */
  onOpenConversation(item: AutomationNotification | AsyncQuestionNotification): Promise<boolean>;
  /** 复用已有任务导航和未保存草稿保护。 */
  onOpenTask(item: TaskReminder): Promise<void>;
  /** 现有执行历史界面已经显示的准确命令执行。 */
  visibleCommandRun: Pick<CommandRun, 'id' | 'projectId'> | null;
  /** 主窗口在前台且命令详情弹窗仍然打开。 */
  commandContentVisible: boolean;
  /** 打开原执行历史，不重新执行命令或切换底层页面。 */
  onOpenCommand(item: CommandRunNotification): Promise<void>;
}) {
  /** 当前客户端和语言决定刷新函数的生命周期。 */
  const { client, subscribe, language } = input;
  /** 列表只展示未读记录。 */
  const [items, setItems] = useState<NotificationItem[]>([]);
  /** 全量数量由服务端返回，不从本页推算。 */
  const [unreadCount, setUnreadCount] = useState(0);
  /** 下一页使用服务端稳定游标。 */
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  /** 首次读取前避免显示假的空列表。 */
  const [loaded, setLoaded] = useState(false);
  /** 刷新和加载更多共用一个请求指示。 */
  const [loading, setLoading] = useState(false);
  /** 查询失败不会丢弃已经显示的内容。 */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** 操作失败与后台刷新错误分开保存，防止错误被实时事件抹掉。 */
  const [actionError, setActionError] = useState<string | null>(null);
  /** 同一时间只处理一个用户操作。 */
  const [busyId, setBusyId] = useState<string | null>(null);
  /** 成功导航仍需等待正文的可见回执。 */
  const [pendingRead, setPendingRead] = useState<ReadableNotification | null>(null);
  /** 旧查询响应不能覆盖后来的实时刷新或客户端切换。 */
  const queryRevision = useRef(0);
  /** 视图变化先同步更新查询范围，已排队的事件刷新仍读取当前视图。 */
  const filterRef = useRef<NotificationListFilter>({});
  /** 用户当前选中的视图及项目。 */
  const [filter, setFilter] = useState<NotificationListFilter>({});
  /** 同步锁在 React 重渲染前也能阻止重复请求。 */
  const actionInFlight = useRef(false);
  /** 正文回执可能连续渲染，确认写入只提交一次。 */
  const readInFlight = useRef<string | null>(null);

  /** 首次或重新展开查询最新一页，加载更多才追加。 */
  const refresh = useCallback(
    async (cursor?: string): Promise<void> => {
      if (!client) return;
      /** 每次请求冻结代次，只接纳最新响应。 */
      const revision = ++queryRevision.current;
      setLoading(true);
      setLoadError(null);
      try {
        /** 数据库投影在接口内补齐，Renderer 不从事件猜测未读数量。 */
        const page = await client.loadNotifications(cursor, filterRef.current);
        if (queryRevision.current !== revision) return;
        setItems((current) => (cursor ? [...new Map([...current, ...page.items].map((item) => [`${item.source}:${item.id}`, item])).values()] : page.items));
        setUnreadCount(page.unreadCount);
        setNextCursor(page.nextCursor);
        setLoaded(true);
      } catch (error) {
        if (queryRevision.current === revision) setLoadError(formatVisibleApplicationError(error, language === 'zh-CN' ? 'zh-CN' : 'en'));
      } finally {
        if (queryRevision.current === revision) setLoading(false);
      }
    },
    [client, language],
  );

  useEffect(() => {
    setItems([]);
    setUnreadCount(0);
    setNextCursor(null);
    setLoaded(false);
    setPendingRead(null);
    setActionError(null);
    void refresh();
    /** 同一轮事件合并读取，避免每条完成事件都建立请求。 */
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** 定时器仅用于合并变化，不轮询服务。 */
    const scheduleRefresh = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void refresh();
      }, 50);
    };
    /** 启动、断线重连以及通知变化均从服务端补读。 */
    const dispose = subscribe?.(
      (event) => {
        /** 待答只跟随消息完成、答复与轮次变化，不按流式增量刷新。 */
        const questionChanged =
          filterRef.current.view === 'pending' &&
          (event.type === 'conversation.queue.changed' ||
            event.type === 'conversation.submission.steering' ||
            event.type === 'conversation.turn.started' ||
            event.type === 'conversation.turn.completed' ||
            event.type === 'conversation.thread.archived' ||
            (event.type === 'conversation.item.completed' && (event.payload.itemType === 'agentMessage' || event.payload.itemType === 'assistantMessage')));
        if (questionChanged || event.type.startsWith('automation.') || event.type.startsWith('task.') || event.type.startsWith('project.') || event.type.startsWith('command.run.') || event.type === 'conversation.thread.deleted')
          scheduleRefresh();
      },
      (state) => {
        if (state === 'connected') scheduleRefresh();
      },
    );
    window.addEventListener('focus', scheduleRefresh);
    return () => {
      queryRevision.current += 1;
      clearTimeout(timer);
      dispose?.();
      window.removeEventListener('focus', scheduleRefresh);
    };
  }, [refresh, subscribe]);

  /** 确认后重新读取计数，旧修订确认失败时保留新提醒。 */
  const acknowledge = useCallback(
    async (item: ReadableNotification): Promise<void> => {
      if (!client) return;
      setActionError(null);
      try {
        /** 只使用点击时的修订，不替换为刷新后尚未看见的修订。 */
        if (item.source === 'automation') await client.acknowledgeAutomationNotification(item.id, item.revision);
        else if (item.source === 'git_delivery') await client.acknowledgeGitDelivery(item.id, item.revision);
        else if (item.source === 'command') await client.acknowledgeCommandNotification(item.id);
        else await client.acknowledgeTaskReminders([item.id]);
        await refresh();
      } catch (error) {
        setActionError(formatVisibleApplicationError(error, language === 'zh-CN' ? 'zh-CN' : 'en'));
      }
    },
    [client, language, refresh],
  );

  useEffect(() => {
    if (!pendingRead || pendingRead.source === 'git_delivery') return;
    if (pendingRead.source === 'automation') {
      if (!input.contentVisible || !input.visibleConversations.some((conversation) => conversation.id === pendingRead.conversationId && conversation.projectId === pendingRead.projectId)) return;
    } else if (pendingRead.source === 'command') {
      if (!input.commandContentVisible || pendingRead.id !== input.visibleCommandRun?.id || pendingRead.projectId !== input.visibleCommandRun.projectId) return;
    } else if (!input.taskContentVisible || pendingRead.taskId !== input.visibleTaskId || pendingRead.projectId !== input.visibleTaskProjectId) return;
    /** 同一个点击即使重渲染也只发一次确认。 */
    const key = `${pendingRead.source}:${pendingRead.id}:${pendingRead.source === 'automation' ? pendingRead.revision : ''}`;
    if (readInFlight.current === key) return;
    readInFlight.current = key;
    void acknowledge(pendingRead).finally(() => {
      setPendingRead((current) => (current === pendingRead ? null : current));
      if (readInFlight.current === key) readInFlight.current = null;
    });
  }, [
    acknowledge,
    input.contentVisible,
    input.visibleConversations,
    input.taskContentVisible,
    input.visibleTaskId,
    input.visibleTaskProjectId,
    input.commandContentVisible,
    input.visibleCommandRun?.id,
    input.visibleCommandRun?.projectId,
    pendingRead,
  ]);

  /** 始终读取最新导航回调，避免父页面普通渲染导致通知模型对象重建、击穿侧栏 memo。 */
  const handlersRef = useRef({
    onOpenConversation: input.onOpenConversation,
    onOpenTask: input.onOpenTask,
    onOpenCommand: input.onOpenCommand,
  });
  handlersRef.current = {
    onOpenConversation: input.onOpenConversation,
    onOpenTask: input.onOpenTask,
    onOpenCommand: input.onOpenCommand,
  };

  /** 切换视图时清空旧分页，保留全局未读数。 */
  const changeFilter = useCallback(
    (next: NotificationListFilter): void => {
      if (next.view === filterRef.current.view && next.projectId === filterRef.current.projectId) return;
      filterRef.current = next;
      setFilter(next);
      setItems([]);
      setNextCursor(null);
      setLoaded(false);
      void refresh();
    },
    [refresh],
  );

  /** 全部已读覆盖服务端全部分页，写入成功后再刷新，失败时保留现有通知。 */
  const markAllRead = useCallback(async (): Promise<void> => {
    if (actionInFlight.current || !client) return;
    actionInFlight.current = true;
    // 单条操作使用来源与身份组合，all 仅标识全量操作。
    setBusyId('all');
    setActionError(null);
    try {
      await client.acknowledgeAllNotifications();
      await refresh();
    } catch (error) {
      setActionError(formatVisibleApplicationError(error, language === 'zh-CN' ? 'zh-CN' : 'en'));
    } finally {
      actionInFlight.current = false;
      setBusyId(null);
    }
  }, [client, language, refresh]);

  /** 只确认成功打开的对象，失败时保留操作错误并刷新列表。 */
  const open = useCallback(
    async (item: NotificationItem): Promise<boolean> => {
      if (actionInFlight.current || !client || (item.source === 'automation' && !item.conversationId)) return false;
      actionInFlight.current = true;
      setBusyId(`${item.source}:${item.id}`);
      setActionError(null);
      try {
        /** 用户取消未保存内容的离开确认时，不产生已读。 */
        let opened = true;
        if (item.source === 'automation' || item.source === 'question') opened = await handlersRef.current.onOpenConversation(item);
        else if (item.source === 'command') await handlersRef.current.onOpenCommand(item);
        else if (item.source === 'git_delivery') {
          if (!window.zeus?.openTaskGitDeliveryWindow) throw new Error('代码交付窗口不可用。');
          await window.zeus.openTaskGitDeliveryWindow(item.scope.kind === 'task' ? { taskId: item.scope.taskId } : { projectId: item.projectId, conversationId: item.scope.conversationId });
        } else await handlersRef.current.onOpenTask(item);
        if (opened && item.source !== 'git_delivery' && item.source !== 'question') setPendingRead(item);
        return opened;
      } catch (error) {
        setActionError(formatVisibleApplicationError(error, language === 'zh-CN' ? 'zh-CN' : 'en'));
        await refresh();
        return false;
      } finally {
        actionInFlight.current = false;
        setBusyId(null);
      }
    },
    [client, language, refresh],
  );

  /** 恢复成功后仅确认点击时的通知修订，失败时保留异常和原运行入口。 */
  const resume = useCallback(
    async (item: AutomationNotification): Promise<boolean> => {
      if (actionInFlight.current || !client || !item.canResume) return false;
      actionInFlight.current = true;
      setBusyId(`resume:${item.id}`);
      setActionError(null);
      try {
        await client.resumeAutomationRun(item.runId);
        await client.acknowledgeAutomationNotification(item.id, item.revision);
        await refresh();
        return true;
      } catch (error) {
        setActionError(formatVisibleApplicationError(error, language === 'zh-CN' ? 'zh-CN' : 'en'));
        await refresh();
        return false;
      } finally {
        actionInFlight.current = false;
        setBusyId(null);
      }
    },
    [client, language, refresh],
  );

  /** 单条图标可确认任意通知，不导航、不恢复或启动任何工作。 */
  const markRead = useCallback(
    async (item: NotificationItem): Promise<void> => {
      if (actionInFlight.current || !client || item.source === 'question') return;
      actionInFlight.current = true;
      setBusyId(`${item.source}:${item.id}`);
      setActionError(null);
      try {
        await acknowledge(item);
      } finally {
        actionInFlight.current = false;
        setBusyId(null);
      }
    },
    [acknowledge, client],
  );

  return useMemo(
    () => ({
      items,
      unreadCount,
      nextCursor,
      loaded,
      loading,
      loadError,
      actionError,
      busyId,
      refresh,
      filter,
      changeFilter,
      markAllRead,
      open,
      resume,
      markRead,
    }),
    [actionError, busyId, changeFilter, filter, items, loadError, loaded, loading, markAllRead, markRead, nextCursor, open, refresh, resume, unreadCount],
  );
}

/** 弹层只消费数据和操作，不拥有后台连接。 */
export type NotificationsModel = ReturnType<typeof useNotifications>;

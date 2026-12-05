import { createCodexApiClient, type CodexApiClient } from './features/codex/codexApiClient.js';
import { createAutomationApiClient, type AutomationApiClient } from './features/automations/automationApiClient.js';
import { createNotificationApiClient, type NotificationApiClient } from './features/notifications/notificationApiClient.js';
import { createCommandCenterApiClient, type CommandCenterApiClient } from './features/command-center/commandCenterApiClient.js';
import { createConversationApiClient, type ConversationApiClient } from './features/conversations/conversationApiClient.js';
import { createDashboardApiClient, type DashboardApiClient } from './features/dashboard/dashboardApiClient.js';
import { createDigitalEmployeeApiClient, type DigitalEmployeeApiClient } from './features/digital-employees/digitalEmployeeApiClient.js';
import { createDigitalTeamApiClient, type DigitalTeamApiClient } from './features/digital-teams/digitalTeamApiClient.js';
import { createGitApiClient, type GitApiClient } from './features/git/gitApiClient.js';
import { createIntegrationApiClient, type IntegrationApiClient } from './features/integrations/integrationApiClient.js';
import { createMemoryApiClient, type MemoryApiClient } from './features/memory/memoryApiClient.js';
import { createProjectApiClient, type ProjectApiClient } from './features/projects/projectApiClient.js';
import { createRemoteControlApiClient, type RemoteControlApiClient } from './features/remote/remoteControlApiClient.js';
import { createMobileApiClient, type MobileApiClient } from './features/remote/mobileApiClient.js';
import { createRuntimeApiClient, type RuntimeApiClient } from './features/runtime/runtimeApiClient.js';
import { createSettingsApiClient, type SettingsApiClient } from './features/settings/settingsApiClient.js';
import { createTaskApiClient, type TaskApiClient } from './features/tasks/taskApiClient.js';
import { createTelegramApiClient, type TelegramApiClient } from './features/telegram/telegramApiClient.js';
import type { DashboardClientOptions, ZeusRealtimeConnectionState, ZeusRealtimeEvent } from './transport/dashboardClientContracts.js';
import { createLocalApiEventSubscription } from './transport/localApiEventSubscription.js';
import { createLocalApiTransport } from './transport/localApiTransport.js';

export interface DashboardClient
  extends
    DashboardApiClient,
    AutomationApiClient,
    NotificationApiClient,
    DigitalEmployeeApiClient,
    DigitalTeamApiClient,
    CodexApiClient,
    CommandCenterApiClient,
    ConversationApiClient,
    GitApiClient,
    IntegrationApiClient,
    ProjectApiClient,
    RemoteControlApiClient,
    RuntimeApiClient,
    SettingsApiClient,
    TaskApiClient,
    TelegramApiClient {
  memory: MemoryApiClient;
  conversations: ConversationApiClient;
  projects: ProjectApiClient;
  tasks: TaskApiClient;
  git: GitApiClient;
  settings: SettingsApiClient;
  remoteControl: RemoteControlApiClient;
  /** 原生 iPhone 的本机设备管理接口。 */
  mobile: MobileApiClient;
  subscribeEvents: (onEvent: (event: ZeusRealtimeEvent) => void, onConnectionState: (state: ZeusRealtimeConnectionState) => void, options?: { path: string }) => () => void;
}

/** Renderer API client：只组合 bounded-context client 与统一本机 transport。 */
export function createDashboardClient(options: DashboardClientOptions): DashboardClient & {
  reconnectLocalServer: () => Promise<void>;
  getHostTransition: () => DashboardClientOptions['executionHostTransition'];
  subscribeHostTransition: (listener: () => void) => () => void;
} {
  /** HTTP 与事件流共用最近一次由 Main 确认的连接。 */
  let currentOptions = options;
  /** 同一客户端只保留一个连接刷新，避免并发交接和迟到配置相互覆盖。 */
  let refreshingConnection: Promise<DashboardClientOptions> | null = null;
  let hostGeneration = 0;
  let configuredGeneration = 0;
  const hostTransitionListeners = new Set<() => void>();
  /** 所有恢复入口合流到 Main 的真实宿主恢复，不在业务客户端创建重试循环。 */
  const refreshLocalServerConfig = options.refreshLocalServerConfig;
  const refreshConnection = refreshLocalServerConfig
    ? () => {
        if (refreshingConnection) return refreshingConnection;
        refreshingConnection = (async () => {
          // 读取期间若再次交接，丢弃旧回执，新请求继续等待当前宿主。
          let generation: number;
          let refreshed: DashboardClientOptions;
          do {
            generation = hostGeneration;
            refreshed = await refreshLocalServerConfig();
          } while (generation !== hostGeneration);
          const changedHost = configuredGeneration !== generation || refreshed.baseUrl !== currentOptions.baseUrl || refreshed.apiToken !== currentOptions.apiToken;
          currentOptions = {
            ...refreshed,
            refreshLocalServerConfig,
            projectGitWorkbench: currentOptions.projectGitWorkbench,
            onPerformanceSpan: currentOptions.onPerformanceSpan,
          };
          configuredGeneration = generation;
          if (changedHost) transport.disconnectEvents();
          for (const listener of hostTransitionListeners) listener();
          return currentOptions;
        })().finally(() => {
          refreshingConnection = null;
        });
        return refreshingConnection;
      }
    : undefined;
  const transport = createLocalApiTransport({
    getConnection: () => currentOptions,
    getRequestConnection: () => (configuredGeneration !== hostGeneration && refreshConnection ? refreshConnection() : currentOptions),
    refreshConnection,
    onPerformanceSpan: (span) => currentOptions.onPerformanceSpan?.(span),
  });
  const memory = createMemoryApiClient(transport);
  const automations = createAutomationApiClient(transport);
  /** 统一通知仅负责通知查看，不启动任何业务执行。 */
  const notifications = createNotificationApiClient(transport);
  const conversations = createConversationApiClient(transport);
  const digitalEmployees = createDigitalEmployeeApiClient(transport);
  /** 数字团队只组合独立的图模板与运行 API，不扩展旧员工编排语义。 */
  const digitalTeams = createDigitalTeamApiClient(transport);
  const projects = createProjectApiClient(transport);
  const tasks = createTaskApiClient(transport);
  const git = createGitApiClient(transport, () => currentOptions.projectGitWorkbench);
  const settings = createSettingsApiClient(transport);
  const remoteControl = createRemoteControlApiClient(transport);

  return {
    reconnectLocalServer: async () => {
      hostGeneration += 1;
      // 旧宿主可能仍在退出；先让订阅进入重连，首次读取新端点失败也能继续恢复。
      transport.disconnectEvents();
      await refreshConnection?.();
    },
    getHostTransition: () => currentOptions.executionHostTransition,
    subscribeHostTransition: (listener) => {
      hostTransitionListeners.add(listener);
      return () => hostTransitionListeners.delete(listener);
    },
    memory,
    ...automations,
    ...notifications,
    conversations,
    projects,
    tasks,
    git,
    settings,
    remoteControl,
    mobile: createMobileApiClient(transport),
    ...digitalEmployees,
    ...digitalTeams,
    subscribeEvents: createLocalApiEventSubscription({
      transport,
      refreshConnection: refreshConnection ? async () => void (await refreshConnection()) : undefined,
    }),
    ...createDashboardApiClient(transport),
    ...createCodexApiClient(transport),
    ...createCommandCenterApiClient(transport),
    ...conversations,
    ...git,
    ...createIntegrationApiClient(transport),
    ...projects,
    ...remoteControl,
    ...createRuntimeApiClient(transport),
    ...settings,
    ...tasks,
    ...createTelegramApiClient(transport),
  };
}

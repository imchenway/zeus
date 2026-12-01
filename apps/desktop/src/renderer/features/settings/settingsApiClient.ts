import type { RuntimeSettings } from '../runtime/runtimeContracts.js';
import type { GlobalAgentSettingsMetadata, GlobalAgentSettingsSnapshot, SaveGlobalAgentSettingsInput } from '@zeus/shared';
import type { AppShellSettings, ImportLocalSettingsRequest, ImportLocalSettingsResult, LocalSettingsExportSnapshot, UpdateAppShellSettingsRequest } from './settingsContracts.js';
import type { NetworkProxySettings } from '@zeus/shared';
import type { InputSuggestionModelOption } from '@zeus/shared';
import { jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';
import { buildSettingsCommandRequest, settingsClientCommandTypes } from './settingsCommandClient.js';

export interface SettingsApiClient {
  /** 读取当前 Zeus 的全局规则，不创建文件。 */
  loadGlobalAgentSettings: () => Promise<GlobalAgentSettingsSnapshot>;
  /** 使用读取基线手动保存，回执不包含正文。 */
  saveGlobalAgentSettings: (input: SaveGlobalAgentSettingsInput) => Promise<GlobalAgentSettingsMetadata>;
  loadRuntimeSettings: () => Promise<RuntimeSettings>;
  saveRuntimeSettings: (input: RuntimeSettings) => Promise<RuntimeSettings>;
  loadAppShellSettings: () => Promise<AppShellSettings>;
  /** 操作模型使用支持本地工具调用的目录范围。 */
  loadInputSuggestionModels: (signal?: AbortSignal, scope?: 'automation') => Promise<{ items: InputSuggestionModelOption[]; warning: string }>;
  /** 读取正式出口当前生效的代理，保存和导入后立即刷新。 */
  loadActiveNetworkProxy: () => Promise<NetworkProxySettings>;
  saveAppShellSettings: (input: UpdateAppShellSettingsRequest) => Promise<AppShellSettings>;
  exportLocalSettings: () => Promise<LocalSettingsExportSnapshot>;
  importLocalSettings: (input: ImportLocalSettingsRequest) => Promise<ImportLocalSettingsResult>;
}

export function createSettingsApiClient(transport: LocalApiTransport): SettingsApiClient {
  /** 设置页切换后仍按操作顺序写入，避免旧请求晚到覆盖新选择。 */
  let appShellSaveQueue: Promise<unknown> = Promise.resolve();
  return {
    loadGlobalAgentSettings: () => transport.request<GlobalAgentSettingsSnapshot>('/api/settings/agents'),
    saveGlobalAgentSettings: async (input) => {
      /** 传输重连复用同一命令，重复请求不再次写入。 */
      const body = await buildSettingsCommandRequest({ commandType: settingsClientCommandTypes.agentsPut, scopeKind: 'settings', scopeId: 'agents', operationPrefix: 'global_agents', value: input });
      return transport.request<GlobalAgentSettingsMetadata>('/api/settings/agents', jsonRequest('PUT', body));
    },
    loadRuntimeSettings: () => transport.request<RuntimeSettings>('/api/runtime/settings'),
    saveRuntimeSettings: async (input: RuntimeSettings) => {
      const body = await buildSettingsCommandRequest({ commandType: settingsClientCommandTypes.runtimeSettingsPut, scopeKind: 'settings', scopeId: 'runtime', operationPrefix: 'runtime_settings', value: input });
      return transport.request<RuntimeSettings>('/api/runtime/settings', jsonRequest('PUT', body));
    },
    /** 读取前等待本窗口排队中的设置写入完成，避免较早的实时广播把待落盘修改回滚成旧值。 */
    loadAppShellSettings: () => appShellSaveQueue.then(() => transport.request<AppShellSettings>('/api/settings/app-shell')),
    loadInputSuggestionModels: (signal, scope) => transport.request(scope === 'automation' ? '/api/input-suggestions/models?scope=automation' : '/api/input-suggestions/models', { signal }),
    loadActiveNetworkProxy: () => transport.request<NetworkProxySettings>('/api/settings/network-proxy'),
    saveAppShellSettings: (input: UpdateAppShellSettingsRequest) => {
      /** 失败继续交给调用方处理，同时允许后续修改正常保存。 */
      const result = appShellSaveQueue.then(async () => {
        /** 写入开始时创建命令，保证请求和顺序一致。 */
        const body = await buildSettingsCommandRequest({ commandType: settingsClientCommandTypes.appShellSettingsPut, scopeKind: 'settings', scopeId: 'app-shell', operationPrefix: 'app_shell_settings', value: input });
        return transport.request<AppShellSettings>('/api/settings/app-shell', jsonRequest('PUT', body));
      });
      appShellSaveQueue = result.catch(() => undefined);
      return result;
    },
    exportLocalSettings: () => transport.request<LocalSettingsExportSnapshot>('/api/settings/export'),
    importLocalSettings: async (input) => {
      const body = await buildSettingsCommandRequest({ commandType: settingsClientCommandTypes.settingsImport, scopeKind: 'settings', scopeId: 'local-settings-import', operationPrefix: 'settings_import', value: input });
      return transport.request<ImportLocalSettingsResult>('/api/settings/import', jsonRequest('POST', body));
    },
  };
}

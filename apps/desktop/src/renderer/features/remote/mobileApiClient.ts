import { mobileManagementCommands, type MobileSettingsSnapshot } from '@zeus/shared';
import { buildRendererCommandRequest, randomIdentity } from '../../commandRequest.js';
import { jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';

/** 桌面专属的移动设备管理接口。 */
export interface MobileApiClient {
  /** 读取连接状态与当前配对。 */
  load(): Promise<MobileSettingsSnapshot>;
  /** 通过公开命令执行启停、配对和撤销。 */
  manage(action: keyof typeof mobileManagementCommands, input: Record<string, unknown>): Promise<MobileSettingsSnapshot>;
}

/** 复用桌面统一传输与信封构造，重连时不会重新生成操作身份。 */
export function createMobileApiClient(transport: LocalApiTransport): MobileApiClient {
  return {
    load: () => transport.request('/api/mobile'),
    manage: async (action, input) => {
      const body = await buildRendererCommandRequest({
        commandType: mobileManagementCommands[action],
        commandIdPrefix: 'command_mobile_admin_',
        actorId: 'zeus-desktop-mobile',
        scopeKind: 'settings',
        scopeId: 'mobile',
        operationIdentity: randomIdentity(),
        value: input,
      });
      return transport.request('/api/mobile/commands', jsonRequest('POST', body));
    },
  };
}

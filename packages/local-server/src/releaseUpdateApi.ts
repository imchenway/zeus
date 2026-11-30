import type { FastifyInstance } from 'fastify';
import type { ReleaseUpdateStatus } from './releaseCore.js';
import type { ExecutionHostWorkStatusSnapshot } from './executionHostControlApi.js';

/** Release 查询只组合当前宿主工作投影；自动替换仍保持显式 fail-closed。 */
export function registerReleaseUpdateApi(options: { server: FastifyInstance; buildUpdateStatus(): Promise<ReleaseUpdateStatus>; readExecutionHostStatus(): ExecutionHostWorkStatusSnapshot }): void {
  const snapshot = async () => ({ ...(await options.buildUpdateStatus()), executionHost: options.readExecutionHostStatus() });
  options.server.get('/api/release/update-status', snapshot);
  options.server.post('/api/release/check-update', snapshot);
  options.server.post('/api/release/download-update', async () => {
    const update = await snapshot();
    return {
      accepted: false,
      update,
      reason: '请在 Zeus 桌面端的更新窗口下载安装包。',
    };
  });
  options.server.post('/api/release/install-update', async () => {
    const update = await snapshot();
    return {
      accepted: false,
      update,
      reason: '请在 Zeus 桌面端的更新窗口选择安装操作。',
    };
  });
}

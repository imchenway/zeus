import type { FastifyInstance } from 'fastify';
import type { AntigravityRuntimeDriver, GrokRuntimeDriver } from '@zeus/ai-runtime';
import type { SettingRepository } from '@zeus/storage';

type AccountRouteSettings = Pick<SettingRepository, 'getJson' | 'setJson'>;

interface AcpAccountRouteDriver {
  readAccount(): { status: string; models: unknown[] };
  refreshAccount(): Promise<{ status: string; models: unknown[] }>;
  beginLogin(): { status: string; models: unknown[] };
  cancelLogin(): { status: string; models: unknown[] };
}

/** 共用 ACP 订阅账号的恢复开关、状态查询、授权启动/取消与断开路由。 */
function registerAcpAccountRoutes(options: {
  server: FastifyInstance;
  driver: AcpAccountRouteDriver | null;
  settings: AccountRouteSettings;
  persist: () => Promise<void>;
  prefix: string;
  settingKey: string;
  errorPrefix: string;
  disconnectPath: string;
  disconnectFailedCode: string;
  disconnectFailedMessage: string;
  rememberStatuses: readonly string[];
  restore(): Promise<unknown>;
  disconnect(disableRestore: () => Promise<void>): Promise<unknown>;
}): void {
  const { server, driver, settings, persist, prefix, settingKey, errorPrefix } = options;
  /** 保存 Zeus 启动时是否恢复该账号接入，落盘失败时回滚内存设置。 */
  async function setRestoreEnabled(enabled: boolean): Promise<void> {
    const previous = settings.getJson(settingKey) === true;
    if (previous === enabled) return;
    settings.setJson(settingKey, enabled);
    try {
      await persist();
    } catch (error) {
      settings.setJson(settingKey, previous);
      throw error;
    }
  }
  const rememberConnection = async (): Promise<void> => {
    const status = driver?.readAccount().status;
    if (status && options.rememberStatuses.includes(status)) await setRestoreEnabled(true);
  };
  if (driver && settings.getJson(settingKey) === true) {
    server.addHook('onReady', async () => {
      void options.restore();
    });
  }
  server.get(prefix, async () => driver?.readAccount() ?? { status: 'unavailable', models: [] });
  server.post(`${prefix}/refresh`, async (_request, reply) => {
    if (!driver) return reply.code(409).send({ error: `${errorPrefix}_UNAVAILABLE` });
    const catalog = await driver.refreshAccount();
    await rememberConnection();
    return catalog;
  });
  server.post(`${prefix}/login`, async (_request, reply) => {
    if (!driver) return reply.code(409).send({ error: `${errorPrefix}_UNAVAILABLE` });
    const catalog = driver.beginLogin();
    void driver
      .refreshAccount()
      .then(rememberConnection)
      .catch(() => undefined);
    return catalog;
  });
  server.post(`${prefix}/cancel`, async (_request, reply) => {
    if (!driver) return reply.code(409).send({ error: `${errorPrefix}_UNAVAILABLE` });
    return driver.cancelLogin();
  });
  server.post(`${prefix}/${options.disconnectPath}`, async (_request, reply) => {
    if (!driver) return reply.code(409).send({ error: `${errorPrefix}_UNAVAILABLE` });
    try {
      return await options.disconnect(() => setRestoreEnabled(false));
    } catch (cause) {
      if (cause instanceof Error && 'code' in cause && cause.code === `${errorPrefix}_BUSY`) return reply.code(409).send({ error: cause.code, message: cause.message });
      return reply.code(503).send({ error: options.disconnectFailedCode, message: options.disconnectFailedMessage });
    }
  });
}

/** 授权只通过 agy 启动，设置页读取脱敏状态和当前模型目录。 */
export function registerAntigravityAccountRoutes(options: { server: FastifyInstance; driver: AntigravityRuntimeDriver | null; settings: AccountRouteSettings; persist: () => Promise<void> }): void {
  const { server, driver } = options;
  registerAcpAccountRoutes({
    ...options,
    prefix: '/api/antigravity/account',
    settingKey: 'antigravity.google-account-enabled',
    errorPrefix: 'ZEUS_AGY',
    disconnectPath: 'logout',
    disconnectFailedCode: 'ZEUS_AGY_LOGOUT_FAILED',
    disconnectFailedMessage: '暂时无法退出 Antigravity，请重试。',
    rememberStatuses: ['ready', 'verification_required'],
    restore: () => driver!.restoreGoogleAccount(),
    disconnect: (disableRestore) => driver!.logoutAccount(disableRestore),
  });
  /** 只为用户主动打开验证页面返回当前链接，禁止缓存。 */
  server.get('/api/antigravity/account/verification', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { url: driver?.readVerificationUrl() ?? null };
  });
}

/** 设置页通过 Core 发起 Grok 订阅授权，禁止从回执取得凭据。 */
export function registerGrokAccountRoutes(options: { server: FastifyInstance; driver: GrokRuntimeDriver | null; settings: AccountRouteSettings; persist: () => Promise<void> }): void {
  const { driver } = options;
  registerAcpAccountRoutes({
    ...options,
    prefix: '/api/grok/account',
    settingKey: 'grok.subscription-enabled',
    errorPrefix: 'ZEUS_GROK',
    disconnectPath: 'disconnect',
    disconnectFailedCode: 'ZEUS_GROK_DISCONNECT_FAILED',
    disconnectFailedMessage: '暂时无法断开 Grok Build，请重试。',
    rememberStatuses: ['ready'],
    restore: () => driver!.restoreAccount(),
    disconnect: (disableRestore) => driver!.disconnect(disableRestore),
  });
}

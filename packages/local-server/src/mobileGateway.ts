import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import websocket from '@fastify/websocket';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { hostname } from 'node:os';
import type { WebSocket } from 'ws';
import { canonicalCommandInputJson, mobileDefaultPorts, mobileManagementCommands, mobileProtocol, parseCommandEnvelope, type MobileConfiguration, type MobileDevice, type MobilePairing, type MobileSettingsSnapshot } from '@zeus/shared';
import type { CommandDeliveryRepository, SettingRepository, ZeusDatabase } from '@zeus/storage';
import { disableMobileServe, enableMobileServe, MobileServeSetupError, readMobileTailscaleHost, type MobileServeOwnership } from './mobileTailscale.js';
import { isMobileQuery, mobileCommandId, mobileCommandRequest, mobileError, mobileRecord, projectMobileConversationEvent, projectMobileResponse, validateMobileSelection, type MobileProjectionOptions } from './mobileBusinessRoutes.js';

/** 接入配置只属于当前数据根，不进入设置导出白名单。 */
const mobileSettingKey = 'mobile.access';
/** 配对仅短期驻留内存，重启自然失效。 */
const pairingLifetimeMs = 5 * 60_000;
/** 有界设备数量，避免授权记录或广播队列无限增长。 */
const maximumDevices = 16;

/** 数据库中只保存设备令牌摘要。 */
interface StoredDevice extends MobileDevice {
  /** 手机生成的随机令牌的 SHA-256 摘要。 */
  credentialHash: string;
}

/** 当前数据根独立持有的移动接入事实。 */
interface MobileAccessState extends MobileConfiguration {
  /** Mac 安装身份，区别于可更改的机器名称。 */
  hostId: string;
  /** 已批准设备列表。 */
  devices: StoredDevice[];
  /** Zeus 上次确认拥有的单端口代理。 */
  serve: MobileServeOwnership | null;
}

/** 配对临时信息，绝不写入数据库或命令回执。 */
interface PendingPairing {
  /** 桌面管理操作身份，用于瞬时重复请求去重。 */
  commandId: string;
  /** 对桌面返回的状态。 */
  view: MobilePairing;
  /** 二维码随机秘密，只用于发起配对。 */
  secret: string;
  /** 手机声明的凭据摘要。 */
  credentialHash: string | null;
  /** 全局短码猜测次数，不依赖代理后的来源 IP。 */
  failures: number;
}

/** 会话增量只发送给订阅同一项目和会话的设备连接。 */
type MobileConversationScope = { projectId: string; conversationId: string };
type MobileSocketSubscription = { deviceId: string; scope?: MobileConversationScope };

/** 网关复用现有 Core，仅持有集成边界所需端口。 */
export interface MobileGatewayOptions extends MobileProjectionOptions {
  /** 全权本机服务，永不直接向手机开放。 */
  core: FastifyInstance;
  /** 仅用于同进程内部请求的本机令牌。 */
  apiToken: string;
  /** 当前数据根设置仓储。 */
  settings: SettingRepository;
  /** 当前 Core 数据库，禁止再打开第二个写入者。 */
  db: ZeusDatabase;
  /** 现有命令账本。 */
  deliveries: CommandDeliveryRepository;
  /** 整个应用已关闭外部能力的只读验收模式。 */
  readOnly: boolean;
  /** 宿主交接时拒绝接入，等待新宿主恢复同一授权。 */
  admissionOpen?: () => boolean;
  /** 当前项目内具有产品会话增量流的身份。 */
  hasConversationStream(projectId: string, conversationId: string): boolean;
  /** 非敏感审计入口。 */
  audit(action: string, deviceId: string | null): void;
  /** 注入时钟用于既有专项探针校验配对过期。 */
  now?: () => Date;
  /** 专项探针替换操作系统端口，生产默认使用真实 Tailscale CLI。 */
  tailscale?: { host: typeof readMobileTailscaleHost; enable: typeof enableMobileServe; disable: typeof disableMobileServe };
}

/** 原生移动网关：设备授权、公开命令适配与独立监听均在现有执行宿主中完成。 */
export class MobileGateway {
  /** 当前已持久化配置。 */
  private access: MobileAccessState;
  /** 实际网络状态，不以配置开关冒充在线。 */
  private status: MobileSettingsSnapshot['status'] = 'disabled';
  /** 当前失败的可公开说明。 */
  private error: string | null = null;
  /** 实际移动 HTTP 服务。 */
  private server: FastifyInstance | null = null;
  /** 正在进行的单个配对。 */
  private pairing: PendingPairing | null = null;
  /** 各设备实时连接，撤销时立即关闭。 */
  private sockets = new Map<WebSocket, MobileSocketSubscription>();
  /** ponytail: 仅管理动作串行，设备很多时可改为逐设备锁；业务命令仍并发进入 Core。 */
  private management: Promise<unknown> = Promise.resolve();
  /** 已开始关闭的实例不得再次启动监听。 */
  private closing = false;
  /** 当前时钟与系统接入端口。 */
  private readonly now: () => Date;
  private readonly tailscale: NonNullable<MobileGatewayOptions['tailscale']>;

  /** 读取当前数据根配置；创建对象本身不监听、不写库、不调用外部命令。 */
  constructor(private readonly options: MobileGatewayOptions) {
    this.now = options.now ?? (() => new Date());
    this.tailscale = options.tailscale ?? { host: readMobileTailscaleHost, enable: enableMobileServe, disable: disableMobileServe };
    this.access = options.settings.getJson<MobileAccessState>(mobileSettingKey) ?? { ...mobileDefaultPorts, enabled: false, hostId: randomUUID(), devices: [], serve: null };
    if (!Array.isArray(this.access.devices) || this.access.devices.length > maximumDevices) throw new Error('移动设备配置损坏，拒绝恢复授权。');
  }

  /** 桌面接口沿用 Core 自带的本机令牌、来源限制与只读保护。 */
  registerDesktopRoutes(): void {
    this.options.core.get('/api/mobile', async () => this.snapshot());
    this.options.core.post('/api/mobile/commands', async (request, reply) => {
      try {
        return await this.manage(request.body);
      } catch (error) {
        return reply.code(statusCode(error)).send({ error: 'ZEUS_MOBILE_COMMAND_REJECTED', message: safeError(error) });
      }
    });
  }

  /** 只返回非敏感设备元数据和当前短期配对。 */
  snapshot(): MobileSettingsSnapshot {
    this.expirePairing();
    return {
      configuration: { enabled: this.access.enabled, localPort: this.access.localPort, httpsPort: this.access.httpsPort },
      status: this.status,
      url: this.status === 'online' && this.access.serve ? `https://${this.access.serve.host}` : null,
      error: this.error,
      pairing: this.pairing?.view ?? null,
      devices: this.access.devices.map(({ id, name, createdAt, credentialHash }) => ({ id, name, createdAt, fingerprint: credentialHash.slice(0, 12) })),
    };
  }

  /** 初次启动仅恢复用户已经启用的连接，失败不阻止桌面其他能力。 */
  restore(): Promise<unknown> {
    return this.serialize(() => this.reconcile());
  }

  /** 管理入口仅接受经过公开信封校验的桌面意图。 */
  manage(value: unknown): Promise<MobileSettingsSnapshot> {
    return this.serialize(async () => {
      if (this.options.readOnly || this.closing) throw mobileError('当前宿主不允许修改移动接入。', 503);
      const body = mobileRecord(value);
      const command = parseCommandEnvelope(body.command);
      const input = mobileRecord(body.input);
      const allowed = Object.values(mobileManagementCommands) as string[];
      if (!allowed.includes(command.commandType) || command.actor.kind === 'remote_control' || command.scope.kind !== 'settings' || command.scope.id !== 'mobile' || command.expectedRevision !== null)
        throw mobileError('移动管理命令身份不匹配。');
      if (command.payload.inputSha256 !== hash(canonicalCommandInputJson(input)) || typeof command.payload.operationIdentity !== 'string') throw mobileError('移动管理命令摘要不匹配。');
      this.expirePairing();
      if (command.commandType === mobileManagementCommands.pair) {
        if (Object.keys(input).length) throw mobileError('配对创建不接受额外参数。');
        if (this.status !== 'online' || !this.access.serve) throw mobileError('请先成功启用移动连接。', 409);
        if (this.access.devices.length >= maximumDevices) throw mobileError('设备数量已达上限，请先移除不用的设备。', 409);
        if (this.pairing?.commandId === command.commandId) return this.snapshot();
        const secret = randomBytes(32).toString('base64url');
        const id = randomUUID();
        this.pairing = {
          commandId: command.commandId,
          secret,
          credentialHash: null,
          failures: 0,
          view: {
            id,
            qr: JSON.stringify({ protocol: mobileProtocol, url: `https://${this.access.serve.host}`, pairingId: id, code: secret }),
            code: String(randomInt(1_000_000)).padStart(6, '0'),
            expiresAt: new Date(this.now().getTime() + pairingLifetimeMs).toISOString(),
            device: null,
            status: 'waiting',
          },
        };
        this.options.audit('mobile.pairing.created', null);
        await this.options.db.save();
        return this.snapshot();
      }

      const next: MobileAccessState = { ...this.access, devices: [...this.access.devices] };
      let resolvedPair: PendingPairing | null = null;
      if (command.commandType === mobileManagementCommands.configure) {
        assertKeys(input, ['enabled', 'localPort', 'httpsPort']);
        if (typeof input.enabled !== 'boolean') throw mobileError('启用状态必须为布尔值。');
        next.enabled = input.enabled;
        next.localPort = port(input.localPort);
        next.httpsPort = port(input.httpsPort);
      } else if (command.commandType === mobileManagementCommands.revoke) {
        assertKeys(input, ['deviceId']);
        const deviceId = identity(input.deviceId);
        next.devices = next.devices.filter((device) => device.id !== deviceId);
      } else {
        assertKeys(input, ['pairingId', 'deviceId', 'allow']);
        const replay = this.options.deliveries.get(command.commandId);
        if (!replay && (!this.pairing || this.pairing.view.id !== input.pairingId || this.pairing.view.device?.id !== input.deviceId || this.pairing.view.status !== 'pending' || !this.pairing.credentialHash))
          throw mobileError('配对请求已过期或改变，请重新连接。', 409);
        if (typeof input.allow !== 'boolean') throw mobileError('配对决定无效。');
        resolvedPair = this.pairing;
        if (input.allow && resolvedPair?.view.device && resolvedPair.credentialHash) {
          const device = resolvedPair.view.device;
          next.devices = [...next.devices.filter((entry) => entry.id !== device.id), { id: device.id, name: device.name, createdAt: this.now().toISOString(), credentialHash: resolvedPair.credentialHash }];
        }
      }
      let savingAccess = false;
      try {
        this.options.deliveries.executeCoreApplication({
          envelope: command,
          requestSha256: hash(canonicalCommandInputJson(input)),
          destinationId: 'mobile-access',
          resourceId: 'mobile',
          operationIdentity: String(command.payload.operationIdentity),
          occurredAt: this.now().toISOString(),
          evidence: { source: 'mobile_access', action: command.commandType },
          mutateBusinessState: () => {
            savingAccess = true;
            this.options.settings.setJson(mobileSettingKey, next);
            this.options.audit(command.commandType, typeof input.deviceId === 'string' ? input.deviceId : null);
          },
        });
        savingAccess = true;
        await this.options.db.save();
      } catch (error) {
        if (!savingAccess) throw error;
        const message = '设备授权未能保存。请先在 Mac 处理存储错误。';
        await this.stop(message);
        throw mobileError(this.error ?? message, 503);
      }
      this.access = this.options.settings.getJson<MobileAccessState>(mobileSettingKey)!;
      if (resolvedPair && resolvedPair.view.id === input.pairingId) resolvedPair.view.status = input.allow ? 'approved' : 'rejected';
      for (const [socket, subscription] of this.sockets) if (!this.access.devices.some((device) => device.id === subscription.deviceId)) socket.close(1008, 'Device revoked');
      if (command.commandType === mobileManagementCommands.configure) await this.reconcile();
      return this.snapshot();
    });
  }

  /** 全局连接只发失效通知，当前会话的序号和正文由专属连接接收。 */
  publish(event: { type: string; payload: Record<string, unknown> }): void {
    if (this.sockets.size === 0 || this.options.admissionOpen?.() === false) return;
    const { projectId, conversationId, sequence } = event.payload;
    let invalidation: string | undefined;
    let update: string | null | undefined;
    for (const [socket, subscription] of this.sockets) {
      if (!this.access.devices.some((device) => device.id === subscription.deviceId) || socket.bufferedAmount > 256 * 1024) {
        socket.close(1013, 'Reconnect and refresh');
        continue;
      }
      let message: string | null;
      if (subscription.scope) {
        if (subscription.scope.projectId !== projectId || subscription.scope.conversationId !== conversationId) continue;
        if (update === undefined) {
          const projected = projectMobileConversationEvent(event.type, event.payload, this.options);
          update = projected ? JSON.stringify(projected) : null;
        }
        message = update;
      } else {
        if (!/^(conversation\.|task\.|project\.)/u.test(event.type)) continue;
        invalidation ??= JSON.stringify({ type: event.type, projectId: projectId ?? null, conversationId: conversationId ?? null, sequence: sequence ?? null });
        message = invalidation;
      }
      // 手机的断开和发送失败不能中断 Core 的持久业务事件发布。
      try {
        if (message && socket.readyState === socket.OPEN)
          socket.send(message, (error) => {
            if (error) socket.terminate();
          });
      } catch {
        socket.terminate();
      }
    }
  }

  /** 每台设备保留一个全局连接和一个当前会话连接。 */
  private attachSocket(socket: WebSocket, deviceId: string, scope?: MobileConversationScope): void {
    for (const [current, subscription] of this.sockets) {
      if (subscription.deviceId === deviceId && Boolean(subscription.scope) === Boolean(scope)) {
        this.sockets.delete(current);
        current.close(1000, 'Subscription replaced');
      }
    }
    if (this.sockets.size >= maximumDevices * 2) {
      socket.close(1013, 'Too many connections');
      return;
    }
    this.sockets.set(socket, { deviceId, scope });
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => this.sockets.delete(socket));
    socket.send(JSON.stringify({ type: 'connected', protocol: mobileProtocol, ...scope }));
  }

  /** 关闭不会撤销用户的持久授权，但会立刻关闭网络和本任务代理。 */
  close(): Promise<unknown> {
    this.closing = true;
    return this.serialize(() => this.stop());
  }

  /** 将配置投影到监听和 Serve，任何失败都保持不可连接。 */
  private async reconcile(): Promise<void> {
    this.status = 'disabled';
    this.error = null;
    this.pairing = null;
    try {
      await this.closeListener();
      if (this.options.readOnly || this.closing || this.options.admissionOpen?.() === false) return;
      const previous = this.access.serve;
      if (!this.access.enabled) {
        if (previous) {
          await this.tailscale.disable(previous);
          this.access = { ...this.access, serve: null };
          this.options.settings.setJson(mobileSettingKey, this.access);
          await this.options.db.save();
        }
        return;
      }
      this.status = 'starting';
      const host = await this.tailscale.host(this.access.httpsPort);
      const owner = { host, target: `http://127.0.0.1:${this.access.localPort}`, port: this.access.httpsPort };
      if (previous && (previous.host !== owner.host || previous.target !== owner.target)) await this.tailscale.disable(previous);
      const server = await this.createServer();
      this.server = server;
      await server.listen({ host: '127.0.0.1', port: this.access.localPort });
      await this.tailscale.enable(owner, previous);
      this.access = { ...this.access, serve: owner };
      if (this.closing || this.options.admissionOpen?.() === false) {
        await this.stop();
        return;
      }
      this.options.settings.setJson(mobileSettingKey, this.access);
      await this.options.db.save();
      this.status = 'online';
    } catch (error) {
      if (error instanceof MobileServeSetupError) this.access = { ...this.access, serve: error.owner };
      const cleared = await this.stop(safeError(error));
      if (!cleared && this.access.serve && !this.options.readOnly) {
        try {
          this.options.settings.setJson(mobileSettingKey, this.access);
          await this.options.db.save();
        } catch (saveError) {
          this.error = `${this.error ?? safeError(error)} 清理所需的端口信息未能保存：${safeError(saveError)}`;
        }
      }
    }
  }

  /** 清理监听先于外部配置，Tailscale 故障也不会继续开放旧授权。 */
  private async stop(failure?: string): Promise<boolean> {
    const errors = failure ? [failure] : [];
    this.status = failure ? 'error' : 'disabled';
    this.pairing = null;
    try {
      await this.closeListener();
    } catch (error) {
      errors.push(`本地监听关闭失败：${safeError(error)}`);
    }
    if (this.access.serve && !this.options.readOnly) {
      try {
        await this.tailscale.disable(this.access.serve);
      } catch (error) {
        errors.push(`Tailscale 转发清理失败：${safeError(error)}`);
      }
    }
    this.status = errors.length ? 'error' : 'disabled';
    this.error = errors.join(' ') || null;
    return errors.length === (failure ? 1 : 0);
  }

  /** 显式关闭 WebSocket，避免 HTTP 关闭永久等待长连接。 */
  private async closeListener(): Promise<void> {
    for (const socket of this.sockets.keys()) socket.terminate();
    this.sockets.clear();
    const server = this.server;
    this.server = null;
    if (server) await server.close();
  }

  /** 独立 Fastify 实例只注册设备配对、只读状态和受限业务入口。 */
  private async createServer(): Promise<FastifyInstance> {
    const server = Fastify({ logger: false, bodyLimit: 1024 * 1024, requestTimeout: 15_000 });
    await server.register(websocket, { options: { maxPayload: 16 * 1024 } });
    server.setErrorHandler((error, _request, reply) => reply.code(statusCode(error)).send({ error: 'ZEUS_MOBILE_REQUEST_REJECTED', message: safeError(error) }));
    server.addHook('onRequest', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      reply.header('X-Content-Type-Options', 'nosniff');
      if (this.status !== 'online' || this.closing || this.options.admissionOpen?.() === false) throw mobileError('移动连接尚未就绪，请稍后重试。', 503);
      if (request.headers.origin !== undefined) throw mobileError('此入口只供已配对的原生应用使用。', 403);
      if (request.headers.host !== this.access.serve?.host) throw mobileError('主机地址不匹配。', 403);
    });
    server.get('/mobile/health', async () => ({ protocol: mobileProtocol }));
    server.get('/mobile/session', async (request) => {
      this.authorize(request);
      return { protocol: mobileProtocol, hostId: this.access.hostId, name: hostname(), notifications: false, conversationStreaming: true, transcriptPlacements: true, inheritsNextTurnSettings: true };
    });
    server.post('/mobile/pair', async (request) => this.claim(request.body));
    server.get('/mobile/pair/status', async (request) => {
      this.expirePairing();
      const token = bearer(request);
      const paired = this.access.devices.find((device) => equalHash(device.credentialHash, hash(token)));
      if (paired) return { status: 'approved', deviceId: paired.id };
      if (!this.pairing?.credentialHash || !equalHash(this.pairing.credentialHash, hash(token))) throw mobileError('配对已过期，请重新扫码。', 401);
      return { status: this.pairing.view.status };
    });
    server.get(
      '/mobile/events',
      {
        websocket: true,
        preValidation: async (request) => {
          this.authorize(request);
        },
      },
      (socket, request) => this.attachSocket(socket, this.authorize(request).id),
    );
    server.get<{ Querystring: MobileConversationScope }>(
      '/mobile/conversation-events',
      {
        websocket: true,
        preValidation: async (request) => {
          this.authorize(request);
          const { projectId, conversationId } = request.query;
          if (typeof projectId !== 'string' || typeof conversationId !== 'string' || !this.options.hasConversationStream(projectId, conversationId)) {
            throw mobileError('当前项目没有可订阅的会话。', 404);
          }
        },
      },
      (socket, request) => {
        const { projectId, conversationId } = request.query;
        this.attachSocket(socket, this.authorize(request).id, { projectId, conversationId });
      },
    );
    server.get('/mobile/operations/:operationId', async (request: FastifyRequest<{ Params: { operationId: string } }>) => {
      const device = this.authorize(request);
      const delivery = this.options.deliveries.get(mobileCommandId(device.id, request.params.operationId));
      return { state: delivery ? (delivery.inbox.lastOutcome ?? 'pending') : 'not_found', scopeId: delivery?.inbox.scopeId ?? null };
    });
    server.route({
      method: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      url: '/api/*',
      handler: async (request, reply) => {
        const device = this.authorize(request);
        const path = request.url.split('?')[0];
        if (path.split('/').some((segment) => segment === '.' || segment === '..')) throw mobileError('请求路径无效。');
        const query = isMobileQuery(request.method, path);
        if (request.method === 'GET' && !query) throw mobileError('手机端未开放此查询。', 403);
        if (query && request.method === 'POST' && path.endsWith('/work-item-previews')) {
          validateMobileSelection(request.body);
        }
        const payload = query ? request.body : mobileCommandRequest(device.id, request.method, path, request.body);
        const response = await this.options.core.inject({
          method: request.method as 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
          url: request.url,
          headers: { authorization: `Bearer ${this.options.apiToken}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
        });
        const body: unknown = response.body ? JSON.parse(response.body) : null;
        return reply.code(response.statusCode).send(response.statusCode < 400 && body !== null ? projectMobileResponse(path, body, this.options) : body);
      },
    });
    return server;
  }

  /** 手机先生成随机凭据，仅提交摘要；Mac 确认前不能访问业务。 */
  private claim(value: unknown): { status: string } {
    this.expirePairing();
    const pairing = this.pairing;
    if (!pairing || pairing.failures >= 5) throw mobileError('配对码已失效，请在 Mac 重新生成。', 429);
    const input = mobileRecord(value);
    assertKeys(input, ['code', 'deviceId', 'name', 'credentialHash']);
    const code = typeof input.code === 'string' ? input.code : '';
    if (!equalHash(hash(code), hash(pairing.secret)) && !equalHash(hash(code), hash(pairing.view.code))) {
      pairing.failures += 1;
      throw mobileError('配对码不正确。', 403);
    }
    const deviceId = identity(input.deviceId);
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const credentialHash = input.credentialHash;
    if (!name || name.length > 80 || [...name].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) || typeof credentialHash !== 'string' || !/^[a-f0-9]{64}$/u.test(credentialHash))
      throw mobileError('设备信息无效。');
    if (this.access.devices.some((device) => device.id === deviceId || equalHash(device.credentialHash, credentialHash))) throw mobileError('此安装已配对，请先撤销旧授权。', 409);
    if (pairing.view.device) {
      if (pairing.view.device.id === deviceId && equalHash(pairing.credentialHash ?? '', credentialHash)) return { status: pairing.view.status };
      throw mobileError('配对码已由另一设备使用，请重新生成。', 409);
    }
    pairing.credentialHash = credentialHash;
    pairing.view.device = { id: deviceId, name, fingerprint: credentialHash.slice(0, 12) };
    pairing.view.status = 'pending';
    return { status: 'pending' };
  }

  /** 每次请求重新校验持久授权，已有长连接不等于永久通行。 */
  private authorize(request: FastifyRequest): StoredDevice {
    const digest = hash(bearer(request));
    const device = this.access.devices.find((entry) => equalHash(entry.credentialHash, digest));
    if (!device) throw mobileError('设备未配对或已被撤销，请重新连接。', 401);
    return device;
  }

  /** 到期即移除临时秘密，无需持久化清理任务。 */
  private expirePairing(): void {
    if (this.pairing && Date.parse(this.pairing.view.expiresAt) <= this.now().getTime()) this.pairing = null;
  }

  /** 仅串行配置和设备管理，不阻塞手机业务请求。 */
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const work = this.management.then(operation);
    this.management = work.catch(() => undefined);
    return work;
  }
}

/** 移动令牌必须是固定长度随机值，禁止接受桌面令牌或 URL 查询令牌。 */
function bearer(request: FastifyRequest): string {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(request.headers.authorization ?? '');
  if (!match) throw mobileError('缺少设备访问凭据。', 401);
  return match[1];
}

/** 安装标识只接受 UUID。 */
function identity(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value)) throw mobileError('设备身份无效。');
  return value.toLowerCase();
}

/** 配置仅允许非特权端口。 */
function port(value: unknown): number {
  if (!Number.isInteger(value) || Number(value) < 1024 || Number(value) > 65535) throw mobileError('端口必须在 1024 至 65535 之间。');
  return Number(value);
}

/** 拒绝管理请求中的额外字段。 */
function assertKeys(input: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(input).length !== keys.length || keys.some((key) => !Object.hasOwn(input, key))) throw mobileError('请求字段不符合接口要求。');
}

/** 标准库摘要避免持久化任何可直接使用的凭据。 */
function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** 凭据比较使用固定长度与常量时间比较。 */
function equalHash(left: string, right: string): boolean {
  return /^[a-f0-9]{64}$/u.test(left) && /^[a-f0-9]{64}$/u.test(right) && timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

/** 输出有界错误，避免系统调用对象携带环境变量或凭据。 */
function safeError(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : '移动连接操作失败。';
}

/** 只认可明确的客户端状态码。 */
function statusCode(error: unknown): number {
  const status = error && typeof error === 'object' && 'statusCode' in error ? Number(error.statusCode) : 500;
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}

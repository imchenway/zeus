import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer as createTcpServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { once } from 'node:events';
import WebSocket from 'ws';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { ModelConnectionRecord, ProjectModelSelection } from '../packages/ai-runtime/src/index.js';
import { commandEnvelopeSchemaGeneration, type CommandEnvelope } from '../packages/shared/src/commandEnvelope.js';
import { ArtifactStore, CommandDeliveryRepository, ConversationRepository, ProjectRepository, SettingRepository, createZeusDatabase, type AppendAuditLogInput } from '../packages/storage/src/index.js';
import { mobileManagementCommands, mobileProtocol, type MobileSettingsSnapshot } from '../packages/shared/src/mobile.js';
import { createZeusDataLayout, startZeusLocalServer } from '../packages/local-server/src/index.js';
import {
  IntegrationCommandApplication,
  integrationCommandInputSha256,
  integrationCommandRoutePolicy,
  integrationCommandTypes,
  type IntegrationCommandPayload,
  type IntegrationCommandRequest,
  type IntegrationCommandScopeKind,
  type IntegrationCommandType,
} from '../packages/local-server/src/integrationCommandApplication.js';
import { registerIntegrationCommandRoutes } from '../packages/local-server/src/integrationCommandRoutes.js';
import type { ModelConnectionService, SaveModelConnectionRequest } from '../packages/local-server/src/modelConnectionService.js';
import { createZentaoCredentialService, type ZentaoCredentialService } from '../packages/local-server/src/zentaoCredentialService.js';

const probeRoot = await mkdtemp(join(tmpdir(), 'zeus-integration-command-probe-'));
const observed: Record<string, unknown> = {};
const secretSentinel = 'probe-secret-value-never-persist';
let clockMs = Date.parse('2026-08-21T18:00:00.000Z');

try {
  const db = await createZeusDatabase(join(probeRoot, 'probe.db'));
  const server = Fastify({ logger: false });
  try {
    db.execute(`CREATE TABLE integration_probe_selection (project_id TEXT PRIMARY KEY, selection_json TEXT NOT NULL)`);
    const deliveries = new CommandDeliveryRepository(db);
    const artifacts = new ArtifactStore(db, join(probeRoot, 'artifacts'), () => now().toISOString(), { minimumFreeBytes: 0 });
    const application = new IntegrationCommandApplication({ db, deliveries, artifacts, redactSensitiveText, now, maximumProbeEntries: 4, probeReplayTtlMs: 1_000 });
    /** 用临时数据库和内存凭据验证显式查看密码，不读取系统钥匙串。 */
    const credentialSecrets = new Map<string, string>();
    /** 复用真实凭据服务，验证列表与查看入口的隔离。 */
    const credentials = createZentaoCredentialService({
      settings: new SettingRepository(db),
      secretStore: {
        getSecret: async (account) => credentialSecrets.get(account),
        setSecret: async (account, value) => {
          credentialSecrets.set(account, value);
        },
        deleteSecret: async (account) => {
          credentialSecrets.delete(account);
        },
      },
      save: async () => undefined,
    });
    /** 独立实例用于检查密码保存、查看与清除。 */
    const instance = await credentials.create({ baseUrl: 'https://settings-probe.invalid', account: 'settings-probe', password: secretSentinel });
    assertProbe(!JSON.stringify(await credentials.list()).includes(secretSentinel), '实例列表不得返回密码。');
    assertProbe((await credentials.revealPassword(instance.id)) === secretSentinel, '显式查看必须返回所属实例的已存密码。');
    /** 任意实例标识不能越过存在性验证。 */
    let missingInstanceRejected = false;
    try {
      await credentials.revealPassword('missing');
    } catch {
      missingInstanceRejected = true;
    }
    assertProbe(missingInstanceRejected, '不存在的实例不得用于读取凭据。');
    await credentials.clearPassword(instance.id);
    assertProbe((await credentials.revealPassword(instance.id)) === null, '清除后查看必须返回空值。');
    observed.zentaoPassword = { listRedacted: true, explicitRead: true, missingInstanceRejected, cleared: true };
    const auditEntries: AppendAuditLogInput[] = [];
    const secrets = new Map<string, string>();
    let modelCreateInvocations = 0;
    let modelUpdateInvocations = 0;
    let runtimeRefreshInvocations = 0;
    let diagnoseInvocations = 0;
    let selectionWrites = 0;
    let secretWrites = 0;

    const modelConnections = fakeModelConnectionService({
      onCreate: (id) => {
        modelCreateInvocations += 1;
        return modelRecord(id, 'x'.repeat(1_100_000));
      },
      onUpdate: (_id, input) => {
        modelUpdateInvocations += 1;
        throw Object.assign(new Error(`provider lost response for ${String(input.apiKey)}`), { code: 'ZEUS_PROBE_PROVIDER_LOST' });
      },
      onDiagnose: async () => {
        diagnoseInvocations += 1;
        return { ok: true, stage: 'catalog' as const, code: 'ZEUS_PROBE_OK', message: 'probe ok', checkedAt: now().toISOString(), discoveredModelCount: 1 };
      },
      onSaveSelection: (selection) => {
        selectionWrites += 1;
        db.execute(`INSERT INTO integration_probe_selection (project_id, selection_json) VALUES (?, ?)`, [selection.projectId, JSON.stringify(selection)]);
        return selection;
      },
    });

    registerIntegrationCommandRoutes({
      server,
      application,
      modelConnections,
      zentaoCredentials: fakeZentaoService(),
      projects: { getById: (projectId) => (projectId === 'project-probe' ? ({} as never) : undefined) },
      secretStore: {
        getSecret: async (account) => secrets.get(account),
        setSecret: async (account, value) => {
          secretWrites += 1;
          secrets.set(account, value);
        },
        deleteSecret: async (account) => {
          secrets.delete(account);
        },
      },
      refreshModelRuntime: async () => {
        runtimeRefreshInvocations += 1;
      },
      readSecuritySecrets: async () => ({
        telegramBotToken: presence(secrets.has('telegram.botToken')),
        externalApiKey: presence(secrets.has('external.apiKey')),
      }),
      appendAuditLog: (input) => auditEntries.push({ ...input, createdAt: input.createdAt ?? now().toISOString() }),
      redactSensitiveText,
    });

    const acceptedCreate = commandRequest({
      label: 'model-create-accepted',
      commandType: integrationCommandTypes.modelConnectionCreate,
      scopeKind: 'provider_configuration',
      scopeId: 'model_connection_probe_accepted',
      operationIdentity: 'model_connection_probe_accepted',
      input: { name: 'Probe', baseUrl: 'https://example.invalid/v1', apiKey: secretSentinel },
    });
    const acceptedFirst = await inject('POST', '/api/model-connections', acceptedCreate.body);
    const acceptedReplay = await inject('POST', '/api/model-connections', acceptedCreate.body);
    const acceptedAttempt = requiredAttempt(deliveries, acceptedCreate.commandId);
    const acceptedEvidence = JSON.parse(acceptedAttempt.receipt.evidenceJson) as { resultArtifact?: { contentByteLength?: number; generationId?: string } };
    observed.acceptedExternal = {
      firstStatus: acceptedFirst.statusCode,
      replayStatus: acceptedReplay.statusCode,
      invocations: modelCreateInvocations,
      runtimeRefreshInvocations,
      immutableReplay: acceptedFirst.body.name === acceptedReplay.body.name,
      receiptBytes: Buffer.byteLength(acceptedAttempt.receipt.evidenceJson, 'utf8'),
      artifactContentBytes: acceptedEvidence.resultArtifact?.contentByteLength,
      artifactGeneration: acceptedEvidence.resultArtifact?.generationId,
    };

    const unknownUpdate = commandRequest({
      label: 'model-update-unknown',
      commandType: integrationCommandTypes.modelConnectionUpdate,
      scopeKind: 'provider_configuration',
      scopeId: 'model_connection_probe_accepted',
      operationIdentity: 'model_connection_update_probe_unknown',
      input: { name: 'Probe update', baseUrl: 'https://example.invalid/v1', apiKey: secretSentinel },
    });
    const unknownFirst = await inject('PUT', '/api/model-connections/model_connection_probe_accepted', unknownUpdate.body);
    const unknownReplay = await inject('PUT', '/api/model-connections/model_connection_probe_accepted', unknownUpdate.body);
    const unknownAttempt = requiredAttempt(deliveries, unknownUpdate.commandId);
    observed.unknownExternal = {
      firstCode: unknownFirst.body.error,
      replayCode: unknownReplay.body.error,
      invocations: modelUpdateInvocations,
      outcome: unknownAttempt.receipt.outcome,
      writeMarker: unknownAttempt.attempt.providerWriteStartedAt !== null,
      evidenceRedacted: !unknownAttempt.receipt.evidenceJson.includes(secretSentinel),
    };

    const secretPut = commandRequest({
      label: 'telegram-token-put',
      commandType: integrationCommandTypes.telegramBotTokenPut,
      scopeKind: 'provider_account',
      scopeId: 'telegram.botToken',
      operationIdentity: 'telegram_token_put_probe',
      input: { token: secretSentinel },
    });
    const secretFirst = await inject('PUT', '/api/security/secrets/telegram-bot-token', secretPut.body);
    const secretReplay = await inject('PUT', '/api/security/secrets/telegram-bot-token', secretPut.body);
    observed.secretExternal = { firstStatus: secretFirst.statusCode, replayStatus: secretReplay.statusCode, writes: secretWrites, configured: secretReplay.body.telegramBotToken };

    const selection = commandRequest({
      label: 'project-model-selection',
      commandType: integrationCommandTypes.projectModelSelectionSave,
      scopeKind: 'settings',
      scopeId: 'project_model_selection:project-probe',
      operationIdentity: 'project_model_selection_probe',
      input: { allowedModelRefs: ['connection:model'], defaultModelRef: 'connection:model' },
    });
    const selectionFirst = await inject('PUT', '/api/projects/project-probe/model-selection', selection.body);
    const selectionReplay = await inject('PUT', '/api/projects/project-probe/model-selection', selection.body);
    observed.coreSelection = {
      firstStatus: selectionFirst.statusCode,
      replayStatus: selectionReplay.statusCode,
      writes: selectionWrites,
      receiptOutcome: requiredAttempt(deliveries, selection.commandId).receipt.outcome,
      businessRows: db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM integration_probe_selection`)?.count ?? -1,
    };

    const diagnose = commandRequest({
      label: 'diagnose-probe',
      commandType: integrationCommandTypes.modelConnectionDiagnose,
      scopeKind: 'provider_configuration',
      scopeId: 'model_connection_probe_accepted',
      operationIdentity: 'model_connection_diagnose_probe',
      input: {},
    });
    const diagnoseFirst = await inject('POST', '/api/model-connections/model_connection_probe_accepted/diagnose', diagnose.body);
    const diagnoseReplay = await inject('POST', '/api/model-connections/model_connection_probe_accepted/diagnose', diagnose.body);
    const diagnoseInboxRows = countInbox([diagnose.commandId]);
    clockMs += 2_000;
    const diagnoseAfterTtl = await inject('POST', '/api/model-connections/model_connection_probe_accepted/diagnose', diagnose.body);
    let releaseHeldProbes: ((value: { ok: true }) => void) | undefined;
    const heldProbeResult = new Promise<{ ok: true }>((resolve) => {
      releaseHeldProbes = resolve;
    });
    let heldProbeInvocations = 0;
    const heldProbes = Array.from({ length: 3 }, (_, index) => {
      const request = commandRequest({
        label: `diagnose-capacity-${index}`,
        commandType: integrationCommandTypes.modelConnectionDiagnose,
        scopeKind: 'provider_configuration',
        scopeId: `model_connection_capacity_${index}`,
        operationIdentity: `model_connection_capacity_${index}`,
        input: {},
      });
      const parsed = application.parse<Record<string, never>>({
        value: request.body,
        commandType: integrationCommandTypes.modelConnectionDiagnose,
        scopeKind: 'provider_configuration',
        expectedScopeId: () => `model_connection_capacity_${index}`,
      });
      return application.executeReadOnlyProbe({
        parsed,
        invoke: () => {
          heldProbeInvocations += 1;
          return heldProbeResult;
        },
      });
    });
    const overflowRequest = commandRequest({
      label: 'diagnose-capacity-overflow',
      commandType: integrationCommandTypes.modelConnectionDiagnose,
      scopeKind: 'provider_configuration',
      scopeId: 'model_connection_capacity_overflow',
      operationIdentity: 'model_connection_capacity_overflow',
      input: {},
    });
    const overflowParsed = application.parse<Record<string, never>>({
      value: overflowRequest.body,
      commandType: integrationCommandTypes.modelConnectionDiagnose,
      scopeKind: 'provider_configuration',
      expectedScopeId: () => 'model_connection_capacity_overflow',
    });
    let overflowCode: unknown = null;
    try {
      await application.executeReadOnlyProbe({
        parsed: overflowParsed,
        invoke: async () => {
          heldProbeInvocations += 1;
          return { ok: true as const };
        },
      });
    } catch (error) {
      overflowCode = (error as { code?: unknown }).code;
    }
    const capacityBeforeRelease = application.probeSnapshot();
    releaseHeldProbes?.({ ok: true });
    await Promise.all(heldProbes);
    const capacityAfterRelease = application.probeSnapshot();
    observed.readOnlyProbe = {
      firstStatus: diagnoseFirst.statusCode,
      replayStatus: diagnoseReplay.statusCode,
      afterTtlStatus: diagnoseAfterTtl.statusCode,
      invocations: diagnoseInvocations,
      inboxRows: diagnoseInboxRows,
      policy: integrationCommandRoutePolicy.probeReplay,
      capacity: { overflowCode, heldProbeInvocations, beforeRelease: capacityBeforeRelease, afterRelease: capacityAfterRelease },
    };

    const durableText = db
      .select<{ value: string }>(
        `SELECT envelope_json AS value FROM command_inbox
         UNION ALL SELECT evidence_json AS value FROM command_delivery_receipts`,
      )
      .map((row) => row.value)
      .join('\n');
    const acceptedArtifacts = await Promise.all(
      db.select<{ command_id: string; evidence_json: string }>(`SELECT command_id, evidence_json FROM command_delivery_receipts WHERE outcome = 'accepted'`).flatMap((row) => {
        const evidence = JSON.parse(row.evidence_json) as { resultArtifact?: { sha256?: unknown } };
        return typeof evidence.resultArtifact?.sha256 === 'string'
          ? [
              artifacts
                .readAuthorized({ sha256: evidence.resultArtifact.sha256, owner: { kind: 'command_delivery_result', id: row.command_id }, maximumContentBytes: 8 * 1024 * 1024 })
                .then((stored) => new TextDecoder().decode(stored.bytes)),
            ]
          : [];
      }),
    );
    observed.plaintextPersistence = {
      commandTablesContainSecret: durableText.includes(secretSentinel),
      auditContainsSecret: JSON.stringify(auditEntries).includes(secretSentinel),
      artifactContainsSecret: acceptedArtifacts.some((value) => value.includes(secretSentinel)),
    };
    observed.routeCounts = {
      external: integrationCommandRoutePolicy.externalOperations.length,
      core: integrationCommandRoutePolicy.coreApplications.length,
      readOnlyProbe: integrationCommandRoutePolicy.readOnlyExternalProbes.length,
      total: integrationCommandRoutePolicy.externalOperations.length + integrationCommandRoutePolicy.coreApplications.length + integrationCommandRoutePolicy.readOnlyExternalProbes.length,
    };
    observed.quickCheck = db.get<{ quick_check: string }>('PRAGMA quick_check')?.quick_check ?? null;
    observed.realExternalServicesStarted = false;

    assertProbe(acceptedFirst.statusCode === 201 && acceptedReplay.statusCode === 200 && modelCreateInvocations === 1 && runtimeRefreshInvocations === 1, 'accepted external replay 必须返回不可变结果且不得二次刷新 Provider runtime。');
    assertProbe(
      (acceptedEvidence.resultArtifact?.contentByteLength ?? 0) > 1_000_000 && acceptedEvidence.resultArtifact?.generationId === 'integration-command-result-v1' && Buffer.byteLength(acceptedAttempt.receipt.evidenceJson, 'utf8') < 16_384,
      '大型结果必须进入 ArtifactRef，receipt 只保留有界引用。',
    );
    assertProbe(unknownFirst.body.error === 'ZEUS_INTEGRATION_COMMAND_OUTCOME_UNKNOWN' && unknownReplay.body.error === 'ZEUS_COMMAND_DELIVERY_REPLAY_BLOCKED' && modelUpdateInvocations === 1, 'write marker 后未知必须阻断自动重发。');
    assertProbe(
      unknownAttempt.receipt.outcome === 'outcome_unknown_after_write' && unknownAttempt.attempt.providerWriteStartedAt !== null && !unknownAttempt.receipt.evidenceJson.includes(secretSentinel),
      'unknown 回执必须保留 marker 且对本轮明文做精确脱敏。',
    );
    assertProbe(secretFirst.statusCode === 200 && secretReplay.statusCode === 200 && secretWrites === 1, 'Keychain fake port 的 accepted replay 不得二次写入。');
    assertProbe(
      selectionFirst.statusCode === 200 && selectionReplay.statusCode === 200 && selectionWrites === 1 && (observed.coreSelection as { businessRows: number }).businessRows === 1,
      '项目模型选择与 accepted receipt 必须原子提交且 replay 不重做 mutation。',
    );
    assertProbe(
      diagnoseFirst.statusCode === 200 && diagnoseReplay.statusCode === 200 && diagnoseAfterTtl.statusCode === 200 && diagnoseInvocations === 2 && diagnoseInboxRows === 0,
      '只读外部探针必须有界 TTL replay，且不得写 Command WAL。',
    );
    assertProbe(
      overflowCode === 'ZEUS_INTEGRATION_PROBE_CAPACITY_EXCEEDED' && heldProbeInvocations === 3 && capacityBeforeRelease.active === 3 && capacityBeforeRelease.replayEntries === 1 && capacityAfterRelease.active === 0,
      '只读外部探针必须在访问网络前以 active+replay 的共同硬上限拒绝新 identity。',
    );
    assertProbe(
      !durableText.includes(secretSentinel) && !JSON.stringify(auditEntries).includes(secretSentinel) && acceptedArtifacts.every((value) => !value.includes(secretSentinel)),
      'API key/token/password 明文不得进入 Inbox、Receipt、Audit 或 Artifact。',
    );
    assertProbe((observed.routeCounts as { total: number }).total === 16, 'Integration Credentials/Model Configuration 清单必须精确覆盖 16 个入口。');
    assertProbe(observed.quickCheck === 'ok', '临时 SQLite quick_check 必须通过。');

    observed.mobile = await probeMobileGateway();
    console.log(JSON.stringify({ status: 'passed', observed }, null, 2));

    async function inject(method: 'POST' | 'PUT' | 'DELETE', path: string, body: unknown): Promise<{ statusCode: number; body: Record<string, unknown> }> {
      const response = await server.inject({ method, url: path, payload: body });
      return { statusCode: response.statusCode, body: response.body ? (JSON.parse(response.body) as Record<string, unknown>) : {} };
    }

    function countInbox(commandIds: string[]): number {
      const placeholders = commandIds.map(() => '?').join(', ');
      return db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM command_inbox WHERE command_id IN (${placeholders})`, commandIds)?.count ?? -1;
    }
  } finally {
    await server.close();
    await db.close();
  }
} finally {
  await rm(probeRoot, { recursive: true, force: true });
}

/** 既有集成探针增加真实 Core、SQLite、HTTP 与 WebSocket；仅替换 Tailscale 系统端口。 */
async function probeMobileGateway(): Promise<Record<string, unknown>> {
  const root = join(probeRoot, 'mobile');
  const projectPath = join(root, 'project');
  const layout = createZeusDataLayout(join(root, 'data-root'));
  const databasePath = join(root, 'data-root', 'data', 'zeus.db');
  const apiToken = randomBytes(32).toString('base64url');
  const localPort = await availableMobilePort();
  const host = 'mobile-probe.tailnet.ts.net:8443';
  const systems: string[] = [];
  await mkdir(projectPath, { recursive: true });
  const seed = await createZeusDatabase(databasePath);
  const projectId = 'project_mobile_probe';
  const conversationId = 'conversation_mobile_probe';
  try {
    new ProjectRepository(seed).create({ id: projectId, name: '手机接入探针', localPath: projectPath });
    new ConversationRepository(seed).create({
      id: conversationId,
      projectId,
      title: '只读历史',
      transportKind: 'codex_native',
      providerId: 'codex',
      providerThreadId: 'thread_mobile_probe',
      providerState: 'ready',
      agentKind: 'codex',
      agentTransport: 'app_server',
      nativeSessionId: 'thread_mobile_probe',
    });
    await seed.save();
  } finally {
    await seed.close();
  }
  const running = await startZeusLocalServer({
    dbPath: databasePath,
    dataLayout: layout,
    apiToken,
    projectRoot: projectPath,
    keychainService: 'dev.hypha.zeus.test.mobile-probe',
    telegramToken: '',
    codexNativeEnabled: false,
    codexRuntimeCommandPath: '/usr/bin/false',
    codexHome: join(root, 'codex'),
    codexLegacyImportRoot: join(root, 'empty-legacy'),
    codexConfigImportSourceRoot: join(root, 'empty-config'),
    mobileGatewayRuntime: {
      now,
      tailscale: {
        host: async () => host,
        enable: async (owner) => {
          assertProbe(owner.target === `http://127.0.0.1:${localPort}`, '代理必须只指向本机移动端口。');
          systems.push('enable');
        },
        disable: async () => {
          systems.push('disable');
        },
      },
    },
  });
  let socket: WebSocket | undefined;
  try {
    /** 桌面操作复用公开管理信封，不直接修改设备表。 */
    const admin = async (action: keyof typeof mobileManagementCommands, input: Record<string, unknown>): Promise<MobileSettingsSnapshot> => {
      const id = randomUUID();
      const body = {
        command: {
          schemaGeneration: commandEnvelopeSchemaGeneration,
          commandId: `command_mobile_probe_${id}`,
          commandType: mobileManagementCommands[action],
          actor: { kind: 'local_api', id: 'mobile-probe' },
          scope: { kind: 'settings', id: 'mobile' },
          expectedRevision: null,
          idempotencyKey: id,
          issuedAt: now().toISOString(),
          payload: { operationIdentity: id, inputSha256: integrationCommandInputSha256(input) },
        },
        input,
      };
      const result = await running.server.inject({ method: 'POST', url: '/api/mobile/commands', headers: { authorization: `Bearer ${apiToken}` }, payload: body });
      assertProbe(result.statusCode === 200, `桌面管理失败：${result.body}`);
      return result.json<MobileSettingsSnapshot>();
    };
    /** 手机请求只发送设备凭据，原始主机头模拟 Tailscale HTTP 代理。 */
    const call = (path: string, token?: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) =>
      mobileHttp(localPort, path, method, { Host: host, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body);
    const enabled = await admin('configure', { enabled: true, localPort, httpsPort: 8443 });
    assertProbe(enabled.status === 'online', '移动服务必须在实际监听后才报告在线。');
    assertProbe((await call('/mobile/health')).body.protocol === mobileProtocol, '原生协议握手必须匹配。');
    assertProbe((await call('/api/projects')).status === 401 && (await call('/api/projects', apiToken)).status === 401, '匿名和桌面令牌均不能进入手机业务入口。');
    assertProbe((await call('/mobile/health', undefined, 'GET', undefined, { Origin: 'https://evil.invalid' })).status === 403, '浏览器来源不能使用移动原生入口。');
    assertProbe((await call('/mobile/health', undefined, 'GET', undefined, { Host: 'evil.invalid' })).status === 403, '错误 Host 必须失败关闭。');

    const expired = await admin('pair', {});
    clockMs += 300_001;
    const token = randomBytes(32).toString('base64url');
    const deviceId = randomUUID();
    const credentialHash = createHash('sha256').update(token).digest('hex');
    /** 只传入令牌摘要，桌面批准前无法读取业务数据。 */
    const claimBody = (code: string) => ({ code, deviceId, name: '探针 iPhone', credentialHash });
    assertProbe((await call('/mobile/pair', undefined, 'POST', claimBody(expired.pairing!.code))).status === 429, '五分钟配对码必须过期。');
    const guessed = await admin('pair', {});
    const wrongCode = guessed.pairing!.code === '000000' ? '111111' : '000000';
    for (let attempt = 0; attempt < 5; attempt += 1) assertProbe((await call('/mobile/pair', undefined, 'POST', claimBody(wrongCode))).status === 403, '短码错误必须累计全局尝试次数。');
    assertProbe((await call('/mobile/pair', undefined, 'POST', claimBody(guessed.pairing!.code))).status === 429, '五次失败后必须由桌面重新生成。');
    const pairing = await admin('pair', {});
    const qr = JSON.parse(pairing.pairing!.qr) as { code: string };
    assertProbe((await call('/mobile/pair', undefined, 'POST', claimBody(qr.code))).body.status === 'pending', '有效二维码仍必须等待桌面批准。');
    assertProbe((await call('/api/projects', token)).status === 401, '待批准设备不能读取项目。');
    const approved = await admin('resolve', { pairingId: pairing.pairing!.id, deviceId, allow: true });
    assertProbe(approved.devices.length === 1 && !JSON.stringify(approved).includes(credentialHash), '桌面状态只显示设备元数据。');
    assertProbe((await call('/mobile/pair/status', token)).body.status === 'approved', '批准后手机才能完成配对。');
    assertProbe((await call('/mobile/session', token)).body.hostId, '认证会话必须具有稳定主机身份。');
    const projects = await call('/api/projects', token);
    assertProbe(projects.status === 200 && Array.isArray(projects.body) && !JSON.stringify(projects.body).includes(projectPath), '移动项目查询必须删除本机路径。');
    for (const path of ['/api/model-connections', '/api/security/secrets', '/api/mobile', '/api/settings/export', '/api/runtime/sessions']) assertProbe((await call(path, token)).status === 403, `未允许接口必须拒绝：${path}`);

    socket = new WebSocket(`ws://127.0.0.1:${localPort}/mobile/events`, { headers: { Host: host, Authorization: `Bearer ${token}` }, handshakeTimeout: 5_000 });
    await once(socket, 'open');
    const observedEvent = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('移动事件未在期限内到达。')), 5_000);
      socket!.on('message', (value) => {
        const event = JSON.parse(String(value)) as { type: string };
        if (event.type.startsWith('task.')) {
          clearTimeout(timer);
          resolve(event.type);
        }
      });
    });
    const operationId = randomUUID();
    const operation = { operationId, issuedAt: now().toISOString(), input: { projectId, title: '手机创建的真实任务', taskType: 'requirement', priority: 'p2', description: '重复发送只创建一次' } };
    const created = await call('/api/tasks', token, 'POST', operation);
    assertProbe(created.status === 201, `手机创建必须进入真实 Core：${JSON.stringify(created.body)}`);
    const replay = await call('/api/tasks', token, 'POST', operation);
    const taskId = String(created.body.id);
    assertProbe(replay.status === 201 && replay.body.id === taskId, '同设备重复操作必须复用原任务。');
    const listed = await call(`/api/tasks?projectId=${projectId}`, token);
    assertProbe(Array.isArray(listed.body) && listed.body.length === 1, '重复请求不能创建第二个任务。');
    assertProbe((await call(`/mobile/operations/${operationId}`, token)).body.state === 'accepted', '手机必须能查询持久命令回执。');
    const changed = await call(`/api/tasks/${taskId}`, token, 'PATCH', { operationId: randomUUID(), issuedAt: now().toISOString(), input: { title: '手机编辑后', expectedUpdatedAt: created.body.updatedAt } });
    assertProbe(changed.status === 200 && changed.body.title === '手机编辑后', `手机更新必须进入真实 Core：${JSON.stringify(changed.body)}`);
    assertProbe((await call('/api/tasks', token, 'POST', { ...operation, input: { ...operation.input, title: '篡改同一操作' } })).status >= 400, '相同操作身份不能换业务输入。');
    assertProbe((await call(`/api/tasks/${taskId}/work-item-previews`, token, 'POST', { employeeId: 'probe', supplementalAttachments: [{ localPath: '/etc/passwd' }] })).status === 400, '嵌套附件不能读取 Mac 任意文件。');
    assertProbe(
      (await call(`/api/tasks/${taskId}/work-items`, token, 'POST', { operationId: randomUUID(), issuedAt: now().toISOString(), input: { selection: { employeeId: 'probe', promptOverride: 'bypass' } } })).status === 400,
      '派发与预览必须共用选择白名单。',
    );
    const conversationPath = `/api/projects/${projectId}/conversations/${conversationId}`;
    assertProbe((await call(`${conversationPath}/readable-snapshot`, token)).status === 200, '手机必须能读取既有会话快照。');
    const acknowledgement = await call(`${conversationPath}/attention-acknowledgement`, token, 'PUT', { operationId: randomUUID(), issuedAt: now().toISOString(), expectedRevision: 0, input: { expectedRevision: 0 } });
    assertProbe(acknowledgement.status === 200, `已读确认必须使用真实修订入口：${JSON.stringify(acknowledgement.body)}`);
    const eventType = await observedEvent;
    const closed = once(socket, 'close');
    await admin('revoke', { deviceId });
    await closed;
    assertProbe((await call('/api/projects', token)).status === 401, '撤销后旧令牌必须立即失效。');
    const exported = await running.server.inject({ method: 'GET', url: '/api/settings/export', headers: { authorization: `Bearer ${apiToken}` } });
    assertProbe(!exported.body.includes(credentialHash) && !exported.body.includes('mobile.access'), '移动授权不得进入通用设置导出。');
    await admin('configure', { enabled: false, localPort, httpsPort: 8443 });
    const durable = await readFile(databasePath);
    assertProbe(!durable.includes(Buffer.from(token)) && !durable.includes(Buffer.from(qr.code)) && !durable.includes(Buffer.from(apiToken)), '数据库不得保存配对秘密、设备令牌或桌面令牌。');
    return {
      realCore: true,
      realHttpAndWebSocket: true,
      taskReplay: true,
      expiredPairing: true,
      shortCodeLimit: true,
      revokedSocket: true,
      privatePathsRemoved: true,
      eventType,
      tailscaleSystemPortReplaced: true,
      realProviderStarted: false,
      systemOperations: systems,
    };
  } finally {
    socket?.terminate();
    await running.prepareForShutdown();
    await running.close();
  }
}

/** 临时保留系统分配端口后释放，真实网关随后在相同本机端口监听。 */
async function availableMobilePort(): Promise<number> {
  const server = createTcpServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assertProbe(address && typeof address !== 'string', '未获得临时移动端口。');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

/** 真实 HTTP 客户端显式传入代理 Host，限制响应大小和等待时间。 */
function mobileHttp(port: number, path: string, method: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const request = httpRequest({ host: '127.0.0.1', port, path, method, headers: { ...headers, ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': String(bytes.length) } : {}) } }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) request.destroy(new Error('移动探针响应超过上限。'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> });
        } catch (error) {
          reject(error);
        }
      });
      response.on('error', reject);
    });
    request.setTimeout(15_000, () => request.destroy(new Error('移动探针请求超时。')));
    request.on('error', reject);
    request.end(bytes);
  });
}

function fakeModelConnectionService(options: {
  onCreate(id: string, input: SaveModelConnectionRequest): ModelConnectionRecord;
  onUpdate(id: string, input: SaveModelConnectionRequest): ModelConnectionRecord;
  onDiagnose(): ReturnType<ModelConnectionService['diagnose']>;
  onSaveSelection(selection: ProjectModelSelection): ProjectModelSelection;
}): ModelConnectionService {
  return {
    listMetadata: () => [],
    list: async () => [],
    get: async (id) => modelRecord(id, 'Probe'),
    create: async (input) => options.onCreate('model_connection_legacy_probe', input),
    createWithId: async (id, input) => options.onCreate(id, input),
    update: async (id, input) => options.onUpdate(id, input),
    remove: async () => undefined,
    clearApiKey: async (id) => modelRecord(id, 'Probe'),
    refreshModels: async (id) => ({ connection: modelRecord(id, 'Probe'), discoveredModelIds: [], addedModelIds: [], checkedAt: now().toISOString() }),
    diagnose: async () => options.onDiagnose(),
    listSelectableModels: async () => [],
    getProjectSelection: async (projectId) => ({ projectId, allowedModelRefs: [], defaultModelRef: null }),
    prepareProjectSelection: async (projectId, value) => {
      const candidate = value as { allowedModelRefs?: unknown; defaultModelRef?: unknown };
      const allowedModelRefs = Array.isArray(candidate.allowedModelRefs) ? candidate.allowedModelRefs.filter((entry): entry is string => typeof entry === 'string') : [];
      return { projectId, allowedModelRefs, defaultModelRef: typeof candidate.defaultModelRef === 'string' ? candidate.defaultModelRef : null };
    },
    savePreparedProjectSelectionInCurrentTransaction: options.onSaveSelection,
    saveProjectSelection: async (projectId, value) => {
      const selection = await fakeModelConnectionService(options).prepareProjectSelection(projectId, value);
      return options.onSaveSelection(selection);
    },
    loadRuntimeConnections: async () => [],
  };
}

function fakeZentaoService(): ZentaoCredentialService {
  const record = (id: string) => ({ id, host: 'https://zentao.invalid', basePath: '', account: 'probe', passwordConfigured: true, createdAt: now().toISOString(), updatedAt: now().toISOString() });
  return {
    list: async () => [],
    get: async (id) => record(id),
    create: async () => record('zentao_instance_legacy_probe'),
    createWithId: async (id) => record(id),
    update: async (id) => record(id),
    remove: async () => undefined,
    clearPassword: async (id) => ({ ...record(id), passwordConfigured: false }),
    revealPassword: async () => null,
    verify: async () => ({ ok: true, code: 'verified', checkedAt: now().toISOString(), message: 'probe verified' }),
  };
}

function modelRecord(id: string, name: string): ModelConnectionRecord {
  return { id, name, templateId: 'custom', baseUrl: 'https://example.invalid/v1', modelsPath: '/models', enabled: true, apiKeyConfigured: true, models: [], createdAt: now().toISOString(), updatedAt: now().toISOString() };
}

function commandRequest<TInput extends object>(input: {
  label: string;
  commandType: IntegrationCommandType;
  scopeKind: IntegrationCommandScopeKind;
  scopeId: string;
  operationIdentity: string;
  input: TInput;
}): { commandId: string; body: IntegrationCommandRequest<TInput> } {
  const commandId = `command_integration_probe_${input.label}`;
  const payload: IntegrationCommandPayload = { operationIdentity: input.operationIdentity, inputSha256: integrationCommandInputSha256(input.input) };
  const command: CommandEnvelope<IntegrationCommandPayload> = {
    schemaGeneration: commandEnvelopeSchemaGeneration,
    commandId,
    commandType: input.commandType,
    actor: { kind: 'local_api', id: 'integration-command-probe' },
    scope: { kind: input.scopeKind, id: input.scopeId },
    expectedRevision: null,
    idempotencyKey: `${input.commandType}:${input.operationIdentity}`,
    issuedAt: now().toISOString(),
    payload,
  };
  return { commandId, body: { command, input: input.input } };
}

function requiredAttempt(deliveries: CommandDeliveryRepository, commandId: string) {
  const attempt = deliveries.get(commandId)?.attempts.at(-1);
  if (!attempt?.receipt) throw new Error(`Missing durable attempt for ${commandId}.`);
  return { attempt, receipt: attempt.receipt };
}

function presence(configured: boolean) {
  return { configured, label: configured ? ('已安全保存' as const) : ('未配置' as const) };
}

function now(): Date {
  return new Date(clockMs);
}

function redactSensitiveText(value: string): { text: string } {
  return { text: value.replaceAll(secretSentinel, '[REDACTED]') };
}

function assertProbe(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Integration command verifier failed: ${message}`);
}

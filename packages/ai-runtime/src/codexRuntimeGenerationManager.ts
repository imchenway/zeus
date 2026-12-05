import {
  type CodexAppServerEvent,
  type CodexAppServerManager,
  type CodexCapabilitiesSnapshot,
  type CodexRuntimeActivationInput,
  type CodexRuntimeMaintenanceControl,
  type CodexRpcRetryProgress,
  type CodexServerRequestResponse,
  type CodexTransportState,
  createCodexAppServerManager,
  type ExternalAgentImportEvent,
} from './codexAppServerManager.js';
import { spawnManagedProcess } from './managedProcess.js';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { resolveCliSearchPath } from './cliSearchPath.js';

interface RuntimeEntry {
  manager: ReturnType<typeof createCodexAppServerManager>;
  commandPath: string;
  externalAgentHome: string | null;
  remoteControl: boolean;
  capabilities: CodexCapabilitiesSnapshot;
  threads: Set<string>;
  activeTurns: Map<string, string>;
  completedTurns: Set<string>;
  activeGoals: Set<string>;
  pendingRequests: Map<string, { generationId: string; threadId: string | null }>;
  unsubscribe: () => void;
  unsubscribeExternalImport: () => void;
  unsubscribeRpcRetry: () => void;
  activationSequence: number;
  inFlightWrites: number;
  closing: boolean;
  closePromise: Promise<void> | null;
}

interface RuntimeLease {
  entry: RuntimeEntry;
  release(): void;
}

/** 只在真实配置声明了 node_repl 时覆盖其环境，避免凭空创建不完整的 MCP server。 */
function nodeReplToolRuntimeFlags(codexHome: string | undefined, toolRuntimeCodexHome: string | undefined): string[] {
  if (!toolRuntimeCodexHome) return [];
  if (!codexHome || !isAbsolute(codexHome) || !isAbsolute(toolRuntimeCodexHome)) {
    throw managerError('ZEUS_CODEX_TOOL_HOME_INVALID', 'Codex tool runtime home and provider home must be absolute paths.');
  }
  const providerRoot = resolve(codexHome);
  const toolRoot = resolve(toolRuntimeCodexHome);
  if (isSameOrInside(providerRoot, toolRoot) || isSameOrInside(toolRoot, providerRoot)) {
    throw managerError('ZEUS_CODEX_TOOL_HOME_INVALID', 'Codex tool runtime home must be isolated from the provider home.');
  }
  if (!configDeclaresNodeRepl(providerRoot)) return [];
  mkdirSync(toolRoot, { recursive: true, mode: 0o700 });
  return ['-c', `mcp_servers.node_repl.env.CODEX_HOME=${JSON.stringify(toolRoot)}`];
}

function isSameOrInside(parent: string, candidate: string): boolean {
  const pathFromParent = relative(parent, candidate);
  return pathFromParent === '' || (pathFromParent !== '..' && !pathFromParent.startsWith(`..${sep}`) && !isAbsolute(pathFromParent));
}

function configDeclaresNodeRepl(codexHome: string): boolean {
  let fileDescriptor: number;
  try {
    fileDescriptor = openSync(join(codexHome, 'config.toml'), constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return false;
  }
  try {
    const stat = fstatSync(fileDescriptor);
    if (!stat.isFile() || stat.size <= 0 || stat.size > 4 * 1024 * 1024) return false;
    const config = readFileSync(fileDescriptor, 'utf8');
    return /^\s*\[\s*mcp_servers\.(?:node_repl|"node_repl")(?:\.[^\x5d]+)?\s*\]\s*(?:#.*)?$/mu.test(config);
  } catch {
    return false;
  } finally {
    closeSync(fileDescriptor);
  }
}

const supportedServerRequestMethods = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'item/tool/requestUserInput',
  'mcpServer/elicitation/request',
  'item/tool/call',
]);

/**
 * 让一个执行宿主同时持有多个 Codex app-server。
 * 新线程进入配置匹配的当前运行时；已经绑定的线程继续由持有 writer 的原运行时处理，直至该进程完全退出并释放锁。
 */
export function createCodexRuntimeGenerationManager(
  options: {
    accountFingerprintSalt?: string;
    codexHome?: string;
    toolRuntimeCodexHome?: string;
    runtimeEnvironment?: Record<string, string>;
    /** 固定 Main 能力负责 Windows daemon，普通 Provider 进程仍受 Core Job 管理。 */
    ensureRemoteControlDaemon?: (retryProxyHandoff: boolean) => Promise<{ socketPath: string }>;
    providerVersionProbe?: (commandPath: string) => Promise<string | null>;
    /** 目录检查间隔；官方组件仍自行决定是否需要联网。 */
    modelCatalogRefreshIntervalMs?: number;
  } = {},
): CodexAppServerManager {
  const entries = new Set<RuntimeEntry>();
  const entriesByGeneration = new Map<string, RuntimeEntry>();
  const entriesByThread = new Map<string, RuntimeEntry>();
  const threadHandoffChains = new Map<string, Promise<void>>();
  const listeners = new Set<(event: CodexAppServerEvent) => void | Promise<void>>();
  const externalImportListeners = new Set<(event: ExternalAgentImportEvent) => void>();
  const rpcRetryListeners = new Set<(event: CodexRpcRetryProgress) => void>();
  let activeEntry: RuntimeEntry | null = null;
  let preparingForShutdown = false;
  let closePromise: Promise<void> | null = null;
  let activationChain: Promise<unknown> = Promise.resolve();
  let activationSequence = 0;
  /** 已请求的接管模式独立于启动成功状态，失败后仍约束后续线程的传输选择。 */
  let remoteControlEnabled = false;
  /** 维护窗口只阻止写操作，账号和状态读取仍可完成。 */
  let maintenanceActive = false;
  /** 已接收但尚未取得空闲窗口的维护请求；排队期间允许现有工作自然收口。 */
  let maintenancePending = false;
  /** 维护请求已经走完既有激活链，可以在运行态空闲时原子取得门禁。 */
  let maintenanceReady = false;
  /** 唤醒取得维护门禁的排队请求。 */
  let resolveMaintenanceReady: (() => void) | null = null;
  /** 关闭运行管理器时结束仍在等待的维护请求。 */
  let rejectMaintenanceReady: ((error: Error) => void) | null = null;
  /** 仅在活动世代变化后重新通知窗口，保留相同目录内的读取缓存。 */
  let publishedModelGeneration: string | null = null;
  /** 下一次后台目录检查的定时器。 */
  let modelCatalogTimer: ReturnType<typeof setTimeout> | null = null;
  /** 后台每五分钟检查一次；登录和账号变化仍触发及时检查。 */
  const modelCatalogRefreshIntervalMs = Math.max(100, options.modelCatalogRefreshIntervalMs ?? 5 * 60_000);

  /** 合并登录通知和定时检查，关闭时不再派生后台请求。 */
  function scheduleModelCatalogRefresh(delayMs = modelCatalogRefreshIntervalMs): void {
    if (preparingForShutdown) return;
    if (modelCatalogTimer) clearTimeout(modelCatalogTimer);
    modelCatalogTimer = setTimeout(() => {
      modelCatalogTimer = null;
      const entry = activeEntry;
      if (!entry || entry.manager.getState().type !== 'ready') {
        scheduleModelCatalogRefresh();
        return;
      }
      void entry.manager
        .refreshModels()
        .catch(() => undefined)
        .finally(() => {
          // 新连接或账号通知已经安排了更早检查时，保留已有计划。
          if (!modelCatalogTimer && !preparingForShutdown) scheduleModelCatalogRefresh();
        });
    }, delayMs);
    modelCatalogTimer.unref();
  }

  function requireActiveEntry(): RuntimeEntry {
    if (!activeEntry || preparingForShutdown) throw managerError('ZEUS_CODEX_NOT_READY', 'Codex runtime generation manager is not ready.');
    return activeEntry;
  }

  /** 只有真实写入、活动轮次、活动目标或待处理交互会占用运行世代。 */
  function hasActiveWork(): boolean {
    return [...entries].some((entry) => entry.inFlightWrites > 0 || entry.activeTurns.size > 0 || entry.activeGoals.size > 0 || entry.pendingRequests.size > 0);
  }

  /** 最后一份活动工作收口时同步取得维护门禁，避免新写入插入更新切换。 */
  function acquireQueuedMaintenanceIfIdle(): boolean {
    if (!maintenancePending || !maintenanceReady || maintenanceActive || hasActiveWork()) return false;
    maintenanceActive = true;
    /** 先清空回调，再唤醒请求，避免完成路径重复触发。 */
    const resolveReady = resolveMaintenanceReady;
    resolveMaintenanceReady = null;
    rejectMaintenanceReady = null;
    resolveReady?.();
    return true;
  }

  /** 关闭期间拒绝排队维护，不能让调用方无限等待已退出的运行管理器。 */
  function rejectQueuedMaintenance(error: Error): void {
    /** 先清空回调，再把关闭原因交还唯一等待者。 */
    const rejectReady = rejectMaintenanceReady;
    resolveMaintenanceReady = null;
    rejectMaintenanceReady = null;
    rejectReady?.(error);
  }

  function rememberGeneration(entry: RuntimeEntry, generationId: string): void {
    for (const [knownGenerationId, knownEntry] of entriesByGeneration) {
      if (knownEntry === entry && knownGenerationId !== generationId) entriesByGeneration.delete(knownGenerationId);
    }
    entriesByGeneration.set(generationId, entry);
    if (entry.capabilities.generationId !== generationId) {
      const state = entry.manager.getState();
      if (state.type === 'ready' && state.generationId === generationId) entry.capabilities = state.capabilities;
    }
  }

  function entryGeneration(entry: RuntimeEntry): string | null {
    const state = entry.manager.getState();
    if (state.type === 'idle' || state.type === 'closed') return null;
    rememberGeneration(entry, state.generationId);
    return state.generationId;
  }

  function routeThread(threadId: string): RuntimeEntry {
    const mapped = entriesByThread.get(threadId);
    if (mapped && mapped.manager.getState().type !== 'closed') return mapped;
    if (mapped) entriesByThread.delete(threadId);
    return requireActiveEntry();
  }

  function bindThread(entry: RuntimeEntry, threadId: string): void {
    const previous = entriesByThread.get(threadId);
    previous?.threads.delete(threadId);
    entriesByThread.set(threadId, entry);
    entry.threads.add(threadId);
  }

  function sameRuntimeIdentity(
    entry: RuntimeEntry,
    input: {
      commandPath: string;
      externalAgentHome: string | null;
      remoteControl: boolean;
    },
  ): boolean {
    return entry.commandPath === input.commandPath && entry.externalAgentHome === input.externalAgentHome && entry.remoteControl === input.remoteControl;
  }

  function entryMatchesRuntime(
    entry: RuntimeEntry,
    input: {
      commandPath: string;
      externalAgentHome: string | null;
      remoteControl: boolean;
    },
  ): boolean {
    return !entry.closing && entry.manager.getState().type !== 'closed' && sameRuntimeIdentity(entry, input);
  }

  function retainEntry(entry: RuntimeEntry): RuntimeLease {
    if (maintenanceActive) throw managerError('ZEUS_CODEX_MAINTENANCE_IN_PROGRESS', 'Codex 正在更新，请稍后再开始或继续任务。');
    if (entry.closing || entry.manager.getState().type === 'closed') {
      throw managerError('ZEUS_CODEX_GENERATION_EXITED', 'Codex runtime generation closed before the writer operation could start.');
    }
    entry.inFlightWrites += 1;
    let released = false;
    return {
      entry,
      release() {
        if (released) return;
        released = true;
        entry.inFlightWrites -= 1;
        void tryDrain(entry);
      },
    };
  }

  function promoteEntry(entry: RuntimeEntry, requestedRemoteControl: boolean): void {
    const previous = activeEntry;
    activeEntry = entry;
    entry.activationSequence = ++activationSequence;
    if (requestedRemoteControl) remoteControlEnabled = true;
    if (publishedModelGeneration !== entry.capabilities.generationId) {
      publishedModelGeneration = entry.capabilities.generationId;
      entry.manager.publishCurrentModelCatalog();
    }
    if (previous && previous !== entry) void tryDrain(previous);
    if (previous !== entry || !modelCatalogTimer) scheduleModelCatalogRefresh(1_000);
  }

  function serializeThreadHandoff<T>(threadId: string, operation: () => Promise<T>): Promise<T> {
    const previous = threadHandoffChains.get(threadId) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const tracked = result
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (threadHandoffChains.get(threadId) === tracked) threadHandoffChains.delete(threadId);
      });
    threadHandoffChains.set(threadId, tracked);
    return result;
  }

  /** 线程只认仍在运行的同身份实例；没有可用实例时才激活新世代，避免同名线程落在两个进程上。 */
  function acquireRuntimeForThread(): Promise<RuntimeLease> {
    const acquisition = activationChain.then(async () => {
      const current = requireActiveEntry();
      await activate({
        commandPath: current.commandPath,
        ...(current.externalAgentHome ? { externalAgentHome: current.externalAgentHome } : {}),
        remoteControl: remoteControlEnabled,
      });
      return retainEntry(requireActiveEntry());
    });
    activationChain = acquisition.then(
      () => undefined,
      () => undefined,
    );
    return acquisition;
  }

  async function acquireThreadLease(threadId: string): Promise<{ lease: RuntimeLease; needsResume: boolean }> {
    let mapped = entriesByThread.get(threadId);
    if (mapped?.closing) await mapped.closePromise;
    mapped = entriesByThread.get(threadId);
    if (mapped && !mapped.closing && mapped.manager.getState().type !== 'closed') {
      return { lease: retainEntry(mapped), needsResume: false };
    }
    if (mapped) entriesByThread.delete(threadId);
    return { lease: await acquireRuntimeForThread(), needsResume: true };
  }

  function withThreadOwner<T>(threadId: string, cwd: string | undefined, operation: (entry: RuntimeEntry) => Promise<T>): Promise<T> {
    return serializeThreadHandoff(threadId, async () => {
      const acquired = await acquireThreadLease(threadId);
      const { entry } = acquired.lease;
      try {
        if (acquired.needsResume) {
          await entry.manager.resumeThread({
            threadId,
            ...(cwd ? { cwd } : {}),
          });
          bindThread(entry, threadId);
          await syncThreadGoalPin(entry, threadId);
        }
        return await operation(entry);
      } finally {
        acquired.lease.release();
      }
    });
  }

  async function syncThreadGoalPin(entry: RuntimeEntry, threadId: string): Promise<void> {
    if (!entry.capabilities.goals.supported || !entry.capabilities.goals.enabled) return;
    const goal = await entry.manager.readThreadGoal({ threadId }).catch(() => null);
    if (goal?.status === 'active') entry.activeGoals.add(threadId);
    else entry.activeGoals.delete(threadId);
  }

  function forwardEvent(entry: RuntimeEntry, event: CodexAppServerEvent): void | Promise<void> {
    rememberGeneration(entry, event.generationId);
    if (event.method === 'zeus/models/updated') {
      const state = entry.manager.getState();
      if (state.type === 'ready') entry.capabilities = state.capabilities;
    }
    if (entry === activeEntry && (event.method === 'account/updated' || event.method === 'account/login/completed')) scheduleModelCatalogRefresh(100);
    const params = isRecord(event.params) ? event.params : {};
    const threadId = typeof params.threadId === 'string' ? params.threadId : null;
    if (threadId) bindThread(entry, threadId);
    if (event.method === 'turn/started' && threadId) {
      const turn = isRecord(params.turn) ? params.turn : {};
      const turnId = typeof turn.id === 'string' ? turn.id : typeof params.turnId === 'string' ? params.turnId : null;
      if (turnId && !entry.completedTurns.has(turnKey(threadId, turnId))) entry.activeTurns.set(threadId, turnId);
    }
    if (event.requestId !== undefined && supportedServerRequestMethods.has(event.method)) {
      entry.pendingRequests.set(requestKey(event.generationId, event.requestId), {
        generationId: event.generationId,
        threadId,
      });
    }
    if (event.method === 'serverRequest/resolved') {
      const resolvedRequestId = typeof params.requestId === 'string' || typeof params.requestId === 'number' ? params.requestId : null;
      if (resolvedRequestId !== null) entry.pendingRequests.delete(requestKey(event.generationId, resolvedRequestId));
      void tryDrain(entry);
    }
    if (event.method === 'turn/completed' && threadId) {
      const turn = isRecord(params.turn) ? params.turn : {};
      const turnId = typeof turn.id === 'string' ? turn.id : typeof params.turnId === 'string' ? params.turnId : entry.activeTurns.get(threadId);
      if (turnId) {
        const identity = turnKey(threadId, turnId);
        entry.completedTurns.add(identity);
        const cleanup = setTimeout(() => entry.completedTurns.delete(identity), 60_000);
        cleanup.unref();
      }
      entry.activeTurns.delete(threadId);
      for (const [key, request] of entry.pendingRequests) {
        if (request.threadId === threadId) entry.pendingRequests.delete(key);
      }
      void tryDrain(entry);
    }
    if (event.method === 'thread/goal/updated' && threadId) {
      const goal = isRecord(params.goal) ? params.goal : {};
      if (goal.status === 'active') entry.activeGoals.add(threadId);
      else {
        entry.activeGoals.delete(threadId);
        void tryDrain(entry);
      }
    }
    if (event.method === 'thread/goal/cleared' && threadId) {
      entry.activeGoals.delete(threadId);
      void tryDrain(entry);
    }
    const pendingDeliveries: Promise<void>[] = [];
    for (const listener of listeners) {
      try {
        const delivery = listener(event);
        if (delivery && typeof delivery.then === 'function') pendingDeliveries.push(delivery);
      } catch {
        // 单个消费者异常不能中断其他世代的事件转发。
      }
    }
    if (pendingDeliveries.length > 0) return Promise.allSettled(pendingDeliveries).then(() => undefined);
  }

  function forwardExternalImport(event: ExternalAgentImportEvent): void {
    for (const listener of externalImportListeners) {
      try {
        listener(event);
      } catch {
        // 导入事件消费者之间保持隔离。
      }
    }
  }

  function forwardRpcRetry(event: CodexRpcRetryProgress): void {
    for (const listener of rpcRetryListeners) {
      try {
        listener(event);
      } catch {
        // 重试进度不参与运行时所有权；单个展示消费者失败不能改变 RPC 生命周期。
      }
    }
  }

  /** 按当前配置复用或建立运行实例，启动失败不改变已请求的接管模式。 */
  async function activate(input: CodexRuntimeActivationInput, forceFreshGeneration = false): Promise<CodexCapabilitiesSnapshot> {
    if (preparingForShutdown) throw managerError('ZEUS_CODEX_CLOSED', 'Codex runtime generation manager is closing.');
    // 启动回执失败时 daemon 仍可能持有线程；后续省略配置的恢复必须沿用同一传输，不能另起 stdio writer。
    if (input.remoteControl === true) remoteControlEnabled = true;
    const requestedHome = input.externalAgentHome ?? null;
    const requestedRemoteControl = input.remoteControl ?? remoteControlEnabled;
    /** 显式重连和配置激活可以重试代理接管，后台恢复沿用确认规则。 */
    const normalizedInput = { ...input, remoteControl: requestedRemoteControl, retryProxyHandoff: forceFreshGeneration };
    const runtimeIdentity = {
      commandPath: input.commandPath,
      externalAgentHome: requestedHome,
      remoteControl: requestedRemoteControl,
    };
    let reusable = forceFreshGeneration
      ? null
      : activeEntry && entryMatchesRuntime(activeEntry, runtimeIdentity)
        ? activeEntry
        : [...entries].filter((entry) => entryMatchesRuntime(entry, runtimeIdentity)).sort((left, right) => right.activationSequence - left.activationSequence)[0];
    if (!forceFreshGeneration && !reusable) {
      const closingMatch = [...entries].filter((entry) => entry.closing && sameRuntimeIdentity(entry, runtimeIdentity)).sort((left, right) => right.activationSequence - left.activationSequence)[0];
      if (closingMatch?.closePromise) await closingMatch.closePromise;
      reusable =
        activeEntry && entryMatchesRuntime(activeEntry, runtimeIdentity)
          ? activeEntry
          : [...entries].filter((entry) => entryMatchesRuntime(entry, runtimeIdentity)).sort((left, right) => right.activationSequence - left.activationSequence)[0];
    }
    if (reusable) {
      const capabilities = await reusable.manager.ensureReady(normalizedInput);
      reusable.capabilities = capabilities;
      rememberGeneration(reusable, capabilities.generationId);
      promoteEntry(reusable, requestedRemoteControl);
      return capabilities;
    }

    /** 每个新运行实例只解析一次终端路径；版本与实际启动使用相同环境。 */
    const runtimeEnvironment = { ...options.runtimeEnvironment, PATH: await resolveCliSearchPath(options.runtimeEnvironment?.PATH) };
    if (preparingForShutdown) throw managerError('ZEUS_CODEX_CLOSED', 'Codex runtime generation manager is closing.');
    /** 版本必须来自实际使用的程序，不让 Finder 缺少 PATH 造成版本证据丢失。 */
    const providerVersionFallback = await (options.providerVersionProbe ? options.providerVersionProbe(input.commandPath) : probeCodexProviderVersion(input.commandPath, runtimeEnvironment));
    if (preparingForShutdown) throw managerError('ZEUS_CODEX_CLOSED', 'Codex runtime generation manager is closing.');
    const appServerFlags = [...nodeReplToolRuntimeFlags(options.codexHome, options.toolRuntimeCodexHome)];
    const manager = createCodexAppServerManager({
      ...(options.accountFingerprintSalt ? { accountFingerprintSalt: options.accountFingerprintSalt } : {}),
      ...(options.codexHome ? { codexHome: options.codexHome } : {}),
      runtimeEnvironment,
      ...(appServerFlags.length > 0 ? { appServerFlags } : {}),
      providerVersionFallback,
      ensureRemoteControlDaemon: options.ensureRemoteControlDaemon,
    });
    const provisional: RuntimeEntry = {
      manager,
      commandPath: input.commandPath,
      externalAgentHome: requestedHome,
      remoteControl: requestedRemoteControl,
      capabilities: {
        generationId: '',
        initializedAt: '',
        providerVersion: null,
        protocolVersion: 'codex-app-server-v2',
        models: [],
        supportedModels: [],
        modelBudgets: Object.freeze({}),
        preflightTokenCount: {
          state: 'unavailable',
          exact: false,
          reason: '尚未建立 Codex app-server generation；没有请求前 token-count RPC 能力证据。',
        },
        goals: { supported: false, enabled: false, stage: null },
      },
      threads: new Set<string>(),
      activeTurns: new Map<string, string>(),
      completedTurns: new Set<string>(),
      activeGoals: new Set<string>(),
      pendingRequests: new Map<string, { generationId: string; threadId: string | null }>(),
      unsubscribe: () => undefined,
      unsubscribeExternalImport: () => undefined,
      unsubscribeRpcRetry: () => undefined,
      activationSequence: 0,
      inFlightWrites: 0,
      closing: false,
      closePromise: null,
    };
    provisional.unsubscribe = manager.subscribe((event) => forwardEvent(provisional, event));
    provisional.unsubscribeExternalImport = manager.subscribeExternalAgentImport(forwardExternalImport);
    provisional.unsubscribeRpcRetry = manager.subscribeRpcRetries(forwardRpcRetry);
    entries.add(provisional);
    try {
      const capabilities = await manager.ensureReady(normalizedInput);
      provisional.capabilities = capabilities;
      rememberGeneration(provisional, capabilities.generationId);
      if (requestedRemoteControl) await manager.enableRemoteControl();
      promoteEntry(provisional, requestedRemoteControl);
      return capabilities;
    } catch (error) {
      provisional.unsubscribe();
      provisional.unsubscribeExternalImport();
      provisional.unsubscribeRpcRetry();
      entries.delete(provisional);
      await manager.close().catch(() => undefined);
      throw error;
    }
  }

  async function tryDrain(entry: RuntimeEntry): Promise<void> {
    /** 排队更新优先取得刚释放的空闲窗口；活动目标仍可在终态前继续运行。 */
    acquireQueuedMaintenanceIfIdle();
    if (entry === activeEntry || entry.inFlightWrites > 0 || entry.activeTurns.size > 0 || entry.activeGoals.size > 0 || entry.pendingRequests.size > 0) return;
    if (entry.closePromise) return entry.closePromise;
    entry.closing = true;
    entry.closePromise = (async () => {
      entry.unsubscribe();
      entry.unsubscribeExternalImport();
      entry.unsubscribeRpcRetry();
      await entry.manager.prepareForShutdown().catch(() => undefined);
      // close 只有在子进程确认退出后才完成；失败时保留 owner 映射，禁止假定 writer 锁已经释放。
      await entry.manager.close();
      for (const threadId of entry.threads) {
        if (entriesByThread.get(threadId) === entry) entriesByThread.delete(threadId);
      }
      entry.threads.clear();
      entries.delete(entry);
      for (const [generationId, knownEntry] of entriesByGeneration) {
        if (knownEntry === entry) entriesByGeneration.delete(generationId);
      }
    })();
    return entry.closePromise;
  }

  /** 把世代切换串到唯一激活链，避免并发启动覆盖当前运行身份。 */
  function appendActivation(input: CodexRuntimeActivationInput, forceFreshGeneration = false): Promise<CodexCapabilitiesSnapshot> {
    const activation = activationChain.then(() => activate(input, forceFreshGeneration));
    activationChain = activation.catch(() => undefined);
    return activation;
  }

  /** 普通调用在维护窗口外进入世代切换链。 */
  function enqueueActivation(input: CodexRuntimeActivationInput, forceFreshGeneration = false): Promise<CodexCapabilitiesSnapshot> {
    if (maintenanceActive) return Promise.reject(managerError('ZEUS_CODEX_MAINTENANCE_IN_PROGRESS', 'Codex 正在更新，请稍后重试。'));
    return appendActivation(input, forceFreshGeneration);
  }

  function entryForGeneration(generationId: string): RuntimeEntry | null {
    const entry = entriesByGeneration.get(generationId);
    if (!entry) return null;
    return entry.manager.hasGeneration(generationId) ? entry : null;
  }

  return {
    /** 主动目录读取沿用当前连接，不切换正在执行任务的运行身份。 */
    refreshModels() {
      return requireActiveEntry().manager.refreshModels();
    },
    ensureReady(input) {
      return enqueueActivation(input);
    },
    activateFreshGeneration(input) {
      return enqueueActivation(input, true);
    },
    /** 全部实例共享账户凭据，退出后不能沿用其他实例的旧快照。 */
    invalidateAccountState() {
      for (const entry of entriesByGeneration.values()) entry.manager.invalidateAccountState();
    },
    async logoutAccount() {
      try {
        await requireActiveEntry().manager.logoutAccount();
      } finally {
        for (const entry of entriesByGeneration.values()) entry.manager.invalidateAccountState();
      }
    },
    async readAccount(input = {}) {
      return requireActiveEntry().manager.readAccount(input);
    },
    async readAccountRateLimits() {
      return requireActiveEntry().manager.readAccountRateLimits();
    },
    async readAccountUsage() {
      return requireActiveEntry().manager.readAccountUsage();
    },
    async startChatGptLogin() {
      return requireActiveEntry().manager.startChatGptLogin();
    },
    /** 登录结果归属于启动授权的实例，不能跟随当前活动实例漂移。 */
    async readChatGptLoginStatus(input) {
      /** 已退出的实例无法继续接收授权返回，要求用户重新发起。 */
      const entry = entryForGeneration(input.generationId);
      if (!entry) throw managerError('ZEUS_CODEX_LOGIN_UNAVAILABLE', '这次 Codex 登录已失效，请重新发起登录。');
      return entry.manager.readChatGptLoginStatus(input);
    },
    async cancelChatGptLogin(input) {
      await requireActiveEntry().manager.cancelChatGptLogin(input);
    },
    async startThread(input) {
      const lease = await acquireRuntimeForThread();
      try {
        const thread = await lease.entry.manager.startThread(input);
        bindThread(lease.entry, thread.id);
        return thread;
      } finally {
        lease.release();
      }
    },
    async resumeThread(input) {
      return serializeThreadHandoff(input.threadId, async () => {
        const acquired = await acquireThreadLease(input.threadId);
        const { entry } = acquired.lease;
        try {
          const thread = await entry.manager.resumeThread(input);
          bindThread(entry, thread.id);
          await syncThreadGoalPin(entry, thread.id);
          return thread;
        } finally {
          acquired.lease.release();
        }
      });
    },
    async archiveThread(input) {
      await withThreadOwner(input.threadId, undefined, async (entry) => {
        await entry.manager.archiveThread(input);
        if (entriesByThread.get(input.threadId) === entry) entriesByThread.delete(input.threadId);
        entry.threads.delete(input.threadId);
      });
    },
    async unarchiveThread(input) {
      const active = requireActiveEntry();
      const previous = entriesByThread.get(input.threadId);
      const thread = await active.manager.unarchiveThread(input);
      bindThread(active, thread.id);
      await syncThreadGoalPin(active, thread.id);
      if (previous && previous !== active) void tryDrain(previous);
      return thread;
    },
    async readThread(input) {
      return routeThread(input.threadId).manager.readThread(input);
    },
    async sampleThread(input) {
      /** 只能租用已加载实例，不能通过会话恢复路径新建连接或恢复父线程。 */
      const entry = entriesByThread.get(input.threadId);
      if (!entry || entry.closing || !entry.manager.sampleThread) throw new Error('当前 Codex 会话尚未加载，无法使用原生预测。');
      /** 采样期间保留所属实例，结束后继续现有世代回收。 */
      const lease = retainEntry(entry);
      try {
        return await entry.manager.sampleThread(input);
      } finally {
        lease.release();
      }
    },
    /** 历史查询只能补充本实例已加载的线程，不能迁移现有写入归属。 */
    async listThreads(input) {
      const routeId = input.ancestorThreadId ?? input.parentThreadId;
      const entry = routeId ? routeThread(routeId) : requireActiveEntry();
      const page = await entry.manager.listThreads(input);
      // 历史列表不代表写入所有权；只补充本实例已加载且尚未绑定的线程，保留其他实例的现有归属。
      for (const thread of page.data) if (!entriesByThread.has(thread.id) && thread.status && thread.status.type !== 'notLoaded') bindThread(entry, thread.id);
      return page;
    },
    async readThreadGoal(input) {
      return routeThread(input.threadId).manager.readThreadGoal(input);
    },
    async setThreadGoal(input) {
      return withThreadOwner(input.threadId, undefined, async (entry) => {
        const goal = await entry.manager.setThreadGoal(input);
        if (goal.status === 'active') entry.activeGoals.add(input.threadId);
        else entry.activeGoals.delete(input.threadId);
        return goal;
      });
    },
    async clearThreadGoal(input) {
      return withThreadOwner(input.threadId, undefined, async (entry) => {
        const result = await entry.manager.clearThreadGoal(input);
        if (result.cleared) entry.activeGoals.delete(input.threadId);
        return result;
      });
    },
    async listThreadTurns(input) {
      return routeThread(input.threadId).manager.listThreadTurns(input);
    },
    /** 正文分页始终交给该线程所属实例，不能读取另一连接的同名线程。 */
    async listThreadItems(input) {
      return routeThread(input.threadId).manager.listThreadItems(input);
    },
    async listSkills(input) {
      return requireActiveEntry().manager.listSkills(input);
    },
    async compactThread(input) {
      await withThreadOwner(input.threadId, undefined, (entry) => entry.manager.compactThread(input));
    },
    /** 线程协作模式必须写入该线程所属世代，不能跟随当前活动实例漂移。 */
    async setThreadCollaborationMode(input) {
      await withThreadOwner(input.threadId, input.cwd, (entry) => entry.manager.setThreadCollaborationMode(input));
    },
    async startTurn(input) {
      return withThreadOwner(input.threadId, input.cwd, async (entry) => {
        const turn = await entry.manager.startTurn(input);
        const identity = turnKey(input.threadId, turn.id);
        if (entry.completedTurns.has(identity)) entry.completedTurns.delete(identity);
        else entry.activeTurns.set(input.threadId, turn.id);
        return turn;
      });
    },
    async steerTurn(input) {
      return routeThread(input.threadId).manager.steerTurn(input);
    },
    async interruptTurn(input) {
      return routeThread(input.threadId).manager.interruptTurn(input);
    },
    async respondToServerRequest(input: CodexServerRequestResponse) {
      const entry = entryForGeneration(input.generationId);
      if (!entry) throw managerError('ZEUS_CODEX_STALE_GENERATION', 'Codex server request belongs to an unavailable runtime generation.');
      await entry.manager.respondToServerRequest(input);
      entry.pendingRequests.delete(requestKey(input.generationId, input.requestId));
      void tryDrain(entry);
    },
    async readRemoteControlStatus() {
      return requireActiveEntry().manager.readRemoteControlStatus();
    },
    async enableRemoteControl(input = {}) {
      const current = requireActiveEntry();
      // 活动线程继续固定在原宿主；新宿主只接收新线程和已空闲线程。
      await activate({
        commandPath: current.commandPath,
        ...(current.externalAgentHome ? { externalAgentHome: current.externalAgentHome } : {}),
        remoteControl: true,
      });
      return requireActiveEntry().manager.enableRemoteControl(input);
    },
    async disableRemoteControl(input = {}) {
      const active = requireActiveEntry();
      const status = await active.manager.disableRemoteControl(input);
      remoteControlEnabled = false;
      if ([...entries].every((entry) => entry.activeTurns.size === 0 && entry.pendingRequests.size === 0)) {
        await activate({
          commandPath: active.commandPath,
          ...(active.externalAgentHome ? { externalAgentHome: active.externalAgentHome } : {}),
          remoteControl: false,
        });
      }
      return status;
    },
    async startRemoteControlPairing(input = {}) {
      return requireActiveEntry().manager.startRemoteControlPairing(input);
    },
    async readRemoteControlPairingStatus(input) {
      return requireActiveEntry().manager.readRemoteControlPairingStatus(input);
    },
    async listRemoteControlClients(input) {
      return requireActiveEntry().manager.listRemoteControlClients(input);
    },
    async revokeRemoteControlClient(input) {
      await requireActiveEntry().manager.revokeRemoteControlClient(input);
    },
    async detectExternalAgentConfig(input) {
      return requireActiveEntry().manager.detectExternalAgentConfig(input);
    },
    async startExternalAgentImport(input) {
      return requireActiveEntry().manager.startExternalAgentImport(input);
    },
    async readExternalAgentImportHistories() {
      return requireActiveEntry().manager.readExternalAgentImportHistories();
    },
    subscribeExternalAgentImport(listener) {
      externalImportListeners.add(listener);
      return () => externalImportListeners.delete(listener);
    },
    subscribeRpcRetries(listener) {
      rpcRetryListeners.add(listener);
      return () => rpcRetryListeners.delete(listener);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState(): CodexTransportState {
      return activeEntry?.manager.getState() ?? { type: 'idle' };
    },
    hasGeneration(generationId) {
      return entryForGeneration(generationId) !== null;
    },
    capabilitiesForGeneration(generationId) {
      const mapped = entryForGeneration(generationId);
      if (mapped) return mapped.manager.capabilitiesForGeneration(generationId);
      for (const entry of entries) {
        const capabilities = entry.manager.capabilitiesForGeneration(generationId);
        if (!capabilities) continue;
        rememberGeneration(entry, generationId);
        return capabilities;
      }
      return null;
    },
    generationForThread(threadId) {
      const entry = entriesByThread.get(threadId) ?? activeEntry;
      return entry ? entryGeneration(entry) : null;
    },
    listRuntimeGenerations() {
      return [...entries]
        .map((entry) => {
          const state = entry.manager.getState();
          if (state.type === 'idle' || state.type === 'closed') return null;
          return {
            generationId: state.generationId,
            commandPath: entry.commandPath,
            state: state.type,
            active: entry === activeEntry,
            activeThreadCount: new Set([...entry.activeTurns.keys(), ...entry.activeGoals]).size,
            pendingRequestCount: entry.pendingRequests.size,
          };
        })
        .filter((snapshot): snapshot is NonNullable<typeof snapshot> => snapshot !== null);
    },
    async runExclusiveMaintenance<Result>(operation: (control: CodexRuntimeMaintenanceControl) => Promise<Result>): Promise<Result> {
      if (maintenanceActive || maintenancePending) throw managerError('ZEUS_CODEX_MAINTENANCE_IN_PROGRESS', 'Codex 更新已经在处理或等待现有工作结束。');
      maintenancePending = true;
      try {
        /** 已经开始的世代切换先完成；维护期间的新切换会被拒绝。 */
        await activationChain;
        if (preparingForShutdown) throw managerError('ZEUS_CODEX_CLOSED', 'Codex runtime generation manager is closing.');
        maintenanceReady = true;
        /** 已接纳的轮次、目标和授权自然收口；空闲瞬间由管理器原子阻止后续写入。 */
        await new Promise<void>((resolveReady, rejectReady) => {
          resolveMaintenanceReady = resolveReady;
          rejectMaintenanceReady = rejectReady;
          acquireQueuedMaintenanceIfIdle();
        });
        /** 维护控制器让升级链在门禁释放前完成新世代接管，其他调用仍会被拒绝。 */
        const control: CodexRuntimeMaintenanceControl = {
          async deactivateCurrentGeneration() {
            /** 先摘除活动身份，再关闭管理器，确保断线不会触发旧程序自动重连。 */
            const current = activeEntry;
            if (!current) return;
            activeEntry = null;
            await tryDrain(current);
          },
          activateFreshGeneration(input) {
            if (!maintenanceActive) return Promise.reject(managerError('ZEUS_CODEX_MAINTENANCE_ENDED', 'Codex 维护窗口已经结束。'));
            return appendActivation(input, true);
          },
        };
        return await operation(control);
      } finally {
        maintenanceActive = false;
        maintenancePending = false;
        maintenanceReady = false;
        resolveMaintenanceReady = null;
        rejectMaintenanceReady = null;
      }
    },
    async prepareForShutdown() {
      preparingForShutdown = true;
      rejectQueuedMaintenance(managerError('ZEUS_CODEX_CLOSED', 'Codex runtime generation manager is closing.'));
      if (modelCatalogTimer) clearTimeout(modelCatalogTimer);
      modelCatalogTimer = null;
      await Promise.all([...entries].map((entry) => entry.manager.prepareForShutdown()));
    },
    close() {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        preparingForShutdown = true;
        rejectQueuedMaintenance(managerError('ZEUS_CODEX_CLOSED', 'Codex runtime generation manager is closing.'));
        if (modelCatalogTimer) clearTimeout(modelCatalogTimer);
        modelCatalogTimer = null;
        await Promise.all([...entries].map((entry) => entry.manager.close()));
        for (const entry of entries) {
          entry.unsubscribe();
          entry.unsubscribeExternalImport();
          entry.unsubscribeRpcRetry();
        }
        entries.clear();
        entriesByGeneration.clear();
        entriesByThread.clear();
        threadHandoffChains.clear();
        listeners.clear();
        externalImportListeners.clear();
        rpcRetryListeners.clear();
        activeEntry = null;
      })();
      return closePromise;
    },
  };
}

/** initialize 已不稳定携带 serverInfo；只读执行同一二进制的 --version，不按路径或文件名猜版本。 */
function probeCodexProviderVersion(commandPath: string, runtimeEnvironment: Record<string, string>): Promise<string | null> {
  return new Promise((resolve) => {
    /** 版本探针与同一运行实例共用 Codex 和解释器的搜索目录。 */
    const child = spawnManagedProcess(commandPath, ['--version'], { env: { ...process.env, ...runtimeEnvironment } });
    child.stdin.end();
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(value);
    };
    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      finish(null);
    }, 5_000);
    child.stdout?.on('data', (chunk) => stdout.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))));
    child.stderr?.on('data', (chunk) => stderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))));
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code !== 0) return finish(null);
      const output = `${Buffer.concat(stdout).toString('utf8')}\n${Buffer.concat(stderr).toString('utf8')}`;
      const match = output.match(/(?:v|version\s*)?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)/iu);
      finish(match?.[1] ?? null);
    });
  });
}

function requestKey(generationId: string, requestId: string | number): string {
  return `${generationId}\0${typeof requestId}:${String(requestId)}`;
}

function turnKey(threadId: string, turnId: string): string {
  return `${threadId}\0${turnId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function managerError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

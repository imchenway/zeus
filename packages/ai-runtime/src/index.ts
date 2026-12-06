export { modelResponseRetryPolicy, modelResponseRetryDelay, createModelConnectionDeadline, isRetryableModelResponseFailure } from './modelResponseRetry.js';
import { spawn as nodeSpawn } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { normalizeTerminalChunk } from './terminalOutput.js';
import { buildTaskPushPrompt, interactiveTerminalInitialSize, isInteractiveShellSession, type TaskPushPromptInput } from '@zeus/shared';
import { expandCliSearchPath, resolveCliSearchPath } from './cliSearchPath.js';
import { businessProcessEnvironment, findExecutable, powerShellCommandArguments, resolveExecutableInvocation, resolveInteractiveShell } from './commandExecution.js';
import { createWindowsNativeRuntimeSpawn, resolveWindowsRuntimeHelper, type WindowsRuntimeSandboxPolicy } from './windowsNativeRuntime.js';
import { spawnManagedProcess } from './managedProcess.js';
import { codexInstallationCommand, codexInstallationGuideUrl } from './codexInstallation.js';

export * from './codexAppServerManager.js';
export * from './commandExecution.js';
export * from './codexInstallation.js';
export * from './managedProcess.js';
export * from './windowsNativeRuntime.js';
export * from './codexAppServerProtocol.js';
export * from './codexRuntimeGenerationManager.js';
export * from './codexModelBudgetSnapshot.js';
export { readCodexModelCatalogCache } from './codexModelCatalogCache.js';
export * from './agentRuntimeContracts.js';
export * from './agentRuntimeRegistry.js';
export * from './agentCapabilityCatalog.js';
export * from './piRuntimeWorkerProtocol.js';
export * from './piRuntimeWorkerDriver.js';
export * from './providerRuntimeHealth.js';
export * from './modelConnectionCatalog.js';
export * from './modelVersionNames.js';
export * from './modelConnectionProbe.js';
export * from './piSdkRuntimeDriver.js';
export * from './copilotRuntimeManager.js';
export * from './copilotSdkEventAdapter.js';
export * from './copilotRuntimeDriver.js';
export { expandCliSearchPath } from './cliSearchPath.js';
export { projectTerminalOutput } from './terminalOutput.js';

export interface AiCliDescriptor {
  name: string;
  command: string;
}

export interface AiCliStatus {
  name: string;
  command: string;
  available: boolean;
  reason: string;
}

export interface AiCliAdapterDescriptor extends AiCliDescriptor {
  id: 'codex' | 'claude' | 'gemini' | 'generic';
  displayName: string;
  capabilities: string[];
}

export type NonCodexAiCliAdapterId = Exclude<AiCliAdapterDescriptor['id'], 'codex'>;

export interface AiCliAdapterStatus extends AiCliStatus {
  id: AiCliAdapterDescriptor['id'];
  displayName: string;
  capabilities: string[];
  version: string | null;
  resolvedCommandPath: string | null;
  checkedAt: string;
  compatibility: 'compatible' | 'incompatible' | 'not_checked';
  installationGuideUrl: string | null;
  /** 程序准备失败的结构化原因，界面不解析诊断文案。 */
  installationIssue?: 'not_found' | 'invalid_path' | 'cannot_run' | 'unrecognized_program' | 'app_server_unavailable' | null;
  /** 实际使用方补充当前 Zeus 受管程序的安装目标。 */
  installation?: {
    /** 两种连接模式使用同一份 Zeus 受管程序。 */
    mode: 'local' | 'remote';
    /** 固定安装到当前 Zeus 专属目录的官方命令。 */
    command: string;
  };
  authStatus: 'unknown' | 'authenticated' | 'unauthenticated';
  modelConfiguration: 'user-configured';
}

export interface AiCliProbeResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface CheckAiCliAdapterOptions {
  commandPath?: string;
  findCommand?: (command: string) => Promise<string | null>;
  runCommand?: (commandPath: string, args: string[]) => Promise<AiCliProbeResult>;
  now?: () => string;
}

export type AiRuntimePromptInput = TaskPushPromptInput;

export interface AiCliAdapterInvocation {
  adapterId: NonCodexAiCliAdapterId;
  command: string;
  args: string[];
  /** 显式 cmd 脚本需要保持已解析的命令行。 */
  windowsVerbatimArguments?: boolean;
}

export interface AiCliAdapterInvocationOptions {
  model?: string;
  defaultArgs?: string[];
  commandPath?: string;
}

const AI_CLI_ADAPTERS: AiCliAdapterDescriptor[] = [
  {
    id: 'codex',
    name: 'Codex CLI',
    displayName: 'OpenAI Codex CLI',
    command: 'codex',
    capabilities: ['detect', 'prompt', 'logs', 'stop'],
  },
  {
    id: 'claude',
    name: 'Claude Code',
    displayName: 'Claude Code CLI',
    command: 'claude',
    capabilities: ['detect', 'prompt', 'logs', 'stop'],
  },
  {
    id: 'gemini',
    name: 'Gemini',
    displayName: 'Gemini CLI',
    command: 'gemini',
    capabilities: ['detect', 'prompt', 'logs', 'stop'],
  },
  {
    id: 'generic',
    name: 'Generic CLI',
    displayName: '通用 CLI Adapter',
    command: 'sh',
    capabilities: ['detect', 'prompt', 'logs', 'stop'],
  },
];
const AI_CLI_ADAPTER_COMMAND_BASENAMES = new Set(AI_CLI_ADAPTERS.map((adapter) => adapter.command));

/** 返回设计书要求的 AI CLI adapter 清单；这里只暴露能力声明，不伪造安装状态。 */
export function listAiCliAdapters(): AiCliAdapterDescriptor[] {
  return AI_CLI_ADAPTERS.map((adapter) => ({
    ...adapter,
    capabilities: [...adapter.capabilities],
  }));
}

/** 构造正式任务首发正文；运行配置和附件必须通过各自通道传递。 */
export function buildAiRuntimePrompt(input: AiRuntimePromptInput): string {
  return buildTaskPushPrompt(input);
}

export function isNonCodexAiCliAdapterId(value: unknown): value is NonCodexAiCliAdapterId {
  return value === 'claude' || value === 'gemini' || value === 'generic';
}

/** 只为明确的非 Codex adapter 生成 CLI 启动命令；Codex 写路径必须使用 native app-server。 */
export function createNonCodexAiCliAdapterInvocation(adapterId: NonCodexAiCliAdapterId, prompt: string, options: AiCliAdapterInvocationOptions = {}): AiCliAdapterInvocation {
  // 该 satisfies 仅是编译期门禁；参数一旦重新包含 Codex，默认 pnpm typecheck 必须失败。
  const runtimeAdapterId: unknown = adapterId satisfies Extract<typeof adapterId, 'codex'> extends never ? typeof adapterId : never;
  if (!isNonCodexAiCliAdapterId(runtimeAdapterId)) {
    if (runtimeAdapterId === 'codex') throw createCodexNativeTransportRequiredError();
    throw new Error(`AI CLI adapter not found: ${String(runtimeAdapterId)}`);
  }
  const adapter = AI_CLI_ADAPTERS.find((candidate) => candidate.id === runtimeAdapterId);
  if (!adapter) throw new Error(`AI CLI adapter not found: ${runtimeAdapterId}`);
  const modelArgs = options.model?.trim() ? ['--model', options.model.trim()] : [];
  const defaultArgs = options.defaultArgs ?? [];
  const argsByAdapter: Record<NonCodexAiCliAdapterId, string[]> = {
    claude: ['-p', ...defaultArgs, prompt, ...modelArgs],
    gemini: ['-p', ...defaultArgs, prompt, ...modelArgs],
    generic: ['-lc', prompt],
  };
  const command = options.commandPath?.trim() || (runtimeAdapterId === 'generic' && process.platform === 'win32' ? resolveInteractiveShell({ path: null, login: false }).command : adapter.command);
  const commandBasename = basename(command)
    .toLowerCase()
    .replace(/\.(?:exe|com|cmd|bat)$/u, '');
  if (AI_CLI_ADAPTER_COMMAND_BASENAMES.has(commandBasename) && commandBasename !== adapter.command) {
    throw Object.assign(new Error(`AI CLI adapter command identity mismatch: ${runtimeAdapterId} cannot use ${commandBasename}`), {
      code: 'AI_CLI_ADAPTER_COMMAND_IDENTITY_MISMATCH',
    });
  }
  if (runtimeAdapterId === 'generic' && ['powershell', 'pwsh'].includes(commandBasename)) return { adapterId: runtimeAdapterId, command, args: powerShellCommandArguments(prompt) };
  if (runtimeAdapterId === 'generic' && commandBasename === 'cmd') return { adapterId: runtimeAdapterId, command, args: ['/d', '/s', '/c', `"${prompt}"`], windowsVerbatimArguments: true };
  return { adapterId: runtimeAdapterId, command, args: argsByAdapter[runtimeAdapterId] };
}

function createCodexNativeTransportRequiredError(): Error & { code: string } {
  return Object.assign(new Error('Codex requires the native app-server transport.'), {
    code: 'CODEX_NATIVE_APP_SERVER_REQUIRED',
  });
}

/** 检测单个 adapter 的真实命令可用性、版本输出与显式登录缺失提示；不伪造成功登录。 */
export async function checkAiCliAdapter(adapterId: string, options: CheckAiCliAdapterOptions = {}): Promise<AiCliAdapterStatus> {
  const adapter = AI_CLI_ADAPTERS.find((candidate) => candidate.id === adapterId);
  if (!adapter) throw new Error(`AI CLI adapter not found: ${adapterId}`);
  const checkedAt = options.now?.() ?? new Date().toISOString();
  /** 每次主动检测只读取一次终端目录，版本与能力检测共同使用，兼容依赖 Node 的入口。 */
  const searchPath = options.findCommand && options.runCommand ? undefined : await resolveCliSearchPath();
  /** 显式注入的检测接口继续拥有自己的运行环境。 */
  const findCommand = options.findCommand ?? ((command) => findCommandOnPath(command, searchPath));
  /** 程序查找成功不能替代其解释器可运行；所有探针沿用同一搜索目录。 */
  const runCommand = options.runCommand ?? ((commandPath, args) => runCommandOnce(commandPath, args, searchPath));
  const configuredCommandPath = options.commandPath?.trim();
  const commandPath = configuredCommandPath
    ? await resolveConfiguredCommandPath(configuredCommandPath)
    : await findCommand(adapter.id === 'generic' && process.platform === 'win32' ? resolveInteractiveShell({ path: null, login: false }).command : adapter.command);
  const status: AiCliStatus = commandPath
    ? {
        ...adapter,
        available: true,
        reason: `检测到 ${adapter.name}: ${commandPath}`,
      }
    : {
        ...adapter,
        available: false,
        reason: adapter.id === 'codex' ? codexInstallationGuidance(`未检测到 ${adapter.name}`) : `未检测到 ${adapter.name}，请在 Zeus 设置中配置。`,
      };
  if (!commandPath) {
    return {
      ...status,
      id: adapter.id,
      displayName: adapter.displayName,
      capabilities: [...adapter.capabilities],
      version: null,
      resolvedCommandPath: null,
      checkedAt,
      compatibility: 'not_checked',
      installationGuideUrl: adapter.id === 'codex' ? codexInstallationGuideUrl : null,
      installationIssue: configuredCommandPath ? 'invalid_path' : 'not_found',
      authStatus: 'unknown',
      modelConfiguration: 'user-configured',
    };
  }
  const probe =
    adapter.id === 'generic' && /(?:powershell|pwsh)\.exe$/iu.test(commandPath)
      ? await runCommand(commandPath, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.ToString()'])
      : await runAdapterVersionProbe(commandPath, runCommand);
  const version = extractVersion(probe.stdout || probe.stderr);
  const authStatus = detectAuthStatus(`${probe.stdout}\n${probe.stderr}`);
  /** 手动路径可能指向其他程序，成功退出不能替代 Codex 身份。 */
  const recognizedProgram = adapter.id !== 'codex' || /\bcodex(?:[- ]cli)?\s+v?\d+\.\d+/i.test(`${probe.stdout}\n${probe.stderr}`);
  const capabilityProbe = adapter.id === 'codex' && probe.exitCode === 0 && recognizedProgram ? await runAdapterCapabilityProbe(commandPath, runCommand) : null;
  const compatible = probe.exitCode === 0 && recognizedProgram && (adapter.id !== 'codex' || capabilityProbe?.exitCode === 0);
  return {
    ...status,
    available: compatible,
    reason: compatible
      ? buildAdapterProbeReason(adapter, status.reason, version, authStatus)
      : adapter.id === 'codex'
        ? codexInstallationGuidance(!recognizedProgram && probe.exitCode === 0 ? `所选程序未返回 Codex 版本标识：${commandPath}` : `检测到 Codex CLI，但版本探针或 app-server 能力不可用：${commandPath}`)
        : `${status.reason}；版本探针失败，退出码 ${probe.exitCode}。`,
    id: adapter.id,
    displayName: adapter.displayName,
    capabilities: [...adapter.capabilities],
    version,
    resolvedCommandPath: commandPath,
    checkedAt,
    compatibility: compatible ? 'compatible' : 'incompatible',
    installationGuideUrl: adapter.id === 'codex' ? codexInstallationGuideUrl : null,
    installationIssue: compatible ? null : probe.exitCode !== 0 ? 'cannot_run' : !recognizedProgram ? 'unrecognized_program' : 'app_server_unavailable',
    authStatus,
    modelConfiguration: 'user-configured',
  };
}

export type AiRuntimeSessionStatus = 'running' | 'exited' | 'failed' | 'stopped' | 'orphan_detected' | 'lost';
export type AiRuntimeLogStream = 'system' | 'stdout' | 'stderr';

export interface AiRuntimeLogEntry {
  id: string;
  sessionId: string;
  stream: AiRuntimeLogStream;
  text: string;
  createdAt: string;
}

export interface AiRuntimeSession {
  id: string;
  projectId: string;
  taskId?: string;
  command: string;
  args: string[];
  cwd: string;
  status: AiRuntimeSessionStatus;
  pid?: number;
  exitCode?: number | null;
  summary?: string | null;
  favorite?: boolean;
  archived?: boolean;
  deletedAt?: string | null;
  startedAt: string;
  endedAt?: string;
}

export interface StartAiRuntimeSessionInput {
  /** 公开 Command 在写出前生成的稳定会话身份；省略时只供内部非命令调用生成新身份。 */
  id?: string;
  projectId: string;
  taskId?: string;
  command: string;
  args?: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** 仅内部解析器可提交已转义 Windows 参数，不由外部 API 直接接受。 */
  windowsVerbatimArguments?: boolean;
  /** 仅受信任 Core 授权层传递隔离策略，命令环境变量不能覆盖。 */
  windowsSandboxPolicy?: WindowsRuntimeSandboxPolicy;
  /** 交互 PTY 的首屏列数；省略时使用 Runtime 默认值。 */
  cols?: number;
  /** 交互 PTY 的首屏行数；省略时使用 Runtime 默认值。 */
  rows?: number;
  /** 普通工具命令明确关闭伪终端，仍保留标准输入和受管进程生命周期；省略时沿用终端后端。 */
  terminal?: boolean;
  /** 只保存在当前进程内，用于在任何日志回调前抹除声明式敏感参数值。 */
  redactValues?: string[];
}

export interface AiRuntimeSpawnOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** 交互 PTY 的首屏列数。 */
  cols?: number;
  /** 交互 PTY 的首屏行数。 */
  rows?: number;
  /** Windows 批处理参数已转义，宿主不得再按普通 argv 二次引用。 */
  windowsVerbatimArguments?: boolean;
  /** 已完成授权的 Windows 原生隔离描述，不从用户环境读取。 */
  windowsSandboxPolicy?: WindowsRuntimeSandboxPolicy;
  /** Windows 宿主按本次调用选择 ConPTY 或普通管道。 */
  terminal?: boolean;
}

export interface AiRuntimeProcessHandle {
  pid?: number;
  on(event: 'stdout' | 'stderr' | 'exit' | 'close' | 'error', callback: (value: unknown) => void): AiRuntimeProcessHandle;
  kill(signal?: NodeJS.Signals): void;
  write?(input: string): void;
  /** 非交互管道发送 EOF，Hook 才能在完整读取请求后结束。 */
  endInput?(): void;
  /** Provider 暂停消费时同步暂停原生管道，保持输出背压。 */
  pauseOutput?(stream: 'stdout' | 'stderr'): void;
  /** 下游恢复消费后继续读取原生管道。 */
  resumeOutput?(stream: 'stdout' | 'stderr'): void;
  resize?(cols: number, rows: number): void;
}

export type AiRuntimeSpawn = (command: string, args: string[], options: AiRuntimeSpawnOptions) => AiRuntimeProcessHandle;

export interface NodePtyRuntimeProcess {
  pid?: number;
  onData(callback: (chunk: string) => void): void;
  onExit(callback: (event: { exitCode?: number; signal?: number | string }) => void): void;
  write(input: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface NodePtyRuntimeModule {
  spawn(
    command: string,
    args: string[],
    options: {
      cwd: string;
      env?: NodeJS.ProcessEnv;
      name: string;
      cols: number;
      rows: number;
    },
  ): NodePtyRuntimeProcess;
}

export interface CreateNodePtyRuntimeSpawnOptions {
  cols?: number;
  rows?: number;
  terminalName?: string;
}

export function createNodePtyRuntimeSpawn(pty: NodePtyRuntimeModule, defaults: CreateNodePtyRuntimeSpawnOptions = {}): AiRuntimeSpawn {
  if (process.platform === 'win32') return (command, args, options) => spawnWindowsRuntime(command, args, { ...options, terminal: true });
  return (command, args, spawnOptions) => {
    const child = pty.spawn(command, args, {
      cwd: spawnOptions.cwd,
      env: spawnOptions.env ?? process.env,
      name: defaults.terminalName ?? 'xterm-256color',
      cols: spawnOptions.cols ?? defaults.cols ?? interactiveTerminalInitialSize.cols,
      rows: spawnOptions.rows ?? defaults.rows ?? interactiveTerminalInitialSize.rows,
    });
    return {
      pid: child.pid,
      on(event, callback) {
        if (event === 'stdout') child.onData((chunk) => callback(chunk));
        if (event === 'exit' || event === 'close') child.onExit((exit) => callback(typeof exit.exitCode === 'number' ? exit.exitCode : null));
        return this;
      },
      kill(signal) {
        child.kill(signal);
      },
      write(input) {
        child.write(input);
      },
      resize(cols, rows) {
        child.resize(cols, rows);
      },
    };
  };
}

export interface OptionalNodePtyRuntimeSpawnResult {
  available: boolean;
  reason: string;
  spawn?: AiRuntimeSpawn;
}

export interface CreateOptionalNodePtyRuntimeSpawnOptions extends CreateNodePtyRuntimeSpawnOptions {
  loadNodePty?: () => NodePtyRuntimeModule | null;
}

/**
 * 尝试加载真实 node-pty；依赖未安装时只返回等待状态，不回退伪 PTY。
 */
export function createOptionalNodePtyRuntimeSpawn(options: CreateOptionalNodePtyRuntimeSpawnOptions = {}): OptionalNodePtyRuntimeSpawnResult {
  if (process.platform === 'win32') {
    try {
      resolveWindowsRuntimeHelper();
    } catch (error) {
      return { available: false, reason: error instanceof Error ? error.message : 'Windows 原生执行组件不可用。' };
    }
  }
  const pty = (options.loadNodePty ?? loadNodePtyModule)();
  if (!pty) {
    return {
      available: false,
      reason: 'node-pty 依赖未安装，当前使用 child_process 日志终端；完整交互式 PTY 需要用户确认新增原生依赖后启用。',
    };
  }
  return {
    available: true,
    reason: 'node-pty 已可用，Runtime 可使用真实 PTY 后端。',
    spawn: createNodePtyRuntimeSpawn(pty, options),
  };
}

function loadNodePtyModule(): NodePtyRuntimeModule | null {
  try {
    const require = createRequire(import.meta.url);
    const loaded = require('node-pty') as unknown;
    if (isNodePtyRuntimeModule(loaded)) return loaded;
    return null;
  } catch {
    return null;
  }
}

function isNodePtyRuntimeModule(value: unknown): value is NodePtyRuntimeModule {
  return Boolean(value && typeof value === 'object' && typeof (value as { spawn?: unknown }).spawn === 'function');
}

export interface AiRuntimeTerminalSnapshot {
  sessionId: string;
  status: AiRuntimeSessionStatus;
  command: string;
  cwd: string;
  logs: AiRuntimeLogEntry[];
  /** 按原始字节偏移重建的输出与尺寸序列；存在时客户端必须优先使用。 */
  replay?: AiRuntimeTerminalReplayOperation[];
  logsTruncated: boolean;
  capturedAt: string;
}

/** 终端回放保持原始输出不变，并在对应字节边界恢复当时的字符网格。 */
export type AiRuntimeTerminalReplayOperation = { kind: 'output'; text: string } | { kind: 'resize'; cols: number; rows: number };

export interface AiRuntimeSessionManager {
  startSession(input: StartAiRuntimeSessionInput): Promise<AiRuntimeSession>;
  getSession(sessionId: string): AiRuntimeSession | undefined;
  listSessions(): AiRuntimeSession[];
  getLogs(sessionId: string): AiRuntimeLogEntry[];
  inputSession(sessionId: string, input: string): AiRuntimeSession;
  interruptSession(sessionId: string): AiRuntimeSession;
  resizeSession(sessionId: string, cols: number, rows: number): AiRuntimeSession;
  getTerminalSnapshot(sessionId: string): AiRuntimeTerminalSnapshot;
  waitForSessionCompletion(sessionId: string, timeoutMs: number): Promise<boolean>;
  stopSession(sessionId: string): AiRuntimeSession;
  killSession(sessionId: string, signal: NodeJS.Signals): AiRuntimeSession;
  close(): Promise<void>;
}

export interface CreateAiRuntimeSessionManagerOptions {
  allowedRoot: string;
  allowedRoots?: readonly string[] | (() => readonly string[]);
  spawn?: AiRuntimeSpawn;
  now?: () => string;
  onSessionChange?: (session: AiRuntimeSession) => void;
  /** 仅供持久层保存跨重启进程身份；不得进入可序列化会话或对外 API。 */
  onProcessIdentity?: (identity: { sessionId: string; token: string }) => void | Promise<void>;
  /** spawn 后立即持久化真实 PID；回调完成前 Runtime 不会向调用方报告启动成功。 */
  onProcessStarted?: (process: { sessionId: string; pid: number }) => void | Promise<void>;
  /** 第二个参数仅供真实终端回放，保留 ANSI/光标控制序列但已执行敏感信息脱敏。 */
  onLog?: (log: AiRuntimeLogEntry, terminalText?: string) => void;
  /** 记录 PTY 尺寸与此前已输出的 UTF-8 字节位置，供无损冷回放使用。 */
  onTerminalSize?: (event: { sessionId: string; cols: number; rows: number; byteOffset: number; createdAt: string }) => void;
}

const MAX_IN_MEMORY_RUNTIME_LOG_ENTRIES = 2_000;
const MAX_IN_MEMORY_RUNTIME_LOG_BYTES = 4 * 1024 * 1024;
const MAX_IN_MEMORY_RUNTIME_LOG_SESSIONS = 8;
const MAX_IN_MEMORY_RUNTIME_SESSIONS = 64;
const RUNTIME_PROCESS_IDENTITY_ENV = 'ZEUS_RUNTIME_PROCESS_IDENTITY_TOKEN';
const RUNTIME_STOP_TERM_GRACE_MS = 500;
const RUNTIME_STOP_KILL_WAIT_MS = 5_000;
const RUNTIME_OUTPUT_FLUSH_INTERVAL_MS = 16;
const RUNTIME_OUTPUT_FLUSH_BYTE_THRESHOLD = 256 * 1024;

/** 在与实际启动一致的目录中查找程序，保留搜索顺序。 */
async function findCommandOnPath(command: string, searchPath?: string): Promise<string | null> {
  return findExecutable(command, { ...process.env, PATH: expandCliSearchPath(searchPath) });
}

/** 显式程序路径必须是可执行的绝对路径，不替换用户选择。 */
async function resolveConfiguredCommandPath(commandPath: string): Promise<string | null> {
  if (!isAbsolute(commandPath)) return null;
  return findExecutable(commandPath);
}

async function runAdapterVersionProbe(commandPath: string, runCommand: (commandPath: string, args: string[]) => Promise<AiCliProbeResult>): Promise<AiCliProbeResult> {
  try {
    return await runCommand(commandPath, ['--version']);
  } catch (error) {
    return {
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      exitCode: 1,
    };
  }
}

async function runAdapterCapabilityProbe(commandPath: string, runCommand: (commandPath: string, args: string[]) => Promise<AiCliProbeResult>): Promise<AiCliProbeResult> {
  try {
    return await runCommand(commandPath, ['app-server', '--help']);
  } catch (error) {
    return {
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      exitCode: 1,
    };
  }
}

/** 程序探针使用已经解析的终端搜索目录，避免可执行入口找不到 Node。 */
function runCommandOnce(commandPath: string, args: string[], searchPath?: string): Promise<AiCliProbeResult> {
  return new Promise((resolveProbe) => {
    /** 只补齐程序搜索路径，保留调用方既有环境。 */
    const invocation = resolveExecutableInvocation(commandPath, args, { env: { ...process.env, PATH: expandCliSearchPath(searchPath) } });
    /** 同一解析结果用于 Windows npm shim 与普通原生程序。 */
    const child = spawnManagedProcess(invocation.command, invocation.args, invocation);
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const timeout = setTimeout(() => {
      // 探针不承载会话，超时直接结束本次子进程，避免重复检测留下挂起程序。
      child.kill('SIGKILL');
      resolveProbe({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8') || '版本检测超时',
        exitCode: 124,
      });
    }, 5_000);
    child.stdout?.on('data', (chunk) => stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))));
    child.stderr?.on('data', (chunk) => stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))));
    child.on('error', (error) => {
      clearTimeout(timeout);
      resolveProbe({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: error.message,
        exitCode: 1,
      });
    });
    child.on('close', (code) => {
      clearTimeout(timeout);
      resolveProbe({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode: typeof code === 'number' ? code : 0,
      });
    });
  });
}

function extractVersion(text: string): string | null {
  const match = text.match(/(?:v|version\s*)?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)/i);
  return match?.[1] ?? null;
}

function detectAuthStatus(text: string): AiCliAdapterStatus['authStatus'] {
  if (/(not logged in|please login|login required|unauthenticated|authentication required|未登录|需要登录)/i.test(text)) {
    return 'unauthenticated';
  }
  return 'unknown';
}

function buildAdapterProbeReason(adapter: AiCliAdapterDescriptor, baseReason: string, version: string | null, authStatus: AiCliAdapterStatus['authStatus']): string {
  if (authStatus === 'unauthenticated') return `${baseReason}；${adapter.name} 需要登录后才能执行任务。`;
  if (version) return `${baseReason}；版本 ${version}。`;
  return `${baseReason}；未能从 --version 输出读取版本。`;
}

function codexInstallationGuidance(reason: string): string {
  return `${reason}。请在${process.platform === 'win32' ? ' PowerShell ' : '终端'}运行官方安装命令 ${codexInstallationCommand()}，安装完成后回到 Zeus 重新检测并登录订阅。`;
}

/** 创建 AI Runtime 会话管理器；默认使用真实子进程，不伪造 AI 输出。 */
export function createAiRuntimeSessionManager(options: CreateAiRuntimeSessionManagerOptions): AiRuntimeSessionManager {
  const sessions = new Map<string, AiRuntimeSession>();
  const logs = new Map<string, AiRuntimeLogEntry[]>();
  const logSequences = new Map<string, number>();
  const logBytes = new Map<string, number>();
  const truncatedLogSessions = new Set<string>();
  const handles = new Map<string, AiRuntimeProcessHandle>();
  const closedProcessHandles = new WeakSet<AiRuntimeProcessHandle>();
  const stopRequestedSessions = new Set<string>();
  const completionPromises = new Map<string, Promise<void>>();
  const completionResolvers = new Map<string, () => void>();
  const pendingProcessStarted = new Map<string, Promise<void>>();
  const processStartedResolvers = new Map<string, () => void>();
  const processStartedFailureSessions = new Set<string>();
  const closeFinalizers = new Map<string, Promise<void>>();
  const stopEscalations = new Map<string, Promise<void>>();
  const orphanFinalizers = new Map<string, Promise<void>>();
  const redactedValues = new Map<string, string[]>();
  /** 每个活跃 PTY 已持久化的原始输出字节数。 */
  const terminalOutputBytes = new Map<string, number>();
  const pendingProcessOutputs = new Map<
    string,
    {
      chunks: Array<{ stream: 'stdout' | 'stderr'; text: string }>;
      byteLength: number;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();
  const runtimeLifecycleErrors: unknown[] = [];
  let closing = false;
  let closed = false;
  let closePromise: Promise<void> | undefined;
  const spawn = options.spawn ?? spawnWithNodeChildProcess;
  const now = options.now ?? (() => new Date().toISOString());

  function resolveAllowedRoots(): readonly string[] {
    const dynamicAllowedRoots = typeof options.allowedRoots === 'function' ? options.allowedRoots() : (options.allowedRoots ?? []);
    return [options.allowedRoot, ...dynamicAllowedRoots];
  }

  function appendLog(sessionId: string, stream: AiRuntimeLogStream, text: string, terminalText?: string): void {
    if (closed) return;
    if (stream === 'system') flushProcessOutput(sessionId);
    const entries = logs.get(sessionId) ?? [];
    const exactValues = redactedValues.get(sessionId) ?? [];
    const sequence = (logSequences.get(sessionId) ?? 0) + 1;
    logSequences.set(sessionId, sequence);
    const entry = {
      id: `${sessionId}-log-${sequence}`,
      sessionId,
      stream,
      text: redactExactValues(redactSensitiveText(text), exactValues),
      createdAt: now(),
    };
    const cachedEntry = compactRuntimeLogForMemory(entry);
    if (cachedEntry !== entry) truncatedLogSessions.add(sessionId);
    entries.push(cachedEntry);
    let cachedBytes = (logBytes.get(sessionId) ?? 0) + Buffer.byteLength(cachedEntry.text);
    while (entries.length > 1 && (entries.length > MAX_IN_MEMORY_RUNTIME_LOG_ENTRIES || cachedBytes > MAX_IN_MEMORY_RUNTIME_LOG_BYTES)) {
      const removed = entries.shift();
      if (removed) {
        cachedBytes -= Buffer.byteLength(removed.text);
        truncatedLogSessions.add(sessionId);
      }
    }
    logs.set(sessionId, entries);
    logBytes.set(sessionId, cachedBytes);
    pruneRuntimeLogCaches(sessionId);
    const redactedTerminalText = terminalText === undefined ? undefined : redactExactValues(redactSensitiveText(terminalText), exactValues);
    options.onLog?.(entry, redactedTerminalText);
    if (redactedTerminalText !== undefined) terminalOutputBytes.set(sessionId, (terminalOutputBytes.get(sessionId) ?? 0) + Buffer.byteLength(redactedTerminalText, 'utf8'));
  }

  function pruneRuntimeLogCaches(currentSessionId: string): void {
    if (logs.size <= MAX_IN_MEMORY_RUNTIME_LOG_SESSIONS) return;
    for (const cachedSessionId of logs.keys()) {
      if (logs.size <= MAX_IN_MEMORY_RUNTIME_LOG_SESSIONS) break;
      if (cachedSessionId === currentSessionId || sessions.get(cachedSessionId)?.status === 'running') continue;
      logs.delete(cachedSessionId);
      logBytes.delete(cachedSessionId);
      truncatedLogSessions.add(cachedSessionId);
    }
  }

  function pruneCompletedRuntimeSessions(): void {
    if (sessions.size < MAX_IN_MEMORY_RUNTIME_SESSIONS) return;
    for (const [sessionId, session] of sessions) {
      if (sessions.size < MAX_IN_MEMORY_RUNTIME_SESSIONS) break;
      if (session.status === 'running' || handles.has(sessionId)) continue;
      sessions.delete(sessionId);
      logs.delete(sessionId);
      logSequences.delete(sessionId);
      logBytes.delete(sessionId);
      truncatedLogSessions.delete(sessionId);
    }
  }

  function appendProcessOutput(sessionId: string, stream: 'stdout' | 'stderr', value: unknown): void {
    if (closed) return;
    const session = sessions.get(sessionId);
    // 交互终端必须保留光标、颜色和其它控制码，供 xterm 正确渲染。
    if (session && isInteractiveShellSession(session)) {
      const text = value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : String(value);
      if (text) appendLog(sessionId, stream, text, text);
      return;
    }
    const terminalText = decodeProcessChunk(value);
    if (!terminalText) return;
    let pending = pendingProcessOutputs.get(sessionId);
    if (!pending) {
      pending = { chunks: [], byteLength: 0, timer: null };
      pendingProcessOutputs.set(sessionId, pending);
    }
    const tail = pending.chunks.at(-1);
    if (tail?.stream === stream) tail.text += terminalText;
    else pending.chunks.push({ stream, text: terminalText });
    pending.byteLength += Buffer.byteLength(terminalText);
    if (pending.byteLength >= RUNTIME_OUTPUT_FLUSH_BYTE_THRESHOLD) {
      flushProcessOutput(sessionId);
      return;
    }
    if (pending.timer) return;
    pending.timer = setTimeout(() => flushProcessOutput(sessionId), RUNTIME_OUTPUT_FLUSH_INTERVAL_MS);
    pending.timer.unref?.();
  }

  /** 将同一渲染帧内的非交互进程小块合并，保留 stdout/stderr 顺序并降低 SQLite、SSE 压力。 */
  function flushProcessOutput(sessionId: string): void {
    const pending = pendingProcessOutputs.get(sessionId);
    if (!pending) return;
    pendingProcessOutputs.delete(sessionId);
    if (pending.timer) clearTimeout(pending.timer);
    for (const chunk of pending.chunks) appendLog(sessionId, chunk.stream, normalizeTerminalChunk(chunk.text), chunk.text);
  }

  function runtimeSignalErrorCode(error: unknown): string | null {
    return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : null;
  }

  function signalRuntimeHandle(handle: AiRuntimeProcessHandle, signal: NodeJS.Signals): void {
    if (process.platform !== 'win32' && typeof handle.pid === 'number' && Number.isSafeInteger(handle.pid) && handle.pid > 0) {
      try {
        // 两种 POSIX spawn adapter 都以 child PID 建立独立进程组；禁止回退正 PID，避免退出后 PID 复用误杀。
        process.kill(-handle.pid, signal);
        return;
      } catch (error) {
        if (runtimeSignalErrorCode(error) === 'ESRCH') return;
        throw error;
      }
    }
    handle.kill(signal);
  }

  function runtimeProcessTreeIsAlive(handle: AiRuntimeProcessHandle): boolean {
    // 无 PID 时只有真实 close 事件能够证明进程已退出；不能把“无法探测”误当成“不存活”。
    if (typeof handle.pid !== 'number' || !Number.isSafeInteger(handle.pid) || handle.pid <= 0) return !closedProcessHandles.has(handle);
    if (process.platform !== 'win32') {
      try {
        process.kill(-handle.pid, 0);
        return true;
      } catch (error) {
        return runtimeSignalErrorCode(error) !== 'ESRCH';
      }
    }
    try {
      process.kill(handle.pid, 0);
      return true;
    } catch (error) {
      return runtimeSignalErrorCode(error) !== 'ESRCH';
    }
  }

  async function waitForRuntimeProcessTrees(targets: readonly AiRuntimeProcessHandle[], timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (targets.some(runtimeProcessTreeIsAlive)) {
      if (Date.now() >= deadline) return false;
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    return true;
  }

  async function finalizeRuntimeSessionClose(sessionId: string, handle: AiRuntimeProcessHandle, value: unknown): Promise<void> {
    await pendingProcessStarted.get(sessionId);
    if (closed || handles.get(sessionId) !== handle) return;
    let processTreeExited = !runtimeProcessTreeIsAlive(handle);
    if (!processTreeExited) {
      try {
        signalRuntimeHandle(handle, 'SIGTERM');
        processTreeExited = await waitForRuntimeProcessTrees([handle], 500);
        if (!processTreeExited) {
          signalRuntimeHandle(handle, 'SIGKILL');
          processTreeExited = await waitForRuntimeProcessTrees([handle], 5_000);
        }
      } catch (error) {
        runtimeLifecycleErrors.push(error);
      }
    }
    const current = sessions.get(sessionId);
    if (current) {
      if (processTreeExited && processStartedFailureSessions.has(sessionId)) current.status = 'failed';
      else if (processTreeExited && current.status === 'running') current.status = stopRequestedSessions.has(sessionId) ? 'stopped' : 'exited';
      if (!processTreeExited) current.status = 'orphan_detected';
      current.exitCode = typeof value === 'number' ? value : null;
      current.endedAt = processTreeExited ? now() : undefined;
      try {
        appendLog(sessionId, 'system', processTreeExited ? `AI Runtime 会话已退出：${current.exitCode ?? 'unknown'}` : 'AI Runtime 主进程已退出，但进程组未能确认清理完成。');
      } catch (error) {
        runtimeLifecycleErrors.push(error);
      }
      try {
        options.onSessionChange?.(current);
      } catch (error) {
        runtimeLifecycleErrors.push(error);
      }
    }
    if (!processTreeExited) {
      stopRequestedSessions.add(sessionId);
      runtimeLifecycleErrors.push(new Error(`AI Runtime 主进程 ${handle.pid ?? sessionId} 已退出，但进程组仍存活。`));
      return;
    }
    handles.delete(sessionId);
    stopRequestedSessions.delete(sessionId);
    redactedValues.delete(sessionId);
    terminalOutputBytes.delete(sessionId);
    completionResolvers.get(sessionId)?.();
    completionResolvers.delete(sessionId);
    completionPromises.delete(sessionId);
    processStartedFailureSessions.delete(sessionId);
  }

  function settleProcessStarted(sessionId: string): void {
    processStartedResolvers.get(sessionId)?.();
    processStartedResolvers.delete(sessionId);
    pendingProcessStarted.delete(sessionId);
  }

  function scheduleRuntimeSessionCloseFinalization(sessionId: string, handle: AiRuntimeProcessHandle, value: unknown): Promise<void> {
    const existing = closeFinalizers.get(sessionId);
    if (existing) return existing;
    const finalizer = finalizeRuntimeSessionClose(sessionId, handle, value).finally(() => {
      if (closeFinalizers.get(sessionId) === finalizer) closeFinalizers.delete(sessionId);
    });
    closeFinalizers.set(sessionId, finalizer);
    return finalizer;
  }

  function scheduleRuntimeStopEscalation(sessionId: string, handle: AiRuntimeProcessHandle): void {
    if (stopEscalations.has(sessionId)) return;
    const escalation = (async () => {
      let processTreeExited = await waitForRuntimeProcessTrees([handle], RUNTIME_STOP_TERM_GRACE_MS);
      if (closed || handles.get(sessionId) !== handle) return;
      if (!processTreeExited) {
        try {
          signalRuntimeHandle(handle, 'SIGKILL');
          appendLog(sessionId, 'system', 'AI Runtime 会话未在宽限期内退出，已升级为强制终止进程组');
        } catch (error) {
          runtimeLifecycleErrors.push(error);
        }
        const completion = completionPromises.get(sessionId);
        const [treeExitedAfterKill, closeCompleted] = await Promise.all([
          waitForRuntimeProcessTrees([handle], RUNTIME_STOP_KILL_WAIT_MS),
          completion ? waitForRuntimeCompletions([completion], RUNTIME_STOP_KILL_WAIT_MS) : Promise.resolve(handles.get(sessionId) !== handle),
        ]);
        processTreeExited = treeExitedAfterKill;
        if (closed || handles.get(sessionId) !== handle) return;
        if (!processTreeExited && !closeCompleted) {
          const current = sessions.get(sessionId);
          if (current) {
            current.status = 'orphan_detected';
            current.endedAt = undefined;
            try {
              appendLog(sessionId, 'system', 'AI Runtime 强制终止后仍未确认进程树退出，已保留 handle 供再次停止。');
            } catch (error) {
              runtimeLifecycleErrors.push(error);
            }
            if (!closing) {
              try {
                options.onSessionChange?.(current);
              } catch (error) {
                runtimeLifecycleErrors.push(error);
              }
            }
          }
          return;
        }
      } else {
        const completion = completionPromises.get(sessionId);
        if (completion && !(await waitForRuntimeCompletions([completion], RUNTIME_STOP_TERM_GRACE_MS)) && handles.get(sessionId) === handle) {
          // 进程树已退出但 adapter 未及时发布 close 时，仍走同一个终态 finalizer。
          await scheduleRuntimeSessionCloseFinalization(sessionId, handle, null);
        }
        return;
      }
      if (processTreeExited && handles.get(sessionId) === handle) await scheduleRuntimeSessionCloseFinalization(sessionId, handle, null);
    })()
      .catch((error) => {
        runtimeLifecycleErrors.push(error);
      })
      .finally(() => {
        if (stopEscalations.get(sessionId) === escalation) stopEscalations.delete(sessionId);
      });
    stopEscalations.set(sessionId, escalation);
  }

  async function terminateRuntimeAfterProcessStartedFailure(session: AiRuntimeSession, handle: AiRuntimeProcessHandle, completion: Promise<void>, error: unknown): Promise<void> {
    const alreadyFinalized = handles.get(session.id) !== handle;
    try {
      appendLog(session.id, 'system', error instanceof Error ? error.message : String(error));
    } catch (logError) {
      runtimeLifecycleErrors.push(logError);
    }

    if (alreadyFinalized) {
      // close 可能在异步持久化期间先完成；此时补写 failed，不能再向已退出且可能复用的 PID 发信号。
      if (!closing && !closed) {
        try {
          options.onSessionChange?.(session);
        } catch (persistenceError) {
          runtimeLifecycleErrors.push(persistenceError);
        }
      }
      return;
    }

    try {
      // PID 未持久化成功时不能允许进程继续运行；POSIX 路径会优先终止整个进程组。
      signalRuntimeHandle(handle, 'SIGKILL');
    } catch (signalError) {
      runtimeLifecycleErrors.push(signalError);
    }
    try {
      const [processTreeExited, closeCompleted] = await Promise.all([waitForRuntimeProcessTrees([handle], 5_000), waitForRuntimeCompletions([completion], 5_000)]);
      if (processTreeExited && !closeCompleted && handles.get(session.id) === handle) {
        // 极端 adapter 没有发布 close 时，以已确认消失的进程树作为终态屏障，仍由统一 finalizer 清理 handle。
        await scheduleRuntimeSessionCloseFinalization(session.id, handle, null);
      }
      if (!processTreeExited && !closeCompleted) {
        // 不删除 handle；manager close/后续 close 仍可继续收口，避免把存活进程变成不可追踪后台任务。
        session.status = 'orphan_detected';
        session.endedAt = undefined;
        try {
          options.onSessionChange?.(session);
        } catch (persistenceError) {
          runtimeLifecycleErrors.push(persistenceError);
        }
        scheduleOrphanRuntimeFinalization(session.id, handle);
        runtimeLifecycleErrors.push(new Error(`AI Runtime 进程 ${handle.pid ?? session.id} 在 PID 持久化失败并发送 SIGKILL 后仍未确认退出。`));
      }
    } catch (finalizationError) {
      // 清理错误另行汇总；startSession 必须把 PID 持久化的原始错误交还调用方。
      runtimeLifecycleErrors.push(finalizationError);
    }
  }

  function scheduleOrphanRuntimeFinalization(sessionId: string, handle: AiRuntimeProcessHandle): void {
    if (orphanFinalizers.has(sessionId)) return;
    const finalizer = (async () => {
      if (!(await waitForRuntimeProcessTrees([handle], 5_000))) {
        runtimeLifecycleErrors.push(new Error(`AI Runtime 孤儿进程组 ${handle.pid ?? sessionId} 在 SIGKILL 后仍存活。`));
        return;
      }
      if (closed || handles.get(sessionId) !== handle) return;
      const current = sessions.get(sessionId);
      if (current) {
        current.status = processStartedFailureSessions.has(sessionId) ? 'failed' : stopRequestedSessions.has(sessionId) ? 'stopped' : 'failed';
        current.endedAt = now();
        try {
          appendLog(sessionId, 'system', 'AI Runtime 孤儿进程组已确认终止。');
        } catch (error) {
          runtimeLifecycleErrors.push(error);
        }
        try {
          options.onSessionChange?.(current);
        } catch (error) {
          runtimeLifecycleErrors.push(error);
        }
      }
      handles.delete(sessionId);
      stopRequestedSessions.delete(sessionId);
      redactedValues.delete(sessionId);
      terminalOutputBytes.delete(sessionId);
      completionResolvers.get(sessionId)?.();
      completionResolvers.delete(sessionId);
      completionPromises.delete(sessionId);
      processStartedFailureSessions.delete(sessionId);
    })().finally(() => orphanFinalizers.delete(sessionId));
    orphanFinalizers.set(sessionId, finalizer);
  }

  return {
    async startSession(input) {
      if (closing || closed) throw new Error('AI Runtime 正在关闭，不能启动新会话。');
      assertCwdInsideAllowedRoots(input.cwd, resolveAllowedRoots());
      pruneCompletedRuntimeSessions();
      const sessionId = input.id ?? `ai-session-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      if (!sessionId.trim() || sessionId.length > 256 || sessions.has(sessionId)) throw new Error('AI Runtime 会话身份无效或已经存在。');
      const session: AiRuntimeSession = {
        id: sessionId,
        projectId: input.projectId,
        taskId: input.taskId,
        command: input.command,
        args: input.args ?? [],
        cwd: input.cwd,
        status: 'running',
        startedAt: now(),
      };
      const processIdentityToken = randomUUID();
      sessions.set(session.id, session);
      terminalOutputBytes.set(session.id, 0);
      const completion = new Promise<void>((resolveCompletion) => {
        completionResolvers.set(session.id, resolveCompletion);
      });
      completionPromises.set(session.id, completion);
      const processStarted = new Promise<void>((resolveProcessStarted) => {
        processStartedResolvers.set(session.id, resolveProcessStarted);
      });
      pendingProcessStarted.set(session.id, processStarted);
      redactedValues.set(session.id, [...(input.redactValues ?? []).filter((value) => value.length > 0), processIdentityToken]);
      let handle: AiRuntimeProcessHandle;
      try {
        options.onSessionChange?.(session);
        // 先等待身份落盘，再启动进程；持久化失败时不能留下无法安全识别的后台进程。
        await options.onProcessIdentity?.({ sessionId: session.id, token: processIdentityToken });
        if (closing || closed) throw new Error('AI Runtime 正在关闭，不能继续启动新会话。');
        if (stopRequestedSessions.has(session.id)) throw new Error('AI Runtime 会话在 spawn 前已收到停止请求，已取消启动。');
        /** 首屏尺寸必须排在任何 Shell 输出之前，冷回放才能恢复 zsh 的行内清除语义。 */
        if (input.terminal !== false && input.cols !== undefined && input.rows !== undefined) {
          options.onTerminalSize?.({ sessionId: session.id, cols: input.cols, rows: input.rows, byteOffset: 0, createdAt: now() });
        }
        appendLog(session.id, 'system', `启动 AI Runtime 会话：${[input.command, ...(input.args ?? [])].join(' ')}`);
        // 命令的进程管理与终端设备分配分开，避免普通 AI 命令消耗系统伪终端。
        handle = (input.terminal === false ? spawnWithNodeChildProcess : spawn)(input.command, input.args ?? [], {
          cwd: input.cwd,
          cols: input.cols,
          rows: input.rows,
          windowsVerbatimArguments: input.windowsVerbatimArguments,
          windowsSandboxPolicy: input.windowsSandboxPolicy,
          env: {
            ...businessProcessEnvironment(input.env),
            [RUNTIME_PROCESS_IDENTITY_ENV]: processIdentityToken,
          },
        });
      } catch (error) {
        session.status = 'failed';
        session.endedAt = now();
        settleProcessStarted(session.id);
        try {
          appendLog(session.id, 'system', error instanceof Error ? error.message : String(error));
        } catch (logError) {
          runtimeLifecycleErrors.push(logError);
        }
        redactedValues.delete(session.id);
        terminalOutputBytes.delete(session.id);
        if (!closing && !closed) {
          try {
            options.onSessionChange?.(session);
          } catch (persistenceError) {
            runtimeLifecycleErrors.push(persistenceError);
          }
        }
        completionResolvers.get(session.id)?.();
        completionResolvers.delete(session.id);
        completionPromises.delete(session.id);
        stopRequestedSessions.delete(session.id);
        throw error;
      }
      session.pid = handle.pid;
      handles.set(session.id, handle);
      try {
        handle
          .on('stdout', (value) => appendProcessOutput(session.id, 'stdout', value))
          .on('stderr', (value) => appendProcessOutput(session.id, 'stderr', value))
          .on('error', (value) => {
            if (closed) return;
            const current = sessions.get(session.id);
            if (!current) return;
            current.status = 'failed';
            appendLog(session.id, 'system', value instanceof Error ? value.message : String(value));
          })
          // close 在 stdout/stderr 都关闭后触发，作为日志已排空的终态屏障；exit 可能早于最后一批输出。
          .on('close', (value) => {
            closedProcessHandles.add(handle);
            void scheduleRuntimeSessionCloseFinalization(session.id, handle, value);
          });
        if (options.onProcessStarted) {
          if (typeof handle.pid !== 'number' || !Number.isSafeInteger(handle.pid) || handle.pid <= 0) throw new Error('AI Runtime spawn 后未返回可持久化的进程 PID。');
          await options.onProcessStarted({ sessionId: session.id, pid: handle.pid });
        }
        if (closing || closed) throw new Error('AI Runtime 在进程 PID 持久化期间开始关闭，已取消本次启动。');
        settleProcessStarted(session.id);
        // PID 已持久化后再发布带 PID 的运行态；若进程已在 callback 期间退出，close 已负责发布真实终态。
        if (!closing && !closed && handles.get(session.id) === handle && session.status === 'running') options.onSessionChange?.(session);
      } catch (error) {
        session.status = 'failed';
        processStartedFailureSessions.add(session.id);
        settleProcessStarted(session.id);
        await terminateRuntimeAfterProcessStartedFailure(session, handle, completion, error);
        throw error;
      }
      return session;
    },
    getSession(sessionId) {
      return sessions.get(sessionId);
    },
    listSessions() {
      return [...sessions.values()].sort((left, right) => right.startedAt.localeCompare(left.startedAt));
    },
    getLogs(sessionId) {
      return logs.get(sessionId) ?? [];
    },
    inputSession(sessionId, input) {
      const session = requireRuntimeSession(sessions, sessionId);
      const handle = handles.get(sessionId);
      if (!handle?.write) throw new Error('AI Runtime 当前会话不支持输入。');
      handle.write(input);
      // 交互式终端会按键持续写入；输入正文与逐键回执都不进入日志或 WAL。
      return session;
    },
    interruptSession(sessionId) {
      const session = requireRuntimeSession(sessions, sessionId);
      const handle = handles.get(sessionId);
      if (!handle) throw new Error('AI Runtime session not found');
      signalRuntimeHandle(handle, 'SIGINT');
      appendLog(sessionId, 'system', '已发送 interrupt 到 AI Runtime 会话');
      return session;
    },
    resizeSession(sessionId, cols, rows) {
      const session = requireRuntimeSession(sessions, sessionId);
      const handle = handles.get(sessionId);
      if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols <= 0 || rows <= 0) throw new Error('Runtime 终端尺寸无效。');
      if (!handle?.resize) throw new Error('AI Runtime 当前会话不支持 resize。');
      /** resize 前先固化此前输出，保证尺寸事件的字节位置与原始日志一致。 */
      flushProcessOutput(sessionId);
      handle.resize(cols, rows);
      options.onTerminalSize?.({ sessionId, cols, rows, byteOffset: terminalOutputBytes.get(sessionId) ?? 0, createdAt: now() });
      return session;
    },
    getTerminalSnapshot(sessionId) {
      const session = requireRuntimeSession(sessions, sessionId);
      return {
        sessionId,
        status: session.status,
        command: [session.command, ...session.args].join(' '),
        cwd: session.cwd,
        logs: logs.get(sessionId) ?? [],
        logsTruncated: truncatedLogSessions.has(sessionId),
        capturedAt: now(),
      };
    },
    async waitForSessionCompletion(sessionId, timeoutMs) {
      const completion = completionPromises.get(sessionId);
      if (!completion) return sessions.get(sessionId)?.status !== 'running';
      return waitForRuntimeCompletions([completion], timeoutMs);
    },
    stopSession(sessionId) {
      const session = requireRuntimeSession(sessions, sessionId);
      const handle = handles.get(sessionId);
      if (session.status === 'orphan_detected' && handle) {
        if (stopEscalations.has(sessionId) || orphanFinalizers.has(sessionId)) return session;
        stopRequestedSessions.add(sessionId);
        signalRuntimeHandle(handle, 'SIGKILL');
        scheduleOrphanRuntimeFinalization(sessionId, handle);
        appendLog(sessionId, 'system', '已重新强制终止 AI Runtime 孤儿进程组');
        return session;
      }
      if (session.status === 'running' && !stopRequestedSessions.has(sessionId)) {
        stopRequestedSessions.add(sessionId);
        try {
          if (handle) signalRuntimeHandle(handle, 'SIGTERM');
        } catch (error) {
          stopRequestedSessions.delete(sessionId);
          throw error;
        }
        if (handle) scheduleRuntimeStopEscalation(sessionId, handle);
        appendLog(sessionId, 'system', 'AI Runtime 会话已请求停止');
      }
      return session;
    },
    killSession(sessionId, signal) {
      const session = requireRuntimeSession(sessions, sessionId);
      const handle = handles.get(sessionId);
      if (handle) signalRuntimeHandle(handle, signal);
      appendLog(sessionId, 'system', `已向 AI Runtime 会话发送 ${signal}`);
      if (session.status === 'orphan_detected' && handle && signal === 'SIGKILL') scheduleOrphanRuntimeFinalization(sessionId, handle);
      return session;
    },
    close() {
      closePromise ??= closeRuntimeManager().catch((error) => {
        // 未确认清理完成时保留 manager 与 handle，可由调用方再次 stop/close，不能把失败 close 固化为假成功。
        if (!closed) closePromise = undefined;
        throw error;
      });
      return closePromise;
    },
  };

  async function closeRuntimeManager(): Promise<void> {
    closing = true;
    const pending = [...completionPromises.values(), ...pendingProcessStarted.values(), ...stopEscalations.values()];
    const terminationErrors: unknown[] = runtimeLifecycleErrors.splice(0);
    for (const [sessionId, handle] of handles) {
      stopRequestedSessions.add(sessionId);
      try {
        signalRuntimeHandle(handle, 'SIGTERM');
      } catch (error) {
        terminationErrors.push(error);
      }
    }
    let drained = pending.length === 0 || (await waitForRuntimeCompletions(pending, 5_000));
    if (!drained || handles.size > 0) {
      for (const handle of handles.values()) {
        try {
          signalRuntimeHandle(handle, 'SIGKILL');
        } catch (error) {
          terminationErrors.push(error);
        }
      }
      if (!drained) drained = await waitForRuntimeCompletions(pending, 5_000);
    }
    const confirmedExitedWithoutClose = [...handles.entries()].filter(([sessionId, handle]) => !pendingProcessStarted.has(sessionId) && !runtimeProcessTreeIsAlive(handle));
    await Promise.all(confirmedExitedWithoutClose.map(([sessionId, handle]) => scheduleRuntimeSessionCloseFinalization(sessionId, handle, null)));
    if (!drained) drained = await waitForRuntimeCompletions(pending, 1_000);
    if (!drained || handles.size > 0) {
      // 未确认退出时保持 orphan + handle；调用方必须处理 close 失败，不能继续关闭数据库或制造假终态。
      for (const [sessionId] of handles) {
        const session = sessions.get(sessionId);
        if (session) {
          session.status = 'orphan_detected';
          session.endedAt = undefined;
          try {
            appendLog(sessionId, 'system', 'AI Runtime 强制关闭后仍未确认进程树退出，已保留 handle 等待继续终止。');
          } catch (error) {
            terminationErrors.push(error);
          }
          try {
            options.onSessionChange?.(session);
          } catch (error) {
            terminationErrors.push(error);
          }
        }
      }
      terminationErrors.push(new Error(`AI Runtime 关闭超时，仍保留未确认终止的启动回调或进程 handle；drained=${drained} handles=${handles.size}。`));
      if (terminationErrors.length === 1) throw terminationErrors[0];
      throw new AggregateError(terminationErrors, 'AI Runtime 关闭时存在多个进程终结错误。');
    }
    closed = true;
    terminationErrors.push(...runtimeLifecycleErrors.splice(0));
    if (terminationErrors.length === 1) throw terminationErrors[0];
    if (terminationErrors.length > 1) throw new AggregateError(terminationErrors, 'AI Runtime 关闭时存在多个进程终结错误。');
  }
}

function compactRuntimeLogForMemory(entry: AiRuntimeLogEntry): AiRuntimeLogEntry {
  const encoded = Buffer.from(entry.text);
  if (encoded.byteLength <= MAX_IN_MEMORY_RUNTIME_LOG_BYTES) return entry;
  const marker = '[内存仅保留该超大日志块的末尾，完整内容已写入持久化日志]\n';
  const markerBytes = Buffer.byteLength(marker);
  let suffixStart = encoded.byteLength - (MAX_IN_MEMORY_RUNTIME_LOG_BYTES - markerBytes);
  while (suffixStart < encoded.byteLength && (encoded[suffixStart]! & 0xc0) === 0x80) suffixStart += 1;
  const suffix = encoded.subarray(suffixStart).toString('utf8');
  return { ...entry, text: `${marker}${suffix}` };
}

async function waitForRuntimeCompletions(completions: readonly Promise<void>[], timeoutMs: number): Promise<boolean> {
  const deadlineAt = Date.now() + timeoutMs;
  const maximumTimerSegmentMs = 24 * 60 * 60 * 1_000;
  while (true) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) return false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const completed = await Promise.race([
      Promise.all(completions).then(() => true),
      new Promise<boolean>((resolveTimeout) => {
        timeout = setTimeout(() => resolveTimeout(false), Math.min(remainingMs, maximumTimerSegmentMs));
      }),
    ]).finally(() => {
      if (timeout) clearTimeout(timeout);
    });
    if (completed) return true;
  }
}

/** 没有 PTY 时仍保留标准输入通道，供同一个受管命令继续交互。 */
function spawnWithNodeChildProcess(command: string, args: string[], options: AiRuntimeSpawnOptions): AiRuntimeProcessHandle {
  if (process.platform === 'win32') return spawnWindowsRuntime(command, args, { ...options, terminal: false });
  const useProcessGroup = true;
  const child = nodeSpawn(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    shell: false,
    // POSIX 下为每个 Runtime 建立独立进程组，停止/超时时才能连同 shell 的子进程一起终止。
    detached: useProcessGroup,
  });
  return {
    pid: child.pid,
    on(event, callback) {
      if (event === 'stdout') child.stdout?.on('data', callback);
      if (event === 'stderr') child.stderr?.on('data', callback);
      if (event === 'exit') child.on('exit', callback);
      if (event === 'close') child.on('close', callback);
      if (event === 'error') {
        child.on('error', callback);
        child.stdin?.on('error', callback);
      }
      return this;
    },
    /** 输入错误由同一 Runtime 错误通道记录，不重启原命令。 */
    write(input) {
      if (!child.stdin?.writable || child.stdin.destroyed) throw new Error('命令的输入通道已关闭。');
      child.stdin.write(input);
    },
    kill(signal) {
      if (useProcessGroup && child.pid) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          // 进程组可能已退出；回退到直接信号以覆盖 spawn/exit 的竞争窗口。
        }
      }
      child.kill(signal);
    },
  };
}

/** 受管 Windows Runtime 与 Provider 使用相同程序解析，批处理参数只转义一次。 */
function spawnWindowsRuntime(command: string, args: string[], options: AiRuntimeSpawnOptions): AiRuntimeProcessHandle {
  /** 已解析的 cmd 脚本保持原参数，其余命令按 PATH/PATHEXT 查找。 */
  const invocation = options.windowsVerbatimArguments ? { command, args, env: options.env } : resolveExecutableInvocation(command, args, options);
  return createWindowsNativeRuntimeSpawn({ terminal: options.terminal })(invocation.command, invocation.args, { ...options, ...invocation });
}

function assertCwdInsideAllowedRoots(cwd: string, allowedRoots: readonly string[]): void {
  const resolvedCwd = resolve(cwd);
  for (const allowedRoot of allowedRoots) {
    const resolvedRoot = resolve(allowedRoot);
    const relativePath = relative(resolvedRoot, resolvedCwd);
    if (!relativePath.startsWith('..') && relativePath !== '..' && resolve(resolvedCwd) === resolvedCwd) {
      return;
    }
  }
  throw new Error('AI Runtime 工作目录必须位于允许的项目目录内。');
}

function decodeProcessChunk(value: unknown): string {
  return value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : String(value);
}

function redactSensitiveText(text: string): string {
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/giu, '[REDACTED SSH PRIVATE KEY]')
    .replace(/\b(authorization)\s*:\s*Bearer\s+[^\s]+/giu, '$1: Bearer [REDACTED]')
    .replace(/\bBearer\s+[^\s]+/giu, 'Bearer [REDACTED]')
    .replace(/\b(cookie)\s*:\s*[^\n\r]+/giu, '$1: [REDACTED]')
    .replace(/\b([A-Z0-9_.-]*(?:token|api[_-]?key|password|secret)[A-Z0-9_.-]*)\s*[:=]\s*("[^"\n\r]*"|'[^'\n\r]*'|[^\s,;]+)/giu, '$1=[REDACTED]');
}

function redactExactValues(text: string, values: string[]): string {
  let redacted = text;
  for (const value of values) {
    if (!value) continue;
    redacted = redacted.split(value).join('[REDACTED]');
  }
  return redacted;
}

function requireRuntimeSession(sessions: Map<string, AiRuntimeSession>, sessionId: string): AiRuntimeSession {
  const session = sessions.get(sessionId);
  if (!session) throw new Error(`AI Runtime session not found: ${sessionId}`);
  return session;
}

export * from './antigravityRuntimeDriver.js';
export { zeusAcpMcpServerName } from './acpNativeMcpBridge.js';
export { acpHistoryWindow, acpHistoryContent, acpMaxPromptUtf8Bytes, defaultPortableInlineHistoryBytes, estimateAcpTextTokens } from './acpPortableHistory.js';
export type { AcpAvailableCommand, AcpInteraction, AcpModel, AcpRuntimeOptions } from './acpRuntimeDriver.js';
export * from './grokRuntimeDriver.js';

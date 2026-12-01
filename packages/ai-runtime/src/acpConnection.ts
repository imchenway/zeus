import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { acpRecord as record } from './acpInteractions.js';
import { CodexJsonLineDecoder as JsonLineDecoder, type CodexWireId as RpcId, type CodexWireMessage as RpcMessage } from './codexAppServerProtocol.js';
import { resolveExecutableInvocation } from './commandExecution.js';

/** CLI 故障由各运行时转换为面向用户的稳定错误。 */
interface AcpConnectionFaults {
  protocol(): Error;
  timeout(): Error;
  exit(): Error;
  rpc(error: { code: number; message: string; data?: unknown }): Error;
}

export interface AcpConnectionCallbacks {
  onMessage(connection: AcpConnection, message: RpcMessage): void;
  onClose(connection: AcpConnection, error: Error): void;
}

/** 与一条官方 ACP 请求对应的回执。 */
interface PendingRpc {
  resolve(result: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout> | null;
}

/** ACP 按换行传输 JSON-RPC，复用已有的有界帧解码。 */
export class AcpConnection {
  /** 使不同 CLI 子进程发出的会话事件可区分。 */
  readonly generationId = randomUUID();
  /** 未收到响应的请求由本进程持有。 */
  private readonly pending = new Map<RpcId, PendingRpc>();
  /** 与子进程 stdout 绑定的帧解码器。 */
  private readonly decoder = new JsonLineDecoder();
  /** JSON-RPC 请求 ID 在同一进程内递增。 */
  private nextId = 0;
  /** 终止后拒绝新写入。 */
  private closed = false;

  /** 初始化完成后，调用方仍须确认连接存活。 */
  get isClosed(): boolean {
    return this.closed;
  }

  /** 建立子进程读写边界，stderr 可能包含 OAuth 信息，直接消费且不保存。 */
  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    readonly workspace: string,
    readonly diagnosticPath: string | null,
    private readonly faults: AcpConnectionFaults,
    onMessage: (connection: AcpConnection, message: RpcMessage) => void,
    private readonly onClose: (connection: AcpConnection, error: Error) => void,
  ) {
    child.stderr.resume();
    child.stdout.on('data', (chunk: Buffer) => {
      for (const frame of this.decoder.push(chunk)) {
        if (this.closed) break;
        if (frame.type === 'protocol_error') {
          this.close(this.faults.protocol());
          break;
        }
        if ('method' in frame.message) {
          onMessage(this, frame.message);
          continue;
        }
        const reply = this.pending.get(frame.message.id);
        if (!reply) continue;
        this.pending.delete(frame.message.id);
        if (reply.timer) clearTimeout(reply.timer);
        if (frame.message.error) reply.reject(this.faults.rpc(frame.message.error));
        else reply.resolve(frame.message.result);
      }
    });
    child.stdin.on('error', () => this.close());
    child.on('error', () => this.close());
    child.on('close', () => this.close());
  }

  /** 该进程在 initialize 回执中声明的认证方式。 */
  authMethods: unknown[] = [];

  /** Agent 在初始化时确认的能力，以实际协议回执为准。 */
  capabilities: Record<string, unknown> = {};

  /** 活跃的本地 CLI 进程。 */
  get pid(): number | null {
    return this.child.pid ?? null;
  }

  /** 登录有独立的等待区间。轮次由用户停止，不对正常长轮次设置硬超时。 */
  request(method: string, params: object, timeoutMs: number | null = 15_000): Promise<unknown> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs === null ? null : setTimeout(() => this.close(this.faults.timeout()), timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ id, method, params });
      } catch (error) {
        this.close();
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  /** 向 CLI 写入一条 ACP 消息，可通过回调确认此帧写入。 */
  write(message: object, onWritten?: (error?: Error | null) => void): void {
    if (this.closed || !this.child.stdin.writable) throw this.faults.exit();
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n', onWritten);
  }

  /** 等待标准输入确认本帧已写入，管道断开不能当作已交付。 */
  reply(message: object): Promise<void> {
    return new Promise((resolve, reject) => {
      this.write(message, (error) => (error ? reject(error) : resolve()));
    });
  }

  /** 退出或取消登录时收敛当前连接，避免旧回执污染新进程。 */
  close(error = this.faults.exit()): void {
    if (this.closed) return;
    this.closed = true;
    for (const item of this.pending.values()) {
      if (item.timer) clearTimeout(item.timer);
      item.reject(error);
    }
    this.pending.clear();
    this.onClose(this, error);
    if (this.child.exitCode === null) this.child.kill();
  }
}

/** 统一启动和初始化 ACP 子进程；供应商负责命令、环境和账号边界。 */
export async function launchAcpConnection(
  options: AcpConnectionCallbacks & {
    executable: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    faults: AcpConnectionFaults;
    diagnosticPath?: string;
    cleanup?(): void;
    signal?: AbortSignal;
    clientCapabilities?: object;
  },
): Promise<AcpConnection> {
  options.signal?.throwIfAborted();
  const invocation = resolveExecutableInvocation(options.executable, options.args, { env: options.env, cwd: options.cwd });
  const child = spawn(invocation.command, invocation.args, {
    cwd: options.cwd,
    env: invocation.env,
    windowsHide: true,
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    stdio: 'pipe',
  });
  if (options.cleanup) child.once('close', options.cleanup);
  const connection = new AcpConnection(child, options.cwd, options.diagnosticPath ?? null, options.faults, options.onMessage, options.onClose);
  const abort = () => connection.close();
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    const result = record(await connection.request('initialize', { protocolVersion: 1, clientInfo: { name: 'zeus', version: '0.1.0' }, clientCapabilities: options.clientCapabilities ?? { elicitation: { form: {} } } }));
    options.signal?.throwIfAborted();
    if (result.protocolVersion !== 1) throw options.faults.protocol();
    connection.authMethods = Array.isArray(result.authMethods) ? result.authMethods : [];
    connection.capabilities = record(result.agentCapabilities);
    return connection;
  } catch (error) {
    connection.close();
    options.signal?.throwIfAborted();
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', abort);
  }
}

/** ACP 驱动沿用 Zeus 通用错误契约。 */
export function acpError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

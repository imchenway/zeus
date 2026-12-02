import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentSessionIdentity } from './agentRuntimeContracts.js';
import type { PiDynamicToolSpec, PiZeusToolBroker, PiZeusToolDefinitionSpec } from './piSdkRuntimeDriver.js';

/** ACP 会话内 Zeus 原生/插件工具桥接使用的稳定 MCP 服务器名称。 */
export const zeusAcpMcpServerName = 'zeus_native' as const;

/** MCP JSON-RPC 请求体上限，防止异常大包拖垮回环桥接。 */
const maximumMcpRequestBytes = 4 * 1024 * 1024;

/** 标准 ACP Streamable HTTP MCP 声明，供 session/new、session/load 与插件配置共用。 */
export interface AcpMcpHttpServerSpec {
  type: 'http';
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

/** 仅对当前活跃轮次暴露调用归属与取消信号。 */
export interface AcpMcpActiveRunContext {
  session: AgentSessionIdentity;
  nativeRunId: string;
  signal: AbortSignal;
}

/** 单条 ACP 会话持有的桥接租约，随连接生命周期自动失效。 */
export interface AcpMcpSessionLease {
  readonly server: AcpMcpHttpServerSpec;
  bindSession(getActiveRun: () => AcpMcpActiveRunContext | null): void;
  setTools(tools: readonly AcpMcpToolSpec[]): void;
  revoke(): void;
}

export interface AcpMcpToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface LeaseEntry {
  tokenBuffer: Buffer;
  tools: Map<string, AcpMcpToolSpec>;
  getActiveRun: (() => AcpMcpActiveRunContext | null) | null;
}

/** 将 Pi 原生工具与动态插件工具归一化为 MCP tools/list 所需结构。 */
export function toAcpMcpTools(nativeTools: readonly PiZeusToolDefinitionSpec[], dynamicTools: readonly PiDynamicToolSpec[] = []): AcpMcpToolSpec[] {
  const deduped = new Map<string, AcpMcpToolSpec>();
  for (const tool of nativeTools) {
    deduped.set(tool.name, { name: tool.name, description: tool.description, inputSchema: normalizeInputSchema(tool.parameters) });
  }
  for (const tool of dynamicTools) {
    deduped.set(tool.name, { name: tool.name, description: tool.description, inputSchema: normalizeInputSchema(tool.inputSchema) });
  }
  return [...deduped.values()];
}

/** 仅监听本机回环的极简 Streamable HTTP MCP 桥接，将 ACP 工具调用转回 Zeus 的权威执行边界。 */
export class AcpNativeMcpBridge {
  private readonly leases = new Map<string, LeaseEntry>();
  private server: Server | null = null;
  private listening: Promise<number> | null = null;
  private closed = false;

  constructor(private readonly toolBroker: PiZeusToolBroker) {}

  /** 为单条 ACP 业务连接分配独立路径与 256-bit Bearer Token。 */
  async allocateLease(tools: readonly AcpMcpToolSpec[]): Promise<AcpMcpSessionLease> {
    if (this.closed) throw new Error('ACP 原生工具桥接已关闭。');
    const port = await this.ensureListening();
    const id = randomUUID();
    const token = randomBytes(32).toString('hex');
    const entry: LeaseEntry = {
      tokenBuffer: Buffer.from(`Bearer ${token}`, 'utf8'),
      tools: new Map(tools.map((tool) => [tool.name, tool])),
      getActiveRun: null,
    };
    this.leases.set(id, entry);
    return {
      server: {
        type: 'http',
        name: zeusAcpMcpServerName,
        url: `http://127.0.0.1:${port}/mcp/${id}`,
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
      },
      bindSession: (getActiveRun) => {
        if (this.leases.get(id) === entry) entry.getActiveRun = getActiveRun;
      },
      setTools: (nextTools) => {
        if (this.leases.get(id) === entry) entry.tools = new Map(nextTools.map((tool) => [tool.name, tool]));
      },
      revoke: () => {
        this.leases.delete(id);
      },
    };
  }

  /** 驱动关闭时撤销所有租约并释放本机回环端口。 */
  async close(): Promise<void> {
    this.closed = true;
    this.leases.clear();
    const activeServer = this.server;
    this.server = null;
    this.listening = null;
    if (!activeServer) return;
    await new Promise<void>((resolve) => activeServer.close(() => resolve()));
  }

  private ensureListening(): Promise<number> {
    if (this.listening) return this.listening;
    const server = createServer((req, res) => {
      void this.handleHttpRequest(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        if (!res.writableEnded) res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal bridge error' } }));
      });
    });
    this.server = server;
    this.listening = new Promise<number>((resolve, reject) => {
      server.once('error', (error) => {
        this.server = null;
        this.listening = null;
        reject(error);
      });
      server.listen(0, '127.0.0.1', () => {
        const address = server.address() as AddressInfo | null;
        if (!address || typeof address.port !== 'number') {
          this.server = null;
          this.listening = null;
          reject(new Error('无法获取 ACP 原生工具桥接端口。'));
          return;
        }
        server.unref();
        resolve(address.port);
      });
    });
    return this.listening;
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if ((req.method !== 'POST' && req.method !== 'DELETE') || !pathname.startsWith('/mcp/')) {
      res.writeHead(404);
      res.end();
      return;
    }
    const leaseId = pathname.slice('/mcp/'.length);
    const entry = leaseId ? this.leases.get(leaseId) : undefined;
    if (!entry || !matchesAuthorization(req.headers.authorization, entry.tokenBuffer)) {
      res.writeHead(401);
      res.end();
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    const rawBody = await readUtf8Body(req, maximumMcpRequestBytes);
    if (rawBody === null) {
      res.writeHead(413);
      res.end();
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      writeJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const message = asRecord(parsed);
    const method = typeof message.method === 'string' ? message.method : '';
    const id = message.id;
    // MCP 通知（无 id，如 notifications/initialized）按 Streamable HTTP 约定返回 202。
    if (id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    if (method === 'initialize') {
      const params = asRecord(message.params);
      const protocolVersion = typeof params.protocolVersion === 'string' && params.protocolVersion.trim() ? params.protocolVersion : '2025-03-26';
      writeJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: zeusAcpMcpServerName, version: '0.1.0' },
        },
      });
      return;
    }
    if (method === 'ping') {
      writeJson(res, 200, { jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'tools/list') {
      writeJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          tools: [...entry.tools.values()].map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        },
      });
      return;
    }
    if (method === 'tools/call') {
      const result = await this.handleToolCall(entry, asRecord(message.params));
      writeJson(res, 200, { jsonrpc: '2.0', id, result });
      return;
    }
    writeJson(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }

  private async handleToolCall(entry: LeaseEntry, params: Record<string, unknown>): Promise<{ content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>; isError?: boolean }> {
    const toolName = typeof params.name === 'string' ? params.name.trim() : '';
    if (!toolName || !entry.tools.has(toolName)) {
      return { content: [{ type: 'text', text: `Zeus 原生工具不存在或未对当前会话开放：${toolName || '<empty>'}` }], isError: true };
    }
    const activeRun = entry.getActiveRun?.() ?? null;
    if (!activeRun || activeRun.signal.aborted) {
      return { content: [{ type: 'text', text: '当前没有活跃的会话轮次，工具未执行。' }], isError: true };
    }
    const args = asRecord(params.arguments);
    const meta = asRecord(params._meta);
    const toolCallId = typeof meta.toolCallId === 'string' && meta.toolCallId.trim() ? meta.toolCallId.trim() : `acp_mcp_${randomUUID()}`;
    try {
      const result = await this.toolBroker.execute({
        requestId: `acp_tool_${randomUUID()}`,
        session: activeRun.session,
        nativeRunId: activeRun.nativeRunId,
        toolCallId,
        toolName,
        args,
        signal: activeRun.signal,
      });
      const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [];
      const textItems = (result.contentItems ?? []).filter((item): item is { type: 'text'; text: string } => item.type === 'text');
      if (textItems.length > 0) {
        for (const item of textItems) content.push({ type: 'text', text: item.text });
      } else {
        content.push({ type: 'text', text: result.text });
      }
      // 通过受控归档接口还原低分辨率图片，复用现有图片体积边界与归档句柄。
      if (result.imageReferences?.length && this.toolBroker.readImage) {
        for (const reference of result.imageReferences) {
          try {
            const image = await this.toolBroker.readImage({ session: activeRun.session, reference, signal: activeRun.signal });
            content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
          } catch {
            content.push({ type: 'text', text: `图片归档读取失败（句柄：${reference.handle}）。` });
          }
        }
      }
      return { content, ...(result.isError ? { isError: true } : {}) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { content: [{ type: 'text', text: message || 'Zeus 原生工具执行失败。' }], isError: true };
    }
  }
}

function normalizeInputSchema(value: unknown): Record<string, unknown> {
  const schema = asRecord(value);
  return schema.type === 'object' ? schema : { type: 'object', properties: {}, ...schema };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function matchesAuthorization(header: string | undefined, expected: Buffer): boolean {
  if (typeof header !== 'string') return false;
  const actual = Buffer.from(header, 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function readUtf8Body(req: IncomingMessage, limitBytes: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let exceeded = false;
    req.on('data', (chunk: Buffer) => {
      if (exceeded) return;
      total += chunk.length;
      if (total > limitBytes) {
        exceeded = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(exceeded ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function writeJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.writeHead(statusCode, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

/** 已登记且属于 Zeus 的单个 Serve 端口；禁止重置全局配置。 */
export interface MobileServeOwnership {
  /** DNS 主机和端口的配置键。 */
  host: string;
  /** 本机代理目标。 */
  target: string;
  /** 独立 HTTPS 端口。 */
  port: number;
}

/** 新转发可能已写入；把原先空闲的端口交给网关按归属回滚。 */
export class MobileServeSetupError extends Error {
  constructor(
    readonly owner: MobileServeOwnership,
    message: string,
  ) {
    super(message);
  }
}

/** Tailscale 只通过固定安装位置的 CLI 调用，不执行用户提供的 shell。 */
const cliLocations = ['/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale'];
/** 标准库子进程接口，所有调用有时间与输出上限。 */
const runFile = promisify(execFile);

/** 执行固定参数的 Tailscale 命令，并保留非敏感失败说明。 */
async function runTailscale(args: string[]): Promise<string> {
  const path = cliLocations.find((candidate) => existsSync(candidate));
  if (!path) throw new Error('未安装 Tailscale。请安装并登录后重试。');
  try {
    const { stdout } = await runFile(path, args, { env: { ...process.env, TAILSCALE_BE_CLI: '1' }, timeout: 12_000, maxBuffer: 1024 * 1024 });
    if (/CLI failed|CLIError|failed to start/i.test(stdout)) throw new Error('Tailscale CLI 无法启动，请打开 Tailscale 完成登录并检查安装。');
    return stdout;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Tailscale CLI')) throw error;
    if (error && typeof error === 'object' && 'killed' in error && error.killed === true) throw new Error('Tailscale CLI 响应超时。请确认 Mac 上的 Tailscale 已运行并完成登录。');
    throw new Error('Tailscale 命令未成功完成。请确认应用已运行、账号已登录，并在 Tailscale 中授权 HTTPS；现有转发配置不会被覆盖。');
  }
}

/** 读取机器可解析结果，拒绝把 CLI 错误正文当作成功。 */
async function readJson(args: string[], allowEmptyServe = false): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await runTailscale(args));
    // 从未配置过 Serve 的客户端可返回 JSON null。
    if (value === null && allowEmptyServe) return {};
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof Error && !(error instanceof SyntaxError)) throw error;
  }
  throw new Error('Tailscale 返回了无法识别的状态，请检查安装后重试。');
}

/** 从状态中读取可用的 Tailnet DNS 名称。 */
export async function readMobileTailscaleHost(port: number): Promise<string> {
  const state = await readJson(['status', '--json']);
  const self = record(state.Self);
  const dns = typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/u, '') : '';
  if (state.BackendState !== 'Running' || !/^[a-z0-9.-]+\.ts\.net$/iu.test(dns)) throw new Error('Tailscale 尚未连接或缺少设备 DNS 地址。请完成登录并开启 MagicDNS。');
  return `${dns}:${port}`;
}

/** 只有完全一致的单一 HTTP 代理才可被认作本任务的 Serve 配置。 */
function ownsPort(state: Record<string, unknown>, owner: MobileServeOwnership): boolean {
  const handlers = record(record(record(state.Web)[owner.host]).Handlers);
  const tcp = record(record(state.TCP)[String(owner.port)]);
  return Object.keys(handlers).length === 1 && record(handlers['/']).Proxy === owner.target && Object.keys(tcp).length === 1 && tcp.HTTPS === true && record(state.AllowFunnel)[owner.host] !== true;
}

/** 启用独立 Serve 端口；已有配置只有登记的原目标完全一致时才可复用。 */
export async function enableMobileServe(owner: MobileServeOwnership, previous: MobileServeOwnership | null): Promise<void> {
  const state = await readJson(['serve', 'status', '--json'], true);
  const portKey = String(owner.port);
  const foregroundConflict = Object.values(record(state.Foreground)).some((config) => Object.hasOwn(record(record(config).TCP), portKey));
  if (foregroundConflict) throw new Error(`Tailscale 的 ${owner.port} 端口已有前台转发，请选择独立 HTTPS 端口。`);
  const occupied = Object.hasOwn(record(state.TCP), String(owner.port)) || Object.hasOwn(record(state.Web), owner.host) || record(state.AllowFunnel)[owner.host] === true;
  if (occupied && (!previous || previous.host !== owner.host || previous.target !== owner.target || previous.port !== owner.port || !ownsPort(state, previous)))
    throw new Error(`Tailscale 的 ${owner.port} 端口已有其他配置，请选择独立 HTTPS 端口。`);
  try {
    if (!occupied) await runTailscale(['serve', '--bg', `--https=${owner.port}`, owner.target]);
    if (!ownsPort(await readJson(['serve', 'status', '--json'], true), owner)) throw new Error('尚未确认 HTTPS 转发成功。请检查 Tailscale 的 HTTPS 授权与访问策略。');
  } catch (error) {
    if (!occupied) throw new MobileServeSetupError(owner, error instanceof Error ? error.message : 'Tailscale 转发未能确认。');
    throw error;
  }
}

/** 仅删除仍然指向本网关的端口，绝不运行 serve reset。 */
export async function disableMobileServe(owner: MobileServeOwnership): Promise<void> {
  const state = await readJson(['serve', 'status', '--json'], true);
  if (!ownsPort(state, owner)) return;
  await runTailscale(['serve', `--https=${owner.port}`, 'off']);
  if (ownsPort(await readJson(['serve', 'status', '--json'], true), owner)) throw new Error('Zeus 的 HTTPS 转发仍在运行，请重试关闭。');
}

/** 将外部 JSON 安全收窄为普通记录。 */
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

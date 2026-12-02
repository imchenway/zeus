import { useEffect, useRef, useState } from 'react';
import { mobileDefaultPorts, type MobileSettingsSnapshot } from '@zeus/shared';
import QRCode from 'qrcode';
import type { MobileApiClient } from '../features/remote/mobileApiClient.js';
import { Button } from '../ui/Button.js';

/** 原生 iPhone 配对入口，复用现有桌面设置布局。 */
export function MobileDeviceSettings({ client, language }: { client: MobileApiClient | null; language: 'zh-CN' | 'en-US' }) {
  /** 已确认的服务状态与表单草稿分离，轮询不会覆盖正在输入的端口。 */
  const [snapshot, setSnapshot] = useState<MobileSettingsSnapshot | null>(null);
  const [localPort, setLocalPort] = useState<number>(mobileDefaultPorts.localPort);
  const [httpsPort, setHttpsPort] = useState<number>(mobileDefaultPorts.httpsPort);
  /** 异步请求和二维码的界面状态。 */
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qr, setQr] = useState<{ value: string; url: string } | null>(null);
  /** 丢弃旧请求结果，避免配对批准后的界面倒退。 */
  const generation = useRef(0);
  const writing = useRef(false);
  /** 当前语言。 */
  const zh = language === 'zh-CN';

  /** 统一处理管理结果与刷新错误。 */
  async function run(operation: () => Promise<MobileSettingsSnapshot>, mutation = false): Promise<void> {
    if (writing.current) return;
    const current = ++generation.current;
    if (mutation) {
      writing.current = true;
      setBusy(true);
    }
    try {
      const result = await operation();
      if (current === generation.current) {
        setSnapshot(result);
        setError(null);
      }
    } catch (failure) {
      // 管理命令失败也可能已经关闭入口，从 Mac 重新读取实际状态。
      const latest = mutation && client ? await client.load().catch(() => null) : null;
      if (current === generation.current) {
        if (mutation) setSnapshot(latest);
        setError(failure instanceof Error ? failure.message : zh ? '移动设备管理失败。' : 'Mobile device management failed.');
      }
    } finally {
      if (mutation) {
        writing.current = false;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    if (client) void run(() => client.load());
    return () => {
      generation.current += 1;
    };
  }, [client]);
  useEffect(() => {
    if (snapshot) {
      setLocalPort(snapshot.configuration.localPort);
      setHttpsPort(snapshot.configuration.httpsPort);
    }
  }, [snapshot?.configuration.localPort, snapshot?.configuration.httpsPort]);
  useEffect(() => {
    if (!client || busy || (snapshot?.status !== 'starting' && !['waiting', 'pending'].includes(snapshot?.pairing?.status ?? ''))) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      await run(() => client.load());
      if (active) timer = window.setTimeout(() => void poll(), 2_000);
    };
    timer = window.setTimeout(() => void poll(), 2_000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [client, busy, snapshot?.status, snapshot?.pairing?.id, snapshot?.pairing?.status]);
  const waitingQr = snapshot?.pairing?.status === 'waiting' ? snapshot.pairing.qr : null;
  useEffect(() => {
    let active = true;
    setQr(null);
    if (waitingQr) {
      void QRCode.toDataURL(waitingQr, { width: 220, margin: 2 })
        .then((url) => {
          if (active) setQr({ value: waitingQr, url });
        })
        .catch(() => {
          if (active) setError('二维码生成失败，请使用地址和配对码。');
        });
    }
    return () => {
      active = false;
    };
  }, [waitingQr]);

  /** 配对和撤销只走本机认证后的管理接口。 */
  function manage(action: Parameters<MobileApiClient['manage']>[0], input: Record<string, unknown>): void {
    if (client && !busy) void run(() => client.manage(action, input), true);
  }

  /** 当前设备确认信息。 */
  const pairing = snapshot?.pairing;
  const validPorts = [localPort, httpsPort].every((port) => Number.isInteger(port) && port >= 1024 && port <= 65535);
  const statusLabels = zh ? { online: '已启用', starting: '正在启用', disabled: '未启用', error: '连接异常' } : { online: 'Enabled', starting: 'Starting', disabled: 'Disabled', error: 'Connection error' };
  return (
    <section className="settings-product-section" aria-labelledby="mobile-device-title">
      <header className="settings-section-heading">
        <strong id="mobile-device-title">{zh ? 'iPhone 移动设备' : 'iPhone devices'}</strong>
        <span>{zh ? 'Mac 与 iPhone 需要连接同一 Tailscale 网络。' : 'Connect the Mac and iPhone to the same Tailscale network.'}</span>
      </header>
      <section className="native-settings-pane">
        <section className="settings-config-row">
          <span className="settings-row-copy">
            <strong role="status">{snapshot ? statusLabels[snapshot.status] : error ? (zh ? '状态未知' : 'Status unknown') : zh ? '正在读取…' : 'Loading…'}</strong>
          </span>
          <span className="settings-row-action-rail">
            <Button unstyled type="button" disabled={!client || busy} onClick={() => client && void run(() => client.load())}>
              {zh ? '刷新' : 'Refresh'}
            </Button>
            <Button
              unstyled
              type="button"
              disabled={!client || busy || !snapshot || (!snapshot.configuration.enabled && !validPorts)}
              onClick={() => {
                if (!snapshot) return;
                if (!snapshot.configuration.enabled) manage('configure', { enabled: true, localPort, httpsPort });
                else if (window.confirm(zh ? '关闭后，手机将暂时无法访问这台 Mac。' : 'Disconnect mobile access to this Mac?')) manage('configure', { ...snapshot.configuration, enabled: false });
              }}
            >
              {snapshot?.configuration.enabled ? (zh ? '关闭连接' : 'Disable') : zh ? '启用连接' : 'Enable'}
            </Button>
          </span>
        </section>
        <section className="settings-config-row">
          <span className="settings-row-copy">
            <strong>{zh ? '连接端口' : 'Connection ports'}</strong>
            <small>{zh ? '占用时改用其他端口，不覆盖已有转发。' : 'Choose unused ports to preserve existing services.'}</small>
          </span>
          <span className="settings-row-field">
            <label>
              {zh ? '本机端口' : 'Local port'} <input type="number" min={1024} max={65535} value={localPort} disabled={busy} onChange={(event) => setLocalPort(Number(event.currentTarget.value))} />
            </label>
            <label>
              HTTPS <input type="number" min={1024} max={65535} value={httpsPort} disabled={busy} onChange={(event) => setHttpsPort(Number(event.currentTarget.value))} />
            </label>
          </span>
          <Button unstyled type="button" disabled={busy || !snapshot || !client || !validPorts} onClick={() => manage('configure', { enabled: snapshot?.configuration.enabled ?? false, localPort, httpsPort })}>
            {snapshot?.configuration.enabled ? (zh ? '保存并检测' : 'Save and check') : zh ? '保存端口' : 'Save ports'}
          </Button>
        </section>
        {error || snapshot?.error ? <p role="alert">{error ?? snapshot?.error}</p> : null}
        {snapshot?.url ? (
          <p>
            <code>{snapshot.url}</code>
          </p>
        ) : null}
        <Button unstyled type="button" disabled={busy || snapshot?.status !== 'online'} onClick={() => manage('pair', {})}>
          {zh ? '连接新设备' : 'Pair a device'}
        </Button>
        {pairing ? (
          <section aria-label={zh ? '设备配对' : 'Device pairing'}>
            {pairing.status === 'waiting' ? (
              <>
                {qr && qr.value === waitingQr ? <img src={qr.url} width={220} height={220} style={{ maxWidth: '100%', height: 'auto' }} alt={zh ? '使用 iPhone 上的 Zeus App 扫码' : 'Scan with Zeus on your iPhone'} /> : null}
                <p>
                  {zh ? '配对码' : 'Pairing code'}：<strong>{pairing.code}</strong> · {zh ? '有效至' : 'Expires'} {new Date(pairing.expiresAt).toLocaleTimeString()}
                </p>
              </>
            ) : null}
            {pairing.status === 'pending' && pairing.device ? (
              <>
                <p>
                  {pairing.device.name} · {zh ? '指纹' : 'Fingerprint'} <code>{pairing.device.fingerprint}</code>
                </p>
                <p>{zh ? '允许此设备查看全部项目、创建与推送任务、发送消息、审批、回答问题、中断和查看差异。' : 'Allow this device to access all projects, tasks, conversations, approvals and code changes.'}</p>
                <Button unstyled type="button" disabled={busy} onClick={() => manage('resolve', { pairingId: pairing.id, deviceId: pairing.device!.id, allow: false })}>
                  {zh ? '拒绝' : 'Reject'}
                </Button>
                <Button unstyled type="button" disabled={busy} onClick={() => manage('resolve', { pairingId: pairing.id, deviceId: pairing.device!.id, allow: true })}>
                  {zh ? '允许连接' : 'Allow'}
                </Button>
              </>
            ) : (
              <p role="status">{pairing.status === 'approved' ? (zh ? '设备已连接。' : 'Device paired.') : pairing.status === 'rejected' ? (zh ? '已拒绝。' : 'Rejected.') : zh ? '等待 iPhone 扫码…' : 'Waiting for your iPhone…'}</p>
            )}
          </section>
        ) : null}
        <ul>
          {snapshot?.devices.map((device) => (
            <li key={device.id}>
              {device.name} · {zh ? '指纹' : 'Fingerprint'} <code>{device.fingerprint}</code>{' '}
              <Button
                unstyled
                type="button"
                disabled={busy}
                aria-label={zh ? `撤销 ${device.name}（${device.fingerprint}）` : `Revoke ${device.name} (${device.fingerprint})`}
                onClick={() => {
                  if (window.confirm(zh ? `撤销 ${device.name}（${device.fingerprint}）的访问权限？` : `Revoke access for ${device.name} (${device.fingerprint})?`)) manage('revoke', { deviceId: device.id });
                }}
              >
                {zh ? '撤销' : 'Revoke'}
              </Button>
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}

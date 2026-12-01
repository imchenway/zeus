import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { codexCapabilitiesChangedEvent } from '../features/codex/codexApiClient.js';

/** ACP 订阅账号卡片共用的状态读取、目录事件刷新、1200ms 短轮询与互斥操作锁。 */
export function useAcpAccountState<TCatalog extends { status: string }, TAction extends string>(options: {
  enabled: boolean;
  load: () => Promise<TCatalog>;
  pollingStatuses: readonly TCatalog['status'][];
}) {
  const [catalog, setCatalog] = useState<TCatalog | null>(null);
  const [busyAction, setBusyAction] = useState<TAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 自动检查与用户点击共用同步锁，避免同一帧发出两个请求。 */
  const inFlight = useRef(false);
  /** 只接受最新一次读取或账号操作的回执。 */
  const revision = useRef(0);
  const load = useEffectEvent(options.load);
  const polling = Boolean(catalog && options.pollingStatuses.includes(catalog.status));

  useEffect(() => {
    if (!options.enabled) return;
    let active = true;
    const read = () => {
      if (inFlight.current) return;
      const current = ++revision.current;
      void load().then(
        (value) => {
          if (active && current === revision.current) setCatalog(value);
        },
        (cause: unknown) => {
          if (active && current === revision.current) setError(cause instanceof Error ? cause.message : String(cause));
        },
      );
    };
    read();
    window.addEventListener(codexCapabilitiesChangedEvent, read);
    return () => {
      active = false;
      window.removeEventListener(codexCapabilitiesChangedEvent, read);
    };
  }, [options.enabled]);

  useEffect(() => {
    if (!options.enabled || !polling || busyAction !== null) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      if (inFlight.current) return;
      const current = ++revision.current;
      try {
        const value = await load();
        if (!active) return;
        if (current === revision.current) setCatalog(value);
        if (!options.pollingStatuses.includes(value.status)) return;
      } catch (cause) {
        if (!active) return;
        if (current === revision.current) setError(cause instanceof Error ? cause.message : String(cause));
      }
      timer = window.setTimeout(() => void poll(), 1200);
    };
    timer = window.setTimeout(() => void poll(), 1200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [busyAction, options.enabled, options.pollingStatuses, polling]);

  /** 在互斥锁内执行账号操作；传入 applyCatalog 时用返回值刷新目录并推进版本号。 */
  async function runAction<TResult>(action: TAction, task: () => Promise<TResult>, applyCatalog?: (result: TResult) => TCatalog): Promise<TResult | null> {
    if (!options.enabled || inFlight.current) return null;
    inFlight.current = true;
    if (applyCatalog) revision.current += 1;
    setBusyAction(action);
    setError(null);
    try {
      const result = await task();
      if (applyCatalog) setCatalog(applyCatalog(result));
      return result;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return null;
    } finally {
      inFlight.current = false;
      setBusyAction(null);
    }
  }

  return { catalog, busyAction, busy: busyAction !== null, error, setError, runAction };
}

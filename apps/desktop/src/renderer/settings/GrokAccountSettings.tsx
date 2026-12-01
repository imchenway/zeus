import type { GrokAccountCatalog } from '@zeus/ai-runtime';
import { openExternalHttpsUrlInMain } from '../appShellBridge.js';
import type { NativeConversationAppClient } from '../features/workspace/workspaceSupport.js';
import { Button } from '../ui/Button.js';
import { ModelProviderAvailableModels, ModelProviderIdentity } from './ModelProviderIdentity.js';
import { useAcpAccountState } from './useAcpAccountState.js';

type AccountAction = 'login' | 'refresh' | 'cancel' | 'disconnect';
const pollingStatuses: readonly GrokAccountCatalog['status'][] = ['signing_in', 'checking'];

/** 使用现有订阅卡布局展示 Grok CLI 的授权和模型目录。 */
export function GrokAccountSettings({
  client,
  language,
  onChooseModel,
  choosingModel,
}: {
  client: NativeConversationAppClient | null;
  language: 'zh-CN' | 'en-US';
  onChooseModel?: () => Promise<void>;
  choosingModel?: boolean;
}): React.JSX.Element {
  const zh = language === 'zh-CN';
  const {
    catalog,
    busyAction: action,
    busy,
    error,
    setError,
    runAction,
  } = useAcpAccountState<GrokAccountCatalog, AccountAction>({
    enabled: Boolean(client),
    load: () => client!.loadGrokAccount(),
    pollingStatuses,
  });
  const connecting = catalog?.status === 'signing_in';
  const checking = catalog?.status === 'checking';
  const ready = catalog?.status === 'ready';
  const missing = catalog?.status === 'missing_cli';

  function changeAccount(next: AccountAction) {
    return runAction(
      next,
      () => ({ login: client!.startGrokLogin, refresh: client!.refreshGrokAccount, cancel: client!.cancelGrokLogin, disconnect: client!.disconnectGrokAccount })[next](),
      (value) => value,
    );
  }

  const statuses: Record<GrokAccountCatalog['status'], string> = {
    idle: zh ? '尚未连接' : 'Not connected',
    missing_cli: zh ? '未找到 Grok Build CLI' : 'Grok Build CLI missing',
    sign_in_required: zh ? '等待登录' : 'Sign-in required',
    signing_in: zh ? '请在浏览器中完成授权' : 'Complete sign-in in your browser',
    checking: zh ? '正在读取模型目录' : 'Loading models',
    ready: zh ? '已连接 Grok 账号' : 'Grok account connected',
    unavailable: zh ? '暂不可用' : 'Unavailable',
  };
  const disabled = !client || busy || checking || !catalog;
  const failure = error ?? (catalog?.status === 'unavailable' || catalog?.status === 'sign_in_required' ? catalog.message : undefined);
  return (
    <section className="settings-product-section model-setup-account" aria-label="Grok Build">
      <ModelProviderIdentity provider="grok" name="Grok Build" connected={ready} busy={connecting || checking || busy}>
        {catalog ? statuses[catalog.status] : zh ? '正在读取状态' : 'Checking status'}
      </ModelProviderIdentity>
      <div className="model-setup-actions" data-account-status={catalog?.status}>
        {connecting ? (
          <Button variant="secondary" disabled={disabled} onClick={() => void changeAccount('cancel')}>
            {zh ? '取消登录' : 'Cancel sign-in'}
          </Button>
        ) : (
          <Button variant="secondary" disabled={disabled} busy={action === 'refresh'} onClick={() => void changeAccount('refresh')}>
            {zh ? '刷新状态' : 'Refresh status'}
          </Button>
        )}
        {missing ? (
          <Button
            variant="primary"
            onClick={async () => {
              const result = await openExternalHttpsUrlInMain({ zeus: window.zeus, url: 'https://docs.x.ai/build/overview' }).catch(() => null);
              if (!result?.opened) setError(zh ? '无法打开安装说明。' : 'Could not open installation instructions.');
            }}
          >
            {zh ? '安装说明' : 'Installation instructions'}
          </Button>
        ) : ready ? (
          <Button variant="secondary" disabled={disabled} busy={action === 'disconnect'} onClick={() => void changeAccount('disconnect')}>
            {zh ? '断开连接' : 'Disconnect'}
          </Button>
        ) : !connecting ? (
          <Button variant="primary" disabled={disabled} busy={action === 'login'} onClick={() => void changeAccount('login')}>
            {zh ? '登录 Grok' : 'Sign in to Grok'}
          </Button>
        ) : null}
        {ready && onChooseModel ? (
          <Button variant="primary" disabled={disabled} busy={choosingModel} onClick={onChooseModel}>
            {zh ? '选择模型' : 'Choose model'}
          </Button>
        ) : null}
      </div>
      {ready && !onChooseModel ? (
        <ModelProviderAvailableModels
          provider="grok"
          message={zh ? '此账号暂无可用模型。' : 'No models are available for this account.'}
          models={catalog.models.map((model) => ({ id: model.id, model: model.id, displayName: model.name }))}
          zh={zh}
        />
      ) : null}
      {failure ? (
        <p className="model-connection-message" role="alert">
          {failure}
        </p>
      ) : null}
    </section>
  );
}

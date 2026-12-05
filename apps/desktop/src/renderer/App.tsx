import { type ComponentProps, startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RendererErrorBoundary } from './ErrorBoundary.js';
import { reportApplicationError } from './ui/ApplicationErrorDialog.js';
import { type MainNavTarget, type SettingsCategory, WorkspacePage } from './WorkspacePage.js';
import { normalizeMainNavTarget, settingsCategoryFromHash } from './features/workspace/workspaceSupport.js';

export { buildProjectDirectoryResolution, buildTemplateTaskDraft } from './WorkspacePage.js';

type AppProps = Omit<ComponentProps<typeof WorkspacePage>, 'shellNavigation'>;

/**
 * Renderer composition root：只拥有窗口级错误边界、顶层路由和全局导航状态。
 * 项目、任务、会话、Git、设置与远控业务均由 WorkspacePage 及各自 feature controller 接管。
 */
export function App(props: AppProps) {
  const [activeNavTarget, setActiveNavTarget] = useState<MainNavTarget>(() => initialMainRoute(props));
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory>(() => initialSettingsCategory(props));
  /** 页面相同的地址别名也要在离开保护结束后保存正确的恢复记录。 */
  const [addressNavigationRevision, setAddressNavigationRevision] = useState(0);
  /** 设置返回上一个已经显示的界面，未完成的导航不改写返回目标。 */
  const settingsReturnTarget = useRef<Exclude<MainNavTarget, 'settings'>>(props.initialWorkspaceNavigation?.settingsReturnTarget ?? 'projects');
  useLayoutEffect(() => {
    if (activeNavTarget !== 'settings') settingsReturnTarget.current = activeNavTarget;
  }, [activeNavTarget]);
  /** 地址栏导航复用工作区草稿保护，不在根组件复制保存逻辑。 */
  const leaveGuardRef = useRef<((leave: () => void, cancel?: () => void) => void) | null>(null);
  /** 只有实际接受的地址导航才能改变项目子页面。 */
  const addressNavigationRef = useRef<((hash: string) => void) | null>(null);
  /** 工作区始终通过自己的最新状态处理离开。 */
  const registerLeaveGuard = useCallback((guard: typeof leaveGuardRef.current) => {
    leaveGuardRef.current = guard;
  }, []);
  /** 将地址分段交给拥有分段状态的工作区。 */
  const registerAddressNavigation = useCallback((navigate: typeof addressNavigationRef.current) => {
    addressNavigationRef.current = navigate;
  }, []);

  useEffect(() => {
    const syncRoute = (event: HashChangeEvent): void => {
      /** 在用户选择保存或放弃前，保留当前地址和草稿。 */
      const targetHash = new URL(event.newURL).hash;
      if (leaveGuardRef.current) window.history.replaceState(window.history.state, '', event.oldURL);
      /** 确认离开后才同步目标地址及页面状态。 */
      const applyRoute = (): void => {
        window.history.replaceState(window.history.state, '', event.newURL);
        startTransition(() => {
          setActiveNavTarget(normalizeMainNavTarget(targetHash));
          addressNavigationRef.current?.(targetHash);
          /** 地址栏切换也保留当前设置内容，直到目标模块加载完成。 */
          const category = settingsCategoryFromHash(targetHash);
          if (category) setSettingsCategory(category);
          setAddressNavigationRevision((revision) => revision + 1);
        });
      };
      if (leaveGuardRef.current) leaveGuardRef.current(applyRoute, () => setAddressNavigationRevision((revision) => revision + 1));
      else applyRoute();
    };
    globalThis.addEventListener?.('hashchange', syncRoute);
    return () => globalThis.removeEventListener?.('hashchange', syncRoute);
  }, []);

  const navigate = useCallback((target: MainNavTarget): void => {
    setActiveNavTarget(target);
  }, []);

  const selectSettingsCategory = useCallback((category: SettingsCategory): void => {
    setSettingsCategory(category);
    setActiveNavTarget('settings');
  }, []);

  const language = props.initialAppShellSettings?.appLanguage ?? 'zh-CN';
  return (
    <RendererErrorBoundary
      appLanguage={language}
      onFatalError={(error, info) =>
        reportApplicationError(error, {
          language: language === 'zh-CN' ? 'zh-CN' : 'en',
          componentStack: info.componentStack ?? undefined,
        })
      }
    >
      <WorkspacePage
        {...props}
        shellNavigation={{
          activeNavTarget,
          settingsCategory,
          settingsReturnTarget: activeNavTarget === 'settings' ? settingsReturnTarget.current : activeNavTarget,
          addressNavigationRevision,
          onNavigate: navigate,
          onSettingsCategoryChange: selectSettingsCategory,
          onRegisterLeaveGuard: registerLeaveGuard,
          onRegisterAddressNavigation: registerAddressNavigation,
        }}
      />
    </RendererErrorBoundary>
  );
}

function initialMainRoute(props: AppProps): MainNavTarget {
  if (props.initialMainNavTarget) return normalizeMainNavTarget(`#${props.initialMainNavTarget}`);
  if (props.initialWorkspaceNavigation) return props.initialWorkspaceNavigation.target;
  if (typeof window !== 'undefined' && window.location.hash) return normalizeMainNavTarget(window.location.hash);
  if (props.initialSecuritySecrets || props.initialReleaseStatus || props.initialSecurityAuditLogs?.length || props.initialLocalError) return 'settings';
  if (props.initialProjectConfig || props.initialProjectDatabaseSecret || props.initialArchivedProjects?.length) return 'projects';
  if (props.initialGitDiff || props.initialGitConfirmation) return 'projects';
  if ((props.snapshot?.tasks.length ?? 0) > 0) return 'conversations';
  return 'projects';
}

function initialSettingsCategory(props: AppProps): SettingsCategory {
  if (props.initialMainNavTarget === 'settings-data') return 'data';
  if (props.initialMainNavTarget === 'telegram') return 'im';
  const fromHash = typeof window === 'undefined' ? undefined : settingsCategoryFromHash(window.location.hash);
  if (fromHash) return fromHash;
  if (props.initialSecuritySecrets?.telegramBotToken.configured) return 'im';
  if (props.initialRuntimeSettings || props.initialRuntimeStatus) return 'runtime';
  if (props.initialReleaseStatus) return 'release';
  return 'general';
}

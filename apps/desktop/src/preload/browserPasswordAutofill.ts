import { contextBridge, ipcRenderer, webFrame } from 'electron';
import globalSource from '../../assets/keepassxc-browser/common/global.js.txt?raw';
import sitesSource from '../../assets/keepassxc-browser/common/sites.js.txt?raw';
import uiSource from '../../assets/keepassxc-browser/content/ui.js.txt?raw';
import bannerSource from '../../assets/keepassxc-browser/content/banner.js.txt?raw';
import autocompleteSource from '../../assets/keepassxc-browser/content/autocomplete.js.txt?raw';
import credentialAutocompleteSource from '../../assets/keepassxc-browser/content/credential-autocomplete.js.txt?raw';
import customFieldsSource from '../../assets/keepassxc-browser/content/custom-fields-banner.js.txt?raw';
import fieldsSource from '../../assets/keepassxc-browser/content/fields.js.txt?raw';
import fillSource from '../../assets/keepassxc-browser/content/fill.js.txt?raw';
import formSource from '../../assets/keepassxc-browser/content/form.js.txt?raw';
import iconSource from '../../assets/keepassxc-browser/content/icon.js.txt?raw';
import iconHandlerSource from '../../assets/keepassxc-browser/content/icon-handler.js.txt?raw';
import contentSource from '../../assets/keepassxc-browser/content/keepassxc-browser.js.txt?raw';
import observerSource from '../../assets/keepassxc-browser/content/observer-helper.js.txt?raw';
import generatorSource from '../../assets/keepassxc-browser/content/pwgen.js.txt?raw';
import totpAutocompleteSource from '../../assets/keepassxc-browser/content/totp-autocomplete.js.txt?raw';
import totpFieldSource from '../../assets/keepassxc-browser/content/totp-field.js.txt?raw';
import usernameFieldSource from '../../assets/keepassxc-browser/content/username-field.js.txt?raw';
import defaultsSource from '../../assets/keepassxc-browser/background/page.js.txt?raw';
import englishSource from '../../assets/keepassxc-browser/_locales/en/messages.json.txt?raw';
import chineseSource from '../../assets/keepassxc-browser/_locales/zh_CN/messages.json.txt?raw';
import type { BrowserPasswordAnchor, BrowserPasswordFrameRequest, BrowserPasswordSelection } from './browserPasswordFrame.js';

/** 与网页及普通页面 preload 分开的内容脚本世界，网页不能调用凭据接口。 */
const autofillWorld = 1001;
/** 固定上游的自动启动块由宿主管理，识别、监听及填充函数保持原样。 */
const upstreamAutoStart = `if (document.readyState === 'complete' || (document.readyState !== 'loading' && !document.documentElement.doScroll)) {
    initContentScript();
} else {
    document.addEventListener('DOMContentLoaded', initContentScript);
}`;

/** 宿主身份只包含当前文档及语言，不含账号或密码。 */
interface AutofillContext {
  origin: string;
  language: 'zh-CN' | 'en-US';
  tabId: number;
  /** 同源 iframe 重新导航后也需要重新确认文档身份。 */
  documentId: string;
}

/** 拼接原始内容脚本，仅替换扩展通信和启动方式，不重写 DOM 算法。 */
function autofillScript(context: AutofillContext): string {
  /** Windows 检出可能使用 CRLF，只规范启动钩子的行结束符。 */
  const mainContentSource = contentSource.replace(/\r\n/gu, '\n');
  const defaultsEnd = defaultsSource.indexOf('const AUTO_SUBMIT_TIMEOUT');
  if (defaultsEnd < 0 || mainContentSource.split(upstreamAutoStart).length !== 2) throw new Error('固定的自动填充源码与宿主启动约定不一致。');
  const messages = JSON.parse(context.language === 'zh-CN' ? chineseSource : englishSource) as unknown;
  /** 设置及短期页面状态替代扩展后台，凭据读取仍由 Main 校验真实文档。 */
  const transport = `
    const zeusHost = globalThis.zeusPasswordHost;
    const zeusContext = ${JSON.stringify(context)};
    const zeusMessages = ${JSON.stringify(messages)};
    const zeusPage = { loginId: null, manualFill: 0, passwordFilled: false };
    const zeusListeners = new Set();
    const browser = {
      runtime: {
        getURL: (path = '') => 'data:application/octet-stream,' + encodeURIComponent(path),
        onMessage: {
          addListener: (listener) => zeusListeners.add(listener),
          removeListener: (listener) => zeusListeners.delete(listener),
          hasListener: (listener) => zeusListeners.has(listener)
        },
        sendMessage: async ({ action, args }) => {
          switch (action) {
            case 'load_settings': return { ...defaultSettings,
              autoRetrieveCredentials: false, autoCompleteUsernames: false, autoFillSingleEntry: false, autoFillRelevantCredential: false,
              autoSubmit: false, debugLogging: false, showLoginFormIcon: false, showOTPIcon: false,
              showLoginNotifications: false, showNotifications: false, usePasswordGeneratorIcons: false,
              sitePreferences: [], 'defined-custom-fields': {}
            };
            case 'get_status': case 'reconnect': return { keePassXCAvailable: true, databaseClosed: false };
            case 'is_connected': return true;
            case 'is_firefox': return false;
            case 'is_iframe_allowed': return self.origin === zeusContext.origin;
            case 'retrieve_credentials': return [];
            case 'page_get_login_id': return zeusPage.loginId;
            case 'page_set_login_id': zeusPage.loginId = args; return true;
            case 'page_get_manual_fill': return zeusPage.manualFill;
            case 'page_set_manual_fill': zeusPage.manualFill = args; return true;
            case 'password_get_filled': return zeusPage.passwordFilled;
            case 'password_set_filled': zeusPage.passwordFilled = Boolean(args); return true;
            case 'page_get_submitted': return { submitted: false };
            case 'page_get_redirect_count': return 0;
            case 'get_connected_database': return { identifier: 'zeus-local' };
            case 'banner_get_position': return 0;
            case 'page_get_autosubmit_performed': return false;
            default: return false;
          }
        }
      },
      dom: { openOrClosedShadowRoot: (element) => element.shadowRoot },
      tabs: { query: async () => [{ id: zeusContext.tabId, active: true, url: location.href }] },
      notifications: { create: async () => '' },
      i18n: { getMessage: (key, substitutions = []) => {
        const entry = zeusMessages[key];
        if (!entry) return key;
        const values = Array.isArray(substitutions) ? substitutions : [substitutions];
        return entry.message.replace(/\\$([A-Za-z_][A-Za-z_0-9]*|[0-9]+)\\$/g, (match, name) => entry.placeholders?.[name.toLowerCase()]?.content ?? match)
          .replace(/\\$([0-9]+)/g, (match, index) => String(values[Number(index) - 1] ?? ''));
      } }
    };
  `;
  /** 顺序与固定发布版 manifest 一致；扩展 polyfill 由上面的宿主 API 替代。 */
  const source = [
    globalSource,
    sitesSource,
    uiSource,
    bannerSource,
    autocompleteSource,
    credentialAutocompleteSource,
    customFieldsSource,
    fieldsSource,
    fillSource,
    formSource,
    iconSource,
    iconHandlerSource,
    mainContentSource.replace(upstreamAutoStart, ''),
    observerSource,
    generatorSource,
    totpAutocompleteSource,
    totpFieldSource,
    usernameFieldSource,
    defaultsSource.slice(0, defaultsEnd),
  ].join('\n');
  /** Zeus 候选弹层复用上游的字段识别与填充。 */
  const entry = `
    let zeusInitializing = null;
    let zeusMenuInput = null;
    // 记录弹层所描述的输入框，表单被替换时要求重新选择。
    let zeusProbedFields = null;
    let zeusFilling = false;
    const zeusReady = async () => {
      if (!['text/html', 'application/xhtml+xml'].includes(document.contentType)) return false;
      if (kpxc.observer) return true;
      if (!zeusInitializing) zeusInitializing = initContentScript().finally(() => { zeusInitializing = null; });
      await zeusInitializing;
      return Boolean(kpxc.observer);
    };
    // 焦点可位于开放的 Shadow DOM 中。
    const zeusActiveInput = () => {
      let active = document.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      return active;
    };
    // 通过上游识别结果把菜单绑定到触发它的登录框。
    const zeusCombination = (input) => input && kpxc.combinations.find((item) => item.username === input || item.password === input);
    // 点击登录框与工具栏入口沿用相同的表单选择规则。
    const zeusTarget = () => zeusMenuInput ? zeusCombination(zeusMenuInput) : zeusCombination(zeusActiveInput()) ?? kpxcFields.getCombinationFromAllInputs();
    const zeusSuggestInput = async (input) => {
      if (zeusMenuInput || zeusFilling || !input?.matches?.('input')) return;
      zeusMenuInput = input;
      try {
        if (!await zeusReady()) return;
        await kpxc.initCredentialFields();
        if (input !== zeusActiveInput() || !zeusCombination(input)) return;
        await zeusHost.showPasswords();
      } catch { console.warn('Zeus saved-password suggestions are unavailable.'); }
      finally { zeusMenuInput = null; }
    };
    globalThis.zeusAutofill = {
      suggest: async () => {
        await zeusSuggestInput(zeusActiveInput());
      },
      probe: async (origin) => {
        if (origin !== self.origin || origin !== zeusContext.origin || !await zeusReady()) return null;
        await kpxc.initCredentialFields();
        const combination = zeusTarget();
        if (!combination) return null;
        const username = Boolean(combination.username && combination.username !== combination.password);
        const password = Boolean(combination.password);
        if (!username && !password) return null;
        zeusProbedFields = { username: combination.username, password: combination.password };
        // 先裁掉当前 frame 视口之外的部分，宿主再逐层换算。
        const active = zeusMenuInput ?? zeusActiveInput();
        const input = zeusCombination(active) === combination ? active : combination.password ?? combination.username;
        const rect = input.getBoundingClientRect();
        const x = Math.max(0, rect.left);
        const y = Math.max(0, rect.top);
        const width = Math.min(innerWidth, rect.right) - x;
        const height = Math.min(innerHeight, rect.bottom) - y;
        const anchor = width > 0 && height > 0 ? { x, y, width, height } : undefined;
        return { documentId: zeusContext.documentId, username, password, anchor };
      },
      fill: async (origin, documentId) => {
        if (origin !== self.origin || origin !== zeusContext.origin || documentId !== zeusContext.documentId) return 'page_changed';
        if (!await zeusReady()) return 'unavailable';
        zeusFilling = true;
        try {
          // 弹层接管焦点后继续使用原先探测的字段。
          const fields = zeusProbedFields;
          zeusProbedFields = null;
          await kpxc.initCredentialFields();
          const combination = fields && kpxc.combinations.find((item) => item.username === fields.username && item.password === fields.password);
          if (!combination || [fields.username, fields.password].some((input) => input && !input.isConnected)) return 'page_changed';
          const selection = zeusHost.takeSelection();
          if (!selection) return 'unavailable';
          const { id, username, password } = selection;
          kpxc.credentials = [{ uuid: id, login: username, password, skipAutoSubmit: 'true' }];
          await sendMessage('page_set_login_id', id);
          await kpxcFill.fillInCredentials(combination, username, id);
          const filled = combination.password ? combination.password.value === password : combination.username?.value === username;
          return filled ? 'filled' : 'no_login_form';
        } finally {
          kpxc.credentials = [];
          zeusFilling = false;
        }
      }
    };
    // 点击已聚焦的输入框也能再次打开候选菜单。
    const zeusSuggest = (event) => {
      const input = event.composedPath()[0];
      if (!event.isTrusted || !navigator.userActivation.isActive) return;
      void zeusSuggestInput(input);
    };
    document.addEventListener('focusin', zeusSuggest, true);
    document.addEventListener('click', zeusSuggest, true);
    return true;
  `;
  return `(async () => { 'use strict';\n${transport}\n${source}\n${entry}\n})()`;
}

/** 由 Chromium 检查嵌入区域的遮挡、裁切和变换；无法确认时放弃批注截图。 */
function visibleFrameIntersection(owner: Element): Promise<DOMRectReadOnly | undefined> {
  return new Promise((resolve) => {
    const options = { threshold: 0, trackVisibility: true, delay: 100 };
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timeout);
      observer.disconnect();
      resolve(entry && 'isVisible' in entry && entry.isVisible === true ? entry.intersectionRect : undefined);
    }, options);
    const timeout = setTimeout(() => {
      observer.disconnect();
      resolve(undefined);
    }, 500);
    observer.observe(owner);
  });
}

/** 根据浏览器子 frame 顺序找到实际嵌入元素，并把子文档坐标换算到本层视口。 */
async function projectPasswordAnchor({ childIndex, childCount, anchor, visibleForCapture }: Extract<BrowserPasswordFrameRequest, { action: 'anchor' }>): Promise<BrowserPasswordAnchor | undefined> {
  if (window.length !== childCount) return undefined;
  const child = window.frames[childIndex];
  if (!child) return undefined;
  /** 焦点路径可以找到开放 Shadow DOM 中的嵌入元素。 */
  let focused = document.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  const owner =
    (focused instanceof HTMLIFrameElement || focused instanceof HTMLFrameElement) && focused.contentWindow === child
      ? focused
      : Array.from(document.querySelectorAll<HTMLIFrameElement | HTMLFrameElement>('iframe, frame')).find((element) => element.contentWindow === child);
  if (!owner || !owner.offsetWidth || !owner.offsetHeight) return undefined;
  const visible = visibleForCapture ? await visibleFrameIntersection(owner) : undefined;
  if (visibleForCapture && (!visible || !owner.isConnected || owner.contentWindow !== child)) return undefined;

  /** 子文档原点在嵌入元素的内容盒中，边框、内边距和缩放属于父文档。 */
  const rect = owner.getBoundingClientRect();
  const style = getComputedStyle(owner);
  if (style.visibility !== 'visible') return undefined;
  /** ponytail: 按轴对齐的矩形换算，旋转或倾斜的嵌入元素需要内容四边形投影。 */
  const scaleX = rect.width / owner.offsetWidth;
  const scaleY = rect.height / owner.offsetHeight;
  const left = rect.left + (owner.clientLeft + Number.parseFloat(style.paddingLeft) + anchor.x) * scaleX;
  const top = rect.top + (owner.clientTop + Number.parseFloat(style.paddingTop) + anchor.y) * scaleY;
  const contentLeft = left - anchor.x * scaleX;
  const contentTop = top - anchor.y * scaleY;
  const contentWidth = owner.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
  const contentHeight = owner.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
  const x = Math.max(0, left, visible ? Math.max(visible.left, contentLeft) : 0);
  const y = Math.max(0, top, visible ? Math.max(visible.top, contentTop) : 0);
  const right = left + anchor.width * scaleX;
  const bottom = top + anchor.height * scaleY;
  const visibleRight = Math.min(innerWidth, rect.right, visible ? Math.min(visible.right, contentLeft + contentWidth * scaleX) : rect.right, right);
  const visibleBottom = Math.min(innerHeight, rect.bottom, visible ? Math.min(visible.bottom, contentTop + contentHeight * scaleY) : rect.bottom, bottom);
  if (visibleForCapture === 'complete' && (x > left || y > top || visibleRight < right || visibleBottom < bottom)) return undefined;
  const width = visibleRight - x;
  const height = visibleBottom - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** 在专属隔离世界按需启动完整上游脚本，普通页面浏览不提前编译或注入密码脚本。 */
export function installBrowserPasswordAutofill(showPasswords: (documentId: string) => Promise<unknown>): void {
  /** 父 frame 可能没有凭据运行环境，几何查询仍可在其 preload 中处理。 */
  let handleCredentials: ((request: Exclude<BrowserPasswordFrameRequest, { action: 'anchor' }>) => Promise<unknown>) | undefined;
  const supported = ['https:', 'http:'].includes(location.protocol) && self.origin === location.origin;
  let loaded = false;
  let loading: { checkSaved: boolean; promise: Promise<boolean> } | null = null;

  /** 首次需要时才把上游 KeePassXC 脚本注入隔离世界，减少每个页面与 iframe 的启动开销。 */
  const ensureLoaded = async (checkSaved: boolean): Promise<boolean> => {
    if (!supported) return false;
    if (loaded) return true;
    const pending = loading;
    if (pending) {
      const ready = await pending.promise;
      if (ready || checkSaved || !pending.checkSaved) return ready;
    }
    const promise = (async (): Promise<boolean> => {
      const frame = (await ipcRenderer.invoke('zeus:browser-page:autofill-runtime', checkSaved ? { checkSaved: true } : undefined)) as Omit<AutofillContext, 'documentId'> | null;
      if (!frame || frame.origin !== self.origin) return false;
      /** 此标识随文档销毁，不依赖 URL 是否变化。 */
      const context: AutofillContext = { ...frame, documentId: crypto.getRandomValues(new Uint32Array(4)).join('-') };
      /** 填充期间仅向专属隔离世界交接一次，密码不插入脚本文本。 */
      let selection: BrowserPasswordSelection | undefined;
      webFrame.setIsolatedWorldInfo(autofillWorld, { securityOrigin: context.origin, csp: "default-src 'none'; script-src 'unsafe-eval'; style-src 'unsafe-inline' data:; img-src data:" });
      contextBridge.exposeInIsolatedWorld(autofillWorld, 'zeusPasswordHost', {
        takeSelection: () => {
          const value = selection;
          selection = undefined;
          return value;
        },
        showPasswords: () => showPasswords(context.documentId),
      });
      await webFrame.executeJavaScriptInIsolatedWorld(autofillWorld, [{ code: autofillScript(context) }]);
      handleCredentials = async (request) => {
        if (request.origin !== self.origin || (request.action === 'fill' && request.documentId !== context.documentId)) return 'page_changed';
        const origin = JSON.stringify(request.origin);
        const code = request.action === 'probe' ? `globalThis.zeusAutofill.probe(${origin})` : `globalThis.zeusAutofill.fill(${origin},${JSON.stringify(context.documentId)})`;
        try {
          if (request.action === 'fill') selection = request.selection;
          return await webFrame.executeJavaScriptInIsolatedWorld(autofillWorld, [{ code }], request.action === 'fill');
        } finally {
          if (request.action === 'fill') selection = undefined;
        }
      };
      loaded = true;
      document.removeEventListener('focusin', handleLazySuggest, true);
      document.removeEventListener('click', handleLazySuggest, true);
      return true;
    })();
    const entry = { checkSaved, promise };
    loading = entry;
    try {
      return await promise;
    } finally {
      if (loading === entry) loading = null;
    }
  };

  /** 用户真正点击或聚焦输入框时，再按站点是否有已保存密码决定是否注入填充脚本。 */
  const handleLazySuggest = (event: Event): void => {
    if (loaded || loading || !event.isTrusted || !navigator.userActivation.isActive) return;
    const target = event.composedPath()[0];
    if (!(target instanceof Element) || !target.matches('input')) return;
    void ensureLoaded(true)
      .then((ready) => {
        if (ready) return webFrame.executeJavaScriptInIsolatedWorld(autofillWorld, [{ code: 'globalThis.zeusAutofill?.suggest?.()' }], true);
      })
      .catch(() => console.warn('Zeus password autofill initialization failed.'));
  };

  ipcRenderer.on('zeus:browser-page:password-frame', async ({ ports: [reply] }, request: BrowserPasswordFrameRequest) => {
    if (!reply) return;
    try {
      if (request.action === 'anchor') {
        reply.postMessage(await projectPasswordAnchor(request));
        return;
      }
      if (!handleCredentials) await ensureLoaded(false);
      reply.postMessage(await (handleCredentials?.(request) ?? 'unavailable'));
    } catch {
      reply.postMessage('unavailable');
    }
  });

  if (!supported) return;
  const attach = (): void => {
    document.addEventListener('focusin', handleLazySuggest, true);
    document.addEventListener('click', handleLazySuggest, true);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attach, { once: true });
  else attach();
}

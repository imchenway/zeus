import { isConversationSourcePreviewable } from '@zeus/shared';
import { getFileBlame } from '@zeus/git-core';
import { createReadStream } from 'node:fs';
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import type { ConversationFileLocation, ConversationOpenTarget, ConversationResourceOpenTarget, ZeusBrowserSettings } from '@zeus/shared';
import type { RendererLocalServerConfig } from './localServerRuntime.js';

interface ConversationResourceOpenIntent {
  id: string;
  projectId: string;
  conversationId: string;
  turnId: string;
  itemId: string;
  kind: 'file' | 'website' | 'attachment';
  presentation: 'inline' | 'card';
  display: Record<string, unknown>;
  target: Record<string, unknown>;
  authority: Record<string, unknown>;
}

export interface ConversationResourceRequest {
  projectId: string;
  conversationId: string;
  resourceId: string;
}

/** 沿用资源授权解析真实工作树，不以项目主目录替代会话文件。 */
export async function loadConversationSourceBlame(request: ConversationResourceRequest & { expectedSha256: string }, services: ConversationResourceOpenServices) {
  const intent = await loadConversationResourceIntent(request, services);
  if (intent.kind !== 'file') throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_PATH_INVALID', '仅源码文件支持查看归属。');
  const file = await authorizedFile(intent);
  return getFileBlame(file.allowedRoot, relative(file.allowedRoot, file.absolutePath).split(sep).join('/'), undefined, request.expectedSha256);
}

export interface OpenConversationResourceRequest extends ConversationResourceRequest {
  target: ConversationOpenTarget;
  location?: ConversationFileLocation;
}

/** 复制只读取已登记、具有文件读取权限的会话附件或交付文件。 */
export async function resolveConversationClipboardFile(request: ConversationResourceRequest, services: ConversationResourceOpenServices): Promise<string> {
  const intent = await loadConversationResourceIntent(request, services);
  // 工作区外的文件卡沿用预览的单文件授权，不能把它扩成目录引用。
  if (intent.kind === 'file' && intent.authority.systemOpenOnly === true) {
    if (intent.presentation === 'card' || intent.display.delivery === 'assistant') {
      const path = await systemFileLinkPath(intent.target.absolutePath);
      if ((await stat(path)).isFile()) return path;
    }
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_PATH_FORBIDDEN', '此资源没有附件文件读取权限。');
  }
  return (await authorizedFile(intent)).absolutePath;
}

export interface TurnChangeFileRequest {
  projectId: string;
  conversationId: string;
  turnId: string;
  changeSetId: string;
  fileId: string;
}

export interface OpenTurnChangeFileRequest extends TurnChangeFileRequest {
  target: ConversationOpenTarget;
  location?: ConversationFileLocation;
}

export interface OpenConversationResourceResult {
  opened: boolean;
  resourceId: string;
  target: ConversationOpenTarget;
  mode?: 'zeus_source' | 'zeus_browser' | 'external' | 'file' | 'clipboard';
  error?: string;
}

interface EditorTargetDescriptor {
  id: Extract<ConversationOpenTarget, `editor:${string}`>;
  label: string;
  appName: string;
  appPaths: string[];
  /** macOS 使用应用内置 CLI，把文件请求发送给已经运行的编辑器。 */
  macosCliName?: string;
  /** Windows 安装注册与 PATH 共用的真实程序名称。 */
  windowsExecutables?: string[];
  /** 标准安装目录中的产品目录，JetBrains 同时允许明确的版本后缀。 */
  windowsDirectories?: string[];
  /** 只有兼容 VS Code 命令行的应用才声明精确行定位。 */
  supportsGoto?: boolean;
}

export interface ConversationResourceOpenServices {
  config: RendererLocalServerConfig;
  fetchJson: (url: string, init: { headers: Record<string, string> }) => Promise<unknown>;
  pathExists: (path: string) => Promise<boolean>;
  openExternal: (url: string) => Promise<void>;
  openPath: (path: string) => Promise<string>;
  showItemInFolder: (path: string) => void;
  writeClipboardText: (text: string) => void;
  /** 从已检测到的应用路径读取图标，失败不阻止打开文件。 */
  getApplicationIcon: (path: string) => Promise<string | undefined>;
  openBrowser: (input: { conversationId: string; url: string }) => Promise<unknown>;
  executeFile: (file: string, args: string[], options?: { cwd?: string }) => Promise<unknown>;
  applicationHome: string;
  getSettings: () => ZeusBrowserSettings;
}

/** 编辑器只在本机真实安装后展示，不用品牌图标冒充可用应用。 */
const editorTargets: EditorTargetDescriptor[] = [
  {
    id: 'editor:vscode',
    label: 'Visual Studio Code',
    appName: 'Visual Studio Code',
    appPaths: ['/Applications/Visual Studio Code.app'],
    macosCliName: 'code',
    windowsExecutables: ['Code.exe'],
    windowsDirectories: ['Microsoft VS Code'],
  },
  {
    id: 'editor:vscode-insiders',
    label: 'Visual Studio Code - Insiders',
    appName: 'Visual Studio Code - Insiders',
    appPaths: ['/Applications/Visual Studio Code - Insiders.app'],
    macosCliName: 'code-insiders',
    windowsExecutables: ['Code - Insiders.exe'],
    windowsDirectories: ['Microsoft VS Code Insiders'],
  },
  {
    id: 'editor:cursor',
    label: 'Cursor',
    appName: 'Cursor',
    appPaths: ['/Applications/Cursor.app'],
    macosCliName: 'cursor',
    windowsExecutables: ['Cursor.exe'],
    windowsDirectories: ['cursor'],
  },
  {
    id: 'editor:windsurf',
    label: 'Windsurf',
    appName: 'Windsurf',
    appPaths: ['/Applications/Windsurf.app'],
    macosCliName: 'windsurf',
    windowsExecutables: ['Windsurf.exe'],
    windowsDirectories: ['Windsurf'],
  },
  {
    id: 'editor:intellij-idea',
    label: 'IntelliJ IDEA',
    appName: 'IntelliJ IDEA',
    appPaths: ['/Applications/IntelliJ IDEA.app', '/Applications/IntelliJ IDEA Ultimate.app', '/Applications/IntelliJ IDEA CE.app'],
    windowsExecutables: ['idea64.exe'],
    windowsDirectories: ['JetBrains/IntelliJ IDEA'],
    supportsGoto: false,
  },
  {
    id: 'editor:rider',
    label: 'Rider',
    appName: 'Rider',
    appPaths: ['/Applications/Rider.app'],
    windowsExecutables: ['rider64.exe'],
    windowsDirectories: ['JetBrains/JetBrains Rider'],
    supportsGoto: false,
  },
  {
    id: 'editor:webstorm',
    label: 'WebStorm',
    appName: 'WebStorm',
    appPaths: ['/Applications/WebStorm.app'],
    windowsExecutables: ['webstorm64.exe'],
    windowsDirectories: ['JetBrains/WebStorm'],
    supportsGoto: false,
  },
];

/** 工作目录还可作为 DataGrip 项目打开。 */
const workingDirectoryEditorTargets: EditorTargetDescriptor[] = [
  ...editorTargets,
  {
    id: 'editor:datagrip',
    label: 'DataGrip',
    appName: 'DataGrip',
    appPaths: ['/Applications/DataGrip.app'],
    windowsExecutables: ['datagrip64.exe'],
    windowsDirectories: ['JetBrains/DataGrip'],
  },
];

/** 终端只打开已授权文件所在目录，不执行文件或拼接 shell 命令。 */
const terminalTargets: Array<Omit<EditorTargetDescriptor, 'id'> & { id: Extract<ConversationOpenTarget, `terminal:${string}`> }> = [
  { id: 'terminal:terminal', label: 'Terminal', appName: 'Terminal', appPaths: ['/System/Applications/Utilities/Terminal.app'] },
  { id: 'terminal:ghostty', label: 'Ghostty', appName: 'Ghostty', appPaths: ['/Applications/Ghostty.app'] },
  { id: 'terminal:windows-terminal', label: 'Windows Terminal', appName: 'Windows Terminal', appPaths: [], windowsExecutables: ['wt.exe'], windowsDirectories: [] },
  { id: 'terminal:powershell', label: 'Windows PowerShell', appName: 'Windows PowerShell', appPaths: [], windowsExecutables: ['powershell.exe'], windowsDirectories: [] },
];

/** 工作目录菜单只提供已安装的编辑器和系统文件管理器。 */
export async function listWorkingDirectoryOpenTargets(services: ConversationResourceOpenServices): Promise<ConversationResourceOpenTarget[]> {
  /** 本机应用扫描彼此独立，保留目录中的首选顺序。 */
  const editors = await Promise.all(
    workingDirectoryEditorTargets.map(async (editor): Promise<ConversationResourceOpenTarget | null> => {
      /** 实际安装路径同时用于可用性判断和菜单图标。 */
      const applicationPath = await findInstalledApplication(editor, services);
      if (!applicationPath) return null;
      return { id: editor.id, label: editor.label, available: true, exactLocation: false, iconDataUrl: await services.getApplicationIcon(applicationPath) };
    }),
  );
  /** 文件管理器是本机目录的兜底入口，系统图标缺失时仍可打开。 */
  const fileManagerPath = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe') : '/System/Library/CoreServices/Finder.app';
  return [
    ...editors.filter((editor) => editor !== null),
    {
      id: 'file_manager',
      label: process.platform === 'win32' ? 'File Explorer' : 'Finder',
      available: true,
      exactLocation: false,
      iconDataUrl: await services.getApplicationIcon(fileManagerPath),
    },
  ];
}

/** 按持久会话身份读取执行目录，打开前校验它仍与用户看到的目录一致。 */
export async function openConversationWorkingDirectory(request: unknown, services: ConversationResourceOpenServices): Promise<void> {
  /** 路径仅用于比对界面上的工作目录，应用由宿主目录选出。 */
  const { projectId: project, conversationId: conversation, cwd: displayedPath, target } = asRecord(request);
  /** 保留项目和会话身份校验，避免使用其他项目的目录。 */
  const projectId = requireIdentifier(project, 'projectId');
  const conversationId = requireIdentifier(conversation, 'conversationId');
  /** 渲染层提供的标识只能指向受支持的编辑器。 */
  const editor = workingDirectoryEditorTargets.find((candidate) => candidate.id === target);
  if (!editor && target !== 'file_manager') throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_TARGET_UNAVAILABLE', 'The selected open target is unavailable for this resource.');
  if (typeof displayedPath !== 'string' || displayedPath.includes('\0') || !isAbsolute(displayedPath)) {
    throw resourceOpenError('ZEUS_WORKING_DIRECTORY_UNAVAILABLE', 'The conversation working directory is unavailable or has changed.');
  }
  /** Core 按直接目录、任务工作树或独立会话环境返回真实执行目录。 */
  const url = new URL(`/api/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(conversationId)}/execution-context`, services.config.baseUrl);
  /** 采用执行根目录，忽略单次命令临时使用的路径。 */
  const { cwd } = asRecord(await services.fetchJson(url.href, { headers: { authorization: `Bearer ${services.config.apiToken}` } }));
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || relative(cwd, displayedPath) || !(await stat(cwd).catch(() => null))?.isDirectory()) {
    throw resourceOpenError('ZEUS_WORKING_DIRECTORY_UNAVAILABLE', 'The conversation working directory is unavailable or has changed.');
  }
  if (editor) {
    /** 点击时重新探测，卸载后的菜单项不能启动其他应用。 */
    const applicationPath = await findInstalledApplication(editor, services);
    if (!applicationPath) throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_TARGET_UNAVAILABLE', 'The selected editor is not installed.');
    await openPathInApplication(applicationPath, cwd, services);
    return;
  }
  /** 文件管理器进入工作目录，显示其中的文件。 */
  const error = await services.openPath(cwd);
  if (error) throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_SYSTEM_OPEN_FAILED', error);
}

/** 直接传递文件或目录路径，macOS 通过系统打开已登记的应用包。 */
function openPathInApplication(applicationPath: string, path: string, services: ConversationResourceOpenServices): Promise<unknown> {
  return process.platform === 'win32' ? services.executeFile(applicationPath, [path]) : services.executeFile('/usr/bin/open', ['-a', applicationPath, path]);
}

export async function listConversationResourceOpenTargets(request: ConversationResourceRequest, services: ConversationResourceOpenServices): Promise<{ resourceId: string; targets: ConversationResourceOpenTarget[] }> {
  const intent = await loadConversationResourceIntent(request, services);
  return listOpenTargetsForIntent(intent, services, true);
}

/** 只有展示菜单时读取图标，复制和实际打开仍只核对可用性。 */
async function listOpenTargetsForIntent(intent: ConversationResourceOpenIntent, services: ConversationResourceOpenServices, includeIcons = false): Promise<{ resourceId: string; targets: ConversationResourceOpenTarget[] }> {
  const targets: ConversationResourceOpenTarget[] = [];
  if (intent.kind === 'website') {
    const url = authorizedWebsiteUrl(intent);
    if (url.protocol !== 'mailto:') {
      const browserEnabled = services.getSettings().enabled;
      targets.push({
        id: 'zeus_browser',
        label: 'Zeus Browser',
        available: browserEnabled,
        exactLocation: false,
        ...(!browserEnabled ? { reason: 'built_in_browser_disabled' } : {}),
      });
    }
    targets.push({ id: 'system_default', label: 'Default browser', available: true, exactLocation: false });
    targets.push({ id: 'copy_link', label: 'Copy link', available: true, exactLocation: false });
    return { resourceId: intent.id, targets };
  }

  /** 工作区内外的文件共用系统级打开选项。 */
  const systemFileTargets: ConversationResourceOpenTarget[] = [
    { id: 'system_default', label: 'System default', available: true, exactLocation: false },
    { id: 'file_manager', label: process.platform === 'win32' ? 'Show in File Explorer' : 'Show in Finder', available: true, exactLocation: false },
    { id: 'copy_path', label: 'Copy path', available: true, exactLocation: false },
  ];
  const externalFile = intent.kind === 'file' && intent.authority.systemOpenOnly === true;
  const registeredPath = typeof intent.target.absolutePath === 'string' ? intent.target.absolutePath : '';
  const absolutePath = externalFile ? (isLocalHtmlPath(registeredPath) ? await systemFileLinkPath(registeredPath) : registeredPath) : (await authorizedFile(intent)).absolutePath;
  const localHtml = isLocalHtmlPath(absolutePath);
  const sourcePreviewable = externalFile ? localHtml : isConversationSourcePreviewable(absolutePath);
  const imagePreviewable = !externalFile && isImagePreviewable(absolutePath);
  if (sourcePreviewable || imagePreviewable) {
    targets.push({
      id: 'zeus_source',
      label: sourcePreviewable ? 'Zeus source preview' : 'Zeus image preview',
      available: true,
      exactLocation: sourcePreviewable,
    });
  }
  if (localHtml) {
    const browserEnabled = services.getSettings().enabled;
    targets.push({
      id: 'zeus_browser',
      label: 'Zeus Browser',
      available: browserEnabled,
      exactLocation: false,
      ...(!browserEnabled ? { reason: 'built_in_browser_disabled' } : {}),
    });
  }
  /** 外部 HTML 只增加单文件源码和浏览器预览。 */
  if (externalFile) return { resourceId: intent.id, targets: [...targets, ...systemFileTargets] };
  if (sourcePreviewable) {
    for (const editor of editorTargets) {
      /** 图标和可用性取自同一个已安装应用路径。 */
      const applicationPath = await findInstalledApplication(editor, services);
      /** 对外仍保留布尔可用状态。 */
      const available = Boolean(applicationPath);
      targets.push({
        id: editor.id,
        label: editor.label,
        available,
        exactLocation: available && editor.supportsGoto !== false,
        ...(includeIcons && applicationPath ? { iconDataUrl: await services.getApplicationIcon(applicationPath) } : {}),
        ...(!available ? { reason: 'application_not_installed' } : {}),
      });
    }
  }
  for (const terminal of terminalTargets) {
    if (process.platform === 'win32' ? !terminal.windowsExecutables : terminal.appPaths.length === 0) continue;
    /** 终端与编辑器采用同一检测路径。 */
    const applicationPath = await findInstalledApplication(terminal, services);
    /** 找到本机应用后才允许用户选择。 */
    const available = Boolean(applicationPath);
    targets.push({
      id: terminal.id,
      label: terminal.label,
      available,
      exactLocation: false,
      ...(includeIcons && applicationPath ? { iconDataUrl: await services.getApplicationIcon(applicationPath) } : {}),
      ...(!available ? { reason: 'application_not_installed' } : {}),
    });
  }
  targets.push(...systemFileTargets);
  return { resourceId: intent.id, targets };
}

export async function openConversationResource(request: OpenConversationResourceRequest, services: ConversationResourceOpenServices): Promise<OpenConversationResourceResult> {
  const intent = await loadConversationResourceIntent(request, services);
  return openResourceIntent(intent, request, services);
}

export async function openTurnChangeFile(request: OpenTurnChangeFileRequest, services: ConversationResourceOpenServices): Promise<OpenConversationResourceResult> {
  const intent = await loadTurnChangeFileIntent(request, services);
  return openResourceIntent(intent, request, services);
}

async function openResourceIntent(
  intent: ConversationResourceOpenIntent,
  request: { target: ConversationOpenTarget; location?: ConversationFileLocation },
  services: ConversationResourceOpenServices,
): Promise<OpenConversationResourceResult> {
  const preferredTarget = request.target === 'preferred' ? preferredOpenTarget(intent, services.getSettings()) : request.target;
  // 已明确使用 Zeus 的文件只核对当前授权与格式，不枚举系统应用。
  if (preferredTarget === 'zeus_source' && intent.kind !== 'website' && !intent.authority.systemOpenOnly) {
    const file = await authorizedFile(intent);
    if (isConversationSourcePreviewable(file.absolutePath) || isImagePreviewable(file.absolutePath)) return { opened: true, resourceId: intent.id, target: preferredTarget, mode: 'zeus_source' };
  }
  const available = await listOpenTargetsForIntent(intent, services);
  const preferredAvailable = available.targets.some((candidate) => candidate.id === preferredTarget && candidate.available);
  const target = request.target === 'preferred' && !preferredAvailable ? fallbackOpenTarget(intent, available.targets) : preferredAvailable ? preferredTarget : null;
  if (!target) {
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_TARGET_UNAVAILABLE', 'The selected open target is unavailable for this resource.');
  }

  if (intent.kind === 'website') {
    const url = authorizedWebsiteUrl(intent);
    if (target === 'zeus_browser') {
      await services.openBrowser({ conversationId: intent.conversationId, url: url.href });
      return { opened: true, resourceId: intent.id, target, mode: 'zeus_browser' };
    }
    if (target === 'system_default') {
      await services.openExternal(url.href);
      return { opened: true, resourceId: intent.id, target, mode: 'external' };
    }
    if (target === 'copy_link') {
      services.writeClipboardText(url.href);
      return { opened: true, resourceId: intent.id, target, mode: 'clipboard' };
    }
  }

  /** 系统文件链接在用户操作时才访问磁盘，且只访问已登记的目标。 */
  const file = intent.kind === 'file' && intent.authority.systemOpenOnly === true ? { absolutePath: await systemFileLinkPath(intent.target.absolutePath) } : await authorizedFile(intent);
  if (target === 'zeus_source') {
    return { opened: true, resourceId: intent.id, target, mode: 'zeus_source' };
  }
  if (target === 'zeus_browser') {
    if (!(await stat(file.absolutePath).catch(() => null))?.isFile()) {
      throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_PATH_UNAVAILABLE', 'The conversation HTML file is unavailable.');
    }
    await services.openBrowser({ conversationId: intent.conversationId, url: pathToFileURL(file.absolutePath).href });
    return { opened: true, resourceId: intent.id, target, mode: 'zeus_browser' };
  }
  if (target === 'system_default') {
    const error = await services.openPath(file.absolutePath);
    if (error) throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_SYSTEM_OPEN_FAILED', error);
    return { opened: true, resourceId: intent.id, target, mode: 'file' };
  }
  if (target === 'file_manager') {
    services.showItemInFolder(file.absolutePath);
    return { opened: true, resourceId: intent.id, target, mode: 'file' };
  }
  if (target === 'copy_path') {
    services.writeClipboardText(file.absolutePath);
    return { opened: true, resourceId: intent.id, target, mode: 'clipboard' };
  }
  if (target.startsWith('terminal:')) {
    /** 目标固定在受支持应用列表内，目录来自宿主复验后的文件。 */
    const terminal = terminalTargets.find((candidate) => candidate.id === target);
    const applicationPath = terminal ? await findInstalledApplication(terminal, services) : null;
    if (!terminal || !applicationPath) throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_TARGET_UNAVAILABLE', 'The selected terminal is not installed.');
    if (process.platform === 'win32') {
      await services.executeFile(applicationPath, target === 'terminal:windows-terminal' ? ['-d', dirname(file.absolutePath)] : ['-NoLogo', '-NoExit'], { cwd: dirname(file.absolutePath) });
    } else {
      await services.executeFile('/usr/bin/open', target === 'terminal:ghostty' ? ['-na', terminal.appName, '--args', `--working-directory=${dirname(file.absolutePath)}`] : ['-a', terminal.appName, dirname(file.absolutePath)]);
    }
    return { opened: true, resourceId: intent.id, target, mode: 'external' };
  }
  if (target.startsWith('editor:')) {
    /** 图标与实际打开使用同一个已安装应用路径。 */
    const editor = editorTargets.find((candidate) => candidate.id === target);
    /** 打开前重新核对，避免菜单展示后应用被删除。 */
    const applicationPath = editor ? await findInstalledApplication(editor, services) : null;
    if (!editor || !applicationPath) {
      throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_TARGET_UNAVAILABLE', 'The selected editor is not installed.');
    }
    if (editor.supportsGoto === false) {
      await openPathInApplication(applicationPath, file.absolutePath, services);
      return { opened: true, resourceId: intent.id, target, mode: 'file' };
    }
    const location = normalizeLocation(request.location) ?? normalizeLocation(intent.target.location);
    await validateLocation(file.absolutePath, location?.line);
    const targetPath = location?.line ? `${file.absolutePath}:${location.line}${location.column ? `:${location.column}` : ''}` : file.absolutePath;
    /** 使用所选应用自己的 CLI，不依赖 PATH 或只对首次启动生效的 open --args。 */
    const command = process.platform === 'win32' ? applicationPath : editor.macosCliName ? join(applicationPath, 'Contents', 'Resources', 'app', 'bin', editor.macosCliName) : null;
    if (!command || !(await services.pathExists(command))) {
      throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_TARGET_UNAVAILABLE', 'The selected editor command-line launcher is unavailable.');
    }
    await services.executeFile(command, location?.line ? ['--goto', targetPath] : [file.absolutePath]);
    return { opened: true, resourceId: intent.id, target, mode: 'file' };
  }
  throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_TARGET_UNAVAILABLE', 'The selected open target is unavailable for this resource.');
}

function preferredOpenTarget(intent: ConversationResourceOpenIntent, settings: ZeusBrowserSettings): ConversationOpenTarget {
  if (intent.kind === 'website') {
    const url = authorizedWebsiteUrl(intent);
    if (url.protocol === 'mailto:') return 'system_default';
    return intent.display.local === true ? settings.localWebOpenTarget : settings.webLinkOpenTarget;
  }
  const absolutePath = typeof intent.target.absolutePath === 'string' ? intent.target.absolutePath : '';
  if (['.htm', '.html'].includes(extname(absolutePath).toLocaleLowerCase())) return settings.localWebOpenTarget;
  if (isImagePreviewable(absolutePath)) return 'zeus_source';
  return settings.fileOpenTarget;
}

function fallbackOpenTarget(intent: ConversationResourceOpenIntent, targets: ConversationResourceOpenTarget[]): ConversationOpenTarget | null {
  const fallbackOrder: ConversationOpenTarget[] = intent.kind === 'website' ? ['zeus_browser', 'system_default', 'copy_link'] : ['zeus_source', 'system_default', 'file_manager', 'copy_path'];
  return fallbackOrder.find((id) => targets.some((target) => target.id === id && target.available)) ?? null;
}

async function loadConversationResourceIntent(request: ConversationResourceRequest, services: ConversationResourceOpenServices): Promise<ConversationResourceOpenIntent> {
  const projectId = requireIdentifier(request.projectId, 'projectId');
  const conversationId = requireIdentifier(request.conversationId, 'conversationId');
  const resourceId = requireIdentifier(request.resourceId, 'resourceId');
  const url = new URL(`/api/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(conversationId)}/resources/${encodeURIComponent(resourceId)}/open-intent`, services.config.baseUrl);
  const raw = await services.fetchJson(url.href, { headers: { authorization: `Bearer ${services.config.apiToken}` } });
  const intent = asRecord(raw);
  if (
    intent.id !== resourceId ||
    intent.projectId !== projectId ||
    intent.conversationId !== conversationId ||
    (intent.kind !== 'file' && intent.kind !== 'website' && intent.kind !== 'attachment') ||
    (intent.presentation !== 'inline' && intent.presentation !== 'card')
  ) {
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_AUTHORITY_INVALID', 'The local resource authority response is invalid.');
  }
  return {
    id: resourceId,
    projectId,
    conversationId,
    turnId: requireIdentifier(intent.turnId, 'turnId'),
    itemId: requireIdentifier(intent.itemId, 'itemId'),
    kind: intent.kind,
    presentation: intent.presentation,
    display: asRecord(intent.display),
    target: asRecord(intent.target),
    authority: asRecord(intent.authority),
  };
}

async function loadTurnChangeFileIntent(request: TurnChangeFileRequest, services: ConversationResourceOpenServices): Promise<ConversationResourceOpenIntent> {
  const projectId = requireIdentifier(request.projectId, 'projectId');
  const conversationId = requireIdentifier(request.conversationId, 'conversationId');
  const turnId = requireIdentifier(request.turnId, 'turnId');
  const changeSetId = requireIdentifier(request.changeSetId, 'changeSetId');
  const fileId = requireIdentifier(request.fileId, 'fileId');
  const url = new URL(
    `/api/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/change-set/${encodeURIComponent(changeSetId)}/files/${encodeURIComponent(fileId)}/open-intent`,
    services.config.baseUrl,
  );
  const raw = await services.fetchJson(url.href, { headers: { authorization: `Bearer ${services.config.apiToken}` } });
  const intent = asRecord(raw);
  const expectedResourceId = `turn_change_file_open_${fileId}`;
  if (intent.id !== expectedResourceId || intent.projectId !== projectId || intent.conversationId !== conversationId || intent.kind !== 'file' || intent.presentation !== 'inline') {
    throw resourceOpenError('ZEUS_TURN_CHANGE_FILE_AUTHORITY_INVALID', 'The local changed-file authority response is invalid.');
  }
  return {
    id: expectedResourceId,
    projectId,
    conversationId,
    turnId: requireIdentifier(intent.turnId, 'turnId'),
    itemId: requireIdentifier(intent.itemId, 'itemId'),
    kind: 'file',
    presentation: 'inline',
    display: asRecord(intent.display),
    target: asRecord(intent.target),
    authority: asRecord(intent.authority),
  };
}

function authorizedWebsiteUrl(intent: ConversationResourceOpenIntent): URL {
  if (intent.kind !== 'website' || typeof intent.target.url !== 'string' || intent.target.url.length > 8_192) {
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_URL_INVALID', 'Conversation website resource URL is invalid.');
  }
  const url = new URL(intent.target.url);
  if (!['http:', 'https:', 'mailto:'].includes(url.protocol) || url.username || url.password) {
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_URL_FORBIDDEN', 'Conversation website resource URL is not allowed.');
  }
  return url;
}

async function authorizedFile(intent: ConversationResourceOpenIntent): Promise<{ absolutePath: string; allowedRoot: string }> {
  if (intent.kind === 'website' || typeof intent.target.absolutePath !== 'string' || typeof intent.authority.allowedRoot !== 'string') {
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_PATH_INVALID', 'Conversation file resource path authority is invalid.');
  }
  const absolutePath = resolve(intent.target.absolutePath);
  const allowedRoot = resolve(intent.authority.allowedRoot);
  if (!isAbsolute(intent.target.absolutePath) || !isAbsolute(intent.authority.allowedRoot) || absolutePath === allowedRoot || !isInsideRoot(absolutePath, allowedRoot)) {
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_PATH_FORBIDDEN', 'Conversation file resource is outside its authorized root.');
  }
  const localHtml = isLocalHtmlPath(absolutePath);
  const reclaimed = intent.authority.reclaimed === true;
  const [rootRealPath, fileRealPath] = await Promise.all([realPath(allowedRoot, localHtml && !reclaimed), realPath(absolutePath, localHtml && !reclaimed)]);
  if (!rootRealPath || !fileRealPath) {
    if (reclaimed) throw resourceOpenError('ZEUS_CONVERSATION_WORKTREE_RECLAIMED', '工作目录已回收，重新打开任务后可查看原文件。');
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_PATH_UNAVAILABLE', 'The conversation file or its folder is unavailable.');
  }
  if (!isInsideRoot(fileRealPath, rootRealPath)) {
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_PATH_FORBIDDEN', 'Conversation file resource resolves outside its authorized root.');
  }
  return { absolutePath: fileRealPath, allowedRoot: rootRealPath };
}

/** 系统只打开实际存在的本机文件或目录，路径来自当前会话的资源登记。 */
async function systemFileLinkPath(target: unknown): Promise<string> {
  if (typeof target !== 'string' || !isAbsolute(target)) {
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_PATH_INVALID', 'Conversation file link is not an absolute path.');
  }
  /** 复用原生文件与目录类型检查，过期引用在点击时反馈。 */
  const absolutePath = await realPath(target, isLocalHtmlPath(target));
  if (!absolutePath) throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_PATH_UNAVAILABLE', 'The conversation file or its folder is unavailable.');
  return absolutePath;
}

function isLocalHtmlPath(path: string): boolean {
  return isAbsolute(path) && ['.html', '.htm'].includes(extname(path).toLowerCase());
}

async function realPath(path: string, localHtml: boolean): Promise<string | null> {
  try {
    const { realpath, stat } = await import('node:fs/promises');
    const resolved = await realpath(path);
    const pathStat = await stat(resolved);
    return pathStat.isFile() || pathStat.isDirectory() ? resolved : null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (localHtml && (code === 'ENOENT' || code === 'ENOTDIR')) throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_LINK_EXPIRED', 'The local HTML link has expired.');
    return null;
  }
}

/** 返回实际安装位置，兼顾系统应用目录和用户应用目录。 */
async function findInstalledApplication(editor: Pick<EditorTargetDescriptor, 'appPaths' | 'windowsExecutables' | 'windowsDirectories'>, services: ConversationResourceOpenServices): Promise<string | null> {
  if (process.platform === 'win32') return findWindowsApplication(editor, services);
  /** 按系统目录优先查找，与已有打开方式检测顺序一致。 */
  const paths = [...editor.appPaths, ...editor.appPaths.map((path) => resolve(services.applicationHome, 'Applications', basename(path)))];
  /** 并行检查候选路径，不因添加图标重复扫描目录。 */
  const results = await Promise.all(paths.map((path) => services.pathExists(path)));
  return paths.find((_, index) => results[index]) ?? null;
}

/** 系统查询使用参数数组，程序路径始终经本机存在性检查。 */
const executeApplicationProbe = promisify(execFile);

/** 从注册安装位置、标准目录和 PATH 查找 Windows 编辑器或终端。 */
async function findWindowsApplication(editor: Pick<EditorTargetDescriptor, 'windowsExecutables' | 'windowsDirectories'>, services: ConversationResourceOpenServices): Promise<string | null> {
  const executables = editor.windowsExecutables ?? [];
  if (executables.length === 0) return null;
  const helper = process.env.ZEUS_WINDOWS_SECURITY_HELPER;
  if (!helper || !isAbsolute(helper)) throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_TARGET_UNAVAILABLE', 'Windows application discovery is not configured.');
  const { stdout } = await executeApplicationProbe(helper, ['--find-application', ...executables], { windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024 });
  const registered: unknown = JSON.parse(stdout);
  if (!Array.isArray(registered) || registered.some((path) => typeof path !== 'string' || !isAbsolute(path))) throw new Error('Windows application registry returned invalid paths.');
  const paths: string[] = [...registered];
  const localData = process.env.LOCALAPPDATA || join(services.applicationHome, 'AppData', 'Local');
  const roots = [join(localData, 'Programs'), process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter((path): path is string => Boolean(path));
  for (const root of roots) {
    for (const directory of editor.windowsDirectories ?? []) {
      const directoryPath = join(root, directory);
      for (const executable of executables) paths.push(join(directoryPath, executable), join(directoryPath, 'bin', executable));
      if (directory.startsWith('JetBrains/')) {
        let siblings: string[];
        try {
          siblings = await readdir(dirname(directoryPath));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
          throw error;
        }
        for (const sibling of siblings
          .filter((name) => name.startsWith(basename(directoryPath)))
          .sort()
          .reverse()) {
          for (const executable of executables) paths.push(join(dirname(directoryPath), sibling, 'bin', executable));
        }
      }
    }
  }
  const searchPath = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
  for (const directory of [join(localData, 'Microsoft', 'WindowsApps'), join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0'), ...searchPath.split(delimiter)]) {
    if (isAbsolute(directory)) for (const executable of executables) paths.push(join(directory, executable));
  }
  for (const candidate of [...new Set(paths)]) if (await services.pathExists(candidate)) return candidate;
  return null;
}

/** 外部编辑器打开前核实行号，读取量受流缓冲区限制。 */
async function validateLocation(path: string, line: number | undefined): Promise<void> {
  if (!line) return;
  /** 逐块检查二进制和换行，不为外部打开复制、解码或拆分整个大文件。 */
  let lineCount = 0;
  /** CRLF 即使跨越读取块也只计一次；单独 CR 同样属于换行。 */
  let previousCarriageReturn = false;
  /** 末尾换行不是额外空行，空文件仍按一行处理。 */
  let endsWithNewline = true;
  for await (const chunk of createReadStream(path)) {
    /** 流未设置编码，保留原始字节以完整检查二进制内容。 */
    const bytes = chunk as Buffer;
    if (bytes.includes(0)) {
      throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_LOCATION_INVALID', 'A source line cannot be opened in a binary file.');
    }
    for (const byte of bytes) {
      if (byte === 13 || (byte === 10 && !previousCarriageReturn)) lineCount += 1;
      previousCarriageReturn = byte === 13;
      endsWithNewline = byte === 10 || byte === 13;
    }
  }
  lineCount = Math.max(1, lineCount + (endsWithNewline ? 0 : 1));
  if (line > lineCount) {
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_LOCATION_INVALID', `Requested source line ${line} exceeds the file length ${lineCount}.`);
  }
}

function normalizeLocation(value: unknown): { line?: number; column?: number; endLine?: number } | null {
  const record = asRecord(value);
  const line = positiveInteger(record.line);
  const column = positiveInteger(record.column);
  const endLine = positiveInteger(record.endLine);
  if (!line && !column && !endLine) return null;
  return {
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
    ...(endLine ? { endLine } : {}),
  };
}

function isImagePreviewable(path: string): boolean {
  return ['.avif', '.bmp', '.gif', '.ico', '.jpeg', '.jpg', '.png', '.webp'].includes(extname(path).toLocaleLowerCase());
}

function isInsideRoot(candidate: string, root: string): boolean {
  const delta = relative(root, candidate);
  return delta === '' || (!delta.startsWith(`..${sep}`) && delta !== '..' && !isAbsolute(delta));
}

function requireIdentifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || value.includes('\0')) {
    throw resourceOpenError('ZEUS_CONVERSATION_RESOURCE_REQUEST_INVALID', `${label} is invalid.`);
  }
  return value;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function resourceOpenError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

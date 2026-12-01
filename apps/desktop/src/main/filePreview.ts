import { activeSystemWindow, ownedSystemWindow } from './systemWindows.js';
import { openRegularFileNoFollow } from '@zeus/storage/platform-security';
import { BrowserWindow, clipboard, dialog, ipcMain, nativeImage, protocol, shell, webFrameMain, WebContentsView } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream, watch, type FSWatcher } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import {
  decodeFilePreviewText,
  filePreviewKind,
  filePreviewLimits,
  filePreviewMime,
  type FilePreviewIntent,
  type FilePreviewItem,
  type FilePreviewRequest,
  type PdfPreviewCommand,
  type PdfPreviewEvent,
  type FilePreviewSource,
  type FilePreviewRevertInput,
  type FilePreviewSaveInput,
  type FilePreviewWatch,
  filePreviewRevision,
  type FileReview,
  type GitDeliveryFileActionInput,
} from '@zeus/shared';
import { ProjectSourceWorkspaceService } from './projectSourceWorkspace.js';
import type { MainCommandLedger, MainCommandRequest } from './mainCommandLedger.js';
import { executeProjectGitAction, getFilePreviewBlame, getFileReview, getGitStatus, withGitRepositoryOperation } from '@zeus/git-core';

/** Chromium 内置 PDF 阅读器的受信页面，页面来源不经过文件内容或渲染层。 */
const chromiumPdfViewerUrl = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html';

/** PDF 控件自身完成解析后才允许查找，外层 HTML 导航会先结束。 */
async function loadPdfDocument(contents: Electron.WebContents, url: string): Promise<void> {
  /** 固定时间上限涵盖格式错误和阅读器启动失败，单位为毫秒。 */
  const timeoutMs = 25_000;
  let detach = (): void => {};
  const documentReady = new Promise<void>((resolve, reject) => {
    const onClosed = (): void => reject(new Error('PDF 预览已关闭。'));
    const deadline = setTimeout(() => reject(new Error('PDF 阅读器加载超时。')), timeoutMs);
    const onFrame = (_event: Electron.Event, _main: boolean, processId: number, routingId: number): void => {
      const frame = webFrameMain.fromId(processId, routingId);
      if (frame?.url !== chromiumPdfViewerUrl) return;
      contents.removeListener('did-frame-finish-load', onFrame);
      // 在 Chromium 阅读器自身的受信页面等待文档解析完成。文件内容不会进入脚本。
      void frame
        .executeJavaScript(
          `(async () => {
        await customElements.whenDefined('pdf-viewer');
        const viewer = document.querySelector('pdf-viewer');
        while (viewer?.loadState_ === 'loading') await new Promise(resolve => setTimeout(resolve, 24));
        return viewer?.loadState_ === 'success';
      })()`,
        )
        .then((loaded: unknown) => {
          if (loaded === true) resolve();
          else reject(new Error('PDF 无法解析。'));
        }, reject);
    };
    detach = (): void => {
      clearTimeout(deadline);
      contents.removeListener('did-frame-finish-load', onFrame);
      contents.removeListener('destroyed', onClosed);
    };
    contents.on('did-frame-finish-load', onFrame);
    contents.once('destroyed', onClosed);
  });
  try {
    await Promise.all([contents.loadURL(url), documentReady]);
  } finally {
    detach();
  }
}

/** 只读媒体协议必须在 Electron 就绪前登记；不允许任意 file URL。 */
protocol.registerSchemesAsPrivileged([
  { scheme: 'zeus-preview', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  // 源码效果预览使用独立页面源，不向 HTML 暴露主窗口或桌面桥接。
  { scheme: 'zeus-source-preview', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

/** 系统图片解码异步执行并限制超时，不阻塞主进程或调用 shell。 */
const execFileAsync = promisify(execFile);

/** 每份授权绑定发起窗口，临时历史文件随授权一起清理。 */
interface PreviewGrant {
  /** 窗口销毁时撤销所有关联资源。 */
  owner: number;
  /** 两端必须来自同一次读取，不能拼接不同文件的令牌。 */
  batch: string;
  /** 原始业务来源用于跳回所属项目，不由文件路径猜测项目。 */
  request: FilePreviewRequest;
  /** 用于重复检查文件未被替换的授权来源。 */
  source: FilePreviewSource;
  /** 原始或历史副本路径。 */
  path: string;
  /** 获取预览时的真实文件身份。 */
  identity: string;
  /** 历史读取目录，仅删除服务自身创建的目录。 */
  temporary?: string;
  /** 渲染层可见的有限描述。 */
  item: FilePreviewItem;
  /** 当前授权版本的审阅读取，正文和媒体加载不等待 Git。 */
  reviewRead?: Promise<FileReview>;
  /** ICNS 的只读 PNG 预览；系统操作和导出继续使用原始文件。 */
  image?: Buffer;
}

/** 验证真实路径；监听可以使用已授权父目录等待缺失文件重新出现。 */
async function authorizedPath(source: FilePreviewSource, watchMissingFile = false): Promise<string> {
  /** 业务授权提供的文件路径，监听和读取使用同一身份。 */
  const { path: sourcePath, exactFile } = source;
  if (!sourcePath || (exactFile ? !isAbsolute(sourcePath) : !source.root)) throw new Error('文件授权路径缺失。');
  const root = !exactFile && source.root ? await realpath(source.root) : null;
  /** 本次读取的准确文件路径。 */
  const path = await realpath(sourcePath).catch(async (error: NodeJS.ErrnoException) => {
    if (!watchMissingFile || error.code !== 'ENOENT') throw error;
    return join(await realpath(dirname(sourcePath)), basename(sourcePath));
  });
  /** 目录授权核对真实路径边界，单文件授权允许跟随登记路径上的符号链接。 */
  if (root) {
    const child = relative(root, path);
    if (!child || isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`) || resolve(root, child) !== path || child.split(sep).includes('.git')) throw new Error('文件超出授权目录。');
  }
  /** 监听注册前文件可能被删除；实际读取仍要求文件存在。 */
  const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
    if (!watchMissingFile || error.code !== 'ENOENT') throw error;
    return null;
  });
  if (info && !info.isFile()) throw new Error('目标不是普通文件。');
  return path;
}

/** 固定文件身份，防止列表中的旧预览悄悄切换到新内容。 */
async function fileIdentity(path: string): Promise<string> {
  /** 文件身份信息。 */
  const info = await stat(path);
  return filePreviewRevision(info);
}

/** 中小文本历史对象直接读入有界内存缓冲区，避开临时目录创建、落盘、重读与清理开销；超限时返回 null 退回流式落盘。 */
async function readBlobInMemory(source: FilePreviewSource, maximumBytes: number): Promise<Buffer | null> {
  if (!source.root || !source.blob || !/^[a-f0-9]{40,64}$/u.test(source.blob)) throw new Error('历史对象授权无效。');
  const child = spawn('git', ['cat-file', 'blob', source.blob], { cwd: source.root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' } });
  const chunks: Buffer[] = [];
  let size = 0;
  let exceeded = false;
  let failure = '';
  const timeout = setTimeout(() => child.kill(), 30_000);
  child.stderr.on('data', (bytes: Buffer) => {
    failure = (failure + bytes.toString()).slice(-2048);
  });
  child.stdout.on('data', (bytes: Buffer) => {
    size += bytes.length;
    if (size > maximumBytes) {
      exceeded = true;
      child.kill();
      return;
    }
    chunks.push(bytes);
  });
  return new Promise<Buffer | null>((accept, reject) => {
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (exceeded) return accept(null);
      if (code === 0) return accept(Buffer.concat(chunks, size));
      reject(new Error(failure || '历史文件读取失败。'));
    });
  });
}

/** Git 二进制直接流入临时文件，不经字符串或主进程大缓冲区。 */
async function materializeBlob(source: FilePreviewSource, directory: string): Promise<string> {
  if (!source.root || !source.blob || !/^[a-f0-9]{40,64}$/u.test(source.blob)) throw new Error('历史对象授权无效。');
  /** 本次读取的准确文件路径。 */
  const path = join(directory, basename(source.name));
  /** 当前子进程或授权根相对位置。 */
  const child = spawn('git', ['cat-file', 'blob', source.blob], { cwd: source.root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' } });
  /** 当前资源字节数。 */
  let size = 0;
  /** 限制长度的读取错误详情。 */
  let failure = '';
  /** 限制单次读取等待时间。 */
  const timeout = setTimeout(() => child.kill(), 30_000);
  child.stderr.on('data', (bytes: Buffer) => {
    failure = (failure + bytes.toString()).slice(-2048);
  });
  child.stdout.on('data', (bytes: Buffer) => {
    size += bytes.length;
    if (size > filePreviewLimits.historical) child.kill();
  });
  /** 等待实际 Git 子进程退出。 */
  const completion = new Promise<void>((accept, reject) => {
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? accept() : reject(new Error(size > filePreviewLimits.historical ? '历史文件超过 512 MiB 读取上限。' : failure || '历史文件读取失败。'))));
  });
  try {
    await Promise.all([pipeline(child.stdout, createWriteStream(path, { mode: 0o600, flags: 'wx' })), completion]);
  } finally {
    clearTimeout(timeout);
    child.kill();
  }
  return path;
}

/** 主进程统一提供预览、释放及用户主动的系统操作。 */
export function registerFilePreview(services: {
  /** 限定正式应用自身的受信窗口主框架。 */
  requireWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow;
  /** 从业务身份解析授权，附件继续复用原有凭据检查。 */
  resolve(input: FilePreviewRequest, window: BrowserWindow): Promise<FilePreviewIntent>;
  /** 当前应用数据下独立的临时资源根。 */
  temporaryRoot: string;
  /** 文件写入沿用主进程命令回执，结果未知时禁止自动重放。 */
  commandLedger(): MainCommandLedger;
  /** 只有宿主固定的当前工作区路径能进入源码编辑页。 */
  openSource(window: BrowserWindow, target: { root: string; path: string; directoryPath?: string }, request: FilePreviewRequest): Promise<void>;
}): void {
  /** 随机令牌只授予单个文件，绝不包含本地服务密钥。 */
  const grants = new Map<string, PreviewGrant>();
  /** 文件监听使用独立令牌，正文重读和原子替换不会中断订阅。 */
  const watches = new Map<string, { owner: number; watchers: FSWatcher[] }>();
  /** 避免重复安装窗口销毁监听。 */
  const owners = new Set<number>();
  /** 系统快速预览随页内资源关闭。 */
  const quickLooks = new Map<number, { id: string; owner: number; window: BrowserWindow }>();

  /** 每份 PDF 令牌在指定窗口持有独立的 Chromium 查找会话。 */
  const pdfViews = new Map<string, { window: BrowserWindow; view: WebContentsView; ready: Promise<void>; close(): void; findRequest: number; nativeRequest: number }>();

  /** 撤销令牌并删除本服务创建的历史副本。 */
  async function release(ids: string[], owner: number): Promise<void> {
    for (const id of ids) {
      const subscription = watches.get(id);
      if (subscription?.owner === owner) {
        watches.delete(id);
        for (const watcher of subscription.watchers) watcher.close();
      }
      /** 当前窗口持有的资源授权。 */
      const grant = grants.get(id);
      if (!grant || grant.owner !== owner) continue;
      grants.delete(id);
      pdfViews.get(id)?.close();
      for (const [windowId, preview] of quickLooks) {
        if (preview.owner !== owner || preview.id !== id) continue;
        // 多个系统预览各自释放，不能关闭另一窗口正在查看的文件。
        if (!preview.window.isDestroyed()) preview.window.closeFilePreview();
        quickLooks.delete(windowId);
      }
      if (grant.temporary) await rm(grant.temporary, { recursive: true, force: true });
    }
  }

  /** 窗口关闭后同时释放正文授权和目录监听。 */
  function retainOwner(window: BrowserWindow): void {
    if (owners.has(window.id)) return;
    owners.add(window.id);
    window.once('closed', () => {
      owners.delete(window.id);
      void release([...grants.keys(), ...watches.keys()], window.id);
    });
  }

  ipcMain.handle('zeus:file-preview:watch', async (event, input: FilePreviewRequest, previewIds?: unknown, expectedRevision?: unknown): Promise<FilePreviewWatch | null> => {
    const window = services.requireWindow(event);
    retainOwner(window);
    /** 已读取的文件从当前窗口的预览令牌取得路径和版本，省去再次解析业务授权。 */
    const versions: PreviewGrant[] = [];
    if (previewIds !== undefined) {
      if (!Array.isArray(previewIds) || previewIds.length > 2) throw new Error('无效的预览监听范围。');
      for (const previewId of previewIds) {
        const grant = typeof previewId === 'string' ? grants.get(previewId) : undefined;
        if (!grant || grant.owner !== window.id) return null;
        if (!grant.temporary && grant.path) versions.push(grant);
      }
    }
    /** 独立源码面板从服务直接取得正文，没有桌面预览令牌。 */
    const paths =
      Array.isArray(previewIds) && previewIds.length
        ? versions.map((grant) => grant.path)
        : await Promise.all(
            (await services.resolve(input, window)).sides
              .slice(0, 2)
              .filter((source) => !source.blob && !source.sha256 && !source.missing && !source.reason && !source.submodule)
              .map((source) => authorizedPath(source, true)),
          );
    const id = randomUUID();
    const watchers: FSWatcher[] = [];
    try {
      for (const path of new Set(paths)) {
        /** 监听父目录，文件被删除后重建或原子替换时仍能收到通知。 */
        const watcher = watch(dirname(path), (_kind, name) => {
          if ((!name || name.toString() === basename(path)) && !window.isDestroyed()) window.webContents.send('zeus:file-preview:changed', id);
        });
        watcher.on('error', (error) => {
          watcher.close();
          console.error('File preview watcher failed', error);
        });
        watchers.push(watcher);
      }
      if (!watchers.length) return null;
      /** 监听装好后确认原版本仍可用，补上首读到监听之间的空档。 */
      const checked = await Promise.allSettled(versions.map((grant) => currentPath(grant)));
      /** 源码面板提供的版本只用于判断是否需要重读，路径仍从业务授权得到。 */
      const previousVersionChanged = previewIds === undefined && (typeof expectedRevision !== 'string' || (await fileIdentity(paths[0]!).catch(() => null)) !== expectedRevision);
      if (window.isDestroyed()) throw new Error('文件预览窗口已关闭。');
      watches.set(id, { owner: window.id, watchers });
      return { id, changed: previousVersionChanged || checked.some((result) => result.status === 'rejected') };
    } catch (error) {
      for (const watcher of watchers) watcher.close();
      throw error;
    }
  });

  /** 流式请求和系统操作前再次确认授权及文件身份；内存历史文本仅在真正需要磁盘路径时按需落盘。 */
  async function currentPath(grant: PreviewGrant, requireDiskPath = true): Promise<string> {
    if (!grant.path && grant.source.blob) {
      if (!requireDiskPath) return '';
      await mkdir(services.temporaryRoot, { recursive: true, mode: 0o700 });
      const temporary = await mkdtemp(join(services.temporaryRoot, 'preview-'));
      try {
        const materialized = await materializeBlob(grant.source, temporary);
        const identity = await fileIdentity(materialized);
        // 落盘期间授权已被释放时立即清理临时目录。
        if (!grants.has(grant.item.id)) {
          await rm(temporary, { recursive: true, force: true });
          throw new Error('预览授权已失效。');
        }
        grant.temporary = temporary;
        grant.path = materialized;
        grant.identity = identity;
        return materialized;
      } catch (error) {
        await rm(temporary, { recursive: true, force: true });
        throw error;
      }
    }
    /** 本次读取的准确文件路径。 */
    const path = grant.temporary ? grant.path : await authorizedPath(grant.source);
    if (path !== grant.path || (await fileIdentity(path)) !== grant.identity) throw new Error('文件已变化，请刷新预览。');
    return path;
  }

  /** 协议只接受活动令牌和 GET/HEAD，分段响应支持 PDF 与媒体拖动。 */
  protocol.handle('zeus-preview', async (request) => {
    /** 只向自身文件窗口或明确配置的开发页面开放读取，不使用通配来源。 */
    const origin = request.headers.get('origin');
    /** 开发入口只接受配置中的精确来源。 */
    const developmentOrigin = process.env.ZEUS_DEV_SERVER_URL ? new URL(process.env.ZEUS_DEV_SERVER_URL).origin : '';
    /** 不向任意网页开放资源读取。 */
    const cors: Record<string, string> = origin === 'file://' || (origin && origin === developmentOrigin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
    try {
      /** 只含资源令牌的协议地址。 */
      const url = new URL(request.url);
      /** 当前窗口持有的资源授权。 */
      const grant = grants.get(url.hostname);
      if (!grant || !['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 404, headers: cors });
      /** 本次读取的准确文件路径。 */
      const path = await currentPath(grant);
      /** 当前资源字节数。 */
      const size = grant.image?.byteLength ?? grant.item.byteLength;
      /** 媒体播放器请求的字节范围。 */
      const range = request.headers.get('range');
      /** 本次响应起始字节。 */
      let start = 0;
      /** 本次响应末尾字节。 */
      let end = size - 1;
      if (range) {
        /** 严格解析后的范围或对象记录。 */
        const match = /^bytes=(\d*)-(\d*)$/u.exec(range);
        if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { ...cors, 'Content-Range': `bytes */${size}` } });
        start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
        end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return new Response(null, { status: 416, headers: { ...cors, 'Content-Range': `bytes */${size}` } });
      }
      /** 仅允许受限内容与不缓存响应。 */
      const headers = {
        'Content-Type': grant.image ? 'image/png' : grant.item.mime,
        'Content-Length': String(Math.max(0, end - start + 1)),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': grant.item.kind === 'pdf' ? "default-src 'none'; object-src 'self'" : "default-src 'none'; sandbox",
        ...cors,
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      };
      if (request.method === 'HEAD' || !size) return new Response(null, { status: range ? 206 : 200, headers });
      if (grant.image) return new Response(new Uint8Array(grant.image.subarray(start, end + 1)), { status: range ? 206 : 200, headers });
      /** 本次读取拥有的文件句柄。 */
      const handle = await openRegularFileNoFollow(path, constants.O_RDONLY);
      /** 已打开文件的身份信息。 */
      const opened = await handle.stat();
      if (`${opened.dev}:${opened.ino}:${opened.size}:${opened.mtimeMs}:${opened.ctimeMs}` !== grant.identity) {
        await handle.close();
        throw new Error('文件已变化。');
      }
      /** 当前请求独立的只读文件流。 */
      const stream = handle.createReadStream({ start, end, autoClose: true });
      request.signal.addEventListener('abort', () => stream.destroy(), { once: true });
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status: range ? 206 : 200, headers });
    } catch {
      return new Response('文件已不可用，请刷新预览。', { status: 410, headers: cors });
    }
  });

  /** 加载与区块撤销后的刷新共享同一授权及解码链路。 */
  async function loadPreview(input: FilePreviewRequest, window: BrowserWindow): Promise<FilePreviewItem[]> {
    /** 一次读取固定两端关系。 */
    const batch = randomUUID();
    retainOwner(window);
    /** 由业务身份解析出的文件读取授权。 */
    const intent = await services.resolve(input, window);
    /** 文件数固定为一份或前后两份，避免批量预加载。 */
    const items = await Promise.all(
      intent.sides.slice(0, 2).map(async (source): Promise<FilePreviewItem> => {
        /** 当前已授权的文件描述。 */
        const item: FilePreviewItem = {
          id: '',
          name: source.name,
          path: source.edit?.path ?? (source.git ? resolve(source.git.root, source.git.path) : source.path),
          label: source.label,
          kind: 'unavailable',
          mime: filePreviewMime(source.name),
          byteLength: 0,
          review: source.review,
          missing: source.missing,
        };
        /** 本次资源专属临时目录。 */
        let temporary: string | undefined;
        /** 解码内容绑定本次授权，释放时随授权回收。 */
        let image: Buffer | undefined;
        try {
          if (source.submodule) {
            /** 与 Git 原生 gitlink 补丁保持相同正文，复用已有只读 Diff。 */
            const content = `Subproject commit ${source.submodule.commit}${source.submodule.dirty ? '-dirty' : ''}\n`;
            return {
              ...item,
              submodule: source.submodule,
              label: `${source.label} · 子模块${source.submodule.initialized === false ? ' · 未初始化（记录版本）' : source.submodule.dirty ? ' · 有本地修改' : ''}`,
              kind: 'text',
              mime: 'text/plain',
              content,
              byteLength: Buffer.byteLength(content),
            };
          }
          if (source.reason) return { ...item, reason: source.reason };
          // 常见源码文本历史 blob（≤ 2 MiB）直接内存解码，省去临时目录与磁盘读写。
          if (source.blob && !source.sha256 && item.mime === 'application/octet-stream') {
            const bytes = await readBlobInMemory(source, filePreviewLimits.text);
            if (bytes !== null) {
              try {
                const decoded = decodeFilePreviewText(bytes, input.textEncoding, false);
                item.byteLength = bytes.length;
                item.content = decoded.content;
                item.encoding = decoded.encoding;
                item.truncated = false;
                item.kind = 'text';
                item.mime = 'text/plain';
                if (source.edit) {
                  try {
                    const root = await realpath(source.edit.root);
                    const workspacePath = await authorizedPath({ ...source.edit, root, name: source.name, label: source.label });
                    item.workspaceRelativePath = relative(root, workspacePath).split(sep).join('/');
                    item.canEdit = true;
                  } catch {
                    item.canEdit = false;
                  }
                }
                item.id = randomUUID();
                grants.set(item.id, { owner: window.id, batch, request: input, source, path: '', identity: `blob:${source.blob}`, item });
                return item;
              } catch {
                // 非法文本或二进制内容继续走下方落盘与系统预览路径。
              }
            }
          }
          if (source.blob || source.sha256) {
            await mkdir(services.temporaryRoot, { recursive: true, mode: 0o700 });
            temporary = await mkdtemp(join(services.temporaryRoot, 'preview-'));
          }
          /** 本次读取的准确文件路径。 */
          const path = temporary && source.blob ? await materializeBlob(source, temporary) : await authorizedPath(source);
          /** 轮次快照也使用独立副本，系统应用不能修改恢复证据。 */
          let previewPath = path;
          if (temporary && source.sha256) {
            previewPath = join(temporary, basename(source.name));
            if ((await stat(path)).size > filePreviewLimits.historical) throw new Error('历史快照超过读取上限。');
            await copyFile(path, previewPath, constants.COPYFILE_EXCL);
            /** 快照完整性检查摘要。 */
            const hash = createHash('sha256');
            for await (const bytes of createReadStream(previewPath)) hash.update(bytes);
            if (hash.digest('hex') !== source.sha256) throw new Error('历史快照校验失败。');
          }
          /** 读取前固定的文件身份。 */
          const identity = await fileIdentity(previewPath);
          item.byteLength = (await stat(previewPath)).size;
          item.kind = filePreviewKind(item.mime);
          /** 浏览器不能直接显示的常见图片复用系统只读转码。 */
          const convertImage = ['image/icns', 'image/heic', 'image/heif', 'image/tiff'].includes(item.mime);
          if (convertImage && process.platform === 'darwin' && item.byteLength <= filePreviewLimits.image) {
            try {
              /** 只接受头部和声明长度一致的 ICNS 容器，拒绝误标的其他格式。 */
              const header = Buffer.alloc(8);
              /** 有界读取后立即释放句柄，不持有原始图标文件。 */
              const handle = await open(previewPath, 'r');
              try {
                await handle.read(header, 0, header.length, 0);
              } finally {
                await handle.close();
              }
              if (item.mime === 'image/icns' && (item.byteLength <= header.length || header.toString('ascii', 0, 4) !== 'icns' || header.readUInt32BE(4) !== item.byteLength)) throw new Error('无效的 ICNS 文件头。');
              await mkdir(services.temporaryRoot, { recursive: true, mode: 0o700 });
              /** 解码临时文件只属于本次转换，读取完成后立即清理。 */
              const directory = await mkdtemp(join(services.temporaryRoot, 'icon-'));
              try {
                /** sips 实际解码图标内容，避免 Quick Look 为损坏文件生成通用图标。 */
                const pngPath = join(directory, 'preview.png');
                await execFileAsync('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '1024', previewPath, '--out', pngPath], { timeout: 15_000, maxBuffer: 16 * 1024 });
                if ((await stat(pngPath)).size > filePreviewLimits.image) throw new Error('解码图片超过预览上限。');
                image = await readFile(pngPath);
              } finally {
                await rm(directory, { recursive: true, force: true });
              }
              item.kind = 'image';
            } catch {
              item.kind = 'system';
              item.reason = '此图片无法转换为页内预览，请用系统应用打开原文件。';
            }
          }
          /** 大文本只读取前 2 MiB；无法解码时保留系统操作和编码选择。 */
          if (item.mime === 'application/octet-stream' || item.mime === 'image/svg+xml') {
            /** 文件正文读取始终受限，不随大文件大小分配缓冲区。 */
            const chunks: Buffer[] = [];
            for await (const chunk of createReadStream(previewPath, { start: 0, end: filePreviewLimits.text - 1 })) chunks.push(chunk as Buffer);
            /** 有界片段用于只读解码，不能进入源码保存路径。 */
            const bytes = Buffer.concat(chunks);
            try {
              const decoded = decodeFilePreviewText(bytes, input.textEncoding, item.byteLength > bytes.length);
              item.content = decoded.content;
              item.encoding = decoded.encoding;
              item.truncated = item.byteLength > bytes.length;
              if (item.truncated) item.reason = '只读预览前 2 MiB 内容；请用外部编辑器查看完整文件。';
              if (item.kind === 'system') {
                item.kind = 'text';
                item.mime = 'text/plain';
              }
            } catch {
              item.reason = input.textEncoding ? '无法按所选编码读取文本。请检查编码，或用系统应用打开。' : '此文件不是可识别的 Unicode 文本。可选择其他预览编码，或用系统应用打开。';
            }
          }
          if (item.kind === 'pdf') {
            /** 本次读取拥有的文件句柄。 */
            const handle = await open(previewPath, 'r');
            try {
              /** 用于检查 PDF 的有限文件头。 */
              const header = Buffer.alloc(5);
              await handle.read(header, 0, 5, 0);
              if (header.toString() !== '%PDF-') {
                item.kind = 'system';
                item.reason = 'PDF 文件头无效，无法页内预览。';
              }
            } finally {
              await handle.close();
            }
          }
          if (convertImage && process.platform === 'win32' && item.byteLength <= filePreviewLimits.image) {
            try {
              /** Windows 使用已安装的系统缩略图解码器，不把通用文件图标当作图片正文。 */
              const thumbnail = await nativeImage.createThumbnailFromPath(previewPath, { width: 1024, height: 1024 });
              if (thumbnail.isEmpty()) throw new Error('系统未返回图片内容。');
              /** Windows 只按宽度缩放，长图在编码前再限制两边尺寸。 */
              const size = thumbnail.getSize();
              /** 保留原图比例，避免长图占用无界 PNG 缓冲区。 */
              const scale = Math.min(1, 1024 / Math.max(size.width, size.height));
              image = (scale < 1 ? thumbnail.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }) : thumbnail).toPNG();
              if (image.byteLength > filePreviewLimits.image) throw new Error('解码图片超过预览上限。');
              item.kind = 'image';
            } catch {
              image = undefined;
              item.kind = 'system';
              item.reason = 'Windows 无法解码此图片，请用系统应用打开原文件。';
            }
          }
          if (item.kind === 'image' && item.byteLength > filePreviewLimits.image) {
            item.kind = 'system';
            item.reason = '图片超过 16 MiB 页内预览上限。';
          }
          if (item.kind === 'spreadsheet' && item.byteLength > filePreviewLimits.spreadsheet) {
            item.kind = 'system';
            item.reason = 'Excel 文件超过 10 MiB 页内预览上限，请用系统应用打开。';
          }
          if (item.kind === 'system' && !item.reason)
            item.reason =
              item.mime === 'application/octet-stream' && item.byteLength > filePreviewLimits.text
                ? '请用系统应用打开此文件；文本页内读取上限为 2 MiB。'
                : item.mime === 'image/icns' && item.byteLength > filePreviewLimits.image
                  ? '图标超过 16 MiB 页内预览上限，请用系统应用打开。'
                  : '请用系统应用打开此格式。';
          // 提交归属由现有版本令牌接口另读，正文返回不等待 Git 历史遍历。
          if ((await fileIdentity(previewPath)) !== identity) throw new Error('读取期间文件发生变化，请刷新。');
          if (source.edit) {
            try {
              /** 工作区实际根目录用于路径校验和显示。 */
              const root = await realpath(source.edit.root);
              /** 编辑和定位都指向工作区中的当前文件。 */
              const workspacePath = await authorizedPath({ ...source.edit, root, name: source.name, label: source.label });
              item.workspaceRelativePath = relative(root, workspacePath).split(sep).join('/');
              if (item.kind === 'text') item.canEdit = true;
            } catch {
              if (item.kind === 'text') item.canEdit = false;
            }
          }
          item.id = randomUUID();
          if (['image', 'pdf', 'audio', 'video', 'spreadsheet'].includes(item.kind)) item.url = `zeus-preview://${item.id}/${encodeURIComponent(basename(source.name))}`;
          grants.set(item.id, { owner: window.id, batch, request: input, source, path: previewPath, temporary, identity, item, image });
          return item;
        } catch (error) {
          if (temporary) await rm(temporary, { recursive: true, force: true });
          return {
            ...item,
            id: '',
            kind: 'unavailable',
            missing: error instanceof Error && 'code' in error && error.code === 'ENOENT',
            reason:
              error instanceof Error && 'code' in error && error.code === 'ENOENT'
                ? '此版本中不存在该文件。'
                : error instanceof Error && 'code' in error && error.code === 'EACCES'
                  ? '没有权限读取此文件。'
                  : error instanceof Error
                    ? error.message
                    : '文件读取失败。',
          };
        }
      }),
    );
    if (window.isDestroyed())
      await release(
        items.map((item) => item.id),
        window.id,
      );
    /** 真实工作区正文开放页内编辑，完整旧版配对后再开放逐块恢复。 */
    const before = items[0];
    const after = items[1];
    const target = after?.id ? grants.get(after.id) : undefined;
    if (
      target &&
      after?.canEdit &&
      after.encoding === 'utf-8' &&
      !after.truncated &&
      !target.temporary &&
      target.source.edit &&
      !target.source.blob &&
      !target.source.sha256 &&
      target.source.edit.path === target.source.path &&
      (await lstat(target.source.path).catch(() => null))?.isSymbolicLink() === false &&
      // 混合换行和仅 CR 文件继续交给源码编辑，避免恢复一块时规范化其他行。
      !/\r(?!\n)/u.test(after.content ?? '') &&
      !((after.content ?? '').includes('\r\n') && /(?<!\r)\n/u.test(after.content ?? ''))
    ) {
      after.canEditInline = true;
      after.canRevert = Boolean(before?.id && before.kind === 'text' && before.encoding === 'utf-8' && !before.truncated);
    }
    return items;
  }

  /** 将 Chromium 的 PDF 阅读和匹配限制在当前文件授权内。 */
  ipcMain.handle('zeus:file-preview:pdf', async (event, id: string, command: PdfPreviewCommand): Promise<void> => {
    const owner = services.requireWindow(event);
    const grant = grants.get(id);
    if (grant?.owner !== owner.id || grant.item.kind !== 'pdf' || !grant.item.url) return;
    let preview = pdfViews.get(id);
    if (command.action === 'close') {
      preview?.close();
      return;
    }
    if (command.action === 'layout') {
      /** 系统子窗只接受来自同一个主窗口的预览。 */
      const target = command.target ? ownedSystemWindow(owner, command.target) : owner;
      if (!target) return;
      if (preview && preview.window !== target) {
        preview.close();
        preview = undefined;
      }
      if (!preview && command.bounds) {
        const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } });
        const contents = view.webContents;
        /** 子视图关闭时释放文档进程，并取消宿主关闭回调。 */
        const close = (): void => {
          pdfViews.delete(id);
          target.removeListener('closed', close);
          if (!target.isDestroyed()) target.contentView.removeChildView(view);
          if (!contents.isDestroyed()) contents.close();
        };
        /** 系统窗 React 门户在原窗口执行，事件发回同一个桥。 */
        const notify = (notice: PdfPreviewEvent): void => {
          if (!owner.isDestroyed()) owner.webContents.send('zeus:file-preview:pdf-event', notice);
        };
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
        contents.on('will-navigate', (navigation) => navigation.preventDefault());
        contents.on('before-input-event', (keyEvent, input) => {
          if (input.type !== 'keyDown' || input.isComposing) return;
          if (input.key.toLowerCase() === 'f' && (input.meta || input.control) && !input.alt && !input.shift) {
            keyEvent.preventDefault();
            notify({ id, action: 'open-find' });
          } else if (input.key === 'Escape') notify({ id, action: 'close-find' });
          else if (pdfViews.get(id)?.nativeRequest && (input.key === 'F3' || (input.key.toLowerCase() === 'g' && (input.meta || input.control)))) {
            keyEvent.preventDefault();
            notify({ id, action: 'navigate', backwards: input.shift });
          }
        });
        contents.on('found-in-page', (_event, result) => {
          const current = pdfViews.get(id);
          if (result.finalUpdate && current?.view === view && current.nativeRequest === result.requestId) {
            notify({ id, action: 'match', request: current.findRequest, active: result.activeMatchOrdinal, count: result.matches });
          }
        });
        target.contentView.addChildView(view);
        target.once('closed', close);
        const ready = loadPdfDocument(contents, grant.item.url).catch((cause: unknown) => {
          if (pdfViews.get(id)?.view === view) close();
          throw cause;
        });
        preview = { window: target, view, ready, close, findRequest: 0, nativeRequest: 0 };
        pdfViews.set(id, preview);
      }
      if (!preview) return;
      const bounds = command.bounds;
      if (bounds) {
        const valid = [bounds.x, bounds.y, bounds.width, bounds.height].every((value) => Number.isInteger(value) && value >= 0);
        if (!valid || !bounds.width || !bounds.height) return;
        const { width, height } = target.getContentBounds();
        preview.view.setBounds({ x: Math.min(bounds.x, width), y: Math.min(bounds.y, height), width: Math.max(0, Math.min(bounds.width, width - bounds.x)), height: Math.max(0, Math.min(bounds.height, height - bounds.y)) });
      }
      preview.view.setVisible(Boolean(bounds));
      await preview.ready;
      return;
    }
    if (!preview) return;
    const contents = preview.view.webContents;
    if (command.action === 'clear') {
      preview.findRequest += 1;
      preview.nativeRequest = 0;
      contents.stopFindInPage('clearSelection');
    } else if (command.action === 'focus') {
      if (preview.window.isFocused()) contents.focus();
    } else if (command.action === 'find') {
      if (typeof command.query !== 'string' || !command.query || command.query.length > 4096) return;
      preview.findRequest = command.request;
      preview.nativeRequest = 0;
      await preview.ready;
      if (preview !== pdfViews.get(id) || preview.findRequest !== command.request || contents.isDestroyed()) return;
      if (command.restart) contents.stopFindInPage('clearSelection');
      preview.nativeRequest = contents.findInPage(command.query, { forward: command.forward, findNext: command.restart, matchCase: command.matchCase });
    }
  });

  ipcMain.handle('zeus:file-preview:load', (event, input: FilePreviewRequest) => loadPreview(input, services.requireWindow(event)));

  // 三种交付入口共用身份解析、命令回执和 Git 仓库锁。
  ipcMain.handle('zeus:git-delivery:file-action', (event, request: MainCommandRequest<GitDeliveryFileActionInput>) => {
    /** 授权固定在发起操作的窗口。 */
    const window = services.requireWindow(event);
    return services.commandLedger().execute(request, 'desktop.git_delivery.file_action', async (input, command) => {
      if (!input || !['stage', 'rollback', 'trash', 'source'].includes(input.action) || !Array.isArray(input.requests) || !input.requests.length) throw new Error('交付文件操作无效。');
      /** 所有文件先解析完成，避免后续无效身份造成部分写入。 */
      const targets: Array<{ root: string; path: string; request: FilePreviewRequest }> = [];
      for (const item of input.requests) {
        if (!item || !['project-git', 'task-git'].includes(item.kind)) throw new Error('文件不属于代码交付范围。');
        if (
          input.action !== 'source' &&
          ((item.kind === 'task-git' && item.scope !== 'working') ||
            (item.kind === 'project-git' && (item.snapshotRef !== undefined || item.revisions || item.commitHash || item.comparisonRef || item.comparisonMode || (item.stage && item.stage !== 'combined'))))
        )
          throw new Error('已提交成果不能执行工作区操作。');
        /** 仓库或任务身份由既有预览解析器授权，历史重命名也返回当前编辑目标。 */
        const intent = await services.resolve(item, window);
        /** 已丢弃或没有工作树的任务不授予文件修改目标。 */
        const edit = intent.sides.find((side) => side.edit)?.edit;
        if (!edit) throw new Error('当前文件没有可操作的工作区。');
        /** 操作锁和路径检查使用同一真实目录。 */
        const root = await realpath(edit.root);
        /** 保留授权解析器返回的当前文件，不能从历史路径猜测编辑目标。 */
        const path = relative(edit.root, edit.path).split(sep).join('/');
        if (!path || path.startsWith('../') || isAbsolute(path) || path.split('/').includes('.git')) throw new Error('文件超出仓库范围。');
        if (targets.length && targets[0]!.root !== root) throw new Error('一次文件操作不能跨越仓库。');
        if (!targets.some((target) => target.path === path)) targets.push({ root, path, request: item });
      }
      /** 所有目标已确认属于同一工作目录。 */
      const root = targets[0]!.root;
      if (input.action === 'source') {
        if (targets.length !== 1) throw new Error('请选择一个文件查看源码。');
        /** 源码导航仅接受仍存在的普通文件。 */
        const path = await authorizedPath({ root, path: resolve(root, targets[0]!.path), name: targets[0]!.path, label: '源码' });
        await command.markWriteStarted();
        await services.openSource(window, { root, path }, targets[0]!.request);
        return { completed: true };
      }
      return withGitRepositoryOperation(root, async () => {
        /** 防止旧菜单对已经提交或消失的文件执行操作。 */
        const status = await getGitStatus(root);
        if (targets.some((target) => !status.fileStatuses.some((file) => file.path === target.path && (input.action !== 'stage' || file.indexStatus === '?')))) throw new Error('所选文件状态已变化，请刷新后重试。');
        if (input.action === 'trash') {
          /** 删除复用源码的路径边界与系统回收站。 */
          const workspace = new ProjectSourceWorkspaceService({ loadProjectRoot: async () => root, trashItem: (path) => shell.trashItem(path) });
          // 文件菜单不递归删除目录或嵌套仓库。
          for (const target of targets) {
            /** 先校验全部目标，目录不能借文件菜单被递归删除。 */
            const path = await workspace.revealPath('delivery', target.path);
            if (!(await lstat(path)).isFile()) throw new Error('只能删除普通文件，不能删除目录或子仓库。');
          }
          for (const target of targets) await workspace.trashEntry('delivery', target.path, () => command.markWriteStarted());
        } else if (input.action === 'stage' || input.action === 'rollback') {
          await executeProjectGitAction(root, { type: input.action, paths: targets.map((target) => target.path) }, undefined, undefined, async (text) => {
            await command.markWriteStarted();
            await command.recordExecutionCommand(text);
          });
        }
        return { completed: true };
      });
    });
  });

  /** 同一文件的页内保存和区块恢复共用写锁，跨窗口也不能并发覆盖。 */
  const reverting = new Set<string>();
  ipcMain.handle('zeus:file-preview:revert-block', (event, request: MainCommandRequest<FilePreviewRevertInput>) => {
    /** 命令执行前固定发起窗口。 */
    const window = services.requireWindow(event);
    return services.commandLedger().execute(request, 'desktop.file_preview.revert_block', async (input, command) => {
      /** 两个令牌必须属于当前窗口、同一次加载及可写工作区版本。 */
      const before = grants.get(input?.beforeId);
      const after = grants.get(input?.afterId);
      if (!before || !after || before.owner !== window.id || after.owner !== window.id || before.batch !== after.batch || before === after || !after.item.canRevert || !after.source.edit) throw new Error('区块恢复授权已失效，请刷新差异。');
      if (![input.oldStart, input.oldLines, input.newStart, input.newLines].every((value) => Number.isSafeInteger(value) && value >= 0) || input.oldLines + input.newLines === 0) throw new Error('区块行范围无效。');
      /** 保留行尾终止符，使文件末尾的换行状态参与恢复。 */
      const oldLines = before.item.content!.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
      const newLines = after.item.content!.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
      if (input.oldStart + input.oldLines > oldLines.length || input.newStart + input.newLines > newLines.length) throw new Error('区块超出文件范围。');
      /** 替换内容只从已授权的旧版取得，当前版其他行保持原样。 */
      const replacement = oldLines.slice(input.oldStart, input.oldStart + input.oldLines).join('');
      if (replacement === newLines.slice(input.newStart, input.newStart + input.newLines).join('')) throw new Error('此区块没有可恢复的差异。');
      const path = await currentPath(after);
      await currentPath(before, false);
      if (reverting.has(path)) throw new Error('此文件正在恢复区块，请等待完成。');
      reverting.add(path);
      try {
        /** 保存复用源码服务的目录边界、编码、摘要冲突及原子替换规则。 */
        const root = await realpath(after.source.edit.root);
        const relativePath = relative(root, path).split(sep).join('/');
        const workspace = new ProjectSourceWorkspaceService({
          loadProjectRoot: async () => root,
          trashItem: async () => {
            throw new Error('区块恢复不能删除文件。');
          },
        });
        const document = await workspace.readFile('preview', relativePath);
        if (!document.editable || document.content !== after.item.content!.replace(/\r\n?|\n/gu, '\n')) throw new Error('工作区文件已变化或不可编辑，请刷新差异。');
        newLines.splice(input.newStart, input.newLines, replacement);
        await workspace.saveFile({ projectId: 'preview', relativePath, content: newLines.join(''), eol: document.eol, hasBom: document.hasBom, expectedRevision: document.revision }, async () => {
          await currentPath(after);
          await currentPath(before, false);
          await command.markWriteStarted();
        });
        /** 返回新授权与新正文；旧令牌仍由原预览生命周期统一释放。 */
        return await loadPreview(after.request, window);
      } finally {
        reverting.delete(path);
      }
    });
  });

  /** 页内编辑按读取时的授权版本保存，不能将历史副本或任意路径作为目标。 */
  ipcMain.handle('zeus:file-preview:save', (event, request: MainCommandRequest<FilePreviewSaveInput>) => {
    /** 保存始终绑定受信发起窗口。 */
    const window = services.requireWindow(event);
    return services.commandLedger().execute(request, 'desktop.file_preview.save', async (input, command) => {
      /** 写入能力只来自主进程登记的当前正文。 */
      const grant = grants.get(input?.id);
      if (!grant || grant.owner !== window.id || !grant.item.canEditInline || !grant.source.edit) throw new Error('文件编辑授权已失效，请刷新差异。');
      if (typeof input.content !== 'string' || Buffer.byteLength(input.content, 'utf8') > filePreviewLimits.text || input.content.includes('\0')) throw new Error('只支持不超过 2 MiB 的文本正文。');
      /** 新旧正文先通过身份检查，再进入共享写锁。 */
      const path = await currentPath(grant);
      if (reverting.has(path)) throw new Error('此文件正在保存，请等待完成。');
      reverting.add(path);
      try {
        /** 使用源码服务已有的路径、摘要冲突、编码及原子替换规则。 */
        const root = await realpath(grant.source.edit.root);
        const relativePath = relative(root, path).split(sep).join('/');
        const workspace = new ProjectSourceWorkspaceService({
          loadProjectRoot: async () => root,
          trashItem: async () => {
            throw new Error('页内编辑不能删除文件。');
          },
        });
        const document = await workspace.readFile('preview', relativePath);
        if (!document.editable || document.content !== grant.item.content!.replace(/\r\n?|\n/gu, '\n')) throw new Error('文件已变化或不可编辑，请刷新差异。');
        await workspace.saveFile({ projectId: 'preview', relativePath, content: input.content, eol: document.eol, hasBom: document.hasBom, expectedRevision: document.revision }, async () => {
          await currentPath(grant);
          await command.markWriteStarted();
        });
        return await loadPreview(grant.request, window);
      } finally {
        reverting.delete(path);
      }
    });
  });

  ipcMain.handle('zeus:file-preview:release', (event, ids: unknown) => {
    /** 发起操作的受信窗口。 */
    const window = services.requireWindow(event);
    return release(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [], window.id);
  });

  ipcMain.handle('zeus:file-preview:review', async (event, id: string) => {
    /** 后台审阅读取只接受当前窗口持有的有效预览令牌。 */
    const window = services.requireWindow(event);
    /** 正文刷新可能已释放旧令牌，此时没有可补充的审阅信息。 */
    const grant = grants.get(id);
    if (!grant || grant.owner !== window.id) return undefined;
    if (grant.request.kind !== 'resource' || !grant.source.git || grant.request.comparison || grant.item.kind !== 'text') return grant.item.review;
    const path = await currentPath(grant);
    if (!grant.reviewRead) {
      grant.reviewRead = getFileReview(path).then(async (review) => {
        await currentPath(grant);
        grant.item.review = { ...review, location: grant.item.review?.location };
        return grant.item.review;
      });
    }
    return grant.reviewRead;
  });

  ipcMain.handle('zeus:file-preview:blame', async (event, id: string) => {
    /** 归属读取只能使用当前窗口持有的版本令牌。 */
    const window = services.requireWindow(event);
    /** 查不到授权、截断文本和未记录 Git 身份的快照都不能借用其他版本。 */
    const grant = grants.get(id);
    if (!grant || grant.owner !== window.id) throw new Error('预览授权已失效。');
    if (!grant.source.git || grant.item.truncated || (grant.item.encoding !== 'utf-8' && !grant.source.git.ref)) return null;
    /** 读取前后均验证预览文件身份，防止磁盘变更导致归属错行；固定提交 ref 不需落盘历史副本。 */
    const needsDiskPath = !grant.source.git.ref;
    const path = await currentPath(grant, needsDiskPath);
    // 同一授权版本复用已完成的归属读取，避免重复启动 Git。
    if (grant.item.blame !== undefined) return { path: grant.source.git.path, lines: grant.item.blame };
    if (grant.item.blameError) throw new Error(grant.item.blameError);
    /** 复用 Git Core 的跨平台进程管理。 */
    const result = await getFilePreviewBlame(grant.source.git, path);
    await currentPath(grant, needsDiskPath);
    // 校验后缓存到同一授权版本，布局切换不重复读取历史。
    grant.item.blame = result.lines;
    return result;
  });

  /** 图片像素仅由受信窗口提交；不接受任意路径或通过 URL 读取本机文件。 */
  ipcMain.handle('zeus:image-preview:action', async (event, dataUrl: unknown, action: unknown, name: unknown) => {
    /** 对话框归属发起操作的受信窗口。 */
    const window = services.requireWindow(event);
    if ((action !== 'copy' && action !== 'export') || typeof name !== 'string' || !name || name.length > 255) throw new Error('图片操作无效。');
    /** 只接受预览画布输出的 PNG，编码前后均受现有图片大小上限约束。 */
    const prefix = 'data:image/png;base64,';
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix) || dataUrl.length > prefix.length + Math.ceil(filePreviewLimits.image / 3) * 4) throw new Error('图片数据无效或超过大小上限。');
    /** 限制后的像素数据不包含来源路径与预览授权令牌。 */
    const bytes = Buffer.from(dataUrl.slice(prefix.length), 'base64');
    if (bytes.length > filePreviewLimits.image || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('图片数据不是有效的 PNG。');
    /** 剪贴板使用系统图片格式，不能把图片地址作为文字复制。 */
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) throw new Error('图片无法解码。');
    if (action === 'copy') clipboard.writeImage(image);
    else {
      /** 只有用户选定的目标才允许写入，取消保存不产生文件。 */
      const result = await dialog.showSaveDialog(activeSystemWindow(window), { defaultPath: `${basename(name, '.png')}.png`, filters: [{ name: 'PNG', extensions: ['png'] }] });
      if (!result.canceled && result.filePath) await writeFile(result.filePath, bytes);
    }
  });

  /** 目录定位只接受现有预览授权及其文件的相对父目录。 */
  ipcMain.handle('zeus:file-preview:action', async (event, id: string, action: 'quick-look' | 'open' | 'reveal' | 'export' | 'edit' | 'reveal-directory', directoryPath?: unknown) => {
    /** 发起操作的受信窗口。 */
    const window = services.requireWindow(event);
    /** 读取期间切换焦点不改变原来发起操作的预览窗口。 */
    const previewWindow = activeSystemWindow(window);
    /** 当前窗口持有的资源授权。 */
    const grant = grants.get(id);
    if (!grant || grant.owner !== window.id) throw new Error('预览授权已失效。');
    if (action === 'edit' || action === 'reveal-directory') {
      if (!grant.source.edit || (action === 'edit' && !grant.item.canEdit)) throw new Error('此文件没有可编辑的工作区版本。');
      /** 主进程接收完整的相对父目录，拒绝同级目录及路径前缀误匹配。 */
      const folder = action === 'reveal-directory' && typeof directoryPath === 'string' ? directoryPath : undefined;
      if (action === 'reveal-directory' && (!folder || !grant.item.workspaceRelativePath?.startsWith(`${folder}/`))) throw new Error('此目录不属于当前文件路径。');
      /** 工作区授权根与目标文件使用同一次解析。 */
      const root = await realpath(grant.source.edit.root);
      /** 编辑和定位都使用仍在原工作区内的当前文件。 */
      const path = await authorizedPath({ ...grant.source.edit, root, name: grant.item.name, label: grant.item.label });
      await services.openSource(window, { root, path, directoryPath: folder }, grant.request);
      return;
    }
    /** 本次读取的准确文件路径。 */
    const path = await currentPath(grant);
    if (action === 'quick-look') {
      if (process.platform !== 'darwin') throw new Error('当前系统不支持快速预览，请选择打开文件。');
      quickLooks.set(previewWindow.id, { id, owner: window.id, window: previewWindow });
      previewWindow.previewFile(path, grant.item.name);
    } else if (action === 'reveal') shell.showItemInFolder(path);
    else if (action === 'open') {
      /** 本次操作的可见错误。 */
      const error = await shell.openPath(path);
      if (error) throw new Error(error);
    } else if (action === 'export') {
      /** 用户操作的实际结果。 */
      const result = await dialog.showSaveDialog(previewWindow, { defaultPath: basename(grant.item.name), title: '导出此版本文件' });
      if (!result.canceled && result.filePath) await copyFile(path, result.filePath);
    } else throw new Error('文件预览操作无效。');
  });
}

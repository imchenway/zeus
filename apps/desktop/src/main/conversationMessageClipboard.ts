import { execFile } from 'node:child_process';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, realpath, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { finished } from 'node:stream/promises';
import type { NativeTaskClipboardReader } from './taskClipboard.js';

/** 正文和文件均为系统格式；此标记只用于识别 Zeus 写入的有序文件列表。 */
const messageFormat = 'org.hypha.zeus.conversation-message';
const execute = promisify(execFile);
export type ClipboardMessage = { text: string; paths: string[] };
let exportDirectory: Promise<string> | undefined;

/** 目录引用只随本机明确复制的文件列表恢复。 */
function signature(paths: readonly string[], secret: string): Buffer {
  return createHmac('sha256', secret).update(messageFormat).update('\0').update(JSON.stringify(paths)).digest();
}

export async function readCopiedConversationMessage(reader: NativeTaskClipboardReader, secret: string, readFileReferences?: () => Promise<string[]>, expectedFiles?: readonly string[]): Promise<ClipboardMessage | null> {
  const tag = reader.readBuffer(messageFormat).subarray(0, 32);
  if (tag.length !== 32) return null;
  const text = reader.readText();
  const references = await readFileReferences?.();
  if (!references?.length) return null;
  const paths = references.map((path) => (path.startsWith('file://') ? fileURLToPath(path) : path));
  if (!timingSafeEqual(tag, signature(paths, secret))) return null;
  // 页面事件有时只暴露部分文件；用它校对本次粘贴，完整列表始终取自系统。
  if (expectedFiles && !expectedFiles.every((file) => paths.some((path) => file === path || file === basename(path)))) return null;
  return { text, paths };
}

/** Finder 每个文件占一个条目，首条同时提供整条消息的文本格式。 */
const writeMacPasteboard = `ObjC.import('AppKit');
const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
const message = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding)));
const items = $.NSMutableArray.alloc.init;
for (const path of message.paths) {
  const item = $.NSPasteboardItem.alloc.init;
  if (!item.setStringForType($.NSURL.fileURLWithPath(path).absoluteString, 'public.file-url')) throw Error('file-url');
  if (items.count === 0) {
    if (!item.setStringForType(message.text, 'public.utf8-plain-text')) throw Error('text');
    const data = $.NSData.alloc.initWithBase64EncodedStringOptions(message.record, 0);
    if (!item.setDataForType(data, message.format)) throw Error('message');
  }
  items.addObject(item);
}
const board = $.NSPasteboard.generalPasteboard;
board.clearContents;
if (!board.writeObjects(items)) throw Error('pasteboard');`;

/** 同一来源复用私有临时目录中的原名副本；原子替换，避免重复复制积累大文件。 */
async function namedClipboardFile(source: { path: string; name: string }): Promise<string> {
  try {
    const info = await stat(source.path);
    if (!info.isFile() && !info.isDirectory()) throw new Error();
    await access(source.path, constants.R_OK);
    if (info.isDirectory() || source.name === basename(source.path)) return source.path;
    let name =
      basename(source.name)
        .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
        .replace(/[. ]+$/u, '') || basename(source.path);
    const extension = extname(source.path);
    if (extension && !name.toLowerCase().endsWith(extension.toLowerCase())) name += extension;
    if (name === basename(source.path)) return source.path;
    exportDirectory ??= mkdtemp(join(tmpdir(), 'zeus-clipboard-')).catch((error) => {
      exportDirectory = undefined;
      throw error;
    });
    const parent = join(await exportDirectory, createHash('sha256').update(source.path).digest('hex'));
    await mkdir(parent, { mode: 0o700, recursive: true });
    const file = join(parent, name);
    const staging = join(parent, randomUUID());
    try {
      await copyFile(source.path, staging, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      await rename(staging, file);
    } finally {
      await rm(staging, { force: true });
    }
    return await realpath(file);
  } catch {
    throw new Error(`无法复制附件「${source.name}」，请检查文件是否仍可读取。`);
  }
}

/** 先准备整批附件，再一次发布系统文件、正文和同批身份。 */
export async function writeConversationMessageClipboard(text: string, sources: { path: string; name: string }[], secret: string, windowsHelper: string): Promise<void> {
  if (process.platform !== 'darwin' && process.platform !== 'win32') throw new Error('当前平台不支持复制消息附件。');
  const paths: string[] = [];
  for (const source of sources) paths.push(await namedClipboardFile(source));
  const record = signature(paths, secret).toString('base64');
  const mac = process.platform === 'darwin';
  const operation = execute(mac ? '/usr/bin/osascript' : windowsHelper, mac ? ['-l', 'JavaScript', '-e', writeMacPasteboard] : ['--write-clipboard-message'], { timeout: 10_000, windowsHide: true });
  // 正文和路径只走标准输入，不进入进程参数或系统命令日志。
  const input = operation.child.stdin!;
  const sent = finished(input);
  input.end(JSON.stringify({ text, paths, record, format: messageFormat }));
  await Promise.all([operation, sent]).catch(() => {
    throw new Error('系统剪贴板写入失败，请重试。');
  });
}

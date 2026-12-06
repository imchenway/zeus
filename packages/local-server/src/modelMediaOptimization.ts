import { businessProcessEnvironment, expandCliSearchPath, findExecutable, type AgentImageInput } from '@zeus/ai-runtime';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';

const executeFile = promisify(execFile);

/** 超过 4 MiB 的视频在入库托管目录时统一压缩为均衡版单份 MP4，回放、预览与模型共用。 */
const INGEST_VIDEO_OPTIMIZE_MIN_BYTES = 4 * 1024 * 1024;
/** 模型投递侧兜底阈值：仅当视频仍超过 8 MiB（如历史老文件、超长录屏或项目引用文件）时再生成轻量模型副本。 */
const MODEL_VIDEO_FALLBACK_MIN_BYTES = 8 * 1024 * 1024;
/** 超过 1 MiB 的静态图片在入库与模型投递兜底时按长边与质量压缩，减少高清截图体积。 */
const MODEL_IMAGE_OPTIMIZE_MIN_BYTES = 1 * 1024 * 1024;
/** 超过 128 KiB 的系统工具截图（浏览器/桌面/MCP）在热投影阶段同像素转 JPEG，避免大 PNG 多轮重传。 */
const MODEL_TOOL_IMAGE_OPTIMIZE_MIN_BYTES = 128 * 1024;
/** 视频最长边像素上限，保证桌面 UI 文字可辨认。 */
const MODEL_VIDEO_MAX_EDGE_PX = 1280;
/** 入库单份视频帧率，兼顾界面回放流畅度与存储体积。 */
const INGEST_VIDEO_FPS = 15;
/** 入库单份视频 H.264 质量参数，数值越小越清晰。 */
const INGEST_VIDEO_CRF = 26;
/** 模型兜底视频副本帧率，高于多模态默认 1fps 采样以保留界面跳动与闪烁细节。 */
const MODEL_VIDEO_FPS = 4;
/** 模型兜底视频 H.264 视觉质量参数，数值越小越清晰。 */
const MODEL_VIDEO_CRF = 28;
/** 模型图片副本最长边像素上限。 */
const MODEL_IMAGE_MAX_EDGE_PX = 1920;
/** 模型图片 JPEG 压缩质量（0–100）。 */
const MODEL_IMAGE_JPEG_QUALITY = 82;
/** 单次视频转码超时（毫秒），超时后安全回退原文件。 */
const MODEL_VIDEO_TRANSCODE_TIMEOUT_MS = 30_000;
/** 单次图片压缩超时（毫秒），超时后安全回退原图。 */
const MODEL_IMAGE_TRANSCODE_TIMEOUT_MS = 10_000;
/** 视频缓存参数版本标记，编码参数调整后自动生成新副本。 */
const MODEL_VIDEO_CACHE_PROFILE = '1280p-4fps-crf28';
/** 图片缓存参数版本标记，编码参数调整后自动生成新副本。 */
const MODEL_IMAGE_CACHE_PROFILE = '1920px-jpg-q82';
/** 受管附件根目录下的轻量副本子目录，始终处于既有沙箱可读范围内。 */
const MODEL_MEDIA_CACHE_DIR = '.model-media';

const managedAttachmentDirectoryNames = new Set(['conversation-attachments', 'task-attachments']);
const supportedVideoExtensions = new Set(['.mov', '.mp4', '.m4v', '.mkv', '.webm', '.avi', '.mpeg', '.mpg']);
/** 跳过 image/gif，避免把动图压缩成单帧静态图。 */
const optimizableStaticImageMimes = new Set(['image/png', 'image/jpeg', 'image/tiff', 'image/bmp', 'image/heic', 'image/heif', 'image/webp']);
const optimizableStaticImageExtensions = new Set(['.png', '.jpg', '.jpeg', '.tif', '.tiff', '.bmp', '.heic', '.heif', '.webp']);
/** 工具截图同像素转 JPEG 时跳过已压缩 JPEG 与 GIF，只处理无损或未压静态格式。 */
const toolImageMimeExtensions: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/tiff': '.tif',
  'image/bmp': '.bmp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/webp': '.webp',
};

/** 同路径并发投递共用一次转码，避免重复启动编码进程。 */
const inFlightMediaOptimizations = new Map<string, Promise<string>>();

/** 优先从源文件路径向上归位所属受管附件目录，找不到时再回退已授权根目录，避免对话缓存误落入任务附件目录。 */
export function resolveModelMediaCacheRoot(allowedRoots: readonly string[], sourcePath?: string): string | null {
  if (sourcePath) {
    let current = dirname(sourcePath);
    for (let depth = 0; depth < 5; depth += 1) {
      if (managedAttachmentDirectoryNames.has(basename(current))) return current;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return allowedRoots.find((root) => managedAttachmentDirectoryNames.has(basename(root))) ?? null;
}

function isVideoAttachment(mime: string, filePath: string): boolean {
  const normalizedMime = mime.trim().toLowerCase();
  if (normalizedMime.startsWith('video/')) return true;
  return supportedVideoExtensions.has(extname(filePath).toLowerCase());
}

function isOptimizableStaticImage(mime: string, filePath: string): boolean {
  const normalizedMime = mime.trim().toLowerCase();
  const extension = extname(filePath).toLowerCase();
  if (normalizedMime === 'image/gif' || extension === '.gif') return false;
  if (optimizableStaticImageMimes.has(normalizedMime)) return true;
  if (!normalizedMime || normalizedMime === 'image/*') return optimizableStaticImageExtensions.has(extension);
  return false;
}

function mediaToolEnvironment(): NodeJS.ProcessEnv {
  return businessProcessEnvironment({ ...process.env, PATH: expandCliSearchPath() });
}

/** 流式计算源文件 SHA-256，避免将数十 MiB 录屏一次性读入内存。 */
function hashFileSha256(filePath: string): Promise<string> {
  return new Promise((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectHash);
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}

async function runMediaCommand(command: string, args: string[], timeoutMs: number, env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    await executeFile(command, args, {
      env,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

async function readSipsMaxEdge(sourcePath: string, env: NodeJS.ProcessEnv): Promise<number | null> {
  try {
    const { stdout } = await executeFile('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', sourcePath], {
      env,
      encoding: 'utf8',
      timeout: 3_000,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024,
    });
    const width = Number(/pixelWidth:\s*(\d+)/u.exec(stdout)?.[1] ?? 0);
    const height = Number(/pixelHeight:\s*(\d+)/u.exec(stdout)?.[1] ?? 0);
    return width > 0 && height > 0 ? Math.max(width, height) : null;
  } catch {
    return null;
  }
}

async function transcodeStaticImageToJpeg(sourcePath: string, outputPath: string, env: NodeJS.ProcessEnv, preserveDimensions = false): Promise<boolean> {
  if (process.platform === 'darwin') {
    const maxEdge = preserveDimensions ? null : await readSipsMaxEdge(sourcePath, env);
    const args = [...(maxEdge !== null && maxEdge > MODEL_IMAGE_MAX_EDGE_PX ? ['-Z', String(MODEL_IMAGE_MAX_EDGE_PX)] : []), '-s', 'format', 'jpeg', '-s', 'formatOptions', String(MODEL_IMAGE_JPEG_QUALITY), sourcePath, '--out', outputPath];
    return runMediaCommand('/usr/bin/sips', args, MODEL_IMAGE_TRANSCODE_TIMEOUT_MS, env);
  }
  const ffmpegPath = findExecutable('ffmpeg', env);
  if (!ffmpegPath) return false;
  return runMediaCommand(
    ffmpegPath,
    [
      '-nostdin',
      '-y',
      '-loglevel',
      'error',
      '-nostats',
      '-i',
      sourcePath,
      ...(preserveDimensions ? [] : ['-vf', `scale=w='min(${MODEL_IMAGE_MAX_EDGE_PX},iw)':h='min(${MODEL_IMAGE_MAX_EDGE_PX},ih)':force_original_aspect_ratio=decrease`]),
      '-frames:v',
      '1',
      '-q:v',
      '4',
      outputPath,
    ],
    MODEL_IMAGE_TRANSCODE_TIMEOUT_MS,
    env,
  );
}

/** 按内容哈希在受管附件目录内生成并原子落盘轻量媒体副本，并发调用共用同一次转码。 */
async function materializeCachedModelMedia(input: {
  sourcePath: string;
  sourceSize: number;
  cacheRoot: string;
  profile: string;
  extension: '.mp4' | '.jpg';
  produce: (tmpPath: string, env: NodeJS.ProcessEnv) => Promise<boolean>;
}): Promise<string> {
  let digest: string;
  try {
    digest = await hashFileSha256(input.sourcePath);
  } catch {
    return input.sourcePath;
  }
  const cacheDirectory = join(input.cacheRoot, MODEL_MEDIA_CACHE_DIR);
  const cacheKey = createHash('sha256').update(`${input.profile}:${digest}`).digest('hex').slice(0, 24);
  // ponytail: 受管附件目录内按内容哈希缓存轻量副本，暂不做后台 GC，磁盘明显增长时再接入附件清理周期。
  const targetPath = join(cacheDirectory, `${cacheKey}-model${input.extension}`);
  try {
    const cached = await stat(targetPath);
    if (cached.isFile() && cached.size > 0 && cached.size < input.sourceSize) return targetPath;
  } catch {
    // 缓存未命中时继续生成副本。
  }
  const existing = inFlightMediaOptimizations.get(targetPath);
  if (existing) return existing;

  const operation = (async (): Promise<string> => {
    const tmpPath = join(cacheDirectory, `${cacheKey}.${randomUUID()}.tmp${input.extension}`);
    try {
      await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
      const converted = await input.produce(tmpPath, mediaToolEnvironment());
      if (!converted) return input.sourcePath;
      const produced = await stat(tmpPath);
      if (!produced.isFile() || produced.size <= 0 || produced.size >= input.sourceSize) return input.sourcePath;
      await chmod(tmpPath, 0o600).catch(() => undefined);
      await rename(tmpPath, targetPath);
      return targetPath;
    } catch {
      return input.sourcePath;
    } finally {
      await unlink(tmpPath).catch(() => undefined);
    }
  })();

  inFlightMediaOptimizations.set(targetPath, operation);
  try {
    return await operation;
  } finally {
    inFlightMediaOptimizations.delete(targetPath);
  }
}

function replaceMediaFileExtension(fileName: string, extension: '.mp4' | '.jpg'): string {
  const currentExtension = extname(fileName);
  const stem = currentExtension ? fileName.slice(0, -currentExtension.length) : fileName;
  return `${stem || 'attachment'}${extension}`;
}

function inferTempMediaExtension(fileName: string, mime: string): string {
  const currentExtension = extname(fileName).toLowerCase();
  if (currentExtension && currentExtension.length <= 16) return currentExtension;
  const normalizedMime = mime.trim().toLowerCase();
  if (normalizedMime === 'image/jpeg') return '.jpg';
  if (normalizedMime in toolImageMimeExtensions) return toolImageMimeExtensions[normalizedMime]!;
  if (normalizedMime === 'video/quicktime') return '.mov';
  if (normalizedMime === 'video/webm') return '.webm';
  if (normalizedMime.startsWith('video/')) return '.mp4';
  return '.bin';
}

async function transcodeVideoToMp4(sourcePath: string, outputPath: string, options: { fps: number; crf: number }, env: NodeJS.ProcessEnv): Promise<boolean> {
  const ffmpegPath = findExecutable('ffmpeg', env);
  let converted = false;
  if (ffmpegPath) {
    converted = await runMediaCommand(
      ffmpegPath,
      [
        '-nostdin',
        '-y',
        '-loglevel',
        'error',
        '-nostats',
        '-i',
        sourcePath,
        '-vf',
        `scale=w='min(${MODEL_VIDEO_MAX_EDGE_PX},iw)':h='min(${MODEL_VIDEO_MAX_EDGE_PX},ih)':force_original_aspect_ratio=decrease,scale=w='max(2,trunc(iw/2)*2)':h='max(2,trunc(ih/2)*2)'`,
        '-r',
        String(options.fps),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        String(options.crf),
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-c:a',
        'aac',
        '-b:a',
        '32k',
        '-ac',
        '1',
        outputPath,
      ],
      MODEL_VIDEO_TRANSCODE_TIMEOUT_MS,
      env,
    );
  }
  if (!converted && process.platform === 'darwin') {
    converted = await runMediaCommand('/usr/bin/avconvert', ['--source', sourcePath, '--preset', 'Preset1280x720', '--output', outputPath, '--replace'], MODEL_VIDEO_TRANSCODE_TIMEOUT_MS, env);
  }
  return converted;
}

export interface IngestedMediaFileResult {
  optimized: boolean;
  outputPath: string;
  fileName: string;
  mime: string;
  size: number;
  extension: string;
}

export interface IngestedMediaBufferResult {
  optimized: boolean;
  bytes: Buffer;
  fileName: string;
  mime: string;
}

function resolveIngestedMediaTarget(mime: string, fileName: string, size: number): { kind: 'video' | 'image'; extension: '.mp4' | '.jpg'; mime: string } | null {
  if (size > INGEST_VIDEO_OPTIMIZE_MIN_BYTES && isVideoAttachment(mime, fileName)) {
    return { kind: 'video', extension: '.mp4', mime: 'video/mp4' };
  }
  if (size > MODEL_IMAGE_OPTIMIZE_MIN_BYTES && isOptimizableStaticImage(mime, fileName)) {
    return { kind: 'image', extension: '.jpg', mime: 'image/jpeg' };
  }
  return null;
}

/**
 * 附件进入 Zeus 托管目录时统一压缩大视频（> 4 MiB → 1280p/15fps MP4）与静态大图（> 1 MiB 非 GIF → 1920px JPEG），
 * 使界面预览、回放与模型共用唯一紧凑副本；压缩失败、超时或体积未缩小时安全回退原文件。
 * 产物默认落在源文件同目录，保证后续原子硬链接发布不跨文件系统。
 */
export async function optimizeIngestedMediaFile(input: { sourcePath: string; fileName: string; mime: string; size: number; outputDirectory?: string }): Promise<IngestedMediaFileResult> {
  const fallback: IngestedMediaFileResult = {
    optimized: false,
    outputPath: input.sourcePath,
    fileName: input.fileName,
    mime: input.mime,
    size: input.size,
    extension: extname(input.fileName),
  };
  const target = resolveIngestedMediaTarget(input.mime, input.fileName, input.size);
  if (!target) return fallback;

  const outputPath = join(input.outputDirectory ?? dirname(input.sourcePath), `.zeus-ingest-${randomUUID()}${target.extension}`);
  try {
    const env = mediaToolEnvironment();
    const converted = target.kind === 'video' ? await transcodeVideoToMp4(input.sourcePath, outputPath, { fps: INGEST_VIDEO_FPS, crf: INGEST_VIDEO_CRF }, env) : await transcodeStaticImageToJpeg(input.sourcePath, outputPath, env);
    if (!converted) {
      await unlink(outputPath).catch(() => undefined);
      return fallback;
    }
    const produced = await stat(outputPath);
    if (!produced.isFile() || produced.size <= 0 || produced.size >= input.size) {
      await unlink(outputPath).catch(() => undefined);
      return fallback;
    }
    await chmod(outputPath, 0o600).catch(() => undefined);
    return {
      optimized: true,
      outputPath,
      fileName: replaceMediaFileExtension(input.fileName, target.extension),
      mime: target.mime,
      size: produced.size,
      extension: target.extension,
    };
  } catch {
    await unlink(outputPath).catch(() => undefined);
    return fallback;
  }
}

/**
 * 为内存字节载荷（剪贴板截图、拖放二进制、Telegram 远程下载）执行与磁盘入库一致的媒体压缩。
 * 未超过阈值或非目标媒体类型直接零拷贝返回，不产生磁盘 I/O。
 */
export async function optimizeIngestedMediaBuffer(input: { bytes: Buffer; fileName: string; mime: string }): Promise<IngestedMediaBufferResult> {
  const fallback: IngestedMediaBufferResult = { optimized: false, bytes: input.bytes, fileName: input.fileName, mime: input.mime };
  if (!resolveIngestedMediaTarget(input.mime, input.fileName, input.bytes.byteLength)) return fallback;

  const sourceExt = inferTempMediaExtension(input.fileName, input.mime);
  const inputPath = join(tmpdir(), `zeus-ingest-in-${randomUUID()}${sourceExt}`);
  let producedPath: string | null = null;
  try {
    await writeFile(inputPath, input.bytes, { mode: 0o600 });
    const result = await optimizeIngestedMediaFile({
      sourcePath: inputPath,
      fileName: input.fileName,
      mime: input.mime,
      size: input.bytes.byteLength,
      outputDirectory: tmpdir(),
    });
    if (!result.optimized) return fallback;
    producedPath = result.outputPath;
    const optimizedBytes = await readFile(result.outputPath);
    if (optimizedBytes.byteLength <= 0 || optimizedBytes.byteLength >= input.bytes.byteLength) return fallback;
    return { optimized: true, bytes: optimizedBytes, fileName: result.fileName, mime: result.mime };
  } catch {
    return fallback;
  } finally {
    await Promise.allSettled([unlink(inputPath), ...(producedPath ? [unlink(producedPath)] : [])]);
  }
}

/**
 * 为仍超过 8 MiB 的大视频（如历史未压缩录屏、超长视频或项目引用文件）生成仅用于模型投递的轻量 MP4 副本，不修改源文件。
 * 优先使用 ffmpeg，macOS 下自动回退系统自带 avconvert；失败或体积未缩小则回退原路径。
 */
export async function optimizeModelVideoPath(input: { sourcePath: string; mime: string; size: number; cacheRoot: string | null }): Promise<string> {
  if (!input.cacheRoot || input.size <= MODEL_VIDEO_FALLBACK_MIN_BYTES || !isVideoAttachment(input.mime, input.sourcePath)) {
    return input.sourcePath;
  }
  return materializeCachedModelMedia({
    sourcePath: input.sourcePath,
    sourceSize: input.size,
    cacheRoot: input.cacheRoot,
    profile: MODEL_VIDEO_CACHE_PROFILE,
    extension: '.mp4',
    produce: (tmpPath, env) => transcodeVideoToMp4(input.sourcePath, tmpPath, { fps: MODEL_VIDEO_FPS, crf: MODEL_VIDEO_CRF }, env),
  });
}

/**
 * 为通过本地路径投递模型（如 Codex localImage）的大尺寸静态图片生成缓存轻量 JPEG 路径，不修改磁盘原图。
 * 仅当压缩后字节明确更小时返回副本路径，否则安全回退原路径。
 */
export async function optimizeModelImagePath(input: { sourcePath: string; mimeType?: string; size: number; cacheRoot: string | null }): Promise<string> {
  if (!input.cacheRoot || input.size <= MODEL_IMAGE_OPTIMIZE_MIN_BYTES || !isOptimizableStaticImage(input.mimeType ?? '', input.sourcePath)) {
    return input.sourcePath;
  }
  return materializeCachedModelMedia({
    sourcePath: input.sourcePath,
    sourceSize: input.size,
    cacheRoot: input.cacheRoot,
    profile: MODEL_IMAGE_CACHE_PROFILE,
    extension: '.jpg',
    produce: (tmpPath, env) => transcodeStaticImageToJpeg(input.sourcePath, tmpPath, env),
  });
}

/**
 * 为超过阈值的大尺寸静态图片生成内存中的轻量 JPEG 载荷，不修改磁盘原图。
 * 仅当压缩后字节明确更小时采用，否则原样返回原图字节。
 */
export async function optimizeModelImageInput(input: { sourcePath: string; mimeType: string; size: number }): Promise<AgentImageInput> {
  if (input.size <= MODEL_IMAGE_OPTIMIZE_MIN_BYTES || !isOptimizableStaticImage(input.mimeType, input.sourcePath)) {
    return { data: (await readFile(input.sourcePath)).toString('base64'), mimeType: input.mimeType };
  }
  const tmpPath = join(tmpdir(), `zeus-model-img-${randomUUID()}.jpg`);
  try {
    if (await transcodeStaticImageToJpeg(input.sourcePath, tmpPath, mediaToolEnvironment())) {
      const optimized = await readFile(tmpPath);
      if (optimized.byteLength > 0 && optimized.byteLength < input.size) {
        return { data: optimized.toString('base64'), mimeType: 'image/jpeg' };
      }
    }
  } catch {
    // 压缩失败时回退原图，不阻断消息发送。
  } finally {
    await unlink(tmpPath).catch(() => undefined);
  }
  return { data: (await readFile(input.sourcePath)).toString('base64'), mimeType: input.mimeType };
}

/**
 * 为工具截图热投影生成保持原始像素宽高的轻量 JPEG 载荷，确保桌面像素坐标不发生偏移。
 * 仅处理超过 128 KiB 的非 GIF/非 JPEG 静态图片，且仅在字节明确变小时采用，失败安全回退原图。
 */
export async function optimizeModelToolImageBytes(input: { bytes: Buffer; mimeType: string }): Promise<{ bytes: Buffer; mimeType: string }> {
  const normalizedMime = input.mimeType.trim().toLowerCase();
  const sourceExt = toolImageMimeExtensions[normalizedMime];
  if (!sourceExt || input.bytes.byteLength <= MODEL_TOOL_IMAGE_OPTIMIZE_MIN_BYTES) {
    return input;
  }
  const token = randomUUID();
  const inputPath = join(tmpdir(), `zeus-tool-img-in-${token}${sourceExt}`);
  const outputPath = join(tmpdir(), `zeus-tool-img-out-${token}.jpg`);
  try {
    await writeFile(inputPath, input.bytes, { mode: 0o600 });
    if (await transcodeStaticImageToJpeg(inputPath, outputPath, mediaToolEnvironment(), true)) {
      const optimized = await readFile(outputPath);
      if (optimized.byteLength > 0 && optimized.byteLength < input.bytes.byteLength) {
        return { bytes: optimized, mimeType: 'image/jpeg' };
      }
    }
  } catch {
    // 压缩失败时回退原图，不阻断工具返回。
  } finally {
    await Promise.allSettled([unlink(inputPath), unlink(outputPath)]);
  }
  return input;
}

import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expandCliSearchPath } from '@zeus/ai-runtime';
import { toolPathInside } from './conversationToolPolicy.js';
import type { WorktreeReadScope } from './worktreeReadScope.js';

/** 使用参数数组执行搜索，用户的表达式和路径不能成为命令选项。 */
const execFileAsync = promisify(execFile);
/** 搜索收集阶段也有界，避免先抓取数 MiB 再裁剪给模型。 */
const maximumSearchBytes = 64 * 1024;

/** 搜索先定位文件；需要内容时显式展开，执行错误不能伪装成没有匹配。 */
export async function searchPiWorkspace(input: { cwd: string; path: string; mirrors?: WorktreeReadScope['mirrors']; tool: 'grep' | 'find'; args: Record<string, unknown>; signal?: AbortSignal }): Promise<string> {
  if (typeof input.args.pattern !== 'string') throw new Error('搜索内容必须是字符串。');
  /** 默认仅列文件名，减少搜索阶段不必要的正文。 */
  const mode = input.args.outputMode ?? 'files';
  if (mode !== 'files' && mode !== 'content') throw new Error('搜索输出方式只能是 files 或 content。');
  if (input.args.glob !== undefined && typeof input.args.glob !== 'string') throw new Error('文件筛选必须是字符串。');
  /** 内容模式按每个文件限制命中数，返回说明明确该范围。 */
  const limit = input.args.limit ?? 50;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error('每文件匹配上限必须是 1 到 200 的整数。');
  const filters = input.tool === 'find' ? ['--glob', input.args.pattern] : ['--hidden', '--glob', '!.git', ...(input.args.glob ? ['--glob', input.args.glob] : [])];
  const args =
    input.tool === 'find'
      ? ['--files', ...filters]
      : [...filters, '--color=never', ...(mode === 'files' ? ['--files-with-matches'] : ['--line-number', '--with-filename', `--max-count=${limit}`, '--max-columns=300', '--max-columns-preview']), '--regexp', input.args.pattern];
  const timeout = AbortSignal.timeout(30_000);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const env = { ...process.env, PATH: expandCliSearchPath() };
  let truncated = false;
  async function run(cwd: string, flags: string[], paths: string[], maxBuffer = maximumSearchBytes): Promise<string> {
    try {
      return (await execFileAsync('rg', ['--no-config', '--no-follow', ...flags, '--', ...paths], { cwd, maxBuffer, signal, env })).stdout;
    } catch (error) {
      const failure = error as { code?: unknown; stdout?: unknown; message?: unknown };
      if (failure.code === 1) return '';
      if (failure.code === 'ENOENT') throw new Error('本机没有找到 ripgrep（rg），Zeus 的内容搜索无法执行；请在终端执行 brew install ripgrep 后重试。');
      if (failure.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || failure.message !== 'stdout maxBuffer length exceeded' || typeof failure.stdout !== 'string') throw error;
      truncated = true;
      return failure.stdout;
    }
  }

  // 来源目录与工作树的相对布局相同，直接搜索物理目标仍返回工作树相对路径。
  const mirrors = input.mirrors ?? [];
  const direct = mirrors.find((mirror) => toolPathInside(input.path, mirror.sourcePath));
  const cwd = direct && (await realpath(direct.path).catch(() => null)) === direct.sourcePath ? resolve(direct.sourcePath, relative(direct.path, input.cwd)) : input.cwd;
  let output = await run(cwd, args, [relative(cwd, input.path) || '.']);
  const children = toolPathInside(input.path, input.cwd) ? mirrors.filter((mirror) => toolPathInside(mirror.path, input.path)) : [];
  if (children.length && !truncated) {
    const sourceCwd = resolve(children[0]!.sourcePath, relative(children[0]!.path, input.cwd));
    const operands: string[] = [];
    const files = new Set<string>();
    for (const mirror of children) {
      signal.throwIfAborted();
      const name = relative(input.cwd, mirror.path);
      if (resolve(sourceCwd, name) !== mirror.sourcePath || (await realpath(mirror.path).catch(() => null)) !== mirror.sourcePath) continue;
      if ((await stat(mirror.sourcePath)).isDirectory()) operands.push(name);
      else files.add(name);
    }
    // rg 对显式文件参数跳过 glob 和忽略规则；先在其父目录限深选出实际匹配的文件。
    if (files.size) {
      const parents = [...new Set(Array.from(files, (file) => dirname(file)))];
      const entries = await run(sourceCwd, ['--files', '--null', '--max-depth', '1', ...filters], parents);
      for (const entry of entries.split('\0').slice(0, -1)) {
        const name = relative(sourceCwd, resolve(sourceCwd, entry));
        if (files.has(name)) operands.push(name);
      }
    }
    if (operands.length) {
      const remaining = maximumSearchBytes - Buffer.byteLength(output);
      if (remaining > 0) output += await run(sourceCwd, args, operands, remaining);
      else truncated = true;
    }
  }
  if (truncated) output = `[搜索输出达到 64 KiB 收集上限，结果不完整；分页仅能读取已收集部分。请缩小 path、glob 或搜索表达式。]\n${output}`;
  /** 正文模式说明逐文件限额与长行预览，避免把截断结果当作全部命中。 */
  const note = input.tool === 'grep' && mode === 'content' ? `[每文件最多 ${limit} 条匹配；长行只展示 300 列预览。]\n` : '';
  return output.trim() ? `${note}${output.trim()}` : '没有匹配结果。';
}

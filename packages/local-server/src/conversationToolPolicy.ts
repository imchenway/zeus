import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { ConversationPermissionMode } from '@zeus/storage';

/** 后续输入只能沿用更严格的权限；相同目录边界下人工审批比自动审批更严格。 */
export function restrictToolPermission(permission: ConversationPermissionMode, ceiling: ConversationPermissionMode): ConversationPermissionMode {
  const order: ConversationPermissionMode[] = ['read-only', 'auto', 'auto-review', 'full-access'];
  return order.indexOf(permission) <= order.indexOf(ceiling) ? permission : ceiling;
}

/** 文件与命令共用的隔离等级。 */
export function toolSandboxMode(permission: ConversationPermissionMode): 'read-only' | 'workspace-write' | 'danger-full-access' {
  return permission === 'read-only' ? 'read-only' : permission === 'full-access' ? 'danger-full-access' : 'workspace-write';
}

/** 系统命令、动态库及开发工具的只读目录；文件工具与进程采用同一清单。 */
const systemReadableRoots = [
  '/bin',
  '/sbin',
  '/usr/bin',
  '/usr/sbin',
  '/usr/lib',
  '/usr/share',
  '/usr/local',
  '/opt/homebrew',
  '/Library/Apple',
  '/Library/Developer',
  '/System/Library',
  '/System/Volumes/Preboot',
  '/private/etc',
  '/private/var/db/timezone',
  '/private/var/db/DarwinDirectory/local/recordStore.data',
  '/dev',
];

/** 使用系统隔离组件，明确收紧系统默认规则，不能隐式放开整个临时目录。 */
export function conversationSandboxProfile(input: {
  cwd: string;
  scratchDirectory: string;
  permission: ConversationPermissionMode;
  readableRoots: readonly string[];
  writableRoots: readonly string[];
  worktreeReadRoots?: readonly string[];
}): string {
  const readable = [...new Set([...systemReadableRoots, input.cwd, input.scratchDirectory, ...input.readableRoots].map(canonicalToolPath).concat(input.worktreeReadRoots ?? []))];
  /** 写权限只覆盖临时目录和服务端冻结的项目目录。 */
  const writable = [canonicalToolPath(input.scratchDirectory), ...(input.permission === 'read-only' ? [] : [...new Set((input.writableRoots.length ? input.writableRoots : [input.cwd]).map(canonicalToolPath))])];
  // 动态加载器需要根目录本身的读取权限；仅限目录本身，不授权其后代。
  const readFilters = ['(literal "/")', ...readable.map((path) => `(subpath ${JSON.stringify(path)})`)];
  const writeFilters = [...writable.map((path) => `(subpath ${JSON.stringify(path)})`), '(literal "/dev/null")', '(literal "/dev/tty")', '(literal "/dev/ptmx")', '(regex #"^/dev/ttys[0-9]+$")'];
  return [
    '(version 1)(deny default)(import "system.sb")',
    '(allow process-fork process-exec sysctl-read)(allow signal (target same-sandbox))',
    '(allow file-read-metadata)(allow pseudo-tty)(allow file-ioctl (subpath "/dev"))',
    `(allow file-read* file-map-executable ${readFilters.join(' ')})`,
    `(allow file-write* ${writeFilters.join(' ')})`,
    `(deny file-read-data (require-all ${readFilters.map((filter) => `(require-not ${filter})`).join(' ')}))`,
    `(deny file-write* (require-all ${writeFilters.map((filter) => `(require-not ${filter})`).join(' ')}))`,
    '(deny network*)',
  ].join('\n');
}

/** 解析新文件时也沿真实父目录校验，不能用工作区里的链接绕过边界。 */
export function canonicalToolPath(value: string): string {
  const missing: string[] = [];
  let cursor = resolve(value);
  while (true) {
    try {
      const canonical = realpathSync(cursor);
      if (missing.length && !statSync(canonical).isDirectory()) throw new Error('目标父路径不是目录。');
      return resolve(canonical, ...missing.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // 悬空链接不是待创建的普通文件；写入它可能实际落在工作区之外。
      try {
        if (lstatSync(cursor).isSymbolicLink()) throw Object.assign(new Error('目标包含无法解析的符号链接。'), { code: 'ZEUS_TOOL_PATH_UNRESOLVED_LINK' });
      } catch (inspectionError) {
        if ((inspectionError as NodeJS.ErrnoException).code !== 'ENOENT') throw inspectionError;
      }
      const parent = dirname(cursor);
      if (parent === cursor) throw error;
      missing.push(cursor.slice(parent.length).replace(/^[/\\]+/u, ''));
      cursor = parent;
    }
  }
}

/** 路径授权使用完整目录边界，避免同名前缀或上级跳转。 */
export function toolPathInside(path: string, root: string): boolean {
  const difference = relative(root, path);
  return difference === '' || (difference !== '..' && !difference.startsWith(`..${sep}`) && !isAbsolute(difference));
}

/** Pi 工作区中只读取文件或目录的工具。 */
export function isPiFileReadTool(name: unknown): boolean {
  return name === 'read' || name === 'view_image' || name === 'ls' || name === 'grep' || name === 'find';
}

/** 只判定本次具体目标是否需要审批；调用方必须先审批、再执行一次。 */
export function resolveConversationToolPath(input: {
  cwd: string;
  path: string;
  permission: ConversationPermissionMode;
  write: boolean;
  readableRoots: readonly string[];
  writableRoots: readonly string[];
  worktreeReadRoots?: readonly string[];
}): {
  path: string;
  requiresApproval: boolean;
} {
  const permission = input.permission;
  if (input.write && permission === 'read-only') throw Object.assign(new Error('当前模式只允许读取，不能修改文件。'), { code: 'ZEUS_PI_TOOL_READ_ONLY' });
  const path = canonicalToolPath(resolve(input.cwd, input.path));
  if (permission === 'full-access') return { path, requiresApproval: false };
  /** 旧会话没有冻结列表时保持单项目 cwd 行为。 */
  const writableRoots = input.writableRoots.length ? input.writableRoots : [input.cwd];
  if (writableRoots.some((root) => toolPathInside(path, canonicalToolPath(root)))) return { path, requiresApproval: false };
  // 目标已解析，冻结的镜像来源不再随符号链接移动。
  if (!input.write && input.worktreeReadRoots?.some((root) => toolPathInside(path, root))) return { path, requiresApproval: false };
  if (!input.write && [...systemReadableRoots, ...input.readableRoots, ...writableRoots].some((root) => toolPathInside(path, canonicalToolPath(root)))) return { path, requiresApproval: false };
  return { path, requiresApproval: true };
}

/** 可作为只读命令直接调用的系统可执行目录前缀。 */
const trustedReadOnlyCommandDirs = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/Library/Developer/CommandLineTools/usr/bin'];

/** 禁止出现在未加引号的 Shell 片段中的元字符，防止重定向、管道、变量替换或通配符越界。 */
const unquotedShellMetaChars = new Set(';|<>$`(){}\\*?[]~#!');

/** 允许直通执行的只读 git 子命令（仍会拦截写输出及外部 diff 参数）。 */
const safeGitReadSubcommands = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'describe', 'ls-files', 'ls-tree', 'blame', 'shortlog']);

/** 允许在只读模式下查询本地分支的 git branch 参数。 */
const safeGitBranchQueryFlags = new Set([
  '-a',
  '--all',
  '-r',
  '--remotes',
  '-v',
  '-vv',
  '--verbose',
  '-l',
  '--list',
  '--show-current',
  '--merged',
  '--no-merged',
  '--contains',
  '--no-contains',
  '--points-at',
  '--no-color',
  '--color',
  '--abbrev',
  '--no-abbrev',
]);

/** 判定 ACP 上报的 Shell 命令是否严格属于只读安全白名单且未越出可读目录。 */
// ponytail: 白名单覆盖常见只读巡检与 git 查询命令；后续新增只读工具时按同样路径校验规则扩充。
export function isSafeAcpReadOnlyCommand(input: {
  command: string;
  cwd: string;
  readableRoots: readonly string[];
  writableRoots: readonly string[];
  worktreeReadRoots?: readonly string[];
}): boolean {
  const isReadableFrom = (baseDir: string, target: string): boolean => {
    if (!target || target === '-') return false;
    try {
      return !resolveConversationToolPath({
        cwd: baseDir,
        path: target,
        permission: 'read-only',
        write: false,
        readableRoots: input.readableRoots,
        writableRoots: input.writableRoots,
        worktreeReadRoots: input.worktreeReadRoots,
      }).requiresApproval;
    } catch {
      return false;
    }
  };
  if (!isReadableFrom(input.cwd, '.')) return false;
  const commands = parseSafeShellCommands(input.command);
  if (!commands) return false;
  return commands.every((argv) => isSafeSingleReadOnlyCommand(argv, input.cwd, isReadableFrom));
}

/** 仅按 POSIX 引号规则拆分单条或顶层 && 命令链，拒绝所有其他 Shell 语法。 */
function parseSafeShellCommands(command: string): string[][] | null {
  if (!command.trim() || /[\r\n\0]/u.test(command)) return null;
  const commands: string[][] = [];
  let current: string[] = [];
  let token = '';
  let hasToken = false;
  const flushToken = () => {
    if (!hasToken) return;
    current.push(token);
    token = '';
    hasToken = false;
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (ch === ' ' || ch === '\t') {
      flushToken();
      continue;
    }
    if (ch === '&') {
      if (command[i + 1] !== '&' || command[i + 2] === '&') return null;
      flushToken();
      if (current.length === 0) return null;
      commands.push(current);
      current = [];
      i += 1;
      continue;
    }
    if (ch === "'") {
      hasToken = true;
      const close = command.indexOf("'", i + 1);
      if (close < 0) return null;
      token += command.slice(i + 1, close);
      i = close;
      continue;
    }
    if (ch === '"') {
      hasToken = true;
      let closed = false;
      for (i += 1; i < command.length; i += 1) {
        const inner = command[i]!;
        if (inner === '"') {
          closed = true;
          break;
        }
        // 双引号内禁止变量、命令替换、转义与历史展开。
        if (inner === '$' || inner === '`' || inner === '\\' || inner === '!') return null;
        token += inner;
      }
      if (!closed) return null;
      continue;
    }
    if (unquotedShellMetaChars.has(ch)) return null;
    hasToken = true;
    token += ch;
  }
  flushToken();
  if (current.length === 0) return null;
  commands.push(current);
  return commands;
}

/** 只接受裸命令名或位于标准系统目录内的绝对可执行路径。 */
function resolveReadOnlyExecutable(executable: string): string | null {
  if (!executable) return null;
  if (!executable.includes('/') && !executable.includes('\\')) return executable;
  if (!executable.startsWith('/') || executable.includes('\\')) return null;
  const dir = dirname(executable);
  return trustedReadOnlyCommandDirs.includes(dir) ? basename(executable) : null;
}

/** 校验单条命令是否无副作用、无危险选项，且全部路径参数落在允许读范围内。 */
function isSafeSingleReadOnlyCommand(argv: readonly string[], cwd: string, isReadableFrom: (baseDir: string, target: string) => boolean): boolean {
  const name = resolveReadOnlyExecutable(argv[0] ?? '');
  if (!name) return false;
  const args = argv.slice(1);
  const isReadable = (target: string): boolean => isReadableFrom(cwd, target);
  if (name === 'pwd') return args.every((arg) => arg === '-L' || arg === '-P');
  if (name === 'whoami') return args.length === 0;
  if (name === 'uname') return args.every((arg) => /^-[a-zA-Z]+$/u.test(arg) || arg === '--all');
  if (name === 'which') return args.length > 0 && args.every((arg) => arg === '-a' || arg === '-s' || /^[A-Za-z0-9._+-]+$/u.test(arg));
  if (name === 'date') {
    return args.every(
      (arg) =>
        arg.startsWith('+') ||
        arg === '-u' ||
        arg === '--utc' ||
        arg === '--universal' ||
        arg === '-R' ||
        arg === '--rfc-email' ||
        arg === '--rfc-2822' ||
        arg === '-I' ||
        arg === '--iso-8601' ||
        arg.startsWith('--iso-8601=') ||
        arg === '-j',
    );
  }
  if (name === 'ls') return validatePathReadArgs(args, isReadable, (arg) => /^-[a-zA-Z0-9@]+$/u.test(arg) || ['--all', '--almost-all', '--human-readable', '--classify', '--directory', '--reverse', '--recursive', '--full-time'].includes(arg) || arg.startsWith('--color='));
  if (name === 'cat') return validatePathReadArgs(args, isReadable, (arg) => /^-[benstuv]+$/u.test(arg) || ['--number', '--show-all', '--squeeze-blank'].includes(arg));
  if (name === 'wc') return validatePathReadArgs(args, isReadable, (arg) => /^-[clmwL]+$/u.test(arg) || ['--bytes', '--chars', '--lines', '--words', '--max-line-length'].includes(arg));
  if (name === 'file') return validatePathReadArgs(args, isReadable, (arg) => ['-b', '--brief', '-i', '--mime', '--mime-type', '-L', '-h'].includes(arg));
  if (name === 'realpath' || name === 'readlink') return validatePathReadArgs(args, isReadable, (arg) => /^-[efmqsn]+$/u.test(arg));
  if (name === 'head' || name === 'tail') {
    return validatePathReadArgs(
      args,
      isReadable,
      (arg) => /^-[nc][+-]?\d+$/u.test(arg) || /^-\d+$/u.test(arg) || arg === '-q' || arg === '-v' || /^--(?:lines|bytes)=[+-]?\d+$/u.test(arg),
      new Set(['-n', '-c']),
      /^[+-]?\d+$/u,
    );
  }
  if (name === 'stat') return validatePathReadArgs(args, isReadable, (arg) => /^-[xsrL]+$/u.test(arg), new Set(['-f', '-c']));
  if (name === 'du') return validatePathReadArgs(args, isReadable, (arg) => /^-[ahskmxcL]+$/u.test(arg) || arg === '--summarize' || arg === '--human-readable' || /^--max-depth=\d+$/u.test(arg), new Set(['-d']), /^\d+$/u);
  if (name === 'rg' || name === 'grep') return validateSearchArgs(name, args, isReadable);
  if (name === 'find') return validateFindArgs(args, isReadable);
  if (name === 'git') return validateGitReadArgs(args, cwd, isReadableFrom);
  return false;
}

function validatePathReadArgs(
  args: readonly string[],
  isReadable: (target: string) => boolean,
  isAllowedFlag: (arg: string) => boolean,
  valueFlags?: ReadonlySet<string>,
  valuePattern?: RegExp,
): boolean {
  let positionalOnly = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!positionalOnly && arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly && arg.startsWith('-')) {
      if (valueFlags?.has(arg)) {
        const value = args[i + 1];
        if (!value || (valuePattern && !valuePattern.test(value))) return false;
        i += 1;
        continue;
      }
      if (!isAllowedFlag(arg)) return false;
      continue;
    }
    if (!isReadable(arg)) return false;
  }
  return true;
}

const searchValueFlags = new Set(['-e', '--regexp', '-g', '--glob', '-t', '--type', '-T', '--type-not', '-m', '--max-count', '-A', '-B', '-C', '--after-context', '--before-context', '--context', '--max-depth', '--color', '--sort', '--sortr', '--max-columns', '--include', '--exclude', '--exclude-dir']);

function validateSearchArgs(name: 'rg' | 'grep', args: readonly string[], isReadable: (target: string) => boolean): boolean {
  let positionalOnly = false;
  let hasExplicitPattern = false;
  let filesOnly = false;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!positionalOnly && arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly && arg.startsWith('-')) {
      // 拦截可执行外部预处理器或读取任意外部模式文件的长短选项（含紧贴写法如 -fPATH）。
      if (
        (!arg.startsWith('--') && arg.includes('f')) ||
        /^--(?:pre|pre-glob|file|files-from|ignore-file|exclude-from|include-from)(?:=|$)/u.test(arg)
      ) {
        return false;
      }
      if (arg === '-e' || arg === '--regexp' || arg.startsWith('--regexp=') || (!arg.startsWith('--') && arg.startsWith('-e'))) hasExplicitPattern = true;
      if (name === 'rg' && arg === '--files') filesOnly = true;
      if (searchValueFlags.has(arg)) {
        if (i + 1 >= args.length) return false;
        i += 1;
      }
      continue;
    }
    positionals.push(arg);
  }
  const paths = hasExplicitPattern || filesOnly ? positionals : positionals.slice(1);
  return paths.every(isReadable);
}

const forbiddenFindTokens = new Set(['-H', '-L', '-f', '-exec', '-execdir', '-ok', '-okdir', '-delete', '-fls', '-fprint', '-fprint0', '-fprintf']);

function validateFindArgs(args: readonly string[], isReadable: (target: string) => boolean): boolean {
  let index = 0;
  // 仅允许不跟随越界链接的 -P；其他前置路径/跟链选项（如 -L/-H/-f）一律拒绝。
  while (index < args.length && args[index] === '-P') index += 1;
  while (index < args.length) {
    const arg = args[index]!;
    if (arg.startsWith('-') || arg === '!' || arg === '(' || arg === ')') break;
    if (!isReadable(arg)) return false;
    index += 1;
  }
  return args.slice(index).every((arg) => !forbiddenFindTokens.has(arg) && !arg.startsWith('-fprint'));
}

function validateGitReadArgs(args: readonly string[], cwd: string, isReadableFrom: (baseDir: string, target: string) => boolean): boolean {
  let index = 0;
  let gitCwd = cwd;
  while (index < args.length) {
    const arg = args[index]!;
    if (arg === '--no-pager' || arg === '--literal-pathspecs' || arg === '--no-optional-locks') {
      index += 1;
      continue;
    }
    if (arg === '-C' || arg.startsWith('-C')) {
      const target = arg.length > 2 ? arg.slice(2) : args[index + 1];
      if (!target || !isReadableFrom(gitCwd, target)) return false;
      gitCwd = canonicalToolPath(resolve(gitCwd, target));
      index += arg.length > 2 ? 1 : 2;
      continue;
    }
    break;
  }
  const subcommand = args[index];
  if (!subcommand) return false;
  const rest = args.slice(index + 1);
  if (safeGitReadSubcommands.has(subcommand)) {
    return rest.every(
      (arg) =>
        arg !== '--output' &&
        !arg.startsWith('--output=') &&
        arg !== '--ext-diff' &&
        arg !== '--textconv' &&
        arg !== '--exec' &&
        !arg.startsWith('--exec=') &&
        !arg.startsWith('-O') &&
        !(subcommand === 'diff' && arg === '--no-index'),
    );
  }
  if (subcommand === 'branch' || subcommand === 'tag') return validateGitRefListArgs(subcommand, rest);
  if (subcommand === 'config') return validateGitConfigReadArgs(rest, (target) => isReadableFrom(gitCwd, target));
  return false;
}

const gitRefListValueFlags = new Set(['--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format']);

function validateGitRefListArgs(subcommand: 'branch' | 'tag', args: readonly string[]): boolean {
  if (args.length === 0) return true;
  let listMode = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '-l' || arg === '--list') {
      listMode = true;
      continue;
    }
    if (gitRefListValueFlags.has(arg)) {
      if (i + 1 >= args.length) return false;
      i += 1;
      continue;
    }
    if (
      (subcommand === 'branch' && safeGitBranchQueryFlags.has(arg)) ||
      (subcommand === 'tag' && /^-n\d*$/u.test(arg)) ||
      /^--(?:sort|format|color|abbrev|contains|no-contains|merged|no-merged|points-at)=/u.test(arg)
    ) {
      continue;
    }
    // 不带 --list 时出现位置参数会创建分支或标签，一律拒绝。
    if (!listMode || arg.startsWith('-')) return false;
  }
  return subcommand === 'branch' || listMode;
}

function validateGitConfigReadArgs(args: readonly string[], isReadable: (target: string) => boolean): boolean {
  let readAction: 'list' | 'get' | null = null;
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '-l' || arg === '--list') {
      readAction = 'list';
      continue;
    }
    if (arg === '--get' || arg === '--get-all' || arg === '--get-regexp') {
      readAction = 'get';
      continue;
    }
    if (arg === '-f' || arg === '--file' || arg.startsWith('--file=') || (!arg.startsWith('--') && arg.startsWith('-f'))) {
      const attached = arg.startsWith('--file=') ? arg.slice('--file='.length) : arg.length > 2 && arg.startsWith('-f') ? arg.slice(2) : null;
      const target = attached ?? args[i + 1];
      if (!target || !isReadable(target)) return false;
      if (attached === null) i += 1;
      continue;
    }
    if (['--local', '--global', '--system', '--worktree', '--show-origin', '--show-scope', '--includes', '--no-includes', '-z', '--null', '--name-only'].includes(arg)) continue;
    if (arg.startsWith('-')) return false;
    positionals.push(arg);
  }
  if (readAction === 'list') return positionals.length === 0;
  if (readAction === 'get') return positionals.length >= 1 && positionals.length <= 2;
  // 未显式写 --get 时，仅允许单参数查键值（如 git config --global user.name）；双参数会执行写入。
  return positionals.length === 1 && /^[a-zA-Z0-9][a-zA-Z0-9.-]*$/u.test(positionals[0]!);
}

import { isAcpAgentKind } from '@zeus/shared';
import type { NativeSessionItemBuffer } from './sessionTypes.js';

/** 展示只读取真实调用与结果，不改变执行状态或历史身份。 */
type ActivityItem = Pick<NativeSessionItemBuffer, 'payload' | 'status'> & Partial<Pick<NativeSessionItemBuffer, 'type' | 'protocolFamily'>>;

/** 已结束的工具也可能等待用户操作，不能统一写成成功。 */
export type ActivityOutcome = 'running' | 'completed' | 'failed' | 'cancelled' | 'terminated' | 'no_matches' | 'waiting' | 'observe' | 'unknown';

/** 两种 Provider 使用同一原生工具注册表，仅名称分隔方式不同。 */
export function nativeActivityTool(payload: Record<string, unknown>): { kind: 'browser' | 'computer'; method: string } | null {
  /** 原生协议使用 namespace/tool，Pi 使用注册后的完整名称。 */
  const name = String(payload.toolName ?? payload.name ?? payload.tool ?? '');
  /** 只识别准确命名空间，插件或正文里的同名词不能冒充原生操作。 */
  const match = name.match(/^(?:functions\.)?zeus_(browser|computer)(?:__|[._])([a-z_]+)$/u);
  if (match) return { kind: match[1] as 'browser' | 'computer', method: match[2]! };
  if (payload.namespace === 'zeus_browser' || payload.namespace === 'zeus_computer') {
    return { kind: payload.namespace === 'zeus_browser' ? 'browser' : 'computer', method: name };
  }
  return null;
}

/** 只解析完整 JSON；截断结果不靠正文关键词猜应用或状态。 */
function record(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      /** 参数只接受对象，嵌套字符串不递归解析。 */
      const parsed: unknown = JSON.parse(value);
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 原生结果可能经过已有归档的 text 包装，最多解包三层。 */
function activityResult(payload: Record<string, unknown>): Record<string, unknown> {
  /** 优先使用结构化原始结果，再使用有界归档正文。 */
  const content = payload.contentItems;
  /** 只读取文本块，不将图片或外部页面内容当作应用元信息。 */
  const text = Array.isArray(content) ? content.find((block) => record(block).type === 'inputText') : null;
  /** Pi 的正文已由共享过程投影统一到 output。 */
  let result = record(record(text).text ?? payload.output ?? record(payload.toolResult).projection);
  for (let depth = 0; depth < 3 && typeof result.text === 'string'; depth++) result = record(result.text);
  return result;
}

/** 失败、取消、终止与未确认结果优先于调用完成；不从自然语言推断成功。 */
export function activityOutcome(item: ActivityItem): ActivityOutcome {
  /** 字符串状态来自记录与原生返回，普通页面内容不能改变执行状态。 */
  const status = String(item.payload.status ?? item.status).toLowerCase();
  /** 仅原生工具的协议结果允许提供动作确认状态。 */
  const native = nativeActivityTool(item.payload);
  /** 页面正文中的 status 字段不能冒充原生验证结果。 */
  const result = native ? activityResult(item.payload) : {};
  /** 明确的取消状态优先于取消时产生的非零退出码。 */
  if (['cancelled', 'canceled', 'interrupted'].includes(item.status) || ['cancelled', 'canceled', 'interrupted'].includes(status)) return 'cancelled';
  /** ACP 的轮次可能先于工具结果结束，界面继续区分结果未知和命令失败。 */
  if (isAcpActivityPayload(item.payload, item.protocolFamily) && item.payload.outcome === 'outcome_unknown') return 'unknown';
  /** 只解释命令的标准 SIGINT/SIGTERM 退出码，不推断正常清理或运行成功。 */
  const commandType = item.type?.toLowerCase();
  /** 只有命令可以使用进程退出语义，其他工具仍按真实调用结果展示。 */
  const command = commandType === 'commandexecution' || commandType === 'command';
  if (command && (item.payload.exitCode === 130 || item.payload.exitCode === 143)) return 'terminated';
  if (
    command &&
    record(item.payload.presentation).terminationReason === 'turn_interrupted' &&
    item.payload.exitCode == null &&
    (item.payload.status === 'inProgress' || item.payload.status === undefined) &&
    item.payload.success !== false &&
    item.payload.isError !== true &&
    item.payload.error == null
  )
    return 'terminated';
  if (command && noMatchSearch(item.payload, item.protocolFamily)) return 'no_matches';
  if (item.status === 'failed' || status === 'failed' || item.payload.success === false || item.payload.isError === true || (typeof item.payload.exitCode === 'number' && item.payload.exitCode !== 0)) return 'failed';
  if (item.status === 'unknown' || result.outcome === 'unknown' || record(result.action).outcome === 'unknown' || ['timed_out', 'observation_failed'].includes(String(record(result.confirmation).status)) || status === 'unknown')
    return 'unknown';
  if (native?.kind === 'computer') {
    /** 原生暂停表示用户正在操作，结束调用不能覆盖这一控制状态。 */
    if (record(result.zeus_control).paused === true) return 'waiting';
    /** SDK 验证必须明确满足并达到稳定条件，缺失或未知结果都不能宣布成功。 */
    if (native.method === 'verify_state') {
      if (item.status !== 'completed') return 'running';
      if (result.status === 'unsatisfied') return 'failed';
      return result.status === 'satisfied' && result.stable === true ? 'completed' : 'unknown';
    }
    /** 动作送达和动作生效分开判断；部分生效或不可确认时需要新的观察。 */
    const effect = record(result.action).effect ?? result.effect;
    if (effect === 'refused') return 'failed';
    if (['partial', 'unverifiable', 'suspected_noop'].includes(String(effect))) return 'observe';
    if (effect !== undefined && effect !== 'confirmed') return 'unknown';
  }
  // CUA 结果被截断且未读到结构化状态时不能宣称操作完成。
  if (item.status === 'completed' && native?.kind === 'computer' && item.payload.v2ContentTruncated === true && Object.keys(result).length === 0) return 'unknown';
  return item.status === 'completed' ? 'completed' : 'running';
}

/** ACP 命令结果会在正文前附带耗时、退出码与固定分段头，展示和空输出判定共用同一剥离规则。 */
const acpCommandEmptyOutputPattern = /^(?:Duration:[^\r\n]+\r?\n+)?Command exited with code -?\d+\.(?:\r?\n+No output from the command\.?)?[ \t]*(?:\r?\n)*$/u;
const acpCommandOutputPrefixPattern = /^(?:Duration:[^\r\n]+\r?\n+)?Command exited with code -?\d+\.\r?\n+Command output:[ \t]*(?:\r?\n|$)/u;

/** 识别 ACP 协议产生的活动载荷，避免误剥离普通工具正文。 */
export function isAcpActivityPayload(payload: Record<string, unknown>, protocolFamily?: string | null): boolean {
  const family = payload.protocolFamily ?? protocolFamily;
  return isAcpAgentKind(payload.provider) || family === 'antigravity_acp' || family === 'grok_acp';
}

/** 剥离 ACP 重复包装头，仅保留真实命令输出正文。 */
export function stripAcpCommandOutput(value: string): string {
  if (acpCommandEmptyOutputPattern.test(value)) return '';
  return value.replace(acpCommandOutputPrefixPattern, '');
}

/** 仅允许字面切目录前置，排除无参、cd - 与额外选项。 */
function isLiteralCdCommand(argv: readonly string[]): boolean {
  if (argv[0] !== 'cd') return false;
  if (argv.length === 2) return Boolean(argv[1]) && !argv[1]!.startsWith('-');
  return argv.length === 3 && argv[1] === '--' && Boolean(argv[2]);
}

/** 只认遵循“退出码 1 = 无匹配、错误返回非 1 或写 stderr”语义的搜索命令。 */
function isSearchInvocation(argv: readonly string[]): boolean {
  const executable = argv[0] ?? '';
  if (/(?:^|\/)(?:rg|(?:e|f)?grep)$/u.test(executable)) return argv.length > 1;
  if (/(?:^|\/)git$/u.test(executable)) {
    if (argv[1] === 'grep') return argv.length > 2;
    return argv[1] === '-C' && Boolean(argv[2]) && !argv[2]!.startsWith('-') && argv[3] === 'grep' && argv.length > 4;
  }
  return false;
}

/** 仅按字面词与顶层 && 拆分命令；任何重定向、管道或变量展开都直接拒绝。 */
function parseLiteralAndChain(value: string): string[][] | null {
  const command = value.trim();
  if (!command) return null;
  /** 同一参数可以由多段引号组成；粘连的 shell 操作符不能被跳过。 */
  const wordPattern = /(?:[^\s'"\\;&|<>`$(){}*?[\]#!~]+|'[^']*'|"(?:[^"\\$`]|\\["\\])*")+/uy;
  const commands: string[][] = [];
  let words: string[] = [];
  let offset = 0;
  while (offset < command.length) {
    if (command.startsWith('&&', offset) && command[offset + 2] !== '&') {
      if (words.length === 0) return null;
      commands.push(words);
      words = [];
      offset += 2;
      while (offset < command.length && /[ \t]/u.test(command[offset]!)) offset += 1;
      if (offset >= command.length) return null;
      continue;
    }
    wordPattern.lastIndex = offset;
    /** 匹配失败或后接非 && 操作符时，保留真实失败状态。 */
    const word = wordPattern.exec(command);
    if (!word) return null;
    const next = command[wordPattern.lastIndex];
    if (next !== undefined && !/[ \t]/u.test(next) && !(command.startsWith('&&', wordPattern.lastIndex) && command[wordPattern.lastIndex + 2] !== '&')) return null;
    words.push(word[0].replace(/'([^']*)'|"((?:[^"\\$`]|\\["\\])*)"/gu, (_match, single: string | undefined, double: string) => single ?? double.replace(/\\(["\\])/gu, '$1')));
    offset = wordPattern.lastIndex;
    while (offset < command.length && /[ \t]/u.test(command[offset]!)) offset += 1;
  }
  if (words.length === 0) return null;
  commands.push(words);
  return commands;
}

/** 判断单条输出是否确认无实际命令内容；ACP 先剥离固定包装头再判空。 */
function isEmptySearchOutput(value: unknown, acp: boolean): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed === '' || (acp && stripAcpCommandOutput(trimmed).trim() === '');
}

/** 只将已结束、完整输出为空的搜索命令退出 1 解释为无匹配，保留原始退出码和失败记录。 */
function noMatchSearch(payload: Record<string, unknown>, protocolFamily?: string | null): boolean {
  if (payload.exitCode !== 1 || payload.error != null || payload.v2ContentTruncated === true || !noMatchSearchCommand(payload.command)) return false;
  /** Pi 受管 bash 返回完整结构化进程结果，不能把 JSON 元信息当成命令输出。 */
  const managed = payload.toolName === 'bash' ? record(payload.output) : {};
  if (typeof managed.processId === 'string' && typeof managed.output === 'string') return managed.exitCode === 1 && managed.hasMore === false && managed.output.trim() === '';
  /** Codex 终态空输出允许显式为 null；ACP 兼容空输出包装文案；字段缺失仍不能当作无匹配。 */
  const acp = isAcpActivityPayload(payload, protocolFamily);
  const output = [payload.aggregatedOutput, payload.output, payload.stdout, payload.stderr];
  return (payload.aggregatedOutput === null || output.some((value) => typeof value === 'string')) && output.every((value) => value == null || isEmptySearchOutput(value, acp));
}

/** 确认命令只含可选字面 cd 前缀与单次搜索（rg / grep / git grep）；其他组合、重定向和展开保留原状态。 */
function noMatchSearchCommand(value: unknown): boolean {
  if (Array.isArray(value)) {
    if (!value.every((argument) => typeof argument === 'string')) return false;
    if (isSearchInvocation(value)) return true;
    return value.length === 3 && /(?:^|\/)(?:sh|bash|zsh)$/u.test(value[0] ?? '') && /^-l?c$/u.test(value[1] ?? '') && noMatchSearchCommand(value[2]);
  }
  if (typeof value !== 'string' || /[\r\n]/u.test(value)) return false;
  /** ponytail: 只解码字面参数、引号拼接与顶层 cd && 搜索；更复杂 shell 语法保留原状态。 */
  const commands = parseLiteralAndChain(value);
  if (!commands) return false;
  if (commands.length === 1) return noMatchSearchCommand(commands[0]);
  return commands.length === 2 && isLiteralCdCommand(commands[0]!) && isSearchInvocation(commands[1]!);
}

/** 动作名只描述工具实际能力，输入内容和内部选择器不进入摘要。 */
const actionNames: Record<string, readonly [string, string]> = {
  list_tabs: ['查看标签页', 'Inspect tabs'],
  open: ['打开页面', 'Open page'],
  navigate: ['导航页面', 'Navigate'],
  snapshot: ['读取页面', 'Inspect page'],
  element: ['查看元素', 'Inspect element'],
  screenshot: ['截取画面', 'Capture screenshot'],
  click: ['点击', 'Click'],
  type: ['输入', 'Type'],
  press: ['按键', 'Press key'],
  press_key: ['按键', 'Press key'],
  scroll: ['滚动', 'Scroll'],
  wait: ['等待页面', 'Wait for page'],
  wait_for: ['等待界面', 'Wait for app'],
  select_tab: ['切换标签页', 'Select tab'],
  close_tab: ['关闭标签页', 'Close tab'],
  history: ['浏览历史操作', 'Navigate history'],
  list_apps: ['查看运行中的应用', 'Inspect running apps'],
  launch_app: ['启动应用', 'Launch app'],
  list_windows: ['查看应用窗口', 'Inspect app windows'],
  get_window_state: ['观察应用窗口', 'Inspect app window'],
  drag: ['拖动', 'Drag'],
  type_text: ['输入', 'Type'],
  set_value: ['设置控件值', 'Set value'],
  hotkey: ['组合按键', 'Send hotkey'],
  invoke_menu: ['调用应用菜单', 'Invoke app menu'],
  verify_state: ['验证应用状态', 'Verify app state'],
  clipboard: ['剪贴板操作', 'Clipboard operation'],
  downloads: ['查看下载', 'Inspect downloads'],
  developer: ['开发工具操作', 'Developer tools'],
  catalog: ['查看浏览器能力', 'Inspect browser capabilities'],
  invoke: ['浏览器操作', 'Browser operation'],
  release_handles: ['释放浏览器引用', 'Release browser handles'],
};

/** 状态同时使用文字，不能只依赖图标或颜色。 */
export function activityOutcomeLabel(outcome: ActivityOutcome, zh: boolean): string {
  /** 固定状态词覆盖中英文，不把“完成调用”描述成业务验证通过。 */
  const labels = {
    running: ['进行中', 'In progress'],
    completed: ['已完成', 'Completed'],
    failed: ['失败', 'Failed'],
    cancelled: ['已取消', 'Cancelled'],
    terminated: ['已终止', 'Terminated'],
    no_matches: ['未找到匹配', 'No matches'],
    waiting: ['等待用户操作结束', 'Waiting for user'],
    observe: ['需重新观察', 'Observation required'],
    unknown: ['结果待确认', 'Result unconfirmed'],
  };
  return labels[outcome][zh ? 0 : 1]!;
}

/** 操作来源、目标和结果共用一行，原始工具参数仍保留在详情。 */
export function nativeActivityTitle(item: ActivityItem, zh: boolean): string | null {
  /** 无法准确识别的工具继续使用原有通用展示。 */
  const tool = nativeActivityTool(item.payload);
  if (!tool) return null;
  /** 参数只能影响展示目标，不能作为成功证据。 */
  const args = record(item.payload.arguments ?? item.payload.args);
  /** 应用名称优先使用原生观察结果中的真实元信息。 */
  const app = record(activityResult(item.payload).application).name ?? args.app;
  /** 路径和反向域名标识放在详情，避免直接显示内部应用标识。 */
  const appName = typeof app === 'string' && app.trim() && !app.includes('/') && !/^[\w-]+(?:\.[\w-]+){2,}$/u.test(app) ? app.trim() : null;
  /** Chrome 和 Edge 沿用用户明确指定的浏览器，其余为内置浏览器。 */
  const source = tool.kind === 'computer' ? (zh ? '桌面操作' : 'Desktop') : args.surface === 'chrome' ? 'Chrome' : args.surface === 'edge' ? 'Edge' : zh ? '浏览器' : 'Browser';
  /** 显示有限长度对象名称，完整参数仍可展开查看。 */
  let target = tool.kind === 'computer' ? appName : null;
  if (tool.kind === 'browser' && typeof args.url === 'string') {
    try {
      /** 只展示域名，避免把查询参数或凭据放进摘要。 */
      const url = new URL(args.url);
      target = url.protocol === 'file:' ? (zh ? '本地网页' : 'Local page') : url.hostname;
    } catch {
      /* 无效地址仍由原工具报告错误，展示层不猜测目标。 */
    }
  }
  /** 未收录的方法使用类别动作，内部工具名仍在详情中。 */
  const action = actionNames[tool.method]?.[zh ? 0 : 1] ?? (zh ? '操作' : 'Operation');
  /** 完成桌面输入仅说明动作已发送，不声称已验证界面效果。 */
  const outcome = activityOutcome(item);
  /** 观察与截图完成可以直接描述，其余桌面写操作使用保守结果词。 */
  const status =
    outcome === 'completed' && tool.kind === 'computer' && !['list_apps', 'list_windows', 'get_window_state', 'verify_state', 'screenshot'].includes(tool.method) ? (zh ? '已发送操作' : 'Action sent') : activityOutcomeLabel(outcome, zh);
  return [source, target ? target.slice(0, 100) : null, action, status].filter(Boolean).join(' · ');
}

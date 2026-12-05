import { isCodexServiceTierId, type CodexServiceTierId } from './codexServiceTier.js';
import type { UserFacingErrorCause } from './userFacingError.js';
import { normalizePerformanceTraceIdentity } from './commandEnvelope.js';

/** 所有会话共用的输入建议偏好，与主会话模型选择分开保存。 */
export interface InputSuggestionSettings {
  /** 控制自动预测和输入停顿后的补全。 */
  enabled: boolean;
  /** 专用文本模型的完整身份；跟随模式下保留原选择。 */
  modelRef: string | null;
  /** 显式跟随当前会话模型；缺项沿用旧用户的专用模型配置。 */
  followConversationModel?: boolean;
  /** 空值自动选择模型支持的最低档位，显式选择仅用于输入建议和润色。 */
  effort?: string | null;
  /** 空值使用标准速度，加速档位需由所选模型目录声明。 */
  serviceTier?: CodexServiceTierId | null;
}

/** 专用模型目录同时提供运行引用、展示信息与模型能力。 */
export interface InputSuggestionModelOption {
  /** 沿用现有模型目录身份，不由显示名称推断供应商。 */
  id: string;
  /** 模型目录提供的供应商及模型名称。 */
  label: string;
  /** Codex 原始目录 ID，用于与会话共享置顶。 */
  catalogId?: string;
  /** 模型目录中的原始名称，用于稳定排序和搜索。 */
  model?: string;
  /** 供应商名称，用于列表分组。 */
  sourceName?: string;
  /** 供应商连接 ID，用于区分同名模型的图标。 */
  sourceId?: string;
  /** 模型名称，不含供应商前缀。 */
  displayName?: string;
  /** 目录确认是否支持百万 Token 上下文。 */
  supports1MContext?: boolean;
  /** 模型本身的速度标签，与 Codex 可选速度档位无关。 */
  speedLabel?: 'standard' | 'high_speed' | 'flash' | 'turbo';
  /** 仅提供模型目录确认支持的档位，不由界面推测。 */
  supportedReasoningEfforts?: string[];
  /** 沿用现有模型目录的速度能力，缺失时不推断支持加速档位。 */
  serviceTiers?: Array<{
    /** 目录提供的服务档位身份。 */
    id: string;
    /** 模型目录中的可读名称。 */
    name: string;
    /** 服务档位的官方说明。 */
    description: string;
  }>;
}

/** 自动建议与用户主动润色共用一次有界生成，不提交对话消息。 */
export interface InputSuggestionRequest {
  /** 空白输入预测下一句；草稿可主动润色，或在停顿后续写末尾。 */
  mode: 'suggest' | 'polish' | 'complete';
  /** 主动请求、完成轮次预测与输入停顿补全分别确定触发时机。 */
  trigger: 'automatic' | 'manual' | 'typing';
  /** 已建立会话时必须同时传入所属项目和会话。 */
  projectId?: string;
  /** 新会话润色无需先创建会话。 */
  conversationId?: string;
  /** 完成轮次预测必须绑定刚完成的轮次；润色与补全由服务端读取最新状态。 */
  completedTurnId?: string;
  /** 润色及已启用的输入补全携带当前未提交草稿。 */
  draft?: string;
  /** 仅新草稿跟随模型时提供输入框选择；已有会话由服务端读取权威模型。 */
  draftModelRef?: string;
}

/** 建议回执携带轮次和模型身份，供输入框丢弃过期结果。 */
export interface InputSuggestionResult {
  /** 服务端实际使用的诊断身份，便于关联界面接收与服务端结束记录。 */
  diagnosticId?: string;
  /** 生成所依据的权威已完成轮次。 */
  completedTurnId: string | null;
  /** 实际解析的建议模型；未生成时允许为空。 */
  modelRef: string | null;
  /** 明确可恢复的材料或输出失败允许重试；false 禁止重试，缺项按临时故障判断。 */
  retryable?: boolean;
  /** 空值表示无需改写、未生成或生成失败，不属于输入正文。 */
  text: string | null;
  /** 无正文时明确区分未生成、无需改写和故障。 */
  reason: 'disabled' | 'context_unavailable' | 'model_unavailable' | 'effort_unavailable' | 'service_tier_unavailable' | 'no_change' | 'timed_out' | 'failed' | 'cancelled' | null;
  /** 失败时保留有界、脱敏的原因，复用应用统一错误详情入口。 */
  cause?: UserFacingErrorCause;
}

/** Core 保存的自动建议状态，窗口重建后按所属会话重新读取。 */
export interface AutomaticInputSuggestionState extends InputSuggestionResult {
  /** 建议模型、推理深度和速度共同确定的配置身份。 */
  modelKey: string;
  /** 待生成、生成中、有结果、需修正配置或明确取消。 */
  state: 'pending' | 'running' | 'ready' | 'blocked' | 'cancelled';
  /** 已领取的生成尝试次数，离线等待不计入。 */
  attemptCount: number;
  /** 下一次允许生成的 UTC 时刻，已结束时为空。 */
  nextAttemptAt: string | null;
  /** 宿主报告离线时保留待办并暂停模型请求。 */
  waitingForNetwork: boolean;
}

/** 自动建议和手动输入共用配置身份，不包含未提交草稿或秘密。 */
export function inputSuggestionModelKey(settings: InputSuggestionSettings | undefined): string {
  return JSON.stringify([settings?.followConversationModel ? 'conversation' : (settings?.modelRef ?? null), settings?.effort ?? null, settings?.serviceTier ?? null]);
}

/** 自动档位从模型实际支持的选项中选择，原生档位未知时沿用目录顺序。 */
export function lowestTextReasoningEffort(options: readonly string[]): string | undefined {
  for (const level of ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
    const option = options.find((value) => value.toLowerCase() === level);
    if (option) return option;
  }
  return options[0];
}

/** 只有明确的临时故障允许自动恢复，配置、权限和鉴权错误保留具体原因。 */
const transientInputSuggestionErrors = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'ZEUS_EXECUTION_HOST_DRAINING',
  'ZEUS_CODEX_RPC_TIMEOUT',
  'ZEUS_CODEX_GENERATION_EXITED',
  'httpConnectionFailed',
  'responseStreamConnectionFailed',
  'responseStreamDisconnected',
  'internalServerError',
  'ZEUS_CODEX_MODEL_AT_CAPACITY',
  'ZEUS_AGY_TIMEOUT',
  'ZEUS_AGY_QUOTA',
  'serverOverloaded',
  'ZEUS_MODEL_HTTP_408',
  'ZEUS_MODEL_HTTP_429',
  'ZEUS_MODEL_HTTP_500',
  'ZEUS_MODEL_HTTP_502',
  'ZEUS_MODEL_HTTP_503',
  'ZEUS_MODEL_HTTP_504',
  'ZEUS_MODEL_CATALOG_TIMEOUT',
  'ZEUS_MODEL_CATALOG_CONNECT_TIMEOUT',
  'ZEUS_MODEL_CATALOG_CONNECTION_RESET',
  'ZEUS_MODEL_CATALOG_NETWORK_FAILED',
  'ZEUS_MODEL_TEXT_INCOMPLETE',
]);

/** 已确认配置不满足模型能力时，编辑草稿无法解除阻塞。 */
export function inputSuggestionNeedsModelSettings(reason: InputSuggestionResult['reason']): boolean {
  return reason === 'model_unavailable' || reason === 'effort_unavailable' || reason === 'service_tier_unavailable';
}

/** 自动建议持续退避，最长间隔三十秒；手动操作仍最多重试两次。 */
export function inputSuggestionRetryDelay(result: Pick<InputSuggestionResult, 'reason' | 'cause' | 'retryable'>, retries: number, trigger: InputSuggestionRequest['trigger'] = 'manual'): number | null {
  if (result.retryable === false || (trigger !== 'automatic' && retries >= 2)) return null;
  if (result.retryable !== true) {
    if (result.reason !== 'timed_out' && result.reason !== 'failed') return null;
    let transient = result.reason === 'timed_out';
    for (let cause = result.cause; cause; cause = cause.cause) {
      if (!cause.code) continue;
      if (!transientInputSuggestionErrors.has(cause.code)) return null;
      transient = true;
    }
    // 没有可恢复原因时不反复耗用模型配额，用户仍可查看详情。
    if (!transient) return null;
  }
  return retries === 0 ? 2_000 : Math.min(5_000 * 2 ** Math.min(retries - 1, 3), 30_000);
}

/** 界面仅报告状态和长度，不通过诊断通路发送草稿或建议正文。 */
export interface InputSuggestionUiDiagnostic {
  /** 与生成请求相同的随机身份。 */
  requestId: string;
  /** 接收、保存候选状态、丢弃和失败分别记录；保存不代表用户已看到或采纳。 */
  event: 'ui_started' | 'ui_received' | 'ui_result_stored' | 'ui_discarded' | 'ui_failed' | 'ui_cancelled';
  /** 当前操作类型。 */
  mode: InputSuggestionRequest['mode'];
  /** 区分主动点击与自动建议。 */
  trigger: InputSuggestionRequest['trigger'];
  /** 从本次点击开始的单调耗时，单位为毫秒。 */
  elapsedMs: number;
  /** 仅记录固定结果标记，不接收原始错误正文。 */
  outcome?: string;
  /** 只保留返回字数，不保留文本。 */
  outputCharacters?: number;
}

/** 主进程不信任 IPC 输入，只接收已知界面事件和有界标量。 */
export function normalizeInputSuggestionUiDiagnostic(value: unknown): InputSuggestionUiDiagnostic | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  /** 未知字段不透传，防止意外记录业务正文。 */
  const record = value as Record<string, unknown>;
  /** 身份格式与统一 HTTP trace 合同一致。 */
  const requestId = normalizePerformanceTraceIdentity(record.requestId);
  if (!requestId) return null;
  if (!['ui_started', 'ui_received', 'ui_result_stored', 'ui_discarded', 'ui_failed', 'ui_cancelled'].includes(String(record.event))) return null;
  if (!['suggest', 'polish', 'complete'].includes(String(record.mode)) || !['manual', 'automatic', 'typing'].includes(String(record.trigger))) return null;
  if (typeof record.elapsedMs !== 'number' || !Number.isFinite(record.elapsedMs) || record.elapsedMs < 0) return null;
  return {
    requestId,
    event: record.event as InputSuggestionUiDiagnostic['event'],
    mode: record.mode as InputSuggestionRequest['mode'],
    trigger: record.trigger as InputSuggestionRequest['trigger'],
    elapsedMs: Math.round(record.elapsedMs),
    ...(typeof record.outcome === 'string' && /^[a-z_]{1,64}$/u.test(record.outcome) ? { outcome: record.outcome } : {}),
    ...(typeof record.outputCharacters === 'number' && Number.isFinite(record.outputCharacters) && record.outputCharacters >= 0 ? { outputCharacters: Math.min(16_000, Math.round(record.outputCharacters)) } : {}),
  };
}

/** 新安装和沿用旧默认的资料开启自动建议，使用当前会话的模型。 */
export const defaultInputSuggestionSettings: InputSuggestionSettings = { enabled: true, modelRef: null, followConversationModel: true, effort: null, serviceTier: null };

/** 在设置读取和写入边界核对类型；缺少有效模型时不能启用。 */
export function normalizeInputSuggestionSettings(value: unknown): InputSuggestionSettings {
  /** 不信任导入文件或 HTTP 请求中的字段类型。 */
  const record = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  /** 模型身份遵循现有目录字符串格式，并限制持久化长度。 */
  const modelRef = typeof record.modelRef === 'string' && record.modelRef.trim() && record.modelRef.length <= 512 ? record.modelRef.trim() : null;
  /** 档位由服务端结合实时模型能力校验，旧设置缺失时采用自动最低。 */
  const effort = typeof record.effort === 'string' && /^[a-z][a-z0-9_-]{0,63}$/u.test(record.effort) ? record.effort : null;
  /** 跟随模式不要求预先选择专用模型，不隐式启用自动生成。 */
  const followConversationModel = record.followConversationModel === true;
  return {
    enabled: record.enabled === true && (modelRef !== null || followConversationModel),
    modelRef,
    effort,
    serviceTier: isCodexServiceTierId(record.serviceTier) ? record.serviceTier : null,
    ...(followConversationModel ? { followConversationModel: true } : {}),
  };
}

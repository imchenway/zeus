/** 产品功能的真实接入状态；未知允许尝试，明确缺失必须说明原因。 */
export interface ConversationFeatureAvailability {
  /** 接入、缺少配置、尚未探明或接口明确不支持。 */
  state: 'available' | 'needs_configuration' | 'unknown' | 'unsupported';
  /** 面向用户的具体依据。 */
  reason: string;
}

/** 与模型品牌无关的会话功能目录。 */
export type ConversationFeatureCatalog = Record<
  'skills' | 'imageInput' | 'imageGeneration' | 'questions' | 'plan' | 'processes' | 'steering' | 'goals' | 'subagents' | 'autoReview' | 'mcp' | 'search' | 'browser' | 'computer',
  ConversationFeatureAvailability
>;

/** 运行时通过协议主动公布的原生斜杠命令（如 ACP available_commands_update）。 */
export interface ConversationNativeCommand {
  /** 不带前导斜杠的原生命令名。 */
  name: string;
  /** 命令用途说明。 */
  description: string;
  /** 可选参数提示。 */
  inputHint?: string;
}

/** Swarm 官方 plan.json 与消息板只读投影，仅在原生结构数据实际存在时提供。 */
export interface ConversationSwarmOverview {
  goal?: { title: string; line: string };
  tasks?: Record<string, string>;
  threads?: Array<{ id: string; title: string; goal: string; tasks: string[] }>;
  posts: Array<{
    id: string;
    from: string;
    to: string;
    text: string;
    timestamp: string | null;
  }>;
}

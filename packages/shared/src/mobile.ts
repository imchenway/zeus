/** 原生移动端握手身份；客户端遇到不支持的接口时明确要求升级。 */
export const mobileProtocol = 'zeus-mobile-2026-09' as const;

/** 已配对设备的命令身份，由移动网关生成。 */
export const mobileCommandIdPrefix = 'command_mobile_';

/** 移动接入的默认端口，测试数据根应选择独立端口。 */
export const mobileDefaultPorts = { localPort: 43127, httpsPort: 8443 } as const;

/** 桌面专属管理命令，远程设备不能调用。 */
export const mobileManagementCommands = {
  configure: 'mobile.configure',
  pair: 'mobile.pairing.create',
  resolve: 'mobile.pairing.resolve',
  revoke: 'mobile.device.revoke',
} as const;

/** 可配置的移动连接，不包含凭据。 */
export interface MobileConfiguration {
  /** 是否允许移动设备连接。 */
  enabled: boolean;
  /** 仅监听回环地址的网关端口。 */
  localPort: number;
  /** Tailnet 内的 HTTPS 端口。 */
  httpsPort: number;
}

/** 已授权的应用安装身份，不声称是硬件设备标识。 */
export interface MobileDevice {
  /** 安装时生成的稳定标识。 */
  id: string;
  /** 用户提供的设备名称。 */
  name: string;
  /** 首次批准时间。 */
  createdAt: string;
}

/** 一次待确认的设备配对；秘密仅在桌面本地接口中短期返回。 */
export interface MobilePairing {
  /** 配对身份。 */
  id: string;
  /** 地址和一次性秘密的二维码载荷。 */
  qr: string;
  /** 手动输入的六位短码。 */
  code: string;
  /** 五分钟有效期的结束时间。 */
  expiresAt: string;
  /** 候选设备及凭据摘要指纹，供桌面人工核对。 */
  device: { id: string; name: string; fingerprint: string } | null;
  /** 用户确认状态。 */
  status: 'waiting' | 'pending' | 'approved' | 'rejected';
}

/** 桌面的移动连接设置快照。 */
export interface MobileSettingsSnapshot {
  /** 用户期望的连接配置。 */
  configuration: MobileConfiguration;
  /** 实际接入状态，只有已确认 Serve 后才是在线。 */
  status: 'disabled' | 'starting' | 'online' | 'error';
  /** 不含令牌的 HTTPS 地址。 */
  url: string | null;
  /** 可公开的错误说明。 */
  error: string | null;
  /** 当前配对请求。 */
  pairing: MobilePairing | null;
  /** 可逐台撤销的设备列表；短指纹与手机连接页一致。 */
  devices: Array<MobileDevice & { fingerprint: string }>;
}

# Grok Build 订阅接入

安装官方 Grok Build CLI 后，在「设置 → 模型供应商 → Grok Build」选择「登录 Grok」。由 CLI 打开官方授权页。授权完成后，Zeus 从 ACP（Agent 客户端协议）读取模型目录和推理档位。CLI 会把 OAuth 凭据保存在 Zeus 的独立 Grok 目录中，模型派发也使用这份凭据。 [Grok Build 安装与登录](https://docs.x.ai/build/overview)

```mermaid
flowchart LR
    settings["模型供应商"] -->|登录 Grok| auth["官方 CLI 浏览器授权"]
    auth -->|授权完成| catalog["读取账号模型"]
    auth -->|取消或失败| settings
    catalog -->|选择模型并发送| acp["共享 ACP 会话编排"]
    acp -->|工具请求| approval["Zeus 审批或提问"]
    approval -->|回写答复| acp
    acp -->|终态和已上报用量| store["会话历史与用量账本"]
    linkStyle 0,1,3 stroke:#d97706,stroke-width:2px
```

- Grok 和 Antigravity 共用 ACP 连接、取消、审批与会话恢复。Grok 的模型身份随派发冻结，重开会话使用原生会话 ID，未确认终态的轮次保留待核对状态。
- 用量账本记录 Grok 可确认的整轮 Token，实时上下文占用按独立回执读取。官方额度在 CLI 提供时显示。订阅费用采用现有的缺价状态。 [Grok ACP 实现](https://github.com/xai-org/grok-build/tree/main/crates/codegen/xai-grok-shell/src)
- Grok CLI 1.0.0 的握手报告图片输入不可用。任务阶段使用现有可选运行时，Grok 适用于普通会话和任务会话。Grok 自带工具、Zeus 工具与插件能力以当前会话目录为准。

## 接入证据

| 环境 | 已观察结果 |
| --- | --- |
| 本机 macOS arm64，Grok CLI 1.0.0 | `initialize` 返回 ACP 协议版本 1 和 Grok 登录方式。回执声明支持加载、恢复会话和嵌入上下文。未获授权的 `session/new` 返回 `Authentication required`。 |
| Zeus 源码 | 已接入订阅面板、模型选择、原生会话和共享账本。TypeScript 类型检查和改动文件的 ESLint 检查通过。已授权模型目录、真实发送、恢复、审批回写、订阅额度与桌面界面待运行验证。 |

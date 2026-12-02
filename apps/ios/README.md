# Zeus iPhone

原生 Swift / SwiftUI 客户端，最低 iOS 17，无第三方 Swift 包。Mac 保存业务数据并执行 Agent；手机用于查看项目和任务、创建编辑任务、预览并确认推送、继续会话、处理审批与问题，以及查看过程和差异。

## 安装到自己的 iPhone

1. 安装完整 Xcode 16 或更新版本及 iOS SDK。仅 Command Line Tools 不能构建 iPhone App。
2. 打开 `apps/ios/Zeus.xcodeproj`，选择 `ZeusMobileTest`。
3. 在 Signing & Capabilities 选择自己的 Personal Team，保留 Automatic Signing；必要时改成自己的唯一 Bundle Identifier。
4. 连接 iPhone，按系统提示开启开发者模式、信任开发者，在 Xcode 选择真机并运行。

免费 Apple 账号的个人签名有效期为七天，到期需用 Xcode 重新签名安装。不要通过删除 App 来续签，以免丢失本机草稿。参考 [Apple 账号能力说明](https://developer.apple.com/help/account/basics/about-your-developer-account)。

## 配对

1. Mac 与 iPhone 都安装 Tailscale，登录同一网络；Mac 保持 Zeus 运行。
2. 在 Mac 的“设置 → 运行时 → 移动设备”启用连接。默认本机端口 `43127`、HTTPS 端口 `8443`，占用时选择其他非特权端口。首次使用须在 Tailscale 中授权 HTTPS；参见 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)。
3. Mac 添加设备，手机扫码；也可输入 Mac 显示的 HTTPS 地址与六位码。配对五分钟过期，五次错误后须在 Mac 重新生成。
4. 核对两端显示的设备名称和指纹，在 Mac 点击允许。每台手机单独配对和撤销。

网关仅监听 `127.0.0.1`，不直接暴露桌面接口。只配置独立 Serve 端口，不启用 Funnel，也不重置既有代理。Tailscale 状态无法核对、端口被占用或授权保存失败时关闭接入，并在桌面显示原因。修改 Mac 地址或 HTTPS 端口后，手机需重新配对。

## 使用边界

- 前台打开会话时，回复和思考在同一条消息中实时更新。查看早期消息时保留滚动位置。
- 锁屏或进入后台会关闭连接。回到前台时按已读事件序号补齐，事件已过期时从快照和历史分页恢复。
- 离线只能读取缓存和保存正文草稿，不能提交任务、发送消息或批准操作。
- 写请求发送前保存原操作身份。“连接 → 待确认操作”用于检查 Mac 回执。明确收到结果后会释放本机记录。Mac 没有回执时，先在 Mac 核对实际状态，再在 iPhone 清除该记录。
- 凭据保存在当前设备钥匙串，Mac 仅保存摘要。缓存原子写入、排除备份，iPhone 锁屏后受系统文件保护。审批与秘密回答只驻留内存。
- 任务推送沿用 Mac 已配置的 Agent、模型和技能。执行环境可以选择项目目录、独立任务环境或 Mac 上可用的任务分支。任务编辑发生冲突时，先核对 Mac 最新版本，再合并手机修改。
- 会话输入栏可保存模型、思考强度、速度和权限。权限变化会同步到当前执行。待发送消息可以编辑、删除；活动轮次可接收队首引导。
- 原生界面单独维护，优点是系统导航、相机、安全输入与钥匙串可直接使用；代价是需要同步维护移动展示协议，且 Mac 与 Tailscale 必须在线才能操作。

## TestFlight 外测资料

在 GitHub Actions 打开 **iOS TestFlight** 工作流，选择默认分支并勾选「签名并上传到 App Store Connect」。工作流使用团队的 `APPLE_TEAM_ID`、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER`、`APPLE_API_KEY_P8` secrets，API 密钥需要签名及上传权限。先在 Apple 后台建立与工程 Bundle ID 相同的 iOS App 记录；已有记录使用其他标识时，将仓库变量 `IOS_BUNDLE_ID` 设为该标识。

构建处理完毕后，在 App Store Connect 的 TestFlight 中为外部群组选择该构建，填写测试资料并提交 Beta App Review。外测获批并向该组开放后，在群组中启用公开链接，使用 Apple 提供的 `https://testflight.apple.com/join/…` 地址邀请用户。[Apple 外部测试说明](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/)

仅需归档时，手动运行时保留「上传」未勾选，或推送以 `ios-archive-` 开头的 Git 标签。工作流会保存未签名的 `.xcarchive`，可下载并解压后用 Xcode Organizer 查看。

**Beta App 描述**　Zeus 让你在 iPhone 上继续 Mac 上的工作。配对后可以查看项目和任务、继续会话，也可以在手机上回答问题和确认审批。需要 iOS 17 或更高版本，并保持运行 Zeus 的 Mac 在线。

**给审核员的说明**　iPhone 和 Mac 须连接同一 Tailscale 网络。在 Mac 的 Zeus「设置 → 运行时 → iPhone 移动设备」启用连接并添加设备。在 iPhone 点「扫描 Mac 上的二维码」，或手动输入 Mac 显示的 HTTPS 地址和六位配对码。在 Mac 确认后，iPhone 会显示「概览」「项目」「会话」「连接」。配对码五分钟有效，应在配对时生成。

发布负责人在 App Store Connect 填写实际接收反馈的邮箱、审核联系人的姓名、邮箱和电话，并安排审核期间可用的配对环境。[Apple 外测资料说明](https://developer.apple.com/help/app-store-connect/test-a-beta-version/provide-test-information/)

## 验证入口

在仓库根目录执行：

```bash
pnpm verify:publish
pnpm verify:integration-command
xcodebuild -project apps/ios/Zeus.xcodeproj -scheme ZeusMobileTest -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath .tmp/ios-build CODE_SIGNING_ALLOWED=NO build
```

集成探针使用临时 SQLite、真实 Core、HTTP 与 WebSocket，只替换 Tailscale 系统调用，不启动真实 Provider。它不能替代真机、系统相机、免费签名、真实 HTTPS 或 Tailscale 网络验收。

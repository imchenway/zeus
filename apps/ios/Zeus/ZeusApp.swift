import SwiftUI
import VisionKit

/// iPhone 入口；业务执行始终留在 Mac。
@main struct ZeusApp: App {
    /// 当前安装的连接状态及系统场景生命周期。
    @State private var store = MobileStore()
    @Environment(\.scenePhase) private var scenePhase

    /// 原生导航随配对状态切换，后台不保活。
    var body: some Scene {
        WindowGroup {
            Group {
                if store.connection == nil { PairingView() }
                else {
                    TabView {
                        NavigationStack { HomeView() }.tabItem { Label("概览", systemImage: "bolt.circle") }
                        NavigationStack { ProjectsView() }.tabItem { Label("项目", systemImage: "folder") }
                        NavigationStack { ConversationsView() }.tabItem { Label("会话", systemImage: "bubble.left.and.bubble.right") }
                        NavigationStack { ConnectionView() }.tabItem { Label("连接", systemImage: "network") }
                    }
                }
            }
            .environment(store)
            .tint(.indigo)
            .task { store.setActive(scenePhase == .active) }
            .onChange(of: scenePhase) { _, phase in store.setActive(phase == .active) }
            .alert("Zeus", isPresented: Binding(get: { store.notice != nil }, set: { if !$0 { store.notice = nil } })) {
                Button("知道了", role: .cancel) { store.notice = nil }
            } message: { Text(store.notice ?? "") }
        }
    }
}

/// 配对使用系统二维码扫描与始终可用的手工输入。
struct PairingView: View {
    /// 本页只在内存保留短期配对信息。
    @Environment(MobileStore.self) private var store
    @State private var address = ""
    @State private var code = ""
    @State private var deviceName = "我的 iPhone"
    @State private var scanning = false
    @State private var pairing: Task<Void, Never>?
    @State private var pairingError = ""

    /// 让用户明确知道连接哪台 Mac，以及批准前可核对的设备指纹。
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("先在两端登录同一 Tailscale 网络，然后在 Mac 的“设置 → 运行时 → 移动设备”启用连接并添加设备。")
                }
                Section("连接 Mac") {
                    Button { scanning = true } label: { Label("扫描 Mac 上的二维码", systemImage: "qrcode.viewfinder") }
                        .disabled(!DataScannerViewController.isSupported || pairing != nil)
                    TextField("HTTPS 地址", text: $address).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled().disabled(pairing != nil)
                    SecureField("六位配对码", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode).privacySensitive().disabled(pairing != nil)
                    TextField("设备名称", text: $deviceName).disabled(pairing != nil)
                    if pairing == nil {
                        Button("请求连接") { beginPairing() }.disabled(address.isEmpty || code.isEmpty || deviceName.trimmingCharacters(in: .whitespaces).isEmpty)
                    } else {
                        ProgressView(store.pairingStatus.isEmpty ? "正在连接…" : store.pairingStatus)
                        if !store.pairingFingerprint.isEmpty { LabeledContent("设备指纹", value: store.pairingFingerprint).font(.system(.body, design: .monospaced)) }
                        Button("取消", role: .cancel) { pairing?.cancel() }
                    }
                    if !pairingError.isEmpty { Text(pairingError).font(.footnote).foregroundStyle(.orange) }
                }
            }
            .navigationTitle("Zeus")
            .sheet(isPresented: $scanning) {
                NavigationStack {
                    QRScanner(receive: { value in
                        scanning = false
                        do {
                            let payload = try JSONDecoder().decode(JSONValue.self, from: Data(value.utf8))
                            guard payload["protocol"].text == mobileProtocolIdentity, !payload["code"].text.isEmpty else { throw MobileAPIError(status: 400, message: "这不是当前 Zeus 的配对二维码。") }
                            _ = try MobileAPI.validatedURL(payload["url"].text)
                            address = payload["url"].text; code = payload["code"].text
                            beginPairing()
                        } catch { pairingError = error.localizedDescription }
                    }, failure: { reason in scanning = false; pairingError = "相机暂不可用，请手工输入配对码。\n\(reason)" })
                    .ignoresSafeArea(edges: .bottom)
                    .navigationTitle("扫描配对码")
                    .toolbar { Button("取消") { scanning = false } }
                }
            }
            .onDisappear { pairing?.cancel() }
        }
    }

    /// 同时只允许一次配对请求，取消不提交任何批准动作。
    private func beginPairing() {
        guard pairing == nil else { return }
        pairingError = ""
        pairing = Task {
            defer { pairing = nil }
            do { try await store.pair(address: address, code: code, name: deviceName) }
            catch is CancellationError { }
            catch { if !Task.isCancelled { pairingError = error.localizedDescription } }
        }
    }
}

/// 使用系统视觉扫描器，不增加相机或二维码依赖。
struct QRScanner: UIViewControllerRepresentable {
    /// 首个二维码的接收回调。
    var receive: (String) -> Void
    /// 扫描启动失败时回到手动输入并给出原因。
    var failure: (String) -> Void

    /// 系统扫描委托，处理一次后立即停止。
    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        /// 当前回调与重复扫描门闩。
        let receive: (String) -> Void
        var delivered = false
        /// 绑定当前界面的结果接收器。
        init(receive: @escaping (String) -> Void) { self.receive = receive }
        /// 只识别二维码，重复帧不会重复发起配对。
        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !delivered else { return }
            for item in addedItems {
                if case .barcode(let barcode) = item, let value = barcode.payloadStringValue { delivered = true; dataScanner.stopScanning(); receive(value); return }
            }
        }
    }
    /// 每个扫描界面拥有独立委托状态。
    func makeCoordinator() -> Coordinator { Coordinator(receive: receive) }
    /// 相机权限由系统处理；不可用时仍可关闭并手输。
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced, recognizesMultipleItems: false, isGuidanceEnabled: true, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        do { try scanner.startScanning() } catch { Task { @MainActor in failure(error.localizedDescription) } }
        return scanner
    }
    /// SwiftUI 更新不重复启动相机。
    func updateUIViewController(_ controller: DataScannerViewController, context: Context) { }
    /// 关闭页面即释放扫描。
    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) { controller.stopScanning() }
}

/// 所有业务页面共用清楚可见的在线或缓存状态。
struct MacStatusView: View {
    /// 当前主机和最近缓存时间。
    @Environment(MobileStore.self) private var store
    /// 图标与文字同时表达状态，不仅依赖颜色。
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(store.online ? "已连接 \(store.connection?.name ?? "Mac")" : store.connecting ? "正在连接 Mac…" : "离线 · 仅阅读和保存草稿", systemImage: store.online ? "checkmark.circle" : "wifi.slash")
                .foregroundStyle(store.online ? Color.secondary : Color.orange)
            if !store.online, let date = store.cachedAt { Text("缓存时间：\(date.formatted(date: .abbreviated, time: .shortened))").font(.caption).foregroundStyle(.secondary) }
        }.font(.subheadline)
    }
}

/// 聚合需要用户处理的会话和最近任务。
struct HomeView: View {
    /// 来自同一 Mac 的业务清单。
    @Environment(MobileStore.self) private var store
    /// 前台事件会合并刷新此清单。
    var body: some View {
        List {
            Section { MacStatusView() }
            Section("待处理") {
                let attention = store.conversations.filter { $0["hasUnreadAttention"].flag || $0["hasPendingAsyncQuestion"].flag || !$0["pendingRequestKind"].text.isEmpty }
                if attention.isEmpty { Text(store.online ? "暂时没有待处理会话" : "没有已缓存的待处理会话").foregroundStyle(.secondary) }
                ForEach(attention, id: \.id) { conversation in ConversationLink(conversation: conversation) }
            }
            Section("最近任务") {
                if store.tasks.isEmpty { Text(store.online ? "还没有任务，在项目中创建。" : "没有已缓存的任务").foregroundStyle(.secondary) }
                ForEach(Array(store.tasks.sorted { $0["updatedAt"].text > $1["updatedAt"].text }.prefix(12)), id: \.id) { task in
                    NavigationLink { TaskDetailView(task: task) } label: { TaskRow(task: task) }
                }
            }
            if !store.conversations.isEmpty {
                Section("最近会话") {
                    ForEach(Array(store.conversations.prefix(8)), id: \.id) { conversation in ConversationLink(conversation: conversation) }
                }
            }
        }.navigationTitle("Zeus").refreshable { await store.refresh() }
    }
}

/// 项目入口保持与 Mac 相同的项目集合。
struct ProjectsView: View {
    /// 本机搜索只过滤当前已读项目。
    @Environment(MobileStore.self) private var store
    @State private var search = ""
    /// 系统列表与动态字体提供原生可访问导航。
    var body: some View {
        List {
            Section { MacStatusView() }
            ForEach(store.projects.filter { search.isEmpty || $0["name"].text.localizedCaseInsensitiveContains(search) }, id: \.id) { project in
                NavigationLink { ProjectDetailView(project: project) } label: {
                    VStack(alignment: .leading) { Text(project["name"].text); Text(project["description"].text).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
                }
            }
        }.navigationTitle("项目").searchable(text: $search, prompt: "搜索项目").refreshable { await store.refresh() }
    }
}

/// 项目内提供任务、会话和创建入口。
struct ProjectDetailView: View {
    /// 当前业务身份来自服务端，不以名称拼接写路径。
    let project: JSONValue
    @Environment(MobileStore.self) private var store
    @State private var newTask = false
    @State private var newConversation = false
    @State private var search = ""
    /// 创建入口和原有内容共享同一个项目范围。
    var body: some View {
        List {
            Section { MacStatusView() }
            Section("任务") {
                ForEach(store.tasks.filter { $0["projectId"].text == project.id && (search.isEmpty || $0["title"].text.localizedCaseInsensitiveContains(search) || $0["taskCode"].text.localizedCaseInsensitiveContains(search)) }, id: \.id) { task in
                    NavigationLink { TaskDetailView(task: task) } label: { TaskRow(task: task) }
                }
                Button("创建任务", systemImage: "plus") { newTask = true }
            }
            Section("会话") {
                ForEach(store.conversations.filter { $0["projectId"].text == project.id && (search.isEmpty || $0["title"].text.localizedCaseInsensitiveContains(search)) }, id: \.id) { conversation in ConversationLink(conversation: conversation) }
                Button("新建会话", systemImage: "square.and.pencil") { newConversation = true }.disabled(!store.online)
            }
        }.navigationTitle(project["name"].text)
            .searchable(text: $search, prompt: "搜索任务和会话")
            .refreshable { await store.refresh() }
            .sheet(isPresented: $newTask) { NavigationStack { TaskEditorView(projectId: project.id, task: nil) } }
            .sheet(isPresented: $newConversation) { NavigationStack { NewConversationView(project: project) } }
    }
}

/// 跨项目会话列表可搜索标题。
struct ConversationsView: View {
    /// 列表状态和本机筛选词。
    @Environment(MobileStore.self) private var store
    @State private var search = ""
    /// 所有会话入口都进入同一个快照驱动页面。
    var body: some View {
        List {
            Section { MacStatusView() }
            ForEach(store.conversations.filter { search.isEmpty || $0["title"].text.localizedCaseInsensitiveContains(search) }, id: \.id) { conversation in ConversationLink(conversation: conversation) }
        }.navigationTitle("会话").searchable(text: $search, prompt: "搜索会话").refreshable { await store.refresh() }
    }
}

/// 会话清单行同时呈现标题、状态和待处理提示。
struct ConversationLink: View {
    /// 稳定会话记录。
    let conversation: JSONValue
    /// 状态以中文短语显示，未知状态保留原值。
    var body: some View {
        NavigationLink { ConversationView(conversation: conversation) } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(conversation["title"].text.isEmpty ? "未命名会话" : conversation["title"].text).lineLimit(2)
                Text(conversation["pendingRequestKind"].text.isEmpty && !conversation["hasPendingAsyncQuestion"].flag ? statusText(conversation["status"].text) : "等待你处理").font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}

/// 连接页提供明确的回执恢复入口与本机断开。
struct ConnectionView: View {
    /// 当前授权与待查操作。
    @Environment(MobileStore.self) private var store
    @State private var confirmDisconnect = false
    @State private var checking: String?
    @State private var receiptOperation: MobilePendingOperation?
    @State private var receiptState = ""
    /// 不显示访问令牌，也不提供复制秘密的入口。
    var body: some View {
        List {
            Section {
                MacStatusView()
                Text(store.connection?.url ?? "").font(.footnote).textSelection(.enabled)
                if let connection = store.connection {
                    LabeledContent("设备指纹", value: String(MobileCredential.fingerprint(connection.token).prefix(12))).font(.footnote)
                }
                if let issue = store.connectionIssue { Text(issue).font(.footnote).foregroundStyle(.orange) }
                Button("重新连接") { store.setActive(true) }.disabled(store.connecting)
            }
            Section("待确认操作") {
                if store.pending.isEmpty { Text("没有待确认操作").foregroundStyle(.secondary) }
                ForEach(store.pending) { operation in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(operation.path.contains("/messages") ? "发送消息" : operation.path.contains("/respond") ? "提交回答或审批" : "任务或会话操作")
                        Text(operation.issuedAt).font(.caption).foregroundStyle(.secondary)
                        if operation.reviewed == true { Text("已核对 · 结果待确认").font(.caption).foregroundStyle(.secondary) }
                        Button(checking == operation.id ? "检查中…" : "检查 Mac 回执") {
                            checking = operation.id
                            Task {
                                defer { checking = nil }
                                do {
                                    let receipt = try await store.inspect(operation)
                                    if receipt.state == "not_found" || (receipt.state == "outcome_unknown_after_write" && operation.reviewed != true) {
                                        receiptState = receipt.state
                                        receiptOperation = operation
                                    }
                                    else { store.notice = receipt.message }
                                } catch { store.notice = error.localizedDescription }
                            }
                        }.disabled(!store.online || checking != nil)
                    }
                }
            }
            Section {
                Text("Mac 需保持运行。锁屏时暂停连接，重新打开后同步进度。").font(.footnote)
                Button("断开并清除本机缓存", role: .destructive) { confirmDisconnect = true }
            }
        }.navigationTitle("连接")
            .confirmationDialog("断开会清除本机草稿和待查记录；Mac 上的授权需在桌面撤销。", isPresented: $confirmDisconnect, titleVisibility: .visible) {
                Button("清除并断开", role: .destructive) { do { try store.disconnect() } catch { store.notice = error.localizedDescription } }
            }
            .confirmationDialog(receiptState == "not_found" ? "Mac 未找到回执。请先在 Mac 核对该操作。" : "Mac 已开始派发，结果未知。请在 Mac 核对后另行提交。", isPresented: Binding(get: { receiptOperation != nil }, set: { if !$0 { receiptOperation = nil } }), titleVisibility: .visible, presenting: receiptOperation) { operation in
                Button(receiptState == "not_found" ? "已核对，清除本机记录" : "已核对，保留回执", role: receiptState == "not_found" ? .destructive : nil) {
                    let state = receiptState
                    Task {
                        do { store.notice = try await store.reviewReceipt(operation, expectedState: state) }
                        catch { store.notice = error.localizedDescription }
                    }
                }
            }
    }
}

/// 常见业务状态使用用户可读名称，未知值不推断成成功。
func statusText(_ value: String) -> String {
    ["draft": "草稿", "ready": "待执行", "running": "进行中", "active": "进行中", "idle": "空闲", "waiting_input": "等待输入", "waiting_confirmation": "等待确认", "completed": "已完成", "failed": "失败", "paused": "已暂停", "cancelled": "已取消", "interrupted": "已中断", "in_progress": "进行中", "pending": "待处理"][value] ?? value
}

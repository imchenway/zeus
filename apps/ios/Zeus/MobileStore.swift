import Foundation
import Observation

/// 旧安装通过同一份受保护缓存识别，可在更新后继续使用原授权。
let mobileCacheFilename = "mobile-cache.json"

/// 已读内容及读取时间；缓存从不成为写操作的依据。
struct MobileCachedRead: Codable {
    /// 原始业务结果与本机读取时间。
    var value: JSONValue
    var date: Date
}

/// 当前 Mac 的本地副本，不保存设备令牌或审批回答。
struct MobileCache: Codable {
    /// 缓存绑定已认证的主机，禁止串用不同 Mac 的业务身份。
    var hostId: String
    var reads: [String: MobileCachedRead] = [:]
    var drafts: [String: String] = [:]
    var pending: [MobilePendingOperation] = []
}

/// 草稿与消息缓存独立写盘，沿用相同的数据保护和主机隔离。
private struct MobileDraftCache: Codable {
    var hostId: String
    var drafts: [String: String]
}

/// 前台连接、受保护缓存和操作回执共用一个原生状态容器。
@MainActor @Observable final class MobileStore {
    /// 钥匙串连接和可见网络状态。
    private(set) var connection: MobileConnection?
    private(set) var online = false
    private(set) var connecting = false
    private(set) var revision = 0
    /// 会话失效与连接恢复独立于首页列表读取。
    private(set) var conversationRevision = 0
    private(set) var connectionRevision = 0
    /// 根据主机能力协商，旧主机继续使用快照更新。
    private(set) var conversationStreaming = false
    private(set) var transcriptPlacements = false
    private(set) var inheritsNextTurnSettings = false
    private(set) var connectionIssue: String?
    /// 首页的有界业务清单。
    private(set) var projects: [JSONValue] = []
    private(set) var tasks: [JSONValue] = []
    private(set) var conversations: [JSONValue] = []
    /// 错误可由界面消除；网络状态仍独立保留。
    var notice: String?
    var pairingStatus = ""
    var pairingFingerprint = ""
    /// 本机缓存与非自动重放的未决操作身份。
    private var cache: MobileCache?
    private var draftValues: [String: String] = [:]
    private var changedDraftKeys = Set<String>()
    private var retryDraftRead = false
    private var draftSaveTask: Task<Void, Never>?
    private var foregroundTask: Task<Void, Never>?
    private var refreshTask: Task<Void, Never>?
    private var socket: URLSessionWebSocketTask?
    private var conversationSocket: URLSessionWebSocketTask?
    private var active = false
    private var connectionAttempt = UUID()
    private var inFlight = Set<String>()
    private var listsInvalidated = false
    /// 合并手动刷新与实时刷新，避免慢响应覆盖后来状态。
    private var refreshing = false
    private var refreshAgain = false

    /// 初始化只读取本机钥匙串和缓存，网络由场景前台状态启动。
    init() {
        connection = MobileCredential.load()
        loadCache()
    }

    /// 未决列表仅用于检查结果，没有自动提交入口。
    var pending: [MobilePendingOperation] { cache?.pending ?? [] }
    /// 最近一次首页成功读取时间用于清楚标识离线副本。
    var cachedAt: Date? { cache?.reads.filter { $0.key.hasPrefix("/api/tasks?") }.values.map(\.date).max() }

    /// 进入前台时握手和恢复；锁屏后停止实时任务。
    func setActive(_ value: Bool) {
        if !value { flushDrafts() }
        active = value
        connectionAttempt = UUID()
        foregroundTask?.cancel()
        foregroundTask = nil
        refreshTask?.cancel()
        refreshTask = nil
        listsInvalidated = false
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        conversationSocket?.cancel(with: .goingAway, reason: nil)
        conversationSocket = nil
        online = false
        connecting = false
        if value {
            connectionIssue = nil
            if connection == nil { connection = MobileCredential.load(); loadCache() }
            else if cache == nil || (retryDraftRead && changedDraftKeys.isEmpty) { loadCache() }
            else if retryDraftRead { flushDrafts() }
            if connection != nil { foregroundTask = Task { await connectLoop() } }
        }
    }

    /// 进入会话时先显示最近一次已读快照，以其游标恢复后续内容。
    func cachedRead(_ path: String) -> JSONValue? { cache?.reads[path]?.value }

    /// 前台只保留当前会话流，切换页面时关闭原连接。
    func openConversationEvents(projectId: String, conversationId: String) throws -> URLSessionWebSocketTask {
        guard active, online, conversationStreaming, let connection else { throw CancellationError() }
        conversationSocket?.cancel(with: .goingAway, reason: nil)
        let path = "/mobile/conversation-events?projectId=\(pathSegment(projectId))&conversationId=\(pathSegment(conversationId))"
        let stream = try MobileAPI(connection: connection).events(path, maximumMessageSize: 1024 * 1024)
        conversationSocket = stream
        return stream
    }

    /// 清理已结束的当前连接，旧页面不能关闭新页面的流。
    func closeConversationEvents(_ stream: URLSessionWebSocketTask) {
        stream.cancel(with: .goingAway, reason: nil)
        if conversationSocket === stream { conversationSocket = nil }
    }

    /// 扫码与手输共用配对逻辑；用户须在 Mac 核对指纹并批准。
    func pair(address: String, code: String, name: String) async throws {
        let url = try MobileAPI.validatedURL(address)
        var candidate = try MobileCredential.generate(url: url.absoluteString)
        let api = MobileAPI(connection: candidate)
        let digest = MobileCredential.fingerprint(candidate.token)
        pairingFingerprint = String(digest.prefix(12))
        pairingStatus = "请在 Mac 核对设备指纹并允许连接。"
        defer { pairingStatus = ""; pairingFingerprint = "" }
        _ = try await api.request("/mobile/pair", method: "POST", body: .object(["code": .string(code.trimmingCharacters(in: .whitespacesAndNewlines)), "deviceId": .string(candidate.deviceId), "name": .string(name), "credentialHash": .string(digest)]), authenticated: false)
        let deadline = Date().addingTimeInterval(300)
        while Date() < deadline {
            try Task.checkCancellation()
            let result = try await api.request("/mobile/pair/status")
            if result["status"].text == "rejected" { throw MobileAPIError(status: 403, message: "Mac 已拒绝此次连接。") }
            if result["status"].text == "approved" {
                guard result["deviceId"].text == candidate.deviceId else { throw MobileAPIError(status: 409, message: "批准的设备身份不一致，请重新配对。") }
                let session = try await api.request("/mobile/session")
                try validateSession(session, connection: candidate)
                candidate.hostId = session["hostId"].text
                candidate.name = session["name"].text
                try Task.checkCancellation()
                try MobileCredential.save(candidate)
                connection = candidate
                loadCache()
                setActive(active)
                return
            }
            try await Task.sleep(for: .seconds(2))
        }
        throw MobileAPIError(status: 408, message: "配对已过期，请在 Mac 重新生成配对码。")
    }

    /// 在线查询失败时仅为允许缓存的读取返回副本；写操作仍禁用。
    func read(_ path: String, cached: Bool = true) async throws -> JSONValue {
        guard let connection else { throw MobileAPIError(status: 401, message: "请先连接 Mac。") }
        if online {
            do {
                let value = try await MobileAPI(connection: connection).request(path)
                try Task.checkCancellation()
                guard self.connection?.deviceId == connection.deviceId else { throw CancellationError() }
                if cached { rememberRead(value, at: path) }
                return value
            } catch {
                if Task.isCancelled || self.connection?.deviceId != connection.deviceId { throw CancellationError() }
                if let failure = error as? MobileAPIError, failure.status != 0 {
                    if failure.status == 401 || (failure.status == 503 && failure.code == "ZEUS_MOBILE_REQUEST_REJECTED") {
                        online = false
                        socket?.cancel(with: .goingAway, reason: nil)
                    }
                    throw error
                }
                online = false
                socket?.cancel(with: .goingAway, reason: nil)
                if !cached || cache?.reads[path] == nil { throw error }
            }
        }
        guard cached, let value = cache?.reads[path]?.value else { throw MobileAPIError(status: 0, message: "当前离线，尚未缓存此内容。请连接 Mac 后读取。") }
        return value
    }

    /// 只缓存可离线回看的投影，不保存实时待办或原始回答。
    func rememberRead(_ value: JSONValue, at path: String) {
        cache?.reads[path] = MobileCachedRead(value: value, date: Date())
        trimReads()
        do { try saveCache() } catch { notice = "内容已读取，但本机缓存保存失败：\(error.localizedDescription)" }
    }

    /// 只读 POST 用于任务预览和会话位置核对。
    func query(_ path: String, input: JSONValue) async throws -> JSONValue {
        guard online, let connection else { throw MobileAPIError(status: 0, message: "请连接 Mac 后读取。") }
        let result = try await MobileAPI(connection: connection).request(path, method: "POST", body: input)
        try Task.checkCancellation()
        guard self.connection?.deviceId == connection.deviceId else { throw CancellationError() }
        return result
    }

    /// 先持久化操作身份再发送一次；网络异常保留身份供查询，绝不自动重发。
    func mutate(_ path: String, method: String = "POST", input: JSONValue, expectedRevision: Int? = nil) async throws -> JSONValue {
        guard online, let connection else { throw MobileAPIError(status: 0, message: "当前离线，仅可阅读缓存和保存草稿。") }
        let digest = try MobilePendingOperation.digest(input: input, revision: expectedRevision, token: connection.token)
        guard !pending.contains(where: { $0.path == path && $0.method == method && $0.reviewed != true && ($0.intentDigest == nil || $0.intentDigest == digest) }) else {
            throw MobileAPIError(status: 409, message: "这项提交仍有待确认回执。请先到“连接”核对结果。")
        }
        guard pending.count < 100 else { throw MobileAPIError(status: 409, message: "请先检查未确认操作，再继续提交。") }
        let operation = MobilePendingOperation(id: UUID().uuidString.lowercased(), method: method, path: path, issuedAt: ISO8601DateFormatter().string(from: Date()), intentDigest: digest)
        cache?.pending.append(operation)
        do { try saveCache() } catch { cache?.pending.removeAll { $0.id == operation.id }; throw error }
        inFlight.insert(operation.id)
        defer { inFlight.remove(operation.id) }
        let body: JSONValue = .object(["operationId": .string(operation.id), "issuedAt": .string(operation.issuedAt), "expectedRevision": expectedRevision.map { .number(Double($0)) } ?? .null, "input": input])
        do {
            let value = try await MobileAPI(connection: connection).request(path, method: method, body: body)
            guard self.connection?.deviceId == connection.deviceId else { throw CancellationError() }
            finish(operation.id)
            scheduleRefresh()
            return value
        } catch {
            if let failure = error as? MobileAPIError, (400..<500).contains(failure.status), !failure.code.localizedCaseInsensitiveContains("unknown"), !failure.code.localizedCaseInsensitiveContains("pending") {
                // HTTP 错误不能替代派发结论；先查原始账本，再移除确定未执行的身份。
                let receipt = try? await MobileAPI(connection: connection).request("/mobile/operations/\(operation.id)")
                if let receipt, ["not_found", "failed_before_write", "explicitly_rejected"].contains(receipt["state"].text), self.connection?.deviceId == connection.deviceId { finish(operation.id) }
                if failure.status == 401 { online = false }
                throw error
            }
            throw MobileAPIError(status: 0, message: "尚未确认操作结果。请到“连接”检查回执，避免重复提交。\n\(error.localizedDescription)")
        }
    }

    /// 只查询当前设备的原始回执；未知、未找到和进行中都不触发重发。
    func inspect(_ operation: MobilePendingOperation) async throws -> (message: String, state: String) {
        guard !inFlight.contains(operation.id) else { return ("正在等待 Mac 响应。", "pending") }
        let result = try await read("/mobile/operations/\(operation.id)", cached: false)
        let state = result["state"].text
        switch state {
        case "accepted": finish(operation.id); await refresh(); return ("Mac 已接纳该操作。", state)
        case "explicitly_rejected", "failed_before_write": finish(operation.id); return ("操作未执行成功。请查看当前状态后重新发起。", state)
        case "not_found": return ("Mac 尚未找到回执。请先在 Mac 核对该操作。", state)
        case "outcome_unknown_after_write": return ("Mac 已开始派发，结果仍未知。请在 Mac 核对原操作。", state)
        default: return ("正在等待 Mac 确认操作结果。", state)
        }
    }

    /// 人工核对后再查一次，保留未知回执，并允许用户另行提交。
    func reviewReceipt(_ operation: MobilePendingOperation, expectedState: String) async throws -> String {
        let result = try await inspect(operation)
        guard result.state == expectedState else { return result.message }
        if result.state == "not_found" {
            finish(operation.id)
            return "已清除本机记录。"
        }
        if result.state == "outcome_unknown_after_write", let index = cache?.pending.firstIndex(where: { $0.id == operation.id }) {
            cache?.pending[index].reviewed = true
            do { try saveCache() } catch { cache?.pending[index].reviewed = operation.reviewed; throw error }
            return "已标记核对。原回执会保留，可另行提交。"
        }
        return result.message
    }

    /// 清理一项已确认结果的身份；磁盘失败会在界面明确说明。
    private func finish(_ id: String) {
        cache?.pending.removeAll { $0.id == id }
        do { try saveCache() } catch { notice = "操作结果已确认，但本机记录更新失败：\(error.localizedDescription)" }
    }

    /// 普通正文草稿保留在受保护缓存，审批和秘密回答不调用此入口。
    func draft(_ key: String) -> String { draftValues[key] ?? "" }
    func saveDraft(_ key: String, text: String) {
        guard cache != nil, text != draft(key) else { return }
        draftValues[key] = text.isEmpty ? nil : text
        changedDraftKeys.insert(key)
        draftSaveTask?.cancel()
        if text.isEmpty { flushDrafts(); return }
        draftSaveTask = Task {
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            flushDrafts()
        }
    }

    /// 连续输入合并写入，提交清空或离开前台时立即保存。
    private func flushDrafts() {
        draftSaveTask?.cancel()
        draftSaveTask = nil
        guard !changedDraftKeys.isEmpty, let hostId = cache?.hostId else { return }
        do {
            let url = try cacheURL("mobile-drafts.json")
            var values = draftValues
            if retryDraftRead, let saved = try readDraftFile(url), saved.hostId == hostId {
                values = saved.drafts
                for key in changedDraftKeys { values[key] = draftValues[key] }
            }
            try writeProtected(MobileDraftCache(hostId: hostId, drafts: values), to: url)
            draftValues = values
            cache?.drafts = [:]
            changedDraftKeys.removeAll()
            retryDraftRead = false
        } catch { notice = "草稿尚未保存到本机：\(error.localizedDescription)" }
    }

    /// 手动刷新恢复列表；接口失败不把已有内容清空。
    func refresh() async {
        if refreshing { refreshAgain = true; return }
        refreshing = true
        defer {
            refreshing = false
            if refreshAgain { refreshAgain = false; scheduleRefresh() }
        }
        do {
            let projectValue = try await read("/api/projects")
            var taskRows: [JSONValue] = []
            var choices: [JSONValue] = []
            // ponytail: 个人项目逐个读取，项目很多时再增加服务端聚合查询。
            for project in projectValue.values {
                try Task.checkCancellation()
                async let projectTasks = read("/api/tasks?projectId=\(pathSegment(project.id))")
                async let projectChoices = read("/api/projects/\(pathSegment(project.id))/conversation-choice-groups")
                let (taskValue, result) = try await (projectTasks, projectChoices)
                taskRows += taskValue.values
                choices += result["choices"].values
            }
            try Task.checkCancellation()
            projects = projectValue.values
            tasks = taskRows
            conversations = choices.sorted { $0["updatedAt"].text > $1["updatedAt"].text }
            revision += 1
        } catch is CancellationError { } catch {
            if online { notice = error.localizedDescription }
        }
    }

    /// 断开只清本机；用户仍可在 Mac 撤销这台设备的授权。
    func disconnect() throws {
        try MobileCredential.remove()
        let wasActive = active
        setActive(false)
        connection = nil
        cache = nil
        draftValues = [:]
        changedDraftKeys.removeAll()
        retryDraftRead = false
        projects = []; tasks = []; conversations = []
        for filename in [mobileCacheFilename, "mobile-drafts.json"] {
            let url = try cacheURL(filename)
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        }
        active = wasActive
    }

    /// 前台断线后退避重连；握手后恢复目录，当前会话用自己的游标补齐。
    private func connectLoop() async {
        var delay = 1
        while !Task.isCancelled && active, let connection {
            connecting = true
            do {
                let api = MobileAPI(connection: connection)
                let session = try await api.request("/mobile/session")
                try validateSession(session, connection: connection)
                try Task.checkCancellation()
                let stream = try api.events()
                socket = stream
                defer { stream.cancel(with: .goingAway, reason: nil) }
                let handshake = try await MobileAPI.receiveEvent(stream)
                guard handshake["type"].text == "connected", handshake["protocol"].text == mobileProtocolIdentity else {
                    throw MobileAPIError(status: 409, message: "Mac 实时接口版本不匹配，请更新两端应用。")
                }
                try Task.checkCancellation()
                conversationStreaming = session["conversationStreaming"].flag
                transcriptPlacements = session["transcriptPlacements"].flag
                inheritsNextTurnSettings = session["inheritsNextTurnSettings"].flag
                online = true
                connecting = false
                connectionIssue = nil
                delay = 1
                connectionRevision += 1
                scheduleRefresh()
                let heartbeat = Task {
                    do {
                        while !Task.isCancelled { try await Task.sleep(for: .seconds(15)); _ = try await api.request("/mobile/session") }
                    } catch { stream.cancel(with: .goingAway, reason: nil) }
                }
                defer { heartbeat.cancel() }
                while !Task.isCancelled {
                    let event = try await MobileAPI.receiveEvent(stream)
                    try Task.checkCancellation()
                    let type = event["type"].text
                    let updatesLists = !["conversation.item.delta", "conversation.tokenUsage.changed", "conversation.sessionMetrics.changed"].contains(type)
                    if updatesLists || !conversationStreaming { scheduleRefresh(updateLists: updatesLists) }
                }
            } catch {
                if Task.isCancelled { return }
                online = false
                connecting = false
                if let failure = error as? MobileAPIError, failure.status == 401 || failure.status == 409 { connectionIssue = failure.message; return }
                connectionIssue = "无法连接 Mac。请确认 Zeus 正在运行，且两端 Tailscale 已连接。"
            }
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(delay * 2, 15)
        }
    }

    /// 合并高频事件，流式正文不触发全量项目读取。
    private func scheduleRefresh(updateLists: Bool = true) {
        listsInvalidated = listsInvalidated || updateLists
        guard active, refreshTask == nil else { return }
        let attempt = connectionAttempt
        refreshTask = Task {
            do { try await Task.sleep(for: .seconds(1)); try Task.checkCancellation() } catch { return }
            guard attempt == connectionAttempt else { return }
            refreshTask = nil
            conversationRevision += 1
            if listsInvalidated { listsInvalidated = false; await refresh() }
        }
    }

    /// 主机身份和协议任一变化均停止业务调用，避免缓存与新主机混用。
    private func validateSession(_ value: JSONValue, connection: MobileConnection) throws {
        guard value["protocol"].text == mobileProtocolIdentity, !value["hostId"].text.isEmpty else { throw MobileAPIError(status: 409, message: "Mac 与手机版本不匹配，请更新两端应用。") }
        if let hostId = connection.hostId, hostId != value["hostId"].text { throw MobileAPIError(status: 401, message: "Mac 身份已变化，请断开并重新配对。") }
    }

    /// 缓存上限只淘汰可重新读取的内容，绝不淘汰草稿与未决操作。
    private func trimReads() {
        guard var current = cache else { return }
        while current.reads.count > 48 || ((try? JSONEncoder().encode(current.reads).count) ?? 0) > 12 * 1024 * 1024 {
            guard let oldest = current.reads.filter({ $0.key != "/api/projects" }).min(by: { $0.value.date < $1.value.date })?.key else { break }
            current.reads.removeValue(forKey: oldest)
        }
        cache = current
    }

    /// 当前安装只留一个 Mac 的副本，重新配对不同主机自动隔离。
    private func loadCache() {
        guard let hostId = connection?.hostId else { return }
        do {
            let url = try cacheURL()
            if FileManager.default.fileExists(atPath: url.path) {
                let saved = try JSONDecoder().decode(MobileCache.self, from: Data(contentsOf: url))
                cache = saved.hostId == hostId ? saved : MobileCache(hostId: hostId)
            } else { cache = MobileCache(hostId: hostId) }
        } catch {
            cache = nil
            notice = "无法读取本机缓存，原文件已保留，暂时不能提交操作。请解锁后重试；若需清除，可在连接页断开。\n\(error.localizedDescription)"
            return
        }
        do {
            let url = try cacheURL("mobile-drafts.json")
            let saved = try readDraftFile(url)
            draftValues = saved?.hostId == hostId ? (saved?.drafts ?? [:]) : (cache?.drafts ?? [:])
            retryDraftRead = false
            changedDraftKeys = Set((cache?.drafts ?? [:]).keys)
            if !changedDraftKeys.isEmpty { flushDrafts() }
        } catch {
            draftValues = cache?.drafts ?? [:]
            retryDraftRead = true
            notice = "本机草稿暂时无法读取：\(error.localizedDescription)"
        }
        let reads = cache?.reads ?? [:]
        if let directory = reads["/api/projects"] {
            projects = directory.value.values
        } else {
            // 旧安装可能只剩子列表，使用真实项目身份恢复离线导航。
            let ids = Set(reads.compactMap { path, entry -> String? in
                let prefix = "/api/tasks?projectId="
                if path.hasPrefix(prefix) { return String(path.dropFirst(prefix.count)).removingPercentEncoding }
                if path.hasSuffix("/conversation-choice-groups") || path.hasSuffix("/conversation-choices") {
                    return entry.value["projectId"].text
                }
                return nil
            })
            projects = ids.filter { !$0.isEmpty }.sorted().map { .object(["id": .string($0), "name": .string($0)]) }
        }
        tasks = projects.flatMap { cache?.reads["/api/tasks?projectId=\(pathSegment($0.id))"]?.value.values ?? [] }
        conversations = projects.flatMap {
            let path = "/api/projects/\(pathSegment($0.id))"
            return (cache?.reads[path + "/conversation-choice-groups"] ?? cache?.reads[path + "/conversation-choices"])?.value["choices"].values ?? []
        }.sorted { $0["updatedAt"].text > $1["updatedAt"].text }
    }

    /// 读取失败时保留原草稿文件，解锁后与本次编辑合并。
    private func readDraftFile(_ url: URL) throws -> MobileDraftCache? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        return try JSONDecoder().decode(MobileDraftCache.self, from: Data(contentsOf: url))
    }

    /// 系统应用支持目录是唯一缓存位置，不使用共享容器。
    private func cacheURL(_ filename: String = mobileCacheFilename) throws -> URL {
        let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return directory.appendingPathComponent(filename)
    }

    /// 原子写入并排除备份；iPhone 锁屏后内容不可读。
    private func saveCache() throws {
        guard let cache else { throw MobileAPIError(status: 0, message: "主机缓存尚未初始化。") }
        try writeProtected(cache, to: cacheURL())
    }

    private func writeProtected<T: Encodable>(_ value: T, to destination: URL) throws {
        var url = destination
        let data = try JSONEncoder().encode(value)
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: url, options: .atomic)
        #endif
        var resources = URLResourceValues()
        resources.isExcludedFromBackup = true
        try url.setResourceValues(resources)
    }
}

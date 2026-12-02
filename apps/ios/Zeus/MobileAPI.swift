import Foundation
import Security
import CryptoKit

/// 原生协议与 Mac 网关握手保持一致。
let mobileProtocolIdentity = "zeus-mobile-2026-09"

/// 一台 Mac 的连接凭据，只存入本机钥匙串。
struct MobileConnection: Codable, Sendable {
    /// HTTPS 地址、安装身份和高强度访问令牌。
    var url: String
    var deviceId: String
    var token: String
    /// 配对完成后从已认证主机获取的身份。
    var hostId: String?
    var name: String?
}

#if MOBILE_SOURCE_CHECK
/// 不启动 UI、网络或钥匙串的原生运行探针，验证身份归并与 HTTPS 边界。
@main enum MobileSourceCheck {
    /// 手工执行此入口不需要 iOS SDK，不能替代原生界面构建。
    static func main() throws {
        let valid = try MobileAPI.validatedURL("https://mac.tailnet.ts.net:8443")
        assert(valid.host == "mac.tailnet.ts.net")
        for address in ["http://mac.tailnet.ts.net:8443", "https://evil.invalid:8443", "https://user:secret@mac.tailnet.ts.net:8443", "https://mac.tailnet.ts.net:8443/path", "https://mac.tailnet.ts.net:8443?token=x"] {
            assert((try? MobileAPI.validatedURL(address)) == nil)
        }
        /// 相同正文属于不同 Provider 消息；活动条目只覆盖它自己的身份。
        let history = try JSONDecoder().decode(JSONValue.self, from: Data(#"[{"id":"a","sequence":1,"turnId":"t","providerItemId":"p1","role":"user","content":{"preview":"相同正文"}},{"id":"b","sequence":2,"turnId":"t","providerItemId":"p2","role":"user","content":{"preview":"相同正文"}},{"id":"c","sequence":3,"turnId":"t","providerItemId":"p3","role":"assistant","content":{"preview":"历史"},"assistantMessage":{"delivery":"async","questions":[{"title":"选择"}]}}]"#.utf8))
        let snapshot = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"activeTurn":{"id":"t","providerTurnId":"provider-t","activeItems":[{"id":"live","turnId":"t","providerItemId":"p3","itemType":"agentMessage","text":{"preview":"最新"},"payload":{"preview":"{\"phase\":\"final_answer\"}"}}]}}"#.utf8))
        let messages = mobileMessages(snapshot: snapshot, history: history.values)
        assert(messages.count == 3 && messages.filter { $0.role == "user" }.count == 2)
        assert(messages.last?.content.visibleText == "最新" && messages.last?.metadata["delivery"].text == "async" && messages.last?.providerTurnId == "provider-t")
        assert(pathSegment("a/b?c#d").contains("%2F"))
        print("原生来源检查通过：HTTPS 地址边界、消息身份归并、问题元数据与路径编码。")
    }
}
#endif

/// 可恢复的写操作身份；不会作为离线执行队列自动派发。
struct MobilePendingOperation: Codable, Identifiable, Sendable {
    /// 只保存身份、路径、方法和发起时间，不保留提交正文。
    var id: String
    var method: String
    var path: String
    var issuedAt: String
    /// 使用本安装密钥区分提交意图，旧记录没有摘要。
    var intentDigest: String?
    /// 用户在 Mac 核对过未知结果，原回执仍可继续查询。
    var reviewed: Bool?

    static func digest(input: JSONValue, revision: Int?, token: String) throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let data = try encoder.encode(JSONValue.array([input, revision.map { .number(Double($0)) } ?? .null]))
        let mac = HMAC<SHA256>.authenticationCode(for: data, using: SymmetricKey(data: Data(token.utf8)))
        return Data(mac).base64EncodedString()
    }
}

/// 可公开的接口错误，保留 HTTP 状态用于撤销和冲突处理。
struct MobileAPIError: LocalizedError, Sendable {
    /// 服务器状态和用户可读原因。
    let status: Int
    let message: String
    /// 服务端错误类别帮助区分结果未知与确定拒绝。
    var code: String = ""
    var errorDescription: String? { message }
}

/// 使用系统 HTTPS 和 WebSocket；不放宽证书验证，也不跟随携带凭据的重定向。
final class MobileHTTPDelegate: NSObject, URLSessionTaskDelegate, Sendable {
    /// 拒绝重定向，防止令牌被带往二维码指定主机之外。
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// 原生客户端只知道移动网关地址和设备凭据。
struct MobileAPI: Sendable {
    /// 本连接绑定的认证状态。
    let connection: MobileConnection
    /// 禁用系统 HTTP 缓存，离线内容由受保护缓存独立管理。
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 45
        configuration.timeoutIntervalForResource = 60
        configuration.urlCache = nil
        return URLSession(configuration: configuration, delegate: MobileHTTPDelegate(), delegateQueue: nil)
    }()
    /// 实时连接独立于普通 HTTP 请求的总时限，随前后台切换主动关闭。
    private static let eventSession = URLSession(configuration: .ephemeral, delegate: MobileHTTPDelegate(), delegateQueue: nil)

    /// 只接受无用户信息、查询和片段的 Tailnet HTTPS 根地址。
    static func validatedURL(_ text: String) throws -> URL {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              url.scheme == "https", let host = url.host, host.hasSuffix(".ts.net"),
              !host.contains(".."), url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, url.path.isEmpty || url.path == "/",
              url.port == nil || (1024...65535).contains(url.port!) else {
            throw MobileAPIError(status: 400, message: "请输入 Mac 显示的 Tailscale HTTPS 地址。")
        }
        return url
    }

    /// 读取或提交一次请求；写请求失败不会自动重放。
    func request(_ path: String, method: String = "GET", body: JSONValue? = nil, authenticated: Bool = true) async throws -> JSONValue {
        let request = try makeRequest(path, method: method, body: body, authenticated: authenticated)
        let (data, response) = try await Self.session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw MobileAPIError(status: 0, message: "Mac 未返回有效响应。") }
        let value = data.isEmpty ? JSONValue.null : (try? JSONDecoder().decode(JSONValue.self, from: data))
        guard (200..<300).contains(http.statusCode) else {
            let message = value?["message"].text ?? ""
            throw MobileAPIError(status: http.statusCode, message: message.isEmpty ? "请求失败（\(http.statusCode)）。请检查 Mac 与 Tailscale。" : message, code: value?["error"].text ?? "")
        }
        guard let value else { throw MobileAPIError(status: 0, message: "Mac 响应格式无效，请刷新确认操作结果。") }
        return value
    }

    /// 全局通知和会话正文以相同设备凭据建立各自的同源连接。
    func events(_ path: String = "/mobile/events", maximumMessageSize: Int = 16 * 1024) throws -> URLSessionWebSocketTask {
        var request = try makeRequest(path)
        var components = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!
        components.scheme = "wss"
        request.url = components.url
        let task = Self.eventSession.webSocketTask(with: request)
        task.maximumMessageSize = maximumMessageSize
        task.resume()
        return task
    }

    /// 解码单条网关帧，连接取消时由调用方保留已应用的内容。
    static func receiveEvent(_ stream: URLSessionWebSocketTask) async throws -> JSONValue {
        switch try await stream.receive() {
        case .string(let text): return try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
        case .data(let data): return try JSONDecoder().decode(JSONValue.self, from: data)
        @unknown default: throw MobileAPIError(status: 409, message: "无法识别会话实时内容。")
        }
    }

    /// 请求路径只能在当前 Mac 根地址内解析。
    private func makeRequest(_ path: String, method: String = "GET", body: JSONValue? = nil, authenticated: Bool = true) throws -> URLRequest {
        let base = try Self.validatedURL(connection.url)
        guard path.hasPrefix("/"), !path.hasPrefix("//"), let url = URL(string: path, relativeTo: base)?.absoluteURL, url.host == base.host, url.port == base.port else { throw MobileAPIError(status: 400, message: "请求地址无效。") }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if authenticated { request.setValue("Bearer \(connection.token)", forHTTPHeaderField: "Authorization") }
        if let body { request.httpBody = try JSONEncoder().encode(body) }
        return request
    }
}

/// 钥匙串保存个人设备凭据，不允许通过 iCloud 同步到另一设备。
enum MobileCredential {
    /// 当前测试 App 专用钥匙串服务名。
    static let service = "dev.hypha.zeus.ios.test.mobile"
    /// 安装标记随 App 容器删除，避免重装后继承系统可能保留的旧授权。
    private static let installationKey = "zeus.mobile.hasPairedInstallation"

    /// 为当前安装生成 256 位随机令牌，禁止使用 UUID 充当访问令牌。
    static func generate(url: String) throws -> MobileConnection {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw MobileAPIError(status: 0, message: "无法生成安全设备凭据。") }
        let token = Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return MobileConnection(url: url, deviceId: UUID().uuidString.lowercased(), token: token)
    }

    /// Mac 只保存这个摘要，令牌本体由手机持有。
    static func fingerprint(_ token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// 首次保存与更新分开，写入失败不会先删除已有凭据。
    static func save(_ connection: MobileConnection) throws {
        let data = try JSONEncoder().encode(connection)
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "connection"]
        let attributes: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let updated = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        let status = updated == errSecItemNotFound ? SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil) : updated
        guard status == errSecSuccess else { throw MobileAPIError(status: 0, message: "设备凭据未能写入钥匙串（\(status)）。") }
        UserDefaults.standard.set(true, forKey: installationKey)
    }

    /// 解锁后读取当前安装的已配对主机。
    static func load() -> MobileConnection? {
        let previousCache = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?.appendingPathComponent(mobileCacheFilename)
        guard UserDefaults.standard.bool(forKey: installationKey) || previousCache.map({ FileManager.default.fileExists(atPath: $0.path) }) == true else { return nil }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "connection", kSecReturnData as String: true]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(MobileConnection.self, from: data)
    }

    /// 清除本机连接；Mac 上的设备授权仍需由桌面撤销。
    static func remove() throws {
        let status = SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw MobileAPIError(status: 0, message: "无法清除钥匙串连接（\(status)）。") }
        UserDefaults.standard.removeObject(forKey: installationKey)
    }
}

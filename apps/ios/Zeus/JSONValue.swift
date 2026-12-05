import Foundation

/// 保留现有业务 JSON 的结构与未知字段，原生端不复制服务端的业务规则。
enum JSONValue: Codable, Sendable, Equatable {
    /// JSON 的六种合法类型。
    case object([String: JSONValue]), array([JSONValue]), string(String), number(Double), bool(Bool), null

    /// 解码接口结果，拒绝非 JSON 内容。
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode([String: JSONValue].self) { self = .object(value) }
        else { self = .array(try container.decode([JSONValue].self)) }
    }

    /// 编码既有接口要求的业务输入。
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .object(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .bool(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }

    /// 缺失字段保持空值，不捏造业务身份或状态。
    subscript(_ key: String) -> JSONValue { dictionary[key] ?? .null }
    /// 安全读取对象、数组和原始值。
    var dictionary: [String: JSONValue] { if case .object(let value) = self { return value }; return [:] }
    var values: [JSONValue] { if case .array(let value) = self { return value }; return [] }
    var text: String { if case .string(let value) = self { return value }; return "" }
    var flag: Bool { if case .bool(let value) = self { return value }; return false }
    var integer: Int { if case .number(let value) = self, value.isFinite, value >= Double(Int.min), value < Double(Int.max) { return Int(value) }; return 0 }
    /// 服务器返回的稳定记录身份。
    var id: String { self["id"].text }
    /// 需要检查复杂业务结果时展示完整原文。
    var formatted: String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return (try? encoder.encode(self)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
    }
    /// 结构化消息只提取可见正文，工具调用不伪装成普通回复。
    var visibleText: String {
        let raw = text.isEmpty ? self["preview"].text : text
        guard let data = raw.data(using: .utf8), let decoded = try? JSONDecoder().decode(JSONValue.self, from: data) else { return raw }
        if !decoded["displayText"].text.isEmpty { return decoded["displayText"].text }
        if !decoded["text"].text.isEmpty { return decoded["text"].text }
        if !decoded["content"].text.isEmpty { return decoded["content"].text }
        if case .string(let value) = decoded { return value }
        return raw
    }
}

/// 手机展示消息只保留正文、分页句柄和问题身份。
struct MobileMessage: Identifiable {
    /// 显示身份和位置来自 Mac 的会话条目。
    var id: String
    var position: Int?
    var turnId: String
    var providerItemId: String
    var providerTurnId: String
    var role: String
    var kind: String
    var content: JSONValue
    var metadata: JSONValue
    var questionResponse: JSONValue
    /// 新分段首条用户消息携带的模型切换事实。
    var routeSwitch: JSONValue = .null
    /// 活动条目的状态以 Mac 的投影为准。
    var status = ""
    var phase = ""
    /// 和桌面一样，只有已交付的可见正文才能接管活动思考。
    var isVisibleAssistantReply: Bool {
        role == "assistant" && kind != "reasoning" && status != "failed" && !metadata["operationHandoff"].flag
            && metadata["messageKind"].text != "question" && metadata["questions"].values.isEmpty
            && !visibleText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    /// Provider 原文或已归档摘要的全文句柄。
    var contentHandle: String {
        let source = metadata["reasoningTextSource"]
        if kind == "reasoning" && source["totalCharacters"].integer > source["readCharacters"].integer { return source["handle"].text }
        return content["truncated"].flag ? content["contentHandle"].text : ""
    }
    /// Codex 保留全部摘要分段，ACP 的思考按原文呈现。
    var visibleText: String {
        let raw = content.visibleText
        guard kind == "reasoning" else { return raw }
        if metadata["reasoningPresentation"].text == "process_text" {
            return metadata["liveTail"].text.isEmpty ? raw : metadata["liveTail"].text
        }
        let preview = content["preview"].text.data(using: .utf8).flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) } ?? .null
        for source in [metadata, preview] {
            for parts in [source["summary"], source["presentation"]["summarySegments"]] {
                let lines = parts.values.map { $0.text.isEmpty ? $0["text"].text : $0.text }.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
                if !lines.isEmpty { return lines.joined(separator: "\n\n") }
            }
        }
        guard case .object = preview else { return raw }
        return preview["text"].text.isEmpty ? preview["content"].text : preview["text"].text
    }
}

/// Mac 对显示位置的确认；空位置记录表示该身份已被明确删除。
struct MobilePlacementUpdate {
    let revision: Int
    let placement: JSONValue?
}

/// 历史、快照和实时条目共用 Mac 的显示身份，旧记录沿用 Provider 身份。
func mobileMessages(snapshot: JSONValue, history: [JSONValue], liveItems: [JSONValue] = [], answeredRequests: [JSONValue] = [], placements: [String: MobilePlacementUpdate] = [:]) -> [MobileMessage] {
    func placed(_ row: JSONValue) -> JSONValue? {
        let original = row["transcript"]["placement"]
        guard let update = placements[original["entryId"].text], update.revision >= original["placementRevision"].integer else { return row }
        guard let placement = update.placement else { return nil }
        var value = row.dictionary
        var transcript = row["transcript"].dictionary
        transcript["placement"] = placement
        value["transcript"] = .object(transcript)
        return .object(value)
    }
    let turns = snapshot["recentClosedTurns"].values + (snapshot["activeTurn"] == .null ? [] : [snapshot["activeTurn"]])
    var historyById: [String: JSONValue] = [:]
    for original in history + turns.flatMap({ [$0["openingUserMessage"], $0["completionOutput"]].filter { !$0.id.isEmpty } }) {
        if let row = placed(original) { historyById[row.id] = row }
    }
    var order: [String] = []
    var messages: [String: MobileMessage] = [:]
    var providerKeys: [String: String] = [:]
    for row in historyById.values.sorted(by: { $0["sequence"].integer < $1["sequence"].integer }) {
        if row["role"].text == "tool" || !row["toolPairId"].text.isEmpty { continue }
        let providerId = row["providerItemId"].text
        let id = mobileMessageId(row)
        if !providerId.isEmpty { providerKeys["\(row["turnId"].text):\(providerId)"] = id }
        if messages[id] == nil { order.append(id) }
        messages[id] = MobileMessage(id: id, position: mobileMessagePosition(row), turnId: row["turnId"].text, providerItemId: providerId, providerTurnId: row["providerTurnId"].text, role: row["role"].text, kind: row["reasoningSummary"].flag ? "reasoning" : row["phase"].text == "plan" ? "plan" : "message", content: row["content"], metadata: row["assistantMessage"], questionResponse: row["questionResponse"], routeSwitch: row["routeSwitch"], phase: row["phase"].text)
    }
    for original in snapshot["activeTurn"]["activeItems"].values + liveItems {
        guard let row = placed(original) else { continue }
        let type = row["itemType"].text
        let reasoning = ["reasoning", "analysis"].contains(type)
        guard reasoning || ["userMessage", "agentMessage", "assistantMessage", "assistant", "message", "commentary", "plan"].contains(type) else { continue }
        let providerKey = "\(row["turnId"].text):\(row["providerItemId"].text)"
        let id = providerKeys[providerKey] ?? mobileMessageId(row)
        providerKeys[providerKey] = id
        let previous = messages[id]
        let projected = row["metadata"]
        let payload = projected == .null ? row["payload"]["preview"].text.data(using: .utf8).flatMap { try? JSONDecoder().decode(JSONValue.self, from: $0) } ?? .null : projected
        if previous == nil { order.append(id) }
        let hasNewText = !row["text"]["preview"].text.isEmpty
        let content = hasNewText ? row["text"] : previous?.content ?? row["text"]
        var metadata = (previous?.metadata.dictionary ?? [:]).merging(payload.dictionary) { _, new in new }
        if reasoning && projected != .null && hasNewText {
            // 网关正文已合并当前摘要分段，旧分页摘要不能覆盖刚收到的文字。
            metadata.removeValue(forKey: "summary")
            metadata.removeValue(forKey: "presentation")
            if payload["liveTail"] == .null { metadata.removeValue(forKey: "liveTail") }
        }
        let providerTurnId = row["providerTurnId"].text.isEmpty ? (previous?.providerTurnId ?? snapshot["activeTurn"]["providerTurnId"].text) : row["providerTurnId"].text
        messages[id] = MobileMessage(id: id, position: mobileMessagePosition(row) ?? previous?.position, turnId: row["turnId"].text, providerItemId: row["providerItemId"].text, providerTurnId: providerTurnId, role: type == "userMessage" ? "user" : "assistant", kind: reasoning ? "reasoning" : type == "plan" ? "plan" : "message", content: content, metadata: .object(metadata), questionResponse: row["questionResponse"] == .null ? previous?.questionResponse ?? .null : row["questionResponse"], routeSwitch: row["routeSwitch"] == .null ? previous?.routeSwitch ?? .null : row["routeSwitch"], status: row["status"].text, phase: row["phase"].text)
    }
    for original in answeredRequests {
        guard let request = placed(original) else { continue }
        let entry = request["transcript"]["placement"]["entryId"].text
        let id = entry.isEmpty ? "answered:\(request.id)" : entry
        if messages[id] == nil { order.append(id) }
        messages[id] = MobileMessage(id: id, position: mobileMessagePosition(request), turnId: request["turnId"].text, providerItemId: "", providerTurnId: "", role: "user", kind: "answeredQuestion", content: .null, metadata: request, questionResponse: .null)
    }
    return order.compactMap { messages[$0] }.sorted { ($0.position ?? Int.max) < ($1.position ?? Int.max) }
}

/// 新旧投影共用持久身份，避免活动消息转存后被绘制两次。
func mobileMessageId(_ row: JSONValue) -> String {
    let entryId = row["transcript"]["placement"]["entryId"].text
    if !entryId.isEmpty { return entryId }
    let providerId = row["providerItemId"].text
    return providerId.isEmpty ? row.id : "\(row["turnId"].text):\(providerId)"
}

/// 未接纳的条目尚无正式位置，跟在已定位条目之后。
private func mobileMessagePosition(_ row: JSONValue) -> Int? {
    let value = row["transcript"]["placement"]["order"]
    return value == .null ? nil : value.integer
}

/// 当前会话已应用的游标与等待快照吸收的条目。
struct MobileConversationProgress {
    var generation = ""
    var sequence = 0
    /// nil 表示沿用快照，JSON null 表示实时事件已结束原轮次。
    var activeTurn: JSONValue?
    var turnSequence = 0
    private var items: [String: Item] = [:]

    private struct Item {
        var firstSequence: Int
        var sequence: Int
        var row: JSONValue
    }

    var visibleItems: [JSONValue] {
        items.values.sorted { $0.firstSequence < $1.firstSequence }.map(\.row)
    }

    /// 累计正文覆盖原条目；空进度和迟到更新保留已收到的内容。
    mutating func updateItem(_ value: JSONValue) {
        let id = mobileMessageId(value)
        guard !id.isEmpty else { return }
        let providerKey = "\(value["turnId"].text):\(value["providerItemId"].text)"
        let previous = items[id] ?? items[providerKey]
        let status = value["status"].text
        if let previous, ["completed", "failed", "interrupted"].contains(previous.row["status"].text), status == "in_progress" { return }
        var row = value.dictionary
        if let previous {
            if value["text"]["preview"].text.isEmpty { row["text"] = previous.row["text"] }
            if value["phase"].text.isEmpty { row["phase"] = previous.row["phase"] }
            if value["transcript"]["placement"]["entryId"].text.isEmpty { row["transcript"] = previous.row["transcript"] }
            var metadata = previous.row["metadata"].dictionary.merging(value["metadata"].dictionary) { _, new in new }
            if value["metadata"]["liveTail"] == .null && (status != "in_progress" || !value["text"]["preview"].text.isEmpty) { metadata.removeValue(forKey: "liveTail") }
            row["metadata"] = .object(metadata)
        }
        if providerKey != id { items.removeValue(forKey: providerKey) }
        items[id] = Item(firstSequence: previous?.firstSequence ?? sequence, sequence: sequence, row: .object(row))
    }

    /// 快照覆盖已物化的内容，保留它读取后才到达的事件及尚未入页的正文。
    mutating func adoptSnapshot(_ snapshot: JSONValue, history: [JSONValue], reset: Bool) {
        let nextGeneration = snapshot["eventStreamGeneration"].text
        let through = snapshot["throughEventSeq"].integer
        if (reset && (through < sequence || nextGeneration.isEmpty)) || (!generation.isEmpty && !nextGeneration.isEmpty && generation != nextGeneration) {
            self = MobileConversationProgress()
        }
        if !nextGeneration.isEmpty { generation = nextGeneration }
        sequence = max(sequence, through)
        if turnSequence <= through { activeTurn = nil }
        let active = snapshot["activeTurn"]["activeItems"].values
        let confirmed = Dictionary((history + active).map { (mobileMessageId($0), $0) }, uniquingKeysWith: { _, current in current })
        items = items.compactMapValues { item in
            if item.sequence > through { return item }
            let placementEpoch = item.row["transcript"]["placement"]["orderEpoch"]
            if placementEpoch != .null && placementEpoch != snapshot["orderEpoch"] { return nil }
            guard let saved = confirmed[mobileMessageId(item.row)] else { return item }
            let displayed = item.row["text"]["preview"].text
            let content = saved["content"] == .null ? saved["text"] : saved["content"]
            let preview = content["preview"].text
            guard content["truncated"].flag, displayed != preview, displayed.hasPrefix(preview) else { return nil }
            // 快照只保留预览时，留下已收到的完整前缀并接入正文续读句柄。
            var row = item.row.dictionary
            var text = content.dictionary
            text["preview"] = .string(displayed)
            row["text"] = .object(text)
            row["status"] = saved["status"] == .null ? .string("completed") : saved["status"]
            row["phase"] = saved["phase"]
            return Item(firstSequence: item.firstSequence, sequence: item.sequence, row: .object(row))
        }
    }
}

/// 所有动态路径段均编码；稳定业务身份不能改变请求路径。
func pathSegment(_ value: String) -> String {
    value.addingPercentEncoding(withAllowedCharacters: CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_.:"))) ?? ""
}

/// 构造已有会话公开接口路径。
func conversationPath(_ conversation: JSONValue) -> String {
    "/api/projects/\(pathSegment(conversation["projectId"].text))/conversations/\(pathSegment(conversation.id))"
}

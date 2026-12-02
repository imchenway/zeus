import SwiftUI

/// 表单回答仅在内存保存；秘密输入和审批正文不进入离线草稿。
struct QuestionAnswers {
    /// 原问题身份对应的选项与自填回答。
    var selected: [String: [String]] = [:]
    var custom: [String: String] = [:]
    var usingCustom: Set<String> = []

    /// 转换成既有问题回答协议，空答案留在表单提示用户补全。
    func encoded(questions: [JSONValue]) throws -> JSONValue {
        guard !questions.isEmpty, Set(questions.map(\.id)).count == questions.count else { throw MobileAPIError(status: 400, message: "问题结构不完整，请在 Mac 处理。") }
        var result: [String: JSONValue] = [:]
        for question in questions {
            guard !question.id.isEmpty else { throw MobileAPIError(status: 400, message: "问题缺少身份，请刷新。") }
            var values = selected[question.id] ?? []
            if question["options"].values.isEmpty || usingCustom.contains(question.id) {
                let text = (custom[question.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { throw MobileAPIError(status: 400, message: "请完整回答：\(question["question"].text)") }
                values = question["multiple"].flag ? values + [text] : [text]
            }
            guard !values.isEmpty else { throw MobileAPIError(status: 400, message: "请选择答案：\(question["question"].text)") }
            result[question.id] = .object(["answers": .array(values.map(JSONValue.string))])
        }
        return .object(result)
    }
}

/// 已答询问只展示 Mac 允许回放的答案，敏感题只显示提交状态。
struct AnsweredQuestionView: View {
    let request: JSONValue
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("已回答", systemImage: "checkmark.circle").font(.caption.bold())
            if request["externalResolution"].flag { Text("其他设备已处理，答案尚未同步。").foregroundStyle(.secondary) }
            ForEach(request["questions"].values, id: \.id) { question in
                Text(question["question"].text).font(.headline)
                if !request["externalResolution"].flag {
                    if question["isSecret"].flag { Text("敏感回答已提交").foregroundStyle(.secondary) }
                    else {
                        let answers = (question["answers"].values + question["attachmentNames"].values).map(\.text)
                        if !answers.isEmpty { Text(answers.joined(separator: "\n")).textSelection(.enabled) }
                    }
                }
            }
        }
    }
}

/// 同步询问与异步问题使用相同原生表单控件。
struct QuestionFields: View {
    /// 服务端规范化的问题与当前未提交答案。
    let questions: [JSONValue]
    @Binding var answers: QuestionAnswers
    /// 选项使用按钮或开关，秘密输入使用系统安全输入框。
    var body: some View {
        ForEach(questions, id: \.id) { question in
            VStack(alignment: .leading, spacing: 10) {
                Text(question["question"].text).font(.headline)
                ForEach(Array(question["options"].values.enumerated()), id: \.offset) { _, option in
                    Button {
                        let value = option["label"].text
                        if question["multiple"].flag {
                            var chosen = answers.selected[question.id] ?? []
                            if chosen.contains(value) { chosen.removeAll { $0 == value } } else { chosen.append(value) }
                            answers.selected[question.id] = chosen
                        } else { answers.selected[question.id] = [value]; answers.usingCustom.remove(question.id) }
                    } label: {
                        HStack(alignment: .top) {
                            Image(systemName: (answers.selected[question.id] ?? []).contains(option["label"].text) ? "checkmark.circle.fill" : "circle")
                            VStack(alignment: .leading) { Text(option["label"].text); if !option["description"].text.isEmpty { Text(option["description"].text).font(.caption).foregroundStyle(.secondary) } }
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 5)
                    }.buttonStyle(.borderless)
                        .accessibilityAddTraits((answers.selected[question.id] ?? []).contains(option["label"].text) ? .isSelected : [])
                }
                if question["isOther"].flag {
                    Toggle("自行填写", isOn: Binding(get: { answers.usingCustom.contains(question.id) }, set: { value in
                        if value { answers.usingCustom.insert(question.id); if !question["multiple"].flag { answers.selected[question.id] = [] } }
                        else { answers.usingCustom.remove(question.id) }
                    }))
                }
                if question["options"].values.isEmpty || answers.usingCustom.contains(question.id) {
                    let binding = Binding<String>(get: { answers.custom[question.id] ?? "" }, set: { answers.custom[question.id] = $0 })
                    if question["isSecret"].flag { SecureField("安全回答", text: binding).textInputAutocapitalization(.never).autocorrectionDisabled().privacySensitive() }
                    else { TextField("你的回答", text: binding, axis: .vertical).lineLimit(2...8) }
                }
            }.padding(.vertical, 8)
        }
    }
}

/// 审批只为可核对的操作提供允许按钮，未知权限类型保持拒绝。
struct PendingRequestView: View {
    /// 原始请求身份、会话路径和刷新回调。
    let path: String
    let request: JSONValue
    var enableFullAccess: (() async throws -> Void)?
    let refresh: () async -> Void
    @Environment(MobileStore.self) private var store
    @State private var answers = QuestionAnswers()
    @State private var mcpContent = "{}"
    @State private var busy = false
    @State private var confirmation: JSONValue?
    @State private var confirmFullAccess = false
    @State private var responseError: String?
    /// 原生问题与插件请求保持各自业务语义。
    private var kind: String { request["type"].text.lowercased() }
    private var isQuestion: Bool { kind == "userinput" || kind == "request_user_input" }
    private var command: JSONValue { request["payload"]["command"] }
    private var commandText: String {
        command.values.isEmpty ? command.text : command.values.map(\.text).joined(separator: " ")
    }
    private var filePaths: [String] {
        let audit = request["fileApproval"]
        if audit["status"].text == "auditable" { return audit["paths"].values.map(\.text) }
        // ACP 已由宿主核对实际权限请求，沿用其显示路径与决定。
        if audit == .null && !request["payload"]["agentKind"].text.isEmpty { return request["payload"]["paths"].values.map(\.text) }
        return []
    }
    /// 允许操作必须具备完整可见范围，并由请求明确提供或规范文件审计确认。
    private var decisions: [String] {
        let advertised = request["payload"]["availableDecisions"].values.compactMap { value -> String? in
            if !value.text.isEmpty { return value.text }
            for key in ["decision", "id", "value", "name"] { if !value[key].text.isEmpty { return value[key].text } }
            return nil
        }
        if kind == "permissions" { return ["decline"] }
        var allowed = advertised.filter { ["accept", "acceptForSession"].contains($0) }
        if kind == "command" {
            if commandText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || command.values.contains(where: { $0.text.isEmpty }) { allowed = [] }
        } else if kind == "file" {
            if filePaths.isEmpty || filePaths.contains(where: { $0.isEmpty }) || request["payload"]["grantRoot"] != .null { allowed = [] }
            else if advertised.isEmpty && request["fileApproval"]["status"].text == "auditable" { allowed = ["accept"] }
        } else if kind == "mcp" {
            allowed = ["form", "openai/form", "url"].contains(request["payload"]["mode"].text) ? ["accept"] : []
        } else { allowed = [] }
        return allowed + ["decline", "cancel"]
    }
    /// 用户先看到内容和范围，再主动选择处理结果。
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(isQuestion ? "Agent 需要你的回答" : kind == "file" ? "请求修改文件" : kind == "command" ? "请求执行命令" : "插件或权限请求").font(.headline)
            if isQuestion {
                QuestionFields(questions: request["payload"]["questions"].values, answers: $answers)
                Button("提交回答") {
                    do { let value = try answers.encoded(questions: request["payload"]["questions"].values); Task { await respond(.object(["type": .string("userInput"), "answers": value])) } }
                    catch { store.notice = error.localizedDescription }
                }.disabled(busy || !store.online)
                Button("跳过问题") { Task { await respond(.object(["type": .string("userInput"), "answers": .object([:])])) } }.disabled(busy || !store.online)
            } else {
                if !request["payload"]["reason"].text.isEmpty { Text(request["payload"]["reason"].text) }
                if kind == "command" && !commandText.isEmpty { Text(commandText).font(.system(.footnote, design: .monospaced)).textSelection(.enabled) }
                DisclosureGroup("查看完整操作内容") { Text(request["payload"].formatted).font(.system(.footnote, design: .monospaced)).textSelection(.enabled).privacySensitive(request["containsSecret"].flag) }
                if kind == "file" { ForEach(filePaths, id: \.self) { Text($0).font(.footnote).textSelection(.enabled) } }
                if kind == "mcp" && ["form", "openai/form"].contains(request["payload"]["mode"].text) {
                    Text("插件要求的回答（JSON）").font(.subheadline)
                    TextField("按照上方字段填写", text: $mcpContent, axis: .vertical).font(.system(.footnote, design: .monospaced)).lineLimit(3...12).textInputAutocapitalization(.never).autocorrectionDisabled().privacySensitive()
                }
                if kind == "mcp", let url = URL(string: request["payload"]["url"].text), url.scheme == "https" { Link("打开插件要求的页面", destination: url) }
                Menu {
                    ForEach(decisions, id: \.self) { decision in
                        Button(decisionLabel(decision)) {
                            do {
                                let response = try response(decision)
                                if decision.hasPrefix("accept") { confirmation = response }
                                else { Task { await respond(response) } }
                            } catch { responseError = error.localizedDescription }
                        }
                    }
                    if enableFullAccess != nil, ["command", "file"].contains(kind), decisions.contains("accept") {
                        Button("完全访问权限", role: .destructive) { confirmFullAccess = true }
                    }
                } label: {
                    Label("处理审批", systemImage: "chevron.down.circle")
                }
                .disabled(busy || !store.online)
            }
            if busy { ProgressView("提交中…") }
            if let responseError { Text(responseError).font(.footnote).foregroundStyle(.orange) }
        }.buttonStyle(.borderless).padding(.vertical, 8)
            .confirmationDialog("确认允许上方所列操作？", isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }), titleVisibility: .visible) {
                Button("确认允许") { if let input = confirmation { Task { await respond(input) } }; confirmation = nil }
            }
            .alert("启用完全访问权限？", isPresented: $confirmFullAccess) {
                Button("启用并批准", role: .destructive) {
                    Task {
                        do { await respond(try response("accept"), fullAccess: true) }
                        catch { responseError = error.localizedDescription }
                    }
                }
                Button("取消", role: .cancel) {}
            } message: {
                Text("会立即更新 Mac 上的会话权限，当前轮次和后续轮次都将使用完全访问。")
            }
    }
    /// 原生端只组装既有响应结构，完整业务校验仍由 Mac 拥有。
    private func response(_ decision: String) throws -> JSONValue {
        if kind == "permissions" { return .object(["type": .string("permissions"), "permissions": .object([:]), "scope": .string("turn")]) }
        if kind == "mcp" {
            var content: JSONValue = .null
            if decision == "accept" && request["payload"]["mode"].text != "url" {
                guard let data = mcpContent.data(using: .utf8), let value = try? JSONDecoder().decode(JSONValue.self, from: data) else { throw MobileAPIError(status: 400, message: "插件回答不是有效 JSON，请检查后再提交。") }
                content = value
            }
            return .object(["type": .string("MCP"), "action": .string(decision), "content": content, "_meta": .null])
        }
        guard ["command", "file"].contains(kind) else { throw MobileAPIError(status: 400, message: "手机尚不能处理此类请求，请在 Mac 查看。") }
        return .object(["type": .string(kind), "decision": .string(decision)])
    }
    /// 原请求失效、冲突或断线均留在现有回执流程，不创建替代审批。
    private func respond(_ input: JSONValue, fullAccess: Bool = false) async {
        guard !busy, store.online else { return }
        busy = true
        responseError = nil
        defer { busy = false }
        var accessEnabled = false
        do {
            if fullAccess {
                guard let enableFullAccess else { throw MobileAPIError(status: 409, message: "审批状态已变化，请刷新后再处理。") }
                try await enableFullAccess()
                accessEnabled = true
            }
            _ = try await store.mutate(path + "/requests/\(pathSegment(request.id))/respond", input: input)
            answers = QuestionAnswers()
            mcpContent = "{}"
            await refresh()
        } catch {
            responseError = accessEnabled ? "权限已生效，审批结果待确认。\n\(error.localizedDescription)" : error.localizedDescription
        }
    }
}

/// 队列区使用 Mac 的队首与轮次身份，不把异步作答显示为待发送正文。
struct MobileQueueSection: View {
    let path: String
    let queue: JSONValue
    let refresh: () async -> Void
    @Environment(MobileStore.self) private var store
    @State private var busy = false
    @State private var error: String?
    @State private var editing: JSONValue?
    @State private var deleting: JSONValue?

    private var entries: [JSONValue] { queue["submissions"].values }
    private var compaction: JSONValue { queue["contextCompaction"] }
    private var turnId: String { queue["state"]["turnId"].text }

    var body: some View {
        Group {
            if !entries.isEmpty || compaction != .null || error != nil {
                Section("待发送") {
                    if compaction != .null {
                        let total = compaction["totalBatches"].integer
                        let batch = compaction["batch"].integer
                        ProgressView(compaction["stopping"].flag ? "正在停止整理…" : "正在整理会话历史", value: min(Double(batch), Double(max(total, 1))), total: Double(max(total, 1)))
                    }
                    ForEach(entries, id: \.id) { submission in
                        HStack(alignment: .top) {
                            VStack(alignment: .leading, spacing: 4) {
                                let content = submission["content"].text
                                Text(content.isEmpty ? "附件消息" : content).lineLimit(3)
                                let count = submission["attachmentCount"].integer
                                Text(statusText(submission["status"].text) + (count > 0 ? " · \(count) 个附件" : ""))
                                    .font(.caption).foregroundStyle(.secondary)
                                if !submission["error"]["message"].text.isEmpty {
                                    Text(submission["error"]["message"].text).font(.caption).foregroundStyle(.orange)
                                }
                            }
                            Spacer(minLength: 8)
                            Menu {
                                if submission["head"].flag && submission["status"].text == "queued" && queue["waitReason"].text == "current_turn" && queue["state"]["phase"].text != "final_answer" && !turnId.isEmpty {
                                    let expectedTurnId = turnId
                                    Button("引导到当前回复", systemImage: "arrow.up") {
                                        Task { await perform("/queue/\(pathSegment(submission.id))/send-now", input: ["expectedTurnId": .string(expectedTurnId)]) }
                                    }
                                }
                                Button("编辑", systemImage: "pencil") { editing = submission }
                                Button("删除", systemImage: "trash", role: .destructive) { deleting = submission }
                            } label: { Label("排队消息操作", systemImage: "ellipsis.circle").labelStyle(.iconOnly) }
                                .disabled(busy || compaction != .null)
                        }
                    }
                    if queue["waitReason"].text == "interrupted" && !entries.isEmpty {
                        Button("继续发送排队消息") { Task { await perform("/queue/resume") } }.disabled(busy)
                    }
                    if let error { Text(error).font(.footnote).foregroundStyle(.orange) }
                }
            }
        }
        .sheet(isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } })) {
            if let editing {
                NavigationStack {
                    MobileQueueEditor(path: path, submission: editing, available: entries.contains { $0.id == editing.id }, refresh: refresh)
                }
            }
        }
        .confirmationDialog("删除这条待发送消息？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { row in
            Button("删除消息", role: .destructive) { Task { await perform("/queue/\(pathSegment(row.id))", method: "DELETE") } }
        }
    }

    private func perform(_ suffix: String, method: String = "POST", input: [String: JSONValue] = [:]) async {
        guard !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            _ = try await store.mutate(path + suffix, method: method, input: .object(input))
            await refresh()
        } catch {
            self.error = error.localizedDescription
            await refresh()
        }
    }
}

/// 原提交离开队列后保留本页正文供复制。
private struct MobileQueueEditor: View {
    let path: String
    let submission: JSONValue
    let available: Bool
    let refresh: () async -> Void
    @Environment(MobileStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Form {
            TextField("消息正文", text: $text, axis: .vertical).lineLimit(4...12)
            if !available { Text("消息已离开队列，仍可复制编辑内容。").foregroundStyle(.secondary) }
            if let error { Text(error).font(.footnote).foregroundStyle(.orange) }
        }
        .navigationTitle("编辑排队消息")
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() }.disabled(busy) }
            ToolbarItem(placement: .confirmationAction) {
                Button("保存") { Task { await save() } }
                    .disabled(busy || !available || !store.online || (text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && submission["attachmentCount"].integer == 0))
            }
        }
        .interactiveDismissDisabled(busy)
        .task { text = submission["content"].text }
    }

    private func save() async {
        guard !busy, available else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await store.mutate(path + "/queue/\(pathSegment(submission.id))", method: "PATCH", input: .object(["content": .string(text)]))
            await refresh()
            dismiss()
        } catch {
            self.error = error.localizedDescription
            await refresh()
        }
    }
}

/// 异步问题绑定原 Provider 条目；原轮次结束后需明确选择另发一条消息。
struct AsyncQuestionView: View {
    /// 原始问题身份、当前轮次状态和刷新回调。
    let path: String
    let message: MobileMessage
    let providerTurnId: String
    let active: Bool
    let refresh: () async -> Void
    @Environment(MobileStore.self) private var store
    @State private var answers = QuestionAnswers()
    @State private var busy = false
    /// 与共享问题规范一致地生成问题身份。
    private var questions: [JSONValue] {
        message.metadata["questions"].values.enumerated().map { index, value in
            .object(["id": .string("question_\(index + 1)"), "question": value["title"], "options": value["options"] == .null ? .null : .array(value["options"].values.map { .object(["label": $0, "description": .string("")]) }), "isOther": .bool(value["options"] != .null), "isSecret": .bool(false), "multiple": .bool(false)])
        }
    }
    /// 已有回执的问题不再次提供发送按钮。
    var body: some View {
        if message.questionResponse != .null && !["failed", "cancelled"].contains(message.questionResponse["status"].text) {
            Text("回答状态：\(statusText(message.questionResponse["status"].text))").font(.footnote).foregroundStyle(.secondary)
        } else {
            QuestionFields(questions: questions, answers: $answers)
            if !active { Text("原轮次已结束；下方操作会把回答作为一条新消息发送。").font(.footnote).foregroundStyle(.secondary) }
            Button(busy ? "发送中…" : active ? "回答此问题" : "作为新消息发送") {
                Task {
                    busy = true; defer { busy = false }
                    do {
                        let value = try answers.encoded(questions: questions)
                        let answer: JSONValue = .object(["providerItemId": .string(message.providerItemId), "providerTurnId": .string(providerTurnId), "answers": value, "asNewMessage": .bool(!active)])
                        _ = try await store.mutate(path + "/messages", input: .object(["content": .string(""), "questionAnswer": answer]))
                        answers = QuestionAnswers(); await refresh()
                    } catch { store.notice = error.localizedDescription }
                }
            }.disabled(!store.online || busy || providerTurnId.isEmpty || message.providerItemId.isEmpty)
        }
    }
}

/// 计划交付后，由用户明确决定实施、修改或暂不处理。
struct PlanResponseView: View {
    /// 已持久化的计划请求与响应状态。
    let path: String
    let request: JSONValue
    let refresh: () async -> Void
    @Environment(MobileStore.self) private var store
    @State private var feedback = ""
    @State private var busy = false
    @State private var confirm = false
    /// 实施与补充意见分别提交，避免把输入意见误当实施授权。
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("计划已准备好").font(.headline)
            let plan = request["planText"].text
            if plan.isEmpty {
                Text("无法读取这份计划，请在 Mac 核对。").font(.footnote).foregroundStyle(.secondary)
            } else {
                NavigationLink("查看完整计划") {
                    ScrollView { Text(plan).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding() }
                        .navigationTitle("待实施计划").navigationBarTitleDisplayMode(.inline)
                }
            }
            TextField("需要调整的地方", text: $feedback, axis: .vertical)
            Button("开始实施") { confirm = true }.disabled(busy || !store.online || plan.isEmpty)
            Button("请按意见修改计划") { Task { await respond("refine") } }.disabled(busy || !store.online || feedback.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Button("暂不实施") { Task { await respond("dismiss") } }.disabled(busy || !store.online)
        }.buttonStyle(.borderless)
            .confirmationDialog("让 Mac 按这份计划开始实施？", isPresented: $confirm, titleVisibility: .visible) { Button("开始实施") { Task { await respond("implement") } } }
    }
    /// 使用原计划请求身份，重复结果交由现有命令回执处理。
    private func respond(_ action: String) async {
        busy = true; defer { busy = false }
        var input: [String: JSONValue] = ["action": .string(action)]
        if action == "refine" { input["feedback"] = .string(feedback) }
        do { _ = try await store.mutate(path + "/plan-implementation-requests/\(pathSegment(request.id))/respond", input: .object(input)); await refresh() }
        catch { store.notice = error.localizedDescription }
    }
}

/// 审批按钮清楚表达本次允许与整个会话允许的差别。
func decisionLabel(_ value: String) -> String {
    ["accept": "允许这次操作", "acceptForSession": "允许本会话中的同类操作", "decline": "拒绝", "cancel": "取消请求"][value] ?? value
}

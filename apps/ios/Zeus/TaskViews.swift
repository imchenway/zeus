import SwiftUI

/// 任务列表行复用服务端的优先级和工作状态。
struct TaskRow: View {
    /// 当前任务记录。
    let task: JSONValue
    /// 标题支持动态字号，状态附带文字。
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(task["title"].text).lineLimit(2)
            let label = task["managementStatusLabel"].text
            let details = [task["taskCode"].text, task["priority"].text.uppercased(), label.isEmpty ? statusText(task["status"].text) : label]
            Text(details.filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
        }
    }
}

/// 任务详情连接编辑、指派与所属会话。
struct TaskDetailView: View {
    /// 首次导航带入的记录；读取成功后使用当前副本。
    let task: JSONValue
    @Environment(MobileStore.self) private var store
    @State private var current: JSONValue = .null
    @State private var events: [JSONValue] = []
    @State private var related: [JSONValue]?
    @State private var loadError = ""
    @State private var editing = false
    @State private var pushing = false
    /// 未读到新状态时保留原任务，不制造空记录。
    private var record: JSONValue { current == .null ? task : current }
    /// 用户先检查任务，再进入具体操作。
    var body: some View {
        List {
            Section { MacStatusView(); TaskRow(task: record) }
            Section("需求内容") {
                ForEach(taskContentFields, id: \.self) { key in
                    if !record[key].text.isEmpty { VStack(alignment: .leading) { Text(taskFieldLabel(key)).font(.caption).foregroundStyle(.secondary); Text(record[key].text).textSelection(.enabled) } }
                }
                Button("编辑任务") { editing = true }
                if !record["terminal"].flag { Button("推送给 Agent", systemImage: "paperplane") { pushing = true }.disabled(!store.online) }
            }
            Section("相关会话") {
                ForEach(related ?? store.conversations.filter { $0["taskId"].text == task.id }, id: \.id) { conversation in ConversationLink(conversation: conversation) }
            }
            if !loadError.isEmpty { Text(loadError).font(.footnote).foregroundStyle(.orange) }
            Section("任务动态") {
                ForEach(events, id: \.id) { event in
                    VStack(alignment: .leading) {
                        Text(event["title"].text.isEmpty ? event["eventType"].text : event["title"].text)
                        Text(event["createdAt"].text).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }.navigationTitle(record["title"].text).navigationBarTitleDisplayMode(.inline)
            .task(id: store.revision) { await reload() }
            .refreshable { await reload() }
            .sheet(isPresented: $editing, onDismiss: { Task { await reload() } }) { NavigationStack { TaskEditorView(projectId: record["projectId"].text, task: record) } }
            .sheet(isPresented: $pushing, onDismiss: { Task { await reload(); await store.refresh() } }) { NavigationStack { TaskPushView(task: record) } }
    }
    /// 详情和动态读取同一个稳定任务身份。
    private func reload() async {
        let path = "/api/tasks/\(pathSegment(task.id))"
        do {
            async let details = store.read(path)
            async let timeline = store.read(path + "/events")
            async let choices = store.read(path + "/conversation-choices")
            let (record, activity, conversations) = try await (details, timeline, choices)
            try Task.checkCancellation()
            current = record
            events = activity.values
            related = conversations["choices"].values
            loadError = ""
        } catch is CancellationError { } catch {
            if store.online { loadError = error.localizedDescription }
        }
    }
}

/// 任务草稿绑定编辑时看到的记录，重开后也能识别并发修改。
private struct TaskDraft: Codable {
    var fields: [String: String]
    var base: [String: String]
    var revision: String
}

/// 任务表单保存普通文本草稿，提交时带读取到的修订时间。
struct TaskEditorView: View {
    /// 新建任务的项目与可选旧记录。
    let projectId: String
    let task: JSONValue?
    @Environment(MobileStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var form: [String: String] = [:]
    @State private var base: [String: String] = [:]
    @State private var revision = ""
    @State private var conflict: JSONValue?
    @State private var busy = false
    @State private var loaded = false
    /// 草稿按项目和稳定任务身份隔离。
    private var draftKey: String { "task:\(projectId):\(task?.id ?? "new")" }
    /// 表单字段绑定只处理文本，业务校验仍在 Mac。
    private func field(_ key: String) -> Binding<String> { Binding(get: { form[key] ?? "" }, set: { form[key] = $0 }) }
    /// 缺陷与优化显示各自的实际业务字段。
    private var contentFields: [String] {
        form["taskType"] == "defect" ? ["description", "defectCurrentState", "defectExpectedOutcome", "defectReproductionSteps", "note"] : form["taskType"] == "optimization" ? ["description", "optimizationCurrentState", "optimizationExpectedOutcome", "note"] : ["description", "note"]
    }
    /// 保存按钮受连接和提交状态约束，离线仍可编辑草稿。
    var body: some View {
        Form {
            Section { MacStatusView() }
            if let conflict {
                Section("Mac 上的任务已更新") {
                    let latest = formFields(conflict)
                    ForEach(base.keys.sorted().filter { base[$0] != latest[$0] }, id: \.self) { key in
                        let value = latest[key] ?? ""
                        LabeledContent(taskFieldLabel(key), value: value.isEmpty ? "已清空" : value)
                    }
                    Button("合并我的修改") {
                        let edits = form.filter { base[$0.key] != $0.value }
                        base = latest
                        revision = conflict["updatedAt"].text
                        form = latest.merging(edits) { _, edit in edit }
                        self.conflict = nil
                        saveDraft()
                    }
                }
            }
            Section("任务") {
                TextField("标题", text: field("title"), axis: .vertical)
                Picker("类型", selection: field("taskType")) { Text("任务").tag("task"); Text("需求").tag("requirement"); Text("缺陷").tag("defect"); Text("优化").tag("optimization") }
                Picker("优先级", selection: field("priority")) { ForEach(["p0", "p1", "p2", "p3", "p4"], id: \.self) { Text($0.uppercased()).tag($0) } }
                TextField("标签，以逗号分隔", text: field("tags"))
            }
            ForEach(contentFields, id: \.self) { key in Section(taskFieldLabel(key)) { TextField(taskFieldLabel(key), text: field(key), axis: .vertical).lineLimit(4...12) } }
        }.disabled(busy).navigationTitle(task == nil ? "创建任务" : "编辑任务")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) { Button(busy ? "保存中…" : "保存") { Task { await save() } }.disabled(busy || !store.online || conflict != nil || (task != nil && form == base) || (form["title"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) }
            }
            .interactiveDismissDisabled(busy)
            .task {
                guard !loaded else { return }
                base = formFields(task)
                revision = task?["updatedAt"].text ?? ""
                form = base
                if let data = store.draft(draftKey).data(using: .utf8) {
                    if let saved = try? JSONDecoder().decode(TaskDraft.self, from: data) {
                        if saved.revision != revision { conflict = task }
                        form = saved.fields
                        base = saved.base
                        revision = saved.revision
                    } else if let older = try? JSONDecoder().decode([String: String].self, from: data) {
                        form.merge(older) { _, saved in saved }
                    }
                }
                loaded = true
            }
            .onChange(of: form) { _, _ in if loaded { saveDraft() } }
    }
    /// 只有原表单与当前填写的差异会提交给任务内容命令。
    private func formFields(_ value: JSONValue?) -> [String: String] {
        var result = Dictionary(uniqueKeysWithValues: (["title"] + taskContentFields).map { ($0, value?[$0].text ?? "") })
        result["taskType"] = value?["taskType"].text ?? "task"
        result["priority"] = value?["priority"].text ?? "p2"
        result["tags"] = value?["tags"].values.map(\.text).joined(separator: ", ") ?? ""
        return result
    }
    private func saveDraft() {
        if let data = try? JSONEncoder().encode(TaskDraft(fields: form, base: base, revision: revision)), let text = String(data: data, encoding: .utf8) {
            store.saveDraft(draftKey, text: form == base ? "" : text)
        }
    }
    /// 使用原任务时间作为乐观并发条件；冲突保留草稿。
    private func save() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        let edits = task == nil ? form : form.filter { base[$0.key] != $0.value }
        var input = edits.filter { $0.key != "tags" }.mapValues(JSONValue.string)
        if let tags = edits["tags"] {
            input["tags"] = .array(tags.split(whereSeparator: { $0 == "," || $0 == "，" }).map { .string($0.trimmingCharacters(in: .whitespacesAndNewlines)) }.filter { !$0.text.isEmpty })
        }
        if task != nil { input["expectedUpdatedAt"] = .string(revision) } else { input["projectId"] = .string(projectId) }
        do {
            _ = try await store.mutate(task.map { "/api/tasks/\(pathSegment($0.id))" } ?? "/api/tasks", method: task == nil ? "POST" : "PATCH", input: .object(input))
            store.saveDraft(draftKey, text: "")
            await store.refresh()
            dismiss()
        } catch let failure as MobileAPIError where failure.code == "ZEUS_TASK_EDIT_CONFLICT" {
            if let task {
                do { conflict = try await store.read("/api/tasks/\(pathSegment(task.id))", cached: false) }
                catch { store.notice = error.localizedDescription }
            }
        } catch { store.notice = error.localizedDescription }
    }
}

/// 三处原生执行选择复用同一组模型能力，不维护第二份模型目录。
struct ModelOptions: View {
    /// Mac 返回的能力与用户当前选择。
    let capabilities: JSONValue
    let allowFollow: Bool
    @Binding var selection: [String: String]
    @State private var confirmFullAccess = false
    /// 表单绑定保留未显式选择的“沿用”语义。
    private func field(_ key: String) -> Binding<String> { Binding(get: { selection[key] ?? "" }, set: { selection[key] = $0 }) }
    /// 当前模型决定可用的思考强度与速度档位。
    private var models: [JSONValue] { capabilities["models"].values.filter { $0["available"] != .bool(false) } }
    private var model: JSONValue { models.first { $0.id == selection["model"] } ?? .null }
    private var providers: [String] {
        models.reduce(into: []) { names, model in
            let name = model["sourceName"].text
            if !names.contains(name) { names.append(name) }
        }
    }
    private func supportsAutoReview(_ model: JSONValue) -> Bool {
        let capability = model["features"]["autoReview"]
        return capability != .null && !["unsupported", "needs_configuration"].contains(capability["state"].text)
    }
    private var modelSelection: Binding<String> {
        Binding(get: { selection["model"] ?? "" }, set: { value in
            guard selection["model"] != value else { return }
            selection["model"] = value
            selection["effort"] = ""
            selection["serviceTier"] = ""
            if selection["permissionMode"] == "auto-review" && !supportsAutoReview(model) { selection["permissionMode"] = "auto" }
        })
    }
    /// 完全访问沿用桌面的单独确认。
    private var permission: Binding<String> {
        Binding(get: { selection["permissionMode"] ?? "" }, set: { value in
            if value == "full-access" && selection["permissionMode"] != value { confirmFullAccess = true }
            else { selection["permissionMode"] = value }
        })
    }
    /// 权限选择和模型参数使用 Mac 提供的能力目录。
    var body: some View {
        Picker("模型", selection: modelSelection) {
            Text(allowFollow ? "沿用已有设置" : "请选择模型").tag("")
            if let selected = selection["model"], !selected.isEmpty, model == .null {
                Text(selected).tag(selected)
            }
            ForEach(providers, id: \.self) { provider in
                Section(provider.isEmpty ? "其他模型" : provider) {
                    ForEach(models.filter { $0["sourceName"].text == provider }, id: \.id) { row in
                        Text(row["displayName"].text.isEmpty ? row["model"].text : row["displayName"].text).tag(row.id)
                    }
                }
            }
        }
        if model["contextWindow"].integer > 0 {
            LabeledContent("上下文窗口", value: model["contextWindow"].integer.formatted())
        }
        if !model["supportedReasoningEfforts"].values.isEmpty {
            Picker("思考强度", selection: field("effort")) { Text("默认").tag(""); ForEach(model["supportedReasoningEfforts"].values.map(\.text), id: \.self) { Text($0).tag($0) } }
        }
        if !model["serviceTiers"].values.isEmpty {
            Picker("速度档位", selection: field("serviceTier")) { Text("默认").tag(""); ForEach(model["serviceTiers"].values, id: \.id) { Text($0["name"].text.isEmpty ? $0.id : $0["name"].text).tag($0.id) } }
        }
        Picker("权限", selection: permission) {
            if allowFollow { Text("沿用已有设置").tag("") }
            Text("只读").tag("read-only"); Text("请求批准").tag("auto")
            if supportsAutoReview(model) || selection["permissionMode"] == "auto-review" { Text("替我批准").tag("auto-review") }
            Text("完全访问").tag("full-access")
        }.confirmationDialog("允许 Agent 在 Mac 上以完全访问权限执行？", isPresented: $confirmFullAccess, titleVisibility: .visible) {
            Button("启用完全访问", role: .destructive) { selection["permissionMode"] = "full-access" }
        }
        Picker("工作模式", selection: field("collaborationMode")) {
            if allowFollow { Text("沿用已有设置").tag("") }
            Text("执行").tag("default"); Text("先做计划").tag("plan")
        }
        if !capabilities["availabilityReason"].text.isEmpty { Text(capabilities["availabilityReason"].text).font(.footnote).foregroundStyle(.secondary) }
    }
}

/// 直接选择模型和执行环境，将任务推送为原生会话。
struct TaskPushView: View {
    /// 当前任务及原生导航状态。
    let task: JSONValue
    @Environment(MobileStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var capabilities: JSONValue = .null
    @State private var settings: [String: String] = ["permissionMode": "read-only", "collaborationMode": "default"]
    @State private var environment = "create"
    @State private var localBranch = ""
    @State private var supplemental = ""
    @State private var busy = false
    @State private var loadError = ""
    /// 同名本地任务分支必须在所有参与仓库均可使用。
    private var localBranches: [String] {
        let branches = capabilities["repositories"].values.map { repository in
            Set(repository["localTaskBranches"].values.filter { $0["available"].flag }.map { $0["branchName"].text })
        }
        guard let first = branches.first else { return [] }
        return branches.dropFirst().reduce(first) { $0.intersection($1) }.sorted()
    }
    /// 有可用 Git 仓库时默认创建独立环境，否则直接使用项目目录。
    private var hasRepositories: Bool { !capabilities["repositories"].values.isEmpty }
    private var selectedModel: String { settings["model"] ?? "" }
    var body: some View {
        Form {
            Section { MacStatusView() }
            if !loadError.isEmpty { Section { Text(loadError).foregroundStyle(.orange); Button("重新读取") { Task { await loadChoices() } }.disabled(!store.online || busy) } }
            Section("模型与权限") {
                ModelOptions(capabilities: capabilities, allowFollow: false, selection: $settings)
            }
            Section("执行环境") {
                Picker("环境", selection: $environment) {
                    if hasRepositories { Text("创建独立任务环境").tag("create") }
                    Text("直接使用项目目录").tag("direct")
                    if !localBranches.isEmpty { Text("已有本地任务分支").tag("local") }
                    ForEach(capabilities["existingEnvironments"].values.filter { $0["available"].flag }, id: \.id) { row in Text(row["repositories"].values.map { $0["branchName"].text }.joined(separator: ", ")).tag(row.id) }
                }
                if environment == "local" {
                    Picker("分支", selection: $localBranch) {
                        Text("请选择").tag("")
                        ForEach(localBranches, id: \.self) { Text($0).tag($0) }
                    }
                }
            }
            Section("补充信息（可选）") { TextField("补充要求或注意事项", text: $supplemental, axis: .vertical).lineLimit(3...8) }
            Section {
                Button(busy ? "推送中…" : "推送任务") { Task { await push() } }
                    .disabled(!store.online || busy || selectedModel.isEmpty || (environment == "local" && localBranch.isEmpty))
            }
        }.navigationTitle("推送任务").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() }.disabled(busy) } }
            .interactiveDismissDisabled(busy)
            .task(id: store.connectionRevision) { await loadChoices() }
    }
    /// 读取 Mac 上可用的模型和任务工作区能力。
    private func loadChoices() async {
        guard store.online else { return }
        let project = "/api/projects/\(pathSegment(task["projectId"].text))"
        do {
            let options = try await store.read(project + "/codex-task-push-capabilities?taskId=\(pathSegment(task.id))", cached: false)
            capabilities = options
            let availableModels = options["models"].values.filter { $0["available"].flag }
            if selectedModel.isEmpty {
                let preferred = options["preferredModel"].text
                if !preferred.isEmpty, availableModels.contains(where: { $0.id == preferred }) {
                    settings["model"] = preferred
                } else if let first = availableModels.first {
                    settings["model"] = first.id
                }
            }
            if !hasRepositories && environment == "create" { environment = "direct" }
            loadError = availableModels.isEmpty ? "请先在 Mac 配置可用模型。" : ""
        } catch is CancellationError { } catch { loadError = error.localizedDescription }
    }
    /// 从仓库能力中解析默认来源分支引用，用于新建独立任务环境。
    private func defaultSourceRef(for repository: JSONValue) -> String {
        let refs = repository["sourceRefs"].values
        if let current = refs.first(where: { $0["current"].flag }) { return current["ref"].text }
        if let first = refs.first { return first["ref"].text }
        let branch = repository["branch"].text
        return branch.isEmpty ? "" : "refs/heads/\(branch)"
    }
    /// 直接向任务会话入口提交模型、工作区与补充说明。
    private func push() async {
        busy = true
        defer { busy = false }
        var body: [String: JSONValue] = [
            "model": .string(selectedModel),
            "permissionMode": .string(settings["permissionMode"] ?? "read-only"),
            "workMode": .string(settings["collaborationMode"] ?? "default"),
        ]
        if let effort = settings["effort"], !effort.isEmpty { body["effort"] = .string(effort) }
        if let tier = settings["serviceTier"], !tier.isEmpty { body["serviceTier"] = .string(tier) }
        let trimmedSupplemental = supplemental.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedSupplemental.isEmpty { body["supplementalInfo"] = .string(trimmedSupplemental) }
        switch environment {
        case "direct":
            body["workspace"] = .object(["mode": .string("direct")])
        case "create":
            let repositories = capabilities["repositories"].values.map { repo in
                JSONValue.object([
                    "repositoryId": .string(repo.id),
                    "sourceRef": .string(defaultSourceRef(for: repo)),
                    "branchName": .string(repo["suggestedBranchName"].text),
                ])
            }
            body["workspace"] = .object([
                "mode": .string("create"),
                "repositoryRevision": capabilities["repositoryRevision"],
                "repositories": .array(repositories),
            ])
        case "local":
            let repositories = capabilities["repositories"].values.map { repo in
                JSONValue.object([
                    "repositoryId": .string(repo.id),
                    "branchName": .string(localBranch),
                ])
            }
            body["workspace"] = .object([
                "mode": .string("local"),
                "repositoryRevision": capabilities["repositoryRevision"],
                "repositories": .array(repositories),
            ])
        default:
            body["workspace"] = .object(["mode": .string("existing"), "environmentId": .string(environment)])
        }
        do {
            _ = try await store.mutate("/api/tasks/\(pathSegment(task.id))/conversations", input: .object(body))
            await store.refresh(); dismiss()
        } catch { store.notice = error.localizedDescription }
    }
}

/// 新会话首条消息同时创建真实会话与用户提交。
struct NewConversationView: View {
    /// 所属项目和当前表单。
    let project: JSONValue
    @Environment(MobileStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var settings: [String: String] = ["permissionMode": "read-only", "collaborationMode": "default"]
    @State private var capabilities: JSONValue = .null
    @State private var busy = false
    /// 原生输入保持用户草稿，创建成功后清除。
    var body: some View {
        Form {
            Section { MacStatusView(); TextField("想让 Agent 做什么？", text: $text, axis: .vertical).lineLimit(5...15) }
            Section("执行设置") { ModelOptions(capabilities: capabilities, allowFollow: false, selection: $settings) }
        }.disabled(busy).navigationTitle("新建会话")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) { Button(busy ? "发送中…" : "发送") { Task { await send() } }.disabled(busy || !store.online || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (settings["model"] ?? "").isEmpty) }
            }
            .interactiveDismissDisabled(busy)
            .task { text = store.draft("new-conversation:\(project.id)") }
            .task(id: store.connectionRevision) {
                guard store.online else { return }
                do {
                    capabilities = try await store.read("/api/projects/\(pathSegment(project.id))/codex-conversation-capabilities", cached: false)
                    if settings["model"] == nil { settings["model"] = capabilities["preferredModel"].text }
                } catch is CancellationError { } catch { store.notice = error.localizedDescription }
            }
            .onChange(of: text) { _, value in store.saveDraft("new-conversation:\(project.id)", text: value) }
    }
    /// 保留明确选择，未选择的模型参数交由既有默认值处理。
    private func send() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        var input = settings.filter { !$0.value.isEmpty }.mapValues(JSONValue.string)
        input["content"] = .string(text)
        do { _ = try await store.mutate("/api/projects/\(pathSegment(project.id))/conversations", input: .object(input)); store.saveDraft("new-conversation:\(project.id)", text: ""); await store.refresh(); dismiss() }
        catch { store.notice = error.localizedDescription }
    }
}

/// 任务正文和说明字段用于任务详情、编辑和并发变更核对。
private let taskContentFields = ["description", "defectCurrentState", "defectExpectedOutcome", "defectReproductionSteps", "optimizationCurrentState", "optimizationExpectedOutcome", "note"]

/// 任务字段使用与桌面一致的业务名称。
func taskFieldLabel(_ key: String) -> String {
    ["title": "标题", "taskType": "类型", "priority": "优先级", "tags": "标签", "note": "备注", "description": "说明", "defectCurrentState": "当前问题", "defectExpectedOutcome": "预期结果", "defectReproductionSteps": "复现步骤", "optimizationCurrentState": "当前情况", "optimizationExpectedOutcome": "优化目标"][key] ?? key
}

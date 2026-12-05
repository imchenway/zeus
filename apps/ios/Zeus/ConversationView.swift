import SwiftUI

/// 会话页承接快照和当前会话流，正文按持久显示身份更新。
struct ConversationView: View {
    /// 原导航身份与当前快照、游标、草稿。
    let conversation: JSONValue
    @Environment(MobileStore.self) private var store
    @State private var snapshot: JSONValue = .null
    @State private var history: [JSONValue] = []
    @State private var progress = MobileConversationProgress()
    @State private var didOpen = false
    @State private var recoveringStream = false
    @State private var snapshotRequest = 0
    @State private var interactionRequest = 0
    @State private var tailPosition: CGFloat?
    @State private var viewportHeight: CGFloat = 0
    @State private var scrollRequest = 0
    @State private var requests: [JSONValue] = []
    @State private var answeredRequests: [JSONValue] = []
    @State private var placements: [String: MobilePlacementUpdate] = [:]
    @State private var placementRequest = 0
    @State private var plans: [JSONValue] = []
    @State private var queue: JSONValue = .null
    @State private var cursor = ""
    @State private var paging = false
    @State private var gapCursor = ""
    @State private var gapThrough = 0
    @State private var refreshing = false
    @State private var refreshAgain = false
    @State private var text = ""
    @State private var sending = false
    @State private var error = ""
    @State private var interruptTurnId: String?
    @State private var showSettings = false
    @State private var settingsRevision = 0
    /// 只使用服务端给出的稳定资源路径。
    private var path: String { conversationPath(conversation) }
    /// 最近轮次保持服务端顺序，历史消息仍可单独进入其过程和差异。
    private var activeTurn: JSONValue {
        let saved = snapshot["activeTurn"]
        guard let live = progress.activeTurn else { return saved }
        if live == .null || live.id != saved.id { return live }
        return .object(saved.dictionary.merging(live.dictionary) { _, latest in latest })
    }
    private var turns: [JSONValue] { snapshot["recentClosedTurns"].values + (activeTurn == .null ? [] : [activeTurn]) }
    /// 归档、旧协议或已关闭会话只提供历史阅读。
    private var readOnly: Bool { conversation["readOnly"].flag || conversation["archived"].flag || snapshot["conversation"]["archived"].flag || snapshot["conversation"]["providerState"].text == "closed" }
    private var choice: JSONValue { store.conversations.first { $0.id == conversation.id } ?? conversation }
    private var currentSettings: [String: JSONValue] { mobileConversationSettings(snapshot: snapshot, choice: choice) }
    private var streamsConversation: Bool { store.conversationStreaming && !readOnly }
    private var tailVisible: Bool {
        guard viewportHeight > 0, let tailPosition else { return false }
        return tailPosition >= 0 && tailPosition <= viewportHeight + 24
    }
    private var interruptTarget: String {
        let compaction = queue["contextCompaction"]["turnId"].text
        return compaction.isEmpty ? activeTurn.id : compaction
    }
    /// 系统列表保留滚动位置；不会因后台消息到来强制跳到结尾。
    var body: some View {
        let messages = mobileMessages(snapshot: snapshot, history: history, liveItems: progress.visibleItems, answeredRequests: answeredRequests, placements: placements)
        let firstUserMessageIdByTurn = messages.reduce(into: [String: String]()) { map, item in
            if item.role == "user" && !item.turnId.isEmpty && map[item.turnId] == nil { map[item.turnId] = item.id }
        }
        let handoffs = Dictionary(grouping: messages.filter { $0.metadata["operationHandoff"].flag }, by: \.turnId)
        let linkedTurns = Set(turns.flatMap { [$0.id, $0["providerTurnId"].text] } + messages.filter { $0.role != "user" && $0.kind != "reasoning" && !$0.metadata["operationHandoff"].flag }.map(\.turnId))
        let activeTurnIds = Set([activeTurn.id, activeTurn["providerTurnId"].text].filter { !$0.isEmpty })
        let current = messages.filter { activeTurnIds.contains($0.turnId) || activeTurnIds.contains($0.providerTurnId) }
        let latestReply = current.lastIndex { $0.isVisibleAssistantReply }
        // 正文接管之前的思考。后续新的思考条目仍能取得活动状态。
        let latestThinking = current.indices.last { index in
            index > (latestReply ?? -1) && current[index].kind == "reasoning" && current[index].status == "in_progress"
                && !current[index].visibleText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        let replyOwnsTail = latestThinking == nil && (latestReply.map { index in
            let reply = current[index]
            return reply.status == "in_progress" || reply.phase == "final_answer" || reply.kind == "plan"
        } ?? false)
        let liveThinking = store.online && !recoveringStream && requests.isEmpty && plans.isEmpty
            ? latestThinking.map { current[$0].id }
            : nil
        ScrollViewReader { scroll in
            List {
                Section { MacStatusView(); if !error.isEmpty { Text(error).font(.footnote).foregroundStyle(.orange) } }
                if !requests.isEmpty || !plans.isEmpty {
                    Section("等待你处理") {
                        ForEach(requests, id: \.id) { request in
                            PendingRequestView(path: path, request: request, enableFullAccess: fullAccessAction(for: request)) { await reload() }
                        }
                        ForEach(plans, id: \.id) { plan in PlanResponseView(path: path, request: plan) { await reload() } }
                    }
                }
                Section("会话内容") {
                    if !cursor.isEmpty { Button(paging ? "读取中…" : "读取更早消息") { Task { await loadOlder() } }.disabled(paging || !store.online) }
                    if !gapCursor.isEmpty {
                        Button("补齐断线期间的消息") { Task { await fillHistoryGap() } }.disabled(paging || !store.online)
                    }
                    ForEach(messages.filter { $0.kind != "reasoning" || !$0.visibleText.isEmpty }) { message in
                        if message.kind == "answeredQuestion" {
                            AnsweredQuestionView(request: message.metadata)
                        } else if message.metadata["operationHandoff"].flag {
                            if handoffs[message.turnId]?.first?.id == message.id && !linkedTurns.contains(message.turnId) {
                                NavigationLink("查看执行过程") { TurnDetailsView(path: path, turnId: message.turnId, handoffs: handoffs[message.turnId] ?? []) }
                            }
                        } else {
                            let providerTurnId = message.providerTurnId.isEmpty ? turns.first { $0.id == message.turnId }?["providerTurnId"].text ?? "" : message.providerTurnId
                            let liveSwitch = message.role == "user" && firstUserMessageIdByTurn[message.turnId] == message.id
                                ? (turns.first { ($0.id == message.turnId || $0["providerTurnId"].text == message.turnId) && $0["routeSwitch"] != .null }?["routeSwitch"] ?? .null)
                                : .null
                            let routeSwitch = message.routeSwitch != .null ? message.routeSwitch : liveSwitch
                            if message.role == "user" && !routeSwitch["from"]["modelId"].text.isEmpty && !routeSwitch["to"]["modelId"].text.isEmpty {
                                ModelSwitchDividerView(routeSwitch: routeSwitch)
                            }
                            MessageView(message: message, path: path, providerTurnId: providerTurnId, active: activeTurnIds.contains(message.turnId) || activeTurnIds.contains(providerTurnId), liveThinking: liveThinking == message.id, handoffs: handoffs[message.turnId] ?? handoffs[providerTurnId] ?? []) { await reload() }
                        }
                    }
                    Color.clear.frame(height: 1)
                        .environment(\.defaultMinListRowHeight, 1)
                        .listRowInsets(EdgeInsets()).listRowSeparator(.hidden).accessibilityHidden(true)
                        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("mobileConversationScroll")).maxY } action: { tailPosition = $0 }
                        .onDisappear { tailPosition = nil }
                        .id("mobileConversationTail")
                    if snapshot != .null && messages.isEmpty && activeTurn == .null { Text("还没有消息").foregroundStyle(.secondary) }
                }
                let activePlan = activeTurn["plan"]
                if !activePlan["steps"].values.isEmpty {
                    Section("执行计划") { MobilePlanSteps(plan: activePlan) }
                }
                if !turns.isEmpty {
                    Section("近期执行") {
                        ForEach(turns.reversed(), id: \.id) { turn in
                            NavigationLink { TurnDetailsView(path: path, turnId: turn.id, handoffs: handoffs[turn.id] ?? handoffs[turn["providerTurnId"].text] ?? []) } label: {
                                VStack(alignment: .leading) {
                                    Text("\(statusText(turn["status"].text)) · 查看过程与差异")
                                    if turn["hasError"].flag { Text(turn["error"]["message"].text).font(.caption).foregroundStyle(.red) }
                                }
                            }
                        }
                    }
                }
                if !readOnly { MobileQueueSection(path: path, queue: queue) { await reload() } }
            }
            .coordinateSpace(name: "mobileConversationScroll")
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { viewportHeight = $0 }
            .onChange(of: scrollRequest) { _, _ in scroll.scrollTo("mobileConversationTail", anchor: .bottom) }
        }.navigationTitle(snapshot["conversation"]["title"].text.isEmpty ? conversation["title"].text : snapshot["conversation"]["title"].text)
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .bottom) { if !readOnly { composer(status: runStatus(hasLiveThinking: liveThinking != nil, replyOwnsTail: replyOwnsTail)) } }
            .toolbar {
                Menu {
                    Button("刷新") { Task { await reload() } }
                    if !readOnly && !interruptTarget.isEmpty {
                        Button(queue["contextCompaction"] == .null ? "中断当前执行" : "停止整理历史", role: .destructive) { interruptTurnId = interruptTarget }
                            .disabled(!store.online)
                    }
                    Button("标为已读") { Task { await acknowledge() } }.disabled(!store.online)
                } label: { Label("会话操作", systemImage: "ellipsis.circle") }
            }
            .task(id: "\(store.online ? store.connectionRevision : 0):\(streamsConversation)") {
                if !didOpen {
                    text = store.draft(path)
                    answeredRequests = store.cachedRead(path + "/answered-requests")?.values ?? []
                    if let cached = store.cachedRead(path + "/readable-snapshot") { try? applySnapshot(cached, reset: false) }
                    didOpen = true
                }
                if store.online && streamsConversation { await observeConversation() }
                else { await reload() }
            }
            .onChange(of: store.conversationRevision) { _, _ in
                if !streamsConversation { snapshotRequest += 1 }
            }
            .task(id: snapshotRequest) { if snapshotRequest > 0 { await reload() } }
            .task(id: interactionRequest) { if interactionRequest > 0 { await refreshInteractions() } }
            .task(id: placementRequest) { if placementRequest > 0 { await reconcilePlacements() } }
            .onChange(of: store.online) { _, online in
                if !online { requests = []; plans = []; queue = .null; recoveringStream = false }
            }
            .refreshable { await reload() }
            .onChange(of: text) { _, value in store.saveDraft(path, text: value) }
            .confirmationDialog("中断 Mac 上这次执行？已经完成的操作会保留。", isPresented: Binding(get: { interruptTurnId != nil }, set: { if !$0 { interruptTurnId = nil } }), titleVisibility: .visible, presenting: interruptTurnId) { turnId in
                Button("中断执行", role: .destructive) {
                    Task {
                        do { _ = try await store.mutate(path + "/turns/\(pathSegment(turnId))/interrupt", input: .object([:])); await reload() }
                        catch { store.notice = error.localizedDescription }
                    }
                }
            }
            .sheet(isPresented: $showSettings) {
                NavigationStack {
                    MobileConversationSettingsView(path: path, projectId: conversation["projectId"].text, initial: currentSettings) { settings in
                        applySettings(settings)
                        await reload()
                    }
                }
            }
    }
    /// 原生键盘输入留在安全区域，发送中的草稿不能被另一请求覆盖。
    private func composer(status: String?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let status { MobileRunIndicator(title: status).font(.footnote) }
            Button { showSettings = true } label: {
                Label(currentSettings["model"]?.text.isEmpty == false ? (currentSettings["model"]?.text ?? "") : "会话设置", systemImage: "slider.horizontal.3")
                    .font(.footnote).lineLimit(1)
            }.accessibilityLabel("会话设置").disabled(!store.online || sending)
            HStack(alignment: .bottom, spacing: 12) {
                TextField(store.online ? "继续对话…" : "离线草稿…", text: $text, axis: .vertical).lineLimit(1...6).textFieldStyle(.roundedBorder).disabled(sending)
                Button { Task { await send() } } label: { Label(sending ? "发送中" : "发送", systemImage: "arrow.up.circle.fill").labelStyle(.iconOnly).font(.title) }
                    .disabled(!store.online || sending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }.padding().background(.bar)
    }

    /// 发送、准备和等待共用输入栏上方的运行位置。
    private func runStatus(hasLiveThinking: Bool, replyOwnsTail: Bool) -> String? {
        guard store.online, requests.isEmpty, plans.isEmpty, queue["contextCompaction"] == .null,
              !["approval", "user_input", "plan_confirmation"].contains(queue["waitReason"].text) else { return nil }
        if recoveringStream && (sending || !activeTurn.id.isEmpty) { return "正在恢复会话…" }
        if hasLiveThinking || replyOwnsTail { return nil }
        if !activeTurn.id.isEmpty { return "正在执行…" }
        let waiting = queue["waitReason"].text
        if sending || queue["state"]["type"].text == "dispatching" || (!queue["submissions"].values.isEmpty && ["dispatch_pending", "execution_context_preparing", "conversation_restoring"].contains(waiting)) {
            return "正在准备发送…"
        }
        return nil
    }
    /// 合并用户刷新和实时失效，避免慢响应覆盖新状态。
    private func reload() async {
        if refreshing { refreshAgain = true; return }
        refreshing = true
        defer {
            refreshing = false
            if refreshAgain { refreshAgain = false; snapshotRequest += 1 }
        }
        repeat {
            refreshAgain = false
            await readCurrent()
        } while refreshAgain && !Task.isCancelled
    }

    /// 重连先核对上次的事件游标，投影内容由同一会话的快照和历史页恢复。
    private func readCurrent() async {
        do {
            try await readSnapshot()
            error = ""
            await refreshInteractions()
            await fillHistoryGap()
        } catch is CancellationError { } catch { self.error = error.localizedDescription }
    }

    /// 接收时保持本页既有文字，订阅成功后从最后应用的序号补齐缺口。
    private func observeConversation() async {
        let connection = store.connectionRevision
        var delay = 1
        while !Task.isCancelled && store.online && store.connectionRevision == connection && streamsConversation {
            recoveringStream = true
            do {
                let socket = try store.openConversationEvents(projectId: conversation["projectId"].text, conversationId: conversation.id)
                defer { store.closeConversationEvents(socket) }
                try await withTaskCancellationHandler {
                    let handshake = try await MobileAPI.receiveEvent(socket)
                    try Task.checkCancellation()
                    guard handshake["type"].text == "connected", handshake["protocol"].text == mobileProtocolIdentity,
                          handshake["projectId"].text == conversation["projectId"].text, handshake["conversationId"].text == conversation.id else {
                        throw MobileAPIError(status: 409, message: "会话订阅身份已变化。")
                    }
                    if snapshot == .null { try await readSnapshot() }
                    try await replayEvents()
                    placementRequest += 1
                    interactionRequest += 1
                    recoveringStream = false
                    error = ""
                    delay = 1
                    while !Task.isCancelled && store.online && streamsConversation && store.connectionRevision == connection {
                        let event = try await MobileAPI.receiveEvent(socket)
                        try Task.checkCancellation()
                        if event["sequence"].integer > progress.sequence + 1 { try await replayEvents() }
                        try applyEvents([event])
                    }
                } onCancel: {
                    socket.cancel(with: .goingAway, reason: nil)
                }
            } catch is CancellationError {
                return
            } catch let failure as MobileAPIError where failure.status == 409 {
                guard !Task.isCancelled, store.online else { return }
                do {
                    try await readSnapshot(reset: true)
                    interactionRequest += 1
                    await fillHistoryGap()
                } catch is CancellationError { return }
                catch { self.error = error.localizedDescription }
            } catch {
                // 长连接单独失败时，原有快照仍能在重试期间继续更新。
                guard !Task.isCancelled, store.online else { return }
                snapshotRequest += 1
            }
            guard !Task.isCancelled, store.online, streamsConversation else { break }
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(delay * 2, 15)
        }
        if !Task.isCancelled { recoveringStream = false }
    }

    /// 回放保留原序号；日志裁剪、代次变化或无法补齐时改用权威快照。
    private func replayEvents() async throws {
        // ponytail: 断线最多补八页，长时间离线直接从当前快照及历史分页恢复。
        for _ in 0..<8 {
            try Task.checkCancellation()
            let start = progress.sequence
            let generation = progress.generation
            let page = try await store.read(path + "/events?afterSequence=\(start)&syncStreamGeneration=\(pathSegment(generation))", cached: false)
            let pageGeneration = page["syncStreamGeneration"].text
            guard page["conversationId"].text == conversation.id, !pageGeneration.isEmpty,
                  progress.generation.isEmpty || pageGeneration == progress.generation,
                  !page["requestedBeforeBaseline"].flag, page["throughEventSeq"].integer >= start else {
                throw MobileAPIError(status: 409, message: "会话增量已过期或发生变化。")
            }
            if progress.generation.isEmpty { progress.generation = pageGeneration }
            try applyEvents(page["events"].values)
            guard page["nextCursor"].integer <= progress.sequence else { throw MobileAPIError(status: 409, message: "会话增量未补齐。") }
            if !page["hasMore"].flag { return }
            if progress.sequence <= start { break }
        }
        throw MobileAPIError(status: 409, message: "会话增量超出单次恢复范围。")
    }

    /// 小批累计正文原位替换；轮次终态在请求快照前立即停止活动思考。
    private func applyEvents(_ events: [JSONValue]) throws {
        guard !events.isEmpty else { return }
        var next = progress
        var refreshSnapshot = false
        var refreshInteractions = false
        var messageChanged = false
        for event in events {
            let generation = event["syncStreamGeneration"].text
            let sequence = event["sequence"].integer
            guard event["projectId"].text == conversation["projectId"].text, event["conversationId"].text == conversation.id,
                  !generation.isEmpty, next.generation.isEmpty || next.generation == generation, sequence > 0 else {
                throw MobileAPIError(status: 409, message: "会话增量身份或代次不一致。")
            }
            if sequence <= next.sequence { continue }
            guard sequence == next.sequence + 1 else { throw MobileAPIError(status: 409, message: "会话增量存在缺口。") }
            next.generation = generation
            next.sequence = sequence
            switch event["type"].text {
            case "conversation.turn.started":
                if !event["turn"].id.isEmpty {
                    next.activeTurn = event["turn"]
                    next.turnSequence = sequence
                }
                refreshInteractions = true
            case "conversation.turn.completed", "conversation.turn.retrying":
                let running = next.activeTurn ?? snapshot["activeTurn"]
                let turn = event["turn"]
                if !turn.id.isEmpty && (turn.id == running.id || (!turn["providerTurnId"].text.isEmpty && turn["providerTurnId"] == running["providerTurnId"])) {
                    next.activeTurn = .null
                    next.turnSequence = sequence
                }
                refreshSnapshot = true
            case "conversation.interactions.changed":
                refreshInteractions = true
            case "conversation.snapshot.changed":
                refreshSnapshot = true
            default:
                if event["item"] != .null {
                    next.updateItem(event["item"])
                    messageChanged = true
                    refreshSnapshot = refreshSnapshot || event["refreshSnapshot"].flag
                }
            }
        }
        if messageChanged && tailVisible { scrollRequest += 1 }
        progress = next
        if refreshSnapshot { snapshotRequest += 1 }
        else if refreshInteractions { interactionRequest += 1 }
    }

    /// 恢复时读取快照，写操作刚返回的设置不会被未完成的旧查询覆盖。
    private func readSnapshot(reset: Bool = false) async throws {
        let settingsAtRead = settingsRevision
        let value = try await store.read(path + "/readable-snapshot")
        try Task.checkCancellation()
        if reset && !store.online { throw CancellationError() }
        let savedWhileReading = settingsAtRead != settingsRevision ? snapshot["conversation"]["nextTurnSettings"] : .null
        try applySnapshot(value, reset: reset)
        if savedWhileReading != .null { applySettings(savedWhileReading) }
    }

    /// 请求、审批和队列状态更新时只读各自的权威投影。
    private func refreshInteractions() async {
        let connection = store.connectionRevision
        let request = interactionRequest
        guard store.online else { return }
        do {
            async let interactions = store.read(path + "/pending-requests", cached: false)
            async let queueState = store.read(path + "/queue-state", cached: false)
            let (current, waiting) = try await (interactions, queueState)
            try Task.checkCancellation()
            guard store.online, store.connectionRevision == connection, request == interactionRequest else { return }
            requests = current["requests"].values
            if let answered = current.dictionary["answeredRequests"] {
                answeredRequests = answered.values
                let cachePath = path + "/answered-requests"
                if store.cachedRead(cachePath) != answered { store.rememberRead(answered, at: cachePath) }
            }
            plans = current["planImplementationRequests"].values
            queue = waiting
        } catch is CancellationError { } catch {
            if store.online { self.error = error.localizedDescription }
        }
    }

    /// 同代次保留已加载历史；位置重建或过期游标以当前快照重新开始。
    private func applySnapshot(_ value: JSONValue, reset: Bool) throws {
        let next = value["snapshot"]
        let page = value["history"]
        guard next["conversation"].id == conversation.id, page["conversationId"].text == conversation.id else {
            throw MobileAPIError(status: 409, message: "会话快照身份不匹配，请重新打开会话。")
        }
        let generationChanged = snapshot["eventStreamGeneration"] != .null && snapshot["eventStreamGeneration"] != next["eventStreamGeneration"]
        let changed = snapshot != .null && (generationChanged || snapshot["orderEpoch"] != next["orderEpoch"] || (reset && next["throughEventSeq"].integer < snapshot["throughEventSeq"].integer))
        if snapshot != .null && !changed && next["throughEventSeq"].integer < snapshot["throughEventSeq"].integer { return }
        if snapshot == .null || tailVisible { scrollRequest += 1 }
        if snapshot == .null || changed || history.isEmpty {
            if changed { placements = [:] }
            history = []
            cursor = page["nextCursor"].text
            gapCursor = ""
        }
        let rows = page["items"].values
        if let last = history.last, let first = rows.first, first["sequence"].integer > last["sequence"].integer + 1 {
            if gapCursor.isEmpty { gapThrough = last["sequence"].integer }
            gapCursor = page["nextCursor"].text
        }
        snapshot = next
        mergeHistory(rows)
        progress.adoptSnapshot(next, history: history, reset: reset)
        placementRequest += 1
    }

    /// 与桌面使用同一位置查询。只采纳 Mac 明确返回的删除，普通分页缺项保留。
    private func reconcilePlacements() async {
        guard store.online, store.transcriptPlacements else { return }
        let epoch = snapshot["orderEpoch"]
        let request = placementRequest
        let connection = store.connectionRevision
        let turns = snapshot["recentClosedTurns"].values + [snapshot["activeTurn"]]
        let summaries = turns.flatMap { [$0["openingUserMessage"], $0["completionOutput"]] }
        let rows = history + summaries + snapshot["activeTurn"]["activeItems"].values + progress.visibleItems + answeredRequests
        let ids = Array(Set(rows.map { $0["transcript"]["placement"]["entryId"].text }.filter { !$0.isEmpty })).sorted()
        do {
            var updates = placements
            for start in stride(from: 0, to: ids.count, by: 64) {
                let group = ids[start..<min(start + 64, ids.count)]
                let batch = try await store.query(path + "/transcript/placements", input: .object(["entryIds": .array(group.map(JSONValue.string))]))
                guard request == placementRequest, connection == store.connectionRevision, batch["conversationId"].text == conversation.id, epoch == snapshot["orderEpoch"] else { return }
                guard batch["orderEpoch"] == epoch else { snapshotRequest += 1; return }
                for placement in batch["placements"].values {
                    updates[placement["entryId"].text] = MobilePlacementUpdate(revision: placement["placementRevision"].integer, placement: placement)
                }
                for id in batch["removedEntryIds"].values {
                    updates[id.text] = MobilePlacementUpdate(revision: batch["revision"].integer, placement: nil)
                }
            }
            try Task.checkCancellation()
            placements = updates
        } catch is CancellationError { } catch {
            if store.online { self.error = error.localizedDescription }
        }
    }

    /// 逆向补页直至接上已读历史；单次最多四页，剩余内容提供继续入口。
    private func fillHistoryGap() async {
        guard store.online, !gapCursor.isEmpty, !paging else { return }
        paging = true
        defer { paging = false }
        do {
            for _ in 0..<4 {
                let current = gapCursor
                let page = try await readHistory(cursor: current)
                guard gapCursor == current else { return }
                let rows = page["items"].values
                mergeHistory(rows)
                let next = page["nextCursor"].text
                gapCursor = rows.contains(where: { $0["sequence"].integer <= gapThrough }) || next == current ? "" : next
                if gapCursor.isEmpty { break }
            }
        } catch is CancellationError { } catch { self.error = error.localizedDescription }
    }
    /// 用稳定条目身份合并分页，保留相同正文的不同用户消息。
    private func mergeHistory(_ rows: [JSONValue]) {
        var indexed: [String: JSONValue] = [:]
        for row in history + rows { indexed[row.id] = row }
        history = indexed.values.sorted { $0["sequence"].integer < $1["sequence"].integer }
    }
    /// 游标由服务端签发；超过当前页仍可继续读取，不把截断当完整历史。
    private func loadOlder() async {
        guard !paging, !cursor.isEmpty else { return }
        paging = true
        defer { paging = false }
        do {
            let current = cursor
            let page = try await readHistory(cursor: current)
            guard cursor == current else { return }
            mergeHistory(page["items"].values)
            cursor = page["nextCursor"].text
        } catch is CancellationError { } catch { self.error = error.localizedDescription }
    }
    private func readHistory(cursor: String) async throws -> JSONValue {
        try await store.read(path + "/model-history?direction=tail&cursor=\(pathSegment(cursor))")
    }
    /// 审批时先提交会话权限，随后仍走原审批回执。
    private func fullAccessAction(for request: JSONValue) -> (() async throws -> Void)? {
        let turnId = activeTurn.id
        guard !readOnly, !turnId.isEmpty, request["turnId"].text == turnId, request["expertExecutionId"] == .null,
              request["payload"]["taskWorkAssignment"] == .null, currentSettings["model"]?.text.isEmpty == false else { return nil }
        return {
            async let currentChoice = store.read(path + "/choice", cached: false)
            async let latest = store.read(path + "/readable-snapshot", cached: false)
            async let pending = store.read(path + "/pending-requests", cached: false)
            let (choice, current, requests) = try await (currentChoice, latest, pending)
            var settings = mobileConversationSettings(snapshot: current["snapshot"], choice: choice)
            guard current["snapshot"]["activeTurn"].id == turnId,
                  requests["requests"].values.contains(where: { $0.id == request.id }),
                  settings["model"]?.text.isEmpty == false else {
                throw MobileAPIError(status: 409, message: "原轮次已变化，请刷新后处理审批。")
            }
            if settings["permissionMode"] == .string("full-access") { return }
            settings["permissionMode"] = .string("full-access")
            let applied = try await store.mutate(path + "/next-turn-settings", method: "PATCH", input: .object(settings))
            applySettings(applied)
        }
    }
    /// 写入结果立即接管当前输入栏，防止下一条消息沿用保存前的设置。
    private func applySettings(_ value: JSONValue) {
        guard !value["model"].text.isEmpty else { return }
        var state = snapshot.dictionary
        var info = snapshot["conversation"].dictionary
        info["nextTurnSettings"] = value
        state["conversation"] = .object(info)
        snapshot = .object(state)
        settingsRevision += 1
    }
    /// 普通续聊沿用现有队列规则，不在手机自行判断 Provider 写入结果。
    private func send() async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        do {
            var input: [String: JSONValue] = [:]
            if !store.inheritsNextTurnSettings {
                // 旧主机需要显式模型参数，权限始终由 Mac 自行读取。
                let latest = try await store.read(path + "/readable-snapshot", cached: false)
                input = latest["snapshot"]["conversation"]["nextTurnSettings"].dictionary
                input.removeValue(forKey: "permissionMode")
            }
            input["content"] = .string(text)
            _ = try await store.mutate(path + "/messages", input: .object(input))
            text = ""
            if streamsConversation { await refreshInteractions() }
            else { await reload() }
        }
        catch { store.notice = error.localizedDescription }
    }
    /// 已读确认使用刚读取的列表修订号，不能吞掉后来到达的注意事项。
    private func acknowledge() async {
        do {
            let choice = store.conversations.first { $0.id == conversation.id } ?? conversation
            let revision = choice["attentionRevision"].integer
            let result = try await store.mutate(path + "/attention-acknowledgement", method: "PUT", input: .object(["expectedRevision": .number(Double(revision))]), expectedRevision: revision)
            if result["acknowledged"] == .bool(false) { error = "会话状态已更新，请查看最新内容后再标为已读。" }
            await store.refresh()
        } catch { store.notice = error.localizedDescription }
    }
}

/// 保存会话已选模型时保留原加速档和上下文预算。
private func mobileConversationSettings(snapshot: JSONValue, choice: JSONValue) -> [String: JSONValue] {
    let conversation = snapshot["conversation"]
    let persisted = conversation["nextTurnSettings"]
    if !persisted["model"].text.isEmpty { return persisted.dictionary }
    let provider = conversation["providerSettings"]
    let selection = choice["modelSelection"].text
    let model = selection.isEmpty ? provider["model"].text : selection
    var settings: [String: JSONValue] = [:]
    if !model.isEmpty { settings["model"] = .string(model) }
    let permission = choice["permissionMode"].text
    settings["permissionMode"] = .string(permission.isEmpty ? "read-only" : permission)
    settings["collaborationMode"] = .string(choice["collaborationMode"].text == "plan" ? "plan" : "default")
    for key in ["effort", "serviceTier"] where provider.dictionary[key] != nil { settings[key] = provider[key] }
    if conversation.dictionary["contextCapacityTokens"] != nil { settings["contextCapacityTokens"] = conversation["contextCapacityTokens"] }
    return settings
}

/// 会话设置沿用桌面的持久命令；输入框只负责发送正文。
private struct MobileConversationSettingsView: View {
    let path: String
    let projectId: String
    let initial: [String: JSONValue]
    let onSaved: (JSONValue) async -> Void
    @Environment(MobileStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var selection: [String: String] = [:]
    @State private var capabilities: JSONValue = .null
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                ModelOptions(capabilities: capabilities, allowFollow: false, selection: $selection)
            } footer: {
                Text("保存后更新会话设置。权限会立即同步到当前执行。")
            }
            if let error { Text(error).font(.footnote).foregroundStyle(.orange) }
        }
        .navigationTitle("会话设置")
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(busy) }
            ToolbarItem(placement: .confirmationAction) {
                Button(busy ? "保存中…" : "保存") { Task { await save() } }
                    .disabled(!store.online || busy || selection["model"]?.isEmpty != false)
            }
        }
        .interactiveDismissDisabled(busy)
        .task {
            do {
                capabilities = try await store.read("/api/projects/\(pathSegment(projectId))/codex-conversation-capabilities", cached: false)
                let initialModel = initial["model"]?.text ?? ""
                let capabilitiesModels = capabilities["models"].values
                let matching = capabilitiesModels.first { $0.id == initialModel } ?? capabilitiesModels.first { $0["model"].text == initialModel && $0["sourceId"].text == "codex" }
                selection = initial.mapValues(\.text)
                selection["model"] = matching?.id ?? (initialModel.isEmpty ? capabilities["preferredModel"].text : initialModel)
            } catch is CancellationError { } catch { self.error = error.localizedDescription }
        }
    }

    private func save() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        var input = selection.filter { $0.key != "contextCapacityTokens" && !$0.value.isEmpty }.mapValues(JSONValue.string)
        if input["model"] == initial["model"] {
            input["contextCapacityTokens"] = initial["contextCapacityTokens"]
            if input["serviceTier"] == nil && initial["serviceTier"] == .null { input["serviceTier"] = .null }
        }
        do {
            let settings = try await store.mutate(path + "/next-turn-settings", method: "PATCH", input: .object(input))
            await onSaved(settings)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

/// 消息正文、问题与过程入口共享稳定的原始条目身份。
struct MessageView: View {
    /// 已归并的消息和可验证的原轮次信息。
    let message: MobileMessage
    let path: String
    let providerTurnId: String
    let active: Bool
    let liveThinking: Bool
    let handoffs: [MobileMessage]
    let refresh: () async -> Void
    /// 系统文字渲染支持选取，不执行消息中的 HTML。
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if message.kind != "reasoning" {
                Text(message.role == "user" ? "你" : message.kind == "plan" ? "计划" : "Agent").font(.caption.bold()).foregroundStyle(.secondary)
            }
            if message.kind == "reasoning" {
                if liveThinking {
                    MobileRunIndicator(title: "正在思考…").font(.footnote)
                    if !message.visibleText.isEmpty { MobileReasoningText(text: message.visibleText) }
                } else if !message.visibleText.isEmpty {
                    DisclosureGroup("思考摘要") { MobileReasoningText(text: message.visibleText) }
                }
            } else { Text(message.visibleText).textSelection(.enabled) }
            if !message.contentHandle.isEmpty {
                NavigationLink(message.kind == "reasoning" ? "读取完整思考" : "读取完整正文") {
                    ContentPageView(path: path, handle: message.contentHandle, title: message.kind == "reasoning" ? "思考内容" : "消息正文")
                }
            }
            if message.metadata["delivery"].text == "async", !message.metadata["questions"].values.isEmpty {
                AsyncQuestionView(path: path, message: message, providerTurnId: providerTurnId, active: active, refresh: refresh)
            }
            if message.role != "user" && message.kind != "reasoning" { NavigationLink("查看此轮过程与差异") { TurnDetailsView(path: path, turnId: message.turnId, handoffs: handoffs) }.font(.caption) }
        }.padding(.vertical, 6)
    }
}

/// 系统减少动态效果开启时，保留文字及静态运行标识。
private struct MobileRunIndicator: View {
    let title: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        if reduceMotion { Label(title, systemImage: "circle.dotted") }
        else { ProgressView(title) }
    }
}

/// 保留模型返回的段落及内联标记，系统文字仍可选取。
private struct MobileReasoningText: View {
    let text: String
    var body: some View {
        let content = (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
        Text(content).font(.footnote).foregroundStyle(.secondary).textSelection(.enabled)
    }
}

/// 计划进度使用 Mac 提供的同一份步骤和状态。
private struct MobilePlanSteps: View {
    let plan: JSONValue
    var body: some View {
        if !plan["explanation"].text.isEmpty { Text(plan["explanation"].text) }
        ForEach(Array(plan["steps"].values.enumerated()), id: \.offset) { _, step in
            let status = step["status"].text
            Label(step["step"].text, systemImage: status == "completed" ? "checkmark.circle" : status == "inProgress" ? "circle.dotted" : "circle")
                .accessibilityValue(status == "completed" ? "已完成" : status == "inProgress" ? "进行中" : "待开始")
        }
    }
}

/// 每一轮的过程和文件差异都按需分页读取。
struct TurnDetailsView: View {
    /// 明确的会话与本地轮次身份。
    let path: String
    let turnId: String
    var handoffs: [MobileMessage] = []
    @Environment(MobileStore.self) private var store
    @State private var process: [JSONValue] = []
    @State private var files: [JSONValue] = []
    @State private var summary: JSONValue = .null
    @State private var processCursor = ""
    @State private var fileCursor = ""
    @State private var error = ""
    @State private var busy = false
    /// 所有差异正文均使用服务端授权句柄，不能请求本机任意文件。
    var body: some View {
        List {
            Section { MacStatusView(); if !error.isEmpty { Text(error).foregroundStyle(.orange) } }
            Section("文件差异") {
                if summary == .null { Text("此轮没有可用差异").foregroundStyle(.secondary) }
                else {
                    Text("\(summary["fileCount"].integer) 个文件 · +\(summary["addedLines"].integer) −\(summary["deletedLines"].integer)")
                    if !summary["unavailableReason"].text.isEmpty { Text(summary["unavailableReason"].text).foregroundStyle(.orange) }
                    ForEach(files, id: \.id) { file in
                        if !file["diffHandle"].text.isEmpty {
                            NavigationLink { ContentPageView(path: path, handle: file["diffHandle"].text, title: file["newPath"].text.isEmpty ? file["oldPath"].text : file["newPath"].text, monospaced: true) } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(file["newPath"].text.isEmpty ? file["oldPath"].text : file["newPath"].text)
                                    Text("+\(file["addedLines"].integer) −\(file["deletedLines"].integer)").foregroundStyle(.secondary)
                                }.font(.footnote)
                            }
                        } else { Text((file["newPath"].text.isEmpty ? file["oldPath"].text : file["newPath"].text) + " · " + (file["unavailableReason"].text.isEmpty ? "差异尚未就绪" : file["unavailableReason"].text)).font(.footnote) }
                    }
                    if !fileCursor.isEmpty { Button("更多文件") { Task { await loadFiles(more: true) } }.disabled(busy || !store.online) }
                }
            }
            Section("执行过程") {
                ForEach(handoffs) { message in
                    DisclosureGroup("操作交接") {
                        Text(message.visibleText).textSelection(.enabled)
                        if !message.contentHandle.isEmpty { NavigationLink("读取完整交接") { ContentPageView(path: path, handle: message.contentHandle, title: "操作交接") } }
                    }
                }
                ForEach(process, id: \.id) { item in
                    DisclosureGroup(item["title"].text + " · " + statusText(item["status"].text)) {
                        Text(item["detail"].visibleText).font(.footnote).textSelection(.enabled)
                        if !item["detail"]["contentHandle"].text.isEmpty { NavigationLink("读取详细内容") { ContentPageView(path: path, handle: item["detail"]["contentHandle"].text, title: item["title"].text) } }
                        if !item["toolResult"]["handle"].text.isEmpty { NavigationLink("工具结果") { ContentPageView(path: path, handle: item["toolResult"]["handle"].text, title: "工具结果", toolResult: true) } }
                    }
                }
                if !processCursor.isEmpty { Button("更多过程") { Task { await loadProcess(more: true) } }.disabled(busy || !store.online) }
            }
        }.navigationTitle("过程与差异").navigationBarTitleDisplayMode(.inline)
            .task { await load() }.refreshable { await load() }
    }
    /// 初次打开和手动刷新都从服务端最新摘要开始。
    private func load() async {
        await loadProcess(more: false)
        do { summary = try await store.read(path + "/turns/\(pathSegment(turnId))/change-set/summary"); if summary != .null { await loadFiles(more: false) } }
        catch { self.error = error.localizedDescription }
    }
    /// 单独分页过程，避免手机预读整个工具日志。
    private func loadProcess(more: Bool) async {
        busy = true; defer { busy = false }
        do { let page = try await store.read(path + "/turns/\(pathSegment(turnId))/process" + (more ? "?cursor=\(pathSegment(processCursor))" : "")); process = (more ? process : []) + page["items"].values; processCursor = page["nextCursor"].text; error = "" }
        catch { self.error = error.localizedDescription }
    }
    /// 文件清单使用变化集自己的游标，不与过程游标混用。
    private func loadFiles(more: Bool) async {
        busy = true; defer { busy = false }
        do { let page = try await store.read(path + "/turns/\(pathSegment(turnId))/change-set/\(pathSegment(summary.id))/files" + (more ? "?cursor=\(pathSegment(fileCursor))" : "")); files = (more ? files : []) + page["items"].values; fileCursor = page["nextCursor"].text; error = "" }
        catch { self.error = error.localizedDescription }
    }
}

/// 长正文按页展示，追加使用服务端字符偏移，不把字节数当字符数。
struct ContentPageView: View {
    /// 会话授权范围、只读内容句柄及展示样式。
    let path: String
    let handle: String
    let title: String
    var monospaced = false
    var toolResult = false
    @Environment(MobileStore.self) private var store
    @State private var text = ""
    @State private var offset: Int? = 0
    @State private var busy = false
    @State private var error = ""
    /// 差异保留换行及符号，避免 Markdown 改写代码。
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                MacStatusView()
                Text(text).font(monospaced ? .system(.footnote, design: .monospaced) : .body).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                if !error.isEmpty { Text(error).foregroundStyle(.orange) }
                if offset != nil { Button(busy ? "读取中…" : "继续读取") { Task { await load() } }.disabled(busy) }
            }.padding()
        }.navigationTitle(title).navigationBarTitleDisplayMode(.inline).task { if text.isEmpty { await load() } }
    }
    /// 正文句柄失效时明确报错，由上一页刷新获取新句柄。
    private func load() async {
        guard let offset, !busy else { return }
        busy = true; defer { busy = false }
        do {
            let value = try await store.read(path + (toolResult ? "/tool-results" : "/content") + "?handle=\(pathSegment(handle))&offset=\(offset)&" + (toolResult ? "limit=16384" : "byteLimit=32768"))
            let next = value["nextOffset"]
            guard next == .null || next.integer > offset else { throw MobileAPIError(status: 409, message: "正文位置已变化，请重新打开查看。") }
            text += value["text"].text
            self.offset = next == .null ? nil : next.integer
            error = ""
        } catch { self.error = error.localizedDescription }
    }
}

/// 会话中途切换模型时的轻量分割线，点击信息图标弹出统一提示。
struct ModelSwitchDividerView: View {
    let routeSwitch: JSONValue
    @State private var showInfo = false

    private static let noticeCopy = "中途切换模型可能会影响回复质量，并需要重新建立上下文。"

    var body: some View {
        let fromModel = routeSwitch["from"]["modelId"].text
        let toModel = routeSwitch["to"]["modelId"].text
        let fromSource = routeSwitch["from"]["sourceId"].text.isEmpty ? routeSwitch["from"]["runtimeKind"].text : routeSwitch["from"]["sourceId"].text
        let toSource = routeSwitch["to"]["sourceId"].text.isEmpty ? routeSwitch["to"]["runtimeKind"].text : routeSwitch["to"]["sourceId"].text
        let disambiguate = fromModel == toModel && fromSource != toSource
        let fromText = disambiguate && !fromSource.isEmpty ? "\(providerDisplayName(fromSource)) / \(fromModel)" : fromModel
        let toText = disambiguate && !toSource.isEmpty ? "\(providerDisplayName(toSource)) / \(toModel)" : toModel

        HStack(spacing: 8) {
            Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5)
            HStack(spacing: 5) {
                Text(fromText).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail)
                Image(systemName: "arrow.right").font(.system(size: 10, weight: .medium)).foregroundStyle(.tertiary)
                Text(toText).foregroundStyle(.primary.opacity(0.85)).fontWeight(.medium).lineLimit(1).truncationMode(.tail)
                Button { showInfo = true } label: {
                    Image(systemName: "info.circle").font(.system(size: 13)).foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Self.noticeCopy)
                .popover(isPresented: $showInfo) {
                    Text(Self.noticeCopy)
                        .font(.footnote)
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: 260, alignment: .leading)
                        .padding(12)
                        .presentationCompactAdaptation(.popover)
                }
            }
            .font(.caption)
            .layoutPriority(1)
            Rectangle().fill(Color(uiColor: .separator)).frame(height: 0.5)
        }
        .padding(.vertical, 2)
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("模型已从 \(fromText) 切换为 \(toText)")
    }

    private func providerDisplayName(_ sourceId: String) -> String {
        switch sourceId {
        case "codex": return "Codex"
        case "copilot": return "GitHub Copilot"
        case "antigravity": return "Google Antigravity"
        case "grok": return "Grok Build"
        case "deepseek": return "DeepSeek"
        case "bailian": return "阿里云百炼"
        case "kilo": return "Kilo"
        case "kimi": return "Kimi"
        case "zai": return "Z.ai"
        default: return sourceId
        }
    }
}

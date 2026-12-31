import Foundation

public enum ReconciliationPlan: Sendable, Equatable {
    case incrementalCatchUp(runId: String, afterEventId: Int, queue: [QueuedItem], needsReconnect: Bool)
    case fullReplay(baseMessages: [ChatMessage], runId: String, queue: [QueuedItem])
    case idleOrExternal(messages: [ChatMessage], clearedActiveRun: Bool)
}

public struct StreamEventEffect: Sendable, Equatable {
    public var boundSessionId: String?
    public var boundEngine: String?
    public var nextRunId: String?
    public var runFinished: Bool
    public var shouldRefreshSessions: Bool

    public init(
        boundSessionId: String? = nil,
        boundEngine: String? = nil,
        nextRunId: String? = nil,
        runFinished: Bool = false,
        shouldRefreshSessions: Bool = false
    ) {
        self.boundSessionId = boundSessionId
        self.boundEngine = boundEngine
        self.nextRunId = nextRunId
        self.runFinished = runFinished
        self.shouldRefreshSessions = shouldRefreshSessions
    }
}

public enum RoomReconciler: Sendable {
    /// An older cast can acquire a reading while a different response is
    /// streaming. Keep the response, its cursor, and the reader's position.
    public static func refreshFeedback(from disk: [ChatMessageDTO], in messages: inout [ChatMessage]) {
        var byID: [String: ChatMessageDTO] = [:]
        for row in disk where row.role == "user" && row.feedback != nil {
            if let id = row.castID { byID[id.lowercased()] = row }
        }
        for i in messages.indices where messages[i].role == .user {
            guard let id = messages[i].castID, let row = byID[id.lowercased()],
                  row.text == messages[i].text, row.feedback != messages[i].feedback else { continue }
            messages[i].feedback = row.feedback
        }
    }

    /// A finished turn can only be followed in the original room. Before the
    /// agent supplies a room ID the Desk can show the run ID in its place.
    public static func canFollowUp(
        runId: String, activeRunId: String?, room: SessionSummary?, engine: String?
    ) -> Bool {
        guard let room, !room.id.isEmpty, room.id != runId, room.engine == engine else { return false }
        return activeRunId == nil || activeRunId == runId
    }

    /// Computes the authoritative room reconciliation plan after fetching `SessionDetailResponse`.
    public static func reconcile(
        detail: SessionDetailResponse,
        currentMessages: [ChatMessage],
        currentActiveRunId: String?,
        currentLastEventId: Int,
        streamIsOpen: Bool,
        externallyRunning: Bool,
        forceReattach: Bool
    ) -> ReconciliationPlan {
        let diskMessages = mapServerMessages(detail.messages, engine: detail.engine, sessionId: detail.id)
        let serverRun: ActiveRunSummary? = {
            guard let run = detail.activeRun, run.status == "running" else { return nil }
            return run
        }()

        if let serverRun {
            let queue = serverRun.queue ?? []

            // Fast path: already tracking this exact runId with a valid incremental cursor
            let canIncrementalCatchUp =
                currentActiveRunId == serverRun.runId &&
                currentLastEventId > 0 &&
                !currentMessages.isEmpty

            if canIncrementalCatchUp {
                let behindServer = (serverRun.lastSeq ?? 0) > currentLastEventId
                let needsReconnect = forceReattach || !streamIsOpen || behindServer
                return .incrementalCatchUp(
                    runId: serverRun.runId,
                    afterEventId: currentLastEventId,
                    queue: queue,
                    needsReconnect: needsReconnect
                )
            }

            // Full authoritative re-attach (mid-run open, Jetsam reload, or newly discovered run)
            let baseMessages = deduplicateDiskMessages(
                diskMessages,
                for: serverRun,
                engine: detail.engine,
                sessionId: detail.id
            )
            return .fullReplay(
                baseMessages: baseMessages,
                runId: serverRun.runId,
                queue: queue
            )
        }

        // No active Think run on server
        let clearedActiveRun = currentActiveRunId != nil
        var nextMessages = diskMessages

        // Keep live Mac sessions visibly streaming instead of showing a frozen collapsed Thinking block
        if externallyRunning {
            if let lastIdx = nextMessages.indices.last {
                if nextMessages[lastIdx].role == .assistant {
                    // Its last words came from the Mac's disk, so all that's known is that more is coming.
                    nextMessages[lastIdx].status = .streaming
                    nextMessages[lastIdx].statusText = !nextMessages[lastIdx].text.isEmpty || nextMessages[lastIdx].thinking.isEmpty
                        ? "Working on Mac…"
                        : "Thinking on Mac…"
                } else if nextMessages[lastIdx].role == .user {
                    nextMessages.append(
                        ChatMessage(
                            id: "\(detail.engine):\(detail.id):external:assistant",
                            role: .assistant,
                            status: .streaming,
                            statusText: "Working on Mac…"
                        )
                    )
                }
            }
        }

        return .idleOrExternal(messages: nextMessages, clearedActiveRun: clearedActiveRun)
    }

    private static let syntheticUserPrefixes: [String] = [
        "<task-notification>",
        "<local-command-stdout>",
        "<local-command-stderr>",
        "<local-command-caveat>",
        "<cross-session-message",
        "<teammate-message",
        "<side-sessions-event>",
        "<heartbeat>",
        "<scheduled-task ",
        "<environment_context>",
        "<recommended_plugins>",
        "<skill>",
        "<user_instructions>",
        "<fork-boilerplate>",
        "<artifact-content-authored-by-others",
        "<context_summary>",
        "<system_message>",
        "this session is being continued from a previous conversation that ran out of context.",
        "continue the conversation from where it left off without asking the user any further questions.",
        "the following is a <system_message> not actually sent by the user.",
        "[cross-session delivery notice]",
        "[cross-session idle notice]",
        "[request interrupted by user]",
        "[request interrupted by user for tool use]",
        "[workflow harness — computed task]",
        "another claude session sent a message:",
        "agent message from ",
        "📬 relayed message",
        "<codex_delegation>",
    ]

    /// Returns true if a user message text is synthetic harness/runtime gibberish rather than human speech.
    public static func isSyntheticUserMessage(_ rawText: String) -> Bool {
        let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        if trimmed == "[object Object]" { return true }
        let lower = trimmed.lowercased()
        return syntheticUserPrefixes.contains { lower.hasPrefix($0) }
    }

    /// Returns true if a session is an automated temp-directory eval/plan run not initiated directly by Derek.
    public static func isAutomatedEphemeralSession(cwd: String?, title: String?) -> Bool {
        let cleanCwd = (cwd ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if cleanCwd == "/tmp" || cleanCwd.hasPrefix("/tmp/") ||
           cleanCwd == "/private/tmp" || cleanCwd.hasPrefix("/private/tmp/") ||
           cleanCwd.hasPrefix("/var/folders/") || cleanCwd.hasPrefix("/private/var/folders/") {
            return true
        }
        let cleanTitle = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if cleanTitle.hasPrefix("/plan ") && !cleanCwd.isEmpty && !cleanCwd.contains("/Developer") {
            return true
        }
        return false
    }

    /// Maps disk `ChatMessageDTO` records into deterministic `ChatMessage` UI values,
    /// filtering synthetic harness user messages and coalescing consecutive thinking-only assistant bars.
    public static func mapServerMessages(
        _ rawMessages: [ChatMessageDTO],
        engine: String,
        sessionId: String
    ) -> [ChatMessage] {
        var result: [ChatMessage] = []
        result.reserveCapacity(rawMessages.count)

        for (index, dto) in rawMessages.enumerated() {
            let msg = ChatMessage(from: dto, id: "\(engine):\(sessionId):msg:\(index)")
            if msg.role == .user && msg.attachments.isEmpty && isSyntheticUserMessage(msg.text) {
                continue
            }
            if msg.role == .assistant {
                let hasText = !msg.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                let hasThinking = !msg.thinking.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                if let lastIdx = result.indices.last,
                   result[lastIdx].role == .assistant,
                   result[lastIdx].text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                   // A reply that failed or was stopped ended there.
                   result[lastIdx].status == .done,
                   result[lastIdx].lanes == nil {
                    if hasText {
                        result[lastIdx].text = msg.text
                        result[lastIdx].working = msg.working
                    }
                    if hasThinking {
                        result[lastIdx].thinking = result[lastIdx].thinking.isEmpty
                            ? msg.thinking
                            : "\(result[lastIdx].thinking)\n\n\(msg.thinking)"
                    }
                    if !msg.tools.isEmpty {
                        result[lastIdx].tools.append(contentsOf: msg.tools)
                    }
                    if let ts = msg.ts, !ts.isEmpty {
                        result[lastIdx].ts = ts
                    }
                    result[lastIdx].status = msg.status
                    result[lastIdx].error = msg.error
                    result[lastIdx].note = msg.note
                    continue
                }
            }
            result.append(msg)
        }
        return result
    }

    /// A whole answer is read from its first words, so a room opens at the answer to his last
    /// order when that is longer than the screen. This is the one, or nil to open at the end:
    /// it isn't written yet, or his own words are the newest.
    public static func answerToOpenAt(_ messages: [ChatMessage]) -> String? {
        guard let last = messages.last, last.role == .assistant, last.status != .streaming else { return nil }
        let answer = messages.last { message in
            message.role == .user || (!message.working && message.text.contains { !$0.isWhitespace })
        }
        return answer?.role == .assistant ? answer?.id : nil
    }

    /// Normalizes a prompt string for deduplication comparison against disk transcripts.
    public static func normalizePromptForComparison(_ text: String) -> String {
        var cleaned = text
        if let range = cleaned.range(of: #"^@\[Quote\]\s*"#, options: .regularExpression) {
            cleaned.removeSubrange(range)
        }
        return cleaned
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Deduplicates partial disk messages against an in-flight `ActiveRunSummary` so SSE replay
    /// from `seq = 0` never duplicates the user prompt or partial `Thinking` blocks.
    public static func deduplicateDiskMessages(
        _ diskMessages: [ChatMessage],
        for activeRun: ActiveRunSummary,
        engine: String,
        sessionId: String
    ) -> [ChatMessage] {
        let normPrompt = normalizePromptForComparison(activeRun.prompt ?? "")
        let runAttCount = activeRun.attachments?.count ?? 0

        if let castID = activeRun.castID, let index = diskMessages.lastIndex(where: { $0.castID == castID }) {
            return Array(diskMessages[...index])
        }
        // The Mac's copy can come back without its cast's name. Its words, and when they were
        // written, still say which it is. The same words cast before are another request.
        let started = activeRun.startedAt.flatMap(RelativeTimeFormatter.parseISO8601)
        for index in diskMessages.indices.reversed().prefix(10) {
            let message = diskMessages[index]
            guard message.role == .user, activeRun.castID == nil || message.castID == nil else { continue }
            if let started, let written = message.ts.flatMap(RelativeTimeFormatter.parseISO8601),
               written < started.addingTimeInterval(-90) { continue }

            let msgNorm = normalizePromptForComparison(message.text)
            let textMatches = !normPrompt.isEmpty && msgNorm == normPrompt
            let attachmentOnlyMatches = normPrompt.isEmpty && runAttCount > 0 && msgNorm.isEmpty &&
                message.attachments.count == runAttCount
            if textMatches || attachmentOnlyMatches { return Array(diskMessages[...index]) }
        }

        // Fallback: user prompt hasn't flushed to disk yet; append it once before SSE replay
        var base = diskMessages
        if !normPrompt.isEmpty || runAttCount > 0 {
            base.append(
                ChatMessage(
                    id: "\(engine):\(sessionId):run:\(activeRun.runId):user",
                    role: .user,
                    text: activeRun.prompt ?? "",
                    attachments: activeRun.attachments ?? [],
                    status: .done,
                    castID: activeRun.castID,
                    spans: activeRun.spans,
                    readings: activeRun.readings,
                    feedback: activeRun.feedback,
                    quotes: activeRun.quotes,
                    ts: activeRun.startedAt
                )
            )
        }
        return base
    }

    /// Inserts or merges a mid-turn steered user message into `messages` without duplicating
    /// across SSE/HTTP race orders or attachment-stripped frames.
    public static func recordSteeredUserMessage(
        text: String,
        attachments: [AttachmentItem],
        id: String,
        ts: String? = nil,
        ensureStreamingAfter: Bool = false,
        castID: String? = nil,
        spans: [DraftSpan] = [],
        readings: [BookReading] = [],
        feedback: DraftAnalysis? = nil,
        quotes: [QuoteItem] = [],
        into messages: inout [ChatMessage]
    ) {
        let steeredText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !steeredText.isEmpty || !attachments.isEmpty else { return }

        let normSteered = normalizePromptForComparison(steeredText)
        let incomingAttIds = Set(attachments.map(\.id))

        let scanStart = castID == nil ? max(0, messages.count - 4) : 0
        if scanStart < messages.count {
            for idx in stride(from: messages.count - 1, through: scanStart, by: -1) {
                guard messages[idx].role == .user else { continue }
                let existingNorm = normalizePromptForComparison(messages[idx].text)
                let existingAttCount = messages[idx].attachments.count

                let textMatch = !normSteered.isEmpty && existingNorm == normSteered
                let attachmentCompatible =
                    existingAttCount == attachments.count ||
                    existingAttCount == 0 ||
                    attachments.isEmpty
                let attachmentOnlyMatch =
                    normSteered.isEmpty &&
                    existingNorm.isEmpty &&
                    !incomingAttIds.isEmpty &&
                    Set(messages[idx].attachments.map(\.id)) == incomingAttIds

                // The stream and the acknowledgement of one cast can arrive in
                // either order. Two identical casts are still two requests.
                if castID.map({ $0 == messages[idx].castID }) ?? ((textMatch && attachmentCompatible) || attachmentOnlyMatch) {
                    if existingAttCount == 0 && !attachments.isEmpty {
                        messages[idx].attachments = attachments
                    }
                    if !spans.isEmpty { messages[idx].spans = spans }
                    if !readings.isEmpty { messages[idx].readings = readings }
                    if messages[idx].feedback == nil { messages[idx].feedback = feedback }
                    if !quotes.isEmpty { messages[idx].quotes = quotes }
                    if messages[idx].badge == nil {
                        messages[idx].badge = "Sent mid-turn"
                    }
                    return
                }
            }
        }

        let userMsg = ChatMessage(
            id: id,
            role: .user,
            text: steeredText,
            attachments: attachments,
            badge: "Sent mid-turn",
            status: .done,
            castID: castID,
            spans: spans,
            readings: readings,
            feedback: feedback,
            quotes: quotes,
            ts: ts
        )
        if let lastIdx = messages.indices.last,
           messages[lastIdx].role == .assistant,
           messages[lastIdx].status == .streaming,
           (!messages[lastIdx].text.isEmpty || !messages[lastIdx].tools.isEmpty) {
            messages[lastIdx].status = .done
            messages.append(userMsg)
            messages.append(
                ChatMessage(
                    id: "stream-after-\(id)",
                    role: .assistant,
                    status: .streaming,
                    ts: ts
                )
            )
        } else if let lastIdx = messages.indices.last,
                  messages[lastIdx].role == .assistant,
                  messages[lastIdx].status == .streaming {
            messages.insert(userMsg, at: lastIdx)
        } else {
            messages.append(userMsg)
            if ensureStreamingAfter {
                messages.append(
                    ChatMessage(
                        id: "stream-after-\(id)",
                        role: .assistant,
                        status: .streaming,
                        ts: ts
                    )
                )
            }
        }
    }

    /// Applies a single `RunStreamEvent` onto the live message list and queue state,
    /// mirroring the Think web client's battle-tested reducer.
    @discardableResult
    public static func applyStreamEvent(
        _ event: RunStreamEvent,
        to messages: inout [ChatMessage],
        queuedItems: inout [QueuedItem]
    ) -> StreamEventEffect {
        var effect = StreamEventEffect(
            boundSessionId: event.sessionId,
            boundEngine: event.engine
        )

        func ensureStreamingAssistantIndex() -> Int {
            if let lastIdx = messages.indices.last,
               messages[lastIdx].role == .assistant,
               messages[lastIdx].status == .streaming {
                return lastIdx
            }
            messages.append(
                ChatMessage(
                    id: "stream:\(event.seq):\(messages.count)",
                    role: .assistant,
                    status: .streaming,
                    ts: event.ts
                )
            )
            return messages.count - 1
        }

        switch event.type {
        case "feedback":
            // The same words can be two orders, including in the same turn.
            if let id = event.castID, let feedback = event.feedback,
               let idx = messages.lastIndex(where: { $0.role == .user && $0.castID == id }) {
                messages[idx].feedback = feedback
            }

        case "steered":
            recordSteeredUserMessage(
                text: event.text ?? "",
                attachments: event.attachments ?? [],
                id: "steered:\(event.seq):\(messages.count)",
                ts: event.ts,
                ensureStreamingAfter: true,
                castID: event.castID,
                spans: event.spans,
                readings: event.readings,
                feedback: event.feedback,
                quotes: event.quotes,
                into: &messages
            )

        case "queue_updated":
            queuedItems = event.queue ?? []

        case "queued_started":
            if let lastIdx = messages.indices.last,
               messages[lastIdx].role == .assistant,
               messages[lastIdx].status == .streaming {
                messages[lastIdx].status = .done
            }
            let queuedPrompt = event.prompt ?? ""
            let queuedAtts = event.attachments ?? []
            let alreadyShown = event.castID.map { id in messages.contains { $0.castID == id } } ?? false
            if !alreadyShown && (!queuedPrompt.isEmpty || !queuedAtts.isEmpty) {
                messages.append(
                    ChatMessage(
                        id: "queued:\(event.seq):\(messages.count)",
                        role: .user,
                        text: queuedPrompt,
                        attachments: queuedAtts,
                        badge: "From queue",
                        status: .done,
                        castID: event.castID,
                        spans: event.spans,
                        readings: event.readings,
                        feedback: event.feedback,
                        quotes: event.quotes,
                        ts: event.ts
                    )
                )
            }
            queuedItems = event.queue ?? []
            _ = ensureStreamingAssistantIndex()
            effect.nextRunId = event.nextRunId
            effect.shouldRefreshSessions = true

        case "status":
            let idx = ensureStreamingAssistantIndex()
            messages[idx].statusText = event.statusText ?? event.text ?? ""

        case "delta":
            let idx = ensureStreamingAssistantIndex()
            messages[idx].statusText = ""
            let chunk = event.text ?? event.delta ?? ""
            if let lane = event.lane, !lane.isEmpty {
                var lanes = messages[idx].lanes ?? [:]
                lanes[lane, default: ""] += chunk
                messages[idx].lanes = lanes
            } else {
                messages[idx].text += chunk
            }

        case "thinking":
            let idx = ensureStreamingAssistantIndex()
            let chunk = event.text ?? event.delta ?? ""
            messages[idx].thinking += chunk

        case "tool":
            let idx = ensureStreamingAssistantIndex()
            if let tool = event.tool {
                let existingIndex: Int?
                if let toolId = tool.id, !toolId.isEmpty {
                    existingIndex = messages[idx].tools.firstIndex { $0.id == toolId }
                } else if tool.state == "done" || tool.state == "error" {
                    existingIndex = messages[idx].tools.lastIndex { $0.name == tool.name && $0.state != "done" }
                } else {
                    existingIndex = nil
                }

                if let existingIndex {
                    if let detail = tool.detail, !detail.isEmpty {
                        messages[idx].tools[existingIndex].detail = detail
                    }
                    if let state = tool.state, !state.isEmpty {
                        messages[idx].tools[existingIndex].state = state
                    }
                } else {
                    messages[idx].tools.append(tool)
                }
            }

        case "done":
            let idx = ensureStreamingAssistantIndex()
            messages[idx].statusText = ""
            if messages[idx].text.isEmpty, messages[idx].lanes == nil, let finalText = event.text {
                messages[idx].text = finalText
            }
            if let err = event.error, !err.isEmpty, messages[idx].error == nil {
                messages[idx].error = err
            }
            if event.stopped || event.note != nil {
                messages[idx].status = .stopped
                messages[idx].note = event.note
            } else if event.error != nil {
                messages[idx].status = .error
            } else {
                messages[idx].status = .done
            }
            if event.stopped || queuedItems.isEmpty {
                queuedItems = []
                effect.runFinished = true
                effect.shouldRefreshSessions = true
            }

        case "error":
            let idx = ensureStreamingAssistantIndex()
            messages[idx].statusText = ""
            messages[idx].status = .error
            messages[idx].error = event.error ?? "Turn failed."
            queuedItems = []
            effect.runFinished = true

        default:
            break
        }

        return effect
    }
}

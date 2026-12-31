import Foundation
import XCTest
@testable import ThinkCore

final class RoomReconcilerTests: XCTestCase {
    func testMidRunJetsamReloadDeduplicatesUserPromptAndPartialThinking() {
        let detail = SessionDetailResponse(
            engine: "claude",
            id: "sess_1",
            messages: [
                ChatMessageDTO(role: "user", text: "Earlier question"),
                ChatMessageDTO(role: "assistant", text: "Earlier answer"),
                ChatMessageDTO(role: "user", text: "@[Quote] Build   ThinkCore"),
                ChatMessageDTO(role: "assistant", text: "", thinking: "Partial thinking written to disk…"),
            ],
            activeRun: ActiveRunSummary(
                runId: "run_active",
                sessionId: "sess_1",
                engine: "claude",
                status: "running",
                prompt: "Build ThinkCore",
                lastSeq: 12,
                queue: [QueuedItem(id: "q_1", prompt: "Write tests next")]
            )
        )

        let plan = RoomReconciler.reconcile(
            detail: detail,
            currentMessages: [],
            currentActiveRunId: nil,
            currentLastEventId: 0,
            streamIsOpen: false,
            externallyRunning: false,
            forceReattach: true
        )

        guard case let .fullReplay(baseMessages, runId, queue) = plan else {
            return XCTFail("Expected .fullReplay, got \(plan)")
        }

        XCTAssertEqual(runId, "run_active")
        XCTAssertEqual(queue.count, 1)
        // Must keep up through the matching user prompt and strip the partial disk assistant Thinking block
        XCTAssertEqual(baseMessages.count, 3)
        XCTAssertEqual(baseMessages.map(\.role), [.user, .assistant, .user])
        XCTAssertEqual(baseMessages.last?.text, "@[Quote] Build   ThinkCore")
    }

    func testMidRunFallbackAppendsPromptWhenNotYetOnDisk() {
        let att = AttachmentItem(id: "att_1", name: "photo.jpg", mimeType: "image/jpeg", size: 1200, isImage: true)
        let detail = SessionDetailResponse(
            engine: "codex",
            id: "sess_2",
            messages: [
                ChatMessageDTO(role: "user", text: "Old turn"),
                ChatMessageDTO(role: "assistant", text: "Old reply"),
            ],
            activeRun: ActiveRunSummary(
                runId: "run_fresh",
                sessionId: "sess_2",
                engine: "codex",
                status: "running",
                startedAt: "2026-12-23T21:00:00Z",
                prompt: "Inspect this screenshot",
                attachments: [att],
                lastSeq: 3
            )
        )

        let plan = RoomReconciler.reconcile(
            detail: detail,
            currentMessages: [],
            currentActiveRunId: nil,
            currentLastEventId: 0,
            streamIsOpen: false,
            externallyRunning: false,
            forceReattach: false
        )

        guard case let .fullReplay(baseMessages, runId, _) = plan else {
            return XCTFail("Expected .fullReplay")
        }

        XCTAssertEqual(runId, "run_fresh")
        XCTAssertEqual(baseMessages.count, 3)
        XCTAssertEqual(baseMessages.last?.role, .user)
        XCTAssertEqual(baseMessages.last?.text, "Inspect this screenshot")
        XCTAssertEqual(baseMessages.last?.attachments, [att])
    }

    func testIncrementalCatchUpHealthyOpenStreamDoesNotReconnect() {
        let existing = [
            ChatMessage(id: "m1", role: .user, text: "Hello"),
            ChatMessage(id: "m2", role: .assistant, text: "Working", status: .streaming),
        ]
        let detail = SessionDetailResponse(
            engine: "claude",
            id: "sess_1",
            messages: [],
            activeRun: ActiveRunSummary(
                runId: "run_42",
                sessionId: "sess_1",
                engine: "claude",
                status: "running",
                lastSeq: 15,
                queue: []
            )
        )

        let plan = RoomReconciler.reconcile(
            detail: detail,
            currentMessages: existing,
            currentActiveRunId: "run_42",
            currentLastEventId: 15,
            streamIsOpen: true,
            externallyRunning: false,
            forceReattach: false
        )

        XCTAssertEqual(
            plan,
            .incrementalCatchUp(runId: "run_42", afterEventId: 15, queue: [], needsReconnect: false)
        )
    }

    func testZombieSocketDetectionTriggersReconnectWhenBehindServerLastSeq() {
        let existing = [
            ChatMessage(id: "m1", role: .user, text: "Hello"),
            ChatMessage(id: "m2", role: .assistant, text: "Working", status: .streaming),
        ]
        let detail = SessionDetailResponse(
            engine: "claude",
            id: "sess_1",
            messages: [],
            activeRun: ActiveRunSummary(
                runId: "run_42",
                sessionId: "sess_1",
                engine: "claude",
                status: "running",
                lastSeq: 24,
                queue: [QueuedItem(id: "q_1", prompt: "Follow up")]
            )
        )

        // Socket claims to be open, yet server's lastSeq (24) is ahead of our lastEventId (15)
        let plan = RoomReconciler.reconcile(
            detail: detail,
            currentMessages: existing,
            currentActiveRunId: "run_42",
            currentLastEventId: 15,
            streamIsOpen: true,
            externallyRunning: false,
            forceReattach: false
        )

        XCTAssertEqual(
            plan,
            .incrementalCatchUp(
                runId: "run_42",
                afterEventId: 15,
                queue: [QueuedItem(id: "q_1", prompt: "Follow up")],
                needsReconnect: true
            )
        )
    }

    func testRunFinishedWhileBackgroundedClearsActiveRun() {
        let detail = SessionDetailResponse(
            engine: "claude",
            id: "sess_1",
            messages: [
                ChatMessageDTO(role: "user", text: "Summarize"),
                ChatMessageDTO(role: "assistant", text: "Here is the final answer."),
            ],
            activeRun: nil
        )

        let plan = RoomReconciler.reconcile(
            detail: detail,
            currentMessages: [
                ChatMessage(id: "old1", role: .user, text: "Summarize"),
                ChatMessage(id: "old2", role: .assistant, text: "Here is", status: .streaming),
            ],
            currentActiveRunId: "run_finished",
            currentLastEventId: 9,
            streamIsOpen: false,
            externallyRunning: false,
            forceReattach: true
        )

        guard case let .idleOrExternal(messages, clearedActiveRun) = plan else {
            return XCTFail("Expected .idleOrExternal")
        }

        XCTAssertTrue(clearedActiveRun)
        XCTAssertEqual(messages.count, 2)
        XCTAssertEqual(messages.last?.text, "Here is the final answer.")
        XCTAssertEqual(messages.last?.status, .done)
    }

    func testExternallyRunningMacSessionShowsLiveThinkingAndWorkingIndicators() {
        // Case 1: Assistant has thinking block on disk, no text yet -> "Thinking on Mac…"
        let thinkingDetail = SessionDetailResponse(
            engine: "antigravity",
            id: "mac_1",
            messages: [
                ChatMessageDTO(role: "user", text: "Investigate crash"),
                ChatMessageDTO(role: "assistant", text: "", thinking: "Checking stack trace…"),
            ],
            activeRun: nil
        )

        let thinkingPlan = RoomReconciler.reconcile(
            detail: thinkingDetail,
            currentMessages: [],
            currentActiveRunId: nil,
            currentLastEventId: 0,
            streamIsOpen: false,
            externallyRunning: true,
            forceReattach: false
        )

        guard case let .idleOrExternal(thinkingMsgs, cleared1) = thinkingPlan else {
            return XCTFail("Expected .idleOrExternal")
        }
        XCTAssertFalse(cleared1)
        XCTAssertEqual(thinkingMsgs.last?.status, .streaming)
        XCTAssertEqual(thinkingMsgs.last?.statusText, "Thinking on Mac…")

        // Case 2: Only user prompt on disk so far -> appends streaming assistant "Working on Mac…"
        let userOnlyDetail = SessionDetailResponse(
            engine: "antigravity",
            id: "mac_2",
            messages: [
                ChatMessageDTO(role: "user", text: "Run build"),
            ],
            activeRun: nil
        )

        let userOnlyPlan = RoomReconciler.reconcile(
            detail: userOnlyDetail,
            currentMessages: [],
            currentActiveRunId: nil,
            currentLastEventId: 0,
            streamIsOpen: false,
            externallyRunning: true,
            forceReattach: false
        )

        guard case let .idleOrExternal(userOnlyMsgs, _) = userOnlyPlan else {
            return XCTFail("Expected .idleOrExternal")
        }
        XCTAssertEqual(userOnlyMsgs.count, 2)
        XCTAssertEqual(userOnlyMsgs.last?.role, .assistant)
        XCTAssertEqual(userOnlyMsgs.last?.status, .streaming)
        XCTAssertEqual(userOnlyMsgs.last?.statusText, "Working on Mac…")
    }

    func testApplyStreamEventHandlesDeltaToolSteerQueueAndDone() {
        var messages: [ChatMessage] = [
            ChatMessage(id: "u1", role: .user, text: "Start"),
        ]
        var queue: [QueuedItem] = []

        RoomReconciler.applyStreamEvent(
            RunStreamEvent(seq: 1, type: "thinking", delta: "Planning…"),
            to: &messages,
            queuedItems: &queue
        )
        RoomReconciler.applyStreamEvent(
            RunStreamEvent(seq: 2, type: "tool", tool: ToolEvent(id: "t1", name: "read_file", detail: "a.swift", state: "running")),
            to: &messages,
            queuedItems: &queue
        )
        RoomReconciler.applyStreamEvent(
            RunStreamEvent(seq: 3, type: "tool", tool: ToolEvent(id: "t1", name: "read_file", detail: "a.swift", state: "done")),
            to: &messages,
            queuedItems: &queue
        )
        RoomReconciler.applyStreamEvent(
            RunStreamEvent(seq: 4, type: "delta", delta: "First part"),
            to: &messages,
            queuedItems: &queue
        )
        RoomReconciler.applyStreamEvent(
            RunStreamEvent(seq: 5, type: "steered", text: "Pivot slightly"),
            to: &messages,
            queuedItems: &queue
        )
        RoomReconciler.applyStreamEvent(
            RunStreamEvent(seq: 6, type: "delta", delta: "Adjusted reply"),
            to: &messages,
            queuedItems: &queue
        )
        let doneEffect = RoomReconciler.applyStreamEvent(
            RunStreamEvent(seq: 7, type: "done"),
            to: &messages,
            queuedItems: &queue
        )

        XCTAssertTrue(doneEffect.runFinished)
        XCTAssertEqual(messages.count, 4)
        XCTAssertEqual(messages[1].thinking, "Planning…")
        XCTAssertEqual(messages[1].tools, [ToolEvent(id: "t1", name: "read_file", detail: "a.swift", state: "done")])
        XCTAssertEqual(messages[1].text, "First part")
        XCTAssertEqual(messages[1].status, .done)
        XCTAssertEqual(messages[2].role, .user)
        XCTAssertEqual(messages[2].text, "Pivot slightly")
        XCTAssertEqual(messages[2].badge, "Sent mid-turn")
        XCTAssertEqual(messages[3].text, "Adjusted reply")
        XCTAssertEqual(messages[3].status, .done)
    }

    func testSteeredMessageDeduplicatesAcrossAttachmentMismatchAndHydratesInBothRaceOrders() {
        let photo = AttachmentItem(
            id: "att_photo_1",
            name: "photo.png",
            mimeType: "image/png",
            size: 12345,
            isImage: true,
            url: "/api/attachments/att_photo_1"
        )

        // Race A: local optimistic steer (with photo) arrives before an attachment-less SSE steered event
        var messagesA: [ChatMessage] = [
            ChatMessage(id: "u1", role: .user, text: "Start"),
            ChatMessage(id: "a1", role: .assistant, text: "", status: .streaming),
        ]
        var queueA: [QueuedItem] = []

        RoomReconciler.recordSteeredUserMessage(
            text: "Read the next line aloud.",
            attachments: [photo],
            id: "local-steer-1",
            into: &messagesA
        )
        RoomReconciler.applyStreamEvent(
            RunStreamEvent(seq: 10, type: "steered", text: "Read the next line aloud.", attachments: []),
            to: &messagesA,
            queuedItems: &queueA
        )

        let userMsgsA = messagesA.filter { $0.role == .user }
        XCTAssertEqual(userMsgsA.count, 2)
        XCTAssertEqual(userMsgsA[1].attachments.count, 1)
        XCTAssertEqual(userMsgsA[1].attachments.first?.id, "att_photo_1")

        // Race B: attachment-less SSE steered event arrives first, then HTTP steer response brings photo
        var messagesB: [ChatMessage] = [
            ChatMessage(id: "u1", role: .user, text: "Start"),
            ChatMessage(id: "a1", role: .assistant, text: "", status: .streaming),
        ]
        var queueB: [QueuedItem] = []

        RoomReconciler.applyStreamEvent(
            RunStreamEvent(seq: 11, type: "steered", text: "Read the next line aloud.", attachments: []),
            to: &messagesB,
            queuedItems: &queueB
        )
        RoomReconciler.recordSteeredUserMessage(
            text: "Read the next line aloud.",
            attachments: [photo],
            id: "local-steer-2",
            into: &messagesB
        )

        let userMsgsB = messagesB.filter { $0.role == .user }
        XCTAssertEqual(userMsgsB.count, 2)
        XCTAssertEqual(userMsgsB[1].attachments.count, 1)
        XCTAssertEqual(userMsgsB[1].attachments.first?.id, "att_photo_1")
        XCTAssertEqual(userMsgsB[1].badge, "Sent mid-turn")
    }

    func testMapServerMessagesDropsSyntheticUserGibberishAndCoalescesThinkingBars() {
        let raw: [ChatMessageDTO] = [
            ChatMessageDTO(role: "user", text: "Example question"),
            ChatMessageDTO(role: "assistant", text: "", thinking: "Step 1 thinking"),
            ChatMessageDTO(role: "assistant", text: "", thinking: "Step 2 thinking"),
            ChatMessageDTO(role: "assistant", text: "Actual answer", thinking: "Step 3 thinking"),
            ChatMessageDTO(role: "user", text: "<task-notification>\n<task-id>aaaaaaaaaaaaaaaaa</task-id></task-notification>"),
            ChatMessageDTO(role: "user", text: "Continue the conversation from where it left off without asking the user any further questions."),
            ChatMessageDTO(role: "user", text: "[object Object]"),
        ]

        let mapped = RoomReconciler.mapServerMessages(raw, engine: "claude", sessionId: "s1")
        XCTAssertEqual(mapped.count, 2)
        XCTAssertEqual(mapped[0].role, .user)
        XCTAssertEqual(mapped[0].text, "Example question")
        XCTAssertEqual(mapped[1].role, .assistant)
        XCTAssertEqual(mapped[1].text, "Actual answer")
        XCTAssertEqual(mapped[1].thinking, "Step 1 thinking\n\nStep 2 thinking\n\nStep 3 thinking")

        XCTAssertTrue(RoomReconciler.isAutomatedEphemeralSession(cwd: "/private/tmp/example/workspace", title: "/plan A test"))
        XCTAssertTrue(RoomReconciler.isAutomatedEphemeralSession(cwd: "/tmp/t1", title: "/plan Another example"))
        XCTAssertFalse(RoomReconciler.isAutomatedEphemeralSession(cwd: "/Users/example/Developer", title: "Can you explain this?"))
    }
}

extension RoomReconcilerTests {
    func testSteeringTheSameWordsTwiceAndReplayingTheFirstAcknowledgement() {
        var rows: [ChatMessage] = []
        var queue: [QueuedItem] = []
        let frame = SSEFrame(id: 3, event: "steered", data: #"""
        {"type":"steered","text":"word.","castID":"first",
         "quotes":[{"id":"22222222-2222-4222-8222-222222222222","excerpt":"Read it.","author":"Claude"}],
         "spans":[{"start":0,"end":5,"origin":"transcribed","audioClipId":"one"}],
         "readings":[{"word":"word.","definition":"Place the order."}]}
        """#)
        let event = RunStreamEvent.parse(frame: frame)
        RoomReconciler.applyStreamEvent(event, to: &rows, queuedItems: &queue)
        let again = RunStreamEvent(type: "steered", text: "word.", castID: "second")
        RoomReconciler.applyStreamEvent(again, to: &rows, queuedItems: &queue)
        RoomReconciler.applyStreamEvent(event, to: &rows, queuedItems: &queue)
        let casts = rows.filter { $0.role == .user }
        XCTAssertEqual(casts.map(\.castID), ["first", "second"])
        XCTAssertEqual(casts.first?.spans.first?.audioClipId, "one")
        XCTAssertEqual(casts.first?.quotes.first?.author, "Claude")
        XCTAssertEqual(casts.first?.readings.first?.definition, "Place the order.")
        XCTAssertEqual(casts.last?.quotes, [])
    }

    func testActiveCastDoesNotTrimEarlierIdenticalOrderAndItsAnswer() {
        let span = DraftSpan(start: 0, end: 5, origin: .editedTranscript, asrRaw: "Word.")
        let run = ActiveRunSummary(runId: "running", engine: "codex", prompt: "word.", castID: "B", spans: [span])
        let disk = [ChatMessage(role: .user, text: "word.", castID: "A"), ChatMessage(role: .assistant, text: "Done.")]
        let result = RoomReconciler.deduplicateDiskMessages(disk, for: run, engine: "codex", sessionId: "s")
        XCTAssertEqual(result.map(\.text), ["word.", "Done.", "word."])
        XCTAssertEqual(result.last?.spans, [span])
        XCTAssertEqual(result.last?.castID, "B")
        let replay = RoomReconciler.deduplicateDiskMessages(result, for: run, engine: "codex", sessionId: "s")
        XCTAssertEqual(replay, result)
    }

    func testAMessageSaysWhatTheMacSaidOfIt() {
        let mapped = RoomReconciler.mapServerMessages([
            ChatMessageDTO(role: "user", badge: "Model changed to Opus"),
            ChatMessageDTO(role: "user", text: "Go", badge: "Sent mid-turn"),
            ChatMessageDTO(role: "assistant", text: "", thinking: "Hm."),
            ChatMessageDTO(role: "assistant", text: "", error: "Claude is overloaded right now."),
            ChatMessageDTO(role: "assistant", text: "Again."),
        ], engine: "claude", sessionId: "s")
        XCTAssertEqual(mapped.map(\.badge), ["Model changed to Opus", "Sent mid-turn", nil, nil])
        // The thinking and the failure under it are one reply. What came after it is another.
        XCTAssertEqual(mapped[2].thinking, "Hm.")
        XCTAssertEqual(mapped[2].status, .error)
        XCTAssertEqual(mapped[2].error, "Claude is overloaded right now.")
        XCTAssertEqual(mapped[3].text, "Again.")
        XCTAssertNil(mapped[3].error)
    }

    /// The Mac's own copy came back without the cast's name, and he saw his message twice.
    func testOneCastIsOneBubble() {
        let run = ActiveRunSummary(runId: "r", engine: "claude", startedAt: "2026-12-24T09:29:00.000Z", prompt: "Please  look", castID: "B")
        func dedupe(_ disk: [ChatMessage]) -> [ChatMessage] {
            RoomReconciler.deduplicateDiskMessages(disk, for: run, engine: "claude", sessionId: "s")
        }
        XCTAssertEqual(dedupe([ChatMessage(role: .user, text: "Please look", ts: "2026-12-24T09:29:01Z")]).count, 1)
        // Said before, answered before, and now said again.
        let before = [ChatMessage(role: .user, text: "Please look", ts: "2026-12-24T08:00:00Z"), ChatMessage(role: .assistant, text: "Looked.")]
        XCTAssertEqual(dedupe(before).count, 3)
        // Another cast by name, whatever its words.
        XCTAssertEqual(dedupe([ChatMessage(role: .user, text: "Please look", castID: "A")]).count, 2)
    }

    func testNotesOnTheWayStayNotes() throws {
        let sent = #"{"engine":"codex","id":"r","cwd":"/Users/example/Developer/example-app","messages":[{"role":"user","text":"Why?"},{"role":"assistant","thinking":"Looking."},{"role":"assistant","text":"I found the file.","working":true},{"role":"assistant","text":"Because."}]}"#
        let detail = try JSONDecoder().decode(SessionDetailResponse.self, from: Data(sent.utf8))
        let messages = RoomReconciler.mapServerMessages(detail.messages, engine: "codex", sessionId: "r")
        XCTAssertEqual(messages.map(\.text), ["Why?", "I found the file.", "Because."])
        XCTAssertEqual(messages.map(\.working), [false, true, false])
        XCTAssertEqual(messages[1].thinking, "Looking.")
    }

    func testARoomOpensAtItsAnswer() {
        func said(_ role: MessageRole, _ text: String, working: Bool = false, status: MessageStatus = .done) -> ChatMessage {
            ChatMessage(id: text, role: role, text: text, status: status, working: working)
        }
        let earlier = [said(.user, "a"), said(.assistant, "b"), said(.user, "c")]
        XCTAssertEqual(RoomReconciler.answerToOpenAt(earlier + [said(.assistant, "d", working: true), said(.assistant, "e")]), "e")
        XCTAssertEqual(RoomReconciler.answerToOpenAt(earlier + [said(.assistant, "e"), said(.assistant, "")]), "e")
        XCTAssertNil(RoomReconciler.answerToOpenAt(earlier))
        XCTAssertNil(RoomReconciler.answerToOpenAt(earlier + [said(.assistant, "e", status: .streaming)]))
        XCTAssertNil(RoomReconciler.answerToOpenAt(earlier + [said(.assistant, "")]))
        XCTAssertNil(RoomReconciler.answerToOpenAt([]))
    }

    func testRoomsThatBeginWithTheSameWords() throws {
        let now = try XCTUnwrap(RelativeTimeFormatter.parseISO8601("2026-12-26T23:00:00Z"))
        func room(_ engine: String, _ id: String, _ title: String, _ at: String) -> SessionSummary {
            SessionSummary(id: id, engine: engine, title: title, updatedAt: at)
        }
        let codex = room("codex", "1", "Explain that example", "2026-12-26T17:00:00Z")
        let claude = room("claude", "2", "Explain that example", "2026-12-26T16:55:00Z")
        let first = room("claude", "3", "Site options", "2026-12-26T21:00:00Z")
        let second = room("claude", "4", "Site options", "2026-12-12T05:00:00Z")
        let alone = room("codex", "5", "Fbd", "2026-12-26T20:00:00Z")
        let rooms = [codex, claude, first, second, alone]
        XCTAssertEqual(rooms.map { $0.hasTwin(in: rooms) }, [true, true, true, true, false])
        // Their apps already tell the first two apart.
        XCTAssertEqual(codex.when(among: rooms, now: now), "6h")
        XCTAssertEqual(alone.when(among: rooms, now: now), "3h")
        XCTAssertTrue(first.when(among: rooms, now: now).contains(":00"))
        XCTAssertTrue(second.when(among: rooms, now: now).contains("Dec"))
    }
}

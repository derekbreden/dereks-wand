import Foundation
import XCTest
@testable import ThinkCore

final class FeedbackStreamTests: XCTestCase {
    func testAnEarlierOrderChangesInkWithoutDisturbingTheLiveReply() throws {
        let json = #"[{"role":"user","castID":"ABC","text":"my words","feedback":{"tokens":[{"kind":"charm","repeat":true,"start":0,"end":8,"note":"Yesterday, too."}],"warnings":[]}}]"#
        let disk = try JSONDecoder().decode([ChatMessageDTO].self, from: Data(json.utf8))
        var shown = [
            ChatMessage(id: "1", role: .user, text: "my words", castID: "abc"),
            ChatMessage(id: "2", role: .user, text: "my words", castID: "other"),
            ChatMessage(id: "3", role: .assistant, text: "Working", status: .streaming),
        ]
        RoomReconciler.refreshFeedback(from: disk, in: &shown)
        XCTAssertEqual(shown[0].feedback?.tokens.first?.note, "Yesterday, too.")
        XCTAssertNil(shown[1].feedback)
        XCTAssertEqual(shown[2].status, .streaming)
        XCTAssertEqual(shown.map(\.text), ["my words", "my words", "Working"])
    }

    func testLateFeedbackBelongsToOneCastEvenWithIdenticalWords() throws {
        var messages: [ChatMessage] = []
        var queue: [QueuedItem] = []
        let text = "please open up"
        for id in ["a", "b"] {
            RoomReconciler.recordSteeredUserMessage(text: text, attachments: [], id: id, castID: id, into: &messages)
        }
        let data = #"{"castID":"a","feedback":{"tokens":[{"kind":"keep","start":0,"end":14,"note":"These words ask me to act."}],"warnings":[]}}"#
        let frame = SSEFrame(id: 14, event: "feedback", data: data)
        let event = RunStreamEvent.parse(frame: frame)
        RoomReconciler.applyStreamEvent(event, to: &messages, queuedItems: &queue)
        let early = try JSONDecoder().decode(DraftAnalysis.self, from: Data(#"{"tokens":[],"warnings":[]}"#.utf8))
        RoomReconciler.recordSteeredUserMessage(text: text, attachments: [], id: "ack", castID: "a", feedback: early, into: &messages)
        XCTAssertEqual(messages.map(\.text), [text, text])
        XCTAssertEqual(messages.first?.feedback?.tokens.first?.note, "These words ask me to act.")
        XCTAssertNil(messages.last?.feedback)
        XCTAssertTrue(queue.isEmpty)
        let clear = RunStreamEvent.parse(frame: SSEFrame(id: 15, event: "feedback",
            data: #"{"castID":"a","feedback":{"tokens":[],"warnings":[]}}"#))
        RoomReconciler.applyStreamEvent(clear, to: &messages, queuedItems: &queue)
        XCTAssertEqual(messages.first?.feedback, early)
        XCTAssertEqual(messages.count, 2)
    }
}

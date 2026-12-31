import XCTest
@testable import ThinkCore

final class ActivityTests: XCTestCase {
    private func row(_ thinking: String = "", _ tools: [ToolEvent] = [], text: String = "Done.",
                     status: MessageStatus = .done) -> ActivitySummary? {
        ActivitySummary(ChatMessage(role: .assistant, text: text, thinking: thinking, tools: tools, status: status))
    }

    func testNothingDoneIsNoRow() {
        XCTAssertNil(row())
        XCTAssertNil(row(" \n"))
        XCTAssertNil(row(status: .streaming))
    }

    func testARowSaysWhatWasDone() {
        let looked = ToolEvent(name: "Looked at the transcript index layout", state: "done")
        XCTAssertEqual(row("Hm.", [looked])?.words, "Thinking · Looked at the transcript index layout")
        XCTAssertEqual(row("", [ToolEvent(name: "Command", detail: "npm test", state: "done")])?.words, "Command: npm test")
        XCTAssertEqual(row("Hm.")?.words, "Thinking")
        XCTAssertEqual(row("**Planning the test**\n\nFirst I look.")?.words, "Thinking · Planning the test")
        let many = [ToolEvent(name: "Command", detail: "a"), ToolEvent(name: "File", detail: "b"), ToolEvent(name: "Command", detail: "c")]
        XCTAssertEqual(row("Hm.", many)?.words, "Thinking · Command ×2 · File")
    }

    func testARowOpensOnlyOntoMore() {
        XCTAssertEqual(row("", [ToolEvent(name: "Get layout", state: "done")])?.opens, false)
        XCTAssertEqual(row("Hm.")?.opens, true)
        XCTAssertEqual(row("", [ToolEvent(name: "Command", detail: String(repeating: "long ", count: 30))])?.opens, true)
    }

    /// One dot, said once: in the row until there are words, then under them.
    func testOnlyOnePlaceIsLive() {
        let step = ToolEvent(name: "Get layout", state: "start")
        let before = ChatMessage(role: .assistant, tools: [step], status: .streaming)
        XCTAssertEqual(ActivitySummary(before)?.isLive, true)
        XCTAssertEqual(ActivitySummary(before)?.words, "Get layout")
        let after = ChatMessage(role: .assistant, text: "So", tools: [ToolEvent(name: "Get layout", state: "done")], status: .streaming)
        XCTAssertEqual(ActivitySummary(after)?.isLive, false)
        XCTAssertEqual(after.liveWords, "Writing…")
        XCTAssertEqual(ChatMessage(role: .assistant, status: .streaming).liveWords, "Working…")
    }

    func testWhoStoppedIt() throws {
        var messages = [ChatMessage(role: .assistant, text: "Half", status: .streaming)], queue: [QueuedItem] = []
        let event = RunStreamEvent.parse(frame: SSEFrame(id: 4, event: "done", data: #"{"stopped":true,"note":"You stopped this.","text":"Half"}"#))
        XCTAssertTrue(RoomReconciler.applyStreamEvent(event, to: &messages, queuedItems: &queue).runFinished)
        XCTAssertEqual(messages[0].ending, "You stopped this.")

        let saved = try JSONDecoder().decode(ChatMessageDTO.self, from: Data(#"{"role":"assistant","text":"","note":"The Mac restarted before this finished."}"#.utf8))
        XCTAssertEqual(ChatMessage(from: saved).ending, "The Mac restarted before this finished.")
        XCTAssertNil(ChatMessage(role: .assistant, text: "Whole").ending)
        XCTAssertNotNil(ChatMessage(role: .assistant, text: "Half", status: .stopped).ending)
    }

    func testHisOwnWordsForATitle() {
        for (cast, title) in [
            ("> Should every word go there?\n\nYes.\n\n(\nand more", "Yes."),
            ("> One line\n\n(\nSaid below it", "Said below it"),
            ("> Only\n> quoted\n\n(", "“Only quoted”"),
            ("phh", "phh"), ("a\nb", "a b"), ("(\nrambling", "rambling"), ("(", ""), ("", ""),
        ] {
            XCTAssertEqual(QuoteComposerFormatter.ownWords(cast), title, cast)
        }
        let spell = RunSpell(runID: "a", engine: "codex", prompt: "> a\n> b\n\nYes,\nplease.\n\n(\nmore", castID: nil)
        XCTAssertEqual(spell?.ownWords, "Yes, please.")
        XCTAssertEqual(spell?.words, "> a\n> b\n\nYes,\nplease.")
    }

    func testAnErrorNamesNoNumbers() {
        for status in [408, 500, 502, 503, 504, 524] {
            let words = ThinkAPIError.httpError(status, "").errorDescription ?? ""
            XCTAssertFalse(words.isEmpty)
            XCTAssertNil(words.rangeOfCharacter(from: .decimalDigits), words)
        }
        XCTAssertEqual(ThinkAPIError.httpError(502, "Couldn’t confirm delivery.").errorDescription, "Couldn’t confirm delivery.")
        XCTAssertTrue(ThinkAPIError.httpError(502, "").isUnanswered)
        XCTAssertTrue(ThinkAPIError.network("The request timed out.").isUnanswered)
        XCTAssertFalse(ThinkAPIError.httpError(409, "").isUnanswered)
        XCTAssertFalse(ThinkAPIError.unauthorized.isUnanswered)
    }
}

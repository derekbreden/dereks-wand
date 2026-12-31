import XCTest
@testable import ThinkCore

final class MarkedWordsTests: XCTestCase {
    private func feedback(_ marks: [[String: Any]], warnings: [[String: Any]] = []) throws -> DraftAnalysis {
        try JSONDecoder().decode(DraftAnalysis.self, from: JSONSerialization.data(withJSONObject: [
            "tokens": marks, "warnings": warnings
        ]))
    }

    func testOrderIsUnchangedAndExplanationIsOnExactWords() throws {
        let order = "The summer market is open for purchases on both days\n\n("
        let start = (order as NSString).range(of: "for purchases").location
        let last = order.utf16.count - 1
        let why = "The market runs for two days."
        let result = try feedback([
            ["start": start, "end": last - 2, "kind": "implicit", "note": why],
            ["start": last, "end": last + 1, "kind": "boundary"]
        ])
        let words = MarkedWords(order, feedback: result, spans: [])
        XCTAssertEqual(words.text, order)
        XCTAssertNil(words.reading(at: start - 1, readings: [], book: []))
        let reading = try XCTUnwrap(words.reading(at: start, readings: [], book: []))
        XCTAssertEqual(reading.passage, "for purchases on both days")
        XCTAssertEqual(reading.notes, [why])
        XCTAssertTrue(words.marks(at: last - 2).isEmpty)
        XCTAssertEqual(words.marks(at: last).first?.kind, "boundary")
    }

    func testRepeatedAnswerAfterQuotationsAndEmojiHasItsOwnRange() throws {
        let raw = "@[Quote]   > 🪄 𝓦\r\n> > pft\r\n\r\npft\r\n\r\n> pft\r\n\r\npft\r\n\r\n\r\n  [[pft]]"
        let at = (raw as NSString).range(of: "pft\r\n\r\n\r\n").location
        let result = try feedback([["start": at, "end": at + 3, "kind": "keep", "note": "This one matters."]])
        let parts = QuoteComposerFormatter.passages(raw)
        XCTAssertEqual(parts.map(\.segment), [.quote("🪄 𝓦\n> pft"), .prose("pft"), .quote("pft"), .prose("pft\r\n\r\n\r\n  [[pft]]")])
        let replies = parts.compactMap { part -> MarkedWords? in
            guard case .prose(let text) = part.segment else { return nil }
            return MarkedWords(text, offset: part.start, feedback: result, spans: [])
        }
        XCTAssertEqual(replies.count, 2)
        XCTAssertTrue(replies.first?.marks.isEmpty == true)
        XCTAssertEqual(replies.last?.marks(at: 0).first?.kind, "keep")
        XCTAssertTrue(replies.last?.marks(at: 3).isEmpty == true)
    }

    func testOlderBookReadingAndOverlappingVoiceWarningAndMarks() throws {
        let raw = "(pft)\n\n("
        let feedback = try feedback([
            ["start": 1, "end": 4, "kind": "charm", "word": "pft"],
            ["start": 0, "end": 5, "kind": "aside"],
            ["start": 0, "end": 5, "kind": "implicit", "note": "In context."]
        ], warnings: [["start": 2, "end": 3, "code": "W205", "message": "Check here."]])
        let words = MarkedWords(raw, feedback: feedback,
                                spans: [.init(start: 0, end: 5, origin: .editedTranscript)])
        XCTAssertEqual(words.marks(at: 2).map(\.kind), ["warning", "implicit", "voice", "charm", "aside"])
        let notes = try XCTUnwrap(words.reading(at: 2, readings: [.init(word: "pft", definition: "The old meaning.")], book: [])).notes
        XCTAssertEqual(notes.first, "Check here.")
        XCTAssertTrue(notes.contains("The old meaning."))
        XCTAssertTrue(notes.contains("In context."))
    }

    func testHeaderUsesItsOwnCastAndItsOwnWords() throws {
        let prompt = "> pft\n\nPlease  pft\nthis\n\n(\nMore"
        let start = (prompt as NSString).range(of: "pft\nthis").location
        let analysis = try feedback([["start": start, "end": start + 8, "kind": "implicit"]])
        let original = ChatMessage(role: .user, text: prompt, castID: "first", feedback: analysis)
        let next = ChatMessage(role: .user, text: "pft", castID: "next")
        let active = try XCTUnwrap(RunSpell(runID: "run", engine: "codex", prompt: prompt, castID: "first"))
        let words = try XCTUnwrap(MarkedWords.header(in: [original, next], spell: active))
        let key = NSAttributedString.Key("kind")
        let drawn = NSMutableAttributedString(string: prompt)
        for mark in words.marks { drawn.addAttribute(key, value: mark.kind, range: mark.range) }
        let title = words.preview(active.ownWords, drawn: drawn)
        XCTAssertEqual(title.string, "Please pft this")
        XCTAssertNil(title.attribute(key, at: 2, effectiveRange: nil))
        XCTAssertEqual(title.attribute(key, at: 7, effectiveRange: nil) as? String, "implicit")
        XCTAssertEqual(title.attribute(key, at: 12, effectiveRange: nil) as? String, "implicit")
        XCTAssertNil(MarkedWords.header(in: [original, next]))
    }

    func testLiteralPassagesAndBrokenOffsets() throws {
        let raw = "🪄\n```swift\n> pft\n(\n```\n[[pft]]"
        XCTAssertEqual(QuoteComposerFormatter.parseStructuredUserMessage(raw), [.prose(raw)])
        let result = try feedback([
            ["start": -1, "end": 3, "kind": "aside"],
            ["start": 1, "end": 2, "kind": "implicit"],
            ["start": 3, "end": 3, "kind": "charm"],
            ["start": 45, "end": 86, "kind": "keep"]
        ])
        XCTAssertTrue(MarkedWords(raw, feedback: result, spans: []).marks.isEmpty)
    }
}

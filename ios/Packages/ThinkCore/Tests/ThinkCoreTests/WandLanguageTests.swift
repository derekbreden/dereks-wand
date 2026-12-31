import Foundation
import XCTest
@testable import ThinkCore

final class WandLanguageTests: XCTestCase {
    func testReturnSpellPreservesLinesAndExcludesNotes() throws {
        let reply = try XCTUnwrap(ReturnSpell("Read twice.\r\nAgain.\r\n\r\n(\r\n\r\nNotes."))
        XCTAssertEqual(reply.spell, "Read twice.\nAgain.")
        XCTAssertEqual(reply.notes, "Notes.")
        XCTAssertEqual(ReturnSpell("Just this.\n\n(")?.notes, "")
        XCTAssertEqual(ReturnSpell("A\n( an aside (still a note)")?.notes, "an aside (still a note)")
        XCTAssertEqual(ReturnSpell("A\n(another thought")?.notes, "another thought")
        for ordinary in ["plain", "A\n((always))", "A\n(a complete aside)", "(no spell", "A\n> (", "A\n```\n(\n```"] {
            XCTAssertNil(ReturnSpell(ordinary), ordinary)
        }
    }

    func testHearChangesOnlyTheSpokenRendering() throws {
        let reply = try XCTUnwrap(ReturnSpell("Im a [[poet]] who loves [sound](https://example.com)\n("))
        XCTAssertEqual(reply.spoken(), "I'm a poet who loves sound")
        XCTAssertEqual(reply.spoken(expanded: true), "I am a poet who loves sound")
        XCTAssertTrue(reply.spell.hasPrefix("Im a [[poet]]"))
    }

    func testHearAttachedEndingsWithoutChangingOtherAsides() throws {
        let words = "sharp((er)) and sharp((est)). soft((est))"
        let reply = try XCTUnwrap(ReturnSpell(words + "\n("))
        let aside = try XCTUnwrap(ReturnSpell("sharp ((est)) sharp((always))\n("))
        for expanded in [true, false] {
            XCTAssertEqual(reply.spoken(expanded: expanded), "sharper and sharpest. softest")
            XCTAssertEqual(aside.spoken(expanded: expanded), "sharp , est,  sharp, always, ")
        }
        XCTAssertEqual(reply.spell, words)
    }

    func testVoiceAndEditedTranscriptWithEmojiAndLaterTappedText() throws {
        let before = "🪄\n("
        let draft = DraftSpan.dictating(prefix: before, spans: [], spoken: "I'm a poet", clipId: "clip")
        XCTAssertEqual(draft.text, "🪄\n( I'm a poet")
        XCTAssertEqual(draft.spans.first?.start, 5)
        let corrected = "🪄\n( Im a poet"
        var spans = DraftSpan.editing(draft.spans, from: draft.text, to: corrected)
        XCTAssertEqual(spans, [DraftSpan(start: 5, end: 14, origin: .editedTranscript, asrRaw: "I'm a poet", audioClipId: "clip")])
        let prefixed = "👉 " + corrected
        spans = DraftSpan.editing(spans, from: corrected, to: prefixed)
        XCTAssertEqual(spans.first?.start, 8)
        XCTAssertEqual(spans.first?.end, 17)
        XCTAssertEqual(DraftSpan.editing(spans, from: prefixed, to: prefixed + "Now"), spans)
        XCTAssertEqual(DraftSpan.editing(spans, from: prefixed, to: ""), [])
    }

    func testComposedOrderMapsBothKindsOfReplyIntoUTF16Offsets() throws {
        let quote = QuoteItem(excerpt: "First line.\n\n\n  A second line.", replyText: "  👂 Heard  ",
                              sourceEngine: "codex", sourceSessionID: "a", author: "Codex",
                              spans: [DraftSpan(start: 5, end: 10, origin: .transcribed)])
        let order = QuoteComposerFormatter.composeOrder(quotes: [quote], generalNote: "\nIm a poet\n",
            spans: [DraftSpan(start: 1, end: 10, origin: .editedTranscript, asrRaw: "I'm a poet")])
        XCTAssertEqual(order.prompt, "> First line.\n>\n>\n>   A second line.\n\n👂 Heard\n\nIm a poet")
        XCTAssertEqual(order.spans.map { (order.prompt as NSString).substring(with: NSRange(location: $0.start, length: $0.end - $0.start)) },
                       ["Heard", "Im a poet"])
        XCTAssertEqual(order.spans.last?.asrRaw, "I'm a poet")
        let again = quote.anotherOrder()
        XCTAssertNotEqual(again.id, quote.id)
        XCTAssertTrue(again.replyText.isEmpty && again.spans.isEmpty)
        XCTAssertEqual(again.author, quote.author)
        XCTAssertEqual(again.sourceSessionID, quote.sourceSessionID)
    }

    func testLegacyDeckAndServerWireDates() throws {
        let legacy = #"{"id":"11111111-1111-4111-8111-111111111111","excerpt":"Read carefully.","sourceRole":"assistant","replyText":"word.","createdAt":785000000}"#
        let quote = try JSONDecoder().decode(QuoteItem.self, from: Data(legacy.utf8))
        XCTAssertEqual(quote.createdAt.timeIntervalSinceReferenceDate, 785000000)
        let encoded = try JSONEncoder().encode(quote)
        let object = try XCTUnwrap(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        XCTAssertEqual(object["createdAt"] as? Double, quote.createdAt.timeIntervalSince1970 * 1000)
        XCTAssertEqual(try JSONDecoder().decode(QuoteItem.self, from: encoded), quote)
        let oldDraft = try JSONDecoder().decode(DraftRecord.self, from: Data(#"{"text":"old"}"#.utf8))
        XCTAssertTrue(oldDraft.spans.isEmpty && oldDraft.quotes.isEmpty)
        let newDraft = DraftRecord(quotes: [quote])
        let restored = try JSONDecoder().decode(DraftRecord.self, from: JSONEncoder().encode(newDraft))
        XCTAssertEqual(newDraft, restored)
    }
}

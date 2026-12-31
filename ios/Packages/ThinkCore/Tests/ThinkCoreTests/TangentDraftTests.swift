import Foundation
import XCTest
@testable import ThinkCore

final class TangentDraftTests: XCTestCase {
    func testOnlyCastsAlwaysIncludeTheTangent() {
        let empty = TangentDraft()
        XCTAssertEqual(empty.shared.text, "")
        XCTAssertFalse(empty.hasWords)
        XCTAssertEqual(empty.order(quotes: []).prompt, "(") // attachment only
        XCTAssertEqual(empty.order(quotes: [QuoteItem(excerpt: "Again.")]).prompt, "> Again.\n\n(")
        for (spell, explanation, draft, cast) in [
            ("See.", "", "See.", "See.\n\n("),
            ("", "Just talking", "(\nJust talking", "(\nJust talking"),
            ("a  b", "c", "a  b\n\n(\nc", "a  b\n\n(\nc")
        ] {
            let parts = TangentDraft(spell: .init(text: spell), rambling: .init(text: explanation))
            XCTAssertTrue(parts.hasWords)
            XCTAssertEqual(parts.shared.text, draft)
            XCTAssertEqual(parts.order(quotes: []).prompt, cast)
            XCTAssertEqual(TangentDraft(shared: parts.shared), parts)
        }
    }

    func testWhitespaceAndRepeatedLinesRemainInDraftButCastTrimsOuterSpaces() {
        let draft = TangentDraft(spell: .init(text: "  why  now?\n\n"), rambling: .init(text: "\n  ok  "))
        XCTAssertEqual(TangentDraft(shared: draft.shared), draft)
        XCTAssertEqual(draft.order(quotes: []).prompt, "why  now?\n\n(\nok")
    }

    func testPastingAndOpeningExistingCasts() {
        var parts = TangentDraft()
        parts.editSpell("A\r\n(\r\nB")
        XCTAssertEqual(parts.spell.text, "A")
        XCTAssertEqual(parts.rambling.text, "B")
        parts.editSpell("New\n\n(")
        XCTAssertEqual(parts.order(quotes: []).prompt, "New\n\n(\nB")
        parts.paste("(\nC", inRambling: true, replacing: NSRange(location: 0, length: 1))
        XCTAssertEqual(parts.order(quotes: []).prompt, "New\n\n(\nC")
        parts.editSpell("Ready\n\n(\nFirst")
        XCTAssertEqual(parts.order(quotes: []).prompt, "Ready\n\n(\nC\n\nFirst")
        parts.paste("Pasted\n\n(\nnotes", inRambling: true,
                    replacing: NSRange(location: 0, length: parts.rambling.text.utf16.count))
        XCTAssertEqual(parts.order(quotes: []).prompt, "Ready\n\n(\nPasted\n\nnotes")
        for text in ["(", "(aside)", "((keep))", "Hi\n(this)", "X\n> (", "X\n    (", "```\n(\n```", "~~~\n(\n~~~"] {
            var fresh = TangentDraft()
            fresh.editSpell(text)
            XCTAssertEqual(fresh.spell.text, text)
            XCTAssertEqual(fresh.order(quotes: []).prompt, text == "(" ? "(" : text + "\n\n(")
        }
    }

    func testPasteInMiddleDoesNotMoveSuffixOrExistingVoice() {
        var draft = TangentDraft(spell: .init(text: "A🪄 B"),
                                 rambling: .init(text: "old", spans: [.init(start: 0, end: 3, origin: .transcribed)]))
        let cursor = draft.paste("👂\n\n(\nnew", inRambling: false, replacing: NSRange(location: 1, length: 2))
        XCTAssertEqual(cursor, 3)
        XCTAssertEqual(draft.spell.text, "A👂 B")
        XCTAssertEqual(draft.rambling.text, "old\n\nnew")
        XCTAssertEqual(draft.rambling.spans.first?.end, 3)
        XCTAssertNil(draft.paste("(example)", inRambling: false, replacing: NSRange(location: 0, length: 1)))
    }

    func testIndependentVoiceCorrectionsAndQuoteOffsetsAcrossDevices() throws {
        func clip(_ text: String, _ id: String) -> WandDraft {
            let result = DraftSpan.dictating(prefix: "", spans: [], spoken: text, clipId: id)
            return WandDraft(text: result.text, spans: result.spans)
        }
        let before = clip("🪄 I'm a poet", "s")
        let after = clip("why 👁", "r")
        var draft = TangentDraft(spell: before, rambling: after)
        draft.editSpell("🪄 Im a poet")
        let restored = TangentDraft(shared: draft.shared)
        XCTAssertEqual(restored, draft)
        XCTAssertEqual(restored.rambling, after)
        let line = clip("yes", "q")
        let quote = QuoteItem(excerpt: "Spell.", replyText: line.text, spans: line.spans)
        let order = restored.order(quotes: [quote])
        XCTAssertEqual(order.prompt, "> Spell.\n\nyes\n\n🪄 Im a poet\n\n(\nwhy 👁")
        XCTAssertEqual(order.spans.map(\.audioClipId), ["q", "s", "r"])
        XCTAssertEqual(order.spans.map { (order.prompt as NSString).substring(with:
            NSRange(location: $0.start, length: $0.end - $0.start)) }, ["yes", "🪄 Im a poet", "why 👁"])
        XCTAssertEqual(order.spans[1].asrRaw, before.text)
        XCTAssertEqual(order.spans[1].origin, .editedTranscript)
        draft.editSpell("")
        XCTAssertEqual(TangentDraft(shared: draft.shared).rambling, after)
        XCTAssertEqual(draft.shared.spans.first?.start, 2)
    }

    func testOnlyLiveUnescapedSpellCanBeAddressed() throws {
        for text in ["", "(", "(\nTalking", "ordinary legacy text", "`"] {
            XCTAssertNil(RunSpell(runID: "a", engine: "codex", prompt: text, castID: "1"))
        }
        let target = try XCTUnwrap(RunSpell(runID: "a", engine: "codex", prompt: "Words\n\n(\nWhy", castID: "1"))
        XCTAssertEqual(target.words, "Words")
        XCTAssertTrue(target.canEscape(activeRun: "a", queue: []))
        XCTAssertFalse(target.canEscape(activeRun: "b", queue: []))
        XCTAssertFalse(target.canEscape(activeRun: nil, queue: []))
        XCTAssertFalse(target.canEscape(activeRun: "a", queue: [.init(id: "q", prompt: "`")]))
        XCTAssertEqual(RunSpell.steering(target, runID: "a", engine: "codex", text: "(\nmore", castID: "2"), target)
        let escaped = try XCTUnwrap(RunSpell.steering(target, runID: "a", engine: "codex", text: "`", castID: "3"))
        XCTAssertFalse(escaped.canEscape(activeRun: "a", queue: []))
        XCTAssertNil(RunSpell.steering(escaped, runID: "b", engine: "codex", text: "(\nmore", castID: nil))
        let new = try XCTUnwrap(RunSpell.steering(escaped, runID: "a", engine: "codex", text: "Words\n\n(", castID: "4"))
        XCTAssertNotEqual(target, new)
        XCTAssertTrue(new.canEscape(activeRun: "a", queue: []))
    }
}

extension TangentDraftTests {
    func testQuoteRepliesMatchWebIncludingVoiceFeedbackAndLiveSpell() throws {
        struct Example: Decodable {
            let name: String
            let cards: [[String]]
            let general: [String]
            let sources: [Int]
            let sent: String
            let speech: [String]
        }
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../../tests/fixtures/quote-replies.json").standardizedFileURL
        let examples = try JSONDecoder().decode([Example].self, from: Data(contentsOf: url))
        let old = RunSpell(runID: "a", engine: "codex", prompt: "please fix\n\n(", castID: "old")
        for example in examples {
            var said: [String: String] = [:]
            func voice(_ words: String, _ id: String) -> WandDraft {
                said[id] = words
                let result = DraftSpan.dictating(prefix: "", spans: [], spoken: words, clipId: id)
                return WandDraft(text: result.text, spans: result.spans)
            }
            var cards: [QuoteItem] = []
            for (index, item) in example.cards.enumerated() {
                var card = QuoteItem(excerpt: item[0], author: String(index))
                card.reply.spell = voice(item[1], "\(index)s")
                card.reply.rambling = voice(item[2], "\(index)r")
                cards.append(card)
            }
            let main = TangentDraft(spell: voice(example.general[0], "s"), rambling: voice(example.general[1], "r"))
            let saved = try JSONEncoder().encode(DraftRecord(text: main.shared.text, spans: main.shared.spans, quotes: cards))
            let restored = try JSONDecoder().decode(DraftRecord.self, from: saved)
            XCTAssertEqual(restored.quotes.map(\.reply), cards.map(\.reply))
            let order = TangentDraft(shared: .init(text: restored.text, spans: restored.spans)).order(quotes: restored.quotes)
            XCTAssertEqual(order.prompt, example.sent, example.name)
            XCTAssertEqual(order.quotes.map(\.id), example.sources.map { cards[$0].id })
            XCTAssertEqual(order.spans.compactMap(\.audioClipId), example.speech)
            for span in order.spans {
                let range = NSRange(location: span.start, length: span.end - span.start)
                XCTAssertEqual((order.prompt as NSString).substring(with: range), said[span.audioClipId!])
            }
            let live = RunSpell.steering(old, runID: "a", engine: "codex", text: order.prompt, castID: "new")
            if example.sent.hasPrefix("(\n") {
                XCTAssertNil(RunSpell(runID: "b", engine: "codex", prompt: order.prompt, castID: "new"))
                XCTAssertEqual(live, old)
                let last = try XCTUnwrap(QuoteComposerFormatter.passages(order.prompt).last)
                let words = MarkedWords(example.cards[0][2], offset: last.start, feedback: nil, spans: order.spans,
                                        divider: TangentDraft.divider(in: order.prompt), messageLength: order.prompt.utf16.count)
                XCTAssertLessThan(try XCTUnwrap(words.tangent), 0)
                XCTAssertTrue(words.hasRamble)
                XCTAssertEqual(words.marks(at: 0).first?.kind, "voice")
            } else {
                XCTAssertEqual(live?.castID, "new")
                XCTAssertFalse(live?.words.contains("↳") == true)
            }
        }
    }

    func testQuoteEditsStayOnTheirSideAndKeepIndependentRecordings() throws {
        var quote = QuoteItem(excerpt: "A", replyText: "word.")
        let voice = DraftSpan.dictating(prefix: "", spans: [], spoken: "🪄 I’m a poet", clipId: "q")
        quote.reply.rambling = WandDraft(text: voice.text, spans: voice.spans)
        quote.reply.editSpell("")
        XCTAssertEqual(quote.replyText, "(\n🪄 I’m a poet")
        XCTAssertEqual(quote.spans.first?.start, 2)
        quote.reply.editSpell("(")
        XCTAssertEqual(quote.reply.spell.text, "(")
        quote.reply.editSpell("(this)")
        quote.reply.rambling = quote.reply.rambling.editing("🪄 Im a poet")
        XCTAssertEqual(quote.reply.spell.text, "(this)")
        let held = quote.anotherOrder(includingReply: true)
        XCTAssertEqual(held.reply, quote.reply)
        XCTAssertNotEqual(held.id, quote.id)
        XCTAssertEqual(held.spans.first?.asrRaw, voice.text)
        XCTAssertEqual(held.spans.first?.origin, .editedTranscript)
        XCTAssertFalse(quote.anotherOrder().reply.hasWords)
        XCTAssertNotNil(quote.reply.paste("A\n(\nB", inRambling: false, replacing: NSRange(location: 0, length: 6)))
        XCTAssertEqual(quote.replyText, "A\n\n(\n🪄 Im a poet\n\nB")
        XCTAssertEqual(quote.spans.first?.start, 5)
    }
}

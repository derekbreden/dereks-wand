import Foundation
import XCTest
@testable import ThinkCore

final class QuoteReplyModelTests: XCTestCase {
    func testSingleQuoteWithReplyAndRoundTrip() {
        let quote = QuoteItem(
            excerpt: "  Use a single UITextView for contiguous prose blocks.  ",
            sourceMessageID: "msg-1",
            sourceRole: .assistant,
            replyText: "Yes, let's build that right away."
        )

        let composed = QuoteComposerFormatter.composePrompt(quotes: [quote], generalNote: "")
        XCTAssertEqual(
            composed,
            """
            > Use a single UITextView for contiguous prose blocks.

            Yes, let's build that right away.
            """
        )

        let parsed = QuoteComposerFormatter.parseStructuredUserMessage(composed)
        XCTAssertEqual(parsed, [
            .quote("Use a single UITextView for contiguous prose blocks."),
            .prose("Yes, let's build that right away."),
        ])
    }

    func testMultiQuoteWithPerQuoteRepliesAndRoundTrip() {
        let q1 = QuoteItem(
            excerpt: "Option 1: Keep credentials strictly device-only.",
            replyText: "Definitely do this."
        )
        let q2 = QuoteItem(
            excerpt: "Option 2: Poll every 4 seconds when visible.",
            replyText: "Match the web client cadence."
        )

        let composed = QuoteComposerFormatter.composePrompt(quotes: [q1, q2], generalNote: "")
        XCTAssertEqual(
            composed,
            """
            > Option 1: Keep credentials strictly device-only.

            Definitely do this.

            > Option 2: Poll every 4 seconds when visible.

            Match the web client cadence.
            """
        )

        let parsed = QuoteComposerFormatter.parseStructuredUserMessage(composed)
        XCTAssertEqual(parsed, [
            .quote("Option 1: Keep credentials strictly device-only."),
            .prose("Definitely do this."),
            .quote("Option 2: Poll every 4 seconds when visible."),
            .prose("Match the web client cadence."),
        ])
    }

    func testMultiQuoteWithUnifiedGeneralNoteAndRoundTrip() {
        let quotes = [
            QuoteItem(excerpt: "First selected sentence"),
            QuoteItem(excerpt: "Second selected sentence"),
            QuoteItem(excerpt: "Third selected sentence"),
        ]

        let composed = QuoteComposerFormatter.composePrompt(
            quotes: quotes,
            generalNote: "Combine all three of these into one clean spec."
        )
        XCTAssertEqual(
            composed,
            """
            > First selected sentence

            > Second selected sentence

            > Third selected sentence

            Combine all three of these into one clean spec.
            """
        )

        let parsed = QuoteComposerFormatter.parseStructuredUserMessage(composed)
        XCTAssertEqual(parsed, [
            .quote("First selected sentence"),
            .quote("Second selected sentence"),
            .quote("Third selected sentence"),
            .prose("Combine all three of these into one clean spec."),
        ])
    }

    func testMultiQuoteWithPerQuoteRepliesAndGeneralNote() {
        let q1 = QuoteItem(excerpt: "Alpha", replyText: "Keep Alpha")
        let q2 = QuoteItem(excerpt: "Beta", replyText: "Drop Beta")

        let composed = QuoteComposerFormatter.composePrompt(
            quotes: [q1, q2],
            generalNote: "Overall direction looks great."
        )
        XCTAssertEqual(
            composed,
            """
            > Alpha

            Keep Alpha

            > Beta

            Drop Beta

            Overall direction looks great.
            """
        )

        let parsed = QuoteComposerFormatter.parseStructuredUserMessage(composed)
        XCTAssertEqual(parsed, [
            .quote("Alpha"),
            .prose("Keep Alpha"),
            .quote("Beta"),
            .prose("Drop Beta\n\nOverall direction looks great."),
        ])
    }

    func testMultiLineBulletedQuotePreservationAndRoundTrip() {
        let excerpt = """

          Option 1: Swiss Studio
          - Porcelain canvas
          - Slate ink typography
            - Crisp 1px hairlines

          Zero external dependencies.

        """
        let quote = QuoteItem(excerpt: excerpt, replyText: "Ship this exact visual language.")

        XCTAssertEqual(
            quote.cleanExcerpt,
            """
            Option 1: Swiss Studio
            - Porcelain canvas
            - Slate ink typography
              - Crisp 1px hairlines

            Zero external dependencies.
            """
        )

        let composed = QuoteComposerFormatter.composePrompt(quotes: [quote], generalNote: "")
        XCTAssertEqual(
            composed,
            """
            > Option 1: Swiss Studio
            > - Porcelain canvas
            > - Slate ink typography
            >   - Crisp 1px hairlines
            >
            > Zero external dependencies.

            Ship this exact visual language.
            """
        )

        let parsed = QuoteComposerFormatter.parseStructuredUserMessage(composed)
        XCTAssertEqual(parsed, [
            .quote(quote.cleanExcerpt),
            .prose("Ship this exact visual language."),
        ])
    }

    func testParseStructuredMessageStripsLegacyQuotePrefix() {
        let raw = "@[Quote]   > Legacy quoted line\n> second line\n\nFollow-up question"
        let parsed = QuoteComposerFormatter.parseStructuredUserMessage(raw)
        XCTAssertEqual(parsed, [
            .quote("Legacy quoted line\nsecond line"),
            .prose("Follow-up question"),
        ])
    }

    func testEmptyComposeReturnsEmptyString() {
        XCTAssertEqual(QuoteComposerFormatter.composePrompt(quotes: [], generalNote: "   \n  "), "")
        XCTAssertEqual(QuoteComposerFormatter.parseStructuredUserMessage("   "), [])
    }

    func testPreviewLineCollapsesWhitespaceAndCapsAt110Characters() {
        let longText = "Line one\n\nLine two " + String(repeating: "word ", count: 30)
        let item = QuoteItem(excerpt: longText)
        XCTAssertLessThanOrEqual(item.previewLine.count, 110)
        XCTAssertTrue(item.previewLine.hasSuffix("…"))
        XCTAssertFalse(item.previewLine.contains("\n"))
    }

    func testCanSendRules() {
        let blankExcerptQuote = QuoteItem(excerpt: "   ", replyText: "   ")
        let bareQuote = QuoteItem(excerpt: "Quoted text", replyText: "   ")
        let repliedQuote = QuoteItem(excerpt: "Quoted text", replyText: "My note")

        XCTAssertFalse(QuoteComposerFormatter.canSend(quotes: [], generalNote: "  ", readyAttachmentCount: 0))
        XCTAssertFalse(QuoteComposerFormatter.canSend(quotes: [blankExcerptQuote], generalNote: "", readyAttachmentCount: 0))
        XCTAssertTrue(QuoteComposerFormatter.canSend(quotes: [bareQuote], generalNote: "", readyAttachmentCount: 0))
        XCTAssertTrue(QuoteComposerFormatter.canSend(quotes: [repliedQuote], generalNote: "", readyAttachmentCount: 0))
        XCTAssertTrue(QuoteComposerFormatter.canSend(quotes: [bareQuote], generalNote: "Unified note", readyAttachmentCount: 0))
        XCTAssertTrue(QuoteComposerFormatter.canSend(quotes: [], generalNote: "", readyAttachmentCount: 1))
    }

    func testDuplicateExcerptCreatesTwoIndependentOrdersAndRoundTrips() {
        let passage = "The ferry runs twice a day."
        let first = QuoteItem(excerpt: passage, replyText: "Add the departure times.")
        let second = QuoteItem(excerpt: passage, replyText: "Add the ticket price.")

        let composed = QuoteComposerFormatter.composePrompt(quotes: [first, second], generalNote: "")
        XCTAssertEqual(
            composed,
            """
            > The ferry runs twice a day.

            Add the departure times.

            > The ferry runs twice a day.

            Add the ticket price.
            """
        )

        let parsed = QuoteComposerFormatter.parseStructuredUserMessage(composed)
        XCTAssertEqual(parsed, [
            .quote(passage),
            .prose("Add the departure times."),
            .quote(passage),
            .prose("Add the ticket price."),
        ])
    }

    func testExtractPairTokenFromHTTPSAndLocalURLs() {
        let publicPair = QuoteComposerFormatter.extractPairToken(
            from: "https://wand.example.com/pair#AbCdEfGhIjKlMnOpQrStUvWxYz012345"
        )
        XCTAssertEqual(publicPair?.serverURL?.absoluteString, "https://wand.example.com")
        XCTAssertEqual(publicPair?.token, "AbCdEfGhIjKlMnOpQrStUvWxYz012345")

        let localPair = QuoteComposerFormatter.extractPairToken(
            from: "  http://127.0.0.1:4788/pair#local_token-1234567890  "
        )
        XCTAssertEqual(localPair?.serverURL?.absoluteString, "http://127.0.0.1:4788")
        XCTAssertEqual(localPair?.token, "local_token-1234567890")

        let bareToken = QuoteComposerFormatter.extractPairToken(from: "bare_token_1234567890abcdef")
        XCTAssertNil(bareToken?.serverURL)
        XCTAssertEqual(bareToken?.token, "bare_token_1234567890abcdef")

        XCTAssertNil(QuoteComposerFormatter.extractPairToken(from: "https://wand.example.com/pair#"))
        XCTAssertNil(QuoteComposerFormatter.extractPairToken(from: "https://wand.example.com/pair"))
        XCTAssertNil(QuoteComposerFormatter.extractPairToken(from: "not a token"))
        XCTAssertNil(QuoteComposerFormatter.extractPairToken(from: "ftp://example.com/pair#abcdef1234567890"))
    }
}

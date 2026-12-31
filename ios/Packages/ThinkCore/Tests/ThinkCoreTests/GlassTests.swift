import XCTest
@testable import ThinkCore

/// The same samples the web is tested against.
final class GlassTests: XCTestCase {
    private struct Samples: Decodable {
        struct Sample: Decodable {
            var name: String
            var markdown: String?
            var text: String?
            var shows: [String]
            var never: [String]?
            var folded: [String]?
            var picture: String?
            var visual: String?
            var room: String?
        }
        var replies: [Sample]
        var his: [Sample]
        struct Draft: Decodable {
            var key, folder, text: String
        }
        var unsent: [Draft]
    }

    private func samples() throws -> Samples {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../../tests/fixtures/glass.json").standardizedFileURL
        return try JSONDecoder().decode(Samples.self, from: Data(contentsOf: file))
    }

    private func check(_ text: String, showsInOrder words: [String], _ name: String) {
        var rest = text[...]
        for word in words {
            guard let found = rest.range(of: word) else {
                return XCTFail("\(name): “\(word)” is missing, or out of order, in:\n\(text)")
            }
            rest = rest[found.upperBound...]
        }
    }

    func testUnsentDraftsKeepTheirOwnKeysAcrossDevices() throws {
        let rows = try samples().unsent
        let drafts = Dictionary(uniqueKeysWithValues: rows.map { ($0.key, $0.text) })
        for row in rows {
            XCTAssertEqual(DraftRecord.startingPath(for: row.key), row.folder.isEmpty ? "default" : row.folder)
            let key = DraftRecord.newKey(folder: row.folder.isEmpty ? nil : row.folder)
            XCTAssertNil(drafts[key])
            XCTAssertNotEqual(key, DraftRecord.newKey(folder: row.folder))
            XCTAssertEqual(DraftRecord.startingPath(for: key), DraftRecord.startingPath(for: row.key))
        }
        XCTAssertNil(DraftRecord.startingPath(for: "session:codex:old"))
        XCTAssertNil(DraftRecord.startingPath(for: "fork:codex:old"))
    }

    func testReplies() throws {
        let replies = try samples().replies
        XCTAssertGreaterThanOrEqual(replies.count, 14)
        for sample in replies {
            let sections = MarkdownParser.parse(try XCTUnwrap(sample.markdown))
            let (shown, folded) = sections.reading()
            check(shown, showsInOrder: sample.shows, sample.name)
            check(folded, showsInOrder: sample.folded ?? [], sample.name)
            for word in sample.folded ?? [] {
                XCTAssertFalse(shown.contains(word), "\(sample.name): “\(word)” shows before he opens it")
            }
            for mark in sample.never ?? [] {
                XCTAssertFalse((shown + "\n" + folded).contains(mark), "\(sample.name): “\(mark)” shows")
            }
            var pictures: [String] = [], visuals: [String] = [], links: [String] = []
            for section in sections {
                switch section {
                case .picture(_, let target, _): pictures.append(target)
                case .visual(_, let target, _): visuals.append(target)
                case .prose(let lines): links += lines.flatMap { InlineParser.runs($0.text).compactMap(\.link) }
                default: break
                }
            }
            XCTAssertEqual(pictures, sample.picture.map { [$0] } ?? [], sample.name)
            XCTAssertEqual(visuals, sample.visual.map { [$0] } ?? [], sample.name)
            if let room = sample.room {
                let found = links.compactMap { URL(string: $0) }.compactMap { LocalLinkResolver.room($0) }.map { "\($0.engine)/\($0.id)" }
                XCTAssertEqual(found, [room], sample.name)
            }
        }
    }

    func testHisOwnWords() throws {
        for sample in try samples().his {
            let segments = QuoteComposerFormatter.parseStructuredUserMessage(try XCTUnwrap(sample.text))
            let shown = segments.map { segment in
                switch segment {
                case .quote(let words), .prose(let words): words
                }
            }.joined(separator: "\n")
            check(shown, showsInOrder: sample.shows, sample.name)
            for mark in sample.never ?? [] { XCTAssertFalse(shown.contains(mark), sample.name) }
        }
    }

    private func words(_ text: String, unfinished: Bool = false) -> String {
        InlineParser.runs(text, unfinished: unfinished).map(\.text).joined()
    }

    func testBoldNextToAnyMark() {
        for (text, bold) in [
            ("**“word.”**—then", "“word.”"), ("(**a**)b", "a"), ("x**y**z", "y"), ("**a:**b", "a:"),
            ("**[a](https://b.c)**", "a"), ("***both***", "both"), ("**`code`**", "code"),
        ] {
            let runs = InlineParser.runs(text)
            XCTAssertEqual(runs.filter(\.bold).map(\.text).joined(), bold, text)
            XCTAssertFalse(runs.contains { $0.text.contains("*") }, text)
        }
    }

    func testMarksThatAreNotMarksStay() {
        for text in ["2 * 3 * 4", "2*3*4", "snake_case_name", "*.swift and *.md", "a ** b", "src/**/x.mjs", "[x] and (y)", "5 < 6 > 4"] {
            XCTAssertEqual(words(text), text)
        }
        XCTAssertEqual(words("\\*kept\\*"), "*kept*")
        XCTAssertEqual(words("``a ` b``"), "a ` b")
    }

    func testHisLanguage() {
        for text in ["[[pft]] ((this", "(", "`", "~~no~~ yes", "[[deeply]]((like this))", "!!keep!!", "word << tangent"] {
            XCTAssertEqual(words(text), text)
        }
        XCTAssertEqual(InlineParser.runs("~~no~~ yes").filter(\.strike).filter { !$0.quiet }.map(\.text), ["no"])
    }

    func testLinks() {
        let runs = InlineParser.runs("See [the **plan** (v2)](/api/local/dev/a_(b).html#L10), then [nowhere](foo).")
        XCTAssertEqual(runs.filter { $0.link == "/api/local/dev/a_(b).html#L10" }.map(\.text).joined(), "the plan (v2)")
        XCTAssertEqual(runs.map(\.text).joined(), "See the plan (v2), then nowhere.")
        XCTAssertEqual(Set(runs.compactMap(\.link)).count, 1)
    }

    func testHalfMarksAtTheEndOfAReplyOnItsWay() {
        for (text, shown) in [("Some **bo", "Some bo"), ("Some `co", "Some co"), ("Some *slan", "Some slan"), ("Some **", "Some "), ("a `", "a ")] {
            XCTAssertEqual(words(text, unfinished: true).trimmingCharacters(in: .whitespaces), shown.trimmingCharacters(in: .whitespaces), text)
        }
    }
}

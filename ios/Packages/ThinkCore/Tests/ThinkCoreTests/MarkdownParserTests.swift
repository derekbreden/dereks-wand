import XCTest
@testable import ThinkCore

final class MarkdownParserTests: XCTestCase {
    private let list = Nest.list(widest: "•")

    func testAllWordsInARowAreOneSelection() {
        let sections = MarkdownParser.parse("""
        ## Option 1: Swiss Porcelain

        This keeps **native selection** smooth, and [links](https://wand.example.com).

        - Drag across heading and bullets
        - Keep one text view

        1. First step
        2. Second step

        > Keep the glass honest.
        > No decorative chrome.

        ---

        Closing paragraph.
        """)

        let steps = Nest.list(widest: "1.")
        XCTAssertEqual(sections, [.prose([
            ProseLine(.heading(2), "Option 1: Swiss Porcelain"),
            ProseLine(.paragraph, "This keeps **native selection** smooth, and [links](https://wand.example.com)."),
            ProseLine(.item("•"), "Drag across heading and bullets", nest: [list]),
            ProseLine(.item("•"), "Keep one text view", nest: [list]),
            ProseLine(.item("1."), "First step", nest: [steps]),
            ProseLine(.item("2."), "Second step", nest: [steps]),
            ProseLine(.paragraph, "Keep the glass honest.\nNo decorative chrome.", nest: [.quote]),
            ProseLine(.divider, ""),
            ProseLine(.paragraph, "Closing paragraph."),
        ])])
    }

    func testCodeStandsAlone() {
        XCTAssertEqual(MarkdownParser.parse("Before.\n\n```swift\nstruct A {\n    let b: Int\n}\n```\n\nAfter."), [
            .prose([ProseLine(.paragraph, "Before.")]),
            .code(language: "swift", text: "struct A {\n    let b: Int\n}"),
            .prose([ProseLine(.paragraph, "After.")]),
        ])
    }

    func testCodeStillArriving() {
        XCTAssertEqual(MarkdownParser.parse("Here:\n\n```json\n{\"ok\": true"), [
            .prose([ProseLine(.paragraph, "Here:")]),
            .code(language: "json", text: "{\"ok\": true"),
        ])
    }

    func testTableSidesAndBarsInCells() {
        XCTAssertEqual(MarkdownParser.parse("""
        | Mode | Label | Notes |
        | --- | :---: | ---: |
        | `think` | Chat | Multi-reading \\| calm |
        | `build` | Code | Execute & ship |
        """), [.table(MarkdownTable(
            header: ["Mode", "Label", "Notes"],
            rows: [["`think`", "Chat", "Multi-reading | calm"], ["`build`", "Code", "Execute & ship"]],
            sides: [.left, .center, .right]
        ))])
    }

    func testPictureAndVisualStandAlone() {
        XCTAssertEqual(MarkdownParser.parse("See:\n\n![Studio](/api/attachments/att_1)\n\n![Try it](/api/local/dev/a.html?x=1#top)"), [
            .prose([ProseLine(.paragraph, "See:")]),
            .picture(caption: "Studio", target: "/api/attachments/att_1"),
            .visual(title: "Try it", target: "/api/local/dev/a.html?x=1#top"),
        ])
    }

    func testNumbersAreKept() {
        XCTAssertEqual(MarkdownParser.parse("3. Third\n4. Fourth"), [.prose([
            ProseLine(.item("3."), "Third", nest: [.list(widest: "3.")]),
            ProseLine(.item("4."), "Fourth", nest: [.list(widest: "3.")]),
        ])])
    }

    func testTheLastStepIsItsOwn() {
        let two = Nest.list(widest: "1.")
        XCTAssertEqual(MarkdownParser.parse("1. Open it\n   - and look\n2. Close it\nand leave\nIt was\n2024. Then"), [.prose([
            ProseLine(.item("1."), "Open it", nest: [two]),
            ProseLine(.item("◦"), "and look", nest: [two, .list(widest: "◦")]),
            ProseLine(.item("2."), "Close it\nand leave\nIt was\n2024. Then", nest: [two]),
        ])])
    }

    func testNothing() {
        XCTAssertEqual(MarkdownParser.parse("   \n\t\n  "), [])
    }

    /// Every step of a reply on its way is something he could be looking at.
    func testNoMarkIsEverSeenWhileAReplyArrives() {
        let whole = """
        ## A heading

        Some **bold words**, *slanted* and `code`, with [a link](https://example.com/a).

        | Room | What it does |
        | :-- | --- |
        | **Harness** | Reads `rules/` |

        - one **point**
          - a finer *point*

        ```sh
        npm test
        ```

        <details>
        <summary>More</summary>

        Inside, **bold**.

        </details>
        """
        let marks = ["**", "`", "](", "| :", "---", "<det", "<sum", "</", "##"]
        for end in whole.indices {
            let soFar = String(whole[..<end])
            let (shown, folded) = MarkdownParser.parse(soFar, unfinished: true).reading()
            for mark in marks {
                // The Mac holds a tag or a link back until it is whole, so those can't be half here.
                if mark.hasPrefix("<") || mark == "](" { continue }
                XCTAssertFalse((shown + "\n" + folded).contains(mark), "\(mark) showed after: …\(soFar.suffix(40))")
            }
        }
    }
}

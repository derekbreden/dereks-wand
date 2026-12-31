import XCTest
@testable import ThinkCore

final class WordChangesTests: XCTestCase {
    private func changes(_ text: String, _ tokens: [[String:Any]]) throws -> WordChanges {
        let raw = try JSONSerialization.data(withJSONObject: ["tokens":tokens,"warnings":[]])
        return WordChanges(text, feedback: try JSONDecoder().decode(DraftAnalysis.self, from: raw))
    }

    func testTryCutsSeparatelyThenTogether() throws {
        let text = "> 🐕 (a) general (one)\n\n(\nthe plan is (a) general (one) for now."
        let tokens: [[String:Any]] = ["(one)","(a)"].map { word in
            let r = (text as NSString).range(of: word, options: .backwards)
            return ["start":r.location, "end":NSMaxRange(r), "kind":"implicit"]
        }
        let w = try changes(text,tokens)
        XCTAssertEqual(w.edits.count,2)
        XCTAssertEqual(w.together([]),text)
        XCTAssertEqual(w.together([w.edits[1].id]),text.replacingOccurrences(of:"(one) for",with:"for"))
        XCTAssertEqual(w.together(Set(w.edits.map(\.id))),text.replacingOccurrences(of:"is (a) general (one)",with:"is general"))
        XCTAssertEqual(w.together([]),text)
    }

    func testWholeThoughtWithOtherReadings() throws {
        let text = "🌊 é\n\n(\nFor the two we chose."
        let a = (text as NSString).range(of:"For").location
        let w = try changes(text,[
            ["start":1,"end":2,"kind":"implicit"],["start":3,"end":4,"kind":"implicit"],
            ["start":a+4,"end":a+11,"kind":"implicit","note":"Yesterday."],
            ["start":a,"end":a+20,"kind":"rewrite","replacement":"For both","note":"Shorter."],
            ["start":a+4,"end":a+11,"kind":"charm","note":"In Notes."]
        ])
        XCTAssertEqual(w.edits.count,2)
        let first = try XCTUnwrap(w.next(in: []))
        XCTAssertEqual(w.together([first.id]),"🌊 é\n\n(\nFor we chose.")
        let second = try XCTUnwrap(w.next(in: [first.id]))
        XCTAssertEqual(w.choosing(second, in: [first.id]),w.combined)
        XCTAssertNil(w.next(in: w.combined))
        XCTAssertEqual(w.choosing(first, in: w.combined),[first.id])
        XCTAssertEqual(w.edits.first?.notes,["Yesterday.","Shorter.","In Notes."])
        XCTAssertEqual(w.together([a]),"🌊 é\n\n(\nFor both.")
        XCTAssertEqual(w.together([]),text)
    }
}

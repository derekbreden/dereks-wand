import Foundation

/// A stretch of words that are drawn alike.
public struct InlineRun: Sendable, Equatable {
    public var text: String
    public var bold = false
    public var italic = false
    public var strike = false
    public var code = false
    /// The `~~` around struck words. They are his, so they stay, drawn quieter.
    public var quiet = false
    public var link: String?

    public init(_ text: String, bold: Bool = false, italic: Bool = false, strike: Bool = false,
                code: Bool = false, quiet: Bool = false, link: String? = nil) {
        self.text = text
        self.bold = bold
        self.italic = italic
        self.strike = strike
        self.code = code
        self.quiet = quiet
        self.link = link
    }

    func isLike(_ other: InlineRun) -> Bool {
        var a = self, b = other
        a.text = ""
        b.text = ""
        return a == b
    }
}

/// Bold, italics, code and links inside a line.
///
/// Foundation's reader leaves the marks in place wherever bold meets a curly quote, a dash or a
/// bracket, because Markdown's own rule says so. People mean bold there, so this one draws it.
public enum InlineParser {
    /// `unfinished` when the end of the line has not arrived, `breaks` where `<br>` means a new line.
    public static func runs(_ text: String, unfinished: Bool = false, breaks: Bool = false) -> [InlineRun] {
        guard text.utf8.contains(where: { byte in "*_~`[\\<".utf8.contains(byte) }) else {
            return text.isEmpty ? [] : [InlineRun(text)]
        }
        var reader = InlineReader(Array(text), unfinished: unfinished, breaks: breaks)
        reader.read()
        return reader.runs()
    }

    /// Whether a tap on this could go anywhere.
    static func isPlace(_ target: String) -> Bool {
        let low = target.lowercased()
        return target.hasPrefix("/") || ["http://", "https://", "mailto:", "tel:", "file://", "think://"].contains { low.hasPrefix($0) }
    }
}

private struct InlineReader {
    private struct Mark {
        let sign: Character
        var count: Int
        let opens: Bool
        let closes: Bool
    }

    private struct Piece {
        var run: InlineRun
        var mark: Mark?
    }

    private let s: [Character]
    private let unfinished: Bool
    private let breaks: Bool
    private var pieces: [Piece] = []
    private var words = ""

    init(_ s: [Character], unfinished: Bool, breaks: Bool) {
        self.s = s
        self.unfinished = unfinished
        self.breaks = breaks
    }

    mutating func read() {
        var i = 0
        while i < s.count {
            switch s[i] {
            case "\\":
                if i + 1 < s.count, let next = s[i + 1].asciiValue, isASCIIPunctuation(next) {
                    words.append(s[i + 1])
                    i += 2
                    continue
                }
            case "`":
                let count = length(of: "`", at: i)
                if let end = closing(count, from: i + count) {
                    code(s[(i + count)..<end])
                    i = end + count
                } else if unfinished {
                    if i + count < s.count { code(s[(i + count)...]) }
                    i = s.count
                } else {
                    words += String(repeating: "`", count: count)
                    i += count
                }
                continue
            case "*", "_", "~":
                let count = length(of: s[i], at: i)
                mark(s[i], count: count, at: i)
                i += count
                continue
            case "!" where i + 1 < s.count && s[i + 1] == "[":
                if let link = link(at: i + 1), InlineParser.isPlace(link.target) {
                    add(link, instead: "Picture")
                    i = link.end
                    continue
                }
            case "[":
                if let link = link(at: i) {
                    // `[[word]](aside)` is his language. `[[word]](address)` is both.
                    let his = i + 1 < s.count && s[i + 1] == "["
                    if InlineParser.isPlace(link.target) {
                        add(link, whole: his)
                        i = link.end
                        continue
                    } else if !his {
                        add((link.label, "", link.end))
                        i = link.end
                        continue
                    }
                }
            case "<" where breaks:
                if let end = lineBreak(at: i) {
                    words.append("\n")
                    i = end
                    continue
                }
            default:
                break
            }
            words.append(s[i])
            i += 1
        }
        flush()
        pair()
    }

    /// The runs in order, with neighbors that look alike joined.
    func runs() -> [InlineRun] {
        var out: [InlineRun] = []
        for piece in pieces {
            var run = piece.run
            if let mark = piece.mark {
                guard mark.count > 0 else { continue }
                run.text = String(repeating: mark.sign, count: mark.count)
            }
            guard !run.text.isEmpty else { continue }
            if let last = out.last, last.isLike(run) { out[out.count - 1].text += run.text } else { out.append(run) }
        }
        return out
    }

    // MARK: Pieces

    private mutating func flush() {
        if !words.isEmpty { pieces.append(Piece(run: InlineRun(words))) }
        words = ""
    }

    private mutating func code(_ inside: ArraySlice<Character>) {
        flush()
        var text = String(inside.map { $0 == "\n" ? " " : $0 })
        if text.count > 2, text.hasPrefix(" "), text.hasSuffix(" "), text.contains(where: { $0 != " " }) {
            text = String(text.dropFirst().dropLast())
        }
        pieces.append(Piece(run: InlineRun(text, code: true)))
    }

    private typealias Link = (label: Range<Int>, target: String, end: Int)

    private mutating func add(_ link: Link, whole: Bool = false, instead: String = "") {
        flush()
        let label = whole ? (link.label.lowerBound - 1)..<(link.label.upperBound + 1) : link.label
        var inside = InlineReader(Array(s[label]), unfinished: false, breaks: breaks)
        inside.read()
        var runs = inside.runs()
        if runs.isEmpty { runs = [InlineRun(instead.isEmpty ? link.target : instead)] }
        for var run in runs {
            if !link.target.isEmpty { run.link = link.target }
            pieces.append(Piece(run: run))
        }
    }

    // MARK: Reading ahead

    private func length(of sign: Character, at start: Int) -> Int {
        var end = start
        while end < s.count, s[end] == sign { end += 1 }
        return end - start
    }

    /// Where the same number of backticks comes again.
    private func closing(_ count: Int, from start: Int) -> Int? {
        var i = start
        while i < s.count {
            guard s[i] == "`" else { i += 1; continue }
            let found = length(of: "`", at: i)
            if found == count { return i }
            i += found
        }
        return nil
    }

    private func lineBreak(at start: Int) -> Int? {
        let tag = String(s[start..<min(s.count, start + 6)]).lowercased()
        for shape in ["<br>", "<br/>", "<br />"] where tag.hasPrefix(shape) { return start + shape.count }
        return nil
    }

    /// `[label](target)`, starting at the first bracket.
    private func link(at start: Int) -> Link? {
        var i = start + 1, depth = 1
        while i < s.count {
            switch s[i] {
            case "\\": i += 1
            case "`":
                let count = length(of: "`", at: i)
                i = (closing(count, from: i + count) ?? i) + count - 1
            case "[": depth += 1
            case "]": depth -= 1
            default: break
            }
            if depth == 0 { break }
            i += 1
        }
        guard depth == 0, i + 1 < s.count, s[i + 1] == "(" else { return nil }
        let label = (start + 1)..<i
        var target = "", open = 0, j = i + 2
        while j < s.count, !s[j].isWhitespace {
            if s[j] == "(" { open += 1 }
            if s[j] == ")" {
                if open == 0 { break }
                open -= 1
            }
            target.append(s[j])
            j += 1
        }
        guard j < s.count, s[j] == ")", !target.isEmpty else { return nil }
        return (label, target, j + 1)
    }

    // MARK: Emphasis

    private mutating func mark(_ sign: Character, count: Int, at start: Int) {
        let before = start > 0 ? s[start - 1] : nil
        let after = start + count < s.count ? s[start + count] : nil
        // A single `~` means "about", and `****` is a rule or a blank to fill in.
        guard count <= 3, sign != "~" || count == 2 else {
            words += String(repeating: sign, count: count)
            return
        }
        if unfinished, after == nil, sign != "_" {
            // Its other half, or its words, are on the way.
            flush()
            pieces.append(Piece(run: InlineRun(""), mark: Mark(sign: sign, count: count, opens: false, closes: true)))
            return
        }
        let gapBefore = before?.isWhitespace ?? true, gapAfter = after?.isWhitespace ?? true
        let wordBefore = before.map(isWord) ?? false, wordAfter = after.map(isWord) ?? false
        let ending = after.map { ")]}”’»>.,;:!?…".contains($0) } ?? false
        var opens = !gapAfter && !(wordBefore && ending)
        var closes = !gapBefore && !(wordAfter && before.map { "([{“‘«<".contains($0) } ?? false)
        if sign == "_" {
            // snake_case_name
            opens = opens && !wordBefore
            closes = closes && !wordAfter
        } else if sign == "*", count == 1 {
            // 2*3*4, src/*, *.swift
            opens = opens && !wordBefore && !ending && after != "/"
        } else if sign == "*" {
            // src/**/x
            opens = opens && after != "/"
        }
        guard opens || closes else {
            words += String(repeating: sign, count: count)
            return
        }
        flush()
        pieces.append(Piece(run: InlineRun("", quiet: sign == "~"), mark: Mark(sign: sign, count: count, opens: opens, closes: closes)))
    }

    /// Finds the two halves of each mark, and draws what is between them.
    private mutating func pair() {
        var waiting: [Int] = []
        for i in pieces.indices {
            guard var mark = pieces[i].mark else { continue }
            while mark.closes, mark.count > 0,
                  let at = waiting.lastIndex(where: { fits(pieces[$0].mark!, mark) }) {
                let from = waiting[at]
                let both = min(pieces[from].mark!.count, mark.count) >= 2 ? 2 : 1
                if mark.sign == "_", both == 2, isName(between: from, and: i) { break }
                style(from + 1..<i, sign: mark.sign, count: both)
                if mark.sign == "~" {
                    pieces[from].mark = nil
                    pieces[from].run = InlineRun("~~", quiet: true)
                    pieces[i].mark = nil
                    pieces[i].run = InlineRun("~~", quiet: true)
                    waiting.removeSubrange(at...)
                    mark.count = 0
                    break
                }
                pieces[from].mark!.count -= both
                mark.count -= both
                waiting.removeSubrange((at + (pieces[from].mark!.count == 0 ? 0 : 1))...)
            }
            if pieces[i].mark != nil { pieces[i].mark = mark }
            if mark.count > 0, mark.opens { waiting.append(i) }
        }
        guard unfinished else { return }
        for from in waiting {
            guard let mark = pieces[from].mark, mark.sign != "_" else { continue }
            style(from + 1..<pieces.count, sign: mark.sign, count: mark.count)
            if mark.sign == "~" { pieces[from].mark = nil; pieces[from].run = InlineRun("~~", quiet: true) } else { pieces[from].mark!.count = 0 }
        }
        if let last = pieces.indices.last, pieces[last].mark != nil { pieces[last].mark!.count = 0 }
    }

    private func fits(_ open: Mark, _ close: Mark) -> Bool {
        guard open.sign == close.sign else { return false }
        // Markdown's own rule for `*one **two* three**`.
        let crossed = (open.closes || close.opens) && (open.count + close.count) % 3 == 0
        return !crossed || (open.count % 3 == 0 && close.count % 3 == 0)
    }

    private mutating func style(_ range: Range<Int>, sign: Character, count: Int) {
        for i in range {
            if sign == "~" { pieces[i].run.strike = true; continue }
            if count >= 2 { pieces[i].run.bold = true }
            if count % 2 == 1 { pieces[i].run.italic = true }
        }
    }

    /// `__init__` is a name.
    private func isName(between from: Int, and to: Int) -> Bool {
        let text = pieces[(from + 1)..<to].map { $0.mark == nil ? $0.run.text : "_" }.joined()
        return text.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "_" }
    }
}

private func isWord(_ c: Character) -> Bool { c.isLetter || c.isNumber }

private func isASCIIPunctuation(_ byte: UInt8) -> Bool {
    (33...47).contains(byte) || (58...64).contains(byte) || (91...96).contains(byte) || (123...126).contains(byte)
}

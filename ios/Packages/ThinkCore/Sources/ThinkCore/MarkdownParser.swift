import Foundation

// The Mac cleans the reply before display. The native and web clients share
// the examples in tests/fixtures/glass.json.

// MARK: - What is drawn

/// What a line sits inside, outermost first.
public enum Nest: Sendable, Hashable {
    /// `widest` is the widest marker in the list, so every item's words start at the same place.
    case list(widest: String)
    case quote
}

/// One line of words, and where it sits.
public struct ProseLine: Sendable, Equatable {
    public enum Kind: Sendable, Equatable {
        case heading(Int)
        case paragraph
        /// The marker as it is drawn: `•`, `3.`, `☐`.
        case item(String)
        case divider
    }

    public var kind: Kind
    /// Inline Markdown. `InlineParser` reads it.
    public var text: String
    public var nest: [Nest]
    /// The end of this line has not arrived yet.
    public var unfinished: Bool

    public init(_ kind: Kind, _ text: String, nest: [Nest] = [], unfinished: Bool = false) {
        self.kind = kind
        self.text = text
        self.nest = nest
        self.unfinished = unfinished
    }
}

public struct MarkdownTable: Sendable, Equatable {
    public enum Side: Sendable, Equatable { case left, center, right }
    public var header: [String]
    public var rows: [[String]]
    public var sides: [Side]
    public var unfinished: Bool

    public init(header: [String], rows: [[String]], sides: [Side] = [], unfinished: Bool = false) {
        self.header = header
        self.rows = rows
        self.sides = sides.isEmpty ? header.map { _ in .left } : sides
        self.unfinished = unfinished
    }
}

public enum MarkdownSection: Sendable, Equatable {
    /// Every kind of words in a row, so one selection can run through all of them.
    case prose([ProseLine])
    case code(language: String, text: String, nest: [Nest] = [])
    case table(MarkdownTable, nest: [Nest] = [])
    case picture(caption: String, target: String, nest: [Nest] = [])
    /// A live page an agent made for him to look at.
    case visual(title: String, target: String, nest: [Nest] = [])
    case fold(title: String, open: Bool, sections: [MarkdownSection], nest: [Nest] = [])
}

public extension Array where Element == MarkdownSection {
    /// What a person reads, top to bottom, with what is behind closed folds kept apart.
    func reading() -> (shown: String, folded: String) {
        var shown: [String] = [], folded: [String] = []
        func words(_ text: String, unfinished: Bool = false, breaks: Bool = false) -> String {
            InlineParser.runs(text, unfinished: unfinished, breaks: breaks).map(\.text).joined()
        }
        for section in self {
            switch section {
            case .prose(let lines):
                for line in lines {
                    switch line.kind {
                    case .divider: break
                    case .item(let marker): shown.append(marker + " " + words(line.text, unfinished: line.unfinished))
                    default: shown.append(words(line.text, unfinished: line.unfinished))
                    }
                }
            case .code(_, let text, _): shown.append(text)
            case .table(let table, _):
                for (index, row) in ([table.header] + table.rows).enumerated() {
                    let unfinished = table.unfinished && index == table.rows.count
                    shown.append(contentsOf: row.map { words($0, unfinished: unfinished, breaks: true) })
                }
            case .picture(let caption, _, _): shown.append(caption)
            case .visual: break
            case .fold(let title, let open, let sections, _):
                shown.append(words(title))
                let inside = sections.reading()
                if open { shown.append(inside.shown) } else { folded.append(inside.shown) }
                folded.append(inside.folded)
            }
        }
        return (shown.joined(separator: "\n"), folded.filter { !$0.isEmpty }.joined(separator: "\n"))
    }
}

// MARK: - Blocks

public enum MarkdownParser: Sendable {
    /// `unfinished` while a reply is still arriving: half-written marks at its end are read as
    /// far as they can be, so he never sees them.
    public static func parse(_ markdown: String, unfinished: Bool = false) -> [MarkdownSection] {
        let text = markdown.utf8.contains(13)
            ? markdown.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            : markdown
        var lines = text.utf8.split(separator: UInt8(ascii: "\n"), omittingEmptySubsequences: false).map { Substring($0) }
        if unfinished, let last = lines.last, isOnlyMarks(last) { lines.removeLast() }
        var reader = BlockReader(lines: lines, unfinished: unfinished)
        var page = Page()
        page.add(reader.read(), in: [])
        page.close()
        if unfinished { markUnfinished(&page.sections) }
        return page.sections
    }

    /// A last line such as `-`, `##` or `**` is about to be something else.
    private static func isOnlyMarks(_ line: Substring) -> Bool {
        let marks = trimmed(line).drop { $0 == ">" || $0 == " " }
        return !marks.isEmpty && marks.count <= 6 && marks.allSatisfy { "-*_#`~+=".contains($0) }
    }

    private static func markUnfinished(_ sections: inout [MarkdownSection]) {
        switch sections.popLast() {
        case .prose(var lines):
            if !lines.isEmpty { lines[lines.count - 1].unfinished = true }
            sections.append(.prose(lines))
        case .table(var table, let nest):
            table.unfinished = true
            sections.append(.table(table, nest: nest))
        case .fold(let title, let open, var inside, let nest):
            markUnfinished(&inside)
            sections.append(.fold(title: title, open: open, sections: inside, nest: nest))
        case let other?:
            sections.append(other)
        case nil:
            break
        }
    }
}

private indirect enum Block {
    case heading(Int, String)
    case paragraph(String)
    case divider
    case code(String, String)
    case table(MarkdownTable)
    case picture(String, String)
    case visual(String, String)
    case fold(String, Bool, [Block])
    case quote([Block])
    case list([Item])

    struct Item {
        var number: String?
        var box: Bool?
        var blocks: [Block]
    }
}

/// Lays the blocks out in order, joining every run of words into one stretch of prose.
private struct Page {
    var sections: [MarkdownSection] = []
    private var prose: [ProseLine] = []

    mutating func close() {
        if !prose.isEmpty { sections.append(.prose(prose)) }
        prose = []
    }

    private mutating func place(_ section: MarkdownSection) {
        close()
        sections.append(section)
    }

    mutating func add(_ blocks: [Block], in nest: [Nest]) {
        for block in blocks {
            switch block {
            case .heading(let level, let text): prose.append(ProseLine(.heading(level), text, nest: nest))
            case .paragraph(let text): prose.append(ProseLine(.paragraph, text, nest: nest))
            case .divider: prose.append(ProseLine(.divider, "", nest: nest))
            case .code(let language, let text): place(.code(language: language, text: text, nest: nest))
            case .table(let table): place(.table(table, nest: nest))
            case .picture(let caption, let target): place(.picture(caption: caption, target: target, nest: nest))
            case .visual(let title, let target): place(.visual(title: title, target: target, nest: nest))
            case .quote(let inside): add(inside, in: nest + [.quote])
            case .list(let items): add(items, in: nest)
            case .fold(let title, let open, let inside):
                var page = Page()
                page.add(inside, in: [])
                page.close()
                place(.fold(title: title, open: open, sections: page.sections, nest: nest))
            }
        }
    }

    private mutating func add(_ items: [Block.Item], in nest: [Nest]) {
        let depth = nest.filter { $0 != .quote }.count
        let bullet = depth == 0 ? "•" : depth == 1 ? "◦" : "▪"
        let markers = items.map { item in
            let box = item.box.map { $0 ? "☑" : "☐" }
            return [item.number, box].compactMap { $0 }.joined(separator: " ")
        }.map { $0.isEmpty ? bullet : $0 }
        let inside = nest + [.list(widest: markers.max { $0.count < $1.count } ?? bullet)]
        for (item, marker) in zip(items, markers) {
            var rest = item.blocks[...]
            switch rest.first {
            case .paragraph(let text):
                prose.append(ProseLine(.item(marker), text, nest: inside))
                rest = rest.dropFirst()
            case .heading(_, let text):
                prose.append(ProseLine(.item(marker), text.contains("**") ? text : "**\(text)**", nest: inside))
                rest = rest.dropFirst()
            default:
                prose.append(ProseLine(.item(marker), "", nest: inside))
            }
            add(Array(rest), in: inside)
        }
    }
}

private struct BlockReader {
    let lines: [Substring]
    let unfinished: Bool
    var i = 0

    init(lines: [Substring], unfinished: Bool) {
        self.lines = lines
        self.unfinished = unfinished
    }

    mutating func read() -> [Block] {
        var blocks: [Block] = []
        while i < lines.count {
            if isBlank(lines[i]) { i += 1 } else if let block = next() { blocks.append(block) }
        }
        return blocks
    }

    /// What is inside a quote, a fold or a list item is read the same way.
    private func inside(_ lines: [Substring]) -> [Block] {
        var reader = BlockReader(lines: lines, unfinished: unfinished && i >= self.lines.count)
        return reader.read()
    }

    private mutating func next() -> Block? {
        let line = lines[i], words = trimmed(line)
        switch lead(line) {
        case "`", "~":
            if let fence = Fence(line) { return code(fence) }
        case "<":
            if Fold.opens(words) { return fold(open: words.contains(" open")) }
            if Fold.closes(words) { i += 1; return nil }
        case "!":
            if let (caption, target) = picture(words) {
                i += 1
                return isPage(target) ? .visual(caption, target) : .picture(caption, target)
            }
        case "#":
            if let (level, text) = heading(words) { i += 1; return .heading(level, text) }
        case ">":
            return quote()
        case "-", "*", "_", "+", "0":
            if isDivider(words) { i += 1; return .divider }
            if tableSides(at: i) == nil, Marker(line) != nil { return list() }
        default:
            break
        }
        if let sides = tableSides(at: i) { return table(sides) }
        return paragraph()
    }

    // MARK: Words

    private mutating func paragraph() -> Block {
        var words = [ended(lines[i])]
        i += 1
        while i < lines.count, !isBlank(lines[i]) {
            if lead(lines[i]) == "=", trimmed(lines[i]).count > 2, trimmed(lines[i]).allSatisfy({ $0 == "=" }) {
                i += 1
                return .heading(1, words.joined(separator: "\n"))
            }
            if startsBlock(at: i) { break }
            words.append(ended(lines[i]))
            i += 1
        }
        return .paragraph(words.joined(separator: "\n"))
    }

    /// Two spaces or a backslash at the end of a line mean a new line, which it already is.
    private func ended(_ line: Substring) -> String {
        var words = String(trimmed(line))
        if words.hasSuffix("\\"), !words.hasSuffix("\\\\") { words.removeLast() }
        return words
    }

    private func startsBlock(at index: Int) -> Bool {
        let line = lines[index]
        if tableSides(at: index) != nil { return true }
        switch lead(line) {
        case ">": return true
        case "`", "~": return Fence(line) != nil
        case "#": return heading(trimmed(line)) != nil
        case "!": return picture(trimmed(line)) != nil
        case "<": return Fold.opens(trimmed(line)) || Fold.closes(trimmed(line))
        case "-", "*", "_", "+", "0": if isDivider(trimmed(line)) { return true }
        default: return false
        }
        guard let marker = Marker(line), !isBlank(marker.words) else { return false }
        guard let number = marker.number, number != 1 else { return true }
        // "It was\n2024. Then" is a sentence. "2. Then\n3. Next" is a list.
        for line in lines[(index + 1)...].prefix(12) {
            if isBlank(line) { return false }
            if let next = Marker(line)?.number { return next == number + 1 }
        }
        return false
    }

    private mutating func quote() -> Block {
        var inner: [Substring] = []
        while i < lines.count {
            guard lead(lines[i]) == ">" else { break }
            let rest = unindented(lines[i]).dropFirst()
            inner.append(rest.utf8.first == UInt8(ascii: " ") ? rest.dropFirst() : rest)
            i += 1
        }
        return .quote(inside(inner))
    }

    // MARK: Lists

    private mutating func list() -> Block {
        let first = Marker(lines[i])!
        var items: [Block.Item] = [], given = 0, shown = 0
        while i < lines.count, !isDivider(trimmed(lines[i])), let marker = Marker(lines[i]), marker.isSibling(of: first) {
            var number: String?
            if let n = marker.number {
                // "1. 1. 1." is counted for the writer.
                shown = !items.isEmpty && n == given ? shown + 1 : n
                given = n
                number = "\(shown)\(marker.sign)"
            }
            items.append(Block.Item(number: number, box: marker.box, blocks: inside(item(marker))))
            var j = i
            while j < lines.count, isBlank(lines[j]) { j += 1 }
            guard j < lines.count, let next = Marker(lines[j]), next.isSibling(of: first) else { break }
            i = j
        }
        return .list(items)
    }

    /// The lines that belong to one item, with the item's own indentation taken off.
    private mutating func item(_ marker: Marker) -> [Substring] {
        var body = [marker.words]
        var carriesOn = true // words on the next line would join these
        i += 1
        carriesOn = !takeWhole(from: marker.words, into: &body, marker: marker)
        while i < lines.count {
            let line = lines[i]
            if isBlank(line) {
                var j = i + 1
                while j < lines.count, isBlank(lines[j]) { j += 1 }
                guard j < lines.count, indent(lines[j]) >= marker.indent + 2 else { break }
                body.append(contentsOf: lines[i..<j].map { _ in "" })
                i = j
                carriesOn = false
            } else if indent(line) >= marker.indent + 2 {
                let words = outdent(line, by: marker.content)
                body.append(words)
                i += 1
                carriesOn = !takeWhole(from: words, into: &body, marker: marker)
                    && heading(trimmed(words)) == nil && !trimmed(words).hasPrefix("|")
            } else if carriesOn, !startsBlock(at: i), !(Marker(line).map { $0.follows(marker) } ?? false) {
                body.append(unindented(line))
                i += 1
            } else {
                break
            }
        }
        return body
    }

    /// Code or a fold that opens inside an item stays in it to its end, however it is indented.
    private mutating func takeWhole(from words: Substring, into body: inout [Substring], marker: Marker) -> Bool {
        let end: Int?
        if let fence = Fence(words) {
            end = lines[i...].firstIndex { fence.isClosed(by: $0) }
        } else if Fold.opens(trimmed(words)) {
            end = Fold.end(in: lines, from: i)
        } else {
            return false
        }
        guard let end else { return true }
        body.append(contentsOf: lines[i...end].map { outdent($0, by: marker.content) })
        i = end + 1
        return true
    }

    // MARK: Code, folds and tables

    private mutating func code(_ fence: Fence) -> Block {
        var body: [Substring] = []
        i += 1
        while i < lines.count, !fence.isClosed(by: lines[i]) {
            body.append(outdent(lines[i], by: fence.indent))
            i += 1
        }
        let closed = i < lines.count
        i += 1
        if !closed, unfinished, let last = body.last, !last.isEmpty, trimmed(last).allSatisfy({ $0 == fence.sign }) { body.removeLast() }
        return .code(fence.language, body.joined(separator: "\n"))
    }

    private mutating func fold(open: Bool) -> Block {
        let start = i + 1
        let end = Fold.end(in: lines, from: start) ?? lines.count
        var inner = Array(lines[min(start, lines.count)..<end])
        i = end + 1
        while let first = inner.first, isBlank(first) { inner.removeFirst() }
        var title = ""
        if let first = inner.first, trimmed(first).hasPrefix("<summary>") {
            var said = ""
            while let line = inner.first, !said.contains("</summary>") {
                said += (said.isEmpty ? "" : " ") + trimmed(line)
                inner.removeFirst()
                if isBlank(line) { break }
            }
            title = said.replacingOccurrences(of: "<summary>", with: "")
            if let close = title.range(of: "</") { title = String(title[..<close.lowerBound]) }
        }
        title = title.trimmingCharacters(in: .whitespaces)
        return .fold(title.isEmpty ? "More" : title, open, inside(inner))
    }

    /// The sides its columns lean to, when a table starts here.
    private func tableSides(at index: Int) -> [MarkdownTable.Side]? {
        guard lines[index].utf8.contains(UInt8(ascii: "|")) else { return nil }
        let isRow = lead(lines[index]) == "|"
        guard index + 1 < lines.count else { return unfinished && isRow ? [] : nil }
        let rule = trimmed(lines[index + 1])
        guard rule.allSatisfy({ "|:- \t".contains($0) }) else { return nil }
        if unfinished, isRow, index + 2 == lines.count { return sides(rule) }
        guard rule.contains("-"), rule.contains("|") else { return nil }
        return sides(rule)
    }

    private func sides(_ rule: Substring) -> [MarkdownTable.Side] {
        cells(rule).map { cell in
            guard cell.hasSuffix(":") else { return .left }
            return cell.hasPrefix(":") && cell.count > 1 ? .center : .right
        }
    }

    private mutating func table(_ sides: [MarkdownTable.Side]) -> Block {
        let header = cells(trimmed(lines[i]))
        i += 2
        var rows: [[String]] = []
        while i < lines.count, !isBlank(lines[i]), lines[i].utf8.contains(UInt8(ascii: "|")) {
            var row = cells(trimmed(lines[i]), expecting: header.count)
            if row.count > header.count {
                row = Array(row[..<(header.count - 1)]) + [row[(header.count - 1)...].joined(separator: " | ")]
            }
            while row.count < header.count { row.append("") }
            rows.append(row)
            i += 1
        }
        i = min(i, lines.count)
        let all = (0..<header.count).map { $0 < sides.count ? sides[$0] : .left }
        return .table(MarkdownTable(header: header, rows: rows, sides: all))
    }

    private func cells(_ row: Substring, expecting count: Int = .max) -> [String] {
        let plain = cells(row, code: false)
        guard plain.count > count, row.contains("`") else { return plain }
        // A bar inside code that nobody escaped.
        let whole = cells(row, code: true)
        return whole.count == count ? whole : plain
    }

    private func cells(_ row: Substring, code: Bool) -> [String] {
        var cells: [String] = [], cell = "", escaped = false, inCode = false
        for c in row {
            if escaped {
                // Only `\|` is the table's own. Any other backslash belongs to the words.
                cell += c == "|" ? "|" : "\\\(c)"
                escaped = false
            } else if c == "\\" {
                escaped = true
            } else if c == "|", !inCode {
                cells.append(cell)
                cell = ""
            } else {
                if code, c == "`" { inCode.toggle() }
                cell.append(c)
            }
        }
        if escaped { cell += "\\" }
        cells.append(cell)
        cells = cells.map { $0.trimmingCharacters(in: .whitespaces) }
        if row.hasPrefix("|") { cells.removeFirst() }
        if cells.count > 1, cells.last == "", row.hasSuffix("|") { cells.removeLast() }
        return cells
    }
}

// MARK: - The marks that start a block

// These run on every line each time more of a reply arrives, so they look at bytes, not characters.

private func isGap(_ byte: UInt8) -> Bool { byte == 32 || byte == 9 }

/// The first mark on a line settles most questions about it. Any digit reads as `0`.
private func lead(_ line: Substring) -> Character? {
    line.utf8.first { !isGap($0) }.map { (48...57).contains($0) ? "0" : Character(UnicodeScalar($0)) }
}

private func isBlank(_ line: Substring) -> Bool {
    guard let first = line.utf8.first(where: { !isGap($0) }) else { return true }
    return first >= 128 && line.allSatisfy(\.isWhitespace)
}

private func unindented(_ line: Substring) -> Substring {
    line[(line.utf8.firstIndex { !isGap($0) } ?? line.endIndex)...]
}

private func trimmed(_ line: Substring) -> Substring {
    let words = unindented(line), bytes = words.utf8
    var end = bytes.endIndex
    while end > bytes.startIndex, isGap(bytes[bytes.index(before: end)]) { end = bytes.index(before: end) }
    return words[..<end]
}

private func indent(_ line: Substring) -> Int {
    var columns = 0
    for byte in line.utf8 {
        if byte == 32 { columns += 1 } else if byte == 9 { columns += 4 - columns % 4 } else { break }
    }
    return columns
}

private func outdent(_ line: Substring, by most: Int) -> Substring {
    var columns = 0, at = line.startIndex
    while at < line.endIndex, columns < most {
        if line[at] == " " { columns += 1 } else if line[at] == "\t" { columns += 4 - columns % 4 } else { break }
        at = line.index(after: at)
    }
    return line[at...]
}

private func isDivider(_ words: Substring) -> Bool {
    guard let sign = words.first, "-*_".contains(sign) else { return false }
    var count = 0
    for c in words where c != " " {
        guard c == sign else { return false }
        count += 1
    }
    return count >= 3
}

private func heading(_ words: Substring) -> (Int, String)? {
    guard words.first == "#" else { return nil }
    let level = words.prefix { $0 == "#" }.count
    let rest = words.dropFirst(level)
    guard level <= 6, let gap = rest.first, gap == " " || gap == "\t" else { return nil }
    var text = trimmed(rest)
    if text.last == "#" {
        let open = text.dropLast(text.reversed().prefix { $0 == "#" }.count)
        if open.last?.isWhitespace != false { text = trimmed(open) }
    }
    return text.isEmpty ? nil : (level, String(text))
}

/// `![caption](target)` alone on its line. The caption can hold brackets of its own.
private func picture(_ words: Substring) -> (String, String)? {
    guard words.hasPrefix("!["), words.hasSuffix(")"),
          let middle = words.range(of: "](", options: .backwards) else { return nil }
    let target = words[middle.upperBound...].dropLast()
    guard !target.isEmpty, !target.contains(where: \.isWhitespace) else { return nil }
    let caption = words[words.index(words.startIndex, offsetBy: 2)..<middle.lowerBound]
    return (String(caption), String(target))
}

private func isPage(_ target: String) -> Bool {
    let path = target.prefix { $0 != "?" && $0 != "#" }.lowercased()
    return path.hasSuffix(".html") || path.hasSuffix(".htm")
}

private struct Fence {
    let sign: Character, count: Int, indent: Int, language: String

    init?(_ line: Substring) {
        let words = trimmed(line)
        guard let sign = words.first, sign == "`" || sign == "~" else { return nil }
        let count = words.prefix { $0 == sign }.count
        let info = words.dropFirst(count)
        guard count >= 3, sign == "~" || !info.contains("`") else { return nil }
        self.sign = sign
        self.count = count
        indent = ThinkCore.indent(line)
        language = info.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
    }

    func isClosed(by line: Substring) -> Bool {
        let words = trimmed(line)
        return words.count >= count && words.allSatisfy { $0 == sign }
    }
}

private enum Fold {
    static func opens(_ words: Substring) -> Bool {
        words == "<details>" || (words.hasPrefix("<details ") && words.hasSuffix(">"))
    }

    static func closes(_ words: Substring) -> Bool { words == "</details>" }

    /// Where the fold that opened just before `start` ends.
    static func end(in lines: [Substring], from start: Int) -> Int? {
        var depth = 1, fence: Fence?
        for index in start..<max(start, lines.count) {
            if let open = fence {
                if open.isClosed(by: lines[index]) { fence = nil }
                continue
            }
            let words = trimmed(lines[index])
            if let open = Fence(words) {
                fence = open
            } else if opens(words) {
                depth += 1
            } else if closes(words) {
                depth -= 1
                if depth == 0 { return index }
            }
        }
        return nil
    }
}

/// `- `, `3. ` or `3) `, with or without a box.
private struct Marker {
    let indent: Int
    /// The column its words start at.
    let content: Int
    let number: Int?
    let sign: Character
    let box: Bool?
    let words: Substring

    init?(_ line: Substring) {
        indent = ThinkCore.indent(line)
        let start = unindented(line)
        guard let first = start.first else { return nil }
        var rest: Substring
        if "-*+".contains(first) {
            number = nil
            sign = first
            rest = start.dropFirst()
        } else {
            let digits = start.prefix { ("0"..."9").contains($0) }
            guard (1...9).contains(digits.count), let n = Int(digits) else { return nil }
            rest = start.dropFirst(digits.count)
            guard let dot = rest.first, dot == "." || dot == ")" else { return nil }
            number = n
            sign = dot
            rest = rest.dropFirst()
        }
        guard rest.first == nil || rest.first == " " || rest.first == "\t" else { return nil }
        let gap = ThinkCore.indent(rest)
        content = indent + (start.count - rest.count) + (isBlank(rest) || gap > 4 ? 1 : gap)
        rest = unindented(rest)
        let ticked = ["[ ]": false, "[x]": true, "[X]": true][String(rest.prefix(3))]
        if let ticked, rest.dropFirst(3).first?.isWhitespace ?? true {
            box = ticked
            rest = unindented(rest.dropFirst(3))
        } else {
            box = nil
        }
        words = rest
    }

    func isSibling(of first: Marker) -> Bool {
        (number == nil) == (first.number == nil) && indent < first.indent + 2
    }

    /// The step after this one. "It was\n2024. Then" is still a sentence.
    func follows(_ step: Marker) -> Bool {
        isSibling(of: step) && (number ?? 0) <= (step.number ?? 0) + 1
    }
}

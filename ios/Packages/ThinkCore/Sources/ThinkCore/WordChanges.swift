import Foundation

/// A reading of one immutable message. Offsets always refer to the original,
/// even after several suggestions have been tried in a different order.
public struct WordChanges: Equatable, Sendable {
    public struct Edit: Equatable, Identifiable, Sendable {
        public var id: Int { after.isEmpty ? ~start : start }
        public let start: Int
        public let end: Int
        public let before: String
        public let after: String
        public let notes: [String]
    }

    public let text: String
    public let edits: [Edit]

    public init(_ text: String, feedback: DraftAnalysis?) {
        self.text = text
        let tokens = feedback?.tokens ?? []
        let rewrites = tokens.filter { $0.kind == "rewrite" && $0.replacement != nil }
        let omissions = tokens.filter { $0.kind == "implicit" }
        var edits: [Edit] = []
        guard !rewrites.isEmpty || !omissions.isEmpty else { self.edits = []; return }
        let boundaries = Set(text.indices.map { $0.utf16Offset(in: text) } + [text.utf16.count])
        for token in omissions + rewrites {
            let replacement = token.kind == "rewrite" ? token.replacement ?? "" : ""
            let a = token.start, b = token.end
            guard b > a, boundaries.contains(a), boundaries.contains(b),
                  let range = Range(NSRange(location: a, length: b - a), in: text),
                  !edits.contains(where: { $0.after.isEmpty == replacement.isEmpty && $0.start < b && a < $0.end }) else { continue }
            var notes: [String] = []
            for t in tokens where t.start < b && a < t.end {
                if let note = t.note, !note.isEmpty, !notes.contains(note) { notes.append(note) }
            }
            edits.append(.init(start: a, end: b, before: String(text[range]), after: replacement, notes: notes))
        }
        self.edits = edits.sorted {
            if $0.after.isEmpty != $1.after.isEmpty { return $0.after.isEmpty }
            return $0.start < $1.start
        }
    }

    public func choosing(_ step: Edit, in chosen: Set<Int>) -> Set<Int> {
        var next = chosen
        for edit in edits where step.start < edit.end && edit.start < step.end { next.remove(edit.id) }
        next.insert(step.id)
        return next
    }

    public func next(in chosen: Set<Int>) -> Edit? {
        let i = (edits.lastIndex(where: { chosen.contains($0.id) }) ?? -1) + 1
        return i < edits.count ? edits[i] : nil
    }

    public var combined: Set<Int> {
        edits.reduce(Set<Int>()) { choosing($1, in: $0) }
    }

    public func together(_ chosen: Set<Int>) -> String {
        let raw = text as NSString
        var cursor = 0, result = ""
        for edit in edits.filter({ chosen.contains($0.id) }).sorted(by: { $0.start < $1.start }) {
            guard edit.start >= cursor else { continue }
            result += raw.substring(with: NSRange(location: cursor, length: edit.start - cursor)) + edit.after
            cursor = edit.end
            guard edit.after.isEmpty else { continue }
            let right = cursor < raw.length ? raw.character(at: cursor) : nil
            let left = result.utf16.last
            if right == 32 && (left == nil || left == 32 || left == 10 || left == 13) {
                if !edits.contains(where: { $0.start == cursor && chosen.contains($0.id) }) { cursor += 1 }
            } else if left == 32, right == nil || "\r\n,.!?)".utf16.contains(right ?? 0) {
                result.removeLast()
            }
        }
        return result + raw.substring(from: cursor)
    }
}

import Foundation

/// Offsets are local to one writing surface until the draft travels to the Mac.
public struct WandDraft: Hashable, Sendable {
    public var text: String
    public var spans: [DraftSpan]

    public init(text: String = "", spans: [DraftSpan] = []) {
        self.text = text
        self.spans = spans
    }

    public func editing(_ next: String) -> Self {
        Self(text: next, spans: DraftSpan.editing(spans, from: text, to: next))
    }

    fileprivate func slice(_ range: Range<Int>) -> Self {
        Self(text: (text as NSString).substring(with: NSRange(location: range.lowerBound, length: range.count)),
             spans: spans.compactMap { span in
                 var part = span
                 part.start = max(span.start, range.lowerBound) - range.lowerBound
                 part.end = min(span.end, range.upperBound) - range.lowerBound
                 return part.start < part.end ? part : nil
             })
    }

    fileprivate func appending(_ other: Self, separator: String) -> Self {
        let prefix = text + separator
        let offset = prefix.utf16.count
        return Self(text: prefix + other.text, spans: spans + other.spans.map { span in
            var moved = span
            moved.start += offset
            moved.end += offset
            return moved
        })
    }
}

/// One shared draft, two independently editable parts. Only an opening on its
/// own line divides a draft. A typed aside or an example in code is still text.
public struct TangentDraft: Hashable, Sendable {
    public var spell: WandDraft
    public var rambling: WandDraft

    public init(spell: WandDraft = WandDraft(), rambling: WandDraft = WandDraft()) {
        self.spell = spell
        self.rambling = rambling
    }

    public init(shared: WandDraft) {
        if let parts = Self.split(shared) {
            self = parts
        } else {
            self.init(spell: shared)
        }
    }

    fileprivate static func split(_ draft: WandDraft) -> Self? {
        guard let line = divider(in: draft.text) else { return nil }
        // Remove just the separator. Keep extra blank lines and indentation.
        let head = (draft.text as NSString).substring(to: line.location)
        let end = head.dropLast(head.reversed().prefix(2).prefix(while: \.isNewline).count).utf16.count
        return Self(spell: draft.slice(0..<end), rambling: draft.slice(NSMaxRange(line)..<draft.text.utf16.count))
    }

    /// The actual line in the whole message, before passages are drawn apart.
    public static func divider(in rawText: String) -> NSRange? {
        guard rawText.contains("(") else { return nil }
        let text = rawText as NSString
        var index = 0
        var fence: String?
        while index < text.length {
            let line = text.lineRange(for: NSRange(location: index, length: 0))
            let raw = text.substring(with: line)
            let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            if let marker = fence {
                if value.hasPrefix(marker), value.allSatisfy({ $0 == marker.first }) { fence = nil }
            } else if value.hasPrefix("```") || value.hasPrefix("~~~") {
                fence = String(value.prefix(while: { $0 == value.first }))
            } else if raw.hasPrefix("(") && value == "(" {
                return line
            }
            index = NSMaxRange(line)
        }
        return nil
    }

    /// Pasting a complete cast into the first editor adopts its existing
    /// tangent. Keep any writing already below it and the recordings on both sides.
    public mutating func editSpell(_ text: String) {
        let updated = spell.editing(text)
        // Give a single typed '(' time to become an aside, including at column one.
        if text.hasSuffix("("), text == spell.text + "(" {
            spell = updated
        } else if let pasted = Self.split(updated) {
            spell = pasted.spell
            if !pasted.rambling.text.isEmpty {
                rambling = rambling.text.isEmpty ? pasted.rambling :
                    rambling.appending(pasted.rambling, separator: "\n\n")
            }
        } else {
            spell = updated
        }
    }

    /// Split the inserted passage, not everything after the insertion point.
    /// The caller lets UIKit handle ordinary edits and keeps their undo stack.
    @discardableResult
    public mutating func paste(_ text: String, inRambling: Bool, replacing range: NSRange) -> Int? {
        guard let pasted = Self.split(WandDraft(text: text)) else { return nil }
        let original = inRambling ? rambling : spell
        guard Range(range, in: original.text) != nil else { return nil }
        let replacement: String
        if inRambling {
            replacement = [pasted.spell.text, pasted.rambling.text].filter { !$0.isEmpty }.joined(separator: "\n\n")
        } else {
            replacement = pasted.spell.text
            if !pasted.rambling.text.isEmpty {
                rambling = rambling.appending(pasted.rambling, separator: rambling.text.isEmpty ? "" : "\n\n")
            }
        }
        let changed = original.editing((original.text as NSString).replacingCharacters(in: range, with: replacement))
        if inRambling { rambling = changed } else { spell = changed }
        return range.location + replacement.utf16.count
    }

    /// Unmodified offsets within either field are retained when the other changes.
    public var shared: WandDraft {
        guard !rambling.text.isEmpty else { return spell }
        // A final, freshly typed tangent already supplies the boundary.
        if Self.divider(in: spell.text) != nil {
            return spell.appending(rambling, separator: "\n")
        }
        return spell.appending(rambling, separator: spell.text.isEmpty ? "(\n" : "\n\n(\n")
    }

    public func order(quotes: [QuoteItem]) -> (prompt: String, spans: [DraftSpan], quotes: [QuoteItem]) {
        QuoteComposerFormatter.cast(quotes: quotes, draft: Self(shared: shared))
    }

    public var hasWords: Bool {
        [spell, rambling].contains { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
}

/// Which words the running agent is under. This comes from the run itself
/// and its steers, never from whichever bubble happens to be visible.
public struct RunSpell: Equatable, Sendable {
    public static let escape = "`"
    public let runID: String
    public let castID: String?
    public let engine: String
    public let words: String
    public private(set) var escaped = false

    public init?(runID: String, engine: String, prompt: String?, castID: String?) {
        guard !runID.isEmpty, let prompt,
              let parts = TangentDraft.split(WandDraft(text: prompt)) else { return nil }
        let words = parts.spell.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, words != Self.escape else { return nil }
        self.runID = runID
        self.engine = engine
        self.words = words
        self.castID = castID
    }

    /// The spell in one line, for a title.
    public var ownWords: String { QuoteComposerFormatter.ownWords(words) }

    public func canEscape(activeRun: String?, queue: [QueuedItem]) -> Bool {
        activeRun == runID && !escaped && !queue.contains { $0.prompt == Self.escape }
    }

    public static func steering(_ previous: Self?, runID: String, engine: String, text: String, castID: String?) -> Self? {
        if let next = Self(runID: runID, engine: engine, prompt: text, castID: castID) { return next }
        guard var previous, previous.runID == runID else { return nil }
        if text == escape { previous.escaped = true }
        return previous
    }
}

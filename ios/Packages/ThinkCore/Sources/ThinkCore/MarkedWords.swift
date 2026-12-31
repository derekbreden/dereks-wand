import Foundation

/// An unmodified stretch of a draft or sent message, with the reading that
/// belongs to these exact characters. NSTextView and UITextView both use UTF-16.
public struct MarkedWords: Equatable, Sendable {
    public struct Mark: Equatable, Sendable {
        public let range: NSRange
        public let kind: String
        public let word: String?
        public let note: String?
    }

    public let text: String
    /// In drawing order. The last mark at a point is the most specific reading.
    public let marks: [Mark]

    /// Character offset of the fixed ( relative to this stretch of sent prose.
    /// Negative when a quote between it and the ramble has its own view.
    public let tangent: Int?
    public let hasRamble: Bool

    public init(_ text: String, offset: Int = 0, feedback: DraftAnalysis?, spans: [DraftSpan],
                divider: NSRange? = nil, messageLength: Int = 0) {
        self.text = text
        tangent = divider.map { $0.location - offset }
        hasRamble = divider.map { NSMaxRange($0) < messageLength } ?? false
        let source = text as NSString
        let length = source.length
        var marks: [Mark] = []
        func add(_ start: Int, _ end: Int, _ kind: String, word: String? = nil, note: String? = nil) {
            guard length > 0, offset >= 0, start >= 0, end > start, end > offset, start - offset < length else { return }
            let a = max(0, start - offset), b = min(length, end - offset)
            let range = NSRange(location: a, length: b - a)
            guard !UTF16.isTrailSurrogate(source.character(at: a)),
                  b == length || !UTF16.isTrailSurrogate(source.character(at: b)) else { return }
            marks.append(Mark(range: range, kind: kind, word: word, note: note))
        }
        let tokens = feedback?.tokens ?? []
        let detail = ["implicit", "keep"]
        for token in tokens.sorted(by: { $0.start == $1.start ? $0.end > $1.end : $0.start < $1.start })
            where !detail.contains(token.kind) {
            if token.kind == "rewrite", let wording = token.replacement {
                let reason = (["→ " + wording] + [token.note].compactMap { $0 }).joined(separator: "\n\n")
                add(token.start, token.end, "keep", note: reason)
            } else {
                add(token.start, token.end, token.kind, word: token.word, note: token.note)
            }
        }
        for span in spans where span.origin != .tapped {
            add(span.start, span.end, "voice", note: span.origin == .editedTranscript ? "Dictated and edited." : "Dictated.")
        }
        for token in tokens where detail.contains(token.kind) {
            add(token.start, token.end, token.kind, note: token.note)
        }
        for issue in feedback?.warnings ?? [] {
            add(issue.start, issue.end, "warning", note: [issue.message, issue.fix].compactMap { $0 }.joined(separator: " "))
        }
        self.marks = marks
    }

    /// During a steer, the latest message and the active spell may be different.
    public static func header(in messages: [ChatMessage], spell: RunSpell? = nil) -> Self? {
        guard let message = messages.last(where: { message in
            guard message.role == .user, message.text != RunSpell.escape else { return false }
            if let spell {
                if let id = spell.castID { return message.castID?.lowercased() == id.lowercased() }
                return message.text.hasPrefix(spell.words)
            }
            return !message.attachments.isEmpty || (!message.text.isEmpty && !RoomReconciler.isSyntheticUserMessage(message.text))
        }), message.feedback != nil || !message.spans.isEmpty else { return nil }
        return Self(message.text, feedback: message.feedback, spans: message.spans)
    }

    /// Shorten the styled original. Searching for the title in the original
    /// could pick identical words in a quotation instead of his answer.
    public func preview(_ shown: String, drawn: NSAttributedString) -> NSAttributedString {
        let plain = NSAttributedString(string: shown)
        guard drawn.string == text else { return plain }
        if shown == text { return drawn }
        let parts = TangentDraft(shared: WandDraft(text: text))
        let tail = parts.rambling.text
        let terms = try? NSRegularExpression(pattern: #"\S+"#)
        for (section, offset) in [(parts.spell.text, 0), (tail, text.utf16.count - tail.utf16.count)] {
            if section.isEmpty { continue }
            if section == shown {
                return drawn.attributedSubstring(from: NSRange(location: offset, length: section.utf16.count))
            }
            let output = NSMutableAttributedString(string: "")
            for part in QuoteComposerFormatter.passages(section, offset: offset) {
                guard case .prose(let words) = part.segment else { continue }
                let range = NSRange(location: part.start, length: words.utf16.count)
                terms?.enumerateMatches(in: text, range: range) { match, _, _ in
                    guard let match else { return }
                    if output.length > 0 { output.append(NSAttributedString(string: " ")) }
                    output.append(drawn.attributedSubstring(from: match.range))
                }
            }
            if output.string == shown { return output }
            if output.length > 0 { break }
        }
        return plain
    }

    public func marks(at offset: Int) -> [Mark] {
        marks.reversed().filter { NSLocationInRange(offset, $0.range) }
    }

    public func excerpt(_ mark: Mark) -> String {
        (text as NSString).substring(with: mark.range)
    }

    public struct Reading: Identifiable, Equatable, Sendable {
        public let id: Int
        public let passage: String
        public let notes: [String]
    }

    /// Open the definition that went with the order if it has since changed.
    /// Looking at an old message never creates a new definition.
    public func reading(at offset: Int, readings: [BookReading], book: [Charm]) -> Reading? {
        let hits = marks(at: offset)
        guard let first = hits.first else { return nil }
        var notes: [String] = []
        for mark in hits {
            let note: String?
            if let explanation = mark.note, !explanation.isEmpty {
                note = explanation
            } else if let word = mark.word {
                note = readings.first { $0.word == word }?.definition ?? book.first { $0.word == word }?.definition
                    ?? "“\(word)” has no definition in your Book yet."
            } else {
                switch mark.kind {
                case "boundary": note = "Careful spelling ends here."
                case "aside": note = "This goes with the words beside it for this request."
                case "persistent": note = "You only want to say this once."
                case "implicit": note = "I could read this from context."
                case "keep": note = "These words make a difference."
                case "operator":
                    let text = excerpt(mark)
                    if text.hasPrefix("!!") { note = "This is required." }
                    else if text.hasPrefix("~~") { note = "Crossed out and left visible." }
                    else if text.hasPrefix("<<") { note = "This labels the preceding words." }
                    else if text == "*" { note = "A correction." }
                    else { note = "Emphasis." }
                default: note = nil
                }
            }
            if let note, !notes.contains(note) { notes.append(note) }
        }
        return notes.isEmpty ? nil : Reading(id: first.range.location, passage: excerpt(first), notes: notes)
    }
}

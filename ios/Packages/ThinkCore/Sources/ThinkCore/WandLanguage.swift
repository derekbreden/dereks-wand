import Foundation

/// Half-open UTF-16 ranges, shared with UITextView and the web editor. Gaps are tapped.
public struct DraftSpan: Codable, Hashable, Sendable {
    public enum Origin: String, Codable, Sendable {
        case tapped, transcribed
        case editedTranscript = "edited_transcript"
    }

    public var start: Int
    public var end: Int
    public var origin: Origin
    public var asrRaw: String?
    public var audioClipId: String?

    public init(start: Int, end: Int, origin: Origin, asrRaw: String? = nil, audioClipId: String? = nil) {
        self.start = start
        self.end = end
        self.origin = origin
        self.asrRaw = asrRaw
        self.audioClipId = audioClipId
    }

    public static func dictating(prefix: String, spans: [DraftSpan], spoken: String,
                                 clipId: String?) -> (text: String, spans: [DraftSpan]) {
        let transcript = spoken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !transcript.isEmpty else { return (prefix, spans) }
        let before = prefix + (prefix.last?.isWhitespace == false ? " " : "")
        let full = before + transcript
        let voice = DraftSpan(start: before.utf16.count, end: full.utf16.count,
                              origin: .transcribed, asrRaw: transcript, audioClipId: clipId)
        return (full, spans + [voice])
    }

    /// Keep the original words and clip attached through a keyboard correction. Text added
    /// immediately outside a recording belongs to the typist, even if the two touch.
    public static func editing(_ spans: [DraftSpan], from old: String, to new: String) -> [DraftSpan] {
        guard !spans.isEmpty, old != new else { return spans }
        let prefix = old.commonPrefix(with: new, options: .literal)
        let a = Array(old.utf16)
        let b = Array(new.utf16)
        let start = prefix.utf16.count
        var end = a.count
        let shift = b.count - a.count
        while end > start, end + shift > start, a[end - 1] == b[end + shift - 1] { end -= 1 }
        if end < a.count && UTF16.isTrailSurrogate(a[end]) { end += 1 }
        return spans.compactMap { original in
            guard original.start >= 0, original.start < original.end, original.end <= a.count,
                  original.origin != .tapped else { return nil }
            var span = original
            if span.end <= start { return span }
            if span.start >= end {
                span.start += shift
                span.end += shift
            } else {
                if span.asrRaw == nil {
                    span.asrRaw = (old as NSString).substring(with: NSRange(location: span.start, length: span.end - span.start))
                }
                // A replacement across more than one clip belongs to the first one only.
                if span.start < start || span.start == start && end < span.end {
                    span.end = max(end, span.end) + shift
                } else if span.start == start && span.end == end {
                    span.end += shift
                } else {
                    span.start = end + shift
                    span.end += shift
                }
                guard span.start < span.end else { return nil }
                span.origin = .editedTranscript
            }
            return span
        }
    }
}

public struct ReturnSpell: Equatable, Sendable {
    public let spell: String
    public let notes: String

    /// Read an unpaired opening on its own line or before a note. Ignore paired asides,
    /// persistent parentheses, block quotes, and code samples illustrating the syntax.
    public init?(_ text: String) {
        guard text.contains("(") else { return nil }
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var fence: String?
        for (index, line) in lines.enumerated() {
            let stripped = line.trimmingCharacters(in: .whitespaces)
            if let marker = fence {
                if stripped.hasPrefix(marker) { fence = nil }
                continue
            }
            if stripped.hasPrefix("```") || stripped.hasPrefix("~~~") {
                fence = String(stripped.prefix(3))
                continue
            }
            guard index > 0, line.hasPrefix("("), !line.hasPrefix("((") else { continue }
            if stripped != "(" {
                var depth = 1
                for character in line.dropFirst() {
                    if character == "(" { depth += 1 }
                    if character == ")" { depth -= 1 }
                    if depth == 0 { break }
                }
                if depth == 0 { continue }
            }
            let head = lines.prefix(index).joined(separator: "\n").trimmingCharacters(in: .newlines)
            guard !head.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            spell = head
            notes = ([String(line.dropFirst())] + lines.dropFirst(index + 1)).joined(separator: "\n")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return
        }
        return nil
    }

    public func spoken(expanded: Bool = false) -> String {
        spell.replacingOccurrences(of: #"([a-zA-Z])\(\((er|est)\)\)(?!\w)"#, with: "$1$2", options: .regularExpression)
            .replacingOccurrences(of: #"\bIm a\b"#, with: expanded ? "I am a" : "I'm a", options: .regularExpression)
            .replacingOccurrences(of: #"\[([^\]]+)\]\([^)]+\)"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"\[\[|\]\]|!!|~~|\*+|`+"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\(+|\)+|<<|\n+"#, with: ", ", options: .regularExpression)
    }
}

public struct Charm: Decodable, Equatable, Sendable, Identifiable {
    public var word: String
    public var definition: String
    public var context: String?
    public var open: String?
    public var provisional: Bool?
    public var version: String?
    public var book: String?
    public var author: String?
    public var createdAt: Double?
    public var origin: String?
    public var id: String { word }
}

public struct DraftAnalysis: Codable, Hashable, Sendable {
    public struct Token: Codable, Hashable, Sendable {
        public var start: Int
        public var end: Int
        public var kind: String
        public var word: String?
        public var note: String?
        public var replacement: String?
    }
    public struct Warning: Codable, Hashable, Sendable {
        public var start: Int
        public var end: Int
        public var code: String
        public var message: String
        public var fix: String?
    }
    public var readings: [BookReading]?
    public var tokens: [Token] = []
    public var warnings: [Warning] = []
    public init() {}
}

public struct BookReading: Codable, Hashable, Sendable {
    public var word: String
    public var definition: String
}

public struct QuoteHistory: Decodable, Sendable {
    public var quote: QuoteItem
    public var engine: String?
    public var sessionId: String?
    public var createdAt: Double?
    public var status: String?
    public var result: String?
}

import Foundation

public struct QuoteItem: Identifiable, Codable, Sendable, Hashable {
    public let id: UUID
    public var excerpt: String
    public var sourceMessageID: String?
    public var sourceRole: MessageRole
    /// Keep both editors alive while typing. Join only at the draft / tray boundary,
    /// so a newly typed "(" still has time to become an aside.
    public var reply: TangentDraft
    public var replyText: String { reply.shared.text }
    public var createdAt: Date
    public var sourceEngine: String?
    public var sourceSessionID: String?
    public var author: String?
    public var spans: [DraftSpan] { reply.shared.spans }

    public init(
        id: UUID = UUID(),
        excerpt: String,
        sourceMessageID: String? = nil,
        sourceRole: MessageRole = .assistant,
        replyText: String = "",
        createdAt: Date = Date(),
        sourceEngine: String? = nil,
        sourceSessionID: String? = nil,
        author: String? = nil,
        spans: [DraftSpan] = []
    ) {
        self.id = id
        self.excerpt = excerpt
        self.sourceMessageID = sourceMessageID
        self.sourceRole = sourceRole
        self.reply = TangentDraft(shared: WandDraft(text: replyText, spans: spans))
        self.createdAt = createdAt
        self.sourceEngine = sourceEngine
        self.sourceSessionID = sourceSessionID
        self.author = author
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(UUID.self, forKey: .id)
        excerpt = try c.decode(String.self, forKey: .excerpt)
        sourceMessageID = try c.decodeIfPresent(String.self, forKey: .sourceMessageID)
        sourceRole = try c.decodeIfPresent(MessageRole.self, forKey: .sourceRole) ?? .assistant
        let replyText = try c.decodeIfPresent(String.self, forKey: .replyText) ?? ""
        sourceEngine = try c.decodeIfPresent(String.self, forKey: .sourceEngine)
        sourceSessionID = try c.decodeIfPresent(String.self, forKey: .sourceSessionID)
        author = try c.decodeIfPresent(String.self, forKey: .author)
        let spans = try c.decodeIfPresent([DraftSpan].self, forKey: .spans) ?? []
        reply = TangentDraft(shared: WandDraft(text: replyText, spans: spans))
        let stamp = try c.decodeIfPresent(Double.self, forKey: .createdAt) ?? 0
        // Think used JSONEncoder's Date default in UserDefaults. The shared wire uses Unix ms.
        createdAt = stamp > 100_000_000_000
            ? Date(timeIntervalSince1970: stamp / 1000)
            : Date(timeIntervalSinceReferenceDate: stamp)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(excerpt, forKey: .excerpt)
        try c.encodeIfPresent(sourceMessageID, forKey: .sourceMessageID)
        try c.encode(sourceRole, forKey: .sourceRole)
        let shared = reply.shared
        try c.encode(shared.text, forKey: .replyText)
        try c.encode(createdAt.timeIntervalSince1970 * 1000, forKey: .createdAt)
        try c.encodeIfPresent(sourceEngine, forKey: .sourceEngine)
        try c.encodeIfPresent(sourceSessionID, forKey: .sourceSessionID)
        try c.encodeIfPresent(author, forKey: .author)
        try c.encode(shared.spans, forKey: .spans)
    }

    private enum CodingKeys: String, CodingKey {
        case id, excerpt, sourceMessageID, sourceRole, replyText, createdAt, sourceEngine, sourceSessionID, author, spans
    }

    public func anotherOrder(includingReply: Bool = false) -> QuoteItem {
        QuoteItem(excerpt: excerpt, sourceMessageID: sourceMessageID, sourceRole: sourceRole,
                  replyText: includingReply ? replyText : "", sourceEngine: sourceEngine,
                  sourceSessionID: sourceSessionID, author: author, spans: includingReply ? spans : [])
    }

    /// Trims outer whitespace and excessive blank lines while preserving internal
    /// paragraphs, line breaks, and nested bullet indentation.
    public var cleanExcerpt: String {
        let normalized = excerpt
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")

        var lines = normalized.components(separatedBy: "\n").map { line -> String in
            // Trim trailing spaces/tabs only
            var end = line.endIndex
            while end > line.startIndex {
                let prev = line.index(before: end)
                let ch = line[prev]
                if ch == " " || ch == "\t" {
                    end = prev
                } else {
                    break
                }
            }
            return String(line[..<end])
        }

        // Drop leading and trailing blank lines
        while let first = lines.first, first.trimmingCharacters(in: .whitespaces).isEmpty {
            lines.removeFirst()
        }
        while let last = lines.last, last.trimmingCharacters(in: .whitespaces).isEmpty {
            lines.removeLast()
        }

        guard !lines.isEmpty else { return "" }

        // Dedent common leading whitespace across all non-empty lines
        let commonIndent = lines
            .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
            .map { line -> Int in
                var count = 0
                for ch in line {
                    if ch == " " || ch == "\t" {
                        count += 1
                    } else {
                        break
                    }
                }
                return count
            }
            .min() ?? 0

        if commonIndent > 0 {
            lines = lines.map { line in
                if line.trimmingCharacters(in: .whitespaces).isEmpty {
                    return ""
                }
                return String(line.dropFirst(min(commonIndent, line.count)))
            }
        }

        // Trim any stray leading spaces on the very first line (e.g., mid-sentence selection)
        lines[0] = lines[0].replacingOccurrences(of: #"^[ \t]+"#, with: "", options: .regularExpression)

        // Collapse 2+ consecutive blank lines into a single blank line
        var collapsed: [String] = []
        collapsed.reserveCapacity(lines.count)
        var previousBlank = false
        for line in lines {
            let isBlank = line.trimmingCharacters(in: .whitespaces).isEmpty
            if isBlank {
                if !previousBlank {
                    collapsed.append("")
                }
                previousBlank = true
            } else {
                collapsed.append(line)
                previousBlank = false
            }
        }

        return collapsed.joined(separator: "\n")
    }

    /// Single-line crisp preview capped at 110 characters.
    public var previewLine: String {
        let singleLine = cleanExcerpt
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)

        let maxChars = 110
        guard singleLine.count > maxChars else { return singleLine }
        let prefix = String(singleLine.prefix(maxChars - 1)).trimmingCharacters(in: .whitespaces)
        return prefix + "…"
    }
}

public enum QuoteComposerFormatter: Sendable {
    public enum UserMessageSegment: Sendable, Equatable {
        case quote(String)
        case prose(String)
    }

    /// Composes a clean Markdown prompt from one or more quotes (with optional per-quote replies)
    /// and an optional general note at the bottom.
    public static func composePrompt(quotes: [QuoteItem], generalNote: String) -> String {
        composeOrder(quotes: quotes, generalNote: generalNote, spans: []).prompt
    }

    public static func composeOrder(quotes: [QuoteItem], generalNote: String,
                                    spans: [DraftSpan]) -> (prompt: String, spans: [DraftSpan]) {
        let note = TangentDraft(shared: WandDraft(text: generalNote, spans: spans))
        let order = cast(quotes: quotes, draft: note, alwaysDivide: false)
        return (order.prompt, order.spans)
    }

    /// A bare quote is an order. A quote answered only below the line belongs
    /// down there with its reply. Emit each excerpt once and number the sources
    /// in the order the reader encounters them, even for identical excerpts.
    static func cast(quotes: [QuoteItem], draft: TangentDraft, alwaysDivide: Bool = true)
        -> (prompt: String, spans: [DraftSpan], quotes: [QuoteItem]) {
        var prompt = ""
        var offsets: [DraftSpan] = []
        var delivered: [QuoteItem] = []
        var below: [(quote: QuoteItem, words: WandDraft, number: Int?)] = []
        let cards = quotes.filter { !$0.cleanExcerpt.isEmpty }
        let whitespace = CharacterSet.whitespacesAndNewlines

        func append(_ raw: String, _ source: [DraftSpan] = [], separator: String = "\n\n") {
            let text = raw.trimmingCharacters(in: whitespace)
            guard !text.isEmpty else { return }
            if !prompt.isEmpty { prompt += separator }
            let start = prompt.utf16.count
            let shift = start - (raw as NSString).range(of: text).location
            for var span in source {
                span.start = max(start, span.start + shift)
                span.end = min(start + text.utf16.count, span.end + shift)
                if span.start < span.end { offsets.append(span) }
            }
            prompt += text
        }

        func excerpt(_ item: QuoteItem, separator: String = "\n\n") {
            delivered.append(item)
            append(formatBlockquote(item.author == nil ? item.cleanExcerpt : item.excerpt), separator: separator)
        }

        for item in cards {
            let reply = TangentDraft(shared: item.reply.shared)
            let ramble = !reply.rambling.text.trimmingCharacters(in: whitespace).isEmpty
            let onlyRamble = ramble && reply.spell.text.trimmingCharacters(in: whitespace).isEmpty
            if !onlyRamble {
                excerpt(item)
                append(reply.spell.text, reply.spell.spans)
            }
            if ramble {
                below.append((item, reply.rambling, onlyRamble ? nil : delivered.count))
            }
        }
        append(draft.spell.text, draft.spell.spans)
        if alwaysDivide || !below.isEmpty || !draft.rambling.text.isEmpty { append("(") }
        var gap = "\n"
        for (item, words, number) in below {
            if let number {
                // A second blockquote would ask for a second order. Only label
                // a continuation when there are other words it could refer to.
                if cards.count > 1 || !draft.spell.text.trimmingCharacters(in: whitespace).isEmpty {
                    append("↳ Quote \(number)", separator: gap)
                    gap = "\n"
                }
            } else {
                excerpt(item, separator: gap)
                gap = "\n\n"
            }
            append(words.text, words.spans, separator: gap)
            gap = "\n\n"
        }
        append(draft.rambling.text, draft.rambling.spans, separator: gap)
        return (prompt, offsets, delivered)
    }

    /// Determines whether the composer has enough user intent to send.
    /// Any non-empty staged quote is itself a valid bare order ("submit as quoted").
    public static func canSend(quotes: [QuoteItem], generalNote: String, readyAttachmentCount: Int) -> Bool {
        if readyAttachmentCount > 0 { return true }
        if !generalNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
        return quotes.contains { !$0.cleanExcerpt.isEmpty }
    }

    /// Keep the source offset of every answer. The same words can occur in a
    /// quote, the answer and another answer, with feedback on just one of them.
    public struct Passage: Equatable, Sendable {
        public let segment: UserMessageSegment
        public let start: Int
    }

    public static func passages(_ raw: String, offset: Int = 0) -> [Passage] {
        let source = raw as NSString
        let prefix = source.range(of: #"^@\[Quote\]\s*"#, options: .regularExpression)
        var i = prefix.location == NSNotFound ? 0 : NSMaxRange(prefix)
        var prose: NSRange?
        var quoted: [String] = []
        var quoteStart = 0
        var passages: [Passage] = []
        var fence: String?

        func flushProse() {
            guard let range = prose else { return }
            passages.append(Passage(segment: .prose(source.substring(with: range)), start: offset + range.location))
            prose = nil
        }
        func flushQuote() {
            guard !quoted.isEmpty else { return }
            let words = quoted.joined(separator: "\n").trimmingCharacters(in: .newlines)
            if !words.isEmpty { passages.append(Passage(segment: .quote(words), start: offset + quoteStart)) }
            quoted.removeAll(keepingCapacity: true)
        }
        while i < source.length {
            var next = 0, end = 0
            source.getLineStart(nil, end: &next, contentsEnd: &end, for: NSRange(location: i, length: 0))
            let range = NSRange(location: i, length: end - i)
            let line = dropLeadingSpaces(source.substring(with: range))
            if fence == nil && (line == ">" || line.hasPrefix("> ") || line.hasPrefix(">\t")) {
                flushProse()
                if quoted.isEmpty { quoteStart = i }
                quoted.append(String(line.dropFirst(line.hasPrefix("> ") ? 2 : 1)))
            } else {
                flushQuote()
                if let marker = fence {
                    if line.hasPrefix(marker), line.dropFirst(marker.count).allSatisfy({ $0 == marker.first || $0.isWhitespace }) {
                        fence = nil
                    }
                } else if line.hasPrefix("```") || line.hasPrefix("~~~") {
                    fence = String(line.prefix(while: { $0 == line.first }))
                }
                // The bubble supplies the space on either side of a quote.
                // Inside prose leave even repeated or indented blank lines alone.
                if !line.isEmpty {
                    let start = prose?.location ?? i
                    prose = NSRange(location: start, length: end - start)
                }
            }
            i = next
        }
        flushProse()
        flushQuote()
        return passages
    }

    public static func parseStructuredUserMessage(_ raw: String) -> [UserMessageSegment] {
        passages(raw).map(\.segment)
    }

    /// What he said, in one line for a title. His answers come before the lines he was answering,
    /// and his spell comes before the rambling under it.
    public static func ownWords(_ raw: String) -> String {
        let draft = TangentDraft(shared: WandDraft(text: raw))
        let parts = [draft.spell.text, draft.rambling.text].map(parseStructuredUserMessage)
        for part in parts {
            let said = part.compactMap { if case .prose(let words) = $0 { words } else { nil } }
            if !said.isEmpty { return RoomReconciler.normalizePromptForComparison(said.joined(separator: " ")) }
        }
        guard case .quote(let words)? = parts.joined().first else { return "" }
        return "“\(RoomReconciler.normalizePromptForComparison(words))”"
    }

    /// Extracts the server origin URL and one-time pairing token from a scanned QR code URL
    /// (e.g. `https://wand.example.com/pair#<token>`) or a pasted raw token.
    public static func extractPairToken(from rawInput: String) -> (serverURL: URL?, token: String)? {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        // URL format: https://host[:port]/pair#<token> (or query fallback ?token=<token>)
        if trimmed.contains("://"), let components = URLComponents(string: trimmed) {
            guard let scheme = components.scheme?.lowercased(),
                  scheme == "https" || scheme == "http",
                  let host = components.host, !host.isEmpty else {
                return nil
            }

            let rawToken: String?
            if let fragment = components.fragment?.trimmingCharacters(in: .whitespacesAndNewlines), !fragment.isEmpty {
                rawToken = fragment
            } else if let queryToken = components.queryItems?.first(where: { $0.name == "token" })?.value?
                .trimmingCharacters(in: .whitespacesAndNewlines), !queryToken.isEmpty {
                rawToken = queryToken
            } else {
                rawToken = nil
            }

            guard let token = rawToken,
                  token.count >= 8,
                  isValidTokenCharacters(token) else {
                return nil
            }

            var originComponents = URLComponents()
            originComponents.scheme = scheme
            originComponents.host = host.lowercased()
            originComponents.port = components.port
            guard let originURL = originComponents.url else { return nil }

            return (serverURL: originURL, token: token)
        }

        // Bare token pasted directly without URL
        if trimmed.count >= 16, isValidTokenCharacters(trimmed) {
            return (serverURL: nil, token: trimmed)
        }

        return nil
    }

    private static func formatBlockquote(_ excerpt: String) -> String {
        excerpt
            .components(separatedBy: "\n")
            .map { line in
                line.isEmpty ? ">" : "> \(line)"
            }
            .joined(separator: "\n")
    }

    private static func dropLeadingSpaces(_ line: String) -> String {
        var idx = line.startIndex
        while idx < line.endIndex && (line[idx] == " " || line[idx] == "\t") {
            idx = line.index(after: idx)
        }
        return String(line[idx...])
    }

    private static func isValidTokenCharacters(_ token: String) -> Bool {
        token.unicodeScalars.allSatisfy { scalar in
            let v = scalar.value
            return (v >= 0x30 && v <= 0x39) // 0-9
                || (v >= 0x41 && v <= 0x5A) // A-Z
                || (v >= 0x61 && v <= 0x7A) // a-z
                || v == 0x2D // -
                || v == 0x5F // _
        }
    }
}

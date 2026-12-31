import Foundation

extension ToolEvent {
    /// One step in a line. A name that is already a sentence stands alone.
    public var words: String {
        let detail = (detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return detail.isEmpty ? name : "\(name): \(detail)"
    }

    public var isUnderway: Bool { state != "done" && state != "error" }
}

/// The closed row above a reply: what was done before its words.
public struct ActivitySummary: Sendable, Equatable {
    public let words: String
    /// The one live dot sits here until the reply has words of its own.
    public let isLive: Bool
    /// False when opening it would only say the same thing again.
    public let opens: Bool

    /// Nothing at all when nothing was done.
    public init?(_ message: ChatMessage) {
        let thought = message.thinking.contains { !$0.isWhitespace }
        guard thought || !message.tools.isEmpty else { return nil }

        isLive = message.status == .streaming && !message.hasWords
        if isLive {
            words = message.liveWords
            opens = thought || message.tools.count > 1
            return
        }

        var names: [(name: String, times: Int)] = []
        for tool in message.tools {
            if let index = names.firstIndex(where: { $0.name == tool.name }) { names[index].times += 1 }
            else { names.append((tool.name, 1)) }
        }
        var parts = names.map { $0.times > 1 ? "\($0.name) ×\($0.times)" : $0.name }
        if message.tools.count == 1 { parts = [message.tools[0].words] }
        if thought {
            // Codex heads each thought with a few bold words.
            if parts.isEmpty, let heading = Self.lastHeading(message.thinking) { parts = [heading] }
            parts.insert("Thinking", at: 0)
        }
        words = parts.joined(separator: " · ")
        opens = thought || message.tools.count > 1 || words.count > 64
    }

    private static func lastHeading(_ thinking: String) -> String? {
        for line in thinking.split(whereSeparator: \.isNewline).reversed() {
            let line = line.trimmingCharacters(in: .whitespaces)
            guard line.count > 4, line.count < 70, line.hasPrefix("**"), line.hasSuffix("**") else { continue }
            let heading = line.dropFirst(2).dropLast(2)
            if !heading.contains("**") { return String(heading) }
        }
        return nil
    }
}

extension ChatMessage {
    public var hasWords: Bool {
        text.contains { !$0.isWhitespace } || lanes?.values.contains { !$0.isEmpty } == true
    }

    /// What is happening right now. Shown once: in the activity row until the reply has words,
    /// then under them.
    public var liveWords: String {
        if !statusText.isEmpty { return statusText }
        if let step = tools.last, !hasWords || step.isUnderway { return step.words }
        if hasWords { return "Writing…" }
        return thinking.isEmpty ? "Working…" : "Thinking…"
    }

    /// Why this reply ended before its end. An older Mac says only that it did.
    public var ending: String? {
        guard status == .stopped else { return nil }
        return note ?? "This was stopped before it finished."
    }
}

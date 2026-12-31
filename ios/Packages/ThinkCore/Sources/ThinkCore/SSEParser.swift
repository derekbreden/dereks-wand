import Foundation

public struct SSEFrame: Sendable, Equatable {
    public let id: Int?
    public let event: String
    public let data: String

    public init(id: Int? = nil, event: String = "message", data: String) {
        self.id = id
        self.event = event
        self.data = data
    }
}

public struct SSEParser: Sendable {
    private var byteBuffer = Data()
    private var currentId: Int?
    private var currentEvent: String?
    private var dataLines: [String] = []

    public private(set) var lastEventId: Int?

    public init() {}

    /// Feeds an arbitrary chunk of raw UTF-8 SSE bytes, returning zero or more complete frames.
    /// Safe across arbitrary network chunk boundaries including split multi-byte UTF-8 sequences.
    public mutating func feed(_ chunk: Data) -> [SSEFrame] {
        guard !chunk.isEmpty else { return [] }
        byteBuffer.append(chunk)

        var frames: [SSEFrame] = []
        var searchStart = byteBuffer.startIndex

        while let newlineIndex = byteBuffer[searchStart...].firstIndex(of: 0x0A) {
            var lineEnd = newlineIndex
            if lineEnd > searchStart && byteBuffer[byteBuffer.index(before: lineEnd)] == 0x0D {
                lineEnd = byteBuffer.index(before: lineEnd)
            }
            let lineData = byteBuffer[searchStart..<lineEnd]
            let line = String(decoding: lineData, as: UTF8.self)
            if let frame = feedLine(line) {
                frames.append(frame)
            }
            searchStart = byteBuffer.index(after: newlineIndex)
        }

        if searchStart > byteBuffer.startIndex {
            byteBuffer.removeSubrange(byteBuffer.startIndex..<searchStart)
        }

        return frames
    }

    /// Feeds a single line (without trailing `\n`). Returns a completed `SSEFrame` on a blank
    /// delimiter line if data was accumulated.
    public mutating func feedLine(_ rawLine: String) -> SSEFrame? {
        let line = rawLine.hasSuffix("\r") ? String(rawLine.dropLast()) : rawLine

        if line.isEmpty {
            return dispatchCurrentFrame()
        }

        // Comment line (e.g. `: ping`, `: connected`)
        if line.hasPrefix(":") {
            return nil
        }

        let field: String
        let value: String
        if let colonIndex = line.firstIndex(of: ":") {
            field = String(line[..<colonIndex])
            let afterColon = line.index(after: colonIndex)
            if afterColon < line.endIndex && line[afterColon] == " " {
                value = String(line[line.index(after: afterColon)...])
            } else {
                value = String(line[afterColon...])
            }
        } else {
            field = line
            value = ""
        }

        switch field {
        case "id":
            let trimmed = value.trimmingCharacters(in: .whitespaces)
            if let parsed = Int(trimmed) {
                currentId = parsed
                lastEventId = parsed
            }
        case "event":
            currentEvent = value
        case "data":
            dataLines.append(value)
        case "retry":
            break
        default:
            break
        }

        return nil
    }

    /// Flushes any buffered trailing line / frame when the underlying stream ends cleanly.
    public mutating func finish() -> SSEFrame? {
        if !byteBuffer.isEmpty {
            var lineEnd = byteBuffer.endIndex
            if lineEnd > byteBuffer.startIndex && byteBuffer[byteBuffer.index(before: lineEnd)] == 0x0D {
                lineEnd = byteBuffer.index(before: lineEnd)
            }
            let trailingLine = String(decoding: byteBuffer[byteBuffer.startIndex..<lineEnd], as: UTF8.self)
            byteBuffer.removeAll(keepingCapacity: false)
            if let frame = feedLine(trailingLine) {
                return frame
            }
        }
        return dispatchCurrentFrame()
    }

    private mutating func dispatchCurrentFrame() -> SSEFrame? {
        defer {
            currentId = nil
            currentEvent = nil
            dataLines.removeAll(keepingCapacity: true)
        }
        guard !dataLines.isEmpty else { return nil }
        let eventName = (currentEvent?.isEmpty == false) ? currentEvent! : "message"
        return SSEFrame(
            id: currentId,
            event: eventName,
            data: dataLines.joined(separator: "\n")
        )
    }
}

public struct RunStreamEvent: Sendable, Equatable {
    public let seq: Int
    public let type: String
    public let sessionId: String?
    public let engine: String?
    public let text: String?
    public let delta: String?
    public let lane: String?
    public let statusText: String?
    public let tool: ToolEvent?
    public let attachments: [AttachmentItem]?
    public let queue: [QueuedItem]?
    public let nextRunId: String?
    public let prompt: String?
    public let castID: String?
    public let spans: [DraftSpan]
    public let quotes: [QuoteItem]
    public let readings: [BookReading]
    public let feedback: DraftAnalysis?
    public let stopped: Bool
    public let error: String?
    public let ts: String?
    /// Who stopped this run before its end, already in plain words.
    public let note: String?

    public init(
        seq: Int = 0,
        type: String,
        sessionId: String? = nil,
        engine: String? = nil,
        text: String? = nil,
        delta: String? = nil,
        lane: String? = nil,
        statusText: String? = nil,
        tool: ToolEvent? = nil,
        attachments: [AttachmentItem]? = nil,
        queue: [QueuedItem]? = nil,
        nextRunId: String? = nil,
        prompt: String? = nil,
        castID: String? = nil,
        spans: [DraftSpan] = [],
        quotes: [QuoteItem] = [],
        readings: [BookReading] = [],
        feedback: DraftAnalysis? = nil,
        stopped: Bool = false,
        error: String? = nil,
        ts: String? = nil,
        note: String? = nil
    ) {
        self.seq = seq
        self.type = type
        self.sessionId = sessionId
        self.engine = engine
        self.text = text
        self.delta = delta
        self.lane = lane
        self.statusText = statusText
        self.tool = tool
        self.attachments = attachments
        self.queue = queue
        self.nextRunId = nextRunId
        self.prompt = prompt
        self.castID = castID
        self.spans = spans
        self.quotes = quotes
        self.readings = readings
        self.feedback = feedback
        self.stopped = stopped
        self.error = error
        self.ts = ts
        self.note = note
    }

    public static func parse(frame: SSEFrame) -> RunStreamEvent {
        let dataBytes = Data(frame.data.utf8)
        guard let payload = try? JSONDecoder().decode(RawStreamPayload.self, from: dataBytes) else {
            return RunStreamEvent(
                seq: frame.id ?? 0,
                type: frame.event,
                text: frame.data.isEmpty ? nil : frame.data
            )
        }

        let effectiveType: String
        if frame.event == "message", let jsonType = payload.type, !jsonType.isEmpty {
            effectiveType = jsonType
        } else {
            effectiveType = frame.event
        }

        let seq = frame.id ?? payload.seq ?? 0

        let resolvedLane: String? = {
            if let lane = payload.lane, !lane.isEmpty { return lane }
            if let provider = payload.provider, !provider.isEmpty { return provider }
            if payload.parallel == true, let model = payload.model, !model.isEmpty { return model }
            return nil
        }()

        let resolvedStatusText: String? = {
            if let st = payload.statusText, !st.isEmpty { return st }
            if effectiveType == "status" {
                return payload.text ?? payload.message
            }
            return nil
        }()

        let resolvedTool: ToolEvent? = {
            if case let .event(nested)? = payload.tool {
                return nested
            }
            guard effectiveType == "tool" else { return nil }
            let toolName: String
            if let name = payload.name, !name.isEmpty {
                toolName = name
            } else if case let .name(name)? = payload.tool, !name.isEmpty {
                toolName = name
            } else {
                toolName = "tool"
            }
            let detail = extractDetailString(payload.detail)
                ?? extractDetailString(payload.summary)
                ?? extractDetailString(payload.input)
            return ToolEvent(
                id: payload.id,
                name: toolName,
                detail: detail,
                state: payload.state
            )
        }()

        let resolvedError: String? = {
            if let err = payload.error, !err.isEmpty { return err }
            if effectiveType == "error", let msg = payload.message, !msg.isEmpty { return msg }
            return nil
        }()

        return RunStreamEvent(
            seq: seq,
            type: effectiveType,
            sessionId: payload.sessionId,
            engine: payload.engine,
            text: payload.text,
            delta: payload.delta,
            lane: resolvedLane,
            statusText: resolvedStatusText,
            tool: resolvedTool,
            attachments: payload.attachments,
            queue: payload.queue,
            nextRunId: payload.nextRunId,
            prompt: payload.prompt,
            castID: payload.castID,
            spans: payload.spans ?? [],
            quotes: payload.quotes ?? [],
            readings: payload.readings ?? [],
            feedback: payload.feedback,
            stopped: payload.stopped ?? false,
            error: resolvedError,
            ts: payload.ts,
            note: payload.note.flatMap { $0.isEmpty ? nil : $0 }
        )
    }

    private static func extractDetailString(_ value: JSONValue?) -> String? {
        guard let value else { return nil }
        switch value {
        case .string(let s):
            return s.isEmpty ? nil : s
        case .object(let dict):
            return ToolEvent.extractDetail(from: dict)
        case .number(let n):
            return String(n)
        case .bool(let b):
            return String(b)
        case .array(let arr):
            guard !arr.isEmpty,
                  let data = try? JSONEncoder().encode(arr),
                  let s = String(data: data, encoding: .utf8) else { return nil }
            return s
        case .null:
            return nil
        }
    }
}

private enum ToolFieldValue: Decodable {
    case event(ToolEvent)
    case name(String)

    init(from decoder: Decoder) throws {
        if let single = try? decoder.singleValueContainer(),
           let str = try? single.decode(String.self) {
            self = .name(str)
            return
        }
        self = .event(try ToolEvent(from: decoder))
    }
}

private struct RawStreamPayload: Decodable {
    var seq: Int?
    var type: String?
    var sessionId: String?
    var engine: String?
    var text: String?
    var delta: String?
    var message: String?
    var statusText: String?
    var lane: String?
    var provider: String?
    var parallel: Bool?
    var model: String?
    var id: String?
    var name: String?
    var tool: ToolFieldValue?
    var detail: JSONValue?
    var summary: JSONValue?
    var input: JSONValue?
    var state: String?
    var attachments: [AttachmentItem]?
    var queue: [QueuedItem]?
    var nextRunId: String?
    var prompt: String?
    var castID: String?
    var spans: [DraftSpan]?
    var quotes: [QuoteItem]?
    var readings: [BookReading]?
    var feedback: DraftAnalysis?
    var stopped: Bool?
    var error: String?
    var ts: String?
    var note: String?
}

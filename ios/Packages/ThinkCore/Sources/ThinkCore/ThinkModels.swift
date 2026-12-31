import Foundation

// MARK: - Mode

public enum ThinkMode: String, Codable, Sendable, Equatable, Hashable, CaseIterable, Identifiable {
    case think
    case build
    case raw

    public var id: String { rawValue }

    public var displayLabel: String {
        switch self {
        case .think: return "Chat"
        case .build: return "Code"
        case .raw: return "Raw"
        }
    }
}

// MARK: - Health & Presets

public struct HealthResponse: Codable, Sendable, Equatable {
    public var ok: Bool
    public var buildHash: String?
    public var uptimeSec: Int?
    public var publicUrl: String?

    public init(
        ok: Bool = true,
        buildHash: String? = nil,
        uptimeSec: Int? = nil,
        publicUrl: String? = nil
    ) {
        self.ok = ok
        self.buildHash = buildHash
        self.uptimeSec = uptimeSec
        self.publicUrl = publicUrl
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.buildHash = try c.decodeIfPresent(String.self, forKey: .buildHash)
        self.uptimeSec = try c.decodeIfPresent(Int.self, forKey: .uptimeSec)
        self.publicUrl = try c.decodeIfPresent(String.self, forKey: .publicUrl)
    }
}

public struct ModePreset: Codable, Sendable, Equatable, Hashable {
    public var id: String?
    public var label: String?
    public var engines: [String]?
    public var defaultEngine: String?
    public var badge: String?
    public var hint: String?
    public var summary: String?

    public init(
        id: String? = nil,
        label: String? = nil,
        engines: [String]? = nil,
        defaultEngine: String? = nil,
        badge: String? = nil,
        hint: String? = nil,
        summary: String? = nil
    ) {
        self.id = id
        self.label = label
        self.engines = engines
        self.defaultEngine = defaultEngine
        self.badge = badge
        self.hint = hint
        self.summary = summary
    }
}

// MARK: - Folders & Preferences

public struct RawOptions: Codable, Sendable, Equatable, Hashable {
    public var includeContext: Bool
    public var parallel: Bool

    public init(includeContext: Bool = false, parallel: Bool = false) {
        self.includeContext = includeContext
        self.parallel = parallel
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.includeContext = try c.decodeIfPresent(Bool.self, forKey: .includeContext) ?? false
        self.parallel = try c.decodeIfPresent(Bool.self, forKey: .parallel) ?? false
    }
}

public struct FolderPrefs: Codable, Sendable, Equatable, Hashable {
    public var lastFolder: String?
    public var mode: String?
    public var engine: String?
    public var model: String?
    public var effort: String?
    public var rawOptions: RawOptions?

    public init(
        lastFolder: String? = nil,
        mode: String? = nil,
        engine: String? = nil,
        model: String? = nil,
        effort: String? = nil,
        rawOptions: RawOptions? = nil
    ) {
        self.lastFolder = lastFolder
        self.mode = mode
        self.engine = engine
        self.model = model
        self.effort = effort
        self.rawOptions = rawOptions
    }
}

public typealias GlobalPrefs = FolderPrefs

public struct GlobalPrefsResponse: Codable, Sendable, Equatable {
    public var ok: Bool
    public var prefs: GlobalPrefs?

    public init(ok: Bool = true, prefs: GlobalPrefs? = nil) {
        self.ok = ok
        self.prefs = prefs
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.prefs = try c.decodeIfPresent(GlobalPrefs.self, forKey: .prefs)
    }
}

public struct FolderItem: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var name: String
    public var path: String
    public var isRoot: Bool
    public var defaultMode: String?
    public var label: String?
    public var prefs: FolderPrefs?

    public var id: String { name }
    public var displayName: String { isRoot ? "All ~/Developer" : name }
    public var shortName: String { isRoot ? "Developer" : name }

    /// What to call the folder a room works in. The apps make one for a chat that has none, and its name is a machine's.
    public static func name(of path: String) -> String {
        if path.range(of: #"/scratch-workspaces/|/Documents/Codex/\d{4}-\d\d-\d\d/"#, options: .regularExpression) != nil { return "No folder" }
        let last = (path as NSString).lastPathComponent
        return last.isEmpty ? "Developer" : last
    }

    public init(
        name: String,
        path: String,
        isRoot: Bool = false,
        defaultMode: String? = nil,
        label: String? = nil,
        prefs: FolderPrefs? = nil
    ) {
        self.name = name
        self.path = path
        self.isRoot = isRoot
        self.defaultMode = defaultMode
        self.label = label
        self.prefs = prefs
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        self.path = try c.decodeIfPresent(String.self, forKey: .path) ?? ""
        self.isRoot = try c.decodeIfPresent(Bool.self, forKey: .isRoot) ?? false
        self.defaultMode = try c.decodeIfPresent(String.self, forKey: .defaultMode)
        self.label = try c.decodeIfPresent(String.self, forKey: .label)
        self.prefs = try c.decodeIfPresent(FolderPrefs.self, forKey: .prefs)
    }
}

public struct FolderPrefsResponse: Codable, Sendable, Equatable {
    public var ok: Bool
    public var folder: FolderItem?
    public var prefs: FolderPrefs?

    public init(ok: Bool = true, folder: FolderItem? = nil, prefs: FolderPrefs? = nil) {
        self.ok = ok
        self.folder = folder
        self.prefs = prefs
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.folder = try c.decodeIfPresent(FolderItem.self, forKey: .folder)
        self.prefs = try c.decodeIfPresent(FolderPrefs.self, forKey: .prefs)
    }
}

// MARK: - Engines & Models

public struct ModelInfo: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String
    public var label: String?
    public var efforts: [String]?
    public var defaultEffort: String?
    public var isDefault: Bool?

    enum CodingKeys: String, CodingKey {
        case id
        case label
        case efforts
        case defaultEffort
        case isDefault = "default"
    }

    public init(
        id: String,
        label: String? = nil,
        efforts: [String]? = nil,
        defaultEffort: String? = nil,
        isDefault: Bool? = nil
    ) {
        self.id = id
        self.label = label
        self.efforts = efforts
        self.defaultEffort = defaultEffort
        self.isDefault = isDefault
    }

    public static func pickDefaultEffort(efforts: [String]?, modelId: String = "") -> String? {
        let list = (efforts ?? [])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }
        guard !list.isEmpty else { return nil }

        let excluded: Set<String> = ["ultra", "persistent"]
        let lowerId = modelId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if !lowerId.isEmpty,
           let suffixMatch = list.first(where: { !excluded.contains($0) && lowerId.hasSuffix("-\($0)") }) {
            return suffixMatch
        }

        let priority = ["max", "xhigh", "high", "medium", "low"]
        for candidate in priority where list.contains(candidate) {
            return candidate
        }

        if let fallback = list.last(where: { !excluded.contains($0) }) {
            return fallback
        }
        return list.first
    }

    public var resolvedDefaultEffort: String? {
        let list = efforts ?? []
        if let explicit = defaultEffort?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           !explicit.isEmpty,
           (list.isEmpty || list.contains(explicit)) {
            return explicit
        }
        return Self.pickDefaultEffort(efforts: list, modelId: id)
    }

    public var shortLabel: String {
        let raw = (label?.isEmpty == false ? label! : id).trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = raw.lowercased()
        if lower.contains("neon") { return "Neon" }
        if lower.contains("carbon") { return "Carbon" }
        if lower.contains("hydrogen") { return "Hydrogen" }
        if lower.contains("helium") { return "Helium" }
        if lower.contains("orchestrator") { return "Orch" }
        if lower.contains("opus") { return "Opus" }
        if lower.contains("sonnet") { return "Sonnet" }
        if lower.contains("haiku") { return "Haiku" }
        if raw.range(of: #"gpt-?5\.?4"#, options: [.regularExpression, .caseInsensitive]) != nil {
            return "5.4"
        }
        let stripped = raw
            .replacingOccurrences(of: #"\s*\([^)]*\)\s*"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return String(stripped.prefix(14))
    }
}

public struct EngineInfo: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String
    public var label: String?
    public var ok: Bool
    public var authMode: String?
    public var detail: String?
    public var models: [ModelInfo]

    public init(
        id: String,
        label: String? = nil,
        ok: Bool = false,
        authMode: String? = nil,
        detail: String? = nil,
        models: [ModelInfo] = []
    ) {
        self.id = id
        self.label = label
        self.ok = ok
        self.authMode = authMode
        self.detail = detail
        self.models = models
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        self.label = try c.decodeIfPresent(String.self, forKey: .label)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.authMode = try c.decodeIfPresent(String.self, forKey: .authMode)
        self.detail = try c.decodeIfPresent(String.self, forKey: .detail)
        self.models = try c.decodeIfPresent([ModelInfo].self, forKey: .models) ?? []
    }

    public var shortLabel: String {
        switch id.lowercased() {
        case "antigravity": return "Agy"
        case "claude": return "Claude"
        case "codex": return "Codex"
        case "raw": return "Raw"
        default: return label?.isEmpty == false ? label! : id
        }
    }

    public var shortAuthBadge: String {
        guard ok else { return "Unavailable" }
        switch authMode {
        case "google-oauth": return "Google OAuth"
        case "chatgpt": return "ChatGPT"
        case "api-fallback": return "API key"
        case "oauth", "claude-oauth": return "Claude OAuth"
        case "lockbox-api": return "Lockbox API"
        case let value? where !value.isEmpty: return value
        default: return "Ready"
        }
    }
}

// MARK: - Attachments & Tools

public struct AttachmentItem: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var mimeType: String
    public var size: Int
    public var isImage: Bool
    public var url: String?

    public init(
        id: String,
        name: String,
        mimeType: String,
        size: Int,
        isImage: Bool,
        url: String? = nil
    ) {
        self.id = id
        self.name = name
        self.mimeType = mimeType
        self.size = size
        self.isImage = isImage
        self.url = url
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        self.name = try c.decodeIfPresent(String.self, forKey: .name) ?? "attachment"
        self.mimeType = try c.decodeIfPresent(String.self, forKey: .mimeType) ?? "application/octet-stream"
        self.size = try c.decodeIfPresent(Int.self, forKey: .size) ?? 0
        self.isImage = try c.decodeIfPresent(Bool.self, forKey: .isImage) ?? false
        self.url = try c.decodeIfPresent(String.self, forKey: .url)
    }

    public var formattedSize: String {
        let n = max(0, size)
        if n < 1024 { return "\(n) B" }
        if n < 1024 * 1024 {
            let kb = Double(n) / 1024.0
            return kb.truncatingRemainder(dividingBy: 1) < 0.05
                ? "\(Int(kb.rounded())) KB"
                : String(format: "%.1f KB", kb)
        }
        let mb = Double(n) / (1024.0 * 1024.0)
        return mb.truncatingRemainder(dividingBy: 1) < 0.05
            ? "\(Int(mb.rounded())) MB"
            : String(format: "%.1f MB", mb)
    }
}

public struct AttachmentUploadResponse: Codable, Sendable, Equatable {
    public var ok: Bool
    public var attachment: AttachmentItem?
    public var error: String?

    public init(ok: Bool = true, attachment: AttachmentItem? = nil, error: String? = nil) {
        self.ok = ok
        self.attachment = attachment
        self.error = error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.attachment = try c.decodeIfPresent(AttachmentItem.self, forKey: .attachment)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
    }
}

public struct ToolEvent: Codable, Sendable, Equatable, Hashable {
    public var id: String?
    public var name: String
    public var detail: String?
    public var state: String?

    enum CodingKeys: String, CodingKey {
        case id
        case name
        case tool
        case detail
        case summary
        case input
        case state
    }

    public init(
        id: String? = nil,
        name: String,
        detail: String? = nil,
        state: String? = nil
    ) {
        self.id = id
        self.name = name
        self.detail = detail
        self.state = state
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decodeIfPresent(String.self, forKey: .id)
        let decodedName = try c.decodeIfPresent(String.self, forKey: .name)
            ?? c.decodeIfPresent(String.self, forKey: .tool)
        self.name = decodedName ?? "tool"
        self.state = try c.decodeIfPresent(String.self, forKey: .state)

        if let strDetail = try? c.decodeIfPresent(String.self, forKey: .detail), !strDetail.isEmpty {
            self.detail = strDetail
        } else if let strSummary = try? c.decodeIfPresent(String.self, forKey: .summary), !strSummary.isEmpty {
            self.detail = strSummary
        } else if let strInput = try? c.decodeIfPresent(String.self, forKey: .input), !strInput.isEmpty {
            self.detail = strInput
        } else if let obj = (try? c.decodeIfPresent([String: JSONValue].self, forKey: .detail))
            ?? (try? c.decodeIfPresent([String: JSONValue].self, forKey: .input)) {
            self.detail = Self.extractDetail(from: obj)
        } else {
            self.detail = nil
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(id, forKey: .id)
        try c.encode(name, forKey: .name)
        try c.encodeIfPresent(detail, forKey: .detail)
        try c.encodeIfPresent(state, forKey: .state)
    }

    static func extractDetail(from dict: [String: JSONValue]) -> String? {
        for key in ["path", "query", "command", "file", "pattern", "url"] {
            if case let .string(val)? = dict[key], !val.isEmpty {
                return val
            }
        }
        guard !dict.isEmpty else { return nil }
        if let data = try? JSONEncoder().encode(dict),
           let str = String(data: data, encoding: .utf8) {
            return str
        }
        return nil
    }
}

/// Lightweight Sendable JSON value used internally for resilient decoding of untyped tool details.
enum JSONValue: Codable, Sendable, Equatable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? container.decode(Double.self) {
            self = .number(n)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let arr = try? container.decode([JSONValue].self) {
            self = .array(arr)
        } else if let obj = try? container.decode([String: JSONValue].self) {
            self = .object(obj)
        } else {
            self = .null
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let s): try container.encode(s)
        case .number(let n): try container.encode(n)
        case .bool(let b): try container.encode(b)
        case .object(let o): try container.encode(o)
        case .array(let a): try container.encode(a)
        case .null: try container.encodeNil()
        }
    }
}

// MARK: - Runs, Queue & Drafts

public struct QueuedItem: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String
    public var prompt: String
    public var castID: String?
    public var spans: [DraftSpan]
    public var quotes: [QuoteItem]
    public var readings: [BookReading]
    public var feedback: DraftAnalysis?
    public var attachments: [AttachmentItem]
    public var queuedAt: String?

    public init(
        id: String,
        prompt: String,
        castID: String? = nil,
        spans: [DraftSpan] = [],
        quotes: [QuoteItem] = [],
        readings: [BookReading] = [],
        feedback: DraftAnalysis? = nil,
        attachments: [AttachmentItem] = [],
        queuedAt: String? = nil
    ) {
        self.id = id
        self.prompt = prompt
        self.castID = castID
        self.spans = spans
        self.quotes = quotes
        self.readings = readings
        self.feedback = feedback
        self.attachments = attachments
        self.queuedAt = queuedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        self.prompt = try c.decodeIfPresent(String.self, forKey: .prompt) ?? ""
        self.castID = try c.decodeIfPresent(String.self, forKey: .castID)
        self.spans = try c.decodeIfPresent([DraftSpan].self, forKey: .spans) ?? []
        self.quotes = try c.decodeIfPresent([QuoteItem].self, forKey: .quotes) ?? []
        self.readings = try c.decodeIfPresent([BookReading].self, forKey: .readings) ?? []
        self.feedback = try c.decodeIfPresent(DraftAnalysis.self, forKey: .feedback)
        self.attachments = try c.decodeIfPresent([AttachmentItem].self, forKey: .attachments) ?? []
        self.queuedAt = try c.decodeIfPresent(String.self, forKey: .queuedAt)
    }
}

public struct ActiveRunSummary: Codable, Sendable, Equatable, Identifiable {
    public var runId: String
    public var sessionId: String?
    public var engine: String
    public var cwd: String?
    public var mode: String?
    public var model: String?
    public var effort: String?
    public var status: String
    public var startedAt: String?
    public var updatedAt: String?
    public var promptPreview: String?
    public var prompt: String?
    public var castID: String?
    public var spans: [DraftSpan]
    public var quotes: [QuoteItem]
    public var readings: [BookReading]
    public var feedback: DraftAnalysis?
    public var attachments: [AttachmentItem]?
    public var eventCount: Int?
    public var lastSeq: Int?
    public var nextRunId: String?
    public var canSteer: Bool?
    public var queue: [QueuedItem]?
    /// Who stopped this run before its end, already in plain words.
    public var note: String?

    public var id: String { runId }

    public init(
        runId: String,
        sessionId: String? = nil,
        engine: String,
        cwd: String? = nil,
        mode: String? = nil,
        model: String? = nil,
        effort: String? = nil,
        status: String = "running",
        startedAt: String? = nil,
        updatedAt: String? = nil,
        promptPreview: String? = nil,
        prompt: String? = nil,
        castID: String? = nil,
        spans: [DraftSpan] = [],
        quotes: [QuoteItem] = [],
        readings: [BookReading] = [],
        feedback: DraftAnalysis? = nil,
        attachments: [AttachmentItem]? = nil,
        eventCount: Int? = nil,
        lastSeq: Int? = nil,
        nextRunId: String? = nil,
        canSteer: Bool? = nil,
        queue: [QueuedItem]? = nil,
        note: String? = nil
    ) {
        self.runId = runId
        self.sessionId = sessionId
        self.engine = engine
        self.cwd = cwd
        self.mode = mode
        self.model = model
        self.effort = effort
        self.status = status
        self.startedAt = startedAt
        self.updatedAt = updatedAt
        self.promptPreview = promptPreview
        self.prompt = prompt
        self.castID = castID
        self.spans = spans
        self.quotes = quotes
        self.readings = readings
        self.feedback = feedback
        self.attachments = attachments
        self.eventCount = eventCount
        self.lastSeq = lastSeq
        self.nextRunId = nextRunId
        self.canSteer = canSteer
        self.queue = queue
        self.note = note
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.runId = try c.decodeIfPresent(String.self, forKey: .runId) ?? ""
        self.sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
        self.engine = try c.decodeIfPresent(String.self, forKey: .engine) ?? ""
        self.cwd = try c.decodeIfPresent(String.self, forKey: .cwd)
        self.mode = try c.decodeIfPresent(String.self, forKey: .mode)
        self.model = try c.decodeIfPresent(String.self, forKey: .model)
        self.effort = try c.decodeIfPresent(String.self, forKey: .effort)
        self.status = try c.decodeIfPresent(String.self, forKey: .status) ?? "running"
        self.startedAt = try c.decodeIfPresent(String.self, forKey: .startedAt)
        self.updatedAt = try c.decodeIfPresent(String.self, forKey: .updatedAt)
        self.promptPreview = try c.decodeIfPresent(String.self, forKey: .promptPreview)
        self.prompt = try c.decodeIfPresent(String.self, forKey: .prompt)
        self.castID = try c.decodeIfPresent(String.self, forKey: .castID)
        self.spans = try c.decodeIfPresent([DraftSpan].self, forKey: .spans) ?? []
        self.quotes = try c.decodeIfPresent([QuoteItem].self, forKey: .quotes) ?? []
        self.readings = try c.decodeIfPresent([BookReading].self, forKey: .readings) ?? []
        self.feedback = try c.decodeIfPresent(DraftAnalysis.self, forKey: .feedback)
        self.attachments = try c.decodeIfPresent([AttachmentItem].self, forKey: .attachments)
        self.eventCount = try c.decodeIfPresent(Int.self, forKey: .eventCount)
        self.lastSeq = try c.decodeIfPresent(Int.self, forKey: .lastSeq)
        self.nextRunId = try c.decodeIfPresent(String.self, forKey: .nextRunId)
        self.canSteer = try c.decodeIfPresent(Bool.self, forKey: .canSteer)
        self.queue = try c.decodeIfPresent([QueuedItem].self, forKey: .queue)
        self.note = try c.decodeIfPresent(String.self, forKey: .note)
    }
}

/// The version in the editor at Cast, independent of the room the order will open.
public struct DraftRevision: Codable, Sendable, Equatable {
    public let key: String
    public let updatedAt: Double

    public init(key: String, updatedAt: Double) {
        self.key = key
        self.updatedAt = updatedAt
    }
}

public struct DraftRecord: Codable, Sendable, Equatable {
    /// The folder is where a new conversation will run. It can have several unsent drafts.
    public static func newKey(folder: String?) -> String {
        "new:\(UUID().uuidString):\(folder ?? "default")"
    }

    /// Keep opening drafts saved before each New spell had an ID. A path can contain colons.
    public static func startingPath(for key: String) -> String? {
        guard key.hasPrefix("new:") else { return nil }
        var rest = key.dropFirst(4)
        if let colon = rest.firstIndex(of: ":"), UUID(uuidString: String(rest[..<colon])) != nil {
            rest = rest[rest.index(after: colon)...]
        }
        return rest == "default" || rest.hasPrefix("/") ? String(rest) : nil
    }

    public var text: String
    public var attachments: [AttachmentItem]
    public var updatedAt: Double
    public var spans: [DraftSpan]
    public var quotes: [QuoteItem]

    public init(text: String = "", attachments: [AttachmentItem] = [], updatedAt: Double = 0,
                spans: [DraftSpan] = [], quotes: [QuoteItem] = []) {
        self.text = text
        self.attachments = attachments
        self.updatedAt = updatedAt
        self.spans = spans
        self.quotes = quotes
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        self.attachments = try c.decodeIfPresent([AttachmentItem].self, forKey: .attachments) ?? []
        self.spans = try c.decodeIfPresent([DraftSpan].self, forKey: .spans) ?? []
        self.quotes = try c.decodeIfPresent([QuoteItem].self, forKey: .quotes) ?? []
        self.updatedAt = try c.decodeIfPresent(Double.self, forKey: .updatedAt) ?? 0
    }
}

public struct DraftsResponse: Codable, Sendable, Equatable {
    public var draftVersion: String?
    public var drafts: [String: DraftRecord]
    public var deletedDrafts: [String: Double] = [:]

    public init(drafts: [String: DraftRecord] = [:]) {
        self.drafts = drafts
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.draftVersion = try c.decodeIfPresent(String.self, forKey: .draftVersion)
        self.deletedDrafts = try c.decodeIfPresent([String: Double].self, forKey: .deletedDrafts) ?? [:]
        self.drafts = try c.decodeIfPresent([String: DraftRecord].self, forKey: .drafts) ?? [:]
    }
}

// MARK: - Auth & Devices

public struct PairedDevice: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var userAgent: String?
    public var createdAt: String?
    public var lastSeenAt: String?

    public init(
        id: String,
        name: String,
        userAgent: String? = nil,
        createdAt: String? = nil,
        lastSeenAt: String? = nil
    ) {
        self.id = id
        self.name = name
        self.userAgent = userAgent
        self.createdAt = createdAt
        self.lastSeenAt = lastSeenAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        self.name = try c.decodeIfPresent(String.self, forKey: .name) ?? "Paired Device"
        self.userAgent = try c.decodeIfPresent(String.self, forKey: .userAgent)
        self.createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt)
        self.lastSeenAt = try c.decodeIfPresent(String.self, forKey: .lastSeenAt)
    }
}

public struct AuthInfo: Codable, Sendable, Equatable {
    public var isLocal: Bool
    public var device: PairedDevice?

    public init(isLocal: Bool = false, device: PairedDevice? = nil) {
        self.isLocal = isLocal
        self.device = device
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.isLocal = try c.decodeIfPresent(Bool.self, forKey: .isLocal) ?? false
        self.device = try c.decodeIfPresent(PairedDevice.self, forKey: .device)
    }
}

public struct BootstrapResponse: Codable, Sendable, Equatable {
    public var presets: [String: ModePreset]
    public var folders: [FolderItem]
    public var prefs: GlobalPrefs?
    public var engines: [EngineInfo]
    public var activeRuns: [ActiveRunSummary]
    public var drafts: [String: DraftRecord]
    public var deletedDrafts: [String: Double] = [:]
    public var archivedCount: Int
    public var publicUrl: String?
    public var auth: AuthInfo

    public init(
        presets: [String: ModePreset] = [:],
        folders: [FolderItem] = [],
        prefs: GlobalPrefs? = nil,
        engines: [EngineInfo] = [],
        activeRuns: [ActiveRunSummary] = [],
        drafts: [String: DraftRecord] = [:],
        archivedCount: Int = 0,
        publicUrl: String? = nil,
        auth: AuthInfo = AuthInfo()
    ) {
        self.presets = presets
        self.folders = folders
        self.prefs = prefs
        self.engines = engines
        self.activeRuns = activeRuns
        self.drafts = drafts
        self.archivedCount = archivedCount
        self.publicUrl = publicUrl
        self.auth = auth
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.presets = try c.decodeIfPresent([String: ModePreset].self, forKey: .presets) ?? [:]
        self.folders = try c.decodeIfPresent([FolderItem].self, forKey: .folders) ?? []
        self.prefs = try c.decodeIfPresent(GlobalPrefs.self, forKey: .prefs)
        self.engines = try c.decodeIfPresent([EngineInfo].self, forKey: .engines) ?? []
        self.activeRuns = try c.decodeIfPresent([ActiveRunSummary].self, forKey: .activeRuns) ?? []
        self.deletedDrafts = try c.decodeIfPresent([String: Double].self, forKey: .deletedDrafts) ?? [:]
        self.drafts = try c.decodeIfPresent([String: DraftRecord].self, forKey: .drafts) ?? [:]
        self.archivedCount = try c.decodeIfPresent(Int.self, forKey: .archivedCount) ?? 0
        self.publicUrl = try c.decodeIfPresent(String.self, forKey: .publicUrl)
        self.auth = try c.decodeIfPresent(AuthInfo.self, forKey: .auth) ?? AuthInfo()
    }
}

// MARK: - Sessions & Chat Messages

public struct SessionSummary: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String
    public var engine: String
    public var title: String?
    public var cwd: String?
    public var updatedAt: String?
    public var mode: String?
    public var running: Bool?
    /// Its first order never reached the agent.
    public var failedStart: Bool?
    /// It holds answers, and his last order never reached the agent.
    public var undelivered: Bool?
    /// His last order there broke off before its answer.
    public var unfinished: Bool?
    public var runId: String?
    public var sourceApp: String?
    public var writable: Bool?

    public var compositeKey: String { "\(engine):\(id)" }

    public var isDesktopMirror: Bool {
        engine == "antigravity" && sourceApp == "antigravity-desktop"
    }

    public init(
        id: String,
        engine: String,
        title: String? = nil,
        cwd: String? = nil,
        updatedAt: String? = nil,
        mode: String? = nil,
        running: Bool? = nil,
        runId: String? = nil,
        sourceApp: String? = nil,
        writable: Bool? = nil
    ) {
        self.id = id
        self.engine = engine
        self.title = title
        self.cwd = cwd
        self.updatedAt = updatedAt
        self.mode = mode
        self.running = running
        self.runId = runId
        self.sourceApp = sourceApp
        self.writable = writable
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        self.engine = try c.decodeIfPresent(String.self, forKey: .engine) ?? ""
        self.title = try c.decodeIfPresent(String.self, forKey: .title)
        self.cwd = try c.decodeIfPresent(String.self, forKey: .cwd)
        self.updatedAt = try c.decodeIfPresent(String.self, forKey: .updatedAt)
        self.mode = try c.decodeIfPresent(String.self, forKey: .mode)
        self.running = try c.decodeIfPresent(Bool.self, forKey: .running)
        self.failedStart = try c.decodeIfPresent(Bool.self, forKey: .failedStart)
        self.undelivered = try c.decodeIfPresent(Bool.self, forKey: .undelivered)
        self.unfinished = try c.decodeIfPresent(Bool.self, forKey: .unfinished)
        self.runId = try c.decodeIfPresent(String.self, forKey: .runId)
        self.sourceApp = try c.decodeIfPresent(String.self, forKey: .sourceApp)
        self.writable = try c.decodeIfPresent(Bool.self, forKey: .writable)
    }
}

extension SessionSummary {
    /// Two rooms can begin with the same words. The title stays his. Its app, in the line
    /// below, is lit to tell them apart.
    public func hasTwin(in rooms: [SessionSummary]) -> Bool {
        title?.isEmpty == false && rooms.contains { $0.title == title && $0.compositeKey != compositeKey }
    }

    /// “6h”, or the exact time when another room of the same app has the same title.
    public func when(among rooms: [SessionSummary], now: Date = Date()) -> String {
        guard rooms.contains(where: { $0.engine == engine && $0.id != id && $0.title == title }),
              title?.isEmpty == false, let date = updatedAt.flatMap(RelativeTimeFormatter.parseISO8601)
        else { return RelativeTimeFormatter.format(updatedAt, relativeTo: now) }
        let clock = Date.FormatStyle.dateTime.hour().minute()
        if Calendar.current.isDate(date, inSameDayAs: now) { return date.formatted(clock) }
        return date.formatted(now.timeIntervalSince(date) < 6 * 86_400
            ? clock.weekday(.abbreviated) : clock.month(.abbreviated).day())
    }
}

public struct SessionsResponse: Codable, Sendable, Equatable {
    public var draftVersion: String?
    public var sessions: [SessionSummary]
    public var activeSessions: [SessionSummary]
    public var archivedCount: Int?

    public init(
        sessions: [SessionSummary] = [],
        activeSessions: [SessionSummary] = [],
        archivedCount: Int? = nil
    ) {
        self.sessions = sessions
        self.activeSessions = activeSessions
        self.archivedCount = archivedCount
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.draftVersion = try c.decodeIfPresent(String.self, forKey: .draftVersion)
        self.sessions = try c.decodeIfPresent([SessionSummary].self, forKey: .sessions) ?? []
        self.activeSessions = try c.decodeIfPresent([SessionSummary].self, forKey: .activeSessions) ?? []
        self.archivedCount = try c.decodeIfPresent(Int.self, forKey: .archivedCount)
    }
}

public struct ChatMessageDTO: Codable, Sendable, Equatable {
    public var role: String
    public var text: String?
    public var thinking: String?
    public var tools: [ToolEvent]?
    public var attachments: [AttachmentItem]?
    public var castID: String?
    public var spans: [DraftSpan]
    public var readings: [BookReading]
    public var feedback: DraftAnalysis?
    public var quotes: [QuoteItem]
    public var ts: String?
    /// A few words of the Mac's own about this message, such as "Model changed to Opus".
    public var badge: String?
    /// Why this reply failed, already in plain words.
    public var error: String?
    /// Who stopped this reply before its end, already in plain words.
    public var note: String?
    /// Said on the way to an answer that comes later.
    public var working: Bool

    public init(
        role: String,
        text: String? = nil,
        thinking: String? = nil,
        tools: [ToolEvent]? = nil,
        attachments: [AttachmentItem]? = nil,
        castID: String? = nil,
        spans: [DraftSpan] = [],
        readings: [BookReading] = [],
        feedback: DraftAnalysis? = nil,
        quotes: [QuoteItem] = [],
        ts: String? = nil,
        badge: String? = nil,
        error: String? = nil,
        note: String? = nil,
        working: Bool = false
    ) {
        self.role = role
        self.text = text
        self.thinking = thinking
        self.tools = tools
        self.attachments = attachments
        self.castID = castID
        self.spans = spans
        self.readings = readings
        self.feedback = feedback
        self.quotes = quotes
        self.ts = ts
        self.badge = badge
        self.error = error
        self.note = note
        self.working = working
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.role = try c.decodeIfPresent(String.self, forKey: .role) ?? "assistant"
        self.text = try c.decodeIfPresent(String.self, forKey: .text)
        self.thinking = try c.decodeIfPresent(String.self, forKey: .thinking)
        self.tools = try c.decodeIfPresent([ToolEvent].self, forKey: .tools)
        self.attachments = try c.decodeIfPresent([AttachmentItem].self, forKey: .attachments)
        self.castID = try c.decodeIfPresent(String.self, forKey: .castID)
        self.spans = try c.decodeIfPresent([DraftSpan].self, forKey: .spans) ?? []
        self.readings = try c.decodeIfPresent([BookReading].self, forKey: .readings) ?? []
        self.feedback = try c.decodeIfPresent(DraftAnalysis.self, forKey: .feedback)
        self.quotes = try c.decodeIfPresent([QuoteItem].self, forKey: .quotes) ?? []
        self.ts = try c.decodeIfPresent(String.self, forKey: .ts)
        self.badge = try c.decodeIfPresent(String.self, forKey: .badge)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
        self.note = try c.decodeIfPresent(String.self, forKey: .note)
        self.working = try c.decodeIfPresent(Bool.self, forKey: .working) ?? false
    }
}

public struct SessionDetailResponse: Codable, Sendable, Equatable {
    public var engine: String
    public var id: String
    public var cwd: String?
    public var title: String?
    public var sourceApp: String?
    public var writable: Bool?
    public var messages: [ChatMessageDTO]
    public var activeRun: ActiveRunSummary?

    public init(
        engine: String,
        id: String,
        cwd: String? = nil,
        title: String? = nil,
        sourceApp: String? = nil,
        writable: Bool? = nil,
        messages: [ChatMessageDTO] = [],
        activeRun: ActiveRunSummary? = nil
    ) {
        self.engine = engine
        self.id = id
        self.cwd = cwd
        self.title = title
        self.sourceApp = sourceApp
        self.writable = writable
        self.messages = messages
        self.activeRun = activeRun
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.engine = try c.decodeIfPresent(String.self, forKey: .engine) ?? ""
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        self.cwd = try c.decodeIfPresent(String.self, forKey: .cwd)
        self.title = try c.decodeIfPresent(String.self, forKey: .title)
        self.sourceApp = try c.decodeIfPresent(String.self, forKey: .sourceApp)
        self.writable = try c.decodeIfPresent(Bool.self, forKey: .writable)
        self.messages = try c.decodeIfPresent([ChatMessageDTO].self, forKey: .messages) ?? []
        self.activeRun = try c.decodeIfPresent(ActiveRunSummary.self, forKey: .activeRun)
    }
}

public enum MessageRole: String, Codable, Sendable, Equatable, Hashable {
    case user
    case assistant
}

public enum MessageStatus: String, Codable, Sendable, Equatable, Hashable {
    case done
    case streaming
    case stopped
    case error
}

public struct ChatMessage: Identifiable, Codable, Sendable, Equatable {
    public var id: String
    public var role: MessageRole
    public var text: String
    public var thinking: String
    public var tools: [ToolEvent]
    public var attachments: [AttachmentItem]
    public var lanes: [String: String]?
    public var badge: String?
    public var status: MessageStatus
    public var statusText: String
    public var error: String?
    public var castID: String?
    public var spans: [DraftSpan]
    public var readings: [BookReading]
    public var feedback: DraftAnalysis?
    public var quotes: [QuoteItem]
    public var ts: String?
    /// Who stopped this reply before its end, already in plain words.
    public var note: String?
    /// Said on the way to an answer that comes later.
    public var working: Bool

    public init(
        id: String = UUID().uuidString,
        role: MessageRole,
        text: String = "",
        thinking: String = "",
        tools: [ToolEvent] = [],
        attachments: [AttachmentItem] = [],
        lanes: [String: String]? = nil,
        badge: String? = nil,
        status: MessageStatus = .done,
        statusText: String = "",
        error: String? = nil,
        castID: String? = nil,
        spans: [DraftSpan] = [],
        readings: [BookReading] = [],
        feedback: DraftAnalysis? = nil,
        quotes: [QuoteItem] = [],
        ts: String? = nil,
        note: String? = nil,
        working: Bool = false
    ) {
        self.id = id
        self.role = role
        self.text = text
        self.thinking = thinking
        self.tools = tools
        self.attachments = attachments
        self.lanes = lanes
        self.badge = badge
        self.status = status
        self.statusText = statusText
        self.error = error
        self.castID = castID
        self.spans = spans
        self.readings = readings
        self.feedback = feedback
        self.quotes = quotes
        self.ts = ts
        self.note = note
        self.working = working
    }

    public init(from dto: ChatMessageDTO, id: String = UUID().uuidString) {
        let error = dto.error.flatMap { $0.isEmpty ? nil : $0 }
        let note = dto.note.flatMap { $0.isEmpty ? nil : $0 }
        self.init(
            id: id,
            role: dto.role == "user" ? .user : .assistant,
            text: dto.text ?? "",
            thinking: dto.thinking ?? "",
            tools: dto.tools ?? [],
            attachments: dto.attachments ?? [],
            lanes: nil,
            badge: dto.badge.flatMap { $0.isEmpty ? nil : $0 },
            status: error != nil ? .error : note != nil ? .stopped : .done,
            statusText: "",
            error: error,
            castID: dto.castID,
            spans: dto.spans,
            readings: dto.readings,
            feedback: dto.feedback,
            quotes: dto.quotes,
            ts: dto.ts,
            note: note,
            working: dto.working
        )
    }
}

// MARK: - Archives

public struct ArchivedSession: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var engine: String
    public var id: String
    public var title: String
    public var cwd: String
    public var archivedAt: String

    public var compositeKey: String { "\(engine):\(id)" }

    public init(engine: String, id: String, title: String = "", cwd: String = "", archivedAt: String = "") {
        self.engine = engine
        self.id = id
        self.title = title
        self.cwd = cwd
        self.archivedAt = archivedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.engine = try c.decodeIfPresent(String.self, forKey: .engine) ?? ""
        self.id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        self.title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        self.cwd = try c.decodeIfPresent(String.self, forKey: .cwd) ?? ""
        self.archivedAt = try c.decodeIfPresent(String.self, forKey: .archivedAt) ?? ""
    }
}

public struct ArchivesResponse: Codable, Sendable, Equatable {
    public var archived: [ArchivedSession]
    public var count: Int

    public init(archived: [ArchivedSession] = [], count: Int? = nil) {
        self.archived = archived
        self.count = count ?? archived.count
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let list = try c.decodeIfPresent([ArchivedSession].self, forKey: .archived) ?? []
        self.archived = list
        self.count = try c.decodeIfPresent(Int.self, forKey: .count) ?? list.count
    }
}

public struct ArchiveActionResponse: Codable, Sendable, Equatable {
    public var ok: Bool
    public var archivedCount: Int?
    public var nativeSynced: Bool?

    public init(ok: Bool = true, archivedCount: Int? = nil, nativeSynced: Bool? = nil) {
        self.ok = ok
        self.archivedCount = archivedCount
        self.nativeSynced = nativeSynced
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.archivedCount = try c.decodeIfPresent(Int.self, forKey: .archivedCount)
        self.nativeSynced = try c.decodeIfPresent(Bool.self, forKey: .nativeSynced)
    }
}

public struct RenameSessionResponse: Codable, Sendable, Equatable {
    public var ok: Bool
    public var engine: String?
    public var id: String?
    public var title: String
    public var cleared: Bool
    public var nativeSynced: Bool?

    public init(
        ok: Bool = true,
        engine: String? = nil,
        id: String? = nil,
        title: String = "",
        cleared: Bool = false,
        nativeSynced: Bool? = nil
    ) {
        self.ok = ok
        self.engine = engine
        self.id = id
        self.title = title
        self.cleared = cleared
        self.nativeSynced = nativeSynced
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.engine = try c.decodeIfPresent(String.self, forKey: .engine)
        self.id = try c.decodeIfPresent(String.self, forKey: .id)
        self.title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        self.cleared = try c.decodeIfPresent(Bool.self, forKey: .cleared) ?? false
        self.nativeSynced = try c.decodeIfPresent(Bool.self, forKey: .nativeSynced)
    }
}

// MARK: - Pairing & Devices

public struct PairRedeemResponse: Codable, Sendable, Equatable {
    public var ok: Bool
    public var device: PairedDevice?
    public var deviceToken: String?
    public var error: String?

    public init(
        ok: Bool,
        device: PairedDevice? = nil,
        deviceToken: String? = nil,
        error: String? = nil
    ) {
        self.ok = ok
        self.device = device
        self.deviceToken = deviceToken
        self.error = error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.device = try c.decodeIfPresent(PairedDevice.self, forKey: .device)
        self.deviceToken = try c.decodeIfPresent(String.self, forKey: .deviceToken)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
    }
}

public struct DevicesResponse: Codable, Sendable, Equatable {
    public var devices: [PairedDevice]
    public var currentDeviceId: String?

    public init(devices: [PairedDevice] = [], currentDeviceId: String? = nil) {
        self.devices = devices
        self.currentDeviceId = currentDeviceId
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.devices = try c.decodeIfPresent([PairedDevice].self, forKey: .devices) ?? []
        self.currentDeviceId = try c.decodeIfPresent(String.self, forKey: .currentDeviceId)
    }
}

public struct PairCreateResponse: Codable, Sendable, Equatable {
    public var url: String
    public var localUrl: String?
    public var hasPublicUrl: Bool
    public var expiresAt: String
    public var svg: String?

    public init(
        url: String,
        localUrl: String? = nil,
        hasPublicUrl: Bool = false,
        expiresAt: String = "",
        svg: String? = nil
    ) {
        self.url = url
        self.localUrl = localUrl
        self.hasPublicUrl = hasPublicUrl
        self.expiresAt = expiresAt
        self.svg = svg
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.url = try c.decodeIfPresent(String.self, forKey: .url) ?? ""
        self.localUrl = try c.decodeIfPresent(String.self, forKey: .localUrl)
        self.hasPublicUrl = try c.decodeIfPresent(Bool.self, forKey: .hasPublicUrl) ?? false
        self.expiresAt = try c.decodeIfPresent(String.self, forKey: .expiresAt) ?? ""
        self.svg = try c.decodeIfPresent(String.self, forKey: .svg)
    }
}

// MARK: - Chat Send / Steer / Queue / Run Status

public struct SendChatResponse: Codable, Sendable, Equatable {
    public var runId: String
    public var castID: String?
    public var feedback: DraftAnalysis?
    public var sessionId: String?
    public var engine: String
    public var cwd: String?
    public var mode: String?
    public var model: String?
    public var attachments: [AttachmentItem]?

    public init(
        runId: String,
        castID: String? = nil,
        sessionId: String? = nil,
        engine: String,
        cwd: String? = nil,
        mode: String? = nil,
        model: String? = nil,
        attachments: [AttachmentItem]? = nil
    ) {
        self.runId = runId
        self.castID = castID
        self.sessionId = sessionId
        self.engine = engine
        self.cwd = cwd
        self.mode = mode
        self.model = model
        self.attachments = attachments
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.runId = try c.decodeIfPresent(String.self, forKey: .runId) ?? ""
        self.castID = try c.decodeIfPresent(String.self, forKey: .castID)
        self.feedback = try c.decodeIfPresent(DraftAnalysis.self, forKey: .feedback)
        self.sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
        self.engine = try c.decodeIfPresent(String.self, forKey: .engine) ?? ""
        self.cwd = try c.decodeIfPresent(String.self, forKey: .cwd)
        self.mode = try c.decodeIfPresent(String.self, forKey: .mode)
        self.model = try c.decodeIfPresent(String.self, forKey: .model)
        self.attachments = try c.decodeIfPresent([AttachmentItem].self, forKey: .attachments)
    }
}

public struct SteerOrQueueResponse: Codable, Sendable, Equatable {
    public var ok: Bool
    public var delivery: String?
    public var runId: String?
    public var castID: String?
    public var feedback: DraftAnalysis?
    public var queue: [QueuedItem]?
    public var alreadyFinished: Bool?
    public var error: String?

    public init(
        ok: Bool,
        delivery: String? = nil,
        runId: String? = nil,
        castID: String? = nil,
        queue: [QueuedItem]? = nil,
        alreadyFinished: Bool? = nil,
        error: String? = nil
    ) {
        self.ok = ok
        self.delivery = delivery
        self.runId = runId
        self.castID = castID
        self.queue = queue
        self.alreadyFinished = alreadyFinished
        self.error = error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.delivery = try c.decodeIfPresent(String.self, forKey: .delivery)
        self.runId = try c.decodeIfPresent(String.self, forKey: .runId)
        self.castID = try c.decodeIfPresent(String.self, forKey: .castID)
        self.feedback = try c.decodeIfPresent(DraftAnalysis.self, forKey: .feedback)
        self.queue = try c.decodeIfPresent([QueuedItem].self, forKey: .queue)
        self.alreadyFinished = try c.decodeIfPresent(Bool.self, forKey: .alreadyFinished)
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
    }
}

public struct RunStatusResponse: Codable, Sendable, Equatable {
    public var run: ActiveRunSummary

    public init(run: ActiveRunSummary) {
        self.run = run
    }
}

public struct StopRunResponse: Codable, Sendable, Equatable {
    public var ok: Bool
    public var runId: String?
    public var stopped: Bool?
    public var alreadyFinished: Bool?

    public init(ok: Bool = true, runId: String? = nil, stopped: Bool? = nil, alreadyFinished: Bool? = nil) {
        self.ok = ok
        self.runId = runId
        self.stopped = stopped
        self.alreadyFinished = alreadyFinished
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.runId = try c.decodeIfPresent(String.self, forKey: .runId)
        self.stopped = try c.decodeIfPresent(Bool.self, forKey: .stopped)
        self.alreadyFinished = try c.decodeIfPresent(Bool.self, forKey: .alreadyFinished)
    }
}

public struct SimpleOKResponse: Codable, Sendable, Equatable {
    public var ok: Bool
    public var error: String?

    public init(ok: Bool = true, error: String? = nil) {
        self.ok = ok
        self.error = error
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.ok = try c.decodeIfPresent(Bool.self, forKey: .ok) ?? false
        self.error = try c.decodeIfPresent(String.self, forKey: .error)
    }
}

// MARK: - Car Trip Telemetry & Status

public struct CarTripThermal: Codable, Sendable, Equatable {
    public var level: Int?
    public var label: String?
    public var severity: String?

    public init(level: Int? = nil, label: String? = nil, severity: String? = nil) {
        self.level = level
        self.label = label
        self.severity = severity
    }
}

public struct CarTripAutoRevert: Codable, Sendable, Equatable {
    public var reason: String?
    public var at: String?

    public init(reason: String? = nil, at: String? = nil) {
        self.reason = reason
        self.at = at
    }

    public init(from decoder: Decoder) throws {
        if let single = try? decoder.singleValueContainer(),
           let str = try? single.decode(String.self) {
            self.reason = str
            self.at = nil
            return
        }
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.reason = try c.decodeIfPresent(String.self, forKey: .reason)
        self.at = try c.decodeIfPresent(String.self, forKey: .at)
    }
}

public struct CarTripTelemetry: Codable, Sendable, Equatable {
    public var batteryPercent: Int?
    public var externalConnected: Bool?
    public var isCharging: Bool?
    public var adapterWatts: Int?
    public var adapterName: String?
    public var lidClosed: Bool?
    public var sleepDisabled: Bool?
    public var displayAwake: Bool?
    public var systemPowerWatts: Double?
    public var timeRemainingMin: Int?
    public var networkReachable: Bool?
    public var wifiIp: String?
    public var thermal: CarTripThermal?
    public var sampledAt: String?

    public init(
        batteryPercent: Int? = nil,
        externalConnected: Bool? = nil,
        isCharging: Bool? = nil,
        adapterWatts: Int? = nil,
        adapterName: String? = nil,
        lidClosed: Bool? = nil,
        sleepDisabled: Bool? = nil,
        displayAwake: Bool? = nil,
        systemPowerWatts: Double? = nil,
        timeRemainingMin: Int? = nil,
        networkReachable: Bool? = nil,
        wifiIp: String? = nil,
        thermal: CarTripThermal? = nil,
        sampledAt: String? = nil
    ) {
        self.batteryPercent = batteryPercent
        self.externalConnected = externalConnected
        self.isCharging = isCharging
        self.adapterWatts = adapterWatts
        self.adapterName = adapterName
        self.lidClosed = lidClosed
        self.sleepDisabled = sleepDisabled
        self.displayAwake = displayAwake
        self.systemPowerWatts = systemPowerWatts
        self.timeRemainingMin = timeRemainingMin
        self.networkReachable = networkReachable
        self.wifiIp = wifiIp
        self.thermal = thermal
        self.sampledAt = sampledAt
    }
}

public struct CarTripStatus: Codable, Sendable, Equatable {
    public var active: Bool
    public var helperInstalled: Bool
    public var activatedAt: String?
    public var expiresAt: String?
    public var durationHours: Double
    public var remainingSec: Int
    public var batteryFloor: Int
    public var sleepDisplayOnLidClose: Bool
    public var installCommand: String?
    public var lastAutoRevert: CarTripAutoRevert?
    public var wifiNudgeCount: Int?
    public var telemetry: CarTripTelemetry?

    public init(
        active: Bool = false,
        helperInstalled: Bool = false,
        activatedAt: String? = nil,
        expiresAt: String? = nil,
        durationHours: Double = 12,
        remainingSec: Int = 0,
        batteryFloor: Int = 25,
        sleepDisplayOnLidClose: Bool = true,
        installCommand: String? = nil,
        lastAutoRevert: CarTripAutoRevert? = nil,
        wifiNudgeCount: Int? = nil,
        telemetry: CarTripTelemetry? = nil
    ) {
        self.active = active
        self.helperInstalled = helperInstalled
        self.activatedAt = activatedAt
        self.expiresAt = expiresAt
        self.durationHours = durationHours
        self.remainingSec = remainingSec
        self.batteryFloor = batteryFloor
        self.sleepDisplayOnLidClose = sleepDisplayOnLidClose
        self.installCommand = installCommand
        self.lastAutoRevert = lastAutoRevert
        self.wifiNudgeCount = wifiNudgeCount
        self.telemetry = telemetry
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.active = try c.decodeIfPresent(Bool.self, forKey: .active) ?? false
        self.helperInstalled = try c.decodeIfPresent(Bool.self, forKey: .helperInstalled) ?? false
        self.activatedAt = try c.decodeIfPresent(String.self, forKey: .activatedAt)
        self.expiresAt = try c.decodeIfPresent(String.self, forKey: .expiresAt)
        self.durationHours = try c.decodeIfPresent(Double.self, forKey: .durationHours) ?? 12
        self.remainingSec = try c.decodeIfPresent(Int.self, forKey: .remainingSec) ?? 0
        self.batteryFloor = try c.decodeIfPresent(Int.self, forKey: .batteryFloor) ?? 25
        self.sleepDisplayOnLidClose = try c.decodeIfPresent(Bool.self, forKey: .sleepDisplayOnLidClose) ?? true
        self.installCommand = try c.decodeIfPresent(String.self, forKey: .installCommand)
        self.lastAutoRevert = try c.decodeIfPresent(CarTripAutoRevert.self, forKey: .lastAutoRevert)
        self.wifiNudgeCount = try c.decodeIfPresent(Int.self, forKey: .wifiNudgeCount)
        self.telemetry = try c.decodeIfPresent(CarTripTelemetry.self, forKey: .telemetry)
    }

    public var formattedRemaining: String {
        let s = max(0, remainingSec)
        let h = s / 3600
        let m = (s % 3600) / 60
        if h > 0 { return "\(h)h \(m)m left" }
        if m > 0 { return "\(m)m left" }
        return "\(s)s left"
    }
}

// MARK: - Relative Time Formatter

public enum RelativeTimeFormatter: Sendable {
    public static func parseISO8601(_ isoString: String) -> Date? {
        let trimmed = isoString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFrac.date(from: trimmed) {
            return date
        }

        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]
        return standard.date(from: trimmed)
    }

    public static func format(
        _ isoString: String?,
        relativeTo now: Date = Date(),
        locale: Locale = Locale(identifier: "en_US_POSIX"),
        timeZone: TimeZone = .current
    ) -> String {
        guard let isoString, let date = parseISO8601(isoString) else { return "" }
        return format(date: date, relativeTo: now, locale: locale, timeZone: timeZone)
    }

    public static func format(
        date: Date,
        relativeTo now: Date = Date(),
        locale: Locale = Locale(identifier: "en_US_POSIX"),
        timeZone: TimeZone = .current
    ) -> String {
        let diffSec = max(0, Int(floor(now.timeIntervalSince(date))))
        if diffSec < 45 { return "now" }
        if diffSec < 3600 { return "\(max(1, diffSec / 60))m" }
        if diffSec < 86400 { return "\(diffSec / 3600)h" }
        if diffSec < 604800 { return "\(diffSec / 86400)d" }

        let style = Date.FormatStyle(date: .omitted, time: .omitted, locale: locale, calendar: Calendar(identifier: .gregorian), timeZone: timeZone)
            .month(.abbreviated)
            .day()
        return date.formatted(style)
    }
}

import Foundation
import SQLite3

/// The journal contains only unsent app events. Event identity survives a lost
/// HTTP response. Uploading never needs to read the editor or the view again.
struct AttentionEvent: Encodable, Sendable {
    let id = UUID().uuidString
    let at: Int64
    let kind: String
    let screen: String
    let engine: String?
    let session: String?
    let message: String?
    let target: String
    let text: String?
    let detail: [String: String]

    init(kind: String, screen: String, engine: String? = nil, session: String? = nil,
         message: String? = nil, target: String = "", text: String? = nil,
         detail: [String: String] = [:], at: Date = .now) {
        self.at = Int64(at.timeIntervalSince1970 * 1000)
        self.kind = kind
        self.screen = screen.clipped(120)
        self.engine = engine?.clipped(64)
        self.session = session?.clipped(256)
        self.message = message?.withoutCredentials.clipped(256)
        self.target = target.withoutCredentials.clipped(1024)
        self.text = text?.clipped(250_000).withoutCredentials.clipped(250_000)
        var clean = [String: String]()
        for key in detail.keys.sorted().prefix(32) {
            let value = detail[key]!.withoutCredentials.clipped(512)
            var next = clean
            next[key.clipped(64)] = value
            if let size = try? JSONEncoder().encode(next).count, size <= 4_000 { clean = next }
        }
        if let text, text.utf16.count > 250_000 { clean["truncated"] = "true" }
        self.detail = clean
    }
}

private extension String {
    /// Clip only at character boundaries, preserving exact spaces and line breaks.
    func clipped(_ limit: Int) -> String {
        if utf16.count <= limit { return self }
        var end = startIndex, used = 0
        while end < endIndex, used + self[end].utf16.count <= limit {
            used += self[end].utf16.count
            formIndex(after: &end)
        }
        return String(self[..<end])
    }

    var withoutCredentials: String {
        // No request URL / header / UI field scanning. Also remove locator
        // secrets in links pasted into a draft or appearing in a reply cue.
        var value = self
        if contains("://") || contains("?") || contains("#") {
            value = value.replacingOccurrences(of: #"(?i)\b([a-z][a-z0-9+.-]*://)([^/\s]+@)"#,
                                               with: "$1", options: .regularExpression)
            value = value.replacingOccurrences(of: #"(?i)((?:\b[a-z][a-z0-9+.-]*://|/api/)[^\s?#)<>]*)[?#][^\s)<>]*"#,
                                               with: "$1", options: .regularExpression)
        }
        if value.contains("=") || value.contains(":") || value.localizedCaseInsensitiveContains("bearer ") {
            value = value.replacingOccurrences(of: #"(?i)\b(bearer\s+|(?:api[_-]?key|access[_-]?token|token|password|think_device)\s*[:=]\s*)[^\s,;]+"#,
                                               with: "$1[redacted]", options: .regularExpression)
        }
        return value
    }
}

struct AttentionBatch: Sendable {
    let data: Data
    let through: Int64
    let count: Int
}

/// One actor owns the handle. Normal writes never wait for the network.
/// Cap the payload and the row count. A gap is explicit after any eviction.
actor AttentionQueue {
    private final class Database {
        var handle: OpaquePointer?
        deinit { sqlite3_close(handle) }
    }
    private let file: URL
    private let budget: Int
    private let maxRows: Int
    private var database: Database?
    private let encoder = JSONEncoder()
    enum Failure: Error { case database, invalidBatch }

    init(file: URL, budget: Int = 8_388_608, maxRows: Int = 8_192) {
        self.file = file
        self.budget = budget
        self.maxRows = maxRows
    }

    private func open() throws -> OpaquePointer {
        if let handle = database?.handle { return handle }
        let manager = FileManager.default
        var dir = file.deletingLastPathComponent()
        try manager.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        try dir.setResourceValues(attributes)
        let db = Database()
        guard sqlite3_open(file.path, &db.handle) == SQLITE_OK, let handle = db.handle else { throw Failure.database }
        try manager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        #if os(iOS)
        try manager.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: file.path)
        #endif
        guard sqlite3_exec(handle, """
            PRAGMA secure_delete=ON;
            CREATE TABLE IF NOT EXISTS pending(seq INTEGER PRIMARY KEY AUTOINCREMENT, event BLOB NOT NULL);
            """, nil, nil, nil) == SQLITE_OK else { throw Failure.database }
        database = db
        return handle
    }

    private func prepare(_ sql: String) throws -> OpaquePointer {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(try open(), sql, -1, &statement, nil) == SQLITE_OK,
              let statement else { throw Failure.database }
        return statement
    }

    private func insert(_ event: AttentionEvent) throws {
        let data = try encoder.encode(event)
        let statement = try prepare("INSERT INTO pending(event) VALUES (?)")
        defer { sqlite3_finalize(statement) }
        try data.withUnsafeBytes { bytes in
            guard sqlite3_bind_blob(statement, 1, bytes.baseAddress, Int32(bytes.count), nil) == SQLITE_OK,
                  sqlite3_step(statement) == SQLITE_DONE else { throw Failure.database }
        }
    }

    func append(_ event: AttentionEvent) throws {
        let db = try open()
        guard sqlite3_exec(db, "BEGIN", nil, nil, nil) == SQLITE_OK else { throw Failure.database }
        do {
            try insert(event)
            let totals = try prepare("SELECT count(*), total(length(event)) FROM pending")
            defer { sqlite3_finalize(totals) }
            guard sqlite3_step(totals) == SQLITE_ROW else { throw Failure.database }
            let rows = Int(sqlite3_column_int64(totals, 0))
            let bytes = Int(sqlite3_column_double(totals, 1))
            if rows > maxRows || bytes > budget {
                // Leave room for the gap and the next edits. Retain at least the newest.
                let cutoff = try prepare("""
                    SELECT max(seq), count(*) FROM (
                       SELECT seq, row_number() OVER newest AS rank, sum(length(event)) OVER newest AS bytes
                       FROM pending WINDOW newest AS (ORDER BY seq DESC)
                    ) WHERE rank > 1 AND (rank > \(maxRows * 3 / 4) OR bytes > \(budget * 3 / 4))
                    """)
                defer { sqlite3_finalize(cutoff) }
                guard sqlite3_step(cutoff) == SQLITE_ROW else { throw Failure.database }
                let removed = sqlite3_column_int64(cutoff, 1)
                if removed > 0 {
                    try acknowledge(through: sqlite3_column_int64(cutoff, 0))
                    try insert(AttentionEvent(kind: "gap", screen: event.screen, target: "Offline queue full",
                                              detail: ["dropped": String(removed)]))
                }
            }
            guard sqlite3_exec(db, "COMMIT", nil, nil, nil) == SQLITE_OK else { throw Failure.database }
        } catch {
            sqlite3_exec(db, "ROLLBACK", nil, nil, nil)
            throw error
        }
    }

    func batch(app: String, platform: String, client: String) throws -> AttentionBatch? {
        let statement = try prepare("SELECT seq, event FROM pending ORDER BY seq LIMIT 64")
        defer { sqlite3_finalize(statement) }
        var data = try encoder.encode(["app": app, "platform": platform, "client": client])
        data.removeLast()
        data.append(contentsOf: ",\"events\":[".utf8)
        var through: Int64 = 0, count = 0
        while true {
            let status = sqlite3_step(statement)
            if status == SQLITE_DONE { break }
            guard status == SQLITE_ROW, let bytes = sqlite3_column_blob(statement, 1) else { throw Failure.database }
            let length = Int(sqlite3_column_bytes(statement, 1))
            if data.count + length + 3 > 2_097_152 {
                guard count > 0 else { throw Failure.invalidBatch }
                break
            }
            if count > 0 { data.append(44) }
            data.append(bytes.assumingMemoryBound(to: UInt8.self), count: length)
            through = sqlite3_column_int64(statement, 0)
            count += 1
        }
        data.append(contentsOf: "]}".utf8)
        return count > 0 ? AttentionBatch(data: data, through: through, count: count) : nil
    }

    func acknowledge(through: Int64) throws {
        let db = try open()
        guard sqlite3_exec(db, "DELETE FROM pending WHERE seq <= \(through)", nil, nil, nil) == SQLITE_OK
            else { throw Failure.database }
    }
}

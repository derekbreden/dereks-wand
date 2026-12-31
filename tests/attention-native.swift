// xcrun swiftc -swift-version 6 -parse-as-library -whole-module-optimization native/Attention*.swift tests/attention-native.swift -o /tmp/attention-native && /tmp/attention-native
import Foundation

@main
struct NativeHistoryChecks {
    private static func events(_ batch: AttentionBatch) throws -> [[String: Any]] {
        let object = try JSONSerialization.jsonObject(with: batch.data) as! [String: Any]
        precondition(object["app"] as? String == "wand" && object["platform"] as? String == "mac")
        return object["events"] as! [[String: Any]]
    }

    static func main() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "attention.sqlite")
        let queue = AttentionQueue(file: file)
        let key = UUID().uuidString
        func take(_ from: AttentionQueue) async throws -> AttentionBatch? {
            try await from.batch(app: "wand", platform: "mac", client: key)
        }
        let words = "  my  self🪄\n(\n …\n"
        let event = AttentionEvent(kind: "edit", screen: "Room", target: "spell", text: words,
                                   detail: ["draft": "session:codex:room"])
        try await queue.append(event)
        let attrs = try FileManager.default.attributesOfItem(atPath: file.path)
        precondition(attrs[.posixPermissions] as? Int == 0o600)
        let first = try await take(queue)!
        let row = try events(first)[0]
        precondition(row["text"] as? String == words)
        precondition(row["id"] as? String == event.id)
        let reopened = AttentionQueue(file: file)
        let retried = try await take(reopened)!
        let retry = try events(retried)[0]
        precondition(retry["id"] as? String == event.id)
        try await reopened.append(AttentionEvent(kind: "edit", screen: "Room", target: "spell", text: ""))
        try await queue.acknowledge(through: first.through)
        let later = try await take(reopened)!
        let edits = try events(later)
        precondition(edits.count == 1 && edits[0]["text"] as? String == "")
        try await reopened.acknowledge(through: later.through)
        let empty = try await take(queue)
        precondition(empty == nil)
        let clipped = AttentionEvent(kind: "edit", screen: "Room",
                                     text: String(repeating: "🪄", count: 125_001))
        precondition(clipped.text?.utf16.count == 250_000 && clipped.detail["truncated"] == "true")
        let sensitive = AttentionEvent(kind: "quote", screen: "Room", target: "https://owner:unsafe@host/ok?key=unsafe",
                                       text: "Bearer unsafe\nhttps://host/path#unsafe\nthink_device=unsafe",
                                       detail: ["cue": "https://host/f?token=unsafe"])
        precondition(!String(decoding: tryEncode(sensitive), as: UTF8.self).contains("unsafe"))
        let cap = AttentionQueue(file: dir.appending(path: "bounded.sqlite"), maxRows: 4)
        for i in 0...4 { try await cap.append(AttentionEvent(kind: "edit", screen: "Room", text: String(i))) }
        let bounded = try await take(cap)!
        let kept = try events(bounded)
        precondition(kept.count <= 4 && kept.last?["kind"] as? String == "gap")
        precondition(kept.contains { $0["text"] as? String == "4" } && !kept.contains { $0["text"] as? String == "0" })
        let tiny = AttentionQueue(file: dir.appending(path: "tiny.sqlite"), budget: 2_048)
        for i in 0...3 { try await tiny.append(AttentionEvent(kind: "edit", screen: "Room", text: String(repeating: String(i), count: 850))) }
        let small = try await take(tiny)!
        precondition(small.data.count < 2048)
        for _ in 1...66 { try await queue.append(AttentionEvent(kind: "tap", screen: "Room")) }
        let batch = try await take(queue)!
        precondition(batch.count == 64)
        try await queue.acknowledge(through: batch.through)
        let tail = try await take(queue)!
        precondition(tail.count == 2)
        let root = URL(string: "https://example.org/")!
        let signed = AttentionTransport.request(for: root, token: "paired", data: batch.data)!
        precondition(signed.url?.path == "/api/attention")
        precondition(signed.value(forHTTPHeaderField: "Origin") == "https://example.org")
        precondition(signed.value(forHTTPHeaderField: "Authorization") == "Bearer paired")
        precondition(AttentionTransport.request(for: root, token: nil, data: batch.data) == nil)
        for invalid in ["http://example.org", "https://x:token@host", "https://host/?foo=1", "https://host/here"] {
            precondition(AttentionTransport.request(for: URL(string: invalid)!, token: "a", data: batch.data) == nil)
        }
        let local = URL(string: "http://127.0.0.1:4788")!
        precondition(AttentionTransport.request(for: local, token: nil, data: first.data) != nil)
        let block = CGRect(x: 0, y: -50, width: 140, height: 500)
        let clip = CGRect(x: 0, y: 0, width: 140, height: 200)
        let visible = AttentionBand(frame: block, clip: clip)!
        precondition(visible.top == 10 && visible.bottom == 50)
        precondition(AttentionBand(frame: block.offsetBy(dx: 200, dy: 0), clip: clip) == nil)
        precondition(attentionHash(" a\r\nb ") == attentionHash("a\nb"))
        if CommandLine.arguments.contains("--wire") { FileHandle.standardOutput.write(first.data) }
        else { print("Native history passed. Queue, limits, retry, acknowledgement, privacy, transport and clipping.") }
    }

    private static func tryEncode(_ event: AttentionEvent) -> Data {
        try! JSONEncoder().encode(event)
    }
}

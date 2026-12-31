import Foundation
import XCTest
@testable import ThinkCore

final class SSEParserTests: XCTestCase {
    func testChunkedFramesAndSplitUTF8Bytes() {
        let raw = [
            "retry: 3000",
            "",
            ": connected",
            "",
            "id: 1",
            "event: delta",
            #"data: {"text":"Hello 🚀…"}"#,
            "",
            ": ping",
            "",
            "id: 2",
            "event: delta",
            #"data: {"delta":" world"}"#,
            "",
            "",
        ].joined(separator: "\n")

        let bytes = Array(raw.utf8)
        var parser = SSEParser()
        var collected: [SSEFrame] = []

        // Feed tiny 3-byte chunks so multi-byte UTF-8 characters and newline boundaries split arbitrarily
        var offset = 0
        while offset < bytes.count {
            let end = min(bytes.count, offset + 3)
            let chunk = Data(bytes[offset..<end])
            collected.append(contentsOf: parser.feed(chunk))
            offset = end
        }

        XCTAssertEqual(collected.count, 2)
        guard collected.count == 2 else { return }
        XCTAssertEqual(collected[0], SSEFrame(id: 1, event: "delta", data: #"{"text":"Hello 🚀…"}"#))
        XCTAssertEqual(collected[1], SSEFrame(id: 2, event: "delta", data: #"{"delta":" world"}"#))
        XCTAssertEqual(parser.lastEventId, 2)
    }

    func testFinishFlushesTrailingFrameWithoutBlankLine() {
        var parser = SSEParser()
        let frames = parser.feed(Data("id: 99\nevent: done\ndata: {\"stopped\":false}".utf8))
        XCTAssertTrue(frames.isEmpty)
        let trailing = parser.finish()
        XCTAssertEqual(trailing, SSEFrame(id: 99, event: "done", data: #"{"stopped":false}"#))
        XCTAssertEqual(parser.lastEventId, 99)
    }

    func testCRLFAndMultiLineDataFields() {
        let raw = "id: 10\r\nevent: message\r\ndata: line one\r\ndata: line two\r\n\r\n"
        var parser = SSEParser()
        let frames = parser.feed(Data(raw.utf8))

        XCTAssertEqual(frames, [
            SSEFrame(id: 10, event: "message", data: "line one\nline two"),
        ])
        XCTAssertEqual(parser.lastEventId, 10)
    }

    func testFeedLineAndCommentHandling() {
        var parser = SSEParser()
        XCTAssertNil(parser.feedLine(": ping"))
        XCTAssertNil(parser.feedLine(""))
        XCTAssertNil(parser.feedLine("id: 7"))
        XCTAssertNil(parser.feedLine("event: status"))
        XCTAssertNil(parser.feedLine(#"data: {"text":"Reading files…"}"#))
        let frame = parser.feedLine("")

        XCTAssertEqual(frame, SSEFrame(id: 7, event: "status", data: #"{"text":"Reading files…"}"#))
        XCTAssertEqual(parser.lastEventId, 7)

        let event = RunStreamEvent.parse(frame: frame!)
        XCTAssertEqual(event.seq, 7)
        XCTAssertEqual(event.type, "status")
        XCTAssertEqual(event.statusText, "Reading files…")
    }

    func testDecodeSteeredQueuedStartedToolDeltaAndDoneEvents() {
        // 1. steered
        let steeredFrame = SSEFrame(
            id: 11,
            event: "steered",
            data: #"{"text":"Switch to Swift 6","attachments":[{"id":"att_1","name":"spec.md","mimeType":"text/markdown","size":420,"isImage":false}],"ts":"2026-12-23T21:00:00.000Z"}"#
        )
        let steered = RunStreamEvent.parse(frame: steeredFrame)
        XCTAssertEqual(steered.seq, 11)
        XCTAssertEqual(steered.type, "steered")
        XCTAssertEqual(steered.text, "Switch to Swift 6")
        XCTAssertEqual(steered.attachments?.count, 1)
        XCTAssertEqual(steered.attachments?.first?.id, "att_1")

        // 2. queued_started
        let queuedFrame = SSEFrame(
            id: 12,
            event: "queued_started",
            data: #"{"nextRunId":"run_next123","sessionId":"sess_1","prompt":"Now write tests","queue":[{"id":"q_2","prompt":"Check warnings","attachments":[]}]}"#
        )
        let queued = RunStreamEvent.parse(frame: queuedFrame)
        XCTAssertEqual(queued.seq, 12)
        XCTAssertEqual(queued.type, "queued_started")
        XCTAssertEqual(queued.nextRunId, "run_next123")
        XCTAssertEqual(queued.sessionId, "sess_1")
        XCTAssertEqual(queued.prompt, "Now write tests")
        XCTAssertEqual(queued.queue?.count, 1)
        XCTAssertEqual(queued.queue?.first?.id, "q_2")

        // 3. flat tool event (server/engine format with object input)
        let flatToolFrame = SSEFrame(
            id: 13,
            event: "tool",
            data: #"{"id":"t_1","name":"read_file","input":{"path":"Sources/ThinkCore/SSEParser.swift"},"state":"running"}"#
        )
        let flatTool = RunStreamEvent.parse(frame: flatToolFrame)
        XCTAssertEqual(flatTool.tool, ToolEvent(
            id: "t_1",
            name: "read_file",
            detail: "Sources/ThinkCore/SSEParser.swift",
            state: "running"
        ))

        // 4. nested tool event
        let nestedToolFrame = SSEFrame(
            id: 14,
            event: "tool",
            data: #"{"tool":{"id":"t_2","name":"run_command","detail":"swift test","state":"done"}}"#
        )
        let nestedTool = RunStreamEvent.parse(frame: nestedToolFrame)
        XCTAssertEqual(nestedTool.tool, ToolEvent(
            id: "t_2",
            name: "run_command",
            detail: "swift test",
            state: "done"
        ))

        // 5. delta with parallel lane
        let deltaFrame = SSEFrame(
            id: 15,
            event: "delta",
            data: #"{"delta":"Sharp point","parallel":true,"model":"Claude Opus"}"#
        )
        let delta = RunStreamEvent.parse(frame: deltaFrame)
        XCTAssertEqual(delta.type, "delta")
        XCTAssertEqual(delta.delta, "Sharp point")
        XCTAssertEqual(delta.lane, "Claude Opus")

        // 6. done (stopped)
        let doneFrame = SSEFrame(
            id: 16,
            event: "done",
            data: #"{"sessionId":"sess_1","text":"Partial output","stopped":true}"#
        )
        let done = RunStreamEvent.parse(frame: doneFrame)
        XCTAssertEqual(done.type, "done")
        XCTAssertEqual(done.sessionId, "sess_1")
        XCTAssertEqual(done.text, "Partial output")
        XCTAssertTrue(done.stopped)
    }
}

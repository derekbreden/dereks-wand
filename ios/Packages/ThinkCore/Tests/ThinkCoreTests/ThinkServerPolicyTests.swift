import Foundation
import XCTest
@testable import ThinkCore

final class ThinkServerPolicyTests: XCTestCase {
    // MARK: - Server URL Policy

    func testHTTPSAllowedAnywhereAndNormalized() throws {
        let normalized = try ThinkServerPolicy.validateAndNormalize("  https://Wand.Example.com/  ")
        XCTAssertEqual(normalized.absoluteString, "https://wand.example.com")
        XCTAssertEqual(ThinkServerPolicy.originHeaderValue(for: normalized), "https://wand.example.com")

        let withPort = try ThinkServerPolicy.validateAndNormalize("https://think.example.com:8443")
        XCTAssertEqual(withPort.absoluteString, "https://think.example.com:8443")
        XCTAssertEqual(ThinkServerPolicy.originHeaderValue(for: withPort), "https://think.example.com:8443")
    }

    func testLocalAndPrivateLANHTTPAllowed() throws {
        let allowed = [
            "http://127.0.0.1:4788",
            "http://localhost:4788",
            "http://[::1]:4788",
            "http://example-mac.local:4788",
            "http://10.0.0.1:4788",
            "http://172.16.0.5:4788",
            "http://172.31.255.254:4788",
            "http://192.168.0.1:4788",
        ]

        for raw in allowed {
            let url = try ThinkServerPolicy.validateAndNormalize(raw)
            XCTAssertTrue(ThinkServerPolicy.isAllowed(url), "Expected allowed: \(raw)")
        }
    }

    func testPublicPlainHTTPRejected() {
        let rejected = [
            "http://wand.example.com",
            "http://example.com:4788",
            "http://8.8.8.8:4788",
            "http://172.15.0.1:4788",
            "http://172.32.0.1:4788",
            "http://192.169.0.1:4788",
        ]

        for raw in rejected {
            XCTAssertThrowsError(try ThinkServerPolicy.validateAndNormalize(raw), "Should reject \(raw)") { error in
                guard case ThinkServerPolicy.ValidationError.insecurePublicHost = error else {
                    return XCTFail("Expected insecurePublicHost for \(raw), got \(error)")
                }
            }
        }
    }

    func testDisallowedSchemesAndComponentsRejected() {
        let disallowedComponents = [
            "https://user:pass@wand.example.com",
            "https://wand.example.com?foo=bar",
            "https://wand.example.com#token",
            "https://wand.example.com/pair#token",
            "https://wand.example.com/subpath",
        ]
        for raw in disallowedComponents {
            XCTAssertThrowsError(try ThinkServerPolicy.validateAndNormalize(raw), "Should reject \(raw)") { error in
                XCTAssertEqual(error as? ThinkServerPolicy.ValidationError, .disallowedComponents)
            }
        }

        XCTAssertThrowsError(try ThinkServerPolicy.validateAndNormalize("ftp://wand.example.com")) { error in
            XCTAssertEqual(error as? ThinkServerPolicy.ValidationError, .unsupportedScheme("ftp"))
        }
    }

    // MARK: - Models & Helpers

    func testModelsHelpersAndResilientDecoding() throws {
        XCTAssertEqual(ThinkMode.think.displayLabel, "Chat")
        XCTAssertEqual(ThinkMode.build.displayLabel, "Code")
        XCTAssertEqual(ThinkMode.raw.displayLabel, "Raw")

        let rootFolder = FolderItem(name: "Developer", path: "/Users/example/Developer", isRoot: true)
        XCTAssertEqual(rootFolder.id, "Developer")
        XCTAssertEqual(rootFolder.displayName, "All ~/Developer")
        XCTAssertEqual(rootFolder.shortName, "Developer")

        let projectFolder = FolderItem(name: "think", path: "/Users/example/Developer/think", isRoot: false)
        XCTAssertEqual(projectFolder.displayName, "think")
        XCTAssertEqual(projectFolder.shortName, "think")

        XCTAssertEqual(ModelInfo(id: "gemini-neon", label: "Gemini Neon (fast)").shortLabel, "Neon")
        XCTAssertEqual(ModelInfo(id: "claude-opus-4", label: "Claude Opus 4.6").shortLabel, "Opus")
        XCTAssertEqual(ModelInfo(id: "gpt-5.4", label: "GPT-5.4").shortLabel, "5.4")
        XCTAssertEqual(ModelInfo(id: "orchestrator-v1", label: "Orchestrator").shortLabel, "Orch")

        // Default effort: max or highest available below ultra/persistent
        XCTAssertEqual(
            ModelInfo(id: "gpt-6.3-astra", efforts: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]).resolvedDefaultEffort,
            "max"
        )
        XCTAssertEqual(
            ModelInfo(id: "opus", efforts: ["low", "medium", "high", "xhigh", "max"]).resolvedDefaultEffort,
            "max"
        )
        XCTAssertEqual(
            ModelInfo(id: "haiku", efforts: ["low", "medium", "high"]).resolvedDefaultEffort,
            "high"
        )
        XCTAssertEqual(
            ModelInfo(id: "gemini-pro-orchestrator-neon", efforts: ["low", "medium", "high", "xhigh"]).resolvedDefaultEffort,
            "xhigh"
        )
        XCTAssertEqual(
            ModelInfo(id: "gemini-4-neon-xhigh", efforts: ["low", "medium", "high", "xhigh"]).resolvedDefaultEffort,
            "xhigh"
        )

        let agy = EngineInfo(id: "antigravity", ok: true, authMode: "google-oauth")
        XCTAssertEqual(agy.shortLabel, "Agy")
        XCTAssertEqual(agy.shortAuthBadge, "Google OAuth")
        XCTAssertEqual(EngineInfo(id: "claude", ok: false).shortAuthBadge, "Unavailable")

        let mirror = SessionSummary(id: "abc", engine: "antigravity", sourceApp: "antigravity-desktop", writable: false)
        XCTAssertEqual(mirror.compositeKey, "antigravity:abc")
        XCTAssertTrue(mirror.isDesktopMirror)

        let carTripJSON = """
        {
          "active": true,
          "helperInstalled": true,
          "durationHours": 8,
          "remainingSec": 7260,
          "batteryFloor": 25,
          "sleepDisplayOnLidClose": true,
          "installCommand": "sudo ~/Developer/dereks-wand/scripts/install-lid-helper.sh",
          "lastAutoRevert": { "reason": "Timer finished", "at": "2026-12-23T18:00:00Z" },
          "telemetry": {
            "batteryPercent": 84,
            "externalConnected": true,
            "isCharging": true,
            "adapterWatts": 67,
            "lidClosed": true,
            "sleepDisabled": true,
            "displayAwake": false,
            "systemPowerWatts": 14.2,
            "thermal": { "level": 0, "label": "Cool", "severity": "ok" }
          }
        }
        """
        let status = try JSONDecoder().decode(CarTripStatus.self, from: Data(carTripJSON.utf8))
        XCTAssertTrue(status.active)
        XCTAssertEqual(status.telemetry?.batteryPercent, 84)
        XCTAssertEqual(status.telemetry?.systemPowerWatts, 14.2)
        XCTAssertEqual(status.telemetry?.thermal?.label, "Cool")
        XCTAssertEqual(status.lastAutoRevert?.reason, "Timer finished")
        XCTAssertEqual(status.formattedRemaining, "2h 1m left")
    }

    func testRelativeTimeFormatter() {
        let now = RelativeTimeFormatter.parseISO8601("2026-12-23T21:30:00.000Z")!
        XCTAssertEqual(RelativeTimeFormatter.format("2026-12-23T21:29:40Z", relativeTo: now), "now")
        XCTAssertEqual(RelativeTimeFormatter.format("2026-12-23T21:26:00Z", relativeTo: now), "4m")
        XCTAssertEqual(RelativeTimeFormatter.format("2026-12-23T19:30:00Z", relativeTo: now), "2h")
        XCTAssertEqual(RelativeTimeFormatter.format("2026-12-20T21:30:00Z", relativeTo: now), "3d")
        XCTAssertEqual(
            RelativeTimeFormatter.format(
                "2026-12-01T12:00:00Z",
                relativeTo: now,
                locale: Locale(identifier: "en_US_POSIX"),
                timeZone: TimeZone(secondsFromGMT: 0)!
            ),
            "Dec 1"
        )
    }

    // MARK: - API Client & Credential Store

    func testOnlyAnExplicitFinishedConflictAllowsAFollowUp() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockThinkURLProtocol.self]
        let client = ThinkAPIClient(serverURL: URL(string: "https://example.invalid")!,
                                    deviceToken: "test", session: URLSession(configuration: config))

        for (status, body, finished) in [
            (409, #"{"alreadyFinished":true}"#, true),
            (409, #"{"error":"Run already finished"}"#, false),
            (409, #"{"error":"Escape is already queued.","alreadyFinished":false}"#, false),
            (409, #"{"alreadyFinished":"true"}"#, false),
            (502, #"{"alreadyFinished":true}"#, false)
        ] {
            MockThinkURLProtocol.setHandler { request in
                let response = HTTPURLResponse(url: request.url!, statusCode: status,
                                               httpVersion: nil, headerFields: nil)!
                return (response, Data(body.utf8))
            }
            for queued in [true, false] {
                do {
                    if queued { _ = try await client.queueRun(runId: "run", prompt: "one") }
                    else { _ = try await client.steerRun(runId: "run", prompt: "one") }
                    XCTFail("Expected an error")
                } catch let error as ThinkAPIError {
                    XCTAssertEqual(error == .runAlreadyFinished, finished, body)
                }
            }
        }
    }

    func testDraftRevisionGoesWithEveryDeliveryAndAConflictNeverStartsAnotherTurn() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockThinkURLProtocol.self]
        let client = ThinkAPIClient(serverURL: URL(string: "https://example.invalid")!,
                                    deviceToken: "test", session: URLSession(configuration: config))
        let revision = DraftRevision(key: "new:/work", updatedAt: 1700000000000.604)
        struct Envelope: Decodable { let draft: DraftRevision }
        MockThinkURLProtocol.setHandler { request in
            var body = request.httpBody ?? Data()
            if let stream = request.httpBodyStream {
                stream.open()
                defer { stream.close() }
                var buffer = [UInt8](repeating: 0, count: 1024)
                while stream.hasBytesAvailable {
                    let size = stream.read(&buffer, maxLength: buffer.count)
                    guard size > 0 else { break }
                    body.append(buffer, count: size)
                }
            }
            XCTAssertEqual(try JSONDecoder().decode(Envelope.self, from: body).draft, revision)
            let response = HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!
            return (response, Data(#"{"draftConflict":true,"error":"Draft changed."}"#.utf8))
        }
        for action in ["send", "steer", "queue"] {
            do {
                switch action {
                case "send": _ = try await client.sendChat(prompt: "one", draft: revision)
                case "steer": _ = try await client.steerRun(runId: "run", prompt: "one", draft: revision)
                default: _ = try await client.queueRun(runId: "run", prompt: "one", draft: revision)
                }
                XCTFail("Expected a draft conflict")
            } catch let error as ThinkAPIError {
                XCTAssertEqual(error, .draftConflict("Draft changed."), action)
            }
        }
    }

    func testStopRefusalKeepsTheMacsInstructions() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockThinkURLProtocol.self]
        let client = ThinkAPIClient(serverURL: URL(string: "https://example.invalid")!,
                                    deviceToken: "test", session: URLSession(configuration: config))
        let reason = "This order has left the queue. Stop it in Codex on the Mac."
        MockThinkURLProtocol.setHandler { request in
            let response = HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: nil, headerFields: nil)!
            return (response, try JSONEncoder().encode(["error": reason]))
        }
        do {
            _ = try await client.stopRun(runId: "run")
            XCTFail("Stop should have been refused")
        } catch {
            XCTAssertEqual(error.localizedDescription, reason)
        }
    }

    func testFollowUpNeedsABoundRoomAndNoSuccessor() {
        func allowed(room: String?, active: String? = "run", engine: String = "codex") -> Bool {
            RoomReconciler.canFollowUp(runId: "run", activeRunId: active,
                room: room.map { SessionSummary(id: $0, engine: "codex") }, engine: engine)
        }
        XCTAssertTrue(allowed(room: "first"))
        XCTAssertTrue(allowed(room: "first", active: nil))
        XCTAssertFalse(allowed(room: nil))
        XCTAssertFalse(allowed(room: ""))
        XCTAssertFalse(allowed(room: "run"))
        XCTAssertFalse(allowed(room: "first", active: "next"))
        XCTAssertFalse(allowed(room: "first", engine: "claude"))
    }

    func testThinkAPIClientHeadersErrorsAndPairCookieExtraction() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockThinkURLProtocol.self]
        let session = URLSession(configuration: config)

        let store = InMemoryCredentialStore(
            serverURL: URL(string: "https://wand.example.com")!,
            deviceToken: "dev_secret_token_123456"
        )
        let client = ThinkAPIClient(credentials: store, session: session)

        // 1. Verify bootstrap sends Bearer token, Origin, and Cache-Control: no-store
        MockThinkURLProtocol.setHandler { request in
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer dev_secret_token_123456")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://wand.example.com")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Cache-Control"), "no-store")
            let body = #"{"presets":{},"folders":[],"engines":[],"activeRuns":[],"drafts":{},"archivedCount":3,"auth":{"isLocal":false}}"#
            let resp = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            return (resp, Data(body.utf8))
        }

        let bootstrap = try await client.bootstrap()
        XCTAssertEqual(bootstrap.archivedCount, 3)

        // 1b. Verify saveGlobalPrefs PUTs /api/prefs with lastFolder
        MockThinkURLProtocol.setHandler { request in
            XCTAssertEqual(request.httpMethod, "PUT")
            XCTAssertEqual(request.url?.path, "/api/prefs")
            let resp = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            let body = #"{"ok":true,"prefs":{"lastFolder":"notebook","mode":"think","engine":"claude","model":"opus","effort":"max"}}"#
            return (resp, Data(body.utf8))
        }
        let savedPrefs = try await client.saveGlobalPrefs(GlobalPrefs(lastFolder: "notebook", mode: "think", engine: "claude", model: "opus", effort: "max"))
        XCTAssertTrue(savedPrefs.ok)
        XCTAssertEqual(savedPrefs.prefs?.lastFolder, "notebook")
        XCTAssertEqual(savedPrefs.prefs?.effort, "max")

        // 2. Verify 401 maps to .unauthorized
        MockThinkURLProtocol.setHandler { request in
            let resp = HTTPURLResponse(url: request.url!, statusCode: 401, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            return (resp, Data(#"{"error":"Authentication required"}"#.utf8))
        }
        do {
            _ = try await client.devices()
            XCTFail("Expected unauthorized")
        } catch let err as ThinkAPIError {
            XCTAssertEqual(err, .unauthorized)
        }

        // 3. Verify 409 readOnlyDesktop maps to .readOnlyDesktop
        MockThinkURLProtocol.setHandler { request in
            let resp = HTTPURLResponse(url: request.url!, statusCode: 409, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            return (resp, Data(#"{"error":"Desktop chat is read-only","readOnlyDesktop":true}"#.utf8))
        }
        do {
            _ = try await client.sendChat(prompt: "Hi", mode: .think, engine: "antigravity", sessionId: "desktop_1")
            XCTFail("Expected readOnlyDesktop")
        } catch let err as ThinkAPIError {
            XCTAssertEqual(err, .readOnlyDesktop("Desktop chat is read-only"))
        }

        // 4. Verify redeemPairToken extracts token from Set-Cookie fallback when omitted from JSON body
        MockThinkURLProtocol.setHandler { request in
            XCTAssertEqual(request.url?.path, "/api/pair/redeem")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://wand.example.com")
            let resp = HTTPURLResponse(
                url: request.url!,
                statusCode: 200,
                httpVersion: nil,
                headerFields: [
                    "Content-Type": "application/json",
                    "Set-Cookie": "think_device=cookie_tok_987654321; HttpOnly; Secure; SameSite=Lax; Path=/",
                ]
            )!
            return (resp, Data(#"{"ok":true,"device":{"id":"dev_1","name":"iPhone"}}"#.utf8))
        }
        let pairRes = try await client.redeemPairToken(
            serverURL: URL(string: "https://wand.example.com")!,
            token: "one_time_qr_token_123456",
            deviceName: "iPhone"
        )
        XCTAssertTrue(pairRes.ok)
        XCTAssertEqual(pairRes.device?.id, "dev_1")
        XCTAssertEqual(pairRes.deviceToken, "cookie_tok_987654321")

        // 5. Verify raw binary uploadAttachment sets Content-Type + X-Attachment-Name
        MockThinkURLProtocol.setHandler { request in
            XCTAssertEqual(request.url?.path, "/api/attachments")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "image/png")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Attachment-Name"), "shot%201.png")
            let resp = HTTPURLResponse(url: request.url!, statusCode: 201, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            let body = #"{"ok":true,"attachment":{"id":"att_a1b2c3d4e5f6a1b2","name":"shot 1.png","mimeType":"image/png","size":4,"isImage":true,"url":"/api/attachments/att_a1b2c3d4e5f6a1b2"}}"#
            return (resp, Data(body.utf8))
        }
        let uploaded = try await client.uploadAttachment(data: Data([1, 2, 3, 4]), filename: "shot 1.png", mimeType: "image/png")
        XCTAssertEqual(uploaded.id, "att_a1b2c3d4e5f6a1b2")
        XCTAssertTrue(uploaded.isImage)

        // 6. Verify renameSession POSTs to /api/sessions/:engine/:id/title with Bearer + Origin + JSON title
        MockThinkURLProtocol.setHandler { request in
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.path, "/api/sessions/antigravity/conv-42/title")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer dev_secret_token_123456")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://wand.example.com")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
            let resp = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            let body = #"{"ok":true,"engine":"antigravity","id":"conv-42","title":"Git continue workflow","cleared":false,"nativeSynced":true}"#
            return (resp, Data(body.utf8))
        }
        let renamed = try await client.renameSession(engine: "antigravity", id: "conv-42", title: "Git continue workflow")
        XCTAssertTrue(renamed.ok)
        XCTAssertEqual(renamed.title, "Git continue workflow")
        XCTAssertFalse(renamed.cleared)
        XCTAssertEqual(renamed.nativeSynced, true)
    }
}

// MARK: - Thread-Safe Mock URLProtocol

private final class MockThinkURLProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var handler: (@Sendable (URLRequest) throws -> (HTTPURLResponse, Data))?

    static func setHandler(_ newHandler: @escaping @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)) {
        lock.withLock {
            handler = newHandler
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let current = Self.lock.withLock { Self.handler }
        guard let current else {
            client?.urlProtocol(self, didFailWithError: URLError(.unknown))
            return
        }
        do {
            let (response, data) = try current(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

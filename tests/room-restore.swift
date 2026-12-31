// From think/, in zsh after swift build --package-path ios/Packages/ThinkCore
// core=$(swift build --show-bin-path --package-path ios/Packages/ThinkCore)
// setopt extendedglob
// work=$(mktemp -d)
// testbin="$work/room-restore-$(uuidgen)"
// xcrun swiftc -swift-version 6 -parse-as-library -whole-module-optimization -num-threads 1 -I "$core" "$core/ThinkCore.o" native/*.swift glass/*.swift wand-macos/DereksWand/{Views,Services}/*.swift wand-macos/DereksWand/App/*.swift~*DereksWandMacApp.swift tests/room-restore.swift -o "$testbin" && "$testbin"
import Foundation
import Observation
import os
import ThinkCore

/// Hold exactly one request while the store handles the user's next action.
private final class Desk: URLProtocol, @unchecked Sendable {
    static let gate = OSAllocatedUnfairLock(initialState: (delay: String?.none, held: Desk?.none))
    static let remote = OSAllocatedUnfairLock(initialState: (version: "start", body: String?.none, reads: 0))
    static let saved = "new:\(UUID().uuidString):/work"
    static let drafts = """
    {"session:codex:old":{"text":"keep this reply","updatedAt":1},
     "\(saved)":{"text":"unsent","updatedAt":1},"new:/work":{"text":"legacy","updatedAt":1}}
    """

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let paused = Self.gate.withLock { gate in
            guard request.url?.path == gate.delay else { return false }
            gate = (nil, self)
            return true
        }
        if !paused { reply() }
    }

    func reply(accepted: Bool = false) {
        let url = request.url!
        let body: String
        var status = 200
        switch url.path {
        case "/api/runs/live/stream":
            body = "event: queue_updated\ndata: {\"queue\":[{\"id\":\"next\",\"prompt\":\"Later\"}]}\n\n"
            client!.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200,
                httpVersion: nil, headerFields: ["Content-Type": "text/event-stream"])!, cacheStoragePolicy: .notAllowed)
            client!.urlProtocol(self, didLoad: Data(body.utf8))
            return
        case "/api/sessions/codex/other/archive":
            body = #"{"ok":true,"archivedCount":1}"#
        case "/api/sessions/codex/other/unarchive":
            precondition(Desk.gate.withLock { $0.held == nil }, "Undo reached the server before Archive finished")
            body = #"{"ok":true,"archivedCount":0}"#
        case "/api/bootstrap":
            body = """
            {"folders":[{"name":"Work","path":"/work","isRoot":true}],
             "engines":[{"id":"codex","ok":true}],"drafts":\(Self.drafts)}
            """
        case "/api/sessions":
            let version = Self.remote.withLock { $0.version }
            body = #"{"draftVersion":"\#(version)","sessions":[{"id":"old","engine":"codex"},{"id":"other","engine":"codex"}]}"#
        case "/api/sessions/codex/old", "/api/sessions/codex/other":
            body = #"{"engine":"codex","id":"\#(url.lastPathComponent)"}"#
        case "/api/runs/new":
            body = #"{"run":{"runId":"new","engine":"codex","sessionId":"other","status":"done"}}"#
        case "/api/attachments":
            body = #"{"ok":true,"attachment":{"id":"\#(UUID().uuidString)","name":"attachment"}}"#
        case "/api/charms": body = #"{"charms":[]}"#
        case "/api/charms/analyze": body = #"{"tokens":[],"warnings":[]}"#
        case "/api/tray": body = #"{"quotes":[]}"#
        case let path where path.hasPrefix("/api/drafts/") && request.httpMethod == "DELETE": body = "{}"
        case "/api/drafts":
            body = Self.remote.withLock { state in
                guard request.httpMethod == "GET" else { return "{}" }
                state.reads += 1
                return state.body ?? #"{"draftVersion":"start","drafts":\#(Self.drafts)}"#
            }
        case "/api/chat/send" where accepted:
            body = #"{"runId":"new","sessionId":"old","engine":"codex"}"#
        case "/api/chat/send":
            status = 409
            body = #"{"draftConflict":true,"error":"This draft changed."}"#
        case "/api/runs/new/queue": body = #"{"ok":true,"runId":"new","delivery":"queued"}"#
        case "/api/health", "/api/cartrip": body = #"{"ok":true}"#
        default: fatalError("Unexpected request \(url)")
        }
        client!.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status,
            httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client!.urlProtocol(self, didLoad: Data(body.utf8))
        client!.urlProtocolDidFinishLoading(self)
    }
}

@main @MainActor
struct RoomRestore {
    static func wait(for what: String, until ready: () -> Bool) async {
        let deadline = ContinuousClock.now + .seconds(5)
        while !ready() {
            precondition(.now < deadline, "Timed out waiting for \(what)")
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    static func pause(_ store: ThinkAppStore, at path: String) async -> () async -> Void {
        Desk.gate.withLock { $0.delay = path }
        let loading = Task {
            switch path {
            case "/api/drafts": await store.resumeFromBackground(forceReattach: false)
            case "/api/runs/new": await store.reconcileOpenRoomOrRun(forceReattach: false)
            case "/api/attachments":
                await store.uploadAttachment(data: Data([1]), filename: "1", mimeType: "text/plain", to: store.attachmentTarget())
            default: await store.bootstrap()
            }
        }
        await wait(for: path) { Desk.gate.withLock { $0.held != nil } }
        return {
            let held = Desk.gate.withLock { state in
                defer { state.held = nil }
                return state.held!
            }
            held.reply()
            await loading.value
        }
    }

    static func save(_ store: ThinkAppStore) async {
        store.flushDraftImmediately()
        await wait(for: "draft acknowledgement") { store.pendingDrafts.isEmpty }
    }

    static func checkOtherDevice(_ store: ThinkAppStore) async {
        struct Samples: Decodable {
            struct Sent: Decodable { let key: String; let onDesk, cast, after: DraftRecord }
            let sentDraft: Sent
        }
        let data = try! Data(contentsOf: URL(fileURLWithPath: "tests/fixtures/glass.json"))
        let sample = try! JSONDecoder().decode(Samples.self, from: data).sentDraft
        let key = sample.key
        func remote(_ version: String, _ record: DraftRecord?) {
            let drafts = record.map { [key: $0] } ?? [:]
            let encoded = String(decoding: try! JSONEncoder().encode(drafts), as: UTF8.self)
            let removed = record == nil ? "{\"\(key)\":\(sample.cast.updatedAt)}" : "{}"
            Desk.remote.withLock { state in
                state.version = version
                state.body = #"{"draftVersion":"\#(version)","drafts":\#(encoded),"deletedDrafts":\#(removed)}"#
            }
        }
        await store.startFreshRoom()
        let here = store.currentDraftKey()
        remote("writing", sample.onDesk)
        await store.refreshSessions(silent: true)
        precondition(store.serverDrafts[key] == sample.onDesk)
        let reads = Desk.remote.withLock { $0.reads }
        await store.refreshSessions(silent: true)
        precondition(Desk.remote.withLock { $0.reads } == reads)
        remote("sent", nil)
        await store.resumeDraft(key: key, revision: sample.onDesk.updatedAt)
        precondition(store.currentDraftKey() == here && store.serverDrafts[key] == nil)
        remote("next", sample.after)
        await store.resumeDraft(key: key, revision: sample.onDesk.updatedAt)
        precondition(store.currentDraftKey() == here && store.serverDrafts[key] == sample.after)
        await store.resumeDraft(key: key)
        precondition(store.composer.spell.text == sample.after.text)
        print("A tap on an obsolete card opened neither the sent words nor a replacement")

        var new = sample.after
        new.updatedAt += 1
        new.text = "Edited elsewhere"
        remote("changed", new)
        await store.sendComposer()
        await wait(for: "conflicting Cast to fetch the current draft") { store.composer.spell.text == new.text }
        precondition(store.sendTrouble == nil && store.messages.isEmpty && store.activeRunId == nil)
        print("A conflict fetched the other device’s revision without a retry or a false user message")

        await store.startFreshRoom()
        store.updateField(.spell, "First")
        await save(store)
        let writing = store.currentDraftKey()
        store.activeRunId = "new"
        Desk.gate.withLock { $0.delay = "/api/runs/new/queue" }
        let sending = Task { await store.sendComposer(delivery: "queue") }
        await wait(for: "queued order") { Desk.gate.withLock { $0.held != nil } }
        store.updateField(.spell, "Later")
        await save(store)
        store.updateField(.spell, "")
        let erase = store.pendingDrafts[writing]!
        let held = Desk.gate.withLock { gate in
            defer { gate.held = nil }
            return gate.held!
        }
        held.reply()
        await sending.value
        precondition(store.pendingDrafts[writing] == erase && !store.composer.hasWords)
        await save(store)
        store.activeRunId = nil
        print("A late acknowledgement preserved a later pending erase")
    }

    /// A receipt can clear a reopened editor without taking him back to the sent room.
    static func checkReturn(_ store: ThinkAppStore) async {
        struct Samples: Decodable {
            struct Words: Decodable { let sent, other, later: String }
            let returnToDraft: Words
        }
        let data = try! Data(contentsOf: URL(fileURLWithPath: "tests/fixtures/glass.json"))
        let words = try! JSONDecoder().decode(Samples.self, from: data).returnToDraft
        for change in ["untouched", "edit", "repeat", "upload", "poll before upload", "silent", "dictate", "stay away"] {
            await store.startFreshRoom()
            store.updateField(.spell, words.sent)
            await save(store)
            let first = store.currentDraftKey()
            let revision = store.serverDrafts[first]!.updatedAt
            Desk.gate.withLock { $0.delay = "/api/chat/send" }
            let send = Task { await store.sendComposer() }
            await wait(for: "Cast") { Desk.gate.withLock { $0.held != nil } }
            let receipt = Desk.gate.withLock { gate in
                defer { gate.held = nil }
                return gate.held!
            }
            await store.startFreshRoom()
            store.updateField(.spell, words.other)
            await save(store)
            let other = store.currentDraftKey()
            if change != "stay away" { await store.resumeDraft(key: first) }
            if change == "edit" { store.updateField(.spell, words.later) }
            if change == "repeat" {
                store.updateField(.spell, "")
                store.updateField(.spell, words.sent)
            }
            var finishUpload: (() async -> Void)?
            if change.contains("upload") {
                finishUpload = await pause(store, at: "/api/attachments")
                if change == "poll before upload" {
                    Desk.remote.withLock { state in
                        state.body = #"{"drafts":{},"deletedDrafts":{"\#(first)":\#(revision)}}"#
                    }
                    await store.takeDrafts()
                }
            }
            let recording = change == "silent" || change == "dictate"
            if recording { store.voice.state = .recording }
            receipt.reply(accepted: true)
            if recording {
                // No microphone. Model the sequence in both VoiceEngines.
                store.voice.state = .finalizing
                await Task.yield()
                store.voice.state = .idle
                if change == "dictate" { store.updateField(.spell, words.later) }
            }
            await send.value
            await finishUpload?()
            await save(store)
            await store.takeDrafts()
            let expected = ["edit", "dictate"].contains(change) ? words.later : change == "repeat" ? words.sent : ""
            precondition(store.currentSession == nil && store.activeRunId == nil)
            precondition(store.currentDraftKey() == (change == "stay away" ? other : first))
            precondition(store.composer.spell.text == (change == "stay away" ? words.other : expected), change)
            precondition(store.serverDrafts[other]?.text == words.other)
            await store.startFreshRoom()
            if change.contains("upload") {
                precondition(store.serverDrafts[first]?.attachments.count == 1 && store.serverDrafts[first]?.text == "")
            } else if expected.isEmpty { precondition(store.serverDrafts[first] == nil) }
            else { precondition(store.serverDrafts[first]?.text == expected && store.serverDrafts[first]!.updatedAt > revision) }
            print("Return before receipt · \(change) passed")
        }
    }

    static func checkDelayedCard(_ store: ThinkAppStore) async {
        await store.startFreshRoom()
        store.updateField(.spell, "A card on the Desk")
        await save(store)
        let card = store.currentDraftKey()
        for action in ["file", "speech", "type"] {
            await store.startFreshRoom()
            let here = store.currentDraftKey()
            Desk.gate.withLock { $0.delay = "/api/drafts" }
            let opening = Task { await store.resumeDraft(key: card) }
            await wait(for: "card check") { Desk.gate.withLock { $0.held != nil } }
            let check = Desk.gate.withLock { gate in
                defer { gate.held = nil }
                return gate.held!
            }
            var finish: (() async -> Void)?
            if action == "file" { finish = await pause(store, at: "/api/attachments") }
            if action == "speech" { store.voice.state = .recording }
            if action == "type" { store.updateField(.spell, "Stay here") }
            check.reply()
            await opening.value
            precondition(store.currentDraftKey() == here, action)
            if action == "speech" {
                precondition(store.voice.state == .recording)
                store.voice.state = .idle
            }
            await finish?()
            await save(store)
            if action == "file" { precondition(store.serverDrafts[here]?.attachments.count == 1) }
            print("Writing while a card is checked · \(action) passed")
        }
    }

    static func checkLiveHeader(_ api: ThinkAPIClient) async {
        let store = ThinkAppStore(api: api)
        defer { store.cancelStreamsAndPolls() }
        store.messages = [ChatMessage(role: .user, text: "Still here")]
        let header = OSAllocatedUnfairLock(initialState: "")
        // SwiftUI may draw a room immediately in the queue's willSet callback.
        _ = withObservationTracking {
            store.queuedItems
        } onChange: {
            MainActor.assumeIsolated {
                let title = store.lastUserMessagePreview
                header.withLock { $0 = title }
            }
        }
        store.attachStream(runId: "live", afterEventId: 0)
        await wait(for: "queued message") { store.queuedItems.first?.id == "next" }
        precondition(header.withLock { $0 } == "Still here")
        print("A live queue update let the room header read the latest message")
    }

    static func checkQuickUndo(_ api: ThinkAPIClient) async {
        for edit in [false, true] {
            let store = ThinkAppStore(api: api)
            store.isPaired = false
            let other = SessionSummary(id: "other", engine: "codex", title: "Another room")
            store.sessions = [other]
            store.currentSession = SessionSummary(id: "old", engine: "codex")
            store.composer = TangentDraft(spell: WandDraft(text: "Keep"))
            Desk.gate.withLock { $0.delay = "/api/sessions/codex/other/archive" }
            store.archiveSession(other)
            await wait(for: "Archive") { Desk.gate.withLock { $0.held != nil } }
            let undo = Task { await store.undoLastArchive() }
            await wait(for: "Undo") { store.undoArchiveItem == nil }
            if edit { store.composer.spell.text = "Keep writing" }
            let receipt = Desk.gate.withLock { state in
                defer { state.held = nil }
                return state.held!
            }
            receipt.reply()
            await undo.value
            precondition(store.archivedCount == 0 && store.sessions.map(\.id) == [other.id])
            precondition(store.currentSession?.id == "old" && store.composer.spell.text == (edit ? "Keep writing" : "Keep"))
        }
        print("Undo waited for Archive while the other room stayed open for writing")
    }

    static func main() async {
        // A standalone executable gets its own defaults domain and cannot ask for notifications.
        precondition(Bundle.main.bundleIdentifier == nil)
        let domain = ProcessInfo.processInfo.processName
        precondition(UserDefaults.standard.persistentDomain(forName: domain)?.isEmpty != false)
        defer { UserDefaults.standard.removePersistentDomain(forName: domain) }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Desk.self]
        let session = URLSession(configuration: config)
        let api = ThinkAPIClient(serverURL: URL(string: "https://wand.invalid")!, session: session)
        defer { session.invalidateAndCancel() }
        await checkLiveHeader(api)
        await checkQuickUndo(api)

        for path in ["/api/sessions", "/api/bootstrap"] {
            // The separate draft cards are selectable as soon as bootstrap returns.
            var choices = ["before typing", "after typing", "other", "restore", "old link"]
            if path == "/api/sessions" { choices.append("resume draft") }
            for choice in choices {
                let store = ThinkAppStore(api: api)
                defer { store.cancelStreamsAndPolls() }
                store.saveLastOpenedSession(SessionSummary(id: "old", engine: "codex", cwd: "/work"))
                let finish = await pause(store, at: path)
                switch choice {
                case "restore": break
                case "other": await store.openRoom(engine: "codex", id: "other")
                case "old link": await store.openRoom(engine: "codex", id: "old")
                case "resume draft": await store.resumeDraft(key: Desk.saved)
                default:
                    await store.startFreshRoom()
                    if choice == "after typing" { store.updateField(.spell, "G") }
                }
                let chosenKey = store.currentDraftKey()
                await finish()
                precondition(!store.isOffline && store.selectedFolder?.path == "/work" && store.selectedEngineId == "codex")
                switch choice {
                case "restore", "old link":
                    precondition(store.currentSession?.id == "old" && store.composer.spell.text == "keep this reply")
                case "other":
                    precondition(store.currentSession?.id == "other")
                case "resume draft":
                    precondition(store.currentDraftKey() == Desk.saved && store.composer.spell.text == "unsent")
                default:
                    precondition(store.currentSession == nil, "Startup reopened a room \(choice)")
                    if choice == "before typing" { store.updateField(.spell, "G") }
                    let key = store.currentDraftKey()
                    precondition(key == chosenKey && key.hasPrefix("new:") && store.composer.spell.text == "G")
                    precondition(store.serverDrafts[key]?.text == "G")
                    precondition(store.serverDrafts["session:codex:old"]?.text == "keep this reply")
                    await save(store)
                }
                print("\(path) returned · \(choice) passed")
            }
        }

        let store = ThinkAppStore(api: api)
        defer { store.cancelStreamsAndPolls() }
        await store.bootstrap()
        await store.startFreshRoom()
        let first = store.currentDraftKey()
        precondition(!store.composer.hasWords)
        store.updateField(.spell, "first")
        await store.startFreshRoom()
        let second = store.currentDraftKey()
        precondition(!store.composer.hasWords && second != first)
        store.updateField(.spell, "second")
        await save(store)
        for (key, words) in [(first, "first"), ("new:/work", "legacy"), (second, "second"), (Desk.saved, "unsent")] {
            await store.resumeDraft(key: key)
            precondition(store.currentDraftKey() == key && store.selectedFolder?.path == "/work")
            precondition(store.composer.spell.text == words && store.currentSession == nil)
        }
        print("Two new drafts and a legacy draft in one folder passed")

        let reopened = ThinkAppStore(api: api)
        defer { reopened.cancelStreamsAndPolls() }
        let finish = await pause(reopened, at: "/api/sessions")
        await finish()
        precondition(reopened.currentDraftKey() == Desk.saved && reopened.composer.spell.text == "unsent")
        print("Startup restored the chosen unsent draft")

        for words in ["newer", ""] {
            let finish = await pause(reopened, at: "/api/drafts")
            reopened.updateField(.spell, words)
            await save(reopened)
            await finish()
            precondition(reopened.composer.spell.text == words)
            precondition(reopened.serverDrafts[Desk.saved]?.text == (words.isEmpty ? nil : words))
        }
        print("A stale read preserved both the acknowledged edit and the deletion")

        await reopened.startFreshRoom()
        let writing = reopened.currentDraftKey()
        reopened.activeRunId = "new"
        let identify = await pause(reopened, at: "/api/runs/new")
        reopened.updateField(.spell, "later")
        await identify()
        precondition(reopened.currentSession?.id == "other" && !reopened.composer.hasWords)
        precondition(reopened.serverDrafts[writing]?.text == "later")
        precondition(reopened.serverDrafts["session:codex:other"] == nil)
        await reopened.resumeDraft(key: writing)
        precondition(reopened.composer.spell.text == "later")
        print("A delayed session ID left the following edit with its original draft")

        let target = reopened.attachmentTarget()
        let finishFile = await pause(reopened, at: "/api/attachments")
        await reopened.startFreshRoom()
        reopened.updateField(.spell, "elsewhere")
        await finishFile()
        await reopened.uploadAttachment(data: Data([2]), filename: "2", mimeType: "text/plain", to: target)
        await save(reopened)
        precondition(reopened.pendingAttachments.isEmpty && reopened.composer.spell.text == "elsewhere")
        await reopened.resumeDraft(key: writing)
        precondition(reopened.pendingAttachments.count == 2 && reopened.composer.spell.text == "later")
        let cancelFile = await pause(reopened, at: "/api/attachments")
        reopened.removePendingAttachment(id: reopened.pendingAttachments.last!.id)
        await cancelFile()
        await save(reopened)
        precondition(reopened.serverDrafts[writing]?.attachments.count == 2)
        print("Both files followed the original draft, and a cancelled upload stayed cancelled")
        await checkOtherDevice(reopened)
        await checkReturn(reopened)
        await checkDelayedCard(reopened)
    }
}

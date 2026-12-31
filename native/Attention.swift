import CryptoKit
import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

extension Notification.Name {
    static let attentionActive = Notification.Name("app.attentionActive")
}

/// A POST must end at the paired Mac, never at a redirect destination.
private final class NoAttentionRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum AttentionTransport {
    static func request(for base: URL, token: String?, data: Data) -> URLRequest? {
        guard var url = URLComponents(url: base, resolvingAgainstBaseURL: false),
              let host = url.host?.lowercased(), !host.isEmpty, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, url.path == "" || url.path == "/" else { return nil }
        let loopback = ["localhost", "127.0.0.1", "[::1]"].contains(host)
        guard (url.scheme == "https" && token?.isEmpty == false)
                || (loopback && url.scheme == "http") else { return nil }
        url.path = ""
        guard let origin = url.string else { return nil }
        url.path = "/api/attention"
        guard let endpoint = url.url else { return nil }
        var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        request.httpMethod = "POST"
        request.httpBody = data
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token, !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return request
    }

    static let network: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.connectionProxyDictionary = [:]
        config.urlCredentialStorage = nil
        config.urlCache = nil
        return URLSession(configuration: config, delegate: NoAttentionRedirects(), delegateQueue: nil)
    }()
}

func attentionHash(_ text: String) -> String {
    let canonical = text.replacingOccurrences(of: "\r\n", with: "\n")
        .replacingOccurrences(of: "\r", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    return SHA256.hash(data: Data(canonical.utf8)).map { String(format: "%02x", $0) }.joined()
}

@MainActor
final class Attention: NSObject, ObservableObject {
    static let shared = Attention()
    typealias Credentials = @MainActor () async -> (URL, String?)?
    #if os(iOS)
    private let platform = "ios"
    #else
    private let platform = "mac"
    #endif
    private var credentials: Credentials?
    private var queue: AttentionQueue?
    private var app = ""
    private var client = ""
    private var baseScreen = ""
    private var engine: String?
    private var session: String?
    private var presentations: [(id: UUID, name: String)] = []
    private var active = false
    private var sending = false
    private var dirty = false
    private var pending: Task<Void, Never>?
    private var writes: Task<Void, Never>?
    private var retry: TimeInterval = 1
    private var draftKey = ""
    private var draftFields = [String: String]()
    @Published private(set) var status = "Saved privately on this device until your Mac responds."
    @Published private(set) var enabled =
        (UserDefaults.standard.object(forKey: "attentionPaused") as? Bool) == false

    struct Place {
        let screen: String
        let engine: String?
        let session: String?
    }
    var place: Place { Place(screen: screen, engine: engine, session: session) }
    var screen: String { presentations.last?.name ?? baseScreen }
    var overlay: String? { presentations.last?.name }
    var capturing: Bool { enabled && active && queue != nil && !baseScreen.isEmpty && screen != "Private" }

    func start(app: String, credentials: Credentials? = nil) {
        guard queue == nil, !CommandLine.arguments.contains("--snapshot"),
              let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        else { return }
        self.app = app
        self.credentials = credentials
        let prefs = UserDefaults.standard
        client = prefs.string(forKey: "attentionClientID") ?? UUID().uuidString
        prefs.set(client, forKey: "attentionClientID")
        let id = Bundle.main.bundleIdentifier ?? app
        queue = AttentionQueue(file: support.appending(path: "\(id)/Attention/pending.sqlite"))
        let notifications = NotificationCenter.default
        #if os(iOS)
        notifications.addObserver(self, selector: #selector(activate), name: UIApplication.didBecomeActiveNotification, object: nil)
        notifications.addObserver(self, selector: #selector(deactivate), name: UIApplication.willResignActiveNotification, object: nil)
        if UIApplication.shared.applicationState == .active { activate() }
        #else
        notifications.addObserver(self, selector: #selector(activate), name: NSApplication.didBecomeActiveNotification, object: nil)
        notifications.addObserver(self, selector: #selector(deactivate), name: NSApplication.willResignActiveNotification, object: nil)
        AttentionGestures.shared.install()
        if NSApp.isActive { activate() }
        #endif
    }

    func setEnabled(_ value: Bool) {
        guard enabled != value else { return }
        UserDefaults.standard.set(!value, forKey: "attentionPaused")
        enabled = value
        if value {
            if active { activate() }
        } else {
            AttentionRegions.shared.stop()
            pending?.cancel()
            pending = nil
            draftFields = [:]
        }
    }

    /// Pairing is a privacy boundary. The next Mac must not inherit an
    /// earlier pairing's unsent edits.
    func unpair() {
        baseScreen = ""
        engine = nil
        session = nil
        presentations.removeAll()
        draftFields.removeAll()
        pending?.cancel()
        pending = nil
        if let queue {
            let previous = writes
            writes = Task {
                await previous?.value
                try? await queue.acknowledge(through: .max)
            }
        }
    }

    @objc private func activate() {
        active = true
        guard enabled else { return }
        AttentionRegions.shared.start()
        record("focus", target: "foreground")
        NotificationCenter.default.post(name: .attentionActive, object: self)
        retry = 1
        schedule(after: 1)
    }

    @objc private func deactivate() {
        AttentionRegions.shared.stop()
        record("focus", target: "inactive")
        active = false
        pending?.cancel()
        pending = nil
        Task {
            await writes?.value
            if !sending { await flush() }
        }
    }

    func context(screen: String, engine: String? = nil, session: String? = nil) {
        guard screen != baseScreen || self.engine != engine || self.session != session else { return }
        AttentionRegions.shared.leaveAll()
        baseScreen = screen
        self.engine = engine
        self.session = session
        record("screen", target: screen)
    }

    func present(id: UUID, name: String) {
        guard !presentations.contains(where: { $0.id == id }) else { return }
        AttentionRegions.shared.leaveAll()
        presentations.append((id, name))
        record("screen", target: name)
    }

    func dismiss(id: UUID) {
        guard let index = presentations.firstIndex(where: { $0.id == id }) else { return }
        AttentionRegions.shared.leaveAll()
        record("dismiss", target: presentations[index].name)
        presentations.remove(at: index)
        record("screen", target: screen)
    }

    func open(_ url: URL, loaded: Bool = false, message: String? = nil) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return }
        // Never include user info, query, pairing paths, or arbitrary URL schemes.
        let scheme = parts.scheme?.lowercased() ?? "link"
        let host = parts.host ?? ""
        var target = scheme
        if ["http", "https", "file", "link"].contains(scheme) {
            target = host + (parts.path.hasPrefix("/pair") ? "/pair" : parts.path)
            if let label = parts.fragment, label.range(of: #"^[a-zA-Z0-9._-]{1,64}$"#, options: .regularExpression) != nil,
               !parts.path.hasPrefix("/pair") { target += "#" + label }
        }
        record(loaded ? "loaded" : "open", target: target, message: message)
    }

    /// Called before the ordinary draft debounce. Restoring a draft does not
    /// claim the writer edited it. Clearing text and removing quotes do count.
    func draft(_ key: String, fields: [String: String], restored: Bool = false, from source: Place? = nil) {
        guard capturing else { return }
        if key != draftKey {
            draftKey = key
            draftFields = [:]
        }
        for name in Set(draftFields.keys).union(fields.keys).sorted() {
            let now = fields[name] ?? ""
            let removed = fields[name] == nil
            if restored && now.isEmpty { continue }
            if !removed && (draftFields[name] ?? "").utf8.elementsEqual(now.utf8) { continue }
            record(restored ? "snapshot" : "edit", target: name, text: now,
                   detail: ["draft": key, "removed": String(removed)], from: source)
        }
        draftFields = fields
    }

    func record(_ kind: String, target: String = "", text: String? = nil, detail: [String: String] = [:],
                message: String? = nil, from source: Place? = nil) {
        guard capturing, let queue else { return }
        let origin = source ?? place
        let event = AttentionEvent(kind: kind, screen: origin.screen, engine: origin.engine, session: origin.session,
                                   message: message, target: target, text: text, detail: detail)
        let previous = writes
        writes = Task {
            await previous?.value
            do {
                try await queue.append(event)
                if sending { dirty = true }
                schedule(after: retry)
            } catch {
                status = "Couldn’t save this change on this device."
            }
        }
    }

    private func schedule(after seconds: TimeInterval) {
        guard enabled, active, pending == nil, !sending else { return }
        pending = Task {
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            pending = nil
            await flush()
        }
    }

    private func flush() async {
        guard enabled, let queue, !sending else { return }
        sending = true
        dirty = false
        var remaining = false
        defer {
            sending = false
            if remaining || dirty { schedule(after: retry) }
        }
        do {
            // While awaiting the Mac new rows continue to be appended off the main thread.
            repeat {
                guard let batch = try await queue.batch(app: app, platform: platform, client: client) else { break }
                let destination: (URL, String?)?
                if let credentials { destination = await credentials() }
                else { destination = (URL(string: "http://127.0.0.1:4788")!, nil) }
                guard enabled, let (base, token) = destination,
                      let request = AttentionTransport.request(for: base, token: token, data: batch.data)
                else { throw URLError(.userAuthenticationRequired) }
                let (data, response) = try await AttentionTransport.network.data(for: request)
                guard (response as? HTTPURLResponse)?.statusCode == 200,
                      (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["ok"] as? Bool == true
                else { throw URLError(.badServerResponse) }
                try await queue.acknowledge(through: batch.through)
                retry = 1
                status = "Delivered to your Mac at " + Date.now.formatted(date: .omitted, time: .shortened) + "."
            } while enabled && active
        } catch {
            remaining = true
            retry = min(60, max(2, retry * 2))
            status = "Waiting for your Mac. Recent changes are saved on this device."
        }
    }
}

struct AttentionControls: View {
    @ObservedObject private var recorder = Attention.shared
    var body: some View {
        Toggle("Remember taps and draft revisions",
               isOn: Binding(get: { recorder.enabled }, set: recorder.setEnabled))
        Text(recorder.enabled
             ? "This app keeps gestures, what was on screen and drafts, including unsent edits. \(recorder.status)"
             : "Off. Enable to keep a history of gestures and draft edits, including unsent text, on your Mac.")
            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }
}

extension View {
    func attentionScreen(_ name: String) -> some View {
        modifier(AttentionPresentation(name: name))
    }
}

private struct AttentionPresentation: ViewModifier {
    let name: String
    @State private var id = UUID()
    func body(content: Content) -> some View {
        content
            .onAppear { Attention.shared.present(id: id, name: name) }
            .onDisappear { Attention.shared.dismiss(id: id) }
    }
}

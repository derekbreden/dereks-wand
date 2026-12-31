import Foundation
import ThinkCore

/// Loopback-first macOS credential store backed by `UserDefaults`.
/// Defaults `serverURL` to `http://127.0.0.1:4788` (which `server/auth.mjs` auto-trusts on loopback
/// without a `deviceToken`) and avoids macOS legacy login-keychain ACL prompts across local builds.
final class MacCredentialStore: ThinkCredentialStore, @unchecked Sendable {
    static let defaultLoopbackURL = URL(string: "http://127.0.0.1:4788")!

    private let defaults: UserDefaults
    private let urlKey = "wand.mac.serverURL"
    private let tokenKey = "wand.mac.deviceToken"
    private let lock = NSLock()

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if defaults.string(forKey: urlKey) == nil {
            defaults.set(Self.defaultLoopbackURL.absoluteString, forKey: urlKey)
        }
    }

    func loadServerURL() -> URL? {
        lock.withLock {
            if let raw = defaults.string(forKey: urlKey), let url = URL(string: raw) {
                return url
            }
            return Self.defaultLoopbackURL
        }
    }

    func saveServerURL(_ url: URL) throws {
        lock.withLock {
            defaults.set(url.absoluteString, forKey: urlKey)
        }
    }

    func deleteServerURL() throws {
        lock.withLock {
            defaults.set(Self.defaultLoopbackURL.absoluteString, forKey: urlKey)
        }
    }

    func loadDeviceToken() -> String? {
        lock.withLock {
            let val = defaults.string(forKey: tokenKey)?.trimmingCharacters(in: .whitespacesAndNewlines)
            return (val?.isEmpty == false) ? val : nil
        }
    }

    func saveDeviceToken(_ token: String) throws {
        lock.withLock {
            defaults.set(token, forKey: tokenKey)
        }
    }

    func deleteDeviceToken() throws {
        lock.withLock {
            defaults.removeObject(forKey: tokenKey)
        }
    }

    var isLoopbackConfigured: Bool {
        guard let host = loadServerURL()?.host?.lowercased() else { return false }
        return host == "127.0.0.1" || host == "localhost" || host == "::1"
    }
}

/// Builds proxy-free `URLSession` instances so shell `HTTP_PROXY` settings never intercept `127.0.0.1:4788`.
enum DirectLoopbackSession {
    static func makeAPISession() -> URLSession {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.connectionProxyDictionary = [:]
        cfg.timeoutIntervalForRequest = 60
        cfg.timeoutIntervalForResource = 3600
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: cfg)
    }

    static func makeShortSession(timeout: TimeInterval = 25) -> URLSession {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.connectionProxyDictionary = [:]
        cfg.timeoutIntervalForRequest = timeout
        cfg.timeoutIntervalForResource = timeout * 2
        return URLSession(configuration: cfg)
    }
}

/// Prosody response from `GET /api/voice/clips/:id/prosody` for rendering voice clip pitch/energy bars.
struct VoiceClipProsody: Decodable, Sendable, Equatable {
    struct Frame: Decodable, Sendable, Equatable {
        var ms: Double
        var db: Double
        var hz: Double?
    }
    struct Pause: Decodable, Sendable, Equatable {
        var startMs: Double
        var endMs: Double
    }
    var durationMs: Double
    var frames: [Frame]
    var pauses: [Pause]

    static func fetch(clipId: String, serverURL: URL, deviceToken: String?) async -> VoiceClipProsody? {
        guard !clipId.isEmpty else { return nil }
        var comps = URLComponents(url: serverURL, resolvingAgainstBaseURL: false)
        comps?.percentEncodedPath = "/api/voice/clips/\(clipId)/prosody"
        guard let url = comps?.url else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue(ThinkServerPolicy.originHeaderValue(for: serverURL), forHTTPHeaderField: "Origin")
        if let deviceToken, !deviceToken.isEmpty {
            req.setValue("Bearer \(deviceToken)", forHTTPHeaderField: "Authorization")
        }
        let session = DirectLoopbackSession.makeShortSession(timeout: 12)
        guard let (data, resp) = try? await session.data(for: req),
              let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            return nil
        }
        return try? JSONDecoder().decode(VoiceClipProsody.self, from: data)
    }
}

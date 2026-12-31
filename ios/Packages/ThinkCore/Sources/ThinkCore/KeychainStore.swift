import Foundation
import Security

// MARK: - Credential Store Protocol

public protocol ThinkCredentialStore: Sendable {
    func loadServerURL() -> URL?
    func saveServerURL(_ url: URL) throws
    func deleteServerURL() throws

    func loadDeviceToken() -> String?
    func saveDeviceToken(_ token: String) throws
    func deleteDeviceToken() throws

    func clearAll() throws
}

public extension ThinkCredentialStore {
    func clearAll() throws {
        try deleteDeviceToken()
        try deleteServerURL()
    }
}

public enum KeychainError: Error, Sendable, Equatable, LocalizedError {
    case unexpectedStatus(OSStatus)
    case invalidData

    public var errorDescription: String? {
        switch self {
        case .unexpectedStatus(let status):
            return "Keychain operation failed with status \(status)."
        case .invalidData:
            return "Stored keychain item could not be decoded."
        }
    }
}

// MARK: - Device-Only Keychain Store

public struct KeychainStore: ThinkCredentialStore, Sendable {
    public static let defaultService = "com.example.think.credentials"
    public static let serverURLAccount = "think.serverURL"
    public static let deviceTokenAccount = "think.deviceToken"

    public let service: String
    public let accessGroup: String?

    public init(service: String = KeychainStore.defaultService, accessGroup: String? = nil) {
        self.service = service
        self.accessGroup = accessGroup
    }

    public func loadServerURL() -> URL? {
        guard let raw = readString(account: Self.serverURLAccount) else { return nil }
        return URL(string: raw)
    }

    public func saveServerURL(_ url: URL) throws {
        try writeString(url.absoluteString, account: Self.serverURLAccount)
    }

    public func deleteServerURL() throws {
        try deleteItem(account: Self.serverURLAccount)
    }

    public func loadDeviceToken() -> String? {
        readString(account: Self.deviceTokenAccount)
    }

    public func saveDeviceToken(_ token: String) throws {
        try writeString(token, account: Self.deviceTokenAccount)
    }

    public func deleteDeviceToken() throws {
        try deleteItem(account: Self.deviceTokenAccount)
    }

    private func baseQuery(account: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
        ]
        if let accessGroup, !accessGroup.isEmpty {
            query[kSecAttrAccessGroup as String] = accessGroup
        }
        return query
    }

    private func readString(account: String) -> String? {
        var query = baseQuery(account: account)
        query[kSecReturnData as String] = kCFBooleanTrue
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    private func writeString(_ value: String, account: String) throws {
        guard let data = value.data(using: .utf8) else {
            throw KeychainError.invalidData
        }

        var addQuery = baseQuery(account: account)
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

        let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
        if addStatus == errSecSuccess {
            return
        }

        if addStatus == errSecDuplicateItem {
            let matchQuery = baseQuery(account: account)
            let attributesToUpdate: [String: Any] = [
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            let updateStatus = SecItemUpdate(matchQuery as CFDictionary, attributesToUpdate as CFDictionary)
            guard updateStatus == errSecSuccess else {
                throw KeychainError.unexpectedStatus(updateStatus)
            }
            return
        }

        throw KeychainError.unexpectedStatus(addStatus)
    }

    private func deleteItem(account: String) throws {
        let query = baseQuery(account: account)
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError.unexpectedStatus(status)
        }
    }
}

// MARK: - In-Memory Credential Store (Tests & Previews)

public final class InMemoryCredentialStore: ThinkCredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var serverURL: URL?
    private var deviceToken: String?

    public init(serverURL: URL? = nil, deviceToken: String? = nil) {
        self.serverURL = serverURL
        self.deviceToken = deviceToken
    }

    public func loadServerURL() -> URL? {
        lock.withLock { serverURL }
    }

    public func saveServerURL(_ url: URL) throws {
        lock.withLock { serverURL = url }
    }

    public func deleteServerURL() throws {
        lock.withLock { serverURL = nil }
    }

    public func loadDeviceToken() -> String? {
        lock.withLock { deviceToken }
    }

    public func saveDeviceToken(_ token: String) throws {
        lock.withLock { deviceToken = token }
    }

    public func deleteDeviceToken() throws {
        lock.withLock { deviceToken = nil }
    }
}

// MARK: - Server URL Security Policy

public enum ThinkServerPolicy: Sendable {
    public enum ValidationError: Error, Sendable, Equatable, LocalizedError {
        case invalidURL
        case missingHost
        case unsupportedScheme(String)
        case insecurePublicHost(String)
        case disallowedComponents

        public var errorDescription: String? {
            switch self {
            case .invalidURL:
                return "Server URL is invalid."
            case .missingHost:
                return "Server URL must include a host."
            case .unsupportedScheme(let scheme):
                return "Unsupported URL scheme: \(scheme)."
            case .insecurePublicHost(let host):
                return "Plain HTTP is only allowed for localhost, .local, or private LAN addresses (not \(host))."
            case .disallowedComponents:
                return "Server URL must not include credentials, query parameters, or fragments."
            }
        }
    }

    public static func validateAndNormalize(_ rawInput: String) throws -> URL {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let url = URL(string: trimmed) else {
            throw ValidationError.invalidURL
        }
        return try validateAndNormalize(url)
    }

    public static func validateAndNormalize(_ url: URL) throws -> URL {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw ValidationError.invalidURL
        }

        guard let scheme = components.scheme?.lowercased(), !scheme.isEmpty else {
            throw ValidationError.invalidURL
        }

        guard scheme == "https" || scheme == "http" else {
            throw ValidationError.unsupportedScheme(scheme)
        }

        // Disallow userinfo, query, and fragment
        if components.user != nil || components.password != nil || components.query != nil || components.fragment != nil {
            throw ValidationError.disallowedComponents
        }

        // Also catch empty `?` or `#` suffixes that URLComponents leaves as empty strings
        let rawString = url.absoluteString
        if rawString.contains("?") || rawString.contains("#") || rawString.contains("@") {
            throw ValidationError.disallowedComponents
        }

        guard let rawHost = components.host, !rawHost.isEmpty else {
            throw ValidationError.missingHost
        }

        let lowerHost = rawHost.lowercased()
        if scheme == "http" && !isPrivateOrLocalHost(lowerHost) {
            throw ValidationError.insecurePublicHost(lowerHost)
        }

        // Reject arbitrary non-root paths (allow empty path or "/")
        if !components.path.isEmpty && components.path != "/" {
            throw ValidationError.disallowedComponents
        }

        var normalized = URLComponents()
        normalized.scheme = scheme
        normalized.host = lowerHost
        normalized.port = components.port

        guard let result = normalized.url else {
            throw ValidationError.invalidURL
        }
        return result
    }

    public static func isAllowed(_ url: URL) -> Bool {
        (try? validateAndNormalize(url)) != nil
    }

    public static func isPrivateOrLocalHost(_ host: String) -> Bool {
        let clean = host
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))

        guard !clean.isEmpty else { return false }

        if clean == "localhost" || clean == "::1" {
            return true
        }

        if clean.hasSuffix(".local") && clean.count > ".local".count && !clean.hasPrefix(".") {
            return true
        }

        if let ipv4 = parseIPv4(clean) {
            let (a, b, _, _) = ipv4
            // Loopback: 127.0.0.0/8
            if a == 127 { return true }
            // RFC 1918: 10.0.0.0/8
            if a == 10 { return true }
            // RFC 1918: 172.16.0.0/12 (172.16.0.0 – 172.31.255.255)
            if a == 172 && (16...31).contains(b) { return true }
            // RFC 1918: 192.168.0.0/16
            if a == 192 && b == 168 { return true }
        }

        return false
    }

    /// Formats a clean `Origin` header value (`scheme://host[:port]`) for a validated server URL.
    public static func originHeaderValue(for serverURL: URL) -> String {
        guard let components = URLComponents(url: serverURL, resolvingAgainstBaseURL: false),
              let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased() else {
            return serverURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        }
        let formattedHost = host.contains(":") ? "[\(host)]" : host
        if let port = components.port {
            let isDefaultPort = (scheme == "https" && port == 443) || (scheme == "http" && port == 80)
            if !isDefaultPort {
                return "\(scheme)://\(formattedHost):\(port)"
            }
        }
        return "\(scheme)://\(formattedHost)"
    }

    private static func parseIPv4(_ host: String) -> (UInt8, UInt8, UInt8, UInt8)? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var octets: [UInt8] = []
        octets.reserveCapacity(4)
        for part in parts {
            guard !part.isEmpty, part.allSatisfy(\.isASCII), part.allSatisfy(\.isNumber),
                  let val = UInt8(part) else {
                return nil
            }
            octets.append(val)
        }
        return (octets[0], octets[1], octets[2], octets[3])
    }
}

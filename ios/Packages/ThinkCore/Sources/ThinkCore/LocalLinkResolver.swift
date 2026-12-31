import Foundation

/// Resolves Mac-local links (`http://localhost:4777/{dev,brain,codex}/...`,
/// `file:///Users/<user>/{Developer,.gemini/antigravity/brain,.gemini/antigravity-cli/brain,.codex/visualizations}/...`,
/// or relative `/api/local/...`) into authenticated Think server `/api/local/{dev,brain,brain-cli,codex,shown}/...` URLs.
public enum LocalLinkResolver: Sendable {
    public struct ResolvedLocalLink: Sendable, Equatable {
        public let apiPath: String
        public let serverURL: URL
        public let filename: String
        public let isWebPreview: Bool

        public init(apiPath: String, serverURL: URL, filename: String, isWebPreview: Bool) {
            self.apiPath = apiPath
            self.serverURL = serverURL
            self.filename = filename
            self.isWebPreview = isWebPreview
        }

        /// What to call it. "tesla-lid-shut.html" reads as "Tesla lid shut", the way the Mac writes it.
        /// Anything but a page keeps the name it has on disk.
        public var name: String {
            guard isWebPreview, ["", "html", "htm"].contains((filename as NSString).pathExtension.lowercased()) else { return filename }
            var path = serverURL.path as NSString
            if path.lastPathComponent.lowercased().hasPrefix("index.htm") { path = path.deletingLastPathComponent as NSString }
            let words = (path.lastPathComponent as NSString).deletingPathExtension
                .replacingOccurrences(of: "[-_]+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
            return words.isEmpty ? filename : words.prefix(1).uppercased() + words.dropFirst()
        }
    }

    public static func resolve(_ rawURL: URL, against serverBaseURL: URL) -> ResolvedLocalLink? {
        guard let apiPathAndSuffix = mapToLocalApiPath(rawURL) else {
            return nil
        }

        guard var baseComps = URLComponents(url: serverBaseURL, resolvingAgainstBaseURL: false) else {
            return nil
        }
        baseComps.percentEncodedPath = apiPathAndSuffix.percentEncodedPath
        baseComps.percentEncodedQuery = apiPathAndSuffix.percentEncodedQuery
        baseComps.fragment = apiPathAndSuffix.fragment

        guard let finalURL = baseComps.url else { return nil }
        let pathOnly = finalURL.path
        let filename = (pathOnly as NSString).lastPathComponent
        // The Mac hands everything over as a page he can read, except what an iPhone opens better itself.
        let isWebPreview = !opensItself.contains((filename as NSString).pathExtension.lowercased())

        return ResolvedLocalLink(
            apiPath: apiPathAndSuffix.percentEncodedPath,
            serverURL: finalURL,
            filename: filename.isEmpty ? "preview" : filename,
            isWebPreview: isWebPreview
        )
    }

    private static let opensItself = Set((
        "png jpg jpeg gif webp heic heif avif tif tiff bmp ico " + "pdf " + "mp4 mov m4v webm avi mkv " +
        "mp3 m4a wav aac aif aiff caf flac ogg opus " + "doc docx xls xlsx ppt pptx pages numbers key rtf " +
        models.joined(separator: " ")
    ).split(separator: " ").map(String.init))

    /// Most of these an iPhone can't open, so whoever opens one has to ask first.
    public static let models: Set<String> = [
        "usdz", "usd", "usda", "usdc", "reality", "obj", "stl", "ply", "glb", "gltf", "3mf", "step", "stp",
    ]

    /// `/room/<engine>/<id>`, another conversation, on this Mac or written out in full.
    public static func room(_ url: URL, against serverBaseURL: URL? = nil) -> (engine: String, id: String)? {
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        var parts = comps.path.split(separator: "/").map(String.init)
        switch comps.scheme?.lowercased() {
        case nil: guard comps.host == nil else { return nil }
        case "think": if let host = comps.host { parts.insert(host, at: 0) }
        case "http", "https": guard let host = comps.host, host == serverBaseURL?.host else { return nil }
        default: return nil
        }
        guard parts.count == 3, parts[0] == "room" else { return nil }
        return (parts[1], parts[2])
    }

    private struct MappedPath {
        let percentEncodedPath: String
        let percentEncodedQuery: String?
        let fragment: String?
    }

    private static func mapToLocalApiPath(_ url: URL) -> MappedPath? {
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }
        let scheme = comps.scheme?.lowercased() ?? ""

        // 1. Already a Think `/api/local/...` path
        if (scheme == "https" || scheme == "http" || scheme.isEmpty),
           comps.percentEncodedPath.hasPrefix("/api/local/") {
            return MappedPath(
                percentEncodedPath: comps.percentEncodedPath,
                percentEncodedQuery: comps.percentEncodedQuery,
                fragment: comps.fragment
            )
        }

        // 2. Mac `local-url` loopback server (`http://localhost:4777/{dev,brain,codex}/...`)
        if scheme == "http",
           let host = comps.host?.lowercased(),
           (host == "localhost" || host == "127.0.0.1"),
           comps.port == 4777 {
            let p = comps.percentEncodedPath
            for prefix in ["/dev/", "/brain/", "/brain-cli/", "/codex/"] {
                if p.hasPrefix(prefix) || p == String(prefix.dropLast()) {
                    return MappedPath(
                        percentEncodedPath: "/api/local" + p,
                        percentEncodedQuery: comps.percentEncodedQuery,
                        fragment: comps.fragment
                    )
                }
            }
            return nil
        }

        // 3. Mac `file:///Users/<user>/...` links
        if scheme == "file" {
            let filePath = comps.path
            let mappings: [(needle: String, root: String)] = [
                ("/.gemini/antigravity-cli/brain/", "/api/local/brain-cli/"),
                ("/.gemini/antigravity/brain/", "/api/local/brain/"),
                ("/.codex/visualizations/", "/api/local/codex/"),
                ("/Developer/", "/api/local/dev/"),
            ]
            for mapping in mappings {
                if let range = filePath.range(of: mapping.needle) {
                    let remainder = String(filePath[range.upperBound...])
                    guard !remainder.isEmpty else { return nil }
                    let encodedRemainder = remainder
                        .split(separator: "/", omittingEmptySubsequences: false)
                        .map { segment in
                            String(segment).addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? String(segment)
                        }
                        .joined(separator: "/")
                    return MappedPath(
                        percentEncodedPath: mapping.root + encodedRemainder,
                        percentEncodedQuery: comps.percentEncodedQuery,
                        fragment: comps.fragment
                    )
                }
            }
        }

        return nil
    }
}

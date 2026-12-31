import Foundation

public enum ThinkSharedConfig {
  public static let appGroupIdentifier = "group.com.example.think"
  public static let keychainAccessGroup: String? = nil
  public static let urlScheme = "think"
}

public struct PendingShareFile: Codable, Sendable, Equatable {
  public let fileName: String
  public let mimeType: String
  public let relativePath: String

  public init(fileName: String, mimeType: String, relativePath: String) {
    self.fileName = fileName
    self.mimeType = mimeType
    self.relativePath = relativePath
  }
}

public struct PendingSharePayload: Codable, Sendable, Equatable {
  public let id: String
  public let text: String
  public let urlString: String?
  public let files: [PendingShareFile]
  public let createdAt: Date

  public init(
    id: String = UUID().uuidString,
    text: String = "",
    urlString: String? = nil,
    files: [PendingShareFile] = [],
    createdAt: Date = Date()
  ) {
    self.id = id
    self.text = text
    self.urlString = urlString
    self.files = files
    self.createdAt = createdAt
  }
}

public enum SharedShareInbox {
  private static func inboxDirectory() -> URL? {
    guard let container = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: ThinkSharedConfig.appGroupIdentifier
    ) else {
      return nil
    }
    let dir = container.appendingPathComponent("PendingShare", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  public static func stageFile(data: Data, fileName: String, mimeType: String) -> PendingShareFile? {
    guard let dir = inboxDirectory() else { return nil }
    let safeName = fileName.replacingOccurrences(of: "/", with: "_")
    let unique = "\(UUID().uuidString.prefix(8))_\(safeName)"
    let dest = dir.appendingPathComponent(unique)
    do {
      try data.write(to: dest, options: .atomic)
      return PendingShareFile(fileName: safeName, mimeType: mimeType, relativePath: unique)
    } catch {
      return nil
    }
  }

  public static func writePayload(_ payload: PendingSharePayload) -> Bool {
    guard let dir = inboxDirectory() else { return false }
    let manifestURL = dir.appendingPathComponent("payload.json")
    do {
      let encoded = try JSONEncoder().encode(payload)
      try encoded.write(to: manifestURL, options: .atomic)
      return true
    } catch {
      return false
    }
  }

  public static func consumePayload() -> (payload: PendingSharePayload, fileURLs: [(PendingShareFile, URL)])? {
    guard let dir = inboxDirectory() else { return nil }
    let manifestURL = dir.appendingPathComponent("payload.json")
    guard let data = try? Data(contentsOf: manifestURL),
          let payload = try? JSONDecoder().decode(PendingSharePayload.self, from: data) else {
      return nil
    }
    try? FileManager.default.removeItem(at: manifestURL)
    let resolved = payload.files.compactMap { item -> (PendingShareFile, URL)? in
      let url = dir.appendingPathComponent(item.relativePath)
      guard FileManager.default.fileExists(atPath: url.path) else { return nil }
      return (item, url)
    }
    return (payload, resolved)
  }

  public static func cleanupFiles(_ urls: [URL]) {
    for url in urls {
      try? FileManager.default.removeItem(at: url)
    }
  }
}

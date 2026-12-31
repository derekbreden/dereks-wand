import Foundation

#if canImport(ActivityKit)
import ActivityKit

public struct ThinkRunActivityAttributes: ActivityAttributes, Sendable {
  public struct ContentState: Codable, Hashable, Sendable {
    public var statusText: String
    public var isRunning: Bool
    public var queuedCount: Int
    public var updatedAt: Date

    public init(
      statusText: String,
      isRunning: Bool,
      queuedCount: Int = 0,
      updatedAt: Date = Date()
    ) {
      self.statusText = statusText
      self.isRunning = isRunning
      self.queuedCount = queuedCount
      self.updatedAt = updatedAt
    }
  }

  public var runId: String
  public var sessionId: String
  public var engine: String
  public var engineLabel: String
  public var repoName: String
  public var roomTitle: String
  public var startedAt: Date

  public init(
    runId: String,
    sessionId: String,
    engine: String,
    engineLabel: String,
    repoName: String,
    roomTitle: String,
    startedAt: Date = Date()
  ) {
    self.runId = runId
    self.sessionId = sessionId
    self.engine = engine
    self.engineLabel = engineLabel
    self.repoName = repoName
    self.roomTitle = roomTitle
    self.startedAt = startedAt
  }
}
#endif

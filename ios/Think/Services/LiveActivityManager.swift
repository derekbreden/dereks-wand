@preconcurrency import ActivityKit
import Foundation
import ThinkCore
import UIKit
import UserNotifications

@MainActor
final class LiveActivityManager {
  static let shared = LiveActivityManager()

  private var currentActivity: Activity<ThinkRunActivityAttributes>?
  private var tokenObserveTask: Task<Void, Never>?

  func requestNotificationsAndRegister() {
    Task { @MainActor in
      let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
      guard granted else { return }
      UIApplication.shared.registerForRemoteNotifications()
    }
  }

  func startOrUpdate(
    runId: String,
    sessionId: String,
    engine: String,
    engineLabel: String,
    repoName: String,
    roomTitle: String,
    statusText: String,
    queuedCount: Int,
    client: ThinkAPIClient?
  ) {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }

    let contentState = ThinkRunActivityAttributes.ContentState(
      statusText: statusText.isEmpty ? "Working on Mac…" : statusText,
      isRunning: true,
      queuedCount: queuedCount,
      updatedAt: Date()
    )

    if let existing = currentActivity, existing.attributes.runId == runId {
      Task { @MainActor in
        await existing.update(ActivityContent(state: contentState, staleDate: Date().addingTimeInterval(1800)))
      }
      return
    }

    endAllImmediately()

    let attrs = ThinkRunActivityAttributes(
      runId: runId,
      sessionId: sessionId,
      engine: engine,
      engineLabel: engineLabel,
      repoName: repoName,
      roomTitle: roomTitle.isEmpty ? "Active room" : roomTitle,
      startedAt: Date()
    )

    do {
      let activity = try Activity.request(
        attributes: attrs,
        content: ActivityContent(state: contentState, staleDate: Date().addingTimeInterval(1800)),
        pushType: .token
      )
      currentActivity = activity
      tokenObserveTask?.cancel()
      if let client {
        tokenObserveTask = Task {
          for await tokenData in activity.pushTokenUpdates {
            let hex = tokenData.map { String(format: "%02x", $0) }.joined()
            try? await client.registerActivityToken(
              runId: runId,
              sessionId: sessionId,
              engine: engine,
              pushToken: hex
            )
          }
        }
      }
    } catch {
      // Fallback without pushType if APNs entitlement isn't provisioned yet
      if let activity = try? Activity.request(
        attributes: attrs,
        content: ActivityContent(state: contentState, staleDate: Date().addingTimeInterval(1800)),
        pushType: nil
      ) {
        currentActivity = activity
      }
    }
  }

  func finish(statusText: String = "Reply ready", postLocalNotificationIfBackgrounded: Bool = true, roomTitle: String = "") {
    tokenObserveTask?.cancel()
    tokenObserveTask = nil

    if let existing = currentActivity {
      let finalState = ThinkRunActivityAttributes.ContentState(
        statusText: statusText,
        isRunning: false,
        queuedCount: 0,
        updatedAt: Date()
      )
      Task { @MainActor in
        await existing.end(
          ActivityContent(state: finalState, staleDate: nil),
          dismissalPolicy: .after(Date().addingTimeInterval(90))
        )
      }
      currentActivity = nil
    }

    if postLocalNotificationIfBackgrounded && UIApplication.shared.applicationState != .active {
      let content = UNMutableNotificationContent()
      content.title = "Dereks Wand · \(statusText)"
      content.body = roomTitle.isEmpty ? "Your agent finished on Mac." : roomTitle
      content.sound = .default
      let req = UNNotificationRequest(identifier: "think-done-\(UUID().uuidString)", content: content, trigger: nil)
      UNUserNotificationCenter.current().add(req)
    }
  }

  func endAllImmediately() {
    tokenObserveTask?.cancel()
    tokenObserveTask = nil
    currentActivity = nil
    for act in Activity<ThinkRunActivityAttributes>.activities {
      Task { @MainActor in await act.end(nil, dismissalPolicy: .immediate) }
    }
  }
}

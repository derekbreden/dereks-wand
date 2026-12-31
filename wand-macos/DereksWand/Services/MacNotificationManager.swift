import AppKit
import Foundation
@preconcurrency import UserNotifications

@MainActor
final class MacNotificationManager {
    static let shared = MacNotificationManager()
    private var authorized = false

    private init() {}

    func requestAuthorizationIfNeeded() {
        guard Bundle.main.bundleIdentifier != nil else { return }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            Task { @MainActor in
                self.authorized = granted
            }
        }
    }

    func updateDockBadge(runningCount: Int) {
        NSApp?.dockTile.badgeLabel = runningCount > 0 ? "\(runningCount)" : nil
    }

    func notifyRunFinished(roomTitle: String, statusText: String) {
        guard NSApp?.isActive == false, authorized else { return }
        let content = UNMutableNotificationContent()
        content.title = roomTitle.isEmpty ? "Dereks Wand" : roomTitle
        content.body = statusText
        content.sound = .default
        let req = UNNotificationRequest(
            identifier: "wand-done-\(UUID().uuidString)",
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(req)
    }
}

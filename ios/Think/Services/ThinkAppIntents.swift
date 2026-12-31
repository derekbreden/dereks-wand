import AppIntents
import Foundation

extension Notification.Name {
  static let thinkTriggerQuickVoice = Notification.Name("com.example.think.quickVoice")
  static let thinkOpenDesk = Notification.Name("com.example.think.openDesk")
}

struct StartVoiceNoteIntent: AppIntent {
  static let title: LocalizedStringResource = "Dictate a spell"
  static let description = IntentDescription("Open a fresh Dereks Wand room with live voice dictation immediately active.")
  static let openAppWhenRun: Bool = true

  @MainActor
  func perform() async throws -> some IntentResult {
    NotificationCenter.default.post(name: .thinkTriggerQuickVoice, object: nil)
    return .result()
  }
}

struct OpenThinkDeskIntent: AppIntent {
  static let title: LocalizedStringResource = "Open the Desk"
  static let description = IntentDescription("Jump straight to live Mac rooms on your Desk.")
  static let openAppWhenRun: Bool = true

  @MainActor
  func perform() async throws -> some IntentResult {
    NotificationCenter.default.post(name: .thinkOpenDesk, object: nil)
    return .result()
  }
}

struct ThinkAppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: StartVoiceNoteIntent(),
      phrases: [
        "Ask \(.applicationName)",
        "Voice note in \(.applicationName)",
        "Think out loud with \(.applicationName)",
      ],
      shortTitle: "Dictate a spell",
      systemImageName: "mic.fill"
    )
    AppShortcut(
      intent: OpenThinkDeskIntent(),
      phrases: [
        "Open \(.applicationName) Desk",
        "Check live rooms in \(.applicationName)",
      ],
      shortTitle: "Open Desk",
      systemImageName: "rectangle.stack"
    )
  }
}

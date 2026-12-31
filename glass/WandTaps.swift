import AudioToolbox
import SwiftUI
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Only a local edit or an action can play a tap. Nothing observes the
/// draft, private history, the network or the system keyboard.
@MainActor
final class WandTaps {
  static var shared = WandTaps()
  static let feelKey = "wand.feelTaps"
  static let hearKey = "wand.hearTaps"
  static let typingKey = "wand.includeTyping"

  private let preferences: UserDefaults
  private let impact: () -> Void
  private let tick: () -> Void
  weak var voice: VoiceEngine?

  init(preferences: UserDefaults, impact: @escaping () -> Void, tick: @escaping () -> Void) {
    self.preferences = preferences
    self.impact = impact
    self.tick = tick
    preferences.register(defaults: [Self.feelKey: true, Self.hearKey: true, Self.typingKey: true])
  }

  private convenience init() {
    // Register the short UI effect once. Leave the audio session, Silent
    // Mode, other apps' audio and the microphone route alone.
    var sound: SystemSoundID = 0
    if let url = Bundle.main.url(forResource: "Tap", withExtension: "wav") {
      AudioServicesCreateSystemSoundID(url as CFURL, &sound)
    }
    #if os(iOS)
    let generator = UIImpactFeedbackGenerator(style: .light)
    let impact = {
      generator.impactOccurred(intensity: 0.65)
      generator.prepare()
    }
    #else
    let impact = {
      NSHapticFeedbackManager.defaultPerformer.perform(.generic, performanceTime: .now)
    }
    #endif
    self.init(preferences: .standard, impact: impact) { [sound] in
      if sound != 0 { AudioServicesPlaySystemSound(sound) }
    }
  }

  var feels: Bool { preferences.bool(forKey: Self.feelKey) }

  func tap(silent: Bool = false, feedback: (() -> Void)? = nil) {
    // Native capture has stopped by the time another action can run in
    // finalizing. The writer can already be typing in the other field.
    if let voice, voice.state == .connecting || voice.state == .recording { return }
    if feels { (feedback ?? impact)() }
    if !silent && preferences.bool(forKey: Self.hearKey) { tick() }
  }

  func key() {
    if preferences.bool(forKey: Self.typingKey) { tap() }
  }

  /// Count committed characters (including composed emoji), line breaks
  /// and deletions once. A replacement with a phrase isn't a run of keys.
  func edit(_ replacement: String, removing length: Int) {
    if replacement.isEmpty ? length > 0 : replacement.dropFirst().isEmpty { key() }
  }
}

// The Book, folder search and rename fields use SwiftUI. Only the editing
// control writes through this binding. Loading a value bypasses it.
extension Binding where Value == String {
  @MainActor var withTaps: Binding<String> {
    Binding(get: { wrappedValue }, set: { next in
      var before = wrappedValue[...], after = next[...]
      while !before.isEmpty && before.first == after.first {
        before.removeFirst()
        after.removeFirst()
      }
      while !before.isEmpty && before.last == after.last {
        before.removeLast()
        after.removeLast()
      }
      WandTaps.shared.edit(String(after), removing: before.utf16.count)
      wrappedValue = next
    })
  }
}

struct TapControls: View {
  @AppStorage(WandTaps.feelKey) private var feel = true
  @AppStorage(WandTaps.hearKey) private var hear = true
  @AppStorage(WandTaps.typingKey) private var typing = true

  private func preview(_ value: Binding<Bool>) -> Binding<Bool> {
    Binding(get: { value.wrappedValue }, set: { enabled in
      value.wrappedValue = enabled
      if enabled { WandTaps.shared.tap() }
    })
  }

  var body: some View {
    Toggle("Feel taps", isOn: preview($feel))
    Toggle("Hear taps", isOn: preview($hear))
    Toggle("Include typing", isOn: preview($typing))
      .disabled(!feel && !hear)
  }
}

/// Keep SwiftUI's hit testing, styles, roles and keyboard shortcuts. A
/// cancelled press, a scroll across a row or a disabled button has no action.
extension Button {
  @MainActor static func wand(role: ButtonRole? = nil, action: @escaping @MainActor () -> Void,
                              @ViewBuilder label: () -> Label) -> Self {
    Button(role: role) {
      WandTaps.shared.tap()
      action()
    } label: { label() }
  }

  @MainActor static func wand(_ title: LocalizedStringKey, role: ButtonRole? = nil,
                              action: @escaping @MainActor () -> Void) -> Self where Label == Text {
    wand(role: role, action: action) { Text(title) }
  }

  @MainActor static func wand<S: StringProtocol>(_ title: S, role: ButtonRole? = nil,
                                                 action: @escaping @MainActor () -> Void) -> Self where Label == Text {
    wand(role: role, action: action) { Text(title) }
  }

  @MainActor static func wand(_ title: LocalizedStringKey, systemImage: String,
                              action: @escaping @MainActor () -> Void) -> Self where Label == SwiftUI.Label<Text, Image> {
    wand(action: action) { SwiftUI.Label(title, systemImage: systemImage) }
  }
}

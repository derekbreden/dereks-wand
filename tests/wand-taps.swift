// Build as in mac-draft-scroll.swift, substituting this file and a fresh executable name.
import AppKit
import SwiftUI
import ThinkCore

@main @MainActor
struct TapChecks {
  static func editors(_ view: NSView) -> [NSTextView] {
    if let editor = view as? NSTextView, editor.isEditable { return [editor] }
    return view.subviews.flatMap(editors)
  }

  static func key(_ text: String, _ code: UInt16, at time: Double, repeat held: Bool = false) -> NSEvent {
    NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: time, windowNumber: 0,
                     context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: held, keyCode: code)!
  }

  static func main() async {
    NSApplication.shared.setActivationPolicy(.prohibited)
    let suite = UUID().uuidString
    let prefs = UserDefaults(suiteName: suite)!
    defer { prefs.removePersistentDomain(forName: suite) }
    var felt = 0, heard = 0
    let taps = WandTaps(preferences: prefs, impact: { felt += 1 }, tick: { heard += 1 })
    WandTaps.shared = taps
    let store = ThinkAppStore()
    taps.voice = store.voice
    for text in ["b", "e", "a", "t", " ", "\n", "👩🏾‍💻"] { taps.edit(text, removing: 0) }
    taps.edit("", removing: 2)
    taps.edit("", removing: 0)
    taps.edit("a pasted line", removing: 0)
    precondition(felt == 8 && heard == 8)
    taps.tap(silent: true)
    precondition(felt == 9 && heard == 8)
    for state in [VoiceEngineState.connecting, .recording] {
      store.voice.state = state
      taps.tap()
      taps.edit("a", removing: 0)
    }
    precondition(felt == 9 && heard == 8)
    store.voice.state = .idle
    prefs.set(false, forKey: WandTaps.feelKey)
    taps.tap()
    prefs.set(false, forKey: WandTaps.hearKey)
    taps.tap()
    precondition(felt == 9 && heard == 9)
    prefs.set(true, forKey: WandTaps.feelKey)
    taps.tap()
    precondition(felt == 10 && heard == 9)
    prefs.set(true, forKey: WandTaps.hearKey)

    prefs.set(false, forKey: WandTaps.typingKey)
    taps.edit("a", removing: 0)
    precondition(felt == 10 && heard == 9)
    taps.tap()
    precondition(felt == 11 && heard == 10)
    prefs.set(true, forKey: WandTaps.typingKey)
    var name = "A1"
    let input = Binding(get: { name }, set: { name = $0 }).withTaps
    input.wrappedValue = "A2"
    input.wrappedValue = "123"
    input.wrappedValue = "123"
    precondition(felt == 12 && heard == 11 && name == "123")

    store.voice.state = .finalizing
    taps.edit("x", removing: 0)
    precondition(felt == 13 && heard == 12)
    store.voice.state = .idle

    let quote = QuoteItem(excerpt: "Quoted words")
    for expanded in [false, true] {
      for reply in [nil, quote] {
        let content = TangentEditor(store: store, focused: .constant(nil), expanded: expanded, quote: reply)
        let host = NSHostingView(rootView: content.frame(width: 816))
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: host.fittingSize),
                              styleMask: .borderless, backing: .buffered, defer: false)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        let fields = editors(host)
        precondition(fields.count == 2)
        for editor in fields {
          editor.delegate = nil // Keep this test off the network.
          window.makeFirstResponder(editor)
          let initial = (felt, heard)
          editor.string = "Restored"
          editor.setSelectedRange(NSRange(location: 8, length: 0))
          editor.insertText(" dictation", replacementRange: editor.selectedRange())
          precondition((felt, heard) == initial)
          for time in [0.0, 0.043, 0.086, 0.380, 0.423, 0.466] {
            editor.keyDown(with: key("3", 20, at: time))
          }
          precondition(editor.string.hasSuffix("333333"))
          editor.keyDown(with: key("\u{7f}", 51, at: 0.5))
          precondition(editor.string.hasSuffix("dictation33333"))
          editor.keyDown(with: key("3", 20, at: 0.6, repeat: true))
          precondition(felt == initial.0 + 7 && heard == initial.1 + 7, "Every manual key once")
        }
      }
    }
    print("Independent outputs, voice, direct edits, silence on restore and eight real AppKit editors passed")
  }
}

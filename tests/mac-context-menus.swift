// Build as in mac-draft-scroll.swift, substituting this file and a fresh executable name.
import AppKit
import ThinkCore

@main @MainActor
struct MacContextMenus {
    static func key(_ letter: String, _ modifiers: NSEvent.ModifierFlags = []) -> NSEvent {
        NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 1,
                         windowNumber: 0, context: nil, characters: letter, charactersIgnoringModifiers: letter,
                         isARepeat: false, keyCode: 15)!
    }

    static func check(_ menu: NSMenu, _ expected: [String]) {
        let actions = menu.items.compactMap { $0 as? WandMenuItem }
        precondition(actions.map(\.keyEquivalent) == expected)
        for item in actions {
            let label = item.attributedTitle!
            precondition(item.keyEquivalentModifierMask.isEmpty && label.string == item.title)
            let underlined = (0..<label.length).filter { label.attribute(.underlineStyle, at: $0, effectiveRange: nil) != nil }
            precondition(underlined.count == 1)
            let letter = (item.title as NSString).substring(with: NSRange(location: underlined[0], length: 1))
            precondition(letter.lowercased() == item.keyEquivalent)
            precondition(WandApplication.shortcut(in: menu, for: key(letter)) === item)
        }
    }

    static func read(_ event: NSEvent, mode: RunLoop.Mode = .eventTracking) -> NSEvent? {
        NSApp.postEvent(event, atStart: true)
        return NSApp.nextEvent(matching: .keyDown, until: .distantPast, inMode: mode, dequeue: true)
    }

    static func main() async {
        WandApplication.shared.setActivationPolicy(.prohibited)
        let store = ThinkAppStore()
        let other = SessionSummary(id: "other", engine: "codex", title: "Another room", cwd: "/tmp")
        let current = SessionSummary(id: "current", engine: "codex", title: "Here", running: true)
        store.currentSession = current
        store.composer = TangentDraft(spell: WandDraft(text: "Keep writing"))
        let menu = RoomActions(store: store, room: other).menu()
        check(menu, ["r", "f", "a"])
        check(RoomActions(store: store, room: current).menu(), ["r", "a"])
        let archive = menu.item(withTitle: "Archive")!
        archive.isHidden = true
        precondition(WandApplication.shortcut(in: menu, for: key("a")) == nil)
        archive.isHidden = false
        archive.isEnabled = false
        precondition(WandApplication.shortcut(in: menu, for: key("a")) == nil)

        // Typing, modified keys and Escape belong to AppKit. Only a tracked menu consumes R.
        precondition(read(key("r")) != nil)
        NotificationCenter.default.post(name: NSMenu.didBeginTrackingNotification, object: menu)
        precondition(read(key("r"), mode: .default) != nil)
        for flags: NSEvent.ModifierFlags in [.command, .control, .option, .function] {
            precondition(read(key("r", flags)) != nil)
        }
        precondition(read(key("\u{1b}")) != nil && read(key("x")) != nil)
        precondition(read(key("R", .shift)) == nil)
        NotificationCenter.default.post(name: NSMenu.didEndTrackingNotification, object: menu)
        precondition(read(key("r")) != nil)
        await Task.yield()
        precondition(store.renameTarget?.sessionId == other.id && store.currentSession?.id == current.id)
        precondition(store.composer.spell.text == "Keep writing")

        let delegate = QuotingDelegate()
        var selections = [String]()
        delegate.quoting = Quoting(quote: { selections.append($0) }, acknowledge: { selections.append("word. " + $0) })
        let view = NSTextView()
        view.string = "Quote these words"
        view.setSelectedRange(NSRange(location: 6, length: 5))
        let selected = NSMenu()
        let copy = selected.addItem(withTitle: "Copy", action: nil, keyEquivalent: "c")
        _ = delegate.textView(view, menu: selected, for: key("q"), at: 6)
        check(selected, ["q", "w"])
        precondition(selected.items.last === copy && WandApplication.shortcut(in: selected, for: key("c")) == nil)
        selected.performActionForItem(at: 0)
        selected.performActionForItem(at: 1)
        precondition(selections == ["these", "word. these"])
        view.setSelectedRange(NSRange(location: 6, length: 0))
        check(delegate.textView(view, menu: NSMenu(), for: key("q"), at: 6)!, [])
        print("Underlines, open-menu keys, room targeting, text selection and native commands passed")
    }
}

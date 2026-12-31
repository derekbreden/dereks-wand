import AppKit

/// Only the Wand's own context actions have a single-letter shortcut. Use the same
/// item for mouse, keyboard and VoiceOver, keeping the plain title intact.
@MainActor
final class WandMenuItem: NSMenuItem {
    private let run: () -> Void

    init(_ title: String, key: Character, symbol: String, run: @escaping () -> Void) {
        self.run = run
        let letter = key.lowercased()
        super.init(title: title, action: #selector(choose), keyEquivalent: letter)
        target = self
        keyEquivalentModifierMask = []
        image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        let label = NSMutableAttributedString(string: title)
        let range = (title as NSString).range(of: letter, options: .caseInsensitive)
        precondition(range.location != NSNotFound)
        label.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: range)
        attributedTitle = label
    }

    required init(coder: NSCoder) { fatalError("made in code") }

    @objc private func choose() {
        WandTaps.shared.tap()
        run()
    }
}

extension NSMenu {
    /// The selected words can be in an AppKit text view or in a page in a reply.
    @MainActor func addQuoting(_ quoting: Quoting, selection: @escaping (@escaping (String) -> Void) -> Void) {
        if !items.isEmpty { insertItem(.separator(), at: 0) }
        if let acknowledge = quoting.acknowledge {
            insertItem(WandMenuItem("word.", key: "w", symbol: "wand.and.stars") {
                selection(acknowledge)
            }, at: 0)
        }
        insertItem(WandMenuItem("Quote", key: "q", symbol: "quote.bubble.fill") {
            selection(quoting.quote)
        }, at: 0)
    }
}

/// An open NSMenu reads keys in its own tracking loop, before local sendEvent monitors.
/// Left to AppKit, typing a letter searches the titles instead of performing the action.
final class WandApplication: NSApplication {
    private weak var tracking: NSMenu?

    override init() {
        super.init()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(opening), name: NSMenu.didBeginTrackingNotification, object: nil)
        center.addObserver(self, selector: #selector(closing), name: NSMenu.didEndTrackingNotification, object: nil)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    @objc private func opening(_ note: Notification) { tracking = note.object as? NSMenu }
    @objc private func closing(_ note: Notification) {
        if note.object as? NSMenu === tracking { tracking = nil }
    }

    override func nextEvent(matching mask: NSEvent.EventTypeMask, until expiration: Date?,
                            inMode mode: RunLoop.Mode, dequeue flag: Bool) -> NSEvent? {
        let event = super.nextEvent(matching: mask, until: expiration, inMode: mode, dequeue: flag)
        guard flag, mode == .eventTracking, let event, event.type == .keyDown,
              let menu = tracking, menu.highlightedItem?.submenu == nil,
              let item = Self.shortcut(in: menu, for: event) else { return event }
        guard !event.isARepeat else { return nil }
        menu.cancelTrackingWithoutAnimation()
        // Let AppKit finish closing before opening a sheet or changing the list.
        DispatchQueue.main.async {
            let index = menu.index(of: item)
            if index >= 0, item.isEnabled, !item.isHidden { menu.performActionForItem(at: index) }
        }
        return nil
    }

    static func shortcut(in menu: NSMenu, for event: NSEvent) -> WandMenuItem? {
        guard event.modifierFlags.intersection([.command, .control, .option, .function]).isEmpty,
              let letter = event.charactersIgnoringModifiers?.lowercased(), letter.count == 1 else { return nil }
        return menu.items.first {
            $0 is WandMenuItem && $0.keyEquivalent == letter && $0.isEnabled && !$0.isHidden
        } as? WandMenuItem
    }
}

import AppKit
import SwiftUI
import ThinkCore

/// Moving the keyboard outline doesn't enter the room or replace the draft.
struct DeskButton<Label: View>: View {
    let key: String
    let focus: FocusState<String?>.Binding
    let cursor: String?
    let open: () -> Void
    @ViewBuilder let label: () -> Label
    @State private var hovering = false

    var body: some View {
        let focused = cursor == key
        Button.wand(action: { open() }, label: label)
            .buttonStyle(.plain)
            .contentShape(Rectangle())
            .focusable(interactions: .edit)
            .focused(focus, equals: key)
            .focusEffectDisabled()
            .onHover { hovering = $0 }
            .overlay {
                if focused || hovering {
                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                        .stroke(ThinkTheme.teal.opacity(focused ? 1 : 0.46), lineWidth: focused ? 2 : 1)
                        .allowsHitTesting(false)
                }
            }
            .onKeyPress(keys: [.return, .space], phases: .down) { press in
                guard press.modifiers.intersection([.shift, .command, .option, .control]).isEmpty
                else { return .ignored }
                WandTaps.shared.tap()
                open()
                return .handled
            }
            .id(key)
    }
}

/// Keep the room under the pointer independent of the one open on the right.
struct RoomActions {
    let store: ThinkAppStore
    let room: SessionSummary

    @MainActor func menu() -> NSMenu {
        let menu = NSMenu(title: "Room")
        menu.addItem(WandMenuItem("Rename…", key: "r", symbol: "pencil") {
            store.beginRenameSession(room)
        })
        if let path = room.cwd, !path.isEmpty {
            menu.addItem(WandMenuItem("Reveal Folder in Finder", key: "f", symbol: "folder") {
                store.revealFolderInFinder(path)
            })
        }
        menu.addItem(.separator())
        menu.addItem(WandMenuItem("Archive", key: "a", symbol: "archivebox") {
            store.archiveSession(room)
        })
        return menu
    }
}

/// A native context menu can show a single underlined character in its title.
/// Let the SwiftUI button handle ordinary clicks, scrolling and accessibility.
private struct RoomMenuAnchor: NSViewRepresentable {
    let actions: RoomActions
    let place: Place

    @MainActor final class Place {
        weak var view: Anchor?
        func show() {
            // End the SwiftUI key event before entering AppKit's menu tracking loop.
            DispatchQueue.main.async { [weak view] in view?.show() }
        }
    }

    final class Anchor: NSView {
        var actions: RoomActions?

        override func hitTest(_ point: NSPoint) -> NSView? {
            guard let event = NSApp.currentEvent,
                  event.type == .rightMouseDown || (event.type == .leftMouseDown && event.modifierFlags.contains(.control))
            else { return nil }
            return super.hitTest(point)
        }

        override func rightMouseDown(with event: NSEvent) { show(event) }
        override func mouseDown(with event: NSEvent) { show(event) }

        func show(_ event: NSEvent? = nil) {
            guard let menu = actions?.menu(), window != nil else { return }
            let point = event.map { convert($0.locationInWindow, from: nil) } ?? NSPoint(x: bounds.midX, y: bounds.midY)
            wantsLayer = true
            layer?.cornerRadius = 11
            layer?.borderColor = ThinkTheme.nsTeal.cgColor
            layer?.borderWidth = 1.5
            defer { layer?.borderWidth = 0 }
            menu.popUp(positioning: nil, at: point, in: self)
        }
    }

    func makeNSView(context: Context) -> Anchor { Anchor() }
    func updateNSView(_ view: Anchor, context: Context) {
        place.view = view
        view.actions = actions
    }
}

struct RoomMenu: ViewModifier {
    let actions: RoomActions
    @State private var place = RoomMenuAnchor.Place()

    func body(content: Content) -> some View {
        content
            .overlay(RoomMenuAnchor(actions: actions, place: place).accessibilityHidden(true))
            .accessibilityAction(.showMenu) { place.show() }
            .onKeyPress(phases: .down) { press in
                let modifiers = press.modifiers.intersection([.shift, .command, .option, .control])
                guard ((press.key == .return || press.key.character == "\n") && modifiers == .control) ||
                      (press.key.character.unicodeScalars.first?.value == UInt32(NSF10FunctionKey) && modifiers == .shift)
                else { return .ignored }
                place.show()
                return .handled
            }
    }
}

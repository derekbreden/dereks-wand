// From think/, in zsh after swift build --package-path ios/Packages/ThinkCore
// core=$(swift build --show-bin-path --package-path ios/Packages/ThinkCore)
// setopt extendedglob
// xcrun swiftc -swift-version 6 -parse-as-library -whole-module-optimization -num-threads 1 -I "$core" "$core/ThinkCore.o" native/*.swift glass/*.swift wand-macos/DereksWand/{Views,Services}/*.swift wand-macos/DereksWand/App/*.swift~*DereksWandMacApp.swift tests/mac-draft-scroll.swift -o /tmp/wand-scroll && /tmp/wand-scroll
import AppKit
import SwiftUI
import ThinkCore

@main @MainActor
struct MacDraftScroll {
    static func main() async {
        NSApplication.shared.setActivationPolicy(.prohibited)
        let store = ThinkAppStore()
        let lines = String(repeating: "Long enough to wrap in a narrower editor. ", count: 12)
        let words = String(repeating: lines + "\n\n", count: 5)
        store.composer = TangentDraft(spell: WandDraft(text: words), rambling: WandDraft(text: words))
        let quote = QuoteItem(excerpt: "Quoted words", replyText: words + "\n(\n" + words)

        for expanded in [false, true] {
            for reply in [nil, quote] {
                let content = TangentEditor(store: store, focused: .constant(nil), expanded: expanded, quote: reply)
                let host = NSHostingView(rootView: content.frame(width: 816))
                let window = NSWindow(contentRect: NSRect(origin: .zero, size: host.fittingSize),
                                      styleMask: .borderless, backing: .buffered, defer: false)
                window.contentView = host
                host.layoutSubtreeIfNeeded()
                await Task.yield()
                host.layoutSubtreeIfNeeded()
                let fields = editors(in: host)
                precondition(fields.count == 2)
                for editor in fields {
                    // Exercise AppKit in the actual capped fields without syncing a draft.
                    editor.delegate = nil
                    window.makeFirstResponder(editor)
                    editor.setSelectedRange(NSRange(location: editor.string.utf16.count, length: 0))
                    editor.insertText("New line\u{2028}Last line\n", replacementRange: editor.selectedRange())
                    let height = editor.visibleRect.height
                    precondition(editor.bounds.height > height, "The document stopped at the viewport")
                    precondition(editor.visibleRect.maxY >= editor.bounds.maxY - editor.textContainerInset.height,
                                 "Lost the typing line")
                    editor.scroll(.zero)
                    precondition(editor.visibleRect.minY == 0, "Cannot look back")
                    editor.scroll(NSPoint(x: 0, y: editor.bounds.maxY))
                    precondition(editor.visibleRect.maxY == editor.bounds.maxY, "Cannot scroll to the last line")
                    editor.scroll(.zero)
                    editor.insertText("Here", replacementRange: editor.selectedRange())
                    precondition(editor.visibleRect.maxY >= editor.bounds.maxY - editor.textContainerInset.height,
                                 "Typing did not bring the caret back")
                    precondition(editor.visibleRect.height == height, "Typing changed the capped height")
                }
            }
        }
        print("Scroll and type in Spell and Ramble, main draft and quote, inline and expanded: passed")
    }

    static func editors(in view: NSView) -> [NSTextView] {
        if let editor = view as? NSTextView, editor.isEditable { return [editor] }
        return view.subviews.flatMap { editors(in: $0) }
    }
}

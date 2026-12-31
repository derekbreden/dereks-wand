import AppKit
import SwiftUI
import ThinkCore

struct WordInspection: Identifiable, Equatable {
    var word: String
    var context: String
    var origin: String = "tapped"
    var id: String { word }
}

struct WandEditor: View {
    let store: ThinkAppStore
    let field: ComposeSheetFocus
    let draft: WandDraft
    let placeholder: String
    @Binding var focused: Bool
    var lineLimit: Int? = 6
    @State private var warning: DraftAnalysis.Warning?
    @State private var reason: String?

    /// A click can put the caret in an empty AppKit field before any typing.
    /// Resolve the text view at the time of the menu command, in the key window.
    static var activeField: ComposeSheetFocus? {
        (NSApp.keyWindow?.firstResponder as? WandNSTextView)?.coordinator?.parent.field
    }

    private func handlePaste(_ text: String, replacing range: NSRange) -> Int? {
        store.paste(text, into: field, replacing: range)
    }

    var body: some View {
        let analysis = store.wand.analysis[field] ?? DraftAnalysis()
        let dictating = store.voice.state != .idle && store.voice.target == field.voiceTarget

        VStack(alignment: .leading, spacing: 5) {
            ZStack(alignment: .topLeading) {
                MacDraftTextView(
                    field: field,
                    draft: draft,
                    analysis: analysis,
                    focused: $focused,
                    lineLimit: lineLimit,
                    dictating: dictating,
                    onChange: { store.updateField(field, $0) },
                    onPasteSplit: handlePaste,
                    onPasteAttachment: store.consumePasteboardAttachmentsIfPresent,
                    onInspect: { store.inspectingWord = $0 },
                    onWarn: { warning = $0 },
                    onRead: { reason = $0 },
                    onSubmitShortcut: { delivery in
                        Task { await store.sendComposer(delivery: delivery) }
                    }
                )
                .accessibilityLabel(field.inputLabel)

                if draft.text.isEmpty {
                    Text(placeholder)
                        .font(.system(size: 14.5))
                        .foregroundStyle(ThinkTheme.inkTertiary)
                        .padding(.vertical, 4)
                        .allowsHitTesting(false)
                }
            }
            .frame(maxWidth: .infinity, alignment: .topLeading)

            if let reason {
                Text(reason).font(.callout).foregroundStyle(ThinkTheme.inkSecondary)
            }
            if let first = warning ?? analysis.warnings.first {
                Button.wand {
                    warning = (warning == nil) ? first : nil
                } label: {
                    Label(warning == nil ? first.message : (first.fix ?? first.message), systemImage: "underline")
                        .font(.caption)
                        .lineLimit(warning == nil ? 1 : nil)
                        .foregroundStyle(ThinkTheme.code)
                        .multilineTextAlignment(.leading)
                }
                .buttonStyle(.plain)
            } else if store.wand.unavailable && !draft.text.isEmpty {
                Text("Word hints unavailable").font(.caption).foregroundStyle(ThinkTheme.inkSecondary)
            }

            if let match = draft.firstVoiceChoice {
                HStack(spacing: 6) {
                    Image(systemName: "waveform").font(.caption)
                    ForEach(["I’m a", "Im a", "I am a"], id: \.self) { version in
                        Button.wand(version) {
                            let new = (draft.text as NSString).replacingCharacters(in: match, with: version)
                            store.updateField(field, new)
                        }
                        .buttonStyle(.plain)
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(ThinkTheme.teal.opacity(0.11), in: Capsule())
                    }
                }
                .foregroundStyle(ThinkTheme.teal)
            }
        }
        .onChange(of: draft) { warning = nil; reason = nil }
        .onChange(of: focused) { _, active in
            if active { Attention.shared.record("focus", target: field.attentionField) }
        }
    }
}

private extension WandDraft {
    var firstVoiceChoice: NSRange? {
        let string = text as NSString
        for span in spans where span.origin != .tapped && span.start >= 0 && span.end <= string.length && span.start < span.end {
            let match = string.range(
                of: #"\bI(?:['’]?m| am) a\b"#,
                options: .regularExpression,
                range: NSRange(location: span.start, length: span.end - span.start)
            )
            if match.location != NSNotFound { return match }
        }
        return nil
    }
}

// MARK: - AppKit NSTextView Magic-Word Editor

private struct MacDraftTextView: NSViewRepresentable {
    let field: ComposeSheetFocus
    let draft: WandDraft
    let analysis: DraftAnalysis
    @Binding var focused: Bool
    let lineLimit: Int?
    let dictating: Bool
    let onChange: (String) -> Void
    let onPasteSplit: (String, NSRange) -> Int?
    let onPasteAttachment: (NSPasteboard) -> Bool
    let onInspect: (WordInspection) -> Void
    let onWarn: (DraftAnalysis.Warning) -> Void
    let onRead: (String?) -> Void
    let onSubmitShortcut: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeNSView(context: Context) -> WandTextContainerView {
        let container = WandTextContainerView()
        container.textView.delegate = context.coordinator
        container.textView.coordinator = context.coordinator
        return container
    }

    func updateNSView(_ container: WandTextContainerView, context: Context) {
        let coordinator = context.coordinator
        let changed = coordinator.parent.draft != draft || coordinator.parent.analysis != analysis
        coordinator.parent = self

        let tv = container.textView
        tv.isEditable = !dictating

        let isFirst = (tv.window?.firstResponder === tv)
        if focused != isFirst && !dictating {
            if focused {
                DispatchQueue.main.async { [weak tv] in
                    guard let tv, tv.coordinator?.parent.focused == true, let win = tv.window else { return }
                    win.makeFirstResponder(tv)
                }
            }
        }

        guard !tv.hasMarkedText() else { return }
        let reset = tv.string != draft.text
        if reset {
            let prev = tv.selectedRange()
            tv.string = draft.text
            if dictating {
                tv.setSelectedRange(NSRange(location: draft.text.utf16.count, length: 0))
            } else {
                let clamped = min(prev.location == NSNotFound ? 0 : prev.location, draft.text.utf16.count)
                tv.setSelectedRange(NSRange(location: clamped, length: 0))
            }
        }
        if let caret = coordinator.pasteCaret {
            coordinator.pasteCaret = nil
            tv.setSelectedRange(NSRange(location: min(caret, draft.text.utf16.count), length: 0))
        }

        guard reset || changed || !coordinator.styled else { return }
        coordinator.styled = true
        guard let storage = tv.textStorage else { return }

        let baseFont = NSFont.systemFont(ofSize: 14.5)
        let baseAttrs: [NSAttributedString.Key: Any] = [
            .font: baseFont,
            .foregroundColor: ThinkTheme.nsInk,
        ]
        storage.beginEditing()
        storage.setAttributes(baseAttrs, range: NSRange(location: 0, length: storage.length))

        MarkedWords(draft.text, feedback: analysis, spans: draft.spans)
            .apply(to: storage, font: baseFont, editing: true)
        storage.endEditing()
        if tv.selectedRange().length == 0 {
            tv.typingAttributes = baseAttrs
        }
        container.invalidateIntrinsicContentSize()
        if dictating {
            tv.scrollRangeToVisible(tv.selectedRange())
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: WandTextContainerView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 20, width.isFinite else { return nil }
        // SwiftUI calls sizeThatFits BEFORE updateNSView on state transitions; measure against current draft.text!
        let h = nsView.fittingHeight(forText: draft.text, width: width, lineLimit: lineLimit)
        return CGSize(width: width, height: h)
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: MacDraftTextView
        var styled = false
        var pasteCaret: Int?

        init(parent: MacDraftTextView) {
            self.parent = parent
        }

        func textDidBeginEditing(_ notification: Notification) {
            if !parent.focused { parent.focused = true }
        }

        func textDidEndEditing(_ notification: Notification) {
            if parent.focused { parent.focused = false }
        }

        func textDidChange(_ notification: Notification) {
            guard let tv = notification.object as? WandNSTextView else { return }
            pasteCaret = nil
            styled = false
            parent.onChange(tv.string)
            tv.enclosingContainer?.invalidateIntrinsicContentSize()
        }

        @MainActor
        func handleClickOffset(_ offset: Int) {
            parent.onRead(parent.analysis.tokens.first {
                $0.start <= offset && offset < $0.end && ($0.kind == "implicit" || $0.kind == "keep")
            }?.note)
            if let issue = parent.analysis.warnings.first(where: { $0.start <= offset && offset < $0.end }) {
                parent.onWarn(issue)
            }
            if let token = parent.analysis.tokens.first(where: {
                $0.start <= offset && offset < $0.end && ($0.kind == "charm" || $0.kind == "new")
            }), let word = token.word, !word.isEmpty {
                inspect(word: word, offset: offset)
            }
        }

        @MainActor
        func inspect(word: String, offset: Int) {
            let origin = parent.draft.spans.first { $0.start <= offset && offset < $0.end }?.origin.rawValue ?? "tapped"
            parent.onInspect(WordInspection(word: word, context: parent.draft.text, origin: origin))
        }
    }
}

private final class WandTextContainerView: NSView {
    let scrollView = NSScrollView()
    let textView: WandNSTextView

    override init(frame frameRect: NSRect) {
        let storage = NSTextStorage()
        let lm = NSLayoutManager()
        storage.addLayoutManager(lm)
        let tc = NSTextContainer(containerSize: NSSize(width: 320, height: CGFloat.greatestFiniteMagnitude))
        tc.widthTracksTextView = true
        tc.lineFragmentPadding = 0
        lm.addTextContainer(tc)

        self.textView = WandNSTextView(frame: .zero, textContainer: tc)
        super.init(frame: frameRect)

        textView.enclosingContainer = self
        textView.isRichText = false
        textView.importsGraphics = false
        textView.allowsUndo = true
        textView.drawsBackground = false
        textView.textContainerInset = NSSize(width: 0, height: 4)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        // The line limit sizes the viewport. Let the document grow past it
        // so AppKit can scroll to every line, including a final blank one.
        textView.maxSize.height = CGFloat.greatestFiniteMagnitude
        textView.autoresizingMask = [.width]
        textView.font = NSFont.systemFont(ofSize: 14.5)
        textView.textColor = ThinkTheme.nsInk
        textView.insertionPointColor = ThinkTheme.nsTeal

        textView.isAutomaticSpellingCorrectionEnabled = false
        textView.isContinuousSpellCheckingEnabled = false
        textView.isGrammarCheckingEnabled = false
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isAutomaticTextReplacementEnabled = false
        textView.isAutomaticTextCompletionEnabled = false

        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.hasHorizontalScroller = false
        scrollView.documentView = textView
        scrollView.translatesAutoresizingMaskIntoConstraints = false

        addSubview(scrollView)
        NSLayoutConstraint.activate([
            scrollView.leadingAnchor.constraint(equalTo: leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: trailingAnchor),
            scrollView.topAnchor.constraint(equalTo: topAnchor),
            scrollView.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func fittingHeight(forText currentText: String, width: CGFloat, lineLimit: Int?) -> CGFloat {
        let font = NSFont.systemFont(ofSize: 14.5)
        let insetW = textView.textContainerInset.width * 2
        let insetH = textView.textContainerInset.height * 2
        let availW = max(40, floor(width - insetW - 4))
        let lineH = ceil(font.ascender - font.descender + font.leading) + 4
        let maxLines = CGFloat(lineLimit ?? 22)

        let measuredText = currentText.isEmpty ? " " : (currentText.hasSuffix("\n") ? currentText + " " : currentText)
        let rect = (measuredText as NSString).boundingRect(
            with: NSSize(width: availW, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            attributes: [.font: font]
        )
        let used = ceil(rect.height) + insetH + 6
        return ceil(max(lineH + insetH + 4, min(used, maxLines * lineH + insetH + 6)))
    }
}

private final class WandNSTextView: NSTextView {
    weak var enclosingContainer: WandTextContainerView?
    weak var coordinator: MacDraftTextView.Coordinator?

    // A plain NSTextView takes file drops before the surrounding SwiftUI room
    // and inserts their paths. Accept the file or image here without moving the caret.
    private static let attachments: [NSPasteboard.PasteboardType] = [.fileURL, .png, .tiff]
    override var acceptableDragTypes: [NSPasteboard.PasteboardType] {
        super.acceptableDragTypes + Self.attachments
    }
    override var readablePasteboardTypes: [NSPasteboard.PasteboardType] {
        super.readablePasteboardTypes + Self.attachments
    }

    override func dragOperation(for dragInfo: NSDraggingInfo, type: NSPasteboard.PasteboardType) -> NSDragOperation {
        let board = dragInfo.draggingPasteboard
        if board.canReadObject(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
            || (board.availableType(from: [.string]) == nil && board.availableType(from: [.png, .tiff]) != nil) {
            return dragInfo.draggingSourceOperationMask.intersection(.copy)
        }
        return super.dragOperation(for: dragInfo, type: type)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if coordinator?.parent.onPasteAttachment(sender.draggingPasteboard) == true { return true }
        return super.performDragOperation(sender)
    }

    override func paste(_ sender: Any?) {
        if coordinator?.parent.onPasteAttachment(.general) == true {
            return
        }
        if let str = NSPasteboard.general.string(forType: .string),
           str.utf16.count > 1, str.contains("("),
           let caret = coordinator?.parent.onPasteSplit(str, selectedRange()) {
            coordinator?.pasteCaret = caret
            return
        }
        super.paste(sender)
    }

    // AppKit can send more than one storage/delegate update for one key.
    // Only count a real edit made while handling that key.
    private var typing = false
    override func didChangeText() {
        if typing && !hasMarkedText() {
            typing = false
            WandTaps.shared.key()
        }
        super.didChangeText()
    }

    override func keyDown(with event: NSEvent) {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        // Cmd+Return -> Cast / Steer; Shift+Cmd+Return -> Queue
        if event.keyCode == 36 || event.keyCode == 76 {
            if flags == [.command] {
                WandTaps.shared.tap()
                coordinator?.parent.onSubmitShortcut("default")
                return
            }
            if flags == [.command, .shift] {
                WandTaps.shared.tap()
                coordinator?.parent.onSubmitShortcut("queue")
                return
            }
        }
        typing = isEditable && !event.isARepeat && flags.isDisjoint(with: [.command, .control])
        defer { typing = false }
        super.keyDown(with: event)
    }

    override func mouseUp(with event: NSEvent) {
        super.mouseUp(with: event)
        guard selectedRange().length == 0 else { return }
        let pt = convert(event.locationInWindow, from: nil)
        guard let tc = textContainer, let lm = layoutManager else { return }
        let containerPt = NSPoint(x: pt.x - textContainerOrigin.x, y: pt.y - textContainerOrigin.y)
        var fraction: CGFloat = 0
        let charIdx = lm.characterIndex(for: containerPt, in: tc, fractionOfDistanceBetweenInsertionPoints: &fraction)
        if charIdx < (string as NSString).length {
            coordinator?.handleClickOffset(charIdx)
        }
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let baseMenu = super.menu(for: event) ?? NSMenu()
        let range = selectedRange()
        if range.length > 0, range.location != NSNotFound {
            let ns = string as NSString
            let safe = NSIntersectionRange(range, NSRange(location: 0, length: ns.length))
            if safe.length > 0 {
                let selected = ns.substring(with: safe).trimmingCharacters(in: .whitespacesAndNewlines)
                if !selected.isEmpty && selected.count <= 120 {
                    let item = WandMenuItem("Define “\(selected)”", key: "d", symbol: "book") { [weak self] in
                        self?.coordinator?.inspect(word: selected, offset: safe.location)
                    }
                    if !baseMenu.items.isEmpty { baseMenu.insertItem(.separator(), at: 0) }
                    baseMenu.insertItem(item, at: 0)
                }
            }
        }
        return baseMenu
    }

}

extension MarkedWords {
    @MainActor
    func preview(_ shown: String, size: CGFloat) -> AttributedString {
        let drawing = NSMutableAttributedString(string: text)
        apply(to: drawing, font: .systemFont(ofSize: size), editing: false)
        return AttributedString(preview(shown, drawn: drawing))
    }

    @MainActor
    func apply(to storage: NSMutableAttributedString, font: NSFont, editing: Bool) {
        for mark in marks {
            let range = mark.range
            guard NSMaxRange(range) <= storage.length else { continue }
            let color: NSColor
            switch mark.kind {
            case "implicit":
                storage.removeAttribute(.backgroundColor, range: range)
                storage.addAttributes([.font: NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask),
                                       .foregroundColor: ThinkTheme.nsInkSecondary], range: range)
                continue
            case "keep", "warning":
                let line = mark.kind == "keep" ? ThinkTheme.nsInkSecondary : ThinkTheme.nsCode
                storage.addAttributes([.underlineStyle: NSUnderlineStyle.single.union(.patternDot).rawValue,
                                       .underlineColor: line], range: range)
                continue
            case "voice":
                storage.addAttribute(.backgroundColor, value: ThinkTheme.nsTeal.withAlphaComponent(0.08), range: range)
                continue
            case "charm": color = ThinkTheme.nsTeal
            case "new": color = ThinkTheme.nsChat
            case "persistent": color = ThinkTheme.nsRaw
            case "boundary": color = ThinkTheme.nsCode
            case "aside", "operator": color = ThinkTheme.nsInkSecondary
            default: continue
            }
            storage.addAttribute(.foregroundColor, value: color, range: range)
            if editing {
                storage.addAttribute(.backgroundColor, value: color.withAlphaComponent(mark.kind == "aside" ? 0.06 : 0.11), range: range)
            }
        }
    }
}

import SwiftUI
import ThinkCore
import UIKit

struct WordInspection: Identifiable {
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
  @State private var inspection: WordInspection?
  @State private var warning: DraftAnalysis.Warning?
  @State private var reason: String?

  private func paste(_ text: String, replacing range: NSRange) -> Int? {
    store.paste(text, into: field, replacing: range)
  }

  var body: some View {
    let analysis = store.wand.analysis[field] ?? DraftAnalysis()
    let dictating = store.voice.state != .idle && store.voice.target == field.voiceTarget
    VStack(alignment: .leading, spacing: 5) {
      ZStack(alignment: .topLeading) {
        DraftTextView(draft: draft, analysis: analysis, focused: $focused, lineLimit: lineLimit,
                      dictating: dictating, onChange: { store.updateField(field, $0) }, onPaste: paste,
                      onInspect: { inspection = $0 }, onWarn: { warning = $0 }, onRead: { reason = $0 })
          // Outside the box, so it holds whole lines and cuts none in half.
          .padding(.vertical, 4)
          .accessibilityLabel(field.inputLabel)
        if draft.text.isEmpty {
          Text(placeholder)
            .font(.body)
            .foregroundStyle(ThinkTheme.inkTertiary)
            .padding(.vertical, 4)
            .allowsHitTesting(false)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: lineLimit == nil ? .infinity : nil, alignment: .topLeading)

      if let reason {
        Text(reason).font(.footnote).foregroundStyle(ThinkTheme.inkSecondary)
      }
      if let first = warning ?? analysis.warnings.first {
        Button.wand {
          warning = warning == nil ? first : nil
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
            .font(.subheadline.weight(.medium))
            .padding(.horizontal, 9).padding(.vertical, 5)
            .background(ThinkTheme.teal.opacity(0.1), in: Capsule())
          }
        }
        .foregroundStyle(ThinkTheme.teal)
      }
    }
    .onChange(of: draft) { warning = nil; reason = nil }
    .onChange(of: focused) { _, active in
      if active { Attention.shared.record("focus", target: field.attentionField) }
    }
    .sheet(item: $inspection) { selected in
      NavigationStack {
        CharmSheet(store: store, selection: selected).attentionScreen("Word")
      }
      .presentationDetents([.medium, .large])
      .presentationDragIndicator(.visible)
    }
  }
}

private extension WandDraft {
  var firstVoiceChoice: NSRange? {
    let string = text as NSString
    for span in spans where span.origin != .tapped && span.start >= 0 && span.end <= string.length && span.start < span.end {
      let match = string.range(of: #"\bI(?:['’]?m| am) a\b"#, options: .regularExpression,
                               range: NSRange(location: span.start, length: span.end - span.start))
      if match.location != NSNotFound { return match }
    }
    return nil
  }
}

/// Measures words the way the box draws them, without touching the box he is typing in.
@MainActor private enum Ruler {
  private static let box: UITextView = {
    let box = UITextView()
    box.textContainer.lineFragmentPadding = 0
    box.textContainerInset = .zero
    return box
  }()
  private static var lines: [CGFloat: CGFloat] = [:]

  static func height(_ text: String, width: CGFloat) -> CGFloat {
    box.font = UIFont.preferredFont(forTextStyle: .body)
    box.text = text
    return box.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
  }

  /// From one line to the next. The font's own line height leaves out the space between them.
  static var line: CGFloat {
    let size = UIFont.preferredFont(forTextStyle: .body).pointSize
    if let known = lines[size] { return known }
    let line = (height(String(repeating: "x\n", count: 20) + "x", width: 300) - height("x", width: 300)) / 20
    lines[size] = line
    return line
  }
}

private final class DraftKeyboardView: UITextView {
  // Pasting one letter or cutting a selection can look like a key edit.
  private(set) var usingClipboard = false

  override func paste(_ sender: Any?) {
    usingClipboard = true
    defer { usingClipboard = false }
    super.paste(sender)
  }

  override func cut(_ sender: Any?) {
    usingClipboard = true
    defer { usingClipboard = false }
    super.cut(sender)
  }
}

/// Mutate attributes only. Replacing attributedText on each analysis would reset
/// selection, scroll, the undo stack and partially composed keyboard input.
private struct DraftTextView: UIViewRepresentable {
  let draft: WandDraft
  let analysis: DraftAnalysis
  @Binding var focused: Bool
  let lineLimit: Int?
  let dictating: Bool
  let onChange: (String) -> Void
  let onPaste: (String, NSRange) -> Int?
  let onInspect: (WordInspection) -> Void
  let onWarn: (DraftAnalysis.Warning) -> Void
  let onRead: (String?) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

  func makeUIView(context: Context) -> UITextView {
    let view = DraftKeyboardView()
    view.backgroundColor = .clear
    view.font = UIFont.preferredFont(forTextStyle: .body)
    view.adjustsFontForContentSizeCategory = true
    view.textContainer.lineFragmentPadding = 0
    view.textContainerInset = .zero
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    view.autocorrectionType = .no
    view.autocapitalizationType = .none
    view.spellCheckingType = .no
    view.smartQuotesType = .no
    view.smartDashesType = .no
    view.smartInsertDeleteType = .no
    view.inlinePredictionType = .no
    if #available(iOS 18.0, *) { view.writingToolsBehavior = .none }
    view.alwaysBounceVertical = false
    view.tintColor = UIColor(ThinkTheme.teal)
    view.delegate = context.coordinator
    let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.inspect(_:)))
    tap.delegate = context.coordinator
    tap.cancelsTouchesInView = false
    view.addGestureRecognizer(tap)
    return view
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
    guard let width = proposal.width, width > 0, width.isFinite else { return nil }
    if lineLimit == nil, let height = proposal.height, height.isFinite {
      return CGSize(width: width, height: height)
    }
    let line = Ruler.line
    // Dictated or returned words are measured before they reach the box, so measure the words themselves.
    let needed = uiView.text == draft.text
      ? uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
      : Ruler.height(draft.text, width: width)
    return CGSize(width: width, height: max(line, min(needed, CGFloat(lineLimit ?? 24) * line)))
  }

  func updateUIView(_ view: UITextView, context: Context) {
    let coordinator = context.coordinator
    let changed = coordinator.parent.draft != draft || coordinator.parent.analysis != analysis
    coordinator.parent = self
    view.isEditable = !dictating
    if focused != view.isFirstResponder && !dictating {
      // Never in the middle of drawing. SwiftUI then asks what it is drawing whether it takes the
      // keyboard, and beside a long passage it never stops asking.
      DispatchQueue.main.async { [weak view, weak coordinator] in
        guard let view, let now = coordinator?.parent, !now.dictating, now.focused != view.isFirstResponder else { return }
        if now.focused { view.becomeFirstResponder() } else { view.resignFirstResponder() }
      }
    }
    guard view.markedTextRange == nil else { return }
    let reset = view.text != draft.text
    if reset {
      view.text = draft.text
      if dictating { view.selectedRange = NSRange(location: draft.text.utf16.count, length: 0) }
    }
    if let caret = coordinator.pasteCaret {
      coordinator.pasteCaret = nil
      view.selectedRange = NSRange(location: min(caret, draft.text.utf16.count), length: 0)
    }
    guard reset || changed || !coordinator.styled else { return }
    coordinator.styled = true
    let storage = view.textStorage
    storage.beginEditing()
    let base: [NSAttributedString.Key: Any] = [
      .font: UIFont.preferredFont(forTextStyle: .body),
      .foregroundColor: UIColor(ThinkTheme.ink),
    ]
    storage.setAttributes(base, range: NSRange(location: 0, length: storage.length))

    MarkedWords(draft.text, feedback: analysis, spans: draft.spans)
      .apply(to: storage, font: .preferredFont(forTextStyle: .body), editing: true)
    storage.endEditing()
    // UIKit clears a selection on some versions when typingAttributes changes.
    if view.selectedRange.length == 0 { view.typingAttributes = base }
    view.invalidateIntrinsicContentSize()
    if dictating { view.scrollRangeToVisible(view.selectedRange) }
  }

  final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
    var parent: DraftTextView
    var styled = false
    var pasteCaret: Int?
    init(parent: DraftTextView) { self.parent = parent }
    func textViewDidBeginEditing(_ textView: UITextView) {
      if !parent.focused { parent.focused = true }
    }
    func textViewDidEndEditing(_ textView: UITextView) {
      if parent.focused { parent.focused = false }
    }
    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
      if textView.isFirstResponder, textView.isEditable, !parent.dictating,
         textView.markedTextRange == nil, (textView as? DraftKeyboardView)?.usingClipboard == false,
         textView.undoManager?.isUndoing != true, textView.undoManager?.isRedoing != true {
        WandTaps.shared.edit(text, removing: range.length)
      }
      guard text.utf16.count > 1, text.contains("("),
            let caret = parent.onPaste(text, range) else { return true }
      pasteCaret = caret
      return false
    }
    func textViewDidChange(_ textView: UITextView) {
      pasteCaret = nil
      styled = false
      parent.onChange(textView.text)
      textView.invalidateIntrinsicContentSize()
    }
    /// Comes to rest on a whole line.
    func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint,
                                   targetContentOffset: UnsafeMutablePointer<CGPoint>) {
      let line = Ruler.line
      let end = max(0, scrollView.contentSize.height - scrollView.bounds.height)
      let y = targetContentOffset.pointee.y
      targetContentOffset.pointee.y = y > end - line / 2 ? end : (y / line).rounded() * line
    }
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
      true
    }

    @objc func inspect(_ gesture: UITapGestureRecognizer) {
      WandTaps.shared.tap()
      guard let view = gesture.view as? UITextView,
            view.selectedRange.length == 0,
            let hit = view.characterRange(at: gesture.location(in: view)) else { return }
      let i = view.offset(from: view.beginningOfDocument, to: hit.start)
      parent.onRead(parent.analysis.tokens.first {
        $0.start <= i && i < $0.end && ($0.kind == "implicit" || $0.kind == "keep")
      }?.note)
      if let issue = parent.analysis.warnings.first(where: { $0.start <= i && i < $0.end }) {
        parent.onWarn(issue)
      }
      guard let token = parent.analysis.tokens.first(where: {
        $0.start <= i && i < $0.end && ($0.kind == "charm" || $0.kind == "new")
      }), let word = token.word, !word.isEmpty else { return }
      inspect(word: word, offset: i)
    }

    func inspect(word: String, offset: Int) {
      let origin = parent.draft.spans.first { $0.start <= offset && offset < $0.end }?.origin.rawValue ?? "tapped"
      parent.onInspect(WordInspection(word: word, context: parent.draft.text, origin: origin))
    }

    func textView(_ textView: UITextView, editMenuForTextIn range: NSRange,
                  suggestedActions: [UIMenuElement]) -> UIMenu? {
      let selected = ((textView.text ?? "") as NSString).substring(with: range).trimmingCharacters(in: .whitespacesAndNewlines)
      guard !selected.isEmpty, selected.count <= 120 else { return nil }
      let define = UIAction(title: "Define", image: UIImage(systemName: "book")) { [weak self] _ in
        WandTaps.shared.tap()
        self?.inspect(word: selected, offset: range.location)
      }
      return UIMenu(children: [define] + suggestedActions)
    }
  }
}

/// The draft and the sent words use the same inks. An inferred passage
/// overrides even the tint of a recording. Its spelling stays untouched.
extension MarkedWords {
  @MainActor
  func preview(_ shown: String, size: CGFloat) -> AttributedString {
    let drawing = NSMutableAttributedString(string: text)
    apply(to: drawing, font: .systemFont(ofSize: size), editing: false)
    return AttributedString(preview(shown, drawn: drawing))
  }

  @MainActor
  func apply(to storage: NSMutableAttributedString, font: UIFont, editing: Bool) {
    for mark in marks {
      let range = mark.range
      guard NSMaxRange(range) <= storage.length else { continue }
      let color: UIColor
      switch mark.kind {
      case "implicit":
        storage.removeAttribute(.backgroundColor, range: range)
        storage.addAttributes([.font: UIFont.italicSystemFont(ofSize: font.pointSize),
                               .foregroundColor: UIColor(ThinkTheme.inkSecondary)], range: range)
        continue
      case "keep", "warning":
        let line = mark.kind == "keep" ? ThinkTheme.inkSecondary : ThinkTheme.code
        storage.addAttributes([.underlineStyle: NSUnderlineStyle.single.union(.patternDot).rawValue,
                               .underlineColor: UIColor(line)], range: range)
        continue
      case "voice":
        storage.addAttribute(.backgroundColor, value: UIColor(ThinkTheme.teal).withAlphaComponent(0.08), range: range)
        continue
      case "charm": color = UIColor(ThinkTheme.teal)
      case "new": color = UIColor(ThinkTheme.chat)
      case "persistent": color = UIColor(ThinkTheme.raw)
      case "boundary": color = UIColor(ThinkTheme.code)
      case "aside", "operator": color = UIColor(ThinkTheme.inkSecondary)
      default: continue
      }
      storage.addAttribute(.foregroundColor, value: color, range: range)
      if editing {
        storage.addAttribute(.backgroundColor, value: color.withAlphaComponent(mark.kind == "aside" ? 0.055 : 0.10), range: range)
      }
    }
  }
}

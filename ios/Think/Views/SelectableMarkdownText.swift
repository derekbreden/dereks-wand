import SwiftUI
import ThinkCore
import UIKit

/// One stretch of headings, paragraphs, lists and quotes in one text view, so ONE selection can
/// run through all of it. "Quote" comes first in its menu.
struct SelectableMarkdownText: UIViewRepresentable {
  var lines: [ProseLine] = []
  var ink: ProseInk = .reply
  /// A return spell instead. A tap quotes one of its lines.
  var spell: String?
  let quoting: Quoting

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeUIView(context: Context) -> QuoteAwareTextView {
    let view = QuoteAwareTextView.reading(context.coordinator)
    if spell != nil {
      let lineTap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.quoteLine(_:)))
      lineTap.cancelsTouchesInView = false
      lineTap.delegate = context.coordinator
      view.addGestureRecognizer(lineTap)
    }
    return view
  }

  func updateUIView(_ view: QuoteAwareTextView, context: Context) {
    let now = context.coordinator
    now.quoting = quoting
    let style = view.traitCollection.userInterfaceStyle
    guard now.lines != lines || now.spell != spell || now.ink != ink || now.style != style else { return }

    if let spell {
      let page = Prose.spell(spell)
      view.attributedText = page.text
      view.show(page.marks)
    } else {
      // While a reply arrives only its end changes. The words before it, and anything he has
      // selected in them, are left alone.
      var first = 0
      if now.spell == nil, now.ink == ink, now.style == style {
        while first < min(now.lines.count, lines.count), now.lines[first] == lines[first] { first += 1 }
        first = max(0, first - 1)
      }
      let (text, starts) = Prose.write(lines, from: first, ink: ink)
      if first == 0 {
        view.attributedText = text
        now.starts = starts
      } else {
        let place = now.starts[first]
        view.textStorage.replaceCharacters(in: NSRange(location: place, length: view.textStorage.length - place), with: text)
        now.starts = now.starts[..<first] + starts.map { $0 + place }
      }
      view.show(Prose.marks(lines, starts: now.starts, length: view.textStorage.length, ink: ink))
    }
    now.lines = lines
    now.spell = spell
    now.ink = ink
    now.style = style
    now.size = nil
    view.invalidateIntrinsicContentSize()
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: QuoteAwareTextView, context: Context) -> CGSize? {
    let offered = proposal.width ?? uiView.bounds.width
    guard offered > 0, offered.isFinite else { return nil }
    let width = floor(offered)
    if let size = context.coordinator.size, abs(size.width - width) < 0.5 { return size }
    let height = ceil(uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
    let size = CGSize(width: width, height: height)
    context.coordinator.size = size
    return size
  }

  final class Coordinator: QuotingDelegate, UIGestureRecognizerDelegate {
    var lines: [ProseLine] = []
    var spell: String?
    var ink = ProseInk.reply
    var style = UIUserInterfaceStyle.unspecified
    /// Where each line begins in the text.
    var starts: [Int] = []
    var size: CGSize?

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
      true
    }

    @objc func quoteLine(_ gesture: UITapGestureRecognizer) {
      guard let view = gesture.view as? UITextView, view.selectedRange.length == 0,
            let hit = view.characterRange(at: gesture.location(in: view)) else { return }
      let offset = view.offset(from: view.beginningOfDocument, to: hit.start)
      guard offset < view.textStorage.length, view.textStorage.attribute(.link, at: offset, effectiveRange: nil) == nil,
            let original = view.textStorage.attribute(.spellLine, at: offset, effectiveRange: nil) as? String,
            !original.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
      WandTaps.shared.tap()
      quoting?.quote(original)
    }
  }
}

/// Puts "Quote" and "word." in front of Copy, and sends taps on links where they go.
@MainActor
class QuotingDelegate: NSObject, UITextViewDelegate {
  var quoting: Quoting?

  func textView(_ textView: UITextView, editMenuForTextIn range: NSRange,
                suggestedActions: [UIMenuElement]) -> UIMenu? {
    let all = (textView.text ?? "") as NSString
    let range = NSIntersectionRange(range, NSRange(location: 0, length: all.length))
    let selected = Prose.plain(all.substring(with: range))
    guard let quoting, !selected.isEmpty else { return UIMenu(children: suggestedActions) }

    func action(_ title: String, _ symbol: String, _ use: @escaping (String) -> Void) -> UIAction {
      UIAction(title: title, image: UIImage(systemName: symbol)) { [weak textView] _ in
        WandTaps.shared.tap()
        use(selected)
        // Let go of the words, so he can scroll on and take the next ones.
        textView?.selectedRange = NSRange(location: NSMaxRange(range), length: 0)
        textView?.resignFirstResponder()
      }
    }
    var actions = [action("Quote", "quote.bubble.fill", quoting.quote)]
    if let acknowledge = quoting.acknowledge { actions.append(action("word.", "wand.and.stars", acknowledge)) }
    return UIMenu(children: actions + suggestedActions)
  }

  func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction) -> UIAction? {
    guard case .link(let url) = textItem.content, let open = quoting?.open else { return defaultAction }
    return UIAction { _ in
      WandTaps.shared.tap()
      open(url)
    }
  }

  func textView(_ textView: UITextView, menuConfigurationFor textItem: UITextItem,
                defaultMenu: UIMenu) -> UITextItem.MenuConfiguration? {
    // iOS can only peek at a page on the web. One on the Mac needs this app's sign-in.
    if case .link(let url) = textItem.content, !["http", "https"].contains(url.scheme?.lowercased()) { return nil }
    return UITextItem.MenuConfiguration(menu: defaultMenu)
  }
}

final class QuoteAwareTextView: UITextView {
  static func reading(_ delegate: UITextViewDelegate) -> QuoteAwareTextView {
    let view = QuoteAwareTextView()
    view.isEditable = false
    view.isSelectable = true
    view.isScrollEnabled = false
    view.bounces = false
    view.showsVerticalScrollIndicator = false
    view.showsHorizontalScrollIndicator = false
    view.backgroundColor = .clear
    view.textContainerInset = .zero
    view.textContainer.lineFragmentPadding = 0
    view.dataDetectorTypes = []
    view.adjustsFontForContentSizeCategory = true
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    view.setContentCompressionResistancePriority(.required, for: .vertical)
    view.setContentHuggingPriority(.required, for: .vertical)
    view.linkTextAttributes = Prose.linkLook
    view.delegate = delegate
    return view
  }

  private var marks: [ProseMark] = []
  private var markViews: [UIView] = []
  private var markedWidth: CGFloat = 0
  private var rambleLabel: UILabel?

  func show(_ marks: [ProseMark]) {
    guard !marks.isEmpty || !self.marks.isEmpty else { return }
    self.marks = marks
    markedWidth = 0
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard !marks.isEmpty || !markViews.isEmpty, bounds.width > 0, markedWidth != bounds.width else { return }
    markedWidth = bounds.width
    rambleLabel?.isHidden = true
    while markViews.count < marks.count {
      let view = UIView()
      view.isUserInteractionEnabled = false
      insertSubview(view, at: 0)
      markViews.append(view)
    }
    for (index, view) in markViews.enumerated() {
      let mark = index < marks.count ? marks[index] : nil
      guard let mark, let first = caret(at: mark.start), let last = caret(at: mark.end) else {
        view.isHidden = true
        continue
      }
      view.isHidden = false
      switch mark.kind {
      case .bar:
        view.frame = CGRect(x: mark.x, y: first.minY, width: 3, height: max(0, last.maxY - first.minY))
        view.layer.cornerRadius = 1.5
        view.backgroundColor = Prose.barInk
      case .rule, .ramble:
        var right = bounds.width
        if mark.kind == .ramble {
          let caption = rambleLabel ?? UILabel()
          if rambleLabel == nil {
            caption.attributedText = Prose.rambleLabel
            caption.sizeToFit()
            insertSubview(caption, at: 0)
            rambleLabel = caption
          }
          right -= caption.bounds.width
          caption.frame.origin = CGPoint(x: right, y: (first.midY - caption.bounds.height / 2).rounded())
          caption.isHidden = false
          right -= 8
        }
        view.frame = CGRect(x: mark.x, y: first.midY.rounded(), width: max(0, right - mark.x), height: 1)
        view.layer.cornerRadius = 0
        view.backgroundColor = Prose.ruleInk
      }
    }
  }

  private func caret(at offset: Int) -> CGRect? {
    guard let place = position(from: beginningOfDocument, offset: offset) else { return nil }
    let rect = caretRect(for: place)
    return rect.isNull || rect.isInfinite ? nil : rect
  }

  override var intrinsicContentSize: CGSize {
    guard bounds.width > 0 else { return super.intrinsicContentSize }
    let size = sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude))
    return CGSize(width: UIView.noIntrinsicMetric, height: ceil(size.height))
  }
}


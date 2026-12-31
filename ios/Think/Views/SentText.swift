import SwiftUI
import ThinkCore
import UIKit

/// One selection can cross every change of ink, including the tangent.
/// A single tap reads the mark at that point without moving the selection.
struct SentText: UIViewRepresentable {
  let words: MarkedWords
  let quoting: Quoting
  let isQuote: Bool
  let inspect: (Int) -> Void

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeUIView(context: Context) -> QuoteAwareTextView {
    let view = QuoteAwareTextView.reading(context.coordinator)
    if !isQuote {
      let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.read(_:)))
      tap.cancelsTouchesInView = false
      tap.delegate = context.coordinator
      view.addGestureRecognizer(tap)
    }
    return view
  }

  func updateUIView(_ view: QuoteAwareTextView, context: Context) {
    let reader = context.coordinator
    reader.quoting = quoting
    reader.inspect = inspect
    let font = UIFontMetrics(forTextStyle: .body).scaledFont(for: UIFont.systemFont(ofSize: isQuote ? 13.5 : 15.5),
                                                            compatibleWith: view.traitCollection)
    guard reader.words != words || reader.font != font else { return }
    reader.font = font
    reader.words = words
    let storage = view.textStorage
    storage.beginEditing()
    if storage.string != words.text {
      storage.replaceCharacters(in: NSRange(location: 0, length: storage.length), with: words.text)
    }
    storage.setAttributes([.font: font, .foregroundColor: UIColor(isQuote ? ThinkTheme.inkSecondary : ThinkTheme.ink)],
                          range: NSRange(location: 0, length: storage.length))
    let marks = Prose.sentMarks(words, in: storage, font: font)
    words.apply(to: storage, font: font, editing: false)
    storage.endEditing()
    view.show(marks)
    view.invalidateIntrinsicContentSize()
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: QuoteAwareTextView, context: Context) -> CGSize? {
    guard let width = proposal.width, width > 0, width.isFinite else { return nil }
    let natural = max(words.hasRamble && (words.tangent ?? -1) >= 0 ? 108 : 0, ceil(uiView.attributedText.size().width))
    let size = uiView.sizeThatFits(CGSize(width: min(width, natural + 1), height: .greatestFiniteMagnitude))
    return CGSize(width: min(width, natural + 1), height: ceil(size.height))
  }

  final class Coordinator: QuotingDelegate, UIGestureRecognizerDelegate {
    var words: MarkedWords?
    var font: UIFont?
    var inspect: ((Int) -> Void)?

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool { true }

    @objc func read(_ tap: UITapGestureRecognizer) {
      guard let view = tap.view as? UITextView, view.selectedRange.length == 0,
            let hit = view.characterRange(at: tap.location(in: view)) else { return }
      inspect?(view.offset(from: view.beginningOfDocument, to: hit.start))
    }
  }
}

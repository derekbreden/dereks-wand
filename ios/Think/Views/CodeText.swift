import SwiftUI
import UIKit

/// Code he can select, either fitted to the card or with whole lines that scroll sideways.
struct CodeText: UIViewRepresentable {
  let text: String
  let wraps: Bool
  @Binding var isWide: Bool
  let quoting: Quoting

  static let inset = UIEdgeInsets(top: 11, left: 12, bottom: 11, right: 12)

  func makeCoordinator() -> QuotingDelegate { QuotingDelegate() }

  func makeUIView(context: Context) -> CodeScroll {
    CodeScroll(words: QuoteAwareTextView.reading(context.coordinator))
  }

  func updateUIView(_ view: CodeScroll, context: Context) {
    context.coordinator.quoting = quoting
    view.show(text, wraps: wraps)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: CodeScroll, context: Context) -> CGSize? {
    guard let width = proposal.width, width > 0, width.isFinite else { return nil }
    let wide = uiView.natural.width > width
    if wide != isWide { DispatchQueue.main.async { isWide = wide } }
    return CGSize(width: width, height: uiView.height(for: width))
  }
}

final class CodeScroll: UIScrollView {
  private let words: QuoteAwareTextView
  private var text = ""
  private var wraps = true
  private(set) var natural = CGSize.zero
  private var fitted: CGSize?

  init(words: QuoteAwareTextView) {
    self.words = words
    super.init(frame: .zero)
    words.textContainerInset = CodeText.inset
    addSubview(words)
    alwaysBounceVertical = false
    alwaysBounceHorizontal = false
    isDirectionalLockEnabled = true
    showsVerticalScrollIndicator = false
    contentInsetAdjustmentBehavior = .never
  }

  required init?(coder: NSCoder) { fatalError("made in code") }

  func show(_ text: String, wraps: Bool) {
    guard text != self.text || wraps != self.wraps || words.text.isEmpty else { return }
    self.text = text
    self.wraps = wraps
    fitted = nil

    let font = UIFont.monospacedSystemFont(ofSize: 13, weight: .regular)
    let step = ("0" as NSString).size(withAttributes: [.font: font]).width
    let out = NSMutableAttributedString(string: text, attributes: [.font: font, .foregroundColor: Prose.ink])
    let all = text as NSString
    var place = 0
    while place < all.length {
      let range = all.paragraphRange(for: NSRange(location: place, length: 0))
      // What wraps sits in from where its line began, so lines can still be told apart.
      let indent = all.substring(with: range).prefix { $0 == " " }.count
      let style = NSMutableParagraphStyle()
      style.lineSpacing = 2.5
      style.headIndent = wraps ? CGFloat(min(indent, 14) + 2) * step : 0
      out.addAttribute(.paragraphStyle, value: style, range: range)
      place = NSMaxRange(range)
    }
    words.attributedText = out
    let bounds = out.boundingRect(with: CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude),
                                  options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
    natural = CGSize(width: ceil(bounds.width) + CodeText.inset.left + CodeText.inset.right + 2,
                     height: ceil(bounds.height) + CodeText.inset.top + CodeText.inset.bottom)
    setNeedsLayout()
  }

  func height(for width: CGFloat) -> CGFloat {
    if let fitted, fitted.width == width { return fitted.height }
    let across = wraps ? width : max(width, natural.width)
    let height = ceil(words.sizeThatFits(CGSize(width: across, height: .greatestFiniteMagnitude)).height)
    fitted = CGSize(width: width, height: height)
    return height
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let size = CGSize(width: wraps ? bounds.width : max(bounds.width, natural.width), height: height(for: bounds.width))
    if words.frame.size != size { words.frame = CGRect(origin: .zero, size: size) }
    if contentSize != size { contentSize = size }
    isScrollEnabled = size.width > bounds.width + 0.5
  }
}

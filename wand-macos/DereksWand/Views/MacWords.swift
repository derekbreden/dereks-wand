import AppKit
import SwiftUI
import ThinkCore

/// One stretch of headings, paragraphs, lists and quotes in one text view, so one selection can
/// run through all of it. What he selects can be quoted from its menu, or from the buttons under it.
struct SelectableMarkdownText: View {
  var lines: [ProseLine] = []
  var ink: ProseInk = .reply
  /// A return spell instead. A click quotes one of its lines.
  var spell: String?
  let quoting: Quoting
  @State private var selected = ""
  @State private var place = WordsPlace()

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Words(lines: lines, ink: ink, spell: spell, quoting: quoting, place: place, selected: $selected)
      if !selected.isEmpty {
        HStack(spacing: 8) {
          Button.wand {
            quoting.quote(selected)
            place.letGo()
          } label: {
            Label("Quote for order", systemImage: "quote.opening")
              .foregroundStyle(.white)
              .padding(.horizontal, 11)
              .padding(.vertical, 5)
              .background(ThinkTheme.chatButtonBg, in: Capsule())
          }
          if let acknowledge = quoting.acknowledge {
            Button.wand {
              acknowledge(selected)
              place.letGo()
            } label: {
              Label("word.", systemImage: "wand.and.stars")
                .foregroundStyle(ThinkTheme.gold)
                .padding(.horizontal, 11)
                .padding(.vertical, 5)
                .background(ThinkTheme.midnight, in: Capsule())
            }
          }
        }
        .buttonStyle(.plain)
        .font(.system(size: 12, weight: .semibold))
      }
    }
  }
}

/// Where the words are, for the buttons under them.
@MainActor
final class WordsPlace {
  weak var view: ReadingTextView?
  func letGo() { view?.letGo() }
}

private struct Words: NSViewRepresentable {
  let lines: [ProseLine]
  let ink: ProseInk
  let spell: String?
  let quoting: Quoting
  let place: WordsPlace
  @Binding var selected: String

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeNSView(context: Context) -> ReadingTextView {
    let view = ReadingTextView.reading(context.coordinator)
    place.view = view
    if spell != nil { view.onClick = { [weak view] offset in view.map { context.coordinator.quoteLine(in: $0, at: offset) } } }
    return view
  }

  func updateNSView(_ view: ReadingTextView, context: Context) {
    let now = context.coordinator
    now.quoting = quoting
    now.onSelect = { words in if selected != words { selected = words } }
    guard now.lines != lines || now.spell != spell || now.ink != ink, let storage = view.textStorage else { return }

    if let spell {
      let page = Prose.spell(spell)
      storage.setAttributedString(page.text)
      view.marks = page.marks
    } else {
      // While a reply arrives only its end changes. The words before it, and anything he has
      // selected in them, are left alone.
      var first = 0
      if now.spell == nil, now.ink == ink {
        while first < min(now.lines.count, lines.count), now.lines[first] == lines[first] { first += 1 }
        first = max(0, first - 1)
      }
      let (text, starts) = Prose.write(lines, from: first, ink: ink)
      if first == 0 {
        storage.setAttributedString(text)
        now.starts = starts
      } else {
        let place = now.starts[first]
        storage.replaceCharacters(in: NSRange(location: place, length: storage.length - place), with: text)
        now.starts = now.starts[..<first] + starts.map { $0 + place }
      }
      view.marks = Prose.marks(lines, starts: now.starts, length: storage.length, ink: ink)
    }
    now.lines = lines
    now.spell = spell
    now.ink = ink
    now.size = nil
    view.invalidateIntrinsicContentSize()
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: ReadingTextView, context: Context) -> CGSize? {
    let offered = proposal.width ?? nsView.bounds.width
    guard offered > 0, offered.isFinite else { return nil }
    let width = floor(offered)
    if let size = context.coordinator.size, abs(size.width - width) < 0.5 { return size }
    let size = CGSize(width: width, height: nsView.height(for: width))
    context.coordinator.size = size
    return size
  }

  final class Coordinator: QuotingDelegate {
    var lines: [ProseLine] = []
    var spell: String?
    var ink = ProseInk.reply
    /// Where each line begins in the text.
    var starts: [Int] = []
    var size: CGSize?

    func quoteLine(in view: ReadingTextView, at offset: Int) {
      guard let storage = view.textStorage, storage.attribute(.link, at: offset, effectiveRange: nil) == nil,
            let line = storage.attribute(.spellLine, at: offset, effectiveRange: nil) as? String,
            !line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
      WandTaps.shared.tap()
      quoting?.quote(line)
    }
  }
}

/// His exact words, with the marks he used in their colours. A click reads the mark at that point.
struct SentText: NSViewRepresentable {
  let words: MarkedWords
  let quoting: Quoting
  let isQuote: Bool
  let inspect: (Int) -> Void

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeNSView(context: Context) -> ReadingTextView {
    let view = ReadingTextView.reading(context.coordinator)
    if !isQuote { view.onClick = { [weak reader = context.coordinator] in reader?.inspect?($0) } }
    return view
  }

  func updateNSView(_ view: ReadingTextView, context: Context) {
    let reader = context.coordinator
    reader.quoting = quoting
    reader.inspect = inspect
    guard reader.words != words, let storage = view.textStorage else { return }
    reader.words = words
    let font = NSFont.systemFont(ofSize: isQuote ? 13 : Fit.hisWords)
    storage.beginEditing()
    if storage.string != words.text {
      storage.replaceCharacters(in: NSRange(location: 0, length: storage.length), with: words.text)
    }
    storage.setAttributes([.font: font, .foregroundColor: isQuote ? Prose.secondInk : Prose.ink],
                          range: NSRange(location: 0, length: storage.length))
    view.marks = Prose.sentMarks(words, in: storage, font: font)
    words.apply(to: storage, font: font, editing: false)
    storage.endEditing()
    view.invalidateIntrinsicContentSize()
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: ReadingTextView, context: Context) -> CGSize? {
    guard let width = proposal.width, width > 0, width.isFinite else { return nil }
    let natural = max(words.hasRamble && (words.tangent ?? -1) >= 0 ? 108 : 0, ceil(nsView.attributedString().size().width) + 1)
    let across = min(width, natural)
    return CGSize(width: across, height: nsView.height(for: across))
  }

  final class Coordinator: QuotingDelegate {
    var words: MarkedWords?
    var inspect: ((Int) -> Void)?
  }
}

/// Puts "Quote" and "word." in front of Copy, and sends clicks on links where they go.
@MainActor
class QuotingDelegate: NSObject, NSTextViewDelegate {
  var quoting: Quoting?
  var onSelect: ((String) -> Void)?

  func selection(in view: NSTextView) -> String {
    let all = view.string as NSString
    return Prose.plain(all.substring(with: NSIntersectionRange(view.selectedRange(), NSRange(location: 0, length: all.length))))
  }

  func textViewDidChangeSelection(_ notification: Notification) {
    guard let onSelect, let view = notification.object as? NSTextView else { return }
    let words = selection(in: view)
    DispatchQueue.main.async { onSelect(words) }
  }

  func textView(_ view: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
    guard let url = link as? URL ?? (link as? String).flatMap(URL.init(string:)), let open = quoting?.open else { return false }
    WandTaps.shared.tap()
    open(url)
    return true
  }

  func textView(_ view: NSTextView, menu: NSMenu, for event: NSEvent, at charIndex: Int) -> NSMenu? {
    let words = selection(in: view)
    guard let quoting, !words.isEmpty else { return menu }
    menu.addQuoting(quoting) { [weak view] use in
      use(words)
      (view as? ReadingTextView)?.letGo()
    }
    return menu
  }
}

/// Puts the grey behind code words around their letters. Left alone it fills the space above the
/// line, and where the words wrap it runs on to both margins.
private final class LinesOfWords: NSLayoutManager {
  private var origin = CGPoint.zero

  override func drawBackground(forGlyphRange glyphs: NSRange, at origin: NSPoint) {
    self.origin = origin
    super.drawBackground(forGlyphRange: glyphs, at: origin)
  }

  override func fillBackgroundRectArray(_ rects: UnsafePointer<NSRect>, count: Int, forCharacterRange range: NSRange, color: NSColor) {
    guard color == Prose.codeGround, let font = textStorage?.attribute(.font, at: range.location, effectiveRange: nil) as? NSFont else {
      return super.fillBackgroundRectArray(rects, count: count, forCharacterRange: range, color: color)
    }
    color.setFill()
    let all = glyphRange(forCharacterRange: range, actualCharacterRange: nil)
    enumerateLineFragments(forGlyphRange: all) { line, used, container, glyphs, _ in
      let part = NSIntersectionRange(all, glyphs), from = self.location(forGlyphAt: part.location)
      let left = line.minX + from.x
      let right = NSMaxRange(part) < NSMaxRange(glyphs) ? line.minX + self.location(forGlyphAt: NSMaxRange(part)).x : used.maxX
      guard right > left else { return }
      let letters = CGRect(x: left, y: line.minY + from.y - font.ascender - 1, width: right - left, height: font.ascender - font.descender + 2)
      NSBezierPath(roundedRect: letters.offsetBy(dx: self.origin.x, dy: self.origin.y), xRadius: 3, yRadius: 3).fill()
    }
  }
}

/// Words he can select and read but not change.
final class ReadingTextView: NSTextView {
  var marks: [ProseMark] = [] { didSet { if marks != oldValue { needsDisplay = true } } }
  var onClick: ((Int) -> Void)?
  /// Lays the same words out apart from the ones on the screen. SwiftUI asks how tall they would be
  /// at widths it never gives them, and an answer must not move what he is reading.
  private let ruler = NSLayoutManager()

  static func reading(_ delegate: NSTextViewDelegate) -> ReadingTextView {
    // Made this way, the view owns its words and lets go of them when it goes.
    let view = ReadingTextView(usingTextLayoutManager: false)
    view.textContainer?.replaceLayoutManager(LinesOfWords())
    view.textContainer?.lineFragmentPadding = 0
    view.textContainer?.widthTracksTextView = true
    let space = NSTextContainer(size: NSSize(width: 480, height: CGFloat.greatestFiniteMagnitude))
    space.lineFragmentPadding = 0
    view.ruler.addTextContainer(space)
    view.textStorage?.addLayoutManager(view.ruler)
    view.isEditable = false
    view.isSelectable = true
    view.drawsBackground = false
    view.textContainerInset = .zero
    // Its size is given to it. Left to size itself it does so while it is being drawn, without end.
    view.isVerticallyResizable = false
    view.isHorizontallyResizable = false
    view.linkTextAttributes = Prose.linkLook.merging([.cursor: NSCursor.pointingHand]) { $1 }
    view.delegate = delegate
    return view
  }

  func height(for width: CGFloat) -> CGFloat {
    guard let space = ruler.textContainers.first else { return 0 }
    let inner = width - 2 * textContainerInset.width
    if abs(space.size.width - inner) > 0.5 { space.size = NSSize(width: inner, height: .greatestFiniteMagnitude) }
    ruler.ensureLayout(for: space)
    return ceil(ruler.usedRect(for: space).height) + 2 * textContainerInset.height
  }

  func letGo() {
    setSelectedRange(NSRange(location: selectedRange().location, length: 0))
    window?.makeFirstResponder(nil)
  }

  private func line(at offset: Int) -> CGRect? {
    guard let layoutManager, let length = textStorage?.length, length > 0 else { return nil }
    let glyph = layoutManager.glyphIndexForCharacter(at: min(max(0, offset), length - 1))
    return layoutManager.lineFragmentUsedRect(forGlyphAt: glyph, effectiveRange: nil).offsetBy(dx: textContainerOrigin.x, dy: textContainerOrigin.y)
  }

  override func drawBackground(in rect: NSRect) {
    super.drawBackground(in: rect)
    for mark in marks {
      guard let first = line(at: mark.start), let last = line(at: max(mark.start, mark.end - 1)) else { continue }
      switch mark.kind {
      case .bar:
        Prose.barInk.setFill()
        NSBezierPath(roundedRect: CGRect(x: mark.x, y: first.minY, width: 3, height: max(0, last.maxY - first.minY)), xRadius: 1.5, yRadius: 1.5).fill()
      case .rule, .ramble:
        var right = bounds.width
        if mark.kind == .ramble {
          let size = Prose.rambleLabel.size()
          right -= size.width
          Prose.rambleLabel.draw(at: CGPoint(x: right, y: first.midY - size.height / 2))
          right -= 8
        }
        Prose.ruleInk.setFill()
        CGRect(x: mark.x, y: first.midY.rounded(), width: max(0, right - mark.x), height: 1).fill()
      }
    }
  }

  override func mouseDown(with event: NSEvent) {
    super.mouseDown(with: event)  // comes back when he lets go of the button
    guard let onClick, event.clickCount == 1, selectedRange().length == 0, let layoutManager, let textContainer,
          let length = textStorage?.length, length > 0 else { return }
    let place = convert(event.locationInWindow, from: nil)
    let point = CGPoint(x: place.x - textContainerOrigin.x, y: place.y - textContainerOrigin.y)
    let glyph = layoutManager.glyphIndex(for: point, in: textContainer)
    guard layoutManager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: textContainer).insetBy(dx: -1, dy: 0).contains(point) else { return }
    onClick(min(layoutManager.characterIndexForGlyph(at: glyph), length - 1))
  }
}

import AppKit
import SwiftUI
import ThinkCore

/// Scrolls sideways by itself. Up and down belong to the room.
final class SidewaysScroll: NSScrollView {
  /// Arranges what it holds for the width it was given. SwiftUI asks how tall it would be at other
  /// widths too, before and after, and those are only questions.
  private let arrange: (CGFloat) -> Void

  init(_ view: NSView, arrange: @escaping (CGFloat) -> Void) {
    self.arrange = arrange
    super.init(frame: .zero)
    drawsBackground = false
    hasHorizontalScroller = true
    scrollerStyle = .overlay
    autohidesScrollers = true
    verticalScrollElasticity = .none
    horizontalScrollElasticity = .none
    documentView = view
  }

  required init?(coder: NSCoder) { fatalError("made in code") }

  override func layout() {
    super.layout()
    if bounds.width > 0 { arrange(bounds.width) }
  }

  override func setFrameSize(_ size: NSSize) {
    super.setFrameSize(size)
    needsLayout = true
  }

  override func scrollWheel(with event: NSEvent) {
    let isWide = (documentView?.frame.width ?? 0) > bounds.width + 0.5
    if isWide, abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY) { super.scrollWheel(with: event) }
    else { nextResponder?.scrollWheel(with: event) }
  }
}

/// Code he can select, either fitted to the card or with whole lines that scroll sideways.
struct CodeText: NSViewRepresentable {
  let text: String
  let wraps: Bool
  @Binding var isWide: Bool
  let quoting: Quoting

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeNSView(context: Context) -> SidewaysScroll {
    let now = context.coordinator, words = ReadingTextView.reading(now)
    words.textContainerInset = NSSize(width: 12, height: 11)
    return SidewaysScroll(words) {
      let size = now.size(of: words, for: $0)
      if words.frame.size != size { words.frame = CGRect(origin: .zero, size: size) }
    }
  }

  func updateNSView(_ view: SidewaysScroll, context: Context) {
    let now = context.coordinator
    now.quoting = quoting
    guard now.text != text || now.wraps != wraps, let words = view.documentView as? ReadingTextView else { return }
    now.text = text
    now.wraps = wraps
    now.measured = nil

    let font = NSFont.monospacedSystemFont(ofSize: Fit.code, weight: .regular)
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
    words.textStorage?.setAttributedString(out)
    now.natural = ceil(out.size().width) + 24 + 2
    view.needsLayout = true
    view.invalidateIntrinsicContentSize()
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: SidewaysScroll, context: Context) -> CGSize? {
    guard let width = proposal.width, width > 0, width.isFinite, let words = nsView.documentView as? ReadingTextView else { return nil }
    let now = context.coordinator, wide = now.natural > width
    if wide != isWide { DispatchQueue.main.async { isWide = wide } }
    return CGSize(width: width, height: now.size(of: words, for: width).height)
  }

  final class Coordinator: QuotingDelegate {
    var text: String?
    var wraps = true
    var natural: CGFloat = 0
    var measured: (width: CGFloat, size: CGSize)?

    func size(of words: ReadingTextView, for width: CGFloat) -> CGSize {
      if let measured, abs(measured.width - width) < 0.5 { return measured.size }
      let across = wraps ? width : max(width, natural)
      let size = CGSize(width: across, height: words.height(for: across))
      measured = (width, size)
      return size
    }
  }
}

struct TableGrid: NSViewRepresentable {
  let table: MarkdownTable
  let quoting: Quoting

  func makeCoordinator() -> QuotingDelegate { QuotingDelegate() }

  func makeNSView(context: Context) -> SidewaysScroll {
    let grid = TableView(delegate: context.coordinator)
    return SidewaysScroll(grid) { grid.arrange(for: $0) }
  }

  func updateNSView(_ view: SidewaysScroll, context: Context) {
    context.coordinator.quoting = quoting
    (view.documentView as? TableView)?.show(table)
    view.needsLayout = true
  }

  func sizeThatFits(_ proposal: ProposedViewSize, nsView: SidewaysScroll, context: Context) -> CGSize? {
    guard let width = proposal.width, width > 0, width.isFinite, let grid = nsView.documentView as? TableView else { return nil }
    return CGSize(width: width, height: grid.plan(for: width).height)
  }
}

private final class TableView: NSView {
  @MainActor
  private final class Cell {
    let view: ReadingTextView
    let natural: CGFloat
    let longestWord: CGFloat

    init(_ words: NSAttributedString, _ delegate: NSTextViewDelegate) {
      view = ReadingTextView.reading(delegate)
      view.textStorage?.setAttributedString(words)
      natural = ceil(words.size().width) + 1
      let all = words.string as NSString
      var longest: CGFloat = 0, start = 0
      for index in 0...all.length where index == all.length || [32, 10, 160].contains(all.character(at: index)) {
        if index > start {
          longest = max(longest, ceil(words.attributedSubstring(from: NSRange(location: start, length: index - start)).size().width) + 1)
        }
        start = index + 1
      }
      longestWord = longest
    }
  }

  struct Plan {
    var width: CGFloat
    var columns: [CGFloat]
    var rows: [CGFloat]
    var height: CGFloat { rows.reduce(0, +) }
  }

  private static let side: CGFloat = 12, above: CGFloat = 8

  private weak var reader: NSTextViewDelegate?
  private var table: MarkdownTable?
  private var cells: [[Cell]] = []
  private var made: Plan?
  private var placed: Plan?

  init(delegate: NSTextViewDelegate) {
    reader = delegate
    super.init(frame: .zero)
  }

  required init?(coder: NSCoder) { fatalError("made in code") }

  override var isFlipped: Bool { true }

  func show(_ next: MarkdownTable) {
    guard next != table, let reader else { return }
    let old = table
    table = next
    made = nil
    placed = nil
    let count = next.header.count
    for (index, row) in ([next.header] + next.rows).enumerated() {
      let before = index == 0 ? old?.header : old.flatMap { index <= $0.rows.count ? $0.rows[index - 1] : nil }
      // While it arrives only its last row changes.
      if index < cells.count, before == row, old?.sides == next.sides, cells[index].count == count { continue }
      let made = (0..<count).map { column in
        Cell(words(column < row.count ? row[column] : "", column: column, header: index == 0, unfinished: next.unfinished && index == next.rows.count), reader)
      }
      if index < cells.count {
        cells[index].forEach { $0.view.removeFromSuperview() }
        cells[index] = made
      } else {
        cells.append(made)
      }
      made.forEach { addSubview($0.view) }
    }
    while cells.count > next.rows.count + 1 { cells.removeLast().forEach { $0.view.removeFromSuperview() } }
  }

  private func words(_ text: String, column: Int, header: Bool, unfinished: Bool) -> NSAttributedString {
    let font = NSFont.systemFont(ofSize: header ? Fit.cell - 1 : Fit.cell, weight: header ? .semibold : .regular)
    let out = Prose.inline(text, font: font, color: header ? Prose.secondInk : Prose.ink, unfinished: unfinished, breaks: true)
    let style = NSMutableParagraphStyle()
    style.lineHeightMultiple = 1.16
    let sides = table?.sides ?? []
    style.alignment = switch column < sides.count ? sides[column] : .left {
    case .left: .natural
    case .center: .center
    case .right: .right
    }
    out.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: out.length))
    return out
  }

  func plan(for width: CGFloat) -> Plan {
    if let made, abs(made.width - width) < 0.5 { return made }
    let pad = 2 * Self.side, count = cells.first?.count ?? 0
    let columns = TableShape.columns(
      for: width,
      natural: (0..<count).map { c in cells.map { $0[c].natural }.max()! + pad },
      least: (0..<count).map { c in cells.map { $0[c].longestWord }.max()! + pad },
      isCramped: { widths in cells.contains { row in zip(row, widths).contains { $0.view.height(for: $1 - pad) > 6 * 18 } } }
    )
    let rows = cells.map { row in
      max(zip(row, columns).map { $0.view.height(for: $1 - pad) }.max() ?? 0, 16) + 2 * Self.above
    }
    let next = Plan(width: width, columns: columns, rows: rows)
    made = next
    return next
  }

  func arrange(for width: CGFloat) {
    if let placed, abs(placed.width - width) < 0.5 { return }
    let plan = plan(for: width)
    placed = plan
    var y: CGFloat = 0
    for (row, height) in zip(cells, plan.rows) {
      var x: CGFloat = 0
      for (cell, across) in zip(row, plan.columns) {
        let inner = across - 2 * Self.side
        cell.view.frame = CGRect(x: x + Self.side, y: y + Self.above, width: inner, height: cell.view.height(for: inner))
        x += across
      }
      y += height
    }
    frame = CGRect(x: 0, y: 0, width: max(width, plan.columns.reduce(0, +)), height: y)
    needsDisplay = true
  }

  override func draw(_ rect: NSRect) {
    guard let rows = placed?.rows, let header = rows.first else { return }
    NSColor(ThinkTheme.surfaceSubtle).withAlphaComponent(0.7).setFill()
    CGRect(x: 0, y: 0, width: bounds.width, height: header).fill()
    NSColor(ThinkTheme.border).setFill()
    var y: CGFloat = 0
    for height in rows.dropLast() {
      y += height
      CGRect(x: 0, y: y - 0.5, width: bounds.width, height: 0.75).fill()
    }
  }
}

/// Says when this place comes within a screen of what he is reading, and when it is far away again.
/// If it changes height above what he is reading, what he is reading stays put.
struct Nearness: NSViewRepresentable {
  let onChange: (Bool) -> Void

  func makeNSView(context: Context) -> NearView { NearView() }
  func updateNSView(_ view: NearView, context: Context) { view.onChange = onChange }

  final class NearView: NSView {
    var onChange: ((Bool) -> Void)?
    private var isNear = false
    private var height: CGFloat?

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      NotificationCenter.default.removeObserver(self)
      guard window != nil, let clip = enclosingScrollView?.contentView else { return look() }
      clip.postsBoundsChangedNotifications = true
      NotificationCenter.default.addObserver(self, selector: #selector(look), name: NSView.boundsDidChangeNotification, object: clip)
      look()
    }

    override func setFrameSize(_ size: NSSize) {
      super.setFrameSize(size)
      stay()
      look()
    }

    @objc private func look() {
      guard let window, let pane = enclosingScrollView?.contentView ?? window.contentView else { return }
      let mine = convert(bounds, to: pane), seen = pane.bounds
      guard seen.height > 0, bounds.height > 0 else { return }
      let reach = seen.height * (isNear ? 2.5 : 1)
      let next = mine.maxY > seen.minY - reach && mine.minY < seen.maxY + reach
      guard next != isNear else { return }
      isNear = next
      DispatchQueue.main.async { [weak self] in self?.onChange?(next) }
    }

    private func stay() {
      defer { height = bounds.height }
      guard let height, abs(bounds.height - height) > 0.5, let scroll = enclosingScrollView, let all = scroll.documentView else { return }
      let clip = scroll.contentView, top = convert(bounds, to: clip).minY
      guard top + height <= clip.bounds.minY, clip.bounds.maxY < all.frame.maxY - 48 else { return }
      clip.scroll(to: CGPoint(x: clip.bounds.minX, y: clip.bounds.minY + bounds.height - height))
      scroll.reflectScrolledClipView(clip)
    }
  }
}

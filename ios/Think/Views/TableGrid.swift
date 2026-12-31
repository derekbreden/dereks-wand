import SwiftUI
import ThinkCore
import UIKit

struct TableGrid: UIViewRepresentable {
  let table: MarkdownTable
  let quoting: Quoting

  func makeCoordinator() -> QuotingDelegate { QuotingDelegate() }
  func makeUIView(context: Context) -> TableView { TableView(delegate: context.coordinator) }

  func updateUIView(_ view: TableView, context: Context) {
    context.coordinator.quoting = quoting
    view.show(table)
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: TableView, context: Context) -> CGSize? {
    guard let width = proposal.width, width > 0, width.isFinite else { return nil }
    return CGSize(width: width, height: uiView.plan(for: width).height)
  }
}

final class TableView: UIScrollView {
  /// Drawn as a label, which is light. The first touch puts selectable words in its place.
  @MainActor
  private final class Cell {
    let words: NSAttributedString
    let label = UILabel()
    var selectable: QuoteAwareTextView?
    let natural: CGFloat
    let longestWord: CGFloat
    var frame = CGRect.zero

    init(_ words: NSAttributedString) {
      self.words = words
      func width(_ text: NSAttributedString) -> CGFloat {
        ceil(text.boundingRect(with: CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude),
                               options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil).width) + 1
      }
      natural = width(words)
      let all = words.string as NSString
      var longest: CGFloat = 0
      for piece in Cell.pieces(all) { longest = max(longest, width(words.attributedSubstring(from: piece))) }
      longestWord = longest

      let drawn = NSMutableAttributedString(attributedString: words)
      words.enumerateAttribute(.link, in: NSRange(location: 0, length: words.length)) { link, range, _ in
        guard link != nil else { return }
        drawn.removeAttribute(.link, range: range)
        drawn.addAttributes(Prose.linkLook, range: range)
      }
      label.attributedText = drawn
      label.numberOfLines = 0
    }

    private static func pieces(_ text: NSString) -> [NSRange] {
      var out: [NSRange] = [], start = 0
      for index in 0...text.length {
        guard index == text.length || [32, 10, 160].contains(text.character(at: index)) else { continue }
        if index > start { out.append(NSRange(location: start, length: index - start)) }
        start = index + 1
      }
      return out
    }

    // Asked of the label itself. A hair too little and it drops its last line.
    func height(_ width: CGFloat) -> CGFloat {
      ceil(label.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
    }
  }

  struct Plan {
    var width: CGFloat
    var columns: [CGFloat]
    var rows: [CGFloat]
    var height: CGFloat { rows.reduce(0, +) }
  }

  private static let side: CGFloat = 10
  private static let above: CGFloat = 8

  private let reader: UITextViewDelegate
  private let grid = UIView()
  private let headerGround = UIView()
  private var rules: [UIView] = []
  private var table: MarkdownTable?
  private var cells: [[Cell]] = []
  private var made: Plan?
  private var placedWidth: CGFloat = 0

  init(delegate: UITextViewDelegate) {
    reader = delegate
    super.init(frame: .zero)
    addSubview(grid)
    grid.addSubview(headerGround)
    headerGround.backgroundColor = UIColor(ThinkTheme.surfaceSubtle).withAlphaComponent(0.7)
    alwaysBounceVertical = false
    alwaysBounceHorizontal = false
    isDirectionalLockEnabled = true
    showsVerticalScrollIndicator = false
    contentInsetAdjustmentBehavior = .never
  }

  required init?(coder: NSCoder) { fatalError("made in code") }

  func show(_ next: MarkdownTable) {
    guard next != table else { return }
    let old = table
    table = next
    made = nil
    placedWidth = 0
    let count = next.header.count
    for (index, row) in ([next.header] + next.rows).enumerated() {
      let before = index == 0 ? old?.header : old.flatMap { index <= $0.rows.count ? $0.rows[index - 1] : nil }
      // While it arrives only its last row changes.
      if index < cells.count, before == row, old?.sides == next.sides, cells[index].count == count { continue }
      let made = (0..<count).map { column in
        Cell(words(column < row.count ? row[column] : "", column: column, header: index == 0, unfinished: next.unfinished && index == next.rows.count))
      }
      if index < cells.count {
        remove(cells[index])
        cells[index] = made
      } else {
        cells.append(made)
      }
      for cell in made { grid.addSubview(cell.label) }
    }
    while cells.count > next.rows.count + 1 { remove(cells.removeLast()) }
    while rules.count < cells.count - 1 {
      let rule = UIView()
      rule.backgroundColor = UIColor(ThinkTheme.border)
      grid.addSubview(rule)
      rules.append(rule)
    }
    while rules.count > max(0, cells.count - 1) { rules.removeLast().removeFromSuperview() }
    setNeedsLayout()
  }

  private func remove(_ row: [Cell]) {
    for cell in row {
      cell.label.removeFromSuperview()
      cell.selectable?.removeFromSuperview()
    }
  }

  private func words(_ text: String, column: Int, header: Bool, unfinished: Bool) -> NSAttributedString {
    let font = header ? UIFont.systemFont(ofSize: 13, weight: .semibold) : UIFont.systemFont(ofSize: 14.5)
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
    let next = plan(columns: columns(for: width), width: width)
    made = next
    return next
  }

  private func plan(columns: [CGFloat], width: CGFloat) -> Plan {
    let rows = cells.map { row in
      zip(row, columns).map { $0.height($1 - 2 * Self.side) }.max().map { max($0, 17) + 2 * Self.above } ?? 0
    }
    return Plan(width: width, columns: columns, rows: rows)
  }

  private func columns(for width: CGFloat) -> [CGFloat] {
    let pad = 2 * Self.side, count = cells.first?.count ?? 0
    return TableShape.columns(
      for: width,
      natural: (0..<count).map { c in cells.map { $0[c].natural }.max()! + pad },
      least: (0..<count).map { c in cells.map { $0[c].longestWord }.max()! + pad },
      isCramped: { widths in cells.contains { row in zip(row, widths).contains { $0.height($1 - pad) > 6 * 19 } } }
    )
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.width > 0, placedWidth != bounds.width else { return }
    placedWidth = bounds.width
    let plan = plan(for: bounds.width)
    let across = max(plan.columns.reduce(0, +), bounds.width)
    var y: CGFloat = 0
    for (index, row) in cells.enumerated() {
      var x: CGFloat = 0
      for (cell, width) in zip(row, plan.columns) {
        cell.frame = CGRect(x: x, y: y, width: width, height: plan.rows[index])
        let inner = CGRect(x: x + Self.side, y: y + Self.above, width: width - 2 * Self.side, height: plan.rows[index] - 2 * Self.above)
        cell.label.frame = CGRect(origin: inner.origin, size: CGSize(width: inner.width, height: cell.height(inner.width)))
        cell.selectable?.frame = cell.label.frame
        x += width
      }
      y += plan.rows[index]
      if index < rules.count { rules[index].frame = CGRect(x: 0, y: y - 0.5, width: across, height: 0.75) }
      if index == 0 { headerGround.frame = CGRect(x: 0, y: 0, width: across, height: y) }
    }
    grid.frame = CGRect(x: 0, y: 0, width: across, height: y)
    contentSize = grid.frame.size
    isScrollEnabled = across > bounds.width + 0.5
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    let hit = super.hitTest(point, with: event)
    guard hit != nil, event?.type != .hover else { return hit }
    let place = convert(point, to: grid)
    guard let cell = cells.lazy.joined().first(where: { $0.frame.contains(place) }) else { return hit }
    let view = cell.selectable ?? {
      let view = QuoteAwareTextView.reading(reader)
      view.clipsToBounds = false
      view.attributedText = cell.words
      view.frame = cell.label.frame
      grid.addSubview(view)
      cell.label.isHidden = true
      cell.selectable = view
      return view
    }()
    return view.hitTest(grid.convert(place, to: view), with: event) ?? hit
  }
}

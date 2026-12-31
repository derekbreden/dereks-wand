import SwiftUI
import ThinkCore

/// Thinking is drawn the way a reply is, in quieter ink.
enum ProseInk { case reply, quiet }

/// What he can do with words he selects or taps, wherever they are drawn.
@MainActor
struct Quoting {
  var quote: (String) -> Void
  var acknowledge: ((String) -> Void)?
  var open: ((URL) -> Void)?
}

/// A bar or a rule drawn beside the words it belongs to.
struct ProseMark: Equatable {
  enum Kind { case bar, rule, ramble }
  var kind: Kind
  var start: Int
  var end: Int
  var x: CGFloat
}

extension NSAttributedString.Key {
  static let spellLine = NSAttributedString.Key("WandSpellLine")
}

/// Lines of a reply as words on the screen.
@MainActor
enum Prose {
  struct Page {
    var text = NSMutableAttributedString()
    var marks: [ProseMark] = []
  }

  static let ink = NativeColor(ThinkTheme.ink)
  static let secondInk = NativeColor(ThinkTheme.inkSecondary)
  static let quietInk = NativeColor(ThinkTheme.inkTertiary)
  nonisolated static let codeGround = NativeColor(ThinkTheme.surfaceSubtle)
  static let linkInk = NativeColor(ThinkTheme.chat)
  static let barInk = NativeColor(ThinkTheme.chat).withAlphaComponent(0.55)
  static let ruleInk = NativeColor(ThinkTheme.borderStrong)
  static let linkLook: [NSAttributedString.Key: Any] = [
    .foregroundColor: linkInk, .underlineStyle: NSUnderlineStyle.single.rawValue,
  ]

  private static func size(_ ink: ProseInk) -> CGFloat { ink == .reply ? Fit.words : Fit.quietWords }

  /// The system font draws a ticked box and has no empty one, so both boxes come from one that has the pair.
  /// Menlo's lines are as deep as the system's, so a box doesn't push the next line away.
  private static func markerFont(_ sign: String, _ ink: ProseInk) -> NativeFont {
    if sign.contains(where: { "☐☑".contains($0) }), let boxes = NativeFont(name: "Menlo-Regular", size: size(ink) + 2) { return boxes }
    return .monospacedDigitSystemFont(ofSize: size(ink) - 0.5, weight: .semibold)
  }

  /// How far in the words of a line begin.
  static func inset(_ nest: some Sequence<Nest>, ink: ProseInk = .reply) -> CGFloat {
    nest.reduce(0) { x, step in
      switch step {
      case .quote: return x + 14
      case .list(let widest):
        let marker = (widest as NSString).size(withAttributes: [.font: markerFont(widest, ink)]).width
        return x + max(20, ceil(marker) + 9)
      }
    }
  }

  static func write(_ lines: [ProseLine], from first: Int = 0, ink: ProseInk) -> (text: NSMutableAttributedString, starts: [Int]) {
    let out = NSMutableAttributedString()
    var starts: [Int] = []
    for index in first..<max(first, lines.count) {
      starts.append(out.length)
      out.append(write(lines[index], next: index + 1 < lines.count ? lines[index + 1] : nil, isFirst: index == 0, ink: ink))
    }
    return (out, starts)
  }

  private static func write(_ line: ProseLine, next: ProseLine?, isFirst: Bool, ink kind: ProseInk) -> NSAttributedString {
    let body = size(kind)
    var font = NativeFont.systemFont(ofSize: body)
    var color = kind == .quiet || line.nest.contains(.quote) ? secondInk : ink
    var before: CGFloat = 0
    var tall: CGFloat = kind == .quiet ? 1.3 : 1.38
    let words = inset(line.nest, ink: kind)
    var start = words
    let out = NSMutableAttributedString()

    switch line.kind {
    case .heading(let level):
      let sizes: [CGFloat] = [21, 19, 17.5, 16.5, 15.5, 14.5]
      font = .systemFont(ofSize: sizes[min(max(level, 1), 6) - 1] - (16 - body), weight: .semibold)
      if level < 6, kind == .reply { color = ink }
      before = isFirst ? 0 : 12
      tall = 1.24
    case .item(let sign):
      start = inset(line.nest.dropLast(), ink: kind)
      // As a sign, never as an emoji.
      out.append(NSAttributedString(string: sign.replacingOccurrences(of: "☑", with: "☑\u{FE0E}") + "\t",
                                    attributes: [.font: markerFont(sign, kind), .foregroundColor: secondInk]))
    case .divider:
      out.append(NSAttributedString(string: "\u{00A0}", attributes: [.font: NativeFont.systemFont(ofSize: 7)]))
    case .paragraph:
      break
    }
    out.append(inline(line.text, font: font, color: color, unfinished: line.unfinished))
    if next != nil { out.append(NSAttributedString(string: "\n", attributes: [.font: font])) }

    // A line break inside a paragraph leaves no gap. Only the paragraph's own end does.
    let text = out.string as NSString
    var place = 0
    while place < text.length {
      let range = text.paragraphRange(for: NSRange(location: place, length: 0))
      let style = NSMutableParagraphStyle()
      style.firstLineHeadIndent = place == 0 ? start : words
      style.headIndent = words
      style.tabStops = [NSTextTab(textAlignment: .left, location: words)]
      style.defaultTabInterval = 28
      style.lineHeightMultiple = tall
      style.maximumLineHeight = font.lineDepth * tall  // a sign may come from a taller font than its words
      style.paragraphSpacingBefore = place == 0 ? before : 0
      if NSMaxRange(range) == text.length { style.paragraphSpacing = gap(line, next) }
      out.addAttribute(.paragraphStyle, value: style, range: range)
      place = NSMaxRange(range)
    }
    return out
  }

  private static func gap(_ line: ProseLine, _ next: ProseLine?) -> CGFloat {
    guard let next else { return 0 }
    if case .heading = line.kind { return 5 }
    if case .list = line.nest.first, line.nest.first == next.nest.first { return 5 }
    return 8
  }

  /// Draw the line and caption beside his actual character. They don't go into
  /// the text storage, so one selection can still cross the whole reply.
  static func sentMarks(_ words: MarkedWords, in storage: NSMutableAttributedString, font: NativeFont) -> [ProseMark] {
    guard let at = words.tangent, at < storage.length else { return [] }
    let start = max(0, at + 1)
    if start < storage.length {
      storage.addAttribute(.foregroundColor, value: secondInk, range: NSRange(location: start, length: storage.length - start))
    }
    guard at >= 0 else { return [] }
    storage.addAttributes([.font: NativeFont.monospacedSystemFont(ofSize: font.pointSize, weight: .medium),
                           .foregroundColor: NativeColor(ThinkTheme.code)], range: NSRange(location: at, length: 1))
    let x = ceil(font.pointSize)
    return [ProseMark(kind: words.hasRamble ? .ramble : .rule, start: at, end: at + 1, x: x)]
  }

  static let rambleLabel = NSAttributedString(string: "Ramble", attributes: [
    .font: NativeFont.systemFont(ofSize: 12, weight: .medium), .foregroundColor: secondInk,
  ])

  static func marks(_ lines: [ProseLine], starts: [Int], length: Int, ink: ProseInk) -> [ProseMark] {
    var out: [ProseMark] = []
    var bars: [Int: Int] = [:]  // the bar running at each depth
    for (index, line) in lines.enumerated() {
      let end = index + 1 < starts.count ? starts[index + 1] - 1 : length
      for depth in line.nest.indices where line.nest[depth] == .quote {
        let place = line.nest[...depth]
        if index > 0, lines[index - 1].nest.count > depth, lines[index - 1].nest[...depth] == place, let bar = bars[depth] {
          out[bar].end = end
        } else {
          bars[depth] = out.count
          out.append(.init(kind: .bar, start: starts[index], end: end, x: inset(place.dropLast(), ink: ink)))
        }
      }
      if line.kind == .divider {
        out.append(.init(kind: .rule, start: starts[index], end: end, x: inset(line.nest, ink: ink)))
      }
    }
    return out
  }

  static func inline(_ text: String, font: NativeFont, color: NativeColor, unfinished: Bool = false,
                     breaks: Bool = false) -> NSMutableAttributedString {
    let out = NSMutableAttributedString()
    for run in InlineParser.runs(text, unfinished: unfinished, breaks: breaks) {
      var look: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: run.quiet ? quietInk : color]
      if run.code {
        look[.font] = NativeFont.monospacedSystemFont(ofSize: max(12, font.pointSize - 1.5), weight: run.bold ? .semibold : .regular)
        look[.backgroundColor] = codeGround
      } else if run.bold || run.italic {
        look[.font] = font.made(bold: run.bold, italic: run.italic)
      }
      if run.strike, !run.quiet {
        look[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        look[.foregroundColor] = secondInk
      }
      if let link = run.link, let url = URL(string: link) { look[.link] = url }
      out.append(NSAttributedString(string: run.text, attributes: look))
    }
    return out
  }

  /// The same words for a title that isn't selected.
  static func title(_ text: String) -> AttributedString {
    InlineParser.runs(text).reduce(into: AttributedString()) { out, run in
      var piece = AttributedString(run.text)
      var intent = InlinePresentationIntent()
      if run.bold { intent.insert(.stronglyEmphasized) }
      if run.italic { intent.insert(.emphasized) }
      if run.code { intent.insert(.code) }
      if run.strike, !run.quiet { intent.insert(.strikethrough) }
      if !intent.isEmpty { piece.inlinePresentationIntent = intent }
      out += piece
    }
  }

  /// A spell keeps his line breaks and his spacing. Each line remembers itself, so a tap can quote it.
  static func spell(_ text: String) -> Page {
    var page = Page()
    let font = NativeFont.spell
    var wasQuoted = false
    for (index, raw) in text.components(separatedBy: "\n").enumerated() {
      if index != 0 { page.text.append(NSAttributedString(string: "\n", attributes: [.font: font])) }
      let quoted = raw.hasPrefix(">")
      let line = quoted ? String(raw.drop { $0 == ">" || $0 == " " }) : raw
      let style = NSMutableParagraphStyle()
      style.lineSpacing = 4
      if quoted {
        style.firstLineHeadIndent = 14
        style.headIndent = 14
      }
      let row = inline(line, font: font, color: quoted ? secondInk : ink)
      row.addAttributes([.spellLine: line, .paragraphStyle: style], range: NSRange(location: 0, length: row.length))
      let start = page.text.length
      page.text.append(row)
      if quoted {
        if wasQuoted { page.marks[page.marks.count - 1].end = page.text.length }
        else { page.marks.append(.init(kind: .bar, start: start, end: page.text.length, x: 0)) }
      }
      wasQuoted = quoted
    }
    return page
  }

  /// Selected words as he would write them, without the signs that only place them on the screen.
  static func plain(_ text: String) -> String {
    text.replacingOccurrences(of: "\u{FE0E}", with: "")
      .replacingOccurrences(of: #"(?m)^((?:\d+[.)] ?)?[•◦▪☐☑]?)\t"#, with: "$1 ", options: .regularExpression)
      .replacingOccurrences(of: "\u{00A0}\n", with: "\n")
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }
}

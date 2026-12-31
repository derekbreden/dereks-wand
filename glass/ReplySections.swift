import SwiftUI
import ThinkCore

/// Called before something he tapped opens or closes, so the transcript stays where he is
/// reading instead of following its end.
struct HoldStill: Equatable {
  weak var place: AnyObject?
  var hold: @MainActor () -> Void = {}

  @MainActor func callAsFunction() { hold() }

  // One transcript is one value, so a reply on its way doesn't draw every row above it again.
  static func == (one: Self, other: Self) -> Bool { one.place === other.place }
}

extension EnvironmentValues {
  @Entry var holdStill = HoldStill()
}

/// A reply, or a part of one: words, code, tables, pictures, live pages and folds, in order.
struct SectionsView: View {
  let sections: [MarkdownSection]
  let store: ThinkAppStore
  let quoting: Quoting
  var ink: ProseInk = .reply

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      ForEach(Array(sections.enumerated()), id: \.offset) { _, section in
        switch section {
        case .prose(let lines):
          SelectableMarkdownText(lines: lines, ink: ink, quoting: quoting)
        case .code(let language, let text, let nest):
          CodeCard(language: language, text: text, quoting: quoting).padding(.leading, Prose.inset(nest, ink: ink))
        case .table(let table, let nest):
          TableCard(table: table, quoting: quoting).padding(.leading, Prose.inset(nest, ink: ink))
        case .picture(let caption, let target, let nest):
          ReplyPicture(target: target, caption: caption, store: store).padding(.leading, Prose.inset(nest, ink: ink))
        case .visual(let title, let target, let nest):
          LivePageCard(title: title, target: target, store: store).padding(.leading, Prose.inset(nest, ink: ink))
        case .fold(let title, let open, let inside, let nest):
          FoldView(title: title, startsOpen: open, sections: inside, store: store, quoting: quoting, ink: ink)
            .padding(.leading, Prose.inset(nest, ink: ink))
        }
      }
    }
  }
}

/// The box around anything that isn't plain words.
struct ReplyCard: ViewModifier {
  var ground = ThinkTheme.canvas

  func body(content: Content) -> some View {
    content
      .background(ground)
      .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
  }
}

// MARK: - Folds

struct FoldView: View {
  let title: String
  let sections: [MarkdownSection]
  let store: ThinkAppStore
  let quoting: Quoting
  let ink: ProseInk
  @State private var isOpen: Bool
  @Environment(\.holdStill) private var holdStill

  init(title: String, startsOpen: Bool, sections: [MarkdownSection], store: ThinkAppStore, quoting: Quoting, ink: ProseInk) {
    self.title = title
    self.sections = sections
    self.store = store
    self.quoting = quoting
    self.ink = ink
    _isOpen = State(initialValue: startsOpen)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Button.wand {
        holdStill()
        withAnimation(.snappy(duration: 0.2)) { isOpen.toggle() }
      } label: {
        HStack(alignment: .firstTextBaseline, spacing: 9) {
          Image(systemName: "chevron.right")
            .font(.system(size: 11.5, weight: .semibold))
            .foregroundStyle(ThinkTheme.inkTertiary)
            .rotationEffect(.degrees(isOpen ? 90 : 0))
          Text(Prose.title(title))
            .font(.system(size: ink == .reply ? 15.5 : 14, weight: .medium))
            .foregroundStyle(ink == .reply ? ThinkTheme.ink : ThinkTheme.inkSecondary)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 11)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityHint(isOpen ? "Closes" : "Opens")

      if isOpen {
        Divider().overlay(ThinkTheme.border)
        SectionsView(sections: sections, store: store, quoting: quoting, ink: ink)
          .padding(12)
      }
    }
    .modifier(ReplyCard())
  }
}

// MARK: - Code

struct CodeCard: View {
  let language: String
  let text: String
  let quoting: Quoting
  @State private var wraps: Bool?
  @State private var isWide = false
  @State private var copied = false
  @Environment(\.holdStill) private var holdStill

  var body: some View {
    // A drawing only makes sense with its lines whole. Anything else reads better wrapped.
    let wraps = wraps ?? !CodeShape.isDrawing(text)
    VStack(spacing: 0) {
      HStack(spacing: 14) {
        Text(language.isEmpty ? "code" : language)
          .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
          .foregroundStyle(ThinkTheme.inkSecondary)
          .lineLimit(1)
        Spacer(minLength: 0)
        if isWide {
          Button.wand {
            holdStill()
            self.wraps = !wraps
          } label: {
            Text(wraps ? "Whole lines" : "Wrap").foregroundStyle(ThinkTheme.inkSecondary)
          }
          .accessibilityHint(wraps ? "Keeps each line whole, to scroll sideways" : "Fits the lines to the screen")
        }
        Button.wand {
          quoting.quote("```\(language)\n\(text)\n```")
        } label: {
          Label("Quote", systemImage: "quote.bubble").foregroundStyle(ThinkTheme.chat)
        }
        Button.wand {
          Clipboard.take(text)
          copied = true
          Task {
            try? await Task.sleep(for: .seconds(1.5))
            copied = false
          }
        } label: {
          Text(copied ? "Copied" : "Copy").foregroundStyle(ThinkTheme.inkSecondary)
        }
      }
      .buttonStyle(.plain)
      .font(.system(size: 11.5, weight: .semibold))
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .background(ThinkTheme.surfaceSubtle.opacity(0.7))

      Divider().overlay(ThinkTheme.border)

      CodeText(text: text, wraps: wraps, isWide: $isWide, quoting: quoting)
    }
    .modifier(ReplyCard(ground: ThinkTheme.codeBlockBg))
  }
}

enum CodeShape {
  /// Boxes and arrows, or columns lined up by hand.
  static func isDrawing(_ text: String) -> Bool {
    if text.unicodeScalars.contains(where: { (0x2500...0x259F).contains($0.value) }) { return true }
    var columns: [Int: Int] = [:]
    for line in text.split(separator: "\n") {
      var gap = 0, begun = false
      for (column, letter) in line.enumerated() {
        if letter == " " {
          gap += 1
          continue
        }
        if begun, gap >= 2 { columns[column, default: 0] += 1 }
        begun = true
        gap = 0
      }
    }
    return columns.values.contains { $0 >= 3 }
  }
}

// MARK: - Tables

struct TableCard: View {
  let table: MarkdownTable
  let quoting: Quoting

  var body: some View {
    TableGrid(table: table, quoting: quoting).modifier(ReplyCard())
  }
}

/// Two or three columns share the width there is. More of them scroll sideways, each wide enough to read.
enum TableShape {
  static func columns(for width: CGFloat, natural: [CGFloat], least: [CGFloat], isCramped: ([CGFloat]) -> Bool) -> [CGFloat] {
    guard !natural.isEmpty else { return [] }
    let least = least.map { max(44, $0) }
    let whole = natural.reduce(0, +)
    if whole <= width {
      let spare = (width - whole) / whole
      return natural.map { $0 + $0 * spare }
    }

    // Every column first gets its longest word, as far as an even share allows. What is left
    // goes first to the columns that need little more, then to the ones with the most to say.
    var fitted = share(width, among: least, weights: least.map { _ in 1 })
    let spare = width - fitted.reduce(0, +)
    let more = share(spare, among: zip(natural, fitted).map { max(0, $0 - $1) }, weights: natural.map { $0.squareRoot() })
    fitted = zip(fitted, more).map { $0 + $1 }

    if natural.count > 3, least.reduce(0, +) > width || isCramped(fitted) { return natural.map { min(max($0, 64), 210) } }
    return fitted
  }

  /// Splits a width, giving no one more than they asked for.
  private static func share(_ width: CGFloat, among wants: [CGFloat], weights: [CGFloat]) -> [CGFloat] {
    var given = wants.map { _ in CGFloat(0) }
    var waiting = Set(wants.indices.filter { wants[$0] > 0 })
    var left = width
    while !waiting.isEmpty, left > 0.5 {
      let total = waiting.reduce(0) { $0 + weights[$1] }
      let content = waiting.filter { wants[$0] <= left * weights[$0] / total }
      if content.isEmpty {
        for index in waiting { given[index] = left * weights[index] / total }
        break
      }
      for index in content {
        given[index] = wants[index]
        left -= wants[index]
      }
      waiting.subtract(content)
    }
    return given
  }
}

import SwiftUI
import ThinkCore

struct MessageRowView: View {
  let store: ThinkAppStore
  let message: ChatMessage

  @State private var activityExpanded = false

  // Like an open definition, a reading belongs to the moment it was opened.
  // A note can arrive for these words while Derek is trying a different cut.
  private struct Reading: Identifiable {
    let id = UUID()
    let words: WordChanges
  }
  @State private var reading: Reading?
  @Environment(\.holdStill) private var holdStill

  var body: some View {
    if message.role == .user {
      userBubble
    } else {
      assistantMessage
    }
  }

  // MARK: - His message: his exact characters, with the passages he quoted set apart

  private var userBubble: some View {
    let segments = QuoteComposerFormatter.passages(message.text)
    let divider = TangentDraft.divider(in: message.text)
    return VStack(alignment: .trailing, spacing: 6) {
      if let badge = message.badge, !badge.isEmpty {
        Text(badge)
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(ThinkTheme.chat)
          .multilineTextAlignment(.trailing)
          .padding(.horizontal, 8)
          .padding(.vertical, 3)
          .background(ThinkTheme.chat.opacity(0.11), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      }

      if !message.attachments.isEmpty {
        SentFiles(files: message.attachments, store: store)
          .frame(maxWidth: Fit.oneFile.width)
      }

      if !segments.isEmpty {
        VStack(alignment: .leading, spacing: 8) {
          ForEach(segments, id: \.start) { passage in
            switch passage.segment {
            case .quote(let excerpt):
              HStack(alignment: .top, spacing: 8) {
                RoundedRectangle(cornerRadius: 2)
                  .fill(ThinkTheme.chat.opacity(0.75))
                  .frame(width: 3)
                SentText(words: MarkedWords(excerpt, feedback: nil, spans: []), quoting: quoting(author: nil),
                         isQuote: true, inspect: { _ in })
                  .fixedSize(horizontal: false, vertical: true)
              }
              .fixedSize(horizontal: false, vertical: true)
              .padding(.horizontal, 10)
              .padding(.vertical, 7)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(ThinkTheme.surface.opacity(0.72), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .stroke(ThinkTheme.border, lineWidth: 0.75)
              )

            case .prose(let reply):
              let words = MarkedWords(reply, offset: passage.start, feedback: message.feedback, spans: message.spans,
                                      divider: divider, messageLength: message.text.utf16.count)
              if words.tangent == 0, reply == "(" {
                TangentDivider(rambling: words.hasRamble)
              } else {
                SentPassage(words: words, readings: message.readings, store: store, quoting: quoting(author: nil))
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
          }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .background(ThinkTheme.userBubble, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: 16, style: .continuous)
            .stroke(ThinkTheme.userBubbleBorder, lineWidth: 1)
        )
        .frame(maxWidth: Fit.his, alignment: .trailing)
      }
      if message.feedback?.tokens.contains(where: { $0.kind == "implicit" || $0.kind == "rewrite" }) == true {
        let words = WordChanges(message.text, feedback: message.feedback)
        if !words.edits.isEmpty {
          Button.wand { reading = Reading(words: words) } label: {
            Label("Pull apart", systemImage: "arrow.left.and.right")
              .font(.system(size: 12, weight: .medium))
              .foregroundStyle(ThinkTheme.teal)
              .padding(.vertical, 5)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      }
      OrderDetails(store: store, text: message.text, spans: message.spans,
                   quotes: message.quotes, readings: message.readings, sent: true)
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
    .sheet(item: $reading) { opened in PullApart(words: opened.words) }
  }

  // MARK: - A reply: what was done, the words, and how it ended

  private var assistantMessage: some View {
    let activity = ActivitySummary(message)
    return VStack(alignment: .leading, spacing: 10) {
      if let activity { activityRow(activity) }

      if let lanes = message.lanes, !lanes.isEmpty {
        VStack(alignment: .leading, spacing: 10) {
          ForEach(lanes.keys.sorted(), id: \.self) { laneName in
            VStack(alignment: .leading, spacing: 6) {
              Text(laneName)
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(ThinkTheme.inkSecondary)
              answer(lanes[laneName] ?? "", author: laneName)
            }
            .padding(12)
            .modifier(ReplyCard())
          }
        }
      } else if !message.text.isEmpty {
        answer(message.text, author: nil)
      }

      // The row above says it until there are words.
      if message.status == .streaming, activity?.isLive != true {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
          PulsingLiveDot(color: ThinkTheme.live, size: 7)
          Text(message.liveWords)
            .font(.system(size: 12.5, weight: .medium))
            .foregroundStyle(ThinkTheme.inkTertiary)
            .lineLimit(2)
        }
      }

      if let ending = message.ending {
        aside(ending, symbol: "stop.circle", tint: ThinkTheme.inkTertiary)
      }
      if let error = message.error, !error.isEmpty {
        aside(error, symbol: "exclamationmark.circle", tint: ThinkTheme.danger)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// What the Mac says about a reply, apart from the agent's words and his.
  private func aside(_ words: String, symbol: String, tint: Color) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 7) {
      Image(systemName: symbol).foregroundStyle(tint)
      Text(words)
        .foregroundStyle(ThinkTheme.inkSecondary)
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
    }
    .font(.system(size: 13.5, weight: .medium))
  }

  private func quoting(author: String?) -> Quoting {
    Quoting(
      quote: { store.addQuote(excerpt: $0, sourceMessageID: message.id, sourceRole: message.role, author: author) },
      acknowledge: {
        store.addQuote(excerpt: $0, sourceMessageID: message.id, sourceRole: message.role, author: author, reply: "word.")
      },
      open: { store.openLink($0) }
    )
  }

  @ViewBuilder
  private func answer(_ text: String, author: String?) -> some View {
    if let split = ReturnSpell(text) {
      SpellCardView(store: store, message: message, content: split, author: author)
        .attentionRegion(message: message.id, target: "spell", text: split.spell, whole: text)
      if !split.notes.isEmpty {
        sections(split.notes, author: author)
          .attentionRegion(message: message.id, target: "notes", text: split.notes, whole: text)
      }
    } else {
      // Said on the way to an answer, so the answer stands out.
      sections(text, author: author, ink: message.working ? .quiet : .reply)
        .attentionRegion(message: message.id, target: "reply", text: text)
    }
  }

  private func sections(_ text: String, author: String?, ink: ProseInk = .reply) -> some View {
    SectionsView(sections: ReplyReader.read(text, unfinished: message.status == .streaming),
                 store: store, quoting: quoting(author: author), ink: ink)
  }

  private func activityRow(_ activity: ActivitySummary) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Button.wand {
        guard activity.opens else { return }
        holdStill()
        withAnimation(.snappy(duration: 0.2)) { activityExpanded.toggle() }
      } label: {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          if activity.isLive { PulsingLiveDot(color: ThinkTheme.live, size: 7) }
          Text(activity.words)
            .font(.system(size: 13.5, weight: .medium))
            .foregroundStyle(ThinkTheme.inkSecondary)
            .lineLimit(2)
            .multilineTextAlignment(.leading)
          Spacer(minLength: 0)
          if activity.opens {
            Image(systemName: "chevron.right")
              .font(.system(size: 11.5, weight: .semibold))
              .foregroundStyle(ThinkTheme.inkTertiary)
              .rotationEffect(.degrees(activityExpanded ? 90 : 0))
          }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)

      if activityExpanded, activity.opens {
        Divider().overlay(ThinkTheme.border)
        VStack(alignment: .leading, spacing: 9) {
          ForEach(Array(message.tools.enumerated()), id: \.offset) { _, tool in StepLine(tool: tool) }
          if message.thinking.contains(where: { !$0.isWhitespace }) {
            sections(message.thinking, author: nil, ink: .quiet)
          }
        }
        .padding(12)
      }
    }
    .modifier(ReplyCard())
  }
}

/// One thing the agent did, all of it.
private struct StepLine: View {
  let tool: ToolEvent

  var body: some View {
    let detail = tool.detail ?? ""
    let failed = tool.state == "error"
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: failed ? "exclamationmark" : symbol)
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(failed ? ThinkTheme.danger : ThinkTheme.inkTertiary)
        .frame(width: 16)
      (Text(tool.name).fontWeight(.medium).foregroundStyle(ThinkTheme.inkSecondary)
        + Text(detail.isEmpty ? "" : "  " + detail).foregroundStyle(ThinkTheme.inkSecondary)
        + Text(failed ? "  Didn’t work." : "").foregroundStyle(ThinkTheme.danger))
        .font(.system(size: 13))
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  /// The Mac's plain names. A sentence, or a name from an older Mac, gets the plain one.
  private var symbol: String {
    switch tool.name.lowercased() {
    case "command", "bash", "shell", "exec_command", "run_command": "terminal"
    case "file", "read", "read_file", "view_file": "doc.text"
    case "edit", "write", "multiedit", "apply_patch", "write_to_file": "pencil"
    case "search", "grep", "glob", "grep_search": "magnifyingglass"
    case "web search", "web page", "browser", "websearch", "webfetch": "globe"
    case "picture", "view_image", "image_generation": "photo"
    case "screen": "display"
    case "aide", "agent", "task": "person"
    case "message", "sendmessage": "bubble.left"
    case "plan", "todowrite", "update_plan": "list.bullet"
    case "summary": "text.alignleft"
    case "skill": "wand.and.stars"
    case "timer": "timer"
    case "question", "askuserquestion": "questionmark"
    case "tool": "wrench.adjustable"
    default: "checkmark"
    }
  }
}

struct PulsingLiveDot: View {
  let color: Color
  var size: CGFloat = 8
  @State private var pulse = false

  var body: some View {
    Circle()
      .fill(color)
      .frame(width: size, height: size)
      // The keyboard can dismiss as this dot appears. Only opacity should repeat.
      .animation(.easeInOut(duration: 1.0).repeatForever(autoreverses: true)) { dot in
        dot.opacity(pulse ? 0.45 : 1.0)
      }
      .onAppear { pulse = true }
  }
}

/// Remembers how finished replies read. One on its way is read afresh as each word arrives.
@MainActor
enum ReplyReader {
  private static var read: [String: [MarkdownSection]] = [:]
  private static var order: [String] = []

  static func read(_ text: String, unfinished: Bool) -> [MarkdownSection] {
    if unfinished { return MarkdownParser.parse(text, unfinished: true) }
    if let known = read[text] { return known }
    let sections = MarkdownParser.parse(text)
    read[text] = sections
    order.append(text)
    if order.count > 400 { read[order.removeFirst()] = nil }
    return sections
  }
}

private struct SentPassage: View {
  let words: MarkedWords
  let readings: [BookReading]
  let store: ThinkAppStore
  let quoting: Quoting
  @State private var reading: MarkedWords.Reading?

  private func inspect(_ offset: Int) {
    reading = words.reading(at: offset, readings: readings, book: store.wand.charms)
    if reading != nil { WandTaps.shared.tap() }
  }

  var body: some View {
    SentText(words: words, quoting: quoting, isQuote: false, inspect: inspect)
      .accessibilityActions {
        ForEach(Array(words.marks.enumerated()), id: \.offset) { _, mark in
          Button("Read “\(words.excerpt(mark).prefix(60))”") { inspect(mark.range.location) }
        }
      }
      .popover(item: $reading) { item in
        ScrollView {
          VStack(alignment: .leading, spacing: 10) {
            Text(item.passage).font(.headline).lineLimit(3)
            ForEach(item.notes, id: \.self) { Text($0).font(.callout).textSelection(.enabled) }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(16)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(idealWidth: 290, maxWidth: 320, maxHeight: 290)
        .presentationCompactAdaptation(.popover)
      }
  }
}

/// The original remains selectable in the bubble. The copy in the sheet
/// can be pulled apart and put back together without touching any draft.
private struct PullApart: View {
  let words: WordChanges
  @State private var chosen: Set<Int> = []
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Text("Pull apart").font(.headline)
        Spacer()
        Button.wand("Done") { dismiss() }.keyboardShortcut(.cancelAction)
      }
      .padding()
      Divider()
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          Text("Try a different reading. Your original stays in the room.")
            .font(.callout).foregroundStyle(ThinkTheme.inkSecondary)
          ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) { actions }.fixedSize()
            VStack(alignment: .leading, spacing: 10) { actions }
          }
          .buttonStyle(.bordered)
          .controlSize(.small)
          let result = words.together(chosen)
          Text(verbatim: result.isEmpty ? "No words left." : result)
            .font(.body).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.leading, 13)
            .overlay(alignment: .leading) {
              Rectangle().fill(chosen.isEmpty ? ThinkTheme.inkSecondary : ThinkTheme.teal).frame(width: 3)
            }
          ForEach(Array(words.edits.enumerated()), id: \.element.id) { index, edit in
            Divider()
            piece(edit, number: index + 1)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding()
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: chosen)
      }
    }
    .foregroundStyle(ThinkTheme.ink).tint(ThinkTheme.teal)
    .background(ThinkTheme.surface)
    #if os(macOS)
    .frame(minWidth: 420, idealWidth: 510, minHeight: 350, idealHeight: 560)
    #else
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
    #endif
  }

  @ViewBuilder private var actions: some View {
    Button.wand("As sent") { chosen.removeAll() }
    Button.wand("Next change →") {
      if let first = words.next(in: chosen) { chosen = words.choosing(first, in: chosen) }
    }.disabled(words.next(in: chosen) == nil)
    Button.wand("Together") { chosen = words.combined }
  }

  private func piece(_ edit: WordChanges.Edit, number: Int) -> some View {
    let on = chosen.contains(edit.id)
    return VStack(alignment: .leading, spacing: 8) {
      Button.wand {
        if on { chosen.remove(edit.id) } else { chosen = words.choosing(edit, in: chosen) }
      } label: {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          Text(on ? "✓" : String(number)).font(.callout.bold())
            .frame(minWidth: 26, minHeight: 26)
            .foregroundStyle(on ? ThinkTheme.surface : ThinkTheme.teal)
            .background(on ? ThinkTheme.teal : ThinkTheme.surfaceSubtle, in: Circle())
          VStack(alignment: .leading, spacing: 5) {
            Text(verbatim: edit.before).strikethrough(on)
              .foregroundStyle(on ? ThinkTheme.inkSecondary : ThinkTheme.ink)
            Text(verbatim: edit.after.isEmpty ? "Leave out" : "→ " + edit.after)
              .foregroundStyle(ThinkTheme.teal).fontWeight(.medium)
          }.fixedSize(horizontal: false, vertical: true)
        }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityValue(on ? "Tried" : "As sent")
      ForEach(edit.notes, id: \.self) { note in
        Text(verbatim: note).textSelection(.enabled).font(.callout).foregroundStyle(ThinkTheme.inkSecondary)
          .fixedSize(horizontal: false, vertical: true).padding(.leading, 36)
      }
    }
  }
}

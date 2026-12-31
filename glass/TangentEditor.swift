import SwiftUI
import ThinkCore

/// Keep the choice legible when the keyboard leaves room only for the header.
struct QuoteReplyKinds: View {
  let quotes: [QuoteItem]

  private var label: String {
    let spell = quotes.contains { !$0.reply.spell.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    let ramble = quotes.contains { !$0.reply.rambling.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    if spell { return ramble ? "Spell + ramble" : "Spell" }
    return ramble ? "Ramble" : "As quoted"
  }

  var body: some View {
    Text(label)
      .font(.system(size: 12, weight: .medium))
      .foregroundStyle(ThinkTheme.live)
      .lineLimit(1)
      .minimumScaleFactor(0.8)
  }
}

/// The same boundary when he writes, holds a reply and reads the order he sent.
struct TangentDivider: View {
  let rambling: Bool

  var body: some View {
    HStack(spacing: 8) {
      Text("(")
        .font(.system(.body, design: .monospaced, weight: .medium))
        .foregroundStyle(ThinkTheme.code)
      Rectangle().fill(ThinkTheme.borderStrong).frame(height: 1)
      if rambling {
        Text("Ramble")
          .font(.caption.weight(.medium))
          .foregroundStyle(ThinkTheme.inkSecondary)
      }
    }
    .allowsHitTesting(false)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(rambling ? "Ramble" : "Tangent. Careful spelling ends here.")
  }
}

struct HeldReply: View {
  let reply: TangentDraft

  var body: some View {
    if reply.hasWords {
      VStack(alignment: .leading, spacing: 4) {
        if !reply.spell.text.isEmpty { Text(reply.spell.text) }
        if !reply.rambling.text.isEmpty {
          TangentDivider(rambling: true)
          Text(reply.rambling.text).foregroundStyle(ThinkTheme.inkSecondary)
        }
      }
      .font(.callout)
    }
  }
}

extension ComposeSheetFocus {
  var inputLabel: String {
    if isRambling { return writingLabel }
    return quoteID == nil ? "Spell carefully" : "Spell carefully on quote"
  }

  var writingLabel: String {
    if quoteID != nil { return isRambling ? "Ramble on quote" : "Spell on quote" }
    return isRambling ? "Rambling" : "Spell"
  }
}

extension ThinkAppStore {
  var liveRambleContext: String? {
    guard activeRunId != nil, runSpell == nil,
          let message = messages.last(where: { $0.role == .user }),
          message.text.hasPrefix("("),
          let line = TangentDraft.divider(in: message.text), line.location == 0,
          NSMaxRange(line) < message.text.utf16.count else { return nil }
    let engine = currentSession?.engine ?? selectedEngineId
    return engine.map { shortEngineLabel($0) + " · Rambling" } ?? "Rambling"
  }

  var dictationLabel: String {
    switch voice.state {
    case .connecting: return "Starting microphone…"
    case .finalizing: return "Finishing transcript…"
    case .idle: return ""
    case .recording:
      if let index = stagedQuotes.firstIndex(where: { $0.id == voice.target.quoteID }) {
        return "Quote \(index + 1) · " + (voice.target.isRambling ? "Rambling…" : "Spell…")
      }
      return voice.target.isRambling ? "Dictating rambling…" : "Dictating spell…"
    }
  }
}

/// A quote has both sides of its own. The compact phone deck opens the chosen
/// side for typing. Its microphones go straight to those same two fields.
struct TangentEditor: View {
  let store: ThinkAppStore
  @Binding var focused: ComposeSheetFocus?
  var expanded = false
  var quote: QuoteItem?
  var openForWriting: ((ComposeSheetFocus) -> Void)?

  var body: some View {
    let draft = quote?.reply ?? store.composer
    let spell = quote.map { ComposeSheetFocus.quote($0.id) } ?? .spell
    let ramble = quote.map { ComposeSheetFocus.quoteRambling($0.id) } ?? .rambling
    let placeholder = store.activeRunId != nil ? "Steer with a spell…" : "Write a spell…"
    let amber = Color(red: 1, green: 203 / 255, blue: 71 / 255)
    let outline = RoundedRectangle(cornerRadius: 9, style: .continuous)
    VStack(alignment: .leading, spacing: expanded ? 8 : 0) {
      VStack(spacing: 0) {
        HStack(spacing: 6) {
          Image(systemName: "exclamationmark.triangle.fill")
          Text("SPELL CAREFULLY").tracking(0.7)
        }
        .font(.subheadline.weight(.heavy))
        .foregroundStyle(Color(white: 0.10))
        .multilineTextAlignment(.center)
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity)
        .background(amber, in: UnevenRoundedRectangle(topLeadingRadius: 9, topTrailingRadius: 9, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture {
          WandTaps.shared.tap()
          if let openForWriting { openForWriting(spell) }
          else { focused = spell }
        }
        .accessibilityHidden(true) // Announced by the input itself.

        row(spell, draft: draft.spell, placeholder: quote == nil ? placeholder : "Spell…")
          .padding(.leading, 9)
          .padding(.trailing, 5)
          .padding(.vertical, 4)
      }
      .background(amber.opacity(0.08), in: outline)
      .overlay { outline.strokeBorder(amber, lineWidth: 2).allowsHitTesting(false) }
      .id(spell)
      TangentDivider(rambling: !draft.rambling.text.isEmpty)
      row(ramble, draft: draft.rambling, placeholder: "Ramble…")
        .id(ramble)
    }
  }

  private func lines(_ field: ComposeSheetFocus, recording: Bool) -> Int {
    #if os(macOS)
    return expanded ? 18 : (quote == nil ? 5 : 4)
    #else
    if expanded { return 20 }
    guard focused == field || recording else { return 3 }
    return 6 - (store.pendingAttachments.isEmpty ? 0 : 2) - (store.stagedQuotes.isEmpty ? 0 : 1)
    #endif
  }

  private func row(_ field: ComposeSheetFocus, draft: WandDraft, placeholder: String) -> some View {
    let live = store.voice.state != .idle
    let recording = live && store.voice.target == field.voiceTarget
    let focus = Binding(get: { focused == field }, set: { value in
      if value { focused = field } else if focused == field { focused = nil }
    })
    return HStack(alignment: .top, spacing: 6) {
      if let openForWriting {
        let words = draft.text
        Button.wand {
          openForWriting(field)
        } label: {
          Text(words.isEmpty ? placeholder : words)
            .font(.system(size: 14))
            .foregroundStyle(words.isEmpty ? ThinkTheme.inkTertiary : ThinkTheme.ink)
            .lineLimit(recording ? 3 : 2)
            .truncationMode(recording ? .head : .tail)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(field.inputLabel)
        .accessibilityValue(words)
      } else {
        WandEditor(store: store, field: field, draft: draft, placeholder: placeholder,
                   focused: focus, lineLimit: lines(field, recording: recording))
          .frame(minHeight: expanded ? (quote == nil ? 72 : 48) : 36, alignment: .topLeading)
          // Keep the last line visible when the phone keyboard leaves little room.
          .fixedSize(horizontal: false, vertical: true)
          .contentShape(Rectangle())
          .onTapGesture {
            guard !recording else { return }
            #if os(macOS)
            WandTaps.shared.tap()
            #endif
            focused = field
          }
      }

      Button {
        WandTaps.shared.tap(silent: true)
        if let quote {
          store.toggleQuoteVoiceDictation(for: quote, rambling: field.isRambling)
        } else {
          store.toggleMainVoiceDictation(rambling: field.isRambling)
        }
      } label: {
        Image(systemName: recording ? "stop.fill" : "mic")
          .font(.system(size: 16, weight: .medium))
          .foregroundStyle(recording ? .white : ThinkTheme.teal)
          .frame(width: 36, height: 36)
          .background(recording ? ThinkTheme.danger : ThinkTheme.teal.opacity(0.09), in: Circle())
      }
      .buttonStyle(.plain)
      .disabled(live && (!recording || store.voice.state == .finalizing))
      .accessibilityLabel(recording ? "Finish dictation" : "Dictate " + field.writingLabel.lowercased())
      #if os(macOS)
      .help(recording ? "Finish dictation" : "Dictate " + field.writingLabel.lowercased()
            + (field.isRambling ? " (⌥⌘D while writing here)" : " (⇧⌘D while writing here)"))
      #endif
    }
  }
}

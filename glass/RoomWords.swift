import SwiftUI
import ThinkCore

/// A few words that come and go by themselves. They take the place of a title, which makes way
/// for them, so they are never over anything he could be reading.
struct BriefNote: ViewModifier {
  let words: String?
  var alignment: Alignment = .center

  func body(content: Content) -> some View {
    content
      .opacity(words == nil ? 1 : 0)
      .overlay(alignment: alignment) {
        if let words {
          Text(words)
            .font(.system(size: 13.5, weight: .semibold))
            .foregroundStyle(ThinkTheme.teal)
            .lineLimit(3)
            .minimumScaleFactor(0.7)
            .multilineTextAlignment(alignment == .center ? .center : .leading)
            .allowsHitTesting(false)
            .transition(.opacity)
        }
      }
      .animation(.snappy(duration: 0.2), value: words)
  }
}

/// What went wrong, in whole sentences, and the one thing to do about it.
struct TroubleBox: View {
  let words: String
  let again: () async -> Void

  var body: some View {
    HStack(spacing: 12) {
      Text(words)
        .font(.system(size: 13.5))
        .foregroundStyle(ThinkTheme.ink)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      Button.wand("Try again") { Task { await again() } }
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(ThinkTheme.danger)
        .frame(minHeight: 36)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 6)
    .background(ThinkTheme.danger.opacity(0.08), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(ThinkTheme.danger.opacity(0.25), lineWidth: 1))
  }
}

/// A room he has opened whose words aren't here. It says which: still coming, couldn't come, or none.
struct WaitingRoom: View {
  let store: ThinkAppStore
  @State private var isSlow = false

  var body: some View {
    VStack(spacing: 12) {
      if let trouble = store.roomTrouble {
        Text(trouble)
          .foregroundStyle(ThinkTheme.ink)
        Button.wand("Try again") { Task { await store.retryOpeningRoom() } }
          .buttonStyle(.bordered)
          .foregroundStyle(ThinkTheme.teal)
      } else if store.isOpeningRoom {
        HStack(spacing: 8) {
          PulsingLiveDot(color: ThinkTheme.live, size: 7)
          Text("Opening…")
        }
        if isSlow {
          Text("Your Mac is busy. A long room can take up to a minute.")
        }
      } else {
        Text("No words in this room yet.")
      }
    }
    .font(.subheadline)
    .foregroundStyle(ThinkTheme.inkSecondary)
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
    .task(id: (store.currentSession?.compositeKey ?? "") + (store.isOpeningRoom ? " opening" : "")) {
      isSlow = false
      try? await Task.sleep(for: .seconds(6))
      if !Task.isCancelled { isSlow = true }
    }
  }
}

/// ↓ has one place, beside Send. Over the transcript it lay on the last line, the one he was reading.
/// Its space stays when it isn't needed, so nothing near his thumb moves.
struct NewestWordsButton: View {
  let shown: Bool
  let go: () -> Void

  var body: some View {
    Button.wand {
      go()
    } label: {
      Image(systemName: "arrow.down")
        .font(.system(size: 15, weight: .bold))
        .foregroundStyle(ThinkTheme.ink)
        .frame(width: 34, height: 40)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .opacity(shown ? 1 : 0)
    .disabled(!shown)
    .accessibilityLabel("Go to the newest words")
    .accessibilityHidden(!shown)
    .animation(.snappy(duration: 0.18), value: shown)
  }
}

extension QueuedItem {
  /// His own words in it, for a line or two.
  @MainActor func words(size: CGFloat) -> AttributedString {
    if prompt == RunSpell.escape { return "Escape" }
    let words = QuoteComposerFormatter.ownWords(prompt)
    if !words.isEmpty { return MarkedWords(prompt, feedback: feedback, spans: spans).preview(words, size: size) }
    return AttributedString(attachments.count == 1 ? "1 attachment" : "\(attachments.count) attachments")
  }
}

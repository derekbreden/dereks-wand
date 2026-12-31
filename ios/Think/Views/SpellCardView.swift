import AVFoundation
import SwiftUI
import ThinkCore

struct SpellCardView: View {
  let store: ThinkAppStore
  let message: ChatMessage
  let content: ReturnSpell
  let author: String?
  @State private var showingWhy = false
  @State private var reader: AVSpeechSynthesizer?

  private var source: QuoteItem {
    store.makeQuote(content.spell, id: message.id, role: message.role, author: author)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      SelectableMarkdownText(spell: content.spell, quoting: Quoting(
        quote: { store.addQuote(excerpt: $0, sourceMessageID: message.id, sourceRole: message.role, author: author) },
        open: { store.openLink($0) }
      ))
      .accessibilityHint("Tap a line to quote it for order.")

      HStack(spacing: 14) {
        Button.wand {
          store.addQuote(excerpt: content.spell, sourceMessageID: message.id, sourceRole: message.role, author: author)
        } label: {
          Label(store.isReadOnlyDesktopRoom ? "Hold in tray" : "Quote for order",
                systemImage: "quote.opening")
            .font(.subheadline.weight(.semibold)).lineLimit(1)
            .foregroundStyle(ThinkTheme.teal)
        }
        Spacer(minLength: 0)
        Button.wand {
          if reader?.isSpeaking == true { reader?.stopSpeaking(at: .immediate) }
          else { speak(expanded: false) }
        } label: {
          Image(systemName: "speaker.wave.2").frame(minWidth: 28, minHeight: 32)
        }
        .disabled(store.voice.state != .idle)
        .accessibilityLabel("Hear spell or stop")
        Menu {
          Button.wand("Hold in Spell Tray", systemImage: "tray.and.arrow.down") { store.hold(source) }
          FreshCastMenu(store: store, held: source)
          Button.wand("Hear expanded", systemImage: "speaker.wave.3") { speak(expanded: true) }
            .disabled(store.voice.state != .idle)
          Button.wand("Why", systemImage: "clock.arrow.circlepath") { showingWhy = true }
        } label: {
          Image(systemName: "ellipsis.circle").frame(minWidth: 28, minHeight: 32)
        }
        .accessibilityLabel("More spell choices")
        .simultaneousGesture(TapGesture().onEnded { WandTaps.shared.tap() })
      }
      .foregroundStyle(ThinkTheme.inkSecondary)
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 15).padding(.top, 16).padding(.bottom, 8)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(ThinkTheme.teal.opacity(0.055), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 16).stroke(ThinkTheme.teal.opacity(0.18)))
    .onDisappear { reader?.stopSpeaking(at: .immediate) }
    .onChange(of: store.voice.state) { if store.voice.state != .idle { reader?.stopSpeaking(at: .immediate) } }
    .sheet(isPresented: $showingWhy) {
      NavigationStack {
        List {
          if let index = store.messages.firstIndex(where: { $0.id == message.id }),
             let request = store.messages.prefix(index).last(where: { $0.role == .user }) {
            Section("Your words") { Text(request.text).textSelection(.enabled) }
          }
          Section(source.author ?? "Reply") {
            Text(content.spell).font(.system(.body, design: .serif)).textSelection(.enabled)
            if let timestamp = message.ts, !timestamp.isEmpty { Text(timestamp).font(.footnote).foregroundStyle(.secondary) }
          }
        }
        .navigationTitle("Why")
        .toolbar { Button.wand("Done") { showingWhy = false } }
      }
      .presentationDetents([.medium, .large])
      .attentionScreen("Why")
    }
  }

  private func speak(expanded: Bool) {
    Attention.shared.record("action", target: expanded ? "Hear expanded" : "Hear", message: message.id)
    let synthesizer = reader ?? AVSpeechSynthesizer()
    reader = synthesizer
    synthesizer.stopSpeaking(at: .immediate)
    let utterance = AVSpeechUtterance(string: content.spoken(expanded: expanded))
    utterance.rate = AVSpeechUtteranceDefaultSpeechRate * 0.94
    synthesizer.speak(utterance)
  }
}

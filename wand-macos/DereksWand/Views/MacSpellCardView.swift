@preconcurrency import AVFoundation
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
                acknowledge: {
                    store.addQuote(excerpt: $0, sourceMessageID: message.id, sourceRole: message.role, author: author, reply: "word.")
                },
                open: { store.openLink($0) }
            ))
            .help("Click any line to quote it for order, or drag-select across lines.")

            HStack(spacing: 14) {
                Button.wand {
                    store.addQuote(excerpt: content.spell, sourceMessageID: message.id, sourceRole: message.role, author: author)
                } label: {
                    Label(
                        store.isReadOnlyDesktopRoom ? "Hold in tray" : "Quote for order",
                        systemImage: "quote.opening"
                    )
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(ThinkTheme.teal)
                }
                .buttonStyle(.plain)

                Button.wand {
                    store.openPoeticIApp(withText: content.spell)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "eye")
                            .font(.caption.weight(.semibold))
                        Text("Open in PoeticI")
                            .font(.system(size: 12.5, weight: .semibold, design: .serif))
                    }
                    .foregroundStyle(ThinkTheme.inkSecondary)
                }
                .buttonStyle(.plain)
                .help("Explore spellings and spaces of this return spell in PoeticI")

                Spacer(minLength: 0)

                Button.wand {
                    if reader?.isSpeaking == true {
                        reader?.stopSpeaking(at: .immediate)
                    } else {
                        speak(expanded: false)
                    }
                } label: {
                    Image(systemName: "speaker.wave.2")
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.plain)
                .disabled(store.voice.state != .idle)
                .help("Hear return spell aloud")

                Menu {
                    Button.wand("Hold in Spell Tray", systemImage: "tray.and.arrow.down") {
                        store.hold(source)
                    }
                    FreshCastMenu(store: store, held: source)
                    Button.wand("Hear expanded (Im a → I am a)", systemImage: "speaker.wave.3") {
                        speak(expanded: true)
                    }
                    .disabled(store.voice.state != .idle)
                    Button.wand("Why", systemImage: "clock.arrow.circlepath") {
                        showingWhy = true
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .frame(width: 28, height: 28)
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
                .help("More spell choices")
            }
            .foregroundStyle(ThinkTheme.inkSecondary)
        }
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .padding(.bottom, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(ThinkTheme.teal.opacity(0.06), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(ThinkTheme.teal.opacity(0.20), lineWidth: 1))
        .onDisappear { reader?.stopSpeaking(at: .immediate) }
        .onChange(of: store.voice.state) {
            if store.voice.state != .idle { reader?.stopSpeaking(at: .immediate) }
        }
        .sheet(isPresented: $showingWhy) {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Text("Why")
                        .font(.system(.title2, design: .serif, weight: .semibold))
                    Spacer()
                    Button.wand("Done") { showingWhy = false }
                        .keyboardShortcut(.cancelAction)
                }
                Divider()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if let index = store.messages.firstIndex(where: { $0.id == message.id }),
                           let request = store.messages.prefix(index).last(where: { $0.role == .user }) {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("YOUR WORDS")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(ThinkTheme.inkSecondary)
                                Text(request.text)
                                    .textSelection(.enabled)
                            }
                        }
                        VStack(alignment: .leading, spacing: 6) {
                            Text((source.author ?? "REPLY").uppercased())
                                .font(.caption.weight(.bold))
                                .foregroundStyle(ThinkTheme.teal)
                            Text(content.spell)
                                .font(.system(.title3, design: .serif))
                                .textSelection(.enabled)
                            if let ts = message.ts, !ts.isEmpty {
                                Text(ts).font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(22)
            .frame(minWidth: 480, minHeight: 340)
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

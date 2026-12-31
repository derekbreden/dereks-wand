import AVFoundation
import SwiftUI
import ThinkCore

struct BookView: View {
  let store: ThinkAppStore
  @Environment(\.dismiss) private var dismiss
  @State private var query = ""
  @State private var inspecting: WordInspection?
  @State private var loading = true

  var body: some View {
    NavigationStack {
      List {
        if loading && store.wand.charms.isEmpty { ProgressView() }
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches = store.wand.charms.filter { term.isEmpty || $0.word.localizedCaseInsensitiveContains(term) }
        if !term.isEmpty && !matches.contains(where: { $0.word.caseInsensitiveCompare(term) == .orderedSame }) {
          Button.wand {
            inspecting = WordInspection(word: term, context: "")
          } label: {
            Label("Define “\(term)”", systemImage: "plus")
          }
        }
        Section {
          ForEach(matches) { charm in
            Button.wand {
              inspecting = WordInspection(word: charm.word, context: "")
            } label: {
              VStack(alignment: .leading, spacing: 5) {
                HStack {
                  Text(charm.word).font(.headline).foregroundStyle(ThinkTheme.teal)
                  if charm.provisional == true {
                    Text("First reading").font(.caption).foregroundStyle(ThinkTheme.code)
                  }
                }
                Text(charm.definition).font(.subheadline).foregroundStyle(ThinkTheme.inkSecondary)
                  .lineLimit(2).multilineTextAlignment(.leading)
              }
              .padding(.vertical, 4)
            }
          }
        } header: {
          Text("Tap a word to see how you taught it.").textCase(nil)
        }
      }
      .navigationTitle("My Book")
      .searchable(text: $query.withTaps, prompt: "Find or define a word")
      .autocorrectionDisabled()
      .textInputAutocapitalization(.never)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button.wand("Done") { dismiss() } } }
      .sheet(item: $inspecting) { word in
        NavigationStack { CharmSheet(store: store, selection: word).attentionScreen("Word") }
      }
      .task {
        await store.refreshWand()
        loading = false
      }
    }
  }
}

struct CharmSheet: View {
  let store: ThinkAppStore
  let selection: WordInspection
  @Environment(\.dismiss) private var dismiss
  @State private var current: Charm?
  @State private var history: [Charm]?
  @State private var expanding = false
  @State private var editing = false
  @State private var busy = false
  @State private var definition = ""
  @State private var error: String?
  @FocusState private var focused: Bool

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        HStack {
          Text(selection.word)
            .onAppear { Attention.shared.record("open", target: "Word", detail: ["word": String(selection.word.prefix(120))]) }
            .font(.system(.largeTitle, design: .serif, weight: .semibold))
            .foregroundStyle(ThinkTheme.teal)
          Spacer()
          if let version = current?.version {
            Text(version).font(.caption.monospaced()).foregroundStyle(ThinkTheme.inkSecondary)
          }
        }
        if let current {
          if editing {
            TextEditor(text: $definition.withTaps)
              .focused($focused)
              .autocorrectionDisabled().textInputAutocapitalization(.never)
              .frame(minHeight: 135)
              .padding(8)
              .overlay(RoundedRectangle(cornerRadius: 12).stroke(ThinkTheme.teal))
            Text("Your wording stays in My Book. When you cast this word, you’ll see the definition that goes with it.")
              .font(.footnote).foregroundStyle(ThinkTheme.inkSecondary)
            Button.wand("Remember") { Task { await remember() } }
              .buttonStyle(.borderedProminent)
              .disabled(busy || definition.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          } else {
            passage(current.provisional == true ? "First reading" : "Do", current.definition)
            Button.wand {
              definition = current.definition
              editing = true
              focused = true
            } label: {
              Label("Refine", systemImage: "pencil")
            }
            .buttonStyle(.bordered)
            if let context = current.context, !context.isEmpty { passage("In context", context) }
            if let open = current.open, !open.isEmpty { passage("Open", open) }
            Divider()
            DisclosureGroup("Why", isExpanded: $expanding) {
              if let history {
                ForEach(Array(history.enumerated()), id: \.offset) { _, entry in
                  VStack(alignment: .leading, spacing: 6) {
                    HStack {
                      Text(entry.author ?? entry.book ?? "My Book")
                      if let ms = entry.createdAt {
                        Text(Date(timeIntervalSince1970: ms / 1000), format: .dateTime.day().month().year())
                      }
                      if let origin = entry.origin {
                        Text(origin.replacingOccurrences(of: "_", with: " "))
                      }
                    }
                    .font(.caption.weight(.medium)).foregroundStyle(ThinkTheme.inkSecondary)
                    Text(entry.definition).font(.subheadline)
                    if let context = entry.context, !context.isEmpty {
                      Text(context).font(.callout).foregroundStyle(ThinkTheme.inkSecondary)
                    }
                  }
                  .frame(maxWidth: .infinity, alignment: .leading)
                  .textSelection(.enabled).padding(.vertical, 8)
                }
              } else {
                ProgressView().padding().task { await loadHistory() }
              }
            }
          }
        } else if error == nil {
          ProgressView()
        }
        if let error {
          Text(error).font(.callout).foregroundStyle(ThinkTheme.danger)
          Button.wand("Retry") { Task { await remember(initial: !editing) } }
        }
      }
      .padding(20)
    }
    .navigationTitle(current?.book ?? "My Book")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItem(placement: .confirmationAction) {
        Button.wand(editing ? "Cancel" : "Done") { if editing { editing = false } else { dismiss() } }
      }
    }
    .task { await remember(initial: true) }
  }

  private func passage(_ heading: String, _ words: String) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(heading).font(.caption.weight(.semibold)).foregroundStyle(ThinkTheme.inkSecondary)
      Text(words).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private func loadHistory() async {
    do { history = try await store.api.why(word: selection.word) }
    catch {
      if !Task.isCancelled { self.error = error.localizedDescription; history = [] }
    }
  }

  private func remember(initial: Bool = false) async {
    busy = true
    error = nil
    defer { busy = false }
    do {
      let charm = try await store.api.define(word: selection.word, context: selection.context,
                       definition: initial ? nil : definition, origin: initial ? selection.origin : "tapped")
      current = charm
      history = nil
      editing = false
      store.wand.charms.removeAll { $0.word == charm.word }
      store.wand.charms.insert(charm, at: 0)
      store.wand.analyze(store.draftFields, api: store.api, force: true)
    } catch {
      if !Task.isCancelled { self.error = error.localizedDescription }
    }
  }
}

struct SpellTrayView: View {
  let store: ThinkAppStore
  @Environment(\.dismiss) private var dismiss
  @State private var loading = true
  @State private var error: String?

  var body: some View {
    NavigationStack {
      List {
        if let error { Text(error).foregroundStyle(ThinkTheme.danger) }
        ForEach(store.wand.tray) { quote in
          VStack(alignment: .leading, spacing: 10) {
            Text(quote.author ?? quote.sourceEngine ?? "Quote")
              .font(.caption.weight(.semibold)).foregroundStyle(ThinkTheme.teal)
            Text(quote.excerpt).font(.system(.body, design: .serif)).textSelection(.enabled)
            HeldReply(reply: quote.reply)
            HStack(spacing: 14) {
              if !store.navPath.isEmpty && !store.isReadOnlyDesktopRoom {
                Button.wand("Use here") {
                  store.stageHeld(quote)
                  dismiss()
                }
              }
              FreshCastMenu(store: store, held: quote, onChoose: { dismiss() })
              Spacer()
              Button.wand(role: .destructive) {
                Task {
                  do { store.wand.tray = try await store.api.tray(removing: quote.id) }
                  catch { self.error = error.localizedDescription }
                }
              } label: {
                Image(systemName: "trash").accessibilityLabel("Remove from tray")
              }
            }
            .buttonStyle(.borderless).font(.subheadline.weight(.semibold))
          }
          .padding(.vertical, 8)
        }
      }
      .overlay {
        if loading && store.wand.tray.isEmpty { ProgressView() }
        else if store.wand.tray.isEmpty && error == nil {
          ContentUnavailableView("Spell Tray", systemImage: "tray",
            description: Text("Hold a quote to use it in any room on either device."))
        }
      }
      .navigationTitle("Spell Tray")
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button.wand("Done") { dismiss() } } }
      .task {
        do { store.wand.tray = try await store.api.tray() }
        catch { self.error = error.localizedDescription }
        loading = false
      }
    }
  }
}

struct FreshCastMenu: View {
  let store: ThinkAppStore
  var held: QuoteItem? = nil
  var onChoose: () -> Void = {}

  var body: some View {
    Menu {
      if held == nil {
        Text("Move quotes and their replies. Leave notes and files here.")
      }
      ForEach(store.engines) { engine in
        Button.wand(engine.label ?? engine.shortLabel) {
          onChoose()
          Task { await store.beginFreshCast(engine: engine.id, carrying: held) }
        }
        .disabled(!engine.ok)
      }
    } label: {
      Label("Fresh start", systemImage: "arrow.up.forward.square")
    }
    .disabled(store.voice.state != .idle || store.pendingAttachments.contains(where: { $0.isUploading }))
  }
}

/// Every addition to the user's words is visible before casting and again in the transcript.
struct OrderDetails: View {
  let store: ThinkAppStore
  let text: String
  let spans: [DraftSpan]
  let quotes: [QuoteItem]
  let readings: [BookReading]
  var sent: Bool = false
  @State private var showing = false
  @State private var history: [UUID: [QuoteHistory]] = [:]
  @State private var player: AVAudioPlayer?
  @State private var error: String?

  private var voices: [DraftSpan] { spans.filter { $0.origin != .tapped } }
  private var summary: String {
    var parts: [String] = []
    if !voices.isEmpty { parts.append(voices.contains { $0.origin == .editedTranscript } ? "Edited voice" : "Voice") }
    if !readings.isEmpty { parts.append("Book · " + readings.map(\.word).joined(separator: ", ")) }
    if let quote = quotes.first {
      parts.append(quotes.count > 1 ? "\(quotes.count) quotes" : quote.author ?? "Quote")
    }
    return parts.joined(separator: "  ·  ")
  }

  var body: some View {
    if !summary.isEmpty {
      Button.wand { showing = true } label: {
        HStack(spacing: 5) {
          Image(systemName: voices.isEmpty ? "book.closed" : "waveform")
          Text(summary).lineLimit(1)
          Image(systemName: "chevron.right").font(.caption2)
        }
        .foregroundStyle(ThinkTheme.teal)
        .font(.caption.weight(.medium))
        .padding(.vertical, 4)
      }
      .buttonStyle(.plain)
      .sheet(isPresented: $showing) {
        NavigationStack {
          List {
            if let error { Text(error).foregroundStyle(ThinkTheme.danger) }
            if !readings.isEmpty {
              Section("From your Book") {
                ForEach(readings, id: \.word) { entry in
                  VStack(alignment: .leading, spacing: 5) {
                    Text(entry.word).font(.headline)
                    Text(entry.definition).textSelection(.enabled)
                  }
                }
              }
            }
            if !voices.isEmpty {
              Section {
                ForEach(Array(voices.enumerated()), id: \.offset) { _, span in
                  VStack(alignment: .leading, spacing: 6) {
                    Text(span.origin == .editedTranscript ? "Edited transcript" : "Voice")
                      .font(.caption.bold()).foregroundStyle(ThinkTheme.teal)
                    if span.start >= 0 && span.start < span.end && span.end <= text.utf16.count {
                      Text((text as NSString).substring(with: NSRange(location: span.start, length: span.end - span.start)))
                    }
                    if span.origin == .editedTranscript, let raw = span.asrRaw {
                      Text("Heard “\(raw)”").font(.footnote).foregroundStyle(.secondary)
                    }
                    if let clip = span.audioClipId {
                      Button.wand("Hear recording", systemImage: "play.circle") { play(clip) }
                    }
                  }
                }
              } header: { Text("Spoken words") } footer: {
                Text("Only the marked words and how you entered them accompany the order. Your Mac keeps up to 64 recent recordings (192 MB total).")
              }
            }
            if !quotes.isEmpty {
              Section("Quotes") {
                ForEach(Array(quotes.enumerated()), id: \.element.id) { index, quote in
                  VStack(alignment: .leading, spacing: 6) {
                    let author = quote.author ?? quote.sourceEngine ?? "Quote"
                    Text(quotes.count > 1 ? "\(author) · \(index + 1)" : author)
                      .font(.caption.bold()).foregroundStyle(ThinkTheme.teal)
                    Text(quote.excerpt).textSelection(.enabled)
                    HeldReply(reply: quote.reply)
                    if let engine = quote.sourceEngine, let id = quote.sourceSessionID, sent {
                      Button.wand("Open original room") {
                        showing = false
                        Task { await store.openRoom(engine: engine, id: id) }
                      }
                    }
                    ForEach(Array((history[quote.id] ?? []).enumerated()), id: \.offset) { _, entry in
                      if let result = entry.result, !result.isEmpty {
                        Text(result).font(.callout).foregroundStyle(.secondary)
                      }
                    }
                  }
                  .task { if sent { history[quote.id] = try? await store.api.why(quoteID: quote.id) } }
                }
              }
            }
          }
          .navigationTitle(sent ? "What went with it" : "What goes with it")
          .navigationBarTitleDisplayMode(.inline)
          .toolbar { ToolbarItem(placement: .confirmationAction) { Button.wand("Done") { showing = false } } }
          .onDisappear { player?.stop() }
        }
        .presentationDetents([.medium, .large])
      }
    }
  }

  private func play(_ clip: String) {
    Task {
      do {
        let data = try await store.api.clip(clip)
        player = try AVAudioPlayer(data: data)
        player?.play()
      } catch {
        self.error = "This recording is no longer available."
      }
    }
  }
}

struct DraftDetails: View {
  let store: ThinkAppStore
  var body: some View {
    let order = store.composer.order(quotes: store.stagedQuotes)
    OrderDetails(store: store, text: order.prompt, spans: order.spans,
                 quotes: order.quotes, readings: store.bookReadings)
  }
}

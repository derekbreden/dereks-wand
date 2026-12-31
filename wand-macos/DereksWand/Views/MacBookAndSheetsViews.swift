import AppKit
@preconcurrency import AVFoundation
import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI
import ThinkCore

// MARK: - My Book & Charm Inspector

struct BookView: View {
    let store: ThinkAppStore
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var inspecting: WordInspection?
    @State private var loading = true

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("My Book")
                    .font(.system(.title2, design: .serif, weight: .semibold))
                Spacer()
                Button.wand("Done") { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)

            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(ThinkTheme.inkTertiary)
                TextField("Find or define a word…", text: $query.withTaps)
                    .textFieldStyle(.plain)
                    .autocorrectionDisabled()
                if !query.isEmpty {
                    Button.wand {
                        query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(ThinkTheme.inkTertiary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
            .padding(.horizontal, 20)
            .padding(.bottom, 12)

            Divider().overlay(ThinkTheme.border)

            List {
                if loading && store.wand.charms.isEmpty {
                    ProgressView().padding()
                }
                let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
                let matches = store.wand.charms.filter { term.isEmpty || $0.word.localizedCaseInsensitiveContains(term) }
                if !term.isEmpty && !matches.contains(where: { $0.word.caseInsensitiveCompare(term) == .orderedSame }) {
                    Button.wand {
                        inspecting = WordInspection(word: term, context: "")
                    } label: {
                        Label("Define “\(term)”", systemImage: "plus.circle.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(ThinkTheme.teal)
                    }
                    .buttonStyle(.plain)
                    .padding(.vertical, 6)
                }

                Section {
                    ForEach(matches) { charm in
                        HStack(alignment: .top, spacing: 12) {
                            Button.wand {
                                inspecting = WordInspection(word: charm.word, context: "")
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack(spacing: 8) {
                                        Text(charm.word)
                                            .font(.headline)
                                            .foregroundStyle(ThinkTheme.teal)
                                        if charm.provisional == true {
                                            Text("First reading")
                                                .font(.caption.weight(.medium))
                                                .foregroundStyle(ThinkTheme.code)
                                        }
                                    }
                                    Text(charm.definition)
                                        .font(.subheadline)
                                        .foregroundStyle(ThinkTheme.inkSecondary)
                                        .lineLimit(2)
                                        .multilineTextAlignment(.leading)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .buttonStyle(.plain)

                            if !store.isReadOnlyDesktopRoom {
                                Button.wand("Use in draft") {
                                    store.insertCharmIntoDraft(charm.word)
                                    dismiss()
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                } header: {
                    Text("Click a word to inspect its meaning and Why trail.").textCase(nil)
                }
            }
            .listStyle(.inset)
        }
        .frame(minWidth: 560, idealWidth: 620, minHeight: 480, idealHeight: 560)
        .sheet(item: $inspecting) { word in
            CharmSheet(store: store, selection: word).attentionScreen("Word")
        }
        .task {
            await store.refreshWand()
            loading = false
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

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(current?.book ?? "My Book")
                    .font(.headline)
                    .foregroundStyle(ThinkTheme.inkSecondary)
                Spacer()
                Button.wand(editing ? "Cancel" : "Done") {
                    if editing { editing = false }
                    else { dismiss() }
                }
                .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 22)
            .padding(.vertical, 14)

            Divider().overlay(ThinkTheme.border)

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(selection.word)
                            .onAppear { Attention.shared.record("open", target: "Word", detail: ["word": String(selection.word.prefix(120))]) }
                            .font(.system(.largeTitle, design: .serif, weight: .semibold))
                            .foregroundStyle(ThinkTheme.teal)
                        Spacer()
                        if let version = current?.version {
                            Text(version)
                                .font(.caption.monospaced())
                                .foregroundStyle(ThinkTheme.inkSecondary)
                        }
                    }

                    if let current {
                        if editing {
                            TextEditor(text: $definition.withTaps)
                                .autocorrectionDisabled()
                                .font(.system(size: 14))
                                .frame(minHeight: 140)
                                .padding(8)
                                .overlay(RoundedRectangle(cornerRadius: 12).stroke(ThinkTheme.teal, lineWidth: 1))

                            Text("Your wording stays in My Book. When you cast this word, you’ll see the definition that goes with it.")
                                .font(.footnote)
                                .foregroundStyle(ThinkTheme.inkSecondary)

                            Button.wand("Remember") {
                                Task { await remember() }
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(ThinkTheme.teal)
                            .disabled(busy || definition.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        } else {
                            passage(current.provisional == true ? "First reading" : "Do", current.definition)

                            HStack(spacing: 10) {
                                Button.wand {
                                    definition = current.definition
                                    editing = true
                                } label: {
                                    Label("Refine", systemImage: "pencil")
                                }
                                .buttonStyle(.bordered)

                                if !store.isReadOnlyDesktopRoom {
                                    Button.wand {
                                        store.insertCharmIntoDraft(selection.word)
                                        dismiss()
                                    } label: {
                                        Label("Use in draft", systemImage: "plus.bubble")
                                    }
                                    .buttonStyle(.bordered)
                                }
                            }

                            if let context = current.context, !context.isEmpty {
                                passage("In context", context)
                            }
                            if let open = current.open, !open.isEmpty {
                                passage("Open", open)
                            }

                            Divider()

                            DisclosureGroup("Why", isExpanded: $expanding) {
                                if let history {
                                    if history.isEmpty {
                                        Text("No earlier revisions recorded.")
                                            .font(.footnote)
                                            .foregroundStyle(ThinkTheme.inkSecondary)
                                            .padding(.vertical, 8)
                                    } else {
                                        ForEach(Array(history.enumerated()), id: \.offset) { _, entry in
                                            VStack(alignment: .leading, spacing: 6) {
                                                HStack(spacing: 8) {
                                                    Text(entry.author ?? entry.book ?? "My Book")
                                                    if let ms = entry.createdAt {
                                                        Text(Date(timeIntervalSince1970: ms / 1000), format: .dateTime.day().month().year())
                                                    }
                                                    if let origin = entry.origin {
                                                        Text(origin.replacingOccurrences(of: "_", with: " "))
                                                    }
                                                }
                                                .font(.caption.weight(.medium))
                                                .foregroundStyle(ThinkTheme.inkSecondary)

                                                Text(entry.definition)
                                                    .font(.subheadline)
                                                if let context = entry.context, !context.isEmpty {
                                                    Text(context)
                                                        .font(.callout)
                                                        .foregroundStyle(ThinkTheme.inkSecondary)
                                                }
                                            }
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .textSelection(.enabled)
                                            .padding(.vertical, 8)
                                        }
                                    }
                                } else {
                                    ProgressView().controlSize(.small).padding()
                                        .task { await loadHistory() }
                                }
                            }
                        }
                    } else if error == nil {
                        ProgressView().padding()
                    }

                    if let error {
                        Text(error).font(.callout).foregroundStyle(ThinkTheme.danger)
                        Button.wand("Retry") { Task { await remember(initial: !editing) } }
                    }
                }
                .padding(22)
            }
        }
        .frame(minWidth: 520, idealWidth: 560, minHeight: 440, idealHeight: 520)
        .task { await remember(initial: true) }
    }

    private func passage(_ heading: String, _ words: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(heading.uppercased())
                .font(.caption.weight(.bold))
                .foregroundStyle(ThinkTheme.inkSecondary)
            Text(words)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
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
            let charm = try await store.api.define(
                word: selection.word,
                context: selection.context,
                definition: initial ? nil : definition,
                origin: initial ? selection.origin : "tapped"
            )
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

// MARK: - Spell Tray

struct SpellTrayView: View {
    let store: ThinkAppStore
    @Environment(\.dismiss) private var dismiss
    @State private var loading = true
    @State private var error: String?
    @State private var whyQuote: QuoteItem?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Spell Tray")
                    .font(.system(.title2, design: .serif, weight: .semibold))
                Spacer()
                Button.wand("Done") { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)

            Divider().overlay(ThinkTheme.border)

            List {
                if let error {
                    Text(error).foregroundStyle(ThinkTheme.danger)
                }
                ForEach(store.wand.tray) { quote in
                    VStack(alignment: .leading, spacing: 10) {
                        Text(quote.author ?? quote.sourceEngine ?? "Quote")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(ThinkTheme.teal)
                        Text(quote.excerpt)
                            .font(.system(.body, design: .serif))
                            .textSelection(.enabled)
                        HeldReply(reply: quote.reply)
                        HStack(spacing: 14) {
                            if !store.isReadOnlyDesktopRoom {
                                Button.wand("Quote here") {
                                    store.stageHeld(quote)
                                    dismiss()
                                }
                            }
                            FreshCastMenu(store: store, held: quote, onChoose: { dismiss() })
                            Button.wand("Why") {
                                whyQuote = quote
                            }
                            Spacer()
                            Button.wand(role: .destructive) {
                                Task {
                                    do { store.wand.tray = try await store.api.tray(removing: quote.id) }
                                    catch { self.error = error.localizedDescription }
                                }
                            } label: {
                                Image(systemName: "trash")
                            }
                            .help("Remove from Spell Tray")
                        }
                        .buttonStyle(.borderless)
                        .font(.subheadline.weight(.semibold))
                    }
                    .padding(.vertical, 8)
                }
            }
            .overlay {
                if loading && store.wand.tray.isEmpty {
                    ProgressView()
                } else if store.wand.tray.isEmpty && error == nil {
                    ContentUnavailableView(
                        "Spell Tray",
                        systemImage: "tray",
                        description: Text("Hold a return spell or quote to carry it across rooms and devices.")
                    )
                }
            }
        }
        .frame(minWidth: 520, idealWidth: 580, minHeight: 420, idealHeight: 500)
        .sheet(item: $whyQuote) { q in
            QuoteWhySheet(store: store, quote: q)
        }
        .task {
            do { store.wand.tray = try await store.api.tray() }
            catch { self.error = error.localizedDescription }
            loading = false
        }
    }
}

struct QuoteWhySheet: View {
    let store: ThinkAppStore
    let quote: QuoteItem
    @Environment(\.dismiss) private var dismiss
    @State private var history: [QuoteHistory] = []
    @State private var loading = true

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Why · Quote Lineage")
                    .font(.system(.title3, design: .serif, weight: .semibold))
                Spacer()
                Button.wand("Done") { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text((quote.author ?? quote.sourceEngine ?? "QUOTED WORDS").uppercased())
                            .font(.caption.weight(.bold))
                            .foregroundStyle(ThinkTheme.teal)
                        Text(quote.excerpt)
                            .font(.system(.body, design: .serif))
                            .textSelection(.enabled)
                        HeldReply(reply: quote.reply)
                        if let eng = quote.sourceEngine, let sid = quote.sourceSessionID {
                            Button.wand("Open source room") {
                                dismiss()
                                Task { await store.openRoom(engine: eng, id: sid) }
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }
                    }

                    if loading {
                        ProgressView().controlSize(.small)
                    } else if !history.isEmpty {
                        Divider()
                        Text("WHAT CAME OF THIS ORDER")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(ThinkTheme.inkSecondary)
                        ForEach(Array(history.enumerated()), id: \.offset) { _, h in
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 8) {
                                    if let eng = h.engine { Text(store.shortEngineLabel(eng)).fontWeight(.semibold) }
                                    if let ms = h.createdAt {
                                        Text(Date(timeIntervalSince1970: ms / 1000), format: .dateTime.month().day().hour().minute())
                                    }
                                    if let st = h.status { Text(st) }
                                }
                                .font(.caption)
                                .foregroundStyle(ThinkTheme.inkSecondary)
                                if let res = h.result, !res.isEmpty {
                                    Text(res).font(.callout).textSelection(.enabled)
                                }
                            }
                            .padding(.vertical, 4)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(22)
        .frame(minWidth: 460, minHeight: 320)
        .task {
            history = (try? await store.api.why(quoteID: quote.id)) ?? []
            loading = false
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

// MARK: - Order & Draft Provenance Details (With Spoken Prosody Bars)

struct OrderDetails: View {
    let store: ThinkAppStore
    let text: String
    let spans: [DraftSpan]
    let quotes: [QuoteItem]
    let readings: [BookReading]
    var sent: Bool = false

    @State private var showing = false
    @State private var history: [UUID: [QuoteHistory]] = [:]
    @State private var prosodies: [String: VoiceClipProsody] = [:]
    @State private var player: AVAudioPlayer?
    @State private var error: String?

    private var voices: [DraftSpan] { spans.filter { $0.origin != .tapped } }
    private var summary: String {
        var parts: [String] = []
        if !voices.isEmpty {
            parts.append(voices.contains { $0.origin == .editedTranscript } ? "Edited voice" : "Voice")
        }
        if !readings.isEmpty {
            parts.append("Book · " + readings.map(\.word).joined(separator: ", "))
        }
        if let quote = quotes.first {
            parts.append(quotes.count > 1 ? "\(quotes.count) quotes" : quote.author ?? "Quote")
        }
        return parts.joined(separator: "  ·  ")
    }

    var body: some View {
        if !summary.isEmpty {
            Button.wand {
                showing = true
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: voices.isEmpty ? "book.closed" : "waveform")
                    Text(summary).lineLimit(1)
                    Image(systemName: "chevron.right").font(.caption2)
                }
                .foregroundStyle(ThinkTheme.teal)
                .font(.caption.weight(.medium))
                .padding(.vertical, 3)
            }
            .buttonStyle(.plain)
            .sheet(isPresented: $showing) {
                VStack(spacing: 0) {
                    HStack {
                        Text(sent ? "What went with it" : "What goes with it")
                            .font(.headline)
                        Spacer()
                        Button.wand("Done") { showing = false }
                            .keyboardShortcut(.cancelAction)
                    }
                    .padding(.horizontal, 20)
                    .padding(.vertical, 14)

                    Divider().overlay(ThinkTheme.border)

                    List {
                        if let error { Text(error).foregroundStyle(ThinkTheme.danger) }
                        if !readings.isEmpty {
                            Section("From your Book") {
                                ForEach(readings, id: \.word) { entry in
                                    VStack(alignment: .leading, spacing: 5) {
                                        Text(entry.word).font(.headline).foregroundStyle(ThinkTheme.teal)
                                        Text(entry.definition).textSelection(.enabled)
                                    }
                                    .padding(.vertical, 4)
                                }
                            }
                        }

                        if !voices.isEmpty {
                            Section {
                                ForEach(Array(voices.enumerated()), id: \.offset) { _, span in
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text(span.origin == .editedTranscript ? "Edited transcript" : "Voice")
                                            .font(.caption.bold())
                                            .foregroundStyle(ThinkTheme.teal)
                                        if span.start >= 0 && span.start < span.end && span.end <= text.utf16.count {
                                            Text((text as NSString).substring(with: NSRange(location: span.start, length: span.end - span.start)))
                                                .textSelection(.enabled)
                                        }
                                        if span.origin == .editedTranscript, let raw = span.asrRaw {
                                            Text("Heard “\(raw)”").font(.footnote).foregroundStyle(.secondary)
                                        }
                                        if let clip = span.audioClipId {
                                            HStack(spacing: 12) {
                                                Button.wand {
                                                    play(clip)
                                                } label: {
                                                    Label("Hear recording", systemImage: "play.circle.fill")
                                                }
                                                .buttonStyle(.bordered)
                                                .controlSize(.small)

                                                if let prosody = prosodies[clip] {
                                                    ProsodyMiniWaveform(prosody: prosody)
                                                        .frame(height: 22)
                                                }
                                            }
                                            .task {
                                                if prosodies[clip] == nil, let url = store.credentialStore.loadServerURL() {
                                                    prosodies[clip] = await VoiceClipProsody.fetch(
                                                        clipId: clip,
                                                        serverURL: url,
                                                        deviceToken: store.credentialStore.loadDeviceToken()
                                                    )
                                                }
                                            }
                                        }
                                    }
                                    .padding(.vertical, 4)
                                }
                            } header: {
                                Text("Spoken words")
                            } footer: {
                                Text("Only the marked words and how you entered them accompany the order. Your Mac keeps up to 64 recent recordings (192 MB total).")
                            }
                        }

                        if !quotes.isEmpty {
                            Section("Quotes") {
                                ForEach(Array(quotes.enumerated()), id: \.element.id) { index, quote in
                                    VStack(alignment: .leading, spacing: 6) {
                                        let author = quote.author ?? quote.sourceEngine ?? "Quote"
                                        Text(quotes.count > 1 ? "\(author) · \(index + 1)" : author)
                                            .font(.caption.bold())
                                            .foregroundStyle(ThinkTheme.teal)
                                        Text(quote.excerpt).textSelection(.enabled)
                                        HeldReply(reply: quote.reply)
                                        if let engine = quote.sourceEngine, let id = quote.sourceSessionID, sent {
                                            Button.wand("Open original room") {
                                                showing = false
                                                Task { await store.openRoom(engine: engine, id: id) }
                                            }
                                            .buttonStyle(.bordered)
                                            .controlSize(.small)
                                        }
                                        ForEach(Array((history[quote.id] ?? []).enumerated()), id: \.offset) { _, entry in
                                            if let result = entry.result, !result.isEmpty {
                                                Text(result).font(.callout).foregroundStyle(.secondary)
                                            }
                                        }
                                    }
                                    .padding(.vertical, 4)
                                    .task {
                                        if sent { history[quote.id] = try? await store.api.why(quoteID: quote.id) }
                                    }
                                }
                            }
                        }
                    }
                }
                .frame(minWidth: 500, minHeight: 380)
                .onDisappear { player?.stop() }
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

private struct ProsodyMiniWaveform: View {
    let prosody: VoiceClipProsody

    var body: some View {
        Canvas { ctx, size in
            let frames = prosody.frames
            guard !frames.isEmpty else { return }
            let step = max(1, frames.count / 36)
            let sampled = stride(from: 0, to: frames.count, by: step).map { frames[$0] }
            let barW = max(2, (size.width / CGFloat(sampled.count)) - 1.5)

            for (i, f) in sampled.enumerated() {
                let norm = max(0.12, min(1.0, (f.db + 55.0) / 48.0))
                let barH = size.height * CGFloat(norm)
                let x = CGFloat(i) * (barW + 1.5)
                let y = (size.height - barH) / 2.0
                let rect = CGRect(x: x, y: y, width: barW, height: barH)
                let color = f.hz != nil ? ThinkTheme.teal : ThinkTheme.inkTertiary.opacity(0.45)
                ctx.fill(Path(roundedRect: rect, cornerRadius: 1), with: .color(color))
            }
        }
        .frame(width: 140)
    }
}

struct DraftDetails: View {
    let store: ThinkAppStore
    var body: some View {
        let order = store.composer.order(quotes: store.stagedQuotes)
        OrderDetails(
            store: store,
            text: order.prompt,
            spans: order.spans,
            quotes: order.quotes,
            readings: store.bookReadings
        )
    }
}

// MARK: - Room Setup, Folder Picker, Archived, Car Trip, Devices (With QR), Stop & Rename Sheets

struct RoomSettingsSheet: View {
    @Bindable var store: ThinkAppStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Room & Studio Settings")
                    .font(.headline)
                Spacer()
                Button.wand("Done") { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)

            Divider().overlay(ThinkTheme.border)

            Form {
                Section("Starting Folder") {
                    Picker(
                        "Folder",
                        selection: Binding(
                            get: { store.selectedFolder?.name ?? "" },
                            set: { pickedName in
                                if let f = store.folders.first(where: { $0.name == pickedName }) {
                                    Task { await store.pickStartingFolder(f) }
                                }
                            }
                        )
                    ) {
                        ForEach(store.folders) { f in
                            Text(f.shortName).tag(f.name)
                        }
                    }
                    Text("Gives the agent your starting context — not a fence.")
                        .font(.caption)
                        .foregroundStyle(ThinkTheme.inkSecondary)
                }

                let harnessEngines = store.engines.filter { $0.id != "raw" }
                if !harnessEngines.isEmpty {
                    Section("Engine") {
                        ForEach(harnessEngines) { eng in
                            let isSelected = store.mode != .raw && store.selectedEngine?.id == eng.id
                            Button.wand {
                                Task { await store.pickEngine(eng.id) }
                            } label: {
                                HStack {
                                    Circle()
                                        .fill(eng.ok ? ThinkTheme.live : ThinkTheme.code)
                                        .frame(width: 8, height: 8)
                                    Text(eng.label ?? eng.shortLabel)
                                        .fontWeight(.semibold)
                                    Text("· \(eng.shortAuthBadge)")
                                        .font(.caption)
                                        .foregroundStyle(ThinkTheme.inkSecondary)
                                    Spacer()
                                    if isSelected {
                                        Image(systemName: "checkmark")
                                            .foregroundStyle(ThinkTheme.chat)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                if let models = store.selectedEngine?.models, !models.isEmpty {
                    Section("Model") {
                        Picker(
                            "Model",
                            selection: Binding(
                                get: { store.selectedModel?.id ?? "" },
                                set: { mid in Task { await store.pickModel(mid) } }
                            )
                        ) {
                            ForEach(models) { m in
                                Text(m.label ?? m.id).tag(m.id)
                            }
                        }
                    }
                }

                if let efforts = store.selectedModel?.efforts, !efforts.isEmpty {
                    Section("Thinking Effort") {
                        Picker(
                            "Effort",
                            selection: Binding(
                                get: { store.selectedEffort ?? store.selectedModel?.resolvedDefaultEffort ?? efforts.first ?? "max" },
                                set: { ef in Task { await store.pickEffort(ef) } }
                            )
                        ) {
                            ForEach(efforts, id: \.self) { ef in
                                Text(ef.capitalized).tag(ef)
                            }
                        }
                        .pickerStyle(.segmented)
                    }
                }

                if store.engines.contains(where: { $0.id == "raw" }) {
                    Section("Direct Raw API") {
                        Toggle(
                            "Use Direct Raw API (no IDE wrapper)",
                            isOn: Binding(
                                get: { store.mode == .raw },
                                set: { _ in Task { await store.pickEngine("raw") } }
                            )
                        )
                        if store.mode == .raw {
                            Toggle("Read folder & transcripts", isOn: $store.rawOptions.includeContext)
                                .onChange(of: store.rawOptions.includeContext) {
                                    Task { await store.persistGlobalPrefs() }
                                }
                            Toggle("3-way parallel", isOn: $store.rawOptions.parallel)
                                .onChange(of: store.rawOptions.parallel) {
                                    Task { await store.persistGlobalPrefs() }
                                }
                        }
                    }
                }
            }
            .formStyle(.grouped)
        }
        .frame(minWidth: 500, minHeight: 460)
    }
}

struct FolderPickerSheet: View {
    @Bindable var store: ThinkAppStore
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var filtered: [FolderItem] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return store.folders }
        return store.folders.filter {
            $0.name.lowercased().contains(q) || $0.displayName.lowercased().contains(q)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Starting Folder")
                    .font(.headline)
                Spacer()
                Button.wand("Cancel") { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 12)

            TextField("Filter ~/Developer folders…", text: $query.withTaps)
                .textFieldStyle(.roundedBorder)
                .padding(.horizontal, 18)
                .padding(.bottom, 10)

            Divider()

            List(filtered) { folder in
                let isSelected = store.selectedFolder?.name == folder.name
                let style = ThinkTheme.folderTagStyle(for: folder.shortName)
                Button.wand {
                    dismiss()
                    Task { await store.pickStartingFolder(folder) }
                } label: {
                    HStack(spacing: 10) {
                        Circle().fill(style.dot).frame(width: 8.5, height: 8.5)
                        Text(folder.shortName)
                            .fontWeight(isSelected ? .semibold : .regular)
                        Spacer()
                        if isSelected {
                            Image(systemName: "checkmark").foregroundStyle(ThinkTheme.chat)
                        }
                    }
                }
                .buttonStyle(.plain)
            }
        }
        .frame(minWidth: 420, minHeight: 400)
    }
}

struct ArchivedRoomsSheet: View {
    @Bindable var store: ThinkAppStore
    @Environment(\.dismiss) private var dismiss
    @State private var restoringKey: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Archived Rooms")
                    .font(.headline)
                Spacer()
                Button.wand("Done") { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)

            Divider()

            if store.archivedRooms.isEmpty {
                ContentUnavailableView(
                    "No Archived Rooms",
                    systemImage: "archivebox",
                    description: Text("Right-click any room card in the Desk sidebar to archive it.")
                )
            } else {
                List(store.archivedRooms, id: \.compositeKey) { item in
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(item.title.isEmpty ? "Session \(item.id.prefix(8))" : item.title)
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(1)
                            HStack(spacing: 6) {
                                Text(store.folderShortName(for: item.cwd))
                                Text("·")
                                Text(store.shortEngineLabel(item.engine))
                                let rel = RelativeTimeFormatter.format(item.archivedAt)
                                if !rel.isEmpty { Text("· Archived \(rel)") }
                            }
                            .font(.caption)
                            .foregroundStyle(ThinkTheme.inkSecondary)
                        }
                        Spacer()
                        Button.wand(restoringKey == item.compositeKey ? "…" : "Restore") {
                            restoringKey = item.compositeKey
                            Task {
                                await store.restoreArchivedRoom(engine: item.engine, id: item.id)
                                restoringKey = nil
                            }
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(restoringKey == item.compositeKey)
                    }
                    .padding(.vertical, 3)
                }
            }
        }
        .frame(minWidth: 500, minHeight: 380)
        .task { await store.loadArchivedRooms() }
    }
}

struct CarTripSheet: View {
    @Bindable var store: ThinkAppStore
    @Environment(\.dismiss) private var dismiss
    @State private var selectedHours: Double = 12
    @State private var selectedFloor: Int = 25
    @State private var sleepOnLidClose: Bool = true
    @State private var copiedCommand = false

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Mac & Car Trip")
                    .font(.headline)
                Spacer()
                Button.wand("Done") { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let ct = store.carTrip {
                        HStack {
                            HStack(spacing: 6) {
                                if ct.active { PulsingLiveDot(color: ThinkTheme.live, size: 8) }
                                Text(ct.active ? "Car Trip Mode ON" : "Car Trip Mode OFF")
                                    .font(.headline)
                            }
                            Spacer()
                            Text(ct.active ? ct.formattedRemaining : "Normal sleep")
                                .font(.subheadline.weight(.semibold).monospacedDigit())
                                .foregroundStyle(ct.active ? ThinkTheme.live : ThinkTheme.inkSecondary)
                        }

                        Text(
                            ct.active
                                ? "Your MacBook stays awake with the lid shut. Sleep auto-restores if battery runs low, heat rises, or the timer ends."
                                : "Keep your MacBook reachable from your iPhone with the lid shut, with automatic screen-off and battery/thermal fail-safes."
                        )
                        .font(.footnote)
                        .foregroundStyle(ThinkTheme.inkSecondary)

                        if !ct.helperInstalled, let cmd = ct.installCommand, !cmd.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("ONE-TIME HELPER SETUP")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(ThinkTheme.code)
                                HStack {
                                    Text(cmd)
                                        .font(.system(size: 12, design: .monospaced))
                                        .textSelection(.enabled)
                                    Spacer()
                                    Button.wand(copiedCommand ? "Copied" : "Copy") {
                                        let pb = NSPasteboard.general
                                        pb.clearContents()
                                        pb.setString(cmd, forType: .string)
                                        copiedCommand = true
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                }
                            }
                            .padding(12)
                            .background(ThinkTheme.code.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                        }

                        HStack(spacing: 10) {
                            if ct.active {
                                Button.wand("Turn Off") {
                                    Task { await store.disableCarTrip() }
                                }
                                .buttonStyle(.borderedProminent)
                                .disabled(store.carTripBusy)

                                Button.wand("Sleep Screen") {
                                    Task { await store.sleepMacDisplay() }
                                }
                                .buttonStyle(.bordered)
                                .disabled(store.carTripBusy)
                            } else {
                                Button.wand("Enable Car Trip Mode") {
                                    Task {
                                        await store.enableCarTrip(
                                            hours: selectedHours,
                                            floor: selectedFloor,
                                            sleepDisplayOnLidClose: sleepOnLidClose
                                        )
                                    }
                                }
                                .buttonStyle(.borderedProminent)
                                .tint(ThinkTheme.liveButtonBg)
                                .disabled(store.carTripBusy || !ct.helperInstalled)
                            }
                        }

                        if let t = ct.telemetry {
                            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 10) {
                                GridRow {
                                    statCard("Power", t.batteryPercent.map { "\($0)%\(t.externalConnected == true ? " ⚡" : "")" } ?? "—",
                                             t.externalConnected == true ? "Plugged in" : "On battery")
                                    statCard("Lid", t.lidClosed == true ? "Shut" : (t.lidClosed == false ? "Open" : "—"),
                                             t.sleepDisabled == true ? "Staying awake" : "Normal sleep")
                                }
                                GridRow {
                                    statCard("Thermal", t.thermal?.label ?? "Cool",
                                             t.systemPowerWatts.map { String(format: "%.1fW draw", $0) } ?? "Mac")
                                    statCard("Display", t.displayAwake == false ? "Off" : "Awake",
                                             t.displayAwake == false ? "Backlight off" : "Auto-off on lid")
                                }
                            }
                        }

                        Divider()

                        Picker("Auto-off timer", selection: $selectedHours) {
                            ForEach([2.0, 6.0, 12.0, 24.0], id: \.self) { h in
                                Text("\(Int(h))h").tag(h)
                            }
                        }
                        .pickerStyle(.segmented)

                        Picker("Unplugged battery floor", selection: $selectedFloor) {
                            ForEach([20, 25, 35], id: \.self) { f in
                                Text("\(f)%").tag(f)
                            }
                        }
                        .pickerStyle(.segmented)

                        Toggle("Power down internal screen when lid shuts", isOn: $sleepOnLidClose)
                    } else {
                        ProgressView("Reading Mac telemetry…").padding()
                    }
                }
                .padding(20)
            }
        }
        .frame(minWidth: 480, minHeight: 440)
        .task {
            await store.refreshCarTrip(silent: false)
            if let ct = store.carTrip {
                selectedHours = ct.durationHours
                selectedFloor = ct.batteryFloor
                sleepOnLidClose = ct.sleepDisplayOnLidClose
            }
        }
    }

    private func statCard(_ label: String, _ value: String, _ sub: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label.uppercased()).font(.caption2.bold()).foregroundStyle(ThinkTheme.inkTertiary)
            Text(value).font(.title3.bold().monospacedDigit())
            Text(sub).font(.caption).foregroundStyle(ThinkTheme.inkSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(11)
        .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(ThinkTheme.border, lineWidth: 1))
    }
}

struct DevicesSheet: View {
    @Bindable var store: ThinkAppStore
    @Environment(\.dismiss) private var dismiss
    @State private var copiedLink = false

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Pair Phone & Devices")
                    .font(.headline)
                Spacer()
                Button.wand("Done") { dismiss() }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("Pair an iPhone with Dereks Wand")
                                .font(.subheadline.weight(.semibold))
                            Spacer()
                            Button.wand(store.activePairQR == nil ? "Show QR Code" : "Refresh QR") {
                                copiedLink = false
                                Task { await store.generatePairPhoneQR() }
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(ThinkTheme.teal)
                            .controlSize(.small)
                        }

                        if let qr = store.activePairQR {
                            let targetURL = qr.url.isEmpty ? (qr.localUrl ?? "") : qr.url
                            HStack(spacing: 16) {
                                if let img = Self.makeQRImage(from: targetURL) {
                                    Image(nsImage: img)
                                        .interpolation(.none)
                                        .resizable()
                                        .frame(width: 148, height: 148)
                                        .padding(10)
                                        .background(Color.white, in: RoundedRectangle(cornerRadius: 12))
                                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(ThinkTheme.border, lineWidth: 1))
                                }

                                VStack(alignment: .leading, spacing: 8) {
                                    Text("Scan with your iPhone Camera or Dereks Wand app. Single-use link expires in 10 minutes.")
                                        .font(.caption)
                                        .foregroundStyle(ThinkTheme.inkSecondary)

                                    Text(targetURL)
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundStyle(ThinkTheme.inkSecondary)
                                        .lineLimit(2)
                                        .textSelection(.enabled)

                                    Button.wand(copiedLink ? "Copied Link" : "Copy Pairing Link") {
                                        let pb = NSPasteboard.general
                                        pb.clearContents()
                                        pb.setString(targetURL, forType: .string)
                                        copiedLink = true
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                }
                            }
                        } else {
                            Text("This Mac app is auto-trusted over loopback (127.0.0.1:4788). Generate a single-use QR code whenever you want to pair another device.")
                                .font(.caption)
                                .foregroundStyle(ThinkTheme.inkSecondary)
                        }
                    }
                    .padding(14)
                    .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(ThinkTheme.border, lineWidth: 1))

                    VStack(alignment: .leading, spacing: 8) {
                        Text("PAIRED DEVICES")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(ThinkTheme.inkTertiary)

                        if store.pairedDevices.isEmpty {
                            Text("No remote paired devices.")
                                .font(.subheadline)
                                .foregroundStyle(ThinkTheme.inkSecondary)
                        } else {
                            ForEach(store.pairedDevices) { dev in
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(dev.name).font(.subheadline.weight(.semibold))
                                        let rel = RelativeTimeFormatter.format(dev.lastSeenAt ?? dev.createdAt)
                                        Text(rel.isEmpty ? "Paired" : "Active \(rel)")
                                            .font(.caption)
                                            .foregroundStyle(ThinkTheme.inkSecondary)
                                    }
                                    Spacer()
                                    Button.wand("Revoke", role: .destructive) {
                                        Task { await store.revokeDevice(id: dev.id) }
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                }
                                .padding(.vertical, 4)
                            }
                        }
                    }
                }
                .padding(20)
            }
        }
        .frame(minWidth: 500, minHeight: 420)
        .task { await store.loadDevices() }
    }

    private static func makeQRImage(from string: String) -> NSImage? {
        guard !string.isEmpty else { return nil }
        let context = CIContext()
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(string.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        guard let cgImg = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return NSImage(cgImage: cgImg, size: NSSize(width: scaled.extent.width, height: scaled.extent.height))
    }
}

struct StopConfirmSheet: View {
    let onConfirmStop: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var armed = false

    var body: some View {
        VStack(spacing: 16) {
            Text("Stop running agent?")
                .font(.headline)

            Text("This cancels the in-flight turn immediately. To redirect or escape a spell without stopping, close this and use Escape (`) or Steer.")
                .font(.subheadline)
                .foregroundStyle(ThinkTheme.inkSecondary)
                .multilineTextAlignment(.center)

            HStack(spacing: 12) {
                Button.wand("Keep Running") {
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)
                .buttonStyle(.borderedProminent)
                .tint(ThinkTheme.chatButtonBg)

                Button.wand(armed ? "Click again to confirm Stop" : "Stop Agent") {
                    if !armed {
                        armed = true
                    } else {
                        dismiss()
                        onConfirmStop()
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(armed ? ThinkTheme.danger : ThinkTheme.archiveSlate)
            }
        }
        .padding(24)
        .frame(width: 420)
    }
}

struct RenameRoomSheet: View {
    let target: RenameTarget
    @Bindable var store: ThinkAppStore
    @Environment(\.dismiss) private var dismiss
    @State private var draftTitle: String
    @State private var hasEdited = false
    @FocusState private var editingTitle: Bool
    @State private var saving = false

    init(target: RenameTarget, store: ThinkAppStore) {
        self.target = target
        self.store = store
        _draftTitle = State(initialValue: target.currentTitle)
    }

    private var trimmedTitle: String {
        draftTitle
            .replacingOccurrences(of: #" *[\r\n\t]+ *"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var isRecording: Bool {
        store.voice.target == .renameRoom && store.voice.state != .idle
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Rename Room")
                .font(.headline)

            HStack(spacing: 8) {
                TextField("Give this room a name…", text: $draftTitle.withTaps)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                    .focused($editingTitle)
                    .onAppear { editingTitle = true }
                    .onChange(of: draftTitle) { _, next in
                        if next != target.currentTitle { hasEdited = true }
                    }

                Button {
                    WandTaps.shared.tap(silent: true)
                    if isRecording {
                        store.voice.stop()
                    } else {
                        let prefix = hasEdited ? draftTitle : ""
                        hasEdited = true
                        store.toggleRenameVoiceDictation(prefix: prefix) { updated in
                            draftTitle = updated
                        }
                    }
                } label: {
                    Image(systemName: isRecording ? "stop.fill" : "mic.fill")
                        .foregroundStyle(isRecording ? .white : ThinkTheme.ink)
                        .frame(width: 32, height: 32)
                        .background(isRecording ? ThinkTheme.danger : ThinkTheme.surfaceSubtle, in: RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                .help(isRecording ? "Stop dictation" : "Dictate a room name")
                .accessibilityLabel(isRecording ? "Stop dictation" : "Dictate a room name")
            }
            .disabled(saving)

            if !target.subtitle.isEmpty {
                Text(target.subtitle)
                    .font(.caption)
                    .foregroundStyle(ThinkTheme.inkSecondary)
            }

            HStack {
                Button.wand("Archive Room", role: .destructive) {
                    if isRecording { store.voice.cancel() }
                    dismiss()
                    store.archiveFromRenameTarget(target)
                }
                .buttonStyle(.borderless)
                .disabled(saving)

                Spacer()

                Button.wand("Cancel") {
                    saving = false
                    if isRecording { store.voice.cancel() }
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)

                Button.wand(saving ? "Finishing…" : "Save Name") {
                    guard isRecording else { return saveAndDismiss() }
                    saving = true
                    Task {
                        await store.voice.stopAndAwaitFinal()
                        guard saving else { return }
                        saving = false
                        if store.voice.errorMessage == nil { saveAndDismiss() }
                    }
                }
                .keyboardShortcut(.defaultAction)
                .buttonStyle(.borderedProminent)
                .disabled(saving || (trimmedTitle.isEmpty && !isRecording))
            }
        }
        .padding(22)
        .frame(width: 440)
        .onDisappear { saving = false }
    }

    private func saveAndDismiss() {
        let clean = trimmedTitle
        guard !clean.isEmpty else { return }
        dismiss()
        Task { await store.renameSession(engine: target.engine, sessionId: target.sessionId, newTitle: clean) }
    }
}

/// All of a picture. Pinch or double click to look closer, then scroll to move around.
struct FullScreenImageModal: View {
    let image: NSImage
    let onClose: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Button.wand("Done") { onClose() }
                    .keyboardShortcut(.cancelAction)
            }
            .padding(12)
            ZoomingPicture(image: image)
        }
        .frame(minWidth: 640, idealWidth: 980, minHeight: 480, idealHeight: 760)
        .background(Color.black)
        .environment(\.colorScheme, .dark)
    }
}

private struct ZoomingPicture: NSViewRepresentable {
    let image: NSImage

    func makeNSView(context: Context) -> ZoomView { ZoomView(image) }
    func updateNSView(_ view: ZoomView, context: Context) {}

    final class ZoomView: NSScrollView {
        private var fitted: CGFloat = 0

        init(_ image: NSImage) {
            super.init(frame: .zero)
            contentView = Centered()
            drawsBackground = false
            hasVerticalScroller = true
            hasHorizontalScroller = true
            scrollerStyle = .overlay
            autohidesScrollers = true
            allowsMagnification = true
            let picture = NSImageView(image: image)
            picture.imageScaling = .scaleProportionallyUpOrDown
            // Every pixel of it, whatever size the file asks to be printed at.
            let pixels = image.representations.map { CGSize(width: $0.pixelsWide, height: $0.pixelsHigh) }.max { $0.width < $1.width }
            picture.frame.size = pixels.flatMap { $0.width > 0 && $0.height > 0 ? $0 : nil } ?? image.size
            documentView = picture
            let twice = NSClickGestureRecognizer(target: self, action: #selector(closer(_:)))
            twice.numberOfClicksRequired = 2
            picture.addGestureRecognizer(twice)
        }

        required init?(coder: NSCoder) { fatalError("made in code") }

        override func layout() {
            super.layout()
            guard let size = documentView?.frame.size, size.width > 0, size.height > 0, bounds.width > 0 else { return }
            let fit = min(bounds.width / size.width, bounds.height / size.height, 1)
            guard fit != fitted else { return }
            let wasWhole = magnification <= fitted + 0.001 || fitted == 0
            fitted = fit
            minMagnification = fit
            maxMagnification = max(4, fit * 4)
            if wasWhole { magnification = fit }
        }

        @objc private func closer(_ click: NSClickGestureRecognizer) {
            let next = magnification > fitted * 1.01 ? fitted : max(1, fitted * 2.5)
            animator().setMagnification(next, centeredAt: click.location(in: documentView))
        }
    }

    /// A picture smaller than the window rests in its middle.
    private final class Centered: NSClipView {
        override func constrainBoundsRect(_ proposed: NSRect) -> NSRect {
            var rect = super.constrainBoundsRect(proposed)
            guard let all = documentView?.frame else { return rect }
            if rect.width > all.width { rect.origin.x = (all.width - rect.width) / 2 }
            if rect.height > all.height { rect.origin.y = (all.height - rect.height) / 2 }
            return rect
        }
    }
}

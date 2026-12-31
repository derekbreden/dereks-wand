import AppKit
import SwiftUI
import ThinkCore
import UniformTypeIdentifiers

// MARK: - 2-Column Mac Studio Split View (Desk Sidebar + Focus Room)

struct MacStudioSplitView: View {
    @Bindable var store: ThinkAppStore
    var deskRequest = 0
    @State private var deskCursor: String?
    @State private var columnVisibility: NavigationSplitViewVisibility = .all

    var body: some View {
        NavigationSplitView(columnVisibility: $columnVisibility) {
            MacDeskSidebarView(store: store, deskRequest: deskRequest, cursor: $deskCursor)
                .navigationSplitViewColumnWidth(min: 296, ideal: 344, max: 420)
        } detail: {
            MacRoomView(store: store, deskRequest: deskRequest, deskCursor: $deskCursor)
        }
        .tint(ThinkTheme.teal)
        .onChange(of: deskRequest) { columnVisibility = .all }
        .modifier(WandAttention(store: store))
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            guard !store.isBootstrapping, !store.folders.isEmpty else { return }
            Task { await store.takeDrafts() }
        }
        .sheet(isPresented: $store.showingBook) { BookView(store: store).attentionScreen("My Book") }
        .sheet(isPresented: $store.showingTray) { SpellTrayView(store: store).attentionScreen("Spell Tray") }
        .sheet(item: $store.inspectingWord) { word in CharmSheet(store: store, selection: word).attentionScreen("Word") }
        .sheet(item: $store.quoteWhyItem) { q in QuoteWhySheet(store: store, quote: q).attentionScreen("Why") }
        .sheet(isPresented: $store.showRoomSettingsSheet) { RoomSettingsSheet(store: store).attentionScreen("Room settings") }
        .sheet(isPresented: $store.showComposeSheet) { MacComposeSheetView(store: store).attentionScreen("Compose") }
        .sheet(item: $store.renameTarget) { target in RenameRoomSheet(target: target, store: store).attentionScreen("Rename room") }
        .sheet(isPresented: $store.showFolderSheet) { FolderPickerSheet(store: store).attentionScreen("Starting folder") }
        .sheet(isPresented: $store.showArchivedSheet) { ArchivedRoomsSheet(store: store).attentionScreen("Archive") }
        .sheet(isPresented: $store.showCarTripSheet) { CarTripSheet(store: store).attentionScreen("Car trip") }
        .sheet(isPresented: $store.showDevicesSheet) { DevicesSheet(store: store).attentionScreen("Devices") }
        .sheet(isPresented: $store.showStopConfirmSheet) {
            StopConfirmSheet {
                Task { await store.confirmStopActiveRun() }
            }
        }
        .sheet(item: $store.activeLocalPreview) { preview in
            LocalPreviewSheet(store: store, preview: preview).attentionScreen("Preview")
        }
        .sheet(
            isPresented: Binding(
                get: { store.fullScreenImage != nil },
                set: { if !$0 { store.fullScreenImage = nil } }
            )
        ) {
            if let img = store.fullScreenImage {
                FullScreenImageModal(image: img) { store.fullScreenImage = nil }.attentionScreen("Image")
            }
        }
    }
}

// MARK: - Left Sidebar: Desk (Live Now, Unsent Drafts, Recent Rooms)

struct MacDeskSidebarView: View {
    @Bindable var store: ThinkAppStore
    var deskRequest = 0
    // AppKit can route keys to a distant row before SwiftUI reports its focus.
    // Keep the visible outline and the next arrow relative to that same row.
    @Binding var cursor: String?
    @FocusState private var focusedCard: String?
    @State private var isGettingOlderRooms = false

    private var filteredRecentRooms: [SessionSummary] {
        let liveKeys = Set(store.allRunningSessions.map(\.compositeKey))
        return store.sessions.filter { !liveKeys.contains($0.compositeKey) }
    }

    private var draftEntries: [(key: String, record: DraftRecord)] {
        store.serverDrafts
            .filter {
                !$0.value.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    || !$0.value.attachments.isEmpty
                    || !$0.value.quotes.isEmpty
            }
            .sorted { $0.value.updatedAt > $1.value.updatedAt }
            .map { ($0.key, $0.value) }
    }

    private var cards: [String] {
        var keys = store.allRunningSessions.map(\.compositeKey)
        keys += draftEntries.map { "draft:" + $0.key }
        keys += filteredRecentRooms.map(\.compositeKey)
        if isGettingOlderRooms || (store.hasOlderRooms && store.deskRooms < ThinkAppStore.mostDeskRooms) {
            keys.append("older")
        }
        return keys
    }

    private func move(_ press: KeyPress, in proxy: ScrollViewProxy) -> KeyPress.Result {
        guard let cursor, press.modifiers.intersection([.command, .control, .option, .shift]).isEmpty
        else { return .ignored }
        let keys = cards
        guard let index = keys.firstIndex(of: cursor) else { return .ignored }
        let next = index + (press.key == .upArrow ? -1 : 1)
        if keys.indices.contains(next) {
            proxy.scrollTo(keys[next])
            self.cursor = keys[next]
        }
        return .handled
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            ThinkTheme.canvas.ignoresSafeArea()

            VStack(spacing: 0) {
                deskHeader
                    .padding(.horizontal, 14)
                    .padding(.top, 10)
                    .padding(.bottom, 12)

                Divider().overlay(ThinkTheme.border)

                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            // 1. Live Now on Mac
                            let running = store.allRunningSessions
                            if !running.isEmpty {
                                VStack(alignment: .leading, spacing: 6) {
                                    sectionHeader(title: "LIVE NOW ON MAC", count: running.count, dotColor: ThinkTheme.live)
                                    ForEach(running, id: \.compositeKey) { session in
                                        roomButton(session, isLiveSection: true)
                                    }
                                }
                            }

                            // 2. Unsent Drafts
                            if !draftEntries.isEmpty {
                                VStack(alignment: .leading, spacing: 6) {
                                    sectionHeader(title: "UNSENT DRAFTS", count: draftEntries.count, dotColor: ThinkTheme.code)
                                    ForEach(draftEntries, id: \.key) { entry in
                                        DeskButton(key: "draft:" + entry.key, focus: $focusedCard, cursor: cursor) {
                                            Task {
                                                await store.resumeDraft(key: entry.key, revision: entry.record.updatedAt)
                                                if cursor == "draft:" + entry.key, store.currentDraftKey() == entry.key {
                                                    store.focusComposerTrigger &+= 1
                                                }
                                            }
                                        } label: {
                                            draftCard(key: entry.key, record: entry.record)
                                        }
                                    }
                                }
                            }

                            // 3. Recent Rooms
                            VStack(alignment: .leading, spacing: 6) {
                                Text("RECENT ROOMS")
                                    .font(.system(size: 10.5, weight: .bold))
                                    .tracking(0.6)
                                    .foregroundStyle(ThinkTheme.inkTertiary)
                                    .padding(.horizontal, 4)

                                if filteredRecentRooms.isEmpty {
                                    Text(store.isBootstrapping ? "Loading rooms…" : "No rooms yet.")
                                        .font(.system(size: 13))
                                        .foregroundStyle(ThinkTheme.inkTertiary)
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 18)
                                } else {
                                    ForEach(filteredRecentRooms, id: \.compositeKey) { session in
                                        roomButton(session, isLiveSection: false)
                                    }
                                    olderRooms
                                }
                            }
                        }
                        .padding(.horizontal, 12)
                        .padding(.top, 12)
                        .padding(.bottom, 54)
                    }
                    .onKeyPress(keys: [.upArrow, .downArrow]) { move($0, in: proxy) }
                    .onKeyPress(.escape) {
                        guard cursor != nil else { return .ignored }
                        cursor = nil
                        store.focusComposerTrigger &+= 1
                        return .handled
                    }
                    .onChange(of: focusedCard) { previous, key in
                        if let key { cursor = key }
                        else if previous == cursor { cursor = nil }
                    }
                    .onChange(of: cursor) { _, key in
                        focusedCard = key
                        if let key { proxy.scrollTo(key) }
                    }
                    .onChange(of: deskRequest, initial: true) {
                        guard deskRequest > 0 else { return }
                        let keys = cards
                        let current = store.currentSession?.compositeKey
                        guard let key = current.flatMap({ keys.contains($0) ? $0 : nil }) ?? keys.first else { return }
                        // The room may be several screens down, outside the focusable area.
                        proxy.scrollTo(key, anchor: .center)
                        cursor = key
                        focusedCard = key
                    }
                }

                Divider().overlay(ThinkTheme.border)

                HStack {
                    Button.wand {
                        store.showDevicesSheet = true
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "qrcode")
                            Text(store.authInfo.isLocal == true ? "Pair Phone" : "Devices")
                        }
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(ThinkTheme.inkSecondary)
                    }
                    .buttonStyle(.plain)

                    Spacer()

                    Button.wand {
                        store.openPoeticIApp()
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "eye")
                                .font(.system(size: 12, weight: .medium))
                            Text("PoeticI")
                                .font(.system(size: 13, weight: .semibold, design: .serif))
                        }
                        .foregroundStyle(ThinkTheme.teal)
                    }
                    .buttonStyle(.plain)
                    .help("Open PoeticI on this Mac (⇧⌘P)")

                    if store.archivedCount > 0 {
                        Spacer()
                        Button.wand {
                            store.undoArchiveItem = nil
                            store.showArchivedSheet = true
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "archivebox")
                                Text("\(store.archivedCount)")
                                    .monospacedDigit()
                            }
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(ThinkTheme.inkSecondary)
                        }
                        .buttonStyle(.plain)
                        .help("Archived rooms")
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(ThinkTheme.canvas)
            }

            if let undoItem = store.undoArchiveItem {
                HStack(spacing: 10) {
                    Text("Archived “\(undoItem.title)”")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Button.wand("Undo ⌥⌘Z") {
                        Task { await store.undoLastArchive() }
                    }
                    .keyboardShortcut("z", modifiers: [.option, .command])
                    .accessibilityLabel("Undo Archive")
                    .buttonStyle(.plain)
                    .fixedSize()
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Color.white.opacity(0.18), in: RoundedRectangle(cornerRadius: 6))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(ThinkTheme.toastBg, in: RoundedRectangle(cornerRadius: 12))
                .padding(.horizontal, 12)
                .padding(.bottom, 44)
            }
        }
    }

    private var deskHeader: some View {
        VStack(spacing: 10) {
            HStack {
                HStack(spacing: 8) {
                    WandAppMark(size: 30)
                    Text("Dereks Wand")
                        .font(.system(size: 21, weight: .semibold, design: .serif))
                        .foregroundStyle(ThinkTheme.ink)
                    if !store.allRunningSessions.isEmpty {
                        PulsingLiveDot(color: ThinkTheme.live, size: 7)
                    }
                }

                Spacer()

                Button.wand {
                    store.showCarTripSheet = true
                } label: {
                    HStack(spacing: 5) {
                        Circle().fill(carTripDotColor).frame(width: 6.5, height: 6.5)
                        Text(carTripPillLabel)
                            .font(.system(size: 11.5, weight: .semibold).monospacedDigit())
                            .foregroundStyle(ThinkTheme.ink)
                    }
                    .padding(.horizontal, 9)
                    .frame(height: 26)
                    .background(ThinkTheme.surface, in: Capsule())
                    .overlay(Capsule().stroke(store.carTrip?.active == true ? ThinkTheme.live.opacity(0.45) : ThinkTheme.border, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .help("Mac Power & Car Trip Mode")
            }

            HStack(spacing: 6) {
                Button.wand {
                    Task { await store.startFreshRoom() }
                } label: {
                    Label("New spell", systemImage: "wand.and.stars")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(ThinkTheme.gold)
                        .frame(maxWidth: .infinity)
                        .frame(height: 36)
                        .background(ThinkTheme.midnight, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(.plain)
                .help("Start a new spell room (⌘N)")

                Button.wand {
                    store.showingBook = true
                } label: {
                    Label("Book", systemImage: "book")
                        .font(.system(size: 12.5, weight: .semibold))
                        .padding(.horizontal, 10)
                        .frame(height: 36)
                        .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .foregroundStyle(ThinkTheme.teal)
                .help("My Book (⌘B)")

                Button.wand {
                    store.showingTray = true
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "tray")
                        Text("Tray")
                        if !store.wand.tray.isEmpty {
                            Text("\(store.wand.tray.count)")
                                .font(.system(size: 10.5, weight: .bold).monospacedDigit())
                                .foregroundStyle(.white)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(ThinkTheme.teal, in: Capsule())
                        }
                    }
                    .font(.system(size: 12.5, weight: .semibold))
                    .padding(.horizontal, 10)
                    .frame(height: 36)
                    .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .foregroundStyle(ThinkTheme.teal)
                .help("Spell Tray (⇧⌘Y)")
            }
        }
    }

    private var carTripPillLabel: String {
        guard let ct = store.carTrip, let t = ct.telemetry else { return "Mac" }
        let pct = t.batteryPercent.map { "\($0)%" } ?? "Mac"
        let bolt = t.externalConnected == true ? "⚡" : ""
        if ct.active {
            return "\(t.lidClosed == true ? "Lid" : "Car") \(pct)\(bolt)"
        }
        return "\(pct)\(bolt)"
    }

    private var carTripDotColor: Color {
        guard let ct = store.carTrip, let t = ct.telemetry else { return ThinkTheme.inkTertiary }
        if (t.thermal?.level ?? 0) >= 2 { return ThinkTheme.code }
        if ct.active { return ThinkTheme.live }
        return ThinkTheme.inkTertiary
    }

    private func sectionHeader(title: String, count: Int, dotColor: Color) -> some View {
        HStack(spacing: 6) {
            Circle().fill(dotColor).frame(width: 6, height: 6)
            Text(title)
                .font(.system(size: 10.5, weight: .bold))
                .tracking(0.6)
                .foregroundStyle(dotColor)
            Spacer()
            Text("\(count)")
                .font(.system(size: 10.5, weight: .bold).monospacedDigit())
                .foregroundStyle(dotColor)
                .padding(.horizontal, 6)
                .padding(.vertical, 1.5)
                .background(dotColor.opacity(0.14), in: Capsule())
        }
        .padding(.horizontal, 4)
    }

    /// The newest rooms come first. Where they stop, say so, and go on when he asks.
    @ViewBuilder
    private var olderRooms: some View {
        if store.hasOlderRooms || isGettingOlderRooms {
            Group {
                if store.deskRooms < ThinkAppStore.mostDeskRooms || isGettingOlderRooms {
                    DeskButton(key: "older", focus: $focusedCard, cursor: cursor) {
                        guard !isGettingOlderRooms else { return }
                        let previous = Set(cards)
                        let fromKeyboard = cursor == "older"
                        isGettingOlderRooms = true
                        Task {
                            await store.showOlderRooms()
                            isGettingOlderRooms = false
                            if fromKeyboard && cursor == "older" {
                                cursor = filteredRecentRooms.first { !previous.contains($0.compositeKey) }?.compositeKey ?? cards.last
                            }
                        }
                    } label: {
                        Text(isGettingOlderRooms ? "Getting older rooms…" : "Older rooms")
                            .foregroundStyle(ThinkTheme.teal)
                            .padding(.horizontal, 10).padding(.vertical, 6)
                    }
                } else {
                    Text("These are your newest \(ThinkAppStore.mostDeskRooms) rooms.")
                        .font(.system(size: 12))
                        .foregroundStyle(ThinkTheme.inkTertiary)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
        }
    }

    private func roomButton(_ s: SessionSummary, isLiveSection: Bool) -> some View {
        let isSelected = store.currentSession?.compositeKey == s.compositeKey
        let repo = store.folderShortName(for: s.cwd)
        let rooms = store.activeSessions + store.sessions
        let rel = s.when(among: rooms)
        // Two rooms can begin with the same words. The app each is in tells them apart, so it is lit.
        let isTwin = s.hasTwin(in: rooms)
        let hasDraft = store.serverDrafts["session:\(s.engine):\(s.id)"] != nil
            || store.serverDrafts["fork:\(s.engine):\(s.id)"] != nil

        return DeskButton(key: s.compositeKey, focus: $focusedCard, cursor: cursor) {
            Task {
                if cursor == s.compositeKey { store.focusComposerTrigger &+= 1 }
                await store.openRoom(engine: s.engine, id: s.id, targetCwd: s.cwd)
            }
        } label: {
            HStack(spacing: 0) {
                if isLiveSection {
                    Rectangle().fill(ThinkTheme.live).frame(width: 3)
                }
                VStack(alignment: .leading, spacing: 5) {
                    HStack(alignment: .top, spacing: 6) {
                        HStack(spacing: 6) {
                            if isLiveSection || s.running == true {
                                PulsingLiveDot(color: ThinkTheme.live, size: 6.5)
                            }
                            Text(verbatim: s.title?.isEmpty == false ? s.title! : "Untitled room")
                                .font(.system(size: 13.5, weight: isSelected ? .bold : .semibold))
                                .foregroundStyle(ThinkTheme.ink)
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                        }
                        Spacer(minLength: 4)
                        if !rel.isEmpty {
                            Text(rel)
                                .font(.system(size: 11).monospacedDigit())
                                .foregroundStyle(ThinkTheme.inkTertiary)
                        }
                    }

                    HStack(spacing: 5) {
                        folderTagPill(repo)
                        tagPill(
                            s.isDesktopMirror ? "\(store.shortEngineLabel(s.engine)) · Desktop" : store.shortEngineLabel(s.engine),
                            fg: isTwin ? ThinkTheme.chat : ThinkTheme.inkSecondary,
                            bg: isTwin ? ThinkTheme.chat.opacity(0.13) : ThinkTheme.surfaceSubtle
                        )
                        if s.failedStart == true {
                            tagPill("Couldn’t start", fg: ThinkTheme.code, bg: ThinkTheme.code.opacity(0.12))
                        }
                        if s.undelivered == true {
                            tagPill("Not delivered", fg: ThinkTheme.code, bg: ThinkTheme.code.opacity(0.12))
                        }
                        if s.unfinished == true {
                            tagPill("Didn’t finish", fg: ThinkTheme.code, bg: ThinkTheme.code.opacity(0.12))
                        }
                        if hasDraft {
                            tagPill("Draft", fg: ThinkTheme.code, bg: ThinkTheme.code.opacity(0.12))
                        }
                    }
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 9)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                isSelected ? ThinkTheme.teal.opacity(0.09) : ThinkTheme.surface,
                in: RoundedRectangle(cornerRadius: 11, style: .continuous)
            )
            .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .stroke(
                        isSelected ? ThinkTheme.teal.opacity(0.55) : (isLiveSection ? ThinkTheme.live.opacity(0.32) : ThinkTheme.border),
                        lineWidth: isSelected ? 1.5 : 1
                    )
            )
        }
        .modifier(RoomMenu(actions: RoomActions(store: store, room: s)))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .help("\(s.title ?? "Untitled room")\n⌘1 to focus the Desk. Right-click or press ⌃Return for room actions.")
    }

    private func draftCard(key: String, record: DraftRecord) -> some View {
        let ownWords = QuoteComposerFormatter.ownWords(record.text)
        let snippet = !ownWords.isEmpty ? ownWords : record.quotes.first.map { "“\($0.previewLine)”" }
            ?? (record.attachments.count == 1 ? "1 attachment" : "\(record.attachments.count) attachments")

        var draftFolder: String? = nil
        let title: String = {
            if key.hasPrefix("session:") || key.hasPrefix("fork:") {
                let rest = String(key.dropFirst(key.hasPrefix("fork:") ? 5 : 8))
                let parts = rest.split(separator: ":", maxSplits: 1)
                if parts.count == 2 {
                    let (eng, sid) = (String(parts[0]), String(parts[1]))
                    if let m = (store.sessions + store.activeSessions).first(where: { $0.engine == eng && $0.id == sid }) {
                        draftFolder = store.folderShortName(for: m.cwd)
                        if let t = m.title, !t.isEmpty { return t }
                    }
                    return "\(store.shortEngineLabel(eng)) draft"
                }
            } else if let rawPath = DraftRecord.startingPath(for: key) {
                if rawPath != "default" && !rawPath.isEmpty {
                    draftFolder = store.folderShortName(for: rawPath)
                }
            }
            return "New room draft"
        }()

        return HStack(spacing: 0) {
            Rectangle().fill(ThinkTheme.code).frame(width: 3)
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(ThinkTheme.ink)
                    .lineLimit(1)
                if !snippet.isEmpty {
                    Text(snippet)
                        .font(.system(size: 12))
                        .foregroundStyle(ThinkTheme.inkSecondary)
                        .lineLimit(2)
                }
                HStack(spacing: 5) {
                    tagPill(key.hasPrefix("fork:") ? "Draft for a copy" : "Draft", fg: ThinkTheme.code, bg: ThinkTheme.code.opacity(0.12))
                    if let draftFolder, !draftFolder.isEmpty {
                        folderTagPill(draftFolder)
                    }
                }
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 9)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(ThinkTheme.code.opacity(0.32), lineWidth: 1))
    }

    private func folderTagPill(_ folderName: String) -> some View {
        let label = folderName.isEmpty ? "Developer" : folderName
        let style = ThinkTheme.folderTagStyle(for: label)
        return HStack(spacing: 4) {
            Circle().fill(style.dot).frame(width: 5.5, height: 5.5)
            Text(label)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(style.fg)
                .lineLimit(1)
        }
        .padding(.horizontal, 6.5)
        .padding(.vertical, 2)
        .background(style.bg, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
    }

    private func tagPill(_ text: String, fg: Color, bg: Color) -> some View {
        Text(text)
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundStyle(fg)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(bg, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
    }
}

// MARK: - Right Detail Canvas: Focus Room

struct MacRoomView: View {
    @Bindable var store: ThinkAppStore
    var deskRequest = 0
    @Binding var deskCursor: String?
    @State private var composerFocus: ComposeSheetFocus? = .spell
    @State private var dropTargeted = false
    /// Held by the room so ↓ can sit beside Cast, off the words he is reading.
    @State private var scroll = TranscriptScroll()

    var body: some View {
        ZStack(alignment: .top) {
            ThinkTheme.surface.ignoresSafeArea()

            VStack(spacing: 0) {
                roomHeaderBar
                Divider().overlay(ThinkTheme.border)

                if store.mode == .raw && store.currentSession == nil {
                    rawInlineOptionsBar
                    Divider().overlay(ThinkTheme.border)
                }

                if store.isOffline {
                    offlineBanner
                }

                MacTranscript(store: store, scroll: scroll)

                composerFooter
            }

        }
        .onChange(of: deskRequest) { composerFocus = nil }
        .onChange(of: composerFocus) {
            if composerFocus != nil { deskCursor = nil }
        }
        .onChange(of: store.focusComposerTrigger) {
            composerFocus = .spell
        }
        .onDrop(of: [.fileURL], isTargeted: $dropTargeted) { providers in
            handleDroppedProviders(providers)
        }
        .overlay {
            if dropTargeted {
                RoundedRectangle(cornerRadius: 14)
                    .stroke(ThinkTheme.teal, style: StrokeStyle(lineWidth: 2.5, dash: [8, 6]))
                    .padding(8)
                    .allowsHitTesting(false)
            }
        }
    }

    // MARK: - Room Header Bar

    private var roomHeaderBar: some View {
        let hasStarted = store.currentSession != nil || !store.messages.isEmpty || store.activeRunId != nil
        let latest = store.lastUserMessagePreview
        return HStack(spacing: 12) {
            if hasStarted {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 7) {
                        if store.currentRoomIsRunning {
                            PulsingLiveDot(color: ThinkTheme.live, size: 7)
                        }
                        let title = !latest.isEmpty ? latest : !store.currentRoomTitle.isEmpty ? store.currentRoomTitle
                            : store.isOpeningRoom ? "Opening…" : store.roomTrouble == nil ? "No words yet" : "Not opened"
                        Text(MarkedWords.header(in: store.messages)?.preview(title, size: 15) ?? AttributedString(title))
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(ThinkTheme.ink)
                            .lineLimit(1)
                    }
                    .modifier(BriefNote(words: store.toastMessage, alignment: .leading))
                    Text(store.liveRambleContext ?? store.roomPillContextText)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(ThinkTheme.inkSecondary)
                        .lineLimit(1)
                }

                Spacer(minLength: 12)

                if let target = store.escapableSpell {
                    Button.wand {
                        Task { await store.escapeSpell(target) }
                    } label: {
                        HStack(spacing: 5) {
                            Text("`").font(.system(size: 13, weight: .bold, design: .monospaced))
                            Text("Escape")
                                .font(.system(size: 12.5, weight: .semibold))
                        }
                        .foregroundStyle(ThinkTheme.teal)
                        .padding(.horizontal, 11)
                        .frame(height: 30)
                        .background(ThinkTheme.teal.opacity(0.11), in: Capsule())
                        .overlay(Capsule().stroke(ThinkTheme.teal.opacity(0.28), lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .disabled(store.escapeBusy)
                    .help("Ask \(store.shortEngineLabel(target.engine)) to read this spell as rambling and carry on (⌘`)")
                }

                Button.wand {
                    store.revealCurrentFolderInFinder()
                } label: {
                    Image(systemName: "folder")
                        .frame(width: 30, height: 30)
                }
                .buttonStyle(.plain)
                .foregroundStyle(ThinkTheme.inkSecondary)
                .help("Reveal workspace folder in Finder")

                if store.currentSession != nil {
                    Button.wand {
                        store.beginRenameCurrentRoom()
                    } label: {
                        Image(systemName: "pencil")
                            .frame(width: 30, height: 30)
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(ThinkTheme.inkSecondary)
                    .help("Rename or archive room")
                }
            } else {
                // Brand-new room inline desktop setup bar: Folder · Engine · Model · Effort
                HStack(spacing: 12) {
                    Menu {
                        ForEach(store.folders) { f in
                            Button.wand {
                                Task { await store.pickStartingFolder(f) }
                            } label: {
                                HStack {
                                    Text(f.shortName)
                                    if f.name == store.selectedFolder?.name {
                                        Image(systemName: "checkmark")
                                    }
                                }
                            }
                        }
                        Divider()
                        Button.wand("Filter Folders…") { store.showFolderSheet = true }
                    } label: {
                        let fname = store.selectedFolder?.shortName ?? "Developer"
                        let fstyle = ThinkTheme.folderTagStyle(for: fname)
                        HStack(spacing: 6) {
                            Circle().fill(fstyle.dot).frame(width: 7, height: 7)
                            Text(fname).font(.system(size: 13, weight: .semibold))
                        }
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()

                    Divider().frame(height: 16)

                    Menu {
                        ForEach(store.engines) { eng in
                            Button.wand {
                                Task { await store.pickEngine(eng.id) }
                            } label: {
                                HStack {
                                    Text(eng.label ?? eng.shortLabel)
                                    if (store.mode == .raw && eng.id == "raw") || (store.mode != .raw && store.selectedEngine?.id == eng.id) {
                                        Image(systemName: "checkmark")
                                    }
                                }
                            }
                            .disabled(!eng.ok)
                        }
                    } label: {
                        Text(store.mode == .raw ? "Raw API" : (store.selectedEngine?.label ?? store.selectedEngine?.shortLabel ?? "Engine"))
                            .font(.system(size: 13, weight: .medium))
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()

                    if let models = store.selectedEngine?.models, !models.isEmpty {
                        Menu {
                            ForEach(models) { m in
                                Button.wand {
                                    Task { await store.pickModel(m.id) }
                                } label: {
                                    HStack {
                                        Text(m.label ?? m.id)
                                        if store.selectedModel?.id == m.id {
                                            Image(systemName: "checkmark")
                                        }
                                    }
                                }
                            }
                        } label: {
                            Text(store.selectedModel?.label ?? store.selectedModel?.shortLabel ?? "Model")
                                .font(.system(size: 12.5))
                                .foregroundStyle(ThinkTheme.inkSecondary)
                        }
                        .menuStyle(.borderlessButton)
                        .fixedSize()
                    }

                    if let efforts = store.selectedModel?.efforts, !efforts.isEmpty {
                        Menu {
                            ForEach(efforts, id: \.self) { ef in
                                Button.wand {
                                    Task { await store.pickEffort(ef) }
                                } label: {
                                    HStack {
                                        Text(ef.capitalized)
                                        if store.selectedEffort == ef {
                                            Image(systemName: "checkmark")
                                        }
                                    }
                                }
                            }
                        } label: {
                            Text((store.selectedEffort ?? "max").uppercased())
                                .font(.system(size: 11, weight: .bold, design: .monospaced))
                                .foregroundStyle(ThinkTheme.teal)
                        }
                        .menuStyle(.borderlessButton)
                        .fixedSize()
                    }
                }
                .modifier(BriefNote(words: store.toastMessage, alignment: .leading))

                Spacer()

                Button.wand {
                    store.showRoomSettingsSheet = true
                } label: {
                    Image(systemName: "slider.horizontal.3")
                        .frame(width: 30, height: 30)
                }
                .buttonStyle(.plain)
                .foregroundStyle(ThinkTheme.inkSecondary)
                .help("All room settings")
            }
        }
        .padding(.horizontal, 18)
        .frame(height: 48)
        .background(ThinkTheme.surface)
    }

    private var rawInlineOptionsBar: some View {
        HStack(spacing: 16) {
            Text("RAW OPTIONS")
                .font(.system(size: 10.5, weight: .bold))
                .tracking(0.6)
                .foregroundStyle(ThinkTheme.raw)
            Toggle("Read folder & transcripts", isOn: $store.rawOptions.includeContext)
                .toggleStyle(.checkbox)
                .font(.system(size: 12.5))
                .onChange(of: store.rawOptions.includeContext) { Task { await store.persistGlobalPrefs() } }
            Toggle("3-way parallel", isOn: $store.rawOptions.parallel)
                .toggleStyle(.checkbox)
                .font(.system(size: 12.5))
                .onChange(of: store.rawOptions.parallel) { Task { await store.persistGlobalPrefs() } }
            Spacer()
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 7)
        .background(ThinkTheme.canvas)
    }

    private var offlineBanner: some View {
        HStack(spacing: 10) {
            Circle().fill(ThinkTheme.code).frame(width: 7, height: 7)
            Text(store.offlineMessage)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(ThinkTheme.code)
                .fixedSize(horizontal: false, vertical: true)
            Spacer()
            if !store.credentialStore.isLoopbackConfigured {
                Button.wand("Use the Wand on this Mac") {
                    Task { await store.resetToLocalMacDaemon() }
                }
                .buttonStyle(.bordered)
                .controlSize(.mini)
            }
            Button.wand("Retry") {
                Task { await store.resumeFromBackground(forceReattach: true) }
            }
            .buttonStyle(.bordered)
            .controlSize(.mini)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 8)
        .background(ThinkTheme.code.opacity(0.10))
    }

    // MARK: - Composer Footer (Active Spell Banner + Inline Quote Deck + Tangent Editor)

    private var composerFooter: some View {
        VStack(spacing: 8) {
            if store.isReadOnlyDesktopRoom {
                readOnlyDesktopBar
            } else {
                // Active Spell Banner (who's under which spell + Escape)
                if let activeSpell = store.runSpell, store.activeRunId != nil {
                    HStack(spacing: 10) {
                        PulsingLiveDot(color: activeSpell.escaped ? ThinkTheme.code : ThinkTheme.teal, size: 7)
                        Button.wand {
                            store.jumpToActiveSpellTurn()
                        } label: {
                            HStack(spacing: 6) {
                                Text(store.shortEngineLabel(activeSpell.engine) + (activeSpell.escaped ? " · Reading as rambling:" : " · Under spell:"))
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(ThinkTheme.teal)
                                let shown = activeSpell.ownWords
                                Text(MarkedWords.header(in: store.messages, spell: activeSpell)?.preview(shown, size: 12.5) ?? AttributedString(shown))
                                    .font(.system(size: 12.5, design: .serif))
                                    .foregroundStyle(ThinkTheme.ink)
                                    .lineLimit(1)
                            }
                        }
                        .buttonStyle(.plain)

                        Spacer()

                        if let escapable = store.escapableSpell {
                            Button.wand {
                                Task { await store.escapeSpell(escapable) }
                            } label: {
                                Text("` Escape")
                                    .font(.system(size: 12, weight: .semibold, design: .monospaced))
                                    .foregroundStyle(ThinkTheme.teal)
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 3)
                                    .background(ThinkTheme.teal.opacity(0.12), in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .disabled(store.escapeBusy)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(ThinkTheme.teal.opacity(0.055), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(ThinkTheme.teal.opacity(0.18), lineWidth: 1))
                }

                if store.isExplicitlyForking {
                    HStack(spacing: 8) {
                        Circle().fill(ThinkTheme.chat).frame(width: 7, height: 7)
                        Text((store.forkingFromSession?.title).map { "A copy of “\($0)”. Your next words start it." }
                            ?? "A copy of this room. Your next words start it.")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(ThinkTheme.chat)
                            .lineLimit(2)
                        Spacer()
                        Button.wand("Cancel") { store.cancelDesktopFork() }
                            .buttonStyle(.plain)
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(ThinkTheme.chat)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(ThinkTheme.chat.opacity(0.10), in: RoundedRectangle(cornerRadius: 10))
                }

                // Queued items
                if !store.queuedItems.isEmpty && store.activeRunId != nil {
                    VStack(spacing: 5) {
                        ForEach(store.queuedItems) { item in
                            HStack(spacing: 8) {
                                Text("QUEUED")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundStyle(ThinkTheme.code)
                                Text(item.words(size: 12.5))
                                    .font(.system(size: 12.5))
                                    .lineLimit(1)
                                Spacer()
                                Button.wand("Send now") {
                                    Task { await store.promoteQueuedItem(item.id) }
                                }
                                .buttonStyle(.bordered)
                                .controlSize(.mini)
                                Button.wand {
                                    Task { await store.removeQueuedItem(item.id) }
                                } label: {
                                    Image(systemName: "xmark").font(.caption)
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 9))
                            .overlay(RoundedRectangle(cornerRadius: 9).stroke(ThinkTheme.border, lineWidth: 1))
                        }
                    }
                }

                // Voice telemetry bar
                if store.voice.state != .idle || store.voice.errorMessage != nil {
                    MacVoiceBar(store: store)
                }

                // His words are still in the box below, so what happened to them is said here.
                if let trouble = store.sendTrouble {
                    TroubleBox(words: trouble) { await store.retrySend() }
                }

                // Inline Desktop Multi-Quote Deck (with live inline WandEditors!)
                MacQuoteDeckView(store: store, focusedField: $composerFocus)

                // Tangent Editor Card
                VStack(alignment: .leading, spacing: 8) {
                    if !store.pendingAttachments.isEmpty {
                        pendingAttachmentsStrip
                    }
                    if let err = store.attachmentError {
                        Text(err).font(.caption).foregroundStyle(ThinkTheme.danger)
                    }

                    TangentEditor(store: store, focused: $composerFocus)

                    DraftDetails(store: store)

                    HStack(spacing: 8) {
                        Button.wand {
                            store.chooseFilesWithOpenPanel()
                        } label: {
                            Image(systemName: "paperclip")
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(ThinkTheme.inkSecondary)
                                .frame(width: 34, height: 34)
                                .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                        .help("Attach files or images (or drag & drop / ⌘V)")

                        Button.wand {
                            store.openComposeSheet(focus: composerFocus)
                        } label: {
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(ThinkTheme.inkSecondary)
                                .frame(width: 32, height: 34)
                        }
                        .buttonStyle(.plain)
                        .help("Expand spacious writing sheet (⇧⌘E)")

                        Button.wand {
                            let draftText = store.composer.spell.text
                            store.openPoeticIApp(withText: draftText.isEmpty ? nil : draftText)
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "eye")
                                    .font(.system(size: 11.5, weight: .semibold))
                                Text("PoeticI")
                                    .font(.system(size: 13, weight: .semibold, design: .serif))
                            }
                            .foregroundStyle(ThinkTheme.teal)
                            .padding(.horizontal, 10)
                            .frame(height: 34)
                            .background(ThinkTheme.teal.opacity(0.08), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .help("Refine spelling and heartbeat spaces in PoeticI (⇧⌘P)")

                        if store.activeRunId != nil {
                            Button.wand {
                                store.showStopConfirmSheet = true
                            } label: {
                                Text("Stop")
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .foregroundStyle(ThinkTheme.danger)
                                    .padding(.horizontal, 11)
                                    .frame(height: 34)
                                    .background(ThinkTheme.danger.opacity(0.09), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).stroke(ThinkTheme.danger.opacity(0.25), lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                        }

                        Spacer()

                        newestWords

                        if store.activeRunId != nil {
                            Button.wand {
                                Task { await store.sendComposer(delivery: "queue") }
                            } label: {
                                Text("Queue")
                                    .font(.system(size: 12.5, weight: .semibold))
                                    .foregroundStyle(store.canSendComposer ? ThinkTheme.ink : ThinkTheme.inkTertiary)
                                    .padding(.horizontal, 12)
                                    .frame(height: 34)
                                    .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                            .disabled(!store.canSendComposer)
                            .help("Queue for after this turn (⇧⌘Return)")
                        }

                        Button.wand {
                            Task { await store.sendComposer(delivery: "default") }
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "wand.and.stars")
                                Text(store.activeRunId != nil ? "Steer" : "Cast")
                            }
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(store.canSendComposer ? ThinkTheme.gold : ThinkTheme.inkTertiary)
                            .padding(.horizontal, 15)
                            .frame(height: 34)
                            .background(
                                store.canSendComposer ? ThinkTheme.midnight : ThinkTheme.surfaceSubtle,
                                in: RoundedRectangle(cornerRadius: 9, style: .continuous)
                            )
                        }
                        .buttonStyle(.plain)
                        .disabled(!store.canSendComposer)
                        .help(store.activeRunId != nil ? "Steer mid-turn (⌘Return)" : "Cast spell (⌘Return)")
                    }
                }
                .padding(12)
                .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(ThinkTheme.borderStrong, lineWidth: 1))
            }
        }
        .frame(maxWidth: 840)
        .padding(.horizontal, 18)
        .padding(.top, 8)
        .padding(.bottom, 12)
        .frame(maxWidth: .infinity)
        .background(ThinkTheme.surface)
        .overlay(alignment: .top) { Divider().overlay(ThinkTheme.border) }
    }

    private var readOnlyDesktopBar: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(store.currentRoomIsRunning ? "Antigravity is working on this on your Mac." : "This room is in Antigravity on your Mac.")
                    .font(.system(size: 13.5, weight: .semibold))
                Text(hasDraftForACopy ? "You have a draft waiting for a copy of it." : "Reply there, or carry on here in a copy.")
                    .font(.system(size: 12))
                    .foregroundStyle(ThinkTheme.inkSecondary)
            }
            Spacer()
            newestWords
            Button.wand("Carry on in a copy") {
                store.beginExplicitDesktopFork()
            }
            .buttonStyle(.borderedProminent)
            .tint(ThinkTheme.chatButtonBg)
        }
        .padding(12)
        .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(ThinkTheme.border, lineWidth: 1))
    }

    private var hasDraftForACopy: Bool {
        store.currentSession.map { store.serverDrafts["fork:\($0.engine):\($0.id)"] != nil } ?? false
    }

    private var newestWords: some View {
        NewestWordsButton(shown: scroll.isAwayFromEnd && !store.messages.isEmpty) { scroll.goToEnd() }
    }

    private var pendingAttachmentsStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(store.pendingAttachments) { att in
                    ZStack(alignment: .topTrailing) {
                        if att.isImage, let data = att.previewData, let nsImg = NSImage(data: data) {
                            Image(nsImage: nsImg)
                                .resizable()
                                .scaledToFill()
                                .frame(width: 56, height: 56)
                                .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                                .opacity(att.isUploading ? 0.5 : 1)
                        } else {
                            HStack(spacing: 5) {
                                Image(systemName: "doc.fill").font(.caption)
                                Text(att.name).font(.caption.weight(.medium)).lineLimit(1)
                            }
                            .padding(.horizontal, 10)
                            .frame(height: 34)
                            .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 8))
                            .overlay(RoundedRectangle(cornerRadius: 8).stroke(ThinkTheme.border, lineWidth: 1))
                        }

                        Button.wand {
                            store.removePendingAttachment(id: att.id)
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 15))
                                .foregroundStyle(.white, Color.black.opacity(0.75))
                        }
                        .buttonStyle(.plain)
                        .offset(x: 4, y: -4)
                    }
                    .padding(.top, 4)
                    .padding(.trailing, 4)
                }
            }
        }
    }

    private func handleDroppedProviders(_ providers: [NSItemProvider]) -> Bool {
        var accepted = false
        let target = store.attachmentTarget()
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            accepted = true
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                let url: URL? = {
                    if let data = item as? Data { return URL(dataRepresentation: data, relativeTo: nil) }
                    return item as? URL
                }()
                if let url {
                    Task { @MainActor in
                        await store.uploadLocalFileURLs([url], to: target)
                    }
                }
            }
        }
        return accepted
    }
}

// MARK: - Inline Desktop Multi-Quote Deck & Full-Window Compose Sheet

private struct MacVoiceBar: View {
    let store: ThinkAppStore

    var body: some View {
        HStack(spacing: 10) {
            if let err = store.voice.errorMessage {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(ThinkTheme.danger)
                Text(err).font(.system(size: 12.5, weight: .medium)).foregroundStyle(ThinkTheme.danger).fixedSize(horizontal: false, vertical: true)
                Spacer()
                Button.wand("Dismiss") { store.voice.errorMessage = nil }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
            } else {
                PulsingLiveDot(color: ThinkTheme.danger, size: 8)
                Text(store.dictationLabel).font(.system(size: 12.5, weight: .semibold))

                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(ThinkTheme.border)
                        Capsule()
                            .fill(ThinkTheme.danger)
                            .frame(width: max(6, geo.size.width * store.voice.audioLevel))
                    }
                }
                .frame(width: 56, height: 6)

                Spacer()
                Button.wand("Cancel") { store.cancelVoiceDictation() }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(ThinkTheme.inkSecondary)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(ThinkTheme.danger.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(ThinkTheme.danger.opacity(0.25), lineWidth: 1))
    }
}

struct MacQuoteDeckView: View {
    @Bindable var store: ThinkAppStore
    @Binding var focusedField: ComposeSheetFocus?
    var expanded = false
    @State private var cardsHeight: CGFloat = 216

    private func repeatOrdinal(at index: Int) -> Int? {
        let target = store.stagedQuotes[index].cleanExcerpt
        let total = store.stagedQuotes.filter { $0.cleanExcerpt == target }.count
        guard total > 1 else { return nil }
        return store.stagedQuotes.prefix(index + 1).filter { $0.cleanExcerpt == target }.count
    }

    var body: some View {
        if !store.stagedQuotes.isEmpty {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Button.wand {
                        withAnimation(.snappy(duration: 0.2)) {
                            store.isQuoteDeckCollapsed.toggle()
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "quote.bubble.fill")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(ThinkTheme.chat)
                            Text(store.stagedQuotes.count == 1 ? "1 quote" : "\(store.stagedQuotes.count) quotes")
                                .font(.system(size: 12.5, weight: .semibold))
                            if store.isQuoteDeckCollapsed { QuoteReplyKinds(quotes: store.stagedQuotes) }
                            Image(systemName: store.isQuoteDeckCollapsed ? "chevron.up" : "chevron.down")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(ThinkTheme.inkTertiary)
                        }
                    }
                    .buttonStyle(.plain)

                    Spacer()

                    FreshCastMenu(store: store)
                        .font(.system(size: 12, weight: .semibold))

                    Button.wand("Clear") {
                        store.clearAllQuotes()
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(ThinkTheme.inkSecondary)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)

                if !store.isQuoteDeckCollapsed {
                    Divider().overlay(ThinkTheme.border)
                    if expanded {
                        // One scroll surface for the quotes and general note in the writing sheet.
                        cards
                    } else {
                        ScrollViewReader { proxy in
                            ScrollView {
                                // Give an ordinary reply room for both microphones.
                                // Only longer replies and extra cards need to scroll.
                                cards.onGeometryChange(for: CGFloat.self) { ceil($0.size.height) } action: {
                                    cardsHeight = $0
                                }
                            }
                                .frame(height: min(240, cardsHeight))
                                .onChange(of: focusedField) { _, target in
                                    if let target, target.quoteID != nil { proxy.scrollTo(target) }
                                }
                                .onChange(of: store.voice.state) { _, state in
                                    if state != .idle, let field = store.voice.target.field, field.quoteID != nil {
                                        proxy.scrollTo(field)
                                    }
                                }
                                .onChange(of: store.stagedQuotes.last?.id) { _, id in
                                    if let id { proxy.scrollTo(id, anchor: .bottom) }
                                }
                        }
                    }
                }
            }
            .background(ThinkTheme.surfaceSubtle.opacity(0.6), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
        }
    }

    private var cards: some View {
        VStack(spacing: 8) {
            ForEach(Array(store.stagedQuotes.enumerated()), id: \.element.id) { idx, q in
                quoteCard(index: idx, q: q)
            }
        }
        .padding(10)
    }

    @ViewBuilder
    private func quoteCard(index: Int, q: QuoteItem) -> some View {
        let isDictatingThis = store.voice.state != .idle && store.voice.target.quoteID == q.id
        let repeatNum = repeatOrdinal(at: index)

        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .top, spacing: 8) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(ThinkTheme.chat.opacity(0.75))
                    .frame(width: 3)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text((q.author ?? "QUOTE \(index + 1)").uppercased())
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(ThinkTheme.teal)
                        if let repeatNum {
                            Text("· #\(repeatNum) ON SAME QUOTE")
                                .font(.system(size: 10, weight: .bold))
                                .foregroundStyle(ThinkTheme.chat)
                        }
                    }
                    Text(q.cleanExcerpt)
                        .font(.system(size: 13, design: .serif))
                        .foregroundStyle(ThinkTheme.inkSecondary)
                        .lineLimit(3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                HStack(spacing: 6) {
                    Button.wand("Again") {
                        store.duplicateQuote(id: q.id)
                        focusedField = store.composeFocusTarget
                    }
                    .buttonStyle(.borderless)
                    .font(.caption.weight(.semibold))
                    Button.wand("Hold") { store.hold(q, removeFromDraft: true) }
                        .buttonStyle(.borderless)
                        .font(.caption.weight(.semibold))
                    Button.wand("Why") { store.quoteWhyItem = q }
                        .buttonStyle(.borderless)
                        .font(.caption.weight(.semibold))
                    Button.wand {
                        store.removeQuote(id: q.id)
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 10.5, weight: .bold))
                            .foregroundStyle(ThinkTheme.inkTertiary)
                            .frame(width: 22, height: 22)
                            .background(ThinkTheme.surfaceSubtle, in: Circle())
                    }
                    .buttonStyle(.plain)
                }
            }

            TangentEditor(store: store, focused: $focusedField, expanded: expanded, quote: q)
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .stroke(isDictatingThis ? ThinkTheme.danger : ThinkTheme.border, lineWidth: 1)
                )
        }
        .padding(10)
        .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
    }
}

struct MacComposeSheetView: View {
    @Bindable var store: ThinkAppStore
    @Environment(\.dismiss) private var dismiss
    @State private var focusedField: ComposeSheetFocus? = .spell

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(store.stagedQuotes.isEmpty ? "Compose" : "\(store.stagedQuotes.count) Quote\(store.stagedQuotes.count == 1 ? "" : "s")")
                    .font(.system(.title3, design: .serif, weight: .semibold))
                Spacer()
                Button.wand("Done") {
                    store.flushDraftImmediately()
                    dismiss()
                }
                .keyboardShortcut(.cancelAction)

                if store.activeRunId != nil {
                    Button.wand("Queue") {
                        Task { await store.sendComposer(delivery: "queue") }
                    }
                    .disabled(!store.canSendComposer)
                }

                Button.wand(store.activeRunId != nil ? "Steer" : "Cast") {
                    Task { await store.sendComposer(delivery: "default") }
                }
                .buttonStyle(.borderedProminent)
                .tint(ThinkTheme.teal)
                .disabled(!store.canSendComposer)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)

            Divider()

            if store.voice.state != .idle || store.voice.errorMessage != nil {
                MacVoiceBar(store: store)
                    .padding(.horizontal, 20)
                    .padding(.top, 12)
            }

            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        DraftDetails(store: store)
                        MacQuoteDeckView(store: store, focusedField: $focusedField, expanded: true)
                        TangentEditor(store: store, focused: $focusedField, expanded: true)
                            .padding(14)
                            .background(ThinkTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                            .overlay(RoundedRectangle(cornerRadius: 12).stroke(ThinkTheme.border, lineWidth: 1))
                    }
                    .padding(20)
                }
                .onChange(of: focusedField) { _, target in
                    if let target { proxy.scrollTo(target) }
                }
            }
        }
        .frame(minWidth: 700, idealWidth: 780, minHeight: 520, idealHeight: 620)
        .onAppear { focusedField = store.composeFocusTarget }
    }
}

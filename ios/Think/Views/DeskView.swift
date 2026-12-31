import SwiftUI
import ThinkCore

struct DeskView: View {
  @Bindable var store: ThinkAppStore
  @State private var isGettingOlderRooms = false

  private var filteredRecentRooms: [SessionSummary] {
    let liveKeys = Set(store.allRunningSessions.map(\.compositeKey))
    return store.sessions.filter { !liveKeys.contains($0.compositeKey) }
  }

  private var draftEntries: [(key: String, record: DraftRecord)] {
    store.serverDrafts
      .filter { !$0.value.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !$0.value.attachments.isEmpty || !$0.value.quotes.isEmpty }
      .sorted { $0.value.updatedAt > $1.value.updatedAt }
      .map { ($0.key, $0.value) }
  }

  var body: some View {
    ZStack(alignment: .bottom) {
      ThinkTheme.canvas.ignoresSafeArea()

      VStack(spacing: 0) {
        deskHeader
          .padding(.horizontal, 16)
          .padding(.top, 8)
          .padding(.bottom, 12)
          .background(ThinkTheme.canvas)

        Divider().overlay(ThinkTheme.border)

        if store.isOffline {
          HStack(spacing: 8) {
            Circle().fill(ThinkTheme.code).frame(width: 7, height: 7)
            Text(store.offlineMessage)
              .font(.system(size: 12.5, weight: .medium))
              .foregroundStyle(ThinkTheme.code)
              .fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button.wand("Retry") {
              Task { await store.resumeFromBackground(forceReattach: true) }
            }
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(ThinkTheme.code)
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 8)
          .background(ThinkTheme.code.opacity(0.10))
        }

        List {
          // 1. Live Now on Mac
          let running = store.allRunningSessions
          if !running.isEmpty {
            Section {
              ForEach(running, id: \.compositeKey) { session in
                Button.wand {
                  Task { await store.openRoom(engine: session.engine, id: session.id, targetCwd: session.cwd) }
                } label: {
                  liveRoomCard(session)
                }
                .buttonStyle(.plain)
                .listRowInsets(EdgeInsets(top: 3, leading: 16, bottom: 3, trailing: 16))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                  Button.wand {
                    store.beginRenameSession(session)
                  } label: {
                    Label("Rename", systemImage: "pencil")
                  }
                  .tint(ThinkTheme.chatButtonBg)
                }
                .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                  Button.wand {
                    store.archiveSession(session)
                  } label: {
                    Label("Archive", systemImage: "archivebox")
                  }
                  .tint(ThinkTheme.archiveSlate)
                }
                .contextMenu {
                  Button.wand {
                    store.beginRenameSession(session)
                  } label: {
                    Label("Rename", systemImage: "pencil")
                  }
                  Button.wand(role: .destructive) {
                    store.archiveSession(session)
                  } label: {
                    Label("Archive", systemImage: "archivebox")
                  }
                }
              }
            } header: {
              sectionHeader(title: "LIVE NOW ON MAC", count: running.count, dotColor: ThinkTheme.live)
            }
          }

          // 2. Unsent Drafts
          if !draftEntries.isEmpty {
            Section {
              ForEach(draftEntries, id: \.key) { entry in
                Button.wand {
                  Task { await store.resumeDraft(key: entry.key, revision: entry.record.updatedAt) }
                } label: {
                  draftCard(key: entry.key, record: entry.record)
                }
                .buttonStyle(.plain)
                .listRowInsets(EdgeInsets(top: 3, leading: 16, bottom: 3, trailing: 16))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
              }
            } header: {
              sectionHeader(title: "UNSENT DRAFTS", count: draftEntries.count, dotColor: ThinkTheme.code)
            }
          }

          // 3. Recent Rooms (clean flat chronological list — zero search/filter chrome)
          Section {
            if filteredRecentRooms.isEmpty {
              Text(store.isBootstrapping ? "Loading rooms…" : "No rooms yet.")
                .font(.system(size: 13.5))
                .foregroundStyle(ThinkTheme.inkTertiary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 20)
                .background(
                  RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(ThinkTheme.border, style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
                )
                .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            } else {
              ForEach(filteredRecentRooms, id: \.compositeKey) { session in
                Button.wand {
                  Task { await store.openRoom(engine: session.engine, id: session.id, targetCwd: session.cwd) }
                } label: {
                  recentRoomCard(session)
                }
                .buttonStyle(.plain)
                .listRowInsets(EdgeInsets(top: 3, leading: 16, bottom: 3, trailing: 16))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                  Button.wand {
                    store.beginRenameSession(session)
                  } label: {
                    Label("Rename", systemImage: "pencil")
                  }
                  .tint(ThinkTheme.chatButtonBg)
                }
                .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                  Button.wand {
                    store.archiveSession(session)
                  } label: {
                    Label("Archive", systemImage: "archivebox")
                  }
                  .tint(ThinkTheme.archiveSlate)
                }
                .contextMenu {
                  Button.wand {
                    store.beginRenameSession(session)
                  } label: {
                    Label("Rename", systemImage: "pencil")
                  }
                  Button.wand(role: .destructive) {
                    store.archiveSession(session)
                  } label: {
                    Label("Archive", systemImage: "archivebox")
                  }
                }
              }
              olderRooms
                .frame(maxWidth: .infinity)
                .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            }
          } header: {
            Text("RECENT ROOMS")
              .font(.system(size: 11, weight: .bold))
              .tracking(0.6)
              .foregroundStyle(ThinkTheme.inkTertiary)
              .textCase(nil)
          }

          // Footer row: Devices + Archived (N)
          Section {
            HStack {
              Button.wand {
                store.showDevicesSheet = true
              } label: {
                HStack(spacing: 6) {
                  Image(systemName: "iphone.and.arrow.forward")
                    .font(.system(size: 13.5, weight: .medium))
                  Text("Devices")
                    .font(.system(size: 13.5, weight: .medium))
                }
                .foregroundStyle(ThinkTheme.inkSecondary)
                .padding(.vertical, 6)
                .padding(.horizontal, 8)
              }
              .buttonStyle(.plain)

              Spacer()

              if store.archivedCount > 0 {
                Button.wand {
                  store.undoArchiveItem = nil
                  store.showArchivedSheet = true
                } label: {
                  HStack(spacing: 6) {
                    Image(systemName: "archivebox")
                      .font(.system(size: 13.5, weight: .medium))
                    Text("Archived")
                      .font(.system(size: 13.5, weight: .medium))
                    Text("\(store.archivedCount)")
                      .font(.system(size: 11, weight: .bold).monospacedDigit())
                      .padding(.horizontal, 6)
                      .padding(.vertical, 2)
                      .background(ThinkTheme.surfaceSubtle, in: Capsule())
                  }
                  .foregroundStyle(ThinkTheme.inkSecondary)
                  .padding(.vertical, 6)
                  .padding(.horizontal, 8)
                }
                .buttonStyle(.plain)
              }
            }
            .padding(.top, 8)
            .padding(.bottom, 56)
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 10, trailing: 16))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
          }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .refreshable {
          await store.resumeFromBackground(forceReattach: false)
        }
      }

      // Floating Undo Archive Toast
      if let undoItem = store.undoArchiveItem {
        HStack(spacing: 12) {
          Text("Archived “\(undoItem.title)”")
            .font(.system(size: 13.5, weight: .medium))
            .foregroundStyle(.white)
            .lineLimit(1)
          Spacer(minLength: 4)
          Button.wand("Undo") {
            Task { await store.undoLastArchive() }
          }
          .font(.system(size: 13, weight: .bold))
          .foregroundStyle(.white)
          .padding(.horizontal, 12)
          .padding(.vertical, 6)
          .background(Color.white.opacity(0.16), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .padding(.leading, 15)
        .padding(.trailing, 10)
        .padding(.vertical, 10)
        .background(ThinkTheme.toastBg, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .shadow(color: .black.opacity(0.24), radius: 14, y: 6)
        .padding(.horizontal, 16)
        .padding(.bottom, 12)
        .transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .animation(.snappy(duration: 0.22), value: store.undoArchiveItem != nil)
    .toolbar(.hidden, for: .navigationBar)
  }

  /// The Mac hands over the newest rooms. Where they stop, say so, and go on when he asks.
  @ViewBuilder
  private var olderRooms: some View {
    if !store.hasOlderRooms {
      EmptyView()
    } else if store.deskRooms < ThinkAppStore.mostDeskRooms || isGettingOlderRooms {
      Button.wand {
        isGettingOlderRooms = true
        Task {
          await store.showOlderRooms()
          isGettingOlderRooms = false
        }
      } label: {
        Text(isGettingOlderRooms ? "Getting older rooms…" : "Older rooms")
          .font(.system(size: 13.5, weight: .semibold))
          .foregroundStyle(isGettingOlderRooms ? ThinkTheme.inkTertiary : ThinkTheme.ink)
          .padding(.horizontal, 16)
          .frame(height: 36)
          .background(ThinkTheme.surface, in: Capsule())
          .overlay(Capsule().stroke(ThinkTheme.border, lineWidth: 1))
      }
      .buttonStyle(.plain)
      .disabled(isGettingOlderRooms)
    } else {
      Text("These are your newest \(ThinkAppStore.mostDeskRooms) rooms.")
        .font(.system(size: 13))
        .foregroundStyle(ThinkTheme.inkTertiary)
    }
  }

  // MARK: - Header Controls

  private var deskHeader: some View {
    VStack(spacing: 10) {
      HStack {
        HStack(spacing: 8) {
          Image("WandMark").resizable().aspectRatio(contentMode: .fit).frame(width: 32, height: 32)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
          Text("Dereks Wand")
            .font(.system(size: 24, weight: .semibold, design: .serif))
            .foregroundStyle(ThinkTheme.ink)
          if !store.allRunningSessions.isEmpty {
            PulsingLiveDot(color: ThinkTheme.live, size: 7)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(BriefNote(words: store.toastMessage, alignment: .leading))

        Button.wand {
          store.showCarTripSheet = true
        } label: {
          HStack(spacing: 6) {
            Circle()
              .fill(carTripDotColor)
              .frame(width: 7, height: 7)
            Text(carTripPillLabel)
              .font(.system(size: 12.5, weight: .semibold).monospacedDigit())
              .foregroundStyle(ThinkTheme.ink)
          }
          .padding(.horizontal, 11)
          .frame(height: 30)
          .background(ThinkTheme.surface, in: Capsule())
          .overlay(Capsule().stroke(store.carTrip?.active == true ? ThinkTheme.live.opacity(0.45) : ThinkTheme.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
      }

      HStack(spacing: 8) {
        Button.wand {
          Task { await store.startFreshRoom() }
        } label: {
          Label("New spell", systemImage: "wand.and.stars")
            .font(.subheadline.weight(.semibold)).foregroundStyle(ThinkTheme.gold)
            .frame(maxWidth: .infinity).frame(height: 44)
            .background(ThinkTheme.midnight, in: RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        Button.wand { store.showingBook = true } label: {
          Label("Book", systemImage: "book")
        }
        Button.wand { store.showingTray = true } label: {
          Label("Tray", systemImage: "tray")
            .overlay(alignment: .topTrailing) {
              if !store.wand.tray.isEmpty {
                Circle().fill(ThinkTheme.teal).frame(width: 6, height: 6).offset(x: 5, y: -2)
              }
            }
        }
      }
      .buttonStyle(.bordered)
      .foregroundStyle(ThinkTheme.teal)
      .font(.subheadline.weight(.semibold))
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

  // MARK: - Cards

  private func sectionHeader(title: String, count: Int, dotColor: Color) -> some View {
    HStack(spacing: 6) {
      Circle().fill(dotColor).frame(width: 6, height: 6)
      Text(title)
        .font(.system(size: 11, weight: .bold))
        .tracking(0.6)
        .foregroundStyle(dotColor)
      Spacer()
      Text("\(count)")
        .font(.system(size: 11, weight: .bold).monospacedDigit())
        .foregroundStyle(dotColor)
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        .background(dotColor.opacity(0.14), in: Capsule())
    }
    .textCase(nil)
  }

  private func roomTitle(_ s: SessionSummary, fallback: String) -> Text {
    Text(verbatim: s.title.flatMap { $0.isEmpty ? nil : $0 } ?? fallback)
  }

  /// The app a room is in. It is lit when another room has the same title.
  private func enginePill(_ s: SessionSummary, among rooms: [SessionSummary]) -> some View {
    let label = store.shortEngineLabel(s.engine) + (s.isDesktopMirror ? " · Desktop" : "")
    let tells = s.hasTwin(in: rooms)
    return tagPill(label, fg: tells ? ThinkTheme.chat : ThinkTheme.inkSecondary,
                   bg: tells ? ThinkTheme.chat.opacity(0.13) : ThinkTheme.surfaceSubtle)
  }

  private func liveRoomCard(_ s: SessionSummary) -> some View {
    let repo = store.folderShortName(for: s.cwd)
    let rooms = store.activeSessions + store.sessions
    let rel = s.when(among: rooms)
    return HStack(spacing: 0) {
      Rectangle().fill(ThinkTheme.live).frame(width: 3)
      VStack(alignment: .leading, spacing: 6) {
        HStack(alignment: .top, spacing: 8) {
          HStack(spacing: 7) {
            PulsingLiveDot(color: ThinkTheme.live, size: 7)
            roomTitle(s, fallback: "Running session")
              .font(.system(size: 14.5, weight: .semibold))
              .foregroundStyle(ThinkTheme.ink)
              .lineLimit(2)
          }
          Spacer(minLength: 4)
          if !rel.isEmpty {
            Text(rel)
              .font(.system(size: 11.5).monospacedDigit())
              .foregroundStyle(ThinkTheme.inkTertiary)
          }
        }
        HStack(spacing: 5) {
          folderTagPill(repo)
          enginePill(s, among: rooms)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 11)
    }
    .background(ThinkTheme.surface)
    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(ThinkTheme.live.opacity(0.32), lineWidth: 1))
  }

  private func recentRoomCard(_ s: SessionSummary) -> some View {
    let repo = store.folderShortName(for: s.cwd)
    let rooms = store.activeSessions + store.sessions
    let rel = s.when(among: rooms)
    let isViewing = store.currentSession?.compositeKey == s.compositeKey
    let hasDraft = store.serverDrafts["session:\(s.engine):\(s.id)"] != nil || store.serverDrafts["fork:\(s.engine):\(s.id)"] != nil

    return VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .top, spacing: 8) {
        HStack(spacing: 6) {
          if s.running == true { PulsingLiveDot(color: ThinkTheme.live, size: 7) }
          roomTitle(s, fallback: "Untitled room")
            .font(.system(size: 14.5, weight: .semibold))
            .foregroundStyle(ThinkTheme.ink)
            .lineLimit(2)
        }
        Spacer(minLength: 4)
        if !rel.isEmpty {
          Text(rel)
            .font(.system(size: 11.5).monospacedDigit())
            .foregroundStyle(ThinkTheme.inkTertiary)
        }
      }
      HStack(spacing: 5) {
        folderTagPill(repo)
        enginePill(s, among: rooms)
        if s.running == true {
          tagPill("Live", fg: ThinkTheme.live, bg: ThinkTheme.live.opacity(0.12))
        }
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
    .padding(.horizontal, 12)
    .padding(.vertical, 11)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .stroke(isViewing ? ThinkTheme.borderStrong : ThinkTheme.border, lineWidth: 1)
    )
  }

  private func draftCard(key: String, record: DraftRecord) -> some View {
    let ownWords = QuoteComposerFormatter.ownWords(record.text)
    let snippet = !ownWords.isEmpty ? ownWords : record.quotes.first.map { "“\($0.previewLine)”" }
      ?? (record.attachments.isEmpty ? "" : "\(record.attachments.count) attachment\(record.attachments.count == 1 ? "" : "s") ready")
    var draftFolder: String? = nil
    let title: String = {
      if key.hasPrefix("session:") || key.hasPrefix("fork:") {
        let rest = String(key.dropFirst(key.hasPrefix("fork:") ? 5 : 8))
        let parts = rest.split(separator: ":", maxSplits: 1)
        if parts.count == 2 {
          let eng = String(parts[0])
          let sid = String(parts[1])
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
    let rel = RelativeTimeFormatter.format(date: Date(timeIntervalSince1970: record.updatedAt / 1000))

    return HStack(spacing: 0) {
      Rectangle().fill(ThinkTheme.code).frame(width: 3)
      VStack(alignment: .leading, spacing: 5) {
        HStack(alignment: .top, spacing: 8) {
          Text(title)
            .font(.system(size: 14.5, weight: .semibold))
            .foregroundStyle(ThinkTheme.ink)
            .lineLimit(2)
          Spacer(minLength: 4)
          if !rel.isEmpty {
            Text(rel)
              .font(.system(size: 11.5).monospacedDigit())
              .foregroundStyle(ThinkTheme.inkTertiary)
          }
        }
        if !snippet.isEmpty {
          Text(snippet)
            .font(.system(size: 13))
            .foregroundStyle(ThinkTheme.inkSecondary)
            .lineLimit(2)
        }
        HStack(spacing: 5) {
          tagPill(key.hasPrefix("fork:") ? "Draft for a copy" : "Draft", fg: ThinkTheme.code, bg: ThinkTheme.code.opacity(0.12))
          if let draftFolder, !draftFolder.isEmpty {
            folderTagPill(draftFolder)
          }
          if !record.attachments.isEmpty {
            tagPill("\(record.attachments.count) file\(record.attachments.count == 1 ? "" : "s")", fg: ThinkTheme.inkSecondary, bg: ThinkTheme.surfaceSubtle)
          }
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
    }
    .background(ThinkTheme.surface)
    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(ThinkTheme.code.opacity(0.32), lineWidth: 1))
  }

  private func folderTagPill(_ folderName: String) -> some View {
    let label = folderName.isEmpty ? "Developer" : folderName
    let style = ThinkTheme.folderTagStyle(for: label)
    return HStack(spacing: 4.5) {
      Circle()
        .fill(style.dot)
        .frame(width: 6, height: 6)
      Text(label)
        .font(.system(size: 11, weight: .semibold))
        .foregroundStyle(style.fg)
        .lineLimit(1)
    }
    .padding(.horizontal, 7)
    .padding(.vertical, 2.5)
    .background(style.bg, in: RoundedRectangle(cornerRadius: 5.5, style: .continuous))
  }

  private func tagPill(_ text: String, fg: Color, bg: Color, mono: Bool = false) -> some View {
    Text(text)
      .font(mono ? .system(size: 10.5, weight: .semibold, design: .monospaced) : .system(size: 11, weight: .semibold))
      .foregroundStyle(fg)
      .padding(.horizontal, 6)
      .padding(.vertical, 2.5)
      .background(bg, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
  }
}

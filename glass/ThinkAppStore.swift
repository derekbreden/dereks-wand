import Foundation
import Observation
import SwiftUI
import ThinkCore

struct PendingLocalAttachment: Identifiable, Equatable {
  let localID: String
  var uploaded: AttachmentItem?
  let name: String
  let mimeType: String
  let size: Int
  let isImage: Bool
  var previewData: Data?
  var isUploading: Bool

  var id: String { uploaded?.id ?? localID }
}

struct UndoArchiveItem: Equatable {
  let engine: String
  let id: String
  let title: String
  let cwd: String
  let sessionSnapshot: SessionSummary?
  let activeSnapshot: SessionSummary?
}

struct RenameTarget: Identifiable, Equatable {
  let engine: String
  let sessionId: String
  let currentTitle: String
  let subtitle: String
  let isCurrentRoom: Bool
  let cwd: String?

  var id: String { "\(engine):\(sessionId)" }
}

enum ComposeSheetFocus: Hashable, Equatable {
  case quote(UUID)
  case quoteRambling(UUID)
  case spell
  case rambling

  var quoteID: UUID? {
    switch self {
    case .quote(let id), .quoteRambling(let id): id
    case .spell, .rambling: nil
    }
  }

  var isRambling: Bool {
    switch self {
    case .quoteRambling, .rambling: true
    case .quote, .spell: false
    }
  }

  var voiceTarget: VoiceDictationTarget { .writing(self) }
}

enum VoiceDictationTarget: Equatable {
  case writing(ComposeSheetFocus)
  case renameRoom

  var field: ComposeSheetFocus? {
    if case .writing(let field) = self { return field }
    return nil
  }

  var quoteID: UUID? { field?.quoteID }
  var isRambling: Bool { field?.isRambling == true }
}

extension QuoteItem {
  var replyFocus: ComposeSheetFocus {
    reply.spell.text.isEmpty && !reply.rambling.text.isEmpty ? .quoteRambling(id) : .quote(id)
  }
}

/// Where the open room should be: at its end, or at the first words of an answer longer than the screen.
struct RoomPlace: Equatable {
  var asked = 0
  /// The message that answer is in.
  var answer: String?
  /// Only when he hadn't scrolled away from the end.
  var ifAtEnd = false
}

/// His rooms, his drafts and what he sends, for the phone and the Mac app alike. What belongs to
/// one of them is in that app's own `PhoneStore.swift` or `MacStore.swift`.
@MainActor
@Observable
final class ThinkAppStore {
  // MARK: - Auth & Transport
  let credentialStore: Credentials
  let api: ThinkAPIClient
  let voice = VoiceEngine()

  var isPaired: Bool
  var isBootstrapping: Bool = false
  var isOffline: Bool = false
  var offlineMessage = ThinkAppStore.asleep
  var authInfo: AuthInfo = AuthInfo()

  #if os(macOS)
  // MARK: - What only the Mac's window has
  var focusComposerTrigger = 0
  var scrollToMessageID: String?
  var activePairQR: PairCreateResponse?
  var inspectingWord: WordInspection?
  var quoteWhyItem: QuoteItem?
  #else
  // MARK: - Navigation
  var navPath: [NavigationRoute] = []
  @ObservationIgnored var pendingAPNsHex: String?
  @ObservationIgnored var backgroundTaskID: UIBackgroundTaskIdentifier = .invalid
  #endif

  // MARK: - Workspace & Engine State
  var presets: [String: ModePreset] = [:]
  var folders: [FolderItem] = []
  var engines: [EngineInfo] = []
  var selectedFolder: FolderItem?
  var mode: ThinkMode = .think
  var selectedEngineId: String?
  var selectedModelId: String?
  var selectedEffort: String?
  var rawOptions = RawOptions()
  var rememberedPrefs = GlobalPrefs()

  // MARK: - Desk State
  var sessions: [SessionSummary] = []
  var activeSessions: [SessionSummary] = []
  var serverDrafts: [String: DraftRecord] = [:]
  /// How many rooms the Desk asks for, and whether the Mac may have more.
  private(set) var deskRooms = 60
  private(set) var hasOlderRooms = false
  static let mostDeskRooms = 200
  var archivedCount: Int = 0
  var archivedRooms: [ArchivedSession] = []
  var undoArchiveItem: UndoArchiveItem?
  var toastMessage: String?

  // MARK: - Focus Room State
  /// Nil until he chooses a destination or starts writing. A late startup response
  /// can still fill in the Desk, but only an untouched window can restore a room.
  @ObservationIgnored var roomVisit: UUID?
  private var newDraftKey = DraftRecord.newKey(folder: nil)
  private var lastNewDraftKey: String { pendingDraftsKey + ".lastNew" }
  var currentSession: SessionSummary?
  var messages: [ChatMessage] = []
  private(set) var roomPlace = RoomPlace()
  var activeRunId: String? {
    didSet {
      if oldValue != activeRunId {
        runSpell = nil
        replayThrough = 0
      }
    }
  }
  private(set) var runSpell: RunSpell?
  private var replayThrough = 0
  private var escaping: RunSpell?
  var escapableSpell: RunSpell? {
    guard lastEventId >= replayThrough,
          let runSpell, runSpell.canEscape(activeRun: activeRunId, queue: queuedItems) else { return nil }
    return runSpell
  }
  var escapeBusy: Bool { escaping != nil || submitting }
  var queuedItems: [QueuedItem] = []
  var lastEventId: Int = 0
  var forkingFromSession: SessionSummary?
  /// Why the open room's words aren't here, and why his last send may not have gone. Both in plain words.
  private(set) var roomTrouble: String?
  private(set) var sendTrouble: String?
  /// The one request for the open room that still counts.
  private var opening: UUID?
  var isOpeningRoom: Bool { opening != nil }

  /// A send nobody answered. The Mac may have it all the same.
  private struct Unanswered {
    let castID: String
    let accept: () -> Void
    let begin: ((ActiveRunSummary) -> Void)?
  }
  private var unanswered: Unanswered?
  private var lastDelivery = "default"

  // MARK: - First-Tier Multi-Quote Composer State
  var composer = TangentDraft()
  var wand = WandBook()
  var showingTray = false
  var showingBook = false
  var stagedQuotes: [QuoteItem] = []
  var isQuoteDeckCollapsed: Bool = false
  var pendingAttachments: [PendingLocalAttachment] = []
  private var uploads: [(key: String, file: PendingLocalAttachment)] = []
  var attachmentError: String?

  // MARK: - Telemetry & Devices
  var carTrip: CarTripStatus?
  var carTripBusy: Bool = false
  var carTripError: String?
  var pairedDevices: [PairedDevice] = []
  var currentDeviceId: String?

  // MARK: - Sheets
  var showRoomSettingsSheet = false
  var showComposeSheet = false
  var composeFocusTarget: ComposeSheetFocus = .spell
  var renameTarget: RenameTarget?
  var showFolderSheet = false
  var showArchivedSheet = false
  var showCarTripSheet = false
  var showDevicesSheet = false
  var showStopConfirmSheet = false
  var folderSheetResetsRoom = false
  var fullScreenImage: NativeImage?
  var activeLocalPreview: ActiveLocalPreview?

  // MARK: - Private Runtime Handles
  private var streamTask: Task<Void, Never>?
  private var livePollTask: Task<Void, Never>?
  private var carTripPollTask: Task<Void, Never>?
  private var reconnectTask: Task<Void, Never>?
  private var undoTimerTask: Task<Void, Never>?
  private var draftSyncTask: Task<Void, Never>?
  @ObservationIgnored private var draftVersion: String?
  @ObservationIgnored private var openingDraft: UUID?
  private var submitting = false
  @ObservationIgnored private var castingDraft: DraftRevision?
  var pairedGeneration = UUID()
  var pendingDrafts: [String: DraftRecord] = [:]
  private var writingDrafts: Set<String> = []
  private var removedDrafts: [String: Double] = [:]
  private var pendingDraftsKey: String {
    Self.pendingDraftsPrefix + (credentialStore.loadServerURL()?.absoluteString ?? "offline")
  }
  @ObservationIgnored private var pendingArchives: [String: Task<Bool, Never>] = [:]
  private var pendingRenameKeys: Set<String> = []
  private var attachmentCache: [String: Data] = [:]
  private var lastStreamEventAt: Date = .distantPast
  private var voiceBase = WandDraft()
  private var voiceRenamePrefix: String = ""
  private var voiceRenameUpdater: ((String) -> Void)?
  private var resumeInFlight = false

  init(api: ThinkAPIClient? = nil) {
    let (mine, client) = Self.connection()
    credentialStore = mine
    self.api = api ?? client
    isPaired = mine.isReady
  }

  // MARK: - Computed Helpers

  var selectedEngine: EngineInfo? {
    let candidates = enginesForMode(mode)
    return candidates.first(where: { $0.id == selectedEngineId })
      ?? candidates.first(where: { $0.ok })
      ?? candidates.first
  }

  var selectedModel: ModelInfo? {
    guard let eng = selectedEngine, !eng.models.isEmpty else { return nil }
    return eng.models.first(where: { $0.id == selectedModelId })
      ?? eng.models.first(where: { $0.isDefault == true })
      ?? eng.models.first
  }

  var isReadOnlyDesktopRoom: Bool {
    guard let sess = currentSession else { return false }
    return sess.isDesktopMirror && activeRunId == nil && !isExplicitlyForking
  }

  var isExplicitlyForking: Bool {
    guard let f = forkingFromSession, let c = currentSession else { return false }
    return f.compositeKey == c.compositeKey
  }

  var allRunningSessions: [SessionSummary] {
    var byKey: [String: SessionSummary] = [:]
    for s in activeSessions {
      var copy = s
      copy.running = true
      byKey[copy.compositeKey] = copy
    }
    for s in sessions where s.running == true {
      if byKey[s.compositeKey] == nil {
        byKey[s.compositeKey] = s
      }
    }
    if activeRunId != nil, let cur = currentSession, byKey[cur.compositeKey] == nil {
      var copy = cur
      copy.running = true
      byKey[copy.compositeKey] = copy
    }
    return byKey.values.sorted { ($0.updatedAt ?? "") > ($1.updatedAt ?? "") }
  }

  var otherRunningSessions: [SessionSummary] {
    let all = allRunningSessions
    guard let cur = currentSession else { return all }
    return all.filter { $0.compositeKey != cur.compositeKey }
  }

  var currentRoomIsRunning: Bool {
    if activeRunId != nil { return true }
    guard let cur = currentSession else { return false }
    return allRunningSessions.contains { $0.compositeKey == cur.compositeKey }
  }

  var currentRoomTitle: String {
    if let t = currentSession?.title?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
      return t
    }
    if let cur = currentSession,
       let match = (sessions + activeSessions).first(where: { $0.compositeKey == cur.compositeKey }),
       let t = match.title?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
      return t
    }
    if let firstUser = messages.first(where: { $0.role == .user && !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
      let clean = RoomReconciler.normalizePromptForComparison(firstUser.text)
      return String(clean.prefix(72))
    }
    return ""
  }

  /// Derek's own most recent words in the open room, for the fixed top-right header card.
  var lastUserMessagePreview: String {
    guard let lastUser = messages.last(where: {
      $0.role == .user && $0.text != RunSpell.escape &&
        (!$0.attachments.isEmpty || (!$0.text.isEmpty && !RoomReconciler.isSyntheticUserMessage($0.text)))
    }) else {
      return ""
    }
    let words = QuoteComposerFormatter.ownWords(lastUser.text)
    if !words.isEmpty { return words }
    if !lastUser.attachments.isEmpty {
      let count = lastUser.attachments.count
      let allImages = lastUser.attachments.allSatisfy(\.isImage)
      if count == 1 {
        return allImages ? "Sent a photo" : "Sent \(lastUser.attachments[0].name)"
      }
      return allImages ? "Sent \(count) photos" : "Sent \(count) attachments"
    }
    return ""
  }

  var roomPillContextText: String {
    let folderShort = folderShortName(for: currentSession?.cwd ?? selectedFolder?.path)
    let eng = selectedEngine
    let mod = selectedModel
    let shortEng = eng?.shortLabel ?? ""
    let shortMod = mod?.shortLabel ?? ""
    let parts: [String]
    if mode == .raw {
      parts = [folderShort, "Raw", shortMod]
    } else {
      parts = [folderShort, shortEng, shortMod != shortEng ? shortMod : ""]
    }
    return parts.filter { !$0.isEmpty }.joined(separator: " · ")
  }

  var canSendComposer: Bool {
    guard !submitting, escaping == nil, !pendingAttachments.contains(where: { $0.isUploading }) else { return false }
    #if os(macOS)
    // Sending ends the dictation and waits for its last words.
    if voice.state != .idle { return true }
    #else
    guard voice.state == .idle else { return false }
    #endif
    let readyCount = pendingAttachments.filter { !$0.isUploading && $0.uploaded != nil }.count
    return composer.hasWords || QuoteComposerFormatter.canSend(
      quotes: stagedQuotes, generalNote: "", readyAttachmentCount: readyCount
    )
  }

  func folderShortName(for cwd: String?) -> String {
    guard let cwd, !cwd.isEmpty else { return "Developer" }
    if let match = folders.first(where: { $0.path == cwd }) {
      return match.shortName
    }
    return FolderItem.name(of: cwd)
  }

  func shortEngineLabel(_ engineId: String) -> String {
    if let match = engines.first(where: { $0.id == engineId }) {
      return match.shortLabel
    }
    switch engineId.lowercased() {
    case "antigravity": return "Agy"
    case "claude": return "Claude"
    case "codex": return "Codex"
    case "raw": return "Raw"
    default: return engineId
    }
  }

  func enginesForMode(_ targetMode: ThinkMode) -> [EngineInfo] {
    if let allowed = presets[targetMode.rawValue]?.engines, !allowed.isEmpty {
      let filtered = engines.filter { allowed.contains($0.id) }
      if !filtered.isEmpty { return filtered }
    }
    if targetMode == .raw {
      let rawOnly = engines.filter { $0.id == "raw" }
      return rawOnly.isEmpty ? engines : rawOnly
    }
    let nonRaw = engines.filter { $0.id != "raw" }
    return nonRaw.isEmpty ? engines : nonRaw
  }

  /// Keep each server's unsent work in its own defaults domain when the pairing changes.
  func leaveServer() {
    pairedGeneration = UUID()
    cancelStreamsAndPolls()
    draftSyncTask?.cancel()
    voice.cancel()
    isBootstrapping = false
    isPaired = false
    currentSession = nil
    forkingFromSession = nil
    activeRunId = nil
    messages = []
    queuedItems = []
    wand = WandBook()
    opening = nil
    unanswered = nil
    uploads = []
    pendingDrafts = [:]
    serverDrafts = [:]
    draftVersion = nil
    openingDraft = nil
    removedDrafts = [:]
    roomVisit = nil
    newDraftKey = DraftRecord.newKey(folder: nil)
    stagedQuotes = []
    composer = TangentDraft()
    pendingAttachments = []
    selectedFolder = nil
    folders = []
    sessions = []
    activeSessions = []
  }

  func bootstrap() async {
    guard isPaired, !isBootstrapping else { return }
    let generation = pairedGeneration
    isBootstrapping = true
    defer { if generation == pairedGeneration { isBootstrapping = false } }

    // Read both facts together. Being in New spell after the Desk loads says
    // nothing about whether he was in the previous room when the app closed.
    let restore = roomVisit == nil && wasInRoom
    let lastSession = restore ? loadLastOpenedSession() : nil
    let lastDraft = restore ? UserDefaults.standard.string(forKey: lastNewDraftKey) : nil
    do {
      let data = try await api.bootstrap()
      guard generation == pairedGeneration, isPaired else { return }
      isOffline = false
      presets = data.presets
      folders = data.folders
      engines = data.engines
      authInfo = data.auth
      if let pending = UserDefaults.standard.data(forKey: pendingDraftsKey),
         let local = try? JSONDecoder().decode([String: DraftRecord].self, from: pending) {
        pendingDrafts.merge(local) { existing, restored in existing.updatedAt > restored.updatedAt ? existing : restored }
      }
      mergeDrafts(data.drafts, removed: data.deletedDrafts)
      Task { await refreshWand() }
      archivedCount = data.archivedCount

      let localLastFolder = UserDefaults.standard.string(forKey: Self.lastFolderKey)
      var loadedPrefs = data.prefs ?? GlobalPrefs()
      if loadedPrefs.lastFolder == nil || loadedPrefs.lastFolder?.isEmpty == true {
        loadedPrefs.lastFolder = localLastFolder
      }
      rememberedPrefs = loadedPrefs

      let initial = resolveRememberedFolder()
      if roomVisit == nil {
        selectedFolder = initial
        mode = loadedPrefs.mode == "raw" ? .raw : .think
        rawOptions = loadedPrefs.rawOptions ?? RawOptions()
        syncEngineSelection(preferredEngineId: loadedPrefs.engine, preferredModelId: loadedPrefs.model,
                            preferredEffort: loadedPrefs.effort)
        let key = lastDraft ?? "new:\(initial?.path ?? "default")"
        if restore, lastSession == nil, serverDrafts[key] != nil {
          await openSavedDraft(key: key)
        } else {
          newDraftKey = DraftRecord.newKey(folder: initial?.path)
          loadDraftForCurrentRoom()
        }
      } else {
        // New spell, a room link or dictation can beat the first folder list.
        // Supply missing defaults without changing the editor or its draft key.
        if selectedFolder == nil {
          selectedFolder = folders.first { $0.path == currentSession?.cwd } ?? initial
        }
        if selectedEngineId == nil {
          syncEngineSelection(preferredEngineId: currentSession?.engine ?? loadedPrefs.engine,
                              preferredModelId: loadedPrefs.model, preferredEffort: loadedPrefs.effort)
        }
      }
      await refreshSessions(silent: false)
      guard generation == pairedGeneration, isPaired else { return }
      if roomVisit == nil, let lastSession {
        await openRoom(engine: lastSession.engine, id: lastSession.id, targetCwd: lastSession.cwd)
      }

      guard generation == pairedGeneration, isPaired else { return }
      startBackgroundLoops()
      await refreshCarTrip(silent: true)
      await hasStarted()
    } catch ThinkAPIError.unauthorized {
      guard generation == pairedGeneration else { return }
      handleUnauthorized()
    } catch {
      guard generation == pairedGeneration else { return }
      isOffline = true
      offlineMessage = Self.waiting
      scheduleReconnect()
    }
  }

  func resumeFromBackground(forceReattach: Bool) async {
    guard isPaired, !isBootstrapping, !resumeInFlight else { return }
    resumeInFlight = true
    defer { resumeInFlight = false }

    do {
      _ = try await api.health()
      isOffline = false
      reconnectTask?.cancel()
      reconnectTask = nil

      if folders.isEmpty {
        resumeInFlight = false
        await bootstrap()
        return
      }

      await takeDrafts()
      Task { await refreshWand() }
      await refreshSessions(silent: true, skipOpenLive: true)
      let room = currentSession?.compositeKey, before = messages
      await reconcileOpenRoomOrRun(forceReattach: forceReattach)
      // The answer came while he was away.
      if room == currentSession?.compositeKey, before != messages { goToAnswer(ifAtEnd: true) }
      await refreshCarTrip(silent: true)
      #if !os(macOS)
      await consumePendingShareIfAny()
      #endif
    } catch ThinkAPIError.unauthorized {
      handleUnauthorized()
    } catch {
      isOffline = true
      offlineMessage = Self.asleep
      scheduleReconnect()
    }
  }

  // MARK: - Folder, Mode & Engine Selection

  func resolveRememberedFolder() -> FolderItem? {
    let preferredName = rememberedPrefs.lastFolder ?? UserDefaults.standard.string(forKey: Self.lastFolderKey)
    if let preferredName, !preferredName.isEmpty,
       let match = folders.first(where: { $0.name == preferredName }) {
      return match
    }
    return folders.first(where: { $0.isRoot }) ?? folders.first
  }

  func syncEngineSelection(preferredEngineId: String?, preferredModelId: String?, preferredEffort: String?) {
    let previousModelId = selectedModelId
    let candidates = enginesForMode(mode)
    let presetDefault = presets[mode.rawValue]?.defaultEngine
    let chosenEngine =
      candidates.first(where: { $0.id == preferredEngineId })
      ?? candidates.first(where: { $0.id == selectedEngineId })
      ?? candidates.first(where: { $0.id == presetDefault && $0.ok })
      ?? candidates.first(where: { $0.ok })
      ?? candidates.first(where: { $0.id == presetDefault })
      ?? candidates.first

    selectedEngineId = chosenEngine?.id
    let models = chosenEngine?.models ?? []
    let chosenModel =
      models.first(where: { $0.id == preferredModelId })
      ?? models.first(where: { $0.id == selectedModelId })
      ?? models.first(where: { $0.isDefault == true })
      ?? models.first

    selectedModelId = chosenModel?.id
    let efforts = chosenModel?.efforts ?? []
    if !efforts.isEmpty {
      let defaultEf = chosenModel?.resolvedDefaultEffort ?? ModelInfo.pickDefaultEffort(efforts: efforts, modelId: chosenModel?.id ?? "")
      let modelChanged = chosenModel?.id != previousModelId
      if let preferredEffort, efforts.contains(preferredEffort) {
        selectedEffort = preferredEffort
      } else if !modelChanged, let cur = selectedEffort, efforts.contains(cur) {
        selectedEffort = cur
      } else {
        selectedEffort = defaultEf
      }
    } else {
      selectedEffort = nil
    }
  }

  /// Sets the starting folder for a brand-new empty room and remembers it globally for future chats
  /// without changing engine, model, effort, or mode (no per-folder settings memory).
  func pickStartingFolder(_ folder: FolderItem) async {
    guard folder.path != selectedFolder?.path else { return }
    prepareForRoomSwitch()
    selectedFolder = folder
    rememberedPrefs.lastFolder = folder.name
    UserDefaults.standard.set(folder.name, forKey: Self.lastFolderKey)
    if currentSession == nil && activeRunId == nil {
      newDraftKey = DraftRecord.newKey(folder: folder.path)
      UserDefaults.standard.set(newDraftKey, forKey: lastNewDraftKey)
      loadDraftForCurrentRoom()
    }
    await persistGlobalPrefs(lastFolderOverride: folder.name)
  }

  func pickEngine(_ engineId: String) async {
    if engineId == "raw" {
      if mode == .raw {
        mode = .think
        syncEngineSelection(preferredEngineId: nil, preferredModelId: nil, preferredEffort: nil)
      } else {
        mode = .raw
        syncEngineSelection(preferredEngineId: "raw", preferredModelId: nil, preferredEffort: nil)
      }
    } else {
      if mode == .raw {
        mode = .think
      }
      syncEngineSelection(preferredEngineId: engineId, preferredModelId: nil, preferredEffort: nil)
    }
    await persistGlobalPrefs()
  }

  func pickModel(_ modelId: String) async {
    syncEngineSelection(preferredEngineId: selectedEngineId, preferredModelId: modelId, preferredEffort: nil)
    await persistGlobalPrefs()
  }

  func pickEffort(_ effort: String) async {
    selectedEffort = effort
    await persistGlobalPrefs()
  }

  func persistGlobalPrefs(lastFolderOverride: String? = nil) async {
    let folderName = lastFolderOverride ?? rememberedPrefs.lastFolder ?? selectedFolder?.name
    let prefs = GlobalPrefs(
      lastFolder: folderName,
      mode: mode.rawValue,
      engine: selectedEngineId,
      model: selectedModelId,
      effort: selectedEffort,
      rawOptions: rawOptions
    )
    rememberedPrefs = prefs
    if let folderName, !folderName.isEmpty {
      UserDefaults.standard.set(folderName, forKey: Self.lastFolderKey)
    }
    do {
      let res = try await api.saveGlobalPrefs(prefs)
      if let updated = res.prefs {
        rememberedPrefs = updated
      }
    } catch {
      // Non-fatal
    }
  }

  // MARK: - Room Navigation

  func startFreshRoom(modeOverride: ThinkMode? = nil, in folder: FolderItem? = nil) async {
    startWriting(modeOverride: modeOverride, folder: folder ?? resolveRememberedFolder(), key: nil)
  }

  /// A draft card reopens exactly that draft, even when another has the same folder.
  func resumeDraft(key: String, revision: Double? = nil) async {
    guard let shown = revision ?? serverDrafts[key]?.updatedAt else { return }
    if roomVisit == nil { roomVisit = UUID() }
    let visit = roomVisit, request = UUID()
    openingDraft = request
    await takeDrafts()
    guard visit == roomVisit, request == openingDraft else { return }
    openingDraft = nil
    guard voice.state == .idle else { return }
    guard serverDrafts[key]?.updatedAt == shown else {
      showTransientToast(serverDrafts[key] == nil ? "That draft was sent or cleared." : "That draft changed. Check the updated card.")
      return
    }
    await openSavedDraft(key: key)
  }

  private func openSavedDraft(key: String) async {
    guard serverDrafts[key] != nil else { return }
    if let path = DraftRecord.startingPath(for: key) {
      let folder = path == "default" ? resolveRememberedFolder() : folders.first { $0.path == path }
      guard let folder else {
        showTransientToast("This draft’s folder isn’t available.")
        return
      }
      startWriting(modeOverride: nil, folder: folder, key: key)
    } else {
      let parts = key.split(separator: ":", maxSplits: 2)
      guard parts.count == 3, parts[0] == "session" || parts[0] == "fork" else { return }
      await openRoom(engine: String(parts[1]), id: String(parts[2]), fork: parts[0] == "fork")
    }
  }

  private func startWriting(modeOverride: ThinkMode?, folder: FolderItem?, key: String?) {
    prepareForRoomSwitch()
    stopStream(resetLastEventId: true)
    currentSession = nil
    forkingFromSession = nil
    clearLastOpenedSession()
    messages = []
    activeRunId = nil
    queuedItems = []
    goToEnd()

    selectedFolder = folder
    newDraftKey = key ?? DraftRecord.newKey(folder: folder?.path)
    UserDefaults.standard.set(newDraftKey, forKey: lastNewDraftKey)

    let targetMode: ThinkMode = modeOverride == .raw ? .raw : .think
    mode = targetMode
    let globalPrefs = rememberedPrefs
    rawOptions = globalPrefs.rawOptions ?? RawOptions()
    if targetMode == .raw {
      syncEngineSelection(preferredEngineId: "raw", preferredModelId: nil, preferredEffort: nil)
    } else {
      let prefEngine = (globalPrefs.engine == "raw") ? nil : globalPrefs.engine
      let prefModel = (globalPrefs.engine == "raw") ? nil : globalPrefs.model
      let prefEffort = (globalPrefs.engine == "raw") ? nil : globalPrefs.effort
      syncEngineSelection(preferredEngineId: prefEngine, preferredModelId: prefModel, preferredEffort: prefEffort)
    }

    loadDraftForCurrentRoom()
    enteredRoom(isNew: true)
  }

  func openRoom(engine: String, id: String, targetCwd: String? = nil, fork: Bool = false) async {
    prepareForRoomSwitch()
    stopStream(resetLastEventId: true)
    forkingFromSession = nil

    let knownMeta = (sessions + activeSessions).first { $0.engine == engine && $0.id == id }
    let resolvedCwd = (targetCwd?.isEmpty == false ? targetCwd : nil) ?? knownMeta?.cwd ?? selectedFolder?.path

    if let resolvedCwd,
       let matchedFolder = folders.first(where: { $0.path == resolvedCwd }) {
      selectedFolder = matchedFolder
    } else if let rootFolder = folders.first(where: { $0.isRoot }) {
      selectedFolder = rootFolder
    }

    let summary = SessionSummary(
      id: id,
      engine: engine,
      title: knownMeta?.title,
      cwd: resolvedCwd,
      updatedAt: knownMeta?.updatedAt,
      mode: knownMeta?.mode,
      running: knownMeta?.running,
      runId: knownMeta?.runId,
      sourceApp: knownMeta?.sourceApp,
      writable: knownMeta?.writable
    )
    currentSession = summary
    if fork { forkingFromSession = summary }
    saveLastOpenedSession(summary)
    activeRunId = nil
    queuedItems = []
    messages = []

    if engine == "raw" && mode != .raw {
      mode = .raw
    } else if engine != "raw" && mode == .raw {
      mode = .think
    }
    let sameEngine = engine == selectedEngineId
    syncEngineSelection(
      preferredEngineId: engine,
      preferredModelId: sameEngine ? selectedModelId : nil,
      preferredEffort: sameEngine ? selectedEffort : nil
    )

    loadDraftForCurrentRoom()
    goToEnd()
    enteredRoom()

    await loadOpenRoom()
  }

  /// Asks the Mac for the open room's words. A long room on a busy Mac can take most of a minute.
  private func loadOpenRoom() async {
    guard let room = currentSession else { return }
    let ask = UUID()
    opening = ask
    roomTrouble = nil
    do {
      let detail = try await api.getSession(engine: room.engine, id: room.id, cwd: room.cwd)
      guard opening == ask else { return }
      opening = nil
      applySessionDetail(detail, forceReattach: true)
      goToAnswer()
    } catch ThinkAPIError.unauthorized {
      opening = nil
      handleUnauthorized()
    } catch {
      guard opening == ask else { return }
      opening = nil
      if case ThinkAPIError.notFound = error {
        roomTrouble = "This room is no longer on your Mac."
      } else {
        roomTrouble = "This room didn’t open. " + error.localizedDescription
        // It opens by itself once the Mac answers again.
        scheduleReconnect()
      }
    }
  }

  func retryOpeningRoom() async { await loadOpenRoom() }

  private func goToEnd() { roomPlace = RoomPlace(asked: roomPlace.asked + 1) }

  private func goToAnswer(ifAtEnd: Bool = false) {
    let answer = activeRunId == nil ? RoomReconciler.answerToOpenAt(messages) : nil
    if answer == nil, ifAtEnd { return }
    roomPlace = RoomPlace(asked: roomPlace.asked + 1, answer: answer, ifAtEnd: ifAtEnd)
  }

  // MARK: - Sessions, Authoritative Reconciliation & SSE Streaming

  func refreshSessions(silent: Bool = false, skipOpenLive: Bool = false) async {
    guard isPaired else { return }
    let generation = pairedGeneration
    do {
      // Desk is always one unified, unfiltered chronological stream across all folders and engines
      let res = try await api.listSessions(
        cwd: nil,
        engine: nil,
        limit: deskRooms,
        includeActive: true
      )
      guard generation == pairedGeneration else { return }
      isOffline = false
      hasOlderRooms = res.sessions.count >= deskRooms
      sessions = res.sessions.filter {
        pendingArchives[$0.compositeKey] == nil &&
        !RoomReconciler.isAutomatedEphemeralSession(cwd: $0.cwd, title: $0.title)
      }
      activeSessions = res.activeSessions.filter {
        pendingArchives[$0.compositeKey] == nil &&
        !RoomReconciler.isAutomatedEphemeralSession(cwd: $0.cwd, title: $0.title)
      }
      if let count = res.archivedCount, pendingArchives.isEmpty {
        archivedCount = count
      }
      #if os(macOS)
      showRun()
      #endif

      if var cur = currentSession, !pendingRenameKeys.contains(cur.compositeKey),
         let match = (sessions + activeSessions).first(where: { $0.compositeKey == cur.compositeKey }),
         let freshTitle = match.title?.trimmingCharacters(in: .whitespacesAndNewlines),
         !freshTitle.isEmpty,
         cur.title != freshTitle {
        cur.title = freshTitle
        currentSession = cur
        saveLastOpenedSession(cur)
      }

      if !skipOpenLive, let cur = currentSession {
        let liveMatch = allRunningSessions.first { $0.compositeKey == cur.compositeKey }
        let showingExternalStream = activeRunId == nil && messages.last?.role == .assistant && messages.last?.status == .streaming
        let streamStalled =
          activeRunId != nil &&
          (streamTask == nil ||
            (liveMatch?.runId != nil && liveMatch?.runId != activeRunId) ||
            (liveMatch == nil && Date().timeIntervalSince(lastStreamEventAt) > 6))

        if (activeRunId == nil && (liveMatch != nil || showingExternalStream)) || streamStalled {
          await reconcileOpenRoomOrRun(forceReattach: false)
        }
      }
      // The Desk can stay open while another device finishes a draft.
      // Older daemons have no version, so refresh on each live check there.
      if generation == pairedGeneration, res.draftVersion == nil || res.draftVersion != draftVersion {
        await takeDrafts()
      }
    } catch ThinkAPIError.unauthorized {
      handleUnauthorized()
    } catch {
      if !silent {
        isOffline = true
        offlineMessage = Self.asleep
        scheduleReconnect()
      }
    }
  }

  func showOlderRooms() async {
    deskRooms = Self.mostDeskRooms
    await refreshSessions()
  }

  func reconcileOpenRoomOrRun(forceReattach: Bool) async {
    guard opening == nil else { return }
    if roomTrouble != nil { return await loadOpenRoom() }
    if await unansweredArrived() == true { return }
    if let cur = currentSession {
      do {
        let detail = try await api.getSession(engine: cur.engine, id: cur.id, cwd: cur.cwd ?? selectedFolder?.path)
        applySessionDetail(detail, forceReattach: forceReattach)
      } catch ThinkAPIError.unauthorized {
        handleUnauthorized()
      } catch {
        // Silent during poll
      }
      return
    }

    // Edge case: brand-new room backgrounded before `sessionId` arrived
    if let originalRunId = activeRunId {
      var runIdToCheck = originalRunId
      func stillWaiting() -> Bool { currentSession == nil && activeRunId == originalRunId }
      do {
        for _ in 0..<4 {
          let res = try await api.getRun(runId: runIdToCheck)
          guard stillWaiting() else { return }
          let run = res.run
          if let next = run.nextRunId, run.status != "running" {
            runIdToCheck = next
            continue
          }
          if let sid = run.sessionId, !sid.isEmpty {
            let bound = SessionSummary(
              id: sid,
              engine: run.engine,
              title: run.promptPreview,
              cwd: run.cwd ?? selectedFolder?.path,
              sourceApp: run.engine == "antigravity" ? "antigravity-cli" : run.engine,
              writable: true
            )
            bindRoom(bound)
            let detail = try await api.getSession(engine: bound.engine, id: bound.id, cwd: bound.cwd)
            guard activeRunId == originalRunId else { return }
            applySessionDetail(detail, forceReattach: true)
            return
          }
          if run.status == "running" {
            let sameRun = run.runId == activeRunId
            let behind = (run.lastSeq ?? 0) > lastEventId
            if forceReattach || !sameRun || streamTask == nil || behind {
              attachStream(runId: run.runId, afterEventId: sameRun ? lastEventId : 0)
              if !sameRun || lastEventId == 0 { restoreSpell(from: run) }
            }
            return
          }
          attachStream(runId: run.runId, afterEventId: run.runId == activeRunId ? lastEventId : 0)
          return
        }
      } catch ThinkAPIError.notFound {
        guard stillWaiting() else { return }
        stopStream(resetLastEventId: true)
        activeRunId = nil
        queuedItems = []
        endRun("Completed", tells: false)
        await refreshSessions(silent: true, skipOpenLive: true)
      } catch {
        // Non-fatal
      }
    }
  }

  private func applySessionDetail(_ detail: SessionDetailResponse, forceReattach: Bool) {
    guard var cur = currentSession, cur.id == detail.id && cur.engine == detail.engine else { return }
    if !pendingRenameKeys.contains(cur.compositeKey),
       let t = detail.title?.trimmingCharacters(in: .whitespacesAndNewlines),
       !t.isEmpty {
      cur.title = t
      saveLastOpenedSession(cur)
    }
    if let cwd = detail.cwd, !cwd.isEmpty { cur.cwd = cwd }
    if let src = detail.sourceApp { cur.sourceApp = src }
    if let w = detail.writable { cur.writable = w }
    currentSession = cur

    let externallyRunning = allRunningSessions.contains { $0.compositeKey == cur.compositeKey }
    let plan = RoomReconciler.reconcile(
      detail: detail,
      currentMessages: messages,
      currentActiveRunId: activeRunId,
      currentLastEventId: lastEventId,
      streamIsOpen: streamTask != nil,
      externallyRunning: externallyRunning,
      forceReattach: forceReattach
    )

    switch plan {
    case .incrementalCatchUp(let runId, let afterEventId, let queue, let needsReconnect):
      RoomReconciler.refreshFeedback(from: detail.messages, in: &messages)
      queuedItems = queue
      if needsReconnect {
        attachStream(runId: runId, afterEventId: afterEventId)
      }
      showRun()

    case .fullReplay(let baseMessages, let runId, let queue):
      messages = baseMessages
      messages.append(ChatMessage(id: "stream:init:\(runId)", role: .assistant, status: .streaming))
      activeRunId = runId
      queuedItems = queue
      attachStream(runId: runId, afterEventId: 0)
      if let run = detail.activeRun { restoreSpell(from: run) }
      showRun()

    case .idleOrExternal(let nextMessages, let clearedActiveRun):
      if clearedActiveRun {
        stopStream(resetLastEventId: true)
        activeRunId = nil
        queuedItems = []
        endRun("Reply ready", tells: false)
      }
      if messages != nextMessages {
        messages = nextMessages
      }
    }
  }

  private func restoreSpell(from run: ActiveRunSummary) {
    // Wait for replay of every recorded steer, including a previous Escape.
    replayThrough = run.lastSeq ?? 0
    runSpell = RunSpell(runID: run.runId, engine: run.engine, prompt: run.prompt, castID: run.castID)
  }

  func attachStream(runId: String, afterEventId: Int) {
    stopStream(resetLastEventId: false)
    activeRunId = runId
    lastEventId = max(0, afterEventId)
    lastStreamEventAt = Date()
    showRun()

    let capturedAfter = lastEventId
    streamTask = Task { [weak self] in
      guard let self else { return }
      let stream = await self.api.streamRun(runId: runId, afterEventId: capturedAfter)
      do {
        for try await event in stream {
          guard !Task.isCancelled, self.activeRunId == runId else { return }
          self.handleStreamEvent(event)
        }
        // Clean EOF: if still marked running, verify authoritative status once
        if !Task.isCancelled && self.activeRunId == runId {
          self.streamTask = nil
          await self.reconcileOpenRoomOrRun(forceReattach: false)
        }
      } catch ThinkAPIError.unauthorized {
        self.handleUnauthorized()
      } catch {
        if Task.isCancelled { return }
        self.streamTask = nil
        if self.activeRunId == runId {
          try? await Task.sleep(for: .milliseconds(900))
          if !Task.isCancelled {
            await self.resumeFromBackground(forceReattach: true)
          }
        }
      }
    }
  }

  private func handleStreamEvent(_ event: RunStreamEvent) {
    lastStreamEventAt = Date()
    if event.seq > lastEventId {
      lastEventId = event.seq
    }
    isOffline = false

    // A queue notification can synchronously redraw a header that reads messages.
    // End the exclusive access to messages before publishing a changed queue.
    var queue = queuedItems
    let effect = RoomReconciler.applyStreamEvent(event, to: &messages, queuedItems: &queue)
    if queue != queuedItems { queuedItems = queue }

    if let sid = effect.boundSessionId, !sid.isEmpty, currentSession?.id != sid {
      let nextEng = effect.boundEngine ?? selectedEngineId ?? "antigravity"
      let bound = SessionSummary(
        id: sid,
        engine: nextEng,
        title: currentSession?.title,
        cwd: currentSession?.cwd ?? selectedFolder?.path,
        sourceApp: nextEng == "antigravity" ? "antigravity-cli" : nextEng,
        writable: true
      )
      bindRoom(bound)
    }

    let engine = event.engine ?? currentSession?.engine ?? selectedEngineId ?? ""
    if event.type == "steered", let runID = activeRunId, let text = event.text {
      runSpell = RunSpell.steering(runSpell, runID: runID, engine: engine, text: text, castID: event.castID)
    }
    if let nextRunId = effect.nextRunId {
      attachStream(runId: nextRunId, afterEventId: 0)
      runSpell = RunSpell(runID: nextRunId, engine: engine, prompt: event.prompt, castID: event.castID)
    } else if effect.runFinished {
      let finished = activeRunId
      activeRunId = nil
      queuedItems = []
      stopStream(resetLastEventId: true)
      // The Desk's list says so only when the Mac next answers. Nothing should look alive until then.
      if let room = currentSession?.compositeKey {
        activeSessions.removeAll { $0.compositeKey == room }
        for index in sessions.indices where sessions[index].compositeKey == room { sessions[index].running = false }
      }
      endRun(event.type == "error" ? "Turn error" : event.stopped ? "Stopped" : "Reply ready", tells: !event.stopped)
      let visit = roomVisit
      Task {
        await refreshSessions(silent: true, skipOpenLive: true)
        if visit == roomVisit, event.type == "error", let finished { await wordsBack(finished) }
      }
    } else {
      showRun()
    }

    if effect.shouldRefreshSessions {
      Task { await refreshSessions(silent: true, skipOpenLive: true) }
    }
    if let cast = unanswered?.castID, cast == event.castID { Task { await unansweredArrived() } }
  }

  private func stopStream(resetLastEventId: Bool) {
    streamTask?.cancel()
    streamTask = nil
    if resetLastEventId {
      lastEventId = 0
    }
  }

  // MARK: - First-Tier Multi-Quote Order Actions

  func openComposeSheet(focus: ComposeSheetFocus? = nil) {
    if let focus {
      composeFocusTarget = focus
    } else if let firstQuote = stagedQuotes.first {
      composeFocusTarget = firstQuote.replyFocus
    } else {
      composeFocusTarget = composer.spell.text.isEmpty && !composer.rambling.text.isEmpty ? .rambling : .spell
    }
    showComposeSheet = true
  }

  func addQuote(excerpt: String, sourceMessageID: String, sourceRole: MessageRole,
                author: String? = nil, reply: String = "") {
    var candidate = makeQuote(excerpt, id: sourceMessageID, role: sourceRole, author: author)
    candidate.reply = TangentDraft(shared: WandDraft(text: reply))
    if isReadOnlyDesktopRoom {
      hold(candidate)
      return
    }
    let clean = candidate.cleanExcerpt
    guard !clean.isEmpty else { return }
    rememberQuote(candidate, intent: reply == "word." ? "word." : "stage")

    // Same passage may back multiple distinct orders — never block or rewrite earlier notes.
    let isRepeat = stagedQuotes.contains(where: { $0.cleanExcerpt == clean })
    stagedQuotes.append(candidate)
    isQuoteDeckCollapsed = false
    scheduleDraftSync()

    // In the room the quote itself appears above the box. Over a page it can't be seen.
    guard activeLocalPreview == nil else {
      return showTransientToast(isRepeat ? "Added another request on same quote" : stagedQuotes.count == 1 ? "Quoted into the room" : "\(stagedQuotes.count) quotes in the room")
    }
    #if !os(macOS)
    if isRepeat { openComposeSheet(focus: .quote(candidate.id)) }
    #endif
  }

  /// Quoting from a page he opened. It lands in the room he came from, under the page's own title.
  func quoting(page: @escaping () -> String?, target: String) -> Quoting {
    func add(_ excerpt: String, reply: String) {
      // The Mac tells the agent where the page is.
      let title = page() ?? ""
      let name = title.isEmpty ? (target as NSString).lastPathComponent : title
      addQuote(excerpt: excerpt, sourceMessageID: String(target.suffix(256)), sourceRole: .assistant,
               author: String(name.prefix(256)), reply: reply)
    }
    return Quoting(quote: { add($0, reply: "") }, acknowledge: { add($0, reply: "word.") })
  }

  func duplicateQuote(id: UUID) {
    Attention.shared.record("action", target: "Again", message: id.uuidString)
    guard let idx = stagedQuotes.firstIndex(where: { $0.id == id }) else { return }
    let orig = stagedQuotes[idx]
    let copy = orig.anotherOrder()
    stagedQuotes.insert(copy, at: idx + 1)
    scheduleDraftSync()
    composeFocusTarget = .quote(copy.id)
  }

  func removeQuote(id: UUID) {
    Attention.shared.record("action", target: "Remove quote", message: id.uuidString)
    if voice.state != .idle && voice.target.quoteID == id { voice.cancel() }
    stagedQuotes.removeAll { $0.id == id }
    scheduleDraftSync()
  }

  func clearAllQuotes() {
    if voice.state != .idle, voice.target.quoteID != nil {
      voice.cancel()
    }
    stagedQuotes = []
    scheduleDraftSync()
  }

  // MARK: - Sending, Mid-Turn Steering, Queuing & 2-Step Stop

  func sendComposer(delivery: String = "default") async {
    let visit = roomVisit
    #if os(macOS)
    if voice.state != .idle { await voice.stopAndAwaitFinal() }
    #endif
    guard visit == roomVisit, canSendComposer, let folder = selectedFolder else { return }

    submitting = true
    defer { submitting = false }
    sendTrouble = nil
    unanswered = nil
    lastDelivery = delivery
    let castID = UUID().uuidString
    let generation = pairedGeneration
    let order = composer.order(quotes: stagedQuotes)
    let composedPrompt = order.prompt
    let readings = bookReadings
    let snapshot = composer
    let readyAtts = pendingAttachments.compactMap { $0.isUploading ? nil : $0.uploaded }
    guard !composedPrompt.isEmpty || !readyAtts.isEmpty else { return }

    let snapshotQuotes = stagedQuotes
    let draftKey = currentDraftKey()
    guard let through = serverDrafts[draftKey]?.updatedAt else {
      showTransientToast("That draft is no longer here.")
      return
    }
    let draft = DraftRevision(key: draftKey, updatedAt: through)
    castingDraft = draft
    defer { castingDraft = nil }
    Attention.shared.record("cast", target: delivery, detail: ["draft": draftKey, "castID": castID])
    let session = currentSession?.compositeKey
    let engineID = selectedEngineId
    let submittedModel = selectedModelId
    let submittedMode = mode

    func sameRoom() -> Bool {
      generation == pairedGeneration && visit == roomVisit && draftKey == currentDraftKey() && session == currentSession?.compositeKey
        && engineID == selectedEngineId && selectedFolder == folder
    }

    // A recording can begin on a second visit while the receipt is in
    // flight. Wait for its final edit or cancellation before retiring it.
    func finishWriting() async {
      while generation == pairedGeneration && draftKey == currentDraftKey() && voice.state != .idle {
        await withCheckedContinuation { done in
          withObservationTracking { _ = voice.state } onChange: { done.resume() }
        }
      }
    }

    func accepted() {
      guard generation == pairedGeneration else { return }
      Attention.shared.record("action", target: "Cast accepted", detail: ["castID": castID])
      // A second edit or a switch to another room while the network was busy belongs
      // to the new draft. Never erase it or replay this order in that other room.
      guard latestRevision(for: draftKey) <= through else { return }
      clearDraft(key: draftKey, through: through)
      // He can be back on the same draft on a different visit. Retire
      // exactly this revision there too, keeping any uploads begun since.
      // Only the visit that cast it may close the sheet or open the room.
      guard draftKey == currentDraftKey(), voice.state == .idle,
            snapshot == composer, snapshotQuotes == stagedQuotes else { return }
      loadDraftForCurrentRoom()
      if sameRoom() && pendingAttachments.isEmpty { showComposeSheet = false }
    }

    // Mid-turn Steer or Queue
    if let runId = activeRunId {
      do {
        let res = delivery == "queue"
          ? try await api.queueRun(runId: runId, prompt: composedPrompt, castID: castID, draft: draft, spans: order.spans, quotes: order.quotes, readings: readings, attachments: readyAtts, mode: mode, model: selectedModelId, effort: selectedEffort)
          : try await api.steerRun(runId: runId, prompt: composedPrompt, castID: castID, draft: draft, spans: order.spans, quotes: order.quotes, readings: readings, attachments: readyAtts, mode: mode, model: selectedModelId, effort: selectedEffort)
        guard res.ok else { throw ThinkAPIError.httpError(409, res.error ?? "Couldn’t confirm delivery.") }
        await finishWriting()
        accepted()
        guard sameRoom(), activeRunId == runId else { return }
        if let q = res.queue { queuedItems = q }
        if res.delivery == "steer" {
          RoomReconciler.recordSteeredUserMessage(
            text: composedPrompt,
            attachments: readyAtts,
            id: "local-steer-\(UUID().uuidString)",
            castID: castID,
            spans: order.spans,
            readings: readings,
            feedback: res.feedback,
            quotes: order.quotes,
            into: &messages
          )
          goToEnd()
        }
        return
      } catch ThinkAPIError.runAlreadyFinished {
        guard sameRoom() else { return }
        guard submittedModel == selectedModelId, submittedMode == mode,
          RoomReconciler.canFollowUp(runId: runId, activeRunId: activeRunId,
            room: currentSession, engine: selectedEngine?.id) else {
          showTransientToast("The turn has changed. Your draft is still here.")
          return
        }
        // Run finished right as the user tapped send. Retry in the initiating room only.
        activeRunId = nil
        queuedItems = []
        stopStream(resetLastEventId: true)
      } catch {
        guard sameRoom() else { return showTransientToast(Self.leftBehind) }
        didNotSend(error, Unanswered(castID: castID, accept: accepted, begin: nil))
        return
      }
    }

    guard let eng = selectedEngine else { return }
    let isDesktopMirror = currentSession?.isDesktopMirror == true
    let explicitFork = isDesktopMirror && isExplicitlyForking
    if isDesktopMirror && !explicitFork { return }

    let shown = [
      ChatMessage(
        id: "user-\(castID)",
        role: .user,
        text: composedPrompt,
        attachments: readyAtts,
        badge: explicitFork ? "Carried on in a copy" : nil,
        status: .done, castID: castID, spans: order.spans, readings: readings, quotes: order.quotes
      ),
      ChatMessage(id: "stream-pending-\(castID)", role: .assistant, status: .streaming),
    ]
    messages += shown
    goToEnd()
    let isFreshRoomSend = currentSession == nil || currentSession?.engine != eng.id

    func began(runID: String, sessionID: String?) {
      accepted()
      guard sameRoom() else { return }
      if isFreshRoomSend {
        rememberedPrefs = GlobalPrefs(
          lastFolder: folder.name,
          mode: submittedMode.rawValue,
          engine: eng.id,
          model: submittedModel,
          effort: selectedEffort,
          rawOptions: rawOptions
        )
        UserDefaults.standard.set(folder.name, forKey: Self.lastFolderKey)
      }
      if let sessionID, !sessionID.isEmpty {
        let updated = SessionSummary(
          id: sessionID,
          engine: eng.id,
          title: currentRoomTitle.isEmpty ? String(composedPrompt.prefix(80)) : currentRoomTitle,
          cwd: isFreshRoomSend ? folder.path : currentSession?.cwd ?? folder.path,
          sourceApp: eng.id == "antigravity" ? "antigravity-cli" : eng.id,
          writable: true
        )
        bindRoom(updated)
      }
      attachStream(runId: runID, afterEventId: 0)
      runSpell = RunSpell(runID: runID, engine: eng.id, prompt: composedPrompt, castID: castID)
      Task { await refreshSessions(silent: true, skipOpenLive: true) }
    }

    do {
      let res = try await api.sendChat(
        prompt: composedPrompt,
        castID: castID,
        draft: draft,
        spans: order.spans, quotes: order.quotes, readings: readings,
        cwd: folder.path,
        mode: mode,
        engine: eng.id,
        model: selectedModelId,
        effort: selectedEffort,
        sessionId: currentSession?.engine == eng.id ? currentSession?.id : nil,
        attachments: readyAtts,
        forkFromDesktop: explicitFork,
        rawOptions: mode == .raw ? rawOptions : nil
      )
      guard !res.runId.isEmpty else { throw ThinkAPIError.httpError(502, "Couldn’t confirm delivery.") }
      if let feedback = res.feedback, let i = messages.lastIndex(where: { $0.castID == castID && $0.role == .user }) {
        messages[i].feedback = feedback
      }
      await finishWriting()
      began(runID: res.runId, sessionID: res.sessionId)
    } catch {
      guard sameRoom() else { return showTransientToast(Self.leftBehind) }
      // His words are still in the box. A copy above them would say they had gone.
      messages.removeAll { message in shown.contains { $0.id == message.id } }
      didNotSend(error, Unanswered(castID: castID, accept: accepted) { [self] run in
        messages += shown
        goToEnd()
        began(runID: run.runId, sessionID: run.sessionId)
      })
    }
  }

  private static let leftBehind = "Your last order may not have gone. Its words are still in that room."

  private func didNotSend(_ error: any Error, _ cast: Unanswered) {
    if case ThinkAPIError.draftConflict(let reason) = error {
      showTransientToast(reason)
      Task { await takeDrafts() }
      return
    }
    guard (error as? ThinkAPIError)?.isUnanswered ?? true else {
      let words = error.localizedDescription
      sendTrouble = words + (words.last.map(".!?…".contains) == true ? "" : ".") + " Your words are still here."
      return
    }
    sendTrouble = "Your order may not have reached the Mac. Your words are still here."
    unanswered = cast
    Task {
      for wait in [0, 2, 6, 15, 30] {
        try? await Task.sleep(for: .seconds(wait))
        guard unanswered?.castID == cast.castID, await unansweredArrived() != true else { return }
      }
    }
  }

  /// Looks on the Mac for the send nobody answered. When it is there the room goes on from it,
  /// and the box and the words clear. Nil when there is no saying.
  @discardableResult
  private func unansweredArrived() async -> Bool? {
    guard let cast = unanswered else { return nil }
    func settle() {
      unanswered = nil
      sendTrouble = nil
      cast.accept()
    }
    if messages.contains(where: { $0.castID == cast.castID }) || queuedItems.contains(where: { $0.castID == cast.castID }) {
      settle()
      return true
    }
    if let room = currentSession {
      guard let detail = try? await api.getSession(engine: room.engine, id: room.id, cwd: room.cwd),
            unanswered?.castID == cast.castID else { return nil }
      guard detail.activeRun?.castID == cast.castID
              || detail.activeRun?.queue?.contains(where: { $0.castID == cast.castID }) == true
              || detail.messages.contains(where: { $0.castID == cast.castID }) else { return false }
      settle()
      applySessionDetail(detail, forceReattach: true)
      return true
    }
    guard let runs = try? await api.bootstrap().activeRuns, unanswered?.castID == cast.castID else { return nil }
    guard let run = runs.first(where: { $0.castID == cast.castID }), let begin = cast.begin else { return false }
    unanswered = nil
    sendTrouble = nil
    begin(run)
    return true
  }

  /// Looks first, so one order never becomes two.
  func retrySend() async {
    guard !submitting else { return }
    if unanswered != nil {
      submitting = true
      let trouble = sendTrouble
      sendTrouble = "Checking whether your Mac has it…"
      let arrived = await unansweredArrived()
      submitting = false
      if arrived == true { return }
      if sendTrouble != nil { sendTrouble = trouble }
      guard arrived == false else { return }
    }
    await sendComposer(delivery: lastDelivery)
  }

  /// Escape is addressed to the spell shown at the time of the tap. Unlike an
  /// ordinary steer, it must never start a fresh turn if that run has ended.
  func escapeSpell(_ target: RunSpell) async {
    Attention.shared.record("action", target: "Escape")
    guard !escapeBusy, target == escapableSpell else { return }
    escaping = target
    defer { escaping = nil }
    let generation = pairedGeneration
    let id = UUID().uuidString
    let runID = target.runID
    do {
      let result = try await api.steerRun(runId: runID, prompt: RunSpell.escape, castID: id)
      guard generation == pairedGeneration, activeRunId == runID else { return }
      guard result.ok, result.runId == runID, result.castID == id else {
        showTransientToast("Couldn’t confirm Escape. Check this room.")
        return
      }
      if result.delivery == "steer" {
        if runSpell == target {
          runSpell = RunSpell.steering(target, runID: runID, engine: target.engine, text: RunSpell.escape, castID: id)
        }
        RoomReconciler.recordSteeredUserMessage(text: RunSpell.escape, attachments: [],
          id: "escape-\(id)", castID: id, into: &messages)
        showTransientToast("Escape sent to " + shortEngineLabel(target.engine))
      } else if result.delivery == "queued" {
        if let queue = result.queue { queuedItems = queue }
        showTransientToast("Escape queued for after this turn")
      } else {
        showTransientToast("Couldn’t confirm Escape. Check this room.")
      }
    } catch {
      guard generation == pairedGeneration, activeRunId == runID else { return }
      switch error {
      case ThinkAPIError.httpError(409, let reason):
        showTransientToast(reason.isEmpty ? "Couldn’t confirm Escape. Check this room." : reason)
        await reconcileOpenRoomOrRun(forceReattach: true)
      case ThinkAPIError.runAlreadyFinished, ThinkAPIError.notFound:
        showTransientToast("That turn ended before Escape arrived.")
        await reconcileOpenRoomOrRun(forceReattach: true)
      default:
        showTransientToast("Couldn’t confirm Escape. Check this room.")
      }
    }
  }

  func promoteQueuedItem(_ itemId: String) async {
    guard let runId = activeRunId else { return }
    do {
      let result = try await api.promoteQueued(runId: runId, itemId: itemId)
      if activeRunId == runId, let q = result.queue { queuedItems = q }
    } catch { showTransientToast(error.localizedDescription) }
  }

  func removeQueuedItem(_ itemId: String) async {
    guard let runId = activeRunId else { return }
    if let res = try? await api.removeQueued(runId: runId, itemId: itemId),
       activeRunId == runId, let q = res.queue {
      queuedItems = q
    }
  }

  func confirmStopActiveRun() async {
    guard let runId = activeRunId else { return }
    do {
      _ = try await api.stopRun(runId: runId)
    } catch {
      showTransientToast(error.localizedDescription)
    }
  }

  func beginExplicitDesktopFork() {
    guard let cur = currentSession else { return }
    prepareForRoomSwitch()
    forkingFromSession = cur
    loadDraftForCurrentRoom()
  }

  func cancelDesktopFork() {
    prepareForRoomSwitch()
    forkingFromSession = nil
    loadDraftForCurrentRoom()
  }

  // MARK: - Voice Dictation

  func startVoiceRoom() async {
    await startFreshRoom(modeOverride: .think)
    let visit = roomVisit
    try? await Task.sleep(for: .milliseconds(180))
    guard visit == roomVisit, !Task.isCancelled, voice.state == .idle else { return }
    toggleMainVoiceDictation()
  }

  func toggleMainVoiceDictation(rambling: Bool = false) {
    toggleDictation(in: rambling ? .rambling : .spell)
  }

  func toggleQuoteVoiceDictation(for quote: QuoteItem, rambling: Bool = true) {
    toggleDictation(in: rambling ? .quoteRambling(quote.id) : .quote(quote.id))
  }

  /// Recording and cancellation replace only the part where the mic was tapped.
  /// A correction to the other part made while speaking must survive both.
  private func toggleDictation(in field: ComposeSheetFocus) {
    Attention.shared.record("action", target: "Dictate " + field.writingLabel.lowercased(),
                            message: field.quoteID?.uuidString)
    guard voice.state == .idle else {
      if voice.target == field.voiceTarget { voice.stop() }
      else { showTransientToast("Finish the current recording first.") }
      return
    }
    guard let serverURL = credentialStore.loadServerURL(), let prefix = draftFields[field] else { return }
    openingDraft = nil
    if roomVisit == nil { roomVisit = UUID() }
    let visit = roomVisit
    voiceBase = prefix
    let apply: (String) -> Void = { [weak self] spoken in
      guard let self, visit == self.roomVisit else { return }
      let result = DraftSpan.dictating(prefix: prefix.text, spans: prefix.spans, spoken: spoken,
                                       clipId: self.voice.audioClipId)
      self.replaceField(field, with: WandDraft(text: result.text, spans: result.spans))
    }
    voice.start(
      target: field.voiceTarget, client: api, serverURL: serverURL, token: credentialStore.loadDeviceToken(),
      onPartial: apply,
      onFinal: { [weak self] spoken in
        apply(spoken)
        self?.flushDraftImmediately()
      }
    )
  }

  func toggleRenameVoiceDictation(prefix: String, onUpdate: @escaping (String) -> Void) {
    if voice.state != .idle {
      if voice.target == .renameRoom {
        voice.stop()
        return
      } else {
        voice.cancel()
      }
    }
    guard let serverURL = credentialStore.loadServerURL() else { return }
    let token = credentialStore.loadDeviceToken()
    voiceRenamePrefix = prefix.trimmingCharacters(in: .whitespacesAndNewlines)
    voiceRenameUpdater = onUpdate
    voice.start(
      target: .renameRoom,
      client: api,
      serverURL: serverURL,
      token: token,
      onPartial: { [weak self] spoken in
        guard let self else { return }
        self.voiceRenameUpdater?(Self.combineVoice(prefix: self.voiceRenamePrefix, spoken: spoken))
      },
      onFinal: { [weak self] spoken in
        guard let self else { return }
        self.voiceRenameUpdater?(Self.combineVoice(prefix: self.voiceRenamePrefix, spoken: spoken))
      }
    )
  }

  func cancelVoiceDictation() {
    let activeTarget = voice.target
    voice.cancel()
    switch activeTarget {
    case .writing(let field):
      if draftFields[field] != voiceBase { replaceField(field, with: voiceBase) }
    case .renameRoom:
      voiceRenameUpdater?(voiceRenamePrefix)
    }
  }

  private static func combineVoice(prefix: String, spoken: String) -> String {
    let clean = spoken.trimmingCharacters(in: .whitespacesAndNewlines)
    if prefix.isEmpty { return clean }
    if clean.isEmpty { return prefix }
    return "\(prefix) \(clean)"
  }

  // MARK: - Attachments

  struct AttachmentTarget: Sendable {
    fileprivate let key: String
    fileprivate let server: UUID
    fileprivate let revision: Double
  }

  /// Capture once for the whole selection, before even the first photo loads.
  func attachmentTarget() -> AttachmentTarget {
    openingDraft = nil
    if roomVisit == nil { roomVisit = UUID() }
    let key = currentDraftKey()
    return AttachmentTarget(key: key, server: pairedGeneration,
                            revision: max(serverDrafts[key]?.updatedAt ?? 0, removedDrafts[key] ?? 0))
  }

  func uploadAttachment(data: Data, filename: String, mimeType: String, to target: AttachmentTarget) async {
    let key = target.key
    guard target.server == pairedGeneration, (removedDrafts[key] ?? 0) <= target.revision else { return }
    let here = currentDraftKey() == key
    if here { attachmentError = nil }
    let count = (serverDrafts[key]?.attachments.count ?? 0) + uploads.filter { $0.key == key }.count
    guard count < 10 else {
      if here { attachmentError = "Maximum 10 attachments per message." }
      return
    }
    guard data.count <= 25 * 1024 * 1024 else {
      if here { attachmentError = "\(filename) exceeds the 25 MB limit." }
      return
    }

    let isImg = mimeType.lowercased().hasPrefix("image/")
    let localID = "local_\(UUID().uuidString)"
    let file = PendingLocalAttachment(localID: localID, uploaded: nil, name: filename, mimeType: mimeType,
                                      size: data.count, isImage: isImg, previewData: isImg ? data : nil,
                                      isUploading: true)
    uploads.append((key, file))
    if here { pendingAttachments.append(file) }
    defer { uploads.removeAll { $0.file.localID == localID } }

    do {
      let item = try await api.uploadAttachment(data: data, filename: filename, mimeType: mimeType)
      guard uploads.contains(where: { $0.file.localID == localID }) else { return }
      if isImg { attachmentCache[item.id] = data }
      if key != currentDraftKey() {
        var draft = serverDrafts[key] ?? DraftRecord()
        guard draft.attachments.count < 10 else { return }
        draft.attachments.append(item)
        draft.updatedAt = nextRevision(for: key)
        pendingDrafts[key] = draft
        cacheDraft(draft, for: key)
        persistPendingDrafts()
        flushDraftImmediately()
      } else if let idx = pendingAttachments.firstIndex(where: { $0.localID == localID }) {
        pendingAttachments[idx].uploaded = item
        pendingAttachments[idx].isUploading = false
        scheduleDraftSync()
      }
    } catch {
      guard pendingAttachments.contains(where: { $0.localID == localID }) else { return }
      pendingAttachments.removeAll { $0.localID == localID }
      attachmentError = error.localizedDescription
    }
  }

  func removePendingAttachment(id: String) {
    uploads.removeAll { $0.file.localID == id }
    pendingAttachments.removeAll { $0.id == id || $0.localID == id }
    scheduleDraftSync()
  }

  func loadAttachmentData(id: String) async -> Data? {
    if let cached = attachmentCache[id] { return cached }
    if let res = try? await api.downloadAttachment(id: id) {
      attachmentCache[id] = res.data
      return res.data
    }
    return nil
  }

  /// A picture or a file on the Mac, asked for as this device, or a picture on the web.
  func file(_ target: String) async throws -> Data {
    if let mine = attachmentCache[(target as NSString).lastPathComponent] { return mine }
    return try await api.downloadPath(target).data
  }

  // MARK: - First-Tier Session Renaming

  func beginRenameCurrentRoom() {
    guard let cur = currentSession else { return }
    renameTarget = RenameTarget(
      engine: cur.engine,
      sessionId: cur.id,
      currentTitle: currentRoomTitle,
      subtitle: roomPillContextText,
      isCurrentRoom: true,
      cwd: cur.cwd ?? selectedFolder?.path
    )
  }

  func beginRenameSession(_ session: SessionSummary) {
    let subtitle = [
      folderShortName(for: session.cwd),
      shortEngineLabel(session.engine),
    ]
    .filter { !$0.isEmpty }
    .joined(separator: " · ")

    renameTarget = RenameTarget(
      engine: session.engine,
      sessionId: session.id,
      currentTitle: (session.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
      subtitle: subtitle,
      isCurrentRoom: currentSession?.compositeKey == session.compositeKey,
      cwd: session.cwd
    )
  }

  func renameSession(engine: String, sessionId: String, newTitle: String) async {
    let cleaned = newTitle
      .replacingOccurrences(of: #" *[\r\n\t]+ *"#, with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleaned.isEmpty else { return }

    let key = "\(engine):\(sessionId)"
    let prevCurrentTitle = (currentSession?.compositeKey == key) ? currentSession?.title : nil
    let prevSessionIdx = sessions.firstIndex(where: { $0.compositeKey == key })
    let prevSessionTitle = prevSessionIdx.map { sessions[$0].title }
    let prevActiveIdx = activeSessions.firstIndex(where: { $0.compositeKey == key })
    let prevActiveTitle = prevActiveIdx.map { activeSessions[$0].title }
    let prevArchivedIdx = archivedRooms.firstIndex(where: { $0.compositeKey == key })
    let prevArchivedTitle = prevArchivedIdx.map { archivedRooms[$0].title }

    func applyTitleLocally(_ value: String?) {
      if var cur = currentSession, cur.compositeKey == key {
        cur.title = value
        currentSession = cur
        saveLastOpenedSession(cur)
        showRun()
      }
      if let idx = sessions.firstIndex(where: { $0.compositeKey == key }) {
        sessions[idx].title = value
      }
      if let idx = activeSessions.firstIndex(where: { $0.compositeKey == key }) {
        activeSessions[idx].title = value
      }
      if let idx = archivedRooms.firstIndex(where: { $0.compositeKey == key }), let value {
        archivedRooms[idx].title = value
      }
    }

    pendingRenameKeys.insert(key)
    applyTitleLocally(cleaned)
    showTransientToast("Renamed")

    defer { pendingRenameKeys.remove(key) }
    do {
      let res = try await api.renameSession(engine: engine, id: sessionId, title: cleaned)
      if !res.title.isEmpty && res.title != cleaned {
        applyTitleLocally(res.title)
      }
    } catch {
      // Roll back cleanly if Mac was unreachable
      if var cur = currentSession, cur.compositeKey == key {
        cur.title = prevCurrentTitle
        currentSession = cur
        saveLastOpenedSession(cur)
        showRun()
      }
      if let idx = sessions.firstIndex(where: { $0.compositeKey == key }), let prevSessionTitle {
        sessions[idx].title = prevSessionTitle
      }
      if let idx = activeSessions.firstIndex(where: { $0.compositeKey == key }), let prevActiveTitle {
        activeSessions[idx].title = prevActiveTitle
      }
      if let idx = archivedRooms.firstIndex(where: { $0.compositeKey == key }), let prevArchivedTitle {
        archivedRooms[idx].title = prevArchivedTitle
      }
      showTransientToast("Could not rename — Mac offline")
    }
  }

  func archiveFromRenameTarget(_ target: RenameTarget) {
    let key = "\(target.engine):\(target.sessionId)"
    let existing =
      (currentSession?.compositeKey == key ? currentSession : nil)
      ?? sessions.first(where: { $0.compositeKey == key })
      ?? activeSessions.first(where: { $0.compositeKey == key })
      ?? SessionSummary(id: target.sessionId, engine: target.engine, title: target.currentTitle, cwd: target.cwd)

    let wasCurrent = target.isCurrentRoom || currentSession?.compositeKey == key
    archiveSession(existing)
    if wasCurrent { leftRoom() }
  }

  // MARK: - Swipe-to-Archive, Undo & Restore

  func archiveSession(_ session: SessionSummary) {
    Attention.shared.record("action", target: "Archive", message: session.compositeKey)
    let key = session.compositeKey
    guard pendingArchives[key] == nil else { return }

    let sessSnap = sessions.first { $0.compositeKey == key }
    let actSnap = activeSessions.first { $0.compositeKey == key }
    sessions.removeAll { $0.compositeKey == key }
    activeSessions.removeAll { $0.compositeKey == key }
    archivedCount += 1

    if currentSession?.compositeKey == key {
      prepareForRoomSwitch()
      clearLastOpenedSession()
      stopStream(resetLastEventId: true)
      currentSession = nil
      forkingFromSession = nil
      newDraftKey = DraftRecord.newKey(folder: selectedFolder?.path)
      activeRunId = nil
      queuedItems = []
      messages = []
      #if os(macOS)
      loadDraftForCurrentRoom()
      #endif
    }

    let title = session.title ?? "Untitled room"
    undoArchiveItem = UndoArchiveItem(
      engine: session.engine,
      id: session.id,
      title: title,
      cwd: session.cwd ?? "",
      sessionSnapshot: sessSnap,
      activeSnapshot: actSnap
    )
    undoTimerTask?.cancel()
    undoTimerTask = Task {
      try? await Task.sleep(for: .seconds(5.5))
      if !Task.isCancelled {
        undoArchiveItem = nil
      }
    }

    pendingArchives[key] = Task {
      defer { pendingArchives[key] = nil }
      do {
        let res = try await api.archiveSession(
          engine: session.engine,
          id: session.id,
          title: title,
          cwd: session.cwd ?? ""
        )
        if let count = res.archivedCount {
          archivedCount = count
        }
        return true
      } catch {
        // Rollback cleanly
        if let sessSnap { sessions.insert(sessSnap, at: 0) }
        if let actSnap { activeSessions.insert(actSnap, at: 0) }
        archivedCount = max(0, archivedCount - 1)
        if undoArchiveItem?.engine == session.engine && undoArchiveItem?.id == session.id {
          undoArchiveItem = nil
        }
        showTransientToast("Could not archive — Mac offline")
        return false
      }
    }
  }

  func undoLastArchive() async {
    guard let item = undoArchiveItem else { return }
    undoTimerTask?.cancel()
    undoArchiveItem = nil
    await restoreArchivedRoom(
      engine: item.engine,
      id: item.id,
      optimisticSession: item.sessionSnapshot,
      optimisticActive: item.activeSnapshot
    )
  }

  func loadArchivedRooms() async {
    do {
      let res = try await api.archives()
      archivedRooms = res.archived
      archivedCount = res.count
    } catch {
      // Keep previous
    }
  }

  func restoreArchivedRoom(
    engine: String,
    id: String,
    optimisticSession: SessionSummary? = nil,
    optimisticActive: SessionSummary? = nil
  ) async {
    // Undo is available immediately. Don't let it reach the server ahead of the
    // archive it reverses. An unsuccessful archive already put the room back.
    if let archive = pendingArchives["\(engine):\(id)"] {
      guard await archive.value else { return }
    }
    if let optimisticSession, !sessions.contains(where: { $0.compositeKey == optimisticSession.compositeKey }) {
      sessions.insert(optimisticSession, at: 0)
    }
    if let optimisticActive, !activeSessions.contains(where: { $0.compositeKey == optimisticActive.compositeKey }) {
      activeSessions.insert(optimisticActive, at: 0)
    }
    archivedRooms.removeAll { $0.engine == engine && $0.id == id }
    archivedCount = max(0, archivedCount - 1)

    do {
      let res = try await api.unarchiveSession(engine: engine, id: id)
      if let count = res.archivedCount { archivedCount = count }
      await refreshSessions(silent: true, skipOpenLive: true)
    } catch {
      showTransientToast("Could not restore — Mac offline")
    }
  }

  // MARK: - Car Trip & Paired Devices

  func refreshCarTrip(silent: Bool = true) async {
    do {
      carTrip = try await api.carTripStatus()
      if !silent { carTripError = nil }
    } catch {
      if !silent { carTripError = error.localizedDescription }
    }
  }

  func enableCarTrip(hours: Double, floor: Int, sleepDisplayOnLidClose: Bool) async {
    carTripBusy = true
    carTripError = nil
    defer { carTripBusy = false }
    do {
      carTrip = try await api.enableCarTrip(
        durationHours: hours,
        batteryFloor: floor,
        sleepDisplayOnLidClose: sleepDisplayOnLidClose
      )
      ThinkHaptics.success()
    } catch {
      carTripError = error.localizedDescription
    }
  }

  func disableCarTrip() async {
    carTripBusy = true
    carTripError = nil
    defer { carTripBusy = false }
    do {
      carTrip = try await api.disableCarTrip()
    } catch {
      carTripError = error.localizedDescription
    }
  }

  func sleepMacDisplay() async {
    carTripBusy = true
    defer { carTripBusy = false }
    _ = try? await api.sleepDisplay()
    await refreshCarTrip(silent: true)
  }

  func loadDevices() async {
    if let res = try? await api.devices() {
      pairedDevices = res.devices
      currentDeviceId = res.currentDeviceId
    }
  }

  func revokeDevice(id: String) async {
    _ = try? await api.revokeDevice(id: id)
    #if !os(macOS)
    if id == currentDeviceId { return signOut() }
    #endif
    await loadDevices()
  }

  // MARK: - Drafts Persistence (Text + Attachments + Staged Quotes)

  func currentDraftKey() -> String {
    if let cur = currentSession {
      return isExplicitlyForking ? "fork:\(cur.engine):\(cur.id)" : "session:\(cur.engine):\(cur.id)"
    }
    return newDraftKey
  }

  /// A send, a stream or a foreground check may be the first to name the room.
  /// Edits made while waiting still belong to the original draft on the Desk.
  private func bindRoom(_ room: SessionSummary) {
    let changed = currentDraftKey() != "session:\(room.engine):\(room.id)"
    if changed { prepareForRoomSwitch() }
    forkingFromSession = nil
    currentSession = room
    saveLastOpenedSession(room)
    if changed { loadDraftForCurrentRoom() }
  }

  private func prepareForRoomSwitch() {
    roomVisit = UUID()
    if voice.state != .idle {
      voice.cancel()
    }
    flushDraftImmediately()
    opening = nil
    roomTrouble = nil
    sendTrouble = nil
    unanswered = nil
  }

  func loadDraftForCurrentRoom() {
    defer { rememberDraft(restored: true) }
    let key = currentDraftKey()
    let rec = serverDrafts[key]
    composer = TangentDraft(shared: WandDraft(text: rec?.text ?? "", spans: rec?.spans ?? []))
    pendingAttachments = (rec?.attachments ?? []).map { att in
      PendingLocalAttachment(
        localID: att.id,
        uploaded: att,
        name: att.name,
        mimeType: att.mimeType,
        size: att.size,
        isImage: att.isImage,
        previewData: attachmentCache[att.id],
        isUploading: false
      )
    }
    pendingAttachments += uploads.filter { $0.key == key }.map(\.file)
    stagedQuotes = rec?.quotes ?? []
    #if !os(macOS)
    // Migrate a Think deck once, then use the paired Mac as the shared authority.
    let legacyKey = Self.localQuotesPrefix + key
    if let data = UserDefaults.standard.data(forKey: legacyKey) {
      if let legacy = try? JSONDecoder().decode([QuoteItem].self, from: data) {
        let missing = legacy.filter { old in
          old.createdAt.timeIntervalSince1970 * 1000 > (removedDrafts[key] ?? 0) &&
            !stagedQuotes.contains(where: { $0.id == old.id })
        }
        if !missing.isEmpty {
          stagedQuotes += missing
          scheduleDraftSync()
        }
        if missing.isEmpty || UserDefaults.standard.data(forKey: pendingDraftsKey) != nil {
          UserDefaults.standard.removeObject(forKey: legacyKey)
        }
      }
    }
    #endif
    wand.analyze(draftFields, api: api)

    // Hydrate image thumbnails for restored draft attachments so relaunched rooms show previews
    let missingImageIDs = pendingAttachments.filter { $0.isImage && $0.previewData == nil }.map(\.id)
    if !missingImageIDs.isEmpty {
      Task { [weak self] in
        guard let self else { return }
        for attID in missingImageIDs {
          if let data = await self.loadAttachmentData(id: attID),
             let idx = self.pendingAttachments.firstIndex(where: { $0.id == attID }) {
            self.pendingAttachments[idx].previewData = data
          }
        }
      }
    }
  }

  /// The Mac's copy of what he is writing, on this iPhone or somewhere else.
  func takeDrafts() async {
    let generation = pairedGeneration
    guard isPaired, let d = try? await api.drafts(), generation == pairedGeneration, isPaired,
          voice.state == .idle else { return }
    draftVersion = d.draftVersion
    mergeDrafts(d.drafts, removed: d.deletedDrafts)
  }

  /// No agent got his words, so the Mac put them back. Show them in the box they came from.
  private func wordsBack(_ runId: String) async {
    // A new room that never opened has only the Mac's name for it.
    if currentSession == nil, activeRunId == nil,
       let room = sessions.first(where: { $0.id == runId && $0.failedStart == true }) {
      // He has gone on to write something new.
      guard voice.state == .idle, !composer.hasWords, stagedQuotes.isEmpty, pendingAttachments.isEmpty else { return }
      currentSession = room
      saveLastOpenedSession(room)
      loadDraftForCurrentRoom()
    }
    await takeDrafts()
  }

  private func latestRevision(for key: String) -> Double {
    max(serverDrafts[key]?.updatedAt ?? 0, pendingDrafts[key]?.updatedAt ?? 0, removedDrafts[key] ?? 0)
  }

  private func nextRevision(for key: String) -> Double {
    max(Date().timeIntervalSince1970 * 1000, latestRevision(for: key) + 1)
  }

  func scheduleDraftSync() {
    openingDraft = nil // Writing here wins over a draft card still being checked.
    if roomVisit == nil { roomVisit = UUID() }
    rememberDraft()
    let key = currentDraftKey()
    if currentSession == nil && serverDrafts[key] == nil {
      UserDefaults.standard.removeObject(forKey: Self.lastSessionKey)
      UserDefaults.standard.set(key, forKey: lastNewDraftKey)
    }
    let shared = composer.shared
    let record = DraftRecord(text: shared.text,
      attachments: pendingAttachments.compactMap { $0.isUploading ? nil : $0.uploaded },
      updatedAt: nextRevision(for: key), spans: shared.spans, quotes: stagedQuotes)
    wand.analyze(draftFields, api: api)
    pendingDrafts[key] = record
    cacheDraft(record, for: key)
    if serverDrafts[key] == nil {
      sendTrouble = nil
      unanswered = nil
    }
    persistPendingDrafts()
    draftSyncTask?.cancel()
    draftSyncTask = Task {
      try? await Task.sleep(for: .milliseconds(350))
      guard !Task.isCancelled else { return }
      flushDraftImmediately()
    }
  }

  private func persistPendingDrafts() {
    if pendingDrafts.isEmpty {
      UserDefaults.standard.removeObject(forKey: pendingDraftsKey)
    } else if let data = try? JSONEncoder().encode(pendingDrafts) {
      UserDefaults.standard.set(data, forKey: pendingDraftsKey)
    }
  }

  private func cacheDraft(_ record: DraftRecord, for key: String) {
    let empty = record.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && record.attachments.isEmpty && record.quotes.isEmpty
    serverDrafts[key] = empty ? nil : record
    if empty { removedDrafts[key] = max(record.updatedAt, removedDrafts[key] ?? 0) }
  }

  private func mergeDrafts(_ drafts: [String: DraftRecord], removed: [String: Double]) {
    let key = currentDraftKey()
    let previous = serverDrafts[key]
    // A read may have left the Mac before a newer save or a confirmed deletion.
    // Remember the highest revision for each, even after its write is acknowledged.
    uploads.removeAll { upload in
      guard let deletion = removed[upload.key], let saved = serverDrafts[upload.key] else { return false }
      // Our own receipt might lose the race to this poll. A file still
      // uploading was picked after Cast and belongs to the next draft.
      if castingDraft?.key == upload.key && castingDraft?.updatedAt == deletion { return false }
      return deletion >= saved.updatedAt
    }
    removedDrafts.merge(removed, uniquingKeysWith: max)
    serverDrafts.merge(drafts) { local, remote in local.updatedAt > remote.updatedAt ? local : remote }
    serverDrafts = serverDrafts.filter { $0.value.updatedAt > (removedDrafts[$0.key] ?? 0) }
    for (key, pending) in pendingDrafts {
      if pending.updatedAt > max(drafts[key]?.updatedAt ?? 0, removed[key] ?? 0),
         pending.updatedAt >= max(serverDrafts[key]?.updatedAt ?? 0, removedDrafts[key] ?? 0) {
        cacheDraft(pending, for: key)
      } else {
        pendingDrafts[key] = nil
      }
    }
    persistPendingDrafts()
    flushDraftImmediately()
    if previous?.updatedAt != serverDrafts[key]?.updatedAt, voice.state == .idle {
      sendTrouble = nil
      loadDraftForCurrentRoom()
    }
  }

  /// Never rewrite a clean draft on a lifecycle or room change. In particular, a Desk
  /// visit on the phone must not erase a quote the web editor just staged.
  func flushDraftImmediately() {
    draftSyncTask?.cancel()
    guard isPaired else { return }
    for key in pendingDrafts.keys where !writingDrafts.contains(key) {
      writingDrafts.insert(key)
      let generation = pairedGeneration
      Task {
        defer { writingDrafts.remove(key) }
        while isPaired, generation == pairedGeneration, let draft = pendingDrafts[key] {
          do {
            try await api.saveDraft(key: key, text: draft.text, attachments: draft.attachments,
                                    spans: draft.spans, quotes: draft.quotes, updatedAt: draft.updatedAt)
            if generation == pairedGeneration && pendingDrafts[key] == draft {
              pendingDrafts[key] = nil
              persistPendingDrafts()
            }
          } catch {
            showTransientToast("Draft saved here. Waiting for your Mac.")
            break
          }
        }
      }
    }
  }

  private func clearDraft(key: String, through: Double) {
    removedDrafts[key] = max(through, removedDrafts[key] ?? 0)
    serverDrafts.removeValue(forKey: key)
    #if !os(macOS)
    UserDefaults.standard.removeObject(forKey: Self.localQuotesPrefix + key)
    #endif
    pendingDrafts[key] = nil
    persistPendingDrafts()
    let generation = pairedGeneration
    Task {
      guard isPaired && generation == pairedGeneration else { return }
      do { try await api.deleteDraft(key: key, through: through) }
      catch { showTransientToast("Cast succeeded. Couldn’t clear the synced draft.") }
    }
  }

  // MARK: - Helpers & Polling Loops

  func saveLastOpenedSession(_ sess: SessionSummary) {
    if let data = try? JSONEncoder().encode(sess) {
      UserDefaults.standard.removeObject(forKey: lastNewDraftKey)
      UserDefaults.standard.set(data, forKey: Self.lastSessionKey)
    }
  }

  func loadLastOpenedSession() -> SessionSummary? {
    guard let data = UserDefaults.standard.data(forKey: Self.lastSessionKey) else { return nil }
    return try? JSONDecoder().decode(SessionSummary.self, from: data)
  }

  func clearLastOpenedSession() {
    UserDefaults.standard.removeObject(forKey: lastNewDraftKey)
    UserDefaults.standard.removeObject(forKey: Self.lastSessionKey)
  }

  func showTransientToast(_ msg: String) {
    toastMessage = msg
    Task {
      try? await Task.sleep(for: .seconds(2.4))
      if toastMessage == msg {
        toastMessage = nil
      }
    }
  }

  /// Opens what a link points to: a room, something on the Mac, or a place on the web.
  func openLink(_ url: URL, caption: String = "") {
    Attention.shared.open(url)
    let mac = credentialStore.loadServerURL()
    if let room = LocalLinkResolver.room(url, against: mac) {
      activeLocalPreview = nil
      if currentSession?.engine == room.engine, currentSession?.id == room.id {
        showTransientToast("You are in that room already.")
      } else {
        Task { await openRoom(engine: room.engine, id: room.id) }
      }
    } else if let mac, let resolved = LocalLinkResolver.resolve(url, against: mac) {
      activeLocalPreview = ActiveLocalPreview(resolved: resolved, caption: caption)
    } else if let scheme = url.scheme?.lowercased(), scheme != "file" {
      openElsewhere(url)
    } else {
      showTransientToast("That link doesn’t lead anywhere from here.")
    }
  }

  /// Something he attached, under the name he gave it.
  func open(_ file: AttachmentItem) {
    Attention.shared.record("open", target: "Attachment", message: file.id)
    let target = file.url ?? "/api/attachments/\(file.id)"
    guard let mac = credentialStore.loadServerURL(), let url = URL(string: target, relativeTo: mac)?.absoluteURL else { return }
    let isPage = LocalLinkResolver.resolve(url, against: mac)?.isWebPreview ?? false
    activeLocalPreview = ActiveLocalPreview(resolved: .init(apiPath: target, serverURL: url, filename: file.name, isWebPreview: isPage))
  }

  private func startBackgroundLoops() {
    livePollTask?.cancel()
    livePollTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(4))
        guard let self, !Task.isCancelled else { break }
        if !self.isOffline && self.isPaired && Self.isInUse {
          await self.refreshSessions(silent: true)
        }
      }
    }

    carTripPollTask?.cancel()
    carTripPollTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(15))
        guard let self, !Task.isCancelled else { break }
        if !self.isOffline && self.isPaired && Self.isInUse {
          await self.refreshCarTrip(silent: true)
        }
      }
    }
  }

  private func scheduleReconnect() {
    guard reconnectTask == nil else { return }
    reconnectTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(4))
      guard let self, !Task.isCancelled else { return }
      self.reconnectTask = nil
      await self.resumeFromBackground(forceReattach: true)
    }
  }

  func cancelStreamsAndPolls() {
    stopStream(resetLastEventId: true)
    livePollTask?.cancel()
    livePollTask = nil
    carTripPollTask?.cancel()
    carTripPollTask = nil
    reconnectTask?.cancel()
    reconnectTask = nil
  }
}

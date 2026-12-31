import SwiftUI
import ThinkCore
import UIKit

typealias Credentials = KeychainStore

enum NavigationRoute: Hashable {
  case room
}

extension KeychainStore {
  var isReady: Bool { loadServerURL() != nil && loadDeviceToken() != nil }
}

/// What only the phone does: pairing, its Lock Screen, leaving and coming back, and what he shares into it.
extension ThinkAppStore {
  static let asleep = "Mac is offline or asleep — reconnecting…"
  static let waiting = "Waiting for your Mac to come online…"
  static let lastFolderKey = "think.ios.lastFolder"
  static let lastSessionKey = "think.ios.lastSession"
  static let localQuotesPrefix = "think.ios.quotes."
  static let pendingDraftsPrefix = "wand.pending."
  private static let lastInRoomKey = "think.ios.lastInRoom"
  static var isInUse: Bool { UIApplication.shared.applicationState == .active }

  static func connection() -> (KeychainStore, ThinkAPIClient) {
    let mine = KeychainStore(accessGroup: ThinkSharedConfig.keychainAccessGroup)
    return (mine, ThinkAPIClient(credentials: mine))
  }

  // MARK: - Pairing

  func handlePaired(serverURL: URL, deviceToken: String) async {
    do {
      try await api.configure(serverURL: serverURL, deviceToken: deviceToken)
      isPaired = true
      LiveActivityManager.shared.requestNotificationsAndRegister()
      await registerPushToken()
      await bootstrap()
    } catch {
      isOffline = true
      offlineMessage = error.localizedDescription
    }
  }

  func signOut() {
    LiveActivityManager.shared.endAllImmediately()
    Task { try? await api.unregisterPushToken() }
    try? credentialStore.clearAll()
    forget()
  }

  func handleUnauthorized() {
    try? credentialStore.deleteDeviceToken()
    forget()
  }

  private func forget() {
    leaveServer()
    navPath = []
    showingTray = false
    showingBook = false
    showComposeSheet = false
  }

  // MARK: - Where he is

  /// iOS may have closed the app while he was in a room.
  var wasInRoom: Bool { UserDefaults.standard.bool(forKey: Self.lastInRoomKey) }

  /// A completed swipe back has the same effect as tapping Desk.
  var navigationPath: Binding<[NavigationRoute]> {
    Binding(get: { self.navPath }, set: { path in
      if path.isEmpty && !self.navPath.isEmpty { self.popToDesk() }
      else { self.navPath = path }
    })
  }

  func enteredRoom(isNew: Bool = false) {
    UserDefaults.standard.set(true, forKey: Self.lastInRoomKey)
    if navPath.last != .room { navPath = [.room] }
  }

  func leftRoom() { popToDesk() }

  func popToDesk() {
    roomVisit = UUID()
    flushDraftImmediately()
    navPath = []
    UserDefaults.standard.set(false, forKey: Self.lastInRoomKey)
    Task { await refreshSessions(silent: true, skipOpenLive: true) }
  }

  func hasStarted() async {
    await consumePendingShareIfAny()
    await registerPushToken()
  }

  func openElsewhere(_ url: URL) {
    UIApplication.shared.open(url) { [weak self] opened in
      if !opened { self?.showTransientToast("Nothing on this iPhone opens that link.") }
    }
  }

  // MARK: - Lock Screen

  func showRun() {
    guard let runId = activeRunId else { return }
    let engine = currentSession?.engine ?? selectedEngineId ?? "antigravity"
    let reply = messages.last { $0.role == .assistant }
    let status = if let words = reply?.statusText, !words.isEmpty { words }
      else if let tool = reply?.tools.last { "Working · \(tool.name)" }
      else if let reply, !reply.thinking.isEmpty, reply.text.isEmpty { "Thinking…" }
      else { "Responding…" }
    LiveActivityManager.shared.startOrUpdate(
      runId: runId,
      sessionId: currentSession?.id ?? "",
      engine: engine,
      engineLabel: shortEngineLabel(engine),
      repoName: folderShortName(for: currentSession?.cwd ?? selectedFolder?.path),
      roomTitle: currentRoomTitle.isEmpty ? "Dereks Wand room" : currentRoomTitle,
      statusText: status,
      queuedCount: queuedItems.count,
      client: api
    )
  }

  func endRun(_ words: String, tells: Bool) {
    LiveActivityManager.shared.finish(statusText: words, postLocalNotificationIfBackgrounded: tells, roomTitle: currentRoomTitle)
    endBackgroundGraceTask()
  }

  // MARK: - Leaving and coming back

  func handleScenePhaseChange(_ phase: ScenePhase) {
    switch phase {
    case .active:
      endBackgroundGraceTask()
      Task { await resumeFromBackground(forceReattach: true) }
    case .background:
      flushDraftImmediately()
      showRun()
      beginBackgroundGraceTaskIfRunning()
    case .inactive:
      flushDraftImmediately()
    @unknown default:
      break
    }
  }

  private func beginBackgroundGraceTaskIfRunning() {
    guard activeRunId != nil else { return }
    endBackgroundGraceTask()
    backgroundTaskID = UIApplication.shared.beginBackgroundTask(withName: "ThinkActiveRunGrace") { [weak self] in
      Task { @MainActor in
        self?.endBackgroundGraceTask()
      }
    }
  }

  private func endBackgroundGraceTask() {
    if backgroundTaskID != .invalid {
      UIApplication.shared.endBackgroundTask(backgroundTaskID)
      backgroundTaskID = .invalid
    }
  }

  func registerAPNsDeviceToken(_ tokenData: Data) {
    pendingAPNsHex = tokenData.map { String(format: "%02x", $0) }.joined()
    guard isPaired else { return }
    Task { await registerPushToken() }
  }

  private func registerPushToken() async {
    guard let pendingAPNsHex else { return }
    #if DEBUG
    let environment = "development"
    #else
    let environment = "production"
    #endif
    try? await api.registerPushToken(deviceToken: pendingAPNsHex, environment: environment)
  }

  // MARK: - Deep Links & Share Sheet Handoff

  func handleIncomingURL(_ url: URL) {
    guard url.scheme?.lowercased() == ThinkSharedConfig.urlScheme else { return }
    let host = url.host?.lowercased() ?? ""
    switch host {
    case "voice":
      Task { await startVoiceRoom() }
    case "desk":
      popToDesk()
    case "share":
      let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
      let qText = comps?.queryItems?.first(where: { $0.name == "text" })?.value
      let qURL = comps?.queryItems?.first(where: { $0.name == "url" })?.value
      let hasPasteboardImg = comps?.queryItems?.first(where: { $0.name == "pb" })?.value == "1"
      Task {
        await consumePendingShareIfAny()
        await consumeDirectURLShare(text: qText, urlString: qURL, checkPasteboardImages: hasPasteboardImg)
      }
    case "room":
      let parts = url.pathComponents.filter { $0 != "/" }
      if parts.count >= 2 {
        Task { await openRoom(engine: parts[0], id: parts[1]) }
      }
    default:
      break
    }
  }

  private func appendSharedText(_ text: String) {
    if composer.rambling.text.isEmpty {
      let current = composer.spell.text
      composer.editSpell(current.isEmpty ? text : current + "\n\n" + text)
    } else {
      composer.rambling.text += "\n\n" + text
    }
    scheduleDraftSync()
  }

  func consumePendingShareIfAny() async {
    guard isPaired, let consumed = SharedShareInbox.consumePayload() else { return }
    let payload = consumed.payload
    let fileURLs = consumed.fileURLs.map(\.1)
    defer { SharedShareInbox.cleanupFiles(fileURLs) }

    if navPath.isEmpty {
      await startFreshRoom(modeOverride: nil)
    }

    var textParts: [String] = []
    if !payload.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      textParts.append(payload.text.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    if let u = payload.urlString, !u.isEmpty {
      textParts.append(u)
    }
    if !textParts.isEmpty {
      let incoming = textParts.joined(separator: "\n")
      appendSharedText(incoming)
    }

    let target = attachmentTarget()
    for (meta, fileURL) in consumed.fileURLs {
      if let data = try? Data(contentsOf: fileURL) {
        await uploadAttachment(data: data, filename: meta.fileName, mimeType: meta.mimeType, to: target)
      }
    }
  }

  func consumeDirectURLShare(text: String?, urlString: String?, checkPasteboardImages: Bool) async {
    guard isPaired else { return }
    let cleanText = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanURL = (urlString ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let pbImages: [UIImage] = checkPasteboardImages ? (UIPasteboard.general.images ?? []) : []
    guard !cleanText.isEmpty || !cleanURL.isEmpty || !pbImages.isEmpty else { return }

    if navPath.isEmpty {
      await startFreshRoom(modeOverride: nil)
    }

    var parts: [String] = []
    if !cleanText.isEmpty { parts.append(cleanText) }
    if !cleanURL.isEmpty { parts.append(cleanURL) }
    if !parts.isEmpty {
      let incoming = parts.joined(separator: "\n")
      appendSharedText(incoming)
    }
    let target = attachmentTarget()
    for (idx, img) in pbImages.prefix(10).enumerated() {
      if let jpeg = img.jpegData(compressionQuality: 0.88) {
        await uploadAttachment(data: jpeg, filename: "shared-photo-\(idx + 1).jpg", mimeType: "image/jpeg", to: target)
      }
    }
  }
}

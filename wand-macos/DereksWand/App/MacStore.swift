import AppKit
import SwiftUI
import ThinkCore
import UniformTypeIdentifiers

typealias Credentials = MacCredentialStore

extension MacCredentialStore {
  /// The Mac it runs on needs no pairing.
  var isReady: Bool { isLoopbackConfigured || (loadServerURL() != nil && loadDeviceToken() != nil) }
}

/// What only the Mac's window does: its Dock, its menus, files from the Finder and the way to PoeticI.
extension ThinkAppStore {
  static let asleep = "The Wand isn’t answering. Trying again…"
  static let waiting = asleep
  static let lastFolderKey = "wand.mac.lastFolder"
  static let lastSessionKey = "wand.mac.lastSession"
  static let pendingDraftsPrefix = "wand.mac.pending."
  static let isInUse = true

  static func connection() -> (MacCredentialStore, ThinkAPIClient) {
    let mine = MacCredentialStore()
    return (mine, ThinkAPIClient(credentials: mine, session: DirectLoopbackSession.makeAPISession()))
  }

  func configureServer(urlString: String, token: String? = nil) async {
    do {
      let normalized = try ThinkServerPolicy.validateAndNormalize(urlString)
      let previous = credentialStore.loadServerURL()
      try await api.configure(serverURL: normalized, deviceToken: token)
      if previous != normalized { leaveServer() }
      isPaired = true
      await bootstrap()
    } catch {
      showTransientToast(error.localizedDescription)
    }
  }

  func resetToLocalMacDaemon() async {
    let previous = credentialStore.loadServerURL()
    try? await api.configure(serverURL: MacCredentialStore.defaultLoopbackURL, deviceToken: nil)
    try? credentialStore.deleteDeviceToken()
    if previous != credentialStore.loadServerURL() { leaveServer() }
    isPaired = true
    await bootstrap()
  }

  func handleUnauthorized() {
    isOffline = true
    offlineMessage = "That Mac doesn’t know this one yet. Pair it, or use the Wand on this Mac."
  }

  // MARK: - Where he is

  var wasInRoom: Bool { true }

  func hasStarted() async {
    MacNotificationManager.shared.requestAuthorizationIfNeeded()
    showRun()
  }

  func enteredRoom(isNew: Bool = false) {
    if isNew { focusComposerTrigger &+= 1 }
  }

  func leftRoom() {}

  func showRun() {
    MacNotificationManager.shared.updateDockBadge(runningCount: allRunningSessions.count)
  }

  func endRun(_ words: String, tells: Bool) {
    if tells { MacNotificationManager.shared.notifyRunFinished(roomTitle: currentRoomTitle, statusText: words) }
    showRun()
  }

  func openElsewhere(_ url: URL) {
    if !NSWorkspace.shared.open(url) { showTransientToast("Nothing on this Mac opens that link.") }
  }

  func jumpToActiveSpellTurn() {
    guard let target = runSpell else { return }
    if let hit = messages.last(where: { $0.role == .user && ($0.castID == target.castID || $0.text.contains(target.words)) }) {
      scrollToMessageID = hit.id
    }
  }

  func insertCharmIntoDraft(_ word: String) {
    let cur = composer.spell.text
    let sep = (cur.isEmpty || cur.last?.isWhitespace == true) ? "" : " "
    composer.editSpell(cur + sep + word)
    scheduleDraftSync()
    showTransientToast("Added “\(word)” to draft")
  }

  func generatePairPhoneQR() async {
    do {
      activePairQR = try await api.createPairQR()
    } catch {
      showTransientToast(error.localizedDescription)
    }
  }

  // MARK: - PoeticI, the Finder and links

  func openPoeticIApp(withText text: String? = nil) {
    Attention.shared.record("open", target: "PoeticI", detail: ["hash": text.map(attentionHash) ?? ""])
    if let text, !text.isEmpty {
      var comps = URLComponents()
      comps.scheme = "poetici"
      comps.host = "draft"
      comps.queryItems = [URLQueryItem(name: "text", value: text)]
      if let url = comps.url, NSWorkspace.shared.urlForApplication(toOpen: url) != nil {
        NSWorkspace.shared.open(url)
        return
      }
    }
    let candidates = [
      URL(fileURLWithPath: "/Applications/PoeticI.app"),
      FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/PoeticI.app"),
    ]
    for appURL in candidates where FileManager.default.fileExists(atPath: appURL.path) {
      NSWorkspace.shared.openApplication(at: appURL, configuration: NSWorkspace.OpenConfiguration(), completionHandler: nil)
      return
    }
    if let webURL = URL(string: "http://127.0.0.1:4788/poetical/") {
      NSWorkspace.shared.open(webURL)
    }
  }

  func revealCurrentFolderInFinder() {
    let path = currentSession?.cwd ?? selectedFolder?.path
    guard let path, !path.isEmpty else { return }
    revealFolderInFinder(path)
  }

  func revealFolderInFinder(_ path: String) {
    if !NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: path) {
      showTransientToast("Finder couldn’t open \((path as NSString).lastPathComponent).")
    }
  }

  func handleIncomingURL(_ url: URL) {
    guard url.scheme?.lowercased() == "think" else { return }
    let host = url.host?.lowercased() ?? ""
    switch host {
    case "voice":
      Task { await startVoiceRoom() }
    case "share":
      let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
      let qText = comps?.queryItems?.first(where: { $0.name == "text" })?.value
      let qURL = comps?.queryItems?.first(where: { $0.name == "url" })?.value
      let parts = [qText, qURL]
        .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }
      guard !parts.isEmpty else { return }
      let incoming = parts.joined(separator: "\n")
      Task {
        if currentSession != nil && isReadOnlyDesktopRoom {
          await startFreshRoom(modeOverride: nil)
        }
        if composer.rambling.text.isEmpty {
          let cur = composer.spell.text
          composer.editSpell(cur.isEmpty ? incoming : cur + "\n\n" + incoming)
        } else {
          composer.rambling = composer.rambling.editing(composer.rambling.text + "\n\n" + incoming)
        }
        scheduleDraftSync()
        focusComposerTrigger &+= 1
        showTransientToast("Received in draft")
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

  // MARK: - Files

  func chooseFilesWithOpenPanel() {
    let panel = NSOpenPanel()
    panel.canChooseFiles = true
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = true
    panel.prompt = "Attach"
    guard panel.runModal() == .OK else { return }
    let target = attachmentTarget()
    Task {
      await uploadLocalFileURLs(panel.urls, to: target)
    }
  }

  func uploadLocalFileURLs(_ urls: [URL], to target: AttachmentTarget) async {
    for url in urls.prefix(10) {
      guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else {
        attachmentError = "Couldn’t read “\(url.lastPathComponent)”."
        continue
      }
      await uploadFile(data, from: url, to: target)
    }
  }

  private func uploadFile(_ data: Data, from url: URL, to target: AttachmentTarget) async {
    let name = url.lastPathComponent.isEmpty ? "file" : url.lastPathComponent
    let type = UTType(filenameExtension: url.pathExtension)
    await uploadAttachment(data: data, filename: name, mimeType: type?.preferredMIMEType ?? "application/octet-stream", to: target)
  }

  func consumePasteboardAttachmentsIfPresent(_ pb: NSPasteboard) -> Bool {
    if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
       !urls.isEmpty {
      let target = attachmentTarget()
      if pb == .general {
        Task { await uploadLocalFileURLs(urls, to: target) }
        return true
      }
      // The screenshot thumbnail can withdraw its temporary file when the drop
      // ends. Take the bytes now, before scheduling any uploads.
      for url in urls.prefix(10) {
        if let data = try? Data(contentsOf: url, options: .mappedIfSafe) {
          Task { await uploadFile(data, from: url, to: target) }
        } else if urls.count != 1 || !attachImage(from: pb) {
          attachmentError = "Couldn’t read “\(url.lastPathComponent)”."
        }
      }
      return true
    }
    // Keep a text selection as text, even if the source also supplies a picture.
    return pb.string(forType: .string) == nil && attachImage(from: pb)
  }

  private func attachImage(from pb: NSPasteboard) -> Bool {
    let image = pb.data(forType: .png) ?? pb.data(forType: .tiff).flatMap {
      NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:])
    }
    guard let image else { return false }
    let target = attachmentTarget()
    let source = pb == .general ? "clipboard" : "image"
    Task {
      await uploadAttachment(data: image, filename: "\(source)-\(Int(Date().timeIntervalSince1970)).png",
                             mimeType: "image/png", to: target)
    }
    return true
  }
}

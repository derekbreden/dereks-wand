import AppKit
import SwiftUI
import ThinkCore

@MainActor
final class DereksWandAppDelegate: NSObject, NSApplicationDelegate {
    weak var store: ThinkAppStore?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = CommandLine.arguments
        if args.contains("--snapshot") {
            NSApp.setActivationPolicy(.accessory)
            DispatchQueue.main.async {
                for win in NSApp.windows {
                    win.orderBack(nil)
                }
            }
            if let idx = args.firstIndex(of: "--snapshot"), idx + 1 < args.count {
                let outPath = args[idx + 1]
                let openFresh = args.contains("--fresh-demo")
                Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .milliseconds(250))
                    var waited = 0
                    while self?.store?.isBootstrapping == true && waited < 80 {
                        try? await Task.sleep(for: .milliseconds(150))
                        waited += 1
                    }
                    if openFresh, let store = self?.store {
                        await store.startFreshRoom()
                        store.composer.editSpell("Make (for) me native desktop apps of PoeticI and Dereks Wand")
                        store.composer.rambling = store.composer.rambling.editing("And put them on my laptop")
                        await store.refreshWand()
                        store.wand.analyze(store.draftFields, api: store.api, force: true)
                        try? await Task.sleep(for: .milliseconds(650))
                    } else {
                        try? await Task.sleep(for: .milliseconds(450))
                    }
                    Self.captureSnapshot(to: outPath)
                    NSApp.terminate(nil)
                }
            }
        }
    }

    static func captureSnapshot(to path: String) {
        guard let window = NSApp.windows.first, let view = window.contentView else { return }
        view.layoutSubtreeIfNeeded()
        let bounds = view.bounds
        guard bounds.width > 10, bounds.height > 10,
              let rep = view.bitmapImageRepForCachingDisplay(in: bounds) else { return }
        view.cacheDisplay(in: bounds, to: rep)
        if let png = rep.representation(using: .png, properties: [:]) {
            try? png.write(to: URL(fileURLWithPath: path), options: .atomic)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationWillTerminate(_ notification: Notification) {
        if !CommandLine.arguments.contains("--snapshot") {
            store?.flushDraftImmediately()
        }
    }
}

@main
enum WandMain {
    @MainActor static func main() {
        _ = WandApplication.shared
        DereksWandMacApp.main()
    }
}

struct DereksWandMacApp: App {
    @NSApplicationDelegateAdaptor(DereksWandAppDelegate.self) private var appDelegate
    @State private var store = ThinkAppStore()
    @State private var deskRequest = 0

    /// A second press finishes the same recording even if its field lost focus.
    private func dictate(rambling: Bool) {
        WandTaps.shared.tap(silent: true)
        let voice = store.voice
        if voice.state != .idle {
            guard voice.state != .finalizing, voice.target.isRambling == rambling else { return }
        }
        let quoteID = voice.state == .idle ? WandEditor.activeField?.quoteID : voice.target.quoteID
        if let quoteID {
            guard let quote = store.stagedQuotes.first(where: { $0.id == quoteID }) else { return }
            store.toggleQuoteVoiceDictation(for: quote, rambling: rambling)
        } else {
            store.toggleMainVoiceDictation(rambling: rambling)
        }
    }

    var body: some Scene {
        WindowGroup("Dereks Wand") {
            MacStudioSplitView(store: store, deskRequest: deskRequest)
                .frame(minWidth: 820, idealWidth: 1180, minHeight: 560, idealHeight: 780)
                .onAppear {
                    appDelegate.store = store
                    WandTaps.shared.voice = store.voice
                    Task { await store.bootstrap() }
                }
                .onOpenURL { url in
                    store.handleIncomingURL(url)
                }
        }
        .defaultSize(width: 1180, height: 780)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button.wand("New Spell") {
                    Task { await store.startFreshRoom() }
                }
                .keyboardShortcut("n", modifiers: [.command])

                Button.wand("Change Starting Folder…") {
                    store.showFolderSheet = true
                }
                .keyboardShortcut("o", modifiers: [.command, .shift])

                Divider()

                Button.wand("Open PoeticI") {
                    store.openPoeticIApp()
                }
                .keyboardShortcut("p", modifiers: [.command, .shift])
            }

            CommandMenu("Wand") {
                Button.wand(store.activeRunId != nil ? "Steer Active Turn" : "Cast Spell") {
                    Task { await store.sendComposer(delivery: "default") }
                }
                .keyboardShortcut(.return, modifiers: [.command])
                .disabled(!store.canSendComposer)

                Button.wand("Queue After Turn") {
                    Task { await store.sendComposer(delivery: "queue") }
                }
                .keyboardShortcut(.return, modifiers: [.command, .shift])
                .disabled(store.activeRunId == nil || !store.canSendComposer)

                Button.wand("Escape Active Spell (`)") {
                    if let target = store.escapableSpell {
                        Task { await store.escapeSpell(target) }
                    }
                }
                .keyboardShortcut("`", modifiers: [.command])
                .disabled(store.escapableSpell == nil || store.escapeBusy)

                Divider()

                Button.wand("Focus Desk") { deskRequest &+= 1 }
                    .keyboardShortcut("1", modifiers: .command)

                Button.wand("My Book…") {
                    store.showingBook = true
                }
                .keyboardShortcut("b", modifiers: [.command])

                Button.wand("Spell Tray…") {
                    store.showingTray = true
                }
                .keyboardShortcut("y", modifiers: [.command, .shift])

                Button.wand("Expand Compose Sheet…") {
                    store.openComposeSheet(focus: WandEditor.activeField)
                }
                .keyboardShortcut("e", modifiers: [.command, .shift])

                Divider()

                Button("Dictate Spell") {
                    dictate(rambling: false)
                }
                .keyboardShortcut("d", modifiers: [.command, .shift])

                Button("Dictate Rambling") {
                    dictate(rambling: true)
                }
                .keyboardShortcut("d", modifiers: [.command, .option])

                Divider()

                Button.wand("Pair Phone & Devices…") {
                    store.showDevicesSheet = true
                }

                Button.wand("Mac & Car Trip Mode…") {
                    store.showCarTripSheet = true
                }
            }
        }

        Settings {
            MacWandConnectionSettingsView(store: store)
        }
    }
}

private struct MacWandConnectionSettingsView: View {
    @Bindable var store: ThinkAppStore
    @State private var urlInput: String = ""
    @State private var tokenInput: String = ""

    var body: some View {
        Form {
            Section("Taps") { TapControls() }
            Section("Private history") { AttentionControls() }
            Section("Dereks Wand Service") {
                TextField("Server URL", text: $urlInput)
                SecureField("Device Token (leave empty on this Mac)", text: $tokenInput)

                HStack {
                    Button.wand("Connect") {
                        Task {
                            await store.configureServer(
                                urlString: urlInput,
                                token: tokenInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : tokenInput
                            )
                        }
                    }
                    .buttonStyle(.borderedProminent)

                    Button.wand("Use Local Mac (127.0.0.1:4788)") {
                        urlInput = MacCredentialStore.defaultLoopbackURL.absoluteString
                        tokenInput = ""
                        Task { await store.resetToLocalMacDaemon() }
                    }
                }

                Text("On this MacBook, http://127.0.0.1:4788 is auto-trusted over loopback with zero pairing required.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .padding(16)
        .frame(width: 480, height: 490)
        .attentionScreen("Private")
        .onAppear {
            urlInput = store.credentialStore.loadServerURL()?.absoluteString ?? MacCredentialStore.defaultLoopbackURL.absoluteString
            tokenInput = store.credentialStore.loadDeviceToken() ?? ""
        }
    }
}

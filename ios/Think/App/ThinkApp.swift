import SwiftUI
import ThinkCore
import UIKit

@MainActor
final class ThinkAppDelegate: NSObject, UIApplicationDelegate {
  weak var store: ThinkAppStore?

  func application(
    _ application: UIApplication,
    didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    store?.registerAPNsDeviceToken(deviceToken)
  }

  func application(
    _ application: UIApplication,
    didFailToRegisterForRemoteNotificationsWithError error: Error
  ) {
    // Expected when running on Simulator or before APNs capability is configured
  }
}

@main
struct ThinkApp: App {
  @UIApplicationDelegateAdaptor(ThinkAppDelegate.self) private var appDelegate
  @Environment(\.scenePhase) private var scenePhase
  @State private var store = ThinkAppStore()

  var body: some Scene {
    WindowGroup {
      Group {
        if store.isPaired {
          NavigationStack(path: store.navigationPath) {
            DeskView(store: store)
              .navigationDestination(for: NavigationRoute.self) { route in
                switch route {
                case .room:
                  RoomView(store: store)
                }
              }
          }
        } else {
          PairingView { serverURL, token in
            Task { await store.handlePaired(serverURL: serverURL, deviceToken: token) }
          }
        }
      }
      .tint(ThinkTheme.teal)
      .modifier(WandAttention(store: store))
      .sheet(isPresented: $store.showingBook) { BookView(store: store).attentionScreen("My Book") }
      .sheet(isPresented: $store.showingTray) { SpellTrayView(store: store).attentionScreen("Spell Tray") }
      .onAppear {
        appDelegate.store = store
        WandTaps.shared.voice = store.voice
        if store.isPaired {
          LiveActivityManager.shared.requestNotificationsAndRegister()
          Task { await store.bootstrap() }
        }
      }
      .onChange(of: scenePhase) { _, nextPhase in
        store.handleScenePhaseChange(nextPhase)
      }
      .onOpenURL { url in
        store.handleIncomingURL(url)
      }
      .onReceive(NotificationCenter.default.publisher(for: .thinkTriggerQuickVoice)) { _ in
        guard store.isPaired else { return }
        Task { await store.startVoiceRoom() }
      }
      .onReceive(NotificationCenter.default.publisher(for: .thinkOpenDesk)) { _ in
        guard store.isPaired else { return }
        store.popToDesk()
      }
      .sheet(isPresented: $store.showRoomSettingsSheet) {
        RoomSettingsSheet(store: store).attentionScreen("Room settings")
      }
      .sheet(isPresented: $store.showComposeSheet) {
        ComposeSheetView(store: store).attentionScreen("Compose")
      }
      .sheet(item: $store.renameTarget) { target in
        RenameRoomSheet(target: target, store: store).attentionScreen("Rename room")
      }
      .sheet(isPresented: $store.showFolderSheet) {
        FolderPickerSheet(store: store).attentionScreen("Starting folder")
      }
      .sheet(isPresented: $store.showArchivedSheet) {
        ArchivedRoomsSheet(store: store).attentionScreen("Archive")
      }
      .sheet(isPresented: $store.showCarTripSheet) {
        CarTripSheet(store: store).attentionScreen("Car trip")
      }
      .sheet(isPresented: $store.showDevicesSheet) {
        DevicesSheet(store: store).attentionScreen("Devices")
      }
      .sheet(isPresented: $store.showStopConfirmSheet) {
        StopConfirmSheet {
          Task { await store.confirmStopActiveRun() }
        }
      }
      .sheet(item: $store.activeLocalPreview) { preview in
        LocalPreviewSheet(store: store, preview: preview).attentionScreen("Preview")
      }
      .fullScreenCover(
        isPresented: Binding(
          get: { store.fullScreenImage != nil },
          set: { if !$0 { store.fullScreenImage = nil } }
        )
      ) {
        if let img = store.fullScreenImage {
          FullScreenImageViewer(image: img).attentionScreen("Image")
        }
      }
    }
  }
}

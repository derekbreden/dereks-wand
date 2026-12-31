import QuickLook
import SwiftUI
import ThinkCore
import UIKit

/// Something on the Mac, opened over the room. A page keeps its own title, and words selected on
/// it can be quoted into the room he came from.
struct LocalPreviewSheet: View {
  let store: ThinkAppStore
  let preview: ActiveLocalPreview
  @Environment(\.dismiss) private var dismiss
  @State private var page = OpenPage()
  @State private var file: URL?
  @State private var trouble: String?
  @State private var showsPage: Bool
  @State private var isPreparingShare = false
  @State private var shared: SharedFile?

  init(store: ThinkAppStore, preview: ActiveLocalPreview) {
    self.store = store
    self.preview = preview
    _showsPage = State(initialValue: preview.resolved.isWebPreview)
  }

  var body: some View {
    VStack(spacing: 0) {
      bar
      Divider().overlay(ThinkTheme.border)
      ZStack {
        ThinkTheme.surface
        if let trouble = page.trouble ?? trouble {
          VStack(spacing: 10) {
            Text(trouble)
              .foregroundStyle(ThinkTheme.ink)
              .multilineTextAlignment(.center)
            Button.wand("Try again") {
              self.trouble = nil
              page.tryAgain()
            }
            .buttonStyle(.bordered)
            .foregroundStyle(ThinkTheme.teal)
          }
          .font(.subheadline)
          .padding(32)
        } else if showsPage {
          PageView(url: preview.resolved.serverURL, caption: preview.caption, page: page, store: store, leave: { dismiss() })
            .id(page.tries)
          if !page.hasArrived { opening }
        } else if let file {
          QuickLookFilePreview(fileURL: file)
        } else {
          opening.task { await fetch() }
        }
      }
      .ignoresSafeArea(edges: .bottom)
    }
    .background(ThinkTheme.surface.ignoresSafeArea())
    .sheet(item: $shared) { ActivityShareSheet(items: [$0.url]).ignoresSafeArea() }
    .onDisappear {
      if let file { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    }
  }

  private var opening: some View {
    HStack(spacing: 8) {
      PulsingLiveDot(color: ThinkTheme.live, size: 7)
      Text("Opening…").font(.subheadline).foregroundStyle(ThinkTheme.inkSecondary)
    }
  }

  /// A bar of its own, so nothing on the page is ever under it.
  private var bar: some View {
    HStack(spacing: 4) {
      if page.canGoBack {
        Button.wand { page.goBack() } label: {
          Image(systemName: "chevron.left").frame(width: 40, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Back")
      }
      Button.wand {
        Task { await share() }
      } label: {
        Image(systemName: "square.and.arrow.up")
          .opacity(isPreparingShare ? 0.35 : 1)
          .frame(width: 40, height: 44)
          .contentShape(Rectangle())
      }
      .disabled(isPreparingShare)
      .accessibilityLabel("Share or save")

      Text(showsPage && !page.title.isEmpty ? page.title : preview.name)
        .font(.system(size: 14.5, weight: .semibold))
        .foregroundStyle(ThinkTheme.ink)
        .lineLimit(2)
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .modifier(BriefNote(words: store.toastMessage))

      Button.wand("Done") { dismiss() }
        .fontWeight(.semibold)
        .frame(minWidth: 56, minHeight: 44)
    }
    .font(.system(size: 16.5))
    .buttonStyle(.plain)
    .foregroundStyle(ThinkTheme.teal)
    .padding(.horizontal, 10)
    .padding(.top, 10)
    .padding(.bottom, 4)
    .background(ThinkTheme.surface)
  }

  /// Kept in a folder of its own, so it saves under its real name.
  private func download() async throws -> URL {
    if let file { return file }
    let data = try await store.file(preview.resolved.apiPath)
    let name = preview.resolved.filename.replacingOccurrences(of: "/", with: "_").trimmingCharacters(in: .whitespacesAndNewlines)
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("think-ql-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let url = folder.appendingPathComponent(name.isEmpty ? "file" : name)
    try data.write(to: url, options: .atomic)
    file = url
    return url
  }

  private func fetch() async {
    do {
      let url = try await download()
      // The Mac has a page of its own to say what a phone can't show.
      if !QLPreviewController.canPreview(url as NSURL) { showsPage = true }
    } catch {
      trouble = error.localizedDescription
    }
  }

  private func share() async {
    isPreparingShare = true
    defer { isPreparingShare = false }
    do { shared = SharedFile(url: try await download()) }
    catch { store.showTransientToast(error.localizedDescription) }
  }
}

private struct SharedFile: Identifiable {
  let id = UUID()
  let url: URL
}

private struct ActivityShareSheet: UIViewControllerRepresentable {
  let items: [Any]

  func makeUIViewController(context: Context) -> UIActivityViewController {
    UIActivityViewController(activityItems: items, applicationActivities: nil)
  }

  func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

private struct QuickLookFilePreview: UIViewControllerRepresentable {
  let fileURL: URL

  func makeCoordinator() -> Coordinator { Coordinator(fileURL: fileURL) }

  func makeUIViewController(context: Context) -> QLPreviewController {
    let ctrl = QLPreviewController()
    ctrl.dataSource = context.coordinator
    return ctrl
  }

  func updateUIViewController(_ uiViewController: QLPreviewController, context: Context) {}

  final class Coordinator: NSObject, QLPreviewControllerDataSource {
    let fileURL: URL
    init(fileURL: URL) { self.fileURL = fileURL }
    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
      fileURL as NSURL
    }
  }
}

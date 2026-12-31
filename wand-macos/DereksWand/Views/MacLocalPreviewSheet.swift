import AppKit
import QuickLookUI
import SwiftUI
import ThinkCore

/// Something on the Mac, opened over the room. A page keeps its own title, and words selected on
/// it can be quoted into the room he came from.
struct LocalPreviewSheet: View {
  let store: ThinkAppStore
  let preview: ActiveLocalPreview
  @Environment(\.dismiss) private var dismiss
  @State private var page = OpenPage()
  @State private var file: URL?
  @State private var trouble: String?

  var body: some View {
    VStack(spacing: 0) {
      bar
      Divider().overlay(ThinkTheme.border)
      ZStack {
        ThinkTheme.surface
        if let trouble = page.trouble ?? trouble {
          VStack(spacing: 10) {
            Text(trouble).foregroundStyle(ThinkTheme.ink).multilineTextAlignment(.center)
            Button.wand("Try again") {
              self.trouble = nil
              page.tryAgain()
            }
          }
          .padding(32)
        } else if preview.resolved.isWebPreview {
          PageView(url: preview.resolved.serverURL, caption: preview.caption, page: page, store: store, leave: { dismiss() })
            .id(page.tries)
          if !page.hasArrived { opening }
        } else if let file = onThisMac ?? file {
          QuickLook(file: file)
        } else {
          opening.task { await fetch() }
        }
      }
    }
    .frame(minWidth: 780, idealWidth: 940, minHeight: 540, idealHeight: 720)
    .background(ThinkTheme.surface)
    .onDisappear { if let file { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) } }
  }

  private var opening: some View {
    HStack(spacing: 8) {
      PulsingLiveDot(color: ThinkTheme.live, size: 7)
      Text("Opening…").font(.subheadline).foregroundStyle(ThinkTheme.inkSecondary)
    }
  }

  private var bar: some View {
    HStack(spacing: 10) {
      if page.canGoBack {
        Button.wand { page.goBack() } label: { Image(systemName: "chevron.left") }
          .accessibilityLabel("Back")
      }
      Text(preview.resolved.isWebPreview && !page.title.isEmpty ? page.title : preview.name)
        .font(.headline)
        .foregroundStyle(ThinkTheme.ink)
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(BriefNote(words: store.toastMessage, alignment: .leading))
      if let onThisMac {
        Button.wand("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([onThisMac]) }
      }
      if preview.resolved.isWebPreview {
        Button.wand("Open in browser") { NSWorkspace.shared.open(page.web?.url ?? preview.resolved.serverURL) }
      }
      Button.wand("Done") { dismiss() }.keyboardShortcut(.cancelAction)
    }
    .padding(.horizontal, 18)
    .padding(.vertical, 12)
  }

  /// The file itself, when its Mac is this one.
  private var onThisMac: URL? {
    guard store.credentialStore.isLoopbackConfigured else { return nil }
    let path = preview.resolved.apiPath.removingPercentEncoding ?? preview.resolved.apiPath
    let homes = ["dev": "Developer", "brain": ".gemini/antigravity/brain", "brain-cli": ".gemini/antigravity-cli/brain",
                 "codex": ".codex/visualizations"]
    for (name, folder) in homes where path.hasPrefix("/api/local/\(name)/") {
      let file = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(folder)
        .appendingPathComponent(String(path.dropFirst("/api/local/\(name)/".count)))
      if FileManager.default.fileExists(atPath: file.path) { return file }
    }
    return nil
  }

  private func fetch() async {
    do {
      let data = try await store.file(preview.resolved.apiPath)
      let name = preview.resolved.filename.replacingOccurrences(of: "/", with: "_").trimmingCharacters(in: .whitespacesAndNewlines)
      let folder = FileManager.default.temporaryDirectory.appendingPathComponent("wand-ql-\(UUID().uuidString)", isDirectory: true)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let url = folder.appendingPathComponent(name.isEmpty ? "file" : name)
      try data.write(to: url, options: .atomic)
      file = url
    } catch {
      trouble = error.localizedDescription
    }
  }
}

private struct QuickLook: NSViewRepresentable {
  let file: URL

  func makeNSView(context: Context) -> QLPreviewView {
    let view: QLPreviewView = QLPreviewView(frame: .zero)
    view.autostarts = true
    view.previewItem = file as NSURL
    return view
  }

  func updateNSView(_ view: QLPreviewView, context: Context) {}
}

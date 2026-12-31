import SwiftUI
import UIKit
import UniformTypeIdentifiers

@objc(ShareViewController)
final class ShareViewController: UIViewController {
  private var didProcess = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor.systemBackground.withAlphaComponent(0.95)
    let stack = UIStackView()
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 12
    stack.translatesAutoresizingMaskIntoConstraints = false

    let spinner = UIActivityIndicatorView(style: .medium)
    spinner.startAnimating()
    let label = UILabel()
    label.text = "Sending to Dereks Wand…"
    label.font = .systemFont(ofSize: 15, weight: .semibold)
    label.textColor = .label

    stack.addArrangedSubview(spinner)
    stack.addArrangedSubview(label)
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
    ])
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard !didProcess else { return }
    didProcess = true
    Task { await extractAndOpenHostApp() }
  }

  private func extractAndOpenHostApp() async {
    let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
    var textParts: [String] = []
    var firstURL: String?
    var stagedFiles: [PendingShareFile] = []
    var fallbackImages: [UIImage] = []

    for item in items {
      let providers = item.attachments ?? []
      for provider in providers {
        if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
          if let (data, name, mime) = await loadImageOrFile(provider: provider, type: .image, defaultExt: "jpg", defaultMime: "image/jpeg") {
            if let staged = SharedShareInbox.stageFile(data: data, fileName: name, mimeType: mime) {
              stagedFiles.append(staged)
            } else if let img = UIImage(data: data) {
              fallbackImages.append(img)
            }
            continue
          }
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
          if let (data, name, mime) = await loadImageOrFile(provider: provider, type: .pdf, defaultExt: "pdf", defaultMime: "application/pdf"),
             let staged = SharedShareInbox.stageFile(data: data, fileName: name, mimeType: mime) {
            stagedFiles.append(staged)
            continue
          }
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
          if let (data, name, mime) = await loadImageOrFile(provider: provider, type: .fileURL, defaultExt: "bin", defaultMime: "application/octet-stream"),
             let staged = SharedShareInbox.stageFile(data: data, fileName: name, mimeType: mime) {
            stagedFiles.append(staged)
            continue
          }
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
          if let url = await loadURL(provider: provider), !url.isFileURL {
            if firstURL == nil { firstURL = url.absoluteString }
            continue
          }
        }
        if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
          if let str = await loadText(provider: provider), !str.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            textParts.append(str.trimmingCharacters(in: .whitespacesAndNewlines))
          }
        }
      }
    }

    let combinedText = textParts.joined(separator: "\n\n")
    let payload = PendingSharePayload(text: combinedText, urlString: firstURL, files: stagedFiles)
    let wroteAppGroup = SharedShareInbox.writePayload(payload)

    var comps = URLComponents()
    comps.scheme = ThinkSharedConfig.urlScheme
    comps.host = "share"
    var qItems: [URLQueryItem] = []
    if !wroteAppGroup {
      if !combinedText.isEmpty {
        qItems.append(URLQueryItem(name: "text", value: String(combinedText.prefix(4000))))
      }
      if let firstURL, !firstURL.isEmpty {
        qItems.append(URLQueryItem(name: "url", value: firstURL))
      }
      if !fallbackImages.isEmpty {
        let pbItems: [[String: Any]] = fallbackImages.compactMap { img in
          guard let jpeg = img.jpegData(compressionQuality: 0.88) else { return nil }
          return [UTType.jpeg.identifier: jpeg]
        }
        if !pbItems.isEmpty {
          UIPasteboard.general.setItems(pbItems, options: [
            .localOnly: true,
            .expirationDate: Date().addingTimeInterval(60),
          ])
          qItems.append(URLQueryItem(name: "pb", value: "1"))
        }
      }
    }
    if !qItems.isEmpty { comps.queryItems = qItems }

    if let url = comps.url {
      openHostAppURL(url)
    }

    try? await Task.sleep(for: .milliseconds(250))
    extensionContext?.completeRequest(returningItems: nil)
  }

  private func openHostAppURL(_ url: URL) {
    var responder: UIResponder? = self
    while let current = responder {
      if let app = current as? UIApplication {
        app.open(url, options: [:], completionHandler: nil)
        return
      }
      responder = current.next
    }
  }

  private func loadText(provider: NSItemProvider) async -> String? {
    guard let item = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) else {
      return nil
    }
    if let str = item as? String { return str }
    if let data = item as? Data, let str = String(data: data, encoding: .utf8) { return str }
    return nil
  }

  private func loadURL(provider: NSItemProvider) async -> URL? {
    guard let item = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) else {
      return nil
    }
    if let url = item as? URL { return url }
    if let str = item as? String, let url = URL(string: str) { return url }
    return nil
  }

  private func loadImageOrFile(
    provider: NSItemProvider,
    type: UTType,
    defaultExt: String,
    defaultMime: String
  ) async -> (Data, String, String)? {
    guard let item = try? await provider.loadItem(forTypeIdentifier: type.identifier, options: nil) else {
      return nil
    }
    if let url = item as? URL {
      let accessing = url.startAccessingSecurityScopedResource()
      defer { if accessing { url.stopAccessingSecurityScopedResource() } }
      if let data = try? Data(contentsOf: url) {
        let name = url.lastPathComponent.isEmpty ? "shared.\(defaultExt)" : url.lastPathComponent
        let ut = UTType(filenameExtension: url.pathExtension)
        let mime = ut?.preferredMIMEType ?? defaultMime
        return (data, name, mime)
      }
    }
    if let image = item as? UIImage, let jpeg = image.jpegData(compressionQuality: 0.88) {
      return (jpeg, "shared-photo.jpg", "image/jpeg")
    }
    if let data = item as? Data {
      return (data, "shared.\(defaultExt)", defaultMime)
    }
    return nil
  }
}

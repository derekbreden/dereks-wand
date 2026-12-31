import SwiftUI
import ThinkCore
import UIKit
import UniformTypeIdentifiers

struct CameraCapturePicker: UIViewControllerRepresentable {
  let onImageCaptured: (Data, String) -> Void
  @Environment(\.dismiss) private var dismiss

  func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

  func makeUIViewController(context: Context) -> UIImagePickerController {
    let picker = UIImagePickerController()
    picker.sourceType = UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photoLibrary
    picker.delegate = context.coordinator
    return picker
  }

  func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

  final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    let parent: CameraCapturePicker
    init(parent: CameraCapturePicker) { self.parent = parent }

    func imagePickerController(
      _ picker: UIImagePickerController,
      didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) {
      if let img = info[.originalImage] as? UIImage, let data = img.jpegData(compressionQuality: 0.88) {
        parent.onImageCaptured(data, "photo-\(Int(Date().timeIntervalSince1970)).jpg")
      }
      parent.dismiss()
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
      parent.dismiss()
    }
  }
}

struct DocumentFilePicker: UIViewControllerRepresentable {
  let onFilesPicked: ([(Data, String, String)]) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(onFilesPicked: onFilesPicked) }

  func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
    picker.allowsMultipleSelection = true
    picker.delegate = context.coordinator
    return picker
  }

  func updateUIViewController(_ uiViewController: UIDocumentPickerViewController, context: Context) {}

  final class Coordinator: NSObject, UIDocumentPickerDelegate {
    let onFilesPicked: ([(Data, String, String)]) -> Void
    init(onFilesPicked: @escaping ([(Data, String, String)]) -> Void) { self.onFilesPicked = onFilesPicked }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
      var out: [(Data, String, String)] = []
      for url in urls.prefix(10) {
        let accessing = url.startAccessingSecurityScopedResource()
        defer { if accessing { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else { continue }
        let name = url.lastPathComponent.isEmpty ? "file" : url.lastPathComponent
        let ut = UTType(filenameExtension: url.pathExtension)
        let mime = ut?.preferredMIMEType ?? "application/octet-stream"
        out.append((data, name, mime))
      }
      if !out.isEmpty { onFilesPicked(out) }
    }
  }
}

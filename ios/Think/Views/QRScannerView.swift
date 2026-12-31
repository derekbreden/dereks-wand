@preconcurrency import AVFoundation
import SwiftUI
import UIKit

struct QRScannerSheet: View {
  let onCodeScanned: (String) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var cameraError: String?

  var body: some View {
    NavigationStack {
      ZStack {
        Color.black.ignoresSafeArea()
        if let cameraError {
          VStack(spacing: 12) {
            Image(systemName: "camera.fill")
              .font(.system(size: 34))
              .foregroundStyle(.white.opacity(0.6))
            Text(cameraError)
              .font(.callout)
              .foregroundStyle(.white)
              .multilineTextAlignment(.center)
              .padding(.horizontal, 28)
          }
        } else {
          QRScannerCameraView(
            onCodeScanned: { code in
              ThinkHaptics.success()
              onCodeScanned(code)
              dismiss()
            },
            onError: { err in
              cameraError = err
            }
          )
          .ignoresSafeArea()

          // Subtle finder reticle
          RoundedRectangle(cornerRadius: 24, style: .continuous)
            .stroke(Color.white.opacity(0.85), lineWidth: 2.5)
            .frame(width: 240, height: 240)
            .shadow(color: .black.opacity(0.4), radius: 12)

          VStack {
            Spacer()
            Text("Point at the QR code in Dereks Wand → Pair Phone on your Mac")
              .font(.subheadline.weight(.medium))
              .foregroundStyle(.white)
              .padding(.horizontal, 18)
              .padding(.vertical, 10)
              .background(.ultraThinMaterial, in: Capsule())
              .padding(.bottom, 36)
          }
        }
      }
      .navigationTitle("Scan Pairing QR")
      .navigationBarTitleDisplayMode(.inline)
      .toolbarColorScheme(.dark, for: .navigationBar)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button.wand("Cancel") { dismiss() }
            .foregroundStyle(.white)
        }
      }
    }
  }
}

private struct QRScannerCameraView: UIViewControllerRepresentable {
  let onCodeScanned: (String) -> Void
  let onError: (String) -> Void

  func makeUIViewController(context: Context) -> ScannerVC {
    let vc = ScannerVC()
    vc.onCodeScanned = onCodeScanned
    vc.onError = onError
    return vc
  }

  func updateUIViewController(_ uiViewController: ScannerVC, context: Context) {}

  final class ScannerVC: UIViewController, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
    var onCodeScanned: ((String) -> Void)?
    var onError: ((String) -> Void)?

    private let session = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var didEmit = false

    override func viewDidLoad() {
      super.viewDidLoad()
      view.backgroundColor = .black

      switch AVCaptureDevice.authorizationStatus(for: .video) {
      case .authorized:
        configureSession()
      case .notDetermined:
        Task { @MainActor [weak self] in
          let granted = await AVCaptureDevice.requestAccess(for: .video)
          if granted {
            self?.configureSession()
          } else {
            self?.onError?("Camera permission is turned off. Enable it in Settings or paste the pairing link instead.")
          }
        }
      default:
        onError?("Camera permission is turned off. Enable it in Settings or paste the pairing link instead.")
      }
    }

    private func configureSession() {
      guard let device = AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device),
            session.canAddInput(input) else {
        onError?("Camera is unavailable on this device. Paste the pairing link instead.")
        return
      }
      session.addInput(input)

      let output = AVCaptureMetadataOutput()
      guard session.canAddOutput(output) else { return }
      session.addOutput(output)
      output.setMetadataObjectsDelegate(self, queue: .main)
      output.metadataObjectTypes = [.qr]

      let preview = AVCaptureVideoPreviewLayer(session: session)
      preview.videoGravity = .resizeAspectFill
      preview.frame = view.bounds
      view.layer.addSublayer(preview)
      previewLayer = preview

      let capSession = session
      DispatchQueue.global(qos: .userInitiated).async {
        capSession.startRunning()
      }
    }

    override func viewDidLayoutSubviews() {
      super.viewDidLayoutSubviews()
      previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
      super.viewWillDisappear(animated)
      let capSession = session
      DispatchQueue.global(qos: .userInitiated).async {
        if capSession.isRunning { capSession.stopRunning() }
      }
    }

    func metadataOutput(
      _ output: AVCaptureMetadataOutput,
      didOutput metadataObjects: [AVMetadataObject],
      from connection: AVCaptureConnection
    ) {
      guard !didEmit,
            let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
            let value = obj.stringValue,
            !value.isEmpty else {
        return
      }
      didEmit = true
      let capSession = session
      DispatchQueue.global(qos: .userInitiated).async {
        capSession.stopRunning()
      }
      onCodeScanned?(value)
    }
  }
}

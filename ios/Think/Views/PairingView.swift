import SwiftUI
import ThinkCore

struct PairingView: View {
  let onPairSuccess: (URL, String) -> Void
  @State private var showScanner = false
  @State private var manualLink = ""
  @State private var showManualEntry = false
  @State private var isPairing = false
  @State private var errorMessage: String?

  var body: some View {
    ZStack {
      ThinkTheme.canvas.ignoresSafeArea()
      ScrollView {
        VStack(spacing: 24) {
          Spacer(minLength: 48)

          Image("WandMark").resizable().aspectRatio(contentMode: .fit)
            .frame(width: 84, height: 84)
            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            .shadow(color: .black.opacity(0.14), radius: 12, y: 6)

          VStack(spacing: 8) {
            Text("Dereks Wand")
              .font(.title2.weight(.bold))
              .foregroundStyle(ThinkTheme.ink)
            Text("Open Dereks Wand on your Mac, tap Pair Phone, and scan the one-time QR code to connect securely.")
              .font(.subheadline)
              .foregroundStyle(ThinkTheme.inkSecondary)
              .multilineTextAlignment(.center)
              .padding(.horizontal, 24)
          }

          VStack(spacing: 12) {
            Button.wand {
              showScanner = true
            } label: {
              HStack(spacing: 10) {
                Image(systemName: "qrcode.viewfinder")
                  .font(.system(size: 18, weight: .semibold))
                Text(isPairing ? "Pairing…" : "Scan Pairing QR Code")
                  .font(.body.weight(.semibold))
              }
              .frame(maxWidth: .infinity)
              .frame(height: 52)
              .background(ThinkTheme.ink, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
              .foregroundStyle(ThinkTheme.surface)
            }
            .disabled(isPairing)

            Button.wand {
              if let clip = UIPasteboard.general.string, !clip.isEmpty {
                manualLink = clip
                Task { await redeem(rawInput: clip) }
              } else {
                showManualEntry.toggle()
              }
            } label: {
              HStack(spacing: 8) {
                Image(systemName: "doc.on.clipboard")
                Text("Paste Pairing Link")
                  .font(.subheadline.weight(.semibold))
              }
              .frame(maxWidth: .infinity)
              .frame(height: 46)
              .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
              .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .stroke(ThinkTheme.border, lineWidth: 1)
              )
              .foregroundStyle(ThinkTheme.ink)
            }
            .disabled(isPairing)
          }
          .padding(.horizontal, 24)

          if showManualEntry {
            VStack(spacing: 10) {
              TextField("https://wand.example.com/pair#...", text: $manualLink)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .font(.footnote.monospaced())
                .padding(12)
                .background(ThinkTheme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                  RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(ThinkTheme.border, lineWidth: 1)
                )

              Button.wand("Connect") {
                Task { await redeem(rawInput: manualLink) }
              }
              .buttonStyle(.borderedProminent)
              .disabled(manualLink.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isPairing)
            }
            .padding(.horizontal, 24)
          }

          if let errorMessage {
            Text(errorMessage)
              .font(.footnote.weight(.medium))
              .foregroundStyle(ThinkTheme.danger)
              .multilineTextAlignment(.center)
              .padding(.horizontal, 24)
          }

          Spacer(minLength: 40)
        }
      }
    }
    .sheet(isPresented: $showScanner) {
      QRScannerSheet { scanned in
        Task { await redeem(rawInput: scanned) }
      }
    }
  }

  private func redeem(rawInput: String) async {
    errorMessage = nil
    guard let parsed = QuoteComposerFormatter.extractPairToken(from: rawInput) else {
      errorMessage = "That doesn't look like a valid pairing QR link. Generate a fresh QR on your Mac and try again."
      return
    }
    guard let serverURL = parsed.serverURL else {
      errorMessage = "Paste the full link from Pair Phone so the app can reach your Mac."
      return
    }
    guard ThinkServerPolicy.isAllowed(serverURL) else {
      errorMessage = "Server URL must use HTTPS (or local Mac address)."
      return
    }

    isPairing = true
    defer { isPairing = false }

    do {
      let client = ThinkAPIClient(serverURL: serverURL, deviceToken: nil)
      let deviceName = UIDevice.current.name
      let res = try await client.redeemPairToken(serverURL: serverURL, token: parsed.token, deviceName: deviceName)
      guard res.ok, let token = res.deviceToken, !token.isEmpty else {
        errorMessage = res.error ?? "Pairing failed. Generate a fresh QR code on your Mac."
        return
      }
      ThinkHaptics.success()
      onPairSuccess(serverURL, token)
    } catch {
      errorMessage = error.localizedDescription
    }
  }
}

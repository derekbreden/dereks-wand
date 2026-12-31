@preconcurrency import AVFoundation
import Foundation
import Observation
import ThinkCore

enum VoiceEngineState: Equatable {
    case idle
    case connecting
    case recording
    case finalizing
}

@MainActor
@Observable
final class VoiceEngine {
    var state: VoiceEngineState = .idle
    var target: VoiceDictationTarget = .writing(.spell)
    var audioLevel: Double = 0
    var errorMessage: String?
    private(set) var audioClipId: String?
    private var captureID = UUID()

    private var audioEngine: AVAudioEngine?
    private var wsTask: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var fallbackRecorder: AVAudioRecorder?
    private var fallbackFileURL: URL?

    private var accumulatedTranscript = ""
    private var onPartial: ((String) -> Void)?
    private var onFinal: ((String) -> Void)?
    private var finalWaiters: [CheckedContinuation<Void, Never>] = []
    private var currentClient: ThinkAPIClient?

    private let wsSession: URLSession = DirectLoopbackSession.makeAPISession()

    func start(
        target: VoiceDictationTarget = .writing(.spell),
        client: ThinkAPIClient,
        serverURL: URL,
        token: String?,
        onPartial: @escaping (String) -> Void,
        onFinal: @escaping (String) -> Void
    ) {
        guard state == .idle else { return }
        captureID = UUID()
        let request = captureID
        audioClipId = nil
        self.target = target
        self.currentClient = client
        self.onPartial = onPartial
        self.onFinal = onFinal
        self.accumulatedTranscript = ""
        self.errorMessage = nil
        self.state = .connecting

        Task {
            let granted = await AVAudioApplication.requestRecordPermission()
            guard request == captureID, state == .connecting else { return }
            guard granted else {
                self.errorMessage = "Microphone permission is turned off in System Settings → Privacy & Security → Microphone."
                self.state = .idle
                resumeWaiters()
                return
            }
            do {
                try startRealtimeWebSocketStream(serverURL: serverURL, token: token)
            } catch {
                do {
                    try startHttpFallbackRecording()
                } catch let fallbackErr {
                    self.errorMessage = fallbackErr.localizedDescription
                    self.state = .idle
                    resumeWaiters()
                }
            }
        }
    }

    private func finishInterruptedDictation() {
        errorMessage = "Dictation interrupted. Check draft."
        teardownSocket()
        finishIdle(withFinal: accumulatedTranscript)
    }

    func stop() {
        guard state == .recording || state == .connecting else { return }
        state = .finalizing
        audioLevel = 0

        if let recorder = fallbackRecorder, let fileURL = fallbackFileURL {
            recorder.stop()
            fallbackRecorder = nil
            Task { await transcribeFallbackFile(fileURL) }
            return
        }

        stopAudioCapture()
        guard let ws = wsTask else {
            finishInterruptedDictation()
            return
        }

        Task {
            try? await ws.send(.string(#"{"type":"commit"}"#))
            try? await Task.sleep(for: .seconds(32))
            if self.wsTask === ws, self.state == .finalizing {
                self.finishInterruptedDictation()
            }
        }
    }

    /// Commits any in-progress dictation and waits for final transcript delivery before casting.
    func stopAndAwaitFinal() async {
        guard state != .idle else { return }
        if state == .recording || state == .connecting {
            stop()
        }
        guard state != .idle else { return }
        await withCheckedContinuation { cont in
            finalWaiters.append(cont)
        }
    }

    func cancel() {
        captureID = UUID()
        onPartial = nil
        onFinal = nil
        stopAudioCapture()
        if let recorder = fallbackRecorder {
            recorder.stop()
            fallbackRecorder = nil
        }
        if let fileURL = fallbackFileURL {
            try? FileManager.default.removeItem(at: fileURL)
            fallbackFileURL = nil
        }
        if let ws = wsTask {
            Task { try? await ws.send(.string(#"{"type":"cancel"}"#)) }
        }
        teardownSocket()
        audioLevel = 0
        accumulatedTranscript = ""
        state = .idle
        resumeWaiters()
    }

    private func startRealtimeWebSocketStream(serverURL: URL, token: String?) throws {
        guard var comps = URLComponents(url: serverURL, resolvingAgainstBaseURL: false) else {
            throw URLError(.badURL)
        }
        comps.scheme = (serverURL.scheme?.lowercased() == "https") ? "wss" : "ws"
        comps.path = "/api/voice/stream"
        guard let wsURL = comps.url else { throw URLError(.badURL) }

        var req = URLRequest(url: wsURL)
        if let token, !token.isEmpty {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        req.setValue(ThinkServerPolicy.originHeaderValue(for: serverURL), forHTTPHeaderField: "Origin")

        let ws = wsSession.webSocketTask(with: req)
        self.wsTask = ws
        ws.resume()

        let engine = AVAudioEngine()
        let input = engine.inputNode
        let inputFormat = input.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
            throw NSError(domain: "ThinkVoice", code: 1, userInfo: [NSLocalizedDescriptionKey: "No audio input available"])
        }

        guard let targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 24_000,
            channels: 1,
            interleaved: true
        ), let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
            throw NSError(domain: "ThinkVoice", code: 2, userInfo: [NSLocalizedDescriptionKey: "Unable to initialize 24kHz audio converter"])
        }

        VoiceAudioTapBridge.installTap(
            on: input,
            inputFormat: inputFormat,
            targetFormat: targetFormat,
            converter: converter,
            webSocket: ws,
            onLevel: Self.makeLevelCallback(for: self)
        )

        engine.prepare()
        try engine.start()
        self.audioEngine = engine
        self.state = .recording

        receiveTask = Task { [weak self, weak ws] in
            guard let ws else { return }
            while !Task.isCancelled {
                do {
                    let message = try await ws.receive()
                    guard let self, ws === self.wsTask else { return }
                    let text: String?
                    switch message {
                    case .string(let s): text = s
                    case .data(let d): text = String(data: d, encoding: .utf8)
                    @unknown default: text = nil
                    }
                    if let text {
                        self.handleServerMessage(text)
                    }
                } catch {
                    await MainActor.run { [weak self] in
                        guard let self, ws === self.wsTask else { return }
                        if self.state == .finalizing {
                            self.finishInterruptedDictation()
                        } else if self.state == .recording || self.state == .connecting {
                            self.stopAudioCapture()
                            self.teardownSocket()
                            self.errorMessage = "Voice connection interrupted."
                            self.state = .idle
                            self.resumeWaiters()
                        }
                    }
                    return
                }
            }
        }
    }

    private func handleServerMessage(_ raw: String) {
        guard let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = obj["type"] as? String else {
            return
        }
        switch type {
        case "ready":
            if state == .connecting { state = .recording }
        case "delta":
            if let delta = obj["delta"] as? String, !delta.isEmpty {
                accumulatedTranscript += delta
                onPartial?(accumulatedTranscript)
            }
        case "completed":
            audioClipId = obj["audioClipId"] as? String ?? audioClipId
            let finalText = (obj["transcript"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let resolved = (finalText?.isEmpty == false ? finalText! : accumulatedTranscript).trimmingCharacters(in: .whitespacesAndNewlines)
            if state == .finalizing {
                if obj["partial"] as? Bool == true {
                    errorMessage = "Dictation interrupted. Check draft."
                }
                teardownSocket()
                finishIdle(withFinal: resolved)
            } else {
                accumulatedTranscript = resolved
                onPartial?(resolved)
            }
        case "error":
            let msg = (obj["message"] as? String) ?? "Voice transcription failed."
            stopAudioCapture()
            teardownSocket()
            errorMessage = msg
            state = .idle
            resumeWaiters()
        default:
            break
        }
    }

    private func startHttpFallbackRecording() throws {
        let tempURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("wand-mac-voice-\(UUID().uuidString).m4a")
        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: 24_000,
            AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
        ]
        let recorder = try AVAudioRecorder(url: tempURL, settings: settings)
        recorder.isMeteringEnabled = true
        recorder.record()
        self.fallbackRecorder = recorder
        self.fallbackFileURL = tempURL
        self.state = .recording
    }

    private func transcribeFallbackFile(_ url: URL) async {
        defer { try? FileManager.default.removeItem(at: url) }
        guard let client = currentClient, let audioData = try? Data(contentsOf: url) else {
            finishIdle(withFinal: "")
            return
        }
        do {
            let result = try await client.voiceRecording(data: audioData, mimeType: "audio/m4a")
            guard fallbackFileURL == url else { return }
            audioClipId = result.audioClipId
            finishIdle(withFinal: result.text)
        } catch {
            guard fallbackFileURL == url else { return }
            errorMessage = error.localizedDescription
            state = .idle
            resumeWaiters()
        }
    }

    private func stopAudioCapture() {
        if let engine = audioEngine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            audioEngine = nil
        }
    }

    private func teardownSocket() {
        receiveTask?.cancel()
        receiveTask = nil
        wsTask?.cancel(with: .normalClosure, reason: nil)
        wsTask = nil
    }

    private nonisolated static func makeLevelCallback(for engine: VoiceEngine) -> @Sendable (Double) -> Void {
        { [weak engine] clamped in
            Task { @MainActor [weak engine] in
                engine?.audioLevel = clamped
            }
        }
    }

    private func finishIdle(withFinal text: String) {
        let cb = onFinal
        onPartial = nil
        onFinal = nil
        state = .idle
        audioLevel = 0
        if !text.isEmpty {
            cb?(text)
        }
        resumeWaiters()
    }

    private func resumeWaiters() {
        let waiters = finalWaiters
        finalWaiters.removeAll()
        for w in waiters {
            w.resume()
        }
    }
}

private enum VoiceAudioTapBridge {
    private final class LevelThrottle: @unchecked Sendable {
        private var lastEmit: CFAbsoluteTime = 0

        func shouldEmit() -> Bool {
            let now = CFAbsoluteTimeGetCurrent()
            if now - lastEmit >= 0.06 {
                lastEmit = now
                return true
            }
            return false
        }
    }

    static func installTap(
        on inputNode: AVAudioInputNode,
        inputFormat: AVAudioFormat,
        targetFormat: AVAudioFormat,
        converter: AVAudioConverter,
        webSocket: URLSessionWebSocketTask,
        onLevel: @escaping @Sendable (Double) -> Void
    ) {
        let throttle = LevelThrottle()

        inputNode.installTap(onBus: 0, bufferSize: 2048, format: inputFormat) { [weak webSocket] buffer, _ in
            guard let webSocket else { return }

            var rms: Float = 0
            if let ch = buffer.floatChannelData?[0] {
                let count = Int(buffer.frameLength)
                if count > 0 {
                    var sum: Float = 0
                    for i in 0..<count {
                        let s = ch[i]
                        sum += s * s
                    }
                    rms = sqrt(sum / Float(count))
                }
            }

            let ratio = targetFormat.sampleRate / inputFormat.sampleRate
            let outFrames = AVAudioFrameCount(max(1, Int(ceil(Double(buffer.frameLength) * ratio)) + 64))
            guard let outBuf = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outFrames) else { return }

            var provided = false
            var convErr: NSError?
            let status = converter.convert(to: outBuf, error: &convErr) { _, outStatus in
                if provided {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                provided = true
                outStatus.pointee = .haveData
                return buffer
            }

            if status != .error, outBuf.frameLength > 0, let int16Ptr = outBuf.int16ChannelData?[0] {
                let byteCount = Int(outBuf.frameLength) * MemoryLayout<Int16>.size
                let pcmData = Data(bytes: int16Ptr, count: byteCount)
                webSocket.send(.data(pcmData)) { _ in }
            }

            if throttle.shouldEmit() {
                let clamped = min(1.0, max(0.0, Double(rms) * 3.8))
                onLevel(clamped)
            }
        }
    }
}

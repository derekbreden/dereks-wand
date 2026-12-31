import Foundation

// MARK: - API Errors

public enum ThinkAPIError: Error, Sendable, Equatable, LocalizedError {
    case missingConfiguration
    case invalidServerURL(String)
    case unauthorized
    case readOnlyDesktop(String)
    case draftConflict(String)
    case runAlreadyFinished
    case notFound
    case httpError(Int, String)
    case decodingError(String)
    case network(String)

    public var errorDescription: String? {
        switch self {
        case .missingConfiguration:
            return "This device isn’t paired with your Mac yet."
        case .invalidServerURL(let detail):
            return detail
        case .unauthorized:
            return "Your Mac doesn’t know this device. Please pair it again."
        case .readOnlyDesktop(let message), .draftConflict(let message):
            return message
        case .runAlreadyFinished:
            return "That turn has ended."
        case .notFound:
            return "That is no longer on your Mac."
        case .httpError(let status, let message):
            if !message.isEmpty { return message }
            if status == 413 { return "That is too large to send." }
            return isUnanswered ? "Your Mac didn’t answer. It may be busy or asleep." : "Something went wrong on your Mac."
        case .decodingError:
            return "Your Mac sent something this app couldn’t read."
        case .network(let detail):
            return detail
        }
    }

    /// Nobody can say whether what was sent arrived. The Mac, or the way to it, went quiet.
    public var isUnanswered: Bool {
        switch self {
        case .network: return true
        case .httpError(let status, _): return [408, 502, 503, 504].contains(status) || (520...530).contains(status)
        default: return false
        }
    }
}

// MARK: - API Client Actor

public actor ThinkAPIClient {
    private let credentials: any ThinkCredentialStore
    private let session: URLSession

    public init(
        credentials: any ThinkCredentialStore,
        session: URLSession = .shared
    ) {
        self.credentials = credentials
        self.session = session
    }

    public init(
        serverURL: URL,
        deviceToken: String? = nil,
        session: URLSession = .shared
    ) {
        self.credentials = InMemoryCredentialStore(serverURL: serverURL, deviceToken: deviceToken)
        self.session = session
    }

    // MARK: - Credentials Management

    public func currentServerURL() -> URL? {
        credentials.loadServerURL()
    }

    public func currentDeviceToken() -> String? {
        credentials.loadDeviceToken()
    }

    public func hasServerURL() -> Bool {
        credentials.loadServerURL() != nil
    }

    public func configure(serverURL: URL, deviceToken: String?) throws {
        let normalized: URL
        do {
            normalized = try ThinkServerPolicy.validateAndNormalize(serverURL)
        } catch {
            throw ThinkAPIError.invalidServerURL(error.localizedDescription)
        }
        try credentials.saveServerURL(normalized)
        if let deviceToken, !deviceToken.isEmpty {
            try credentials.saveDeviceToken(deviceToken)
        }
    }

    public func signOut() throws {
        try credentials.deleteDeviceToken()
    }

    public func clearConfiguration() throws {
        try credentials.clearAll()
    }

    // MARK: - Unauthenticated Endpoints

    public func health(serverURL overrideURL: URL? = nil) async throws -> HealthResponse {
        let baseURL = try resolveBaseURL(overrideURL)
        let request = try buildRequest(
            baseURL: baseURL,
            method: "GET",
            percentEncodedPath: "/api/health",
            requiresAuth: false
        )
        return try await performJSON(request, as: HealthResponse.self)
    }

    public func redeemPairToken(
        serverURL: URL,
        token: String,
        deviceName: String = "iPhone"
    ) async throws -> PairRedeemResponse {
        let baseURL = try resolveBaseURL(serverURL)
        let payload = PairRedeemPayload(token: token, deviceName: deviceName)
        let body = try encodeJSON(payload)
        let request = try buildRequest(
            baseURL: baseURL,
            method: "POST",
            percentEncodedPath: "/api/pair/redeem",
            body: body,
            contentType: "application/json",
            requiresAuth: false
        )

        let (data, httpResponse) = try await executeData(request)
        if httpResponse.statusCode == 401 {
            if let decoded = try? JSONDecoder().decode(PairRedeemResponse.self, from: data),
               let err = decoded.error, !err.isEmpty {
                throw ThinkAPIError.httpError(401, err)
            }
            throw ThinkAPIError.unauthorized
        }
        try validateStatus(httpResponse: httpResponse, data: data)

        var decoded = try decodeJSON(PairRedeemResponse.self, from: data)
        if decoded.deviceToken == nil,
           let cookieHeader = httpResponse.value(forHTTPHeaderField: "Set-Cookie"),
           let extractedToken = Self.extractDeviceToken(fromSetCookie: cookieHeader) {
            decoded.deviceToken = extractedToken
        }
        return decoded
    }

    // MARK: - Pairing & Devices

    public func createPairQR() async throws -> PairCreateResponse {
        let request = try buildAuthenticatedRequest(method: "POST", percentEncodedPath: "/api/pair/create")
        return try await performJSON(request, as: PairCreateResponse.self)
    }

    public func devices() async throws -> DevicesResponse {
        let request = try buildAuthenticatedRequest(method: "GET", percentEncodedPath: "/api/devices")
        return try await performJSON(request, as: DevicesResponse.self)
    }

    public func revokeDevice(id: String) async throws -> SimpleOKResponse {
        let encodedId = Self.encodePathSegment(id)
        let request = try buildAuthenticatedRequest(method: "DELETE", percentEncodedPath: "/api/devices/\(encodedId)")
        return try await performJSON(request, as: SimpleOKResponse.self)
    }

    // MARK: - Bootstrap & Folders

    public func bootstrap() async throws -> BootstrapResponse {
        let request = try buildAuthenticatedRequest(method: "GET", percentEncodedPath: "/api/bootstrap")
        return try await performJSON(request, as: BootstrapResponse.self)
    }

    public func saveGlobalPrefs(_ prefs: GlobalPrefs) async throws -> GlobalPrefsResponse {
        let body = try encodeJSON(prefs)
        let request = try buildAuthenticatedRequest(
            method: "PUT",
            percentEncodedPath: "/api/prefs",
            body: body,
            contentType: "application/json"
        )
        return try await performJSON(request, as: GlobalPrefsResponse.self)
    }

    public func saveFolderPrefs(folderName: String, prefs: FolderPrefs) async throws -> FolderPrefsResponse {
        let encodedName = Self.encodePathSegment(folderName)
        let body = try encodeJSON(prefs)
        let request = try buildAuthenticatedRequest(
            method: "PUT",
            percentEncodedPath: "/api/folders/\(encodedName)/prefs",
            body: body,
            contentType: "application/json"
        )
        return try await performJSON(request, as: FolderPrefsResponse.self)
    }

    // MARK: - Sessions & Archives

    public func listSessions(
        cwd: String? = nil,
        engine: String? = nil,
        limit: Int = 50,
        includeActive: Bool = true
    ) async throws -> SessionsResponse {
        var queryItems: [URLQueryItem] = [
            URLQueryItem(name: "limit", value: String(limit)),
        ]
        if let cwd, !cwd.isEmpty {
            queryItems.append(URLQueryItem(name: "cwd", value: cwd))
        }
        if let engine, !engine.isEmpty {
            queryItems.append(URLQueryItem(name: "engine", value: engine))
        }
        if includeActive {
            queryItems.append(URLQueryItem(name: "includeActive", value: "1"))
        }

        let request = try buildAuthenticatedRequest(
            method: "GET",
            percentEncodedPath: "/api/sessions",
            queryItems: queryItems
        )
        return try await performJSON(request, as: SessionsResponse.self)
    }

    public func getSession(
        engine: String,
        id: String,
        cwd: String? = nil
    ) async throws -> SessionDetailResponse {
        let encodedEngine = Self.encodePathSegment(engine)
        let encodedId = Self.encodePathSegment(id)
        var queryItems: [URLQueryItem] = []
        if let cwd, !cwd.isEmpty {
            queryItems.append(URLQueryItem(name: "cwd", value: cwd))
        }

        var request = try buildAuthenticatedRequest(
            method: "GET",
            percentEncodedPath: "/api/sessions/\(encodedEngine)/\(encodedId)",
            queryItems: queryItems
        )
        // A long room can take most of a minute on a busy Mac.
        request.timeoutInterval = 120
        return try await performJSON(request, as: SessionDetailResponse.self)
    }

    public func archives() async throws -> ArchivesResponse {
        let request = try buildAuthenticatedRequest(method: "GET", percentEncodedPath: "/api/archives")
        return try await performJSON(request, as: ArchivesResponse.self)
    }

    public func archiveSession(
        engine: String,
        id: String,
        title: String = "",
        cwd: String = ""
    ) async throws -> ArchiveActionResponse {
        let encodedEngine = Self.encodePathSegment(engine)
        let encodedId = Self.encodePathSegment(id)
        let body = try encodeJSON(ArchivePayload(title: title, cwd: cwd))
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/sessions/\(encodedEngine)/\(encodedId)/archive",
            body: body,
            contentType: "application/json"
        )
        return try await performJSON(request, as: ArchiveActionResponse.self)
    }

    public func unarchiveSession(engine: String, id: String) async throws -> ArchiveActionResponse {
        let encodedEngine = Self.encodePathSegment(engine)
        let encodedId = Self.encodePathSegment(id)
        let body = Data("{}".utf8)
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/sessions/\(encodedEngine)/\(encodedId)/unarchive",
            body: body,
            contentType: "application/json"
        )
        return try await performJSON(request, as: ArchiveActionResponse.self)
    }

    public func renameSession(
        engine: String,
        id: String,
        title: String
    ) async throws -> RenameSessionResponse {
        let encodedEngine = Self.encodePathSegment(engine)
        let encodedId = Self.encodePathSegment(id)
        let body = try encodeJSON(RenameSessionPayload(title: title))
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/sessions/\(encodedEngine)/\(encodedId)/title",
            body: body,
            contentType: "application/json"
        )
        return try await performJSON(request, as: RenameSessionResponse.self)
    }

    // MARK: - Wand

    public func charms() async throws -> [Charm] {
        struct Book: Decodable { var charms: [Charm] }
        let request = try buildAuthenticatedRequest(method: "GET", percentEncodedPath: "/api/charms")
        return try await performJSON(request, as: Book.self).charms
    }

    public func analyze(_ text: String, spans: [DraftSpan]) async throws -> DraftAnalysis {
        struct Draft: Encodable { let text: String; let spans: [DraftSpan] }
        let request = try buildAuthenticatedRequest(
            method: "POST", percentEncodedPath: "/api/charms/analyze",
            body: encodeJSON(Draft(text: text, spans: spans)), contentType: "application/json")
        return try await performJSON(request, as: DraftAnalysis.self)
    }

    public func define(word: String, context: String, definition: String? = nil,
                       origin: String = "tapped") async throws -> Charm {
        struct Request: Encodable {
            let word: String
            let context: String
            let definition: String?
            let origin: String
        }
        struct Response: Decodable { let charm: Charm }
        let payload = Request(word: word, context: context, definition: definition, origin: origin)
        let request = try buildAuthenticatedRequest(
            method: "POST", percentEncodedPath: "/api/charms/define",
            body: encodeJSON(payload), contentType: "application/json")
        return try await performJSON(request, as: Response.self).charm
    }

    public func why(word: String) async throws -> [Charm] {
        struct Response: Decodable { var history: [Charm] }
        let request = try buildAuthenticatedRequest(method: "GET", percentEncodedPath: "/api/why",
                                                    queryItems: [.init(name: "word", value: word)])
        return try await performJSON(request, as: Response.self).history
    }

    public func why(quoteID: UUID) async throws -> [QuoteHistory] {
        struct Response: Decodable { var history: [QuoteHistory] }
        let request = try buildAuthenticatedRequest(method: "GET", percentEncodedPath: "/api/why",
                                                    queryItems: [.init(name: "quoteID", value: quoteID.uuidString)])
        return try await performJSON(request, as: Response.self).history
    }

    public func tray(holding quote: QuoteItem? = nil, removing id: UUID? = nil) async throws -> [QuoteItem] {
        struct Response: Decodable { var quotes: [QuoteItem] }
        let request = try buildAuthenticatedRequest(
            method: quote != nil ? "POST" : id != nil ? "DELETE" : "GET",
            percentEncodedPath: "/api/tray" + (id.map { "/" + $0.uuidString } ?? ""),
            body: try quote.map { try encodeJSON(["quote": $0]) }, contentType: "application/json")
        return try await performJSON(request, as: Response.self).quotes
    }

    public func clip(_ id: String) async throws -> Data {
        let request = try buildAuthenticatedRequest(method: "GET",
            percentEncodedPath: "/api/voice/clips/" + Self.encodePathSegment(id))
        let (data, response) = try await executeData(request)
        try validateStatus(httpResponse: response, data: data)
        return data
    }

    // MARK: - Drafts

    public func drafts() async throws -> DraftsResponse {
        let request = try buildAuthenticatedRequest(method: "GET", percentEncodedPath: "/api/drafts")
        return try await performJSON(request, as: DraftsResponse.self)
    }

    public func saveDraft(
        key: String,
        text: String,
        attachments: [AttachmentItem] = [],
        spans: [DraftSpan] = [],
        quotes: [QuoteItem] = [],
        updatedAt: Double = Date().timeIntervalSince1970 * 1000,
        force: Bool = false
    ) async throws {
        let payload = SaveDraftPayload(
            key: key,
            text: text,
            attachments: attachments,
            spans: spans,
            quotes: quotes,
            updatedAt: updatedAt,
            force: force
        )
        let body = try encodeJSON(payload)
        let request = try buildAuthenticatedRequest(
            method: "PUT",
            percentEncodedPath: "/api/drafts",
            body: body,
            contentType: "application/json"
        )
        let (data, httpResponse) = try await executeData(request)
        try validateStatus(httpResponse: httpResponse, data: data)
    }

    public func deleteDraft(key: String, through: Double? = nil) async throws {
        let encodedKey = Self.encodePathSegment(key)
        let request = try buildAuthenticatedRequest(
            method: "DELETE",
            percentEncodedPath: "/api/drafts/\(encodedKey)",
            queryItems: through.map { [URLQueryItem(name: "through", value: String($0))] } ?? []
        )
        let (data, httpResponse) = try await executeData(request)
        try validateStatus(httpResponse: httpResponse, data: data)
    }

    // MARK: - Chat, Runs, Steering & Queue

    public func sendChat(
        prompt: String,
        castID: String? = nil,
        draft: DraftRevision? = nil,
        spans: [DraftSpan] = [],
        quotes: [QuoteItem] = [],
        readings: [BookReading] = [],
        cwd: String? = nil,
        mode: ThinkMode = .think,
        engine: String? = nil,
        model: String? = nil,
        effort: String? = nil,
        sessionId: String? = nil,
        attachments: [AttachmentItem] = [],
        forkFromDesktop: Bool = false,
        rawOptions: RawOptions? = nil
    ) async throws -> SendChatResponse {
        var options: ChatSendOptionsPayload?
        if forkFromDesktop || rawOptions != nil {
            options = ChatSendOptionsPayload(
                forkFromDesktop: forkFromDesktop ? true : nil,
                includeContext: rawOptions?.includeContext,
                parallel: rawOptions?.parallel
            )
        }

        let payload = SendChatPayload(
            prompt: prompt,
            castID: castID,
            draft: draft,
            spans: spans,
            quotes: quotes,
            readings: readings,
            cwd: cwd,
            mode: mode.rawValue,
            engine: engine,
            model: model,
            effort: effort,
            sessionId: sessionId,
            attachments: attachments.map(\.id),
            options: options
        )
        let body = try encodeJSON(payload)
        var request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/chat/send",
            body: body,
            contentType: "application/json"
        )
        // The Mac waits for Codex to acknowledge a turn or accept it into the room’s queue.
        request.timeoutInterval = 120
        return try await performJSON(request, as: SendChatResponse.self)
    }

    public func getRun(runId: String) async throws -> RunStatusResponse {
        let encodedId = Self.encodePathSegment(runId)
        let request = try buildAuthenticatedRequest(
            method: "GET",
            percentEncodedPath: "/api/runs/\(encodedId)"
        )
        return try await performJSON(request, as: RunStatusResponse.self)
    }

    public func steerRun(
        runId: String,
        prompt: String,
        castID: String? = nil,
        draft: DraftRevision? = nil,
        spans: [DraftSpan] = [],
        quotes: [QuoteItem] = [],
        readings: [BookReading] = [],
        attachments: [AttachmentItem] = [],
        mode: ThinkMode? = nil,
        model: String? = nil,
        effort: String? = nil
    ) async throws -> SteerOrQueueResponse {
        let encodedId = Self.encodePathSegment(runId)
        let payload = SteerOrQueuePayload(
            prompt: prompt,
            castID: castID,
            draft: draft,
            spans: spans,
            quotes: quotes,
            readings: readings,
            attachments: attachments.map(\.id),
            mode: mode?.rawValue,
            model: model,
            effort: effort
        )
        let body = try encodeJSON(payload)
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/runs/\(encodedId)/steer",
            body: body,
            contentType: "application/json"
        )
        return try await performJSON(request, as: SteerOrQueueResponse.self)
    }

    public func queueRun(
        runId: String,
        prompt: String,
        castID: String? = nil,
        draft: DraftRevision? = nil,
        spans: [DraftSpan] = [],
        quotes: [QuoteItem] = [],
        readings: [BookReading] = [],
        attachments: [AttachmentItem] = [],
        mode: ThinkMode? = nil,
        model: String? = nil,
        effort: String? = nil
    ) async throws -> SteerOrQueueResponse {
        let encodedId = Self.encodePathSegment(runId)
        let payload = SteerOrQueuePayload(
            prompt: prompt,
            castID: castID,
            draft: draft,
            spans: spans,
            quotes: quotes,
            readings: readings,
            attachments: attachments.map(\.id),
            mode: mode?.rawValue,
            model: model,
            effort: effort
        )
        let body = try encodeJSON(payload)
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/runs/\(encodedId)/queue",
            body: body,
            contentType: "application/json"
        )
        return try await performJSON(request, as: SteerOrQueueResponse.self)
    }

    public func promoteQueued(runId: String, itemId: String) async throws -> SteerOrQueueResponse {
        let encodedRunId = Self.encodePathSegment(runId)
        let encodedItemId = Self.encodePathSegment(itemId)
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/runs/\(encodedRunId)/queue/\(encodedItemId)/steer",
            body: Data("{}".utf8),
            contentType: "application/json"
        )
        return try await performJSON(request, as: SteerOrQueueResponse.self)
    }

    public func removeQueued(runId: String, itemId: String) async throws -> SteerOrQueueResponse {
        let encodedRunId = Self.encodePathSegment(runId)
        let encodedItemId = Self.encodePathSegment(itemId)
        let request = try buildAuthenticatedRequest(
            method: "DELETE",
            percentEncodedPath: "/api/runs/\(encodedRunId)/queue/\(encodedItemId)"
        )
        return try await performJSON(request, as: SteerOrQueueResponse.self)
    }

    public func stopRun(runId: String) async throws -> StopRunResponse {
        let encodedId = Self.encodePathSegment(runId)
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/runs/\(encodedId)/stop",
            body: Data("{}".utf8),
            contentType: "application/json"
        )
        return try await performJSON(request, as: StopRunResponse.self)
    }

    // MARK: - SSE Run Streaming

    public func streamRun(
        runId: String,
        afterEventId: Int = 0
    ) -> AsyncThrowingStream<RunStreamEvent, Error> {
        let encodedId = Self.encodePathSegment(runId)
        let queryItems = afterEventId > 0
            ? [URLQueryItem(name: "lastEventId", value: String(afterEventId))]
            : []

        let requestResult: Result<URLRequest, Error>
        do {
            var req = try buildAuthenticatedRequest(
                method: "GET",
                percentEncodedPath: "/api/runs/\(encodedId)/stream",
                queryItems: queryItems
            )
            req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            req.timeoutInterval = 3600
            if afterEventId > 0 {
                req.setValue(String(afterEventId), forHTTPHeaderField: "Last-Event-ID")
            }
            requestResult = .success(req)
        } catch {
            requestResult = .failure(error)
        }

        let capturedSession = self.session

        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let request = try requestResult.get()
                    let (bytes, response): (URLSession.AsyncBytes, URLResponse)
                    do {
                        (bytes, response) = try await capturedSession.bytes(for: request)
                    } catch {
                        if Task.isCancelled {
                            continuation.finish()
                            return
                        }
                        throw ThinkAPIError.network(error.localizedDescription)
                    }

                    guard let httpResponse = response as? HTTPURLResponse else {
                        throw ThinkAPIError.network("Invalid HTTP response for stream.")
                    }

                    if !(200...299).contains(httpResponse.statusCode) {
                        var errBytes: [UInt8] = []
                        errBytes.reserveCapacity(1024)
                        for try await byte in bytes {
                            errBytes.append(byte)
                            if errBytes.count >= 16_384 { break }
                        }
                        throw Self.mapHTTPError(statusCode: httpResponse.statusCode, data: Data(errBytes))
                    }

                    var parser = SSEParser()
                    var chunk: [UInt8] = []
                    chunk.reserveCapacity(512)

                    for try await byte in bytes {
                        if Task.isCancelled { break }
                        chunk.append(byte)
                        if byte == 0x0A || chunk.count >= 4096 {
                            let frames = parser.feed(Data(chunk))
                            chunk.removeAll(keepingCapacity: true)
                            for frame in frames {
                                continuation.yield(RunStreamEvent.parse(frame: frame))
                            }
                        }
                    }

                    if !chunk.isEmpty {
                        for frame in parser.feed(Data(chunk)) {
                            continuation.yield(RunStreamEvent.parse(frame: frame))
                        }
                    }
                    if let trailing = parser.finish() {
                        continuation.yield(RunStreamEvent.parse(frame: trailing))
                    }

                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch let apiError as ThinkAPIError {
                    continuation.finish(throwing: apiError)
                } catch {
                    continuation.finish(throwing: ThinkAPIError.network(error.localizedDescription))
                }
            }

            continuation.onTermination = { _ in
                task.cancel()
            }
        }
    }

    // MARK: - Attachments

    public func uploadAttachment(
        data: Data,
        filename: String,
        mimeType: String
    ) async throws -> AttachmentItem {
        let encodedName = filename.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "attachment"
        var request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/attachments",
            body: data,
            contentType: mimeType.isEmpty ? "application/octet-stream" : mimeType
        )
        request.setValue(encodedName, forHTTPHeaderField: "X-Attachment-Name")
        request.timeoutInterval = 120

        let response = try await performJSON(request, as: AttachmentUploadResponse.self)
        guard response.ok, let attachment = response.attachment else {
            throw ThinkAPIError.httpError(500, response.error ?? "Attachment upload failed.")
        }
        return attachment
    }

    public func downloadAttachment(id: String) async throws -> (data: Data, mimeType: String) {
        let encodedId = Self.encodePathSegment(id)
        let request = try buildAuthenticatedRequest(
            method: "GET",
            percentEncodedPath: "/api/attachments/\(encodedId)"
        )
        let (data, httpResponse) = try await executeData(request)
        try validateStatus(httpResponse: httpResponse, data: data)
        let mime = httpResponse.value(forHTTPHeaderField: "Content-Type") ?? "application/octet-stream"
        return (data, mime)
    }

    public func downloadPath(_ apiPath: String) async throws -> (data: Data, mimeType: String) {
        let (data, httpResponse) = try await executeData(fileRequest(apiPath))
        try validateStatus(httpResponse: httpResponse, data: data)
        let mime = httpResponse.value(forHTTPHeaderField: "Content-Type") ?? "application/octet-stream"
        return (data, mime)
    }

    /// The first bytes of a file, until `enough` has seen what it needs. A picture says how
    /// large it is in its first few, so its place can be kept before it arrives.
    public func readStart(of target: String, atMost limit: Int = 262_144,
                          until enough: @Sendable (Data) -> Bool) async throws -> Data {
        let (bytes, response) = try await session.bytes(for: fileRequest(target))
        guard let httpResponse = response as? HTTPURLResponse, (200...299).contains(httpResponse.statusCode) else {
            throw ThinkAPIError.notFound
        }
        var data = Data(), next = 1024
        for try await byte in bytes {
            data.append(byte)
            guard data.count >= next else { continue }
            if data.count >= limit || enough(data) { break }
            next *= 2
        }
        bytes.task.cancel()
        return data
    }

    /// A file on this Mac, asked for as this device, or an address on the web, asked for as nobody.
    private func fileRequest(_ target: String) throws -> URLRequest {
        let plain = String(target.prefix { $0 != "#" })
        if !plain.hasPrefix("/") {
            guard let url = URL(string: plain), ["http", "https"].contains(url.scheme?.lowercased()) else {
                throw ThinkAPIError.invalidServerURL(target)
            }
            return URLRequest(url: url)
        }
        let baseURL = try resolveBaseURL()
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              // Takes an address that is already encoded, and encodes one that isn't.
              let place = URLComponents(string: plain) else {
            throw ThinkAPIError.invalidServerURL(target)
        }
        components.percentEncodedPath = place.percentEncodedPath
        components.percentEncodedQuery = place.percentEncodedQuery
        guard let url = components.url else { throw ThinkAPIError.invalidServerURL(target) }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(ThinkServerPolicy.originHeaderValue(for: baseURL), forHTTPHeaderField: "Origin")
        if let token = credentials.loadDeviceToken(), !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        return request
    }

    public func deleteAttachment(id: String) async throws {
        let encodedId = Self.encodePathSegment(id)
        let request = try buildAuthenticatedRequest(
            method: "DELETE",
            percentEncodedPath: "/api/attachments/\(encodedId)"
        )
        let (data, httpResponse) = try await executeData(request)
        try validateStatus(httpResponse: httpResponse, data: data)
    }

    // MARK: - Car Trip Mode

    public func carTripStatus() async throws -> CarTripStatus {
        let request = try buildAuthenticatedRequest(method: "GET", percentEncodedPath: "/api/cartrip")
        return try await performJSON(request, as: CarTripStatus.self)
    }

    public func enableCarTrip(
        durationHours: Double,
        batteryFloor: Int,
        sleepDisplayOnLidClose: Bool,
        sleepDisplay: Bool = false
    ) async throws -> CarTripStatus {
        let payload = EnableCarTripPayload(
            durationHours: durationHours,
            batteryFloor: batteryFloor,
            sleepDisplayOnLidClose: sleepDisplayOnLidClose,
            sleepDisplay: sleepDisplay
        )
        let body = try encodeJSON(payload)
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/cartrip/enable",
            body: body,
            contentType: "application/json"
        )
        return try await performJSON(request, as: CarTripStatus.self)
    }

    public func disableCarTrip() async throws -> CarTripStatus {
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/cartrip/disable",
            body: Data("{}".utf8),
            contentType: "application/json"
        )
        return try await performJSON(request, as: CarTripStatus.self)
    }

    public func sleepDisplay() async throws -> SimpleOKResponse {
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/cartrip/sleep-display",
            body: Data("{}".utf8),
            contentType: "application/json"
        )
        return try await performJSON(request, as: SimpleOKResponse.self)
    }

    // MARK: - Voice Transcription

    public func transcribeAudio(data: Data, mimeType: String = "audio/mp4") async throws -> String {
        try await voiceRecording(data: data, mimeType: mimeType).text
    }

    public func voiceRecording(data: Data, mimeType: String) async throws -> (text: String, audioClipId: String?) {
        var request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/voice/transcribe",
            body: data,
            contentType: mimeType
        )
        request.timeoutInterval = 60
        let response = try await performJSON(request, as: VoiceTranscribeResponse.self)
        return (response.text ?? "", response.audioClipId)
    }

    // MARK: - APNs Push & Live Activity Registration

    public func registerPushToken(
        deviceToken: String,
        environment: String = "development",
        bundleId: String = "com.example.think",
        activityPushToStartToken: String? = nil
    ) async throws {
        let payload = PushRegisterPayload(
            deviceToken: deviceToken,
            environment: environment,
            bundleId: bundleId,
            activityPushToStartToken: activityPushToStartToken
        )
        let body = try encodeJSON(payload)
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/push/register",
            body: body,
            contentType: "application/json"
        )
        let (data, httpResponse) = try await executeData(request)
        try validateStatus(httpResponse: httpResponse, data: data)
    }

    public func unregisterPushToken() async throws {
        let request = try buildAuthenticatedRequest(
            method: "DELETE",
            percentEncodedPath: "/api/push/register"
        )
        let (data, httpResponse) = try await executeData(request)
        try validateStatus(httpResponse: httpResponse, data: data)
    }

    public func registerActivityToken(
        runId: String,
        sessionId: String,
        engine: String,
        pushToken: String,
        environment: String = "development",
        bundleId: String = "com.example.think"
    ) async throws {
        let payload = PushActivityPayload(
            runId: runId,
            sessionId: sessionId,
            engine: engine,
            pushToken: pushToken,
            environment: environment,
            bundleId: bundleId
        )
        let body = try encodeJSON(payload)
        let request = try buildAuthenticatedRequest(
            method: "POST",
            percentEncodedPath: "/api/push/activity",
            body: body,
            contentType: "application/json"
        )
        let (data, httpResponse) = try await executeData(request)
        try validateStatus(httpResponse: httpResponse, data: data)
    }

    // MARK: - Request Construction & Execution

    private func resolveBaseURL(_ overrideURL: URL? = nil) throws -> URL {
        guard let candidate = overrideURL ?? credentials.loadServerURL() else {
            throw ThinkAPIError.missingConfiguration
        }
        do {
            return try ThinkServerPolicy.validateAndNormalize(candidate)
        } catch {
            throw ThinkAPIError.invalidServerURL(error.localizedDescription)
        }
    }

    private func buildAuthenticatedRequest(
        method: String,
        percentEncodedPath: String,
        queryItems: [URLQueryItem] = [],
        body: Data? = nil,
        contentType: String? = nil
    ) throws -> URLRequest {
        let baseURL = try resolveBaseURL()
        return try buildRequest(
            baseURL: baseURL,
            method: method,
            percentEncodedPath: percentEncodedPath,
            queryItems: queryItems,
            body: body,
            contentType: contentType,
            requiresAuth: true
        )
    }

    private func buildRequest(
        baseURL: URL,
        method: String,
        percentEncodedPath: String,
        queryItems: [URLQueryItem] = [],
        body: Data? = nil,
        contentType: String? = nil,
        requiresAuth: Bool
    ) throws -> URLRequest {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw ThinkAPIError.invalidServerURL("Could not compose URL from \(baseURL.absoluteString).")
        }
        components.percentEncodedPath = percentEncodedPath
        if !queryItems.isEmpty {
            components.queryItems = queryItems
        }
        guard let url = components.url else {
            throw ThinkAPIError.invalidServerURL("Invalid endpoint path: \(percentEncodedPath)")
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(ThinkServerPolicy.originHeaderValue(for: baseURL), forHTTPHeaderField: "Origin")

        if requiresAuth, let token = credentials.loadDeviceToken(), !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }

        if let contentType {
            request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        if let body {
            request.httpBody = body
        }

        return request
    }

    private func executeData(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw ThinkAPIError.network(error.localizedDescription)
        }

        guard let httpResponse = response as? HTTPURLResponse else {
            throw ThinkAPIError.network("Invalid non-HTTP response.")
        }
        return (data, httpResponse)
    }

    private func performJSON<T: Decodable>(_ request: URLRequest, as type: T.Type) async throws -> T {
        let (data, httpResponse) = try await executeData(request)
        try validateStatus(httpResponse: httpResponse, data: data)
        return try decodeJSON(type, from: data)
    }

    private func validateStatus(httpResponse: HTTPURLResponse, data: Data) throws {
        guard !(200...299).contains(httpResponse.statusCode) else { return }
        throw Self.mapHTTPError(statusCode: httpResponse.statusCode, data: data)
    }

    private func encodeJSON<T: Encodable>(_ value: T) throws -> Data {
        do {
            return try JSONEncoder().encode(value)
        } catch {
            throw ThinkAPIError.decodingError("Failed to encode request payload: \(error.localizedDescription)")
        }
    }

    private func decodeJSON<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw ThinkAPIError.decodingError(error.localizedDescription)
        }
    }

    private static func mapHTTPError(statusCode: Int, data: Data) -> ThinkAPIError {
        let errorPayload = try? JSONDecoder().decode(ServerErrorPayload.self, from: data)
        let message = errorPayload?.error ?? ""

        if statusCode == 401 {
            return .unauthorized
        }
        if statusCode == 404 {
            return .notFound
        }
        if statusCode == 409, errorPayload?.readOnlyDesktop == true {
            return .readOnlyDesktop(
                message.isEmpty
                    ? "This room is in Antigravity on the Mac. Tap “Carry on in a copy” to write here."
                    : message
            )
        }
        if statusCode == 409, errorPayload?.draftConflict == true {
            return .draftConflict(message)
        }
        if statusCode == 409, errorPayload?.alreadyFinished == true {
            return .runAlreadyFinished
        }
        return .httpError(statusCode, message)
    }

    /// Percent-encodes a single URI path segment matching JavaScript's `encodeURIComponent`.
    static func encodePathSegment(_ segment: String) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~")
        return segment.addingPercentEncoding(withAllowedCharacters: allowed) ?? segment
    }

    /// Extracts `think_device=<token>` from a `Set-Cookie` header when the server sets the device cookie.
    static func extractDeviceToken(fromSetCookie header: String) -> String? {
        guard let range = header.range(of: #"(?:^|[,\s])think_device=([^;,\s]+)"#, options: .regularExpression) else {
            return nil
        }
        let match = String(header[range])
        guard let eqIndex = match.firstIndex(of: "=") else { return nil }
        let token = String(match[match.index(after: eqIndex)...]).trimmingCharacters(in: .whitespacesAndNewlines)
        return token.isEmpty ? nil : token
    }
}

// MARK: - Internal Request / Error Payloads

private struct ServerErrorPayload: Decodable {
    var error: String?
    var draftConflict: Bool?
    var readOnlyDesktop: Bool?
    var alreadyFinished: Bool?
}

private struct PairRedeemPayload: Encodable {
    var token: String
    var deviceName: String
    var returnToken: Bool = true
}

private struct PushRegisterPayload: Encodable {
    var deviceToken: String
    var environment: String
    var bundleId: String
    var activityPushToStartToken: String?
}

private struct PushActivityPayload: Encodable {
    var runId: String
    var sessionId: String
    var engine: String
    var pushToken: String
    var environment: String
    var bundleId: String
}

private struct ArchivePayload: Encodable {
    var title: String
    var cwd: String
}

private struct RenameSessionPayload: Encodable {
    var title: String
}

private struct SaveDraftPayload: Encodable {
    var key: String
    var text: String
    var attachments: [AttachmentItem]
    var spans: [DraftSpan]
    var quotes: [QuoteItem]
    var updatedAt: Double
    var force: Bool
}

private struct ChatSendOptionsPayload: Encodable {
    var forkFromDesktop: Bool?
    var includeContext: Bool?
    var parallel: Bool?
}

private struct SendChatPayload: Encodable {
    var prompt: String
    var castID: String?
    var draft: DraftRevision?
    var spans: [DraftSpan]
    var quotes: [QuoteItem]
    var readings: [BookReading]
    var cwd: String?
    var mode: String
    var engine: String?
    var model: String?
    var effort: String?
    var sessionId: String?
    var attachments: [String]
    var options: ChatSendOptionsPayload?
}

private struct SteerOrQueuePayload: Encodable {
    var prompt: String
    var castID: String?
    var draft: DraftRevision?
    var spans: [DraftSpan]
    var quotes: [QuoteItem]
    var readings: [BookReading]
    var attachments: [String]
    var mode: String?
    var model: String?
    var effort: String?
}

private struct EnableCarTripPayload: Encodable {
    var durationHours: Double
    var batteryFloor: Int
    var sleepDisplayOnLidClose: Bool
    var sleepDisplay: Bool
}

private struct VoiceTranscribeResponse: Decodable {
    var audioClipId: String?
    var text: String?
}

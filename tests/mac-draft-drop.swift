// Build as in mac-draft-scroll.swift, substituting this file and a fresh executable name.
import AppKit
import SwiftUI
import ThinkCore

private final class DraftServer: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let body = url.path == "/api/attachments"
            ? #"{"ok":true,"attachment":{"id":"\#(UUID().uuidString)","name":"Image"}}"#
            : #"{"tokens":[],"warnings":[]}"#
        client!.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200,
            httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client!.urlProtocol(self, didLoad: Data(body.utf8))
        client!.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
private final class Drop: NSObject, NSDraggingInfo {
    let draggingPasteboard = NSPasteboard.withUniqueName()
    var draggingDestinationWindow: NSWindow?
    let draggingSourceOperationMask: NSDragOperation = .copy
    var draggingLocation: NSPoint = .zero
    let draggedImageLocation: NSPoint = .zero
    let draggedImage: NSImage? = nil
    let draggingSource: Any? = nil
    let draggingSequenceNumber = 1
    var draggingFormation: NSDraggingFormation = .none
    var animatesToDestination = false
    var numberOfValidItemsForDrop = 1
    var springLoadingHighlight: NSSpringLoadingHighlight = .none
    func slideDraggedImage(to screenPoint: NSPoint) {}
    func enumerateDraggingItems(options: NSDraggingItemEnumerationOptions, for view: NSView?, classes: [AnyClass],
                                searchOptions: [NSPasteboard.ReadingOptionKey: Any] = [:],
                                using block: @escaping (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void) {}
    func resetSpringLoading() {}

    func onto(_ editor: NSTextView) {
        defer { draggingPasteboard.releaseGlobally() }
        draggingDestinationWindow = editor.window
        draggingLocation = editor.convert(NSPoint(x: 8, y: 8), to: nil)
        precondition(editor.draggingEntered(self) == .copy)
        precondition(editor.draggingUpdated(self) == .copy)
        precondition(editor.prepareForDragOperation(self))
        precondition(editor.performDragOperation(self))
        editor.concludeDragOperation(self)
    }
}

@main @MainActor
struct DraftDrop {
    static func editors(_ view: NSView) -> [NSTextView] {
        if let editor = view as? NSTextView, editor.isEditable { return [editor] }
        return view.subviews.flatMap(editors)
    }

    static func main() async throws {
        let domain = ProcessInfo.processInfo.processName
        precondition(Bundle.main.bundleIdentifier == nil && UserDefaults.standard.persistentDomain(forName: domain)?.isEmpty != false)
        defer { UserDefaults.standard.removePersistentDomain(forName: domain) }
        NSApplication.shared.setActivationPolicy(.prohibited)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DraftServer.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let store = ThinkAppStore(api: ThinkAPIClient(serverURL: URL(string: "https://wand.invalid")!, session: session))
        let words = "Keep these words"
        store.composer = TangentDraft(spell: WandDraft(text: words), rambling: WandDraft(text: words))
        let host = NSHostingView(rootView: TangentEditor(store: store, focused: .constant(nil), expanded: false).frame(width: 500))
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: host.fittingSize),
                              styleMask: .borderless, backing: .buffered, defer: false)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        let fields = editors(host)
        precondition(fields.count == 2)
        let image = try Data(contentsOf: URL(fileURLWithPath: "public/icon-512.png"))
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("Screenshot \(UUID()).png")
        for (index, editor) in (fields + [fields[0]]).enumerated() {
            let selection = NSRange(location: 5, length: 3)
            editor.setSelectedRange(selection)
            let drop = Drop()
            if index == 0 {
                try image.write(to: file)
                drop.draggingPasteboard.writeObjects([file as NSURL])
            } else if index == 1 {
                drop.draggingPasteboard.setData(image, forType: .png)
            } else {
                // A vanished file may still have a usable picture on the drag board.
                let item = NSPasteboardItem()
                item.setString(file.absoluteString, forType: .fileURL)
                item.setString(file.path, forType: .string)
                item.setData(image, forType: .png)
                drop.draggingPasteboard.writeObjects([item])
            }
            drop.onto(editor)
            if index == 0 { try FileManager.default.removeItem(at: file) }
            let deadline = ContinuousClock.now + .seconds(5)
            while store.pendingAttachments.count <= index || store.pendingAttachments[index].isUploading {
                precondition(.now < deadline, "No attachment")
                try await Task.sleep(for: .milliseconds(5))
            }
            precondition(editor.string == words && editor.selectedRange() == selection)
            precondition(store.pendingAttachments[index].previewData == image)
        }
        let missing = Drop()
        missing.draggingPasteboard.writeObjects([file as NSURL])
        missing.onto(fields[0])
        precondition(store.attachmentError?.contains(file.lastPathComponent) == true && fields[0].string == words)
        let text = Drop()
        text.draggingPasteboard.setString(file.path, forType: .string)
        text.draggingPasteboard.setData(image, forType: .png)
        text.onto(fields[0])
        precondition(fields[0].string.contains(file.path) && store.pendingAttachments.count == 3)
        print("File and image drops, vanished file fallback, read error, selection and plain text passed")
    }
}

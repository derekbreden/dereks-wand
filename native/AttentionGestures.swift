import SwiftUI

/// Observe only the app's own windows. No keyboard events, text-field values,
/// accessibility trees, pixels, device-wide event taps or global monitors.
@MainActor
private struct Stroke {
    let point: CGPoint
    let time: TimeInterval
    let target: String
    let message: String?
    let size: CGSize
    let origin: Attention.Place

    init(point: CGPoint, at time: TimeInterval, in window: AnyObject, size: CGSize, fallback: String) {
        self.point = point
        self.time = time
        self.size = size
        origin = Attention.shared.place
        let hit = AttentionRegions.shared.hit(point, in: window)
        target = hit?.target ?? fallback
        message = hit?.message
    }

    func finish(_ end: CGPoint, at now: TimeInterval, cancelled: Bool = false, taps: Int = 1) {
        let dx = end.x - point.x, dy = end.y - point.y
        let moving = hypot(dx, dy) > 8
        let kind = moving ? "swipe" : "tap"
        Attention.shared.record(kind, target: target, detail: [
            "x": String(Int(point.x)), "y": String(Int(point.y)), "dx": String(Int(dx)), "dy": String(Int(dy)),
            "width": String(Int(size.width)), "height": String(Int(size.height)),
            "ms": String(Int(max(0, now - time) * 1000)), "taps": String(taps), "cancelled": String(cancelled)
        ], message: message, from: origin)
    }
}

#if os(iOS)
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// The observer never recognizes or prevents a gesture. It cannot cancel
/// a button tap, wait for text selection or take ownership of an edge swipe.
@MainActor
private final class AttentionGestures: UIGestureRecognizer {
    private var strokes: [ObjectIdentifier: Stroke] = [:]

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard Attention.shared.capturing else { return }
        for touch in touches {
            guard let window = touch.window, window.isKeyWindow, let view = touch.view else { continue }
            var ancestor: UIView? = view
            var safe = true
            var target = "Surface"
            while let v = ancestor {
                if let field = v as? UITextField, field.isSecureTextEntry { safe = false; break }
                if let textView = v as? UITextView {
                    if textView.isSecureTextEntry { safe = false; break }
                    if textView.isEditable { target = "Editor" }
                }
                if let button = v as? UIButton { target = button.currentTitle ?? "Button" }
                if let id = v.accessibilityIdentifier, id.hasPrefix("attention.") { target = String(id.dropFirst(10)) }
                ancestor = v.superview
            }
            guard safe else { continue }
            strokes[ObjectIdentifier(touch)] = Stroke(point: touch.location(in: window), at: touch.timestamp,
                                                       in: window, size: window.bounds.size, fallback: target)
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { finish(touches, cancelled: false) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { finish(touches, cancelled: true) }

    private func finish(_ touches: Set<UITouch>, cancelled: Bool) {
        for touch in touches {
            strokes.removeValue(forKey: ObjectIdentifier(touch))?.finish(touch.location(in: touch.window),
                at: touch.timestamp, cancelled: cancelled, taps: touch.tapCount)
        }
        if strokes.isEmpty { state = .failed }
    }

    override func reset() {
        strokes.removeAll()
        super.reset()
    }
}

private struct Surface: UIViewRepresentable {
    final class Host: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard let window, window.gestureRecognizers?.contains(where: { $0 is AttentionGestures }) != true else { return }
            let observer = AttentionGestures(target: nil, action: nil)
            observer.cancelsTouchesInView = false
            observer.delaysTouchesBegan = false
            observer.delaysTouchesEnded = false
            window.addGestureRecognizer(observer)
        }
    }
    func makeUIView(context: Context) -> Host {
        let host = Host()
        host.isUserInteractionEnabled = false
        return host
    }
    func updateUIView(_ host: Host, context: Context) {}
}

extension View {
    func attentionSurface() -> some View {
        background(Surface().allowsHitTesting(false).accessibilityHidden(true))
    }
}
#else
import AppKit

@MainActor
final class AttentionGestures {
    static let shared = AttentionGestures()
    private var monitor: Any?
    private var strokes = [Int: Stroke]()
    private var scroll: Stroke?
    private var delta = CGPoint.zero
    private var scrollEnd: Task<Void, Never>?

    func install() {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown,
            .leftMouseUp, .rightMouseUp, .otherMouseUp, .scrollWheel, .swipe]) { [weak self] event in
            self?.accept(event)
            return event
        }
    }

    private func accept(_ event: NSEvent) {
        guard Attention.shared.capturing, let window = event.window, window.isKeyWindow,
              !(window is NSOpenPanel), !(window is NSSavePanel),
              let root = window.contentView else { return }
        let point = event.locationInWindow
        var view = root.hitTest(root.superview?.convert(point, from: nil) ?? point)
        var target = "Surface"
        while let node = view {
            if node is NSSecureTextField || (node as? NSText)?.isFieldEditor == true { return }
            if let button = node as? NSButton { target = button.title.isEmpty ? "Button" : button.title }
            if let editor = node as? NSTextView, editor.isEditable { target = "Editor" }
            view = node.superview
        }
        func start() -> Stroke {
            Stroke(point: point, at: event.timestamp, in: window, size: window.frame.size, fallback: target)
        }
        switch event.type {
        case .leftMouseDown, .rightMouseDown, .otherMouseDown: strokes[event.buttonNumber] = start()
        case .leftMouseUp, .rightMouseUp, .otherMouseUp:
            strokes.removeValue(forKey: event.buttonNumber)?.finish(point, at: event.timestamp, taps: event.clickCount)
        case .scrollWheel, .swipe:
            if scroll == nil || event.phase == .began {
                endScroll()
                scroll = start()
            }
            delta.x += event.type == .swipe ? event.deltaX : event.scrollingDeltaX
            delta.y += event.type == .swipe ? event.deltaY : event.scrollingDeltaY
            scrollEnd?.cancel()
            scrollEnd = Task {
                try? await Task.sleep(for: .milliseconds(170))
                if !Task.isCancelled { endScroll() }
            }
        default: break
        }
    }

    private func endScroll() {
        if let scroll {
            Attention.shared.record("scroll", target: scroll.target, detail: [
                "x": String(Int(scroll.point.x)), "y": String(Int(scroll.point.y)),
                "dx": String(Int(delta.x)), "dy": String(Int(delta.y)),
                "width": String(Int(scroll.size.width)), "height": String(Int(scroll.size.height))
            ], message: scroll.message, from: scroll.origin)
        }
        scroll = nil
        delta = .zero
    }
}

extension View {
    func attentionSurface() -> some View { self }
}
#endif

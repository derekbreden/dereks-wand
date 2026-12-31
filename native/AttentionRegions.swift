import SwiftUI
#if os(iOS)
import UIKit
private typealias PlatformMarker = UIView
#else
import AppKit
private typealias PlatformMarker = NSView
#endif

/// A mounted SwiftUI row can be nowhere near the viewport. Use the
/// intersection with the actual ancestor scroll views, in window coordinates.
/// top/bottom are percentages of the rendered block, never character offsets.
struct AttentionBand: Equatable {
    let top: Int
    let bottom: Int
    let frame: CGRect
    let visible: CGRect

    init?(frame: CGRect, clip: CGRect) {
        let visible = frame.intersection(clip)
        guard frame.height > 0, visible.width > 1, visible.height > 1 else { return nil }
        self.frame = frame
        self.visible = visible
        top = Int(floor(100 * (visible.minY - frame.minY) / frame.height))
        bottom = Int(ceil(100 * (visible.maxY - frame.minY) / frame.height))
    }
}

private struct Region: Equatable {
    let message: String
    let target: String
    let text: String
    let whole: String?
    let screen: String?
}

@MainActor
private final class Marker: PlatformMarker {
    var region: Region?
    #if os(iOS)
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { AttentionRegions.shared.add(self) }
    }
    #else
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil { AttentionRegions.shared.add(self) }
    }
    #endif

    func band() -> AttentionBand? {
        guard let window, window.isKeyWindow, !isHidden, !bounds.isEmpty else { return nil }
        #if os(iOS)
        guard !window.isHidden, window.windowScene?.activationState == .foregroundActive else { return nil }
        if Attention.shared.overlay == nil, window.rootViewController?.presentedViewController != nil { return nil }
        let frame = convert(bounds, to: window)
        var clip = window.bounds.inset(by: window.safeAreaInsets)
        var ancestor = superview
        while let view = ancestor {
            if view.isHidden || view.alpha <= 0.01 { return nil }
            if view.clipsToBounds || view is UIScrollView {
                clip = clip.intersection(view.convert(view.bounds, to: window))
            }
            ancestor = view.superview
        }
        return AttentionBand(frame: frame, clip: clip)
        #else
        guard !isHiddenOrHasHiddenAncestor, window.isVisible, window.occlusionState.contains(.visible),
              window.attachedSheet == nil, let root = window.contentView else { return nil }
        return AttentionBand(frame: bounds, clip: visibleRect.intersection(convert(root.bounds, from: root)))
        #endif
    }

    func hit(at point: CGPoint, in owner: AnyObject) -> Region? {
        guard let region, region.screen == Attention.shared.overlay, window === owner, let band = band() else { return nil }
        #if os(iOS)
        return band.visible.contains(point) ? region : nil
        #else
        return band.visible.contains(convert(point, from: nil)) ? region : nil
        #endif
    }
}

@MainActor
final class AttentionRegions {
    static let shared = AttentionRegions()
    private let markers = NSHashTable<Marker>.weakObjects()
    private var task: Task<Void, Never>?
    private struct Exposure {
        let region: Region
        let band: AttentionBand
        let began: Date
        let info: [String: String]

        init(_ region: Region, _ band: AttentionBand, _ began: Date) {
            self.region = region
            self.band = band
            self.began = began
            let hash = attentionHash(region.text)
            var metadata = ["top": String(band.top), "bottom": String(band.bottom),
                            "blockHash": hash, "hash": region.whole.map(attentionHash) ?? hash,
                            "points": String(Int(band.frame.height))]
            // A clipped block's first sentence need not be on screen.
            if band.visible.minY == band.frame.minY { metadata["cue"] = String(region.text.prefix(120)) }
            info = metadata
        }

        @MainActor func leave(_ now: Date) {
            var end = info
            end["ms"] = String(max(0, Int(1_000 * now.timeIntervalSince(began))))
            Attention.shared.record("dismiss", target: region.target, detail: end, message: region.message)
        }
    }
    private var visible: [ObjectIdentifier: Exposure] = [:]

    fileprivate func add(_ marker: Marker) {
        markers.add(marker)
        if Attention.shared.capturing { start() }
    }

    func start() {
        guard task == nil else { return }
        task = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled else { return }
                sample()
                if markers.allObjects.isEmpty {
                    task = nil
                    return
                }
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
        leaveAll()
    }

    func leaveAll() {
        let now = Date()
        for exposure in visible.values { exposure.leave(now) }
        visible.removeAll()
    }

    func hit(_ point: CGPoint, in owner: AnyObject) -> (target: String, message: String)? {
        for marker in markers.allObjects {
            if let region = marker.hit(at: point, in: owner) { return (region.target, region.message) }
        }
        return nil
    }

    private func sample() {
        guard Attention.shared.capturing else { return }
        let now = Date()
        var next: [ObjectIdentifier: Exposure] = [:]
        for marker in markers.allObjects {
            guard let region = marker.region, region.screen == Attention.shared.overlay,
                  let band = marker.band() else { continue }
            let id = ObjectIdentifier(marker)
            let old = visible.removeValue(forKey: id)
            if let old, old.region == region, old.band.top == band.top, old.band.bottom == band.bottom {
                next[id] = old
                continue
            }
            old?.leave(now)
            let item = Exposure(region, band, now)
            Attention.shared.record("visible", target: region.target, detail: item.info, message: region.message)
            next[id] = item
        }
        for item in visible.values { item.leave(now) }
        visible = next
    }
}

private struct RegionView {
    let region: Region
}

#if os(iOS)
extension RegionView: UIViewRepresentable {
    func makeUIView(context: Context) -> Marker {
        let view = Marker()
        view.isUserInteractionEnabled = false
        view.accessibilityElementsHidden = true
        return view
    }
    func updateUIView(_ view: Marker, context: Context) { view.region = region }
}
#else
extension RegionView: NSViewRepresentable {
    func makeNSView(context: Context) -> Marker { Marker() }
    func updateNSView(_ view: Marker, context: Context) { view.region = region }
}
#endif

extension View {
    func attentionRegion(message: String, target: String, text: String, screen: String? = nil,
                         whole: String? = nil) -> some View {
        background(RegionView(region: Region(message: message, target: target, text: text,
                                              whole: whole, screen: screen))
            .allowsHitTesting(false).accessibilityHidden(true))
    }
}

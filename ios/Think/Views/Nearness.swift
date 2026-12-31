import SwiftUI
import UIKit

/// Says when this place comes within a screen of what he is reading, and when it is far away again.
/// If it changes height above what he is reading, what he is reading stays put.
struct Nearness: UIViewRepresentable {
  let onChange: (Bool) -> Void

  func makeUIView(context: Context) -> NearView { NearView() }

  func updateUIView(_ view: NearView, context: Context) { view.onChange = onChange }

  final class NearView: UIView {
    var onChange: ((Bool) -> Void)?
    private weak var scroll: UIScrollView?
    private var isNear = false
    private var height: CGFloat?

    override init(frame: CGRect) {
      super.init(frame: frame)
      isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func willMove(toWindow window: UIWindow?) {
      super.willMove(toWindow: window)
      scroll?.removeObserver(self, forKeyPath: "contentOffset")
      scroll = nil
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard window != nil else { return }
      var view = superview
      while let next = view, !(next is UIScrollView) { view = next.superview }
      scroll = view as? UIScrollView
      scroll?.addObserver(self, forKeyPath: "contentOffset", options: [], context: nil)
      look()
    }

    // The scroll view only ever changes on the main thread.
    nonisolated override func observeValue(forKeyPath keyPath: String?, of object: Any?,
                                           change: [NSKeyValueChangeKey: Any]?, context: UnsafeMutableRawPointer?) {
      MainActor.assumeIsolated { look() }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      stay()
      look()
    }

    private func look() {
      guard let window else { return }
      let pane: UIView = scroll ?? window
      let mine = convert(bounds, to: pane)
      let seen = pane.bounds
      guard seen.height > 0, bounds.height > 0 else { return }
      let reach = seen.height * (isNear ? 2.5 : 1)
      let next = mine.maxY > seen.minY - reach && mine.minY < seen.maxY + reach
      guard next != isNear else { return }
      isNear = next
      DispatchQueue.main.async { [weak self] in self?.onChange?(next) }
    }

    private func stay() {
      defer { height = bounds.height }
      guard let height, abs(bounds.height - height) > 0.5, let scroll, !scroll.isTracking else { return }
      let top = convert(bounds, to: scroll).minY
      let end = scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height
      guard top + height <= scroll.contentOffset.y, scroll.contentOffset.y < end - 48 else { return }
      scroll.contentOffset.y += bounds.height - height
    }
  }
}

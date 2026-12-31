import UIKit

/// Preserves native iOS swipe-from-left-edge back navigation inside SwiftUI `NavigationStack`
/// even when the custom 52pt Room Bar hides the default UINavigationBar.
extension UINavigationController: @retroactive UIGestureRecognizerDelegate {
  override open func viewDidLoad() {
    super.viewDidLoad()
    interactivePopGestureRecognizer?.delegate = self
  }

  public func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    viewControllers.count > 1
  }
}

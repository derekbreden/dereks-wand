import SwiftUI
import UIKit

struct FullScreenImageViewer: View {
  let image: UIImage
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      ZoomingPicture(image: image)
        .ignoresSafeArea()
        .background(Color.black.ignoresSafeArea())
        .toolbarColorScheme(.dark, for: .navigationBar)
        .toolbar {
          ToolbarItem(placement: .topBarLeading) {
            let picture = Image(uiImage: image)
            ShareLink(item: picture, preview: SharePreview("Picture", image: picture)) {
              Image(systemName: "square.and.arrow.up").foregroundStyle(.white)
            }
          }
          ToolbarItem(placement: .topBarTrailing) {
            Button.wand("Done") { dismiss() }
              .foregroundStyle(.white)
              .fontWeight(.semibold)
          }
        }
    }
  }
}

/// Pinch or double tap to look closer, then drag to move around.
private struct ZoomingPicture: UIViewRepresentable {
  let image: UIImage

  func makeUIView(context: Context) -> ZoomView { ZoomView() }
  func updateUIView(_ view: ZoomView, context: Context) { view.show(image) }

  final class ZoomView: UIScrollView, UIScrollViewDelegate {
    private let picture = UIImageView()
    private var fitted = CGSize.zero

    init() {
      super.init(frame: .zero)
      delegate = self
      showsVerticalScrollIndicator = false
      showsHorizontalScrollIndicator = false
      contentInsetAdjustmentBehavior = .never
      addSubview(picture)
      let twice = UITapGestureRecognizer(target: self, action: #selector(closer(_:)))
      twice.numberOfTapsRequired = 2
      addGestureRecognizer(twice)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func show(_ image: UIImage) {
      guard picture.image !== image else { return }
      picture.image = image
      fitted = .zero
      setNeedsLayout()
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      guard let image = picture.image, bounds.width > 0, bounds.height > 0 else { return }
      if fitted != bounds.size {
        fitted = bounds.size
        zoomScale = 1
        let scale = min(bounds.width / image.size.width, bounds.height / image.size.height)
        picture.frame = CGRect(x: 0, y: 0, width: image.size.width * scale, height: image.size.height * scale)
        contentSize = picture.frame.size
        // Far enough in to fill the screen, or to see each pixel.
        maximumZoomScale = max(3, bounds.width / picture.frame.width, bounds.height / picture.frame.height,
                               2 / (scale * traitCollection.displayScale))
      }
      center()
    }

    private func center() {
      contentInset = UIEdgeInsets(top: max(0, (bounds.height - picture.frame.height) / 2), left: max(0, (bounds.width - picture.frame.width) / 2),
                                  bottom: 0, right: 0)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { center() }

    @objc private func closer(_ gesture: UITapGestureRecognizer) {
      WandTaps.shared.tap()
      guard zoomScale <= 1.01 else { return setZoomScale(1, animated: true) }
      let fill = max(bounds.width / picture.frame.width, bounds.height / picture.frame.height)
      let scale = min(maximumZoomScale, max(2.5, fill))
      let place = gesture.location(in: picture)
      let size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
      zoom(to: CGRect(x: place.x - size.width / 2, y: place.y - size.height / 2, width: size.width, height: size.height), animated: true)
    }
  }
}

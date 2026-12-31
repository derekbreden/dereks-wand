import ImageIO
import SwiftUI
import ThinkCore

/// A picture on the Mac or on the web. It says how large it is before it arrives, so its place can wait for it.
@MainActor
@Observable
final class RemotePicture {
  private static var known: [String: RemotePicture] = [:]
  private static var held: [RemotePicture] = []
  private static let files: NSCache<NSString, NSData> = {
    let cache = NSCache<NSString, NSData>()
    cache.totalCostLimit = 96 * 1024 * 1024
    return cache
  }()

  static func at(_ target: String) -> RemotePicture {
    if let picture = known[target] { return picture }
    let picture = RemotePicture(target)
    known[target] = picture
    return picture
  }

  let target: String
  private(set) var pixels: CGSize?
  private(set) var image: NativeImage?
  private(set) var failed = false
  @ObservationIgnored var isNear = false
  @ObservationIgnored private var work: Task<Void, Never>?

  private init(_ target: String) { self.target = target }

  func measure(_ store: ThinkAppStore) async {
    guard pixels == nil, image == nil else { return }
    let start = try? await store.api.readStart(of: target, until: { Self.pixels(in: $0) != nil })
    if pixels == nil, let start { pixels = Self.pixels(in: start) }
  }

  func load(_ store: ThinkAppStore) {
    guard image == nil, work == nil else { return }
    failed = false
    work = Task {
      defer { work = nil }
      guard let data = await data(store), let (image, pixels) = await Self.draw(data) else {
        failed = true
        return
      }
      self.pixels = pixels
      self.image = image
      // A long room can hold hundreds. The ones far from the screen give their memory back.
      Self.held.removeAll { $0 === self }
      Self.held.append(self)
      while Self.held.count > 16, let far = Self.held.firstIndex(where: { !$0.isNear }) {
        Self.held.remove(at: far).image = nil
      }
    }
  }

  /// Every pixel, for looking closely. Only what is shown already, when there is no more to it.
  func whole(_ store: ThinkAppStore) async -> NativeImage? {
    guard let image, let pixels, max(pixels.width, pixels.height) > max(image.size.width, image.size.height) + 1,
          let data = await data(store) else { return image }
    return await Self.decode(data) ?? image
  }

  private func data(_ store: ThinkAppStore) async -> Data? {
    if let data = Self.files.object(forKey: target as NSString) { return data as Data }
    guard let data = try? await store.file(target) else { return nil }
    Self.files.setObject(data as NSData, forKey: target as NSString, cost: data.count)
    return data
  }

  nonisolated private static func decode(_ data: Data) async -> NativeImage? {
    #if os(macOS)
    NSImage(data: data)
    #else
    await UIImage(data: data)?.byPreparingForDisplay()
    #endif
  }

  nonisolated private static func draw(_ data: Data) async -> (NativeImage, CGSize)? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil), let pixels = pixels(of: source) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: min(max(pixels.width, pixels.height), 1600),
    ]
    guard let drawn = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    #if os(macOS)
    return (NSImage(cgImage: drawn, size: CGSize(width: drawn.width, height: drawn.height)), pixels)
    #else
    return (UIImage(cgImage: drawn), pixels)
    #endif
  }

  nonisolated private static func pixels(in start: Data) -> CGSize? {
    let source = CGImageSourceCreateIncremental(nil)
    CGImageSourceUpdateData(source, start as CFData, false)
    return pixels(of: source)
  }

  nonisolated private static func pixels(of source: CGImageSource) -> CGSize? {
    guard let facts = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = facts[kCGImagePropertyPixelWidth] as? Double,
          let height = facts[kCGImagePropertyPixelHeight] as? Double, width > 0, height > 0 else { return nil }
    let isTurned = (facts[kCGImagePropertyOrientation] as? Int ?? 1) >= 5
    return isTurned ? CGSize(width: height, height: width) : CGSize(width: width, height: height)
  }
}

/// All of a picture, in its own proportions. A tap opens it full.
struct RemotePictureView: View {
  let target: String
  let store: ThinkAppStore
  var most = CGSize(width: CGFloat.infinity, height: 560)

  var body: some View {
    let picture = RemotePicture.at(target)
    let pixels = picture.pixels ?? CGSize(width: 1600, height: 1000)
    let shape = pixels.width / pixels.height
    Group {
      if let image = picture.image {
        Button.wand {
          Task { store.fullScreenImage = await picture.whole(store) ?? image }
        } label: {
          Image(native: image).resizable()
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens it full")
      } else {
        ThinkTheme.surfaceSubtle
      }
    }
    .aspectRatio(shape, contentMode: .fit)
    .frame(maxWidth: min(most.width, pixels.width, most.height * shape))
    .overlay {
      if picture.image == nil, picture.failed {
        VStack(spacing: 4) {
          Text("This picture didn’t load.").foregroundStyle(ThinkTheme.inkSecondary).multilineTextAlignment(.center)
          Button.wand("Try again") { picture.load(store) }.foregroundStyle(ThinkTheme.chat).fontWeight(.semibold)
        }
        .font(.system(size: 13.5))
        .padding(.horizontal, 6)
        .minimumScaleFactor(0.7)
      }
    }
    .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(ThinkTheme.border, lineWidth: 1))
    .background(Nearness { near in
      picture.isNear = near
      if near { picture.load(store) }
    })
    .task(id: target) { await picture.measure(store) }
  }
}

struct ReplyPicture: View {
  let target: String
  let caption: String
  let store: ThinkAppStore

  var body: some View {
    // Only a page can draw these.
    if URL(string: target)?.pathExtension.lowercased() == "svg" {
      LivePageCard(title: caption, target: target, store: store)
    } else {
      VStack(alignment: .leading, spacing: 6) {
        RemotePictureView(target: target, store: store)
        if !caption.isEmpty {
          Text(caption)
            .font(.system(size: 13))
            .foregroundStyle(ThinkTheme.inkSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
        }
      }
    }
  }
}

// MARK: - What he attached

/// Everything he sent with a message, whole, on his side.
struct SentFiles: View {
  let files: [AttachmentItem]
  let store: ThinkAppStore

  var body: some View {
    RightRows(spacing: 6) {
      ForEach(files) { file in
        let target = file.url ?? "/api/attachments/\(file.id)"
        if file.isImage {
          let pixels = RemotePicture.at(target).pixels
          // A wide one needs the whole row to be read. Tall ones stand side by side.
          let isAlone = files.count == 1 || pixels.map { $0.width > $0.height * 1.3 } == true
          RemotePictureView(target: target, store: store,
                            most: isAlone ? Fit.oneFile : Fit.eachFile)
            .accessibilityLabel(file.name)
        } else {
          Button.wand {
            store.open(file)
          } label: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Image(systemName: "doc")
              Text(file.name).multilineTextAlignment(.leading)
              if file.size > 0 { Text(file.formattedSize).foregroundStyle(ThinkTheme.inkTertiary) }
            }
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(ThinkTheme.ink)
            .padding(.horizontal, 11)
            .padding(.vertical, 8)
            .background(ThinkTheme.surfaceSubtle, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
          }
          .buttonStyle(.plain)
        }
      }
    }
  }
}

/// Fills rows from the left and rests each against the right edge.
private struct RightRows: Layout {
  private struct Place {
    let view: LayoutSubview
    let size: CGSize
  }

  let spacing: CGFloat

  private func rows(_ width: CGFloat, _ views: Subviews) -> [[Place]] {
    var rows: [[Place]] = [], used: CGFloat = 0
    for view in views {
      let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
      if !rows.isEmpty, used + spacing + size.width <= width {
        rows[rows.count - 1].append(Place(view: view, size: size))
        used += spacing + size.width
      } else {
        rows.append([Place(view: view, size: size)])
        used = size.width
      }
    }
    return rows
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? 300
    let rows = rows(width, subviews)
    let height = rows.reduce(0) { $0 + ($1.map(\.size.height).max() ?? 0) } + spacing * CGFloat(max(0, rows.count - 1))
    return CGSize(width: width, height: height)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    var y = bounds.minY
    for row in rows(bounds.width, subviews) {
      var x = bounds.maxX - row.reduce(0) { $0 + $1.size.width } - spacing * CGFloat(row.count - 1)
      for place in row {
        place.view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(place.size))
        x += place.size.width + spacing
      }
      y += (row.map(\.size.height).max() ?? 0) + spacing
    }
  }
}

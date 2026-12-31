import SwiftUI

// The phone's app and the Mac's draw a reply with the code in this folder, so a smudge is wiped
// once for both. What the two systems call by different names is named here.
#if os(macOS)
import AppKit
typealias NativeFont = NSFont
typealias NativeColor = NSColor
typealias NativeImage = NSImage
typealias NativeView = NSView
#else
import UIKit
typealias NativeFont = UIFont
typealias NativeColor = UIColor
typealias NativeImage = UIImage
typealias NativeView = UIView
#endif

/// What fits. A Mac's window is wider than a phone, and its words are set a little smaller.
enum Fit {
  #if os(macOS)
  static let words: CGFloat = 14.5, quietWords: CGFloat = 13, code: CGFloat = 12.5, cell: CGFloat = 13.5
  static let his: CGFloat = 560, hisWords: CGFloat = 14.5
  static let oneFile = CGSize(width: 420, height: 340), eachFile = CGSize(width: 200, height: 260)
  static let device = "The Wand"
  #else
  static let words: CGFloat = 16, quietWords: CGFloat = 14, code: CGFloat = 13, cell: CGFloat = 14.5
  static let his: CGFloat = 320, hisWords: CGFloat = 15.5
  static let oneFile = CGSize(width: 300, height: 340), eachFile = CGSize(width: 147, height: 260)
  static let device = "An iPhone"
  #endif
}

extension NativeFont {
  /// How deep one line of it is.
  var lineDepth: CGFloat {
    #if os(macOS)
    ceil(ascender - descender + leading)
    #else
    lineHeight
    #endif
  }

  func made(bold: Bool, italic: Bool) -> NativeFont {
    var traits = fontDescriptor.symbolicTraits
    #if os(macOS)
    if bold { traits.insert(.bold) }
    if italic { traits.insert(.italic) }
    return NSFont(descriptor: fontDescriptor.withSymbolicTraits(traits), size: pointSize) ?? self
    #else
    if bold { traits.insert(.traitBold) }
    if italic { traits.insert(.traitItalic) }
    return fontDescriptor.withSymbolicTraits(traits).map { UIFont(descriptor: $0, size: 0) } ?? self
    #endif
  }

  /// A return spell is set in a book's letters.
  static var spell: NativeFont {
    #if os(macOS)
    let plain = NSFont.systemFont(ofSize: 18)
    return plain.fontDescriptor.withDesign(.serif).flatMap { NSFont(descriptor: $0, size: 18) } ?? plain
    #else
    let descriptor = UIFontDescriptor.preferredFontDescriptor(withTextStyle: .title3)
    return UIFont(descriptor: descriptor.withDesign(.serif) ?? descriptor, size: 0)
    #endif
  }
}

extension Image {
  init(native: NativeImage) {
    #if os(macOS)
    self.init(nsImage: native)
    #else
    self.init(uiImage: native)
    #endif
  }
}

enum Clipboard {
  @MainActor static func take(_ words: String) {
    #if os(macOS)
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(words, forType: .string)
    #else
    UIPasteboard.general.string = words
    #endif
  }
}

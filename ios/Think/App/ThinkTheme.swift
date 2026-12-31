import SwiftUI
import ThinkCore
import UIKit

enum ThinkTheme {
  // Adaptive Swiss-studio porcelain (Light) & deep slate-ink (Dark)
  static let canvas = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.071, green: 0.078, blue: 0.090, alpha: 1) // #121417
      : UIColor(red: 0.969, green: 0.965, blue: 0.953, alpha: 1) // #F7F6F3
  })

  static let surface = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.094, green: 0.106, blue: 0.125, alpha: 1) // #181B20
      : UIColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1)       // #FFFFFF
  })

  static let surfaceSubtle = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.129, green: 0.145, blue: 0.173, alpha: 1) // #21252C
      : UIColor(red: 0.937, green: 0.929, blue: 0.910, alpha: 1) // #EFEDE8
  })

  static let border = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.153, green: 0.173, blue: 0.208, alpha: 1) // #272C35
      : UIColor(red: 0.898, green: 0.886, blue: 0.863, alpha: 1) // #E5E2DC
  })

  static let borderStrong = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.216, green: 0.243, blue: 0.294, alpha: 1) // #373E4B
      : UIColor(red: 0.831, green: 0.816, blue: 0.780, alpha: 1) // #D4D0C7
  })

  static let ink = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.949, green: 0.953, blue: 0.961, alpha: 1) // #F2F3F5
      : UIColor(red: 0.082, green: 0.090, blue: 0.102, alpha: 1) // #15171A
  })

  static let inkSecondary = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.608, green: 0.635, blue: 0.682, alpha: 1) // #9BA2AE
      : UIColor(red: 0.341, green: 0.361, blue: 0.400, alpha: 1) // #575C66
  })

  static let inkTertiary = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.427, green: 0.455, blue: 0.510, alpha: 1) // #6D7482
      : UIColor(red: 0.529, green: 0.553, blue: 0.596, alpha: 1) // #878D98
  })

  static let midnight = Color(red: 0.067, green: 0.125, blue: 0.192)
  static let gold = Color(red: 0.96, green: 0.80, blue: 0.51)
  static let teal = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.42, green: 0.86, blue: 0.79, alpha: 1)
      : UIColor(red: 0.025, green: 0.415, blue: 0.397, alpha: 1)
  })

  static let live = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.290, green: 0.871, blue: 0.627, alpha: 1) // #4ADEA0
      : UIColor(red: 0.102, green: 0.498, blue: 0.353, alpha: 1) // #1A7F5A
  })

  /// High-contrast filled emerald surface guaranteed readable with pure white text in both Light & Dark modes.
  static let liveButtonBg = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.114, green: 0.541, blue: 0.384, alpha: 1) // #1D8A62
      : UIColor(red: 0.102, green: 0.498, blue: 0.353, alpha: 1) // #1A7F5A
  })

  static let chat = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.506, green: 0.549, blue: 0.973, alpha: 1) // #818CF8
      : UIColor(red: 0.275, green: 0.337, blue: 0.784, alpha: 1) // #4656C8
  })

  /// High-contrast filled indigo surface guaranteed readable with pure white text in both Light & Dark modes.
  static let chatButtonBg = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.322, green: 0.384, blue: 0.831, alpha: 1) // #5262D4
      : UIColor(red: 0.275, green: 0.337, blue: 0.784, alpha: 1) // #4656C8
  })

  static let code = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.961, green: 0.651, blue: 0.231, alpha: 1) // #F5A63B
      : UIColor(red: 0.722, green: 0.412, blue: 0.078, alpha: 1) // #B86914
  })

  static let raw = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.702, green: 0.616, blue: 0.859, alpha: 1) // #B39DDB
      : UIColor(red: 0.427, green: 0.298, blue: 0.620, alpha: 1) // #6D4C9E
  })

  static let danger = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.941, green: 0.392, blue: 0.361, alpha: 1) // #F0645C
      : UIColor(red: 0.769, green: 0.204, blue: 0.176, alpha: 1) // #C4342D
  })

  static let archiveSlate = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.263, green: 0.298, blue: 0.365, alpha: 1) // #434C5D
      : UIColor(red: 0.322, green: 0.357, blue: 0.420, alpha: 1) // #525B6B
  })

  static let userBubble = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.133, green: 0.153, blue: 0.188, alpha: 1) // #222730
      : UIColor(red: 0.937, green: 0.925, blue: 0.902, alpha: 1) // #EFECE6
  })

  static let userBubbleBorder = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.184, green: 0.208, blue: 0.259, alpha: 1) // #2F3542
      : UIColor(red: 0.886, green: 0.871, blue: 0.839, alpha: 1) // #E2DED6
  })

  static let codeBlockBg = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.078, green: 0.090, blue: 0.106, alpha: 1) // #14171B
      : UIColor(red: 0.953, green: 0.949, blue: 0.933, alpha: 1) // #F3F2EE
  })

  static let toastBg = Color(UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0.149, green: 0.169, blue: 0.208, alpha: 1)
      : UIColor(red: 0.106, green: 0.118, blue: 0.141, alpha: 1)
  })

  static func modeColor(_ mode: ThinkMode) -> Color {
    switch mode {
    case .think: return chat
    case .build: return code
    case .raw: return raw
    }
  }

  static func modeColor(rawValue: String) -> Color {
    modeColor(ThinkMode(rawValue: rawValue) ?? .think)
  }

  // MARK: - Deterministic Folder Label Colors (matches Web PWA DJB2-mod-12)

  struct FolderTagStyle {
    let fg: Color
    let bg: Color
    let dot: Color
  }

  private struct RGB {
    let r: CGFloat
    let g: CGFloat
    let b: CGFloat
    var uiColor: UIColor { UIColor(red: r, green: g, blue: b, alpha: 1) }
  }

  // 12 curated Light / Dark swatch pairs tuned for calm legibility
  private static let folderSwatches: [(light: RGB, dark: RGB)] = [
    // 0 Cobalt
    (RGB(r: 0.145, g: 0.388, b: 0.922), RGB(r: 0.376, g: 0.647, b: 0.980)),
    // 1 Teal
    (RGB(r: 0.051, g: 0.580, b: 0.533), RGB(r: 0.176, g: 0.831, b: 0.749)),
    // 2 Amber
    (RGB(r: 0.706, g: 0.325, b: 0.035), RGB(r: 0.984, g: 0.749, b: 0.141)),
    // 3 Rose
    (RGB(r: 0.745, g: 0.094, b: 0.365), RGB(r: 0.957, g: 0.447, b: 0.714)),
    // 4 Violet
    (RGB(r: 0.486, g: 0.227, b: 0.929), RGB(r: 0.655, g: 0.545, b: 0.980)),
    // 5 Coral
    (RGB(r: 0.761, g: 0.255, b: 0.047), RGB(r: 0.984, g: 0.573, b: 0.235)),
    // 6 Forest
    (RGB(r: 0.082, g: 0.502, b: 0.239), RGB(r: 0.290, g: 0.871, b: 0.502)),
    // 7 Sky
    (RGB(r: 0.012, g: 0.412, b: 0.631), RGB(r: 0.220, g: 0.741, b: 0.973)),
    // 8 Crimson
    (RGB(r: 0.725, g: 0.110, b: 0.110), RGB(r: 0.973, g: 0.443, b: 0.443)),
    // 9 Indigo
    (RGB(r: 0.263, g: 0.220, b: 0.792), RGB(r: 0.506, g: 0.549, b: 0.973)),
    // 10 Olive
    (RGB(r: 0.302, g: 0.486, b: 0.059), RGB(r: 0.639, g: 0.902, b: 0.208)),
    // 11 Fuchsia
    (RGB(r: 0.635, g: 0.110, b: 0.686), RGB(r: 0.910, g: 0.475, b: 0.976)),
  ]

  static func folderColorIndex(for rawName: String) -> Int? {
    let clean = rawName
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
    if ["", "developer", "all ~/developer", "no folder"].contains(clean) {
      return nil
    }
    var h: UInt32 = 5381
    for b in clean.utf8 {
      h = (h &<< 5) &+ h &+ UInt32(b)
    }
    return Int(h % UInt32(folderSwatches.count))
  }

  static func folderTagStyle(for rawName: String) -> FolderTagStyle {
    guard let idx = folderColorIndex(for: rawName) else {
      return FolderTagStyle(fg: inkSecondary, bg: surfaceSubtle, dot: inkTertiary)
    }
    let pair = folderSwatches[idx]
    let fg = Color(UIColor { traits in
      traits.userInterfaceStyle == .dark ? pair.dark.uiColor : pair.light.uiColor
    })
    let bg = Color(UIColor { traits in
      traits.userInterfaceStyle == .dark
        ? pair.dark.uiColor.withAlphaComponent(0.16)
        : pair.light.uiColor.withAlphaComponent(0.11)
    })
    return FolderTagStyle(fg: fg, bg: bg, dot: fg)
  }
}

@MainActor
enum ThinkHaptics {
  static func success() {
    guard WandTaps.shared.feels else { return }
    UINotificationFeedbackGenerator().notificationOccurred(.success)
  }

  static func warning() {
    guard WandTaps.shared.feels else { return }
    UINotificationFeedbackGenerator().notificationOccurred(.warning)
  }
}

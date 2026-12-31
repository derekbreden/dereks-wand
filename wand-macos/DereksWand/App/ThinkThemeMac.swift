import AppKit
import SwiftUI
import ThinkCore

enum ThinkTheme {
    private static func dynamicNSColor(
        light: (CGFloat, CGFloat, CGFloat, CGFloat),
        dark: (CGFloat, CGFloat, CGFloat, CGFloat)
    ) -> NSColor {
        NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let c = isDark ? dark : light
            return NSColor(srgbRed: c.0, green: c.1, blue: c.2, alpha: c.3)
        }
    }

    private static func dynamicColor(
        light: (CGFloat, CGFloat, CGFloat, CGFloat),
        dark: (CGFloat, CGFloat, CGFloat, CGFloat)
    ) -> Color {
        Color(nsColor: dynamicNSColor(light: light, dark: dark))
    }

    // Adaptive Swiss-studio porcelain (Light) & deep slate-ink (Dark)
    static let nsCanvas = dynamicNSColor(light: (0.969, 0.965, 0.953, 1), dark: (0.071, 0.078, 0.090, 1))
    static let nsSurface = dynamicNSColor(light: (1.000, 1.000, 1.000, 1), dark: (0.094, 0.106, 0.125, 1))
    static let nsInk = dynamicNSColor(light: (0.082, 0.090, 0.102, 1), dark: (0.949, 0.953, 0.961, 1))
    static let nsInkSecondary = dynamicNSColor(light: (0.341, 0.361, 0.400, 1), dark: (0.608, 0.635, 0.682, 1))
    static let nsTeal = dynamicNSColor(light: (0.025, 0.415, 0.397, 1), dark: (0.420, 0.860, 0.790, 1))
    static let nsChat = dynamicNSColor(light: (0.275, 0.337, 0.784, 1), dark: (0.506, 0.549, 0.973, 1))
    static let nsCode = dynamicNSColor(light: (0.722, 0.412, 0.078, 1), dark: (0.961, 0.651, 0.231, 1))
    static let nsRaw = dynamicNSColor(light: (0.427, 0.298, 0.620, 1), dark: (0.702, 0.616, 0.859, 1))
    static let nsInlineCodeBg = dynamicNSColor(light: (0.933, 0.925, 0.906, 1), dark: (0.145, 0.165, 0.196, 1))

    static let canvas = Color(nsColor: nsCanvas)
    static let surface = Color(nsColor: nsSurface)
    static let surfaceSubtle = dynamicColor(light: (0.937, 0.929, 0.910, 1), dark: (0.129, 0.145, 0.173, 1))
    static let border = dynamicColor(light: (0.898, 0.886, 0.863, 1), dark: (0.153, 0.173, 0.208, 1))
    static let borderStrong = dynamicColor(light: (0.831, 0.816, 0.780, 1), dark: (0.216, 0.243, 0.294, 1))

    static let ink = Color(nsColor: nsInk)
    static let inkSecondary = Color(nsColor: nsInkSecondary)
    static let inkTertiary = dynamicColor(light: (0.529, 0.553, 0.596, 1), dark: (0.427, 0.455, 0.510, 1))

    static let midnight = Color(red: 0.067, green: 0.125, blue: 0.192)
    static let gold = Color(red: 0.96, green: 0.80, blue: 0.51)
    static let teal = Color(nsColor: nsTeal)
    static let live = dynamicColor(light: (0.102, 0.498, 0.353, 1), dark: (0.290, 0.871, 0.627, 1))
    static let liveButtonBg = dynamicColor(light: (0.102, 0.498, 0.353, 1), dark: (0.114, 0.541, 0.384, 1))
    static let chat = Color(nsColor: nsChat)
    static let chatButtonBg = dynamicColor(light: (0.275, 0.337, 0.784, 1), dark: (0.322, 0.384, 0.831, 1))
    static let code = Color(nsColor: nsCode)
    static let raw = Color(nsColor: nsRaw)
    static let danger = dynamicColor(light: (0.769, 0.204, 0.176, 1), dark: (0.941, 0.392, 0.361, 1))
    static let archiveSlate = dynamicColor(light: (0.322, 0.357, 0.420, 1), dark: (0.263, 0.298, 0.365, 1))
    static let userBubble = dynamicColor(light: (0.937, 0.925, 0.902, 1), dark: (0.133, 0.153, 0.188, 1))
    static let userBubbleBorder = dynamicColor(light: (0.886, 0.871, 0.839, 1), dark: (0.184, 0.208, 0.259, 1))
    static let codeBlockBg = dynamicColor(light: (0.953, 0.949, 0.933, 1), dark: (0.078, 0.090, 0.106, 1))
    static let toastBg = dynamicColor(light: (0.106, 0.118, 0.141, 1), dark: (0.149, 0.169, 0.208, 1))

    static func modeColor(_ mode: ThinkMode) -> Color {
        switch mode {
        case .think: return chat
        case .build: return code
        case .raw: return raw
        }
    }

    struct FolderTagStyle {
        let fg: Color
        let bg: Color
        let dot: Color
    }

    private struct RGB {
        let r: CGFloat
        let g: CGFloat
        let b: CGFloat
    }

    private static let folderSwatches: [(light: RGB, dark: RGB)] = [
        (RGB(r: 0.145, g: 0.388, b: 0.922), RGB(r: 0.376, g: 0.647, b: 0.980)),
        (RGB(r: 0.051, g: 0.580, b: 0.533), RGB(r: 0.176, g: 0.831, b: 0.749)),
        (RGB(r: 0.706, g: 0.325, b: 0.035), RGB(r: 0.984, g: 0.749, b: 0.141)),
        (RGB(r: 0.745, g: 0.094, b: 0.365), RGB(r: 0.957, g: 0.447, b: 0.714)),
        (RGB(r: 0.486, g: 0.227, b: 0.929), RGB(r: 0.655, g: 0.545, b: 0.980)),
        (RGB(r: 0.761, g: 0.255, b: 0.047), RGB(r: 0.984, g: 0.573, b: 0.235)),
        (RGB(r: 0.082, g: 0.502, b: 0.239), RGB(r: 0.290, g: 0.871, b: 0.502)),
        (RGB(r: 0.012, g: 0.412, b: 0.631), RGB(r: 0.220, g: 0.741, b: 0.973)),
        (RGB(r: 0.725, g: 0.110, b: 0.110), RGB(r: 0.973, g: 0.443, b: 0.443)),
        (RGB(r: 0.263, g: 0.220, b: 0.792), RGB(r: 0.506, g: 0.549, b: 0.973)),
        (RGB(r: 0.302, g: 0.486, b: 0.059), RGB(r: 0.639, g: 0.902, b: 0.208)),
        (RGB(r: 0.635, g: 0.110, b: 0.686), RGB(r: 0.910, g: 0.475, b: 0.976)),
    ]

    static func folderColorIndex(for rawName: String) -> Int? {
        let clean = rawName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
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
        let fg = dynamicColor(light: (pair.light.r, pair.light.g, pair.light.b, 1),
                              dark: (pair.dark.r, pair.dark.g, pair.dark.b, 1))
        let bg = dynamicColor(light: (pair.light.r, pair.light.g, pair.light.b, 0.11),
                              dark: (pair.dark.r, pair.dark.g, pair.dark.b, 0.16))
        return FolderTagStyle(fg: fg, bg: bg, dot: fg)
    }
}

@MainActor
enum ThinkHaptics {
    static func success() {
        guard WandTaps.shared.feels else { return }
        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .default)
    }
    static func warning() {
        guard WandTaps.shared.feels else { return }
        NSHapticFeedbackManager.defaultPerformer.perform(.levelChange, performanceTime: .default)
    }
}

/// Vector mark rendering Dereks Wand's crescent bare `(` + wand + sparkles + period dot.
struct WandAppMark: View {
    let size: CGFloat

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: [
                            Color(red: 0.11, green: 0.23, blue: 0.27),
                            Color(red: 0.05, green: 0.10, blue: 0.15),
                        ],
                        startPoint: .topTrailing,
                        endPoint: .bottomLeading
                    )
                )
                .frame(width: size, height: size)

            Canvas { ctx, s in
                let w = s.width
                let h = s.height

                // Bare `(` crescent on left
                var paren = Path()
                paren.move(to: CGPoint(x: w * 0.44, y: h * 0.15))
                paren.addQuadCurve(to: CGPoint(x: w * 0.45, y: h * 0.85), control: CGPoint(x: w * 0.08, y: h * 0.50))
                paren.addQuadCurve(to: CGPoint(x: w * 0.44, y: h * 0.15), control: CGPoint(x: w * 0.20, y: h * 0.50))
                ctx.fill(paren, with: .color(Color(red: 0.94, green: 0.96, blue: 0.90)))

                // Angled wand
                var wand = Path()
                wand.move(to: CGPoint(x: w * 0.37, y: h * 0.70))
                wand.addLine(to: CGPoint(x: w * 0.62, y: h * 0.43))
                ctx.stroke(
                    wand,
                    with: .color(Color(red: 0.96, green: 0.95, blue: 0.88)),
                    style: StrokeStyle(lineWidth: size * 0.08, lineCap: .round)
                )

                // Gold 4-point star
                func fourPointStar(cx: CGFloat, cy: CGFloat, r: CGFloat) -> Path {
                    var p = Path()
                    p.move(to: CGPoint(x: cx, y: cy - r))
                    p.addQuadCurve(to: CGPoint(x: cx + r, y: cy), control: CGPoint(x: cx + r * 0.16, y: cy - r * 0.16))
                    p.addQuadCurve(to: CGPoint(x: cx, y: cy + r), control: CGPoint(x: cx + r * 0.16, y: cy + r * 0.16))
                    p.addQuadCurve(to: CGPoint(x: cx - r, y: cy), control: CGPoint(x: cx - r * 0.16, y: cy + r * 0.16))
                    p.addQuadCurve(to: CGPoint(x: cx, y: cy - r), control: CGPoint(x: cx - r * 0.16, y: cy - r * 0.16))
                    return p
                }

                ctx.fill(fourPointStar(cx: w * 0.67, cy: h * 0.30, r: w * 0.16),
                         with: .color(Color(red: 0.99, green: 0.84, blue: 0.54)))
                ctx.fill(fourPointStar(cx: w * 0.47, cy: h * 0.39, r: w * 0.08),
                         with: .color(Color(red: 0.49, green: 0.88, blue: 0.82)))

                // Period dot (`word.`)
                let dotR = w * 0.045
                ctx.fill(Path(ellipseIn: CGRect(x: w * 0.73, y: h * 0.49, width: dotR, height: dotR)),
                         with: .color(Color(red: 0.98, green: 0.96, blue: 0.89)))
            }
            .frame(width: size, height: size)
        }
    }
}

import AppKit

/// Note background colours of the built-in themes, for places that have no
/// WebView to ask (the note list shows notes whose window was never opened).
enum ThemeColors {
    /// Reads `--chirami-bg` of every theme in `css`. Each theme is written twice,
    /// first for light and then for dark mode.
    static func paperColors(inCSS css: String) -> [String: NSColor] {
        let pattern = #/\[data-chirami-theme="([\w-]+)"\]\s*\{\s*--chirami-bg:\s*rgb\((\d+),\s*(\d+),\s*(\d+)\)/#
        var variants: [String: [NSColor]] = [:]
        for match in css.matches(of: pattern) {
            guard let red = Double(match.2), let green = Double(match.3), let blue = Double(match.4) else { continue }
            variants[String(match.1), default: []]
                .append(NSColor(red: red / 255, green: green / 255, blue: blue / 255, alpha: 1))
        }
        return variants.compactMapValues { colors in
            guard let light = colors.first, let dark = colors.last else { return nil }
            return NSColor(name: nil) { appearance in
                appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            }
        }
    }

    private static let builtIn: [String: NSColor] = {
        guard let url = Bundle.main.url(forResource: "chirami-default", withExtension: "css"),
              let css = try? String(contentsOf: url, encoding: .utf8) else { return [:] }
        return paperColors(inCSS: css)
    }()

    /// The colour in `appearance`: notes can have another one than the menu they are listed in.
    @MainActor
    static func builtInPaperColor(theme: String?, appearance: NSAppearance?) -> NSColor {
        let color = theme.flatMap { builtIn[$0] } ?? NoteWindowController.defaultPanelBackground
        var resolved = color
        appearance?.performAsCurrentDrawingAppearance {
            resolved = NSColor(cgColor: color.cgColor) ?? color
        }
        return resolved
    }

    /// `text` mixed into `background` just far enough to reach `contrast` (WCAG 2 ratio), so that
    /// labels are equally strong on every note. A text colour that cannot reach it is returned as it is.
    static func mix(_ text: NSColor, into background: NSColor, contrast: Double) -> NSColor {
        guard let text = text.usingColorSpace(.sRGB)?.withAlphaComponent(1),
              let background = background.usingColorSpace(.sRGB)?.withAlphaComponent(1) else { return text }
        for fraction in stride(from: 0.02, to: 1, by: 0.02) {
            // Not `blended(withFraction:of:)`: it mixes in another colour space, and the
            // components of its result are not sRGB.
            let channel = { (keyPath: KeyPath<NSColor, CGFloat>) in
                background[keyPath: keyPath] * (1 - fraction) + text[keyPath: keyPath] * fraction
            }
            let color = NSColor(
                srgbRed: channel(\.redComponent), green: channel(\.greenComponent), blue: channel(\.blueComponent), alpha: 1)
            if contrastRatio(color, background) >= contrast { return color }
        }
        return text
    }

    /// WCAG 2 contrast ratio (1–21) of two opaque sRGB colours.
    static func contrastRatio(_ first: NSColor, _ second: NSColor) -> Double {
        let luminances = [first, second].map { color in
            let linear = [color.redComponent, color.greenComponent, color.blueComponent]
                .map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
            return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
        }
        return (max(luminances[0], luminances[1]) + 0.05) / (min(luminances[0], luminances[1]) + 0.05)
    }

    static func isDark(_ color: NSColor) -> Bool {
        guard let color = color.usingColorSpace(.sRGB) else { return false }
        return 0.299 * color.redComponent + 0.587 * color.greenComponent + 0.114 * color.blueComponent < 0.5
    }

    /// The system appearance whose text is readable on `background`; nil for a colour that itself depends on it.
    static func appearance(on background: NSColor) -> NSAppearance? {
        guard background.type == .componentBased else { return nil }
        return NSAppearance(named: isDark(background) ? .darkAqua : .aqua)
    }
}

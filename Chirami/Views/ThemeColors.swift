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

    /// The system appearance whose text is readable on `background`; nil for a colour that itself depends on it.
    static func appearance(on background: NSColor) -> NSAppearance? {
        guard background.type == .componentBased, let color = background.usingColorSpace(.sRGB) else { return nil }
        let brightness = 0.299 * color.redComponent + 0.587 * color.greenComponent + 0.114 * color.blueComponent
        return NSAppearance(named: brightness < 0.5 ? .darkAqua : .aqua)
    }
}

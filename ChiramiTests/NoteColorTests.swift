import AppKit
import Testing
import WebKit
@testable import Chirami

@Suite("Note colors")
struct NoteColorTests {
    private static let defaultCSS: String = {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Chirami/Resources/chirami-default.css")
        return (try? String(contentsOf: url, encoding: .utf8)) ?? ""
    }()

    private func rgb(_ color: NSColor?, _ appearance: NSAppearance.Name) -> [Int]? {
        guard let color, let appearance = NSAppearance(named: appearance) else { return nil }
        var result: [Int]?
        appearance.performAsCurrentDrawingAppearance {
            guard let srgb = color.usingColorSpace(.sRGB) else { return }
            result = [srgb.redComponent, srgb.greenComponent, srgb.blueComponent].map { Int(($0 * 255).rounded()) }
        }
        return result
    }

    @Test("reads the light and dark background of every built-in theme")
    func builtInThemes() {
        let colors = ThemeColors.paperColors(inCSS: Self.defaultCSS)
        #expect(Set(colors.keys) == ["yellow", "blue", "green", "pink", "purple", "gray"])
        #expect(rgb(colors["blue"], .aqua) == [184, 224, 255])
        #expect(rgb(colors["blue"], .darkAqua) == [38, 56, 77])
    }

    @Test("picks title bar text that is readable on the note")
    func titlebarAppearance() {
        #expect(ThemeColors.appearance(on: NSColor(red: 0.15, green: 0.16, blue: 0.13, alpha: 0.9))?.name == .darkAqua)
        #expect(ThemeColors.appearance(on: NSColor(red: 1, green: 0.96, blue: 0.72, alpha: 0.9))?.name == .aqua)
        #expect(ThemeColors.appearance(on: NSColor(name: nil) { _ in .white }) == nil)
    }

    @Test("resolves every CSS colour notation", arguments: [
        ("#272822", [39, 40, 34]),
        ("rgb(39, 40, 34)", [39, 40, 34]),
        ("hsl(120, 100%, 50%)", [0, 255, 0]),
        ("white", [255, 255, 255]),
        ("color-mix(in srgb, #000 50%, #fff)", [128, 128, 128]),
        ("var(--base)", [16, 32, 48]),
        ("not-a-color", nil),
    ] as [(String, [Double]?)])
    @MainActor
    func backgroundColorScript(value: String, expected: [Double]?) async throws {
        let webView = WKWebView(frame: .zero)
        let loaded = NavigationWaiter()
        webView.navigationDelegate = loaded
        webView.loadHTMLString("<style>:root { --base: #102030; --chirami-bg: \(value); }</style>", baseURL: nil)
        await loaded.wait()
        let result: [Double]? = try await withCheckedThrowingContinuation { continuation in
            webView.evaluateJavaScript(NoteWebView.backgroundColorScript) { result, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: result as? [Double]) }
            }
        }
        #expect(result == expected)
    }
}

@MainActor
private final class NavigationWaiter: NSObject, WKNavigationDelegate {
    private var continuation: CheckedContinuation<Void, Never>?

    func wait() async {
        await withCheckedContinuation { continuation = $0 }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        continuation?.resume()
        continuation = nil
    }
}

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
        #expect(rgb(colors["blue"], .aqua) == [207, 235, 255])
        #expect(rgb(colors["blue"], .darkAqua) == [28, 44, 57])
    }

    @Test("notes without a theme start in the yellow of the built-in themes")
    @MainActor
    func defaultBackground() {
        let yellow = ThemeColors.paperColors(inCSS: Self.defaultCSS)["yellow"]
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            #expect(rgb(NoteWindowController.defaultPanelBackground, appearance) == rgb(yellow, appearance))
        }
    }

    @Test("mixes labels just far enough to be readable on any note", arguments: [
        (NSColor.black, NSColor.white), (.white, .black),
        (NSColor(red: 0.19, green: 0.17, blue: 0.09, alpha: 1), NSColor(red: 1, green: 0.96, blue: 0.74, alpha: 1)),
        (NSColor(red: 0.97, green: 0.97, blue: 0.95, alpha: 1), NSColor(red: 0.15, green: 0.16, blue: 0.13, alpha: 0.5)),
    ])
    func labelContrast(text: NSColor, paper: NSColor) throws {
        let background = try #require(paper.usingColorSpace(.sRGB)?.withAlphaComponent(1))
        for contrast in [3, 4.5, 7] {
            let label = try #require(ThemeColors.mix(text, into: paper, contrast: contrast).usingColorSpace(.sRGB))
            #expect((contrast...contrast + 0.8).contains(ThemeColors.contrastRatio(label, background)))
        }
    }

    @Test("keeps a text colour that is weaker than the wanted contrast")
    func weakText() {
        let gray = NSColor(red: 0.7, green: 0.7, blue: 0.7, alpha: 1)
        #expect(ThemeColors.mix(gray, into: .white, contrast: 4.5) == gray)
    }

    @Test("blurs what is behind the paper only when it shows through")
    @MainActor
    func paperOpacity() {
        #expect(NotePaperView.sheetOpacity(0.9, reduceTransparency: false) == 0.9)
        #expect(NotePaperView.sheetOpacity(0.9, reduceTransparency: true) == 1)
        #expect(NotePaperView.needsBlur(sheetOpacity: 0.9))
        #expect(!NotePaperView.needsBlur(sheetOpacity: 1))
        #expect(!NotePaperView.needsBlur(sheetOpacity: 0))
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
    func noteColorsScript(value: String, expected: [Double]?) async throws {
        let page = await Page(html: "<style>:root { --base: #102030; --chirami-bg: \(value); --chirami-text: #fff; }</style>")
        let result = try await page.evaluate(NoteWebView.noteColorsScript) as? [String: [Double]]
        #expect(result?["paper"] == expected)
        #expect(result?["text"] == [255, 255, 255])
    }

    @Test("text of every built-in theme is readable", arguments: [NSAppearance.Name.aqua, .darkAqua])
    @MainActor
    func builtInContrast(appearance: NSAppearance.Name) async throws {
        let page = await Page(html: "<style>\(Self.defaultCSS)</style>", appearance: appearance)
        let ratios = try #require(try await page.evaluate(Self.contrastScript) as? [String: Double])
        #expect(ratios.count == 7 * 13)
        for (name, ratio) in ratios {
            #expect(ratio >= (name.hasSuffix("/text") ? 10.5 : 4.5), "\(name)")
        }
    }

    /// Contrast of the text colours of each theme (and of no theme) with what they are written on.
    private static let contrastScript = """
    (() => {
      const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
      const probe = document.body.appendChild(document.createElement("i"));
      const paint = (...layers) => {
        for (const layer of layers) {
          probe.style.color = `var(--chirami-${layer})`;
          context.fillStyle = getComputedStyle(probe).color;
          context.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, (value) => {
          const c = value / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const syntax = ["keyword", "string", "string2", "number", "comment", "type", "property", "atom"];
      const pairs = [
        ["text", "bg"], ["link", "bg"], ["muted", "bg"], ["muted", "bg", "surface-raised"],
        ["code", "bg", "code-bg"], ...syntax.map((name) => [`syntax-${name}`, "bg", "code-bg"]),
      ];
      const ratios = {};
      for (const theme of ["", "yellow", "blue", "green", "pink", "purple", "gray"]) {
        if (theme) document.documentElement.dataset.chiramiTheme = theme;
        for (const [text, ...below] of pairs) {
          const [high, low] = [paint(...below, text), paint(...below)].sort((a, b) => b - a);
          ratios[`${theme} ${below.join("+")}/${text}`] = (high + 0.05) / (low + 0.05);
        }
      }
      return ratios;
    })()
    """
}

/// A loaded page to run scripts in.
@MainActor
private final class Page: NSObject, WKNavigationDelegate {
    private let webView = WKWebView(frame: .zero)
    private var continuation: CheckedContinuation<Void, Never>?

    init(html: String, appearance: NSAppearance.Name = .aqua) async {
        super.init()
        webView.appearance = NSAppearance(named: appearance)
        webView.navigationDelegate = self
        await withCheckedContinuation {
            continuation = $0
            webView.loadHTMLString(html, baseURL: nil)
        }
    }

    func evaluate(_ script: String) async throws -> Any? {
        try await withCheckedThrowingContinuation { continuation in
            webView.evaluateJavaScript(script) { result, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: result) }
            }
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        continuation?.resume()
        continuation = nil
    }
}

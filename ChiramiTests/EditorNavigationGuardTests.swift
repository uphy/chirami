import Foundation
import Testing
import WebKit
@testable import Chirami

/// Runs in a WebView that is in no window, on a page made for the test. A navigation
/// that is not blocked goes to another local file, so nothing needs the network.
@Suite("EditorNavigationGuard")
@MainActor
struct EditorNavigationGuardTests {
    @Test("the page stays when something tries to replace it", arguments: [
        "document.getElementById('link').click()",
        "document.getElementById('svg').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))",
        "document.getElementById('self').click()",
        "location.href = 'other.html'",
        "document.getElementById('form').submit()",
        "window.open('other.html', '_self')",
    ])
    func staysOnPage(script: String) async throws {
        let editor = try await GuardedPage()
        try await editor.run("window.mark = 1; \(script)")
        // Frames load after the attempt above, so by then it has been decided.
        try await editor.run("addFrame('frame.html')")
        try await editor.waitUntil("window.frameLoaded === true")
        #expect(try await editor.isTrue("window.mark === 1 && document.title === 'editor'"))
    }

    @Test("the page can be loaded again")
    func reloads() async throws {
        let editor = try await GuardedPage()
        try await editor.run("window.mark = 1; location.reload()")
        try await editor.waitUntil("window.mark === undefined && document.title === 'editor'")
    }

    @Test("a script can change the fragment")
    func fragment() async throws {
        let editor = try await GuardedPage()
        try await editor.run("window.mark = 1; location.hash = 'there'")
        try await editor.waitUntil("location.hash === '#there' && window.mark === 1")
    }
}

@MainActor
private final class GuardedPage {
    private let webView = WKWebView(frame: .zero)
    private let navigationGuard = EditorNavigationGuard()
    private let directory: URL

    init() async throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("EditorNavigationGuard;\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        // URL(fileURLWithPath:) keeps the ";" that WebKit reports as "%3B".
        let page = URL(fileURLWithPath: directory.path + "/index.html")
        try """
        <!DOCTYPE html><title>editor</title>
        <a id="link" href="other.html">x</a><a id="self" href="index.html">x</a>
        <svg><a id="svg" href="other.html"><rect width="9" height="9"/></a></svg>
        <form id="form" action="other.html"></form>
        <script>
        function addFrame(src) {
          const frame = document.createElement("iframe");
          frame.onload = () => { window.frameLoaded = true; };
          frame.src = src;
          document.body.append(frame);
        }
        </script>
        """.write(to: page, atomically: true, encoding: .utf8)
        for name in ["other", "frame"] {
            try "<title>\(name)</title>".write(to: directory.appendingPathComponent("\(name).html"), atomically: true, encoding: .utf8)
        }
        navigationGuard.load(page, in: webView)
        try await waitUntil("document.title === 'editor' && document.readyState === 'complete'")
    }

    deinit {
        try? FileManager.default.removeItem(at: directory)
    }

    func run(_ script: String) async throws {
        _ = try await webView.evaluateJavaScript("\(script); 0")
    }

    func isTrue(_ condition: String) async throws -> Bool {
        try await webView.evaluateJavaScript(condition) as? Bool ?? false
    }

    func waitUntil(_ condition: String) async throws {
        for _ in 0..<500 {
            // Fails while a page is being replaced.
            if (try? await isTrue(condition)) == true { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        Issue.record("never became true: \(condition)")
    }
}

import WebKit
import os

/// Keeps a WebView on the editor page.
///
/// The note lives in that page, so following a link in place would replace the
/// note with a web site. Links are opened by the `openLink` bridge message; a
/// navigation that gets here is cancelled and not opened, because a click may
/// already have sent that message.
@MainActor
final class EditorNavigationGuard: NSObject, WKNavigationDelegate {
    private let logger = Logger(subsystem: "io.github.uphy.Chirami", category: "EditorNavigationGuard")
    private var page: URL?

    /// Loads the editor page and keeps `webView` on it from then on.
    /// `webView` does not retain the guard; the caller has to.
    func load(_ page: URL, in webView: WKWebView) {
        self.page = page
        webView.navigationDelegate = self
        webView.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
        // Frames inside the page (Excalidraw embeds) do not replace it.
        if let frame = navigationAction.targetFrame, !frame.isMainFrame {
            decisionHandler(.allow)
            return
        }
        let url = navigationAction.request.url
        if navigationAction.targetFrame != nil,
           navigationAction.navigationType != .linkActivated,
           let page, let url, Self.isSamePage(url, page) {
            decisionHandler(.allow)
            return
        }
        logger.debug("Blocked navigation to \(url?.absoluteString ?? "nil")")
        decisionHandler(.cancel)
    }

    /// Ignores the fragment. Compares decoded paths, because WebKit may escape
    /// characters that a URL made from a file path does not.
    private static func isSamePage(_ url: URL, _ page: URL) -> Bool {
        url.isFileURL && url.path == page.path && url.query == page.query
    }
}

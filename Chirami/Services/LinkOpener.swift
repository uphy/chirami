import AppKit
import os

/// Opens the links of a note. Every `openLink` bridge message ends up here.
///
/// Opening a `file:` URL is the same as double-clicking the file, which runs it
/// when it is an app or a script, and a rendered link does not show where it
/// goes. Those links are only shown in Finder.
@MainActor
struct LinkOpener {
    private static let logger = Logger(subsystem: "io.github.uphy.Chirami", category: "LinkOpener")

    var openURL: (URL) -> Void = { NSWorkspace.shared.open($0) }
    var revealInFinder: (URL) -> Void = { NSWorkspace.shared.activateFileViewerSelecting([$0]) }
    var beep: () -> Void = { NSSound.beep() }

    func open(_ url: URL) {
        guard url.isFileURL else {
            openURL(url)
            return
        }
        guard let path = Self.localPath(of: url) else {
            Self.logger.warning("file link is not a path on this Mac: \(url.absoluteString, privacy: .public)")
            beep()
            return
        }
        guard let item = Self.existingItem(atPath: path) else {
            Self.logger.warning("file link target not found: \(path, privacy: .public)")
            beep()
            return
        }
        Self.logger.debug("revealing file link: \(item.path, privacy: .public)")
        revealInFinder(item)
    }

    /// Nil for a path on another host, which must not be looked up, and for a
    /// relative path, which has nothing to be relative to.
    private static func localPath(of url: URL) -> String? {
        let host = url.host(percentEncoded: false) ?? ""
        guard host.isEmpty || host.lowercased() == "localhost" else { return nil }
        return url.path.hasPrefix("/") ? url.path : nil
    }

    /// The item itself, never what it points to: a symlink is shown where it is,
    /// even when it is broken. Only the folder is resolved, which also removes
    /// ".." the way the file system does.
    private static func existingItem(atPath path: String) -> URL? {
        let name = (path as NSString).lastPathComponent
        if ["/", ".", ".."].contains(name) {
            return realPath(path).map { URL(fileURLWithPath: $0, isDirectory: true) }
        }
        guard let folder = realPath((path as NSString).deletingLastPathComponent) else { return nil }
        let itemPath = (folder as NSString).appendingPathComponent(name)
        // Does not follow a symlink, unlike fileExists(atPath:).
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: itemPath) else { return nil }
        // Without isDirectory, URL would follow the symlink to find out.
        return URL(fileURLWithPath: itemPath, isDirectory: attributes[.type] as? FileAttributeType == .typeDirectory)
    }

    private static func realPath(_ path: String) -> String? {
        guard let resolved = realpath(path, nil) else { return nil }
        defer { free(resolved) }
        return String(cString: resolved)
    }
}

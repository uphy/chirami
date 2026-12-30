import Foundation
import Testing
@testable import Chirami

/// Records what would be opened or shown; nothing reaches NSWorkspace.
@Suite("LinkOpener")
@MainActor
final class LinkOpenerTests {
    private enum Action: Equatable {
        case open(String)
        case reveal(String)
        case beep
    }

    private let root: String

    init() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("LinkOpener-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let resolved = try #require(realpath(directory.path, nil))
        defer { free(resolved) }
        root = String(cString: resolved)
    }

    deinit {
        try? FileManager.default.removeItem(atPath: root)
    }

    /// Takes a string, as the bridge does.
    private func actions(for link: String) throws -> [Action] {
        var actions: [Action] = []
        let opener = LinkOpener(
            openURL: { actions.append(.open($0.absoluteString)) },
            revealInFinder: { actions.append(.reveal($0.path)) },
            beep: { actions.append(.beep) }
        )
        opener.open(try #require(URL(string: link)))
        return actions
    }

    private func makeFile(_ name: String, contents: Data = Data()) throws {
        try contents.write(to: URL(fileURLWithPath: "\(root)/\(name)"))
    }

    private func makeFolder(_ name: String) throws {
        try FileManager.default.createDirectory(atPath: "\(root)/\(name)", withIntermediateDirectories: true)
    }

    private func makeSymlink(_ name: String, to target: String) throws {
        try FileManager.default.createSymbolicLink(atPath: "\(root)/\(name)", withDestinationPath: target)
    }

    @Test("other URLs are opened as they are", arguments: [
        "https://example.com/a?b=c#d",
        "http://example.com",
        "mailto:someone@example.com",
        "obsidian://open?vault=v&file=f",
        "smb://server/share",
    ])
    func otherSchemes(link: String) throws {
        #expect(try actions(for: link) == [.open(link)])
    }

    @Test("files, scripts, folders, and apps are shown, not opened")
    func reveals() throws {
        try makeFile("note.txt")
        try makeFile("run.command")
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: "\(root)/run.command")
        try makeFolder("folder")
        try makeFolder("Some.app/Contents")
        for name in ["note.txt", "run.command", "folder", "Some.app"] {
            #expect(try actions(for: "file://\(root)/\(name)") == [.reveal("\(root)/\(name)")])
        }
        #expect(try actions(for: "file://\(root)/folder/") == [.reveal("\(root)/folder")])
    }

    @Test("a symlink is shown itself, even when it is broken")
    func symlinks() throws {
        try makeFolder("Some.app")
        try makeSymlink("link", to: "\(root)/Some.app")
        try makeSymlink("broken", to: "\(root)/missing")
        for name in ["link", "broken"] {
            #expect(try actions(for: "file://\(root)/\(name)") == [.reveal("\(root)/\(name)")])
        }
        #expect(try actions(for: "file://\(root)/link/") == [.reveal("\(root)/link")])
    }

    @Test("a Finder alias is shown itself")
    func alias() throws {
        try makeFolder("Some.app")
        let bookmark = try URL(fileURLWithPath: "\(root)/Some.app")
            .bookmarkData(options: .suitableForBookmarkFile, includingResourceValuesForKeys: nil, relativeTo: nil)
        let alias = URL(fileURLWithPath: "\(root)/alias")
        try URL.writeBookmarkData(bookmark, to: alias)
        #expect(try alias.resourceValues(forKeys: [.isAliasFileKey]).isAliasFile == true)
        #expect(try actions(for: "file://\(root)/alias") == [.reveal("\(root)/alias")])
    }

    @Test("a missing target beeps")
    func missing() throws {
        #expect(try actions(for: "file://\(root)/missing") == [.beep])
        #expect(try actions(for: "file://\(root)/missing/deeper") == [.beep])
    }

    @Test("every spelling of a local file URL is recognised", arguments: [
        "FILE://", "File://", "file:", "file://localhost", "FILE://LocalHost",
    ])
    func spellings(prefix: String) throws {
        try makeFile("note.txt")
        #expect(try actions(for: "\(prefix)\(root)/note.txt") == [.reveal("\(root)/note.txt")])
    }

    @Test("escaped and unescaped names are found", arguments: [
        ("a%20b.txt", "a b.txt"),
        ("a b.txt", "a b.txt"),
        ("%E8%AD%B0%E4%BA%8B%E9%8C%B2.txt", "議事録.txt"),
        ("議事録.txt", "議事録.txt"),
        ("a.txt?query#fragment", "a.txt"),
    ])
    func names(link: String, name: String) throws {
        try makeFile(name)
        #expect(try actions(for: "file://\(root)/\(link)") == [.reveal("\(root)/\(name)")])
    }

    @Test("\"..\" leads where the file system says")
    func parentFolders() throws {
        try makeFolder("a/b")
        try makeFile("a/note.txt")
        try makeFile("note.txt")
        try makeSymlink("link", to: "\(root)/a/b")
        #expect(try actions(for: "file://\(root)/a/../note.txt") == [.reveal("\(root)/note.txt")])
        #expect(try actions(for: "file://\(root)/a/%2E%2E/note.txt") == [.reveal("\(root)/note.txt")])
        #expect(try actions(for: "file://\(root)/link/../note.txt") == [.reveal("\(root)/a/note.txt")])
        #expect(try actions(for: "file://\(root)/a/b/..") == [.reveal("\(root)/a")])
    }

    @Test("another host is refused, even when the path exists here", arguments: [
        "server", "127.0.0.1", "[::1]", "localhost.example.com", "user@server:445",
    ])
    func otherHosts(host: String) throws {
        try makeFile("note.txt")
        #expect(try actions(for: "file://\(host)\(root)/note.txt") == [.beep])
    }

    @Test("a URL without a full path is refused", arguments: ["file:", "file://", "file:note.txt", "file:../note.txt", "file:///a%00b"])
    func noFullPath(link: String) throws {
        #expect(try actions(for: link) == [.beep])
    }
}

import AppKit
import Combine

/// The background of a note window: what is behind the window, blurred, under a
/// sheet in the note's colour. Without the blur, text behind the window shows
/// through as sharp as the text of the note.
final class NotePaperView: NSView {
    private let blur = NSVisualEffectView()
    private let sheet = Sheet()
    private var cancellables = Set<AnyCancellable>()

    /// What is written on the paper.
    var content: NSView? {
        didSet {
            oldValue?.removeFromSuperview()
            if let content { fill(with: content) }
        }
    }

    var color: NSColor { sheet.color }
    /// The configured opacity of the sheet, see `sheetOpacity`.
    private(set) var opacity: Double = 1

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        // Lets more of the colours behind the note through than the other materials,
        // so a lower `transparency` still makes a visible difference.
        blur.material = .fullScreenUI
        blur.blendingMode = .behindWindow
        // Notes float over other apps, so they are rarely in the active one.
        blur.state = .active
        fill(with: blur)
        fill(with: sheet)
        NSWorkspace.shared.notificationCenter
            .publisher(for: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.updateOpacity() }
            .store(in: &cancellables)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func set(color: NSColor, opacity: Double) {
        sheet.color = color
        self.opacity = opacity
        blur.appearance = ThemeColors.appearance(on: color)
        updateOpacity()
    }

    private func fill(with view: NSView) {
        view.frame = bounds
        view.autoresizingMask = [.width, .height]
        addSubview(view)
    }

    private func updateOpacity() {
        let opacity = Self.sheetOpacity(opacity, reduceTransparency: NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency)
        sheet.opacity = opacity
        blur.isHidden = !Self.needsBlur(sheetOpacity: opacity)
    }

    /// "Reduce transparency" in the system settings makes every note opaque.
    static func sheetOpacity(_ configured: Double, reduceTransparency: Bool) -> Double {
        reduceTransparency ? 1 : configured
    }

    /// An opaque sheet hides the blur, and `transparency: 0` asks for text without any background.
    static func needsBlur(sheetOpacity: Double) -> Bool {
        sheetOpacity > 0 && sheetOpacity < 1
    }
}

/// Paints the note colour. `updateLayer` runs again when the appearance changes,
/// which the default colour depends on.
private final class Sheet: NSView {
    var color: NSColor = .clear { didSet { needsDisplay = true } }
    var opacity: Double = 1 { didSet { needsDisplay = true } }

    override var wantsUpdateLayer: Bool { true }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func updateLayer() {
        layer?.backgroundColor = color.withAlphaComponent(opacity).cgColor
    }
}

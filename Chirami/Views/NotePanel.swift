import AppKit
import WebKit
import os

// MARK: - NotePanel

/// A floating NSPanel with minimal chrome for displaying a note.
class NotePanel: NSPanel {
    /// Set to false during app startup to prevent stealKeyFocus at the WindowServer level.
    /// AppKit checks canBecomeKey before asking SkyLight to steal key focus, so this
    /// prevents focus from being taken from the previously active app on launch.
    static var startupMode = true

    override var canBecomeKey: Bool { !Self.startupMode }
    override var canBecomeMain: Bool { true }

    private let paper = NotePaperView()
    /// Text colour of the note, known once its editor has loaded.
    private var noteTextColor: NSColor?
    private var closeButtonTrackingArea: NSTrackingArea?
    private var customTitleLabel: NSTextField?
    private var prevButton: NSButton?
    private var nextButton: NSButton?
    private var todayButton: NSButton?
    private var pinButton: NSButton?
    private var readOnlyIndicator: NSImageView?
    /// Pin state mirrored so titlebar hover can keep an active pin visible while
    /// fading out the inactive one, matching the close button's hover behaviour.
    private var isPinned = false
    private var isTitlebarHovered = false
    private var didLogTitlebarHierarchy = false
    private let logger = Logger(subsystem: "io.github.uphy.Chirami", category: "NotePanel")

    var onHideRequest: (() -> Void)?
    var onTogglePin: (() -> Void)?

    private var pinAction: (() -> Void)?

    @objc private func pinButtonTapped() { pinAction?() }

    override var title: String {
        didSet { customTitleLabel?.stringValue = title }
    }

    override func becomeKey() {
        super.becomeKey()
        // NSHostingView doesn't forward first responder to embedded views automatically.
        // For WKWebView, makeFirstResponder alone doesn't focus the DOM content —
        // call focus() to also trigger JS focus() on the CodeMirror editor.
        if let noteWebView = contentView?.firstDescendant(of: NoteWebView.self) {
            noteWebView.focus()
        }
        applyTitlebarColors()
    }

    override func resignKey() {
        super.resignKey()
        applyTitlebarColors()
    }

    // MARK: - Content and colours

    /// Shows `view` on the note's paper.
    func setContent(_ view: NSView) {
        if contentView !== paper { contentView = paper }
        paper.content = view
    }

    var paperColor: NSColor { paper.color }

    /// Colours the window like the note. `opacity` applies to the background only: the
    /// window's own alpha is reserved for the show/hide fade, so text never becomes translucent.
    func setPaper(color: NSColor, text: NSColor? = nil, opacity: Double) {
        isOpaque = false
        backgroundColor = .clear
        paper.set(color: color, opacity: opacity)
        noteTextColor = text ?? noteTextColor
        applyTitlebarColors()
    }

    func applyConfiguredAppearance() {
        let appearance = configuredAppearance()
        self.appearance = appearance
        contentView?.superview?.appearance = appearance
        applyTitlebarColors()
        contentView?.needsDisplay = true
        invalidateShadow()
        displayIfNeeded()
    }

    /// Draws the title and the buttons in the note's own text colour. Both are weaker while
    /// another window has the keyboard focus, so it shows which note takes the input. The
    /// title stays readable then (4.5), because several pinned notes are told apart by it.
    private func applyTitlebarColors() {
        fullWidthTitlebarView()?.appearance = ThemeColors.appearance(on: paperColor) ?? configuredAppearance()
        var title = NSColor.labelColor
        var button = NSColor.labelColor
        effectiveAppearance.performAsCurrentDrawingAppearance {
            let text = noteTextColor ?? (ThemeColors.isDark(paperColor) ? .white : .black)
            title = ThemeColors.mix(text, into: paperColor, contrast: isKeyWindow ? 7 : 4.5)
            button = ThemeColors.mix(text, into: paperColor, contrast: isKeyWindow ? 4.5 : 3)
        }
        customTitleLabel?.textColor = title
        readOnlyIndicator?.contentTintColor = button
        [prevButton, nextButton, todayButton, pinButton].forEach { $0?.contentTintColor = button }
    }

    /// Hide the system title and add a custom centered label in the titlebar.
    func centerTitle() {
        titleVisibility = .hidden

        guard let closeButton = standardWindowButton(.closeButton) else { return }
        logTitlebarHierarchyIfNeeded(closeButton: closeButton)

        guard let fullWidthView = fullWidthTitlebarView(startingAt: closeButton) else { return }

        let label = NSTextField(labelWithString: title)
        label.alignment = .center
        label.font = .systemFont(ofSize: 11.5, weight: .medium)
        label.lineBreakMode = .byTruncatingTail
        label.translatesAutoresizingMaskIntoConstraints = false

        fullWidthView.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: fullWidthView.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: closeButton.centerYAnchor),
            label.widthAnchor.constraint(lessThanOrEqualTo: fullWidthView.widthAnchor, constant: -60)
        ])

        customTitleLabel = label
        applyTitlebarColors()
    }

    /// Show a read-only indicator to the left of the centered title.
    /// Uses the `lock` SF Symbol so it matches the monochrome titlebar controls
    /// (pin / navigation chevrons) instead of a coloured emoji in the title text.
    func setupReadOnlyIndicator() {
        guard readOnlyIndicator == nil,
              let closeButton = standardWindowButton(.closeButton),
              let fullWidthView = fullWidthTitlebarView(startingAt: closeButton),
              let label = customTitleLabel else { return }

        let image = NSImage(systemSymbolName: "lock.fill", accessibilityDescription: "Read only")
        let imageView = NSImageView(image: image ?? NSImage())
        imageView.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 9, weight: .semibold)
        imageView.toolTip = "Read only"
        imageView.translatesAutoresizingMaskIntoConstraints = false
        imageView.setContentHuggingPriority(.required, for: .horizontal)

        fullWidthView.addSubview(imageView)
        NSLayoutConstraint.activate([
            imageView.centerYAnchor.constraint(equalTo: label.centerYAnchor),
            imageView.trailingAnchor.constraint(equalTo: label.leadingAnchor, constant: -4)
        ])

        readOnlyIndicator = imageView
        applyTitlebarColors()
    }

    /// Set up navigation buttons (◀ ▶ ●) in the titlebar for periodic/stream notes.
    /// - Parameter isStream: when true, the "jump to current" button is labeled
    ///   "Latest" instead of "Today" (stream-note-mode design: the Today button
    ///   becomes Latest for stream-mode notes).
    func setupNavigationButtons(
        target: AnyObject,
        prevAction: Selector,
        nextAction: Selector,
        todayAction: Selector,
        isStream: Bool = false
    ) {
        guard let closeButton = standardWindowButton(.closeButton) else { return }

        guard let fullWidthView = fullWidthTitlebarView(startingAt: closeButton) else { return }

        let prev = makeNavButton(symbolName: "chevron.left", action: prevAction, target: target)
        let next = makeNavButton(symbolName: "chevron.right", action: nextAction, target: target)
        let latest = makeNavButton(symbolName: "forward.end.fill", action: todayAction, target: target)
        latest.isHidden = true // hidden when showing latest
        latest.toolTip = isStream ? "Latest" : "Today"

        for button in [prev, next, latest] {
            fullWidthView.addSubview(button)
            button.centerYAnchor.constraint(equalTo: closeButton.centerYAnchor).isActive = true
        }

        if let label = customTitleLabel {
            prev.trailingAnchor.constraint(equalTo: label.leadingAnchor, constant: -4).isActive = true
            next.leadingAnchor.constraint(equalTo: label.trailingAnchor, constant: 4).isActive = true
            latest.leadingAnchor.constraint(equalTo: next.trailingAnchor, constant: 2).isActive = true
        }

        prevButton = prev
        nextButton = next
        todayButton = latest
        applyTitlebarColors()
    }

    /// Update navigation button enabled/hidden states.
    func updateNavigationState(hasPrevious: Bool, hasNext: Bool, isToday: Bool) {
        prevButton?.isEnabled = hasPrevious
        nextButton?.isEnabled = hasNext
        todayButton?.isHidden = isToday
    }

    /// Add a pin button to the right end of the titlebar.
    func setupPinButton(onToggle: @escaping () -> Void) {
        pinAction = onToggle
        onTogglePin = onToggle

        guard let closeButton = standardWindowButton(.closeButton) else { return }
        guard let fullWidthView = fullWidthTitlebarView(startingAt: closeButton) else { return }

        let button = makeNavButton(symbolName: "pin", action: #selector(pinButtonTapped), target: self)
        // Unpinned notes hide the pin until the titlebar is hovered, mirroring the
        // close button. A pinned note keeps it visible because that is state, not
        // an affordance.
        button.alphaValue = 0
        fullWidthView.addSubview(button)
        NSLayoutConstraint.activate([
            button.centerYAnchor.constraint(equalTo: closeButton.centerYAnchor),
            button.trailingAnchor.constraint(equalTo: fullWidthView.trailingAnchor, constant: -8)
        ])

        pinButton = button
        applyTitlebarColors()
    }

    /// Update the pin button icon to reflect pinned state.
    func updatePinState(isPinned: Bool) {
        self.isPinned = isPinned
        pinButton?.image = NSImage(systemSymbolName: isPinned ? "pin.fill" : "pin", accessibilityDescription: nil)
        pinButton?.alphaValue = isPinned || isTitlebarHovered ? 1 : 0
    }

    // MARK: - Show and hide

    /// Notes are shown and hidden many times a day, so the fades are only just long enough to be seen.
    private static let fadeInDuration = 0.12
    private static let fadeOutDuration = 0.08

    func fadeIn() {
        fade(to: 1, duration: Self.fadeInDuration)
    }

    func fadeOut(completion: @escaping () -> Void) {
        fade(to: 0, duration: Self.fadeOutDuration, completion: completion)
    }

    private func fade(to alpha: CGFloat, duration: TimeInterval, completion: (() -> Void)? = nil) {
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : duration
            animator().alphaValue = alpha
        }, completionHandler: {
            Task { @MainActor in completion?() }
        })
    }

    private func makeNavButton(symbolName: String, action: Selector, target: AnyObject) -> NSButton {
        let button = NSButton(frame: .zero)
        button.bezelStyle = .inline
        button.isBordered = false
        button.image = NSImage(systemSymbolName: symbolName, accessibilityDescription: nil)
        button.imagePosition = .imageOnly
        button.action = action
        button.target = target
        button.translatesAutoresizingMaskIntoConstraints = false
        button.setContentHuggingPriority(.required, for: .horizontal)
        button.controlSize = .small
        return button
    }

    private func configuredAppearance() -> NSAppearance? {
        switch AppConfig.shared.config.appearance?.mode ?? .auto {
        case .auto:
            return nil
        case .light:
            return NSAppearance(named: .aqua)
        case .dark:
            return NSAppearance(named: .darkAqua)
        }
    }

    private func fullWidthTitlebarView() -> NSView? {
        guard let closeButton = standardWindowButton(.closeButton) else { return nil }
        return fullWidthTitlebarView(startingAt: closeButton)
    }

    private func fullWidthTitlebarView(startingAt view: NSView) -> NSView? {
        var fullWidthView: NSView = view
        while let parent = fullWidthView.superview {
            fullWidthView = parent
            if parent.frame.width >= frame.width - 1 { break }
        }
        return fullWidthView
    }

    private func logTitlebarHierarchyIfNeeded(closeButton: NSButton) {
        guard !didLogTitlebarHierarchy else { return }
        guard ProcessInfo.processInfo.environment["CHIRAMI_DEBUG_TITLEBAR"] == "1" else { return }
        didLogTitlebarHierarchy = true

        logger.debug("[Titlebar] window=\(self.title, privacy: .public) frame=\(String(describing: self.frame), privacy: .public)")
        var current: NSView? = closeButton
        var level = 0
        while let view = current {
            let layerColor = view.layer?.backgroundColor.map { NSColor(cgColor: $0)?.description ?? "cgColor" } ?? "nil"
            logger.debug(
                """
                [Titlebar] level=\(level) type=\(String(describing: type(of: view)), privacy: .public) \
                frame=\(String(describing: view.frame), privacy: .public) \
                wantsLayer=\(view.wantsLayer) layerBg=\(layerColor, privacy: .public)
                """
            )
            current = view.superview
            level += 1
        }
        if let contentView {
            logger.debug("[Titlebar] contentView type=\(String(describing: type(of: contentView)), privacy: .public) frame=\(String(describing: contentView.frame), privacy: .public)")
            if let superview = contentView.superview {
                logger.debug("[Titlebar] contentSuperview type=\(String(describing: type(of: superview)), privacy: .public) frame=\(String(describing: superview.frame), privacy: .public)")
            }
        }
    }

    /// Hide the close button by default and show it on titlebar hover.
    func setupCloseButtonHover() {
        guard let closeButton = standardWindowButton(.closeButton),
              let titlebarView = closeButton.superview else { return }

        closeButton.alphaValue = 0

        let trackingArea = NSTrackingArea(
            rect: .zero,
            options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        titlebarView.addTrackingArea(trackingArea)
        closeButtonTrackingArea = trackingArea
    }

    override func performClose(_ sender: Any?) {
        onHideRequest?()
    }

    override func sendEvent(_ event: NSEvent) {
        let dragFlags = AppConfig.shared.data.dragModifierFlags
        if event.modifierFlags.contains(dragFlags) {
            // Handle modifier+drag for the entire window (not just titlebar)
            if event.type == .leftMouseDown {
                let initialMouseLocation = NSEvent.mouseLocation
                let initialOrigin = frame.origin
                NSCursor.closedHand.push()
                disableCursorRects()

                while true {
                    guard let next = nextEvent(matching: [.leftMouseUp, .leftMouseDragged]) else { break }
                    if next.type == .leftMouseUp { break }
                    let current = NSEvent.mouseLocation
                    setFrameOrigin(CGPoint(
                        x: initialOrigin.x + (current.x - initialMouseLocation.x),
                        y: initialOrigin.y + (current.y - initialMouseLocation.y)
                    ))
                }

                enableCursorRects()
                NSCursor.pop()
                return
            }
            // Show openHand cursor anywhere in the window while drag modifier is held
            if event.type == .mouseMoved {
                super.sendEvent(event)
                NSCursor.openHand.set()
                return
            }
        }
        if event.type == .keyDown {
            // Command+W (keyCode 13) hides the window
            if event.keyCode == 13,
               event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command {
                onHideRequest?()
                return
            }
            if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == [.command, .option],
               event.charactersIgnoringModifiers == "p" {
                onTogglePin?()
                return
            }
            // ESC key (keyCode 53) with no modifiers hides the window, unless:
            // - an input method is composing text: ESC belongs to the IME (cancel
            //   the composition), so deliver the event normally;
            // - a WebView overlay (Excalidraw), the search panel or the slash
            //   command menu is open, or text is selected: dispatch ESC to JS so it
            //   closes that / clears the selection first.
            // NOTE: otherwise do NOT call super.sendEvent for ESC; it triggers
            // cancelOperation:/performClose: which closes the panel regardless of
            // onHideRequest.
            if event.keyCode == 53 {
                let activeFlags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
                if activeFlags.isEmpty {
                    let webView = contentView?.firstDescendant(of: NoteWebView.self)
                    if let webView, webView.imeComposing {
                        super.sendEvent(event)
                    } else if let webView, webView.handlesEscapeInEditor {
                        webView.dispatchEscapeKey()
                    } else {
                        onHideRequest?()
                    }
                    return
                }
            }
        }
        super.sendEvent(event)
    }

    override func mouseEntered(with event: NSEvent) {
        isTitlebarHovered = true
        guard let closeButton = standardWindowButton(.closeButton) else {
            super.mouseEntered(with: event)
            return
        }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.15
            closeButton.animator().alphaValue = 1
            pinButton?.animator().alphaValue = 1
        }
    }

    override func mouseExited(with event: NSEvent) {
        isTitlebarHovered = false
        guard let closeButton = standardWindowButton(.closeButton) else {
            super.mouseExited(with: event)
            return
        }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.15
            closeButton.animator().alphaValue = 0
            if !isPinned { pinButton?.animator().alphaValue = 0 }
        }
    }
}

extension NSView {
    func firstDescendant<T: NSView>(of type: T.Type) -> T? {
        for subview in subviews {
            if let match = subview as? T { return match }
            if let found = subview.firstDescendant(of: type) { return found }
        }
        return nil
    }
}

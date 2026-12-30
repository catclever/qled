import AppKit
import QuartzCore

/// Floating HUD `NSPanel` for Qled.
/// Configured as a non-activating panel that joins all spaces and renders over full-screen apps
/// without triggering Space switches or polluting Cmd+Tab.
final class QledPanel: NSPanel, NSWindowDelegate {
    private let visualEffectView = NSVisualEffectView()
    var onBlurRequestSaveAndClose: (() -> Void)?
    var onEscapeRequestSaveAndClose: (() -> Void)?

    /// Suppress blur auto-close while performing initial presentation or internal focus changes.
    var isPresenting: Bool = false

    /// Guard against re-entrant blur notifications while already dismissing the panel.
    private var isDismissing: Bool = false

    /// Tracks the frontmost application active immediately before Qled was presented,
    /// so explicit dismiss (`Esc` / `Cmd+W` / force close) can seamlessly return focus.
    private var previousApp: NSRunningApplication?

    /// Qled Amber Gold (`#F59E0B`) refined 1pt micro-glow HUD border color.
    private static let amberGlowBorderColor: CGColor = NSColor(
        srgbRed: 245.0 / 255.0,
        green: 158.0 / 255.0,
        blue: 11.0 / 255.0,
        alpha: 0.35
    ).cgColor

    static let defaultSize = NSSize(width: 760, height: 520)

    init(contentViewController: NSViewController) {
        let initialRect = NSRect(origin: .zero, size: Self.defaultSize)
        super.init(
            contentRect: initialRect,
            styleMask: [.nonactivatingPanel, .titled, .fullSizeContentView, .closable, .resizable],
            backing: .buffered,
            defer: false
        )

        self.isFloatingPanel = true
        self.level = .floating
        self.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        self.hidesOnDeactivate = false
        self.isReleasedWhenClosed = false

        self.titleVisibility = .hidden
        self.titlebarAppearsTransparent = true
        self.isMovableByWindowBackground = true
        self.backgroundColor = .clear
        self.isOpaque = false
        self.hasShadow = true

        // Hide standard traffic-light buttons for a clean Quick Look HUD appearance
        self.standardWindowButton(.closeButton)?.isHidden = true
        self.standardWindowButton(.miniaturizeButton)?.isHidden = true
        self.standardWindowButton(.zoomButton)?.isHidden = true

        // Configure root NSVisualEffectView vibrancy container
        visualEffectView.frame = initialRect
        visualEffectView.autoresizingMask = [.width, .height]
        visualEffectView.material = .hudWindow
        visualEffectView.blendingMode = .behindWindow
        visualEffectView.state = .active
        visualEffectView.wantsLayer = true
        visualEffectView.layer?.cornerRadius = 14.0
        visualEffectView.layer?.cornerCurve = .continuous
        visualEffectView.layer?.masksToBounds = true
        visualEffectView.layer?.borderWidth = 1.0
        visualEffectView.layer?.borderColor = Self.amberGlowBorderColor

        // Embed the controller's view inside the vibrancy view
        let childView = contentViewController.view
        childView.frame = visualEffectView.bounds
        childView.autoresizingMask = [.width, .height]
        visualEffectView.addSubview(childView)

        self.contentView = visualEffectView
        self.delegate = self
        self.minSize = NSSize(width: 420, height: 280)
    }

    override var canBecomeKey: Bool {
        true
    }

    override var canBecomeMain: Bool {
        true
    }

    override func cancelOperation(_ sender: Any?) {
        // Triggered if Esc reaches the native responder chain outside WebView
        onEscapeRequestSaveAndClose?()
    }

    // MARK: - Previous Application Capture & Focus Restoration

    /// Captures the currently frontmost external application before Qled steals focus.
    /// Only updates when the panel is not yet visible so switching files in an already-open HUD
    /// preserves the original caller application.
    func capturePreviousApplicationIfNeeded() {
        guard !self.isVisible else { return }
        if let frontmost = NSWorkspace.shared.frontmostApplication,
           frontmost.processIdentifier != ProcessInfo.processInfo.processIdentifier {
            self.previousApp = frontmost
        }
    }

    /*
     * Fix: Seamless focus restoration on HUD dismiss without Space switching or focus stealing.
     *
     * Problem:
     *   Calling raw `orderOut(nil)` after `NSApp.activate(ignoringOtherApps: true)` leaves the
     *   background `LSUIElement` agent active with no key window, forcing the user to click back
     *   into their previous app (e.g., Terminal / IDE / Browser) after pressing `Esc`.
     *
     * Method:
     *   1. Capture `NSWorkspace.shared.frontmostApplication` right before presenting the panel.
     *   2. On dismiss, guard against re-entrant `windowDidResignKey` cycles via `isDismissing`,
     *      always call `orderOut(nil)`, and clear `previousApp`.
     *   3. Restore focus ONLY when `restorePreviousApp == true` (explicit dismiss via Esc / Cmd+W /
     *      force close) AND `NSApp.isActive` (Qled still owns active focus). Use gentle
     *      `targetApp.activate(options: [])` (never `.activateAllWindows`) or `NSApp.hide(nil)`
     *      as fallback when no valid previous app exists.
     *   4. When `restorePreviousApp == false` (user clicked another window/app -> `reason == "blur"`),
     *      never call `activate` so the newly clicked app retains focus uninterrupted.
     *
     * Caveats:
     *   - Do not add `.activateAllWindows` to `activate(options:)`, as doing so can trigger macOS
     *     Space switches when the previous app has windows on other Spaces or full-screen Spaces.
     *   - Any future dismiss entry point must route through `dismissPanel(restorePreviousApp:)`
     *     rather than calling `orderOut(nil)` directly.
     */
    func dismissPanel(restorePreviousApp: Bool) {
        guard !isDismissing else { return }
        isDismissing = true
        defer {
            isDismissing = false
        }

        let shouldRestore = restorePreviousApp && NSApp.isActive
        let appToRestore = previousApp
        previousApp = nil

        self.orderOut(nil)

        guard shouldRestore else { return }

        if let targetApp = appToRestore, !targetApp.isTerminated {
            targetApp.activate(options: [])
        } else {
            NSApp.hide(nil)
        }
    }

    // MARK: - Positioning & Pop-In Animation (< 100ms)

    func presentNearMouseOrCenter() {
        isDismissing = false
        isPresenting = true

        // Capture the caller app before activating Qled so Esc/Cmd+W can seamlessly return focus
        capturePreviousApplicationIfNeeded()

        let mouseLoc = NSEvent.mouseLocation
        let activeScreen = NSScreen.screens.first(where: { NSMouseInRect(mouseLoc, $0.frame, false) })
            ?? NSScreen.main
            ?? NSScreen.screens.first

        let panelSize = self.frame.size.width > 0 ? self.frame.size : Self.defaultSize
        var targetOrigin = NSPoint(
            x: round(mouseLoc.x - panelSize.width * 0.5),
            y: round(mouseLoc.y - panelSize.height * 0.65)
        )

        if let visibleFrame = activeScreen?.visibleFrame {
            let padding: CGFloat = 16.0
            let minX = visibleFrame.minX + padding
            let maxX = max(minX, visibleFrame.maxX - panelSize.width - padding)
            let minY = visibleFrame.minY + padding
            let maxY = max(minY, visibleFrame.maxY - panelSize.height - padding)

            targetOrigin.x = min(max(targetOrigin.x, minX), maxX)
            targetOrigin.y = min(max(targetOrigin.y, minY), maxY)
        }

        let finalFrame = NSRect(origin: targetOrigin, size: panelSize)

        if !self.isVisible {
            // Subtle pop-in starting slightly smaller and transparent
            let insetDX: CGFloat = 10.0
            let insetDY: CGFloat = 7.0
            let startFrame = finalFrame.insetBy(dx: insetDX, dy: insetDY)
            self.setFrame(startFrame, display: false)
            self.alphaValue = 0.0
        }

        // Reset border color to Amber Gold micro-glow
        visualEffectView.layer?.borderWidth = 1.0
        visualEffectView.layer?.borderColor = Self.amberGlowBorderColor

        self.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        NSAnimationContext.runAnimationGroup({ context in
            context.duration = 0.085 // < 100ms snappy HUD pop-in
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            self.animator().setFrame(finalFrame, display: true)
            self.animator().alphaValue = 1.0
        }, completionHandler: { [weak self] in
            self?.isPresenting = false
        })
    }

    // MARK: - Error Feedback (JSON Validation Guard)

    func flashErrorBorder() {
        // Ensure panel stays open and focused so the user doesn't lose broken JSON
        if !self.isVisible {
            self.makeKeyAndOrderFront(nil)
        }
        NSApp.activate(ignoringOtherApps: true)

        guard let layer = visualEffectView.layer else { return }

        // 1. Bright red border flash
        layer.borderWidth = 2.0
        layer.borderColor = NSColor.systemRed.cgColor

        // 2. Subtle horizontal shake animation on the window frame
        let currentFrame = self.frame
        let amplitude: CGFloat = 8.0
        let shakeAnimation = CAKeyframeAnimation(keyPath: "frameOrigin")
        shakeAnimation.values = [
            NSValue(point: currentFrame.origin),
            NSValue(point: NSPoint(x: currentFrame.origin.x - amplitude, y: currentFrame.origin.y)),
            NSValue(point: NSPoint(x: currentFrame.origin.x + amplitude, y: currentFrame.origin.y)),
            NSValue(point: NSPoint(x: currentFrame.origin.x - amplitude * 0.6, y: currentFrame.origin.y)),
            NSValue(point: NSPoint(x: currentFrame.origin.x + amplitude * 0.6, y: currentFrame.origin.y)),
            NSValue(point: currentFrame.origin)
        ]
        shakeAnimation.keyTimes = [0.0, 0.18, 0.38, 0.60, 0.80, 1.0]
        shakeAnimation.duration = 0.28
        self.animations = ["frameOrigin": shakeAnimation]
        self.animator().setFrameOrigin(currentFrame.origin)

        // Restore border color smoothly after a short delay
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) { [weak self] in
            guard let self = self, let layer = self.visualEffectView.layer else { return }
            layer.borderWidth = 1.0
            layer.borderColor = Self.amberGlowBorderColor
        }
    }

    // MARK: - NSWindowDelegate (Focus Loss Handling)

    func windowDidResignKey(_ notification: Notification) {
        guard self.isVisible, !isPresenting, !isDismissing else { return }
        // Request JS validation + atomic save before closing when user clicks outside
        onBlurRequestSaveAndClose?()
    }
}

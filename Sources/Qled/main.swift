import AppKit

// Entry point for Qled background agent (`LSUIElement = true`).
let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate

// Ensure accessory/prohibited policy so Qled never shows a Dock icon or pollutes Cmd+Tab
// even when launched directly as a raw binary outside an .app bundle.
app.setActivationPolicy(.accessory)
app.run()

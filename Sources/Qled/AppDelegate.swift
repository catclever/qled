import AppKit

/// Application delegate managing the persistent pre-warmed `QledPanel`, `EditorWebViewController`,
/// custom `qled://` and `file://` URL routing, status bar menu item, and standard Edit menu shortcuts.
final class AppDelegate: NSObject, NSApplicationDelegate {
    private(set) var panel: QledPanel!
    private(set) var editorController: EditorWebViewController!
    private var statusItem: NSStatusItem?
    private var recentFiles: [String] = []
    private var pendingStartupURLs: [URL] = []

    // MARK: - NSApplicationDelegate Lifecycle

    func applicationWillFinishLaunching(_ notification: Notification) {
        // Set up main menu early so WKWebView receives Cmd+C/V/X/A/Z/Shift+Z/S/W responder selectors
        setupMainMenu()

        // Instantiate and pre-warm EditorWebViewController + hidden QledPanel before URL events arrive
        ensureHUDInitialized()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        ensureHUDInitialized()
        setupStatusBarItem()

        // Flush any URLs received during early launch
        if !pendingStartupURLs.isEmpty {
            let urls = pendingStartupURLs
            pendingStartupURLs.removeAll()
            handleIncomingURLs(urls)
        }

        // Also support CLI file arguments if invoked directly from terminal: `Qled /path/to/file.md`
        let cliArgs = Array(CommandLine.arguments.dropFirst())
        for arg in cliArgs where !arg.hasPrefix("-") {
            if arg.lowercased().hasPrefix("qled://"), let url = URL(string: arg) {
                handleIncomingURLs([url])
            } else {
                let expanded = NSString(string: arg).expandingTildeInPath
                let (cleanPath, line) = Self.extractPathAndLineFragment(fromRawPath: expanded)
                openFileInHUD(path: cleanPath, line: line)
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        // Persistent background agent app: never quit when the HUD panel closes
        return false
    }

    // MARK: - URL & File Open Routing (`qled://` and `file://`)

    func application(_ application: NSApplication, open urls: [URL]) {
        if editorController == nil || panel == nil {
            pendingStartupURLs.append(contentsOf: urls)
            return
        }
        handleIncomingURLs(urls)
    }

    func application(_ sender: NSApplication, openFile filename: String) -> Bool {
        ensureHUDInitialized()
        let (cleanPath, line) = Self.extractPathAndLineFragment(fromRawPath: filename)
        openFileInHUD(path: cleanPath, line: line)
        return true
    }

    func application(_ sender: NSApplication, openFiles filenames: [String]) {
        ensureHUDInitialized()
        for filename in filenames {
            let (cleanPath, line) = Self.extractPathAndLineFragment(fromRawPath: filename)
            openFileInHUD(path: cleanPath, line: line)
        }
        sender.reply(toOpenOrPrint: .success)
    }

    private func handleIncomingURLs(_ urls: [URL]) {
        ensureHUDInitialized()
        for url in urls {
            guard let target = Self.parseIncomingURL(url) else {
                NSLog("[Qled] Could not parse incoming URL: \(url.absoluteString)")
                continue
            }
            openFileInHUD(path: target.path, line: target.line)
        }
    }

    /// Opens the given file path in the pre-warmed HUD panel and presents the window near the cursor.
    func openFileInHUD(path: String, line: Int? = nil) {
        ensureHUDInitialized()
        let expandedPath = NSString(string: path).expandingTildeInPath
        let standardizedPath = URL(fileURLWithPath: expandedPath).standardizedFileURL.path

        recordRecentFile(standardizedPath)
        editorController.openFile(path: standardizedPath, line: line)
        panel.presentNearMouseOrCenter()
        editorController.focusEditor()
    }

    /// Parses both `qled://` and `file://` URLs:
    /// - `qled://open?path=/abs/path/to/file.md&line=12`
    /// - `qled://open?path=~/notes/todo.md#L12`
    /// - `qled:///abs/path/to/file.md#L12`
    /// - `file:///abs/path/to/file.md#L12`
    static func parseIncomingURL(_ url: URL) -> (path: String, line: Int?)? {
        guard let scheme = url.scheme?.lowercased() else { return nil }

        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        var resolvedLine: Int? = nil

        // 1. Check query item `line` (or `l`)
        if let queryItems = components?.queryItems {
            if let lineValue = queryItems.first(where: { $0.name == "line" || $0.name == "l" })?.value,
               let parsed = Int(lineValue) {
                resolvedLine = parsed
            }
        }

        // 2. Check fragment `#L12` or `#12`
        if resolvedLine == nil, let fragment = components?.fragment ?? url.fragment {
            resolvedLine = parseLineNumber(fromFragment: fragment)
        }

        if scheme == "qled" {
            // Case A: Query parameter `?path=/abs/path/to/file.md` or `?file=...`
            if let queryItems = components?.queryItems,
               let queryPath = queryItems.first(where: { $0.name == "path" || $0.name == "file" })?.value,
               !queryPath.isEmpty {
                let (cleanPath, fragLine) = extractPathAndLineFragment(fromRawPath: queryPath)
                let expanded = NSString(string: cleanPath).expandingTildeInPath
                return (path: expanded, line: resolvedLine ?? fragLine)
            }

            // Case B: Direct path in URL (`qled:///abs/path/to/file.md` or `qled://~/file.md`)
            let host = url.host ?? ""
            let rawPath = url.path
            var combinedPath = ""

            if host.isEmpty || host == "open" {
                combinedPath = rawPath
            } else if host == "~" {
                combinedPath = "~" + rawPath
            } else {
                // In case URL was written as `qled://Users/example/...` without triple slash
                combinedPath = "/" + host + rawPath
            }

            let decoded = combinedPath.removingPercentEncoding ?? combinedPath
            let (cleanPath, fragLine) = extractPathAndLineFragment(fromRawPath: decoded)
            guard !cleanPath.isEmpty else { return nil }
            let expanded = NSString(string: cleanPath).expandingTildeInPath
            return (path: expanded, line: resolvedLine ?? fragLine)
        } else if scheme == "file" {
            let rawPath = url.path
            let (cleanPath, fragLine) = extractPathAndLineFragment(fromRawPath: rawPath)
            guard !cleanPath.isEmpty else { return nil }
            let expanded = NSString(string: cleanPath).expandingTildeInPath
            return (path: expanded, line: resolvedLine ?? fragLine)
        }

        return nil
    }

    /// Splits a raw path that might contain an inline `#L12` or `:12` suffix if the file itself doesn't exist with that suffix.
    static func extractPathAndLineFragment(fromRawPath rawPath: String) -> (path: String, line: Int?) {
        if let hashIndex = rawPath.lastIndex(of: "#") {
            let prefixPath = String(rawPath[..<hashIndex])
            let fragment = String(rawPath[rawPath.index(after: hashIndex)...])
            if let line = parseLineNumber(fromFragment: fragment) {
                return (prefixPath, line)
            }
        }
        return (rawPath, nil)
    }

    private static func parseLineNumber(fromFragment fragment: String) -> Int? {
        let trimmed = fragment.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.uppercased().hasPrefix("L") {
            return Int(trimmed.dropFirst())
        }
        return Int(trimmed)
    }

    // MARK: - HUD Panel & Pre-warmed WebView Initialization

    private func ensureHUDInitialized() {
        guard editorController == nil || panel == nil else { return }

        let controller = EditorWebViewController()
        // Force view loading immediately so WKWebView begins pre-warming in the background
        _ = controller.view

        let hudPanel = QledPanel(contentViewController: controller)
        controller.panel = hudPanel

        hudPanel.onBlurRequestSaveAndClose = { [weak controller] in
            controller?.requestSaveAndClose(reason: "blur")
        }
        hudPanel.onEscapeRequestSaveAndClose = { [weak controller] in
            controller?.requestSaveAndClose(reason: "esc")
        }

        self.editorController = controller
        self.panel = hudPanel
    }

    // MARK: - Status Bar Menu (`NSStatusItem`)

    private func setupStatusBarItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            if let image = NSImage(systemSymbolName: "doc.text.magnifyingglass", accessibilityDescription: "Qled") {
                image.isTemplate = true
                button.image = image
            } else {
                button.title = "Qled"
            }
            button.toolTip = "Qled — Quick Look Editor"
        }
        self.statusItem = item
        rebuildStatusMenu()
    }

    private func rebuildStatusMenu() {
        guard let statusItem = statusItem else { return }
        let menu = NSMenu(title: "Qled")

        let headerItem = NSMenuItem(title: "Qled — Quick Look HUD Editor", action: nil, keyEquivalent: "")
        headerItem.isEnabled = false
        menu.addItem(headerItem)
        menu.addItem(.separator())

        let showPanelItem = NSMenuItem(title: "Show Editor Panel", action: #selector(handleShowHUDPanel(_:)), keyEquivalent: "")
        showPanelItem.target = self
        menu.addItem(showPanelItem)

        let openDialogItem = NSMenuItem(title: "Open File…", action: #selector(handleOpenFileDialog(_:)), keyEquivalent: "o")
        openDialogItem.target = self
        menu.addItem(openDialogItem)

        let openScratchItem = NSMenuItem(title: "Open Scratchpad (.md)", action: #selector(handleOpenScratchpad(_:)), keyEquivalent: "")
        openScratchItem.target = self
        menu.addItem(openScratchItem)

        if !recentFiles.isEmpty {
            menu.addItem(.separator())
            let recentHeader = NSMenuItem(title: "Recent Files", action: nil, keyEquivalent: "")
            recentHeader.isEnabled = false
            menu.addItem(recentHeader)

            for filePath in recentFiles.prefix(6) {
                let displayName = (filePath as NSString).abbreviatingWithTildeInPath
                let recentItem = NSMenuItem(title: displayName, action: #selector(handleOpenRecentFile(_:)), keyEquivalent: "")
                recentItem.representedObject = filePath
                recentItem.target = self
                menu.addItem(recentItem)
            }
        }

        menu.addItem(.separator())
        let quitItem = NSMenuItem(title: "Quit Qled", action: #selector(handleQuitApp(_:)), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    private func recordRecentFile(_ path: String) {
        recentFiles.removeAll(where: { $0 == path })
        recentFiles.insert(path, at: 0)
        if recentFiles.count > 8 {
            recentFiles = Array(recentFiles.prefix(8))
        }
        rebuildStatusMenu()
    }

    @objc private func handleShowHUDPanel(_ sender: Any?) {
        ensureHUDInitialized()
        if editorController.currentFilePath == nil {
            handleOpenScratchpad(sender)
        } else {
            panel.presentNearMouseOrCenter()
            editorController.focusEditor()
        }
    }

    @objc private func handleOpenFileDialog(_ sender: Any?) {
        ensureHUDInitialized()
        // Capture caller app before activating Qled for the modal NSOpenPanel
        panel.capturePreviousApplicationIfNeeded()

        let openPanel = NSOpenPanel()
        openPanel.canChooseFiles = true
        openPanel.canChooseDirectories = false
        openPanel.allowsMultipleSelection = false
        openPanel.prompt = "Edit in Qled"

        NSApp.activate(ignoringOtherApps: true)
        if openPanel.runModal() == .OK, let url = openPanel.url {
            openFileInHUD(path: url.path, line: nil)
        }
    }

    @objc private func handleOpenScratchpad(_ sender: Any?) {
        let scratchPath = (NSTemporaryDirectory() as NSString).appendingPathComponent("qled_scratchpad.md")
        if !FileManager.default.fileExists(atPath: scratchPath) {
            let sample = """
            # Qled Scratchpad

            Welcome to **Qled** — your zero-friction Quick Look HUD editor.

            - [x] Pre-warmed `NSPanel` + `WKWebView`
            - [ ] Click any line to reveal raw Markdown markers
            - [ ] Press `Esc` or click outside to atomically save & dismiss
            """
            try? sample.data(using: .utf8)?.write(to: URL(fileURLWithPath: scratchPath), options: .atomic)
        }
        openFileInHUD(path: scratchPath, line: 1)
    }

    @objc private func handleOpenRecentFile(_ sender: NSMenuItem) {
        guard let path = sender.representedObject as? String else { return }
        openFileInHUD(path: path, line: nil)
    }

    @objc private func handleSaveMenuAction(_ sender: Any?) {
        editorController?.requestSaveAndClose(reason: "save")
    }

    @objc private func handleClosePanelMenuAction(_ sender: Any?) {
        editorController?.requestSaveAndClose(reason: "esc")
    }

    @objc private func handleQuitApp(_ sender: Any?) {
        NSApp.terminate(sender)
    }

    // MARK: - Standard Main Menu (`Edit` & `File` Shortcuts for `LSUIElement` + `WKWebView`)

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        // 1. Application Menu
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu(title: "Qled")
        appMenuItem.submenu = appMenu
        appMenu.addItem(withTitle: "Quit Qled", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        // 2. File Menu (Cmd+S, Cmd+W, Cmd+O)
        let fileMenuItem = NSMenuItem()
        mainMenu.addItem(fileMenuItem)
        let fileMenu = NSMenu(title: "File")
        fileMenuItem.submenu = fileMenu

        let openItem = NSMenuItem(title: "Open…", action: #selector(handleOpenFileDialog(_:)), keyEquivalent: "o")
        openItem.target = self
        fileMenu.addItem(openItem)

        let saveItem = NSMenuItem(title: "Save", action: #selector(handleSaveMenuAction(_:)), keyEquivalent: "s")
        saveItem.target = self
        fileMenu.addItem(saveItem)

        let closeItem = NSMenuItem(title: "Close HUD", action: #selector(handleClosePanelMenuAction(_:)), keyEquivalent: "w")
        closeItem.target = self
        fileMenu.addItem(closeItem)

        // 3. Edit Menu (CRITICAL for Cmd+C / Cmd+V / Cmd+X / Cmd+A / Cmd+Z / Cmd+Shift+Z in WKWebView)
        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenuItem.submenu = editMenu

        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        let redoItem = NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(redoItem)
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

        NSApplication.shared.mainMenu = mainMenu
    }
}

import AppKit
import WebKit

/// Weak wrapper to avoid retain cycles between `WKUserContentController` and `EditorWebViewController`.
private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var delegate: WKScriptMessageHandler?

    init(delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

/// Custom `WKWebView` subclass ensuring first-responder acceptance on initial HUD popup.
final class QledWebView: WKWebView {
    override var acceptsFirstResponder: Bool {
        true
    }
}

/// Manages the pre-warmed `WKWebView` instance and the bidirectional Native <-> JS bridge (`qled`).
final class EditorWebViewController: NSViewController, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    private(set) var webView: QledWebView!
    weak var panel: QledPanel?

    private var isWebViewReady: Bool = false
    private var pendingFileLoad: (path: String, line: Int?)?
    private(set) var currentFilePath: String?
    private(set) var isDirty: Bool = false

    override func loadView() {
        let config = WKWebViewConfiguration()
        let contentController = WKUserContentController()
        contentController.add(WeakScriptMessageHandler(delegate: self), name: "qled")
        config.userContentController = contentController

        // Enable developer extras in debug builds for easy inspection
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        let initialRect = NSRect(origin: .zero, size: QledPanel.defaultSize)
        webView = QledWebView(frame: initialRect, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.uiDelegate = self

        // Make WKWebView background transparent so NSVisualEffectView vibrancy shines through
        webView.setValue(false, forKey: "drawsBackground")

        self.view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        prewarmEditorHTML()
    }

    // MARK: - Pre-warming & Resource Resolution

    func prewarmEditorHTML() {
        if let htmlURL = resolveIndexHTMLURL() {
            // Allow read access to "/" so local relative/absolute images referenced from any
            // Markdown file on disk can render cleanly inside the local WKWebView.
            webView.loadFileURL(htmlURL, allowingReadAccessTo: URL(fileURLWithPath: "/"))
        } else {
            // Fallback minimal shell that still satisfies the QledBridge contract if index.html is missing
            webView.loadHTMLString(Self.fallbackHTML, baseURL: nil)
        }
    }

    private func resolveIndexHTMLURL() -> URL? {
        let fm = FileManager.default

        // 1. Standard macOS App Bundle Resources: Contents/Resources/index.html
        if let bundleURL = Bundle.main.url(forResource: "index", withExtension: "html") {
            return bundleURL
        }
        if let bundleSubURL = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "Resources") {
            return bundleSubURL
        }

        // 2. Relative to executable path (e.g., .build/debug/Qled or Contents/MacOS/Qled)
        if let execURL = Bundle.main.executableURL {
            let execDir = execURL.deletingLastPathComponent()
            let candidates = [
                execDir.appendingPathComponent("Resources/index.html"),
                execDir.appendingPathComponent("../Resources/index.html").standardizedFileURL,
                execDir.appendingPathComponent("../../Sources/Qled/Resources/index.html").standardizedFileURL,
                execDir.appendingPathComponent("../../../Sources/Qled/Resources/index.html").standardizedFileURL
            ]
            for candidate in candidates where fm.fileExists(atPath: candidate.path) {
                return candidate
            }
        }

        // 3. Relative to current working directory
        let cwd = URL(fileURLWithPath: fm.currentDirectoryPath)
        let cwdCandidates = [
            cwd.appendingPathComponent("Sources/Qled/Resources/index.html"),
            cwd.appendingPathComponent("Resources/index.html")
        ]
        for candidate in cwdCandidates where fm.fileExists(atPath: candidate.path) {
            return candidate
        }

        return nil
    }

    // MARK: - Public File Open & Save API

    /// Opens a file in the pre-warmed editor, queuing if the WebView is still initializing.
    func openFile(path: String, line: Int? = nil) {
        let expandedPath = NSString(string: path).expandingTildeInPath
        let standardizedPath = URL(fileURLWithPath: expandedPath).standardizedFileURL.path

        if !isWebViewReady {
            pendingFileLoad = (path: standardizedPath, line: line)
            return
        }

        dispatchLoadFileToJS(path: standardizedPath, line: line)
    }

    /// Asks the JS editor to validate the buffer and respond with `saveAndClose` or `validationFailed`.
    func requestSaveAndClose(reason: String) {
        guard isWebViewReady else {
            panel?.dismissPanel(restorePreviousApp: reason != "blur")
            return
        }

        let payload: [String: Any] = ["reason": reason]
        guard let jsonString = encodeJSONObject(payload) else { return }

        let script = """
        if (window.QledBridge && typeof window.QledBridge.requestSaveAndClose === 'function') {
            window.QledBridge.requestSaveAndClose(\(jsonString));
        }
        """
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    /// Focuses the WebView inside the HUD panel for immediate typing.
    func focusEditor() {
        panel?.makeFirstResponder(webView)
    }

    // MARK: - Swift -> JS Dispatch

    private func dispatchLoadFileToJS(path: String, line: Int?) {
        let fm = FileManager.default
        let content: String
        if fm.fileExists(atPath: path) {
            do {
                content = try String(contentsOfFile: path, encoding: .utf8)
            } catch {
                NSLog("[Qled] Failed to read file at \(path): \(error.localizedDescription)")
                content = ""
            }
        } else {
            content = ""
        }

        currentFilePath = path
        isDirty = false

        let fileType = Self.detectFileType(for: path)
        var payload: [String: Any] = [
            "path": path,
            "content": content,
            "fileType": fileType
        ]
        if let line = line {
            payload["line"] = line
        } else {
            payload["line"] = NSNull()
        }

        guard let jsonString = encodeJSONObject(payload) else { return }

        let script = """
        if (window.QledBridge && typeof window.QledBridge.loadFile === 'function') {
            window.QledBridge.loadFile(\(jsonString));
        }
        """
        webView.evaluateJavaScript(script) { [weak self] _, error in
            if let error = error {
                NSLog("[Qled] evaluateJavaScript(loadFile) error: \(error.localizedDescription)")
            }
            self?.focusEditor()
        }
    }

    static func detectFileType(for path: String) -> String {
        let ext = URL(fileURLWithPath: path).pathExtension.lowercased()
        switch ext {
        case "json":
            return "json"
        case "md", "markdown", "mdown":
            return "markdown"
        case "yaml", "yml":
            return "markdown"
        default:
            return "markdown"
        }
    }

    private func encodeJSONObject(_ dictionary: [String: Any]) -> String? {
        guard JSONSerialization.isValidJSONObject(dictionary),
              let data = try? JSONSerialization.data(withJSONObject: dictionary, options: []),
              let jsonString = String(data: data, encoding: .utf8) else {
            return nil
        }
        return jsonString
    }

    // MARK: - WKUIDelegate (External `_blank` Links)

    /*
     * Fix: Prevent silent `window.open(..., "_blank")` no-ops inside WKWebView.
     *
     * Problem:
     *   Without a `WKUIDelegate` implementing `createWebViewWith`, any `_blank` navigation or
     *   `window.open` call inside WKWebView is silently dropped by WebKit.
     *
     * Method:
     *   Delegate `_blank` window creation requests directly to `NSWorkspace.shared.open(url)` and
     *   return `nil` so links always launch in the user's default macOS handler without spawning
     *   an unstyled secondary WebView.
     *
     * Caveats:
     *   - Primary Markdown Cmd+Click links also route explicitly through the `openURL` JS bridge
     *     so relative local file paths can be resolved against `currentFilePath`.
     */
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    // MARK: - Native URL & Clipboard Helpers

    private static let allowedExternalSchemes: Set<String> = [
        "http", "https", "mailto", "file", "qled", "glint"
    ]

    private func openLinkURL(_ urlString: String) {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.hasPrefix("#") else { return }

        if let parsed = URL(string: trimmed), let scheme = parsed.scheme?.lowercased() {
            if Self.allowedExternalSchemes.contains(scheme) {
                NSWorkspace.shared.open(parsed)
            }
            return
        }

        // Strip optional `#fragment` for local filesystem path resolution
        let pathOnly: String
        if let hashIdx = trimmed.firstIndex(of: "#") {
            pathOnly = String(trimmed[..<hashIdx])
        } else {
            pathOnly = trimmed
        }
        let decodedPath = pathOnly.removingPercentEncoding ?? pathOnly
        guard !decodedPath.isEmpty else { return }

        if decodedPath.hasPrefix("~") {
            let expanded = NSString(string: decodedPath).expandingTildeInPath
            let resolvedURL = URL(fileURLWithPath: expanded).standardizedFileURL
            NSWorkspace.shared.open(resolvedURL)
            return
        }

        if decodedPath.hasPrefix("/") {
            let resolvedURL = URL(fileURLWithPath: decodedPath).standardizedFileURL
            NSWorkspace.shared.open(resolvedURL)
            return
        }

        if let currentFilePath = currentFilePath {
            let baseDir = URL(fileURLWithPath: currentFilePath).deletingLastPathComponent()
            let resolvedURL = baseDir.appendingPathComponent(decodedPath).standardizedFileURL
            NSWorkspace.shared.open(resolvedURL)
        }
    }

    // MARK: - JS -> Swift Message Handler (`webkit.messageHandlers.qled.postMessage`)

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "qled",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else {
            return
        }

        // Support both flat payload (`{ action: "...", path: "...", content: "..." }`)
        // and nested payload (`{ action: "...", payload: { path: "...", content: "..." } }`)
        let dict = (body["payload"] as? [String: Any]) ?? body

        switch action {
        case "ready":
            isWebViewReady = true
            if let pending = pendingFileLoad {
                pendingFileLoad = nil
                dispatchLoadFileToJS(path: pending.path, line: pending.line)
            }

        /*
         * Fix: Eliminate unconditional disk write on read-only Quick Look dismiss.
         *
         * Problem:
         *   Previously `saveAndClose` checked `(dirtyFlag || true)`, causing every Esc/blur dismiss
         *   to rewrite the target file atomically and mutate its filesystem `mtime` (triggering
         *   unwanted Git/file-watcher/backup churn even on read-only peeks).
         *
         * Method:
         *   Persist via `writeAtomically` ONLY when the buffer actually changed (`dirtyFlag || self.isDirty`)
         *   OR when creating a brand-new file that does not yet exist on disk with non-empty content.
         *   Additionally route panel dismissal through `dismissPanel(restorePreviousApp: reason != "blur")`
         *   so explicit closes return focus while blur-outs never steal focus from the newly clicked app.
         *
         * Caveats:
         *   - Both `editor.js` and `fallbackHTML` must keep emitting `isDirty` (Bool) and `reason`
         *     (`"esc" | "blur" | "force"`) in `saveAndClose` / `forceClose` bridge payloads.
         *   - After a manual `Cmd+S` (`saveOnly`), both JS and Swift reset `isDirty = false`, so an
         *     immediate subsequent Esc will cleanly skip redundant disk writes.
         */
        case "saveAndClose":
            let path = (dict["path"] as? String) ?? currentFilePath
            let content = dict["content"] as? String
            let reason = (dict["reason"] as? String) ?? "esc"
            let dirtyFlag = (dict["isDirty"] as? Bool) ?? self.isDirty

            if let path = path, let content = content {
                let fileExists = FileManager.default.fileExists(atPath: path)
                let shouldWrite = dirtyFlag || self.isDirty || (!fileExists && !content.isEmpty)
                if shouldWrite {
                    _ = writeAtomically(content: content, toPath: path)
                }
            }
            isDirty = false
            panel?.dismissPanel(restorePreviousApp: reason != "blur")

        case "saveOnly":
            if let path = (dict["path"] as? String) ?? currentFilePath,
               let content = dict["content"] as? String {
                _ = writeAtomically(content: content, toPath: path)
                isDirty = false
            }

        case "validationFailed":
            let errorMessage = dict["error"] as? String ?? "Invalid JSON syntax"
            NSLog("[Qled] Validation failed: \(errorMessage)")
            panel?.flashErrorBorder()
            focusEditor()

        case "forceClose":
            let reason = (dict["reason"] as? String) ?? "force"
            isDirty = false
            panel?.dismissPanel(restorePreviousApp: reason != "blur")

        case "dirtyStateChanged":
            if let dirty = dict["isDirty"] as? Bool {
                isDirty = dirty
            }

        case "openURL":
            if let urlString = dict["url"] as? String {
                openLinkURL(urlString)
            }

        case "copyText":
            if let text = dict["text"] as? String {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
            }

        case "revealInFinder":
            let rawPath = (dict["path"] as? String) ?? currentFilePath
            guard let rawPath = rawPath, !rawPath.isEmpty else { break }
            let expanded = NSString(string: rawPath).expandingTildeInPath
            let fileURL = URL(fileURLWithPath: expanded).standardizedFileURL
            let fm = FileManager.default
            if fm.fileExists(atPath: fileURL.path) {
                NSWorkspace.shared.activateFileViewerSelecting([fileURL])
            } else {
                var dirURL = fileURL.deletingLastPathComponent()
                while !fm.fileExists(atPath: dirURL.path) && dirURL.path != "/" {
                    dirURL = dirURL.deletingLastPathComponent()
                }
                if fm.fileExists(atPath: dirURL.path) {
                    NSWorkspace.shared.open(dirURL)
                }
            }

        default:
            break
        }
    }

    // MARK: - Atomic Persistence

    @discardableResult
    private func writeAtomically(content: String, toPath path: String) -> Bool {
        guard !path.isEmpty, let data = content.data(using: .utf8) else {
            return false
        }
        let fileURL = URL(fileURLWithPath: path)
        do {
            let parentDir = fileURL.deletingLastPathComponent()
            if !FileManager.default.fileExists(atPath: parentDir.path) {
                try FileManager.default.createDirectory(at: parentDir, withIntermediateDirectories: true)
            }
            try data.write(to: fileURL, options: .atomic)
            return true
        } catch {
            NSLog("[Qled] Atomic write failed for \(path): \(error.localizedDescription)")
            return false
        }
    }

    // MARK: - Fallback HTML (Used Only If Bundle `index.html` Not Yet Present)

    private static let fallbackHTML = """
    <!DOCTYPE html>
    <html>
    <head>
    <meta charset="utf-8">
    <style>
        html, body {
            margin: 0; padding: 0; width: 100%; height: 100%;
            background: transparent; color: #f0f0f0;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", monospace;
        }
        #editor {
            width: 100%; height: 100%; box-sizing: border-box;
            background: transparent; color: inherit; border: none; outline: none;
            padding: 18px; font-size: 14px; line-height: 1.5; resize: none;
        }
    </style>
    </head>
    <body>
    <textarea id="editor" spellcheck="false"></textarea>
    <script>
        const editor = document.getElementById('editor');
        let state = { path: '', fileType: 'text', isDirty: false };
        editor.addEventListener('input', () => { state.isDirty = true; });
        window.QledBridge = {
            loadFile({ path, content, fileType, line }) {
                state.path = path || '';
                state.fileType = fileType || 'text';
                state.isDirty = false;
                editor.value = content || '';
                editor.focus();
            },
            requestSaveAndClose({ reason } = {}) {
                const resolvedReason = reason || 'esc';
                if (state.fileType === 'json' && editor.value.trim().length > 0) {
                    try { JSON.parse(editor.value); }
                    catch (err) {
                        if (resolvedReason === 'force') {
                            window.webkit.messageHandlers.qled.postMessage({
                                action: 'forceClose',
                                path: state.path,
                                reason: resolvedReason
                            });
                            return;
                        }
                        window.webkit.messageHandlers.qled.postMessage({
                            action: 'validationFailed',
                            error: String(err.message || err),
                            reason: resolvedReason
                        });
                        return;
                    }
                }
                window.webkit.messageHandlers.qled.postMessage({
                    action: 'saveAndClose',
                    path: state.path,
                    content: editor.value,
                    isDirty: state.isDirty,
                    reason: resolvedReason
                });
            }
        };
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                window.QledBridge.requestSaveAndClose({ reason: 'esc' });
            }
        });
        window.webkit.messageHandlers.qled.postMessage({ action: 'ready' });
    </script>
    </body>
    </html>
    """
}

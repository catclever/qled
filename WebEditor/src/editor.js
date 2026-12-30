/**
 * Qled Dual-Mode Frontend Editor Entry & Native Bridge
 *
 * Implements:
 * 1. Zero-Conversion Single Source of Truth (`view.state.doc.toString()`)
 * 2. Markdown Mode (`.md`) with Typora-Style Cursor-Aware Live Preview (`livePreview.js`)
 * 3. JSON Mode (`.json`) with Folding, Linter, Error Jump, Pretty Print (`Cmd+Shift+F`),
 *    Minify (`Cmd+Shift+M`), Copy, and Guarded Save
 * 4. Native <-> JS Bridge (`window.QledBridge` & `window.webkit.messageHandlers.qled`)
 */

import { Compartment, EditorState } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  drawSelection,
  highlightSpecialChars
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab
} from "@codemirror/commands";
import {
  syntaxHighlighting,
  HighlightStyle,
  foldGutter,
  foldKeymap,
  bracketMatching,
  syntaxTree
} from "@codemirror/language";
import { searchKeymap } from "@codemirror/search";
import { linter, lintGutter } from "@codemirror/lint";
import { markdown } from "@codemirror/lang-markdown";
import { json } from "@codemirror/lang-json";
import { tags } from "@lezer/highlight";

import { markdownLivePreview, setCurrentFilePath } from "./livePreview.js";

/**
 * Adaptive Syntax Highlighting for both JSON and raw Markdown tokens
 */
const qledHighlightStyle = HighlightStyle.define([
  { tag: tags.heading1, class: "cm-syn-heading cm-syn-h1" },
  { tag: tags.heading2, class: "cm-syn-heading cm-syn-h2" },
  { tag: tags.heading3, class: "cm-syn-heading cm-syn-h3" },
  { tag: [tags.heading4, tags.heading5, tags.heading6], class: "cm-syn-heading" },
  { tag: tags.strong, class: "cm-syn-strong" },
  { tag: tags.emphasis, class: "cm-syn-emphasis" },
  { tag: tags.strikethrough, class: "cm-syn-strikethrough" },
  { tag: tags.monospace, class: "cm-syn-monospace" },
  { tag: [tags.link, tags.url], class: "cm-syn-link" },
  { tag: tags.quote, class: "cm-syn-quote" },
  { tag: [tags.processingInstruction, tags.meta], class: "cm-syn-marker" },
  { tag: tags.propertyName, class: "cm-syn-json-key" },
  { tag: tags.string, class: "cm-syn-string" },
  { tag: tags.number, class: "cm-syn-number" },
  { tag: [tags.bool, tags.atom], class: "cm-syn-boolean" },
  { tag: tags.null, class: "cm-syn-null" },
  { tag: tags.punctuation, class: "cm-syn-punctuation" },
  { tag: tags.comment, class: "cm-syn-comment" }
]);

/**
 * Resolves a JSON.parse SyntaxError to an exact document offset, 1-based line, and 1-based column.
 * Supports V8 (`position N`), WebKit/JSC/V8 (`line N column M`), and Lezer `syntaxTree` error fallback.
 *
 * @param {import("@codemirror/state").EditorState} state
 * @param {unknown} err
 * @returns {{ pos: number, line: number, col: number, message: string }}
 */
export function locateJsonError(state, err) {
  const text = state.doc.toString();
  const message = err instanceof Error ? err.message : String(err);
  let errPos = -1;

  // 1. V8 style `at position N`
  const posMatch = message.match(/position\s+(\d+)/i);
  if (posMatch) {
    errPos = Math.min(Number(posMatch[1]), text.length);
  }

  // 2. WebKit / JavaScriptCore or Node 20+ style `line N column M`
  if (errPos < 0) {
    const lineColMatch = message.match(/line\s+(\d+)[^\d]+column\s+(\d+)/i);
    if (lineColMatch) {
      const targetLine = Math.max(
        1,
        Math.min(Number(lineColMatch[1]), state.doc.lines)
      );
      const targetCol = Math.max(1, Number(lineColMatch[2]));
      const lineObj = state.doc.line(targetLine);
      errPos = Math.min(lineObj.from + (targetCol - 1), lineObj.to);
    }
  }

  // 3. Fallback: locate first syntax error node in Lezer syntaxTree
  if (errPos < 0) {
    const tree = syntaxTree(state);
    tree.iterate({
      enter(node) {
        if (node.type.isError && errPos < 0) {
          errPos = node.from;
          return false;
        }
        return true;
      }
    });
  }

  if (errPos < 0) {
    errPos = 0;
  }

  const pos = Math.max(0, Math.min(errPos, text.length));
  const lineObj = state.doc.lineAt(pos);
  return {
    pos,
    line: lineObj.number,
    col: pos - lineObj.from + 1,
    message
  };
}

/**
 * Cross-engine JSON Linter backed by `locateJsonError`.
 */
function qledJsonLinter(view) {
  const text = view.state.doc.toString();
  if (text.trim().length === 0) {
    return [
      {
        from: 0,
        to: text.length,
        severity: "error",
        message: "JSON 内容不能为空"
      }
    ];
  }

  try {
    JSON.parse(text);
    return [];
  } catch (err) {
    const { pos, message } = locateJsonError(view.state, err);
    const from = Math.max(0, Math.min(pos, text.length));
    const to = Math.min(text.length, from + 1);
    return [
      {
        from,
        to,
        severity: "error",
        message
      }
    ];
  }
}

/**
 * Checks whether the native macOS Swift WKScriptMessageHandler (`qled`) is mounted.
 */
function hasNativeHandler() {
  return Boolean(
    typeof window !== "undefined" &&
      window.webkit &&
      window.webkit.messageHandlers &&
      window.webkit.messageHandlers.qled &&
      typeof window.webkit.messageHandlers.qled.postMessage === "function"
  );
}

/**
 * Posts a message safely to the native macOS Swift WKScriptMessageHandler (`qled`).
 * Also records messages in `window.__qledPostedMessages` for sandboxed verification.
 */
function postToNative(payload) {
  if (typeof window === "undefined") return;

  if (!Array.isArray(window.__qledPostedMessages)) {
    window.__qledPostedMessages = [];
  }
  window.__qledPostedMessages.push(payload);

  try {
    if (hasNativeHandler()) {
      window.webkit.messageHandlers.qled.postMessage(payload);
    }
  } catch (err) {
    console.error("[QledBridge] Failed to postMessage to native:", err);
  }
}

/**
 * Infers `"markdown"` | `"json"` | `"text"` from explicit fileType or file path extension.
 */
function resolveFileType(fileType, path) {
  if (fileType === "markdown" || fileType === "md") return "markdown";
  if (fileType === "json") return "json";
  if (fileType === "text" || fileType === "plaintext") return "text";

  const lowerPath = String(path || "").toLowerCase();
  if (lowerPath.endsWith(".json")) return "json";
  if (
    lowerPath.endsWith(".md") ||
    lowerPath.endsWith(".markdown") ||
    lowerPath.endsWith(".mdown")
  ) {
    return "markdown";
  }
  return "markdown";
}

function getBasename(filePath) {
  if (!filePath) return "Untitled.md";
  const normalized = String(filePath).replace(/\\/g, "/");
  const parts = normalized.split("/");
  return parts[parts.length - 1] || filePath;
}

// ============================================================================
// Editor State & Bridge Controller
// ============================================================================

const modeCompartment = new Compartment();

const currentFile = {
  path: "/Untitled.md",
  fileType: "markdown",
  initialContent: ""
};

let isDirty = false;
let lastInvalidEscTimestamp = 0;
let lastJsonErrorPos = null;
let statusToastTimer = null;
let editorView = null;

// DOM Elements
const dom = {
  filename: null,
  filepath: null,
  modeBadge: null,
  dirtyDot: null,
  formatBtn: null,
  minifyBtn: null,
  copyBtn: null,
  statusToast: null,
  errorBanner: null,
  errorContent: null,
  errorBannerText: null,
  errorBannerDetail: null,
  forceCloseBtn: null,
  editorContainer: null
};

function jumpToLastJsonError() {
  if (!editorView || lastJsonErrorPos === null) return false;
  const pos = Math.max(0, Math.min(lastJsonErrorPos, editorView.state.doc.length));
  editorView.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: "center" })
  });
  editorView.focus();
  return true;
}

function bindDOMElements() {
  dom.filename = document.getElementById("qled-filename");
  dom.filepath = document.getElementById("qled-filepath");
  dom.modeBadge = document.getElementById("qled-mode-badge");
  dom.dirtyDot = document.getElementById("qled-dirty-dot");
  dom.formatBtn = document.getElementById("qled-format-btn");
  dom.minifyBtn = document.getElementById("qled-minify-btn");
  dom.copyBtn = document.getElementById("qled-copy-btn");
  dom.statusToast = document.getElementById("qled-status-toast");
  dom.errorBanner = document.getElementById("qled-error-banner");
  dom.errorContent = dom.errorBanner
    ? dom.errorBanner.querySelector(".qled-error-content")
    : null;
  dom.errorBannerText = document.getElementById("qled-error-banner-text");
  dom.errorBannerDetail = document.getElementById("qled-error-banner-detail");
  dom.forceCloseBtn = document.getElementById("qled-force-close-btn");
  dom.editorContainer = document.getElementById("qled-editor-root");

  if (dom.filepath) {
    dom.filepath.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.QledBridge.revealInFinder();
    });
  }

  if (dom.formatBtn) {
    dom.formatBtn.addEventListener("click", (e) => {
      e.preventDefault();
      window.QledBridge.formatJson();
      if (editorView) editorView.focus();
    });
  }

  if (dom.minifyBtn) {
    dom.minifyBtn.addEventListener("click", (e) => {
      e.preventDefault();
      window.QledBridge.minifyJson();
      if (editorView) editorView.focus();
    });
  }

  if (dom.copyBtn) {
    dom.copyBtn.addEventListener("click", (e) => {
      e.preventDefault();
      window.QledBridge.copyContent();
      if (editorView) editorView.focus();
    });
  }

  if (dom.errorBanner) {
    dom.errorBanner.addEventListener("click", (e) => {
      if (
        dom.forceCloseBtn &&
        (e.target === dom.forceCloseBtn || dom.forceCloseBtn.contains(e.target))
      ) {
        return;
      }
      e.preventDefault();
      jumpToLastJsonError();
    });
  }

  if (dom.forceCloseBtn) {
    dom.forceCloseBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.QledBridge.requestSaveAndClose({ reason: "force" });
    });
  }
}

function updateHeaderUI() {
  if (dom.filename) {
    dom.filename.textContent = getBasename(currentFile.path);
  }
  if (dom.filepath) {
    dom.filepath.textContent = currentFile.path || "";
    dom.filepath.title = currentFile.path
      ? `${currentFile.path}（点击在 Finder 中打开所在目录）`
      : "";
  }
  if (dom.modeBadge) {
    const label =
      currentFile.fileType === "json"
        ? "JSON"
        : currentFile.fileType === "markdown"
        ? "MD"
        : "TXT";
    dom.modeBadge.textContent = label;
    dom.modeBadge.dataset.mode = currentFile.fileType;
  }
  if (dom.dirtyDot) {
    dom.dirtyDot.classList.toggle("is-dirty", isDirty);
    dom.dirtyDot.title = isDirty ? "未保存修改" : "已同步";
  }
  if (dom.formatBtn) {
    dom.formatBtn.hidden = currentFile.fileType !== "json";
  }
  if (dom.minifyBtn) {
    dom.minifyBtn.hidden = currentFile.fileType !== "json";
  }
  if (typeof document !== "undefined" && document.body) {
    document.body.dataset.fileType = currentFile.fileType;
  }
}

function showStatusToast(text, durationMs = 1600) {
  if (!dom.statusToast) return;
  if (statusToastTimer) clearTimeout(statusToastTimer);
  dom.statusToast.textContent = text;
  dom.statusToast.classList.add("is-visible");
  statusToastTimer = setTimeout(() => {
    dom.statusToast.classList.remove("is-visible");
  }, durationMs);
}

function showErrorBanner(mainMessage, detailMessage = "") {
  if (!dom.errorBanner) return;
  if (dom.errorBannerText) {
    dom.errorBannerText.textContent = mainMessage;
  }
  if (dom.errorBannerDetail) {
    dom.errorBannerDetail.textContent = detailMessage ? `(${detailMessage})` : "";
  }
  dom.errorBanner.hidden = false;
  dom.errorBanner.classList.add("is-visible");
}

function showJsonValidationError(mainMessage, err) {
  let loc;
  if (editorView) {
    loc = locateJsonError(editorView.state, err);
    lastJsonErrorPos = loc.pos;
  } else {
    const message = err instanceof Error ? err.message : String(err);
    loc = { pos: 0, line: 1, col: 1, message };
    lastJsonErrorPos = 0;
  }
  showErrorBanner(
    mainMessage,
    `L${loc.line}:${loc.col} · 点击定位 · ${loc.message}`
  );
  return loc;
}

function hideErrorBanner() {
  lastJsonErrorPos = null;
  if (!dom.errorBanner) return;
  dom.errorBanner.classList.remove("is-visible");
  dom.errorBanner.hidden = true;
}

function setDirtyState(nextDirty, notifyNative = true) {
  const changed = isDirty !== nextDirty;
  isDirty = nextDirty;
  if (dom.dirtyDot) {
    dom.dirtyDot.classList.toggle("is-dirty", isDirty);
  }
  if (changed && notifyNative) {
    postToNative({
      action: "dirtyStateChanged",
      path: currentFile.path,
      isDirty
    });
  }
}

/**
 * Builds the mode-specific CodeMirror 6 extensions for `"markdown"`, `"json"`, or `"text"`.
 */
function getModeExtensions(fileType) {
  if (fileType === "json") {
    return [
      lineNumbers(),
      foldGutter({
        openText: "▾",
        closedText: "▸"
      }),
      bracketMatching(),
      json(),
      lintGutter(),
      linter(qledJsonLinter, { delay: 150 }),
      keymap.of(foldKeymap)
    ];
  }

  if (fileType === "markdown") {
    return [
      markdown(),
      markdownLivePreview()
    ];
  }

  return [];
}

/**
 * Handles Cmd+S (`saveOnly`) inside the editor.
 */
function handleSaveOnly() {
  if (!editorView) return true;
  const content = editorView.state.doc.toString();

  if (currentFile.fileType === "json") {
    try {
      JSON.parse(content);
      hideErrorBanner();
      lastInvalidEscTimestamp = 0;
    } catch (err) {
      const loc = showJsonValidationError(
        "JSON 语法错误，已拦截保存（请修复语法后再保存）",
        err
      );
      postToNative({
        action: "validationFailed",
        path: currentFile.path,
        error: loc.message,
        line: loc.line,
        col: loc.col,
        reason: "saveOnly"
      });
      return true;
    }
  }

  const wasDirty = isDirty;
  currentFile.initialContent = content;
  setDirtyState(false, false);

  postToNative({
    action: "saveOnly",
    path: currentFile.path,
    content,
    isDirty: wasDirty
  });
  showStatusToast("已保存");
  return true;
}

/**
 * Creates the base CodeMirror 6 extension array.
 */
function createEditorExtensions(fileType) {
  return [
    highlightSpecialChars(),
    history(),
    drawSelection(),
    EditorView.lineWrapping,
    syntaxHighlighting(qledHighlightStyle, { fallback: true }),
    keymap.of([
      {
        key: "Escape",
        run: () => {
          window.QledBridge.requestSaveAndClose({ reason: "esc" });
          return true;
        }
      },
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => handleSaveOnly()
      },
      {
        key: "Mod-Shift-f",
        preventDefault: true,
        run: () => {
          if (currentFile.fileType === "json") {
            window.QledBridge.formatJson();
            return true;
          }
          return false;
        }
      },
      {
        key: "Mod-Shift-m",
        preventDefault: true,
        run: () => {
          if (currentFile.fileType === "json") {
            window.QledBridge.minifyJson();
            return true;
          }
          return false;
        }
      },
      indentWithTab,
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap
    ]),
    modeCompartment.of(getModeExtensions(fileType)),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const currentContent = update.state.doc.toString();
        const nextDirty = currentContent !== currentFile.initialContent;
        setDirtyState(nextDirty, true);

        // If user toggled a task checkbox, also emit informational toggleCheck event
        for (const tr of update.transactions) {
          if (tr.isUserEvent("input.toggleCheckbox")) {
            postToNative({
              action: "toggleCheck",
              path: currentFile.path,
              content: currentContent,
              isDirty: nextDirty
            });
          }
        }

        // If in JSON mode and error banner is visible, auto-clear it once valid or refresh error location
        if (
          currentFile.fileType === "json" &&
          dom.errorBanner &&
          !dom.errorBanner.hidden
        ) {
          try {
            JSON.parse(currentContent);
            hideErrorBanner();
            lastInvalidEscTimestamp = 0;
          } catch (err) {
            const loc = locateJsonError(update.state, err);
            lastJsonErrorPos = loc.pos;
            if (dom.errorBannerDetail) {
              dom.errorBannerDetail.textContent = `(L${loc.line}:${loc.col} · 点击定位 · ${loc.message})`;
            }
          }
        }
      }
    })
  ];
}

// ============================================================================
// Pure JSON Transform Helpers (also reusable for unit testing)
// ============================================================================

/**
 * Formats JSON string with 2-space indentation. Throws SyntaxError if invalid.
 * @param {string} text
 * @returns {string}
 */
export function formatJsonText(text) {
  return JSON.stringify(JSON.parse(text), null, 2);
}

/**
 * Minifies JSON string into compact single-line form. Throws SyntaxError if invalid.
 * @param {string} text
 * @returns {string}
 */
export function minifyJsonText(text) {
  return JSON.stringify(JSON.parse(text));
}

// ============================================================================
// Public Native <-> JS Bridge (`window.QledBridge`)
// ============================================================================

const QledBridge = {
  /**
   * Loads a file into the pre-warmed editor instance.
   * @param {{ path: string, content: string, fileType?: "markdown" | "json" | "text", line?: number }} payload
   */
  loadFile(payload = {}) {
    const path = payload.path || "/Untitled.md";
    const content = typeof payload.content === "string" ? payload.content : "";
    const fileType = resolveFileType(payload.fileType, path);
    const targetLine = payload.line ? Number(payload.line) : null;

    currentFile.path = path;
    currentFile.fileType = fileType;
    currentFile.initialContent = content;
    isDirty = false;
    lastInvalidEscTimestamp = 0;
    lastJsonErrorPos = null;
    hideErrorBanner();
    updateHeaderUI();

    // Publish document file path BEFORE creating EditorState so livePreview resolves relative images
    setCurrentFilePath(path);

    if (editorView) {
      // Replace EditorState cleanly to reset undo history for the new file
      const newState = EditorState.create({
        doc: content,
        extensions: createEditorExtensions(fileType)
      });
      editorView.setState(newState);

      if (targetLine && Number.isFinite(targetLine) && targetLine >= 1) {
        const clampedLine = Math.min(
          Math.max(1, Math.floor(targetLine)),
          editorView.state.doc.lines
        );
        const lineObj = editorView.state.doc.line(clampedLine);
        editorView.dispatch({
          selection: { anchor: lineObj.from },
          effects: EditorView.scrollIntoView(lineObj.from, { y: "center" })
        });
      }

      editorView.focus();
    }

    return {
      path: currentFile.path,
      fileType: currentFile.fileType,
      isDirty: false
    };
  },

  /**
   * Validates the current buffer (in JSON mode) and requests save & close.
   * @param {{ reason?: "esc" | "blur" | "force" }} options
   */
  requestSaveAndClose(options = {}) {
    const reason = options.reason || "esc";
    const content = editorView ? editorView.state.doc.toString() : "";

    if (currentFile.fileType === "json") {
      try {
        JSON.parse(content);
        hideErrorBanner();
        lastInvalidEscTimestamp = 0;
      } catch (err) {
        const now = Date.now();
        const isSecondEscWithinWindow =
          reason === "esc" &&
          lastInvalidEscTimestamp > 0 &&
          now - lastInvalidEscTimestamp <= 2000;

        if (reason === "force" || isSecondEscWithinWindow) {
          hideErrorBanner();
          lastInvalidEscTimestamp = 0;
          const forcePayload = {
            action: "forceClose",
            path: currentFile.path,
            reason
          };
          postToNative(forcePayload);
          return forcePayload;
        }

        if (reason === "esc") {
          lastInvalidEscTimestamp = now;
        }

        const loc = showJsonValidationError(
          "JSON 语法错误，已拦截自动保存（再按一次 Esc 放弃修改并关闭）",
          err
        );

        const failPayload = {
          action: "validationFailed",
          path: currentFile.path,
          error: loc.message,
          line: loc.line,
          col: loc.col,
          reason
        };
        postToNative(failPayload);
        return failPayload;
      }
    }

    hideErrorBanner();
    lastInvalidEscTimestamp = 0;

    const savePayload = {
      action: "saveAndClose",
      path: currentFile.path,
      content,
      isDirty,
      reason
    };
    postToNative(savePayload);
    return savePayload;
  },

  /**
   * Formats the JSON buffer with 2-space indentation via a CodeMirror transaction
   * (preserving undo history).
   */
  formatJson() {
    if (!editorView) return false;
    const text = editorView.state.doc.toString();

    try {
      const formatted = formatJsonText(text);

      if (formatted !== text) {
        editorView.dispatch({
          changes: { from: 0, to: text.length, insert: formatted },
          userEvent: "format.json"
        });
      }

      hideErrorBanner();
      lastInvalidEscTimestamp = 0;
      showStatusToast("已美化格式");
      return true;
    } catch (err) {
      const loc = showJsonValidationError(
        "JSON 语法错误，已拦截自动保存（再按一次 Esc 放弃修改并关闭）",
        err
      );
      postToNative({
        action: "validationFailed",
        path: currentFile.path,
        error: loc.message,
        line: loc.line,
        col: loc.col,
        reason: "formatJson"
      });
      return false;
    }
  },

  /**
   * Minifies the JSON buffer into a single compact line via a CodeMirror transaction
   * (preserving undo history).
   */
  minifyJson() {
    if (!editorView) return false;
    const text = editorView.state.doc.toString();

    try {
      const minified = minifyJsonText(text);

      if (minified !== text) {
        editorView.dispatch({
          changes: { from: 0, to: text.length, insert: minified },
          userEvent: "minify.json"
        });
      }

      hideErrorBanner();
      lastInvalidEscTimestamp = 0;
      showStatusToast("已压缩");
      return true;
    } catch (err) {
      const loc = showJsonValidationError(
        "JSON 语法错误，无法压缩（点击错误栏可定位）",
        err
      );
      postToNative({
        action: "validationFailed",
        path: currentFile.path,
        error: loc.message,
        line: loc.line,
        col: loc.col,
        reason: "minifyJson"
      });
      return false;
    }
  },

  /**
   * Copies the exact in-memory text buffer via native `copyText` bridge (or browser Clipboard API).
   */
  copyContent() {
    const text = this.getContent();
    postToNative({
      action: "copyText",
      path: currentFile.path,
      text
    });

    if (
      !hasNativeHandler() &&
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      navigator.clipboard.writeText(text).catch(() => {
        // Ignore clipboard permission rejections in non-WKWebView environments
      });
    }

    showStatusToast("已复制");
    return true;
  },

  /**
   * Jumps the cursor to the last detected JSON validation error position.
   */
  jumpToLastError() {
    return jumpToLastJsonError();
  },

  /**
   * Reveals the current file inside its parent directory in Finder via native Swift bridge.
   */
  revealInFinder() {
    if (!currentFile.path) return false;
    postToNative({
      action: "revealInFinder",
      path: currentFile.path
    });
    return true;
  },

  /**
   * Returns the exact in-memory text buffer without any AST conversion.
   */
  getContent() {
    return editorView ? editorView.state.doc.toString() : "";
  },

  /**
   * Returns current editor state metadata.
   */
  getState() {
    return {
      path: currentFile.path,
      fileType: currentFile.fileType,
      isDirty,
      content: this.getContent(),
      lineCount: editorView ? editorView.state.doc.lines : 0
    };
  },

  /**
   * Returns the underlying CodeMirror 6 EditorView instance.
   */
  getView() {
    return editorView;
  }
};

if (typeof window !== "undefined") {
  window.QledBridge = QledBridge;
}

// ============================================================================
// Bootstrap on DOM Ready (Browser / WKWebView only)
// ============================================================================

function initQledEditor() {
  bindDOMElements();

  const initialState = EditorState.create({
    doc: "",
    extensions: createEditorExtensions("markdown")
  });

  editorView = new EditorView({
    state: initialState,
    parent: dom.editorContainer || document.body
  });

  updateHeaderUI();

  // Global keyboard fallback when focus is on HUD header buttons rather than CodeMirror
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      window.QledBridge.requestSaveAndClose({ reason: "esc" });
    } else if (
      (e.metaKey || e.ctrlKey) &&
      e.key.toLowerCase() === "s" &&
      !e.defaultPrevented
    ) {
      e.preventDefault();
      handleSaveOnly();
    } else if (
      (e.metaKey || e.ctrlKey) &&
      e.shiftKey &&
      e.key.toLowerCase() === "f" &&
      !e.defaultPrevented &&
      currentFile.fileType === "json"
    ) {
      e.preventDefault();
      window.QledBridge.formatJson();
    } else if (
      (e.metaKey || e.ctrlKey) &&
      e.shiftKey &&
      e.key.toLowerCase() === "m" &&
      !e.defaultPrevented &&
      currentFile.fileType === "json"
    ) {
      e.preventDefault();
      window.QledBridge.minifyJson();
    }
  });

  // Notify Swift WKWebView host that QledBridge is ready
  postToNative({ action: "ready" });
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  if (
    document.readyState === "loading" &&
    !document.getElementById("qled-editor-root")
  ) {
    document.addEventListener("DOMContentLoaded", initQledEditor, { once: true });
  } else {
    initQledEditor();
  }
}

/**
 * Qled Markdown Live Preview Engine (Typora-Style Cursor-Aware Decorations)
 *
 * Architecture:
 * - Zero-Conversion Single Source of Truth: EditorState.doc remains pure raw Markdown.
 * - Active Cursor Line(s): Any line (or block: fenced code block, YAML frontmatter, GFM table)
 *   intersecting the current selection reveals 100% of its raw Markdown characters.
 * - Inactive Lines / Blocks (Reading State): Hides raw formatting markers via Decoration.replace
 *   or lightweight widgets and applies Typora-grade typography via Decoration.line and Decoration.mark.
 */

import { StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";

// ============================================================================
// Document Path Context & External Link / Image Path Helpers
// ============================================================================

let currentDocumentFilePath = "";

/**
 * Sets the active document's absolute file path so relative Markdown image URLs
 * can be resolved against the document's parent directory.
 * @param {string} filePath
 */
export function setCurrentFilePath(filePath) {
  currentDocumentFilePath = typeof filePath === "string" ? filePath : "";
}

/**
 * Returns the currently registered document file path.
 * @returns {string}
 */
export function getCurrentFilePath() {
  return currentDocumentFilePath;
}

/**
 * Routes a Cmd/Ctrl+Click Markdown link to the native macOS Swift host (`openURL`),
 * falling back to `window.open` only outside `WKWebView`.
 * @param {string} url
 * @returns {boolean}
 */
export function openExternalLink(url) {
  if (!url) return false;
  const trimmed = String(url).trim();
  if (!trimmed) return false;

  const payload = { action: "openURL", url: trimmed };

  if (typeof window !== "undefined") {
    if (!Array.isArray(window.__qledPostedMessages)) {
      window.__qledPostedMessages = [];
    }
    window.__qledPostedMessages.push(payload);

    try {
      const handler =
        window.webkit &&
        window.webkit.messageHandlers &&
        window.webkit.messageHandlers.qled;
      if (handler && typeof handler.postMessage === "function") {
        handler.postMessage(payload);
        return true;
      }
    } catch (err) {
      console.error("[QledLivePreview] Failed to post openURL to native:", err);
    }

    if (typeof window.open === "function") {
      window.open(trimmed, "_blank", "noopener,noreferrer");
      return true;
    }
  }

  return false;
}

/**
 * Strips optional Markdown angle brackets `<...>` and trailing `"title"` / `'title'`
 * from a link or image destination.
 * @param {string} rawDest
 * @returns {string}
 */
export function normalizeMarkdownDestination(rawDest) {
  let dest = String(rawDest || "").trim();
  if (!dest) return "";

  if (dest.startsWith("<")) {
    const closeIdx = dest.indexOf(">");
    if (closeIdx > 1) {
      return dest.slice(1, closeIdx).trim();
    }
  }

  // Strip optional trailing title: `path/to/img.png "Caption"` or `'Caption'`
  const titleMatch = dest.match(/^(\S+)\s+(?:"[^"]*"|'[^']*')\s*$/);
  if (titleMatch) {
    dest = titleMatch[1];
  }

  return dest;
}

/**
 * Pure-JS POSIX path normalization (handles `.` and `..` without Node `path`).
 * @param {string} rawPath
 * @returns {string}
 */
function normalizePosixPath(rawPath) {
  const isAbs = rawPath.startsWith("/");
  const parts = rawPath.split("/");
  const stack = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!isAbs) {
        stack.push("..");
      }
    } else {
      stack.push(part);
    }
  }
  return (isAbs ? "/" : "") + stack.join("/");
}

/**
 * Encodes a filesystem path into a safe `file://` URL without double-encoding.
 * @param {string} absPath
 * @returns {string}
 */
function pathToFileURL(absPath) {
  const segments = absPath.split("/").map((seg) => {
    try {
      return encodeURIComponent(decodeURIComponent(seg));
    } catch (_) {
      return encodeURIComponent(seg);
    }
  });
  return `file://${segments.join("/")}`;
}

/**
 * Resolves a Markdown image source (`https://`, `data:`, `file://`, `/abs/path`, or relative path)
 * against the active document's parent directory.
 * @param {string} rawSrc
 * @param {string} [docFilePath]
 * @returns {string}
 */
export function resolveImageSrc(rawSrc, docFilePath = currentDocumentFilePath) {
  const clean = normalizeMarkdownDestination(rawSrc);
  if (!clean) return "";

  if (/^(https?:|data:|file:|blob:)/i.test(clean)) {
    return clean;
  }
  if (clean.startsWith("//")) {
    return `https:${clean}`;
  }

  // Strip optional query/fragment when resolving local filesystem paths
  const suffixMatch = clean.match(/^([^?#]+)([?#].*)?$/);
  const localPart = suffixMatch ? suffixMatch[1] : clean;
  const suffix = suffixMatch && suffixMatch[2] ? suffixMatch[2] : "";

  if (localPart.startsWith("/")) {
    return pathToFileURL(normalizePosixPath(localPart)) + suffix;
  }

  if (docFilePath) {
    const normalizedDoc = String(docFilePath).replace(/\\/g, "/");
    const lastSlash = normalizedDoc.lastIndexOf("/");
    const baseDir = lastSlash >= 0 ? normalizedDoc.slice(0, lastSlash) : "";
    if (baseDir) {
      const joined = normalizePosixPath(`${baseDir}/${localPart}`);
      return pathToFileURL(joined) + suffix;
    }
  }

  return clean;
}

/**
 * Extracts a compact display filename from an image source for fallback pills.
 * @param {string} rawSrc
 * @returns {string}
 */
function extractImageLabel(rawSrc) {
  const clean = normalizeMarkdownDestination(rawSrc);
  const withoutQuery = clean.split(/[?#]/)[0];
  const parts = withoutQuery.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || clean || "image";
}

// ============================================================================
// GFM Table Parsing Helpers (Pure Source-First)
// ============================================================================

/**
 * Splits a single GFM table row into trimmed cell strings, respecting:
 * - optional leading/trailing unescaped pipes `|`
 * - escaped pipes `\|`
 * - pipes inside inline code spans `` `a|b` ``
 *
 * @param {string} lineText
 * @returns {string[]}
 */
export function parseTableRow(lineText) {
  let s = String(lineText || "").trim();
  if (!s) return [];

  // Strip optional leading unescaped pipe
  if (s.startsWith("|")) {
    s = s.slice(1);
  }

  // Strip optional trailing unescaped pipe (even number of preceding backslashes)
  if (s.endsWith("|")) {
    let backslashes = 0;
    for (let k = s.length - 2; k >= 0 && s[k] === "\\"; k--) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) {
      s = s.slice(0, -1);
    }
  }

  const cells = [];
  let current = "";
  let inBackticks = 0;

  for (let i = 0; i < s.length; ) {
    const ch = s[i];

    // Handle escaped pipe `\|` (in GFM tables, `\|` produces a literal pipe even inside code spans)
    if (ch === "\\" && i + 1 < s.length && s[i + 1] === "|") {
      current += "|";
      i += 2;
      continue;
    }

    // Track inline code backtick spans so unescaped `|` inside `` `a|b` `` does not split cells
    if (ch === "`") {
      let tickCount = 1;
      while (i + tickCount < s.length && s[i + tickCount] === "`") {
        tickCount += 1;
      }
      if (inBackticks === 0) {
        inBackticks = tickCount;
      } else if (tickCount === inBackticks) {
        inBackticks = 0;
      }
      current += s.slice(i, i + tickCount);
      i += tickCount;
      continue;
    }

    if (ch === "|" && inBackticks === 0) {
      cells.push(current.trim());
      current = "";
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  cells.push(current.trim());
  return cells;
}

const GFM_TABLE_DELIMITER_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/**
 * Parses a GFM table delimiter row into column alignments (`"left" | "center" | "right"`).
 * Returns `null` if the line is not a valid GFM table delimiter row.
 *
 * @param {string} lineText
 * @returns {Array<"left" | "center" | "right"> | null}
 */
export function parseTableAlignments(lineText) {
  const raw = String(lineText || "");
  if (!raw.includes("|")) return null;
  if (!GFM_TABLE_DELIMITER_RE.test(raw)) return null;

  const cells = parseTableRow(raw);
  if (cells.length === 0) return null;

  const alignments = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    const startsColon = cell.startsWith(":");
    const endsColon = cell.endsWith(":");
    if (startsColon && endsColon) {
      alignments.push("center");
    } else if (endsColon) {
      alignments.push("right");
    } else {
      alignments.push("left");
    }
  }
  return alignments;
}

/**
 * Safely renders basic inline Markdown (`code`, `**bold**`, `*italic*`, `~~strike~~`, `[label](url)`)
 * into a DOM parent element using `createElement` / `createTextNode` only (ZERO `innerHTML`).
 *
 * @param {string} text
 * @param {HTMLElement} parent
 */
function renderSafeInlineNodes(text, parent) {
  let i = 0;
  const len = text.length;
  let textBuf = "";

  const flushText = () => {
    if (textBuf.length > 0) {
      parent.appendChild(document.createTextNode(textBuf));
      textBuf = "";
    }
  };

  while (i < len) {
    const rest = text.slice(i);

    // 1. Inline code: `code`
    if (rest[0] === "`") {
      const codeMatch = rest.match(/^(`+)([^`\n]+?)\1/);
      if (codeMatch) {
        flushText();
        const codeEl = document.createElement("code");
        codeEl.className = "cm-md-inline-code";
        codeEl.textContent = codeMatch[2];
        parent.appendChild(codeEl);
        i += codeMatch[0].length;
        continue;
      }
    }

    // 2. Link: [label](url)
    if (rest[0] === "[") {
      const linkMatch = rest.match(/^\[([^\][\n]+)\]\(([^)\n]+)\)/);
      if (linkMatch) {
        flushText();
        const label = linkMatch[1];
        const url = normalizeMarkdownDestination(linkMatch[2]);
        const linkEl = document.createElement("span");
        linkEl.className = "cm-md-link";
        linkEl.dataset.url = url;
        linkEl.title = `${url} (⌘+Click 打开)`;
        renderSafeInlineNodes(label, linkEl);
        parent.appendChild(linkEl);
        i += linkMatch[0].length;
        continue;
      }
    }

    // 3. Bold + Italic: ***text*** or ___text___
    if (rest.startsWith("***") || rest.startsWith("___")) {
      const biMatch = rest.match(/^(\*{3}|_{3})(?=\S)(.+?)(?<=\S)\1/);
      if (biMatch) {
        flushText();
        const strong = document.createElement("strong");
        strong.className = "cm-md-bold";
        const em = document.createElement("em");
        em.className = "cm-md-italic";
        renderSafeInlineNodes(biMatch[2], em);
        strong.appendChild(em);
        parent.appendChild(strong);
        i += biMatch[0].length;
        continue;
      }
    }

    // 4. Bold: **text** or __text__
    if (rest.startsWith("**") || rest.startsWith("__")) {
      const boldMatch = rest.match(/^(\*{2}|_{2})(?=\S)(.+?)(?<=\S)\1/);
      if (boldMatch) {
        flushText();
        const strong = document.createElement("strong");
        strong.className = "cm-md-bold";
        renderSafeInlineNodes(boldMatch[2], strong);
        parent.appendChild(strong);
        i += boldMatch[0].length;
        continue;
      }
    }

    // 5. Strikethrough: ~~text~~
    if (rest.startsWith("~~")) {
      const strikeMatch = rest.match(/^~~(?=\S)(.+?)(?<=\S)~~/);
      if (strikeMatch) {
        flushText();
        const del = document.createElement("del");
        del.className = "cm-md-strikethrough";
        renderSafeInlineNodes(strikeMatch[1], del);
        parent.appendChild(del);
        i += strikeMatch[0].length;
        continue;
      }
    }

    // 6. Italic: *text* or _text_
    if (rest[0] === "*" || rest[0] === "_") {
      const delim = rest[0];
      const prevChar = i > 0 ? text[i - 1] : "";
      const isUnderscoreMidWord = delim === "_" && /[a-zA-Z0-9]/.test(prevChar);
      if (!isUnderscoreMidWord) {
        const italicRegex =
          delim === "*"
            ? /^\*(?=\S)([^*\n]+?)(?<=\S)\*/
            : /^_(?=\S)([^_\n]+?)(?<=\S)_(?![a-zA-Z0-9])/;
        const italicMatch = rest.match(italicRegex);
        if (italicMatch) {
          flushText();
          const em = document.createElement("em");
          em.className = "cm-md-italic";
          renderSafeInlineNodes(italicMatch[1], em);
          parent.appendChild(em);
          i += italicMatch[0].length;
          continue;
        }
      }
    }

    textBuf += text[i];
    i += 1;
  }

  flushText();
}

// ============================================================================
// Live Preview Widgets
// ============================================================================

/**
 * Interactive Task List Checkbox Widget (`- [ ] ` / `- [x] `)
 * Clicking directly dispatches a CodeMirror transaction toggling `[ ]` <-> `[x]`
 * in the underlying buffer without mutating cursor line state prematurely.
 */
class CheckboxWidget extends WidgetType {
  /**
   * @param {boolean} checked
   * @param {number} bracketFrom Exact document offset of `[` in `[ ]` or `[x]`
   * @param {number} lineNumber 1-based line number
   */
  constructor(checked, bracketFrom, lineNumber) {
    super();
    this.checked = checked;
    this.bracketFrom = bracketFrom;
    this.lineNumber = lineNumber;
  }

  eq(other) {
    return (
      other instanceof CheckboxWidget &&
      other.checked === this.checked &&
      other.bracketFrom === this.bracketFrom
    );
  }

  toDOM(view) {
    const wrapper = document.createElement("span");
    wrapper.className = "cm-md-checkbox-wrap";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cm-md-checkbox";
    input.checked = this.checked;
    input.dataset.bracketFrom = String(this.bracketFrom);
    input.dataset.line = String(this.lineNumber);
    input.setAttribute(
      "aria-label",
      this.checked ? "Completed task" : "Incomplete task"
    );

    // Prevent mousedown from moving the cursor onto the task line before click toggles it
    input.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    input.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.toggleTask(view);
    });

    wrapper.appendChild(input);
    return wrapper;
  }

  toggleTask(view) {
    const pos = this.bracketFrom;
    const docLen = view.state.doc.length;
    if (pos < 0 || pos + 3 > docLen) return;

    const currentSlice = view.state.doc.sliceString(pos, pos + 3);
    if (!/^\[[ xX]\]$/.test(currentSlice)) return;

    const currentlyChecked = currentSlice[1].toLowerCase() === "x";
    const nextToken = currentlyChecked ? "[ ]" : "[x]";

    view.dispatch({
      changes: { from: pos, to: pos + 3, insert: nextToken },
      userEvent: "input.toggleCheckbox"
    });
  }

  ignoreEvent() {
    return true;
  }
}

class FrontmatterBadgeWidget extends WidgetType {
  eq(other) {
    return other instanceof FrontmatterBadgeWidget;
  }

  toDOM() {
    const badge = document.createElement("span");
    badge.className = "cm-md-frontmatter-badge";
    badge.textContent = "metadata";
    return badge;
  }

  ignoreEvent() {
    return false;
  }
}

/**
 * Clean Horizontal Divider Widget (`---`, `***`, `___`)
 */
class HorizontalRuleWidget extends WidgetType {
  eq(other) {
    return other instanceof HorizontalRuleWidget;
  }

  toDOM() {
    const hr = document.createElement("span");
    hr.className = "cm-md-hr-widget";
    hr.setAttribute("role", "separator");
    return hr;
  }

  ignoreEvent() {
    return false;
  }
}

/**
 * Unordered List Bullet Widget (`- `, `* `, `+ `)
 */
class BulletWidget extends WidgetType {
  eq(other) {
    return other instanceof BulletWidget;
  }

  toDOM() {
    const bullet = document.createElement("span");
    bullet.className = "cm-md-bullet-widget";
    bullet.textContent = "•";
    return bullet;
  }

  ignoreEvent() {
    return false;
  }
}

/**
 * Lightweight Inline Image Preview Widget (`![alt](url)`)
 * Gracefully degrades to a sleek pill badge (`🖼 <alt || filename>`) on load failure.
 * Clicking places the cursor on the source line so raw Markdown expands immediately.
 */
export class ImagePreviewWidget extends WidgetType {
  /**
   * @param {string} alt
   * @param {string} rawSrc
   * @param {string} resolvedSrc
   * @param {number} lineFrom
   */
  constructor(alt, rawSrc, resolvedSrc, lineFrom) {
    super();
    this.alt = alt;
    this.rawSrc = rawSrc;
    this.resolvedSrc = resolvedSrc;
    this.lineFrom = lineFrom;
  }

  eq(other) {
    return (
      other instanceof ImagePreviewWidget &&
      other.alt === this.alt &&
      other.rawSrc === this.rawSrc &&
      other.resolvedSrc === this.resolvedSrc &&
      other.lineFrom === this.lineFrom
    );
  }

  toDOM(view) {
    const wrap = document.createElement("span");
    wrap.className = "cm-md-image-wrap";
    wrap.title = this.rawSrc;
    wrap.dataset.rawSrc = this.rawSrc;

    const renderFallbackPill = () => {
      while (wrap.firstChild) {
        wrap.removeChild(wrap.firstChild);
      }
      wrap.classList.add("is-fallback");
      const pill = document.createElement("span");
      pill.className = "cm-md-image-fallback";
      pill.title = this.rawSrc;
      pill.textContent = `🖼 ${this.alt || extractImageLabel(this.rawSrc)}`;
      wrap.appendChild(pill);
    };

    if (!this.resolvedSrc) {
      renderFallbackPill();
    } else {
      const img = document.createElement("img");
      img.className = "cm-md-image";
      img.src = this.resolvedSrc;
      img.alt = this.alt;
      img.loading = "lazy";
      img.decoding = "async";
      img.addEventListener("error", renderFallbackPill, { once: true });
      wrap.appendChild(img);

      if (this.alt) {
        const caption = document.createElement("span");
        caption.className = "cm-md-image-caption";
        caption.textContent = this.alt;
        wrap.appendChild(caption);
      }
    }

    wrap.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const targetPos = Math.max(0, Math.min(this.lineFrom, view.state.doc.length));
      view.dispatch({ selection: { anchor: targetPos } });
      view.focus();
    });

    return wrap;
  }

  ignoreEvent() {
    return true;
  }
}

/**
 * Multi-line GFM Table Block Widget (Source-First: clicking any row jumps cursor
 * directly to that source line to reveal raw Markdown).
 */
export class TableWidget extends WidgetType {
  /**
   * @param {{
   *   startLine: number,
   *   endLine: number,
   *   headerLineFrom: number,
   *   headerCells: string[],
   *   alignments: Array<"left" | "center" | "right">,
   *   rows: Array<{ lineNumber: number, lineFrom: number, cells: string[] }>
   * }} table
   */
  constructor(table) {
    super();
    this.table = table;
    this.signature = JSON.stringify(table);
  }

  eq(other) {
    return other instanceof TableWidget && other.signature === this.signature;
  }

  toDOM(view) {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table-wrap";

    const tableEl = document.createElement("table");
    tableEl.className = "cm-md-table";

    // Header row
    const thead = document.createElement("thead");
    const headerTr = document.createElement("tr");
    headerTr.dataset.lineFrom = String(this.table.headerLineFrom);

    this.table.headerCells.forEach((cellText, colIdx) => {
      const th = document.createElement("th");
      const align = this.table.alignments[colIdx] || "left";
      th.style.textAlign = align;
      renderSafeInlineNodes(cellText, th);
      headerTr.appendChild(th);
    });
    thead.appendChild(headerTr);
    tableEl.appendChild(thead);

    // Body rows
    if (this.table.rows.length > 0) {
      const tbody = document.createElement("tbody");
      for (const row of this.table.rows) {
        const tr = document.createElement("tr");
        tr.dataset.lineFrom = String(row.lineFrom);
        row.cells.forEach((cellText, colIdx) => {
          const td = document.createElement("td");
          const align = this.table.alignments[colIdx] || "left";
          td.style.textAlign = align;
          renderSafeInlineNodes(cellText, td);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      }
      tableEl.appendChild(tbody);
    }

    wrap.appendChild(tableEl);

    wrap.addEventListener("mousedown", (e) => {
      const targetEl = e.target instanceof Element ? e.target : null;

      // Support Cmd/Ctrl+Click on links inside rendered table cells
      if ((e.metaKey || e.ctrlKey) && targetEl) {
        const linkEl = targetEl.closest(".cm-md-link");
        if (linkEl && linkEl.dataset.url) {
          e.preventDefault();
          e.stopPropagation();
          openExternalLink(linkEl.dataset.url);
          return;
        }
      }

      // Clicking any table row moves the cursor to that exact source line to reveal raw Markdown
      e.preventDefault();
      e.stopPropagation();
      const rowEl = targetEl ? targetEl.closest("tr[data-line-from]") : null;
      const rawLineFrom = rowEl
        ? Number(rowEl.dataset.lineFrom)
        : this.table.headerLineFrom;
      const targetPos = Math.max(0, Math.min(rawLineFrom, view.state.doc.length));
      view.dispatch({ selection: { anchor: targetPos } });
      view.focus();
    });

    return wrap;
  }

  ignoreEvent() {
    return true;
  }
}

// ============================================================================
// Core Decoration Builder
// ============================================================================

/**
 * Collects all 1-based line numbers that currently intersect with any cursor or selection range.
 * @param {import("@codemirror/state").EditorState} state
 * @returns {Set<number>}
 */
export function getActiveLines(state) {
  const active = new Set();
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let l = startLine; l <= endLine; l++) {
      active.add(l);
    }
  }
  return active;
}

/**
 * Scans inline Markdown constructs within a single line segment `[basePos, basePos + text.length)`
 * on an inactive line, emitting non-overlapping `Decoration.replace` and `Decoration.mark` ranges.
 *
 * @param {string} text
 * @param {number} basePos
 * @param {Array<import("@codemirror/state").Range<Decoration>>} decorations
 * @param {number} [lineFrom]
 */
function scanInlineDecorations(text, basePos, decorations, lineFrom = basePos) {
  let i = 0;
  const len = text.length;

  while (i < len) {
    const rest = text.slice(i);

    // 1. Inline Code: `code`
    if (rest[0] === "`") {
      const codeMatch = rest.match(/^(`+)([^`\n]+?)\1/);
      if (codeMatch) {
        const fullLen = codeMatch[0].length;
        const tickLen = codeMatch[1].length;
        const start = basePos + i;
        const innerStart = start + tickLen;
        const innerEnd = start + fullLen - tickLen;
        const end = start + fullLen;

        decorations.push(Decoration.replace({}).range(start, innerStart));
        decorations.push(
          Decoration.mark({ class: "cm-md-inline-code" }).range(
            innerStart,
            innerEnd
          )
        );
        decorations.push(Decoration.replace({}).range(innerEnd, end));

        i += fullLen;
        continue;
      }
    }

    // 2. Markdown Image: ![alt](url) — MUST be matched BEFORE `[label](url)`!
    if (rest[0] === "!" && rest[1] === "[") {
      const imgMatch = rest.match(/^!\[([^\][\n]*)\]\(([^)\n]+)\)/);
      if (imgMatch) {
        const fullLen = imgMatch[0].length;
        const alt = imgMatch[1];
        const rawSrc = imgMatch[2].trim();
        const resolvedSrc = resolveImageSrc(rawSrc, currentDocumentFilePath);
        const start = basePos + i;
        const end = start + fullLen;

        decorations.push(
          Decoration.replace({
            widget: new ImagePreviewWidget(alt, rawSrc, resolvedSrc, lineFrom)
          }).range(start, end)
        );

        i += fullLen;
        continue;
      }
    }

    // 3. Markdown Link: [label](url)
    if (rest[0] === "[") {
      const linkMatch = rest.match(/^\[([^\][\n]+)\]\(([^)\n]+)\)/);
      if (linkMatch) {
        const fullLen = linkMatch[0].length;
        const label = linkMatch[1];
        const url = normalizeMarkdownDestination(linkMatch[2]);
        const start = basePos + i;
        const labelStart = start + 1;
        const labelEnd = labelStart + label.length;
        const end = start + fullLen;

        // Hide opening `[`
        decorations.push(Decoration.replace({}).range(start, labelStart));
        // Style `label` as link
        decorations.push(
          Decoration.mark({
            class: "cm-md-link",
            attributes: { "data-url": url, title: `${url} (⌘+Click 打开)` }
          }).range(labelStart, labelEnd)
        );
        // Hide closing `](url)`
        decorations.push(Decoration.replace({}).range(labelEnd, end));

        // Allow bold/italic/code inside link label
        scanInlineDecorations(label, labelStart, decorations, lineFrom);

        i += fullLen;
        continue;
      }
    }

    // 4. Bold + Italic: ***text*** or ___text___
    if (rest.startsWith("***") || rest.startsWith("___")) {
      const biMatch = rest.match(/^(\*{3}|_{3})(?=\S)(.+?)(?<=\S)\1/);
      if (biMatch) {
        const fullLen = biMatch[0].length;
        const start = basePos + i;
        const innerStart = start + 3;
        const innerEnd = start + fullLen - 3;
        const end = start + fullLen;

        decorations.push(Decoration.replace({}).range(start, innerStart));
        decorations.push(
          Decoration.mark({ class: "cm-md-bold cm-md-italic" }).range(
            innerStart,
            innerEnd
          )
        );
        decorations.push(Decoration.replace({}).range(innerEnd, end));

        i += fullLen;
        continue;
      }
    }

    // 5. Bold: **text** or __text__
    if (rest.startsWith("**") || rest.startsWith("__")) {
      const boldMatch = rest.match(/^(\*{2}|_{2})(?=\S)(.+?)(?<=\S)\1/);
      if (boldMatch) {
        const fullLen = boldMatch[0].length;
        const innerText = boldMatch[2];
        const start = basePos + i;
        const innerStart = start + 2;
        const innerEnd = start + fullLen - 2;
        const end = start + fullLen;

        decorations.push(Decoration.replace({}).range(start, innerStart));
        decorations.push(
          Decoration.mark({ class: "cm-md-bold" }).range(innerStart, innerEnd)
        );
        decorations.push(Decoration.replace({}).range(innerEnd, end));

        // Allow inline code or italic nested inside bold
        scanInlineDecorations(innerText, innerStart, decorations, lineFrom);

        i += fullLen;
        continue;
      }
    }

    // 6. Strikethrough: ~~text~~
    if (rest.startsWith("~~")) {
      const strikeMatch = rest.match(/^~~(?=\S)(.+?)(?<=\S)~~/);
      if (strikeMatch) {
        const fullLen = strikeMatch[0].length;
        const start = basePos + i;
        const innerStart = start + 2;
        const innerEnd = start + fullLen - 2;
        const end = start + fullLen;

        decorations.push(Decoration.replace({}).range(start, innerStart));
        decorations.push(
          Decoration.mark({ class: "cm-md-strikethrough" }).range(
            innerStart,
            innerEnd
          )
        );
        decorations.push(Decoration.replace({}).range(innerEnd, end));

        i += fullLen;
        continue;
      }
    }

    // 7. Italic: *text* or _text_
    if (rest[0] === "*" || rest[0] === "_") {
      const delim = rest[0];
      const prevChar = i > 0 ? text[i - 1] : "";
      const isUnderscoreMidWord =
        delim === "_" && /[a-zA-Z0-9]/.test(prevChar);

      if (!isUnderscoreMidWord) {
        const italicRegex =
          delim === "*"
            ? /^\*(?=\S)([^*\n]+?)(?<=\S)\*/
            : /^_(?=\S)([^_\n]+?)(?<=\S)_(?![a-zA-Z0-9])/;
        const italicMatch = rest.match(italicRegex);
        if (italicMatch) {
          const fullLen = italicMatch[0].length;
          const start = basePos + i;
          const innerStart = start + 1;
          const innerEnd = start + fullLen - 1;
          const end = start + fullLen;

          decorations.push(Decoration.replace({}).range(start, innerStart));
          decorations.push(
            Decoration.mark({ class: "cm-md-italic" }).range(
              innerStart,
              innerEnd
            )
          );
          decorations.push(Decoration.replace({}).range(innerEnd, end));

          i += fullLen;
          continue;
        }
      }
    }

    i += 1;
  }
}

/**
 * Pre-scans contiguous GFM tables outside YAML frontmatter and fenced code blocks.
 * @param {import("@codemirror/state").EditorState} state
 * @param {Map<number, any>} lineToCodeBlock
 */
export function scanGfmTables(state, lineToCodeBlock = new Map()) {
  const tables = [];
  const totalLines = state.doc.lines;

  for (let lineNum = 1; lineNum < totalLines; lineNum++) {
    if (lineToCodeBlock.has(lineNum) || lineToCodeBlock.has(lineNum + 1)) {
      continue;
    }

    const headerLine = state.doc.line(lineNum);
    if (!headerLine.text.includes("|")) continue;

    const delimiterLine = state.doc.line(lineNum + 1);
    const alignments = parseTableAlignments(delimiterLine.text);
    if (!alignments || alignments.length === 0) continue;

    const headerCells = parseTableRow(headerLine.text);
    if (headerCells.length === 0 || !headerCells.some((c) => c.length > 0)) {
      continue;
    }

    // Standard GFM requires header column count to match delimiter column count
    if (headerCells.length !== alignments.length) {
      continue;
    }

    const colCount = alignments.length;
    const rows = [];
    let endLine = lineNum + 1;

    for (let r = lineNum + 2; r <= totalLines; r++) {
      if (lineToCodeBlock.has(r)) break;
      const rowLine = state.doc.line(r);
      const rowText = rowLine.text;

      if (
        rowText.trim().length === 0 ||
        !rowText.includes("|") ||
        /^\s*#{1,6}\s+/.test(rowText) ||
        /^\s*(`{3,}|~{3,})/.test(rowText)
      ) {
        break;
      }

      const rawCells = parseTableRow(rowText);
      const normalizedCells = [];
      for (let c = 0; c < colCount; c++) {
        normalizedCells.push(c < rawCells.length ? rawCells[c] : "");
      }

      rows.push({
        lineNumber: r,
        lineFrom: rowLine.from,
        cells: normalizedCells
      });
      endLine = r;
    }

    tables.push({
      startLine: lineNum,
      endLine,
      headerLineFrom: headerLine.from,
      headerCells,
      alignments,
      rows
    });

    lineNum = endLine;
  }

  return tables;
}

/**
 * Builds the complete DecorationSet for the current EditorState.
 * @param {import("@codemirror/state").EditorState} state
 */
export function buildLivePreviewDecorations(state) {
  const decorations = [];
  const activeLines = getActiveLines(state);
  const totalLines = state.doc.lines;

  // Pre-scan code blocks & YAML frontmatter so we know which lines belong to raw blocks
  // and whether the cursor is inside any block.
  const codeBlocks = [];

  // 1. Detect YAML Frontmatter block at the very beginning of the document
  if (totalLines >= 2 && state.doc.line(1).text.trim() === "---") {
    for (let l = 2; l <= totalLines; l++) {
      const lineText = state.doc.line(l).text.trim();
      if (lineText === "---" || lineText === "...") {
        codeBlocks.push({
          type: "frontmatter",
          startLine: 1,
          endLine: l,
          lang: "yaml"
        });
        break;
      }
    }
  }

  // 2. Detect Fenced Code Blocks (``` or ~~~)
  let openFence = null;
  for (let lineNum = 1; lineNum <= totalLines; lineNum++) {
    if (
      codeBlocks.some(
        (b) =>
          b.type === "frontmatter" &&
          lineNum >= b.startLine &&
          lineNum <= b.endLine
      )
    ) {
      continue;
    }
    const line = state.doc.line(lineNum);
    const fenceMatch = line.text.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      if (!openFence) {
        openFence = {
          startLine: lineNum,
          marker: fenceMatch[1][0],
          markerLen: fenceMatch[1].length,
          lang: fenceMatch[2].trim()
        };
      } else if (
        fenceMatch[1][0] === openFence.marker &&
        fenceMatch[1].length >= openFence.markerLen &&
        fenceMatch[2].trim() === ""
      ) {
        codeBlocks.push({
          type: "codeblock",
          startLine: openFence.startLine,
          endLine: lineNum,
          lang: openFence.lang
        });
        openFence = null;
      }
    }
  }
  if (openFence) {
    codeBlocks.push({
      type: "codeblock",
      startLine: openFence.startLine,
      endLine: totalLines,
      lang: openFence.lang
    });
  }

  const lineToCodeBlock = new Map();
  for (const block of codeBlocks) {
    let blockIsActive = false;
    for (let l = block.startLine; l <= block.endLine; l++) {
      if (activeLines.has(l)) {
        blockIsActive = true;
        break;
      }
    }
    for (let l = block.startLine; l <= block.endLine; l++) {
      lineToCodeBlock.set(l, { ...block, blockIsActive });
    }
  }

  // 3. Detect GFM Tables outside YAML frontmatter and fenced code blocks
  const gfmTables = scanGfmTables(state, lineToCodeBlock);
  const lineToTable = new Map();
  for (const table of gfmTables) {
    let tableIsActive = false;
    for (let l = table.startLine; l <= table.endLine; l++) {
      if (activeLines.has(l)) {
        tableIsActive = true;
        break;
      }
    }
    for (let l = table.startLine; l <= table.endLine; l++) {
      lineToTable.set(l, { table, tableIsActive });
    }
  }

  for (let lineNum = 1; lineNum <= totalLines; lineNum++) {
    const line = state.doc.line(lineNum);
    const text = line.text;
    const isLineActive = activeLines.has(lineNum);

    // Handle Fenced Code Block & YAML Frontmatter lines
    const codeBlock = lineToCodeBlock.get(lineNum);
    if (codeBlock) {
      const isStart = lineNum === codeBlock.startLine;
      const isEnd =
        lineNum === codeBlock.endLine && lineNum !== codeBlock.startLine;
      const classes = ["cm-md-codeblock-line"];
      if (codeBlock.type === "frontmatter") {
        classes.push("cm-md-frontmatter-line");
      } else {
        classes.push("cm-md-codeblock-fence");
      }
      if (isStart) classes.push("cm-md-codeblock-start");
      if (isEnd) classes.push("cm-md-codeblock-end");

      decorations.push(
        Decoration.line({ class: classes.join(" ") }).range(line.from)
      );

      // Only hide fence markers when the cursor is completely outside the block
      if (!codeBlock.blockIsActive) {
        if (codeBlock.type === "frontmatter") {
          if (isStart) {
            decorations.push(
              Decoration.replace({ widget: new FrontmatterBadgeWidget() }).range(
                line.from,
                line.to
              )
            );
          } else if (isEnd && line.from < line.to) {
            decorations.push(Decoration.replace({}).range(line.from, line.to));
          }
        } else {
          if (isStart) {
            const fencePrefix = text.match(/^(\s*(?:`{3,}|~{3,}))(.*)$/);
            if (fencePrefix && fencePrefix[1].length > 0) {
              const fenceEnd = line.from + fencePrefix[1].length;
              decorations.push(
                Decoration.replace({}).range(line.from, fenceEnd)
              );
              if (fencePrefix[2].trim().length > 0 && fenceEnd < line.to) {
                decorations.push(
                  Decoration.mark({ class: "cm-md-codeblock-lang" }).range(
                    fenceEnd,
                    line.to
                  )
                );
              }
            }
          } else if (isEnd && line.from < line.to) {
            decorations.push(Decoration.replace({}).range(line.from, line.to));
          }
        }
      }
      continue;
    }

    // Handle GFM Table block lines
    const tableInfo = lineToTable.get(lineNum);
    if (tableInfo) {
      const { table, tableIsActive } = tableInfo;
      if (tableIsActive) {
        // Active table: keep 100% raw Markdown text with subtle monospace alignment styling
        const classes = ["cm-md-table-active-line"];
        if (isLineActive) classes.push("cm-md-active-line");
        decorations.push(
          Decoration.line({ class: classes.join(" ") }).range(line.from)
        );
      } else if (lineNum === table.startLine) {
        // Inactive table: emit a single multi-line block widget covering [startLine..endLine]
        const startLineObj = state.doc.line(table.startLine);
        const endLineObj = state.doc.line(table.endLine);
        decorations.push(
          Decoration.replace({
            widget: new TableWidget(table),
            block: true
          }).range(startLineObj.from, endLineObj.to)
        );
        lineNum = table.endLine;
      }
      continue;
    }

    // Active Cursor Line(s): Keep 100% of raw Markdown syntax characters visible!
    if (isLineActive) {
      const activeClasses = ["cm-md-active-line"];
      const headingMatch = text.match(/^(#{1,6})\s+/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        activeClasses.push("cm-md-heading", `cm-md-h${level}`);
      } else if (/^\s*>+\s?/.test(text)) {
        activeClasses.push("cm-md-blockquote", "cm-md-blockquote-active");
      }
      decorations.push(
        Decoration.line({ class: activeClasses.join(" ") }).range(line.from)
      );
      continue;
    }

    // =========================================================================
    // Inactive Line (Reading State): Hide raw markers & apply rich typography
    // =========================================================================

    if (text.trim().length === 0) {
      continue;
    }

    // 1. Horizontal Rule (`---`, `***`, `___`)
    if (
      /^\s*(?:-\s*-\s*-[- \t]*|\*\s*\*\s*\*[* \t]*|_\s*_\s*_[_ \t]*)$/.test(text)
    ) {
      decorations.push(
        Decoration.line({ class: "cm-md-hr-line" }).range(line.from)
      );
      decorations.push(
        Decoration.replace({ widget: new HorizontalRuleWidget() }).range(
          line.from,
          line.to
        )
      );
      continue;
    }

    let contentOffset = 0;
    const lineClasses = [];

    // 2. Blockquotes (`> text`)
    const bqMatch = text.match(/^(\s*>+\s?)/);
    if (bqMatch) {
      lineClasses.push("cm-md-blockquote");
      const bqLen = bqMatch[1].length;
      decorations.push(
        Decoration.replace({}).range(line.from, line.from + bqLen)
      );
      contentOffset += bqLen;
    }

    const restAfterBq = text.slice(contentOffset);

    // 3. Headings (`#` to `######`)
    const headingMatch = restAfterBq.match(/^(#{1,6})(\s+)/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      lineClasses.push("cm-md-heading", `cm-md-h${level}`);
      const prefixLen = headingMatch[1].length + headingMatch[2].length;
      const replaceStart = line.from + contentOffset;
      decorations.push(
        Decoration.replace({}).range(replaceStart, replaceStart + prefixLen)
      );
      contentOffset += prefixLen;
    } else {
      // 4. Task List Checkboxes (`- [ ] ` / `- [x] `)
      const taskMatch = restAfterBq.match(/^(\s*)([-*+]\s+)(\[([ xX])\])(\s+)/);
      if (taskMatch) {
        const indentLen = taskMatch[1].length;
        const bulletLen = taskMatch[2].length;
        const bracketLen = taskMatch[3].length;
        const checked = taskMatch[4].toLowerCase() === "x";
        const trailingSpaceLen = taskMatch[5].length;

        lineClasses.push("cm-md-task-line");
        if (checked) lineClasses.push("cm-md-task-checked");

        const replaceFrom = line.from + contentOffset + indentLen;
        const bracketFrom = replaceFrom + bulletLen;
        const replaceTo = bracketFrom + bracketLen + trailingSpaceLen;

        decorations.push(
          Decoration.replace({
            widget: new CheckboxWidget(checked, bracketFrom, lineNum)
          }).range(replaceFrom, replaceTo)
        );

        contentOffset += indentLen + bulletLen + bracketLen + trailingSpaceLen;

        if (checked && line.from + contentOffset < line.to) {
          decorations.push(
            Decoration.mark({ class: "cm-md-task-completed-text" }).range(
              line.from + contentOffset,
              line.to
            )
          );
        }
      } else {
        // 5. Regular Unordered List (`- item`, `* item`, `+ item`)
        const ulMatch = restAfterBq.match(/^(\s*)([-*+])(\s+)/);
        if (ulMatch) {
          const indentLen = ulMatch[1].length;
          const markerLen = ulMatch[2].length;
          const spaceLen = ulMatch[3].length;
          const markerFrom = line.from + contentOffset + indentLen;
          const markerTo = markerFrom + markerLen + spaceLen;

          lineClasses.push("cm-md-list-line");
          decorations.push(
            Decoration.replace({ widget: new BulletWidget() }).range(
              markerFrom,
              markerTo
            )
          );
          contentOffset += indentLen + markerLen + spaceLen;
        }
      }
    }

    if (lineClasses.length > 0) {
      decorations.push(
        Decoration.line({ class: lineClasses.join(" ") }).range(line.from)
      );
    }

    // 6. Inline Formatting (code, images, links, bold, italic, strikethrough)
    if (contentOffset < text.length) {
      scanInlineDecorations(
        text.slice(contentOffset),
        line.from + contentOffset,
        decorations,
        line.from
      );
    }
  }

  return Decoration.set(decorations, true);
}

/**
 * CodeMirror 6 StateField providing the Typora-style Cursor-Aware Live Preview decorations.
 */
export const livePreviewField = StateField.define({
  create(state) {
    return buildLivePreviewDecorations(state);
  },
  update(decorations, tr) {
    if (tr.docChanged || tr.selection) {
      return buildLivePreviewDecorations(tr.state);
    }
    return decorations;
  },
  provide: (field) => EditorView.decorations.from(field)
});

/**
 * Click handler extension for Cmd/Ctrl+Click on links in Markdown Live Preview.
 * Routes through the native macOS `openURL` WKWebView bridge so links open cleanly
 * in the default browser or macOS handler instead of silently failing in `window.open`.
 */
export const livePreviewLinkHandler = EditorView.domEventHandlers({
  mousedown(event) {
    if (event.metaKey || event.ctrlKey) {
      const target =
        event.target instanceof Element
          ? event.target.closest(".cm-md-link")
          : null;
      if (target && target.dataset.url) {
        event.preventDefault();
        openExternalLink(target.dataset.url);
        return true;
      }
    }
    return false;
  }
});

/**
 * Complete Markdown Live Preview extension bundle.
 */
export function markdownLivePreview() {
  return [livePreviewField, livePreviewLinkHandler];
}

<p align="center">
  <img src="Resources/AppIcon.png" alt="Qled App Icon" width="104" height="104" />
</p>

<h1 align="center">Qled</h1>

<p align="center">
  <strong>Editable Quick Look for Markdown &amp; JSON — Zero Format Rewrite</strong>
</p>

<p align="center">
  A 0ms-wakeup, native macOS floating HUD editor built with Swift, AppKit, WKWebView, and CodeMirror 6 — zero Electron.
</p>

<p align="center">
  <a href="README.md"><strong>English</strong></a> &nbsp;·&nbsp;
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-13.0%2B-15202B?style=flat-square&logo=apple&logoColor=F59E0B" alt="macOS 13.0+" />
  <img src="https://img.shields.io/badge/Swift-5.9%2B-15202B?style=flat-square&logo=swift&logoColor=F59E0B" alt="Swift 5.9+" />
  <img src="https://img.shields.io/badge/Stack-AppKit%20%2B%20CodeMirror%206-15202B?style=flat-square&color=F59E0B" alt="AppKit + CodeMirror 6" />
  <img src="https://img.shields.io/badge/Release-v0.1.0-15202B?style=flat-square&color=2DD4BF" alt="Release v0.1.0" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT--NC%20(No%20Claude%20%C2%B7%20Non--Commercial)-15202B?style=flat-square&color=EF4444" alt="MIT-NC License (No Claude · Non-Commercial)" /></a>
</p>

---

## Why Qled?

macOS **Quick Look (`Space`)** lets you glance at a `.md` or `.json` file instantly — but the moment you want to check off a task, tweak a config value, or fix a typo, you have to launch a heavyweight IDE or editor, slide out of your full-screen Space, and break your flow.

**Qled (Quick Look Editor)** turns Quick Look into an **editable, lossless floating HUD**:

- **Zero format rewrite**: Unlike AST-based WYSIWYG editors (BlockNote / ProseMirror / Milkdown) that parse Markdown into a tree and re-serialize on save, Qled uses a **Source-First Buffer + Decoration Layer**. Your exact bytes stay untouched.
- **Zero-touch read-only peeks**: If you open a file just to read and press `Esc` without editing, Qled **never touches the disk** — preserving `mtime`, Git status, and file-watcher peace.
- **Companion to [Glint](https://github.com/catclever/glint)**: Together, **Glint** (*Ion Cyan* `#2DD4BF`, for web URLs) and **Qled** (*Amber Gold* `#F59E0B`, for local `.md`/`.json` files) form a unified, zero-flow-interruption macOS HUD family.

---

## Design Philosophy

Qled shares the exact same desktop interaction paradigm with its sibling project **[Glint](https://github.com/catclever/glint)**:

> **Invisible in the background · Piercing full-screen Spaces · Native micro-shell · 0ms responsiveness · Vanish on exit · Never encroaching on your primary apps.**

1. **Zero Flow Interruption & Space Piercing**: Runs as an `LSUIElement = true` accessory agent (no Dock icon, no `⌘Tab` clutter). Its frosted `.hudWindow` `NSPanel` (`.nonactivatingPanel`, `.canJoinAllSpaces`, `.fullScreenAuxiliary`, `.transient`) floats cleanly over any full-screen app without triggering macOS Space transitions.
2. **A Restrained Buffer Layer, Not a Replacement**: Qled registers `.md`/`.markdown`/`.json` as `Alternate` editor — it never hijacks your Finder defaults and never tries to become Obsidian, Typora, or VS Code. No file tree, no multi-tab chrome, no bloat.
3. **0ms Responsiveness & Ephemeral Closed Loop**: A single pre-warmed `WKWebView` sits ready inside the hidden `NSPanel` for instant wakeup. Dismissing with **`Esc`** or **`⌘W`** atomically saves *only* if dirty and gently restores keyboard focus to the exact calling app; clicking outside (`blur`) hides quietly without stealing focus back.
4. **Native Micro-Shell + System WebKit (Zero Electron)**: A tiny **~199 KB** native Swift binary + single-file pre-bundled CodeMirror 6 frontend (`~620 KB`) wrapped in native AppKit vibrancy and a `14pt` continuous-corner **Amber Gold** micro-glow border (`#F59E0B` @ 35%).

### The Sibling Suite: Glint & Qled

| Dimension | [Glint](https://github.com/catclever/glint) (Web Layer) | **Qled** (Local File Layer) |
| :--- | :--- | :--- |
| **Slogan** | *Quick Look for URL page* | *Editable Quick Look for Markdown & JSON* |
| **Theme Accent** | Ion Cyan (`#2DD4BF`) on `#0F172A` | Amber Gold (`#F59E0B`) on `#15202B` |
| **Scope** | Wild web links & daily Web tools | Local `.md`, `.markdown`, `.json` files |
| **Exit Lifecycle** | Burn after reading (or `⌘O` promote to main browser) | Zero-touch on read-only; atomic guarded save on edit |
| **Architecture** | Swift + AppKit `NSPanel` + `WKWebView` | Swift + AppKit `NSPanel` + Pre-warmed `WKWebView` + CM6 |

---

## Feature Highlights

### 1. Markdown Mode (`.md` / `.markdown`) — Source-First Live Preview
- **Cursor-Aware Typography**: Inactive lines hide raw Markdown markers (`#`, `**`, `*`, `` ` ``, `> `, `---`) and apply clean Typora-style typography. Move your cursor onto any line (or block) and **100% of raw Markdown characters immediately expand** for seamless editing.
- **GFM Tables**: Multi-line block decoration renders clean translucent tables (handling escaped pipes `\|`, inline code `` `a|b` ``, alignments, and inline formatting inside cells). Click any row to instantly expand raw Markdown right at that line.
- **Inline Image Previews**: Recognizes `![alt](url)` cleanly before link parsing (never leaving a stray `!`). Displays lightweight rounded thumbnails for both remote URLs and local relative/absolute paths, degrading gracefully to a pill badge on error. Click to edit raw syntax.
- **Interactive Task Checkboxes**: Click `- [ ]` / `- [x]` directly to toggle the underlying raw text without moving your cursor onto the line.
- **Isolated YAML Frontmatter & Fenced Code Blocks**: Frontmatter collapses neatly into a `metadata` badge; fenced code blocks reveal raw fences when your cursor enters.
- **Native `⌘+Click` Link Bridge**: Clicking links with `⌘` routes cleanly through Swift (`NSWorkspace.shared.open`), opening external URLs straight through your default handler (e.g., **Velja → Glint**).

### 2. JSON Mode (`.json`) — Guarded Atomic Editing
- **Syntax Highlighting, Folding & Cross-Engine Linting**: Line numbers, code folding gutter, bracket matching, and JavaScriptCore/V8/Lezer-compatible error detection.
- **Guarded Save (Anti-Corruption)**: Pressing `Esc` or clicking outside with invalid JSON flashes a **red warning border**, shakes the panel subtly, and blocks auto-save so you never corrupt config files. Press `Esc` twice within 2 seconds (or click **"放弃修改并关闭"**) to force-discard.
- **Clickable Error Jump**: Clicking the red error banner jumps the cursor directly to the offending `L<line>:<col>` and centers it in view.
- **Format, Minify & Copy**: One-key Pretty Print (**`⌘⇧F`**), Minify (**`⌘⇧M`**) — both undo-safe CodeMirror transactions — and native clipboard Copy via `NSPasteboard`.

### 3. Native macOS HUD Conveniences
- **Click Path to Reveal in Finder**: Click the file path in the compact `36px` header bar to open its parent folder in Finder and highlight the exact file (falls back to the nearest existing ancestor directory for new unsaved files).
- **Custom URL Scheme (`qled://`)**: Supports `qled://open?path=/abs/path/file.md&line=12`, `qled://open?path=~/file.md#L12`, and `file://` URLs.
- **Seamless Focus Restoration**: Tracks `previousApp` on launch and restores focus gently on `Esc` / `⌘W` / force-close without triggering Space switches.
- **Light & Dark Vibrancy**: Automatically adapts to macOS Light and Dark appearances with native `NSVisualEffectView` (`.hudWindow`).

---

## Real-World Synergy: Editing Glint's Config with Qled

The two apps connect naturally in everyday use:

```bash
# 1. Open Glint's JSON configuration right over your full-screen terminal
open "qled://open?path=~/.config/glint/config.json"

# 2. Edit a domain or shortcut, test Pretty Print (⌘⇧F) or Minify (⌘⇧M)
#    - Accidentally delete a comma? Qled flashes red & blocks corrupt save.
#    - Click the red banner to jump straight to the exact line & column.
#    - Just peeking? Press Esc — file mtime stays completely untouched!

# 3. Inside any Markdown note open in Qled, press ⌘+Click on a link:
#    Qled hands it off natively to macOS / Velja → Glint opens it in a cyan Peek HUD!
```

---

## Keyboard Shortcuts

| Shortcut | Action | Mode |
| :--- | :--- | :--- |
| **`Esc`** | Validate & atomically save (only if dirty), dismiss & restore focus | All |
| **`Esc` × 2** (within 2s) | Force-discard invalid JSON edits and close | JSON |
| **`⌘S`** | Save in place without closing (blocked if JSON invalid) | All |
| **`⌘W`** | Close HUD & restore focus | All |
| **`⌘F`** | Find / search inside document | All |
| **`⌘O`** | Open file dialog | All |
| **`⌘⇧F`** | Pretty-print JSON (2-space indent, undo-safe) | JSON |
| **`⌘⇧M`** | Minify JSON (undo-safe) | JSON |
| **`⌘ + Click`** on link | Open URL via native macOS handler (routes to Velja / Glint) | Markdown |
| **Click** header path | Reveal file inside its parent directory in Finder | All |
| **Click** error banner | Jump cursor directly to JSON syntax error location | JSON |
| **Click** checkbox | Toggle `- [ ]` ↔ `- [x]` directly in raw Markdown | Markdown |

---

## Installation

### Option 1 · Download Prebuilt Release (Recommended)
1. Download **`Qled-v0.1.0-macos-arm64.dmg`** (or `.zip`) from the [Releases](https://github.com/catclever/qled/releases) page.
2. Drag **`Qled.app`** into `/Applications`.
3. Because v0.1.0 is ad-hoc signed (not yet notarized with an Apple Developer ID), clear the quarantine attribute once before first launch:
   ```bash
   xattr -cr /Applications/Qled.app
   ```
4. Launch `Qled.app` once to register the `qled://` URL scheme and appear in the menu bar.

### Option 2 · Build from Source
Requirements: **macOS 13.0+**, **Swift 5.9+** (Xcode or Command Line Tools), **Node.js** (only needed if modifying `WebEditor/`).

```bash
git clone https://github.com/catclever/qled.git
cd qled

# Build Release bundle, install to /Applications/Qled.app, and register qled://
bash scripts/build_app.sh --release --install

# Optional: rebuild the CodeMirror 6 single-file HTML bundle from source
bash scripts/build_app.sh --release --rebuild-web --install
```

To package public release artifacts (`DMG`, `ZIP`, `SHA256SUMS.txt`):
```bash
bash scripts/package_release.sh
```

---

## Companion Project

- **[Glint](https://github.com/catclever/glint)** — *Quick Look for URL page*. Native macOS transient peek browser & keep-alive web tool drawer built on the same zero-flow-interruption design philosophy.

---

## License

Released under the **[MIT-NC License (MIT + No Claude + Non-Commercial)](LICENSE)**. Free for personal, educational, and non-commercial use. Commercial use or use/processing/training by Anthropic or Claude-family models/services requires prior written permission from the copyright holder.

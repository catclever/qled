#!/usr/bin/env node
/**
 * Assembles the self-contained `Sources/Qled/Resources/index.html` from
 * `WebEditor/src/styles.css` and the bundled `WebEditor/dist/editor.bundle.js`.
 *
 * Usage:
 *   cd WebEditor && npm run build && npm run build:html
 *
 * Optional CLI overrides (useful for sandboxed testing):
 *   node scripts/build_html.mjs --css <path> --bundle <path> --out <path>
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webEditorDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(webEditorDir, "..");

function parseArgs(argv) {
  const opts = {
    css: path.join(webEditorDir, "src", "styles.css"),
    bundle: path.join(webEditorDir, "dist", "editor.bundle.js"),
    out: path.join(repoRoot, "Sources", "Qled", "Resources", "index.html")
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--css" && argv[i + 1]) {
      opts.css = path.resolve(argv[++i]);
    } else if (arg === "--bundle" && argv[i + 1]) {
      opts.bundle = path.resolve(argv[++i]);
    } else if (arg === "--out" && argv[i + 1]) {
      opts.out = path.resolve(argv[++i]);
    }
  }
  return opts;
}

const { css: cssPath, bundle: bundlePath, out: outPath } = parseArgs(
  process.argv.slice(2)
);

if (!fs.existsSync(cssPath)) {
  console.error(`[build:html] Missing stylesheet: ${cssPath}`);
  process.exit(1);
}

if (!fs.existsSync(bundlePath)) {
  console.error(
    `[build:html] Missing JS bundle: ${bundlePath}\nRun "npm run build" in WebEditor/ first.`
  );
  process.exit(1);
}

const styles = fs.readFileSync(cssPath, "utf8").trimEnd();
const rawBundle = fs.readFileSync(bundlePath, "utf8").trimEnd();
// Escape any literal `</script>` sequence inside the JS bundle to prevent premature tag closure.
const safeBundle = rawBundle.replace(/<\/script>/gi, "<\\/script>");

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>Qled</title>
  <style id="qled-styles">
${styles}

  </style>
</head>
<body data-file-type="markdown">
  <div id="qled-app">
    <header id="qled-header">
      <div class="qled-header-left">
        <span id="qled-mode-badge" class="qled-mode-badge" data-mode="markdown">MD</span>
        <span id="qled-filename" class="qled-filename">Untitled.md</span>
        <span id="qled-dirty-dot" class="qled-dirty-dot" title="已同步"></span>
        <span id="qled-filepath" class="qled-filepath"></span>
      </div>
      <div class="qled-header-right">
        <span id="qled-status-toast" class="qled-status-toast"></span>
        <button id="qled-format-btn" class="qled-btn" type="button" hidden title="快捷键: ⌘⇧F">美化格式</button>
        <button id="qled-minify-btn" class="qled-btn" type="button" hidden title="快捷键: ⌘⇧M">压缩</button>
        <button id="qled-copy-btn" class="qled-btn" type="button" title="复制全文">复制</button>
        <span class="qled-shortcut-hint" title="Esc 自动保存并关闭">Esc 关闭</span>
      </div>
    </header>

    <div id="qled-error-banner" role="alert" hidden>
      <div class="qled-error-content" title="点击跳转到错误位置">
        <span id="qled-error-banner-text">JSON 语法错误，已拦截自动保存（再按一次 Esc 放弃修改并关闭）</span>
        <span id="qled-error-banner-detail"></span>
      </div>
      <button id="qled-force-close-btn" class="qled-error-btn" type="button">放弃修改并关闭</button>
    </div>

    <main id="qled-editor-root"></main>
  </div>

  <script id="qled-bundle">
${safeBundle}

  </script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, html, "utf8");
console.log(
  `[build:html] Generated ${path.relative(repoRoot, outPath)} (${Buffer.byteLength(html, "utf8")} bytes)`
);

<p align="center">
  <img src="Resources/AppIcon.png" alt="Qled App Icon" width="104" height="104" />
</p>

<h1 align="center">Qled</h1>

<p align="center">
  <strong>Editable Quick Look for Markdown &amp; JSON — Zero Format Rewrite</strong>
</p>

<p align="center">
  基于 Swift + AppKit + WKWebView + CodeMirror 6 纯原生打造的 0ms 唤醒悬浮微编辑器 —— 零 Electron 依赖。
</p>

<p align="center">
  <a href="README.md">English</a> &nbsp;·&nbsp;
  <a href="README.zh-CN.md"><strong>简体中文</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-13.0%2B-15202B?style=flat-square&logo=apple&logoColor=F59E0B" alt="macOS 13.0+" />
  <img src="https://img.shields.io/badge/Swift-5.9%2B-15202B?style=flat-square&logo=swift&logoColor=F59E0B" alt="Swift 5.9+" />
  <img src="https://img.shields.io/badge/技术栈-AppKit%20%2B%20CodeMirror%206-15202B?style=flat-square&color=F59E0B" alt="AppKit + CodeMirror 6" />
  <img src="https://img.shields.io/badge/Release-v0.1.0-15202B?style=flat-square&color=2DD4BF" alt="Release v0.1.0" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT--NC%20(No%20Claude%20%C2%B7%20%E9%9D%9E%E5%95%86%E4%B8%9A)-15202B?style=flat-square&color=EF4444" alt="MIT-NC License (No Claude · 非商业)" /></a>
</p>

---

## 为什么做 Qled？

macOS 的 **Quick Look（空格预览）** 让我们能瞬间扫一眼本地 `.md` 或 `.json` 文件——但只要你想顺手勾掉一个待办、改一个配置字段或修一个错别字，还是得唤醒重型 IDE 或编辑器、猛地横滑切走全屏空间，彻底打断专注心流。

**Qled（Quick Look Editor）** 把 Quick Look 升级为**「可编辑、零格式篡改」的悬浮 HUD**：

- **零格式改写（Source-First）**：坚决拒绝 BlockNote / ProseMirror / Milkdown 这类把 Markdown 解析成 AST 再反向序列化的编辑器；底层缓冲永远是纯文本真源，排版全由 CodeMirror 6 装饰层完成，**保存绝不改动你的任何一个空格与换行**。
- **只读零触盘**：打开文件扫一眼没做任何修改就按 `Esc` 退出时，Qled **绝不写盘**，完整保留原文件 `mtime`，不误触发 Git、构建监听或云盘同步。
- **[Glint](https://github.com/catclever/glint) 的本地文件姊妹篇**：**Glint**（电弧青 `#2DD4BF`，负责外部网页与高频 Web 工具）与 **Qled**（琥珀金 `#F59E0B`，负责本地 `.md`/`.json`）共享同一套零心流打断桌面交互范式，冷暖成对。

---

## 设计哲学（Design Philosophy）

Qled 与姊妹项目 **[Glint](https://github.com/catclever/glint)** 遵循完全一致的底层桌面效率哲学：

> **后台隐身 · 全屏穿透 · 原生微壳 · 0ms 瞬态 · 用完即隐 · 不越界打扰主力。**

1. **零心流打断与空间穿透**：以 `LSUIElement = true` 后台隐身运行（无 Dock 图标、不污染 `⌘Tab`），使用无红绿灯 `.hudWindow` 毛玻璃 `NSPanel`（`.nonactivatingPanel` + `.canJoinAllSpaces` + `.fullScreenAuxiliary` + `.transient`），直接浮现在任意全屏 App 正上方，彻底告别 Space 横滑动画。
2. **克制的「轻骑兵缓冲层」，绝不越界替代主力**：`.md` / `.markdown` / `.json` 仅注册为 `Alternate` 编辑器，绝不劫持 Finder 默认打开方式；不做侧边文件树、不做多标签页、不试图取代 Obsidian / Typora / VS Code。
3. **0ms 响应与「召之即来、挥之即去」的闭环**：应用启动时即预热单个隐藏 `WKWebView`，随时毫秒级弹出。按 **`Esc` / `⌘W`** 退场时自动校验并在有改动时原子落盘，同时将键盘焦点温和归还给唤起前的原应用；点击窗口外部（`blur`）则静默收起，不抢夺你刚点击的应用焦点。
4. **原生微壳 + 系统 WebKit（反 Electron 美学）**：原生 Swift `arm64` 二进制仅 **~199 KB**，搭配单文件预打包 CodeMirror 6 前端（`~620 KB`）、`14pt` 连续圆角与 **琥珀金 `#F59E0B` @ 35% 微光描边**，干净克制。

### 冷暖双生姊妹套件：Glint & Qled

| 维度 | [Glint](https://github.com/catclever/glint)（网页端） | **Qled**（本地文件端） |
| :--- | :--- | :--- |
| **Slogan** | *Quick Look for URL page* | *Editable Quick Look for Markdown & JSON* |
| **主题色** | 电弧青 `#2DD4BF`（深空底 `#0F172A`） | 琥珀金 `#F59E0B`（深空底 `#15202B`） |
| **接管对象** | 外部野生链接 & 高频 Web 工具 | 本地 `.md`、`.markdown`、`.json` 文件 |
| **退场终点** | 阅后即焚（或 `⌘O` 晋升主力浏览器） | 只读零触盘；修改则校验后原子落盘 |
| **技术架构** | Swift + AppKit `NSPanel` + `WKWebView` | Swift + AppKit `NSPanel` + 预热 `WKWebView` + CM6 |

---

## 核心特性

### 一、Markdown 模式（`.md` / `.markdown`）—— Source-First Live Preview
- **Typora 式光标感知渲染**：非光标行自动隐藏原始标记（`#`、`**`、`*`、`` ` ``、`>`、`---`）呈现舒适排版；光标移入任意行或代码块，**100% 原始 Markdown 语法立刻展开**，编辑直觉零切换成本。
- **GFM 表格块级预览**：非光标时以多行毛玻璃表格 Widget 清爽呈现（完整兼容转义管道符 `\|`、行内代码 `` `a|b` ``、列对齐与单元格内粗斜体/代码/链接）；点击表格任意一行即刻精确展开纯文本源码。
- **图片 `![alt](url)` 识别与轻量缩略图**：优先于链接正则匹配（绝不再残留孤立 `!`）；同时支持远程 URL 与基于当前 `.md` 目录解析的本地相对/绝对路径，加载失败优雅降级为胶囊徽章，点击即可编辑源码。
- **可交互任务勾选框**：直接点击 `- [ ]` / `- [x]` 修改底层纯文本，无需移动光标。
- **YAML Frontmatter 隔离与围栏代码块**：顶部 Frontmatter 折叠为 `metadata` 徽章，与列表语法互不干扰。
- **原生 `⌘+点击` 链接桥接**：按住 `⌘` 点击文档内链接直接经由 Swift（`NSWorkspace.shared.open`）交给系统处理，自然衔接 **Velja → Glint** 瞬态预览。

### 二、JSON 模式（`.json`）—— 防写坏原子编辑
- **高亮、折叠与跨引擎 Linter**：内置行号、折叠栏、括号匹配及兼容 WebKit JSC / V8 / Lezer 的语法诊断。
- **语法错误守门员（防写坏配置）**：JSON 非法时按 `Esc` 或失焦会触发**红框震动警示 + 顶部横幅**并拦截保存；2 秒内连按两次 `Esc`（或点击「放弃修改并关闭」）才强制放弃退出。
- **报错横幅点击定位**：点击红色报错条，光标直接跳至出错的 `L<行>:<列>` 并居中滚入视野。
- **美化、压缩与原生复制**：一键美化（**`⌘⇧F`**）、压缩（**`⌘⇧M`**），均作为可撤销 CodeMirror 事务执行；顶栏「复制」按钮经由 Swift `NSPasteboard` 桥接，确保本地文件模式下 100% 可用。

### 三、macOS 原生细节体验
- **点击路径直达 Finder**：点击顶栏 `36px` 区域内的文件路径，直接调用 `activateFileViewerSelecting` **打开文件所在目录并高亮选中该文件**（未落盘新文件自动打开最近存在的父目录）。
- **自定义协议 `qled://`**：支持 `qled://open?path=/abs/path/file.md&line=12`、`qled://open?path=~/file.md#L12` 及 `file://` URL。
- **焦点无缝归还**：弹出前自动记录 `previousApp`，`Esc` / `⌘W` / 强制关闭时温和归还焦点而不触发 Space 切换。
- **双色毛玻璃自适应**：自动跟随 macOS 深色/浅色外观与 `.hudWindow` 透底材质。

---

## 双项目联动演示：用 Qled 编辑 Glint 配置

在日常工作流中，两者是天衣无缝的黄金搭档：

```bash
# 1. 在全屏终端上方直接悬浮打开 Glint 的 JSON 配置文件
open "qled://open?path=~/.config/glint/config.json"

# 2. 改域名、调快捷键、试一键美化（⌘⇧F）或压缩（⌘⇧M）：
#    - 手滑删了逗号？红框震动 + 拦截保存，点击红条秒跳报错行列。
#    - 只是扫一眼？按 Esc 直接退场，文件 mtime 丝毫不变！

# 3. 在 Qled 打开的任意 Markdown 文档里按住 ⌘ 点击外链：
#    自动经由系统 / Velja 拉起电弧青 Glint 预览窗！
```

---

## 快捷键一览

| 快捷键 | 功能 | 模式 |
| :--- | :--- | :--- |
| **`Esc`** | 校验并原子保存（仅修改过时写盘），收起并归还焦点 | 全部 |
| **`Esc` × 2**（2 秒内） | 放弃非法 JSON 修改并强制关闭 | JSON |
| **`⌘S`** | 原地保存不关闭（JSON 非法时拦截） | 全部 |
| **`⌘W`** | 关闭 HUD 并归还焦点 | 全部 |
| **`⌘F`** | 文档内查找 | 全部 |
| **`⌘O`** | 打开文件对话框 | 全部 |
| **`⌘⇧F`** | JSON 美化格式化（2 空格缩进，可撤销） | JSON |
| **`⌘⇧M`** | JSON 压缩（可撤销） | JSON |
| **`⌘ + 点击` 链接** | 原生交给系统打开（直通 Velja / Glint） | Markdown |
| **点击顶栏路径** | 在 Finder 中打开所在目录并选中该文件 | 全部 |
| **点击报错红条** | 光标直跳 JSON 语法出错行列 | JSON |
| **点击勾选框** | 原地切换 `- [ ]` ↔ `- [x]` | Markdown |

---

## 安装与构建

### 方式一：下载 Release 安装包（推荐）
1. 前往 [Releases](https://github.com/catclever/qled/releases) 页面下载 **`Qled-v0.1.0-macos-arm64.dmg`**（或 `.zip`）。
2. 将 **`Qled.app`** 拖入 `/Applications`。
3. 由于 `v0.1.0` 使用 Ad-hoc 签名（暂未申请 Apple 公证），首次启动前在终端执行一次：
   ```bash
   xattr -cr /Applications/Qled.app
   ```
4. 启动一次 `Qled.app` 完成 `qled://` 协议注册并常驻菜单栏。

### 方式二：从源码构建
环境要求：**macOS 13.0+**、**Swift 5.9+**（Xcode 或 Command Line Tools）；仅在修改 `WebEditor/` 时需要 **Node.js**。

```bash
git clone https://github.com/catclever/qled.git
cd qled

# 构建 Release 并安装至 /Applications/Qled.app（自动注册 qled://）
bash scripts/build_app.sh --release --install

# 如需从源码重编 CodeMirror 6 单文件前端 bundle：
bash scripts/build_app.sh --release --rebuild-web --install
```

一键打包公开分发产物（`DMG`、`ZIP`、`SHA256SUMS.txt`）：
```bash
bash scripts/package_release.sh
```

---

## 姊妹项目

- **[Glint](https://github.com/catclever/glint)** — *Quick Look for URL page*。基于同一套「零心流打断」哲学打造的 macOS 原生瞬态网页预览窗与常驻工具抽屉。

---

## 开源协议

本项目采用 **[MIT-NC 协议（MIT + No Claude + 非商业开源）](LICENSE)**：允许个人、教育及非商业场景自由使用与修改；禁止商业用途，且未经版权持有人书面许可，禁止 Anthropic 及任何 Claude 系列模型/代理/服务使用、分析、修改或训练本项目代码与文档。

# Qled 悬浮微编辑器演示 (Demo)

欢迎体验 **Qled (Quick Look Editor)**！这是一个 **0ms 唤醒、跨全屏空间悬浮、保存绝不转格式** 的预览式编辑器。

---

## 1. Typora 式光标感知渲染 (Live Preview)

试着用鼠标点击下面任意一行，你会发现**光标所在行会立刻展开原始 Markdown 标记**，而光标移开后则恢复为精美的排版视图：

- **加粗文字** 与 *斜体强调* 以及 ~~删除线效果~~
- 行内代码胶囊：`NSPanel`、`WKWebView`、`CodeMirror 6`
- 外部链接样式：[Qled Architecture Spec](https://example.com/qled)

> 这是一段引用块（Blockquote）。当光标不在这一行时，左侧的 `>` 符号会自动隐藏并渲染为优雅的竖线。

## 2. 可交互任务列表 (直接点击勾选框)

- [x] 完成 Swift `NSPanel` 跨全屏空间毛玻璃悬浮窗
- [x] 完成 CodeMirror 6 光标感知 Live Preview 装饰器内核
- [ ] 点击我试试！直接修改底层纯文本 `- [ ]` 为 `- [x]`
- [ ] 按 `Esc` 或点击窗口外部区域，测试自动原子保存 (Atomic Write)

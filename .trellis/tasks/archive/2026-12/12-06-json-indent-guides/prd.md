# json文件添加竖线缩进对齐

## Goal

JSON 查看器左侧源码编辑器（CodeMirror）的缩进竖线当前使用 `@replit/codemirror-indentation-markers` 库默认颜色，浅色主题下（`#F0F1F2` on 白底）几乎不可见。目标是让缩进线清晰可见且适配应用主题，让 JSON 嵌套层级一目了然。

用户决策：只调左侧编辑器（含 Diff tab 的编辑器，同属 JSON 查看器），不加右侧树视图竖线。

## Requirements

* R1. JSON 查看器编辑器（`Json5CodeMirror` + `DiffPane` 两个 CM 实例）的缩进竖线清晰可见：
  * 通过 `indentationMarkers({ colors })` 传入 CSS 变量引用（`var(--cm-indent)` / `var(--cm-indent-active)`），颜色跟随应用 `[data-theme]`，与 `folynHighlightStyle` 的 `var(--cm-*)` 模式一致。
  * `index.css` 在 `[data-theme="light"]` / `[data-theme="dark"]` 两个块中各新增 `--cm-indent` 与 `--cm-indent-active` token（放在现有 `--cm-*` 代码 token 旁）。
  * 建议取值：light `--cm-indent: #c8d0e8`（≈ brd2，清晰可见）、`--cm-indent-active: #a9b6dc`；dark `--cm-indent: #333e63`、`--cm-indent-active: #4d5c94`。
* R2. 新建共享扩展模块 `json/editor/extensions/indentMarkers.ts`：
  * 导出 `jsonIndentMarkerColors`（纯配置对象，可单测）与 `jsonIndentMarkers = indentationMarkers({ colors: jsonIndentMarkerColors })`。
  * `Json5CodeMirror.tsx` 与 `DiffPane.tsx` 均替换为该共享扩展（两处编辑器一致）。
* R3. `Json5CodeMirror` 主题解析改用 `useResolvedTheme()`（`@/hooks/useTheme`）：
  * 现状只监听 `prefers-color-scheme`，手动设置主题时编辑器背景与 CSS 变量（跟随 `data-theme`）会错位，导致缩进线颜色与背景不匹配。
  * 改为 resolvedTheme 驱动 `themeCompartment`：创建时取当前值，resolvedTheme 变化时 dispatch reconfigure；删除原 matchMedia 监听逻辑。
  * `darkTheme` 保持现状（#1a1a1a），不做额外视觉变更。

## Acceptance Criteria

* [ ] 浅色主题打开深层嵌套 JSON：每级缩进有清晰可见的竖线（对比 brd2 级别可见度）。
* [ ] 深色主题同样可见；光标所在缩进块的 active 竖线明显更深。
* [ ] 手动切换浅色/深色/跟随系统三种模式，竖线颜色与编辑器背景匹配不错位。
* [ ] Diff tab 的两侧编辑器同样生效。
* [ ] 现有 `Json5CodeMirror.test.tsx` 继续通过；新增 `indentMarkers` 配置单测。
* [ ] 目标 lint / typecheck 通过（不跑全项目 build）。

## Definition of Done

* 组件/扩展代码 + 测试更新
* 视觉自查（用户手动验证）

## Decision (ADR-lite)

**Context**: 缩进线颜色可硬编码 hex（跟 prefers-color-scheme compartment）或 CSS 变量（跟 data-theme）。
**Decision**: CSS 变量方案 —— 同编辑器内 `folynHighlighting` 已用 `var(--cm-*)` 跟随 `data-theme`，缩进线保持同一机制；配合 `useResolvedTheme` 修正编辑器背景解析，消除双轨不一致。
**Consequences**: 需新增 2 个主题 token；Json5CodeMirror 的主题切换代码小幅重构（用现成 hook，净代码量基本持平）。主 Markdown 编辑器（`EditorView.tsx`）不改，维持默认颜色。

## Out of Scope

* 右侧 JsonTree 树视图竖线（用户明确不加）。
* 主 Markdown 编辑器 / 其他 CM 编辑器的缩进线调整。
* `darkTheme` 背景 var 化、minimap、其他 JSON viewer 功能。

## Technical Notes

* 库的 `indentTheme` 把 colors 写入 `--indent-marker-bg-color` 等 CSS 自定义属性，gradient 中 `var()` 引用 —— 传 `var(--cm-indent)` 这种间接引用合法，按 `data-theme` 解析。
* `useResolvedTheme()` 已存在（`TerminalView` 在用）：system 模式监听 OS 变化，手动模式跟 store，与 DOM `data-theme` 同步逻辑一致。
* 相关文件：
  * `apps/desktop/src/components/file-types/json/editor/Json5CodeMirror.tsx`
  * `apps/desktop/src/components/file-types/json/components/DiffPane.tsx`
  * `apps/desktop/src/index.css`（`--cm-*` token 块）
  * `apps/desktop/src/hooks/useTheme.ts`（复用）
  * 新文件 `apps/desktop/src/components/file-types/json/editor/extensions/indentMarkers.ts`（+ 测试）
* 主题 token 现状：light `--brd: #dde2f0; --brd2: #c8d0e8; --t3: #8892b0`；dark `--brd: #1c2136; --brd2: #252d4a; --t3: #6b7a96`。JSON 编辑器 dark 背景 #1a1a1a。

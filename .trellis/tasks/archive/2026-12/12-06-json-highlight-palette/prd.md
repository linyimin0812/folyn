# json 语法高亮配色偏素

## Goal

JSON 文件类型的语法高亮"太素"（用户反馈）：颜色暗淡、层次不足、大半字符（括号/冒号/逗号）没有颜色。
目标：共享的 `--cm-*` 代码高亮 token 换成 VS Code Dark+ / Light+ 风格的现 代配色，JSON 源码（及所有共用编辑器）在深浅两主题下颜色清晰、有层次。

## Decision (ADR-lite)

**Context**: 配色可只改 JSON 视图（私有 style+token）或全局共享 token；标点是否上色、加在哪层也需决策。
**Decision**（用户已确认）:
1. **全局 token** —— 直接升级 `index.css` 共享 `--cm-*` 值，四个使用方（JSON 查看器、JSON Diff、HTML 源码画布、主 Markdown 编辑器代码块）一起换新配色，保持全局一致。
2. **VS Code 风格** —— Dark+ / Light+ 官方配色值。
3. **标点全局上色** —— `folynHighlightStyle` 新增 `t.punctuation` 条目（新 token `--cm-punct`，深浅两值）。依据探测：markdown 语法标记（`#`/`**`/`` ` ``/`-`/`>`）全部是 `processingInstruction`，**没有任何 punctuation tag**，所以全局条目不会影响 markdown 源码视图；而同一段 JSON 在查看器里和在 markdown 代码块里应当长得一样 → 标点放共享样式而非 JSON 私有样式。operator 无条目保持 fg（VS Code 同款）。
**Consequences**: 所有 CodeMirror 编辑器的代码观感统一升级；`mathTokenTheme` 用 `--cm-string` 会自动跟随（预期内）；`--cm-indent*` 与 `--cm-math-bg` 不动。

## Requirements

* R1. `index.css` 两个 `[data-theme]` 块中的 `--cm-*` 代码高亮 token 全部替换为 VS Code Dark+（深色）/ Light+（浅色）值，并在两块各新增 `--cm-punct`。**保持不动**：`--cm-indent`、`--cm-indent-active`、`--cm-math-bg`。
* R2. `src/editor/highlightStyle.ts` 的 `folynHighlightStyle` 新增一条 `{ tag: t.punctuation, color: 'var(--cm-punct)' }`（放在 comment/invalid 附近）。
* R3. 更新 `index.css` 中两处过时注释（"light values match defaultHighlightStyle" / "dark values matched to .hljs dark palette" → VS Code Dark+/Light+）。
* R4. 新增 `src/editor/highlightStyle.test.ts`：契约单测（纯配置断言，参考 `indentMarkers.test.ts` 模式）——punctuation 条目存在且指向 `var(--cm-punct)`；关键 tag（propertyName/string/number/bool/atom）的映射目标 token 不变。

## 精确色板（token → 值）

| token | 深色 (Dark+) | 浅色 (Light+) |
|---|---|---|
| --cm-meta | #d7ba7d | #795e26 |
| --cm-keyword | #569cd6 | #0000ff |
| --cm-atom | #569cd6 | #0000ff |
| --cm-number | #b5cea8 | #098658 |
| --cm-string | #ce9178 | #a31515 |
| --cm-regexp | #d16969 | #811f3f |
| --cm-var-def | #4fc1ff | #001080 |
| --cm-var-local | #9cdcfe | #001080 |
| --cm-type | #4ec9b0 | #267f99 |
| --cm-class | #4ec9b0 | #267f99 |
| --cm-var-special | #569cd6 | #0070c1 |
| --cm-prop | #9cdcfe | #0451a5 |
| --cm-comment | #6a9955 | #008000 |
| --cm-invalid | #f14c4c | #e51400 |
| --cm-punct（新） | #8c8c8c | #707070 |

（`#8c8c8c`/`#707070` 为"柔和前景"自定值，非 VS Code 官方——VS Code 标点=fg；可在实现时微调，但需与正文 fg 保持可辨层次。）

## 探测证据（@lezer 语法 tag 实测）

* JSON（`jsonLanguage.parser`，`getStyleTags`）：
  * `"key"` → `propertyName`（→ folynHighlightStyle 的 `definition(propertyName)` → `--cm-prop`）
  * 字符串 → `string`；数字 → `number`（经 `t.literal` 父级匹配）
  * `true`/`false` → `bool`；`null` → `null`（经 atom 匹配）→ `--cm-atom`
  * `{`/`}` → `brace`；`[`/`]` → `squareBracket`；`:`/`,` → `separator` —— **全部继承自 `t.punctuation`，但 folynHighlightStyle 无条目 → 目前无色**（"素"的主因之一）
* markdown（`markdownLanguage.parser`）：语法标记全是 `processingInstruction`/`content` 等，**无 punctuation tag** → 全局 punctuation 条目不影响 markdown 源码。

## Acceptance Criteria

* [ ] 深浅两主题下，JSON 文件里 key（淡蓝/深蓝）、字符串（橙/红）、数字（浅绿/绿）、布尔/null（蓝）区分明显，视觉不"素"。
* [ ] 标点 `{}[],:` 有柔和的前景色（深 `#8c8c8c` / 浅 `#707070`），结构层次分明。
* [ ] 深色模式 `--cm-number` 与 `--cm-atom` 不再同色（旧 Darcula 的问题）。
* [x] markdown 源码视图的语法标记不受 punctuation 条目影响（探测+check 复核：标记是 `processingInstruction`，无 punctuation tag）。注：标记一直经 meta 继承着 `--cm-meta` 颜色，色板更换使其从 hljs 暗黄系换为 VS Code 金色系（深 `#bbb529→#d7ba7d`，浅 `#404740→#795e26`）——需用户视觉确认可接受。
* [ ] `highlightStyle.test.ts` 通过；既有 `json/editor` 测试全绿。
* [ ] lint / typecheck（针对性，不跑全项目 build）。

## Definition of Done

* `index.css` + `highlightStyle.ts` + 新测试改动完成
* 视觉验收（用户手动：深浅两主题下打开 JSON 文件；同时确认两个已知副作用可接受或提出调整：① markdown 源码模式标记随 --cm-meta 换色 ② 编辑器代码色 vs 预览 .hljs 代码色不再一致）
* spec 更新（highlightStyle 色板契约）

## Out of Scope

* 右侧 JsonTree 树视图配色。
* 缩进竖线颜色（已完成，`--cm-indent*` 不动）。
* JSON 查看器 `darkTheme` 背景 `#1a1a1a` 不动。
* operator 上色（保持 fg，VS Code 同款）。

## Technical Notes

* `folynHighlightStyle` 使用方共 4 处（全局一致换色）：`json/editor/Json5CodeMirror.tsx`、`json/components/DiffPane.tsx`、`editor/EditorView.tsx`、`html/SourceEditCanvas.tsx` —— 都**不需要改代码**，只换 token 值即生效。
* 测试运行从 repo root：`npx vitest run apps/desktop/src/editor/highlightStyle.test.ts`（在 apps/desktop 里跑会坏 workspace alias）。
* `t.punctuation` 覆盖 `brace`/`squareBracket`/`separator`/`paren`/`angleBracket` 子 tag，一条父 tag 条目即可。
* `HighlightStyle.define` 的 specs 在实例上可读（`.specs`），可用作纯契约断言；不确定则以模块导出结构为准。
* **不要触碰**工作区里并发的 markdown/JsonFileViewerPreview 脏文件。

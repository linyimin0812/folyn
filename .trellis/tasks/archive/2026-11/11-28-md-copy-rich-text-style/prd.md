# 复制 Markdown 内容到富文本：提示保留原文还是转为富文本样式

## Goal

把 markdown 源文本粘贴进富文本文档时，给用户一个选择：**保留 Markdown 原文**（`#`、`**`
按字面落地为纯文本）还是**转换为富文本样式**（标题/加粗/列表/数学等变成真正的富文本节点）。
补齐现有「表格智能粘贴」只覆盖表格的缺口，交互模式与表格流程同构。

## Requirements

1. **触发范围**（用户确认 2026-11-28）：剪贴板为纯文本（无 text/html）且启发式判定含
   markdown 语法时才弹提示；普通纯文本粘贴、预览复制（带 HTML）的粘贴不受影响。
2. **记忆行为**（用户确认 2026-11-28）：对话框带「记住选择」勾选，默认未勾选（首次弹窗）；
   勾选并选择后持久化（扩展 storage，新 key `markdownPasteMode`，独立于表格的
   `tablePasteMode`），后续同类粘贴静默执行。
3. **转换覆盖面**（用户确认 2026-11-28）：标准 GFM + 数学：
   * 标题 h1-h6、段落、粗体/斜体/删除线、行内码、链接、图片、引用、有序/无序/任务列表、
     代码块（lowlight）、分割线、表格（委托现有 `markdownTableToTiptap`）
   * 数学：`$...$` → tiptap `inlineMath`、`$$...$$` → `blockMath`（attrs `{ latex }`）；
     需给扩展加 `remark-math`（workspace 已有同版本 ^6.0.0，desktop 在用）
   * Folyn 容器指令（callout/tabs/steps 等）与未知语法 → 按普通段落文本落地（升级路径）
4. **粘贴优先级**（不得劫持现有流程）：图片文件粘贴 > markdown 表格粘贴（静默转换，现状）
   > 通用 markdown 粘贴提示（本任务）。插件注册顺序与 return false 落空语义保持。
5. **Cmd/Ctrl+Shift+V**（粘纯文本的显式意图）：跳过弹窗与转换，原样插入文本。
6. **对话框行为**：镜像 `TableConvertDialog` —— 主按钮「转为富文本」（Enter），次按钮
   「保留 Markdown 原文」（Esc/取消 = 保留原文），「记住选择」checkbox；每次打开重置
   checkbox。取消/Esc 语义 = 保留原文（粘贴已 preventDefault，需重放文本）。
7. **frontmatter**：检测到 `---` YAML 头时，转换路径跳过 frontmatter 块；保留原文路径
   完整保留。

## Detection heuristic（技术提案）

`markdownPasteDetect.ts`：评分制，避免普通文本误报——
* 任一块级信号即命中：ATX 行首标题（`#{1,6} `）、代码围栏（```` ``` ````）、行首列表标记
  （`- `/`* `/`+ `/`1. `）、任务列表（`- [ ]`/`- [x]`）、行首引用（`> `）、Setext 下划线
  标题、`---`/`***` 分割线、frontmatter 起始
* 行内信号（`**bold**`、`_em_`、`` `code` ``、`[t](url)`）需 ≥2 处才命中
* 纯 markdown 表格已被上游表格插件消费，正常不会到达本流程；若混合内容含表格则按整篇
  转换（表格走 mdast→markdownTableToTiptap 委托）
* 空剪贴板 / 纯文本无信号 → 不触发（现状不变）

## Acceptance Criteria

* [ ] 从 md 编辑模式（或外部编辑器）复制含标题/加粗/列表的文本 → 粘贴到富文档 → 弹出
      「转为富文本 / 保留 Markdown 原文」对话框（默认未记住）
* [ ] 选「转为富文本」→ 插入真正的富文本节点（标题、粗体、任务列表、代码块、表格、
      行内/块级数学各至少一例被单测断言）
* [ ] 选「保留原文」→ 原样插入纯文本；Esc/取消同此
* [ ] 勾「记住」后：后续同类粘贴静默执行所选行为；`markdownPasteMode` 独立持久化，
      表格的 `tablePasteMode` 不受影响
* [ ] 普通纯文本粘贴（无 markdown 信号）→ 不弹窗，行为与现状一致
* [ ] 从预览复制（带 text/html）粘贴 → 不弹窗，现状（富文本直入）
* [ ] 粘贴 markdown 表格 → 仍直接转换（不被新流程劫持）；粘贴图片文件 → 仍走图片对话框
* [ ] Cmd/Ctrl+Shift+V → 跳过弹窗与转换，纯文本插入
* [ ] 含 frontmatter 的转换 → frontmatter 块被跳过；保留原文路径完整保留
* [ ] 单测覆盖：检测正/负例、mdast→tiptap 节点映射（含数学/表格/任务列表）、
      模式记忆、插件优先级顺序、shift 粘贴旁路

## Definition of Done

* vitest 定向测试新增/更新并通过（`extensions/rich-text` 内，不做整项目构建）
* 定向 typecheck 通过（`pnpm --filter @folyn/extension-rich-text typecheck` 或 tsc -p）
* 新契约沉淀 spec（Phase 3.3 时定目标文件；extensions 包目前无 spec 目录，可能落
  desktop/frontend 或新建）

## Out of Scope

* md 编辑器方向的富→md 通用转换（对称缺口，另立任务）
* 预览复制场景的反向选项（「粘贴为 markdown 源」）
* 容器指令（callout/tabs/steps…）→ 富文本近似结构的映射（现按普通段落落地）
* 记住模式的重置 UI（表格流程同样没有，保持对称；升级路径）
* 相对路径图片的跨文档重写（沿用 RichTextImage 现行解析规则）

## Technical Approach

```
粘贴事件（ProseMirror handlePaste 链）
  RichTextImage（文件）→ MarkdownTablePaste（表格，静默/自身 dialog）
  → MarkdownPaste（新，本任务）
      1. shift 粘贴 → return false（走默认纯文本）
      2. text/html 存在 → return false（现状）
      3. markdownPasteDetect(plain) 未命中 → return false
      4. 命中 → 读 markdownPasteMode：
         'convert' → 直接 dispatch 转换结果
         'text'    → return false（默认纯文本插入）
         'ask'     → preventDefault + 挂起 payload → MarkdownConvertDialog
      5. 对话框 resolve → dispatch 转换 / insertContent(rawText)；remember → 持久化
```

* 新文件（`extensions/rich-text/src/`）：
  * `markdownPasteDetect.ts` — 评分启发式
  * `markdownToTiptap.ts` — mdast → JSONContent 转换器（unified/remark-parse/
    remark-gfm/remark-math → 树遍历；表格委托 markdownTableToTiptap；未知节点 →
    段落文本）
  * `markdownPaste.ts` — tiptap Extension（插件 + onMarkdownPaste 回调协议，
    镜像 markdownTablePaste 的 handlePaste 结构）
  * `dialogs/MarkdownConvertDialog.tsx` — 镜像 TableConvertDialog
* `RichTextEditor.tsx` — 挂 dialog 状态 + resolve 逻辑 + markdownPasteMode
  持久化（镜像 tablePasteMode 三段式）
* 依赖：`remark-math: ^6.0.0`（workspace 已有，desktop 在用同版本）

## Decision (ADR-lite)

**Context**: 何时提示、是否记忆、转换覆盖面存在多档选择。
**Decision**（用户确认 2026-11-28）：检测到 markdown 才提示（同表格智能粘贴的
「有信号才介入」哲学）；可记忆默认每次问（同 TableConvertDialog）；覆盖 GFM + 数学
（数学是用户明确要的，加 remark-math 依赖换 tiptap mathematics 节点直转）。
**Consequences**: 普通粘贴零干扰；表格流程不受影响；容器指令暂以普通文本落地
（转换不完整但有明确升级路径）；remark-math 是扩展内唯一新依赖且复用 lockfile 版本。

## Technical Notes

* `inlineMath`/`blockMath` 节点 shape（node_modules 源码核实）：`attrs: { latex }`，
  blockMath 为 atom block；remark-math v6 的 mdast 节点 `value` 即 latex，映射直白。
* 表格流程参考实现：`markdownTablePaste.ts`（ClipboardReadSurface 结构化接口、
  onTablePaste 返回 'ask'|'convert'|'text' 协议、挂起重放模式）、`RichTextEditor.tsx`
  L110-190（三态 + storage 异步加载镜像 + dialog resolve）。
* 检测不得只看首个字符（文档可能以普通段落开头后接标题）。
* undo 粒度：insertContent / dispatch 单步（与表格一致）。
* i18n：新对话框文案走 react-i18next（扩展内已有用例）。

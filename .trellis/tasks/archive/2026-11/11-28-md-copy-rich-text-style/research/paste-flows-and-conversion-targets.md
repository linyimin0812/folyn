# 粘贴链路、转换目标与复用素材（代码库调研 2026-11-28）

> 本任务的所有落地文件在 `extensions/rich-text/`；本文件把调研到的代码形状（含行号）
> 持久化，供实现/检查 sub-agent 直接引用，避免重复探索。

## 1. 现有粘贴链（插件注册顺序 = 优先级）

`extensions/rich-text/src/richTextExtensions.ts` 的 `getRichTextExtensions()`
注册顺序（L89-126 附近）：

```
StarterKit(去 codeBlock) → CodeBlockLowlight → TaskList/TaskItem(nested)
→ TextStyle/Color/FontFamily → TextAlign → Highlight(multicolor)
→ Mathematics(katexOptions, onMathEdit) → TableKit(allowTableNodeSelection)
→ RichTextImage(onImagePaste) → MarkdownTablePaste(onTablePaste) → …
```

ProseMirror `handlePaste` 返回 `true` = 消费（后注册的插件先收到？
否——同优先级按注册顺序，先注册先处理；返回 false 才落空给下一个）。
新 `MarkdownPaste` 必须注册在 `MarkdownTablePaste` **之后**，且首行判断
`text/html` / 图片文件时尽早 `return false` 落空。

> ⚠️ tiptap v3 把 v2 的 `addProsePlugins` 改名为 **`addProseMirrorPlugins`**，
> 用旧名会静默不注册（spec: file-type-editors.md "Tiptap Rich Text Editor" 节）。

## 2. 表格粘贴流程（要镜像的完整模式）

### 2a. Extension 侧：`markdownTablePaste.ts`

* `ClipboardReadSurface` 结构化接口（`getData(type): string`）—— 测试 stub 与
  真实 DataTransfer 共用，jsdom 没有 DataTransfer。
* `detectPasteTable(clipboardData)` → `DetectedPasteTable | null`：
  `{ tableNode: JSONContent, summary, rawText, isMarkdownSource: boolean }`
* `handlePaste` 内部流程（L120-170 附近）：
  * markdown 源表格（isMarkdownSource=true）→ **直接 dispatchTableNode，不提示**
  * TSV/CSV → 调 `options.onTablePaste(payload)` 回调，返回 `'ask'|'convert'|'text'`
  * `'ask'` → `event.preventDefault()` + 返回 true（挂起，由宿主重放）
* `dispatchTableNode(view, tableNode)`：`view.dispatch(tr.replaceSelection(...))`
  形式插入（具体见 L127-140）。

### 2b. 宿主侧：`RichTextEditor.tsx`（L110-200）

* `tablePasteMode: 'ask'|'convert'|'text'`，默认 'ask'；挂载时
  `getApi().storage.get('tablePasteMode')` 异步加载 → `useState` 镜像 +
  `tablePasteModeRef` 防 stale-closure。
* `onTablePasteRef.current` = 回调：mode='convert' → dispatch；'text' → 落空；
  'ask' → `setTableConvert({ visible, summary, tableNode, rawText, editor })`
  （**捕获 editor 实例**防 rapid paste 竞态）。
* `resolveTableConvert(choice: { convert, remember })`：
  * convert → `dispatchTableNode(ed.view, cap.tableNode)`
  * 非 convert → `ed.chain().focus().insertContent(cap.rawText).run()`（重放原文）
  * remember → `persistTablePasteMode('convert'|'text')`（storage.set + 本地镜像）
  * 关闭弹窗清空 state
* **没有重置 UI**（记住后无法回 'ask'）——已知限制，本任务保持对称。

### 2c. 对话框：`dialogs/TableConvertDialog.tsx`

* Props: `{ visible, summary, onResolve(choice: {convert: boolean; remember: boolean}) }`
* 每次 visible 变化重置 remember checkbox；打开 30ms 后 focus 主按钮（Enter=转换）
* Esc → `onResolve({ convert: false, remember })`；样式镜像
  PasteConflictDialog / ImagePasteDialog 的 overlay 形态。

## 3. 数学节点 shape（已核实 node_modules 源码）

`@tiptap/extension-mathematics@3.29.2`：

* `blockMath`：`Node.create({ name: 'blockMath', group: 'block', atom: true })`，
  attrs `{ latex: string }`（renderHTML → `data-latex`）。
* `inlineMath`：inline 节点，attrs `{ latex: string }`。
* 命令：`insertBlockMath({ latex, pos })` / `insertInlineMath({ latex })`。

remark-math v6 的 mdast 节点：`{ type: 'inlineMath', value: '<latex>' }` 与
`{ type: 'math', value: '<latex>' }`（block）。映射直白：
`inlineMath → { type:'inlineMath', attrs:{ latex: node.value } }`，
`math → { type:'blockMath', attrs:{ latex: node.value } }`。

依赖：`remark-math@^6.0.0` 已在 `apps/desktop/package.json:84`（pnpm workspace
已有 lockfile 记录），扩展 package.json 增加同名同版本即可。

## 4. 现成转换素材（`extensions/rich-text/src/markdownTable.ts`）

* `markdownTableToTiptap(table: ParsedMarkdownTable): JSONContent` —— 表格
  （header/tableRow/tableHeader/tableCell，align attr）。
* **`mdastInlineToTiptap` 内部函数（L60-125）**：inline mdast → tiptap inline
  JSONContent，已覆盖 strong/emphasis/delete/inlineCode/link/break/image(→alt 文本)。
  本任务的全文转换器可以直接把这个模式提升/导出复用（或以它为蓝本写
  `markdownToTiptap.ts` 的 inline 分支）。
* unified 管线先例：`unified().use(remarkParse).use(remarkGfm)`（同文件 L1-3）；
  加 `.use(remarkMath)` 即可解析数学。
* `MdastInlineNode` 本地最小结构（避免 @types/mdast 依赖提升）——转换器沿用
  同策略，新依赖只加运行时的 remark-math。

## 5. 检测启发式的输入形状

* paste handler 里 `event.clipboardData.getData('text/plain')` /
  `getData('text/html')`；`event.shiftKey` 可用（Cmd/Ctrl+Shift+V 旁路）。
* md 编辑器复制 → 只有 text/plain（CodeMirror 不写 text/html）——主场景。
* 预览复制 → WebView 默认带 text/html → 本流程落空，保持现状。
* 检测函数应为纯函数（jsdom ceiling：不能挂真编辑器，见 spec
  file-type-editors.md "jsdom ceiling" 节）。

## 6. i18n

扩展内对话框文案走 `react-i18next` 的 `useTranslation`（TableConvertDialog
同款）；需要补 zh/en 词条（扩展的 i18n 资源位置见 TableConvertDialog 用的
key 前缀）。

## 7. 关键 spec 引用

* `.trellis/spec/desktop/frontend/file-type-editors.md` — "Tiptap Rich Text
  Editor (`.richtext`)" 整节：磁盘格式、`addProseMirrorPlugins` 命名坑、
  jsdom ceiling（纯函数抽取 + 单测策略）、图片/表格扩展、
  "Out of scope: Markdown ↔ rich-text conversion" 旧边界（本任务即有计划地
  打开该边界的粘贴方向；Phase 3.3 需更新该节）。

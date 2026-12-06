# Markdown 单栏实时编辑实施计划

对应 [PRD](../prd.md)。首批交付从正常的 Markdown 标签进入实时编辑，完成原位修改、保存、撤销和阅读往返。通过这一闭环后接入表格和复杂块。

[文件编辑器规范](../../../spec/desktop/frontend/file-type-editors.md)记录当前新建和示例进入分屏的行为。实施以本任务 PRD 的 `live` 规则为准，功能验收后同步规范中的对应段落。

## 1. 单栏正文与模式接入

### 改动清单

| 接入点 | 实施内容 |
| --- | --- |
| [Markdown 模式](../../../../apps/desktop/src/components/file-types/markdown/index.ts#L10) | 按 `edit → live → preview` 注册。`live` 与 `edit` 都使用 `shell-editor`，`preview` 仍为处理器默认。由现有模式解析处理历史标签中的无效模式。 |
| [工具栏](../../../../apps/desktop/src/components/shell/Topbar.tsx#L94)、[视图图标](../../../../apps/desktop/src/components/shell/viewModeIcons.tsx#L9)、[命令面板](../../../../apps/desktop/src/services/commandRegistry.ts#L248) | 用现有模式列表驱动显示和快捷键顺序。添加 `live` 图标和文案。`preview` 和 `edit` 的「阅读」「源码」文案限于 Markdown 的语境。命令面板展示当前处理器支持的模式，并在执行时重新校验。 |
| [新建入口](../../../../apps/desktop/src/components/sidebar/SidebarActions.tsx#L114)、[示例入口](../../../../apps/desktop/src/components/work-area/exampleDoc.ts#L59) | 把 Markdown 的新建及首次打开示例的显式模式设为 `live`，同步示例中描述分屏的文案。继续由 `openFile` 处理普通打开和已开标签恢复。 |
| [工作区](../../../../apps/desktop/src/components/work-area/WorkArea.tsx#L307)、[EditorPane](../../../../apps/desktop/src/components/work-area/EditorPane.tsx#L211) | 从当前标签的处理器和模式派生实时编辑标志，传给现有 `FolynEditor`。实时和源码都渲染同一个 `EditorPane`，模式值不参与组件 `key`。保留阅读往返所需的编辑会话与锚点。 |
| [编辑器初始化](../../../../apps/desktop/src/editor/EditorView.tsx#L665) | 为 Markdown 新增 CodeMirror `Compartment`，用 `reconfigure` 启停实时装饰。只有文档身份改变时才走现有 `setState(buildState(...))` 路径。停用实时格式时继续使用现有 Markdown 解析、语法高亮和源码命令。 |

### 视图切换与撤销

1. **实时编辑 ↔ 源码**仅重配置装饰。始终使用同一 `EditorState.doc`、选区和 `history()`。保留 CodeMirror 行位置，内容更新继续由 `docChanged` 通知 `updateTabContent`。内部状态变化不触发文件写入。 [编辑器更新监听](../../../../apps/desktop/src/editor/EditorView.tsx#L599) · [动态扩展示例](../../../../apps/desktop/src/editor/EditorView.tsx#L964)
2. **编辑 ↔ 阅读**对同一个已挂载的 Markdown 标签保留一个编辑器实例。进入阅读时隐藏编辑器并让它退出焦点、快捷键目标和导航注册，回来后重新测量。首次打开纯阅读文件时等到首次编辑才创建 CodeMirror。用标签 ID 判断会话身份，文件路径相同的两个标签各自维护状态。 [工作区编辑器注册](../../../../apps/desktop/src/components/work-area/WorkArea.tsx#L129) · [EditorView 生命周期](../../../../apps/desktop/src/editor/EditorView.tsx#L906)
3. **位置移交**在隐藏前记录可见原文位置和相对视口位置。目标视图就绪后按同一标签和定位请求做一次移交。阅读使用现有行号定位桥，编辑使用现有 `scrollEditorToLine` 的原文定位路径。阅读和编辑分别计算布局。用户滚动或导航到新目标时以新请求为准。 [编辑器行定位](../../../../apps/desktop/src/components/work-area/WorkArea.tsx#L269) · [阅读定位桥](../../../../apps/desktop/src/components/file-types/markdown/docLineNavBridge.ts#L44)
4. **导航与只读入口**让实时编辑共用 `FindBar` 的编辑器分支，为目录在实时编辑中提供打开入口。目录使用当前 Markdown 文档的标题模型和 CodeMirror 可见行号。历史快照的 `live` 解析到只读 Markdown 视图，嵌入、演示和导出走阅读渲染链。 [查找路由](../../../../apps/desktop/src/components/work-area/WorkArea.tsx#L349) · [当前目录入口](../../../../apps/desktop/src/components/work-area/PreviewPane.tsx#L462) · [历史版本呈现](../../../../apps/desktop/src/components/work-area/VersionHistoryContentView.tsx#L84)
5. **显式保存**让 CodeMirror 保存键和窗口快捷键进入同一个实际写入入口。当前工作区编辑器回调直接清理 dirty，应用快捷键单独调用 `saveFile`。将 dirty 的更新放在写入成功后，并校验当前内容仍对应刚写入版本。 [Markdown 保存键](../../../../apps/desktop/src/editor/EditorView.tsx#L158) · [工作区保存回调](../../../../apps/desktop/src/components/work-area/WorkArea.tsx#L593) · [应用级快捷键](../../../../apps/desktop/src/hooks/useGlobalShortcuts.ts#L20)

### 正文装饰规则

- 在 `editor/extensions/` 新增一个 Markdown 实时编辑扩展。用 `syntaxTree` 访问可见范围。用 `Decoration.mark` 和 `Decoration.line` 呈现样式，以单行 `Decoration.replace` 隐藏完整的标记。正文首批验收先覆盖 ATX 标题、粗斜体、行内代码和普通段落输入，再补齐 PRD 的其余行内结构。
- 使用当前已安装的 Markdown 语法树节点。标题对应 `ATXHeading1` 至 `ATXHeading6` 及 `HeaderMark`。粗斜体使用 `StrongEmphasis`、`Emphasis`、`EmphasisMark`。行内代码使用 `InlineCode` 和 `CodeMark`。链接、列表或引用分别以 `Link`、`ListItem`、`Blockquote` 的完整范围决定显隐。
- 计算所有选区与语法范围的交集。当前光标、拖选或多光标碰到的相关范围显示编辑所需的符号。装饰在文档、选区、视口或语法树更新时刷新。IME 组字期间只映射已有装饰，组字结束后重算。编辑器更新回调中的装饰计算保持只读。 [组字保护先例](../../../../apps/desktop/src/editor/extensions/CodeBlockExtension.ts#L95)
- 跳过 YAML frontmatter、围栏代码及结构化表格内部的正文装饰。现有 Lezer 树会把某些 YAML 行识别成 Setext 标题，需先确定文件头范围。Setext 的下划线位于单独一行，首批保留该行供编辑，后续在可验证的块级方案中呈现。
- 普通正文采用按视口计算的 `ViewPlugin`。多行替换和影响高度的区块使用直接提供给 `EditorView.decorations` 的状态字段。两种方式的区块边界都来自 CodeMirror 文档。

### 首批验收

用真实 Markdown 标签打开包含重复标题、正文和列表的文档。在中间一段把 `10 秒` 改成 `30 秒`，用中文输入法补一段，切到源码核对，再经阅读返回实时编辑并撤销。确认同一标签的修改、文件内容及原文位置符合 PRD。并验证新建、示例、命令面板、历史版本和独立图表的模式入口。

## 2. 表格网格与文档事务

| 步骤 | 实施内容 |
| --- | --- |
| 确定范围 | 用 CodeMirror 的 `Table` 节点确认块边界。使用 `splitRowSpans` 取得每行的 `fields`，将坐标加到 `state.doc.line(n).from` 上。支持裸表格时使用 `allowBare`，对比 GFM 解析和字段范围。 [源码表格定位](../../../../apps/desktop/src/editor/extensions/MarkdownTableExtension.ts#L107) · [字段范围](../../../../packages/markdown-table/src/markdownTable.ts#L72) |
| 编辑单格 | 块组件提供聚焦与原地输入。编辑期间保留只属于当前格的草稿，提交时确认标签、目标区间和原始文本仍一致。经过转义规则后，向同一个 `EditorView` 提交一条最小范围 transaction。用 `isolateHistory.of('full')` 将格提交和结构命令各自隔离成一个撤销步骤。 |
| 行列操作 | 复用表格库的检测、结构模型和序列化方法。按 PRD 保留列对齐和现有字段内容。对于语法有歧义、字段范围无法对齐或结构操作无法无损往返的表格，原位展示源码供编辑。 [检测](../../../../packages/markdown-table/src/markdownTable.ts#L229) · [序列化](../../../../packages/markdown-table/src/markdownTable.ts#L438) |
| 保存与焦点 | `Enter`、`Tab`、`Shift+Tab`、离开当前格、显式保存和模式切换共用一个提交动作，`Esc` 取消尚未提交的内容。提交后捕获正确的选择或下一个目标。焦点位于网格输入框时由网格处理相应按键，源码里的 `MarkdownTableExtension` 负责源码单元格的原有键盘行为。 [现有表格键位](../../../../apps/desktop/src/editor/extensions/MarkdownTableExtension.ts#L345) |

Folyn 的 `splitRowSpans` 和 Lezer 在行内代码或强调中的未转义竖线可能得出不同字段范围。实现时以实际编辑器文档为坐标基准，遇到不一致走表格源码编辑。对于原文件的 CRLF，注意当前 `doc.toString()` 会输出 LF。保存序列化需明确采用原文件的行结束符，源文范围和外部更新的差分始终基于 CodeMirror 文档内坐标。 [当前发送内容的入口](../../../../apps/desktop/src/editor/EditorView.tsx#L626)

## 3. 复杂块、保存与收尾

1. 普通代码块先保留现有语法着色和语言行为。公式与 Mermaid 用块级装饰展示渲染结果，按原文位置开启编辑。复用现有 Markdown、公式和图表渲染代码，为每个异步结果校验来源区间与当前文本。 [现有 Markdown 预览管线](../../../../apps/desktop/src/components/file-types/markdown/markdownPipeline.ts#L61) · [代码块组件](../../../../apps/desktop/src/components/file-types/markdown/CodeBlockWrapper.tsx#L59)
2. 验证显式保存和自动保存并发触发的情况。让同一文件的写入串行完成，复用现有标签定时器和外部冲突入口。写入前快照取自已提交的 CodeMirror 文档，失败时保留未保存状态。 [现有文件写入](../../../../apps/desktop/src/services/editorIoService.ts#L248) · [自动保存](../../../../apps/desktop/src/store/editorAutoSave.ts#L1)
3. 在功能收尾时核对 Markdown 的分屏旧文案及专用光标跟随设置。按各处理器声明继续提供适用的通用分屏功能。 [通用模式解析](../../../../apps/desktop/src/components/file-types/registry.ts#L66) · [旧光标跟随快捷键](../../../../apps/desktop/src/hooks/useGlobalShortcuts.ts#L99)

## 4. 验证入口

| 检查 | 优先复用的验证面 |
| --- | --- |
| 模式、默认和导航 | [打开模式用例](../../../../apps/desktop/src/services/editorIoService.openFileViewMode.test.ts#L1)、[新建用例](../../../../apps/desktop/src/components/sidebar/SidebarActions.confirmNewItem.test.tsx#L1)、[工具栏用例](../../../../apps/desktop/src/components/shell/Topbar.test.tsx#L1)、[查找定位用例](../../../../apps/desktop/src/components/work-area/WorkArea.find.test.tsx#L1)。 |
| 撤销、写回和保存 | 同一实例切换 `live → edit → preview → live`。验证原文修改和选择仍在，撤销只回退对应修改。模拟连续保存和失败重试。 |
| 表格内容保真 | [现有表格键位用例](../../../../apps/desktop/src/editor/extensions/MarkdownTableExtension.test.ts#L1)与独立的网格交互检查。覆盖转义竖线、空值、列对齐、CRLF、结构命令和一次撤销。 |
| 真实输入与长文档 | 在 macOS WebView 实测中文输入法、跨块选择、表格焦点和超过 100 KB 的文件。操作期间比较稳定的编辑视口，以及是否只重算受影响的区域。 |

第一批开发从「ATX 标题与粗体在正常 Markdown 标签里即时呈现」开始。提交一次正文修改，在源码里还能撤销，再补阅读往返和导航。

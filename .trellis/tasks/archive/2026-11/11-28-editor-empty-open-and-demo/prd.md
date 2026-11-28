# 编辑器空状态：中央放打开文件/文件夹入口 + Mermaid 试用示例

## Goal

主工作区（Files 面板）无任何打开标签时，空状态目前只有一行灰字「暂无打开的文件」，浪费了最抢眼的画布。改为在中央放置两个行动入口：

1. **打开文件或文件夹**（主按钮）— 复用现有 `editorIoService.openExternalFile()`（OS 统一选择器，文件+文件夹）
2. **试用示例**（次按钮）— 生成并打开一份带 Mermaid 图的项目文档示例，以 split 模式立刻可编辑、可预览

价值：新用户无需建 vault 即可一键体验「编辑 + Mermaid 预览」核心能力；关完全部标签后也有明确的下一步。

视觉稿（mockup）：`.thinkrail/context/mockups/empty-state-open-and-demo.html`（logo + 标题 + 副标题 + 双按钮 + 弱提示行）。

## Requirements

* 新组件 `apps/desktop/src/components/work-area/WorkAreaEmptyState.tsx`：仅 `activePanel === 'files'` 且 tabs 为空时渲染（WorkArea 空分支末档）；calendar 等其他面板保持现有纯文本空状态不变
* 空状态布局（按 mockup）：
  * 居中 logo（复用 `@/assets/folyn.svg`）+ 标题（复用现有 `shell:workArea.empty.files`「暂无打开的文件」）+ 一行副标题
  * 主按钮「打开文件或文件夹」→ `editorIoService.openExternalFile()`（与 Files 面板按钮、命令面板 action 同源）
  * 次按钮「试用示例」→ 示例打开流程（见下）
  * 弱提示行：拖拽文件到窗口 · Ctrl/Cmd+P 命令面板
* **试用示例流程**（新模块，如 `apps/desktop/src/components/work-area/exampleDoc.ts`）：
  1. 解析路径 `~/.folyn/examples/folyn-demo.md`（`homeDir()` + `join`，与 storageClient 的 `~/.folyn/` app-data 约定一致；文件名固定 ASCII，避免切语言后累积多份示例文件）
  2. 文件不存在 → `mkdir -p` + `writeTextFile`（内容 = 当前界面语言对应的模板；存在则保留用户已编辑的内容，**不覆盖**）
  3. `openExternalPaths([path], { viewMode: 'split' })` — 复用统一外部打开路由（ext 标签、MRU 注册、tab 去重全沿用）
  4. 写入/打开失败 → toast（`useToastStore` + i18n）
* **openExternalPaths 扩展**：新增可选第二参 `opts?: { viewMode?: ViewMode }`，透传给文件分支的 `openFile`（仅在 tab 新建时生效，已有 tab 恢复其保存的模式 — 现有语义不变）；文件夹分支忽略
* **示例模板**：6 语种 `.md` 文件，位于 `apps/desktop/src/assets/examples/demo.{zh,en,ja,es,de,fr}.md`，Vite `?raw` 导入（避免 TS 模板字符串转义 ``` 反引号）；内容为一份虚构项目文档（含 flowchart / sequenceDiagram / gantt / stateDiagram-v2 四类 Mermaid + 概览表格 + 任务列表），zh 为主稿见 `research/demo-doc-content.md`；模板选择：`i18n.language` 前缀匹配 `SUPPORTED_LOCALES`，缺省回退 `zh`
* **i18n**：`shell:workArea.empty.*` 新增键（subtitle / openExternal / tryExample / hintDrag / hintPalette / exampleCreateFailed 等），6 语种齐全；标题复用现有 `empty.files`
* `isTauri()` 恒为 true（desktop-only build），无需浏览器门控

## Acceptance Criteria

* [ ] 关闭全部标签（或无 vault 冷启动）→ Files 面板主区中央显示 logo + 标题 + 双按钮 + 提示行
* [ ] 点「打开文件或文件夹」→ 弹 OS 选择器（文件+文件夹可选），选择后按现有 openExternalPaths 路由打开
* [ ] 点「试用示例」→ `~/.folyn/examples/folyn-demo.md` 首次生成（当前语言模板）并以 split 模式打开，Mermaid 图渲染，可编辑且自动保存
* [ ] 再次点击试用示例 → 激活已有 tab，不覆盖用户编辑
* [ ] 示例文件出现在 Files 面板 External 区 MRU（openExternalPaths 契约自然生效）
* [ ] calendar / 其他面板空状态不受影响；sessions evidence/detail、knowledge 分支优先级不变
* [ ] 6 语种文案 + 6 语种模板齐全，无硬编码文案
* [ ] 组件级测试：空状态渲染、按钮行为（mock service）、模板选择与回退、write-if-missing、openExternalPaths viewMode 透传
* [ ] lint / typecheck / 相关测试通过

## Definition of Done

* 测试新增/更新（WorkAreaEmptyState、exampleDoc 模块、editorIoService opts 透传）
* Lint / typecheck 绿
* WorkArea.tsx 改动保持最小（只替换空分支渲染）

## Technical Approach

* WorkArea 空分支末档 `activePanel === 'files'` → `<WorkAreaEmptyState />`，否则保留原文本分支（calendar 等）
* WorkAreaEmptyState 为纯展示组件：不订阅 store，按钮 onClick 调 `editorIoService.openExternalFile()` / `openExampleDoc()`（后者在 exampleDoc 模块，导入 i18n 取语言、fs 插件写文件、调 openExternalPaths）
* openExternalPaths 加 `opts?: { viewMode?: ViewMode }`，文件分支 `openFile(p, leafName(p), { viewMode: opts?.viewMode })`
* 组件样式遵循 component-guidelines 与现有按钮/空状态样式约定（Tailwind，text-t3/accglow 等现有 token）

## Decision (ADR-lite)

**Context 1**：试用示例的落点（内存草稿 / vault 文件 / app 数据目录外部文件）。
**Decision 1**：app 数据目录外部文件（`~/.folyn/examples/folyn-demo.md`，ext 标签）。无需 vault、不污染知识库、自动保存、重启保留；固定 ASCII 文件名 + write-if-missing 保留用户编辑；跟随 `~/.folyn/` 既有 app-data 约定（storageClient 先例）而非 Tauri appDataDir。
**Consequences**：示例一旦生成即用户文件（切语言不重译，保留首语言版本——可接受，文档是内容非 UI）；tab 跨重启保留依赖该文件稳定存在（init() 的 exists 校验会清理已删除文件，删除后重新点击会再生成）。

**Context 2**：示例文档语言。
**Decision 2**：跟随界面语言，6 语种模板、zh 兜底。
**Consequences**：6 份静态模板需同步维护（Mermaid 主体相同、散文部分翻译）；首生成后语言固化（见 Decision 1）。

**Context 3**：示例打开入口的 viewMode。
**Decision 3**：`openExternalPaths` 增可选 viewMode 透传。file-type-editors spec 现有陈述「只有 create-new-file 流传 override」需同步更新（Phase 3.3）：示例首开与 create-new-file 同属「caller 知道文件是新创建的」情形，语义一致。
**Consequences**：openExternalPaths API 微扩（向后兼容，默认不传时行为不变）；spec 文档需更新该段。

## Out of Scope

* 空状态最近文件 / 最近关闭列表
* 多份示例（excalidraw / html / json 等其他文件类型示例）
* Save-As / 未命名草稿标签机制
* calendar 面板空状态改版
* 命令面板新增「试用示例」action（未来可加）

## Technical Notes

已核查：WorkArea.tsx（空分支 L440-446 及分支优先级）、editorIoService.ts（openFile options.viewMode / openExternalFile / openExternalPaths 含 MRU 注册与 toast）、editorStore.ts（ext: 标签持久化）、file-type-editors spec（open 入口契约、external section 契约、leafName）、i18n（6 语种、fallbackLng zh、shell.json workArea.empty.files）、markdown handler（modes 含 split，defaultMode preview）、`?raw` 导入先例（translation.svg?raw）、storageClient（~/.folyn/ + mkdir/exists/writeTextFile 模式）、Mermaid 内置 code renderer（mermaid/mmd fence）。

* spec 更新点（Phase 3.3）：file-type-editors.md「open-time view mode」段补充示例首开 override；external section 契约不变
* 示例模板内容主稿：`research/demo-doc-content.md`

# 编辑器空状态：中央放打开文件/文件夹入口 + Mermaid 试用示例

## Goal

主工作区（Files 面板）无任何打开标签时，空状态目前只有一行灰字「暂无打开的文件」，浪费了最抢眼的画布。改为在中央放置两个行动入口：

1. **打开文件或文件夹**（主按钮）— 复用现有 `editorIoService.openExternalFile()`（OS 统一选择器，文件+文件夹）
2. **试用示例**（次按钮）— 打开一份带 Mermaid 图的项目文档示例，立刻可编辑、可预览（split 模式）

价值：新用户无需建 vault 即可一键体验「编辑 + Mermaid 预览」核心能力；老用户关完全部标签后也有明确的下一步。

## What I already know (from repo inspection)

* 空状态渲染点：`apps/desktop/src/components/work-area/WorkArea.tsx` ~L440-446：`tabs.length === 0` 时兜底渲染一行居中文本 `t('shell:workArea.empty.files' | 'empty.calendar')`（calendar 面板走旧文案分支）
* i18n 键：`shell:workArea.empty.files`，位于 `apps/desktop/src/i18n/locales/{zh,en,ja,es,de,fr}/shell.json`（共 6 语种，fallbackLng=zh）
* **打开文件/文件夹能力已存在**：`editorIoService.openExternalFile()`（editorIoService.ts:648）— macOS 自定义 `pick_external_paths`（可选文件+文件夹），非 macOS 回退 plugin-dialog；由 Files 面板按钮与命令面板 action `action.open-external-file` 使用；非 Tauri 环境返回 0（no-op）
* `openFile(path, name, { viewMode: 'split' })`：绝对路径 → `ext:` 标签（vault 无关、重启保留、自动保存走 externalFileProvider.writeFile）；新 .md 支持 `viewMode: 'split'` 直接进入编辑+预览分栏
* Mermaid 渲染已支持（MermaidPreview / DiagramLightbox / code renderer）
* **无未命名/内存草稿标签机制**：FileTab 均为文件背书（vault 相对路径或 `ext:` 绝对路径）；"New File" 命令是侧栏 inline-rename 在 vault 内建真实文件；无 Save-As 流程
* `@tauri-apps/api/path` 的 `appDataDir` 可用作示例文件持久位置（ext 标签跨重启保留 → OS temp 目录不行，重启后文件消失标签损坏）
* 窗口级拖拽外部文件已有（全局 overlay「松开以打开文件或文件夹」）
* WorkArea 空分支顺序：sessions evidence → sessions detail → knowledge workbench → 纯文本兜底；新空状态只替换最后一档中 `activePanel === 'files'` 的情况，calendar 等保持原样

## Assumptions (temporary)

* 新空状态组件 `WorkAreaEmptyState`（components/work-area/），仅 `activePanel === 'files'` 且无标签时渲染
* 示例文件位置：`appDataDir` 下（待确认，见 Open Questions）
* 示例内容：虚构项目文档（架构 flowchart / 时序图 / 甘特图 / 状态图 + 表格 + 任务列表），write-if-missing 保留用户后续编辑
* 文案全部走 i18n 6 语种

## Open Questions

* Q1（Blocking）：试用示例的落点 — appData 外部文件（ext 标签）/ vault 内文件 / 内存草稿标签？
* Q2（Preference）：示例文档语言 — 跟随界面语言（6 语种模板）/ 单一中文 / 中英双语单文档？

## Requirements (evolving)

* Files 面板空状态：居中标题「暂无打开的文件」+ 主按钮「打开文件或文件夹」+ 次按钮「试用示例」+ 弱提示行（拖拽 / ⌘P）
* 「打开文件或文件夹」→ 调 `openExternalFile()`（与 Files 面板按钮、命令面板同源）
* 「试用示例」→ 打开 Mermaid 项目文档示例，`viewMode: 'split'`（立即编辑+预览）
* 非 Tauri（浏览器 dev）两个按钮不显示或不可点（避免死按钮）
* calendar 等其他面板空状态不变
* 新增 UI 文案进 i18n，覆盖 6 语种

## Acceptance Criteria (evolving)

* [ ] 关闭全部标签（或新装无 vault 启动）→ Files 面板主区中央显示两个按钮
* [ ] 点「打开文件或文件夹」→ 弹出 OS 选择器（文件+文件夹可选），选择后按现有路由打开
* [ ] 点「试用示例」→ 示例文档以 split 模式打开，Mermaid 图渲染，可编辑且自动保存
* [ ] 非 files 面板空状态不受影响
* [ ] 6 语种文案齐全，无硬编码中文
* [ ] lint / typecheck / 相关测试通过

## Definition of Done (team quality bar)

* 组件级测试（空状态渲染、按钮触发、非 Tauri 门控）
* Lint / typecheck 绿
* 空状态为新组件，不把逻辑塞进 WorkArea.tsx

## Out of Scope (explicit)

* 空状态最近文件/最近关闭列表
* 示例文档多份（按文件类型：excalidraw/html/json 等）— 本期只做 Mermaid 项目文档
* Save-As / 未命名草稿标签机制
* calendar 面板空状态改版

## Technical Notes

* 已核查文件：WorkArea.tsx、editorIoService.ts（openFile/openExternalFile/openExternalPaths）、editorStore.ts（FileTab/ext: 标签）、newItemBridge.ts、FilesPanel.tsx、isExternalPath.ts、i18n/index.ts
* 示例写入 appDataDir 需 `@tauri-apps/plugin-fs`（scope 已是 `**`）
* ext 标签会注册进侧栏 External 区 MRU（openExternalPaths 才注册；直接 openFile 不注册 — 示例打开走 openFile 直连，避免污染 MRU）

# Journal - linyimin (Part 1)

> AI development session journal
> Started: 2026-06-29

---



## Session 1: 学习功能 workbench：资料/计划/复习/知识库 + SM-2 + AI agent

**Date**: 2026-07-01
**Task**: 学习功能 workbench：资料/计划/复习/知识库 + SM-2 + AI agent
**Package**: api
**Branch**: `bold-beacon`

### Summary

新增'学习'工作台：主题= vault markdown(## 资料/计划/笔记/复习 段托管写回)；多主题管理；SM-2 间隔复习+跨主题今日复习队列；与 schedule 单向关联(cat:learn+回链)；5 个 AI 动作(研究/计划/费曼/自测/SQ3R)；资料建议卡片+手动CRUD+选中资料生成计划；专用 study agent(.claude/agents 风格文件+内联 --agents 交付)+自主 study 会话(不预填聊天框)。10 PR，688 测试。通用 agent 框架泛化留待新任务。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `6bb9e63` | (see git log) |
| `eddc15b` | (see git log) |
| `4e625b5` | (see git log) |
| `97d8fdf` | (see git log) |
| `79b56b7` | (see git log) |
| `ea9d7e5` | (see git log) |
| `1d1c9e0` | (see git log) |
| `0b593af` | (see git log) |
| `9dbad6a` | (see git log) |
| `b3f19bd` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 2: Desktop Pet Mode (macOS MVP)

**Date**: 2026-07-05
**Task**: Desktop Pet Mode (macOS MVP)
**Package**: api
**Branch**: `calm-meadow`

### Summary

Added a desktop pet mode to Folyn: a transparent always-on-top Tauri window with an ink-drop + folyn-tip SVG mascot (4 CSS/SVG states: idle/hover/drag/click). Single-click focuses the main window; right-click opens a native popup context menu (Show Main Window / New Note / Toggle AI Panel / Disable Pet Mode). Toggle via View-menu checkable item (Cmd+Shift+P) with bidirectional checkmark sync. Position persisted to settingsStore and restored on launch. Click-through on transparent regions via setIgnoreCursorEvents polling. Auto-hide when the main window is fullscreen. CloseRequested hides main instead of quitting while pet visible. Captured reusable patterns in a new spec (tauri-window-patterns.md: ACL permission contract, native popup menu, close-to-tray, click-through). Merged to master and pushed to origin.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `ab46e8c` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 3: Desktop Pet Visibility Fix

**Date**: 2026-07-05
**Task**: Desktop Pet Visibility Fix
**Package**: api
**Branch**: `calm-meadow`

### Summary

Fixed two bugs found when manually enabling desktop pet mode: (1) pet window was not transparent — index.html's hardcoded data-theme=light + index.css body background made the 120x120 window opaque; fixed by gating an is-pet-window class on the #/pet route and scoping background:transparent !important in pet.css. (2) default position unit mismatch — PetApp divided monitor.size by scaleFactor (logical px) but set_pet_position expects PhysicalPosition (physical px), so the pet landed mid-screen on retina displays; fixed by extracting computeDefaultPetPosition (physical in/out, clamped >=0). Added petPosition unit tests. Appended a 'Transparent Window Inherits Opaque Body Background' common-mistake section to tauri-window-patterns.md.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `943e6f2` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 4: Desktop Pet Position & Drag Fix

**Date**: 2026-07-05
**Task**: Desktop Pet Position & Drag Fix
**Package**: api
**Branch**: `calm-meadow`

### Summary

Fixed pet clipped behind the macOS Dock (computeDefaultPetPosition now uses separate per-axis margins: PET_BOTTOM_MARGIN=80 clears the Dock, PET_RIGHT_MARGIN=20, clamp y>=PET_MIN_TOP=40) and fixed drag not working (PROBE_INTERVAL_MS 250->60 so setIgnoreCursorEvents flips within one frame of cursor entry, plus proactive ignore=false at drag end for follow-up clicks). Updated tauri-window-patterns.md click-through latency note.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `8d94f03` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 5: Split SettingsPage god file + useHotkeyRecording extraction

**Date**: 2026-07-18
**Task**: Split SettingsPage god file + useHotkeyRecording extraction
**Package**: api
**Branch**: `calm-canyon`

### Summary

Architectural rot assessment identified SettingsPage.tsx (1468 lines) as the top-ROI refactor. Split into per-tab components under components/settings/ (FileTemplates, Skills, Pet, Notifications + primitives + ShortcutEditor), matching the existing PluginsSettings/VoiceSettings convention — pure mechanical move, SettingsPage drops to ~440 lines. Then extracted useHotkeyRecording hook (recording state + capture-phase keydown + click-outside + optional conflict-timeout), refactored ShortcutEditor + VoiceHotkeyRecorder onto it as thin shells (keyshape/persistence/OS re-register stay in callers), removing ~30 lines of voice recorder duplication and resolving the self-noted debt at VoiceSettings.tsx:63-68. Two concrete consumers justify the hook (not speculative). Verified: tsc clean for changed files, 6 hook self-tests, settings-domain store tests 72/72, zero regression (21 pre-existing failures proven unrelated via stash).

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `78207b4` | (see git log) |
| `655677f` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 6: Break ai↔chat cycle: move ToolCallBlock + FileImage into chat/

**Date**: 2026-07-18
**Task**: Break ai↔chat cycle: move ToolCallBlock + FileImage into chat/
**Package**: api
**Branch**: `calm-canyon`

### Summary

Architecture-rot assessment's 'three AI chat surfaces duplicate ToolCallBlock/FileImage/FileIcon' claim was STALE — verified ChatMessageList is already the shared render layer (consumed by AiPanel + PetChat). Real debt was the TODO(PR2) at ChatMessageList.tsx:5: chat imported ToolCallBlock + FileImage from ../ai/, and since ai/ already imports chat/ (AiPanel→ChatMessageList, ChatInput→ChatInputBox), this was a bidirectional ai↔chat cycle (the TODO's 'one-directional' note was wrong). Fixed by git mv'ing both files into components/chat/ (sole consumer; chat-internal, not promoted to index.ts), updating ChatMessageList imports to ./, dropping the resolved TODO. FileIcon untouched (already in icons/). After: chat depends only on neutral layers, ai→chat one-way. Verified tsc clean + chat tests 66/66; full suite identical to baseline (same 21 pre-existing failures, zero regression). Spec sync: directory-structure ai/ + chat/ entries.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `a032c0f` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 7: Split Rust commands.rs into per-domain submodules

**Date**: 2026-07-18
**Task**: Split Rust commands.rs into per-domain submodules
**Package**: api
**Branch**: `calm-canyon`

### Summary

commands.rs (1412 lines, 37 Tauri commands across file/webview/project/pet + managed-state structs + pet helpers + menu consts) was the Rust-side god file. Split into commands/ module dir: file_commands, webview_commands, project_commands (named project not git since remove_dir/get_project_overview aren't git), pet_commands (the ~980-line bulk). commands/mod.rs re-exports via glob. lib.rs UNCHANGED — mod commands resolves to commands/mod.rs and glob re-exports keep every commands:: symbol resolving, including Tauri's generate_handler! __cmd__ helpers (initially feared glob wouldn't carry macro-generated items, but verified it does). PetSizeState's shared-type constraint preserved via re-export. Hit one slicing bug (webview slice included git_clone's first doc line → orphan doc → 16 cascade __cmd__ errors), fixed by trimming the slice. Verified cargo check clean (0 errors/0 warnings) vs clean baseline; lib.rs diff empty. Spec sync: tauri-window-patterns.md.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `5ab8326` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 8: 桌宠外部通知 HTTP API

**Date**: 2026-07-22
**Task**: 桌宠外部通知 HTTP API
**Package**: api
**Branch**: `clever-desert`

### Summary

为桌宠新增本地 HTTP API(tiny_http,仅 127.0.0.1,无鉴权):POST /pet/action 触发 pet://notify 复用现有 dispatcher;GET /health 探活。默认端口 17382+重试,实际端口存内存并在桌宠设置页显示+curl 示例。Rust pet_api 模块(dispatch 纯函数 13 单测),前端 PetSettings 外部 API 区块,i18n zh/en,docs。trellis-check 自修了 React Hooks 顺序 bug。合并 master 时解决了 lib.rs(菜单重构)与 settings.json(pet.opacity/clickThrough 与 pet.api 同对象)冲突。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `32da186` | (see git log) |
| `2c21d73` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 9: Tiptap rich-text editor (.rt) as new file type

**Date**: 2026-07-29
**Task**: Tiptap rich-text editor (.rt) as new file type
**Package**: api
**Branch**: `bold-desert`

### Summary

Added a .rt rich-text file type backed by tiptap, distinct from the existing Markdown/CodeMirror editor. 3-PR MVP: PR1 scaffolded the file-type handler (auto-registry, .rt extension, sidebar quick button + other-type menu, view-mode auto-hide via allow-list); PR2 built the WYSIWYG editor (StarterKit + TaskList, self-drawn toolbar, JSON round-trip, drawio-style anti-write-back-loop guard with setContent({emitUpdate:false}) + race guard + stableStringify key-order normalization); PR3 added Image (vault assets via reused imageUploader/convertFileSrc, hash-named, vault-relative src persisted) + TableKit + a UrlModal replacing window.prompt, plus pure path-resolution helpers and a spec section in file-type-editors.md. 29 tests, tsc green.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `82173e4` | (see git log) |
| `eaec783` | (see git log) |
| `2f8fcd3` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 10: 富文本表格编辑优化：网格建表+悬浮加行列+合并拆分+对齐

**Date**: 2026-08-02
**Task**: 富文本表格编辑优化：网格建表+悬浮加行列+合并拆分+对齐
**Package**: api
**Branch**: `brave-bridge`

### Summary

Tiptap 富文本编辑器表格 UX 增强。新增 TableSizeGrid（8x8 悬停网格替换硬编码 2x2 插入）、TableControlsOverlay（光标进表时浮出 +行/+列 按钮，React overlay 不碰 TableKit TableView，追加到末尾语义用 setCellSelection+addRowAfter/addColumnAfter，位置取自 @tiptap/pm/tables TableMap.positionAt）；工具栏 tableButtons 扩展合并/拆分（can() 禁用态）、左中右对齐（cell align 属性→内联 text-align），图标改用 Columns3/Rows3/TableCellsMerge|Split/Align* 区分行列。round-trip 测试加 align 与 colspan/rowspan 用例。tsc 干净，rich-text 测试 18/18。已合并 master（rebase 后 push origin）。PRD Option A，零新依赖。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `f3944cb` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 11: Rich-text HTML export: extension-owned, popup local/remote, scoped vault styling

**Date**: 2026-09-14
**Task**: Rich-text HTML export: extension-owned, popup local/remote, scoped vault styling
**Package**: api
**Branch**: `master`

### Summary

Made the rich-text extension the single owner of HTML generation; deleted the host builtin. ExportMenu now routes extension exporters through FormatExportDialog so the local-vs-remote popup is shared. useExport and vaultExport discover exporters dynamically via findExporterByFormat / runExporterByFormat (no hardcoded extension IDs, graceful skip when the extension is unloaded). Fixed vault rich-text styling divergence by extracting the standalone <style> block and scoping it to .rt-doc via scopeCssSelectors — vault rich-text now matches standalone export without bleeding into sidebar or markdown docs.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `e89097a7` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 12: Vault 导出 unsupported 类型 + dbml SVG exporter + unsupported-text file type

**Date**: 2026-09-14
**Task**: Vault 导出 unsupported 类型 + dbml SVG exporter + unsupported-text file type
**Package**: api
**Branch**: `master`

### Summary

Vault 整库导出时仅排除图片类型;ft='unsupported' 或 handler.needsFileContent=false 的非图片文件渲染为 i18n 本地化的"不支持此文件类型"页(单文件 + folder standalone 两种模式)。dbml 从 CANVAS_EXPORT_TYPES 移除并照 rich-text 模式用 findExporterByFormat('dbml','svg',ctx) 动态发现扩展 manifest 声明的 SVG exporter(原来 renderFilePreviewToSvg 拿不到跨域 iframe 内容导致导出空)。拆分 'unsupported' 类型:binary 仍 preview-only,新增 'unsupported-text'(edit/split/preview,edit 标记 hidden 不出现在 switcher;defaultMode='preview')。SDK 的 PresentationModeRegistration 加 hidden 字段,getSupportedModes 过滤 hidden 模式,但 getMode 仍可解析供 split 使用。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `f30af5c6` | (see git log) |
| `6f797a98` | (see git log) |
| `0d03f56a` | (see git log) |
| `f9980a10` | (see git log) |
| `92ff86ae` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 13: Extension platform-service registration seams

**Date**: 2026-09-15
**Task**: Extension platform-service registration seams
**Package**: api
**Branch**: `master`

### Summary

Introduced two registration seams in @folyn/extension-host (CapabilityProvider + ContributionAdapter registries) mirroring registerLoader. buildExtensionApi folds providers into ExtensionApi; trustedLoader.activate folds adapters; normalizeModule is data-driven via moduleKey. createExtensionApi.ts self-registers 15 capability providers and delegates to buildExtensionApi. trustedContributions.ts is a single declarative manifest for all 12 trusted adapters. Zero behavior change; tsc clean; 53/53 extension-host tests green. trellis-check found and fixed a behavior-parity violation (highlightGrammars moduleKey) and adapter registration order.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `fdd2abda` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 14: Fix: pet-panel unpinned delete-session confirm dialog killed by blur auto-hide

**Date**: 2026-09-19
**Task**: Fix: pet-panel unpinned delete-session confirm dialog killed by blur auto-hide
**Package**: api
**Branch**: `master`

### Summary

Root cause: tauri-plugin-dialog parents native confirm() to the calling window; macOS presents it as a sheet on pet-panel. Sheet starting resigns key -> tauri://blur -> unpinned blur-auto-hide -> pet_panel_hide -> window hide tears the sheet down mid-question. Fix: window_has_modal_dialog guard (macOS attachedSheet, Windows IsWindowEnabled==0) in pet_panel_hide + hide_extension_tool_window; skip hide while a native modal dialog is attached. Spec updated: tauri-window-patterns.md Contracts.

### Main Changes

(Add details)

### Git Commits

(No commits - planning session)

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 15: Fix fullscreen webview shrink after screen lock

**Date**: 2026-09-22
**Task**: Fix fullscreen webview shrink after screen lock
**Package**: api
**Branch**: `master`

### Summary

修复 macOS 锁屏解锁后全屏窗口内容缩到左上角：visibilitychange/focus 触发 relayout_main_webview 命令，主线程 objc setFrame 把 WKWebView 重设为 contentView bounds（wry set_size 路径无效）。带 [relayout] 诊断日志。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `e1660132` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 16: Translation popup input: Cmd+A select-all and left-align

**Date**: 2026-09-22
**Task**: Translation popup input: Cmd+A select-all and left-align
**Package**: api
**Branch**: `master`

### Summary

Fixed the extension-tool translation popup: added Cmd/Ctrl+A select-all for input/textarea in ExtensionToolApp's document keydown handler (the popup webview realm never sees the main window's App.tsx fallback, and Tauri's Edit menu has no Select All by design), and switched the shared TranslationPanel textarea from text-justify to text-left (covers both the popup and the main app's translation page).

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `738cd13c` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 17: Extension popup close focus restore

**Date**: 2026-09-22
**Task**: Extension popup close focus restore
**Package**: api
**Branch**: `master`

### Summary

Fix closing the extension-tool popup jumping back into the Folyn app: surface's activation made the panel Folyn's key window, so hide handed key to the main window. Reused the pet-panel frontmost-pid machinery — new extension_tool_adopt_frontmost command adopts pet_panel_show's pre-activation pid at the panel's tool-open sites; hide_extension_tool_window takes it and re-activates the user's app 150ms after hide when Folyn is still frontmost. Blur auto-hide skips restore; non-macOS untouched.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `948cb939` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 18: Markdown split mode: giant blank gap between list and code block

**Date**: 2026-09-22
**Task**: Markdown split mode: giant blank gap between list and code block
**Package**: api
**Branch**: `master`

### Summary

Fixed intermittent giant blank gap in markdown split preview. Root cause: CodeBlockWrapper root div lacked data-source-line, so capped (420px) code blocks were invisible to the blank-gap grid compensation — the next block's grid target counted the code block's full source-line span and dumped the shortfall into the preceding gap. Wrapper now carries data-source-line; gap compensation (extracted to gapCompensation.ts) exempts code-block shortfall from gap dumping and re-anchors the grid at the code block's rendered bottom. 86 tests pass, tsc clean.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `ef1b7d4e` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 19: Entity graph visual iteration, file-collector store publish, collector docs

**Date**: 2026-09-27
**Task**: Entity graph visual iteration, file-collector store publish, collector docs
**Package**: api
**Branch**: `master`

### Summary

Iterated the activity entity graph to a planned radial layout (per-direction slot radii for constant 110px visible edges, tangential-footprint-weighted angles, 1.5px theme-aware strokes, label pills) through several user-feedback rounds. Published folyn-file-collector 0.1.0 to the extension store (GitHub Release + catalog.json, rebase-merged alongside the github/window collectors). Removed the in-repo git-commit-collector (superseded by store entry). Committed + pushed the external-file-watch feature, trellis task dirs, and docs: first full documentation of the activity-collector contribution point across SDK docs (en+zh), extension-dev skill, publish checklist, and scaffold template. Smaller touches: file_deleted icon trash, rail font bump, collect-log page width 900px.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `d7c53f8f` | (see git log) |
| `4d164dbe` | (see git log) |
| `b3203237` | (see git log) |
| `2ab076fe` | (see git log) |
| `d378528e` | (see git log) |
| `ded04730` | (see git log) |
| `a096b393` | (see git log) |
| `70a673de` | (see git log) |
| `3cebbcc4` | (see git log) |
| `bcc95f91` | (see git log) |
| `87c27f56` | (see git log) |
| `c9d1ba04` | (see git log) |
| `a7237a73` | (see git log) |
| `03a54f6a` | (see git log) |
| `d912128c` | (see git log) |
| `a9185c63` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 20: P1 oversized-file refactor + extension popup focus fix + isTauri observation disposition

**Date**: 2026-09-27
**Task**: P1 oversized-file refactor + extension popup focus fix + isTauri observation disposition
**Package**: api
**Branch**: `master`

### Summary

架构评估(graphify)后落地: ①P1 拆分 6 个超大文件零行为变化(MarkdownPreview 1588→298+6模块, App.tsx 1247→430+9 hooks, PetApp 1073→289+4模块, apple_speech.rs 1431→5子模块, lib.rs 1359→991+2模块, chat.rs 1349→457+4子模块), tsc/cargo test 231/231/vitest 基线持平; ②扩展弹窗关闭抢焦点修复(搜索行路径补 adopt frontmost pid + 礼貌激活失败强激活兜底), chips 路径留 1-2 天观察期后摘诊断日志; ③isTauri 观察项勘察(硬编码 true, 160 死分支)用户拍板保留不动, 任务已归档。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `be7b7077` | (see git log) |
| `e52c0812` | (see git log) |
| `f96acd76` | (see git log) |
| `0f9a5231` | (see git log) |
| `2fcf2e6d` | (see git log) |
| `f4166654` | (see git log) |
| `c573629c` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 21: Report settings default-prompt button + report jump link & pet-notify toggle

**Date**: 2026-09-27
**Task**: Report settings default-prompt button + report jump link & pet-notify toggle
**Package**: api
**Branch**: `master`

### Summary

Added a 默认提示词 button to per-period prompt textareas in report settings (fills localized starter prompt, 6 locales; fixed key-casing interpolation bug). After report generation, the saved path in the banner is now a jump link opening the note in the editor; added a report-settings toggle for pet notification (default on, persisted); notification payload now carries a visible open-report action button (bubble/corner templates only render payload.actions). Also diagnosed transient macOS unclickable-app glitch (resolved by reboot) and confirmed activity SQLite data intact across vault switch.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `88ae0dac` | (see git log) |
| `43e60250` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 22: Windows front-window collector FFI fix

**Date**: 2026-09-27
**Task**: Windows front-window collector FFI fix
**Package**: api
**Branch**: `master`

### Summary

Diagnosed window-activity collector emitting zero events on Windows (github collector proved runtime/invoke/DB chain fine; only the powershell+Add-Type front_window probe failed silently). Replaced the Windows branch with direct windows-sys FFI (GetForegroundWindow/GetWindowTextW/GetWindowThreadProcessId/OpenProcess/QueryFullProcessImageNameW), app name from the owning process exe stem, log::warn on every failure path, exe_stem pure helper + tests, Win32_System_Threading feature added. User verified on Windows; macOS untouched.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `7f15254b` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 23: README: add activity collection section

**Date**: 2026-09-27
**Task**: README: add activity collection section
**Package**: api
**Branch**: `master`

### Summary

6 语言 README 新增活动采集章节（Why Folyn bullet + For Users 小节 + 时间线/关系图截图）；Extension system 更新：移除已删除的日程/Wiki，翻译标注内置，新增富文本/DBML/文件查看器与采集器条目，替换失效 extensions-1.png 为新 extension-system.png

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `ea45813a` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 24: Entity graph fan expansion + email collector multi-account

**Date**: 2026-09-29
**Task**: Entity graph fan expansion + email collector multi-account
**Package**: api
**Branch**: `master`

### Summary

实体图谱：≤5 成员聚合组点击后在图内以外向弧展开为同款子节点卡（贝塞尔连线+关系 pill，>5 仍走侧栏），侧栏改为仅显式点击打开、点其他节点自动隐藏，图谱区占满全宽；中途试做累积探索图后按用户要求回退为单中心替换。邮箱采集器支持多账号、时间线 activityDisplay chips、立即采集错误透出等已随 77821891 提交。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `377ef6a8` | (see git log) |
| `77821891` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 25: New folder/file locate-and-highlight after create

**Date**: 2026-09-29
**Task**: New folder/file locate-and-highlight after create
**Package**: api
**Branch**: `master`

### Summary

Sidebar: insertEntry now inserts at provider sort position (dirs first, name) so optimistic rows don't jump on refresh; confirmNewItem reuses revealPath to select and scrollIntoView the created folder/file. treeUtils tests updated (32 pass), tsc clean.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `0cf7af60` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 26: Email body decoding + HTML preview panel

**Date**: 2026-10-03
**Task**: Email body decoding + HTML preview panel
**Package**: api
**Branch**: `master`

### Summary

邮件正文改为 mailparse 解码（256KB 全文采集，snippet 纯文本 + bodyHtml），时间线新增点击打开的正文预览面板（DOMPurify 净化、纯文本回退），链接统一走 openLinkByMode 策略并修复非 editor 页跳转；扩展发布 folyn-email-collector 0.1.1 到 folyn-extensions 商店。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `8297dd6b` | (see git log) |
| `a13217ed` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 27: 采集记录页样式打磨与采集器筛选

**Date**: 2026-10-03
**Task**: 采集记录页样式打磨与采集器筛选
**Package**: api
**Branch**: `master`

### Summary

采集记录页视觉重构：加载骨架、图标空态、语义色徽章（.cl-badge）、等宽日志面板、展开分隔线；新增采集器多选 chips 筛选（全选/全部切换、noMatch 全宽空态）与分组间分隔线；附带 hooks trace 日志提交并推送。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `5f1320f0` | (see git log) |
| `8c4a6dfb` | (see git log) |
| `fc2a47a1` | (see git log) |
| `9309d481` | (see git log) |
| `57b96984` | (see git log) |
| `facd9490` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 28: Font size 8-28px range for appearance and editor settings

**Date**: 2026-10-03
**Task**: Font size 8-28px range for appearance and editor settings
**Package**: api
**Branch**: `master`

### Summary

外观页界面字体大小与编辑器页字体大小从固定选项改为 8-28px 全量下拉（默认 14/13 不变），setFontSize/setEditorFontSize 及 hydrate 增加 [8,28] clamp，脏配置值被压回范围。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `50ce32bd` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 29: 演示模式（Yuque 风格）全屏阅读

**Date**: 2026-10-07
**Task**: 演示模式（Yuque 风格）全屏阅读
**Package**: desktop
**Branch**: `master`

### Summary

新增 Markdown 演示模式：全屏 overlay，首屏标题页居中滚动进正文，Esc 退出（多语言提示），演示期隐藏桌宠窗口，字号/宽度放大，入口为命令面板 + 预览工具栏 + 可重绑快捷键（默认 Cmd/Ctrl+Shift+F5，设置页与专注模式行相邻）。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `18210204` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 30: Dark mode cursor-sync highlight visibility fix

**Date**: 2026-10-07
**Task**: Dark mode cursor-sync highlight visibility fix
**Package**: desktop
**Branch**: `master`

### Summary

Fixed faint cursor-sync block highlight in dark mode: raised accent color-mix from 6% to 26% via a dark-theme CSS override in index.css (.cursor-sync-active). Light mode unchanged.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `0bb8604c` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 31: Markdown preview: render unknown raw-HTML tags as literal text

**Date**: 2026-10-08
**Task**: Markdown preview: render unknown raw-HTML tags as literal text
**Package**: desktop
**Branch**: `master`

### Summary

Unknown/non-standard raw-HTML tags in the MarkdownPreview pipeline now render as literal text: two-stage collapse (mdast run collapser for blank-line-split regions + hast splice for the rest), raw-source inner content, br parity for newlines, unified p.md-raw-tag-block wrapper, blank-gap line counting, stray-close-tag fix for inline type-7 closes, and per-line cursor-sync alignment via data-raw-line-span.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `5fc8c21a` | (see git log) |
| `b6b13f24` | (see git log) |
| `924019a2` | (see git log) |
| `73a1b36d` | (see git log) |
| `05c7bb1d` | (see git log) |
| `11dc8104` | (see git log) |
| `30c7b144` | (see git log) |
| `8dfaf08d` | (see git log) |
| `17e0c511` | (see git log) |
| `ea62f1c4` | (see git log) |
| `8093756c` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 32: Markdown preview pinch zoom + ESC focus mode + double-click word selection

**Date**: 2026-10-11
**Task**: Markdown preview pinch zoom + ESC focus mode + double-click word selection
**Package**: desktop
**Branch**: `master`

### Summary

Preview-only markdown zoom: CSS zoom via --md-zoom var (no wrapper div — keeps cursor-sync parentElement chain), pinch/ctrl+wheel with measured anchor pinning (per-frame rect delta, NOT linear ratio — zoom re-wraps text non-linearly; research/zoom-jump-traces.md), Cmd±/0 rebindable shortcuts (instant, no easing), persisted in appearanceStore, split mode stays 1:1. ESC exits focus mode (guards for palette/search). Double-click word selection fixed via caretRangeFromPoint + expand('word') with WKWebView live-repro hardening (parallel work continued in 10-11 task; TEMP-DEBUG block pending removal).

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `aeacce13` | (see git log) |
| `56d792bc` | (see git log) |
| `72e96575` | (see git log) |
| `0dccf5fe` | (see git log) |
| `fa3afa72` | (see git log) |
| `a9856aea` | (see git log) |
| `b636370b` | (see git log) |
| `714b4961` | (see git log) |
| `cd0a007c` | (see git log) |
| `f438817a` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 33: 外部会话知识沉淀：三来源浏览、选择与收录（全量实现 + 多轮 UI 打磨）

**Date**: 2026-10-12
**Task**: 外部会话知识沉淀：三来源浏览、选择与收录（全量实现 + 多轮 UI 打磨）
**Package**: desktop
**Branch**: `master`

### Summary

实现 external-session-knowledge 全部 7 个 slice：Codex/Claude Code/pi 只读适配器（分支树、事件去重、工具关联、诚实缺失状态）、会话侧栏（项目分组树、实时搜索、来源筛选、底部刷新）、主区详情视图（消息/文字范围/整分支选择、纯文本阅读模式、选择横线标记）、原文摘录 + AI 整理笔记（可选且持久化的服务商 pair、独立隔离请求、可编辑草稿确认）、证据包/定位块源导航、扩展页开关。多轮 check 修复完整性判定、错误信息序列化（errorToMessage）、渲染 bug 与 i18n 空转守卫；多轮 UI 打磨含 headless Chrome 像素对齐测量。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `b6d4b83c` | (see git log) |
| `2c63ef8f` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 34: 会话发现 FD 泄漏与 Claude 标题修复

**Date**: 2026-10-12
**Task**: 会话发现 FD 泄漏与 Claude 标题修复
**Package**: desktop
**Branch**: `master`

### Summary

真实数据暴露的两个发现阶段 bug：① readTextFileLines 迭代器无 return()，头读取提前 break 每文件泄漏一个 Rust 侧句柄，串行扫 300+ 文件耗尽 256 FD（unreadable head / EMFILE）——readLines 改为单 FileHandle 流式读取（open→分块 read→finally close，行数或 2MB 双预算）；② Claude 标题字段名错误（读不存在的 title，真实为 aiTitle/customTitle），且回退链未过滤 <command-name> 等框架注入提示、大记录文件标题在 64KB 头之外——修正字段名（最后一条生效）、注入过滤、新增首条助手文字回退。190 个测试通过。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `9cb2a126` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 35: 知识库大批量迭代：存储迁移、并行提速、多轮问答、多语言等 13 项归档

**Date**: 2026-10-28
**Task**: 知识库大批量迭代：存储迁移、并行提速、多轮问答、多语言等 13 项归档
**Package**: desktop
**Branch**: `master`

### Summary

知识库（KB）系列一日完成并归档 13 个任务：页内编辑换真实 FolynEditor（860px 同列宽、persistTabScroll 修复）；生成物存储迁至 ~/.folyn/vaults/<vaultId>/__kb__（路由适配器 + ADR-0011，源资料不动）；构建两级并行（资料 3 + 块 3、全局在途 6、kbWriteQueue 防丢更新、取消不留半态）；模型选择框只留收录表单并加宽；问答多轮会话（6 轮上下文、失败轮不泄漏）；头部名称与目标同行；扩展设置页启用开关（持久化 flag + 面板可见性镜像）；多语言（主题级 language auto/zh/en 注入合成/问答/核验 prompt + knowledge namespace 342 key）；编辑态背景与阅读态一致。测试基线 196→230+ 全绿。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `b1dae05c` | (see git log) |
| `fa8abd72` | (see git log) |
| `f293b997` | (see git log) |
| `e780f0b5` | (see git log) |
| `750dca13` | (see git log) |
| `cc1fd93e` | (see git log) |
| `a75d0c7f` | (see git log) |
| `d07c6ad2` | (see git log) |
| `952ba789` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 36: Markdown open-time view mode: preview default, split only on create

**Date**: 2026-11-28
**Task**: Markdown open-time view mode: preview default, split only on create
**Package**: desktop
**Branch**: `master`

### Summary

Changed markdown open behavior to reading-first: existing md files open in preview via every entry point (handler defaultMode 'split'->'preview'); only the create-new-file flow (SidebarActions.confirmNewItem -> handleFileClick -> openFile) passes viewMode:'split' via the new openFile options.viewMode override. Manual per-tab mode persistence unchanged; non-markdown handlers untouched. Added 10 tests across editorIoService.openFileViewMode.test.ts and SidebarActions.confirmNewItem.test.tsx. Recorded the open-time view-mode convention in .trellis/spec/desktop/frontend/file-type-editors.md. Archived task 11-28-md-open-preview-split-default plus stale completed task 10-21-subscriptions-app-storage.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `9bbce459` | (see git log) |
| `87c4d3e8` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 37: 外部路径打开 + Files 面板外部区块

**Date**: 2026-11-28
**Task**: 外部路径打开 + Files 面板外部区块
**Package**: desktop
**Branch**: `master`

### Summary

支持在 ⌘P 命令面板与桌宠搜索中输入/粘贴绝对路径打开外部文件/文件夹(路径校验、~/$HOME 展开、目录列表补全、Enter=填入路径 v2 语义),外部通道 $HOME 守卫全部移除。Files 面板新增钉顶「外部」区块:统一外部文件夹 + 已打开外部文件列表(MRU、持久保存直到手动移除、被已登记文件夹覆盖的文件行过滤渲染),openExternalPaths 文件分支为唯一登记挂点;新增 utils/leafName 统一路径 basename 提取。spec(file-type-editors.md)记录外部区块契约与 leafName 约定。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `5c377ae9` | (see git log) |
| `12a46470` | (see git log) |
| `a4731609` | (see git log) |
| `aa2f7b14` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 38: 富文本粘贴 markdown 源码:转富文本/保留原文对话框

**Date**: 2026-11-29
**Task**: 富文本粘贴 markdown 源码:转富文本/保留原文对话框
**Package**: desktop
**Branch**: `master`

### Summary

粘贴纯文本 markdown 到 .richtext 时提示「转为富文本/保留 Markdown 原文」,带记住选择(markdownPasteMode,独立于 tablePasteMode)。检测:无 text/html + 块级信号/行内信号≥2 评分制;转换覆盖 GFM+数学(remark-math → inlineMath/blockMath),表格委托 markdownTableToTiptap,frontmatter 转换时跳过;容器指令按普通段落落地(升级路径)。插件链 RichTextImage → MarkdownTablePaste → MarkdownPaste,Cmd/Ctrl+Shift+V 旁路。修复:记住 convert 模式后表格双重插入 — 单一 dispatch 契约:扩展/插件在记忆 convert 时自行 dispatch,宿主仅在对话框 resolve 时 dispatch。验证:vitest 206 tests + 定向 typecheck 通过;spec 沉淀至 file-type-editors.md(经 12a46470 落库)。遗留:粘贴到运行中应用需重装 dist/(Install from folder),重装会重置 trusted 需重新授权。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `ee5757ef` | (see git log) |
| `620a88d0` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 39: 编辑器空状态：中央打开入口 + Mermaid 试用示例

**Date**: 2026-11-29
**Task**: 编辑器空状态：中央打开入口 + Mermaid 试用示例
**Package**: desktop
**Branch**: `master`

### Summary

Files 面板工作区空状态从一行灰字升级为中央空状态：logo + 副标题 +「打开文件或文件夹」主按钮（OS 选择器）与「试用示例」次按钮。示例按当前 UI 语言从 6 份 locale 模板（zh/en/ja/es/de/fr）生成 ~/.folyn/examples/folyn-demo.md（write-if-missing，不覆盖用户编辑），再经 openExternalPaths([path], { viewMode: 'split' }) 以 split 模式打开，Mermaid 实时预览；再次点击仅激活已有 tab。openExternalPaths 新增可选 opts.viewMode 透传：仅转发到文件分支、仅在新 tab 创建时生效，已有 tab 恢复保存的模式，无 opts 调用行为与之前逐字节一致。i18n 6 locale 新增 workArea.empty.* 键；spec file-type-editors.md 记录示例首开作为第二个 viewMode 覆盖入口的契约。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `481183de` | (see git log) |
| `d5851468` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 40: 拖拽外部文件/文件夹导入到 vault 文件夹

**Date**: 2026-11-29
**Task**: 拖拽外部文件/文件夹导入到 vault 文件夹
**Package**: desktop
**Branch**: `master`

### Summary

Files 面板「外部」区块四类行(外部文件夹根行、树子目录/子文件行、MRU 文件行)支持鼠标拖拽到 vault 树文件夹行或根空白区直接导入,跳过目录选择弹窗。useDragDrop 单一鼠标拖拽体系扩展 origin 分发('vault'→moveFiles / 'external'→startImportTo),落点检测限定 .sb-vault-tree 容器(顺带修掉 vault 拖拽悬停外部行误设目标的旧问题),ghost 标签改用 leafName(分隔符无关,兼容 Windows 外部路径);importFlowStore 抽出共享导入循环 runImportLoop 并新增 startImportTo(无 picker 直入循环,''=根),冲突/目录/文件路由与 startImport 完全一致。R7 视觉隔离:外部区块根节点 bg-surf 色带 + 上下 border-brd 发丝线 + pb-1 呼吸空间,sticky 头同步 bg-surf 防内部滚动透出,空区块随组件卸载不留分隔痕迹,i18n 零新增。测试 ExternalSection 13 / useDragDrop 9(新文件)/ importFlowStore 18 全绿;spec file-type-editors.md 记录 Drag-to-import contract 与 visual isolation。提交拆 3 笔:c124903d(R1–R6 拖拽导入)、a9d9a450(R7 色带)、e03bd240(spec,与并行任务的 demo-example hunk 用 git apply --cached 索引级拆分)。插曲:并行会话的 journal 提交 4a172539 曾把本任务目录提前夹带入库,归档 move 正常;明确不做 OS 级拖放按落点导入、外部条目多选拖拽、导入后自动 reveal、反向导出。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `c124903d` | (see git log) |
| `a9d9a450` | (see git log) |
| `e03bd240` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 41: 修复 CI:桌宠搜索结果 ref handle 类型不匹配

**Date**: 2026-11-29
**Task**: 修复 CI:桌宠搜索结果 ref handle 类型不匹配
**Package**: desktop
**Branch**: `master`

### Summary

CI tsc -b 在 PetPanelApp.tsx L1019 报 TS2322:同一 searchResultsRef 服务 <PetPathSearchResults> 与 <PetPanelSearchResults> 两个 forwardRef 组件,但 ref 泛型用了 PetPanelSearchResultsHandle(completeSelection 可选),RefObject 协变下可选方法不可赋给 PetPathSearchResultsHandle 的必选方法。引入于 5c377ae9(open-external-path v1)——本地会话按仓库规则从不跑全项目 tsc,故只在 CI 暴露。修复:ref 泛型换成结构超集 PetPathSearchResultsHandle(必选方法满足可选,两个 ref= 落点均可赋值),仅 PetPanelApp.tsx 三处小改(import 换类型 + useRef 泛型),L995/L1005 的 completeSelection?.() 可选链保持不动(运行时普通结果组件确实没有该方法,?. 是正确防护)。行为回归 55/55 全绿(PetPanelApp 42 + PetPathSearchResults 13);trellis-check 零发现。spec 更新:type-safety.md 新增 'Shared refs across forwardRef components' 一节,记录「单一 ref 服务多个 forwardRef 组件时泛型必须选成员最全的 handle + 这类错误只在 CI 暴露、编辑期靠推理」的规则。提交 2b468c69(fix)/21aa6dc8(docs spec),已推送,CI 复验 tsc -b。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `2b468c69` | (see git log) |
| `21aa6dc8` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 42: Markdown 单栏实时编辑(live 模式)全面落地

**Date**: 2026-12-06
**Task**: Markdown 单栏实时编辑(live 模式)全面落地
**Package**: desktop
**Branch**: `master`

### Summary

以单栏 live 模式替换 Markdown 分屏:模式注册 edit→live→preview,live 与 edit 共用 shell editor,EditorView 用 Compartment 热切换实时装饰并保持 doc/选区/历史,WorkArea 阅读往返 park 并复用同一编辑器实例。正文用按视口的 ViewPlugin mark/line 装饰加单行 replace 隐藏标记;表格网格读 Lezer GFM 字段边界,单格最小事务(isolateHistory)提交,<br> 解码/编码往返,鼠标激活不 select-all;复杂块(图片缩放写回、代码、公式、Mermaid)与容器指令(:::)走整段 block-replace widget,复用阅读渲染管线(renderMarkdownBody+buildPreviewComponentMap);live 缩放复用阅读的 --md-zoom 机制(整 scroller zoom 零补偿)。七轮追加修复:容器扫描器对齐 remark-parse@11+remark-directive@3.0.1 真值(base 相对缩进、close 冒号数、dedent 弹栈、未闭合容器到父级末尾),列表 continuation 行对齐(--md-list-indent),strip/restoreContainerIndent 字节级往返,F1 dedent-pop。验证:290+368 测试全绿,tsc -b 通过;规格同步 file-type-editors.md 等;剩余待真机验收 t_5fe91912758e(容器渲染/列表对齐/容器内写回)。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `e089325c` | (see git log) |
| `947cd1c6` | (see git log) |
| `d120baad` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 43: JSON 查看器:缩进竖线 + VS Code 高亮色板

**Date**: 2026-12-06
**Task**: JSON 查看器:缩进竖线 + VS Code 高亮色板
**Package**: desktop
**Branch**: `master`

### Summary

两个 JSON 视觉任务:①缩进竖线——共享 jsonIndentMarkers 扩展(Json5CodeMirror+DiffPane 复用),颜色走 var(--cm-indent)/(--cm-indent-active) 主题 token,主题解析统一 useResolvedTheme()(修掉 matchMedia 手动切换不同步),dark 模式 dimming 规则收窄到 .cm-wrapper 修复级联遮蔽。②高亮色板——14 个共享 --cm-* token 换成 VS Code Dark+/Light+ 官方值(修掉深色 number=atom 同色),新增 --cm-punct(深 8c8c8c/浅 707070)+folynHighlightStyle 加 t.punctuation 条目,{}[],: 从无色变柔和灰;契约测试 15 token×2 主题直接对 CSS 文本断言(改动即红)。探测确认 @lezer/json 标点有 tag(brace/squareBracket/separator 继承 punctuation),markdown 标记是 processingInstruction 不受影响。已知副作用:markdown 源码标记随 --cm-meta 换金色系;编辑器代码色与预览 .hljs 旧色板不再一致(后续可对齐,markdown-preview.css 是并发任务脏文件)。92 测试全绿;spec 落 file-type-editors.md(JSON Viewer 章+色板契约段)。真机视觉验收待做:深浅主题看 JSON 文件效果。

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `015fe2ae` | (see git log) |
| `f6317adf` | (see git log) |
| `a8a96493` | (see git log) |
| `22ad2885` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 44: Markdown live code delete: Mod-A selection fix and wrap-up

**Date**: 2026-12-07
**Task**: Markdown live code delete: Mod-A selection fix and wrap-up
**Package**: desktop
**Branch**: `master`

### Summary

Diagnosed the Cmd+A-in-code-block bug to a CSS selection-layer occlusion, not focus/keymaps: CodeMirror drawSelection paints at z-index -1 below in-flow line backgrounds, and the opaque fills on live code/quote source lines covered the selection (first Mod-A selected the block invisibly; the fallback select-all highlighted everything except the block). A Playwright WebKit repro with control/nofix variants falsified the earlier mousedown/focus theory first. Fixed by moving the block surfaces to line-level ::before at z-index -2 with calc() padding compensation, plus dropping the activeLine :not() exclusion that let CM's own tint re-hide the selection (trellis-check found that one empirically). Landed the task's Delete-code-block feature + Mod-a block scoping, struck ordered-list marker alignment, and the JSON split resizer a11y refactor as four commits, split by hunks where files mixed topics; pushed to origin. Spec gotcha recorded in markdown-rendering.md; root cause written to the task research note.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `7486e432` | (see git log) |
| `9918c757` | (see git log) |
| `23257559` | (see git log) |
| `4b7ed025` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 45: Fix CI type error in live code block keydown listener

**Date**: 2026-12-07
**Task**: Fix CI type error in live code block keydown listener
**Package**: desktop
**Branch**: `master`

### Summary

CI tsc -b failed on 7486e432's keydown listener: display is HTMLDivElement | HTMLSpanElement (createElement with a union tag), and a generic addEventListener on a union receiver falls back to the non-generic overload, typing event as Event - no isComposing, wrong runScopeHandlers arg. Local runs never catch this class (vitest does not type-check and whole-project tsc is deliberately not run on this machine per spec). Fixed by narrowing with event instanceof KeyboardEvent (cast-free, per type-safety.md) plus a rationale comment so the guard is not stripped as redundant later. trellis-check reproduced the two CI errors in an isolated strict-mode probe pre-fix and 0 errors post-fix, and swept the repo's other union-receiver addEventListener sites (live table 'th'|'td' specializes fine). 55/55 markdown-live tests green. Pushed 4eecbf78.

### Main Changes

(Add details)

### Git Commits

| Hash | Message |
|------|---------|
| `4eecbf78` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete


## Session 46: Rebuild the pet panel as a uTools-style launcher; extension popup fixes

**Date**: 2026-12-12
**Task**: Rebuild the pet panel as a uTools-style launcher; extension popup fixes
**Package**: desktop
**Branch**: `master`

### Summary

Rebuilt the pet panel (`pet-panel`) as a compact uTools-style launcher - 720 wide, content-fit 275 height, big borderless search field, a 7-column icon tile grid with 最近使用 / 已固定 sections, arrow-key grid navigation and a 220ms decelerating entrance - and moved AI chat out of the panel into the shared `extension-tool-panel` popup as `builtin:ai-chat`. The popup gained a real fullscreen mode (own frame/level/collectionBehaviour save-restore, raised to the status level so it fills the screen and stays inside Mission Control), theme ownership moved up into its shell so header and content cannot disagree and theme switches apply live, and its edge converged on an opaque color-mix hairline after two rounds of translucent-alpha haze. Fixed four routing gaps uncovered on the way: three built-in panels had no `panel.<name>` command (clicking them opened Settings), third-party page-contributing extensions had no open path at all, non-popup opens were never recorded as recently used, and the popup sat above an app-modal native file picker. Also kept every repeated `Set-Cookie` header when downloading an extension (a HashMap collect dropped all but the last). Test fixtures were neutralised before committing and every commit was scanned for internal-only identifiers.

### Main Changes

### Main Changes

Rebuilt the desktop pet panel (`pet-panel`) as a compact uTools-style launcher and made
`extension-tool-panel` the single home for tool popups.

**Panel as launcher** — default view is no longer the embedded chat: 720 wide, content-fit
height (275), a large borderless search field, a 7-column icon tile grid (34px icons) split
into 最近使用 / 已固定 sections, and the key hints folded into the section head instead of a
footer row. Recents resolve real extension icons (letter-tile fallback), clicking a tile goes
through `emitOpenExtensionTool`, arrow keys navigate the grid (only while the query is empty),
and 全部扩展 › reuses the existing bare `/` browse mode. Entrance is a 220ms decelerating
scale+fade; user-initiated close does a 120ms fade before `pet_panel_hide` while blur-hide
stays instant. `PET_PANEL_SIZE_VERSION` bumped to migrate stale 440-wide sizes.

**Pin/unpin** — a 已固定 section with a hover pin button; `pinnedExtensionIds` persists in
`petStore`, defaulting to `builtin:ai-chat`.

**AI chat moved out of the panel** — it is now a `builtin:ai-chat` tool in the shared popup
(`PetChatToolHost`), pre-pinned and never recorded in recents; the in-panel chat machinery
was deleted rather than kept as a second path.

**Extension popup** — true fullscreen as its own mode (save frame/level/collectionBehavior,
raise to `kCGStatusWindowLevelKey` 25, drop `Stationary` so Mission Control still scales it,
restore on every exit path), theme ownership moved up into the `ExtensionToolApp` shell (with
settings request/broadcast so switching themes is live, including for iframe tools), and the
edge converged on an opaque `color-mix` hairline after two rounds of translucent-alpha haze.

**Routing fixes found along the way** — three built-in panels had no `panel.<name>` command,
so clicking them landed on Settings; third-party page-contributing extensions had no open
path at all (now: builtin specials → `panel.<name>` → `extension.openTool.*` → contributed
page → Settings); non-popup opens were never recorded as recent. A contract test now asserts
every entry of `BUILTIN_PANEL_DEFS` has a matching `panel.<name>` command.

### Testing

- [OK] `npx vitest run --project desktop apps/desktop/src/components/pet/` — pet module suite green (PanelApp 69+, ExtensionToolApp 14, petHostRouter 31)
- [OK] `npx vitest run --project desktop apps/desktop/src/services/petHostRouter.test.ts` — 31/31
- [OK] `npx vitest run --project desktop apps/desktop/src/services/extension-host/rpcBridge.test.ts` — 70 pass, 2 pre-existing `ext:<id>:` namespace failures unrelated to this work (test file and impl both unmodified)
- [NOTE] No whole-project build (per repo rule); Rust-side changes reviewed by reading, not compiled
- [NOTE] 18 `computeBubblePosition` / `computeDefaultPetPosition` cases and 1 `PetLauncher` label case were already failing before this work

### Status

[OK] **Completed** — 24 commits; seven task documents archived in this round
(12-09, 12-10 x2, 12-11 x4).

### Next Steps

- Restart `pnpm tauri dev` so `tauri.conf.json`'s pet-panel width/minWidth/minHeight take effect in the Rust side


### Git Commits

| Hash | Message |
|------|---------|
| `fbc1515c` | (see git log) |
| `59a50aa0` | (see git log) |
| `5d68614c` | (see git log) |
| `6aee002e` | (see git log) |
| `2df6942e` | (see git log) |
| `d231e9c8` | (see git log) |
| `72548b29` | (see git log) |
| `53832c45` | (see git log) |
| `77359cd5` | (see git log) |
| `c013f89e` | (see git log) |
| `860f09ed` | (see git log) |
| `ec0e14a1` | (see git log) |
| `8425fffe` | (see git log) |
| `e5660878` | (see git log) |
| `546bea87` | (see git log) |
| `7e8354ba` | (see git log) |
| `4d9988d3` | (see git log) |
| `c75530ba` | (see git log) |
| `45cca118` | (see git log) |
| `6daa9736` | (see git log) |
| `62ea0130` | (see git log) |
| `5ca23a4d` | (see git log) |
| `573a2f58` | (see git log) |
| `c992dac7` | (see git log) |

### Testing

- [OK] (Add test results)

### Status

[OK] **Completed**

### Next Steps

- None - task complete

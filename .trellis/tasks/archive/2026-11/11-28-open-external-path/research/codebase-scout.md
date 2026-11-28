# Codebase scout: external file open — current state (2025-11-28)

Scout report from repo inspection during brainstorm. Grounds the PRD of 11-28-open-external-path.

## (a) External-open flow (all entry points converge on one router)

**Rust backend** (`apps/desktop/src-tauri/`):
- `src/commands/file_commands.rs:37` — `PendingOpenFiles(Mutex<Vec<String>>)` buffer; `drain_pending_open_files` (line 98); `filter_argv_paths`. Populated pre-build via `from_process_args()` (`lib.rs:96`), `RunEvent::Opened` macOS (`lib.rs:962-987`), and `tauri-plugin-single-instance` callback macOS+Windows (`lib.rs:917-937`, dep `Cargo.toml:35`). Emits event `app://open-external-file`.
- `src/commands/dialog_commands.rs:58` — `pick_external_paths` (macOS NSOpenPanel, files+folders; non-mac falls back to `@tauri-apps/plugin-dialog`).
- File associations: `tauri.conf.json` `bundle.fileAssociations` (md/markdown/mdx/mdown/mkd + ~20 text exts). No macOS "File > Open" menu — app menu is Folyn/Edit/Window only (`commands/pet_menu.rs:18 build_app_menu`).

**Frontend** (`apps/desktop/src/`):
- `hooks/useOpenExternalFiles.ts` — listens `app://open-external-file` first, then drains.
- `hooks/useOsFileDragDrop.ts` — native Tauri drag-drop (real absolute paths incl. folders) → same router; overlay in `App.tsx:371`.
- `services/commandRegistry.ts:184` — palette action `action.open-external-file` "Open External File or Folder…" → `editorIoService.openExternalFile()`. Also Files-panel button (`components/sidebar/FilesPanel.tsx:113,500`).
- **Shared router**: `services/editorIoService.ts:568 openExternalPaths(paths)` — `stat(p)`: dir → `externalFolderStore.addFolder(p)` (duplicate/outside-$HOME → toast, `editorIoService.ts:595-599`); file → `openFile(p, name)`.

**Tab model**: `openFile` (`editorIoService.ts:86`) — `isExternalPath` → tab id `ext:<absPath>`, vaultId `'ext'`, idempotent; persisted/restored (`editorIoService.ts:332,504`). External tabs show `SquareArrowOutUpRight` icon (reveal in file manager) in `TabBar.tsx:151` (handler `TabBar.tsx:83 openExternalFolder`).

## (b) UIs hosting the two path-typing surfaces

- **Command palette** ⌘P: `components/shell/CommandPalette.tsx` + `store/commandPaletteStore.ts` (toggle via `hooks/useGlobalShortcuts.ts:110-119`). Groups: Actions / Panels / Recent (open tabs) / All Files (`.md`-only, `FILE_CAP=50`, vault tree via `services/fileCommands.ts:28 buildFileCommands`). Fuzzy-matched (`utils/fuzzyMatch.ts`); no path mode, no `~` handling, non-md and external files not listed.
- **Pet panel search**: input at `components/pet/PetPanelApp.tsx:953`, results in `components/pet/PetPanelSearchResults.tsx`; sources: extensions → commands → files (all types since 09-19-pet-search-all-files); activation via `pet://bubble-action` → `services/petHostRouter.ts` → `openFile`. Vault files only today.

## (c) Folder-open / vault behavior

- External folder ≠ vault switch: `store/externalFolderStore.ts` `addFolder(path)` → Files-panel `VaultEntry` tree (`components/sidebar/ExternalFolderSection.tsx`), persisted key `externalFolders`, re-verified on init. **Guards today: $HOME-only + dedupe, MAX_DEPTH 8, skips node_modules/.git.**
- Vault switch (`store/vaultStore.ts:370 switchVault`) keeps external tabs (`tabs.filter(t => isExternalPath(t.path))` ~line 398).

## (d) Path helpers

- `utils/isExternalPath.ts` — `isExternalPath(p)`: abs `/…`, `~/…`, `$HOME/…`, `C:\…`/`C:/…`; `isWithinHome(absPath)`: separator-normalized, expands `~`/`$HOME` (comment documents Windows backslash pitfall).
- `services/externalFileProvider.ts` — `resolveAbsolutePath(p)` (expands `~`/`$HOME`), `assertWithinHome` guard on every read/write (lines 41-106).
- Existence check: `stat` from `@tauri-apps/plugin-fs` in `openExternalPaths` (`editorIoService.ts:583`). No canonicalize / no dir-listing-for-completion helper yet (externalFolderStore has its own readDir-based tree walk).

## (e) $HOME boundary removal touch points

- `utils/isExternalPath.ts` — `isWithinHome` + its doc comment ("app-level choice, safety boundary")
- `services/externalFileProvider.ts` — `assertWithinHome` + calls at lines 55/66/74/93/106
- `store/externalFolderStore.ts` — guards at lines 122 (addFolder), 140-ish (re-verify init), 166 (verify)
- `store/editorIoService.ts:595-599` — outside-$HOME toast
- Tests mocking `isWithinHome`: `store/vaultStore.test.ts:37`, `store/externalFolderStore.test.ts:6`
- i18n: any toast string mentioning $HOME limit
- Note: Tauri fs scope is already `**` (vaults anywhere) — no capability config change needed.

## (f) Constraints / spec contracts

- `.trellis/spec/desktop/frontend/file-type-editors.md` — ALL open entry points (drag-drop / Open-With / picker / session restore) go through `openFile` WITHOUT viewMode override; unknown types fall back to text editor. New entry points must follow this.
- `.trellis/spec/desktop/frontend/i18n-guidelines.md` — any user-visible new text must go through i18n with ALL 6 locales (zh/en/ja/es/de/fr); namespaces incl. `shell` (command palette), `pet`.
- Known defect to fix in passing: `openFile` read failure currently `console.error` only (`editorIoService.ts:222-223`) — typed nonexistent path must not be a silent no-op (path mode has its own inline error, but the shared router should toast too).
- `.trellis/tasks/08-16-fix-external-file-open-cold-launch-not-shown/prd.md` — multi-channel open design (listen-then-drain, idempotent openFile).

## (g) Follow-up v3 touch points — 外部文件入侧栏 + 外部区块顶部固定

用户验收后追加需求(mockup 三方案中选了「顶部统一外部区块 + 文件行持久化直到手动移除」):

- `components/sidebar/FilesPanel.tsx`
  - `<ExternalFolderSection />` 目前渲染在滚动容器 `sb-body`(flex-1 overflow-y-auto)**末尾**——树长即被滚走,这是「不滚动可见」问题的根因
  - 布局调整:搜索块(`pt-3 px-2.5 pb-2 shrink-0`)与 `sb-body` 之间插入外部区块(shrink-0);mount 处 `useExternalFolderStore.getState().init()` 旁加 externalFileStore init
  - 根级 NewItemInput 目前在搜索块与 sb-body 之间,保持原位即可(瞬态输入,不冲突)
- `components/sidebar/ExternalFolderSection.tsx`
  - 重命名为 `ExternalSection.tsx`;引用仅 FilesPanel 一处
  - 现有可复用:file 行 active 匹配(`tabs.find(t => t.path === item.path)?.id === activeTabId`)、kind 'file' 右键菜单(open/copy name/copy path/reveal/import)、行样式 `ft-item ... active bg-accdim text-acc`
  - 区块 header 现为小号 t3 大写标签(`sidebar:filesPanel.externalFolders.title`)→ 换成图标 + `text-acc` 加粗 + 数量角标 + 折叠箭头
- `store/externalFolderStore.ts`(参照模板,新 externalFileStore 对称实现)
  - 持久化:`storageClient.set('externalFolders', string[])`,init 时 `exists()` 逐个校验、裁剪重存;**顺序 await**(vitest vi.mock 下并发动态导入可能拿到未 mock 实例)
  - 测试 seam:`__clearExternalFolderCache()`;测试文件 `store/externalFolderStore.test.ts`(mock 模式参照)
- `services/editorIoService.ts` `openExternalPaths`(约 626 行 file 分支)
  - `openFile(p, name)` 后挂 `useExternalFileStore.getState().addFile(p)`;name 提取内联实现(`Math.max(lastIndexOf('/'), lastIndexOf('\\'))+1`)抽为 `utils/leafName.ts` 共享,`externalFolderStore.lastName` 一并替换
- i18n `locales/<lc>/sidebar.json` ×6:`filesPanel.externalFolders` 子树 → `filesPanel.external`(title/folderCount/fileCount/removeFolder/removeFile;en/es/de/fr 计数键用 `_one`/`_other`)
- 组件测试基建参照 `components/pet/PetPathSearchResults.test.tsx`(jsdom + @testing-library/react)

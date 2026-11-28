# 拖拽导入触点事实(2026-11-28,主会话直读源码核实)

## useDragDrop(apps/desktop/src/components/sidebar/useDragDrop.ts)

- 挂在 FilesPanel:options = `{ selectedPaths, moveFiles, onSelectionClear }`;返回 `{ dragOverDir, suppressHover, handleItemMouseDown }`。**无测试文件**(需新建,可用 `document.dispatchEvent(new MouseEvent(...))` 驱动 mousemove/mouseup/blur)。
- `handleItemMouseDown(e, path)`:仅左键;`closest('.ft-actions, .ft-rename-input, .ft-act-btn, input, button')` 命中则忽略;`selectedPaths.has(path)` 则拖整组,否则单条。
- `mouseDragState = { startX, startY, paths, active, ghost, dropTarget }`(ref,非 state);激活阈值 5px;ghost 为 fixed div(样式内联:acc 背景、白字、basename 或 `sidebar:dragDrop.itemsCount`)。
- 落点检测(mousemove 内,`elementFromPoint`,ghost 先 `display:none` 遮挡规避):先 `closest('[data-dirpath]')` → `newTarget = dirpath`;否则 `closest('.sb-body')` → `newTarget = ''`(根);都不中 → `null`。
- ⚠ **陷阱(本次要修)**:ExternalSection 的行也带 `data-dirpath`,且检测未限定 `.sb-body` 命中——拖拽悬停外部区块行会误把外部绝对路径当目标(vault 拖拽移动现有怪癖:moveFiles 收到外部路径)。改为**先命中 `.sb-body`,再在其中找 `[data-dirpath]`**。
- mouseup:`wasActive && paths.length > 0 && dropTarget !== null` → 同步清 selection → `moveFiles(paths, dropTarget)`(`.then` 再 clear、`.catch(() => {})` 吞错);`suppressHover` 400ms 防树重排后悬停闪烁;`window blur` → cleanup 防 ghost 残留(webkit 吞 mouseup)。
- cleanup:ghost.remove、`mouseDragState = null`、`setDragOverDir(null)`。
- moveFiles/onSelectionClear 经 ref(`moveFilesRef.current = moveFiles` 每渲染刷新)避免 effect 依赖重建。

## importFlowStore(apps/desktop/src/store/importFlowStore.ts)

- `startImport(srcPaths)`:无 vault basePath → toast `editor:filePaste.openVaultFirst` 返回;`set({ pickerFileTree, pickerVisible: true })` → 等模块级 `pickerResolver`(App 渲 MoveDialog,`onPickerConfirm/onPickerCancel` resolve)→ `relDir === null` 即取消 → 循环:
  - `baseName = src.split(/[\\/]/).pop()`(双分隔符,Windows 反斜杠);
  - `statKind(src)`(`@tauri-apps/plugin-fs` stat → isDirectory?'dir':isFile?'file':null);
  - `kind==='dir'` → `choice='dir'`(无冲突 UI,`copyExternalDirToVault` 自动副本后缀);
  - 否则 `vault.externalFileExistsAt(relDir, baseName)`:不存在 → `'write'`;`applyToAll` → `batchChoice`;否则 `set({ conflictFile, conflictRemaining })` 等模块级 `conflictResolver`(PasteConflictDialog)→ `res.choice`;
  - `'skip'` → skipped++;`'overwrite'` → `overwriteExternalFileToVault(src, relDir)`;`'dir'` → `copyExternalDirToVault(src, relDir)`;其余 → `copyExternalFileToVault(src, relDir)`(重名自动副本);`catch` 记 console.error 继续;
  - `imported>0` → toast `editor:filePaste.imported`(count/where);仅 skipped → `allSkipped`。
- resolver 是**模块级闭包变量**(非响应式 state)——`startImportTo` 重构时保持该模式;共享循环抽成内部函数,`startImport = picker + 循环`,`startImportTo(srcPaths, targetDir)` 直接进循环(`targetDir` 即 relDir,`''` = 根)。
- 既有测试:`apps/desktop/src/store/importFlowStore.test.ts`。

## ExternalSection(apps/desktop/src/components/sidebar/ExternalSection.tsx)

- 渲染在 FilesPanel JSX 内(`<ExternalSection />` 目前无 props,包在 `shrink-0 max-h-[45%]` 容器、位于 `.sb-body` **之前**)——新增 `onExternalDragStart` prop 从 FilesPanel 接 `handleExternalMouseDown`。
- 行结构:文件夹根行 `data-dirpath={folder.path}`(展开/折叠 + × remove + 右键 kind='root');树内子行 `renderTree`(dir 行带 `data-dirpath`、file 行无);外部文件行 `visibleFiles.map`(paddingLeft 28px,无 data-dirpath,点击 `openFile`,× remove)。
- 右键菜单「导入到仓库」→ `useImportFlowStore.getState().startImport([menu.path])`(file 与 root 均有)——导入行为基准。
- `visibleFiles = files.filter(f => !folders.some(fo => isUnderFolder(f.path, fo.path)))`;`isUnderFolder` 分隔符无关。
- 既有测试:`ExternalSection.test.tsx`(8)。

## FilesPanel(apps/desktop/src/components/sidebar/FilesPanel.tsx)

- `useDragDrop({ selectedPaths, moveFiles: vaultMoveFiles, onSelectionClear })` 实例化处;`dragOverDir === item.path` → 文件夹行 `bg-accglow`;`dragOverDir === ''` → `.sb-body` 根高亮;`data-dragging` 属性控制悬停抑制。
- `handleItemMouseDown` 目前只接在 vault 树 `FileTreeItem` 的 `onMouseDown`。

## 其他

- `utils/leafName.ts`:分隔符无关 basename(拖拽 ghost 与 PRD 复用)。
- vitest:repo ROOT 运行 `npx vitest run --project desktop <file>`;store init 顺序 await 陷阱(vi.mock + 并发动态导入)。
- `useOsFileDragDrop`(hooks/):OS 拖放窗口级行为,**本任务不动**(drop → openExternalPaths 打开/登记)。

# 拖拽外部文件/文件夹导入到 vault 文件夹

## Goal

Files 面板「外部」区块(11-28-open-external-path v3 落地)的条目目前只能点击打开,或右键「导入到仓库」——后者还要经过选目录弹窗。本任务让外部条目支持应用内鼠标拖拽:拖到 vault 树的文件夹行(或树根空白区)上松手,直接导入到该目录。落点即目标,省去选目录弹窗,与 vault 内部条目的拖拽移动手感一致。

## What I already know

- **意图已确认**(用户 2026-11-28):「拖拽外部文件/文件夹可以导入到内部文件夹中」= 拖「外部」区块行 → vault 内部文件夹触发导入;不是 OS 拖放落点导入,也不是测试观察。
- 现有拖拽体系:`components/sidebar/useDragDrop.ts` 是鼠标式拖拽(ghost 浮签 + `elementFromPoint` 落点检测 + `dragOverDir` 高亮),当前只服务 vault 树内条目的移动(`moveFiles`)。挂在 FilesPanel;`ExternalSection` 渲染在 FilesPanel JSX 内(可 prop 传拖拽 handler)。
- 落点检测现状:先 `closest('[data-dirpath]')` → 目标文件夹,再 fallback `closest('.sb-body')` → 根(`''`)。**注意**:ExternalSection 的行也带 `data-dirpath`,且检测未限定 `.sb-body` 内——悬停/落在外部区块行上会误匹配(vault 拖拽移动今天就有这个潜在怪癖:外部路径作为 moveFiles 目标)。
- 导入流程:`store/importFlowStore.ts` `startImport(srcPaths)` = 选目录(MoveDialog)→ `statKind` 路由 file/dir → 冲突(PasteConflictDialog + applyToAll;目录自动副本后缀)→ `copyExternalFileToVault` / `overwriteExternalFileToVault` / `copyExternalDirToVault` → toast。冲突与 toast 逻辑可完整复用,只需跳过选目录一步。
- 可拖条目均为绝对路径:外部文件行(externalFileStore MRU)、外部文件夹根行、外部文件夹树内子行(VaultEntry)。
- vault 拖拽移动既有语义:文件夹行/文件行可拖、折叠中的文件夹可作为目标、树根空白区 = 移到根。导入拖拽与之对齐。
- 外部区块行无选择态(无多选)→ 单条目拖拽。

## Requirements

- **R1 拖拽源**:外部区块所有条目行可拖——外部文件行、外部文件夹根行、外部文件夹树内子文件夹/子文件行。
- **R2 落点**:仅 vault 树内有效——文件夹行(位于 `.sb-body` 内的 `[data-dirpath]`)导入该文件夹;树根空白区(`.sb-body` 内且无 dirpath 命中)导入到根;落到外部区块自身/面板其他区域/窗口外 = 取消,不响应。
- **R3 导入动作**:`importFlowStore` 新增 `startImportTo(srcPaths, targetDir)`(`targetDir` 为 vault 相对路径,`''` = 根):复用 statKind 路由、冲突处理、copy 系列与 toast,仅跳过选目录弹窗;`startImport` 重构为「picker + 共享内部循环」。
- **R4 拖拽机制**:`useDragDrop` 扩展外部拖拽(`handleExternalMouseDown`):同一 ghost/落点检测/dragOverDir 高亮;mouseup 按拖拽来源分发——vault 条目 → `moveFiles`,外部条目 → `startImportTo`。落点检测改为先命中 `.sb-body` 再在其中找 `[data-dirpath]`(同时修复 vault 拖拽悬停外部行的误匹配)。
- **R5 视觉**:ghost 显示条目 basename(`leafName`);目标文件夹行高亮复用现有 `dragOverDir` 样式;不新增 loading 态(与右键导入一致,toast 收尾)。
- **R6 导入后不自动 reveal/展开**(与右键导入一致;toast 已报告落点)。
- **R7 视觉隔离**(用户确认,方案 B · 背景色分区):外部区块与 vault 树之间加明确隔离——ExternalSection 根节点整体呈 `bg-surf` 浅色带 + 上下 `border-brd` 发丝线,底部留少量呼吸空间使末行不贴线;sticky 头背景同步改为 `bg-surf` 免滚动透出;色带随区块整体消失(无外部条目时不渲染任何分隔痕迹);i18n 零新增。

## Acceptance Criteria

- [ ] 拖外部文件行到 vault 文件夹行 → `copyExternalFileToVault` 到该目录,toast 报告
- [ ] 拖外部文件行到树根空白区 → 导入到 vault 根
- [ ] 拖外部文件夹根行/子文件夹行 → `copyExternalDirToVault` 整树导入,重名自动副本后缀
- [ ] 拖外部文件夹树内子文件行 → 按单文件导入
- [ ] 目标目录存在同名文件 → PasteConflictDialog(覆盖/重命名/跳过 + applyToAll),行为与右键导入一致
- [ ] 拖到外部区块自身/面板其他区域松手 → 无操作,ghost 消失,无残留高亮
- [ ] vault 内部条目拖拽移动行为不回归(含悬停外部区块行时不再误设外部路径为目标)
- [ ] 拖拽中 vault 文件夹行高亮与移动拖拽一致;外部区块行不高亮、不响应
- [ ] i18n:复用现有 toast/冲突文案,预计无新增键;如确需新增则 6 locale(zh/en/ja/es/de/fr)同步
- [ ] 测试:`importFlowStore.test` startImportTo(跳过 picker、冲突路由、目录路由、失败路径);`useDragDrop` 外部拖拽(来源分发、落点限定 sb-body、取消路径);ExternalSection 行拖拽源接线
- [ ] R7:外部区块呈浅色带(bg-surf)+ 上下发丝线,与 vault 树明确分区;无外部条目时无任何分隔痕迹;暗色主题自动映射;区块内部滚动时 sticky 头背景与色带一致
- [ ] 全绿:`npx vitest run --project desktop <files>`(repo ROOT 运行)

## Definition of Done

- 测试新增/更新且全绿(除已知无关失败 `aiConfigStore.test.ts`)
- 类型人工核验(不跑整项目构建)
- spec 更新:`file-type-editors.md`「Sidebar external section contract」追加拖拽导入契约(落点限定、分发规则、startImportTo 契约)

## Technical Approach

实现顺序:
1. `importFlowStore` 重构:抽出共享导入循环,`startImport` = picker + 循环,新增 `startImportTo(srcPaths, targetDir)` 直接进循环。
2. `useDragDrop` 扩展:options 增加 `importToDir`;mouseDragState 增加 `origin: 'vault' | 'external'` 与单路径;落点检测改为 sb-body 限定;mouseup 分发。
3. `ExternalSection` 接拖拽源:FilesPanel 传 `onExternalDragStart` prop,行 `onMouseDown` 接线(文件行/根行/子行)。
4. 测试 + spec 更新。

## Decision (ADR-lite)

**Context**: 外部条目导入已有右键入口但需弹窗选目录;用户要求拖拽直达落点。
**Decision**: 复用单一鼠标拖拽体系(`useDragDrop`)新增「外部导入」来源分发,导入走 `importFlowStore.startImportTo`(共享冲突/复制循环,仅跳过 picker)。不引入 HTML5 DnD;不做 OS 拖放落点区分。
**Consequences**: 一套拖拽视觉与手感,同时修复 vault 拖拽悬停外部行的误匹配;OS 拖放(Finder→窗口)维持"任何位置 = 打开/登记"的既有行为(落点命中测试可作后续独立任务);外部条目无多选拖拽。

## Out of Scope

- OS 级拖放(Finder/资源管理器 → 窗口)按落点导入(维持现状:任何位置 = 打开/登记)
- 外部条目多选拖拽(外部区块无选择态)
- 拖到"当前编辑器所在目录"等其他导入目标
- 导入后自动 reveal/展开
- 反向操作(拖 vault 条目导出到外部路径)

## Technical Notes

- 关键文件:`components/sidebar/useDragDrop.ts`、`components/sidebar/ExternalSection.tsx`、`components/sidebar/FilesPanel.tsx`、`store/importFlowStore.ts`、`store/vaultStore.ts`(copy 系列)、`utils/leafName.ts`
- vitest 陷阱:store init 内顺序 await(vi.mock + 并发动态导入会拿到未 mock 实例);测试必须从 repo ROOT 运行 `npx vitest run --project desktop <file>`
- 相关 spec 契约:`.trellis/spec/desktop/frontend/file-type-editors.md`「Sidebar external section contract」
- 前置研究:`.trellis/tasks/archive/2026-11/11-28-open-external-path/research/codebase-scout.md`(§g 外部区块触点)

# 桌宠面板新增「已固定」扩展分区（uTools 式）

## Goal

给 `pet-panel` 紧凑态加一个 uTools 式的「已固定」分区：把常用扩展钉住，长期占位，不再依赖 MRU 排序。固定入口 = 磁贴悬停时右上角浮出的图钉。

## What I already know (from repo)

- 紧凑态当前结构（`PetPanelCompactBody`）：搜索行 → 「最近使用」分区头 + 7 列磁贴网格（一行）→ 底部提示 + 「AI 对话」。高度 `PET_PANEL_COMPACT_HEIGHT = 256`，内容贴合、网格 `min-height: 72px`。
- 磁贴数据：`petPanelRecents.ts` 把 `petStore.recentExtensionIds` + `extensionStore.rows` 解析成 `ToolTile[]`（上限 7），并提供 `moveTileSelection()` 行主序方向键运算。
- `petStore` 已有 MRU 范例：`recentExtensionIds` + `recordRecentExtension()`（去重、move-to-front、`RECENT_EXTENSIONS_MAX` 封顶、`persist()`），并在 `PERSIST_KEYS_PET` + `hydrate()` 里做类型防御（`Array.isArray` + `filter(string)` + 去重）。
- **硬约束**：磁贴当前是 `<button>`（`PetPanelToolTile.tsx`）。HTML 不允许按钮嵌套按钮 → 图钉不能作为磁贴的子按钮，必须是磁贴的**兄弟**节点（外面套一个 `position: relative` 的包装层）。
- 键盘：方向键目前按 7 列在一行内移动；Enter 打开选中项。已有一道守卫——焦点在面板内 `<button>` 上时 Enter 不劫持（不能被图钉按钮破坏）。
- 窗口高度是常量（`PET_PANEL_COMPACT_HEIGHT`），两种状态共用 `min-height` 以避免「空/有内容」之间跳高。

## Requirements

### R1 数据模型（可固定）

- `petStore` 新增持久化字段 `pinnedExtensionIds: string[]`（固定顺序 = 用户添加顺序，最新在后），加入 `PERSIST_KEYS_PET`。
- 新增 setter `togglePinnedExtension(id: string)`：已固定则移除，未固定则追加；空字符串 no-op；封顶 `PINNED_EXTENSIONS_MAX = 7`（一行容量），已达上限时**固定新增是 no-op**（取消固定永远允许）。`persist()` 后置。
- `hydrate()` 里做和 `recentExtensionIds` 同级的防御：非数组 → `[]`；过滤非字符串、trim、去重、截断到 7。
- 已卸载 / 被禁用 / 未知 id 在渲染时过滤掉（沿用 `petPanelRecents` 对 recent 的处理），但**不从存储里删除**（重装后自动回到原位）。

### R2 分区与布局

- 紧凑态结构变为：搜索行 → 「最近使用」分区头 + 网格行 → 「已固定」分区头 + 网格行 → 底部提示。
- 两个分区都是 7 列、与「最近使用」同样的磁贴尺寸与间距。
- `已固定` 为空时**分区仍然显示**，网格区内给一行提示：`悬停图标可把扩展固定到这里`（同时承担可发现性教学作用）。两个分区的网格统一 `min-height`，所以空/有内容不跳高。
- 紧凑高度按实测内容重设（约 +109：多一个分区头 + 一行磁贴），并同步 `tauri.conf.json` 的 `pet-panel.minHeight`；网格/磁贴尺寸不变。

### R3 图钉交互

- 图钉是磁贴的**兄弟** `<button>`，包在 `position: relative` 的 `.pet-panel-tile-wrap` 里，绝对定位在磁贴右上角（12px 图标，命中区 ≥ 20px）。
- 默认 `opacity: 0`；磁贴悬停（`.pet-panel-tile-wrap:hover`）或内部聚焦（`:focus-within`）时 120ms 浮出；**已固定时始终可见并填实**（accent 色）。
- 点击图钉：`stopPropagation()` + `togglePinnedExtension(id)`，**不得打开扩展**。
- 已达 7 个上限时，未固定磁贴的图钉隐藏（或以禁用态显示 + `title` 说明「已固定 7 个，先取消一个」）——二选一，选实现更简单且不误导的那一种，并在注释里写明理由。
- `已固定` 区里的图钉点击 = 取消固定（该磁贴从该区消失）。

### R4 键盘（两行）

- 选中模型从「一维下标」升级为按行组织：`rows = [最近使用行, 已固定行]`（空行不参与导航）。
- `←/→` 在当前行内移动并夹紧；`↑/↓` 切换行（列号夹紧到新行的长度）。
- `↵` 打开选中磁贴；焦点落在图钉按钮上时 `↵` 只切换固定（既有守卫已覆盖 `<button>`，确认不回归）。
- 面板每次打开 / 查询清空时选中复位到第一行第一列；行内磁贴数量变化时下标夹紧（沿用现有夹紧逻辑）。
- 查询非空时方向键仍归结果列表（不变）。

### R5 i18n

新增 6 语言 key：`已固定`、`悬停图标可固定…`、`固定`/`取消固定`（图钉 title/aria-label）、上限提示（若采用禁用态方案）。

## Acceptance Criteria

- [ ] 悬停任意磁贴，右上角浮出图钉；点击后该扩展出现在「已固定」区，图钉变实
- [ ] 再点图钉 → 从「已固定」移除，图钉恢复未固定态
- [ ] 点击图钉不会打开扩展（事件不冒泡到磁贴）
- [ ] 「已固定」为空时显示提示文案，分区头不消失；空/有内容两种状态窗口高度一致，无跳高
- [ ] 固定 7 个后不能再固定第 8 个（入口隐藏或禁用并可解释），取消固定始终可用
- [ ] 已卸载/禁用的固定项不出现在网格里；重新启用后回到原位
- [ ] 方向键在两行之间上下切换、行内左右移动；Enter 打开；图钉上按 Enter 只切固定
- [ ] 重启应用后固定列表仍在（持久化 + hydrate 防御）
- [ ] 深色主题下图钉、分区头、提示文案正常；`prefers-reduced-motion` 不引入新动画
- [ ] `PetPanelApp.test.tsx` / `petPosition.test.ts` / `petStore` 相关用例通过

## Definition of Done

- 单测：`togglePinnedExtension`（追加/移除/上限/去重/空 id）、hydrate 防御（脏数据 → 干净数组）、分区渲染（空提示 / 有项 / 过滤已禁用）、图钉点击不打开工具、两行键盘导航、紧凑高度常量。
- 不做整仓 build；无新增依赖、无新增 Rust 命令、无新增 capability。
- 决策记录在 Decision。

## Technical Approach

- `store/petStore.ts`：`pinnedExtensionIds` + `togglePinnedExtension` + `PERSIST_KEYS_PET` + hydrate 防御，完全照 `recentExtensionIds` 的既有写法。
- `components/pet/petPanelRecents.ts`：把「解析 recent 为 tiles」抽成通用的 `resolveToolTiles(ids, rows)`，再暴露 `resolvePinnedTiles()`；`moveTileSelection` 升级为按 `rows` 的二维移动（或新增 `moveTileGridSelection(rows, sel, key)` 并替换调用点）。
- `components/pet/PetPanelCompactBody.tsx`：渲染两个分区（头 + 网格 / 空提示），tile 外面加 wrap 层。
- `components/pet/PetPanelToolTile.tsx`：加 `pinned` / `onTogglePin` / `showPin` props，图钉按钮作为兄弟节点渲染在 wrap 里。
- `components/pet/pet.css`：`.pet-panel-tile-wrap`、`.pet-panel-tile-pin`（悬停/聚焦/已固定三态）、第二分区间距。
- `components/pet/petPosition.ts` + `tauri.conf.json`：实测后重设紧凑高度与 `minHeight`。

## Decision (ADR-lite)

**Context**：用户要 uTools 的「已固定」，此前该分区被显式列为 out-of-scope。

**Decision**：
1. 固定入口 = **磁贴悬停图钉**（用户选择），不做右键菜单、不在设置页加入口。
2. 「已固定」为空时**分区常显 + 提示文案**，靠共享 `min-height` 保证空/有内容不跳高。
3. 固定上限 7（一行），超限的固定操作 no-op；取消固定不受限。**已达上限时未固定磁贴的图钉直接隐藏**（而非禁用态）：可见但点不动的按钮需要 title 才能解释自己，隐藏更简单也不误导——隐藏时机正好是「悬停图标可把扩展固定到这里」这条提示失去意义的时刻。已固定的磁贴仍保留图钉（它就是取消固定的入口，永远可用）。
4. 图钉必须是磁贴的兄弟节点（按钮不能嵌套按钮）。
5. 键盘导航升级为两行模型，行内左右、行间上下。

**Consequences**：
- 面板高度再增一行（约 +109），需重新实测并同步 `minHeight`。
- `已固定` 上限 7 是布局约束的直接结果；要支持更多就得允许多行 → 高度会变成内容相关，暂不做。
- 磁贴 DOM 结构多一层 wrap，`.pet-panel-tile-grid` 的直接子元素从 tile 变成 wrap（选择器、测试里的 `querySelector` 需要相应调整）。

## Out of Scope

- 「全部扩展」列表里的固定入口（只从磁贴悬停固定）
- 固定项拖拽排序
- 「已固定」多行 / 分页
- 右键菜单

## Technical Notes

- 关键文件：`store/petStore.ts`、`components/pet/petPanelRecents.ts`、`components/pet/PetPanelCompactBody.tsx`、`components/pet/PetPanelToolTile.tsx`、`components/pet/pet.css`、`components/pet/petPosition.ts`、`apps/desktop/src-tauri/tauri.conf.json`
- MRU 范例：`petStore.ts` 的 `recordRecentExtension` / hydrate 段（531-545）
- 现有 Enter 守卫：`PetPanelApp.tsx` 的方向键/Enter handler（`target.closest('button')`）

---

## R6 用户反馈打磨轮（2026-12-11，同批 4 项）

用户在「已固定」落地后按 uTools 截图提出 4 条，全部为视觉/精简，不新增能力：

1. **搜索框字号太大** → `.pet-panel-search-input` 字号 17px → **15px**（占位符同步）。行高/输入框 38px 高度不变，面板高度不变。
2. **右侧「/ 路径」胶囊很突兀** → 删除该提示胶囊及其 CSS；清理随之失去引用的 i18n key `pet:search.pathHint`（6 语言同步，parity 测试必须通过）。路径模式本身不变（仍靠输入 `/` 触发）。
3. **已固定的图钉只在 hover 时显示** → 取消「已固定时图钉常显」的规则：已固定磁贴的图钉也回到默认 `opacity: 0`，与未固定磁贴一致（悬停 / `:focus-within` 时浮出）。图钉仍以 accent 色标示「当前已固定」状态（悬停时才能看到，这是用户明确要求）。
   - 注意：这意味着「7 个上限时隐藏未固定图钉」的规则要重新核对 —— 悬停时若已满，未固定磁贴不显示图钉（保持现状语义即可）。
4. **删除右上角三个窗口图标**（置顶 / 全屏 / 关闭）→ 标题栏只保留 24px 透明拖拽条 + 聊天展开时的「收起」按钮。
   - 关闭路径：Esc / 失焦自动隐藏 / 快捷键 toggle（**不再有 × 按钮**）。
   - 随之失能：窗口「置顶（钉住不自动关）」与「全屏/最大化」两个能力，按用户要求一并移除。
   - **必须清干净死代码**：`isPinned` / `isPinnedRef` / `togglePin`、`isMaximized` / `isMaximizedRef` / `toggleFullscreen`、persist poll 里 `isMaximizedRef` 的跳过逻辑（无最大化入口后无意义，注释说明原因）、以及 `Pin/PinOff/Square/Copy/X` 等不再使用的 import。**保留** `PanelTopClose`（聊天收起）。
   - 拖拽区域必须仍然可用（标题栏 `onPointerDown` → `startDragging`）。
   - 面板高度不变（标题栏 24px 保留）。

### 验收

- [ ] 搜索框字号明显变小；没有「/ 路径」胶囊；输入 `/` 仍进入扩展浏览
- [ ] 已固定磁贴的图钉也只在悬停时出现
- [ ] 右上角没有窗口控件；面板仍可用鼠标从顶部拖拽；Esc / 点外部 / 快捷键仍能关闭
- [ ] 没有任何残留的 pin/maximize 状态或未使用 import（grep 验证）
- [ ] `PetPanelApp.test.tsx` 相关断言（控件数量、pin 可见性、maximize）已更新并通过
- [ ] `PET_PANEL_COMPACT_HEIGHT` 不变（360），`tauri.conf.json` 不动

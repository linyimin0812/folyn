# 桌宠弹窗居中显示（快捷键触发不再跟随鼠标）

## Goal

全局快捷键呼出桌宠面板时，面板目前按「鼠标位置 +12pt」摆放（PRD 09-21-pet-panel-cursor 引入的行为）。用户希望改为**居中显示，不再跟随鼠标**。

点击桌宠图标那条路径保持现状（贴着桌宠图标弹出），只改快捷键路径。

## What I already know (from repo)

- 两条打开路径都在 `components/pet/petPanelWindow.ts`：
  - `openOrTogglePetPanel()` —— 桌宠点击，位置由 `computePanelPosition` 按桌宠四角定位（**不改**）
  - `openPetPanelAtCursor()` —— 全局快捷键（`pet://shortcut-toggle` → `PetApp.tsx`），位置由 `computeCursorPanelPosition(cursor, workArea, size)` 算出（**本次改**）
- `computeCursorPanelPosition`（`petPosition.ts`）：`cursor + 12pt`，再按 work area 钳制
- `getPetCursorContext()`（`petCursor.ts`）返回 `{ cursor, workArea }`：负责把物理坐标换算成逻辑坐标，并用 `monitorFromPoint` 找到**鼠标所在显示器**的 workArea（macOS 需先按主屏 scale 归一化），混合 DPI / 负坐标场景已有测试覆盖
- 面板尺寸：紧凑态 440×170（`PET_PANEL_COMPACT_HEIGHT`），展开态为保存的聊天尺寸
- `applyPanelFrame(position, size)` 负责 set_position → set_size → show → 再断言一次 → 聚焦 → 发 `pet://panel-fade-in`

## Requirements

### R1 快捷键路径改为居中

- `computeCursorPanelPosition(cursor, workArea, panelSize)` 替换为 `computeCenteredPanelPosition(workArea, panelSize)`：
  `x = workArea.x + (workArea.width - panelSize.width) / 2`，`y` 同理，四舍五入。
- 面板比 work area 还大时（退化场景）clamp 到 workArea 左上角，不出屏。

### R2 屏幕选择 = 鼠标所在显示器

- 仍然用 `getPetCursorContext()` 来**确定是哪块屏**（以及该屏的 workArea 与 scale），但鼠标坐标本身不再参与定位。
- 单屏时等价于「屏幕正中」；多屏时面板出现在用户当前正在看的那块屏，不会跳到别的显示器。

### R3 改名与调用点

- `openPetPanelAtCursor` → `openPetPanelCentered`（行为变了，名字不能再说 "AtCursor"）。
- `PetApp.tsx` 的快捷键监听改调新名字；相关注释同步。
- `petCursor.ts` 中把 `getPetCursorContext` 的用途说明从「定位」改为「确定显示器」。

### R4 点击桌宠路径不变

- `openOrTogglePetPanel` 仍按桌宠四角 + `clampPanelPosition` 定位，本次不动。

## Acceptance Criteria

- [ ] 快捷键呼出面板 → 面板出现在鼠标所在屏幕的正中（紧凑态 440×170 居中）
- [ ] 面板展开成聊天后再用快捷键关闭/重开 → 仍按居中定位
- [ ] 多显示器：鼠标在副屏 → 面板在副屏正中；鼠标坐标不再影响面板相对位置
- [ ] 负坐标显示器（屏幕在主屏左/上方）也能居中，不出现半截出屏
- [ ] 点击桌宠图标 → 仍然贴着桌宠弹出（行为未变）
- [ ] `petPosition.test.ts` 覆盖居中定位；lint / 相关测试通过

## Definition of Done

- `computeCenteredPanelPosition` 单测覆盖：常规居中、负坐标显示器、多显示器、面板大于 work area 的退化钳制
- 不做整仓 build（按仓库规则）
- 无新增依赖、无新增 Rust 命令、无新增 capability

## Technical Approach

- `petPosition.ts`：删掉 `computeCursorPanelPosition`（不留兼容壳），新增 `computeCenteredPanelPosition`。
- `petPanelWindow.ts`：`openPetPanelAtCursor` → `openPetPanelCentered`，内部仍调 `getPetCursorContext()` 取 workArea/scale，位置改用 `computeCenteredPanelPosition`。
- `PetApp.tsx`：import + 调用点 + 注释。
- `petPosition.test.ts`：把 `computeCursorPanelPosition` 的 describe 块改写为居中版本（保留原有的负坐标 / 混合 DPI 场景价值）。
- 其它引用（`PetPanelApp.tsx`、`PetPanelApp.test.tsx` 的注释）同步改名。

## Out of Scope

- 点击桌宠路径的定位
- 面板尺寸 / 紧凑态逻辑
- 快捷键本身的注册与冲突处理

## Technical Notes

- 单位契约沿用现有约定：workArea 与 panelSize 均为 LOGICAL points；`applyPanelFrame` 在 macOS 传 Logical，其它平台乘 scale 转 Physical。
- 反转的旧决策：`09-21-pet-panel-cursor`（快捷键触发桌宠弹窗时定位到鼠标）。spec `tauri-window-patterns.md` 的 "Shortcut panel placement" 段落需要一并改写，否则会和新行为矛盾。

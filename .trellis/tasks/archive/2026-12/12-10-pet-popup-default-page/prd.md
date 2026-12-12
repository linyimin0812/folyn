# 桌宠弹窗样式优化：不默认显示 chat 聊天页

## Goal

桌宠点击后弹出的 `pet-panel` 目前打开就是一个 440×620 的嵌入聊天窗（`<AiPanel embedded />`）。用户希望它**默认不显示聊天**，而是一个轻量的 Spotlight 式启动器（搜索 + 最近使用 + 一行「AI 对话」入口），点「AI 对话」时同一窗口原地展开成聊天。同时做一轮整体视觉升级（材质 / 圆角 / 阴影），让它读起来像浮在桌面上的材质表面，而不是「带标题栏的小窗口」。

## Requirements

### R1 默认紧凑态（取代默认聊天页）

- 面板打开时是**紧凑态**：高度 `PET_PANEL_COMPACT_HEIGHT`（约 170px），宽度沿用保存的用户宽度（默认 440）。
- 紧凑态 body 从上到下：
  1. 「最近使用」扩展 chips 行 —— **常显**（不再受 focus gating 约束；它现在是默认内容，不是辅助行），上方加一个 11px 小标签「最近使用」。
  2. 最近使用为空时（首次使用 / 全部卸载）退化为一行提示文案：`输入以搜索文件、命令、扩展；/ 进入路径模式`。
  3. 底部一行 `💬 AI 对话` 按钮（footer），点击 → R2 展开。
- 搜索框在紧凑态保持现状位置（titlebar 下方），输入即切换到搜索结果（行为不变）。
- 每次打开面板都回到紧凑态（见 R4）。

### R2 聊天在面板内按需展开

- 点 footer 的 `💬 AI 对话` → 窗口高度展开到保存的聊天尺寸（默认 620），body 换成 `<AiPanel embedded />`。
- 展开态下，收起入口是 **titlebar 里新增的一个「收起」按钮**（`PanelTopClose` 图标，仅展开态渲染，排在 pin 前面）。不新增额外的行，聊天内容不因切换多出一根横条。
- 收起 → 高度回到 `PET_PANEL_COMPACT_HEIGHT`，body 回到紧凑态；聊天会话状态保留（AiPanel 卸载后重新挂载由现有 store 恢复，不做额外处理）。
- 展开 / 收起时**位置保持不动，只做 work-area 内的高度钳制**：读取当前 outer position，用新尺寸跑 `clampPanelPosition`，溢出底部时上移，不让面板跑出屏幕。不从桌宠位置重算（用户可能已经把面板拖到别处，重算会跳回去）。

### R3 搜索 / 路径模式优先级不变

body 渲染优先级：`pathMode` → `PetPathSearchResults`；`query` 非空 → `PetPanelSearchResults`；否则 → 紧凑态 body（R1）或展开态 `<AiPanel embedded />`（R2）。

- 从展开态输入搜索词 → 显示结果（高度保持展开态高度，回退再回到聊天，不塌回紧凑）。
- 清空搜索词 → 回到进入搜索前的模式（紧凑 / 展开）。

### R4 每次打开回到紧凑态

- `pet://panel-fade-in` 处理里除了现有 `setSearchQuery('')`，还要把展开状态复位为 `false`，并由打开路径把窗口高度设为紧凑高度。
- 展开态**不持久化**：`petPanelWidth/Height` 仍然只保存用户的聊天态尺寸，不因紧凑态被污染。

### R5 尺寸持久化的正确性

- 800ms 尺寸轮询（`PetPanelApp` 的 persist poll）**在紧凑态只持久化宽度，跳过高度**；仅在展开态持久化高度。否则紧凑高度会被写进 `petPanelHeight`，下次展开只到 170。
- 展开 / 收起的程序化 `pet_panel_set_size` 期间用 ref 屏蔽轮询写入（同 `isMaximizedRef` 的处理方式）。
- `tauri.conf.json` 的 `pet-panel.minHeight` 从 360 降到 160（否则窗口无法缩到紧凑高度）。
- `PET_PANEL_SIZE_VERSION` 不变（聊天态默认尺寸仍 440×620，不需要迁移）。

### R6 打开路径（`petPanelWindow.ts`）

- `resolveAndPersistPanelSize()` 继续返回**聊天态**尺寸（持久化语义不变）。
- 新增 `resolvePanelOpenFrame()`：返回 `{ width: savedWidth, height: PET_PANEL_COMPACT_HEIGHT }`，两个打开路径（桌宠点击 `openOrTogglePetPanel`、快捷键 `openPetPanelAtCursor`）都用它算位置 + `applyPanelFrame`。
- 位置按紧凑高度计算（面板贴着桌宠、尺寸小），展开时再按 R2 钳制。

### R7 键盘

- `Esc` 优先级：查询非空 → 清空查询；否则展开态 → 收起；否则 → 隐藏面板。
- 快捷键召唤（`openPetPanelAtCursor`）已经会在 fade-in 后聚焦搜索框，紧凑态下这个行为正好是主路径，不需要改。

### R8 视觉打磨（限材质 / 圆角 / 阴影）
只做这三项，不动标题栏结构、不动最近使用行结构、不换动画曲线：

- `.pet-panel-root`：圆角 10px → 14px；加一层柔和的浮起阴影（`shadow: true` 已由窗口开启，CSS 侧只做内部收边，不叠加第二层大阴影造成脏边）。
- 表面层次按 Apple materials 规则：titlebar / 搜索区用比 body 略浅或略深的一层 `--panel` 变体，二者之间去掉硬 1px 分割线，改为极弱的分隔（细微色差 + 1px 半透明描边）；搜索输入框保持现有 `--surf` 填充与 focus 环。
- 高光边：面板顶部 1px `rgba(255,255,255,.5)` 内高光（浅色主题下模拟光打在材质上），深色主题下改成 `rgba(255,255,255,.06)`。
- 紧凑态 footer 行与 body 用同一层背景，不加分割线，只用间距区分。
- 必须支持 `prefers-reduced-transparency` / `prefers-contrast` 降级：提高不透明度、去掉模糊/半透明描边（本面板没有 backdrop-filter，只需处理半透明描边与背景不透明度）。
- 深色主题覆盖依赖 `<html data-theme="dark">`，而 `PetPanelApp` 之前**从未同步过 theme**（其他 pet 窗口都有 `useTheme()`）—— 不补的话深色覆盖是死代码、深色用户看到浅色面板。所以本次一并补上 `useTheme()`。

### R9 聊天跳转（通知气泡 → 聊天）必须落在聊天上

实施中发现：`petHostRouter.routePetBubbleAction` 的 `chat` 分支直接 `invoke('pet_panel_show')`。这条路径（a）不发射 `pet://panel-fade-in`，面板会停在 CSS `opacity: 0` 的 show-gate 上（等于不可见窗口，改动前就存在的缺陷）；（b）R4 让每次 show 都复位到紧凑态，跳转就会落在启动器而不是通知指向的聊天。

- 新增 `showPetPanelForChat()`（`petPanelWindow.ts`）：不可见时才 `pet_panel_show` + `emit('pet://panel-fade-in')`（面板已可见则跳过，避免「塌回紧凑再展开」的一帧闪烁），然后 `emit('pet://panel-expand-chat')`。
- `PetPanelApp` 监听 `pet://panel-expand-chat` → `setChatExpanded(true)`。
- `petHostRouter` 的 `chat` 分支改调该 helper。

> 注：`petHostRouter.ts` / `petHostRouter.test.ts` 同时带着另一条在途任务（`12-09-pet-search-external-files`）的未提交改动（`extension-page` 分支）。本次只新增 1 个 import + 改写 `chat` case + 扩写已有 `chat` 用例的断言，未触碰对方 hunk。

## Acceptance Criteria

- [ ] 点桌宠打开面板，**不渲染** AiPanel；面板高度是紧凑高度，显示最近使用 chips + 「AI 对话」行
- [ ] 点「AI 对话」→ 面板高度展开到保存的聊天尺寸，渲染聊天；titlebar 出现「收起」按钮
- [ ] 点「收起」/ Esc（查询为空时）→ 回到紧凑态
- [ ] 展开态输入搜索词看到结果，清空后回到聊天（不塌回紧凑）
- [ ] 关闭再打开面板 → 永远回到紧凑态
- [ ] 聊天态把面板拖大后收起再展开 → 恢复到用户拉过的聊天尺寸（紧凑态没有污染 `petPanelHeight`）
- [ ] 展开如果会让面板溢出屏幕底部 → 面板上移贴住 work area 底边
- [ ] `Esc` 三档优先级符合 R7
- [ ] 最近使用为空时紧凑态显示提示文案，不是空白
- [ ] 通知气泡的 chat 跳转落在聊天（且面板可见，不是 opacity 0）
- [ ] 面板已可见时再收到 chat 跳转不出现「塌回紧凑再展开」的闪烁
- [ ] 圆角 / 表面分层 / 高光边生效，浅色与深色主题都正常
- [ ] lint / typecheck / `PetPanelApp.test.tsx` `petPosition.test.ts` 等相关测试通过

## Definition of Done

- 相关 Vitest 用例更新并通过（新增：默认紧凑态不渲染 AiPanel、展开/收起、打开复位紧凑、轮询不污染高度、Esc 优先级）
- 不做整仓 build（按仓库规则）；改动文件的类型/导入人工核对
- 无新增依赖
- PRD 决策记录在下方 Decision 段

## Technical Approach

- **状态**：`PetPanelApp` 新增 `isChatExpanded`（`useState` + ref 镜像，供 mount-once 监听器读取，模式同 `isPinnedRef`）。
- **尺寸来源单一**：`petPosition.ts` 新增 `PET_PANEL_COMPACT_HEIGHT = 170`；`petPanelWindow.ts` 新增 `resolvePanelOpenFrame()`；展开尺寸继续走 `resolveAndPersistPanelSize()`。
- **窗口变更命令**：沿用现成的 `pet_panel_set_size` / `pet_panel_get_position` / `pet_panel_set_position`（自定义 invoke，绕 ACL），不需要新增 Rust 命令、不需要新增 capability。
- **位置钳制**：复用 `clampPanelPosition(saved, workArea, size)`，展开前 `pet_panel_get_position` 读物理位置 → 除以 `scaleFactor` → 钳制 → 乘回 → `pet_panel_set_position`。单位边界完全沿用 `PetPanelApp` 里已有注释约定。
- **展开/收起封装**：抽一个 `setChatExpanded(next)` 回调，内部统一处理 set_size + 位置钳制 + ref 屏蔽轮询，避免两条路径漂移。
- **渲染**：body 三态判断加一层 `isChatExpanded`；紧凑态 body 抽成局部组件 `PetPanelCompactBody`（最近使用 + 提示 + footer 按钮），放在 `components/pet/`。
- **主题同步**：`PetPanelApp` 调 `useTheme()`（R8 的深色覆盖前置条件）。
- **样式**：`pet.css` 中 `.pet-panel-*` 段落按 R8 调整；新增 `.pet-panel-compact` / `.pet-panel-chat-toggle` 类。

## Decision (ADR-lite)

**Context**：面板打开即聊天，与它已经演化为「搜索启动器」的实际用途不匹配（翻译、Inbox 都已移出面板）。

**Decision**：
1. 默认视图 = Spotlight 紧凑搜索（用户选择 A）。
2. 聊天留在面板内，按需展开（用户选择 B，而非移出到独立弹窗）。
3. 每次打开都回到紧凑态（不记忆展开状态）。
4. 样式打磨范围仅「材质 / 圆角 / 阴影」，标题栏、最近使用行结构、动画曲线不动。
5. chat 跳转（通知气泡）走 `showPetPanelForChat()`，一次 show + 展开，不复用「打开即紧凑」的路径（R9）。

**Consequences**：
- 面板窗口高度变成模式相关 → 引入动态高度与持久化隔离（R5），是最容易出 bug 的地方，需要专门单测覆盖。
- `minHeight` 必须下调，否则紧凑态被窗口管理器顶回 360。
- 聊天态不再有页级标题，收起入口放在 titlebar，减少一根横条。
- 展开/收起是原生窗口 resize，没有高度动画（用户未选动画改造），视觉上是瞬时跳变 + 既有的 180ms 淡入只作用于 show，不作用于 resize。

## Out of Scope

- 聊天功能本身（流式、会话持久化、模型选择）
- 搜索结果排序 / 分组逻辑
- 标题栏控件简化、最近使用行视觉重做、进场动画换弹簧（用户未选）
- 把聊天迁到独立 `extension-tool-panel` 弹窗（本次选了留在面板内）
- 快捷键召唤时的定位逻辑

## Technical Notes

- 关键文件：
  - `apps/desktop/src/components/pet/PetPanelApp.tsx`（body 三态、fade-in 复位、persist poll、Esc）
  - `apps/desktop/src/components/pet/petPanelWindow.ts`（两条打开路径的 frame）
  - `apps/desktop/src/components/pet/petPosition.ts`（`PET_PANEL_COMPACT_HEIGHT`、`clampPanelPosition`、`resolvePanelSize`）
  - `apps/desktop/src/components/pet/pet.css`（`.pet-panel-*`）
  - `apps/desktop/src/components/pet/PetSearchRecents.tsx`（常显 + 标签）
  - `apps/desktop/src-tauri/tauri.conf.json`（`pet-panel.minHeight`）
- 现有约束：
  - 面板 webview 跨 show 常驻 → 复位必须显式（`pet://panel-fade-in`），不能靠 mount
  - `pet_panel_set_size` 在隐藏窗口上是 best-effort（macOS 会延迟），所以打开路径 show 之后要再断言一次（`applyPanelFrame` 已做）
  - 展开是窗口可见时 resize，不受上面这条影响

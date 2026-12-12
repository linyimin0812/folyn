# 桌宠弹窗按 uTools 风格重做（大搜索框 + 图标磁贴网格 + 丝滑动效）

## Goal

参考 uTools 首页的形态重做 `pet-panel` 的紧凑态：大号无填充搜索框（左侧放大镜）、图标磁贴网格（图标 46px + 标签）、分区标题带「全部扩展 ›」、底部快捷键提示；窗口放大到 720 宽、高度贴合内容（约 272）。同时把入场/关闭/模式切换的动效做顺，让打开、点选、关闭都没有硬切感。

用户已确认：采纳大网格 720 宽、**高度贴合内容（A 方案，不做 440 的第二组磁贴）**、分区只要「最近使用 + 全部扩展」。

## What I already know (from repo)

- 紧凑态现状：440×162，`PetPanelCompactBody` = 「最近使用」label + `PetSearchRecents` chips 行 + 「💬 AI 对话」footer
- 数据：`petStore.recentExtensionIds`（MRU）+ `extensionStore.rows`（`{ entry{id,name,enabled}, icon?, iconDark?, nameKey?, builtin? }`）；内置工具 `builtin:translation` / `builtin:inbox` 有图标回退
- 打开工具的唯一通道：`emitOpenExtensionTool(id)`（`PetPanelSearchResults.tsx` 导出，走 `pet://menu-action open-extension-tool` → `petHostRouter`）
- `ExtensionIcon` 自带 20px 边框方框样式，不适合 46px 磁贴 → 磁贴需要一个无边框的大图标容器
- 现有搜索已支持 **裸 `/` = 列出全部扩展**（`PetPanelSearchResults` 的 ext browse 模式），且 `isPetPathModeQuery('/')` 为 `false`（裸 `/` 不走路径模式）→「全部扩展 ›」可直接 `setSearchQuery('/')`，无需新视图
- 尺寸常量：`PET_PANEL_WIDTH = 440`（聊天默认宽）、`PET_PANEL_HEIGHT = 620`、`PET_PANEL_SIZE_VERSION = 1`、`PET_PANEL_MIN_WIDTH = 280`、`PET_PANEL_COMPACT_HEIGHT = 162`
- 窗口阴影由 `tauri.conf.json` 的 `shadow: true` 提供，**CSS 外阴影会被窗口边界裁掉** → 「浮起来」只能靠圆角 + 内描边 + 原生阴影
- 紧凑态宽度来自保存的 `petPanelWidth`（`resolvePanelOpenFrame()`），聊天态也是同一个窗口宽度 → 两个模式的宽度必须一致
- 动效现状：`.pet-panel-root` `opacity 0 / scale .98 → is-visible` 180ms ease-out；展开/收起是原生 resize，瞬时跳变

## Requirements

### R1 尺寸与窗口

- `PET_PANEL_WIDTH` 440 → **720**（聊天与紧凑共用宽度）；`PET_PANEL_SIZE_VERSION` 1 → **2**（迁移掉旧的 440 宽保存值）
- `PET_PANEL_COMPACT_HEIGHT` 162 → **272**（7 列网格 + 分区头 + 底部提示的内容高度，实施后按真实测量微调）
- `PET_PANEL_MIN_WIDTH` 280 → **520**（网格 7 列的可读下限）
- `tauri.conf.json` `pet-panel`：`width` 720、`minWidth` 520；`minHeight` 保持 ≤ 紧凑高度
- `resolvePanelOpenFrame()` 语义不变（保存宽度 × 紧凑高度）

### R2 uTools 形态（紧凑态）

- **单一表面**：去掉标题栏色带和 1px 硬分割线；`border-radius` 14 → **16**；只留 1px 内侧描边（`rgba(20,28,52,.07)`，深色主题对应值）
- **标题栏**：24px、透明、不再是「一条栏」；置顶/全屏/关闭三个控件默认 `opacity: 0`，面板悬停时 140ms 浮出；控件 22px 命中区
- **搜索行**：padding `14px 18px 12px`；左侧放大镜图标 17px；输入框无填充、17px 字号、占位符 `搜索文件、命令、扩展`；右侧一个 11px ` / 路径` 提示胶囊
  - 聚焦态保留 1px accent + 4px accent glow（搜索框在 uTools 里就是唯一焦点，需要可见焦点环）
- **分区头**：`最近使用` 13px/600 + 右侧 `全部扩展 ›` 12px（hover 底色 120ms）
- **网格**：7 列（`repeat(7, 1fr)`）、gap 6px；磁贴 = 46px 图标（radius 12）+ 12.5px 标签，padding `10px 6px 9px`、radius 12
  - 选中/悬停：`--hov` 背景；键盘选中用 `--sel`（更实的灰）并加粗标签
  - 图标：无边框容器；`row.icon` 有值时渲染该 SVG（`ExtensionIcon` 逻辑复用或内联），无图标时用首字母色块回退；`builtin:*` 用现有回退图标
- **底部提示**：11px，`↑↓←→ 选择 · ↵ 打开 · Esc 关闭`
- 最近的扩展超过 7 个时只渲染前 7 个（一行），其余通过「全部扩展 ›」进入

### R3 交互

- 磁贴点击 = 现有 chip 点击语义（`emitOpenExtensionTool(id)`）
- **键盘**：`←↑→↓` 在网格内移动选中（按 7 列做行列运算），`↵` 打开选中项，`Esc` 走 R5 优先级；面板每次打开 / 查询清空时选中复位到第一个磁贴
- **「全部扩展 ›」**：`setSearchQuery('/')` 复用现有扩展浏览模式；`Esc` 清空查询即回到磁贴视图
- **打开即输入**：两条打开路径（桌宠点击、快捷键）都在 fade-in 后聚焦搜索框（现在只有快捷键路径聚焦）

### R4 动效（丝滑）

- **入场**：`opacity 0→1` + `scale .975→1`，**220ms** `cubic-bezier(.22,1,.36,1)`（减速、不回弹），替换现在的 180ms ease-out
- **关闭**：用户主动关闭（Esc / 关闭按钮 / 磁贴打开后隐藏面板）先做 **120ms** 淡出 + `scale .985`，再调 `pet_panel_hide`；**失焦自动隐藏保持瞬时**（用户已经在看别处）
- **紧凑 ⇄ 聊天**：内容 90ms 淡出 → 原生 resize → 140ms 淡入（窗口尺寸无法动画，用内容交叉淡入掩盖跳变）
- **磁贴 / 控件悬停**：120ms 背景与颜色；`:active` `scale .97`（按下即反馈）
- `prefers-reduced-motion: reduce`：只保留 120ms 透明度过渡，无缩放、无位移动画
- 现有的 `prefers-reduced-transparency` / `prefers-contrast` 降级保持有效

### R5 Esc 优先级

查询非空 → 清空查询；聊天展开 → 收起；否则 → 隐藏面板。（与原实现一致，`/` 浏览模式被「清空查询」自然覆盖）

## Acceptance Criteria

- [ ] 打开面板：720×≈272，大搜索框 + 一行图标磁贴 + 「全部扩展 ›」+ 底部提示，无大片空白
- [ ] 磁贴显示扩展真实图标（无图标时首字母回退），点击打开对应工具
- [ ] 方向键在网格内移动选中，Enter 打开；面板重新打开时选中回到第一个
- [ ] 「全部扩展 ›」进入全部扩展列表；Esc 清空查询回到磁贴
- [ ] 两条打开路径都自动聚焦搜索框，打开即可输入
- [ ] 展开聊天 / 收起：内容交叉淡入，不是硬跳；窗口宽度保持 720
- [ ] 用户主动关闭有 120ms 淡出；失焦关闭仍瞬时
- [ ] 窗口控件悬停才出现；圆角 16、单一表面无硬分割线；深色主题正常
- [ ] `prefers-reduced-motion` 下无缩放动画
- [ ] 尺寸持久化不被紧凑态污染（原有 poll 守卫仍成立）；`PetPanelApp.test.tsx` / `petPosition.test.ts` 相关用例通过

## Definition of Done

- 新增/更新 Vitest：磁贴渲染与点击、方向键 + Enter 导航、`全部扩展 ›` 置 `/`、Esc 优先级、紧凑帧 720×272、版本迁移、关闭淡出后调 hide
- 不做整仓 build；无新增依赖、无新增 Rust 命令、无新增 capability
- 决策记录在下方 Decision

## Technical Approach

- **尺寸**：`petPosition.ts` 改三个常量 + 版本号；`tauri.conf.json` 两处；`resolvePanelOpenFrame` 不动
- **网格组件**：`PetPanelCompactBody` 重写为「分区头 + 网格 + 底部提示」，磁贴抽 `PetPanelToolTile`（图标容器 + 标签 + 选中/悬停）；选中索引用一个 `useState<number>`，键盘事件挂在面板根部（搜索框空查询时方向键交给网格，查询非空时仍归结果列表）
- **图标**：优先复用 `ExtensionIcon`（`size={46}`）但需要一个去掉边框/背景的变体参数；若改动面太大就内联一个 `ToolTileIcon`（`row.icon` → data URI，无图标 → 首字母 + 稳定色相）
- **动效**：`pet.css` 改 `.pet-panel-root` 的 transition 与 `@keyframes`；新增 `.is-closing` 状态类（120ms 后隐藏）；`prefers-reduced-motion` 覆盖
- **关闭路径**：`hidePanel()` 改为「主动关闭 = 加 `.is-closing` → 120ms → invoke hide」；失焦/外部触发走 `hidePanelNow()` 瞬时路径
- **全部扩展**：`setSearchQuery('/')`，无新视图
- **自动聚焦**：`pet://panel-fade-in` 处理器里聚焦搜索框（替代现在只有 `pet://panel-focus-search` 才聚焦）

## Decision (ADR-lite)

**Context**：面板从「启动器」继续演进，用户拿 uTools 首页做参照；同时前面刚嫌紧凑态留空太多。

**Decision**：
1. 采纳 uTools 的**大搜索框 + 图标磁贴网格**，窗口 **720 宽**。
2. 高度**贴合内容（≈272）**，不采用 440 + 第二组磁贴 —— 留空问题优先。
3. 分区只有「最近使用 + 全部扩展 ›」；「全部扩展」复用现有 `/` 浏览模式，不造新视图。
4. 窗口控件改为**悬停才显示**，让面板看起来像一张干净卡片（uTools 没有标题栏）。
5. 动效按 Apple fluid-interface 原则：入场减速曲线无回弹、主动关闭 120ms 淡出、失焦关闭瞬时、`prefers-reduced-motion` 降级。

**Consequences**：
- 宽度从 440 → 720 且与聊天共用 → 必须 bump `PET_PANEL_SIZE_VERSION` 迁移旧保存宽度（老用户的 440 聊天尺寸会被重置为 720）。
- 磁贴需要 46px 级别的图标容器，`ExtensionIcon` 的 20px 方框样式不能直接用。
- 键盘导航从「列表 ↑↓」变成「网格 ←↑→↓」，搜索框与网格共用方向键需要按查询状态分流。
- 关闭动效引入 120ms 的主动关闭延迟（已与用户确认取舍）。

## Out of Scope

- 「已固定」/ 用户自定义钉住（未选）
- 磁贴拖拽排序、右键菜单
- 聊天内容区的视觉重做（只做展开/收起的交叉淡入）
- uTools 的用户头像、搜索建议、插件市场等首页元素

## Technical Notes

- 关键文件：`components/pet/PetPanelCompactBody.tsx`（重写）、`components/pet/pet.css`、`components/pet/petPosition.ts`、`components/pet/PetPanelApp.tsx`、`apps/desktop/src-tauri/tauri.conf.json`
- 参考原型：`.thinkrail/context/mockups/pet-panel-utools-grid.html`（A 方案）
- `ExtensionIcon`：`components/settings/ExtensionsSettings.tsx:80`
- 裸 `/` 扩展浏览：`PetPanelSearchResults.tsx:189-200`

---

## R7 间距与底部提示（2026-12-11 用户反馈）

两条紧凑态的排版调整：

1. **搜索框与「最近使用」之间太空**
   - 现状：搜索行 `padding: 10px 18px 12px` 的下 12px + `.pet-panel-compact` 的 `padding-top: 14px` = 26px 空隙，再加分区头自己的 `padding-top: 8px`，从输入框底边到「最近使用」文字约 34px。
   - 改为：搜索行 `padding: 10px 18px 6px`（头高 52 → 46）、`.pet-panel-compact { padding: 2px 0 10px }` → 输入框底边到文字约 16px。
2. **「↑↓←→ 选择 · ↵ 打开 · Esc 关闭」挪到「最近使用」后面**
   - 从底部 `.pet-panel-compact-foot` 移到 `.pet-panel-section-head` 里，紧跟在「最近使用」标题右侧（左侧组：标题 + 提示，`gap: 10px`；右侧仍是「全部扩展 ›」）。
   - 删除 `.pet-panel-compact-foot` 这个容器与它的 CSS（提示是它唯一的子元素）。
   - 提示字号保持 11px，长文本用 `text-overflow: ellipsis` 兜底（窄窗口不撑破分区头）。

### 高度重算（不留空白）

删掉 39px 的 footer、缩掉顶部空隙，紧凑高度必须跟着降：

```
46 search row  (10 + 30 field + 6)
+ 2 compact top inset
+ 37 section head + 72 tile row   (最近使用)
+ 36 section head + 72 tile row   (已固定)
+ 10 compact bottom inset（原来由 footer 提供底边距）
= 275
```

`PET_PANEL_COMPACT_HEIGHT` 与 `tauri.conf.json` 的 `pet-panel.minHeight` 同步改，`petPosition.ts` 的预算注释按上面的真实算术改写（不要留旧数字）。

### 验收

- [ ] 输入框到「最近使用」的距离明显变小（约 16px 量级）
- [ ] 底部不再单独占一行提示；提示出现在「最近使用」同一行，右侧「全部扩展 ›」位置不变
- [ ] 面板高度按新算术下调，内容仍然贴合、底部无多余留白
- [ ] 窄窗口（拉到最小宽度）下分区头不换行错位，提示省略号生效
- [ ] 相关测试通过（高度常量、分区头结构、任何引用 `.pet-panel-compact-foot` 的断言）

---

## R8 修复：点击内置面板跳到「扩展设置页」（2026-12-11 用户反馈）

用户报告：在面板里搜索扩展并点击打开，结果是跳到「设置 → 扩展」，而不是打开对应扩展。

**根因（已核实）**：内置面板共 4 个（`extensionStore.BUILTIN_PANEL_DEFS`：activity / sessions / knowledge / translation），但 `commandRegistry` 只注册了 `panel.files` / `panel.settings` / `panel.translation` —— **activity / sessions / knowledge 三个没有对应的 `panel.*` 命令**。

调用链：
1. `PetPanelSearchResults` 的内置分支算出 `cmdId = panel.<name>`；
2. 该命令不存在 → 退到 `emitOpenExtensionTool('builtin:xxx')`；
3. `petHostRouter` 的 `open-extension-tool`：不是 translation / inbox / ai-chat，找 `extension.openTool.builtin:xxx.` 也不存在；
4. 落到兜底：`setCurrentPage('settings')` + `setSettingsTab('extensions')` + `focusMain()` → 用户看到「扩展安装设置页」。

**修法**：给三个缺失的内置面板补命令，语义与 ActivityBar 的点击一致。

- `panel.activity` → `nav.setCurrentPage('activity')`，`enabled: () => appearance().enableActivityPanel`
- `panel.sessions` → `gotoPanel('sessions')`（= `setCurrentPage('editor')` + `setActivePanel('sessions')`），`enabled` 绑 `enableSessionsPanel`
- `panel.knowledge` → `gotoPanel('knowledge')`，`enabled` 绑 `enableKnowledgePanel`

`petHostRouter` 的 `run-command` 分支已经会 `focusMain()`（非 inbox 命令），所以点击后主窗口会切到对应面板。

### 回归防线

加一条**契约测试**：`BUILTIN_PANEL_DEFS` 里的每个 `builtin:<name>` 都必须在命令注册表中存在 `panel.<name>`。这条测试直接锁死「可搜索但点开是设置页」这一类缺口（以后新增内置面板忘记加命令会立刻红）。

### 验收

- [ ] 搜索「活动 / 会话 / 知识库」并点击 → 主窗口打开对应面板（不是设置页）
- [ ] 三个命令的 `enabled` 跟随各自的 appearance 开关（关掉后不出现在命令面板里）
- [ ] 新增的契约测试覆盖全部 `BUILTIN_PANEL_DEFS`，且在没有 `panel.<name>` 时失败
- [ ] 翻译的内置行为不回退（仍走 `panel.translation` / 弹窗两条路）

---

## R9 修复：第三方扩展点击落到设置页（2026-12-11 用户反馈，"第三方扩展"）

用户在面板里搜索**第三方扩展**并点击，仍然跳到「设置 → 扩展」。

**根因**：`petHostRouter` 的 `open-extension-tool` 只有两条真实通道 —— 内置特例（translation / inbox / ai-chat）和 `extension.openTool.<id>.<toolId>` 命令（窗口工具）。除此之外**没有任何其他打开方式**，直接落到设置页兜底。

但第三方扩展还能贡献**页面**（`store/extensionPageStore.ts`，nav id 形如 `ext:<extensionId>.<pageId>`，由 `featureAdapter`/页面 adapter 注册）。这类扩展在 `extensionStore.rows` 里是一行、可被搜索到，但它没有 `contributes.tools`（或只有 `window: false` 的工具），所以 `extension.openTool.*` 命令不存在 → 命中兜底 → 设置页。它的「对应扩展页」其实一直注册在 `extensionPageStore` 里，只是没人查。

**修法**：在 `open-extension-tool` 的兜底之前插入第三档查找。

```
1. 内置特例（translation / inbox / ai-chat）        —— 现状不变
2. extension.openTool.<id>.* 命令 → runCommand       —— 现状不变（窗口工具）
3. 【新增】extensionPageStore 里属于该扩展的页面
   → pages.find(p => p.id.startsWith(`ext:${extensionId}.`))
   → navStore.setCurrentPage(page.id) + focusMain()
4. 都没有 → 设置 → 扩展                              —— 现状不变（真正的"没有可打开的东西"）
```

细节：
- 同一扩展有多个页面时取**注册顺序第一个**（`pages` 只 append，顺序稳定）；在注释里写明这条选择。
- 页面查找必须在命令查找**之后**：窗口工具是更直接的"打开这个扩展"。
- 不改 `run-command` 分支、不改内置特例。

### 验收

- [ ] 搜索一个「贡献页面但没有窗口工具」的第三方扩展并点击 → 主窗口切到该扩展的页面（不是设置页）
- [ ] 有窗口工具的第三方扩展仍走弹窗（行为不变）
- [ ] 既没命令也没页面的扩展仍然落到设置 → 扩展（不再是唯一结果，但语义正确）
- [ ] 新增单测：页面路径命中（`setCurrentPage('ext:…')` + `focusMain`，且**没有** `setCurrentPage('settings')`）；工具命令优先于页面；两者皆无时仍是设置页

---

## R10 扩展弹窗的边框太明显（2026-12-11 用户反馈）

`extension-tool-panel`（翻译 / Inbox / AI 对话共用弹窗）根节点 `.ext-tool-root` 现在是：

```css
border: 1px solid rgba(31, 35, 48, 0.5);          /* 亮色：50% 深色 */
[data-theme="dark"] → rgba(226, 232, 248, 0.38)   /* 暗色：38% 浅色 */
```

这条 50% 的深色描边是早前两轮反馈（"Border 锐化明显一点" → "Border 细一点"）叠出来的，现在显得过重——对比桌宠面板自己的 `rgba(20,28,52,.07)` 内描边，重了约 7 倍。而窗口本身已经有原生阴影（`shadow: true` + surface 时 `invalidateShadow`），边框只需要"勾一下边"，不需要承担区分弹窗的职责。

**修法**：只调不透明度，颜色/宽度/圆角都不动。

- 亮色：`rgba(31, 35, 48, 0.5)` → **`rgba(31, 35, 48, 0.14)`**
- 暗色：`rgba(226, 232, 248, 0.38)` → **`rgba(226, 232, 248, 0.12)`**
- 全屏态那条 `border: none` 不变。
- 更新那条 CSS 注释：把"锐化明显"的历史改成"最终收敛到 hairline"，并写明为什么（原生阴影已经在做边缘分离，边框只做收边）——避免以后又按旧注释把不透明度调回去。

### 验收

- [ ] 亮色/暗色下弹窗边缘都变成细淡的一圈，不再是明显的描边
- [ ] 弹窗与背景的分离主要靠原生阴影，边缘仍可辨识（不是完全看不出边界）
- [ ] 全屏态无边框行为不变
- [ ] 无其它样式（圆角、标题栏、控件）被改动

---

## R11 扩展弹窗边框「糊」——改用不透的 color-mix 描边（2026-12-11）

R10 把 `.ext-tool-root` 的描边降到 `rgba(31,35,48,.14)` / `rgba(226,232,248,.12)`，现在看起来是**一片灰雾而不是一条线**。

**根因不是 alpha 数字，而是合成对象错了**：这个窗口是 transparent + 原生阴影，1px **半透明**描边落在窗口最外缘时，背后是**阴影的渐变**而不是面板色 —— 半透明线把阴影混了进来，于是边缘被糊成一团。继续降 alpha 只会更糊，加回去又会变回「太明显」。

**修法：让描边变成不透的颜色**，只与面板自身的实色合成。

```css
border: 1px solid color-mix(in srgb, var(--t1, #1f2330) 14%, var(--panel, #ffffff));
```

- `color-mix` 输出的是**不透明**色：亮色下是「面板白 + 14% 文字色」的浅灰，暗色下自动变成「暗面板 + 14% 浅文字」的深灰 —— **同一条规则覆盖两种主题**。
- 因此**删除** `html.is-extension-tool-window[data-theme="dark"] .ext-tool-root { border-color: ... }` 这条覆盖（color-mix 已自适应）。
- `color-mix` 在本文件已有先例（`.pet-panel-root` 的 `--pet-panel-bar`），不引入新依赖/新浏览器要求。
- 宽度仍 1px、圆角仍 6px、`is-fullscreen` 的 `border: none` 不变。

注释要写清这层因果（半透明边 + 阴影 = 糊；不透明低对比度 = 锐利），并写明 R10/R11 两轮结论：**不要再用 rgba 调这条边的软硬**，要调就调 `color-mix` 的百分比。

### 验收

- [ ] 亮色/暗色下边缘都是一条**清晰的 1px 细线**，不再是弥散的灰雾
- [ ] 对比度仍然很低（不回到 R10 之前那种明显描边）
- [ ] 暗色下不需要单独规则，颜色自动适配
- [ ] 圆角、全屏无边框、标题栏、控件均未改动

---

## R12 修复：扩展弹窗 header 与内容主题不一致 / 切主题不跟随（2026-12-11）

用户截图：弹窗 **header 是暗色，内容区是浅色**；并且「明暗模式切换有 bug」。

**根因（已核实）：主题同步放错了层。**

- 弹窗 chrome（`.ext-tool-titlebar` 等）用 `var(--panel)` / `var(--brd)`，这两个变量由 `<html data-theme>` 决定（`index.css` 的 `[data-theme="light"|"dark"]`）。
- 但 **`ExtensionToolApp` 自己从不调 `useTheme()`**，只有三个内置工具宿主（`TranslationToolHost` / `InboxToolHost` / `PetChatToolHost`）各自调。**第三方 iframe 分支一个都不挂**。
- 于是复现路径是：先开内置工具 → 宿主把 `data-theme="dark"` 写到了本窗口 `<html>`（卸载时**不会清除**）→ 再切到第三方 iframe 工具 → header 继续用暗色变量，而 iframe 里的扩展页面是它自己的浅色主题 → **暗 header + 浅内容**。
- 另外主窗口切主题时，iframe 分支没有任何监听（内置宿主监听的是 `pet://settings-updated`），所以 chrome 不会跟着切。

**修法：把主题归属上移到窗口外壳。**

1. `ExtensionToolApp`（外壳）调 `useTheme()` —— 无论加载内置还是 iframe 工具，`data-theme` 都由它保证正确；残留的旧属性也会在挂载时被覆盖。
2. `ExtensionToolApp` 增加跨窗口设置同步：注册 `pet://settings-updated` 监听并 `hydrateAllStores(event.payload)`，注册后 `emit('pet://settings-request')` 拉一次快照（主窗口启动时的广播早于本窗口挂载，必须 request-response 补齐）。这样 `appearanceStore.theme` 跟随主窗口 → `useTheme()` 重跑 → **切主题实时生效**（iframe 分支也生效）。
3. 三个内置宿主里各自的 `useTheme()` 调用**删除**（外壳已经负责），避免同一 document 上重复注入 code-theme `<style>`、也避免以后又出现「谁知道主题归谁」的歧义。它们其余的 realm 接线（providers / fs / sessions / locale 等）**保持不动**。

### 验收

- [ ] 主窗口暗色 + 打开第三方 iframe 工具：header 与弹窗 chrome 是暗色（不再出现暗 header + 浅内容）
- [ ] 主窗口亮色 + 同一个工具：header 是亮色
- [ ] 在弹窗开着的情况下切换主窗口明暗主题：弹窗 chrome **立即跟随**（不需要关掉重开）
- [ ] 先开内置工具再切第三方工具：chrome 主题与当前主题一致（不被上一个宿主的残留属性带偏）
- [ ] 内置工具（翻译 / Inbox / AI 对话）视觉不回退，code 高亮样式仍生效
- [ ] `ExtensionToolApp.test.tsx` 相关用例通过（新增：挂载后请求设置快照、收到广播后 hydrate）

---

## R13 修复：通过桌宠打开的非弹窗扩展不进「最近使用」（2026-12-11）

用户报告：从桌宠面板打开**非弹窗**型扩展（贡献页面、在主窗口打开的这类），之后「最近使用」里没有它。

**根因（已核实）**：`recordRecentExtension` 全仓只有三处调用——

1. `commandRegistry` 的 `action.open-inbox` → `builtin:inbox`
2. `petHostRouter` 的 `builtin:translation` 分支
3. `toolWindowStore.open()` → 窗口工具（弹窗类）

**页面型路径（R9 新增的 `extensionPageStore` 查找）没有任何记录**；内置面板（activity / sessions / knowledge）走 `panel.*` 命令时同样没有。

**顺带发现的连带缺陷**：内置面板从没进过 `recentExtensionIds`，所以没暴露——但一旦进去，磁贴点击会走 `emitOpenExtensionTool('builtin:xxx')` → router 里**没有 `panel.<name>` 通道** → 落到设置页。也就是说「记录内置面板」必须先补 router 的解析，否则会引入新 bug。

### 修法（都在 `petHostRouter.open-extension-tool` 内）

调整查找顺序并补齐记录：

```
1. builtin:translation / builtin:inbox / builtin:ai-chat   —— 现状不变
2. 【新增】builtin:<name> 且存在 panel.<name> 命令
   → 在 MAIN 窗口 runCommand('panel.<name>')          （与 PetPanelSearchResults 的分支一致）
   → recordRecentExtension(id)  → break
3. extension.openTool.<id>.* 命令 → runCommand          —— 现状不变（窗口工具，其 open() 已自行记录）
4. 【R9】extensionPageStore 里属于该扩展的页面
   → setCurrentPage + focusMain
   → 【新增】recordRecentExtension(extensionId) → break
5. 都没有 → 设置 → 扩展                                  —— 现状不变
```

要点：
- 第 2 步只对 `builtin:` 前缀生效（普通扩展不会有 `panel.<id>` 这种命令，跳过即可）。
- 页面路径记录的是**扩展 id**（不是页面 nav id），这样「最近使用」磁贴按扩展解析图标/名称/回点，与其它入口一致。
- `run-command` 分支末尾已有 `focusMain()`，第 2 步复用它（`runCommand` 后再走该分支的行为保持一致：直接在这里 `runCommand` + `focusMain`）。

### 验收

- [ ] 从面板打开一个「贡献页面」的第三方扩展 → 它出现在「最近使用」磁贴里；再点该磁贴 → 仍打开同一个页面（不是设置页）
- [ ] 从面板打开「活动 / 会话 / 知识库」→ 出现在「最近使用」；点磁贴 → 打开对应面板（不是设置页）
- [ ] 窗口型（弹窗）扩展仍正常进最近使用，行为不回退
- [ ] 真正的「无可打开内容」扩展仍落设置页，且**不**被记录
- [ ] 单测：页面路径记录 recent；builtin 面板路径走 `panel.<name>` 且记录；设置页兜底不记录

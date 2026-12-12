# 扩展弹窗全屏：真正占满整屏

## Goal

`extension-tool-panel`（翻译 / Inbox / AI 对话共用的弹窗）现在点「放大」或走 Window 菜单的「插件弹窗全屏」都占不满屏幕。要实现一个**真正占满整屏**的全屏开关（盖住菜单栏与 Dock），并能在弹窗里一键切换。

## 根因（已核实，含源码依据）

1. **「放大」（`toggleMaximize`）本质是「填充工作区」，而且用错屏幕**
   - `tao-0.35.3/src/platform_impl/macos/util/async.rs:180`：`set_maximized` 只有在 styleMask **同时含 `Resizable` 和 `Titled`** 时才走 `zoom:`；否则走 fallback，把 frame 设成
     `NSScreen::mainScreen` 的 **`visibleFrame`**。
   - 我们的窗口是 `decorations: false`（无 `Titled`）→ 必然走 fallback → **只填主屏工作区**：不含菜单栏/Dock，且面板在副屏时会跑到主屏。
2. **tao 的 simple fullscreen 也盖不住菜单栏**
   - `tao .../macos/window.rs:1578`：`set_simple_fullscreen` 确实把 frame 设成 `NSScreen::frame`（整屏）并把 presentationOptions 设为 `AutoHideDock | AutoHideMenuBar`。
   - 但 `extension-tool-panel` 在启动时被 `pet_panel_macos::convert_windows` 换成 NSPanel，电平是 **Dock(20)**（`pet_panel_macos.rs:16`），而 macOS 菜单栏在主菜单电平（≈24）之上 → **低电平窗口物理上盖不住菜单栏**。
   - 另外 `AutoHideMenuBar` 只在 Folyn 是**前台激活 App** 时生效，而这个面板是 nonactivating 的 → 菜单栏不会自动隐藏。
   - 顺带：`extension-tool-fullscreen` 菜单项要求窗口**已聚焦**且菜单栏属于 Folyn，这条路径在面板未激活时基本点不到。

结论：要「占满全屏」，必须自己接管 frame + 窗口电平，不能依赖 tao 的 maximize / simple_fullscreen。

## Requirements

### R1 新命令 `extension_tool_set_fullscreen(enabled)`

- macOS（`#[cfg(target_os = "macos")]`，走主线程 dispatch）：
  - **进入**：保存当前 frame、当前 window level、当前 `NSApp.presentationOptions`；把 frame 设为**窗口当前所在屏幕**的 `NSScreen.frame`（不是 mainScreen —— 副屏也要占满）；把 level 提到 `kCGScreenSaverWindowLevelKey`（复用 `pet_panel_macos.rs:187` 已有的取法，该电平 > 菜单栏）；设置 `AutoHideDock | AutoHideMenuBar` 作为兜底。
  - **退出**：恢复保存的 frame、level（回到 Dock 电平）、presentationOptions。
  - 用 `objc2::exception::catch` 包住（和该文件既有写法一致），失败时返回错误而不是 abort。
  - 幂等：重复进入/退出不叠加保存值（保存值只在「从非全屏进入」时写入）。
- Windows / Linux：用 `window.set_fullscreen(enabled)`（那边没有电平问题）。
- 命令注册进 `lib.rs` 的 `invoke_handler`；不需要新 capability（自定义 invoke 绕 ACL）。

### R2 弹窗 UI：用「全屏 / 还原」替换「放大」

- `ExtensionToolApp` 标题栏现有的「放大/还原」（`toggleMaximize`）**替换**为「全屏/还原」，调用新命令（不是 `toggleMaximize`）。
  - 理由：tao 的 maximize 在这个窗口上既有 bug（主屏 + 工作区）又和全屏语义重叠，留两个按钮只会让人困惑。
  - 图标：全屏用 `Maximize2`，还原用 `Minimize2`。
- 全屏状态下：标题栏仍然可见（否则无法退出），拖拽区域禁用（窗口已固定）。

### R3 退出与状态清理

- **`Esc`**：全屏时先退出全屏，再按一次才隐藏弹窗（避免「全屏中点 Esc 直接消失、下次打开又是小窗」的迷惑）。
- **隐藏 / 关闭 / 切换到另一个工具**：自动退出全屏并恢复 frame/level，保证下次显示不是全屏态、不会残留高电平（高电平会让弹窗盖住别的 App 的菜单栏）。
- 记住全屏状态？**不记**（与现有策略一致：弹窗是浮层，不是全屏应用）。

### R4 i18n

新增 `全屏` / `退出全屏`（title + aria-label），6 语言一致。

### 验收

- [ ] 点全屏 → 弹窗铺满**当前所在屏幕**（含副屏），盖住菜单栏与 Dock
- [ ] 再点（或 Esc）→ 恢复原来的窗口大小/位置/电平，菜单栏与 Dock 恢复正常
- [ ] 全屏时切到别的工具 / 隐藏弹窗 → 自动退出全屏，下次打开是普通窗口
- [ ] 弹窗在副屏时，全屏铺满**副屏**（不是主屏）
- [ ] 图标与提示在 6 语言下正确；`ExtensionToolApp.test.tsx` 相关用例更新并通过
- [ ] 无新增 capability、无新增依赖

## Definition of Done

- 单测：全屏按钮 invoke 正确的命令与参数、图标状态切换、Esc 两级行为（退出全屏 → 隐藏）、隐藏时调用退出全屏。
- Rust 侧不做整仓 build；改动集中在 `commands/webview_commands.rs` + `lib.rs` 注册 + `pet_panel_macos.rs`（如果复用电平助手）。
- 决策记录在 Decision。

## Technical Approach

- Rust：在 `commands/webview_commands.rs` 加 `extension_tool_set_fullscreen`，内部按平台分支。macOS 用 `pet_panel_macos` 里已有的电平/主线程助手；frame 用 `window.current_monitor()` → 换算成逻辑点 → `setFrame:display:`（macOS 全屏 frame 用 `window.ns_window().screen()` 的 `NSScreen::frame`，避免 DPI 换算错误）。保存值放在 `ExtensionToolWindowState` 里（新增一个 `saved_fullscreen: Mutex<Option<SavedFrame>>`），退出时取回。
- 前端：`ExtensionToolApp` 的 `toggleMaximize` → `toggleFullscreen`（invoke + 本地 `isFullscreen` state）。
- Esc：现有 document keydown 处理器加一层「全屏优先」判断。
- 隐藏路径：`close()` / 工具切换 / `hide_extension_tool_window` 调用前先 `set_fullscreen(false)`。

## Decision (ADR-lite)

**Context**：用户要「弹窗全屏占满整屏」。经核实 tao 的两条现成路径都做不到（一个是主屏工作区，一个是 Dock 电平盖不住菜单栏）。

**Decision**：
1. 自己实现全屏命令：frame = 当前屏幕整屏 + 电平提到 ScreenSaver + presentationOptions 兜底；退出时完整恢复。
2. 用「全屏/还原」**替换**「放大/还原」按钮，避免两个语义重叠且其中一个有 bug 的控件并存。
3. 不记忆全屏状态；隐藏/切换工具时强制退出全屏。

**Consequences**：
- 全屏时窗口会盖住菜单栏（这正是「占满整屏」的代价）；退出时电平必须可靠恢复，否则弹窗会异常地浮在其他 App 之上——所以退出路径（Esc / 按钮 / 隐藏 / 切换）都要清理。
- 依赖 AppKit 直调（`setFrame` / `setLevel` / `presentationOptions`），必须走主线程并 catch Obj-C 异常（沿用该文件的既有做法）。
- 「填充工作区」这个中间态没有了；如果需要，后续可再加。

## Out of Scope

- 原生 macOS Space 全屏（alwaysOnTop + NSPanel 明确不允许）
- 全屏状态的持久化记忆
- 门宠面板（pet-panel）的全屏（它有自己的尺寸策略）

## Technical Notes

- 关键文件：`apps/desktop/src-tauri/src/commands/webview_commands.rs`、`lib.rs`（命令注册）、`apps/desktop/src/components/pet/ExtensionToolApp.tsx`、`i18n/locales/*/pet.json`
- 电平取法：`pet_panel_macos.rs:187` `CGWindowLevelForKey(KCG_SCREENSAVER_WINDOW_LEVEL_KEY)`
- tao 依据：`tao-0.35.3/src/platform_impl/macos/util/async.rs:155`（maximize fallback 用 mainScreen.visibleFrame）、`window.rs:1578`（simple fullscreen 用 NSScreen.frame + AutoHide*）
- 已注册的相关命令：`extension_tool_restore_level`（恢复 Dock 电平，可参考其主线程 dispatch 写法）

---

## R5 修正：全屏时不要被排除在 Mission Control 之外（2026-12-11 用户反馈）

用户报告：全屏后四指上推（Mission Control），窗口缩小一下就「自动弹回来」。

**根因**：进入全屏时把窗口电平提到 `kCGScreenSaverWindowLevelKey`（1000），而该窗口启动时被设为集合行为 `CanJoinAllSpaces | Stationary | FullScreenAuxiliary`。**`Stationary` + 超高层级的窗口不参与 Mission Control 的窗口缩放**——MC 把其它窗口都缩小进总览，只有它保持全屏大小浮在总览之上，看起来就是「弹回来了」。
（已排除 200ms 重设线程：`spawn_nspanel_reapply_thread` 只操作 `pet` 窗口。）

**修法**：全屏态只需要「盖住菜单栏与 Dock」，不需要「凌驾于系统 UI 之上」。

1. 电平改用**刚高于菜单栏**的层级：`kCGStatusWindowLevelKey`（25）。菜单栏是 `kCGMainMenuWindowLevel`(24)、Dock 是 20 —— 25 足以覆盖两者，且远低于 ScreenSaver(1000)，不再脱离系统窗口管理层。
   - 新增 `pet_panel_macos::above_menu_bar_window_level()`（照 `screen_saver_window_level()` 的写法取 `CGWindowLevelForKey(kCGStatusWindowLevelKey)`）。
2. 全屏期间**临时去掉 `Stationary`**：保存当前 collectionBehavior，改成 `MoveToActiveSpace | FullScreenAuxiliary`（去掉 Stationary），退出时恢复原值。这样 MC 会像管理普通 App 窗口一样缩放/收拢它。
   - 非全屏时保持原行为（浮在所有 Space 之上）——那是这个弹窗的核心特性，只有全屏期间才让位。
3. **去掉 presentationOptions 的 AutoHideDock/AutoHideMenuBar**：窗口电平已经盖住菜单栏和 Dock，这两项是 App 全局副作用（影响所有 Folyn 窗口），且可能与全屏/MC 的状态机互相干扰。同时删除 `ExtensionToolSavedFullscreen` 里的 `presentation_options` 字段与所有相关读写。

### 验收

- [ ] 全屏后四指上推：窗口随 Mission Control 正常缩小进总览，不再「弹回来」
- [ ] 从总览点回窗口：仍是全屏态（frame 未变），且仍盖住菜单栏/Dock
- [ ] 退出全屏后：frame、电平、集合行为全部恢复（弹窗重新浮在所有 Space 之上）
- [ ] 菜单栏/Dock 其它 App 的表现不受影响（不再有 App 全局的 AutoHide 副作用）
- [ ] 既有测试仍通过；spec 中描述「ScreenSaver 电平 + AutoHide」的段落同步改写

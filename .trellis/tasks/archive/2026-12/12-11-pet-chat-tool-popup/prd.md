# AI 对话改为独立弹窗（复用 extension-tool-panel）

## Goal

面板内「紧凑态 → 原地展开成聊天」这套机制取消。AI 对话变成**一个普通工具**：以磁贴形式出现在面板里（默认固定在「已固定」），点击后和翻译 / Inbox 一样打开独立的 `extension-tool-panel` 弹窗。

用户决策：**「变成磁贴，默认固定在已固定」**，删除底部那行「💬 AI 对话」。

## What I already know (from repo)

- 现有内置工具先例（照搬即可）：
  - `ExtensionToolApp.tsx`：`BUILTIN_TOOL_IDS = new Set(['builtin:translation', 'builtin:inbox'])` + 渲染分支（`TranslationToolHost` / `InboxToolHost`）
  - `petHostRouter.ts` 的 `open-extension-tool` case：`builtin:translation` / `builtin:inbox` 走 `invoke('open_extension_tool_window')` + `recordRecentExtension`
  - `TranslationToolHost` / `InboxToolHost`：弹窗 realm 需要的接线（`useTheme`、`useDisableAutoCapitalize`、外部链接拦截、`pet://providers-updated` 镜像 + request、`pet://settings-updated` + request、`locale://changed`、`pet://file-tree-updated`）
- 面板里目前承载聊天的一切：`isChatExpanded` / `setChatExpanded` / `pet://panel-expand-chat` 监听、标题栏「收起」控件、body 的 `<AiPanel embedded />` 分支、90/140ms 内容交叉淡入、`hidePanelAnimated` 里「打开磁贴后隐藏」的聊天语义
- 只为「面板内两种高度」而存在的机制：`resolveAndPersistPanelSize()`、`resizePetPanelKeepingPosition()`、`PET_PANEL_HEIGHT = 620`、`PET_PANEL_MIN_HEIGHT`、`resolvePanelSize()`、`PET_PANEL_SIZE_VERSION`、persist poll 的 `isChatExpandedRef` 高度上限判断、`pet://panel-expand-chat`、`showPetPanelForChat()`
- `petPanelRecents.ts` 已有 `BUILTIN_TOOL_FALLBACKS`（`builtin:inbox` 走 nameKey + glyph 回退），AI 对话照此新增一条
- `petStore.pinnedExtensionIds` 默认 `[]`；`hydrate()` 只取 blob 里**存在**的 key

## Requirements

### R1 新的内置工具 `builtin:ai-chat`

- `ExtensionToolApp`：`BUILTIN_TOOL_IDS` 加 `builtin:ai-chat`；渲染分支渲染新组件 `PetChatToolHost`。
- `petHostRouter` 的 `open-extension-tool`：加 `builtin:ai-chat` 分支，`invoke('open_extension_tool_window', { extensionId: 'builtin:ai-chat', ... })`，**不** `recordRecentExtension`（它是默认固定的磁贴，登记进最近使用会重复出现两处）。
- `PetChatToolHost`：弹窗内的聊天宿主，把面板里那套 realm 接线搬过来 —— `useTheme()`、`useDisableAutoCapitalize()`、`installExternalLinkInterceptor()`、providers 镜像（`pet://providers-updated` + `pet://providers-request`）、`pet://file-tree-updated` + request（AiPanel 的 @ 提及要 fileTree）、`pet://settings-updated` + `pet://settings-request` + `markSettingsHydrated()`、`locale://changed`、`startPetChatMirror()`，然后渲染 `<AiPanel embedded />`。
  - 组件风格照 `InboxToolHost` / `TranslationToolHost`（同样放在 `components/pet/`）。
  - 若这段接线与 `PetPanelApp` 高度重复，可抽一个共享 hook（两个消费者都用才算合理抽取）；不要为了一次性复用造抽象。

### R2 面板：AI 对话变成磁贴

- 删除底部 `「💬 AI 对话」` 按钮（连同 `.pet-panel-chat-toggle*` CSS、`pet:panel.aiChat` key、`PetPanelCompactBody` 的 `onExpandChat` prop）。
- `petPanelRecents.ts`：`BUILTIN_TOOL_FALLBACKS` 加 `builtin:ai-chat`（nameKey + glyph），磁贴走既有回退路径。
- `petStore.pinnedExtensionIds` 的**默认值**改为 `['builtin:ai-chat']`：新装用户默认就在「已固定」；`hydrate()` 只在 blob 带该 key 时覆盖，所以（a）老用户升级后 blob 无该 key → 保留默认；(b) 用户手动取消固定后持久化为 `[]` → 不会被重新塞回。
- 点该磁贴 = 打开弹窗（走 `emitOpenExtensionTool('builtin:ai-chat')` → router）。

### R3 拆掉面板内聊天（含随之失效的机制）

- 删除：`isChatExpanded` / `isChatExpandedRef` / `setChatExpanded` / `pet://panel-expand-chat` 监听、标题栏「收起」控件（`PanelTopClose`）、body 的聊天分支、`AiPanel` import、90/140ms 内容交叉淡入、「打开磁贴后不立即隐藏」的聊天特例。
- 删除只为两种高度存在的机制：`resolveAndPersistPanelSize()`、`resizePetPanelKeepingPosition()`、`PET_PANEL_HEIGHT`、`PET_PANEL_MIN_HEIGHT`、`resolvePanelSize()`、`PET_PANEL_SIZE_VERSION` 及其迁移逻辑、persist poll 里的聊天高度上限判断（现在只有宽度是用户可变量）。
  - `petStore` 里 `petPanelHeight` / `petPanelSizeVersion` 若因此完全无引用，一并从字段、`PERSIST_KEYS_PET`、`hydrate`、`getSlice` 中移除（旧 blob 多出的 key 会被忽略，无需迁移代码）。
  - **宽度仍然持久化**（窗口 `resizable: true`），`resolvePanelOpenFrame()` 保留但语义简化为「保存宽度 × `PET_PANEL_COMPACT_HEIGHT`」。
- `petPanelWindow.ts`：删除 `showPetPanelForChat()`；`openPetPanelCentered()` / `openOrTogglePetPanel()` 直接用固定紧凑帧。
- `petHostRouter` 的 `chat` 气泡跳转（`target.kind === 'chat'`）：改为打开 AI 对话弹窗（等同点磁贴），不再 show + expand 面板。
- 面板 body 只剩：路径模式 / 搜索结果 / 紧凑态（两个网格）。

### R4 验收

- [ ] 面板里没有底部 AI 行；「已固定」默认含 AI 对话磁贴，点它打开独立弹窗，聊天可用（能选模型、能发消息、会话持久化）
- [ ] 取消固定后 AI 磁贴消失，重启不会被自动塞回；重新固定可恢复
- [ ] 面板不再有任何聊天状态；`grep` 不到 `isChatExpanded` / `pet://panel-expand-chat` / `resizePetPanelKeepingPosition` / `PET_PANEL_HEIGHT` / `PET_PANEL_SIZE_VERSION`
- [ ] 通知气泡的 chat 跳转打开 AI 弹窗（而不是把面板变成聊天）
- [ ] 面板高度仍 360、内容贴合；窗口可拖拽、Esc / 失焦 / 快捷键仍能关闭
- [ ] i18n：新增/删除的 key 在 6 语言一致（`pet:panel.aiChat` 删除；新增 AI 磁贴名称 key）
- [ ] `PetPanelApp.test.tsx` / `petPosition.test.ts` / `petStore.test.ts` / i18n parity 通过

## Definition of Done

- 单测更新：删除聊天展开相关用例；新增「pinned 默认含 builtin:ai-chat」「hydrate 尊重已存在的空数组」「点 AI 磁贴 emit open-extension-tool」。
- 不做整仓 build；无新增 Rust 命令、无新增 capability（`extension-tool-panel` 的 ACL 已够：`chat_stream` 是自定义命令）。
- 决策记录在 Decision。

## Decision (ADR-lite)

**Context**：面板内嵌聊天让它同时背「启动器」和「聊天窗」两种高度语义，机制复杂（两种高度、交叉淡入、聊天专属隐藏语义）；用户要求聊天回到「和别的扩展一样」的独立弹窗。

**Decision**：
1. AI 对话 = 内置工具 `builtin:ai-chat`，复用 `extension-tool-panel` 弹窗（与翻译 / Inbox 完全同构）。
2. 面板里它是一个**普通磁贴**，默认固定在「已固定」；底部入口删除。
3. 只有宽度持久化；所有「面板两种高度」的机制删除。
4. 通知气泡的 chat 跳转改为打开该弹窗。

**Consequences**：
- 面板不再有聊天能力，`petStore` 少两个持久化字段（旧 blob 多余 key 被忽略，无需迁移）。
- 「聊天」从面板内原地展开改为独立窗口：注意力从面板转移到弹窗（用户明确想要的一致性）。
- `AiPanel embedded` 现在跑在 `extension-tool-panel` 的 realm，需要把 providers / file-tree / sessions 的镜像接线搬过去（否则模型选择器空、@ 提及无文件、会话不持久化）。

## Out of Scope

- 弹窗尺寸（沿用 `extension-tool-panel` 的 720×560 与既有「原位替换面板」定位逻辑）
- 聊天 UI 本身的重做
- 把翻译 / Inbox 的宿主接线与 PetChatToolHost 合并成统一抽象（如无必要）

## Technical Notes

- 关键文件：`components/pet/ExtensionToolApp.tsx`、`components/pet/PetChatToolHost.tsx`（新）、`services/petHostRouter.ts`、`components/pet/PetPanelApp.tsx`、`components/pet/PetPanelCompactBody.tsx`、`components/pet/petPanelRecents.ts`、`components/pet/petPanelWindow.ts`、`components/pet/petPosition.ts`、`store/petStore.ts`、`i18n/locales/*/pet.json`
- 先例：`TranslationToolHost.tsx`、`InboxToolHost.tsx`
- 弹窗 ACL 已含 `shell:allow-spawn` 等（chat_stream 走自定义命令），无需改 capability

---

## R5 打磨：顶部留白 + 去掉焦点高亮（2026-12-11 用户反馈）

两条纯视觉调整：

1. **输入框顶部边距太大** → 现在上方是 `.pet-panel-titlebar`（24px，控件删完后是个纯空的拖拽条）+ `.pet-panel-search-row` 的 `padding-top: 14px`，合计 38px 空白。
   - 删除 `.pet-panel-titlebar` 元素（它现在只有一个空 div）与 `.pet-panel-titlebar` CSS。
   - `.pet-panel-search-row` 的 padding 改 `10px 18px 12px`。
   - **拖动不能丢**：把 `onPointerDown={suppressDrag}` 从搜索行移到 `.pet-panel-search-field`（输入框 + 放大镜那层），这样搜索行自身的 padding（上 10px、左右 18px）仍然是窗口拖拽区，而输入框本身照常可点击聚焦。
   - 由此内容整体上移约 28px → **必须重新实测并下调 `PET_PANEL_COMPACT_HEIGHT`**，同步 `tauri.conf.json` 的 `pet-panel.minHeight` 与 `petPosition.ts` 里的高度预算注释。
2. **聚焦时不要边框高亮** → 删除 `.pet-panel-search-field:focus-within` 的 `box-shadow`（1px accent + 4px glow）。输入框保持无填充无边框，聚焦时只有光标与文字。
   - 无障碍权衡：这会去掉唯一的焦点指示。在 CSS 处留一行注释说明是**用户明确要求**删除的，避免以后被当成 bug 重新加回来。
   - 不要用别的高亮替代（不要改背景色、不要加下划线）。

### 验收

- [ ] 搜索框到卡片顶部的距离明显变小（约 10px 量级），面板没有空的顶条
- [ ] 仍可用鼠标从搜索行上方/左右留白处拖动窗口；输入框本身可正常点击聚焦
- [ ] 聚焦输入框时没有任何描边/发光，只有光标
- [ ] 面板高度重新实测下调，`minHeight` 同步，内容仍然贴合无空白
- [ ] 相关测试通过（高度常量、拖拽抑制）

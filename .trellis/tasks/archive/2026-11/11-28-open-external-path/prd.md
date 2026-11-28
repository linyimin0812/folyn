# 支持输入外部路径打开文件/文件夹

## Goal

允许用户通过**输入/粘贴**一个绝对路径（如 `/Users/x/notes.md`、`~/docs/`、`C:\...`）在 Folyn 中打开外部文件或文件夹，而不必走 OS 文件选择器。目标用户场景：路径已在剪贴板（终端输出、聊天消息、文档引用），想快速查看。

## What I already know (from repo inspection)

* 外部打开已有多通道，全部收敛到 `editorIoService.openExternalPaths(paths)`（`apps/desktop/src/services/editorIoService.ts:568`）：
  * 文件夹 → `externalFolderStore.addFolder(p)` → Files 面板 External Folder 区块（去重、$HOME 限制、MAX_DEPTH 8）
  * 文件 → `openFile(p, name)` → `ext:<absPath>` tab（跨 vault 切换与重启保留）
* 现有入口：OS Open-With/argv、拖拽（`useOsFileDragDrop.ts`）、`pick_external_paths` 文件选择器（命令面板 action "Open External File or Folder…" + Files 面板按钮）
* **目前没有任何"键入路径"的输入 UI**
* 命令面板 ⌘P 存在（`CommandPalette.tsx`），但文件列表 vault-only + .md-only，query 是模糊匹配，无路径模式
* 路径工具：`utils/isExternalPath.ts`（`isExternalPath` / `isWithinHome`）、`externalFileProvider.resolveAbsolutePath`（展开 `~`/`$HOME`）；存在性检查用 `stat`（fs 插件）
* **$HOME-only 边界是有意设计**（Tauri fs scope 允许，但外部文件限制在 home 内）——输入路径功能需决定是否维持
* 已知缺陷：`openFile` 读失败只 `console.error`，无 toast——键入不存在的路径目前是静默 no-op
* Spec 约束 `.trellis/spec/desktop/frontend/file-type-editors.md`：所有打开入口走 `openFile`，不带 viewMode override，未知类型回退文本编辑器

## Assumptions (temporary)

* 路径输入应支持 `~` / `$HOME` 展开（复用 `resolveAbsolutePath`）
* 文件夹路径 → 走现有 `addFolder`（加入 Files 面板），而非切换 vault
* 打开行为复用 `openExternalPaths` 路由（保持 spec 的 file-type-editors 契约）

## Open Questions

* （待最终确认）桌宠搜索是否二期做——倾向 Out of Scope

## Requirements (evolving)

* **交互载体：命令面板路径模式** —— ⌘P 命令面板中，query 形似绝对路径（`/`、`~/`、`~\`、`$HOME`、Windows 盘符 `X:\`/`X:/` 开头）时切换为路径模式：
  * 实时校验：路径存在与否、类型（文件/文件夹）、文件类型识别（复用 file-type-editors 路由）
  * Enter → 文件走 `openFile`（ext tab），文件夹走 `addFolder`（Files 面板外部文件夹区块）
  * 路径不存在/非法 → 面板内内联错误反馈（✗ 路径不存在），Enter 不生效
  * Esc 关闭面板；退格删掉路径前缀后回到普通模糊搜索模式
* **目录内容自动补全（MVP 包含）**：路径模式下，当输入的父目录存在时，列出父目录中匹配最后一段的条目（文件+文件夹，按名称排序）：
  * ↑↓ 选择；**Enter 有选中项时只把选中路径填入输入框**（文件夹带尾分隔符，文件不带），弹窗保持打开继续输入/浏览；**Enter 无选中项时打开/添加输入框里的完整路径**（v2 语义，用户反馈：Enter=选择路径而非直接打开）。Tab/→ 仍为纯补全（无选中时补全首个候选）
  * 鼠标点击补全行与 Enter 选中语义一致：填入路径，不直接打开
  * 恰好完整命中时优先展示完整路径项
  * 目录列举走新增能力（fs `readDir`，复用 externalFolderStore 的忽略规则：跳过 `node_modules`/`.git`；dotfiles 排后展示，结果上限 ~20 条）
* **共享路径解析层**：路径检测（复用 `isExternalPath`）、~/$HOME 展开、存在性/类型校验、目录列举补全封装为共享服务/hook，供两个输入面消费：
  * 命令面板（⌘P）路径模式
  * 桌宠搜索输入框（`PetPanelApp.tsx` 搜索框识别路径形输入，复用同一套校验/补全/打开逻辑）
* 支持 `~` / `$HOME` 展开（复用 `resolveAbsolutePath`）
* **$HOME 边界放宽到任意绝对路径**（全部外部通道，非仅路径模式）
* 路径模式触发条件直接复用 `isExternalPath` 判定（现有单一路径谓词，天然同源）
* 粘贴的路径可能带终端转义（`\ ` 空格转义、成对引号）→ 宽容处理（去引号、反转义）
* 路径首尾空白自动 trim
* 新增 UI 文案（校验状态/错误提示/分组标题）进 i18n，覆盖全部 6 个 locale（zh/en/ja/es/de/fr）
* 现有 "Open External File or Folder…" action 保持原样（OS 选择器作浏览兜底）

## Decision (ADR-lite)

**Context**: 路径输入载体有命令面板路径模式 / 独立输入弹窗 / 两者三个选项。
**Decision**: 选命令面板路径模式。剪贴板场景下 ⌘P→粘贴→回车最快，不新增 UI 组件；OS 选择器入口保留作浏览兜底。
**Consequences**: 需要实现路径形检测与模式切换（需注意与普通模糊搜索的边界）；可发现性弱于显式弹窗，靠校验反馈引导。

**Context 2**: 外部路径是否维持现有 $HOME-only 边界（代码注释标明为 app-level 安全选择，非技术限制；Tauri fs scope 已是 `**`）。
**Decision 2**: 全部通道（拖拽、Open-With、选择器、路径模式）放宽到任意绝对路径。
**Consequences 2**: 删守卫而非加开关（遵循项目“不留兼容层”原则）：`isWithinHome` / `assertWithinHome` / `externalFolderStore` 两处检查及文案、测试 mock 全部移除；风险——拖入大型系统目录也会被索引到 MAX_DEPTH 8（现有 node_modules/.git 忽略规则继续生效）；需同步更新 spec 描述。

## Out of Scope (explicit)

* 相对路径解析（相对于当前 vault/文件）——只支持绝对/home-relative 形式
* 路径模式下的“用系统默认应用打开/reveal in finder”动作

## Acceptance Criteria (evolving)

* [x] ⌘P 中输入以 `/`、`~/`、`$HOME`、盘符开头的 query → 切换路径模式，退格删掉前缀后回到普通搜索
* [x] 粘贴存在的文件路径 → 以外部 tab 打开，类型走 file-type-editors 路由，`~` 展开生效
* [x] 粘贴存在的文件夹路径 → Files 面板出现外部文件夹节点
* [x] 路径不存在 → 面板内联错误反馈（非静默），Enter 无效
* [x] 输入部分路径段 → 列出父目录匹配条目，↑↓ 选择；**Enter 选中文件夹/文件 → 路径填入输入框且弹窗不关闭**（文件夹带尾分隔符并继续列出其内容）；Enter 无选中 → 打开/添加完整路径（已重验：Enter 语义按 v2 调整，CommandPalette.pathMode.test / PetPathSearchResults.test 均断言 fill-then-open 两步行为）
* [x] 桌宠搜索框输入路径形 query → 同样进入路径模式并复用同一套校验/补全/打开行为
* [x] 粘贴带空格转义/引号的路径 → 能正确打开
* [x] $HOME 外路径（如 `/etc/hosts`）在全部通道可打开：路径模式、拖拽、Open-With、选择器
* [x] 删除守卫后 `isWithinHome`/`assertWithinHome` 及其引用、测试、文案全部清理，lint/typecheck 绿
* [x] 新增文案覆盖 6 个 locale

## Definition of Done

* Lint / typecheck / CI green
* 行为变化更新相关 spec（file-type-editors / command palette 如涉及）

## Technical Notes

* 关键文件：`editorIoService.ts`（openExternalPaths/openFile）、`commandRegistry.ts:184`（action.open-external-file）、`CommandPalette.tsx` + `commandPaletteStore.ts`、`externalFolderStore.ts`、`isExternalPath.ts`、`externalFileProvider.ts`
* 参考：`.trellis/tasks/08-16-fix-external-file-open-cold-launch-not-shown/prd.md`（多通道外部打开设计）

## Requirements — Follow-up (v3): 外部文件入侧栏 + 外部区块顶部固定醒目化

用户验收反馈:外部打开的文件只出现在 tab 栏,侧栏不可见;外部文件夹区块不醒目、树长时被滚走。

* **统一「外部」区块(方案一,用户已选)**：Files panel 中「外部」区块重构为文件夹 + 外部文件的统一区块:
  * 位置：**钉在搜索框下方、vault 树之上**(`shrink-0`,不随树滚动——树再长也直接可见);区块自身超高时内部滚动(`max-h` + `overflow-y-auto`),标题行 sticky
  * 醒目化:标题行 = 图标 + 强调色(`text-acc`)加粗标签「外部」 + 数量角标(`1 文件夹 · 2 文件`)+ 整块折叠箭头;可整块折叠/展开(默认展开)
* **外部文件行(生命周期:记住直到手动移除,用户已选)**：
  * 新 store `externalFileStore`(对称 `externalFolderStore`):`storageClient` key `externalFiles`(绝对路径数组),`init()` 重启恢复 + exists 校验裁剪、`addFile(path)` 去重 + **MRU 置顶**、`removeFile(path)`
  * **唯一登记挂点 = `openExternalPaths` file 分支**:路径模式/选档/拖入/Open-With 等所有外部通道打开的文件自动登记(在文件夹树内点击打开的文件不登记——它们已可达)
  * 渲染过滤:路径位于任一已注册外部文件夹下的文件行不显示(避免与文件夹树重复;移除该文件夹后自动重现)
  * 行为:点击 → `openFile(path, name)`(幂等,激活已有 ext tab);active tab 高亮;× → 仅从列表移除(不动已打开 tab);右键菜单复用现有 file 菜单项(open/copy name/copy path/reveal/import)
* **文件名提取统一**:新 util `leafName(path)`(分隔符无关 `Math.max(lastIndexOf('/'), lastIndexOf('\\'))+1`,尾分隔符先去除),替换 `externalFolderStore.lastName`、`editorIoService.openExternalPaths` 内联实现(spec Common Mistake 条目对应)
* **i18n**:`filesPanel.externalFolders.*` 旧键删除,新增 `filesPanel.external.*`:`title`(zh:外部/en:External/ja:外部/es:Externo/de:Extern/fr:Externe)、`folderCount`/`fileCount`(en/es/de/fr 用 `_one`/`_other` 复数,zh/ja 基键)、`removeFolder`(沿用旧 remove 文案)、`removeFile`;6 locale 全覆盖

## Acceptance Criteria — Follow-up (v3)

* [x] 经任意外部通道(路径模式/选档/拖入/Open-With)打开外部文件 → Files panel 外部区块出现该文件行,无需滚动即可见
* [x] 文件行点击打开/激活对应 ext tab;当前激活文件行高亮(accdim/acc);× 仅移列表项,跨重启记住(storageClient `externalFiles`)
* [x] 登记按 MRU 排序(重复打开置顶);`init()` 对消失文件裁剪持久列表
* [x] 位于已注册外部文件夹下的文件行不渲染;文件夹移除后重现
* [x] 外部区块钉在搜索框与 vault 树之间;标题图标+强调色+数量角标+折叠;区块内部滚动时标题 sticky
* [x] 旧 i18n 键 `externalFolders.title` 移除,新键 6 locale 齐全(计数键 6 locale 均用 _one/_other 以过 zh/en 键树奇偶校验, zh/ja 两形态同文案)
* [x] 测试:`externalFileStore.test.ts`(9)、`editorIoService.test.ts` 增断言(15 全绿)、`ExternalSection.test.tsx`(8)、`leafName.test.ts`(7);lint 无配置可跑,类型人工核验通过

## Decision (ADR-lite) — Follow-up (v3)

**Context 3**: 外部文件在侧栏的呈现载体(统一区块 vs 独立区块 vs 底部固定)与文件行生命周期(持久 vs 跟随 tab)。用户经 mockup 三方案选择。
**Decision 3**: 统一「外部」区块钉在顶部(方案一);`externalFileStore` 持久化、MRU、× 手动移除;登记挂点收敛在 `openExternalPaths`。
**Consequences 3**: 新增一个小 store + storageClient 键;文件/文件夹行混排需渲染过滤;FilesPanel 布局调整(外部区块移出滚动容器)。

## Technical Notes (follow-up touch points)

* `components/sidebar/FilesPanel.tsx`:ExternalFolderSection 从 `sb-body` 内移到搜索块与树之间;mount 时同时 init 两个 store
* `components/sidebar/ExternalFolderSection.tsx` → 重命名 `ExternalSection.tsx`(组件同名,引用仅 FilesPanel 一处)
* 新建 `store/externalFileStore.ts`、`utils/leafName.ts`(+ 测试)
* `services/editorIoService.ts` `openExternalPaths` file 分支挂 addFile
* i18n:`locales/<lc>/sidebar.json` ×6
* 参考测试:`store/externalFolderStore.test.ts`(storageClient/plugin-fs mock 模式)、`services/editorIoService.test.ts`、`components/pet/PetPathSearchResults.test.tsx`(组件测试基建)
* vitest 必须从 repo ROOT 运行:`npx vitest run --project desktop <file>`

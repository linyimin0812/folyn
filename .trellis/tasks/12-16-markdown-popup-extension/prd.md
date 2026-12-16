# markdown popup extension

## Goal

实现一个 Folyn **Markdown 预览工具弹窗**扩展（sandbox tier，独立工具窗口）：
粘贴或输入 Markdown，实时渲染预览；可复制、插入当前活动文档、保存到当前 Vault，
或通过系统保存对话框另存为 `.md` 文件。扩展源码放在 `~/project/folyn-extensions/extensions/markdown-preview/`，
宿主侧只新增保存到 Vault 与打开外链所需的两个 RPC。

## Decision (ADR-lite)

* **形态**：sandbox tier 工具弹窗（`contributes.tools[]`，`window: true`），与 `json-format` 弹窗同构，纯 DOM + IIFE bundle，不引入 React。
* **编辑器**：原生 `<textarea>`（等宽、自动换行），避免新增 CodeMirror 依赖与离线安装问题；预览用 `marked` + `DOMPurify` + `highlight.js`（版本与 `subscriptions` 扩展一致，已在本机 node_modules 中）。
* **另存为**（用户确认"两种都要"）：
  1. 系统保存对话框：宿主既有 `dialog:save`，无 host 改动。
  2. 保存进当前 Vault：新增 sandbox RPC **`vault:create-note`**，复用既有 `permissions.vault.write` 与 Rust `extension_vault_io`（`createText` 原子不覆盖）；碰撞时自动追加 ` 2`、` 3` 后缀并返回最终路径。
* **链接**：预览中的链接由新增 RPC **`window:open-external`** 交给系统浏览器；仅允许 http/https 且不带凭据。
* **代码位置**：扩展在 `~/project/folyn-extensions/extensions/markdown-preview/`；宿主改动在主仓库 `apps/desktop/`，SDK 文档同步更新。
* **离线依赖**：本机无 npm 网络。扩展 `package.json` 正常声明依赖；本地验证时把同仓库 `subscriptions` 的 `marked`/`dompurify`/`highlight.js` 与 `json-format` 的 dev 工具链软链/复制到新扩展 `node_modules`（node_modules 不入库）。不手写 `pnpm-lock.yaml`。

## Requirements

### 扩展（`extensions/markdown-preview/`）

* manifest：id `markdown-preview`，name `Markdown`，sandbox，`main: "index.js"`，`html: "index.html"`，
  tool `{ id: "preview", title: "Markdown", window: true, entry: "index.html" }`；
  permissions：`clipboard: true`、`dialog: true`、`window: true`、
  `vault: { readActive: false, insertContent: true, write: true }`；`fs.scope: []`、`http.origins: []`。
* 界面（中文，跟随宿主主题，720×560 弹窗可用）：
  * 顶栏：图标 + 标题、视图模式切换（编辑 / 分栏 / 预览，默认分栏）、操作按钮（读剪贴板、复制、插入当前文档、保存到 Vault、另存为 .md、清空）。
  * 编辑区：textarea，占位提示"粘贴或输入 Markdown…"，自动换行、等宽字体。
  * 预览区：实时渲染（~110ms 防抖），GFM 表格/任务列表/删除线、代码高亮；空状态提示；可拖拽分栏宽度（可选）。
  * 保存到 Vault 面板：内联浮层/弹层；文件名输入（自动从首个 H1 / 首行派生，如 `会议纪要.md`，否则 `未命名-YYYYMMDD-HHmmss.md`），可含目录；错误显示在面板内；Enter 提交，Esc 取消。
  * Toast 反馈操作结果；无 `alert/confirm`（用两次点击清空）。
* 行为：
  * 输入/粘贴更新预览；粘贴 Markdown 即用，不做自动改写。
  * 复制：`clipboard:write` 写当前源文本（RPC 失败时回退 `navigator.clipboard`）。
  * 读剪贴板：`clipboard:read` → 填入编辑区（空剪贴板提示）。
  * 插入当前文档：`vault:insert-content`（宿主语义为追加到活动文档末尾）；无活动文档报错提示。
  * 保存到 Vault：`vault:create-note { path, content }` → `{ path }`；成功 Toast 显示最终路径。
  * 另存为：`dialog:save { content }`；非宿主环境可回退下载。
  * 链接点击：拦截并 `window:open-external { url }`；非 http/https 或失败则提示。
  * 快捷键：⌘/Ctrl+S 另存为、⌘/Ctrl+Enter 插入当前文档（保存面板内 Enter/Esc 优先）。
  * 主题：启动时 `env:get` 同步（并提供 HTML 初始 `prefers-color-scheme`）；每 3s 轮询主题或接收 env 变更。
* 安全：预览 HTML 必须经 DOMPurify 净化；禁止事件属性、脚本、内联样式、iframe/object/embed/svg/style/form；链接只允许安全协议。
* 内容不写 localStorage（主题/视图偏好除外）、不发网络请求、不自动写剪贴板（仅复制/读剪贴板按钮与显式操作）。
* 资源限制：过大的内容（如 >1MB）给出提示并退化为纯文本/跳过高亮，避免卡死（具体阈值实现自定）。

### 宿主（主仓库）

* `apps/desktop/src/services/extension-host/rpcBridge.ts`：
  * `hasPermission` 支持 `vault:write`（`permissions.vault?.write`）。
  * 新增 `vault:create-note`：
    * 校验参数 `{ path: string, content: string }`、权限。
    * 路径必须为 vault 相对路径、`.md` 结尾、无 `..`/`.` 段、无绝对路径/反斜杠/冒号/空段/空字节。
    * 取当前 vault（loading 时拒绝；仅支持 tauri/github provider，与 trusted vault session 一致），用 `resolveBasePath` 解析真实根路径。
    * 通过 `invoke('extension_vault_io', { extensionId, root, path, operation, content })` 做 `exists` / `createText`；碰撞时生成 `<stem> 2.md`、`<stem> 3.md`… 重试；最多 1000 次。
    * 成功后（vault 未切换时）`refreshFileTree()`；返回 `{ path: finalPath }`。
    * 写操作由 Rust 侧 `authorize(("vault","write"))` 再校验。
  * 新增 `window:open-external`：`{ url }`，权限 `window`；仅 http/https、无 username/password；用 `@tauri-apps/plugin-opener` 的 `openUrl`，返回 `{ ok: true }`。
  * 复核 `vault:insert-content` 不变。
* SDK 文档同步：`packages/extension-sdk/docs/extension-development.md`、`.zh.md` RPC 表增加两个方法；`extension-sdk-reference.md` 权限行补 `write`（如适用）。
* 单元测试：路径校验/候选名纯函数、`hasPermission('vault:write')`、方法权限拒绝；避免整仓构建。

## Acceptance Criteria

* [ ] 扩展 `dist/` 可构建（build.mjs + manifest 校验）；manifest 可用
* [ ] 输入/粘贴 Markdown 后预览实时更新；脚本/事件属性不执行；代码块高亮；表格/任务列表正常
* [ ] 复制、读剪贴板、插入当前文档（含无文档错误）可用
* [ ] 保存到 Vault：默认名从内容派生、可改路径；成功返回最终路径并刷新文件树；同名自动加后缀、不覆盖
* [ ] 另存为 .md 通过 dialog:save 可用；非宿主环境回退下载
* [ ] 链接点击经 `window:open-external`（或明确失败提示），不把弹窗导航走
* [ ] 扩展单测 + 类型检查通过；宿主相关单测通过（不跑整仓构建）
* [ ] README / AGENTS / manifest 描述与实际一致

## Definition of Done

* 两个仓库的改动都经过检查，未触碰无关的未提交文件
* 文档同步，测试覆盖核心逻辑
* 不执行整仓 `pnpm build` / `cargo check`；仅 targeted 验证

## Out of Scope

* Markdown WYSIWYG/CodeMirror 编辑器
* 打开本地 `.md` 文件、文件拖入
* 数学公式/容器指令（Callout 等）/Mermaid 渲染
* 历史记录持久化
* 发布到扩展商店 / catalog.json / GitHub Release
* 修改扩展 SDK 类型定义（`vault.write` 已存在；仅补文档）

## Technical Notes

* 设计细节与 RPC 契约：`research/design.md`
* 扩展模板：`~/project/folyn-extensions/extensions/json-format/`（弹窗 shell、manifest validator、测试、主题）
* Markdown 依赖参考：`~/project/folyn-extensions/extensions/subscriptions/package.json` 与 `src/code-blocks.ts`
* 宿主契约：`apps/desktop/src/services/extension-host/rpcBridge.ts`、`vaultSessionCapability.ts`、`apps/desktop/src-tauri/src/extension_web.rs`

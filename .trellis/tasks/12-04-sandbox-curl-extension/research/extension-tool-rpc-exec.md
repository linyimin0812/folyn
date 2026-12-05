# Extension tool window + RPC + exec 调研（代码库实证）

> 调研日期: 2025-12-04 · 任务: 12-04-sandbox-curl-extension
> 所有结论均从当前 master 代码实证，标注文件:行。
> **代码位置（用户指定）**：扩展包放 `~/project/folyn-extensions` 仓库（独立 git，branch main）；host 改动在 folyn 仓库。

## 1. 扩展 tier 与权限模型

- tier: `sandbox` | `trusted`（`manifest.json` `tier` 字段）
- **sandbox tier 无 exec**：`permissions.exec`（`api.process.exec`）、`net`、`system`、`web` 均为 trusted-only
  - 证据: `packages/extension-sdk/docs/extension-sdk-reference.md` permissions 子表；`apps/desktop/src-tauri/src/extension_security.rs::check_exec_program`（`manifest["tier"] != "trusted"` → 拒绝）
- `exec.programs`：程序名或绝对路径，**精确匹配**；JS 快速失败（`processCapability.ts`）+ Rust 磁盘 manifest 二次校验（`extension_exec.rs`）
- TOFU：trusted 扩展安装时用户批准（consent 弹窗列 exec.programs），integrity pin

## 2. `api.process.exec` 契约（trusted 主模块用）

- 签名: `exec(program: string, args?: string[], opts?: {cwd?}): Promise<{stdout, stderr, exitCode}>`
  - `packages/extension-sdk/src/extension.ts:300-318`
- Rust: `extension_exec`（`apps/desktop/src-tauri/src/extension_exec.rs`）—— `std::process::Command` 分离参数（无 shell、无注入面）、`spawn_blocking`、**等待退出一次性返回**、UTF-8 lossy、无超时、无取消
- Tauri invoke 无 30s 限制 → 长 curl 在 invoke 层安全

## 3. 工具弹窗架构（ExtensionToolApp，macOS pet-panel 式）

- `contributes.tools[]` `{id,title,icon,window:true,entry}` → `toolAdapter.ts` 注册 palette 命令 `extension.openTool.<ext>.<toolId>`（"Open: <title>"）→ `toolWindowStore.open` → Rust `open_extension_tool_window`
- 窗口: `extension-tool-panel`（tauri.conf.json 静态声明，`url: "/#/extension-tool"`，720×560 / min 280×240，NSPanel 悬浮、blur 自动隐藏、pin 常驻、⌘⇧F simple fullscreen、close 是 hide 不 destroy）
- 内容: `main.tsx` hash 路由 → `ExtensionToolApp`（apps/desktop/src/components/pet/ExtensionToolApp.tsx）:
  - builtin（`builtin:translation` / `builtin:inbox`）→ React 内容直渲染
  - 第三方扩展 → `<iframe sandbox="allow-scripts">` src=`folyn-extension://localhost/<extId>/<entry>`
  - 指纹（name+size+mtime fold）决定 iframe 重挂或复用（重装后自动刷新代码）
- 工具 payload 经 Rust `webview.eval` 注入 `window.__extensionToolOpen` + `CustomEvent`（Tauri 事件在此 webview 不可靠，probe-verified 2026-09-18）+ `get_last_extension_tool` 兜底

## 4. 工具弹窗 RPC 桥（fetch-RPC）

- 协议: iframe 内 `fetch('folyn-extension://localhost/<extId>/rpc', {method:'POST', body: JSON.stringify({method, params})})`
  - 默认 text/plain body = CORS simple request，无 preflight；响应带 `Access-Control-Allow-Origin: *`（opaque origin sandbox iframe 必需）
  - 成功: 200 `{result: <json>}`；失败: 200 `{error: "<string>"}`；超时: 504 `{"error":"rpc timeout"}`
  - **30s 超时**: `apps/desktop/src-tauri/src/extension_rpc.rs::handle_extension_rpc_request`（oneshot + `tokio::time::timeout(30s)`）→ 长任务必须 job+poll（先例: rpcBridge 的 `ai:chat` / `ai:chat-poll`）
- 链路: Rust URI handler → `extension-rpc-request` 事件（全局）→ **主窗口** `toolWindowRpcListener.ts` → `dispatchExtensionRpc(manifest, extensionId, method, params, resolvePath)`（rpcBridge.ts，与 sandbox iframe postMessage 桥同一条权限检查路径）→ `extension_rpc_respond` Tauri 命令回填
- 现有 RPC 方法: `fs:read/write/list`、`http:fetch`、`clipboard:read/write/read-image/write-image`、`dialog:confirm/open/save`、`vault:read-active/read-active-doc/read-binary/insert-content`、`ai:chat/chat-poll/pairs`、`env:get`、`storage:get/set`、`window:open` —— **无 process:exec**（本任务要加）
- manifest 在 dispatch 可用（`toolWindowRpcListener` 从内存 ExtensionHost 查询）→ tier + exec.programs 门禁可在 JS 层做

## 5. 各 RPC 依赖的 manifest 权限

- `storage:get/set` — 无门禁（`extensionStoragePrefix(extensionId)+key` 隔离）
- `clipboard:write` — `permissions.clipboard: true`
- `dialog:save` `{content}` — `permissions.dialog: true`；弹原生保存框并直接写绝对路径（自包含，fs 权限不需要）
- `dialog:confirm/open`、`fs:*`（fs.scope，相对插件数据目录 `~/.folyn/extensions-data/<id>/`）—— 参考

## 6. 扩展包工程惯例（extensions/* 兄弟包）

- `package.json`: `name: "@folyn/extension-<id>"`, private, type: module, scripts: build（node build.mjs）/ typecheck / test（vitest）
- `build.mjs`: esbuild；trusted 主模块 ESM（如 rich-text 用 `hostModules()` alias 不打包 react）；工具 HTML 走 IIFE（sandbox 模板惯例，`format:'iife'`，`target:'es2022'`）
- manifest `main` 根 manifest 写 `dist/index.js`，build 拷入 dist/ 时若已是 dist 相对则原样（sandbox 模板直接 "index.js"；rich-text root manifest 写 dist/index.js）—— **对齐所选模式，别两处不一致**
- 安装: `pnpm build` → Settings → Extensions → Install from folder… 选 `dist/`
- 测试: vitest；rpcBridge 有现成 `rpcBridge.test.ts`（apps/desktop），tokenizer/rpc 层测试放扩展包内

## 7. 结论（映射到本任务）

1. UI = 第三方工具 iframe（纯 DOM，无宿主 React；`prefers-color-scheme` 明暗 + `env:get` 覆盖）
2. 执行 = host 改动：`dispatchExtensionRpc` 新增 `process:exec`（job 模式立即返回 `{jobId}`）+ `process:exec-poll`（轮询取结果，规避 30s）
3. 门禁 = JS 层 `manifest.tier === 'trusted'` + `exec.programs.includes(program)`（Rust `extension_exec` 磁盘二次校验不改）
4. 复制 = `clipboard:write`；另存 = `dialog:save`；历史 = `storage:get/set` —— 均为现有 RPC
5. 分词器 = 扩展包内纯 TS 函数 + check.mjs 断言（引号/续行/转义/拒绝管道与变量）

## 8. folyn-extensions 仓库（~/project/folyn-extensions）—— 扩展代码归属地

### SDK exec 权限链路（已验证全通）

- `permissions.exec?: { programs: string[] }` 已在 SDK 类型（`packages/extension-sdk/src/types.ts:263-266`，可选字段，manifest 校验不拒绝）
- Rust `check_exec_program`（`extension_security.rs:559`）：trusted tier + 精确匹配
- 授权弹窗已支持：`extensionStore.ts` `readManifestConsent` 把 `exec.programs` 渲染为「运行本机程序：curl」
→ host 侧无需任何权限链路新增，只要 rpcBridge 新 RPC case

- 独立 git 仓库（branch main），是 Folyn 扩展店 catalog 仓库 + 扩展源码仓库：根 `catalog.json`（上架目录）+ `extensions/<id>/`（源码包）
- `extensions/` 现有包：ai-assistant（trusted，tools+pages）、diff-viewer（sandbox，tools）、paste-history（sandbox）、subscriptions / work-schedule（trusted，pages）
- 每包自含：`AGENTS.md`（扩展开发自含参考，写 manifest/build/tier 规则）、`CLAUDE.md`、`README.md`、`build.mjs`、`check.mjs`（部分包）、`manifest.json`、`src/`、`tsconfig.json`、`package.json`（npm 或 pnpm 混用）

### ai-assistant —— trusted + tool window 活模板（重点参考）

- `manifest.json`: trusted，`main: "dist/index.js"`，tools `[{id, title, icon, window:true, entry:"index.html"}]`；permissions 只开用到的（dialog/window/ai.chat）
- `src/index.ts`（14 行）：主模块 `ExtensionModule`，pages 映射 + activate 里 setApi —— 纯工具扩展可最小化为空对象
- `src/tool.ts`（820 行）+ `src/tool.html`（346 行）：工具弹窗，**照抄点**:
  - `const RPC_URL = 'rpc'` —— **相对路径**：跟随文档 URL 解析，macOS/Linux `folyn-extension://localhost/<id>/rpc`，Windows `http://folyn-extension.localhost/<id>/rpc`；绝对 folyn-extension:// URL 在 Windows WebView2 是未知 scheme，fetch 直接抛错（已踩坑，注释在 tool.ts:17-24）
  - `rpc(method, params)`：`fetch(RPC_URL, {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({method, params})})`，res.text() → JSON.parse → 非 ok / json.error 抛错；非 JSON 文本返回 `{response: text}`
  - **轮询先例**：`ai:chat` 返回 `{jobId}` → for(;;) { sleep 150ms; `ai:chat-poll {jobId}`；catch 重试 ≤3 次（宿主保活 job）→ 有 delta 就 patch → done 跳出 } —— process:exec 的 job+poll 循环直接照抄此模式
  - 主题：tool.html 内 `<script>` 用 `prefers-color-scheme` 种子 `data-theme`，启动后 `rpc('env:get', {})` 覆盖；CSS 是宿主调色板 token 级拷贝（[data-theme="light"]/[data-theme="dark"] 变量块）
  - storage：`rpc('storage:get', {key})` / `rpc('storage:set', {key, value})`，键名 `<ext>:<名>`（如 `ai-assistant:messages`）→ curl 用 `curl:history`
- `build.mjs`：两个 esbuild 入口 —— `src/index.ts` ESM（trusted 主模块，react alias 到 window.React shim，curl 无 react 依赖不需要）；`src/tool.ts` IIFE（工具弹窗，无 react alias）+ copy `src/tool.html` → `dist/index.html`；写 `dist/manifest.json`（root manifest `main: "dist/index.js"` → dist 内重写为 `"index.js"`，dist/ 可直接 Install from folder）
- `package.json`：`folyn-extension-curl` 同风格 name、private、type module、scripts（build/typecheck/clean）；devDeps: esbuild/typescript/folyn-extension-sdk —— **ai-assistant 里 SDK 写死了机器绝对路径（换机器即失效），新包改用相对路径 `file:../../../folyn/packages/extension-sdk`（folyn-extensions/extensions/<pkg>/ → 同级 folyn 仓库）**
- 测试惯例：`check.mjs` node:assert 零依赖脚本（diff-viewer 先例）—— 不引入 vitest

### 安装/发布流

- 开发：包目录 `npm run build` → Folyn Settings → Extensions → Install from folder… 选 `dist/`（重装后 fingerprint 变化 → iframe 自动重挂载新代码）
- 上架：`cd dist && zip -r ../<name>-<version>.zip .` → GitHub Release → 根 catalog.json 加条目（不在本任务范围）

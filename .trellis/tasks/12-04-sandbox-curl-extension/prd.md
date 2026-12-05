# sandbox extension: run curl commands

## Goal

为 Folyn 实现一个 curl 命令工具扩展：在 Folyn 的扩展工具弹窗中输入/粘贴 curl 命令，真实执行 curl 二进制并查看 stdout / stderr / exit code / 耗时，支持历史记录、复制、另存输出。用于 API 调试场景。

**第二轮增强（2026-12-05 用户四项全选）**：JSON 美化 + 响应着色、HTTP 状态码 + 耗时分解（-w 注入）、历史记录增强（过滤/顶置/元信息）、取消运行中的请求（host exec 契约新增 kill）。

**第三轮增强（2026-12-06，用户选定方案 A）**：stderr 静音 —— 注入 `-sS` 消除 curl 进度表噪音（prefs 开关默认开）。

**代码位置**（用户指定）：扩展代码放 **`~/project/folyn-extensions`** 仓库（`extensions/curl/` 子目录，独立 git 仓库，branch `main`）；host 改动（rpcBridge）仍在 folyn 仓库 `apps/desktop/`。

## Decision (ADR-lite)

**Context**: 用户想要「sandbox 扩展运行 curl」。调研发现 sandbox tier 无法执行本地程序（exec/net/web 均 trusted-only）。
**Decision**（用户选定）:
1. **B — trusted tier 真实执行 curl 二进制**（`permissions.exec.programs: ["curl"]`，安装时 TOFU 授权弹窗列出 exec 权限）。curl 全参数保真。
2. **UI 形态 — 独立工具弹窗**（`contributes.tools[]`，渲染于 `extension-tool-panel` 面板的 sandbox iframe，macOS 上是 pet-panel 式悬浮窗）。
3. MVP 增强：**历史记录 + 复制/另存输出**。
**Consequences**:
- 需要 host 改动：rpcBridge 新增 `process:exec` / `process:exec-poll` RPC（工具弹窗 iframe 无 Tauri API，只能走 RPC 桥；桥目前无 process:exec）。
- RPC 桥有 **30s 超时**（Rust `handle_extension_rpc_request`），长 curl 任务必须用 job+poll 模式规避（已有先例：`ai:chat` / `ai:chat-poll`）。
- exec 契约本身：无流式输出、一次性返回 stdout+stderr+exitCode（UTF-8 lossy）；第二轮新增 kill 取消能力（见「第二轮增强」#4）。

**Decision（第二轮，用户四项全选，2026-12-05）**:
1. **JSON 美化**：stdout 可 `JSON.parse` 时默认 pretty 视图 + token 着色，可切原文；不可解析则仅原文
2. **统计注入**：prefs 开关（默认开）+ 命令未含 `-w` 时 args 末尾追加 `['-w', <format>]`，唯一标记剥离，绝不污染展示/复制/另存内容
3. **历史增强**：条目加可选元字段（exit/http/耗时/ts），过滤 + 星标顶置（顶置不受 50 上限驱逐）
4. **取消**：Rust `extension_exec` 加可选 `exec_id`（注册 Child 句柄）+ 新命令 `extension_exec_kill`；JS `process:exec-cancel` 复用 jobId 作为 exec_id（单命名空间）；主模块 api.process.exec 路径（不传 exec_id）行为不变

**Decision（第三轮，2026-12-06，方案 A）**:
- **stderr 静音 = 注入 `-sS` + prefs 开关（默认开）**，而非客户端过滤。理由：curl 管道捕获时每秒写一整张进度表（TTY 下靠 \\r 原地刷新，管道里全堆在 stderr），而工具无流式输出，进度行零信息价值；`-sS` 是官方静音组合（`-s` 关进度表、`-S` 保留真实错误），stderr 内容天然干净，无需展示层剥离；客户端正则过滤脆弱且可能与真实错误交错误伤。开关默认开，想核对 curl 原始 stderr 时可关。

## Requirements

### 扩展（~/project/folyn-extensions/extensions/curl/，trusted tier）

**包结构与工程惯例照抄同仓库 `extensions/ai-assistant/`（trusted + tool window 活模板）**:
- `package.json`: `name: "folyn-extension-curl"`, private, type: module, scripts: build / typecheck / clean（npm，package-lock.json）；devDeps: `esbuild`、`typescript`、`folyn-extension-sdk`（`file:../../../folyn/packages/extension-sdk`，相对扩展包目录解析——别照抄 ai-assistant 里写死的机器绝对路径）；无 runtime 依赖
- `manifest.json`: id `curl`（同 diff-viewer 的 kebab 简id惯例），`tier: "trusted"`, `main: "dist/index.js"`（dist manifest 重写为 `index.js`，build.mjs 照抄）, `contributes.tools: [{id:"curl", title:"Curl", icon:"⌨"-style SVG, window:true, entry:"index.html"}]`
- `permissions`: `exec.programs: ["curl"]`（新增字段——照 SDK manifest 类型），`clipboard: true`, `dialog: true`，其余全关
- `src/index.ts`: 主模块 stub（`const module: ExtensionModule = {}; export default module;` —— 无 pages/commands，纯工具贡献）
- `src/tool.ts` + `src/tool.html`: 工具弹窗（**纯 DOM + IIFE bundle，无 React alias** —— 照 ai-assistant build.mjs 第二入口）
- `build.mjs`: esbuild 两入口 —— `src/index.ts` → `dist/index.js`（ESM，无依赖可打包）；`src/tool.ts` → `dist/tool.js`（IIFE）+ `src/tool.html` → `dist/index.html`；写 `dist/manifest.json`（main 前缀重写）
- `AGENTS.md` / `CLAUDE.md` / `README.md`: 照目录惯例每包一份
- 测试：`check.mjs`（node:assert 零依赖脚本，同 diff-viewer 惯例）覆盖 tokenizer 分词逻辑 —— 不引入 vitest

工具弹窗 UI（纯 DOM；主题照 ai-assistant tool.html：`prefers-color-scheme` 种子 + `env:get` 宿主主题覆盖 + token 级调色板拷贝）:

- 命令输入区：等宽 textarea，自动增高，多行粘贴支持；**命令输入支持 curl 语法高亮**（overlay 模式：透明 textarea 叠在着色 `<pre>` 上，见 highlight 需求）
- **语法高亮**（`src/highlight.ts`，纯函数 + check.mjs 断言）:
  - overlay 结构：wrapper（持有边框/背景/focus ring）+ 底层 `<pre class="cmd-hl">`（absolute inset 0，pointer-events:none）+ 顶层 textarea（背景/文字透明、caret 可见）
  - 字体/字号/行高/letter-spacing/tab-size/padding/white-space(pre-wrap)/overflow-wrap 两层必须完全一致；边框移到 wrapper（留在 textarea 会差 1px 导致换行错位）
  - 滚动同步：textarea scroll 时同步 pre.scrollTop/scrollLeft；trailing `
` 补一个空格防末行塌陷
  - 分类：首词 curl 关键字（acc 加粗）、HTTP 方法（-X 后的值，acc 加粗）、flag（-x/--xxx，purple）、字符串（'…'/"…"/$'…'，green）、URL（scheme:// 开头裸 token，acc）、JSON（字符串内容以 { 或 [ 开头时内嵌 key/number/bool 着色）、注释（#…，t3 斜体）、不支持的 shell 语法（$VAR、| & ; < > 裸写，red 提示会被拒）
  - 全部输出经 escapeHtml；高亮永不丢字符、永不高亮失败就崩（超长 >200k 字符退化为纯文本转义渲染）
- Run（⌘⏎ / Ctrl+Enter）→ 分词 → `process:exec` job → 轮询 → 展示
- 输出区：状态行（exit code 徽标 + 耗时 + 输出字节数）+ stdout / stderr 两个 tab（等宽 `<pre>`，超长截断 ~1MB + 提示）
- 运行中状态：loading 指示 + 已耗时计数 + 「停止」按钮（第二轮增强 #4；提示用户 pin 弹窗常驻）
- 复制按钮（stdout → `clipboard:write`）；另存按钮（stdout → `dialog:save {content}`）
- 历史记录（`storage:get/set`，key `curl:history`）：最近 50 条去重，点击回填并可重跑
- 错误处理：tier/权限拒绝、curl 不存在、分词不支持的 shell 语法 → 明确展示错误信息

**RPC 客户端（照抄 ai-assistant `src/tool.ts` 的 `rpc()` helper）**:
- **`RPC_URL = 'rpc'` 相对路径**（自动兼容 macOS `folyn-extension://localhost/...` 与 Windows `http://folyn-extension.localhost/...` —— 绝对 URL 在 Windows 上 fetch 直接抛错，已踩过坑）
- POST JSON `{method, params}`；响应 `{result}` / `{error}` 解析同 ai-assistant（含 HTTP 非 200 / 文本非 JSON 兼容）
- 运行循环照 ai-assistant 的 ai:chat 轮询模式：`process:exec` → `{jobId}` → 300ms 左右轮询 `process:exec-poll`，瞬时 fetch 失败重试 ≤3 次（宿主保活 job）

**分词器**（`src/tokenizer.ts`，纯函数 + check.mjs 断言）:
- 支持：`'…'` 字面引号、`"…"`（内部 `\"` `\\` 转义）、行尾 `\` 续行、空白分割、多行粘贴
- 拒绝并提示：`|` `&&` `;` `>` `<`（无 shell）、`$VAR` / `${VAR}`（不展开，提示）
- `$'…'` ANSI-C 引号：按字面处理（提示）
- 首 token 必须是 `curl`（exec.programs 精确匹配）；仅 URL 输入自动补 `curl`（nice-to-have）

### host 改动（apps/desktop）

- `rpcBridge.ts` `dispatchExtensionRpc` 新增两个 case（最小改动）:
  - `process:exec` `{program, args, cwd?}`：门禁 `manifest.tier === 'trusted'` + `manifest.permissions.exec.programs.includes(program)`（JS 快速失败，与 `processCapability.ts` 同语义）→ `invoke('extension_exec', {extensionId, program, args, cwd})` 以 job 模式异步启动，**立即返回** `{jobId}`
  - `process:exec-poll` `{jobId}`：返回 `{done, stdout?, stderr?, exitCode?, error?}`；job 完成且被取走后删除；Map 上限 64（驱逐最旧已完成 job）
  - Rust 侧不改（`extension_exec` 已有磁盘 manifest 精确二次校验 + tier 校验）
  - 安全论证：只给 trusted manifest 的工具弹窗 iframe 开 exec —— 与该扩展主模块已有的能力等价（同一安装目录、TOFU 同一信任域）；sandbox tier manifest 在 JS 层（tier 检查）与 Rust 层（`check_exec_program`）双重拒绝
- 测试：`rpcBridge.test.ts` 新增 process:exec cases（trusted+声明 → jobId+poll 结果；sandbox tier → 拒绝；未声明 program → 拒绝；poll 未知 jobId）

### 第二轮增强（2026-12-05，用户四项全选）

**1. JSON 美化 + 响应着色**（纯扩展侧，新建 `src/outputFormat.ts`，复用/抽取 highlight.ts 的 JSON token 构造）:
- 运行完成：stdout trim 后 `JSON.parse` 探测（≤1MB 且未被截断才探测；截断输出不探测）；成功 → 默认「美化」视图（`JSON.stringify(obj, null, 2)` + key/字符串/数字/布尔/null 着色，复用 tok-json-* 类），stdout tab 头 [美化|原文] 切换；解析失败 → 仅原文视图
- 美化输出经 escapeHtml；美化结果 >1MB 字符时退化为原文视图
- 偏好持久化：`curl:prefs`（`{prettyJson: boolean, stats: boolean}`，storage:get/set；写入失败不阻塞）
- 复制/另存 = 当前视图内容（美化视图复制美化文本）

**2. HTTP 状态码 + 耗时分解（-w 统计注入）**:
- 注入条件：`prefs.stats` 开（默认开）且分词产物未含 `-w`/`--write-out`（否则不注入，统计区显示「—」）
- 注入方式：argv 数组末尾直加 `['-w', <format>]`（无 shell 引号问题）；format = `\n\n@@CURL_TOOL_META@@{"http_code":%{http_code},"time_namelookup":%{time_namelookup},"time_connect":%{time_connect},"time_appconnect":%{time_appconnect},"time_starttransfer":%{time_starttransfer},"time_total":%{time_total},"remote_ip":"%{remote_ip}"}`
- 展示：状态行 HTTP 徽标（2xx 绿 / 3xx 蓝 / 4xx 黄 / 5xx 红 / 000 灰=未连通）+ chips（DNS/TCP/TLS/TTFB/总耗时，ms 显示；TLS 0 隐藏）；000 时 chips 仍显示（连接失败也有 time_*）
- stdout 剥离：展示/复制/另存一律以 `lastIndexOf('\n\n@@CURL_TOOL_META@@')` 截断（取最后出现，防响应体自带标记）；JSON 探测在剥离后进行
- 历史条目记录 httpCode；统计剥离逻辑为纯函数（如 `stripMeta(stdout)` + `parseMeta(stdout)`，check.mjs 断言：注入/剥离往返、已含 -w 不注入、000 响应、标记出现在响应体中部不误剥）

**3. 历史记录增强**:
- 条目结构：`{id, cmd, ts, exitCode?, durationMs?, httpCode?, pinned?}` —— 旧条目缺字段按可选渲染（无迁移）
- 渲染：命令单行省略 + 元信息 chips（exit / http / 耗时 / 相对时间 Intl.RelativeTimeFormat zh）
- 顶部过滤输入框（命令子串过滤，纯前端）
- 顶置：每条星标 toggle，顶置排前且不受 50 上限驱逐；未顶置 cap 50
- 存储键不变 `curl:history`

**4. 取消运行中的请求**（host 改动，跨两仓库）:
- **Rust（`extension_exec.rs`）**：
  - `extension_exec` 新增可选参数 `exec_id: Option<String>`：传入时把 spawn 出的 `Child` 注册进全局 registry（`Mutex<HashMap<String, (String /*owner*/, Arc<Mutex<Child>>)>>`），wait 完成后注销；不传 = 现行为（主模块 api.process.exec 路径不变）
  - 内部实现从 `Command::output()` 改为 `spawn()` + 两读线程收 stdout/stderr + `wait()`（语义等价，产出 Child 句柄；UTF-8 lossy 语义保持）
  - 新命令 `extension_exec_kill {extension_id, exec_id}`：registry 查找 + **owner extension_id 必须匹配** + `child.kill()`；已结束/不存在 → `Ok(false)`（幂等非错误）
  - 结果契约：被 kill 时 `exit_code: null` + `killed: true`（主模块路径永不出现）
  - `lib.rs` invoke_handler 注册新命令
- **JS（rpcBridge.ts）**：
  - `process:exec` 把 jobId 作为 `exec_id` 传入 `extension_exec`（单 id 命名空间，无需映射）
  - 新 case `process:exec-cancel` `{jobId}`：门禁同 process:exec（trusted + exec.programs）→ `invoke('extension_exec_kill', {extensionId, execId: jobId})` → 返回 `{cancelled: boolean}`（false=已结束/不存在）
  - kill 后 job 的 invoke promise 以 killed 结果 resolve → 现有 poll 循环自然拿到终态 `{done, stdout, stderr, exitCode: null, killed: true}`
- **扩展侧（tool.ts）**：运行中 Run 按钮变「停止」（点击 → process:exec-cancel）；终止后状态行「已取消」徽标；⌘⏎ 运行中不重复触发；取消后可立即重跑
- **测试**：rpcBridge.test.ts 新增 cancel cases（trusted+声明 → extension_exec_kill 被调；sandbox tier / 未声明 program → 拒绝；kill 返回 false → cancelled:false）

### 第三轮增强（2026-12-06，stderr 静音）

**背景**：用户实测反馈「stderr很乱」——管道捕获下 curl 进度表（`% Total % Received …` 每秒一张）全堆在 stderr；工具无流式输出，进度行零信息价值。用户选定方案 A：注入 `-sS` + prefs 开关（默认开）。

- **注入函数**（`outputFormat.ts` 纯函数，与 `injectStatsArgs` 同套路）：`hasUserSilent(args)` —— token 为 `-s`、`--silent`（含 `=` 形式）、`--no-progress-meter`、或短旗标簇含 `s`（如 `-sSL`/`-sS`）时视为已静音；`injectSilentArgs(args, prefs)` —— `prefs.silentProgress` 开且未静音时返回 `args + ['-s', '-S']`（拷贝，不改原数组），否则原样拷贝
- **与统计注入正交**：两者独立判断、各自追加（顺序无关，curl 均认）；互不干扰剥离逻辑（`-sS` 改变的是 curl 写不写进度，stdout 无标记无需剥离）
- **prefs**：`curl:prefs` 增第三键 `silentProgress: boolean`，默认 `true`；旧存量 prefs 缺键按默认补齐；tool.html 偏好区加第三个开关「静音进度表」；写失败不阻塞
- **注入不可见原则**（同 -w）：命令展示、历史条目、复制/另存一律用用户原文，不携带注入痕迹
- **保守误判方向**：token 级检测无法区分 `-d` 的值（如 `-d -s`）——误判为「已静音」只导致不注入（进度噪音回来），绝不注入出错误命令；可接受
- **check.mjs 断言**：默认注入 `-sS`；prefs 关不注入；已含 `-s`/`-sSL`/`--silent`/`--no-progress-meter` 跳过；与统计注入叠加时 argv 形如 `[...原, '-w', FMT, '-s', '-S']`；注入函数不改原数组（纯函数）

## Acceptance Criteria

- [ ] `npm run build`（~/project/folyn-extensions/extensions/curl）产出 `dist/`（manifest + index.html + index.js + tool.js），通过 Settings → Extensions → Install from folder 安装成功
- [ ] 安装时 TOFU consent 弹窗列出 exec: curl
- [ ] 命令面板搜 "Curl" 打开工具弹窗（或 pet-panel 入口）
- [ ] 输入 `curl https://httpbin.org/get` 运行后展示 JSON body、exit 0、耗时
- [ ] 带 header/data 的 POST 正确执行（如 httpbin.org/post）
- [ ] 多行粘贴（Copy as cURL 带 `\` 续行）正确分词执行
- [ ] `curl nonexistent.invalid` → stderr + 非 0 exit 展示
- [ ] `curl -F … --resolve … -x …` 等 curl 原生参数原样传递（无解析丢失）
- [ ] 历史：执行过的命令出现在历史列表，点击回填
- [ ] 输入 `curl -X POST -H 'Content-Type: application/json' -d '{"a":1}' https://x.io` 时各部分按分类着色，且高亮层与 textarea 文字逐字符对齐（无错位/换行一致）
- [ ] 输入含 `$URL` 或 `|` 的命令时对应字符以错误色标示（运行时会被拒绝的先行提示）
- [ ] `# 注释`行灰色斜体
- [ ] IME 输入、选区、光标在透明 textarea 上可见可用；⌘A 全选仍正常
- [ ] check.mjs 对 highlightCurl 断言：字符零丢失（原文经去 span 后恒等）、分类正确、HTML 转义正确（< > & 引号）
- [ ] 复制：stdout 进剪贴板；另存：dialog:save 弹出并写入文件
- [ ] sandbox tier manifest 调 process:exec 被拒绝（单测覆盖）
- [ ] rpcBridge 新 case 有单测；tokenizer 有 check.mjs 断言（引号/续行/转义/拒绝管道）
- [ ] typecheck + 相关测试绿（两个仓库各自绿）

### 第二轮验收

- [ ] stdout 为 JSON（httpbin /get）→ 默认美化视图 + 着色，可切原文，复制/另存与当前视图一致
- [ ] 不可解析输出无美化切换；截断输出不探测不美化
- [ ] `curl https://httpbin.org/status/404` → 404 黄色徽标 + 耗时 chips，stdout 无 @@CURL_TOOL_META@@ 残留
- [ ] 命令自带 `-w` 时统计区「—」不注入；prefs.stats 可关
- [ ] `curl https://httpbin.org/delay/10` → 点「停止」→ 已取消徽标、不再等待；取消后立即可重跑
- [ ] 历史条目显示 exit/http/耗时/相对时间 chips，过滤框生效，星标顶置不受 50 上限驱逐
- [ ] 旧格式历史条目（无元字段）正常渲染不报错
- [ ] check.mjs 新增断言：stripMeta/parseMeta 往返、已含 -w 不注入、000、标记在响应体中部不误剥、JSON 美化着色零丢失
- [ ] rpcBridge cancel 单测绿；Rust 改动语法正确（目测 + 需要时 cargo check -p 单 crate）

### 第三轮验收

- [ ] `curl https://httpbin.org/get` 运行后 stderr tab 干净（无 `% Total …` 进度表堆叠）；成功时 stderr 为空或仅真实诊断信息
- [ ] `curl https://nonexistent.invalid` → 仍然能在 stderr 看到 curl 的真实错误（`-S` 保留）
- [ ] 命令自带 `-sSL` 时不会重复注入；prefs「静音进度表」关掉后重跑 → stderr 又出现进度表（退路可用）
- [ ] 偏好区三个开关（美化 JSON / 统计 / 静音进度表）均持久化，重启工具窗后保持
- [ ] check.mjs 新增 injectSilentArgs/hasUserSilent 断言全绿

## Definition of Done

- ~/project/folyn-extensions/extensions/curl `npm run build` + `tsc --noEmit` + `node check.mjs` 通过
- apps/desktop typecheck + rpcBridge.test.ts 通过
- 手动验收：安装扩展 → 跑真实 curl 命令全链路 OK（历史/复制/另存/错误路径）

## Out of Scope

- 流式输出（stdout 实时滚动）—— exec 契约无流式，属 host 大改
- 工具内实时进度条（下载进度可视化）—— 需要 Rust poll 带增量输出 + 流式 UI，另开任务
- cwd 选择器、环境变量注入
- 从 Markdown 代码块一键运行 curl
- Windows/Linux 工具窗口形态差异验证（跟随现有 ExtensionToolApp 行为）
- 响应二进制内容处理（UTF-8 lossy 展示原始字节流）
- （第二轮已纳入原 Out of Scope 项：取消、输出区 JSON 美化与着色）

## Technical Approach

### 架构（已验证）

```
~/project/folyn-extensions/extensions/curl (trusted)      ← 扩展代码（独立仓库）
  ├─ manifest.json     tools[].entry=index.html, exec.programs=["curl"], clipboard, dialog
  ├─ dist/index.js     主模块 stub（activate no-op；trusted loader 需要 main）
  └─ dist/index.html + tool.js
        │  fetch POST 'rpc' (相对路径 → folyn-extension://localhost/curl/rpc)
        ▼
apps/desktop (folyn 仓库)                                        ← host 改动
  extension-tool-panel 窗口 (ExtensionToolApp) 内 <iframe sandbox="allow-scripts">
        │  URI handler → extension-rpc-request 事件 → 主窗口 toolWindowRpcListener
        ▼
  dispatchExtensionRpc (rpcBridge.ts)  ★新增 process:exec / process:exec-poll（job 模式）
        │  invoke('extension_exec')  ← 30s RPC 超时用 job+poll 规避
        ▼
  Rust extension_exec  (磁盘 manifest 二次校验 + std::process::Command 分离参数，不改)
```

- RPC 响应 shape：200 `{result}`（成功）或 `{error}`（字符串）；504 `{"error":"rpc timeout"}`（>30s 未 respond —— job+poll 规避点）

### 扩展包结构（照 ~/project/folyn-extensions/extensions/ai-assistant/）

```
~/project/folyn-extensions/extensions/curl/
  package.json    folyn-extension-curl, private, npm（package-lock.json）
  tsconfig.json   （照 ai-assistant）
  build.mjs       esbuild: src/index.ts → dist/index.js (ESM)；src/tool.ts → dist/tool.js (IIFE)
                  + copy src/tool.html → dist/index.html + 写 dist/manifest.json（main 重写）
  check.mjs       node:assert 零依赖自检（tokenizer 分词断言）
  AGENTS.md / CLAUDE.md / README.md   （照目录惯例）
  manifest.json
  src/
    index.ts       主模块 stub: ExtensionModule 空对象
    tool.ts        工具弹窗 UI（纯 DOM：rpc helper + 输入/输出/历史/复制另存）
    tool.html      入口 HTML（内嵌主题 CSS，照 ai-assistant）
    tokenizer.ts   curl 命令分词器（纯函数）
```

- 安装：包目录 `npm run build` → dist/；Folyn Settings → Extensions → Install from folder… 选 dist/
- 提交：两个仓库分开提交（folyn-extensions 提交扩展包；folyn 提交 rpcBridge host 改动）

## Technical Notes

- 关键文件（已调研）:
  - `apps/desktop/src/services/extension-host/rpcBridge.ts` — dispatchExtensionRpc，新 case 落点
  - `apps/desktop/src/services/extension-host/processCapability.ts` — api.process.exec 的 JS 门禁语义（照抄到 RPC case）
  - `apps/desktop/src/services/extension-host/toolWindowRpcListener.ts` — 工具弹窗 RPC 分发（manifest 可用 → tier 检查可行）
  - `apps/desktop/src-tauri/src/extension_exec.rs` — Rust exec（第二轮改为 spawn+registry+kill，见第二轮增强 #4；同步更新 process-exec-contract.md spec）
  - `apps/desktop/src-tauri/src/extension_rpc.rs` — RPC 桥 30s 超时（job+poll 规避依据）
  - `apps/desktop/src/components/pet/ExtensionToolApp.tsx` — 工具弹窗宿主（iframe sandbox、pin/maximize/close、blur 自动隐藏；pin 后可长期常驻——长 curl 场景提示用户 pin）
  - `apps/desktop/src/store/toolWindowStore.ts` + `toolAdapter.ts` — tools 贡献点注册（palette "Open: Curl"）
  - `extensions/rich-text/` — 兄弟扩展包结构参考（package.json/build.mjs/manifest 惯例）
  - `packages/create-folyn-extension/template/sandbox/` — iframe HTML + esbuild IIFE 惯例
- 面板窗口规格：720×560 默认、280×240 最小、可缩放、blur 自动隐藏（pin 可常驻）→ UI 布局按紧凑弹窗设计
- 历史存储：`storage:get/set`（`extensionStoragePrefix(extensionId) + key`，无权限门禁）
- `dialog:save` RPC 自包含（弹原生对话框 + 写绝对路径）；`clipboard:write` 需 clipboard 权限 —— manifest 都已声明
- 分词器注意：浏览器「Copy as cURL」产物常含 `$'…'`、`--data-raw $'…'`、多行 `\` 续行 —— 解析要覆盖，变量展开不做（提示）
- 明暗主题：`prefers-color-scheme` 种子 + `env:get` RPC 覆盖（ai-assistant 先例）
- **SDK file: 依赖路径**：ai-assistant 的 `folyn-extension-sdk` 写死了旧机器绝对路径（换机器即失效），新包用相对路径 `file:../../../folyn/packages/extension-sdk`（按 folyn-extensions 与 folyn 同级检出解析，不绑定机器）
- **两个交付物**：host 改动在 folyn 仓库（rpcBridge + 测试）；扩展包在 ~/project/folyn-extensions 仓库 —— 实现代理需同时编辑两个仓库的文件；提交时分开
- ai-assistant 是最完整的参考实现：rpc() helper、轮询重试、主题注入、storage 键名风格（`ai-assistant:xxx` → 我们用 `curl:history`）、build.mjs 双入口、dist manifest 重写

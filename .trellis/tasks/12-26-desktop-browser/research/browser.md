# Mira 功能与 Folyn 现状

## 功能分界

- [Mira 的浏览器预览说明](https://mira.pro/writing/zh/claude-code-codex-browser-chrome)将“正在运行的页面”定义为本地开发服务。终端也能启动服务，页面关掉后服务可以继续运行。不能用最近打开的标签页代替。
- [Mira 更新日志](https://mira.pro/changelog/zh)列出标签、书签、历史和 Chrome 登录状态同步。未披露具体实现，不能据此推断它使用哪种浏览器内核。
- [Mira Computer Use](https://mira.pro/docs/zh/computer-use)区分内嵌浏览器、独立浏览器与 Chrome 扩展。复用日常 Chrome 的已登录页面可以走扩展授权。独立浏览器的一次性导入与持续同步是不同能力。

## 仓库基线

以下路径相对 apps/desktop。

| 位置 | 现状与约束 |
| --- | --- |
| src/services/externalLinks.ts | 按用户设置打开内部或外部链接，切换页面还涉及文档导航历史。 |
| src/services/editorIoService.ts、src/store/editorStore.ts | openBrowserTab 默认 Google，openWebTab 按初始 URL 去重，恢复时从路径重建标识。需要让独立新标签拥有稳定身份。 |
| src/components/file-types/web/WebViewer.tsx | 原生子视图缓存、隐藏、回收和加载错误处理已存在。输入框只读，复制与外部打开使用初始路径。切换文档时组件可以卸载，原生页仍存活。 |
| src-tauri/src/commands/webview_commands.rs、browser_commands.rs | 已有导航命令。加载完成事件发送初始地址，需跟踪真实导航结果。新窗口链接目前原页打开。 |
| src/components/file-types/web/ChromeImportBanner.tsx | macOS 由用户点击导入，要求已有可用原生页面。纯本地新标签尚无该页面。不能放置无效按钮或承诺同步书签和历史。 |
| src/components/terminal/TerminalView.tsx、src/components/ai/AiPanel.tsx | 终端输出与 CLI 工具结果分属两条通道。日志中的 URL 仅是候选，不能证明服务存活、来源归属或授权。 |

## 实现风险

- 服务列表按工作区与来源归属隔离。优先使用受管进程的监听状态，不扫描设备端口，不因网页文本或模型提到了 URL 就自动访问。无法确认时只提供用户主动打开的链接。
- 普通浏览、允许智能体读页、允许智能体操作页面是不同权限。导航到新站点、接管、会话结束和关闭页面均需重新判断授权。
- 地址栏提交、子视图完成事件、后台导航与会话恢复应共用同一个当前地址。新标签页只显示本地内容，避免发起隐式网络访问。

## CLI 桥接

复用进程级配置与现有 tiny_http。仅在本轮启动回环地址上的 MCP 端点，使用随机令牌认证，拒绝浏览器 Origin。CLI 从环境变量取令牌。参考 [Codex MCP](https://developers.openai.com/codex/mcp/)、[Claude CLI](https://code.claude.com/docs/en/cli-reference)、[Claude MCP](https://code.claude.com/docs/en/mcp)、[MCP 传输约定](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)。撤销仅针对 Folyn 浏览器工具，不改变 CLI 原有本机权限。

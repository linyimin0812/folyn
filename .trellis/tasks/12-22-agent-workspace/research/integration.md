# 调研记录 · 交互界面和协议选择

基线为 Folyn `c6a63715`，核对日期 2026-12-22。此记录用于实现前复查，验收以同目录上一级的 prd.md 为准。没有在用户机器上启动 CLI、读取个人会话或验证账号。

## 可选方案与证据

| 方案 | 证据 | 对 Folyn 的意义 |
|---|---|---|
| 原生 TUI | [Orca Chat UI](https://orca.dev/docs/agents/native-chat) 描述 Terminal 和已有的 terminal-backed chat，后者能回到同一终端。[xterm.js 安全指南](https://xtermjs.org/docs/guides/security/) 说明输出跨入 DOM 的信任边界。 | 用 PTY 保留原有键盘、选择器和登录。不要抓屏猜测授权请求，不把输出当 HTML。 |
| 协议驱动对话 | [Orca Chat UI](https://orca.dev/docs/agents/native-chat) 的结构化会话可以通过新会话接续。[Codex App Server](https://developers.openai.com/codex/app-server/) 支持 stdio、线程、轮次、审批。 | 对话需要准确标注工具与等待状态。Codex 作为首个双向审批适配器。不要把一次性 JSON 输出当成交互协议。 |
| 跨厂商协议或原生 SDK | [ACP 架构](https://agentclientprotocol.com/get-started/architecture) 提供客户端与 Agent 的标准协议。[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/user-input) 的 canUseTool 只收到前序规则未决的调用。 | 优先复用已安装 CLI。不能推断所有 CLI 支持 ACP，也不能保证 SDK 回调覆盖所有操作。Claude 的 SDK 若要引入独立运行时，需先验证打包、凭据、授权范围和平台成本。此交付不增加该依赖。 |

## 代码核对及实现风险

- `packages/cli-adapter/src/registry.ts` 注册六个产品家族、七个 id。两个 Qoder 条目共享实现但配置必须分离。逐项核对各 Adapter 的实际参数构造函数，不能只信 description。
- `apps/desktop/src/components/ai/{AiPanel,ChatInput,AgentCliTag}.tsx`、`adapterManager.ts` 中发送、技能查询、标签和缓存都依赖全局或激活项。只给 store 加字段无法隔离。
- `apps/desktop/src/store/aiSessionPersistence.ts` 使用 `loadedVaultId`，`utils/sessionStorage.ts` 将同级除 _meta.json 外所有 JSON 视为对话。新增工作区数据需与该枚举隔离。
- `utils/fileWatcher.ts` 的 paused 是布尔值，`store/diffReviewStore.ts` 仅能投影单个文件，`store/aiFileChangeActions.ts` 拒绝时可能回写旧文本。并发下需要独立审阅记录并在回写前复核。
- `apps/desktop/src-tauri/src/commands/terminal_commands.rs` 以 id 复用 PTY 并广播输出和退出。现有 `services/extension-host/terminalCapability.ts` 也是消费者。新工作区终端需由唯一所有者接收事件。
- 对每个发布目标留存脱敏的 CLI 名、版本、平台、安装形态、能力、实测结果。协议命名、CLI 选项和 OS 包装脚本以该版本帮助、协议 schema 和合成实测为准。未知项不得标为通过。

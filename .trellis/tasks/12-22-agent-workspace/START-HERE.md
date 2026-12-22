# 交付给 DeepSeek 的启动说明

解压包包含一个以仓库根为起点的 Trellis 规划目录。在另一份 Folyn 源码中使用时，将该目录放到对应路径。若已存在同名任务，先比较差异，保留在途修改。当前仓库已包含任务时，无需重新导入。

## 可直接发送给实现者

> 请在 Folyn 仓库内实现「多 CLI 工作空间」。先读根目录 AGENTS.md、.trellis/workflow.md 以及 .trellis/tasks/12-22-agent-workspace/prd.md。使用现有规划任务，确认基线差异，按 Trellis 流程在开始开发时激活该任务。按 §11 从 M1 开始，逐阶段实现到 M6，每阶段保持可运行，按 §12 补测试并在 acceptance.md 填入真实结果和证据。从 M1 即支持独立代码仓库、普通文件夹和知识库。不得强制创建 Vault。优先验证 Claude 与 Codex 并发时互不串话、权限真实生效、旧事件不影响新轮次。保留 Rig 模型聊天、普通终端、只读外部历史和已有特性 Agent。不要将模拟测试写成真实 CLI 验收。遵守仓库限制，不做整仓编译或构建，不接触无关在途修改。未完成项列出阻塞条件，继续其余能做的工作。最后按 §13 交付变更范围、实际测试结果、CLI 能力矩阵和未验证项。

## 文件分工

- [prd.md](prd.md) 是需求、方案与验收条件的唯一正文。
- [acceptance.md](acceptance.md) 用于逐项填写结果和真实 CLI 版本。
- [research/integration.md](research/integration.md) 记录协议选择、已核对的风险和资料来源。
- task.json、implement.jsonl、check.jsonl 供仓库 Trellis 流程使用。任务处于 planning，尚未开始开发。

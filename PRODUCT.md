# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

个人知识工作者与开发者共用同一批重度用户：他们在日常工作中整理资料、写笔记、管理自己的日程，同时习惯用 CLI AI 代理（Claude Code、Codex、Gemini、Opencode、Pi、Qoder）干活。他们要在一个桌面应用里同时完成「记下来、找得到、让 AI 动手」三件事，并且不愿把资料交给云端。

## Product Purpose

Folyn 是一个本地优先的桌面知识工作区。每个项目或笔记集合放在一个独立的 Vault 里，数据留在本机；一个编辑器内处理 Markdown、富文本、白板、ER 图、思维导图、图表等格式；并把外部 AI 代理直接接进编辑器与应用内终端。成功的标准是：用户不必在多款工具之间搬运文件，也不必在云端与本地之间做取舍，就能把资料整理成可复用的知识。

## Positioning

三件事叠在一起、邻家产品难以同时抄走：Vault 级隔离（切换 Vault 等于切换整个工作区，无账号、无云）、本地优先的数据归属（设备即唯一真相来源），以及把外部 CLI 代理当作一等公民接入编辑器与终端——而不是自建封闭代理或把 AI 绑在某个模型厂商上。

## Operating Context

- 桌面应用（Tauri 2，macOS / Windows）。安装包未签名，首次启动会被系统拦截，用户需按 README 说明手动放行。
- 日常在 Vault 内工作：Markdown 及各类图表、结构化文件、通用预览都在同一窗口完成。
- 开发者会在应用内终端里运行 CLI 代理，让它读取与修改当前文档，避免切窗口。
- 活动采集扩展记录当天的窗口切换、文件变更、GitHub 活动与 webhook 事件，用户在时间线与关系图上回看，并生成日 / 周 / 月报作为 Vault 笔记。
- 桌面宠物 Cloudia 常驻，推送日程提醒与任务变更通知，点击可直接对话；工作日程与 Vault 内容无关，切换 Vault 后保持不变。
- 首启语言常为中文；README 提供英、简中、日、法、德、西六种语言。

## Capabilities and Constraints

- 多 Vault 隔离；每个 Vault 独立的笔记、附件与扩展配置。
- 多格式编辑：Markdown（含 Button / Callout / Card / Tabs / Timeline / Steps / Grid / FilePreview / StatusTag / Collapsible 等容器扩展）、富文本、CSV、JSON、markmap 思维导图、dbml ER 图、drawio 架构图、excalidraw 手绘白板、graphviz、plantuml、mermaid。
- 通用预览：Office 文档、音视频、压缩包、电子书、演示文稿与绘图。
- 内置六种 CLI 代理适配器；切换代理即切换模型供应商，无厂商锁定。
- 应用内终端；语音输入（当前仅 macOS）；内置翻译。
- 版本历史：Versionable File 的 Version Snapshot 与 Version Index，存放在 `~/.folyn/vaults/<vaultId>/versions/`。
- 扩展系统：微内核 + 扩展 SDK，富文本、DBML、文件预览、活动采集均以扩展形式交付，支持第三方扩展。
- 技术结构：Tauri 2 + React 前端；monorepo，应用在 `apps/desktop`，扩展在 `extensions/*`，共享包在 `packages/*`。

## Evidence on Hand

- `README.md` 及五个语言版本的 README，描述用户可见的完整能力清单。
- `docs/assets/screenshots/` 下的真实界面截图（Vault 切换等）。
- `CONTEXT.md`：领域术语表，定义 Vault、主题、原始资料、来源引用、版本快照、Versionable File 等词及其不应混用的近义词。
- `docs/` 下的设计与重构文档，以及 `extension-system.SPEC.md`、`Folyn-Extension-System-Refactor-Technical-Design.md`。
- 已确认没有必须保留的品牌、无障碍或视觉约束：后续设计工作不从这些方面继承限制。

## Product Principles

1. 本地优先：数据留在设备上，不登录云端也能完整使用。
2. Vault 即工作区：隔离优先于便利，切换 Vault 是一次整块的上下文切换。
3. 不锁定代理：外部 CLI AI 代理是一等公民，用户可自由更换供应商。
4. 一个编辑器装下所有格式：能原地做的事，不另开窗口、不导出到别的工具。
5. 扩展优先于内建：新能力走扩展 SDK，主程序保持微内核。

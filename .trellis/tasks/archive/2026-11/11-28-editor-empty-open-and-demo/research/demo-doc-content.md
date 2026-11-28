# 示例文档内容主稿（zh）与翻译指南

服务对象：`apps/desktop/src/assets/examples/demo.{zh,en,ja,es,de,fr}.md`（Vite `?raw` 导入）。
本文件是 zh 主稿的权威版本；其余 5 语种由实现阶段按「翻译规则」从本稿派生。

## zh 主稿（demo.zh.md）

> 注意：文内 ``` 围栏在真实文件里是普通 markdown 围栏；本文件为展示原样保留。
> 文档首部的引导语要点明「可直接编辑、自动保存」——这是试用示例的核心承诺。

```markdown
# 示例项目文档 · Aurora 内容平台

> 这是一份 Folyn 示例文档：左侧编辑，右侧实时预览，修改自动保存。
> 试着改一段文字，或者把下面某张图的节点名换掉，右侧会立刻重新渲染。

## 项目概览

| 项 | 内容 |
| --- | --- |
| 项目 | Aurora 内容平台 |
| 周期 | 2026 Q1 – Q2 |
| 状态 | 迭代中 |
| 团队 | 4 后端 · 2 前端 · 1 设计 |

## 系统架构

```mermaid
flowchart LR
    C[客户端] --> GW[API 网关]
    GW --> A[文章服务]
    GW --> B[搜索服务]
    A --> DB[(PostgreSQL)]
    A --> S[对象存储]
    B --> ES[(Elasticsearch)]
```

## 核心链路 · 发布一篇文章

```mermaid
sequenceDiagram
    autonumber
    actor U as 作者
    participant E as 编辑器
    participant G as 网关
    participant A as 文章服务
    U->>E: 点击「发布」
    E->>G: POST /articles
    G->>A: 创建文章
    A-->>G: 201 Created
    G-->>E: 发布成功
    E-->>U: 显示已发布
```

## 里程碑

```mermaid
gantt
    title 2026 上半年
    dateFormat YYYY-MM-DD
    section 基础
    需求梳理     :done, a1, 2026-01-06, 10d
    编辑器 MVP   :done, a2, after a1, 14d
    section 搜索
    索引管道     :active, b1, 2026-02-02, 20d
    全文检索     :b2, after b1, 15d
    section 发布
    灰度上线     :c1, 2026-04-01, 10d
```

## 文章状态机

```mermaid
stateDiagram-v2
    [*] --> 草稿
    草稿 --> 审核中: 提交
    审核中 --> 已发布: 通过
    审核中 --> 草稿: 驳回
    已发布 --> 已下线: 下线
    已下线 --> [*]
```

## 待办

- [x] 网关限流
- [ ] 搜索结果高亮
- [ ] 移动端离线缓存

## 再试试

- 把光标放到任意一行，右侧预览会同步滚动（cursor-sync）
- 双击预览里的词会选中文本
- 这份文件保存在 `~/.folyn/examples/folyn-demo.md`，关掉标签后可随时再点「试用示例」打开
```

## 翻译规则（en/ja/es/de/fr 派生）

1. **散文全译**：标题、副标题、引导块、表格表头与内容、待办项、「再试试」列表 — 自然翻译，保留轻快语气。
2. **Mermaid 关键字不译**：`flowchart`、`sequenceDiagram`、`gantt`、`stateDiagram-v2`、`autonumber`、`actor`、`participant`、`dateFormat`、`section`、`done`/`active`、`after`、箭头语法。
3. **Mermaid 标签译**：节点显示文本（`C[客户端]` → `C[Client]`）、`title`、状态名、消息文本、transition 标签、gantt 任务名。Unicode 标签合法。
4. **结构逐段对应**：六份文件段落顺序、图表数量（4 个 mermaid 块）、表格行数保持一致，便于回归比对。
5. **专有名词**：Aurora 内容平台 → "Aurora content platform" / 「Aurora コンテンツプラットフォーム」等，按语言惯例；PostgreSQL / Elasticsearch 不译。
6. **`~/.folyn/examples/folyn-demo.md` 路径字面量不译**。

## 校验要点（写完 6 份后）

- 每份含 4 个 mermaid fence（flowchart / sequenceDiagram / gantt / stateDiagram-v2 各一）
- gantt 的 `dateFormat` 行、日期字面量格式不变
- 表格 2 列 5 行；任务列表 3 项（1 done + 2 open）
- 首行是一级标题；引导块（> 引用）紧跟其后

# 示例项目文档 · Aurora 内容平台

> 这是一份 Folyn 示例文档。你可以在排版后的内容中直接编辑，修改会自动保存。
> 试着改一段文字，或者编辑下方某张图的源码，结果会在原位置更新。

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

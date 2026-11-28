# Sample Project Doc · Aurora Content Platform

> This is a Folyn sample document: edit on the left, see the live preview on the right, and changes save automatically.
> Try rewriting a paragraph, or rename a node in one of the diagrams below — the preview re-renders instantly.

## Project Overview

| Item | Detail |
| --- | --- |
| Project | Aurora Content Platform |
| Timeline | 2026 Q1 – Q2 |
| Status | In iteration |
| Team | 4 backend · 2 frontend · 1 design |

## System Architecture

```mermaid
flowchart LR
    C[Client] --> GW[API Gateway]
    GW --> A[Article Service]
    GW --> B[Search Service]
    A --> DB[(PostgreSQL)]
    A --> S[Object Storage]
    B --> ES[(Elasticsearch)]
```

## Core Flow · Publishing an Article

```mermaid
sequenceDiagram
    autonumber
    actor U as Author
    participant E as Editor
    participant G as Gateway
    participant A as Article Service
    U->>E: Click "Publish"
    E->>G: POST /articles
    G->>A: Create article
    A-->>G: 201 Created
    G-->>E: Published
    E-->>U: Show published
```

## Milestones

```mermaid
gantt
    title 2026 H1
    dateFormat YYYY-MM-DD
    section Foundations
    Requirements          :done, a1, 2026-01-06, 10d
    Editor MVP            :done, a2, after a1, 14d
    section Search
    Index pipeline        :active, b1, 2026-02-02, 20d
    Full-text search      :b2, after b1, 15d
    section Release
    Staged rollout        :c1, 2026-04-01, 10d
```

## Article State Machine

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> InReview: Submit
    InReview --> Published: Approve
    InReview --> Draft: Reject
    Published --> Offline: Take offline
    Offline --> [*]
```

## To-do

- [x] Gateway rate limiting
- [ ] Search result highlighting
- [ ] Mobile offline cache

## Try More

- Put the cursor on any line and the preview scrolls in sync (cursor-sync)
- Double-click a word in the preview to select the text
- This file is saved at `~/.folyn/examples/folyn-demo.md` — after closing the tab, click "Try Example" to reopen it anytime

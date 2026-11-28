# Fix CI: pet search results ref handle type mismatch

## Goal

CI `apps/desktop build`(`tsc -b`)在 master 上失败:

```
src/components/pet/PetPanelApp.tsx(1019,13): error TS2322:
Type 'RefObject<PetPanelSearchResultsHandle>' is not assignable to
type 'LegacyRef<PetPathSearchResultsHandle> | undefined'.
  Types of property 'completeSelection' are incompatible.
    Type '(() => void) | undefined' is not assignable to type '() => void'.
```

修复 ref 类型标注使构建恢复绿色。**纯类型修复,零行为变更。**

## Root Cause

- PetPanelApp 的 `<main>` 按 pathMode 二选一渲染:
  - `pathMode` → `<PetPathSearchResults ref={searchResultsRef} />`(L1019)
  - 普通搜索 → `<PetPanelSearchResults ref={searchResultsRef} />`(L1028)
  - **同一个 ref 服务两个组件**
- ref 声明(L127):`useRef<PetPanelSearchResultsHandle>(null)`
- `PetPanelSearchResultsHandle.completeSelection` 是 **可选**(`?()`)——设计如此:普通结果组件不实现它,输入框的 Tab/→ 处理只在 path mode 下调用(PRD 11-28-open-external-path,docblock 已注明)
- `PetPathSearchResultsHandle.completeSelection` 是 **必选**——path 组件总是实现,且 `PetPathSearchResults.test.tsx` L220 直接非可选调用 `ref.current!.completeSelection()`
- React `RefObject<T>` 对 T 协变:`RefObject<PetPanelSearchResultsHandle>` 赋给要求 `RefObject<PetPathSearchResultsHandle>` 的 prop,需要 `PetPanelSearchResultsHandle → PetPathSearchResultsHandle` 可赋值——可选方法不可赋给必选方法 → TS2322

引入于 `5c377ae9`(feat: open external files/folders by typed path in command palette and pet search)。本地会话按仓库规则不跑全项目 tsc,只有 CI 暴露。

## Fix(唯一方案,类型层面必然)

把共享 ref 的泛型换成**更富的 handle** `PetPathSearchResultsHandle`——它是 `PetPanelSearchResultsHandle` 的结构超集(必选方法满足可选方法),`RefObject<PetPathSearchResultsHandle>` 对两个 `ref=` 落点都可赋值:
- → `<PetPathSearchResults>`:精确匹配 ✓
- → `<PetPanelSearchResults>`:`PetPathSearchResultsHandle → PetPanelSearchResultsHandle` 可赋值(必选→可选)✓

**精确改动,仅 `apps/desktop/src/components/pet/PetPanelApp.tsx` 三处:**

1. import:从 `'./PetPanelSearchResults'` 的导入中删掉 `type PetPanelSearchResultsHandle`(保留组件导入)
2. import:往 `'./PetPathSearchResults'` 的导入中加 `type PetPathSearchResultsHandle`
3. L127:`const searchResultsRef = useRef<PetPathSearchResultsHandle>(null);`

**保持不动:**
- L995 / L1005 的 `searchResultsRef.current?.completeSelection?.()` 可选链调用——运行时普通结果组件确实没有该方法(类型现在声称必有,但 `?.` 仍是正确的运行时防护;TS 允许对必选成员可选链)
- 两个 handle 接口定义、两个组件、它们的测试(接口结构重复是 docblock 注明的有意设计)

## Acceptance Criteria

- [ ] PetPanelApp.tsx 类型自洽:`useRef<PetPathSearchResultsHandle>(null)` 同时满足 L1019 与 L1028 两个 `ref=` 落点(协变论证如上)
- [ ] 行为回归:`PetPanelApp.test.tsx`、`PetPathSearchResults.test.tsx`、`PetPanelSearchResults.test.tsx` 全绿
- [ ] 除 PetPanelApp.tsx 外零文件改动
- [ ] CI 上 `tsc -b` 通过(由用户 push 后 CI 验证;本地不跑全项目构建)

## Definition of Done

- 上述 AC 全部满足
- 无 spec 更新需求(纯类型标注修正,无新契约;type-safety.md 既有规则已覆盖)

## Out of Scope

- 合并两个 handle 接口为一个共享类型(结构区分是有意的:optional-on-shared-interface 的设计已写进 docblock)
- 本地跑全项目 tsc / pnpm build(仓库规则禁止;CI 是最终验证者)
- 顺带重构 pet 搜索的其他部分

## Technical Notes

- CI 报错只有这一条 TS2322(tsc -b 每项目报告全部诊断,无其他潜伏错误)
- handle 定义位置:`PetPanelSearchResults.tsx` L57-67 / `PetPathSearchResults.tsx` L76-82
- `PetPathSearchResultsHandle` docblock(L73-75)自述:"Mirrors PetPanelSearchResultsHandle (plus completeSelection, optional on the shared interface so both components satisfy it)"——与本次修复方向一致
- `PetPanelSearchResultsHandle` 在全仓只有 PetPanelApp.tsx L21/L127 两处引用(grep 验证),改类型不产生涟漪

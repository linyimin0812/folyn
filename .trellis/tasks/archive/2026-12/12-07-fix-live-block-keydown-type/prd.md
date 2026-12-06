# fix: live code block keydown listener Event type breaks CI tsc

## Goal

CI (`pnpm --filter @folyn/desktop... build` → `tsc -b`) fails on `apps/desktop/src/editor/extensions/MarkdownLiveBlocksExtension.ts` after commit `7486e432`. Restore a green build with a minimal, cast-free type fix.

## CI errors

```
src/editor/extensions/MarkdownLiveBlocksExtension.ts(257,22): error TS2339: Property 'isComposing' does not exist on type 'Event'.
src/editor/extensions/MarkdownLiveBlocksExtension.ts(257,60): error TS2345: Argument of type 'Event' is not assignable to parameter of type 'KeyboardEvent'.
```

No other errors are reported — the rest of the project type-checks clean; fixing this line unblocks CI.

## Root cause

`BlockPreviewWidget.toDOM` declares:

```ts
const display = doc.createElement(preview.block ? 'div' : 'span');
```

so `display: HTMLDivElement | HTMLSpanElement` (union from `createElement` with a union tag). At line ~256:

```ts
display.addEventListener('keydown', (event) => {
  if (!event.isComposing && runScopeHandlers(view, event, 'live-code-block')) event.preventDefault();
});
```

Calling the generic `addEventListener<K extends keyof HTMLElementEventMap>` overload on a **union receiver** does not specialize `K`; TypeScript falls back to the non-generic `addEventListener(type: string, listener: (ev: Event) => any)` overload, so `event: Event`. `Event` has no `isComposing` and is not assignable to `runScopeHandlers`'s `KeyboardEvent` parameter.

Why it slipped: local verification ran vitest + lint only (whole-project `tsc -b` is deliberately not run on this machine per project rules); vitest does not type-check. CI's `tsc -b` caught it.

## Fix (single line, no casts)

Narrow inside the listener with `instanceof` — the DOM event for `'keydown'` is always a KeyboardEvent at runtime:

```ts
display.addEventListener('keydown', (event) => {
  if (event instanceof KeyboardEvent && !event.isComposing && runScopeHandlers(view, event, 'live-code-block')) event.preventDefault();
});
```

`event instanceof KeyboardEvent` narrows `Event` → `KeyboardEvent` for both `event.isComposing` and the `runScopeHandlers(view, event, ...)` argument. Do not use `as KeyboardEvent` or annotate the parameter as `KeyboardEvent` (contravariance against the `(ev: Event) => any` overload would produce a new error).

## Requirements

- The keydown listener on the rendered code block display keeps its exact behavior: skip during IME composition, run `runScopeHandlers(view, event, 'live-code-block')`, preventDefault only when handled.
- No behavior change; type-level fix only.

## Acceptance Criteria

- [ ] `tsc -b` for apps/desktop passes on CI (no `Event`-typed keydown listener remains).
- [ ] `npx vitest run apps/desktop/src/editor/EditorView.markdownLive.test.tsx apps/desktop/src/editor/extensions/MarkdownLiveBlocksExtension.test.ts` from repo root stays green (55 tests).
- [ ] No `as` casts introduced.

## Out of Scope

- Any refactor of `display`'s declaration (e.g., splitting the ternary) — the `instanceof` guard is the minimal fix.
- Other union-receiver `addEventListener` call sites unless they fail to type-check (CI reports none).

## Technical Notes

- File: `apps/desktop/src/editor/extensions/MarkdownLiveBlocksExtension.ts` (~line 256–258).
- `runScopeHandlers` is from `@codemirror/view`: `(view: EditorView, event: KeyboardEvent, scope: string) => boolean`.
- Introduced by `7486e432` (delete rendered code blocks + Mod-a scoping).

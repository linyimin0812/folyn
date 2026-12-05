# Global search: opening a result lands on the matched line

## Goal

Clicking a result in the global search panel (⌘+Shift+F) must land the reader **on the matched line** — preview scrolled to it, or editor cursor selecting the matched text — instead of showing the top of the file. Today the click fires a 100ms-delayed `setCursorPosition` that is a visual dead path in every mode.

## What I already know (code recon)

* `GlobalSearchPanel.handleResultClick` (apps/desktop/src/components/search/GlobalSearchPanel.tsx): `closePanel()` + `openFile(path, name).then(() => setTimeout(() => setCursorPosition(line, 1), 100))`.
  * Why it's dead: `setCursorPosition` writes **runtime-only** cursor state (status bar / cursor-sync source) plus a **400ms-debounced** persist onto the active tab record (consumed only at editor **mount** via `initialCursorLine`). It never scrolls an already-mounted editor, and existing `.md` files open in **preview mode** by default where none of it is consumed → user stays on page 1.
* `SearchResult` (searchStore.ts): `filePath, fileName, lineNumber, lineContent, matchStart, matchEnd` — `matchStart/matchEnd` are column offsets within the line, exactly what the editor jump needs for a FindBar-parity selection.
* `WorkArea.handleFindNavigate` already owns the routing this feature needs:
  * markdown + visible preview → `scrollPreviewToDocLine(line)` via `docLineNavBridge` (module-level claim/release; the **active** MarkdownPreview claims via `usePreviewActive()`), fallback direct `navigateToDocLine` walk.
  * otherwise → `scrollEditorToLine(line, { focus, colStart, colEnd })` (CodeMirror selection + `EditorView.scrollIntoView`; `editorRef` is a `FolynEditorHandle` with `getView()`).
* **Gap in the bridge scroller**: `MarkdownPreview.scrollToSourceLine` (the bridge claimant's fn) handles *chunk-mount* staging for windowed docs (`pendingFindLineRef` + `mountVersion` re-trigger) but **not the async markdown parse**: called on a fresh open before any `[data-source-line]` content exists, `navigateToDocLine` walks nothing and silently dead-ends. The parse is async (unified pipeline; the find-marks effect already keys on `parsedState`).
* `PreviewPane`/`editorViewState` already have the pending-slot pattern for reader navigation: `pendingNavRestore` (single slot, path-keyed, `requestPreviewNav`/`consumePreviewNav`, consumed when the matching tab activates). Same shape fits a "jump to source line" request, but it must be **WorkArea-consumed** (the routing lives there), not PreviewPane-consumed.
* Retry precedent: PreviewPane's anchor restore polls `navigateToHeadingId` on a rAF loop capped at `NAV_ANCHOR_WAIT_MS = 3000`.
* React effect ordering: child effects run before parent effects — on tab activation MarkdownPreview's bridge claim lands **before** WorkArea's effects, so a WorkArea consumer effect sees the claim already established when content is present.
* Machine constraint: no whole-project builds/`tsc -b`; targeted `npx vitest run --project desktop <file>` only.

## Requirements

1. **Rewrite the click handler** (`GlobalSearchPanel.handleResultClick`): drop `setCursorPosition` + `setTimeout` entirely. After `openFile` resolves, write a pending doc-line jump slot (path-keyed) carrying `lineNumber` + `matchStart`/`matchEnd`.
2. **New slot in `editorViewState`** (mirroring `pendingNavRestore` semantics): `pendingDocLineJump: { path: string; line: number; colStart?: number; colEnd?: number } | null` + `requestDocLineJump(...)` + `consumeDocLineJump()`; a new request supersedes a pending one; the slot never lingers forever (the consumer consumes it on success or gives up after a cap).
3. **WorkArea consumes the slot**: an effect keyed on `[pendingDocLineJump, activeTab]` — when the active tab's path matches, route exactly like `handleFindNavigate`:
   * markdown + visible preview + preview container → `scrollPreviewToDocLine(line)`; retry (rAF loop, ~3000ms cap) while it returns `false` (preview pane not yet mounted/claimed); on `true`, consume the slot (the scroller then owns mount/parse timing internally).
   * otherwise (edit mode) → wait (same retry loop) until `editorRef.current?.getView()` exists, then `scrollEditorToLine(line, { focus: true, colStart, colEnd })` (selection spans the matched text — FindBar parity; focus ON since no find input to keep focus in), and consume the slot.
   * On cap exhaustion: consume and give up (bounded staleness; also covers the version-history-diff edge where no editor/preview is on screen).
   * If the active tab moves away mid-retry: cancel the frame; the slot survives (path-keyed) and a later activation of a matching tab re-arms the jump.
4. **Make the bridge scroller reliable on fresh opens** (`MarkdownPreview.scrollToSourceLine`): when the async parse has not yet rendered any `[data-source-line]` content, hold the line in `pendingFindLineRef` and run the walk when the parse lands — extend the walk layout effect to also key on the pipeline state (`parsedState`, alongside `mountVersion`), same hold contract as the existing chunk-staging path. Non-chunked/already-mounted targets keep walking immediately.
5. **Comment truthfulness**: the `editorViewState` header comment still credits `GlobalSearchPanel` as a `setCursorPosition` writer — update it (the panel no longer writes cursor state).

## Acceptance Criteria

* [ ] Search a term, click a result for a **not-yet-open** `.md` → tab opens (preview mode) and the preview scrolls to the matched line, not the top. Works even when the async parse is slow (jump lands after content renders).
* [ ] Click a result whose file is **already open**: preview mode scrolls to the line; edit mode places the cursor with a selection spanning the matched text and scrolls it into view; split mode scrolls the preview (FindBar parity).
* [ ] The slot is consumed on success or after the retry cap — a later unrelated open of the same file does not jump to a stale line.
* [ ] `GlobalSearchPanel` no longer calls `setCursorPosition`.
* [ ] Tests (targeted vitest, project desktop):
  * slot semantics: supersede + consume (store unit test)
  * retry helper (if extracted, findEligibility.ts precedent): retry-until-success, cap give-up, frame cleanup on unmount
  * GlobalSearchPanel click wiring: openFile called with path/name, slot written with line/cols, no cursor write (mock `editorIoService`)
  * WorkArea consumer routing where the existing `WorkArea.find.test.tsx` harness allows; MarkdownPreview scroller parse-pending hold where an existing preview test harness allows

## Definition of Done

* Targeted tests added/updated and green; no whole-project build/typecheck run.
* Doc comments updated where behavior changed (editorViewState header, scroller contract comment).
* Conventional commit for the fix.

## Out of Scope (explicit)

* Extending global search beyond `.md` files.
* Landing flash / persistent highlight of the matched line in the preview (follow-up if wanted).
* Scroll-hold after the jump (late image loads can drift the line — same exposure FindBar jumps already accept; escalate only if it bites).
* Pet-panel search open-jump (the slot design would serve it; separate wiring task).
* FindBar (⌘F) behavior — unchanged.
* Unifying the three search UIs.

## Technical Approach (summary)

Pending-slot + WorkArea retry consumer + scroller parse-await:

* `store/editorViewState.ts` — `pendingDocLineJump` slot + `requestDocLineJump`/`consumeDocLineJump` (supersede semantics; latest navigation wins).
* `components/search/GlobalSearchPanel.tsx` — click handler rewrite (openFile → then → requestDocLineJump).
* `components/work-area/WorkArea.tsx` — consumer effect routing like `handleFindNavigate` with capped rAF retry; extract the retry core into a small testable helper (e.g. `work-area/docLineJump.ts`, `findEligibility.ts` precedent) if it stays thin.
* `components/file-types/markdown/MarkdownPreview.tsx` — `scrollToSourceLine` parse-pending hold + walk effect keyed on `parsedState`.
* Tests alongside each.

## Root cause addendum (post first impl round — user still reports no jump)

Full paper-trace of the shipped chain (handler → slot → WorkArea consumer → bridge → scroller → walk → scrollIntoView) verified correct link by link; tests (70) green. The bug lives **after** the jump lands:

* **The scroll-hold controller in PreviewPane clobbers the jump.** The restore layout effect (`lastShownIdRef` + `applyScrollHold`) runs at pane activation and holds `.prev-body` scrollTop for `RESTORE_HOLD_MS = 1500ms`, re-forcing the activation position every rAF. The jump lands 100–300ms into that window → `scrollIntoView` sets scrollTop=N, the hold's next frame drags it back. The user sees the top (or the parked pane's old position).
* Two broken activation paths:
  1. **Fresh open (dev only)**: React 18 StrictMode runs mount effects twice (setup → cleanup → setup). Setup 1 consumes the `isMount` signal (`lastShownIdRef`), so setup 2 misreads the same mount as a *reshow* → `saved = bodyRef.current?.scrollTop = 0` → `applyScrollHold(0)`. In production (single setup: isMount + undefined → early return) fresh opens are fine — which is exactly why the FindBar never tripped this (no fresh mount) and why the tests missed it (RTL `render` doesn't wrap in StrictMode → no double-invoke → no hold).
  2. **Already-open parked tab (prod too)**: activation flip → legit reshow → `applyScrollHold(parkedScroll)` → jump dragged back to the old reading position.
* Why FindBar jumps survive: they run on the already-shown tab (no activation → no hold), and typing in the find input fires `keydown` → `READER_INPUT_EVENTS` releases the hold early. The search click happens **before** the hold registers its listeners → hold runs the full window.

**Fix (PreviewPane, surgical — amends the "pendingNavRestore 内部不可动" constraint: the nav-restore machinery itself stays untouched, but the activation hold path is where this feature's clobber lives):**

1. **Idempotency key**: track the last `(activeTab.id, active)` restore key at the top of the effect; when unchanged, skip — this neutralizes the StrictMode mount double-invoke misread (spurious `hold(0)` on every fresh open in dev). Key updates on every run including the `!active` early return, so park/reactivate cycles still re-arm the reshow logic.
2. **pendingDocLineJump priority skip**: after the nav-restore priority branch, read `useEditorViewStateStore.getState().pendingDocLineJump`; when it targets this tab's path, set `lastShownIdRef.current` and return without any hold — the jump's scroll is the reader's intent and owns the position. Timing is safe: `openFile`'s `set({activeTabId})` and `requestDocLineJump` land before React's scheduler flush → one commit → the slot is pending when the restore effect runs (both fresh-mount and parked-reactivation paths).

**Regression tests must run the REAL chain**: new integration test file (no `docLineNavBridge` mock, no `DummyPreview` for markdown preview mode) rendering `<StrictMode><WorkArea/></StrictMode>` with the real PreviewPane + real MarkdownPreview, patching `Element.prototype.scrollIntoView` to a sentinel scrollTop, asserting the body's scrollTop lands and **stays** (pre-fix: the hold resets it → red).

## Technical Notes

* Files inspected: GlobalSearchPanel.tsx, WorkArea.tsx, PreviewPane.tsx, editorViewState.ts, searchStore.ts, MarkdownPreview.tsx, docLineNavBridge.ts, headingNav.ts, markdown-preview.css.
* `findUiStore.close()` semantics, FindBar i18n zh, IME guard conventions — untouched this task.
* Editor-mode jump persists cursor position automatically: `scrollEditorToLine` dispatches a selection, the editor's update listener writes cursor state through the normal pipeline.
* Recent commit chain for style reference: `1bd78970` (fix(editor): find bar enter commits the match and closes), `58fe813a`, `de8fdc95`, `80f78a9f`, `28e90117`.

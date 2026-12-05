# Extend in-document find (⌘F) to other text files

## Goal

⌘F in-document find currently only works on markdown tabs. All text files
opened in the built-in CodeMirror editor (the `code` fallback type —
`.txt`, `.ts`, `.py`, `.conf`, … — plus `unsupported-text`) should support
the same ⌘F FindBar: query, count, prev/next, match highlights in the
editor, and jump-to-match.

## What I already know (code recon)

* Entry gate — `WorkArea.tsx` ~line 356: `findEligible = !!activeTab &&
  activeTab.fileType === 'markdown' && !showVersionHistoryDiff`. ⌘F handler
  is document-level keydown (ctrl/meta + f); `findUiStore` keeps per-tab
  open state + query.
* The whole find machinery below the gate is **editor-generic**:
  - `FindBar` (file-types/markdown/FindBar.tsx): input + count + prev/next
    + result list; jumps via `onNavigate(line, {colStart, colEnd})`.
  - `findInDoc(content, query)`: line-level case-insensitive substring
    matches with markdown extras (heading/directive-container context via
    `computeOutlineSource` — a cheap per-line regex scan; returns empty
    headings/spans on non-markdown text, degrades gracefully).
  - `scrollEditorToLine(line, {colStart, colEnd})`: CodeMirror
    `EditorView` selection + scrollIntoView — works for any shell editor.
  - `findMarks` prop chain `WorkArea → EditorPane → FolynEditor`
    (mark decorations, all matches tinted, current stronger) — generic.
* `FolynEditor` (the shell CodeMirror editor for `code` type files) has NO
  search of its own — ⌘F is a no-op there today. Meanwhile json / html
  custom CodeMirror editors have their own CM search panel
  (`searchPanelState.ts`) — different mechanism, out of scope.
* Mode resolution: `activeMode = getMode(handler, viewMode)`;
  `showCodeMirror = activeMode?.kind === 'shell-editor'`;
  `showCodeMirrorInSplit` for the split left pane. `code` handler: edit =
  shell-editor, preview = CodeFileViewer (highlight.js read-only),
  defaultMode edit. `unsupported-text`: defaultMode preview, split has
  hidden shell-editor left.
* Jump routing `handleFindNavigate`: preview branch (docLineNavBridge /
  `navigateToDocLine`, `data-source-line` based) is markdown-specific;
  editor branch is generic.

## Requirements

1. ⌘F opens the shared FindBar when the active tab shows a shell-editor
   CodeMirror pane, i.e. eligibility becomes:
   `!!activeTab && !showVersionHistoryDiff && (fileType === 'markdown' || showCodeMirror || showCodeMirrorInSplit)`.
2. For non-markdown tabs, jumps always land in the editor (cursor + scroll,
   selection spanning the match) — the preview branch is gated to
   markdown tabs.
3. FindBar result rows for non-markdown docs show just `{line} 行` context
   (no 「文档开头 › …」 breadcrumb, no hidden-container notes) — via a
   new `docKind: 'markdown' | 'text'` prop from WorkArea.
4. Editor match marks (tint + current) work unchanged for code tabs.
5. Count spacing polish (user feedback, two rounds): (a) when the bar
   opens with an empty query, the hit-count span must not render;
   (b) once a query exists, the count must hug the input — the reserved
   `min-width: 40px` on `.md-find-count` is removed and the flex-grown
   input absorbs the freed space (VS Code-style tight row). Width jitter
   when the digit count changes while stepping is accepted (tabular-nums
   keeps digits equal-width).
6. Enter commits the search (user feedback, round 3): pressing Enter in
   the find input jumps to the CURRENT match and closes the bar — it must
   NOT step to the next match. Stepping stays on ↑/↓, Shift+Enter (prev),
   and the prev/next buttons. The commit jump resolves the LIVE query
   (the 120ms debounce may not have flushed the last keystrokes — fast
   typing + immediate Enter must land on the final query's match;
   a stale index clamps into range). Enter with no matches just closes.
   A focused result row's Enter likewise jumps to that row and closes;
   row CLICK still previews without closing (multi-result browsing).

## Acceptance Criteria

* [ ] Open a `.txt` / `.ts` / `.conf` file (code editor), press ⌘F → FindBar
      opens, typing matches, count + prev/next buttons + ↑/↓ stepping work.
* [ ] Enter in the find input jumps to the CURRENT match and closes the
      bar (editor regains focus); it does NOT step to the next match.
      Fast typing + immediate Enter lands on the final query's match
      (debounce flush). No matches + Enter closes without jumping.
      Shift+Enter still steps to the previous match.
* [ ] Matches are highlighted in the editor; the current match is stronger;
      stepping moves the selection (spans the match) and scrolls.
* [ ] Esc closes the bar and returns focus to the editor; per-tab query
      persistence works across tab switches while the bar stays open —
      close forgets the query (pre-existing markdown semantics, unchanged
      for this task; Chrome-style close-retention would be a follow-up).
* [ ] Markdown behavior is unchanged (edit / split / preview modes, preview
      jumps, heading-context rows).
* [ ] Code tab in preview mode (CodeFileViewer): ⌘F no-op (no editor on
      screen) — same as before.
* [ ] ⌘F fresh open (empty query): `.md-find-count` is not in the DOM —
      no blank strip right of the input; it appears after the first
      keystroke (count or `0/0`), hugging the input (no reserved gap).
* [ ] Targeted tests pass (FindBar / WorkArea find tests updated).

## Definition of Done

* Tests added/updated (FindBar docKind rendering; WorkArea eligibility)
* Lint / typecheck green
* Spec/journal updated if a convention emerges

## Out of Scope (explicit)

* json / html custom editors' own CM search panels (unchanged).
* Find inside code PREVIEW mode (CodeFileViewer) — no editor on screen.
* Find in inline custom editors (Excalidraw, rich-text, csv viewers…).
* Replacing/harmonizing the three existing search UIs.
* FindBar i18n (currently hardcoded zh — kept consistent).
* Vault-wide content search (Cmd+Shift+F) and its `.md`-only scope.

## Technical Notes

* `apps/desktop/src/components/work-area/WorkArea.tsx` — findEligible,
  handleFindNavigate, FindBar mount (~lines 344–410, 620–645).
* `apps/desktop/src/components/file-types/markdown/FindBar.tsx` —
  contextLabel / result row context.
* `apps/desktop/src/components/file-types/markdown/findInDoc.ts` — generic
  matcher; known edge: pure ```/~~~ fence lines are skipped when searching
  for the fence marker itself (markdown semantics; negligible for code).
* `apps/desktop/src/store/findUiStore.ts` — per-tab open/query state.
* `apps/desktop/src/components/editor/EditorView.tsx` — findMarks
  decorations (generic CodeMirror).

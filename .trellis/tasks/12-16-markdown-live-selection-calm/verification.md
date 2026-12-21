# Verification

## Targeted tests

```
pnpm exec vitest run --project desktop \
  apps/desktop/src/editor/extensions/MarkdownLivePreviewExtension.test.ts \
  apps/desktop/src/editor/extensions/MarkdownLiveBlocksExtension.test.ts \
  apps/desktop/src/editor/extensions/MarkdownLiveTableExtension.test.ts \
  apps/desktop/src/editor/extensions/markdownLiveContainers.test.ts \
  apps/desktop/src/editor/extensions/markdownLiveSourceReveal.test.ts \
  apps/desktop/src/editor/EditorView.markdownLive.test.tsx \
  apps/desktop/src/components/work-area/WorkArea.find.test.tsx \
  apps/desktop/src/components/work-area/EditorPane.fullscreen.test.tsx \
  apps/desktop/src/components/work-area/EditorPane.markdownRail.test.tsx
```

9 files, 174 tests passed, including with file-level parallelism. The suite
also runs in isolation. `test/setup.desktop.ts` now supplies jsdom's missing
`Range.getClientRects` fallback so an asynchronous CodeMirror measurement can
no longer outlive a file-local shim as an unhandled error (checked against
`MarkdownPreview.selection.test.tsx` and the live block suite).

## WebKit (Playwright WebKit 2370, Vite harness `apps/desktop/.dev/live-full-surface.tsx`)

- Built a fixture with a table, callout container, fenced JS block and display
  formula. A real pointer drag from the paragraph above the table to the line
  below the math block kept all four rendered widgets mounted, left their
  top/height and `scrollTop` unchanged, showed no raw source, and marked all
  four with `.cm-live-selected`.
- Select All with the CM selection layer active and with a real drag both show
  the same uniform selection veil. The patchy result initially seen came from
  the native DOM selection mirror: CodeMirror's `hideNativeSelection` only
  covers `.cm-line`, while block widgets sit outside it. Hiding native
  selection across `.cm-content` (and re-enabling it only inside a focused
  widget) removed the patchwork. Selection inside a focused rendered code block
  remains visible.
- Light/dark checks: selected text, table, callout, code block and formula all
  share the same selection ink; widget actions (`编辑源码`, menu, code actions)
  stay above the veil. Unfocused selection only changes tone, not geometry.
- Table menu → 编辑源码 shows raw table source and 预览表格;
  preview restores the grid. Code and container source actions show raw Markdown
  in place; nested widgets are suppressed while the whole source slice is open.
- Marker check: a keyboard-placed caret inside `**bold words**` reveals quiet
  mono markers; a pointer click or a range selection keeps `**` hidden and
  keeps the rendered bold. A keyboard caret in a heading reveals a compact mono
  marker instead of a headline-sized `#`.
- Focus/blur and switching source/rendered surfaces left widget identity intact;
  no page errors.

## Chromium (Playwright, local Chrome 159)

Repeat Select All on the table/container/code/math fixture: all four widgets
stay rendered, four selection veils apply, raw source stays hidden, no page
errors.

## Follow-up: pointer click stability

- Pointer clicks on a heading, `**bold words**`, a link and the table grid no
  longer flip markers on: rendered text, widget geometry, `scrollTop` and the
  CodeMirror selection all stayed unchanged. Marker reveal now requires a
  keyboard transaction (`select`) or an explicit format command
  (`input.format`); the link formatting command reveals `](url)` and selects
  the URL placeholder for typing, then pointer placement hides it again.
- A real table cell click still opens the draft textarea, the cell caret
  resolves to the clicked character offset, and CodeMirror selection and
  scroller position remain untouched. Cell mousedown/click now cancels native
  focus/scroll/navigation and makes CodeMirror reject the event; the draft
  input and restored cell focus use `preventScroll`.
- Keyboard navigation still reveals markers as designed (a mouse click on a
  heading kept `Review`; ArrowLeft then changed it to `# Review`; clicking away
  returned it to `Review`).
- Full App harness (`live-full-surface.html`, WorkArea mounted) check: select
  a paragraph, click several table cells, type in a cell and jump to another
  cell — all table widgets, the editor DOM, `scrollTop`, the stored CodeMirror
  selection and the status line stayed stable.
- Chromium (Chrome 159) repeated the heading and table-cell click check:
  heading stayed `Review` with zero syntax spans, the cell draft opened with
  `scrollTop: 0`, and CodeMirror selection stayed on the previously clicked
  caret.

## Not run

No whole-project build or TypeScript project build (repository instruction:
the user builds manually). No native app launch.

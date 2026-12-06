# Root cause: invisible selection on live code/quote lines (Mod-a bug)

## Symptom (user report, evolved)

1. `command+A不能全选，也不能选中内容` (in a code block, Cmd+A selects nothing)
2. After the (unrelated) mousedown `stopPropagation` fix: `command+A光标会移动到最后一行，再次command+A会选中代码块之外的内容`

## Diagnosis chain

- Playwright WebKit repro (`/tmp/cm-repro`) with a faithful copy of
  `BlockPreviewWidget` + `selectCodeBlock` keymap: **all flows work correctly**
  (click → focus display → Mod-a → `[22,49]`; second press → doc-wide
  `[0,71]`). Ran both `control` and `nofix` (no mousedown listener) variants —
  identical, correct. So the widget/keymap/focus machinery and WebKit itself
  are NOT the bug; the earlier "focus stealer" theory is dead.
- Key reinterpretation of symptom ②: "cursor moves to the last line" is what a
  WORKING block selection looks like when the selection highlight is
  INVISIBLE — the caret (drawn by `cm-cursorLayer`, z-index 150, always
  visible) sits at the selection head = the closing fence. Second press guard
  `main.from === range.from && main.to === range.to` then falls through to
  `selectAll` — which highlights everything EXCEPT the invisible-highlight
  lines → "选中代码块之外的内容". Symptom ① is the same invisibility described
  differently.

## Root cause (proven)

CodeMirror `drawSelection()` paints selection rectangles in
`.cm-selectionLayer` at **z-index -1** inside `.cm-scroller`
(`position: relative; z-index: 0` = the stacking context). Layer order formula
in @codemirror/view 6.41 `LayerView.setOrder`:
`zIndex = String((this.layer.above ? 150 : -1) - pos)`.

CSS painting order: an in-flow element's own `background` paints ABOVE any
negative-z-index layer. Live-mode source lines painted OPAQUE backgrounds on
the line itself:

- `.cm-live-code-source { background: var(--rd-fill) … }` (light `#f6f7f9`,
  dark `#1d1f24`)
- `.cm-live-quote { background: var(--rd-acc-soft) … }` (light `#f3f6fd`, dark
  `#1b1f2a`)

→ selection rectangles under those lines are completely covered. The app's own
`index.css:258` `.cm-activeLine:not(.cm-live-quote, .cm-live-code-source)
{ background: transparent !important }` shows this occlusion class was known
for activeLine (transparent to protect the selection) but the code/quote line
fills were exempted to keep the reading-UI look — hiding the selection on
those lines.

## Fix (CSS-only, this task)

`apps/desktop/src/styles/markdown-preview.css`:

- `.cm-live-code-source` / `.cm-live-quote` lines: `position: relative`,
  no line background/border; surface (background + borders + radii) painted on
  `::before { content: ''; position: absolute; inset: 0; z-index: -2 }`.
  Border variants (`cm-live-code-start/end`, quote first/last radii) moved to
  `::before` selectors. Paddings compensated with calc() (+1px per 1px border,
  +3px quote left border) so text offsets are pixel-identical.
- `.md-preview` (reading view) rules untouched — no selection layer there.

`apps/desktop/src/index.css`:

- Dropped the `:not(.cm-live-quote, .cm-live-code-source)` exclusion from the
  activeLine-transparency rule: with line fills gone, the exclusion would let
  CM's own `.cm-activeLine` semi-transparent tint paint on live quote/code
  lines (verified in jsdom: computed `rgba(204, 238, 255, .267)`) — a
  line-level background that again paints above the selection layer.

Spec contract recorded in
`.trellis/spec/desktop/frontend/markdown-rendering.md` → Gotchas →
"Live line surfaces must paint below CM's selection layer".

## Why the mousedown fix earlier was orthogonal

The display `mousedown` `stopPropagation` only stops document-level listeners
(menus' outside-click close). CM never processes widget-internal mousedowns
(`eventBelongsToEditor` + `ignoreEvent` default true) — repro-verified both
with and without the listener. Kept as-is (harmless; also keeps native
double-click word selection inside rendered code intact).

## Residual known ceilings

- Inline code chip / math token backgrounds still paint above the selection
  layer over their small inline box (CM drawSelection design) — accepted.
- Clicking rendered code no longer closes open menus (mousedown
  `stopPropagation` side effect) — accepted, cosmetic.

## Verification

- `npx vitest run apps/desktop/src/editor/EditorView.markdownLive.test.tsx` →
  26/26; `apps/desktop/src/editor/extensions/MarkdownLiveBlocksExtension.test.ts` →
  29/29.
- User visual check pending: light + dark, caret-in-block first Cmd+A (block
  visibly selected incl. fences), second Cmd+A (whole doc incl. block), quote
  lines during select-all.

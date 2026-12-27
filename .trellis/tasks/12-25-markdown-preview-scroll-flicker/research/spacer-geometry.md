# Spacer geometry probe (large Markdown scroll flicker)

## Reproduction

A real WebKit (Playwright webkit-2370) and Chrome layout probe rendered the
preview's real CSS (`apps/desktop/src/styles/markdown-preview.css`) with
single-block chunks and swapped measured chunks for the current spacer
(`height` only, CSS margin `-1em 0 0`). Replacing one heading+paragraph chunk
moved the following content up ~81px. Root cause: a spacer only carries the
distance from the first block's border top to the last block's border bottom;
it drops the first block's top margin and the last block's bottom margin.
Reading mode has no `.md-blank-gap` divs to absorb the difference, and block
margins collapse differently around the spacer.

## Fix validation

The same probe with the new spacer (`height` measured first-child top →
last-child bottom, inline measured `marginTop`/`marginBottom`) produced a
maximum shift of **0px** for every following block after replacing 8
consecutive chunks (chunks 8–15) in both modes:

| Browser | Reading mode | Sync mode (gaps) |
|---------|--------------|------------------|
| WebKit  | 0px max diff | 0px max diff    |
| Chrome  | 0px max diff | 0px max diff    |

The jsdom regression
`MarkdownPreview.windowed.test.tsx > keeps the reader position steady when
measured chunks become margin-bearing spacers (reading mode)` injects the
heading/paragraph margins, scrolls far enough to unmount measured chunks
above the viewport, and asserts `scrollTop` stays at the reader's position
(a 28px correction in the simulated scroll before the fix, 0 after).

## Round 2 image probes (WebKit + Chrome, real preview CSS)

- `ResizableMedia` wrapper with no explicit width: before load 0×0; after
  load 684×513 — the whole image box appeared after decode.
- Wrapper with `style="width:300px"`. Without cached attrs 0 → 225px height;
  with `width="800" height="600"` (or CSS aspect-ratio) reserved 225px
  before load and stayed 225px after.
- Bare `<p><img width="800" height="600">` with `max-width:100%` but no
  `height:auto`: WebKit kept height 600px before load and shrank to 513px
  after (worse shift). Adding `height:auto` (the `data-intrinsic-size`
  rule) made both before and after 684×513.

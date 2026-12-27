# Stop Markdown preview flicker while scrolling large documents

A reader scrolling a large Markdown document in the read-only preview reports
that the content frequently shifts or flashes. Scrolling must stay visually
continuous: chunks entering and leaving the window must not change the layout
of content that remains on screen, and the scroll position must not be nudged
on every window change. Preserve chunk windowing, cursor sync, outline
navigation and split-view behavior.

## Findings

- The windowed renderer replaces a mounted chunk with a height-only spacer.
  The spacer always carries the sync-mode CSS margin (`-1em 0 0`) while the
  real chunk's contribution also depends on the first block's top margin and
  the last block's bottom margin. Heading margins are much larger than 1em.
- A WebKit/Chromium layout probe confirmed that replacing a heading+paragraph
  chunk with the current spacer moves the following block up by ~81px. The
  JS anchor correction then has to write a new `scrollTop` for almost every
  window change, which the reader perceives as flicker while scrolling.
- Runtime measurement currently subtracts leading gap heights from a block's
  border-box top, which drops the first block's top margin in sync mode as
  well. The same measurement must drive spacer height AND its top/bottom
  margins so a spacer is layout-identical to the chunk it replaces.

## Fix

Measure each mounted chunk's vertical footprint from the first rendered child
(including its leading blank gap, if any) to the last rendered child, and
record the computed top margin of the first child and bottom margin of the
last child alongside the height (all in unzoomed CSS px). Render each
measured spacer with those margins and height inline. Keep the edit-safe
identity cache and the existing estimate fallback for never-measured chunks.

## Acceptance

- Swapping a measured chunk for its spacer and back produces zero layout shift
  for following content in reading mode (no gaps) and split mode (gaps).
- Seeded margin/geometry tests and a real-browser layout probe verify headings,
  paragraphs and consecutive spacer swaps.
- Targeted markdown windowed/gap/render tests pass. No build.

## Verification

- New windowed regression is red against the height-only spacer (scrollTop
  1600 → 1572) and green with margin-inclusive spacers (stays 1600).
- WebKit + Chrome layout probes against the real preview CSS: 0px maximum
  shift after swapping 8 consecutive measured chunks in both reading and
  sync (gap) modes.
- Targeted suites: windowed, chunked, doc-line jump, windowed hook, cursor
  sync (long + short doc), gap compensation — 47 tests passed. No build.

## Round 2 — images still flicker while scrolling

Follow-up report after the spacer-margin fix: scrolling a large Markdown
document with images still flashes.

### Findings (probed in WebKit + Chrome)

- A windowed chunk re-mount recreates `VaultImage`. Its resolved src lived
  only in component state (`null` on mount, set in a passive effect), so a
  re-mounted image painted an unresolved/raw src frame, then swapped to the
  asset URL.
- Natural dimensions were not remembered. After a chunk was unmounted, its
  spacer had no idea how tall the image had become; on re-mount the lazy
  `<img>` started at 0×0 and popped to its natural size (measured: a
  `ResizableMedia` wrapper with a fixed 300px width went from 0 to 225px
  height; an auto wrapper went from 0 to 684px wide / 513px tall).
- `loading="lazy"` inside a windowed chunk delays painting although the
  window already limits mounted chunks.
- A late image load changes a mounted chunk's measured box without any
  scroll/mount event: the window walk never re-measured it, and nothing
  restored the reader's anchor for the same-frame growth.

### Fix

- Session-level cache of resolved src + natural dimensions per document
  reference. Plain local paths resolve synchronously in the state
  initializer. On load cache naturalWidth/Height; later mounts emit
  width/height + `data-intrinsic-size` (CSS height:auto) and pass
  `intrinsicWidth` to `ResizableMedia` so the aspect-ratio box (and wrapper
  width, capped by max-width) is reserved before decode.
- Windowed previews pass `imageLoading: 'eager'`; full/export/live call
  sites keep lazy.
- `useWindowedChunks` observes the preview root with ResizeObserver. In
  reading mode it restores the reader anchor by content-space drift
  synchronously in the callback (pre-paint) and schedules a window walk so
  the chunk's measured spacer box picks up the new height. In split mode it
  bumps `layoutVersion`, which re-runs `usePreviewCursorSync` into its
  existing drift-correction path.

### Verification

- `VaultImage.test.tsx`: sync first-render src (no raw-src flash), cached
  width/height + intrinsic width on remount.
- New windowed regression: a 200px late growth above the viewport is
  corrected in the ResizeObserver callback (anchor returns to 76px; without
  the observer it sits at 276px), and the later spacer height is 220px.
- Browser CSS probes: cached width/height attributes + height:auto reserve
  the exact 513px height before load; a fixed-width wrapper reserves 225px.
- Targeted suites re-run after the change (see final verification).

Final targeted verification after the image changes: 57 tests across 9 suites
(windowed, chunked, doc-line jump, windowed hook, image + evidence,
cursor-sync long/short, gap compensation) and 56 tests across 3 suites
(markdown pipeline, preview selection, preview resize) passed. No build.

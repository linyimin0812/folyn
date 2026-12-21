# Responsive Markdown tables
- Keep prose width. Let dense top-level tables use the available reading or editing pane, respecting split view and zoom.
- Budget widths by whole-column visible content. Keep identifiers compact, date/version/number values intact where possible, bound outliers, prioritize descriptions, wrap URLs and code. Reduce padding and reflow before local overflow without shrinking text or truncating.
- Use the available window for focus reading with a discoverable entry in preview and live, sticky headings and optional pinned first column for overflow. Preserve Escape, reading position, TSV, cell edits and selection.
- Run focused tests and verify browser layout. No whole build or commit.

## Design and checks

The shared renderer measures visible cell text by column and bounds long outliers. Fit uses pane space and padding, then wraps prose and labels. ResizeObserver watches a zero-height block for the local frame width to avoid WebKit zoom errors and resize feedback. The live widget commits edits before opening a sanitized snapshot. Focus uses one scrollport, sticky headings and an optional first column pin for wide tables.

Eight desktop suites passed (165 tests). WebKit and Chrome checks covered 15 table samples, split panes, reading, live and focus at 80–170% zoom. At 500px split width, 11 of 15 tables previously overflowed and only the 16-column sample still needed horizontal scrolling. In the component demo, the six-column example went from 91px of horizontal overflow to zero at the same height. Verified pin, unpin and Escape with WebKit. No full build or commit.

## Follow-up — explicit width control
Keep the initial table aligned to the prose, even when the content would prefer more room. Add a per-table button to widen it in place and bring it back. Preserve independent focus reading, responsive column fitting and live editing. Keep controls within the header.

The follow-up supersedes automatic gutter use above. Each top-level table now starts at prose width. The inline width button toggles only that table. The separate focus button still opens a dialog. The shared header controls reserve space on the first line and have localized tooltips. In WebKit the sample measured 720px, 1082px, then 720px on successive clicks with no page overflow. The focus and zoom scenarios passed. Eight suites passed with 167 tests.

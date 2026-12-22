# Refine desktop Markdown preview

Use a clear type hierarchy, comfortable line spacing and restrained accents for mixed Chinese and English prose. Refine quotes, lists, inline code, code blocks and tables in light and dark themes. Preserve preview zoom, CJK wrapping, live typography, split alignment, table sizing and existing interaction behavior.

Check local WebKit samples for reading, split and narrow layouts. Keep changes to the shared Markdown stylesheet and avoid a whole-project build.

## Outcome

The shared stylesheet now uses 16px body text with 1.8 line height and a 704px reading column. Titles scale down for narrow panes. Task markers occupy the list gutter in reading and live views. The split body grid stays at 14px.

WebKit fixtures at 360–1160px and 80–150% zoom showed no page overflow or code gutter drift. At 420px the title, task text, checkbox and quote had equal widths and horizontal positions in both modes. Six focused Vitest suites passed all 98 tests. No whole-project build was run.

## Follow-up: make long documents easier to scan

Readers report that the first pass lacks clear focal points and long passages take effort to read. Compare multi-paragraph Chinese prose and a technical sample. Strengthen section hierarchy and author-provided emphasis without introducing new content or repeated ornaments. Keep split alignment, live styling and both themes.

The revised reading column is 684px at 18px (17px on narrow panes, split remains 14px). Teal section titles and ink subheadings separate levels. Nested strong text inherits heading color and weight or link color. WebKit checked these combinations in both themes and split view, with no page overflow at the five sample sizes. The six focused Vitest suites passed (98 tests).

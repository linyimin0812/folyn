# Refine Markdown reading typography and visual hierarchy

Improve desktop Markdown preview for mixed Chinese and English reading. Apply the supplied Apple design guidance to type, hierarchy, spacing, interaction feedback and contrast. Keep the reading and live views' shared typography coherent. Preserve split scrolling, zoom, large-document navigation, CJK wrapping and code/table behavior. Avoid changes to the Markdown source and parsing.

Verify the CSS with local WebKit samples across widths, themes and zoom levels, then run focused tests. No full build or commit.

## Verification

- The shared stylesheet uses system typography, 17px body text and 1.72 leading. Reading and live share the page inset. Split keeps its 14px grid.
- In WebKit, pretty line wrapping increased spacing between justified Han characters. Restrict it to ordinary non-justified root paragraphs.
- Verified light, dark, split and narrow/wide samples between 360px and 1160px with no page overflow. Repeated outline jumps and manual scrolling passed at 80%, 100% and 150% zoom.
- Seven focused Vitest suites passed (133 tests), covering the pipeline, live editing, tables, chapter jumps, windowed rendering and cursor alignment.

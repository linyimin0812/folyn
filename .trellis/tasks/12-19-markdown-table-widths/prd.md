# Markdown table column sizing

Reduce excessive wrapping in dense Markdown table cells while retaining readable short labels and full content. Check mixed Chinese, Latin, inline code, manual breaks and several long columns across reading, focus and live views. Keep horizontal scrolling local to the table, preserve cell editing, alignment and copy behavior, and avoid post-paint measurements. Verify with focused tests and WebKit. No full build or commit.

## Design and verification

- Reuse the existing shared rehype pass and @folyn/markdown-table displayWidth to classify the longest rendered line per cell. Keep auto layout and use the largest minimum of the column. A CSS-only max-content sizing trial gave inconsistent results across engines for several long columns.
- In a 720px WebKit and Chrome fixture the six-column sample's description grew from 128px to 319px and fell from 11 lines to 4. Repeated checks with 14 tables at narrow, zoomed, live and focus widths showed no page overflow or clipped cells. Several dense columns can require local horizontal scrolling.
- Regression checks cover explicit breaks, inline formatting, URLs, empty cells, explicit alignment and refreshing live sizing on commit. Five focused suites passed (127 tests).

# Fix stretched CJK text in Markdown preview

## Goal
Keep natural character spacing when an ordered list item contains mixed Chinese and English text followed by a long inline identifier.

## Acceptance criteria
- Reproduce and measure the wide gaps before inline code in WebKit, then verify the same example and narrower widths after the change.
- Preserve ordinary CJK prose alignment, explicit alignment, source text, copy behavior and code blocks.
- Limit changes to preview rendering and check the relevant Markdown tests. No project build.

## Verification
- WebKit at 790px with 18px text measured 47px between the first two Chinese characters before the change and 18px afterward. Disabling mixed-script autospace alone left the gap unchanged.
- Verified 14 width and fixture combinations from 320px to 860px without horizontal overflow. The Markdown pipeline and live table suites passed (61 tests).

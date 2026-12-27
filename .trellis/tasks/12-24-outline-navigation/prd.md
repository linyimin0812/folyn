# Reliable outline navigation in Markdown reading mode

The reader reports inconsistent jumps after clicking an outline heading in the read-only Markdown preview. Follow the exact source line in the owning pane for both normal and windowed previews. Verify repeated clicks, layout changes, headings near the end and manual scrolling. Preserve history, hidden-section reveal and split view. Run targeted tests only.

## Findings

The WebKit fixture reproduced two issues. A paragraph growing by 380 pixels above the destination shifted the target heading from 44 to 424 pixels below the top. With a normal 20vh bottom inset, clicking headings 23 and 25 reached the same maximum scrollTop and the outline reported section 21. Stabilize the landing while content loads, give end headings enough room on demand, and yield to reader input. Keep regular scrolling at its current padding.

## Verification

The parser regression first navigated to both stale headings, then passed with only the latest requested heading in the fresh content. The adjacent heading regression first selected the following section at low zoom. Corrected the scroll spy to use the zoomed landing inset. All 91 related tests across nine suites passed. The isolated WebKit fixture verified 80%, 100% and 150% zoom for consecutive headings, repeated clicks, a late height change, end headings and manual scroll release. No desktop build was run.

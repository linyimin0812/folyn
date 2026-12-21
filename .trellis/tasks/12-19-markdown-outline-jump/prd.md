# Stabilize large Markdown outline jumps

A reader clicking a heading in a large Markdown file should land on that heading without ongoing flicker. Exercise the real windowed preview with a distant unmounted heading and rapid successive jumps. Preserve windowing, hidden-section reveal, reading history, split sync and manual scrolling. Verify with focused frontend tests only. No changes to document formats or the editor layout.

## Findings and verification

- With a 480-chunk simulated document in WebKit the old outline path stopped at scrollTop 914 without mounting the heading at line 641. Pre-mounting alone left a moving smooth-scroll destination. At 150% zoom the window could alternate on consecutive frames.
- Use the owning preview's source-line bridge, wait for committed DOM even on a second click in the same band, then align the exact heading. Anchor visible reading content during window changes and store spacer heights in unzoomed CSS pixels.
- The windowed component regression initially reported two jumps to line 133 instead of the final line 641. Verify that the latest heading stays aligned when block margins disappear, then moves with manual scrolling.
- The isolated WebKit fixture uses the windowing hook, navigation code and preview CSS. Repeated jumps at 80%, 100% and 150% remained visible, including near EOF where scroll range limits alignment.

# Struck Markdown bullets
- Reproduce the split preview where two whole-line struck bullets followed by a lone dash turn into a heading.
- Render these entries as list items with muted markers and struck content, preserving the empty bullet, original text, line positions and inline formatting.
- Check live mode and the outline. Keep real headings, ordinary deletion, code and ordered lists working.
- Verify with focused desktop tests. Leave changes uncommitted.

## Verification

- The original split preview returned an h2 at source line 15. CodeMirror decorated the same lines as SetextHeading2. Both regression tests failed before the fix.
- Normalize only parsed, whole-line deletions. For a Setext block, require a single dash and one struck entry per content line. Keep the source unchanged and keep adjacent list items together in chunked preview. The outline already scans ATX headings only.
- All 114 tests in five relevant desktop suites passed, including real headings, inline deletions, code, ordered markers, source line mapping, chunk parity and live editing.
- WebKit rendered the sample with five unordered items at 14px in a 680px split preview, including the trailing empty bullet. No full build or commit.

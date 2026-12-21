# Live Markdown wrapped selections

Reproduce the missing highlighted end of a soft-wrapped list line in WebKit. Keep selection aligned to the pointer through forward and reverse drags, including zoom and centered columns. Preserve source offsets, keep rendered syntax stable, and leave other editors alone. Verify with targeted tests and a local editor fixture without a whole-project build.

## Findings and verification

- In a scrolled WebKit document, both margin probes returned DOM offset zero. Removing the Live coordinate overrides let CodeMirror resolve the correct visual row edges.
- A click inside selected text also produced an intermediate generic selection transaction before mouseup. Treating it as pointer input kept the list and strong markers hidden throughout the gesture.
- The local EditorPane fixture passed forward and reverse drags, margin crossings, release and click-to-collapse in WebKit and Chrome at 50%, 67%, 85%, 100%, 125%, 150%, 200% and 300%. No selected character center fell outside the highlight in the sample.
- All 135 tests across six targeted Live suites passed.

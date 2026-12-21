# Choose how to open a pet extension

- One result per extension. Show available destinations on hover, selection or focus. Prefer popup, use primary modifier + Enter or click for main where available. Share this behavior with recent/pinned tiles.
- Use manifest capabilities for display and registered host pages for navigation. Keep popup-only tools, host-only pages, inbox, translation, and page/tool pairs distinct.
- A popup with a main destination can open it from the title bar. Wait for main navigation and focus before hiding without previous-app restoration. Preserve the original popup on failure. Inform users about separate unsaved state.
- Verify keyboard, mouse, routing, handoff, translations and focus handling with targeted checks only.

## Verification

- 209 tests passed across 11 targeted desktop suites, including launcher/search, popup lifecycle, host routing, registry modes and adapters.
- PostCSS parsing, six locale key checks, rustfmt parse of webview_commands.rs and whitespace checks passed.
- Native focus and window appearance remain unverified in a running desktop app. No whole-project builds.
- The user will commit the working tree together with their existing extension-page work.

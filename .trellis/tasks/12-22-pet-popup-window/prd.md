# Independent pet popup window

## Goal
Add an icon button to the pet popup that makes the current popup an independent window.

## Acceptance
- Provide an accessible, localized title-bar action.
- Keep the current content usable and preserve normal popup behavior before the action.
- Check window focus, close, and reopen behavior with targeted tests.

## Confirmed scope
The user selected the tool popup (translation, database, etc.). Detaching it should allow simultaneous use of other tools. The search launcher and notification bubble stay unchanged.

## Design
- Use a regular decorated Tauri window per tool or page. Focus a live detached instance on repeat launch. Closing it restores normal popup launches.
- Use the existing content hosts and settings sync. Keep popup-only focus, Escape, fullscreen and global payload listeners out of independent windows. Never convert a dynamic macOS window to an NSPanel.
- Hand off the latest translation state. Extension pages and sandbox tools start in a new webview, so advise saving unsynced edits first.
- Hide only after success without restoring the previous foreground application. A failed handoff allows retry, and a late handoff must not hide a different tool.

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
- Reparent the running webview to preserve unsaved input, tab selection and iframe state.
- Hide only after success without restoring the previous foreground application. A failed handoff allows retry, and a late handoff must not hide a different tool.

## Correction after user verification
Detaching must preserve the exact live page including unsaved input and open tabs. Move the running webview into a standard native window, keeping it on the active desktop and display. Leave the static panel available for the next tool.

## macOS crash regression
After a cold start, enter unsaved text in a non-default tab and detach the first tool. The host must stay running, and the live page must remain usable on the current desktop. Open and detach a second tool, resize both windows and confirm the first tool still has its input and selected tab.

## Multiple displays and Spaces
With the editor on a different Space, detach a tool over another app on each display. Verify it stays on the popup display and its active Space after hiding the original panel. Repeat with fullscreen desktops. Moving or closing a second tool must leave the first tool usable.

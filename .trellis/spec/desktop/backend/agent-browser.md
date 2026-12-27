# Agent browser turns

## Scope

The main desktop AI panel can enable a browser for one Agent send with Claude Code or Codex. The grant covers one dedicated native view. CLI shell permissions remain independent.

## Signatures

- `start_browser_turn({ label, token, onOpen: Channel<string | null> }) -> string` returns the MCP URL.
- `browser_page_ready({ label }) -> void` marks the confirmed, mounted view usable.
- `stop_browser_turn({ label }) -> void` revokes the grant without destroying the view.
- All three commands check the invoking webview is `main`.

## Contracts

The editor tab id and native label share a fresh `wv-agent-<uuid>` value. The endpoint binds to an ephemeral loopback port and requires a separate bearer token. The adapter receives `CliSendOptions.browser` only for this invocation. Pass the credential via `FOLYN_BROWSER_TOKEN` in the child environment. Keep it out of prompts, arguments and stores. For each grant, discard any resident child, resume on a new connection with the token, and dispose it in turn cleanup. Ordinary launches explicitly remove the token environment variable.

The channel sends the requested URL once and null when the server ends. Confirm the origin before creating the temporary webview. Its read, click, fill and scroll operations use a fixed script with JSON data and an origin check. A tool caller cannot supply a target label or script. Use the existing webview cache after takeover. Exclude these tabs from Chrome import, session restoration and new research windows.

## Validation and errors

| Condition | Result |
| --- | --- |
| Incorrect Host, token, path or browser Origin header | HTTP 403 |
| Body above 32 KiB | HTTP 413 |
| Invalid scheme or credentials in URL | Tool error before opening |
| Another open, unready page or unsupported action | Tool error |
| Denial, takeover, session or vault switch, tab exit, turn completion or top-level origin change | Revoke. Ignore late approval and discard queued work and results. |
| Initial readiness exceeds 45 seconds or 15 minutes of inactivity | End the grant |

## Examples

- An enabled agent opens a local development site and fills a search box. The user takes over and keeps the entered text.
- An ordinary CLI send has no browser configuration.
- Returning to a previous tab or resuming a CLI thread must never reinstate its grant.

## Tests

Exercise tool routing, authentication, stale handles, native-view identity, approval races, opt-in reset, persistence and both adapter argument builders. Verify live native interactions separately on each target platform.

## Common mistake

Using an existing URL-keyed web tab can expose the user's browsing session. Always create a separate ephemeral tab even if the same URL is already open. Place a named flag after Claude's variadic `--mcp-config` to keep the prompt separate.

## Manual browser tabs

The tab strip and the empty Files workspace both call `openBrowserTab()`. A fresh `web:<uuid>` tab has `about:blank` as its internal path. Render the start page locally and wait for explicit submission. The first destination creates the native child. Later submissions reuse it via `load_url_webview({ label, url })`. The command accepts browser labels and checks HTTP(S) URLs with the shared `page_url` validator.

Keep the instance id stable when processing `webview://load-finished`. Update the web tab's path for session restore without triggering native recreation. Restoring by URL alone would collapse duplicates. Ordinary tabs never acquire an agent grant. The start page lists existing web tabs, including manual-control agent pages, without inspecting ports or granting control. Test duplicate creation, restore, invalid destinations, redirects and native label reuse.

## Browser menu and native overlays

Use a React menu on the local start page. The centered start-page content has an independent 592px maximum width. On ordinary HTTP(S) tabs a native child paints above the host DOM. Use a Tauri menu popup for the same commands and their submenus, anchored below the toolbar button in logical window coordinates. Opening or dismissing this popup must never hide, resize, recreate or suspend reveals of the child. Close the popup resource after dismissal. A focused WKWebView receives keys outside React. On macOS the main host registers localized accelerators via `set_browser_menu` while a regular page is ready and receives `webview://shortcut` events.

Record history on confirmed ordinary navigations. Keep history and bookmarks in separate local collections, and keep the closed-tab stack in memory. Restore a fresh instance even when the URL is already open. Never restore, bookmark automatically, record visits or enable downloads for an agent tab.

Accept bookmark HTML as inert data. Validate absolute HTTP(S) links before storing or opening them. For ordinary downloads require a new target directly inside the system Downloads directory. WebKit supplies the filename on request and omits the final path on completion. Pair `webview://download` events by native label and URL, keeping the URL only while pending. Opening the folder must not execute a downloaded file.

## Tab favicons

Read icon declarations after a native page finishes without delaying the page reveal. Match asynchronous metadata to both the native view label and the latest finished URL. Store the candidate URLs on the live tab only. Both tab selectors try the declared icons and the site's `/favicon.ico` before using the globe. Validate metadata before treating it as an image source.

## Local Chrome import

List Chrome profiles from the standard local data directory with `list_chrome_profiles`. Include directories with `Bookmarks`, `AccountBookmarks`, or an importable Cookie database on macOS. Use the display name and last-used profile from `Local State` when present. Return per-profile availability for bookmarks and Cookies.

The frontend sends the selected profile ID after confirmation. Resolve it as a single directory name under the Chrome data root. Read both bookmark trees present in that folder. Chrome can store all account bookmarks separately while the local tree is empty. Merge the resulting links through the same URL validation and deduplication as HTML imports.

Cookie import requires a separate opt-in and only runs on explicit confirmation. `import_chrome_profile_cookies({ profileId })` accepts calls from the main or research workspace on macOS and reads the selected profile's `Network/Cookies` or `Cookies` database. Reuse the existing authorized Keychain importer with a private temporary snapshot. Write to the workspace's default WKWebsiteDataStore, which ordinary web tabs share and can use from their first navigation. Agent views use a separate nonpersistent store. Return only counts to the frontend and report bookmark and Cookie results independently.

Completing a Cookie import keeps the current page in place. Leave navigation or reload to the user so the import itself does not trigger an authenticated request to the current site.

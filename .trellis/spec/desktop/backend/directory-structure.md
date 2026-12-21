# Directory Structure

> How the Tauri backend (Rust layer) is organized.

---

## Directory Layout

```
apps/desktop/src-tauri/
├── Cargo.toml          # Rust dependencies (tauri, serde, tauri-plugin-*)
├── tauri.conf.json     # Tauri app configuration (window, permissions, bundle)
├── build.rs            # Tauri build script
├── capabilities/       # Tauri permission capability definitions
├── icons/              # App icons (various sizes and formats)
└── src/
    ├── main.rs         # Entry point — calls lib::run()
    ├── lib.rs          # Tauri builder: plugins, native menu, invoke_handler registration
    └── commands.rs     # #[tauri::command] functions (open_file, save_file, check_url, webview ops)
```

---

## Module Organization

- **Flat structure** — all Rust source files in `src/`, no submodules beyond `commands`
- **`main.rs`** is minimal — just calls `lib::run()`
- **`lib.rs`** owns the Tauri builder setup: plugin registration, menu building, command handler registration
- **`commands.rs`** contains all `#[tauri::command]` functions

---

## Tauri Commands

Registered in `lib.rs` via `tauri::generate_handler![]`:

| Command | Purpose |
|---------|---------|
| `open_file` | Read file content as string |
| `save_file` | Write string content to file |
| `select_directory` | Directory picker (delegates to tauri-plugin-dialog) |
| `create_webview` | Create an embedded webview for URL preview without importing browser data |
| `navigate_webview` | Navigate an existing webview to a new URL |
| `load_url_webview` | Address-bar navigation for an existing webview |
| `sync_chrome_cookies` | Only after the user clicks Import, import Chrome cookies into the shared macOS webview store and overwrite matching cookies |
| `close_webview` | Destroy a webview |
| `set_webview_position` | Position webview overlay |
| `hide_all_webviews` | Hide all webview overlays |

### WKWebView load failures

On macOS, create the child with `about:blank`, register the WKWebView pointer and both navigation failure callbacks, then navigate to the target. Ignore the initial blank-page completion. WebKit caches optional methods when assigning the delegate, so reassign the delegate after adding selectors. Leave server trust validation to the system.

The `webview://load-failed` payload carries `{ label, code, message }`. A native failure or success takes precedence over an in-flight `check_webview_content` result. The callback already serializes JavaScript values, so the probe must return an object. Test late probe resolution, retained errors across tab switches and explicit retry in `WebViewer.loadError.test.tsx`.

---

## Plugins

Registered in `lib.rs`:
- `tauri_plugin_shell` — shell command execution (used by CLI adapters)
- `tauri_plugin_dialog` — native file/directory dialogs
- `tauri_plugin_fs` — filesystem operations

Reference: `apps/desktop/src-tauri/src/lib.rs`, `apps/desktop/src-tauri/src/commands.rs`

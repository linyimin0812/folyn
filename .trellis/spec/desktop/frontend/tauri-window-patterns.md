# Tauri Window & ACL Patterns

> Executable contracts for multi-window Tauri 2 features: transparent/always-on-top windows,
> native popup menus, close-to-tray, click-through, and the ACL permission contract that gates
> every frontend `@tauri-apps/api/window` call.

---

## Scenario: Secondary Tauri Window (transparent, always-on-top, click-through)

### 1. Scope / Trigger
- Trigger: adding a second top-level window (e.g. desktop pet, floating panel, overlay) that is
  transparent, always-on-top, skips the taskbar, and has regions that pass clicks through.

### 2. Signatures
- `tauri.conf.json` `app.windows[]` entry — declares the window with flags (preferred over
  runtime creation when the window is structural):
  ```json
  {
    "label": "pet",
    "url": "/#/pet",
    "width": 120, "height": 120,
    "resizable": false,
    "decorations": false,
    "transparent": true,
    "alwaysOnTop": true,
    "skipTaskbar": true,
    "shadow": false,
    "visible": false,
    "focus": false,
    "dragDropEnabled": false
  }
  ```
- Frontend route switch in `main.tsx` mounts ONLY the secondary component in the secondary
  window (hash route), the full `App` everywhere else:
  ```ts
  const isPet = window.location.hash.startsWith('#/pet');
  isPet ? <PetApp /> : <App />;
  ```
- Rust commands (in `commands/` — split by domain into `file_commands`/`webview_commands`/`project_commands`/`pet_commands.rs`, re-exported by `commands/mod.rs` so `lib.rs` references them as `commands::<name>`; registered in `lib.rs` `invoke_handler`) for anything the
  ACL cannot grant or that needs host logic (e.g. `toggle_pet_mode`, `set_pet_position`,
  `pet_cursor_probe`, `pet_show_context_menu`). Custom `invoke` commands are NOT gated by the
  ACL — only the built-in `core:*` plugin commands are.

### 3. Contracts
- **Window label** is the single source of truth for capability scoping. `capabilities/<window>.json`
  MUST set `"windows": ["<label>"]` so permissions apply only to that window.
- **Event channel naming**: app-private IPC events use a `pet://` (or `<feature>://`) prefix and
  a typed payload shared across Rust and the frontend listener:
  - Rust emit: `app.emit("pet://menu-action", serde_json::json!({ "action": "new-note" }))`
  - TS listen: `listen<{ action: PetMenuAction }>('pet://menu-action', (e) => …)`
  - The `PetMenuAction` union is the contract — both sides import it; action strings must match
    exactly.

### 4. Validation & Error Matrix

| Frontend call | Required ACL permission | If missing |
|---|---|---|
| `getCurrentWindow().show()` | `core:window:allow-show` | call throws, silently swallowed by `try/catch` → feature inert |
| `getCurrentWindow().hide()` | `core:window:allow-hide` | same silent failure |
| `getCurrentWindow().isVisible()` | `core:window:allow-is-visible` | same |
| `getCurrentWindow().setFocus()` | `core:window:allow-set-focus` | same |
| `getCurrentWindow().startDragging()` | `core:window:allow-start-dragging` | drag broken |
| `getCurrentWindow().setIgnoreCursorEvents(b)` | `core:window:allow-set-ignore-cursor-events` | click-through broken |
| `getCurrentWindow().outerPosition()` | `core:window:allow-outer-position` | position probe broken |
| `getCurrentWindow().emit(...)` | `core:event:allow-emit` | cross-window event dropped |
| `listen(...)` | `core:event:allow-listen` (or `core:default`) | listener never registers |
| custom `invoke('my_cmd')` | none (custom commands bypass ACL) | n/a — only check Rust `invoke_handler` registration |

> **`core:default` does NOT include `allow-show`, `allow-hide`, `allow-is-visible`,
> `allow-start-dragging`, `allow-set-ignore-cursor-events`.** Each must be granted explicitly.

### 5. Good / Base / Bad Cases
- **Good**: declare structural window in `tauri.conf.json`; grant exactly the permissions traced
  from each frontend call; route dynamic behavior through custom `invoke` commands.
- **Base**: a normal single-window app needs no per-window capability file — `core:default` on
  the main window covers `invoke`, `listen`, basic dialog/fs.
- **Bad**: wrap every Tauri call in `try/catch` and ship — a missing permission fails silently,
  the feature looks "on" but does nothing (this bit the pet feature's fullscreen auto-hide: the
  `hide()`/`show()` calls were swallowed because `allow-show`/`allow-hide` were never granted).

### 6. Tests Required
- **Permission trace test (manual or spec)**: for each frontend Tauri API call site, assert the
  matching `core:*` permission exists in the window's capability JSON. A grep-based check is
  sufficient: for every `getCurrentWindow().<api>(` there must be a `core:window:allow-<api>`
  in the same window's capability file.
- **Event contract test**: the `PetMenuAction` union and the Rust id→action map must produce the
  same string set — assert in the frontend contract test (see `PetContextMenu.test.tsx`).
- **Window-state unit test**: toggle state + persisted position round-trip in the relevant
  Zustand store (see `settingsStore.test.ts` pet-mode tests).

### 7. Wrong vs Correct

#### Wrong — silent swallow
```ts
useEffect(() => {
  const t = setInterval(async () => {
    try {
      const win = getCurrentWindow();
      if (await win.isVisible()) await win.hide();   // throws if allow-hide missing → swallowed
    } catch { /* swallowed */ }
  }, 250);
  return () => clearInterval(t);
}, []);
// capability file has no core:window:allow-hide → feature is inert, no error surfaced
```

#### Correct — grant what you call
```json
// capabilities/pet.json
{
  "identifier": "pet-cap",
  "windows": ["pet"],
  "permissions": [
    "core:default",
    "core:window:allow-show",
    "core:window:allow-hide",
    "core:window:allow-is-visible",
    "core:window:allow-start-dragging",
    "core:window:allow-set-ignore-cursor-events",
    "core:window:allow-outer-position",
    "core:event:allow-emit"
  ]
}
```

---

## Scenario: Native Popup Context Menu (escape small transparent window bounds)

### Problem
An HTML `position: fixed` menu rendered inside a small transparent Tauri window (e.g. 120x120)
is **clipped to the window bounds** — menu items outside the rect are invisible and unclickable.
Resizing the window or clamping `left/top` cannot fix this cleanly.

### Solution
Build the menu Rust-side and show it as an OS-rendered popup — it ignores the window bounds
entirely.

```rust
// commands.rs
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};

const PET_CTX_SHOW: &str = "pet_ctx_show_main";
const PET_CTX_NEW: &str = "pet_ctx_new_note";
const PET_CTX_AI: &str = "pet_ctx_toggle_ai";
const PET_CTX_DISABLE: &str = "pet_ctx_disable";

#[tauri::command]
pub async fn pet_show_context_menu(window: tauri::WebviewWindow) -> Result<(), String> {
    let sep = PredefinedMenuItem::separator(window.app_handle()).map_err(|e| e.to_string())?;
    let menu = Menu::with_items(window.app_handle(), &[
        MenuItem::with_id(window.app_handle(), PET_CTX_SHOW, "Show Main Window", true, None::<&str>).map_err(|e| e.to_string())?,
        MenuItem::with_id(window.app_handle(), PET_CTX_NEW, "New Note", true, None::<&str>).map_err(|e| e.to_string())?,
        MenuItem::with_id(window.app_handle(), PET_CTX_AI, "Toggle AI Panel", true, None::<&str>).map_err(|e| e.to_string())?,
        sep,
        MenuItem::with_id(window.app_handle(), PET_CTX_DISABLE, "Disable Pet Mode", true, None::<&str>).map_err(|e| e.to_string())?,
    ]).map_err(|e| e.to_string())?;
    window.popup_menu(menu).map_err(|e| e.to_string())?; // blocks until dismissed
    Ok(())
}
```

```rust
// lib.rs — map item id → action, emit the existing event so the frontend listener is unchanged
fn pet_ctx_menu_action(id: &str) -> Option<&'static str> {
    match id {
        PET_CTX_SHOW => Some("show-main"),
        PET_CTX_NEW => Some("new-note"),
        PET_CTX_AI => Some("toggle-ai"),
        PET_CTX_DISABLE => Some("disable-pet"),
        _ => None,
    }
}

.on_menu_event(|app, event| {
    if let Some(action) = pet_ctx_menu_action(event.id().as_ref()) {
        let _ = app.emit("pet://menu-action", serde_json::json!({ "action": action }));
    } else if event.id() == PET_MODE_MENU_ID {
        // … checkable menu toggle handling
    }
})
```

**Why**: the OS menu is unbounded by the source window, handles its own dismiss (Escape /
outside-click), and fires `on_menu_event` per item. No second window, no resize hack. Custom
`invoke` + `popup_menu` need no ACL permission; `core:menu` is in `core:default`.

**Don't**: render an HTML context menu inside a small transparent window and try to clamp it —
clipping is a hard platform limit, not a layout bug.

---

## Scenario: Close-to-Tray (keep app alive while a persistent window is open)

### Problem
Tauri quits when the last window closes by default. For a "persistent" feature (pet, tray
replacement), closing the main window must NOT quit the app as long as the secondary window is
visible.

### Solution
Handle `WindowEvent::CloseRequested` on the main window: prevent the close and hide instead when
the secondary window is visible.

```rust
.on_window_event(|window, event| {
    if window.label() != "main" { return; }
    let tauri::WindowEvent::CloseRequested { api, .. } = event else { return; };
    let pet_visible = window
        .app_handle()
        .get_webview_window("pet")
        .map(|p| p.is_visible().unwrap_or(false))
        .unwrap_or(false);
    if pet_visible {
        api.prevent_close();
        let _ = window.hide();
    }
    // default: close proceeds → app quits, secondary window cleaned up with the process
})
```

**Gotcha**: read `is_visible()` live each time — do NOT cache a `petModeEnabled` boolean in Rust,
or a frontend-driven hide/show can desync the close decision. Quitting via the app menu bypasses
`CloseRequested`, so there is no stuck-window path.

**Gotcha (Windows reopen)**: with close-to-tray hiding the main window, the
`tauri-plugin-single-instance` callback must call `main.show()` + `set_focus()` **before**
checking `filter_argv_paths(&argv)` — a bare double-click of the icon passes no file path, and
an early-return on empty paths leaves the hidden window stuck. File-arg plumbing stays gated on
non-empty paths; only the window-surfacing is unconditional.

**Fullscreen-aware teardown** (macOS, `macOSPrivateApi`): hiding/destroying a window that is in
NATIVE fullscreen leaves a black fullscreen Space behind — the Space belongs to the window and
macOS does not tear it down when the window vanishes mid-transition. The exit-fullscreen step
is therefore mandatory, but it can be hidden from the user: the window content is made
invisible (`setAlphaValue:0`, main thread), the Space is dismissed via `exit_fullscreen_and_wait`,
then the window is destroyed (plugin tool windows, `close_fullscreen_window_directly`) or hidden
(main window pet-mode close-to-hide, `hide_fullscreen_window_directly`, which restores opacity to
1.0 while hidden so the next show is never transparent). Caveat: the native Space dismissal
animation briefly composites black while the window is invisible, so this path still flashes on
the uncommon ⌃⌘F "Enter Full Screen" route.

**Plugin tool windows use SIMPLE fullscreen (⌘⇧F "插件弹窗全屏")**: macOS blocks NATIVE fullscreen
on `alwaysOnTop` windows, so the plugin-tool fullscreen item uses `set_simple_fullscreen` (the
pre-Lion fullscreen: fills the screen, auto-hides dock/menu bar, **no separate Space**, pinned
level kept). Because there is no Space, closing a simple-fullscreen tool is a plain teardown in
the `CloseRequested` handler: make the window invisible (`setAlphaValue:0`), restore the
app-global dock/menu-bar presentation options + the windowed frame synchronously
(`set_simple_fullscreen(false)`, no animation), then let the default close destroy it — no
shrink-back, no black flash. Simple-fullscreen state is tracked per window label in
`PluginToolWindowState.simple_labels` because `is_fullscreen()` only reports native Space
fullscreen and there is no public getter.

**Main-window fullscreen restore**: the pet-mode close-to-hide path records whether the main
window was fullscreen when hidden (`MainWindowFullscreenRestore`), and the same handler's
`Focused(true)` branch restores fullscreen on the next show (dock reopen, pet "show-main",
open-file, ...) — so closing a fullscreen editor and reopening it comes back fullscreen.

**Per-tool fullscreen memory** (plugin tool windows): the close handler records, per
`plugin-tool-<plugin>-<tool>` key, the mode the window was closed in
(`ToolFullscreenMode::Native` for ⌃⌘F, `ToolFullscreenMode::Simple` for ⌘⇧F) in
`PluginToolWindowState` (`commands/webview_commands.rs`), and `open_plugin_tool_window` restores
it on the next open of the same tool (Native drops `alwaysOnTop` first — macOS blocks native
fullscreen on always-on-top windows — while Simple keeps it). The key is derived from the label
by stripping the trailing numeric instance counter.

**Independent tool windows**

- **Scope** — The tool popup title bar can detach a builtin, a sandbox tool
  or a trusted extension page. The pet search launcher remains unchanged.
- **Command** — `detach_extension_tool({ payload })` returns a native window
  label. It accepts only the current panel webview and its exact cached
  payload. The native side serializes detach and open with `panel_transition`.
- **Title** — The detached native window is named with the extension display
  name (localized label for built-ins, manifest name for installed
  extensions), never the inner tool/page title.
- **Contract** — Use `WindowBuilder` to create a hidden decorated window,
  then `Webview::reparent` to move the running view. Keep `ToolContent` in
  its original React slot and remove only popup controls and listeners.
  The webview keeps its label, so resolve native windows with `get_window`
  and find the popup view through `panel.webviews()`. After a successful
  detach, clear the cached payload and prepare a fresh auto-resizing child
  while holding `panel_transition`. Retry on open if creation failed.
  Ignore blur on the empty host until its first payload arrives.
  Close via the returned window label. Reopening focuses an existing
  detached window. Closing, disabling or uninstalling destroys it.
- **macOS setup** — Temporarily remove the retained WKWebView before the
  static tool window's only `to_panel` call. Restore the view and its resize
  mask after conversion, including when panel configuration throws. Changing
  the class with WebKit still observing `contentLayoutRect` breaks observer
  removal on the first reparent. AppKit raises `NSRangeException` inside Wry
  before the detach command can handle a failed move.
- **Placement** — On macOS a regular app's decorated window can report
  `isVisible()` on an inactive Space even with `CanJoinAllSpaces`. Position
  it at the popup's top left before ordering and use a dedicated invisible,
  nonactivating NSPanel as its parent. Keep the parent on the AppKit thread
  until the tool window is destroyed. Never parent it to the reusable popup.
  The tool keeps `FullScreenPrimary` and the parent uses `FullScreenAuxiliary`.
  Verify the display and active Space before hiding the popup, then verify
  Space membership again. A failed focus must not destroy a live tool.
- **Errors** — Reject stale requests. On a failed placement return the live
  view to the original panel. Rust hides the source on success, so JS must
  never issue a delayed hide against the reusable panel. Closing a window
  can invalidate its native handle before Tauri removes the label. Treat
  that handle as absent and open the requested tool in the shared popup.
- **Examples** — Detach a database query, open translation from the pet,
  then return to the original tab with the unsaved query intact.
- **Tests** — Assert the same input and iframe nodes survive detach, the
  popup can retry after failure, and panel blur, Escape and later payloads
  cannot dismiss or replace a detached view. On macOS, test the first detach
  after a cold launch with a live WKWebView, then detach another tool.
  Only the first view exists during the startup class change.
- **Window lifecycle** — Opening a second WebviewWindow reloads the tool
  and loses local state. Move the live view into an ordinary Window instead.
  Never convert a dynamic window to an NSPanel at runtime.

**Extension tool popup = a pet panel** (final architecture, 2026-09-18): the
sandbox extension popup is the statically-declared `extension-tool-panel`
window — the exact pet-panel machinery, because that is the ONE path
empirically proven to float over every app/Space:

- **Static declaration + startup conversion**: `tauri.conf.json` declares
  the window (borderless/transparent/skipTaskbar/visible:false, url
  `/#/extension-tool`); `convert_windows` converts it at setup
  (`FolynPanelWindow` NSPanel class, Dock level, nonactivating,
  `CanJoinAllSpaces | Stationary | FullScreenAuxiliary` (273 — real values;
  the old comments' constant values were wrong, e.g. "stationary(2)" is
  really MoveToActiveSpace, real Stationary is 16), `hidesOnDeactivate: NO`).
  One class swap per window, EVER, at the one proven-safe moment.
- **Replace the pet panel in place**: pet search tool results and recent chips
  await `extension_tool_match_pet_panel()` before emitting `pet://menu-action`.
  The inbox/extension-tool command path does the same before command dispatch.
  This command reads the LIVE pet-panel frame while it is still available,
  before the frontend hides it. macOS aligns top-left corners using `NSWindow.frame`
  and `setFrame:display:` on the main thread and awaits completion; AppKit uses
  global logical coordinates, so no old target-window DPI enters the copy.
  Other platforms copy physical position, restoring a maximized target first.
  The extension popup defaults to 720×560 logical points and retains its own
  user-resized dimensions on subsequent opens. Never shrink it to the pet-panel
  dimensions. For AppKit, preserve target size and set y = source y + source
  height - target height so the top-left stays aligned as heights differ.
  Clamp that preferred origin against the source screen work area using the
  TOOL size. macOS uses `NSScreen.visibleFrame` (excludes menu bar/Dock); other
  platforms use `Monitor.work_area` and the destination physical scale. Exact
  top-left alignment yields to full visibility near an edge. Keep dimensions
  unchanged. Oversized windows are anchored at the work-area origin.
  Use `NSWindow::frame(id)` explicitly when NSScreen is also imported: both
  cocoa traits expose `frame()` on the same raw Obj-C pointer type.
  Missing windows / dispatch / native geometry errors reject the command and
  prevent tool dispatch. Direct main-window launches do not call this command.
  No pending global origin flag or persisted position is used. Keep the existing
  `restoreFocus: false` hide after dispatch so the replacement does not lose focus.
  Validate that placement precedes the open event, and cover translation,
  inbox and recent chips in `PetPanelApp.test.tsx`; native frame probes cover
  normal, negative-origin and minimum-sized windows.
- **Host route + iframe**: the window loads `/#/extension-tool`
  (main.tsx hash routing → `ExtensionToolApp`), which renders a
  pet-panel-style shell (drag region, title, close X) and a
  `<iframe sandbox="allow-scripts">` pointed at
  `folyn-extension://localhost/<ext>/<entry>` — the same origin-isolated
  scheme the dynamic tool windows used, so the permission-checked
  fetch-RPC bridge is unchanged (`extension-rpc-request` is a global Tauri
  event dispatched by the MAIN window's listener). Two iframe-side rules:
  the RPC POST must go to the RELATIVE URL `rpc` (an absolute
  `folyn-extension://…` fetch throws in Windows WebView2), and any method
  that can run longer than the transport's 30 s timeout must use the
  job+poll pattern — see `process-exec-contract.md` (extension-host spec).
  And keyboard shortcuts the shell provides do NOT reach the iframe:
  DOM keydown never crosses the iframe boundary, and the app deliberately
  has no Edit-menu Select All (an accelerator would shadow CodeMirror's
  Mod-a) — so every tool iframe must ship its own ⌘A fallback
  (meta/ctrl, no shift/alt, key `a`, target input/textarea →
  `preventDefault()` + `el.select()`, guard copied from
  `useGlobalShortcuts.ts`) or native inputs in the tool lose select-all.
- **builtin branch (translation popup, 2026-09-18 refactor)**: when the
  payload is `builtin:translation` (pet-panel search →
  `pet://menu-action {action:'open-extension-tool'}` → `petHostRouter`
  invokes `open_extension_tool_window` DIRECTLY — no `extension.openTool.*`
  command exists for a built-in), `ExtensionToolApp` renders React content
  (`TranslationToolHost`: embedded `TranslationPanel` + the pet-panel realm
  wiring — providers mirror, `pet://settings-updated` hydrate +
  `pet://settings-request`, `locale://changed`, `useTheme`,
  auto-capitalize, external-link interceptor) instead of the iframe. Same
  payload channel (`window.__extensionToolOpen` eval +
  `get_last_extension_tool` fallback), same titlebar chrome/behaviors.
  `capabilities/extension-tool.json` therefore carries `opener:default`
  (the interceptor's `openUrl` — default `linkOpenMode: 'external'`) PLUS
  a NARROW fs scope for the builtin branch (v3, 2026-09-19):
  `fs:scope { allow: [$HOME/.folyn/storage, $HOME/.folyn/storage/**] }` +
  `fs:allow-exists` / `fs:allow-mkdir` / `fs:allow-write-text-file` — the
  minimum storageClient's write path needs (glob `dir/**` does not match
  `dir` itself, hence the bare directory entry; the builtin branch still
  hydrates from the broadcast — read perms were added later for the
  full-page extension popup below). With that grant the popup's
  translation.json writes (`markSettingsHydrated()`-gated persist() →
  debounced `storageClient.set` → `writeTextFile`) land on disk
  immediately, so they survive crash / dev-restart. The previous v2
  design (broadcast-only + quit-flush, adopted when
  `fs:scope-appdata-recursive` was found to resolve to `$APPDATA/**`,
  which does NOT cover ~/.folyn/storage) lost the popup's config on any
  NON-graceful termination — quit-time `persistNow()` only runs on
  graceful exit, so dev reload / Ctrl-C / crash reset the prefs (the
  reported bug: translation.json mtime frozen while sibling files
  updated). The main window (`fs:scope "**"`) remains the broad writer;
  the `pet://settings-updated` broadcast (emitted on every persist)
  keeps all realms coherent, and the quit-time flush stays as the safety
  net. The iframe tools need no fs grant either (their RPC goes through
  the MAIN window's listener). Translation itself invokes the custom
  `chat_stream` command (custom commands bypass the ACL).
- **Pet extension destinations** (search, recent and pinned tiles, popup title bar)
  - **Scope** — Give each extension one keyboard index. Offer both destinations for
    translation, trusted popup pages and extensions with a window tool plus a page.
    Default to popup. Cmd on macOS or Ctrl elsewhere with Enter or click selects
    main when supported. Single-destination rows keep their only action.
  - **Signatures** — `pet://menu-action` carries
    `{ action: 'open-extension-tool', extensionId, target?: 'main' | 'popup', pageId?, requestId? }`.
    A tool payload can include `mainPageId` from the main page registry.
  - **Contracts** — Resolve main against registered pages or enabled built-in commands.
    An explicit main destination bypasses popup placement and previous-app capture.
    For title-bar requests emit `pet://extension-main-result { requestId, opened }`
    after navigation and focus. The popup suppresses blur while waiting and hides
    only on matching success, with `hide_extension_tool_window({ label, restoreFocus: false })`.
    Normal close consumes and restores the saved app on macOS. Translation sends
    its persisted fields before navigation. Third-party drafts are extension-owned.
  - **Errors** — Missing, foreign or removed page / failed focus → negative reply.
    No reply in five seconds → keep popup open and allow retry. A new payload
    invalidates any earlier reply.
  - **Examples** — A page with `popup: true` accepts both actions. A regular
    page alone opens main. A standalone window tool and inbox open only as popups.
  - **Tests** — Cover input modifiers and one index in PetPanelApp, registry
    priority and page ownership in petHostRouter, and stale replies, success,
    failure and translation sync in ExtensionToolApp.
  - **Wrong vs correct** — Successful event emission alone cannot confirm main
    navigation. Wait for the matching host response before hiding the popup.
- **full-page extension popup (opted-in page contributions, 2026-12-20)**:
  By default, pet search for a page-contributing extension with no window tool must NOT
  switch the main window to the page when that page opts in with
  `contributes.pages[].popup: true` (currently the database page). The
  flag is carried by `pageAdapter` into `PageEntry.popup`; pages that do
  NOT opt in may depend on the main window's vault session / workspace /
  editor realm (工作日程, 订阅, …) and keep the original main-window
  navigation + focusMain path. For an opted-in page, `petHostRouter`'s page
  fallback invokes
  `open_extension_page_window` (same static `extension-tool-panel`, payload
  `{ kind: 'page', extensionId, pageId, title, fingerprint }`; `pageId` is
  the nav id `ext:<extensionId>.<pageId>`) and records the recent
  extension. On success there is no `setCurrentPage` and no `focusMain`;
  only if the popup open fails does the router fall back to the old
  main-window page + focus. The popup realm is a separate JS realm: it
  boots `registerBuiltinExtensionHost()` and installs+activates ONLY the
  target trusted extension (`list_extensions` enabled/trusted checks → read
  its manifest via plugin-fs → `extensionHost.install/activate`), then
  renders the matching page from its own `extensionPageStore` through
  `ExtensionPageHost` (independent of main-window stores). The command
  enlarges the popup once per app session for the full-page layout (clamped
  to the current monitor's work area, capped at 1180×780) and centers it on
  the current monitor's work area on EVERY open (including reused/moved
  popups; later opens keep the user's size, clamped to the work area). On a
  page payload, Esc is deferred to the
  page first: pressing it inside an editable field or while a
  dialog/menu/listbox overlay is open NEVER dismisses the popup (database
  history/favorites/statement popovers close on Esc without
  `preventDefault`), and otherwise it hides/exits fullscreen after the
  dispatch only when the page's handlers did not `preventDefault` the key.
  Capability
  additions for this branch: `fs:allow-read-text-file` + `fs:allow-remove`
  + read scope for `$HOME/.folyn/extensions/**` and
  `$HOME/.folyn/extensions-data/**` (manifest + storage hydration),
  `dialog:default` (page save dialogs; plugin-dialog adds the chosen path
  to the window's fs scope), and storage read/write under
  `$HOME/.folyn/storage/**`. Tool popups keep their iframe / builtin
  branches unchanged (a window tool still wins over a page when both are
  contributed).
  The same `popup: true` opt-in governs pet-bubble jumps
  (`petHostRouter.routePetBubbleAction` `extension-page` target): the bubble
  opens the popup via `open_extension_page_window` with no main-window
  navigation or `focusMain`, and only falls back to main-window nav if the
  popup open rejects (e.g. 示例面板 notifications land in the floating console,
  not a host-app jump). Because trusted pages bring their manifest-authorized
  host capabilities into the popup realm, `extension-tool.json` keeps the
  full fs command set + `**` scope (same parity as trusted extensions in the
  main window); sandbox tool iframes remain RPC-only.
  The realm also needs the **provider config mirror**: provider config lives
  in `~/.folyn/providers/` and is loaded by the MAIN window only, and those
  keys belong to no persisted settings slice, so this realm's
  `aiConfigStore.providerSettings` / `customerProviders` stay empty and
  `hydrateAllStores` cannot fill them. Everything that enumerates models
  reads them: the builtin translation panel's `PairSelector` AND the host
  `ai.pairs()` capability that trusted pages call. Without the mirror the
  数据库 page's AI panel reports 「尚未配置可用模型」 while the main window's
  providers work. `services/extension-host/providerSnapshot.ts` owns it:
  `installProviderMirror()` registers the `pet://providers-updated` listener
  once per realm (idempotent), `requestProviderSnapshot()` emits
  `pet://providers-request` so the main window re-emits the current snapshot
  (the startup push fired before this popup mounted), and
  `ensureProviderConfig()` is the awaitable gate `ai.pairs()` uses so a page
  that queries models before the mirror arrives still gets the real list
  instead of a spurious unconfigured answer. `ensureProviderConfig()` is a
  no-op when the realm never installed the mirror (the main window loads
  config itself — waiting there would stall every `ai.pairs()`) and after the
  first snapshot (an empty snapshot is authoritative: the user has none).
  `useProviderMirror()` (`hooks/`) is the mount point, owned by the SHELL
  (`ExtensionToolApp`, next to `useTheme` and the settings sync) so all three
  branches share one mirror — the page branch mounts no builtin host, so a
  registration inside `TranslationToolHost` never ran for it. Stores are
  write-only-via-mirror: the listener `setState`s and never calls
  `loadFromDisk()`, which would re-read `~/.folyn/providers/` and race the
  main window's writes.
- **open**: `open_extension_tool_window` /
  `open_extension_page_window` send the payload to the window via webview
  `eval` (`window.__extensionToolOpen` + `extension-tool-open` DOM
  CustomEvent; `get_last_extension_tool` covers mounts after the eval) and
  surfaces it via `pet_panel_macos::surface_extension_tool_panel` —
  attribute re-assert (store-based, no class swap) +
  `orderFrontRegardless` (a nonactivating panel shows without
  `makeKeyAndOrderFront:`, so no IMK attach, no app switch, no focus
  steal).
- **pinned Escape**: clicking another app blurs the pinned popup but does not
  hide it; macOS routes keydown only to the active app, so DOM Esc cannot
  reach an unfocused popup. On pinned blur the shell enables a global
  `Escape` hot key via `extension_tool_set_escape_shortcut` (the existing
  `tauri-plugin-global-shortcut` Carbon path — no Input Monitoring trust
  needed); lib.rs routes that hot key to `extension-tool://escape`, which
  dismisses the popup (leaving true fullscreen first). Focus, unpin, close
  and `hide_extension_tool_window` clear the hot key so a focused popup
  keeps normal DOM Esc behavior (page inputs/menus win) and no system-wide
  Esc interception leaks after the popup is hidden.
- **close**: never destroyed — the shell's X → `hide_extension_tool_window`;
  lib.rs CloseRequested for `extension-tool-*` (the panel matches the
  prefix) → `prevent_close` + hide; reopen re-surfaces the same window.
- **fullscreen (全屏) = its OWN mode, not tao's** (`extension_tool_set_fullscreen`,
  `commands/webview_commands.rs`; icon `Maximize2`→`Minimize2` in the
  titlebar). Neither tao path works on this panel: `set_maximized` only
  calls `zoom:` when the style mask has BOTH `Resizable` and `Titled`, so a
  borderless window falls back to `NSScreen::mainScreen().visibleFrame`
  (MAIN display's WORK AREA — no menu bar/Dock, secondary-display panel
  jumps to the primary), and `set_simple_fullscreen` does set
  `NSScreen.frame` but the window sits at Dock level (20) while the menu bar
  is at main-menu level (≈24), so it physically cannot cover it (and its
  `AutoHideMenuBar` only applies while Folyn is the ACTIVE app — this panel
  is nonactivating). The command instead saves
  `(frame, level, collectionBehavior)`, sets the frame to the CURRENT
  screen's `NSScreen.frame` (`ns_window.screen()`, so a panel on a secondary
  display fills that display), raises the level to
  **`kCGStatusWindowLevelKey` (25 — `pet_panel_macos::above_menu_bar_window_level`)**,
  and temporarily drops `Stationary` from the collection behaviour
  (`MoveToActiveSpace | FullScreenAuxiliary` = 258 instead of the startup
  `CanJoinAllSpaces | Stationary | FullScreenAuxiliary` = 273), restoring it
  on exit. Both choices are load-bearing for Mission Control (2026-12-11
  report: four-finger-up shrank every window but this popup stayed full-size
  floating above the overview, looking like it "bounced back"). `Stationary`
  plus an elevated level makes macOS exclude the window from MC's window
  scaling; `kCGScreenSaverWindowLevelKey` (1000) is far outside normal window
  management and made that exclusion total. Level 25 covers exactly what
  fullscreen needs — menu bar is `kCGMainMenuWindowLevel` 24, Dock is 20 —
  while staying inside normal window management, so MC scales/collapses the
  window like any other app window and clicking it in the overview returns
  to the still-fullscreen popup. Presentation options are deliberately NOT
  touched: `AutoHideDock | AutoHideMenuBar` are redundant once the level
  covers both, they are APP-GLOBAL side effects (they would affect every
  Folyn window), and they can interfere with MC's own state machine — that
  is why `ExtensionToolSavedFullscreen` has no `presentation_options` field.
  Idempotent: the saved triple
  is written only on a real enter (already-fullscreen enter is a no-op) and
  consumed only on a real exit — a double save would restore the fullscreen
  frame as the "windowed" frame. Every exit path must restore it (elevated
  level + a Stationary-less behaviour leaking = the popup covers every other
  app's menu bar and stops following Spaces, i.e. its core windowed
  behaviour): the toggle button,
  Esc (two-step: leave fullscreen, THEN hide), iframe/React tool switch
  (new payload), the pinned-blur path, `close()`,
  `hide_extension_tool_window` (safety net for OS-initiated hides),
  `extension_tool_lower_below_dialog_if_any` (a dialog would be unreachable
  under an above-menu-bar window) and the lib.rs CloseRequested branch.
  Exit restores level → collection behaviour → frame, level first so no
  other app's menu bar stays covered a moment longer than necessary.
  macOS only: AppKit is main-thread-only, the command dispatches via
  `run_on_main_thread` and wraps the calls in `objc2::exception::catch`
  (never abort); `exit_extension_tool_fullscreen` runs INLINE when it is
  already on the main thread (a nested dispatch + blocking wait would
  self-deadlock) and is synchronous for the same reason as
  `extension_tool_restore_level`. Windows/Linux just call
  `window.set_fullscreen(enabled)` (no level problem). No class swap, no new
  ACL capability (custom invoke). Do NOT "upgrade" this to
  `screen_saver_window_level()` — that helper is for the dynamic tool
  windows' floating tier, not for screen-filling.

Why the architecture is static-only (the day-long crash ledger, all
2026-09-18, all on dynamically created windows):
1. Dynamic + runtime `to_panel` conversion crashed 4 ways: contentView
   unwrap panic (to_panel before webview attach); style-mask strip →
   frame rebuild exception → detached contentView → tao ns_view() panic
   (pet windows survive set_style_mask only because they are created
   `decorations: false`); destroy-after-conversion → uncatchable Obj-C
   exception ("Rust cannot catch foreign exceptions"); repeated
   `object_setClass` (the 200ms pet reapply thread did `to_panel` every
   tick; the singleton re-surface did it every reopen) strips the KVO
   subclass the TouchBar finder observes → `NSRangeException`
   (_NSTouchBarFinderObservation … not registered).
2. Dynamic + plain-NSWindow raise (any behavior combo: 770 MoveToActive,
   2305 CanJoinAllSpaces, 273 CanJoin+Stationary) stayed PINNED to Folyn's
   Space in-app (`onActiveSpace=false` probes), while standalone Swift
   experiment windows with identical calls follow the user across Spaces —
   the delta was never isolated, and the statically-declared pet panels
   (same process, same behavior bits, converted at startup) float
   correctly, which is the observable that matters.
3. Re-`orderFront` on a loop activates the app ("自动切换到 folyn"
   regression) — only order on open, never in reapply loops.
The pet panels' own reapply thread must also never call `to_panel`
(repeat setClass = crash #4): `reapply_pet_nspanel_level` goes through the
panel store and only re-asserts attributes.

2026-09-18 (evening, same feature) — two more, both in the extension-tool
panel itself:
4. `setValue:forKey:"drawsBackground"` on the LIVE WKWebView threw a
   foreign Obj-C exception (KVC unknown-key — the private key exists on
   WKWebviewConfiguration, NOT the view) → "Rust cannot catch foreign
   exceptions" abort. Removed entirely; window-level
   setBackgroundColor:clearColor + setOpaque:false (catch-wrapped) is the
   only transparency defense.
5. objc2's debug message-send VERIFICATION panics on struct-name mismatch:
   custom `NSPoint` declared as `Encoding::Struct("NSPoint", ...)` vs the
   runtime's method encoding `{CGPoint=dd}` (Tahoe SDK: NSPoint is a
   CGPoint typealias) → panic-in-panic → abort. Declared type names must
   match the RUNTIME encoding string ("CGPoint"), and integer argument
   signedness must match too (NSEventType/NSUInteger → u64 `Q`, not i64
   `q`). `extension_tool_start_drag` (synthesize LeftMouseDown →
   performWindowDragWithEvent:) needs this — tao's plain `startDragging`
   forwards `NSApp.currentEvent`, which by IPC-arrival time is no longer a
   mouseDown, and performWindowDrag then silently no-ops while returning
   Ok (the "无法拖动" root cause). The synthesized event's location must
   be in WINDOW coordinates (`mouseLocationOutsideOfEventStream`), not
   screen coordinates (`NSEvent.mouseLocation`) — screen coords mis-anchor
   the drag loop and the window visibly jumps on click.
6. `+[NSEvent addGlobalMonitorForEventsMatchingMask:handler:]` is an NSEvent
   CLASS method — sending it to the NSApplication instance (tao's TaoApp
   subclass) is "method not found" → objc2 debug-verify panic → abort (the
   esc-key global monitor, since removed). Same family as #5: always check
   which class actually owns the selector.
   Keyboard reality that motivated it: macOS routes keydown ONLY to the
   ACTIVE app's key window — a popup that never activates Folyn (the
   no-app-switch requirement) physically cannot receive Esc from another
   app. Chosen fix: `surface_extension_tool_panel` politely activates the
   app (activateWithOptions:0 — in float mode Folyn has no ordinary visible
   window, so no perceived switch) + iframe onLoad re-asserts outer-document
   focus. The global-monitor route (mouse-hovers gating, passive, no
   accessibility permission for MOUSE events but keyDown needs TCC
   input-monitoring trust — silently delivers nothing untrusted) was
   removed as dead code; revisit only if activation ever proves
   insufficient.

**Debug loop** (REMOVED 2026-09-18 after the feature stabilized): the
`[DEBUG-toolwin]` probes (open/surface/hide readbacks, the frontend
mount/css/pointer/key traces, `debug_toolwin_log` bridge command) and
`scripts/inspect-toolwin.sh` were stripped in the cleanup commit. If the
popup chain ever needs instrumenting again, re-add a `/tmp` append-only
probe fn + a CGWindowList dumper — the crash ledger above is the map of
where it previously broke.

---

## Scenario: Windows Custom Titlebar (undecorated main window + in-app window controls)

### Problem
On Windows, the native titlebar renders the app icon + "Folyn" title on the left and
minimize/maximize/close on the right. Folyn's own Topbar already shows the logo + name on the
left, so the native bar duplicates the branding and wastes a 30px strip. macOS is fine (traffic
lights are unobtrusive and there is no icon/title duplication), so the titlebar must be removed
**on Windows only** — `"decorations": false` in `tauri.conf.json` is NOT per-platform, it would
strip macOS too.

### Solution
1. **Create the main window hidden** (`"visible": false` in `tauri.conf.json`) so Windows can
   drop decorations BEFORE first paint — no decorated→borderless startup flash.
2. **Windows-only `set_decorations(false)` in Rust setup** (`#[cfg(target_os = "windows")]`
   inside the `.setup` closure), then `show()` + `set_focus()` the main window at the END of
   setup on all platforms (replaces the implicit show-at-build; macOS appearance timing is
   unchanged in practice).
3. **In-app window controls**: `WindowControls.tsx` (components/shell) renders
   minimize / maximize-restore / close at the right end of the Topbar, but only when
   `isWindowsPlatform()` (`utils/shellSidecar.ts`) — macOS/Linux render nothing.
4. **Drag + double-click-maximize come free**: the Topbar header has
   `data-tauri-drag-region="deep"`; tauri-core's injected drag script handles mousedown-drag AND
   double-click→`internal_toggle_maximize` on Windows (macOS maximizes on mouseup instead).
   Use the `"deep"` value — the bare attribute only recognizes mousedowns whose target IS the
   header element, which excludes the flex children that cover the bar. `"deep"` instead treats
   any non-interactive descendant as a drag handle; buttons/links remain clickable (and marks
   them `data-tauri-drag-region={false}` only where they sit deep inside a dedicated drag strip).
   Edge resizing + aero-snap still work: tao hit-tests undecorated resizable windows itself
   (WM_NCHITTEST), and the window keeps its shadow (`"shadow"` defaults to true).

### ACL (main window, `capabilities/default.json`) — grant what you call

| Frontend call | Required ACL permission | If missing |
|---|---|---|
| `win.minimize()` | `core:window:allow-minimize` | click no-ops silently |
| `win.toggleMaximize()` | `core:window:allow-toggle-maximize` | click no-ops silently |
| `win.close()` | `core:window:allow-close` | click no-ops silently |
| `data-tauri-drag-region` drag | `core:window:allow-start-dragging` | header drag broken (also silently broken today on macOS!) |
| `win.isMaximized()` | in `core:window:default` | n/a |
| `win.onResized()` | `core:event:allow-listen` (in `core:default`) | icon never flips on aero-snap |

Double-click-maximize via the drag region (`internal_toggle_maximize`) is in
`core:window:default` already. `onResized` is `listen('tauri://resize')` — event-system only.

### Tests Required
- `WindowControls.test.tsx` mocks `@tauri-apps/api/window` + `isWindowsPlatform`; asserts the
  three buttons render only on Windows, each click reaches the right window API, and a resize
  while maximized swaps the maximize→restore icon. Note: `test/setup.desktop.ts` initializes
  i18n with `zh`, so assert the Chinese `t()` strings like `Topbar.test.tsx` does.

---

## Scenario: Click-Through on Transparent Regions

### Problem
A transparent always-on-top window should let clicks on transparent areas pass through to the
desktop, while the mascot sprite remains interactive.

### Decision: do NOT toggle `setIgnoreCursorEvents` for the pet window

The pet window keeps `setIgnoreCursorEvents(false)` for its entire lifetime — the whole 120×120
window receives pointer events at all times. The transparent 20 px border around the 80×80
sprite does NOT pass clicks through to apps behind.

**Why**: the previous best-effort polling approach (60 ms `pet_cursor_probe` + 80×80 sprite
hit-test toggling `setIgnoreCursorEvents`) raced with native drag end. After `startDragging()`
returned, the cursor frequently rested in the 20 px transparent border; the next probe tick
flipped `setIgnoreCursorEvents(true)`, and the next click on the sprite passed through the
window without firing `handlePointerDown`. Symptom: the pet could be dragged once and then
stuck — "drag-once-then-blocked". The proactive `setIgnoreCursorEvents(false)` after drag end
did not help because the probe overwrote it within 60 ms.

**Trade-off**: the transparent border eats clicks (small UX cost — clicks intended for apps
behind the pet's transparent border hit the pet window instead). In exchange, drag and click
become 100 % reliable. Click-through via per-pixel `NSWindow` hit-testing is possible later if
the border's click-eating becomes a real problem, but MVP does not need it.

**What the probe still does**: `pet_cursor_probe` is still invoked periodically, but only for
fullscreen detection (hide the pet while the main editor window is fullscreen, re-show when
not). The cursor / window-position fields remain in the payload for future use; the JS side
ignores them.

### Required ACL (changed)

`core:window:allow-set-ignore-cursor-events` is **no longer required** for the pet window
(no `setIgnoreCursorEvents` calls remain). Keep `core:window:allow-outer-position` (drag-end
position read) and `core:window:allow-show` / `allow-hide` (fullscreen path).

---

## Scenario: Default & Restored Position via Work Area

### Problem
The pet's default bottom-right position must clear the macOS Dock and menu bar regardless of
Dock size, Dock position (bottom / left / right), or screen scale. Using `monitor.size` (the
full monitor rect) for the default-position math clips the mascot under the Dock. Restoring a
saved `petPositionX/Y` from a previous session without clamping also clips when the saved value
is off-screen (e.g. saved on a different monitor or before a margin fix).

### Solution: Rust `pet_get_work_area` + TS `clampPetPosition`

**Rust** (`commands.rs::pet_get_work_area`, registered in `lib.rs`): returns the primary
monitor's **work area in LOGICAL POINTS** with top-left origin, **plus `scale_factor`**:

- macOS: `NSScreen::mainScreen().visibleFrame` — excludes the Dock and menu bar. The native
  NSRect uses bottom-left origin, so flip Y before returning: `y = fullHeight - visOriginY - visHeight`.
  `scale_factor` = `[screen backingScaleFactor]` (2.0 on Retina, 1.0 on non-Retina).
- Other platforms (fallback): the full monitor rect from `app.primary_monitor()`,
  `scale_factor` = `monitor.scale_factor()`.

Payload shape: `{ x: i32, y: i32, width: i32, height: i32, scale_factor: f64 }`. The
`x`/`y`/`width`/`height` are **logical points**, NOT physical px.

**TS** (`petPosition.ts::clampPetPosition`): pure function that clamps a saved LOGICAL
position to a LOGICAL work-area rect so the whole 120×120 window stays on-screen. Returns
the clamped position; the caller persists the clamped value back to `settingsStore` so the
next launch doesn't re-clamp.

**TS** (`petPosition.ts::computeDefaultPetPosition`): unchanged signature — takes the work
area's `{width, height}` (logical) and returns a position **relative to the work area's
top-left** in logical points. The caller adds the work area's `(x, y)` origin to get an
absolute LOGICAL position, then multiplies by `scale_factor` before calling
`set_pet_position`. Margins (`PET_RIGHT_MARGIN`, `PET_BOTTOM_MARGIN`, `PET_MIN_TOP`) are a
small safety inset ON TOP of the work area, not a Dock-clearance buffer.

**Initial restore flow** (`PetApp.tsx`) — note the `× sf` at the `set_pet_position`
boundary and `÷ sf` after `outerPosition()`:

```ts
const workArea = await invoke<PetWorkAreaResult>('pet_get_work_area');
const sf = workArea.scale_factor || 1;
const { petPositionX, petPositionY } = useSettingsStore.getState();  // saved as LOGICAL
if (petPositionX >= 0 && petPositionY >= 0) {
  const clamped = clampPetPosition({x: petPositionX, y: petPositionY}, workArea);
  if (clamped.x !== petPositionX || clamped.y !== petPositionY) {
    useSettingsStore.getState().setPetPosition(clamped.x, clamped.y);  // persist correction
  }
  await invoke('set_pet_position', { x: Math.round(clamped.x * sf), y: Math.round(clamped.y * sf) });
} else {
  const rel = computeDefaultPetPosition({ width: workArea.width, height: workArea.height });
  const abs = { x: workArea.x + rel.x, y: workArea.y + rel.y };  // LOGICAL
  await invoke('set_pet_position', { x: Math.round(abs.x * sf), y: Math.round(abs.y * sf) });
  useSettingsStore.getState().setPetPosition(abs.x, abs.y);       // persist LOGICAL
}
// poller persist: const pos = await getCurrentWindow().outerPosition();  // PHYSICAL
//   setPetPosition(Math.round(pos.x / sf), Math.round(pos.y / sf));     // store LOGICAL
```

### Unit contract

`set_pet_position` (Rust) and `getCurrentWindow().outerPosition()` / `setPosition()` take
/return `PhysicalPosition` — **physical px**. `pet_get_work_area` returns **logical points**
plus `scale_factor`. The size constants in `petPosition.ts` (`PET_WINDOW_SIZE=120`,
`PET_PANEL_WIDTH=600`, margins) are **logical** (they mirror the `tauri.conf.json` window
sizes, which are logical). So:

- **Do all position math in logical points** (workArea is logical; constants are logical).
- **Multiply by `scale_factor` immediately before** any physical-px API
  (`set_pet_position`, `pet_panel_set_position`, `setPosition(new PhysicalPosition(...))`).
- **Divide by `scale_factor` immediately after** any physical-px read
  (`outerPosition()`, `probe.window_x/y` from `pet_cursor_probe`).
- **Persist saved positions as logical** (display-resolution-independent). A `petPosVersion`
  migration key discards pre-fix physical-px saved values (reset to `-1`) so the default
  branch re-runs.

`monitor.size` (the full monitor rect from `@tauri-apps/api/window`) IS physical px — do
NOT mix it with the logical work area. Use the Rust `pet_get_work_area` for both the work
area rect and the scale factor.

---

## Scenario: Secondary Opaque Panel Window (the `pet-panel` quick-action popup)

### 1. Scope / Trigger
- Trigger: adding a second top-level window that is **opaque** (not transparent), always-on-top,
  skipTaskbar, shown on demand from another window, and dismissed via close-button / Esc /
  second-click toggle. The `pet-panel` quick-action window (launcher grid + unified search)
  opened by left-clicking the desktop pet is the canonical case.
- This is the **opaque counterpart** to the transparent `pet` window above: same structural
  `tauri.conf.json` declaration + per-window capability file + hash-route mount, but the body
  background is the editor theme (NOT transparent) and the window hosts real interactive content.

### 2. Signatures
- `tauri.conf.json` `app.windows[]` entry — declared structurally, `visible: false` at launch:
  ```json
  {
    "label": "pet-panel",
    "url": "/#/pet-panel",
    "width": 720, "height": 620,
    "minWidth": 520, "minHeight": 360,
    "resizable": true,
    "decorations": false,
    "transparent": true,
    "alwaysOnTop": false,
    "skipTaskbar": true,
    "shadow": true,
    "visible": false,
    "focus": true,
    "dragDropEnabled": false
  }
  ```
  `minHeight` MUST stay at or below `PET_PANEL_COMPACT_HEIGHT` (360) — the panel opens
  in its compact launcher state, and a larger window minimum makes the OS refuse the
  compact frame (see "Mode-dependent panel height" below).
- Frontend route switch in `main.tsx` (extends the `#/pet` switch — one hash route per secondary
  window):
  ```ts
  const hash = window.location.hash;
  const route = hash.startsWith('#/pet-panel') ? 'pet-panel'
              : hash.startsWith('#/pet')       ? 'pet'
              : 'main';
  route === 'pet-panel' ? <PetPanelApp /> : route === 'pet' ? <PetApp /> : <App />;
  // tag <html> with is-pet-panel-window for scoped CSS (opaque body bg)
  ```
- Rust commands (in `commands.rs`, registered in `lib.rs` `invoke_handler`) — custom `invoke`
  commands own all window mutation (show/hide/position/visibility). `pet_panel_show` calls
  `set_focus()` after `show()` so the panel receives the Esc keydown:
  ```rust
  #[tauri::command]
  pub async fn pet_panel_show(app: tauri::AppHandle) -> Result<(), String> {
      if let Some(w) = app.get_webview_window("pet-panel") {
          w.show().map_err(|e| e.to_string())?;
          w.set_focus().map_err(|e| e.to_string())?;
      }
      Ok(())
  }
  // pet_panel_hide, pet_panel_set_position { x: i32, y: i32 },
  // pet_panel_get_position -> {x,y}, pet_panel_is_visible -> bool
  ```

### 3. Contracts
- **Window label** `pet-panel` scopes `capabilities/pet-panel.json` (`"windows": ["pet-panel"]`).
- **ACL reality**: the panel frontend does NOT call `getCurrentWindow().<api>()` for show/hide/
  position — it uses custom `invoke('pet_panel_*')` commands, which **bypass the ACL** (only
  built-in `core:*` plugin commands are gated). The launcher dispatch's only ACL-gated call site
  is `@tauri-apps/api/event` `emit('pet://menu-action', {action})` → requires
  `core:event:allow-emit`. Over-granting `core:window:allow-*` in `pet-panel.json` is harmless
  (provides future flexibility) but **not required** by the launcher code.
- **ACL reality (per-window label)**: the panel frontend does not call
  `getCurrentWindow().<api>()` for show/hide/position — it uses custom
  `invoke('pet_panel_*')` commands, which bypass the ACL — so its grant is
  small: `core:event:allow-emit` / `allow-listen` (the pet:// menu + broadcast
  channels), the path-mode fs commands (`fs:allow-stat` + `fs:allow-read-dir`
  for the ✓/✗ status row and completions, with an unrestricted `fs:scope "**"`
  so a typed absolute path resolves anywhere), and the write path its own store
  persistence needs (`fs:allow-exists` / `allow-mkdir` /
  `allow-write-text-file` — storageClient writes `~/.folyn/storage/<slice>.json`
  from this realm too). ACL permissions are per-window-label: the main window's
  grant in `capabilities/default.json` does NOT extend to `pet-panel`.
  The `shell:allow-spawn` / `shell:allow-execute` / `shell:allow-stdin-write` /
  `shell:allow-kill`, `dialog:allow-confirm` and
  `clipboard-manager:allow-write-text` grants were removed together with the
  pet AI chat feature (2026-12-12): they existed only for the embedded
  `CliAdapter` (spawn / stdin / kill), its delete-session confirm, and its
  copy buttons. A missing plugin grant is a SILENT no-op at the call site
  (`dialog:confirm` rejects unhandled) or surfaces only on spawn
  (`[错误] Command plugin: shell|spawn not allowed by ACL`) — check the
  window's capability file when moving a component into another realm.
- **Event channel**: reuses the existing `pet://menu-action` channel (same as the native right-
  click menu). The launcher buttons `emit` `{ action: PetMenuAction }`; the main window's existing
  `App.tsx` listener dispatches + `focusMain()`. No new event channel needed.
- **State mirror channels (broadcast + request-response)**: the panel is a separate JS realm
  with its own store instances, so any main-window-owned state the panel must SEE crosses via
  a Tauri event pair: `pet://<thing>-updated` (push, debounced ~300ms) +
  `pet://<thing>-request` (the panel's mount effect emits it AFTER registering its
  listener — the main window's initial push fired before the panel mounted, so the
  request-response snapshot covers the mount-after-push gap; the broadcast's listener
  re-emits the current state). Two shapes: store-owned state uses a
  `start<Thing>Broadcast()` module started from `MainWindowChrome.tsx` once
  `settingsLoadDone` resolves — established instances: `pet://file-tree-updated` (vault
  tree, `startFileTreeBroadcast` in vaultStore.ts), `pet://providers-updated`
  (`startProvidersBroadcast` in aiConfigStore.ts), and — PRD 12-09-pet-search-external-files
  — `pet://external-files-updated` (`startExternalFilesBroadcast` in
  store/externalFilesBroadcast.ts; payload `{ folders: ExternalFolder[]; files:
  ExternalFile[] }` — pinned external-folder trees + MRU external files) feeding the panel
  search's「外部文件」 group (rendered after the vault Files group). The settings blob
  (`pet://settings-updated` / `pet://settings-request`) is the OTHER shape — a
  persist-layer broadcast (`settingsPersistence.ts` emits it on every debounced persist,
  whichever realm persisted, plus the main window's startup `loadSettings`), with the
  request answered in `usePetHostBridge` via `collectPersistedBlob()` — NOT a
  MainWindowChrome-started broadcast. Rules (both shapes): the MAIN window owns the
  authoritative stores and their init()/persist lifecycle — the panel's instances are
  write-only-via-mirror (`setState` from the listener; NEVER call their `init()` there —
  it would re-read `~/.folyn/storage/` and fight the main window's persisted list).
  Opening a mirrored item still routes cross-window (`emitNavigateExternalPath` →
  `pet://bubble-action` with an `external-path` target → main-window `openExternalPaths`),
  never via in-realm fs. The MRU-under-folder dedupe rule (folder tree hit wins) lives in
  the shared `utils/isUnderFolder.ts` (extracted from ExternalSection.tsx) so the Files
  panel and the pet search always agree on which rows exist.
- **`PetMenuAction` extension**: the union was extended from 4 (native menu) to 9 (4 native +
  5 launcher-only: `daily-note`, `global-search`, `clip-from-url`, `command-palette`,
  `toggle-theme`). The Rust `pet_ctx_menu_action` mapping recognizes all 9 strings so the
  contract stays uniform even though the native menu only renders 4 — the launcher emits the
  other 5 directly from the frontend.
- **Native-dialog blur guard in the hide commands**: `tauri-plugin-dialog` always parents its
  confirm/ask/open/save dialogs to the CALLING window (`builder.parent(&window)` in its
  commands), and rfd presents a parented message dialog as a SHEET on that window (macOS
  `beginSheetModalForWindow`) or an owned modal (Windows — modal dialogs disable their
  owner). The sheet starting resigns the parent's key-window status → `tauri://blur` → the
  unpinned blur-auto-hide invokes the hide command → hiding the window tears the attached
  dialog down with it → the sheet vanishes mid-question (originally observed
  when a native confirm was opened from the pet panel). Both `pet_panel_hide`
  (commands/pet_panel.rs) and
  `hide_extension_tool_window` (commands/webview_commands.rs) therefore call
  `window_has_modal_dialog` (pet_common.rs: macOS `attachedSheet != nil` via main-thread
  dispatch + channel; Windows `IsWindowEnabled(hwnd) == 0`) BEFORE hiding and skip while a
  dialog is up. When the dialog ends the parent re-gains key → `tauri://focus` re-arms the
  blur-auto-hide, so the panel still closes on the NEXT real outside click. Any FUTURE
  hide path for a panel that hosts native dialogs must carry the same guard — do not hide a
  window out from under the modal dialog attached to it.
- **Windows WebView2-child focus in `focus_panel`**: the macOS path calls
  `makeFirstResponder(wkwebview)` after `set_focus()` because `set_focus()` makes the
  window key but NOT the WKWebView first responder. Windows has the SAME gap one layer
  down: `set_focus()` (Tauri → `SetForegroundWindow` + wry `WebView::focus()` =
  `controller.MoveFocus(PROGRAMMATIC)`) makes the panel window the foreground window
  (confirmed by Windows diagnostic logs — `GetForegroundWindow() == panel hwnd` on the
  show path) BUT does NOT give the WebView2 child HWND the Win32 keyboard focus.
  `MoveFocus` only relays focus INTO the WebView once the container already has Win32
  focus — it does not itself grant focus. wry's container window proc handles `WM_SETFOCUS`
  by `SetFocus(GetWindow(container, GW_CHILD))` (hand focus to the WebView doc child), but
  that handler only fires when the CONTAINER receives `WM_SETFOCUS` — and Tauri's
  `set_focus()` never calls wry's `focus_parent()` (which would `SetFocus` the container),
  so the container never gets `WM_SETFOCUS`, so the WebView doc child is never focused.
  Result: the panel is foreground but `document` gets no `keydown` (Esc won't close without
  a click) and the search box's `.focus()` shows no caret ("没有自动聚焦"). A click on
  the search box works only because the click routes through the WebView and hands it
  focus directly. `focus_panel` (in `commands/pet_panel.rs`) therefore explicitly
  `SetFocus`es the first child of the panel window (the `WRY_WEBVIEW` container wry
  creates) — this triggers the container's `WM_SETFOCUS` handler, which `SetFocus`es the
  WebView doc child (mirrors wry's own `focus_parent()` + `WM_SETFOCUS` chain, made
  explicit because Tauri's `set_focus()` stops short of it). No foreground-lock concern:
  `SetFocus` within an already-foreground window is always allowed (the lock is on
  cross-process `SetForegroundWindow`, not in-window `SetFocus`); idempotent. Called
  inline off the async-runtime thread (`SetFocus`/`GetWindow` are stable user32 entrypoints
  safe to call off the GUI thread — wry's `focus_parent` does the same). Uses
  `SetFocus` (`Win32_UI_Input_KeyboardAndMouse`) + `GetWindow`/`GW_CHILD`
  (`Win32_UI_WindowsAndMessaging`), both already enabled. By the time
  `pet://panel-focus-search` fires (after `applyPanelFrame`'s two `focus_panel` calls),
  the WebView2 child has focus → `document` receives `keydown` (Esc) and `.focus()` shows
  a caret. macOS is unaffected (the `#[cfg(target_os = "windows")]` block is skipped; the
  macOS `makeFirstResponder(wkwebview)` path still handles Esc + DOM focus).
  - **Do NOT** re-add a `SetForegroundWindow`/`AttachThreadInput`/Alt-`SendInput`
    "foreground-steal" to this path — an earlier fix chased a foreground-lock hypothesis
    that the diagnostic logs disproved (`GetForegroundWindow() == panel hwnd` already, so
    the steal's idempotent guard skipped it every call — it was dead weight). The bug is
    the WebView2 child focus, not the window foreground.

### 4. Validation & Error Matrix

| Frontend action | Mechanism | Required ACL | If missing |
|---|---|---|---|
| show / hide / position the panel | custom `invoke('pet_panel_*')` | none (custom cmds bypass ACL) | n/a — check `invoke_handler` registration |
| `emit('pet://menu-action', …)` from the panel | `@tauri-apps/api/event` | `core:event:allow-emit` on `pet-panel` | launcher button looks clicked but main window never receives the action |
| chat: spawn `claude` CLI via `CliAdapter` | `@tauri-apps/plugin-shell` `spawn`/`execute` | `shell:allow-spawn` + `shell:allow-execute` on `pet-panel` (scoped to `claude-cli` sidecar, same `/bin/sh` + `args: true` as main window) | `[错误] Command plugin: shell\|spawn not allowed by ACL` on first `send()` — chat inert |
| chat: stream stdin / kill process | shell `stdinWrite` / `kill` | `shell:allow-stdin-write` + `shell:allow-kill` on `pet-panel` | stream hangs / stop button no-ops |
| chat: read/write the neutral `workingDir` under appData | `@tauri-apps/plugin-fs` | `fs:allow-mkdir` + `fs:allow-exists` + `fs:allow-read-file` + `fs:allow-read-text-file` + `fs:allow-write-file` + `fs:allow-write-text-file` + `fs:create-app-specific-dirs` on `pet-panel` (the former `fs:scope-appdata-recursive` was subsumed by the unrestricted `fs:scope "**"` below; the chat itself still only touches appData) | adapter `start()` fails to create/use the workingDir |
| search path mode: `stat` / `readDir` TYPED absolute paths in-realm (PRD 11-28-open-external-path) | `@tauri-apps/plugin-fs` | `fs:allow-stat` + `fs:allow-read-dir` + `fs:scope "**"` on `pet-panel` (the open itself routes cross-window via `pet://bubble-action`-style `emit` → main window `openExternalPaths`) | status row always shows ✗ missing; completions list stays empty |
| search external-files group: mirror push (`pet://external-files-updated`) + request-response (`pet://external-files-request`) (PRD 12-09-pet-search-external-files) | `@tauri-apps/api/event` `listen` + `emit` | none beyond `core:default` (listen) + `core:event:allow-emit` on `pet-panel` (already granted) — the panel searches MIRRORED state, no fs calls | the「外部文件」 group stays silently empty; no error surfaces |
| provider config mirror (`pet://providers-updated` listen + `pet://providers-request` emit) in the `extension-tool-panel` realm — the full-page extension popup's `ai.pairs()` and the builtin translation panel's model selector | `@tauri-apps/api/event` `listen` + `emit` | `core:default` (listen) + `core:event:allow-emit` on `extension-tool-panel` (already granted) — the realm reads MIRRORED state, no fs calls into `~/.folyn/providers/` | a trusted page's AI panel reports 「尚未配置可用模型」 while the main window's providers work |
| Esc / close-button / second-click dismiss | custom `invoke('pet_panel_hide')` | none | n/a |
| fullscreen guard before show | `invoke('pet_cursor_probe')` → `main_fullscreen` | none | n/a |
| on-screen position clamp | `invoke('pet_get_work_area')` + TS `computePanelPosition` | none | n/a |

### 5. Good / Base / Bad Cases
- **Good**: structural window in `tauri.conf.json` (`visible:false`); custom `invoke` commands for
  all mutation; position the panel via `pet_panel_set_position` BEFORE `pet_panel_show` so it
  appears at the right spot in one frame (no flash at the default origin); fullscreen guard first;
  attach the panel via `computePanelPosition` so one of the panel's four corners sits
  `PET_PANEL_GAP` away from the pet **mascot icon's** diagonally-opposite corner on BOTH axes — the
  visible mascot is `PET_MASCOT_SIZE` (88×88) centered inside the 120×120 `pet` window (16px
  transparent margin on each side; see `.pet-mascot` in `pet.css`), so attaching to the icon's
  corner (not the window's) makes the panel visually touch the mascot. The corner is picked by
  comparing the pet's center to the work-area center on each axis (4 quadrants), so the
  panel prefers the quadrant with more room. `computePanelPosition` then calls
  `clampPanelPosition` with the actual size; visibility takes priority over
  avoiding the mascot. Never leave a fitting panel off-screen just to keep the icon gap.
  `computePanelPosition` takes the **actual panel size** as a third arg (default constants for
  first-ever open, the saved logical size for subsequent opens) so a user-resized panel's corner
  still tracks the pet — passing the hardcoded default 600×840 when the panel has been resized
  larger would leave the corner drifting off the pet.
- **Shortcut panel placement (centered)**: `openPetPanelCentered` uses `getPetCursorContext`
  ONLY to select the DISPLAY the user is looking at (the one under the cursor) and to obtain that
  display's logical work area + scale factor. The panel is then CENTERED in that work area via
  `computeCenteredPanelPosition(workArea, panelSize)`
  (`x = workArea.x + (workArea.width - panelSize.width) / 2`, rounded; same for `y`). The cursor
  coordinates are never added to the position — a global shortcut is a keyboard gesture, so the
  panel must not land wherever the mouse happens to rest. On one monitor this is simply "screen
  center" (Spotlight-style); on several it surfaces on the monitor the user is working on instead
  of jumping to another display.
  Because the cursor still selects the display, the coordinate normalisation stays mandatory:
  On macOS, Tao scales `cursorPosition()` by the **primary** monitor's factor,
  but `monitorFromPoint(x, y)` compares with **logical** `CGDisplayBounds`.
  Divide the cursor by `primaryMonitor().scaleFactor` BEFORE querying the
  monitor. Divide the returned work area by the **destination** factor.
  On Windows/Linux, query with physical cursor coordinates and then divide
  cursor + work area by the destination factor. Passing Retina physical
  coordinates straight to the macOS query only works in part of the screen.
  Missing monitor information throws into the existing logged open-error handler.
  Degenerate case (panel wider/taller than the work area): that axis is pinned to the work-area
  origin, so the panel overflows the far edge rather than starting off-screen.
  The mascot-click path (`openOrTogglePetPanel`) is unaffected — it keeps the pet-icon
  corner-anchoring described above.
  The frame IPC accepts explicit units: `pet_panel_set_position(position: Position)`
  and `pet_panel_set_size(size: Size)`, serialized with the SDK's `Position` /
  `Size` wrappers. The macOS shortcut sends Logical values, so the panel's
  previous screen scale cannot distort the first open or post-show reassertion.
  Mascot-click opens also send Logical values on macOS, avoiding the old
  popup screen scale during a cross-monitor move. Other platforms send
  Physical values. Do not send bare x/y or width/height args.
  `resolveAndPersistPanelSize` only updates the store; native resizing belongs
  to `applyPanelFrame`, after the units have been resolved.
  Tests: `petCursor.test.ts` covers the whole Retina display, mixed-DPI negative
  screen origins and Windows queries (display selection); `petPosition.test.ts` covers centering,
  negative-origin displays and oversized panels. Native screen queries can be verified with a standalone
  Tao probe linked to existing build artifacts; full popup behavior needs a
  desktop smoke test.
- **Stable panel size**: the default is 720×620 logical points (the 720 width is
  shared by the compact tile-grid launcher and the chat — PRD 12-11); a user resize is
  retained on subsequent opens. Work-area bounds affect **position only**.
  Never shrink or overwrite the saved dimensions to fit a different screen.
  The visible-panel persistence poll reads the panel's current scale each tick,
  and discards samples spanning a scale change. Never cache the first 2x scale:
  moving to a 1x display would record 720×620 as 360×310. Skip hidden and maximized
  frames so those cannot overwrite normal user dimensions. The regression in
  `PetPanelApp.test.tsx` exercises 2x → 1x, manual resize, and hidden-frame changes.
- **Panel size version-gate (auto-invalidation on default bump)**: the saved `petPanelWidth/Height`
  in `settingsStore` is **version-gated** by `petPanelSizeVersion` (persisted) vs the
  `PET_PANEL_SIZE_VERSION` constant in `petPosition.ts`. The open gesture (`PetApp.tsx`) and the
  panel mount-restore (`PetPanelApp.tsx`) both call `resolvePanelSize(saved, savedVersion)`
  — a pure helper that returns the saved logical size (with native minimums) when the version matches, or the current
  default (`PET_PANEL_WIDTH`/`PET_PANEL_HEIGHT`) when it doesn't (mismatch or first-ever open with
  `saved.width <= 0`). After applying the default, the caller persists the new size + new version so
  subsequent opens are stable. The persist poll saves the version alongside the size so a user
  resize after a migration is respected on next open. **Bump `PET_PANEL_SIZE_VERSION` whenever the
  default size changes** — forgetting means users keep the old default (same as today's bug). The
  hard-replace policy: a version bump resets ALL user resizes (a user who resized before the bump
  sees the new default, not their old resize). `0` is reserved for "pre-versioning / unset" so any
  existing user with version `0` (or a missing field) mismatches the current constant and gets
  migrated on next open. Panel POSITION (`petPanelX/Y`) is NOT version-gated — it is recomputed
  every open via `computePanelPosition` and is therefore never stale.
- **The opacity show-gate must never be the only reveal path**: `.pet-panel-root` starts at
  `opacity: 0` so the pre-show frame re-assert is never visible, and `pet://panel-fade-in`
  (emitted by the open gesture in the `pet` realm, AFTER the post-show re-assert) is what sets
  `is-visible`. That one event is a fragile hinge — a webview reload (dev HMR, crash recovery)
  resets the DOM to `opacity: 0` while the window stays visible and no new fade-in will ever
  arrive for that show, leaving an opaque-but-empty window (the "blank white panel" bug). Keep
  TWO independent reveal paths: a mount-time `pet_panel_is_visible` read (covers reloads) and
  the window-scoped `tauri://focus` listener (fires on every real show, since `pet_panel_show`
  makes the panel key). A new show path added later must not rely on fade-in alone either.
- **Dismiss motion: one deferred hide, everything else instant.** `.pet-panel-root` fades in
  (`opacity 0→1`, `scale .975→1`, 220ms `cubic-bezier(.22,1,.36,1)`, driven by `is-visible`
  from `pet://panel-fade-in`). A **user-initiated** dismiss — Esc, the × control, or a tile
  opening its tool popup — adds `.is-closing` (opacity 0, `scale .985`, 120ms) and only
  invokes `pet_panel_hide` after `PANEL_CLOSE_ANIMATION_MS` (120, must stay in sync with the
  CSS duration). Every NON-user path stays instant via `hidePanelNow()`: blur auto-hide (the
  user already looked elsewhere), `onDone`/`handleSearchDone`, and the tool-popup hand-off
  that hides the panel itself. Never add the delay to those — it either feels laggy or races
  the hand-off's own `pet_panel_hide`.
  **The class must not leak across a show**: `pet://panel-fade-out` (emitted by Rust on the
  actual hide), the `pet://panel-fade-in` reset, and `hidePanelNow`'s post-hide
  `pet_panel_is_visible` re-read (Rust skips the hide while a modal sheet is attached, so the
  fade-out event never arrives) all clear it. A stale `.is-closing` on the next show means an
  invisible-but-present panel — the blank-panel bug in a new costume.
  Compact ⇄ chat is a NATIVE resize (not animatable), so the BODY crossfades instead:
  `.pet-panel-body.is-switching` (90ms out) → flip + resize → clear (140ms back in). Under
  `prefers-reduced-motion: reduce` the scales/translates drop out and both directions keep a
  120ms opacity transition only.
- **Unlisten rejections are expected**: `unlisten()` rejects when the listener id is already
  gone (double cleanup, or a reload that dropped the backend registration first, surfacing as
  `listeners[eventId].handlerId` on undefined). Cleanups must swallow it — `void unlisten()`
  alone turns every teardown into an unhandled promise rejection in the console.
- **Single panel height**: the panel has ONE body state — the compact launcher
  (big borderless search field + one 7-column row of 最近使用 tiles + a 已固定
  section head and its one 7-column row of pinned tiles + 「全部扩展 ›」 + the
  keyboard hints) at `PET_PANEL_COMPACT_HEIGHT` (content-fit, zero dead space).
  Only the WIDTH is a user choice (the window is resizable): the persist poll
  writes `petPanelWidth` and never a height, and the open frame is the saved
  width × the compact height (`resolvePanelOpenFrame()`). Tool popups —
  translation, inbox — open in the separate `extension-tool-panel` window, so
  the panel never grows into a second mode.
- **Extensions in pet search** — for third-party rows require both
  `entry.enabled` and `openMode` before applying the result limit. An enabled
  collector can have an icon and no launch destination. Built-in panels use
  their appearance flags. Test that text, `/text` and `/` hide the collector
  while keeping a matching popup tool. Render and navigate results in this
  order — extensions, applications, commands, vault files, external files.
  Enter opens the first matching extension by default.
- **Folyn in pet search** — the native catalog excludes Folyn. For a nonempty,
  case-insensitive prefix of Folyn, show the running host first in Applications
  even while the scan is pending. Click and Enter emit `pet://menu-action` with
  `{ action: 'show-main' }` and dismiss the panel. The host has no application
  path and never enters `pet_open_app` or application recents. When the scan
  completes, keep extension and host selections in place. Shift selections in
  later groups by the number of newly inserted apps.
- **Application recents** — the `pet-panel` window shares one catalog between search
  and recent tiles. On startup with saved application ids, call `pet_list_apps`
  before resolving tiles. The returned `{ name, path }[]` also populates the native
  allowlist for `pet_app_icon` and `pet_open_app`. A persisted path alone cannot
  authorize a launch. Skip missing paths before applying the seven-tile limit.
  After `pet_open_app({ path })` succeeds, call `recordRecentTool('app:' + path)`
  to move that id to the front of `recentExtensionIds` alongside extension ids.
  A failed launch leaves order and visibility unchanged. Never route an application
  id through the extension opener or pin control. Test both click and Enter,
  including restored history before the first search and a launch that finishes
  after the user has started a new query.
- **Compact launcher selection**. Pointer movement, focus and arrow keys share one
  `TileSelection` across recent and pinned tiles. Only `.pet-panel-tile.is-selected`
  paints the tile background. A separate hover fill or a fading background can
  leave two visible selections. Test moving the pointer between two copies of
  a tool, then pressing an arrow key and Enter with the pointer still.
- **Pinned section: the pin MUST be a sibling of the tile `<button>`.** The compact body has
  two one-row tile grids (最近使用 / 已固定) with a hover-revealed pin in each tile's top-right
  corner. HTML forbids nested interactive content, so the pin cannot live inside the tile
  button — both are siblings inside `.pet-panel-tile-wrap` (`position: relative`, the
  hover/`:focus-within` reveal target), making the grid's direct child the wrapper instead of
  `.pet-panel-tile`. Two consequences: the pin's `onClick` calls `stopPropagation()` (never
  open the tool), and the grid keyboard's `↵` guard (`target.closest('button')` → do not
  hijack) is what makes `↵` on a focused pin toggle instead of opening the selected tile.
  The keyboard cursor is a **two-row model** (`TileSelection {row, col}` → row = section index,
  empty sections are skipped, `↑↓` switch rows with the column clamped). `pinnedExtensionIds`
  is a fixed-order persisted list capped at one row (7); at the cap the pin is HIDDEN on
  unpinned tiles (simplest, non-misleading) while unpinning stays available. Unresolvable
  pinned ids (disabled / uninstalled) are filtered at RENDER time only — never deleted from
  storage, so re-enabling restores the original slot.
- **Base**: the panel is a normal opaque window — `core:default` covers `invoke`/`listen`; only
  `core:event:allow-emit` must be added on top for the launcher's `emit`.
- **Bad**: calling `getCurrentWindow().show()` from the panel frontend without granting
  `core:window:allow-show` on the `pet-panel` label → silent swallow → panel never appears. Use
  custom `invoke` commands instead (bypass ACL, host controls focus/position atomically).

### 6. Tests Required
- **Event contract test**: the `PetMenuAction` union, `PET_MENU_ACTIONS`, `PET_NATIVE_MENU_ACTIONS`,
  and `PET_LAUNCHER_ACTIONS` arrays must stay in sync with the Rust `pet_ctx_menu_action`
  id→action map (assert in `PetContextMenu.test.tsx`). The native and launcher sets must be
  disjoint; their union must equal `PET_MENU_ACTIONS`.
- **Positioning unit test**: `computePanelPosition` (corner attaches to the pet **mascot icon**
  (88×88 centered in the 120×120 `pet` window — `PET_MASCOT_SIZE`) per quadrant —
  bottom-right pet → panel bottom-right at icon top-left minus gap on both axes; degenerate tiny
  work area still no-overlap with the icon bounds (panel may overlap the window's transparent
  16px margin); the actual panel size is passed as a third arg so a resized panel's corner
  still tracks the pet) + `clampPanelPosition` (all four edges + degenerate work area) — see
  `petPosition.test.ts`.
- **Launcher dispatch test**: each launcher button emits the correct `pet://menu-action` payload
  and calls `pet_panel_hide` for main-window-targeting actions; Clip-from-URL toggles the inline
  form instead (no emit, no hide) — see `PetLauncher.test.tsx`.
- **External-files mirror + search contract test** (PRD 12-09-pet-search-external-files): the
  panel's mount effect emits `pet://external-files-request` after registering its
  `pet://external-files-updated` listener; `startExternalFilesBroadcast` pushes the initial
  snapshot, answers requests, re-emits on store change (debounced), and stops cleanly; the
  search's「外部文件」 group renders mirrored folder trees + MRU (MRU-under-folder deduped via
  the shared `isUnderFolder`), keeps `data-search-index` 1:1 with the flattened order
  extensions → commands → files → external files, and picking a row re-fires the exact
  `pet://bubble-action` external-path payload the typed-path mode emits — see the
  `external files search group` / `external files broadcast` describe blocks in
  `PetPanelApp.test.tsx`.

### 7. Wrong vs Correct

#### Wrong — drive the secondary window from frontend `getCurrentWindow()` calls
```ts
// panel frontend on mount
const win = getCurrentWindow();
await win.setPosition(new LogicalPosition(x, y));  // needs core:window:allow-set-position
await win.show();                                   // needs core:window:allow-show
await win.setFocus();                               // needs core:window:allow-set-focus
// forgetting any of the 3 capability entries → silent swallow → panel inert
```

#### Correct — custom `invoke` commands own all mutation; position before show
```ts
// caller (the pet window) opens the panel
const probe = await invoke<PetCursorProbe>('pet_cursor_probe');
if (probe.main_fullscreen) return;                       // R4 fullscreen guard
if (await invoke<boolean>('pet_panel_is_visible')) {     // toggle (R8)
  await invoke('pet_panel_hide');
  return;
}
const workArea = await invoke<WorkArea>('pet_get_work_area');
const size = resolvePanelSize(workArea);              // default constants OR clamped saved size
const pos = computePanelPosition({x: probe.window_x, y: probe.window_y}, workArea, size);
await invoke('pet_panel_set_position', pos);             // position FIRST
await invoke('pet_panel_show');                          // then show → no flash
// panel frontend: close button + Esc both call invoke('pet_panel_hide')
```

> **Why custom commands**: they bypass the ACL (so no per-API capability entries to forget),
> let the host set focus + position atomically, and keep all window-state logic in one Rust
> module — the frontend never reasons about `core:window:allow-*` for the panel.

> **Re-assert `set_position` AND `set_size` AFTER `pet_panel_show` too** (macOS hidden-window
> deferral). On macOS, `set_size` and `set_position` on a HIDDEN `NSPanel`/`NSWindow` may not
> take effect reliably — the window manager can defer the frame update until the window is
> ordered in, and `show()` can reset the frame to the last visible position/size. So the
> pre-show `set_position` / `set_size` is best-effort; the authoritative call is the
> **re-asserted** one on the now-visible window, immediately after `pet_panel_show`:
> ```ts
> await invoke('pet_panel_set_position', posPhysical);   // pre-show (best-effort, avoids flash)
> await invoke('pet_panel_set_size', sizePhysical);      // pre-show (best-effort)
> await invoke('pet_panel_show');
> await invoke('pet_panel_set_position', posPhysical);   // re-assert AFTER show (authoritative)
> await invoke('pet_panel_set_size', sizePhysical);      // re-assert AFTER show (authoritative)
> ```
> Same values, so no visible jump. This is also why the version-bump default size fix
> (`PET_PANEL_SIZE_VERSION`) needs the **post-show** `set_size` to take — the pre-show call on
> the hidden window may not apply. Do NOT add a post-show re-assert in `PetPanelApp.tsx`'s
> mount-restore effect — that path runs on a hidden window with no `show()` call to follow;
> the open gesture's re-assert is the authoritative size-set.

---

## Common Mistake: `session_id` Event Lands on the Wrong Session After a Mid-Stream Switch

**Symptom**: user sends in session A, switches to session B while A is still streaming, then
sends in B. The CLI's `session_id` event for A's send arrives late and writes A's
`cliSessionId` onto B (or onto "the current active session") — corrupting B's resume chain so
B's next send resumes A's conversation.

**Cause**: the `onEvent` handler registered for the send reads "the current active session"
from the store AT EVENT TIME (`useStore.getState().activeSessionId`). Because the user switched
sessions between send and the `session_id` event, "active" no longer points at the session that
triggered the send.

**Fix**: the `onEvent` handler must be **closed over the `sessionId` that triggered the send**
and attribute every event (especially `session_id`) to THAT id, never to "current active".
`text`/`error`/`done` callbacks the caller passes should likewise target the send's `sessionId`
(e.g. `appendToLastMessage(sessionId, chunk)`), not "active".

```ts
// session-scoped send handler (main window AiPanel or any per-session adapter
// surface) — handler closed over `sessionId` (the send's session)
async function sendChatMessage(sessionId: string, prompt: string, handlers) {
  const adapter = getAdapterForSession(sessionId);
  const resumeSessionId = useAiStore.getState().sessions.find(s => s.id === sessionId)?.cliSessionId ?? undefined;
  const handler = (event: CliStreamEvent) => {
    switch (event.type) {
      case 'text':       handlers.onToken?.(event.content); break;
      case 'session_id': useAiStore.getState().setCliSessionId(sessionId, event.sessionId); break; // ← sessionId, NOT active
      case 'error':      adapter.offEvent(handler); handlers.onError?.(event.content ?? 'LLM error'); break;
      case 'done':       adapter.offEvent(handler); handlers.onDone?.(); break;
    }
  };
  adapter.onEvent(handler);
  await adapter.send(prompt, { bare: true, resumeSessionId });
}
```

**Test**: start a send for session A, switch active to B before the `session_id` event fires,
emit the event, assert `cliSessionId` was set on A (the send's session), not B. This applies
to ANY session-switching CLI adapter surface, including the main-window AI panel — the handler
must always attribute by the send's session, not by "current active".

**Prevention**: never read `activeSessionId` inside an event handler that was registered for a
specific send. Capture the send's `sessionId` in the closure at registration time.

---



**Symptom**: a new transparent/persistent window is declared in `tauri.conf.json` but its
`@tauri-apps/api/window` calls all no-op at runtime.

**Cause**: `core:default` (granted to the main window via `capabilities/default.json`) does not
extend to the new window's label, and `core:default` omits `show`/`hide`/`is-visible`/`start-
dragging`/`set-ignore-cursor-events` even on its own window.

**Fix**: add `capabilities/<new-label>.json` with `"windows": ["<new-label>"]` and grant every
`core:window:allow-*` matching a frontend call site (see Validation & Error Matrix above).

**Prevention**: when adding a window, run the permission trace test — for every
`getCurrentWindow().<api>(` call site, assert `core:window:allow-<api>` exists for that label.

---

## Common Mistake: Transparent Window Inherits Opaque Body Background

**Symptom**: a transparent always-on-top window (e.g. the pet) renders as an opaque
light-gray square instead of just the sprite — the desktop is not visible through the
"transparent" regions, and click-through on those regions is defeated because there are
no truly transparent regions.

**Cause**: the secondary window reuses the main app's CSS entry (`index.css`), which sets
`html, body { background: var(--bg); }`. Under `[data-theme="light"]` `--bg` is an opaque
color (`#f0f2f8`). `index.html` also hardcodes `<html data-theme="light">`. So the secondary
window's `<body>` paints an opaque background over the Tauri window's transparent surface,
even though `tauri.conf.json` declares `"transparent": true`. Tauri window transparency
only clears the native surface — anything the webview paints on top is on its own.

**Fix**: scope a transparent background override to the secondary window only. The route
switch (`main.tsx` checks `window.location.hash === '#/pet'`) is the natural discriminator:
tag `<html>` with a class for that route, then override in CSS:

```ts
// main.tsx
const isPetWindow = window.location.hash === '#/pet';
if (isPetWindow) document.documentElement.classList.add('is-pet-window');
```

```css
/* pet.css — scoped so the main editor window's theming is untouched */
html.is-pet-window,
html.is-pet-window body {
  background: transparent !important;
}
```

Keep `--acc` available — the mascot uses `var(--acc, #3a6ef0)`, which resolves via fallback
even without a theme applied.

**Prevention**: when a secondary window must be transparent, audit every CSS rule that
sets `background` on `html`/`body`/root containers and confirm each is either scoped away
from the secondary window or overridden to `transparent`. A `transparent: true` flag in
`tauri.conf.json` is necessary but not sufficient — the webview's own background must also
be transparent.

---

## Common Mistake: Mixing Logical Points and Physical Pixels for Window Position

**Symptom**: the pet (or any positioned secondary window) renders in the **center of the
screen** instead of its computed bottom-right default. The diagnostic log shows
`set_pet_position ok` and `outerPosition` matching the expected value — no errors, no
throws, the position logic "works" but the window is in the wrong place.

**Cause**: `pet_get_work_area` returns `NSScreen.visibleFrame` in **logical points**, but
`set_pet_position` / `outerPosition()` / `setPosition()` use `PhysicalPosition` (**physical
px**). On a Retina display (`backingScaleFactor` = 2.0), a logical bottom-right coordinate
like `(1552, 815)` passed directly as physical px lands at logical `(776, 408)` — the
screen center. The code's own header comment even claimed "physical px throughout" while the
implementation fetched logical points from Rust, so the unit contract was self-contradictory.
A `try/catch` around `set_pet_position` does NOT catch this — the call succeeds, it just
places the window at the wrong coordinates. Compounding the silence: the `800ms` poller
reads the wrong physical position, divides nothing, and persists it, so the bug looks
"stable" across restarts.

**Fix**: `pet_get_work_area` now also returns `scale_factor`. Do all position math in
**logical points** (workArea is logical; `PET_WINDOW_SIZE` / margins / `PET_PANEL_*` are
logical because they mirror `tauri.conf.json` logical sizes). Convert only at the physical
boundary: `× scale_factor` immediately before `set_pet_position` / `setPosition(PhysicalPosition)`,
`÷ scale_factor` immediately after `outerPosition()` / `probe.window_x/y`. Persist saved
positions as logical (display-resolution-independent); a `petPosVersion` migration discards
pre-fix physical saved values. See the "Default & Restored Position via Work Area" scenario
for the full contract.

**Prevention**: never trust a comment that asserts the unit of a value — verify against the
producing API. `NSScreen.visibleFrame` is points; `PhysicalPosition` is px; `monitor.size`
is px; `tauri.conf.json` `width`/`height` are logical. When a value crosses a
points↔px boundary, the conversion (`× backingScaleFactor` / `÷ backingScaleFactor`) must
happen at the call site, not be assumed away. If a window is mysteriously centered despite
"correct" position math, suspect a unit mismatch on Retina — add a one-shot file-based
diagnostic (a Rust command that appends to `appDataDir/<name>.log`, bypassing the secondary
window's devtools and fs-permission limits) and read the actual `scale_factor` + the value
passed to `set_pet_position`.

---

## Common Mistake: Secondary Window Calls `useNavStore` Directly Instead of Emitting a Menu-Action

**Symptom**: a "打开设置" / "跳转到 X" button rendered in a secondary Tauri window (voice-orb, pet-panel, pet-bubble) calls `useNavStore.getState().setCurrentPage('settings')` + `setSettingsTab('ai')` and emits `pet://menu-action { action: 'show-main' }`. Clicking it focuses the main window but the main window stays on whatever page it was on — the user expected to land on Settings → AI tab.

**Cause**: secondary Tauri windows are separate JS realms. Each realm gets its OWN instance of every Zustand store (Zustand is module-scoped, and each window has its own module graph). `useNavStore.getState().setCurrentPage('settings')` mutates the SECONDARY window's store instance, which has no UI consuming it — the main window's `useNavStore` is untouched. The `show-main` action in `routePetMenuAction` only calls `focusMain()`, it does not navigate, so the main window comes forward but stays put.

This bug was latent in the pet-panel's old inline AI chat (its "unconfigured AI" CTA) before
being copy-pasted into `VoiceOrbApp.tsx` — every call site had the same wrong pattern.

**Fix**: emit a dedicated `pet://menu-action` payload and let the main window's listener (in the main realm) perform the navStore mutation. Pattern:

```ts
// In a secondary window (voice-orb, pet-panel, pet-bubble) — DO NOT call useNavStore
async function openAiSettingsFromOrb(): Promise<void> {
  if (!isTauri()) return;
  const { emit } = await import('@tauri-apps/api/event');
  await emit('pet://menu-action', { action: 'open-ai-settings' });
}
```

```ts
// In petHostRouter.ts (runs in the main window's realm) — owns the navStore mutation
case 'open-ai-settings':
  useNavStore.getState().setCurrentPage('settings');
  useNavStore.getState().setSettingsTab('ai');
  await focusMain();
  break;
```

Add the new action to the `PetMenuAction` union (`PetContextMenu.tsx`) so the type system catches future callers.

**Prevention**: any secondary window that needs to mutate a store owned by the main window (navStore, editorStore, searchStore, etc.) MUST go through the `pet://menu-action` channel — never call the store from the secondary window's realm. If a new navigation target is needed, add a new `PetMenuAction` value + a new `case` in `routePetMenuAction` rather than reusing `show-main` + a direct store call. The `show-main` action is focus-only by design.

---

## Scenario: Global Keyboard Shortcut (OS-wide, fires when app is unfocused)

### 1. Scope / Trigger
- Trigger: binding an OS-wide keyboard shortcut that fires even when the app is not focused (e.g. summon the pet-panel from any app, global quick-action hotkeys).
- The in-editor `ShortcutItem` keybindings (Cmd+S, Cmd+B, etc.) are NOT global shortcuts — they're consumed by EditorView's keymap and never registered with the OS. Only entries flagged as global (currently `togglePetPanel`) go through this path.

### 2. Signatures
- `Cargo.toml`: `tauri-plugin-global-shortcut = "2"`.
- `lib.rs` plugin registration with a single global handler:
  ```rust
  .plugin(
      tauri_plugin_global_shortcut::Builder::new()
          .with_handler(|app, _shortcut, event| {
              if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                  let _ = app.emit("pet://shortcut-toggle", ());
              }
          })
          .build(),
  )
  ```
- Custom Rust command to swap the bound accelerator at runtime:
  ```rust
  #[tauri::command]
  pub async fn pet_panel_set_shortcut(app: tauri::AppHandle, accelerator: String) -> Result<(), String> {
      use tauri_plugin_global_shortcut::GlobalShortcutExt;
      app.global_shortcut().unregister_all().map_err(|e| e.to_string())?;
      if accelerator.is_empty() { return Ok(()); }
      app.global_shortcut().register(accelerator.as_str()).map_err(|e| e.to_string())?;
      Ok(())
  }
  ```
- Frontend accelerator converter: `keysToAccelerator(["⌘","Shift","Q"]) → "Cmd+Shift+Q"` (see `src/utils/shortcutAccelerator.ts`). Symbol→token map: `⌘→Cmd`, `Ctrl→Control`, `⌥→Alt`, `Shift→Shift`; single-letter keys uppercased; multi-char tokens (e.g. `F5`, `Space`) pass through.

### 3. Contracts
- **Single global handler, swappable accelerator**: the plugin's `with_handler` closure is set ONCE at plugin build time and emits `pet://shortcut-toggle` on every `Pressed` event. `pet_panel_set_shortcut` only swaps WHICH accelerator fires that handler (`unregister_all` + `register`). This keeps the swap atomic and avoids re-binding a closure per rebind.
- **Fire on Pressed only**: filter `event.state == ShortcutState::Pressed` so a single keypress toggles once (not twice on press+release).
- **Custom invoke bypasses ACL**: the frontend calls only `pet_panel_set_shortcut` (a custom `#[tauri::command]`); it never invokes the plugin's built-in `register`/`unregister` commands directly. Custom commands bypass the ACL, so **no capability JSON entry is needed** for global shortcuts. (If the frontend ever needs to call the plugin's built-in commands directly, add `global-shortcut:allow-register` / `allow-unregister` to the relevant window's capability.)
- **Event channel**: `pet://shortcut-toggle` follows the app-private `pet://` prefix convention; payload is `()` (the handler just signals "fire", the frontend decides what to do).
- **Lifecycle**: register the persisted accelerator on `PetApp` mount (the `pet` window is always alive while pet mode is on, so the registration survives main-window hide/show). The OS auto-unregisters on process exit; no explicit unregister-on-unmount is needed.
- **Rebind flow**: `SettingsPage.tsx` `ShortcutEditor`'s `handleKeyDown` calls `updateShortcut` (persists to settingsStore) THEN, if the changed shortcut id is `togglePetPanel`, invokes `pet_panel_set_shortcut` with the converted accelerator. The command's `unregister_all`+`register` makes the new combo take effect system-wide immediately.

### 4. Why
- The pet floats over other apps; the user must summon the panel without switching to Folyn first. In-app `keydown` listeners only fire when Folyn is focused, defeating the purpose.
- Routing through a custom Rust command (instead of the plugin's JS API) keeps the frontend dependency surface small (no `@tauri-apps/plugin-global-shortcut` npm package) and avoids the ACL capability dance for the built-in commands.
- macOS uses Carbon `RegisterEventHotKey` under the hood (via the `global-hotkey` crate) — does NOT require Accessibility permission, unlike CGEventTap-based approaches. No permission prompt on first use.

### 5. Failure / Edge Modes
- **Accelerator parse error**: `register("Cmd+Shift+")` (trailing `+`) returns an `Err`; the command propagates it as a `String` and the frontend logs `[settings] failed to re-register global shortcut`. The OLD accelerator was already unregistered at that point, so a malformed rebind leaves the user with no global shortcut — the frontend should validate before calling (the `ShortcutEditor` recording handler always produces a non-empty, well-formed combo, so this path is defensive only).
- **OS-level conflict**: if another app has the same combo registered globally, the OS resolves the conflict unpredictably (typically the last-registered app wins, but ordering is not guaranteed). Document as a known limitation; do NOT build conflict-detection UI for the MVP.
- **Cross-platform**: the plugin loads on all platforms, but pet mode is macOS-only at present. On non-macOS, no accelerator is registered until the frontend calls `pet_panel_set_shortcut` — harmless no-op.
- **Reset to defaults**: `resetShortcuts` restores `togglePetPanel` to `['⌘','Shift','Q']` in the store, but does NOT call `pet_panel_set_shortcut` — the rebind only takes effect on next app restart (the mount effect re-reads the store). If immediate reset-to-default is needed, wire `resetShortcuts` to also call `pet_panel_set_shortcut`.

### 6. Tests
- `keysToAccelerator` unit tests (`src/utils/shortcutAccelerator.test.ts`): symbol→token map, single-letter uppercasing, multi-char passthrough, empty input, order preservation.
- `settingsStore` test: `DEFAULT_SHORTCUTS` includes `togglePetPanel` with default `['⌘','Shift','Q']`.
- No Rust unit test for `pet_panel_set_shortcut` (it shells out to the plugin's `register`, which needs a live app handle — covered by manual integration testing).

---

## Scenario: Multiple OS-wide Shortcuts (dispatch by HotKey id)

### 1. Scope / Trigger
- Trigger: the app needs TWO or more OS-wide shortcuts at the same time (e.g. pet-panel toggle + voice push-to-talk). The single-shortcut `with_handler` closure from the [Global Keyboard Shortcut scenario](#scenario-global-keyboard-shortcut-os-wide-fires-when-app-is-unfocused) no longer suffices because there is only ONE handler closure for the whole plugin.

### 2. Signatures
- `lib.rs` catch-all dispatches by HotKey identity, not by assuming "the shortcut" = one bound accelerator:
  ```rust
  .plugin(
      tauri_plugin_global_shortcut::Builder::new()
          .with_handler(|app, shortcut, event| {
              // `shortcut: HotKey` — the actual accelerator that fired.
              let pressed = event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed;
              let released = event.state == tauri_plugin_global_shortcut::ShortcutState::Released;
              // Voice push-to-talk: Pressed→start, Released→stop.
              let voice_hotkey = app.state::<voice::VoiceState>();
              if let Some(vhk) = voice_hotkey.voice_hotkey() {
                  if shortcut == &vhk {
                      let _ = app.emit(if pressed { "voice://hotkey-press" } else { "voice://hotkey-release" }, ());
                      return;
                  }
              }
              // Pet-panel: only Pressed, release ignored.
              if pressed { let _ = app.emit("pet://shortcut-toggle", ()); }
          })
          .build(),
  )
  ```
- Per-feature command that registers ONLY its own HotKey (targeted `unregister(prev)` + `register(new)`), NOT `unregister_all`:
  ```rust
  #[tauri::command]
  pub async fn voice_set_global_hotkey(app: tauri::AppHandle, accelerator: String) -> Result<(), String> {
      use tauri_plugin_global_shortcut::GlobalShortcutExt;
      let state = app.state::<VoiceState>();
      // Targeted unregister: only the previously-stored voice HotKey, leaving the
      // pet-panel accelerator intact. `unregister_all` here would wipe BOTH.
      if let Some(prev) = state.voice_hotkey() {
          let _ = app.global_shortcut().unregister(prev);
      }
      if accelerator.is_empty() {
          state.set_voice_hotkey(None);
          return Ok(());
      }
      app.global_shortcut().register(accelerator.as_str()).map_err(|e| e.to_string())?;
      state.set_voice_hotkey(app.global_shortcut().resolve(accelerator.as_str()).ok());
      Ok(())
  }
  ```
- `VoiceState` holds `voice_hotkey: Mutex<Option<HotKey>>` (mirrors `PetSizeState` pattern). `voice_hotkey()` / `set_voice_hotkey()` accessors.

### 3. Contracts
- **ONE `with_handler` closure per app**. Tauri-plugin-global-shortcut does NOT support per-shortcut handlers in Rust — every `register`'d accelerator fires the SAME `with_handler`. Dispatch is by `shortcut: HotKey` parameter inside the closure.
- **Gotcha — the JS API `register(shortcut, handler)` ALSO fires the catch-all**: `@tauri-apps/plugin-global-shortcut`'s `register(shortcut, handler)` does NOT replace the Rust `with_handler`; the JS handler AND the Rust catch-all both fire. For multi-shortcut apps, this means: (a) the JS `handler` for shortcut A would ALSO trigger the Rust catch-all that emits "shortcut B toggled" — a bug. Use the Rust-catch-all-dispatch-by-HotKey-id approach exclusively; do NOT mix in JS-side `register(handler)`.
- **Targeted unregister, never `unregister_all`**: each per-feature command (`voice_set_global_hotkey`, future `foo_set_shortcut`) unregisters ONLY its own previously-stored HotKey. `unregister_all` in any of them would silently wipe every other feature's accelerator — the cross-feature bug that targeted unregister prevents.
- **Event channels**: each feature owns its own `app-private-prefix://` event. Voice uses `voice://hotkey-press` / `voice://hotkey-release` (push-to-talk needs both edges); pet-panel uses `pet://shortcut-toggle` (Pressed only). Do NOT route two features through one channel — the handler closure's dispatch already separates them.
- **HotKey identity**: `shortcut == &stored_hotkey` compares the resolved HotKey object (modifier+key+side), not the accelerator string. Store the `HotKey` returned by `resolve(accelerator)` in the per-feature state, then compare by reference identity in the catch-all.

### 4. Validation & Error Matrix
| Condition | Result |
|---|---|
| Two features register the same accelerator | OS resolves last-registered wins; both catch-all branches see the HotKey but only the matching feature dispatches — the other feature's HotKey never matches, silent no-op. Document as a known limitation. |
| `voice_set_global_hotkey("Cmd+Shift+")` (malformed) | `register` returns `Err`; `set_voice_hotkey(None)` is NOT called, so the previous HotKey stays registered. Frontend should validate before invoke. |
| Pet-panel `pet_panel_set_shortcut` still uses `unregister_all` | ✅ backward-compatible for the SINGLE-shortcut case; but if voice is also active, calling `pet_panel_set_shortcut` would WIPE the voice accelerator. Migrate `pet_panel_set_shortcut` to targeted unregister when a second non-pet shortcut is introduced. |
| Frontend uses `@tauri-apps/plugin-global-shortcut` JS `register(shortcut, handler)` | Both the JS handler AND the Rust catch-all fire for that shortcut. The catch-all's dispatch-by-id still routes correctly IF the HotKey is also stored in `VoiceState` — but the JS handler is redundant and confusing. Don't do it. |

### 5. Good / Base / Bad Cases
- **Good**: two OS-wide shortcuts (pet + voice), each registered by its own per-feature command, catch-all dispatches by HotKey id → each fires its own `app-private-prefix://` event. No cross-fire.
- **Base**: single OS-wide shortcut (pet only). The catch-all falls through to `pet://shortcut-toggle` when `voice_hotkey` is None. Same behavior as the pre-voice spec.
- **Bad**: a per-feature command uses `unregister_all` → rebinding the voice hotkey wipes the pet-panel accelerator; the user's pet-panel toggle silently stops working until app restart.

### 6. Tests
- No Rust unit test for the catch-all (needs a live app handle + OS shortcut registration — manual integration testing).
- `shortcutAccelerator.test.ts` still covers the `keys → "Cmd+Shift+KeyX"` converter shared by both features' frontend rebind flows.
- Manual smoke: set voice hotkey to Cmd+Shift+V → pet-panel toggle (Cmd+Shift+Q) still works → rebinding voice to Cmd+Shift+D does not break pet-panel.

### 7. Wrong vs Correct

#### Wrong — per-feature command uses `unregister_all`
```rust
// voice_set_global_hotkey
app.global_shortcut().unregister_all().map_err(|e| e.to_string())?;  // wipes pet-panel too!
app.global_shortcut().register(accelerator.as_str()).map_err(|e| e.to_string())?;
```

#### Correct — targeted unregister of the previously-stored HotKey only
```rust
if let Some(prev) = state.voice_hotkey() {
    let _ = app.global_shortcut().unregister(prev);  // pet-panel accelerator untouched
}
app.global_shortcut().register(accelerator.as_str()).map_err(|e| e.to_string())?;
state.set_voice_hotkey(app.global_shortcut().resolve(accelerator.as_str()).ok());
```

#### Wrong — frontend uses `@tauri-apps/plugin-global-shortcut` JS `register(shortcut, handler)` for the voice shortcut
```ts
// Frontend registers a JS handler — BUT the Rust with_handler catch-all ALSO fires.
await register('Cmd+Shift+V', (event) => {
  if (event.state === 'Pressed') invoke('voice_start');
});
// Result: the Rust catch-all dispatches by HotKey id → emits voice://hotkey-press
// (correct), AND the JS handler fires (also correct, but redundant). Worse: the
// pet-panel catch-all branch is in the SAME closure — if the JS handler ever
// short-circuits, the Rust branch is unaffected, giving inconsistent behavior.
```

#### Correct — frontend calls only the custom `voice_set_global_hotkey` invoke; Rust catch-all owns all dispatch
```ts
// Settings change → re-register via Rust (which owns HotKey storage + dispatch).
await invoke('voice_set_global_hotkey', { accelerator });
// App.tsx mount effect listens for voice://hotkey-press / voice://hotkey-release
// (emitted by the Rust catch-all) and calls useVoiceInput.getState().start()/stop().
```

**Reference implementation**: `apps/desktop/src-tauri/src/lib.rs` (catch-all dispatch), `apps/desktop/src-tauri/src/voice.rs` (`VoiceState` + `voice_set_global_hotkey`), `apps/desktop/src/App.tsx` (event listener).

## Scenario: Pet Bubble Notification + Configurable OS Notification

### 1. Scope / Trigger
- Trigger: surfacing a desktop-pet event (schedule reminder, task event, external push) to the user as EITHER an in-app speech bubble above the pet OR an OS native notification, with the form user-configurable (`bubble` | `system` | `both` | `off`).
- Three moving parts: a transparent `pet-bubble` NSPanel window (the bubble), a `tauri-plugin-notification` OS-notification path, and a main-window dispatcher that reads the user's `notificationForm` setting and routes a single `pet://notify` event to one or both.

### 2. Signatures
- **Tauri window** (`tauri.conf.json` `app.windows[]`): `label:"pet-bubble"`, `url:"/#/pet-bubble"`, `transparent:true`, `decorations:false`, `skipTaskbar:true`, `visible:false`, `focus:false`, `shadow:true`, size 320×120. Route mounted in `main.tsx` (`#/pet-bubble` → `<PetBubbleApp/>`), checked BEFORE `#/pet` (prefix collision).
- **Rust commands** (`commands.rs`, registered in `lib.rs`): `pet_bubble_show`, `pet_bubble_hide`, `pet_bubble_set_position { x: i32, y: i32 }` — mirror the `pet_panel_*` pattern; custom invoke bypasses the ACL.
- **NSPanel conversion**: `pet_panel_macos.rs` `convert_windows` label list must include `"pet-bubble"` so the bubble gains Dock level + `can_join_all_spaces | full_screen_auxiliary` (fullscreen coverage). A plain `alwaysOnTop` window CANNOT rise over a fullscreen app.
- **Event channels** (typed payload shared Rust↔TS):
  - `pet://notify` — `PetBubblePayload` — trigger sources emit this (the single entry point).
  - `pet://bubble-show` — `PetBubblePayload` — dispatcher re-emits to the `pet-bubble` window when `notificationForm` includes bubble.
  - `pet://bubble-action` — `{ type: 'navigate' | 'action'; actionId?: string; target?: PetBubbleTarget }` — bubble buttons/title AND OS-notification click both emit this; the main window's `handleBubbleAction` is the single routing exit.
- **Dispatcher** (`services/petNotifyDispatcher.ts`, main-window-only):
  - `decideNotification(form): { bubble: boolean; system: boolean }` — pure.
  - `dispatchNotification(payload)` — reads `settingsStore.notificationForm`, routes to bubble emit and/or `osNotify`.
  - `osNotify(payload)` — `requestPermission` → `registerActionTypes` (once) → `sendNotification({ id, title, body, actionTypeId, extra })`; stashes `target` in `Map<id, target>`.
  - `startNotificationClickListener()` → `onAction(cb)` → `targetById.get(notification.id)` → `emit('pet://bubble-action', { type:'navigate', target })`.

### 3. Contracts
- **`PetBubblePayload`** (the contract across Rust demo emit + all future trigger sources):
  `{ text: string; title?: string; kind?: 'info'|'reminder'|'message'|'event'; source?: string; target?: { kind: 'chat'|'task'|'file'|'external-path'|'extension-page'; id: string }; actions?: { id: string; label: string; kind?: 'primary'|'ghost' }[] }`
  - `target.kind = 'extension-page'` (extension notification bubbles): `id` is the full nav id (`ext:<extensionId>.<pageId>`); the main-window router checks it against `extensionPageStore` and `setCurrentPage`s it — a dangling id (extension deactivated) degrades to a plain window-focus. Extension pages navigate from a secondary window only through this target, never a direct store call (see the "Common Mistake" below).
- **`notificationForm`** (`settingsStore`, persisted, default `'bubble'` to preserve pre-feature behavior): `'bubble' | 'system' | 'both' | 'off'`. Hydrate coerces unknown/missing → `'bubble'`.
- **Capability scoping** (per-window-label, ACL reality):
  - `capabilities/pet-bubble.json` (`windows: ["pet-bubble"]`): `core:default` + `core:event:allow-listen` (hear `pet://bubble-show`) + `core:event:allow-emit` (fire `pet://bubble-action`). NO `core:window:*` — all window mutation goes through custom `pet_bubble_*` invoke (bypass ACL).
  - `capabilities/default.json` (`windows: ["main"]`): add `notification:default` — the OS notification is fired from the MAIN window's dispatcher only. The main window's grant does NOT extend to `pet` / `pet-panel` / `pet-bubble`.
- **OS-notification click→target contract**: pass an explicit numeric `id` in `sendNotification({ id, ... })`; stash `target` in a module-local `Map<id, target>`; on `onAction` click, look up by `notification.id`, `delete` (one-shot), emit `pet://bubble-action`. Do NOT rely on `extra` round-trip in the click event — research confirmed it is unreliable across platforms.

### 4. Validation & Error Matrix

| Frontend action | Mechanism | Required ACL | If missing / fails |
|---|---|---|---|
| bubble show/hide/position | custom `invoke('pet_bubble_*')` | none (custom cmds bypass ACL) | check `invoke_handler` registration in `lib.rs` |
| `emit('pet://bubble-show')` from main | `@tauri-apps/api/event` | `core:event:allow-emit` on `main` (in `default.json`) | bubble never shows; main already has it via `core:default`? — NO, `core:default` omits `allow-emit`; verify `default.json` grants it |
| `listen('pet://bubble-show')` in bubble window | `@tauri-apps/api/event` | `core:event:allow-listen` on `pet-bubble` | listener never registers → bubble inert (silent) |
| `emit('pet://bubble-action')` from bubble | event | `core:event:allow-emit` on `pet-bubble` | button click looks to work but main window never receives the jump |
| `sendNotification` / `registerActionTypes` / `onAction` | `@tauri-apps/plugin-notification` | `notification:default` on `main` | `[错误] notification not allowed by ACL` on first notify |
| OS notification permission | `requestPermission()` | n/a (OS gate, not ACL) | first notify triggers the macOS auth prompt; denied → `osNotify` returns early, bubble path (for `'both'`) still fires |

### 5. Good / Base / Bad Cases
- **Good**: trigger source emits `pet://notify` once → dispatcher reads `notificationForm` → routes to bubble and/or OS notification; OS-notification click → `onAction` → id-lookup → `pet://bubble-action` → `handleBubbleAction` jumps. Single routing exit, single entry point.
- **Base**: `'bubble'` (default) — only the in-app bubble fires; OS notification path is dormant. Existing behavior preserved.
- **Bad**: a trigger source emits `pet://bubble-show` directly (bypassing `pet://notify` + dispatcher) → the user's `notificationForm` setting is ignored (system-only users never see it). Always emit `pet://notify`; only the dispatcher emits `pet://bubble-show`.
- **Bad**: rely on `notification.extra.target` inside `onAction` instead of the `Map<id,target>` lookup → works on some platforms, silently returns `undefined` on others → click does nothing. Use `notification.id` lookup.

### 6. Tests Required
- **Dispatcher routing** (`services/petNotifyDispatcher.test.ts`): `decideNotification` over all 4 forms; `dispatchNotification` emits `pet://bubble-show` only when `bubble`, calls `osNotify` only when `system`, both for `'both'`, neither for `'off'`; OS click `onAction` → id-lookup → `emit('pet://bubble-action', { type:'navigate', target })` → entry deleted (one-shot). Mock `@tauri-apps/plugin-notification` via `vi.mock` (the plugin is NOT in `vitest.workspace.ts` tauriAlias by default — add an alias or `vi.mock` per test).
- **Bubble component** (`components/pet/PetBubbleApp.test.tsx`): TTL auto-dismiss, ✕ close, action/title → `pet://bubble-action` emit, in-flight replacement (no double TTL). The `pet://bubble-show` listener registers on an async microtask — `await waitFor` before asserting.
- **Positioning** (`components/pet/petPosition.test.ts`): `computeBubblePosition` — above pet when room, flips below at the menu-bar top, X clamps to work area, nonzero origin, small pet.
- **Settings** (`store/petStore.test.ts`): `notificationForm` default `'bubble'`; hydrate coerces invalid → `'bubble'`; persist round-trip.

### 7. Wrong vs Correct

#### Wrong — trigger source emits the bubble channel directly, ignoring the form setting
```ts
// some future schedule-reminder trigger
await emit('pet://bubble-show', payload);  // bypasses dispatcher
// user who picked 'system' never sees the reminder
```

#### Correct — single `pet://notify` entry point; dispatcher owns form-based routing
```ts
// any trigger source
await emit('pet://notify', payload);
// dispatcher (main window):
const form = useSettingsStore.getState().notificationForm;
const { bubble, system } = decideNotification(form);
if (bubble) await emit('pet://bubble-show', payload);
if (system) await osNotify(payload);
```

#### Wrong — trust `extra` in the OS click callback
```ts
onAction((n) => {
  const target = (n.extra as any)?.target;  // undefined on some platforms
  if (target) emit('pet://bubble-action', { type: 'navigate', target });
});
```

#### Correct — id-lookup in a module-local map
```ts
sendNotification({ id, title, body, actionTypeId, extra: { target } });
targetById.set(id, payload.target);
onAction((n) => {
  const target = targetById.get(n.id);
  if (target) { targetById.delete(n.id); emit('pet://bubble-action', { type: 'navigate', target }); }
});
```

---

## Common Mistake: `tauri-plugin-notification` Click API Name & `extra` Round-Trip

**Symptom**: OS notification shows, but clicking it does nothing (no jump). Or: code references `onNotificationEvent` / `onClicked` which don't exist — TS build fails or runtime `TypeError: onNotificationEvent is not a function`.

**Cause**: `@tauri-apps/plugin-notification` v2.3.3 exposes `onAction(cb: (notification: Options) => void)` — NOT `onNotificationEvent`, NOT `onClicked`. The click callback receives the full `Options` object (including the `id` you set), but `extra` round-trip in that callback is unreliable across platforms (sometimes `undefined`). Relying on `extra` for the jump target silently breaks on the affected platform.

**Fix**: register a single action type via `registerActionTypes([{ id, actions: [{ id: 'view', title: '查看详情' }] }])` (once per process, idempotent guard), pass `actionTypeId` + an explicit numeric `id` to `sendNotification`, stash the jump `target` in a module-local `Map<id, target>`, and in the `onAction` callback look up by `notification.id` (then `delete` — one-shot). The looked-up target is emitted on `pet://bubble-action` so the existing jump router handles it uniformly.

**Prevention**: when integrating any `@tauri-apps/plugin-*` click/event callback, verify the actual exported symbol name against `node_modules/.pnpm/@tauri-apps+plugin-*/node_modules/@tauri-apps/plugin-*/index.d.ts` before coding — the v2 plugin event API names are not stable across minor versions and several names that appear in docs/issues (`onNotificationEvent`, `onClicked`) do not exist in the shipped types. Do not trust callback-carried custom data (`extra`); pass an explicit `id` and keep a side-table.

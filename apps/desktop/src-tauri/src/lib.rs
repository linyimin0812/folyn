// `objc 0.2` (transitive via `cocoa`) emits `cfg(cargo-clippy)` inside its
// `msg_send!` / `class!` macros — an old clippy-detection hack that Rust
// 1.80+'s check-cfg flags as an unknown cfg. The macro expansion is
// attributed to the `objc` crate (not our call site), so function-level
// `#[allow]` does not suppress it. Crate-level allow is the only effective
// scope. Upgrade `objc` to `objc2` would also fix it but is a larger change
// (Tauri 2's macOS backend uses `objc2` internally already; we add `cocoa`
// only for `NSScreen.visibleFrame` FFI).
#![allow(unexpected_cfgs)]

mod commands;
pub mod errors;
mod extension_commands;
mod extension_security;
mod extension_install;
mod extension_lifecycle;
mod extension_download;
mod extension_fetch;
mod extension_exec;
mod extension_system;
mod extension_net;
mod extension_tcp;
mod extension_web;
mod extension_web_render;
mod extension_rpc;
mod chat;
mod http_client;
mod list_models;
mod voice;
mod pet_api;
mod activity;
mod activity_webhook;
mod pet_window_mgmt;
mod window_utils;

#[cfg(target_os = "macos")]
mod pet_panel_macos;

use tauri::Manager;
use tauri::{Emitter, WindowEvent};

/// Append a startup log line to both `folyn-startup.log` in the OS temp dir
/// and stderr. Used to trace the Windows flash-quit crash that has no visible
/// output. `startup_log` is append-mode; call `truncate_startup_log` once at
/// the start of `run()` so each launch overwrites the previous log.
///
/// Cross-platform paths:
/// - macOS: `$TMPDIR/folyn-startup.log` (usually `/var/folders/.../T/...`)
/// - Windows: `%TEMP%\folyn-startup.log` (usually
///   `C:\Users\<user>\AppData\Local\Temp\folyn-startup.log`)
pub(crate) fn startup_log(msg: impl AsRef<str>) {
    let path = std::env::temp_dir().join("folyn-startup.log");
    let line = msg.as_ref();
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        use std::io::Write;
        let _ = writeln!(f, "{line}");
    }
    eprintln!("{line}");
}

fn truncate_startup_log() {
    let path = std::env::temp_dir().join("folyn-startup.log");
    let _ = std::fs::write(&path, "");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Install a panic hook BEFORE anything else so a panic anywhere in the
    // setup chain is captured to `folyn-startup.log` before the process
    // aborts. `std::panic::set_hook` fires BEFORE the default abort behavior,
    // so the log write completes. The hook also dumps a backtrace when
    // available. This is the single source of truth for "what crashed at
    // startup" — the user pastes `%TEMP%\folyn-startup.log` back.
    std::panic::set_hook(Box::new(|info| {
        startup_log(format!("[PANIC] {info}"));
        let bt = std::backtrace::Backtrace::capture();
        if bt.status() == std::backtrace::BacktraceStatus::Captured {
            startup_log(format!("[BACKTRACE] {bt}"));
        }
    }));
    truncate_startup_log();
    startup_log("[run] starting — panic hook installed");

    // OS file-association launch paths are captured BEFORE the Builder is
    // constructed. Tauri 2 starts loading structurally-declared webviews
    // during `Builder::build()`, and the frontend's mount-time
    // `drain_pending_open_files` invoke can fire before `.setup()` runs —
    // so pushing argv paths inside `setup` would lose the cold-launch race
    // (the same timing that forces managed state onto the Builder chain,
    // see the flash-quit note below). On macOS AND Windows, Launch Services
    // / Explorer hands "Open With" files to the process as positional argv,
    // so pre-populating here makes the cold-launch drain deterministic —
    // independent of whether `RunEvent::Opened` fires in time.
    let pending_open_files = commands::PendingOpenFiles::from_process_args();

    let builder = tauri::Builder::default()
        // ── folyn-extension:// URI scheme ──
        // Registered ONCE at startup (register_uri_scheme_protocol is on
        // tauri::Builder and consumes self — cannot add schemes at runtime).
        // Dispatches by path: folyn-extension://localhost/<id>/<file> reads from
        // ~/.folyn/extensions/<id>/<file>. Each response carries a per-extension CSP
        // header so sandbox extensions cannot reach the network or the host DOM
        // without going through the postMessage RPC bridge.
        //
        // POST `<id>/rpc` is the fetch-RPC endpoint for tool windows: extension
        // JS does `fetch('folyn-extension://localhost/<id>/rpc', { method:
        // 'POST', body })` and the handler emits a `extension-rpc-request` event
        // that the main webview's `toolWindowRpcListener` dispatches through
        // the shared `dispatchExtensionRpc`. Async responder lets us wait for the
        // round-trip without blocking the webview thread.
        .register_asynchronous_uri_scheme_protocol("folyn-extension", |ctx, request, responder| {
            use extension_commands::{
                content_type_for, parse_extension_uri, extensions_dir, EXTENSION_CSP,
            };
            use extension_rpc::{handle_extension_rpc_request, next_rpc_request_id};

            let uri_path = request.uri().path().to_string();
            let (id, file_path) = match parse_extension_uri(&uri_path) {
                Some(v) => v,
                None => {
                    responder.respond(
                        http::Response::builder()
                            .status(400)
                            .body(b"invalid extension uri".to_vec())
                            .unwrap_or_else(|_| http::Response::new(b"invalid extension uri".to_vec())),
                    );
                    return;
                }
            };

            // CORS preflight for the fetch-RPC endpoint. Sandbox extension
            // pages live in iframes with OPAQUE origins
            // (`sandbox="allow-scripts"`, no allow-same-origin), so every RPC
            // fetch is cross-origin. macOS/WebKit does not enforce CORS on
            // WKURLSchemeHandler schemes, but Windows/WebView2 serves the
            // extension origin as `http://folyn-extension.localhost`, where
            // Chromium enforces CORS — the `application/json` POST then
            // preflights with OPTIONS. Answer it with the same permissive
            // CORS the POST response carries (capability/permission checks
            // happen in the RPC dispatch, not here).
            if request.method() == "OPTIONS" && (file_path == "rpc" || file_path.ends_with("/rpc")) {
                responder.respond(
                    http::Response::builder()
                        .status(204)
                        .header("Access-Control-Allow-Origin", "*")
                        .header("Access-Control-Allow-Methods", "POST, OPTIONS")
                        .header("Access-Control-Allow-Headers", "Content-Type")
                        .header("Access-Control-Max-Age", "86400")
                        .body(Vec::new())
                        .unwrap_or_else(|_| http::Response::new(Vec::new())),
                );
                return;
            }

            // POST `<id>/rpc` → fetch-RPC bridge.
            if request.method() == "POST" && (file_path == "rpc" || file_path.ends_with("/rpc")) {
                let body = String::from_utf8_lossy(request.body()).to_string();
                let request_id = next_rpc_request_id();
                let app = ctx.app_handle().clone();
                handle_extension_rpc_request(app, request_id, id, body, responder);
                return;
            }

            // GET path: serve static asset from disk.
            if file_path.is_empty() {
                responder.respond(
                    http::Response::builder()
                        .status(404)
                        .body(b"not found".to_vec())
                        .unwrap_or_else(|_| http::Response::new(b"not found".to_vec())),
                );
                return;
            }

            let dir = match extensions_dir(ctx.app_handle()) {
                Ok(d) => d,
                Err(e) => {
                    responder.respond(
                        http::Response::builder()
                            .status(500)
                            .body(e.as_bytes().to_vec())
                            .unwrap_or_else(|_| http::Response::new(e.as_bytes().to_vec())),
                    );
                    return;
                }
            };

            let file_full = dir.join(&id).join(&file_path);

            // Defense-in-depth: canonicalize and verify the resolved path is
            // still within the extension's directory (prevents symlinks from
            // escaping).
            let canonical = match file_full.canonicalize() {
                Ok(c) => c,
                Err(_) => {
                    responder.respond(
                        http::Response::builder()
                            .status(404)
                            .body(b"not found".to_vec())
                            .unwrap_or_else(|_| http::Response::new(b"not found".to_vec())),
                    );
                    return;
                }
            };
            let extension_root = dir.join(&id);
            let extension_root = match extension_root.canonicalize() {
                Ok(c) => c,
                Err(_) => dir.join(&id),
            };
            if !canonical.starts_with(&extension_root) {
                responder.respond(
                    http::Response::builder()
                        .status(403)
                        .body(b"forbidden".to_vec())
                        .unwrap_or_else(|_| http::Response::new(b"forbidden".to_vec())),
                );
                return;
            }

            let bytes = match std::fs::read(&canonical) {
                Ok(b) => b,
                Err(_) => {
                    responder.respond(
                        http::Response::builder()
                            .status(404)
                            .body(b"not found".to_vec())
                            .unwrap_or_else(|_| http::Response::new(b"not found".to_vec())),
                    );
                    return;
                }
            };

            let ct = content_type_for(&file_path);
            responder.respond(
                http::Response::builder()
                    .status(200)
                    .header("Content-Type", ct)
                    .header("Content-Security-Policy", EXTENSION_CSP)
                    // Extensions are re-installed in place (files swapped under
                    // a stable URL); without no-store WKWebView heuristic-caches
                    // the first response and keeps replaying stale code after
                    // every reinstall until the app restarts.
                    .header("Cache-Control", "no-store")
                    .body(bytes)
                    .unwrap_or_else(|_| http::Response::new(b"error".to_vec())),
            );
        })
        // ── extension init chain ──
        // Each `.plugin(...)` is preceded by a `startup_log` so a extension that
        // panics during init lands a line naming which extension was at fault.
        .plugin({
            startup_log("[extension] shell");
            tauri_plugin_shell::init()
        })
        // Open files/folders in the system file manager (external-file tab icon
        // "open containing folder"). Shell's `open` is URL-only, so this uses
        // the dedicated opener extension instead.
        .plugin({
            startup_log("[extension] opener");
            tauri_plugin_opener::init()
        })
        // OS native notifications (PRD pet-popup-bubble-notification: system
        // notification form). The main window's dispatcher calls the extension's
        // JS API (`sendNotification`/`registerActionTypes`/`onAction`);
        .plugin({
            startup_log("[extension] dialog");
            tauri_plugin_dialog::init()
        })
        .plugin({
            startup_log("[extension] fs");
            tauri_plugin_fs::init()
        })
        .plugin({
            startup_log("[extension] clipboard_manager");
            tauri_plugin_clipboard_manager::init()
        })
        // Global keyboard shortcut extension. A single global handler dispatches
        // by HotKey id: the voice toggle HotKey (stored in
        // `VoiceState::voice_hotkey` by `voice_set_global_hotkey`) emits
        // `voice://hotkey-toggle` on Pressed only (toggle semantics — first
        // press starts recording, second press stops; mirrors openless
        // `qa_hotkey.rs` which filters to `HotKeyState::Pressed` and lets the
        // coordinator interpret press #1 vs #2), a pinned extension-tool
        // popup's background Escape hot key (managed by
        // `extension_tool_set_escape_shortcut`) emits `extension-tool://escape`
        // on Pressed, and any OTHER registered HotKey (the pet-panel toggle
        // managed by `pet_panel_set_shortcut`) emits `pet://shortcut-toggle`
        // on Pressed. WHICH accelerator fires each is swapped at runtime by
        // the respective `*_set_shortcut` commands; this closure only decides
        // the routing. Pet mode is macOS-only at present, but the extension loads
        // on all platforms — non-macOS just never has an accelerator registered
        // until the frontend calls a command. No ACL capability entry is
        // needed: the frontend never invokes the extension's built-in commands
        // directly, only our custom `pet_panel_set_shortcut` +
        // `voice_set_global_hotkey` (custom invoke bypasses the ACL).
        .plugin({
            startup_log("[extension] global_shortcut");
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    use tauri_plugin_global_shortcut::ShortcutState;
                    log::info!("[voice] shortcut handler fired: shortcut={:?} state={:?}", shortcut, event.state);
                    // Voice toggle HotKey? Read the stored voice HotKey from
                    // VoiceState and compare. The stored value is `Copy` so a
                    // brief uncontended lock suffices. Unwrap-to-None on a
                    // poisoned lock so a poisoned lock never breaks the
                    // pet-panel toggle. Toggle mode: only Pressed fires —
                    // Released is dropped (openless parity).
                    let voice_hotkey = app
                        .state::<voice::VoiceState>()
                        .voice_hotkey();
                    let is_voice = voice_hotkey
                        .map(|vh| vh == *shortcut)
                        .unwrap_or(false);
                    if is_voice && event.state == ShortcutState::Pressed {
                        let _ = app.emit("voice://hotkey-toggle", ());
                        return;
                    }
                    let is_escape = app
                        .try_state::<commands::ExtensionToolWindowState>()
                        .and_then(|state| state.escape_hotkey())
                        .map(|hotkey| hotkey == *shortcut)
                        .unwrap_or(false);
                    if is_escape {
                        if event.state == ShortcutState::Pressed {
                            let _ = app.emit("extension-tool://escape", ());
                        }
                        return;
                    }
                    if event.state == ShortcutState::Pressed {
                        let _ = app.emit("pet://shortcut-toggle", ());
                    }
                })
                .build()
        })
        .on_menu_event({
            startup_log("[hook] on_menu_event registered");
            |app, event| {
            let id = event.id().as_ref();
            #[cfg(target_os = "macos")]
            if let Some(action) = id.strip_prefix("browser-") {
                if app.get_webview("main").is_some_and(|wv| wv.window().is_focused().unwrap_or(false)) {
                    let _ = app.emit_to("main", "webview://shortcut", action);
                }
                return;
            }
            // Manual fullscreen toggle for the focused extension tool window
            // (Window menu → "插件弹窗全屏", ⌘⇧F). Tool windows are pinned
            // (alwaysOnTop), which macOS blocks from entering NATIVE
            // fullscreen — so this item uses simple fullscreen instead
            // (`set_simple_fullscreen`, the pre-Lion fullscreen that fills
            // the screen without creating a separate Space). Simple
            // fullscreen accepts always-on-top windows, so the pinned level
            // is kept the whole time (no drop + restore poll). Closing a
            // simple-fullscreen window is also a plain teardown — no Space
            // transition, so no black flash (see the CloseRequested branch
            // below). Native fullscreen remains available via the standard
            // Window menu "Enter Full Screen" (⌃⌘F) and is handled
            // separately.
            if id == "extension-tool-fullscreen" {
                if let Some((label, win)) = app
                    .windows()
                    .iter()
                    .find(|(l, w)| l.starts_with("extension-tool-") && w.is_focused().unwrap_or(false))
                {
                    let state = app.state::<commands::ExtensionToolWindowState>();
                    let already_native = win.is_fullscreen().unwrap_or(false);
                    let in_simple = state.is_simple_fullscreen(label);
                    if already_native {
                        // In native fullscreen (entered via ⌃⌘F): exit it.
                        let _ = win.set_fullscreen(false);
                    } else if in_simple {
                        // Exit simple fullscreen: restore the dock/menu bar
                        // and the windowed frame, keep the pinned level.
                        let _ = win.set_simple_fullscreen(false);
                        state.mark_simple_fullscreen(label, false);
                    } else {
                        // Enter simple fullscreen (no separate Space). It
                        // keeps the tool pinned and closes without a black
                        // flash.
                        let _ = win.set_simple_fullscreen(true);
                        state.mark_simple_fullscreen(label, true);
                    }
                }
                return;
            }
            // Pet tray menu items → emit `pet://menu-action` so the main
            // window's listener (App.tsx) dispatches the action. The tray
            // menu is built in `commands::build_pet_context_menu` (called
            // by `tray_set_enabled`) and shown by the OS tray.
            if let Some(action) = pet_window_mgmt::pet_ctx_menu_action(id) {
                // The size submenu items all map to `set-pet-size`; attach
                // the `{ size }` payload so the frontend applies the right
                // level without re-parsing the menu id.
                if action == "set-pet-size" {
                    if let Some(level) = pet_window_mgmt::pet_ctx_menu_size_level(id) {
                        // Update the shared state so the next menu build
                        // pre-checks the new size radio item even before
                        // the frontend's `set_pet_size` invoke lands.
                        app.state::<commands::PetSizeState>().set_level(level);
                        let _ = app.emit(
                            "pet://menu-action",
                            serde_json::json!({ "action": action, "size": level }),
                        );
                    }
                } else if action == "set-pet-opacity" {
                    if let Some(level) = pet_window_mgmt::pet_ctx_menu_opacity_level(id) {
                        // Update the shared state so the next menu build
                        // pre-checks the new opacity radio item even before
                        // the frontend's `set_pet_opacity` invoke lands.
                        app.state::<commands::PetOpacityState>().set_level(level);
                        let _ = app.emit(
                            "pet://menu-action",
                            serde_json::json!({ "action": action, "opacity": level }),
                        );
                    }
                } else if action == "toggle-pet-click-through" {
                    // Toggle the shared bool so the next menu build flips
                    // the checkmark even before the frontend's invoke lands.
                    let next = !app.state::<commands::PetClickThroughState>().enabled();
                    app.state::<commands::PetClickThroughState>().set_enabled(next);
                    let _ = app.emit(
                        "pet://menu-action",
                        serde_json::json!({ "action": action, "clickThrough": next }),
                    );
                } else {
                    let _ = app.emit(
                        "pet://menu-action",
                        serde_json::json!({ "action": action }),
                    );
                }
            }
        }
        })
        // R8 (lifecycle): when pet mode is on, closing the main editor window
        // must NOT quit the app — the pet is a persistent entry point. So we
        // intercept the main window's close request and just hide it. When
        // pet mode is off, default close behavior (app quit) is preserved.
        // The pet window's visibility is the source of truth for "pet mode
        // active right now", so we don't need a separate cached flag.
        //
        // Fullscreen-aware teardown: with macOSPrivateApi, hiding or
        // destroying a window that is in native fullscreen leaves a black
        // fullscreen Space behind (the Space belongs to the window and macOS
        // doesn't tear it down when the window vanishes mid-transition). So
        // when the window being closed is fullscreen we exit fullscreen +
        // wait for the animation, then hide/close.
        .on_page_load(|webview, payload| {
            if let tauri::webview::PageLoadEvent::Started = payload.event() {
                commands::close_agent_sessions(Some(webview.label()));
                commands::close_collab_bridges(Some(webview.label()));
            }
        })
        .on_window_event({
            startup_log("[hook] on_window_event registered");
            |window, event| {
            let label = window.label();
            let app = window.app_handle();

            if let WindowEvent::Destroyed = event {
                commands::close_agent_sessions(Some(label));
                commands::close_collab_bridges(Some(label));
            }

            // Pet-mode close-to-hide restore: when the main window was hidden
            // while fullscreen, bring it back fullscreen on its next
            // show/focus (dock reopen, pet "show-main", open-file, ...).
            if let WindowEvent::Focused(true) = event {
                if label == "main" {
                    let restore_fullscreen =
                        app.state::<commands::MainWindowFullscreenRestore>().take();
                    if restore_fullscreen {
                        if let Some(main) = app.get_webview_window("main") {
                            let _ = main.set_fullscreen(true);
                        }
                    }
                }
                return;
            }

            if let WindowEvent::CloseRequested { api, .. } = event {
                if label == "main" {
                    let pet_on = app
                        .get_webview_window("pet")
                        .and_then(|p| p.is_visible().ok())
                        .unwrap_or(false);
                    // ponytail: also keep the app alive when the tray icon is
                    // enabled but pet is off — close button hides instead of
                    // quitting so the tray icon stays. Without this, Windows
                    // X-button kills the tray icon and the only way back is
                    // launching the app again.
                    let tray_on = app.tray_by_id(commands::TRAY_ID).is_some();
                    if pet_on || tray_on {
                        api.prevent_close();
                        let fullscreen = window.is_fullscreen().unwrap_or(false);
                        // Remember whether to restore fullscreen on the next
                        // show (see the Focused(true) branch above).
                        app.state::<commands::MainWindowFullscreenRestore>()
                            .set(fullscreen);
                        if fullscreen {
                            // Direct close (native-app feel): the window
                            // vanishes immediately while the Space is
                            // dismissed, then it hides (pet mode keeps the
                            // app alive).
                            let app2 = app.clone();
                            tauri::async_runtime::spawn(async move {
                                window_utils::hide_fullscreen_window_directly(app2, "main").await;
                            });
                        } else {
                            let _ = window.hide();
                        }
                    }
                    // else: default close → app exits (cleanup of pet window
                    // is automatic since it's a child of the app process).
                    return;
                }

                // Detached tools are ordinary native windows. Let close destroy
                // them, after dismissing a native fullscreen Space on macOS.
                #[cfg(target_os = "macos")]
                if label.starts_with("detached-tool-") && window.is_fullscreen().unwrap_or(false) {
                    api.prevent_close();
                    let app = app.clone();
                    let label = label.to_string();
                    tauri::async_runtime::spawn(async move {
                        if let Some(w) = app.get_window(&label) {
                            window_utils::hide_fullscreen_window_directly(app, &label).await;
                            let _ = w.destroy();
                        }
                    });
                    return;
                }

                // Extension tool windows (multi-instance WebviewWindows opened
                // by the extension host, see store/toolWindowStore.ts). Two
                // fullscreen modes, each with its own teardown:
                //
                // 1. NATIVE fullscreen (standard Window menu "Enter Full
                //    Screen" ⌃⌘F) — a macOS Space. Closing mid-Space under
                //    macOSPrivateApi leaves a black Space behind, so close
                //    "directly" like native apps: make the window invisible,
                //    exit fullscreen + wait for the Space to dismiss, then
                //    destroy. The exit transition briefly shows black (the
                //    Space composites the invisible window), but this is the
                //    uncommon ⌃⌘F path.
                //
                // 2. SIMPLE fullscreen (Window menu "插件弹窗全屏" ⌘⇧F,
                //    `set_simple_fullscreen`) — pre-Lion style, NO separate
                //    Space. There is no Space-dismissal animation at all, so
                //    closing is a plain teardown: make the window vanish
                //    instantly (alpha 0), restore the app-global dock/menu-bar
                //    presentation options + the windowed frame synchronously
                //    (no animation), then let the default close destroy it.
                //    No black flash.
                //
                // Non-fullscreen closes proceed untouched (smooth, no black
                // frame). destroy() emits no CloseRequested, so it can't
                // re-enter this handler.
                //
                // NOTE: app-level on_window_event DOES fire for
                // dynamically-created WebviewWindows in Tauri 2 —
                // `WindowManager::attach_window` registers the global
                // listeners for every window created via
                // `WindowBuilder`/`WebviewWindowBuilder`.
                if label.starts_with("extension-tool-") {
                    let state = app.state::<commands::ExtensionToolWindowState>();
                    let fullscreen = window.is_fullscreen().unwrap_or(false);
                    let simple_fullscreen = state.is_simple_fullscreen(label);
                    // Remember the fullscreen mode this tool was closed in so
                    // `open_extension_tool_window` can restore it on the next
                    // open of the same tool.
                    let mode = if fullscreen {
                        Some(commands::ToolFullscreenMode::Native)
                    } else if simple_fullscreen {
                        Some(commands::ToolFullscreenMode::Simple)
                    } else {
                        None
                    };
                    if let Some(tool_key) = commands::tool_key_from_label(label) {
                        state.set_mode(tool_key, mode);
                    }
                    // PET-PANEL LIFECYCLE: never destroy extension tool
                    // windows while the app runs — macOS class-swaps them
                    // into NSPanels (pet_panel_macos::
                    // convert_tool_window_to_panel) and destroying a
                    // class-swapped window on the user-close path throws an
                    // Obj-C exception Rust cannot catch (2026-09-18 crash:
                    // "fatal runtime error: Rust cannot catch foreign
                    // exceptions"). Hide instead, exactly like the pet
                    // panels (`pet_panel_hide`); reopen re-surfaces the same
                    // singleton window.
                    api.prevent_close();
                    // Defensive: leave the popup's own (true) fullscreen
                    // before hiding — an above-menu-bar panel would
                    // otherwise keep covering other apps' menu bars.
                    #[cfg(target_os = "macos")]
                    commands::exit_extension_tool_fullscreen(app, label);
                    if fullscreen {
                        let app2 = app.clone();
                        let label2 = label.to_string();
                        // Native fullscreen (Space) — make invisible, dismiss
                        // the Space + wait for the transition, then HIDE (the
                        // close-to-hide twin of the old destroy dance —
                        // `hide_fullscreen_window_directly`, same as pet-mode
                        // main-window close).
                        tauri::async_runtime::spawn(async move {
                            window_utils::hide_fullscreen_window_directly(app2, &label2).await;
                        });
                    } else if simple_fullscreen {
                        // Simple fullscreen (⌘⇧F, no separate Space): restore
                        // the app-global dock/menu-bar presentation options +
                        // the windowed frame with the window already
                        // invisible, then hide it.
                        #[cfg(target_os = "macos")]
                        if let Some(w) = app.get_window(label) {
                            window_utils::set_window_alpha(&w, 0.0);
                        }
                        let _ = window.set_simple_fullscreen(false);
                        state.mark_simple_fullscreen(label, false);
                        let _ = window.hide();
                        // Restore opacity while hidden so the next show is
                        // never transparent.
                        #[cfg(target_os = "macos")]
                        if let Some(w) = app.get_window(label) {
                            window_utils::set_window_alpha(&w, 1.0);
                        }
                    } else {
                        let _ = window.hide();
                    }
                }
            }
        }
        })
        // ── managed state ──
        // ponytail: MUST be on the Builder chain (not inside `.setup()`) so the
        // state is registered the moment the App is constructed — BEFORE any
        // webview loads. Tauri 2 starts loading structurally-declared webviews
        // during `Builder::build()`, and the frontend can fire an `invoke`
        // (e.g. `pet_panel_set_shortcut` from the pet window's React mount
        // effect) BEFORE the `.setup(|app| { ... })` closure body runs. If
        // `app.manage(...)` lived in setup, `app.state::<T>()` in those
        // commands would panic with "state() called before manage()" — the
        // Windows flash-quit crash. Builder-level `.manage(...)` makes the
        // state visible from t=0.
        .manage({
            startup_log("[builder] manage ExtensionToolWindowState");
            commands::ExtensionToolWindowState::new()
        })
        .manage(commands::pet_apps::AppCatalog::default())
        .manage(extension_net::NetConnections::default())
        .manage(extension_tcp::TcpConnections::default())
        .manage({
            startup_log("[builder] manage PreviousFrontmostApp");
            commands::PreviousFrontmostApp(std::sync::Mutex::new(
                None,
            ))
        })
        .manage({
            startup_log("[builder] manage ExtensionToolFrontmostApp");
            commands::ExtensionToolFrontmostApp(std::sync::Mutex::new(
                None,
            ))
        })
        .manage({
            startup_log("[builder] manage MainWindowFullscreenRestore");
            commands::MainWindowFullscreenRestore::new()
        })
        .manage({
            startup_log("[builder] manage PetSizeState");
            commands::PetSizeState(std::sync::Mutex::new(
                commands::PetSizeState::DEFAULT_LEVEL.to_string(),
            ))
        })
        .manage({
            startup_log("[builder] manage PetOpacityState");
            commands::PetOpacityState(std::sync::Mutex::new(
                commands::PetOpacityState::DEFAULT_LEVEL.to_string(),
            ))
        })
        .manage({
            startup_log("[builder] manage PetClickThroughState");
            commands::PetClickThroughState(std::sync::Mutex::new(
                commands::PetClickThroughState::DEFAULT,
            ))
        })
        .manage({
            startup_log("[builder] manage TrayHidePetItemState");
            commands::TrayHidePetItemState(std::sync::Mutex::new(None))
        })
        .manage({
            startup_log("[builder] manage PetShortcutState");
            commands::PetShortcutState::new()
        })
        .manage({
            startup_log("[builder] manage VoiceState");
            voice::VoiceState::new()
        })
        .manage({
            startup_log("[builder] manage PetApiState");
            pet_api::PetApiState(std::sync::Mutex::new(None))
        })
        .manage({
            startup_log("[builder] manage ActivityWebhookState");
            activity_webhook::ActivityWebhookState(std::sync::Mutex::new(None))
        })
        .manage({
            startup_log("[builder] manage PendingOpenFiles");
            pending_open_files
        })
        .setup({
            startup_log("[hook] setup closure");
            |app| {
            startup_log("[setup] entering setup closure");

            // Voice module beacon. `log::info!` goes nowhere at runtime (no
            // logger installed in the bare Tauri process), so mirror it to
            // `startup_log` so the beacon is actually visible.
            startup_log("[voice] module ready; bundle id=com.folyn.editor");
            log::info!("[voice] module ready; bundle id={}", "com.folyn.editor");

            // External pet notify API (pet-external-notify-api). Local HTTP
            // server on 127.0.0.1; reuses the `pet://notify` dispatcher. The
            // state is registered on the Builder chain above; here we only
            // spawn the server thread. Non-fatal if no port is free.
            startup_log("[setup] pet_api::spawn");
            pet_api::spawn(app.handle().clone());

            // Activity collector webhook server (design §2.1 webhook mode).
            // Same 127.0.0.1-only + bind-retry contract as pet_api; the state
            // is registered on the Builder chain above. Non-fatal on failure.
            startup_log("[setup] activity_webhook::spawn");
            activity_webhook::spawn(app.handle().clone());

            // ponytail: app menu bar is a macOS-only concept (Folyn / Edit /
            // Window submenus with `services`/`hide_others`/`show_all`
            // predefined items). On Windows, `SubmenuBuilder::services()` etc.
            // fail at `build()` time and `app.set_menu(...)` rejects the
            // macOS app-menu pattern; the `?` propagates → setup returns Err
            // → Tauri aborts startup → app flash-quits. So cfg-gate the
            // bootstrap call to macOS. `pet_rebuild_app_menu` (the locale-
            // switch path) is itself a no-op on non-macOS.
            #[cfg(target_os = "macos")]
            {
                startup_log("[setup] build_app_menu");
                if let Err(e) = commands::build_app_menu(app.handle(), "en") {
                    startup_log(format!("[setup] build_app_menu ERROR: {e}"));
                    return Err(e.into());
                }
            }

            // DevTools is opt-in: auto-opening it on every dev launch docks
            // the inspector into the main webview and shrinks the webview's
            // visible frame, which breaks child-webview positioning (the
            // "bottom padding" gap — the body rect stops short of the window
            // bottom). Open it manually when needed (right-click → Inspect or
            // the DevTools shortcut) instead.
            // #[cfg(debug_assertions)]
            // if let Some(window) = app.get_webview_window("main") {
            //     window.open_devtools();
            // }

            // ponytail: Dock stays visible. The previous `set_dock_visibility(false)`
            // put the app into accessory activation policy so the pet would float
            // over fullscreen VS Code without a click — but accessory mode also
            // disables macOS native fullscreen (green traffic-light + Window >
            // Enter Full Screen). User-chosen trade-off: green-button
            // fullscreen wins, pet-over-fullscreen-app loses. If pet visibility
            // over fullscreen apps becomes a requirement again, re-add this call
            // and document the fullscreen trade-off in tauri-window-patterns.md.

            // Apply the pet window's topmost backend at creation (before the
            // first show) so macOS evaluates space membership with the flags
            // already set. NSPanel path converts the window to a real NSPanel
            // (Dock level + fullscreen-auxiliary collectionBehavior); legacy
            // path applies the ScreenSaver level + behavior 770 and spawns a
            // 500ms re-apply thread. See `apply_pet_backend_init` /
            // `spawn_legacy_reapply_thread`.
            let app_handle = app.handle().clone();
            startup_log("[setup] apply_pet_backend_init");
            pet_window_mgmt::apply_pet_backend_init(&app_handle);
            startup_log("[setup] spawn_legacy_reapply_thread");
            pet_window_mgmt::spawn_legacy_reapply_thread(app_handle);

            // Windows: drop the native titlebar. Its left-hand app icon +
            // "Folyn" title and right-hand window controls duplicate the
            // in-app Topbar (logo + name on the left, custom window controls
            // rendered by `WindowControls.tsx` on the right). The main window
            // is declared `visible: false` in tauri.conf.json so the
            // decorations are removed BEFORE the first paint — no
            // decorated→borderless flash at startup. The Topbar header's
            // The Topbar header's `data-tauri-drag-region="deep"`
            // becomes the drag handle (deep covers clicks on its
            // non-interactive children; buttons/links inside stay clickable)
            // and tauri-core also makes double-click toggle maximize on
            // Windows. Tao's undecorated-window hit-testing keeps edge
            // resizing + aero-snap working. macOS/Linux keep the native
            // titlebar untouched.
            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                startup_log("[setup] main window decorations off (windows)");
                let _ = window.set_decorations(false);
            }

            // Show the main window only after setup is done. It is created
            // `visible: false` (see tauri.conf.json) so Windows can drop the
            // native titlebar before first paint; this show call replaces the
            // implicit show-at-build on every platform.
            if let Some(window) = app.get_webview_window("main") {
                startup_log("[setup] show main window");
                let _ = window.show();
                let _ = window.set_focus();
            }

            startup_log("[setup] done — returning Ok");
            Ok(())
        }
        })
        .invoke_handler({
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
            commands::open_file,
            commands::drain_pending_open_files,
            commands::save_file,
            commands::read_clipboard_files,
            commands::clipboard_change_count,
            commands::drag_out_files,
            commands::clipboard_read_image_b64,
            commands::clipboard_write_image_b64,
            commands::create_research_window,
            commands::list_research_windows,
            commands::pick_external_paths,
            commands::create_webview,
            commands::open_extension_tool_window,
            commands::open_extension_page_window,
            commands::detach_extension_tool,
            commands::extension_tool_adopt_frontmost,
            commands::extension_tool_match_pet_panel,
            commands::hide_extension_tool_window,
            commands::extension_tool_lower_if_dialog,
            commands::extension_tool_lower_for_picker,
            commands::extension_tool_restore_level,
            commands::extension_tool_set_fullscreen,
            commands::extension_tool_set_escape_shortcut,
            commands::get_last_extension_tool,
            commands::extension_tool_start_drag,
            commands::navigate_webview,
            commands::close_webview,
            commands::relayout_main_webview,
            commands::set_webview_position,
            commands::hide_all_webviews,
            commands::load_url_webview,
            #[cfg(target_os = "macos")]
            commands::set_browser_menu,
            commands::start_browser_turn,
            commands::stop_browser_turn,
            commands::browser_page_ready,
            commands::check_webview_content,
            commands::sync_chrome_cookies,
            #[cfg(target_os = "macos")]
            commands::import_chrome_profile_cookies,
            commands::list_chrome_profiles,
            commands::read_chrome_bookmarks,
            commands::inspect_agent,
            commands::agent_open,
            commands::agent_write,
            commands::agent_close,
            commands::agent_idle,
            commands::start_collab_bridge,
            commands::stop_collab_bridge,
            commands::collab_respond,
            commands::terminal_create,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_kill,
            commands::scan_file_tree,
            commands::start_vault_watcher,
            commands::stop_vault_watcher,
            commands::toggle_pet_mode,
            commands::show_pet_if_hidden,
            commands::set_pet_position,
            commands::get_pet_position,
            commands::pet_cursor_probe,
            commands::pet_rebuild_app_menu,
            commands::pet_set_cursor,
            commands::pet_get_work_area,
            commands::pet_apps::pet_list_apps,
            commands::pet_apps::pet_app_icon,
            commands::pet_apps::pet_open_app,
            commands::pet_panel_show,
            commands::pet_panel_hide,
            commands::pet_panel_set_focus,
            commands::pet_panel_set_shortcut,
            commands::pet_panel_set_position,
            commands::pet_panel_get_position,
            commands::pet_panel_set_size,
            commands::pet_panel_get_size,
            commands::pet_panel_is_visible,
            commands::pet_bubble_show,
            commands::pet_bubble_hide,
            commands::pet_bubble_set_position,
            commands::pet_bubble_set_size,
            commands::pet_window_scale,
            commands::pet_menu_show,
            commands::pet_menu_hide,
            commands::pet_menu_set_position,
            commands::pet_menu_set_size,
            commands::pet_corner_show,
            commands::pet_corner_hide,
            commands::pet_corner_set_position,
            commands::pet_corner_set_size,
            commands::pet_set_topmost_level,
            commands::pet_make_transparent,
            commands::set_pet_size,
            commands::set_pet_opacity,
            commands::set_pet_click_through,
            commands::exit_app,
            commands::tray_set_enabled,
            activity::activity_push_events,
            activity::activity_get_cursor,
            activity::activity_set_cursor,
            activity::activity_list_events,
            activity::activity_aggregate_metrics,
            activity::activity_list_entities,
            activity::activity_get_entity,
            activity::activity_get_entity_neighbors,
            activity::activity_daily_digest_input,
            activity::activity_get_event_summary,
            activity::activity_set_event_summary,
            activity::activity_insert_collect_run,
            activity::activity_list_collect_runs,
            pet_api::get_pet_api_info,
            pet_api::open_external,
            activity_webhook::activity_webhook_info,
            chat::chat_stream,
            list_models::list_models,
            extension_install::install_extension,
            extension_install::install_extension_zip,
            extension_install::install_extension_from_url,
            extension_lifecycle::list_extensions,
            extension_lifecycle::uninstall_extension,
            extension_lifecycle::approve_extension,
            extension_lifecycle::set_extension_enabled,
            extension_lifecycle::get_extension_record,
            extension_lifecycle::read_extension_file,
            extension_fetch::extension_http_fetch,
            extension_fetch::extension_http_fetch_bytes,
            extension_fetch::extension_http_download,
            extension_fetch::extension_reveal_download,
            extension_fetch::extension_download_path,
            extension_fetch::extension_downloads_list,
            extension_exec::extension_exec,
            extension_exec::extension_exec_kill,
            extension_system::extension_front_window,
            extension_net::extension_net_connect,
            extension_net::extension_net_write,
            extension_net::extension_net_close,
            extension_tcp::extension_net_tcp_connect,
            extension_tcp::extension_net_tcp_read,
            extension_tcp::extension_net_tcp_write,
            extension_tcp::extension_net_tcp_start_tls,
            extension_tcp::extension_net_tcp_close,
            extension_web::extension_web_fetch,
            extension_web_render::extension_web_render,
            extension_web_render::extension_web_cancel_renders,
            extension_web::extension_vault_io,
            extension_web::extension_data_io,
            extension_fetch::fetch_url,
            extension_rpc::extension_rpc_respond,
            voice::voice_start,
            voice::voice_stop,
            voice::voice_cancel,
            voice::voice_insert_text,
            voice::voice_request_accessibility,
            voice::voice_request_microphone,
            voice::voice_request_speech,
            voice::voice_set_global_hotkey,
            voice::voice_orb_hide,
            voice::voice_debug_frontmost,
        ];
            move |invoke: tauri::ipc::Invoke| {
                // Acquisition webviews run untrusted pages. Custom app commands
                // bypass plugin ACL, so deny them before generated dispatch.
                if extension_web_render::is_acquisition_webview(invoke.message.webview_ref().label()) {
                    invoke.resolver.reject("app IPC is disabled in extension render webviews");
                    true
                } else { handler(invoke) }
            }
        });

    // Single-instance guard (Windows + macOS). On Windows, "Open With" on an
    // associated file while Folyn is running launches a SECOND process; on
    // macOS it normally routes to the running instance via RunEvent::Opened,
    // but if the running instance isn't registered as the document handler
    // macOS also spawns a second process instead. In both cases the extension
    // forwards the second argv to the RUNNING instance's callback here,
    // then exits the second process. The callback mirrors the
    // RunEvent::Opened path: buffer AND emit so a still-mounting webview
    // drains on mount and a mounted one receives the event, and surface the
    // main window (pet-mode close-to-hide keeps it alive but hidden). Linux
    // wiring is deferred (no argv capture / single-instance yet) — see PRD
    // 08-16-fix-external-file-open-cold-launch-not-shown.
    #[cfg(not(target_os = "linux"))]
    let builder = builder.plugin({
        startup_log("[extension] single_instance");
        tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // Surface the main window first — a bare double-click on Windows
            // passes no file path; the hidden (close-to-tray) window still
            // needs to come back up. File-arg plumbing below stays gated on
            // non-empty paths so we don't emit spurious open-external events.
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.show();
                let _ = main.set_focus();
            }
            let paths = commands::filter_argv_paths(&argv);
            if paths.is_empty() {
                return;
            }
            startup_log(format!(
                "[open-external] single-instance callback: {} path(s)",
                paths.len()
            ));
            if let Some(pending) = app.try_state::<commands::PendingOpenFiles>() {
                pending.push(paths.clone());
            }
            let _ = app.emit("app://open-external-file", paths);
        })
    });

    builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        // Last logging opportunity before the GUI event loop takes over. If
        // the crash happens AFTER setup returns Ok but during the first event
        // loop tick, this is the final line in `folyn-startup.log`.
        .run({
            startup_log("[run] entering event loop");
            |app, event| {
            #[cfg(target_os = "macos")]
            {
                match event {
                    tauri::RunEvent::Exit => {
                        commands::close_agent_sessions(None);
                        commands::close_collab_bridges(None);
                        commands::terminal_kill_all();
                    }
                    // OS "Open With" / file-association launch (macOS/iOS/Android).
                    // When the user opens a file with Folyn from Finder/Explorer, the
                    // OS hands us the resource as a `file://` URL here. Convert to a
                    // filesystem path and emit it to the frontend, which opens it as
                    // an external (vault-independent) editor tab. Also surface the
                    // main window in case the app was backgrounded.
                    tauri::RunEvent::Opened { urls } => {
                        let paths: Vec<String> = urls
                            .into_iter()
                            .filter_map(|u| {
                                u.to_file_path().ok().map(|p| p.to_string_lossy().into_owned())
                            })
                            .collect();
                        if !paths.is_empty() {
                            startup_log(format!(
                                "[open-external] RunEvent::Opened: {} path(s)",
                                paths.len()
                            ));
                            if let Some(main) = app.get_webview_window("main") {
                                let _ = main.show();
                                let _ = main.set_focus();
                            }
                            // Buffer AND emit: a cold-launch webview that
                            // hasn't mounted its listener yet drains the
                            // paths on mount; a warm-launch webview receives
                            // the event immediately. `try_state` (not
                            // `state`) so a missing/poisoned state can never
                            // crash the event loop.
                            if let Some(pending) = app.try_state::<commands::PendingOpenFiles>() {
                                pending.push(paths.clone());
                            }
                            let _ = app.emit("app://open-external-file", paths);
                        }
                    }
                    // ponytail: macOS dock-click reopen. When the main window is
                    // hidden (pet-mode close-to-hide path) and the user clicks the
                    // dock icon, AppKit fires applicationShouldHandleReopen; Tauri
                    // surfaces it as RunEvent::Reopen. Without this, the dock click
                    // does nothing — the app is alive but no window comes forward.
                    tauri::RunEvent::Reopen { .. } => {
                        if let Some(main) = app.get_webview_window("main") {
                            let _ = main.show();
                            let _ = main.set_focus();
                        }
                    }
                    _ => {}
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = &app;
                // ponytail: RunEvent::Opened / Reopen are macOS-only variants in
                // Tauri 2 (they surface AppKit applicationDidFinishLaunching URL
                // open + applicationShouldHandleReopen). Windows has no equivalent
                // so the variants don't exist in the enum on that target — keep
                // the Exit cleanup (cross-platform) and drop the rest.
                match event {
                    tauri::RunEvent::Exit => {
                        startup_log("[run] RunEvent::Exit");
                        commands::close_agent_sessions(None);
                        commands::close_collab_bridges(None);
                        commands::terminal_kill_all();
                    }
                    _ => {}
                }
            }
        }
        });
}

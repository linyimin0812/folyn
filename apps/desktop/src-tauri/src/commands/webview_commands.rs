use tauri::{Emitter, Manager};

use crate::errors::AppError;

/// Create an embedded webview in the main window from Rust side.
/// Uses initialization_script to inject JS on every page load (handles target="_blank" links).
#[tauri::command]
pub async fn create_webview(
    app: tauri::AppHandle,
    label: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    user_agent: String,
) -> Result<(), AppError> {
    use tauri::webview::WebviewBuilder;
    use tauri::{LogicalPosition, LogicalSize};

    // NOTE: get_webview_window("main") returns None once a child webview
    // (label "wv-…") has been added to the main window, because its
    // internal is_webview_window() check requires ALL webviews on the
    // window to share the window's label. The first browser tab works
    // (no child yet); the second fails with "Main window not found".
    // Resolve the hosting window directly from the main webview instead.
    let window = app
        .get_webview("main")
        .map(|wv| wv.window())
        .ok_or_else(|| "Main window not found".to_string())?;

    let parsed_url = url.parse::<tauri::Url>()
        .map_err(|e| format!("Invalid URL: {}", e))?;

    // JS injected on every page load — opens target="_blank" links in-place.
    let init_script = r#"
        (function() {
            if (window.__tauriLinkHandlerInstalled) return;
            window.__tauriLinkHandlerInstalled = true;

            // Fit the loaded page to the webview width with NO horizontal
            // scroll and NO clipped content:
            //  - strip default UA body margin/padding (looks like padding on
            //    all sides, including the bottom);
            //  - if the page's natural content width exceeds the viewport
            //    (baidu.com et al. ship a fixed/min width larger than the
            //    window), shrink the whole document with CSS `zoom` so every
            //    pixel is visible — content is not clipped and there is no
            //    horizontal scrollbar; vertical scrolling stays intact.
            // `zoom` (not `transform: scale`) is used because it keeps
            // position:fixed elements and layout coordinates correct and
            // reflows the document rather than painting it at a scale.
            // The natural (un-zoomed) width is measured by clearing zoom
            // first, so a previously-applied zoom can't shrink scrollWidth
            // and make us think the page fits (which would clear zoom, widen
            // the page, and re-trigger zoom in a flicker loop).
            // Re-evaluated on load + a couple of beats later (late site CSS /
            // lazy images) and on resize. Re-injected on every navigation
            // (init_script runs on each top-level document load).
            var RULES = 'html,body{margin:0!important;padding:0!important;overflow-x:hidden!important;}';
            function injectFitStyle() {
                var head = document.head || document.documentElement;
                var existing = document.getElementById('__folynFitStyle');
                if (existing) existing.remove();
                var s = document.createElement('style');
                s.id = '__folynFitStyle';
                s.textContent = RULES;
                head.appendChild(s);
            }
            injectFitStyle();
            function applyZoomToWidth() {
                var html = document.documentElement;
                if (!html) return;
                // Measure the page's NATURAL content width (zoom cleared) so
                // a previously-applied zoom can't shrink scrollWidth and make
                // us think the page fits.
                var prevZoom = html.style.zoom;
                html.style.zoom = '';
                var vw = window.innerWidth || html.clientWidth;
                var sw = Math.max(html.scrollWidth, document.body ? document.body.scrollWidth : 0);
                if (!vw) { html.style.zoom = prevZoom; return; }
                if (sw <= vw + 1) return; // fits already — leave zoom cleared
                var ratio = vw / sw;
                if (ratio >= 1) return; // only ever shrink to fit
                ratio = Math.max(0.1, Math.round(ratio * 1000) / 1000);
                html.style.zoom = String(ratio);
            }
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', injectFitStyle, true);
            }
            window.addEventListener('load', applyZoomToWidth, true);
            var lateT1 = setTimeout(applyZoomToWidth, 600);
            var lateT2 = setTimeout(applyZoomToWidth, 2000);
            var lateT3 = setTimeout(applyZoomToWidth, 4000);
            window.addEventListener('resize', applyZoomToWidth, true);
            // Re-inject the overflow style if <head> changes so a site that
            // re-declares overflow-x can't re-enable horizontal scrolling.
            var mo = new MutationObserver(function(){ injectFitStyle(); });
            mo.observe(document.documentElement, { childList: true, subtree: false });
            window.addEventListener('beforeunload', function(){
                clearTimeout(lateT1); clearTimeout(lateT2); clearTimeout(lateT3);
            }, true);

            // Intercept clicks on links with target="_blank" to navigate in-place
            document.addEventListener('click', function(e) {
                var el = e.target;
                while (el && el.tagName !== 'A') el = el.parentElement;
                if (!el || !el.href) return;
                if (el.target === '_blank' || el.target === '_new') {
                    e.preventDefault();
                    e.stopPropagation();
                    window.location.href = el.href;
                }
            }, true);
        })();
    "#;

    let load_label = label.clone();
    let agent_page = label.starts_with("wv-agent-");
    let origin = parsed_url.origin();
    let load_app = app.clone();
    // Wry starts navigation during add_child. Defer the first network
    // request until the child has a registered failure listener on macOS.
    #[cfg(target_os = "macos")]
    let initial_url = tauri::Url::parse("about:blank").map_err(|err| err.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let initial_url = parsed_url;
    let builder = WebviewBuilder::new(&label, tauri::WebviewUrl::External(initial_url))
        .user_agent(&user_agent)
        .incognito(agent_page)
        .on_download(move |view, event| {
            use tauri::webview::DownloadEvent;
            if agent_page {
                return false;
            }
            // WebKit only supplies the filename at request time, not on completion.
            let data = match event {
                DownloadEvent::Requested { url, destination } => {
                    let Ok(dir) = view.app_handle().path().download_dir() else { return false };
                    if destination.parent() != Some(dir.as_path()) || destination.exists() {
                        return false;
                    }
                    let Some(name) = destination.file_name().and_then(|n| n.to_str()) else {
                        return false;
                    };
                    serde_json::json!({ "label": view.label(), "url": url.as_str(), "name": name })
                }
                DownloadEvent::Finished { url, success, .. } => {
                    serde_json::json!({ "label": view.label(), "url": url.as_str(), "success": success })
                }
                _ => return false,
            };
            let _ = view.emit_to("main", "webview://download", data);
            true
        })
        .on_navigation(move |url| {
            if !agent_page || url.as_str() == "about:blank" {
                return true;
            }
            matches!(url.scheme(), "http" | "https")
                && !matches!(url.host_str(), Some("tauri.localhost" | "asset.localhost"))
        })
        // No auto_resize: that flag resizes the webview to the WINDOW's
        // content size on window events, which fights our manual
        // set_webview_position / set_size driven by the body div's rect
        // (syncPosition on mount, ResizeObserver, active-tab transitions,
        // overlay-closed). Child webviews positioned at a sub-rect must be
        // sized by those explicit calls, not window-derived dimensions.
        .initialization_script(init_script)
        // Emit load-finished when the page actually finishes loading.
        // We do NOT rely on Started (it doesn't fire on DNS failure).
        // The frontend arms its own 10 s timeout at creation time; if
        // load-finished never arrives, the timeout fires and shows an
        // error page.
        .on_page_load(move |wv, payload| {
            if payload.url().as_str() == "about:blank" {
                return;
            }
            // WKWebView's navigation policy also runs for subframes. Revoke
            // on a top-level origin change, not an embedded third-party frame.
            if agent_page && payload.url().origin() != origin {
                super::agent_browser::revoke(&load_label);
            }
            if let tauri::webview::PageLoadEvent::Finished = payload.event() {
                let data = serde_json::json!({ "label": &load_label, "url": payload.url().as_str() });
                if agent_page {
                    let _ = load_app.emit_to("main", "webview://load-finished", data);
                } else {
                    let _ = load_app.emit("webview://load-finished", data);
                }

                // Never hold up the page reveal for metadata. A second navigation
                // may have already replaced this document by the time JS runs.
                let app = load_app.clone();
                let label = load_label.clone();
                let url = payload.url().to_string();
                let _ = wv.eval_with_callback(include_str!("page_favicon.js"), move |result| {
                    if result.len() > 150_000 {
                        return;
                    }
                    let Ok(meta) = serde_json::from_str::<serde_json::Value>(&result) else {
                        return;
                    };
                    if meta["url"].as_str() == Some(url.as_str()) && meta["icons"].is_array() {
                        let _ = app.emit_to("main", "webview://favicon", serde_json::json!({
                            "label": label, "url": url, "icons": meta["icons"],
                        }));
                    }
                });
            }
        });

    // Same coordinate-system fix as set_webview_position: the frontend's
    // y is relative to the main webview's viewport, but the child is
    // placed in contentView space. Shift it by the main webview's top
    // offset so the initial frame is correct (syncPosition will keep it
    // in sync on resizes).
    let child = window.add_child(
        builder,
        LogicalPosition::new(x, y),
        LogicalSize::new(width, height),
    ).map_err(|e| format!("Failed to create webview: {}", e))?;

    // Start hidden: the frontend hides the child until the load finishes so
    // the HTML spinner stays visible (a native WKWebView paints above all DOM).
    let _ = child.hide();

    #[cfg(target_os = "macos")]
    {
        let result = super::webview_macos::install_hooks(&app, &child, &label)
            .await
            .and_then(|()| child.navigate(parsed_url).map_err(|err| err.to_string()));
        if let Err(err) = result {
            super::webview_macos::remove_hooks(&label);
            let _ = child.close();
            return Err(err.into());
        }
    }

    Ok(())
}

/// Navigate an embedded webview (back / forward / reload).
#[tauri::command]
pub async fn navigate_webview(app: tauri::AppHandle, label: String, action: String) -> Result<(), AppError> {
    let wv = app.get_webview(&label)
        .ok_or_else(|| format!("Webview '{}' not found", label))?;
    let js = match action.as_str() {
        "back" => "history.back();",
        "forward" => "history.forward();",
        "reload" => "location.reload();",
        _ => return Err(format!("Unknown action: {}", action).into()),
    };
    wv.eval(js).map_err(|e| AppError::from(e.to_string()))
}

/// Check whether the webview has visible content. Used by the frontend
/// after a load timeout to distinguish a genuinely blank/failed page
/// from a slow-but-loading one. Returns JSON { blank, title, bodyTextLen }.
#[tauri::command]
pub async fn check_webview_content(app: tauri::AppHandle, label: String) -> Result<String, String> {
    let wv = app.get_webview(&label)
        .ok_or_else(|| format!("Webview '{}' not found", label))?;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let js = r#"(function(){
        var b = document.body;
        var bt = b ? (b.innerText || '').trim() : '';
        var bc = b ? b.children.length : 0;
        return { blank: bc === 0 && bt.length === 0, title: document.title || '', bodyTextLen: bt.length };
    })()"#;
    wv.eval_with_callback(js, move |result: String| {
        let _ = tx.send(result);
    }).map_err(|e| e.to_string())?;
    Ok(rx.recv_timeout(std::time::Duration::from_secs(2))
        .unwrap_or_else(|_| r#"{"blank":true,"title":"","bodyTextLen":0}"#.to_string()))
}

/// Close an embedded webview by label.
#[tauri::command]
pub async fn close_webview(app: tauri::AppHandle, label: String) -> Result<(), AppError> {
    super::agent_browser::revoke(&label);
    #[cfg(target_os = "macos")]
    super::webview_macos::remove_hooks(&label);
    if let Some(wv) = app.get_webview(&label) {
        wv.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Force the main webview to re-layout after the screen locks and wakes back
/// up. On macOS the display reconfigures during lock; the NSWindow keeps its
/// fullscreen frame but the WKWebView's backing layer is never told to resize
/// (tao sees no window-size change → no resize event), so the page composites
/// at the stale pre-lock size anchored top-left. The JS side calls this on
/// `visibilitychange → visible` and `window` focus. The first fix went through
/// wry's `set_size`, which silently did nothing (it computes the frame from
/// the same stale state); here we set the WKWebView's frame directly, in
/// contentView coordinates, from the contentView's own bounds.
#[tauri::command]
pub async fn relayout_main_webview(app: tauri::AppHandle) -> Result<(), AppError> {
    let wv = app
        .get_webview("main")
        .ok_or_else(|| "Main webview not found".to_string())?;
    let inner = wv.window().inner_size().map_err(|e| e.to_string())?;

    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        // AppKit setFrame must run on the main thread (async commands run on
        // a tokio worker; off-main msg_send can trap).
        let app2 = app.clone();
        app.run_on_main_thread(move || {
            use cocoa::base::id;
            use cocoa::foundation::NSRect;
            use objc::{msg_send, sel, sel_impl};

            let result = (|| -> Result<(), String> {
                let win = app2
                    .get_webview("main")
                    .map(|w| w.window())
                    .ok_or_else(|| "Main webview not found".to_string())?;
                let ns = win.ns_window().map_err(|e| e.to_string())? as id;
                unsafe {
                    let cv: id = msg_send![ns, contentView];
                    if cv.is_null() {
                        return Err("contentView is null".to_string());
                    }
                    // wry may make the WKWebView the contentView directly or a
                    // container subview — take subview 0 if there is one.
                    let webview: id = {
                        let subs: id = msg_send![cv, subviews];
                        let count: usize = msg_send![subs, count];
                        if count > 0 {
                            msg_send![subs, objectAtIndex: 0]
                        } else {
                            cv
                        }
                    };
                    let bounds: NSRect = msg_send![cv, bounds];
                    let wf: NSRect = msg_send![ns, frame];
                    let cur: NSRect = msg_send![webview, frame];
                    eprintln!(
                        "[relayout] inner={:?}x{:?} window_frame=({},{},{}x{}) bounds=({},{},{}x{}) webview_frame=({},{},{}x{})",
                        inner.width, inner.height,
                        wf.origin.x, wf.origin.y, wf.size.width, wf.size.height,
                        bounds.origin.x, bounds.origin.y, bounds.size.width, bounds.size.height,
                        cur.origin.x, cur.origin.y, cur.size.width, cur.size.height
                    );
                    // Subview frame lives in the superview's coordinate space;
                    // bounds origin is (0,0), so pin top-left at 0,0 and cover
                    // the full bounds.
                    let frame = NSRect {
                        origin: cocoa::foundation::NSPoint { x: 0.0, y: 0.0 },
                        size: bounds.size,
                    };
                    let _: () = msg_send![webview, setFrame: frame];
                }
                Ok(())
            })();
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
        rx.await.map_err(|e| e.to_string())??;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = inner;
    }
    Ok(())
}

/// Whether the main window should be restored to fullscreen on its next
/// show. Set by the app-level `on_window_event` handler when the pet-mode
/// close-to-hide path hides the main window while it was fullscreen, and
/// consumed (cleared) by the same handler's `Focused(true)` branch when the
/// window comes back (dock reopen, pet "show-main", open-file, ...).
pub struct MainWindowFullscreenRestore(std::sync::Mutex<bool>);

impl MainWindowFullscreenRestore {
    pub fn new() -> Self {
        Self(std::sync::Mutex::new(false))
    }

    pub fn set(&self, fullscreen: bool) {
        if let Ok(mut m) = self.0.lock() {
            *m = fullscreen;
        }
    }

    pub fn take(&self) -> bool {
        self.0
            .lock()
            .map(|mut m| std::mem::take(&mut *m))
            .unwrap_or(false)
    }
}

/// The fullscreen mode a extension tool window is in / was last closed in.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ToolFullscreenMode {
    /// macOS native fullscreen — a separate Space (standard Window menu
    /// "Enter Full Screen" ⌃⌘F). Closing it requires exiting the Space first
    /// (see the app-level `on_window_event` handler in lib.rs).
    Native,
    /// macOS simple fullscreen — pre-Lion style, no separate Space (Window
    /// menu "扩展弹窗全屏" ⌘⇧F). Closing it is a plain teardown: there is no
    /// Space transition, so no black flash.
    Simple,
}

/// Geometry/level/collection-behaviour state captured when the extension tool
/// popup enters its own (TRUE) fullscreen mode — the frame it had, the window
/// level it had (Dock), and the live collection behaviour (273 =
/// CanJoinAllSpaces | Stationary | FullScreenAuxiliary). Restored verbatim on
/// exit so no elevated level can leak onto other apps and the popup goes back
/// to floating over every Space. macOS-only: other platforms use tao's
/// `set_fullscreen`.
#[cfg(target_os = "macos")]
#[derive(Clone, Copy)]
pub struct ExtensionToolSavedFullscreen {
    /// AppKit frame (global logical points, bottom-left origin) as
    /// `(x, y, width, height)`.
    pub frame: (f64, f64, f64, f64),
    /// `NSWindow.level` before the raise (Dock = 20).
    pub level: isize,
    /// `NSWindow.collectionBehavior` raw bits before the fullscreen change
    /// (normally 273 — the floating-over-every-Space recipe). Fullscreen
    /// drops `Stationary` so Mission Control manages the window; exit restores
    /// this value verbatim.
    pub collection_behavior: usize,
}

/// Per-tool fullscreen memory for extension tool windows (multi-instance).
///
/// Two maps:
/// - `fullscreen_pref` — keyed by the counter-less tool key
///   `extension-tool-<extension>-<tool>`, records the mode the tool's last
///   instance was closed in so `open_extension_tool_window` can restore it on
///   reopen.
/// - `simple_labels` — the full labels of windows currently in simple
///   fullscreen. Simple fullscreen is invisible to
///   `WebviewWindow::is_fullscreen()` (that only reports native Space
///   fullscreen) and there is no public getter for it, so the close handler
///   reads this set to know a window needs the simple-fullscreen teardown
///   (restore the app-global dock/menu-bar presentation options + the
///   windowed frame, then destroy). Only our own Rust code enters/exits
///   simple fullscreen (the ⌘⇧F menu handler and `open_extension_tool_window`),
///   so the set stays accurate.
pub struct ExtensionToolWindowState {
    fullscreen_pref: std::sync::Mutex<std::collections::HashMap<String, ToolFullscreenMode>>,
    simple_labels: std::sync::Mutex<std::collections::HashSet<String>>,
    /// Set while `extension_tool_set_fullscreen(true)` is in effect. The
    /// `Some` value IS the fullscreen flag — `None` means windowed.
    #[cfg(target_os = "macos")]
    saved_fullscreen: std::sync::Mutex<Option<ExtensionToolSavedFullscreen>>,
    /// The payload of the last `extension-tool://open` emit — so the
    /// `#/extension-tool` host route can fetch it on mount (covers the
    /// race where the webview's event listener is not yet attached when
    /// the open fires right after app launch).
    pub last_open: std::sync::Mutex<Option<serde_json::Value>>,
    // Serialize popup delivery with moving its live view into a new window.
    panel_transition: tokio::sync::Mutex<()>,
    /// Whether the popup has already been enlarged for a full-page extension
    /// open. One-shot per app session so a user-resized popup keeps its size;
    /// every open still recenters it.
    page_sized: std::sync::Mutex<bool>,
    /// Global Escape hot key registered while a pinned popup is unfocused
    /// (macOS routes keydown only to the active app). Cleared on focus,
    /// unpin, close, or hide.
    escape_hotkey: std::sync::Mutex<Option<tauri_plugin_global_shortcut::Shortcut>>,
}

impl ExtensionToolWindowState {
    pub fn new() -> Self {
        Self {
            fullscreen_pref: std::sync::Mutex::new(std::collections::HashMap::new()),
            simple_labels: std::sync::Mutex::new(std::collections::HashSet::new()),
            #[cfg(target_os = "macos")]
            saved_fullscreen: std::sync::Mutex::new(None),
            panel_transition: tokio::sync::Mutex::new(()),
            last_open: std::sync::Mutex::new(None),
            page_sized: std::sync::Mutex::new(false),
            escape_hotkey: std::sync::Mutex::new(None),
        }
    }

    /// Claim the one-shot full-page popup enlargement. Returns true only for
    /// the first page open in this app session.
    pub fn claim_page_sizing(&self) -> bool {
        self.page_sized
            .lock()
            .map(|mut sized| {
                if *sized {
                    false
                } else {
                    *sized = true;
                    true
                }
            })
            .unwrap_or(false)
    }

    /// The Escape hot key currently registered for a pinned, unfocused popup.
    pub fn escape_hotkey(&self) -> Option<tauri_plugin_global_shortcut::Shortcut> {
        self.escape_hotkey.lock().ok().and_then(|guard| *guard)
    }

    /// Store (or clear, with `None`) the Escape hot key.
    pub fn set_escape_hotkey(&self, hotkey: Option<tauri_plugin_global_shortcut::Shortcut>) {
        if let Ok(mut guard) = self.escape_hotkey.lock() {
            *guard = hotkey;
        }
    }

    /// The mode this tool's last instance was closed in (or should reopen
    /// in), if any.
    ///
    /// NOTE: the panel-architecture rewrite (static `extension-tool-panel`)
    /// no longer restores fullscreen on reopen — the panel is a floating
    /// popup, not a fullscreen app. The write side (`set_mode`) is kept
    /// because lib.rs's CloseRequested bookkeeping still records it.
    #[allow(dead_code)]
    pub fn mode(&self, tool_key: &str) -> Option<ToolFullscreenMode> {
        self.fullscreen_pref
            .lock()
            .map(|m| m.get(tool_key).copied())
            .unwrap_or(None)
    }

    /// Record (or clear, with `None`) the mode the tool was closed in.
    pub fn set_mode(&self, tool_key: &str, mode: Option<ToolFullscreenMode>) {
        if let Ok(mut m) = self.fullscreen_pref.lock() {
            match mode {
                Some(mode) => {
                    m.insert(tool_key.to_string(), mode);
                }
                None => {
                    m.remove(tool_key);
                }
            }
        }
    }

    /// Whether the window with this exact label is currently in simple
    /// fullscreen.
    pub fn is_simple_fullscreen(&self, label: &str) -> bool {
        self.simple_labels
            .lock()
            .map(|s| s.contains(label))
            .unwrap_or(false)
    }

    /// The saved windowed state captured on entering the popup's own
    /// fullscreen mode (None while windowed).
    #[cfg(target_os = "macos")]
    pub fn saved_fullscreen(&self) -> Option<ExtensionToolSavedFullscreen> {
        self.saved_fullscreen.lock().ok().and_then(|g| *g)
    }

    /// Record (Some) / clear (None) the saved windowed state.
    #[cfg(target_os = "macos")]
    pub fn set_saved_fullscreen(&self, saved: Option<ExtensionToolSavedFullscreen>) {
        if let Ok(mut g) = self.saved_fullscreen.lock() {
            *g = saved;
        }
    }

    /// Mark/unmark a window as being in simple fullscreen.
    pub fn mark_simple_fullscreen(&self, label: &str, active: bool) {
        if let Ok(mut s) = self.simple_labels.lock() {
            if active {
                s.insert(label.to_string());
            } else {
                s.remove(label);
            }
        }
    }
}

/// Derive the counter-less tool key from a full window label
/// (`extension-tool-<extension>-<tool>-<n>` → `extension-tool-<extension>-<tool>`).
///
/// The instance counter is always the last `-`-separated segment and is
/// purely numeric, so stripping the final `-<digits>` is unambiguous even
/// when a extension/tool id itself ends in digits.
pub fn tool_key_from_label(label: &str) -> Option<&str> {
    let idx = label.rfind('-')?;
    let (base, tail) = label.split_at(idx);
    let counter = &tail[1..];
    if counter.is_empty() || !counter.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(base)
}

/// Fold (name, size, mtime) of every file under the extension's install dir
/// into a change fingerprint (FNV-1a over the SORTED entries — read_dir order
/// is not stable, and spurious changes would remount the iframe needlessly).
/// The frontend keys the sandboxed iframe on it: same fingerprint → the
/// hidden panel re-surfaces the running page (state preserved, no flicker);
/// changed (re-install / file update) → the iframe remounts and new code
/// loads. Without it, the hide-not-destroy lifecycle replays stale code
/// forever (observed: extension icon/CSS changes invisible until app
/// restart). Dotfiles are skipped — macOS drops .DS_Store into folders at
/// will and that must not count as a code change. Returns "" when the dir
/// is unreadable (builtins have no dir; the frontend treats "" as stable).
fn extension_dir_fingerprint(app: &tauri::AppHandle, extension_id: &str) -> String {
    let dir = match crate::extension_commands::extensions_dir(app) {
        Ok(d) => d.join(extension_id),
        Err(_) => return String::new(),
    };
    let mut entries: Vec<(String, u64, u64)> = Vec::new();
    collect_fingerprint_entries(&dir, &mut entries);
    entries.sort();
    let mut h: u64 = 0xcbf29ce484222325;
    for (name, len, mt) in &entries {
        let mut bytes: Vec<u8> = name.as_bytes().to_vec();
        bytes.push(0);
        bytes.extend_from_slice(&len.to_le_bytes());
        bytes.extend_from_slice(&mt.to_le_bytes());
        for b in bytes {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
    }
    format!("{h:016x}")
}

fn collect_fingerprint_entries(dir: &std::path::Path, out: &mut Vec<(String, u64, u64)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(md) = e.metadata() else { continue };
        let mt = md
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        if md.is_dir() {
            collect_fingerprint_entries(&e.path(), out);
        } else {
            out.push((name, md.len(), mt));
        }
    }
}

/// Prepare a pet-panel tool launch before its open event is dispatched.
/// Align live top-left positions, moving inward at screen edges while
/// retaining the tool's own size.
#[tauri::command]
pub async fn extension_tool_match_pet_panel(app: tauri::AppHandle) -> Result<(), String> {
    let source = app
        .get_window("pet-panel")
        .ok_or_else(|| "pet-panel window not found".to_string())?;
    let target = app
        .get_window("extension-tool-panel")
        .ok_or_else(|| "extension-tool-panel window not found".to_string())?;

    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            use cocoa::appkit::{NSScreen, NSWindow};
            use cocoa::base::{id, NO};

            let result = (|| -> Result<(), String> {
                let source = source.ns_window().map_err(|e| e.to_string())? as id;
                let target = target.ns_window().map_err(|e| e.to_string())? as id;
                // AppKit uses a bottom-left origin. Keep the tool's default
                // or user-resized dimensions, aligning its TOP-left corner
                // with the pet panel without any per-screen DPI conversion.
                unsafe {
                    let source_frame = NSWindow::frame(source);
                    let mut frame = NSWindow::frame(target);
                    frame.origin.x = source_frame.origin.x;
                    frame.origin.y = source_frame.origin.y + source_frame.size.height
                        - frame.size.height;
                    let screen = source.screen();
                    if screen.is_null() {
                        return Err("pet-panel screen not found".to_string());
                    }
                    // The larger tool must fit its own bounds, not merely
                    // inherit an origin that fit the smaller pet panel.
                    // visibleFrame excludes the Dock and menu bar.
                    let work = NSScreen::visibleFrame(screen);
                    frame.origin.x = frame.origin.x.clamp(
                        work.origin.x,
                        work.origin.x + (work.size.width - frame.size.width).max(0.0),
                    );
                    frame.origin.y = frame.origin.y.clamp(
                        work.origin.y,
                        work.origin.y + (work.size.height - frame.size.height).max(0.0),
                    );
                    target.setFrame_display_(frame, NO);
                }
                Ok(())
            })();
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
        rx.await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let position = source.outer_position().map_err(|e| e.to_string())?;
        if target.is_maximized().map_err(|e| e.to_string())? {
            target.unmaximize().map_err(|e| e.to_string())?;
        }
        let monitor = source.current_monitor().map_err(|e| e.to_string())?
            .ok_or_else(|| "pet-panel screen not found".to_string())?;
        let work = monitor.work_area();
        let size = target.inner_size().map_err(|e| e.to_string())?
            .to_logical::<f64>(target.scale_factor().map_err(|e| e.to_string())?)
            .to_physical::<u32>(monitor.scale_factor());
        let position = tauri::PhysicalPosition::new(
            position.x.clamp(work.position.x, work.position.x + work.size.width.saturating_sub(size.width) as i32),
            position.y.clamp(work.position.y, work.position.y + work.size.height.saturating_sub(size.height) as i32),
        );
        target.set_position(position).map_err(|e| e.to_string())?;
        target.set_size(size).map_err(|e| e.to_string())
    }
}

// Keep ordinary windows outside the extension-tool-* panel close/hotkey
// handlers. ':' is allowed in labels and cannot appear in URL-safe base64.
fn detached_tool_prefix(extension_id: &str) -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    format!("detached-tool-{}:", URL_SAFE_NO_PAD.encode(extension_id))
}

fn detached_tool_label(extension_id: &str, kind: &str, id: &str) -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    let prefix = detached_tool_prefix(extension_id);
    format!("{prefix}{kind}:{}", URL_SAFE_NO_PAD.encode(id))
}

/// Native window title: the extension's display name, never the inner
/// tool/page title. Callers pass the localized name for built-ins; on-disk
/// manifests provide the fallback for extensions.
fn resolved_extension_name(
    app: &tauri::AppHandle,
    extension_id: &str,
    provided: Option<String>,
) -> String {
    if let Some(name) = provided
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
    {
        return name;
    }
    if !extension_id.starts_with("builtin:") {
        if let Ok(manifest) = crate::extension_net::read_manifest(app, extension_id) {
            if let Some(name) = manifest["name"]
                .as_str()
                .map(str::trim)
                .filter(|name| !name.is_empty())
            {
                return name.to_string();
            }
        }
    }
    extension_id.to_string()
}

// Detached windows are created by the popup, outside the main window's
// tool store. Disabling or removing a plugin must also close its pages.
pub(crate) fn close_detached_tools(app: &tauri::AppHandle, extension_id: &str) {
    let prefix = detached_tool_prefix(extension_id);
    for (label, window) in app.windows() {
        if label.starts_with(&prefix) {
            let _ = window.close();
        }
    }
}

async fn focus_detached_tool(app: &tauri::AppHandle, label: &str) -> Result<bool, String> {
    let Some(window) = app.get_window(label) else {
        return Ok(false);
    };
    // A red-button close drops the runtime window before Tauri removes its
    // label. During that interval even a size query can fail. Route the
    // launch back to the panel instead of trying to focus a dead handle.
    let Ok(minimized) = window.is_minimized() else {
        return Ok(false);
    };
    if minimized {
        window.unminimize().map_err(|e| e.to_string())?;
    }
    let Ok(size) = window.inner_size() else {
        return Ok(false);
    };
    if size.width == 0 || size.height == 0 || window.webviews().is_empty() {
        let _ = window.destroy();
        return Ok(false);
    }
    if let Err(error) = show_detached_tool(&window, None).await {
        // Closing can also race the main-thread focus dispatch. Preserve a
        // live tool (and its unsaved input) if only placement failed.
        if window.is_visible().is_err() || app.get_window(label).is_none() {
            return Ok(false);
        }
        return Err(error);
    }
    // A pet launch may have transferred a previous-app PID to the popup.
    // This launch won't show that popup, so don't restore it on a later close.
    clear_tool_restore_target(app);
    Ok(true)
}

fn clear_tool_restore_target(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<crate::commands::ExtensionToolFrontmostApp>() {
        if let Ok(mut pid) = state.0.lock() {
            *pid = None;
        }
    }
}

/// A webview's label travels with it. Resolve by native parent so neither
/// a detached view nor its subsequent destruction can own the next popup.
fn tool_panel_view(panel: &tauri::Window) -> Result<tauri::Webview, String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT_VIEW: AtomicU64 = AtomicU64::new(1);

    if let Some(view) = panel.webviews().into_iter().next() {
        return Ok(view);
    }
    let id = NEXT_VIEW.fetch_add(1, Ordering::Relaxed);
    let builder = tauri::WebviewBuilder::new(
        format!("pet-tool-view-{id}"),
        tauri::WebviewUrl::App("/#/extension-tool".into()),
    )
    .transparent(true)
    .disable_drag_drop_handler()
    .auto_resize();
    panel
        .add_child(
            builder,
            tauri::LogicalPosition::new(0.0, 0.0),
            panel.inner_size().map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())
}

/// Move the running view, including the iframe and JS heap. The original
/// NSPanel stays alive with its own fresh view for the next popup.
#[tauri::command]
pub async fn detach_extension_tool(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    payload: serde_json::Value,
) -> Result<String, String> {
    let state = app.state::<ExtensionToolWindowState>();
    let _transition = state.panel_transition.lock().await;
    let panel = webview.window();
    if panel.label() != "extension-tool-panel"
        || state.last_open.lock().map_err(|e| e.to_string())?.as_ref() != Some(&payload)
    {
        return Err("Tool popup changed before detaching".into());
    }
    let extension_id = payload["extensionId"]
        .as_str()
        .ok_or("Missing extension id")?;
    let (kind, id) = if payload["kind"] == "page" {
        ("page", &payload["pageId"])
    } else {
        ("tool", &payload["toolId"])
    };
    let label = detached_tool_label(extension_id, kind, id.as_str().ok_or("Missing tool id")?);
    let window_title = resolved_extension_name(
        &app,
        extension_id,
        payload["extensionName"].as_str().map(str::to_string),
    );
    let scale = panel.scale_factor().map_err(|e| e.to_string())?;
    let size = panel.inner_size().map_err(|e| e.to_string())?;
    let logical = size.to_logical::<f64>(scale);
    // Build an empty, hidden native window. macOS needs its Space behavior
    // configured before it can be shown without activating the editor. An
    // extension name (not the inner tool/page title) names the native window.
    let builder = tauri::WindowBuilder::new(&app, &label)
        .title(window_title)
        .visible(false)
        .focused(false)
        .inner_size(logical.width, (logical.height - 36.0).max(240.0))
        .min_inner_size(280.0, 240.0);
    // On macOS `WindowBuilder::position` applies asynchronously after the
    // window is built, which can move an already surfaced window away from
    // the popup. `show_detached_tool` anchors the hidden target before its
    // first ordering instead.
    #[cfg(not(target_os = "macos"))]
    let builder = {
        let position = panel
            .outer_position()
            .map_err(|e| e.to_string())?
            .to_logical::<f64>(scale);
        builder.position(position.x, position.y)
    };
    let target = builder.build().map_err(|e| e.to_string())?;

    let moved = (|| -> tauri::Result<()> {
        // Read before reparent: macOS can report the view's old size once
        // it becomes the only view in the destination.
        let bounds = target.inner_size()?;
        webview.reparent(&target)?;
        webview.set_bounds(tauri::Rect {
            position: tauri::PhysicalPosition::new(0, 0).into(),
            size: bounds.into(),
        })?;
        webview.set_auto_resize(true)?;
        Ok(())
    })();
    // Keep the popup available until the live tool is on its desktop.
    let mut hidden = false;
    let result = async {
        moved.map_err(|e| e.to_string())?;
        show_detached_tool(&target, Some(&panel)).await?;
        panel.hide().map_err(|e| e.to_string())?;
        hidden = true;
        #[cfg(target_os = "macos")]
        show_detached_tool(&target, None).await?;
        Ok::<(), String>(())
    }
    .await;
    if let Err(error) = result {
        if webview.window().label() != panel.label() {
            webview.reparent(&panel).map_err(|e| e.to_string())?;
            let _ = webview.set_size(size);
            let _ = webview.set_auto_resize(true);
        }
        let _ = target.destroy();
        if hidden {
            let _ = panel.show();
        }
        return Err(error);
    }
    clear_extension_tool_escape_shortcut(&app);
    clear_tool_restore_target(&app);
    if let Ok(mut last) = state.last_open.lock() {
        *last = None;
    }
    // Refill the hidden panel under panel_transition, after clearing the
    // old payload. The new host must not boot another copy of the database.
    // If creation fails, the next launch retries without losing this tool.
    if let Err(error) = tool_panel_view(&panel) {
        eprintln!("[extension-tool] Could not prepare the next popup: {error}");
    }
    let _ = webview.set_focus();
    Ok(label)
}

#[cfg(not(target_os = "macos"))]
async fn show_detached_tool(
    window: &tauri::Window,
    _source: Option<&tauri::Window>,
) -> Result<(), String> {
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
mod detached_space {
    use std::{cell::RefCell, collections::HashMap};
    use tauri_nspanel::objc2::{rc::Retained, MainThreadOnly};
    use tauri_nspanel::objc2_app_kit::{
        NSBackingStoreType, NSWindowCollectionBehavior as Behavior, NSWindowOrderingMode,
        NSWindowStyleMask, NSWindowTabbingMode,
    };
    use tauri_nspanel::{NSPanel, NSPoint, NSRect, NSSize, NSWindow, PanelLevel};

    // NSWindow.parentWindow is weak. Keep each anchor on the AppKit thread
    // until its own Tauri window is destroyed, including a failed handoff.
    thread_local! {
        static ANCHORS: RefCell<HashMap<isize, Retained<NSPanel>>> = RefCell::default();
    }

    pub fn release(id: isize) {
        if let Some(panel) = ANCHORS.with_borrow_mut(|anchors| anchors.remove(&id)) {
            panel.close();
        }
    }

    pub fn anchor(window: &NSWindow, source: &NSWindow) -> isize {
        let frame = source.frame();
        window.setTabbingMode(NSWindowTabbingMode::Disallowed);
        window.setFrameTopLeftPoint(NSPoint::new(
            frame.origin.x,
            frame.origin.y + frame.size.height,
        ));
        window.setLevel(PanelLevel::Dock.value() as _);

        // A regular app's NSWindow can be ordered front on a different Space
        // even with CanJoinAllSpaces. A nonactivating NSPanel can join the
        // popup's Space. Use a dedicated parent so hiding or moving the shared
        // popup never hides or moves this tool. Never change the window class.
        let center = NSPoint::new(
            frame.origin.x + frame.size.width / 2.0,
            frame.origin.y + frame.size.height / 2.0,
        );
        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
            NSPanel::alloc(window.mtm()),
            NSRect::new(center, NSSize::new(1.0, 1.0)),
            NSWindowStyleMask::NonactivatingPanel,
            NSBackingStoreType::Buffered,
            false,
        );
        // The registry owns the panel through close, including rollback.
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setAlphaValue(0.0);
        panel.setIgnoresMouseEvents(true);
        panel.setHasShadow(false);
        panel.setHidesOnDeactivate(false);
        panel.setExcludedFromWindowsMenu(true);
        panel.setLevel(window.level());
        panel.setCollectionBehavior(
            Behavior::CanJoinAllSpaces | Behavior::Stationary | Behavior::FullScreenAuxiliary,
        );
        // SAFETY: a fresh panel and a fresh, unparented tool on the main thread.
        unsafe { panel.addChildWindow_ordered(window, NSWindowOrderingMode::Above) };
        window.setCollectionBehavior(Behavior::CanJoinAllSpaces | Behavior::FullScreenPrimary);
        let id = window.windowNumber();
        ANCHORS.with_borrow_mut(|anchors| anchors.insert(id, panel));
        id
    }

    pub fn show(window: &NSWindow, source: Option<&NSWindow>) -> Result<(), String> {
        window.orderFrontRegardless();
        if !window.isVisible() || !window.isOnActiveSpace() {
            return Err("Detached tool is not on the active desktop".into());
        }
        if source.is_some_and(|panel| panel.screen() != window.screen()) {
            return Err("Detached tool is not on the popup display".into());
        }
        window.makeKeyWindow();
        Ok(())
    }
}

#[cfg(target_os = "macos")]
async fn show_detached_tool(
    window: &tauri::Window,
    source: Option<&tauri::Window>,
) -> Result<(), String> {
    use tauri_nspanel::NSWindow;
    let source = source.cloned();
    let (tx, rx) = tokio::sync::oneshot::channel();
    let w = window.clone();
    window
        .run_on_main_thread(move || {
            let result = (|| -> Result<(), String> {
                let ptr = w.ns_window().map_err(|e| e.to_string())?;
                // SAFETY: the handles keep both windows alive on the AppKit thread.
                let ns = unsafe { ptr.cast::<NSWindow>().as_ref() }.ok_or("Missing tool window")?;
                let panel = source
                    .as_ref()
                    .map(|panel| {
                        let ptr = panel.ns_window().map_err(|e| e.to_string())?;
                        unsafe { ptr.cast::<NSWindow>().as_ref() }
                            .ok_or_else(|| "Missing source panel".to_string())
                    })
                    .transpose()?;
                tauri_nspanel::objc2::exception::catch(std::panic::AssertUnwindSafe(|| {
                    if let Some(panel) = panel {
                        let id = detached_space::anchor(ns, panel);
                        w.on_window_event(move |event| {
                            if matches!(event, tauri::WindowEvent::Destroyed) {
                                detached_space::release(id);
                            }
                        });
                    }
                    detached_space::show(ns, panel)
                }))
                .map_err(|_| "Could not show tool on the active desktop".to_string())?
            })();
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())?
}

/// Send a payload to the shared `extension-tool-panel` popup and surface it
/// WITHOUT activating Folyn — the pet-panel machinery ("桌宠弹窗同款").
///
/// The payload goes through webview `eval` (a DOM CustomEvent), NOT the
/// Tauri event system: `listen()` in the extension-tool webview never
/// resolved (probe-verified 2026-09-18: `listener attached` never logged
/// while `invoke` in the same window worked), so Tauri-event delivery is
/// unreliable here. `eval` is the same primitive `navigate_webview` uses —
/// plain webview JS, no event-system dependency. Payload goes on
/// `window.__extensionToolOpen` so a webview that mounts AFTER this eval
/// still reads it on mount, and is cached for `get_last_extension_tool`.
async fn surface_extension_tool_payload(
    app: &tauri::AppHandle,
    payload: serde_json::Value,
) -> Result<String, String> {
    let label = "extension-tool-panel".to_string();
    let state = app.state::<ExtensionToolWindowState>();
    let panel = app.get_window(&label).ok_or("Missing tool panel")?;
    let view = tool_panel_view(&panel)?;
    let js = format!(
        "window.__extensionToolOpen = {}; window.dispatchEvent(new CustomEvent('extension-tool-open'));",
        payload
    );
    *state.last_open.lock().map_err(|e| e.to_string())? = Some(payload);
    view.eval(&js).map_err(|e| e.to_string())?;
    // Surface without app activation. The panel conversion at startup
    // already set level/behavior; re-asserting `orderFrontRegardless`
    // here is idempotent and covers the hidden→shown transition (the
    // one ordering call that never activates a nonactivating panel).
    // BEFORE the surface's NSApp activate: capture the frontmost pid so
    // the close path can give the user's app its foreground back. Write
    // only on Some — a None capture (Folyn already frontmost, e.g. a
    // tool-switch while the popup is open) must not erase the pid from
    // the original open. NSWorkspace frontmostApplication is safe to
    // probe off-main (same pattern as voice.rs:1109).
    #[cfg(target_os = "macos")]
    {
        let pid = crate::commands::capture_frontmost_pid();
        eprintln!("[ext-tool-diag] open: captured frontmost pid = {:?}", pid);
        if pid.is_some() {
            if let Some(state) = app.try_state::<crate::commands::ExtensionToolFrontmostApp>() {
                *state.0.lock().unwrap() = pid;
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(w) = app2.get_window("extension-tool-panel") {
                let _ = crate::pet_panel_macos::surface_extension_tool_panel(&w);
                let _ = view.set_focus();
            }
        });
        // Re-assert WKWebView transparency on every open — the pet-panel's
        // fix for the gray-corner bug (pet_make_transparent on mount). The
        // mount-time call from the frontend may race the hidden→shown
        // transition (a suspended web content process may miss it); this
        // runs AFTER the surface, on the live window. Idempotent, and it's
        // the exact proven code path (cocoa/objc bridge KVC).
        let _ = crate::commands::pet_commands::pet_make_transparent(
            app.clone(),
            "extension-tool-panel".to_string(),
        )
        .await;
    }
    #[cfg(not(target_os = "macos"))]
    {
        // Windows: show WITHOUT stealing the foreground — the popup must
        // float over the user's app (WS_EX_TOPMOST from alwaysOnTop:true),
        // not switch them into Folyn (set_focus would SetForegroundWindow
        // — the Windows twin of the macOS "跳转" bug). Blur auto-hide / Esc
        // arm themselves once the user CLICKS the popup (Windows activates
        // a window on click; tao then emits focus/blur like macOS's panel).
        panel.show().map_err(|e| e.to_string())?;
    }
    Ok(label)
}

/// Open an extension tool window — the pet-panel machinery ("桌宠弹窗同款"):
/// the `extension-tool-panel` window is statically declared in
/// tauri.conf.json and converted to an NSPanel at startup
/// (`pet_panel_macos::convert_windows`), which is the one proven-safe
/// conversion moment — and the reason it floats over every app/Space like
/// the pet popup (probed 2026-09-18: dynamically created windows stayed
/// pinned to Folyn's Space no matter the behavior bits or class swaps, and
/// every runtime-conversion attempt crashed; the statically-declared pet
/// panels have floated correctly since forever). This command:
///   1. sends {extensionId, toolId, entry, title} to the window via webview
///      `eval` (`window.__extensionToolOpen` + DOM CustomEvent) — the
///      window's `#/extension-tool` host route (ExtensionToolApp) swaps its
///      sandboxed `folyn-extension://` iframe to the tool's entry. RPC flows
///      through the MAIN window's `extension-rpc-request` listener (Tauri
///      events are global) — unchanged bridge;
///   2. surfaces the window WITHOUT activating Folyn (macOS: the panel is
///      already `nonactivating`, so `orderFrontRegardless` suffices; other
///      platforms: `show()` only — never `set_focus()`).
/// The window is never destroyed: close → `hide_extension_tool_window`,
/// reopen → this command. An already detached tool keeps its native window.
#[tauri::command]
pub async fn open_extension_tool_window(
    app: tauri::AppHandle,
    extension_id: String,
    tool_id: String,
    entry: String,
    title: String,
    main_page_id: Option<String>,
    extension_name: Option<String>,
) -> Result<String, String> {
    let state = app.state::<ExtensionToolWindowState>();
    let _transition = state.panel_transition.lock().await;
    let label = detached_tool_label(&extension_id, "tool", &tool_id);
    if focus_detached_tool(&app, &label).await? {
        return Ok(label);
    }
    let extension_name = resolved_extension_name(&app, &extension_id, extension_name);
    let payload = serde_json::json!({
        "extensionId": extension_id,
        "toolId": tool_id,
        "mainPageId": main_page_id,
        "entry": entry,
        "title": title,
        "extensionName": extension_name,
        "fingerprint": extension_dir_fingerprint(&app, &extension_id),
    });
    surface_extension_tool_payload(&app, payload).await
}

/// Open a page-contributing extension in the pet-style popup — the
/// "桌面弹窗显示整体功能" path for pet-panel search. The host route
/// (ExtensionToolApp) recognizes `kind: "page"`, boots a small extension
/// runtime in the popup realm, and renders the requested full page
/// (`pageId` is the nav id `ext:<extensionId>.<pageId>`). Same window,
/// theme, pin/fullscreen/close chrome and no-focus-main surface behavior as
/// `open_extension_tool_window`; the pet panel hides itself with
/// `restoreFocus:false` so the popup floats over the user's current app.
#[tauri::command]
pub async fn open_extension_page_window(
    app: tauri::AppHandle,
    extension_id: String,
    page_id: String,
    title: String,
    extension_name: Option<String>,
) -> Result<String, String> {
    let state = app.state::<ExtensionToolWindowState>();
    let _transition = state.panel_transition.lock().await;
    let label = detached_tool_label(&extension_id, "page", &page_id);
    if focus_detached_tool(&app, &label).await? {
        return Ok(label);
    }
    let extension_name = resolved_extension_name(&app, &extension_id, extension_name);
    // Full-page extensions (database, subscriptions, 示例面板, …) need more room
    // than the 720×560 tool default. Enlarge once per session so a
    // user-resized popup keeps its size; center the window on its current
    // monitor on every open so a moved or reused popup always lands centered.
    if let Some(w) = app.get_window("extension-tool-panel") {
        if !w.is_fullscreen().unwrap_or(false) {
            let monitor = w
                .current_monitor()
                .ok()
                .flatten()
                .or_else(|| w.primary_monitor().ok().flatten());
            if let Some(monitor) = monitor {
                use tauri::{LogicalPosition, LogicalSize};
                let scale = monitor.scale_factor();
                let work = monitor.work_area();
                let avail_w = work.size.width as f64 / scale;
                let avail_h = work.size.height as f64 / scale;
                let preferred_w = avail_w.clamp(480.0, 1180.0);
                let preferred_h = avail_h.clamp(360.0, 780.0);
                let enlarge = app
                    .try_state::<ExtensionToolWindowState>()
                    .map(|state| state.claim_page_sizing())
                    .unwrap_or(true);
                let size = if enlarge {
                    let size = LogicalSize::new(preferred_w, preferred_h);
                    let _ = w.set_size(size);
                    size
                } else {
                    w.outer_size()
                        .map(|size| size.to_logical::<f64>(scale))
                        .unwrap_or_else(|_| LogicalSize::new(preferred_w, preferred_h))
                };
                let width = size.width;
                let height = size.height;
                // Clamp when the window is larger than the work area so no
                // edge of the popup lands off-screen.
                let x = work.position.x as f64 / scale + (avail_w - width).max(0.0) / 2.0;
                let y = work.position.y as f64 / scale + (avail_h - height).max(0.0) / 2.0;
                let _ = w.set_position(LogicalPosition::new(x, y));
            }
        }
    }
    let payload = serde_json::json!({
        "kind": "page",
        "extensionId": extension_id,
        "pageId": page_id,
        "title": title,
        "extensionName": extension_name,
        "fingerprint": extension_dir_fingerprint(&app, &extension_id),
    });
    surface_extension_tool_payload(&app, payload).await
}

/// Remove the pinned-popup global Escape hot key (no-op when not registered).
fn clear_extension_tool_escape_shortcut(app: &tauri::AppHandle) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    if let Some(state) = app.try_state::<ExtensionToolWindowState>() {
        if let Some(hotkey) = state.escape_hotkey() {
            let _ = app.global_shortcut().unregister(hotkey);
            state.set_escape_hotkey(None);
        }
    }
}

/// Toggle the global Escape hot key for the pinned extension-tool popup.
///
/// The frontend enables it when a pinned popup blurs (another app is active)
/// and disables it on focus, unpin, close and hide. A focused popup keeps
/// normal DOM Escape handling so page inputs and menus are not preempted;
/// while blurred, a Carbon hot key from the existing global-shortcut plugin
/// reaches the app without Input Monitoring / Accessibility trust (which a
/// passive NSEvent monitor would need).
#[tauri::command]
pub async fn extension_tool_set_escape_shortcut(
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<(), String> {
    use std::str::FromStr;
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

    clear_extension_tool_escape_shortcut(&app);
    if !enabled {
        return Ok(());
    }
    let state = app
        .try_state::<ExtensionToolWindowState>()
        .ok_or_else(|| "extension-tool state not found".to_string())?;
    let hotkey = Shortcut::from_str("Escape")
        .map_err(|e| format!("invalid Escape shortcut: {e}"))?;
    app.global_shortcut()
        .register(hotkey)
        .map_err(|e| format!("register Escape shortcut failed: {e}"))?;
    state.set_escape_hotkey(Some(hotkey));
    Ok(())
}

/// Hide (not destroy) an extension tool window — the pet-panel lifecycle.
/// Destroying a class-swapped NSPanel on the user-close path is the
/// uncatchable Obj-C exception crash; hiding is what the pet panels have
/// done forever. Reopening re-surfaces the same window (singleton path in
/// `open_extension_tool_window`). Called by the frontend's
/// `toolWindowStore.close` / `closeAllForExtension`.
#[tauri::command]
/// If a native modal dialog is up (app-modal session, or a sheet on any
/// app window), drop the tool popup's floating Dock level below it so the
/// dialog stays clickable (the popup would otherwise sit on top —
/// 遮挡文件弹窗). Returns true when lowered. The popup re-gains key when
/// the dialog ends; the frontend's `tauri://focus` listener invokes
/// `extension_tool_restore_level` to float it back. Shared by
/// `hide_extension_tool_window` (unpinned blur path) and
/// `extension_tool_lower_if_dialog` (pinned blur path — no hide there, but
/// the same dialog must not be covered).
fn extension_tool_lower_below_dialog_if_any(app: &tauri::AppHandle, label: &str) -> bool {
    let Some(w) = app.get_window(label) else {
        return false;
    };
    let modal = crate::commands::pet_common::window_has_modal_dialog(&w)
        || crate::commands::pet_common::app_has_any_modal_dialog(app);
    if modal {
        #[cfg(target_os = "macos")]
        {
            // A true-fullscreen popup sits ABOVE the menu bar (level 25,
            // just above the 24-level menu bar) — above any app-modal dialog
            // (file picker / RPC sheet). Leave fullscreen first or the dialog
            // is unreachable.
            exit_extension_tool_fullscreen(app, label);
            crate::pet_panel_macos::lower_extension_tool_panel_level(&w);
        }
    }
    modal
}

#[tauri::command]
pub async fn extension_tool_lower_if_dialog(app: tauri::AppHandle, label: String) -> Result<bool, String> {
    Ok(extension_tool_lower_below_dialog_if_any(&app, &label))
}

/// Force the tool popup below native modal dialogs before a WebKit
/// `<input type="file">` picker is opened. The picker is app-modal and does
/// not blur the floating NSPanel, so the normal blur-driven lowering never
/// runs and the picker appears behind the popup. This command is explicitly
/// called by the tool-window RPC bridge; `extension_tool_restore_level` (or
/// the existing focus listener) floats the popup back afterwards.
#[tauri::command]
pub async fn extension_tool_lower_for_picker(app: tauri::AppHandle, label: String) -> Result<(), String> {
    let Some(w) = app.get_window(&label) else {
        return Ok(());
    };
    #[cfg(target_os = "macos")]
    {
        // Leave true fullscreen first: an above-menu-bar panel would sit above
        // the system picker too.
        exit_extension_tool_fullscreen(&app, &label);
        crate::pet_panel_macos::lower_extension_tool_panel_level(&w);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = &w;
    }
    Ok(())
}

/// Adopt the pet panel's captured frontmost pid as the extension-tool
/// popup's close-restore target. Every pet-panel tool-open path opens the
/// popup AFTER the panel already activated Folyn (`pet_panel_show`'s
/// `set_focus`), so `open_extension_tool_window`'s own capture sees Folyn
/// frontmost and stores nothing. But `pet_panel_show` captured the user's
/// app into `PreviousFrontmostApp` BEFORE that activation, and the panel's
/// tool-open sites deliberately skip its restore (`restoreFocus:false`) —
/// the popup is the intended owner of the foreground. This moves that pid
/// to `ExtensionToolFrontmostApp` so `hide_extension_tool_window` restores
/// the user's app on close.
#[tauri::command]
pub async fn extension_tool_adopt_frontmost(app: tauri::AppHandle) -> Result<(), String> {
    let pid = app
        .try_state::<crate::commands::PreviousFrontmostApp>()
        .and_then(|s| *s.0.lock().ok()?);
    eprintln!("[ext-tool-diag] adopt: pet-panel previous pid = {:?}", pid);
    if let Some(pid) = pid {
        if let Some(state) = app.try_state::<crate::commands::ExtensionToolFrontmostApp>() {
            *state.0.lock().unwrap() = Some(pid);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn hide_extension_tool_window(
    app: tauri::AppHandle,
    label: String,
    restore_focus: Option<bool>,
) -> Result<(), String> {
    #[cfg(not(target_os = "macos"))]
    let _ = restore_focus;
    let Some(w) = app.get_window(&label) else {
        return Ok(()); // already gone — nothing to hide
    };
    // Same guard as `pet_panel_hide`, but app-wide: a native modal dialog
    // ANYWHERE fired the blur that invoked this hide — the tool popup itself
    // opens dialogs it never gets attached: the WKWebView `<input
    // type="file">` panel runs app-modal (no sheet on any window), and the
    // fetch-RPC `dialog:*` bridge parents its plugin sheets to the MAIN
    // window (its listener runs there). Hiding now would tear the dialog
    // down with the popup (ai-assistant: 非置顶模式下点击附件图标弹窗
    // 直接隐藏，无法选文件). Instead keep the popup alive but drop it
    // BELOW the dialog; the dialog ending re-focuses the popup and the
    // frontend's tauri://focus listener re-asserts the floating level, so
    // the blur-auto-hide re-arms for the next real blur.
    if extension_tool_lower_below_dialog_if_any(&app, &label) {
        return Ok(());
    }
    if label == "extension-tool-panel" {
        clear_extension_tool_escape_shortcut(&app);
    }
    // An above-menu-bar (true-fullscreen) popup must never outlive its own
    // visibility — it would cover other apps' menu bars. The frontend exits
    // fullscreen before hiding; this is the safety net for OS-initiated
    // hides (blur auto-hide) and for any renderer that forgot to.
    #[cfg(target_os = "macos")]
    exit_extension_tool_fullscreen(&app, &label);
    let fullscreen = w.is_fullscreen().unwrap_or(false);
    if fullscreen {
        // Reuse the pet-mode close-to-hide dance (invisible → dismiss the
        // fullscreen Space + wait → hide) — hiding a native-fullscreen
        // window mid-animation would leave a black Space behind.
        crate::window_utils::hide_fullscreen_window_directly(app, &label).await;
        return Ok(());
    }
    // Queue activation before hiding the key panel. Otherwise AppKit can
    // raise the main window (and switch Spaces) before focus is returned.
    #[cfg(target_os = "macos")]
    if label == "extension-tool-panel" {
        let previous = app
            .try_state::<crate::commands::ExtensionToolFrontmostApp>()
            .and_then(|state| state.0.lock().ok()?.take());
        // A deliberate handoff to the main window consumes the saved PID
        // without reactivating the app underneath the popup.
        if let Some(pid) = previous.filter(|_| restore_focus.unwrap_or(true)) {
            crate::commands::restore_frontmost_app(&app, pid);
        }
    }
    w.hide().map_err(|err| err.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn extension_tool_restore_level(app: tauri::AppHandle, label: String) -> Result<(), String> {
    let Some(w) = app.get_window(&label) else {
        return Ok(());
    };
    // Re-assert the floating Dock level. The hide guard lowers the popup
    // below an in-flight modal dialog (file picker / dialog:* RPC sheet);
    // when the dialog ends the popup re-gains key → the frontend's
    // tauri://focus listener invokes this to float it back on top.
    // Idempotent: safe on every focus event, even when never lowered.
    #[cfg(target_os = "macos")]
    {
        // restore_extension_tool_panel_level dispatches to the main thread
        // and waits itself (async commands run on a tokio worker; AppKit
        // setLevel:/orderFront trap off-main) — no wrapper here, a nested
        // dispatch + blocking wait would deadlock the main thread on itself.
        crate::pet_panel_macos::restore_extension_tool_panel_level(&w);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = w;
    }
    Ok(())
}

/// The saved windowed state must be readable/writable from the main-thread
/// closure that AppKit requires — `tauri::State` is an `Arc` handle, so it
/// travels fine.
#[cfg(target_os = "macos")]
fn extension_tool_saved_state(
    app: &tauri::AppHandle,
) -> Option<tauri::State<'_, ExtensionToolWindowState>> {
    app.try_state::<ExtensionToolWindowState>()
}

/// macOS implementation of the popup's true fullscreen toggle. MUST run on
/// the main thread (AppKit).
///
/// Why not tao's `toggleMaximize` / `set_simple_fullscreen`:
/// - `set_maximized` only calls `zoom:` when the style mask has BOTH
///   `Resizable` and `Titled`; our window is `decorations: false`, so tao
///   falls back to `NSScreen::mainScreen().visibleFrame` — the MAIN
///   display's WORK AREA (menu bar + Dock excluded, secondary-display panel
///   jumps to the primary screen);
/// - `set_simple_fullscreen` does set `NSScreen.frame`, but the window is an
///   NSPanel at Dock level (20) while the menu bar sits at main-menu level
///   (≈24) — a low-level window cannot physically cover it, and
///   `AutoHideMenuBar` only applies while Folyn is the ACTIVE app (this
///   panel is nonactivating).
///
/// So we own the frame + level + collection behaviour ourselves:
/// - enter: save frame/level/collectionBehaviour, frame = the CURRENT
///   screen's `frame` (a panel on a secondary display fills that display),
///   level = `above_menu_bar_window_level()` (25 — just above the 24-level
///   menu bar, so it covers menu bar + Dock while staying INSIDE normal
///   window management), and the collection behaviour loses `Stationary`
///   (273 → 258: MoveToActiveSpace | FullScreenAuxiliary) so Mission Control
///   scales/collapses the window like any other app window. With `Stationary`
///   (and especially at ScreenSaver level 1000) four-finger-up shrank every
///   other window while this one stayed full-size floating above the overview
///   — the reported "it bounces back" bug;
/// - exit: restore all three (the level MUST go back — an above-menu-bar
///   popup would float over every other app's menu bar, and `Stationary` is
///   what makes the popup float over every Space when windowed).
///
/// `NSApp.presentationOptions` are deliberately NOT touched: level 25 already
/// covers the menu bar + Dock, so `AutoHide{Dock,MenuBar}` would be redundant
/// — and those bits are APP-GLOBAL (they affect every Folyn window) and can
/// interfere with Mission Control's own state machine.
///
/// Idempotent: the saved triple is written only on a real enter transition
/// (saved `Some` → enter is a no-op) and consumed only on a real exit.
#[cfg(target_os = "macos")]
fn extension_tool_fullscreen_on_main(
    app: &tauri::AppHandle,
    label: &str,
    enabled: bool,
) -> Result<(), String> {
    use std::panic::AssertUnwindSafe;
    use tauri_nspanel::objc2::exception::catch;
    use tauri_nspanel::objc2::MainThreadMarker;
    use tauri_nspanel::objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
    use tauri_nspanel::{NSPoint, NSRect, NSSize};

    let state = extension_tool_saved_state(app);
    let saved = state.as_ref().and_then(|s| s.saved_fullscreen());
    let window = match app.get_window(label) {
        Some(w) => w,
        // Exiting with no window left: nothing to restore, but the flag
        // must not wedge. A stale `Some` would make the NEXT enter a silent
        // no-op ("already fullscreen") on an in-fact windowed popup.
        None if !enabled => {
            if let Some(state) = state.as_ref() {
                state.set_saved_fullscreen(None);
            }
            return Ok(());
        }
        None => return Err(format!("window '{label}' not found")),
    };
    let ns_ptr = window.ns_window().map_err(|e| e.to_string())? as *mut NSWindow;
    if ns_ptr.is_null() {
        return Err(format!("window '{label}' has no NSWindow"));
    }

    // `catch` intercepts Obj-C exceptions at the Obj-C layer (independent of
    // the Rust panic strategy) — same discipline as pet_panel_macos.
    let result = catch(AssertUnwindSafe(|| -> Result<(), String> {
        if MainThreadMarker::new().is_none() {
            return Err("extension-tool fullscreen must run on the main thread".to_string());
        }
        // SAFETY: main thread (checked above), live window from the handle.
        let ns = unsafe { &*ns_ptr };

        if enabled {
            if saved.is_some() {
                return Ok(()); // already fullscreen — never overwrite the saved state
            }
            let screen = ns
                .screen()
                .ok_or_else(|| "extension-tool screen not found".to_string())?;
            // The DISPLAY the window is currently on — not mainScreen.
            let target = screen.frame();
            // One read of the live frame — four separate `frame` message
            // sends could straddle a concurrent geometry change.
            let current = ns.frame();
            let previous = ExtensionToolSavedFullscreen {
                frame: (
                    current.origin.x,
                    current.origin.y,
                    current.size.width,
                    current.size.height,
                ),
                level: ns.level(),
                collection_behavior: ns.collectionBehavior().0,
            };
            // Write the saved state BEFORE mutating: if a later call throws,
            // the exit path still has something to restore to.
            if let Some(state) = state.as_ref() {
                state.set_saved_fullscreen(Some(previous));
            }
            ns.setLevel(crate::pet_panel_macos::above_menu_bar_window_level());
            // Drop `Stationary` (16) for the duration of fullscreen:
            // Stationary + an elevated level makes macOS exclude the window
            // from Mission Control's window scaling, so the overview shrank
            // everything except this popup. `MoveToActiveSpace |
            // FullScreenAuxiliary` keeps it on the active Space and over
            // fullscreen apps without opting out of window management.
            ns.setCollectionBehavior(
                NSWindowCollectionBehavior::MoveToActiveSpace
                    | NSWindowCollectionBehavior::FullScreenAuxiliary,
            );
            ns.setFrame_display(target, true);
            return Ok(());
        }

        let Some(previous) = saved else {
            return Ok(()); // not fullscreen — nothing to restore
        };
        let frame = NSRect {
            origin: NSPoint {
                x: previous.frame.0,
                y: previous.frame.1,
            },
            size: NSSize {
                width: previous.frame.2,
                height: previous.frame.3,
            },
        };
        // The elevated window level and the temporary collection behaviour
        // come first: if the frame restore throws afterwards, neither a
        // menu-bar-covering level nor the fullscreen behaviour may be left
        // behind. The level MUST be back before anything else so no other
        // app's menu bar is covered for a moment longer than necessary.
        ns.setLevel(previous.level);
        ns.setCollectionBehavior(NSWindowCollectionBehavior(previous.collection_behavior));
        ns.setFrame_display(frame, true);
        if let Some(state) = state.as_ref() {
            state.set_saved_fullscreen(None);
        }
        Ok(())
    }));

    match result {
        Ok(Ok(())) => Ok(()),
        Ok(Err(e)) => Err(e),
        Err(_) => Err("extension-tool fullscreen AppKit call failed".to_string()),
    }
}

/// Kick the popup out of its own fullscreen mode if it is in it. Used by the
/// hide path (defensive safety net — the frontend exits fullscreen first,
/// but an OS-initiated hide must never leave an above-menu-bar / Stationary-
/// less window behind: it would cover other apps' menu bars and stop
/// following Spaces).
#[cfg(target_os = "macos")]
pub fn exit_extension_tool_fullscreen(app: &tauri::AppHandle, label: &str) {
    // Already on the main thread (window-event handlers): run inline — a
    // dispatch + blocking wait would deadlock the main thread on itself.
    if tauri_nspanel::objc2::MainThreadMarker::new().is_some() {
        let _ = extension_tool_fullscreen_on_main(app, label, false);
        return;
    }
    // Do NOT pre-check the fullscreen flag off-main: an `enter` request may
    // already be queued on the main thread, and missing it here would hide
    // a menu-bar-covering window without restoring frame/level/behaviour.
    // The flag is read (and the restore performed) strictly on the main
    // thread by `extension_tool_fullscreen_on_main`.
    let (tx, rx) = std::sync::mpsc::channel();
    let app2 = app.clone();
    let label2 = label.to_string();
    if app
        .run_on_main_thread(move || {
            let _ = extension_tool_fullscreen_on_main(&app2, &label2, false);
            let _ = tx.send(());
        })
        .is_ok()
    {
        let _ = rx.recv();
    }
}

/// Enter/exit the extension tool popup's TRUE fullscreen mode.
///
/// Unlike tao's `toggleMaximize` (which falls back to the MAIN screen's work
/// area on a borderless window) and `set_simple_fullscreen` (whose window
/// level cannot cover the menu bar), this fills the CURRENT display's whole
/// `NSScreen.frame` and raises the level just above the menu bar; exiting
/// restores the exact frame/level/collectionBehaviour captured on entry.
///
/// Idempotent — repeating the same value is a no-op. No new ACL capability:
/// custom commands bypass the ACL (only `core:*` plugin commands are gated).
#[tauri::command]
pub async fn extension_tool_set_fullscreen(
    window: tauri::Window,
    enabled: bool,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // AppKit is main-thread-only and async commands run on a tokio
        // worker — dispatch and wait for the result (same pattern as
        // `extension_tool_match_pet_panel`).
        let app = window.app_handle().clone();
        let label = window.label().to_string();
        let (tx, rx) = tokio::sync::oneshot::channel();
        let app2 = app.clone();
        app.run_on_main_thread(move || {
            let _ = tx.send(extension_tool_fullscreen_on_main(&app2, &label, enabled));
        })
        .map_err(|e| e.to_string())?;
        rx.await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        // Windows / Linux have no window-level problem — virtual desktop
        // fullscreen is exactly what the user wants.
        window.set_fullscreen(enabled).map_err(|e| e.to_string())
    }
}

/// The payload of the last `extension-tool://open` (null if never opened).
/// The `#/extension-tool` host route fetches this on mount so a tool opened
/// right after app launch (before the webview's event listener attached)
/// still shows. See `open_extension_tool_window`.
#[tauri::command]
pub async fn get_last_extension_tool(
    app: tauri::AppHandle,
) -> Result<Option<serde_json::Value>, String> {
    Ok(app
        .try_state::<ExtensionToolWindowState>()
        .and_then(|s| s.last_open.lock().ok().and_then(|g| g.clone())))
}

/// Start a native window drag for the extension tool panel.
///
/// tao's `drag_window` (what `startDragging()` calls) forwards
/// `NSApp.currentEvent` to `performWindowDragWithEvent:` — but by the time
/// the async JS→Rust IPC lands on the main thread, the current event is
/// long past the mouseDown (it may even be the webview's own event), and
/// `performWindowDragWithEvent:` with a non-mouseDown event is a SILENT
/// no-op that still returns Ok — the "无法拖动" symptom. tao itself
/// has the fix for one event type (0x15, tablet): it SYNTHESIZES a
/// LeftMouseDown event at the current mouseLocation and passes that.
/// We do the same unconditionally: synthesize a leftMouseDown at
/// `NSEvent.mouseLocation` targeting OUR windowNumber, then
/// `performWindowDragWithEvent:` — which enters the native modal drag
/// loop (exactly the system window-drag feel). Mirrors tao-0.35.3
/// `drag_window`'s 0x15 branch.
#[cfg(target_os = "macos")]
#[tauri::command]
pub fn extension_tool_start_drag(window: tauri::Window) -> Result<(), String> {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};

    // Local NSPoint: objc2-foundation is only an INDIRECT dep (arboard),
    // so declare the struct + its encoding here. Name MUST be "CGPoint":
    // the runtime type-encoding of NSEvent.mouseLocation on the Tahoe SDK
    // is {CGPoint=dd} (NSPoint is a typealias of CGPoint there), and objc2's
    // debug message-send verification panics on a name mismatch — the
    // crash "expected {CGPoint=dd}, found {NSPoint=dd}".
    #[repr(C)]
    #[allow(non_camel_case_types)]
    struct NSPoint {
        x: f64,
        y: f64,
    }
    // SAFETY: {f64,f64} FFI-safe struct with Foundation's @encode name.
    unsafe impl objc2::Encode for NSPoint {
        const ENCODING: objc2::Encoding = objc2::Encoding::Struct(
            "CGPoint",
            &[f64::ENCODING, f64::ENCODING],
        );
    }

    let app = window.app_handle().clone();
    let _ = window.run_on_main_thread(move || unsafe {
        let Ok(ns_window) = app
            .get_window("extension-tool-panel")
            .ok_or_else(|| "extension-tool-panel not found".to_string())
            .and_then(|w| w.ns_window().map_err(|e| e.to_string()))
        else {
            return;
        };
        let ns = ns_window as *mut AnyObject;
        if ns.is_null() {
            return;
        }
        // Mouse location in WINDOW coordinates (origin = window's
        // bottom-left) — performWindowDragWithEvent: expects the event's
        // location in the window's coordinate space (like locationInWindow).
        // NSEvent.mouseLocation would give SCREEN coordinates and the drag
        // loop mis-anchors → the window "jumps" on click.
        // (mouseLocationOutsideOfEventStream works even when the cursor is
        // outside the window — it extrapolates.)
        let mouse: NSPoint = msg_send![ns, mouseLocationOutsideOfEventStream];
        // Our window's number so the synthesized event routes to us.
        let window_number: i64 = msg_send![ns, windowNumber];
        // Synthesize the LeftMouseDown (NSEventType 1) tao builds in its
        // tablet branch: same selector, same argument shapes. Types must
        // match the method's runtime encodings EXACTLY (objc2's debug
        // verification panics on mismatch): NSEventType/NSUInteger → u64,
        // NSTimeInterval → f64, NSInteger → i64, float pressure → f32.
        let event: *mut AnyObject = msg_send![
            class!(NSEvent),
            mouseEventWithType: 1u64,
            location: mouse,
            modifierFlags: 0u64,
            timestamp: 0f64,
            windowNumber: window_number,
            context: std::ptr::null_mut::<AnyObject>(),
            eventNumber: 0i64,
            clickCount: 1i64,
            pressure: 1.0f32,
        ];
        if event.is_null() {
            return;
        }
        let _: () = msg_send![ns, performWindowDragWithEvent: event];
    });
    Ok(())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn extension_tool_start_drag(window: tauri::Window) -> Result<(), String> {
    // Windows/other: keep the standard path (tao's Win32 implementation
    // is synchronous-scoped and works from the IPC handler).
    let _ = window.start_dragging();
    Ok(())
}

/// Position and show an embedded webview. Showing is explicit (native
/// `setHidden(false)`); hiding goes through `hide_all_webviews`, so moving the
/// webview off-screen is never the visibility mechanism.
#[tauri::command]
pub async fn set_webview_position(
    app: tauri::AppHandle,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), AppError> {
    use tauri::{LogicalPosition, LogicalSize};

    if let Some(wv) = app.get_webview(&label) {
        wv.set_bounds(tauri::Rect {
            position: LogicalPosition::new(x, y).into(),
            size: LogicalSize::new(width, height).into(),
        }).map_err(|e| e.to_string())?;
        wv.show().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Hide specific embedded webviews by labels — used when switching tabs,
/// leaving the editor, or opening an HTML overlay over the work area.
/// Accepts a list of labels from the frontend since child webviews are not
/// enumerable via webview_windows() in Tauri v2. Native hide rather than an
/// off-screen rect so the page can never paint above the main webview.
#[tauri::command]
pub async fn hide_all_webviews(app: tauri::AppHandle, labels: Vec<String>) -> Result<(), AppError> {
    for label in labels {
        if let Some(wv) = app.get_webview(&label) {
            let _ = wv.hide();
        }
    }
    Ok(())
}

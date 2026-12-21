//! Native drag-out of files from the sidebar onto other applications
//! (Finder / the desktop, WeChat, Mail, …).
//!
//! A webview cannot start an OS-level file drag from an HTML5 dragstart —
//! WKWebView only carries text, URLs and in-page data, and Tauri core only
//! handles incoming drops. The sidebar therefore keeps its in-window
//! custom drag until the pointer leaves the window, then hands the resolved
//! absolute paths to this command. The `drag` crate starts a real platform
//! drag session (macOS NSDraggingSession, Windows OLE, Linux GTK).
//!
//! The advertised operation is Copy: dragging a vault entry out is an
//! export, so the original file must stay in the vault.

use std::path::PathBuf;
use std::sync::mpsc::channel;

use drag::{DragItem, DragMode, Image, Options};

/// 64px app icon used as the native drag preview.
const DRAG_ICON: &[u8] = include_bytes!("../../icons/64x64.png");

fn start_drag_on_window(window: &tauri::Window, paths: Vec<PathBuf>) -> Result<(), String> {
    let item = DragItem::Files(paths);
    let image = Image::Raw(DRAG_ICON.to_vec());
    let options = Options {
        mode: DragMode::Copy,
        ..Options::default()
    };

    #[cfg(any(
        target_os = "linux",
        target_os = "dragonfly",
        target_os = "freebsd",
        target_os = "netbsd",
        target_os = "openbsd"
    ))]
    {
        let gtk_window = window.gtk_window().map_err(|e| e.to_string())?;
        drag::start_drag(&gtk_window, item, image, |_, _| {}, options).map_err(|e| e.to_string())
    }

    #[cfg(not(any(
        target_os = "linux",
        target_os = "dragonfly",
        target_os = "freebsd",
        target_os = "netbsd",
        target_os = "openbsd"
    )))]
    {
        drag::start_drag(window, item, image, |_, _| {}, options).map_err(|e| e.to_string())
    }
}

/// Start dragging real files out of the calling window. `paths` must be
/// absolute; the caller (FilesPanel) resolves vault-relative entries against
/// the active vault root.
#[tauri::command]
pub async fn drag_out_files(
    app: tauri::AppHandle,
    window: tauri::Window,
    paths: Vec<String>,
) -> Result<(), String> {
    if paths.is_empty() {
        return Ok(());
    }

    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    if let Some(path) = paths.iter().find(|path| !path.is_absolute()) {
        return Err(format!("drag-out path is not absolute: {}", path.display()));
    }

    let (tx, rx) = channel::<Result<(), String>>();
    app.run_on_main_thread(move || {
        let _ = tx.send(start_drag_on_window(&window, paths));
    })
    .map_err(|e| format!("drag-out main-thread dispatch failed: {e}"))?;

    rx.recv()
        .map_err(|e| format!("drag-out channel closed: {e}"))?
}

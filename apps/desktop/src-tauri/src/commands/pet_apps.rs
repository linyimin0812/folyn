use super::pet_common::PET_PANEL_LABEL;
use std::path::{Path, PathBuf};

// Only accept launch targets returned to the pet panel by the latest scan.
#[derive(Default)]
pub struct AppCatalog(std::sync::Mutex<std::collections::HashSet<PathBuf>>);

#[derive(serde::Serialize)]
pub struct Application {
    name: String,
    path: PathBuf,
}

fn collect(dir: &Path, depth: usize, apps: &mut Vec<Application>) {
    let Ok(entries) = dir.read_dir() else { return };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let bundle = cfg!(target_os = "macos") && kind.is_dir() && ext == "app";
        let shortcut = cfg!(windows) && kind.is_file() && ext.eq_ignore_ascii_case("lnk");
        if bundle || shortcut {
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if stem.eq_ignore_ascii_case("folyn") || stem.starts_with('.') {
                continue;
            }
            #[cfg(target_os = "macos")]
            let name = {
                use objc2_foundation::{NSFileManager, NSString};
                let file = NSString::from_str(&path.to_string_lossy());
                NSFileManager::defaultManager()
                    .displayNameAtPath(&file)
                    .to_string()
                    .trim_end_matches(".app")
                    .to_owned()
            };
            #[cfg(not(target_os = "macos"))]
            let name = stem.to_owned();
            apps.push(Application { name, path });
        } else if kind.is_dir() && depth > 0 {
            collect(&path, depth - 1, apps);
        }
    }
}

fn installed() -> Vec<Application> {
    let mut apps = Vec::new();
    #[cfg(target_os = "macos")]
    {
        for dir in ["/Applications", "/System/Applications"] {
            collect(Path::new(dir), 2, &mut apps);
        }
        let finder = PathBuf::from("/System/Library/CoreServices/Finder.app");
        if finder.is_dir() {
            apps.push(Application {
                name: "Finder".into(),
                path: finder,
            });
        }
        if let Some(home) = dirs::home_dir() {
            collect(&home.join("Applications"), 2, &mut apps);
        }
    }
    #[cfg(windows)]
    for root in ["ProgramData", "APPDATA"]
        .into_iter()
        .filter_map(std::env::var_os)
    {
        collect(
            &PathBuf::from(root).join(r"Microsoft\Windows\Start Menu\Programs"),
            4,
            &mut apps,
        );
    }
    apps.sort_by_cached_key(|app| app.name.to_lowercase());
    apps
}

#[tauri::command]
pub async fn pet_list_apps(
    window: tauri::WebviewWindow,
    catalog: tauri::State<'_, AppCatalog>,
) -> Result<Vec<Application>, String> {
    if window.label() != PET_PANEL_LABEL {
        return Err("Only available in pet search".into());
    }
    let apps = tauri::async_runtime::spawn_blocking(installed)
        .await
        .map_err(|e| e.to_string())?;
    *catalog.inner().0.lock().map_err(|e| e.to_string())? =
        apps.iter().map(|app| app.path.clone()).collect();
    Ok(apps)
}

#[tauri::command]
pub async fn pet_open_app(
    window: tauri::WebviewWindow,
    catalog: tauri::State<'_, AppCatalog>,
    path: PathBuf,
) -> Result<(), String> {
    if window.label() != PET_PANEL_LABEL {
        return Err("Only available in pet search".into());
    }
    if !catalog
        .inner()
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .contains(&path)
    {
        return Err("Application unavailable".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            // Launch Services reactivates running apps by default.
            let status = std::process::Command::new("/usr/bin/open")
                .arg(path)
                .status()
                .map_err(|e| e.to_string())?;
            if !status.success() {
                return Err("Application launch failed".to_string());
            }
            Ok(())
        }
        #[cfg(not(target_os = "macos"))]
        tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
fn app_icon(path: &Path) -> Option<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use objc2_06::{rc::autoreleasepool, AnyThread};
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSWorkspace};
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};

    autoreleasepool(|_| {
        let file = NSString::from_str(path.to_str()?);
        let image = NSWorkspace::sharedWorkspace().iconForFile(&file);
        let mut rect = NSRect::new(NSPoint::new(0., 0.), NSSize::new(48., 48.));
        // The rect lives through the call. No context or drawing hints.
        let cg = unsafe { image.CGImageForProposedRect_context_hints(&mut rect, None, None) }?;
        let bitmap = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &cg);
        // An empty properties dictionary uses the default PNG encoder settings.
        let data = unsafe {
            bitmap.representationUsingType_properties(
                NSBitmapImageFileType::PNG,
                &NSDictionary::new(),
            )
        }?;
        Some(format!(
            "data:image/png;base64,{}",
            STANDARD.encode(data.to_vec())
        ))
    })
}

#[cfg(windows)]
fn app_icon(path: &Path) -> Option<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use windows::{
        core::HSTRING,
        Storage::{
            FileProperties::ThumbnailMode,
            StorageFile,
            Streams::{Buffer, DataReader, InputStreamOptions},
        },
    };
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path.to_str()?))
        .ok()?
        .join()
        .ok()?;
    let icon = file
        .GetThumbnailAsyncOverloadDefaultOptions(ThumbnailMode::ListView, 48)
        .ok()?
        .join()
        .ok()?;
    let mime = icon.ContentType().ok()?.to_string();
    let size = u32::try_from(icon.Size().ok()?).ok()?;
    if !mime.starts_with("image/") || size == 0 || size > 512 * 1024 {
        return None;
    }
    let buffer = Buffer::Create(size).ok()?;
    let result = icon
        .GetInputStreamAt(0)
        .ok()?
        .ReadAsync(&buffer, size, InputStreamOptions::None)
        .ok()?
        .join()
        .ok()?;
    let mut bytes = vec![0; size as usize];
    DataReader::FromBuffer(&result)
        .ok()?
        .ReadBytes(&mut bytes)
        .ok()?;
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

#[tauri::command]
pub async fn pet_app_icon(
    window: tauri::WebviewWindow,
    catalog: tauri::State<'_, AppCatalog>,
    path: PathBuf,
) -> Result<Option<String>, String> {
    if window.label() != PET_PANEL_LABEL
        || !catalog
            .inner()
            .0
            .lock()
            .map_err(|e| e.to_string())?
            .contains(&path)
    {
        return Ok(None);
    }
    #[cfg(any(target_os = "macos", windows))]
    return tauri::async_runtime::spawn_blocking(move || app_icon(&path))
        .await
        .map_err(|e| e.to_string());
    #[cfg(not(any(target_os = "macos", windows)))]
    Ok(None)
}

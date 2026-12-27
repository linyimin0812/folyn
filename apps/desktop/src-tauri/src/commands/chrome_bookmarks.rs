use serde::Serialize;
use serde_json::Value;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChromeProfile {
    id: String,
    name: String,
    last_used: bool,
    has_bookmarks: bool,
    has_cookies: bool,
}

#[derive(Serialize)]
pub struct ChromeBookmark {
    url: String,
    title: String,
}

pub(super) fn chrome_data_dir() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    return dirs::home_dir().map(|home| home.join("Library/Application Support/Google/Chrome"));
    #[cfg(target_os = "windows")]
    return dirs::data_local_dir().map(|local| local.join("Google/Chrome/User Data"));
    #[cfg(target_os = "linux")]
    return dirs::config_dir().map(|config| config.join("google-chrome"));
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    None
}

fn read_json(path: &Path) -> Result<Value, String> {
    const MAX_BYTES: u64 = 32 * 1024 * 1024;
    if !fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file()) {
        return Err("Chrome data file is unavailable".into());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Chrome data file exceeds the import size limit".into());
    }
    serde_json::from_slice(&bytes).map_err(|error| error.to_string())
}

fn bookmark_files(profile: &Path) -> Vec<PathBuf> {
    ["Bookmarks", "AccountBookmarks"]
        .into_iter()
        .map(|name| profile.join(name))
        .filter(|path| fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file()))
        .collect()
}

#[cfg(target_os = "macos")]
fn cookie_database(profile: &Path) -> Option<PathBuf> {
    let network = profile.join("Network");
    let modern = network.join("Cookies");
    if fs::symlink_metadata(&network).is_ok_and(|metadata| metadata.is_dir())
        && fs::symlink_metadata(&modern).is_ok_and(|metadata| metadata.is_file())
    {
        return Some(modern);
    }

    let legacy = profile.join("Cookies");
    fs::symlink_metadata(&legacy)
        .is_ok_and(|metadata| metadata.is_file())
        .then_some(legacy)
}

fn profile_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    let mut components = Path::new(id).components();
    if !matches!(components.next(), Some(std::path::Component::Normal(name)) if name == id)
        || components.next().is_some()
    {
        return Err("Invalid Chrome profile ID".into());
    }
    let dir = root.join(id);
    if !fs::symlink_metadata(&dir).is_ok_and(|metadata| metadata.is_dir()) {
        return Err("Chrome profile is unavailable".into());
    }
    Ok(dir)
}

#[cfg(target_os = "macos")]
pub(super) fn profile_cookie_database(root: &Path, id: &str) -> Result<PathBuf, String> {
    cookie_database(&profile_dir(root, id)?)
        .ok_or_else(|| "Chrome cookie database is unavailable".into())
}

fn profiles(root: &Path) -> Result<Vec<ChromeProfile>, String> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    let state = read_json(&root.join("Local State")).unwrap_or(Value::Null);
    let profile = &state["profile"];
    let last_used = profile["last_used"].as_str();
    let mut profiles = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        if !entry
            .file_type()
            .map_err(|error| error.to_string())?
            .is_dir()
        {
            continue;
        }
        let Ok(id) = entry.file_name().into_string() else {
            continue;
        };
        let dir = entry.path();
        let has_bookmarks = !bookmark_files(&dir).is_empty();
        #[cfg(target_os = "macos")]
        let has_cookies = cookie_database(&dir).is_some();
        #[cfg(not(target_os = "macos"))]
        let has_cookies = false;
        if !has_bookmarks && !has_cookies {
            continue;
        }
        let name = profile["info_cache"][&id]["name"]
            .as_str()
            .filter(|name| !name.trim().is_empty())
            .unwrap_or(&id)
            .to_owned();
        profiles.push(ChromeProfile {
            last_used: last_used == Some(id.as_str()),
            name,
            id,
            has_bookmarks,
            has_cookies,
        });
    }
    profiles.sort_by(|a, b| {
        b.last_used
            .cmp(&a.last_used)
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(profiles)
}

fn bookmarks(root: &Path, profile_id: &str) -> Result<Vec<ChromeBookmark>, String> {
    let files = bookmark_files(&profile_dir(root, profile_id)?);
    if files.is_empty() {
        return Err("Chrome bookmark files are unavailable".into());
    }
    let mut bookmarks = Vec::new();
    for file in files {
        let document = read_json(&file)?;
        collect_bookmarks(&document, &mut bookmarks)?;
    }
    Ok(bookmarks)
}

fn collect_bookmarks(document: &Value, bookmarks: &mut Vec<ChromeBookmark>) -> Result<(), String> {
    let roots = document["roots"]
        .as_object()
        .ok_or("Invalid Chrome bookmarks file")?;
    let mut stack: Vec<_> = roots.values().rev().collect();
    while let Some(node) = stack.pop() {
        match node["type"].as_str() {
            Some("folder") => {
                if let Some(children) = node["children"].as_array() {
                    stack.extend(children.iter().rev());
                }
            }
            Some("url") => {
                if let Some(url) = node["url"].as_str() {
                    bookmarks.push(ChromeBookmark {
                        url: url.to_owned(),
                        title: node["name"].as_str().unwrap_or_default().to_owned(),
                    });
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub(super) fn require_app_view(view: &tauri::Webview) -> Result<(), String> {
    let label = view.label();
    if label == "main" || (label.starts_with("research-") && view.window().label() == label) {
        Ok(())
    } else {
        Err("Expected a Folyn workspace".into())
    }
}

#[tauri::command]
pub async fn list_chrome_profiles(webview: tauri::Webview) -> Result<Vec<ChromeProfile>, String> {
    require_app_view(&webview)?;
    tauri::async_runtime::spawn_blocking(|| match chrome_data_dir() {
        Some(root) => profiles(&root),
        None => Ok(Vec::new()),
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_chrome_bookmarks(
    webview: tauri::Webview,
    profile_id: String,
) -> Result<Vec<ChromeBookmark>, String> {
    require_app_view(&webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = chrome_data_dir().ok_or("Chrome profile directory is unavailable")?;
        bookmarks(&root, &profile_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_profiles_and_reads_only_the_selected_bookmark_tree() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for id in ["Default", "Profile 2", "Profile 3"] {
            fs::create_dir(root.join(id)).unwrap();
        }
        fs::write(root.join("Local State"), r#"{"profile":{"last_used":"Profile 2","info_cache":{"Default":{"name":"Personal"},"Profile 2":{"name":"Work"}}}}"#).unwrap();
        fs::write(root.join("Default/Bookmarks"), r#"{"roots":{"bookmark_bar":{"type":"folder","children":[{"type":"url","url":"https://personal.example/"}]}}}"#).unwrap();
        fs::write(root.join("Profile 2/Bookmarks"), r#"{"roots":{"bookmark_bar":{"type":"folder","children":[{"type":"folder","children":[{"type":"url","name":"Project","url":"https://work.example/"}]}]},"other":{"type":"folder","children":[{"type":"url","name":"Docs","url":"https://docs.example/"}]}}}"#).unwrap();

        let listed = profiles(root).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, "Profile 2");
        assert_eq!(listed[0].name, "Work");
        assert!(listed[0].last_used);
        assert_eq!(listed[1].name, "Personal");

        let chosen = bookmarks(root, "Profile 2").unwrap();
        assert_eq!(chosen.len(), 2);
        assert_eq!(chosen[0].title, "Project");
        assert_eq!(chosen[1].url, "https://docs.example/");
        assert!(bookmarks(root, "../Default").is_err());
        assert!(bookmarks(root, "Profile 3").is_err());
    }

    #[test]
    fn imports_local_and_account_bookmarks_and_detects_account_only_profiles() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir(root.join("Default")).unwrap();
        fs::create_dir(root.join("Profile 2")).unwrap();

        fs::write(root.join("Default/Bookmarks"), r#"{"roots":{}}"#).unwrap();
        let account = r#"{"roots":{"bookmark_bar":{"type":"folder","children":[{"type":"url","name":"Account link","url":"https://account.example/"}]}}}"#;
        fs::write(root.join("Default/AccountBookmarks"), account).unwrap();
        fs::write(root.join("Profile 2/AccountBookmarks"), account).unwrap();

        assert_eq!(profiles(root).unwrap().len(), 2);
        assert_eq!(bookmarks(root, "Default").unwrap()[0].title, "Account link");
        assert_eq!(
            bookmarks(root, "Profile 2").unwrap()[0].title,
            "Account link"
        );

        let local = r#"{"roots":{"other":{"type":"folder","children":[{"type":"url","name":"Local link","url":"https://local.example/"}]}}}"#;
        fs::write(root.join("Default/Bookmarks"), local).unwrap();
        let combined = bookmarks(root, "Default").unwrap();
        assert_eq!(combined.len(), 2);
        assert_eq!(combined[0].title, "Local link");
        assert_eq!(combined[1].title, "Account link");
    }

    #[test]
    fn finds_profile_folders_without_local_state() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        assert!(profiles(&root.join("missing")).unwrap().is_empty());
        fs::create_dir(root.join("Default")).unwrap();
        fs::write(root.join("Default/Bookmarks"), r#"{"roots":{}}"#).unwrap();
        assert_eq!(profiles(root).unwrap()[0].name, "Default");
        assert!(bookmarks(root, "Default").unwrap().is_empty());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn lists_cookie_only_profiles_and_resolves_the_selected_database() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::create_dir_all(root.join("Profile 2/Network")).unwrap();
        fs::create_dir(root.join("Default")).unwrap();
        for path in [
            "Default/Cookies",
            "Profile 2/Cookies",
            "Profile 2/Network/Cookies",
        ] {
            fs::write(root.join(path), []).unwrap();
        }
        let listed = profiles(root).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed
            .iter()
            .all(|profile| profile.has_cookies && !profile.has_bookmarks));
        assert_eq!(
            profile_cookie_database(root, "Profile 2").unwrap(),
            root.join("Profile 2/Network/Cookies")
        );
        assert_eq!(
            profile_cookie_database(root, "Default").unwrap(),
            root.join("Default/Cookies")
        );
        assert!(profile_cookie_database(root, "../Default").is_err());
        assert!(profile_cookie_database(root, "Profile 3").is_err());
        std::os::unix::fs::symlink(root.join("Default"), root.join("Profile 3")).unwrap();
        assert!(profile_cookie_database(root, "Profile 3").is_err());
    }
}

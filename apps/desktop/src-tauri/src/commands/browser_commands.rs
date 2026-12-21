use tauri::Manager;

/// Result of a Chrome cookie sync — counts let the UI report what landed.
#[derive(serde::Serialize, Clone, Debug)]
pub struct ChromeCookieSyncResult {
    pub imported: usize,
    pub applied: usize,
    pub skipped: usize,
}

/// Navigate an embedded webview to a new URL (address-bar navigation).
#[tauri::command]
pub async fn load_url_webview(
    app: tauri::AppHandle,
    label: String,
    url: String,
) -> Result<(), String> {
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| "webview not found".to_string())?;
    let parsed = tauri::Url::parse(&url).map_err(|e| format!("invalid url: {e}"))?;
    wv.navigate(parsed)
        .map_err(|e| format!("failed to load url: {e}"))
}

/// Re-import Chrome's cookies and overwrite the cookie store of `label` with
/// them. The caller reloads the page afterwards.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn sync_chrome_cookies(
    app: tauri::AppHandle,
    label: String,
) -> Result<ChromeCookieSyncResult, String> {
    chrome_cookies::sync_now(app, label).await
}

/// Chrome cookie decryption is only implemented for macOS's Keychain-backed
/// AES-128-CBC scheme.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn sync_chrome_cookies(
    _app: tauri::AppHandle,
    _label: String,
) -> Result<ChromeCookieSyncResult, String> {
    Err("Chrome cookie sync is only supported on macOS".to_string())
}

#[cfg(target_os = "macos")]
mod chrome_cookies {
    use std::collections::HashMap;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::{LazyLock, Mutex};

    use aes::Aes128;
    use cbc::Decryptor;
    use cipher::block_padding::Pkcs7;
    use cipher::{BlockModeDecrypt, KeyIvInit};
    use pbkdf2::pbkdf2_hmac;
    use rusqlite::{Connection, OpenFlags};
    use sha1::Sha1;
    use sha2::{Digest, Sha256};
    use tauri::Manager;

    use super::ChromeCookieSyncResult;

    /// Keychain item Chrome uses to protect its cookie/password stores.
    const CHROME_KEYCHAIN_SERVICE: &str = "Chrome Safe Storage";

    #[derive(Clone)]
    struct ImportedCookie {
        name: String,
        value: String,
        domain: String,
        path: String,
        secure: bool,
        http_only: bool,
        /// Unix timestamp (seconds); None = session cookie.
        expires: Option<i64>,
    }

    struct ChromeCookieImport {
        cookies: Vec<ImportedCookie>,
        skipped: usize,
    }

    /// Session-scoped cache of Chrome's Safe Storage key. Caching both success
    /// and failure keeps a denied Keychain prompt from re-appearing on every
    /// browser tab; only an explicit manual sync retries a failed lookup.
    static CHROME_KEY: LazyLock<Mutex<Option<Result<[u8; 16], String>>>> =
        LazyLock::new(|| Mutex::new(None));

    fn chrome_key(force_retry: bool) -> Result<[u8; 16], String> {
        let mut guard = CHROME_KEY
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(cached) = guard.as_ref() {
            match cached {
                Ok(key) => return Ok(*key),
                Err(err) if !force_retry => return Err(err.clone()),
                Err(_) => {}
            }
        }
        let result = keychain_password().map(|password| derive_key(&password));
        match &result {
            Ok(key) => *guard = Some(Ok(*key)),
            Err(err) => *guard = Some(Err(err.clone())),
        }
        result
    }

    /// Read Chrome's encryption password from the login Keychain. Mirrors
    /// pycookiecheat: `security -w` may return raw bytes or a `0x…` hex dump.
    fn keychain_password() -> Result<Vec<u8>, String> {
        let out = std::process::Command::new("/usr/bin/security")
            .args(["find-generic-password", "-w", "-s", CHROME_KEYCHAIN_SERVICE])
            .output()
            .map_err(|e| format!("cannot read Keychain (security): {e}"))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if err.is_empty() {
                "Keychain access to Chrome Safe Storage was denied".to_string()
            } else {
                format!("Keychain error: {err}")
            });
        }
        let mut bytes = out.stdout;
        while matches!(bytes.last(), Some(b'\n' | b'\r')) {
            bytes.pop();
        }
        if let Some(hex) = bytes.strip_prefix(b"0x") {
            let hex_str = String::from_utf8_lossy(hex);
            bytes = hex_decode(hex_str.trim())
                .map_err(|e| format!("cannot decode Keychain hex password: {e}"))?;
        }
        if bytes.is_empty() {
            return Err("Chrome Safe Storage key is empty".to_string());
        }
        Ok(bytes)
    }

    fn hex_decode(hex: &str) -> Result<Vec<u8>, String> {
        let clean: String = hex.chars().filter(|c| c.is_ascii_hexdigit()).collect();
        if clean.len() % 2 != 0 {
            return Err("odd hex length".into());
        }
        (0..clean.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&clean[i..i + 2], 16).map_err(|e| format!("bad hex: {e}")))
            .collect()
    }

    /// Derive Chrome's AES-128 key: PBKDF2-HMAC-SHA1(password, "saltysalt",
    /// 1003 iterations).
    fn derive_key(password: &[u8]) -> [u8; 16] {
        let mut key = [0u8; 16];
        pbkdf2_hmac::<Sha1>(password, b"saltysalt", 1003, &mut key);
        key
    }

    /// Decrypt a Chrome `v10`/`v11` value: AES-128-CBC, IV = 16 spaces,
    /// PKCS#7. Chrome prepends SHA-256(host_key) to the plaintext; the prefix
    /// is stripped only when it actually matches, so pre-hash cookies survive.
    fn decrypt_chrome_value(enc: &[u8], key: &[u8], hash_candidates: &[&str]) -> Option<String> {
        let payload = enc
            .strip_prefix(b"v10")
            .or_else(|| enc.strip_prefix(b"v11"))?;
        let iv = [0x20u8; 16];
        let decryptor = Decryptor::<Aes128>::new_from_slices(key, &iv).ok()?;
        let mut plain = decryptor.decrypt_padded_vec::<Pkcs7>(payload).ok()?;
        if plain.len() >= 32 {
            let matched = hash_candidates.iter().any(|candidate| {
                let digest = Sha256::digest(candidate.as_bytes());
                plain[..32] == digest[..]
            });
            if matched {
                plain.drain(..32);
            }
        }
        String::from_utf8(plain).ok()
    }

    /// Non-prefixed legacy values are plaintext; accept only printable UTF-8.
    fn plaintext_value(bytes: &[u8]) -> Option<String> {
        if bytes.is_empty() || bytes.contains(&0) {
            return None;
        }
        let s = String::from_utf8_lossy(bytes);
        if s.chars()
            .all(|c| !c.is_control() || c == '\n' || c == '\t' || c == '\r')
        {
            Some(s.into_owned())
        } else {
            None
        }
    }

    /// Profile directories that contain a Cookies DB. `Default` comes first so
    /// duplicate cookies across profiles prefer the default profile.
    fn chrome_profile_dirs() -> Vec<PathBuf> {
        let Some(home) = dirs::home_dir() else {
            return Vec::new();
        };
        let base = home.join("Library/Application Support/Google/Chrome");
        let mut dirs = Vec::new();
        let default = base.join("Default");
        if default.join("Cookies").is_file() {
            dirs.push(default);
        }
        let mut others = Vec::new();
        if let Ok(entries) = fs::read_dir(&base) {
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().into_owned();
                if name.starts_with("Profile ") && path.join("Cookies").is_file() {
                    others.push(path);
                }
            }
        }
        others.sort();
        dirs.extend(others);
        dirs
    }

    /// Copy a Chromium SQLite DB plus its sidecars into a per-profile scratch
    /// dir so we read a consistent snapshot even while Chrome holds the file.
    fn copy_db_snapshot(src: &Path, scratch: &Path) -> Result<PathBuf, String> {
        fs::create_dir_all(scratch).map_err(|e| format!("cannot create scratch dir: {e}"))?;
        let file_name = src
            .file_name()
            .ok_or_else(|| "invalid db path".to_string())?
            .to_string_lossy()
            .into_owned();
        let dst = scratch.join(&file_name);
        fs::copy(src, &dst).map_err(|e| format!("cannot copy {}: {e}", src.display()))?;
        for suffix in ["-wal", "-shm", "-journal"] {
            let side = PathBuf::from(format!("{}{suffix}", src.display()));
            if side.is_file() {
                let _ = fs::copy(&side, scratch.join(format!("{file_name}{suffix}")));
            }
        }
        Ok(dst)
    }

    fn import_chrome_cookies(force_key_retry: bool) -> Result<ChromeCookieImport, String> {
        let profile_dirs = chrome_profile_dirs();
        if profile_dirs.is_empty() {
            return Err(
                "Chrome cookie database not found (no Chrome profile has a Cookies file)"
                    .to_string(),
            );
        }
        let key = chrome_key(force_key_retry)?;
        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        let scratch = std::env::temp_dir().join(format!("folyn-chrome-cookies-{}", std::process::id()));
        let _ = fs::remove_dir_all(&scratch);

        let mut unique: HashMap<(String, String, String), ImportedCookie> = HashMap::new();
        let mut skipped = 0usize;
        let mut readable = 0usize;
        let mut last_err: Option<String> = None;

        for (index, dir) in profile_dirs.iter().enumerate() {
            let db = dir.join("Cookies");
            let profile_scratch = scratch.join(index.to_string());
            let snapshot = match copy_db_snapshot(&db, &profile_scratch) {
                Ok(path) => path,
                Err(e) => {
                    last_err = Some(e);
                    continue;
                }
            };
            let conn = match Connection::open_with_flags(
                &snapshot,
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            ) {
                Ok(conn) => conn,
                Err(e) => {
                    last_err = Some(format!("cannot open {}: {e}", snapshot.display()));
                    continue;
                }
            };
            let mut stmt = match conn.prepare(
                "SELECT host_key, name, path, is_secure, is_httponly, expires_utc, encrypted_value, value, top_frame_site_key FROM cookies",
            ) {
                Ok(stmt) => stmt,
                Err(e) => {
                    last_err = Some(format!("cannot read cookies table: {e}"));
                    continue;
                }
            };
            let rows = match stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, Vec<u8>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                ))
            }) {
                Ok(rows) => rows,
                Err(e) => {
                    last_err = Some(format!("cannot query cookies: {e}"));
                    continue;
                }
            };

            for row in rows {
                let Ok((
                    host_key,
                    name,
                    raw_path,
                    is_secure,
                    is_httponly,
                    expires_utc,
                    encrypted,
                    plain_value,
                    top_frame_site_key,
                )) = row
                else {
                    skipped += 1;
                    continue;
                };
                if name.is_empty() || host_key.is_empty() || !top_frame_site_key.is_empty() {
                    skipped += 1;
                    continue;
                }

                let value = if !encrypted.is_empty() {
                    match decrypt_chrome_value(
                        &encrypted,
                        &key,
                        &[host_key.as_str(), host_key.trim_start_matches('.')],
                    ) {
                        Some(value) => value,
                        None => match plaintext_value(&encrypted) {
                            Some(value) => value,
                            None => {
                                skipped += 1;
                                continue;
                            }
                        },
                    }
                } else if !plain_value.is_empty() {
                    plain_value
                } else {
                    skipped += 1;
                    continue;
                };
                readable += 1;

                // Chrome expires_utc is microseconds since 1601-01-01 UTC.
                let expires = (expires_utc > 0)
                    .then(|| expires_utc / 1_000_000 - 11_644_473_600);
                if expires.is_some_and(|exp| exp <= now) {
                    skipped += 1;
                    continue;
                }
                let path = if raw_path.is_empty() {
                    "/".to_string()
                } else {
                    raw_path
                };
                let cookie = ImportedCookie {
                    name,
                    value,
                    domain: host_key,
                    path,
                    secure: is_secure != 0,
                    http_only: is_httponly != 0,
                    expires,
                };
                let key = (
                    cookie.domain.clone(),
                    cookie.name.clone(),
                    cookie.path.clone(),
                );
                // First profile wins (Default is processed first).
                unique.entry(key).or_insert(cookie);
            }
        }

        let _ = fs::remove_dir_all(&scratch);

        if unique.is_empty() {
            if let Some(err) = last_err {
                return Err(err);
            }
            if readable == 0 && skipped > 0 {
                return Err(format!(
                    "could not decrypt any Chrome cookie ({skipped} skipped)"
                ));
            }
        }
        Ok(ChromeCookieImport {
            cookies: unique.into_values().collect(),
            skipped,
        })
    }

    /// Normalized key for diffing Chrome cookies against the webview store.
    fn cookie_key(name: &str, domain: Option<&str>, path: Option<&str>) -> (String, String, String) {
        let domain = domain
            .unwrap_or("")
            .trim_start_matches('.')
            .to_ascii_lowercase();
        let path = path.filter(|p| !p.is_empty()).unwrap_or("/");
        (name.to_string(), domain, path.to_string())
    }

    /// WKWebView's NSHTTPCookie rejects malformed inputs by panicking inside
    /// wry, so drop anything that could make cookie construction return nil.
    fn is_settable(cookie: &ImportedCookie) -> bool {
        if cookie.name.is_empty()
            || cookie.domain.is_empty()
            || cookie.path.is_empty()
            || !cookie.path.starts_with('/')
        {
            return false;
        }
        let unsafe_text = |s: &str| s.chars().any(|c| c.is_control());
        if unsafe_text(&cookie.name)
            || unsafe_text(&cookie.value)
            || unsafe_text(&cookie.path)
            || unsafe_text(&cookie.domain)
        {
            return false;
        }
        !cookie
            .domain
            .chars()
            .any(|c| c.is_whitespace() || c == '/' || c == ':')
    }

    /// Push imported cookies into a webview's (shared) data store. With
    /// `overwrite == false` only missing or expired cookies are written.
    fn apply_to_label(
        app: &tauri::AppHandle,
        label: &str,
        cookies: &[ImportedCookie],
        overwrite: bool,
    ) -> Result<usize, String> {
        let wv = app
            .get_webview(label)
            .ok_or_else(|| format!("Webview '{label}' not found"))?;
        let mut existing: HashMap<(String, String, String), (String, Option<i64>)> =
            HashMap::new();
        if let Ok(stored) = wv.cookies() {
            for cookie in stored {
                existing.insert(
                    cookie_key(cookie.name(), cookie.domain(), cookie.path()),
                    (
                        cookie.value().to_string(),
                        cookie.expires_datetime().map(|dt| dt.unix_timestamp()),
                    ),
                );
            }
        }

        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        let mut applied = 0usize;
        for cookie in cookies {
            if cookie.expires.is_some_and(|exp| exp <= now) || !is_settable(cookie) {
                continue;
            }
            let key = cookie_key(&cookie.name, Some(&cookie.domain), Some(&cookie.path));
            if let Some((value, expires)) = existing.get(&key) {
                if !overwrite {
                    let expired = expires.is_some_and(|exp| exp <= now);
                    if !expired && !value.is_empty() {
                        continue;
                    }
                } else if value == &cookie.value && *expires == cookie.expires {
                    continue;
                }
            }
            let mut builder = tauri::webview::Cookie::build((
                cookie.name.clone(),
                cookie.value.clone(),
            ))
            .domain(cookie.domain.clone())
            .path(cookie.path.clone())
            .secure(cookie.secure)
            .http_only(cookie.http_only);
            if let Some(exp) = cookie.expires {
                if let Ok(dt) = time::OffsetDateTime::from_unix_timestamp(exp) {
                    builder = builder.expires(dt);
                }
            }
            if wv.set_cookie(builder.build()).is_ok() {
                applied += 1;
            }
        }
        Ok(applied)
    }

    pub(super) async fn sync_now(
        app: tauri::AppHandle,
        label: String,
    ) -> Result<ChromeCookieSyncResult, String> {
        let imported = tauri::async_runtime::spawn_blocking(|| import_chrome_cookies(true))
            .await
            .map_err(|e| format!("Chrome cookie import task failed: {e}"))??;
        let applied = apply_to_label(&app, &label, &imported.cookies, true)?;
        Ok(ChromeCookieSyncResult {
            imported: imported.cookies.len(),
            applied,
            skipped: imported.skipped,
        })
    }
}

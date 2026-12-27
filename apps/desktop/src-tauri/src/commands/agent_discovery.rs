use super::chrome_bookmarks::require_app_view;
use serde::Serialize;
use std::{
    collections::HashSet,
    env,
    ffi::{OsStr, OsString},
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProbe {
    path: String,
    version: Option<String>,
    api_key: bool,
}

fn executable(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn push_dir(out: &mut Vec<PathBuf>, seen: &mut HashSet<PathBuf>, dir: PathBuf) {
    if dir.is_absolute() && seen.insert(dir.clone()) {
        out.push(dir);
    }
}

fn version_rank(text: &str) -> Vec<u64> {
    text.trim_start_matches('v')
        .split(['.', '-', '+'])
        .map(|part| part.parse::<u64>().unwrap_or(0))
        .collect()
}

fn version_dirs(root: &Path, nested: bool) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort_by(|a, b| {
        let an = a.file_name().and_then(|s| s.to_str()).unwrap_or("");
        let bn = b.file_name().and_then(|s| s.to_str()).unwrap_or("");
        version_rank(bn).cmp(&version_rank(an))
    });
    dirs.into_iter()
        .map(|dir| if nested { dir.join("installation/bin") } else { dir.join("bin") })
        .collect()
}

pub(super) fn candidate_dirs(
    home: Option<&Path>,
    login: Option<&OsStr>,
    process: Option<&OsStr>,
) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for source in [login, process] {
        if let Some(value) = source {
            for dir in env::split_paths(value) {
                push_dir(&mut out, &mut seen, dir);
            }
        }
    }
    if let Some(home) = home {
        for sub in [
            ".local/bin",
            ".npm-global/bin",
            ".bun/bin",
            ".opencode/bin",
            ".antigravity/bin",
            ".cargo/bin",
            ".grok/bin",
            ".minimax-code/bin",
            ".vite-plus/bin",
            ".volta/bin",
            ".asdf/shims",
            ".local/share/mise/shims",
            ".pi/agent/bin",
            ".nix-profile/bin",
            "Library/pnpm",
            ".local/share/pnpm",
            ".yarn/bin",
            "AppData/Roaming/npm",
        ] {
            push_dir(&mut out, &mut seen, home.join(sub));
        }
        for dir in version_dirs(&home.join(".nvm/versions/node"), false)
            .into_iter()
            .chain(version_dirs(&home.join(".local/share/fnm/node-versions"), true))
        {
            push_dir(&mut out, &mut seen, dir);
        }
    }
    #[cfg(unix)]
    for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin", "/bin"] {
        push_dir(&mut out, &mut seen, PathBuf::from(dir));
    }
    out
}

fn fallback_candidates(name: &str, home: Option<&Path>) -> Vec<PathBuf> {
    if name.is_empty() || name.contains(['/', '\\']) {
        return Vec::new();
    }
    let mut out = Vec::new();
    if let Some(home) = home {
        out.push(
            home.join(".mirasim/agents")
                .join(name)
                .join("current/bin")
                .join(name),
        );
        if name == "claude" {
            out.push(home.join(".claude/local/claude"));
        }
    }
    if name == "codex" {
        out.push(PathBuf::from(
            "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
        ));
    }
    out
}

fn find_in_dirs(dirs: &[PathBuf], name: &str) -> Option<PathBuf> {
    for dir in dirs {
        let file = dir.join(name);
        if executable(&file) {
            return Some(file);
        }
        #[cfg(windows)]
        for ext in ["exe", "cmd", "bat", "com"] {
            let file = file.with_extension(ext);
            if executable(&file) {
                return Some(file);
            }
        }
    }
    None
}

fn resolve_in(name: &str, home: Option<&Path>, dirs: &[PathBuf]) -> Option<PathBuf> {
    let path = Path::new(name);
    if path.is_absolute() {
        return executable(path).then(|| path.to_owned());
    }
    if let Some(tail) = name.strip_prefix("~/") {
        let file = home?.join(tail);
        return executable(&file).then_some(file);
    }
    if name.is_empty() || name.contains(['/', '\\']) {
        return None;
    }
    find_in_dirs(dirs, name).or_else(|| {
        fallback_candidates(name, home)
            .into_iter()
            .find(|p| executable(p))
    })
}

pub(super) fn resolve(name: &str) -> Option<PathBuf> {
    let home = dirs::home_dir();
    let login = crate::extension_exec::login_path().cloned();
    let process = env::var_os("PATH");
    let dirs = candidate_dirs(home.as_deref(), login.as_deref(), process.as_deref());
    resolve_in(name, home.as_deref(), &dirs)
}

pub(crate) fn enriched_path(dir: Option<&Path>) -> OsString {
    let home = dirs::home_dir();
    let login = crate::extension_exec::login_path().cloned();
    let process = env::var_os("PATH");
    let mut dirs = Vec::new();
    let mut seen = HashSet::new();
    if let Some(dir) = dir {
        push_dir(&mut dirs, &mut seen, dir.to_owned());
    }
    for path in candidate_dirs(home.as_deref(), login.as_deref(), process.as_deref()) {
        push_dir(&mut dirs, &mut seen, path);
    }
    env::join_paths(dirs).unwrap_or_default()
}

// No shell interpolation. Never send banners, login output or environment values to the webview.
fn version(path: &Path) -> Option<String> {
    let mut cmd = Command::new(path);
    cmd.env("PATH", enriched_path(path.parent()));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .arg("--version")
        .current_dir(dirs::home_dir()?)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    // Drain stdout concurrently so large banners never fill the pipe buffer.
    std::thread::scope(|scope| {
        let reader = scope.spawn(move || {
            let mut buf = Vec::new();
            let mut chunk = [0u8; 8192];
            loop {
                match stdout.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if buf.len() < 1_048_576 {
                            let keep = (1_048_576 - buf.len()).min(n);
                            buf.extend_from_slice(&chunk[..keep]);
                        }
                    }
                }
            }
            buf
        });
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break,
                Ok(Some(_)) => return None,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(30))
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
            }
        }
        let text = reader.join().unwrap_or_default();
        extract_version(&String::from_utf8_lossy(&text))
    })
}

fn extract_version(text: &str) -> Option<String> {
    text.split_whitespace()
        .map(|s| s.trim_start_matches('v'))
        .find(|s| {
            s.len() <= 48
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b".-+".contains(&c))
                && s.split('.')
                    .take(2)
                    .filter(|n| n.parse::<u32>().is_ok())
                    .count()
                    == 2
        })
        .map(str::to_owned)
}

#[tauri::command]
pub async fn inspect_agent(
    webview: tauri::Webview,
    executable: String,
    probe: bool,
) -> Result<Option<AgentProbe>, String> {
    require_app_view(&webview)?;
    tauri::async_runtime::spawn_blocking(move || {
        let file = resolve(&executable)?;
        let key = match executable.as_str() {
            "claude" => "ANTHROPIC_API_KEY",
            "codex" => "OPENAI_API_KEY",
            "dsh" => "DEEPSEEK_API_KEY",
            "kimi" => "KIMI_API_KEY",
            "mcode" => "MINIMAX_API_KEY",
            "gemini" | "agy" => "GEMINI_API_KEY",
            "grok" => "XAI_API_KEY",
            "qwen" => "DASHSCOPE_API_KEY",
            _ => "",
        };
        Some(AgentProbe {
            path: file.to_string_lossy().into_owned(),
            version: if probe { version(&file) } else { None },
            api_key: !key.is_empty() && env::var_os(key).is_some_and(|s| !s.is_empty()),
        })
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_executables_without_running_commands() {
        let path = env::current_exe().unwrap();
        assert_eq!(resolve(path.to_str().unwrap()), Some(path));
        assert_eq!(resolve("./relative"), None);
        assert_eq!(resolve("folder/command"), None);
        assert_eq!(resolve(""), None);
    }

    #[test]
    fn searches_well_known_bins_nvm_versions_and_mirasim_mirrors() {
        let base = env::temp_dir().join(format!("folyn-agent-dirs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let home = base.join("home");
        let login = home.join(".nvm/versions/node/v20.1.0/bin");
        for dir in [
            home.join(".local/bin"),
            home.join(".minimax-code/bin"),
            login.clone(),
            home.join(".nvm/versions/node/v22.4.0/bin"),
            home.join(".nvm/versions/node/v18.20.0/bin"),
        ] {
            fs::create_dir_all(&dir).unwrap();
        }
        let dirs = candidate_dirs(
            Some(&home),
            Some(&env::join_paths([login.clone()]).unwrap()),
            None,
        );
        assert_eq!(dirs[0], login);
        let pos = |name: &str| dirs.iter().position(|p| p.ends_with(name)).unwrap();
        assert!(pos("v20.1.0/bin") < pos(".local/bin"));
        assert!(pos(".local/bin") < pos("v22.4.0/bin"));
        assert!(pos(".minimax-code/bin") < pos("v22.4.0/bin"));
        assert!(pos("v22.4.0/bin") < pos("v18.20.0/bin"));

        let mirror = home.join(".mirasim/agents/codex/current/bin/codex");
        fs::create_dir_all(mirror.parent().unwrap()).unwrap();
        fs::write(&mirror, "#!/bin/sh\necho 1.0.0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&mirror, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(resolve_in("codex", Some(&home), &dirs), Some(mirror));

        let local_pi = home.join(".local/bin/pi");
        fs::write(&local_pi, "#!/bin/sh\necho 1.11.0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&local_pi, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(resolve_in("pi", Some(&home), &dirs), Some(local_pi));
        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn version_probe_reads_large_output_and_finds_node() {
        use std::os::unix::fs::PermissionsExt;
        let base = env::temp_dir().join(format!("folyn-agent-ver-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let tool = base.join("demo");
        fs::write(&tool, "#!/bin/sh\ni=0; while [ $i -lt 2500 ]; do printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'; i=$((i+1)); done\nprintf '\\ndemo-cli v3.4.5\\n'\n").unwrap();
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(version(&tool).as_deref(), Some("3.4.5"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn returns_only_a_version_from_the_banner() {
        assert_eq!(
            extract_version("codex-cli 0.180.0\n").as_deref(),
            Some("0.180.0")
        );
        assert_eq!(
            extract_version("DSH v0.3.0-rc.4 (arm64)").as_deref(),
            Some("0.3.0-rc.4")
        );
        assert_eq!(extract_version("no version here"), None);
    }
}


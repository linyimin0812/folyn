//! Structured agents use private stdio pipes. Interactive terminals stay in the PTY service.
use super::{agent_discovery::resolve, chrome_bookmarks::require_app_view};
use shared_child::SharedChild;
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    process::{ChildStdin, Command, Stdio},
    sync::{Arc, LazyLock, Mutex},
    thread,
    time::Duration,
};
use tauri::ipc::Channel;

type Output = Channel<(String, String)>;
type Key = (String, String); // workspace webview, Folyn conversation
struct Session {
    child: Arc<SharedChild>,
    stdin: Arc<Mutex<ChildStdin>>,
    epoch: u64,
}
// Reserve before dispatching blocking work. A cancelled launch must never
// overwrite a newer conversation process or survive a window reload.
enum Slot {
    Opening(Arc<()>),
    Running(Session),
}

impl Slot {
    fn running(&self) -> Option<&Session> {
        match self {
            Self::Running(session) => Some(session),
            Self::Opening(_) => None,
        }
    }

    fn stop(&self) {
        if let Some(session) = self.running() {
            let _ = session.child.kill();
        }
    }
}
static SESSIONS: LazyLock<Mutex<HashMap<Key, Slot>>> = LazyLock::new(Default::default);
const IDLE: Duration = Duration::from_secs(15 * 60);

fn key(view: &tauri::Webview, id: String) -> Result<Key, String> {
    require_app_view(view)?;
    if id.is_empty() {
        return Err("Missing agent session".into());
    }
    Ok((view.label().to_owned(), id))
}

// Split only on LF. NDJSON strings may contain U+2028, and a process
// can close after the last record without a final newline.
fn read_lines(pipe: impl Read, mut emit: impl FnMut(String) -> bool) -> std::io::Result<()> {
    let mut reader = BufReader::new(pipe);
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        if reader.read_until(b'\n', &mut bytes)? == 0 {
            return Ok(());
        }
        if !emit(String::from_utf8_lossy(&bytes).into_owned()) {
            return Err(std::io::ErrorKind::BrokenPipe.into());
        }
    }
}

fn pump(pipe: impl Read, stream: &str, output: Output, child: Arc<SharedChild>) {
    if read_lines(pipe, |line| output.send((stream.to_owned(), line)).is_ok()).is_err() {
        let _ = child.kill();
    }
}

fn launch(
    executable: &str,
    args: Vec<String>,
    cwd: &str,
    browser_token: Option<String>,
    collab_token: Option<String>,
) -> Result<(Session, impl Read, impl Read), String> {
    let file = resolve(executable).ok_or("Agent executable not found")?;
    let mut command = Command::new(&file);
    command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env_remove("FOLYN_BROWSER_TOKEN")
        .env_remove("FOLYN_COLLAB_TOKEN");
    if !cwd.is_empty() {
        command.current_dir(cwd);
    } else {
        command.current_dir(dirs::home_dir().ok_or("Home unavailable")?);
    }
    command.env(
        "PATH",
        super::agent_discovery::enriched_path(file.parent()),
    );
    if let Some(token) = browser_token {
        command.env("FOLYN_BROWSER_TOKEN", token);
    }
    if let Some(token) = collab_token {
        command.env("FOLYN_COLLAB_TOKEN", token);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let child = Arc::new(SharedChild::spawn(&mut command).map_err(|e| e.to_string())?);
    let (Some(stdin), Some(stdout), Some(stderr)) =
        (child.take_stdin(), child.take_stdout(), child.take_stderr())
    else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Agent stdio unavailable".to_string());
    };
    let session = Session {
        child: child.clone(),
        stdin: Arc::new(Mutex::new(stdin)),
        epoch: 0,
    };
    Ok((session, stdout, stderr))
}

#[tauri::command]
pub async fn agent_open(
    webview: tauri::Webview,
    id: String,
    executable: String,
    args: Vec<String>,
    cwd: String,
    browser_token: Option<String>,
    collab_token: Option<String>,
    output: Output,
) -> Result<u32, String> {
    let key = key(&webview, id)?;
    if browser_token.is_some() && webview.label() != "main" {
        return Err("Browser access requires the main window".into());
    }
    let ticket = Arc::new(());
    let old = SESSIONS
        .lock()
        .map_err(|e| e.to_string())?
        .insert(key.clone(), Slot::Opening(ticket.clone()));
    if let Some(old) = old {
        old.stop();
    }
    tauri::async_runtime::spawn_blocking(move || {
        let launched = launch(&executable, args, &cwd, browser_token, collab_token);
        let mut sessions = SESSIONS.lock().unwrap_or_else(|e|e.into_inner());
        if !matches!(sessions.get(&key), Some(Slot::Opening(active)) if Arc::ptr_eq(&ticket, active)) {
            drop(sessions);
            if let Ok((session, _, _)) = launched {
                let _ = session.child.kill();
                let _ = session.child.wait();
            }
            return Err("Agent launch cancelled".to_string());
        }
        sessions.remove(&key);
        let (session, stdout, stderr) = launched?;
        let child = session.child.clone();
        let pid = child.id();
        sessions.insert(key.clone(), Slot::Running(session));
        drop(sessions);
        let err = {
            let child = child.clone();
            let output = output.clone();
            thread::spawn(move || pump(stderr, "stderr", output, child))
        };
        thread::spawn(move || {
            pump(stdout, "stdout", output.clone(), child.clone());
            let status = child.wait();
            let _ = err.join();
            let mut sessions = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
            if sessions
                .get(&key).and_then(Slot::running)
                .is_some_and(|s| Arc::ptr_eq(&s.child, &child))
            {
                sessions.remove(&key);
            }
            drop(sessions);
            let reason = match status {
                Ok(s) => s.to_string(),
                Err(e) => e.to_string(),
            };
            let _ = output.send(("exit".into(), reason));
        });
        Ok(pid)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn agent_write(
    webview: tauri::Webview,
    id: String,
    pid: u32,
    data: String,
) -> Result<(), String> {
    let key = key(&webview, id)?;
    let input = {
        let mut sessions = SESSIONS.lock().map_err(|e| e.to_string())?;
        let session = sessions
            .get_mut(&key)
            .and_then(|s| match s {
                Slot::Running(s) => Some(s),
                _ => None,
            })
            .filter(|s| s.child.id() == pid)
            .ok_or("Agent closed")?;
        session.epoch += 1;
        session.stdin.clone()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut input = input.lock().map_err(|e| e.to_string())?;
        input.write_all(data.as_bytes()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn agent_close(webview: tauri::Webview, id: String, pid: u32) -> Result<(), String> {
    let key = key(&webview, id)?;
    let mut sessions = SESSIONS.lock().map_err(|e| e.to_string())?;
    if let Some(s) = sessions
        .get(&key)
        .and_then(Slot::running)
        .filter(|s| s.child.id() == pid)
    {
        s.child.kill().map_err(|e| e.to_string())?;
        sessions.remove(&key);
    }
    Ok(())
}

#[tauri::command]
pub async fn agent_idle(webview: tauri::Webview, id: String, pid: u32) -> Result<(), String> {
    let key = key(&webview, id)?;
    let sessions = SESSIONS.lock().map_err(|e| e.to_string())?;
    if let Some(s) = sessions
        .get(&key)
        .and_then(Slot::running)
        .filter(|s| s.child.id() == pid)
    {
        let child = Arc::downgrade(&s.child);
        let epoch = s.epoch;
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(IDLE).await;
            let Some(child) = child.upgrade() else { return };
            let mut sessions = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
            if sessions
                .get(&key)
                .and_then(Slot::running)
                .is_some_and(|s| Arc::ptr_eq(&s.child, &child) && s.epoch == epoch)
            {
                sessions.remove(&key);
                let _ = child.kill();
            }
        });
    }
    Ok(())
}

pub fn close_agent_sessions(owner: Option<&str>) {
    SESSIONS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .retain(|(label, _), session| {
            if owner.is_some_and(|owner| owner != label) {
                return true;
            }
            session.stop();
            false
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_partial_unicode_and_unterminated_records() {
        let data = "第一\u{2028}条\nsecond";
        let mut lines = Vec::new();
        let chunks = BufReader::with_capacity(1, data.as_bytes());
        read_lines(chunks, |line| {
            lines.push(line);
            true
        })
        .unwrap();
        assert_eq!(lines, ["第一\u{2028}条\n", "second"]);
        assert!(read_lines(data.as_bytes(), |_| false).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn round_trips_two_prompts_and_reaps_the_child() {
        let (session, stdout, _) = launch("/bin/cat", vec![], "", None, None).unwrap();
        let child = session.child.clone();
        for text in ["hello $HOME\n", "你好\n"] {
            session
                .stdin
                .lock()
                .unwrap()
                .write_all(text.as_bytes())
                .unwrap();
        }
        drop(session);
        let mut lines = Vec::new();
        read_lines(stdout, |line| {
            lines.push(line);
            true
        })
        .unwrap();
        assert_eq!(lines, ["hello $HOME\n", "你好\n"]);
        assert!(child.wait().unwrap().success());
    }

    #[cfg(unix)]
    #[test]
    fn launch_never_interprets_command_arguments() {
        let literal = "a'b $(pwd) $HOME";
        let (session, stdout, _) = launch("/bin/echo", vec![literal.into()], "", None, None).unwrap();
        read_lines(stdout, |line| {
            assert_eq!(line.trim_end(), literal);
            true
        })
        .unwrap();
        assert!(session.child.wait().unwrap().success());
    }
}

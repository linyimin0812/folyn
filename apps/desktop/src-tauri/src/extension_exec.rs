//! `process:exec` on behalf of trusted extensions (`api.process.exec`).
//!
//! The one way an extension runs a local program. Which programs is the
//! extension's own declaration — `permissions.exec.programs` in its manifest,
//! shown in the consent dialog — not a list kept in the host. The JS side
//! fast-fails on an undeclared program; this re-checks the on-disk manifest.
//!
//! Cancellation: the tool-window job path passes an `exec_id` (the RPC
//! layer's jobId); the child is registered in a global registry under it and
//! `extension_exec_kill` delivers SIGKILL (owner must match). The main-module
//! path passes no exec_id — behavior identical to before: no registry entry,
//! nothing to kill.

use std::collections::HashMap;
use std::ffi::OsString;
use std::fs;
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread;
use std::time::Duration;

use serde::Serialize;

use crate::errors::AppError;
use crate::extension_commands::{extensions_dir, is_valid_extension_id};
use crate::extension_security::check_exec_program;

/// Poll cadence between `try_wait` calls. The child lock is held only for the
/// (non-blocking) `try_wait` itself, never across this sleep — that is the
/// whole point of the poll loop: `extension_exec_kill` must be able to take
/// the lock and deliver the signal while the run is waiting. A blocking
/// `Child::wait` would hold the child by value and make it un-killable from
/// another thread.
const WAIT_POLL_INTERVAL: Duration = Duration::from_millis(30);

/// Result of `extension_exec` — stdout + stderr + exit code; the extension
/// decides what a non-zero exit means (git returns 128 on a bad repo, etc.).
/// A cancelled run reports `exit_code: null` + `killed: true` instead.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExecOutput {
    pub stdout: String,
    pub stderr: String,
    /// None when the process died to a signal (a kill has no exit code).
    pub exit_code: Option<i32>,
    /// Some(true) when this exec was cancelled via `extension_exec_kill`;
    /// omitted otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub killed: Option<bool>,
}

/// A live exec registered for cancellation. The `exited`/`killed` flags are
/// the coordination channel between the run loop and kill: `exited` lets kill
/// answer `Ok(false)` for an already-finished child without touching it (and
/// without reaping it — reaping from kill would race the run loop's own
/// wait), `killed` tells the run loop to report the cancellation.
struct ExecHandle {
    owner: String,
    child: Arc<Mutex<Child>>,
    exited: Arc<AtomicBool>,
    killed: Arc<AtomicBool>,
}

/// exec_id → live exec. Entries are inserted right after spawn and removed on
/// every exit path of the run loop, so the map only ever holds running
/// children (plus a bounded window between exit and removal).
fn registry() -> &'static Mutex<HashMap<String, ExecHandle>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, ExecHandle>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock_registry() -> MutexGuard<'static, HashMap<String, ExecHandle>> {
    registry().lock().unwrap_or_else(|e| e.into_inner())
}

fn lock_child(child: &Arc<Mutex<Child>>) -> MutexGuard<'_, Child> {
    child.lock().unwrap_or_else(|e| e.into_inner())
}

/// Run a declared program with separated args (no shell → no injection) and
/// wait for it to exit. Async + spawn_blocking: the child can run for a while,
/// and a blocking wait must not sit on the main thread.
#[tauri::command]
pub async fn extension_exec(
    app: tauri::AppHandle,
    extension_id: String,
    program: String,
    args: Vec<String>,
    cwd: Option<String>,
    exec_id: Option<String>,
) -> Result<ExecOutput, AppError> {
    // A bare id segment, so the manifest read below cannot leave the
    // extensions dir and borrow another extension's declaration.
    if !is_valid_extension_id(&extension_id) {
        return Err(format!("process:exec denied: invalid extension id: {extension_id}").into());
    }
    if let Some(id) = exec_id.as_deref() {
        if !is_valid_exec_id(id) {
            return Err(format!("process:exec denied: invalid exec id: {id}").into());
        }
    }
    let manifest_path = extensions_dir(&app)?
        .join(&extension_id)
        .join("manifest.json");
    let manifest_str = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("failed to read manifest for {extension_id}: {e}"))?;
    let manifest: serde_json::Value =
        serde_json::from_str(&manifest_str).map_err(|e| e.to_string())?;
    check_exec_program(&manifest, &program)?;

    let owner = extension_id;
    tauri::async_runtime::spawn_blocking(move || {
        run(&program, &args, cwd.as_deref(), exec_id.as_deref(), &owner)
    })
    .await
    .map_err(|e| AppError::Internal {
        detail: format!("exec task join failed: {e}"),
    })?
}

/// Cancel a running `extension_exec` job. Only the extension that started the
/// exec may kill it (owner match); unknown or already-finished exec ids are
/// `Ok(false)` — idempotent, not an error (the caller may have lost the final
/// poll, exactly like exec-poll's unknown-job semantics).
#[tauri::command]
pub async fn extension_exec_kill(
    extension_id: String,
    exec_id: String,
) -> Result<bool, AppError> {
    if !is_valid_extension_id(&extension_id) {
        return Err(format!("process:exec-cancel denied: invalid extension id: {extension_id}").into());
    }
    if !is_valid_exec_id(&exec_id) {
        return Err(format!("process:exec-cancel denied: invalid exec id: {exec_id}").into());
    }
    kill_exec(&extension_id, &exec_id).map_err(AppError::from)
}

/// exec ids are the RPC layer's job ids (host-generated UUIDs). Same shape
/// gate as extension_web_render's job ids: length-bounded, no spaces — the
/// id is only a map key, but keeping it boring removes any doubt about what
/// can end up in error messages.
fn is_valid_exec_id(id: &str) -> bool {
    (8..=128).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Kill core, shared by the command and tests. Registry → owner check →
/// exited check → brief child lock → SIGKILL.
fn kill_exec(caller: &str, exec_id: &str) -> Result<bool, String> {
    let guard = lock_registry();
    let handle = match guard.get(exec_id) {
        Some(h) => h,
        // Unknown (never existed, or finished and was unregistered).
        None => return Ok(false),
    };
    if handle.owner != caller {
        return Err(format!(
            "process:exec-cancel denied: exec {exec_id} was not started by {caller}"
        ));
    }
    // Finished but not yet unregistered (the run loop removes it right after
    // reaping) — nothing to kill.
    if handle.exited.load(Ordering::Acquire) {
        return Ok(false);
    }
    // Brief lock: the run loop only ever holds it for a non-blocking
    // try_wait, so this cannot contend with the wait itself.
    let mut child = lock_child(&handle.child);
    child
        .kill()
        .map_err(|e| format!("failed to cancel exec {exec_id}: {e}"))?;
    drop(child);
    handle.killed.store(true, Ordering::Release);
    Ok(true)
}

/// A GUI app inherits launchd's minimal PATH (`/usr/bin:/bin:/usr/sbin:/sbin`),
/// which lacks Homebrew, nvm and other tool directories. Extensions declare
/// programs by bare name and the allowlist is exact-match, so a tool only
/// exists for them through PATH. Ask the user's login shell once for the PATH
/// they see in a terminal, and start children with it.
pub(crate) fn login_path() -> Option<&'static OsString> {
    static CACHE: OnceLock<Option<OsString>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            #[cfg(unix)]
            {
                let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
                let output = Command::new(&shell)
                    .args(["-lic", "env"])
                    .stdin(Stdio::null())
                    .stderr(Stdio::null())
                    .output()
                    .ok()?;
                // `env` is a program every shell exposes, so this also works
                // where `$PATH` is a list (fish). Login and interactive rc
                // files may print over the value; take the last PATH= line.
                let text = String::from_utf8_lossy(&output.stdout);
                let value = text
                    .lines()
                    .rev()
                    .map(str::trim)
                    .find_map(|line| line.strip_prefix("PATH="))?;
                if value.contains('/') {
                    Some(OsString::from(value))
                } else {
                    None
                }
            }
            #[cfg(not(unix))]
            {
                None
            }
        })
        .as_ref()
}

fn run(
    program: &str,
    args: &[String],
    cwd: Option<&str>,
    exec_id: Option<&str>,
    owner: &str,
) -> Result<ExecOutput, AppError> {
    let mut command = Command::new(program);
    command.args(args);
    if let Some(path) = login_path() {
        command.env("PATH", path);
    }
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|e| format!("process:exec failed to run {program}: {e}"))?;

    // Drain pipes on their own threads so the child never blocks on a full
    // pipe buffer while we poll (64 KB fills fast on chatty stderr).
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_thread = thread::spawn(move || drain_pipe(stdout_pipe));
    let stderr_thread = thread::spawn(move || drain_pipe(stderr_pipe));

    let child = Arc::new(Mutex::new(child));
    let exited = Arc::new(AtomicBool::new(false));
    let killed = Arc::new(AtomicBool::new(false));
    // Register for cancellation only when the caller passed an exec_id (the
    // tool-window job path). No exec_id = main-module api.process.exec — no
    // registry entry, nothing to kill, behavior identical to the old
    // Command::output().
    if let Some(id) = exec_id {
        lock_registry().insert(
            id.to_string(),
            ExecHandle {
                owner: owner.to_string(),
                child: Arc::clone(&child),
                exited: Arc::clone(&exited),
                killed: Arc::clone(&killed),
            },
        );
    }

    let poll = poll_to_exit(&child, program);
    // Unregister on every exit path after registration (poll error included)
    // — otherwise a failed wait would leak a dead entry that kill() then
    // targets.
    exited.store(true, Ordering::Release);
    if let Some(id) = exec_id {
        lock_registry().remove(id);
    }
    let status = poll?;

    let stdout = stdout_thread.join().unwrap_or_default();
    let stderr = stderr_thread.join().unwrap_or_default();
    // killed is only reported when the child actually died to a signal: a
    // kill racing the child's own exit lands on an already-exited (zombie)
    // process and cannot change its real exit status.
    let was_killed = killed.load(Ordering::Acquire) && status.code().is_none();
    // The kill-capable path (tool window, exec_id present) reports signal
    // death as exit_code: null — the tool UI separates "cancelled"
    // (killed: true) from "died to a signal" (killed absent, exit_code null).
    // The main-module path (no exec_id = api.process.exec) keeps the legacy
    // Command::output() contract: signal death is -1, never null (SDK
    // ExtensionExecResult.exitCode is `number`).
    let exit_code = if exec_id.is_some() {
        status.code()
    } else {
        Some(status.code().unwrap_or(-1))
    };
    Ok(ExecOutput {
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
        exit_code,
        killed: if was_killed { Some(true) } else { None },
    })
}

/// Poll loop — the lock is held only for the (non-blocking) try_wait call,
/// never across the sleep (see WAIT_POLL_INTERVAL).
fn poll_to_exit(
    child: &Arc<Mutex<Child>>,
    program: &str,
) -> Result<std::process::ExitStatus, AppError> {
    loop {
        let status = {
            let mut guard = lock_child(child);
            match guard.try_wait() {
                Ok(Some(status)) => Some(status),
                Ok(None) => None,
                Err(e) => {
                    return Err(format!("process:exec wait failed for {program}: {e}").into())
                }
            }
        };
        if let Some(status) = status {
            return Ok(status);
        }
        thread::sleep(WAIT_POLL_INTERVAL);
    }
}

/// Read a taken stdout/stderr pipe to EOF. Errors (other end closed early,
/// EPIPE) keep what was collected — partial output beats none on a kill.
fn drain_pipe<R: Read>(mut pipe: Option<R>) -> Vec<u8> {
    let mut buf = Vec::new();
    if let Some(p) = pipe.as_mut() {
        let mut chunk = [0u8; 8192];
        loop {
            match p.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
                Err(_) => break,
            }
        }
    }
    buf
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn run_captures_output_and_exit_code() {
        let out = run(
            "sh",
            &[
                "-c".to_string(),
                "echo out; echo err >&2; exit 3".to_string(),
            ],
            None,
            None,
            "",
        )
        .unwrap();
        assert_eq!(out.stdout, "out\n");
        assert_eq!(out.stderr, "err\n");
        assert_eq!(out.exit_code, Some(3));
        assert!(out.killed.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn run_honors_cwd() {
        let dir = std::env::temp_dir();
        let out = run("pwd", &[], dir.to_str(), None, "").unwrap();
        let reported = fs::canonicalize(out.stdout.trim()).unwrap();
        assert_eq!(reported, fs::canonicalize(&dir).unwrap());
    }

    #[test]
    fn run_reports_a_missing_program() {
        assert!(run("folyn-no-such-program", &[], None, None, "").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn run_without_exec_id_behaves_like_plain_output() {
        // No exec_id = the main-module path: no registry entry, nothing to
        // kill — behavior identical to the old Command::output(). (The map
        // itself can't be asserted empty here: it's global and the parallel
        // kill tests hold entries.)
        let out = run(
            "sh",
            &["-c".to_string(), "echo hi; exit 0".to_string()],
            None,
            None,
            "",
        )
        .unwrap();
        assert_eq!(out.stdout, "hi\n");
        assert_eq!(out.exit_code, Some(0));
        assert!(out.killed.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn signal_death_keeps_the_legacy_exit_code_on_the_main_module_path() {
        // Signal death without exec_id = api.process.exec: the legacy
        // Command::output() contract maps it to -1 (SDK exitCode: `number`,
        // never null). With exec_id (tool window), the same death reports
        // exit_code: null and no killed flag — the UI shows "被信号终止".
        let out = run(
            "sh",
            &["-c".to_string(), "kill -SEGV $$".to_string()],
            None,
            None,
            "",
        )
        .unwrap();
        assert_eq!(out.exit_code, Some(-1));
        assert!(out.killed.is_none());

        let exec_id = format!("signal-death-{}", std::process::id());
        let out2 = run(
            "sh",
            &["-c".to_string(), "kill -SEGV $$".to_string()],
            None,
            Some(&exec_id),
            "",
        )
        .unwrap();
        assert_eq!(out2.exit_code, None);
        assert!(out2.killed.is_none());
        assert!(!lock_registry().contains_key(&exec_id));
    }

    #[cfg(unix)]
    #[test]
    fn kill_cancels_a_running_exec() {
        // Unique id: the registry is global and tests run in parallel.
        let exec_id = format!("kill-test-{}", std::process::id());
        let owner = "owner-a";
        let id = exec_id.clone();
        let run_thread = std::thread::spawn(move || {
            run(
                "sh",
                &["-c".to_string(), "sleep 30".to_string()],
                None,
                Some(&id),
                owner,
            )
        });
        // Wait until the child is registered, then kill it.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let mut cancelled = false;
        while std::time::Instant::now() < deadline {
            if lock_registry().contains_key(&exec_id) {
                cancelled = kill_exec(owner, &exec_id).unwrap();
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        assert!(cancelled, "kill should land on the registered exec");
        let out = run_thread.join().unwrap().unwrap();
        assert_eq!(out.exit_code, None, "killed child has no exit code");
        assert_eq!(out.killed, Some(true));
        assert!(!lock_registry().contains_key(&exec_id), "entry unregistered after exit");
    }

    #[cfg(unix)]
    #[test]
    fn kill_rejects_a_foreign_owner_and_unknown_ids() {
        let exec_id = format!("owner-test-{}", std::process::id());
        let owner = "owner-b";
        let id = exec_id.clone();
        let run_thread = std::thread::spawn(move || {
            run(
                "sh",
                &["-c".to_string(), "sleep 30".to_string()],
                None,
                Some(&id),
                owner,
            )
        });
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            if lock_registry().contains_key(&exec_id) {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        // Wrong owner → error, child untouched.
        assert!(kill_exec("owner-c", &exec_id).is_err());
        assert!(lock_registry().contains_key(&exec_id));
        // Unknown id → idempotent Ok(false).
        assert_eq!(kill_exec(owner, "no-such-exec-id-000"), Ok(false));
        // Right owner → kill, then idempotency for the finished exec.
        assert!(kill_exec(owner, &exec_id).unwrap());
        let out = run_thread.join().unwrap().unwrap();
        assert_eq!(out.killed, Some(true));
        assert_eq!(kill_exec(owner, &exec_id), Ok(false));
    }
}

# Extension process: exec + tool-window job/poll

## Scope / trigger
Any extension needs to run a local program (trusted tier only), either from a main module (`api.process.exec`) or from a tool-window iframe (fetch-RPC `process:exec` / `process:exec-poll` / `process:exec-cancel`). Contracts are SDK-only (`packages/extension-sdk/src/extension.ts`, `ProcessApi` / `ExtensionExecResult`); implementation is desktop (`processCapability.ts`, `rpcBridge.ts`) over the Rust `extension_exec` command.

## Signatures
`api.process.exec(program, args?, { cwd? }) → { stdout, stderr, exitCode }` — one-shot, no streaming (cancel exists only on the tool-window job path), UTF-8 lossy.
RPC `process:exec { program, args?, cwd? } → { jobId }` — returns immediately.
RPC `process:exec-poll { jobId } → { done } | { done: true, stdout?, stderr?, exitCode?, killed?, error? }`.
RPC `process:exec-cancel { jobId } → { cancelled: boolean }` — `false` is idempotent success (job already finished / unknown / reaped).
Rust `extension_exec { extension_id, program, args, cwd?, exec_id? }` — `exec_id` optional: absent = legacy main-module path; present = the child is registered for kill.
Rust `extension_exec_kill { extension_id, exec_id } → bool` (owner mismatch → deny; unknown / finished → `false`).

## Contracts
Trusted tier only, gated by `permissions.exec.programs` with exact match (no path resolution, no wildcards): JS fast-fail in `processCapability.ts` (main modules) and `rpcBridge.ts` (tool-window RPC), then Rust re-reads the on-disk manifest in `extension_exec` / `check_exec_program` — both layers must deny. The tool-window fetch-RPC transport times out at 30 s (`extension_rpc.rs`), so any handler that can outlive it MUST use the job+poll pattern (`ai:chat`/`CHAT_JOBS` was the precedent, `EXEC_JOBS` the second user): start the work fire-and-forget, return `{ jobId }` at once, write results onto a module-level job Map; the poll that observes `done` deletes the job; a 600 s TTL reaps jobs never polled to completion; an unknown jobId returns `{ done: true }` (idempotent — a caller that lost the final poll response must not hang); cap the Map (64) evicting oldest *done* jobs only, never pending ones. Callers poll at ~300 ms with ≤3 retries on *transient* failures only — a 200-with-`{error}` body is definitive, not transient (retrying it after the job was drained reads as a silent empty success).

**Cancel.** The rpcBridge passes its own `jobId` as Rust `exec_id` — one id namespace, no mapping table. `process:exec-cancel` runs the same gate as `process:exec` (trusted + declared program + job owner) and invokes `extension_exec_kill`; killing resolves the pending invoke, so the ordinary poll loop delivers the terminal result — cancel adds no new job states. Kill = `Child::kill()` (SIGKILL / TerminateProcess). A killed tool-path result is `{ exitCode: null, killed: true }`; the main-module path (no `exec_id`) keeps the legacy contract — signal death reports `exitCode: -1`, never `null` (SDK `ExtensionExecResult.exitCode: number`).

**Rust exec registry (the lock-discipline gotcha).** `extension_exec` must not hold the child mutex while blocking in `wait()` — `extension_exec_kill` needs the same mutex, so a lock spanning the wait deadlocks cancellation into uselessness (kill would only fire after natural exit). The working shape: spawn → register `Arc<Mutex<Child>>` keyed by `exec_id` (+ owner `extension_id`) in a global `OnceLock<Mutex<HashMap>>` (precedent: `extension_web_render`) → drain stdout/stderr on two reader threads → poll `try_wait()` in a loop where the mutex guard is dropped before each `thread::sleep` (20–50 ms) → unregister after wait returns (also on error paths, before returning). A kill arriving between process exit and unregister is covered by an `exited` flag → `Ok(false)`, idempotent.

## Validation / error matrix
Sandbox tier → `process:exec denied: trusted tier only` (all three methods; poll/cancel gate on tier + non-empty `exec.programs`). Program not in `exec.programs` → `process:exec denied: program not declared: <program>`. Non-string `program` / non-`string[]` `args` / non-string `cwd` / missing `jobId` → rejects with a `requires { … }` message. Launch failure (program not found) → invoke rejects → poll returns `{ done: true, error }`. Non-zero `exitCode` is NOT an error. Cancel of an unknown / already-finished jobId → `{ cancelled: false }`, no Rust invoke for unknown ids (job Map is the source of truth). Cross-extension cancel (job owned by another extension) → denied.

## Good / base / bad cases
Good: a trusted tool window runs `curl` with a tokenizer-produced argv and polls to completion. Base: a trusted main module calls `api.process.exec('curl', […])` directly. Bad: awaiting the exec inside the RPC handler (dies at the 30 s transport timeout), granting `exec.programs: ["*"]`, or treating a poll `{error}` body as a retryable blip.

## Tests required
`apps/desktop/src/services/extension-host/rpcBridge.test.ts` (`dispatchExtensionRpc / process:exec`): job lifecycle (jobId → settle → poll result → job deleted, repeat poll idempotent), tier denial without invoke, undeclared-program denial, invoke rejection → poll error, param validation, done-job eviction at the 64 cap; cancel: happy path asserts the kill invoke receives `{extensionId, execId: jobId}`, tier / undeclared-program / cross-owner denials, `kill → false` mapping to `cancelled: false`, unknown jobId fires no invoke, killed delivery (`exitCode: null + killed: true`). Rust semantics are covered by the `extension_exec` unit tests — do not build the Tauri app to check them (incl. `kill_cancels_a_running_exec`, owner/unknown-id rejection, and the legacy-`-1` signal-death contract on the main-module path).

## Wrong vs correct
Wrong: `return await invoke('extension_exec', …)` inside an RPC case. Correct: register the job, fire the invoke with `.then/.catch/.finally`, return `{ jobId }` immediately.
Wrong: holding the `Mutex<Child>` guard across `wait()` (or across the poll sleep) so `extension_exec_kill` can never take the lock — cancellation silently degrades to "wait for natural exit". Correct: the guard scopes to the `try_wait()` call only; sleep and reader joins happen unlocked.

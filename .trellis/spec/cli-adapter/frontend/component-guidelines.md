# Adapter Implementation Guidelines

> How CLI adapters are built in this package.

---

## Overview

This is a **non-UI library package** — no React components. The guidelines below cover how to implement CLI adapters that integrate with AI CLI tools.

---

## Scope

Desktop agent definitions combine native adapters with ACP commands and user-defined terminal commands. A chat owns a structured adapter. A terminal tab owns a PTY. Each chat keeps a protocol connection across ordinary turns. Claude uses bidirectional stream JSON. Codex uses app-server threads and turns. Pi uses RPC. ZCode uses V4 conversation subscriptions. Gemini, OpenCode and both Qoder launchers use ACP.

## Signatures

- `listAdapters()` returns catalog metadata, including `id`, `executable`, optional `acpArgs` and `browser`. Use `isAdapterId(id)` to identify protocol-specific adapters. Use desktop `findAgent(id, settings)` for all launcher IDs.
- `inspect_agent({ executable, probe })` resolves an absolute executable path via the host. Missing executables return null. Resolution searches login-shell and process PATH first, then well-known user bins (`~/.local/bin`, `.bun`, `.minimax-code/bin`, Volta/asdf/mise/pnpm), all installed nvm/fnm node `bin` directories, Homebrew paths, and finally per-agent fallbacks (`~/.mirasim/agents/<name>/current/bin/<name>`, Claude native `~/.claude/local/claude`, ChatGPT.app's bundled `codex`). `agent_open` passes the same enriched `PATH` so script wrappers find `node` and sibling tools. Custom commands always use `probe: false`; built-in agents probe versions for overrides too, and version strings and API key presence stay runtime data outside persisted settings.
- `agentSettings` stores custom argv, menu visibility, thinking visibility, order, launch counts and preferred surface per agent. New launches honor that surface. A chat with an owner and messages remains a chat. Hiding an agent never changes existing conversations. Keep the default visible.
- `terminal_create({ id, shell, agentArgs, cwd, ... })` runs the specified executable with literal arguments when `agentArgs` is present, including an empty list. An absent value requests the interactive shell. Keep launch data on the terminal tab for restart. An exited agent needs a fresh ID to restart. Reattaching the same tab must never rerun installers.
- `AcpAdapter` initializes, creates or loads a session, then sends prompts via stdin. Reject Ask and browser grants for ACP. Ignore replay during load. Select only an explicit single-use permission with user confirmation. Closing the connection must settle outstanding work.
- `getAdapterForSession(sessionId, id)` and `releaseAdapter(sessionId)` own desktop instances.
- `start({ cliPath, workingDir, sessionId })` binds the Folyn owner. `send(prompt, options)` owns one turn. `cancel()` interrupts it. `stop()` disposes the process.
- Only offer Ask through `supportsAsk`. Restrict Claude tools and external servers, require the Codex read-only sandbox with approvals disabled and select ZCode plan mode. Other adapters reject Ask before launch.
- Send prompts over stdin. Agent mode uses provider permissions and only grants individual requests after confirmation. Discard approval replies after a turn or connection changes.

## Contracts

- Settings hold a default `cliAdapter` and per-ID `cliPaths`. Explicit selection or first send binds the session. Store the CLI id on assistant messages. Only resume a `cliSessionId` that belongs to the selected adapter. Direct model chat never acquires a CLI.
- Interrupt active turns at the protocol level. Dispose on handshake cancellation, interrupt timeout, context reset, deletion or vault switch. Ignore late results. Slash discovery uses a separate unspawned instance.
- Use the configured executable as one argument. Keep automatic discoveries separate from manually saved path overrides. Ignore results for superseded checks. Use `FOLYN_BROWSER_TOKEN` only in the child environment of an authorized browser turn.
- Register the channel before spawning. Emit one terminal event per turn. The provider terminal event settles a turn even while the connection remains open.
- Keep stderr separate from successful replies. Use diagnostics for unexpected process exit. Claude Code can report `[claude-code:unrecognized_model]` on a successful custom-model turn. Ignore only that diagnostic, preserving adjacent failure lines, structured errors and nonzero exits.

## Validation and errors

| Condition | Expected behavior |
| --- | --- |
| Re-detection during a path edit | Use only the result for the current executable and request |
| Unknown ID or cached session owner mismatch | Reject launch |
| Non-zero exit without a protocol error | Emit an error before completion |
| Pi rejected or handled prompt | Settle without waiting for agent_settled |
| Cancel before spawn resolves | Discard output and kill the late child |

## Cases

- Good — a Codex conversation resumes its own thread after changing the default to Claude.
- Base — the user types a command name or detects a local path and checks its version.
- Bad — assigning an unowned thread to the globally selected CLI.

## Required tests

Exercise `process.test.ts`, `acpAdapter.test.ts`, `agentUsage.test.ts`, `TerminalPanel.test.tsx`, provider fixtures, `CliSettings.test.tsx` and `AiPanel.cli.test.tsx`. Check exit races, partial data, cancellation, credential isolation and path selection.

## Common mistakes

Using the adapter ID as a binary would run `qoder-cn`. Resolve the catalog executable `qoderclicn`. For Pi, run the launcher with its bin directory first on PATH. Invoking a sibling Node binary directly breaks shell launchers.

## Stream Event Model

Adapters emit typed events consumed by the AI panel UI:

| Event Type | Description |
|-----------|-------------|
| `text` | Assistant text output |
| `thinking` | Model reasoning/thinking |
| `tool_start` | Tool invocation begins |
| `tool_end` | Tool invocation complete |
| `file_change` | Proposed file edit (with diff) |
| `session_id` | Session identifier for resume |
| `error` | Error occurred |
| `done` | Stream complete |

---

## Transport

`agent_open` takes a workspace-scoped conversation ID, executable, argv, cwd, optional browser token and output channel. Rust frames LF-delimited records and drains both pipes on exit. IPC delivery uses tuples tagged `stdout`, `stderr` or `exit`. The owning webview, conversation ID and process ID must match for writes, idle scheduling and disposal.

Only mark a connection idle if its provider session can be restored. A subsequent write invalidates the 15-minute timer. Browser turns use a fresh process and always close it at completion. A new ordinary connection resumes through the provider session ID without inheriting browser access.

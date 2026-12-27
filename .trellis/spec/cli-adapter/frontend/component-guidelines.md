# Adapter Implementation Guidelines

> How CLI adapters are built in this package.

---

## Overview

This is a **non-UI library package** — no React components. The guidelines below cover how to implement CLI adapters that integrate with AI CLI tools.

---

## Scope

Use the built-in catalog for settings, session selection, capabilities and launch. Pi uses RPC over stdin. The remaining providers launch once per turn.

## Signatures

- `listAdapters()` returns catalog metadata, including `id`, `executable`, `sidecar` and `browser`. Use `isAdapterId(id)` when reading strings from persistence.
- `buildAdapterDetectCommand(ids, platform)` and `detectedExecutables(ids, stdout, platform)` probe a group in one shell.
- `getAdapterForSession(sessionId, id)` and `releaseAdapter(sessionId)` own desktop instances.
- `start({ cliPath, workingDir })` sets configuration. `send(prompt, options)` owns one turn. `stop()` revokes the current run.

## Contracts

- Settings hold a default `cliAdapter` and per-ID `cliPaths`. Explicit selection or first send binds the session. Store the CLI id on assistant messages. Only resume a `cliSessionId` that belongs to the selected adapter. Direct model chat never acquires a CLI.
- Release the process on stop, context reset, deletion and vault switch. Ignore late results. Slash discovery uses a separate unspawned instance.
- Use the configured executable as one argument. Only built-in executable names enter discovery commands. Use `FOLYN_BROWSER_TOKEN` only in the child environment of an authorized browser turn.
- Install listeners before spawning. Frame stdout on LF and parse any remainder on exit. One-shot adapters emit one terminal event per run. Pi registers its pending turn before writing and can reuse its child after settlement.

## Validation and errors

| Condition | Expected behavior |
| --- | --- |
| Partial detection or login banner | Keep the first matching absolute path per requested executable |
| Unknown ID or cached session owner mismatch | Reject launch |
| Non-zero exit without a protocol error | Emit an error before completion |
| Pi rejected or handled prompt | Settle without waiting for agent_settled |
| Cancel before spawn resolves | Discard output and kill the late child |

## Cases

- Good — a Codex conversation resumes its own thread after changing the default to Claude.
- Base — the user types a command name or detects a local path and checks its version.
- Bad — assigning an unowned thread to the globally selected CLI.

## Required tests

Exercise `process.test.ts`, `probes.test.ts`, provider fixtures, `CliSettings.test.tsx` and `AiPanel.cli.test.tsx`. Check exit races, partial data, cancellation, credential isolation and path selection.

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

## NDJSON Parsing Pattern

CLI output is parsed line by line with a buffer for partial lines:

```ts
private lineBuffer = '';
// Append chunk, split on newlines, keep incomplete last line
this.lineBuffer += chunk;
const lines = this.lineBuffer.split('\n');
this.lineBuffer = lines.pop() || '';
for (const line of lines) {
  if (line.trim()) {
    const msg = JSON.parse(line) as ClaudeStreamMessage;
    this.processMessage(msg);
  }
}
```

---

## Common Mistakes

- Spawning processes with raw `child_process` — use Tauri shell plugin `Command` API
- Forgetting to clear buffers and maps in `stop()` — causes stale data on next `send()`
- Not handling partial NDJSON lines — always maintain a line buffer

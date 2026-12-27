# Agent management and launch

The user supplied the agents list reference and selected per-agent Chat or native CLI with custom commands.

- Replace the path-card page with an adaptive agent list, status, versions, account hints when known, default, thinking visibility, launcher menu, usage/manual ordering, re-check, setup and per-agent details. Keep the existing chat integrations and support the screenshot agents.
- Resolve installed paths in the native host, preserve explicit overrides separately from runtime data. Route the same catalog and preferences into the AI launcher. Keep existing chat session identity and guard direct model chat, browser grants and Ask mode.
- Open interactive CLIs as independent PTY tabs in the active vault. Offer user-defined commands and structured ACP over stdio. Do not execute user commands on configuration load or auto-install software.
- Verify the seams with focused tests, syntax and layout checks. No whole-project builds or real agent conversations.

## Native session runtime
- Replace per-turn command construction with a Rust-owned session process per workspace window and conversation. Support protocol interrupts separately from permanent disposal. Reclaim idle resumable sessions.
- Use Claude bidirectional stream JSON, Codex app-server, Pi RPC and ACP. Verify ZCode's own transport before choosing its implementation. Keep prompts off the command line.
- Ensure read-only Ask support is explicit, approvals are scoped to a turn, diagnostics do not appear as assistant errors, and browser credentials cannot survive the authorized turn.

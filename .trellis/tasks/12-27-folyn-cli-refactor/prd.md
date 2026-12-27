# CLI integration

The user clarified that the focus is connecting AI CLIs. Follow Orca's separation between installed agents, the default choice and a concrete session. Keep the existing AI panel and protocol set.

- Use one source for agent identity, executable names and settings. Support discovery of missing paths, explicit overrides, version probes and a separate default. Keep Qoder editions distinct.
- Share one-shot NDJSON process handling. Preserve each protocol, Pi RPC, browser opt-in and existing permission arguments. Handle fast exits, cancellation, failure and final lines exactly once.
- Keep the selected CLI, path lookup, message identity, slash discovery and resume in agreement. No CLI in direct model chat. Dispose resources when context is discarded.
- Verify with focused Vitest fixtures, no whole-project builds, no real agent conversations.
- External folyn commands, a new workspace, PTY redesign, new providers and changes to approval policies are outside scope.

# Directory Structure

> How the cli-adapter package is organized.

---

## Directory Layout

```
packages/cli-adapter/
├── index.ts              # Barrel exports — all public types and classes
├── package.json          # @folyn/cli-adapter
├── tsconfig.json
└── src/
    ├── types.ts          # CliAdapter interface, CliMessage, CliStreamEvent,
    │                     #   FileChange, ToolCallInfo, CliAdapterConfig, etc.
    ├── baseAdapter.ts    # BaseCliAdapter abstract class (event handler management)
    ├── catalog.ts        # Adapter IDs, executables, sidecars, capabilities and settings
    ├── registry.ts       # Factories keyed by AdapterId
    ├── shell.ts          # Shell quoting and newline framing
    ├── probes.ts         # Executable discovery and version checks
    ├── oneShotAdapter.ts # Process lifecycle for one-shot CLIs
    └── *Adapter.ts       # Provider-specific arguments, protocol and discovery
```

## Adding an adapter

1. Add an entry in `catalog.ts` and a matching factory in `registry.ts`. Keep both Qoder editions distinct.
2. Extend `OneShotAdapter` for an NDJSON process or `BaseCliAdapter` for a different transport. Keep shared interfaces in `types.ts` and exports in `index.ts`.
3. Check the desktop shell capability, icon map and localized settings descriptions. Verify program lookup, arguments, resume and lifecycle with fixtures.

See [Adapter guidelines](./component-guidelines.md).

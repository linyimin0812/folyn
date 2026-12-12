# Pet search: search external files and open them (like in-app Cmd+P)

## Goal

The desktop-pet panel's search box can find and open EXTERNAL files (outside
the vault) by NAME — the pinned external folders' contents plus the MRU
external files from the Files panel's「外部」section — and open them exactly
the way the in-app Cmd+P / typed-path flow does (external `ext:` tab in the
main window, focus follows).

User decision (2026-12-09): scope = 「外部」区块文件 (pinned external-folder
files + MRU external files). Not: open-tabs-only parity, not whole-disk search.
(The typed-path path mode already exists — PRD 11-28 — and stays as is.)

## What I already know (code recon)

* **Pet panel search today** (`PetPanelApp.tsx` + `PetPanelSearchResults.tsx`):
  searches vault files (ALL types, `flattenFileTree`), registered commands,
  extensions; `/`-prefix extension browse; path mode for typed absolute paths
  (`PetPathSearchResults.tsx`). No external sources.
* **Cross-realm sync pattern** (vault tree): the panel is a separate JS realm;
  the MAIN window owns authoritative state and broadcasts
  `pet://file-tree-updated` (debounced ~300ms, `startFileTreeBroadcast` in
  `vaultStore.ts`, started from `MainWindowChrome.tsx`); the panel listens and
  `setState`s into its own `useVaultStore` instance, then emits
  `pet://file-tree-request` to fetch the snapshot it missed at mount.
  Same pattern exists for settings (`pet://settings-updated`) and providers
  (`startProvidersBroadcast` in `aiConfigStore.ts`).
* **External surfaces** (main window):
  * `externalFolderStore` — pinned folders, each `ExternalFolder { path, name,
    tree: VaultEntry[] }`; trees built by `buildTree` (readDir, MAX_DEPTH 8,
    skips node_modules/.git/dot-dirs); persisted as path list.
  * `externalFileStore` — MRU `ExternalFile { path, name }`, persisted until
    manually removed.
  * `ExternalSection.tsx` (Files panel) renders folders + MRU and filters MRU
    rows covered by a registered folder via a local `isUnderFolder(p,
    folderPath)` helper (separator-agnostic prefix check).
* **Open routing for external files from the panel**:
  `PetPathSearchResults.emitNavigateExternalPath(absPath)` (currently private)
  → `emit('pet://bubble-action', { target: { kind: 'external-path', id } })`
  → main window `routePetBubbleAction` case `'external-path'` →
  `editorIoService.openExternalPaths([absPath])` (registers MRU + Files-panel
  external section, opens `ext:` tab) + `focusMain()`. The canonical funnel —
  same as Cmd+P path mode.
* **Pet-panel ACL**: `fs:scope "**"` + `fs:allow-stat` / `fs:allow-read-dir`
  already granted (path mode) — NOT needed for this feature (search uses
  mirrored state, open routes cross-window via emit), so no ACL change.
* **i18n**: `pet:search.*` keys live in `apps/desktop/src/i18n/locales/{zh,en,
  ja,es,de,fr}/pet.json` (6 locales).
* Pet search result rows use `data-search-index` 1:1 with a flattened `items`
  array; groups render extensions → commands → files.

## Requirements

1. **Broadcast**: main window broadcasts the external state (both stores) to
   the pet panel:
   * New `startExternalFilesBroadcast()` (store module, main-window-only
     caller in `MainWindowChrome.tsx`): subscribes to
     `useExternalFolderStore` (folders) + `useExternalFileStore` (files),
     debounced ~300ms emit of `pet://external-files-updated` with
     `{ folders: ExternalFolder[], files: ExternalFile[] }`; also listens for
     `pet://external-files-request` and re-emits the snapshot; returns a stop
     fn. Mirrors `startFileTreeBroadcast`.
2. **Panel mirror**: `PetPanelApp.tsx` listens for
   `pet://external-files-updated` and `setState`s into the panel realm's own
   `useExternalFolderStore` / `useExternalFileStore` instances (never calls
   their `init()`), then emits `pet://external-files-request` after
   registering the listener. Mirrors the file-tree effect.
3. **Search results**: `PetPanelSearchResults.tsx` gains an「外部文件」group
   (new i18n key `pet:search.externalFiles`, 6 locales) rendered AFTER the
   vault Files group (mirrors the Files panel's vault-then-external layout):
   * Sources: each pinned folder's `tree` flattened with `flattenFileTree`
     (files only) + MRU `files` from `externalFileStore`, deduped — MRU rows
     covered by a registered folder are filtered out (same rule as
     `ExternalSection`; the `isUnderFolder` helper moves to a shared util and
     `ExternalSection` reuses it).
   * Matching: same case-insensitive substring as vault files —
     `matches(q, name, path)`; capped at `MAX_PER_GROUP` (20).
   * Row: `FileIcon` by filename, title = name, sub = absolute path.
   * Activation: reuse `emitNavigateExternalPath` (exported from
     `PetPathSearchResults.tsx`) → external-path bubble-action → main-window
     `openExternalPaths` (registers MRU + opens `ext:` tab + focus).
   * Flattened `items` order becomes extensions → commands → vault files →
     external files; `data-search-index` stays 1:1; keyboard
     moveNext/movePrev/activate work unchanged.
   * Path mode interplay unchanged: a path-shaped query still swaps the whole
     body to `PetPathSearchResults` (that IS the typed-path external search).
4. No ACL / Rust changes. No changes to Cmd+P. No whole-disk search.

## Acceptance Criteria

* [ ] With a pinned external folder containing files, typing a file-name
      substring in the pet search shows an「外部文件」group hit (icon + name +
      absolute path sub).
* [ ] MRU external files (not under a pinned folder) are searchable; MRU files
      under a pinned folder don't duplicate (folder tree hit wins).
* [ ] Picking the hit (click or Enter) opens the file in the main window as an
      external `ext:` tab, registers MRU, and focuses the main window — same
      funnel as the typed-path path mode.
* [ ] The panel sees external state without the main window pushing after
      panel mount (request-response snapshot) and follows later folder
      add/remove / MRU changes (broadcast push).
* [ ] No external folders/files → no new group, no errors (graceful empty).
* [ ] Existing behavior unchanged: vault files group, commands, extensions,
      path mode, `/`-prefix extension browse.
* [ ] Targeted tests pass (PetPanelApp.test.tsx suite + updated/new cases;
      tsc on touched files clean).

## Definition of Done

* Tests added/updated for: mirror → search → activate emit; MRU dedupe;
  group index/keyboard nav; empty external state.
* Lint / typecheck green (targeted, no whole-project build per repo rules).
* Spec update: extend `tauri-window-patterns.md` (pet-panel section) with the
  `pet://external-files-updated/-request` mirror channel; note the shared
  `isUnderFolder` util.

## Technical Approach

Cross-realm state mirror (broadcast + request-response) — the third instance
of the established `pet://file-tree-updated` / `pet://settings-updated`
pattern, chosen because:
* One source of truth (main window stores build trees; panel never touches
  disk for search — keeps the panel bundle/realm boundaries intact).
* Event payloads are plain serializable objects (trees already cross the
  wire this way for the vault tree).
* Alternative (panel rebuilds trees itself via readDir) duplicates
  tree-building and can drift from the Files panel — rejected.

## Decision (ADR-lite)

* **Context**: the pet panel is a separate JS realm with its own store
  instances; external folders/MRU live only in the main window.
* **Decision**: broadcast+request mirror into the panel's own store
  instances; search reads stores; activation reuses the external-path
  bubble-action funnel.
* **Consequences**: one more broadcast channel to keep in sync (debounced,
  small payload — folder trees + MRU paths); the panel's store instances are
  write-only-via-mirror (init() never called there); spec updated so future
  surfaces follow the same contract.

## Out of Scope (explicit)

* Whole-disk / Spotlight-style file search.
* Searching open external tabs (Cmd+P Recent-Files parity) — may be a cheap
  follow-up, not requested.
* Changing the in-app Cmd+P search sources.
* Searching external folder DIRS (only files; folders are browsable in the
  Files panel).
* External content search (Cmd+Shift+F global search scope).
* Path-mode behavior changes.

## Technical Notes

* `apps/desktop/src/components/pet/PetPanelApp.tsx` — add mirror effect next
  to the file-tree one (~line 642).
* `apps/desktop/src/components/pet/PetPanelSearchResults.tsx` — new group +
  sources + activation.
* `apps/desktop/src/components/pet/PetPathSearchResults.tsx` — export
  `emitNavigateExternalPath`.
* New `apps/desktop/src/store/externalFilesBroadcast.ts` —
  `startExternalFilesBroadcast()`.
* New `apps/desktop/src/utils/isUnderFolder.ts` — extracted from
  `ExternalSection.tsx` (which imports it back).
* `apps/desktop/src/components/shell/MainWindowChrome.tsx` — start the
  broadcast alongside `startFileTreeBroadcast()`.
* i18n: `apps/desktop/src/i18n/locales/*/pet.json` — `search.externalFiles`.
* Spec: `.trellis/spec/desktop/frontend/tauri-window-patterns.md` (pet-panel
  mirror channels).

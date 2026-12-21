# State Management

> How state is managed in the desktop app.

---

## Overview

Folyn uses **Zustand 5** for all global state. There is no Redux, React Query, or SWR. All async operations go through store actions or service functions.

---

## Store Structure

Each store is a single file exporting a `use<Name>Store` hook created with `create<StateInterface>()`:

```ts
// apps/desktop/src/store/editorStore.ts
import { create } from 'zustand';

export type ViewMode = 'split' | 'edit' | 'preview';

export interface FileTab {
  id: string;
  name: string;
  path: string;
  content: string;
  isDirty: boolean;
  fileType: FileType;
  cursorLine?: number;
  cursorCol?: number;
}

interface EditorState {
  // ── State fields ──
  viewMode: ViewMode;
  tabs: FileTab[];
  activeTabId: string | null;
  cursorLine: number;
  cursorCol: number;

  // ── Actions ──
  setViewMode: (mode: ViewMode) => void;
  addTab: (tab: FileTab) => void;
  closeTab: (tabId: string) => void;
  openFile: (path: string, name: string) => Promise<void>;
  saveFile: (tabId: string) => Promise<void>;
}

export const useEditorStore = create<EditorState>((set, get) => ({
  viewMode: 'split',
  tabs: [],
  activeTabId: null,
  // ...
}));
```

Reference: `apps/desktop/src/store/editorStore.ts`

Stores own one concern each. A store that grows to hold several unrelated
concerns becomes a god-store (the legacy `settingsStore` was split into 8
cohesive stores — see "Store Categories" below and the "No `update(partial)`
escape hatch" convention). When a store exceeds ~400 lines, prefer splitting
by concern over extracting helper files.

---

## Store Categories

| Store | Responsibility |
|-------|---------------|
| `navStore` | Runtime navigation — `currentPage`, `settingsTab` (NOT persisted) |
| `appearanceStore` | Theme, font/lineHeight, panel toggles, excludePatterns, linkOpenMode, vaultName, `activityBarOrder` (persisted drag order of reorderable Activity Bar entries) |
| `localeStore` | Active locale (`zh/en/ja/es/de/fr`); persisted to its OWN key `folyn:locale` (i18next needs it sync at module init, before `settings:all` hydrates), NOT via the fan-out blob |
| `editorPrefsStore` | Editor font/size, tab size, wrap, line numbers, syntax, autoSave, spellCheck |
| `editorStore` | Open tabs, active tab, view mode, cursor position |
| `editorViewState` | Per-tab CodeMirror view-state snapshots (collapse/selection/scroll) |
| `diffReviewStore` | Diff-review mode entry/exit + accepted/rejected hunks (paired with `fileChangeApplier`) |
| `vaultConfigStore` | Vault path/imagePath/docExtension/watchFileChanges/trashOnDelete |
| `vaultStore` | File tree, vault lifecycle, pin/unpin, file CRUD operations |
| `aiConfigStore` | CLI adapter/path + chat provider/model/key/baseUrl |
| `aiStore` | AI sessions, messages, file change actions |
| `modelRegistryStore` | Discovered model list per provider + selectedModelIds |
| `bubbleTemplateChatStore` | Bubble-template AI chat multi-turn sessions (`runRigChat`-backed; see CONTEXT.md) |
| `petStore` | Pet mode/position/panel geometry/icon/size/notificationForm |
| `prefsStore` | Daily notes dir/format, file templates, shortcuts |
| `scheduleStore` | Schedule tasks + `boardColumns` (kanban columns) |
| `wikiStore` | Wiki graph data, ingestion metadata |
| `wikiQueryStore` | Per-vault wiki query session (sessionId + turns; vault-switch swaps, mirrors `aiStore` pattern) |
| `wikiGraphStore` | Wiki link graph visualization state |
| `searchStore` | Global search panel open/close state |
| `commandPaletteStore` | Command palette items + open/close |
| `pluginStore` | Installed plugin list + `PluginEntry` |
| `terminalStore` | Terminal sessions (`TerminalSessionInfo`) |
| `toolWindowStore` | Tool-window (uTool-style) lifecycle: open WebviewWindows per plugin, multi-instance |
| `featurePanelStore` | Sidebar panel registry (built-ins + plugin panels) + activePanelId; reactive so ActivityBar/Sidebar re-render on plugin activate/deactivate |
| `toastStore` | Ephemeral toast queue (FIFO, no persistence) |
| `translationStore` | Translation panel state (persisted to its own slice `~/.folyn/storage/translation.json`) |
| `voiceStore` | Voice-input settings (polish prompt + behavior toggles) |
| `browserStore` | Built-in browser panel state (incl. `ImportedPassword`) |

> **Store vs helper — do not confuse them.** A file in `store/` is a **store** only if it calls `create<…>()` and exports a `use…Store` hook (or `getState`/`setState`/`subscribe`). The 6 non-store helpers in `store/` are NOT stores — they are pure functions that operate ON other stores: `aiFileChangeActions`, `aiSessionPersistence`, `editorAutoSave`, `editorPersistence`, `settingsPersistence` (fan-out loader), and `externalFilesBroadcast` (host+mirror for externalFolderStore/externalFileStore — the pet-panel external-files search state mirror, no create). The earlier count of "~30 stores" counts these helpers by mistake; the real store count is 31. When auditing "store bloat", first exclude these helpers — only `create<>()` files count toward store fragmentation.
| `settingsPersistence` | **Not a store** — the fan-out loader that reads/writes the `settings:all` blob and calls every store's `hydrate`/`getSlice` (see Persistence) |

> The legacy `settingsStore` god-store was split into the cohesive settings
> stores above (`navStore`, `appearanceStore`, `editorPrefsStore`,
> `vaultConfigStore`, `aiConfigStore`, `prefsStore`, `petStore`) +
> `boardColumns` folded into `scheduleStore` = 8 cohesive stores.
> The other stores in the table (`pluginStore`, `terminalStore`,
> `toastStore`, `voiceStore`, `translationStore`, `browserStore`, `localeStore`,
> `modelRegistryStore`, `bubbleTemplateChatStore`, `commandPaletteStore`,
> `diffReviewStore`, `wikiQueryStore`, etc.)
> were added over time as new feature domains landed — each follows the same
> one-concern-per-store rule. Do **not** re-merge concerns into one store;
> open a new store instead.

---

## Extension page navigation

For a foreground jump from a registered extension page to a file or in-app
web tab, capture `navStore.currentPage` before asynchronous work. Call
`useDocLinkHistory.getState().showOpenedTab(sourcePage, path)` once the
destination is active. The editor tab parked behind the extension is unrelated
to the click. Background opens and system-browser links leave the trail alone.

The Back destination stores a page ID in the active tab's runtime trail.
Returning uses the page registry and the normal extension mount lifecycle.
`bindDocLinkHistory` clears closed tabs and unregistered pages. Keep webview
history independent from the shell's Back action.

## Contribution registries: reactive store vs plain singleton

Two contribution registries exist in the codebase. They look similar
(both `register`/`unregister` plugin contributions) but use **different
backends by design** — picking the wrong one is a subtle bug.

| Registry | Backend | Why |
|----------|---------|-----|
| `ContainerRegistry` (`@folyn/container-extensions`) | Plain singleton class, `getAll()` returns the current array | Built-in container directives register **once at load** (`registerBuiltinExtensions()` in `App.tsx`); the preview pane reads them during render. No runtime add/remove → no reactivity needed. |
| `featurePanelStore` / `toolWindowStore` (`store/`) | Zustand store | Panels/tool-windows **register and unregister at runtime** when plugins activate/deactivate. ActivityBar/Sidebar must re-render on those changes → reactive. |

### Decision rule

When adding a new contribution point, ask: **does the set of registered
items change while the host UI is mounted?**

- **No** (registered once at startup, never removed) → plain singleton
  with a `getAll()` getter is fine. Reactors call it during render.
  Example: `ContainerRegistry`.
- **Yes** (plugins activate/deactivate at runtime) → Zustand store with
  granular selectors. A plain singleton's `getAll()` is NOT subscribed,
  so React never re-renders when a plugin registers/unregisters — the
  panel/icon silently fails to appear or disappear.
  Example: `featurePanelStore`.

### Pattern

```ts
// store/featurePanelStore.ts — reactive registry
interface State {
  panels: PanelEntry[];
  activePanelId: string | null;
  register: (entry: PanelEntry) => void;   // id-collision guard: warn + refuse
  unregister: (id: string) => void;
  setActive: (id: string | null) => void;
}

// Referential-stable selector (see "Selector return values MUST be
// referentially stable" — the empty path returns a module constant).
export const useVisiblePanels = () =>
  useFeaturePanelStore(useShallow((s) => {
    const visible = s.panels.filter((p) => p.visible);
    return visible.length === 0 ? EMPTY_PANELS : sortPanels(visible);
  }));
```

The adapter that resolves a manifest contribution into store entries
returns a `Disposable` (`registerPluginFeatures` / `registerPluginTools`)
so `PluginHost` reaps the registration on deactivate — mirroring the
command/file-type/container adapters in `contributionAdapters.ts`.

---

## Selector Pattern

Always select specific fields — never subscribe to the whole store:

```tsx
// ✅ Good — granular selector, only re-renders when viewMode changes
const viewMode = useEditorStore((state) => state.viewMode);

// ❌ Bad — subscribes to everything
const store = useEditorStore();
```

For derived values, compute inline in the selector:

```tsx
const activeTab = useEditorStore((state) => {
  return state.tabs.find((t) => t.id === state.activeTabId);
});
```

### Selector return values MUST be referentially stable

Zustand 5 selects via React 18's `useSyncExternalStore`. On every render, React
calls the selector and compares the result with `Object.is`. If the selector
returns a **new** reference each call (an inline `[]` / `{}` / `.map(...)` /
`.filter(...)` result), React treats it as a store change → re-render → calls
the selector again → another new reference → **infinite loop**, throwing
`Maximum update depth exceeded` and unmounting the component subtree (the panel
goes blank, with no error boundary to catch it).

The `find(...)` example above is safe: it returns either the found object
(stable ref) or `undefined` (a stable primitive). The danger is only with
**freshly-constructed** return values on a path that fires every render.

```tsx
// ❌ Bad — `?? []` mints a new array on every call when the session is absent
const messages = useAiStore(
  (s) => s.sessions.find((sess) => sess.id === s.activeSessionId)?.messages ?? [],
);

// ✅ Good — return a module-level constant on the not-found path
const EMPTY_MESSAGES: CliMessage[] = [];
const messages = useAiStore(
  (s) => s.sessions.find((sess) => sess.id === s.activeSessionId)?.messages ?? EMPTY_MESSAGES,
);
```

Rules:
- A selector may return a freshly-derived array/object **only if** the
  not-found / empty path returns a stable constant (or `undefined`/`null`).
- For `.map`/`.filter`/`.sort` results, prefer `useShallow` (zustand's
  shallow-equality selector) or compute outside the selector by selecting the
  stable source array first:
  ```tsx
  const sessions = useAiStore((s) => s.sessions);             // stable ref
  const active = sessions.find((s) => s.id === activeId);     // derive in render body
  ```
- This bites hardest on the **initial empty state** (e.g. before an async
  `rehydrate()` resolves, `sessions: []`) — a path tests often miss because
  they seed the store before rendering. Add a test that renders the initial
  empty state directly.

---

## Out-of-React Access

Use `getState()` for imperative code (event handlers, init sequences, Tauri command handlers):

```ts
// In App.tsx useEffect (imperative init)
await useVaultStore.getState().initVault();
await useEditorStore.getState().restoreOpenTabs();

// In keyboard shortcut handler (useEffect in App.tsx)
const handleKeyDown = (e: KeyboardEvent) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    const { activeTabId, saveFile } = useEditorStore.getState();
    if (activeTabId) saveFile(activeTabId);
  }
};
```

Never call hooks (`useXStore`) outside React components — always use `useXStore.getState()` in imperative contexts.

---

## Persistence

Two persistence shapes coexist:

### Per-store persistence (editor tabs, AI sessions, chat sessions)

A store action calls `storageClient` directly, one key per concern:

```ts
import { storageClient } from '@/utils/storageClient';

// Inside a store action:
await storageClient.set('editor:tabs', newState);
```

Reference: `apps/desktop/src/utils/storageClient.ts`, `apps/desktop/src/store/editorPersistence.ts`

### Fan-out persistence (all user settings — the canonical multi-store pattern)

The 8 settings stores are persisted as a **single** `settings:all` blob via a
fan-out loader (`settingsPersistence.ts`), NOT one file per store. Rationale:
zero migration when splitting/merging stores; one debounced writer avoids
write storms on high-frequency setters (e.g. pet drag → `setPetPosition`).

Contract — each persisted store MUST:

1. Declare a `PERSIST_KEYS_X` array of its own field names (the slice it owns).
2. Implement `hydrate(blob: Record<string, unknown>)` — pick ONLY its own keys
   from the blob via `set`; missing keys fall through to defaults. Run any
   backfill / migration here (`backfillDefaultShortcuts`, `backfillBuiltinExcludePatterns`,
   `dailyNotesDir` `'daily'→'__daily__'`, `petPosVersion`/`petSizeVersion`).
3. Register on module load: `registerPersistSlice({ getSlice, keys })` where
   `getSlice` returns `{ [k]: state[k] }` for the store's PERSIST keys.

The loader (`settingsPersistence.ts`) owns the only read and the only write:

```ts
// Read (startup, eager on module import):
//   loadSettings() → storageClient.get('settings:all') → each registered
//   slice's hydrate(blob). One read total.

// Write (debounced 300ms):
//   schedulePersist() → collect every registered slice's getSlice() → merge
//   into one blob → storageClient.set('settings:all', blob). One writer total.
```

Rules:
- Runtime-only stores (`navStore`: `currentPage`/`settingsTab`) MUST NOT
  register a persist slice.
- A store setter that changes a persisted field MUST call `schedulePersist()`
  after `set(...)`. Forgetting it = silent data loss on that field (the
  `toggleTheme` bug from the god-store split is the cautionary tale).
- Adding a new persisted field = add to the store's `PERSIST_KEYS_X` + its
  `hydrate` + `getSlice`. Do NOT touch the loader.
- Adding a new settings store = create the store, register its slice. The
  loader fan-out needs no change.

Reference: `apps/desktop/src/store/settingsPersistence.ts`, and any of
`navStore.ts` / `appearanceStore.ts` / `petStore.ts` for the slice-registration shape.

Test contract: a pre-split blob (old field names + typical old values, invalid
enums, pre-migration values) loaded via `loadSettings()` must hydrate every
store correctly and fire every migration. This guards "old user restart =
zero-perception" — see `settingsPersistence.test.ts > applies every migration
to a pre-split blob`.

---

## Local vs Global State Decision

| Scope | Tool | Examples |
|-------|------|----------|
| Component-local UI | `useState` | sidebar width, expanded dirs, search query, dialog open |
| Shared across 2+ components | Zustand store | open tabs, theme, file tree, AI session |
| Persisted across navigation | Zustand + storageClient | settings, open tabs, AI sessions |

---

## No `update(partial)` escape hatch

Settings stores expose **dedicated `setX(v)` setters only** — never an
`update(partial: Partial<State>)` / `setMany(partial)` generic setter.

```ts
// ✅ Good — one dedicated setter per field; a consumer can only write what
//    the store explicitly names.
setFontSize: (size: number) => { set({ fontSize: size }); schedulePersist(); },

// ❌ Bad — generic Partial escape hatch lets any consumer write any field of
//    the store, which is exactly the cross-concern leak the god-store split
//    removed (legacy `settingsStore.updateSettings(Partial<SettingsState>)`).
update: (partial: Partial<SettingsState>) => { set(partial); schedulePersist(); },
```

Why: a `Partial<State>` setter re-introduces the god-store coupling the split
was for — one typed call can touch fields across concerns. Dedicated setters
keep the boundary enforceable at the type level. The only acceptable `set(partial)`
is **internal** (inside a private `hydrate`); it must not be exported.

## Store File Splitting

When a store exceeds ~400 lines, extract derived logic into sibling helper files:

- `editorStore.ts` → `editorAutoSave.ts` + `editorPersistence.ts` (helpers) + `editorViewState.ts` (**a real store** — per-tab CodeMirror view-state, its own `create<>()`)
- `aiStore.ts` → `aiFileChangeActions.ts` + `aiSessionPersistence.ts` (both helpers)

Helper files import from the store but are not stores themselves (no `create<>()`). The full helper roster (6): `aiFileChangeActions`, `aiSessionPersistence`, `editorAutoSave`, `editorPersistence`, `settingsPersistence`, `externalFilesBroadcast`.

### When is a same-domain multi-file store split legitimate vs fragmentation?

The splits above are NOT fragmentation. A multi-file same-domain split is **legitimate** when ANY of:

- **Different persistence shape** — `editorViewState` (runtime-only, per-tab) vs `editorStore` (open tabs, persisted). `aiConfigStore` (settings:all blob) vs `aiStore` (per-vault session files). Forcing them into one store means one `PERSIST_KEYS`/`hydrate` covers both shapes — re-introduces god-store coupling.
- **Different lifecycle** — `editorPrefsStore` (user prefs, stable) vs `editorStore` (session tabs, churn on open/close). Different write frequency = different debounce = different store.
- **Read/write concurrency isolation** — a high-frequency setter (e.g. pet drag → `setPetPosition`) must not trigger a big-store re-render across unrelated selectors. Its own store lets the busy path stay isolated.
- **Secondary-window isolation** — a store consumed by a secondary Tauri window (pet-panel) in a different render root benefits from being its own store with its own selectors, so the host-mirror boundary is explicit.

It is **fragmentation (re-merge)** when ALL hold:
- Same persistence shape AND same lifecycle AND same write frequency, AND
- The files cross-import each other's internals on every action (no real seam), AND
- No secondary-window or concurrency isolation is gained.

If in doubt: a split that exists to keep a single store under ~400 lines is legitimate; a split that produces 2+ stores with overlapping state that always change together is fragmentation.

### New field/concern: where does it go?

Decision tree (apply top-down):

1. **Runtime-only UI state used by 1 component?** → `useState`. Do not create a store.
2. **Pure transform of existing store data, no new state?** → a helper function or a derived selector, not a store field.
3. **Shared across 2+ components, same concern as an existing store, same persistence shape & lifecycle?** → add a field + dedicated `setX` setter to that store. Do NOT open a new store.
4. **Same domain but a different persistence shape or lifecycle (rules above)?** → new store in the same domain family (e.g. `aiConfigStore` next to `aiStore`).
5. **A genuinely new domain** (no existing store owns it)?** → new store.

Never route a new field through the `update(partial)` escape hatch (see below) — add a dedicated setter.

---

## Common Mistakes

- Default store subscriptions (`useStore()` with no selector) — causes full re-renders on every state change
- Selectors returning a freshly-constructed `[]`/`{}`/`.map()`/`.filter()` on the empty path — `useSyncExternalStore` infinite loop, panel goes blank (see "Selector return values MUST be referentially stable" above)
- Calling hooks in `useEffect` callbacks — use `getState()` instead
- Mixing async business logic directly in components — extract to store actions or services
- Forgetting to clean up watchers/listeners when a store-driven effect unmounts
- A persisted store setter that doesn't call `schedulePersist()` after `set(...)` — the field changes in memory but is never written to disk (silent data loss; the `toggleTheme` bug is the cautionary case)
- Exposing an `update(partial: Partial<State>)` generic setter on a settings store — re-introduces the cross-concern god-store coupling (see "No `update(partial)` escape hatch")
- Stale references to the deleted `settingsStore` in comments/imports after the split — grep `settingsStore` should return only provenance narrative, zero imports
- Using a plain singleton registry (à la `ContainerRegistry`) for a contribution point that registers/unregisters at runtime (plugin panels, tool windows) — `getAll()` is not subscribed, so React never re-renders and the icon/panel silently fails to appear or disappear. Use a Zustand store instead (see "Contribution registries: reactive store vs plain singleton" above)
- Mutating derived state inside a render — causes React to schedule writes during the render phase, which React 18 explicitly forbids. Use a `useEffect` that calls a store action instead (see "Reconcile-after-render for stale derived state" below)
- Adding new required fields to a persisted schema (`AiSession`, `CliMessage`) — legacy blobs on disk don't have the field, so the type lies. Make new fields **optional** (`field?: T`) and hydrate-to-default at read time, OR add a migration step. Don't `as` cast to bypass.

---

## Cross-store atomic writes (per-session + global "last used pair")

When a piece of state has BOTH a per-record value (e.g. `AiSession.provider/model`)
AND a global "last used" mirror (e.g. global `chatProvider`/`chatModel`), the
write must be atomic — both stores updated by the same store action.

**Why**: If callers write one but not the other, the two drift. A new session
inherits the global pair as default; if the global pair wasn't synced when
the user changed the per-session pair, the new session inherits a stale pair.

**Pattern**:

```ts
// apps/desktop/src/store/aiStore.ts
setSessionPair: (sessionId, pair) => {
  if (!get().sessions.some((s) => s.id === sessionId)) return; // unknown id — no-op
  set((state) => ({
    sessions: updateSession(state.sessions, sessionId, (s) => ({
      ...s,
      provider: pair.provider,
      model: pair.model,
    })),
  }));
  // Sync global "last used pair" so new sessions inherit.
  const ai = useAiConfigStore.getState();
  ai.setChatProvider(pair.provider);
  ai.setChatModel(pair.model);
  persistAiState();
},
```

**Don't**: Let callers write `session.provider` directly AND separately call
`setChatProvider`. The two writes can be split by a re-render, race, or
caller error.

---

## Reconcile-after-render for stale derived state

When a persisted record carries a derived reference that can become stale
(e.g. `AiSession.provider` pointing at a provider that's since been
disabled, or `model` no longer in `selectedModelIds`), don't mutate during
render. Render-time mutation violates React 18's render purity and can
trigger "Cannot update a component while rendering a different component"
warnings.

**Pattern**:

1. Render-time: read the record's pair, fall back to a global default if
   missing. This paints correctly on first mount.
2. `useEffect`: call a store action `reconcileRecord(recordId, validPairs)`
   that writes `validPairs[0]` back to the record if the record's pair is
   stale. The action's own validity check short-circuits on the second call,
   so no infinite loop.
3. Effect deps: `[recordId, validPairs, action]` — `validPairs` must be a
   memoized array (see "Selector return values MUST be referentially stable").

```ts
// apps/desktop/src/store/aiStore.ts
reconcileSessionPair: (sessionId, pairs) => {
  if (pairs.length === 0) return; // empty-state UI handles it
  const s = get().sessions.find((x) => x.id === sessionId);
  if (!s) return;
  const inPairs = pairs.some((p) => p.provider === s.provider && p.model === s.model);
  if (inPairs && s.provider && s.model) return; // valid — no-op
  get().setSessionPair(sessionId, pairs[0]!); // write back first available
},
```

```tsx
// apps/desktop/src/components/ai/AiPanel.tsx
const { pairs, hasAny } = useEnabledPairs();
const reconcile = useAiStore((s) => s.reconcileSessionPair);
useEffect(() => {
  if (activeSessionId) reconcile(activeSessionId, pairs);
}, [activeSessionId, pairs, reconcile]);
```

**Don't**: Mutate `session.provider` inside the render function. Use the
effect + store action pair.

**Migration corollary**: legacy records (hydrated from old persisted blobs
without the new fields) hit the same code path — `provider === undefined`
triggers the effect, which writes `pairs[0]` back. No separate migration
step needed.

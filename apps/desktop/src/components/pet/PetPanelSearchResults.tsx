// Pet-panel unified search results — the panel search box (above the tabs)
// searches four sources: vault files, registered commands, extensions
// (on-disk third-party + built-in panels like translation/wiki), and
// external files (pinned external-folder trees + MRU external files — PRD
// 12-09-pet-search-external-files; rendered after the vault Files group,
// mirroring the Files panel's vault-then-external layout).
// Rendered in the panel body while the query is non-empty.
//
// Cross-window routing (the panel is a separate JS realm):
//  - File → `pet://bubble-action { type:'navigate', target:{ kind:'file' } }`
//    (the main window's existing jump router opens it — same as PetInbox).
//  - External file → `pet://bubble-action { target:{ kind:'external-path' } }`
//    (emitNavigateExternalPath from PetPathSearchResults — the main window
//    routes it through openExternalPaths, the same funnel as the typed-path
//    path mode: registers MRU, opens the external `ext:` tab, focuses main).
//  - Command → `pet://menu-action { action:'run-command', commandId }` — the
//    main window's routePetMenuAction runs it via the command registry.
//  - Extension (third-party) → `pet://menu-action { action:'open-extension-tool',
//    extensionId }` — the main window opens the extension's tool window (popup).
//  - Extension (built-in translation) → TWO rows instead of one: "main app"
//    emits `run-command: panel.translation` (ActivityBar page + focus),
//    "popup" emits `open-extension-tool: builtin:translation` (the main window
//    invokes `open_extension_tool_window` directly — see petHostRouter).
//    Gated on `enableTranslationPanel`, same as the ActivityBar icon.
//  - Extension (other built-in panel) → `run-command: panel.<name>` if such
//    a command is registered; built-ins without one fall back to
//    open-extension-tool (Extensions settings tab).

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Terminal } from 'lucide-react';
import { useVaultStore } from '@/store/vaultStore';
import { useExternalFolderStore } from '@/store/externalFolderStore';
import { useExternalFileStore } from '@/store/externalFileStore';
import { isUnderFolder } from '@/utils/isUnderFolder';
import { getCommands } from '@/services/commandRegistry';
import { useExtensionStore, type ExtensionRow } from '@/store/extensionStore';
import { useAppearanceStore } from '@/store/appearanceStore';
import { ExtensionIcon } from '@/components/settings/ExtensionsSettings';
import { FileIcon } from '@/components/icons/FileIcon';
import { isTauri } from '@/utils/platform';
import { flattenFileTree } from '@/utils/treeUtils';
import { emitNavigateExternalPath } from './PetPathSearchResults';

/** Max results per group — bounds DOM size for large vaults. */
const MAX_PER_GROUP = 20;

/** Case-insensitive substring match against a list of candidate strings. */
function matches(query: string, ...candidates: (string | undefined)[]): boolean {
  const q = query.toLowerCase();
  return candidates.some((c) => (c ?? '').toLowerCase().includes(q));
}

interface PetPanelSearchResultsProps {
  query: string;
  /** Called after a result is picked (the caller hides the panel). */
  onDone: () => void;
}

/** Imperative keyboard controls driven by the panel's search input. */
export interface PetPanelSearchResultsHandle {
  /** Highlight the next result (clamped; stays on the last one). */
  moveNext(): void;
  /** Highlight the previous result (clamped; stays on the first one). */
  movePrev(): void;
  /** Open the currently highlighted result (same as clicking it). */
  activate(): void;
  /** Complete a path-mode candidate into the search query — implemented only
   *  by the path results component (PRD 11-28-open-external-path); the input's
   *  Tab/→ handling gates on path mode, so the normal results never see it. */
  completeSelection?(): void;
}

/** One flattened search hit, in render order (extensions → commands → files
 *  → external files). index maps 1:1 onto the DOM buttons
 *  (`data-search-index`), so ArrowUp/ArrowDown/Enter can drive the UI. */
type SearchItem =
  | { kind: 'file'; path: string }
  | { kind: 'external-file'; path: string }
  | { kind: 'command'; commandId: string }
  | { kind: 'extension'; extensionId: string; builtin: boolean }
  | { kind: 'builtin-translation'; mode: 'main' | 'popup' };

/** A visual row in the extensions group. The `builtin:translation` hit
 *  expands into two rows (main-app page / floating popup) so the flattened
 *  `items` array and the rendered buttons stay 1:1 — every other hit renders
 *  exactly one row. */
type ExtensionVisualRow =
  | { kind: 'extension'; row: ExtensionRow }
  | { kind: 'translation-main'; row: ExtensionRow }
  | { kind: 'translation-popup'; row: ExtensionRow };

export const PetPanelSearchResults = forwardRef<
  PetPanelSearchResultsHandle,
  PetPanelSearchResultsProps
>(function PetPanelSearchResults({ query, onDone }, ref) {
  const { t } = useTranslation();
  const fileTree = useVaultStore((s) => s.fileTree);
  // External sources (PRD 12-09-pet-search-external-files): the pinned
  // external folders' trees + the MRU external files — both mirrored from
  // the main window via `pet://external-files-updated` (PetPanelApp's mirror
  // effect `setState`s into this realm's store instances).
  const externalFolders = useExternalFolderStore((s) => s.folders);
  const externalFiles = useExternalFileStore((s) => s.files);
  // ponytail: read extension rows from the store (includes built-in panels
  // like translation/wiki/analyze) instead of invoking
  // `list_extensions` directly — that command returns only on-disk third-party
  // extensions and skips BUILTIN_PANEL_DEFS, so searches for "翻译" never hit
  // the translation panel.
  const rows = useExtensionStore((s) => s.rows);
  const refreshRows = useExtensionStore((s) => s.refresh);
  // Same gate as the ActivityBar translation icon + `panel.translation`
  // command: a disabled translation panel must not surface in search
  // (neither of its two rows).
  const enableTranslationPanel = useAppearanceStore((s) => s.enableTranslationPanel);
  const enableActivityPanel = useAppearanceStore((s) => s.enableActivityPanel);
  const enableSessionsPanel = useAppearanceStore((s) => s.enableSessionsPanel);
  const enableKnowledgePanel = useAppearanceStore((s) => s.enableKnowledgePanel);
  const [activeIndex, setActiveIndex] = useState(0);

  // Vault files, ALL types (PRD 09-19-pet-search-all-files) — the tree the
  // panel mirrors via `pet://file-tree-updated` contains every file; the
  // previous `.md`-only filter (flattenMarkdownFiles) was inherited from
  // fileCommands.ts, not a panel decision. Picking any file routes through
  // the main window's editorIoService.openFile, which handles every type
  // (handler registry / file viewers; unknown extensions open as
  // unsupported/text views). Mirrors the all-files flatten the AiPanel's
  // @-mention uses.
  const files = useMemo(() => flattenFileTree(fileTree), [fileTree]);
  // External candidates: every pinned folder's tree flattened (files only;
  // folders stay browsable in the Files panel, not searchable here) + MRU
  // files NOT covered by a registered folder (same dedupe rule as
  // ExternalSection's rendering — the folder tree already reaches those
  // rows, so listing them again would duplicate hits). Memoized on the
  // folders reference: flattening a deep tree on every keystroke would be
  // wasted work for a list that only changes on folder add/remove/refresh.
  const externalCandidates = useMemo(() => {
    const treeFiles = externalFolders.flatMap((fo) => flattenFileTree(fo.tree));
    const mru = externalFiles.filter(
      (f) => !externalFolders.some((fo) => isUnderFolder(f.path, fo.path)),
    );
    // Dedupe by path: overlapping pinned folders (/a and /a/sub both
    // registered — addFolder only rejects exact-path duplicates) would
    // otherwise list the same file twice (duplicate React keys + rows).
    const seen = new Set<string>();
    return [...treeFiles, ...mru].filter((f) => {
      if (seen.has(f.path)) return false;
      seen.add(f.path);
      return true;
    });
  }, [externalFolders, externalFiles]);
  // Registered commands (static registry is available in this realm too).
  const commands = useMemo(
    () => getCommands().filter((c) => !c.enabled || c.enabled()),
    [],
  );

  // Installed + built-in extensions — refreshed once on mount (the panel window
  // lives as long as the app, and installs happen in the main window's
  // settings; `extension://installed` listeners in App.tsx call refresh too).
  // `extension://state-changed` is Rust-emitted globally (set_extension_enabled,
  // activate/deactivate) so it reaches this realm too — re-read rows so a
  // just-disabled extension drops out of search AND the recents tiles (both
  // subscribe to this store) without restarting the panel.
  useEffect(() => {
    void refreshRows();
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        unlisten = await listen('extension://state-changed', () => {
          void refreshRows();
        });
      } catch {
        // Non-fatal — rows stay at the mount snapshot.
      }
    })();
    return () => unlisten?.();
  }, [refreshRows]);

  const q = query.trim();
  // `/` prefix = extension browse mode for the EXTENSIONS group only (user
  // convention 2026-09-19): a bare `/` lists EVERY extension; `/xyz`
  // filters extensions by `xyz`. Files / commands keep their NORMAL
  // whole-query substring matching (a bare `/` still matches every file in
  // a directory — its path contains `/` — so the scrollable mixed
  // extensions+files list stays; that's the behavior the user asked to
  // keep). `matches('')` is true for any candidate, so the bare-`/` case
  // falls out of the same filter.
  const isExtMode = q.startsWith('/');
  const extQ = isExtMode ? q.slice(1).trim() : q;
  const fileHits = q
    ? files
        .filter((f) => matches(q, f.name, f.path))
        .slice(0, MAX_PER_GROUP)
    : [];
  // External files match the same way as vault files — case-insensitive
  // substring over name + absolute path, capped at MAX_PER_GROUP.
  const externalFileHits = q
    ? externalCandidates
        .filter((f) => matches(q, f.name, f.path))
        .slice(0, MAX_PER_GROUP)
    : [];
  const commandHits = q
    ? commands
        .filter((c) => matches(q, c.title, ...(c.keywords ?? [])))
        .slice(0, MAX_PER_GROUP)
    : [];
  const extensionHits = q
    ? rows
        .filter((r) => {
          // Disabled third-party extensions must not surface: their
          // `extension.openTool.*` commands are unregistered while inactive,
          // so picking the hit would open nothing (the "searchable but
          // unopenable" bug). Built-ins are gated by appearance flags instead.
          if (!r.builtin && !r.entry.enabled) {
            return false;
          }
          // The builtin:translation row is gated on the appearance flag
          // (above); other built-ins keep current behavior.
          if (
            r.builtin &&
            r.entry.id === 'builtin:translation' &&
            !enableTranslationPanel
          ) {
            return false;
          }
          // Same gate for the activity panel — a disabled panel must not
          // surface in search (same as its ActivityBar icon).
          if (
            r.builtin &&
            r.entry.id === 'builtin:activity' &&
            !enableActivityPanel
          ) {
            return false;
          }
          // Same gate for the sessions panel.
          if (
            r.builtin &&
            r.entry.id === 'builtin:sessions' &&
            !enableSessionsPanel
          ) {
            return false;
          }
          // Same gate for the knowledge panel.
          if (
            r.builtin &&
            r.entry.id === 'builtin:knowledge' &&
            !enableKnowledgePanel
          ) {
            return false;
          }
          // Built-in rows carry nameKey/descKey (i18n labels); third-party
          // rows use entry.name + manifest description. Match both so
          // searching "翻译" hits the translation panel via its zh label.
          const name = r.nameKey ? t(r.nameKey) : r.entry.name;
          const desc = r.descKey ? t(r.descKey) : (r.description ?? '');
          return matches(isExtMode ? extQ : q, name, r.entry.id, r.entry.name, desc);
        })
        .slice(0, MAX_PER_GROUP)
    : [];
  // The builtin:translation hit renders TWO rows — "popup" (open the
  // floating translation popup) first, then "main app" (run-command
  // panel.translation) — so a single search surfaces both destinations, with
  // the popup on top (user preference 2026-09-19). Every other hit renders
  // one row; the flattened `items` array below maps 1:1 onto these buttons.
  const extensionVisualRows: ExtensionVisualRow[] = extensionHits.flatMap(
    (row): ExtensionVisualRow[] =>
      row.builtin && row.entry.id === 'builtin:translation'
        ? [
            { kind: 'translation-popup', row },
            { kind: 'translation-main', row },
          ]
        : [{ kind: 'extension', row }],
  );
  const total =
    fileHits.length + commandHits.length + extensionVisualRows.length + externalFileHits.length;

  // Flattened hit list in render order (extensions → commands → files →
  // external files): index maps 1:1 onto the DOM buttons (`data-search-index`),
  // so ArrowUp/ArrowDown/Enter can drive the UI.
  const items = useMemo<SearchItem[]>(
    () => [
      ...extensionVisualRows.map((vr): SearchItem => {
        if (vr.kind === 'translation-main') {
          return { kind: 'builtin-translation', mode: 'main' };
        }
        if (vr.kind === 'translation-popup') {
          return { kind: 'builtin-translation', mode: 'popup' };
        }
        return {
          kind: 'extension',
          extensionId: vr.row.entry.id,
          builtin: !!vr.row.builtin,
        };
      }),
      ...commandHits.map((c): SearchItem => ({ kind: 'command', commandId: c.id })),
      ...fileHits.map((f): SearchItem => ({ kind: 'file', path: f.path })),
      ...externalFileHits.map((f): SearchItem => ({ kind: 'external-file', path: f.path })),
    ],
    [fileHits, commandHits, extensionVisualRows, externalFileHits],
  );

  // A new query starts with the first result highlighted.
  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // Keep the highlight in range if the hit list shrinks (e.g. extensions load
  // asynchronously and the mount snapshot is incomplete).
  useEffect(() => {
    setActiveIndex((i) => Math.min(i, Math.max(items.length - 1, 0)));
  }, [items.length]);

  // Keep the highlighted row visible while navigating with the keyboard.
  useEffect(() => {
    if (items.length === 0) return;
    document
      .querySelector<HTMLElement>(`[data-search-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, items.length]);

  const activateItem = useCallback(
    async (item: SearchItem) => {
      if (item.kind === 'file') {
        await emitNavigateFile(item.path);
      } else if (item.kind === 'external-file') {
        // Same funnel as the typed-path path mode: the main window's
        // routePetBubbleAction 'external-path' case funnels it through
        // openExternalPaths (registers MRU + opens the external `ext:` tab
        // + focuses main).
        await emitNavigateExternalPath(item.path);
      } else if (item.kind === 'command') {
        await emitRunCommand(item.commandId);
        // The inbox command opens the extension-tool popup, which floats
        // over the user's workspace — hide the panel WITHOUT restoring the
        // previous frontmost app: the popup's own surface activates Folyn
        // (key window + Esc support), and a post-surface activation of the
        // user's app would blur the popup and its auto-hide would dismiss
        // it instantly (same fix as emitOpenExtensionTool below).
        if (item.commandId === 'action.open-inbox' && isTauri()) {
          try {
            const { invoke } = await import('@tauri-apps/api/core');
            // Adopt the pet panel's frontmost pid as the popup's close-restore
            // target — the popup opens after the panel already activated
            // Folyn, so its own open-time capture has nothing to store.
            await invoke('extension_tool_adopt_frontmost');
            await invoke('pet_panel_hide', { restoreFocus: false });
          } catch {
            // Non-fatal — the generic onDone() hide still runs.
          }
        }
      } else if (item.kind === 'builtin-translation') {
        // The translation hit's two rows: "main app" runs the registered
        // `panel.translation` command in the main window (ActivityBar page
        // switch + focus), "popup" opens the floating translation popup —
        // the main window's petHostRouter invokes `open_extension_tool_window`
        // directly for builtin:translation (no `extension.openTool.*`
        // command exists — it's not an on-disk extension).
        if (item.mode === 'main') {
          await emitRunCommand('panel.translation');
        } else {
          await emitOpenExtensionTool('builtin:translation');
        }
      } else if (item.kind === 'extension') {
        if (item.builtin) {
          // Other built-in panels route to the main window via
          // `run-command: panel.<name>` when such a command is registered;
          // built-ins without one fall back to open-extension-tool which
          // opens the Extensions settings tab.
          const { getCommands } = await import('@/services/commandRegistry');
          const cmdId = `panel.${item.extensionId.replace(/^builtin:/, '')}`;
          if (getCommands().some((c) => c.id === cmdId)) {
            await emitRunCommand(cmdId);
          } else {
            await emitOpenExtensionTool(item.extensionId);
          }
        } else {
          await emitOpenExtensionTool(item.extensionId);
        }
      }
      onDone();
    },
    [onDone],
  );

  useImperativeHandle(
    ref,
    () => ({
      moveNext: () => setActiveIndex((i) => Math.min(i + 1, items.length - 1)),
      movePrev: () => setActiveIndex((i) => Math.max(i - 1, 0)),
      activate: () => {
        const item = items[activeIndex];
        if (item) activateItem(item);
      },
    }),
    [items, activeIndex, activateItem],
  );

  if (!q) return <div className="pet-panel-search-empty" />;

  return (
    <div className="pet-panel-search-results" role="listbox">
      {total === 0 && (
        <div className="pet-panel-search-empty">
          {t('pet:search.noResults')}
        </div>
      )}
      {extensionVisualRows.length > 0 && (
        <section className="pet-panel-search-group">
          <div className="pet-panel-search-group-label">
            {t('pet:search.extensions')}
          </div>
          {extensionVisualRows.map((vr, i) => {
            // The extensions group is FIRST in the flattened render order and
            // every visual row is exactly one button, so the in-group index IS
            // the flattened `data-search-index` (command/file groups offset
            // from this array's length below).
            const index = i;
            // The two translation rows replace the single built-in row's
            // generic title; both keep the row's icon + description.
            const isTranslationMain = vr.kind === 'translation-main';
            const isTranslationPopup = vr.kind === 'translation-popup';
            const title = isTranslationMain
              ? t('pet:search.translationMain')
              : isTranslationPopup
                ? t('pet:search.translationPopup')
                : vr.row.nameKey
                  ? t(vr.row.nameKey)
                  : vr.row.entry.name;
            // Functional description: built-in rows carry a descKey (i18n),
            // third-party rows carry manifest `description`. Falls back to the
            // id·version sub when neither is present so the row isn't blank.
            const desc =
              vr.row.builtin && vr.row.descKey
                ? t(vr.row.descKey)
                : (vr.row.description ?? '');
            const sub =
              desc ||
              (vr.row.builtin
                ? vr.row.entry.id
                : `${vr.row.entry.id} · v${vr.row.entry.version}`);
            const item: SearchItem = isTranslationMain
              ? { kind: 'builtin-translation', mode: 'main' }
              : isTranslationPopup
                ? { kind: 'builtin-translation', mode: 'popup' }
                : {
                    kind: 'extension',
                    extensionId: vr.row.entry.id,
                    builtin: !!vr.row.builtin,
                  };
            return (
            <button
              key={
                isTranslationMain
                  ? `${vr.row.entry.id}:main`
                  : isTranslationPopup
                    ? `${vr.row.entry.id}:popup`
                    : vr.row.entry.id
              }
              type="button"
              data-search-index={index}
              className={`pet-panel-search-item is-with-icon${index === activeIndex ? ' is-active' : ''}`}
              role="option"
              aria-selected={index === activeIndex}
              title={desc || undefined}
              onClick={() => activateItem(item)}
            >
              <ExtensionIcon icon={vr.row.icon} iconDark={vr.row.iconDark} name={title} size={16} />
              <span className="pet-panel-search-item-text">
                <span className="pet-panel-search-item-title">{title}</span>
                <span className="pet-panel-search-item-sub">{sub}</span>
              </span>
            </button>
            );
          })}
        </section>
      )}
      {commandHits.length > 0 && (
        <section className="pet-panel-search-group">
          <div className="pet-panel-search-group-label">
            {t('pet:search.commands')}
          </div>
          {commandHits.map((c, i) => {
            const index = extensionVisualRows.length + i;
            return (
            <button
              key={c.id}
              type="button"
              data-search-index={index}
              className={`pet-panel-search-item is-with-icon${index === activeIndex ? ' is-active' : ''}`}
              role="option"
              aria-selected={index === activeIndex}
              onClick={() => activateItem({ kind: 'command', commandId: c.id })}
            >
              <Terminal size={16} className="pet-panel-search-item-glyph" />
              <span className="pet-panel-search-item-text">
                <span className="pet-panel-search-item-title">{c.title}</span>
              </span>
            </button>
            );
          })}
        </section>
      )}
      {fileHits.length > 0 && (
        <section className="pet-panel-search-group">
          <div className="pet-panel-search-group-label">
            {t('pet:search.files')}
          </div>
          {fileHits.map((f, i) => {
            const index = extensionVisualRows.length + commandHits.length + i;
            return (
            <button
              key={f.path}
              type="button"
              data-search-index={index}
              className={`pet-panel-search-item is-with-icon${index === activeIndex ? ' is-active' : ''}`}
              role="option"
              aria-selected={index === activeIndex}
              onClick={() => activateItem({ kind: 'file', path: f.path })}
            >
              <FileIcon filename={f.name} />
              <span className="pet-panel-search-item-text">
                <span className="pet-panel-search-item-title">{f.name}</span>
                <span className="pet-panel-search-item-sub">{f.path}</span>
              </span>
            </button>
            );
          })}
        </section>
      )}
      {/* External files — AFTER the vault Files group, mirroring the Files
          panel's vault-then-external layout. Sources: pinned folder trees +
          MRU (already deduped in externalCandidates). Sub = absolute path. */}
      {externalFileHits.length > 0 && (
        <section className="pet-panel-search-group">
          <div className="pet-panel-search-group-label">
            {t('pet:search.externalFiles')}
          </div>
          {externalFileHits.map((f, i) => {
            const index =
              extensionVisualRows.length + commandHits.length + fileHits.length + i;
            return (
            <button
              key={f.path}
              type="button"
              data-search-index={index}
              className={`pet-panel-search-item is-with-icon${index === activeIndex ? ' is-active' : ''}`}
              role="option"
              aria-selected={index === activeIndex}
              onClick={() => activateItem({ kind: 'external-file', path: f.path })}
            >
              <FileIcon filename={f.name} />
              <span className="pet-panel-search-item-text">
                <span className="pet-panel-search-item-title">{f.name}</span>
                <span className="pet-panel-search-item-sub">{f.path}</span>
              </span>
            </button>
            );
          })}
        </section>
      )}
    </div>
  );
});

/** Open a vault file in the main editor via the bubble-action jump router. */
async function emitNavigateFile(path: string): Promise<void> {
  if (!isTauri()) return;
  try {
    const { emit } = await import('@tauri-apps/api/event');
    await emit('pet://bubble-action', {
      type: 'navigate',
      target: { kind: 'file', id: path },
      source: 'pet-panel-search',
    });
  } catch {
    // Non-fatal.
  }
}

/** Run a registered command in the main window. */
async function emitRunCommand(commandId: string): Promise<void> {
  if (!isTauri()) return;
  try {
    if (commandId === 'action.open-inbox' || commandId.startsWith('extension.openTool.')) {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('extension_tool_match_pet_panel');
      // Mirror emitOpenExtensionTool: adopt the pet panel's frontmost pid as
      // the tool popup's close-restore target. Without this, hide-time
      // restore has no pid and closing the popup leaves Folyn's main window
      // on top of the user's app (the reported focus-steal bug).
      await invoke('extension_tool_adopt_frontmost');
    }
    const { emit } = await import('@tauri-apps/api/event');
    await emit('pet://menu-action', { action: 'run-command', commandId });
    if (commandId === 'action.open-inbox' || commandId.startsWith('extension.openTool.')) {
      const { invoke } = await import('@tauri-apps/api/core');
      // Same tail as emitOpenExtensionTool: the tool popup's surface
      // activates Folyn, so the panel must hide WITHOUT restoring focus —
      // otherwise the user's app is re-activated and the just-surfaced
      // popup blurs into the unpinned auto-hide ("chip click opens
      // nothing" regression).
      await invoke('pet_panel_hide', { restoreFocus: false });
    }
  } catch {
    // Non-fatal.
  }
}

/** Open a extension's tool window (popup) in the main window. Exported for
 *  the compact launcher's tiles (`PetPanelToolTile` via `PetPanelApp`) — they
 *  re-fire the exact same open path (emit menu-action + hide the panel) as a
 *  picked search row. */
export async function emitOpenExtensionTool(extensionId: string): Promise<void> {
  if (!isTauri()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('extension_tool_match_pet_panel');
    // Adopt the pet panel's frontmost pid as the popup's close-restore target
    // — the popup opens after the panel already activated Folyn, so its own
    // open-time capture has nothing to store.
    await invoke('extension_tool_adopt_frontmost');
    const { emit } = await import('@tauri-apps/api/event');
    await emit('pet://menu-action', { action: 'open-extension-tool', extensionId });
    // NO focus restore here: the tool popup's own surface
    // (surface_extension_tool_panel) activates Folyn so the popup is key and
    // Esc works. Restoring the user's previous app would deactivate Folyn
    // AFTER the popup surfaces → the popup blurs → the unpinned blur
    // auto-hide instantly dismisses it (the "chip click opens nothing" bug).
    // The popup still floats over the user's workspace either way — it's an
    // overlay panel.
    await invoke('pet_panel_hide', { restoreFocus: false });
  } catch {
    // Non-fatal.
  }
}

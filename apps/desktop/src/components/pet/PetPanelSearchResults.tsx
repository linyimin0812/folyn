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
//  - Extensions occupy one keyboard slot each. The main window resolves
//    the requested destination against its live page and command registries.

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
  useRef,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { AppWindow, PictureInPicture2, Terminal } from 'lucide-react';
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
import type { ExtensionOpenTarget, PetMenuActionPayload } from './PetContextMenu';
import { extensionMode, extensionTarget, mainModifier, mainModifierLabel } from './extensionTargets';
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
  activate(preferMain?: boolean): void;
  /** Complete a path-mode candidate into the search query — implemented only
   *  by the path results component (PRD 11-28-open-external-path); the input's
   *  Tab/→ handling gates on path mode, so the normal results never see it. */
  completeSelection?(): void;
}

/** One flattened search hit, in render order (apps → extensions → commands → files
 *  → external files). index maps 1:1 onto the DOM buttons
 *  (`data-search-index`), so ArrowUp/ArrowDown/Enter can drive the UI. */
type SearchItem =
  | { kind: 'app'; path: string }
  | { kind: 'file'; path: string }
  | { kind: 'external-file'; path: string }
  | { kind: 'command'; commandId: string }
  | { kind: 'extension'; row: ExtensionRow };

function ApplicationIcon({ path }: { path: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    invoke<string | null>('pet_app_icon', { path }).then((icon) => {
      if (!cancelled && icon) setSrc(icon);
    }).catch(() => { /* Keep the generic icon if the system has none. */ });
    return () => { cancelled = true; };
  }, [path]);

  return src
    ? <img src={src} alt="" draggable={false} className="size-6 shrink-0 object-contain" onError={() => setSrc(undefined)} />
    : <AppWindow size={24} className="pet-panel-search-item-glyph" />;
}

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
  // Same gate as the ActivityBar translation icon + `panel.translation`
  // command: a disabled translation panel must not surface in search.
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
  const [apps, setApps] = useState<{ name: string; path: string }[]>([]);
  const appRequest = useRef(0);
  const [appError, setAppError] = useState<string>();
  const navigated = useRef(false);
  useEffect(() => {
    if (isExtMode) return;
    let cancelled = false;
    invoke<typeof apps>('pet_list_apps').then((list) => {
      if (!cancelled && list) setApps(list);
    }).catch((error) => console.warn('Application search unavailable', error));
    return () => { cancelled = true; };
  }, [isExtMode]);

  const appHits = isExtMode ? [] : apps
    .filter((app) => matches(q, app.name, app.path.split(/[\\/]/).pop()?.replace(/\.(app|lnk)$/i, '')))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(q.toLowerCase()))
      - Number(a.name.toLowerCase().startsWith(q.toLowerCase())))
    .slice(0, MAX_PER_GROUP);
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
  // A matching built-in already offers its main action on the row.
  // Keep the command searchable when only its own title or keywords match.
  const panelCommands = new Set(extensionHits
    .filter((row) => row.builtin)
    .map((row) => row.entry.id.replace(/^builtin:/, 'panel.')));
  const commandHits = q
    ? commands
        .filter((c) => !panelCommands.has(c.id) && matches(q, c.title, ...(c.keywords ?? [])))
        .slice(0, MAX_PER_GROUP)
    : [];
  const total =
    appHits.length + fileHits.length + commandHits.length + extensionHits.length + externalFileHits.length;

  // Flattened hit list in render order (apps → extensions → commands → files →
  // external files): index maps 1:1 onto the DOM buttons (`data-search-index`),
  // so ArrowUp/ArrowDown/Enter can drive the UI.
  const items = useMemo<SearchItem[]>(
    () => [
      ...appHits.map((app): SearchItem => ({ kind: 'app', path: app.path })),
      ...extensionHits.map((row): SearchItem => ({ kind: 'extension', row })),
      ...commandHits.map((c): SearchItem => ({ kind: 'command', commandId: c.id })),
      ...fileHits.map((f): SearchItem => ({ kind: 'file', path: f.path })),
      ...externalFileHits.map((f): SearchItem => ({ kind: 'external-file', path: f.path })),
    ],
    [appHits, fileHits, commandHits, extensionHits, externalFileHits],
  );

  // A new query starts with the first result highlighted.
  useEffect(() => {
    navigated.current = false;
    setAppError(undefined);
    setActiveIndex(0);
    // A slow application launch must not dismiss a newly opened search.
    return () => { appRequest.current++; };
  }, [query]);

  // Preserve a result already chosen while the application list was loading.
  const previousApps = useRef(appHits.length);
  useEffect(() => {
    if (navigated.current && previousApps.current === 0 && appHits.length) {
      setActiveIndex((index) => index + appHits.length);
    }
    previousApps.current = appHits.length;
  }, [appHits.length]);

  // Keep the highlight in range if the hit list shrinks (e.g. extensions load
  // asynchronously and the mount snapshot is incomplete).
  useEffect(() => {
    setActiveIndex((i) => Math.min(i, Math.max(items.length - 1, 0)));
  }, [items.length]);

  const pointerSelection = useRef(false);
  function rowEvents(index: number) {
    return {
      onMouseMove: () => {
        navigated.current = true;
        if (index === activeIndex) return;
        pointerSelection.current = true;
        setActiveIndex(index);
      },
      onFocus: () => { navigated.current = true; setActiveIndex(index); },
    };
  }

  // Keep the highlighted row visible while navigating with the keyboard.
  useEffect(() => {
    if (pointerSelection.current) {
      pointerSelection.current = false;
      return;
    }
    if (items.length === 0) return;
    document
      .querySelector<HTMLElement>(`[data-search-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, items.length]);

  const activateItem = useCallback(
    async (item: SearchItem, preferMain = false) => {
      if (item.kind === 'app') {
        const request = ++appRequest.current;
        try {
          await invoke('pet_open_app', { path: item.path });
          if (request !== appRequest.current) return;
        } catch {
          if (request !== appRequest.current) return;
          setAppError(t('pet:search.appOpenFailed'));
          return;
        }
      } else if (item.kind === 'file') {
        await emitNavigateFile(item.path);
      } else if (item.kind === 'external-file') {
        // Same funnel as the typed-path path mode: the main window's
        // routePetBubbleAction 'external-path' case funnels it through
        // openExternalPaths (registers MRU + opens the external `ext:` tab
        // + focuses main).
        await emitNavigateExternalPath(item.path);
      } else if (item.kind === 'command') {
        await emitRunCommand(item.commandId);
      } else {
        const id = item.row.entry.id;
        await emitOpenExtensionTool(id, extensionTarget(extensionMode(id, item.row), preferMain));
        return;
      }
      onDone();
    },
    [onDone, t],
  );

  useImperativeHandle(
    ref,
    () => ({
      moveNext: () => { navigated.current = true; setActiveIndex((i) => Math.max(0, Math.min(i + 1, items.length - 1))); },
      movePrev: () => { navigated.current = true; setActiveIndex((i) => Math.max(i - 1, 0)); },
      activate: (preferMain = false) => {
        const item = items[activeIndex];
        if (item) void activateItem(item, preferMain);
      },
    }),
    [items, activeIndex, activateItem],
  );

  if (!q) return <div className="pet-panel-search-empty" />;

  return (
    <div className="pet-panel-search-results" role="listbox">
      {appError && <div className="pet-panel-search-status" role="alert">{appError}</div>}
      {appHits.length > 0 && (
        <section className="pet-panel-search-group">
          <div className="pet-panel-search-group-label">{t('pet:search.applications')}</div>
          {appHits.map((app, index) => (
            <button
              key={app.path}
              type="button"
              {...rowEvents(index)}
              data-search-index={index}
              className={`pet-panel-search-item is-with-icon${index === activeIndex ? ' is-active' : ''}`}
              role="option"
              aria-selected={index === activeIndex}
              title={app.path}
              onClick={() => void activateItem(items[index])}
            >
              <ApplicationIcon path={app.path} />
              <span className="pet-panel-search-item-title">{app.name}</span>
            </button>
          ))}
        </section>
      )}
      {total === 0 && (
        <div className="pet-panel-search-empty">
          {t('pet:search.noResults')}
        </div>
      )}
      {extensionHits.length > 0 && (
        <section className="pet-panel-search-group">
          <div className="pet-panel-search-group-label">
            {t('pet:search.extensions')}
          </div>
          {extensionHits.map((row, i) => {
            const index = appHits.length + i;
            const id = row.entry.id;
            const mode = extensionMode(id, row);
            const active = index === activeIndex;
            const title = row.nameKey ? t(row.nameKey) : row.entry.name;
            const desc = row.descKey ? t(row.descKey) : row.description;
            const primary = mode === 'main' ? t('pet:search.main') : t('pet:search.popup');
            const item: SearchItem = { kind: 'extension', row };
            return (
              <div key={id} {...rowEvents(index)} className={`pet-extension-row${active ? ' is-active' : ''}`}>
                <button
                  type="button"
                  data-search-index={index}
                  className={`pet-panel-search-item is-with-icon${active ? ' is-active' : ''}`}
                  role="option"
                  aria-selected={active}
                  title={desc || undefined}
                  onClick={(event) => void activateItem(item, mainModifier(event))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && mainModifier(event) && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void activateItem(item, true);
                    }
                  }}
                >
                  <ExtensionIcon icon={row.icon} iconDark={row.iconDark} name={title} size={16} />
                  <span className="pet-panel-search-item-text">
                    <span className="pet-panel-search-item-title">{title}</span>
                    <span className="pet-panel-search-item-sub">
                      {desc || (row.builtin ? id : `${id} · v${row.entry.version}`)}
                    </span>
                  </span>
                  {mode && (
                    <span className="pet-extension-action">
                      {mode === 'main' ? <AppWindow size={13} /> : <PictureInPicture2 size={13} />}
                      {primary}<kbd>↵</kbd>
                    </span>
                  )}
                </button>
                {mode === 'both' && (
                  <button
                    type="button"
                    className="pet-extension-action pet-extension-main"
                    title={t('pet:extensionTool.openMain')}
                    onClick={() => void activateItem(item, true)}
                  >
                    <AppWindow size={13} />
                    {t('pet:search.main')}<kbd>{mainModifierLabel}↵</kbd>
                  </button>
                )}
              </div>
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
            const index = appHits.length + extensionHits.length + i;
            return (
            <button
              key={c.id}
              type="button"
              {...rowEvents(index)}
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
            const index = appHits.length + extensionHits.length + commandHits.length + i;
            return (
            <button
              key={f.path}
              type="button"
              {...rowEvents(index)}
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
              appHits.length + extensionHits.length + commandHits.length + fileHits.length + i;
            return (
            <button
              key={f.path}
              type="button"
              {...rowEvents(index)}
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

/** Search and tiles share one handoff. Never reposition a running popup
 * or adopt the previous app when navigating directly to the main window. */
export async function emitOpenExtensionTool(
  extensionId: string,
  target?: ExtensionOpenTarget,
): Promise<void> {
  if (!isTauri()) return;
  try {
    if (target !== 'main') {
      await invoke('extension_tool_match_pet_panel');
      await invoke('extension_tool_adopt_frontmost');
    }
    const { emit } = await import('@tauri-apps/api/event');
    await emit<PetMenuActionPayload>('pet://menu-action', {
      action: 'open-extension-tool', extensionId, target,
    });
  } catch (err) {
    console.warn('[pet-panel] Failed to launch extension', err);
  } finally {
    await invoke('pet_panel_hide', { restoreFocus: false }).catch((err) => {
      console.warn('[pet-panel] Failed to hide launcher', err);
    });
  }
}

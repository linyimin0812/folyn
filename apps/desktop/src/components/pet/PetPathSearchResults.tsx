// Pet-panel path-mode search results (PRD 11-28-open-external-path).
//
// Rendered in the panel body while the search query is path-shaped — the
// pet-panel sibling of the command palette's path panel, reusing the same
// pathInputService pipeline (live resolution status + shell-style
// completions) and the same interaction model (↑↓ select, Tab/→ complete,
// Enter/click ACCEPT a selected completion into the query — v2 semantics:
// fill, not open — and open the TYPED path only when nothing is selected).
//
// Cross-window routing (the panel is a separate JS realm): opens do NOT call
// editorIoService directly — they emit `pet://bubble-action` with an
// `external-path` target, and the main window's routePetBubbleAction funnels
// it through `openExternalPaths` (file → external tab, folder → Files-panel
// external folder) — the same router every other external open entry point
// uses.
//
// Mode split with the older `/`-prefix extension browse convention
// (2026-09-19): a bare `/` or a single-segment `/xyz` keeps extension mode;
// multi-segment `/a/b` (the realistic pasted-path shape) and every other
// path form (`~/…`, `$HOME/…`, `C:\…`) take path mode. See
// `isPetPathModeQuery`.

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Folder } from 'lucide-react';
import { FileIcon } from '@/components/icons/FileIcon';
import {
  isPathQuery,
  resolvePathQuery,
  splitPathQuery,
  type PathCompletion,
  type PathResolution,
} from '@/services/pathInputService';
import { isTauri } from '@/utils/platform';

/**
 * Path-mode gate for the pet-panel search — `isPathQuery` minus the
 * `/`-prefix extension browse convention the pet search already owns. A
 * bare `/` lists every extension and `/xyz` filters extensions by `xyz`
 * (user convention, kept intact); `/a/b` has a second segment, which no
 * extension filter can usefully consume, so it reads as an absolute path.
 */
export function isPetPathModeQuery(query: string): boolean {
  if (!isPathQuery(query)) return false;
  const q = query.trim();
  if (q.startsWith('/')) {
    const rest = q.slice(1);
    return rest.includes('/') || rest.includes('\\');
  }
  return true;
}

interface PetPathSearchResultsProps {
  /** Raw search query (drives completion insertion via splitPathQuery). */
  query: string;
  /** Debounced resolution from usePathQuery (null while pending). */
  resolution: PathResolution | null;
  /** Debounced completions from usePathQuery. */
  completions: PathCompletion[];
  /** Called after an actual open (Enter with NO row active) — the caller
   *  hides the results. Accepting a completion never calls it: the results
   *  stay mounted for the next completion round. */
  onDone: () => void;
  /** Rewrites the search query (accept/completion insertion). */
  onQueryChange: (q: string) => void;
}

/** Imperative keyboard controls driven by the panel's search input. Mirrors
 *  PetPanelSearchResultsHandle (plus completeSelection, optional on the
 *  shared interface so both components satisfy it). */
export interface PetPathSearchResultsHandle {
  moveNext(): void;
  movePrev(): void;
  activate(preferMain?: boolean): void;
  /** Complete the selected (or first) completion into the search query. */
  completeSelection(): void;
}

export const PetPathSearchResults = forwardRef<
  PetPathSearchResultsHandle,
  PetPathSearchResultsProps
>(function PetPathSearchResults(
  { query, resolution, completions, onDone, onQueryChange },
  ref,
) {
  const { t } = useTranslation();
  // -1 = nothing selected: Enter then opens the TYPED path (the palette's
  // contract) instead of whatever candidate happens to be first — pasting a
  // folder path with a trailing separator and hitting Enter must open the
  // folder itself, not its first child.
  const [activeIndex, setActiveIndex] = useState(-1);

  // A new query restarts navigation with nothing selected.
  useEffect(() => {
    setActiveIndex(-1);
  }, [query]);

  // Keep the selection in range when the completion list shrinks/arrives.
  useEffect(() => {
    setActiveIndex((i) => (i < completions.length ? i : -1));
  }, [completions.length]);

  // Keep the highlighted row visible while navigating with the keyboard.
  useEffect(() => {
    if (completions.length === 0) return;
    document
      .querySelector<HTMLElement>(`[data-search-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, completions.length]);

  const acceptCompletion = (sel: PathCompletion) => {
    // Accept a completion into the query (v2 Enter semantics: fill, not
    // open): dirs gain a trailing separator so the next round lists the
    // folder's contents, and the query change resets the active row — the
    // NEXT Enter then opens the typed path. No emit, no onDone.
    const { prefix, separator } = splitPathQuery(query);
    onQueryChange(prefix + sel.name + (sel.kind === 'dir' ? separator : ''));
  };

  const completeSelection = () => {
    // Shell-like: with no row selected, Tab completes the first candidate.
    const idx = activeIndex >= 0 ? activeIndex : 0;
    const sel = completions[idx];
    if (!sel) return;
    acceptCompletion(sel);
  };

  const openPath = async (absPath: string) => {
    await emitNavigateExternalPath(absPath);
    onDone();
  };

  const activate = async () => {
    // v2 Enter semantics: an active row ACCEPTS into the query (no emit, no
    // onDone — the panel keeps browsing); with nothing active, Enter opens
    // the typed path.
    const sel = activeIndex >= 0 ? completions[activeIndex] : undefined;
    if (sel) {
      acceptCompletion(sel);
      return;
    }
    // Fresh resolution — the debounced props can lag the query; the open
    // action must reflect exactly what is typed now.
    const res = await resolvePathQuery(query);
    if (res && (res.status === 'file' || res.status === 'dir')) {
      await openPath(res.absPath);
    }
    // missing / inaccessible → no-op (the status row already says why).
  };

  useImperativeHandle(
    ref,
    () => ({
      moveNext: () => setActiveIndex((i) => Math.min(i + 1, completions.length - 1)),
      movePrev: () => setActiveIndex((i) => Math.max(i - 1, -1)),
      activate: () => {
        void activate();
      },
      completeSelection,
    }),
    [completions.length, activate, completeSelection, acceptCompletion],
  );

  return (
    <div className="pet-panel-search-results" role="listbox">
      {resolution && (
        <div className={`pet-panel-search-status${resolution.status === 'file' || resolution.status === 'dir' ? '' : ' is-error'}`}>
          <span className="pet-panel-search-status-mark">
            {resolution.status === 'file' || resolution.status === 'dir' ? '✓' : '✗'}
          </span>
          <span className="pet-panel-search-status-label">
            {resolution.status === 'file'
              ? t('pet:search.pathFile')
              : resolution.status === 'dir'
                ? t('pet:search.pathFolder')
                : resolution.status === 'missing'
                  ? t('pet:search.pathMissing')
                  : t('pet:search.pathInaccessible')}
          </span>
          <span className="pet-panel-search-status-path" title={resolution.absPath}>
            {resolution.absPath}
          </span>
        </div>
      )}
      {completions.length > 0 && (
        <section className="pet-panel-search-group">
          <div className="pet-panel-search-group-label">
            {t('pet:search.pathCompletions')}
          </div>
          {completions.map((c, i) => (
            <button
              key={c.absPath}
              type="button"
              data-search-index={i}
              className={`pet-panel-search-item is-with-icon${i === activeIndex ? ' is-active' : ''}`}
              role="option"
              aria-selected={i === activeIndex}
              title={c.absPath}
              onClick={() => acceptCompletion(c)}
            >
              {c.kind === 'dir' ? (
                <Folder size={16} className="pet-panel-search-item-glyph" />
              ) : (
                <FileIcon filename={c.name} />
              )}
              <span className="pet-panel-search-item-text">
                <span className="pet-panel-search-item-title">
                  {c.name}
                  {c.kind === 'dir' ? '/' : ''}
                </span>
                <span className="pet-panel-search-item-sub">{c.absPath}</span>
              </span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
});

/** Open a typed absolute path in the main window via the bubble-action jump
 *  router — same channel PetPanelSearchResults uses for vault files, with an
 *  `external-path` target so the main window routes through
 *  `openExternalPaths` (folders register in the Files panel, files open as
 *  external tabs) instead of the vault-relative `openFile`. Exported for
 *  PetPanelSearchResults — its 「外部文件」 group re-fires the exact same
 *  open path as the path-mode results (PRD 12-09-pet-search-external-files). */
export async function emitNavigateExternalPath(absPath: string): Promise<void> {
  if (!isTauri()) return;
  try {
    const { emit } = await import('@tauri-apps/api/event');
    await emit('pet://bubble-action', {
      type: 'navigate',
      target: { kind: 'external-path', id: absPath },
      source: 'pet-panel-search',
    });
  } catch {
    // Non-fatal.
  }
}

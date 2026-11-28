import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useCommandPaletteStore, type PaletteItem } from '@/store/commandPaletteStore';
import { buildHighlightSegments, groupLabelZh } from './commandPaletteHelpers';
import { useTranslation } from 'react-i18next';
import { usePathQuery } from '@/hooks/usePathQuery';
import {
  resolvePathQuery,
  splitPathQuery,
  type PathCompletion,
  type PathResolution,
} from '@/services/pathInputService';
import * as editorIoService from '@/services/editorIoService';

/**
 * Unified command palette (⌘P / Ctrl+P).
 *
 * Renders only when {@link useCommandPaletteStore.isOpen} is true. Reuses the
 * existing `.dlg` overlay/dialog styling rather than introducing new overlay CSS.
 *
 * Path mode (PRD 11-28-open-external-path): while the query is path-shaped
 * (`/…`, `~/…`, `$HOME/…`, `C:\…`) the list swaps to a path panel — a live
 * ✓/✗ resolution row for the typed path plus shell-style completions from
 * the parent directory. The mode is derived from the query on every render
 * (never sticky), so backspacing below the path prefix returns to fuzzy
 * search automatically.
 *
 * Keyboard handling lives on the input element (stopPropagation so the global
 * `App.tsx` keydown handler does not double-trigger while the palette is open).
 * The global Cmd/Ctrl+P toggle-close still works because the input does not
 * handle that key combo. In path mode: ↑↓ move the completion selection,
 * Tab / → (caret at end) complete the selected segment, Enter ACCEPTS the
 * selected completion into the query (v2 semantics: fill, not open — dirs
 * gain a trailing separator so their contents list next; the query change
 * resets the selection) and only opens the TYPED path when nothing is
 * selected (no-op when it doesn't exist — two Enters = drill in, then
 * open). Clicking a completion row accepts it like Enter. Esc closes.
 */
export function CommandPalette() {
  const { t } = useTranslation();
  const isOpen = useCommandPaletteStore((s) => s.isOpen);
  const query = useCommandPaletteStore((s) => s.query);
  const selectedIndex = useCommandPaletteStore((s) => s.selectedIndex);
  const groups = useCommandPaletteStore((s) => s.list.groups);
  const items = useCommandPaletteStore((s) => s.list.items);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // ponytail: source gate. 'keyboard' for ArrowUp/Down; 'mouse' otherwise.
  // Suppresses the hover→scroll→mouseenter feedback loop and typing-driven scroll.
  const selectionSourceRef = useRef<'keyboard' | 'mouse'>('mouse');

  // Path mode state (resolution/completions debounced in the hook; the
  // completion selection lives here because it is pure UI).
  const { isPath: pathMode, resolution, completions } = usePathQuery(query);
  const [completionIndex, setCompletionIndex] = useState(-1);
  // A new query restarts completion navigation with nothing selected —
  // Enter then means "open the typed path", not "open whatever matched".
  useEffect(() => {
    setCompletionIndex(-1);
  }, [query]);
  // Clamp against a shrinking list (async completions may arrive shorter
  // than the previous selection).
  const clampedCompletionIndex =
    completionIndex < completions.length ? completionIndex : -1;

  // Focus + select input when the palette opens.
  useEffect(() => {
    if (isOpen && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isOpen]);

  // Scroll the selected row into view as the selection moves — keyboard only.
  useEffect(() => {
    if (!isOpen) return;
    if (selectionSourceRef.current !== 'keyboard') return;
    const container = listRef.current;
    if (!container) return;
    const idx = pathMode ? clampedCompletionIndex : selectedIndex;
    const row = container.querySelector<HTMLElement>(`[data-palette-idx="${idx}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, isOpen, items.length, pathMode, clampedCompletionIndex, completions.length]);

  if (!isOpen) return null;

  const close = () => useCommandPaletteStore.getState().close();
  const setQuery = (q: string) => useCommandPaletteStore.getState().setQuery(q);
  const moveSelection = (delta: number) => {
    selectionSourceRef.current = 'keyboard';
    useCommandPaletteStore.getState().moveSelection(delta);
  };
  const runSelected = () => useCommandPaletteStore.getState().runSelected();
  const select = (index: number) => {
    selectionSourceRef.current = 'mouse';
    useCommandPaletteStore.getState().select(index);
  };
  const runCommand = (id: string) => useCommandPaletteStore.getState().runCommand(id);

  // ── Path mode handlers ────────────────────────────────────────────────
  const openPath = (absPath: string) => {
    close();
    // Shared routing for every external open entry point: stat → dir adds a
    // Files-panel external folder, file opens as an external tab.
    void editorIoService.openExternalPaths([absPath]);
  };

  const moveCompletion = (delta: number) => {
    selectionSourceRef.current = 'keyboard';
    const len = completions.length;
    if (len === 0) return;
    setCompletionIndex((idx) => {
      if (idx < 0) return delta > 0 ? 0 : len - 1;
      let next = (idx + delta) % len;
      if (next < 0) next += len;
      return next;
    });
  };

  const fillCompletion = (sel: PathCompletion) => {
    // Accept a completion into the query: dirs gain a trailing separator so
    // the next completion round lists the folder's contents. The query
    // change resets the selection (effect above), so the NEXT Enter falls
    // through to "open the typed path" — fill, then open.
    const { prefix, separator } = splitPathQuery(query);
    setQuery(prefix + sel.name + (sel.kind === 'dir' ? separator : ''));
  };

  const completeSegment = () => {
    // Shell-like: with no row selected, Tab completes the first candidate.
    const idx = clampedCompletionIndex >= 0 ? clampedCompletionIndex : 0;
    const sel = completions[idx];
    if (!sel) return;
    fillCompletion(sel);
  };

  const acceptOrOpen = async () => {
    // v2 Enter semantics: a selected row ACCEPTS into the query (fill, not
    // open — the palette stays mounted, the query change resets the
    // selection); only with nothing selected does Enter open the typed path.
    const sel =
      clampedCompletionIndex >= 0 ? completions[clampedCompletionIndex] : undefined;
    if (sel) {
      fillCompletion(sel);
      return;
    }
    // Fresh resolution — the debounced hook state can lag the query (paste +
    // immediate Enter inside the debounce window); the open action must
    // reflect exactly what is typed now.
    const res = await resolvePathQuery(query);
    if (res && (res.status === 'file' || res.status === 'dir')) {
      openPath(res.absPath);
    }
    // missing / inaccessible → no-op (the status row already says why).
  };

  const handlePathKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        e.stopPropagation();
        moveCompletion(1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        e.stopPropagation();
        moveCompletion(-1);
        break;
      case 'Tab':
        e.preventDefault();
        e.stopPropagation();
        completeSegment();
        break;
      case 'ArrowRight': {
        // Complete only when the caret sits at the end — mid-string
        // ArrowRight keeps its caret-move meaning.
        const el = e.currentTarget;
        const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
        if (atEnd) {
          e.preventDefault();
          e.stopPropagation();
          completeSegment();
        }
        break;
      }
      case 'Enter':
        e.preventDefault();
        e.stopPropagation();
        void acceptOrOpen();
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        close();
        break;
      default:
        break;
    }
  };
  // ──────────────────────────────────────────────────────────────────────

  // Track the flat index across groups so keyboard nav aligns with `selectedIndex`.
  let flatIndex = -1;

  return (
    <div
      className="dlg-overlay"
      onMouseDown={close}
      style={{ background: 'transparent', backdropFilter: 'none', animation: 'none', alignItems: 'flex-start', paddingTop: '25vh' }}
    >
      <div
        className="dlg"
        onMouseDown={(e) => e.stopPropagation()}
        style={{ width: 560, maxHeight: '50vh', boxShadow: 'none', animation: 'none', overflow: 'hidden' }}
      >
        <div className="dlg-body" style={{ gap: 0, padding: 0 }}>
          <input
            ref={inputRef}
            className="dlg-input"
            style={{ borderRadius: 0, border: 'none', borderBottom: '1px solid var(--brd)' }}
            placeholder={t('shell:commandPalette.placeholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // Stop propagation so the global App handler doesn't also fire.
              if (pathMode) {
                handlePathKeyDown(e);
                return;
              }
              switch (e.key) {
                case 'ArrowDown':
                  e.preventDefault();
                  e.stopPropagation();
                  moveSelection(1);
                  break;
                case 'ArrowUp':
                  e.preventDefault();
                  e.stopPropagation();
                  moveSelection(-1);
                  break;
                case 'Enter':
                  e.preventDefault();
                  e.stopPropagation();
                  runSelected();
                  break;
                case 'Escape':
                  e.preventDefault();
                  e.stopPropagation();
                  close();
                  break;
                default:
                  break;
              }
            }}
          />
          <div
            ref={listRef}
            className="overflow-y-auto scrollbar-thin"
            style={{ maxHeight: 'calc(50vh - 48px)' }}
          >
            {pathMode ? (
              <div>
                {resolution && <PathStatusRow resolution={resolution} />}
                {completions.length > 0 && (
                  <div className="py-1">
                    <div className="px-3 py-1.5 text-[11px] font-semibold text-t3 uppercase tracking-wide">
                      {t('shell:commandPalette.path.completions')}
                    </div>
                    {completions.map((c, i) => (
                      <PathCompletionRow
                        key={c.absPath}
                        item={c}
                        index={i}
                        selected={i === clampedCompletionIndex}
                        onSelect={() => {
                          selectionSourceRef.current = 'mouse';
                          setCompletionIndex(i);
                        }}
                        onAccept={() => fillCompletion(c)}
                      />
                    ))}
                  </div>
                )}
              </div>
            ) : items.length === 0 ? (
              <div className="py-6 px-4 text-center text-t2 text-[13px]">{t('shell:commandPalette.noMatch')}</div>
            ) : (
              groups.map((group) => {
                if (group.items.length === 0) return null;
                return (
                  <div key={group.id} className="py-1">
                    <div className="px-3 py-1.5 text-[11px] font-semibold text-t3 uppercase tracking-wide">
                      {groupLabelZh(group)}
                    </div>
                    {group.items.map((item) => {
                      flatIndex += 1;
                      const idx = flatIndex;
                      const isSelected = idx === selectedIndex;
                      return (
                        <PaletteRow
                          key={item.command.id}
                          item={item}
                          index={idx}
                          selected={isSelected}
                          onSelect={() => select(idx)}
                          onRun={() => runCommand(item.command.id)}
                        />
                      );
                    })}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

interface PaletteRowProps {
  item: PaletteItem;
  index: number;
  selected: boolean;
  onSelect: () => void;
  onRun: () => void;
}

function PaletteRow({ item, index, selected, onSelect, onRun }: PaletteRowProps) {
  const segments = buildHighlightSegments(item.command.title, item.matches);
  return (
    <div
      data-palette-idx={index}
      className={`flex items-center gap-2 px-3 py-1.5 text-[13px] cursor-pointer transition-[background] duration-100 ${
        selected ? 'bg-accdim text-t1' : 'text-t2 hover:bg-hov'
      }`}
      onMouseEnter={onSelect}
      onClick={onRun}
    >
      {item.command.icon && <span className="text-t3 text-[13px]">{item.command.icon}</span>}
      <span className="flex-1 truncate">
        {segments.map((seg, i) =>
          seg.matched ? (
            <span key={i} className="text-acc font-semibold">{seg.text}</span>
          ) : (
            <span key={i}>{seg.text}</span>
          ),
        )}
      </span>
    </div>
  );
}

/** Status row for the typed path: ✓ file / ✓ folder / ✗ missing / ✗
 *  inaccessible (PRD's inline-feedback requirement — a typo'd path must say
 *  so, not fail silently). */
function PathStatusRow({ resolution }: { resolution: PathResolution }) {
  const { t } = useTranslation();
  const ok = resolution.status === 'file' || resolution.status === 'dir';
  const labelKey =
    resolution.status === 'file'
      ? 'shell:commandPalette.path.statusFile'
      : resolution.status === 'dir'
        ? 'shell:commandPalette.path.statusFolder'
        : resolution.status === 'missing'
          ? 'shell:commandPalette.path.statusMissing'
          : 'shell:commandPalette.path.statusInaccessible';
  return (
    <div className="flex items-center gap-2 px-3 py-2 text-[13px] border-b border-brd">
      <span className={ok ? 'text-green' : 'text-red'}>{ok ? '✓' : '✗'}</span>
      <span className={`font-semibold ${ok ? 'text-t1' : 'text-red'}`}>{t(labelKey)}</span>
      <span className="flex-1 truncate text-t3" title={resolution.absPath}>
        {resolution.absPath}
      </span>
    </div>
  );
}

interface PathCompletionRowProps {
  item: PathCompletion;
  index: number;
  selected: boolean;
  onSelect: () => void;
  /** Accepts the row's path into the query (v2: fill, not open). */
  onAccept: () => void;
}

function PathCompletionRow({ item, index, selected, onSelect, onAccept }: PathCompletionRowProps) {
  return (
    <div
      data-palette-idx={index}
      className={`flex items-center gap-2 px-3 py-1.5 text-[13px] cursor-pointer transition-[background] duration-100 ${
        selected ? 'bg-accdim text-t1' : 'text-t2 hover:bg-hov'
      }`}
      onMouseEnter={onSelect}
      onClick={onAccept}
    >
      {item.kind === 'dir' ? <FolderGlyph /> : <FileGlyph />}
      <span className="flex-1 truncate">{item.name}</span>
      {item.kind === 'dir' && <span className="text-t3 text-[12px]">/</span>}
    </div>
  );
}

function FolderGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0 text-t3"
    >
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </svg>
  );
}

function FileGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0 text-t3"
    >
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
    </svg>
  );
}

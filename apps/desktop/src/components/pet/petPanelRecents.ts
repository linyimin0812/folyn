/**
 * petPanelRecents — turn `petStore.recentExtensionIds` (MRU) and
 * `petStore.pinnedExtensionIds` (fixed order) into the tile models the compact
 * launcher renders (PRD 12-11-pet-panel-utools-look +
 * 12-11-pet-panel-pinned-extensions).
 *
 * Extracted from the old `PetSearchRecents` chip row so the two consumers of
 * the tile rows — `PetPanelCompactBody` (renders the tiles) and
 * `PetPanelApp` (owns the grid selection + Enter-to-open keyboard handling) —
 * resolve the SAME lists. If the app resolved its own copy, the keyboard
 * selection index and the rendered tiles could disagree about which entry is
 * at index N (e.g. after a disabled third-party extension is filtered out).
 *
 * Resolution rules:
 *  - Resolve application paths against the native catalog. Missing apps
 *    are skipped before applying the tile limit.
 *  - `extensionStore.rows` resolves the display name + icon. Built-in rows
 *    carry `nameKey` (i18n); third-party rows use `entry.name`.
 *  - A disabled third-party extension is SKIPPED: its
 *    `extension.openTool.*` command is unregistered while inactive, so the
 *    tile would open nothing (the "clickable but unopenable" bug).
 *  - Some builtin tool popups have no extension row at all (`builtin:inbox`
 *    is a tool popup, not an on-disk extension) → static name fallback + a
 *    `fallback` discriminator so the tile can paint its glyph.
 *  - Anything else without a row uses the raw id as its label.
 *
 * Both sections are EXACTLY ONE row of `PET_PANEL_TILE_COLUMNS` (7) tiles: the
 * compact body's height is a constant (`PET_PANEL_COMPACT_HEIGHT`), so a
 * second row would push the last section out of the frame.
 *
 * Filtering is RENDER-ONLY (see `resolveToolTiles`): nothing here writes back
 * to the store, so an uninstalled / disabled extension keeps its slot and
 * returns to it when it comes back.
 */

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { PetApplication } from './petPanelApps';
import { PET_APP_ID_PREFIX, usePetStore } from '@/store/petStore';
import { extensionMode } from './extensionTargets';
import { useExtensionStore, type ExtensionOpenMode, type ExtensionRow } from '@/store/extensionStore';

/** Tile columns of the compact launcher. Both the 最近使用 and the 已固定
 *  sections are one row of this many tiles. MUST match
 *  `.pet-panel-tile-grid`'s `grid-template-columns` in `pet.css`. */
export const PET_PANEL_TILE_COLUMNS = 7;

export interface PetPanelTool {
  /** Stable launcher id, including the app: prefix for applications. */
  id: string;
  appPath?: string;
  mode?: ExtensionOpenMode;
  /** Display label (already translated for built-ins). */
  name: string;
  /** Raw icon source from the extension row: inline SVG, emoji, ThemeIcon
   *  name, or an inlined `.svg` path. Undefined when the row declares none. */
  icon?: string;
  iconDark?: string;
  /** Static glyph for a builtin tool popup that has no extension row. */
  fallback?: 'inbox';
}

/** Builtin tool popups with no extension row: name key + tile glyph. */
const BUILTIN_TOOL_FALLBACKS: Record<
  string,
  { nameKey: string; glyph: NonNullable<PetPanelTool['fallback']> }
> = {
  'builtin:inbox': { nameKey: 'pet:search.recentsInbox', glyph: 'inbox' },
};

/**
 * Resolve launcher ids into tile models (order preserved; the store already
 * dedupes each list). Pure so the grid keyboard math can be unit-tested
 * without mounting the panel.
 *
 * Disabled third-party extensions and missing applications are skipped
 * for display ONLY — the caller never writes the filtered list
 * back, so the persisted entry survives and reappears in place once the
 * extension is reinstalled / re-enabled.
 */
export function resolveToolTiles(
  ids: readonly string[],
  rows: readonly ExtensionRow[],
  t: (key: string) => string,
  apps: readonly PetApplication[] = [],
): PetPanelTool[] {
  const tools: PetPanelTool[] = [];
  for (const id of ids) {
    if (tools.length >= PET_PANEL_TILE_COLUMNS) break;
    if (id.startsWith(PET_APP_ID_PREFIX)) {
      const path = id.slice(PET_APP_ID_PREFIX.length);
      const app = apps.find((candidate) => candidate.path === path);
      if (app) tools.push({ id, appPath: path, name: app.name });
      continue;
    }
    const row = rows.find((r) => r.entry.id === id);
    if (row && !row.builtin && !row.entry.enabled) continue;
    const fallback = BUILTIN_TOOL_FALLBACKS[id];
    const nameKey = row?.nameKey ?? fallback?.nameKey;
    tools.push({
      id,
      mode: extensionMode(id, row),
      name: nameKey ? t(nameKey) : row ? row.entry.name : id,
      icon: row?.icon,
      iconDark: row?.iconDark,
      fallback: fallback?.glyph,
    });
  }
  return tools;
}

/** React view of {@link resolveToolTiles} over the MRU list. Subscribes to the
 *  MRU + extension rows and memoizes the result so consumers get a stable
 *  array for their dependency lists. */
export function usePetPanelRecentTools(apps: readonly PetApplication[]): PetPanelTool[] {
  const { t } = useTranslation();
  const ids = usePetStore((s) => s.recentExtensionIds);
  const rows = useExtensionStore((s) => s.rows);
  // `t` is a generic overloaded translator; wrap it so the resolver's plain
  // `(key: string) => string` signature is satisfied explicitly.
  return useMemo(
    () => resolveToolTiles(ids, rows, (key: string) => t(key), apps),
    [ids, rows, t, apps],
  );
}

/** React view of {@link resolveToolTiles} over the pinned list. Same rows /
 *  icon path as the recents — a pinned tile must look identical to the same
 *  tool in the 最近使用 row. */
export function usePetPanelPinnedTools(): PetPanelTool[] {
  const { t } = useTranslation();
  const ids = usePetStore((s) => s.pinnedExtensionIds);
  const rows = useExtensionStore((s) => s.rows);
  return useMemo(
    () => resolveToolTiles(ids, rows, (key: string) => t(key)),
    [ids, rows, t],
  );
}

/** Grid cursor. `row` is the SECTION index (0 = 最近使用, 1 = 已固定) — the
 *  sections keep their absolute positions even when one of them is empty, so
 *  the rendered selection never jumps sections when a list empties out. */
export interface TileSelection {
  row: number;
  col: number;
}

export type TileArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

/** First non-empty row at/after `from` (forward), then before it (backward). */
function nearestNonEmptyRow(rows: readonly number[], from: number): number {
  for (let r = from; r < rows.length; r += 1) if ((rows[r] ?? 0) > 0) return r;
  for (let r = from - 1; r >= 0; r -= 1) if ((rows[r] ?? 0) > 0) return r;
  return -1;
}

/**
 * Clamp a selection into the rows grid: the row into range, the column into
 * that row's tile count. A row that became EMPTY (e.g. every recent tool got
 * disabled) hands the cursor to the nearest non-empty row instead of leaving
 * it on a row with no tiles — otherwise Enter would open nothing.
 *
 * Returns `sel` itself when it is already valid so a `setState` call with this
 * result bails out (same reference → no re-render).
 */
export function clampTileSelection(
  rows: readonly number[],
  sel: TileSelection,
): TileSelection {
  if (rows.length === 0) return sel.row === 0 && sel.col === 0 ? sel : { row: 0, col: 0 };
  const row = Math.min(Math.max(sel.row, 0), rows.length - 1);
  const count = rows[row] ?? 0;
  if (count > 0) {
    const col = Math.min(Math.max(sel.col, 0), count - 1);
    return row === sel.row && col === sel.col ? sel : { row, col };
  }
  const fallbackRow = nearestNonEmptyRow(rows, row);
  // Nothing to select anywhere: normalize to the start cursor so the state
  // does not drift into rows that render no tiles.
  if (fallbackRow < 0) return sel.row === 0 && sel.col === 0 ? sel : { row: 0, col: 0 };
  const col = Math.min(Math.max(sel.col, 0), (rows[fallbackRow] ?? 1) - 1);
  return { row: fallbackRow, col };
}

/**
 * Two-row arrow-key step over `rows` (tile counts per section, in display
 * order — `[recents.length, pinned.length]`).
 *
 *  - `←/→` move inside the CURRENT row and clamp at its edges.
 *  - `↑/↓` move to the nearest NON-EMPTY row above/below and clamp the column
 *    into the new row's length (a shorter 已固定 row cannot leave the cursor
 *    past its last tile).
 *  - An empty row never receives the cursor, so an empty 最近使用 section does
 *    not swallow an ↑ from 已固定.
 *
 * Deliberately NOT wrapping: in a launcher this small a wrap from the last
 * tile back to the first reads as a random jump (the highlight teleports
 * across the panel), so the edges clamp instead.
 */
export function moveTileGridSelection(
  rows: readonly number[],
  sel: TileSelection,
  key: TileArrowKey,
): TileSelection {
  const total = rows.reduce((sum, n) => sum + n, 0);
  if (total === 0) return { row: 0, col: 0 };
  const cur = clampTileSelection(rows, sel);
  switch (key) {
    case 'ArrowLeft':
      return cur.col === 0 ? cur : { row: cur.row, col: cur.col - 1 };
    case 'ArrowRight': {
      const last = (rows[cur.row] ?? 1) - 1;
      return cur.col >= last ? cur : { row: cur.row, col: cur.col + 1 };
    }
    case 'ArrowUp':
    case 'ArrowDown': {
      const step = key === 'ArrowUp' ? -1 : 1;
      for (let r = cur.row + step; r >= 0 && r < rows.length; r += step) {
        const count = rows[r] ?? 0;
        if (count > 0) {
          const col = Math.min(cur.col, count - 1);
          return { row: r, col };
        }
      }
      return cur;
    }
  }
}

/**
 * petPanelRecents — turn `petStore.recentExtensionIds` (MRU) into the tile
 * models the compact launcher renders (PRD 12-11-pet-panel-utools-look).
 *
 * Extracted from the old `PetSearchRecents` chip row so the two consumers of
 * the recents list — `PetPanelCompactBody` (renders the tiles) and
 * `PetPanelApp` (owns the grid selection + Enter-to-open keyboard handling) —
 * resolve the SAME list. If the app resolved its own copy, the keyboard
 * selection index and the rendered tiles could disagree about which entry is
 * at index N (e.g. after a disabled third-party extension is filtered out).
 *
 * Resolution rules (unchanged from the chip row — keep them in sync):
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
 * Capped at `PET_PANEL_RECENT_COLUMNS` (7) — the grid is exactly ONE row, and
 * everything older is reachable through 「全部扩展 ›」 (the bare-`/` browse
 * mode), so a second row would only push the footer out of the frame.
 */

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { usePetStore } from '@/store/petStore';
import { useExtensionStore, type ExtensionRow } from '@/store/extensionStore';

/** Grid columns of the compact launcher. MUST match
 *  `.pet-panel-tile-grid`'s `grid-template-columns` in `pet.css` (and the
 *  row-major arrow-key math in `PetPanelApp`). */
export const PET_PANEL_RECENT_COLUMNS = 7;

export interface PetPanelRecentTool {
  /** Extension id / tool id — the argument to `emitOpenExtensionTool`. */
  id: string;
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
  { nameKey: string; glyph: NonNullable<PetPanelRecentTool['fallback']> }
> = {
  'builtin:inbox': { nameKey: 'pet:search.recentsInbox', glyph: 'inbox' },
};

/**
 * Resolve MRU extension ids into tile models (order preserved, deduped by the
 * store already). Pure so the grid keyboard math can be unit-tested without
 * mounting the panel.
 */
export function resolveRecentTools(
  ids: readonly string[],
  rows: readonly ExtensionRow[],
  t: (key: string) => string,
  limit: number = PET_PANEL_RECENT_COLUMNS,
): PetPanelRecentTool[] {
  const tools: PetPanelRecentTool[] = [];
  for (const id of ids) {
    if (tools.length >= limit) break;
    const row = rows.find((r) => r.entry.id === id);
    if (row && !row.builtin && !row.entry.enabled) continue;
    const fallback = BUILTIN_TOOL_FALLBACKS[id];
    const nameKey = row?.nameKey ?? fallback?.nameKey;
    tools.push({
      id,
      name: nameKey ? t(nameKey) : row ? row.entry.name : id,
      icon: row?.icon,
      iconDark: row?.iconDark,
      fallback: fallback?.glyph,
    });
  }
  return tools;
}

/** React view of {@link resolveRecentTools}: subscribes to the MRU list + the
 *  extension rows and memoizes the result so consumers get a stable array for
 *  their dependency lists. */
export function usePetPanelRecentTools(): PetPanelRecentTool[] {
  const { t } = useTranslation();
  const ids = usePetStore((s) => s.recentExtensionIds);
  const rows = useExtensionStore((s) => s.rows);
  // `t` is a generic overloaded translator; wrap it so the resolver's plain
  // `(key) => string` signature is satisfied explicitly.
  return useMemo(
    () => resolveRecentTools(ids, rows, (key: string) => t(key)),
    [ids, rows, t],
  );
}

/**
 * Row-major arrow-key step. Returns the next selected index for a grid of
 * `count` tiles laid out in `columns` columns, or `index` unchanged when the
 * move would leave the grid.
 *
 * Deliberately NOT wrapping: in a one-row launcher a wrap from the last tile
 * back to the first reads as a random jump (the user sees the highlight
 * teleport across the panel), so the edges clamp instead. Vertical moves are
 * plain `± columns` maths on the row-major grid — on the single-row launcher
 * ↓ finds no row below (stays put) and ↑ falls into row 0, i.e. the first
 * tile.
 */
export function moveTileSelection(
  index: number,
  key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown',
  count: number,
  columns: number = PET_PANEL_RECENT_COLUMNS,
): number {
  if (count <= 0) return 0;
  const clamped = Math.min(Math.max(index, 0), count - 1);
  switch (key) {
    case 'ArrowLeft':
      return Math.max(0, clamped - 1);
    case 'ArrowRight':
      return Math.min(count - 1, clamped + 1);
    case 'ArrowUp':
      return Math.max(0, clamped - columns);
    case 'ArrowDown': {
      const next = clamped + columns;
      return next < count ? next : clamped;
    }
  }
}

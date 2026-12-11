import { describe, it, expect } from 'vitest';
import {
  clampTileSelection,
  moveTileGridSelection,
  resolveToolTiles,
  type TileSelection,
} from './petPanelRecents';
import type { ExtensionRow } from '@/store/extensionStore';

/** Minimal `ExtensionRow` for the resolution tests (only the fields the
 *  resolver reads exist on the real row too). */
function row(id: string, name: string, extra: { enabled?: boolean; builtin?: boolean; nameKey?: string } = {}) {
  return {
    entry: {
      id,
      name,
      version: '1.0.0',
      tier: 'sandbox' as const,
      trusted: true,
      integrity: {},
      enabled: extra.enabled ?? true,
    },
    state: 'active' as const,
    builtin: extra.builtin,
    nameKey: extra.nameKey,
  } as unknown as ExtensionRow;
}

const t = (key: string) => `t:${key}`;

describe('resolveToolTiles', () => {
  it('resolves names from nameKey / entry.name / the id, in list order', () => {
    const rows = [
      row('builtin:translation', 'builtin:translation', {
        builtin: true,
        nameKey: 'settings:appearance.panels.translation.label',
      }),
      row('carousel', 'Carousel'),
    ];
    const tools = resolveToolTiles(['builtin:translation', 'carousel', 'unknown'], rows, t);
    expect(tools.map((x) => x.id)).toEqual(['builtin:translation', 'carousel', 'unknown']);
    expect(tools[0].name).toBe('t:settings:appearance.panels.translation.label');
    expect(tools[1].name).toBe('Carousel');
    // No row at all → the raw id stands in for the label.
    expect(tools[2].name).toBe('unknown');
  });

  it('falls back to the static builtin glyph for builtin tool popups', () => {
    const tools = resolveToolTiles(['builtin:inbox'], [], t);
    expect(tools[0].fallback).toBe('inbox');
    expect(tools[0].name).toBe('t:pet:search.recentsInbox');
  });

  it('resolves the AI chat tool popup through the same fallback (name key + glyph)', () => {
    // AI chat is an ordinary builtin TOOL since PRD 12-11-pet-chat-tool-popup
    // and ships pinned by default — it has no extension row, so the tile must
    // resolve its label + glyph statically exactly like the Inbox.
    const tools = resolveToolTiles(['builtin:ai-chat'], [], t);
    expect(tools[0].fallback).toBe('ai-chat');
    expect(tools[0].name).toBe('t:pet:search.recentsAiChat');
  });

  it('skips disabled third-party rows (their open command is unregistered)', () => {
    const rows = [row('carousel', 'Carousel', { enabled: false }), row('other', 'Other')];
    const tools = resolveToolTiles(['carousel', 'other'], rows, t);
    expect(tools.map((x) => x.id)).toEqual(['other']);
  });

  it('caps the result at one row (7) — the second section uses the same cap', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `ext-${i}`);
    const rows = ids.map((id) => row(id, id));
    expect(resolveToolTiles(ids, rows, t)).toHaveLength(7);
  });
});

describe('clampTileSelection', () => {
  const rows = [3, 2];

  it('returns the same object when the selection is already valid', () => {
    const sel: TileSelection = { row: 1, col: 1 };
    expect(clampTileSelection(rows, sel)).toBe(sel);
  });

  it('clamps the row and the column into range', () => {
    expect(clampTileSelection(rows, { row: 5, col: 9 })).toEqual({ row: 1, col: 1 });
    expect(clampTileSelection(rows, { row: -1, col: -2 })).toEqual({ row: 0, col: 0 });
  });

  it('moves the cursor to the nearest non-empty row when its row emptied', () => {
    // 最近使用 emptied out while the cursor sat in it → the cursor falls to
    // the pinned row instead of pointing at nothing (Enter would open nothing).
    expect(clampTileSelection([0, 2], { row: 0, col: 1 })).toEqual({ row: 1, col: 1 });
    // …and the reverse direction when the pinned row empties.
    expect(clampTileSelection([3, 0], { row: 1, col: 1 })).toEqual({ row: 0, col: 1 });
  });

  it('keeps (0,0) when every row is empty', () => {
    expect(clampTileSelection([0, 0], { row: 1, col: 4 })).toEqual({ row: 0, col: 0 });
  });
});

describe('moveTileGridSelection', () => {
  it('←/→ move inside the current row and clamp at its edges', () => {
    const rows = [3, 2];
    expect(moveTileGridSelection(rows, { row: 0, col: 0 }, 'ArrowLeft')).toEqual({ row: 0, col: 0 });
    expect(moveTileGridSelection(rows, { row: 0, col: 0 }, 'ArrowRight')).toEqual({ row: 0, col: 1 });
    expect(moveTileGridSelection(rows, { row: 0, col: 2 }, 'ArrowRight')).toEqual({ row: 0, col: 2 });
    // Never crosses into the other row — that is what ↑↓ are for.
    expect(moveTileGridSelection(rows, { row: 1, col: 1 }, 'ArrowRight')).toEqual({ row: 1, col: 1 });
    expect(moveTileGridSelection(rows, { row: 1, col: 1 }, 'ArrowLeft')).toEqual({ row: 1, col: 0 });
  });

  it('↑/↓ switch rows and clamp the column into the new row length', () => {
    const rows = [3, 2];
    expect(moveTileGridSelection(rows, { row: 0, col: 2 }, 'ArrowDown')).toEqual({ row: 1, col: 1 });
    expect(moveTileGridSelection(rows, { row: 1, col: 0 }, 'ArrowUp')).toEqual({ row: 0, col: 0 });
    // No row below / above → stay put (no wrap-around).
    expect(moveTileGridSelection(rows, { row: 1, col: 1 }, 'ArrowDown')).toEqual({ row: 1, col: 1 });
    expect(moveTileGridSelection(rows, { row: 0, col: 1 }, 'ArrowUp')).toEqual({ row: 0, col: 1 });
  });

  it('skips empty rows in both directions', () => {
    // 最近使用 empty: ↓ from the pinned row finds nothing below, ↑ too.
    expect(moveTileGridSelection([0, 2], { row: 1, col: 1 }, 'ArrowUp')).toEqual({ row: 1, col: 1 });
    // 已固定 empty: ↓ from 最近使用 finds no non-empty row below.
    expect(moveTileGridSelection([3, 0], { row: 0, col: 1 }, 'ArrowDown')).toEqual({ row: 0, col: 1 });
  });

  it('starts at (0,0) when there are no tiles at all', () => {
    expect(moveTileGridSelection([0, 0], { row: 1, col: 4 }, 'ArrowUp')).toEqual({ row: 0, col: 0 });
  });
});

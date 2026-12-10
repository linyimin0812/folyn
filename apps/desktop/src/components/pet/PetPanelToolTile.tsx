/**
 * PetPanelToolTile — one icon tile of the pet-panel's compact launcher grid
 * (PRD 12-11-pet-panel-utools-look).
 *
 * Layout mirrors uTools' home: a 46px icon slot above a 12.5px label, both
 * inside a 12px-radius tile. The tile is a real `<button>` so it is
 * keyboard-reachable by Tab / screen readers, but the panel's keyboard model
 * is the grid selection owned by `PetPanelApp` (`is-selected`), not DOM focus.
 *
 * Icon resolution, in order:
 *  1. `tool.icon` (inline SVG / emoji / ThemeIcon name / inlined `.svg` path)
 *     → `ExtensionIcon` in `bare` mode: the settings component already knows
 *     how to data-URI an inline SVG and substitute `currentColor` for the
 *     theme, and `bare` drops its 20px box chrome (which would render as a
 *     small chip inside the 46px slot).
 *  2. `tool.fallback` — builtin tool popups with no extension row
 *     (`builtin:inbox`) get the same glyph the old recents chip used.
 *  3. no icon at all → a first-letter block. The background hue is hashed from
 *     the id so a given tool always gets the same colour across restarts (a
 *     random or index-based hue would reshuffle the grid on every MRU change).
 */

import { Inbox } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ExtensionIcon } from '@/components/settings/ExtensionsSettings';
import type { PetPanelRecentTool } from './petPanelRecents';

interface PetPanelToolTileProps {
  tool: PetPanelRecentTool;
  /** Keyboard selection (grid cursor) — `--act` fill + a heavier label. */
  selected: boolean;
  /** Open the tool's popup (same path as a picked search result). */
  onOpen: (id: string) => void;
}

/** Stable, saturated tint for a tool id. Hash → hue keeps the colour
 *  deterministic per id; fixed saturation/lightness keeps white text legible
 *  in both themes. */
function tintForId(id: string): string {
  let hue = 0;
  for (let i = 0; i < id.length; i += 1) {
    hue = (hue * 31 + id.charCodeAt(i)) % 360;
  }
  return `hsl(${hue}, 52%, 52%)`;
}

export function PetPanelToolTile({ tool, selected, onOpen }: PetPanelToolTileProps) {
  const { t } = useTranslation();
  const initial = (tool.name.trim()[0] ?? '?').toUpperCase();
  // Fallback glyphs paint white on the tinted block; a real icon paints
  // itself and the block stays transparent.
  const useFallbackBlock = !tool.icon;

  return (
    <button
      type="button"
      className={`pet-panel-tile${selected ? ' is-selected' : ''}`}
      data-tool-id={tool.id}
      title={t('pet:search.recentsChip', { name: tool.name })}
      // Keep the click from moving focus off the search input (macOS WKWebView
      // does not focus buttons on mousedown, so the blur lands after the click
      // on other platforms). The launcher is search-first: the caret stays
      // where the user left it, exactly like the old recents chips.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onOpen(tool.id)}
    >
      <span
        className={`pet-panel-tile-icon${useFallbackBlock ? ' is-block' : ''}`}
        style={useFallbackBlock ? { background: tintForId(tool.id) } : undefined}
        aria-hidden="true"
      >
        {tool.icon ? (
          <ExtensionIcon
            icon={tool.icon}
            iconDark={tool.iconDark}
            name={tool.name}
            size={46}
            bare
          />
        ) : tool.fallback === 'inbox' ? (
          <Inbox size={24} />
        ) : (
          <span className="pet-panel-tile-letter">{initial}</span>
        )}
      </span>
      <span className="pet-panel-tile-name">{tool.name}</span>
    </button>
  );
}

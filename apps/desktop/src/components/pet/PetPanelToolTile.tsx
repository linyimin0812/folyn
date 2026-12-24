/**
 * PetPanelToolTile — one icon tile of the pet-panel's compact launcher grids
 * (PRD 12-11-pet-panel-utools-look + 12-11-pet-panel-pinned-extensions).
 *
 * Layout mirrors uTools' home: a 34px icon slot above a 12px label, both
 * inside a 12px-radius tile. The tile is a real `<button>` so it is
 * keyboard-reachable by Tab / screen readers, but the panel's keyboard model
 * is the grid selection owned by `PetPanelApp` (`is-selected`), not DOM focus.
 *
 * ── The pin is a SIBLING of the tile, not a child ──
 * The pin affordance lives at the tile's top-right corner, but `<button>`
 * elements cannot nest (HTML content model: interactive content is not
 * allowed inside interactive content — the browser would either drop the
 * inner button or make its click also activate the outer one). So both are
 * siblings inside `.pet-panel-tile-wrap`, which is `position: relative` and
 * the hover/focus target that reveals the pin. The pin's click calls
 * `stopPropagation()` anyway — the wrapper is the shared parent of both
 * buttons, so a listener added there later must not see the pin click.
 *
 * Icon resolution, in order:
 *  1. `tool.icon` (inline SVG / emoji / ThemeIcon name / inlined `.svg` path)
 *     → `ExtensionIcon` in `bare` mode: the settings component already knows
 *     how to data-URI an inline SVG and substitute `currentColor` for the
 *     theme, and `bare` drops its 20px box chrome (which would render as a
 *     small chip inside the 34px slot).
 *  2. `tool.fallback` — builtin tool popups with no extension row
 *     (`builtin:inbox`) get a static lucide glyph.
 *  3. no icon at all → a first-letter block. The background hue is hashed from
 *     the id so a given tool always gets the same colour across restarts (a
 *     random or index-based hue would reshuffle the grid on every MRU change).
 */

import { Inbox, Pin } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ExtensionIcon } from '@/components/settings/ExtensionsSettings';
import { mainModifier, mainModifierLabel } from './extensionTargets';
import { ApplicationIcon } from './petPanelApps';
import type { PetPanelTool } from './petPanelRecents';

interface PetPanelToolTileProps {
  tool: PetPanelTool;
  /** Pointer and keyboard share the same grid cursor. */
  selected: boolean;
  onSelect: () => void;
  /** Open the tool's popup (same path as a picked search result). */
  onOpen: (tool: PetPanelTool, preferMain: boolean) => void;
  /** This tool is currently pinned: clicking the pin unpins it. The pinned
   *  state is carried by the pin's accent colour (and the filled glyph) — like
   *  an unpinned tile's pin it only appears on wrapper hover / focus-within
   *  (PRD 12-11 R6: no always-on pin, the pins stay out of the way). */
  pinned: boolean;
  /** Render the pin at all. The 已固定 row is capped at one full row, so once
   *  it is full the pin is HIDDEN on unpinned tiles rather than shown
   *  disabled: a visible control that does nothing invites clicks and then
   *  needs a tooltip to explain itself. Hiding is also the cheapest signal —
   *  the affordance disappears exactly when there is no room left for it,
   *  which is more honest than a disabled pin. Pinned tiles keep their pin,
   *  and that pin (the unpin control) is never hidden. */
  showPin: boolean;
  /** Pin / unpin this tool. Never opens the tool. */
  onTogglePin: (id: string) => void;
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

export function PetPanelToolTile({
  tool,
  selected,
  onSelect,
  onOpen,
  pinned,
  showPin,
  onTogglePin,
}: PetPanelToolTileProps) {
  const { t } = useTranslation();
  const initial = (tool.name.trim()[0] ?? '?').toUpperCase();
  // Fallback glyphs paint white on the tinted block; a real icon paints
  // itself and the block stays transparent.
  const useFallbackBlock = !tool.appPath && !tool.icon;
  const pinLabel = pinned ? t('pet:search.unpin') : t('pet:search.pin');

  return (
    <div
      className="pet-panel-tile-wrap"
      onMouseMove={selected ? undefined : onSelect}
      onFocus={selected ? undefined : onSelect}
    >
      <button
        type="button"
        className={`pet-panel-tile${selected ? ' is-selected' : ''}`}
        data-tool-id={tool.id}
        title={tool.mode === 'both'
          ? t('pet:search.tileMainHint', { name: tool.name, modifier: mainModifierLabel })
          : t('pet:search.recentsChip', { name: tool.name })}
        // Keep the click from moving focus off the search input (macOS WKWebView
        // does not focus buttons on mousedown, so the blur lands after the click
        // on other platforms). The launcher is search-first: the caret stays
        // where the user left it, exactly like the old recents chips.
        onMouseDown={(e) => e.preventDefault()}
        onClick={(event) => onOpen(tool, mainModifier(event))}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && mainModifier(event) && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onOpen(tool, true);
          }
        }}
      >
        <span
          className={`pet-panel-tile-icon${useFallbackBlock ? ' is-block' : ''}`}
          style={useFallbackBlock ? { background: tintForId(tool.id) } : undefined}
          aria-hidden="true"
        >
          {tool.appPath ? (
            <ApplicationIcon path={tool.appPath} size={34} />
          ) : tool.icon ? (
            <ExtensionIcon
              icon={tool.icon}
              iconDark={tool.iconDark}
              name={tool.name}
              size={34}
              bare
            />
          ) : tool.fallback === 'inbox' ? (
            <Inbox size={18} />
          ) : (
            <span className="pet-panel-tile-letter">{initial}</span>
          )}
        </span>
        <span className="pet-panel-tile-name">{tool.name}</span>
      </button>
      {showPin && (
        <button
          type="button"
          className={`pet-panel-tile-pin${pinned ? ' is-pinned' : ''}`}
          title={pinLabel}
          aria-label={`${pinLabel}: ${tool.name}`}
          aria-pressed={pinned}
          // Same caret-preserving reason as the tile, plus: a mousedown on the
          // pin must not start a drag / focus dance on the tile beneath it.
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            // Never let the pin's click reach the tile (which would open the
            // tool) — the two are siblings, but the wrapper is inside the
            // panel and future listeners must not see this click.
            e.stopPropagation();
            onTogglePin(tool.id);
          }}
        >
          <Pin size={12} fill={pinned ? 'currentColor' : 'none'} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

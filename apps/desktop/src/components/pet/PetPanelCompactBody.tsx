/**
 * PetPanelCompactBody — the pet-panel's DEFAULT body: a uTools-style home
 * (PRD 12-11-pet-panel-utools-look, extended by
 * 12-11-pet-panel-pinned-extensions).
 *
 *   ┌ 搜索行（大号无填充输入框 + 放大镜）───────────────────────┐
 *   │ 最近使用  ↑↓←→ 选择 · ↵ 打开 · Esc 关闭            全部扩展 › │
 *   │ [tile] [tile] [tile] ...                     ← 7-column grid │
 *   │ 已固定                                                        │
 *   │ [tile] [tile] [tile] ...  (空 → 一行提示)      ← 7-column grid │
 *   └──────────────────────────────────────────────────────────────┘
 *
 * The keyboard hints live on the 最近使用 section head, NOT in a footer:
 * a separate bottom row cost 39px of height for one 11px line (PRD 12-11
 * R7), and the panel's height is content-fit.
 *
 * AI chat is NOT an entry here any more: it is an ordinary built-in tool tile
 * (`builtin:ai-chat`, pinned by default) that opens the extension-tool popup
 * like every other tool (PRD 12-11-pet-chat-tool-popup).
 *
 * Each tile re-opens an EXTENSION through the same path as a picked search
 * result (`emitOpenExtensionTool` → `pet://menu-action open-extension-tool` in
 * the main window), so the panel body needs no knowledge of the open
 * mechanics — it just calls `onOpen`. The pin affordance is a sibling button
 * on the tile wrapper (see `PetPanelToolTile`) — the body only forwards
 * `onTogglePin`. Pins (pinned or not) appear on tile hover only; the pinned
 * state is the pin's accent colour (PRD 12-11 R6).
 *
 * The 「全部扩展 ›」 affordance does NOT get its own view: the search box
 * already has a bare-`/` extension browse mode (`PetPanelSearchResults`'s
 * `isExtMode`), so the handler simply sets the query to `/`. Esc then clears
 * the query and lands back on the grid.
 *
 * Heights are content-fit — the panel window is sized to
 * `PET_PANEL_COMPACT_HEIGHT`, and every block here carries an explicit
 * line-height so the budget in that constant's comment stays exact. BOTH tile
 * grids keep a `min-height` equal to one tile row: with no recents / no pins
 * the grid is replaced by a one-line hint, and without that floor the window
 * would be ~72px taller than its content per empty section (visible dead space
 * under the last row) — and the empty 已固定 hint itself would make the window
 * jump between the empty and populated states.
 *
 * The 已固定 section head is ALWAYS rendered, even with zero pins: the empty
 * hint under it is what teaches the hover-to-pin affordance (Decision 2 in the
 * PRD), so it must be discoverable before the first pin exists.
 *
 * Presentational only: `PetPanelApp` owns the tile resolution, the grid cursor
 * and the keyboard.
 */

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useExtensionStore } from '@/store/extensionStore';
import { usePetStore, PINNED_EXTENSIONS_MAX } from '@/store/petStore';
import type { PetPanelTool } from './petPanelRecents';
import { PetPanelToolTile } from './PetPanelToolTile';

interface PetPanelCompactBodyProps {
  /** Recently used tools (already resolved + capped to one row). */
  recents: PetPanelTool[];
  /** Pinned tools (already resolved + capped to one row). */
  pinned: PetPanelTool[];
  /** Grid cursor column inside the 最近使用 row, or -1 when the cursor sits in
   *  the other section. */
  recentsSelectedIndex: number;
  /** Grid cursor column inside the 已固定 row, or -1. */
  pinnedSelectedIndex: number;
  /** Open a tool's popup (tile click / grid Enter). */
  onOpenTool: (id: string) => void;
  /** Pin / unpin a tool (tile pin click). Never opens the tool. */
  onTogglePin: (id: string) => void;
  /** Enter the full extension list (sets the search query to `/`). */
  onShowAllExtensions: () => void;
}

export function PetPanelCompactBody({
  recents,
  pinned,
  recentsSelectedIndex,
  pinnedSelectedIndex,
  onOpenTool,
  onTogglePin,
  onShowAllExtensions,
}: PetPanelCompactBodyProps) {
  const { t } = useTranslation();
  const refreshRows = useExtensionStore((s) => s.refresh);
  // Selected as the stable array (never `?? []` / a fresh `.map`) so the
  // selector cannot re-render forever — see the selector-stability rule in
  // the state-management spec.
  const pinnedIds = usePetStore((s) => s.pinnedExtensionIds);
  // The pin is hidden (not shown disabled) once the 已固定 row is full — the
  // row is a layout constant, so an 8th pin could not render anyway. Unpinning
  // stays available: pinned tiles keep their pin (revealed on hover, like
  // every other pin).
  const pinCapReached = pinnedIds.length >= PINNED_EXTENSIONS_MAX;

  // Refresh rows once on mount — mirrors PetPanelSearchResults. The panel
  // window lives as long as the app and installs happen in the main window's
  // settings; `extension://state-changed` handling lives in the results
  // component, so a panel that only ever shows the launcher still needs this
  // one read to resolve icons/names.
  useEffect(() => {
    void refreshRows();
  }, [refreshRows]);

  return (
    <div className="pet-panel-compact">
      <div className="pet-panel-section-head">
        <div className="pet-panel-section-head-left">
          <span className="pet-panel-section-title">{t('pet:search.recents')}</span>
          {/* The keyboard hints sit on the head's left group instead of a
           * separate footer row (PRD 12-11 R7): it saves the 39px the footer
           * used to cost and reads as the grid's own legend. */}
          <span className="pet-panel-keys-hint">{t('pet:panel.keysHint')}</span>
        </div>
        <button
          type="button"
          className="pet-panel-section-more"
          // Same reason as the tiles: never steal the caret from the search
          // field on mousedown.
          onMouseDown={(e) => e.preventDefault()}
          onClick={onShowAllExtensions}
        >
          {t('pet:search.allExtensions')}
          <span className="pet-panel-section-more-chevron" aria-hidden="true">
            ›
          </span>
        </button>
      </div>
      {recents.length > 0 ? (
        <div
          className="pet-panel-tile-grid"
          role="group"
          aria-label={t('pet:search.recents')}
        >
          {recents.map((tool, index) => (
            <PetPanelToolTile
              key={tool.id}
              tool={tool}
              selected={index === recentsSelectedIndex}
              onOpen={onOpenTool}
              // A tool can be in BOTH rows (pinned tools keep their MRU entry),
              // so this row must reflect the pinned list too — pinning from
              // 最近使用 has to light the pin up immediately.
              pinned={pinnedIds.includes(tool.id)}
              // At the cap the pin is hidden — EXCEPT on a tool that is already
              // pinned, whose pin is the (always available) unpin control.
              showPin={!pinCapReached || pinnedIds.includes(tool.id)}
              onTogglePin={onTogglePin}
            />
          ))}
        </div>
      ) : (
        <div className="pet-panel-tile-grid is-empty">
          <p className="pet-panel-compact-hint">{t('pet:search.recentsEmpty')}</p>
        </div>
      )}

      <div className="pet-panel-section-head">
        <span className="pet-panel-section-title">{t('pet:search.pinned')}</span>
      </div>
      {pinned.length > 0 ? (
        <div
          className="pet-panel-tile-grid"
          role="group"
          aria-label={t('pet:search.pinned')}
        >
          {pinned.map((tool, index) => (
            <PetPanelToolTile
              key={tool.id}
              tool={tool}
              selected={index === pinnedSelectedIndex}
              onOpen={onOpenTool}
              pinned
              showPin
              onTogglePin={onTogglePin}
            />
          ))}
        </div>
      ) : (
        <div className="pet-panel-tile-grid is-empty">
          <p className="pet-panel-compact-hint">{t('pet:search.pinnedEmpty')}</p>
        </div>
      )}
    </div>
  );
}

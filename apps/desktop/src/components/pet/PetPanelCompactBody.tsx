/**
 * PetPanelCompactBody — the pet-panel's DEFAULT body: a uTools-style home
 * (PRD 12-11-pet-panel-utools-look, supersedes the 12-10 chip-row launcher).
 *
 *   ┌ 搜索行（大号无填充输入框 + 放大镜 + 「/ 路径」提示）─────────┐
 *   │ 最近使用                                          全部扩展 › │
 *   │ [tile] [tile] [tile] ...                     ← 7-column grid │
 *   │ ↑↓←→ 选择 · ↵ 打开 · Esc 关闭                   💬 AI 对话    │
 *   └──────────────────────────────────────────────────────────────┘
 *
 * Each tile re-opens a recently used EXTENSION through the same path as a
 * picked search result (`emitOpenExtensionTool` → `pet://menu-action
 * open-extension-tool` in the main window), so the panel body needs no
 * knowledge of the open mechanics — it just calls `onOpen`.
 *
 * The 「全部扩展 ›」 affordance does NOT get its own view: the search box
 * already has a bare-`/` extension browse mode (`PetPanelSearchResults`'s
 * `isExtMode`), so the handler simply sets the query to `/`. Esc then clears
 * the query and lands back on the grid.
 *
 * Heights are content-fit — the panel window is sized to
 * `PET_PANEL_COMPACT_HEIGHT`, and every block here carries an explicit
 * line-height so the budget in that constant's comment stays exact. In
 * particular the tile GRID keeps a `min-height` equal to one tile row: with
 * no recents yet the body swaps the grid for a one-line hint, and without that
 * floor the window would be ~94px taller than its content (visible dead space
 * under the footer).
 *
 * Presentational only: `PetPanelApp` owns the recents resolution, the grid
 * selection index, the keyboard, the expanded-chat flag and the window resize.
 */

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useExtensionStore } from '@/store/extensionStore';
import type { PetPanelRecentTool } from './petPanelRecents';
import { PetPanelToolTile } from './PetPanelToolTile';

interface PetPanelCompactBodyProps {
  /** Recently used tools (already resolved + capped to one row). */
  tools: PetPanelRecentTool[];
  /** Grid cursor (keyboard selection) — index into `tools`. */
  selectedIndex: number;
  /** Open a tool's popup (tile click / grid Enter). */
  onOpenTool: (id: string) => void;
  /** Enter the full extension list (sets the search query to `/`). */
  onShowAllExtensions: () => void;
  /** Expand this same window into the embedded chat. */
  onExpandChat: () => void;
}

export function PetPanelCompactBody({
  tools,
  selectedIndex,
  onOpenTool,
  onShowAllExtensions,
  onExpandChat,
}: PetPanelCompactBodyProps) {
  const { t } = useTranslation();
  const refreshRows = useExtensionStore((s) => s.refresh);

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
        <span className="pet-panel-section-title">{t('pet:search.recents')}</span>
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
      {tools.length > 0 ? (
        <div
          className="pet-panel-tile-grid"
          role="group"
          aria-label={t('pet:search.recents')}
        >
          {tools.map((tool, index) => (
            <PetPanelToolTile
              key={tool.id}
              tool={tool}
              selected={index === selectedIndex}
              onOpen={onOpenTool}
            />
          ))}
        </div>
      ) : (
        <div className="pet-panel-tile-grid is-empty">
          <p className="pet-panel-compact-hint">{t('pet:search.recentsEmpty')}</p>
        </div>
      )}
      <div className="pet-panel-compact-foot">
        <span className="pet-panel-keys-hint">{t('pet:panel.keysHint')}</span>
        <button
          type="button"
          className="pet-panel-chat-toggle"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onExpandChat}
        >
          <span className="pet-panel-chat-toggle-glyph" aria-hidden="true">
            💬
          </span>
          {t('pet:panel.aiChat')}
        </button>
      </div>
    </div>
  );
}

/**
 * PetPanelCompactBody — the pet-panel's DEFAULT body (PRD
 * 12-10-pet-popup-default-page).
 *
 * The panel used to open straight into the embedded chat; it now opens as a
 * lightweight Spotlight-style launcher. This component is that launcher:
 *
 *   ┌ 最近使用 ────────────────────────────────┐
 *   │  [extension chip] [extension chip] ...   │   ← PetSearchRecents
 *   └──────────────────────────────────────────┘
 *   [💬 AI 对话]                                  ← expands to chat
 *
 * The recents row is NO LONGER focus-gated (it used to be a helper row under
 * the search box, mounted only while the caret sat in the search area). It is
 * the default content now, so it is always rendered — and, because it is the
 * whole point of the compact state, the label above it is part of this
 * component rather than the (untouched) recents row itself.
 *
 * With no recents (first launch / every extension uninstalled) a one-line hint
 * explains the search box instead of leaving the launcher blank.
 *
 * Presentational only: the parent owns the expanded flag and the window resize
 * (`pet_panel_set_size` + position clamp), this component just calls
 * `onExpandChat`.
 */

import { useTranslation } from 'react-i18next';
import { usePetStore } from '@/store/petStore';
import { PetSearchRecents } from './PetSearchRecents';

interface PetPanelCompactBodyProps {
  /** Expand the panel into the embedded chat (same-window, height grows). */
  onExpandChat: () => void;
}

export function PetPanelCompactBody({ onExpandChat }: PetPanelCompactBodyProps) {
  const { t } = useTranslation();
  // `recentExtensionIds` is the same source PetSearchRecents renders from;
  // selecting only the length keeps this component from re-rendering when an
  // id's order changes but the set stays non-empty (the row handles that).
  const hasRecents = usePetStore((s) => s.recentExtensionIds.length > 0);

  return (
    <div className="pet-panel-compact">
      {hasRecents ? (
        <section className="pet-panel-compact-recents">
          <span className="pet-panel-compact-label">{t('pet:search.recents')}</span>
          <PetSearchRecents />
        </section>
      ) : (
        <p className="pet-panel-compact-hint">{t('pet:panel.hint')}</p>
      )}
      <button
        type="button"
        className="pet-panel-chat-toggle"
        onClick={onExpandChat}
      >
        <span className="pet-panel-chat-toggle-glyph" aria-hidden="true">
          💬
        </span>
        {t('pet:panel.aiChat')}
      </button>
    </div>
  );
}

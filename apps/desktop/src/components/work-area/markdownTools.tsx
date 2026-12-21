// Markdown tool buttons shared by the Topbar (markmap, outline, presentation
// — that order) and the live-fullscreen surface. The panes no longer render a
// floating right-middle rail: the tools sit in the Topbar next to the view
// mode segment. A live-fullscreen presentation covers the Topbar, so that one
// mode keeps a single top-right presentation exit button inside the
// fullscreen surface.
//
// Behavior is shared by the Vault editor and extension-hosted file views:
// the caller passes the active mode + mode setter, so markmap in live enters
// reading + markmap through the same store (`setMarkmapMode(true)` first,
// then the mode switch), while preview/split toggle it in place. Outline
// toggles the shared `outlineVisible` flag; presentation
// toggles the shared presentation state (which already routes extension
// pages through the extension file view store).

import { TableOfContents } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ViewMode } from '@/store/editorStore';
import { useEditorViewStateStore } from '@/store/editorViewState';

const TOOL_BUTTON_CLASS =
  'tb-btn w-[30px] h-[30px] flex items-center justify-center rounded-[5px] text-sm transition-all duration-150';

function toolButtonClass(active: boolean): string {
  return `${TOOL_BUTTON_CLASS} ${active ? 'text-acc bg-accdim' : 'text-t3 hover:bg-hov hover:text-t1'}`;
}

function MarkmapIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
      <circle cx="8" cy="8" r="1.8" />
      <circle cx="2.5" cy="3" r="1.4" />
      <circle cx="13.5" cy="3" r="1.4" />
      <circle cx="2.5" cy="13" r="1.4" />
      <circle cx="13.5" cy="13" r="1.4" />
      <line x1="7" y1="7" x2="3.2" y2="3.8" />
      <line x1="9" y1="7" x2="12.8" y2="3.8" />
      <line x1="7" y1="9" x2="3.2" y2="12.2" />
      <line x1="9" y1="9" x2="12.8" y2="12.2" />
    </svg>
  );
}

function PresentationIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="9" rx="1" />
      <line x1="5.5" y1="7" x2="6.5" y2="7" />
      <line x1="8.5" y1="7" x2="9.5" y2="7" />
      <line x1="11.5" y1="7" x2="12" y2="7" />
      <path d="M 4 14 L 12 14" />
    </svg>
  );
}

interface MarkdownToolsProps {
  activeMode: ViewMode;
  onModeChange: (mode: ViewMode) => void;
}

/** Topbar markdown tools: markmap, outline, presentation. */
export function MarkdownTools({ activeMode, onModeChange }: MarkdownToolsProps) {
  const { t } = useTranslation();
  const markmapMode = useEditorViewStateStore((s) => s.markmapMode);
  const outlineVisible = useEditorViewStateStore((s) => s.outlineVisible);
  const toggleOutline = useEditorViewStateStore((s) => s.toggleOutline);
  const togglePresentationMode = useEditorViewStateStore((s) => s.togglePresentationMode);
  const markmapLabel = markmapMode ? t('editor:markmap.normal') : t('editor:markmap.mindmap');
  const outlineLabel = t('editor:outline.toggle');
  const presentationLabel = t('editor:presentation.enter');
  const toggleMarkmap = () => {
    const store = useEditorViewStateStore.getState();
    if (activeMode === 'live') {
      // Live mode's mindmap button ENTERS reading + mindmap: flag first, then
      // the mode switch (the failing-mode clear effect keys off the mode).
      store.setMarkmapMode(true);
      onModeChange('preview');
    } else {
      store.setMarkmapMode(!store.markmapMode);
    }
  };
  return (
    <>
      <button
        type="button"
        className={toolButtonClass(markmapMode)}
        onClick={toggleMarkmap}
        title={markmapLabel}
        aria-label={markmapLabel}
        aria-pressed={markmapMode}
      >
        <MarkmapIcon />
      </button>
      <button
        type="button"
        className={toolButtonClass(outlineVisible)}
        onClick={toggleOutline}
        title={outlineLabel}
        aria-label={outlineLabel}
        aria-pressed={outlineVisible}
      >
        <TableOfContents size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={toolButtonClass(false)}
        onClick={togglePresentationMode}
        title={presentationLabel}
        aria-label={presentationLabel}
      >
        <PresentationIcon />
      </button>
    </>
  );
}

/** Live-fullscreen presentation exit: the Topbar is covered by the fullscreen
 *  surface, so this single presentation button floats top-right instead. */
export function FullscreenPresentationButton() {
  const { t } = useTranslation();
  const togglePresentationMode = useEditorViewStateStore((s) => s.togglePresentationMode);
  const label = t('editor:presentation.enter');
  return (
    <button
      type="button"
      className="absolute top-3 right-3 z-10 flex items-center justify-center w-7 h-7 rounded-[6px] bg-panel border border-brd text-t2 transition-colors duration-150 hover:bg-hov hover:text-t1"
      onClick={togglePresentationMode}
      title={label}
      aria-label={label}
    >
      <PresentationIcon />
    </button>
  );
}

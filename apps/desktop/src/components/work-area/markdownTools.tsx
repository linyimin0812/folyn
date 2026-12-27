import { TableOfContents } from 'lucide-react';
import { useTranslation } from 'react-i18next';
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

/** Topbar markdown tools: markmap, outline, presentation. */
export function MarkdownTools() {
  const { t } = useTranslation();
  const markmapMode = useEditorViewStateStore((s) => s.markmapMode);
  const setMarkmapMode = useEditorViewStateStore((s) => s.setMarkmapMode);
  const outlineVisible = useEditorViewStateStore((s) => s.outlineVisible);
  const toggleOutline = useEditorViewStateStore((s) => s.toggleOutline);
  const togglePresentationMode = useEditorViewStateStore((s) => s.togglePresentationMode);
  const markmapLabel = markmapMode ? t('editor:markmap.normal') : t('editor:markmap.mindmap');
  const outlineLabel = t('editor:outline.toggle');
  const presentationLabel = t('editor:presentation.enter');
  return (
    <>
      <button
        type="button"
        className={toolButtonClass(markmapMode)}
        onClick={() => setMarkmapMode(!markmapMode)}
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

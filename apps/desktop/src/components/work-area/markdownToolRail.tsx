// Shared right-middle floating tool rail for the markdown reading + live
// views (PRD §12): same style, same position, same three buttons — markmap,
// outline, presentation (that order). Extracted from PreviewPane so the two
// panes render literally the same buttons and cannot drift apart.
//
// Hover scoping: buttons are faint at rest and clear while the OWNING pane is
// hovered — the pane root carries `group/<name>` (PreviewPane: `group/prev`,
// EditorPane: `group/live`) and each button's class carries the matching
// `group-hover/<name>:opacity-70`. The group-hover classes must stay static
// strings for Tailwind's extractor (it scans raw source, template literals
// would be missed) — hence the GROUP_HOVER lookup below instead of
// interpolation.

import { useTranslation } from 'react-i18next';
import { useEditorViewStateStore } from '@/store/editorViewState';

/** Pane-root group names the rail buttons scope their hover to. */
export type MarkdownRailGroup = 'prev' | 'live';

/** Static per-group hover classes (see file header for why they are literals). */
const GROUP_HOVER: Record<MarkdownRailGroup, string> = {
  prev: 'group-hover/prev:opacity-70',
  live: 'group-hover/live:opacity-70',
};

/** Rail container: absolute at the right-middle of the owning pane. */
export const MARKDOWN_TOOL_RAIL_CLASS = 'absolute right-2 top-1/2 -translate-y-1/2 z-10 flex flex-col gap-1.5';

/**
 * Quiet floating tool button: bare icon, faint at rest, clearer while the
 * owning pane is hovered, full + hover fill on the button itself. Active
 * state = accent icon at full opacity. Shared by the reading and live rails.
 */
export function markdownToolClass(active = false, group: MarkdownRailGroup = 'prev'): string {
  return `flex items-center justify-center w-7 h-7 rounded-[6px] cursor-pointer transition-[opacity,color,background-color] duration-[140ms] hover:opacity-100 hover:bg-hov ${active ? 'opacity-100 text-acc' : `opacity-35 ${GROUP_HOVER[group]} text-t2 hover:text-t1`}`;
}

interface RailButtonProps {
  group: MarkdownRailGroup;
}

/** Outline toggle — same behavior in both views (`toggleOutline`). */
export function OutlineRailButton({ group }: RailButtonProps) {
  const { t } = useTranslation();
  const outlineVisible = useEditorViewStateStore((s) => s.outlineVisible);
  const toggleOutline = useEditorViewStateStore((s) => s.toggleOutline);
  const label = t('editor:outline.toggle');
  return (
    <button
      className={markdownToolClass(outlineVisible, group)}
      onClick={toggleOutline}
      title={label}
      aria-label={label}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
        <line x1="2" y1="3.5" x2="14" y2="3.5" />
        <line x1="4" y1="6.5" x2="14" y2="6.5" />
        <line x1="4" y1="9.5" x2="14" y2="9.5" />
        <line x1="2" y1="12.5" x2="14" y2="12.5" />
      </svg>
    </button>
  );
}

/** Presentation mode toggle (fullscreen deck of the active markdown doc). */
export function PresentationRailButton({ group }: RailButtonProps) {
  const { t } = useTranslation();
  const togglePresentationMode = useEditorViewStateStore((s) => s.togglePresentationMode);
  const label = t('editor:presentation.enter');
  return (
    <button
      className={markdownToolClass(false, group)}
      onClick={togglePresentationMode}
      title={label}
      aria-label={label}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
        <rect x="1.5" y="2.5" width="13" height="9" rx="1" />
        <line x1="5.5" y1="7" x2="6.5" y2="7" />
        <line x1="8.5" y1="7" x2="9.5" y2="7" />
        <line x1="11.5" y1="7" x2="12" y2="7" />
        <path d="M 4 14 L 12 14" />
      </svg>
    </button>
  );
}

interface MarkmapRailButtonProps extends RailButtonProps {
  /** Whether markmap is currently ON (drives the title + accent state). */
  active: boolean;
  /**
   * Reading view: toggle markmap in place. Live view: enter markmap (switch
   * to reading + turn it on) — the owning pane decides, the button stays the
   * same.
   */
  onClick: () => void;
}

/** Markmap toggle/enter — reading toggles in place, live enters reading+map. */
export function MarkmapRailButton({ group, active, onClick }: MarkmapRailButtonProps) {
  const { t } = useTranslation();
  const label = active ? t('editor:markmap.normal') : t('editor:markmap.mindmap');
  return (
    <button
      className={markdownToolClass(active, group)}
      onClick={onClick}
      title={label}
      aria-label={label}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round">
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
    </button>
  );
}

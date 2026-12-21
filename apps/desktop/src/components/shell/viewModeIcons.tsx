/**
 * View-mode icons shared by the top bar's mode segment and any other surface
 * that offers the same view-mode switch. One definition, so the
 * glyphs never drift between the top bar and an extension-hosted file view.
 */

import type { ViewMode } from 'folyn-extension-sdk';

// The edit glyph (a pencil), shared by Markdown's `edit` mode and every other
// file type's edit mode so the toolbar's edit control reads the same everywhere.
const EDIT_GLYPH = (
  <>
    <path d="M11.5 1.5l3 3-9 9H2.5v-3l9-9z" />
    <line x1="9" y1="4" x2="12" y2="7" />
  </>
);

// Keyed by the Markdown provider's mode ids. `edit` uses the shared edit
// glyph; live, split and preview keep Markdown-specific glyphs.
export const MARKDOWN_MODE_ICONS: Partial<Record<ViewMode, React.ReactNode>> = {
  edit: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {EDIT_GLYPH}
    </svg>
  ),
  live: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.5 2.5H11M1.5 6.5H7M1.5 10.5H4" />
      <path d="m6.25 14.25.75-3 5.25-5.25a1.59 1.59 0 0 1 2.25 2.25L9.25 13.5zM11.25 7l2.25 2.25" />
    </svg>
  ),
  split: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <line x1="8" y1="2.5" x2="8" y2="13.5" />
    </svg>
  ),
  preview: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 4C6.25 2.5 3.75 2.25 1.25 2.75v10c2.5-.5 5-.25 6.75 1.25 1.75-1.5 4.25-1.75 6.75-1.25v-10C12.25 2.25 9.75 2.5 8 4Zm0 0v10" />
    </svg>
  ),
};

export const VIEW_MODE_ICONS: Record<ViewMode, React.ReactNode> = {
  live: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9.5 2.25H4A1.75 1.75 0 0 0 2.25 4v8A1.75 1.75 0 0 0 4 13.75h8A1.75 1.75 0 0 0 13.75 12v-.75" />
      <path d="M5.1 5.9h3.2M5.1 9.5h3.2" />
      <path d="M11 4h3M12.5 4v5M11 9h3" />
    </svg>
  ),
  split: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <line x1="8" y1="2.5" x2="8" y2="13.5" />
    </svg>
  ),
  edit: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
      {EDIT_GLYPH}
    </svg>
  ),
  preview: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
      <path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z" />
      <circle cx="8" cy="8" r="2" />
    </svg>
  ),
  visual: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3">
      <path d="M11.5 1.5l3 3-9 9H2.5v-3l9-9z" />
      <line x1="9" y1="4" x2="12" y2="7" />
    </svg>
  ),
  source: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.75 4.5 1.5 8l3.25 3.5M11.25 4.5 14.5 8l-3.25 3.5" />
      <path d="m9.5 3.25-3 9.5" />
    </svg>
  ),
};

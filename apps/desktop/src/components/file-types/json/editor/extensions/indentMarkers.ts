/**
 * Shared indentation-marker extension for the JSON viewer's CodeMirror
 * editors (Json5CodeMirror + DiffPane's merge editors).
 *
 * Colors follow the app's [data-theme] via CSS variables — the same pattern
 * folynHighlightStyle's var(--cm-*) tokens use. The library's defaults are
 * near-invisible on a light background (#F0F1F2 on #fff), so the JSON
 * viewer pins themed values (--cm-indent / --cm-indent-active in index.css)
 * instead.
 */
import { indentationMarkers } from '@replit/codemirror-indentation-markers';

export const jsonIndentMarkerColors = {
  light: 'var(--cm-indent)',
  dark: 'var(--cm-indent)',
  activeLight: 'var(--cm-indent-active)',
  activeDark: 'var(--cm-indent-active)',
} as const;

export const jsonIndentMarkers = indentationMarkers({
  colors: { ...jsonIndentMarkerColors },
});

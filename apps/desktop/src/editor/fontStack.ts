/**
 * Monospace fallback chain for the editor surface.
 *
 * The chosen editor font is usually a webfont; if it has not loaded yet (or is
 * unavailable offline) an inline `font-family: "DM Mono"` with no fallback
 * drops the editor to the browser default serif, which breaks column
 * alignment, indent guides and the caret. Always end the stack in monospace.
 */
export const MONO_FALLBACK =
  "'SF Mono', ui-monospace, 'JetBrains Mono', 'Fira Code', Menlo, Consolas, monospace";

export function editorFontStack(font: string): string {
  return font ? `${font}, ${MONO_FALLBACK}` : MONO_FALLBACK;
}

/**
 * Separator-agnostic leaf-name extraction for display purposes (tab titles,
 * sidebar rows, folder roots).
 *
 * External paths arrive from every channel with either `/` or `\` separators
 * (typed Windows paths, OS drag-drop, Open-With argv), and a `/`-only
 * `lastIndexOf` would hand the consumer the FULL path instead of the leaf —
 * the exact mistake this module exists to prevent (see the file-type-editors
 * spec's Common Mistake entry). Trailing separators are trimmed first so a
 * directory path like `/Users/x/docs/` still yields `docs`.
 */

/** The last path segment of `absPath`, separator-agnostic.
 *  Trailing `/` or `\` runs are trimmed first; a path with no separator at
 *  all returns the whole string (unchanged fallback). */
export function leafName(absPath: string): string {
  if (!absPath) return absPath;
  const trimmed = absPath.replace(/[/\\]+$/, '');
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return i === -1 ? trimmed : trimmed.substring(i + 1) || trimmed;
}

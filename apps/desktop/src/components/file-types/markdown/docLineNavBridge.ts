/**
 * docLineNavBridge — a tiny ownership-scoped bridge that lets WorkArea's
 * find-bar jump (and any future host-side "scroll preview to source line"
 * caller) reach the ACTIVE MarkdownPreview instance without threading refs
 * through PreviewPane.
 *
 * Why a bridge: the preview's large-doc chunked rendering (useWindowedChunks)
 * keeps only the viewport's chunks mounted. A jump to line 5000 must first
 * ASK React to mount that chunk (ensureChunkMountedForLine) and only then
 * run the DOM walk (navigateToDocLine) — a pure-DOM path (the old
 * WorkArea→navigateToDocLine call) can only see already-mounted blocks, so
 * far targets resolved to "the closest mounted old block" and every jump
 * landed somewhere different (报告的「每次落点都不一样」). Only MarkdownPreview
 * can do the mount-then-walk sequence; the host reaches it through here.
 *
 * Ownership: hidden preview panes (parked tabs) stay mounted, so a plain
 * "last registration wins" module variable could point at an invisible
 * pane. claim/release use identity tokens — a pane only releases the bridge
 * if it still owns it (tab switches release stale then claim fresh without
 * ordering races). The active pane is the only claimant: MarkdownPreview
 * claims while usePreviewActive() is true.
 */

export interface DocLineScrollOptions {
  offsetY?: number;
  isCurrent?: () => boolean;
}

export type DocLineScroller = (line: number, options?: DocLineScrollOptions) => void;

interface ScrollerToken {
  fn: DocLineScroller;
}

let current: ScrollerToken | null = null;

/** Take over the bridge (active preview only). Returns the release token. */
export function claimDocLineScroller(fn: DocLineScroller): ScrollerToken {
  const token: ScrollerToken = { fn };
  current = token;
  return token;
}

/** Release — a no-op unless this token still owns the bridge. */
export function releaseDocLineScroller(token: ScrollerToken): void {
  if (current === token) current = null;
}

/**
 * Scroll the active preview to a source line. Returns false when no active
 * markdown preview claimed the bridge (caller should fall back to its own
 * direct-DOM path).
 */
export function scrollPreviewToDocLine(line: number, options?: DocLineScrollOptions): boolean {
  if (current === null) return false;
  if (options) current.fn(line, options);
  else current.fn(line);
  return true;
}

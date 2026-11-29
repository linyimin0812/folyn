/**
 * Viewport-adaptive positioning for fixed popups (context menus, hover panels).
 *
 * Opens at the click point, but slides/flips to stay inside the viewport:
 * - not enough room below/right → slide up/left (8px margin)
 * - never above/left of the viewport (floor at 8px)
 * - taller than the viewport → pinned at 8px with a maxHeight so the menu
 *   scrolls instead of being clipped (every item stays reachable)
 *
 * Pure math (no DOM) so it is unit-testable; callers measure the mounted
 * element and pass the viewport in.
 */

const MARGIN = 8;

export interface MenuRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportRect {
  innerWidth: number;
  innerHeight: number;
}

export function clampMenuPosition(
  rect: MenuRect,
  viewport: ViewportRect,
): { top: number; left: number; maxHeight?: number } {
  const availableHeight = viewport.innerHeight - 2 * MARGIN;

  const maxTop = Math.max(MARGIN, viewport.innerHeight - rect.height - MARGIN);
  const maxLeft = Math.max(MARGIN, viewport.innerWidth - rect.width - MARGIN);
  const top = Math.min(Math.max(rect.y, MARGIN), maxTop);
  const left = Math.min(Math.max(rect.x, MARGIN), maxLeft);

  const needsScroll = rect.height > availableHeight;
  return { top, left, ...(needsScroll ? { maxHeight: availableHeight } : {}) };
}

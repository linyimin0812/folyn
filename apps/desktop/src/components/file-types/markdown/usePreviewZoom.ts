import { useEffect } from 'react';
import { useAppearanceStore, clampMdPreviewZoom } from '@/store/appearanceStore';
import { usePrefsStore, type ShortcutItem } from '@/store/prefsStore';
import { eventMatchesShortcut } from '@/utils/shortcutAccelerator';

// ponytail: CSS `zoom` (WebKit-native) instead of transform:scale — the
// browser recomputes scrollHeight/Width for us, so no wrapper-size math.
// Upgrade to transform only if a browser quirk appears.

const WHEEL_SENSITIVITY = 0.01;
/** Max zoom change from a single wheel event — a mouse-wheel detent (deltaY
 * ±100+) would otherwise jump 3x+ in one go; trackpad pinch events are far
 * smaller and never hit this cap. */
const WHEEL_EVENT_MAX_RATIO = 1.15;
const KEY_STEP = 1.2;
const COMMIT_DELAY_MS = 200;
/** Per-frame ease-out fraction toward the target zoom (rAF loop). ~10 frames
 * to settle ≈ 160ms — glide-y without feeling laggy. */
const SMOOTHING = 0.28;
const SETTLE_EPS = 0.0015;

/** Cap a per-event zoom factor to ±WHEEL_EVENT_MAX_RATIO so detents don't lurch. */
export function capWheelFactor(factor: number): number {
  return Math.min(WHEEL_EVENT_MAX_RATIO, Math.max(1 / WHEEL_EVENT_MAX_RATIO, factor));
}

/**
 * Deepest descendant of `root` to pin as the zoom anchor — the element
 * whose rect contains the point, or, when the point falls in a block gap,
 * beside the column, or in the end-of-document padding, the NEAREST
 * descendant by rect distance. Containment-first keeps exact pinning for
 * points on text; the nearest fallback is what keeps zoom centered when
 * the pointer falls in a gap. Skip zero-area elements.
 */
function findAnchorEl(root: Element, x: number, y: number): Element | null {
  let best: Element | null = null;
  const walk = (node: Element) => {
    let contained: Element | null = null;
    let nearest: Element | null = null;
    let nearestDist = Infinity;
    for (const child of Array.from(node.children)) {
      const r = child.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        contained = child;
        break;
      }
      const dx = Math.max(r.left - x, 0, x - r.right);
      const dy = Math.max(r.top - y, 0, y - r.bottom);
      const dist = dx * dx + dy * dy;
      if (dist < nearestDist) { nearestDist = dist; nearest = child; }
    }
    const next = contained ?? nearest;
    if (next) { best = next; walk(next); }
  };
  walk(root);
  return best;
}

/** Reading view zoom applies to .md-preview inside the scroll container.
 * Smoothness + no-jump model (measured, see research/zoom-jump-traces.md):
 * CSS zoom re-wraps text in discrete line steps (zoom divides the available
 * width, so heights move NON-linearly) — a linear `(scrollTop+anchor)·ratio`
 * compensation under-corrects and the content lurches. Instead each frame
 * PINS a measured anchor element: write the new zoom, read the anchor's
 * rect.top, correct scrollTop by the observed delta. Self-correcting (the
 * ≤1px scrollTop rounding is absorbed by the next frame's measurement).
 * Wheel/key events only move a TARGET zoom; the rAF loop eases toward it.
 * Store commit is debounced so Tauri persistence isn't hammered mid-gesture.
 */
export function usePreviewZoom(enabled: boolean, el: HTMLElement | null) {
  useEffect(() => {
    if (!enabled) return;
    if (!el) return;
    // The hook OWNS the --md-zoom property for the session it is enabled:
    // React also rendering it (from the store) would overwrite the var with
    // the committed target mid-animation on every debounced store commit —
    // the visible snap-back flicker. On disable the property is removed so
    // the CSS fallback restores the 1:1 grid needed for split cursor sync.
    let cur = clampMdPreviewZoom(useAppearanceStore.getState().mdPreviewZoom);
    let target = cur;
    el.style.setProperty('--md-zoom', String(cur));
    let raf = 0;
    let commitTimer: number | undefined;
    // Gesture anchor: pinned at the FIRST input of a gesture, held until the
    // animation settles. Pinning the element under the initial pointer (not
    // per-event) keeps re-pins from re-basing mid-gesture.
    let anchorEl: Element | null = null;
    let anchorY = 0;
    let anchorFrac = 0;

    const scheduleCommit = () => {
      window.clearTimeout(commitTimer);
      commitTimer = window.setTimeout(
        () => useAppearanceStore.getState().setMdPreviewZoom(clampMdPreviewZoom(target)),
        COMMIT_DELAY_MS,
      );
    };

    const frame = () => {
      raf = 0;
      if (target === cur) { anchorEl = null; return; }
      const next = Math.abs(target - cur) < SETTLE_EPS ? target : cur + (target - cur) * SMOOTHING;
      el.style.setProperty('--md-zoom', String(next));
      // Measured anchor pinning: compensate by what we OBSERVE, not by a
      // ratio (zoom re-wraps text non-linearly). Re-check isConnected — a
      // re-parse could have swapped the node out mid-gesture.
      if (anchorEl && anchorEl.isConnected) {
        const r = anchorEl.getBoundingClientRect();
        const delta = r.top + anchorFrac * r.height - anchorY;
        if (Math.abs(delta) > 0.01) el.scrollTop += delta;
      }
      cur = next;
      if (target !== cur) raf = requestAnimationFrame(frame);
      else anchorEl = null;
    };

    const startZoom = (nextTarget: number, clientX: number, clientY: number, animate: boolean) => {
      const next = clampMdPreviewZoom(nextTarget);
      if (next === target && raf === 0) return;
      if (!anchorEl) {
        anchorEl = findAnchorEl(el, clientX, clientY) ?? el.firstElementChild;
        if (anchorEl) {
          const r = anchorEl.getBoundingClientRect();
          anchorY = clientY;
          // Fractional pin: hold the point's position WITHIN the anchor so the
          // anchor's own height growth under zoom (line-height scales with z)
          // doesn't shift the point a few px inside the element. Off-rect values
          // (point in a gap → nearest-fallback anchor) extrapolate — bounded
          // gap-sized drift instead of doc-top pinning.
          anchorFrac = r.height > 0 ? (clientY - r.top) / r.height : 0;
        }
      }
      target = next;
      if (animate) {
        if (!raf) raf = requestAnimationFrame(frame);
        scheduleCommit();
        return;
      }
      // Keyboard steps: jump straight to the target (no easing), like the
      // pre-animation behavior — one synchronous apply + immediate commit.
      el.style.setProperty('--md-zoom', String(target));
      if (anchorEl && anchorEl.isConnected) {
        const r = anchorEl.getBoundingClientRect();
        const delta = r.top + anchorFrac * r.height - anchorY;
        if (Math.abs(delta) > 0.01) el.scrollTop += delta;
      }
      cur = target;
      anchorEl = null;
      window.clearTimeout(commitTimer);
      useAppearanceStore.getState().setMdPreviewZoom(target);
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.deltaY === 0) return;
      e.preventDefault();
      const factor = capWheelFactor(Math.exp(-e.deltaY * WHEEL_SENSITIVITY));
      startZoom(target * factor, e.clientX, e.clientY, true);
    };
    el.addEventListener('wheel', onWheel, { passive: false });

    const onKey = (e: KeyboardEvent) => {
      // Rebindable via Settings → Shortcuts (prefsStore previewZoomIn/Out/
      // Reset); read at match time so re-recording takes effect immediately.
      const find = (id: string): ShortcutItem | undefined =>
        usePrefsStore.getState().shortcuts.find((s) => s.id === id);
      const zoomIn = find('previewZoomIn');
      const zoomOut = find('previewZoomOut');
      const zoomReset = find('previewZoomReset');
      let next: number | undefined;
      if (zoomIn && eventMatchesShortcut(e, zoomIn.keys)) next = target * KEY_STEP;
      else if (zoomOut && eventMatchesShortcut(e, zoomOut.keys)) next = target / KEY_STEP;
      else if (zoomReset && eventMatchesShortcut(e, zoomReset.keys)) next = 1;
      if (next === undefined) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      startZoom(next, rect.left + rect.width / 2, rect.top + rect.height / 2, false);
    };
    window.addEventListener('keydown', onKey);

    return () => {
      window.clearTimeout(commitTimer);
      if (raf) cancelAnimationFrame(raf);
      el.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKey);
      el.style.removeProperty('--md-zoom');
    };
  }, [enabled, el]);
}

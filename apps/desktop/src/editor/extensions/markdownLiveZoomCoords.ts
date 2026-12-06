import { EditorView, ViewPlugin } from '@codemirror/view';
import { type Extension } from '@codemirror/state';

// PRD §13.1 — zoom-aware click/selection mapping for the live view.
//
// The live view zooms the WHOLE `.cm-scroller` (`zoom: var(--md-zoom, 1)`,
// see markdown-preview.css): CodeMirror 6.41's cursor/selection LAYERS
// (`.cm-cursorLayer`/`.cm-selectionLayer`) are the content's SIBLINGS under
// the scroller, and CM detects the content's scale (getScale) and
// counter-transforms those layers (`transform: scale(1/z)` plus
// `scrollTop·scaleY`) — math that is only consistent when the zoom covers
// the layers too. The first §13.1 cut zoomed `.cm-content` only, leaving
// the layers outside the zoom, which drew the caret/selection at ~pos/z
// with scroll-dependent drift (the「光标完全不对」re-report — the addendum
// in research/live-zoom-cursor-fix.md). With the scroller zoomed, CM's
// geometry model is self-consistent again; this extension keeps the
// coords → pos direction robust under zoom as belt and braces: CodeMirror
// has ZERO awareness of CSS zoom (marijn declined to support CSS-zoom
// coordinates, codemirror/dev#1194), and the browser's native caret
// hit-test remains the most accurate mapping. The instance-level override
// shape follows the Tauri+CodeMirror precedent tolaria
// (src/extensions/zoomCursorFix.ts).
//
// The fix lives ONLY on the view instance (a ViewPlugin that installs
// own-property `posAtCoords`/`posAndSideAtCoords`, shadowing the prototype
// methods, and deletes them in destroy()): the prototype is never touched,
// so other EditorView instances (source mode, version history, other tabs)
// are unaffected, and leaving the live compartment restores the pristine
// methods. `coordsAtPos` (pos → coords) is deliberately NOT overridden:
// with the layers inside the zoom, CM's scale detection renders the
// cursor/selection layers consistently on its own.

/**
 * Loose signatures of the two prototype methods we shadow. The real
 * declarations are overloads on `precise`; forwarding `undefined` matches
 * the implementations' `precise = true` default exactly.
 */
type PosAtCoordsFn = (coords: { x: number; y: number }, precise?: boolean) => number | null;
type PosAndSideAtCoordsFn = (coords: { x: number; y: number }, precise?: boolean) => { pos: number; assoc: -1 | 1 } | null;

interface PosCoordsProto {
  posAtCoords: PosAtCoordsFn;
  posAndSideAtCoords: PosAndSideAtCoordsFn;
}

/**
 * The live view's zoom factor: the same `--md-zoom` var usePreviewZoom owns
 * on the scroller. This is our own single source of truth (written by us,
 * read back here) — never the computed `zoom` property, whose cross-engine
 * semantics are exactly what CodeMirror cannot rely on. Empty/unparsable/
 * non-positive values fall back to 1 (no behavior change). In the
 * scroller-zoom topology it is only used to detect the zoom = 1 pass-
 * through — the fallback forwards raw coordinates either way.
 */
function liveZoom(view: EditorView): number {
  const raw = getComputedStyle(view.scrollDOM).getPropertyValue('--md-zoom');
  const zoom = Number.parseFloat(raw);
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

/**
 * Zoom-aware coords → pos via the browser's native caret API (WebKit and
 * Chromium implement `caretRangeFromPoint`; jsdom does not, hence the
 * feature check). Returns null when the API is missing, the hit is outside
 * the editor content, or `posAtDOM` fails (node replaced mid-edit) — callers
 * then fall back to forwarding the raw coordinates.
 */
function caretPosAtCoords(view: EditorView, x: number, y: number): number | null {
  if (typeof document.caretRangeFromPoint !== 'function') return null;
  try {
    const range = document.caretRangeFromPoint(x, y);
    if (!range || !view.contentDOM.contains(range.startContainer)) return null;
    return view.posAtDOM(range.startContainer, range.startOffset);
  } catch {
    return null;
  }
}

export const markdownLiveZoomCoords: Extension = ViewPlugin.fromClass(class {
  private readonly view: EditorView;
  // The ORIGINAL prototype methods, captured before the instance override
  // shadows them (tests spy on the prototype — these are the pass-through
  // and fallback targets, never the override itself).
  private readonly basePosAtCoords: PosAtCoordsFn;
  private readonly basePosAndSideAtCoords: PosAndSideAtCoordsFn;

  constructor(view: EditorView) {
    this.view = view;
    const proto = Object.getPrototypeOf(view) as PosCoordsProto;
    this.basePosAtCoords = proto.posAtCoords;
    this.basePosAndSideAtCoords = proto.posAndSideAtCoords;

    const resolveZoomed = (coords: { x: number; y: number }): { zoom: number; caret: number | null } => {
      const zoom = liveZoom(view);
      if (zoom === 1) return { zoom, caret: null };
      return { zoom, caret: caretPosAtCoords(view, coords.x, coords.y) };
    };

    const posAtCoords: PosAtCoordsFn = (coords, precise) => {
      const { zoom, caret } = resolveZoomed(coords);
      // zoom = 1 (or unreadable): pass through unchanged — zero behavior
      // change when the fix is not needed.
      if (zoom === 1) return this.basePosAtCoords.call(view, coords, precise);
      if (caret !== null) return caret;
      // No caret hit (API missing / hit outside the content / DOM raced):
      // forward the UNDIVIDED viewport coordinates. `posAtCoords`' contract
      // is visual coordinates (CM's own mouse handlers pass raw
      // event.clientX/Y), which is the correct input in the scroller-zoom
      // topology — the old divide-by-zoom belonged to the content-only
      // zoom topology this extension originally shipped with.
      return this.basePosAtCoords.call(view, coords, precise);
    };

    const posAndSideAtCoords: PosAndSideAtCoordsFn = (coords, precise) => {
      const { zoom, caret } = resolveZoomed(coords);
      if (zoom === 1) return this.basePosAndSideAtCoords.call(view, coords, precise);
      // The caret hit is a point answer: the coordinates are ON the caret
      // position itself, so the assoc side is "after" it.
      if (caret !== null) return { pos: caret, assoc: 1 };
      // Same raw-coordinate forwarding as posAtCoords (visual coords are
      // the method's contract in the scroller-zoom topology).
      return this.basePosAndSideAtCoords.call(view, coords, precise);
    };

    // Instance-level shadow of the prototype methods. CM resolves these
    // per-instance (the property lookup finds the own property first), so
    // every internal caller — mouse selection, double-click word selection,
    // context menus — goes through the zoom-aware path.
    view.posAtCoords = posAtCoords as EditorView['posAtCoords'];
    view.posAndSideAtCoords = posAndSideAtCoords as EditorView['posAndSideAtCoords'];
  }

  destroy() {
    // Remove the instance overrides so leaving the live compartment (or
    // destroying/rebuilding the view) restores the pristine prototype
    // methods. Reflect.deleteProperty keeps the required-method typing
    // happy (a plain `delete` insists on optional properties).
    Reflect.deleteProperty(this.view, 'posAtCoords');
    Reflect.deleteProperty(this.view, 'posAndSideAtCoords');
  }
});

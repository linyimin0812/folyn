import { useEffect, useRef, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { usePreviewActive } from './PreviewActiveContext';

interface DiagramLightboxProps {
  /** Serialized SVG markup from the flow copy — same rendering as in-page. */
  svg: string;
  /** Caption (fence language / title), bottom-left. */
  title: string;
  onClose: () => void;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;
// Button step mirrors ZoomPanCanvas (1.25); the wheel uses the finer 1.1 so
// trackpad scrolling feels continuous (the same numbers the image lightbox
// uses — the "和图片一样丝滑" contract).
const ZOOM_STEP = 1.25;
const WHEEL_FACTOR = 1.1;

function clampZoom(z: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

/** Parse an SVG length attribute ("640", "640px", "132pt") into px. Percent
 *  and auto return null — they size against the container, which is exactly
 *  the runaway the lightbox must not inherit. */
function parseLenAttr(v: string | null): number | null {
  if (!v) return null;
  const m = /^\s*([\d.]+)\s*(px|pt)?\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  return (m[2] ?? '').toLowerCase() === 'pt' ? n * (96 / 72) : n;
}

function parseViewBox(svgEl: SVGSVGElement): { w: number; h: number } | null {
  const raw = svgEl.getAttribute('viewBox');
  if (!raw) return null;
  const parts = raw.trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n)) || parts[2] <= 0 || parts[3] <= 0) return null;
  return { w: parts[2], h: parts[3] };
}

/** The diagram's true 1:1 pixel size. Precedence: explicit width/height
 *  attrs (px/pt) → viewBox dims (mermaid emits width="100%" + viewBox; one
 *  known attr + viewBox derives the other through the aspect ratio) →
 *  getBBox content bounds (user units, transform-independent). */
export function naturalSizeOf(svgEl: SVGSVGElement): { w: number; h: number } | null {
  const w = parseLenAttr(svgEl.getAttribute('width'));
  const h = parseLenAttr(svgEl.getAttribute('height'));
  if (w && h) return { w, h };
  const vb = parseViewBox(svgEl);
  if (vb) {
    if (w) return { w, h: (w * vb.h) / vb.w };
    if (h) return { w: (h * vb.w) / vb.h, h };
    return vb;
  }
  try {
    const bb = svgEl.getBBox();
    if (bb.width > 0 && bb.height > 0) return { w: bb.width, h: bb.height };
  } catch { /* jsdom: no layout — caller falls back */ }
  return null;
}

// The portal's DOM lives in <body>, but React synthetic events still bubble
// up the component tree into the preview (link/selection/sync handlers).
const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/**
 * Fullscreen viewer for rendered diagrams (mermaid/graphviz/plantuml fences):
 * click the diagram in the flow to open. Mirrors ImageLightbox's shell (dark
 * overlay, Esc/margin close, PreviewActive gating) but renders the SVG DOM
 * directly instead of an <img> — mermaid flowcharts use <foreignObject>, which
 * does not survive serialization into an img data URL on WKWebView.
 *
 * Zoom/pan mirrors ZoomPanCanvas exactly (the "和图片一样丝滑" contract):
 * zoom/pan never touch React state — refs + direct style/transform writes
 * (see applyTransform) — so button clicks / wheel / drag cause zero
 * re-renders and the feedback paints immediately even under a huge SVG;
 * refs also mean rapid wheel events never read stale state, the
 * wheel listener is non-passive with a fine 1.1 factor, zoom is anchored at
 * the stage center, and the % readout is relative to the diagram's TRUE
 * natural size. That natural size comes from attrs/viewBox (NOT
 * content.scrollWidth — the content wrapper is inset-0, so its scrollWidth
 * measures the stage, which made fit ≡ 1 and the old 适宽 button a no-op);
 * the measured size is then frozen onto the svg as inline px so a
 * width="100%" attr can't re-stretch it. 旧交互（悬停 ⤢ 图标）按用户拍板
 * 移除——入口是纯点击。
 */
export function DiagramLightbox({ svg, title, onClose }: DiagramLightboxProps) {
  const active = usePreviewActive();
  const stageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pctRef = useRef<HTMLSpanElement>(null);
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  const naturalRef = useRef<{ w: number; h: number } | null>(null);
  const dragRef = useRef<{ px: number; py: number; x: number; y: number } | null>(null);

  // Zoom/pan are fully imperative — NO React state. State updates here used
  // to re-render the portal on every wheel tick / pointer-move / button
  // click; the giant mermaid SVG repainted in the same frame as the
  // button's :active paint, so the buttons felt sluggish. ZoomPanCanvas
  // (the image lightbox) writes transform + readout straight to the DOM —
  // same contract here: zero re-renders, feedback paints next frame.
  const applyTransform = useCallback(() => {
    const content = contentRef.current;
    if (content) {
      const { x, y } = panRef.current;
      content.style.transform = `translate(${x}px, ${y}px) scale(${zoomRef.current})`;
    }
    const pct = pctRef.current;
    if (pct) pct.textContent = `${Math.round(zoomRef.current * 100)}%`;
  }, []);

  const updateZoom = useCallback((z: number) => {
    zoomRef.current = z;
  }, []);

  const updatePan = useCallback((p: { x: number; y: number }) => {
    panRef.current = p;
  }, []);

  const fitZoomOf = useCallback((stage: HTMLElement | null, nat: { w: number; h: number } | null): number => {
    if (!stage || !nat || !stage.clientWidth || !stage.clientHeight) return 1;
    return clampZoom(Math.min(stage.clientWidth / nat.w, stage.clientHeight / nat.h));
  }, []);

  const showFit = useCallback(() => {
    updatePan({ x: 0, y: 0 });
    updateZoom(fitZoomOf(stageRef.current, naturalRef.current));
    applyTransform();
  }, [fitZoomOf, updatePan, updateZoom, applyTransform]);

  const showActual = useCallback(() => {
    updatePan({ x: 0, y: 0 });
    updateZoom(1);
    applyTransform();
  }, [updatePan, updateZoom, applyTransform]);

  // Mount / source change: measure the TRUE natural size (attrs/viewBox —
  // read from the DOM, never from state), freeze it onto the svg as inline
  // px (kills width="100%" stretching), then open at Fit. All state updates
  // land inside the same layout effect → applied before first paint.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const content = contentRef.current;
    const svgEl = content?.querySelector('svg') ?? null;
    const nat = svgEl ? naturalSizeOf(svgEl) : null;
    if (svgEl && nat) {
      svgEl.style.width = `${nat.w}px`;
      svgEl.style.height = `${nat.h}px`;
    }
    naturalRef.current = nat;
    updatePan({ x: 0, y: 0 });
    updateZoom(fitZoomOf(stage, nat));
    // Same layout effect → transform lands before the first paint (no
    // unzoomed flash), same guarantee the old state render gave.
    applyTransform();
  }, [svg, fitZoomOf, updatePan, updateZoom, applyTransform]);

  // Center-anchored zoom (ZoomPanCanvas's zoomAtCenter math, simplified for
  // ax = ay = 0): the pan vector scales with the zoom ratio, so the content
  // point at the stage center stays put.
  const zoomAtCenter = useCallback((next: number) => {
    const ratio = clampZoom(next) / zoomRef.current;
    updateZoom(clampZoom(next));
    const p = panRef.current;
    updatePan({ x: p.x * ratio, y: p.y * ratio });
    applyTransform();
  }, [updatePan, updateZoom, applyTransform]);

  // Non-passive native wheel listener: React's synthetic wheel runs through
  // a passive root listener in production builds, so preventDefault would
  // be ignored; the native listener guarantees the stage never scrolls AND
  // the handler always sees fresh refs (no stale-state batching).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const handler = (e: WheelEvent) => {
      e.preventDefault();
      if (e.deltaY === 0) return;
      const factor = e.deltaY > 0 ? 1 / WHEEL_FACTOR : WHEEL_FACTOR;
      zoomAtCenter(zoomRef.current * factor);
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, [svg, zoomAtCenter]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    // Capture: close before the editor / other global Esc handlers react.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  if (!active) return null;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { px: e.clientX, py: e.clientY, x: panRef.current.x, y: panRef.current.y };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    updatePan({ x: d.x + (e.clientX - d.px), y: d.y + (e.clientY - d.py) });
    applyTransform();
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  };

  // 1:1 ↔ Fit. When Fit is also 1:1 (diagram smaller than the stage) the
  // toggle would be a no-op, so it zooms to 2× instead (image behavior).
  const onDoubleClickStage = () => {
    const z = zoomRef.current;
    const p = panRef.current;
    if (Math.abs(z - 1) < 0.001 && Math.abs(p.x) < 1 && Math.abs(p.y) < 1) {
      const fit = fitZoomOf(stageRef.current, naturalRef.current);
      if (Math.abs(fit - 1) < 0.001) zoomAtCenter(2);
      else showFit();
    } else {
      showActual();
    }
  };

  return createPortal(
    <div
      className="diagram-lightbox fixed inset-0 z-[9999] bg-black/60 p-10 flex"
      role="dialog"
      aria-modal="true"
      aria-label={title || 'Diagram'}
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }}
      onDoubleClick={stop}
      onMouseDown={stop}
      onPointerDown={stop}
      onContextMenu={stop}
    >
      <div className="flex-1 min-w-0 rounded-lg overflow-hidden shadow-[0_8px_40px_rgba(0,0,0,.35)] diagram-lightbox-card">
        <div
          ref={stageRef}
          className="diagram-lightbox-stage w-full h-full relative overflow-hidden cursor-grab active:cursor-grabbing"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onDoubleClick={onDoubleClickStage}
        >
          <div
            ref={contentRef}
            className="diagram-lightbox-content absolute inset-0 flex items-center justify-center"
            dangerouslySetInnerHTML={{ __html: svg }}
          />
          <div
            className="diagram-lightbox-tools absolute top-2 right-2 flex items-center gap-1 bg-panel border border-brd rounded-lg px-1.5 py-0.5 text-xs select-none"
            onPointerDown={stop}
          >
            <button type="button" title="缩小" aria-label="zoom out" className="w-6 h-6 rounded-md border-none bg-transparent text-t2 cursor-pointer flex items-center justify-center hover:bg-hov" onClick={() => zoomAtCenter(zoomRef.current / ZOOM_STEP)}>−</button>
            <span ref={pctRef} className="min-w-[3em] text-center text-t2 tabular-nums" />
            <button type="button" title="放大" aria-label="zoom in" className="w-6 h-6 rounded-md border-none bg-transparent text-t2 cursor-pointer flex items-center justify-center hover:bg-hov" onClick={() => zoomAtCenter(zoomRef.current * ZOOM_STEP)}>+</button>
            <button type="button" title="适应窗口" className="px-1.5 h-6 rounded-md border-none bg-transparent text-t2 cursor-pointer hover:bg-hov" onClick={showFit}>适宽</button>
            <button type="button" title="原始大小" className="px-1.5 h-6 rounded-md border-none bg-transparent text-t2 cursor-pointer hover:bg-hov" onClick={showActual}>1:1</button>
          </div>
        </div>
      </div>
      {title && (
        <div className="image-lightbox-caption absolute left-4 bottom-3 max-w-[60%] truncate text-xs text-white/70 select-none pointer-events-none">
          {title}
        </div>
      )}
      <button
        type="button"
        className="absolute top-2 right-2 w-7 h-7 rounded-md border-none bg-transparent text-white/80 text-lg leading-none cursor-pointer flex items-center justify-center hover:bg-white/15 hover:text-white"
        onClick={onClose}
        title="Close"
        aria-label="Close"
      >
        ×
      </button>
    </div>,
    document.body,
  );
}

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { MarkdownChunk } from './chunkMarkdown';

/**
 * ponytail: windowed chunk mounting for LARGE markdown docs (the
 * markdown-open-lag fix). The chunked body renders only the chunks near
 * the viewport; the rest are height-estimated `.md-chunk-spacer` divs.
 * The window is recomputed on scroll / resize / content change, plus one
 * rAF after every mount change so newly mounted chunks are measured and
 * the window converges.
 *
 * Chunk attribution needs NO wrapper DOM: `.md-preview`'s top-level
 * children carry `data-source-line` (blocks — attributed to the chunk
 * whose body-line range contains the line, via binary search) or
 * `data-md-chunk` (spacers). Chunk children stay hoisted as direct
 * children of `.md-preview`, so the runtime gap-compensation walk,
 * cursor-sync block queries and export DOM extraction see the exact same
 * structure as a full render (plus inert spacers).
 *
 * jsdom / zero-measured containers (clientHeight 0) and containers with
 * no scrolling ancestor degrade to mounting ALL chunks — correct, just
 * not windowed (tests, embedded mini-previews).
 */

/** Chunks mounted above/below the visible ones. */
const OVERSCAN_CHUNKS = 2;
/** Extra px around the viewport that counts as visible. */
const OVERSCAN_PX = 600;
/** Initial window before any DOM measurement (px of estimated content). */
const INITIAL_WINDOW_PX = 3200;
/** Line-height estimate before the editor has measured one. */
export const CHUNK_ESTIMATE_LINE_HEIGHT = 24;
/** Viewport-height cap for the cursor-sync pre-mount band: bounds the
 *  transient mount cost on very tall viewports (residual coverage gaps
 *  fall to the sync's drift correction). */
const ENSURE_VIEWPORT_CAP = 1200;
/** Estimate-space pad for the pre-mount band: line-arithmetic estimates
 *  under-cover soft-wrapped content (real heights run taller), so the
 *  band buys extra estimated px to compensate. */
const ENSURE_BAND_PAD = 1.5;
/** Viewport fallback when the scroller is not measurable at ensure time. */
const ENSURE_VIEWPORT_FALLBACK = 800;

/** First scroller (overflow-y auto/scroll) above `el`, or null. */
function findScrollContainer(el: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = el.parentElement;
  while (node && node !== document.body) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
    node = node.parentElement;
  }
  return null;
}

/** Doc-absolute line → chunk index (chunks tile the body without overlap). */
function findChunkForLine(chunks: MarkdownChunk[], bodyLine: number): number {
  let lo = 0;
  let hi = chunks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = chunks[mid];
    if (bodyLine < c.startLine) hi = mid - 1;
    else if (bodyLine > c.startLine + c.lineCount - 1) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** First chunk index whose startLine is > bodyLine (binary search). */
function firstChunkAfterLine(chunks: MarkdownChunk[], bodyLine: number): number {
  let lo = 0;
  let hi = chunks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (chunks[mid].startLine > bodyLine) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * The chunk indices to mount for a doc-absolute cursor line — the
 * cursor-sync bridge's target set (pure, exported for tests).
 *
 * A line INSIDE a chunk mounts that chunk and its SUCCESSOR (the gap path
 * below aligns to the NEXT block, which lives in the successor).
 *
 * A line in an inter-chunk blank run belongs to NO chunk (findChunkForLine
 * misses) — but the sync still needs geometry on both sides of the gap:
 * the block ABOVE it (the greatest line ≤ cursorLine, in the predecessor)
 * as the target, and the block BELOW (the successor's first block) as the
 * align point. Mount BOTH neighbors. A cursor above the body (frontmatter
 * / leading blanks) resolves to chunk 0 + no predecessor; a cursor past the
 * EOF gap resolves to the last chunk (always mounted anyway) + its
 * predecessor. Without the gap path a cursor jump onto an unvisited blank
 * line mounted nothing, and the sync aligned to the next MOUNTED block —
 * the always-mounted last chunk at the doc bottom — a visible
 * jump-to-bottom-and-back.
 */
export function chunksToMountForLine(
  chunks: MarkdownChunk[],
  frontmatterLineCount: number,
  docLine: number,
): number[] {
  if (chunks.length === 0) return [];
  const bodyLine = docLine - frontmatterLineCount;
  const idx = findChunkForLine(chunks, bodyLine);
  if (idx >= 0) return [idx, Math.min(idx + 1, chunks.length - 1)];
  // Gap (or pre-body / past-EOF): the first chunk starting after the line,
  // clamped to the last chunk, plus its predecessor.
  const next = Math.min(firstChunkAfterLine(chunks, bodyLine), chunks.length - 1);
  return [next, next - 1];
}

/**
 * Chunk identity for the measured-height cache: `startLine` + the chunk
 * text — the same identity the per-chunk element cache in MarkdownPreview
 * uses (cache key by startLine + text verification). An edit that changes
 * a chunk's text or shifts its startLine makes it a NEW identity (its old
 * measurement is stale); an edit elsewhere keeps the identity and the
 * measurement survives.
 */
function chunkIdentity(c: MarkdownChunk): string {
  return `${c.startLine}\u0000${c.text}`;
}

/**
 * Geometry of a mounted chunk's rendered box, measured in unzoomed CSS px.
 * A spacer must replace the chunk's contribution to flow layout exactly:
 * its border-box height alone is not enough because block margins collapse
 * with the neighbours (reading mode has no blank-gap divs to absorb them).
 */
export interface ChunkMetrics {
  /** First rendered child's border-box top → last child's border-box bottom. */
  height: number;
  /** Computed top margin of the first rendered child (may be a blank gap's
   *  negative margin in split/cursor-sync mode). */
  marginTop: number;
  /** Computed bottom margin of the last rendered child. */
  marginBottom: number;
}

/** The visible block the reader is looking at, tracked in content space so
 *  it can be kept steady across late layout changes (lazy images, fonts). */
interface WindowAnchor {
  block: HTMLElement;
  /** Screen-space top when the anchor was captured (for the mount swap). */
  top: number;
  sc: HTMLElement;
  scrollTop: number;
  /** Scroll-invariant top: `rect.top - scRect.top + scrollTop`. */
  contentTop: number;
}

export interface WindowedChunksParams {
  /** Windowing armed (doc above the chunked threshold). */
  enabled: boolean;
  /** Split view already anchors the cursor block in usePreviewCursorSync. */
  syncActive: boolean;
  chunks: MarkdownChunk[];
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** Frontmatter line count — data-source-line values are doc-absolute. */
  frontmatterLineCount: number;
  /** Editor line height (px) for height estimates; 0 → fallback. */
  lineHeight: number;
}

export interface WindowedChunksState {
  /** Indices of mounted chunks (non-contiguous is fine). */
  mounted: Set<number>;
  /** Bumps by 1 on every mounted-set change. */
  mountVersion: number;
  /** Bumps on async content size changes in split mode so the cursor-sync
   *  drift correction re-runs (reading mode corrects its own anchor). */
  layoutVersion: number;
  /** Mount the chunk(s) needed to sync a doc-absolute line (cursor sync)
   *  plus the post-alignment BAND around them (see ensureChunkMountedForLine).
   *  Returns true when the mounted set changed (a mount commit is pending
   *  — the DOM is stale until the re-render). */
  ensureChunkMountedForLine: (docLine: number) => boolean;
  /**
   * Measured box of chunk `i` (leading gap and block margins included),
   * or undefined when never measured. Keyed by chunk IDENTITY
   * (startLine + text) internally, so an edit elsewhere in the doc keeps
   * the measurements of unchanged chunks — spacers don't collapse back
   * to line-arithmetic estimates on every parse flush.
   */
  measuredSpacer: (i: number) => ChunkMetrics | undefined;
}

export function useWindowedChunks({
  enabled,
  syncActive,
  chunks,
  containerRef,
  frontmatterLineCount,
  lineHeight,
}: WindowedChunksParams): WindowedChunksState {
  const mountedRef = useRef<Set<number>>(new Set<number>());
  // The cursor-sync's PINNED doc line (set by ensureChunkMountedForLine):
  // its chunks stay mounted on every recompute, like the last chunk.
  // The completed alignment's drift anchor is the target block ELEMENT —
  // if the window rotation unmounts it (a walk reading pre-correction
  // rects), the anchor goes blind and later content-space drift breaks the
  // alignment with no one left to correct it (the user-reported 对齐后
  // 又不对齐). Pinning costs ≤2 chunks of memory.
  const pinnedLineRef = useRef<number | null>(null);
  const versionRef = useRef(0);
  // Measured heights keyed by chunk IDENTITY (startLine + text), not
  // index: indices shift on every edit; identities survive edits that
  // don't touch the chunk.
  const measuredBoxesRef = useRef<Map<string, ChunkMetrics>>(new Map());
  const prevChunksRef = useRef<MarkdownChunk[] | null>(null);
  const [mounted, setMounted] = useState<Set<number>>(() => {
    if (!enabled) return new Set(chunks.map((_, i) => i));
    // Initial window from line estimates (no DOM yet): cover roughly
    // INITIAL_WINDOW_PX of content from the top of the doc.
    const lh = lineHeight > 0 ? lineHeight : CHUNK_ESTIMATE_LINE_HEIGHT;
    let budget = INITIAL_WINDOW_PX;
    const set = new Set<number>();
    for (let i = 0; i < chunks.length; i++) {
      set.add(i);
      budget -= (chunks[i].lineCount + chunks[i].blankLinesAfter) * lh;
      if (budget <= 0) break;
    }
    return set;
  });
  const [mountVersion, setMountVersion] = useState(0);
  const [layoutVersion, setLayoutVersion] = useState(0);
  mountedRef.current = mounted;

  // A spacer replaces a border box, but collapsing margins and unmeasured
  // blocks above the viewport can change its actual contribution to layout.
  // Keep a visible block steady across this one commit, before paint.
  const anchorRef = useRef<WindowAnchor | null>(null);
  // The anchor after the last settled window walk. Late content growth
  // (a lazy image gets its height, a font loads) arrives through the
  // ResizeObserver below; comparing this anchor's content-space position
  // tells us exactly how far the layout above the reader moved.
  const readerAnchorRef = useRef<WindowAnchor | null>(null);
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    if (!anchor || syncActive || !anchor.block.isConnected) return;
    const { sc, block, top, scrollTop } = anchor;
    if (sc.dataset.restoringScroll !== undefined) {
      readerAnchorRef.current = null;
      return;
    }
    // Trimming a large band can shrink the scroll range past the old
    // scrollTop. A browser clamp to that new maximum is part of the swap.
    const clamped = scrollTop > sc.scrollTop && sc.scrollHeight - sc.clientHeight <= sc.scrollTop + 1;
    if (sc.scrollTop !== scrollTop && !clamped) {
      readerAnchorRef.current = null;
      return;
    }
    const shift = block.getBoundingClientRect().top - top;
    if (Math.abs(shift) > 1) sc.scrollTop += shift;
    const afterTop = block.getBoundingClientRect().top;
    const scRect = sc.getBoundingClientRect();
    readerAnchorRef.current = {
      block,
      top: afterTop,
      sc,
      scrollTop: sc.scrollTop,
      contentTop: afterTop - scRect.top + sc.scrollTop,
    };
  }, [mounted, syncActive]);

  const commit = useCallback((next: Set<number>, anchor: typeof anchorRef.current = null) => {
    const cur = mountedRef.current;
    if (cur.size === next.size && [...next].every((i) => cur.has(i))) return;
    anchorRef.current = anchor;
    mountedRef.current = next;
    versionRef.current += 1;
    setMounted(next);
    setMountVersion(versionRef.current);
  }, []);

  // ponytail: rebuild the measured-height cache during render, keyed by
  // chunk identity. The OLD code clear()ed the whole map in an effect on
  // every [chunks] change — i.e. after the render already consumed the
  // (then still-old) values, with no re-render afterwards — so every
  // debounced parse flush while typing reverted all unmounted spacers to
  // line-arithmetic estimates and off-screen geometry reset per flush
  // (reading position jumped when the viewport was away from the cursor,
  // or sync was off). Rebuilding during render keeps measurements for
  // chunks whose identity (startLine + text) survived the edit and drops
  // the stale ones in the same pass. The prune is idempotent — same chunks
  // + same source map produce the same result — so re-renders and
  // StrictMode double-renders are safe.
  if (prevChunksRef.current !== chunks) {
    prevChunksRef.current = chunks;
    const pruned = new Map<string, ChunkMetrics>();
    for (const c of chunks) {
      const k = chunkIdentity(c);
      const box = measuredBoxesRef.current.get(k);
      if (box != null) pruned.set(k, box);
    }
    measuredBoxesRef.current = pruned;
  }

  const recompute = useCallback(() => {
    if (!enabled) return;
    const root = containerRef.current;
    if (!root) return;
    const sc = findScrollContainer(root);
    if (!sc || sc.clientHeight === 0) {
      // jsdom / hidden container — degrade to all (correct, not windowed).
      commit(new Set(chunks.map((_, i) => i)));
      return;
    }
    const scRect = sc.getBoundingClientRect();
    const visTop = scRect.top - OVERSCAN_PX;
    const visBottom = scRect.bottom + OVERSCAN_PX;
    const next = new Set<number>();
    // Always mount the last chunk: the EOF gap + trailing content must
    // exist for the cursor-at-EOF sync path (and for scroll-height).
    if (chunks.length > 0) next.add(chunks.length - 1);
    // And the cursor-sync's pinned chunks (see pinnedLineRef) — same
    // reasoning as the last chunk: the sync's drift anchor must survive
    // window rotation.
    if (pinnedLineRef.current != null) {
      for (const k of chunksToMountForLine(chunks, frontmatterLineCount, pinnedLineRef.current)) {
        if (k >= 0) next.add(k);
      }
    }
    let anchor: typeof anchorRef.current = null;
    // DOMRects include the reading zoom. Inline spacer heights are CSS px
    // inside the zoomed root, so applying the zoom twice breaks convergence.
    const zoom = parseFloat(getComputedStyle(root).zoom) || 1;
    const boxes = measuredBoxesRef.current;
    // Per-chunk first/last rendered child. A chunk's leading .md-blank-gap
    // belongs to that chunk (per-chunk rehypeBlankGap), so it is the first
    // element we measure for a gap-rendering chunk.
    const firstChild = new Map<number, HTMLElement>();
    const lastChild = new Map<number, HTMLElement>();
    let pendingGaps: HTMLElement[] = [];
    for (const kid of Array.from(root.children) as HTMLElement[]) {
      if (kid.classList.contains('md-chunk-spacer')) {
        const rect = kid.getBoundingClientRect();
        if (rect.bottom > visTop && rect.top < visBottom) {
          const idx = Number(kid.getAttribute('data-md-chunk'));
          if (Number.isInteger(idx)) {
            for (let k = Math.max(0, idx - OVERSCAN_CHUNKS); k <= Math.min(chunks.length - 1, idx + OVERSCAN_CHUNKS); k++) {
              next.add(k);
            }
          }
        }
        pendingGaps = [];
        continue;
      }
      if (kid.classList.contains('md-blank-gap')) {
        pendingGaps.push(kid);
        continue;
      }
      const lineRaw = kid.getAttribute('data-source-line');
      if (lineRaw == null) continue; // SkillMetaCard etc.
      const idx = findChunkForLine(chunks, Number(lineRaw) - frontmatterLineCount);
      if (idx < 0) continue;
      const rect = kid.getBoundingClientRect();
      if (rect.bottom > visTop && rect.top < visBottom) {
        for (let k = Math.max(0, idx - OVERSCAN_CHUNKS); k <= Math.min(chunks.length - 1, idx + OVERSCAN_CHUNKS); k++) {
          next.add(k);
        }
      }
      if (!syncActive && !anchor && rect.bottom > scRect.top && rect.top < scRect.bottom && rect.height > 0) {
        anchor = {
          block: kid,
          top: rect.top,
          sc,
          scrollTop: sc.scrollTop,
          contentTop: rect.top - scRect.top + sc.scrollTop,
        };
      }
      if (!firstChild.has(idx)) firstChild.set(idx, pendingGaps[0] ?? kid);
      lastChild.set(idx, kid);
      pendingGaps = [];
    }
    // The trailing EOF gap is rendered only by the last chunk, after its
    // last block. Fold it into that chunk's measured box so an unmounted
    // last chunk would still contribute the same scroll room.
    const lastIdx = chunks.length - 1;
    if (pendingGaps.length > 0 && lastChild.has(lastIdx)) {
      lastChild.set(lastIdx, pendingGaps[pendingGaps.length - 1]);
    }
    for (const [idx, first] of firstChild) {
      const last = lastChild.get(idx);
      if (!last) continue;
      const firstRect = first.getBoundingClientRect();
      const lastRect = last.getBoundingClientRect();
      const height = (lastRect.bottom - firstRect.top) / zoom;
      if (!(height > 0)) continue;
      // getComputedStyle reports margins in zoomed px (like DOMRects); the
      // spacer's inline margins live inside the zoomed root, so store the
      // unzoomed CSS px value. Missing computed values (jsdom) → 0.
      const marginTop = parseFloat(getComputedStyle(first).marginTop);
      const marginBottom = parseFloat(getComputedStyle(last).marginBottom);
      boxes.set(chunkIdentity(chunks[idx]), {
        height,
        marginTop: Number.isFinite(marginTop) ? marginTop / zoom : 0,
        marginBottom: Number.isFinite(marginBottom) ? marginBottom / zoom : 0,
      });
    }
    commit(next, anchor);
    // Keep the settled reader anchor for late asynchronous content growth.
    // In split mode usePreviewCursorSync owns alignment instead.
    readerAnchorRef.current = syncActive ? null : anchor;
  }, [enabled, syncActive, chunks, containerRef, frontmatterLineCount, commit]);

  // Scroll events can fire faster than frames — coalesce recomputes to
  // one per frame (the walk reads rects over every child, so running it per
  // event would dominate on very long docs).
  const rafPendingRef = useRef(0);
  const schedule = useCallback(() => {
    if (rafPendingRef.current) return;
    rafPendingRef.current = requestAnimationFrame(() => {
      rafPendingRef.current = 0;
      recompute();
    });
  }, [recompute]);

  // Subscribe scroll/resize + one rAF per mount change (convergence).
  useLayoutEffect(() => {
    if (!enabled) return;
    const root = containerRef.current;
    if (!root) return;
    const sc = findScrollContainer(root);
    if (sc) sc.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const raf = requestAnimationFrame(recompute);
    return () => {
      if (sc) sc.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(raf);
      if (rafPendingRef.current) {
        cancelAnimationFrame(rafPendingRef.current);
        rafPendingRef.current = 0;
      }
    };
  }, [enabled, chunks, recompute, schedule, mounted, containerRef]);

  // Late content growth inside an already-mounted chunk (an <img> finishes
  // loading, a font swaps in) is invisible to the scroll-driven window walk.
  // ResizeObserver delivers its callback after layout but BEFORE paint, so
  // the reader anchor can be restored in the same frame. Also re-walk the
  // window so the measured spacer box picks up the new height — otherwise
  // the chunk's later unmount would replace it with a stale-height spacer
  // and shift everything below (the reported image-scroll flicker).
  const handleContentResize = useCallback(() => {
    if (syncActive) {
      // Split mode: let the cursor-sync drift correction re-run instead of
      // fighting it with a second anchor owner.
      setLayoutVersion((v) => v + 1);
    } else {
      const anchor = readerAnchorRef.current;
      if (
        anchor &&
        anchor.block.isConnected &&
        anchor.sc.isConnected &&
        anchor.sc.dataset.restoringScroll === undefined &&
        !anchor.sc.closest('[data-preview-hidden]')
      ) {
        const sc = anchor.sc;
        const scRect = sc.getBoundingClientRect();
        const rect = anchor.block.getBoundingClientRect();
        const visible = rect.bottom > scRect.top && rect.top < scRect.bottom && rect.bottom > rect.top;
        if (visible) {
          const now = rect.top - scRect.top + sc.scrollTop;
          const drift = now - anchor.contentTop;
          if (Math.abs(drift) > 1) {
            sc.scrollTop += drift;
            // Re-base to the post-correction geometry so repeated observer
            // notifications can never cumulatively over-correct.
            const afterRect = anchor.block.getBoundingClientRect();
            const afterScRect = sc.getBoundingClientRect();
            readerAnchorRef.current = {
              block: anchor.block,
              top: afterRect.top,
              sc,
              scrollTop: sc.scrollTop,
              contentTop: afterRect.top - afterScRect.top + sc.scrollTop,
            };
          }
        }
      }
    }
    schedule();
  }, [syncActive, schedule]);

  useLayoutEffect(() => {
    if (!enabled) return;
    const root = containerRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(handleContentResize);
    observer.observe(root);
    return () => observer.disconnect();
  }, [enabled, containerRef, handleContentResize]);

  /** Cursor-sync bridge: mount the chunks a doc-absolute line needs (see
   *  chunksToMountForLine) — plus the whole post-alignment BAND around
   *  them. The alignment writes scrollTop and lands the viewport on a
   * region whose chunks are still never-measured estimate spacers; the
   * window walk then mounts them one frame later and every estimate→real
   * swap shifts the content below it, so the just-written alignment
   * breaks and the drift correction has to hard-jump scrollTop to
   * restore it — visibly, repeatedly (the reported 闪动). Pre-mounting
   * the band first means the swaps happen BEFORE the alignment reads
   * geometry: it lands on final geometry, nothing moves after, and the
   * scroll arrives at real content instead of spacer blankness popping
   * in. The walk trims the band's excess on its next run (the measured
   * heights are identity-cached, so the trim's spacer swaps are neutral).
   * Coverage is ESTIMATE-space (lineCount × lineHeight, padded for soft
   * wrap); a viewport cap bounds the transient mount cost. Returns true
   * when the mounted set changed. Also PINs the line: every later
   *  recompute keeps its chunks mounted (window rotation never unmounts
   *  the sync's drift anchor).
   *
   *  The JUMP gate: the band stages ONLY when the anchor chunk
   *  (targets[0] — the chunk at/after the cursor line, where the sync's
   *  alignment target lives) is NOT yet mounted — a real jump (far
   *  scroll, click). The sync effect re-runs on every input change (every
   *  keystroke, every editor-scroll frame) and the walk's trim removes
   *  the band's excess between runs, so staging unconditionally re-mounts
   *  ~70 chunks at keystroke rate (the reported 变卡). When the anchor is
   *  already mounted (typing, small scrolls — the walk's band covers the
   *  viewport and the aligned block sits in it), the targets alone
   *  suffice: geometry above is measured or height-cached (unmounts don't
   *  drop the identity-keyed cache), and residual swaps fall to the
   *  sync's drift correction / native scroll anchoring. */
  const ensureChunkMountedForLine = useCallback((docLine: number): boolean => {
    if (!enabled) return false;
    pinnedLineRef.current = docLine;
    const targets = chunksToMountForLine(chunks, frontmatterLineCount, docLine);
    if (targets.length === 0) return false;
    // Jump detection reads the PRE-staging mounted state: targets[0] is
    // the chunk at/after the cursor line — the sync's alignment anchor
    // lives in it. Already-mounted anchor = typing / small scroll → the
    // targets alone suffice (staging the band here would re-mount what
    // the walk's trim keeps removing, at keystroke rate).
    const jumping = !mountedRef.current.has(targets[0]);
    const next = new Set(mountedRef.current);
    let changed = false;
    for (const k of targets) {
      if (k < 0 || k >= chunks.length) continue;
      if (!next.has(k)) {
        next.add(k);
        changed = true;
      }
    }
    if (jumping) {
      const lo = Math.min(...targets);
      const hi = Math.max(...targets);
      const sc = containerRef.current != null ? findScrollContainer(containerRef.current) : null;
      const viewport = sc != null && sc.clientHeight > 0
        ? Math.min(sc.clientHeight, ENSURE_VIEWPORT_CAP)
        : ENSURE_VIEWPORT_FALLBACK;
      const budget = (viewport + OVERSCAN_PX) * ENSURE_BAND_PAD;
      const lh = lineHeight > 0 ? lineHeight : CHUNK_ESTIMATE_LINE_HEIGHT;
      const estChunk = (k: number) => (chunks[k].lineCount + chunks[k].blankLinesAfter) * lh;
      let up = 0;
      // The first OVERSCAN_CHUNKS above/below always mount (the walk mounts
      // ±2 around every in-band chunk); beyond that, cover the budget.
      for (let k = lo - 1; k >= 0 && (up < budget || lo - k <= OVERSCAN_CHUNKS); k--) {
        if (!next.has(k)) {
          next.add(k);
          changed = true;
        }
        up += estChunk(k);
      }
      let down = 0;
      for (let k = hi + 1; k < chunks.length && (down < budget || k - hi <= OVERSCAN_CHUNKS); k++) {
        if (!next.has(k)) {
          next.add(k);
          changed = true;
        }
        down += estChunk(k);
      }
    }
    if (changed) commit(next);
    // Two requests can share the same staged band before React commits.
    // The second still needs to wait for the actual DOM.
    return mountedRef.current !== mounted;
  }, [enabled, chunks, frontmatterLineCount, lineHeight, containerRef, commit, mounted]);

  // Index-based lookup over the identity-keyed cache (spacer geometry).
  const measuredSpacer = useCallback(
    (i: number): ChunkMetrics | undefined => {
      const c = chunks[i];
      return c == null ? undefined : measuredBoxesRef.current.get(chunkIdentity(c));
    },
    [chunks],
  );

  return { mounted, mountVersion, layoutVersion, ensureChunkMountedForLine, measuredSpacer };
}

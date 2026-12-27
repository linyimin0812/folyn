import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { installTableSelection, markTableSelection } from '../file-types/markdown/tableSelection';
import { useCommentStore, type CommentRect } from '@/store/commentStore';
import {
  buildTextAnchor,
  resolveThreadLocate,
  type CommentThread,
} from '@/comments/anchor';
import {
  collectTextIndex,
  nearestHeadingText,
  offsetAtPoint,
  rangeFromOffsets,
  rangeToOffsets,
  type TextIndex,
} from '@/comments/domAnchor';
import {
  applyPreviewCommentHighlights,
  clearPreviewCommentHighlights,
  supportsCommentHighlights,
} from '@/comments/commentHighlights';

interface Bubble {
  key: string;
  top: number;
  count: number;
  ids: string[];
  pending: boolean;
}

interface LocatedInfo {
  start: number;
  end: number;
  status: CommentThread['status'];
  locateState: CommentThread['locateState'];
}

const EMPTY_THREADS: CommentThread[] = [];

function toViewportRect(rect: DOMRect | { left: number; top: number; right: number; bottom: number }): CommentRect {
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

interface MarkdownCommentLayerProps {
  rootRef: RefObject<HTMLDivElement | null>;
  docPath: string;
  enabled: boolean;
  active: boolean;
  /** Any value whose identity changes when the rendered DOM is rebuilt. */
  renderVersion: unknown;
  chunkVersion?: number;
  partial: boolean;
}

export function MarkdownCommentLayer({
  rootRef,
  docPath,
  enabled,
  active,
  renderVersion,
  chunkVersion = 0,
  partial,
}: MarkdownCommentLayerProps) {
  const threads = useCommentStore((s) => s.threadsByPath[docPath] ?? EMPTY_THREADS);
  const selectedThreadId = useCommentStore((s) => s.selectedThreadId);
  const hoveredThreadIds = useCommentStore((s) => s.hoveredThreadIds);
  const draft = useCommentStore((s) => s.draft);
  const panelOpen = useCommentStore((s) => s.panelOpen);
  const relinkTargetId = useCommentStore((s) => s.relinkTargetId);
  const revealRequest = useCommentStore((s) => s.revealRequest);
  const ensureLoaded = useCommentStore((s) => s.ensureLoaded);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [layoutTick, setLayoutTick] = useState(0);
  const indexRef = useRef<TextIndex | null>(null);
  const locateMapRef = useRef<Map<string, LocatedInfo>>(new Map());
  const lastRevealTickRef = useRef(0);

  useEffect(() => {
    if (!enabled || !docPath) return;
    void ensureLoaded(docPath);
  }, [enabled, docPath, ensureLoaded]);

  // Live selection also works in read-only previews. After release the draft
  // owns the text highlights so they persist when the composer takes focus.
  const hasDraft = enabled && draft?.docPath === docPath;
  useLayoutEffect(() => {
    if (active && !hasDraft) return installTableSelection(rootRef);
  }, [active, hasDraft, rootRef]);

  // Repaint marks whenever layout could change (window resize / content
  // height changes from images etc.). Range geometry is read in the layout
  // effect below; layoutTick bumps trigger that effect.
  useEffect(() => {
    if (!enabled || !active) return;
    const root = rootRef.current;
    if (!root) return;
    const bump = () => setLayoutTick((t) => t + 1);
    window.addEventListener('resize', bump);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(bump);
      observer.observe(root);
      if (root.parentElement) observer.observe(root.parentElement);
    }
    return () => {
      window.removeEventListener('resize', bump);
      observer?.disconnect();
    };
  }, [enabled, active, rootRef]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !enabled) {
      if (root) clearPreviewCommentHighlights(root);
      locateMapRef.current = new Map();
      setBubbles((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    if (!active) {
      clearPreviewCommentHighlights(root);
      return;
    }
    const index = collectTextIndex(root);
    indexRef.current = index;

    if (!partial) {
      useCommentStore.getState().relocateDocument(docPath, index.text);
    }
    const threadsNow = useCommentStore.getState().threadsByPath[docPath] ?? threads;
    const locateMap = new Map<string, LocatedInfo>();
    const resolvedThreads: CommentThread[] = [];
    for (const thread of threadsNow) {
      if (partial) {
        const res = resolveThreadLocate(index.text, thread);
        if (res.thread.located) {
          locateMap.set(thread.id, {
            start: res.thread.located.start,
            end: res.thread.located.end,
            status: thread.status,
            locateState: res.thread.locateState,
          });
          resolvedThreads.push(res.thread);
        }
      } else if (thread.located) {
        locateMap.set(thread.id, {
          start: thread.located.start,
          end: thread.located.end,
          status: thread.status,
          locateState: thread.locateState,
        });
        resolvedThreads.push(thread);
      }
    }
    locateMapRef.current = locateMap;

    const normal: Range[] = [];
    const pending: Range[] = [];
    const activeRanges: Range[] = [];
    const draftRanges: Range[] = [];
    let unmarkTable: (() => void) | undefined;
    const hovered = new Set(hoveredThreadIds);
    for (const thread of resolvedThreads) {
      const loc = locateMap.get(thread.id);
      if (!loc) continue;
      const isActive = selectedThreadId === thread.id || hovered.has(thread.id);
      const range = rangeFromOffsets(index, loc.start, loc.end);
      if (!range) continue;
      if (thread.status !== 'resolved') {
        if (thread.status === 'pending') pending.push(range);
        else normal.push(range);
      }
      if (isActive) activeRanges.push(range);
    }
    if (draft && draft.docPath === docPath) {
      const start = draft.anchor.start;
      const end = draft.anchor.end;
      if (
        start >= 0 &&
        end <= index.text.length &&
        end > start &&
        index.text.slice(start, end) === draft.anchor.quote
      ) {
        const range = rangeFromOffsets(index, start, end);
        if (range && supportsCommentHighlights()) {
          unmarkTable = markTableSelection(range);
          draftRanges.push(range);
        }
      }
    }
    applyPreviewCommentHighlights(root, {
      normal,
      pending,
      active: activeRanges,
      draft: draftRanges,
    });

    // Margin bubbles: only when the preview column leaves gutter room in the
    // scroll container; otherwise underlines alone (HTML / narrow panes).
    const scroller = root.parentElement;
    const rootRect = root.getBoundingClientRect();
    const scrollerRect = scroller?.getBoundingClientRect();
    const gutter = scrollerRect ? scrollerRect.right - rootRect.right : 0;
    const scale = root.offsetWidth > 0 && rootRect.width > 0 ? rootRect.width / root.offsetWidth : 1;
    const nextBubbles: Bubble[] = [];
    if (scroller && gutter >= 24) {
      const groups = new Map<string, { top: number; ids: string[]; pending: boolean }>();
      for (const thread of resolvedThreads) {
        if (thread.status === 'resolved') continue;
        const loc = locateMap.get(thread.id);
        if (!loc) continue;
        const range = rangeFromOffsets(index, loc.start, loc.end);
        if (!range) continue;
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
        const first = rects.length > 0 ? rects.reduce((a, b) => (b.top < a.top ? b : a)) : range.getBoundingClientRect();
        if (!first || (first.width === 0 && first.height === 0)) continue;
        const key = String(Math.round((first.top - rootRect.top) / Math.max(scale * 2, 1)));
        const group = groups.get(key);
        if (group) {
          group.ids.push(thread.id);
          group.pending = group.pending || thread.status === 'pending';
        } else {
          groups.set(key, {
            top: (first.top - rootRect.top) / scale,
            ids: [thread.id],
            pending: thread.status === 'pending',
          });
        }
      }
      for (const [key, group] of groups) {
        nextBubbles.push({
          key,
          top: group.top,
          count: group.ids.length,
          ids: group.ids,
          pending: group.pending,
        });
      }
    }
    setBubbles((prev) => {
      if (
        prev.length === nextBubbles.length &&
        prev.every(
          (b, i) =>
            b.key === nextBubbles[i].key &&
            b.top === nextBubbles[i].top &&
            b.count === nextBubbles[i].count &&
            b.pending === nextBubbles[i].pending &&
            b.ids.join(',') === nextBubbles[i].ids.join(','),
        )
      ) {
        return prev;
      }
      return nextBubbles;
    });

    // Reveal request from the panel: scroll the located range into view.
    if (revealRequest && revealRequest.tick !== lastRevealTickRef.current) {
      lastRevealTickRef.current = revealRequest.tick;
      const loc = locateMap.get(revealRequest.threadId);
      if (loc && scroller) {
        const range = rangeFromOffsets(index, loc.start, loc.end);
        if (range) {
          const rect = range.getBoundingClientRect();
          const sr = scroller.getBoundingClientRect();
          if (rect.top < sr.top + 40 || rect.bottom > sr.bottom - 40) {
            scroller.scrollTop += rect.top - sr.top - sr.height / 2 + rect.height / 2;
          }
        }
      }
    }
    return unmarkTable;
  }, [
    rootRef,
    docPath,
    enabled,
    active,
    renderVersion,
    chunkVersion,
    partial,
    threads,
    selectedThreadId,
    hoveredThreadIds,
    draft,
    panelOpen,
    relinkTargetId,
    revealRequest,
    layoutTick,
  ]);

  // Selection toolbar capture + marker click/hover hit-testing.
  useEffect(() => {
    if (!enabled || !active) return;
    const root = rootRef.current;
    if (!root) return;
    const doc = root.ownerDocument;
    let selectionFrame = 0;
    let selecting = false;
    let releasePoint: CommentRect | null = null;
    let hoverFrame = 0;
    let lastHover = { x: 0, y: 0 };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      if (e.target instanceof Element && e.target.closest('[data-folyn-comments-ui]')) return;
      selecting = true;
      releasePoint = null;
      cancelAnimationFrame(selectionFrame);
      selectionFrame = 0;
      useCommentStore.getState().setDraft(null);
    };

    const captureSelection = () => {
      selectionFrame = 0;
      if (selecting || useCommentStore.getState().card) return;
      const sel = doc.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer)) return;
      const commonEl =
        range.commonAncestorContainer.nodeType === 1
          ? (range.commonAncestorContainer as Element)
          : range.commonAncestorContainer.parentElement;
      if (commonEl?.closest('[data-folyn-comments-ui]')) return;
      const index = collectTextIndex(root);
      indexRef.current = index;
      const offsets = rangeToOffsets(index, range);
      if (!offsets) return;
      const quote = index.text.slice(offsets.start, offsets.end);
      if (!quote.trim()) return;
      const heading = nearestHeadingText(root, range.startContainer);
      const anchor = buildTextAnchor(index.text, offsets.start, offsets.end, heading);
      // A multiline range starts at the leftmost line. Anchor the action at
      // the actual release point, including when dragging backwards.
      if (releasePoint) {
        useCommentStore.getState().setDraft({ docPath, anchor, rect: releasePoint });
        return;
      }
      let rect: DOMRect | undefined;
      try {
        if (typeof range.getBoundingClientRect === 'function') {
          rect = range.getBoundingClientRect();
        }
      } catch {
        rect = undefined;
      }
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        try {
          const rects = typeof range.getClientRects === 'function' ? range.getClientRects() : [];
          rect = rects[0] ?? rect;
        } catch {
          // keep the rect (if any)
        }
      }
      if (!rect) return;
      useCommentStore.getState().setDraft({
        docPath,
        anchor,
        rect: toViewportRect(rect),
      });
    };

    // WebKit can finalize a selection after the release event. Coalesce
    // both notifications without indexing the document during a drag.
    const scheduleSelection = () => {
      if (selecting || selectionFrame) return;
      const selection = doc.getSelection();
      if (!selection || selection.isCollapsed || !root.contains(selection.anchorNode)) return;
      selectionFrame = requestAnimationFrame(captureSelection);
    };

    const clearReleasePoint = () => { releasePoint = null; };

    const onRelease = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const startedHere = selecting;
      selecting = false;
      if (e.target instanceof Element &&
          e.target.closest('[data-folyn-comment-toolbar],[data-folyn-comments-ui]')) return;
      if (startedHere || (e.target instanceof Node && root.contains(e.target))) {
        const { clientX: x, clientY: y } = e;
        releasePoint = { left: x, right: x, top: y, bottom: y };
      }
      scheduleSelection();
    };

    const findThreadAtOffset = (offset: number): string | null => {
      let best: { id: string; length: number } | null = null;
      const probes = offset > 0 ? [offset, offset - 1] : [offset];
      for (const probe of probes) {
        for (const [id, loc] of locateMapRef.current) {
          if (loc.status === 'resolved') continue;
          if (probe < loc.start || probe >= loc.end) continue;
          const length = loc.end - loc.start;
          if (!best || length < best.length) best = { id, length };
        }
      }
      return best?.id ?? null;
    };

    const onClick = (e: MouseEvent) => {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      const target = e.target as Element | null;
      if (target?.closest('[data-folyn-comments-ui],a,button,input,textarea,select,[contenteditable="true"]')) return;
      const index = indexRef.current ?? collectTextIndex(root);
      const offset = offsetAtPoint(index, e.clientX, e.clientY);
      if (offset == null) return;
      const id = findThreadAtOffset(offset);
      if (!id) return;
      e.stopPropagation();
      const store = useCommentStore.getState();
      if (store.panelOpen) {
        store.selectThread(id);
      } else {
        const loc = locateMapRef.current.get(id);
        let rect: CommentRect = { left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY };
        if (loc) {
          const range = rangeFromOffsets(index, loc.start, loc.end);
          if (range) {
            const r = range.getBoundingClientRect();
            if (r.width > 0 || r.height > 0) rect = toViewportRect(r);
          }
        }
        store.openCardThread(id, rect);
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      lastHover = { x: e.clientX, y: e.clientY };
      if (hoverFrame) return;
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0;
        const index = indexRef.current;
        if (!index) return;
        const target = e.target as Element | null;
        if (target?.closest('[data-folyn-comments-ui]')) {
          return;
        }
        const offset = offsetAtPoint(index, lastHover.x, lastHover.y);
        if (offset == null) {
          useCommentStore.getState().setHoveredThreadIds([]);
          return;
        }
        const ids: string[] = [];
        const probes = offset > 0 ? [offset, offset - 1] : [offset];
        for (const probe of probes) {
          for (const [id, loc] of locateMapRef.current) {
            if (loc.status === 'resolved') continue;
            if (probe >= loc.start && probe < loc.end && !ids.includes(id)) ids.push(id);
          }
        }
        useCommentStore.getState().setHoveredThreadIds(ids);
      });
    };

    const onMouseLeave = () => {
      if (hoverFrame) {
        cancelAnimationFrame(hoverFrame);
        hoverFrame = 0;
      }
      useCommentStore.getState().setHoveredThreadIds([]);
    };

    root.addEventListener('mousedown', onMouseDown, true);
    // Listen on the document: a drag-selection released in the preview's
    // blank padding (or slightly outside the column) still ends the gesture
    // with a live selection inside the preview root.
    doc.addEventListener('mouseup', onRelease, true);
    doc.addEventListener('pointerup', onRelease, true);
    doc.addEventListener('selectionchange', scheduleSelection);
    doc.addEventListener('keydown', clearReleasePoint, true);
    root.addEventListener('click', onClick);
    root.addEventListener('mousemove', onMouseMove);
    root.addEventListener('mouseleave', onMouseLeave);
    return () => {
      cancelAnimationFrame(selectionFrame);
      if (hoverFrame) cancelAnimationFrame(hoverFrame);
      root.removeEventListener('mousedown', onMouseDown, true);
      doc.removeEventListener('mouseup', onRelease, true);
      doc.removeEventListener('pointerup', onRelease, true);
      doc.removeEventListener('selectionchange', scheduleSelection);
      doc.removeEventListener('keydown', clearReleasePoint, true);
      root.removeEventListener('click', onClick);
      root.removeEventListener('mousemove', onMouseMove);
      root.removeEventListener('mouseleave', onMouseLeave);
    };
  }, [enabled, rootRef, active, docPath]);

  if (!enabled || !active) return null;

  const onBubbleClick = (
    e: React.MouseEvent<HTMLButtonElement>,
    bubble: Bubble,
  ) => {
    e.stopPropagation();
    const store = useCommentStore.getState();
    const ids = bubble.ids;
    if (ids.length === 0) return;
    let targetId = ids[0];
    if (store.selectedThreadId && ids.includes(store.selectedThreadId)) {
      const idx = ids.indexOf(store.selectedThreadId);
      targetId = ids[(idx + 1) % ids.length];
    }
    if (store.panelOpen) {
      store.selectThread(targetId);
      return;
    }
    const index = indexRef.current;
    const loc = locateMapRef.current.get(targetId);
    let rect: CommentRect = toViewportRect(e.currentTarget.getBoundingClientRect());
    if (index && loc) {
      const range = rangeFromOffsets(index, loc.start, loc.end);
      if (range) {
        const r = range.getBoundingClientRect();
        if (r.width > 0 || r.height > 0) rect = toViewportRect(r);
      }
    }
    store.openCardThread(targetId, rect);
  };

  return (
    <div
      data-folyn-comments-ui=""
      className="pointer-events-none absolute inset-0 z-[5] overflow-visible"
      aria-hidden="true"
    >
      {bubbles.map((bubble) => (
        <button
          key={bubble.key}
          type="button"
          onClick={(e) => onBubbleClick(e, bubble)}
          onMouseEnter={() => useCommentStore.getState().setHoveredThreadIds(bubble.ids)}
          onMouseLeave={() => useCommentStore.getState().setHoveredThreadIds([])}
          className="pointer-events-auto absolute flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-medium text-white shadow-sm transition-transform hover:scale-110"
          style={{
            top: bubble.top,
            left: '100%',
            marginLeft: 8,
            backgroundColor: bubble.pending ? '#e07b18' : '#d9a400',
          }}
          title={bubble.pending ? '待处理评论' : '评论'}
        >
          {bubble.count}
        </button>
      ))}
    </div>
  );
}

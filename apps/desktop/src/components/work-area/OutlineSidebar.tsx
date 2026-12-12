import { useState, useRef, useEffect, useMemo } from 'react';
import type { EditorView } from '@codemirror/view';
import { useTranslation } from 'react-i18next';
import { useEditorViewStateStore } from '@/store/editorViewState';
import {
  computeOutlineSource,
  mergeOutlineVisibility,
  computeActiveHeading,
  type OutlineItem,
} from '@/components/file-types/markdown/outlineModel';
import { editorViewportLine } from './markdownViewAnchor';

interface OutlineSidebarProps {
  panelRef: React.RefObject<HTMLDivElement>;
  content: string;
  previewBodyRef: React.RefObject<HTMLDivElement | null>;
  getEditorView?: () => EditorView | null;
  onHeadingClick: (line: number) => void;
  /** Split-area width below which the outline auto-collapses. */
  minAreaWidth: number;
}

/** Indent step per heading level, and the rail's left inset. */
const INDENT_STEP = 14;
const INDENT_BASE = 8;
/** Deepest level that still earns an indent step; h4–h6 share the last one. */
const MAX_INDENT_LEVEL = 4;

/** Title / section / item — the three roles the rail's type scale encodes. */
function headingRole(level: number): 'title' | 'section' | 'item' {
  if (level <= 1) return 'title';
  if (level === 2) return 'section';
  return 'item';
}

const ROLE_SIZE = {
  title: 'text-[length:var(--fs-outline-title)]',
  section: 'text-[length:var(--fs-outline-section)]',
  item: 'text-[length:var(--fs-outline-item)]',
} as const;

const ROLE_WEIGHT = {
  title: 'font-semibold',
  section: 'font-semibold',
  item: 'font-normal',
} as const;

/**
 * Markdown outline (大纲 / TOC) sidebar — refactor spec Phase 4. Rendered as
 * a shrink-0 flex sibling of the editor + preview at the split-container
 * level so opening it shrinks BOTH panes proportionally — it does not live
 * inside the preview pane (which would eat only the preview). Visibility is
 * toggled by the button in PreviewPane via the store `outlineVisible` flag;
 * this component reads it directly and eases its width 0 ↔ preferred so the
 * whole split layout animates in lockstep.
 *
 * The list is the DOM-merged outline model (outlineModel.ts): only headings
 * the reader can actually see — inactive tab panels and closed collapsibles
 * drop out, open containers keep theirs. A MutationObserver (style/class,
 * 150ms debounce) re-merges when React flips panels/collapsibles or the
 * windowed chunker mounts content.
 *
 * Reading the list: depth is the indent, role is the type (document title /
 * section / item), and ink carries position — the active heading is the only
 * row with the accent tint, and its ancestors step one ink darker so the
 * branch the reader is inside stays legible while the list scrolls. Hover
 * stays a neutral wash, never the accent: no side bars, so a hovered row can
 * never read as the active one.
 *
 * Keyboard: one tab stop (the active row, or the first) with ↑ ↓ Home End
 * moving between headings; every row is a real button, so Enter/Space arrive
 * for free.
 *
 * Scroll-spy: the preview body's passive scroll listener (rAF-throttled)
 * recomputes the active heading; the active entry is scrolled into view
 * within the sidebar (`nearest`). ResizeObserver on the split area drops
 * the outline below `minAreaWidth` (auto-collapse).
 *
 * The left edge stays pinned. The right edge follows the pointer while
 * dragging, with width transitions disabled during the drag.
 *
 * No header bar: the entries list runs edge-to-edge — the sidebar is
 * reading chrome, not a titled panel.
 */
export function OutlineSidebar({ panelRef, content, previewBodyRef, getEditorView, onHeadingClick, minAreaWidth }: OutlineSidebarProps) {
  const { t } = useTranslation();
  const visible = useEditorViewStateStore((s) => s.outlineVisible);
  const [width, setWidth] = useState(300);
  const [isDragging, setIsDragging] = useState(false);
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const dragStart = useRef<{ x: number; width: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef(content);
  contentRef.current = content;

  // Source model (headings + directive spans) recomputed per content edit;
  // the DOM-visible merge runs on mutations below.
  const source = useMemo(() => computeOutlineSource(content), [content]);
  const [previewItems, setPreviewItems] = useState<OutlineItem[]>(() =>
    mergeOutlineVisibility(source, previewBodyRef.current),
  );
  const items = getEditorView ? source.headings : previewItems;
  // Prime the list when the source changes (parse landed / doc switched).
  useEffect(() => {
    if (!getEditorView) setPreviewItems(mergeOutlineVisibility(source, previewBodyRef.current));
  }, [source, previewBodyRef, getEditorView]);

  // Lines between the active heading and the document root: they keep the
  // section the reader is inside visible in the rail.
  const ancestorLines = useMemo(() => {
    const lines = new Set<number>();
    const index = items.findIndex((item) => item.line === activeLine);
    if (index <= 0) return lines;
    let level = items[index].level;
    for (let i = index - 1; i >= 0 && level > 1; i--) {
      const candidate = items[i];
      if (candidate.level < level) {
        lines.add(candidate.line);
        level = candidate.level;
      }
    }
    return lines;
  }, [items, activeLine]);

  // Single tab stop: the row the reader is on, else the first one.
  const tabLine = useMemo(() => {
    if (activeLine != null && items.some((item) => item.line === activeLine)) return activeLine;
    return items[0]?.line ?? null;
  }, [items, activeLine]);

  // Re-merge when React flips panels/collapsibles or chunks mount/unmount.
  useEffect(() => {
    if (getEditorView) return;
    const body = previewBodyRef.current;
    if (!body) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const remeasure = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        setPreviewItems(mergeOutlineVisibility(computeOutlineSource(contentRef.current), body));
      }, 150);
    };
    const obs = new MutationObserver(remeasure);
    obs.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    return () => {
      obs.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [previewBodyRef, visible, getEditorView]);

  // Scroll-spy: passive + rAF-throttled recompute of the active heading.
  useEffect(() => {
    if (getEditorView) {
      if (!visible) return;
      let raf = 0;
      let scrollDOM: HTMLElement | undefined;
      function update() {
        raf = 0;
        const view = getEditorView?.();
        if (!view) return;
        const line = editorViewportLine(view);
        let heading: number | null = null;
        for (const item of items) {
          if (item.line > line) break;
          heading = item.line;
        }
        setActiveLine(heading);
      }
      const onScroll = () => {
        if (!raf) raf = requestAnimationFrame(update);
      };
      const frame = requestAnimationFrame(() => {
        scrollDOM = getEditorView()?.scrollDOM;
        scrollDOM?.addEventListener('scroll', onScroll, { passive: true });
        update();
      });
      return () => {
        cancelAnimationFrame(frame);
        if (raf) cancelAnimationFrame(raf);
        scrollDOM?.removeEventListener('scroll', onScroll);
      };
    }
    const body = previewBodyRef.current;
    if (!body) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      setActiveLine(computeActiveHeading(body, mergeOutlineVisibility(computeOutlineSource(contentRef.current), body))?.line ?? null);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    body.addEventListener('scroll', onScroll, { passive: true });
    update();
    return () => {
      body.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [previewBodyRef, items, visible, getEditorView]);

  // Keep the active entry in view inside the sidebar itself.
  useEffect(() => {
    if (activeLine == null) return;
    const list = listRef.current;
    if (!list) return;
    list.querySelector(`[data-line="${activeLine}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [activeLine]);

  // Auto-collapse below minAreaWidth (one-way: re-opening is the reader's
  // call, never automatic).
  useEffect(() => {
    const parent = panelRef.current?.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (parent.clientWidth < minAreaWidth && useEditorViewStateStore.getState().outlineVisible) {
        useEditorViewStateStore.getState().setOutlineVisible(false);
      }
    });
    ro.observe(parent);
    return () => ro.disconnect();
  }, [minAreaWidth, panelRef]);

  useEffect(() => {
    const handleMove = (e: MouseEvent) => {
      const start = dragStart.current;
      if (!start) return;
      setWidth(Math.max(200, Math.min(560, start.width + e.clientX - start.x)));
    };
    const handleUp = () => {
      if (dragStart.current) {
        dragStart.current = null;
        setIsDragging(false);
        document.body.style.cursor = '';
        document.documentElement.classList.remove('is-resizing');
      }
    };
    document.addEventListener('mousemove', handleMove);
    document.addEventListener('mouseup', handleUp);
    return () => {
      document.removeEventListener('mousemove', handleMove);
      document.removeEventListener('mouseup', handleUp);
      handleUp();
    };
  }, []);

  // ↑ ↓ Home End walk the rail; the browser owns Enter/Space on the button.
  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const list = listRef.current;
    if (!list) return;
    const rows = Array.from(list.querySelectorAll<HTMLButtonElement>('button[data-line]'));
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    let next = index;
    if (e.key === 'ArrowDown') next = Math.min(rows.length - 1, index + 1);
    else if (e.key === 'ArrowUp') next = Math.max(0, index - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = rows.length - 1;
    else return;
    e.preventDefault();
    rows[next]?.focus();
  };

  return (
    <div
      ref={panelRef}
      className={`shrink-0 overflow-hidden bg-panel relative flex flex-col ${visible ? 'border-r border-brd pointer-events-auto' : 'pointer-events-none'}`}
      style={{
        width: visible ? `${width}px` : 0,
        transition: isDragging ? 'none' : 'width 240ms cubic-bezier(0.16, 1, 0.3, 1)',
      }}
    >
      <div
        className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize z-[5]"
        onMouseDown={(e) => {
          if (e.button !== 0 || !panelRef.current) return;
          dragStart.current = { x: e.clientX, width: panelRef.current.getBoundingClientRect().width };
          setIsDragging(true);
          document.body.style.cursor = 'col-resize';
          document.documentElement.classList.add('is-resizing');
        }}
      />
      {items.length === 0 ? (
        <p className="m-0 px-3 py-4 text-center text-[length:var(--fs-outline-item)] leading-[1.6] text-t3">
          {t('editor:outline.empty')}
        </p>
      ) : (
        <nav aria-label={t('editor:outline.nav')} className="flex min-h-0 flex-1 flex-col">
          <div
            ref={listRef}
            className="outline-scroll flex-1 select-none overflow-y-auto px-1.5 pb-3 pt-2"
            onKeyDown={handleListKeyDown}
          >
            <ul role="list" className="m-0 list-none p-0">
              {items.map((item, index) => {
                const role = headingRole(item.level);
                const depth = Math.min(item.level, MAX_INDENT_LEVEL);
                const active = item.line === activeLine;
                const onPath = ancestorLines.has(item.line);
                const prev = items[index - 1];
                const next = items[index + 1];
                // Air follows the document structure: a new part (h1) gets
                // room above it, a section that follows an item block gets
                // room above it, and the table of contents under a document
                // title starts below a gap instead of hugging it.
                const gapAbove = index === 0
                  ? 0
                  : item.level === 1
                    ? 10
                    : item.level === 2 && prev.level > 2
                      ? 6
                      : 0;
                const gapBelow = role === 'title' && next && next.level > 1 ? 6 : 0;
                const ink = active
                  ? 'text-t1'
                  : onPath
                    ? role === 'item' ? 'text-t2' : 'text-t1'
                    : role === 'title' ? 'text-t1' : role === 'section' ? 'text-t2' : 'text-t3';
                const surface = active
                  ? 'bg-accdim'
                  : 'bg-transparent hover:bg-hov hover:text-t1';
                // Only an item row gains weight when active — title/section
                // already carry it, and the tint marks them just as clearly.
                const weight = active && role === 'item' ? 'font-medium' : ROLE_WEIGHT[role];
                return (
                  <li key={item.line} style={{ marginTop: index === 0 ? 0 : gapAbove || 1, marginBottom: gapBelow }}>
                    <button
                      type="button"
                      data-line={item.line}
                      tabIndex={item.line === tabLine ? 0 : -1}
                      aria-current={active ? 'location' : undefined}
                      title={item.text}
                      onClick={() => onHeadingClick(item.line)}
                      className={`${ROLE_SIZE[role]} ${weight} ${ink} ${surface} flex w-full cursor-pointer items-center rounded-[5px] py-[5px] pr-2 text-left leading-[1.45] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-acc`}
                      style={{ paddingLeft: `${INDENT_BASE + (depth - 1) * INDENT_STEP}px` }}
                    >
                      <span className="min-w-0 truncate">{item.text}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </nav>
      )}
    </div>
  );
}

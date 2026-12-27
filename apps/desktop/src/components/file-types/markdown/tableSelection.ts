import { supportsCommentHighlights } from '@/comments/commentHighlights';

const LIVE_SELECTION = 'folyn-table-selection';

/** WebKit paints a native selection across cell padding. Suppress it only
 * while the Custom Highlight paints the same range as text, keeping copy intact. */
export function markTableSelection(range: Range) {
  const node = range.commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const table = element?.closest('table');
  if (!table) return;
  table.dataset.tableSelection = '';
  return () => { delete table.dataset.tableSelection; };
}

/** Paint while the native range is changing, before mouseup or any comment
 * draft. A parked preview must never clear the active pane's highlight. */
export function installTableSelection(rootRef: { readonly current: HTMLElement | null }) {
  if (!supportsCommentHighlights()) return;
  // The preview's parent ref is attached after its child layout effects.
  const doc = document;
  let unmark: (() => void) | undefined;
  let highlight: Highlight | undefined;

  const clear = () => {
    unmark?.();
    unmark = undefined;
    if (highlight && CSS.highlights.get(LIVE_SELECTION) === highlight) {
      CSS.highlights.delete(LIVE_SELECTION);
    }
    highlight = undefined;
  };

  const update = () => {
    clear();
    const selection = doc.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!rootRef.current?.contains(range.commonAncestorContainer)) return;
    unmark = markTableSelection(range);
    if (!unmark) return;
    highlight = new Highlight(range);
    CSS.highlights.set(LIVE_SELECTION, highlight);
  };

  doc.addEventListener('selectionchange', update);
  return () => {
    doc.removeEventListener('selectionchange', update);
    clear();
  };
}

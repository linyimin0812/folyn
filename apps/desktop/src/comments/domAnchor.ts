/**
 * DOM ⇄ visible-text-offset mapping used by both Markdown preview (in the
 * parent document) and the sandboxed HTML preview bridge (injected into the
 * iframe document as source). The three core functions are deliberately
 * self-contained — no module-scope references — so their `.toString()` can be
 * embedded verbatim in the iframe bootstrap script.
 */

export interface TextSegment {
  node: Text;
  start: number;
  end: number;
  len: number;
}

export interface TextIndex {
  root: Element;
  doc: Document;
  text: string;
  segments: TextSegment[];
  byNode: Map<Text, TextSegment>;
}

export function collectTextIndex(root: Element): TextIndex {
  const doc = root.ownerDocument;
  const segments: TextSegment[] = [];
  const byNode = new Map<Text, TextSegment>();
  const skipSelector =
    'script,style,noscript,template,textarea,select,[data-folyn-comments-ui],[data-folyn-preview]';
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  let previousCell: HTMLTableCellElement | null = null;
  let node = walker.nextNode();
  while (node) {
    const textNode = node as Text;
    const parent = textNode.parentElement;
    if (
      parent &&
      !parent.closest(skipSelector) &&
      textNode.data.length > 0
    ) {
      // Keep table quotes readable without adding characters to the DOM.
      // Separators belong to the text index, never to either boundary node.
      const cell = parent.closest<HTMLTableCellElement>('th,td');
      if (cell && previousCell && cell !== previousCell) {
        text += cell.parentElement === previousCell.parentElement
          ? '\t'.repeat(Math.max(1, cell.cellIndex - previousCell.cellIndex))
          : '\n';
      }
      previousCell = cell;
      const start = text.length;
      const len = textNode.data.length;
      const seg: TextSegment = { node: textNode, start, end: start + len, len };
      segments.push(seg);
      byNode.set(textNode, seg);
      text += textNode.data;
    }
    node = walker.nextNode();
  }
  return { root, doc, text, segments, byNode };
}

/**
 * Text offset of a DOM range boundary `(container, offset)`.
 * Returns null when the boundary belongs to skipped content (script / our UI).
 */
export function offsetForBoundary(
  index: TextIndex,
  container: Node,
  offset: number,
  endBoundary = false,
): number | null {
  const doc = index.doc;
  if (container.nodeType === 3) {
    const seg = index.byNode.get(container as Text);
    if (!seg) return null;
    const local = Math.max(0, Math.min(offset, seg.len));
    return seg.start + local;
  }
  let boundary: Range;
  try {
    boundary = doc.createRange();
    boundary.setStart(container, offset);
    boundary.collapse(true);
  } catch {
    return null;
  }
  let previousEnd = 0;
  for (const seg of index.segments) {
    const atEnd = boundary.comparePoint(seg.node, seg.len);
    if (atEnd < 0) {
      previousEnd = seg.end;
      continue;
    }
    const atStart = boundary.comparePoint(seg.node, 0);
    // A DOM boundary between cells has two offsets in the text index.
    // Exclude the synthetic separator at both ends of the selection.
    if (atStart >= 0) return endBoundary ? previousEnd : seg.start;
    // Boundary falls inside this text node.
    let lo = 0;
    let hi = seg.len;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (boundary.comparePoint(seg.node, mid) < 0) lo = mid + 1;
      else hi = mid;
    }
    return seg.start + lo;
  }
  return index.text.length;
}

/** Build a DOM Range for [start, end) of the indexed text. */
export function rangeFromOffsets(
  index: TextIndex,
  start: number,
  end: number,
): Range | null {
  const textLen = index.text.length;
  let s = Math.max(0, Math.min(start, textLen));
  let e = Math.max(0, Math.min(end, textLen));
  if (e <= s) return null;
  let first: TextSegment | null = null;
  let last: TextSegment | null = null;
  for (const seg of index.segments) {
    if (!first && seg.end > s) first = seg;
    if (seg.start < e) last = seg;
    if (seg.start >= e) break;
  }
  if (!first || !last || first.start >= e || last.end <= s) return null;
  const range = index.doc.createRange();
  range.setStart(first.node, Math.max(0, Math.min(s - first.start, first.len)));
  range.setEnd(last.node, Math.max(0, Math.min(e - last.start, last.len)));
  return range;
}

/** Text offsets covered by a DOM Selection/Range, or null when empty/outside. */
export function rangeToOffsets(
  index: TextIndex,
  range: Range,
): { start: number; end: number } | null {
  if (range.collapsed) return null;
  const start = offsetForBoundary(index, range.startContainer, range.startOffset);
  const end = offsetForBoundary(index, range.endContainer, range.endOffset, true);
  if (start == null || end == null || end <= start) return null;
  return { start, end };
}

/** Map a viewport point to a text offset using the browser's caret hit-test. */
export function offsetAtPoint(
  index: TextIndex,
  x: number,
  y: number,
): number | null {
  const doc = index.doc as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  let container: Node | null = null;
  let offset = 0;
  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    if (range) {
      container = range.startContainer;
      offset = range.startOffset;
    }
  } else if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) {
      container = pos.offsetNode;
      offset = pos.offset;
    }
  }
  if (!container || !index.root.contains(container)) return null;
  return offsetForBoundary(index, container, offset);
}

/** Nearest preceding heading text inside `root`, recorded as a location hint. */
export function nearestHeadingText(root: Element, node: Node): string | undefined {
  const headings = Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6'));
  let found: Element | null = null;
  for (const heading of headings) {
    if (heading.contains(node)) {
      found = heading;
      break;
    }
    if (heading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) {
      found = heading;
    }
  }
  const text = found?.textContent?.trim();
  return text || undefined;
}

/** Short text extract around a point/offset, used for prompts and previews. */
export function textContextAround(text: string, start: number, end: number, radius = 120): string {
  const s = Math.max(0, start - radius);
  const e = Math.min(text.length, end + radius);
  return text.slice(s, e);
}

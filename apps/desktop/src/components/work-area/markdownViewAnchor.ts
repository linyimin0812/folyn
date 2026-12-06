import type { EditorView } from '@codemirror/view';

export function editorViewportLine(view: EditorView): number {
  const viewportTop = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
  return view.state.doc.lineAt(view.lineBlockAtHeight(viewportTop).from).number;
}

export interface ReadingAnchor { line: number; offsetY: number }

export function editorReadingAnchor(view: EditorView): ReadingAnchor {
  const viewport = view.scrollDOM.getBoundingClientRect();
  const head = view.state.selection.main.head;
  const block = view.lineBlockAt(head);
  const blockTop = view.documentTop + block.top;
  if (blockTop >= viewport.top && blockTop < viewport.bottom) {
    return { line: view.state.doc.lineAt(head).number, offsetY: blockTop - viewport.top };
  }
  return { line: editorViewportLine(view), offsetY: 0 };
}

export function previewReadingAnchor(container: HTMLElement): ReadingAnchor | undefined {
  const viewport = container.getBoundingClientRect();
  let anchor: ReadingAnchor | undefined;
  let nearest = Infinity;
  for (const block of Array.from(container.querySelectorAll<HTMLElement>('[data-source-line]'))) {
    const rect = block.getBoundingClientRect();
    if (rect.height === 0 || rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
    const distance = Math.abs(rect.top - viewport.top);
    const sourceLine = Number(block.dataset.sourceLine);
    if (sourceLine > 0 && distance < nearest) {
      anchor = { line: sourceLine, offsetY: Math.max(0, rect.top - viewport.top) };
      nearest = distance;
    }
  }
  return anchor;
}
